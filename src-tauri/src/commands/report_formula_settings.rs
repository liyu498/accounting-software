use super::periods::{ReportItem, ReportTemplate, UpdateReportItemInput};
use crate::db::DbPool;
use serde::Serialize;

pub(super) fn formula_terms(formula: &str) -> Result<Vec<(i32, String)>, String> {
    let source = formula.trim();
    if source.is_empty() || source.len() > 65536 {
        return Err("公式不能为空或超出长度范围".into());
    }
    let mut result = Vec::new();
    let mut sign = 1;
    let mut token = String::new();
    for (index, ch) in source.chars().chain(std::iter::once('+')).enumerate() {
        if ch == '+' || ch == '-' {
            if index == 0 {
                sign = if ch == '-' { -1 } else { 1 };
                continue;
            }
            let pieces: Vec<_> = token.trim().split(':').map(str::trim).collect();
            let code = pieces.last().copied().unwrap_or("");
            let rule = if pieces.len() == 2 { pieces[0] } else { "" };
            if pieces.len() > 2
                || ![
                    "",
                    "opening",
                    "debit",
                    "credit",
                    "cdebit",
                    "ccredit",
                    "closing_d",
                    "closing_c",
                ]
                .contains(&rule)
                || code.is_empty()
                || !code
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '_' || c == '.')
            {
                return Err("公式仅支持真实科目和已支持取数类型的加减运算".into());
            }
            result.push((
                sign,
                if rule.is_empty() {
                    code.into()
                } else {
                    format!("{rule}:{code}")
                },
            ));
            token.clear();
            sign = if ch == '-' { -1 } else { 1 };
        } else {
            token.push(ch);
        }
    }
    Ok(result)
}

