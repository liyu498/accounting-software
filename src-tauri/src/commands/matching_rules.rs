use crate::commands::auth::authenticated_actor;
use crate::db::{Database, DbPool};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct MatchingRule {
    pub id: String,
    pub company_id: String,
    pub rule_scope: String,
    pub name: String,
    pub condition_text: String,
    pub action_text: String,
    pub target_account_code: Option<String>,
    pub voucher_template_id: Option<String>,
    pub source_account_code: Option<String>,
    pub cash_direction: Option<String>,
    pub cash_flow_item_code: Option<String>,
    pub summary_keyword: Option<String>,
    pub priority: i32,
    pub is_enabled: i32,
    pub hit_count: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MatchingRuleInput {
    pub company_id: String,
    pub rule_scope: String,
    pub name: String,
    pub condition_text: String,
    pub action_text: String,
    pub target_account_code: Option<String>,
    pub voucher_template_id: Option<String>,
    pub source_account_code: Option<String>,
    pub cash_direction: Option<String>,
    pub cash_flow_item_code: Option<String>,
    pub summary_keyword: Option<String>,
    pub priority: Option<i32>,
    pub is_enabled: Option<i32>,
    #[serde(default)]
    pub expected_rule: Option<MatchingRule>,
}

fn valid_scope(scope: &str) -> bool {
    [
        "invoice",
        "bill",
        "cash_flow",
        "equity_change",
        "ai_training",
    ]
    .contains(&scope)
}

fn validate(input: &MatchingRuleInput) -> Result<(), String> {
    if !valid_scope(&input.rule_scope) || input.company_id.trim().is_empty() {
        return Err("规则类型或账套无效".into());
    }
    if input.name.trim().is_empty()
        || input.condition_text.trim().is_empty()
        || input.action_text.trim().is_empty()
    {
        return Err("规则名称、匹配条件和处理动作不能为空".into());
    }
    if !(0..=9999).contains(&input.priority.unwrap_or(0))
        || ![0, 1].contains(&input.is_enabled.unwrap_or(1))
    {
        return Err("优先级须为0至9999，规则状态须为启用或停用".into());
    }
    // An unchanged legacy mapping may always be stopped. Other writes validate references in the transaction.
    if input.is_enabled.unwrap_or(1) == 1
        && ["cash_flow", "equity_change"].contains(&input.rule_scope.as_str())
    {
        if input
            .source_account_code
            .as_deref()
            .unwrap_or("")
            .trim()
            .is_empty()
            || input
                .cash_flow_item_code
                .as_deref()
                .unwrap_or("")
                .trim()
                .is_empty()
        {
            return Err("映射必须选择来源科目和报表项目".into());
        }
        let valid_direction = if input.rule_scope == "cash_flow" {
            matches!(input.cash_direction.as_deref(), Some("inflow" | "outflow"))
        } else {
            matches!(
                input.cash_direction.as_deref(),
                Some("increase" | "decrease")
            )
        };
        if !valid_direction {
            return Err("报表映射方向无效".into());
        }
    }
    Ok(())
}

fn unchanged_definition(row: &MatchingRule, input: &MatchingRuleInput) -> bool {
    row.company_id == input.company_id
        && row.rule_scope == input.rule_scope
        && row.name == input.name
        && row.condition_text == input.condition_text
        && row.action_text == input.action_text
        && row.target_account_code == input.target_account_code
        && row.voucher_template_id == input.voucher_template_id
        && row.source_account_code == input.source_account_code
        && row.cash_direction == input.cash_direction
        && row.cash_flow_item_code == input.cash_flow_item_code
        && row.summary_keyword == input.summary_keyword
        && row.priority == input.priority.unwrap_or(0)
}

fn check_expected(row: &MatchingRule, expected: Option<&MatchingRule>) -> Result<(), String> {
    let Some(expected) = expected else {
        return Err("缺少原规则快照，请刷新后重新维护".into());
    };
    // Runtime hit counters are not definition versions and must not cause false edit conflicts.
    if row.id != expected.id
        || row.company_id != expected.company_id
        || row.rule_scope != expected.rule_scope
        || row.name != expected.name
        || row.condition_text != expected.condition_text
        || row.action_text != expected.action_text
        || row.target_account_code != expected.target_account_code
        || row.voucher_template_id != expected.voucher_template_id
        || row.source_account_code != expected.source_account_code
        || row.cash_direction != expected.cash_direction
        || row.cash_flow_item_code != expected.cash_flow_item_code
        || row.summary_keyword != expected.summary_keyword
        || row.priority != expected.priority
        || row.is_enabled != expected.is_enabled
        || row.created_at != expected.created_at
        || row.updated_at != expected.updated_at
    {
        return Err("规则定义已发生变化，请刷新后重新复核".into());
    }
    Ok(())
}

fn check_saved_rule(row: &MatchingRule, input: &MatchingRuleInput, id: &str) -> Result<(), String> {
    let mut canonical = input.clone();
    canonical.name = canonical.name.trim().to_string();
    canonical.condition_text = canonical.condition_text.trim().to_string();
    canonical.action_text = canonical.action_text.trim().to_string();
    if row.id != id
        || !unchanged_definition(row, &canonical)
        || row.is_enabled != input.is_enabled.unwrap_or(1)
        || row.hit_count < 0
    {
        return Err("规则回读定义与提交内容不一致，已回滚".into());
    }
    Ok(())
}

async fn validate_references(
    input: &MatchingRuleInput,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    if ["invoice", "bill"].contains(&input.rule_scope.as_str()) {
        if let Some(code) = input
            .target_account_code
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM account_codes a WHERE a.company_id=? AND a.code=? AND a.is_enabled=1 AND a.is_detail=1 AND NOT EXISTS (SELECT 1 FROM account_codes child WHERE child.company_id=a.company_id AND child.parent_code=a.code)")
                .bind(&input.company_id).bind(code).fetch_one(&mut **tx).await.map_err(|error| format!("核对目标科目失败: {error}"))?;
            if count != 1 {
                return Err("目标科目不存在、非末级、已停用或不属于当前账套".into());
            }
        }
        if let Some(id) = input
            .voucher_template_id
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM voucher_templates v JOIN voucher_template_types t ON t.id=v.type_id AND t.company_id=v.company_id WHERE v.id=? AND v.company_id=?")
                .bind(id).bind(&input.company_id).fetch_one(&mut **tx).await.map_err(|error| format!("核对凭证模板失败: {error}"))?;
            if count != 1 {
                return Err("凭证模板不存在或不属于当前账套".into());
            }
        }
    }
    if !["cash_flow", "equity_change"].contains(&input.rule_scope.as_str()) {
        return Ok(());
    }
    let direction_valid = if input.rule_scope == "cash_flow" {
        matches!(input.cash_direction.as_deref(), Some("inflow" | "outflow"))
    } else {
        matches!(
            input.cash_direction.as_deref(),
            Some("increase" | "decrease")
        )
    };
    if !direction_valid {
        return Err("报表映射方向无效".into());
    }
    let account_type: Option<String> = sqlx::query_scalar(
        "SELECT account_type FROM account_codes WHERE company_id=? AND code=? AND is_enabled=1",
    )
    .bind(&input.company_id)
    .bind(input.source_account_code.as_deref().unwrap_or(""))
    .fetch_optional(&mut **tx)
    .await
    .map_err(|error| format!("核对映射科目失败: {error}"))?;
    let Some(account_type) = account_type else {
        return Err("来源科目不存在、已停用或不属于当前账套".into());
    };
    if input.rule_scope == "equity_change" && account_type != "equity" {
        return Err("权益变动来源必须为启用的权益科目".into());
    }
    let templates: Vec<(String, Option<String>)> = sqlx::query_as("SELECT t.id,t.company_id FROM report_templates t JOIN companies c ON c.id=? AND t.accounting_system=c.accounting_system WHERE t.report_type=? AND (t.company_id=c.id OR t.company_id IS NULL AND t.is_system=1)")
        .bind(&input.company_id).bind(&input.rule_scope).fetch_all(&mut **tx).await.map_err(|error| format!("核对生效报表模板失败: {error}"))?;
    let owned: Vec<_> = templates
        .iter()
        .filter(|(_, company)| company.as_deref() == Some(input.company_id.as_str()))
        .collect();
    let candidates: Vec<_> = if owned.is_empty() {
        templates
            .iter()
            .filter(|(_, company)| company.is_none())
            .collect()
    } else {
        owned
    };
    if candidates.len() != 1 {
        return Err("当前报表模板缺失或存在多个生效版本".into());
    }
    let predicate = if input.rule_scope == "cash_flow" {
        "(item_level > 1 OR formula IS NOT NULL OR item_name LIKE '%汇率变动%')"
    } else {
        "item_level >= 2"
    };
    let query = format!("SELECT COUNT(*) FROM report_items WHERE template_id=? AND item_code=? AND is_enabled=1 AND is_total=0 AND {predicate}");
    let count: i64 = sqlx::query_scalar(&query)
        .bind(&candidates[0].0)
        .bind(input.cash_flow_item_code.as_deref().unwrap_or(""))
        .fetch_one(&mut **tx)
        .await
        .map_err(|error| format!("核对报表项目失败: {error}"))?;
    if count != 1 {
        return Err("报表项目未启用、不是明细项目或不属于当前生效模板".into());
    }
    Ok(())
}

