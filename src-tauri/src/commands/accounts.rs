#[cfg(test)]
use crate::db::DbPool;
use crate::db::{AccountCode, CreateAccountCodeInput, Database};
use tauri::State;

#[tauri::command]
pub async fn get_account_codes(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<AccountCode>, String> {
    log::info!("Fetching account codes for company: {}", company_id);

    let codes: Vec<AccountCode> =
        sqlx::query_as("SELECT * FROM account_codes WHERE company_id = ? ORDER BY code")
            .bind(&company_id)
            .fetch_all(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    log::info!(
        "Found {} account codes for company {}",
        codes.len(),
        company_id
    );
    Ok(codes)
}

pub async fn get_account_code(
    code: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Option<AccountCode>, String> {
    log::info!(
        "Fetching account code: {} for company: {}",
        code,
        company_id
    );

    let result: Option<AccountCode> =
        sqlx::query_as("SELECT * FROM account_codes WHERE code = ? AND company_id = ?")
            .bind(&code)
            .bind(&company_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    Ok(result)
}

#[tauri::command]
pub async fn get_account_codes_by_type(
    account_type: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<AccountCode>, String> {
    log::info!(
        "Fetching account codes by type: {} for company: {}",
        account_type,
        company_id
    );

    let codes: Vec<AccountCode> = sqlx::query_as(
        "SELECT * FROM account_codes WHERE account_type = ? AND company_id = ? AND is_enabled = 1 ORDER BY code",
    )
    .bind(&account_type)
    .bind(&company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    Ok(codes)
}

#[tauri::command]
pub async fn get_detail_account_codes(
    company_id: String,
    parent_code: Option<String>,
    db: State<'_, Database>,
) -> Result<Vec<AccountCode>, String> {
    log::info!("Fetching detail account codes for company: {}", company_id);

    let codes: Vec<AccountCode> = if let Some(ref pc) = parent_code {
        sqlx::query_as(
            "SELECT * FROM account_codes WHERE company_id = ? AND parent_code = ? AND is_detail = 1 AND is_enabled = 1 ORDER BY code",
        )
        .bind(&company_id)
        .bind(pc)
        .fetch_all(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?
    } else {
        sqlx::query_as(
            "SELECT * FROM account_codes WHERE company_id = ? AND is_detail = 1 AND is_enabled = 1 ORDER BY code",
        )
        .bind(&company_id)
        .fetch_all(db.pool())
        .await
        .map_err(|e| format!("Database error: {}", e))?
    };

    Ok(codes)
}

#[tauri::command]
pub async fn create_account_code(
    input: CreateAccountCodeInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AccountCode, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::account_settings::save(input, false, db.pool(), &actor).await
}

pub(super) async fn account_usage_count(
    company_id: &str,
    code: &str,
    transaction: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<i64, String> {
    sqlx::query_scalar(
        r#"SELECT
             (SELECT COUNT(*) FROM voucher_entries ve
              JOIN vouchers v ON v.id = ve.voucher_id
              WHERE v.company_id = ? AND ve.account_code = ?)
             +
             (SELECT COUNT(*) FROM account_balances ab
              JOIN accounting_periods ap ON ap.id = ab.period_id
              WHERE ap.company_id = ? AND ab.account_code = ?
                AND (ABS(ab.opening_debit) >= 0.001
                     OR ABS(ab.opening_credit) >= 0.001
                     OR ABS(ab.period_debit) >= 0.001
                     OR ABS(ab.period_credit) >= 0.001
                     OR ABS(ab.closing_debit) >= 0.001
                     OR ABS(ab.closing_credit) >= 0.001))
             + (SELECT COUNT(*) FROM company_accounts WHERE company_id=? AND subject_code=?)"#,
    )
    .bind(company_id)
    .bind(code)
    .bind(company_id)
    .bind(code)
    .bind(company_id)
    .bind(code)
    .fetch_one(&mut **transaction)
    .await
    .map_err(|e| format!("Database error: {}", e))
}

#[cfg(test)]
async fn create_account_code_record(
    input: CreateAccountCodeInput,
    pool: &DbPool,
) -> Result<AccountCode, String> {
    super::account_settings::save(input, false, pool, "隔离科目测试").await
}
#[cfg(test)]
async fn update_account_code_record(
    code: String,
    company_id: String,
    input: CreateAccountCodeInput,
    pool: &DbPool,
) -> Result<AccountCode, String> {
    if code != input.code || company_id != input.company_id {
        return Err("科目编码或账套不一致".into());
    }
    super::account_settings::save(input, true, pool, "隔离科目测试").await
}
#[tauri::command]
pub async fn update_account_code(
    code: String,
    company_id: String,
    input: CreateAccountCodeInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AccountCode, String> {
    if code != input.code || company_id != input.company_id {
        return Err("科目编码或账套不一致".into());
    }
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::account_settings::save(input, true, db.pool(), &actor).await
}
#[tauri::command]
pub async fn toggle_account_code(
    code: String,
    company_id: String,
    expected_account: AccountCode,
    is_enabled: i32,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AccountCode, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::account_settings::change(
        code,
        company_id,
        expected_account,
        Some(is_enabled),
        db.pool(),
        &actor,
    )
    .await?
    .ok_or("科目状态回读缺失".into())
}
#[tauri::command]
pub async fn delete_account_code(
    code: String,
    company_id: String,
    expected_account: AccountCode,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::account_settings::change(code, company_id, expected_account, None, db.pool(), &actor)
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn search_account_codes(
    keyword: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<AccountCode>, String> {
    log::info!(
        "Searching account codes with keyword: {} for company: {}",
        keyword,
        company_id
    );

    let search_pattern = format!("%{}%", keyword);
    let codes: Vec<AccountCode> = sqlx::query_as(
        "SELECT * FROM account_codes WHERE company_id = ? AND (code LIKE ? OR name LIKE ?) ORDER BY code",
    )
    .bind(&company_id)
    .bind(&search_pattern)
    .bind(&search_pattern)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("Database error: {}", e))?;

    Ok(codes)
}

#[cfg(test)]
mod tests {
    use super::{create_account_code_record, update_account_code_record};
    use crate::db::{CreateAccountCodeInput, Database};

    async fn settings_fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("account-settings-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query("INSERT INTO companies(id,code,name) VALUES ('c1','C1','科目设置测试')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO account_codes(code,company_id,name,account_type,normal_balance,level,is_detail) VALUES ('A','c1','原科目','asset','debit',1,1)").execute(db.pool()).await.unwrap();
        (db, path)
    }
    #[tokio::test]
    async fn settings_authenticated_mutations_record_actor_and_reject_replayed_status() {
        use crate::commands::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
        use tauri::Manager;
        let (db, path) = settings_fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        assert!(super::create_account_code(
            settings_input("不能写入"),
            "invalid-session".into(),
            app.state::<Database>()
        )
        .await
        .is_err());
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "account-review".into(),
                real_name: "科目核验员".into(),
                password: password.clone(),
            },
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let token = login(
            LoginRequest {
                username: "account-review".into(),
                password,
            },
            app.state::<Database>(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        let saved = super::create_account_code(
            settings_input("实际保存"),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let changed = super::toggle_account_code(
            "B".into(),
            "c1".into(),
            saved.clone(),
            0,
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert_eq!(changed.is_enabled, 0);
        assert!(super::toggle_account_code(
            "B".into(),
            "c1".into(),
            saved.clone(),
            0,
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert!(super::delete_account_code(
            "B".into(),
            "c1".into(),
            saved,
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        super::delete_account_code(
            "B".into(),
            "c1".into(),
            changed,
            token,
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let logs: Vec<(String, String)> = sqlx::query_as(
            "SELECT operator,detail FROM operation_audit_logs WHERE module_name='会计科目'",
        )
        .fetch_all(db.pool())
        .await
        .unwrap();
        assert_eq!(logs.len(), 3);
        for (actor, raw) in logs {
            assert!(actor.contains("科目核验员"));
            let detail: serde_json::Value = serde_json::from_str(&raw).unwrap();
            assert!(detail["before"].is_array() && detail["after"].is_array());
            assert!(
                detail["before"].as_array().unwrap().len()
                    + detail["after"].as_array().unwrap().len()
                    > 0,
                "account mutation audit lost the affected definition"
            );
            for side in ["before", "after"] {
                assert!(
                    detail[side]
                        .as_array()
                        .unwrap()
                        .iter()
                        .all(|row| row["code"] == "B"),
                    "account audit copied unrelated definitions"
                )
            }
        }
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account authenticated changes");
    }
    #[tokio::test]
    async fn settings_zero_balance_and_template_references_prevent_deletion() {
        let (db, path) = settings_fixture().await;
        let row: crate::db::AccountCode =
            sqlx::query_as("SELECT * FROM account_codes WHERE code='A'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        sqlx::query(
            "INSERT INTO voucher_template_types(id,company_id,name) VALUES ('t','c1','测试分类')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO voucher_templates(id,type_id,company_id,name,entries_json) VALUES('tpl','t','c1','原模板','[{\"account_code\":\"A\",\"direction\":\"debit\"}]')").execute(db.pool()).await.unwrap();
        assert!(super::super::account_settings::change(
            "A".into(),
            "c1".into(),
            row.clone(),
            None,
            db.pool(),
            "科目测试"
        )
        .await
        .is_err());
        sqlx::query("DELETE FROM voucher_templates")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','c1',2026,11,'2026-11-01','2026-11-30')").execute(db.pool()).await.unwrap();
        sqlx::query(
            "INSERT INTO account_balances(id,period_id,account_code) VALUES('zero','p','A')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        assert!(super::super::account_settings::change(
            "A".into(),
            "c1".into(),
            row,
            None,
            db.pool(),
            "科目测试"
        )
        .await
        .is_err());
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account reference deletion guard");
    }
    #[tokio::test]
    async fn settings_report_formula_reference_prevents_subject_deletion() {
        let (db, path) = settings_fixture().await;
        sqlx::query("UPDATE companies SET accounting_system='enterprise' WHERE id='c1'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO report_templates(id,template_code,template_name,report_type,company_id,accounting_system,is_system,is_statutory) VALUES('report','ACCOUNT-TEST','原报表','balance_sheet','c1','enterprise',0,0)").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO report_items(id,template_id,item_code,item_name,formula) VALUES('item','report','R1','公式项目','closing_d:A')").execute(db.pool()).await.unwrap();
        let row = sqlx::query_as("SELECT * FROM account_codes WHERE code='A'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert!(
            super::super::account_settings::change(
                "A".into(),
                "c1".into(),
                row,
                None,
                db.pool(),
                "科目测试"
            )
            .await
            .is_err(),
            "a report formula lost its actual subject reference"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account report reference");
    }
    #[tokio::test]
    async fn settings_unused_report_group_can_gain_a_child_without_rewriting_formula() {
        let (db, path) = settings_fixture().await;
        sqlx::query("UPDATE companies SET accounting_system='enterprise' WHERE id='c1'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO report_templates(id,template_code,template_name,report_type,company_id,accounting_system,is_system,is_statutory) VALUES('report','GROUP-TEST','原报表','balance_sheet','c1','enterprise',0,0)").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO report_items(id,template_id,item_code,item_name,formula) VALUES('item','report','R1','汇总公式','closing_d:A')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO report_account_mappings(id,report_item_id,account_code) VALUES('mapping','item','A')").execute(db.pool()).await.unwrap();
        let mut input = settings_input("新明细");
        input.parent_code = Some("A".into());
        input.level = 2;
        create_account_code_record(input, db.pool())
            .await
            .expect("a summary-capable report reference must not pin the unused parent as a leaf");
        assert_eq!(
            sqlx::query_scalar::<_, i32>("SELECT is_detail FROM account_codes WHERE code='A'")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT formula FROM report_items WHERE id='item'")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            "closing_d:A"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account report grouping");
    }
    #[tokio::test]
    async fn settings_implicit_profit_loss_does_not_pin_unused_source_accounts() {
        let (db, path) = settings_fixture().await;
        sqlx::query("UPDATE account_codes SET account_type='expense' WHERE code='A'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO account_codes(code,company_id,name,account_type,normal_balance,level,is_detail) VALUES('TARGET','c1','结转目标','equity','credit',1,1)").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO settlement_rules(id,company_id,name,rule_type,target_account_code) VALUES('rule','c1','动态损益','profit_loss','TARGET')").execute(db.pool()).await.unwrap();
        let row = sqlx::query_as("SELECT * FROM account_codes WHERE code='A'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        super::super::account_settings::change(
            "A".into(),
            "c1".into(),
            row,
            None,
            db.pool(),
            "科目测试",
        )
        .await
        .expect("an implicit selector is not a pinned reference to an unused code");
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM settlement_rules WHERE id='rule'")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            1
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account implicit selector");
    }
    fn settings_input(name: &str) -> CreateAccountCodeInput {
        serde_json::from_value(serde_json::json!({"code":"B","company_id":"c1","name":name,"account_type":"asset","normal_balance":"debit","level":1,"is_detail":1,"has_quantity":0,"has_auxiliary":0})).unwrap()
    }
    #[tokio::test]
    async fn settings_audit_new_parent_reference_rolls_back_chart_and_log() {
        let (db, path) = settings_fixture().await;
        sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES ('p','c1',2026,11,'2026-11-01','2026-11-30')").execute(db.pool()).await.unwrap();
        sqlx::query("CREATE TRIGGER reference_parent_during_audit AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='会计科目' BEGIN INSERT INTO account_balances(id,period_id,account_code,opening_debit,closing_debit) VALUES('late','p','A',10,10); END").execute(db.pool()).await.unwrap();
        let mut input = settings_input("新增明细");
        input.parent_code = Some("A".into());
        input.level = 2;
        assert!(
            create_account_code_record(input, db.pool()).await.is_err(),
            "parent acquired a balance during audit but conversion committed"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM account_codes WHERE code='B'")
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
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account audit reference rollback");
    }
    #[tokio::test]
    async fn settings_reject_invalid_account_fields_before_writing() {
        let (db, path) = settings_fixture().await;
        for (key, value) in [
            ("level", serde_json::json!(3)),
            ("normal_balance", serde_json::json!("both")),
            ("has_quantity", serde_json::json!(2)),
            ("name", serde_json::json!("  ")),
        ] {
            let mut input = serde_json::json!({"code":"B","company_id":"c1","name":"新增科目","account_type":"asset","normal_balance":"debit","level":1,"is_detail":1,"has_quantity":0,"has_auxiliary":0});
            input[key] = value;
            assert!(
                create_account_code_record(serde_json::from_value(input).unwrap(), db.pool())
                    .await
                    .is_err(),
                "invalid {key} was persisted"
            );
        }
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account input guard");
    }
    #[tokio::test]
    async fn settings_update_rejects_stale_full_original() {
        let (db, path) = settings_fixture().await;
        let original: crate::db::AccountCode =
            sqlx::query_as("SELECT * FROM account_codes WHERE company_id='c1' AND code='A'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        sqlx::query("UPDATE account_codes SET name='并发已修改' WHERE code='A'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut input = serde_json::to_value(&original).unwrap();
        input["name"] = "不能覆盖".into();
        input["expected_account"] = serde_json::to_value(&original).unwrap();
        assert!(
            update_account_code_record(
                "A".into(),
                "c1".into(),
                serde_json::from_value(input).unwrap(),
                db.pool()
            )
            .await
            .is_err(),
            "stale chart definition overwrote current row"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account original guard");
    }
    #[tokio::test]
    async fn settings_create_readback_mutation_rolls_back() {
        let (db, path) = settings_fixture().await;
        sqlx::query("CREATE TRIGGER alter_new_account AFTER INSERT ON account_codes WHEN NEW.code='B' BEGIN UPDATE account_codes SET normal_balance='credit' WHERE code=NEW.code AND company_id=NEW.company_id; END").execute(db.pool()).await.unwrap();
        assert!(
            create_account_code_record(settings_input("新增科目"), db.pool())
                .await
                .is_err(),
            "unexpected readback committed"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM account_codes WHERE code='B'")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account receipt guard");
    }
    #[tokio::test]
    async fn settings_unchanged_historical_name_survives_another_field_edit() {
        let (db, path) = settings_fixture().await;
        sqlx::query("UPDATE account_codes SET name='  历史原名称  ' WHERE code='A'")
            .execute(db.pool())
            .await
            .unwrap();
        let row: crate::db::AccountCode =
            sqlx::query_as("SELECT * FROM account_codes WHERE code='A'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        let mut input = serde_json::to_value(&row).unwrap();
        input["expected_account"] = serde_json::to_value(&row).unwrap();
        input["has_auxiliary"] = 1.into();
        let saved = update_account_code_record(
            "A".into(),
            "c1".into(),
            serde_json::from_value(input).unwrap(),
            db.pool(),
        )
        .await
        .unwrap();
        assert_eq!(saved.name, row.name);
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account name preservation");
    }

    #[tokio::test]
    async fn bank_account_mapping_prevents_subject_deletion_or_conversion_to_parent() {
        let path = std::env::temp_dir().join(format!("mapped-subject-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query("INSERT INTO companies(id,code,name) VALUES ('c1','C1','测试')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,level,is_detail) VALUES ('c1','BANK','独立银行','asset','debit',1,1)").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO company_accounts(id,company_id,account_name,account_number,subject_code) VALUES ('bank','c1','基本户','0001','BANK')").execute(db.pool()).await.unwrap();
        let child = CreateAccountCodeInput {
            code: "CHILD".into(),
            company_id: "c1".into(),
            name: "下级".into(),
            account_type: "asset".into(),
            normal_balance: Some("debit".into()),
            level: 2,
            parent_code: Some("BANK".into()),
            is_detail: Some(1),
            has_quantity: Some(0),
            default_unit: None,
            has_auxiliary: Some(0),
            expected_account: None,
        };
        assert!(
            create_account_code_record(child, db.pool()).await.is_err(),
            "a mapped bank subject must remain a leaf"
        );
        let expected =
            sqlx::query_as("SELECT * FROM account_codes WHERE company_id='c1' AND code='BANK'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert!(
            super::super::account_settings::change(
                "BANK".into(),
                "c1".into(),
                expected,
                None,
                db.pool(),
                "隔离科目测试"
            )
            .await
            .is_err(),
            "bank mapping cannot become dangling"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "mapped subject fixture");
    }

    #[tokio::test]
    async fn failed_child_creation_keeps_parent_as_detail_account() {
        let data_dir = std::env::temp_dir().join(format!(
            "accounting-account-code-test-{}",
            uuid::Uuid::new_v4()
        ));
        let database = Database::new(data_dir.clone())
            .await
            .expect("initializes test database");
        sqlx::query(
            "INSERT INTO companies (id, code, name) VALUES ('company-1', 'C001', '测试企业')",
        )
        .execute(database.pool())
        .await
        .expect("creates company");
        sqlx::query(
            "INSERT INTO account_codes (company_id, code, name, account_type, is_detail) VALUES ('company-1', '1001', '库存现金', 'asset', 1)",
        )
        .execute(database.pool())
        .await
        .expect("creates parent account");
        sqlx::query(
            "CREATE TRIGGER reject_child_account BEFORE INSERT ON account_codes WHEN NEW.code = '100101' BEGIN SELECT RAISE(ABORT, 'forced child failure'); END",
        )
        .execute(database.pool())
        .await
        .expect("installs failure trigger");

        let result = create_account_code_record(
            CreateAccountCodeInput {
                code: "100101".to_string(),
                company_id: "company-1".to_string(),
                name: "备用金".to_string(),
                account_type: "asset".to_string(),
                normal_balance: Some("debit".to_string()),
                level: 2,
                parent_code: Some("1001".to_string()),
                is_detail: Some(1),
                has_quantity: Some(0),
                default_unit: None,
                has_auxiliary: Some(0),
                expected_account: None,
            },
            database.pool(),
        )
        .await;
        assert!(result.is_err(), "forced child failure must surface");

        let parent_is_detail: i32 = sqlx::query_scalar(
            "SELECT is_detail FROM account_codes WHERE company_id = 'company-1' AND code = '1001'",
        )
        .fetch_one(database.pool())
        .await
        .expect("reads parent account");
        assert_eq!(parent_is_detail, 1);

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(&data_dir, "removes test data directory");
    }

    #[tokio::test]
    async fn used_detail_account_cannot_be_converted_into_a_parent() {
        let data_dir = std::env::temp_dir().join(format!(
            "accounting-used-parent-test-{}",
            uuid::Uuid::new_v4()
        ));
        let database = Database::new(data_dir.clone())
            .await
            .expect("initializes test database");
        for statement in [
            "INSERT INTO companies (id, code, name) VALUES ('company-1', 'C001', '测试企业')",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('p1', 'company-1', 2026, 1, '2026-01-01', '2026-01-31')",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, level, is_detail) VALUES ('company-1', '1001', '库存现金', 'asset', 'debit', 1, 1)",
            "INSERT INTO account_balances (id, period_id, account_code, opening_debit, closing_debit) VALUES ('b1', 'p1', '1001', 100, 100)",
        ] {
            sqlx::query(statement)
                .execute(database.pool())
                .await
                .expect("seeds used parent account");
        }

        let result = create_account_code_record(
            CreateAccountCodeInput {
                code: "100101".to_string(),
                company_id: "company-1".to_string(),
                name: "备用金".to_string(),
                account_type: "asset".to_string(),
                normal_balance: Some("debit".to_string()),
                level: 2,
                parent_code: Some("1001".to_string()),
                is_detail: Some(1),
                has_quantity: Some(0),
                default_unit: None,
                has_auxiliary: Some(0),
                expected_account: None,
            },
            database.pool(),
        )
        .await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("已有余额或凭证"));
        let parent_is_detail: i32 = sqlx::query_scalar(
            "SELECT is_detail FROM account_codes WHERE company_id = 'company-1' AND code = '1001'",
        )
        .fetch_one(database.pool())
        .await
        .expect("reads unchanged parent");
        assert_eq!(parent_is_detail, 1);

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(&data_dir, "removes test data directory");
    }

    #[tokio::test]
    async fn used_account_allows_rename_but_rejects_structural_changes() {
        let data_dir = std::env::temp_dir().join(format!(
            "accounting-used-account-update-test-{}",
            uuid::Uuid::new_v4()
        ));
        let database = Database::new(data_dir.clone())
            .await
            .expect("initializes test database");
        for statement in [
            "INSERT INTO companies (id, code, name) VALUES ('company-1', 'C001', '测试企业')",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('p1', 'company-1', 2026, 1, '2026-01-01', '2026-01-31')",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, level, is_detail) VALUES ('company-1', '1001', '库存现金', 'asset', 'debit', 1, 1)",
            "INSERT INTO account_balances (id, period_id, account_code, opening_debit, closing_debit) VALUES ('b1', 'p1', '1001', 100, 100)",
        ] {
            sqlx::query(statement)
                .execute(database.pool())
                .await
                .expect("seeds used account");
        }

        let renamed = update_account_code_record(
            "1001".to_string(),
            "company-1".to_string(),
            CreateAccountCodeInput {
                code: "1001".to_string(),
                company_id: "company-1".to_string(),
                name: "库存现金（人民币）".to_string(),
                account_type: "asset".to_string(),
                normal_balance: Some("debit".to_string()),
                level: 1,
                parent_code: None,
                is_detail: Some(1),
                has_quantity: Some(0),
                default_unit: None,
                has_auxiliary: Some(0),
                expected_account: Some(
                    sqlx::query_as(
                        "SELECT * FROM account_codes WHERE company_id='company-1' AND code='1001'",
                    )
                    .fetch_one(database.pool())
                    .await
                    .unwrap(),
                ),
            },
            database.pool(),
        )
        .await
        .expect("renames a used account");
        assert_eq!(renamed.name, "库存现金（人民币）");

        let structural = update_account_code_record(
            "1001".to_string(),
            "company-1".to_string(),
            CreateAccountCodeInput {
                code: "1001".to_string(),
                company_id: "company-1".to_string(),
                name: "库存现金（人民币）".to_string(),
                account_type: "expense".to_string(),
                normal_balance: Some("debit".to_string()),
                level: 1,
                parent_code: None,
                is_detail: Some(1),
                has_quantity: Some(0),
                default_unit: None,
                has_auxiliary: Some(0),
                expected_account: Some(
                    sqlx::query_as(
                        "SELECT * FROM account_codes WHERE company_id='company-1' AND code='1001'",
                    )
                    .fetch_one(database.pool())
                    .await
                    .unwrap(),
                ),
            },
            database.pool(),
        )
        .await;
        assert!(structural.is_err());
        assert!(structural.unwrap_err().contains("已在余额或凭证中使用"));

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(&data_dir, "removes test data directory");
    }
}
