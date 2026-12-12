use super::{currency_valuation as policies, currency_valuation_sources as book};
use crate::db::Database;

pub(super) async fn database() -> (Database, std::path::PathBuf) {
    let path = std::env::temp_dir().join(format!("currency-valuation-{}", uuid::Uuid::new_v4()));
    let db = Database::new(path.clone()).await.unwrap();
    for sql in [
        "INSERT INTO companies(id,code,name,enable_year,enable_month) VALUES('a','VAL-A','累计原币验收',2026,11),('b','VAL-B','隔离账套',2026,11)",
        "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status,initial_balances_finalized_at) VALUES('opening','a',2026,11,'2026-11-01','2026-11-30','closed','confirmed'),('current','a',2026,12,'2026-12-01','2026-12-31','open',NULL),('foreign','b',2026,12,'2026-12-01','2026-12-31','open',NULL)",
        "INSERT INTO account_codes(company_id,code,name,account_type,normal_balance) VALUES('a','1002','银行存款','asset','debit'),('a','2001','借款','liability','credit'),('a','NEW','新外币账户','asset','debit')",
        "INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('cny','a','CNY','人民币',1,1),('usd','a','USD','美元',99,0)",
        "INSERT INTO account_balances(id,period_id,account_code,opening_debit,opening_credit,period_debit,period_credit,closing_debit,closing_credit) VALUES('opening-bank','opening','1002',71.25,0,14,0,85.25,0),('bank','current','1002',85.25,0,-3.5,7,74.75,0),('opening-loan','opening','2001',0,71.25,0,14,0,85.25),('loan','current','2001',0,85.25,7,-3.5,0,74.75)",
        "INSERT INTO initial_balances(id,period_id,account_code,opening_debit) VALUES('initial','opening','1002',71.25)",
        "INSERT INTO currency_opening_sets(id,company_id,period_id,account_code,base_currency_id,base_currency_balance,source,version,created_at,updated_at,updated_by) VALUES('fx','a','opening','1002','cny',0,'原账簿',1,'original','original','期初复核员')",
        "INSERT INTO currency_opening_lines(id,set_id,company_id,currency_id,original_balance,base_balance) VALUES('fx-usd','fx','a','usd',10,71.25)",
        "INSERT INTO currency_account_policies(id,company_id,period_id,account_code,classification,treatment,opening_mode,balance_start_period_id,source,version,created_at,updated_at,updated_by) VALUES('policy','a','opening','1002','monetary','profit_loss','registered','opening','资金合同',1,'original','original','政策复核员')",
        "INSERT INTO currency_closing_rates(id,company_id,period_id,currency_id,exchange_rate,rate_date,source,version,created_at,updated_at,updated_by) VALUES('quote','a','current','usd',7.2,'2026-12-31','期末报价',1,'original','original','报价复核员')",
        "INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES('word','a','J','记')",
    ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
    for (id, period, amount, original, direction, status, deleted) in [
        ("prior", "opening", 14.0, 2.0, "debit", "approved", 0),
        ("current", "current", 7.0, 1.0, "credit", "approved", 0),
        ("red", "current", -3.5, -0.5, "debit", "approved", 0),
        ("draft", "current", 700.0, 100.0, "debit", "draft", 0),
        ("deleted", "current", 700.0, 100.0, "debit", "approved", 1),
    ] {
        let date = if period == "opening" {
            "2026-11-10"
        } else {
            "2026-12-10"
        };
        let sequence = match id {
            "prior" => 1,
            "current" => 2,
            "red" => 3,
            "draft" => 4,
            _ => 5,
        };
        sqlx::query("INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,total_debit,total_credit,is_deleted) VALUES(?,'a',?,'word',?,?,?,?,?,?,?)").bind(id).bind(period).bind(format!("记-{id}")).bind(sequence).bind(date).bind(status).bind(amount).bind(amount).bind(deleted).execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO voucher_entries(id,voucher_id,line_num,account_code,account_name,direction,amount,currency_id,exchange_rate,original_amount) VALUES(?,?,1,'1002','银行存款',?,?,'usd',7,?)").bind(format!("e-{id}")).bind(id).bind(direction).bind(amount).bind(original).execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO voucher_entries(id,voucher_id,line_num,account_code,account_name,direction,amount) VALUES(?,?,2,'2001','借款',?,?)").bind(format!("other-{id}")).bind(id).bind(if direction=="debit"{"credit"}else{"debit"}).bind(amount).execute(db.pool()).await.unwrap();
    }
    (db, path)
}
pub(super) async fn cleanup(db: Database, path: std::path::PathBuf) {
    db.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove currency valuation fixture");
}
async fn source(db: &Database) -> book::ValuationContext {
    let mut c = db.pool().acquire().await.unwrap();
    book::read_sources(&mut c, "a", "current").await.unwrap()
}
async fn input(db: &Database, code: &str) -> policies::PolicyInput {
    let mut c = db.pool().acquire().await.unwrap();
    let context = policies::policy_context(&mut c, "a", "current")
        .await
        .unwrap();
    policies::PolicyInput {
        company_id: "a".into(),
        period_id: "current".into(),
        account_code: code.into(),
        classification: "monetary".into(),
        treatment: "profit_loss".into(),
        opening_mode: "registered".into(),
        balance_start_period_id: "opening".into(),
        source: "本期资金合同复核".into(),
        expected_policy: context
            .policies
            .iter()
            .find(|p| p.period_id == "current" && p.account_code == code)
            .cloned(),
        expected_effective: policies::effective(&context, code),
        expected_period: context.period.clone(),
        expected_start_period: context
            .periods
            .iter()
            .find(|p| p.id == "opening")
            .unwrap()
            .clone(),
        expected_account: context
            .accounts
            .iter()
            .find(|a| a.code == code)
            .unwrap()
            .clone(),
    }
}