pub(super) async fn accessible_template(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    id: &str,
    mutable: bool,
) -> Result<ReportTemplate, String> {
    let row: ReportTemplate = sqlx::query_as("SELECT t.* FROM report_templates t JOIN companies c ON c.id=? AND c.accounting_system=t.accounting_system WHERE t.id=? AND (t.company_id=c.id OR (t.company_id IS NULL AND t.is_system=1))")
        .bind(company).bind(id).fetch_optional(&mut *connection).await.map_err(|e|e.to_string())?.ok_or("报表模板不存在或不属于当前账套会计准则")?;
    if mutable {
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
        if row.is_system != 0 || row.company_id.as_deref() != Some(company) {
            return Err("系统标准模板只读，请先复制为当前账套模板后再修改".into());
        }
    }
    Ok(row)
}
fn equal<T: Serialize>(current: &T, expected: &T) -> Result<(), String> {
    if serde_json::to_value(current).map_err(|e| e.to_string())?
        != serde_json::to_value(expected).map_err(|e| e.to_string())?
    {
        return Err("报表定义已发生变化，请刷新后重新复核".into());
    }
    Ok(())
}
pub(super) async fn validate_item(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    item: &ReportItem,
) -> Result<(), String> {
    if item.item_code.trim().is_empty()
        || item.item_name.trim().is_empty()
        || !(1..=9).contains(&item.item_level)
        || !(0..=9999).contains(&item.sort_order)
        || ![0, 1].contains(&item.is_total)
        || ![-1, 1].contains(&item.calculation_sign)
        || ![0, 1].contains(&item.is_enabled)
    {
        return Err("报表项目名称、编码、层级、排序或汇总方向无效".into());
    }
    let duplicate: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM report_items WHERE template_id=? AND item_code=? AND id<>?",
    )
    .bind(&item.template_id)
    .bind(item.item_code.trim())
    .bind(&item.id)
    .fetch_one(&mut *connection)
    .await
    .map_err(|e| e.to_string())?;
    if duplicate > 0 {
        return Err("当前报表模板已存在该项目编码".into());
    }
    if let Some(parent) = &item.parent_id {
        let level: Option<i32> =
            sqlx::query_scalar("SELECT item_level FROM report_items WHERE id=? AND template_id=?")
                .bind(parent)
                .bind(&item.template_id)
                .fetch_optional(&mut *connection)
                .await
                .map_err(|e| e.to_string())?;
        if level != Some(item.item_level - 1) || parent == &item.id {
            return Err("上级项目不存在或层级不一致".into());
        }
    }
    if let Some(formula) = &item.formula {
        for (_, token) in formula_terms(formula)? {
            let code = token
                .split_once(':')
                .map(|(_, code)| code)
                .unwrap_or(&token);
            let owned: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM account_codes WHERE company_id=? AND code=? AND is_enabled=1",
            )
            .bind(company)
            .bind(code)
            .fetch_one(&mut *connection)
            .await
            .map_err(|e| e.to_string())?;
            if owned != 1 {
                return Err(format!("公式科目 {code} 不存在、已停用或不属于当前账套"));
            }
        }
    }
    Ok(())
}
async fn note(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    template: &str,
    id: Option<&str>,
    action: &str,
    before: serde_json::Value,
    after: serde_json::Value,
    actor: &str,
) -> Result<(), String> {
    if id.is_some() {
        let before_item: Option<ReportItem> =
            serde_json::from_value(before.clone()).map_err(|e| e.to_string())?;
        let after_item: Option<ReportItem> =
            serde_json::from_value(after.clone()).map_err(|e| e.to_string())?;
        super::periods::write_report_formula_note(
            connection,
            company,
            template,
            id,
            action,
            before_item.as_ref(),
            after_item.as_ref(),
            actor,
        )
        .await?;
    } else {
        sqlx::query("INSERT INTO report_formula_notes(id,company_id,template_id,report_item_id,action,before_json,after_json,operator) VALUES(?,?,?,?,?,?,?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(company).bind(template).bind(id).bind(action).bind(if before.is_null(){None}else{Some(before.to_string())}).bind(if after.is_null(){None}else{Some(after.to_string())}).bind(actor).execute(&mut *connection).await.map_err(|e|e.to_string())?;
    }
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'报表公式',?,?,'high','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(company).bind(action).bind(id.unwrap_or(template)).bind(serde_json::json!({"template_id":template,"before":before,"after":after}).to_string()).bind(actor).execute(connection).await.map_err(|e|e.to_string())?;
    Ok(())
}
fn trimmed(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub(super) async fn save_item(
    pool: &DbPool,
    company: &str,
    mut item: ReportItem,
    original: Option<ReportItem>,
    actor: &str,
) -> Result<ReportItem, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let template = accessible_template(&mut tx, company, &item.template_id, true).await?;
    if let Some(expected) = &original {
        let current: ReportItem =
            sqlx::query_as("SELECT * FROM report_items WHERE id=? AND template_id=?")
                .bind(&item.id)
                .bind(&item.template_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| e.to_string())?
                .ok_or("报表项目已删除或归属改变")?;
        equal(&current, expected)?;
        if item.item_code != current.item_code
            || item.item_level != current.item_level
            || item.parent_id != current.parent_id
        {
            return Err("已有项目编码和层级须保留原定义".into());
        }
    }
    item.formula = trimmed(item.formula);
    item.line_number = trimmed(item.line_number);
    item.item_name = item.item_name.trim().into();
    item.item_code = item.item_code.trim().into();
    validate_item(&mut tx, company, &item).await?;
    if (item.is_total == 1 || item.is_enabled == 0)
        && matches!(template.report_type.as_str(), "cash_flow" | "equity_change")
    {
        let references:i64 = sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules WHERE company_id=? AND rule_scope=? AND cash_flow_item_code=?").bind(company).bind(&template.report_type).bind(&item.item_code).fetch_one(&mut *tx).await.map_err(|e|e.to_string())?;
        if references > 0 {
            return Err("项目仍被报表映射规则引用，不能停用或改为汇总项目".into());
        }
    }
    if original.is_some() {
        sqlx::query("UPDATE report_items SET item_name = ?, formula = ?, sort_order = ?, is_total = ?, line_number = ?, calculation_sign = ?, is_enabled = ? WHERE id = ? AND template_id = ?")
            .bind(&item.item_name).bind(&item.formula).bind(item.sort_order).bind(item.is_total).bind(&item.line_number).bind(item.calculation_sign).bind(item.is_enabled).bind(&item.id).bind(&item.template_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    } else {
        sqlx::query("INSERT INTO report_items (id, template_id, item_code, item_name, parent_id, item_level, sort_order, is_total, formula, line_number, calculation_sign, is_enabled) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
            .bind(&item.id).bind(&item.template_id).bind(&item.item_code).bind(&item.item_name).bind(&item.parent_id).bind(item.item_level).bind(item.sort_order).bind(item.is_total).bind(&item.formula).bind(&item.line_number).bind(item.calculation_sign).bind(item.is_enabled).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    let stored: ReportItem =
        sqlx::query_as("SELECT * FROM report_items WHERE id=? AND template_id=?")
            .bind(&item.id)
            .bind(&item.template_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    equal(&stored, &item)?;
    note(
        &mut tx,
        company,
        &item.template_id,
        Some(&item.id),
        if original.is_some() {
            "update"
        } else {
            "create"
        },
        serde_json::to_value(original).map_err(|e| e.to_string())?,
        serde_json::to_value(&stored).map_err(|e| e.to_string())?,
        actor,
    )
    .await?;
    let verified: ReportItem =
        sqlx::query_as("SELECT * FROM report_items WHERE id=? AND template_id=?")
            .bind(&item.id)
            .bind(&item.template_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    equal(&verified, &item)?;
    accessible_template(&mut tx, company, &item.template_id, true).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(verified)
}

pub(super) async fn update_item(
    pool: &DbPool,
    company: &str,
    input: UpdateReportItemInput,
    actor: &str,
) -> Result<ReportItem, String> {
    let original = input
        .expected_item
        .ok_or("缺少报表项目原始快照，请刷新后重新维护")?;
    if input.id != original.id {
        return Err("原始项目与修改对象不一致".into());
    }
    let item = ReportItem {
        item_name: input
            .item_name
            .unwrap_or_else(|| original.item_name.clone()),
        formula: input.formula.or_else(|| original.formula.clone()),
        sort_order: input.sort_order.unwrap_or(original.sort_order),
        is_total: input.is_total.unwrap_or(original.is_total),
        line_number: input.line_number.or_else(|| original.line_number.clone()),
        calculation_sign: input.calculation_sign.unwrap_or(original.calculation_sign),
        is_enabled: input.is_enabled.unwrap_or(original.is_enabled),
        ..original.clone()
    };
    save_item(pool, company, item, Some(original), actor).await
}
pub(super) async fn delete_item(
    pool: &DbPool,
    company: &str,
    id: &str,
    expected: Option<ReportItem>,
    actor: &str,
) -> Result<(), String> {
    let expected = expected.ok_or("缺少报表项目原始快照，请刷新后重新维护")?;
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let template = accessible_template(&mut tx, company, &expected.template_id, true).await?;
    let current: ReportItem =
        sqlx::query_as("SELECT * FROM report_items WHERE id=? AND template_id=?")
            .bind(id)
            .bind(&expected.template_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("报表项目已删除或归属改变")?;
    equal(&current, &expected)?;
    let children: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM report_items WHERE parent_id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let mappings: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM report_account_mappings WHERE report_item_id=?")
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    let rules:i64 = sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules WHERE company_id=? AND rule_scope=? AND cash_flow_item_code=?").bind(company).bind(&template.report_type).bind(&current.item_code).fetch_one(&mut *tx).await.map_err(|e|e.to_string())?;
    if children > 0 || mappings > 0 || rules > 0 {
        return Err("项目仍有下级项目、科目映射或报表映射规则引用，不能删除".into());
    }
    sqlx::query("DELETE FROM report_items WHERE id=? AND template_id=?")
        .bind(id)
        .bind(&current.template_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    note(
        &mut tx,
        company,
        &current.template_id,
        Some(id),
        "delete",
        serde_json::to_value(&current).map_err(|e| e.to_string())?,
        serde_json::Value::Null,
        actor,
    )
    .await?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM report_items WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if count != 0 {
        return Err("项目删除回读不一致".into());
    }
    tx.commit().await.map_err(|e| e.to_string())
}

pub(super) async fn clone_template(
    pool: &DbPool,
    source_id: &str,
    company: &str,
    expected: Option<ReportTemplate>,
    expected_items: Option<Vec<ReportItem>>,
    actor: &str,
) -> Result<ReportTemplate, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let source = accessible_template(&mut tx, company, source_id, false).await?;
    if let Some(expected) = expected {
        equal(&source, &expected)?;
    }
    if source.company_id.as_deref() == Some(company) {
        return Ok(source);
    }
    let mut items: Vec<ReportItem> = sqlx::query_as(
        "SELECT * FROM report_items WHERE template_id=? ORDER BY sort_order,item_code,id",
    )
    .bind(source_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if let Some(mut expected) = expected_items {
        let mut actual = items.clone();
        expected.sort_by(|a, b| a.id.cmp(&b.id));
        actual.sort_by(|a, b| a.id.cmp(&b.id));
        equal(&actual, &expected)?;
    }
    if let Some(existing) = sqlx::query_as::<_, ReportTemplate>(
        "SELECT * FROM report_templates WHERE company_id=? AND report_type=?",
    )
    .bind(company)
    .bind(&source.report_type)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?
    {
        accessible_template(&mut tx, company, &existing.id, true).await?;
        return Ok(existing);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let template = ReportTemplate {
        id: id.clone(),
        template_code: format!("CUSTOM_{}", uuid::Uuid::new_v4().simple()),
        template_name: format!("{}（账套自定义）", source.template_name),
        company_id: Some(company.into()),
        form_code: None,
        is_statutory: 0,
        is_system: 0,
        created_at: None,
        ..source.clone()
    };
    sqlx::query("INSERT INTO report_templates(id,template_code,template_name,report_type,company_id,accounting_system,form_code,reporting_frequency,is_statutory,is_system) VALUES(?,?,?,?,?,?,NULL,?,0,0)")
        .bind(&id).bind(&template.template_code).bind(&template.template_name).bind(&template.report_type).bind(company).bind(&template.accounting_system).bind(&template.reporting_frequency).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    let ids: std::collections::HashMap<_, _> = items
        .iter()
        .map(|row| (row.id.clone(), uuid::Uuid::new_v4().to_string()))
        .collect();
    let mut expected_mappings = Vec::new();
    for item in &mut items {
        let source_item_id = item.id.clone();
        item.id = ids[&item.id].clone();
        item.template_id = id.clone();
        item.parent_id = item
            .parent_id
            .as_ref()
            .map(|parent| ids.get(parent).cloned().ok_or("源报表项目的上级引用缺失"))
            .transpose()?;
        sqlx::query("INSERT INTO report_items(id,template_id,item_code,item_name,parent_id,item_level,sort_order,is_total,formula,line_number,calculation_sign,is_enabled) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
            .bind(&item.id).bind(&id).bind(&item.item_code).bind(&item.item_name).bind(&item.parent_id).bind(item.item_level).bind(item.sort_order).bind(item.is_total).bind(&item.formula).bind(&item.line_number).bind(item.calculation_sign).bind(item.is_enabled).execute(&mut *tx).await.map_err(|e|e.to_string())?;
        let mappings:Vec<(String,String,f64,i32)> = sqlx::query_as("SELECT account_code,operation_type,coefficient,is_enabled FROM report_account_mappings WHERE report_item_id=? ORDER BY account_code").bind(source_item_id).fetch_all(&mut *tx).await.map_err(|e|e.to_string())?;
        for (code, operation, coefficient, enabled) in mappings {
            sqlx::query("INSERT INTO report_account_mappings(id,report_item_id,account_code,operation_type,coefficient,is_enabled) VALUES(?,?,?,?,?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&item.id).bind(&code).bind(&operation).bind(coefficient).bind(enabled).execute(&mut *tx).await.map_err(|e|e.to_string())?;
            expected_mappings.push((item.id.clone(), code, operation, coefficient, enabled));
        }
    }
    let stored: ReportTemplate =
        sqlx::query_as("SELECT * FROM report_templates WHERE id=? AND company_id=?")
            .bind(&id)
            .bind(company)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    let mut expected_header = template;
    expected_header.created_at = stored.created_at.clone();
    equal(&stored, &expected_header)?;
    note(
        &mut tx,
        company,
        &id,
        None,
        "clone",
        serde_json::to_value(&source).map_err(|e| e.to_string())?,
        serde_json::to_value(&stored).map_err(|e| e.to_string())?,
        actor,
    )
    .await?;
    let actual: Vec<ReportItem> = sqlx::query_as(
        "SELECT * FROM report_items WHERE template_id=? ORDER BY sort_order,item_code,id",
    )
    .bind(&id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    let mut actual = actual;
    actual.sort_by(|a, b| a.id.cmp(&b.id));
    items.sort_by(|a, b| a.id.cmp(&b.id));
    equal(&actual, &items)?;
    let mut actual_mappings:Vec<(String,String,String,f64,i32)>=sqlx::query_as("SELECT m.report_item_id,m.account_code,m.operation_type,m.coefficient,m.is_enabled FROM report_account_mappings m JOIN report_items i ON i.id=m.report_item_id WHERE i.template_id=?").bind(&id).fetch_all(&mut *tx).await.map_err(|e|e.to_string())?;
    actual_mappings.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    expected_mappings.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    equal(&actual_mappings, &expected_mappings)?;
    let verified = accessible_template(&mut tx, company, &id, true).await?;
    equal(&verified, &stored)?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(verified)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("formula-settings-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for sql in [
            "INSERT INTO companies(id,code,name,accounting_system) VALUES('a','A','公式验收','enterprise'),('b','B','其他账套','enterprise')",
            "INSERT INTO account_codes(company_id,code,name,is_enabled) VALUES('a','1001','现金',1),('a','OFF','停用',0),('b','FOREIGN','他账套',1)",
            "INSERT INTO report_templates(id,template_code,template_name,report_type,company_id,accounting_system,is_system,is_statutory) VALUES('t','TEST-INCOME','账套利润表','income_statement','a','enterprise',0,0),('cf','TEST-CASH','账套现金流','cash_flow','a','enterprise',0,0),('sys-test','TEST-SYSTEM','测试权益模板','equity_change',NULL,'enterprise',1,1)",
            "INSERT INTO report_items(id,template_id,item_code,item_name,parent_id,item_level,sort_order,formula,is_total) VALUES('source-root','sys-test','EQROOT','上级项目',NULL,1,1,NULL,0),('source-child','sys-test','EQ001','下级项目','source-root',2,2,'1001',0)",
            "INSERT INTO report_account_mappings(id,report_item_id,account_code,coefficient) VALUES('source-map','source-child','1001',-0.5)",
        ] { sqlx::query(sql).execute(db.pool()).await.unwrap(); }
        (db, path)
    }
    async fn finish(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "formula settings fixture");
    }
    fn row(id: &str, code: &str) -> ReportItem {
        ReportItem {
            id: id.into(),
            template_id: "t".into(),
            item_code: code.into(),
            item_name: "测试项目".into(),
            parent_id: None,
            item_level: 1,
            sort_order: 10,
            is_total: 0,
            formula: Some("1001".into()),
            line_number: Some("1".into()),
            calculation_sign: 1,
            is_enabled: 1,
        }
    }
    #[tokio::test]
    async fn item_writes_validate_real_references_and_fields_inside_the_transaction() {
        let (db, path) = fixture().await;
        let mut invalid = Vec::new();
        for formula in ["OFF", "FOREIGN", "missing", "unknown:1001", "1001+"] {
            let mut item = row(formula, formula);
            item.formula = Some(formula.into());
            invalid.push(item);
        }
        for property in [
            "name", "level", "order", "total", "sign", "parent", "system",
        ] {
            let mut item = row(property, property);
            match property {
                "name" => item.item_name = " ".into(),
                "level" => item.item_level = 0,
                "order" => item.sort_order = -1,
                "total" => item.is_total = 2,
                "sign" => item.calculation_sign = 0,
                "parent" => item.parent_id = Some("source-root".into()),
                _ => item.template_id = "sys-test".into(),
            };
            invalid.push(item);
        }
        let mut accepted = Vec::new();
        for item in invalid {
            let code = item.item_code.clone();
            if save_item(db.pool(), "a", item, None, "复核员")
                .await
                .is_ok()
            {
                accepted.push(code);
            }
        }
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM report_items WHERE template_id='t'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        finish(db, path).await;
        assert!(
            accepted.is_empty(),
            "accepted invalid definitions: {accepted:?}"
        );
        assert_eq!(count, 0);
    }
    #[tokio::test]
    async fn null_formula_totals_keep_full_before_after_notes_and_reject_stale_edits() {
        let (db, path) = fixture().await;
        let mut item = row("total", "IS015");
        item.formula = None;
        item.is_total = 1;
        let original = save_item(db.pool(), "a", item, None, "初始维护员")
            .await
            .unwrap();
        let input = UpdateReportItemInput {
            id: original.id.clone(),
            item_name: Some("净利润新名称".into()),
            formula: Some("".into()),
            sort_order: None,
            is_total: None,
            line_number: None,
            calculation_sign: None,
            is_enabled: None,
            expected_item: Some(original.clone()),
        };
        let updated = update_item(db.pool(), "a", input.clone(), "实际复核员")
            .await
            .unwrap();
        let stale = update_item(db.pool(), "a", input, "旧窗口").await;
        let note:(String,String,String)=sqlx::query_as("SELECT before_json,after_json,operator FROM report_formula_notes WHERE report_item_id='total' AND action='update'").fetch_one(db.pool()).await.unwrap();
        finish(db, path).await;
        assert_eq!(updated.formula, None);
        assert_eq!(updated.is_total, 1);
        assert_eq!(updated.line_number, original.line_number);
        assert!(stale.is_err());
        assert_eq!(
            serde_json::from_str::<ReportItem>(&note.0)
                .unwrap()
                .item_name,
            "测试项目"
        );
        assert_eq!(
            serde_json::from_str::<ReportItem>(&note.1)
                .unwrap()
                .item_name,
            "净利润新名称"
        );
        assert_eq!(note.2, "实际复核员");
    }
    #[tokio::test]
    async fn concurrent_registration_allows_only_one_identical_item_code() {
        let (db, path) = fixture().await;
        let (left, right) = tokio::join!(
            save_item(db.pool(), "a", row("one", "SAME"), None, "甲"),
            save_item(db.pool(), "a", row("two", "SAME"), None, "乙")
        );
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM report_items WHERE template_id='t' AND item_code='SAME'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        finish(db, path).await;
        assert_ne!(left.is_ok(), right.is_ok());
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn enabled_state_can_be_changed_without_rewriting_other_definition_fields() {
        let (db, path) = fixture().await;
        let original = save_item(db.pool(), "a", row("toggle", "ACTIVE"), None, "复核员")
            .await
            .unwrap();
        let mut next = original.clone();
        next.is_enabled = 0;
        let result = save_item(db.pool(), "a", next, Some(original.clone()), "复核员").await;
        finish(db, path).await;
        let saved = result.expect("settings must support explicit activation and stopping");
        assert_eq!(saved.is_enabled, 0);
        assert_eq!(saved.formula, original.formula);
        assert_eq!(saved.item_code, original.item_code);
    }
    #[tokio::test]
    async fn failed_readback_or_audit_side_effect_rolls_back_the_item_and_notes() {
        for trigger in [
            "CREATE TRIGGER fail_item_readback AFTER INSERT ON report_items WHEN NEW.template_id='t' BEGIN UPDATE report_items SET template_id='cf' WHERE id=NEW.id; END",
            "CREATE TRIGGER fail_item_audit AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='报表公式' BEGIN UPDATE report_items SET item_name='被审计改变' WHERE id=NEW.object_ref; END",
            "CREATE TRIGGER fail_item_note BEFORE INSERT ON report_formula_notes BEGIN SELECT RAISE(ABORT,'note-failed'); END",
        ] {
            let (db,path)=fixture().await; sqlx::query(trigger).execute(db.pool()).await.unwrap();
            let result=save_item(db.pool(),"a",row("target","NEW"),None,"复核员").await;
            let counts:(i64,i64,i64)=sqlx::query_as("SELECT (SELECT COUNT(*) FROM report_items WHERE id='target'),(SELECT COUNT(*) FROM report_formula_notes),(SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='报表公式')").fetch_one(db.pool()).await.unwrap();
            finish(db,path).await; assert!(result.is_err()); assert_eq!(counts,(0,0,0));
        }
    }
    #[tokio::test]
    async fn deleting_a_parent_or_mapped_item_never_discards_its_dependencies() {
        let (db, path) = fixture().await;
        let parent = save_item(db.pool(), "a", row("parent", "P"), None, "复核员")
            .await
            .unwrap();
        let mut child = row("child", "C");
        child.parent_id = Some(parent.id.clone());
        child.item_level = 2;
        let child = save_item(db.pool(), "a", child, None, "复核员")
            .await
            .unwrap();
        assert!(
            delete_item(db.pool(), "a", &parent.id, Some(parent.clone()), "复核员")
                .await
                .is_err()
        );
        sqlx::query("INSERT INTO report_account_mappings(id,report_item_id,account_code) VALUES('linked','child','1001')").execute(db.pool()).await.unwrap();
        assert!(
            delete_item(db.pool(), "a", &child.id, Some(child.clone()), "复核员")
                .await
                .is_err()
        );
        let mut cash = row("cash", "CF10");
        cash.template_id = "cf".into();
        cash.item_level = 2;
        let cash = save_item(db.pool(), "a", cash, None, "复核员")
            .await
            .unwrap();
        sqlx::query("INSERT INTO matching_rules(id,company_id,rule_scope,name,condition_text,action_text,cash_flow_item_code,is_enabled) VALUES('rule','a','cash_flow','保留引用','条件','动作','CF10',0)").execute(db.pool()).await.unwrap();
        assert!(
            delete_item(db.pool(), "a", &cash.id, Some(cash.clone()), "复核员")
                .await
                .is_err()
        );
        let mut total = cash.clone();
        total.is_total = 1;
        assert!(save_item(db.pool(), "a", total, Some(cash), "复核员")
            .await
            .is_err());
        sqlx::query("DELETE FROM report_account_mappings WHERE id='linked'")
            .execute(db.pool())
            .await
            .unwrap();
        delete_item(db.pool(), "a", &child.id, Some(child.clone()), "复核员")
            .await
            .unwrap();
        let note:Option<String>=sqlx::query_scalar("SELECT before_json FROM report_formula_notes WHERE action='delete' AND report_item_id='child'").fetch_one(db.pool()).await.unwrap();
        finish(db, path).await;
        assert_eq!(
            serde_json::from_str::<ReportItem>(&note.unwrap())
                .unwrap()
                .parent_id,
            Some("parent".into())
        );
    }
    #[tokio::test]
    async fn cloning_remaps_hierarchy_and_mappings_once_without_statutory_identity() {
        let (db, path) = fixture().await;
        let (left, right) = tokio::join!(
            clone_template(db.pool(), "sys-test", "a", None, None, "甲"),
            clone_template(db.pool(), "sys-test", "a", None, None, "乙")
        );
        let left = left.unwrap();
        let right = right.unwrap();
        assert_eq!(left.id, right.id);
        let items: Vec<ReportItem> =
            sqlx::query_as("SELECT * FROM report_items WHERE template_id=? ORDER BY sort_order")
                .bind(&left.id)
                .fetch_all(db.pool())
                .await
                .unwrap();
        let mappings:(String,f64)=sqlx::query_as("SELECT m.report_item_id,m.coefficient FROM report_account_mappings m JOIN report_items i ON i.id=m.report_item_id WHERE i.template_id=?").bind(&left.id).fetch_one(db.pool()).await.unwrap();
        let notes: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM report_formula_notes WHERE template_id=? AND action='clone'",
        )
        .bind(&left.id)
        .fetch_one(db.pool())
        .await
        .unwrap();
        finish(db, path).await;
        assert_eq!(left.is_system, 0);
        assert_eq!(left.is_statutory, 0);
        assert_eq!(left.form_code, None);
        assert_eq!(items[1].parent_id, Some(items[0].id.clone()));
        assert_eq!(mappings, (items[1].id.clone(), -0.5));
        assert_eq!(notes, 1);
    }
    #[tokio::test]
    async fn clone_audit_mutation_rolls_back_header_items_mappings_and_notes() {
        let (db, path) = fixture().await;
        sqlx::query("CREATE TRIGGER alter_cloned_item AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='报表公式' AND NEW.action='clone' BEGIN UPDATE report_items SET calculation_sign=-1 WHERE template_id=NEW.object_ref; END").execute(db.pool()).await.unwrap();
        let result = clone_template(db.pool(), "sys-test", "a", None, None, "复核员").await;
        let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM report_templates WHERE company_id='a' AND report_type='equity_change'").fetch_one(db.pool()).await.unwrap();
        let notes: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM report_formula_notes")
            .fetch_one(db.pool())
            .await
            .unwrap();
        finish(db, path).await;
        assert!(result.is_err());
        assert_eq!(count, 0);
        assert_eq!(notes, 0);
    }
    #[tokio::test]
    async fn actual_command_uses_the_authenticated_actor_and_preserves_notes_after_deletion() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        use tauri::Manager;
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "formula-reviewer".into(),
                real_name: "报表复核员".into(),
                password: password.clone(),
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let session = login(
            LoginRequest {
                username: "formula-reviewer".into(),
                password,
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let token = session.token.unwrap();
        let saved = super::super::periods::create_report_item(
            "t".into(),
            "ACTUAL".into(),
            "原生项目".into(),
            1,
            1,
            1,
            None,
            None,
            Some(1),
            None,
            Some(1),
            "a".into(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        super::super::periods::delete_report_item(
            saved.id.clone(),
            "a".into(),
            Some(saved),
            token,
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let notes = super::super::periods::get_report_formula_notes(
            "a".into(),
            "t".into(),
            Some(50),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert_eq!(notes.len(), 2);
        assert!(notes
            .iter()
            .all(|row| row.operator == "报表复核员 (formula-reviewer)"));
        assert!(super::super::periods::get_report_formula_notes(
            "b".into(),
            "t".into(),
            None,
            app.state::<Database>()
        )
        .await
        .is_err());
        drop(app);
        finish(db, path).await;
    }
}