async fn rule_audit(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    before: Option<&MatchingRule>,
    after: Option<&MatchingRule>,
    action: &str,
    actor: &str,
) -> Result<(), String> {
    let row = after
        .or(before)
        .ok_or_else(|| "规则审计缺少实际对象".to_string())?;
    let detail = serde_json::to_string(&serde_json::json!({ "before": before, "after": after }))
        .map_err(|error| format!("序列化规则审计失败: {error}"))?;
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES (?,?,'匹配规则',?,?,'medium','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(&row.company_id).bind(action).bind(&row.id).bind(detail).bind(actor).execute(&mut **tx).await.map_err(|error| format!("记录规则审计失败: {error}"))?;
    Ok(())
}

async fn save_rule_record(
    id: Option<&str>,
    input: MatchingRuleInput,
    pool: &DbPool,
    actor: &str,
) -> Result<MatchingRule, String> {
    validate(&input)?;
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| format!("创建规则事务失败: {error}"))?;
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(&input.company_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| format!("核对规则账套失败: {error}"))?;
    if active != 1 {
        return Err("账套不存在或已停用".into());
    }
    let original: Option<MatchingRule> = if let Some(id) = id {
        Some(
            sqlx::query_as(
                "SELECT * FROM matching_rules WHERE id=? AND company_id=? AND rule_scope=?",
            )
            .bind(id)
            .bind(&input.company_id)
            .bind(&input.rule_scope)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| format!("读取原规则失败: {error}"))?
            .ok_or_else(|| "规则不存在或归属已改变".to_string())?,
        )
    } else {
        None
    };
    if let Some(row) = &original {
        check_expected(row, input.expected_rule.as_ref())?;
    }
    let only_disabling = original
        .as_ref()
        .map(|row| input.is_enabled == Some(0) && unchanged_definition(row, &input))
        .unwrap_or(false);
    if !only_disabling {
        validate_references(&input, &mut tx).await?;
    }
    let duplicate: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules WHERE company_id=? AND rule_scope=? AND trim(name)=? AND id<>?")
        .bind(&input.company_id).bind(&input.rule_scope).bind(input.name.trim()).bind(id.unwrap_or("")).fetch_one(&mut *tx).await.map_err(|error| format!("核对规则名称失败: {error}"))?;
    if duplicate > 0 {
        return Err("同类型规则名称已存在".into());
    }
    let rule_id = id
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if original.is_some() {
        let result = sqlx::query("UPDATE matching_rules SET name=?,condition_text=?,action_text=?,target_account_code=?,voucher_template_id=?,source_account_code=?,cash_direction=?,cash_flow_item_code=?,summary_keyword=?,priority=?,is_enabled=?,updated_at=datetime('now') WHERE id=? AND company_id=? AND rule_scope=?")
            .bind(input.name.trim()).bind(input.condition_text.trim()).bind(input.action_text.trim()).bind(&input.target_account_code).bind(&input.voucher_template_id).bind(&input.source_account_code).bind(&input.cash_direction).bind(&input.cash_flow_item_code).bind(&input.summary_keyword).bind(input.priority.unwrap_or(0)).bind(input.is_enabled.unwrap_or(1)).bind(&rule_id).bind(&input.company_id).bind(&input.rule_scope).execute(&mut *tx).await.map_err(|error| format!("保存匹配规则失败: {error}"))?;
        if result.rows_affected() != 1 {
            return Err("规则保存对象发生变化".into());
        }
    } else {
        sqlx::query("INSERT INTO matching_rules(id,company_id,rule_scope,name,condition_text,action_text,target_account_code,voucher_template_id,source_account_code,cash_direction,cash_flow_item_code,summary_keyword,priority,is_enabled) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
            .bind(&rule_id).bind(&input.company_id).bind(&input.rule_scope).bind(input.name.trim()).bind(input.condition_text.trim()).bind(input.action_text.trim()).bind(&input.target_account_code).bind(&input.voucher_template_id).bind(&input.source_account_code).bind(&input.cash_direction).bind(&input.cash_flow_item_code).bind(&input.summary_keyword).bind(input.priority.unwrap_or(0)).bind(input.is_enabled.unwrap_or(1)).execute(&mut *tx).await.map_err(|error| format!("新增匹配规则失败: {error}"))?;
    }
    let candidate: MatchingRule =
        sqlx::query_as("SELECT * FROM matching_rules WHERE id=? AND company_id=? AND rule_scope=?")
            .bind(&rule_id)
            .bind(&input.company_id)
            .bind(&input.rule_scope)
            .fetch_one(&mut *tx)
            .await
            .map_err(|error| format!("回读匹配规则失败: {error}"))?;
    check_saved_rule(&candidate, &input, &rule_id)?;
    rule_audit(
        &mut tx,
        original.as_ref(),
        Some(&candidate),
        if original.is_some() {
            "修改规则"
        } else {
            "新增规则"
        },
        actor,
    )
    .await?;
    let saved: MatchingRule =
        sqlx::query_as("SELECT * FROM matching_rules WHERE id=? AND company_id=? AND rule_scope=?")
            .bind(&rule_id)
            .bind(&input.company_id)
            .bind(&input.rule_scope)
            .fetch_one(&mut *tx)
            .await
            .map_err(|error| format!("审计后回读规则失败: {error}"))?;
    check_saved_rule(&saved, &input, &rule_id)?;
    check_expected(&saved, Some(&candidate))?;
    tx.commit()
        .await
        .map_err(|error| format!("提交规则事务失败: {error}"))?;
    Ok(saved)
}

