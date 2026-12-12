use crate::db::{AuxiliaryItem, CreateAuxiliaryItemInput, DbPool};
use sqlx::SqliteConnection;
const PREFIX: &str = "@archive-profile:";
pub(super) async fn current(
    connection: &mut SqliteConnection,
    id: &str,
    company: &str,
) -> Result<AuxiliaryItem, String> {
    sqlx::query_as("SELECT * FROM auxiliary_items WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_optional(connection)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("辅助项目不存在或不属于当前账套".into())
}
fn equal(left: &AuxiliaryItem, right: &AuxiliaryItem) -> Result<(), String> {
    if serde_json::to_value(left).map_err(|e| e.to_string())?
        != serde_json::to_value(right).map_err(|e| e.to_string())?
    {
        return Err("原档案已发生变化，请刷新后重新核对".into());
    }
    Ok(())
}
async fn category(
    connection: &mut SqliteConnection,
    id: &str,
    company: &str,
) -> Result<String, String> {
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(company)
    .fetch_one(&mut *connection)
    .await
    .map_err(|e| e.to_string())?;
    if active != 1 {
        return Err("账套不存在或已停用".into());
    }
    sqlx::query_scalar("SELECT code FROM auxiliary_categories WHERE id=? AND company_id=?")
        .bind(id)
        .bind(company)
        .fetch_optional(connection)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("辅助类别不存在或不属于当前账套".into())
}
pub(super) async fn validate(
    connection: &mut SqliteConnection,
    row: &AuxiliaryItem,
) -> Result<(), String> {
    let code = category(connection, &row.category_id, &row.company_id).await?;
    if row.code.trim().is_empty()
        || row.name.trim().is_empty()
        || row.code.chars().count() > 64
        || row.name.chars().count() > 200
    {
        return Err("档案编码和名称不能为空或超长".into());
    }
    let Some(raw) = row
        .remarks
        .as_deref()
        .and_then(|value| value.strip_prefix(PREFIX))
    else {
        return Ok(());
    };
    let metadata: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| "档案结构化资料损坏")?;
    let object = metadata.as_object().ok_or("档案结构化资料无效")?;
    for key in [
        "taxNo",
        "bank",
        "subject",
        "contract",
        "alias",
        "taxRate",
        "contactType",
        "idNo",
        "owner",
        "start",
        "budget",
        "parent",
        "people",
        "remark",
    ] {
        if object
            .get(key)
            .is_some_and(|value| !value.is_null() && !value.is_string())
        {
            return Err("档案登记字段须为原字符串".into());
        }
    }
    let text = |key: &str| {
        object
            .get(key)
            .and_then(|value| value.as_str())
            .unwrap_or("")
    };
    if ["CUST", "CUSTOMER", "SUPP", "SUPPLIER"].contains(&code.to_uppercase().as_str())
        && text("taxNo").trim().is_empty()
    {
        return Err("请填写纳税人识别号".into());
    }
    let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM account_codes a WHERE a.company_id=? AND a.code=? AND a.is_enabled=1 AND a.is_detail=1 AND NOT EXISTS(SELECT 1 FROM account_codes child WHERE child.company_id=a.company_id AND child.parent_code=a.code)").bind(&row.company_id).bind(text("subject")).fetch_one(&mut *connection).await.map_err(|e|e.to_string())?;
    if count != 1 {
        return Err("默认科目须为当前账套启用的真实末级编码".into());
    }
    if !text("budget").trim().is_empty() {
        let amount = text("budget")
            .trim()
            .parse::<f64>()
            .map_err(|_| "预算金额无效")?;
        super::personnel_validation::amount_cents(amount)
            .map_err(|_| "预算金额须非负且精确到分")?;
    }
    if !text("people").trim().is_empty() {
        let people = text("people")
            .trim()
            .parse::<f64>()
            .map_err(|_| "人数无效")?;
        if !people.is_finite() || people < 0.0 || people >= 1e11 || people.fract() != 0.0 {
            return Err("人数须为非负整数且小于一千亿".into());
        }
    }
    if !text("start").trim().is_empty() {
        let value = text("start");
        let date =
            chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|_| "项目开始日期无效")?;
        if date.format("%Y-%m-%d").to_string() != value {
            return Err("项目开始日期无效".into());
        }
    }
    if !text("taxRate").trim().is_empty() {
        let value = text("taxRate")
            .trim()
            .trim_end_matches('%')
            .parse::<f64>()
            .map_err(|_| "常用税率无效")?;
        if !value.is_finite() || !(0.0..=100.0).contains(&value) {
            return Err("常用税率须为0至100百分数".into());
        }
    }
    Ok(())
}
async fn audit(
    connection: &mut SqliteConnection,
    before: Option<&AuxiliaryItem>,
    after: &AuxiliaryItem,
    actor: &str,
    action: &str,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'基础档案',?,?,'normal','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&after.company_id).bind(action).bind(&after.id).bind(serde_json::json!({"before":before,"after":after}).to_string()).bind(actor).execute(connection).await.map_err(|e|e.to_string())?;
    Ok(())
}
pub(super) async fn save(
    pool: &DbPool,
    id: Option<&str>,
    input: CreateAuxiliaryItemInput,
    actor: &str,
) -> Result<AuxiliaryItem, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let before = if let Some(id) = id {
        let row = current(&mut tx, id, &input.company_id).await?;
        equal(
            &row,
            input
                .expected_item
                .as_ref()
                .ok_or("缺少档案原始定义，请重新读取")?,
        )?;
        Some(row)
    } else {
        None
    };
    let row = AuxiliaryItem {
        id: before
            .as_ref()
            .map(|row| row.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        company_id: input.company_id,
        category_id: input.category_id,
        code: if before.as_ref().is_some_and(|row| row.code == input.code) {
            input.code
        } else {
            input.code.trim().into()
        },
        name: if before.as_ref().is_some_and(|row| row.name == input.name) {
            input.name
        } else {
            input.name.trim().into()
        },
        remarks: input.remarks,
        is_enabled: before.as_ref().map(|row| row.is_enabled).unwrap_or(1),
    };
    validate(&mut tx, &row).await?;
    if let Some(before) = before.as_ref() {
        if before
            .remarks
            .as_deref()
            .is_some_and(|value| value.starts_with(PREFIX))
            && !row
                .remarks
                .as_deref()
                .is_some_and(|value| value.starts_with(PREFIX))
        {
            return Err("结构化档案不能替换为普通备注，请保留原登记字段".into());
        }
        if before.category_id != row.category_id {
            if super::auxiliary_settings::item_used(&mut tx, &row.id, &row.company_id).await? {
                return Err("已在凭证、模板或期初中使用的辅助项目不能更换类别".into());
            }
        }
    }
    let duplicate:i64=sqlx::query_scalar("SELECT COUNT(*) FROM auxiliary_items WHERE company_id=? AND category_id=? AND code=? AND id<>?").bind(&row.company_id).bind(&row.category_id).bind(&row.code).bind(&row.id).fetch_one(&mut *tx).await.map_err(|e|e.to_string())?;
    if duplicate > 0 {
        return Err("同类别档案编码已存在".into());
    }
    if before.is_some() {
        sqlx::query("UPDATE auxiliary_items SET category_id=?,code=?,name=?,remarks=? WHERE id=? AND company_id=?").bind(&row.category_id).bind(&row.code).bind(&row.name).bind(&row.remarks).bind(&row.id).bind(&row.company_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    } else {
        sqlx::query("INSERT INTO auxiliary_items(id,company_id,category_id,code,name,is_enabled,remarks) VALUES(?,?,?,?,?,1,?)").bind(&row.id).bind(&row.company_id).bind(&row.category_id).bind(&row.code).bind(&row.name).bind(&row.remarks).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    equal(&row, &current(&mut tx, &row.id, &row.company_id).await?)?;
    audit(
        &mut tx,
        before.as_ref(),
        &row,
        actor,
        if before.is_some() {
            "修改档案"
        } else {
            "新增档案"
        },
    )
    .await?;
    equal(&row, &current(&mut tx, &row.id, &row.company_id).await?)?;
    validate(&mut tx, &row).await?;
    if before
        .as_ref()
        .is_some_and(|old| old.category_id != row.category_id)
        && super::auxiliary_settings::item_used(&mut tx, &row.id, &row.company_id).await?
    {
        return Err("审计后辅助项目新增引用，类别变更已回滚".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}
pub(super) async fn toggle(
    pool: &DbPool,
    id: &str,
    company: &str,
    expected: Option<&AuxiliaryItem>,
    actor: &str,
) -> Result<AuxiliaryItem, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let before = current(&mut tx, id, company).await?;
    equal(&before, expected.ok_or("缺少档案原始定义，请重新读取")?)?;
    category(&mut tx, &before.category_id, company).await?;
    let row = AuxiliaryItem {
        is_enabled: if before.is_enabled == 1 { 0 } else { 1 },
        ..before.clone()
    };
    if row.is_enabled == 1 {
        validate(&mut tx, &row).await?;
    }
    sqlx::query("UPDATE auxiliary_items SET is_enabled=? WHERE id=? AND company_id=?")
        .bind(row.is_enabled)
        .bind(id)
        .bind(company)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    equal(&row, &current(&mut tx, id, company).await?)?;
    audit(
        &mut tx,
        Some(&before),
        &row,
        actor,
        if row.is_enabled == 1 {
            "启用档案"
        } else {
            "停用档案"
        },
    )
    .await?;
    equal(&row, &current(&mut tx, id, company).await?)?;
    if row.is_enabled == 1 {
        validate(&mut tx, &row).await?;
    } else {
        category(&mut tx, &row.category_id, company).await?;
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("archive-records-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for statement in ["INSERT INTO companies(id,code,name) VALUES('a','ARCHIVE-A','档案隔离甲'),('b','ARCHIVE-B','档案隔离乙')","INSERT INTO auxiliary_categories(id,company_id,code,name,is_system,sort_order) VALUES('cat','a','CUST','客户',1,1),('foreign','b','CUST','客户',1,1)","INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,is_detail) VALUES('a','1122','应收账款','asset','debit',1)"]{sqlx::query(statement).execute(db.pool()).await.unwrap();}
        (db, path)
    }
    fn input(code: &str) -> CreateAuxiliaryItemInput {
        serde_json::from_value(serde_json::json!({"company_id":"a","category_id":"cat","code":code,"name":"原始客户","remarks":"@archive-profile:{\"subject\":\"1122\",\"taxNo\":\"original\",\"extra\":{\"keep\":false},\"budget\":\"0\"}"})).unwrap()
    }
    async fn finish(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "removes archive record fixture");
    }
    #[tokio::test]
    async fn archive_commands_use_actual_session_actor_and_preserve_all_metadata() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        use tauri::Manager;
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "archive-reviewer".into(),
                real_name: "档案复核员".into(),
                password: password.clone(),
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let session = login(
            LoginRequest {
                username: "archive-reviewer".into(),
                password,
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let token = session.token.unwrap();
        assert!(crate::commands::auxiliary::create_auxiliary_item(
            input("bad-session"),
            "not-a-session".into(),
            app.state::<Database>()
        )
        .await
        .is_err());
        let first = crate::commands::auxiliary::create_auxiliary_item(
            input("C1"),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let mut changed = input("C1");
        changed.name = "只改名称".into();
        changed.expected_item = Some(first.clone());
        let next = crate::commands::auxiliary::update_auxiliary_item(
            first.id.clone(),
            changed,
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert_eq!(next.remarks, first.remarks);
        let disabled = crate::commands::auxiliary::toggle_auxiliary_item(
            next.id.clone(),
            "a".into(),
            Some(next.clone()),
            token,
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert_eq!(disabled.is_enabled, 0);
        let logs: Vec<(String, String)> = sqlx::query_as(
            "SELECT operator,detail FROM operation_audit_logs WHERE module_name='基础档案'",
        )
        .fetch_all(db.pool())
        .await
        .unwrap();
        assert_eq!(logs.len(), 3);
        assert!(logs
            .iter()
            .all(|row| row.0 == "档案复核员 (archive-reviewer)"));
        assert!(logs
            .iter()
            .all(|row| serde_json::from_str::<serde_json::Value>(&row.1)
                .unwrap()
                .get("after")
                .is_some()));
        drop(app);
        finish(db, path).await;
    }
    #[tokio::test]
    async fn archive_stale_definition_never_overwrites_or_reverses_a_second_time() {
        let (db, path) = fixture().await;
        let first = save(db.pool(), None, input("C1"), "原登记员")
            .await
            .unwrap();
        let mut changed = input("C1");
        changed.expected_item = Some(first.clone());
        changed.name = "已保存新名称".into();
        let saved = save(db.pool(), Some(&first.id), changed.clone(), "复核员")
            .await
            .unwrap();
        assert!(save(db.pool(), Some(&first.id), changed, "旧复核员")
            .await
            .is_err());
        assert!(toggle(db.pool(), &first.id, "a", Some(&first), "旧复核员")
            .await
            .is_err());
        let off = toggle(db.pool(), &saved.id, "a", Some(&saved), "复核员")
            .await
            .unwrap();
        assert_eq!(off.is_enabled, 0);
        assert!(toggle(db.pool(), &saved.id, "a", Some(&saved), "旧复核员")
            .await
            .is_err());
        assert!(toggle(db.pool(), &saved.id, "b", Some(&saved), "复核员")
            .await
            .is_err());
        let on = toggle(db.pool(), &off.id, "a", Some(&off), "复核员")
            .await
            .unwrap();
        assert_eq!(on.is_enabled, 1);
        let actual: AuxiliaryItem = sqlx::query_as("SELECT * FROM auxiliary_items WHERE id=?")
            .bind(&saved.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        equal(&actual, &on).unwrap();
        finish(db, path).await;
    }
    #[tokio::test]
    async fn archive_concurrent_duplicate_code_creates_only_one_record_and_audit() {
        let (db, path) = fixture().await;
        let (left, right) = tokio::join!(
            save(db.pool(), None, input("C1"), "甲"),
            save(db.pool(), None, input("C1"), "乙")
        );
        assert_eq!(usize::from(left.is_ok()) + usize::from(right.is_ok()), 1);
        let (count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM auxiliary_items")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 1);
        let (notes,): (i64,) = sqlx::query_as(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='基础档案'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(notes, 1);
        finish(db, path).await;
    }
    #[tokio::test]
    async fn archive_audit_failure_and_post_audit_record_mutation_roll_back_everything() {
        let (db, path) = fixture().await;
        sqlx::query("CREATE TRIGGER break_archive_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.module_name='基础档案' BEGIN SELECT RAISE(FAIL,'audit unavailable'); END").execute(db.pool()).await.unwrap();
        assert!(save(db.pool(), None, input("C1"), "复核员").await.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM auxiliary_items")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        sqlx::query("DROP TRIGGER break_archive_audit")
            .execute(db.pool())
            .await
            .unwrap();
        let first = save(db.pool(), None, input("C1"), "登记员").await.unwrap();
        sqlx::query("CREATE TRIGGER alter_archive_after_note AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='基础档案' BEGIN UPDATE auxiliary_items SET name='审计后被改变' WHERE id=NEW.object_ref; END").execute(db.pool()).await.unwrap();
        let mut changed = input("C1");
        changed.name = "新名称".into();
        changed.expected_item = Some(first.clone());
        assert!(save(db.pool(), Some(&first.id), changed, "复核员")
            .await
            .is_err());
        assert!(toggle(db.pool(), &first.id, "a", Some(&first), "复核员")
            .await
            .is_err());
        let actual: AuxiliaryItem = sqlx::query_as("SELECT * FROM auxiliary_items WHERE id=?")
            .bind(&first.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        equal(&actual, &first).unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='基础档案'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            1
        );
        finish(db, path).await;
    }
    #[tokio::test]
    async fn archive_post_audit_disabled_subject_rolls_back_record_note_and_reference() {
        let (db, path) = fixture().await;
        sqlx::query("CREATE TRIGGER disable_archive_subject AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='基础档案' BEGIN UPDATE account_codes SET is_enabled=0 WHERE company_id=NEW.company_id AND code='1122'; END").execute(db.pool()).await.unwrap();
        assert!(
            save(db.pool(), None, input("C1"), "复核员").await.is_err(),
            "references changed by audit must be checked before commit"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM auxiliary_items")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT is_enabled FROM account_codes WHERE company_id='a' AND code='1122'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            1
        );
        finish(db, path).await;
    }
    #[tokio::test]
    async fn damaged_legacy_metadata_can_be_disabled_but_not_reenabled_or_overwritten() {
        let (db, path) = fixture().await;
        let first = save(db.pool(), None, input("C1"), "登记员").await.unwrap();
        sqlx::query("UPDATE auxiliary_items SET remarks='@archive-profile:{broken' WHERE id=?")
            .bind(&first.id)
            .execute(db.pool())
            .await
            .unwrap();
        let broken: AuxiliaryItem = sqlx::query_as("SELECT * FROM auxiliary_items WHERE id=?")
            .bind(&first.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        let off = toggle(db.pool(), &broken.id, "a", Some(&broken), "复核员")
            .await
            .unwrap();
        assert_eq!(off.is_enabled, 0);
        assert_eq!(off.remarks, broken.remarks);
        assert!(toggle(db.pool(), &off.id, "a", Some(&off), "复核员")
            .await
            .is_err());
        finish(db, path).await;
    }
}
