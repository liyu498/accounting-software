use crate::db::{
    AccountAuxiliaryLink, AccountCode, AuxiliaryCategory, AuxiliaryItem,
    CreateAuxiliaryCategoryInput, DbPool, LinkAccountAuxiliaryInput,
};
use sqlx::SqliteConnection;
fn equal<T: serde::Serialize>(old: &T, current: &T) -> Result<(), String> {
    if serde_json::to_value(old).map_err(|e| e.to_string())?
        != serde_json::to_value(current).map_err(|e| e.to_string())?
    {
        return Err("辅助原定义已变化，请刷新核对".into());
    }
    Ok(())
}
async fn active(c: &mut SqliteConnection, company: &str) -> Result<(), String> {
    let valid: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM companies WHERE id=? AND is_active=1 AND is_deleted=0)",
    )
    .bind(company)
    .fetch_one(c)
    .await
    .map_err(|e| e.to_string())?;
    if !valid {
        return Err("账套不存在或已停用".into());
    }
    Ok(())
}
async fn category(
    c: &mut SqliteConnection,
    id: &str,
    company: &str,
) -> Result<AuxiliaryCategory, String> {
    sqlx::query_as("SELECT * FROM auxiliary_categories WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("辅助类别不存在或不属于当前账套".into())
}
async fn audit(
    c: &mut SqliteConnection,
    company: &str,
    id: &str,
    actor: &str,
    before: serde_json::Value,
    after: serde_json::Value,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'辅助设置','变更辅助定义',?,'normal','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(company).bind(id).bind(serde_json::json!({"before":before,"after":after}).to_string()).bind(actor).execute(c).await.map_err(|e|e.to_string())?;
    Ok(())
}
async fn category_used(c: &mut SqliteConnection, row: &AuxiliaryCategory) -> Result<bool, String> {
    let n:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM auxiliary_items WHERE category_id=?1)+(SELECT COUNT(*) FROM account_auxiliary_links WHERE auxiliary_category_id=?1)+(SELECT COUNT(*) FROM voucher_entry_auxiliaries WHERE auxiliary_category_id=?1)+(SELECT COUNT(*) FROM auxiliary_opening_sets WHERE category_id=?1)").bind(&row.id).fetch_one(c).await.map_err(|e|e.to_string())?;
    Ok(n > 0)
}
pub(super) async fn save_category(
    pool: &DbPool,
    id: Option<&str>,
    input: CreateAuxiliaryCategoryInput,
    actor: &str,
) -> Result<AuxiliaryCategory, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active(&mut tx, &input.company_id).await?;
    let old = if let Some(id) = id {
        let row = category(&mut tx, id, &input.company_id).await?;
        equal(
            &row,
            input.expected_category.as_ref().ok_or("缺少类别原定义")?,
        )?;
        if row.is_system == 1 {
            return Err("系统预置辅助核算类别不能修改".into());
        }
        Some(row)
    } else {
        if input.expected_category.is_some() {
            return Err("新增类别不能附带原定义".into());
        }
        None
    };
    let row = AuxiliaryCategory {
        id: old
            .as_ref()
            .map(|r| r.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        company_id: input.company_id,
        code: if old.as_ref().is_some_and(|r| r.code == input.code) {
            input.code
        } else {
            input.code.trim().into()
        },
        name: if old.as_ref().is_some_and(|r| r.name == input.name) {
            input.name
        } else {
            input.name.trim().into()
        },
        is_system: 0,
        sort_order: input.sort_order.unwrap_or(0),
    };
    if row.code.trim().is_empty()
        || row.code.chars().count() > 64
        || row.name.trim().is_empty()
        || row.name.chars().count() > 200
        || row.sort_order < 0
    {
        return Err("类别编码、名称或显示顺序无效".into());
    }
    if let Some(old) = &old {
        if old.code != row.code && category_used(&mut tx, old).await? {
            return Err("已有项目或科目引用，不能直接改变类别编码口径".into());
        }
    }
    let duplicate:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM auxiliary_categories WHERE company_id=? AND UPPER(code)=UPPER(?) AND id<>?)").bind(&row.company_id).bind(&row.code).bind(&row.id).fetch_one(&mut *tx).await.map_err(|e|e.to_string())?;
    if duplicate {
        return Err("辅助类别编码已存在".into());
    }
    if old.is_some() {
        sqlx::query("UPDATE auxiliary_categories SET code=?,name=?,sort_order=? WHERE id=? AND company_id=?").bind(&row.code).bind(&row.name).bind(row.sort_order).bind(&row.id).bind(&row.company_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    } else {
        sqlx::query("INSERT INTO auxiliary_categories(id,company_id,code,name,is_system,sort_order) VALUES(?,?,?,?,0,?)").bind(&row.id).bind(&row.company_id).bind(&row.code).bind(&row.name).bind(row.sort_order).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    equal(&row, &category(&mut tx, &row.id, &row.company_id).await?)?;
    audit(
        &mut tx,
        &row.company_id,
        &row.id,
        actor,
        serde_json::json!(old),
        serde_json::json!(row),
    )
    .await?;
    active(&mut tx, &row.company_id).await?;
    equal(&row, &category(&mut tx, &row.id, &row.company_id).await?)?;
    if let Some(old) = &old {
        if old.code != row.code && category_used(&mut tx, old).await? {
            return Err("审计后类别新增引用，变更已回滚".into());
        }
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}
pub(super) async fn delete_category(
    pool: &DbPool,
    id: &str,
    company: &str,
    expected: &AuxiliaryCategory,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active(&mut tx, company).await?;
    let old = category(&mut tx, id, company).await?;
    equal(&old, expected)?;
    if old.is_system == 1 || category_used(&mut tx, &old).await? {
        return Err("系统预置类别或已有项目/科目/期初引用，不能删除".into());
    }
    audit(
        &mut tx,
        company,
        id,
        actor,
        serde_json::json!(old),
        serde_json::Value::Null,
    )
    .await?;
    active(&mut tx, company).await?;
    equal(&old, &category(&mut tx, id, company).await?)?;
    if category_used(&mut tx, &old).await? {
        return Err("审计后类别新增引用，删除已回滚".into());
    }
    sqlx::query("DELETE FROM auxiliary_categories WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM auxiliary_categories WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if n != 0 {
        return Err("删除类别回读不一致".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
pub(super) async fn item_used(
    c: &mut SqliteConnection,
    id: &str,
    company: &str,
) -> Result<bool, String> {
    let n:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM voucher_entry_auxiliaries WHERE auxiliary_item_id=?1)+(SELECT COUNT(*) FROM auxiliary_opening_allocations WHERE item_id=?1)+(SELECT COUNT(*) FROM currency_opening_dimension_items WHERE auxiliary_item_id=?1)").bind(id).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
    if n > 0 {
        return Ok(true);
    }
    let templates: Vec<String> =
        sqlx::query_scalar("SELECT entries_json FROM voucher_templates WHERE company_id=?")
            .bind(company)
            .fetch_all(c)
            .await
            .map_err(|e| e.to_string())?;
    fn contains(v: &serde_json::Value, id: &str) -> bool {
        match v {
            serde_json::Value::Array(rows) => rows.iter().any(|v| contains(v, id)),
            serde_json::Value::Object(fields) => fields.iter().any(|(key, v)| {
                (["auxiliary_item_id", "auxiliary_id"].contains(&key.as_str())
                    && v.as_str() == Some(id))
                    || contains(v, id)
            }),
            _ => false,
        }
    }
    for raw in templates {
        let value: serde_json::Value =
            serde_json::from_str(&raw).map_err(|_| "凭证模板损坏，无法证明辅助项目未引用")?;
        if !value.is_array() {
            return Err("凭证模板结构无效，无法证明辅助项目未引用".into());
        }
        if contains(&value, id) {
            return Ok(true);
        }
    }
    Ok(false)
}
pub(super) async fn delete_item(
    pool: &DbPool,
    id: &str,
    company: &str,
    expected: &AuxiliaryItem,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active(&mut tx, company).await?;
    let old = super::auxiliary_records::current(&mut tx, id, company).await?;
    equal(&old, expected)?;
    if item_used(&mut tx, id, company).await? {
        return Err("辅助项目已在凭证、模板或期初中使用，不能删除".into());
    }
    audit(
        &mut tx,
        company,
        id,
        actor,
        serde_json::json!(old),
        serde_json::Value::Null,
    )
    .await?;
    active(&mut tx, company).await?;
    equal(
        &old,
        &super::auxiliary_records::current(&mut tx, id, company).await?,
    )?;
    if item_used(&mut tx, id, company).await? {
        return Err("审计后辅助项目新增引用，删除已回滚".into());
    }
    sqlx::query("DELETE FROM auxiliary_items WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM auxiliary_items WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if n != 0 {
        return Err("删除项目回读不一致".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
async fn account(
    c: &mut SqliteConnection,
    company: &str,
    code: &str,
) -> Result<AccountCode, String> {
    sqlx::query_as("SELECT * FROM account_codes WHERE company_id=? AND code=?")
        .bind(company)
        .bind(code)
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("关联科目不属于当前账套".into())
}
async fn link_scope_unused(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    company: &str,
    code: &str,
) -> Result<(), String> {
    if super::accounts::account_usage_count(company, code, tx).await? > 0 {
        return Err("科目已有余额、凭证或资金账户引用，辅助口径须通过迁移处理".into());
    }
    let n:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM initial_balances b JOIN accounting_periods p ON p.id=b.period_id WHERE p.company_id=?1 AND b.account_code=?2)+(SELECT COUNT(*) FROM auxiliary_opening_sets WHERE company_id=?1 AND account_code=?2)").bind(company).bind(code).fetch_one(&mut **tx).await.map_err(|e|e.to_string())?;
    if n > 0 {
        return Err("科目已有期初登记，不能直接改变辅助口径".into());
    }
    Ok(())
}
pub(super) async fn save_link(
    pool: &DbPool,
    input: LinkAccountAuxiliaryInput,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active(&mut tx, &input.company_id).await?;
    category(&mut tx, &input.auxiliary_category_id, &input.company_id).await?;
    let before_account = account(&mut tx, &input.company_id, &input.account_code).await?;
    equal(
        &before_account,
        input
            .expected_account
            .as_ref()
            .ok_or("缺少关联科目原定义")?,
    )?;
    let child: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM account_codes WHERE company_id=? AND parent_code=?)",
    )
    .bind(&input.company_id)
    .bind(&input.account_code)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if before_account.is_enabled != 1
        || before_account.is_detail != 1
        || child
        || ![0, 1].contains(&input.is_required.unwrap_or(0))
    {
        return Err("请选择启用的真实末级科目和有效必填状态".into());
    }
    let old:Option<AccountAuxiliaryLink>=sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE company_id=? AND account_code=? AND auxiliary_category_id=?").bind(&input.company_id).bind(&input.account_code).bind(&input.auxiliary_category_id).fetch_optional(&mut *tx).await.map_err(|e|e.to_string())?;
    match (&old, &input.expected_link) {
        (Some(old), Some(expected)) => equal(old, expected)?,
        (None, None) => {}
        _ => return Err("科目关联原定义已变化".into()),
    }
    link_scope_unused(&mut tx, &input.company_id, &input.account_code).await?;
    let row = AccountAuxiliaryLink {
        id: old
            .as_ref()
            .map(|r| r.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        company_id: input.company_id.clone(),
        account_code: input.account_code.clone(),
        auxiliary_category_id: input.auxiliary_category_id,
        is_required: input.is_required.unwrap_or(0),
    };
    sqlx::query("INSERT INTO account_auxiliary_links(id,company_id,account_code,auxiliary_category_id,is_required) VALUES(?,?,?,?,?) ON CONFLICT(company_id,account_code,auxiliary_category_id) DO UPDATE SET is_required=excluded.is_required").bind(&row.id).bind(&row.company_id).bind(&row.account_code).bind(&row.auxiliary_category_id).bind(row.is_required).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    sqlx::query("UPDATE account_codes SET has_auxiliary=1 WHERE company_id=? AND code=?")
        .bind(&row.company_id)
        .bind(&row.account_code)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    audit(
        &mut tx,
        &row.company_id,
        &row.id,
        actor,
        serde_json::json!({"link":old,"account":before_account}),
        serde_json::json!(row),
    )
    .await?;
    active(&mut tx, &row.company_id).await?;
    link_scope_unused(&mut tx, &row.company_id, &row.account_code).await?;
    let actual: AccountAuxiliaryLink =
        sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE id=?")
            .bind(&row.id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    equal(&row, &actual)?;
    let mut desired = before_account;
    desired.has_auxiliary = 1;
    equal(
        &desired,
        &account(&mut tx, &row.company_id, &row.account_code).await?,
    )?;
    category(&mut tx, &row.auxiliary_category_id, &row.company_id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
pub(super) async fn unlink(
    pool: &DbPool,
    id: &str,
    company: &str,
    expected: &AccountAuxiliaryLink,
    actor: &str,
) -> Result<(), String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active(&mut tx, company).await?;
    let old: AccountAuxiliaryLink =
        sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE id=? AND company_id=?")
            .bind(id)
            .bind(company)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("科目关联不存在或不属于当前账套")?;
    equal(&old, expected)?;
    link_scope_unused(&mut tx, company, &old.account_code).await?;
    let before_account = account(&mut tx, company, &old.account_code).await?;
    audit(
        &mut tx,
        company,
        id,
        actor,
        serde_json::json!({"link":old,"account":before_account}),
        serde_json::Value::Null,
    )
    .await?;
    active(&mut tx, company).await?;
    link_scope_unused(&mut tx, company, &old.account_code).await?;
    let actual: AccountAuxiliaryLink =
        sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE id=? AND company_id=?")
            .bind(id)
            .bind(company)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    equal(&old, &actual)?;
    equal(
        &before_account,
        &account(&mut tx, company, &old.account_code).await?,
    )?;
    sqlx::query("DELETE FROM account_auxiliary_links WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let required:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM account_auxiliary_links WHERE company_id=? AND account_code=?)").bind(company).bind(&old.account_code).fetch_one(&mut *tx).await.map_err(|e|e.to_string())?;
    sqlx::query("UPDATE account_codes SET has_auxiliary=? WHERE company_id=? AND code=?")
        .bind(i32::from(required))
        .bind(company)
        .bind(&old.account_code)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let mut desired = before_account;
    desired.has_auxiliary = i32::from(required);
    equal(
        &desired,
        &account(&mut tx, company, &old.account_code).await?,
    )?;
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM account_auxiliary_links WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if n != 0 {
        return Err("解除关联回读不一致".into());
    }
    active(&mut tx, company).await?;
    link_scope_unused(&mut tx, company, &old.account_code).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    async fn fixture() -> (Database, std::path::PathBuf) {
        let path =
            std::env::temp_dir().join(format!("auxiliary-settings-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for sql in ["INSERT INTO companies(id,code,name) VALUES('a','AUX-A','辅助甲'),('b','AUX-B','辅助乙')","INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','a',2026,11,'2026-11-01','2026-11-30')","INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,is_detail) VALUES('a','A','明细科目','asset','debit',1)","INSERT INTO auxiliary_categories(id,company_id,code,name,is_system) VALUES('cat','a','TAG','自定义',0),('system','a','CUST','客户',1),('foreign','b','TAG','其他账套',0)","INSERT INTO auxiliary_items(id,company_id,category_id,code,name) VALUES('item','a','cat','P1','原项目')"]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
        (db, path)
    }
    async fn finish(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "auxiliary settings fixture")
    }
    fn input(code: &str) -> CreateAuxiliaryCategoryInput {
        serde_json::from_value(
            serde_json::json!({"company_id":"a","code":code,"name":"新类别","sort_order":0}),
        )
        .unwrap()
    }
    async fn current_account(db: &Database) -> AccountCode {
        sqlx::query_as("SELECT * FROM account_codes WHERE company_id='a' AND code='A'")
            .fetch_one(db.pool())
            .await
            .unwrap()
    }
    fn link_input(account: AccountCode) -> LinkAccountAuxiliaryInput {
        serde_json::from_value(serde_json::json!({"company_id":"a","account_code":"A","auxiliary_category_id":"cat","is_required":1,"expected_account":account})).unwrap()
    }
    #[tokio::test]
    async fn categories_keep_originals_system_rules_and_reject_duplicate_codes() {
        let (db, path) = fixture().await;
        let mut connection = db.pool().acquire().await.unwrap();
        let old = category(&mut connection, "cat", "a").await.unwrap();
        drop(connection);
        assert!(save_category(db.pool(), None, input("tag"), "复核员")
            .await
            .is_err());
        let mut edit = input("CHANGED");
        edit.expected_category = Some(old.clone());
        assert!(
            save_category(db.pool(), Some("cat"), edit.clone(), "复核员")
                .await
                .is_err()
        );
        edit.code = old.code.clone();
        let saved = save_category(db.pool(), Some("cat"), edit.clone(), "复核员")
            .await
            .unwrap();
        assert_eq!(saved.name, "新类别");
        assert!(save_category(db.pool(), Some("cat"), edit, "复核员")
            .await
            .is_err());
        let mut system = input("CUST");
        let original: AuxiliaryCategory =
            sqlx::query_as("SELECT * FROM auxiliary_categories WHERE id='system'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        system.expected_category = Some(original);
        assert!(save_category(db.pool(), Some("system"), system, "复核员")
            .await
            .is_err());
        assert!(delete_category(db.pool(), "cat", "a", &saved, "复核员")
            .await
            .is_err());
        finish(db, path).await;
    }
    #[tokio::test]
    async fn category_commands_use_actual_authenticated_actor() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        use tauri::Manager;
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "aux-reviewer".into(),
                real_name: "辅助复核员".into(),
                password: password.clone(),
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let token = login(
            LoginRequest {
                username: "aux-reviewer".into(),
                password,
            },
            app.state::<Database>(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        assert!(super::super::auxiliary::create_auxiliary_category(
            input("NEW"),
            "invalid-session".into(),
            app.state::<Database>()
        )
        .await
        .is_err());
        let first = super::super::auxiliary::create_auxiliary_category(
            input("NEW"),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let mut update = input("NEW");
        update.name = "已核对名称".into();
        update.expected_category = Some(first.clone());
        let saved = super::super::auxiliary::update_auxiliary_category(
            first.id.clone(),
            update,
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        super::super::auxiliary::delete_auxiliary_category(
            saved.id.clone(),
            "a".into(),
            saved,
            token,
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let actors: Vec<String> = sqlx::query_scalar(
            "SELECT operator FROM operation_audit_logs WHERE module_name='辅助设置'",
        )
        .fetch_all(db.pool())
        .await
        .unwrap();
        assert_eq!(actors.len(), 3);
        assert!(actors
            .iter()
            .all(|actor| actor == "辅助复核员 (aux-reviewer)"));
        drop(app);
        finish(db, path).await;
    }
    #[tokio::test]
    async fn category_readback_mutation_rolls_back_definition_and_log() {
        let (db, path) = fixture().await;
        sqlx::query("CREATE TRIGGER corrupt_aux_category AFTER INSERT ON auxiliary_categories BEGIN UPDATE auxiliary_categories SET name='changed' WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        assert!(save_category(db.pool(), None, input("NEW"), "复核员")
            .await
            .is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM auxiliary_categories WHERE code='NEW'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM operation_audit_logs")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        finish(db, path).await;
    }
    #[tokio::test]
    async fn account_links_are_owned_and_update_account_flag_atomically() {
        let (db, path) = fixture().await;
        let mut foreign = link_input(current_account(&db).await);
        foreign.auxiliary_category_id = "foreign".into();
        assert!(save_link(db.pool(), foreign, "复核员").await.is_err());
        save_link(db.pool(), link_input(current_account(&db).await), "复核员")
            .await
            .unwrap();
        assert_eq!(current_account(&db).await.has_auxiliary, 1);
        let first: AccountAuxiliaryLink =
            sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE company_id='a'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(first.company_id, "a");
        assert_eq!(first.is_required, 1);
        assert!(
            save_link(db.pool(), link_input(current_account(&db).await), "复核员")
                .await
                .is_err()
        );
        let mut change = link_input(current_account(&db).await);
        change.expected_link = Some(first.clone());
        change.is_required = Some(0);
        save_link(db.pool(), change, "复核员").await.unwrap();
        assert!(unlink(db.pool(), &first.id, "a", &first, "复核员")
            .await
            .is_err());
        let actual: AccountAuxiliaryLink =
            sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE id=?")
                .bind(&first.id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        unlink(db.pool(), &actual.id, "a", &actual, "复核员")
            .await
            .unwrap();
        assert_eq!(current_account(&db).await.has_auxiliary, 0);
        finish(db, path).await;
    }
    #[tokio::test]
    async fn late_history_during_link_audit_rolls_back_link_flag_balance_and_log() {
        let (db, path) = fixture().await;
        sqlx::query("CREATE TRIGGER late_aux_history AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='辅助设置' BEGIN INSERT INTO account_balances(id,period_id,account_code,closing_debit) VALUES('late','p','A',10); END").execute(db.pool()).await.unwrap();
        assert!(
            save_link(db.pool(), link_input(current_account(&db).await), "复核员")
                .await
                .is_err()
        );
        assert_eq!(current_account(&db).await.has_auxiliary, 0);
        for table in [
            "account_auxiliary_links",
            "account_balances",
            "operation_audit_logs",
        ] {
            let n: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
                .fetch_one(db.pool())
                .await
                .unwrap();
            assert_eq!(n, 0, "{table}")
        }
        finish(db, path).await;
    }
    #[tokio::test]
    async fn history_added_during_unlink_must_not_commit_changed_auxiliary_policy() {
        let (db, path) = fixture().await;
        save_link(db.pool(), link_input(current_account(&db).await), "复核员")
            .await
            .unwrap();
        let original: AccountAuxiliaryLink =
            sqlx::query_as("SELECT * FROM account_auxiliary_links WHERE company_id='a'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        sqlx::query("CREATE TRIGGER reference_during_aux_unlink AFTER DELETE ON account_auxiliary_links BEGIN INSERT INTO account_balances(id,period_id,account_code,closing_debit) VALUES('late','p','A',10); END").execute(db.pool()).await.unwrap();
        let result = unlink(db.pool(), &original.id, "a", &original, "复核员").await;
        assert!(
            result.is_err(),
            "unlink committed a changed policy while historical balances were added"
        );
        assert_eq!(current_account(&db).await.has_auxiliary, 1);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM account_balances")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        finish(db, path).await;
    }
    #[tokio::test]
    async fn unchanged_item_identifiers_are_not_normalized_when_only_remarks_change() {
        let (db, path) = fixture().await;
        sqlx::query("UPDATE auxiliary_items SET name=' 原项目 ',code=' P1 ' WHERE id='item'")
            .execute(db.pool())
            .await
            .unwrap();
        let old: AuxiliaryItem = sqlx::query_as("SELECT * FROM auxiliary_items WHERE id='item'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        let input=serde_json::from_value(serde_json::json!({"company_id":"a","category_id":"cat","code":old.code,"name":old.name,"remarks":"仅改备注","expected_item":old})).unwrap();
        let saved = super::super::auxiliary_records::save(db.pool(), Some("item"), input, "复核员")
            .await
            .unwrap();
        assert_eq!(saved.name, old.name);
        assert_eq!(saved.code, old.code);
        finish(db, path).await;
    }
    #[tokio::test]
    async fn template_referenced_auxiliary_item_cannot_change_category() {
        let (db, path) = fixture().await;
        sqlx::query("INSERT INTO voucher_template_types(id,company_id,name,sort_order) VALUES('type','a','原模板分类',0)").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO voucher_templates(id,type_id,company_id,name,entries_json) VALUES('template','type','a','原模板',?)").bind(serde_json::json!([{"account_code":"A","auxiliary_items":[{"auxiliary_category_id":"cat","auxiliary_item_id":"item"}]}]).to_string()).execute(db.pool()).await.unwrap();
        let original: AuxiliaryItem =
            sqlx::query_as("SELECT * FROM auxiliary_items WHERE id='item'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        let input=serde_json::from_value(serde_json::json!({"company_id":"a","category_id":"system","code":original.code,"name":original.name,"remarks":original.remarks,"expected_item":original})).unwrap();
        assert!(
            super::super::auxiliary_records::save(db.pool(), Some("item"), input, "复核员")
                .await
                .is_err(),
            "template category and item identity were allowed to diverge"
        );
        let actual: String =
            sqlx::query_scalar("SELECT category_id FROM auxiliary_items WHERE id='item'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(actual, "cat");
        finish(db, path).await;
    }
    #[tokio::test]
    async fn auxiliary_item_opening_references_prevent_deletion() {
        let (db, path) = fixture().await;
        sqlx::query("INSERT INTO auxiliary_opening_sets(id,company_id,period_id,account_code,category_id,updated_by) VALUES('set','a','p','A','cat','复核员')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO auxiliary_opening_allocations(id,set_id,company_id,item_id,opening_debit) VALUES('allocation','set','a','item',0)").execute(db.pool()).await.unwrap();
        let original = super::super::auxiliary_records::current(
            &mut *db.pool().acquire().await.unwrap(),
            "item",
            "a",
        )
        .await
        .unwrap();
        assert!(delete_item(db.pool(), "item", "a", &original, "复核员")
            .await
            .is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM auxiliary_items WHERE id='item'")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            1
        );
        finish(db, path).await;
    }
}
