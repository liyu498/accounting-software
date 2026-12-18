use crate::db::Database;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqliteConnection;
use std::sync::OnceLock;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentActionPolicy {
    pub action_code: String,
    pub authorization_level: String,
    pub label: String,
    pub resource: String,
    pub create_action: String,
    pub decision_action: String,
    pub target_kind: String,
    pub requires_second_confirmation: bool,
    pub supports_similar_draft: bool,
}

pub(crate) fn policies() -> &'static [AgentActionPolicy] {
    static POLICIES: OnceLock<Vec<AgentActionPolicy>> = OnceLock::new();
    POLICIES.get_or_init(|| {
        serde_json::from_str(include_str!("../../../src/lib/agentActionPolicies.json"))
            .expect("valid compiled agent action policies")
    })
}
fn policy(code: &str) -> Result<&'static AgentActionPolicy, String> {
    policies()
        .iter()
        .find(|p| p.action_code == code)
        .ok_or("智能体动作编码无效".into())
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow, PartialEq)]
pub struct AgentL1AutoAllowPolicy {
    pub company_id: String,
    pub action_code: String,
    pub enabled: bool,
    pub updated_by: Option<String>,
    pub updated_at: Option<String>,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetAgentL1AutoAllowInput {
    pub company_id: String,
    pub action_code: String,
    pub enabled: bool,
}
fn l1_policy(code: &str) -> Result<&'static AgentActionPolicy, String> {
    let p = policy(code)?;
    if p.authorization_level != "L1" {
        return Err("仅 L1 动作支持配置同类草稿自动放行，L0/L2/L3 策略不可更改".into());
    }
    Ok(p)
}
async fn active_company(c: &mut SqliteConnection, company: &str) -> Result<(), String> {
    if !nonempty(company, 128) {
        return Err("必须指定活动账套".into());
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(company)
    .fetch_one(c)
    .await
    .map_err(|e| e.to_string())?;
    if count != 1 {
        return Err("账套不存在、已停用或已删除".into());
    }
    Ok(())
}
async fn read_l1_policy(
    c: &mut SqliteConnection,
    company: &str,
    code: &str,
) -> Result<AgentL1AutoAllowPolicy, String> {
    Ok(sqlx::query_as(
        "SELECT * FROM agent_l1_auto_allow_policies WHERE company_id=? AND action_code=?",
    )
    .bind(company)
    .bind(code)
    .fetch_optional(c)
    .await
    .map_err(|e| e.to_string())?
    .unwrap_or(AgentL1AutoAllowPolicy {
        company_id: company.into(),
        action_code: code.into(),
        enabled: false,
        updated_by: None,
        updated_at: None,
    }))
}
async fn write_l1_policy(
    c: &mut SqliteConnection,
    company: &str,
    code: &str,
    enabled: bool,
    actor: &str,
) -> Result<AgentL1AutoAllowPolicy, String> {
    l1_policy(code)?;
    sqlx::query("INSERT INTO agent_l1_auto_allow_policies(company_id,action_code,enabled,updated_by) VALUES(?,?,?,?) ON CONFLICT(company_id,action_code) DO UPDATE SET enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=datetime('now')")
        .bind(company).bind(code).bind(enabled).bind(actor).execute(&mut *c).await.map_err(|e|e.to_string())?;
    let row = read_l1_policy(c, company, code).await?;
    if row.enabled != enabled
        || row.updated_by.as_deref() != Some(actor)
        || row.updated_at.as_deref().is_none_or(str::is_empty)
    {
        return Err("L1 策略回读不一致，事务已回滚".into());
    }
    Ok(row)
}

#[tauri::command]
pub async fn get_agent_l1_auto_allow_policies(
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Vec<AgentL1AutoAllowPolicy>, String> {
    let mut c = db.pool().acquire().await.map_err(|e| e.to_string())?;
    authorized(&mut c, &auth_token, Some(&company_id), "settings", "view").await?;
    active_company(&mut c, &company_id).await?;
    let mut rows = Vec::new();
    for p in policies().iter().filter(|p| p.authorization_level == "L1") {
        rows.push(read_l1_policy(&mut c, &company_id, &p.action_code).await?);
    }
    Ok(rows)
}
#[tauri::command]
pub async fn set_agent_l1_auto_allow_policy(
    input: SetAgentL1AutoAllowInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AgentL1AutoAllowPolicy, String> {
    l1_policy(&input.action_code)?;
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    authorized(
        &mut tx,
        &auth_token,
        Some(&input.company_id),
        "settings",
        "edit",
    )
    .await?;
    active_company(&mut tx, &input.company_id).await?;
    let saved = write_l1_policy(
        &mut tx,
        &input.company_id,
        &input.action_code,
        input.enabled,
        &actor,
    )
    .await?;
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'智能体授权','更新 L1 自动放行策略',?,'medium','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(&input.company_id).bind(format!("{}:{}",input.company_id,input.action_code))
        .bind(json!({"action_code":input.action_code,"enabled":input.enabled}).to_string()).bind(&actor).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    if read_l1_policy(&mut tx, &input.company_id, &input.action_code).await? != saved {
        return Err("策略审计后回读不一致，已回滚".into());
    }
    authorized(
        &mut tx,
        &auth_token,
        Some(&input.company_id),
        "settings",
        "edit",
    )
    .await?;
    active_company(&mut tx, &input.company_id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(saved)
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow, PartialEq)]
pub struct ApprovalRecord {
    pub id: String,
    pub company_id: String,
    pub period: String,
    pub period_id: String,
    pub action_code: String,
    pub authorization_level: String,
    pub initiator_kind: String,
    pub status: String,
    pub target_ids_json: String,
    pub summary_json: String,
    pub evidence_refs_json: String,
    pub snapshot_fingerprint: String,
    pub allow_similar_draft: i64,
    pub decision_reason: Option<String>,
    pub rule_suggestion_status: Option<String>,
    pub created_by: String,
    pub decided_by: Option<String>,
    pub decided_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateApprovalInput {
    pub company_id: String,
    pub period: String,
    pub period_id: String,
    pub action_code: String,
    pub target_ids_json: String,
    pub summary_json: String,
    pub evidence_refs_json: String,
    pub snapshot_fingerprint: String,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DecideApprovalInput {
    pub id: String,
    pub expected_company_id: String,
    pub expected_period: String,
    pub expected_snapshot_fingerprint: String,
    pub decision: String,
    #[serde(default)]
    pub allow_similar_draft: bool,
    #[serde(default)]
    pub second_confirmation: bool,
    pub decision_reason: Option<String>,
}

fn nonempty(value: &str, maximum: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= maximum
}
fn compact(value: &Value, depth: usize) -> bool {
    if depth > 3 {
        return false;
    }
    match value {
        Value::Object(fields) => {
            fields.len() <= 30
                && fields.iter().all(|(key, value)| {
                    !["rows", "entries", "lines", "response_payload"].contains(&key.as_str())
                        && compact(value, depth + 1)
                })
        }
        Value::Array(items) => {
            items.len() <= 20
                && items
                    .iter()
                    .all(|item| !item.is_object() && !item.is_array() && compact(item, depth + 1))
        }
        Value::String(s) => s.chars().count() <= 1000,
        _ => true,
    }
}
fn payloads(input: &CreateApprovalInput) -> Result<Vec<String>, String> {
    if !nonempty(&input.snapshot_fingerprint, 256)
        || !nonempty(&input.company_id, 128)
        || !nonempty(&input.period_id, 128)
    {
        return Err("审批范围或快照指纹无效".into());
    }
    super::personnel_validation::month(&input.period)?;
    if input.target_ids_json.len() > 131072
        || input.summary_json.len() > 8192
        || input.evidence_refs_json.len() > 65536
    {
        return Err("审批只允许精简摘要与依据引用".into());
    }
    let ids: Vec<String> =
        serde_json::from_str(&input.target_ids_json).map_err(|_| "受影响对象须为ID数组")?;
    if ids.len() > 1000
        || ids.iter().any(|id| !nonempty(id, 128))
        || ids.iter().collect::<std::collections::HashSet<_>>().len() != ids.len()
    {
        return Err("受影响对象ID无效或重复".into());
    }
    let summary: Value =
        serde_json::from_str(&input.summary_json).map_err(|_| "审批摘要JSON无效")?;
    let evidence: Value =
        serde_json::from_str(&input.evidence_refs_json).map_err(|_| "审批依据JSON无效")?;
    if !summary.is_object()
        || !compact(&summary, 0)
        || !evidence.is_array()
        || evidence.as_array().is_some_and(|a| {
            a.len() > 100
                || a.iter()
                    .any(|r| !r.is_string() && !r.is_object() || !compact(r, 0))
        })
    {
        return Err("审批只允许精简摘要与依据引用，不保存全量明细".into());
    }
    Ok(ids)
}

async fn authorized(
    c: &mut SqliteConnection,
    token: &str,
    company: Option<&str>,
    resource: &str,
    action: &str,
) -> Result<(), String> {
    let id = super::auth::validate_session_token(token)?;
    let (role, role_id): (String, Option<String>) =
        sqlx::query_as("SELECT role,role_id FROM users WHERE id=?")
            .bind(&id)
            .fetch_optional(&mut *c)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("登录用户不存在")?;
    if !super::auth::connection_permission(c, &role, role_id.as_deref(), resource, action).await? {
        return Err(format!("当前账户无权执行 {resource}:{action}"));
    }
    if role != "admin" {
        if let Some(company) = company {
            let assigned: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM user_companies WHERE user_id=? AND company_id=?",
            )
            .bind(&id)
            .bind(company)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
            if assigned != 1 {
                return Err("当前账户无权访问审批账套".into());
            }
        }
    }
    Ok(())
}
async fn context(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
    period_id: &str,
) -> Result<(), String> {
    super::personnel_validation::month(period)?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM companies c JOIN accounting_periods p ON p.company_id=c.id WHERE c.id=? AND c.is_active=1 AND c.is_deleted=0 AND p.id=? AND printf('%04d-%02d',p.period_year,p.period_month)=?")
        .bind(company).bind(period_id).bind(period).fetch_one(c).await.map_err(|e|e.to_string())?;
    if count != 1 {
        return Err("审批账套、账期或期间标识不一致，或账套已停用".into());
    }
    Ok(())
}
async fn targets(
    c: &mut SqliteConnection,
    p: &AgentActionPolicy,
    input: &CreateApprovalInput,
    ids: &[String],
) -> Result<(), String> {
    if p.target_kind == "none" {
        return Ok(());
    }
    if ids.is_empty() {
        return Err("此动作必须明确受影响对象".into());
    }
    for id in ids {
        let valid = match p.target_kind.as_str() {
            "voucher" => sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM vouchers WHERE id=? AND company_id=? AND period_id=?").bind(id).bind(&input.company_id).bind(&input.period_id).fetch_one(&mut *c).await,
            "period" => sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM accounting_periods WHERE id=? AND company_id=? AND id=?").bind(id).bind(&input.company_id).bind(&input.period_id).fetch_one(&mut *c).await,
            "tax_task" => sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM tax_declaration_tasks WHERE id=? AND company_id=? AND period=?").bind(id).bind(&input.company_id).bind(&input.period).fetch_one(&mut *c).await,
            "company" => { if id == &input.company_id { Ok(1) } else { Ok(0) } },
            _ => return Err("审批目标类型无效".into()),
        }.map_err(|e: sqlx::Error|e.to_string())?;
        if valid != 1 {
            return Err("受影响对象不存在或跨账套、跨期间，不能合并审批".into());
        }
    }
    Ok(())
}
async fn audit(
    c: &mut SqliteConnection,
    row: &ApprovalRecord,
    actor: &str,
    action: &str,
) -> Result<(), String> {
    let detail = json!({"action_code":row.action_code,"authorization_level":row.authorization_level,"snapshot_fingerprint":row.snapshot_fingerprint,"decision_reason":row.decision_reason,"status":row.status});
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'智能体审批',?,?,'high','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(&row.company_id).bind(action).bind(&row.id).bind(detail.to_string()).bind(actor).execute(c).await.map_err(|e|e.to_string())?;
    Ok(())
}
async fn record(
    c: &mut SqliteConnection,
    id: &str,
    company: &str,
) -> Result<ApprovalRecord, String> {
    sqlx::query_as("SELECT * FROM approval_records WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("审批记录不存在或不属于当前账套".into())
}

#[tauri::command]
pub async fn get_agent_action_policies(
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Vec<AgentActionPolicy>, String> {
    let mut c = db.pool().acquire().await.map_err(|e| e.to_string())?;
    authorized(&mut c, &auth_token, None, "settings", "view").await?;
    Ok(policies().to_vec())
}
#[tauri::command]
pub async fn get_approval_records(
    company_id: String,
    period: Option<String>,
    status: Option<String>,
    action_code: Option<String>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Vec<ApprovalRecord>, String> {
    if !nonempty(&company_id, 128) {
        return Err("必须指定审批账套".into());
    }
    if let Some(p) = &period {
        super::personnel_validation::month(p)?;
    }
    if status
        .as_deref()
        .is_some_and(|s| !["pending", "approved", "rejected", "expired"].contains(&s))
    {
        return Err("审批状态无效".into());
    }
    if let Some(code) = &action_code {
        policy(code)?;
    }
    let mut c = db.pool().acquire().await.map_err(|e| e.to_string())?;
    authorized(&mut c, &auth_token, Some(&company_id), "settings", "view").await?;
    sqlx::query_as("SELECT * FROM approval_records WHERE company_id=? AND (? IS NULL OR period=?) AND (? IS NULL OR status=?) AND (? IS NULL OR action_code=?) ORDER BY created_at DESC,rowid DESC")
        .bind(company_id).bind(&period).bind(&period).bind(&status).bind(&status).bind(&action_code).bind(&action_code).fetch_all(&mut *c).await.map_err(|e|e.to_string())
}
#[tauri::command]
pub async fn create_approval_record(
    input: CreateApprovalInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<ApprovalRecord, String> {
    let p = policy(&input.action_code)?;
    if p.authorization_level == "L0" {
        return Err("L0 自动执行，不创建待审批记录".into());
    }
    let ids = payloads(&input)?;
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    authorized(
        &mut tx,
        &auth_token,
        Some(&input.company_id),
        "vouchers",
        "create",
    )
    .await?;
    authorized(
        &mut tx,
        &auth_token,
        Some(&input.company_id),
        &p.resource,
        &p.create_action,
    )
    .await?;
    context(&mut tx, &input.company_id, &input.period, &input.period_id).await?;
    targets(&mut tx, p, &input, &ids).await?;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO approval_records(id,company_id,period,period_id,action_code,authorization_level,initiator_kind,target_ids_json,summary_json,evidence_refs_json,snapshot_fingerprint,created_by) VALUES(?,?,?,?,?,?,'agent',?,?,?,?,?)")
        .bind(&id).bind(&input.company_id).bind(&input.period).bind(&input.period_id).bind(&input.action_code).bind(&p.authorization_level).bind(&input.target_ids_json).bind(&input.summary_json).bind(&input.evidence_refs_json).bind(&input.snapshot_fingerprint).bind(&actor).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    let saved = record(&mut tx, &id, &input.company_id).await?;
    audit(&mut tx, &saved, &actor, "创建智能体审批").await?;
    if record(&mut tx, &id, &input.company_id).await? != saved {
        return Err("审批回读不一致，事务已回滚".into());
    }
    context(&mut tx, &input.company_id, &input.period, &input.period_id).await?;
    authorized(
        &mut tx,
        &auth_token,
        Some(&input.company_id),
        &p.resource,
        &p.create_action,
    )
    .await?;
    authorized(
        &mut tx,
        &auth_token,
        Some(&input.company_id),
        "vouchers",
        "create",
    )
    .await?;
    targets(&mut tx, p, &input, &ids).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(saved)
}
#[tauri::command]
pub async fn decide_approval_record(
    input: DecideApprovalInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<ApprovalRecord, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let row = record(&mut tx, &input.id, &input.expected_company_id).await?;
    let p = policy(&row.action_code)?;
    authorized(
        &mut tx,
        &auth_token,
        Some(&row.company_id),
        "vouchers",
        "approve",
    )
    .await?;
    authorized(
        &mut tx,
        &auth_token,
        Some(&row.company_id),
        &p.resource,
        &p.decision_action,
    )
    .await?;
    context(&mut tx, &row.company_id, &row.period, &row.period_id).await?;
    if row.period != input.expected_period
        || row.snapshot_fingerprint != input.expected_snapshot_fingerprint
        || row.status != "pending"
        || row.authorization_level != p.authorization_level
        || row.initiator_kind != "agent"
    {
        return Err("审批上下文、快照或状态已变化".into());
    }
    if !["approved", "rejected"].contains(&input.decision.as_str())
        || input.allow_similar_draft
            && (p.authorization_level != "L1" || input.decision != "approved")
    {
        return Err("审批决策无效，只有 L1 批准支持同类草稿授权".into());
    }
    if p.authorization_level == "L3" && input.decision == "approved" && !input.second_confirmation {
        return Err("L3 批准必须二次确认".into());
    }
    let original = CreateApprovalInput {
        company_id: row.company_id.clone(),
        period: row.period.clone(),
        period_id: row.period_id.clone(),
        action_code: row.action_code.clone(),
        target_ids_json: row.target_ids_json.clone(),
        summary_json: row.summary_json.clone(),
        evidence_refs_json: row.evidence_refs_json.clone(),
        snapshot_fingerprint: row.snapshot_fingerprint.clone(),
    };
    let ids = payloads(&original)?;
    targets(&mut tx, p, &original, &ids).await?;
    let reason = input
        .decision_reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if reason.is_some_and(|s| s.chars().count() > 2000)
        || input.decision == "rejected" && reason.is_none()
    {
        return Err("拒绝审批必须填写有效原因".into());
    }
    let suggestion = if p.authorization_level == "L1" && input.decision == "rejected" {
        Some("pending_review")
    } else {
        None
    };
    sqlx::query("UPDATE approval_records SET status=?,allow_similar_draft=?,decision_reason=?,rule_suggestion_status=?,decided_by=?,decided_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND company_id=? AND status='pending'")
        .bind(&input.decision).bind(i64::from(input.allow_similar_draft)).bind(reason).bind(suggestion).bind(&actor).bind(&row.id).bind(&row.company_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    let saved = record(&mut tx, &row.id, &row.company_id).await?;
    let expected = ApprovalRecord {
        status: input.decision,
        allow_similar_draft: i64::from(input.allow_similar_draft),
        decision_reason: reason.map(str::to_string),
        rule_suggestion_status: suggestion.map(str::to_string),
        decided_by: Some(actor.clone()),
        decided_at: saved.decided_at.clone(),
        updated_at: saved.updated_at.clone(),
        ..row.clone()
    };
    if saved != expected {
        return Err("审批决策回读不一致，已回滚".into());
    }
    let saved_policy = if input.allow_similar_draft {
        authorized(
            &mut tx,
            &auth_token,
            Some(&row.company_id),
            "settings",
            "edit",
        )
        .await?;
        Some(write_l1_policy(&mut tx, &row.company_id, &row.action_code, true, &actor).await?)
    } else {
        None
    };
    audit(&mut tx, &saved, &actor, "决策智能体审批").await?;
    if let Some(saved_policy) = saved_policy {
        if read_l1_policy(&mut tx, &row.company_id, &row.action_code).await? != saved_policy {
            return Err("审批联动策略回读不一致，已回滚".into());
        }
        authorized(
            &mut tx,
            &auth_token,
            Some(&row.company_id),
            "settings",
            "edit",
        )
        .await?;
    }
    if record(&mut tx, &row.id, &row.company_id).await? != expected {
        return Err("审批审计后回读不一致，已回滚".into());
    }
    authorized(
        &mut tx,
        &auth_token,
        Some(&row.company_id),
        &p.resource,
        &p.decision_action,
    )
    .await?;
    authorized(
        &mut tx,
        &auth_token,
        Some(&row.company_id),
        "vouchers",
        "approve",
    )
    .await?;
    context(&mut tx, &row.company_id, &row.period, &row.period_id).await?;
    targets(&mut tx, p, &original, &ids).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(saved)
}
