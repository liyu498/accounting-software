use super::{
    currency_revaluation as plan, currency_valuation_sources as book,
    currency_valuation_tests::{cleanup, database},
};
use crate::db::Database;

pub(super) async fn input(db: &Database) -> plan::PreviewInput {
    sqlx::query("INSERT OR IGNORE INTO account_codes(company_id,code,name,account_type,normal_balance) VALUES('a','6603','汇兑损益','expense','debit')").execute(db.pool()).await.unwrap();
    let mut c = db.pool().acquire().await.unwrap();
    plan::PreviewInput {
        company_id: "a".into(),
        period_id: "current".into(),
        expected_fingerprint: book::read_sources(&mut c, "a", "current")
            .await
            .unwrap()
            .fingerprint,
        expected_word: sqlx::query_as("SELECT * FROM voucher_words WHERE id='word'")
            .fetch_one(&mut *c)
            .await
            .unwrap(),
        voucher_date: "2026-12-31".into(),
        offset_account_code: "6603".into(),
        offset_auxiliary_items: vec![],
        source: "期末报价及逐币种账面复核".into(),
        acknowledge_manual: false,
    }
}
async fn preview(db: &Database, i: plan::PreviewInput) -> Result<plan::Preview, String> {
    let mut c = db.pool().acquire().await.unwrap();
    plan::read_preview(&mut c, i).await
}
#[tokio::test]
async fn revaluation_preview_preserves_source_quantity_and_posts_no_money() {
    let (db, path) = database().await;
    let i = input(&db).await;
    let before: Vec<(String, String, f64, f64)> =
        sqlx::query_as("SELECT id,status,total_debit,total_credit FROM vouchers ORDER BY id")
            .fetch_all(db.pool())
            .await
            .unwrap();
    let p = preview(&db, i.clone()).await.unwrap();
    assert_eq!(p.status, "ready");
    assert_eq!(p.total_debit, 0.85);
    assert_eq!(p.total_credit, 0.85);
    assert_eq!(p.lines.len(), 2);
    assert_eq!(p.lines[0].account_code, "1002");
    assert_eq!(p.lines[0].direction, "debit");
    assert_eq!(p.lines[1].direction, "credit");
    assert_eq!(p.lines[0].carrying_currency_id.as_deref(), Some("usd"));
    assert_eq!(p.lines[0].original_quantity_change, Some(0.0));
    assert!(p.lines.iter().all(|e| e.currency_id.is_none()
        && e.original_amount.is_none()
        && e.exchange_rate.is_none()));
    assert_eq!(p.positions[0].original_balance, 10.5);
    assert_eq!(p.positions[0].base_balance, 74.75);
    assert_eq!(p.positions[0].adjusted_balance, 75.6);
    assert_eq!(
        preview(&db, i.clone()).await.unwrap().plan_fingerprint,
        p.plan_fingerprint
    );
    assert_eq!(
        before,
        sqlx::query_as::<_, (String, String, f64, f64)>(
            "SELECT id,status,total_debit,total_credit FROM vouchers ORDER BY id"
        )
        .fetch_all(db.pool())
        .await
        .unwrap()
    );
    assert_eq!(
        input(&db).await.expected_fingerprint,
        i.expected_fingerprint
    );
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currency_entry_attributions")
        .fetch_one(db.pool())
        .await
        .unwrap();
    assert_eq!(count, 0);
    if let Ok(file) = std::env::var("REVALUATION_UI_FIXTURE_PATH") {
        let mut c = db.pool().acquire().await.unwrap();
        let book = book::read_sources(&mut c, "a", "current").await.unwrap();
        let path = std::path::Path::new(&file);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(
            path,
            serde_json::to_vec_pretty(&serde_json::json!({"book":book,"preview":p})).unwrap(),
        )
        .unwrap();
    }
    cleanup(db, path).await;
}
#[tokio::test]
async fn revaluation_preview_keeps_negative_net_differences_and_does_not_make_zero_journals() {
    let (db, path) = database().await;
    input(&db).await;
    sqlx::query("UPDATE currency_closing_rates SET exchange_rate=7 WHERE id='quote'")
        .execute(db.pool())
        .await
        .unwrap();
    let p = preview(&db, input(&db).await).await.unwrap();
    assert_eq!(p.positions[0].difference, -1.25);
    assert_eq!(p.lines[0].direction, "credit");
    assert_eq!(p.lines[0].amount, 1.25);
    assert_eq!(p.lines[1].direction, "debit");
    sqlx::query("UPDATE currency_closing_rates SET exchange_rate=7.11904762 WHERE id='quote'")
        .execute(db.pool())
        .await
        .unwrap();
    let p = preview(&db, input(&db).await).await.unwrap();
    assert_eq!(p.status, "no_change");
    assert!(p.lines.is_empty());
    assert_eq!(p.total_debit, 0.0);
    assert!(p
        .exclusions
        .iter()
        .any(|e| e.status == "no_change" && e.currency_id.as_deref() == Some("usd")));
    cleanup(db, path).await;
}
#[tokio::test]
async fn revaluation_preview_rejects_stale_source_words_dates_and_closed_scope() {
    let (db, path) = database().await;
    let mut i = input(&db).await;
    i.expected_fingerprint = "0".repeat(64);
    assert!(preview(&db, i).await.unwrap_err().contains("来源"));
    let mut i = input(&db).await;
    i.expected_word.word_name = "冒用凭证字".into();
    assert!(preview(&db, i).await.unwrap_err().contains("凭证字"));
    for date in ["2026-11-30", "2026-12-32", "2026-12-1"] {
        let mut i = input(&db).await;
        i.voucher_date = date.into();
        assert!(preview(&db, i).await.unwrap_err().contains("日期"));
    }
    sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='current'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(preview(&db, input(&db).await)
        .await
        .unwrap_err()
        .contains("结账"));
    cleanup(db, path).await;
}
#[tokio::test]
async fn revaluation_preview_requires_explicit_special_exclusion_and_keeps_historical_cost_out() {
    let (db, path) = database().await;
    input(&db).await;
    sqlx::query("UPDATE currency_account_policies SET treatment='manual' WHERE id='policy'")
        .execute(db.pool())
        .await
        .unwrap();
    let mut i = input(&db).await;
    assert!(preview(&db, i.clone()).await.unwrap_err().contains("专项"));
    i.acknowledge_manual = true;
    let p = preview(&db, i).await.unwrap();
    assert_eq!(p.status, "manual_only");
    assert!(p
        .exclusions
        .iter()
        .any(|e| e.status == "manual" && e.currency_id.as_deref() == Some("usd")));
    assert!(p.lines.is_empty());
    sqlx::query("UPDATE currency_account_policies SET classification='historical_cost',treatment='none' WHERE id='policy'").execute(db.pool()).await.unwrap();
    let p = preview(&db, input(&db).await).await.unwrap();
    assert_eq!(p.status, "no_change");
    assert!(p
        .exclusions
        .iter()
        .any(|e| e.status == "excluded" && e.currency_id.as_deref() == Some("usd")));
    assert!(p.lines.is_empty());
    cleanup(db, path).await;
}
#[tokio::test]
async fn revaluation_preview_requires_enabled_actual_leaf_and_complete_target_auxiliary() {
    let (db, path) = database().await;
    let mut i = input(&db).await;
    i.offset_account_code = "1002".into();
    assert!(preview(&db, i).await.unwrap_err().contains("损益"));
    sqlx::query("INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,parent_code) VALUES('a','660301','下级','expense','debit','6603')").execute(db.pool()).await.unwrap();
    assert!(preview(&db, input(&db).await)
        .await
        .unwrap_err()
        .contains("末级"));
    sqlx::query("DELETE FROM account_codes WHERE code='660301'")
        .execute(db.pool())
        .await
        .unwrap();
    for s in ["INSERT INTO auxiliary_categories(id,company_id,code,name) VALUES('dept','a','DEP','部门')","INSERT INTO auxiliary_items(id,company_id,category_id,code,name) VALUES('d','a','dept','FIN','财务部')","INSERT INTO account_auxiliary_links(id,company_id,account_code,auxiliary_category_id,is_required) VALUES('link','a','6603','dept',1)"]{sqlx::query(s).execute(db.pool()).await.unwrap();}
    let mut i = input(&db).await;
    assert!(preview(&db, i.clone()).await.unwrap_err().contains("辅助"));
    i.offset_auxiliary_items = vec![super::currency_dimensions::Selection {
        auxiliary_category_id: "dept".into(),
        auxiliary_item_id: "d".into(),
    }];
    let p = preview(&db, i.clone()).await.unwrap();
    assert_eq!(p.lines[1].auxiliary_items[0].auxiliary_item_id, "d");
    i.offset_auxiliary_items
        .push(i.offset_auxiliary_items[0].clone());
    assert!(preview(&db, i).await.unwrap_err().contains("辅助"));
    sqlx::query("UPDATE auxiliary_items SET is_enabled=0 WHERE id='d'")
        .execute(db.pool())
        .await
        .unwrap();
    let mut i = input(&db).await;
    i.offset_auxiliary_items = vec![super::currency_dimensions::Selection {
        auxiliary_category_id: "dept".into(),
        auxiliary_item_id: "d".into(),
    }];
    assert!(preview(&db, i).await.unwrap_err().contains("辅助"));
    cleanup(db, path).await;
}
#[tokio::test]
async fn revaluation_preview_does_not_accept_unknown_originals_or_foreign_company() {
    let (db, path) = database().await;
    input(&db).await;
    sqlx::query("UPDATE voucher_entries SET original_amount=NULL WHERE id='e-current'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(preview(&db, input(&db).await)
        .await
        .unwrap_err()
        .contains("来源"));
    let mut i = input(&db).await;
    i.company_id = "b".into();
    assert!(preview(&db, i).await.is_err());
    cleanup(db, path).await;
}
#[tokio::test]
async fn revaluation_preview_keeps_opposite_currency_differences_gross_and_stale_period_guards() {
    let (db, path) = database().await;
    input(&db).await;
    for sql in [
        "INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('eur','a','EUR','欧元',99,0)",
        "INSERT INTO currency_opening_lines(id,set_id,company_id,currency_id,original_balance,base_balance) VALUES('fx-eur','fx','a','eur',2,17)",
        "INSERT INTO currency_closing_rates(id,company_id,period_id,currency_id,exchange_rate,rate_date,source,version,created_at,updated_at,updated_by) VALUES('qe','a','current','eur',8,'2026-12-31','欧元报价',1,'original','original','报价员')",
        "UPDATE initial_balances SET opening_debit=88.25 WHERE id='initial'",
        "UPDATE account_balances SET opening_debit=88.25,closing_debit=102.25 WHERE id='opening-bank'",
        "UPDATE account_balances SET opening_debit=102.25,closing_debit=91.75 WHERE id='bank'",
    ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
    let p = preview(&db, input(&db).await).await.unwrap();
    assert_eq!(p.lines.len(), 4);
    assert_eq!(p.total_debit, 1.85);
    assert_eq!(p.total_credit, 1.85);
    assert!(p
        .positions
        .iter()
        .any(|r| r.currency_id == "eur" && r.difference == -1.0));
    assert!(p
        .positions
        .iter()
        .any(|r| r.currency_id == "usd" && r.difference == 0.85));
    let old = input(&db).await;
    sqlx::query("UPDATE currency_closing_rates SET source='报价依据已改' WHERE id='quote'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(preview(&db, old).await.unwrap_err().contains("来源"));
    let mut i = input(&db).await;
    i.source = " ".into();
    assert!(preview(&db, i).await.unwrap_err().contains("依据"));
    let mut raw = serde_json::to_value(input(&db).await).unwrap();
    raw["lines"] = serde_json::json!([]);
    assert!(serde_json::from_value::<plan::PreviewInput>(raw).is_err());
    sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES('next','a',2027,1,'2027-01-01','2027-01-31','closed')").execute(db.pool()).await.unwrap();
    assert!(preview(&db, input(&db).await)
        .await
        .unwrap_err()
        .contains("锁定"));
    cleanup(db, path).await;
}
#[tokio::test]
async fn revaluation_preview_keeps_credit_monetary_positions_and_equal_opposite_differences_separate(
) {
    let (db, path) = database().await;
    input(&db).await;
    for sql in [
        "INSERT INTO initial_balances(id,period_id,account_code,opening_credit) VALUES('initial-loan','opening','2001',71.25)",
        "INSERT INTO currency_opening_sets(id,company_id,period_id,account_code,base_currency_id,base_currency_balance,source,version,created_at,updated_at,updated_by) VALUES('fx-loan','a','opening','2001','cny',0,'外币借款原账簿',1,'original','original','复核员')",
        "INSERT INTO currency_opening_lines(id,set_id,company_id,currency_id,original_balance,base_balance) VALUES('loan-usd','fx-loan','a','usd',-10,-71.25)",
        "INSERT INTO currency_account_policies(id,company_id,period_id,account_code,classification,treatment,opening_mode,balance_start_period_id,source,version,created_at,updated_at,updated_by) VALUES('loan-policy','a','opening','2001','monetary','profit_loss','registered','opening','借款合同',1,'original','original','复核员')",
        "UPDATE voucher_entries SET currency_id='usd',exchange_rate=7,original_amount=CASE voucher_id WHEN 'prior' THEN 2 WHEN 'current' THEN 1 WHEN 'red' THEN -0.5 ELSE 100 END WHERE account_code='2001'",
    ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
    let p = preview(&db, input(&db).await).await.unwrap();
    assert_eq!(p.lines.len(), 4);
    assert_eq!(p.total_debit, 1.7);
    assert_eq!(p.total_credit, 1.7);
    let loan = p
        .positions
        .iter()
        .find(|p| p.account_code == "2001")
        .unwrap();
    assert_eq!(loan.original_balance, -10.5);
    assert_eq!(loan.base_balance, -74.75);
    assert_eq!(loan.adjusted_balance, -75.6);
    assert_eq!(loan.difference, -0.85);
    let leg = p.lines.iter().find(|l| l.account_code == "2001").unwrap();
    assert_eq!(leg.direction, "credit");
    assert_eq!(leg.amount, 0.85);
    assert_eq!(leg.original_quantity_change, Some(0.0));
    cleanup(db, path).await;
}
