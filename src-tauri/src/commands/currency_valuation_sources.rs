use super::{
    currencies::Currency,
    currency_amounts::{decimal_units, validate_currency_amount},
    currency_dimensions::{self, ItemRef, Selection},
    currency_opening as opening,
    currency_settings::ClosingRate,
    currency_valuation::{self, Policy, PolicyContext},
};
use crate::db::{
    AccountAuxiliaryLink, AccountBalance, AccountCode, AccountingPeriod, AuxiliaryCategory,
    Voucher, VoucherEntry,
};
use num_bigint::{BigInt, Sign};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpeningAccount {
    pub account_code: String,
    pub start_period_id: String,
    pub source_id: String,
    pub issue: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpeningCell {
    pub account_code: String,
    pub currency_id: String,
    pub original_balance: Option<f64>,
    pub base_balance: f64,
    pub auxiliary_items: Vec<Selection>,
    pub source_id: String,
    pub issue: Option<String>,
    #[serde(default)]
    pub explicit_zero: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct SourceEntry {
    pub id: String,
    pub voucher_id: String,
    pub voucher_number: String,
    pub period_id: String,
    pub voucher_date: String,
    pub voucher_version: i32,
    pub status: String,
    pub is_deleted: i32,
    pub account_code: String,
    pub currency_id: Option<String>,
    pub direction: String,
    pub amount: f64,
    pub original_amount: Option<f64>,
    pub exchange_rate: Option<f64>,
    pub auxiliary_items: Vec<Selection>,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct Source {
    pub company_id: String,
    pub period: AccountingPeriod,
    pub opening_period: AccountingPeriod,
    pub periods: Vec<AccountingPeriod>,
    pub accounts: Vec<AccountCode>,
    pub currencies: Vec<Currency>,
    pub policies: Vec<Policy>,
    pub opening_finalized: bool,
    pub opening_accounts: Vec<OpeningAccount>,
    pub openings: Vec<OpeningCell>,
    pub entries: Vec<SourceEntry>,
    #[serde(default)]
    pub attributions: Vec<super::currency_attributions::Definition>,
    pub closing_rates: Vec<ClosingRate>,
    pub balances: Vec<AccountBalance>,
    pub links: Vec<AccountAuxiliaryLink>,
    pub items: Vec<ItemRef>,
    pub categories: Vec<AuxiliaryCategory>,
    pub issues: Vec<String>,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct Trace {
    pub kind: String,
    pub id: String,
    pub voucher_id: Option<String>,
    pub voucher_number: Option<String>,
    pub period_id: String,
    pub original_amount: Option<f64>,
    pub base_amount: f64,
}
#[derive(Debug, Serialize)]
pub struct Position {
    pub key: String,
    pub account_code: String,
    pub currency_id: Option<String>,
    pub combination_key: String,
    pub auxiliary_items: Vec<Selection>,
    pub policy: Option<Policy>,
    pub original_balance: Option<f64>,
    pub base_balance: f64,
    pub adjusted_balance: Option<f64>,
    pub difference: Option<f64>,
    pub status: String,
    pub issues: Vec<String>,
    pub sources: Vec<Trace>,
}
#[derive(Debug, Serialize)]
pub struct ValuationContext {
    pub source: Source,
    pub positions: Vec<Position>,
    pub issues: Vec<String>,
    pub fingerprint: String,
    pub ledger_fingerprint: String,
    pub checked_at: String,
}
struct Bucket {
    account: String,
    currency: Option<String>,
    items: Vec<Selection>,
    original: BigInt,
    base: BigInt,
    unknown: bool,
    issues: Vec<String>,
    sources: Vec<Trace>,
}
fn combination(items: &[Selection]) -> Result<String, String> {
    let mut pairs: Vec<_> = items
        .iter()
        .map(|a| (&a.auxiliary_category_id, &a.auxiliary_item_id))
        .collect();
    pairs.sort();
    serde_json::to_string(&pairs).map_err(|e| e.to_string())
}
fn value(units: &BigInt, places: usize) -> Result<f64, String> {
    let negative = units.sign() == Sign::Minus;
    let abs = if negative { -units } else { units.clone() };
    let div = BigInt::from(10).pow(places as u32);
    let result = format!(
        "{}{}.{:0width$}",
        if negative { "-" } else { "" },
        &abs / &div,
        &abs % &div,
        width = places
    )
    .parse::<f64>()
    .map_err(|_| "累计余额超出范围")?;
    if places == 2 {
        opening::cents(result)?;
    } else {
        opening::original(result)?;
    }
    Ok(result)
}
fn signed(v: BigInt, direction: &str) -> Result<BigInt, String> {
    match direction {
        "debit" => Ok(v),
        "credit" => Ok(-v),
        _ => Err("外币分录借贷方向无效".into()),
    }
}
fn group<'a>(
    map: &'a mut BTreeMap<(String, Option<String>, String), Bucket>,
    source: &Source,
    account: &str,
    currency: Option<String>,
    items: &[Selection],
) -> Result<&'a mut Bucket, String> {
    let key = (account.to_string(), currency.clone(), combination(items)?);
    let origin = source
        .opening_accounts
        .iter()
        .find(|a| a.account_code == account);
    Ok(map.entry(key).or_insert_with(|| Bucket {
        account: account.into(),
        currency,
        items: items.to_vec(),
        original: 0.into(),
        base: 0.into(),
        unknown: origin.is_none_or(|a| a.issue.is_some()),
        issues: if let Some(origin) = origin {
            origin.issue.clone().into_iter().collect()
        } else {
            vec!["缺少明确外币期初或零余额启用来源".into()]
        },
        sources: Vec::new(),
    }))
}
fn dimensions(source: &Source, account: &str, items: &[Selection]) -> Vec<String> {
    let mut result = Vec::new();
    let mut cats = BTreeSet::new();
    for a in items {
        if !cats.insert(&a.auxiliary_category_id)
            || !source.links.iter().any(|l| {
                l.account_code == account && l.auxiliary_category_id == a.auxiliary_category_id
            })
            || !source
                .items
                .iter()
                .any(|i| i.id == a.auxiliary_item_id && i.category_id == a.auxiliary_category_id)
        {
            result.push("辅助项目缺失、重复或未关联".into());
        }
    }
    if source.links.iter().any(|l| {
        l.account_code == account && l.is_required == 1 && !cats.contains(&l.auxiliary_category_id)
    }) {
        result.push("必填辅助项目缺失".into())
    }
    result
}
pub(crate) fn positions(source: &Source) -> Result<Vec<Position>, String> {
    let base = source
        .currencies
        .iter()
        .find(|c| c.is_base == 1)
        .ok_or("本位币缺失")?;
    let mut map = BTreeMap::new();
    let resolved = super::currency_attributions::resolved_entries(source)?;
    let foreign: BTreeSet<_> = source
        .openings
        .iter()
        .filter(|r| r.currency_id != base.id)
        .map(|r| r.account_code.clone())
        .chain(
            resolved
                .iter()
                .map(|(e, _)| e)
                .filter(|e| {
                    e.currency_id.is_some()
                        && matches!(e.status.as_str(), "approved" | "reversed")
                        && e.is_deleted == 0
                })
                .map(|e| e.account_code.clone()),
        )
        .collect();
    for r in &source.openings {
        let b = group(
            &mut map,
            source,
            &r.account_code,
            Some(r.currency_id.clone()),
            &r.auxiliary_items,
        )?;
        b.base += opening::cents(r.base_balance)?;
        if let Some(original) = r.original_balance {
            b.original += opening::original(original)?;
        } else {
            b.unknown = true;
            b.issues.push("期初缺少原币".into());
        }
        if r.explicit_zero
            && (r.original_balance != Some(0.0)
                || r.base_balance != 0.0
                || !r.auxiliary_items.is_empty())
        {
            return Err("零余额确认来源无效".into());
        }
        b.issues.extend(r.issue.clone());
        if !r.explicit_zero {
            b.issues
                .extend(dimensions(source, &r.account_code, &r.auxiliary_items));
        }
        b.sources.push(Trace {
            kind: "opening".into(),
            id: r.source_id.clone(),
            voucher_id: None,
            voucher_number: None,
            period_id: source
                .opening_accounts
                .iter()
                .find(|a| a.account_code == r.account_code)
                .map(|a| a.start_period_id.clone())
                .unwrap_or_else(|| source.opening_period.id.clone()),
            original_amount: r.original_balance,
            base_amount: r.base_balance,
        });
    }
    for (e, carrying) in &resolved {
        if !matches!(e.status.as_str(), "approved" | "reversed") || e.is_deleted != 0 {
            continue;
        }
        let period = source
            .periods
            .iter()
            .find(|p| p.id == e.period_id)
            .ok_or("凭证账期缺失或不属于当前账套")?;
        if period.start_date > source.period.start_date {
            continue;
        }
        let account = source
            .accounts
            .iter()
            .find(|a| a.code == e.account_code)
            .ok_or("凭证科目资料缺失")?;
        if !matches!(
            account.account_type.as_str(),
            "asset" | "liability" | "equity"
        ) {
            continue;
        }
        if e.currency_id.is_none() && !foreign.contains(&e.account_code) {
            continue;
        }
        let b = group(
            &mut map,
            source,
            &e.account_code,
            e.currency_id.clone(),
            &e.auxiliary_items,
        )?;
        let origin = source
            .opening_accounts
            .iter()
            .find(|a| a.account_code == e.account_code);
        let start = origin
            .and_then(|o| source.periods.iter().find(|p| p.id == o.start_period_id))
            .unwrap_or(&source.opening_period);
        if period.start_date < start.start_date {
            b.unknown = true;
            b.issues
                .push(format!("余额起算前仍有已记账凭证 {}", e.voucher_number));
            continue;
        }
        let local = signed(opening::cents(e.amount)?, &e.direction)?;
        b.base += &local;
        if let Some(currency) = &e.currency_id {
            if !source
                .currencies
                .iter()
                .any(|c| &c.id == currency && c.is_base == 0)
            {
                b.unknown = true;
                b.issues.push("外币分录币种引用无效".into());
            }
            if let Some(original) = e.original_amount {
                b.original += signed(opening::original(original)?, &e.direction)?;
                if let Err(error) = if *carrying {
                    Ok(())
                } else {
                    validate_currency_amount(
                        Some(currency),
                        e.original_amount,
                        e.exchange_rate,
                        e.amount,
                    )
                } {
                    b.issues.push(error)
                }
            } else {
                b.unknown = true;
                b.issues
                    .push(format!("凭证缺少原币金额 {}", e.voucher_number));
            }
        } else {
            b.unknown = true;
            b.issues.push("本币分录未明确归属币种，不能自动分摊".into());
        }
        b.issues
            .extend(dimensions(source, &e.account_code, &e.auxiliary_items));
        b.sources.push(Trace {
            kind: if *carrying {
                "carrying_adjustment"
            } else {
                "voucher"
            }
            .into(),
            id: e.id.clone(),
            voucher_id: Some(e.voucher_id.clone()),
            voucher_number: Some(e.voucher_number.clone()),
            period_id: e.period_id.clone(),
            original_amount: e.original_amount.map(|v| {
                if v == 0.0 {
                    0.0
                } else if e.direction == "credit" {
                    -v
                } else {
                    v
                }
            }),
            base_amount: value(&local, 2)?,
        });
    }
    let accounts: BTreeSet<_> = map.values().map(|r| r.account.clone()).collect();
    let mut account_issues = BTreeMap::<String, Vec<String>>::new();
    for account in accounts {
        let rows: Vec<_> = map.values().filter(|b| b.account == account).collect();
        let mut issues = Vec::new();
        let total: BigInt = rows.iter().map(|b| b.base.clone()).sum();
        if !source.opening_finalized {
            issues.push("财务期初尚未确认".into())
        }
        if let Some(control) = source.balances.iter().find(|b| b.account_code == account) {
            if total
                != opening::cents(control.closing_debit)? - opening::cents(control.closing_credit)?
            {
                issues.push("累计本币与本期正式账面余额不一致".into())
            }
        } else {
            issues.push("本期正式账面余额未取数".into())
        }
        if rows.iter().any(|b| b.currency.is_none()) {
            issues.push("存在未归属本币分录，外币账面来源未核清".into())
        }
        account_issues.insert(account, issues);
    }
    let context = PolicyContext {
        company_id: source.company_id.clone(),
        period: source.period.clone(),
        periods: source.periods.clone(),
        accounts: source.accounts.clone(),
        policies: source.policies.clone(),
        opening_period_id: source.opening_period.id.clone(),
    };
    let mut output = Vec::new();
    for ((account, currency, combination_key), mut b) in map {
        if !b.sources.iter().any(|s| s.kind == "opening") {
            if let Some(origin) = source
                .opening_accounts
                .iter()
                .find(|a| a.account_code == account && a.issue.is_none())
            {
                b.sources.insert(
                    0,
                    Trace {
                        kind: "zero_opening".into(),
                        id: origin.source_id.clone(),
                        period_id: origin.start_period_id.clone(),
                        voucher_id: None,
                        voucher_number: None,
                        original_amount: Some(0.0),
                        base_amount: 0.0,
                    },
                );
            }
        }
        b.issues
            .extend(account_issues.get(&account).cloned().unwrap_or_default());
        b.issues.extend(source.issues.clone());
        let policy = currency_valuation::effective(&context, &account);
        if policy.is_none() {
            b.issues.push("货币性项目未配置".into())
        }
        let original = if b.unknown {
            None
        } else {
            match value(&b.original, 6) {
                Ok(v) => Some(v),
                Err(error) => {
                    b.issues.push(error);
                    None
                }
            }
        };
        let local = value(&b.base, 2)?;
        let mut adjusted = None;
        let mut difference = None;
        let mut status = "blocked";
        if b.issues.is_empty() && original.is_some() {
            let p = policy.as_ref().unwrap();
            if currency.as_ref() == Some(&base.id) {
                status = "base"
            } else if p.classification == "historical_cost" {
                status = "excluded"
            } else if p.classification == "manual_valuation" {
                status = "manual"
            } else {
                let quotes: Vec<_> = source
                    .closing_rates
                    .iter()
                    .filter(|q| {
                        Some(&q.currency_id) == currency.as_ref()
                            && q.company_id == source.company_id
                            && q.period_id == source.period.id
                    })
                    .collect();
                if quotes.len() != 1 {
                    b.issues.push("期末汇率缺失或重复".into())
                } else {
                    let q = quotes[0];
                    let rate = decimal_units(q.exchange_rate, "期末汇率", 8, "100000000000000")?;
                    if rate.sign() != Sign::Plus
                        || q.source.trim().is_empty()
                        || q.rate_date < source.period.start_date
                        || q.rate_date > source.period.end_date
                    {
                        b.issues.push("期末汇率原定义无效".into())
                    } else {
                        let product = &b.original * rate;
                        let negative = product.sign() == Sign::Minus;
                        let magnitude = if negative { -product } else { product };
                        let divisor = BigInt::from(1_000_000_000_000_i64);
                        let target = (magnitude + &divisor / 2_i32) / divisor;
                        let target = if negative { -target } else { target };
                        match (value(&target, 2), value(&(&target - &b.base), 2)) {
                            (Ok(a), Ok(d)) => {
                                adjusted = Some(a);
                                difference = Some(d);
                                status = if p.treatment == "manual" {
                                    "manual"
                                } else if target == b.base {
                                    "no_change"
                                } else {
                                    "ready"
                                }
                            }
                            _ => b.issues.push("折算结果超出范围".into()),
                        }
                    }
                }
            }
        }
        if !b.issues.is_empty() {
            status = "blocked"
        }
        b.issues.sort();
        b.issues.dedup();
        let key = serde_json::to_string(&(&account, &currency, &combination_key))
            .map_err(|e| e.to_string())?;
        output.push(Position {
            key,
            account_code: account,
            currency_id: currency,
            combination_key,
            auxiliary_items: b.items,
            policy,
            original_balance: original,
            base_balance: local,
            adjusted_balance: adjusted,
            difference,
            status: status.into(),
            issues: b.issues,
            sources: b.sources,
        });
    }
    Ok(output)
}

pub(crate) async fn read_sources(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
) -> Result<ValuationContext, String> {
    let context = currency_valuation::policy_context(c, company, period).await?;
    let start = context
        .periods
        .iter()
        .find(|p| p.id == context.opening_period_id)
        .cloned()
        .ok_or("启用期间缺失")?;
    if context.period.start_date < start.start_date {
        return Err("所选账期早于启用期间".into());
    }
    let opening = opening::read_context_on(c, company, &start.id).await?;
    let mut issues = Vec::new();
    if opening.financial_finalized_at.is_none() {
        issues.push("财务期初尚未确认".into());
    }
    let mut expected = start.start_date.clone();
    for p in context
        .periods
        .iter()
        .filter(|p| p.start_date >= start.start_date && p.start_date <= context.period.start_date)
    {
        if p.start_date != expected {
            issues.push("启用至本期的账期日历不连续".into())
        }
        let end = chrono::NaiveDate::parse_from_str(&p.end_date, "%Y-%m-%d")
            .map_err(|_| "账期日期无效")?;
        expected = end.succ_opt().ok_or("账期日期溢出")?.to_string();
    }
    let links:Vec<AccountAuxiliaryLink>=sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE company_id=? ORDER BY account_code,auxiliary_category_id").bind(company).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let items:Vec<ItemRef>=sqlx::query_as("SELECT id,company_id,category_id,code,name,is_enabled FROM auxiliary_items WHERE company_id=? ORDER BY id").bind(company).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let categories: Vec<AuxiliaryCategory> =
        sqlx::query_as("SELECT * FROM auxiliary_categories WHERE company_id=? ORDER BY id")
            .bind(company)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let mut opening_accounts = Vec::new();
    let mut cells = Vec::new();
    let mut dimension_snapshots = Vec::new();
    for set in &opening.sets {
        let control = opening
            .controls
            .iter()
            .find(|r| r.account.code == set.header.account_code)
            .ok_or("外币期初对应财务期初缺失")?;
        let mut issue = if opening::difference(set, control)? != 0.into() {
            Some("科目外币期初与财务期初不一致".to_string())
        } else {
            None
        };
        if links
            .iter()
            .any(|l| l.account_code == set.header.account_code)
        {
            let ctx = currency_dimensions::read_on(c, company, &start.id, &set.header.account_code)
                .await?;
            if let Err(error) = currency_dimensions::ensure_reconciled(
                c,
                company,
                &start.id,
                &set.header.account_code,
            )
            .await
            {
                issue = Some(error)
            }
            if let Some(d) = &ctx.definition {
                for row in &d.cells {
                    cells.push(OpeningCell {
                        account_code: set.header.account_code.clone(),
                        currency_id: row.header.currency_id.clone(),
                        original_balance: Some(row.header.original_balance),
                        base_balance: row.header.base_balance,
                        auxiliary_items: row.auxiliary_items.clone(),
                        source_id: row.header.id.clone(),
                        issue: None,
                        explicit_zero: false,
                    })
                }
                let zero: Vec<String> = serde_json::from_str(&d.header.zero_currencies_json)
                    .map_err(|_| "零余额记录无效")?;
                for id in zero {
                    cells.push(OpeningCell {
                        account_code: set.header.account_code.clone(),
                        currency_id: id,
                        original_balance: Some(0.0),
                        base_balance: 0.0,
                        auxiliary_items: vec![],
                        source_id: d.header.id.clone(),
                        issue: None,
                        explicit_zero: true,
                    })
                }
            } else {
                for (id, orig, base) in std::iter::once((
                    set.header.base_currency_id.clone(),
                    set.header.base_currency_balance,
                    set.header.base_currency_balance,
                ))
                .chain(
                    set.allocations
                        .iter()
                        .map(|r| (r.currency_id.clone(), r.original_balance, r.base_balance)),
                ) {
                    cells.push(OpeningCell {
                        account_code: set.header.account_code.clone(),
                        currency_id: id,
                        original_balance: None,
                        base_balance: base,
                        auxiliary_items: vec![],
                        source_id: set.header.id.clone(),
                        issue: Some(format!("辅助维度原币期初未分配（科目币种原额 {orig}）")),
                        explicit_zero: false,
                    })
                }
            }
            dimension_snapshots.push(serde_json::to_value(&ctx).map_err(|e| e.to_string())?);
        } else {
            cells.push(OpeningCell {
                account_code: set.header.account_code.clone(),
                currency_id: set.header.base_currency_id.clone(),
                original_balance: Some(set.header.base_currency_balance),
                base_balance: set.header.base_currency_balance,
                auxiliary_items: vec![],
                source_id: set.header.id.clone(),
                issue: None,
                explicit_zero: false,
            });
            for row in &set.allocations {
                cells.push(OpeningCell {
                    account_code: set.header.account_code.clone(),
                    currency_id: row.currency_id.clone(),
                    original_balance: Some(row.original_balance),
                    base_balance: row.base_balance,
                    auxiliary_items: vec![],
                    source_id: row.id.clone(),
                    issue: None,
                    explicit_zero: false,
                });
            }
        }
        opening_accounts.push(OpeningAccount {
            account_code: set.header.account_code.clone(),
            start_period_id: start.id.clone(),
            source_id: set.header.id.clone(),
            issue,
        });
    }
    for account in &context.accounts {
        if let Some(policy) = currency_valuation::effective(&context, &account.code) {
            if policy.opening_mode == "zero_inception"
                && !opening_accounts
                    .iter()
                    .any(|o| o.account_code == account.code)
            {
                let start = context
                    .periods
                    .iter()
                    .find(|p| p.id == policy.balance_start_period_id)
                    .ok_or("零余额起算期间缺失")?;
                let issue = currency_valuation::zero_inception(c, company, &account.code, start)
                    .await
                    .err();
                opening_accounts.push(OpeningAccount {
                    account_code: account.code.clone(),
                    start_period_id: start.id.clone(),
                    source_id: policy.id.clone(),
                    issue,
                });
            }
        }
    }
    let vouchers:Vec<Voucher>=sqlx::query_as("SELECT * FROM vouchers WHERE company_id=? AND status IN ('approved','reversed') AND is_deleted=0 ORDER BY voucher_date,id").bind(company).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let raw_entries:Vec<VoucherEntry>=sqlx::query_as("SELECT e.* FROM voucher_entries e JOIN vouchers v ON v.id=e.voucher_id WHERE v.company_id=? AND v.status IN ('approved','reversed') AND v.is_deleted=0 AND v.voucher_date>=? AND v.voucher_date<=? ORDER BY v.voucher_date,v.id,e.line_num,e.id").bind(company).bind(&start.start_date).bind(&context.period.end_date).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let raw_aux:Vec<(String,String,String)>=sqlx::query_as("SELECT a.entry_id,a.auxiliary_category_id,a.auxiliary_item_id FROM voucher_entry_auxiliaries a JOIN voucher_entries e ON e.id=a.entry_id JOIN vouchers v ON v.id=e.voucher_id WHERE v.company_id=? AND v.status IN ('approved','reversed') AND v.is_deleted=0 AND v.voucher_date>=? AND v.voucher_date<=? ORDER BY a.entry_id,a.auxiliary_category_id,a.auxiliary_item_id").bind(company).bind(&start.start_date).bind(&context.period.end_date).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let mut rows_by_voucher = BTreeMap::<String, Vec<VoucherEntry>>::new();
    for row in raw_entries {
        rows_by_voucher
            .entry(row.voucher_id.clone())
            .or_default()
            .push(row);
    }
    let mut aux_by_entry = BTreeMap::<String, Vec<Selection>>::new();
    for (entry, category, item) in raw_aux {
        aux_by_entry.entry(entry).or_default().push(Selection {
            auxiliary_category_id: category,
            auxiliary_item_id: item,
        });
    }
    let mut entries = Vec::new();
    let mut voucher_snapshots = Vec::new();
    for v in vouchers {
        let vp = context
            .periods
            .iter()
            .find(|p| p.id == v.period_id)
            .ok_or("已记账凭证账期不属于当前账套")?;
        if vp.start_date < start.start_date || vp.start_date > context.period.start_date {
            continue;
        }
        if v.voucher_date < vp.start_date || v.voucher_date > vp.end_date {
            return Err("凭证日期与账期不一致".into());
        }
        if chrono::NaiveDate::parse_from_str(&v.voucher_date, "%Y-%m-%d")
            .map(|d| d.to_string())
            .ok()
            .as_ref()
            != Some(&v.voucher_date)
        {
            return Err("凭证来源日期无效".into());
        }
        let rows = rows_by_voucher.remove(&v.id).unwrap_or_default();
        let mut debit = BigInt::from(0);
        let mut credit = BigInt::from(0);
        for e in &rows {
            let units = opening::cents(e.amount)?;
            if e.direction == "debit" {
                debit += units
            } else if e.direction == "credit" {
                credit += units
            } else {
                return Err("已记账凭证借贷方向无效".into());
            }
        }
        if rows.len() < 2
            || debit != credit
            || debit != opening::cents(v.total_debit)?
            || credit != opening::cents(v.total_credit)?
        {
            issues.push(format!("已记账凭证借贷或表头不一致 {}", v.voucher_number))
        }
        let mut full_rows = Vec::new();
        for e in rows {
            let mut aux = aux_by_entry.remove(&e.id).unwrap_or_default();
            // Legacy identifiers are only accepted when they identify actual owned directory records.
            match (&e.auxiliary_type, &e.auxiliary_id) {
                (Some(cat), Some(item)) => {
                    let actual = items
                        .iter()
                        .find(|i| &i.id == item && &i.category_id == cat);
                    if actual.is_none() {
                        issues.push(format!("旧辅助标识无法核对 {}", v.voucher_number))
                    } else if !aux
                        .iter()
                        .any(|a| &a.auxiliary_category_id == cat && &a.auxiliary_item_id == item)
                    {
                        if aux.iter().any(|a| &a.auxiliary_category_id == cat) {
                            issues.push(format!("旧辅助标识与分录关联冲突 {}", v.voucher_number))
                        } else {
                            aux.push(Selection {
                                auxiliary_category_id: cat.clone(),
                                auxiliary_item_id: item.clone(),
                            });
                        }
                    }
                }
                (None, None) => {}
                _ => issues.push(format!("旧辅助标识不完整 {}", v.voucher_number)),
            }
            aux.sort_by(|a, b| a.auxiliary_category_id.cmp(&b.auxiliary_category_id));
            full_rows.push(serde_json::json!({"entry":e,"auxiliary_items":aux}));
            entries.push(SourceEntry {
                id: e.id,
                voucher_id: v.id.clone(),
                voucher_number: v.voucher_number.clone(),
                period_id: v.period_id.clone(),
                voucher_date: v.voucher_date.clone(),
                voucher_version: v.version,
                status: v.status.clone(),
                is_deleted: v.is_deleted,
                account_code: e.account_code,
                currency_id: e.currency_id,
                direction: e.direction,
                amount: e.amount,
                original_amount: e.original_amount,
                exchange_rate: e.exchange_rate,
                auxiliary_items: aux,
            });
        }
        voucher_snapshots.push(serde_json::json!({"voucher":v,"entries":full_rows}));
    }
    let quotes:Vec<ClosingRate>=sqlx::query_as("SELECT * FROM currency_closing_rates WHERE company_id=? AND period_id=? ORDER BY currency_id").bind(company).bind(period).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    for quote in &quotes {
        let date = chrono::NaiveDate::parse_from_str(&quote.rate_date, "%Y-%m-%d")
            .map(|d| d.to_string())
            .map_err(|_| "期末汇率来源日期无效")?;
        if date != quote.rate_date
            || date < context.period.start_date
            || date > context.period.end_date
            || quote.version < 1
            || quote.version > 9007199254740991
            || quote.source.trim().is_empty()
            || quote.source.chars().count() > 200
            || !opening
                .currencies
                .iter()
                .any(|c| c.id == quote.currency_id && c.is_base == 0)
        {
            return Err("期末汇率来源范围或原定义无效".into());
        }
        super::currency_amounts::validate_exchange_rate(quote.exchange_rate)?;
    }
    let balances: Vec<AccountBalance> =
        sqlx::query_as("SELECT * FROM account_balances WHERE period_id=? ORDER BY account_code")
            .bind(period)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let opening_snapshot = serde_json::to_value(&opening).map_err(|e| e.to_string())?;
    let source = Source {
        company_id: company.into(),
        period: context.period,
        opening_period: start,
        periods: context.periods,
        accounts: context.accounts,
        currencies: opening.currencies,
        policies: context.policies,
        opening_finalized: opening.financial_finalized_at.is_some(),
        opening_accounts,
        openings: cells,
        entries,
        attributions: super::currency_attributions::read_definitions(c, company).await?,
        closing_rates: quotes,
        balances,
        links,
        items,
        categories,
        issues,
    };
    let rows = positions(&source)?;
    let mut payload = serde_json::json!({"source":source,"opening":opening_snapshot,"dimensions":dimension_snapshots,"vouchers":voucher_snapshots});
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&payload).map_err(|e| e.to_string())?)
    );
    payload["source"]["attributions"] = serde_json::json!([]);
    let ledger_fingerprint = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&payload).map_err(|e| e.to_string())?)
    );
    Ok(ValuationContext {
        issues: source.issues.clone(),
        source,
        positions: rows,
        fingerprint,
        ledger_fingerprint,
        checked_at: chrono::Utc::now().to_rfc3339(),
    })
}
