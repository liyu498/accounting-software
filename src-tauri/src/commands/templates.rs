use crate::commands::auth::authenticated_actor;
use crate::db::{
    CommonDigest, CreateCommonDigestInput, CreateVoucherTemplateInput, Database, DbPool,
    EntryAuxiliaryInput, VoucherTemplate, VoucherTemplateType,
};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Serialize, Deserialize)]
pub struct CreateTemplateTypeInput {
    pub company_id: String,
    pub name: String,
    pub sort_order: Option<i32>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TemplateEntry {
    pub account_code: String,
    pub account_name: String,
    pub direction: String,
    pub amount: Option<f64>,
    pub summary: String,
    pub auxiliary_type: Option<String>,
    pub auxiliary_id: Option<String>,
    #[serde(default)]
    pub auxiliary_items: Option<Vec<EntryAuxiliaryInput>>,
    pub doc_number: Option<String>,
    pub quantity: Option<f64>,
    pub unit_price: Option<f64>,
    pub unit: Option<String>,
    pub currency_id: Option<String>,
    pub exchange_rate: Option<f64>,
    pub original_amount: Option<f64>,
    #[serde(flatten)]
    pub extra: std::collections::BTreeMap<String, serde_json::Value>,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct VoucherTemplateWithEntries {
    pub template: VoucherTemplate,
    pub entries: Vec<TemplateEntry>,
}

fn read_entries(raw: &str) -> Result<Vec<TemplateEntry>, String> {
    let entries: Vec<TemplateEntry> = serde_json::from_str(raw)
        .map_err(|_| "凭证模板分录内容损坏，不能按空模板覆盖".to_string())?;
    if entries.is_empty()
        || entries.iter().any(|entry| {
            entry.account_code.trim().is_empty()
                || entry.account_name.trim().is_empty()
                || !matches!(entry.direction.as_str(), "debit" | "credit")
        })
    {
        return Err("凭证模板分录格式无效".into());
    }
    Ok(entries)
}
async fn active_company(
    company: &str,
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), String> {
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(company)
    .fetch_one(connection)
    .await
    .map_err(|e| e.to_string())?;
    if active != 1 {
        return Err("账套不存在或已停用".into());
    }
    Ok(())
}
async fn validate_voucher_template_input(
    input: &CreateVoucherTemplateInput,
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), String> {
    if input.name.trim().is_empty() {
        return Err("凭证模板名称不能为空".into());
    }
    active_company(&input.company_id, connection).await?;
    let owned: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM voucher_template_types WHERE id=? AND company_id=?",
    )
    .bind(&input.type_id)
    .bind(&input.company_id)
    .fetch_one(&mut *connection)
    .await
    .map_err(|e| e.to_string())?;
    if owned != 1 {
        return Err("模板类型不属于当前账套".into());
    }
    let entries = read_entries(&input.entries_json)?;
    if entries.len() < 2 {
        return Err("凭证模板至少需要两条分录".into());
    }
    let mut debit: i64 = 0;
    let mut credit: i64 = 0;
    let mut pending = false;
    for entry in &entries {
        if entry.original_amount.is_some() {
            if let Some(amount) = entry.amount {
                super::currency_amounts::validate_currency_amount(
                    entry.currency_id.as_deref(),
                    entry.original_amount,
                    entry.exchange_rate,
                    amount,
                )?;
            } else {
                return Err("已填原币金额时必须填写对应本币金额".into());
            }
        }
        let leaf: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM account_codes a WHERE company_id=? AND code=? AND is_enabled=1 AND is_detail=1 AND NOT EXISTS(SELECT 1 FROM account_codes c WHERE c.company_id=a.company_id AND c.parent_code=a.code)").bind(&input.company_id).bind(&entry.account_code).fetch_one(&mut *connection).await.map_err(|e| e.to_string())?;
        if leaf != 1 {
            return Err(format!(
                "科目 {} 未启用、非真实末级或不属于当前账套",
                entry.account_code
            ));
        }
        if let Some(amount) = entry.amount {
            let absolute = crate::commands::personnel_validation::amount_cents(amount.abs())?;
            if absolute == 0 {
                return Err("固定金额不能为零，可设为待填金额".into());
            }
            let cents = if amount < 0.0 { -absolute } else { absolute };
            let total = if entry.direction == "debit" {
                &mut debit
            } else {
                &mut credit
            };
            *total = total.checked_add(cents).ok_or("模板金额合计超出范围")?;
        } else {
            pending = true;
        }
        if entry.quantity.is_some_and(|v| !v.is_finite())
            || entry.unit_price.is_some_and(|v| !v.is_finite() || v < 0.0)
            || entry
                .exchange_rate
                .is_some_and(|v| !v.is_finite() || v <= 0.0)
        {
            return Err("数量、单价或汇率无效".into());
        }
        if let Some(currency) = entry.currency_id.as_deref().filter(|v| !v.is_empty()) {
            let owned: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM currencies WHERE id=? AND company_id=?")
                    .bind(currency)
                    .bind(&input.company_id)
                    .fetch_one(&mut *connection)
                    .await
                    .map_err(|e| e.to_string())?;
            if owned != 1 {
                return Err("币种不属于当前账套".into());
            }
        }
        let mut pairs: Vec<(String, Option<String>)> = Vec::new();
        if let Some(items) = &entry.auxiliary_items {
            for item in items {
                if pairs
                    .iter()
                    .any(|(category, _)| category == &item.auxiliary_category_id)
                {
                    return Err("辅助类别重复".into());
                }
                if item.auxiliary_category_id.is_empty() || item.auxiliary_item_id.is_empty() {
                    return Err("多维辅助项目必须使用完整类别和项目标识".into());
                }
                pairs.push((
                    item.auxiliary_category_id.clone(),
                    Some(item.auxiliary_item_id.clone()),
                ));
            }
        }
        if let Some(category) = entry.auxiliary_type.as_deref().filter(|v| !v.is_empty()) {
            let item = entry
                .auxiliary_id
                .as_deref()
                .filter(|v| !v.is_empty())
                .map(str::to_string);
            if let Some((_, paired)) = pairs.iter().find(|(id, _)| id == category) {
                if item.is_some() && paired != &item {
                    return Err("辅助兼容字段与多维辅助项目不一致".into());
                }
            } else {
                pairs.push((category.into(), item));
            }
        } else if entry.auxiliary_id.as_deref().is_some_and(|v| !v.is_empty()) {
            return Err("辅助项目缺少类别".into());
        }
        for (category, item) in pairs {
            let linked: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM account_auxiliary_links l JOIN auxiliary_categories c ON c.id=l.auxiliary_category_id AND c.company_id=l.company_id WHERE l.company_id=? AND l.account_code=? AND l.auxiliary_category_id=?").bind(&input.company_id).bind(&entry.account_code).bind(&category).fetch_one(&mut *connection).await.map_err(|e| e.to_string())?;
            if linked != 1 {
                return Err("辅助类别未关联当前账套科目".into());
            }
            if let Some(item) = item {
                let enabled: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM auxiliary_items WHERE id=? AND category_id=? AND company_id=? AND is_enabled=1").bind(item).bind(category).bind(&input.company_id).fetch_one(&mut *connection).await.map_err(|e| e.to_string())?;
                if enabled != 1 {
                    return Err("辅助项目已停用或不属于当前类别".into());
                }
            }
        }
    }
    if !pending && debit != credit {
        return Err("固定金额借贷不平衡".into());
    }
    Ok(())
}
async fn audit(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    module: &str,
    id: &str,
    before: serde_json::Value,
    after: serde_json::Value,
    actor: &str,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES (?,?,?,?,?,'medium','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(company).bind(module).bind(if before.is_null() { "新增" } else if after.is_null() { "删除" } else { "修改" }).bind(id).bind(serde_json::json!({"before":before,"after":after}).to_string()).bind(actor).execute(connection).await.map_err(|e| format!("记录模板配置审计失败: {e}"))?;
    Ok(())
}
fn check_expected<T: Serialize>(current: &T, expected: Option<&T>) -> Result<(), String> {
    if expected.is_none()
        || serde_json::to_value(current).map_err(|e| e.to_string())?
            != serde_json::to_value(expected.unwrap()).map_err(|e| e.to_string())?
    {
        return Err("原配置已发生变化或缺少原始快照，请刷新后重新维护".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn get_voucher_template_types(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<VoucherTemplateType>, String> {
    sqlx::query_as(
        "SELECT * FROM voucher_template_types WHERE company_id=? ORDER BY sort_order,name",
    )
    .bind(company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| e.to_string())
}
async fn save_type(
    input: CreateTemplateTypeInput,
    pool: &DbPool,
    actor: &str,
) -> Result<VoucherTemplateType, String> {
    if input.name.trim().is_empty() || !(0..=9999).contains(&input.sort_order.unwrap_or(0)) {
        return Err("分类名称不能为空，排序须为0至9999".into());
    }
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active_company(&input.company_id, &mut tx).await?;
    let duplicate: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM voucher_template_types WHERE company_id=? AND trim(name)=?",
    )
    .bind(&input.company_id)
    .bind(input.name.trim())
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if duplicate > 0 {
        return Err("当前账套已存在同名分类".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO voucher_template_types(id,company_id,name,sort_order) VALUES(?,?,?,?)",
    )
    .bind(&id)
    .bind(&input.company_id)
    .bind(input.name.trim())
    .bind(input.sort_order.unwrap_or(0))
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    let result: VoucherTemplateType =
        sqlx::query_as("SELECT * FROM voucher_template_types WHERE id=? AND company_id=?")
            .bind(&id)
            .bind(&input.company_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if result.name != input.name.trim() || result.sort_order != input.sort_order.unwrap_or(0) {
        return Err("分类保存回读不一致".into());
    }
    audit(
        &mut tx,
        &input.company_id,
        "凭证模板分类",
        &id,
        serde_json::Value::Null,
        serde_json::to_value(&result).map_err(|e| e.to_string())?,
        actor,
    )
    .await?;
    let verified: VoucherTemplateType =
        sqlx::query_as("SELECT * FROM voucher_template_types WHERE id=? AND company_id=?")
            .bind(&id)
            .bind(&input.company_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    check_expected(&verified, Some(&result))?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
#[tauri::command]
pub async fn create_voucher_template_type(
    input: CreateTemplateTypeInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<VoucherTemplateType, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_type(input, db.pool(), &actor).await
}
#[tauri::command]
pub async fn get_voucher_templates(
    type_id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<VoucherTemplateWithEntries>, String> {
    let templates: Vec<VoucherTemplate> = sqlx::query_as(
        "SELECT * FROM voucher_templates WHERE type_id=? AND company_id=? ORDER BY name",
    )
    .bind(type_id)
    .bind(company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| e.to_string())?;
    templates
        .into_iter()
        .map(|template| {
            Ok(VoucherTemplateWithEntries {
                entries: read_entries(&template.entries_json)?,
                template,
            })
        })
        .collect()
}
async fn save_template(
    id: Option<&str>,
    input: CreateVoucherTemplateInput,
    expected: Option<&VoucherTemplate>,
    pool: &DbPool,
    actor: &str,
) -> Result<VoucherTemplate, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let original: Option<VoucherTemplate> = if let Some(id) = id {
        let row: VoucherTemplate =
            sqlx::query_as("SELECT * FROM voucher_templates WHERE id=? AND company_id=?")
                .bind(id)
                .bind(&input.company_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| e.to_string())?
                .ok_or("未找到当前账套凭证模板")?;
        check_expected(&row, expected)?;
        Some(row)
    } else {
        None
    };
    validate_voucher_template_input(&input, &mut tx).await?;
    let duplicate: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM voucher_templates WHERE company_id=? AND trim(name)=? AND id<>?",
    )
    .bind(&input.company_id)
    .bind(input.name.trim())
    .bind(id.unwrap_or(""))
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if duplicate > 0 {
        return Err("当前账套已存在同名凭证模板".into());
    }
    let id = id
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if original.is_some() {
        sqlx::query("UPDATE voucher_templates SET type_id=?,name=?,entries_json=? WHERE id=? AND company_id=?").bind(&input.type_id).bind(input.name.trim()).bind(&input.entries_json).bind(&id).bind(&input.company_id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    } else {
        sqlx::query("INSERT INTO voucher_templates(id,type_id,company_id,name,entries_json) VALUES(?,?,?,?,?)").bind(&id).bind(&input.type_id).bind(&input.company_id).bind(input.name.trim()).bind(&input.entries_json).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }
    let result: VoucherTemplate =
        sqlx::query_as("SELECT * FROM voucher_templates WHERE id=? AND company_id=?")
            .bind(&id)
            .bind(&input.company_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if result.name != input.name.trim()
        || result.type_id != input.type_id
        || result.entries_json != input.entries_json
    {
        return Err("模板保存回读不一致".into());
    }
    audit(
        &mut tx,
        &input.company_id,
        "凭证模板",
        &id,
        serde_json::to_value(original).map_err(|e| e.to_string())?,
        serde_json::to_value(&result).map_err(|e| e.to_string())?,
        actor,
    )
    .await?;
    let verified: VoucherTemplate =
        sqlx::query_as("SELECT * FROM voucher_templates WHERE id=? AND company_id=?")
            .bind(&id)
            .bind(&input.company_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    check_expected(&verified, Some(&result))?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
#[tauri::command]
pub async fn create_voucher_template(
    input: CreateVoucherTemplateInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<VoucherTemplate, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_template(None, input, None, db.pool(), &actor).await
}
#[tauri::command]
pub async fn update_voucher_template(
    id: String,
    input: CreateVoucherTemplateInput,
    expected_template: Option<VoucherTemplate>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<VoucherTemplate, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_template(
        Some(&id),
        input,
        expected_template.as_ref(),
        db.pool(),
        &actor,
    )
    .await
}
async fn remove_template(
    id: &str,
    company: &str,
    expected: Option<&VoucherTemplate>,
    pool: &DbPool,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active_company(company, &mut tx).await?;
    let original: VoucherTemplate =
        sqlx::query_as("SELECT * FROM voucher_templates WHERE id=? AND company_id=?")
            .bind(id)
            .bind(company)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("未找到当前账套凭证模板")?;
    check_expected(&original, expected)?;
    let references: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules WHERE voucher_template_id=?")
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if references > 0 {
        return Err("模板仍被匹配规则引用，请先解除关联".into());
    }
    let deleted = sqlx::query("DELETE FROM voucher_templates WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if deleted.rows_affected() != 1 {
        return Err("模板删除对象已改变".into());
    }
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM voucher_templates WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if remaining != 0 {
        return Err("模板删除回读不一致".into());
    }
    audit(
        &mut tx,
        company,
        "凭证模板",
        id,
        serde_json::to_value(&original).map_err(|e| e.to_string())?,
        serde_json::Value::Null,
        actor,
    )
    .await?;
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM voucher_templates WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if remaining != 0 {
        return Err("审计后模板删除回读不一致".into());
    }
    tx.commit().await.map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn delete_voucher_template(
    id: String,
    company_id: String,
    expected_template: Option<VoucherTemplate>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    remove_template(
        &id,
        &company_id,
        expected_template.as_ref(),
        db.pool(),
        &actor,
    )
    .await
}

#[tauri::command]
pub async fn get_common_digests(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<CommonDigest>, String> {
    sqlx::query_as("SELECT * FROM common_digests WHERE company_id=? ORDER BY content")
        .bind(company_id)
        .fetch_all(db.pool())
        .await
        .map_err(|e| e.to_string())
}
async fn save_digest(
    id: Option<&str>,
    input: CreateCommonDigestInput,
    expected: Option<&CommonDigest>,
    deleting: bool,
    pool: &DbPool,
    actor: &str,
) -> Result<Option<CommonDigest>, String> {
    if !deleting && input.content.trim().is_empty() {
        return Err("摘要内容不能为空".into());
    }
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active_company(&input.company_id, &mut tx).await?;
    let original: Option<CommonDigest> = if let Some(id) = id {
        let row: CommonDigest =
            sqlx::query_as("SELECT * FROM common_digests WHERE id=? AND company_id=?")
                .bind(id)
                .bind(&input.company_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| e.to_string())?
                .ok_or("未找到当前账套摘要")?;
        check_expected(&row, expected)?;
        Some(row)
    } else {
        None
    };
    let id = id
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let result = if deleting {
        sqlx::query("DELETE FROM common_digests WHERE id=? AND company_id=?")
            .bind(&id)
            .bind(&input.company_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM common_digests WHERE id=?")
            .bind(&id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        if remaining != 0 {
            return Err("摘要删除回读不一致".into());
        }
        None
    } else {
        let duplicate: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM common_digests WHERE company_id=? AND trim(content)=? AND id<>?",
        )
        .bind(&input.company_id)
        .bind(input.content.trim())
        .bind(&id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        if duplicate > 0 {
            return Err("当前账套已存在相同摘要".into());
        }
        if original.is_some() {
            sqlx::query("UPDATE common_digests SET content=? WHERE id=? AND company_id=?")
                .bind(input.content.trim())
                .bind(&id)
                .bind(&input.company_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        } else {
            sqlx::query("INSERT INTO common_digests(id,company_id,content) VALUES(?,?,?)")
                .bind(&id)
                .bind(&input.company_id)
                .bind(input.content.trim())
                .execute(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        }
        let row: CommonDigest =
            sqlx::query_as("SELECT * FROM common_digests WHERE id=? AND company_id=?")
                .bind(&id)
                .bind(&input.company_id)
                .fetch_one(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;
        if row.content != input.content.trim() {
            return Err("摘要保存回读不一致".into());
        }
        Some(row)
    };
    audit(
        &mut tx,
        &input.company_id,
        "常用摘要",
        &id,
        serde_json::to_value(original).map_err(|e| e.to_string())?,
        serde_json::to_value(&result).map_err(|e| e.to_string())?,
        actor,
    )
    .await?;
    let verified: Option<CommonDigest> =
        sqlx::query_as("SELECT * FROM common_digests WHERE id=? AND company_id=?")
            .bind(&id)
            .bind(&input.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if serde_json::to_value(&verified).map_err(|e| e.to_string())?
        != serde_json::to_value(&result).map_err(|e| e.to_string())?
    {
        return Err("审计后摘要保存回读不一致".into());
    }
    if deleting {
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM common_digests WHERE id=?")
            .bind(&id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        if remaining != 0 {
            return Err("审计后摘要删除回读不一致".into());
        }
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
#[tauri::command]
pub async fn create_common_digest(
    input: CreateCommonDigestInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<CommonDigest, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_digest(None, input, None, false, db.pool(), &actor)
        .await?
        .ok_or("摘要创建未返回对象".into())
}
#[tauri::command]
pub async fn update_common_digest(
    id: String,
    input: CreateCommonDigestInput,
    expected_digest: Option<CommonDigest>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<CommonDigest, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_digest(
        Some(&id),
        input,
        expected_digest.as_ref(),
        false,
        db.pool(),
        &actor,
    )
    .await?
    .ok_or("摘要修改未返回对象".into())
}
#[tauri::command]
pub async fn delete_common_digest(
    id: String,
    company_id: String,
    expected_digest: Option<CommonDigest>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_digest(
        Some(&id),
        CreateCommonDigestInput {
            company_id,
            content: String::new(),
        },
        expected_digest.as_ref(),
        true,
        db.pool(),
        &actor,
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod template_tests {
    use super::*;
    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("template-workflow-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for sql in [
            "INSERT INTO companies(id,code,name) VALUES ('a','A','模板隔离验收'),('b','B','其他账套')",
            "INSERT INTO voucher_template_types(id,company_id,name) VALUES ('type','a','模板分类')",
            "INSERT INTO account_codes(company_id,code,name,parent_code,is_detail,is_enabled) VALUES ('a','ROOT','根',NULL,1,1),('a','LEAF','末级','ROOT',1,1),('a','REV','收入',NULL,1,1),('a','OFF','停用',NULL,1,0),('b','FOREIGN','外账套',NULL,1,1)",
        ] { sqlx::query(sql).execute(db.pool()).await.unwrap(); }
        (db, path)
    }
    fn input(entries: serde_json::Value) -> CreateVoucherTemplateInput {
        CreateVoucherTemplateInput {
            company_id: "a".into(),
            type_id: "type".into(),
            name: "模板".into(),
            entries_json: entries.to_string(),
        }
    }
    fn entries(amount: serde_json::Value) -> serde_json::Value {
        serde_json::json!([
            {"account_code":"LEAF","account_name":"末级旧称","direction":"debit","amount":amount,"summary":"借方"},
            {"account_code":"REV","account_name":"收入","direction":"credit","amount":amount,"summary":"贷方"}
        ])
    }
    async fn finish(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "template workflow fixture");
    }
    #[tokio::test]
    async fn templates_reject_invalid_subjects_and_amounts_instead_of_accepting_partial_patterns() {
        let (db, path) = fixture().await;
        let mut invalid = Vec::new();
        for code in ["ROOT", "OFF", "FOREIGN"] {
            let mut value = entries(serde_json::Value::Null);
            value[0]["account_code"] = code.into();
            invalid.push(value);
        }
        for amount in [0.0, 0.001, 100_000_000_000.0] {
            invalid.push(entries(serde_json::json!(amount)));
        }
        let mut unbalanced = entries(serde_json::json!(0.29));
        unbalanced[1]["amount"] = serde_json::json!(0.28);
        invalid.push(unbalanced);
        let mut accepted = Vec::new();
        for value in invalid {
            if validate_voucher_template_input(
                &input(value.clone()),
                &mut *db.pool().acquire().await.unwrap(),
            )
            .await
            .is_ok()
            {
                accepted.push(value);
            }
        }
        finish(db, path).await;
        assert!(
            accepted.is_empty(),
            "invalid templates accepted: {accepted:?}"
        );
    }

    #[tokio::test]
    async fn template_red_pending_and_unknown_fields_survive_metadata_only_edit() {
        let (db, path) = fixture().await;
        let mut rows = entries(serde_json::json!(20.25));
        rows[0]["future_metadata"] = serde_json::json!({"keep":true});
        rows[0]["quantity"] = serde_json::json!(2);
        rows[0]["unit_price"] = serde_json::json!(10.125);
        rows[0]["doc_number"] = serde_json::json!("原单据");
        let mut six = rows.as_array().unwrap().clone();
        six.extend(
            entries(serde_json::json!(-0.29))
                .as_array()
                .unwrap()
                .clone(),
        );
        six.extend(entries(serde_json::Value::Null).as_array().unwrap().clone());
        let mut value = input(serde_json::json!(six));
        let saved = save_template(None, value.clone(), None, db.pool(), "原维护员")
            .await
            .unwrap();
        value.name = "仅改名称".into();
        let renamed = save_template(
            Some(&saved.id),
            value,
            Some(&saved),
            db.pool(),
            "实际维护员",
        )
        .await
        .unwrap();
        let parsed = read_entries(&renamed.entries_json).unwrap();
        let audit: (String, String) = sqlx::query_as("SELECT operator,detail FROM operation_audit_logs WHERE module_name='凭证模板' AND action='修改'").fetch_one(db.pool()).await.unwrap();
        finish(db, path).await;
        assert_eq!(saved.entries_json, renamed.entries_json);
        assert_eq!(parsed.len(), 6);
        assert_eq!(parsed[2].amount, Some(-0.29));
        assert_eq!(parsed[4].amount, None);
        assert_eq!(
            parsed[0].extra["future_metadata"],
            serde_json::json!({"keep":true})
        );
        assert_eq!(audit.0, "实际维护员");
        let detail: serde_json::Value = serde_json::from_str(&audit.1).unwrap();
        assert_eq!(
            detail["before"]["entries_json"],
            detail["after"]["entries_json"]
        );
    }

    #[tokio::test]
    async fn stale_template_and_referenced_delete_cannot_overwrite_or_remove_current_definition() {
        let (db, path) = fixture().await;
        let value = input(entries(serde_json::Value::Null));
        let saved = save_template(None, value.clone(), None, db.pool(), "维护员")
            .await
            .unwrap();
        sqlx::query("UPDATE voucher_templates SET name='另一窗口新名称' WHERE id=?")
            .bind(&saved.id)
            .execute(db.pool())
            .await
            .unwrap();
        let stale = save_template(Some(&saved.id), value, Some(&saved), db.pool(), "维护员").await;
        let current: VoucherTemplate = sqlx::query_as("SELECT * FROM voucher_templates WHERE id=?")
            .bind(&saved.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO matching_rules(id,company_id,rule_scope,name,condition_text,action_text,voucher_template_id,is_enabled) VALUES('rule','a','bill','引用','条件','动作',?,0)").bind(&saved.id).execute(db.pool()).await.unwrap();
        let deleted = remove_template(&saved.id, "a", Some(&current), db.pool(), "维护员").await;
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM voucher_templates WHERE id=? AND name='另一窗口新名称'",
        )
        .bind(&saved.id)
        .fetch_one(db.pool())
        .await
        .unwrap();
        finish(db, path).await;
        assert!(stale.is_err());
        assert!(deleted.unwrap_err().contains("引用"));
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn template_audit_side_effect_must_roll_back_both_definition_and_success_log() {
        let (db, path) = fixture().await;
        sqlx::query("CREATE TRIGGER template_audit_mutation AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='凭证模板' BEGIN UPDATE voucher_templates SET name='被改变的内容' WHERE id=NEW.object_ref; END").execute(db.pool()).await.unwrap();
        let result = save_template(
            None,
            input(entries(serde_json::Value::Null)),
            None,
            db.pool(),
            "维护员",
        )
        .await;
        let count: (i64, i64) = sqlx::query_as("SELECT (SELECT COUNT(*) FROM voucher_templates),(SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='凭证模板')").fetch_one(db.pool()).await.unwrap();
        finish(db, path).await;
        assert!(
            result.is_err(),
            "audit changed a template after its only readback"
        );
        assert_eq!(count, (0, 0));
    }

    #[tokio::test]
    async fn catalog_names_are_unique_and_digest_updates_require_original_snapshot() {
        let (db, path) = fixture().await;
        let value = || CreateCommonDigestInput {
            company_id: "a".into(),
            content: " 收到货款 ".into(),
        };
        let (left, right) = tokio::join!(
            save_digest(None, value(), None, false, db.pool(), "甲"),
            save_digest(None, value(), None, false, db.pool(), "乙")
        );
        assert_ne!(left.is_ok(), right.is_ok());
        let saved = left.or(right).unwrap().unwrap();
        let missing = save_digest(Some(&saved.id), value(), None, false, db.pool(), "维护员").await;
        let mut changed = value();
        changed.content = "新摘要".into();
        let updated = save_digest(
            Some(&saved.id),
            changed,
            Some(&saved),
            false,
            db.pool(),
            "维护员",
        )
        .await
        .unwrap()
        .unwrap();
        let stale = save_digest(
            Some(&saved.id),
            value(),
            Some(&saved),
            true,
            db.pool(),
            "维护员",
        )
        .await;
        let duplicate = save_type(
            CreateTemplateTypeInput {
                company_id: "a".into(),
                name: "模板分类".into(),
                sort_order: Some(1),
            },
            db.pool(),
            "维护员",
        )
        .await;
        finish(db, path).await;
        assert!(missing.is_err());
        assert!(stale.is_err());
        assert!(duplicate.is_err());
        assert_eq!(updated.content, "新摘要");
    }

    #[tokio::test]
    async fn template_dimensions_are_owned_enabled_and_linked_without_rewriting_snapshot_rate() {
        let (db, path) = fixture().await;
        for sql in [
            "INSERT INTO auxiliary_categories(id,company_id,name,code) VALUES('cat','a','客户','customer'),('foreign-cat','b','其他客户','customer')",
            "INSERT INTO auxiliary_items(id,company_id,category_id,code,name,is_enabled) VALUES('customer','a','cat','C1','本客户',1),('off-customer','a','cat','C2','停用客户',0),('foreign-customer','b','foreign-cat','C3','其他账套客户',1)",
            "INSERT INTO account_auxiliary_links(id,company_id,account_code,auxiliary_category_id) VALUES('link','a','LEAF','cat')",
            "INSERT INTO currencies(id,company_id,code,name,exchange_rate) VALUES('usd','a','USD','美元',7.2),('foreign-usd','b','USD','美元',7.2)",
        ] { sqlx::query(sql).execute(db.pool()).await.unwrap(); }
        let mut valid = entries(serde_json::Value::Null);
        valid[0]["auxiliary_type"] = "cat".into();
        valid[0]["auxiliary_id"] = "customer".into();
        valid[0]["currency_id"] = "usd".into();
        valid[0]["exchange_rate"] = serde_json::json!(7.25);
        let saved = save_template(None, input(valid.clone()), None, db.pool(), "维护员")
            .await
            .unwrap();
        let mut invalid = Vec::new();
        for id in ["off-customer", "foreign-customer"] {
            let mut row = valid.clone();
            row[0]["auxiliary_id"] = id.into();
            invalid.push(row);
        }
        let mut row = valid.clone();
        row[0]["currency_id"] = "foreign-usd".into();
        invalid.push(row);
        let mut row = valid;
        row[0]["exchange_rate"] = serde_json::json!(0);
        invalid.push(row);
        let mut accepted = 0;
        for row in invalid {
            if validate_voucher_template_input(
                &input(row),
                &mut *db.pool().acquire().await.unwrap(),
            )
            .await
            .is_ok()
            {
                accepted += 1;
            }
        }
        finish(db, path).await;
        assert_eq!(accepted, 0);
        assert_eq!(
            read_entries(&saved.entries_json).unwrap()[0].exchange_rate,
            Some(7.25)
        );
    }
}
