use super::{currency_revaluation_guard::Scope, periods, settlement};
use crate::db::{AgencyBatchTask, Database, DbPool};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use std::collections::BTreeSet;
use std::sync::{Mutex, OnceLock};
use tauri::State;

static RUNS: OnceLock<Mutex<BTreeSet<String>>> = OnceLock::new();
struct RunLease(String);
impl Drop for RunLease {
    fn drop(&mut self) {
        if let Ok(mut runs) = RUNS.get_or_init(Mutex::default).lock() {
            runs.remove(&self.0);
        }
    }
}
async fn run_key(c: &mut SqliteConnection, id: &str) -> Result<String, String> {
    let file: String =
        sqlx::query_scalar("SELECT file FROM pragma_database_list WHERE name='main'")
            .fetch_one(c)
            .await
            .map_err(|e| e.to_string())?;
    hash(&(file, id))
}
fn running(key: &str) -> Result<bool, String> {
    Ok(RUNS
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| "执行锁异常，请重新启动应用后核对实际结果")?
        .contains(key))
}
async fn lease(pool: &DbPool, id: &str) -> Result<RunLease, String> {
    let key = {
        let mut c = pool.acquire().await.map_err(|e| e.to_string())?;
        run_key(&mut c, id).await?
    };
    let mut runs = RUNS
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| "执行锁异常，请重新启动应用后核对实际结果")?;
    if !runs.insert(key.clone()) {
        return Err("该任务正在本进程执行，请刷新实际进度".into());
    }
    Ok(RunLease(key))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Check {
    pub code: String,
    pub name: String,
    pub status: String,
    pub detail: String,
    pub amount: Option<f64>,
    pub target_amount: Option<f64>,
    pub difference: Option<f64>,
    pub path: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Company {
    pub company_id: String,
    pub company_code: String,
    pub company_name: String,
    pub period_id: Option<String>,
    pub can_close: bool,
    pub source_fingerprint: Option<String>,
    pub checks: Vec<Check>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Report {
    pub task_id: String,
    pub period: String,
    pub companies: Vec<Company>,
    pub fingerprint: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub task_id: String,
    pub version: i64,
    pub report: Report,
    pub checked_by: String,
    pub checked_at: String,
}
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Audit {
    pub id: String,
    pub action: String,
    pub operator: String,
    pub created_at: String,
    pub detail: String,
}
#[derive(Debug, Serialize)]
pub struct Context {
    pub task: AgencyBatchTask,
    pub snapshot: Option<Snapshot>,
    pub current: Report,
    pub fresh: bool,
    pub running: bool,
    pub logs: Vec<Audit>,
    pub results: Vec<crate::db::AgencyBatchTaskItem>,
}

fn hash(value: &impl Serialize) -> Result<String, String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(value).map_err(|e| e.to_string())?)
    ))
}
fn report_hash(report: &Report) -> Result<String, String> {
    hash(&(&report.task_id, &report.period, &report.companies))
}
fn check(code: &str, name: &str, path: &str, result: Result<(), String>) -> Check {
    Check {
        code: code.into(),
        name: name.into(),
        status: if result.is_ok() { "passed" } else { "blocked" }.into(),
        detail: result.err().unwrap_or_else(|| "已核对".into()),
        amount: None,
        target_amount: None,
        difference: None,
        path: path.into(),
    }
}
fn month(value: &str) -> Result<(i32, i32), String> {
    use chrono::Datelike;
    let date = chrono::NaiveDate::parse_from_str(&format!("{value}-01"), "%Y-%m-%d")
        .map_err(|_| "批量结账账期必须为有效YYYY-MM".to_string())?;
    if date.format("%Y-%m").to_string() != value || !(1900..=9999).contains(&date.year()) {
        return Err("批量结账账期必须为有效YYYY-MM".into());
    }
    Ok((date.year(), date.month() as i32))
}
pub(crate) async fn source(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
) -> Result<String, String> {
    let financial = Scope::all(company).fingerprint(c).await?;
    let rules: Vec<settlement::SettlementRule> =
        sqlx::query_as("SELECT * FROM settlement_rules WHERE company_id=? ORDER BY id")
            .bind(company)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let controls = periods::build_accounting_reconciliation_on_connection(c, period).await?;
    hash(&(financial, rules, controls))
}
pub(crate) async fn report(
    c: &mut SqliteConnection,
    task: &AgencyBatchTask,
) -> Result<Report, String> {
    if task.task_type != "closing_precheck" {
        return Err("此任务不是批量结账任务".into());
    }
    let (year, month) = month(&task.period)?;
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT id,code,name FROM companies WHERE is_active=1 AND is_deleted=0 ORDER BY id",
    )
    .fetch_all(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    let mut companies = Vec::new();
    for (company_id, company_code, company_name) in rows {
        let period_id:Option<String>=sqlx::query_scalar("SELECT id FROM accounting_periods WHERE company_id=? AND period_year=? AND period_month=?").bind(&company_id).bind(year).bind(month).fetch_optional(&mut *c).await.map_err(|e|e.to_string())?;
        let mut row = Company {
            company_id,
            company_code,
            company_name,
            period_id,
            can_close: false,
            source_fingerprint: None,
            checks: Vec::new(),
        };
        if let Some(period) = row.period_id.as_deref() {
            row.checks.push(check(
                "sequence",
                "账期状态与顺序",
                "/settings/period-management",
                periods::ensure_period_close_sequence_on_connection(c, &row.company_id, period)
                    .await,
            ));
            let drafts:i64=sqlx::query_scalar("SELECT COUNT(*) FROM vouchers WHERE company_id=? AND period_id=? AND status='draft' AND is_deleted=0").bind(&row.company_id).bind(period).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
            row.checks.push(check(
                "drafts",
                "草稿凭证",
                "/vouchers",
                if drafts == 0 {
                    Ok(())
                } else {
                    Err(format!("存在{drafts}张草稿凭证，请先审核或删除"))
                },
            ));
            // Use the same enabled detail balances as the actual close guard, with exact cents.
            let balances:Vec<(f64,f64)>=sqlx::query_as("SELECT b.closing_debit,b.closing_credit FROM account_balances b JOIN account_codes a ON a.company_id=? AND a.code=b.account_code WHERE b.period_id=? AND a.is_enabled=1 AND a.is_detail=1").bind(&row.company_id).bind(period).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
            let trial = (|| {
                let mut net = num_bigint::BigInt::from(0);
                for (d, cr) in balances {
                    net += super::currency_opening::cents(d)? - super::currency_opening::cents(cr)?;
                }
                if net != num_bigint::BigInt::from(0) {
                    Err("期末试算不平衡".into())
                } else {
                    Ok(())
                }
            })();
            row.checks.push(check(
                "closing_trial",
                "期末借贷试算",
                "/reports/trial-balance",
                trial,
            ));
            // The settlement guard needs a Transaction; a savepoint keeps the shared read snapshot.
            use sqlx::Connection;
            let mut tx = c.begin().await.map_err(|e| e.to_string())?;
            let settled =
                settlement::ensure_settlement_rules_completed_in(&mut tx, &row.company_id, period)
                    .await;
            tx.rollback().await.map_err(|e| e.to_string())?;
            row.checks
                .push(check("settlement", "期末结转", "/period-closing", settled));
            match periods::build_accounting_reconciliation_on_connection(c, period).await {
                Ok(controls) => {
                    for r in controls.checks {
                        let available = r.available != Some(false);
                        row.checks.push(Check {
                            path: if r.code == "foreign_currency_closing" {
                                "/settings/currencies?view=revaluation"
                            } else {
                                "/period-closing"
                            }
                            .into(),
                            code: r.code,
                            name: r.name,
                            status: r.status,
                            detail: r.detail,
                            amount: available.then_some(r.source_amount),
                            target_amount: available.then_some(r.target_amount),
                            difference: available.then_some(r.difference),
                        });
                    }
                }
                Err(error) => row.checks.push(check(
                    "unavailable",
                    "账表与外币检查未取数",
                    "/period-closing",
                    Err(error),
                )),
            }
            match source(c, &row.company_id, period).await {
                Ok(value) => row.source_fingerprint = Some(value),
                Err(error) => row.checks.push(check(
                    "source",
                    "完整来源待核对",
                    "/period-closing",
                    Err(error),
                )),
            }
            row.can_close =
                row.source_fingerprint.is_some() && row.checks.iter().all(|r| r.status == "passed");
        } else {
            row.checks.push(check(
                "period",
                "会计账期",
                "/settings/period-management",
                Err("当前账期不存在，未执行财务检查".into()),
            ));
        }
        companies.push(row);
    }
    let mut result = Report {
        task_id: task.id.clone(),
        period: task.period.clone(),
        companies,
        fingerprint: String::new(),
    };
    result.fingerprint = report_hash(&result)?;
    Ok(result)
}
async fn task(c: &mut SqliteConnection, id: &str) -> Result<AgencyBatchTask, String> {
    sqlx::query_as("SELECT * FROM agency_batch_tasks WHERE id=?")
        .bind(id)
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("批量任务不存在".into())
}
pub(crate) async fn snapshot(
    c: &mut SqliteConnection,
    task: &AgencyBatchTask,
) -> Result<Option<Snapshot>, String> {
    let value:Option<(i64,String,String,String)>=sqlx::query_as("SELECT version,report_json,checked_by,checked_at FROM agency_closing_prechecks WHERE task_id=?").bind(&task.id).fetch_optional(c).await.map_err(|e|e.to_string())?;
    value
        .map(|(version, json, checked_by, checked_at)| {
            let report: Report = serde_json::from_str(&json).map_err(|e| e.to_string())?;
            if report.task_id != task.id
                || report.period != task.period
                || version < 1
                || report.fingerprint != report_hash(&report)?
                || report
                    .companies
                    .iter()
                    .map(|r| &r.company_id)
                    .collect::<std::collections::BTreeSet<_>>()
                    .len()
                    != report.companies.len()
            {
                return Err("已保存结账预检原定义损坏，须重新核对".into());
            }
            Ok(Snapshot {
                task_id: task.id.clone(),
                version,
                report,
                checked_by,
                checked_at,
            })
        })
        .transpose()
}
pub(crate) async fn require_fresh(
    c: &mut SqliteConnection,
    task: &AgencyBatchTask,
) -> Result<Snapshot, String> {
    let saved = snapshot(c, task)
        .await?
        .ok_or("没有逐企业财务预检记录，请重新预检")?;
    let actual = report(c, task).await?;
    if actual.fingerprint != saved.report.fingerprint {
        return Err("账套范围或财务来源已变化，请重新预检和审批".into());
    }
    if !saved.report.companies.iter().any(|r| r.can_close) {
        return Err("没有通过财务预检的账套".into());
    }
    validate_results(c, task, &saved).await?;
    Ok(saved)
}
async fn approved_scope(
    c: &mut SqliteConnection,
    t: &AgencyBatchTask,
    saved: &Snapshot,
    required: bool,
) -> Result<Option<BTreeSet<String>>, String> {
    let value: Option<String> = sqlx::query_scalar("SELECT detail FROM operation_audit_logs WHERE module_name='批量操作' AND company_id IS NULL AND object_ref=? AND action='审批结账财务预检' ORDER BY rowid DESC LIMIT 1")
        .bind(&t.id).fetch_optional(&mut *c).await.map_err(|e|e.to_string())?;
    let Some(value) = value else {
        return if required {
            Err("缺少不可变审批范围记录".into())
        } else {
            Ok(None)
        };
    };
    let value: serde_json::Value = serde_json::from_str(&value).map_err(|_| "审批范围记录损坏")?;
    let original: Snapshot =
        serde_json::from_value(value["snapshot"].clone()).map_err(|_| "审批范围快照损坏")?;
    if hash(&original)? != hash(saved)? {
        return if required {
            Err("审批范围快照已变化".into())
        } else {
            Ok(None)
        };
    }
    let passing: BTreeSet<String> = saved
        .report
        .companies
        .iter()
        .filter(|c| c.can_close)
        .map(|c| c.company_id.clone())
        .collect();
    let ids: Vec<String> = if let Some(ids) = value.get("approved_company_ids") {
        serde_json::from_value(ids.clone()).map_err(|_| "审批企业范围损坏")?
    } else {
        passing.iter().cloned().collect()
    };
    let included: BTreeSet<String> = ids.iter().cloned().collect();
    if included.is_empty() || included.len() != ids.len() || !included.is_subset(&passing) {
        return Err("审批企业范围无效".into());
    }
    if let Some(ids) = value.get("excluded_company_ids") {
        let excluded: Vec<String> =
            serde_json::from_value(ids.clone()).map_err(|_| "排除企业范围损坏")?;
        if excluded.len() != passing.difference(&included).count()
            || excluded.iter().cloned().collect::<BTreeSet<_>>()
                != passing.difference(&included).cloned().collect()
        {
            return Err("排除企业范围与审批记录不一致".into());
        }
    }
    Ok(Some(included))
}

