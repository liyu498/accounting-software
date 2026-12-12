use crate::commands::auxiliary_ledger::{AuxiliaryBalanceRow, AuxiliaryLedgerRow, OpeningIssue};
use crate::commands::period_guard::{opening_period, OpeningPeriod};
use crate::db::{Database, DbPool};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tauri::State;

#[derive(Debug, Deserialize)]
pub struct BookInput {
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub category_id: String,
    pub item_id: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CounterpartyBookReport {
    pub company_id: String,
    pub period_id: String,
    pub category_id: String,
    pub selected_item_id: Option<String>,
    pub rows: Vec<AuxiliaryBalanceRow>,
    pub entries: Vec<AuxiliaryLedgerRow>,
    pub opening_issues: Vec<OpeningIssue>,
    pub opening_period_id: String,
    pub account_code: String,
    pub account_name: String,
    pub category_name: String,
    pub start_date: String,
    pub end_date: String,
    pub ledger_opening: f64,
    pub ledger_ending: f64,
    pub unassigned_entry_count: usize,
}

const ACCOUNT_SCOPE: &str = r#"WITH RECURSIVE account_scope(code) AS (
    SELECT code FROM account_codes WHERE company_id = ?1 AND code = ?2
    UNION SELECT c.code FROM account_codes c JOIN account_scope p ON c.parent_code = p.code WHERE c.company_id = ?1
), leaves(code) AS (
    SELECT s.code FROM account_scope s WHERE NOT EXISTS (SELECT 1 FROM account_codes child WHERE child.company_id = ?1 AND child.parent_code = s.code)
)"#;

#[derive(sqlx::FromRow)]
struct Account {
    code: String,
    name: String,
    is_leaf: i64,
}
#[derive(sqlx::FromRow)]
struct FinancialOpening {
    code: String,
    name: String,
    debit: f64,
    credit: f64,
}
#[derive(sqlx::FromRow)]
struct Allocation {
    item_id: String,
    company_id: String,
    account_code: String,
    debit: f64,
    credit: f64,
}
#[derive(sqlx::FromRow)]
struct Journal {
    id: String,
    voucher_id: String,
    voucher_number: String,
    date: String,
    period_id: String,
    period_year: i32,
    period_start: String,
    period_end: String,
    account_code: String,
    account_name: String,
    summary: String,
    direction: String,
    amount: f64,
    item_id: Option<String>,
}
#[derive(Default)]
struct Group {
    opening: f64,
    debit: f64,
    credit: f64,
    year_debit: f64,
    year_credit: f64,
}

fn money(value: f64) -> Result<f64, String> {
    if !value.is_finite() || value.abs() > 1e15 {
        return Err("往来账簿金额超出可计算范围".into());
    }
    Ok((value * 100.0).round() / 100.0)
}
fn sides(value: f64) -> (f64, f64) {
    (value.max(0.0), (-value).max(0.0))
}
fn balance_direction(value: f64) -> &'static str {
    if value > 0.0 {
        "借"
    } else if value < 0.0 {
        "贷"
    } else {
        "平"
    }
}