async fn delete_rule_record(
    id: &str,
    company_id: &str,
    expected: Option<&MatchingRule>,
    pool: &DbPool,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| format!("创建规则删除事务失败: {error}"))?;
    let original: MatchingRule =
        sqlx::query_as("SELECT * FROM matching_rules WHERE id=? AND company_id=?")
            .bind(id)
            .bind(company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| format!("读取待删除规则失败: {error}"))?
            .ok_or_else(|| "规则不存在或不属于当前账套".to_string())?;
    check_expected(&original, expected)?;
    sqlx::query("DELETE FROM matching_rules WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| format!("删除规则失败: {error}"))?;
    rule_audit(&mut tx, Some(&original), None, "删除规则", actor).await?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("核对规则删除结果失败: {error}"))?;
    if count != 0 {
        return Err("规则删除回读不一致".into());
    }
    tx.commit()
        .await
        .map_err(|error| format!("提交规则删除事务失败: {error}"))
}

#[tauri::command]
pub async fn get_matching_rules(
    company_id: String,
    rule_scope: String,
    db: State<'_, Database>,
) -> Result<Vec<MatchingRule>, String> {
    if !valid_scope(&rule_scope) {
        return Err("规则类型无效".into());
    }
    sqlx::query_as("SELECT * FROM matching_rules WHERE company_id = ? AND rule_scope = ? ORDER BY priority DESC, name")
        .bind(company_id).bind(rule_scope).fetch_all(db.pool()).await.map_err(|error| format!("查询匹配规则失败: {error}"))
}

