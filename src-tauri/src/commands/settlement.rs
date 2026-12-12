use crate::commands::auth::authenticated_actor;
use crate::db::{
    AccountAuxiliaryLink, AuxiliaryCategory, AuxiliaryItem, Database, DbPool, EntryAuxiliaryInput,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tauri::State;

// ── Data types ──────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct SettlementRule {
    pub id: String,
    pub company_id: String,
    pub name: String,
    pub rule_type: String,
    pub source_formula: Option<String>,
    pub target_account_code: Option<String>,
    pub voucher_word_id: Option<String>,
    pub summary_template: Option<String>,
    pub priority: i32,
    pub is_enabled: i32,
    #[sqlx(default)]
    pub has_history: i32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateSettlementRuleInput {
    pub company_id: String,
    pub name: String,
    pub rule_type: String,
    pub source_formula: Option<String>,
    pub target_account_code: Option<String>,
    pub voucher_word_id: Option<String>,
    pub summary_template: Option<String>,
    pub priority: Option<i32>,
    pub is_enabled: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateSettlementRuleInput {
    pub id: String,
    pub company_id: String,
    pub name: Option<String>,
    pub rule_type: Option<String>,
    pub source_formula: Option<String>,
    pub target_account_code: Option<String>,
    pub voucher_word_id: Option<String>,
    pub summary_template: Option<String>,
    pub priority: Option<i32>,
    pub is_enabled: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettlementPreviewEntry {
    pub account_code: String,
    pub account_name: String,
    pub direction: String,
    pub amount: f64,
    pub summary: String,
    pub auxiliary_items: Vec<EntryAuxiliaryInput>,
    pub auxiliary_label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettlementRulePreview {
    pub rule_id: String,
    pub rule_name: String,
    pub period_id: String,
    pub period_label: String,
    pub voucher_date: String,
    pub voucher_word_id: String,
    pub voucher_word_name: String,
    pub target_account_code: String,
    pub summary: String,
    pub entries: Vec<SettlementPreviewEntry>,
    pub total_debit: f64,
    pub total_credit: f64,
    pub total_amount: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettlementVoucherDraft {
    pub id: String,
    pub voucher_number: String,
    pub rule_id: String,
    pub total_debit: f64,
    pub total_credit: f64,
}

#[derive(Debug, sqlx::FromRow)]
struct SettlementAccountRow {
    code: String,
    name: String,
    account_type: String,
    is_detail: i32,
    is_enabled: i32,
}

#[derive(Debug, sqlx::FromRow)]
struct SettlementSourceEntryRow {
    id: String,
    account_code: String,
    direction: String,
    amount: f64,
    auxiliary_type: Option<String>,
    auxiliary_id: Option<String>,
}

struct SettlementAuxiliaries {
    links: Vec<AccountAuxiliaryLink>,
    categories: Vec<AuxiliaryCategory>,
    items: Vec<AuxiliaryItem>,
}
impl SettlementAuxiliaries {
    fn describe(&self, code: &str, values: &[(String, String)]) -> Result<String, String> {
        let mut seen = BTreeSet::new();
        let mut labels = Vec::new();
        for (category, item) in values {
            if !seen.insert(category)
                || !self
                    .links
                    .iter()
                    .any(|l| l.account_code == code && &l.auxiliary_category_id == category)
            {
                return Err(format!("结转来源科目 {code} 的辅助项目重复或未关联"));
            }
            let c = self
                .categories
                .iter()
                .find(|c| &c.id == category)
                .ok_or("结转辅助类别不属于当前账套")?;
            let i = self
                .items
                .iter()
                .find(|i| &i.id == item && &i.category_id == category && i.is_enabled == 1)
                .ok_or("结转辅助项目不属于当前账套、类别不匹配或已停用")?;
            labels.push(format!("{} · {} / {} · {}", c.code, c.name, i.code, i.name));
        }
        if self.links.iter().any(|l| {
            l.account_code == code && l.is_required == 1 && !seen.contains(&l.auxiliary_category_id)
        }) {
            return Err(format!(
                "结转科目 {code} 的必填辅助项目缺失，不能自动猜选项目"
            ));
        }
        Ok(if labels.is_empty() {
            "未设置辅助".into()
        } else {
            labels.join("；")
        })
    }
}

fn settlement_cents(value: f64) -> Result<i128, String> {
    let scaled = value * 100.0;
    if !value.is_finite()
        || value == 0.0
        || value.abs() > 1e15
        || (scaled - scaled.round()).abs() > f64::EPSILON * scaled.abs().max(1.0) * 8.0
    {
        return Err("结转来源分录金额必须有限、非零、至多两位小数且在支持范围内".to_string());
    }
    Ok(scaled.round() as i128)
}

async fn build_rule_preview(
    rule_id: &str,
    company_id: &str,
    period_id: &str,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<SettlementRulePreview, String> {
    let rule: SettlementRule = sqlx::query_as(
        "SELECT * FROM settlement_rules WHERE id = ? AND company_id = ? AND is_enabled = 1",
    )
    .bind(rule_id)
    .bind(company_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| format!("Database error: {}", e))?
    .ok_or_else(|| "结转规则不存在或未启用".to_string())?;

    let period: Option<(i32, i32, String, String)> = sqlx::query_as(
        "SELECT period_year, period_month, end_date, status FROM accounting_periods WHERE id = ? AND company_id = ?",
    )
    .bind(period_id)
    .bind(company_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| format!("Database error: {}", e))?;
    let (period_year, period_month, voucher_date, period_status) =
        period.ok_or_else(|| "会计期间不存在".to_string())?;
    if period_status != "open" {
        return Err("当前账期已结账，不能生成结转凭证".to_string());
    }

    let duplicate: Option<(String, String)> = sqlx::query_as(
        "SELECT id, voucher_number FROM vouchers WHERE company_id = ? AND period_id = ? AND settlement_rule_id = ? AND is_deleted = 0 AND status != 'reversed' LIMIT 1",
    )
    .bind(company_id)
    .bind(period_id)
    .bind(rule_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| format!("Database error: {}", e))?;
    if let Some((_, voucher_number)) = duplicate {
        return Err(format!(
            "当前账期已存在结转凭证 {}，请先处理已有凭证",
            voucher_number
        ));
    }

    let accounts: Vec<SettlementAccountRow> = sqlx::query_as(
        "SELECT ac.code, ac.name, ac.account_type, ac.is_detail, ac.is_enabled FROM account_codes ac WHERE ac.company_id = ? AND NOT EXISTS(SELECT 1 FROM account_codes child WHERE child.company_id=ac.company_id AND child.parent_code=ac.code)",
    )
    .bind(company_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| format!("Database error: {}", e))?;
    let account_by_code: BTreeMap<String, SettlementAccountRow> = accounts
        .into_iter()
        .filter(|account| account.is_detail == 1 && account.is_enabled == 1)
        .map(|account| (account.code.clone(), account))
        .collect();

    let known_codes = rule_account_codes(tx, company_id).await?;
    let target_code = target_identity(
        rule.target_account_code.as_deref().unwrap_or(""),
        &known_codes,
    );
    let target_account = account_by_code
        .get(&target_code)
        .ok_or_else(|| "目标科目不存在、已停用或不是明细科目".to_string())?;

    let source_codes: Vec<String> = if rule.rule_type == "profit_loss" {
        account_by_code
            .values()
            .filter(|account| {
                matches!(
                    account.account_type.as_str(),
                    "income" | "revenue" | "expense"
                )
            })
            .map(|account| account.code.clone())
            .collect()
    } else {
        let codes = parse_source_codes(rule.source_formula.as_deref().unwrap_or(""))?;
        if codes.is_empty() {
            return Err("非损益结转必须在取数规则中填写来源科目编码".to_string());
        }
        codes
    };
    if source_codes.contains(&target_code) {
        return Err("目标科目不能同时作为来源科目".to_string());
    }
    for code in &source_codes {
        if !account_by_code.contains_key(code) {
            return Err(format!("来源科目 {} 不存在、已停用或不是明细科目", code));
        }
    }

    let source_set: BTreeSet<&str> = source_codes.iter().map(String::as_str).collect();
    let rows: Vec<SettlementSourceEntryRow> = sqlx::query_as(
        r#"
        SELECT ve.id, ve.account_code, ve.direction, ve.amount, ve.auxiliary_type, ve.auxiliary_id
        FROM voucher_entries ve
        INNER JOIN vouchers v ON v.id = ve.voucher_id
        WHERE v.company_id = ? AND v.period_id = ? AND v.status IN ('approved', 'reversed')
          AND v.is_deleted = 0 AND v.is_settlement = 0 AND v.settlement_rule_id IS NULL
        "#,
    )
    .bind(company_id)
    .bind(period_id)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| format!("Database error: {}", e))?;
    let auxiliary = SettlementAuxiliaries {
        links: sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE company_id=?")
            .bind(company_id)
            .fetch_all(&mut **tx)
            .await
            .map_err(|e| e.to_string())?,
        categories: sqlx::query_as("SELECT * FROM auxiliary_categories WHERE company_id=?")
            .bind(company_id)
            .fetch_all(&mut **tx)
            .await
            .map_err(|e| e.to_string())?,
        items: sqlx::query_as("SELECT * FROM auxiliary_items WHERE company_id=?")
            .bind(company_id)
            .fetch_all(&mut **tx)
            .await
            .map_err(|e| e.to_string())?,
    };
    let auxiliary_rows:Vec<(String,String,String)>=sqlx::query_as("SELECT a.entry_id,a.auxiliary_category_id,a.auxiliary_item_id FROM voucher_entry_auxiliaries a JOIN voucher_entries e ON e.id=a.entry_id JOIN vouchers v ON v.id=e.voucher_id WHERE v.company_id=? AND v.period_id=? ORDER BY a.auxiliary_category_id,a.auxiliary_item_id").bind(company_id).bind(period_id).fetch_all(&mut **tx).await.map_err(|e|e.to_string())?;
    // Preserve the complete joint dimension key, even when opposite groups net to zero.
    let mut net_by_account: BTreeMap<(String, Vec<(String, String)>), i128> = BTreeMap::new();
    for row in rows {
        if !source_set.contains(row.account_code.as_str()) {
            continue;
        }
        if !matches!(row.direction.as_str(), "debit" | "credit") {
            return Err("结转来源分录方向无效".to_string());
        }
        let cents = settlement_cents(row.amount)?;
        if row.auxiliary_type.as_deref().is_some_and(|v| !v.is_empty())
            || row.auxiliary_id.as_deref().is_some_and(|v| !v.is_empty())
        {
            return Err("结转来源存在旧式辅助字段，请先核对并迁移真实辅助项目".into());
        }
        let values = auxiliary_rows
            .iter()
            .filter(|(entry, _, _)| entry == &row.id)
            .map(|(_, c, i)| (c.clone(), i.clone()))
            .collect::<Vec<_>>();
        auxiliary.describe(&row.account_code, &values)?;
        let signed = if row.direction == "debit" {
            cents
        } else {
            -cents
        };
        let net = net_by_account
            .entry((row.account_code, values))
            .or_default();
        *net = net
            .checked_add(signed)
            .ok_or_else(|| "结转来源合计超出范围".to_string())?;
    }
    let period_label = format!("{:04}-{:02}", period_year, period_month);
    let summary = rule
        .summary_template
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| format!("{}结转", rule.name))
        .replace("{期间}", &period_label)
        .replace("{账期}", &period_label);
    let mut entries = Vec::new();
    let mut debit_cents = 0i128;
    let mut credit_cents = 0i128;
    const MAX_CENTS: i128 = 100_000_000_000_000_000;
    for ((code, values), net) in net_by_account {
        if net == 0 {
            continue;
        }
        let absolute = net
            .checked_abs()
            .ok_or_else(|| "结转来源合计超出范围".to_string())?;
        if absolute > MAX_CENTS {
            return Err("结转来源合计超出范围".to_string());
        }
        let account = account_by_code
            .get(&code)
            .ok_or_else(|| format!("来源科目 {code} 不存在"))?;
        let direction = if net > 0 { "credit" } else { "debit" };
        if direction == "debit" {
            debit_cents = debit_cents
                .checked_add(absolute)
                .ok_or_else(|| "结转借方合计超出范围".to_string())?;
        } else {
            credit_cents = credit_cents
                .checked_add(absolute)
                .ok_or_else(|| "结转贷方合计超出范围".to_string())?;
        }
        entries.push(SettlementPreviewEntry {
            auxiliary_label: auxiliary.describe(&code, &values)?,
            auxiliary_items: values
                .into_iter()
                .map(|(c, i)| EntryAuxiliaryInput {
                    auxiliary_category_id: c,
                    auxiliary_item_id: i,
                })
                .collect(),
            account_code: code,
            account_name: account.name.clone(),
            direction: direction.to_string(),
            amount: absolute as f64 / 100.0,
            summary: summary.clone(),
        });
    }
    if entries.is_empty() {
        return Err("当前账期没有可结转的来源科目发生额".to_string());
    }
    if debit_cents > MAX_CENTS || credit_cents > MAX_CENTS {
        return Err("结转借贷合计金额超出范围".to_string());
    }
    let difference = debit_cents - credit_cents;
    if difference != 0 {
        entries.push(SettlementPreviewEntry {
            auxiliary_label: auxiliary.describe(&target_code, &[])?,
            auxiliary_items: Vec::new(),
            account_code: target_code.clone(),
            account_name: target_account.name.clone(),
            direction: if difference > 0 { "credit" } else { "debit" }.to_string(),
            amount: difference.abs() as f64 / 100.0,
            summary: summary.clone(),
        });
        if difference > 0 {
            credit_cents += difference;
        } else {
            debit_cents -= difference;
        }
    }
    if entries.len() < 2 || debit_cents != credit_cents {
        return Err("结转分录无法形成借贷平衡凭证".to_string());
    }
    let total_debit = debit_cents as f64 / 100.0;
    let total_credit = credit_cents as f64 / 100.0;

    let preferred_word = rule.voucher_word_id.as_deref().unwrap_or("").trim();
    let voucher_word: Option<(String, String)> = if preferred_word.is_empty() {
        sqlx::query_as(
            "SELECT id, word_name FROM voucher_words WHERE company_id = ? AND is_enabled = 1 ORDER BY word_code LIMIT 1",
        )
        .bind(company_id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(|e| format!("Database error: {}", e))?
    } else {
        sqlx::query_as(
            "SELECT id, word_name FROM voucher_words WHERE company_id = ? AND is_enabled = 1 AND (id = ? OR word_code = ? OR word_name = ?) LIMIT 1",
        )
        .bind(company_id)
        .bind(preferred_word)
        .bind(preferred_word)
        .bind(preferred_word)
        .fetch_optional(&mut **tx)
        .await
        .map_err(|e| format!("Database error: {}", e))?
    };
    let (voucher_word_id, voucher_word_name) =
        voucher_word.ok_or_else(|| "未找到可用凭证字".to_string())?;

    Ok(SettlementRulePreview {
        rule_id: rule.id,
        rule_name: rule.name,
        period_id: period_id.to_string(),
        period_label,
        voucher_date,
        voucher_word_id,
        voucher_word_name,
        target_account_code: target_code,
        summary,
        total_debit,
        total_credit,
        total_amount: total_debit.max(total_credit),
        entries,
    })
}

#[cfg(test)]
pub(crate) async fn ensure_settlement_rules_completed(
    pool: &DbPool,
    company_id: &str,
    period_id: &str,
) -> Result<(), String> {
    let mut transaction = pool.begin().await.map_err(|error| error.to_string())?;
    let result =
        ensure_settlement_rules_completed_in(&mut transaction, company_id, period_id).await;
    transaction
        .rollback()
        .await
        .map_err(|error| error.to_string())?;
    result
}

pub(crate) async fn ensure_settlement_rules_completed_in(
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    company_id: &str,
    period_id: &str,
) -> Result<(), String> {
    let rules: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, name FROM settlement_rules WHERE company_id = ? AND is_enabled = 1 ORDER BY priority, name",
    )
    .bind(company_id)
    .fetch_all(&mut **transaction)
    .await
    .map_err(|error| format!("读取启用的结转规则失败: {error}"))?;
    if rules.is_empty() {
        return Err("未配置启用的结转规则，不能结账".to_string());
    }

    let mut blockers = Vec::new();
    for (rule_id, rule_name) in rules {
        let active_status: Option<String> = sqlx::query_scalar(
            "SELECT status FROM vouchers WHERE company_id = ? AND period_id = ? AND settlement_rule_id = ? AND is_deleted = 0 AND status != 'reversed' ORDER BY created_at DESC LIMIT 1",
        )
        .bind(company_id)
        .bind(period_id)
        .bind(&rule_id)
        .fetch_optional(&mut **transaction)
        .await
        .map_err(|error| format!("读取结转凭证状态失败: {error}"))?;
        if active_status.as_deref() == Some("approved") {
            continue;
        }
        if let Some(status) = active_status {
            blockers.push(format!("{rule_name}（结转凭证状态：{status}）"));
            continue;
        }

        let preview = build_rule_preview(&rule_id, company_id, period_id, transaction).await;
        match preview {
            Ok(_) => blockers.push(format!("{rule_name}（待生成并审核结转凭证）")),
            Err(error) if error.contains("没有可结转的来源科目发生额") => {}
            Err(error) => blockers.push(format!("{rule_name}（{error}）")),
        }
    }

    if blockers.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "期末结转尚未完成，不能结账：{}",
            blockers.join("；")
        ))
    }
}

// ── CRUD commands ───────────────────────────────────────────

#[tauri::command]
pub async fn preview_settlement_rule(
    rule_id: String,
    company_id: String,
    period_id: String,
    db: State<'_, Database>,
) -> Result<SettlementRulePreview, String> {
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    let preview = build_rule_preview(&rule_id, &company_id, &period_id, &mut tx).await?;
    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;
    Ok(preview)
}

#[tauri::command]
pub async fn create_settlement_voucher_draft(
    rule_id: String,
    company_id: String,
    period_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<SettlementVoucherDraft, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("Transaction error: {}", e))?;
    let preview = build_rule_preview(&rule_id, &company_id, &period_id, &mut tx).await?;

    let last_sequence: Option<(Option<i32>,)> = sqlx::query_as(
        "SELECT MAX(sequence_num) FROM vouchers WHERE company_id = ? AND period_id = ? AND voucher_word_id = ?",
    )
    .bind(&company_id)
    .bind(&period_id)
    .bind(&preview.voucher_word_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("Database error: {}", e))?;
    let sequence_num = last_sequence.and_then(|row| row.0).unwrap_or(0) + 1;
    let voucher_number = format!("{}字第{:03}号", preview.voucher_word_name, sequence_num);
    let voucher_id = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let reference_number = format!("JZ-{}-{}", preview.period_label, preview.rule_id);

    sqlx::query(
        r#"
        INSERT INTO vouchers (
            id, company_id, period_id, voucher_word_id, voucher_number, sequence_num,
            voucher_date, summary, attachment_count, status, total_debit, total_credit,
            version, created_by, created_at, reference_number, is_settlement, settlement_rule_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'draft', ?, ?, 1, ?, ?, ?, 1, ?)
        "#,
    )
    .bind(&voucher_id)
    .bind(&company_id)
    .bind(&period_id)
    .bind(&preview.voucher_word_id)
    .bind(&voucher_number)
    .bind(sequence_num)
    .bind(&preview.voucher_date)
    .bind(&preview.summary)
    .bind(preview.total_debit)
    .bind(preview.total_credit)
    .bind(&actor)
    .bind(&now)
    .bind(&reference_number)
    .bind(&preview.rule_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to create settlement voucher: {}", e))?;

    for (index, entry) in preview.entries.iter().enumerate() {
        let entry_id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            r#"
            INSERT INTO voucher_entries (
                id, voucher_id, line_num, account_code, account_name, direction, amount, summary
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(&entry_id)
        .bind(&voucher_id)
        .bind(index as i32 + 1)
        .bind(&entry.account_code)
        .bind(&entry.account_name)
        .bind(&entry.direction)
        .bind(entry.amount)
        .bind(&entry.summary)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Failed to create settlement voucher entry: {}", e))?;
        for item in &entry.auxiliary_items {
            sqlx::query("INSERT INTO voucher_entry_auxiliaries(id,entry_id,auxiliary_category_id,auxiliary_item_id) VALUES(?,?,?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&entry_id).bind(&item.auxiliary_category_id).bind(&item.auxiliary_item_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
        }
    }

    let log_data = serde_json::json!({
        "rule_id": preview.rule_id,
        "period_id": preview.period_id,
        "reference_number": reference_number,
    })
    .to_string();
    sqlx::query(
        "INSERT INTO voucher_logs (id, voucher_id, operation_type, after_data, operator_id) VALUES (?, ?, 'settlement_create', ?, ?)",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(&voucher_id)
    .bind(log_data)
    .bind(&actor)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Failed to write settlement audit log: {}", e))?;

    // Read after all writes, including audit triggers, before committing the draft.
    let header: crate::db::Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id=?")
        .bind(&voucher_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if header.company_id != company_id
        || header.period_id != period_id
        || header.voucher_word_id != preview.voucher_word_id
        || header.voucher_number != voucher_number
        || header.sequence_num != sequence_num
        || header.voucher_date != preview.voucher_date
        || header.summary.as_deref() != Some(&preview.summary)
        || header.total_debit != preview.total_debit
        || header.total_credit != preview.total_credit
        || header.status != "draft"
        || header.is_deleted != 0
        || header.is_settlement != 1
        || header.settlement_rule_id.as_deref() != Some(&preview.rule_id)
        || header.currency_revaluation_batch_id.is_some()
    {
        return Err("结转草稿表头回读不一致，已回滚".into());
    }
    let saved: Vec<crate::db::VoucherEntry> =
        sqlx::query_as("SELECT * FROM voucher_entries WHERE voucher_id=? ORDER BY line_num")
            .bind(&voucher_id)
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if saved.len() != preview.entries.len() {
        return Err("结转草稿分录回读数量不一致，已回滚".into());
    }
    for (index, (row, expected)) in saved.iter().zip(&preview.entries).enumerate() {
        let actual:Vec<(String,String)>=sqlx::query_as("SELECT auxiliary_category_id,auxiliary_item_id FROM voucher_entry_auxiliaries WHERE entry_id=? ORDER BY auxiliary_category_id,auxiliary_item_id").bind(&row.id).fetch_all(&mut *tx).await.map_err(|e|e.to_string())?;
        let wanted = expected
            .auxiliary_items
            .iter()
            .map(|a| (a.auxiliary_category_id.clone(), a.auxiliary_item_id.clone()))
            .collect::<Vec<_>>();
        if row.line_num != index as i32 + 1
            || row.account_code != expected.account_code
            || row.account_name != expected.account_name
            || row.direction != expected.direction
            || row.amount != expected.amount
            || row.summary.as_deref() != Some(&expected.summary)
            || row.currency_id.is_some()
            || row.original_amount.is_some()
            || row.exchange_rate.is_some()
            || row.auxiliary_type.is_some()
            || row.auxiliary_id.is_some()
            || actual != wanted
        {
            return Err("结转草稿分录或联合辅助回读不一致，已回滚".into());
        }
    }

    tx.commit()
        .await
        .map_err(|e| format!("Commit error: {}", e))?;

    Ok(SettlementVoucherDraft {
        id: voucher_id,
        voucher_number,
        rule_id: preview.rule_id,
        total_debit: preview.total_debit,
        total_credit: preview.total_credit,
    })
}

const RULE_SELECT: &str = "SELECT sr.*, EXISTS(SELECT 1 FROM vouchers v WHERE v.settlement_rule_id=sr.id) AS has_history FROM settlement_rules sr";

fn optional_text(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

pub(super) fn parse_source_codes(value: &str) -> Result<Vec<String>, String> {
    let raw = value.trim();
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    let codes: Vec<String> = if raw.starts_with('[') {
        serde_json::from_str(raw).map_err(|_| "来源科目列表格式损坏".to_string())?
    } else {
        let raw = raw
            .strip_prefix("来源科目：")
            .or_else(|| raw.strip_prefix("来源科目:"))
            .unwrap_or(raw);
        raw.split(|character: char| {
            character.is_whitespace() || matches!(character, ',' | '，' | '、' | ';' | '；')
        })
        .filter(|part| !part.is_empty())
        .map(str::to_string)
        .collect()
    };
    let mut unique = BTreeSet::new();
    for code in &codes {
        if code.is_empty()
            || code.chars().count() > 64
            || code.trim() != code
            || code.chars().any(char::is_control)
            || (!raw.starts_with('[')
                && !code.chars().all(|character| {
                    character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | '-')
                }))
        {
            return Err("来源科目编码不支持算式，请明确选择实际科目".to_string());
        }
        if !unique.insert(code.clone()) {
            return Err("来源科目重复".to_string());
        }
    }
    Ok(codes)
}

fn target_code(value: &str) -> String {
    let raw = value.trim();
    let first = raw.split_whitespace().next().unwrap_or("");
    if first.chars().all(|c| c.is_ascii_digit()) && (3..=12).contains(&first.len()) {
        first.to_string()
    } else {
        raw.to_string()
    }
}

async fn rule_account_codes(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    company_id: &str,
) -> Result<BTreeSet<String>, String> {
    let codes: Vec<String> =
        sqlx::query_scalar("SELECT code FROM account_codes WHERE company_id=?")
            .bind(company_id)
            .fetch_all(&mut **tx)
            .await
            .map_err(|e| format!("读取实际科目编码失败: {e}"))?;
    Ok(codes.into_iter().collect())
}

fn target_identity(value: &str, known: &BTreeSet<String>) -> String {
    if known.contains(value.trim()) {
        value.trim().to_string()
    } else {
        target_code(value)
    }
}

fn rule_definition(rule: &SettlementRule, known: &BTreeSet<String>) -> serde_json::Value {
    let sources = if rule.rule_type == "profit_loss" {
        serde_json::Value::Null
    } else {
        match parse_source_codes(rule.source_formula.as_deref().unwrap_or("")) {
            Ok(mut codes) => {
                codes.sort();
                serde_json::json!(codes)
            }
            Err(_) => serde_json::json!(rule.source_formula),
        }
    };
    serde_json::json!([
        rule.rule_type,
        sources,
        target_identity(rule.target_account_code.as_deref().unwrap_or(""), known),
        rule.voucher_word_id,
        rule.summary_template
    ])
}

async fn load_rule(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    id: &str,
    company_id: &str,
) -> Result<SettlementRule, String> {
    sqlx::query_as(&format!("{RULE_SELECT} WHERE sr.id=? AND sr.company_id=?"))
        .bind(id)
        .bind(company_id)
        .fetch_optional(&mut **tx)
        .await
        .map_err(|error| format!("读取结转规则失败: {error}"))?
        .ok_or_else(|| "结转规则不存在或不属于当前账套".to_string())
}

async fn validate_rule(
    rule: &mut SettlementRule,
    existing: Option<&SettlementRule>,
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), String> {
    rule.name = rule.name.trim().to_string();
    rule.source_formula = optional_text(rule.source_formula.take());
    rule.target_account_code = optional_text(rule.target_account_code.take());
    rule.voucher_word_id = optional_text(rule.voucher_word_id.take());
    rule.summary_template = optional_text(rule.summary_template.take());
    if rule.name.is_empty()
        || rule.name.chars().count() > 100
        || !matches!(
            rule.rule_type.as_str(),
            "profit_loss" | "depreciation" | "tax_accrual" | "custom"
        )
        || !(0..=9999).contains(&rule.priority)
        || ![0, 1].contains(&rule.is_enabled)
        || rule
            .summary_template
            .as_deref()
            .unwrap_or("")
            .chars()
            .count()
            > 500
        || rule.source_formula.as_deref().unwrap_or("").len() > 8192
    {
        return Err("结转规则名称、类型、顺序、状态或文本长度无效".to_string());
    }
    let company: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM companies WHERE id=? AND is_deleted=0)")
            .bind(&rule.company_id)
            .fetch_one(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
    if !company {
        return Err("结转规则账套不存在".to_string());
    }
    let duplicate: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM settlement_rules WHERE company_id=? AND name=? AND id!=?)",
    )
    .bind(&rule.company_id)
    .bind(&rule.name)
    .bind(&rule.id)
    .fetch_one(&mut **tx)
    .await
    .map_err(|e| e.to_string())?;
    if duplicate {
        return Err("规则名称已存在".to_string());
    }
    let known_codes = rule_account_codes(tx, &rule.company_id).await?;
    if let Some(old) = existing {
        let unchanged = rule_definition(old, &known_codes) == rule_definition(rule, &known_codes);
        if old.has_history == 1 && !unchanged {
            return Err("规则已有历史凭证，不能改写原会计定义；请新建后续规则".to_string());
        }
        if unchanged && rule.is_enabled == 0 {
            return Ok(());
        }
    }
    let accounts:Vec<SettlementAccountRow>=sqlx::query_as("SELECT ac.code,ac.name,ac.account_type,ac.is_detail,ac.is_enabled FROM account_codes ac WHERE ac.company_id=? AND ac.is_detail=1 AND ac.is_enabled=1 AND NOT EXISTS(SELECT 1 FROM account_codes child WHERE child.company_id=ac.company_id AND child.parent_code=ac.code)")
        .bind(&rule.company_id).fetch_all(&mut **tx).await.map_err(|e|format!("读取结转科目失败: {e}"))?;
    let target = target_identity(
        rule.target_account_code.as_deref().unwrap_or(""),
        &known_codes,
    );
    if !accounts.iter().any(|row| row.code == target) {
        return Err("目标科目不存在、已停用或不是结构末级科目".to_string());
    }
    let sources = if rule.rule_type == "profit_loss" {
        accounts
            .iter()
            .filter(|row| matches!(row.account_type.as_str(), "income" | "revenue" | "expense"))
            .map(|row| row.code.clone())
            .collect()
    } else {
        parse_source_codes(rule.source_formula.as_deref().unwrap_or(""))?
    };
    if rule.rule_type != "profit_loss" && sources.is_empty() {
        return Err("请选择至少一个来源科目".to_string());
    }
    if sources.contains(&target) {
        return Err("目标科目不能同时作为来源科目".to_string());
    }
    if sources
        .iter()
        .any(|code| !accounts.iter().any(|row| &row.code == code))
    {
        return Err("来源科目不存在、已停用或不是结构末级科目".to_string());
    }
    if let Some(word) = &rule.voucher_word_id {
        let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM voucher_words WHERE company_id=? AND is_enabled=1 AND (id=? OR word_code=? OR word_name=?)").bind(&rule.company_id).bind(word).bind(word).bind(word).fetch_one(&mut **tx).await.map_err(|e|e.to_string())?;
        if count != 1 {
            return Err("凭证字不存在、已停用或不属于当前账套".to_string());
        }
    }
    rule.target_account_code = Some(target);
    rule.source_formula = if rule.rule_type == "profit_loss" {
        None
    } else {
        Some(serde_json::to_string(&sources).map_err(|e| e.to_string())?)
    };
    if rule.source_formula.as_deref().unwrap_or("").len() > 8192 {
        return Err("来源科目列表过长".to_string());
    }
    Ok(())
}

async fn rule_audit(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    rule: &SettlementRule,
    old: Option<&SettlementRule>,
    action: &str,
    actor: &str,
) -> Result<(), String> {
    let detail = serde_json::json!({"before":old,"after":if action=="删除"{None}else{Some(rule)}})
        .to_string();
    sqlx::query("INSERT INTO operation_audit_logs (id,company_id,module_name,action,object_ref,risk_level,result,detail,operator,created_at) VALUES (?,?,'结转规则',?,?,'high','success',?,?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(&rule.company_id).bind(action).bind(&rule.id).bind(detail).bind(actor).bind(chrono::Utc::now().to_rfc3339())
        .execute(&mut **tx).await.map_err(|e|format!("写入结转规则审计失败: {e}"))?;
    Ok(())
}

async fn create_rule_record(
    input: CreateSettlementRuleInput,
    pool: &DbPool,
    actor: &str,
) -> Result<SettlementRule, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let mut rule = SettlementRule {
        id: uuid::Uuid::new_v4().to_string(),
        company_id: input.company_id,
        name: input.name,
        rule_type: input.rule_type,
        source_formula: input.source_formula,
        target_account_code: input.target_account_code,
        voucher_word_id: input.voucher_word_id,
        summary_template: input.summary_template,
        priority: input.priority.unwrap_or(10),
        is_enabled: input.is_enabled.unwrap_or(1),
        has_history: 0,
    };
    validate_rule(&mut rule, None, &mut tx).await?;
    sqlx::query("INSERT INTO settlement_rules (id,company_id,name,rule_type,source_formula,target_account_code,voucher_word_id,summary_template,priority,is_enabled) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .bind(&rule.id).bind(&rule.company_id).bind(&rule.name).bind(&rule.rule_type).bind(&rule.source_formula).bind(&rule.target_account_code).bind(&rule.voucher_word_id).bind(&rule.summary_template).bind(rule.priority).bind(rule.is_enabled)
        .execute(&mut *tx).await.map_err(|e|format!("保存结转规则失败: {e}"))?;
    rule_audit(&mut tx, &rule, None, "新增", actor).await?;
    let result = load_rule(&mut tx, &rule.id, &rule.company_id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}

async fn update_rule_record(
    input: UpdateSettlementRuleInput,
    pool: &DbPool,
    actor: &str,
) -> Result<SettlementRule, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let old = load_rule(&mut tx, &input.id, &input.company_id).await?;
    let mut rule = SettlementRule {
        id: old.id.clone(),
        company_id: old.company_id.clone(),
        name: input.name.unwrap_or_else(|| old.name.clone()),
        rule_type: input.rule_type.unwrap_or_else(|| old.rule_type.clone()),
        source_formula: input.source_formula.or_else(|| old.source_formula.clone()),
        target_account_code: input
            .target_account_code
            .or_else(|| old.target_account_code.clone()),
        voucher_word_id: input
            .voucher_word_id
            .or_else(|| old.voucher_word_id.clone()),
        summary_template: input
            .summary_template
            .or_else(|| old.summary_template.clone()),
        priority: input.priority.unwrap_or(old.priority),
        is_enabled: input.is_enabled.unwrap_or(old.is_enabled),
        has_history: old.has_history,
    };
    validate_rule(&mut rule, Some(&old), &mut tx).await?;
    let result=sqlx::query("UPDATE settlement_rules SET name=?,rule_type=?,source_formula=?,target_account_code=?,voucher_word_id=?,summary_template=?,priority=?,is_enabled=? WHERE id=? AND company_id=?")
        .bind(&rule.name).bind(&rule.rule_type).bind(&rule.source_formula).bind(&rule.target_account_code).bind(&rule.voucher_word_id).bind(&rule.summary_template).bind(rule.priority).bind(rule.is_enabled).bind(&rule.id).bind(&rule.company_id)
        .execute(&mut *tx).await.map_err(|e|format!("保存结转规则失败: {e}"))?;
    if result.rows_affected() != 1 {
        return Err("结转规则状态已变更，请刷新".to_string());
    }
    rule_audit(&mut tx, &rule, Some(&old), "修改", actor).await?;
    let result = load_rule(&mut tx, &rule.id, &rule.company_id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}

async fn delete_rule_record(
    id: &str,
    company_id: &str,
    pool: &DbPool,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let rule = load_rule(&mut tx, id, company_id).await?;
    if rule.has_history == 1 {
        return Err("规则已有历史凭证，不能删除；可停用后新建后续规则".to_string());
    }
    let deleted = sqlx::query("DELETE FROM settlement_rules WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if deleted.rows_affected() != 1 {
        return Err("规则状态已变更，请刷新".to_string());
    }
    rule_audit(&mut tx, &rule, Some(&rule), "删除", actor).await?;
    let remains: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM settlement_rules WHERE id=?)")
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if remains {
        return Err("删除结转规则回读失败".to_string());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_settlement_rules(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<SettlementRule>, String> {
    sqlx::query_as(&format!(
        "{RULE_SELECT} WHERE sr.company_id=? ORDER BY sr.priority,sr.name"
    ))
    .bind(company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("读取结转规则失败: {e}"))
}

#[tauri::command]
pub async fn create_settlement_rule(
    input: CreateSettlementRuleInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<SettlementRule, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    create_rule_record(input, db.pool(), &actor).await
}

#[tauri::command]
pub async fn update_settlement_rule(
    input: UpdateSettlementRuleInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<SettlementRule, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    update_rule_record(input, db.pool(), &actor).await
}

#[tauri::command]
pub async fn delete_settlement_rule(
    id: String,
    company_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    delete_rule_record(&id, &company_id, db.pool(), &actor).await
}

#[cfg(test)]
mod settings_tests {
    use super::*;

    async fn fixture() -> (Database, std::path::PathBuf) {
        let path =
            std::env::temp_dir().join(format!("settlement-settings-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for sql in [
            "INSERT INTO companies (id,code,name) VALUES ('c','C','隔离规则验收'),('other','O','另一账套')",
            "INSERT INTO accounting_periods (id,company_id,period_year,period_month,start_date,end_date) VALUES ('p','c',2026,11,'2026-11-01','2026-11-30')",
            "INSERT INTO voucher_words (id,company_id,word_code,word_name) VALUES ('word','c','记','记'),('foreign-word','other','记','记')",
            "INSERT INTO account_codes (company_id,code,name,account_type,normal_balance,level,is_detail,is_enabled,parent_code) VALUES ('c','REV','收入','income','credit',1,1,1,NULL),('c','TARGET','本年利润','equity','credit',1,1,1,NULL),('c','PARENT','误标末级父科目','asset','debit',1,1,1,NULL),('c','CHILD','下级','asset','debit',2,1,1,'PARENT')",
        ] { sqlx::query(sql).execute(db.pool()).await.unwrap(); }
        (db, path)
    }

    fn create_input(name: &str) -> CreateSettlementRuleInput {
        serde_json::from_value(serde_json::json!({"company_id":"c","name":name,"rule_type":"custom","source_formula":"[\"REV\"]","target_account_code":"TARGET","voucher_word_id":"word","priority":10,"is_enabled":0})).unwrap()
    }

    #[tokio::test]
    async fn rule_target_identity_prefers_an_actual_account_over_a_numeric_prefix() {
        let (db, path) = fixture().await;
        sqlx::query("INSERT INTO account_codes (company_id,code,name,account_type,normal_balance,level,is_detail,is_enabled) VALUES ('c','331','另一科目','equity','credit',1,1,1),('c','331 ABC','实际自定义科目','equity','credit',1,1,1)").execute(db.pool()).await.unwrap();
        let mut input = create_input("精确科目");
        input.target_account_code = Some("331 ABC".into());
        let saved = create_rule_record(input, db.pool(), "操作者")
            .await
            .unwrap();
        let target = saved.target_account_code.clone();
        sqlx::query("INSERT INTO vouchers (id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,is_settlement,settlement_rule_id) VALUES ('v','c','p','word','记1',1,'2026-11-30','draft',1,?)").bind(&saved.id).execute(db.pool()).await.unwrap();
        let update = serde_json::from_value(
            serde_json::json!({"id":saved.id,"company_id":"c","target_account_code":"331"}),
        )
        .unwrap();
        let result = update_rule_record(update, db.pool(), "操作者").await;
        finish(db, path).await;
        assert_eq!(target.as_deref(), Some("331 ABC"));
        assert!(
            result.is_err(),
            "distinct actual accounts shared a legacy prefix"
        );
    }

    #[tokio::test]
    async fn rule_preview_preserves_signed_cents_and_rejects_subcent_sources() {
        let (db, path) = fixture().await;
        let rule = create_rule_record(create_input("净发生额"), db.pool(), "操作者")
            .await
            .unwrap();
        sqlx::query("UPDATE settlement_rules SET is_enabled=1 WHERE id=?")
            .bind(&rule.id)
            .execute(db.pool())
            .await
            .unwrap();
        for sql in ["INSERT INTO vouchers (id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status) VALUES ('positive','c','p','word','记1',1,'2026-11-01','approved'),('red','c','p','word','记2',2,'2026-11-02','approved')","INSERT INTO voucher_entries (id,voucher_id,line_num,account_code,account_name,direction,amount) VALUES ('pos','positive',1,'REV','收入','credit',0.29),('red','red',1,'REV','收入','credit',-0.28)"] {sqlx::query(sql).execute(db.pool()).await.unwrap();}
        let mut tx = db.pool().begin().await.unwrap();
        let preview = build_rule_preview(&rule.id, "c", "p", &mut tx)
            .await
            .unwrap();
        assert_eq!(preview.total_debit, 0.01);
        tx.rollback().await.unwrap();
        sqlx::query("UPDATE voucher_entries SET amount=0.001 WHERE id='red'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut tx = db.pool().begin().await.unwrap();
        let invalid = build_rule_preview(&rule.id, "c", "p", &mut tx).await;
        tx.rollback().await.unwrap();
        finish(db, path).await;
        assert!(invalid.is_err(), "subcent source was silently rounded");
    }

    async fn finish(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(
            &path,
            "removes isolated settlement settings database",
        );
    }

    #[tokio::test]
    async fn rule_settings_validate_disabled_creation_company_words_and_structural_leaves() {
        let (db, path) = fixture().await;
        let saved = create_rule_record(create_input("原规则"), db.pool(), "真实规则操作者")
            .await
            .unwrap();
        assert_eq!(saved.is_enabled, 0);
        assert_eq!(saved.source_formula.as_deref(), Some("[\"REV\"]"));
        for change in [
            serde_json::json!({"target_account_code":"PARENT"}),
            serde_json::json!({"target_account_code":"REV"}),
            serde_json::json!({"source_formula":"6602 * 0.1"}),
            serde_json::json!({"voucher_word_id":"foreign-word"}),
            serde_json::json!({"priority":-1}),
            serde_json::json!({"is_enabled":3}),
            serde_json::json!({"name":"原规则"}),
        ] {
            let mut value=serde_json::to_value(serde_json::json!({"company_id":"c","name":"新规则","rule_type":"custom","source_formula":"[\"REV\"]","target_account_code":"TARGET","priority":20,"is_enabled":0})).unwrap();
            value
                .as_object_mut()
                .unwrap()
                .extend(change.as_object().unwrap().clone());
            let input = serde_json::from_value(value).unwrap();
            assert!(create_rule_record(input, db.pool(), "实际操作者")
                .await
                .is_err());
        }
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM settlement_rules")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 1);
        let actor: String = sqlx::query_scalar(
            "SELECT operator FROM operation_audit_logs WHERE module_name='结转规则'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(actor, "真实规则操作者");
        finish(db, path).await;
    }

    #[tokio::test]
    async fn used_rule_definition_is_immutable_including_deleted_and_reversed_vouchers() {
        let (db, path) = fixture().await;
        let row = create_rule_record(create_input("历史规则"), db.pool(), "实际操作者")
            .await
            .unwrap();
        sqlx::query("INSERT INTO vouchers (id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,is_deleted,is_settlement,settlement_rule_id) VALUES ('v','c','p','word','记1',1,'2026-11-30','reversed',1,1,?)").bind(&row.id).execute(db.pool()).await.unwrap();
        let bad: UpdateSettlementRuleInput = serde_json::from_value(
            serde_json::json!({"id":row.id,"company_id":"c","target_account_code":"CHILD"}),
        )
        .unwrap();
        assert!(update_rule_record(bad, db.pool(), "实际操作者")
            .await
            .unwrap_err()
            .contains("历史凭证"));
        let good:UpdateSettlementRuleInput=serde_json::from_value(serde_json::json!({"id":row.id,"company_id":"c","name":"历史改名","priority":20,"is_enabled":0})).unwrap();
        let updated = update_rule_record(good, db.pool(), "更新操作者")
            .await
            .unwrap();
        assert_eq!(updated.name, "历史改名");
        assert_eq!(updated.has_history, 1);
        assert_eq!(updated.target_account_code.as_deref(), Some("TARGET"));
        assert!(delete_rule_record(&row.id, "c", db.pool(), "实际操作者")
            .await
            .unwrap_err()
            .contains("历史凭证"));
        assert!(
            delete_rule_record(&row.id, "other", db.pool(), "实际操作者")
                .await
                .is_err()
        );
        finish(db, path).await;
    }

    #[tokio::test]
    async fn rule_write_and_audit_readback_failures_roll_back_the_entire_change() {
        let (db, path) = fixture().await;
        sqlx::query("CREATE TRIGGER rule_insert_readback AFTER INSERT ON settlement_rules WHEN NEW.name='回读失败' BEGIN DELETE FROM settlement_rules WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        assert!(
            create_rule_record(create_input("回读失败"), db.pool(), "操作者")
                .await
                .is_err()
        );
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='结转规则'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(count, 0);
        let row = create_rule_record(create_input("原规则"), db.pool(), "操作者")
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER rule_update_readback AFTER UPDATE ON settlement_rules WHEN NEW.name='回读失败' BEGIN DELETE FROM settlement_rules WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let update = serde_json::from_value(
            serde_json::json!({"id":row.id,"company_id":"c","name":"回读失败"}),
        )
        .unwrap();
        assert!(update_rule_record(update, db.pool(), "操作者")
            .await
            .is_err());
        let name: String = sqlx::query_scalar("SELECT name FROM settlement_rules WHERE id=?")
            .bind(&row.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(name, "原规则");
        sqlx::query("CREATE TRIGGER rule_audit_failure BEFORE INSERT ON operation_audit_logs WHEN NEW.action='删除' AND NEW.module_name='结转规则' BEGIN SELECT RAISE(ABORT,'forced audit failure'); END").execute(db.pool()).await.unwrap();
        assert!(delete_rule_record(&row.id, "c", db.pool(), "操作者")
            .await
            .is_err());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM settlement_rules WHERE id=?")
            .bind(&row.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 1);
        finish(db, path).await;
    }
}

#[cfg(test)]
mod close_guard_tests {
    use super::{ensure_settlement_rules_completed, parse_source_codes, target_code};
    use crate::db::Database;

    #[test]
    fn settlement_rules_accept_three_digit_cooperative_account_codes() {
        assert_eq!(
            parse_source_codes("[\"331\",\"REV\"]").unwrap(),
            vec!["331".to_string(), "REV".to_string()]
        );
        assert_eq!(target_code("331 本年盈余"), "331");
        assert!(parse_source_codes("6602 * 0.1").is_err());
        assert_eq!(
            parse_source_codes("[\"实际科目编码\"]").unwrap(),
            vec!["实际科目编码"]
        );
    }

    #[tokio::test]
    async fn enabled_rule_with_activity_requires_an_approved_settlement_voucher() {
        let data_dir = std::env::temp_dir().join(format!(
            "settlement-close-guard-test-{}",
            uuid::Uuid::new_v4()
        ));
        let database = Database::new(data_dir.clone())
            .await
            .expect("initializes settlement close-guard database");
        for statement in [
            "INSERT INTO companies (id, code, name, accounting_system) VALUES ('c1', 'C1', '结转门禁测试', 'small_enterprise')",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('p1', 'c1', 2026, 10, '2026-10-01', '2026-10-31')",
            "INSERT INTO voucher_words (id, company_id, word_code, word_name) VALUES ('w1', 'c1', '记', '记')",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, level, is_detail) VALUES ('c1', '1001', '库存现金', 'asset', 'debit', 1, 1)",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, level, is_detail) VALUES ('c1', '3103', '本年利润', 'equity', 'credit', 1, 1)",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, level, is_detail) VALUES ('c1', '5001', '主营业务收入', 'income', 'credit', 1, 1)",
            "INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num, voucher_date, status, total_debit, total_credit) VALUES ('v1', 'c1', 'p1', 'w1', '记-1', 1, '2026-10-10', 'approved', 20, 20)",
            "INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name, direction, amount) VALUES ('e1', 'v1', 1, '1001', '库存现金', 'debit', 20)",
            "INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name, direction, amount) VALUES ('e2', 'v1', 2, '5001', '主营业务收入', 'credit', 20)",
            "INSERT INTO settlement_rules (id, company_id, name, rule_type, target_account_code, priority, is_enabled) VALUES ('r1', 'c1', '损益结转', 'profit_loss', '3103', 10, 1)",
        ] {
            sqlx::query(statement)
                .execute(database.pool())
                .await
                .expect("seeds settlement close-guard data");
        }

        let error = ensure_settlement_rules_completed(database.pool(), "c1", "p1")
            .await
            .expect_err("unsettled activity must block period close");
        assert!(error.contains("损益结转"));

        sqlx::query(
            "INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num, voucher_date, status, total_debit, total_credit, is_settlement, settlement_rule_id) VALUES ('v2', 'c1', 'p1', 'w1', '记-2', 2, '2026-10-31', 'approved', 20, 20, 1, 'r1')",
        )
        .execute(database.pool())
        .await
        .expect("seeds approved settlement voucher");

        ensure_settlement_rules_completed(database.pool(), "c1", "p1")
            .await
            .expect("approved settlement voucher completes the enabled rule");

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(
            &data_dir,
            "removes settlement close-guard database",
        );
    }
}