pub async fn read(input: &BookInput, pool: &DbPool) -> Result<CounterpartyBookReport, String> {
    let mut tx = pool.begin().await.map_err(|error| error.to_string())?;
    let period: OpeningPeriod = sqlx::query_as("SELECT id, start_date, end_date, period_year FROM accounting_periods WHERE id = ? AND company_id = ?")
        .bind(&input.period_id).bind(&input.company_id).fetch_optional(&mut *tx).await.map_err(|error| error.to_string())?.ok_or("会计期间不存在或不属于当前账套")?;
    let base = opening_period(&input.company_id, &mut tx).await?;
    if period.start_date < base.start_date {
        return Err("查询账期不能早于账套启用期间".into());
    }
    let start = input.start_date.as_deref().unwrap_or(&period.start_date);
    let end = input.end_date.as_deref().unwrap_or(&period.end_date);
    if start > end {
        return Err("开始日期不能晚于结束日期".into());
    }
    for date in [start, end] {
        if chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err()
            || date < period.start_date.as_str()
            || date > period.end_date.as_str()
        {
            return Err("查询日期必须在所选账期内".into());
        }
    }
    let category_name: String =
        sqlx::query_scalar("SELECT name FROM auxiliary_categories WHERE id = ? AND company_id = ?")
            .bind(&input.category_id)
            .bind(&input.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| error.to_string())?
            .ok_or("往来类别不存在或不属于当前账套")?;
    let accounts: Vec<Account> = sqlx::query_as(&format!("{ACCOUNT_SCOPE} SELECT a.code, a.name, a.code IN (SELECT code FROM leaves) AS is_leaf FROM account_scope s JOIN account_codes a ON a.code = s.code AND a.company_id = ?1"))
        .bind(&input.company_id).bind(&input.account_code).fetch_all(&mut *tx).await.map_err(|error| error.to_string())?;
    let account_name = accounts
        .iter()
        .find(|account| account.code == input.account_code)
        .ok_or("科目不存在或不属于当前账套")?
        .name
        .clone();
    let leaves: BTreeSet<_> = accounts
        .iter()
        .filter(|account| account.is_leaf == 1)
        .map(|account| account.code.as_str())
        .collect();
    if leaves.is_empty() {
        return Err("所选科目没有可读取的末级科目".into());
    }
    let items: Vec<(String, String, String, i32)> = sqlx::query_as("SELECT id, code, name, is_enabled FROM auxiliary_items WHERE company_id = ? AND category_id = ? ORDER BY code, id")
        .bind(&input.company_id).bind(&input.category_id).fetch_all(&mut *tx).await.map_err(|error| error.to_string())?;
    let metadata: BTreeMap<_, _> = items
        .iter()
        .map(|(id, code, name, _)| (id.as_str(), (code.as_str(), name.as_str())))
        .collect();
    if let Some(id) = input.item_id.as_deref().filter(|id| !id.is_empty()) {
        if !metadata.contains_key(id) {
            return Err("往来项目不存在或不属于当前账套及类别".into());
        }
    }
    let financial: Vec<FinancialOpening> = sqlx::query_as(&format!("{ACCOUNT_SCOPE} SELECT a.code, a.name, CAST(COALESCE(b.opening_debit, 0) AS REAL) AS debit, CAST(COALESCE(b.opening_credit, 0) AS REAL) AS credit FROM leaves l JOIN account_codes a ON a.company_id = ?1 AND a.code = l.code LEFT JOIN account_balances b ON b.account_code = a.code AND b.period_id = ?3"))
        .bind(&input.company_id).bind(&input.account_code).bind(&base.id).fetch_all(&mut *tx).await.map_err(|error| error.to_string())?;
    let allocations: Vec<Allocation> = sqlx::query_as(&format!("{ACCOUNT_SCOPE} SELECT a.item_id, a.company_id, s.account_code, a.opening_debit AS debit, a.opening_credit AS credit FROM auxiliary_opening_sets s JOIN auxiliary_opening_allocations a ON a.set_id = s.id WHERE s.company_id = ?1 AND s.account_code IN (SELECT code FROM leaves) AND s.period_id = ?3 AND s.category_id = ?4"))
        .bind(&input.company_id).bind(&input.account_code).bind(&base.id).bind(&input.category_id).fetch_all(&mut *tx).await.map_err(|error| error.to_string())?;
    let mut groups = BTreeMap::<String, Group>::new();
    for (id, _, _, enabled) in &items {
        if *enabled == 1 {
            groups.entry(id.clone()).or_default();
        }
    }
    let mut allocated = BTreeMap::<&str, f64>::new();
    for allocation in &allocations {
        if allocation.company_id != input.company_id
            || !metadata.contains_key(allocation.item_id.as_str())
        {
            return Err("辅助期初包含不属于当前账套及类别的项目".into());
        }
        let net = money(money(allocation.debit)? - money(allocation.credit)?)?;
        let group = groups.entry(allocation.item_id.clone()).or_default();
        group.opening = money(group.opening + net)?;
        let account_total = allocated.entry(&allocation.account_code).or_default();
        *account_total = money(*account_total + net)?;
    }
    let mut issues = Vec::new();
    let mut ledger_opening = 0.0;
    for opening in &financial {
        let net = money(money(opening.debit)? - money(opening.credit)?)?;
        ledger_opening = money(ledger_opening + net)?;
        let assigned = *allocated.get(opening.code.as_str()).unwrap_or(&0.0);
        if money(net - assigned)?.abs() >= 0.005 {
            issues.push(OpeningIssue {
                account_code: opening.code.clone(),
                account_name: opening.name.clone(),
                category_id: input.category_id.clone(),
                category_name: category_name.clone(),
                ledger_opening: net,
                allocated_opening: assigned,
            });
        }
    }
    // Canonical links win; a valid legacy item ID is used only when this category has no canonical link.
    let journals: Vec<Journal> = sqlx::query_as(&format!(r#"{ACCOUNT_SCOPE}, links AS (
        SELECT DISTINCT entry_id, auxiliary_item_id FROM voucher_entry_auxiliaries WHERE auxiliary_category_id = ?3
        UNION SELECT e.id, e.auxiliary_id FROM voucher_entries e JOIN auxiliary_items i ON i.id = e.auxiliary_id
            WHERE i.company_id = ?1 AND i.category_id = ?3 AND NOT EXISTS (SELECT 1 FROM voucher_entry_auxiliaries a WHERE a.entry_id = e.id AND a.auxiliary_category_id = ?3)
    ) SELECT e.id, v.id AS voucher_id, v.voucher_number, v.voucher_date AS date, p.id AS period_id,
        p.period_year, p.start_date AS period_start, p.end_date AS period_end,
        e.account_code, e.account_name, COALESCE(e.summary, v.summary, '') AS summary, e.direction, e.amount, l.auxiliary_item_id AS item_id
    FROM voucher_entries e JOIN vouchers v ON v.id = e.voucher_id
    JOIN accounting_periods p ON p.id = v.period_id AND p.company_id = v.company_id
    JOIN account_scope s ON s.code = e.account_code LEFT JOIN links l ON l.entry_id = e.id
    WHERE v.company_id = ?1 AND v.status IN ('approved', 'reversed') AND v.is_deleted = 0 AND p.start_date >= ?4 AND p.start_date <= ?5
    ORDER BY p.start_date, v.voucher_date, v.sequence_num, v.id, e.line_num, e.id"#))
        .bind(&input.company_id).bind(&input.account_code).bind(&input.category_id).bind(&base.start_date).bind(&period.start_date)
        .fetch_all(&mut *tx).await.map_err(|error| format!("读取往来凭证失败: {error}"))?;
    let mut seen = BTreeSet::new();
    let mut ledger_ending = ledger_opening;
    let mut unassigned_entry_count = 0;
    for journal in &journals {
        if !seen.insert(&journal.id) {
            return Err(format!(
                "分录 {} 在同一往来类别关联多个项目，请核对原凭证",
                journal.id
            ));
        }
        if !leaves.contains(journal.account_code.as_str()) {
            return Err("汇总科目存在已审核分录，请先调整到末级科目".into());
        }
        if chrono::NaiveDate::parse_from_str(&journal.date, "%Y-%m-%d").is_err()
            || journal.date < journal.period_start
            || journal.date > journal.period_end
        {
            return Err("原凭证日期不属于其会计期间，请先核对凭证".into());
        }
        if !matches!(journal.direction.as_str(), "debit" | "credit") {
            return Err("原凭证借贷方向无效".into());
        }
        let amount = money(journal.amount)?;
        let (debit, credit) = if journal.direction == "debit" {
            (amount, 0.0)
        } else {
            (0.0, amount)
        };
        let id = journal.item_id.as_deref().unwrap_or("");
        if !id.is_empty() && !metadata.contains_key(id) {
            return Err("原凭证关联的往来项目不属于当前账套及类别".into());
        }
        let group = groups.entry(id.into()).or_default();
        if journal.period_id != period.id || journal.date.as_str() < start {
            group.opening = money(group.opening + debit - credit)?;
            ledger_opening = money(ledger_opening + debit - credit)?;
        }
        if journal.period_id != period.id || journal.date.as_str() <= end {
            ledger_ending = money(ledger_ending + debit - credit)?;
            if journal.period_year == period.period_year {
                group.year_debit = money(group.year_debit + debit)?;
                group.year_credit = money(group.year_credit + credit)?;
            }
        }
        if journal.period_id == period.id
            && journal.date.as_str() >= start
            && journal.date.as_str() <= end
        {
            group.debit = money(group.debit + debit)?;
            group.credit = money(group.credit + credit)?;
            if id.is_empty() {
                unassigned_entry_count += 1;
            }
        }
    }
    if !issues.is_empty() {
        groups.entry(String::new()).or_default();
    }
    if let Some(id) = &input.item_id {
        groups.entry(id.clone()).or_default();
    }
    let complete = issues.is_empty();
    let mut rows = Vec::new();
    for (id, group) in &groups {
        let (code, name) = if id.is_empty() {
            ("--", "未指定往来单位")
        } else {
            *metadata.get(id.as_str()).ok_or("往来项目元数据缺失")?
        };
        let (bd, bc) = sides(group.opening);
        let (ed, ec) = sides(money(group.opening + group.debit - group.credit)?);
        rows.push(AuxiliaryBalanceRow {
            auxiliary_item_id: id.clone(),
            auxiliary_item_name: name.into(),
            auxiliary_item_code: code.into(),
            account_code: input.account_code.clone(),
            account_name: account_name.clone(),
            beginning_debit: complete.then_some(bd),
            beginning_credit: complete.then_some(bc),
            period_debit: group.debit,
            period_credit: group.credit,
            cumulative_debit: group.year_debit,
            cumulative_credit: group.year_credit,
            ending_debit: complete.then_some(ed),
            ending_credit: complete.then_some(ec),
        });
    }
    rows.sort_by(|left, right| {
        left.auxiliary_item_id
            .is_empty()
            .cmp(&right.auxiliary_item_id.is_empty())
            .then(left.auxiliary_item_code.cmp(&right.auxiliary_item_code))
            .then(left.auxiliary_item_id.cmp(&right.auxiliary_item_id))
    });
    let mut entries = Vec::new();
    if let Some(id) = &input.item_id {
        let group = groups.get(id).ok_or("所选往来项目不存在")?;
        let mut running = group.opening;
        let summary = |kind: &str, date: &str, text: &str, debit: f64, credit: f64, net: f64| {
            AuxiliaryLedgerRow {
                row_kind: kind.into(),
                date: date.into(),
                voucher_id: None,
                entry_id: None,
                voucher_number: String::new(),
                account_code: input.account_code.clone(),
                account_name: account_name.clone(),
                summary: text.into(),
                direction: String::new(),
                amount: 0.0,
                debit,
                credit,
                balance_direction: if complete {
                    balance_direction(net).into()
                } else {
                    "待分配".into()
                },
                balance: complete.then_some(net.abs()),
            }
        };
        entries.push(summary("opening", start, "期初余额", 0.0, 0.0, running));
        for journal in journals.iter().filter(|journal| {
            journal.item_id.as_deref().unwrap_or("") == id
                && journal.period_id == period.id
                && journal.date.as_str() >= start
                && journal.date.as_str() <= end
        }) {
            let (debit, credit) = if journal.direction == "debit" {
                (journal.amount, 0.0)
            } else {
                (0.0, journal.amount)
            };
            running = money(running + debit - credit)?;
            entries.push(AuxiliaryLedgerRow {
                row_kind: "entry".into(),
                date: journal.date.clone(),
                voucher_id: Some(journal.voucher_id.clone()),
                entry_id: Some(journal.id.clone()),
                voucher_number: journal.voucher_number.clone(),
                account_code: journal.account_code.clone(),
                account_name: journal.account_name.clone(),
                summary: journal.summary.clone(),
                direction: journal.direction.clone(),
                amount: journal.amount,
                debit,
                credit,
                balance_direction: if complete {
                    balance_direction(running).into()
                } else {
                    "待分配".into()
                },
                balance: complete.then_some(running.abs()),
            });
        }
        entries.push(summary(
            "period_total",
            end,
            "本期合计",
            group.debit,
            group.credit,
            running,
        ));
        entries.push(summary(
            "year_total",
            end,
            "本年累计",
            group.year_debit,
            group.year_credit,
            running,
        ));
    }
    tx.commit().await.map_err(|error| error.to_string())?;
    Ok(CounterpartyBookReport {
        company_id: input.company_id.clone(),
        period_id: input.period_id.clone(),
        category_id: input.category_id.clone(),
        selected_item_id: input.item_id.clone(),
        rows,
        entries,
        opening_issues: issues,
        opening_period_id: base.id,
        account_code: input.account_code.clone(),
        account_name,
        category_name,
        start_date: start.into(),
        end_date: end.into(),
        ledger_opening,
        ledger_ending,
        unassigned_entry_count,
    })
}

#[tauri::command]
pub async fn get_counterparty_book_report(
    input: BookInput,
    db: State<'_, Database>,
) -> Result<CounterpartyBookReport, String> {
    read(&input, db.pool()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn input(item: Option<&str>) -> BookInput {
        BookInput {
            company_id: "c1".into(),
            period_id: "nov".into(),
            account_code: "1122".into(),
            category_id: "customers".into(),
            item_id: item.map(str::to_string),
            start_date: None,
            end_date: None,
        }
    }

    #[tokio::test]
    async fn payable_books_keep_credit_balances_and_validate_legacy_and_canonical_links() {
        let dir = std::env::temp_dir().join(format!("payable-books-{}", uuid::Uuid::new_v4()));
        let db = Database::new(dir.clone()).await.unwrap();
        for statement in [
            "INSERT INTO companies (id, code, name, enable_year, enable_month) VALUES ('c1', 'P1', '应付验收', 2026, 11), ('c2', 'P2', '其他账套', 2026, 11)",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('nov', 'c1', 2026, 11, '2026-11-01', '2026-11-30')",
            "INSERT INTO voucher_words (id, company_id, word_code, word_name) VALUES ('w', 'c1', '记', '记')",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, level, is_detail) VALUES ('c1', '2202', '应付账款', 'liability', 'credit', 1, 1)",
            "INSERT INTO account_balances (id, period_id, account_code, opening_credit) VALUES ('book', 'nov', '2202', 200)",
            "INSERT INTO auxiliary_categories (id, company_id, name, code) VALUES ('suppliers', 'c1', '供应商', 'S'), ('foreign', 'c2', '供应商', 'S')",
            "INSERT INTO auxiliary_items (id, company_id, category_id, code, name) VALUES ('a', 'c1', 'suppliers', 'A', '供应商甲'), ('b', 'c1', 'suppliers', 'B', '供应商乙'), ('foreign-item', 'c2', 'foreign', 'A', '外部供应商')",
            "INSERT INTO auxiliary_opening_sets (id, company_id, period_id, account_code, category_id, updated_by) VALUES ('opening', 'c1', 'nov', '2202', 'suppliers', 'test')",
            "INSERT INTO auxiliary_opening_allocations (id, set_id, company_id, item_id, opening_debit, opening_credit) VALUES ('allocation', 'opening', 'c1', 'a', 0, 200)",
            "INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num, voucher_date, status) VALUES ('payment', 'c1', 'nov', 'w', '记1', 1, '2026-11-02', 'approved'), ('purchase', 'c1', 'nov', 'w', '记2', 2, '2026-11-03', 'approved')",
            "INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name, direction, amount, auxiliary_id) VALUES ('payment', 'payment', 1, '2202', '应付账款', 'debit', 30, 'a'), ('purchase', 'purchase', 1, '2202', '应付账款', 'credit', 50, 'a')",
        ] { sqlx::query(statement).execute(db.pool()).await.unwrap(); }
        let query = BookInput {
            account_code: "2202".into(),
            category_id: "suppliers".into(),
            ..input(Some("a"))
        };
        let legacy = read(&query, db.pool()).await.unwrap();
        assert_eq!(
            (legacy.ledger_opening, legacy.ledger_ending),
            (-200.0, -220.0)
        );
        let a = legacy
            .rows
            .iter()
            .find(|row| row.auxiliary_item_id == "a")
            .unwrap();
        assert_eq!(
            (a.beginning_credit, a.ending_credit),
            (Some(200.0), Some(220.0))
        );
        assert_eq!(legacy.entries.last().unwrap().balance_direction, "贷");
        let limited = read(
            &BookInput {
                end_date: Some("2026-11-02".into()),
                ..BookInput {
                    account_code: "2202".into(),
                    category_id: "suppliers".into(),
                    ..input(Some("a"))
                }
            },
            db.pool(),
        )
        .await
        .unwrap();
        assert_eq!(limited.ledger_ending, -170.0);
        assert_eq!(
            limited
                .entries
                .iter()
                .filter(|row| row.row_kind == "entry")
                .count(),
            1
        );
        assert_eq!(limited.entries.last().unwrap().credit, 0.0);
        sqlx::query("INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES ('canonical', 'purchase', 'suppliers', 'b')").execute(db.pool()).await.unwrap();
        let canonical = read(&query, db.pool()).await.unwrap();
        assert_eq!(
            canonical
                .rows
                .iter()
                .find(|row| row.auxiliary_item_id == "a")
                .unwrap()
                .ending_credit,
            Some(170.0)
        );
        assert_eq!(
            canonical
                .rows
                .iter()
                .find(|row| row.auxiliary_item_id == "b")
                .unwrap()
                .ending_credit,
            Some(50.0)
        );
        assert_eq!(canonical.ledger_ending, -220.0);
        sqlx::query("UPDATE voucher_entry_auxiliaries SET auxiliary_item_id = 'foreign-item' WHERE id = 'canonical'").execute(db.pool()).await.unwrap();
        assert!(read(&query, db.pool())
            .await
            .unwrap_err()
            .contains("不属于当前账套"));
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&dir, "removes payable book test data");
    }

    #[tokio::test]
    async fn counterparty_books_reconcile_structural_accounts_openings_red_history_and_unassigned_entries(
    ) {
        let dir = std::env::temp_dir().join(format!("counterparty-books-{}", uuid::Uuid::new_v4()));
        let db = Database::new(dir.clone()).await.unwrap();
        for statement in [
            "INSERT INTO companies (id, code, name, enable_year, enable_month) VALUES ('c1', 'CB1', '往来账簿验收', 2026, 10), ('c2', 'CB2', '其他账套', 2026, 10)",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('oct', 'c1', 2026, 10, '2026-10-01', '2026-10-31'), ('nov', 'c1', 2026, 11, '2026-11-01', '2026-11-30'), ('other', 'c2', 2026, 11, '2026-11-01', '2026-11-30')",
            "INSERT INTO voucher_words (id, company_id, word_code, word_name) VALUES ('w1', 'c1', '记', '记'), ('w2', 'c2', '记', '记')",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, level, is_detail, parent_code, is_enabled) VALUES ('c1', '1122', '应收账款', 'asset', 'debit', 1, 0, NULL, 1), ('c1', 'GROUP', '中间层', 'asset', 'debit', 2, 0, '1122', 1), ('c1', 'ALPHA', '往来甲', 'asset', 'debit', 2, 1, '1122', 1), ('c1', 'BETA', '往来乙', 'asset', 'debit', 3, 1, 'GROUP', 0), ('c1', '112299', '无关同前缀科目', 'asset', 'debit', 1, 1, NULL, 1), ('c2', 'foreign', '外部科目', 'asset', 'debit', 1, 1, NULL, 1)",
            "INSERT INTO account_balances (id, period_id, account_code, opening_debit) VALUES ('root', 'oct', '1122', 999), ('middle', 'oct', 'GROUP', 888), ('a', 'oct', 'ALPHA', 1000), ('b', 'oct', 'BETA', 0)",
            "INSERT INTO initial_balances (id, period_id, account_code, opening_debit, opening_credit) VALUES ('draft', 'oct', 'ALPHA', 9999, 0)",
            "INSERT INTO auxiliary_categories (id, company_id, name, code) VALUES ('customers', 'c1', '客户', 'CUS'), ('foreign-category', 'c2', '客户', 'CUS')",
            "INSERT INTO auxiliary_items (id, company_id, category_id, code, name, is_enabled) VALUES ('customer-a', 'c1', 'customers', 'A', '同名单位', 1), ('customer-b', 'c1', 'customers', 'B', '同名单位', 0), ('foreign-item', 'c2', 'foreign-category', 'A', '外部客户', 1)",
            "INSERT INTO auxiliary_opening_sets (id, company_id, period_id, account_code, category_id, updated_by) VALUES ('opening', 'c1', 'oct', 'ALPHA', 'customers', 'test')",
            "INSERT INTO auxiliary_opening_allocations (id, set_id, company_id, item_id, opening_debit, opening_credit) VALUES ('oa', 'opening', 'c1', 'customer-a', 600, 0), ('ob', 'opening', 'c1', 'customer-b', 400, 0)",
        ] { sqlx::query(statement).execute(db.pool()).await.unwrap(); }
        let lines = [
            (
                "prior",
                "oct",
                "2026-10-10",
                "ALPHA",
                "debit",
                100.0,
                "approved",
                0,
                Some("customer-a"),
            ),
            (
                "red",
                "nov",
                "2026-11-02",
                "ALPHA",
                "debit",
                -50.0,
                "approved",
                0,
                Some("customer-a"),
            ),
            (
                "receipt",
                "nov",
                "2026-11-03",
                "BETA",
                "credit",
                80.0,
                "approved",
                0,
                Some("customer-a"),
            ),
            (
                "sales",
                "nov",
                "2026-11-04",
                "ALPHA",
                "debit",
                200.0,
                "approved",
                0,
                Some("customer-b"),
            ),
            (
                "unassigned",
                "nov",
                "2026-11-05",
                "ALPHA",
                "debit",
                30.0,
                "approved",
                0,
                None,
            ),
            (
                "original",
                "nov",
                "2026-11-06",
                "ALPHA",
                "debit",
                20.0,
                "reversed",
                0,
                Some("customer-a"),
            ),
            (
                "reversal",
                "nov",
                "2026-11-07",
                "ALPHA",
                "debit",
                -20.0,
                "approved",
                0,
                Some("customer-a"),
            ),
            (
                "prefix",
                "nov",
                "2026-11-08",
                "112299",
                "debit",
                999.0,
                "approved",
                0,
                Some("customer-a"),
            ),
            (
                "draft-v",
                "nov",
                "2026-11-09",
                "ALPHA",
                "debit",
                900.0,
                "draft",
                0,
                Some("customer-a"),
            ),
            (
                "deleted",
                "nov",
                "2026-11-10",
                "ALPHA",
                "debit",
                800.0,
                "approved",
                1,
                Some("customer-a"),
            ),
        ];
        for (index, (id, period, date, account, side, amount, status, deleted, item)) in
            lines.iter().enumerate()
        {
            sqlx::query("INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num, voucher_date, status, is_deleted) VALUES (?, 'c1', ?, 'w1', ?, ?, ?, ?, ?)")
                .bind(id).bind(period).bind(id).bind(index as i32).bind(date).bind(status).bind(deleted).execute(db.pool()).await.unwrap();
            sqlx::query("INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name, direction, amount, summary) VALUES (?, ?, 1, ?, ?, ?, ?, ?)")
                .bind(id).bind(id).bind(account).bind(account).bind(side).bind(amount).bind(format!("{id} 摘要")).execute(db.pool()).await.unwrap();
            if let Some(item) = item {
                sqlx::query("INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES (?, ?, 'customers', ?)")
                .bind(format!("link-{id}")).bind(id).bind(item).execute(db.pool()).await.unwrap();
            }
        }
        sqlx::query("INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES ('duplicate', 'red', 'customers', 'customer-a')").execute(db.pool()).await.unwrap();
        let report = read(&input(None), db.pool())
            .await
            .expect("reads complete journal-backed book");
        assert_eq!(
            (report.ledger_opening, report.ledger_ending),
            (1100.0, 1200.0)
        );
        assert!(report.opening_issues.is_empty());
        let a = report
            .rows
            .iter()
            .find(|row| row.auxiliary_item_id == "customer-a")
            .unwrap();
        assert_eq!(
            (
                a.beginning_debit,
                a.period_debit,
                a.period_credit,
                a.ending_debit
            ),
            (Some(700.0), -50.0, 80.0, Some(570.0))
        );
        let b = report
            .rows
            .iter()
            .find(|row| row.auxiliary_item_id == "customer-b")
            .unwrap();
        assert_eq!(b.ending_debit, Some(600.0));
        assert_eq!(report.unassigned_entry_count, 1);
        assert_eq!(
            report
                .rows
                .iter()
                .find(|row| row.auxiliary_item_id.is_empty())
                .unwrap()
                .ending_debit,
            Some(30.0)
        );
        let detail = read(&input(Some("customer-a")), db.pool()).await.unwrap();
        assert_eq!(
            detail
                .entries
                .iter()
                .filter(|row| row.row_kind == "entry")
                .count(),
            4
        );
        assert_eq!(detail.entries[0].balance, Some(700.0));
        assert_eq!(detail.entries[1].balance, Some(650.0));
        assert_eq!(detail.entries[2].account_code, "BETA");
        assert_eq!(detail.entries.last().unwrap().debit, 50.0);
        let range = read(
            &BookInput {
                start_date: Some("2026-11-03".into()),
                ..input(Some("customer-a"))
            },
            db.pool(),
        )
        .await
        .unwrap();
        assert_eq!(range.entries[0].balance, Some(650.0));
        assert_eq!(range.entries.last().unwrap().debit, 50.0);
        for invalid in [
            BookInput {
                category_id: "foreign-category".into(),
                ..input(None)
            },
            BookInput {
                account_code: "foreign".into(),
                ..input(None)
            },
            input(Some("foreign-item")),
            BookInput {
                period_id: "other".into(),
                ..input(None)
            },
            BookInput {
                start_date: Some("2026-10-01".into()),
                ..input(None)
            },
        ] {
            assert!(read(&invalid, db.pool()).await.is_err());
        }
        sqlx::query("UPDATE auxiliary_opening_allocations SET opening_debit = 300 WHERE id = 'ob'")
            .execute(db.pool())
            .await
            .unwrap();
        let incomplete = read(&input(Some("customer-a")), db.pool()).await.unwrap();
        assert_eq!(incomplete.opening_issues.len(), 1);
        assert!(incomplete.rows.iter().all(|row| row.ending_debit.is_none()));
        assert!(incomplete.entries.iter().all(|row| row.balance.is_none()));
        sqlx::query("UPDATE auxiliary_opening_allocations SET opening_debit = 400 WHERE id = 'ob'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES ('ambiguous', 'red', 'customers', 'customer-b')").execute(db.pool()).await.unwrap();
        assert!(read(&input(None), db.pool())
            .await
            .unwrap_err()
            .contains("多个"));
        sqlx::query("DELETE FROM voucher_entry_auxiliaries WHERE id = 'ambiguous'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("UPDATE voucher_entries SET amount = ? WHERE id = 'red'")
            .bind(f64::INFINITY)
            .execute(db.pool())
            .await
            .unwrap();
        assert!(read(&input(None), db.pool()).await.is_err());
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&dir, "removes counterparty book test data");
    }
}
