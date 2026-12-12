use crate::db::{
    AccountAuxiliaryLink, AuxiliaryCategory, AuxiliaryItem, CreateAuxiliaryCategoryInput,
    CreateAuxiliaryItemInput, Database, LinkAccountAuxiliaryInput, VoucherEntryAuxiliary,
};
use tauri::State;

// ─── Auxiliary Categories ──────────────────────────────────────────

#[tauri::command]
pub async fn get_auxiliary_categories(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<AuxiliaryCategory>, String> {
    sqlx::query_as(
        "SELECT * FROM auxiliary_categories WHERE company_id = ? ORDER BY sort_order, name",
    )
    .bind(&company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("查询辅助核算类别失败: {}", e))
}

#[tauri::command]
pub async fn create_auxiliary_category(
    input: CreateAuxiliaryCategoryInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AuxiliaryCategory, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::auxiliary_settings::save_category(db.pool(), None, input, &actor).await
}

#[tauri::command]
pub async fn update_auxiliary_category(
    id: String,
    input: CreateAuxiliaryCategoryInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AuxiliaryCategory, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::auxiliary_settings::save_category(db.pool(), Some(&id), input, &actor).await
}

#[tauri::command]
pub async fn delete_auxiliary_category(
    id: String,
    company_id: String,
    expected_category: AuxiliaryCategory,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::auxiliary_settings::delete_category(
        db.pool(),
        &id,
        &company_id,
        &expected_category,
        &actor,
    )
    .await
}

// ─── Auxiliary Items ───────────────────────────────────────────────

#[tauri::command]
pub async fn get_auxiliary_items(
    category_id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<AuxiliaryItem>, String> {
    sqlx::query_as(
        "SELECT * FROM auxiliary_items WHERE category_id = ? AND company_id = ? ORDER BY code",
    )
    .bind(&category_id)
    .bind(&company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("查询辅助核算项目失败: {}", e))
}

#[tauri::command]
pub async fn get_all_auxiliary_items(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<AuxiliaryItem>, String> {
    sqlx::query_as("SELECT * FROM auxiliary_items WHERE company_id = ? ORDER BY code")
        .bind(&company_id)
        .fetch_all(db.pool())
        .await
        .map_err(|e| format!("查询辅助核算项目失败: {}", e))
}

#[tauri::command]
pub async fn create_auxiliary_item(
    input: CreateAuxiliaryItemInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AuxiliaryItem, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::auxiliary_records::save(db.pool(), None, input, &actor).await
}
#[tauri::command]
pub async fn update_auxiliary_item(
    id: String,
    input: CreateAuxiliaryItemInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AuxiliaryItem, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::auxiliary_records::save(db.pool(), Some(&id), input, &actor).await
}

#[tauri::command]
pub async fn delete_auxiliary_item(
    id: String,
    company_id: String,
    expected_item: AuxiliaryItem,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::auxiliary_settings::delete_item(db.pool(), &id, &company_id, &expected_item, &actor)
        .await
}

#[tauri::command]
pub async fn toggle_auxiliary_item(
    id: String,
    company_id: String,
    expected_item: Option<AuxiliaryItem>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AuxiliaryItem, String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::auxiliary_records::toggle(db.pool(), &id, &company_id, expected_item.as_ref(), &actor)
        .await
}

// ─── Account-Auxiliary Links ───────────────────────────────────────

#[tauri::command]
pub async fn get_account_auxiliary_links(
    account_code: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<AccountAuxiliaryLink>, String> {
    sqlx::query_as(
        "SELECT * FROM account_auxiliary_links WHERE account_code = ? AND company_id = ?",
    )
    .bind(&account_code)
    .bind(&company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("查询科目辅助核算关联失败: {}", e))
}

#[tauri::command]
pub async fn link_account_auxiliary(
    input: LinkAccountAuxiliaryInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::auxiliary_settings::save_link(db.pool(), input, &actor).await
}

#[tauri::command]
pub async fn unlink_account_auxiliary(
    id: String,
    company_id: String,
    expected_link: AccountAuxiliaryLink,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = super::auth::authenticated_actor(db.pool(), &auth_token).await?;
    super::auxiliary_settings::unlink(db.pool(), &id, &company_id, &expected_link, &actor).await
}

// ─── Voucher Entry Auxiliaries ─────────────────────────────────────

#[tauri::command]
pub async fn get_voucher_entry_auxiliaries(
    entry_id: String,
    db: State<'_, Database>,
) -> Result<Vec<VoucherEntryAuxiliary>, String> {
    sqlx::query_as("SELECT * FROM voucher_entry_auxiliaries WHERE entry_id = ?")
        .bind(&entry_id)
        .fetch_all(db.pool())
        .await
        .map_err(|e| format!("查询凭证分录辅助核算失败: {}", e))
}

// ─── Auxiliary Ledger Queries ──────────────────────────────────────

#[tauri::command]
pub async fn get_auxiliary_ledger(
    auxiliary_item_id: String,
    company_id: String,
    period_id: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
    account_code: Option<String>,
    db: State<'_, Database>,
) -> Result<super::auxiliary_ledger::AuxiliaryLedgerReport, String> {
    super::auxiliary_ledger::ledger(
        &company_id,
        &auxiliary_item_id,
        period_id.as_deref(),
        start_date.as_deref(),
        end_date.as_deref(),
        account_code.as_deref(),
        db.pool(),
    )
    .await
}

#[tauri::command]
pub async fn get_auxiliary_balance(
    auxiliary_category_id: String,
    period_id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<super::auxiliary_ledger::AuxiliaryBalanceReport, String> {
    super::auxiliary_ledger::balance(&company_id, &auxiliary_category_id, &period_id, db.pool())
        .await
}

#[derive(Debug, serde::Serialize)]
pub struct AccountAuxiliarySetup {
    pub account_code: String,
    pub account_name: String,
    pub categories: Vec<AuxiliaryCategoryLink>,
}

#[derive(Debug, serde::Serialize, sqlx::FromRow)]
pub struct AuxiliaryCategoryLink {
    pub link_id: String,
    pub category_id: String,
    pub category_name: String,
    pub category_code: String,
    pub is_required: i32,
}

#[tauri::command]
pub async fn get_account_auxiliary_setup(
    account_code: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<Option<AccountAuxiliarySetup>, String> {
    let account: Option<(String, String)> =
        sqlx::query_as("SELECT code, name FROM account_codes WHERE code = ? AND company_id = ?")
            .bind(&account_code)
            .bind(&company_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|e| format!("查询科目失败: {}", e))?;

    let (code, name) = match account {
        Some(a) => a,
        None => return Ok(None),
    };

    let links: Vec<AuxiliaryCategoryLink> = sqlx::query_as(
        "SELECT l.id as link_id, c.id as category_id, c.name as category_name, c.code as category_code, l.is_required
         FROM account_auxiliary_links l
         JOIN auxiliary_categories c ON l.auxiliary_category_id = c.id
         WHERE l.account_code = ? AND l.company_id = ?
         ORDER BY c.sort_order",
    )
    .bind(&code)
    .bind(&company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("查询科目辅助核算设置失败: {}", e))?;

    Ok(Some(AccountAuxiliarySetup {
        account_code: code,
        account_name: name,
        categories: links,
    }))
}

#[cfg(test)]
mod settings_validation_tests {
    use super::*;
    use tauri::Manager;
    #[tokio::test]
    async fn auxiliary_settings_reject_empty_category_before_insert() {
        let path = std::env::temp_dir().join(format!("aux-settings-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query("INSERT INTO companies(id,code,name) VALUES('a','AUX-SETTING','辅助设置隔离')")
            .execute(db.pool())
            .await
            .unwrap();
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let input = serde_json::from_value(
            serde_json::json!({"company_id":"a","code":"","name":"","sort_order":-1}),
        )
        .unwrap();
        let result = super::super::auxiliary_settings::save_category(
            db.pool(),
            None,
            input,
            "隔离辅助复核员",
        )
        .await;
        assert!(result.is_err(), "empty category was persisted");
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM auxiliary_categories WHERE company_id='a'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            0
        );
        db.pool().close().await;
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "auxiliary settings validation");
    }
}

#[cfg(test)]
mod ledger_tests {
    use super::*;
    use tauri::Manager;

    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("auxiliary-ledger-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        for statement in [
            "INSERT INTO companies (id, name, code) VALUES ('c', '辅助账测试', 'AUX'), ('other', '隔离账套', 'OTHER')",
            "INSERT INTO accounting_periods (id, company_id, period_year, period_month, start_date, end_date) VALUES ('dec', 'c', 2025, 12, '2025-12-01', '2025-12-31'), ('jan', 'c', 2026, 1, '2026-01-01', '2026-01-31'), ('feb', 'c', 2026, 2, '2026-02-01', '2026-02-28'), ('foreign', 'other', 2026, 2, '2026-02-01', '2026-02-28')",
            "INSERT INTO account_codes (company_id, code, name, account_type, normal_balance, is_detail) VALUES ('c', '1122', '应收账款', 'asset', 'debit', 1)",
            "INSERT INTO voucher_words (id, company_id, word_code, word_name) VALUES ('w', 'c', '记', '记账凭证')",
            "INSERT INTO auxiliary_categories (id, company_id, code, name) VALUES ('cat', 'c', 'CUSTOMER', '客户'), ('foreign-cat', 'other', 'CUSTOMER', '客户')",
            "INSERT INTO auxiliary_items (id, company_id, category_id, code, name) VALUES ('item', 'c', 'cat', 'C01', '项目甲'), ('inactive', 'c', 'cat', 'C02', '停用项目')",
            "UPDATE auxiliary_items SET is_enabled = 0 WHERE id = 'inactive'",
            "INSERT INTO account_auxiliary_links (id, company_id, account_code, auxiliary_category_id) VALUES ('link', 'c', '1122', 'cat')",
        ] { sqlx::query(statement).execute(db.pool()).await.unwrap(); }
        for (index, period, date, direction, amount, status, deleted, item) in [
            (
                1,
                "dec",
                "2025-12-10",
                "debit",
                200.0,
                "approved",
                0,
                "item",
            ),
            (
                2,
                "jan",
                "2026-01-10",
                "debit",
                100.0,
                "approved",
                0,
                "item",
            ),
            (
                3,
                "jan",
                "2026-01-10",
                "credit",
                10.0,
                "approved",
                0,
                "item",
            ),
            (
                4,
                "jan",
                "2026-01-11",
                "debit",
                -20.0,
                "approved",
                0,
                "item",
            ),
            (5, "jan", "2026-01-12", "debit", 20.0, "reversed", 0, "item"),
            (
                6,
                "jan",
                "2026-01-12",
                "debit",
                -20.0,
                "approved",
                0,
                "item",
            ),
            (7, "feb", "2026-02-10", "debit", -5.0, "approved", 0, "item"),
            (
                8,
                "feb",
                "2026-02-10",
                "credit",
                30.0,
                "approved",
                0,
                "item",
            ),
            (
                9,
                "feb",
                "2026-02-10",
                "debit",
                999.0,
                "approved",
                1,
                "item",
            ),
            (10, "feb", "2026-02-10", "debit", 888.0, "draft", 0, "item"),
            (
                11,
                "feb",
                "2026-02-11",
                "credit",
                8.0,
                "approved",
                0,
                "inactive",
            ),
        ] {
            let id = format!("v{index}");
            sqlx::query("INSERT INTO vouchers (id, company_id, period_id, voucher_word_id, voucher_number, sequence_num, voucher_date, status, is_deleted) VALUES (?, 'c', ?, 'w', ?, ?, ?, ?, ?)")
                .bind(&id).bind(period).bind(format!("记-{index:04}")).bind(index).bind(date).bind(status).bind(deleted).execute(db.pool()).await.unwrap();
            sqlx::query("INSERT INTO voucher_entries (id, voucher_id, line_num, account_code, account_name, direction, amount) VALUES (?, ?, 1, '1122', '应收账款', ?, ?)")
                .bind(format!("e{index}")).bind(&id).bind(direction).bind(amount).execute(db.pool()).await.unwrap();
            sqlx::query("INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES (?, ?, 'cat', ?)")
                .bind(format!("a{index}")).bind(format!("e{index}")).bind(item).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[tokio::test]
    async fn archive_records_reject_unselected_subjects_and_invalid_numeric_metadata() {
        let (database, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        sqlx::query("UPDATE auxiliary_categories SET code='CUST' WHERE id='cat'")
            .execute(db.pool())
            .await
            .unwrap();
        let input = |code: &str, metadata: serde_json::Value| {
            serde_json::from_value::<CreateAuxiliaryItemInput>(serde_json::json!({"company_id":"c","category_id":"cat","code":code,"name":"原客户","remarks":format!("@archive-profile:{}",metadata)})).unwrap()
        };
        assert!(
            super::super::auxiliary_records::save(
                db.pool(),
                None,
                input(
                    "bad-subject",
                    serde_json::json!({"subject":"应收账款","taxNo":"original"})
                ),
                "隔离档案员"
            )
            .await
            .is_err(),
            "default subjects must be actual account codes"
        );
        assert!(super::super::auxiliary_records::save(
            db.pool(),
            None,
            input(
                "bad-number",
                serde_json::json!({"subject":"1122","taxNo":"original","budget":"0.001"})
            ),
            "隔离档案员"
        )
        .await
        .is_err());
        assert!(super::super::auxiliary_records::save(
            db.pool(),
            None,
            input(
                "bad-date",
                serde_json::json!({"subject":"1122","taxNo":"original","start":"2026-02-30"})
            ),
            "隔离档案员"
        )
        .await
        .is_err());
        db.pool().close().await;
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "removes archive validation data");
    }

    #[tokio::test]
    async fn used_auxiliary_items_cannot_move_dimensions_or_companies() {
        let (database, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        sqlx::query("INSERT INTO auxiliary_categories (id, company_id, name, code) VALUES ('second', 'c', '项目', 'PRJ')").execute(db.pool()).await.unwrap();
        let original: AuxiliaryItem =
            sqlx::query_as("SELECT * FROM auxiliary_items WHERE id='item'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        let input = |category: &str| CreateAuxiliaryItemInput {
            company_id: "c".into(),
            category_id: category.into(),
            code: "C01".into(),
            name: "项目甲".into(),
            remarks: None,
            expected_item: Some(original.clone()),
        };
        assert!(super::super::auxiliary_records::save(
            db.pool(),
            Some("item"),
            input("second"),
            "隔离档案员"
        )
        .await
        .is_err());
        assert!(super::super::auxiliary_records::save(
            db.pool(),
            Some("item"),
            input("foreign-cat"),
            "隔离档案员"
        )
        .await
        .is_err());
        assert!(super::super::auxiliary_records::save(
            db.pool(),
            None,
            input("foreign-cat"),
            "隔离档案员"
        )
        .await
        .is_err());
        assert!(super::super::auxiliary_records::save(
            db.pool(),
            Some("item"),
            input("cat"),
            "隔离档案员"
        )
        .await
        .is_ok());
        db.pool().close().await;
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "removes auxiliary test data");
    }

    #[tokio::test]
    async fn auxiliary_balance_carries_history_nets_directions_and_keeps_red_turnover() {
        let (database, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        let rows = get_auxiliary_balance("cat".into(), "feb".into(), "c".into(), db.clone())
            .await
            .unwrap();
        let item = rows
            .rows
            .iter()
            .find(|row| row.auxiliary_item_code == "C01")
            .unwrap();
        assert_eq!(item.beginning_debit, Some(270.0));
        assert_eq!(item.period_debit, -5.0);
        assert_eq!(item.period_credit, 30.0);
        assert_eq!(item.ending_debit, Some(235.0));
        assert_eq!(item.ending_credit, Some(0.0));
        assert_eq!(item.cumulative_debit, 75.0);
        assert_eq!(item.cumulative_credit, 40.0);
        assert!(
            rows.rows.iter().any(|row| row.auxiliary_item_code == "C02"),
            "停用项目的历史发生不能消失"
        );
        db.pool().close().await;
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "removes auxiliary test data");
    }

    #[tokio::test]
    async fn auxiliary_queries_reject_foreign_period_and_dimension() {
        let (database, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        assert!(
            get_auxiliary_balance("cat".into(), "foreign".into(), "c".into(), db.clone())
                .await
                .is_err()
        );
        assert!(
            get_auxiliary_balance("foreign-cat".into(), "feb".into(), "c".into(), db.clone())
                .await
                .is_err()
        );
        assert!(get_auxiliary_ledger(
            "item".into(),
            "other".into(),
            Some("foreign".into()),
            None,
            None,
            None,
            db.clone()
        )
        .await
        .is_err());
        db.pool().close().await;
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "removes auxiliary test data");
    }

    #[tokio::test]
    async fn auxiliary_ledger_has_ordered_balances_date_opening_and_no_duplicate_posting() {
        let (database, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        sqlx::query("INSERT INTO voucher_entry_auxiliaries (id, entry_id, auxiliary_category_id, auxiliary_item_id) VALUES ('duplicate', 'e7', 'cat', 'item')").execute(db.pool()).await.unwrap();
        let report = get_auxiliary_ledger(
            "item".into(),
            "c".into(),
            Some("feb".into()),
            None,
            None,
            Some("1122".into()),
            db.clone(),
        )
        .await
        .unwrap();
        assert_eq!(report.rows.len(), 5);
        assert_eq!(report.rows[0].balance, Some(270.0));
        assert_eq!(report.rows[1].balance, Some(265.0));
        assert_eq!(report.rows[1].debit, -5.0);
        assert_eq!(report.rows[1].voucher_id.as_deref(), Some("v7"));
        assert_eq!(report.rows[2].balance, Some(235.0));
        assert_eq!(report.rows[3].credit, 30.0);
        assert_eq!(report.rows[4].debit, 75.0);
        let after = get_auxiliary_ledger(
            "item".into(),
            "c".into(),
            Some("feb".into()),
            Some("2026-02-11".into()),
            None,
            None,
            db.clone(),
        )
        .await
        .unwrap();
        assert_eq!(after.rows[0].balance, Some(235.0));
        assert_eq!(after.rows[1].debit, 0.0);
        assert_eq!(after.rows[2].debit, 75.0);
        assert!(get_auxiliary_ledger(
            "item".into(),
            "c".into(),
            Some("feb".into()),
            Some("2026-02-30".into()),
            None,
            None,
            db.clone()
        )
        .await
        .is_err());
        db.pool().close().await;
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "removes auxiliary test data");
    }

    #[tokio::test]
    async fn auxiliary_openings_use_enable_period_not_automatically_generated_earlier_months() {
        use super::super::auxiliary_ledger::{
            save_openings, OpeningAllocationInput, SaveAuxiliaryOpeningsInput,
        };
        let (database, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        sqlx::query("UPDATE companies SET enable_year = 2026, enable_month = 1 WHERE id = 'c'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO initial_balances (id, period_id, account_code, opening_debit, opening_credit) VALUES ('ib', 'jan', '1122', 50, 0)").execute(db.pool()).await.unwrap();
        save_openings(
            SaveAuxiliaryOpeningsInput {
                company_id: "c".into(),
                period_id: "jan".into(),
                account_code: "1122".into(),
                category_id: "cat".into(),
                allocations: vec![OpeningAllocationInput {
                    item_id: "item".into(),
                    opening_debit: 50.0,
                    opening_credit: 0.0,
                }],
            },
            "验收员",
            db.pool(),
        )
        .await
        .unwrap();
        let report = get_auxiliary_balance("cat".into(), "feb".into(), "c".into(), db.clone())
            .await
            .unwrap();
        assert_eq!(report.opening_period_id, "jan");
        assert_eq!(report.rows[0].beginning_debit, Some(120.0));
        assert_eq!(report.rows[0].ending_debit, Some(85.0));
        assert!(
            get_auxiliary_balance("cat".into(), "dec".into(), "c".into(), db.clone())
                .await
                .is_err()
        );
        db.pool().close().await;
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "removes auxiliary test data");
    }

    #[tokio::test]
    async fn auxiliary_openings_are_explicit_reconciled_atomic_scoped_and_locked() {
        use super::super::auxiliary_ledger::{
            save_openings, OpeningAllocationInput, SaveAuxiliaryOpeningsInput,
        };
        let (database, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(database);
        let db = app.state::<Database>();
        sqlx::query("INSERT INTO initial_balances (id, period_id, account_code, opening_debit, opening_credit) VALUES ('ib', 'dec', '1122', 50, 0)").execute(db.pool()).await.unwrap();
        let input = |amount, period: &str, item: &str| SaveAuxiliaryOpeningsInput {
            company_id: "c".into(),
            period_id: period.into(),
            account_code: "1122".into(),
            category_id: "cat".into(),
            allocations: vec![OpeningAllocationInput {
                item_id: item.into(),
                opening_debit: amount,
                opening_credit: 0.0,
            }],
        };
        let before = get_auxiliary_balance("cat".into(), "feb".into(), "c".into(), db.clone())
            .await
            .unwrap();
        assert_eq!(before.opening_issues.len(), 1);
        assert!(before
            .rows
            .iter()
            .all(|row| row.beginning_debit.is_none() && row.ending_debit.is_none()));
        let ledger = get_auxiliary_ledger(
            "item".into(),
            "c".into(),
            Some("feb".into()),
            None,
            None,
            None,
            db.clone(),
        )
        .await
        .unwrap();
        assert!(ledger.rows.iter().all(|row| row.balance.is_none()));
        assert!(
            save_openings(input(49.0, "dec", "item"), "验收员", db.pool())
                .await
                .is_err()
        );
        assert!(
            save_openings(input(50.0, "jan", "item"), "验收员", db.pool())
                .await
                .is_err()
        );
        assert!(
            save_openings(input(f64::INFINITY, "dec", "item"), "验收员", db.pool())
                .await
                .is_err()
        );
        assert!(
            save_openings(input(50.0, "dec", "inactive"), "验收员", db.pool())
                .await
                .is_err()
        );
        save_openings(input(50.0, "dec", "item"), "验收员", db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER reject_auxiliary_opening_insert BEFORE INSERT ON auxiliary_opening_allocations BEGIN SELECT RAISE(ABORT, 'forced opening failure'); END").execute(db.pool()).await.unwrap();
        assert!(
            save_openings(input(50.0, "dec", "item"), "验收员", db.pool())
                .await
                .is_err()
        );
        let preserved: f64 =
            sqlx::query_scalar("SELECT opening_debit FROM auxiliary_opening_allocations")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(preserved, 50.0);
        sqlx::query("DROP TRIGGER reject_auxiliary_opening_insert")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            save_openings(input(51.0, "dec", "item"), "验收员", db.pool())
                .await
                .is_err()
        );
        let context = super::super::auxiliary_ledger::get_auxiliary_opening_balances(
            "c".into(),
            "dec".into(),
            db.clone(),
        )
        .await
        .unwrap();
        assert_eq!(context.opening_period_id, "dec");
        assert_eq!(context.accounts[0].opening_debit, 50.0);
        assert!(!context.accounts[0].locked);
        assert_eq!(context.rows[0].opening_debit, 50.0);
        let after = get_auxiliary_balance("cat".into(), "feb".into(), "c".into(), db.clone())
            .await
            .unwrap();
        assert!(after.opening_issues.is_empty());
        let item = after
            .rows
            .iter()
            .find(|row| row.auxiliary_item_code == "C01")
            .unwrap();
        assert_eq!(item.beginning_debit, Some(320.0));
        assert_eq!(item.ending_debit, Some(285.0));
        let audit: String = sqlx::query_scalar(
            "SELECT operator FROM operation_audit_logs WHERE module_name = '辅助期初'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(audit, "验收员");
        sqlx::query("UPDATE accounting_periods SET initial_balances_finalized_at = datetime('now') WHERE id = 'dec'").execute(db.pool()).await.unwrap();
        let context = super::super::auxiliary_ledger::get_auxiliary_opening_balances(
            "c".into(),
            "dec".into(),
            db.clone(),
        )
        .await
        .unwrap();
        assert!(context.accounts[0].locked);
        assert!(
            super::super::auxiliary_ledger::get_auxiliary_opening_balances(
                "c".into(),
                "foreign".into(),
                db.clone()
            )
            .await
            .is_err()
        );
        assert!(
            save_openings(input(50.0, "dec", "item"), "验收员", db.pool())
                .await
                .is_err()
        );
        db.pool().close().await;
        drop(app);
        crate::test_support::remove_test_data_dir(&path, "removes auxiliary test data");
    }
}
