use super::currency_opening::cents;
use super::currency_valuation_sources::{Source, SourceEntry};
use crate::db::DbPool;
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Deserialize)]
pub struct PartInput {
    pub currency_id: String,
    pub base_amount: f64,
}
#[derive(Debug, Clone, Deserialize)]
pub struct SaveInput {
    pub company_id: String,
    pub period_id: String,
    pub entry_id: String,
    pub source: String,
    pub confirms_no_original_change: bool,
    pub parts: Vec<PartInput>,
    pub expected_definition: Option<Definition>,
    pub expected_fingerprint: String,
}
fn same<T: Serialize>(a: &T, b: &T) -> Result<(), String> {
    if serde_json::to_value(a).map_err(|e| e.to_string())?
        != serde_json::to_value(b).map_err(|e| e.to_string())?
    {
        return Err("本币调整来源或原定义已变化，请刷新核对".into());
    }
    Ok(())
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
        return Err("账套已停用或删除".into());
    }
    Ok(())
}
async fn scope(
    c: &mut SqliteConnection,
    input: &SaveInput,
    removing: bool,
) -> Result<super::currency_valuation_sources::ValuationContext, String> {
    active(c, &input.company_id).await?;
    super::currency_revaluation_batches::ensure_entry_unmanaged(
        c,
        &input.company_id,
        &input.entry_id,
    )
    .await?;
    let context =
        super::currency_valuation_sources::read_sources(c, &input.company_id, &input.period_id)
            .await?;
    let s = &context.source;
    if context.fingerprint != input.expected_fingerprint {
        return Err("本币调整来源指纹已变化，请刷新核对".into());
    }
    if s.period.status != "open"
        || s.periods
            .iter()
            .any(|p| p.status == "closed" && p.start_date > s.period.start_date)
    {
        return Err("确认账期或后续账期已结账，不能改写调整归属".into());
    }
    if s.attributions.iter().any(|d| {
        d.header.entry_id == input.entry_id
            && s.periods
                .iter()
                .any(|p| p.id == d.header.period_id && p.start_date > s.period.start_date)
    }) {
        return Err("已有后续调整归属，不允许追溯改写".into());
    }
    let old = s
        .attributions
        .iter()
        .find(|d| d.header.entry_id == input.entry_id && d.header.period_id == input.period_id)
        .cloned();
    same(&old, &input.expected_definition)?;
    if !removing {
        if !s.issues.is_empty() {
            return Err("账簿来源完整性尚未核对".into());
        }
        let entry = s
            .entries
            .iter()
            .find(|e| e.id == input.entry_id)
            .ok_or("调整分录不存在或未记账")?;
        let a = s
            .accounts
            .iter()
            .find(|a| a.code == entry.account_code)
            .ok_or("调整分录科目不存在")?;
        if a.is_enabled != 1
            || a.is_detail != 1
            || !matches!(a.account_type.as_str(), "asset" | "liability")
            || s.accounts
                .iter()
                .any(|b| b.parent_code.as_ref() == Some(&a.code))
        {
            return Err("请选择启用的资产或负债末级分录".into());
        }
        let policies = super::currency_valuation::PolicyContext {
            company_id: s.company_id.clone(),
            period: s.period.clone(),
            periods: s.periods.clone(),
            accounts: s.accounts.clone(),
            policies: s.policies.clone(),
            opening_period_id: s.opening_period.id.clone(),
        };
        if super::currency_valuation::effective(&policies, &a.code)
            .is_none_or(|p| p.classification != "monetary")
        {
            return Err("请先确认本期货币性项目口径".into());
        }
        if s.links.iter().any(|l| {
            l.account_code == a.code
                && l.is_required == 1
                && !entry
                    .auxiliary_items
                    .iter()
                    .any(|i| i.auxiliary_category_id == l.auxiliary_category_id)
        }) {
            return Err("原分录缺少必填辅助项目，不能通过币种归属补写".into());
        }
        if !input.confirms_no_original_change {
            return Err("须明确确认此调整不改变原币数量".into());
        }
    }
    Ok(context)
}
async fn audit(
    c: &mut SqliteConnection,
    input: &SaveInput,
    before: Option<&Definition>,
    after: Option<&Definition>,
    actor: &str,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'本币调整归属',?,?,'high','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&input.company_id).bind(if after.is_none(){"删除本期归属"}else if before.is_some(){"修改本期归属"}else{"登记本期归属"}).bind(&input.entry_id).bind(serde_json::json!({"confirmation_period":input.period_id,"no_original_change":input.confirms_no_original_change,"before":before,"after":after,"source_fingerprint":input.expected_fingerprint}).to_string()).bind(actor).execute(c).await.map_err(|e|e.to_string())?;
    Ok(())
}
async fn recheck(
    c: &mut SqliteConnection,
    before: &super::currency_valuation_sources::ValuationContext,
    own_id: &str,
    expected: Option<&Definition>,
) -> Result<(), String> {
    active(c, &before.source.company_id).await?;
    let after = super::currency_valuation_sources::read_sources(
        c,
        &before.source.company_id,
        &before.source.period.id,
    )
    .await?;
    if after.ledger_fingerprint != before.ledger_fingerprint {
        return Err("调整归属提交时账簿来源发生变化".into());
    }
    let others = |s: &Source| {
        s.attributions
            .iter()
            .filter(|d| d.header.id != own_id)
            .cloned()
            .collect::<Vec<_>>()
    };
    same(&others(&before.source), &others(&after.source))?;
    same(
        &after
            .source
            .attributions
            .iter()
            .find(|d| d.header.id == own_id)
            .cloned(),
        &expected.cloned(),
    )
}
pub(crate) async fn save(
    pool: &DbPool,
    input: SaveInput,
    actor: &str,
) -> Result<Definition, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let context = scope(&mut tx, &input, false).await?;
    let old = input.expected_definition.as_ref();
    let entry = context
        .source
        .entries
        .iter()
        .find(|e| e.id == input.entry_id)
        .ok_or("调整分录不存在")?;
    let id = old
        .map(|d| d.header.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let now = chrono::Utc::now().to_rfc3339();
    let mut row = Definition {
        header: Header {
            id: id.clone(),
            company_id: input.company_id.clone(),
            period_id: input.period_id.clone(),
            entry_id: input.entry_id.clone(),
            entry_basis_json: basis(entry)?.to_string(),
            source: if old.is_some_and(|d| d.header.source == input.source) {
                input.source.clone()
            } else {
                input.source.trim().into()
            },
            version: old
                .map(|d| d.header.version)
                .unwrap_or(0)
                .checked_add(1)
                .filter(|v| *v <= 9007199254740991)
                .ok_or("调整归属版本超限")?,
            created_at: old
                .map(|d| d.header.created_at.clone())
                .unwrap_or_else(|| now.clone()),
            updated_at: now,
            updated_by: actor.into(),
        },
        parts: input
            .parts
            .iter()
            .map(|p| Part {
                id: uuid::Uuid::new_v4().to_string(),
                attribution_id: id.clone(),
                currency_id: p.currency_id.clone(),
                base_amount: p.base_amount,
            })
            .collect(),
    };
    row.parts.sort_by(|a, b| a.currency_id.cmp(&b.currency_id));
    validate(&context.source, entry, &row)?;
    write(&mut tx, &row).await?;
    audit(&mut tx, &input, old, Some(&row), actor).await?;
    recheck(&mut tx, &context, &id, Some(&row)).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}
