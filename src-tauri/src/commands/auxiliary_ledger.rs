use crate::commands::auth::authenticated_actor;
use crate::commands::period_guard::{opening_period, OpeningPeriod as Period};
use crate::db::{Database, DbPool};
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use std::collections::{BTreeMap, BTreeSet};
use tauri::State;

fn money(value: f64) -> Result<f64, String> {
    if !value.is_finite() || value.abs() > 1e15 {
        return Err("辅助账金额超出可计算范围".into());
    }
    Ok((value * 100.0).round() / 100.0)
}

fn sides(net: f64) -> (f64, f64) {
    (net.max(0.0), (-net).max(0.0))
}
fn direction(net: f64) -> &'static str {
    if net > 0.0 {
        "借"
    } else if net < 0.0 {
        "贷"
    } else {
        "平"
    }
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AuxiliaryOpening {
    pub item_id: String,
    pub item_code: String,
    pub item_name: String,
    pub account_code: String,
    pub account_name: String,
    pub category_id: String,
    pub opening_debit: f64,
    pub opening_credit: f64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct OpeningIssue {
    pub account_code: String,
    pub account_name: String,
    pub category_id: String,
    pub category_name: String,
    pub ledger_opening: f64,
    pub allocated_opening: f64,
}

#[derive(Debug, Serialize)]
pub struct AuxiliaryBalanceRow {
    pub auxiliary_item_id: String,
    pub auxiliary_item_name: String,
    pub auxiliary_item_code: String,
    pub account_code: String,
    pub account_name: String,
    pub beginning_debit: Option<f64>,
    pub beginning_credit: Option<f64>,
    pub period_debit: f64,
    pub period_credit: f64,
    pub cumulative_debit: f64,
    pub cumulative_credit: f64,
    pub ending_debit: Option<f64>,
    pub ending_credit: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct AuxiliaryBalanceReport {
    pub rows: Vec<AuxiliaryBalanceRow>,
    pub opening_issues: Vec<OpeningIssue>,
    pub opening_period_id: String,
}

#[derive(Debug, Serialize)]
pub struct AuxiliaryLedgerRow {
    pub row_kind: String,
    pub date: String,
    pub voucher_id: Option<String>,
    pub entry_id: Option<String>,
    pub voucher_number: String,
    pub account_code: String,
    pub account_name: String,
    pub summary: String,
    pub direction: String,
    pub amount: f64,
    pub debit: f64,
    pub credit: f64,
    pub balance_direction: String,
    pub balance: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct AuxiliaryLedgerReport {
    pub rows: Vec<AuxiliaryLedgerRow>,
    pub opening_issues: Vec<OpeningIssue>,
    pub opening_period_id: String,
}

#[derive(sqlx::FromRow)]
struct Entry {
    id: String,
    voucher_id: String,
    voucher_number: String,
    date: String,
    period_id: String,
    period_year: i32,
    account_code: String,
    account_name: String,
    item_id: String,
    item_code: String,
    item_name: String,
    summary: String,
    direction: String,
    amount: f64,
}

struct Scope {
    period: Period,
    base: Period,
    openings: Vec<AuxiliaryOpening>,
    entries: Vec<Entry>,
    issues: Vec<OpeningIssue>,
}

pub(crate) async fn opening_issues(
    company: &str,
    period: &str,
    connection: &mut SqliteConnection,
) -> Result<Vec<OpeningIssue>, String> {
    sqlx::query_as(
        r#"WITH dimensions AS (
            SELECT account_code, auxiliary_category_id AS category_id FROM account_auxiliary_links WHERE company_id = ?1
            UNION SELECT e.account_code, a.auxiliary_category_id FROM voucher_entry_auxiliaries a
                JOIN voucher_entries e ON e.id = a.entry_id JOIN vouchers v ON v.id = e.voucher_id
                WHERE v.company_id = ?1 AND v.is_deleted = 0
            UNION SELECT account_code, category_id FROM auxiliary_opening_sets WHERE company_id = ?1 AND period_id = ?2
        ), allocated AS (
            SELECT s.account_code, s.category_id, SUM(a.opening_debit - a.opening_credit) AS net
            FROM auxiliary_opening_sets s LEFT JOIN auxiliary_opening_allocations a ON a.set_id = s.id
            WHERE s.company_id = ?1 AND s.period_id = ?2 GROUP BY s.account_code, s.category_id
        )
        SELECT ac.code AS account_code, ac.name AS account_name, c.id AS category_id, c.name AS category_name,
            CAST(COALESCE(ib.opening_debit - ib.opening_credit, ab.opening_debit - ab.opening_credit, 0) AS REAL) AS ledger_opening,
            CAST(COALESCE(a.net, 0) AS REAL) AS allocated_opening
        FROM dimensions d JOIN account_codes ac ON ac.company_id = ?1 AND ac.code = d.account_code
        JOIN auxiliary_categories c ON c.id = d.category_id AND c.company_id = ?1
        LEFT JOIN initial_balances ib ON ib.period_id = ?2 AND ib.account_code = ac.code
        LEFT JOIN account_balances ab ON ab.period_id = ?2 AND ab.account_code = ac.code
        LEFT JOIN allocated a ON a.account_code = ac.code AND a.category_id = c.id
        WHERE ABS(COALESCE(ib.opening_debit - ib.opening_credit, ab.opening_debit - ab.opening_credit, 0) - COALESCE(a.net, 0)) >= 0.005
        ORDER BY ac.code, c.code"#,
    ).bind(company).bind(period).fetch_all(connection).await
        .map_err(|error| format!("核对辅助期初分配失败: {error}"))
}

async fn scope(
    company: &str,
    category: &str,
    period: &str,
    connection: &mut SqliteConnection,
) -> Result<Scope, String> {
    let owned: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM auxiliary_categories WHERE id = ? AND company_id = ?",
    )
    .bind(category)
    .bind(company)
    .fetch_one(&mut *connection)
    .await
    .map_err(|e| e.to_string())?;
    if owned != 1 {
        return Err("辅助类别不存在或不属于当前账套".into());
    }
    let target: Period = sqlx::query_as("SELECT id, start_date, end_date, period_year FROM accounting_periods WHERE id = ? AND company_id = ?")
        .bind(period).bind(company).fetch_optional(&mut *connection).await.map_err(|e| e.to_string())?
        .ok_or("会计期间不存在或不属于当前账套")?;
    let base = opening_period(company, connection).await?;
    if target.start_date < base.start_date {
        return Err("查询账期不能早于账套启用期间".into());
    }
    let openings = sqlx::query_as(
        "SELECT a.item_id, i.code AS item_code, i.name AS item_name, s.account_code, ac.name AS account_name, s.category_id, a.opening_debit, a.opening_credit FROM auxiliary_opening_sets s JOIN auxiliary_opening_allocations a ON a.set_id = s.id AND a.company_id = s.company_id JOIN auxiliary_items i ON i.id = a.item_id AND i.company_id = s.company_id AND i.category_id = s.category_id JOIN account_codes ac ON ac.code = s.account_code AND ac.company_id = s.company_id WHERE s.company_id = ? AND s.period_id = ? AND s.category_id = ? ORDER BY i.code, ac.code",
    ).bind(company).bind(&base.id).bind(category).fetch_all(&mut *connection).await.map_err(|e| e.to_string())?;
    // Deduplicate dimension links before joining, without a journal-by-item cross product.
    let entries: Vec<Entry> = sqlx::query_as(
        r#"SELECT e.id, v.id AS voucher_id, v.voucher_number, v.voucher_date AS date,
            v.period_id, p.period_year, e.account_code, e.account_name,
            i.id AS item_id, i.code AS item_code, i.name AS item_name,
            COALESCE(e.summary, v.summary, '') AS summary, e.direction, e.amount
        FROM voucher_entries e JOIN vouchers v ON v.id = e.voucher_id
        JOIN accounting_periods p ON p.id = v.period_id AND p.company_id = v.company_id
        JOIN (SELECT DISTINCT entry_id, auxiliary_item_id FROM voucher_entry_auxiliaries WHERE auxiliary_category_id = ?1) a ON a.entry_id = e.id
        JOIN auxiliary_items i ON i.id = a.auxiliary_item_id AND i.company_id = v.company_id AND i.category_id = ?1
        WHERE v.company_id = ?2 AND v.status IN ('approved', 'reversed') AND v.is_deleted = 0
            AND p.start_date >= ?3 AND p.start_date <= ?4
        ORDER BY p.start_date, v.voucher_date, v.sequence_num, v.id, e.line_num, e.id, i.code"#,
    ).bind(category).bind(company).bind(&base.start_date).bind(&target.start_date)
        .fetch_all(&mut *connection).await.map_err(|e| format!("读取辅助分录失败: {e}"))?;
    for entry in &entries {
        money(entry.amount)?;
        if !matches!(entry.direction.as_str(), "debit" | "credit") {
            return Err("辅助账分录借贷方向无效，请核对原凭证".into());
        }
    }
    let issues = opening_issues(company, &base.id, connection)
        .await?
        .into_iter()
        .filter(|issue| issue.category_id == category)
        .collect();
    Ok(Scope {
        period: target,
        base,
        openings,
        entries,
        issues,
    })
}

pub async fn balance(
    company: &str,
    category: &str,
    period: &str,
    pool: &DbPool,
) -> Result<AuxiliaryBalanceReport, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let data = scope(company, category, period, &mut tx).await?;
    let mut rows =
        BTreeMap::<(String, String, String), (String, String, f64, f64, f64, f64, f64)>::new();
    for opening in &data.openings {
        let value = rows
            .entry((
                opening.item_code.clone(),
                opening.item_id.clone(),
                opening.account_code.clone(),
            ))
            .or_insert((
                opening.item_name.clone(),
                opening.account_name.clone(),
                0.0,
                0.0,
                0.0,
                0.0,
                0.0,
            ));
        value.2 = money(value.2 + opening.opening_debit - opening.opening_credit)?;
    }
    for entry in &data.entries {
        let value = rows
            .entry((
                entry.item_code.clone(),
                entry.item_id.clone(),
                entry.account_code.clone(),
            ))
            .or_insert((
                entry.item_name.clone(),
                entry.account_name.clone(),
                0.0,
                0.0,
                0.0,
                0.0,
                0.0,
            ));
        let debit = if entry.direction == "debit" {
            entry.amount
        } else {
            0.0
        };
        let credit = if entry.direction == "credit" {
            entry.amount
        } else {
            0.0
        };
        if entry.period_id != data.period.id {
            value.2 = money(value.2 + debit - credit)?;
        } else {
            value.3 = money(value.3 + debit)?;
            value.4 = money(value.4 + credit)?;
        }
        if entry.period_year == data.period.period_year {
            value.5 = money(value.5 + debit)?;
            value.6 = money(value.6 + credit)?;
        }
    }
    let rows = rows
        .into_iter()
        .map(
            |(
                (code, id, account),
                (name, account_name, opening, debit, credit, cumulative_debit, cumulative_credit),
            )| {
                let complete = !data
                    .issues
                    .iter()
                    .any(|issue| issue.account_code == account);
                let (bd, bc) = sides(opening);
                let (ed, ec) = sides(money(opening + debit - credit)?);
                Ok(AuxiliaryBalanceRow {
                    auxiliary_item_id: id,
                    auxiliary_item_code: code,
                    auxiliary_item_name: name,
                    account_code: account,
                    account_name,
                    beginning_debit: complete.then_some(bd),
                    beginning_credit: complete.then_some(bc),
                    period_debit: debit,
                    period_credit: credit,
                    cumulative_debit,
                    cumulative_credit,
                    ending_debit: complete.then_some(ed),
                    ending_credit: complete.then_some(ec),
                })
            },
        )
        .collect::<Result<Vec<_>, String>>()?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(AuxiliaryBalanceReport {
        rows,
        opening_issues: data.issues,
        opening_period_id: data.base.id,
    })
}

