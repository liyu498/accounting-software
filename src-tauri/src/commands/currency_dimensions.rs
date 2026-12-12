use super::{auth::authenticated_actor, currencies::Currency, currency_opening as opening};
use crate::db::{AccountAuxiliaryLink, AuxiliaryCategory, Database, DbPool};
use num_bigint::BigInt;
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;
use std::collections::{BTreeMap, BTreeSet};
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct ItemRef {
    pub id: String,
    pub company_id: String,
    pub category_id: String,
    pub code: String,
    pub name: String,
    pub is_enabled: i32,
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct AuxiliaryHeader {
    pub id: String,
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub category_id: String,
    pub updated_at: String,
    pub updated_by: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct AuxiliaryAllocation {
    pub id: String,
    pub set_id: String,
    pub company_id: String,
    pub item_id: String,
    pub opening_debit: f64,
    pub opening_credit: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinancialAuxiliary {
    pub category_id: String,
    pub set: Option<AuxiliaryHeader>,
    pub allocations: Vec<AuxiliaryAllocation>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Source {
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub parent: opening::OpeningSet,
    pub control: opening::OpeningControl,
    pub base_currency: Currency,
    pub currencies: Vec<Currency>,
    pub links: Vec<AccountAuxiliaryLink>,
    pub categories: Vec<AuxiliaryCategory>,
    pub financial_auxiliary: Vec<FinancialAuxiliary>,
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Header {
    pub id: String,
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub parent_set_id: String,
    pub source_basis_json: String,
    pub zero_currencies_json: String,
    pub source_note: String,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub updated_by: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Selection {
    pub auxiliary_category_id: String,
    pub auxiliary_item_id: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct CellHeader {
    pub id: String,
    pub definition_id: String,
    pub company_id: String,
    pub currency_id: String,
    pub combination_key: String,
    pub original_balance: f64,
    pub base_balance: f64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cell {
    #[serde(flatten)]
    pub header: CellHeader,
    pub auxiliary_items: Vec<Selection>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Definition {
    #[serde(flatten)]
    pub header: Header,
    pub cells: Vec<Cell>,
}
#[derive(Debug, Serialize)]
pub struct Context {
    pub source: Source,
    pub items: Vec<ItemRef>,
    pub definition: Option<Definition>,
    pub period_status: String,
    pub finalized_at: Option<String>,
    pub opening_period_id: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CellInput {
    pub currency_id: String,
    pub original_balance: f64,
    pub base_balance: f64,
    pub auxiliary_items: Vec<Selection>,
}
#[derive(Debug, Clone, Deserialize)]
pub struct SaveInput {
    pub company_id: String,
    pub period_id: String,
    pub account_code: String,
    pub source_note: String,
    pub zero_currencies: Vec<String>,
    pub cells: Vec<CellInput>,
    pub expected_definition: Option<Definition>,
    pub expected_source: Source,
    pub expected_items: Vec<ItemRef>,
    pub expected_finalized_at: Option<String>,
}
fn equal<T: Serialize>(a: &T, b: &T) -> Result<(), String> {
    if serde_json::to_value(a).map_err(|e| e.to_string())?
        != serde_json::to_value(b).map_err(|e| e.to_string())?
    {
        return Err("辅助原币期初原定义或来源已变化，请刷新核对".into());
    }
    Ok(())
}
fn key(items: &[Selection]) -> Result<String, String> {
    let mut pairs: Vec<_> = items
        .iter()
        .map(|a| (&a.auxiliary_category_id, &a.auxiliary_item_id))
        .collect();
    pairs.sort();
    serde_json::to_string(&pairs).map_err(|e| e.to_string())
}
fn buckets(s: &Source) -> Vec<(String, f64, f64)> {
    let mut rows = vec![(
        s.base_currency.id.clone(),
        s.parent.header.base_currency_balance,
        s.parent.header.base_currency_balance,
    )];
    rows.extend(
        s.parent
            .allocations
            .iter()
            .map(|a| (a.currency_id.clone(), a.original_balance, a.base_balance)),
    );
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    rows
}
pub(crate) fn basis(s: &Source) -> Result<serde_json::Value, String> {
    let currencies: Vec<_>=buckets(s).iter().map(|(id,orig,base)|Ok(serde_json::json!({"currency_id":id,"original_units":opening::original(*orig)?.to_string(),"base_units":opening::cents(*base)?.to_string()}))).collect::<Result<_,String>>()?;
    let mut links: Vec<_> = s.links.iter().collect();
    links.sort_by(|a, b| a.auxiliary_category_id.cmp(&b.auxiliary_category_id));
    let links:Vec<_>=links.iter().map(|a|serde_json::json!({"category_id":a.auxiliary_category_id,"is_required":a.is_required})).collect();
    let mut aux: Vec<_> = s.financial_auxiliary.iter().collect();
    aux.sort_by(|a, b| a.category_id.cmp(&b.category_id));
    let financial_auxiliary:Vec<_>=aux.iter().map(|a|{
        let mut rows:Vec<_>=a.allocations.iter().collect();rows.sort_by(|a,b|a.item_id.cmp(&b.item_id));
        let rows:Vec<_>=rows.iter().map(|r|Ok(serde_json::json!({"id":r.id,"item_id":r.item_id,"debit":opening::cents(r.opening_debit)?.to_string(),"credit":opening::cents(r.opening_credit)?.to_string()}))).collect::<Result<_,String>>()?;
        Ok(serde_json::json!({"category_id":a.category_id,"set_id":a.set.as_ref().map(|s|&s.id),"allocations":rows}))
    }).collect::<Result<_,String>>()?;
    Ok(
        serde_json::json!({"company_id":s.company_id,"period_id":s.period_id,"account_code":s.account_code,"parent_id":s.parent.header.id,"parent_version":s.parent.header.version,"base_currency_id":s.base_currency.id,"control_debit":opening::cents(s.control.opening_debit)?.to_string(),"control_credit":opening::cents(s.control.opening_credit)?.to_string(),"currencies":currencies,"links":links,"financial_auxiliary":financial_auxiliary}),
    )
}
async fn read_definition(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
    account: &str,
) -> Result<Option<Definition>, String> {
    let h:Option<Header>=sqlx::query_as("SELECT * FROM currency_opening_dimensions WHERE company_id=? AND period_id=? AND account_code=?").bind(company).bind(period).bind(account).fetch_optional(&mut *c).await.map_err(|e|e.to_string())?;
    let Some(h) = h else { return Ok(None) };
    if h.version < 1
        || h.version > 9007199254740991
        || h.source_note.trim().is_empty()
        || h.source_note.chars().count() > 200
    {
        return Err("辅助原币期初原定义无效".into());
    }
    let _: serde_json::Value =
        serde_json::from_str(&h.source_basis_json).map_err(|_| "辅助原币期初来源记录损坏")?;
    let _: Vec<String> =
        serde_json::from_str(&h.zero_currencies_json).map_err(|_| "辅助原币期初零余额记录损坏")?;
    let headers:Vec<CellHeader>=sqlx::query_as("SELECT * FROM currency_opening_dimension_cells WHERE definition_id=? ORDER BY currency_id,combination_key").bind(&h.id).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let mut cells = Vec::new();
    for cell in headers {
        if cell.company_id != company {
            return Err("辅助原币组合不属于当前账套".into());
        }
        opening::original(cell.original_balance)?;
        opening::cents(cell.base_balance)?;
        let selections:Vec<(String,String,String)>=sqlx::query_as("SELECT company_id,auxiliary_category_id,auxiliary_item_id FROM currency_opening_dimension_items WHERE cell_id=? ORDER BY auxiliary_category_id").bind(&cell.id).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
        let mut items = Vec::new();
        for (owner, cat, item) in selections {
            let valid:i64=sqlx::query_scalar("SELECT COUNT(*) FROM auxiliary_items i JOIN auxiliary_categories c ON c.id=i.category_id WHERE i.id=? AND i.company_id=? AND i.category_id=? AND c.company_id=?").bind(&item).bind(company).bind(&cat).bind(company).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
            if owner != company || valid != 1 {
                return Err("辅助原币期初项目引用无效".into());
            }
            items.push(Selection {
                auxiliary_category_id: cat,
                auxiliary_item_id: item,
            });
        }
        if key(&items)? != cell.combination_key {
            return Err("辅助原币期初组合记录损坏".into());
        }
        cells.push(Cell {
            header: cell,
            auxiliary_items: items,
        });
    }
    Ok(Some(Definition { header: h, cells }))
}
pub(crate) async fn read_on(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
    account: &str,
) -> Result<Context, String> {
    let p = opening::read_context_on(c, company, period).await?;
    let parent = p
        .sets
        .iter()
        .find(|r| r.header.account_code == account)
        .cloned()
        .ok_or("请先登记该科目的外币期初")?;
    let control = p
        .controls
        .iter()
        .find(|r| r.account.code == account)
        .cloned()
        .ok_or("该科目的财务期初缺失")?;
    let links:Vec<AccountAuxiliaryLink>=sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE company_id=? AND account_code=? ORDER BY auxiliary_category_id").bind(company).bind(account).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
    let mut categories = Vec::new();
    let mut items = Vec::new();
    let mut financial_auxiliary = Vec::new();
    for l in &links {
        if l.is_required != 0 && l.is_required != 1 {
            return Err("辅助关联必填标记无效".into());
        }
        let category: AuxiliaryCategory =
            sqlx::query_as("SELECT * FROM auxiliary_categories WHERE id=? AND company_id=?")
                .bind(&l.auxiliary_category_id)
                .bind(company)
                .fetch_optional(&mut *c)
                .await
                .map_err(|e| e.to_string())?
                .ok_or("辅助类别引用缺失或不属于当前账套")?;
        let directory:Vec<ItemRef>=sqlx::query_as("SELECT id,company_id,category_id,code,name,is_enabled FROM auxiliary_items WHERE company_id=? AND category_id=? ORDER BY id").bind(company).bind(&category.id).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
        let set:Option<AuxiliaryHeader>=sqlx::query_as("SELECT * FROM auxiliary_opening_sets WHERE company_id=? AND period_id=? AND account_code=? AND category_id=?").bind(company).bind(period).bind(account).bind(&category.id).fetch_optional(&mut *c).await.map_err(|e|e.to_string())?;
        let allocations: Vec<AuxiliaryAllocation> = if let Some(h) = &set {
            sqlx::query_as(
                "SELECT * FROM auxiliary_opening_allocations WHERE set_id=? ORDER BY item_id",
            )
            .bind(&h.id)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| e.to_string())?
        } else {
            Vec::new()
        };
        if allocations
            .iter()
            .any(|a| a.company_id != company || !directory.iter().any(|i| i.id == a.item_id))
        {
            return Err("辅助财务期初项目引用无效".into());
        }
        financial_auxiliary.push(FinancialAuxiliary {
            category_id: category.id.clone(),
            set,
            allocations,
        });
        categories.push(category);
        items.extend(directory);
    }
    categories.sort_by(|a, b| a.id.cmp(&b.id));
    items.sort_by(|a, b| a.id.cmp(&b.id));
    let currency_ids: BTreeSet<_> = std::iter::once(parent.header.base_currency_id.clone())
        .chain(parent.allocations.iter().map(|r| r.currency_id.clone()))
        .collect();
    let definition = read_definition(c, company, period, account).await?;
    if definition
        .as_ref()
        .is_some_and(|d| d.header.parent_set_id != parent.header.id)
    {
        return Err("辅助原币期初父记录引用无效".into());
    }
    Ok(Context {
        source: Source {
            company_id: company.into(),
            period_id: period.into(),
            account_code: account.into(),
            parent,
            control,
            base_currency: p.base_currency,
            currencies: p
                .currencies
                .into_iter()
                .filter(|r| currency_ids.contains(&r.id))
                .collect(),
            links,
            categories,
            financial_auxiliary,
        },
        items,
        definition,
        period_status: p.period_status,
        finalized_at: p.financial_finalized_at,
        opening_period_id: p.opening_period_id,
    })
}
fn validate(
    cells: &[CellInput],
    zeros: &[String],
    context: &Context,
    writing: bool,
) -> Result<(), String> {
    let s = &context.source;
    if s.links.is_empty() {
        return Err("当前科目未关联辅助类别".into());
    }
    if opening::difference(&s.parent, &s.control)? != BigInt::from(0) {
        return Err("科目原币分配与财务期初不一致".into());
    }
    let zero: BTreeSet<_> = zeros.iter().cloned().collect();
    if cells.len() > 5000 || zeros.len() != zero.len() {
        return Err("辅助原币分配行无效或重复".into());
    }
    let buckets = buckets(s);
    let mut keys = BTreeSet::new();
    let mut totals: BTreeMap<String, (BigInt, BigInt)> = BTreeMap::new();
    let mut margins: BTreeMap<String, BigInt> = BTreeMap::new();
    for row in cells {
        if !buckets.iter().any(|b| b.0 == row.currency_id) || zero.contains(&row.currency_id) {
            return Err("币种缺失或零余额确认与分配冲突".into());
        }
        let orig = opening::original(row.original_balance)?;
        let base = opening::cents(row.base_balance)?;
        if row.currency_id == s.base_currency.id && orig != &base * 10000_i32 {
            return Err("本位币原币与本币金额须一致".into());
        }
        let mut cats = BTreeSet::new();
        for a in &row.auxiliary_items {
            let item = context
                .items
                .iter()
                .find(|i| i.id == a.auxiliary_item_id && i.category_id == a.auxiliary_category_id)
                .ok_or("辅助项目缺失或类别不一致")?;
            if !cats.insert(a.auxiliary_category_id.clone())
                || !s
                    .links
                    .iter()
                    .any(|l| l.auxiliary_category_id == a.auxiliary_category_id)
                || writing && item.is_enabled != 1
            {
                return Err("辅助项目停用、未关联或类别重复".into());
            }
            *margins.entry(item.id.clone()).or_default() += &base;
        }
        if s.links
            .iter()
            .any(|l| l.is_required == 1 && !cats.contains(&l.auxiliary_category_id))
        {
            return Err("必填辅助类别未选择项目".into());
        }
        if !keys.insert((row.currency_id.clone(), key(&row.auxiliary_items)?)) {
            return Err("同币种辅助组合重复".into());
        }
        let total = totals.entry(row.currency_id.clone()).or_default();
        total.0 += orig;
        total.1 += base;
    }
    for id in zeros {
        let b = buckets
            .iter()
            .find(|b| &b.0 == id)
            .ok_or("零余额确认币种不存在")?;
        if opening::original(b.1)? != BigInt::from(0) || opening::cents(b.2)? != BigInt::from(0) {
            return Err("只有零余额币种可确认无辅助余额".into());
        }
    }
    for (id, orig, base) in buckets {
        if let Some(t) = totals.get(&id) {
            if t.0 != opening::original(orig)? || t.1 != opening::cents(base)? {
                return Err("币种原币或本币合计不一致".into());
            }
        } else if !zero.contains(&id) {
            return Err("币种未分配，零余额也需明确确认".into());
        }
    }
    let financial =
        opening::cents(s.control.opening_debit)? - opening::cents(s.control.opening_credit)?;
    let mut expected = BTreeMap::new();
    for a in &s.financial_auxiliary {
        if a.set.is_none() {
            return Err("请先明确登记各辅助类别的财务期初，零余额也需确认".into());
        }
        let mut total = BigInt::from(0);
        for r in &a.allocations {
            let debit = opening::cents(r.opening_debit)?;
            let credit = opening::cents(r.opening_credit)?;
            if debit < BigInt::from(0)
                || credit < BigInt::from(0)
                || debit > BigInt::from(0) && credit > BigInt::from(0)
            {
                return Err("辅助财务期初金额无效".into());
            }
            let v = debit - credit;
            total += &v;
            expected.insert(r.item_id.clone(), v);
        }
        if total != financial {
            return Err("辅助财务期初与科目期初不一致".into());
        }
    }
    for id in expected.keys().chain(margins.keys()) {
        if expected.get(id).cloned().unwrap_or_default()
            != margins.get(id).cloned().unwrap_or_default()
        {
            return Err("辅助项目本币期初分配不一致".into());
        }
    }
    Ok(())
}
fn inputs(d: &Definition) -> Vec<CellInput> {
    d.cells
        .iter()
        .map(|r| CellInput {
            currency_id: r.header.currency_id.clone(),
            original_balance: r.header.original_balance,
            base_balance: r.header.base_balance,
            auxiliary_items: r.auxiliary_items.clone(),
        })
        .collect()
}
pub(crate) async fn ensure_reconciled(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
    account: &str,
) -> Result<(), String> {
    let context = read_on(c, company, period, account).await?;
    if context.source.links.is_empty() {
        return Ok(());
    }
    let d = context
        .definition
        .as_ref()
        .ok_or("辅助原币期初未分配，不能确认财务期初")?;
    let saved: serde_json::Value =
        serde_json::from_str(&d.header.source_basis_json).map_err(|_| "辅助原币来源记录损坏")?;
    equal(&saved, &basis(&context.source)?)?;
    let zeros: Vec<String> =
        serde_json::from_str(&d.header.zero_currencies_json).map_err(|_| "零余额记录损坏")?;
    validate(&inputs(d), &zeros, &context, false)
}
pub(crate) async fn snapshot(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
    account: &str,
) -> Result<serde_json::Value, String> {
    let context = read_on(c, company, period, account).await?;
    Ok(
        serde_json::json!({"definition":context.definition,"source":basis(&context.source)?,"links":context.source.links,"categories":context.source.categories,"items":context.items}),
    )
}
async fn scope(c: &mut SqliteConnection, input: &SaveInput) -> Result<Context, String> {
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(&input.company_id)
    .fetch_one(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    if active != 1 {
        return Err("账套已停用或删除".into());
    }
    let context = read_on(c, &input.company_id, &input.period_id, &input.account_code).await?;
    if context.period_status != "open" || context.opening_period_id != input.period_id {
        return Err("已结账或非启用期间不能修改辅助原币期初".into());
    }
    equal(&context.finalized_at, &input.expected_finalized_at)?;
    equal(&context.source, &input.expected_source)?;
    let account = &context.source.control.account;
    let children: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM account_codes WHERE company_id=? AND parent_code=?",
    )
    .bind(&input.company_id)
    .bind(&input.account_code)
    .fetch_one(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    if account.is_enabled != 1 || account.is_detail != 1 || children != 0 {
        return Err("只支持已启用结构末级科目".into());
    }
    for item in &input.expected_items {
        let actual = context
            .items
            .iter()
            .find(|i| i.id == item.id)
            .ok_or("所选辅助项目已变化")?;
        equal(actual, item)?;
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
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'辅助原币期初',?,?,'high','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&input.company_id).bind(if after.is_none(){"删除分配"}else if before.is_some(){"修改分配"}else{"登记分配"}).bind(&input.account_code).bind(serde_json::json!({"period_id":input.period_id,"source":input.expected_source,"items":input.expected_items,"before":before,"after":after}).to_string()).bind(actor).execute(c).await.map_err(|e|e.to_string())?;
    Ok(())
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
    let context = scope(&mut tx, &input).await?;
    let old = context.definition.as_ref();
    equal(&context.definition, &input.expected_definition)?;
    if old.is_some() && context.finalized_at.is_some() {
        return Err("辅助原币期初已确认锁定".into());
    }
    validate(&input.cells, &input.zero_currencies, &context, true)?;
    let ids: BTreeSet<_> = input
        .cells
        .iter()
        .flat_map(|r| {
            r.auxiliary_items
                .iter()
                .map(|a| a.auxiliary_item_id.clone())
        })
        .collect();
    let expected_ids: BTreeSet<_> = input.expected_items.iter().map(|i| i.id.clone()).collect();
    if ids != expected_ids || expected_ids.len() != input.expected_items.len() {
        return Err("所选辅助项目原定义不完整".into());
    }
    let note = if old.is_some_and(|d| d.header.source_note == input.source_note) {
        input.source_note.clone()
    } else {
        input.source_note.trim().to_string()
    };
    if note.is_empty() || note.chars().count() > 200 {
        return Err("请填写分配来源，最多200字".into());
    }
    let version = old
        .map(|d| d.header.version)
        .unwrap_or(0)
        .checked_add(1)
        .filter(|v| *v <= 9007199254740991)
        .ok_or("辅助原币期初版本超限")?;
    let id = old
        .map(|d| d.header.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let now = chrono::Utc::now().to_rfc3339();
    let mut zeros = input.zero_currencies.clone();
    zeros.sort();
    let header = Header {
        id: id.clone(),
        company_id: input.company_id.clone(),
        period_id: input.period_id.clone(),
        account_code: input.account_code.clone(),
        parent_set_id: context.source.parent.header.id.clone(),
        source_basis_json: basis(&context.source)?.to_string(),
        zero_currencies_json: serde_json::to_string(&zeros).map_err(|e| e.to_string())?,
        source_note: note,
        version,
        created_at: old
            .map(|d| d.header.created_at.clone())
            .unwrap_or_else(|| now.clone()),
        updated_at: now,
        updated_by: actor.into(),
    };
    let h = &header;
    sqlx::query("INSERT INTO currency_opening_dimensions(id,company_id,period_id,account_code,parent_set_id,source_basis_json,zero_currencies_json,source_note,version,created_at,updated_at,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(company_id,period_id,account_code) DO UPDATE SET source_basis_json=excluded.source_basis_json,zero_currencies_json=excluded.zero_currencies_json,source_note=excluded.source_note,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by").bind(&h.id).bind(&h.company_id).bind(&h.period_id).bind(&h.account_code).bind(&h.parent_set_id).bind(&h.source_basis_json).bind(&h.zero_currencies_json).bind(&h.source_note).bind(h.version).bind(&h.created_at).bind(&h.updated_at).bind(&h.updated_by).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    sqlx::query("DELETE FROM currency_opening_dimension_cells WHERE definition_id=?")
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let mut cells = Vec::new();
    for row in &input.cells {
        let k = key(&row.auxiliary_items)?;
        let cell_id = old
            .and_then(|d| {
                d.cells.iter().find(|c| {
                    c.header.currency_id == row.currency_id && c.header.combination_key == k
                })
            })
            .map(|c| c.header.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        sqlx::query("INSERT INTO currency_opening_dimension_cells(id,definition_id,company_id,currency_id,combination_key,original_balance,base_balance) VALUES(?,?,?,?,?,?,?)").bind(&cell_id).bind(&id).bind(&input.company_id).bind(&row.currency_id).bind(&k).bind(row.original_balance).bind(row.base_balance).execute(&mut *tx).await.map_err(|e|e.to_string())?;
        let mut selections = row.auxiliary_items.clone();
        selections.sort_by(|a, b| a.auxiliary_category_id.cmp(&b.auxiliary_category_id));
        for a in &selections {
            sqlx::query("INSERT INTO currency_opening_dimension_items(cell_id,company_id,auxiliary_category_id,auxiliary_item_id) VALUES(?,?,?,?)").bind(&cell_id).bind(&input.company_id).bind(&a.auxiliary_category_id).bind(&a.auxiliary_item_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
        }
        cells.push(Cell {
            header: CellHeader {
                id: cell_id,
                definition_id: id.clone(),
                company_id: input.company_id.clone(),
                currency_id: row.currency_id.clone(),
                combination_key: k,
                original_balance: row.original_balance,
                base_balance: row.base_balance,
            },
            auxiliary_items: selections,
        });
    }
    cells.sort_by(|a, b| {
        a.header
            .currency_id
            .cmp(&b.header.currency_id)
            .then(a.header.combination_key.cmp(&b.header.combination_key))
    });
    let saved = Definition { header, cells };
    equal(
        &Some(saved.clone()),
        &read_definition(
            &mut tx,
            &input.company_id,
            &input.period_id,
            &input.account_code,
        )
        .await?,
    )?;
    audit(&mut tx, &input, old, Some(&saved), actor).await?;
    scope(&mut tx, &input).await?;
    equal(
        &Some(saved.clone()),
        &read_definition(
            &mut tx,
            &input.company_id,
            &input.period_id,
            &input.account_code,
        )
        .await?,
    )?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(saved)
}
pub(crate) async fn remove(pool: &DbPool, input: SaveInput, actor: &str) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let context = scope(&mut tx, &input).await?;
    if context.finalized_at.is_some() {
        return Err("辅助原币期初已确认锁定".into());
    }
    equal(&context.definition, &input.expected_definition)?;
    let old = context
        .definition
        .as_ref()
        .ok_or("辅助原币期初原定义缺失")?;
    audit(&mut tx, &input, Some(old), None, actor).await?;
    let checked = scope(&mut tx, &input).await?;
    equal(&checked.definition, &context.definition)?;
    sqlx::query("DELETE FROM currency_opening_dimensions WHERE id=? AND company_id=?")
        .bind(&old.header.id)
        .bind(&input.company_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let checked = scope(&mut tx, &input).await?;
    if checked.definition.is_some() {
        return Err("辅助原币期初删除回读不一致".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn get_currency_opening_dimensions(
    company_id: String,
    period_id: String,
    account_code: String,
    db: State<'_, Database>,
) -> Result<Context, String> {
    let mut c = db.pool().acquire().await.map_err(|e| e.to_string())?;
    read_on(&mut c, &company_id, &period_id, &account_code).await
}
#[tauri::command]
pub async fn save_currency_opening_dimensions(
    input: SaveInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Definition, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    save(db.pool(), input, &actor).await
}
#[tauri::command]
pub async fn delete_currency_opening_dimensions(
    input: SaveInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    remove(db.pool(), input, &actor).await
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn database() -> (Database, std::path::PathBuf) {
        let path =
            std::env::temp_dir().join(format!("currency-dimensions-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for sql in [
            "INSERT INTO companies(id,code,name,enable_year,enable_month) VALUES('a','DIM','联合期初验收',2026,11),('b','OTHER','隔离账套',2026,11)",
            "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','a',2026,11,'2026-11-01','2026-11-30')",
            "INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,has_auxiliary) VALUES('a','1002','外币存款','asset','debit',1)",
            "INSERT INTO initial_balances(id,period_id,account_code,opening_debit) VALUES('initial','p','1002',100)",
            "INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('cny','a','CNY','人民币',1,1),('usd','a','USD','美元',7.9,0)",
            "INSERT INTO currency_opening_sets(id,company_id,period_id,account_code,base_currency_id,base_currency_balance,source,version,created_at,updated_at,updated_by) VALUES('fx','a','p','1002','cny',28.75,'原账簿',1,'original','original','原登记人')",
            "INSERT INTO currency_opening_lines(id,set_id,company_id,currency_id,original_balance,base_balance) VALUES('fx-usd','fx','a','usd',10.123456,71.25)",
            "INSERT INTO auxiliary_categories(id,company_id,code,name) VALUES('customer','a','CUS','客户'),('project','a','PRJ','项目')",
            "INSERT INTO auxiliary_items(id,company_id,category_id,code,name) VALUES('ca','a','customer','C1','客户甲'),('cb','a','customer','C2','客户乙'),('pa','a','project','P1','项目甲'),('pb','a','project','P2','项目乙')",
            "INSERT INTO account_auxiliary_links(id,company_id,account_code,auxiliary_category_id,is_required) VALUES('l1','a','1002','customer',1),('l2','a','1002','project',0)",
            "INSERT INTO auxiliary_opening_sets(id,company_id,period_id,account_code,category_id,updated_by) VALUES('aux-customer','a','p','1002','customer','原登记人'),('aux-project','a','p','1002','project','原登记人')",
            "INSERT INTO auxiliary_opening_allocations(id,set_id,company_id,item_id,opening_debit) VALUES('aca','aux-customer','a','ca',68.75),('acb','aux-customer','a','cb',31.25),('apa','aux-project','a','pa',68.75),('apb','aux-project','a','pb',31.25)",
        ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
        (db, path)
    }
    async fn context(db: &Database) -> Context {
        let mut c = db.pool().acquire().await.unwrap();
        read_on(&mut c, "a", "p", "1002").await.unwrap()
    }
    async fn input(db: &Database) -> SaveInput {
        let c = context(db).await;
        let cell = |currency: &str, orig: f64, base: f64, cust: &str, proj: &str| CellInput {
            currency_id: currency.into(),
            original_balance: orig,
            base_balance: base,
            auxiliary_items: vec![
                Selection {
                    auxiliary_category_id: "customer".into(),
                    auxiliary_item_id: cust.into(),
                },
                Selection {
                    auxiliary_category_id: "project".into(),
                    auxiliary_item_id: proj.into(),
                },
            ],
        };
        SaveInput {
            company_id: "a".into(),
            period_id: "p".into(),
            account_code: "1002".into(),
            source_note: "原辅助币种余额表".into(),
            zero_currencies: vec![],
            cells: vec![
                cell("cny", 28.75, 28.75, "ca", "pa"),
                cell("usd", 6.0, 40.0, "ca", "pa"),
                cell("usd", 4.123456, 31.25, "cb", "pb"),
            ],
            expected_source: c.source,
            expected_items: c.items,
            expected_definition: c.definition,
            expected_finalized_at: c.finalized_at,
        }
    }
    async fn cleanup(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "remove joint currency fixture");
    }
    #[tokio::test]
    async fn saves_joint_cells_and_preserves_six_places_with_real_audit_actor() {
        let (db, path) = database().await;
        let i = input(&db).await;
        let saved = save(db.pool(), i.clone(), "实际复核员").await.unwrap();
        assert_eq!(saved.header.updated_by, "实际复核员");
        assert_eq!(saved.cells.len(), 3);
        assert!(saved
            .cells
            .iter()
            .any(|c| c.header.original_balance == 4.123456));
        let b: serde_json::Value = serde_json::from_str(&saved.header.source_basis_json).unwrap();
        assert_eq!(b["currencies"][1]["original_units"], "10123456");
        let mut c = db.pool().acquire().await.unwrap();
        ensure_reconciled(&mut c, "a", "p", "1002").await.unwrap();
        drop(c);
        assert!(save(db.pool(), i, "晚到编辑").await.is_err());
        let actor: String = sqlx::query_scalar(
            "SELECT operator FROM operation_audit_logs WHERE module_name='辅助原币期初'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(actor, "实际复核员");
        cleanup(db, path).await;
    }
    #[tokio::test]
    async fn rejects_wrong_joint_marginals_duplicates_required_and_foreign_items() {
        let (db, path) = database().await;
        for kind in 0..6 {
            let mut i = input(&db).await;
            match kind {
                0 => i.cells[2].auxiliary_items[1].auxiliary_item_id = "pa".into(),
                1 => i.cells.push(i.cells[0].clone()),
                2 => i.cells[0].auxiliary_items.clear(),
                3 => i.cells[0].auxiliary_items[0].auxiliary_item_id = "missing".into(),
                4 => i.cells[2].original_balance = 4.123457,
                _ => i.cells[0].original_balance = 28.76,
            };
            assert!(
                save(db.pool(), i, "复核员").await.is_err(),
                "accepted invalid definition {kind}"
            );
        }
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currency_opening_dimensions")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(n, 0);
        cleanup(db, path).await;
    }
    #[tokio::test]
    async fn zero_openings_require_explicit_financial_sources_and_currency_acknowledgments() {
        let (db, path) = database().await;
        for sql in [
            "UPDATE initial_balances SET opening_debit=0",
            "UPDATE currency_opening_sets SET base_currency_balance=0",
            "UPDATE currency_opening_lines SET original_balance=0,base_balance=0",
            "DELETE FROM auxiliary_opening_allocations",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        let mut i = input(&db).await;
        i.cells.clear();
        i.expected_items.clear();
        assert!(save(db.pool(), i.clone(), "复核员").await.is_err());
        i.zero_currencies = vec!["cny".into(), "usd".into()];
        save(db.pool(), i, "复核员").await.unwrap();
        let mut c = db.pool().acquire().await.unwrap();
        ensure_reconciled(&mut c, "a", "p", "1002").await.unwrap();
        drop(c);
        sqlx::query("DELETE FROM auxiliary_opening_sets WHERE id='aux-project'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut c = db.pool().acquire().await.unwrap();
        assert!(ensure_reconciled(&mut c, "a", "p", "1002").await.is_err());
        drop(c);
        cleanup(db, path).await;
    }
    #[tokio::test]
    async fn audit_failure_or_late_balanced_rewrite_rolls_back_every_write() {
        for body in ["SELECT RAISE(ABORT,'audit unavailable');","UPDATE currency_opening_dimension_cells SET original_balance=original_balance+1 WHERE currency_id='usd';","UPDATE auxiliary_items SET is_enabled=0 WHERE id='ca';","UPDATE currency_opening_sets SET version=2 WHERE id='fx';"]{
            let(db,path)=database().await;let i=input(&db).await;sqlx::query(&format!("CREATE TRIGGER corrupt_dimension AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='辅助原币期初' BEGIN {body} END")).execute(db.pool()).await.unwrap();
            assert!(save(db.pool(),i,"复核员").await.is_err(),"accepted late change {body}");
            let n:i64=sqlx::query_scalar("SELECT COUNT(*) FROM currency_opening_dimensions").fetch_one(db.pool()).await.unwrap();assert_eq!(n,0);let n:i64=sqlx::query_scalar("SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='辅助原币期初'").fetch_one(db.pool()).await.unwrap();assert_eq!(n,0);cleanup(db,path).await;
        }
    }
    #[tokio::test]
    async fn parent_changes_are_stale_and_selected_item_history_is_protected() {
        let (db, path) = database().await;
        save(db.pool(), input(&db).await, "复核员").await.unwrap();
        let mut c = db.pool().acquire().await.unwrap();
        assert!(
            super::super::auxiliary_settings::item_used(&mut c, "ca", "a")
                .await
                .unwrap()
        );
        drop(c);
        assert!(
            sqlx::query("DELETE FROM currency_opening_sets WHERE id='fx'")
                .execute(db.pool())
                .await
                .is_err()
        );
        sqlx::query("UPDATE currency_opening_sets SET version=2 WHERE id='fx'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut c = db.pool().acquire().await.unwrap();
        assert!(ensure_reconciled(&mut c, "a", "p", "1002").await.is_err());
        drop(c);
        let i = input(&db).await;
        remove(db.pool(), i, "复核员").await.unwrap();
        assert!(context(&db).await.definition.is_none());
        cleanup(db, path).await;
    }
    #[tokio::test]
    async fn confirmed_legacy_missing_definition_can_be_supplemented_once_only() {
        let (db, path) = database().await;
        sqlx::query("INSERT INTO account_balances(id,period_id,account_code,opening_debit) VALUES('posted','p','1002',100)").execute(db.pool()).await.unwrap();
        sqlx::query(
            "UPDATE accounting_periods SET initial_balances_finalized_at='confirmed' WHERE id='p'",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let i = input(&db).await;
        save(db.pool(), i, "复核员").await.unwrap();
        let mut i = input(&db).await;
        assert!(save(db.pool(), i.clone(), "复核员").await.is_err());
        assert!(remove(db.pool(), i.clone(), "复核员").await.is_err());
        i.expected_source.control.initial_id = "draft".into();
        assert!(save(db.pool(), i, "复核员").await.is_err());
        cleanup(db, path).await;
    }
    #[tokio::test]
    async fn concurrent_source_changes_and_closed_periods_reject_stale_writes() {
        for sql in ["UPDATE auxiliary_items SET name='已更名' WHERE id='ca'","UPDATE auxiliary_items SET is_enabled=0 WHERE id='ca'","UPDATE accounting_periods SET status='closed' WHERE id='p'","UPDATE companies SET is_active=0 WHERE id='a'","UPDATE initial_balances SET opening_debit=101 WHERE id='initial'","UPDATE account_auxiliary_links SET is_required=1 WHERE auxiliary_category_id='project'"]{
            let(db,path)=database().await;let i=input(&db).await;sqlx::query(sql).execute(db.pool()).await.unwrap();assert!(save(db.pool(),i,"复核员").await.is_err(),"accepted source change {sql}");cleanup(db,path).await;
        }
    }

    #[tokio::test]
    async fn actual_dimension_commands_require_a_session_and_record_its_actor() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        use tauri::Manager;
        let (db, path) = database().await;
        let app = tauri::test::mock_app();
        app.manage(db);
        let state = app.state::<Database>();
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "dimension-reviewer".into(),
                real_name: "联合期初复核员".into(),
                password: password.clone(),
            },
            state.clone(),
        )
        .await
        .unwrap();
        let token = login(
            LoginRequest {
                username: "dimension-reviewer".into(),
                password,
            },
            state.clone(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        assert!(save_currency_opening_dimensions(
            input(&state).await,
            "invalid-session".into(),
            state.clone()
        )
        .await
        .is_err());
        let saved =
            save_currency_opening_dimensions(input(&state).await, token.clone(), state.clone())
                .await
                .unwrap();
        assert_eq!(
            saved.header.updated_by,
            "联合期初复核员 (dimension-reviewer)"
        );
        assert!(delete_currency_opening_dimensions(
            input(&state).await,
            "invalid-session".into(),
            state.clone()
        )
        .await
        .is_err());
        delete_currency_opening_dimensions(input(&state).await, token, state.clone())
            .await
            .unwrap();
        let actors: Vec<String> = sqlx::query_scalar(
            "SELECT operator FROM operation_audit_logs WHERE module_name='辅助原币期初'",
        )
        .fetch_all(state.pool())
        .await
        .unwrap();
        assert_eq!(actors.len(), 2);
        assert!(actors
            .iter()
            .all(|actor| actor == "联合期初复核员 (dimension-reviewer)"));
        state.pool().close().await;
        drop(state);
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "remove authenticated dimension fixture");
    }

    #[tokio::test]
    async fn concurrent_dimension_writers_cannot_overwrite_the_same_original() {
        let (db, path) = database().await;
        let i = input(&db).await;
        let (a, b) = tokio::join!(
            save(db.pool(), i.clone(), "复核甲"),
            save(db.pool(), i, "复核乙")
        );
        assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
        let n: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='辅助原币期初'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(n, 1);
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn historical_item_names_and_disabled_status_do_not_destroy_confirmed_balances() {
        let (db, path) = database().await;
        save(db.pool(), input(&db).await, "复核员").await.unwrap();
        sqlx::query("UPDATE auxiliary_items SET name='历史客户新名称',is_enabled=0 WHERE id='ca'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut c = db.pool().acquire().await.unwrap();
        ensure_reconciled(&mut c, "a", "p", "1002").await.unwrap();
        drop(c);
        assert!(save(db.pool(), input(&db).await, "复核员").await.is_err());
        // An explicit zero cell still owns its item even without financial allocations.
        for sql in [
            "UPDATE auxiliary_items SET is_enabled=1 WHERE id='ca'",
            "UPDATE initial_balances SET opening_debit=0",
            "UPDATE currency_opening_sets SET base_currency_balance=0,version=2",
            "UPDATE currency_opening_lines SET original_balance=0,base_balance=0",
            "DELETE FROM auxiliary_opening_allocations",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        let mut i = input(&db).await;
        i.cells.truncate(1);
        i.cells[0].original_balance = 0.0;
        i.cells[0].base_balance = 0.0;
        i.zero_currencies = vec!["usd".into()];
        i.expected_items
            .retain(|item| item.id == "ca" || item.id == "pa");
        save(db.pool(), i, "复核员").await.unwrap();
        let mut c = db.pool().acquire().await.unwrap();
        assert!(
            super::super::auxiliary_settings::item_used(&mut c, "ca", "a")
                .await
                .unwrap()
        );
        drop(c);
        cleanup(db, path).await;
    }
}