pub(crate) async fn write(c: &mut SqliteConnection, row: &Definition) -> Result<(), String> {
    let h = &row.header;
    sqlx::query("INSERT INTO currency_entry_attributions(id,company_id,period_id,entry_id,entry_basis_json,source,version,created_at,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(company_id,period_id,entry_id) DO UPDATE SET entry_basis_json=excluded.entry_basis_json,source=excluded.source,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by").bind(&h.id).bind(&h.company_id).bind(&h.period_id).bind(&h.entry_id).bind(&h.entry_basis_json).bind(&h.source).bind(h.version).bind(&h.created_at).bind(&h.updated_at).bind(&h.updated_by).execute(&mut *c).await.map_err(|e|e.to_string())?;
    sqlx::query("DELETE FROM currency_entry_attribution_parts WHERE attribution_id=?")
        .bind(&h.id)
        .execute(&mut *c)
        .await
        .map_err(|e| e.to_string())?;
    let mut parts = row.parts.clone();
    parts.sort_by(|a, b| a.currency_id.cmp(&b.currency_id));
    for p in parts {
        sqlx::query("INSERT INTO currency_entry_attribution_parts(id,attribution_id,currency_id,base_amount) VALUES(?,?,?,?)").bind(&p.id).bind(&p.attribution_id).bind(&p.currency_id).bind(p.base_amount).execute(&mut *c).await.map_err(|e|e.to_string())?;
    }
    Ok(())
}
pub(crate) async fn remove(pool: &DbPool, input: SaveInput, actor: &str) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let context = scope(&mut tx, &input, true).await?;
    let old = input
        .expected_definition
        .as_ref()
        .ok_or("本期调整归属不存在")?;
    sqlx::query("DELETE FROM currency_entry_attribution_parts WHERE attribution_id=?")
        .bind(&old.header.id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM currency_entry_attributions WHERE id=? AND company_id=?")
        .bind(&old.header.id)
        .bind(&input.company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    audit(&mut tx, &input, Some(old), None, actor).await?;
    recheck(&mut tx, &context, &old.header.id, None).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Header {
    pub id: String,
    pub company_id: String,
    pub period_id: String,
    pub entry_id: String,
    pub entry_basis_json: String,
    pub source: String,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub updated_by: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Part {
    pub id: String,
    pub attribution_id: String,
    pub currency_id: String,
    pub base_amount: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Definition {
    #[serde(flatten)]
    pub header: Header,
    pub parts: Vec<Part>,
}
pub(crate) fn basis(entry: &SourceEntry) -> Result<serde_json::Value, String> {
    let mut raw = serde_json::to_value(entry).map_err(|e| e.to_string())?;
    for key in ["status", "is_deleted", "voucher_version", "voucher_number"] {
        raw.as_object_mut().ok_or("分录原定义无效")?.remove(key);
    }
    Ok(raw)
}
pub(crate) fn effective<'a>(source: &'a Source, entry: &str) -> Option<&'a Definition> {
    source
        .attributions
        .iter()
        .filter(|d| d.header.entry_id == entry)
        .filter_map(|d| {
            source
                .periods
                .iter()
                .find(|p| p.id == d.header.period_id && p.start_date <= source.period.start_date)
                .map(|p| (&p.start_date, d))
        })
        .max_by(|a, b| a.0.cmp(b.0))
        .map(|(_, d)| d)
}
pub(crate) fn validate(
    source: &Source,
    entry: &SourceEntry,
    definition: &Definition,
) -> Result<(), String> {
    let h = &definition.header;
    let raw: serde_json::Value =
        serde_json::from_str(&h.entry_basis_json).map_err(|_| "本币调整分录原定义损坏")?;
    if h.company_id != source.company_id
        || h.entry_id != entry.id
        || h.version < 1
        || h.version > 9007199254740991
        || h.source.trim().is_empty()
        || h.source.chars().count() > 200
        || raw != basis(entry)?
    {
        return Err("本币调整来源或原定义已变化，请核对实际分录".into());
    }
    if entry.currency_id.is_some()
        || entry.original_amount.is_some()
        || entry.exchange_rate.is_some()
        || !matches!(entry.status.as_str(), "approved" | "reversed")
        || entry.is_deleted != 0
    {
        return Err("只能归属已记账的纯本币调整分录，不能覆盖原币资料".into());
    }
    if definition.parts.is_empty() || definition.parts.len() > 100 {
        return Err("本币调整至少需要一笔且最多100笔币种分配".into());
    }
    let mut currencies = BTreeSet::new();
    let mut sum = num_bigint::BigInt::from(0);
    for part in &definition.parts {
        if part.attribution_id != h.id
            || !currencies.insert(&part.currency_id)
            || !source.currencies.iter().any(|c| {
                c.id == part.currency_id && c.company_id == source.company_id && c.is_base == 0
            })
        {
            return Err("调整归属外币不存在、重复或不属于当前账套".into());
        }
        let amount = cents(part.base_amount)?;
        if amount == 0.into() {
            return Err("本币调整分配不能为零".into());
        }
        sum += amount;
    }
    if sum != cents(entry.amount)? {
        return Err("调整归属本币合计与原分录不一致".into());
    }
    Ok(())
}
pub(crate) async fn read_definitions(
    c: &mut SqliteConnection,
    company: &str,
) -> Result<Vec<Definition>, String> {
    let invalid:i64=sqlx::query_scalar("SELECT COUNT(*) FROM currency_entry_attributions h JOIN voucher_entries e ON e.id=h.entry_id JOIN vouchers v ON v.id=e.voucher_id JOIN accounting_periods p ON p.id=h.period_id WHERE h.company_id=? AND (v.company_id<>h.company_id OR p.company_id<>h.company_id)").bind(company).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
    if invalid != 0 {
        return Err("本币调整归属引用不属于当前账套".into());
    }
    let headers: Vec<Header> = sqlx::query_as(
        "SELECT * FROM currency_entry_attributions WHERE company_id=? ORDER BY period_id,entry_id",
    )
    .bind(company)
    .fetch_all(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    let parts:Vec<Part>=sqlx::query_as("SELECT p.* FROM currency_entry_attribution_parts p JOIN currency_entry_attributions h ON h.id=p.attribution_id WHERE h.company_id=? ORDER BY p.currency_id,p.id").bind(company).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let mut by_header = BTreeMap::<String, Vec<Part>>::new();
    for part in parts {
        by_header
            .entry(part.attribution_id.clone())
            .or_default()
            .push(part);
    }
    Ok(headers
        .into_iter()
        .map(|header| {
            let parts = by_header.remove(&header.id).unwrap_or_default();
            Definition { header, parts }
        })
        .collect())
}
pub(crate) fn resolved_entries(source: &Source) -> Result<Vec<(SourceEntry, bool)>, String> {
    let mut output = Vec::new();
    for entry in &source.entries {
        if let Some(definition) = effective(source, &entry.id) {
            validate(source, entry, definition)?;
            for part in &definition.parts {
                let mut resolved = entry.clone();
                resolved.currency_id = Some(part.currency_id.clone());
                resolved.amount = part.base_amount;
                resolved.original_amount = Some(0.0);
                resolved.exchange_rate = None;
                output.push((resolved, true));
            }
        } else {
            output.push((entry.clone(), false));
        }
    }
    Ok(output)
}
pub(crate) async fn ensure_unlinked(
    c: &mut SqliteConnection,
    company: &str,
    voucher: &str,
) -> Result<(), String> {
    let n:i64=sqlx::query_scalar("SELECT COUNT(*) FROM currency_entry_attributions h JOIN voucher_entries e ON e.id=h.entry_id WHERE h.company_id=? AND e.voucher_id=?").bind(company).bind(voucher).fetch_one(c).await.map_err(|e|e.to_string())?;
    if n != 0 {
        return Err("凭证已有本币调整归属，请先在确认账期删除归属定义，再反审核或改写".into());
    }
    Ok(())
}
pub(crate) async fn copy_reversal(
    c: &mut SqliteConnection,
    company: &str,
    original: &str,
    reversal: &str,
    actor: &str,
) -> Result<(), String> {
    let definitions = read_definitions(c, company)
        .await?
        .into_iter()
        .filter(|d| d.header.entry_id == original)
        .collect::<Vec<_>>();
    for old in definitions {
        let context =
            super::currency_valuation_sources::read_sources(c, company, &old.header.period_id)
                .await?;
        let s = &context.source;
        if s.period.status != "open"
            || s.periods
                .iter()
                .any(|p| p.status == "closed" && p.start_date > s.period.start_date)
        {
            return Err("调整归属确认账期或后续账期已锁定，不能红冲改写其来源".into());
        }
        let entry = s
            .entries
            .iter()
            .find(|e| e.id == original)
            .ok_or("原调整分录不在确认范围")?;
        validate(s, entry, &old)?;
        let red = s
            .entries
            .iter()
            .find(|e| e.id == reversal)
            .ok_or("红冲调整分录不存在")?;
        if red.account_code != entry.account_code
            || red.period_id != entry.period_id
            || red.voucher_date != entry.voucher_date
            || red.direction != entry.direction
            || cents(red.amount)? != -cents(entry.amount)?
            || serde_json::to_value(&red.auxiliary_items).map_err(|e| e.to_string())?
                != serde_json::to_value(&entry.auxiliary_items).map_err(|e| e.to_string())?
        {
            return Err("红冲分录与调整归属原来源不一致".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();
        let row = Definition {
            header: Header {
                id: id.clone(),
                entry_id: reversal.into(),
                entry_basis_json: basis(red)?.to_string(),
                version: 1,
                created_at: now.clone(),
                updated_at: now,
                updated_by: actor.into(),
                ..old.header.clone()
            },
            parts: old
                .parts
                .iter()
                .map(|p| Part {
                    id: uuid::Uuid::new_v4().to_string(),
                    attribution_id: id.clone(),
                    currency_id: p.currency_id.clone(),
                    base_amount: -p.base_amount,
                })
                .collect(),
        };
        validate(s, red, &row)?;
        write(c, &row).await?;
        sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'本币调整归属','红冲继承归属',?,'high','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(company).bind(reversal).bind(serde_json::json!({"original_entry":original,"original_definition":old,"after":row}).to_string()).bind(actor).execute(&mut *c).await.map_err(|e|e.to_string())?;
        recheck(c, &context, &id, Some(&row)).await?;
    }
    Ok(())
}
#[tauri::command]
pub async fn save_currency_entry_attribution(
    input: SaveInput,
    auth_token: String,
    db: tauri::State<'_, crate::db::Database>,
) -> Result<Definition, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    save(db.pool(), input, &actor).await
}
#[tauri::command]
pub async fn delete_currency_entry_attribution(
    input: SaveInput,
    auth_token: String,
    db: tauri::State<'_, crate::db::Database>,
) -> Result<(), String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    remove(db.pool(), input, &actor).await
}