pub async fn ledger(
    company: &str,
    item: &str,
    period: Option<&str>,
    start: Option<&str>,
    end: Option<&str>,
    account: Option<&str>,
    pool: &DbPool,
) -> Result<AuxiliaryLedgerReport, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let category: String = sqlx::query_scalar(
        "SELECT category_id FROM auxiliary_items WHERE id = ? AND company_id = ?",
    )
    .bind(item)
    .bind(company)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?
    .ok_or("辅助项目不存在或不属于当前账套")?;
    let selected_period: String = match period {
        Some(id) => id.into(),
        None => sqlx::query_scalar("SELECT id FROM accounting_periods WHERE company_id = ? ORDER BY period_year DESC, period_month DESC LIMIT 1")
            .bind(company).fetch_optional(&mut *tx).await.map_err(|e| e.to_string())?.ok_or("请先创建会计期间")?,
    };
    let mut data = scope(company, &category, &selected_period, &mut tx).await?;
    let start = start.unwrap_or(&data.period.start_date);
    let end = end.unwrap_or(&data.period.end_date);
    for date in [start, end] {
        if chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err()
            || date < data.period.start_date.as_str()
            || date > data.period.end_date.as_str()
        {
            return Err("查询日期必须在所选账期内".into());
        }
    }
    if start > end {
        return Err("起始日期不能晚于截止日期".into());
    }
    if let Some(code) = account.filter(|code| !code.is_empty()) {
        let owned: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM account_codes WHERE company_id = ? AND code = ?",
        )
        .bind(company)
        .bind(code)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        if owned != 1 {
            return Err("科目不存在或不属于当前账套".into());
        }
        data.issues.retain(|issue| issue.account_code == code);
        data.openings.retain(|opening| opening.account_code == code);
        data.entries.retain(|entry| entry.account_code == code);
    }
    let complete = data.issues.is_empty();
    let mut running = 0.0;
    for opening in data.openings.iter().filter(|row| row.item_id == item) {
        running = money(running + opening.opening_debit - opening.opening_credit)?;
    }
    let mut selected = Vec::new();
    let (mut debit, mut credit, mut year_debit, mut year_credit) = (0.0, 0.0, 0.0, 0.0);
    for entry in data.entries.iter().filter(|row| row.item_id == item) {
        let (d, c) = if entry.direction == "debit" {
            (entry.amount, 0.0)
        } else {
            (0.0, entry.amount)
        };
        if entry.period_id != data.period.id || entry.date.as_str() < start {
            running = money(running + d - c)?;
        }
        if entry.period_year == data.period.period_year
            && (entry.period_id != data.period.id || entry.date.as_str() <= end)
        {
            year_debit = money(year_debit + d)?;
            year_credit = money(year_credit + c)?;
        }
        if entry.period_id == data.period.id
            && entry.date.as_str() >= start
            && entry.date.as_str() <= end
        {
            debit = money(debit + d)?;
            credit = money(credit + c)?;
            selected.push(entry);
        }
    }
    let summary_row =
        |kind: &str, date: &str, text: &str, d: f64, c: f64, net: f64| AuxiliaryLedgerRow {
            row_kind: kind.into(),
            date: date.into(),
            voucher_id: None,
            entry_id: None,
            voucher_number: String::new(),
            account_code: account.unwrap_or("").into(),
            account_name: String::new(),
            summary: text.into(),
            direction: String::new(),
            amount: 0.0,
            debit: d,
            credit: c,
            balance_direction: if complete {
                direction(net).into()
            } else {
                "待分配".into()
            },
            balance: complete.then_some(net.abs()),
        };
    let mut rows = vec![summary_row("opening", start, "期初余额", 0.0, 0.0, running)];
    for entry in selected {
        let (d, c) = if entry.direction == "debit" {
            (entry.amount, 0.0)
        } else {
            (0.0, entry.amount)
        };
        running = money(running + d - c)?;
        rows.push(AuxiliaryLedgerRow {
            row_kind: "entry".into(),
            date: entry.date.clone(),
            voucher_id: Some(entry.voucher_id.clone()),
            entry_id: Some(entry.id.clone()),
            voucher_number: entry.voucher_number.clone(),
            account_code: entry.account_code.clone(),
            account_name: entry.account_name.clone(),
            summary: entry.summary.clone(),
            direction: entry.direction.clone(),
            amount: entry.amount,
            debit: d,
            credit: c,
            balance_direction: if complete {
                direction(running).into()
            } else {
                "待分配".into()
            },
            balance: complete.then_some(running.abs()),
        });
    }
    rows.push(summary_row(
        "period_total",
        end,
        "本期合计",
        debit,
        credit,
        running,
    ));
    rows.push(summary_row(
        "year_total",
        end,
        "本年累计",
        year_debit,
        year_credit,
        running,
    ));
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(AuxiliaryLedgerReport {
        rows,
        opening_issues: data.issues,
        opening_period_id: data.base.id,
    })
}

