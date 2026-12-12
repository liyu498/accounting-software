use crate::db::{AccountCode, CreateAccountCodeInput, DbPool};

fn same(left: &AccountCode, right: &AccountCode) -> bool {
    serde_json::to_value(left).ok() == serde_json::to_value(right).ok()
}
async fn chart(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    company: &str,
) -> Result<Vec<AccountCode>, String> {
    sqlx::query_as("SELECT * FROM account_codes WHERE company_id=? ORDER BY code")
        .bind(company)
        .fetch_all(&mut **tx)
        .await
        .map_err(|e| e.to_string())
}
async fn active(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>, company: &str) -> Result<(), String> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM companies WHERE id=? AND is_active=1 AND is_deleted=0)",
    )
    .bind(company)
    .fetch_one(&mut **tx)
    .await
    .map_err(|e| e.to_string())?;
    if !exists {
        return Err("账套不存在、已停用或删除".into());
    }
    Ok(())
}
fn valid(row: &AccountCode, original: Option<&AccountCode>) -> Result<(), String> {
    if row.code.trim().is_empty()
        || row.code.chars().count() > 64
        || row.name.trim().is_empty()
        || row.name.chars().count() > 200
        || !(1..=9).contains(&row.level)
        || !["debit", "credit"].contains(&row.normal_balance.as_str())
        || [
            row.is_detail,
            row.is_enabled,
            row.has_quantity,
            row.has_auxiliary,
        ]
        .iter()
        .any(|v| ![0, 1].contains(v))
    {
        return Err("科目编码、名称、方向、级次或启停字段无效".into());
    }
    if ![
        "asset",
        "liability",
        "equity",
        "cost",
        "revenue",
        "expense",
        "income",
    ]
    .contains(&row.account_type.as_str())
        && original.is_none_or(|old| old.account_type != row.account_type)
    {
        return Err("科目类别标识无效，不能直接迁移历史口径".into());
    }
    if row.has_quantity == 1
        && row
            .default_unit
            .as_deref()
            .is_none_or(|v| v.trim().is_empty())
    {
        return Err("数量核算必须登记计量单位".into());
    }
    Ok(())
}
fn structure(left: &AccountCode, right: &AccountCode) -> bool {
    let mut left = left.clone();
    left.name = right.name.clone();
    left.is_enabled = right.is_enabled;
    same(&left, right)
}
#[derive(Clone, Copy, PartialEq)]
enum ReferenceChange {
    Hierarchy,
    Definition,
    Delete,
}
fn reference_change(old: &AccountCode, current: Option<&AccountCode>) -> ReferenceChange {
    let Some(current) = current else {
        return ReferenceChange::Delete;
    };
    let mut expected = old.clone();
    expected.name = current.name.clone();
    expected.is_enabled = current.is_enabled;
    expected.is_detail = current.is_detail;
    if old.is_detail != current.is_detail && same(&expected, current) {
        ReferenceChange::Hierarchy
    } else {
        ReferenceChange::Definition
    }
}
async fn references(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    row: &AccountCode,
    change: ReferenceChange,
) -> Result<bool, String> {
    if super::accounts::account_usage_count(&row.company_id, &row.code, tx).await? > 0 {
        return Ok(true);
    }
    let count:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM initial_balances b JOIN accounting_periods p ON p.id=b.period_id WHERE p.company_id=?1 AND b.account_code=?2) + (SELECT COUNT(*) FROM account_auxiliary_links WHERE company_id=?1 AND account_code=?2) + (SELECT COUNT(*) FROM matching_rules WHERE company_id=?1 AND (source_account_code=?2 OR target_account_code=?2)) + (SELECT COUNT(*) FROM settlement_rules WHERE company_id=?1 AND target_account_code=?2) + (SELECT COUNT(*) FROM asset_categories WHERE company_id=?1 AND (asset_account=?2 OR accumulated_depreciation_account=?2 OR expense_account=?2)) + (SELECT COUNT(*) FROM inventory_items WHERE company_id=?1 AND default_subject=?2) + (SELECT COUNT(*) FROM inventory_categories WHERE company_id=?1 AND (inventory_subject=?2 OR cost_subject=?2))")
        .bind(&row.company_id).bind(&row.code).fetch_one(&mut **tx).await.map_err(|e|e.to_string())?;
    if count > 0 {
        return Ok(true);
    }
    for (table, fields) in [
        ("currency_opening_sets", "account_code=?2"),
        ("currency_account_policies", "account_code=?2"),
        (
            "fixed_assets",
            "asset_account=?2 OR accumulated_depreciation_account=?2 OR expense_account=?2",
        ),
        (
            "fixed_asset_depreciation_lines",
            "expense_account=?2 OR accumulated_depreciation_account=?2",
        ),
        ("inventory_items", "inventory_subject=?2 OR cost_subject=?2"),
        ("inventory_opening_balances", "inventory_subject=?2"),
        ("inventory_stocktake_lines", "inventory_subject=?2"),
        (
            "cost_carryover_records",
            "debit_subject=?2 OR credit_subject=?2",
        ),
        ("account_transfers", "fee_subject_code=?2"),
        ("automation_jobs", "debit_subject=?2 OR credit_subject=?2"),
    ] {
        let query = format!("SELECT COUNT(*) FROM {table} WHERE company_id=?1 AND ({fields})");
        let count: i64 = sqlx::query_scalar(&query)
            .bind(&row.company_id)
            .bind(&row.code)
            .fetch_one(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
        if count > 0 {
            return Ok(true);
        }
    }
    // Report account tokens support summary accounts; changing only the leaf flag keeps their identity.
    if change != ReferenceChange::Hierarchy {
        let formulas:Vec<String>=sqlx::query_scalar("SELECT i.formula FROM report_items i JOIN report_templates t ON t.id=i.template_id JOIN companies c ON c.id=?1 WHERE (t.company_id=c.id OR (t.company_id IS NULL AND t.is_system=1 AND t.accounting_system=c.accounting_system)) AND i.formula IS NOT NULL AND TRIM(i.formula)!=''")
        .bind(&row.company_id).fetch_all(&mut **tx).await.map_err(|e|e.to_string())?;
        for formula in formulas {
            if super::report_formula_settings::formula_terms(&formula)?
                .iter()
                .any(|(_, term)| term.rsplit(':').next() == Some(row.code.as_str()))
            {
                return Ok(true);
            }
        }
        let mappings:i64=sqlx::query_scalar("SELECT COUNT(*) FROM report_account_mappings m JOIN report_items i ON i.id=m.report_item_id JOIN report_templates t ON t.id=i.template_id JOIN companies c ON c.id=?1 WHERE m.account_code=?2 AND (t.company_id=c.id OR (t.company_id IS NULL AND t.is_system=1 AND t.accounting_system=c.accounting_system))")
        .bind(&row.company_id).bind(&row.code).fetch_one(&mut **tx).await.map_err(|e|e.to_string())?;
        if mappings > 0 {
            return Ok(true);
        }
    }
    let rules: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT rule_type,source_formula FROM settlement_rules WHERE company_id=?")
            .bind(&row.company_id)
            .fetch_all(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
    for (kind, source) in rules {
        if kind != "profit_loss"
            && super::settlement::parse_source_codes(source.as_deref().unwrap_or(""))?
                .contains(&row.code)
        {
            return Ok(true);
        }
    }
    let templates: Vec<String> =
        sqlx::query_scalar("SELECT entries_json FROM voucher_templates WHERE company_id=?")
            .bind(&row.company_id)
            .fetch_all(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
    for raw in templates {
        let rows: serde_json::Value =
            serde_json::from_str(&raw).map_err(|_| "凭证模板资料损坏，无法证明科目未引用")?;
        let entries = rows
            .as_array()
            .ok_or("凭证模板结构无效，无法证明科目未引用")?;
        if entries.iter().any(|v| {
            ["accountCode", "account_code"]
                .iter()
                .any(|key| v.get(key).and_then(|x| x.as_str()) == Some(&row.code))
        }) {
            return Ok(true);
        }
    }
    if change == ReferenceChange::Delete {
        let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM account_balances b JOIN accounting_periods p ON p.id=b.period_id WHERE p.company_id=? AND b.account_code=?").bind(&row.company_id).bind(&row.code).fetch_one(&mut **tx).await.map_err(|e|e.to_string())?;
        if count > 0 {
            return Ok(true);
        }
    }
    Ok(false)
}
async fn commit_chart(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    before: &[AccountCode],
    after: &[AccountCode],
    company: &str,
    code: &str,
    action: &str,
    actor: &str,
) -> Result<(), String> {
    let mut desired = after.to_vec();
    desired.sort_by(|a, b| a.code.cmp(&b.code));
    if serde_json::to_value(chart(tx, company).await?).ok() != serde_json::to_value(&desired).ok() {
        return Err("科目保存回读不一致，变更已回滚".into());
    }
    let changed_before: Vec<_> = before
        .iter()
        .filter(|old| {
            after
                .iter()
                .find(|row| row.code == old.code)
                .is_none_or(|row| !same(old, row))
        })
        .collect();
    let changed_after: Vec<_> = desired
        .iter()
        .filter(|row| {
            before
                .iter()
                .find(|old| old.code == row.code)
                .is_none_or(|old| !same(old, row))
        })
        .collect();
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'会计科目',?,?,'normal','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(company).bind(action).bind(code).bind(serde_json::json!({"before":changed_before,"after":changed_after}).to_string()).bind(actor).execute(&mut **tx).await.map_err(|e|e.to_string())?;
    active(tx, company).await?;
    for old in before {
        let current = after.iter().find(|row| row.code == old.code);
        let structural = current.is_none_or(|row| !structure(old, row));
        if structural && references(tx, old, reference_change(old, current)).await? {
            return Err("审计后科目新增引用，结构变更已回滚".into());
        }
    }
    if serde_json::to_value(chart(tx, company).await?).ok() != serde_json::to_value(&desired).ok() {
        return Err("审计后科目回读不一致，变更已回滚".into());
    }
    Ok(())
}
pub(super) async fn save(
    input: CreateAccountCodeInput,
    updating: bool,
    pool: &DbPool,
    actor: &str,
) -> Result<AccountCode, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active(&mut tx, &input.company_id).await?;
    let before = chart(&mut tx, &input.company_id).await?;
    let original = before.iter().find(|row| row.code == input.code);
    if updating {
        if !original
            .zip(input.expected_account.as_ref())
            .is_some_and(|(actual, expected)| same(actual, expected))
        {
            return Err("科目原定义已变化或缺失，请刷新重新核对".into());
        }
    } else if original.is_some() || input.expected_account.is_some() {
        return Err("科目编码已存在或新增附带了其他原定义".into());
    }
    let saved = AccountCode {
        code: input.code.trim().into(),
        company_id: input.company_id.clone(),
        name: if original.is_some_and(|old| old.name == input.name) {
            input.name.clone()
        } else {
            input.name.trim().into()
        },
        account_type: input.account_type,
        normal_balance: input.normal_balance.unwrap_or("debit".into()),
        level: input.level,
        parent_code: input.parent_code,
        is_detail: input.is_detail.unwrap_or(1),
        is_enabled: original.map(|v| v.is_enabled).unwrap_or(1),
        has_quantity: input.has_quantity.unwrap_or(0),
        default_unit: input.default_unit,
        has_auxiliary: input.has_auxiliary.unwrap_or(0),
    };
    valid(&saved, original)?;
    if saved.code != input.code {
        return Err("科目编码不能包含首尾空白".into());
    }
    if let Some(old) = original {
        if !structure(old, &saved)
            && (before
                .iter()
                .any(|v| v.parent_code.as_deref() == Some(&old.code))
                || references(&mut tx, old, reference_change(old, Some(&saved))).await?)
        {
            return Err(
                "该科目已在余额或凭证中使用、有下级或已被资料引用，本页只能修改科目名称".into(),
            );
        }
    }
    let parent = if let Some(code) = saved.parent_code.as_deref() {
        let parent = before
            .iter()
            .find(|v| v.code == code && v.is_enabled == 1)
            .ok_or("上级科目不存在或已停用")?;
        if parent.code == saved.code
            || saved.level != parent.level + 1
            || saved.account_type != parent.account_type
            || saved.normal_balance != parent.normal_balance
        {
            return Err("科目层级、类别或余额方向与上级不一致".into());
        }
        let mut current = Some(parent);
        let mut visited = std::collections::HashSet::from([saved.code.clone()]);
        while let Some(row) = current {
            if !visited.insert(row.code.clone()) {
                return Err("科目层级存在循环".into());
            }
            current = before
                .iter()
                .find(|v| Some(&v.code) == row.parent_code.as_ref())
        }
        if parent.is_detail == 1 && references(&mut tx, parent, ReferenceChange::Hierarchy).await? {
            return Err(
                "父级科目已有余额或凭证，或已关联资金账户/资料，不能直接改为非末级科目".into(),
            );
        }
        Some(parent)
    } else {
        if saved.level != 1 {
            return Err("无上级科目只能登记一级科目".into());
        }
        None
    };
    if saved.is_detail == 1
        && before
            .iter()
            .any(|v| v.parent_code.as_deref() == Some(&saved.code))
    {
        return Err("存在下级科目，不能设为末级".into());
    }
    let mut after = before.clone();
    after.retain(|v| v.code != saved.code);
    after.push(saved.clone());
    if let Some(parent) = parent {
        if let Some(row) = after.iter_mut().find(|v| v.code == parent.code) {
            row.is_detail = 0
        }
    }
    if let Some(old) = original {
        if old.parent_code != saved.parent_code {
            if let Some(code) = old.parent_code.as_deref() {
                if !after.iter().any(|v| v.parent_code.as_deref() == Some(code)) {
                    if let Some(row) = after.iter_mut().find(|v| v.code == code) {
                        row.is_detail = 1
                    }
                }
            }
        }
    }
    for row in &after {
        if before
            .iter()
            .find(|v| v.code == row.code)
            .is_some_and(|v| same(v, row))
        {
            continue;
        }
        sqlx::query("INSERT INTO account_codes(code,company_id,name,account_type,normal_balance,level,parent_code,is_detail,is_enabled,has_quantity,default_unit,has_auxiliary) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(company_id,code) DO UPDATE SET name=excluded.name,account_type=excluded.account_type,normal_balance=excluded.normal_balance,level=excluded.level,parent_code=excluded.parent_code,is_detail=excluded.is_detail,is_enabled=excluded.is_enabled,has_quantity=excluded.has_quantity,default_unit=excluded.default_unit,has_auxiliary=excluded.has_auxiliary")
        .bind(&row.code).bind(&row.company_id).bind(&row.name).bind(&row.account_type).bind(&row.normal_balance).bind(row.level).bind(&row.parent_code).bind(row.is_detail).bind(row.is_enabled).bind(row.has_quantity).bind(&row.default_unit).bind(row.has_auxiliary).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    commit_chart(
        &mut tx,
        &before,
        &after,
        &saved.company_id,
        &saved.code,
        if updating {
            "修改科目定义"
        } else {
            "新增科目"
        },
        actor,
    )
    .await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(saved)
}
pub(super) async fn change(
    code: String,
    company: String,
    expected: AccountCode,
    enabled: Option<i32>,
    pool: &DbPool,
    actor: &str,
) -> Result<Option<AccountCode>, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active(&mut tx, &company).await?;
    let before = chart(&mut tx, &company).await?;
    let old = before.iter().find(|v| v.code == code).ok_or("科目不存在")?;
    if !same(old, &expected) {
        return Err("科目原定义已变化，请刷新重新核对".into());
    }
    let mut after = before.clone();
    let mut saved = None;
    if let Some(enabled) = enabled {
        if ![0, 1].contains(&enabled) || enabled == old.is_enabled {
            return Err("科目状态无效或没有变化".into());
        }
        if enabled == 0
            && before
                .iter()
                .any(|v| v.parent_code.as_deref() == Some(&code) && v.is_enabled == 1)
        {
            return Err("仍有启用下级，不能停用上级科目".into());
        }
        if enabled == 1
            && old
                .parent_code
                .as_ref()
                .is_some_and(|code| !before.iter().any(|v| &v.code == code && v.is_enabled == 1))
        {
            return Err("上级科目已停用或缺失，不能启用".into());
        }
        let row = after.iter_mut().find(|v| v.code == code).unwrap();
        row.is_enabled = enabled;
        saved = Some(row.clone());
        sqlx::query("UPDATE account_codes SET is_enabled=? WHERE company_id=? AND code=?")
            .bind(enabled)
            .bind(&company)
            .bind(&code)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    } else {
        if before
            .iter()
            .any(|v| v.parent_code.as_deref() == Some(&code))
            || references(&mut tx, old, ReferenceChange::Delete).await?
        {
            return Err("科目有下级、余额、凭证或资料引用，不能删除".into());
        }
        after.retain(|v| v.code != code);
        sqlx::query("DELETE FROM account_codes WHERE company_id=? AND code=?")
            .bind(&company)
            .bind(&code)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(parent) = old.parent_code.as_ref() {
            if !after.iter().any(|v| v.parent_code.as_ref() == Some(parent)) {
                if let Some(row) = after.iter_mut().find(|v| &v.code == parent) {
                    row.is_detail = 1;
                    sqlx::query(
                        "UPDATE account_codes SET is_detail=1 WHERE company_id=? AND code=?",
                    )
                    .bind(&company)
                    .bind(parent)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
                }
            }
        }
    }
    commit_chart(
        &mut tx,
        &before,
        &after,
        &company,
        &code,
        if enabled.is_some() {
            "变更科目启停"
        } else {
            "删除科目"
        },
        actor,
    )
    .await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(saved)
}