#[tauri::command]
pub async fn create_matching_rule(
    input: MatchingRuleInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<MatchingRule, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_rule_record(None, input, db.pool(), &actor).await
}

#[tauri::command]
pub async fn update_matching_rule(
    id: String,
    input: MatchingRuleInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<MatchingRule, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_rule_record(Some(&id), input, db.pool(), &actor).await
}

#[tauri::command]
pub async fn delete_matching_rule(
    id: String,
    company_id: String,
    expected_rule: Option<MatchingRule>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    delete_rule_record(&id, &company_id, expected_rule.as_ref(), db.pool(), &actor).await
}

#[cfg(test)]
mod tests {
    use super::{validate, MatchingRuleInput};

    fn equity_rule(direction: &str, item_code: &str) -> MatchingRuleInput {
        MatchingRuleInput {
            company_id: "company-1".to_string(),
            rule_scope: "equity_change".to_string(),
            name: "普通股投入".to_string(),
            condition_text: "实收资本增加".to_string(),
            action_text: "归入所有者投入普通股".to_string(),
            target_account_code: None,
            voucher_template_id: None,
            source_account_code: Some("4001".to_string()),
            cash_direction: Some(direction.to_string()),
            cash_flow_item_code: Some(item_code.to_string()),
            summary_keyword: None,
            priority: Some(100),
            is_enabled: Some(1),
            expected_rule: None,
        }
    }

