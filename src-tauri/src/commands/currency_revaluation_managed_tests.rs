use super::{
    currency_revaluation as plan, currency_revaluation_batches as managed,
    currency_revaluation_tests::input,
    currency_valuation_sources as book,
    currency_valuation_tests::{cleanup, database},
    vouchers,
};
use crate::db::Database;
use tauri::Manager;

async fn fixture() -> (
    tauri::App<tauri::test::MockRuntime>,
    Database,
    std::path::PathBuf,
    String,
) {
    let (db, path) = database().await;
    let (app, token) = actor(&db).await;
    (app, db, path, token)
}
pub(super) async fn actor(db: &Database) -> (tauri::App<tauri::test::MockRuntime>, String) {
    let secret = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO users(id,username,password_hash,real_name,role) VALUES('reval-user','reval-reviewer',?,'实际调汇复核人','admin')").bind(bcrypt::hash(&secret,4).unwrap()).execute(db.pool()).await.unwrap();
    let app = tauri::test::mock_app();
    app.manage(db.clone());
    let token = super::auth::login(
        super::auth::LoginRequest {
            username: "reval-reviewer".into(),
            password: secret,
        },
        app.state::<Database>(),
    )
    .await
    .unwrap()
    .token
    .unwrap();
    (app, token)
}
async fn request(db: &Database) -> managed::CreateInput {
    let i = input(db).await;
    let mut c = db.pool().acquire().await.unwrap();
    managed::CreateInput {
        company_id: "a".into(),
        period_id: "current".into(),
        expected_preview: plan::read_preview(&mut c, i).await.unwrap(),
    }
}
async fn detail(db: &Database, id: &str) -> managed::Detail {
    let mut c = db.pool().acquire().await.unwrap();
    managed::detail_on(&mut c, "a", id).await.unwrap()
}
async fn balances(db: &Database) -> serde_json::Value {
    let rows: Vec<crate::db::AccountBalance> =
        sqlx::query_as("SELECT * FROM account_balances ORDER BY id")
            .fetch_all(db.pool())
            .await
            .unwrap();
    serde_json::to_value(rows).unwrap()
}
async fn current(db: &Database) -> book::ValuationContext {
    let mut c = db.pool().acquire().await.unwrap();
    book::read_sources(&mut c, "a", "current").await.unwrap()
}
#[tokio::test]
async fn managed_revaluation_detail_keeps_owned_current_names_when_quotes_fail() {
    let (db, path) = database().await;
    let d = managed::create_draft(db.pool(), request(&db).await, "创建人")
        .await
        .unwrap();
    sqlx::query("INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('other-usd','b','USD','其他账套美元',7,0)").execute(db.pool()).await.unwrap();
    sqlx::query("UPDATE currencies SET name='美元当前名称' WHERE id='usd'")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE currency_closing_rates SET exchange_rate=1000001 WHERE id='quote'")
        .execute(db.pool())
        .await
        .unwrap();
    let actual = detail(&db, &d.batch.id).await;
    let raw = serde_json::to_value(&actual).unwrap();
    assert_eq!(raw["references"]["currencies"][0]["code"], "USD");
    assert_eq!(raw["references"]["currencies"][0]["name"], "美元当前名称");
    assert_eq!(raw["references"]["currencies"].as_array().unwrap().len(), 1);
    assert_eq!(actual.batch.preview_json, d.batch.preview_json);
    assert_eq!(actual.batch.voucher_basis_json, d.batch.voucher_basis_json);
    let mut c = db.pool().acquire().await.unwrap();
    assert!(managed::context_on(&mut c, "a", "current")
        .await
        .unwrap()
        .book
        .is_none());
    assert!(managed::detail_on(&mut c, "b", &d.batch.id).await.is_err());
    drop(c);
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_history_survives_a_damaged_voucher_scope() {
    let (db, path) = database().await;
    let d = managed::create_draft(db.pool(), request(&db).await, "创建人")
        .await
        .unwrap();
    sqlx::query("UPDATE vouchers SET company_id='b',period_id='foreign' WHERE id=?")
        .bind(&d.batch.voucher_id)
        .execute(db.pool())
        .await
        .unwrap();
    let mut c = db.pool().acquire().await.unwrap();
    let context = managed::context_on(&mut c, "a", "current").await.unwrap();
    assert_eq!(context.batches.len(), 1);
    assert!(context.batches[0].integrity_error.is_some());
    assert_eq!(context.batches[0].voucher_number, "关联异常");
    drop(c);
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_money_undo_survives_invalid_quote_but_not_future_close() {
    let (app, db, path, token) = fixture().await;
    let d = managed::create_draft(db.pool(), request(&db).await, "创建人")
        .await
        .unwrap();
    vouchers::approve_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    sqlx::query("UPDATE currency_closing_rates SET exchange_rate=1000001 WHERE company_id='a'")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES('next','a',2027,1,'2027-01-01','2027-01-31','closed')").execute(db.pool()).await.unwrap();
    let before = balances(&db).await;
    for red in [false, true] {
        let result = if red {
            vouchers::reverse_voucher(
                d.batch.voucher_id.clone(),
                "a".into(),
                token.clone(),
                app.state::<Database>(),
            )
            .await
        } else {
            vouchers::reverse_approve_voucher(
                d.batch.voucher_id.clone(),
                "a".into(),
                token.clone(),
                app.state::<Database>(),
            )
            .await
        };
        assert!(result.is_err());
        assert_eq!(before, balances(&db).await);
        assert_eq!(detail(&db, &d.batch.id).await.batch.version, 2);
    }
    sqlx::query("UPDATE accounting_periods SET status='open' WHERE id='next'")
        .execute(db.pool())
        .await
        .unwrap();
    vouchers::reverse_approve_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(detail(&db, &d.batch.id).await.batch.state, "draft");
    assert!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM currency_entry_attributions WHERE company_id='a'"
        )
        .fetch_one(db.pool())
        .await
        .unwrap()
            == 0
    );
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_company_purge_clears_circular_links_without_touching_other_company() {
    let (app, db, path, token) = fixture().await;
    let d = managed::create_draft(db.pool(), request(&db).await, "创建人")
        .await
        .unwrap();
    vouchers::approve_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    vouchers::reverse_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    sqlx::query("INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES('other-word','b','J','记')").execute(db.pool()).await.unwrap();
    sqlx::query("INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,created_by) VALUES('other-journal','b','foreign','other-word','隔离凭证',1,'2026-12-31','其他账套')").execute(db.pool()).await.unwrap();
    super::companies::permanent_delete_company("a".into(), app.state::<Database>())
        .await
        .unwrap();
    for table in [
        "currency_revaluation_batches",
        "currency_entry_attributions",
        "currency_entry_attribution_parts",
        "voucher_entry_auxiliaries",
    ] {
        let count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 0, "{table}");
    }
    let remaining: Vec<String> = sqlx::query_scalar("SELECT id FROM vouchers ORDER BY id")
        .fetch_all(db.pool())
        .await
        .unwrap();
    assert_eq!(remaining, vec!["other-journal"]);
    let orphaned: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM voucher_entries e LEFT JOIN vouchers v ON v.id=e.voucher_id WHERE v.id IS NULL").fetch_one(db.pool()).await.unwrap();
    assert_eq!(orphaned, 0);
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_create_draft_is_immutable_idempotent_and_does_not_post() {
    let (db, path) = database().await;
    let request = request(&db).await;
    let before = balances(&db).await;
    let d = managed::create_draft(db.pool(), request.clone(), "实际创建人")
        .await
        .unwrap();
    assert_eq!(d.batch.state, "draft");
    assert_eq!(d.batch.version, 1);
    assert_eq!(d.batch.created_by, "实际创建人");
    assert_eq!(d.journal.voucher.status, "draft");
    assert_eq!(d.journal.voucher.total_debit, 0.85);
    assert_eq!(d.journal.entries.len(), 2);
    assert!(d.journal.entries.iter().all(|e| e.original_amount.is_none()
        && e.currency_id.is_none()
        && e.exchange_rate.is_none()));
    assert_eq!(
        serde_json::to_value(&d.journal.voucher).unwrap()["currency_revaluation_batch_id"],
        d.batch.id
    );
    assert_eq!(before, balances(&db).await);
    assert_eq!(
        current(&db).await.fingerprint,
        request.expected_preview.input.expected_fingerprint
    );
    assert!(managed::create_draft(db.pool(), request, "重复请求")
        .await
        .is_err());
    assert_eq!(detail(&db, &d.batch.id).await.batch.version, 1);
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_approval_and_unapproval_keep_original_quantity_and_forward_carry() {
    let (app, db, path, token) = fixture().await;
    sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('next','a',2027,1,'2027-01-01','2027-01-31')").execute(db.pool()).await.unwrap();
    sqlx::query("INSERT INTO account_balances(id,period_id,account_code,opening_debit,period_debit,closing_debit) VALUES('next-bank','next','1002',74.75,0.1,74.85)").execute(db.pool()).await.unwrap();
    let d = managed::create_draft(db.pool(), request(&db).await, "创建人")
        .await
        .unwrap();
    vouchers::approve_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let approved = detail(&db, &d.batch.id).await;
    assert_eq!(approved.batch.state, "approved");
    assert_eq!(approved.batch.version, 2);
    assert!(approved.batch.updated_by.contains("reval-reviewer"));
    let after = current(&db).await;
    let usd = after
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(usd.original_balance, Some(10.5));
    assert_eq!(usd.base_balance, 75.6);
    assert_eq!(usd.difference, Some(0.0));
    assert_eq!(after.source.attributions.len(), 1);
    let carried: f64 =
        sqlx::query_scalar("SELECT closing_debit FROM account_balances WHERE id='next-bank'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(carried, 75.7);
    vouchers::reverse_approve_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let undone = detail(&db, &d.batch.id).await;
    assert_eq!(undone.batch.state, "draft");
    assert_eq!(undone.batch.version, 3);
    let source = current(&db).await;
    assert!(source.source.attributions.is_empty());
    assert!(source
        .positions
        .iter()
        .any(|p| p.currency_id.as_deref() == Some("usd")
            && p.base_balance == 74.75
            && p.original_balance == Some(10.5)));
    let carried: f64 =
        sqlx::query_scalar("SELECT closing_debit FROM account_balances WHERE id='next-bank'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(carried, 74.85);
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_red_reversal_retains_inverse_attribution_and_allows_fresh_batch() {
    let (app, db, path, token) = fixture().await;
    let d = managed::create_draft(db.pool(), request(&db).await, "创建人")
        .await
        .unwrap();
    vouchers::approve_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let red = vouchers::reverse_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let closed = detail(&db, &d.batch.id).await;
    assert_eq!(closed.batch.state, "reversed");
    assert_eq!(
        closed.batch.reversal_voucher_id.as_deref(),
        Some(red.id.as_str())
    );
    assert_eq!(closed.batch.version, 3);
    assert_eq!(red.total_debit, -0.85);
    let s = current(&db).await;
    let p = s
        .positions
        .iter()
        .find(|p| p.currency_id.as_deref() == Some("usd"))
        .unwrap();
    assert_eq!(p.original_balance, Some(10.5));
    assert_eq!(p.base_balance, 74.75);
    assert_eq!(p.difference, Some(0.85));
    assert_eq!(s.source.attributions.len(), 2);
    assert!(vouchers::reverse_approve_voucher(
        red.id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(vouchers::reverse_voucher(
        red.id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let next = managed::create_draft(db.pool(), request(&db).await, "重新核对人")
        .await
        .unwrap();
    assert_ne!(next.batch.id, d.batch.id);
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_stale_draft_cancellation_survives_invalid_quote_without_touching_balances(
) {
    let (app, db, path, token) = fixture().await;
    let d = managed::create_draft(db.pool(), request(&db).await, "创建人")
        .await
        .unwrap();
    let before = balances(&db).await;
    sqlx::query("UPDATE currency_closing_rates SET exchange_rate=1000001 WHERE id='quote'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(vouchers::approve_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    vouchers::delete_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let cancelled = detail(&db, &d.batch.id).await;
    assert_eq!(cancelled.batch.state, "cancelled");
    assert_eq!(cancelled.journal.voucher.is_deleted, 1);
    assert_eq!(before, balances(&db).await);
    assert!(vouchers::restore_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(vouchers::permanent_delete_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_late_batch_update_side_effects_roll_back_posting() {
    for body in ["UPDATE currency_closing_rates SET exchange_rate=8 WHERE id='quote';","UPDATE account_balances SET closing_debit=999 WHERE id='bank';","UPDATE account_balances SET opening_debit=999 WHERE period_id='opening' AND account_code='1002';"]{
        let(app,db,path,token)=fixture().await;let d=managed::create_draft(db.pool(),request(&db).await,"创建人").await.unwrap();let before=balances(&db).await;
        sqlx::query(&format!("CREATE TRIGGER late_change AFTER UPDATE ON currency_revaluation_batches WHEN NEW.state='approved' BEGIN {body} END")).execute(db.pool()).await.unwrap();
        assert!(vouchers::approve_voucher(d.batch.voucher_id.clone(),"a".into(),token,app.state::<Database>()).await.is_err(),"late mutation was committed: {body}");assert_eq!(before,balances(&db).await);assert_eq!(detail(&db,&d.batch.id).await.batch.state,"draft");cleanup(db,path).await;
    }
}
#[tokio::test]
async fn managed_revaluation_mixed_batch_cannot_commit_an_outdated_valuation() {
    let (app, db, path, token) = fixture().await;
    let d = managed::create_draft(db.pool(), request(&db).await, "创建人")
        .await
        .unwrap();
    let before = balances(&db).await;
    assert!(vouchers::batch_approve_vouchers(vec![d.batch.voucher_id.clone(),"draft".into()],"a".into(),token,app.state::<Database>()).await.is_err(),"a later ordinary posting must not silently invalidate a managed approval inside the same batch");
    assert_eq!(before, balances(&db).await);
    assert_eq!(detail(&db, &d.batch.id).await.batch.state, "draft");
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_rejects_tampered_and_stale_plans_and_serializes_duplicate_creation() {
    let (db, path) = database().await;
    let original = request(&db).await;
    for key in ["amount", "direction", "scope"] {
        let mut i = original.clone();
        match key {
            "amount" => i.expected_preview.lines[0].amount = 99.0,
            "direction" => i.expected_preview.lines[0].direction = "credit".into(),
            _ => i.company_id = "b".into(),
        };
        assert!(managed::create_draft(db.pool(), i, "修改请求人")
            .await
            .is_err());
    }
    let (a, b) = tokio::join!(
        managed::create_draft(db.pool(), original.clone(), "复核甲"),
        managed::create_draft(db.pool(), original, "复核乙")
    );
    assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currency_revaluation_batches")
        .fetch_one(db.pool())
        .await
        .unwrap();
    assert_eq!(count, 1);
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_all_mutations_and_public_attribution_edits_respect_owned_links() {
    let (app, db, path, token) = fixture().await;
    let d = managed::create_draft(db.pool(), request(&db).await, "创建人")
        .await
        .unwrap();
    let i = serde_json::from_value(
        serde_json::json!({"id":d.batch.voucher_id,"summary":"修改受管分录","version":1}),
    )
    .unwrap();
    assert!(
        vouchers::update_voucher(i, "a".into(), token.clone(), app.state::<Database>())
            .await
            .unwrap_err()
            .contains("受管")
    );
    assert!(vouchers::copy_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .unwrap_err()
    .contains("受管"));
    assert!(
        vouchers::delete_company_vouchers("a".into(), token.clone(), app.state::<Database>())
            .await
            .unwrap_err()
            .contains("受管")
    );
    vouchers::approve_voucher(
        d.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let s = current(&db).await;
    let row = &s.source.attributions[0];
    let i = super::currency_attributions::SaveInput {
        company_id: "a".into(),
        period_id: "current".into(),
        entry_id: row.header.entry_id.clone(),
        source: "试图单独删除".into(),
        confirms_no_original_change: true,
        parts: vec![],
        expected_definition: Some(row.clone()),
        expected_fingerprint: s.fingerprint,
    };
    assert!(
        super::currency_attributions::remove(db.pool(), i, "另一个复核人")
            .await
            .unwrap_err()
            .contains("受管")
    );
    assert_eq!(detail(&db, &d.batch.id).await.batch.state, "approved");
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_actual_commands_validate_actor_and_generate_lifecycle_fixture() {
    let (app, db, path, token) = fixture().await;
    let input = request(&db).await;
    assert!(managed::create_currency_revaluation_draft(
        input.clone(),
        "invalid-session".into(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let before = managed::get_currency_revaluation_context(
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let created =
        managed::create_currency_revaluation_draft(input, token.clone(), app.state::<Database>())
            .await
            .unwrap();
    assert!(created.batch.created_by.contains("reval-reviewer"));
    let draft_context = managed::get_currency_revaluation_context(
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    vouchers::approve_voucher(
        created.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let approved = detail(&db, &created.batch.id).await;
    let approved_context = managed::get_currency_revaluation_context(
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    vouchers::reverse_approve_voucher(
        created.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let undone = detail(&db, &created.batch.id).await;
    let undone_context = managed::get_currency_revaluation_context(
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    vouchers::delete_voucher(
        created.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let cancelled = detail(&db, &created.batch.id).await;
    let cancelled_context = managed::get_currency_revaluation_context(
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let second = managed::create_currency_revaluation_draft(
        request(&db).await,
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let second_context = managed::get_currency_revaluation_context(
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    vouchers::approve_voucher(
        second.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let second_approved = detail(&db, &second.batch.id).await;
    let second_approved_context = managed::get_currency_revaluation_context(
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    vouchers::reverse_voucher(
        second.batch.voucher_id.clone(),
        "a".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let reversed = detail(&db, &second.batch.id).await;
    let reversed_context = managed::get_currency_revaluation_context(
        "a".into(),
        "current".into(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert!(managed::get_currency_revaluation_batch(
        "b".into(),
        second.batch.id.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let logs:Vec<serde_json::Value>=sqlx::query_as::<_,(String,String,String,String,String,String)>("SELECT id,module_name,action,operator,detail,created_at FROM operation_audit_logs WHERE module_name='期末调汇' ORDER BY rowid").fetch_all(db.pool()).await.unwrap().into_iter().map(|(id,module_name,action,operator,detail,created_at)|serde_json::json!({"id":id,"company_id":"a","module_name":module_name,"action":action,"operator":operator,"created_at":created_at,"detail":detail})).collect();
    assert!(logs
        .iter()
        .all(|l| l["operator"].as_str().unwrap().contains("reval-reviewer")));
    if let Ok(file) = std::env::var("MANAGED_REVALUATION_UI_FIXTURE_PATH") {
        let target = std::path::Path::new(&file);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(target,serde_json::to_vec_pretty(&serde_json::json!({"before":before,"created":created,"draft_context":draft_context,"approved":approved,"approved_context":approved_context,"undone":undone,"undone_context":undone_context,"cancelled":cancelled,"cancelled_context":cancelled_context,"second":second,"second_context":second_context,"second_approved":second_approved,"second_approved_context":second_approved_context,"reversed":reversed,"reversed_context":reversed_context,"logs":logs})).unwrap()).unwrap();
    }
    cleanup(db, path).await;
}
#[tokio::test]
async fn managed_revaluation_audit_failures_and_late_audit_side_effects_roll_back_every_owned_record(
) {
    for trigger in [
        "CREATE TRIGGER bad_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.module_name='期末调汇' AND NEW.action='审核调汇凭证' BEGIN SELECT RAISE(ABORT,'audit failure'); END",
        "CREATE TRIGGER bad_audit AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='期末调汇' AND NEW.action='审核调汇凭证' BEGIN UPDATE currency_entry_attribution_parts SET base_amount=99; END",
        "CREATE TRIGGER bad_audit AFTER INSERT ON voucher_logs WHEN NEW.operation_type='approve' BEGIN UPDATE currency_revaluation_batches SET version=version+1; END",
    ]{let(app,db,path,token)=fixture().await;let d=managed::create_draft(db.pool(),request(&db).await,"创建人").await.unwrap();let before=balances(&db).await;sqlx::query(trigger).execute(db.pool()).await.unwrap();assert!(vouchers::approve_voucher(d.batch.voucher_id.clone(),"a".into(),token,app.state::<Database>()).await.is_err());assert_eq!(before,balances(&db).await);let actual=detail(&db,&d.batch.id).await;assert_eq!(actual.batch.state,"draft");assert_eq!(actual.batch.version,1);let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM currency_entry_attributions").fetch_one(db.pool()).await.unwrap();assert_eq!(count,0);cleanup(db,path).await;}
}
