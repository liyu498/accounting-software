use crate::db::{Company, CreateCompanyInput, DbPool};
use chrono::Datelike;
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateCompanyProfileInput {
    #[serde(flatten)]
    pub profile: CreateCompanyInput,
    pub contact: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub address: Option<String>,
    pub expected_company: Option<Company>,
}
#[derive(Debug, Clone, Serialize)]
pub struct CompanyProfileContext {
    pub company: Company,
    pub policy_locked: bool,
}
async fn current(connection: &mut SqliteConnection, id: &str) -> Result<Company, String> {
    sqlx::query_as("SELECT * FROM companies WHERE id=?")
        .bind(id)
        .fetch_optional(connection)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("账套不存在".into())
}
async fn initialized(connection: &mut SqliteConnection, id: &str) -> Result<bool, String> {
    let count:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM account_codes WHERE company_id=?1)+(SELECT COUNT(*) FROM accounting_periods WHERE company_id=?1)+(SELECT COUNT(*) FROM vouchers WHERE company_id=?1)").bind(id).fetch_one(connection).await.map_err(|e|e.to_string())?;
    Ok(count > 0)
}
pub(super) async fn context(pool: &DbPool, id: &str) -> Result<CompanyProfileContext, String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let company = current(&mut tx, id).await?;
    if company.is_deleted != 0 {
        return Err("账套已删除，不能读取当前主体资料".into());
    }
    let policy_locked = initialized(&mut tx, id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(CompanyProfileContext {
        company,
        policy_locked,
    })
}
fn equal(left: &Company, right: &Company) -> Result<(), String> {
    if serde_json::to_value(left).map_err(|e| e.to_string())?
        != serde_json::to_value(right).map_err(|e| e.to_string())?
    {
        return Err("企业资料原定义已发生变化，请刷新后重新核对".into());
    }
    Ok(())
}
fn valid_date(value: &str) -> Result<(), String> {
    let date = chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|_| "服务日期无效")?;
    if date.format("%Y-%m-%d").to_string() != value {
        return Err("服务日期无效".into());
    }
    Ok(())
}
fn validate(before: &Company, after: &Company, locked: bool) -> Result<(), String> {
    if after.code.trim().is_empty()
        || after.name.trim().is_empty()
        || after.code.chars().count() > 64
        || after.name.chars().count() > 200
    {
        return Err("企业编码和名称不能为空或超长".into());
    }
    for value in [
        &after.tax_id,
        &after.tax_type,
        &after.industry,
        &after.accounting_system,
        &after.province,
        &after.city,
        &after.district,
        &after.enterprise_type,
        &after.service_start,
        &after.service_end,
        &after.contact,
        &after.phone,
        &after.email,
    ] {
        if value
            .as_ref()
            .is_some_and(|value| value.chars().count() > 400)
        {
            return Err("企业登记字段超长".into());
        }
    }
    if after
        .address
        .as_ref()
        .is_some_and(|value| value.chars().count() > 4000)
    {
        return Err("企业地址登记超长".into());
    }
    if locked
        && (before.accounting_system != after.accounting_system
            || before.enable_year != after.enable_year
            || before.enable_month != after.enable_month)
    {
        return Err("账套已初始化，不能直接修改或清空会计制度及启用期；请通过会计准则迁移等专门流程核对历史数据".into());
    }
    if after.accounting_system != before.accounting_system
        && after.accounting_system.as_deref().is_some_and(|value| {
            ![
                "small_enterprise",
                "enterprise",
                "non_profit",
                "cooperative",
            ]
            .contains(&value)
        })
    {
        return Err("会计制度无效".into());
    }
    if after.tax_type != before.tax_type
        && after
            .tax_type
            .as_deref()
            .is_some_and(|value| !["general", "small"].contains(&value))
    {
        return Err("纳税人类型登记无效".into());
    }
    if (before.enable_year, before.enable_month) != (after.enable_year, after.enable_month) {
        match (after.enable_year, after.enable_month) {
            (None, None) => {}
            (Some(year), Some(month))
                if (1900..=chrono::Local::now().year() + 1).contains(&year)
                    && (1..=12).contains(&month) => {}
            _ => return Err("启用年份和月份须完整有效".into()),
        }
    }
    if (
        before.province.as_ref(),
        before.city.as_ref(),
        before.district.as_ref(),
    ) != (
        after.province.as_ref(),
        after.city.as_ref(),
        after.district.as_ref(),
    ) {
        let region = [&after.province, &after.city, &after.district];
        if region
            .iter()
            .any(|value| value.as_ref().is_some_and(|value| !value.is_empty()))
            && [&after.province, &after.city]
                .iter()
                .any(|value| value.as_ref().is_none_or(|value| value.trim().is_empty()))
        {
            return Err("地区登记须同时有省份和城市".into());
        }
    }
    if (before.service_start.as_ref(), before.service_end.as_ref())
        != (after.service_start.as_ref(), after.service_end.as_ref())
    {
        for value in [&after.service_start, &after.service_end]
            .into_iter()
            .flatten()
            .filter(|value| !value.is_empty())
        {
            valid_date(value)?;
        }
        if let (Some(start), Some(end)) = (&after.service_start, &after.service_end) {
            if !start.is_empty() && !end.is_empty() && start > end {
                return Err("服务结束日期不能早于开始日期".into());
            }
        }
    }
    Ok(())
}
pub(super) async fn save(
    pool: &DbPool,
    id: &str,
    input: UpdateCompanyProfileInput,
    actor: &str,
) -> Result<Company, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let before = current(&mut tx, id).await?;
    if before.is_deleted != 0 || before.is_active != 1 {
        return Err("账套已删除或停用，不能修改资料".into());
    }
    equal(
        &before,
        input
            .expected_company
            .as_ref()
            .ok_or("缺少企业资料原定义，请重新读取")?,
    )?;
    let profile = input.profile;
    let after = Company {
        code: profile.code.trim().into(),
        name: profile.name.trim().into(),
        tax_id: profile.tax_id,
        tax_type: profile.tax_type,
        industry: profile.industry,
        accounting_system: profile.accounting_system,
        province: profile.province,
        city: profile.city,
        district: profile.district,
        enterprise_type: profile.enterprise_type,
        service_start: profile.service_start,
        service_end: profile.service_end,
        enable_year: profile.enable_year,
        enable_month: profile.enable_month,
        contact: input.contact,
        phone: input.phone,
        email: input.email,
        address: input.address,
        updated_at: chrono::Utc::now().to_rfc3339(),
        ..before.clone()
    };
    let locked = initialized(&mut tx, id).await?;
    validate(&before, &after, locked)?;
    let duplicate: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM companies WHERE code=? AND id<>?")
            .bind(&after.code)
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if duplicate > 0 {
        return Err("企业编码已存在".into());
    }
    sqlx::query("UPDATE companies SET code=?,name=?,tax_id=?,tax_type=?,industry=?,accounting_system=?,province=?,city=?,district=?,enterprise_type=?,service_start=?,service_end=?,enable_year=?,enable_month=?,contact=?,phone=?,email=?,address=?,updated_at=? WHERE id=?").bind(&after.code).bind(&after.name).bind(&after.tax_id).bind(&after.tax_type).bind(&after.industry).bind(&after.accounting_system).bind(&after.province).bind(&after.city).bind(&after.district).bind(&after.enterprise_type).bind(&after.service_start).bind(&after.service_end).bind(after.enable_year).bind(after.enable_month).bind(&after.contact).bind(&after.phone).bind(&after.email).bind(&after.address).bind(&after.updated_at).bind(id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    equal(&after, &current(&mut tx, id).await?)?;
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'企业资料','修改企业资料',?,'high','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(id).bind(id).bind(serde_json::json!({"before":before,"after":after}).to_string()).bind(actor).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    equal(&after, &current(&mut tx, id).await?)?;
    validate(&before, &after, initialized(&mut tx, id).await?)?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(after)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("company-profile-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for statement in ["INSERT INTO companies(id,code,name,accounting_system,enable_year,enable_month,contact,phone,bank_name,bank_account,created_at,updated_at) VALUES('a','PROFILE-A','资料隔离甲','small_enterprise',2026,11,'原联系人','原联系电话','旧开户登记','legacy-bank-registration','',''),('b','PROFILE-B','资料隔离乙','small_enterprise',2026,11,'乙联系人',NULL,NULL,NULL,'','')","INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES('period-a','a',2026,11,'2026-11-01','2026-11-30','open')"]{sqlx::query(statement).execute(db.pool()).await.unwrap();}
        (db, path)
    }
    fn input(company: &Company) -> UpdateCompanyProfileInput {
        let mut value = serde_json::to_value(company).unwrap();
        value["expected_company"] = serde_json::to_value(company).unwrap();
        serde_json::from_value(value).unwrap()
    }
    async fn row(db: &Database, id: &str) -> Company {
        sqlx::query_as("SELECT * FROM companies WHERE id=?")
            .bind(id)
            .fetch_one(db.pool())
            .await
            .unwrap()
    }
    async fn finish(db: Database, path: std::path::PathBuf) {
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "removes company profile fixture");
    }
    #[tokio::test]
    async fn profile_commands_check_actual_session_assignment_and_audit_actor() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        use tauri::Manager;
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "profile-admin".into(),
                real_name: "主体资料复核员".into(),
                password: password.clone(),
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO users(id,username,password_hash,real_name,role) SELECT 'staff','profile-staff',password_hash,'受限资料用户','accountant' FROM users WHERE username='profile-admin'").execute(db.pool()).await.unwrap();
        let admin = login(
            LoginRequest {
                username: "profile-admin".into(),
                password: password.clone(),
            },
            app.state::<Database>(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        let staff = login(
            LoginRequest {
                username: "profile-staff".into(),
                password,
            },
            app.state::<Database>(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        assert!(crate::commands::companies::get_company_profile_context(
            "a".into(),
            staff.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        sqlx::query(
            "INSERT INTO user_companies(id,user_id,company_id) VALUES('assignment','staff','a')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let allowed = crate::commands::companies::get_company_profile_context(
            "a".into(),
            staff.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert!(allowed.policy_locked);
        assert!(crate::commands::companies::get_company_profile_context(
            "b".into(),
            staff,
            app.state::<Database>()
        )
        .await
        .is_err());
        assert!(
            !crate::commands::companies::get_company_profile_context(
                "b".into(),
                admin.clone(),
                app.state::<Database>()
            )
            .await
            .unwrap()
            .policy_locked
        );
        let mut change = input(&allowed.company);
        change.contact = Some("实际保存联系人".into());
        assert!(crate::commands::companies::update_company(
            "a".into(),
            change.clone(),
            "not-a-session".into(),
            app.state::<Database>()
        )
        .await
        .is_err());
        let saved = crate::commands::companies::update_company(
            "a".into(),
            change,
            admin,
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert_eq!(saved.contact.as_deref(), Some("实际保存联系人"));
        assert_eq!(saved.bank_account, allowed.company.bank_account);
        let (operator, detail): (String, String) = sqlx::query_as(
            "SELECT operator,detail FROM operation_audit_logs WHERE module_name='企业资料'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(operator, "主体资料复核员 (profile-admin)");
        let detail: serde_json::Value = serde_json::from_str(&detail).unwrap();
        assert_eq!(detail["before"]["contact"], "原联系人");
        assert_eq!(detail["after"]["contact"], "实际保存联系人");
        drop(app);
        finish(db, path).await;
    }
    #[tokio::test]
    async fn null_policy_and_unknown_creation_time_are_not_replaced_during_ordinary_edits() {
        let (db, path) = fixture().await;
        sqlx::query("UPDATE companies SET accounting_system=NULL,enable_year=NULL,enable_month=NULL WHERE id='a'").execute(db.pool()).await.unwrap();
        let before = row(&db, "a").await;
        let mut change = input(&before);
        change.profile.name = "只改主体名称".into();
        change.contact = Some("新联系人".into());
        change.phone = None;
        let saved = save(db.pool(), "a", change, "复核员").await.unwrap();
        assert!(saved.accounting_system.is_none());
        assert!(saved.enable_year.is_none());
        assert_eq!(saved.created_at, "");
        assert_eq!(saved.bank_account, before.bank_account);
        assert_eq!(saved.contact.as_deref(), Some("新联系人"));
        assert!(saved.phone.is_none());
        assert_eq!(row(&db, "b").await.name, "资料隔离乙");
        finish(db, path).await;
    }
    #[tokio::test]
    async fn concurrent_profile_edits_allow_one_original_definition_and_reject_same_time_stale_writes(
    ) {
        let (db, path) = fixture().await;
        let before = row(&db, "a").await;
        let mut left = input(&before);
        left.profile.name = "甲方修改".into();
        let mut right = input(&before);
        right.profile.name = "乙方修改".into();
        let (a, b) = tokio::join!(
            save(db.pool(), "a", left.clone(), "甲"),
            save(db.pool(), "a", right, "乙")
        );
        assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
        sqlx::query("UPDATE companies SET updated_at=? WHERE id='a'")
            .bind(&before.updated_at)
            .execute(db.pool())
            .await
            .unwrap();
        assert!(save(db.pool(), "a", left, "迟到用户").await.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='企业资料'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            1
        );
        finish(db, path).await;
    }
    #[tokio::test]
    async fn profile_audit_failure_and_post_audit_mutation_restore_company_and_notes() {
        let (db, path) = fixture().await;
        let before = row(&db, "a").await;
        let mut change = input(&before);
        change.profile.name = "不应保留修改".into();
        sqlx::query("CREATE TRIGGER reject_profile_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.module_name='企业资料' BEGIN SELECT RAISE(FAIL,'audit unavailable'); END").execute(db.pool()).await.unwrap();
        assert!(save(db.pool(), "a", change.clone(), "复核员")
            .await
            .is_err());
        equal(&before, &row(&db, "a").await).unwrap();
        sqlx::query("DROP TRIGGER reject_profile_audit")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER mutate_profile_after_audit AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='企业资料' BEGIN UPDATE companies SET contact='审计后被改变' WHERE id=NEW.company_id; END").execute(db.pool()).await.unwrap();
        assert!(save(db.pool(), "a", change, "复核员").await.is_err());
        equal(&before, &row(&db, "a").await).unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='企业资料'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            0
        );
        finish(db, path).await;
    }
    #[tokio::test]
    async fn initialization_added_after_audit_cannot_commit_an_incompatible_policy() {
        let (db, path) = fixture().await;
        let before = row(&db, "b").await;
        let mut change = input(&before);
        change.profile.accounting_system = Some("non_profit".into());
        sqlx::query("CREATE TRIGGER initialize_profile_after_audit AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='企业资料' BEGIN INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,is_detail) VALUES(NEW.company_id,'1001','库存现金','asset','debit',1); END").execute(db.pool()).await.unwrap();
        assert!(save(db.pool(), "b", change, "复核员").await.is_err());
        equal(&before, &row(&db, "b").await).unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM account_codes WHERE company_id='b'")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='企业资料'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            0
        );
        finish(db, path).await;
    }
    #[tokio::test]
    async fn invalid_profile_fields_code_conflicts_and_missing_snapshot_never_change_data() {
        let (db, path) = fixture().await;
        let before = row(&db, "b").await;
        let base = input(&before);
        let mut cases = Vec::new();
        let mut value = base.clone();
        value.profile.service_start = Some("2026-02-30".into());
        cases.push(value);
        let mut value = base.clone();
        value.profile.name = " ".into();
        cases.push(value);
        let mut value = base.clone();
        value.profile.enable_year = Some(1899);
        cases.push(value);
        let mut value = base.clone();
        value.profile.accounting_system = Some("unknown-new-standard".into());
        cases.push(value);
        let mut value = base.clone();
        value.profile.code = "PROFILE-A".into();
        cases.push(value);
        let mut value = base.clone();
        value.expected_company = None;
        cases.push(value);
        let mut value = base;
        value.expected_company = Some(row(&db, "a").await);
        cases.push(value);
        for value in cases {
            assert!(save(db.pool(), "b", value, "复核员").await.is_err());
            equal(&before, &row(&db, "b").await).unwrap();
        }
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='企业资料'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            0
        );
        finish(db, path).await;
    }
    #[tokio::test]
    async fn inactive_company_remains_readable_but_cannot_be_updated() {
        let (db, path) = fixture().await;
        sqlx::query("UPDATE companies SET is_active=0 WHERE id='a'")
            .execute(db.pool())
            .await
            .unwrap();
        let context = context(db.pool(), "a").await.unwrap();
        assert_eq!(context.company.is_active, 0);
        assert!(save(db.pool(), "a", input(&context.company), "复核员")
            .await
            .is_err());
        sqlx::query("UPDATE companies SET is_deleted=1 WHERE id='a'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(super::context(db.pool(), "a").await.is_err());
        finish(db, path).await;
    }
}