    #[test]
    fn equity_change_rules_require_account_direction_and_statutory_item() {
        assert!(validate(&equity_rule("increase", "EQ321")).is_ok());
        assert!(validate(&equity_rule("outflow", "EQ321")).is_err());
        assert!(validate(&equity_rule("decrease", "")).is_err());
    }
}

#[cfg(test)]
mod workflow_tests {
    use super::*;

    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("matching-workflow-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for sql in [
            "INSERT INTO companies(id,code,name,accounting_system) VALUES ('a','A','隔离规则验收','enterprise'),('b','B','其他账套','enterprise')",
            "INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,level,parent_code,is_detail,is_enabled) VALUES ('a','ROOT','误标末级根科目','asset','debit',1,NULL,1,1),('a','LEAF','实际明细','asset','debit',2,'ROOT',1,1),('a','EQUITY','权益科目','equity','credit',1,NULL,1,1),('a','OFF','停用科目','asset','debit',1,NULL,1,0),('b','FOREIGN','他账套科目','asset','debit',1,NULL,1,1)",
            "INSERT INTO voucher_template_types(id,company_id,name) VALUES ('type-a','a','本账套'),('type-b','b','他账套')",
            "INSERT INTO voucher_templates(id,type_id,company_id,name,entries_json) VALUES ('vt-a','type-a','a','实际模板','[]'),('vt-b','type-b','b','他账套模板','[]')",
            "INSERT INTO report_templates(id,template_code,template_name,report_type,company_id,accounting_system,is_system) VALUES ('custom-cash','CUSTOM-A','账套现金流量表','cash_flow','a','enterprise',0),('custom-equity','CUSTOM-E','账套权益变动表','equity_change','a','enterprise',0),('system-only','SYSTEM-ONLY','系统报表','cash_flow',NULL,'enterprise',1)",
            "INSERT INTO report_items(id,template_id,item_code,item_name,item_level,is_total,is_enabled) VALUES ('cf','custom-cash','CF1','销售收款',2,0,1),('disabled','custom-cash','OLD','停用项目',2,0,0),('eq','custom-equity','EQ321','所有者投入',2,0,1),('system-item','system-only','ONLY_SYSTEM','不生效的系统项目',2,0,1)",
        ] { sqlx::query(sql).execute(db.pool()).await.unwrap(); }
        (db, path)
    }

    fn input(name: &str, scope: &str) -> MatchingRuleInput {
        serde_json::from_value(serde_json::json!({"company_id":"a","rule_scope":scope,"name":name,"condition_text":"人工记录条件","action_text":"人工复核动作","target_account_code":"LEAF","source_account_code":"ROOT","cash_direction":"inflow","cash_flow_item_code":"CF1","priority":50,"is_enabled":0})).unwrap()
    }

    async fn create(input: MatchingRuleInput, db: &Database) -> Result<MatchingRule, String> {
        save_rule_record(None, input, db.pool(), "实际规则维护员").await
    }

    async fn update(
        id: String,
        input: MatchingRuleInput,
        db: &Database,
    ) -> Result<MatchingRule, String> {
        save_rule_record(Some(&id), input, db.pool(), "实际规则维护员").await
    }

    async fn finish(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "matching workflow fixture");
    }

    #[tokio::test]
    async fn rule_registration_rejects_invalid_priority_status_target_and_template_identity() {
        let (db, path) = fixture().await;
        let mut invalid = Vec::new();
        for priority in [-1, 10000] {
            let mut value = input(&format!("优先级{priority}"), "invoice");
            value.priority = Some(priority);
            invalid.push(value);
        }
        let mut status = input("非法状态", "invoice");
        status.is_enabled = Some(2);
        invalid.push(status);
        for code in ["ROOT", "OFF", "FOREIGN", "LEAF 实际明细"] {
            let mut value = input(&format!("科目{code}"), "invoice");
            value.target_account_code = Some(code.into());
            invalid.push(value);
        }
        let mut template = input("错误模板", "bill");
        template.voucher_template_id = Some("vt-b".into());
        invalid.push(template);
        let mut accepted = Vec::new();
        for value in invalid {
            let name = value.name.clone();
            if create(value, &db).await.is_ok() {
                accepted.push(name);
            }
        }
        finish(db, path).await;
        assert!(
            accepted.is_empty(),
            "invalid definitions were saved: {accepted:?}"
        );
    }

    #[tokio::test]
    async fn report_mapping_uses_active_template_enabled_items_and_equity_account_type() {
        let (db, path) = fixture().await;
        let mut invalid = Vec::new();
        for code in ["OLD", "ONLY_SYSTEM"] {
            let mut value = input(&format!("项目{code}"), "cash_flow");
            value.cash_flow_item_code = Some(code.into());
            invalid.push(value);
        }
        let mut equity = input("错误权益科目", "equity_change");
        equity.cash_direction = Some("increase".into());
        equity.cash_flow_item_code = Some("EQ321".into());
        invalid.push(equity);
        let mut accepted = Vec::new();
        for value in invalid {
            let name = value.name.clone();
            if create(value, &db).await.is_ok() {
                accepted.push(name);
            }
        }
        let valid = create(input("来源包含下级科目", "cash_flow"), &db).await;
        finish(db, path).await;
        assert!(
            accepted.is_empty(),
            "invalid mappings were saved: {accepted:?}"
        );
        assert!(valid.is_ok(), "mapping roots must remain supported");
    }

    #[tokio::test]
    async fn stale_rule_definition_is_rejected_even_with_an_unchanged_timestamp() {
        let (db, path) = fixture().await;
        let saved = create(input("原规则", "invoice"), &db).await.unwrap();
        sqlx::query("UPDATE matching_rules SET condition_text='另一客户端的新条件' WHERE id=?")
            .bind(&saved.id)
            .execute(db.pool())
            .await
            .unwrap();
        let mut value = serde_json::json!({"company_id":"a","rule_scope":"invoice","name":"旧表单修改","condition_text":"旧条件","action_text":"人工动作","target_account_code":"LEAF","priority":50,"is_enabled":0});
        value["expected_rule"] = serde_json::to_value(&saved).unwrap();
        let result = update(
            saved.id.clone(),
            serde_json::from_value(value).unwrap(),
            &db,
        )
        .await;
        let condition: String =
            sqlx::query_scalar("SELECT condition_text FROM matching_rules WHERE id=?")
                .bind(&saved.id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        finish(db, path).await;
        assert!(result.is_err(), "a stale definition overwrote a newer rule");
        assert_eq!(condition, "另一客户端的新条件");
    }

    #[tokio::test]
    async fn rule_creation_readback_failure_rolls_back_the_insert() {
        let (db, path) = fixture().await;
        sqlx::query("CREATE TRIGGER rule_move AFTER INSERT ON matching_rules BEGIN UPDATE matching_rules SET company_id='b' WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let result = create(input("回读失败", "invoice"), &db).await;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules")
            .fetch_one(db.pool())
            .await
            .unwrap();
        finish(db, path).await;
        assert!(result.is_err());
        assert_eq!(
            count, 0,
            "failed readback committed a rule into another company"
        );
    }

    #[tokio::test]
    async fn same_name_registration_is_unique_per_company_and_rule_scope() {
        let (db, path) = fixture().await;
        let (a, b) = tokio::join!(
            create(input("同时新建", "invoice"), &db),
            create(input("同时新建", "invoice"), &db)
        );
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM matching_rules WHERE company_id='a' AND rule_scope='invoice'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        let bill = create(input("同时新建", "bill"), &db).await;
        finish(db, path).await;
        assert_ne!(a.is_ok(), b.is_ok(), "both duplicate requests succeeded");
        assert_eq!(count, 1);
        assert!(bill.is_ok());
    }

    #[tokio::test]
    async fn rule_delete_audit_failure_keeps_the_original_definition() {
        let (db, path) = fixture().await;
        let saved = create(input("不能丢失", "invoice"), &db).await.unwrap();
        sqlx::query("CREATE TRIGGER fail_rule_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.module_name='匹配规则' BEGIN SELECT RAISE(ABORT,'audit-failed'); END").execute(db.pool()).await.unwrap();
        let result =
            delete_rule_record(&saved.id, "a", Some(&saved), db.pool(), "实际规则维护员").await;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules WHERE id=?")
            .bind(&saved.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        finish(db, path).await;
        assert!(
            result.is_err(),
            "deletion succeeded without the required audit"
        );
        assert_eq!(count, 1);
    }

    fn editing(row: &MatchingRule) -> MatchingRuleInput {
        let mut value = serde_json::to_value(row).unwrap();
        value["expected_rule"] = serde_json::to_value(row).unwrap();
        serde_json::from_value(value).unwrap()
    }

    #[tokio::test]
    async fn runtime_hit_counts_do_not_block_edits_and_are_not_overwritten() {
        let (db, path) = fixture().await;
        let original = create(input("原命中数", "invoice"), &db).await.unwrap();
        sqlx::query("UPDATE matching_rules SET hit_count=9 WHERE id=?")
            .bind(&original.id)
            .execute(db.pool())
            .await
            .unwrap();
        let mut edit = editing(&original);
        edit.name = "维护名称".into();
        let saved = update(original.id.clone(), edit, &db).await.unwrap();
        finish(db, path).await;
        assert_eq!(saved.hit_count, 9);
        assert_eq!(saved.name, "维护名称");
    }

    #[tokio::test]
    async fn invalid_legacy_mapping_can_be_stopped_but_cannot_be_reenabled() {
        let (db, path) = fixture().await;
        let mut value = input("后续来源失效", "cash_flow");
        value.is_enabled = Some(1);
        let original = create(value, &db).await.unwrap();
        sqlx::query("UPDATE account_codes SET is_enabled=0 WHERE company_id='a' AND code='ROOT'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut stop = editing(&original);
        stop.is_enabled = Some(0);
        let stopped = update(original.id.clone(), stop, &db).await.unwrap();
        let mut enable = editing(&stopped);
        enable.is_enabled = Some(1);
        let result = update(stopped.id.clone(), enable, &db).await;
        finish(db, path).await;
        assert_eq!(stopped.source_account_code, original.source_account_code);
        assert_eq!(stopped.is_enabled, 0);
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn definition_writes_require_an_original_snapshot_and_delete_rejects_stale_snapshots() {
        let (db, path) = fixture().await;
        let original = create(input("原定义快照", "invoice"), &db).await.unwrap();
        let missing = update(original.id.clone(), input("无快照修改", "invoice"), &db).await;
        sqlx::query("UPDATE matching_rules SET priority=80 WHERE id=?")
            .bind(&original.id)
            .execute(db.pool())
            .await
            .unwrap();
        let stale_delete =
            delete_rule_record(&original.id, "a", Some(&original), db.pool(), "规则维护员").await;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules WHERE id=?")
            .bind(&original.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        finish(db, path).await;
        assert!(missing.is_err());
        assert!(stale_delete.is_err());
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn audit_trigger_readback_failure_rolls_back_definition_and_audit() {
        let (db, path) = fixture().await;
        sqlx::query("CREATE TRIGGER move_after_audit AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='匹配规则' BEGIN UPDATE matching_rules SET company_id='b' WHERE id=NEW.object_ref; END").execute(db.pool()).await.unwrap();
        let result = create(input("审计后失效", "invoice"), &db).await;
        let rules: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules")
            .fetch_one(db.pool())
            .await
            .unwrap();
        let audits: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='匹配规则'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        finish(db, path).await;
        assert!(result.is_err());
        assert_eq!(rules, 0);
        assert_eq!(audits, 0);
    }

    #[tokio::test]
    async fn command_audit_uses_the_authenticated_session_not_a_client_actor() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        use tauri::Manager;
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "rule-reviewer".into(),
                real_name: "规则复核员".into(),
                password: password.clone(),
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let session = login(
            LoginRequest {
                username: "rule-reviewer".into(),
                password,
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert!(session.success);
        assert!(create_matching_rule(
            input("无效会话", "invoice"),
            "not-a-session".into(),
            app.state::<Database>()
        )
        .await
        .is_err());
        let saved = create_matching_rule(
            input("真实身份留痕", "invoice"),
            session.token.unwrap(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let operator: String = sqlx::query_scalar("SELECT operator FROM operation_audit_logs WHERE module_name='匹配规则' AND object_ref=?").bind(&saved.id).fetch_one(db.pool()).await.unwrap();
        finish(db, path).await;
        assert_eq!(operator, "规则复核员 (rule-reviewer)");
    }

    #[tokio::test]
    async fn altered_definition_during_write_or_audit_is_not_committed() {
        for after_audit in [false, true] {
            let (db, path) = fixture().await;
            let sql = if after_audit {
                "CREATE TRIGGER alter_rule AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='匹配规则' BEGIN UPDATE matching_rules SET priority=9999 WHERE id=NEW.object_ref; END"
            } else {
                "CREATE TRIGGER alter_rule AFTER INSERT ON matching_rules BEGIN UPDATE matching_rules SET priority=9999 WHERE id=NEW.id; END"
            };
            sqlx::query(sql).execute(db.pool()).await.unwrap();
            let result = create(input("回读内容变化", "invoice"), &db).await;
            let rules: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM matching_rules")
                .fetch_one(db.pool())
                .await
                .unwrap();
            let audits: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='匹配规则'",
            )
            .fetch_one(db.pool())
            .await
            .unwrap();
            finish(db, path).await;
            assert!(
                result.is_err(),
                "a changed definition was committed, after_audit={after_audit}"
            );
            assert_eq!(rules, 0);
            assert_eq!(audits, 0);
        }
    }
}