#[derive(Deserialize)]
pub struct OpeningAllocationInput {
    pub item_id: String,
    pub opening_debit: f64,
    pub opening_credit: f64,
}
#[derive(Deserialize)]
pub struct SaveAuxiliaryOpeningsInput {
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub category_id: String,
    pub allocations: Vec<OpeningAllocationInput>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct AuxiliaryOpeningAccount {
    pub account_code: String,
    pub account_name: String,
    pub category_id: String,
    pub category_name: String,
    pub opening_debit: f64,
    pub opening_credit: f64,
    pub locked: bool,
}
#[derive(Serialize)]
pub struct AuxiliaryOpeningContext {
    pub rows: Vec<AuxiliaryOpening>,
    pub accounts: Vec<AuxiliaryOpeningAccount>,
    pub opening_period_id: String,
    pub opening_period_label: String,
}

#[tauri::command]
pub async fn get_auxiliary_opening_balances(
    company_id: String,
    period_id: String,
    db: State<'_, Database>,
) -> Result<AuxiliaryOpeningContext, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let owned: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM accounting_periods WHERE id = ? AND company_id = ?",
    )
    .bind(&period_id)
    .bind(&company_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if owned != 1 {
        return Err("会计期间不存在或不属于当前账套".into());
    }
    let base = opening_period(&company_id, &mut tx).await?;
    let rows = sqlx::query_as("SELECT a.item_id, i.code AS item_code, i.name AS item_name, s.account_code, ac.name AS account_name, s.category_id, a.opening_debit, a.opening_credit FROM auxiliary_opening_sets s JOIN auxiliary_opening_allocations a ON a.set_id = s.id AND a.company_id = s.company_id JOIN auxiliary_items i ON i.id = a.item_id AND i.company_id = s.company_id JOIN account_codes ac ON ac.code = s.account_code AND ac.company_id = s.company_id JOIN accounting_periods p ON p.id = s.period_id AND p.company_id = s.company_id WHERE s.company_id = ? AND s.period_id = ? ORDER BY ac.code, i.code")
        .bind(&company_id).bind(&period_id).fetch_all(&mut *tx).await.map_err(|e| e.to_string())?;
    let accounts = sqlx::query_as(
        r#"SELECT ac.code AS account_code, ac.name AS account_name, c.id AS category_id, c.name AS category_name,
            CAST(COALESCE(ib.opening_debit, ab.opening_debit, 0) AS REAL) AS opening_debit,
            CAST(COALESCE(ib.opening_credit, ab.opening_credit, 0) AS REAL) AS opening_credit,
            (p.status <> 'open' OR ac.is_enabled <> 1 OR p.id <> ?3
                OR (p.initial_balances_finalized_at IS NOT NULL AND s.id IS NOT NULL)) AS locked
        FROM account_auxiliary_links l JOIN account_codes ac ON ac.company_id = l.company_id AND ac.code = l.account_code AND ac.is_detail = 1
        JOIN auxiliary_categories c ON c.id = l.auxiliary_category_id AND c.company_id = l.company_id
        JOIN accounting_periods p ON p.id = ?2 AND p.company_id = l.company_id
        LEFT JOIN initial_balances ib ON ib.period_id = p.id AND ib.account_code = ac.code
        LEFT JOIN account_balances ab ON ab.period_id = p.id AND ab.account_code = ac.code
        LEFT JOIN auxiliary_opening_sets s ON s.company_id = l.company_id AND s.period_id = p.id AND s.account_code = ac.code AND s.category_id = c.id
        WHERE l.company_id = ?1 ORDER BY ac.code, c.code"#,
    ).bind(&company_id).bind(&period_id).bind(&base.id).fetch_all(&mut *tx).await.map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(AuxiliaryOpeningContext {
        rows,
        accounts,
        opening_period_id: base.id,
        opening_period_label: base.start_date[..7].into(),
    })
}

