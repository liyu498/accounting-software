use super::{auth::authenticated_actor, currency_opening, period_guard::opening_period};
use crate::db::{AccountCode, AccountingPeriod, Database, DbPool};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Policy {
    pub id: String,
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub classification: String,
    pub treatment: String,
    pub opening_mode: String,
    pub balance_start_period_id: String,
    pub source: String,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub updated_by: String,
}
#[derive(Debug, Clone, Serialize)]
pub struct PolicyContext {
    pub company_id: String,
    pub period: AccountingPeriod,
    pub periods: Vec<AccountingPeriod>,
    pub accounts: Vec<AccountCode>,
    pub policies: Vec<Policy>,
    pub opening_period_id: String,
}
#[derive(Debug, Clone, Deserialize)]
pub struct PolicyInput {
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub classification: String,
    pub treatment: String,
    pub opening_mode: String,
    pub balance_start_period_id: String,
    pub source: String,
    pub expected_policy: Option<Policy>,
    pub expected_effective: Option<Policy>,
    pub expected_period: AccountingPeriod,
    pub expected_start_period: AccountingPeriod,
    pub expected_account: AccountCode,
}
fn equal<T: Serialize>(a: &T, b: &T) -> Result<(), String> {
    if serde_json::to_value(a).map_err(|e| e.to_string())?
        != serde_json::to_value(b).map_err(|e| e.to_string())?
    {
        return Err("外币项目原定义或生效口径已变化，请刷新核对".into());
    }
    Ok(())
}
fn valid_policy(p: &Policy) -> Result<(), String> {
    if p.version < 1
        || p.version > 9007199254740991
        || p.source.trim().is_empty()
        || p.source.chars().count() > 200
        || !matches!(p.opening_mode.as_str(), "registered" | "zero_inception")
    {
        return Err("外币项目原定义无效".into());
    }
    if !matches!(
        (p.classification.as_str(), p.treatment.as_str()),
        ("monetary", "profit_loss" | "manual")
            | ("historical_cost", "none")
            | ("manual_valuation", "manual")
    ) {
        return Err("外币项目分类或差额处理口径无效".into());
    }
    Ok(())
}
pub(crate) fn validate_period(p: &AccountingPeriod, company: &str) -> Result<(), String> {
    if !(1..=9999).contains(&p.period_year) || !(1..=12).contains(&p.period_month) {
        return Err("外币项目账期年月无效".into());
    }
    let start = NaiveDate::from_ymd_opt(p.period_year, p.period_month as u32, 1)
        .ok_or("外币项目账期年月无效")?;
    let end = if p.period_month == 12 {
        NaiveDate::from_ymd_opt(p.period_year + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(p.period_year, p.period_month as u32 + 1, 1)
    }
    .and_then(|d| d.pred_opt())
    .ok_or("外币项目账期日期无效")?;
    if p.company_id != company
        || p.start_date != start.to_string()
        || p.end_date != end.to_string()
        || !matches!(p.status.as_str(), "open" | "closed")
    {
        return Err("外币项目账期范围或日期无效".into());
    }
    Ok(())
}
pub(crate) fn effective(context: &PolicyContext, account: &str) -> Option<Policy> {
    context
        .policies
        .iter()
        .filter(|p| p.account_code == account)
        .filter_map(|p| {
            context
                .periods
                .iter()
                .find(|t| t.id == p.period_id && t.start_date <= context.period.start_date)
                .map(|t| (t.start_date.clone(), p))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, p)| p.clone())
}
pub(crate) async fn policy_context(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
) -> Result<PolicyContext, String> {
    let periods: Vec<AccountingPeriod> = sqlx::query_as(
        "SELECT * FROM accounting_periods WHERE company_id=? ORDER BY start_date,id",
    )
    .bind(company)
    .fetch_all(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    for p in &periods {
        validate_period(p, company)?;
    }
    let period = periods
        .iter()
        .find(|p| p.id == period)
        .cloned()
        .ok_or("账期不存在或不属于当前账套")?;
    let accounts: Vec<AccountCode> =
        sqlx::query_as("SELECT * FROM account_codes WHERE company_id=? ORDER BY code")
            .bind(company)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let policies:Vec<Policy>=sqlx::query_as("SELECT * FROM currency_account_policies WHERE company_id=? ORDER BY period_id,account_code").bind(company).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    for p in &policies {
        valid_policy(p)?;
        if !accounts.iter().any(|a| a.code == p.account_code)
            || !periods.iter().any(|t| t.id == p.period_id)
            || !periods.iter().any(|t| t.id == p.balance_start_period_id)
        {
            return Err("外币项目来源引用不属于当前账套".into());
        }
    }
    let opening = opening_period(company, c).await?;
    Ok(PolicyContext {
        company_id: company.into(),
        period,
        periods,
        accounts,
        policies,
        opening_period_id: opening.id,
    })
}
pub(crate) async fn zero_inception(
    c: &mut SqliteConnection,
    company: &str,
    account: &str,
    start: &AccountingPeriod,
) -> Result<(), String> {
    let n:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM vouchers v JOIN voucher_entries e ON e.voucher_id=v.id JOIN accounting_periods p ON p.id=v.period_id WHERE v.company_id=?1 AND e.account_code=?2 AND v.is_deleted=0 AND p.start_date<?3)+(SELECT COUNT(*) FROM currency_opening_sets WHERE company_id=?1 AND account_code=?2)").bind(company).bind(account).bind(&start.start_date).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
    if n != 0 {
        return Err("起算前已有凭证或外币期初，不能声明新科目零余额启用".into());
    }
    let amounts:Vec<(f64,f64)>=sqlx::query_as("SELECT b.opening_debit,b.opening_credit FROM initial_balances b JOIN accounting_periods p ON p.id=b.period_id WHERE p.company_id=? AND b.account_code=?").bind(company).bind(account).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    for (d, cr) in amounts {
        if currency_opening::cents(d)? != 0.into() || currency_opening::cents(cr)? != 0.into() {
            return Err("财务期初非零，不能声明零余额启用".into());
        }
    }
    let amounts:Vec<(f64,f64,f64,f64)>=sqlx::query_as("SELECT b.opening_debit,b.opening_credit,b.closing_debit,b.closing_credit FROM account_balances b JOIN accounting_periods p ON p.id=b.period_id WHERE p.company_id=? AND b.account_code=? AND p.start_date<?").bind(company).bind(account).bind(&start.start_date).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    for (a, b, d, e) in amounts {
        for v in [a, b, d, e] {
            if currency_opening::cents(v)? != 0.into() {
                return Err("起算前已有正式余额，不能声明零余额启用".into());
            }
        }
    }
    Ok(())
}
async fn guard(
    c: &mut SqliteConnection,
    input: &PolicyInput,
    removing: bool,
) -> Result<PolicyContext, String> {
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(&input.company_id)
    .fetch_one(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    if active != 1 {
        return Err("账套已停用或删除".into());
    }
    let context = policy_context(c, &input.company_id, &input.period_id).await?;
    equal(&context.period, &input.expected_period)?;
    if context.period.status != "open"
        || context
            .periods
            .iter()
            .any(|p| p.status == "closed" && p.start_date > context.period.start_date)
    {
        return Err("已结账或后续账期已锁定，不能改写外币项目口径".into());
    }
    let account = context
        .accounts
        .iter()
        .find(|a| a.code == input.account_code)
        .ok_or("外币项目科目不存在")?;
    equal(account, &input.expected_account)?;
    if !removing
        && (account.is_enabled != 1
            || account.is_detail != 1
            || context
                .accounts
                .iter()
                .any(|a| a.parent_code.as_ref() == Some(&account.code)))
    {
        return Err("请选择已启用结构末级科目".into());
    }
    if !removing
        && (!matches!(
            account.account_type.as_str(),
            "asset" | "liability" | "equity"
        ) || input.classification == "monetary"
            && !matches!(account.account_type.as_str(), "asset" | "liability"))
    {
        return Err("货币性项目只支持资产或负债科目，其他余额项目须明确非货币性口径".into());
    }
    if context.policies.iter().any(|p| {
        p.account_code == input.account_code
            && context
                .periods
                .iter()
                .any(|t| t.id == p.period_id && t.start_date > context.period.start_date)
    }) {
        return Err("已有后续期间配置，不能追溯改写生效口径".into());
    }
    let start = context
        .periods
        .iter()
        .find(|p| {
            p.id == input.balance_start_period_id && p.start_date <= context.period.start_date
        })
        .ok_or("余额起算期间无效")?;
    equal(start, &input.expected_start_period)?;
    if !removing && input.opening_mode == "registered" && start.id != context.opening_period_id {
        return Err("已登记期初必须从账套启用期间累计".into());
    }
    if !removing && input.opening_mode == "zero_inception" {
        zero_inception(c, &input.company_id, &input.account_code, start).await?;
    }
    Ok(context)
}
async fn read_policy(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
    account: &str,
) -> Result<Option<Policy>, String> {
    sqlx::query_as("SELECT * FROM currency_account_policies WHERE company_id=? AND period_id=? AND account_code=?").bind(company).bind(period).bind(account).fetch_optional(c).await.map_err(|e|e.to_string())
}
async fn audit(
    c: &mut SqliteConnection,
    input: &PolicyInput,
    before: Option<&Policy>,
    after: Option<&Policy>,
    actor: &str,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'外币项目口径',?,?,'high','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&input.company_id).bind(if after.is_none(){"删除本期口径"}else if before.is_some(){"修改本期口径"}else{"登记本期口径"}).bind(&input.account_code).bind(serde_json::json!({"period":input.expected_period,"account":input.expected_account,"effective_before":input.expected_effective,"before":before,"after":after}).to_string()).bind(actor).execute(c).await.map_err(|e|e.to_string())?;
    Ok(())
}
pub(crate) async fn save_policy(
    pool: &DbPool,
    input: PolicyInput,
    actor: &str,
) -> Result<Policy, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let context = guard(&mut tx, &input, false).await?;
    let old = read_policy(
        &mut tx,
        &input.company_id,
        &input.period_id,
        &input.account_code,
    )
    .await?;
    equal(&old, &input.expected_policy)?;
    equal(
        &effective(&context, &input.account_code),
        &input.expected_effective,
    )?;
    let version = old
        .as_ref()
        .map(|p| p.version)
        .unwrap_or(0)
        .checked_add(1)
        .filter(|v| *v <= 9007199254740991)
        .ok_or("外币项目版本超限")?;
    let now = chrono::Utc::now().to_rfc3339();
    let source = if old.as_ref().is_some_and(|p| p.source == input.source) {
        input.source.clone()
    } else {
        input.source.trim().into()
    };
    let saved = Policy {
        id: old
            .as_ref()
            .map(|p| p.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        company_id: input.company_id.clone(),
        period_id: input.period_id.clone(),
        account_code: input.account_code.clone(),
        classification: input.classification.clone(),
        treatment: input.treatment.clone(),
        opening_mode: input.opening_mode.clone(),
        balance_start_period_id: input.balance_start_period_id.clone(),
        source,
        version,
        created_at: old
            .as_ref()
            .map(|p| p.created_at.clone())
            .unwrap_or_else(|| now.clone()),
        updated_at: now,
        updated_by: actor.into(),
    };
    valid_policy(&saved)?;
    sqlx::query("INSERT INTO currency_account_policies(id,company_id,period_id,account_code,classification,treatment,opening_mode,balance_start_period_id,source,version,created_at,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(company_id,period_id,account_code) DO UPDATE SET classification=excluded.classification,treatment=excluded.treatment,opening_mode=excluded.opening_mode,balance_start_period_id=excluded.balance_start_period_id,source=excluded.source,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by").bind(&saved.id).bind(&saved.company_id).bind(&saved.period_id).bind(&saved.account_code).bind(&saved.classification).bind(&saved.treatment).bind(&saved.opening_mode).bind(&saved.balance_start_period_id).bind(&saved.source).bind(saved.version).bind(&saved.created_at).bind(&saved.updated_at).bind(&saved.updated_by).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    equal(
        &Some(saved.clone()),
        &read_policy(
            &mut tx,
            &input.company_id,
            &input.period_id,
            &input.account_code,
        )
        .await?,
    )?;
    audit(&mut tx, &input, old.as_ref(), Some(&saved), actor).await?;
    let checked = guard(&mut tx, &input, false).await?;
    let others = |context: &PolicyContext| {
        context
            .policies
            .iter()
            .filter(|p| p.id != saved.id && p.account_code == input.account_code)
            .cloned()
            .collect::<Vec<_>>()
    };
    equal(&others(&context), &others(&checked))?;
    equal(
        &Some(saved.clone()),
        &read_policy(
            &mut tx,
            &input.company_id,
            &input.period_id,
            &input.account_code,
        )
        .await?,
    )?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(saved)
}
pub(crate) async fn delete_policy(
    pool: &DbPool,
    input: PolicyInput,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let context = guard(&mut tx, &input, true).await?;
    let old = read_policy(
        &mut tx,
        &input.company_id,
        &input.period_id,
        &input.account_code,
    )
    .await?
    .ok_or("本期外币项目原定义不存在")?;
    equal(&Some(old.clone()), &input.expected_policy)?;
    equal(
        &effective(&context, &input.account_code),
        &input.expected_effective,
    )?;
    audit(&mut tx, &input, Some(&old), None, actor).await?;
    let checked = guard(&mut tx, &input, true).await?;
    equal(&context.policies, &checked.policies)?;
    sqlx::query("DELETE FROM currency_account_policies WHERE id=? AND company_id=?")
        .bind(&old.id)
        .bind(&input.company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let checked = guard(&mut tx, &input, true).await?;
    let remaining = context
        .policies
        .into_iter()
        .filter(|p| p.id != old.id)
        .collect::<Vec<_>>();
    equal(&remaining, &checked.policies)?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn get_currency_account_policies(
    company_id: String,
    period_id: String,
    db: State<'_, Database>,
) -> Result<PolicyContext, String> {
    let mut c = db.pool().acquire().await.map_err(|e| e.to_string())?;
    policy_context(&mut c, &company_id, &period_id).await
}
#[tauri::command]
pub async fn save_currency_account_policy(
    input: PolicyInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Policy, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_policy(db.pool(), input, &actor).await
}
#[tauri::command]
pub async fn delete_currency_account_policy(
    input: PolicyInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    delete_policy(db.pool(), input, &actor).await
}
#[tauri::command]
pub async fn get_currency_valuation_sources(
    company_id: String,
    period_id: String,
    db: State<'_, Database>,
) -> Result<super::currency_valuation_sources::ValuationContext, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let result =
        super::currency_valuation_sources::read_sources(&mut tx, &company_id, &period_id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
