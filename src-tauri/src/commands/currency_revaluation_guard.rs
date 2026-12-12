use super::{currency_amounts::base_value, currency_opening::cents};
use crate::db::{AccountBalance, AccountingPeriod};
use num_bigint::BigInt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn equal<T: Serialize>(a: &T, b: &T) -> Result<(), String> {
    if serde_json::to_value(a).map_err(|e| e.to_string())?
        != serde_json::to_value(b).map_err(|e| e.to_string())?
    {
        return Err("受管调汇资料已变化，操作已回滚，请核对实际账簿".into());
    }
    Ok(())
}
#[derive(Clone)]
pub(crate) struct Scope {
    pub company: String,
    pub vouchers: Vec<String>,
    pub accounts: Vec<String>,
    pub start: String,
    pub batch: Option<String>,
}
impl Scope {
    pub fn all(company: &str) -> Self {
        Self {
            company: company.into(),
            vouchers: vec![],
            accounts: vec![],
            start: String::new(),
            batch: None,
        }
    }
    pub async fn fingerprint(&self, c: &mut SqliteConnection) -> Result<String, String> {
        self.fingerprint_with_period(c, None).await
    }
    pub async fn fingerprint_for_close(
        &self,
        c: &mut SqliteConnection,
        period: &str,
    ) -> Result<String, String> {
        self.fingerprint_with_period(c, Some(period)).await
    }
    async fn fingerprint_with_period(
        &self,
        c: &mut SqliteConnection,
        closing: Option<&str>,
    ) -> Result<String, String> {
        let own="SELECT id FROM voucher_entries WHERE voucher_id IN (SELECT value FROM json_each((SELECT vouchers FROM scope)))";
        let mut tables = vec![("companies", "t.id=(SELECT company FROM scope)".to_string())];
        for table in [
            "accounting_periods",
            "account_codes",
            "voucher_words",
            "currencies",
            "currency_closing_rates",
            "currency_account_policies",
            "account_auxiliary_links",
            "auxiliary_categories",
            "auxiliary_items",
            "auxiliary_opening_sets",
            "auxiliary_opening_allocations",
            "currency_opening_sets",
            "currency_opening_lines",
            "currency_opening_dimensions",
            "currency_opening_dimension_cells",
            "currency_opening_dimension_items",
        ] {
            tables.push((table, "t.company_id=(SELECT company FROM scope)".into()));
        }
        tables.extend([
            ("initial_balances","t.period_id IN (SELECT id FROM accounting_periods WHERE company_id=(SELECT company FROM scope))".into()),
            ("account_balances","t.period_id IN (SELECT id FROM accounting_periods WHERE company_id=(SELECT company FROM scope)) AND NOT(t.account_code IN (SELECT value FROM json_each((SELECT accounts FROM scope))) AND t.period_id IN (SELECT id FROM accounting_periods WHERE start_date>=(SELECT start FROM scope)))".into()),
            ("vouchers","t.company_id=(SELECT company FROM scope) AND t.id NOT IN (SELECT value FROM json_each((SELECT vouchers FROM scope)))".into()),
            ("voucher_entries","t.voucher_id IN (SELECT id FROM vouchers WHERE company_id=(SELECT company FROM scope)) AND t.id NOT IN (".to_string()+own+")"),
            ("voucher_entry_auxiliaries","t.entry_id IN (SELECT e.id FROM voucher_entries e JOIN vouchers v ON v.id=e.voucher_id WHERE v.company_id=(SELECT company FROM scope)) AND t.entry_id NOT IN (".to_string()+own+")"),
            ("currency_entry_attributions","t.company_id=(SELECT company FROM scope) AND t.entry_id NOT IN (".to_string()+own+")"),
            ("currency_entry_attribution_parts","t.attribution_id IN (SELECT id FROM currency_entry_attributions WHERE company_id=(SELECT company FROM scope)) AND t.attribution_id NOT IN (SELECT id FROM currency_entry_attributions WHERE entry_id IN (".to_string()+own+"))"),
            ("currency_revaluation_batches","t.company_id=(SELECT company FROM scope) AND ((SELECT batch FROM scope) IS NULL OR t.id<>(SELECT batch FROM scope))".into()),
        ]);
        let voucher_ids = serde_json::to_string(&self.vouchers).map_err(|e| e.to_string())?;
        let accounts = serde_json::to_string(&self.accounts).map_err(|e| e.to_string())?;
        let mut hash = Sha256::new();
        for (table, filter) in tables {
            let columns: Vec<String> =
                sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid")
                    .bind(table)
                    .fetch_all(&mut *c)
                    .await
                    .map_err(|e| e.to_string())?;
            if columns.is_empty() {
                return Err(format!("受管调汇保护表缺失: {table}"));
            }
            let fields = columns
                .iter()
                .map(|name| {
                    let field = format!("t.\"{}\"", name.replace('"', "\"\""));
                    let value = if table == "accounting_periods"
                        && ["status", "closed_at", "closed_by", "updated_at"]
                            .contains(&name.as_str())
                    {
                        format!(
                            "CASE WHEN t.id=(SELECT closing FROM scope) THEN NULL ELSE {field} END"
                        )
                    } else {
                        field
                    };
                    format!("'{}',{}", name.replace('\'', "''"), value)
                })
                .collect::<Vec<_>>()
                .join(",");
            let sql=format!("WITH scope(company,vouchers,accounts,start,batch,closing) AS (VALUES(?1,?2,?3,?4,?5,?7)) SELECT t.rowid,json_object({fields}) FROM {table} t WHERE ({filter}) AND (?6 IS NULL OR t.rowid>?6) ORDER BY t.rowid LIMIT 256");
            let mut cursor: Option<i64> = None;
            loop {
                let rows: Vec<(i64, String)> = sqlx::query_as(&sql)
                    .bind(&self.company)
                    .bind(&voucher_ids)
                    .bind(&accounts)
                    .bind(&self.start)
                    .bind(&self.batch)
                    .bind(cursor)
                    .bind(closing)
                    .fetch_all(&mut *c)
                    .await
                    .map_err(|e| e.to_string())?;
                if rows.is_empty() {
                    break;
                }
                for (rowid, row) in rows {
                    hash.update(
                        serde_json::to_vec(&(table, rowid, row)).map_err(|e| e.to_string())?,
                    );
                    cursor = Some(rowid);
                }
            }
        }
        Ok(format!("{:x}", hash.finalize()))
    }
}
pub(crate) struct Seal {
    company: String,
    fingerprint: String,
}
impl Seal {
    pub async fn capture(c: &mut SqliteConnection, company: &str) -> Result<Self, String> {
        Ok(Self {
            company: company.into(),
            fingerprint: Scope::all(company).fingerprint(c).await?,
        })
    }
    pub async fn verify(&self, c: &mut SqliteConnection) -> Result<(), String> {
        equal(
            &self.fingerprint,
            &Scope::all(&self.company).fingerprint(c).await?,
        )
    }
}
pub(crate) async fn balances(
    c: &mut SqliteConnection,
    company: &str,
) -> Result<Vec<AccountBalance>, String> {
    sqlx::query_as("SELECT b.* FROM account_balances b JOIN accounting_periods p ON p.id=b.period_id WHERE p.company_id=? ORDER BY b.period_id,b.account_code").bind(company).fetch_all(c).await.map_err(|e|e.to_string())
}
pub(crate) struct BalanceProof {
    company: String,
    period: AccountingPeriod,
    periods: Vec<AccountingPeriod>,
    before: Vec<AccountBalance>,
    activity: BTreeMap<String, (BigInt, BigInt)>,
}
impl BalanceProof {
    pub async fn capture(
        c: &mut SqliteConnection,
        company: &str,
        period: &AccountingPeriod,
        activity: BTreeMap<String, (BigInt, BigInt)>,
    ) -> Result<Self, String> {
        let periods: Vec<AccountingPeriod> = sqlx::query_as(
            "SELECT * FROM accounting_periods WHERE company_id=? ORDER BY start_date",
        )
        .bind(company)
        .fetch_all(&mut *c)
        .await
        .map_err(|e| e.to_string())?;
        let before = balances(c, company).await?;
        let startup = super::period_guard::opening_period(company, c).await?;
        for code in activity.keys() {
            let raw:Vec<(String,f64)>=sqlx::query_as("SELECT e.direction,e.amount FROM voucher_entries e JOIN vouchers v ON v.id=e.voucher_id WHERE v.company_id=? AND v.period_id=? AND v.status IN ('approved','reversed') AND v.is_deleted=0 AND e.account_code=?").bind(company).bind(&period.id).bind(code).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
            let mut d = BigInt::from(0);
            let mut cr = BigInt::from(0);
            for (direction, amount) in raw {
                match direction.as_str() {
                    "debit" => d += cents(amount)?,
                    "credit" => cr += cents(amount)?,
                    _ => return Err("调汇控制科目原借贷方向无效".into()),
                }
            }
            let row = before
                .iter()
                .find(|r| r.period_id == period.id && r.account_code == *code);
            let previous = periods
                .iter()
                .filter(|p| p.start_date >= startup.start_date && p.start_date < period.start_date)
                .next_back();
            let opening = if let Some(p) = previous {
                if let Some(r) = before
                    .iter()
                    .find(|r| r.period_id == p.id && r.account_code == *code)
                {
                    (cents(r.closing_debit)?, cents(r.closing_credit)?)
                } else {
                    let used:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM voucher_entries e JOIN vouchers v ON v.id=e.voucher_id JOIN accounting_periods p ON p.id=v.period_id WHERE v.company_id=?1 AND e.account_code=?2 AND v.status IN ('approved','reversed') AND v.is_deleted=0 AND p.start_date<?3)+(SELECT COUNT(*) FROM initial_balances b JOIN accounting_periods p ON p.id=b.period_id WHERE p.company_id=?1 AND b.account_code=?2 AND (b.opening_debit<>0 OR b.opening_credit<>0))").bind(company).bind(code).bind(&period.start_date).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
                    if used != 0 {
                        return Err(format!("科目{code}上期正式余额缺失，请先重算核对"));
                    }
                    (0.into(), 0.into())
                }
            } else {
                let initial:Option<(f64,f64)>=sqlx::query_as("SELECT opening_debit,opening_credit FROM initial_balances WHERE period_id=? AND account_code=?").bind(&period.id).bind(code).fetch_optional(&mut *c).await.map_err(|e|e.to_string())?;
                match initial {
                    Some((a, b)) => (cents(a)?, cents(b)?),
                    None => (0.into(), 0.into()),
                }
            };
            let expected = (opening.0.clone(), opening.1.clone(), d.clone(), cr.clone());
            let actual = match row {
                Some(r) => (
                    cents(r.opening_debit)?,
                    cents(r.opening_credit)?,
                    cents(r.period_debit)?,
                    cents(r.period_credit)?,
                ),
                None => (0.into(), 0.into(), 0.into(), 0.into()),
            };
            if actual != expected {
                return Err(format!("科目{code}本期发生额或期初与正式账簿不一致"));
            }
            if let Some(r) = row {
                let net = &opening.0 - &opening.1 + d - cr;
                if cents(r.closing_debit)? - cents(r.closing_credit)? != net {
                    return Err("调汇控制科目期末余额不一致".into());
                }
            }
        }
        Ok(Self {
            company: company.into(),
            period: period.clone(),
            periods,
            before,
            activity,
        })
    }
    pub async fn verify(&self, c: &mut SqliteConnection) -> Result<(), String> {
        let after = balances(c, &self.company).await?;
        let affected: BTreeSet<_> = self.activity.keys().collect();
        let future: BTreeSet<_> = self
            .periods
            .iter()
            .filter(|p| p.start_date >= self.period.start_date)
            .map(|p| &p.id)
            .collect();
        let others = |rows: &Vec<AccountBalance>| {
            rows.iter()
                .filter(|r| !affected.contains(&r.account_code) || !future.contains(&r.period_id))
                .cloned()
                .collect::<Vec<_>>()
        };
        equal(&others(&self.before), &others(&after))?;
        for (code, (debit, credit)) in &self.activity {
            let mut carry: Option<(f64, f64)> = None;
            for p in self
                .periods
                .iter()
                .filter(|p| p.start_date >= self.period.start_date)
            {
                let old = self
                    .before
                    .iter()
                    .find(|r| r.account_code == *code && r.period_id == p.id);
                let actual = after
                    .iter()
                    .find(|r| r.account_code == *code && r.period_id == p.id)
                    .ok_or("调汇结转余额缺失")?;
                if old.is_some_and(|r| r.id != actual.id) {
                    return Err("调汇余额原记录标识变化".into());
                }
                let opening = carry.clone().unwrap_or_else(|| {
                    old.map(|r| (r.opening_debit, r.opening_credit))
                        .unwrap_or((0.0, 0.0))
                });
                let (mut pd, mut pc) = match old {
                    Some(r) => (cents(r.period_debit)?, cents(r.period_credit)?),
                    None => (0.into(), 0.into()),
                };
                if p.id == self.period.id {
                    pd += debit;
                    pc += credit;
                }
                let net = cents(opening.0)? - cents(opening.1)? + &pd - &pc;
                let closing = if net.sign() == num_bigint::Sign::Minus {
                    (0.0, base_value(&(-net))?)
                } else {
                    (base_value(&net)?, 0.0)
                };
                equal(
                    &(
                        actual.opening_debit,
                        actual.opening_credit,
                        actual.period_debit,
                        actual.period_credit,
                        actual.closing_debit,
                        actual.closing_credit,
                    ),
                    &(
                        opening.0,
                        opening.1,
                        base_value(&pd)?,
                        base_value(&pc)?,
                        closing.0,
                        closing.1,
                    ),
                )?;
                carry = Some(closing);
            }
        }
        Ok(())
    }
}
