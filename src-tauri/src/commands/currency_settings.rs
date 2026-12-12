use super::currencies::{CreateCurrencyInput, Currency};
use crate::db::DbPool;
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;

#[derive(Debug, Serialize)]
pub struct CurrencyReferences {
    pub voucher_entries: i64,
    pub template_entries: i64,
    pub closing_rates: i64,
    pub opening_allocations: i64,
    pub external_rows: i64,
}
impl CurrencyReferences {
    fn used(&self) -> bool {
        self.voucher_entries
            + self.template_entries
            + self.closing_rates
            + self.opening_allocations
            + self.external_rows
            > 0
    }
}
#[derive(Debug, Serialize)]
pub struct CurrencyUsage {
    currency_id: String,
    references: Option<CurrencyReferences>,
    error: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct CurrencySettings {
    currencies: Vec<Currency>,
    usage: Vec<CurrencyUsage>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, sqlx::FromRow)]
pub struct ClosingRate {
    pub id: String,
    pub company_id: String,
    pub period_id: String,
    pub currency_id: String,
    pub exchange_rate: f64,
    pub rate_date: String,
    pub source: String,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub updated_by: String,
}
#[derive(Debug, Deserialize)]
pub struct SaveClosingRateInput {
    pub company_id: String,
    pub period_id: String,
    pub currency_id: String,
    pub exchange_rate: f64,
    pub rate_date: String,
    pub source: String,
    pub expected_rate: Option<ClosingRate>,
    pub expected_currency: Option<Currency>,
    pub expected_base_currency: Option<Currency>,
}
async fn active(c: &mut SqliteConnection, company: &str) -> Result<(), String> {
    let n: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(company)
    .fetch_one(c)
    .await
    .map_err(|e| e.to_string())?;
    if n != 1 {
        return Err("账套不存在或已停用".into());
    }
    Ok(())
}
async fn currency(c: &mut SqliteConnection, id: &str, company: &str) -> Result<Currency, String> {
    sqlx::query_as("SELECT * FROM currencies WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("币种不存在或不属于当前账套".into())
}
fn equal<T: Serialize>(a: &T, b: &T) -> Result<(), String> {
    if serde_json::to_value(a).map_err(|e| e.to_string())?
        != serde_json::to_value(b).map_err(|e| e.to_string())?
    {
        return Err("币种或汇率原定义已变化，请刷新核对".into());
    }
    Ok(())
}
async fn audit(
    c: &mut SqliteConnection,
    company: &str,
    id: &str,
    action: &str,
    actor: &str,
    before: serde_json::Value,
    after: serde_json::Value,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'币种汇率',?,?,'normal','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(company).bind(action).bind(id).bind(serde_json::json!({"before":before,"after":after}).to_string()).bind(actor).execute(c).await.map_err(|e|e.to_string())?;
    Ok(())
}
async fn references(
    c: &mut SqliteConnection,
    row: &Currency,
) -> Result<CurrencyReferences, String> {
    let voucher_entries: i64 =
        sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM voucher_entries WHERE currency_id=?1)+(SELECT COUNT(*) FROM currency_entry_attribution_parts WHERE currency_id=?1)")
            .bind(&row.id)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let closing_rates: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM currency_closing_rates WHERE currency_id=?")
            .bind(&row.id)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let external_rows:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM external_invoice_sync_items WHERE company_id=?1 AND UPPER(TRIM(currency))=UPPER(TRIM(?2)))+(SELECT COUNT(*) FROM external_bank_sync_items WHERE company_id=?1 AND UPPER(TRIM(currency))=UPPER(TRIM(?2)))").bind(&row.company_id).bind(&row.code).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
    let opening_allocations:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM currency_opening_lines WHERE currency_id=?1)+(SELECT COUNT(*) FROM currency_opening_sets WHERE base_currency_id=?1)").bind(&row.id).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
    let templates: Vec<(String, String)> =
        sqlx::query_as("SELECT company_id,entries_json FROM voucher_templates")
            .fetch_all(c)
            .await
            .map_err(|e| e.to_string())?;
    let mut template_entries = 0;
    for (owner, raw) in templates {
        let entries = serde_json::from_str::<Vec<serde_json::Value>>(&raw);
        match entries {
            Ok(entries) => {
                if owner == row.company_id
                    && entries.iter().any(|e| {
                        !e.is_object()
                            || e.get("currency_id").is_some_and(|id| {
                                !id.is_null() && id.as_str().is_none_or(|id| id.trim().is_empty())
                            })
                    })
                {
                    return Err("模板引用内容无效，暂不能核对币种身份".into());
                }
                template_entries += entries
                    .iter()
                    .filter(|e| {
                        e.get("currency_id").and_then(|id| id.as_str()) == Some(row.id.as_str())
                    })
                    .count() as i64;
            }
            Err(_) if owner == row.company_id => {
                return Err("模板引用资料损坏，暂不能核对币种身份".into())
            }
            Err(_) => {}
        }
    }
    Ok(CurrencyReferences {
        voucher_entries,
        template_entries,
        closing_rates,
        opening_allocations,
        external_rows,
    })
}
pub(super) async fn get_settings(pool: &DbPool, company: &str) -> Result<CurrencySettings, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM companies WHERE id=?")
        .bind(company)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if exists != 1 {
        return Err("账套不存在".into());
    }
    let currencies: Vec<Currency> =
        sqlx::query_as("SELECT * FROM currencies WHERE company_id=? ORDER BY is_base DESC,code")
            .bind(company)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    let mut usage = Vec::new();
    for row in &currencies {
        match references(&mut tx, row).await {
            Ok(references) => usage.push(CurrencyUsage {
                currency_id: row.id.clone(),
                references: Some(references),
                error: None,
            }),
            Err(error) => usage.push(CurrencyUsage {
                currency_id: row.id.clone(),
                references: None,
                error: Some(error),
            }),
        }
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(CurrencySettings { currencies, usage })
}
fn preserve(value: String, old: Option<&str>) -> String {
    if old == Some(value.as_str()) {
        value
    } else {
        value.trim().into()
    }
}
fn definition_input(
    input: CreateCurrencyInput,
    id: String,
    old: Option<&Currency>,
) -> Result<Currency, String> {
    let mut code = preserve(input.code, old.map(|r| r.code.as_str()));
    if old.is_none_or(|r| r.code != code) {
        code = code.to_ascii_uppercase()
    }
    let name = preserve(input.name, old.map(|r| r.name.as_str()));
    let is_base = input.is_base.unwrap_or(0);
    if !(3..=12).contains(&code.trim().len())
        || !code.trim().bytes().all(|v| v.is_ascii_alphabetic())
        || name.trim().is_empty()
        || name.chars().count() > 200
        || !matches!(is_base, 0 | 1)
    {
        return Err("币种编码、名称或类型无效".into());
    }
    super::currency_amounts::validate_exchange_rate(input.exchange_rate)?;
    if is_base == 1 && input.exchange_rate != 1.0 {
        return Err("本位币汇率必须为1".into());
    }
    Ok(Currency {
        id,
        company_id: input.company_id,
        code,
        name,
        exchange_rate: input.exchange_rate,
        is_base,
    })
}
async fn no_base_history(c: &mut SqliteConnection, company: &str) -> Result<(), String> {
    let history:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM vouchers WHERE company_id=?1)+(SELECT COUNT(*) FROM initial_balances b JOIN accounting_periods p ON p.id=b.period_id WHERE p.company_id=?1)").bind(company).fetch_one(c).await.map_err(|e|e.to_string())?;
    if history > 0 {
        return Err("存在历史凭证或期初，本位币初始化需单独核对".into());
    }
    Ok(())
}
async fn policy(
    c: &mut SqliteConnection,
    row: &Currency,
    old: Option<&Currency>,
) -> Result<(), String> {
    if let Some(old) = old {
        if old.is_base != row.is_base || old.is_base == 1 && old.code != row.code {
            return Err("本位币身份变更需要独立迁移，不能直接切换币种档案".into());
        }
        if old.code != row.code && references(c, old).await?.used() {
            return Err("币种已有凭证、模板、期末汇率或采集资料引用，不能直接改码".into());
        }
    } else {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currencies WHERE company_id=?")
            .bind(&row.company_id)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
        if row.is_base == 1 {
            if count != 0 || row.code != "CNY" {
                return Err("本位币不能直接切换；空账套仅可初始化CNY".into());
            }
            no_base_history(c, &row.company_id).await?;
        }
    }
    let bases: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM currencies WHERE company_id=? AND is_base=1")
            .bind(&row.company_id)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    if (row.is_base == 0 || old.is_some()) && bases != 1 {
        return Err("本位币资料缺失或重复，请先核对原定义".into());
    }
    let duplicate:i64=sqlx::query_scalar("SELECT COUNT(*) FROM currencies WHERE company_id=? AND UPPER(TRIM(code))=UPPER(TRIM(?)) AND id<>?").bind(&row.company_id).bind(&row.code).bind(&row.id).fetch_one(c).await.map_err(|e|e.to_string())?;
    if duplicate > 0 {
        return Err("币种编码已存在".into());
    }
    Ok(())
}
pub(super) async fn save_definition(
    pool: &DbPool,
    id: Option<&str>,
    input: CreateCurrencyInput,
    expected: Option<&Currency>,
    actor: &str,
) -> Result<Currency, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active(&mut tx, &input.company_id).await?;
    let base_before: Vec<Currency> =
        sqlx::query_as("SELECT * FROM currencies WHERE company_id=? AND is_base=1 ORDER BY id")
            .bind(&input.company_id)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    let old = if let Some(id) = id {
        let old = currency(&mut tx, id, &input.company_id).await?;
        equal(&old, expected.ok_or("缺少币种原定义，请先刷新核对")?)?;
        Some(old)
    } else {
        if expected.is_some() {
            return Err("新增币种不能附带原定义".into());
        }
        None
    };
    let row = definition_input(
        input,
        old.as_ref()
            .map(|r| r.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        old.as_ref(),
    )?;
    policy(&mut tx, &row, old.as_ref()).await?;
    if old.is_some() {
        sqlx::query("UPDATE currencies SET code=?,name=?,exchange_rate=?,is_base=? WHERE id=? AND company_id=?").bind(&row.code).bind(&row.name).bind(row.exchange_rate).bind(row.is_base).bind(&row.id).bind(&row.company_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    } else {
        sqlx::query("INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES(?,?,?,?,?,?)").bind(&row.id).bind(&row.company_id).bind(&row.code).bind(&row.name).bind(row.exchange_rate).bind(row.is_base).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    equal(&row, &currency(&mut tx, &row.id, &row.company_id).await?)?;
    audit(
        &mut tx,
        &row.company_id,
        &row.id,
        if old.is_some() {
            "修改币种"
        } else {
            "新增币种"
        },
        actor,
        serde_json::json!(old),
        serde_json::json!(row),
    )
    .await?;
    active(&mut tx, &row.company_id).await?;
    equal(&row, &currency(&mut tx, &row.id, &row.company_id).await?)?;
    if let Some(old) = &old {
        policy(&mut tx, &row, Some(old)).await?;
    } else {
        let duplicates:i64=sqlx::query_scalar("SELECT COUNT(*) FROM currencies WHERE company_id=? AND UPPER(TRIM(code))=UPPER(TRIM(?))").bind(&row.company_id).bind(&row.code).fetch_one(&mut *tx).await.map_err(|e|e.to_string())?;
        if duplicates != 1 {
            return Err("审计后币种出现重复，已回滚".into());
        }
    }
    let mut base_expected: Vec<Currency> = base_before
        .into_iter()
        .map(|base| if base.id == row.id { row.clone() } else { base })
        .collect();
    if old.is_none() && row.is_base == 1 {
        no_base_history(&mut tx, &row.company_id).await?;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currencies WHERE company_id=?")
            .bind(&row.company_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        if count != 1 {
            return Err("本位币初始化时目录发生变化，已回滚".into());
        }
        base_expected.push(row.clone());
    }
    base_expected.sort_by(|a, b| a.id.cmp(&b.id));
    let base_after: Vec<Currency> =
        sqlx::query_as("SELECT * FROM currencies WHERE company_id=? AND is_base=1 ORDER BY id")
            .bind(&row.company_id)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    equal(&base_expected, &base_after)?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}
pub(super) async fn remove_definition(
    pool: &DbPool,
    id: &str,
    company: &str,
    expected: &Currency,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active(&mut tx, company).await?;
    let base_before: Vec<Currency> =
        sqlx::query_as("SELECT * FROM currencies WHERE company_id=? AND is_base=1 ORDER BY id")
            .bind(company)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    let old = currency(&mut tx, id, company).await?;
    equal(&old, expected)?;
    if old.is_base == 1 {
        return Err("本位币不能删除".into());
    }
    if references(&mut tx, &old).await?.used() {
        return Err("币种已有凭证、模板、期末汇率或采集资料引用，不能删除".into());
    }
    audit(
        &mut tx,
        company,
        id,
        "删除币种",
        actor,
        serde_json::json!(old),
        serde_json::Value::Null,
    )
    .await?;
    active(&mut tx, company).await?;
    equal(&old, &currency(&mut tx, id, company).await?)?;
    if references(&mut tx, &old).await?.used() {
        return Err("审计后币种新增引用，删除已回滚".into());
    }
    sqlx::query("DELETE FROM currencies WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if references(&mut tx, &old).await?.used() {
        return Err("删除时币种新增引用，已回滚".into());
    }
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currencies WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if n != 0 {
        return Err("币种删除回读不一致，已回滚".into());
    }
    let base_after: Vec<Currency> =
        sqlx::query_as("SELECT * FROM currencies WHERE company_id=? AND is_base=1 ORDER BY id")
            .bind(company)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    equal(&base_before, &base_after)?;
    active(&mut tx, company).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
async fn period(
    c: &mut SqliteConnection,
    company: &str,
    id: &str,
) -> Result<(String, String), String> {
    sqlx::query_as("SELECT start_date,end_date FROM accounting_periods WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("汇率账期不存在或不属于当前账套".into())
}
async fn quote(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
    currency: &str,
) -> Result<Option<ClosingRate>, String> {
    sqlx::query_as(
        "SELECT * FROM currency_closing_rates WHERE company_id=? AND period_id=? AND currency_id=?",
    )
    .bind(company)
    .bind(period)
    .bind(currency)
    .fetch_optional(c)
    .await
    .map_err(|e| e.to_string())
}
pub(super) async fn read_quotes(
    pool: &DbPool,
    company: &str,
    id: &str,
) -> Result<Vec<ClosingRate>, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    period(&mut tx, company, id).await?;
    let rows: Vec<ClosingRate>=sqlx::query_as("SELECT * FROM currency_closing_rates WHERE company_id=? AND period_id=? ORDER BY currency_id").bind(company).bind(id).fetch_all(&mut *tx).await.map_err(|e|e.to_string())?;
    for row in &rows {
        super::currency_amounts::ensure_foreign_currency(Some(&row.currency_id), company, &mut tx)
            .await?;
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(rows)
}
async fn quote_scope(c: &mut SqliteConnection, input: &SaveClosingRateInput) -> Result<(), String> {
    active(c, &input.company_id).await?;
    super::period_guard::ensure_period_id_open_on_connection(
        c,
        &input.company_id,
        &input.period_id,
        "修改期末汇率",
    )
    .await?;
    super::currency_amounts::ensure_foreign_currency(
        Some(&input.currency_id),
        &input.company_id,
        c,
    )
    .await?;
    equal(
        &currency(c, &input.currency_id, &input.company_id).await?,
        input
            .expected_currency
            .as_ref()
            .ok_or("缺少币种原定义，请先刷新核对")?,
    )?;
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM currencies WHERE company_id=? AND is_base=1")
            .bind(&input.company_id)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    if count != 1 {
        return Err("本位币资料缺失或重复，请先核对".into());
    }
    let base = input
        .expected_base_currency
        .as_ref()
        .ok_or("缺少本位币原定义，请先刷新核对")?;
    let actual = currency(c, &base.id, &input.company_id).await?;
    if actual.is_base != 1 {
        return Err("本位币原定义已变化".into());
    }
    equal(&actual, base)?;
    Ok(())
}
pub(super) async fn save_quote(
    pool: &DbPool,
    input: SaveClosingRateInput,
    actor: &str,
) -> Result<ClosingRate, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    quote_scope(&mut tx, &input).await?;
    super::currency_amounts::validate_exchange_rate(input.exchange_rate)?;
    let (start, end) = period(&mut tx, &input.company_id, &input.period_id).await?;
    let date = chrono::NaiveDate::parse_from_str(&input.rate_date, "%Y-%m-%d")
        .map_err(|_| "汇率来源日期无效")?;
    if date.format("%Y-%m-%d").to_string() != input.rate_date
        || input.rate_date < start
        || input.rate_date > end
    {
        return Err("汇率来源日期必须是本账期内有效日期".into());
    }
    let old = quote(
        &mut tx,
        &input.company_id,
        &input.period_id,
        &input.currency_id,
    )
    .await?;
    match (&old, &input.expected_rate) {
        (Some(a), Some(b)) => equal(a, b)?,
        (None, None) => {}
        _ => return Err("期末汇率原定义已变化或缺失，请刷新核对".into()),
    }
    let source = preserve(
        input.source.clone(),
        old.as_ref().map(|r| r.source.as_str()),
    );
    if source.trim().is_empty() || source.chars().count() > 200 {
        return Err("请填写汇率来源，最多200字".into());
    }
    let now = chrono::Utc::now().to_rfc3339();
    let row = ClosingRate {
        id: old
            .as_ref()
            .map(|r| r.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        company_id: input.company_id.clone(),
        period_id: input.period_id.clone(),
        currency_id: input.currency_id.clone(),
        exchange_rate: input.exchange_rate,
        rate_date: input.rate_date.clone(),
        source,
        version: old
            .as_ref()
            .map(|r| r.version)
            .unwrap_or(0)
            .checked_add(1)
            .ok_or("汇率版本超出范围")?,
        created_at: old
            .as_ref()
            .map(|r| r.created_at.clone())
            .unwrap_or(now.clone()),
        updated_at: now,
        updated_by: actor.into(),
    };
    if old.is_some() {
        sqlx::query("UPDATE currency_closing_rates SET exchange_rate=?,rate_date=?,source=?,version=?,updated_at=?,updated_by=? WHERE id=? AND company_id=?").bind(row.exchange_rate).bind(&row.rate_date).bind(&row.source).bind(row.version).bind(&row.updated_at).bind(actor).bind(&row.id).bind(&row.company_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    } else {
        sqlx::query("INSERT INTO currency_closing_rates(id,company_id,period_id,currency_id,exchange_rate,rate_date,source,version,created_at,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(&row.id).bind(&row.company_id).bind(&row.period_id).bind(&row.currency_id).bind(row.exchange_rate).bind(&row.rate_date).bind(&row.source).bind(row.version).bind(&row.created_at).bind(&row.updated_at).bind(actor).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    equal(
        &row,
        &quote(&mut tx, &row.company_id, &row.period_id, &row.currency_id)
            .await?
            .ok_or("汇率保存后丢失")?,
    )?;
    audit(
        &mut tx,
        &row.company_id,
        &row.id,
        if old.is_some() {
            "修改期末汇率"
        } else {
            "登记期末汇率"
        },
        actor,
        serde_json::json!(old),
        serde_json::json!(row),
    )
    .await?;
    quote_scope(&mut tx, &input).await?;
    equal(
        &row,
        &quote(&mut tx, &row.company_id, &row.period_id, &row.currency_id)
            .await?
            .ok_or("汇率保存后丢失")?,
    )?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}
pub(super) async fn remove_quote(
    pool: &DbPool,
    company: &str,
    expected: &ClosingRate,
    expected_currency: Option<Currency>,
    expected_base_currency: Option<Currency>,
    actor: &str,
) -> Result<(), String> {
    if company != expected.company_id {
        return Err("期末汇率不属于当前账套".into());
    }
    let input = SaveClosingRateInput {
        company_id: company.into(),
        period_id: expected.period_id.clone(),
        currency_id: expected.currency_id.clone(),
        exchange_rate: expected.exchange_rate,
        rate_date: expected.rate_date.clone(),
        source: expected.source.clone(),
        expected_rate: Some(expected.clone()),
        expected_currency,
        expected_base_currency,
    };
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    quote_scope(&mut tx, &input).await?;
    equal(
        expected,
        &quote(&mut tx, company, &expected.period_id, &expected.currency_id)
            .await?
            .ok_or("汇率原定义不存在")?,
    )?;
    audit(
        &mut tx,
        company,
        &expected.id,
        "删除期末汇率",
        actor,
        serde_json::json!(expected),
        serde_json::Value::Null,
    )
    .await?;
    quote_scope(&mut tx, &input).await?;
    equal(
        expected,
        &quote(&mut tx, company, &expected.period_id, &expected.currency_id)
            .await?
            .ok_or("汇率原定义不存在")?,
    )?;
    sqlx::query("DELETE FROM currency_closing_rates WHERE id=? AND company_id=?")
        .bind(&expected.id)
        .bind(company)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if quote(&mut tx, company, &expected.period_id, &expected.currency_id)
        .await?
        .is_some()
    {
        return Err("汇率删除回读不一致，已回滚".into());
    }
    quote_scope(&mut tx, &input).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    async fn database(name: &str) -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "accounting-currency-settings-{name}-{}",
            uuid::Uuid::new_v4()
        ));
        let db = Database::new(path.clone()).await.unwrap();
        for sql in [
            "INSERT INTO companies(id,code,name) VALUES('a','FXA','外币核对甲账套'),('b','FXB','隔离乙账套')",
            "INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('cny-a','a','CNY','人民币',1,1),('usd-a','a','USD','美元',7.125,0),('cny-b','b','CNY','人民币',1,1),('usd-b','b','USD','美元',7.2,0)",
            "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES('p1','a',2026,11,'2026-11-01','2026-11-30','open'),('p2','a',2026,12,'2026-12-01','2026-12-31','open'),('closed','a',2026,10,'2026-10-01','2026-10-31','closed'),('foreign-period','b',2026,11,'2026-11-01','2026-11-30','open')",
        ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
        (db, path)
    }
    async fn cleanup(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "remove currency settings test data");
    }
    async fn row(db: &Database, id: &str) -> Currency {
        sqlx::query_as("SELECT * FROM currencies WHERE id=?")
            .bind(id)
            .fetch_one(db.pool())
            .await
            .unwrap()
    }
    async fn quote_input(db: &Database, original: Option<ClosingRate>) -> SaveClosingRateInput {
        SaveClosingRateInput {
            company_id: "a".into(),
            period_id: "p1".into(),
            currency_id: "usd-a".into(),
            exchange_rate: 7.3,
            rate_date: "2026-11-28".into(),
            source: "期末报价登记".into(),
            expected_rate: original,
            expected_currency: Some(row(db, "usd-a").await),
            expected_base_currency: Some(row(db, "cny-a").await),
        }
    }
    fn definition(row: &Currency) -> CreateCurrencyInput {
        CreateCurrencyInput {
            company_id: row.company_id.clone(),
            code: row.code.clone(),
            name: row.name.clone(),
            exchange_rate: row.exchange_rate,
            is_base: Some(row.is_base),
        }
    }

    #[tokio::test]
    async fn definitions_preserve_raw_metadata_require_originals_and_lock_actual_references() {
        let (db, path) = database("definition-references").await;
        sqlx::query("UPDATE currencies SET code=' usd ',name=' 美元 ' WHERE id='usd-a'")
            .execute(db.pool())
            .await
            .unwrap();
        let old = row(&db, "usd-a").await;
        assert!(
            save_definition(db.pool(), Some(&old.id), definition(&old), None, "actor")
                .await
                .is_err()
        );
        let mut changed = definition(&old);
        changed.exchange_rate = 7.25;
        let saved = save_definition(db.pool(), Some(&old.id), changed, Some(&old), "actor")
            .await
            .unwrap();
        assert_eq!(saved.code, " usd ");
        assert_eq!(saved.name, " 美元 ");
        assert!(save_definition(
            db.pool(),
            Some(&old.id),
            definition(&old),
            Some(&old),
            "actor"
        )
        .await
        .unwrap_err()
        .contains("原定义"));
        for sql in [
            "INSERT INTO voucher_template_types(id,company_id,name) VALUES('type-a','a','常用')",
            "INSERT INTO voucher_templates(id,company_id,type_id,name,entries_json) VALUES('t-a','a','type-a','原外币模板','[{\"currency_id\":\"usd-a\"}]')",
        ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
        let mut identity = definition(&saved);
        identity.code = "USX".into();
        assert!(
            save_definition(db.pool(), Some(&saved.id), identity, Some(&saved), "actor")
                .await
                .unwrap_err()
                .contains("引用")
        );
        assert!(
            remove_definition(db.pool(), &saved.id, "a", &saved, "actor")
                .await
                .unwrap_err()
                .contains("引用")
        );
        let mut name = definition(&saved);
        name.name = "美元新名称".into();
        let renamed = save_definition(db.pool(), Some(&saved.id), name, Some(&saved), "actor")
            .await
            .unwrap();
        assert_eq!(renamed.name, "美元新名称");
        let info = get_settings(db.pool(), "a").await.unwrap();
        assert_eq!(
            info.usage
                .iter()
                .find(|r| r.currency_id == old.id)
                .unwrap()
                .references
                .as_ref()
                .unwrap()
                .template_entries,
            1
        );
        assert!(save_definition(
            db.pool(),
            None,
            CreateCurrencyInput {
                company_id: "a".into(),
                code: "USD".into(),
                name: "重复美元".into(),
                exchange_rate: 7.25,
                is_base: Some(0)
            },
            None,
            "actor"
        )
        .await
        .unwrap_err()
        .contains("已存在"));
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn damaged_reference_sources_are_unknown_not_zero_and_metadata_edits_remain_non_destructive(
    ) {
        let (db, path) = database("reference-error").await;
        sqlx::query(
            "INSERT INTO voucher_template_types(id,company_id,name) VALUES('type-a','a','常用')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO voucher_templates(id,company_id,type_id,name,entries_json) VALUES('t-a','a','type-a','损坏模板','{broken')").execute(db.pool()).await.unwrap();
        let info = get_settings(db.pool(), "a").await.unwrap();
        assert!(info.usage.iter().all(|item| item.references.is_none()
            && item.error.as_ref().is_some_and(|e| e.contains("损坏"))));
        let old = row(&db, "usd-a").await;
        assert!(remove_definition(db.pool(), &old.id, "a", &old, "actor")
            .await
            .is_err());
        let mut change = definition(&old);
        change.exchange_rate = 7.4;
        save_definition(db.pool(), Some(&old.id), change, Some(&old), "actor")
            .await
            .unwrap();
        let raw: String =
            sqlx::query_scalar("SELECT entries_json FROM voucher_templates WHERE id='t-a'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(raw, "{broken");
        sqlx::query(
            "UPDATE voucher_templates SET entries_json='[{\"currency_id\":7}]' WHERE id='t-a'",
        )
        .execute(db.pool())
        .await
        .unwrap();
        assert!(get_settings(db.pool(), "a")
            .await
            .unwrap()
            .usage
            .iter()
            .all(|item| item.references.is_none()));
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn audit_failures_and_rewritten_receipts_roll_back_the_entire_definition() {
        let (db, path) = database("definition-rollback").await;
        sqlx::query("CREATE TRIGGER reject_currency_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.module_name='币种汇率' BEGIN SELECT RAISE(ABORT,'forced audit failure'); END").execute(db.pool()).await.unwrap();
        let result = save_definition(
            db.pool(),
            None,
            CreateCurrencyInput {
                company_id: "a".into(),
                code: "EUR".into(),
                name: "欧元".into(),
                exchange_rate: 8.0,
                is_base: Some(0),
            },
            None,
            "actor",
        )
        .await;
        assert!(result.unwrap_err().contains("forced audit failure"));
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currencies WHERE code='EUR'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(n, 0);
        sqlx::query("DROP TRIGGER reject_currency_audit")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER rewrite_currency AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='币种汇率' BEGIN UPDATE currencies SET name='被改写' WHERE id=NEW.object_ref; END").execute(db.pool()).await.unwrap();
        let old = row(&db, "usd-a").await;
        let mut changed = definition(&old);
        changed.name = "新名称".into();
        assert!(
            save_definition(db.pool(), Some(&old.id), changed, Some(&old), "actor")
                .await
                .is_err()
        );
        assert_eq!(row(&db, "usd-a").await, old);
        let logs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM operation_audit_logs")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(logs, 0);
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn audit_introduced_references_and_base_changes_reject_identity_mutation() {
        let (db, path) = database("late-reference").await;
        sqlx::query(
            "INSERT INTO voucher_template_types(id,company_id,name) VALUES('type-a','a','常用')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("CREATE TRIGGER add_currency_reference AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='币种汇率' BEGIN INSERT INTO voucher_templates(id,company_id,type_id,name,entries_json) VALUES('late','a','type-a','迟到引用','[{\"currency_id\":\"usd-a\"}]'); END").execute(db.pool()).await.unwrap();
        let old = row(&db, "usd-a").await;
        let mut changed = definition(&old);
        changed.code = "USX".into();
        assert!(
            save_definition(db.pool(), Some(&old.id), changed, Some(&old), "actor")
                .await
                .is_err()
        );
        assert!(remove_definition(db.pool(), &old.id, "a", &old, "actor")
            .await
            .is_err());
        assert_eq!(row(&db, "usd-a").await, old);
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM voucher_templates WHERE id='late'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(count, 0);
        sqlx::query("DROP TRIGGER add_currency_reference")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER change_base AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='币种汇率' BEGIN UPDATE currencies SET code='XXX' WHERE id='cny-a'; END").execute(db.pool()).await.unwrap();
        let mut name = definition(&old);
        name.name = "美元新名称".into();
        assert!(
            save_definition(db.pool(), Some(&old.id), name, Some(&old), "actor")
                .await
                .is_err()
        );
        assert_eq!(row(&db, "cny-a").await.code, "CNY");
        assert!(remove_definition(db.pool(), &old.id, "a", &old, "actor")
            .await
            .is_err());
        assert_eq!(row(&db, "cny-a").await.code, "CNY");
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn base_initialization_rechecks_financial_history_after_audit() {
        let (db, path) = database("base-bootstrap-context").await;
        sqlx::query("DELETE FROM currencies WHERE company_id='a'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER add_opening_during_base AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='币种汇率' BEGIN INSERT INTO initial_balances(id,period_id,account_code,opening_debit) VALUES('late','p1','1001',10); END").execute(db.pool()).await.unwrap();
        let result = save_definition(
            db.pool(),
            None,
            CreateCurrencyInput {
                company_id: "a".into(),
                code: "CNY".into(),
                name: "人民币".into(),
                exchange_rate: 1.0,
                is_base: Some(1),
            },
            None,
            "actor",
        )
        .await;
        assert!(result.is_err());
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM initial_balances")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(n, 0);
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn quote_reads_reject_base_and_cross_company_references_but_allow_closed_periods() {
        let (db, path) = database("quote-read-integrity").await;
        let saved = save_quote(db.pool(), quote_input(&db, None).await, "actor")
            .await
            .unwrap();
        sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        assert_eq!(read_quotes(db.pool(), "a", "p1").await.unwrap().len(), 1);
        for wrong in ["cny-a", "usd-b"] {
            sqlx::query("UPDATE currency_closing_rates SET currency_id=? WHERE id=?")
                .bind(wrong)
                .bind(&saved.id)
                .execute(db.pool())
                .await
                .unwrap();
            assert!(read_quotes(db.pool(), "a", "p1").await.is_err());
        }
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn quote_deletion_rolls_back_late_period_closure() {
        let (db, path) = database("quote-delete-context").await;
        let saved = save_quote(db.pool(), quote_input(&db, None).await, "actor")
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER close_on_quote_delete AFTER DELETE ON currency_closing_rates BEGIN UPDATE accounting_periods SET status='closed' WHERE id=OLD.period_id; END").execute(db.pool()).await.unwrap();
        assert!(remove_quote(
            db.pool(),
            "a",
            &saved,
            Some(row(&db, "usd-a").await),
            Some(row(&db, "cny-a").await),
            "actor"
        )
        .await
        .is_err());
        assert_eq!(read_quotes(db.pool(), "a", "p1").await.unwrap().len(), 1);
        let status: String =
            sqlx::query_scalar("SELECT status FROM accounting_periods WHERE id='p1'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(status, "open");
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn closing_quotes_are_scoped_versioned_and_do_not_rewrite_default_quotes() {
        let (db, path) = database("quote-scope").await;
        assert!(read_quotes(db.pool(), "a", "p1").await.unwrap().is_empty());
        let saved = save_quote(db.pool(), quote_input(&db, None).await, "quote-actor")
            .await
            .unwrap();
        assert_eq!(saved.version, 1);
        assert_eq!(saved.updated_by, "quote-actor");
        assert_eq!(row(&db, "usd-a").await.exchange_rate, 7.125);
        assert!(read_quotes(db.pool(), "a", "p2").await.unwrap().is_empty());
        assert!(read_quotes(db.pool(), "b", "p1").await.is_err());
        assert!(save_quote(db.pool(), quote_input(&db, None).await, "actor")
            .await
            .unwrap_err()
            .contains("原定义"));
        let mut input = quote_input(&db, Some(saved.clone())).await;
        input.exchange_rate = 7.4;
        let next = save_quote(db.pool(), input, "second-actor").await.unwrap();
        assert_eq!(next.version, 2);
        assert_eq!(next.created_at, saved.created_at);
        assert!(save_quote(
            db.pool(),
            quote_input(&db, Some(saved.clone())).await,
            "actor"
        )
        .await
        .is_err());
        let currency = row(&db, "usd-a").await;
        assert!(
            remove_definition(db.pool(), &currency.id, "a", &currency, "actor")
                .await
                .is_err()
        );
        assert!(remove_quote(
            db.pool(),
            "a",
            &saved,
            Some(currency.clone()),
            Some(row(&db, "cny-a").await),
            "actor"
        )
        .await
        .is_err());
        remove_quote(
            db.pool(),
            "a",
            &next,
            Some(currency),
            Some(row(&db, "cny-a").await),
            "actor",
        )
        .await
        .unwrap();
        assert!(read_quotes(db.pool(), "a", "p1").await.unwrap().is_empty());
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn closing_quotes_reject_bad_dates_closed_foreign_and_changed_currency_contexts() {
        let (db, path) = database("quote-input").await;
        for (field, value) in [
            ("period_id", "closed"),
            ("period_id", "foreign-period"),
            ("currency_id", "usd-b"),
            ("currency_id", "cny-a"),
            ("rate_date", "2026-11-31"),
            ("rate_date", "2026-12-01"),
            ("source", ""),
        ] {
            let mut input = quote_input(&db, None).await;
            match field {
                "period_id" => input.period_id = value.into(),
                "currency_id" => input.currency_id = value.into(),
                "rate_date" => input.rate_date = value.into(),
                _ => input.source = value.into(),
            }
            assert!(
                save_quote(db.pool(), input, "actor").await.is_err(),
                "accepted invalid {field}: {value}"
            );
        }
        for rate in [0.0, -1.0, f64::NAN, f64::INFINITY, 7.123456789, 1000001.0] {
            let mut input = quote_input(&db, None).await;
            input.exchange_rate = rate;
            assert!(save_quote(db.pool(), input, "actor").await.is_err());
        }
        let input = quote_input(&db, None).await;
        sqlx::query("UPDATE currencies SET name='改名' WHERE id='usd-a'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(save_quote(db.pool(), input, "actor").await.is_err());
        let input = quote_input(&db, None).await;
        sqlx::query("UPDATE currencies SET name='本位币新名称' WHERE id='cny-a'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(save_quote(db.pool(), input, "actor").await.is_err());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currency_closing_rates")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 0);
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn late_period_close_or_rewritten_quote_rolls_back_quote_and_audit() {
        let (db, path) = database("quote-rollback").await;
        sqlx::query("CREATE TRIGGER close_after_quote AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='币种汇率' BEGIN UPDATE accounting_periods SET status='closed' WHERE id='p1'; END").execute(db.pool()).await.unwrap();
        assert!(save_quote(db.pool(), quote_input(&db, None).await, "actor")
            .await
            .unwrap_err()
            .contains("结账"));
        let status: String =
            sqlx::query_scalar("SELECT status FROM accounting_periods WHERE id='p1'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(status, "open");
        sqlx::query("DROP TRIGGER close_after_quote")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER rewrite_quote AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='币种汇率' BEGIN UPDATE currency_closing_rates SET exchange_rate=9 WHERE id=NEW.object_ref; END").execute(db.pool()).await.unwrap();
        assert!(save_quote(db.pool(), quote_input(&db, None).await, "actor")
            .await
            .is_err());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currency_closing_rates")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 0);
        let logs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM operation_audit_logs")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(logs, 0);
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn actual_commands_use_authenticated_actor_and_reject_invalid_sessions() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        use tauri::Manager;
        let (db, path) = database("authenticated-command").await;
        let app = tauri::test::mock_app();
        app.manage(db);
        let state = app.state::<Database>();
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "fx-reviewer".into(),
                real_name: "原生币种复核员".into(),
                password: password.clone(),
            },
            state.clone(),
        )
        .await
        .unwrap();
        let token = login(
            LoginRequest {
                username: "fx-reviewer".into(),
                password,
            },
            state.clone(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        let row = super::super::currencies::create_currency(
            CreateCurrencyInput {
                company_id: "a".into(),
                code: "EUR".into(),
                name: "欧元".into(),
                exchange_rate: 8.0,
                is_base: Some(0),
            },
            token.clone(),
            state.clone(),
        )
        .await
        .unwrap();
        let input = quote_input(&state, None).await;
        let saved =
            super::super::currencies::save_currency_closing_rate(input, token, state.clone())
                .await
                .unwrap();
        assert_eq!(saved.updated_by, "原生币种复核员 (fx-reviewer)");
        let actor: String =
            sqlx::query_scalar("SELECT operator FROM operation_audit_logs WHERE object_ref=?")
                .bind(row.id)
                .fetch_one(state.pool())
                .await
                .unwrap();
        assert_eq!(actor, "原生币种复核员 (fx-reviewer)");
        assert!(super::super::currencies::save_currency_closing_rate(
            quote_input(&state, Some(saved)).await,
            "invalid-session".into(),
            state.clone()
        )
        .await
        .is_err());
        state.pool().close().await;
        drop(state);
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "remove authenticated currency test data");
    }
}