#[tauri::command]
pub async fn save_auxiliary_opening_balances(
    input: SaveAuxiliaryOpeningsInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save_openings(input, &actor, db.pool()).await
}

pub(crate) async fn save_openings(
    input: SaveAuxiliaryOpeningsInput,
    actor: &str,
    pool: &DbPool,
) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let base = opening_period(&input.company_id, &mut tx).await?;
    if base.id != input.period_id {
        return Err("只能在当前账套启用期间分配辅助期初余额".into());
    }
    let period: Option<(String, Option<String>)> = sqlx::query_as("SELECT status, initial_balances_finalized_at FROM accounting_periods WHERE id = ? AND company_id = ?")
        .bind(&input.period_id).bind(&input.company_id).fetch_optional(&mut *tx).await.map_err(|e| e.to_string())?;
    let (status, finalized) = period.ok_or("只能在当前账套首个账期分配辅助期初余额")?;
    if status != "open" {
        return Err("已结账期间不能分配辅助期初余额".into());
    }
    let owned: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM account_auxiliary_links l JOIN account_codes ac ON ac.company_id = l.company_id AND ac.code = l.account_code JOIN auxiliary_categories c ON c.company_id = l.company_id AND c.id = l.auxiliary_category_id WHERE l.company_id = ? AND l.account_code = ? AND l.auxiliary_category_id = ? AND ac.is_detail = 1 AND ac.is_enabled = 1")
        .bind(&input.company_id).bind(&input.account_code).bind(&input.category_id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
    if owned != 1 {
        return Err("请先将辅助类别关联到当前账套的已启用末级科目".into());
    }
    let existing: Option<String> = sqlx::query_scalar("SELECT id FROM auxiliary_opening_sets WHERE company_id = ? AND period_id = ? AND account_code = ? AND category_id = ?")
        .bind(&input.company_id).bind(&input.period_id).bind(&input.account_code).bind(&input.category_id).fetch_optional(&mut *tx).await.map_err(|e| e.to_string())?;
    if finalized.is_some() && existing.is_some() {
        return Err("辅助期初已随财务期初确认锁定，不能重复修改".into());
    }
    if input.allocations.len() > 10000 {
        return Err("单次辅助期初分配不能超过 10000 项".into());
    }
    let expected: f64 = sqlx::query_scalar("SELECT CAST(COALESCE((SELECT opening_debit - opening_credit FROM initial_balances WHERE period_id = ?1 AND account_code = ?2), (SELECT opening_debit - opening_credit FROM account_balances WHERE period_id = ?1 AND account_code = ?2), 0) AS REAL)")
        .bind(&input.period_id).bind(&input.account_code).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
    let mut net = 0.0;
    let mut ids = BTreeSet::new();
    for row in &input.allocations {
        if !ids.insert(&row.item_id) {
            return Err("同一辅助项目不能重复分配".into());
        }
        for amount in [row.opening_debit, row.opening_credit] {
            if amount < 0.0 || (money(amount)? - amount).abs() > 0.000001 {
                return Err("辅助期初金额必须为非负数，最多两位小数".into());
            }
        }
        if row.opening_debit > 0.0 && row.opening_credit > 0.0 {
            return Err("同一辅助项目不能同时填写借贷期初".into());
        }
        let valid: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM auxiliary_items WHERE id = ? AND company_id = ? AND category_id = ? AND is_enabled = 1")
            .bind(&row.item_id).bind(&input.company_id).bind(&input.category_id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
        if valid != 1 {
            return Err("辅助项目已停用或不属于当前账套和类别".into());
        }
        net = money(net + row.opening_debit - row.opening_credit)?;
    }
    if (money(expected)? - net).abs() >= 0.005 {
        return Err(format!(
            "辅助期初净额 {net:.2} 与科目期初净额 {expected:.2} 不一致"
        ));
    }
    let set_id = existing.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    sqlx::query("INSERT INTO auxiliary_opening_sets (id, company_id, period_id, account_code, category_id, updated_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(company_id, period_id, account_code, category_id) DO UPDATE SET updated_by = excluded.updated_by, updated_at = datetime('now')")
        .bind(&set_id).bind(&input.company_id).bind(&input.period_id).bind(&input.account_code).bind(&input.category_id).bind(actor).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM auxiliary_opening_allocations WHERE set_id = ?")
        .bind(&set_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    for row in input.allocations {
        sqlx::query("INSERT INTO auxiliary_opening_allocations (id, set_id, company_id, item_id, opening_debit, opening_credit) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(uuid::Uuid::new_v4().to_string()).bind(&set_id).bind(&input.company_id).bind(row.item_id).bind(row.opening_debit).bind(row.opening_credit).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }
    sqlx::query("INSERT INTO operation_audit_logs (id, company_id, module_name, action, object_ref, risk_level, result, detail, operator) VALUES (?, ?, '辅助期初', '分配辅助期初', ?, 'high', 'success', ?, ?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(&input.company_id).bind(&input.account_code).bind(format!("辅助类别 {}，净额 {net:.2}", input.category_id)).bind(actor).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
