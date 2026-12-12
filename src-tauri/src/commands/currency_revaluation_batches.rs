use super::{
    currency_attributions as at,
    currency_dimensions::Selection,
    currency_opening::cents,
    currency_revaluation::{self, Preview},
    currency_revaluation_guard::{equal, BalanceProof, Scope, Seal},
    currency_valuation_sources::{self as book, SourceEntry},
};
use crate::db::{
    AccountingPeriod, Database, DbPool, Voucher, VoucherEntry, VoucherEntryAuxiliaryValue,
    VoucherWord,
};
use num_bigint::BigInt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use std::collections::BTreeMap;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateInput {
    pub company_id: String,
    pub period_id: String,
    pub expected_preview: Preview,
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Batch {
    pub id: String,
    pub company_id: String,
    pub period_id: String,
    pub voucher_id: String,
    pub reversal_voucher_id: Option<String>,
    pub state: String,
    pub version: i64,
    pub source_fingerprint: String,
    pub plan_fingerprint: String,
    pub preview_json: String,
    pub voucher_basis_json: String,
    pub reversal_basis_json: Option<String>,
    pub owned_attributions_json: String,
    pub reversal_attributions_json: String,
    pub post_fingerprint: Option<String>,
    pub source_note: String,
    pub total_debit: f64,
    pub total_credit: f64,
    pub created_at: String,
    pub updated_at: String,
    pub created_by: String,
    pub updated_by: String,
}
#[derive(Debug, Clone, Serialize)]
pub struct Journal {
    pub voucher: Voucher,
    pub entries: Vec<VoucherEntry>,
    pub auxiliary_rows: Vec<JournalAuxiliary>,
}
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct JournalAuxiliary {
    pub id: String,
    pub entry_id: String,
    pub auxiliary_category_id: String,
    pub auxiliary_item_id: String,
}
#[derive(Debug, Clone, Serialize)]
pub struct Detail {
    pub batch: Batch,
    pub journal: Journal,
    pub reversal: Option<Journal>,
    pub references: References,
}
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ReferenceName {
    pub id: String,
    pub company_id: String,
    pub code: String,
    pub name: String,
}
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct ItemName {
    pub id: String,
    pub company_id: String,
    pub category_id: String,
    pub code: String,
    pub name: String,
}
#[derive(Debug, Clone, Serialize)]
pub struct References {
    pub currencies: Vec<ReferenceName>,
    pub categories: Vec<ReferenceName>,
    pub items: Vec<ItemName>,
}
async fn references(
    c: &mut SqliteConnection,
    company: &str,
    p: &Preview,
) -> Result<References, String> {
    let currencies = serde_json::to_string(
        &p.positions
            .iter()
            .map(|r| &r.currency_id)
            .collect::<std::collections::BTreeSet<_>>(),
    )
    .map_err(|e| e.to_string())?;
    let categories = serde_json::to_string(
        &p.lines
            .iter()
            .flat_map(|r| r.auxiliary_items.iter().map(|a| &a.auxiliary_category_id))
            .collect::<std::collections::BTreeSet<_>>(),
    )
    .map_err(|e| e.to_string())?;
    let items = serde_json::to_string(
        &p.lines
            .iter()
            .flat_map(|r| r.auxiliary_items.iter().map(|a| &a.auxiliary_item_id))
            .collect::<std::collections::BTreeSet<_>>(),
    )
    .map_err(|e| e.to_string())?;
    Ok(References {
        currencies:sqlx::query_as("SELECT id,company_id,code,name FROM currencies WHERE company_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY id").bind(company).bind(currencies).fetch_all(&mut *c).await.map_err(|e|e.to_string())?,
        categories:sqlx::query_as("SELECT id,company_id,code,name FROM auxiliary_categories WHERE company_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY id").bind(company).bind(categories).fetch_all(&mut *c).await.map_err(|e|e.to_string())?,
        items:sqlx::query_as("SELECT id,company_id,category_id,code,name FROM auxiliary_items WHERE company_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY id").bind(company).bind(items).fetch_all(&mut *c).await.map_err(|e|e.to_string())?,
    })
}
fn plan_fingerprint(p: &Preview) -> Result<String, String> {
    let mut value = p.clone();
    value.plan_fingerprint.clear();
    value.checked_at.clear();
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&value).map_err(|e| e.to_string())?)
    ))
}
fn plan_equal(a: &Preview, b: &Preview) -> Result<(), String> {
    let stable = |p: &Preview| -> Result<serde_json::Value, String> {
        let mut v = serde_json::to_value(p).map_err(|e| e.to_string())?;
        v.as_object_mut()
            .ok_or("调汇预览无效")?
            .remove("checked_at");
        Ok(v)
    };
    equal(&stable(a)?, &stable(b)?)
}
fn immutable(j: &Journal) -> Result<String, String> {
    let mut value = serde_json::to_value(j).map_err(|e| e.to_string())?;
    let header = value["voucher"]
        .as_object_mut()
        .ok_or("受管调汇原凭证无效")?;
    for field in [
        "status",
        "approved_by",
        "approved_at",
        "reversed_by",
        "reversed_at",
        "is_deleted",
        "deleted_at",
        "modified_by",
        "modified_at",
        "voucher_number",
        "sequence_num",
        "attachment_count",
    ] {
        header.remove(field);
    }
    serde_json::to_string(&value).map_err(|e| e.to_string())
}
async fn journal(c: &mut SqliteConnection, company: &str, id: &str) -> Result<Journal, String> {
    let voucher: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_optional(&mut *c)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("受管调汇凭证不存在或归属无效")?;
    let mut entries: Vec<VoucherEntry> =
        sqlx::query_as("SELECT * FROM voucher_entries WHERE voucher_id=? ORDER BY line_num,id")
            .bind(id)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let auxiliary_rows:Vec<JournalAuxiliary>=sqlx::query_as("SELECT a.* FROM voucher_entry_auxiliaries a JOIN voucher_entries e ON e.id=a.entry_id WHERE e.voucher_id=? ORDER BY e.line_num,a.auxiliary_category_id,a.id").bind(id).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    for a in &auxiliary_rows {
        entries
            .iter_mut()
            .find(|e| e.id == a.entry_id)
            .ok_or("调汇辅助原分录缺失")?
            .auxiliary_items
            .push(VoucherEntryAuxiliaryValue {
                auxiliary_category_id: a.auxiliary_category_id.clone(),
                auxiliary_item_id: a.auxiliary_item_id.clone(),
            });
    }
    Ok(Journal {
        voucher,
        entries,
        auxiliary_rows,
    })
}
async fn batch_on(c: &mut SqliteConnection, company: &str, id: &str) -> Result<Batch, String> {
    sqlx::query_as("SELECT * FROM currency_revaluation_batches WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("受管调汇批次不存在或归属无效".into())
}
fn preview_of(b: &Batch) -> Result<Preview, String> {
    let p: Preview = serde_json::from_str(&b.preview_json).map_err(|_| "受管调汇原预览损坏")?;
    if p.input.company_id != b.company_id
        || p.input.period_id != b.period_id
        || p.input.expected_fingerprint != b.source_fingerprint
        || p.plan_fingerprint != b.plan_fingerprint
        || plan_fingerprint(&p)? != b.plan_fingerprint
        || p.status != "ready"
        || p.lines.is_empty()
        || p.lines.len() > 1000
        || p.total_debit != b.total_debit
        || p.total_credit != b.total_credit
        || p.input.source != b.source_note
        || b.version < 1
        || b.version > 9007199254740991
    {
        return Err("受管调汇原预览或批次定义不一致".into());
    }
    Ok(p)
}
async fn audit(
    c: &mut SqliteConnection,
    before: Option<&Batch>,
    after: &Batch,
    action: &str,
    actor: &str,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'期末调汇',?,?,'high','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&after.company_id).bind(action).bind(&after.id).bind(serde_json::json!({"before":before,"after":after}).to_string()).bind(actor).execute(c).await.map_err(|e|e.to_string())?;
    Ok(())
}
pub(crate) async fn create_draft(
    pool: &DbPool,
    input: CreateInput,
    actor: &str,
) -> Result<Detail, String> {
    if input.company_id != input.expected_preview.input.company_id
        || input.period_id != input.expected_preview.input.period_id
    {
        return Err("调汇预览与制证范围不一致".into());
    }
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let exists:i64=sqlx::query_scalar("SELECT COUNT(*) FROM currency_revaluation_batches WHERE company_id=? AND period_id=? AND state IN ('draft','approved')").bind(&input.company_id).bind(&input.period_id).fetch_one(&mut *tx).await.map_err(|e|e.to_string())?;
    if exists != 0 {
        return Err("本期已有受管调汇批次，请先处理该批次，不能重复制证".into());
    }
    let preview =
        currency_revaluation::read_preview(&mut tx, input.expected_preview.input.clone()).await?;
    plan_equal(&preview, &input.expected_preview)?;
    if preview.status != "ready" || preview.lines.is_empty() {
        return Err("本次没有可制证的损益调汇差额".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let vid = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let scope = Scope {
        company: input.company_id.clone(),
        vouchers: vec![vid.clone()],
        accounts: vec![],
        start: String::new(),
        batch: Some(id.clone()),
    };
    let untouched = scope.fingerprint(&mut tx).await?;
    let max: Option<i32> = sqlx::query_scalar(
        "SELECT MAX(sequence_num) FROM vouchers WHERE period_id=? AND voucher_word_id=?",
    )
    .bind(&input.period_id)
    .bind(&preview.word.id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    let sequence_num = max.unwrap_or(0).checked_add(1).ok_or("调汇凭证编号超限")?;
    let voucher = Voucher {
        id: vid.clone(),
        company_id: input.company_id.clone(),
        period_id: input.period_id.clone(),
        voucher_word_id: preview.word.id.clone(),
        voucher_number: format!("{}字第{:03}号", preview.word.word_name, sequence_num),
        sequence_num,
        voucher_date: preview.input.voucher_date.clone(),
        summary: Some(format!("期末调汇 · {}", preview.input.source)),
        attachment_count: 0,
        status: "draft".into(),
        total_debit: preview.total_debit,
        total_credit: preview.total_credit,
        version: 1,
        created_by: Some(actor.into()),
        created_at: Some(now.clone()),
        modified_by: None,
        modified_at: None,
        approved_by: None,
        approved_at: None,
        reversed_by: None,
        reversed_at: None,
        reversal_of_id: None,
        is_system: 1,
        reference_number: Some(format!("FX-{id}")),
        is_settlement: 0,
        settlement_rule_id: None,
        is_deleted: 0,
        deleted_at: None,
        currency_revaluation_batch_id: Some(id.clone()),
    };
    sqlx::query("INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,summary,attachment_count,status,total_debit,total_credit,version,created_by,created_at,is_system,reference_number,currency_revaluation_batch_id) VALUES(?,?,?,?,?,?,?,?,0,'draft',?,?,1,?,?,1,?,?)").bind(&vid).bind(&voucher.company_id).bind(&voucher.period_id).bind(&voucher.voucher_word_id).bind(&voucher.voucher_number).bind(sequence_num).bind(&voucher.voucher_date).bind(&voucher.summary).bind(voucher.total_debit).bind(voucher.total_credit).bind(actor).bind(&now).bind(&voucher.reference_number).bind(&id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    let mut entries = Vec::new();
    let mut auxiliary_rows = Vec::new();
    for l in &preview.lines {
        let eid = uuid::Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO voucher_entries(id,voucher_id,line_num,account_code,account_name,direction,amount,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(&eid).bind(&vid).bind(l.line_num as i32).bind(&l.account_code).bind(&l.account_name).bind(&l.direction).bind(l.amount).bind(&voucher.summary).bind(&now).execute(&mut *tx).await.map_err(|e|e.to_string())?;
        for a in &l.auxiliary_items {
            let row = JournalAuxiliary {
                id: uuid::Uuid::new_v4().to_string(),
                entry_id: eid.clone(),
                auxiliary_category_id: a.auxiliary_category_id.clone(),
                auxiliary_item_id: a.auxiliary_item_id.clone(),
            };
            sqlx::query("INSERT INTO voucher_entry_auxiliaries(id,entry_id,auxiliary_category_id,auxiliary_item_id) VALUES(?,?,?,?)").bind(&row.id).bind(&row.entry_id).bind(&row.auxiliary_category_id).bind(&row.auxiliary_item_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
            auxiliary_rows.push(row);
        }
        entries.push(VoucherEntry {
            id: eid,
            voucher_id: vid.clone(),
            line_num: l.line_num as i32,
            account_code: l.account_code.clone(),
            account_name: l.account_name.clone(),
            direction: l.direction.clone(),
            amount: l.amount,
            summary: voucher.summary.clone(),
            auxiliary_type: None,
            auxiliary_id: None,
            doc_number: None,
            quantity: None,
            unit_price: None,
            unit: None,
            currency_id: None,
            exchange_rate: None,
            original_amount: None,
            created_at: now.clone(),
            auxiliary_items: l
                .auxiliary_items
                .iter()
                .map(|a| VoucherEntryAuxiliaryValue {
                    auxiliary_category_id: a.auxiliary_category_id.clone(),
                    auxiliary_item_id: a.auxiliary_item_id.clone(),
                })
                .collect(),
        });
    }
    let expected = Journal {
        voucher,
        entries,
        auxiliary_rows,
    };
    let b = Batch {
        id: id.clone(),
        company_id: input.company_id.clone(),
        period_id: input.period_id,
        voucher_id: vid.clone(),
        reversal_voucher_id: None,
        state: "draft".into(),
        version: 1,
        source_fingerprint: preview.input.expected_fingerprint.clone(),
        plan_fingerprint: preview.plan_fingerprint.clone(),
        preview_json: serde_json::to_string(&preview).map_err(|e| e.to_string())?,
        voucher_basis_json: immutable(&expected)?,
        reversal_basis_json: None,
        owned_attributions_json: "[]".into(),
        reversal_attributions_json: "[]".into(),
        post_fingerprint: None,
        source_note: preview.input.source.clone(),
        total_debit: preview.total_debit,
        total_credit: preview.total_credit,
        created_at: now.clone(),
        updated_at: now,
        created_by: actor.into(),
        updated_by: actor.into(),
    };
    sqlx::query("INSERT INTO currency_revaluation_batches(id,company_id,period_id,voucher_id,state,version,source_fingerprint,plan_fingerprint,preview_json,voucher_basis_json,owned_attributions_json,reversal_attributions_json,source_note,total_debit,total_credit,created_at,updated_at,created_by,updated_by) VALUES(?,?,?,?,'draft',1,?,?,?,?,'[]','[]',?,?,?,?,?,?,?)").bind(&id).bind(&b.company_id).bind(&b.period_id).bind(&vid).bind(&b.source_fingerprint).bind(&b.plan_fingerprint).bind(&b.preview_json).bind(&b.voucher_basis_json).bind(&b.source_note).bind(b.total_debit).bind(b.total_credit).bind(&b.created_at).bind(&b.updated_at).bind(&b.created_by).bind(&b.updated_by).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    equal(&journal(&mut tx, &b.company_id, &vid).await?, &expected)?;
    equal(&batch_on(&mut tx, &b.company_id, &id).await?, &b)?;
    equal(&untouched, &scope.fingerprint(&mut tx).await?)?;
    let seal = Seal::capture(&mut tx, &b.company_id).await?;
    audit(&mut tx, None, &b, "生成调汇草稿", actor).await?;
    sqlx::query("INSERT INTO voucher_logs(id,voucher_id,operation_type,after_data,operator_id) VALUES(?,?,'create',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&vid).bind(serde_json::to_string(&expected).map_err(|e|e.to_string())?).bind(actor).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    seal.verify(&mut tx).await?;
    let result = detail_on(&mut tx, &b.company_id, &id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
pub(crate) async fn detail_on(
    c: &mut SqliteConnection,
    company: &str,
    id: &str,
) -> Result<Detail, String> {
    let b = batch_on(c, company, id).await?;
    let p = preview_of(&b)?;
    let j = journal(c, company, &b.voucher_id).await?;
    if j.voucher.period_id != b.period_id
        || j.voucher.currency_revaluation_batch_id.as_deref() != Some(id)
        || immutable(&j)? != b.voucher_basis_json
    {
        return Err("受管调汇原凭证或批次关联已变化".into());
    }
    let expected_status = match b.state.as_str() {
        "draft" | "cancelled" => "draft",
        "approved" => "approved",
        "reversed" => "reversed",
        _ => return Err("受管调汇状态无效".into()),
    };
    if j.voucher.status != expected_status
        || j.voucher.is_deleted != if b.state == "cancelled" { 1 } else { 0 }
    {
        return Err("受管调汇凭证状态与批次不一致".into());
    }
    verify_lines(&j, &p, 1)?;
    verify_attributions(c, &b, &j, &p, false).await?;
    let red = if b.state == "reversed" {
        let rid = b
            .reversal_voucher_id
            .as_ref()
            .ok_or("受管调汇红字凭证关联缺失")?;
        let r = journal(c, company, rid).await?;
        if r.voucher.period_id != b.period_id
            || r.voucher.status != "approved"
            || r.voucher.is_deleted != 0
            || r.voucher.currency_revaluation_batch_id.as_deref() != Some(id)
            || r.voucher.reversal_of_id.as_deref() != Some(&b.voucher_id)
            || b.reversal_basis_json.as_deref() != Some(immutable(&r)?.as_str())
        {
            return Err("受管调汇红字凭证原定义已变化".into());
        }
        verify_lines(&r, &p, -1)?;
        verify_attributions(c, &b, &r, &p, true).await?;
        Some(r)
    } else {
        if b.reversal_voucher_id.is_some()
            || b.reversal_basis_json.is_some()
            || b.reversal_attributions_json != "[]"
        {
            return Err("受管调汇红冲记录状态不一致".into());
        }
        None
    };
    Ok(Detail {
        references: references(c, company, &p).await?,
        batch: b,
        journal: j,
        reversal: red,
    })
}

fn verify_lines(j: &Journal, p: &Preview, sign: i32) -> Result<(), String> {
    if j.entries.len() != p.lines.len()
        || j.voucher.company_id != p.input.company_id
        || j.voucher.period_id != p.input.period_id
        || j.voucher.voucher_word_id != p.word.id
        || j.voucher.voucher_date != p.input.voucher_date
        || j.voucher.is_system != 1
        || cents(j.voucher.total_debit)? != cents(p.total_debit)? * sign
        || cents(j.voucher.total_credit)? != cents(p.total_credit)? * sign
    {
        return Err("受管调汇凭证表头或分录与核对计划不一致".into());
    }
    for (e, l) in j.entries.iter().zip(&p.lines) {
        let aux = e
            .auxiliary_items
            .iter()
            .map(|a| Selection {
                auxiliary_category_id: a.auxiliary_category_id.clone(),
                auxiliary_item_id: a.auxiliary_item_id.clone(),
            })
            .collect::<Vec<_>>();
        if e.line_num != l.line_num as i32
            || e.account_code != l.account_code
            || e.account_name != l.account_name
            || e.direction != l.direction
            || cents(e.amount)? != cents(l.amount)? * sign
            || e.currency_id.is_some()
            || e.original_amount.is_some()
            || e.exchange_rate.is_some()
            || e.quantity.is_some()
            || e.unit_price.is_some()
            || e.unit.is_some()
            || e.auxiliary_id.is_some()
            || e.auxiliary_type.is_some()
            || e.doc_number.is_some()
        {
            return Err("受管调汇原分录或本币金额已变化".into());
        }
        equal(&aux, &l.auxiliary_items)?;
    }
    Ok(())
}
fn entry_source(j: &Journal, e: &VoucherEntry) -> SourceEntry {
    SourceEntry {
        id: e.id.clone(),
        voucher_id: j.voucher.id.clone(),
        voucher_number: j.voucher.voucher_number.clone(),
        period_id: j.voucher.period_id.clone(),
        voucher_date: j.voucher.voucher_date.clone(),
        voucher_version: j.voucher.version,
        status: j.voucher.status.clone(),
        is_deleted: j.voucher.is_deleted,
        account_code: e.account_code.clone(),
        currency_id: e.currency_id.clone(),
        direction: e.direction.clone(),
        amount: e.amount,
        original_amount: e.original_amount,
        exchange_rate: e.exchange_rate,
        auxiliary_items: e
            .auxiliary_items
            .iter()
            .map(|a| Selection {
                auxiliary_category_id: a.auxiliary_category_id.clone(),
                auxiliary_item_id: a.auxiliary_item_id.clone(),
            })
            .collect(),
    }
}
async fn owned(
    c: &mut SqliteConnection,
    company: &str,
    vid: &str,
) -> Result<Vec<at::Definition>, String> {
    let headers:Vec<at::Header>=sqlx::query_as("SELECT h.* FROM currency_entry_attributions h JOIN voucher_entries e ON e.id=h.entry_id WHERE e.voucher_id=? ORDER BY h.entry_id,h.period_id,h.id").bind(vid).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let parts:Vec<at::Part>=sqlx::query_as("SELECT p.* FROM currency_entry_attribution_parts p JOIN currency_entry_attributions h ON h.id=p.attribution_id JOIN voucher_entries e ON e.id=h.entry_id WHERE e.voucher_id=? ORDER BY p.currency_id,p.id").bind(vid).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let mut rows = Vec::new();
    for h in headers {
        if h.company_id != company {
            return Err("受管调汇归属账套不一致".into());
        }
        let parts = parts
            .iter()
            .filter(|p| p.attribution_id == h.id)
            .cloned()
            .collect();
        rows.push(at::Definition { header: h, parts });
    }
    Ok(rows)
}
async fn verify_attributions(
    c: &mut SqliteConnection,
    b: &Batch,
    j: &Journal,
    p: &Preview,
    red: bool,
) -> Result<(), String> {
    let actual = owned(c, &b.company_id, &j.voucher.id).await?;
    let expected: Vec<at::Definition> = serde_json::from_str(if red {
        &b.reversal_attributions_json
    } else {
        &b.owned_attributions_json
    })
    .map_err(|_| "受管调汇原币归属记录损坏")?;
    equal(&expected, &actual)?;
    let posted = matches!(b.state.as_str(), "approved" | "reversed");
    if !posted {
        if !actual.is_empty() {
            return Err("未过账受管调汇不得占用原币归属".into());
        }
        return Ok(());
    }
    if actual.len()
        != p.lines
            .iter()
            .filter(|l| l.carrying_currency_id.is_some())
            .count()
    {
        return Err("受管调汇原币归属缺失".into());
    }
    for row in actual {
        let e = j
            .entries
            .iter()
            .find(|e| e.id == row.header.entry_id)
            .ok_or("受管归属原分录缺失")?;
        let l = p
            .lines
            .iter()
            .find(|l| l.line_num == e.line_num as usize)
            .ok_or("受管归属计划缺失")?;
        if row.header.period_id != b.period_id
            || row.header.source != format!("受管调汇 {}", b.id)
            || row.header.version != 1
            || row.header.entry_basis_json != at::basis(&entry_source(j, e))?.to_string()
            || row.parts.len() != 1
            || l.carrying_currency_id.as_deref() != Some(row.parts[0].currency_id.as_str())
            || cents(row.parts[0].base_amount)? != cents(e.amount)?
        {
            return Err("受管调汇原币归属与原分录不一致".into());
        }
    }
    Ok(())
}
async fn make_attributions(
    c: &mut SqliteConnection,
    b: &Batch,
    j: &Journal,
    p: &Preview,
    actor: &str,
    now: &str,
) -> Result<String, String> {
    if !owned(c, &b.company_id, &j.voucher.id).await?.is_empty() {
        return Err("受管调汇原币归属已被占用".into());
    }
    let mut rows = Vec::new();
    for (e, l) in j.entries.iter().zip(&p.lines) {
        if let Some(currency) = &l.carrying_currency_id {
            let id = uuid::Uuid::new_v4().to_string();
            let row = at::Definition {
                header: at::Header {
                    id: id.clone(),
                    company_id: b.company_id.clone(),
                    period_id: b.period_id.clone(),
                    entry_id: e.id.clone(),
                    entry_basis_json: at::basis(&entry_source(j, e))?.to_string(),
                    source: format!("受管调汇 {}", b.id),
                    version: 1,
                    created_at: now.into(),
                    updated_at: now.into(),
                    updated_by: actor.into(),
                },
                parts: vec![at::Part {
                    id: uuid::Uuid::new_v4().to_string(),
                    attribution_id: id,
                    currency_id: currency.clone(),
                    base_amount: e.amount,
                }],
            };
            at::write(c, &row).await?;
            rows.push(row);
        }
    }
    rows.sort_by(|a, b| a.header.entry_id.cmp(&b.header.entry_id));
    equal(&rows, &owned(c, &b.company_id, &j.voucher.id).await?)?;
    serde_json::to_string(&rows).map_err(|e| e.to_string())
}
async fn lookup(c: &mut SqliteConnection, v: &Voucher) -> Result<Option<Batch>, String> {
    let mut rows: Vec<Batch> = sqlx::query_as(
        "SELECT * FROM currency_revaluation_batches WHERE voucher_id=? OR reversal_voucher_id=?",
    )
    .bind(&v.id)
    .bind(&v.id)
    .fetch_all(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    if rows.len() > 1 {
        return Err("凭证关联了多个受管调汇批次".into());
    }
    let row = rows.pop();
    if row.as_ref().is_some_and(|b| {
        b.company_id != v.company_id || v.currency_revaluation_batch_id.as_deref() != Some(&b.id)
    }) || row.is_none() && v.currency_revaluation_batch_id.is_some()
    {
        return Err("受管调汇凭证标识或归属不一致".into());
    }
    Ok(row)
}
pub(crate) async fn ensure_not_managed(
    c: &mut SqliteConnection,
    company: &str,
    id: &str,
) -> Result<(), String> {
    let v: Voucher = sqlx::query_as("SELECT * FROM vouchers WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_one(&mut *c)
        .await
        .map_err(|e| e.to_string())?;
    if lookup(c, &v).await?.is_some() {
        return Err("受管调汇凭证不可直接修改、复制或清除；请在调汇台账处理".into());
    }
    Ok(())
}
pub(crate) async fn ensure_entry_unmanaged(
    c: &mut SqliteConnection,
    company: &str,
    entry: &str,
) -> Result<(), String> {
    let vid:Option<String>=sqlx::query_scalar("SELECT e.voucher_id FROM voucher_entries e JOIN vouchers v ON v.id=e.voucher_id WHERE e.id=? AND v.company_id=?").bind(entry).bind(company).fetch_optional(&mut *c).await.map_err(|e|e.to_string())?;
    if let Some(vid) = vid {
        ensure_not_managed(c, company, &vid).await?;
    }
    Ok(())
}
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Action {
    Approve,
    Unapprove,
    Cancel,
    Reverse,
}
pub(crate) struct Prepared {
    batch: Batch,
    plan: Preview,
    journal: Journal,
    action: Action,
    actor: String,
    now: String,
    scope: Scope,
    untouched: String,
    balances: Option<BalanceProof>,
    reversal: Option<String>,
}
pub(crate) async fn prepare(
    c: &mut SqliteConnection,
    provided: &Voucher,
    action: Action,
    actor: &str,
    now: &str,
    reversal: Option<&str>,
) -> Result<Option<Prepared>, String> {
    let actual = journal(c, &provided.company_id, &provided.id).await?;
    equal(&actual.voucher, provided)?;
    let Some(b) = lookup(c, &actual.voucher).await? else {
        return Ok(None);
    };
    if b.voucher_id != provided.id {
        return Err("受管调汇红字凭证不可再次反审核或红冲，请重新核对生成新批次".into());
    }
    let checked = detail_on(c, &b.company_id, &b.id).await?;
    let p = preview_of(&b)?;
    let expected = if matches!(action, Action::Approve | Action::Cancel) {
        "draft"
    } else {
        "approved"
    };
    if b.state != expected {
        return Err("受管调汇批次状态已变化".into());
    }
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(&b.company_id)
    .fetch_one(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    let period: AccountingPeriod =
        sqlx::query_as("SELECT * FROM accounting_periods WHERE id=? AND company_id=?")
            .bind(&b.period_id)
            .bind(&b.company_id)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    super::currency_valuation::validate_period(&period, &b.company_id)?;
    let later:i64=sqlx::query_scalar("SELECT COUNT(*) FROM accounting_periods WHERE company_id=? AND start_date>? AND status='closed'").bind(&b.company_id).bind(&period.start_date).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
    if active != 1 || period.status != "open" || action != Action::Cancel && later != 0 {
        return Err("账套停用、本期已结账或后续账期已锁定，不能处理受管调汇".into());
    }
    if action == Action::Approve {
        let current = currency_revaluation::read_preview(c, p.input.clone()).await?;
        plan_equal(&current, &p)?;
    }
    let mut activity = BTreeMap::<String, (BigInt, BigInt)>::new();
    if action != Action::Cancel {
        let sign = if action == Action::Approve { 1 } else { -1 };
        for e in &checked.journal.entries {
            let row = activity
                .entry(e.account_code.clone())
                .or_insert_with(|| (0.into(), 0.into()));
            if e.direction == "debit" {
                row.0 += cents(e.amount)? * sign
            } else {
                row.1 += cents(e.amount)? * sign
            }
        }
    }
    let mut vids = vec![provided.id.clone()];
    if let Some(id) = reversal {
        vids.push(id.into());
    }
    let scope = Scope {
        company: b.company_id.clone(),
        vouchers: vids,
        accounts: activity.keys().cloned().collect(),
        start: period.start_date.clone(),
        batch: Some(b.id.clone()),
    };
    let untouched = scope.fingerprint(c).await?;
    let balances = if action == Action::Cancel {
        None
    } else {
        Some(BalanceProof::capture(c, &b.company_id, &period, activity).await?)
    };
    if action == Action::Unapprove {
        let defs: Vec<at::Definition> =
            serde_json::from_str(&b.owned_attributions_json).map_err(|_| "受管归属记录损坏")?;
        for d in defs {
            sqlx::query("DELETE FROM currency_entry_attributions WHERE id=? AND company_id=?")
                .bind(d.header.id)
                .bind(&b.company_id)
                .execute(&mut *c)
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(Some(Prepared {
        batch: b,
        plan: p,
        journal: checked.journal,
        action,
        actor: actor.into(),
        now: now.into(),
        scope,
        untouched,
        balances,
        reversal: reversal.map(String::from),
    }))
}
pub(crate) async fn finish(
    c: &mut SqliteConnection,
    prepared: Option<Prepared>,
) -> Result<Option<Seal>, String> {
    let Some(op) = prepared else { return Ok(None) };
    let mut next = op.batch.clone();
    let j = journal(c, &next.company_id, &next.voucher_id).await?;
    if immutable(&j)? != next.voucher_basis_json {
        return Err("受管调汇提交期间原分录发生变化".into());
    }
    match op.action {
        Action::Approve => {
            if j.voucher.status != "approved"
                || j.voucher.approved_by.as_deref() != Some(&op.actor)
                || j.voucher.approved_at.as_deref() != Some(&op.now)
            {
                return Err("受管调汇审核状态回读不一致".into());
            }
            next.state = "approved".into();
            next.owned_attributions_json =
                make_attributions(c, &next, &j, &op.plan, &op.actor, &op.now).await?;
        }
        Action::Unapprove => {
            if j.voucher.status != "draft"
                || j.voucher.approved_by.is_some()
                || j.voucher.approved_at.is_some()
            {
                return Err("受管调汇反审核状态回读不一致".into());
            }
            next.state = "draft".into();
            next.owned_attributions_json = "[]".into();
        }
        Action::Cancel => {
            if j.voucher.status != "draft"
                || j.voucher.is_deleted != 1
                || j.voucher.deleted_at.as_deref() != Some(&op.now)
            {
                return Err("受管调汇草稿作废状态回读不一致".into());
            }
            next.state = "cancelled".into();
        }
        Action::Reverse => {
            let rid = op.reversal.as_ref().ok_or("受管调汇红字凭证标识缺失")?;
            if j.voucher.status != "reversed"
                || j.voucher.reversed_by.as_deref() != Some(&op.actor)
                || j.voucher.reversed_at.as_deref() != Some(&op.now)
            {
                return Err("受管调汇红冲状态回读不一致".into());
            }
            sqlx::query("UPDATE vouchers SET currency_revaluation_batch_id=? WHERE id=? AND company_id=? AND reversal_of_id=? AND status='approved' AND is_deleted=0 AND currency_revaluation_batch_id IS NULL").bind(&next.id).bind(rid).bind(&next.company_id).bind(&next.voucher_id).execute(&mut *c).await.map_err(|e|e.to_string())?;
            let red = journal(c, &next.company_id, rid).await?;
            verify_lines(&red, &op.plan, -1)?;
            if red.voucher.reversal_of_id.as_deref() != Some(next.voucher_id.as_str())
                || red.voucher.created_by.as_deref() != Some(&op.actor)
                || red.voucher.created_at.as_deref() != Some(&op.now)
                || red.voucher.approved_by.as_deref() != Some(&op.actor)
                || red.voucher.approved_at.as_deref() != Some(&op.now)
                || red.voucher.currency_revaluation_batch_id.as_deref() != Some(next.id.as_str())
            {
                return Err("受管调汇红字凭证来源或经办人不一致".into());
            }
            for (e, old) in red.entries.iter().zip(&op.journal.entries) {
                if e.id == old.id || e.summary != old.summary || e.created_at.is_empty() {
                    return Err("红字分录身份或摘要不一致".into());
                }
            }
            next.state = "reversed".into();
            next.reversal_voucher_id = Some(rid.clone());
            next.reversal_basis_json = Some(immutable(&red)?);
            next.reversal_attributions_json =
                make_attributions(c, &next, &red, &op.plan, &op.actor, &op.now).await?;
        }
    }
    if let Some(proof) = &op.balances {
        proof.verify(c).await?;
    }
    equal(&op.untouched, &op.scope.fingerprint(c).await?)?;
    let after = book::read_sources(c, &next.company_id, &next.period_id).await;
    if op.action == Action::Approve {
        let actual = after.as_ref().map_err(|e| e.clone())?;
        for p in &op.plan.positions {
            let row = actual
                .positions
                .iter()
                .find(|r| r.key == p.position_key)
                .ok_or("受管调汇累计分组回读缺失")?;
            if row.original_balance != Some(p.original_balance)
                || row.base_balance != p.adjusted_balance
                || row.difference != Some(0.0)
                || row.status != "no_change"
            {
                return Err("受管调汇未正确归属本币账面或原币数量已变化".into());
            }
        }
    }
    next.post_fingerprint = after.ok().map(|b| b.fingerprint);
    next.version = next
        .version
        .checked_add(1)
        .filter(|v| *v <= 9007199254740991)
        .ok_or("调汇版本超限")?;
    next.updated_at = op.now;
    next.updated_by = op.actor.clone();
    let updated=sqlx::query("UPDATE currency_revaluation_batches SET state=?,version=?,reversal_voucher_id=?,reversal_basis_json=?,owned_attributions_json=?,reversal_attributions_json=?,post_fingerprint=?,updated_at=?,updated_by=? WHERE id=? AND company_id=? AND version=? AND state=?").bind(&next.state).bind(next.version).bind(&next.reversal_voucher_id).bind(&next.reversal_basis_json).bind(&next.owned_attributions_json).bind(&next.reversal_attributions_json).bind(&next.post_fingerprint).bind(&next.updated_at).bind(&next.updated_by).bind(&next.id).bind(&next.company_id).bind(op.batch.version).bind(&op.batch.state).execute(&mut *c).await.map_err(|e|e.to_string())?;
    if updated.rows_affected() != 1 {
        return Err("受管调汇批次提交时版本已变化".into());
    }
    equal(&batch_on(c, &next.company_id, &next.id).await?, &next)?;
    detail_on(c, &next.company_id, &next.id).await?;
    equal(&op.untouched, &op.scope.fingerprint(c).await?)?;
    if let Some(proof) = &op.balances {
        proof.verify(c).await?;
    }
    if op.action == Action::Approve {
        equal(
            &next.post_fingerprint,
            &Some(
                book::read_sources(c, &next.company_id, &next.period_id)
                    .await?
                    .fingerprint,
            ),
        )?;
    }
    let seal = Seal::capture(c, &next.company_id).await?;
    let action = match op.action {
        Action::Approve => "审核调汇凭证",
        Action::Unapprove => "反审核调汇凭证",
        Action::Cancel => "作废调汇草稿",
        Action::Reverse => "红冲调汇凭证",
    };
    audit(c, Some(&op.batch), &next, action, &op.actor).await?;
    Ok(Some(seal))
}
pub(crate) async fn verify_seal(
    c: &mut SqliteConnection,
    seal: Option<&Seal>,
) -> Result<(), String> {
    if let Some(seal) = seal {
        seal.verify(c).await?;
    }
    Ok(())
}
pub(crate) async fn verify_batch(
    c: &mut SqliteConnection,
    company: &str,
    ids: &[String],
) -> Result<(), String> {
    let mut checked = std::collections::BTreeSet::new();
    for id in ids {
        let v: Option<Voucher> =
            sqlx::query_as("SELECT * FROM vouchers WHERE id=? AND company_id=?")
                .bind(id)
                .bind(company)
                .fetch_optional(&mut *c)
                .await
                .map_err(|e| e.to_string())?;
        let Some(v) = v else { continue };
        let Some(b) = lookup(c, &v).await? else {
            continue;
        };
        if !checked.insert(b.id.clone()) {
            continue;
        }
        detail_on(c, company, &b.id).await?;
        if b.state == "approved" {
            let now = book::read_sources(c, company, &b.period_id).await?;
            if b.post_fingerprint.as_deref() != Some(now.fingerprint.as_str()) {
                return Err(
                    "批量处理中调汇来源已变化，整批已回滚，请先处理普通凭证后重新核对调汇".into(),
                );
            }
        }
        let plan = preview_of(&b)?;
        let activity: BTreeMap<String, (BigInt, BigInt)> = plan
            .lines
            .iter()
            .map(|l| (l.account_code.clone(), (0.into(), 0.into())))
            .collect();
        let period: AccountingPeriod =
            sqlx::query_as("SELECT * FROM accounting_periods WHERE id=? AND company_id=?")
                .bind(&b.period_id)
                .bind(company)
                .fetch_one(&mut *c)
                .await
                .map_err(|e| e.to_string())?;
        let periods:Vec<AccountingPeriod>=sqlx::query_as("SELECT * FROM accounting_periods WHERE company_id=? AND start_date>=? ORDER BY start_date").bind(company).bind(&period.start_date).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
        for p in periods {
            BalanceProof::capture(c, company, &p, activity.clone())
                .await?
                .verify(c)
                .await?;
        }
    }
    Ok(())
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Summary {
    pub id: String,
    pub company_id: String,
    pub period_id: String,
    pub voucher_id: String,
    pub voucher_number: String,
    pub reversal_voucher_id: Option<String>,
    pub reversal_number: Option<String>,
    pub state: String,
    pub version: i64,
    pub source_fingerprint: String,
    pub plan_fingerprint: String,
    pub post_fingerprint: Option<String>,
    pub source_note: String,
    pub total_debit: f64,
    pub total_credit: f64,
    pub created_at: String,
    pub updated_at: String,
    pub created_by: String,
    pub updated_by: String,
    #[sqlx(default)]
    pub integrity_error: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct Context {
    pub company_id: String,
    pub period: AccountingPeriod,
    pub words: Vec<VoucherWord>,
    pub book: Option<book::ValuationContext>,
    pub source_error: Option<String>,
    pub batches: Vec<Summary>,
}
pub(crate) async fn context_on(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
) -> Result<Context, String> {
    let p: AccountingPeriod =
        sqlx::query_as("SELECT * FROM accounting_periods WHERE id=? AND company_id=?")
            .bind(period)
            .bind(company)
            .fetch_optional(&mut *c)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("所选账期不属于当前账套")?;
    super::currency_valuation::validate_period(&p, company)?;
    let mut batches:Vec<Summary>=sqlx::query_as("SELECT b.id,b.company_id,b.period_id,b.voucher_id,COALESCE(v.voucher_number,'关联异常') AS voucher_number,b.reversal_voucher_id,CASE WHEN b.reversal_voucher_id IS NOT NULL THEN COALESCE(r.voucher_number,'关联异常') END AS reversal_number,b.state,b.version,b.source_fingerprint,b.plan_fingerprint,b.post_fingerprint,b.source_note,b.total_debit,b.total_credit,b.created_at,b.updated_at,b.created_by,b.updated_by FROM currency_revaluation_batches b LEFT JOIN vouchers v ON v.id=b.voucher_id AND v.company_id=b.company_id AND v.period_id=b.period_id LEFT JOIN vouchers r ON r.id=b.reversal_voucher_id AND r.company_id=b.company_id AND r.period_id=b.period_id WHERE b.company_id=? AND b.period_id=? ORDER BY b.created_at DESC,b.id DESC").bind(company).bind(period).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    // Keep controlled history reachable even when quotes or source records require repair.
    for b in &mut batches {
        if let Err(e) = detail_on(c, company, &b.id).await {
            b.integrity_error = Some(e);
        }
    }
    let words =
        sqlx::query_as("SELECT * FROM voucher_words WHERE company_id=? ORDER BY word_code,id")
            .bind(company)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let result = book::read_sources(c, company, period).await;
    let (book, source_error) = match result {
        Ok(b) => (Some(b), None),
        Err(e) => (None, Some(e)),
    };
    Ok(Context {
        company_id: company.into(),
        period: p,
        words,
        book,
        source_error,
        batches,
    })
}
#[tauri::command]
pub async fn get_currency_revaluation_context(
    company_id: String,
    period_id: String,
    db: State<'_, Database>,
) -> Result<Context, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let result = context_on(&mut tx, &company_id, &period_id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
#[tauri::command]
pub async fn get_currency_revaluation_batch(
    company_id: String,
    id: String,
    db: State<'_, Database>,
) -> Result<Detail, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let result = detail_on(&mut tx, &company_id, &id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}
#[tauri::command]
pub async fn create_currency_revaluation_draft(
    input: CreateInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Detail, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    create_draft(db.pool(), input, &actor).await
}