#[tokio::test]
async fn valuation_reads_initial_and_cross_period_posted_originals_with_independent_carrying_amounts(
) {
    let (db, path) = database().await;
    let result = source(&db).await;
    let row = result
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(row.original_balance, Some(10.5));
    assert_eq!(row.base_balance, 74.75);
    assert_eq!(row.adjusted_balance, Some(75.6));
    assert_eq!(row.difference, Some(0.85));
    assert_eq!(row.status, "ready");
    assert_eq!(row.sources.len(), 4);
    assert!(result.issues.is_empty());
    assert_eq!(source(&db).await.fingerprint, result.fingerprint);
    if let Ok(file) = std::env::var("VALUATION_UI_FIXTURE_PATH") {
        let mut c = db.pool().acquire().await.unwrap();
        let policy = policies::policy_context(&mut c, "a", "current")
            .await
            .unwrap();
        drop(c);
        let path = std::path::Path::new(&file);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        sqlx::query(
            "UPDATE currency_opening_lines SET original_balance=10.123456 WHERE id='fx-usd'",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let precision = source(&db).await;
        let precise = precision
            .positions
            .iter()
            .find(|p| p.currency_id.as_deref() == Some("usd"))
            .unwrap();
        assert_eq!(precise.original_balance, Some(10.623456));
        assert_eq!(precise.adjusted_balance, Some(76.49));
        assert_eq!(precise.difference, Some(1.74));
        sqlx::query("UPDATE currency_opening_lines SET original_balance=10 WHERE id='fx-usd'")
            .execute(db.pool())
            .await
            .unwrap();
        std::fs::write(
            path,
            serde_json::to_vec_pretty(
                &serde_json::json!({"book":result,"precision_book":precision,"policies":policy}),
            )
            .unwrap(),
        )
        .unwrap();
    }
    sqlx::query("UPDATE vouchers SET status='reversed' WHERE id='prior'")
        .execute(db.pool())
        .await
        .unwrap();
    let next = source(&db).await;
    assert_ne!(result.fingerprint, next.fingerprint);
    assert_eq!(
        next.positions
            .iter()
            .find(|p| p.currency_id.as_deref() == Some("usd"))
            .unwrap()
            .original_balance,
        Some(10.5)
    );
    cleanup(db, path).await;
}
#[tokio::test]
async fn existing_exchange_check_uses_the_same_proven_cumulative_source_instead_of_a_generic_blocker(
) {
    use tauri::Manager;
    let (db, path) = database().await;
    let app = tauri::test::mock_app();
    app.manage(db);
    let rows = super::currencies::calculate_exchange_adjustment(
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].original_balance, 10.5);
    assert_eq!(rows[0].adjusted_balance, 75.6);
    assert_eq!(rows[0].difference, 0.85);
    app.state::<Database>().pool().close().await;
    drop(app);
    crate::test_support::remove_test_data_dir(&path, "remove exchange command fixture");
}
#[tokio::test]
async fn valuation_unknown_original_and_unattributed_local_entries_block_instead_of_inference() {
    let (db, path) = database().await;
    sqlx::query("UPDATE voucher_entries SET original_amount=NULL WHERE id='e-prior'")
        .execute(db.pool())
        .await
        .unwrap();
    let result = source(&db).await;
    let row = result
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(row.original_balance, None);
    assert_eq!(row.adjusted_balance, None);
    assert!(row.issues.iter().any(|i| i.contains("缺少原币")));
    sqlx::query(
        "UPDATE voucher_entries SET currency_id=NULL,exchange_rate=NULL WHERE id='e-prior'",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let result = source(&db).await;
    assert!(result
        .positions
        .iter()
        .any(|p| p.currency_id.is_none() && p.status == "blocked"));
    assert!(result
        .positions
        .iter()
        .filter(|p| p.account_code == "1002")
        .all(|p| p.status == "blocked"));
    cleanup(db, path).await;
}
#[tokio::test]
async fn valuation_nonmonetary_and_special_treatment_are_not_profit_loss_automation() {
    let (db, path) = database().await;
    sqlx::query("UPDATE currency_account_policies SET classification='historical_cost',treatment='none' WHERE id='policy'").execute(db.pool()).await.unwrap();
    let result = source(&db).await;
    let row = result
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(row.status, "excluded");
    assert_eq!(row.adjusted_balance, None);
    sqlx::query("UPDATE currency_account_policies SET classification='monetary',treatment='manual' WHERE id='policy'").execute(db.pool()).await.unwrap();
    let result = source(&db).await;
    let row = result
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(row.status, "manual");
    assert_eq!(row.difference, Some(0.85));
    cleanup(db, path).await;
}
#[tokio::test]
async fn valuation_source_fingerprints_cover_quotes_openings_and_posted_entries() {
    for sql in [
        "UPDATE currency_closing_rates SET exchange_rate=7.3 WHERE id='quote'",
        "UPDATE currency_opening_lines SET original_balance=11 WHERE id='fx-usd'",
        "UPDATE voucher_entries SET original_amount=3 WHERE id='e-prior'",
    ] {
        let (db, path) = database().await;
        let before = source(&db).await.fingerprint;
        sqlx::query(sql).execute(db.pool()).await.unwrap();
        assert_ne!(source(&db).await.fingerprint, before);
        cleanup(db, path).await;
    }
}
#[tokio::test]
async fn valuation_requires_actual_control_balance_and_period_quote() {
    for sql in [
        "UPDATE account_balances SET closing_debit=75 WHERE id='bank'",
        "DELETE FROM currency_closing_rates WHERE id='quote'",
        "UPDATE voucher_entries SET exchange_rate=8 WHERE id='e-prior'",
    ] {
        let (db, path) = database().await;
        sqlx::query(sql).execute(db.pool()).await.unwrap();
        let result = source(&db).await;
        assert_eq!(
            result
                .positions
                .iter()
                .find(|p| p.currency_id.as_deref() == Some("usd"))
                .unwrap()
                .status,
            "blocked"
        );
        cleanup(db, path).await;
    }
}
#[tokio::test]
async fn explicit_local_attributions_preserve_originals_and_change_only_carrying_sources() {
    let (db, path) = database().await;
    let tables: i64=sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('currency_entry_attributions','currency_entry_attribution_parts')").fetch_one(db.pool()).await.unwrap();
    assert_eq!(
        tables, 2,
        "versioned currency entry attributions are missing"
    );
    sqlx::query("UPDATE voucher_entries SET currency_id=NULL,original_amount=NULL,exchange_rate=NULL WHERE id='e-current'").execute(db.pool()).await.unwrap();
    let before = source(&db).await;
    let mut raw = serde_json::to_value(
        before
            .source
            .entries
            .iter()
            .find(|e| e.id == "e-current")
            .unwrap(),
    )
    .unwrap();
    for key in ["status", "is_deleted", "voucher_version", "voucher_number"] {
        raw.as_object_mut().unwrap().remove(key);
    }
    sqlx::query("INSERT INTO currency_entry_attributions(id,company_id,period_id,entry_id,entry_basis_json,source,version,created_at,updated_at,updated_by) VALUES('attr','a','current','e-current',?,'实际调汇明细',1,'now','now','复核员')").bind(raw.to_string()).execute(db.pool()).await.unwrap();
    sqlx::query("INSERT INTO currency_entry_attribution_parts(id,attribution_id,currency_id,base_amount) VALUES('part','attr','usd',7)").execute(db.pool()).await.unwrap();
    let after = source(&db).await;
    let row = after
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(
        (
            row.original_balance,
            row.base_balance,
            row.adjusted_balance,
            row.difference
        ),
        (Some(11.5), 74.75, Some(82.8), Some(8.05))
    );
    assert_eq!(row.status, "ready");
    assert!(row
        .sources
        .iter()
        .any(|s| s.kind == "carrying_adjustment" && s.original_amount == Some(0.0)));
    assert!(!row
        .sources
        .iter()
        .find(|s| s.kind == "carrying_adjustment")
        .unwrap()
        .original_amount
        .unwrap()
        .is_sign_negative());
    assert_ne!(before.fingerprint, after.fingerprint);
    assert!(after
        .source
        .entries
        .iter()
        .find(|e| e.id == "e-current")
        .unwrap()
        .currency_id
        .is_none());
    cleanup(db, path).await;
}
async fn attribution_input(db: &Database) -> super::currency_attributions::SaveInput {
    let context = source(db).await;
    super::currency_attributions::SaveInput {
        company_id: "a".into(),
        period_id: "current".into(),
        entry_id: "e-current".into(),
        source: "原调汇明细复核".into(),
        confirms_no_original_change: true,
        parts: vec![super::currency_attributions::PartInput {
            currency_id: "usd".into(),
            base_amount: 7.0,
        }],
        expected_definition: context
            .source
            .attributions
            .iter()
            .find(|d| d.header.period_id == "current" && d.header.entry_id == "e-current")
            .cloned(),
        expected_fingerprint: context.fingerprint,
    }
}
#[tokio::test]
async fn attribution_writes_require_explicit_reconciliation_and_reject_stale_source_versions() {
    use super::currency_attributions as at;
    let (db, path) = database().await;
    sqlx::query("UPDATE voucher_entries SET currency_id=NULL,original_amount=NULL,exchange_rate=NULL WHERE id='e-current'").execute(db.pool()).await.unwrap();
    let initial = source(&db).await;
    let input = attribution_input(&db).await;
    let mut wrong = input.clone();
    wrong.confirms_no_original_change = false;
    assert!(at::save(db.pool(), wrong, "复核员").await.is_err());
    let mut wrong = input.clone();
    wrong.parts[0].base_amount = 6.99;
    assert!(at::save(db.pool(), wrong, "复核员").await.is_err());
    let saved = at::save(db.pool(), input.clone(), "真实调整复核员")
        .await
        .unwrap();
    assert_eq!(saved.header.updated_by, "真实调整复核员");
    assert_eq!(saved.header.version, 1);
    assert!(at::save(db.pool(), input, "过期窗口").await.is_err());
    let current = source(&db).await;
    if let Ok(file) = std::env::var("ATTRIBUTION_UI_FIXTURE_PATH") {
        std::fs::write(
            file,
            serde_json::to_vec(&serde_json::json!({"before":initial,"after":current})).unwrap(),
        )
        .unwrap();
    }
    assert!(current
        .positions
        .iter()
        .any(|p| p.currency_id.as_deref() == Some("usd")
            && p.original_balance == Some(11.5)
            && p.status == "ready"));
    let row: Option<String> =
        sqlx::query_scalar("SELECT currency_id FROM voucher_entries WHERE id='e-current'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert!(row.is_none());
    at::remove(db.pool(), attribution_input(&db).await, "删除复核员")
        .await
        .unwrap();
    assert!(source(&db)
        .await
        .positions
        .iter()
        .any(|p| p.currency_id.is_none() && p.status == "blocked"));
    cleanup(db, path).await;
}
#[tokio::test]
async fn attribution_audit_failures_and_late_financial_mutations_roll_back_all_records() {
    use super::currency_attributions as at;
    for trigger in [
        "CREATE TRIGGER attribution_failure BEFORE INSERT ON operation_audit_logs WHEN NEW.module_name='本币调整归属' BEGIN SELECT RAISE(ABORT,'audit failure'); END",
        "CREATE TRIGGER attribution_failure AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='本币调整归属' BEGIN UPDATE currency_closing_rates SET exchange_rate=8 WHERE id='quote'; END",
        "CREATE TRIGGER attribution_failure AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='本币调整归属' BEGIN UPDATE currency_entry_attribution_parts SET base_amount=8; END",
    ] {
        let (db,path)=database().await;
        sqlx::query("UPDATE voucher_entries SET currency_id=NULL,original_amount=NULL,exchange_rate=NULL WHERE id='e-current'").execute(db.pool()).await.unwrap();
        let input=attribution_input(&db).await;
        sqlx::query(trigger).execute(db.pool()).await.unwrap();
        assert!(at::save(db.pool(),input,"复核员").await.is_err());
        let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM currency_entry_attributions").fetch_one(db.pool()).await.unwrap();assert_eq!(count,0);
        let rate:f64=sqlx::query_scalar("SELECT exchange_rate FROM currency_closing_rates WHERE id='quote'").fetch_one(db.pool()).await.unwrap();assert_eq!(rate,7.2);
        cleanup(db,path).await;
    }
}
#[tokio::test]
async fn attributed_vouchers_block_unapproval_and_red_reversals_inherit_negative_currency_parts() {
    use super::{
        auth::{initialize_admin, login, InitializeAdminInput, LoginRequest},
        currency_attributions as at, vouchers,
    };
    use tauri::Manager;
    let (db, path) = database().await;
    sqlx::query("UPDATE voucher_entries SET currency_id=NULL,original_amount=NULL,exchange_rate=NULL WHERE id='e-current'").execute(db.pool()).await.unwrap();
    at::save(db.pool(), attribution_input(&db).await, "归属复核员")
        .await
        .unwrap();
    let app = tauri::test::mock_app();
    app.manage(db);
    let state = app.state::<Database>();
    let password = uuid::Uuid::new_v4().to_string();
    initialize_admin(
        InitializeAdminInput {
            username: "attribution-reviewer".into(),
            real_name: "归属复核员".into(),
            password: password.clone(),
        },
        state.clone(),
    )
    .await
    .unwrap();
    let session = login(
        LoginRequest {
            username: "attribution-reviewer".into(),
            password,
        },
        state.clone(),
    )
    .await
    .unwrap();
    let token = session.token.unwrap();
    assert!(
        vouchers::reverse_approve_voucher(
            "current".into(),
            "a".into(),
            token.clone(),
            state.clone()
        )
        .await
        .is_err(),
        "must remove active attribution before unapproving its voucher"
    );
    assert!(vouchers::batch_reverse_approve_vouchers(
        vec!["current".into()],
        "a".into(),
        token.clone(),
        state.clone()
    )
    .await
    .is_err());
    let red = vouchers::reverse_voucher("current".into(), "a".into(), token, state.clone())
        .await
        .unwrap();
    let result = source(&state).await;
    let entry = result
        .source
        .entries
        .iter()
        .find(|e| e.voucher_id == red.id && e.account_code == "1002")
        .unwrap();
    let definition = at::effective(&result.source, &entry.id)
        .expect("red reversal must inherit explicit currency ownership");
    assert_eq!(definition.parts[0].base_amount, -7.0);
    let usd = result
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(usd.original_balance, Some(11.5));
    assert_eq!(usd.base_balance, 81.75);
    assert_eq!(usd.status, "ready");
    state.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove attributed voucher fixture");
}
#[tokio::test]
async fn one_local_entry_can_be_split_into_multiple_currencies_with_exact_signed_cents() {
    use super::currency_attributions as at;
    let (db, path) = database().await;
    for sql in ["UPDATE voucher_entries SET currency_id=NULL,original_amount=NULL,exchange_rate=NULL WHERE id='e-current'","INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('eur','a','EUR','欧元',8,0)","INSERT INTO currency_closing_rates(id,company_id,period_id,currency_id,exchange_rate,rate_date,source,version,created_at,updated_at,updated_by) VALUES('q-eur','a','current','eur',8,'2026-12-31','实际报价',1,'now','now','复核员')"]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
    let mut input = attribution_input(&db).await;
    input.parts = vec![
        at::PartInput {
            currency_id: "usd".into(),
            base_amount: 3.0,
        },
        at::PartInput {
            currency_id: "eur".into(),
            base_amount: 4.0,
        },
    ];
    let saved = at::save(db.pool(), input, "复核员").await.unwrap();
    assert_eq!(saved.parts.len(), 2);
    let context = source(&db).await;
    let eur = context
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("eur"))
        .unwrap();
    assert_eq!((eur.original_balance, eur.base_balance), (Some(0.0), -4.0));
    cleanup(db, path).await;
}
#[tokio::test]
async fn concurrent_attribution_writers_and_effective_period_overrides_keep_prior_definitions() {
    use super::currency_attributions as at;
    let (db, path) = database().await;
    sqlx::query("UPDATE voucher_entries SET currency_id=NULL,original_amount=NULL,exchange_rate=NULL WHERE id='e-current'").execute(db.pool()).await.unwrap();
    let input = attribution_input(&db).await;
    let (a, b) = tokio::join!(
        at::save(db.pool(), input.clone(), "甲复核员"),
        at::save(db.pool(), input, "乙复核员")
    );
    assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
    let prior = source(&db).await.source.attributions[0].clone();
    for sql in ["UPDATE accounting_periods SET status='closed' WHERE id='current'","INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('next','a',2027,1,'2027-01-01','2027-01-31')","INSERT INTO account_balances(id,period_id,account_code,opening_debit,closing_debit) VALUES('next-bank','next','1002',74.75,74.75)","INSERT INTO currency_closing_rates(id,company_id,period_id,currency_id,exchange_rate,rate_date,source,version,created_at,updated_at,updated_by) VALUES('next-quote','a','next','usd',7.3,'2027-01-31','期末报价',1,'now','now','复核员')"]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
    let mut c = db.pool().acquire().await.unwrap();
    let next = book::read_sources(&mut c, "a", "next").await.unwrap();
    drop(c);
    assert_eq!(
        at::effective(&next.source, "e-current").unwrap().header.id,
        prior.header.id
    );
    let override_input = at::SaveInput {
        company_id: "a".into(),
        period_id: "next".into(),
        entry_id: "e-current".into(),
        source: "下一期独立复核".into(),
        confirms_no_original_change: true,
        parts: vec![at::PartInput {
            currency_id: "usd".into(),
            base_amount: 7.0,
        }],
        expected_definition: None,
        expected_fingerprint: next.fingerprint,
    };
    let saved = at::save(db.pool(), override_input, "下一期复核员")
        .await
        .unwrap();
    assert_eq!(saved.header.version, 1);
    assert_eq!(
        at::effective(&source(&db).await.source, "e-current")
            .unwrap()
            .header
            .source,
        prior.header.source
    );
    let mut c = db.pool().acquire().await.unwrap();
    let next = book::read_sources(&mut c, "a", "next").await.unwrap();
    drop(c);
    at::remove(
        db.pool(),
        at::SaveInput {
            company_id: "a".into(),
            period_id: "next".into(),
            entry_id: "e-current".into(),
            source: saved.header.source.clone(),
            confirms_no_original_change: true,
            parts: vec![],
            expected_definition: Some(saved),
            expected_fingerprint: next.fingerprint,
        },
        "删除复核员",
    )
    .await
    .unwrap();
    let stale = attribution_input(&db).await;
    assert!(at::save(db.pool(), stale, "闭账复核员").await.is_err());
    cleanup(db, path).await;
}
#[tokio::test]
async fn prior_closed_adjustment_attribution_only_applies_from_its_open_confirmation_period() {
    use super::currency_attributions as at;
    let (db, path) = database().await;
    sqlx::query("UPDATE voucher_entries SET currency_id=NULL,original_amount=NULL,exchange_rate=NULL WHERE id='e-prior'").execute(db.pool()).await.unwrap();
    let mut input = attribution_input(&db).await;
    input.entry_id = "e-prior".into();
    input.parts[0].base_amount = 14.0;
    at::save(db.pool(), input, "旧分录复核员").await.unwrap();
    let mut c = db.pool().acquire().await.unwrap();
    let old = book::read_sources(&mut c, "a", "opening").await.unwrap();
    drop(c);
    assert!(at::effective(&old.source, "e-prior").is_none());
    assert!(old
        .positions
        .iter()
        .any(|r| r.currency_id.is_none() && r.status == "blocked"));
    assert!(source(&db)
        .await
        .positions
        .iter()
        .any(|r| r.currency_id.as_deref() == Some("usd") && r.original_balance == Some(8.5)));
    cleanup(db, path).await;
}
#[tokio::test]
async fn attribution_commands_require_actual_session_identity_and_keep_used_currency_identity() {
    use super::{
        auth::{initialize_admin, login, InitializeAdminInput, LoginRequest},
        currencies, currency_attributions as at, currency_settings,
    };
    use tauri::Manager;
    let (db, path) = database().await;
    sqlx::query("UPDATE voucher_entries SET currency_id=NULL,original_amount=NULL,exchange_rate=NULL WHERE id='e-current'").execute(db.pool()).await.unwrap();
    let app = tauri::test::mock_app();
    app.manage(db);
    let state = app.state::<Database>();
    let password = uuid::Uuid::new_v4().to_string();
    initialize_admin(
        InitializeAdminInput {
            username: "adjustment-reviewer".into(),
            real_name: "调整审计员".into(),
            password: password.clone(),
        },
        state.clone(),
    )
    .await
    .unwrap();
    let token = login(
        LoginRequest {
            username: "adjustment-reviewer".into(),
            password,
        },
        state.clone(),
    )
    .await
    .unwrap()
    .token
    .unwrap();
    assert!(at::save_currency_entry_attribution(
        attribution_input(&state).await,
        "forged".into(),
        state.clone()
    )
    .await
    .is_err());
    sqlx::query("INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('eur','a','EUR','欧元',8,0)").execute(state.pool()).await.unwrap();
    let mut input = attribution_input(&state).await;
    input.parts[0].currency_id = "eur".into();
    let saved = at::save_currency_entry_attribution(input, token.clone(), state.clone())
        .await
        .unwrap();
    assert_eq!(saved.header.updated_by, "调整审计员 (adjustment-reviewer)");
    let currency: currencies::Currency = sqlx::query_as("SELECT * FROM currencies WHERE id='eur'")
        .fetch_one(state.pool())
        .await
        .unwrap();
    assert!(
        currency_settings::remove_definition(state.pool(), "eur", "a", &currency, "复核员")
            .await
            .is_err()
    );
    at::delete_currency_entry_attribution(attribution_input(&state).await, token, state.clone())
        .await
        .unwrap();
    state.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove attribution session fixture");
}
#[tokio::test]
async fn deleting_a_company_removes_its_attribution_children_without_touching_other_companies() {
    use tauri::Manager;
    let (db, path) = database().await;
    sqlx::query("UPDATE voucher_entries SET currency_id=NULL,original_amount=NULL,exchange_rate=NULL WHERE id='e-current'").execute(db.pool()).await.unwrap();
    super::currency_attributions::save(db.pool(), attribution_input(&db).await, "复核员")
        .await
        .unwrap();
    let app = tauri::test::mock_app();
    app.manage(db);
    let state = app.state::<Database>();
    super::companies::permanent_delete_company("a".into(), state.clone())
        .await
        .unwrap();
    let remaining: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM currency_entry_attribution_parts")
            .fetch_one(state.pool())
            .await
            .unwrap();
    assert_eq!(remaining, 0);
    let other: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM companies WHERE id='b'")
        .fetch_one(state.pool())
        .await
        .unwrap();
    assert_eq!(other, 1);
    state.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove attribution company deletion fixture");
}
#[tokio::test]
async fn red_adjustments_reject_unposted_deleted_and_late_reversed_originals_without_new_postings()
{
    use super::{
        auth::{initialize_admin, login, InitializeAdminInput, LoginRequest},
        vouchers,
    };
    use tauri::Manager;
    let mut results = Vec::new();
    for case in ["error", "deleted", "late_reversal"] {
        let (db, path) = database().await;
        let app = tauri::test::mock_app();
        app.manage(db);
        let state = app.state::<Database>();
        let password = uuid::Uuid::new_v4().to_string();
        initialize_admin(
            InitializeAdminInput {
                username: "red-reviewer".into(),
                real_name: "红冲复核员".into(),
                password: password.clone(),
            },
            state.clone(),
        )
        .await
        .unwrap();
        let token = login(
            LoginRequest {
                username: "red-reviewer".into(),
                password,
            },
            state.clone(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        let sql=match case{"error"=>"UPDATE vouchers SET status='error' WHERE id='current'","deleted"=>"UPDATE vouchers SET is_deleted=1 WHERE id='current'",_=>"CREATE TRIGGER late_reversal BEFORE INSERT ON vouchers WHEN NEW.reversal_of_id='current' BEGIN UPDATE vouchers SET status='reversed' WHERE id='current'; END"};
        sqlx::query(sql).execute(state.pool()).await.unwrap();
        let rejected =
            vouchers::reverse_voucher("current".into(), "a".into(), token, state.clone())
                .await
                .is_err();
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM vouchers WHERE reversal_of_id='current'")
                .fetch_one(state.pool())
                .await
                .unwrap();
        results.push((case, rejected, count));
        state.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "remove red state guard fixture");
    }
    assert!(
        results
            .iter()
            .all(|(_, rejected, count)| *rejected && *count == 0),
        "invalid or changed originals must never create new posted reversals: {results:?}"
    );
}
#[tokio::test]
async fn concurrent_red_requests_cannot_post_the_same_original_more_than_once() {
    use super::{
        auth::{initialize_admin, login, InitializeAdminInput, LoginRequest},
        vouchers,
    };
    use tauri::Manager;
    let (db, path) = database().await;
    let app = tauri::test::mock_app();
    app.manage(db);
    let state = app.state::<Database>();
    let password = uuid::Uuid::new_v4().to_string();
    initialize_admin(
        InitializeAdminInput {
            username: "red-concurrent".into(),
            real_name: "红冲复核员".into(),
            password: password.clone(),
        },
        state.clone(),
    )
    .await
    .unwrap();
    let token = login(
        LoginRequest {
            username: "red-concurrent".into(),
            password,
        },
        state.clone(),
    )
    .await
    .unwrap()
    .token
    .unwrap();
    let (a, b) = tokio::join!(
        vouchers::reverse_voucher("current".into(), "a".into(), token.clone(), state.clone()),
        vouchers::reverse_voucher("current".into(), "a".into(), token, state.clone())
    );
    assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM vouchers WHERE reversal_of_id='current'")
            .fetch_one(state.pool())
            .await
            .unwrap();
    assert_eq!(count, 1);
    let usd = source(&state)
        .await
        .positions
        .into_iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(
        (usd.original_balance, usd.base_balance),
        (Some(11.5), 81.75)
    );
    state.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove concurrent red fixture");
}
#[tokio::test]
async fn valuation_rejects_damaged_posted_dates_and_quote_definitions() {
    for sql in [
        "UPDATE vouchers SET voucher_date='2026-12-10T00:00' WHERE id='current'",
        "UPDATE currency_closing_rates SET rate_date='2026-12-10T00:00' WHERE id='quote'",
        "UPDATE currency_closing_rates SET rate_date='2026-11-30' WHERE id='quote'",
        "UPDATE currency_closing_rates SET version=9007199254740992 WHERE id='quote'",
        "UPDATE currency_closing_rates SET source='' WHERE id='quote'",
        "UPDATE currency_closing_rates SET exchange_rate=1000001 WHERE id='quote'",
    ] {
        let (db, path) = database().await;
        sqlx::query(sql).execute(db.pool()).await.unwrap();
        let mut connection = db.pool().acquire().await.unwrap();
        assert!(
            book::read_sources(&mut connection, "a", "current")
                .await
                .is_err(),
            "damaged source must not be accepted: {sql}"
        );
        drop(connection);
        cleanup(db, path).await;
    }
}
pub(super) async fn joint_database() -> (Database, std::path::PathBuf) {
    use super::currency_dimensions::{self as dimensions, CellInput, SaveInput, Selection};
    let (db, path) = database().await;
    for sql in [
        "UPDATE accounting_periods SET status='open' WHERE id='opening'",
        "UPDATE account_codes SET has_auxiliary=1 WHERE company_id='a' AND code='1002'",
        "INSERT INTO auxiliary_categories(id,company_id,code,name) VALUES('customer','a','CUS','客户'),('project','a','PRJ','项目')",
        "INSERT INTO auxiliary_items(id,company_id,category_id,code,name) VALUES('ca','a','customer','C1','客户甲'),('cb','a','customer','C2','客户乙'),('pa','a','project','P1','项目甲'),('pb','a','project','P2','项目乙')",
        "INSERT INTO account_auxiliary_links(id,company_id,account_code,auxiliary_category_id,is_required) VALUES('l1','a','1002','customer',1),('l2','a','1002','project',1)",
        "INSERT INTO auxiliary_opening_sets(id,company_id,period_id,account_code,category_id,updated_by) VALUES('aux-customer','a','opening','1002','customer','原登记人'),('aux-project','a','opening','1002','project','原登记人')",
        "INSERT INTO auxiliary_opening_allocations(id,set_id,company_id,item_id,opening_debit) VALUES('aca','aux-customer','a','ca',28.5),('acb','aux-customer','a','cb',42.75),('apa','aux-project','a','pa',28.5),('apb','aux-project','a','pb',42.75)",
    ] {
        sqlx::query(sql).execute(db.pool()).await.unwrap();
    }
    let mut connection = db.pool().acquire().await.unwrap();
    let context = dimensions::read_on(&mut connection, "a", "opening", "1002")
        .await
        .unwrap();
    drop(connection);
    let selections = |customer: &str, project: &str| {
        vec![
            Selection {
                auxiliary_category_id: "customer".into(),
                auxiliary_item_id: customer.into(),
            },
            Selection {
                auxiliary_category_id: "project".into(),
                auxiliary_item_id: project.into(),
            },
        ]
    };
    dimensions::save(
        db.pool(),
        SaveInput {
            company_id: "a".into(),
            period_id: "opening".into(),
            account_code: "1002".into(),
            source_note: "联合原币期初核对".into(),
            zero_currencies: vec!["cny".into()],
            cells: vec![
                CellInput {
                    currency_id: "usd".into(),
                    original_balance: 4.0,
                    base_balance: 28.5,
                    auxiliary_items: selections("ca", "pa"),
                },
                CellInput {
                    currency_id: "usd".into(),
                    original_balance: 6.0,
                    base_balance: 42.75,
                    auxiliary_items: selections("cb", "pb"),
                },
            ],
            expected_source: context.source,
            expected_items: context.items,
            expected_definition: context.definition,
            expected_finalized_at: context.finalized_at,
        },
        "实际分配复核员",
    )
    .await
    .unwrap();
    sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='opening'")
        .execute(db.pool())
        .await
        .unwrap();
    for (entry, customer, project) in [
        ("e-prior", "ca", "pa"),
        ("e-current", "cb", "pb"),
        ("e-red", "ca", "pa"),
    ] {
        for (category, item) in [("customer", customer), ("project", project)] {
            sqlx::query("INSERT INTO voucher_entry_auxiliaries(id,entry_id,auxiliary_category_id,auxiliary_item_id) VALUES(?,?,?,?)")
                .bind(uuid::Uuid::new_v4().to_string()).bind(entry).bind(category).bind(item)
                .execute(db.pool()).await.unwrap();
        }
    }
    (db, path)
}
#[tokio::test]
async fn valuation_accumulates_real_joint_auxiliary_openings_and_posted_combinations_once() {
    let (db, path) = joint_database().await;
    let result = source(&db).await;
    let rows: Vec<_> = result
        .positions
        .iter()
        .filter(|r| r.currency_id.as_deref() == Some("usd"))
        .collect();
    assert_eq!(rows.len(), 2);
    let a = rows
        .iter()
        .find(|r| {
            r.auxiliary_items
                .iter()
                .any(|i| i.auxiliary_item_id == "ca")
        })
        .unwrap();
    let b = rows
        .iter()
        .find(|r| {
            r.auxiliary_items
                .iter()
                .any(|i| i.auxiliary_item_id == "cb")
        })
        .unwrap();
    assert_eq!(
        (
            a.original_balance,
            a.base_balance,
            a.adjusted_balance,
            a.difference
        ),
        (Some(5.5), 39.0, Some(39.6), Some(0.6))
    );
    assert_eq!(
        (
            b.original_balance,
            b.base_balance,
            b.adjusted_balance,
            b.difference
        ),
        (Some(5.0), 35.75, Some(36.0), Some(0.25))
    );
    assert!(rows.iter().all(|r| r.status == "ready"));
    assert!(result
        .positions
        .iter()
        .any(|r| r.currency_id.as_deref() == Some("cny") && r.status == "base"));
    sqlx::query("INSERT INTO account_codes(company_id,code,name,account_type,normal_balance) VALUES('a','6603','汇兑损益','expense','debit')").execute(db.pool()).await.unwrap();
    let mut connection = db.pool().acquire().await.unwrap();
    let book = book::read_sources(&mut connection, "a", "current")
        .await
        .unwrap();
    let word = sqlx::query_as("SELECT * FROM voucher_words WHERE id='word'")
        .fetch_one(&mut *connection)
        .await
        .unwrap();
    let plan = super::currency_revaluation::read_preview(
        &mut connection,
        super::currency_revaluation::PreviewInput {
            company_id: "a".into(),
            period_id: "current".into(),
            expected_fingerprint: book.fingerprint,
            expected_word: word,
            voucher_date: "2026-12-31".into(),
            offset_account_code: "6603".into(),
            offset_auxiliary_items: vec![],
            source: "联合辅助组合逐笔调汇核对".into(),
            acknowledge_manual: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(plan.total_debit, 0.85);
    assert_eq!(plan.lines.len(), 4);
    assert_eq!(plan.positions.len(), 2);
    assert!(plan
        .lines
        .iter()
        .filter(|l| l.role == "carrying")
        .all(|l| l.auxiliary_items.len() == 2 && l.original_quantity_change == Some(0.0)));
    assert!(plan.positions.iter().any(|p| p
        .auxiliary_items
        .iter()
        .any(|a| a.auxiliary_item_id == "ca")
        && p.difference == 0.6));
    assert!(plan.positions.iter().any(|p| p
        .auxiliary_items
        .iter()
        .any(|a| a.auxiliary_item_id == "cb")
        && p.difference == 0.25));
    drop(connection);
    sqlx::query("DELETE FROM voucher_entry_auxiliaries WHERE entry_id='e-prior' AND auxiliary_category_id='project'")
        .execute(db.pool()).await.unwrap();
    assert!(source(&db)
        .await
        .positions
        .iter()
        .any(|r| r.status == "blocked" && r.issues.iter().any(|i| i.contains("必填辅助"))));
    cleanup(db, path).await;
}
#[tokio::test]
async fn policy_registration_versions_current_period_without_rewriting_prior_closed_definition() {
    let (db, path) = database().await;
    let i = input(&db, "1002").await;
    let saved = policies::save_policy(db.pool(), i.clone(), "实际复核员")
        .await
        .unwrap();
    assert_eq!(saved.version, 1);
    assert_eq!(saved.updated_by, "实际复核员");
    assert!(policies::save_policy(db.pool(), i, "旧窗口").await.is_err());
    let prior: String =
        sqlx::query_scalar("SELECT source FROM currency_account_policies WHERE id='policy'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(prior, "资金合同");
    policies::delete_policy(db.pool(), input(&db, "1002").await, "实际复核员")
        .await
        .unwrap();
    assert_eq!(
        source(&db)
            .await
            .positions
            .iter()
            .find(|p| p.currency_id.as_deref() == Some("usd"))
            .unwrap()
            .policy
            .as_ref()
            .unwrap()
            .id,
        "policy"
    );
    cleanup(db, path).await;
}
#[tokio::test]
async fn policy_audit_failure_or_late_context_mutation_rolls_back_every_row() {
    for body in [
        "SELECT RAISE(ABORT,'audit unavailable');",
        "UPDATE currency_account_policies SET treatment='manual' WHERE period_id='current';",
        "UPDATE account_codes SET is_enabled=0 WHERE code='1002' AND company_id='a';",
        "UPDATE accounting_periods SET status='closed' WHERE id='current';",
    ] {
        let (db, path) = database().await;
        let i = input(&db, "1002").await;
        sqlx::query(&format!("CREATE TRIGGER corrupt_policy AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='外币项目口径' BEGIN {body} END")).execute(db.pool()).await.unwrap();
        assert!(policies::save_policy(db.pool(), i, "复核员").await.is_err());
        let n: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM currency_account_policies WHERE period_id='current'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(n, 0);
        cleanup(db, path).await;
    }
}
#[tokio::test]
async fn zero_inception_requires_no_prior_history_and_is_rechecked_after_new_history() {
    let (db, path) = database().await;
    let mut i = input(&db, "NEW").await;
    i.opening_mode = "zero_inception".into();
    i.balance_start_period_id = "current".into();
    i.expected_start_period = i.expected_period.clone();
    policies::save_policy(db.pool(), i, "复核员").await.unwrap();
    let mut invalid = input(&db, "1002").await;
    invalid.opening_mode = "zero_inception".into();
    invalid.balance_start_period_id = "current".into();
    invalid.expected_start_period = invalid.expected_period.clone();
    assert!(policies::save_policy(db.pool(), invalid, "复核员")
        .await
        .is_err());
    sqlx::query("UPDATE voucher_entries SET account_code='NEW' WHERE id='e-prior'")
        .execute(db.pool())
        .await
        .unwrap();
    let result = source(&db).await;
    assert!(result
        .positions
        .iter()
        .filter(|p| p.account_code == "NEW")
        .all(|p| p.status == "blocked"));
    cleanup(db, path).await;
}
#[tokio::test]
async fn policy_concurrent_writers_preserve_one_original_and_history() {
    let (db, path) = database().await;
    let i = input(&db, "1002").await;
    let (a, b) = tokio::join!(
        policies::save_policy(db.pool(), i.clone(), "甲"),
        policies::save_policy(db.pool(), i, "乙")
    );
    assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
    cleanup(db, path).await;
}
#[tokio::test]
async fn actual_policy_commands_use_authenticated_session_identity_and_reject_forged_tokens() {
    use super::auth::{initialize_admin, login, InitializeAdminInput, LoginRequest};
    use tauri::Manager;
    let (db, path) = database().await;
    let app = tauri::test::mock_app();
    app.manage(db);
    let state = app.state::<Database>();
    let password = uuid::Uuid::new_v4().to_string();
    initialize_admin(
        InitializeAdminInput {
            username: "valuation-reviewer".into(),
            real_name: "外币项目复核员".into(),
            password: password.clone(),
        },
        state.clone(),
    )
    .await
    .unwrap();
    let token = login(
        LoginRequest {
            username: "valuation-reviewer".into(),
            password,
        },
        state.clone(),
    )
    .await
    .unwrap()
    .token
    .unwrap();
    assert!(policies::save_currency_account_policy(
        input(&state, "1002").await,
        "invalid".into(),
        state.clone()
    )
    .await
    .is_err());
    let saved = policies::save_currency_account_policy(
        input(&state, "1002").await,
        token.clone(),
        state.clone(),
    )
    .await
    .unwrap();
    assert_eq!(saved.updated_by, "外币项目复核员 (valuation-reviewer)");
    assert!(policies::delete_currency_account_policy(
        input(&state, "1002").await,
        "invalid".into(),
        state.clone()
    )
    .await
    .is_err());
    policies::delete_currency_account_policy(input(&state, "1002").await, token, state.clone())
        .await
        .unwrap();
    let actors: Vec<String> = sqlx::query_scalar(
        "SELECT operator FROM operation_audit_logs WHERE module_name='外币项目口径'",
    )
    .fetch_all(state.pool())
    .await
    .unwrap();
    assert_eq!(actors.len(), 2);
    assert!(actors
        .iter()
        .all(|a| a == "外币项目复核员 (valuation-reviewer)"));
    state.pool().close().await;
    drop(state);
    drop(app);
    crate::test_support::remove_test_data_dir(&path, "remove policy session fixture");
}
#[tokio::test]
async fn valuation_credit_side_uses_signed_originals_and_independent_negative_carrying_values() {
    let (db, path) = database().await;
    for sql in ["UPDATE currency_opening_lines SET original_balance=-10,base_balance=-71.25 WHERE id='fx-usd'","UPDATE initial_balances SET opening_debit=0,opening_credit=71.25 WHERE id='initial'","UPDATE account_balances SET opening_credit=opening_debit,opening_debit=0,closing_credit=closing_debit,closing_debit=0 WHERE account_code='1002'","UPDATE voucher_entries SET direction=CASE direction WHEN 'debit' THEN 'credit' ELSE 'debit' END"]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
    let result = source(&db).await;
    let row = result
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(row.original_balance, Some(-10.5));
    assert_eq!(row.base_balance, -74.75);
    assert_eq!(row.adjusted_balance, Some(-75.6));
    assert_eq!(row.difference, Some(-0.85));
    assert_eq!(row.status, "ready");
    cleanup(db, path).await;
}
