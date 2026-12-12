use crate::commands::auth::authenticated_actor;
use crate::db::{Database, DbPool};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::State;
async fn tag_on(
    connection: &mut sqlx::SqliteConnection,
    id: &str,
    company: &str,
) -> Result<BusinessTag, String> {
    sqlx::query_as("SELECT * FROM business_tags WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_optional(connection)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("标签不存在或不属于当前账套".into())
}
fn same_tag(left: &BusinessTag, right: &BusinessTag) -> Result<(), String> {
    if serde_json::to_value(left).map_err(|e| e.to_string())?
        != serde_json::to_value(right).map_err(|e| e.to_string())?
    {
        return Err("标签原定义已变化，请刷新后重新核对".into());
    }
    Ok(())
}
async fn save_tag(
    pool: &DbPool,
    id: Option<&str>,
    input: BusinessTagInput,
    actor: &str,
) -> Result<BusinessTag, String> {
    validate(&input)?;
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let active: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM companies WHERE id=? AND is_active=1 AND is_deleted=0)",
    )
    .bind(&input.company_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if !active {
        return Err("账套不存在、已停用或已删除".into());
    }
    let original = if let Some(id) = id {
        let row = tag_on(&mut tx, id, &input.company_id).await?;
        same_tag(
            input
                .expected_tag
                .as_ref()
                .ok_or("缺少标签原定义，请重新读取")?,
            &row,
        )?;
        Some(row)
    } else {
        if input.expected_tag.is_some() {
            return Err("新增标签不能附带其他原定义".into());
        }
        None
    };
    let tokens = |value: &str| {
        value
            .split(['、', ',', '/', '|'])
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let old_tokens = original
        .as_ref()
        .map(|row| tokens(&row.applicable_modules))
        .unwrap_or_default();
    if tokens(&input.applicable_modules)
        .iter()
        .any(|v| !["发票", "流水", "凭证"].contains(&v.as_str()) && !old_tokens.contains(v))
    {
        return Err("适用范围包含未实现的新模块".into());
    }
    if !["蓝色", "绿色", "橙色", "红色", "灰色"].contains(&input.color_name.as_str())
        && original
            .as_ref()
            .is_none_or(|row| row.color_name != input.color_name)
    {
        return Err("颜色标识无效".into());
    }
    let id = original
        .as_ref()
        .map(|row| row.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let after = BusinessTag {
        id: id.clone(),
        company_id: input.company_id.clone(),
        name: input.name.trim().into(),
        applicable_modules: input.applicable_modules,
        color_name: input.color_name,
        auto_rule: input.auto_rule,
        remarks: input.remarks,
        is_enabled: input
            .is_enabled
            .unwrap_or(original.as_ref().map(|row| row.is_enabled).unwrap_or(1)),
        usage_count: original.as_ref().map(|row| row.usage_count).unwrap_or(0),
        created_at: original
            .as_ref()
            .map(|row| row.created_at.clone())
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339()),
        updated_at: chrono::Utc::now().to_rfc3339(),
    };
    if original.is_some() {
        sqlx::query("UPDATE business_tags SET name=?,applicable_modules=?,color_name=?,auto_rule=?,remarks=?,is_enabled=?,updated_at=? WHERE id=? AND company_id=?").bind(&after.name).bind(&after.applicable_modules).bind(&after.color_name).bind(&after.auto_rule).bind(&after.remarks).bind(after.is_enabled).bind(&after.updated_at).bind(&after.id).bind(&after.company_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    } else {
        sqlx::query("INSERT INTO business_tags(id,company_id,name,applicable_modules,color_name,auto_rule,remarks,is_enabled,usage_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(&after.id).bind(&after.company_id).bind(&after.name).bind(&after.applicable_modules).bind(&after.color_name).bind(&after.auto_rule).bind(&after.remarks).bind(after.is_enabled).bind(after.usage_count).bind(&after.created_at).bind(&after.updated_at).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    same_tag(&after, &tag_on(&mut tx, &id, &after.company_id).await?)?;
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'业务标签',?,?,'normal','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&after.company_id).bind(if original.is_some(){"修改标签登记"}else{"新增标签登记"}).bind(&id).bind(serde_json::json!({"before":original,"after":after}).to_string()).bind(actor).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    same_tag(&after, &tag_on(&mut tx, &id, &after.company_id).await?)?;
    let still_active: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM companies WHERE id=? AND is_active=1 AND is_deleted=0)",
    )
    .bind(&after.company_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if !still_active {
        return Err("审计后账套已停用或删除，标签变更已回滚".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(after)
}
#[tauri::command]
pub async fn create_business_tag(
    input: BusinessTagInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<BusinessTag, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_tag(db.pool(), None, input, &actor).await
}
#[tauri::command]
pub async fn update_business_tag(
    id: String,
    input: BusinessTagInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<BusinessTag, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_tag(db.pool(), Some(&id), input, &actor).await
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct BusinessTag {
    pub id: String,
    pub company_id: String,
    pub name: String,
    pub applicable_modules: String,
    pub color_name: String,
    pub auto_rule: Option<String>,
    pub usage_count: i32,
    pub remarks: Option<String>,
    pub is_enabled: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BusinessTagInput {
    pub company_id: String,
    pub name: String,
    pub applicable_modules: String,
    pub color_name: String,
    pub auto_rule: Option<String>,
    pub remarks: Option<String>,
    pub is_enabled: Option<i32>,
    pub expected_tag: Option<BusinessTag>,
}

fn validate(input: &BusinessTagInput) -> Result<(), String> {
    if input.name.trim().is_empty()
        || input.applicable_modules.trim().is_empty()
        || input.color_name.trim().is_empty()
    {
        return Err("标签名称、适用模块和颜色标识不能为空".to_string());
    }
    if input.name.chars().count() > 100
        || input.applicable_modules.chars().count() > 4000
        || input.color_name.chars().count() > 100
        || input
            .auto_rule
            .as_ref()
            .is_some_and(|v| v.chars().count() > 4000)
        || input
            .remarks
            .as_ref()
            .is_some_and(|v| v.chars().count() > 4000)
        || input.is_enabled.is_some_and(|v| ![0, 1].contains(&v))
    {
        return Err("标签字段超长或状态无效".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn get_business_tags(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<BusinessTag>, String> {
    sqlx::query_as(
        "SELECT * FROM business_tags WHERE company_id = ? ORDER BY is_enabled DESC, name",
    )
    .bind(company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|error| format!("查询业务标签失败: {error}"))
}

#[tauri::command]
pub async fn delete_business_tag(
    id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let usage_count: i64 = sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM invoice_tags WHERE tag_id = ? AND company_id = ?) + (SELECT COUNT(*) FROM voucher_tags WHERE tag_id = ? AND company_id = ?) + (SELECT COUNT(*) FROM bank_transaction_tags WHERE tag_id = ? AND company_id = ?)")
        .bind(&id).bind(&company_id)
        .bind(&id).bind(&company_id)
        .bind(&id).bind(&company_id).fetch_one(db.pool()).await.map_err(|error| format!("校验业务标签使用情况失败: {error}"))?;
    if usage_count > 0 {
        return Err("该标签已关联业务记录，请先移除关联后再删除".to_string());
    }
    let result = sqlx::query("DELETE FROM business_tags WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(company_id)
        .execute(db.pool())
        .await
        .map_err(|error| format!("删除业务标签失败: {error}"))?;
    if result.rows_affected() == 0 {
        return Err("业务标签不存在或不属于当前账套".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn get_invoice_tag_ids(
    invoice_id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<String>, String> {
    sqlx::query_scalar(
        "SELECT tag_id FROM invoice_tags WHERE invoice_id = ? AND company_id = ? ORDER BY tag_id",
    )
    .bind(invoice_id)
    .bind(company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|error| format!("查询发票标签失败: {error}"))
}

#[tauri::command]
pub async fn replace_invoice_tags(
    invoice_id: String,
    company_id: String,
    tag_ids: Vec<String>,
    db: State<'_, Database>,
) -> Result<Vec<String>, String> {
    replace_invoice_tags_record(invoice_id, company_id, tag_ids, db.pool()).await
}

async fn replace_invoice_tags_record(
    invoice_id: String,
    company_id: String,
    tag_ids: Vec<String>,
    pool: &DbPool,
) -> Result<Vec<String>, String> {
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("开始发票标签事务失败: {error}"))?;
    let invoice_exists: Option<(String,)> =
        sqlx::query_as("SELECT id FROM invoices WHERE id = ? AND company_id = ?")
            .bind(&invoice_id)
            .bind(&company_id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|error| format!("校验发票失败: {error}"))?;
    if invoice_exists.is_none() {
        return Err("发票不存在或不属于当前账套".to_string());
    }
    let mut seen_ids = HashSet::new();
    let distinct_ids: Vec<String> = tag_ids
        .into_iter()
        .filter(|id| !id.trim().is_empty() && seen_ids.insert(id.clone()))
        .collect();
    for tag_id in &distinct_ids {
        let tag_exists: Option<(String,)> =
            sqlx::query_as("SELECT id FROM business_tags WHERE id = ? AND company_id = ?")
                .bind(tag_id)
                .bind(&company_id)
                .fetch_optional(&mut *transaction)
                .await
                .map_err(|error| format!("校验业务标签失败: {error}"))?;
        if tag_exists.is_none() {
            return Err("标签不存在或不属于当前账套".to_string());
        }
    }
    sqlx::query("DELETE FROM invoice_tags WHERE invoice_id = ? AND company_id = ?")
        .bind(&invoice_id)
        .bind(&company_id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("清理发票标签失败: {error}"))?;
    for tag_id in &distinct_ids {
        sqlx::query("INSERT INTO invoice_tags (invoice_id, tag_id, company_id) VALUES (?, ?, ?)")
            .bind(&invoice_id)
            .bind(tag_id)
            .bind(&company_id)
            .execute(&mut *transaction)
            .await
            .map_err(|error| format!("保存发票标签失败: {error}"))?;
    }
    sqlx::query("UPDATE business_tags SET usage_count = (SELECT COUNT(*) FROM invoice_tags WHERE tag_id = business_tags.id) + (SELECT COUNT(*) FROM voucher_tags WHERE tag_id = business_tags.id) + (SELECT COUNT(*) FROM bank_transaction_tags WHERE tag_id = business_tags.id), updated_at = datetime('now') WHERE company_id = ?")
        .bind(&company_id).execute(&mut *transaction).await.map_err(|error| format!("更新标签使用次数失败: {error}"))?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("提交发票标签事务失败: {error}"))?;
    Ok(distinct_ids)
}

#[tauri::command]
pub async fn get_voucher_tag_ids(
    voucher_id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<String>, String> {
    sqlx::query_scalar(
        "SELECT tag_id FROM voucher_tags WHERE voucher_id = ? AND company_id = ? ORDER BY tag_id",
    )
    .bind(voucher_id)
    .bind(company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|error| format!("查询凭证标签失败: {error}"))
}

#[tauri::command]
pub async fn replace_voucher_tags(
    voucher_id: String,
    company_id: String,
    tag_ids: Vec<String>,
    db: State<'_, Database>,
) -> Result<Vec<String>, String> {
    let mut transaction = db
        .pool()
        .begin()
        .await
        .map_err(|error| format!("开始凭证标签事务失败: {error}"))?;
    let voucher_exists: Option<(String,)> =
        sqlx::query_as("SELECT id FROM vouchers WHERE id = ? AND company_id = ?")
            .bind(&voucher_id)
            .bind(&company_id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|error| format!("校验凭证失败: {error}"))?;
    if voucher_exists.is_none() {
        return Err("凭证不存在或不属于当前账套".to_string());
    }
    let mut seen_ids = HashSet::new();
    let distinct_ids: Vec<String> = tag_ids
        .into_iter()
        .filter(|id| !id.trim().is_empty() && seen_ids.insert(id.clone()))
        .collect();
    for tag_id in &distinct_ids {
        let tag_exists: Option<(String,)> =
            sqlx::query_as("SELECT id FROM business_tags WHERE id = ? AND company_id = ?")
                .bind(tag_id)
                .bind(&company_id)
                .fetch_optional(&mut *transaction)
                .await
                .map_err(|error| format!("校验业务标签失败: {error}"))?;
        if tag_exists.is_none() {
            return Err("标签不存在或不属于当前账套".to_string());
        }
    }
    sqlx::query("DELETE FROM voucher_tags WHERE voucher_id = ? AND company_id = ?")
        .bind(&voucher_id)
        .bind(&company_id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("清理凭证标签失败: {error}"))?;
    for tag_id in &distinct_ids {
        sqlx::query("INSERT INTO voucher_tags (voucher_id, tag_id, company_id) VALUES (?, ?, ?)")
            .bind(&voucher_id)
            .bind(tag_id)
            .bind(&company_id)
            .execute(&mut *transaction)
            .await
            .map_err(|error| format!("保存凭证标签失败: {error}"))?;
    }
    sqlx::query("UPDATE business_tags SET usage_count = (SELECT COUNT(*) FROM invoice_tags WHERE tag_id = business_tags.id) + (SELECT COUNT(*) FROM voucher_tags WHERE tag_id = business_tags.id) + (SELECT COUNT(*) FROM bank_transaction_tags WHERE tag_id = business_tags.id), updated_at = datetime('now') WHERE company_id = ?")
        .bind(&company_id).execute(&mut *transaction).await.map_err(|error| format!("更新标签使用次数失败: {error}"))?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("提交凭证标签事务失败: {error}"))?;
    Ok(distinct_ids)
}

#[tauri::command]
pub async fn get_bank_transaction_tag_ids(
    bank_transaction_id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<String>, String> {
    sqlx::query_scalar("SELECT tag_id FROM bank_transaction_tags WHERE bank_transaction_id = ? AND company_id = ? ORDER BY tag_id")
        .bind(bank_transaction_id).bind(company_id).fetch_all(db.pool()).await.map_err(|error| format!("查询银行流水标签失败: {error}"))
}

#[tauri::command]
pub async fn replace_bank_transaction_tags(
    bank_transaction_id: String,
    company_id: String,
    tag_ids: Vec<String>,
    db: State<'_, Database>,
) -> Result<Vec<String>, String> {
    let mut transaction = db
        .pool()
        .begin()
        .await
        .map_err(|error| format!("开始流水标签事务失败: {error}"))?;
    let transaction_exists: Option<(String,)> =
        sqlx::query_as("SELECT id FROM bank_transactions WHERE id = ? AND company_id = ?")
            .bind(&bank_transaction_id)
            .bind(&company_id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|error| format!("校验银行流水失败: {error}"))?;
    if transaction_exists.is_none() {
        return Err("银行流水不存在或不属于当前账套".to_string());
    }
    let mut seen_ids = HashSet::new();
    let distinct_ids: Vec<String> = tag_ids
        .into_iter()
        .filter(|id| !id.trim().is_empty() && seen_ids.insert(id.clone()))
        .collect();
    for tag_id in &distinct_ids {
        let tag_exists: Option<(String,)> =
            sqlx::query_as("SELECT id FROM business_tags WHERE id = ? AND company_id = ?")
                .bind(tag_id)
                .bind(&company_id)
                .fetch_optional(&mut *transaction)
                .await
                .map_err(|error| format!("校验业务标签失败: {error}"))?;
        if tag_exists.is_none() {
            return Err("标签不存在或不属于当前账套".to_string());
        }
    }
    sqlx::query(
        "DELETE FROM bank_transaction_tags WHERE bank_transaction_id = ? AND company_id = ?",
    )
    .bind(&bank_transaction_id)
    .bind(&company_id)
    .execute(&mut *transaction)
    .await
    .map_err(|error| format!("清理银行流水标签失败: {error}"))?;
    for tag_id in &distinct_ids {
        sqlx::query("INSERT INTO bank_transaction_tags (bank_transaction_id, tag_id, company_id) VALUES (?, ?, ?)").bind(&bank_transaction_id).bind(tag_id).bind(&company_id).execute(&mut *transaction).await.map_err(|error| format!("保存银行流水标签失败: {error}"))?;
    }
    sqlx::query("UPDATE business_tags SET usage_count = (SELECT COUNT(*) FROM invoice_tags WHERE tag_id = business_tags.id) + (SELECT COUNT(*) FROM voucher_tags WHERE tag_id = business_tags.id) + (SELECT COUNT(*) FROM bank_transaction_tags WHERE tag_id = business_tags.id), updated_at = datetime('now') WHERE company_id = ?")
        .bind(&company_id).execute(&mut *transaction).await.map_err(|error| format!("更新标签使用次数失败: {error}"))?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("提交流水标签事务失败: {error}"))?;
    Ok(distinct_ids)
}

#[cfg(test)]
mod tests {
    use super::replace_invoice_tags_record;
    use crate::db::Database;

    #[test]
    fn tag_definition_rejects_invalid_state_flags() {
        let input = serde_json::json!({"company_id":"a","name":"测试标签","applicable_modules":"凭证","color_name":"蓝色","is_enabled":2});
        assert!(
            super::validate(&serde_json::from_value(input).unwrap()).is_err(),
            "invalid tag state was accepted"
        );
    }
    #[tokio::test]
    async fn tag_post_audit_company_disable_rolls_back_definition_and_log() {
        let path = std::env::temp_dir().join(format!("tag-audit-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query("INSERT INTO companies(id,code,name) VALUES('a','A','隔离标签企业')")
            .execute(db.pool())
            .await
            .unwrap();
        let value = serde_json::json!({"company_id":"a","name":"原标签","applicable_modules":"凭证","color_name":"蓝色","is_enabled":1});
        let row = super::save_tag(
            db.pool(),
            None,
            serde_json::from_value(value.clone()).unwrap(),
            "隔离事务复核员",
        )
        .await
        .unwrap();
        sqlx::query("CREATE TRIGGER disable_after_tag_audit AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='业务标签' BEGIN UPDATE companies SET is_active=0 WHERE id=NEW.company_id; END").execute(db.pool()).await.unwrap();
        let mut input = value;
        input["expected_tag"] = serde_json::to_value(&row).unwrap();
        input["name"] = "不应保存的变更".into();
        assert!(
            super::save_tag(
                db.pool(),
                Some(&row.id),
                serde_json::from_value(input).unwrap(),
                "隔离事务复核员"
            )
            .await
            .is_err(),
            "tag committed after its company was disabled during audit"
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT name FROM business_tags WHERE id=?")
                .bind(&row.id)
                .fetch_one(db.pool())
                .await
                .unwrap(),
            "原标签"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='业务标签'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            1
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "tag audit rollback");
    }
    #[tokio::test]
    async fn tag_update_rejects_a_stale_complete_original() {
        use tauri::Manager;
        let path = std::env::temp_dir().join(format!("tag-original-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query("INSERT INTO companies(id,code,name) VALUES('a','A','隔离标签企业')")
            .execute(db.pool())
            .await
            .unwrap();
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "tag-admin".into(),
                real_name: "标签复核员".into(),
                password: password.clone(),
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let token = login(
            LoginRequest {
                username: "tag-admin".into(),
                password,
            },
            app.state::<Database>(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        let value = serde_json::json!({"company_id":"a","name":"原标签","applicable_modules":"凭证","color_name":"蓝色","is_enabled":1});
        let row = super::create_business_tag(
            serde_json::from_value(value.clone()).unwrap(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let mut input = value;
        input["expected_tag"] = serde_json::to_value(&row).unwrap();
        input["name"] = "已保存标签".into();
        super::update_business_tag(
            row.id.clone(),
            serde_json::from_value(input.clone()).unwrap(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        input["name"] = "不能覆盖的旧标签".into();
        assert!(
            super::update_business_tag(
                row.id,
                serde_json::from_value(input).unwrap(),
                token,
                app.state::<Database>()
            )
            .await
            .is_err(),
            "stale original replaced the saved tag"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "tag original guard");
    }

    #[tokio::test]
    async fn failed_invoice_tag_replacement_preserves_existing_assignments() {
        let data_dir = std::env::temp_dir().join(format!(
            "accounting-business-tag-test-{}",
            uuid::Uuid::new_v4()
        ));
        let database = Database::new(data_dir.clone())
            .await
            .expect("initializes test database");
        for statement in [
            "INSERT INTO companies (id, code, name) VALUES ('company-1', 'C001', '测试企业')",
            "INSERT INTO invoices (id, company_id, invoice_type, invoice_no, invoice_date) VALUES ('invoice-1', 'company-1', 'input', 'INV-001', '2026-06-01')",
            "INSERT INTO business_tags (id, company_id, name, applicable_modules, color_name, usage_count) VALUES ('tag-old', 'company-1', '原标签', '发票', '蓝色', 1)",
            "INSERT INTO business_tags (id, company_id, name, applicable_modules, color_name, usage_count) VALUES ('tag-new', 'company-1', '新标签', '发票', '绿色', 0)",
            "INSERT INTO invoice_tags (invoice_id, tag_id, company_id) VALUES ('invoice-1', 'tag-old', 'company-1')",
            "CREATE TRIGGER reject_new_invoice_tag BEFORE INSERT ON invoice_tags WHEN NEW.tag_id = 'tag-new' BEGIN SELECT RAISE(ABORT, 'forced tag failure'); END",
        ] {
            sqlx::query(statement)
                .execute(database.pool())
                .await
                .expect("prepares tag replacement test");
        }

        let result = replace_invoice_tags_record(
            "invoice-1".to_string(),
            "company-1".to_string(),
            vec!["tag-new".to_string()],
            database.pool(),
        )
        .await;
        assert!(result.is_err(), "forced replacement failure must surface");

        let assignments: Vec<String> = sqlx::query_scalar(
            "SELECT tag_id FROM invoice_tags WHERE invoice_id = 'invoice-1' ORDER BY tag_id",
        )
        .fetch_all(database.pool())
        .await
        .expect("reads preserved tag assignments");
        let usage: Vec<(String, i32)> = sqlx::query_as(
            "SELECT id, usage_count FROM business_tags WHERE company_id = 'company-1' ORDER BY id",
        )
        .fetch_all(database.pool())
        .await
        .expect("reads preserved usage counts");
        assert_eq!(assignments, vec!["tag-old".to_string()]);
        assert_eq!(
            usage,
            vec![("tag-new".to_string(), 0), ("tag-old".to_string(), 1)]
        );

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(&data_dir, "removes test data directory");
    }
}
