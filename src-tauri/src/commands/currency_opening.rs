use super::{
    auth::authenticated_actor, currencies::Currency, currency_amounts::decimal_units,
    period_guard::opening_period,
};
use crate::db::{AccountCode, Database, DbPool};
use num_bigint::{BigInt, Sign};
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use std::collections::BTreeSet;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct OpeningHeader {
    pub id: String,
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub base_currency_id: String,
    pub base_currency_balance: f64,
    pub source: String,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub updated_by: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct OpeningLine {
    pub id: String,
    pub set_id: String,
    pub company_id: String,
    pub currency_id: String,
    pub original_balance: f64,
    pub base_balance: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpeningSet {
    #[serde(flatten)]
    pub header: OpeningHeader,
    pub allocations: Vec<OpeningLine>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpeningControl {
    pub account: AccountCode,
    pub initial_id: String,
    pub opening_debit: f64,
    pub opening_credit: f64,
    pub updated_at: String,
    pub financial_source: String,
}
#[derive(Debug, Serialize)]
pub struct OpeningContext {
    pub company_id: String,
    pub period_id: String,
    pub opening_period_id: String,
    pub opening_period_label: String,
    pub period_status: String,
    pub financial_finalized_at: Option<String>,
    pub base_currency: Currency,
    pub currencies: Vec<Currency>,
    pub controls: Vec<OpeningControl>,
    pub sets: Vec<OpeningSet>,
}
#[derive(Debug, Clone, Deserialize)]
pub struct AllocationInput {
    pub currency_id: String,
    pub original_balance: f64,
    pub base_balance: f64,
}
#[derive(Debug, Clone, Deserialize)]
pub struct SaveOpeningInput {
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub base_currency_id: String,
    pub base_currency_balance: f64,
    pub source: String,
    pub allocations: Vec<AllocationInput>,
    pub expected_set: Option<OpeningSet>,
    pub expected_control: OpeningControl,
    pub expected_base_currency: Currency,
    pub expected_currencies: Vec<Currency>,
    pub expected_finalized_at: Option<String>,
}
fn equal<T: Serialize>(a: &T, b: &T) -> Result<(), String> {
    if serde_json::to_value(a).map_err(|e| e.to_string())?
        != serde_json::to_value(b).map_err(|e| e.to_string())?
    {
        return Err("外币期初、财务期初或币种原定义已变化，请刷新核对".into());
    }
    Ok(())
}
pub(crate) fn cents(value: f64) -> Result<BigInt, String> {
    decimal_units(value, "本币期初", 2, "99999999999999")
}
pub(crate) fn original(value: f64) -> Result<BigInt, String> {
    decimal_units(value, "原币期初", 6, "999999999999999")
}
fn magnitude(value: &BigInt) -> BigInt {
    if value.sign() == Sign::Minus {
        -value
    } else {
        value.clone()
    }
}
fn money_text(value: &BigInt) -> String {
    let abs = magnitude(value);
    format!(
        "{}{}.{:02}",
        if value.sign() == Sign::Minus { "-" } else { "" },
        &abs / 100_i32,
        &abs % 100_i32
    )
}
async fn period(
    c: &mut SqliteConnection,
    company: &str,
    id: &str,
) -> Result<(String, Option<String>), String> {
    sqlx::query_as("SELECT status,initial_balances_finalized_at FROM accounting_periods WHERE company_id=? AND id=?")
        .bind(company).bind(id).fetch_optional(c).await.map_err(|e|e.to_string())?.ok_or("期初账期不存在或不属于当前账套".into())
}
async fn controls(
    c: &mut SqliteConnection,
    company: &str,
    id: &str,
    finalized: bool,
) -> Result<Vec<OpeningControl>, String> {
    let query = if finalized {
        "SELECT id,account_code,opening_debit,opening_credit,updated_at FROM account_balances WHERE period_id=? ORDER BY account_code"
    } else {
        "SELECT id,account_code,opening_debit,opening_credit,updated_at FROM initial_balances WHERE period_id=? ORDER BY account_code"
    };
    let records: Vec<(String, String, f64, f64, String)> = sqlx::query_as(query)
        .bind(id)
        .fetch_all(&mut *c)
        .await
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for (initial_id, code, debit, credit, updated_at) in records {
        if cents(debit)?.sign() == Sign::Minus
            || cents(credit)?.sign() == Sign::Minus
            || debit > 0.0 && credit > 0.0
        {
            return Err("财务期初控制金额无效".into());
        }
        let account: AccountCode =
            sqlx::query_as("SELECT * FROM account_codes WHERE company_id=? AND code=?")
                .bind(company)
                .bind(&code)
                .fetch_optional(&mut *c)
                .await
                .map_err(|e| e.to_string())?
                .ok_or("财务期初科目资料缺失")?;
        result.push(OpeningControl {
            account,
            initial_id,
            opening_debit: debit,
            opening_credit: credit,
            updated_at,
            financial_source: if finalized { "posted" } else { "draft" }.into(),
        });
    }
    Ok(result)
}
async fn read_set(
    c: &mut SqliteConnection,
    company: &str,
    id: &str,
    account: &str,
) -> Result<Option<OpeningSet>, String> {
    let header: Option<OpeningHeader> = sqlx::query_as(
        "SELECT * FROM currency_opening_sets WHERE company_id=? AND period_id=? AND account_code=?",
    )
    .bind(company)
    .bind(id)
    .bind(account)
    .fetch_optional(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    if let Some(header) = header {
        let allocations: Vec<OpeningLine> = sqlx::query_as(
            "SELECT * FROM currency_opening_lines WHERE set_id=? ORDER BY currency_id",
        )
        .bind(&header.id)
        .fetch_all(&mut *c)
        .await
        .map_err(|e| e.to_string())?;
        cents(header.base_currency_balance)?;
        if header.version < 1
            || header.version > 9007199254740991
            || header.source.trim().is_empty()
            || header.source.chars().count() > 200
        {
            return Err("外币期初原定义无效".into());
        }
        for line in &allocations {
            if line.company_id != company {
                return Err("外币期初币种行不属于当前账套".into());
            }
            original(line.original_balance)?;
            cents(line.base_balance)?;
        }
        Ok(Some(OpeningSet {
            header,
            allocations,
        }))
    } else {
        Ok(None)
    }
}
pub(crate) async fn read_context_on(
    c: &mut SqliteConnection,
    company: &str,
    id: &str,
) -> Result<OpeningContext, String> {
    let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM companies WHERE id=?")
        .bind(company)
        .fetch_one(&mut *c)
        .await
        .map_err(|e| e.to_string())?;
    if exists != 1 {
        return Err("账套不存在".into());
    }
    let (status, finalized) = period(c, company, id).await?;
    let opening = opening_period(company, c).await?;
    let currencies: Vec<Currency> =
        sqlx::query_as("SELECT * FROM currencies WHERE company_id=? ORDER BY is_base DESC,code")
            .bind(company)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let bases: Vec<_> = currencies
        .iter()
        .filter(|row| row.is_base == 1)
        .cloned()
        .collect();
    if bases.len() != 1 || bases[0].exchange_rate != 1.0 {
        return Err("本位币定义缺失或重复".into());
    }
    let codes:Vec<String>=sqlx::query_scalar("SELECT account_code FROM currency_opening_sets WHERE company_id=? AND period_id=? ORDER BY account_code").bind(company).bind(id).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let mut sets = Vec::new();
    for code in codes {
        let set = read_set(c, company, id, &code)
            .await?
            .ok_or("外币期初读取后丢失")?;
        if set.header.base_currency_id != bases[0].id
            || set.allocations.iter().any(|line| {
                !currencies
                    .iter()
                    .any(|currency| currency.id == line.currency_id && currency.is_base == 0)
            })
        {
            return Err("外币期初币种引用或本位币身份已变化".into());
        }
        sets.push(set);
    }
    let controls = controls(c, company, id, finalized.is_some()).await?;
    Ok(OpeningContext {
        company_id: company.into(),
        period_id: id.into(),
        opening_period_id: opening.id,
        opening_period_label: opening.start_date.get(..7).unwrap_or("").into(),
        period_status: status,
        financial_finalized_at: finalized,
        base_currency: bases[0].clone(),
        currencies,
        controls,
        sets,
    })
}
pub(crate) fn difference(set: &OpeningSet, control: &OpeningControl) -> Result<BigInt, String> {
    let mut total = cents(set.header.base_currency_balance)?;
    for line in &set.allocations {
        total += cents(line.base_balance)?
    }
    Ok(total - (cents(control.opening_debit)? - cents(control.opening_credit)?))
}
pub(crate) async fn ensure_reconciled(
    company: &str,
    id: &str,
    c: &mut SqliteConnection,
) -> Result<(), String> {
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM currency_opening_sets WHERE company_id=? AND period_id=?",
    )
    .bind(company)
    .bind(id)
    .fetch_one(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    if count == 0 {
        return Ok(());
    }
    let context = read_context_on(c, company, id).await?;
    for set in &context.sets {
        let control = context
            .controls
            .iter()
            .find(|row| row.account.code == set.header.account_code)
            .ok_or("外币期初对应财务期初缺失")?;
        if difference(set, control)?.sign() != Sign::NoSign {
            return Err(format!(
                "外币期初 {} 的本币分配与财务期初不一致",
                set.header.account_code
            ));
        }
        super::currency_dimensions::ensure_reconciled(c, company, id, &set.header.account_code)
            .await?;
    }
    Ok(())
}
pub(crate) async fn confirmation_snapshot(
    company: &str,
    id: &str,
    c: &mut SqliteConnection,
) -> Result<serde_json::Value, String> {
    let codes:Vec<String>=sqlx::query_scalar("SELECT account_code FROM currency_opening_sets WHERE company_id=? AND period_id=? ORDER BY account_code").bind(company).bind(id).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let mut sets = Vec::new();
    for code in codes {
        sets.push(
            read_set(c, company, id, &code)
                .await?
                .ok_or("外币期初读取后丢失")?,
        );
    }
    let accounts:Vec<AccountCode>=sqlx::query_as("SELECT ac.* FROM account_codes ac JOIN initial_balances ib ON ib.account_code=ac.code AND ib.period_id=?2 WHERE ac.company_id=?1 ORDER BY ac.code").bind(company).bind(id).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let company_context:Option<(Option<String>,Option<i32>,Option<i32>,i32,i32)>=sqlx::query_as("SELECT accounting_system,enable_year,enable_month,is_active,is_deleted FROM companies WHERE id=?").bind(company).fetch_optional(&mut *c).await.map_err(|e|e.to_string())?;
    if company_context
        .as_ref()
        .is_none_or(|row| row.3 != 1 || row.4 != 0)
    {
        return Err("账套已停用或删除，不能确认期初".into());
    }
    let calendar:(i32,i32,String,String,String)=sqlx::query_as("SELECT period_year,period_month,start_date,end_date,status FROM accounting_periods WHERE id=? AND company_id=?").bind(id).bind(company).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
    let mut dimensions = Vec::new();
    for set in &sets {
        dimensions.push(
            super::currency_dimensions::snapshot(c, company, id, &set.header.account_code).await?,
        );
    }
    let currencies: Vec<Currency> = if sets.is_empty() {
        Vec::new()
    } else {
        sqlx::query_as("SELECT * FROM currencies WHERE company_id=? ORDER BY id")
            .bind(company)
            .fetch_all(c)
            .await
            .map_err(|e| e.to_string())?
    };
    Ok(
        serde_json::json!({"sets":sets,"currencies":currencies,"dimensions":dimensions,"accounts":accounts,"company":company_context,"calendar":calendar}),
    )
}
async fn scope(
    c: &mut SqliteConnection,
    input: &SaveOpeningInput,
) -> Result<OpeningContext, String> {
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(&input.company_id)
    .fetch_one(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    if active != 1 {
        return Err("账套已停用或删除，不能修改外币期初".into());
    }
    let context = read_context_on(c, &input.company_id, &input.period_id).await?;
    if context.opening_period_id != input.period_id {
        return Err("只能在账套启用期间登记外币期初".into());
    }
    if context.period_status != "open" {
        return Err("已结账期间不能修改外币期初".into());
    }
    equal(
        &context.financial_finalized_at,
        &input.expected_finalized_at,
    )?;
    let control = context
        .controls
        .iter()
        .find(|row| row.account.code == input.account_code)
        .ok_or("请先登记该科目的财务期初")?;
    equal(control, &input.expected_control)?;
    let children: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM account_codes WHERE company_id=? AND parent_code=?",
    )
    .bind(&input.company_id)
    .bind(&input.account_code)
    .fetch_one(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    if control.account.is_enabled != 1 || control.account.is_detail != 1 || children > 0 {
        return Err("外币期初只支持已启用结构末级科目".into());
    }
    equal(&context.base_currency, &input.expected_base_currency)?;
    if context.base_currency.id != input.base_currency_id {
        return Err("本位币原定义已变化".into());
    }
    for expected in &input.expected_currencies {
        let actual = context
            .currencies
            .iter()
            .find(|row| row.id == expected.id && row.is_base == 0)
            .ok_or("外币币种不存在或为本位币")?;
        equal(actual, expected)?;
    }
    Ok(context)
}
async fn audit(
    c: &mut SqliteConnection,
    input: &SaveOpeningInput,
    before: Option<&OpeningSet>,
    after: Option<&OpeningSet>,
    actor: &str,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'外币期初',?,?,'high','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&input.company_id).bind(if after.is_none(){"删除外币期初"}else if before.is_some(){"修改外币期初"}else{"登记外币期初"}).bind(&input.account_code).bind(serde_json::json!({"period_id":input.period_id,"control":input.expected_control,"currencies":input.expected_currencies,"base_currency":input.expected_base_currency,"before":before,"after":after}).to_string()).bind(actor).execute(c).await.map_err(|e|e.to_string())?;
    Ok(())
}
pub(crate) async fn save(
    pool: &DbPool,
    input: SaveOpeningInput,
    actor: &str,
) -> Result<OpeningSet, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let context = scope(&mut tx, &input).await?;
    let old = read_set(
        &mut tx,
        &input.company_id,
        &input.period_id,
        &input.account_code,
    )
    .await?;
    equal(&old, &input.expected_set)?;
    if context.financial_finalized_at.is_some() && old.is_some() {
        return Err("外币期初已随财务期初确认锁定".into());
    }
    if input.allocations.len() > 1000 {
        return Err("外币期初不能超过1000个币种行".into());
    }
    let source = if old
        .as_ref()
        .is_some_and(|old| old.header.source == input.source)
    {
        input.source.clone()
    } else {
        input.source.trim().into()
    };
    if source.is_empty() || source.chars().count() > 200 {
        return Err("请填写期初来源，最多200字".into());
    }
    let mut ids = BTreeSet::new();
    let mut abs_total = magnitude(&cents(input.base_currency_balance)?);
    for line in &input.allocations {
        if !ids.insert(line.currency_id.clone()) {
            return Err("外币期初币种不能重复".into());
        }
        original(line.original_balance)?;
        abs_total += magnitude(&cents(line.base_balance)?);
    }
    if abs_total > BigInt::from(99999999999999_i64) {
        return Err("本币分配合计超出范围".into());
    }
    let expected_ids: BTreeSet<String> = input
        .expected_currencies
        .iter()
        .map(|row| row.id.clone())
        .collect();
    if ids != expected_ids || expected_ids.len() != input.expected_currencies.len() {
        return Err("外币币种原定义不完整".into());
    }
    let now = chrono::Utc::now().to_rfc3339();
    let id = old
        .as_ref()
        .map(|old| old.header.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let version = old
        .as_ref()
        .map(|old| old.header.version)
        .unwrap_or(0)
        .checked_add(1)
        .filter(|v| *v <= 9007199254740991)
        .ok_or("外币期初版本超限")?;
    let header = OpeningHeader {
        id: id.clone(),
        company_id: input.company_id.clone(),
        period_id: input.period_id.clone(),
        account_code: input.account_code.clone(),
        base_currency_id: input.base_currency_id.clone(),
        base_currency_balance: input.base_currency_balance,
        source,
        version,
        created_at: old
            .as_ref()
            .map(|old| old.header.created_at.clone())
            .unwrap_or_else(|| now.clone()),
        updated_at: now,
        updated_by: actor.into(),
    };
    let mut allocations: Vec<_> = input
        .allocations
        .iter()
        .map(|line| OpeningLine {
            id: old
                .as_ref()
                .and_then(|old| {
                    old.allocations
                        .iter()
                        .find(|row| row.currency_id == line.currency_id)
                })
                .map(|row| row.id.clone())
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
            set_id: id.clone(),
            company_id: input.company_id.clone(),
            currency_id: line.currency_id.clone(),
            original_balance: line.original_balance,
            base_balance: line.base_balance,
        })
        .collect();
    allocations.sort_by(|a, b| a.currency_id.cmp(&b.currency_id));
    let saved = OpeningSet {
        header,
        allocations,
    };
    let delta = difference(&saved, &input.expected_control)?;
    if delta.sign() != Sign::NoSign {
        return Err(format!(
            "外币期初本币分配与财务期初不一致，差额 {}",
            money_text(&delta)
        ));
    }
    let h = &saved.header;
    sqlx::query("INSERT INTO currency_opening_sets(id,company_id,period_id,account_code,base_currency_id,base_currency_balance,source,version,created_at,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(company_id,period_id,account_code) DO UPDATE SET base_currency_balance=excluded.base_currency_balance,source=excluded.source,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by")
        .bind(&h.id).bind(&h.company_id).bind(&h.period_id).bind(&h.account_code).bind(&h.base_currency_id).bind(h.base_currency_balance).bind(&h.source).bind(h.version).bind(&h.created_at).bind(&h.updated_at).bind(&h.updated_by).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    sqlx::query("DELETE FROM currency_opening_lines WHERE set_id=?")
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    for line in &saved.allocations {
        sqlx::query("INSERT INTO currency_opening_lines(id,set_id,company_id,currency_id,original_balance,base_balance) VALUES(?,?,?,?,?,?)").bind(&line.id).bind(&id).bind(&line.company_id).bind(&line.currency_id).bind(line.original_balance).bind(line.base_balance).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    equal(
        &Some(saved.clone()),
        &read_set(&mut tx, &h.company_id, &h.period_id, &h.account_code).await?,
    )?;
    audit(&mut tx, &input, old.as_ref(), Some(&saved), actor).await?;
    scope(&mut tx, &input).await?;
    equal(
        &Some(saved.clone()),
        &read_set(&mut tx, &h.company_id, &h.period_id, &h.account_code).await?,
    )?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(saved)
}
pub(crate) async fn remove(
    pool: &DbPool,
    input: SaveOpeningInput,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let context = scope(&mut tx, &input).await?;
    if context.financial_finalized_at.is_some() {
        return Err("外币期初已确认锁定，不能删除".into());
    }
    let old = read_set(
        &mut tx,
        &input.company_id,
        &input.period_id,
        &input.account_code,
    )
    .await?
    .ok_or("外币期初原定义不存在")?;
    let used: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM currency_opening_dimensions WHERE parent_set_id=?",
    )
    .bind(&old.header.id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if used > 0 {
        return Err("请先删除辅助原币期初分配".into());
    }
    equal(&Some(old.clone()), &input.expected_set)?;
    audit(&mut tx, &input, Some(&old), None, actor).await?;
    scope(&mut tx, &input).await?;
    equal(
        &Some(old.clone()),
        &read_set(
            &mut tx,
            &input.company_id,
            &input.period_id,
            &input.account_code,
        )
        .await?,
    )?;
    sqlx::query("DELETE FROM currency_opening_sets WHERE id=? AND company_id=?")
        .bind(&old.header.id)
        .bind(&input.company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    scope(&mut tx, &input).await?;
    if read_set(
        &mut tx,
        &input.company_id,
        &input.period_id,
        &input.account_code,
    )
    .await?
    .is_some()
    {
        return Err("外币期初删除回读不一致，已回滚".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn get_currency_opening_context(
    company_id: String,
    period_id: String,
    db: State<'_, Database>,
) -> Result<OpeningContext, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let result = read_context_on(&mut tx, &company_id, &period_id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
#[tauri::command]
pub async fn save_currency_opening(
    input: SaveOpeningInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<OpeningSet, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save(db.pool(), input, &actor).await
}
#[tauri::command]
pub async fn delete_currency_opening(
    input: SaveOpeningInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    remove(db.pool(), input, &actor).await
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn database(name: &str) -> (Database, std::path::PathBuf) {
        let path =
            std::env::temp_dir().join(format!("currency-opening-{name}-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for sql in [
            "INSERT INTO companies(id,code,name,enable_year,enable_month) VALUES('a','FXOPEN','外币期初验收',2026,11),('b','FXOTHER','隔离账套',2026,11)",
            "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','a',2026,11,'2026-11-01','2026-11-30'),('later','a',2026,12,'2026-12-01','2026-12-31'),('other','b',2026,11,'2026-11-01','2026-11-30')",
            "INSERT INTO account_codes(company_id,code,name,account_type,normal_balance) VALUES('a','1002','银行存款','asset','debit'),('a','2001','借款','liability','credit')",
            "INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('cny','a','CNY','人民币',1,1),('usd','a','USD','美元',7.9,0),('foreign','b','USD','美元',7.9,0)",
            "INSERT INTO initial_balances(id,period_id,account_code,opening_debit,opening_credit) VALUES('bank','p','1002',100,0),('loan','p','2001',0,100)",
        ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
        (db, path)
    }
    async fn cleanup(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "remove currency opening fixture");
    }
    async fn context(db: &Database) -> OpeningContext {
        let mut c = db.pool().acquire().await.unwrap();
        read_context_on(&mut c, "a", "p").await.unwrap()
    }
    async fn input(db: &Database, old: Option<OpeningSet>) -> SaveOpeningInput {
        let c = context(db).await;
        SaveOpeningInput {
            company_id: "a".into(),
            period_id: "p".into(),
            account_code: "1002".into(),
            base_currency_id: "cny".into(),
            base_currency_balance: 28.75,
            source: "原账簿来源".into(),
            allocations: vec![AllocationInput {
                currency_id: "usd".into(),
                original_balance: 10.123456,
                base_balance: 71.25,
            }],
            expected_set: old,
            expected_control: c
                .controls
                .into_iter()
                .find(|r| r.account.code == "1002")
                .unwrap(),
            expected_base_currency: c.base_currency,
            expected_currencies: c.currencies.into_iter().filter(|r| r.id == "usd").collect(),
            expected_finalized_at: c.financial_finalized_at,
        }
    }
    #[tokio::test]
    async fn native_openings_preserve_independent_amounts_and_do_not_post_to_financial_books() {
        let (db, path) = database("independent").await;
        let saved = save(db.pool(), input(&db, None).await, "真实操作者")
            .await
            .unwrap();
        assert_eq!(saved.allocations[0].original_balance, 10.123456);
        assert_eq!(saved.allocations[0].base_balance, 71.25);
        assert_eq!(saved.header.base_currency_balance, 28.75);
        assert_eq!(saved.header.version, 1);
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM account_balances")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(n, 0);
        let rate: f64 = sqlx::query_scalar("SELECT exchange_rate FROM currencies WHERE id='usd'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(rate, 7.9);
        let actor: String = sqlx::query_scalar(
            "SELECT operator FROM operation_audit_logs WHERE module_name='外币期初'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(actor, "真实操作者");
        let usage = serde_json::to_value(
            super::super::currency_settings::get_settings(db.pool(), "a")
                .await
                .unwrap(),
        )
        .unwrap();
        let usd = usage["usage"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["currency_id"] == "usd")
            .unwrap();
        assert_eq!(
            usd["references"]["opening_allocations"],
            serde_json::json!(1)
        );
        let mut changed = input(&db, Some(saved.clone())).await;
        changed.source = "复核来源".into();
        let next = save(db.pool(), changed, "第二操作者").await.unwrap();
        assert_eq!(next.header.version, 2);
        assert_eq!(next.header.created_at, saved.header.created_at);
        assert_eq!(next.allocations[0].id, saved.allocations[0].id);
        assert!(save(db.pool(), input(&db, Some(saved)).await, "actor")
            .await
            .is_err());
        remove(db.pool(), input(&db, Some(next)).await, "actor")
            .await
            .unwrap();
        assert!(context(&db).await.sets.is_empty());
        cleanup(db, path).await;
    }
    #[tokio::test]
    async fn native_openings_reject_bad_currency_precision_differences_and_changed_financial_control(
    ) {
        let (db, path) = database("invalid").await;
        for bad in ["cny", "foreign", "missing"] {
            let mut value = input(&db, None).await;
            value.allocations[0].currency_id = bad.into();
            assert!(save(db.pool(), value, "actor").await.is_err());
        }
        for bad in [f64::NAN, f64::INFINITY, 71.251, 71.24] {
            let mut value = input(&db, None).await;
            value.allocations[0].base_balance = bad;
            assert!(save(db.pool(), value, "actor").await.is_err());
        }
        let mut value = input(&db, None).await;
        value.allocations[0].original_balance = 0.0000001;
        assert!(save(db.pool(), value, "actor").await.is_err());
        let mut value = input(&db, None).await;
        value.allocations.push(value.allocations[0].clone());
        assert!(save(db.pool(), value, "actor").await.is_err());
        let value = input(&db, None).await;
        sqlx::query("UPDATE initial_balances SET opening_debit=101 WHERE id='bank'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(save(db.pool(), value, "actor").await.is_err());
        assert!(context(&db).await.sets.is_empty());
        cleanup(db, path).await;
    }
    #[tokio::test]
    async fn native_openings_allow_zero_or_credit_components_without_deriving_originals() {
        let (db, path) = database("zero-credit").await;
        let mut value = input(&db, None).await;
        value.base_currency_balance = 100.0;
        value.allocations.clear();
        value.expected_currencies.clear();
        let saved = save(db.pool(), value, "actor").await.unwrap();
        assert!(saved.allocations.is_empty());
        remove(db.pool(), input(&db, Some(saved)).await, "actor")
            .await
            .unwrap();
        let c = context(&db).await;
        let mut value = input(&db, None).await;
        value.account_code = "2001".into();
        value.expected_control = c
            .controls
            .into_iter()
            .find(|r| r.account.code == "2001")
            .unwrap();
        value.base_currency_balance = -28.75;
        value.allocations[0].original_balance = -10.0;
        value.allocations[0].base_balance = -71.25;
        let saved = save(db.pool(), value, "actor").await.unwrap();
        assert_eq!(saved.allocations[0].original_balance, -10.0);
        cleanup(db, path).await;
    }
    #[tokio::test]
    async fn native_opening_audit_errors_and_late_scope_or_receipt_changes_roll_back_every_row() {
        for body in [
            "SELECT RAISE(ABORT,'forced opening audit failure');",
            "UPDATE currency_opening_lines SET original_balance=999;",
            "UPDATE initial_balances SET opening_debit=101 WHERE id='bank';",
            "UPDATE currencies SET name='迟到变化' WHERE id='usd';",
            "UPDATE accounting_periods SET status='closed' WHERE id='p';",
        ] {
            let (db, path) = database("rollback").await;
            let sql=format!("CREATE TRIGGER opening_audit_side_effect AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='外币期初' BEGIN {body} END");
            sqlx::query(&sql).execute(db.pool()).await.unwrap();
            assert!(
                save(db.pool(), input(&db, None).await, "actor")
                    .await
                    .is_err(),
                "accepted audit side effect {body}"
            );
            assert!(context(&db).await.sets.is_empty());
            let count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='外币期初'",
            )
            .fetch_one(db.pool())
            .await
            .unwrap();
            assert_eq!(count, 0);
            cleanup(db, path).await;
        }
    }
    #[tokio::test]
    async fn native_confirmed_opening_accepts_one_supplement_but_locks_existing_records() {
        let (db, path) = database("legacy-supplement").await;
        sqlx::query("INSERT INTO account_balances(id,period_id,account_code,opening_debit,opening_credit,closing_debit,closing_credit) VALUES('posted-bank','p','1002',100,0,100,0)").execute(db.pool()).await.unwrap();
        sqlx::query(
            "UPDATE accounting_periods SET initial_balances_finalized_at='confirmed' WHERE id='p'",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let saved = save(db.pool(), input(&db, None).await, "actor")
            .await
            .unwrap();
        assert!(
            save(db.pool(), input(&db, Some(saved.clone())).await, "actor")
                .await
                .unwrap_err()
                .contains("锁定")
        );
        assert!(remove(db.pool(), input(&db, Some(saved)).await, "actor")
            .await
            .unwrap_err()
            .contains("锁定"));
        let balance: f64 =
            sqlx::query_scalar("SELECT opening_debit FROM account_balances WHERE id='posted-bank'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(balance, 100.0);
        cleanup(db, path).await;
    }
    #[tokio::test]
    async fn native_opening_concurrent_requests_commit_only_one_original_definition() {
        let (db, path) = database("concurrency").await;
        let value = input(&db, None).await;
        let (a, b) = tokio::join!(
            save(db.pool(), value.clone(), "actor-a"),
            save(db.pool(), value, "actor-b")
        );
        assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='外币期初'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(count, 1);
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn native_opening_scope_rejects_closed_foreign_disabled_and_nonleaf_contexts() {
        let (db, path) = database("scopes").await;
        for period in ["later", "other", "missing"] {
            let mut value = input(&db, None).await;
            value.period_id = period.into();
            assert!(save(db.pool(), value, "actor").await.is_err());
        }
        let value = input(&db, None).await;
        sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='p'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(save(db.pool(), value, "actor").await.is_err());
        sqlx::query("UPDATE accounting_periods SET status='open' WHERE id='p'")
            .execute(db.pool())
            .await
            .unwrap();
        let value = input(&db, None).await;
        sqlx::query("UPDATE companies SET is_active=0 WHERE id='a'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(save(db.pool(), value, "actor").await.is_err());
        sqlx::query("UPDATE companies SET is_active=1 WHERE id='a'")
            .execute(db.pool())
            .await
            .unwrap();
        let value = input(&db, None).await;
        sqlx::query("INSERT INTO account_codes(company_id,code,name,account_type,parent_code) VALUES('a','100201','真实下级','asset','1002')").execute(db.pool()).await.unwrap();
        assert!(save(db.pool(), value, "actor").await.is_err());
        assert!(context(&db).await.sets.is_empty());
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn actual_opening_commands_reject_invalid_sessions_and_record_the_authenticated_actor() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        use tauri::Manager;
        let (db, path) = database("authenticated-command").await;
        let app = tauri::test::mock_app();
        app.manage(db);
        let state = app.state::<Database>();
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "opening-reviewer".into(),
                real_name: "期初复核员".into(),
                password: password.clone(),
            },
            state.clone(),
        )
        .await
        .unwrap();
        let token = login(
            LoginRequest {
                username: "opening-reviewer".into(),
                password,
            },
            state.clone(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        assert!(save_currency_opening(
            input(&state, None).await,
            "invalid-session".into(),
            state.clone()
        )
        .await
        .is_err());
        let saved = save_currency_opening(input(&state, None).await, token, state.clone())
            .await
            .unwrap();
        assert_eq!(saved.header.updated_by, "期初复核员 (opening-reviewer)");
        let actor: String = sqlx::query_scalar(
            "SELECT operator FROM operation_audit_logs WHERE module_name='外币期初'",
        )
        .fetch_one(state.pool())
        .await
        .unwrap();
        assert_eq!(actor, "期初复核员 (opening-reviewer)");
        let path_copy = path.clone();
        state.pool().close().await;
        drop(state);
        drop(app);
        crate::test_support::remove_test_data_dir(
            &path_copy,
            "remove authenticated opening fixture",
        );
    }
}
