use crate::commands::auth::authenticated_actor;
use crate::commands::currency_revaluation_batches::{
    self as revaluation, Action as RevaluationAction,
};
use crate::commands::period_guard::{ensure_period_id_open, ensure_period_id_open_on_connection};
use crate::db::{
    CreateVoucherEntryInput, CreateVoucherInput, Database, UpdateVoucherInput, Voucher,
    VoucherEntry, VoucherLog,
};
use serde::{Deserialize, Serialize};
use tauri::State;

const MAX_VOUCHER_IMPORT_FILE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_VOUCHER_IMPORT_ROWS: usize = 50_000;
const MAX_VOUCHER_IMPORT_COLUMNS: usize = 128;
const MAX_VOUCHER_IMPORT_VOUCHERS: usize = 10_000;
const MAX_VOUCHER_IMPORT_ENTRIES_PER_VOUCHER: usize = 500;
const MAX_VOUCHER_IMPORT_PERIOD_SPAN_MONTHS: i32 = 120;

#[derive(Debug, Serialize, Deserialize)]
pub struct VoucherWithEntries {
    #[serde(flatten)]
    pub voucher: Voucher,
    pub entries: Vec<VoucherEntry>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct VoucherListResponse {
    pub vouchers: Vec<VoucherWithEntries>,
    pub total: i64,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct VoucherQueryInput {
    pub company_id: String,
    pub period_id: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub keyword: Option<String>,
    pub status: Option<String>,
    pub voucher_word_id: Option<String>,
    pub account_code: Option<String>,
    pub page: Option<i32>,
    pub page_size: Option<i32>,
}

#[tauri::command]
pub async fn get_vouchers(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<VoucherWithEntries>, String> {
    log::info!("Fetching vouchers for company: {}", company_id);

    let vouchers: Vec<Voucher> = sqlx::query_as(
        "SELECT * FROM vouchers WHERE company_id = ? AND (is_deleted = 0 OR is_deleted IS NULL) ORDER BY voucher_date DESC, sequence_num DESC",
    )
    .bind(&company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    let mut result = Vec::with_capacity(vouchers.len());
    for voucher in vouchers {
        let entries = fetch_entries(&voucher.id, db.pool()).await?;
        result.push(VoucherWithEntries { voucher, entries });
    }

    log::info!("Found {} vouchers with entries", result.len());
    Ok(result)
}

#[tauri::command]
pub async fn query_vouchers(
    input: VoucherQueryInput,
    db: State<'_, Database>,
) -> Result<VoucherListResponse, String> {
    log::info!("Querying vouchers for company: {}", input.company_id);

    let page = input.page.unwrap_or(1).max(1);
    let page_size = input.page_size.unwrap_or(20);
    let offset = (page - 1) * page_size;

    // Build parameterized query to avoid SQL injection
    let mut conditions = vec![
        "v.company_id = ?".to_string(),
        "(v.is_deleted = 0 OR v.is_deleted IS NULL)".to_string(),
    ];
    let mut param_index = 2u32; // $1 is company_id

    if input.period_id.is_some() {
        conditions.push(format!("v.period_id = ${}", param_index));
        param_index += 1;
    }
    if input.start_date.is_some() {
        conditions.push(format!("v.voucher_date >= ${}", param_index));
        param_index += 1;
    }
    if input.end_date.is_some() {
        conditions.push(format!("v.voucher_date <= ${}", param_index));
        param_index += 1;
    }
    if input.status.is_some() {
        conditions.push(format!("v.status = ${}", param_index));
        param_index += 1;
    }
    if input.voucher_word_id.is_some() {
        conditions.push(format!("v.voucher_word_id = ${}", param_index));
        param_index += 1;
    }
    if input.keyword.is_some() {
        conditions.push(format!(
            "(v.voucher_number LIKE ${} OR v.summary LIKE ${})",
            param_index, param_index
        ));
        param_index += 1;
    }
    if input.account_code.is_some() {
        conditions.push(format!(
            "EXISTS (SELECT 1 FROM voucher_entries ve WHERE ve.voucher_id = v.id AND ve.account_code = ${})",
            param_index
        ));
        param_index += 1;
    }

    let _ = param_index;

    let where_clause = format!(" WHERE {}", conditions.join(" AND "));

    // Count query
    let count_sql = format!("SELECT COUNT(*) FROM vouchers v{}", where_clause);
    let mut count_query = sqlx::query_as::<_, (i64,)>(&count_sql);
    count_query = count_query.bind(&input.company_id);
    if let Some(ref v) = input.period_id {
        count_query = count_query.bind(v);
    }
    if let Some(ref v) = input.start_date {
        count_query = count_query.bind(v);
    }
    if let Some(ref v) = input.end_date {
        count_query = count_query.bind(v);
    }
    if let Some(ref v) = input.status {
        count_query = count_query.bind(v);
    }
    if let Some(ref v) = input.voucher_word_id {
        count_query = count_query.bind(v);
    }
    let keyword_pattern = input.keyword.as_ref().map(|v| format!("%{}%", v));
    if let Some(ref p) = keyword_pattern {
        count_query = count_query.bind(p).bind(p);
    }
    if let Some(ref v) = input.account_code {
        count_query = count_query.bind(v);
    }

    let total: (i64,) = count_query
        .fetch_one(db.pool())
        .await
        .map_err(|e| format!("Count error: {}", e))?;

    // Data query - SQLite uses ? placeholders, not $N
    // Rebuild with ? placeholders for SQLite compatibility
    let mut where_params: Vec<String> = vec![input.company_id.clone()];
    let mut sqlite_conditions = vec![
        "v.company_id = ?".to_string(),
        "(v.is_deleted = 0 OR v.is_deleted IS NULL)".to_string(),
    ];

    if let Some(ref v) = input.period_id {
        sqlite_conditions.push("v.period_id = ?".to_string());
        where_params.push(v.clone());
    }
    if let Some(ref v) = input.start_date {
        sqlite_conditions.push("v.voucher_date >= ?".to_string());
        where_params.push(v.clone());
    }
    if let Some(ref v) = input.end_date {
        sqlite_conditions.push("v.voucher_date <= ?".to_string());
        where_params.push(v.clone());
    }
    if let Some(ref v) = input.status {
        sqlite_conditions.push("v.status = ?".to_string());
        where_params.push(v.clone());
    }
    if let Some(ref v) = input.voucher_word_id {
        sqlite_conditions.push("v.voucher_word_id = ?".to_string());
        where_params.push(v.clone());
    }
    if let Some(ref v) = input.keyword {
        sqlite_conditions.push("(v.voucher_number LIKE ? OR v.summary LIKE ?)".to_string());
        let pattern = format!("%{}%", v);
        where_params.push(pattern.clone());
        where_params.push(pattern);
    }
    if let Some(ref v) = input.account_code {
        sqlite_conditions.push(
            "EXISTS (SELECT 1 FROM voucher_entries ve WHERE ve.voucher_id = v.id AND ve.account_code = ?)".to_string(),
        );
        where_params.push(v.clone());
    }

    let sqlite_where = format!(" WHERE {}", sqlite_conditions.join(" AND "));
    let data_sql = format!(
        "SELECT v.* FROM vouchers v{} ORDER BY v.voucher_date ASC, v.sequence_num ASC, v.id ASC LIMIT ? OFFSET ?",
        sqlite_where
    );

    let mut data_query = sqlx::query_as::<_, Voucher>(&data_sql);
    for param in &where_params {
        data_query = data_query.bind(param);
    }
    data_query = data_query.bind(page_size).bind(offset);

    let vouchers = data_query
        .fetch_all(db.pool())
        .await
        .map_err(|e| format!("Query error: {}", e))?;

    let mut result = Vec::with_capacity(vouchers.len());
    for voucher in vouchers {
        let entries = fetch_entries(&voucher.id, db.pool()).await?;
        result.push(VoucherWithEntries { voucher, entries });
    }

    log::info!("Query returned {} / {} total", result.len(), total.0);
    Ok(VoucherListResponse {
        vouchers: result,
        total: total.0,
    })
}

#[tauri::command]
pub async fn get_voucher(
    id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Option<VoucherWithEntries>, String> {
    log::info!("Fetching voucher: {} for company: {}", id, company_id);

    let voucher: Option<Voucher> =
        sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
            .bind(&id)
            .bind(&company_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    match voucher {
        Some(v) => {
            let entries = fetch_entries(&id, db.pool()).await?;
            Ok(Some(VoucherWithEntries {
                voucher: v,
                entries,
            }))
        }
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn create_voucher(
    input: CreateVoucherInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<VoucherWithEntries, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    log::info!("Creating voucher for company: {}", input.company_id);

    // Validate period exists and is open
    let period: Option<(String, String, i32, i32)> = sqlx::query_as(
        "SELECT id, status, period_year, period_month FROM accounting_periods WHERE id = ? AND company_id = ?",
    )
    .bind(&input.period_id)
    .bind(&input.company_id)
    .fetch_optional(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    let (period_year, period_month) = match period {
        None => return Err("会计期间不存在".to_string()),
        Some((_, status, _, _)) if status != "open" => {
            return Err("该会计期间已结账，不能新增凭证".to_string())
        }
        Some((_, _, year, month)) => (year, month),
    };
    let suggestion_period = format!("{}-{:02}", period_year, period_month);

    // Validate voucher word exists
    let word: Option<(String, String)> = sqlx::query_as(
        "SELECT word_code, word_name FROM voucher_words WHERE id = ? AND company_id = ?",
    )
    .bind(&input.voucher_word_id)
    .bind(&input.company_id)
    .fetch_optional(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    let (_word_code, word_name) = word.ok_or_else(|| "凭证字不存在".to_string())?;

    // Validate date format and falls within period
    validate_voucher_date(&input.voucher_date, &input.period_id, db.pool()).await?;

    // Validate entries: direction-based debit/credit balance
    let (total_debit, total_credit) = validate_entries(&input.entries)?;

    if let Some(bank_transaction_id) = input.bank_transaction_id.as_deref() {
        let source: Option<(String, f64, f64, Option<String>)> = sqlx::query_as(
            "SELECT period, income_amount, expense_amount, voucher_id FROM bank_transactions WHERE id = ? AND company_id = ?",
        )
        .bind(bank_transaction_id)
        .bind(&input.company_id)
        .fetch_optional(db.pool())
        .await
        .map_err(|e| format!("Failed to validate bank transaction: {}", e))?;
        let Some((source_period, income_amount, expense_amount, linked_voucher_id)) = source else {
            return Err("银行流水不存在或不属于当前账套".to_string());
        };
        if linked_voucher_id.is_some() {
            return Err("银行流水已关联凭证，不能重复生成草稿".to_string());
        }
        if source_period != suggestion_period {
            return Err("银行流水账期与当前账期不一致".to_string());
        }
        let source_amount = if income_amount > 0.0 {
            income_amount
        } else {
            expense_amount
        };
        if source_amount <= 0.0 || (total_debit - source_amount).abs() >= 0.005 {
            return Err("凭证金额与银行流水金额不一致".to_string());
        }
    }

    match (
        input.business_source_kind.as_deref(),
        input.business_source_id.as_deref(),
    ) {
        (None, None) => {}
        (Some(kind), Some(source_id)) => {
            if kind == "depreciation_batch" {
                if source_id != format!("{}:{}", input.company_id, suggestion_period) {
                    return Err("折旧批次账期或账套不一致".to_string());
                }
                let batch: Option<(i64, f64, Option<String>, String, i64, f64)> = sqlx::query_as(
                    r#"SELECT batch.asset_count, batch.depreciation_amount,
                              batch.voucher_id, batch.status,
                              COUNT(line.id), COALESCE(SUM(line.depreciation_amount), 0)
                       FROM depreciation_batches batch
                       LEFT JOIN fixed_asset_depreciation_lines line
                         ON line.batch_id = batch.id
                        AND line.company_id = batch.company_id
                        AND line.period = batch.period
                       WHERE batch.company_id = ? AND batch.period = ?
                       GROUP BY batch.id"#,
                )
                .bind(&input.company_id)
                .bind(&suggestion_period)
                .fetch_optional(db.pool())
                .await
                .map_err(|e| format!("Failed to validate depreciation batch source: {}", e))?;
                let Some((asset_count, source_amount, voucher_id, status, line_count, line_amount)) =
                    batch
                else {
                    return Err("请先计算并复核当前账期折旧批次".to_string());
                };
                if voucher_id.is_some() {
                    return Err("当前账期折旧批次已关联凭证，不能重复生成草稿".to_string());
                }
                if status != "待复核" {
                    return Err("当前账期折旧批次状态不是待复核".to_string());
                }
                if asset_count == 0
                    || asset_count != line_count
                    || source_amount <= 0.0
                    || (source_amount - line_amount).abs() >= 0.005
                    || (total_debit - source_amount).abs() >= 0.005
                {
                    return Err("凭证金额与折旧批次金额不一致".to_string());
                }
            } else if kind == "payroll_batch" || kind == "social_security_batch" {
                if source_id != suggestion_period {
                    return Err("批次账期与当前账期不一致".to_string());
                }
                let (row_count, source_amount, linked_count): (i64, f64, i64) = if kind
                    == "payroll_batch"
                {
                    sqlx::query_as(
                            r#"
                            SELECT COUNT(*),
                                   COALESCE(SUM(base_salary + bonus), 0),
                                   COALESCE(SUM(CASE WHEN voucher_id IS NOT NULL OR status = '已生成凭证' THEN 1 ELSE 0 END), 0)
                            FROM payroll_records
                            WHERE company_id = ? AND period = ?
                            "#,
                        )
                        .bind(&input.company_id)
                        .bind(&suggestion_period)
                        .fetch_one(db.pool())
                        .await
                        .map_err(|e| format!("Failed to validate payroll batch source: {}", e))?
                } else {
                    sqlx::query_as(
                            r#"
                            SELECT COUNT(*),
                                   COALESCE(SUM(company_amount + fund_amount), 0),
                                   COALESCE(SUM(CASE WHEN voucher_id IS NOT NULL OR status = '已生成凭证' THEN 1 ELSE 0 END), 0)
                            FROM social_security_records
                            WHERE company_id = ? AND period = ?
                            "#,
                        )
                        .bind(&input.company_id)
                        .bind(&suggestion_period)
                        .fetch_one(db.pool())
                        .await
                        .map_err(|e| format!("Failed to validate social security batch source: {}", e))?
                };
                if row_count == 0 {
                    return Err("当前账期没有可生成凭证的批次明细".to_string());
                }
                if linked_count > 0 {
                    return Err("当前账期批次已关联凭证，不能重复生成草稿".to_string());
                }
                if source_amount <= 0.0 || (total_debit - source_amount).abs() >= 0.005 {
                    return Err("凭证金额与批次来源金额不一致".to_string());
                }
                // Period batches are linked as one unit below.
            } else {
                let source: Option<(String, f64, Option<String>, String)> = match kind {
                "document_record" => sqlx::query_as(
                    "SELECT period, amount, voucher_id, status FROM document_records WHERE id = ? AND company_id = ?",
                )
                .bind(source_id)
                .bind(&input.company_id)
                .fetch_optional(db.pool())
                .await
                .map_err(|e| format!("Failed to validate document source: {}", e))?,
                "business_order" => sqlx::query_as(
                    "SELECT period, amount, voucher_id, status FROM business_orders WHERE id = ? AND company_id = ?",
                )
                .bind(source_id)
                .bind(&input.company_id)
                .fetch_optional(db.pool())
                .await
                .map_err(|e| format!("Failed to validate business order source: {}", e))?,
                "account_transfer" => sqlx::query_as(
                    "SELECT period, amount + fee, voucher_id, status FROM account_transfers WHERE id = ? AND company_id = ?",
                )
                .bind(source_id)
                .bind(&input.company_id)
                .fetch_optional(db.pool())
                .await
                .map_err(|e| format!("Failed to validate account transfer source: {}", e))?,
                "cost_carryover" => sqlx::query_as(
                    "SELECT period, cost_amount, COALESCE(voucher_id, voucher_no), status FROM cost_carryover_records WHERE id = ? AND company_id = ?",
                )
                .bind(source_id)
                .bind(&input.company_id)
                .fetch_optional(db.pool())
                .await
                .map_err(|e| format!("Failed to validate cost carryover source: {}", e))?,
                _ => return Err("不支持的业务凭证来源类型".to_string()),
            };
                let Some((source_period, source_amount, linked_voucher_id, source_status)) = source
                else {
                    return Err("业务来源不存在或不属于当前账套".to_string());
                };
                if linked_voucher_id.is_some() || source_status == "已生成凭证" {
                    return Err("业务来源已关联凭证，不能重复生成草稿".to_string());
                }
                if source_period != suggestion_period {
                    return Err("业务来源账期与当前账期不一致".to_string());
                }
                if source_amount <= 0.0 || (total_debit - source_amount).abs() >= 0.005 {
                    return Err("凭证金额与业务来源金额不一致".to_string());
                }
            }
        }
        _ => return Err("业务凭证来源类型和标识必须同时提供".to_string()),
    }

    // Validate account codes exist and are detail (leaf) accounts
    for (i, entry) in input.entries.iter().enumerate() {
        let code_info: Option<(i32,)> =
            sqlx::query_as("SELECT is_detail FROM account_codes WHERE code = ? AND company_id = ?")
                .bind(&entry.account_code)
                .bind(&input.company_id)
                .fetch_optional(db.pool())
                .await
                .map_err(|e| format!("Database error: {}", e))?;

        match code_info {
            None => return Err(format!("科目编码 {} 不存在", entry.account_code)),
            Some((0,)) => {
                return Err(format!(
                    "第{}行: 科目 {} 是汇总科目，不能直接使用",
                    i + 1,
                    entry.account_code
                ));
            }
            _ => {}
        }
    }

    // Voucher number: use provided or auto-generate
    let (voucher_number, sequence_num) = if let Some(ref vn) = input.voucher_number {
        // Extract sequence number from user-provided number (e.g., "记字第005号" → 5)
        let seq = vn
            .trim_end_matches('号')
            .split('第')
            .next_back()
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(1);
        (vn.clone(), seq)
    } else {
        // Auto-number: get next sequence for this period + voucher word
        let last_seq: Option<(Option<i32>,)> = sqlx::query_as(
            "SELECT MAX(sequence_num) FROM vouchers WHERE period_id = ? AND voucher_word_id = ? AND company_id = ?",
        )
        .bind(&input.period_id)
        .bind(&input.voucher_word_id)
        .bind(&input.company_id)
        .fetch_optional(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

        let seq = match last_seq {
            Some((Some(n),)) => n + 1,
            _ => 1,
        };
        (format!("{}字第{:03}号", word_name, seq), seq)
    };

    let id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &input.company_id, &input.period_id, "新增凭证")
        .await?;

    if input.business_source_kind.as_deref() == Some("account_transfer") {
        super::account_transfers::validate_voucher_source(
            &mut tx,
            &input.company_id,
            input.business_source_id.as_deref().unwrap_or(""),
            &suggestion_period,
            total_debit,
        )
        .await?;
    }
    if input.business_source_kind.as_deref() == Some("document_record") {
        super::document_records::validate_voucher_source(
            &mut tx,
            &input.company_id,
            input.business_source_id.as_deref().unwrap_or(""),
            &suggestion_period,
            total_debit,
        )
        .await?;
    }

    if input.business_source_kind.as_deref() == Some("business_order") {
        super::business_orders::validate_voucher_source(
            &mut tx,
            &input.company_id,
            input.business_source_id.as_deref().unwrap_or(""),
            &suggestion_period,
            total_debit,
        )
        .await?;
    }

    if input.business_source_kind.as_deref() == Some("cost_carryover") {
        super::cost_carryover_records::validate_voucher_source(
            &mut tx,
            &input.company_id,
            input.business_source_id.as_deref().unwrap_or(""),
            &suggestion_period,
            &input.voucher_date,
            &input.entries,
        )
        .await?;
    }

    sqlx::query(
        r#"
        INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num,
            voucher_date, summary, attachment_count, status, total_debit, total_credit, version,
            created_by, created_at, reference_number)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, 1, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(&input.company_id)
    .bind(&input.period_id)
    .bind(&input.voucher_word_id)
    .bind(&voucher_number)
    .bind(sequence_num)
    .bind(&input.voucher_date)
    .bind(&input.summary)
    .bind(input.attachment_count.unwrap_or(0))
    .bind(total_debit)
    .bind(total_credit)
    .bind(&actor)
    .bind(&now)
    .bind(&input.reference_number)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to create voucher: {}", e))?;

    // Insert entries
    for (line_num, entry) in input.entries.iter().enumerate() {
        super::currency_amounts::ensure_foreign_currency(
            entry.currency_id.as_deref(),
            &input.company_id,
            &mut tx,
        )
        .await?;
        let entry_id = uuid::Uuid::new_v4().to_string();
        // Build full hierarchical account name for display
        let display_name =
            build_full_account_name(&entry.account_code, &input.company_id, &mut tx).await;
        sqlx::query(
            r#"
            INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name,
                direction, amount, summary, auxiliary_type, auxiliary_id, doc_number,
                quantity, unit_price, unit, currency_id, exchange_rate, original_amount)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&entry_id)
        .bind(&id)
        .bind(line_num as i32 + 1)
        .bind(&entry.account_code)
        .bind(&display_name)
        .bind(&entry.direction)
        .bind(entry.amount)
        .bind(&entry.summary)
        .bind(&entry.auxiliary_type)
        .bind(&entry.auxiliary_id)
        .bind(&entry.doc_number)
        .bind(entry.quantity)
        .bind(entry.unit_price)
        .bind(&entry.unit)
        .bind(&entry.currency_id)
        .bind(entry.exchange_rate)
        .bind(entry.original_amount)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to create voucher entry: {}", e))?;

        // Insert auxiliary accounting links if provided
        if let Some(ref aux_items) = entry.auxiliary_items {
            for aux in aux_items {
                let aux_id = uuid::Uuid::new_v4().to_string();
                sqlx::query(
                    "INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES (?, ?, ?, ?)",
                )
                .bind(&aux_id)
                .bind(&entry_id)
                .bind(&aux.auxiliary_category_id)
                .bind(&aux.auxiliary_item_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("Failed to create entry auxiliary: {}", e))?;
            }
        }
    }

    if let Some(ai_suggestion_id) = input.ai_suggestion_id.as_deref() {
        let linked = sqlx::query(
            r#"
            UPDATE automation_jobs
            SET
                generated_voucher_id = ?,
                generated_voucher_number = ?,
                status = 'completed',
                updated_at = datetime('now')
            WHERE id = ?
              AND company_id = ?
              AND period = ?
              AND job_type = 'voucher_suggestion'
              AND status = 'confirmed'
              AND generated_voucher_id IS NULL
            "#,
        )
        .bind(&id)
        .bind(&voucher_number)
        .bind(ai_suggestion_id)
        .bind(&input.company_id)
        .bind(&suggestion_period)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to link AI voucher suggestion: {}", e))?;

        if linked.rows_affected() != 1 {
            return Err("AI 凭证建议不存在、未确认、账期不匹配或已关联其他凭证".to_string());
        }
    }

    if let Some(bank_transaction_id) = input.bank_transaction_id.as_deref() {
        let linked = sqlx::query(
            r#"
            UPDATE bank_transactions
            SET voucher_id = ?, voucher_number = ?, status = '已生成凭证',
                match_result = ?, updated_at = datetime('now')
            WHERE id = ? AND company_id = ? AND period = ? AND voucher_id IS NULL
            "#,
        )
        .bind(&id)
        .bind(&voucher_number)
        .bind(format!("已关联凭证 {}", voucher_number))
        .bind(bank_transaction_id)
        .bind(&input.company_id)
        .bind(&suggestion_period)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to link bank transaction: {}", e))?;
        if linked.rows_affected() != 1 {
            return Err("银行流水不存在、账期不匹配或已关联其他凭证".to_string());
        }
    }

    if let (Some(kind), Some(source_id)) = (
        input.business_source_kind.as_deref(),
        input.business_source_id.as_deref(),
    ) {
        let linked = match kind {
            "depreciation_batch" => {
                let linked = sqlx::query(
                    r#"UPDATE depreciation_batches
                       SET voucher_id = ?, voucher_number = ?, status = '已生成凭证',
                           updated_at = datetime('now')
                       WHERE company_id = ? AND period = ? AND voucher_id IS NULL
                         AND status = '待复核'"#,
                )
                .bind(&id)
                .bind(&voucher_number)
                .bind(&input.company_id)
                .bind(&suggestion_period)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("Failed to link depreciation batch source: {}", e))?;
                if linked.rows_affected() != 1 {
                    return Err("折旧批次不存在、未复核或已关联其他凭证".to_string());
                }
                let line_result = sqlx::query(
                    r#"UPDATE fixed_asset_depreciation_lines
                       SET voucher_id = ?, status = '已生成凭证', updated_at = datetime('now')
                       WHERE company_id = ? AND period = ? AND voucher_id IS NULL
                         AND status = '待复核'"#,
                )
                .bind(&id)
                .bind(&input.company_id)
                .bind(&suggestion_period)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("Failed to link depreciation lines: {}", e))?;
                if line_result.rows_affected() == 0 {
                    return Err("折旧批次缺少可关联的明细".to_string());
                }
                linked
            }
            "payroll_batch" => sqlx::query(
                "UPDATE payroll_records SET voucher_id = ?, voucher_number = ?, status = '已生成凭证', updated_at = datetime('now') WHERE company_id = ? AND period = ? AND voucher_id IS NULL AND status != '已生成凭证'",
            )
            .bind(&id)
            .bind(&voucher_number)
            .bind(&input.company_id)
            .bind(&suggestion_period)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to link payroll batch source: {}", e))?,
            "social_security_batch" => sqlx::query(
                "UPDATE social_security_records SET voucher_id = ?, voucher_number = ?, status = '已生成凭证', updated_at = datetime('now') WHERE company_id = ? AND period = ? AND voucher_id IS NULL AND status != '已生成凭证'",
            )
            .bind(&id)
            .bind(&voucher_number)
            .bind(&input.company_id)
            .bind(&suggestion_period)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to link social security batch source: {}", e))?,
            "document_record" => sqlx::query(
                "UPDATE document_records SET voucher_id = ?, voucher_number = ?, status = '已生成凭证', updated_at = datetime('now') WHERE id = ? AND company_id = ? AND period = ? AND voucher_id IS NULL AND status != '已生成凭证'",
            )
            .bind(&id)
            .bind(&voucher_number)
            .bind(source_id)
            .bind(&input.company_id)
            .bind(&suggestion_period)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to link document source: {}", e))?,
            "business_order" => sqlx::query(
                "UPDATE business_orders SET voucher_id = ?, voucher_number = ?, status = '已生成凭证', updated_at = datetime('now') WHERE id = ? AND company_id = ? AND period = ? AND voucher_id IS NULL AND status != '已生成凭证'",
            )
            .bind(&id)
            .bind(&voucher_number)
            .bind(source_id)
            .bind(&input.company_id)
            .bind(&suggestion_period)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to link business order source: {}", e))?,
            "account_transfer" => sqlx::query(
                "UPDATE account_transfers SET voucher_id = ?, voucher_number = ?, status = '已生成凭证', updated_at = datetime('now') WHERE id = ? AND company_id = ? AND period = ? AND voucher_id IS NULL AND status != '已生成凭证'",
            )
            .bind(&id)
            .bind(&voucher_number)
            .bind(source_id)
            .bind(&input.company_id)
            .bind(&suggestion_period)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to link account transfer source: {}", e))?,
            "cost_carryover" => sqlx::query(
                "UPDATE cost_carryover_records SET voucher_id = ?, voucher_no = ?, status = '已生成凭证', updated_at = datetime('now') WHERE id = ? AND company_id = ? AND period = ? AND voucher_id IS NULL AND voucher_no IS NULL AND status != '已生成凭证'",
            )
            .bind(&id)
            .bind(&voucher_number)
            .bind(source_id)
            .bind(&input.company_id)
            .bind(&suggestion_period)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to link cost carryover source: {}", e))?,
            _ => return Err("不支持的业务凭证来源类型".to_string()),
        };
        let rows_affected = linked.rows_affected();
        let linked_ok = if kind == "payroll_batch" || kind == "social_security_batch" {
            rows_affected > 0
        } else {
            rows_affected == 1
        };
        if !linked_ok {
            return Err("业务来源不存在、账期不匹配或已关联其他凭证".to_string());
        }
    }

    // Audit log
    log_voucher_operation(&id, "create", None, Some(&id), Some(&actor), &mut tx).await?;

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    let voucher: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&input.company_id)
        .fetch_one(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    let entries = fetch_entries(&id, db.pool()).await?;

    log::info!("Voucher created: {} ({})", voucher_number, id);
    Ok(VoucherWithEntries { voucher, entries })
}

#[tauri::command]
pub async fn update_voucher(
    input: UpdateVoucherInput,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<VoucherWithEntries, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    log::info!("Updating voucher: {} for company: {}", input.id, company_id);

    let now = chrono::Utc::now().to_rfc3339();

    // Fetch existing voucher with company isolation
    let existing: Voucher =
        sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
            .bind(&input.id)
            .bind(&company_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?
            .ok_or_else(|| "凭证不存在或不属于当前公司".to_string())?;

    // Check period is open
    if existing.status != "draft" {
        return Err("只能修改草稿状态的凭证".to_string());
    }

    // Optimistic lock check
    if let Some(version) = input.version {
        if version != existing.version {
            return Err(format!(
                "凭证已被他人修改（版本号不匹配: 期望 {}, 实际 {}），请刷新后重试",
                existing.version, version
            ));
        }
    }

    // Check period status
    let period_status: Option<(String,)> =
        sqlx::query_as("SELECT status FROM accounting_periods WHERE id = ?")
            .bind(&existing.period_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    if let Some((status,)) = period_status {
        if status != "open" {
            return Err("该会计期间已结账，不能修改凭证".to_string());
        }
    }

    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &company_id, &existing.period_id, "修改凭证")
        .await?;
    revaluation::ensure_not_managed(&mut tx, &company_id, &input.id).await?;
    super::currency_attributions::ensure_unlinked(&mut tx, &company_id, &input.id).await?;

    // Capture before state for audit
    let before_data = serde_json::to_string(&existing).unwrap_or_default();

    // Update voucher fields
    let new_version = existing.version + 1;

    if let Some(ref voucher_date) = input.voucher_date {
        sqlx::query("UPDATE vouchers SET voucher_date = ?, version = ?, modified_by = ?, modified_at = ? WHERE id = ? AND company_id = ?")
            .bind(voucher_date)
            .bind(new_version)
            .bind(&actor)
            .bind(&now)
            .bind(&input.id)
            .bind(&company_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to update voucher date: {}", e))?;
    }

    if let Some(ref summary) = input.summary {
        sqlx::query("UPDATE vouchers SET summary = ?, version = ?, modified_by = ?, modified_at = ? WHERE id = ? AND company_id = ?")
            .bind(summary)
            .bind(new_version)
            .bind(&actor)
            .bind(&now)
            .bind(&input.id)
            .bind(&company_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to update summary: {}", e))?;
    }

    if let Some(attachment_count) = input.attachment_count {
        sqlx::query("UPDATE vouchers SET attachment_count = ?, version = ?, modified_by = ?, modified_at = ? WHERE id = ? AND company_id = ?")
            .bind(attachment_count)
            .bind(new_version)
            .bind(&actor)
            .bind(&now)
            .bind(&input.id)
            .bind(&company_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to update attachment count: {}", e))?;
    }

    if let Some(ref reference_number) = input.reference_number {
        sqlx::query("UPDATE vouchers SET reference_number = ?, version = ?, modified_by = ?, modified_at = ? WHERE id = ? AND company_id = ?")
            .bind(reference_number)
            .bind(new_version)
            .bind(&actor)
            .bind(&now)
            .bind(&input.id)
            .bind(&company_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to update reference number: {}", e))?;
    }

    // Update entries if provided
    if let Some(ref entries) = input.entries {
        let (total_debit, total_credit) = validate_entries(entries)?;

        // Validate account codes
        for (i, entry) in entries.iter().enumerate() {
            super::currency_amounts::ensure_foreign_currency(
                entry.currency_id.as_deref(),
                &company_id,
                &mut tx,
            )
            .await?;
            let code_info: Option<(i32,)> = sqlx::query_as(
                "SELECT is_detail FROM account_codes WHERE code = ? AND company_id = ?",
            )
            .bind(&entry.account_code)
            .bind(&existing.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| format!("Database error: {}", e))?;

            match code_info {
                None => return Err(format!("科目编码 {} 不存在", entry.account_code)),
                Some((0,)) => {
                    return Err(format!(
                        "第{}行: 科目 {} 是汇总科目，不能直接使用",
                        i + 1,
                        entry.account_code
                    ));
                }
                _ => {}
            }
        }

        // Delete existing entries
        sqlx::query("DELETE FROM voucher_entries WHERE voucher_id = ?")
            .bind(&input.id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to delete old entries: {}", e))?;

        // Insert new entries
        for (line_num, entry) in entries.iter().enumerate() {
            let entry_id = uuid::Uuid::new_v4().to_string();
            let display_name =
                build_full_account_name(&entry.account_code, &company_id, &mut tx).await;
            sqlx::query(
                r#"
                INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name,
                    direction, amount, summary, auxiliary_type, auxiliary_id, doc_number,
                    quantity, unit_price, unit, currency_id, exchange_rate, original_amount)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                "#,
            )
            .bind(&entry_id)
            .bind(&input.id)
            .bind(line_num as i32 + 1)
            .bind(&entry.account_code)
            .bind(&display_name)
            .bind(&entry.direction)
            .bind(entry.amount)
            .bind(&entry.summary)
            .bind(&entry.auxiliary_type)
            .bind(&entry.auxiliary_id)
            .bind(&entry.doc_number)
            .bind(entry.quantity)
            .bind(entry.unit_price)
            .bind(&entry.unit)
            .bind(&entry.currency_id)
            .bind(entry.exchange_rate)
            .bind(entry.original_amount)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to create entry: {}", e))?;

            if let Some(ref aux_items) = entry.auxiliary_items {
                for aux in aux_items {
                    let aux_id = uuid::Uuid::new_v4().to_string();
                    sqlx::query(
                        "INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES (?, ?, ?, ?)",
                    )
                    .bind(&aux_id)
                    .bind(&entry_id)
                    .bind(&aux.auxiliary_category_id)
                    .bind(&aux.auxiliary_item_id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| format!("Failed to create entry auxiliary: {}", e))?;
                }
            }
        }

        // Update totals and version
        sqlx::query(
            "UPDATE vouchers SET total_debit = ?, total_credit = ?, version = ?, modified_by = ?, modified_at = ? WHERE id = ? AND company_id = ?",
        )
        .bind(total_debit)
        .bind(total_credit)
        .bind(new_version)
        .bind(&actor)
        .bind(&now)
        .bind(&input.id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to update totals: {}", e))?;
    }

    // Audit log
    let after_voucher: Voucher =
        sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
            .bind(&input.id)
            .bind(&company_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| format!("Database error: {}", e))?;
    let after_data = serde_json::to_string(&after_voucher).unwrap_or_default();

    log_voucher_operation_raw(
        &input.id,
        "update",
        Some(&before_data),
        Some(&after_data),
        Some(&actor),
        &mut tx,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    let voucher: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&input.id)
        .bind(&company_id)
        .fetch_one(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    let entries = fetch_entries(&input.id, db.pool()).await?;

    log::info!("Voucher updated: {}", input.id);
    Ok(VoucherWithEntries { voucher, entries })
}

#[tauri::command]
pub async fn delete_voucher(
    id: String,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    log::info!("Soft-deleting voucher: {} for company: {}", id, company_id);

    let actor = authenticated_actor(db.pool(), &auth_token).await?;

    let voucher: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .fetch_optional(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?
        .ok_or_else(|| "凭证不存在".to_string())?;

    if voucher.status != "draft" {
        return Err("只能删除草稿状态的凭证".to_string());
    }
    if voucher.is_deleted != 0 {
        return Err("凭证已在回收站中".to_string());
    }

    ensure_period_id_open(db.pool(), &company_id, &voucher.period_id, "删除凭证").await?;

    let now = chrono::Utc::now().to_rfc3339();
    let before_data = serde_json::to_string(&voucher).unwrap_or_default();
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &company_id, &voucher.period_id, "删除凭证")
        .await?;
    let managed = revaluation::prepare(
        &mut tx,
        &voucher,
        RevaluationAction::Cancel,
        &actor,
        &now,
        None,
    )
    .await?;
    super::currency_attributions::ensure_unlinked(&mut tx, &company_id, &id).await?;
    let affected = sqlx::query(
        "UPDATE vouchers SET is_deleted = 1, deleted_at = ?, modified_by = ?, modified_at = ? WHERE id = ? AND company_id = ? AND status = 'draft' AND is_deleted = 0",
    )
        .bind(&now)
        .bind(&actor)
        .bind(&now)
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to soft-delete voucher: {}", e))?;
    if affected.rows_affected() != 1 {
        return Err("凭证状态已变化，请刷新后重试".to_string());
    }

    let managed_seal = revaluation::finish(&mut tx, managed).await?;

    let updated: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("Database error: {}", e))?;
    let after_data = serde_json::to_string(&updated).unwrap_or_default();
    log_voucher_operation_raw(
        &id,
        "delete",
        Some(&before_data),
        Some(&after_data),
        Some(&actor),
        &mut tx,
    )
    .await?;
    log_operation_audit(
        &company_id,
        "删除凭证",
        Some(&voucher.voucher_number),
        "high",
        "草稿凭证移入回收站",
        &actor,
        &mut tx,
    )
    .await?;
    revaluation::verify_seal(&mut tx, managed_seal.as_ref()).await?;
    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    log::info!("Voucher soft-deleted: {}", id);
    Ok(())
}

#[tauri::command]
pub async fn get_deleted_vouchers(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<VoucherWithEntries>, String> {
    let vouchers: Vec<Voucher> = sqlx::query_as(
        "SELECT * FROM vouchers WHERE company_id = ? AND is_deleted = 1 ORDER BY deleted_at DESC, id DESC",
    )
    .bind(&company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    let mut result = Vec::with_capacity(vouchers.len());
    for voucher in vouchers {
        let entries = fetch_entries(&voucher.id, db.pool()).await?;
        result.push(VoucherWithEntries { voucher, entries });
    }
    Ok(result)
}

#[tauri::command]
pub async fn restore_voucher(
    id: String,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    log::info!("Restoring voucher: {} for company: {}", id, company_id);

    let actor = authenticated_actor(db.pool(), &auth_token).await?;

    let voucher: Voucher =
        sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ? AND is_deleted = 1")
            .bind(&id)
            .bind(&company_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?
            .ok_or_else(|| "凭证不存在或未被删除".to_string())?;

    ensure_period_id_open(db.pool(), &company_id, &voucher.period_id, "恢复凭证").await?;

    let now = chrono::Utc::now().to_rfc3339();
    let before_data = serde_json::to_string(&voucher).unwrap_or_default();
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &company_id, &voucher.period_id, "恢复凭证")
        .await?;
    revaluation::ensure_not_managed(&mut tx, &company_id, &id).await?;
    super::currency_attributions::ensure_unlinked(&mut tx, &company_id, &id).await?;
    let affected = sqlx::query(
        "UPDATE vouchers SET is_deleted = 0, deleted_at = NULL, modified_by = ?, modified_at = ? WHERE id = ? AND company_id = ? AND is_deleted = 1",
    )
        .bind(&actor)
        .bind(&now)
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to restore voucher: {}", e))?;
    if affected.rows_affected() != 1 {
        return Err("凭证状态已变化，请刷新后重试".to_string());
    }

    let updated: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("Database error: {}", e))?;
    let after_data = serde_json::to_string(&updated).unwrap_or_default();
    log_voucher_operation_raw(
        &id,
        "restore",
        Some(&before_data),
        Some(&after_data),
        Some(&actor),
        &mut tx,
    )
    .await?;
    log_operation_audit(
        &company_id,
        "恢复凭证",
        Some(&voucher.voucher_number),
        "high",
        "从回收站恢复草稿凭证",
        &actor,
        &mut tx,
    )
    .await?;
    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    log::info!("Voucher restored: {}", id);
    Ok(())
}

#[tauri::command]
pub async fn permanent_delete_voucher(
    id: String,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    log::info!(
        "Permanently deleting voucher: {} for company: {}",
        id,
        company_id
    );

    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    let voucher: Voucher =
        sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ? AND is_deleted = 1")
            .bind(&id)
            .bind(&company_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?
            .ok_or_else(|| "只能永久删除已在回收站的凭证".to_string())?;

    ensure_period_id_open(db.pool(), &company_id, &voucher.period_id, "永久删除凭证").await?;

    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &company_id, &voucher.period_id, "永久删除凭证")
        .await?;
    revaluation::ensure_not_managed(&mut tx, &company_id, &id).await?;
    super::currency_attributions::ensure_unlinked(&mut tx, &company_id, &id).await?;

    sqlx::query(
        "UPDATE automation_jobs SET generated_voucher_id = NULL, generated_voucher_number = NULL, status = 'confirmed', updated_at = datetime('now') WHERE generated_voucher_id = ? AND company_id = ?",
    )
    .bind(&id)
    .bind(&company_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to unlink AI voucher suggestion: {}", e))?;

    sqlx::query(
        "UPDATE bank_transactions SET voucher_id = NULL, voucher_number = NULL, status = '待处理', match_result = NULL, updated_at = datetime('now') WHERE voucher_id = ? AND company_id = ?",
    )
    .bind(&id)
    .bind(&company_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to unlink bank transaction: {}", e))?;

    sqlx::query("UPDATE document_records SET voucher_id = NULL, voucher_number = NULL, status = '待审核', updated_at = datetime('now') WHERE voucher_id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to unlink document source: {}", e))?;

    sqlx::query("UPDATE business_orders SET voucher_id = NULL, voucher_number = NULL, status = '待确认', updated_at = datetime('now') WHERE voucher_id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to unlink business order source: {}", e))?;

    sqlx::query("UPDATE account_transfers SET voucher_id = NULL, voucher_number = NULL, status = '待确认', updated_at = datetime('now') WHERE voucher_id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to unlink account transfer source: {}", e))?;

    sqlx::query("UPDATE cost_carryover_records SET voucher_id = NULL, voucher_no = NULL, status = '待确认', updated_at = datetime('now') WHERE voucher_id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to unlink cost carryover source: {}", e))?;

    sqlx::query("UPDATE payroll_records SET voucher_id = NULL, voucher_number = NULL, status = '待确认', updated_at = datetime('now') WHERE voucher_id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to unlink payroll batch source: {}", e))?;

    sqlx::query("UPDATE social_security_records SET voucher_id = NULL, voucher_number = NULL, status = '待确认', updated_at = datetime('now') WHERE voucher_id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to unlink social security batch source: {}", e))?;

    sqlx::query("UPDATE depreciation_batches SET voucher_id = NULL, voucher_number = NULL, status = '待复核', updated_at = datetime('now') WHERE voucher_id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to unlink depreciation batch source: {}", e))?;

    sqlx::query("UPDATE fixed_asset_depreciation_lines SET voucher_id = NULL, status = '待复核', updated_at = datetime('now') WHERE voucher_id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to unlink depreciation lines: {}", e))?;

    log_operation_audit(
        &company_id,
        "永久删除凭证",
        Some(&voucher.voucher_number),
        "critical",
        "永久删除回收站凭证及其分录、辅助核算和标签关联",
        &actor,
        &mut tx,
    )
    .await?;

    sqlx::query(
        "DELETE FROM voucher_entry_auxiliaries WHERE entry_id IN (SELECT id FROM voucher_entries WHERE voucher_id = ?)",
    )
    .bind(&id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to delete voucher entry auxiliaries: {}", e))?;

    sqlx::query("DELETE FROM voucher_tags WHERE voucher_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to delete voucher tags: {}", e))?;

    sqlx::query("DELETE FROM voucher_logs WHERE voucher_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to delete voucher logs: {}", e))?;

    sqlx::query("DELETE FROM voucher_entries WHERE voucher_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to delete voucher entries: {}", e))?;

    sqlx::query("DELETE FROM vouchers WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to delete voucher: {}", e))?;

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    log::info!("Voucher permanently deleted: {}", id);
    Ok(())
}

#[tauri::command]
pub async fn approve_voucher(
    id: String,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Voucher, String> {
    log::info!("Approving voucher: {} for company: {}", id, company_id);

    let voucher: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .fetch_optional(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?
        .ok_or_else(|| "凭证不存在或不属于当前公司".to_string())?;

    if voucher.status != "draft" {
        return Err("只能审核草稿状态的凭证".to_string());
    }

    let approved_by = authenticated_actor(db.pool(), &auth_token).await?;
    let now = chrono::Utc::now().to_rfc3339();

    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &company_id, &voucher.period_id, "审核凭证")
        .await?;

    let managed = revaluation::prepare(
        &mut tx,
        &voucher,
        RevaluationAction::Approve,
        &approved_by,
        &now,
        None,
    )
    .await?;

    validate_saved_currency_entries(&id, &company_id, &mut tx).await?;

    let before_data = serde_json::to_string(&voucher).unwrap_or_default();

    sqlx::query(
        "UPDATE vouchers SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND company_id = ?",
    )
    .bind(&approved_by)
    .bind(&now)
    .bind(&id)
    .bind(&company_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to approve voucher: {}", e))?;

    // Update account balances for all entries
    update_balances_on_approve(&id, &voucher.period_id, &mut tx).await?;

    let managed_seal = revaluation::finish(&mut tx, managed).await?;

    // Audit log
    let updated: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("Database error: {}", e))?;
    let after_data = serde_json::to_string(&updated).unwrap_or_default();
    log_voucher_operation_raw(
        &id,
        "approve",
        Some(&before_data),
        Some(&after_data),
        Some(&approved_by),
        &mut tx,
    )
    .await?;
    revaluation::verify_seal(&mut tx, managed_seal.as_ref()).await?;

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    let result: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .fetch_one(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    log::info!("Voucher approved: {}", id);
    Ok(result)
}

#[tauri::command]
pub async fn reverse_approve_voucher(
    id: String,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Voucher, String> {
    log::info!(
        "Reversing approval for voucher: {} for company: {}",
        id,
        company_id
    );

    let voucher: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .fetch_optional(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?
        .ok_or_else(|| "凭证不存在".to_string())?;

    if voucher.status != "approved" {
        return Err("只能反审核已审核的凭证".to_string());
    }

    // Check period is still open
    let period_status: Option<(String,)> =
        sqlx::query_as("SELECT status FROM accounting_periods WHERE id = ?")
            .bind(&voucher.period_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    if let Some((status,)) = period_status {
        if status != "open" {
            return Err("该会计期间已结账，不能反审核凭证".to_string());
        }
    }

    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &company_id, &voucher.period_id, "反审核凭证")
        .await?;
    let now = chrono::Utc::now().to_rfc3339();
    let managed = revaluation::prepare(
        &mut tx,
        &voucher,
        RevaluationAction::Unapprove,
        &actor,
        &now,
        None,
    )
    .await?;
    super::currency_attributions::ensure_unlinked(&mut tx, &company_id, &id).await?;

    let before_data = serde_json::to_string(&voucher).unwrap_or_default();

    sqlx::query("UPDATE vouchers SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to reverse approval: {}", e))?;

    // Reverse account balances
    update_balances_on_reverse_approve(&id, &voucher.period_id, &mut tx).await?;

    let managed_seal = revaluation::finish(&mut tx, managed).await?;

    let updated: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("Database error: {}", e))?;
    let after_data = serde_json::to_string(&updated).unwrap_or_default();
    log_voucher_operation_raw(
        &id,
        "reverse_approve",
        Some(&before_data),
        Some(&after_data),
        Some(&actor),
        &mut tx,
    )
    .await?;
    revaluation::verify_seal(&mut tx, managed_seal.as_ref()).await?;

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    let result: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&id)
        .bind(&company_id)
        .fetch_one(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    log::info!("Voucher approval reversed: {}", id);
    Ok(result)
}

#[tauri::command]
pub async fn reverse_voucher(
    id: String,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Voucher, String> {
    log::info!(
        "Reversing voucher (红冲): {} for company: {}",
        id,
        company_id
    );

    let original: Voucher =
        sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
            .bind(&id)
            .bind(&company_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?
            .ok_or_else(|| "凭证不存在或不属于当前公司".to_string())?;

    if original.status == "reversed" {
        return Err("凭证已红冲，不能重复操作".to_string());
    }
    if original.status == "draft" {
        return Err("草稿凭证无需红冲，可直接删除".to_string());
    }
    if original.status != "approved" || original.is_deleted != 0 {
        return Err("只能红冲已审核且未删除的凭证".into());
    }

    // Check period is open for the reversal
    let period_status: Option<(String,)> =
        sqlx::query_as("SELECT status FROM accounting_periods WHERE id = ?")
            .bind(&original.period_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    if let Some((status,)) = period_status {
        if status != "open" {
            return Err("该会计期间已结账，不能红冲凭证".to_string());
        }
    }

    let reversed_by = authenticated_actor(db.pool(), &auth_token).await?;
    let entries: Vec<VoucherEntry> = fetch_entries(&id, db.pool()).await?;

    // Auto-number for reversal
    let last_seq: Option<(Option<i32>,)> = sqlx::query_as(
        "SELECT MAX(sequence_num) FROM vouchers WHERE period_id = ? AND voucher_word_id = ?",
    )
    .bind(&original.period_id)
    .bind(&original.voucher_word_id)
    .fetch_optional(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    let sequence_num = match last_seq {
        Some((Some(n),)) => n + 1,
        _ => 1,
    };

    // Get word name for voucher number
    let word_name: (String,) = sqlx::query_as("SELECT word_name FROM voucher_words WHERE id = ?")
        .bind(&original.voucher_word_id)
        .fetch_one(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    let reversal_id = uuid::Uuid::new_v4().to_string();
    let reversal_number = format!("{}字第{:03}号", word_name.0, sequence_num);
    let now = chrono::Utc::now().to_rfc3339();

    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &company_id, &original.period_id, "红冲凭证")
        .await?;
    let actual: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id=? AND company_id=?")
        .bind(&id)
        .bind(&company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if serde_json::to_value(&actual).map_err(|e| e.to_string())?
        != serde_json::to_value(&original).map_err(|e| e.to_string())?
        || actual.status != "approved"
        || actual.is_deleted != 0
    {
        return Err("原凭证已变化或已红冲，请刷新核对".into());
    }
    let managed = revaluation::prepare(
        &mut tx,
        &actual,
        RevaluationAction::Reverse,
        &reversed_by,
        &now,
        Some(&reversal_id),
    )
    .await?;

    // Preserve the accounting side and negate amounts so red reversals cancel turnover too.
    sqlx::query(
        r#"
        INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num,
            voucher_date, summary, attachment_count, status, total_debit, total_credit, version,
            created_by, created_at, approved_by, approved_at, reference_number, reversal_of_id, is_system)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, 1, ?, ?, ?, ?, ?, ?, 1)
        "#,
    )
    .bind(&reversal_id)
    .bind(&original.company_id)
    .bind(&original.period_id)
    .bind(&original.voucher_word_id)
    .bind(&reversal_number)
    .bind(sequence_num)
    .bind(&original.voucher_date)
    .bind(format!("红冲凭证: {}", original.voucher_number))
    .bind(0)
    .bind(-original.total_debit)
    .bind(-original.total_credit)
    .bind(&reversed_by)
    .bind(&now)
    .bind(&reversed_by)
    .bind(&now)
    .bind(&original.reference_number)
    .bind(&id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to create reversal: {}", e))?;

    // Keep auxiliary dimensions and source references unchanged.
    let mut reversal_entries = Vec::new();
    for entry in &entries {
        let entry_id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            r#"
            INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name,
                direction, amount, summary, auxiliary_type, auxiliary_id, doc_number,
                quantity, unit_price, unit, currency_id, exchange_rate, original_amount)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&entry_id)
        .bind(&reversal_id)
        .bind(entry.line_num)
        .bind(&entry.account_code)
        .bind(&entry.account_name)
        .bind(&entry.direction)
        .bind(-entry.amount)
        .bind(&entry.summary)
        .bind(&entry.auxiliary_type)
        .bind(&entry.auxiliary_id)
        .bind(&entry.doc_number)
        .bind(entry.quantity)
        .bind(entry.unit_price)
        .bind(&entry.unit)
        .bind(&entry.currency_id)
        .bind(entry.exchange_rate)
        .bind(entry.original_amount.map(|amount| -amount))
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to create reversal entry: {}", e))?;

        for auxiliary in &entry.auxiliary_items {
            sqlx::query(
                "INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES (?, ?, ?, ?)",
            )
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(&entry_id)
            .bind(&auxiliary.auxiliary_category_id)
            .bind(&auxiliary.auxiliary_item_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to copy reversal entry auxiliary: {}", e))?;
        }
        reversal_entries.push((entry.id.clone(), entry_id));
    }
    if managed.is_none() {
        for (source, reversal) in reversal_entries {
            super::currency_attributions::copy_reversal(
                &mut tx,
                &company_id,
                &source,
                &reversal,
                &reversed_by,
            )
            .await?;
        }
    }

    copy_voucher_tag_links(&id, &reversal_id, &company_id, &mut tx).await?;

    // Mark original as reversed
    let marked=sqlx::query(
        "UPDATE vouchers SET status = 'reversed', reversed_by = ?, reversed_at = ? WHERE id = ? AND company_id = ? AND status='approved' AND is_deleted=0 AND version=?",
    )
    .bind(&reversed_by)
    .bind(&now)
    .bind(&id)
    .bind(&company_id)
    .bind(original.version)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to mark original as reversed: {}", e))?;
    if marked.rows_affected() != 1 {
        return Err("原凭证已变化或已红冲，红冲已回滚".into());
    }

    // Update balances for the reversal voucher (it's auto-approved)
    update_balances_on_approve(&reversal_id, &original.period_id, &mut tx).await?;

    let managed_seal = revaluation::finish(&mut tx, managed).await?;

    // Audit log
    log_voucher_operation_raw(
        &id,
        "reverse",
        None,
        Some(&reversal_id),
        Some(&reversed_by),
        &mut tx,
    )
    .await?;
    revaluation::verify_seal(&mut tx, managed_seal.as_ref()).await?;

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    let result: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&reversal_id)
        .bind(&company_id)
        .fetch_one(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    log::info!("Voucher reversed: {} -> {}", id, reversal_id);
    Ok(result)
}

#[tauri::command]
pub async fn copy_voucher(
    id: String,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<VoucherWithEntries, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    log::info!("Copying voucher: {} for company: {}", id, company_id);

    let original: Voucher =
        sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
            .bind(&id)
            .bind(&company_id)
            .fetch_one(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    ensure_period_id_open(db.pool(), &company_id, &original.period_id, "复制凭证").await?;

    let entries: Vec<VoucherEntry> = fetch_entries(&id, db.pool()).await?;

    // Auto-number
    let last_seq: Option<(Option<i32>,)> = sqlx::query_as(
        "SELECT MAX(sequence_num) FROM vouchers WHERE period_id = ? AND voucher_word_id = ?",
    )
    .bind(&original.period_id)
    .bind(&original.voucher_word_id)
    .fetch_optional(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    let sequence_num = match last_seq {
        Some((Some(n),)) => n + 1,
        _ => 1,
    };

    let word_name: (String,) = sqlx::query_as("SELECT word_name FROM voucher_words WHERE id = ?")
        .bind(&original.voucher_word_id)
        .fetch_one(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    let copy_id = uuid::Uuid::new_v4().to_string();
    let copy_number = format!("{}字第{:03}号", word_name.0, sequence_num);
    let now = chrono::Utc::now().to_rfc3339();

    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &company_id, &original.period_id, "复制凭证")
        .await?;
    revaluation::ensure_not_managed(&mut tx, &company_id, &id).await?;

    sqlx::query(
        r#"
        INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num,
            voucher_date, summary, attachment_count, status, total_debit, total_credit, version, created_by, created_at, reference_number)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, 1, ?, ?, ?)
        "#,
    )
    .bind(&copy_id)
    .bind(&original.company_id)
    .bind(&original.period_id)
    .bind(&original.voucher_word_id)
    .bind(&copy_number)
    .bind(sequence_num)
    .bind(&original.voucher_date)
    .bind(&original.summary)
    .bind(original.attachment_count)
    .bind(original.total_debit)
    .bind(original.total_credit)
    .bind(&actor)
    .bind(&now)
    .bind(&original.reference_number)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to copy voucher: {}", e))?;

    for entry in &entries {
        let entry_id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            r#"
            INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name,
                direction, amount, summary, auxiliary_type, auxiliary_id, doc_number,
                quantity, unit_price, unit, currency_id, exchange_rate, original_amount)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&entry_id)
        .bind(&copy_id)
        .bind(entry.line_num)
        .bind(&entry.account_code)
        .bind(&entry.account_name)
        .bind(&entry.direction)
        .bind(entry.amount)
        .bind(&entry.summary)
        .bind(&entry.auxiliary_type)
        .bind(&entry.auxiliary_id)
        .bind(&entry.doc_number)
        .bind(entry.quantity)
        .bind(entry.unit_price)
        .bind(&entry.unit)
        .bind(&entry.currency_id)
        .bind(entry.exchange_rate)
        .bind(entry.original_amount)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to copy entry: {}", e))?;

        for auxiliary in &entry.auxiliary_items {
            sqlx::query(
                "INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES (?, ?, ?, ?)",
            )
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(&entry_id)
            .bind(&auxiliary.auxiliary_category_id)
            .bind(&auxiliary.auxiliary_item_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to copy entry auxiliary: {}", e))?;
        }
    }

    copy_voucher_tag_links(&id, &copy_id, &company_id, &mut tx).await?;

    log_voucher_operation_raw(
        &id,
        "copy",
        Some(&id),
        Some(&copy_id),
        Some(&actor),
        &mut tx,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    let voucher: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
        .bind(&copy_id)
        .bind(&company_id)
        .fetch_one(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    let copied_entries = fetch_entries(&copy_id, db.pool()).await?;

    log::info!("Voucher copied: {} -> {}", id, copy_id);
    Ok(VoucherWithEntries {
        voucher,
        entries: copied_entries,
    })
}

#[tauri::command]
pub async fn get_voucher_entries(
    voucher_id: String,
    db: State<'_, Database>,
) -> Result<Vec<VoucherEntry>, String> {
    log::info!("Fetching entries for voucher: {}", voucher_id);
    fetch_entries(&voucher_id, db.pool()).await
}

#[tauri::command]
pub async fn reorganize_voucher_numbers(
    period_id: String,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    log::info!(
        "Reorganizing voucher numbers for period: {} company: {}",
        period_id,
        company_id
    );

    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    ensure_period_id_open(db.pool(), &company_id, &period_id, "整理凭证号").await?;

    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    ensure_period_id_open_on_connection(&mut tx, &company_id, &period_id, "整理凭证号").await?;
    let mut changed_count = 0usize;

    // Get all voucher words for this period
    let words: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT DISTINCT vw.id, vw.word_name
        FROM voucher_words vw
        INNER JOIN vouchers v ON v.voucher_word_id = vw.id
        WHERE v.period_id = ? AND v.company_id = ?
        ORDER BY vw.word_code
        "#,
    )
    .bind(&period_id)
    .bind(&company_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    for (word_id, word_name) in words {
        let vouchers: Vec<Voucher> = sqlx::query_as(
            "SELECT * FROM vouchers WHERE period_id = ? AND voucher_word_id = ? AND company_id = ? AND (is_deleted = 0 OR is_deleted IS NULL) ORDER BY voucher_date, created_at, id",
        )
        .bind(&period_id)
        .bind(&word_id)
        .bind(&company_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(|e| format!("Database error: {}", e))?;

        for (idx, voucher) in vouchers.iter().enumerate() {
            let seq = idx as i32 + 1;
            let new_number = format!("{}字第{:03}号", word_name, seq);
            if voucher.voucher_number == new_number && voucher.sequence_num == seq {
                continue;
            }
            sqlx::query(
                "UPDATE vouchers SET voucher_number = ?, sequence_num = ?, modified_by = ?, modified_at = ? WHERE id = ? AND company_id = ?",
            )
                .bind(&new_number)
                .bind(seq)
                .bind(&actor)
                .bind(chrono::Utc::now().to_rfc3339())
                .bind(&voucher.id)
                .bind(&company_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("Failed to renumber: {}", e))?;

            let before_data = serde_json::json!({
                "voucher_number": voucher.voucher_number,
                "sequence_num": voucher.sequence_num,
            })
            .to_string();
            let after_data = serde_json::json!({
                "voucher_number": new_number,
                "sequence_num": seq,
            })
            .to_string();
            log_voucher_operation_raw(
                &voucher.id,
                "renumber",
                Some(&before_data),
                Some(&after_data),
                Some(&actor),
                &mut tx,
            )
            .await?;
            changed_count += 1;
        }
    }

    log_operation_audit(
        &company_id,
        "整理凭证号",
        Some(&period_id),
        "high",
        &format!("按凭证字和日期连续重排，共调整{}张凭证", changed_count),
        &actor,
        &mut tx,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    log::info!("Voucher numbers reorganized for period: {}", period_id);
    Ok(())
}

#[tauri::command]
pub async fn batch_approve_vouchers(
    ids: Vec<String>,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    log::info!(
        "Batch approving {} vouchers for company: {}",
        ids.len(),
        company_id
    );

    let approved_by = authenticated_actor(db.pool(), &auth_token).await?;
    let now = chrono::Utc::now().to_rfc3339();

    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;

    for id in &ids {
        let voucher: Option<Voucher> =
            sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
                .bind(id)
                .bind(&company_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| format!("Database error: {}", e))?;

        if let Some(v) = voucher {
            if v.status != "draft" {
                continue;
            }

            ensure_period_id_open_on_connection(&mut tx, &company_id, &v.period_id, "批量审核凭证")
                .await?;
            let managed = revaluation::prepare(
                &mut tx,
                &v,
                RevaluationAction::Approve,
                &approved_by,
                &now,
                None,
            )
            .await?;
            validate_saved_currency_entries(id, &company_id, &mut tx).await?;

            sqlx::query(
                "UPDATE vouchers SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND company_id = ?",
            )
            .bind(&approved_by)
            .bind(&now)
            .bind(id)
            .bind(&company_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| format!("Failed to approve voucher {}: {}", id, e))?;

            update_balances_on_approve(id, &v.period_id, &mut tx).await?;

            let managed_seal = revaluation::finish(&mut tx, managed).await?;

            let updated: Voucher =
                sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
                    .bind(id)
                    .bind(&company_id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(|e| format!("Database error: {}", e))?;
            let before_data = serde_json::to_string(&v).unwrap_or_default();
            let after_data = serde_json::to_string(&updated).unwrap_or_default();
            log_voucher_operation_raw(
                id,
                "approve",
                Some(&before_data),
                Some(&after_data),
                Some(&approved_by),
                &mut tx,
            )
            .await?;
            revaluation::verify_seal(&mut tx, managed_seal.as_ref()).await?;
        }
    }

    revaluation::verify_batch(&mut tx, &company_id, &ids).await?;
    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    log::info!("Batch approval completed");
    Ok(())
}

#[tauri::command]
pub async fn batch_reverse_approve_vouchers(
    ids: Vec<String>,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    log::info!(
        "Batch reversing approval for {} vouchers for company: {}",
        ids.len(),
        company_id
    );

    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;

    for id in &ids {
        let voucher: Option<Voucher> =
            sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
                .bind(id)
                .bind(&company_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| format!("Database error: {}", e))?;

        if let Some(v) = voucher {
            if v.status != "approved" {
                continue;
            }

            ensure_period_id_open_on_connection(
                &mut tx,
                &company_id,
                &v.period_id,
                "批量反审核凭证",
            )
            .await?;
            let now = chrono::Utc::now().to_rfc3339();
            let managed = revaluation::prepare(
                &mut tx,
                &v,
                RevaluationAction::Unapprove,
                &actor,
                &now,
                None,
            )
            .await?;
            super::currency_attributions::ensure_unlinked(&mut tx, &company_id, id).await?;

            sqlx::query("UPDATE vouchers SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = ? AND company_id = ?")
                .bind(id)
                .bind(&company_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("Failed to reverse approve {}: {}", id, e))?;

            update_balances_on_reverse_approve(id, &v.period_id, &mut tx).await?;

            let managed_seal = revaluation::finish(&mut tx, managed).await?;

            let updated: Voucher =
                sqlx::query_as("SELECT * FROM vouchers WHERE id = ? AND company_id = ?")
                    .bind(id)
                    .bind(&company_id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(|e| format!("Database error: {}", e))?;
            let before_data = serde_json::to_string(&v).unwrap_or_default();
            let after_data = serde_json::to_string(&updated).unwrap_or_default();
            log_voucher_operation_raw(
                id,
                "reverse_approve",
                Some(&before_data),
                Some(&after_data),
                Some(&actor),
                &mut tx,
            )
            .await?;
            revaluation::verify_seal(&mut tx, managed_seal.as_ref()).await?;
        }
    }

    revaluation::verify_batch(&mut tx, &company_id, &ids).await?;
    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    log::info!("Batch reverse approval completed");
    Ok(())
}

#[tauri::command]
pub async fn add_voucher_annotation(
    voucher_id: String,
    company_id: String,
    content: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<VoucherLog, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    let content = content.trim();
    if content.is_empty() {
        return Err("批注内容不能为空".to_string());
    }
    if content.chars().count() > 500 {
        return Err("批注内容不能超过 500 个字符".to_string());
    }

    let voucher: Option<(String,)> =
        sqlx::query_as("SELECT id FROM vouchers WHERE id = ? AND company_id = ?")
            .bind(&voucher_id)
            .bind(&company_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;
    if voucher.is_none() {
        return Err("凭证不存在或不属于当前公司".to_string());
    }

    let id = uuid::Uuid::new_v4().to_string();
    let created_at = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO voucher_logs (id, voucher_id, operation_type, after_data, operator_id, created_at) VALUES (?, ?, 'ANNOTATION', ?, ?, ?)",
    )
    .bind(&id)
    .bind(&voucher_id)
    .bind(content)
    .bind(&actor)
    .bind(&created_at)
    .execute(db.pool())
    .await
    .map_err(|e| format!("保存凭证批注失败: {}", e))?;

    Ok(VoucherLog {
        id,
        voucher_id,
        operation_type: "ANNOTATION".to_string(),
        before_data: None,
        after_data: Some(content.to_string()),
        operator_id: Some(actor),
        created_at,
    })
}

#[tauri::command]
pub async fn get_voucher_logs(
    voucher_id: String,
    db: State<'_, Database>,
) -> Result<Vec<VoucherLog>, String> {
    log::info!("Fetching logs for voucher: {}", voucher_id);

    let logs: Vec<VoucherLog> =
        sqlx::query_as("SELECT * FROM voucher_logs WHERE voucher_id = ? ORDER BY created_at DESC")
            .bind(&voucher_id)
            .fetch_all(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    Ok(logs)
}

#[tauri::command]
pub async fn suggest_summary(
    account_code: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<String>, String> {
    let summaries: Vec<(String,)> = sqlx::query_as(
        r#"
        SELECT DISTINCT ve.summary
        FROM voucher_entries ve
        INNER JOIN vouchers v ON v.id = ve.voucher_id
        WHERE ve.account_code = ? AND v.company_id = ? AND ve.summary IS NOT NULL AND ve.summary != ''
        GROUP BY ve.summary
        ORDER BY COUNT(*) DESC
        LIMIT 5
        "#,
    )
    .bind(&account_code)
    .bind(&company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    Ok(summaries.into_iter().map(|(s,)| s).collect())
}

// ==================== Helper functions ====================

/// Build the full hierarchical account name by walking up the parent chain.
/// E.g., for code 560203 with parents 5602→NULL, returns "管理费用_工资".
/// For code 22210102 with parents 222101→2221→NULL, returns "应交税费_应交增值税_销项税额".
async fn build_full_account_name(
    code: &str,
    company_id: &str,
    conn: &mut sqlx::SqliteConnection,
) -> String {
    let mut names: Vec<String> = Vec::new();
    let mut current_code = code.to_string();

    loop {
        let row: Option<(String, Option<String>)> = sqlx::query_as(
            "SELECT name, parent_code FROM account_codes WHERE code = ? AND company_id = ?",
        )
        .bind(&current_code)
        .bind(company_id)
        .fetch_optional(&mut *conn)
        .await
        .unwrap_or(None);

        match row {
            Some((name, parent)) => {
                names.push(name);
                match parent {
                    Some(p) if !p.is_empty() => current_code = p,
                    _ => break,
                }
            }
            None => {
                names.push(current_code.clone());
                break;
            }
        }
    }

    names.reverse();
    names.join("_")
}

async fn fetch_entries(
    voucher_id: &str,
    pool: &sqlx::Pool<sqlx::Sqlite>,
) -> Result<Vec<VoucherEntry>, String> {
    let mut entries: Vec<VoucherEntry> =
        sqlx::query_as("SELECT * FROM voucher_entries WHERE voucher_id = ? ORDER BY line_num")
            .bind(voucher_id)
            .fetch_all(pool)
            .await
            .map_err(|e| format!("Database error: {}", e))?;
    let auxiliary_rows: Vec<(String, String, String)> = sqlx::query_as(
        r#"
        SELECT vea.entry_id, vea.auxiliary_category_id, vea.auxiliary_item_id
        FROM voucher_entry_auxiliaries vea
        INNER JOIN voucher_entries ve ON ve.id = vea.entry_id
        WHERE ve.voucher_id = ?
        ORDER BY ve.line_num, vea.auxiliary_category_id
        "#,
    )
    .bind(voucher_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    for (entry_id, category_id, item_id) in auxiliary_rows {
        if let Some(entry) = entries.iter_mut().find(|entry| entry.id == entry_id) {
            entry
                .auxiliary_items
                .push(crate::db::VoucherEntryAuxiliaryValue {
                    auxiliary_category_id: category_id,
                    auxiliary_item_id: item_id,
                });
        }
    }
    Ok(entries)
}

async fn copy_voucher_tag_links(
    source_voucher_id: &str,
    target_voucher_id: &str,
    company_id: &str,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    sqlx::query(
        r#"
        INSERT INTO voucher_tags (voucher_id, tag_id, company_id)
        SELECT ?, tag_id, company_id FROM voucher_tags
        WHERE voucher_id = ? AND company_id = ?
        "#,
    )
    .bind(target_voucher_id)
    .bind(source_voucher_id)
    .bind(company_id)
    .execute(&mut **tx)
    .await
    .map_err(|error| format!("Failed to copy voucher tags: {}", error))?;

    sqlx::query(
        "UPDATE business_tags SET usage_count = (SELECT COUNT(*) FROM invoice_tags WHERE tag_id = business_tags.id) + (SELECT COUNT(*) FROM voucher_tags WHERE tag_id = business_tags.id) + (SELECT COUNT(*) FROM bank_transaction_tags WHERE tag_id = business_tags.id), updated_at = datetime('now') WHERE company_id = ?",
    )
    .bind(company_id)
    .execute(&mut **tx)
    .await
    .map_err(|error| format!("Failed to refresh business tag usage: {}", error))?;

    Ok(())
}

async fn validate_saved_currency_entries(
    id: &str,
    company_id: &str,
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), String> {
    let entries: Vec<VoucherEntry> =
        sqlx::query_as("SELECT * FROM voucher_entries WHERE voucher_id=? ORDER BY line_num")
            .bind(id)
            .fetch_all(&mut *connection)
            .await
            .map_err(|error| error.to_string())?;
    for entry in &entries {
        super::currency_amounts::validate_currency_amount(
            entry.currency_id.as_deref(),
            entry.original_amount,
            entry.exchange_rate,
            entry.amount,
        )?;
        super::currency_amounts::ensure_foreign_currency(
            entry.currency_id.as_deref(),
            company_id,
            connection,
        )
        .await?;
    }
    let totals = voucher_amount_totals(entries.iter().map(|e| (e.direction.as_str(), e.amount)))?;
    let header: (f64, f64) =
        sqlx::query_as("SELECT total_debit,total_credit FROM vouchers WHERE id=? AND company_id=?")
            .bind(id)
            .bind(company_id)
            .fetch_one(&mut *connection)
            .await
            .map_err(|e| e.to_string())?;
    if super::currency_opening::cents(header.0)? != super::currency_opening::cents(totals.0)?
        || super::currency_opening::cents(header.1)? != super::currency_opening::cents(totals.1)?
    {
        return Err("凭证表头与分录金额不一致，请重新保存草稿并核对".into());
    }
    Ok(())
}

fn voucher_amount_totals<'a>(
    entries: impl Iterator<Item = (&'a str, f64)>,
) -> Result<(f64, f64), String> {
    let mut debit = num_bigint::BigInt::from(0);
    let mut credit = num_bigint::BigInt::from(0);
    let mut count = 0;
    for (i, (direction, amount)) in entries.enumerate() {
        count += 1;
        if !amount.is_finite() || amount == 0.0 {
            return Err(format!(
                "第{}行: 金额必须为有限非零数值，红字使用负数",
                i + 1
            ));
        }
        let units =
            super::currency_opening::cents(amount).map_err(|e| format!("第{}行: {e}", i + 1))?;
        match direction {
            "debit" => debit += units,
            "credit" => credit += units,
            _ => return Err(format!("第{}行: 方向必须是 debit 或 credit", i + 1)),
        }
    }
    if count < 2 {
        return Err("凭证至少需要两条分录".into());
    }
    if debit != credit {
        return Err("借贷不平衡，请按本币两位金额逐笔核对".into());
    }
    Ok((
        super::currency_amounts::base_value(&debit)?,
        super::currency_amounts::base_value(&credit)?,
    ))
}
fn validate_entries(entries: &[CreateVoucherEntryInput]) -> Result<(f64, f64), String> {
    for (i, entry) in entries.iter().enumerate() {
        super::currency_amounts::validate_currency_amount(
            entry.currency_id.as_deref(),
            entry.original_amount,
            entry.exchange_rate,
            entry.amount,
        )
        .map_err(|error| format!("第{}行: {error}", i + 1))?;
    }
    voucher_amount_totals(entries.iter().map(|e| (e.direction.as_str(), e.amount)))
}

async fn validate_voucher_date(
    voucher_date: &str,
    period_id: &str,
    pool: &sqlx::Pool<sqlx::Sqlite>,
) -> Result<(), String> {
    // Validate date format
    if voucher_date.len() != 10 {
        return Err("日期格式错误，请使用 YYYY-MM-DD 格式".to_string());
    }

    let parts: Vec<&str> = voucher_date.split('-').collect();
    if parts.len() != 3 {
        return Err("日期格式错误".to_string());
    }

    let year: i32 = parts[0].parse().unwrap_or(0);
    let month: i32 = parts[1].parse().unwrap_or(0);
    let day: i32 = parts[2].parse().unwrap_or(0);

    if !(2000..=2100).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return Err("日期数值超出合理范围".to_string());
    }

    // Check date falls within the period
    let period: Option<(String, String)> =
        sqlx::query_as("SELECT start_date, end_date FROM accounting_periods WHERE id = ?")
            .bind(period_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    if let Some((start_date, end_date)) = period {
        if voucher_date < start_date.as_str() || voucher_date > end_date.as_str() {
            return Err(format!(
                "凭证日期 {} 不在会计期间范围内 ({} ~ {})",
                voucher_date, start_date, end_date
            ));
        }
    }

    Ok(())
}

async fn update_balances_on_approve(
    voucher_id: &str,
    period_id: &str,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    let entries: Vec<VoucherEntry> =
        sqlx::query_as("SELECT * FROM voucher_entries WHERE voucher_id = ? ORDER BY line_num")
            .bind(voucher_id)
            .fetch_all(&mut **tx)
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    for entry in &entries {
        super::currency_opening::cents(entry.amount)?;
        if !matches!(entry.direction.as_str(), "debit" | "credit") {
            return Err("过账来源借贷方向无效".into());
        }
        // Ensure account_balances row exists
        let exists: Option<(String,)> = sqlx::query_as(
            "SELECT id FROM account_balances WHERE period_id = ? AND account_code = ?",
        )
        .bind(period_id)
        .bind(&entry.account_code)
        .fetch_optional(&mut **tx)
        .await
        .map_err(|e| format!("Database error: {}", e))?;

        if exists.is_none() {
            let balance_id = uuid::Uuid::new_v4().to_string();
            // Get opening from previous period or initial balances
            let opening_debit: f64 = 0.0;
            let opening_credit: f64 = 0.0;

            sqlx::query(
                r#"
                INSERT INTO account_balances (id, period_id, account_code, opening_debit, opening_credit,
                    period_debit, period_credit, closing_debit, closing_credit)
                VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)
                "#,
            )
            .bind(&balance_id)
            .bind(period_id)
            .bind(&entry.account_code)
            .bind(opening_debit)
            .bind(opening_credit)
            .bind(opening_debit)
            .bind(opening_credit)
            .execute(&mut **tx)
            .await
            .map_err(|e| format!("Failed to create balance row: {}", e))?;
        }

        // Update period debit/credit, then derive a single-sided net closing
        // balance and carry it through every later period for this account.
        if entry.direction == "debit" {
            sqlx::query(
                "UPDATE account_balances SET period_debit = ROUND(period_debit + ?, 2) WHERE period_id = ? AND account_code = ?",
            )
            .bind(entry.amount)
            .bind(period_id)
            .bind(&entry.account_code)
            .execute(&mut **tx)
            .await
            .map_err(|e| format!("Failed to update balance: {}", e))?;
        } else {
            sqlx::query(
                "UPDATE account_balances SET period_credit = ROUND(period_credit + ?, 2) WHERE period_id = ? AND account_code = ?",
            )
            .bind(entry.amount)
            .bind(period_id)
            .bind(&entry.account_code)
            .execute(&mut **tx)
            .await
            .map_err(|e| format!("Failed to update balance: {}", e))?;
        }
        recompute_account_closing_balance(period_id, &entry.account_code, tx).await?;
    }

    Ok(())
}

async fn update_balances_on_reverse_approve(
    voucher_id: &str,
    period_id: &str,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    let entries: Vec<VoucherEntry> =
        sqlx::query_as("SELECT * FROM voucher_entries WHERE voucher_id = ? ORDER BY line_num")
            .bind(voucher_id)
            .fetch_all(&mut **tx)
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    for entry in &entries {
        super::currency_opening::cents(entry.amount)?;
        if !matches!(entry.direction.as_str(), "debit" | "credit") {
            return Err("反审核来源借贷方向无效".into());
        }
        if entry.direction == "debit" {
            sqlx::query(
                "UPDATE account_balances SET period_debit = ROUND(period_debit - ?, 2) WHERE period_id = ? AND account_code = ?",
            )
            .bind(entry.amount)
            .bind(period_id)
            .bind(&entry.account_code)
            .execute(&mut **tx)
            .await
            .map_err(|e| format!("Failed to reverse balance: {}", e))?;
        } else {
            sqlx::query(
                "UPDATE account_balances SET period_credit = ROUND(period_credit - ?, 2) WHERE period_id = ? AND account_code = ?",
            )
            .bind(entry.amount)
            .bind(period_id)
            .bind(&entry.account_code)
            .execute(&mut **tx)
            .await
            .map_err(|e| format!("Failed to reverse balance: {}", e))?;
        }
        recompute_account_closing_balance(period_id, &entry.account_code, tx).await?;
    }

    Ok(())
}

async fn normalize_account_balance_row(
    period_id: &str,
    account_code: &str,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    sqlx::query(
        r#"UPDATE account_balances
           SET closing_debit = CASE
                 WHEN ROUND(opening_debit - opening_credit + period_debit - period_credit, 2) > 0
                 THEN ROUND(opening_debit - opening_credit + period_debit - period_credit, 2)
                 ELSE 0
               END,
               closing_credit = CASE
                 WHEN ROUND(opening_debit - opening_credit + period_debit - period_credit, 2) < 0
                 THEN -ROUND(opening_debit - opening_credit + period_debit - period_credit, 2)
                 ELSE 0
               END,
               updated_at = datetime('now')
           WHERE period_id = ? AND account_code = ?"#,
    )
    .bind(period_id)
    .bind(account_code)
    .execute(&mut **tx)
    .await
    .map_err(|e| format!("Failed to normalize account balance: {}", e))?;
    Ok(())
}

pub(crate) async fn recompute_account_closing_balance(
    period_id: &str,
    account_code: &str,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    normalize_account_balance_row(period_id, account_code, tx).await?;

    let (company_id, period_year, period_month): (String, i32, i32) = sqlx::query_as(
        "SELECT company_id, period_year, period_month FROM accounting_periods WHERE id = ?",
    )
    .bind(period_id)
    .fetch_one(&mut **tx)
    .await
    .map_err(|e| format!("Failed to load balance period: {}", e))?;
    let mut previous: (f64, f64) = sqlx::query_as(
        "SELECT closing_debit, closing_credit FROM account_balances WHERE period_id = ? AND account_code = ?",
    )
    .bind(period_id)
    .bind(account_code)
    .fetch_one(&mut **tx)
    .await
    .map_err(|e| format!("Failed to load closing balance: {}", e))?;
    let future_periods: Vec<String> = sqlx::query_scalar(
        r#"SELECT id FROM accounting_periods
           WHERE company_id = ?
             AND (period_year > ? OR (period_year = ? AND period_month > ?))
           ORDER BY period_year, period_month"#,
    )
    .bind(&company_id)
    .bind(period_year)
    .bind(period_year)
    .bind(period_month)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| format!("Failed to load later periods: {}", e))?;

    for future_period_id in future_periods {
        sqlx::query(
            r#"INSERT OR IGNORE INTO account_balances
               (id, period_id, account_code, opening_debit, opening_credit,
                period_debit, period_credit, closing_debit, closing_credit)
               VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)"#,
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(&future_period_id)
        .bind(account_code)
        .bind(previous.0)
        .bind(previous.1)
        .bind(previous.0)
        .bind(previous.1)
        .execute(&mut **tx)
        .await
        .map_err(|e| format!("Failed to create later balance: {}", e))?;
        sqlx::query(
            "UPDATE account_balances SET opening_debit = ?, opening_credit = ? WHERE period_id = ? AND account_code = ?",
        )
        .bind(previous.0)
        .bind(previous.1)
        .bind(&future_period_id)
        .bind(account_code)
        .execute(&mut **tx)
        .await
        .map_err(|e| format!("Failed to carry balance forward: {}", e))?;
        normalize_account_balance_row(&future_period_id, account_code, tx).await?;
        previous = sqlx::query_as(
            "SELECT closing_debit, closing_credit FROM account_balances WHERE period_id = ? AND account_code = ?",
        )
        .bind(&future_period_id)
        .bind(account_code)
        .fetch_one(&mut **tx)
        .await
        .map_err(|e| format!("Failed to load carried balance: {}", e))?;
    }

    Ok(())
}

async fn log_voucher_operation(
    voucher_id: &str,
    operation_type: &str,
    before_data: Option<&str>,
    after_data: Option<&str>,
    operator_id: Option<&str>,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    let log_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO voucher_logs (id, voucher_id, operation_type, before_data, after_data, operator_id) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&log_id)
    .bind(voucher_id)
    .bind(operation_type)
    .bind(before_data)
    .bind(after_data)
    .bind(operator_id)
    .execute(&mut **tx)
    .await
    .map_err(|e| format!("Failed to write audit log: {}", e))?;
    Ok(())
}

async fn log_operation_audit(
    company_id: &str,
    action: &str,
    object_ref: Option<&str>,
    risk_level: &str,
    detail: &str,
    actor: &str,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    sqlx::query(
        r#"INSERT INTO operation_audit_logs
           (id, company_id, module_name, action, object_ref, risk_level, result, detail, operator)
           VALUES (?, ?, '会计凭证', ?, ?, ?, 'success', ?, ?)"#,
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(company_id)
    .bind(action)
    .bind(object_ref)
    .bind(risk_level)
    .bind(detail)
    .bind(actor)
    .execute(&mut **tx)
    .await
    .map_err(|error| format!("Failed to write operation audit log: {error}"))?;
    Ok(())
}

async fn log_voucher_operation_raw(
    voucher_id: &str,
    operation_type: &str,
    before_data: Option<&str>,
    after_data: Option<&str>,
    operator_id: Option<&str>,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    log_voucher_operation(
        voucher_id,
        operation_type,
        before_data,
        after_data,
        operator_id,
        tx,
    )
    .await
}

#[tauri::command]
pub async fn get_next_voucher_number(
    period_id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<String, String> {
    let last_seq: Option<(Option<i32>,)> = sqlx::query_as(
        "SELECT MAX(sequence_num) FROM vouchers WHERE period_id = ? AND company_id = ?",
    )
    .bind(&period_id)
    .bind(&company_id)
    .fetch_optional(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    let seq = match last_seq {
        Some((Some(n),)) => n + 1,
        _ => 1,
    };

    Ok(format!("记字第{:03}号", seq))
}

#[derive(Debug, Deserialize)]
pub struct ImportVoucherInput {
    pub voucher_date: String,
    pub summary: String,
    pub entries: Vec<ImportEntryInput>,
}

#[derive(Debug, Deserialize)]
pub struct ImportEntryInput {
    pub account_code: String,
    pub account_name: Option<String>,
    pub account_full_name: Option<String>,
    pub direction: String,
    pub amount: f64,
    pub currency_id: Option<String>,
    pub original_amount: Option<f64>,
    pub exchange_rate: Option<f64>,
    pub summary: String,
}

#[derive(Debug, Serialize)]
pub struct ImportResult {
    pub success: usize,
    pub errors: Vec<String>,
    pub voucher_ids: Vec<String>,
    pub auto_created_accounts: usize,
    pub auto_created_periods: usize,
}

#[tauri::command]
pub async fn download_voucher_template() -> Result<String, String> {
    use rust_xlsxwriter::*;

    let mut workbook = Workbook::new();
    let sheet = workbook.add_worksheet();

    let headers = [
        "日期(YYYY-MM-DD)",
        "摘要",
        "科目编码",
        "方向(debit/credit)",
        "金额",
        "分录摘要",
    ];
    for (col, h) in headers.iter().enumerate() {
        sheet
            .write_string(0, col as u16, *h)
            .map_err(|e| format!("{}", e))?;
    }

    sheet
        .set_column_width(0, 18)
        .map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(1, 30)
        .map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(2, 15)
        .map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(3, 14)
        .map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(4, 15)
        .map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(5, 30)
        .map_err(|e| format!("{}", e))?;

    let path = std::env::temp_dir().join("voucher_import_template.xlsx");
    workbook
        .save(&path)
        .map_err(|e| format!("Failed to save template: {}", e))?;

    Ok(path.to_string_lossy().to_string())
}

/// Resolve or create an accounting period for the given company + year + month.
/// Returns the period_id. Also updates the company's enable_year/enable_month
/// if the period is earlier than the current setting.
async fn resolve_period_for_date(
    company_id: &str,
    year: i32,
    month: i32,
    tx: &mut sqlx::SqliteConnection,
) -> Result<String, String> {
    // Check if period already exists
    let existing: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM accounting_periods WHERE company_id = ? AND period_year = ? AND period_month = ?",
    )
    .bind(company_id)
    .bind(year)
    .bind(month)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("查询期间失败: {}", e))?;

    if let Some((id,)) = existing {
        return Ok(id);
    }

    // Create the period
    let start_date = format!("{}-{:02}-01", year, month);
    let end_day = {
        let days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        let d = days[(month - 1) as usize];
        if month == 2 && (year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)) {
            29
        } else {
            d
        }
    };
    let end_date = format!("{}-{:02}-{}", year, month, end_day);
    let period_id = uuid::Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date, status) VALUES (?, ?, ?, ?, ?, ?, 'open')",
    )
    .bind(&period_id)
    .bind(company_id)
    .bind(year)
    .bind(month)
    .bind(&start_date)
    .bind(&end_date)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("创建期间{}-{}失败: {}", year, month, e))?;

    // Initialize account_balances for this new period
    let prev_period: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM accounting_periods WHERE company_id = ? AND (period_year < ? OR (period_year = ? AND period_month < ?)) ORDER BY period_year DESC, period_month DESC LIMIT 1",
    )
    .bind(company_id)
    .bind(year)
    .bind(year)
    .bind(month)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("查询上期失败: {}", e))?;

    let account_codes: Vec<(String,)> = sqlx::query_as(
        "SELECT code FROM account_codes WHERE company_id = ? AND is_enabled = 1 AND is_detail = 1",
    )
    .bind(company_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("查询科目失败: {}", e))?;

    for (code,) in &account_codes {
        let (opening_debit, opening_credit) = if let Some((ref prev_id,)) = prev_period {
            let prev_bal: (f64, f64) = sqlx::query_as(
                "SELECT closing_debit, closing_credit FROM account_balances WHERE period_id = ? AND account_code = ?",
            )
            .bind(prev_id)
            .bind(code)
            .fetch_optional(&mut *tx)
            .await
            .unwrap_or(None)
            .unwrap_or((0.0, 0.0));
            prev_bal
        } else {
            (0.0, 0.0)
        };

        sqlx::query(
            "INSERT OR IGNORE INTO account_balances (id, period_id, account_code, opening_debit, opening_credit, period_debit, period_credit, closing_debit, closing_credit) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(&period_id)
        .bind(code)
        .bind(opening_debit)
        .bind(opening_credit)
        .bind(opening_debit)
        .bind(opening_credit)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("初始化科目余额失败: {}", e))?;
    }

    // Update company's enable_year/enable_month if this period is earlier
    let current_enable: Option<(Option<i32>, Option<i32>)> =
        sqlx::query_as("SELECT enable_year, enable_month FROM companies WHERE id = ?")
            .bind(company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| format!("查询公司失败: {}", e))?;

    let should_update = match current_enable {
        Some((Some(ey), Some(em))) => year < ey || (year == ey && month < em),
        _ => true,
    };

    if should_update {
        sqlx::query(
            "UPDATE companies SET enable_year = ?, enable_month = ?, updated_at = datetime('now') WHERE id = ?",
        )
        .bind(year)
        .bind(month)
        .bind(company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("更新公司启用期间失败: {}", e))?;
    }

    Ok(period_id)
}

async fn ensure_import_period_open(
    period_id: &str,
    tx: &mut sqlx::SqliteConnection,
) -> Result<(), String> {
    let status: Option<(String,)> =
        sqlx::query_as("SELECT status FROM accounting_periods WHERE id = ?")
            .bind(period_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| format!("校验导入账期失败: {error}"))?;
    match status {
        Some((status,)) if status == "open" => Ok(()),
        Some(_) => Err("已结账期间不能导入凭证，请先反结账".to_string()),
        None => Err("导入账期不存在".to_string()),
    }
}

/// Extract year and month from a voucher_date string (e.g., "2026-03-15" → (2026, 3))
fn parse_year_month(date_str: &str) -> Result<(i32, i32), String> {
    let trimmed = date_str.trim();
    let normalized = trimmed.replace('/', "-");
    let parsed = chrono::NaiveDate::parse_from_str(&normalized, "%Y-%m-%d").or_else(|_| {
        let compact: String = trimmed
            .chars()
            .filter(|value| value.is_ascii_digit())
            .collect();
        chrono::NaiveDate::parse_from_str(&compact, "%Y%m%d")
    });
    let date = parsed.map_err(|_| format!("无法解析日期: {}", date_str))?;
    let year = chrono::Datelike::year(&date);
    if !(1900..=2100).contains(&year) {
        return Err(format!("年份超出允许范围: {}", year));
    }
    Ok((year, chrono::Datelike::month(&date) as i32))
}

#[tauri::command]
pub async fn import_vouchers(
    company_id: String,
    _period_id: Option<String>,
    voucher_word_id: String,
    vouchers: Vec<ImportVoucherInput>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<ImportResult, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    log::info!(
        "Importing {} vouchers for company {}",
        vouchers.len(),
        company_id
    );

    if vouchers.is_empty() {
        return Err("没有可导入的凭证".to_string());
    }
    if vouchers.len() > MAX_VOUCHER_IMPORT_VOUCHERS {
        return Err(format!(
            "单次最多导入 {} 张凭证",
            MAX_VOUCHER_IMPORT_VOUCHERS
        ));
    }

    let mut total_entries = 0usize;
    let mut minimum_period_index = i32::MAX;
    let mut maximum_period_index = i32::MIN;
    for (voucher_index, voucher) in vouchers.iter().enumerate() {
        let (year, month) = parse_year_month(&voucher.voucher_date)
            .map_err(|error| format!("第 {} 张凭证日期无效: {error}", voucher_index + 1))?;
        let period_index = year * 12 + month - 1;
        minimum_period_index = minimum_period_index.min(period_index);
        maximum_period_index = maximum_period_index.max(period_index);
        if voucher.entries.len() < 2
            || voucher.entries.len() > MAX_VOUCHER_IMPORT_ENTRIES_PER_VOUCHER
        {
            return Err(format!(
                "第 {} 张凭证分录数须为 2 至 {} 条",
                voucher_index + 1,
                MAX_VOUCHER_IMPORT_ENTRIES_PER_VOUCHER
            ));
        }
        total_entries = total_entries
            .checked_add(voucher.entries.len())
            .ok_or_else(|| "导入分录数量溢出".to_string())?;
        if total_entries > MAX_VOUCHER_IMPORT_ROWS {
            return Err(format!("单次最多导入 {} 条分录", MAX_VOUCHER_IMPORT_ROWS));
        }
        for (entry_index, entry) in voucher.entries.iter().enumerate() {
            super::currency_amounts::validate_currency_amount(
                entry.currency_id.as_deref(),
                entry.original_amount,
                entry.exchange_rate,
                entry.amount,
            )?;
            if entry.account_code.len() < 4
                || entry.account_code.len() > 32
                || !entry
                    .account_code
                    .chars()
                    .all(|value| value.is_ascii_digit())
            {
                return Err(format!(
                    "第 {} 张凭证第 {} 条分录科目编码无效",
                    voucher_index + 1,
                    entry_index + 1
                ));
            }
            if !matches!(entry.direction.as_str(), "debit" | "credit")
                || !entry.amount.is_finite()
                || entry.amount == 0.0
            {
                return Err(format!(
                    "第 {} 张凭证第 {} 条分录方向或金额无效",
                    voucher_index + 1,
                    entry_index + 1
                ));
            }
        }
    }
    if maximum_period_index - minimum_period_index + 1 > MAX_VOUCHER_IMPORT_PERIOD_SPAN_MONTHS {
        return Err(format!(
            "单次导入的账期跨度不能超过 {} 个月",
            MAX_VOUCHER_IMPORT_PERIOD_SPAN_MONTHS
        ));
    }

    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;

    for voucher in &vouchers {
        for entry in &voucher.entries {
            super::currency_amounts::ensure_foreign_currency(
                entry.currency_id.as_deref(),
                &company_id,
                &mut tx,
            )
            .await?;
        }
    }

    // Resolve voucher word — default to first word for the company if not specified
    let resolved_word_id: String = if voucher_word_id.is_empty() {
        let (id,): (String,) = sqlx::query_as(
            "SELECT id FROM voucher_words WHERE company_id = ? ORDER BY rowid LIMIT 1",
        )
        .bind(&company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("未找到凭证字(请先为该公司创建凭证字): {}", e))?;
        id
    } else {
        voucher_word_id.clone()
    };

    let word_name: (String,) =
        sqlx::query_as("SELECT word_name FROM voucher_words WHERE id = ? AND company_id = ?")
            .bind(&resolved_word_id)
            .bind(&company_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| format!("凭证字不存在: {}", e))?;

    // Cache for period_id lookup: (year, month) → period_id
    let mut period_cache: std::collections::HashMap<(i32, i32), String> =
        std::collections::HashMap::new();

    // Pre-scan all voucher dates to find the min/max range,
    // then create ALL periods in that range continuously (no gaps).
    // This ensures period continuity: Jan, Feb, Mar, Apr, May — not skip Mar.
    {
        let mut min_ym: Option<(i32, i32)> = None;
        let mut max_ym: Option<(i32, i32)> = None;
        for v in &vouchers {
            if let Ok((y, m)) = parse_year_month(&v.voucher_date) {
                match min_ym {
                    None => {
                        min_ym = Some((y, m));
                        max_ym = Some((y, m));
                    }
                    Some((my, mm)) => {
                        if y < my || (y == my && m < mm) {
                            min_ym = Some((y, m));
                        }
                        if y > my || (y == my && m > mm) {
                            max_ym = Some((y, m));
                        }
                    }
                }
                if let Some((cy, cm)) = max_ym {
                    if y > cy || (y == cy && m > cm) {
                        max_ym = Some((y, m));
                    }
                }
            }
        }

        if let (Some((min_y, min_m)), Some((max_y, max_m))) = (min_ym, max_ym) {
            // Walk through every month from min to max, creating missing periods
            let mut cur_y = min_y;
            let mut cur_m = min_m;
            loop {
                let pid = resolve_period_for_date(&company_id, cur_y, cur_m, &mut tx).await?;
                period_cache.insert((cur_y, cur_m), pid);

                if cur_y == max_y && cur_m == max_m {
                    break;
                }
                cur_m += 1;
                if cur_m > 12 {
                    cur_m = 1;
                    cur_y += 1;
                }
            }
        }
    }

    let mut success = 0usize;
    let mut errors: Vec<String> = Vec::new();
    let mut voucher_ids: Vec<String> = Vec::new();
    let mut total_auto_created_accounts = 0usize;
    let mut all_auto_created_codes: Vec<String> = Vec::new();

    for (idx, v) in vouchers.iter().enumerate() {
        // Validate
        let (total_debit, total_credit) =
            match voucher_amount_totals(v.entries.iter().map(|e| (e.direction.as_str(), e.amount)))
            {
                Ok(totals) => totals,
                Err(error) => {
                    errors.push(format!("第{}张凭证: {error}", idx + 1));
                    continue;
                }
            };

        // Auto-create missing account codes (with their parent chain)
        // Uses account_full_name (科目全称, underscore-separated path) to determine correct names
        // and hierarchy. Supports cross-standard account codes (e.g., import uses 5602 while
        // system seeds 6602 for 管理费用).
        let mut auto_created: Vec<String> = Vec::new();
        for e in &v.entries {
            let exists: Option<(String,)> =
                sqlx::query_as("SELECT code FROM account_codes WHERE code = ? AND company_id = ?")
                    .bind(&e.account_code)
                    .bind(&company_id)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(|err| format!("查询失败: {}", err))?;

            if exists.is_some() || auto_created.contains(&e.account_code) {
                continue;
            }

            let code = &e.account_code;
            let full_name = e.account_full_name.as_deref().unwrap_or("");

            // Parse the underscore-separated path from 科目全称
            // e.g., "应交税费_应交增值税_销项税额" → ["应交税费", "应交增值税", "销项税额"]
            // Each element corresponds to a level in the account hierarchy.
            let mut name_path: Vec<String> = if !full_name.is_empty() {
                full_name
                    .split('_')
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .collect()
            } else if let Some(an) = e.account_name.as_deref() {
                if !an.is_empty() && an != code {
                    vec![an.to_string()]
                } else {
                    vec![]
                }
            } else {
                vec![]
            };

            if name_path.is_empty() {
                // No name info provided — derive a default name from the deepest existing parent
                let parent_name: Option<String> = {
                    let mut sc = code.clone();
                    let mut found_name: Option<String> = None;
                    loop {
                        if sc.len() > 4 {
                            sc = sc[..sc.len() - 2].to_string();
                        } else if sc.len() > 1 {
                            sc = sc[..sc.len() - 1].to_string();
                        } else {
                            break;
                        }
                        let pn: Option<(String,)> = sqlx::query_as(
                            "SELECT name FROM account_codes WHERE code = ? AND company_id = ?",
                        )
                        .bind(&sc)
                        .bind(&company_id)
                        .fetch_optional(&mut *tx)
                        .await
                        .ok()
                        .flatten();
                        if let Some((n,)) = pn {
                            found_name = Some(n);
                            break;
                        }
                    }
                    found_name
                };
                let derived = parent_name.unwrap_or_else(|| code.clone());
                name_path = vec![derived];
            }

            // Determine account type from first digit of code
            let (account_type, normal_balance) = match code.chars().next() {
                Some('1') => ("asset", "debit"),
                Some('2') => ("liability", "credit"),
                Some('3') => ("equity", "credit"),
                Some('4') => ("cost", "debit"),
                Some('5') | Some('6') => ("expense", "debit"),
                _ => ("asset", "debit"),
            };

            // Strategy: find the deepest existing ancestor by code prefix.
            // For code "22210102":
            //   Try: 222101, 2221, 222, 22, 2
            // If none found, fall back to finding any top-level account of the same type.
            // Track HOW we found the parent to determine code generation strategy.
            let mut closest_parent_code: Option<String> = None;
            let mut closest_parent_level: i32 = 0;
            let mut found_by_code_prefix = false; // true = parent is actual ancestor by code

            {
                let mut search_code = code.clone();
                loop {
                    if search_code.len() > 4 {
                        search_code = search_code[..search_code.len() - 2].to_string();
                    } else if search_code.len() > 1 {
                        search_code = search_code[..search_code.len() - 1].to_string();
                    } else {
                        break;
                    }

                    let found: Option<(String, i32)> = sqlx::query_as(
                        "SELECT code, level FROM account_codes WHERE code = ? AND company_id = ?",
                    )
                    .bind(&search_code)
                    .bind(&company_id)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(|err| format!("查询失败: {}", err))?;

                    if let Some((f_code, f_level)) = found {
                        closest_parent_code = Some(f_code);
                        closest_parent_level = f_level;
                        found_by_code_prefix = true;
                        break;
                    }
                }
            }

            // If no parent found by code prefix, the code belongs to a different accounting standard.
            // We'll create the accounts as top-level entries (parent_code = NULL) since they
            // use a different code system. The name_path will define the hierarchy within the
            // new code system.
            // E.g., for code 560203 (管理费用_工资) in a system seeded with 6xxx codes:
            //   Create 5602 (管理费用, level 1, parent NULL)
            //   Create 560203 (工资, level 2, parent 5602)
            if closest_parent_code.is_none() {
                found_by_code_prefix = false;
                // Don't set a parent — will create as top-level hierarchy
            }

            // If still no parent, we cannot auto-create — skip this account
            // (closest_parent_code is None only when found_by_code_prefix is false AND
            //  no code-prefix parent was found — in this case, create as top-level)
            let parent_code_opt = closest_parent_code.clone();
            let parent_level_val = closest_parent_level;

            // Build the list of codes to create: (code, name, level, parent_code_for_this_level)
            // Build the list of codes to create: (code, name, level, parent_code_for_this_level)
            // parent_code = None means top-level account (parent_code column = NULL)
            let mut codes_to_create: Vec<(String, String, i32, Option<String>)> = Vec::new();

            if found_by_code_prefix {
                // Parent is a real ancestor by code prefix — derive intermediate codes
                // by appending remaining digits from the target code to the parent code.
                if let Some(ref p_code) = parent_code_opt {
                    let remaining_digits = &code[p_code.len()..];
                    let chars: Vec<char> = remaining_digits.chars().collect();
                    let mut current_prefix = p_code.clone();
                    let mut current_level = parent_level_val;

                    let mut i = 0;
                    while i < chars.len() {
                        let chunk_len = if i + 2 <= chars.len() {
                            2
                        } else {
                            chars.len() - i
                        };
                        let chunk: String = chars[i..i + chunk_len].iter().collect();
                        current_prefix = format!("{}{}", current_prefix, chunk);
                        current_level += 1;

                        let name_idx = (current_level as usize) - 1;
                        let name = if name_idx < name_path.len() {
                            name_path[name_idx].clone()
                        } else {
                            name_path.last().cloned().unwrap_or_else(|| code.clone())
                        };

                        let p_for_this = if codes_to_create.is_empty() {
                            Some(p_code.clone())
                        } else {
                            Some(codes_to_create.last().unwrap().0.clone())
                        };

                        codes_to_create.push((
                            current_prefix.clone(),
                            name,
                            current_level,
                            p_for_this,
                        ));
                        i += chunk_len;
                    }
                }
            } else {
                // No code-prefix parent found — the target code belongs to a different
                // accounting standard (e.g., 5xxx codes in a system seeded with 6xxx codes).
                // Create the hierarchy from the target code's own structure as top-level accounts.
                //
                // Code derivation from target code:
                //   4-digit prefix → level 1 (top-level, parent = NULL)
                //   6-digit prefix → level 2 (parent = 4-digit code)
                //   8-digit prefix → level 3 (parent = 6-digit code)
                //   etc.
                //
                // name_path[0] → level 1 name, name_path[1] → level 2 name, etc.
                //
                // Examples:
                //   560203, name_path=["管理费用","工资"] → create 5602(管理费用,L1,NULL), 560203(工资,L2,5602)
                //   3103, name_path=["本年利润"] → create 3103(本年利润,L1,NULL)
                //   540101, name_path=["主营业务成本",...] → create 5401(主营业务成本,L1,NULL), 540101(...,L2,5401)
                //   22210102, name_path=["应交税费","应交增值税","销项税额"] →
                //     create 2221(应交税费,L1,NULL), 222101(应交增值税,L2,2221), 22210102(销项税额,L3,222101)
                {
                    let full_code = code.clone();
                    let mut codes_derived: Vec<(String, i32)> = Vec::new();

                    if full_code.len() == 4 {
                        // 4-digit code is already a top-level account
                        codes_derived.push((full_code.clone(), 1));
                    } else {
                        // Derive hierarchy: 4-digit prefix = level 1, then +2 chars per level
                        let mut derived_code = full_code[..4].to_string();
                        let mut derived_level = 1i32;
                        codes_derived.push((derived_code.clone(), derived_level));
                        derived_level += 1;

                        let mut char_idx = 4;
                        while char_idx < full_code.len() {
                            let end = std::cmp::min(char_idx + 2, full_code.len());
                            derived_code = format!("{}{}", derived_code, &full_code[char_idx..end]);
                            codes_derived.push((derived_code.clone(), derived_level));
                            derived_level += 1;
                            char_idx = end;
                        }
                    }

                    // Map derived codes to names from name_path
                    for (di, (d_code, d_level)) in codes_derived.iter().enumerate() {
                        let name = if di < name_path.len() {
                            name_path[di].clone()
                        } else {
                            name_path.last().cloned().unwrap_or_else(|| d_code.clone())
                        };

                        let p_for_this: Option<String> = if di == 0 {
                            None // Top-level account, no parent
                        } else {
                            Some(codes_derived[di - 1].0.clone())
                        };

                        codes_to_create.push((d_code.clone(), name, *d_level, p_for_this));
                    }
                }
            }

            // Fallback: if nothing to create, create the target directly
            if codes_to_create.is_empty() {
                let name = name_path.last().cloned().unwrap_or_else(|| code.clone());
                codes_to_create.push((code.clone(), name, 1, None));
            }

            // Create each missing account in the chain
            for (c_code, c_name, c_level, c_parent) in &codes_to_create {
                let already: Option<(String,)> = sqlx::query_as(
                    "SELECT code FROM account_codes WHERE code = ? AND company_id = ?",
                )
                .bind(c_code)
                .bind(&company_id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|err| format!("查询失败: {}", err))?;

                if already.is_none() {
                    let is_detail = if c_code == code { 1 } else { 0 };
                    sqlx::query(
                        "INSERT INTO account_codes (code, company_id, name, account_type, normal_balance, level, parent_code, is_detail, is_enabled)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
                    )
                    .bind(c_code)
                    .bind(&company_id)
                    .bind(c_name)
                    .bind(account_type)
                    .bind(normal_balance)
                    .bind(c_level)
                    .bind(c_parent.as_deref()) // None → SQL NULL
                    .bind(is_detail)
                    .execute(&mut *tx)
                    .await
                    .map_err(|err| format!("自动创建科目{}失败: {}", c_code, err))?;

                    auto_created.push(c_code.clone());
                    if !all_auto_created_codes.contains(c_code) {
                        all_auto_created_codes.push(c_code.clone());
                    }
                    log::info!(
                        "Auto-created account: {} {} (level {}, type {})",
                        c_code,
                        c_name,
                        c_level,
                        account_type
                    );
                }
            }
        }

        total_auto_created_accounts = all_auto_created_codes.len();

        // Validate account codes again (catch any that couldn't be auto-created)
        let mut acct_errors = Vec::new();
        for (ei, e) in v.entries.iter().enumerate() {
            let exists: Option<(String,)> =
                sqlx::query_as("SELECT code FROM account_codes WHERE code = ? AND company_id = ?")
                    .bind(&e.account_code)
                    .bind(&company_id)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(|err| format!("查询失败: {}", err))?;

            if exists.is_none() {
                acct_errors.push(format!(
                    "分录{} 科目编码{}不存在(无法自动创建,未找到父级科目)",
                    ei + 1,
                    e.account_code
                ));
            }
        }
        if !acct_errors.is_empty() {
            errors.push(format!("第{}行凭证: {}", idx + 1, acct_errors.join("; ")));
            continue;
        }

        // Resolve period from voucher_date: auto-create if missing, update company enable period
        let resolved_period_id = match parse_year_month(&v.voucher_date) {
            Ok((year, month)) => {
                if let Some(pid) = period_cache.get(&(year, month)) {
                    pid.clone()
                } else {
                    let pid = resolve_period_for_date(&company_id, year, month, &mut tx).await?;
                    period_cache.insert((year, month), pid.clone());
                    pid
                }
            }
            Err(e) => {
                errors.push(format!("第{}行凭证日期解析失败: {}", idx + 1, e));
                continue;
            }
        };
        ensure_import_period_open(&resolved_period_id, &mut tx).await?;

        // Get current max sequence for this specific period
        let last_seq_in_period: Option<(Option<i32>,)> = sqlx::query_as(
            "SELECT MAX(sequence_num) FROM vouchers WHERE period_id = ? AND voucher_word_id = ?",
        )
        .bind(&resolved_period_id)
        .bind(&resolved_word_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| format!("Database error: {}", e))?;

        let seq_in_period = match last_seq_in_period {
            Some((Some(n),)) => n + 1,
            _ => 1,
        };

        let id = uuid::Uuid::new_v4().to_string();
        let voucher_number = format!("{}字第{:03}号", word_name.0, seq_in_period);
        let now = chrono::Utc::now().to_rfc3339();

        // Imported vouchers remain drafts until an authorized operator reviews and approves them.
        let insert_result = sqlx::query(
            "INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num,
                voucher_date, summary, attachment_count, status, total_debit, total_credit, version, created_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'draft', ?, ?, 1, ?, ?)",
        )
        .bind(&id)
        .bind(&company_id)
        .bind(&resolved_period_id)
        .bind(&resolved_word_id)
        .bind(&voucher_number)
        .bind(seq_in_period)
        .bind(&v.voucher_date)
        .bind(&v.summary)
        .bind(total_debit)
        .bind(total_credit)
        .bind(&actor)
        .bind(&now)
        .execute(&mut *tx)
        .await;

        if let Err(e) = insert_result {
            errors.push(format!("第{}行凭证入库失败: {}", idx + 1, e));
            continue;
        }

        let mut entry_failed = false;
        for (ei, e) in v.entries.iter().enumerate() {
            let entry_id = uuid::Uuid::new_v4().to_string();

            // Build the full hierarchical account name for display:
            // Use account_full_name (科目全称) if available, otherwise build from DB hierarchy.
            // Format: "管理费用_工资" or "应交税费_应交增值税_销项税额"
            let display_name = if let Some(ref full_name) = e.account_full_name {
                if !full_name.is_empty() {
                    full_name.clone()
                } else {
                    build_full_account_name(&e.account_code, &company_id, &mut tx).await
                }
            } else {
                build_full_account_name(&e.account_code, &company_id, &mut tx).await
            };

            let entry_result = sqlx::query(
                "INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name,
                    direction, amount, summary, auxiliary_type, auxiliary_id, doc_number,
                    quantity, unit_price, unit, currency_id, exchange_rate, original_amount)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?)",
            )
            .bind(&entry_id)
            .bind(&id)
            .bind(ei as i32 + 1)
            .bind(&e.account_code)
            .bind(&display_name)
            .bind(&e.direction)
            .bind(e.amount)
            .bind(&e.summary)
            .bind(&e.currency_id)
            .bind(e.exchange_rate)
            .bind(e.original_amount)
            .execute(&mut *tx)
            .await;

            if let Err(e) = entry_result {
                errors.push(format!("第{}行凭证分录{}入库失败: {}", idx + 1, ei + 1, e));
                entry_failed = true;
                break;
            }
        }

        if entry_failed {
            continue;
        }

        log_voucher_operation_raw(&id, "import", None, Some(&id), Some(&actor), &mut tx).await?;

        success += 1;
        voucher_ids.push(id);
    }

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    log::info!("Imported {}/{} vouchers", success, vouchers.len());
    let auto_created_periods = period_cache.len();
    Ok(ImportResult {
        success,
        errors,
        voucher_ids,
        auto_created_accounts: total_auto_created_accounts,
        auto_created_periods,
    })
}

#[tauri::command]
pub async fn delete_company_vouchers(
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<u64, String> {
    log::info!("Soft-deleting draft vouchers for company: {}", company_id);

    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;

    let vouchers: Vec<Voucher> = sqlx::query_as(
        r#"SELECT v.*
           FROM vouchers v
           INNER JOIN accounting_periods p ON p.id = v.period_id AND p.company_id = v.company_id
           WHERE v.company_id = ? AND v.status = 'draft'
             AND (v.is_deleted = 0 OR v.is_deleted IS NULL) AND p.status = 'open'"#,
    )
    .bind(&company_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    let now = chrono::Utc::now().to_rfc3339();
    let mut count = 0u64;
    for voucher in &vouchers {
        revaluation::ensure_not_managed(&mut tx, &company_id, &voucher.id).await?;
        super::currency_attributions::ensure_unlinked(&mut tx, &company_id, &voucher.id).await?;
        let before_data = serde_json::to_string(voucher).unwrap_or_default();
        let affected = sqlx::query(
            "UPDATE vouchers SET is_deleted = 1, deleted_at = ?, modified_by = ?, modified_at = ? WHERE id = ? AND company_id = ? AND status = 'draft' AND (is_deleted = 0 OR is_deleted IS NULL)",
        )
        .bind(&now)
        .bind(&actor)
        .bind(&now)
        .bind(&voucher.id)
        .bind(&company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to soft-delete voucher: {}", e))?;
        if affected.rows_affected() == 0 {
            continue;
        }

        let updated: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id = ?")
            .bind(&voucher.id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| format!("Database error: {}", e))?;
        let after_data = serde_json::to_string(&updated).unwrap_or_default();
        log_voucher_operation_raw(
            &voucher.id,
            "delete",
            Some(&before_data),
            Some(&after_data),
            Some(&actor),
            &mut tx,
        )
        .await?;
        count += 1;
    }

    log_operation_audit(
        &company_id,
        "批量删除草稿凭证",
        None,
        "critical",
        &format!("开放期间内共{}张草稿凭证移入回收站", count),
        &actor,
        &mut tx,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    log::info!(
        "Soft-deleted {} draft vouchers for company: {}",
        count,
        company_id
    );
    Ok(count)
}

#[tauri::command]
pub async fn export_vouchers_excel(
    company_id: String,
    period_id: Option<String>,
    db: State<'_, Database>,
) -> Result<String, String> {
    use rust_xlsxwriter::*;

    let vouchers: Vec<Voucher> = if let Some(ref pid) = period_id {
        sqlx::query_as(
            "SELECT * FROM vouchers WHERE company_id = ? AND period_id = ? ORDER BY voucher_date, sequence_num",
        )
        .bind(&company_id)
        .bind(pid)
        .fetch_all(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?
    } else {
        sqlx::query_as(
            "SELECT * FROM vouchers WHERE company_id = ? ORDER BY voucher_date, sequence_num",
        )
        .bind(&company_id)
        .fetch_all(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?
    };

    let mut workbook = Workbook::new();
    let sheet = workbook.add_worksheet();

    // Header
    let headers = [
        "日期",
        "凭证号",
        "摘要",
        "科目编码",
        "科目名称",
        "方向",
        "金额",
        "状态",
        "币种标识",
        "原币金额",
        "汇率",
    ];
    for (col, h) in headers.iter().enumerate() {
        sheet
            .write_string(0, col as u16, *h)
            .map_err(|e| format!("{}", e))?;
    }

    let mut row = 1u32;
    for v in &vouchers {
        let entries: Vec<VoucherEntry> =
            sqlx::query_as("SELECT * FROM voucher_entries WHERE voucher_id = ? ORDER BY line_num")
                .bind(&v.id)
                .fetch_all(db.pool())
                .await
                .map_err(|e| format!("Database error: {}", e))?;

        for e in &entries {
            sheet
                .write_string(row, 0, &v.voucher_date)
                .map_err(|e| format!("{}", e))?;
            sheet
                .write_string(row, 1, &v.voucher_number)
                .map_err(|e| format!("{}", e))?;
            sheet
                .write_string(row, 2, e.summary.as_deref().unwrap_or(""))
                .map_err(|e| format!("{}", e))?;
            sheet
                .write_string(row, 3, &e.account_code)
                .map_err(|e| format!("{}", e))?;
            sheet
                .write_string(row, 4, &e.account_name)
                .map_err(|e| format!("{}", e))?;
            sheet
                .write_string(row, 5, &e.direction)
                .map_err(|e| format!("{}", e))?;
            sheet
                .write_number(row, 6, e.amount)
                .map_err(|e| format!("{}", e))?;
            sheet
                .write_string(row, 7, &v.status)
                .map_err(|e| format!("{}", e))?;
            if let Some(currency) = &e.currency_id {
                sheet
                    .write_string(row, 8, currency)
                    .map_err(|e| e.to_string())?;
            }
            if let Some(original) = e.original_amount {
                sheet
                    .write_number(row, 9, original)
                    .map_err(|e| e.to_string())?;
            }
            if let Some(rate) = e.exchange_rate {
                sheet
                    .write_number(row, 10, rate)
                    .map_err(|e| e.to_string())?;
            }
            row += 1;
        }
    }

    // Set column widths
    sheet
        .set_column_width(0, 12)
        .map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(1, 18)
        .map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(2, 30)
        .map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(3, 15)
        .map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(4, 20)
        .map_err(|e| format!("{}", e))?;
    sheet.set_column_width(5, 8).map_err(|e| format!("{}", e))?;
    sheet
        .set_column_width(6, 15)
        .map_err(|e| format!("{}", e))?;
    sheet.set_column_width(7, 8).map_err(|e| format!("{}", e))?;

    let path = std::env::temp_dir().join(format!("vouchers_export_{}.xlsx", uuid::Uuid::new_v4()));
    workbook
        .save(&path)
        .map_err(|e| format!("Failed to save Excel: {}", e))?;

    Ok(path.to_string_lossy().to_string())
}

// ==================== Excel Parse (序时账) ====================

#[derive(Debug, Serialize, Deserialize)]
pub struct ParsedVoucherRow {
    pub row_index: usize,
    pub voucher_date: String,
    pub voucher_number: String,
    pub summary: String,
    pub account_code: String,
    pub account_name: String,
    pub account_full_name: String,
    pub direction: String,
    pub amount: f64,
    pub currency_id: Option<String>,
    pub original_amount: Option<f64>,
    pub exchange_rate: Option<f64>,
    pub errors: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ParseExcelResult {
    pub rows: Vec<ParsedVoucherRow>,
    pub total_rows: usize,
    pub error_count: usize,
    pub errors: Vec<String>,
}

/// Parse a 序时账 (chronological account) Excel file.
/// Supports two formats:
/// 1. Standard template: 日期 | 摘要 | 科目编码 | 方向 | 金额 | 分录摘要
/// 2. 序时账格式: 日期 | 凭证号/凭证字号 | 摘要 | 科目编码 | 科目名称 | 借方金额 | 贷方金额
///
/// Auto-detects the header row by scanning the first 5 rows for known column names.
#[tauri::command]
pub async fn parse_voucher_excel(
    file_path: String,
    format_type: String,
) -> Result<ParseExcelResult, String> {
    use calamine::{open_workbook_auto, DataType, Reader};

    if !matches!(format_type.as_str(), "chronological" | "standard") {
        return Err("不支持的凭证导入格式".to_string());
    }
    let extension = std::path::Path::new(&file_path)
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| "凭证导入文件缺少扩展名".to_string())?;
    if !matches!(extension.as_str(), "xlsx" | "xls") {
        return Err("凭证导入仅支持 .xlsx 或 .xls 文件".to_string());
    }
    let metadata =
        std::fs::metadata(&file_path).map_err(|error| format!("无法读取Excel文件信息: {error}"))?;
    if !metadata.is_file() {
        return Err("凭证导入路径不是文件".to_string());
    }
    if metadata.len() == 0 || metadata.len() > MAX_VOUCHER_IMPORT_FILE_BYTES {
        return Err(format!(
            "凭证导入文件须大于 0 且不超过 {} MB",
            MAX_VOUCHER_IMPORT_FILE_BYTES / 1024 / 1024
        ));
    }

    let mut workbook =
        open_workbook_auto(&file_path).map_err(|e| format!("无法打开Excel文件: {}", e))?;

    let sheet_names = workbook.sheet_names().to_vec();
    let sheet_name = sheet_names
        .first()
        .ok_or_else(|| "Excel文件没有工作表".to_string())?
        .clone();

    let range = workbook
        .worksheet_range(&sheet_name)
        .map_err(|e| format!("读取工作表失败: {}", e))?;

    if range.height() > MAX_VOUCHER_IMPORT_ROWS + 5 {
        return Err(format!(
            "凭证导入工作表最多允许 {} 行数据",
            MAX_VOUCHER_IMPORT_ROWS
        ));
    }
    if range.width() > MAX_VOUCHER_IMPORT_COLUMNS {
        return Err(format!(
            "凭证导入工作表最多允许 {} 列",
            MAX_VOUCHER_IMPORT_COLUMNS
        ));
    }

    let all_rows: Vec<Vec<calamine::Data>> = range.rows().map(|r| r.to_vec()).collect();

    // Find header row: scan first 5 rows for known column names
    let header_keywords = [
        "日期",
        "凭证号",
        "凭证字号",
        "摘要",
        "分录摘要",
        "科目编码",
        "科目全称",
        "科目名称",
        "借方金额",
        "贷方金额",
        "方向",
        "金额",
        "币种标识",
        "原币金额",
        "汇率",
    ];
    let mut header_row_idx = 0usize;
    let mut col_map: std::collections::HashMap<String, usize> = std::collections::HashMap::new();

    for (ri, row) in all_rows.iter().enumerate().take(5) {
        let mut found = 0usize;
        let mut local_map: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();

        for (ci, cell) in row.iter().enumerate() {
            if let Some(s) = cell.get_string() {
                let trimmed = s.trim();
                if let Some(kw) = header_keywords
                    .iter()
                    .filter(|kw| trimmed.contains(**kw))
                    .max_by_key(|kw| kw.len())
                {
                    found += 1;
                    local_map.insert(trimmed.to_string(), ci);
                    local_map.insert(kw.to_string(), ci);
                    if trimmed.contains("凭证字号") {
                        local_map.insert("凭证号".to_string(), ci);
                    }
                }
            }
        }

        if found >= 3 {
            header_row_idx = ri;
            col_map = local_map;
            break;
        }
    }

    // Helper to get cell string value by column name
    let get_cell_str = |row: &[calamine::Data],
                        col_name: &str,
                        map: &std::collections::HashMap<String, usize>|
     -> String {
        if let Some(&ci) = map.get(col_name) {
            row.get(ci)
                .and_then(|c| {
                    if let Some(s) = c.get_string() {
                        Some(s.trim().to_string())
                    } else if let calamine::Data::Float(f) = c {
                        Some(format!("{}", f))
                    } else if let calamine::Data::Int(i) = c {
                        Some(format!("{}", i))
                    } else {
                        None
                    }
                })
                .unwrap_or_default()
        } else {
            String::new()
        }
    };

    // Helper to parse amount from cell
    let parse_amt = |s: &str| -> f64 {
        if s.is_empty() {
            return 0.0;
        }
        s.parse::<f64>().unwrap_or(0.0)
    };

    let mut rows: Vec<ParsedVoucherRow> = Vec::new();
    let mut global_errors: Vec<String> = Vec::new();
    let mut error_count = 0usize;
    let mut row_index = 0usize;

    for (ri, row) in all_rows.iter().enumerate() {
        // Skip header row and rows before it
        if ri <= header_row_idx {
            continue;
        }

        row_index += 1;
        let mut row_errors: Vec<String> = Vec::new();
        let currency = get_cell_str(row, "币种标识", &col_map);
        let currency_id = if currency.is_empty() {
            None
        } else {
            Some(currency)
        };
        let mut optional = |label| {
            let raw = get_cell_str(row, label, &col_map);
            if raw.is_empty() {
                return None;
            }
            match raw.replace(',', "").parse::<f64>() {
                Ok(value) if value.is_finite() => Some(value),
                _ => {
                    row_errors.push(format!("{label}无效"));
                    None
                }
            }
        };
        let original_amount = optional("原币金额");
        let exchange_rate = optional("汇率");

        if format_type == "chronological" {
            let date_str = get_cell_str(row, "日期", &col_map);
            let voucher_num = get_cell_str(row, "凭证号", &col_map);
            let summary = get_cell_str(row, "摘要", &col_map);
            let acct_code = get_cell_str(row, "科目编码", &col_map);
            let acct_name = get_cell_str(row, "科目名称", &col_map);
            let acct_full_name = get_cell_str(row, "科目全称", &col_map);
            let debit_str = get_cell_str(row, "借方金额", &col_map);
            let credit_str = get_cell_str(row, "贷方金额", &col_map);

            if date_str.is_empty()
                && acct_code.is_empty()
                && debit_str.is_empty()
                && credit_str.is_empty()
            {
                continue;
            }

            let debit = parse_amt(&debit_str);
            let credit = parse_amt(&credit_str);

            if debit != 0.0 && credit != 0.0 {
                row_errors.push("借贷金额不能同时填写".to_string());
            }
            let direction = if debit != 0.0 {
                "debit".to_string()
            } else {
                "credit".to_string()
            };
            let amount = if debit != 0.0 { debit } else { credit };

            if !amount.is_finite() || amount == 0.0 {
                row_errors.push("借贷金额不能均为零或非有限数值".to_string());
            }
            if let Err(error) = super::currency_amounts::validate_currency_amount(
                currency_id.as_deref(),
                original_amount,
                exchange_rate,
                amount,
            ) {
                row_errors.push(error);
            }
            if acct_code.is_empty() {
                row_errors.push("科目编码为空".to_string());
            }

            if !row_errors.is_empty() {
                error_count += row_errors.len();
            }

            rows.push(ParsedVoucherRow {
                row_index,
                voucher_date: date_str,
                voucher_number: voucher_num,
                summary,
                account_code: acct_code,
                account_name: acct_name,
                account_full_name: acct_full_name,
                direction,
                amount,
                currency_id,
                original_amount,
                exchange_rate,
                errors: row_errors,
            });
        } else {
            let date_str = get_cell_str(row, "日期", &col_map);
            let summary = get_cell_str(row, "摘要", &col_map);
            let acct_code = get_cell_str(row, "科目编码", &col_map);
            let direction_str = get_cell_str(row, "方向", &col_map);
            let amount_str = get_cell_str(row, "金额", &col_map);
            let entry_summary = get_cell_str(row, "分录摘要", &col_map);

            if date_str.is_empty() && acct_code.is_empty() {
                continue;
            }

            let direction = if direction_str == "debit"
                || direction_str == "借"
                || direction_str == "借方"
            {
                "debit".to_string()
            } else if direction_str == "credit" || direction_str == "贷" || direction_str == "贷方"
            {
                "credit".to_string()
            } else {
                row_errors.push(format!("方向无法识别: '{}'", direction_str));
                "debit".to_string()
            };

            let amount = parse_amt(&amount_str);

            if acct_code.is_empty() {
                row_errors.push("科目编码为空".to_string());
            }
            if !amount.is_finite() || amount == 0.0 {
                row_errors.push("金额不能为零或非有限数值".to_string());
            }
            if let Err(error) = super::currency_amounts::validate_currency_amount(
                currency_id.as_deref(),
                original_amount,
                exchange_rate,
                amount,
            ) {
                row_errors.push(error);
            }

            if !row_errors.is_empty() {
                error_count += row_errors.len();
            }

            rows.push(ParsedVoucherRow {
                row_index,
                voucher_date: date_str,
                voucher_number: String::new(),
                summary: if entry_summary.is_empty() {
                    summary
                } else {
                    entry_summary
                },
                account_code: acct_code,
                account_name: String::new(),
                account_full_name: String::new(),
                direction,
                amount,
                currency_id,
                original_amount,
                exchange_rate,
                errors: row_errors,
            });
        }
    }

    if rows.is_empty() {
        global_errors.push("Excel文件中没有有效数据行".to_string());
    }

    Ok(ParseExcelResult {
        total_rows: rows.len(),
        error_count,
        errors: global_errors,
        rows,
    })
}

/// Recalculate all account_balances for a company.
/// This preserves draft status and recalculates posted amounts, including red reversals.
/// It also removes duplicate periods and creates missing periods between the
/// earliest and latest existing accounting data.
#[tauri::command]
pub async fn recalculate_balances(
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<String, String> {
    log::info!("Recalculating balances for company: {}", company_id);

    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    let locked_periods: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM accounting_periods WHERE company_id = ? AND status != 'open'",
    )
    .bind(&company_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| format!("校验会计期间失败: {}", e))?;
    if locked_periods.0 > 0 {
        return Err("账套存在已结账期间，不能重算余额；请先按会计期间顺序反结账".to_string());
    }

    // Step 0: Deduplicate periods — keep the earliest created one per (year, month)
    let dup_periods: Vec<(String, i32, i32)> = sqlx::query_as(
        r#"SELECT p.id, p.period_year, p.period_month
           FROM accounting_periods p
           WHERE p.company_id = ? AND p.id NOT IN (
               SELECT MIN(p2.id) FROM accounting_periods p2 WHERE p2.company_id = ? GROUP BY p2.period_year, p2.period_month
           )"#,
    )
    .bind(&company_id)
    .bind(&company_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("查询重复期间失败: {}", e))?;

    let mut duplicates_removed = 0u32;
    for (dup_id, _dy, _dm) in &dup_periods {
        // Reassign any vouchers referencing the duplicate period to the kept period
        let kept: Option<(String,)> = sqlx::query_as(
            "SELECT MIN(id) FROM accounting_periods WHERE company_id = ? AND period_year = ? AND period_month = ?",
        )
        .bind(&company_id)
        .bind(_dy)
        .bind(_dm)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| format!("查询保留期间失败: {}", e))?;

        if let Some((kept_id,)) = kept {
            sqlx::query("UPDATE vouchers SET period_id = ? WHERE period_id = ?")
                .bind(&kept_id)
                .bind(dup_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("迁移凭证期间失败: {}", e))?;

            sqlx::query("DELETE FROM account_balances WHERE period_id = ?")
                .bind(dup_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("删除重复余额失败: {}", e))?;

            sqlx::query("DELETE FROM accounting_periods WHERE id = ?")
                .bind(dup_id)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("删除重复期间失败: {}", e))?;

            duplicates_removed += 1;
        }
    }
    if duplicates_removed > 0 {
        log::info!("Removed {} duplicate periods", duplicates_removed);
    }

    // Determine the full date range from both voucher dates and existing periods,
    // then create all missing periods to ensure continuity (no gaps between months).
    let voucher_range: Option<(String, String)> = sqlx::query_as(
        "SELECT MIN(voucher_date), MAX(voucher_date) FROM vouchers WHERE company_id = ? AND (is_deleted = 0 OR is_deleted IS NULL)",
    )
    .bind(&company_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("查询凭证日期范围失败: {}", e))?;

    let period_range: Option<(i32, i32, i32, i32)> = sqlx::query_as(
        "SELECT MIN(period_year), MIN(period_month), MAX(period_year), MAX(period_month) FROM accounting_periods WHERE company_id = ?",
    )
    .bind(&company_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("查询期间范围失败: {}", e))?;

    // Compute overall min and max across vouchers and existing periods
    let mut min_y = i32::MAX;
    let mut min_m = i32::MAX;
    let mut max_y = 0i32;
    let mut max_m = 0i32;

    if let Some((min_date, max_date)) = voucher_range {
        if let (Ok((vy1, vm1)), Ok((vy2, vm2))) =
            (parse_year_month(&min_date), parse_year_month(&max_date))
        {
            min_y = min_y.min(vy1);
            min_m = min_m.min(vm1);
            max_y = max_y.max(vy2);
            max_m = max_m.max(vm2);
        }
    }
    if let Some((py1, pm1, py2, pm2)) = period_range {
        min_y = min_y.min(py1);
        min_m = min_m.min(pm1);
        max_y = max_y.max(py2);
        max_m = max_m.max(pm2);
    }

    let mut periods_created = 0u32;

    if min_y > 0 && max_y > 0 {
        let mut cur_y = min_y;
        let mut cur_m = min_m;
        loop {
            let existing: Option<(String,)> = sqlx::query_as(
                "SELECT id FROM accounting_periods WHERE company_id = ? AND period_year = ? AND period_month = ?",
            )
            .bind(&company_id)
            .bind(cur_y)
            .bind(cur_m)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| format!("查询期间失败: {}", e))?;

            if existing.is_none() {
                let _pid = resolve_period_for_date(&company_id, cur_y, cur_m, &mut tx).await?;
                log::info!("Created missing period {}-{}", cur_y, cur_m);
                periods_created += 1;
            }

            if cur_y == max_y && cur_m == max_m {
                break;
            }
            cur_m += 1;
            if cur_m > 12 {
                cur_m = 1;
                cur_y += 1;
            }
        }
    }

    // Step 3: Reset all account_balances to zero, then recalculate from vouchers
    // Get all periods in chronological order
    let periods: Vec<(String, i32, i32)> = sqlx::query_as(
        "SELECT id, period_year, period_month FROM accounting_periods WHERE company_id = ? ORDER BY period_year, period_month",
    )
    .bind(&company_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("查询期间失败: {}", e))?;

    // Get all enabled account codes
    let account_codes: Vec<(String,)> = sqlx::query_as(
        "SELECT code FROM account_codes WHERE company_id = ? AND is_enabled = 1 AND is_detail = 1",
    )
    .bind(&company_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| format!("查询科目失败: {}", e))?;

    // First period gets opening from initial_balances or zero
    let mut prev_closing: std::collections::HashMap<String, (f64, f64)> =
        std::collections::HashMap::new();

    for (period_id, _year, _month) in &periods {
        // For each account, reset period activity and recalculate from vouchers
        for (code,) in &account_codes {
            // The first period keeps its finalized initial balance. Every later
            // period opens from the immediately preceding net closing balance.
            let (opening_debit, opening_credit) = if let Some(previous) = prev_closing.get(code) {
                *previous
            } else {
                sqlx::query_as(
                    "SELECT opening_debit, opening_credit FROM initial_balances WHERE period_id = ? AND account_code = ?",
                )
                .bind(period_id)
                .bind(code)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| format!("查询期初余额失败: {}", e))?
                .unwrap_or((0.0, 0.0))
            };

            // Validate and sum signed cents, including red reversals, without a SQL REAL sum.
            let activity: Vec<(String, f64)> = sqlx::query_as(
                r#"SELECT ve.direction, ve.amount
                   FROM voucher_entries ve
                   JOIN vouchers v ON ve.voucher_id = v.id
                   WHERE v.period_id = ? AND ve.account_code = ? AND v.status IN ('approved', 'reversed') AND (v.is_deleted = 0 OR v.is_deleted IS NULL)"#,
            )
            .bind(period_id)
            .bind(code)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| format!("查询期间活动失败: {}", e))?;

            let mut debit_units = num_bigint::BigInt::from(0);
            let mut credit_units = num_bigint::BigInt::from(0);
            for (direction, amount) in activity {
                let units = super::currency_opening::cents(amount)?;
                match direction.as_str() {
                    "debit" => debit_units += units,
                    "credit" => credit_units += units,
                    _ => return Err("重算来源存在无效借贷方向".into()),
                }
            }
            let period_debit = super::currency_amounts::base_value(&debit_units)?;
            let period_credit = super::currency_amounts::base_value(&credit_units)?;
            let closing_net = super::currency_opening::cents(opening_debit)?
                - super::currency_opening::cents(opening_credit)?
                + debit_units
                - credit_units;
            let (closing_debit, closing_credit) = if closing_net.sign() == num_bigint::Sign::Plus {
                (super::currency_amounts::base_value(&closing_net)?, 0.0)
            } else if closing_net.sign() == num_bigint::Sign::Minus {
                (0.0, super::currency_amounts::base_value(&(-closing_net))?)
            } else {
                (0.0, 0.0)
            };

            // Upsert the balance row
            let existing_bal: Option<(String,)> = sqlx::query_as(
                "SELECT id FROM account_balances WHERE period_id = ? AND account_code = ?",
            )
            .bind(period_id)
            .bind(code)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| format!("查询余额行失败: {}", e))?;

            if existing_bal.is_some() {
                sqlx::query(
                    "UPDATE account_balances SET opening_debit = ?, opening_credit = ?, period_debit = ?, period_credit = ?, closing_debit = ?, closing_credit = ? WHERE period_id = ? AND account_code = ?",
                )
                .bind(opening_debit)
                .bind(opening_credit)
                .bind(period_debit)
                .bind(period_credit)
                .bind(closing_debit)
                .bind(closing_credit)
                .bind(period_id)
                .bind(code)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("更新余额失败: {}", e))?;
            } else {
                sqlx::query(
                    "INSERT INTO account_balances (id, period_id, account_code, opening_debit, opening_credit, period_debit, period_credit, closing_debit, closing_credit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                )
                .bind(uuid::Uuid::new_v4().to_string())
                .bind(period_id)
                .bind(code)
                .bind(opening_debit)
                .bind(opening_credit)
                .bind(period_debit)
                .bind(period_credit)
                .bind(closing_debit)
                .bind(closing_credit)
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("插入余额失败: {}", e))?;
            }

            prev_closing.insert(code.clone(), (closing_debit, closing_credit));
        }
    }

    let msg = format!(
        "重算完成: 清理{}个重复期间, 新建{}个期间, 按已审核凭证重算{}个期间余额",
        duplicates_removed,
        periods_created,
        periods.len()
    );
    log_operation_audit(
        &company_id,
        "重算科目余额",
        None,
        "critical",
        &msg,
        &actor,
        &mut tx,
    )
    .await?;
    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    log::info!("{}", msg);
    Ok(msg)
}

#[cfg(test)]
mod account_balance_posting_tests {
    use super::{update_balances_on_approve, update_balances_on_reverse_approve};
    use crate::db::Database;
    use tauri::Manager;

    async fn closed_approval_attempt(batch: bool) {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        let path =
            std::env::temp_dir().join(format!("closed-voucher-write-{}", uuid::Uuid::new_v4()));
        let database = Database::new(path.clone()).await.unwrap();
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "closeguard".into(),
                password: password.clone(),
                real_name: "期间验收员".into(),
            },
            db.clone(),
        )
        .await
        .unwrap();
        let token = login(
            LoginRequest {
                username: "closeguard".into(),
                password,
            },
            db.clone(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        for statement in [
            "INSERT INTO companies (id,code,name) VALUES ('c1','CG','隔离关账验收')",
            "INSERT INTO accounting_periods (id,company_id,period_year,period_month,start_date,end_date,status) VALUES ('p1','c1',2026,11,'2026-11-01','2026-11-30','closed')",
            "INSERT INTO voucher_words (id,company_id,word_code,word_name) VALUES ('w1','c1','记','记')",
            "INSERT INTO account_codes (company_id,code,name,account_type,normal_balance,level,is_detail) VALUES ('c1','1001','库存现金','asset','debit',1,1),('c1','2001','短期借款','liability','credit',1,1)",
            "INSERT INTO vouchers (id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,total_debit,total_credit) VALUES ('v1','c1','p1','w1','记字第001号',1,'2026-11-30','draft',-0.29,-0.29)",
            "INSERT INTO voucher_entries (id,voucher_id,line_num,account_code,account_name,direction,amount) VALUES ('e1','v1',1,'1001','库存现金','debit',-0.29),('e2','v1',2,'2001','短期借款','credit',-0.29)",
        ] { sqlx::query(statement).execute(db.pool()).await.unwrap(); }
        let result = if batch {
            super::batch_approve_vouchers(vec!["v1".into()], "c1".into(), token, db.clone()).await
        } else {
            super::approve_voucher("v1".into(), "c1".into(), token, db.clone())
                .await
                .map(|_| ())
        };
        let status: String = sqlx::query_scalar("SELECT status FROM vouchers WHERE id='v1'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        let balances: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM account_balances WHERE period_id='p1'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        let logs: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM voucher_logs WHERE voucher_id='v1' AND operation_type='approve'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "removes closed voucher fixture");
        assert!(
            result
                .as_ref()
                .err()
                .is_some_and(|error| error.contains("已结账")),
            "closed voucher was approved: {result:?}"
        );
        assert_eq!(status, "draft");
        assert_eq!((balances, logs), (0, 0));
    }

    #[tokio::test]
    async fn closed_period_rejects_individual_voucher_approval_without_posting() {
        closed_approval_attempt(false).await;
    }

    #[tokio::test]
    async fn closed_period_rejects_batch_voucher_approval_without_posting() {
        closed_approval_attempt(true).await;
    }

    #[tokio::test]
    async fn recycle_list_includes_original_entries_red_amounts_and_company_scope() {
        let data_dir =
            std::env::temp_dir().join(format!("voucher-recycle-contract-{}", uuid::Uuid::new_v4()));
        let database = Database::new(data_dir.clone()).await.unwrap();
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        for statement in [
            "INSERT INTO companies (id, code, name) VALUES ('c1', 'R1', '回收验收一'), ('c2', 'R2', '回收验收二')",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('p1', 'c1', 2026, 11, '2026-11-01', '2026-11-30'), ('p2', 'c2', 2026, 11, '2026-11-01', '2026-11-30')",
            "INSERT INTO voucher_words (id, company_id, word_code, word_name) VALUES ('w1', 'c1', '记', '记'), ('w2', 'c2', '记', '记')",
            "INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num, voucher_date, is_deleted, deleted_at, total_debit, total_credit) VALUES ('v1', 'c1', 'p1', 'w1', '记字第001号', 1, '2026-11-01', 1, '2026-11-26', -25, -25), ('v2', 'c2', 'p2', 'w2', '记字第001号', 1, '2026-11-01', 1, '2026-11-26', 10, 10), ('active', 'c1', 'p1', 'w1', '记字第002号', 2, '2026-11-02', 0, NULL, 0, 0)",
            "INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name, direction, amount) VALUES ('e1', 'v1', 1, '1001', '库存现金', 'debit', -25), ('e2', 'v1', 2, '2203', '预收账款', 'credit', -25)",
        ] { sqlx::query(statement).execute(db.pool()).await.unwrap(); }
        let rows = super::get_deleted_vouchers("c1".into(), db.clone())
            .await
            .unwrap();
        let json = serde_json::to_value(rows).unwrap();
        assert_eq!(json.as_array().unwrap().len(), 1);
        assert_eq!(json[0]["id"], "v1");
        assert!(
            json[0]["entries"].is_array(),
            "recycle UI requires full original entries"
        );
        assert_eq!(json[0]["entries"].as_array().unwrap().len(), 2);
        assert_eq!(json[0]["entries"][0]["amount"], -25.0);
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&data_dir, "removes recycle test database");
    }

    #[tokio::test]
    async fn red_letter_voucher_create_edit_approve_reverse_and_carry_keep_signed_turnover() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        let data_dir =
            std::env::temp_dir().join(format!("red-letter-lifecycle-{}", uuid::Uuid::new_v4()));
        let database = Database::new(data_dir.clone())
            .await
            .expect("test database");
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        let password = format!("test-{}", uuid::Uuid::new_v4());
        initialize_admin(
            InitializeAdminInput {
                username: "redtester".into(),
                password: password.clone(),
                real_name: "红字验收员".into(),
            },
            db.clone(),
        )
        .await
        .expect("test actor");
        let token = login(
            LoginRequest {
                username: "redtester".into(),
                password,
            },
            db.clone(),
        )
        .await
        .expect("test login")
        .token
        .expect("token");
        for statement in [
            "INSERT INTO companies (id, code, name) VALUES ('c1', 'RED', '红字验收账套')",
            "INSERT INTO companies (id, code, name) VALUES ('c2', 'FX-OTHER', '外币隔离账套')",
            "INSERT INTO currencies (id,company_id,code,name,exchange_rate,is_base) VALUES ('red-usd','c1','USD','美元',7.2,0)",
            "INSERT INTO currencies (id,company_id,code,name,exchange_rate,is_base) VALUES ('other-usd','c2','USD','另一账套美元',7.2,0),('red-cny','c1','CNY','人民币',1,1)",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('p1', 'c1', 2026, 10, '2026-10-01', '2026-10-31'), ('p2', 'c1', 2026, 11, '2026-11-01', '2026-11-30')",
            "INSERT INTO voucher_words (id, company_id, word_code, word_name) VALUES ('w1', 'c1', '记', '记')",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, level, is_detail) VALUES ('c1', '1001', '库存现金', 'asset', 'debit', 1, 1), ('c1', '2203', '预收账款', 'liability', 'credit', 1, 1)",
            "INSERT INTO account_balances (id, period_id, account_code, opening_debit, closing_debit) VALUES ('b1', 'p1', '1001', 100, 100), ('b2', 'p2', '1001', 100, 100)",
            "INSERT INTO account_balances (id, period_id, account_code, opening_credit, closing_credit) VALUES ('b3', 'p1', '2203', 100, 100), ('b4', 'p2', '2203', 100, 100)",
        ] { sqlx::query(statement).execute(db.pool()).await.expect("seed accounting context"); }
        let entry_values = |amount: f64| {
            serde_json::json!([
                { "account_code": "1001", "account_name": "库存现金", "direction": "debit", "amount": amount, "currency_id":"red-usd", "exchange_rate":5, "original_amount":amount/5.0 },
                { "account_code": "2203", "account_name": "预收账款", "direction": "credit", "amount": amount }
            ])
        };
        for currency in ["other-usd", "red-cny", "missing-currency"] {
            let mut entries = entry_values(-30.0);
            entries[0]["currency_id"] = serde_json::json!(currency);
            let error = super::create_voucher(serde_json::from_value(serde_json::json!({"company_id":"c1","period_id":"p1","voucher_word_id":"w1","voucher_date":"2026-10-21","entries":entries})).unwrap(), token.clone(), db.clone()).await.unwrap_err();
            assert!(error.contains("外币币种"));
        }
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM vouchers")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(
            count, 0,
            "rejected currency references must roll back the complete voucher"
        );
        let created = super::create_voucher(serde_json::from_value(serde_json::json!({ "company_id": "c1", "period_id": "p1", "voucher_word_id": "w1", "voucher_date": "2026-10-21", "summary": "红字调整", "entries": entry_values(-30.0) })).unwrap(), token.clone(), db.clone()).await.expect("create signed voucher");
        assert_eq!(created.voucher.total_debit, -30.0);
        assert_eq!(created.entries[0].original_amount, Some(-6.0));
        let updated = super::update_voucher(serde_json::from_value(serde_json::json!({ "id": created.voucher.id, "version": created.voucher.version, "entries": entry_values(-40.0) })).unwrap(), "c1".into(), token.clone(), db.clone()).await.expect("edit signed voucher");
        assert_eq!(updated.entries[0].amount, -40.0);
        assert_eq!(updated.entries[0].original_amount, Some(-8.0));
        assert_eq!(
            updated.entries[0].exchange_rate,
            Some(5.0),
            "transaction rate is independent of currency default rate"
        );
        let copy = super::copy_voucher(
            updated.voucher.id.clone(),
            "c1".into(),
            token.clone(),
            db.clone(),
        )
        .await
        .unwrap();
        assert_eq!(copy.entries[0].original_amount, Some(-8.0));
        sqlx::query("UPDATE voucher_entries SET original_amount=NULL WHERE id=?")
            .bind(&copy.entries[0].id)
            .execute(db.pool())
            .await
            .unwrap();
        assert!(super::approve_voucher(
            copy.voucher.id.clone(),
            "c1".into(),
            token.clone(),
            db.clone()
        )
        .await
        .unwrap_err()
        .contains("原币金额"));
        assert!(super::batch_approve_vouchers(
            vec![copy.voucher.id.clone()],
            "c1".into(),
            token.clone(),
            db.clone()
        )
        .await
        .unwrap_err()
        .contains("原币金额"));
        let status: String = sqlx::query_scalar("SELECT status FROM vouchers WHERE id=?")
            .bind(&copy.voucher.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(status, "draft");
        let legacy = super::fetch_entries(&copy.voucher.id, db.pool())
            .await
            .unwrap();
        assert_eq!(
            legacy[0].original_amount, None,
            "reading legacy vouchers must not manufacture originals"
        );
        super::delete_voucher(copy.voucher.id, "c1".into(), token.clone(), db.clone())
            .await
            .unwrap();
        for query in [
            "INSERT INTO auxiliary_categories (id, company_id, name, code) VALUES ('red-category', 'c1', '项目', 'project')",
            "INSERT INTO auxiliary_items (id, category_id, company_id, code, name) VALUES ('red-item', 'red-category', 'c1', 'P1', '红字调整项目')",
        ] { sqlx::query(query).execute(db.pool()).await.unwrap(); }
        sqlx::query("INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES ('red-link', ?, 'red-category', 'red-item')")
            .bind(&updated.entries[0].id).execute(db.pool()).await.unwrap();
        super::approve_voucher(
            updated.voucher.id.clone(),
            "c1".into(),
            token.clone(),
            db.clone(),
        )
        .await
        .expect("approve red voucher");
        let posted: (f64, f64) = sqlx::query_as(
            "SELECT period_debit, closing_debit FROM account_balances WHERE id = 'b1'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(posted, (-40.0, 60.0));
        let carried: f64 =
            sqlx::query_scalar("SELECT opening_debit FROM account_balances WHERE id = 'b2'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(carried, 60.0);
        let trial = crate::commands::periods::get_trial_balance("p1".into(), db.clone())
            .await
            .expect("signed trial balance");
        assert_eq!(trial.total_period_debit, -40.0);
        assert_eq!(trial.total_period_credit, -40.0);
        super::reverse_approve_voucher(
            updated.voucher.id.clone(),
            "c1".into(),
            token.clone(),
            db.clone(),
        )
        .await
        .expect("undo red approval");
        let restored: (f64, f64) = sqlx::query_as(
            "SELECT period_debit, closing_debit FROM account_balances WHERE id = 'b1'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(restored, (0.0, 100.0));
        super::approve_voucher(
            updated.voucher.id.clone(),
            "c1".into(),
            token.clone(),
            db.clone(),
        )
        .await
        .expect("approve again");
        let reversal =
            super::reverse_voucher(updated.voucher.id, "c1".into(), token.clone(), db.clone())
                .await
                .expect("reverse red voucher");
        assert_eq!(reversal.total_debit, 40.0);
        let reversal_entries = super::fetch_entries(&reversal.id, db.pool()).await.unwrap();
        assert_eq!(reversal_entries[0].original_amount, Some(8.0));
        assert_eq!(reversal_entries[0].exchange_rate, Some(5.0));
        let net: (f64, f64, f64) = sqlx::query_as("SELECT period_debit, period_credit, closing_debit FROM account_balances WHERE id = 'b1'").fetch_one(db.pool()).await.unwrap();
        assert_eq!(net, (0.0, 0.0, 100.0));
        let auxiliary = crate::commands::auxiliary::get_auxiliary_ledger(
            "red-item".into(),
            "c1".into(),
            Some("p1".into()),
            None,
            None,
            None,
            db.clone(),
        )
        .await
        .expect("read signed auxiliary ledger");
        assert_eq!(
            auxiliary.rows.iter().map(|row| row.amount).sum::<f64>(),
            0.0
        );
        let auxiliary_balance = crate::commands::auxiliary::get_auxiliary_balance(
            "red-category".into(),
            "p1".into(),
            "c1".into(),
            db.clone(),
        )
        .await
        .expect("read signed auxiliary balance");
        assert_eq!(auxiliary_balance.rows[0].period_debit, 0.0);
        let ledger =
            crate::commands::periods::get_subsidiary_ledger("p1".into(), "1001".into(), db.clone())
                .await
                .expect("read signed subsidiary ledger");
        assert_eq!(ledger.iter().map(|row| row.debit).sum::<f64>(), 0.0);
        assert_eq!(ledger.last().unwrap().balance, 100.0);
        let general = crate::commands::periods::get_general_ledger("p1".into(), None, db.clone())
            .await
            .expect("read signed general ledger");
        assert_eq!(
            general
                .iter()
                .find(|row| row.account_code == "1001")
                .unwrap()
                .entries
                .len(),
            2
        );
        let reconciliation =
            crate::commands::periods::get_accounting_reconciliation("p1".into(), db.clone())
                .await
                .expect("reconcile signed turnover");
        assert_eq!(
            reconciliation
                .checks
                .iter()
                .find(|check| check.code == "voucher_to_balance")
                .unwrap()
                .difference,
            0.0
        );
        sqlx::query("INSERT INTO settlement_rules (id, company_id, name, rule_type, source_formula, target_account_code, voucher_word_id, is_enabled) VALUES ('red-settle', 'c1', '调整结转', 'custom', '1001', '2203', 'w1', 1)")
            .execute(db.pool()).await.unwrap();
        assert!(
            crate::commands::settlement::preview_settlement_rule(
                "red-settle".into(),
                "c1".into(),
                "p1".into(),
                db.clone(),
            )
            .await
            .is_err(),
            "reversed source and reversal must leave no amount to carry over"
        );
        super::recalculate_balances("c1".into(), token.clone(), db.clone())
            .await
            .unwrap();
        let recalculated: f64 = sqlx::query_scalar("SELECT period_debit FROM account_balances WHERE period_id = 'p1' AND account_code = '1001'")
            .fetch_one(db.pool()).await.unwrap();
        assert_eq!(recalculated, 0.0);
        let export = super::export_vouchers_excel("c1".into(), Some("p1".into()), db.clone())
            .await
            .unwrap();
        let parsed = super::parse_voucher_excel(export.clone(), "standard".into())
            .await
            .unwrap();
        assert!(parsed
            .rows
            .iter()
            .any(|row| row.currency_id.as_deref() == Some("red-usd")
                && row.original_amount == Some(-8.0)
                && row.exchange_rate == Some(5.0)
                && row.amount == -40.0));
        std::fs::remove_file(export).unwrap();
        let imported_foreign = super::import_vouchers("c1".into(), Some("p1".into()), "w1".into(), vec![serde_json::from_value(serde_json::json!({
            "voucher_date":"2026-10-21", "summary":"原币导入",
            "entries":[
                {"account_code":"1001","direction":"debit","amount":-40,"summary":"外币","currency_id":"red-usd","original_amount":-8,"exchange_rate":5},
                {"account_code":"2203","direction":"credit","amount":-40,"summary":"本币"}
            ]
        })).unwrap()], token.clone(), db.clone()).await.unwrap();
        assert_eq!(imported_foreign.success, 1);
        let imported_entries = super::fetch_entries(&imported_foreign.voucher_ids[0], db.pool())
            .await
            .unwrap();
        assert_eq!(imported_entries[0].original_amount, Some(-8.0));
        assert_eq!(imported_entries[0].exchange_rate, Some(5.0));
        let overflow: super::ImportVoucherInput = serde_json::from_value(serde_json::json!({
            "voucher_date": "2026-10-21", "summary": "红字溢出",
            "entries": [
                { "account_code": "1001", "direction": "debit", "amount": -f64::MAX, "summary": "红字" },
                { "account_code": "1001", "direction": "debit", "amount": -f64::MAX, "summary": "红字" },
                { "account_code": "2203", "direction": "credit", "amount": -f64::MAX, "summary": "红字" },
                { "account_code": "2203", "direction": "credit", "amount": -f64::MAX, "summary": "红字" }
            ]
        })).unwrap();
        let imported = super::import_vouchers(
            "c1".into(),
            Some("p1".into()),
            "w1".into(),
            vec![overflow],
            token,
            db.clone(),
        )
        .await
        .unwrap();
        assert_eq!(imported.success, 0);
        assert_eq!(imported.errors.len(), 1);
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&data_dir, "remove red-letter test data");
    }

    #[test]
    fn red_letter_validation_preserves_sign_and_rejects_nonfinite_zero_or_unbalanced_entries() {
        let mut entries: Vec<crate::db::CreateVoucherEntryInput> = serde_json::from_value(serde_json::json!([
            { "account_code": "1002", "account_name": "银行存款", "direction": "debit", "amount": -100.0 },
            { "account_code": "2203", "account_name": "预收账款", "direction": "credit", "amount": -100.0 }
        ])).expect("signed entry input");
        assert_eq!(
            super::validate_entries(&entries).expect("red voucher passes"),
            (-100.0, -100.0)
        );
        for amount in [0.0, f64::NAN, f64::INFINITY] {
            entries[0].amount = amount;
            assert!(super::validate_entries(&entries).is_err());
        }
        entries[0].amount = -50.0;
        assert!(super::validate_entries(&entries).is_err());
    }

    #[test]
    fn foreign_currency_validation_requires_explicit_consistent_original_amount() {
        let valid = serde_json::json!([
            {"account_code":"1002","account_name":"银行存款","direction":"debit","amount":71.25,"currency_id":"usd","exchange_rate":7.125,"original_amount":10},
            {"account_code":"2203","account_name":"预收账款","direction":"credit","amount":71.25}
        ]);
        let entries: Vec<crate::db::CreateVoucherEntryInput> =
            serde_json::from_value(valid.clone()).unwrap();
        assert!(super::validate_entries(&entries).is_ok());
        for sign in [1.0, -1.0] {
            super::super::currency_amounts::validate_currency_amount(
                Some("usd"),
                Some(sign),
                Some(1.005),
                sign * 1.01,
            )
            .unwrap();
            super::super::currency_amounts::validate_currency_amount(
                Some("usd"),
                Some(sign * 599999.999999),
                Some(1000.00000001),
                sign * 600000000.0,
            )
            .unwrap();
        }
        assert!(super::super::currency_amounts::validate_currency_amount(
            Some("usd"),
            Some(1000000000.0),
            Some(1.0),
            1000000000.0
        )
        .is_err());
        assert!(super::super::currency_amounts::validate_currency_amount(
            Some("usd"),
            Some(1.0),
            Some(1000000.00000001),
            1000000.0
        )
        .is_err());
        for invalid in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(super::super::currency_amounts::validate_currency_amount(
                Some("usd"),
                Some(invalid),
                Some(7.125),
                71.25
            )
            .is_err());
            assert!(super::super::currency_amounts::validate_currency_amount(
                Some("usd"),
                Some(10.0),
                Some(invalid),
                71.25
            )
            .is_err());
        }
        for patch in [
            serde_json::json!({"original_amount":null}),
            serde_json::json!({"original_amount":0}),
            serde_json::json!({"original_amount":-10}),
            serde_json::json!({"original_amount":9}),
            serde_json::json!({"original_amount":10.0000001}),
            serde_json::json!({"exchange_rate":null}),
            serde_json::json!({"exchange_rate":0}),
            serde_json::json!({"exchange_rate":7.125000001}),
            serde_json::json!({"currency_id":null}),
        ] {
            let mut rows = valid.clone();
            for (key, value) in patch.as_object().unwrap() {
                rows[0][key] = value.clone();
            }
            let entries: Vec<crate::db::CreateVoucherEntryInput> =
                serde_json::from_value(rows).unwrap();
            assert!(
                super::validate_entries(&entries).is_err(),
                "invalid patch accepted: {patch}"
            );
        }
    }

    #[tokio::test]
    async fn voucher_posting_and_reversal_keep_closing_balance_on_one_side() {
        let data_dir = std::env::temp_dir().join(format!(
            "accounting-voucher-balance-test-{}",
            uuid::Uuid::new_v4()
        ));
        let database = Database::new(data_dir.clone())
            .await
            .expect("initializes voucher balance database");
        for statement in [
            "INSERT INTO companies (id, code, name) VALUES ('c1', 'C1', '余额测试')",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('p1', 'c1', 2026, 10, '2026-10-01', '2026-10-31')",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('p2', 'c1', 2026, 11, '2026-11-01', '2026-11-30')",
            "INSERT INTO voucher_words (id, company_id, word_code, word_name) VALUES ('w1', 'c1', '记', '记')",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, level, is_detail) VALUES ('c1', '1001', '库存现金', 'asset', 'debit', 1, 1)",
            "INSERT INTO account_balances (id, period_id, account_code, opening_debit, closing_debit) VALUES ('b1', 'p1', '1001', 100, 100)",
            "INSERT INTO account_balances (id, period_id, account_code, period_debit, closing_debit) VALUES ('b2', 'p2', '1001', 10, 10)",
            "INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num, voucher_date, status, total_debit, total_credit) VALUES ('v1', 'c1', 'p1', 'w1', '记-1', 1, '2026-10-10', 'draft', 130, 130)",
            "INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name, direction, amount) VALUES ('e1', 'v1', 1, '1001', '库存现金', 'credit', 130)",
        ] {
            sqlx::query(statement)
                .execute(database.pool())
                .await
                .expect("seeds voucher balance data");
        }

        let mut tx = database.pool().begin().await.expect("starts posting");
        update_balances_on_approve("v1", "p1", &mut tx)
            .await
            .expect("posts voucher balance");
        tx.commit().await.expect("commits posting");
        let posted: (f64, f64, f64) = sqlx::query_as(
            "SELECT period_credit, closing_debit, closing_credit FROM account_balances WHERE id = 'b1'",
        )
        .fetch_one(database.pool())
        .await
        .expect("reads posted balance");
        assert_eq!(posted, (130.0, 0.0, 30.0));
        let carried: (f64, f64, f64, f64) = sqlx::query_as(
            "SELECT opening_debit, opening_credit, closing_debit, closing_credit FROM account_balances WHERE id = 'b2'",
        )
        .fetch_one(database.pool())
        .await
        .expect("reads carried balance");
        assert_eq!(carried, (0.0, 30.0, 0.0, 20.0));

        let mut tx = database.pool().begin().await.expect("starts reversal");
        update_balances_on_reverse_approve("v1", "p1", &mut tx)
            .await
            .expect("reverses voucher balance");
        tx.commit().await.expect("commits reversal");
        let reversed: (f64, f64, f64) = sqlx::query_as(
            "SELECT period_credit, closing_debit, closing_credit FROM account_balances WHERE id = 'b1'",
        )
        .fetch_one(database.pool())
        .await
        .expect("reads reversed balance");
        assert_eq!(reversed, (0.0, 100.0, 0.0));
        let restored: (f64, f64, f64, f64) = sqlx::query_as(
            "SELECT opening_debit, opening_credit, closing_debit, closing_credit FROM account_balances WHERE id = 'b2'",
        )
        .fetch_one(database.pool())
        .await
        .expect("reads restored carried balance");
        assert_eq!(restored, (100.0, 0.0, 110.0, 0.0));

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(
            &data_dir,
            "removes voucher balance test data directory",
        );
    }
    #[tokio::test]
    async fn cent_posting_unapproval_and_forward_carry_do_not_leave_binary_float_residue() {
        let path =
            std::env::temp_dir().join(format!("voucher-cent-posting-{}", uuid::Uuid::new_v4()));
        let database = Database::new(path.clone()).await.unwrap();
        for sql in [
            "INSERT INTO companies(id,code,name) VALUES('c','CENT','分位过账测试')",
            "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','c',2026,11,'2026-11-01','2026-11-30'),('next','c',2026,12,'2026-12-01','2026-12-31')",
            "INSERT INTO account_codes(company_id,code,name,account_type,normal_balance) VALUES('c','1001','现金','asset','debit')",
            "INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES('w','c','J','记')",
            "INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,total_debit,total_credit) VALUES('v','c','p','w','记1',1,'2026-11-30',0.2,0.2)",
            "INSERT INTO voucher_entries(id,voucher_id,line_num,account_code,account_name,direction,amount) VALUES('e','v',1,'1001','现金','debit',0.2)",
            "INSERT INTO account_balances(id,period_id,account_code,period_debit,closing_debit) VALUES('b','p','1001',0.1,0.1),('bn','next','1001',0.29,0.29)",
        ]{sqlx::query(sql).execute(database.pool()).await.unwrap();}
        let mut tx = database.pool().begin().await.unwrap();
        update_balances_on_approve("v", "p", &mut tx).await.unwrap();
        tx.commit().await.unwrap();
        let posted: (f64, f64) =
            sqlx::query_as("SELECT period_debit,closing_debit FROM account_balances WHERE id='b'")
                .fetch_one(database.pool())
                .await
                .unwrap();
        assert_eq!(posted, (0.3, 0.3));
        let carried: f64 =
            sqlx::query_scalar("SELECT closing_debit FROM account_balances WHERE id='bn'")
                .fetch_one(database.pool())
                .await
                .unwrap();
        assert_eq!(carried, 0.59);
        let mut tx = database.pool().begin().await.unwrap();
        update_balances_on_reverse_approve("v", "p", &mut tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let restored: (f64, f64) =
            sqlx::query_as("SELECT period_debit,closing_debit FROM account_balances WHERE id='b'")
                .fetch_one(database.pool())
                .await
                .unwrap();
        assert_eq!(restored, (0.1, 0.1));
        let carried: f64 =
            sqlx::query_scalar("SELECT closing_debit FROM account_balances WHERE id='bn'")
                .fetch_one(database.pool())
                .await
                .unwrap();
        assert_eq!(carried, 0.39);
        database.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "remove cent posting fixture");
    }
    #[tokio::test]
    async fn balance_recalculation_keeps_cent_turnover_and_opening_carry_exact() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        let path =
            std::env::temp_dir().join(format!("voucher-cent-recalc-{}", uuid::Uuid::new_v4()));
        let app = tauri::test::mock_app();
        app.manage(Database::new(path.clone()).await.unwrap());
        let db = app.state::<Database>();
        let password = format!("test-{}", uuid::Uuid::new_v4());
        initialize_admin(
            InitializeAdminInput {
                username: "centtest".into(),
                password: password.clone(),
                real_name: "分位复核员".into(),
            },
            db.clone(),
        )
        .await
        .unwrap();
        let token = login(
            LoginRequest {
                username: "centtest".into(),
                password,
            },
            db.clone(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        for sql in [
            "INSERT INTO companies(id,code,name,enable_year,enable_month) VALUES('c','CENT-RECALC','分位重算',2026,11)",
            "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','c',2026,11,'2026-11-01','2026-11-30'),('next','c',2026,12,'2026-12-01','2026-12-31')",
            "INSERT INTO account_codes(company_id,code,name,account_type,normal_balance) VALUES('c','1001','现金','asset','debit'),('c','2201','应付','liability','credit')",
            "INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES('w','c','J','记')",
            "INSERT INTO initial_balances(id,period_id,account_code,opening_debit) VALUES('initial','p','1001',0.29)",
            "INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,total_debit,total_credit) VALUES('v1','c','p','w','记1',1,'2026-11-20','approved',0.1,0.1),('v2','c','p','w','记2',2,'2026-11-21','approved',0.2,0.2)",
            "INSERT INTO voucher_entries(id,voucher_id,line_num,account_code,account_name,direction,amount) VALUES('a1','v1',1,'1001','现金','debit',0.1),('b1','v1',2,'2201','应付','credit',0.1),('a2','v2',1,'1001','现金','debit',0.2),('b2','v2',2,'2201','应付','credit',0.2)",
        ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
        super::recalculate_balances("c".into(), token.clone(), db.clone())
            .await
            .unwrap();
        let actual:(f64,f64)=sqlx::query_as("SELECT period_debit,closing_debit FROM account_balances WHERE period_id='p' AND account_code='1001'").fetch_one(db.pool()).await.unwrap();
        assert_eq!(actual, (0.3, 0.59));
        let credit:(f64,f64)=sqlx::query_as("SELECT period_credit,closing_credit FROM account_balances WHERE period_id='p' AND account_code='2201'").fetch_one(db.pool()).await.unwrap();
        assert_eq!(credit, (0.3, 0.3));
        let future:f64=sqlx::query_scalar("SELECT opening_debit FROM account_balances WHERE period_id='next' AND account_code='1001'").fetch_one(db.pool()).await.unwrap();
        assert_eq!(future, 0.59);
        let before: Vec<crate::db::AccountBalance> =
            sqlx::query_as("SELECT * FROM account_balances ORDER BY id")
                .fetch_all(db.pool())
                .await
                .unwrap();
        sqlx::query("UPDATE voucher_entries SET amount=0.123 WHERE id='a1'")
            .execute(db.pool())
            .await
            .unwrap();
        let error = super::recalculate_balances("c".into(), token, db.clone())
            .await
            .unwrap_err();
        assert!(error.contains("精度"));
        let after: Vec<crate::db::AccountBalance> =
            sqlx::query_as("SELECT * FROM account_balances ORDER BY id")
                .fetch_all(db.pool())
                .await
                .unwrap();
        assert_eq!(
            serde_json::to_value(before).unwrap(),
            serde_json::to_value(after).unwrap(),
            "invalid source must roll back every partially recalculated balance"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "remove cent recalculation fixture");
    }
    #[test]
    fn local_voucher_totals_preserve_cents_and_reject_balanced_subcent_amounts() {
        let mut rows: Vec<crate::db::CreateVoucherEntryInput> =
            serde_json::from_value(serde_json::json!([
                {"account_code":"1001","account_name":"现金","direction":"debit","amount":0.1},
                {"account_code":"1001","account_name":"现金","direction":"debit","amount":0.2},
                {"account_code":"2201","account_name":"应付","direction":"credit","amount":0.3}
            ]))
            .unwrap();
        assert_eq!(super::validate_entries(&rows).unwrap(), (0.3, 0.3));
        rows[0].amount = 0.123;
        rows[1].amount = 0.177;
        assert!(super::validate_entries(&rows).unwrap_err().contains("精度"));
    }
    #[tokio::test]
    async fn saved_local_voucher_amounts_recheck_header_and_precision_before_approval() {
        let path =
            std::env::temp_dir().join(format!("voucher-cent-guard-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for sql in [
            "INSERT INTO companies(id,code,name) VALUES('c','CENT-GUARD','分位审核核对')",
            "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','c',2026,11,'2026-11-01','2026-11-30')",
            "INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES('w','c','J','记')",
            "INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,total_debit,total_credit) VALUES('v','c','p','w','记1',1,'2026-11-30',0.3,0.3)",
            "INSERT INTO voucher_entries(id,voucher_id,line_num,account_code,account_name,direction,amount) VALUES('e1','v',1,'1001','现金','debit',0.1),('e2','v',2,'1001','现金','debit',0.2),('e3','v',3,'2201','应付','credit',0.3)",
        ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
        let mut tx = db.pool().begin().await.unwrap();
        super::validate_saved_currency_entries("v", "c", &mut tx)
            .await
            .unwrap();
        tx.rollback().await.unwrap();
        sqlx::query("UPDATE vouchers SET total_debit=0.31 WHERE id='v'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut tx = db.pool().begin().await.unwrap();
        assert!(super::validate_saved_currency_entries("v", "c", &mut tx)
            .await
            .unwrap_err()
            .contains("表头"));
        tx.rollback().await.unwrap();
        sqlx::query("UPDATE vouchers SET total_debit=0.3 WHERE id='v'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("UPDATE voucher_entries SET amount=CASE id WHEN 'e1' THEN 0.123 WHEN 'e2' THEN 0.177 ELSE amount END WHERE voucher_id='v'").execute(db.pool()).await.unwrap();
        let mut tx = db.pool().begin().await.unwrap();
        assert!(super::validate_saved_currency_entries("v", "c", &mut tx)
            .await
            .unwrap_err()
            .contains("精度"));
        tx.rollback().await.unwrap();
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "remove cent approval guard fixture");
    }
}