async fn validate_results(
    c: &mut SqliteConnection,
    t: &AgencyBatchTask,
    saved: &Snapshot,
) -> Result<(), String> {
    let phase: String = sqlx::query_scalar("SELECT status FROM agency_batch_tasks WHERE id=?")
        .bind(&t.id)
        .fetch_one(&mut *c)
        .await
        .map_err(|e| e.to_string())?;
    let scope = if phase == "awaiting_approval" {
        None
    } else {
        approved_scope(
            c,
            t,
            saved,
            [
                "prechecked",
                "processing",
                "completed",
                "completed_with_errors",
            ]
            .contains(&phase.as_str()),
        )
        .await?
    };
    let rows:Vec<(String,Option<String>,String,Option<String>,Option<String>)>=sqlx::query_as("SELECT company_id,period_id,status,result_summary,error_message FROM agency_batch_task_items WHERE task_id=? ORDER BY company_id").bind(&t.id).fetch_all(c).await.map_err(|e|e.to_string())?;
    if rows.len() != saved.report.companies.len()
        || rows
            .iter()
            .any(|(company, period, status, summary, error)| {
                let Some(row) = saved
                    .report
                    .companies
                    .iter()
                    .find(|v| &v.company_id == company)
                else {
                    return true;
                };
                if row.can_close && scope.as_ref().is_some_and(|scope| !scope.contains(company)) {
                    return &row.period_id != period
                        || status != "excluded"
                        || summary.as_deref() != Some("审批时人工排除，本次不结账")
                        || error.is_some();
                }
                &row.period_id != period
                    || !row.can_close && status != "blocked"
                    || row.can_close
                        && match phase.as_str() {
                            "awaiting_approval" | "prechecked" => status != "prechecked",
                            "processing" => {
                                !["processing", "completed", "blocked"].contains(&status.as_str())
                            }
                            "completed" | "completed_with_errors" => {
                                !["completed", "blocked"].contains(&status.as_str())
                            }
                            "blocked" | "cancelled" => {
                                !["prechecked", "blocked"].contains(&status.as_str())
                            }
                            _ => true,
                        }
            })
    {
        return Err("逐企业执行记录缺失或超出审批范围".into());
    }
    Ok(())
}
pub(crate) async fn review(
    pool: &DbPool,
    id: &str,
    decision: &str,
    actor: &str,
    approved_company_ids: Option<&[String]>,
) -> Result<AgencyBatchTask, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let original = task(&mut tx, id).await?;
    if original.task_type != "closing_precheck"
        || original.status != "awaiting_approval"
        || original.requires_approval != 1
    {
        return Err("当前结账任务不在待审批状态".into());
    }
    let next = match decision {
        "approved" => "prechecked",
        "rejected" => "blocked",
        _ => return Err("无效的审批决定".into()),
    };
    let saved = if decision == "approved" {
        Some(require_fresh(&mut tx, &original).await?)
    } else {
        None
    };
    let mut included = BTreeSet::new();
    let mut excluded = BTreeSet::new();
    if let Some(s) = &saved {
        let passing: BTreeSet<String> = s
            .report
            .companies
            .iter()
            .filter(|r| r.can_close)
            .map(|r| r.company_id.clone())
            .collect();
        included = approved_company_ids
            .map(|ids| ids.iter().cloned().collect())
            .unwrap_or_else(|| passing.clone());
        if included.is_empty()
            || approved_company_ids.is_some_and(|ids| ids.len() != included.len())
            || !included.is_subset(&passing)
        {
            return Err("审批须至少纳入一户预检通过企业，不能重复、强勾阻断或未知企业".into());
        }
        excluded = passing.difference(&included).cloned().collect();
        for company in &excluded {
            let count=sqlx::query("UPDATE agency_batch_task_items SET status='excluded',result_summary='审批时人工排除，本次不结账',error_message=NULL,updated_at=datetime('now') WHERE task_id=? AND company_id=? AND status='prechecked'")
                .bind(id).bind(company).execute(&mut *tx).await.map_err(|e|e.to_string())?.rows_affected();
            if count != 1 {
                return Err("排除范围回读不一致".into());
            }
        }
    } else if approved_company_ids.is_some() {
        return Err("驳回审批不能携带纳入范围".into());
    }
    let summary = if let Some(s) = &saved {
        if !excluded.is_empty() {
            format!(
                "人工通过第{}版财务预检，仅{}户纳入执行；人工排除{}户，本次不结账；尚未结账。",
                s.version,
                included.len(),
                excluded.len()
            )
        } else {
            format!(
                "人工通过第{}版财务预检，仅{}户纳入执行；尚未结账。",
                s.version,
                s.report.companies.iter().filter(|r| r.can_close).count()
            )
        }
    } else {
        "财务预检已驳回，尚未结账。".into()
    };
    sqlx::query("UPDATE agency_batch_tasks SET status=?,result_summary=?,operator=?,updated_at=datetime('now') WHERE id=? AND status='awaiting_approval' AND requires_approval=1").bind(next).bind(&summary).bind(actor).bind(id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    audit(
        &mut tx,
        id,
        if decision == "approved" {
            "审批结账财务预检"
        } else {
            "驳回结账财务预检"
        },
        actor,
        &serde_json::json!({"decision":decision,"snapshot":saved,"approved_company_ids":included,"excluded_company_ids":excluded}),
    )
    .await?;
    if let Some(before) = saved {
        let after = require_fresh(&mut tx, &original).await?;
        if hash(&before)? != hash(&after)? {
            return Err("审批期间预检原定义已变化，已回滚".into());
        }
    }
    let actual = task(&mut tx, id).await?;
    if actual.status != next
        || actual.period != original.period
        || actual.task_type != original.task_type
        || actual.operator.as_deref() != Some(actor)
        || actual.result_summary.as_deref() != Some(&summary)
    {
        return Err("审批回读不一致，已回滚".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(actual)
}
pub(crate) async fn precheck(
    pool: &DbPool,
    id: &str,
    actor: &str,
) -> Result<AgencyBatchTask, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let task = task(&mut tx, id).await?;
    if !["queued", "blocked", "awaiting_approval", "prechecked"].contains(&task.status.as_str()) {
        return Err("当前结账任务不能重新预检".into());
    }
    let current = report(&mut tx, &task).await?;
    let version: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(version),0)+1 FROM agency_closing_prechecks WHERE task_id=?",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    let json = serde_json::to_string(&current).map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("INSERT INTO agency_closing_prechecks(task_id,version,report_json,checked_by,checked_at) VALUES(?,?,?,?,?) ON CONFLICT(task_id) DO UPDATE SET version=excluded.version,report_json=excluded.report_json,checked_by=excluded.checked_by,checked_at=excluded.checked_at").bind(id).bind(version).bind(&json).bind(actor).bind(&now).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    sqlx::query("DELETE FROM agency_batch_task_items WHERE task_id=?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    for row in &current.companies {
        let errors = row
            .checks
            .iter()
            .filter(|r| r.status != "passed")
            .map(|r| format!("{}：{}", r.name, r.detail))
            .collect::<Vec<_>>()
            .join("；");
        sqlx::query("INSERT INTO agency_batch_task_items(id,task_id,company_id,period_id,action,status,result_summary,error_message) VALUES(?,?,?,?,?,?,?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(id).bind(&row.company_id).bind(&row.period_id).bind("结账财务预检").bind(if row.can_close{"prechecked"}else{"blocked"}).bind(if row.can_close{"本次通过财务预检，尚未结账"}else{"本次不纳入执行"}).bind(if errors.is_empty(){None}else{Some(errors)}).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    let passed = current.companies.iter().filter(|r| r.can_close).count();
    let summary = format!(
        "逐企业财务预检：通过{passed}户，阻断{}户；审批和执行仅限本次通过范围，尚未结账。",
        current.companies.len() - passed
    );
    let next = if passed > 0 {
        "awaiting_approval"
    } else {
        "blocked"
    };
    sqlx::query("UPDATE agency_batch_tasks SET status=?,progress_current=?,progress_total=?,result_summary=?,operator=?,requires_approval=1,updated_at=? WHERE id=?").bind(next).bind(current.companies.len() as i64).bind(current.companies.len() as i64).bind(&summary).bind(actor).bind(&now).bind(id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    audit(
        &mut tx,
        id,
        "执行结账财务预检",
        actor,
        &serde_json::json!({"version":version,"report":current}),
    )
    .await?;
    let actual = report(&mut tx, &task).await?;
    if actual.fingerprint != current.fingerprint {
        return Err("预检提交期间财务来源已变化，已回滚".into());
    }
    let result = task_on(&mut tx, id).await?;
    let saved = snapshot(&mut tx, &result)
        .await?
        .ok_or("预检记录回读缺失")?;
    validate_results(&mut tx, &result, &saved).await?;
    if result.status != next
        || result.requires_approval != 1
        || saved.version != version
        || saved.report.fingerprint != current.fingerprint
        || saved.checked_by != actor
        || saved.checked_at != now
    {
        return Err("预检结果回读不一致，已回滚".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
async fn task_on(c: &mut SqliteConnection, id: &str) -> Result<AgencyBatchTask, String> {
    task(c, id).await
}
pub(crate) struct CloseRequest {
    pub task_id: String,
    pub item_id: String,
    pub company_id: String,
    pub period_id: String,
    pub source_fingerprint: String,
    pub snapshot_version: i64,
    pub report_fingerprint: String,
}
pub(crate) async fn verify_receipt(
    c: &mut SqliteConnection,
    r: &CloseRequest,
    status: &str,
) -> Result<(), String> {
    let t = task(c, &r.task_id).await?;
    if t.status != "processing" || t.task_type != "closing_precheck" {
        return Err("批量结账任务状态已变化".into());
    }
    let saved = snapshot(c, &t).await?.ok_or("批量结账预检记录缺失")?;
    if !approved_scope(c, &t, &saved, true)
        .await?
        .is_some_and(|scope| scope.contains(&r.company_id))
    {
        return Err("企业不在不可变审批范围内，未结账".into());
    }
    if saved.version != r.snapshot_version
        || saved.report.fingerprint != r.report_fingerprint
        || !saved.report.companies.iter().any(|v| {
            v.company_id == r.company_id
                && v.period_id.as_deref() == Some(&r.period_id)
                && v.can_close
                && v.source_fingerprint.as_deref() == Some(&r.source_fingerprint)
        })
    {
        return Err("审批范围原定义已变化，未结账".into());
    }
    let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM agency_batch_task_items WHERE id=? AND task_id=? AND company_id=? AND period_id=? AND status=?").bind(&r.item_id).bind(&r.task_id).bind(&r.company_id).bind(&r.period_id).bind(status).fetch_one(c).await.map_err(|e|e.to_string())?;
    if count != 1 {
        return Err("逐企业执行记录已变化，未结账".into());
    }
    Ok(())
}
pub(crate) async fn finish_receipt(
    c: &mut SqliteConnection,
    r: &CloseRequest,
    actor: &str,
) -> Result<(), String> {
    verify_receipt(c, r, "processing").await?;
    sqlx::query("UPDATE agency_batch_task_items SET status='completed',result_summary='已按原生会计校验完成结账',error_message=NULL,updated_at=datetime('now') WHERE id=?").bind(&r.item_id).execute(&mut *c).await.map_err(|e|e.to_string())?;
    sqlx::query("UPDATE agency_batch_tasks SET progress_current=progress_current+1,updated_at=datetime('now') WHERE id=? AND status='processing'").bind(&r.task_id).execute(&mut *c).await.map_err(|e|e.to_string())?;
    audit(c,&r.task_id,"本户结账完成",actor,&serde_json::json!({"company_id":r.company_id,"period_id":r.period_id,"snapshot_version":r.snapshot_version})).await?;
    verify_receipt(c, r, "completed").await
}
pub(crate) async fn execute(
    pool: &DbPool,
    id: &str,
    actor: &str,
) -> Result<AgencyBatchTask, String> {
    execute_mode(pool, id, actor, false).await
}
pub(crate) async fn resume(
    pool: &DbPool,
    id: &str,
    actor: &str,
) -> Result<AgencyBatchTask, String> {
    execute_mode(pool, id, actor, true).await
}
async fn execute_mode(
    pool: &DbPool,
    id: &str,
    actor: &str,
    resume: bool,
) -> Result<AgencyBatchTask, String> {
    let _lease = lease(pool, id).await?;
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let original = task(&mut tx, id).await?;
    if original.task_type != "closing_precheck"
        || original.status != if resume { "processing" } else { "prechecked" }
        || original.requires_approval != 1
    {
        return Err("只有财务预检已审批的结账任务可以执行".into());
    }
    let saved = if resume {
        let saved = snapshot(&mut tx, &original)
            .await?
            .ok_or("没有逐企业财务预检记录，不能续办")?;
        validate_results(&mut tx, &original, &saved).await?;
        saved
    } else {
        require_fresh(&mut tx, &original).await?
    };
    // Already committed companies legitimately differ from the approval snapshot.
    let before = report(&mut tx, &original).await?.fingerprint;
    let included = approved_scope(&mut tx, &original, &saved, true)
        .await?
        .ok_or("审批范围缺失")?;
    let done: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agency_batch_task_items WHERE task_id=? AND status IN ('completed','blocked','excluded')").bind(id).fetch_one(&mut *tx).await.map_err(|e|e.to_string())?;
    sqlx::query("UPDATE agency_batch_tasks SET status='processing',progress_current=?,progress_total=?,operator=?,updated_at=datetime('now') WHERE id=? AND status=?").bind(done).bind(saved.report.companies.len() as i64).bind(actor).bind(id).bind(&original.status).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    let mut requests = Vec::new();
    for row in saved
        .report
        .companies
        .iter()
        .filter(|r| r.can_close && included.contains(&r.company_id))
    {
        let item: Option<String> = sqlx::query_scalar(
            "SELECT id FROM agency_batch_task_items WHERE task_id=? AND company_id=? AND status=?",
        )
        .bind(id)
        .bind(&row.company_id)
        .bind(if resume { "processing" } else { "prechecked" })
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| format!("预检明细已变化: {e}"))?;
        let Some(item) = item else {
            if resume {
                continue;
            } else {
                return Err("预检明细已变化".into());
            }
        };
        sqlx::query("UPDATE agency_batch_task_items SET status='processing',action='执行结账',result_summary='待执行本次批准的结账',updated_at=datetime('now') WHERE id=?").bind(&item).execute(&mut *tx).await.map_err(|e|e.to_string())?;
        requests.push(CloseRequest {
            task_id: id.into(),
            item_id: item,
            company_id: row.company_id.clone(),
            period_id: row.period_id.clone().ok_or("预检账期缺失")?,
            source_fingerprint: row.source_fingerprint.clone().ok_or("预检来源缺失")?,
            snapshot_version: saved.version,
            report_fingerprint: saved.report.fingerprint.clone(),
        });
    }
    audit(
        &mut tx,
        id,
        if resume {
            "继续批量结账"
        } else {
            "开始批量结账"
        },
        actor,
        &saved,
    )
    .await?;
    let actual = snapshot(&mut tx, &original).await?.ok_or("预检记录缺失")?;
    if hash(&saved)? != hash(&actual)? || before != report(&mut tx, &original).await?.fingerprint {
        return Err("开始执行时预检记录已变化，已回滚".into());
    }
    validate_results(&mut tx, &original, &saved).await?;
    let claimed = task(&mut tx, id).await?;
    if claimed.period != original.period
        || claimed.task_type != original.task_type
        || claimed.requires_approval != 1
        || claimed.operator.as_deref() != Some(actor)
        || claimed.progress_current != done
        || claimed.progress_total != Some(saved.report.companies.len() as i64)
    {
        return Err("执行领取回读不一致，已回滚".into());
    }
    for r in &requests {
        verify_receipt(&mut tx, r, "processing").await?;
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    for r in requests {
        if let Err(error) = periods::close_period_from_precheck(pool, &r, actor).await {
            let mut tx = pool
                .begin_with("BEGIN IMMEDIATE")
                .await
                .map_err(|e| e.to_string())?;
            verify_receipt(&mut tx, &r, "processing").await?;
            let protected =
                super::currency_revaluation_guard::Seal::capture(&mut tx, &r.company_id).await?;
            let before_task = task(&mut tx, id).await?;
            sqlx::query("UPDATE agency_batch_task_items SET status='blocked',result_summary='未结账',error_message=?,updated_at=datetime('now') WHERE id=?").bind(&error).bind(&r.item_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
            sqlx::query("UPDATE agency_batch_tasks SET progress_current=progress_current+1 WHERE id=? AND status='processing'").bind(id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
            audit(
                &mut tx,
                id,
                "本户结账阻断",
                actor,
                &serde_json::json!({"company_id":r.company_id,"error":error}),
            )
            .await?;
            protected.verify(&mut tx).await?;
            verify_receipt(&mut tx, &r, "blocked").await?;
            let after_task = task(&mut tx, id).await?;
            if after_task.period != before_task.period
                || after_task.task_type != before_task.task_type
                || after_task.requires_approval != before_task.requires_approval
                || after_task.operator != before_task.operator
                || after_task.progress_total != before_task.progress_total
                || after_task.progress_current != before_task.progress_current + 1
                || hash(&saved)?
                    != hash(
                        &snapshot(&mut tx, &after_task)
                            .await?
                            .ok_or("预检记录缺失")?,
                    )?
            {
                return Err("失败记录回读异常，已回滚；请核对逐户实际结果".into());
            }
            tx.commit().await.map_err(|e| e.to_string())?;
        }
    }
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let mut bases = Vec::new();
    for c in &saved.report.companies {
        bases.push((
            c.company_id.clone(),
            Scope::all(&c.company_id).fingerprint(&mut tx).await?,
        ));
    }
    let (completed,excluded,total):(i64,i64,i64)=sqlx::query_as("SELECT COALESCE(SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END),0),COALESCE(SUM(CASE WHEN status='excluded' THEN 1 ELSE 0 END),0),COUNT(*) FROM agency_batch_task_items WHERE task_id=?").bind(id).fetch_one(&mut *tx).await.map_err(|e|e.to_string())?;
    let status = if completed == 0 {
        "blocked"
    } else if completed + excluded < total {
        "completed_with_errors"
    } else {
        "completed"
    };
    let summary = if excluded > 0 {
        format!("批量结账完成：已结账{completed}户，审批排除{excluded}户，未执行或阻断{}户；按第{}版预检范围处理。",total-completed-excluded,saved.version)
    } else {
        format!(
            "批量结账完成：已结账{completed}户，未执行或阻断{}户；按第{}版预检范围处理。",
            total - completed,
            saved.version
        )
    };
    sqlx::query("UPDATE agency_batch_tasks SET status=?,progress_current=?,progress_total=?,result_summary=?,operator=?,updated_at=datetime('now') WHERE id=? AND status='processing'").bind(status).bind(total).bind(total).bind(&summary).bind(actor).bind(id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    audit(&mut tx,id,"执行批量任务",actor,&serde_json::json!({"version":saved.version,"completed":completed,"excluded":excluded,"total":total,"summary":summary})).await?;
    for (company, before) in bases {
        if before != Scope::all(&company).fingerprint(&mut tx).await? {
            return Err("汇总审计期间账簿变化，汇总已回滚；请核对各户已提交的实际结果".into());
        }
    }
    let result = task(&mut tx, id).await?;
    if result.status != status
        || result.progress_current != total
        || result.progress_total != Some(total)
        || result.period != original.period
        || result.task_type != original.task_type
        || result.requires_approval != 1
        || result.operator.as_deref() != Some(actor)
        || result.result_summary.as_deref() != Some(&summary)
    {
        return Err("汇总回读异常，请核对各户实际结果".into());
    }
    validate_results(&mut tx, &result, &saved).await?;
    if hash(&saved)? != hash(&snapshot(&mut tx, &result).await?.ok_or("预检记录缺失")?)? {
        return Err("汇总期间审批依据变化，请核对各户实际结果".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
pub(crate) async fn audit(
    c: &mut SqliteConnection,
    id: &str,
    action: &str,
    actor: &str,
    value: &impl Serialize,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,'批量操作',?,?,'high','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(action).bind(id).bind(serde_json::to_string(value).map_err(|e|e.to_string())?).bind(actor).execute(c).await.map_err(|e|e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn get_agency_closing_precheck(
    task_id: String,
    db: State<'_, Database>,
) -> Result<Context, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let task = task(&mut tx, &task_id).await?;
    let current = report(&mut tx, &task).await?;
    let snapshot = snapshot(&mut tx, &task).await?;
    let fresh = snapshot
        .as_ref()
        .is_some_and(|r| r.report.fingerprint == current.fingerprint);
    if let Some(saved) = &snapshot {
        validate_results(&mut tx, &task, saved).await?;
    }
    let logs=sqlx::query_as("SELECT id,action,operator,created_at,detail FROM operation_audit_logs WHERE module_name='批量操作' AND company_id IS NULL AND object_ref=? ORDER BY rowid DESC").bind(&task_id).fetch_all(&mut *tx).await.map_err(|e|e.to_string())?;
    let results=sqlx::query_as("SELECT i.*,c.name AS company_name FROM agency_batch_task_items i JOIN companies c ON c.id=i.company_id WHERE i.task_id=? ORDER BY i.company_id").bind(&task_id).fetch_all(&mut *tx).await.map_err(|e|e.to_string())?;
    let running = running(&run_key(&mut tx, &task_id).await?)?;
    tx.rollback().await.map_err(|e| e.to_string())?;
    Ok(Context {
        task,
        current,
        snapshot,
        fresh,
        running,
        logs,
        results,
    })
}
