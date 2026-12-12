use super::{
    currency_amounts::base_value, currency_dimensions::Selection, currency_opening::cents,
    currency_valuation_sources as book,
};
use crate::db::{AccountCode, Database, VoucherWord};
use num_bigint::{BigInt, Sign};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use std::collections::BTreeSet;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreviewInput {
    pub company_id: String,
    pub period_id: String,
    pub expected_fingerprint: String,
    pub expected_word: VoucherWord,
    pub voucher_date: String,
    pub offset_account_code: String,
    pub offset_auxiliary_items: Vec<Selection>,
    pub source: String,
    pub acknowledge_manual: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Basis {
    pub position_key: String,
    pub account_code: String,
    pub currency_id: String,
    pub auxiliary_items: Vec<Selection>,
    pub original_balance: f64,
    pub base_balance: f64,
    pub adjusted_balance: f64,
    pub difference: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Exclusion {
    pub position_key: String,
    pub account_code: String,
    pub currency_id: Option<String>,
    pub status: String,
    pub auxiliary_items: Vec<Selection>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannedEntry {
    pub line_num: usize,
    pub position_key: String,
    pub role: String,
    pub account_code: String,
    pub account_name: String,
    pub auxiliary_items: Vec<Selection>,
    pub direction: String,
    pub amount: f64,
    pub currency_id: Option<String>,
    pub original_amount: Option<f64>,
    pub exchange_rate: Option<f64>,
    pub carrying_currency_id: Option<String>,
    pub original_quantity_change: Option<f64>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preview {
    pub input: PreviewInput,
    pub word: VoucherWord,
    pub offset_account: AccountCode,
    pub positions: Vec<Basis>,
    pub exclusions: Vec<Exclusion>,
    pub lines: Vec<PlannedEntry>,
    pub total_debit: f64,
    pub total_credit: f64,
    pub status: String,
    pub plan_fingerprint: String,
    pub checked_at: String,
}
fn leaf<'a>(source: &'a book::Source, code: &str) -> Result<&'a AccountCode, String> {
    let a = source
        .accounts
        .iter()
        .find(|a| a.code == code)
        .ok_or("调汇科目不存在")?;
    if a.company_id != source.company_id
        || a.is_enabled != 1
        || a.is_detail != 1
        || source
            .accounts
            .iter()
            .any(|r| r.parent_code.as_deref() == Some(code))
    {
        return Err("调汇须使用本账套已启用结构末级科目".into());
    }
    Ok(a)
}
fn dimensions(source: &book::Source, code: &str, items: &[Selection]) -> Result<(), String> {
    let mut categories = BTreeSet::new();
    for i in items {
        if !categories.insert(&i.auxiliary_category_id)
            || !source.links.iter().any(|l| {
                l.company_id == source.company_id
                    && l.account_code == code
                    && l.auxiliary_category_id == i.auxiliary_category_id
            })
            || !source
                .categories
                .iter()
                .any(|c| c.id == i.auxiliary_category_id && c.company_id == source.company_id)
            || !source.items.iter().any(|r| {
                r.id == i.auxiliary_item_id
                    && r.category_id == i.auxiliary_category_id
                    && r.company_id == source.company_id
                    && r.is_enabled == 1
            })
        {
            return Err("调汇辅助项目未关联、已停用、不属于当前账套或重复".into());
        }
    }
    if source.links.iter().any(|l| {
        l.account_code == code
            && l.is_required == 1
            && !categories.contains(&l.auxiliary_category_id)
    }) {
        return Err("调汇必填辅助项目缺失".into());
    }
    Ok(())
}
pub(crate) async fn read_preview(
    c: &mut SqliteConnection,
    mut input: PreviewInput,
) -> Result<Preview, String> {
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(&input.company_id)
    .fetch_one(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    if active != 1 {
        return Err("账套已停用、删除或不存在".into());
    }
    let context = book::read_sources(c, &input.company_id, &input.period_id).await?;
    let source = &context.source;
    if source.period.status != "open"
        || source
            .periods
            .iter()
            .any(|p| p.status == "closed" && p.start_date > source.period.start_date)
    {
        return Err("本期已结账或后续账期已锁定，不能预览新调汇凭证".into());
    }
    if input.expected_fingerprint != context.fingerprint {
        return Err("调汇来源已变化，请重新读取账簿并复核".into());
    }
    if chrono::NaiveDate::parse_from_str(&input.voucher_date, "%Y-%m-%d")
        .map(|d| d.to_string())
        .ok()
        .as_ref()
        != Some(&input.voucher_date)
        || input.voucher_date != source.period.end_date
    {
        return Err("期末调汇日期须为当前账期最后一日".into());
    }
    input.source = input.source.trim().into();
    if input.source.is_empty() || input.source.chars().count() > 200 {
        return Err("请填写不超过200字的调汇依据".into());
    }
    if input.offset_auxiliary_items.len() > 100 {
        return Err("调汇辅助组合数量超出范围".into());
    }
    input
        .offset_auxiliary_items
        .sort_by(|a, b| a.auxiliary_category_id.cmp(&b.auxiliary_category_id));
    let word: VoucherWord =
        sqlx::query_as("SELECT * FROM voucher_words WHERE id=? AND company_id=? AND is_enabled=1")
            .bind(&input.expected_word.id)
            .bind(&input.company_id)
            .fetch_optional(&mut *c)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("调汇凭证字不存在、已停用或不属于当前账套")?;
    if serde_json::to_value(&word).map_err(|e| e.to_string())?
        != serde_json::to_value(&input.expected_word).map_err(|e| e.to_string())?
    {
        return Err("调汇凭证字已变化，请刷新核对".into());
    }
    let offset = leaf(source, &input.offset_account_code)?;
    if !matches!(
        offset.account_type.as_str(),
        "income" | "revenue" | "expense"
    ) || offset.has_quantity != 0
    {
        return Err("调汇差额须明确选择不带数量核算的损益科目".into());
    }
    dimensions(source, &offset.code, &input.offset_auxiliary_items)?;
    if !context.issues.is_empty()
        || context
            .positions
            .iter()
            .any(|p| p.status == "blocked" || !p.issues.is_empty())
    {
        return Err("调汇来源尚未核清，请先检查累计余额、原币和正式本币余额".into());
    }
    let manual = context.positions.iter().any(|p| p.status == "manual");
    if manual && !input.acknowledge_manual {
        return Err("存在专项计量项目，须明确确认不纳入本次损益调汇".into());
    }
    if context.positions.is_empty() {
        return Err("暂无已核对的外币余额来源".into());
    }
    let mut positions = Vec::new();
    let mut exclusions = Vec::new();
    let mut lines = Vec::new();
    let mut total = BigInt::from(0);
    for p in &context.positions {
        if matches!(
            p.status.as_str(),
            "base" | "excluded" | "no_change" | "manual"
        ) {
            exclusions.push(Exclusion {
                position_key: p.key.clone(),
                account_code: p.account_code.clone(),
                currency_id: p.currency_id.clone(),
                status: p.status.clone(),
                auxiliary_items: p.auxiliary_items.clone(),
            });
            continue;
        }
        if p.status != "ready"
            || p.policy
                .as_ref()
                .is_none_or(|p| p.classification != "monetary" || p.treatment != "profit_loss")
        {
            return Err("调汇来源处理口径无效".into());
        }
        let account = leaf(source, &p.account_code)?;
        if !matches!(account.account_type.as_str(), "asset" | "liability") {
            return Err("自动损益调汇仅支持货币性资产或负债".into());
        }
        dimensions(source, &account.code, &p.auxiliary_items)?;
        let currency = p
            .currency_id
            .as_deref()
            .filter(|id| {
                source
                    .currencies
                    .iter()
                    .any(|r| r.id == *id && r.company_id == input.company_id && r.is_base == 0)
            })
            .ok_or("调汇来源外币缺失")?;
        let difference = p.difference.ok_or("调汇差额缺失")?;
        let units = cents(difference)?;
        if units.sign() == Sign::NoSign {
            return Err("差额为零的项目不能生成调汇分录".into());
        }
        let negative = units.sign() == Sign::Minus;
        let magnitude = if negative { -units } else { units };
        total += &magnitude;
        let value = base_value(&magnitude)?;
        for (role, acct, aux, direction, carrying) in [
            (
                "carrying",
                account,
                p.auxiliary_items.clone(),
                if negative { "credit" } else { "debit" },
                Some(currency.to_string()),
            ),
            (
                "offset",
                offset,
                input.offset_auxiliary_items.clone(),
                if negative { "debit" } else { "credit" },
                None,
            ),
        ] {
            lines.push(PlannedEntry {
                line_num: lines.len() + 1,
                position_key: p.key.clone(),
                role: role.into(),
                account_code: acct.code.clone(),
                account_name: acct.name.clone(),
                auxiliary_items: aux,
                direction: direction.into(),
                amount: value,
                currency_id: None,
                original_amount: None,
                exchange_rate: None,
                original_quantity_change: carrying.as_ref().map(|_| 0.0),
                carrying_currency_id: carrying,
            });
        }
        positions.push(Basis {
            position_key: p.key.clone(),
            account_code: p.account_code.clone(),
            currency_id: currency.into(),
            auxiliary_items: p.auxiliary_items.clone(),
            original_balance: p.original_balance.ok_or("调汇原币缺失")?,
            base_balance: p.base_balance,
            adjusted_balance: p.adjusted_balance.ok_or("期末折算缺失")?,
            difference,
        });
    }
    if lines.len() > 1000 {
        return Err("调汇预览超过1000条分录，请先核对项目范围".into());
    }
    let total = base_value(&total)?;
    let mut preview = Preview {
        input,
        word,
        offset_account: offset.clone(),
        positions,
        exclusions,
        lines,
        total_debit: total,
        total_credit: total,
        status: if total != 0.0 {
            "ready"
        } else if manual {
            "manual_only"
        } else {
            "no_change"
        }
        .into(),
        plan_fingerprint: String::new(),
        checked_at: String::new(),
    };
    // Only the stable business plan is hashed. A repeated read has a new check time, not a new plan.
    preview.plan_fingerprint = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&preview).map_err(|e| e.to_string())?)
    );
    preview.checked_at = chrono::Utc::now().to_rfc3339();
    Ok(preview)
}

#[tauri::command]
pub async fn preview_currency_revaluation(
    input: PreviewInput,
    db: State<'_, Database>,
) -> Result<Preview, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let result = read_preview(&mut tx, input).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
