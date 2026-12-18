use super::approvals::{self, ApprovalRecord};
use crate::db::{Database, DbPool};
use serde_json::{json, Value};
use tauri::Manager;

fn approval_input(company: &str, period_id: &str) -> approvals::CreateApprovalInput {
    serde_json::from_value(json!({"company_id":company,"period":"2026-12","period_id":period_id,"action_code":"suggest_voucher_draft","target_ids_json":"[\"original-source\"]","summary_json":"{\"count\":1}","evidence_refs_json":"[\"evidence-id\"]","snapshot_fingerprint":"original-snapshot"})).unwrap()
}

async fn fixture() -> (
    tauri::App<tauri::test::MockRuntime>,
    Database,
    std::path::PathBuf,
    String,
    ApprovalRecord,
) {
    let path = std::env::temp_dir().join(format!(
        "company-evidence-retention-{}",
        uuid::Uuid::new_v4()
    ));
    let db = Database::new(path.clone()).await.unwrap();
    for sql in [
        "INSERT INTO companies(id,code,name) VALUES('a','A','待销毁企业'),('b','B','隔离企业'),('c','C','未到期企业')",
        "UPDATE companies SET is_deleted=1,is_active=0,deleted_at=datetime('now','-31 days') WHERE id='a'",
        "UPDATE companies SET is_deleted=1,is_active=0,deleted_at=datetime('now','-1 day') WHERE id='c'",
        "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','a',2026,12,'2026-12-01','2026-12-31'),('other-period','b',2026,12,'2026-12-01','2026-12-31')",
        "INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES('word','a','J','记'),('other-word','b','J','记')",
        "INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date) VALUES('original','a','p','word','J1',1,'2026-12-01'),('other-original','b','other-period','other-word','J1',1,'2026-12-01')",
        "INSERT INTO account_transfers(id,company_id,period,transfer_date,from_account,to_account,amount) VALUES('transfer','a','2026-12','2026-12-01','bank-a','bank-b',12),('other-transfer','b','2026-12','2026-12-01','bank-a','bank-b',24)",
        "INSERT INTO operation_audit_logs(id,company_id,module_name,action,detail,created_at) VALUES('legacy','a','原始模块','原始动作','保留原始正文','legacy-unverified-time'),('other-legacy','b','隔离模块','隔离动作','不可改动','2000-01-01 00:00:00')",
        "INSERT INTO agent_l1_auto_allow_policies(company_id,action_code,enabled,updated_by) VALUES('a','suggest_voucher_draft',1,'原配置人'),('b','suggest_voucher_draft',1,'隔离配置人')",
    ] { sqlx::query(sql).execute(db.pool()).await.unwrap(); }
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    // Approvals must be created while the company is active, before its soft-deletion lifecycle begins.
    sqlx::query("UPDATE companies SET is_active=1,is_deleted=0 WHERE id='a'")
        .execute(db.pool())
        .await
        .unwrap();
    let row =
        approvals::create_approval_record(approval_input("a", "p"), token.clone(), app.state())
            .await
            .unwrap();
    approvals::create_approval_record(
        approval_input("b", "other-period"),
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    sqlx::query("UPDATE companies SET is_active=0,is_deleted=1 WHERE id='a'")
        .execute(db.pool())
        .await
        .unwrap();
    (app, db, path, token, row)
}

async fn scoped_rows(
    pool: &DbPool,
    table: &str,
    company: &str,
    original_audit_only: bool,
) -> Vec<String> {
    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid")
            .bind(table)
            .fetch_all(pool)
            .await
            .unwrap();
    let projection = columns
        .iter()
        .map(|name| format!("quote(\"{name}\")"))
        .collect::<Vec<_>>()
        .join(",");
    let key = if table == "companies" {
        "id"
    } else {
        "company_id"
    };
    let filter = if original_audit_only {
        " AND action<>'永久删除账套'"
    } else {
        ""
    };
    sqlx::query_scalar(&format!("SELECT json_array(quote(rowid),{projection}) FROM \"{table}\" WHERE {key}=?{filter} ORDER BY rowid"))
        .bind(company).fetch_all(pool).await.unwrap()
}

async fn scoped_snapshot(pool: &DbPool, company: &str) -> Vec<(String, Vec<String>)> {
    let tables: Vec<String>=sqlx::query_scalar("SELECT DISTINCT t.name FROM sqlite_master t JOIN pragma_table_info(t.name) p ON p.name='company_id' WHERE t.type='table' UNION SELECT 'companies' ORDER BY 1").fetch_all(pool).await.unwrap();
    let mut output = Vec::new();
    for table in tables {
        output.push((
            table.clone(),
            scoped_rows(pool, &table, company, false).await,
        ));
    }
    output
}

async fn purge_preserves_evidence(expired: bool) {
    let (app, db, path, token, row) = fixture().await;
    let other = scoped_snapshot(db.pool(), "b").await;
    let recent = scoped_snapshot(db.pool(), "c").await;
    let original_audit = scoped_rows(db.pool(), "operation_audit_logs", "a", false).await;
    let original_approvals = scoped_rows(db.pool(), "approval_records", "a", false).await;
    if expired {
        assert_eq!(
            super::companies::cleanup_expired_companies(app.state())
                .await
                .unwrap(),
            1
        );
    } else {
        super::companies::permanent_delete_company("a".into(), app.state())
            .await
            .unwrap();
    }
    for (table, records) in scoped_snapshot(db.pool(), "a").await {
        if table != "operation_audit_logs" && table != "approval_records" {
            assert!(records.is_empty(), "business table {table} was not purged");
        }
    }
    assert_eq!(scoped_snapshot(db.pool(), "b").await, other);
    assert_eq!(scoped_snapshot(db.pool(), "c").await, recent);
    assert_eq!(
        scoped_rows(db.pool(), "operation_audit_logs", "a", true).await,
        original_audit
    );
    assert_eq!(
        scoped_rows(db.pool(), "approval_records", "a", false).await,
        original_approvals
    );
    let log: Vec<(String,String,String,String,Option<String>)>=sqlx::query_as("SELECT object_ref,risk_level,result,detail,operator FROM operation_audit_logs WHERE company_id='a' AND action='永久删除账套'").fetch_all(db.pool()).await.unwrap();
    assert_eq!(log.len(), 1);
    assert_eq!(
        (&log[0].0, &log[0].1, &log[0].2),
        (
            &"a".to_string(),
            &"high".to_string(),
            &"success".to_string()
        )
    );
    assert_eq!(
        log[0].4, None,
        "do not invent an operator unavailable in the command contract"
    );
    let detail: Value = serde_json::from_str(&log[0].3).unwrap();
    assert_eq!(detail["company_code"], "A");
    assert_eq!(detail["company_name"], "待销毁企业");
    assert!(detail["deleted_at"].is_string());
    assert_eq!(
        detail["source"],
        if expired {
            "expired_company_cleanup"
        } else {
            "manual_permanent_delete"
        }
    );
    assert_eq!(
        detail["retained_evidence_tables"],
        json!(["operation_audit_logs", "approval_records"])
    );
    let history = super::automation::get_operation_audit_logs(
        Some("a".into()),
        None,
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    assert_eq!(history.len(), original_audit.len() + 1);
    assert!(history
        .iter()
        .all(|log| log.company_id.as_deref() == Some("a") && log.company_name.is_none()));
    assert!(history
        .iter()
        .any(|log| log.id == "legacy" && log.created_at == "legacy-unverified-time"));
    assert_eq!(
        approvals::get_approval_records("a".into(), None, None, None, token.clone(), app.state())
            .await
            .unwrap(),
        vec![row.clone()]
    );
    for sql in [
        "DELETE FROM operation_audit_logs WHERE company_id='a'",
        "UPDATE operation_audit_logs SET detail='changed' WHERE company_id='a'",
        "INSERT OR REPLACE INTO operation_audit_logs SELECT * FROM operation_audit_logs WHERE id='legacy'",
        "DELETE FROM approval_records WHERE company_id='a'",
        "UPDATE approval_records SET status='approved',snapshot_fingerprint='changed',decided_by='actor',decided_at='now' WHERE company_id='a'",
        "INSERT OR REPLACE INTO approval_records SELECT * FROM approval_records WHERE company_id='a'",
    ] {assert!(sqlx::query(sql).execute(db.pool()).await.is_err());}
    assert!(approvals::create_approval_record(
        approval_input("a", "p"),
        token.clone(),
        app.state()
    )
    .await
    .is_err());
    for decision in ["approved", "rejected"] {
        let request=serde_json::from_value(json!({"id":row.id,"expected_company_id":"a","expected_period":"2026-12","expected_snapshot_fingerprint":"original-snapshot","decision":decision,"decision_reason":"不能修改已销毁账套"})).unwrap();
        assert!(
            approvals::decide_approval_record(request, token.clone(), app.state())
                .await
                .is_err()
        );
    }
    assert_eq!(
        scoped_rows(db.pool(), "approval_records", "a", false).await,
        original_approvals
    );
    assert!(sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(db.pool())
        .await
        .unwrap()
        .is_empty());
    super::companies::permanent_delete_company("a".into(), app.state())
        .await
        .unwrap();
    assert_eq!(
        scoped_rows(db.pool(), "operation_audit_logs", "a", false)
            .await
            .len(),
        original_audit.len() + 1,
        "repeat deletion must not fabricate a second success event"
    );
    assert_eq!(
        super::companies::cleanup_expired_companies(app.state())
            .await
            .unwrap(),
        0
    );
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn evidence_retention_manual_purge_keeps_history_and_denies_new_approvals() {
    purge_preserves_evidence(false).await;
}
#[tokio::test]
async fn evidence_retention_expired_cleanup_keeps_history_and_leaves_recent_companies() {
    purge_preserves_evidence(true).await;
}
#[tokio::test]
async fn evidence_retention_failed_purge_audit_rolls_back_all_company_data() {
    let (app, db, path, _, _) = fixture().await;
    let a = scoped_snapshot(db.pool(), "a").await;
    let b = scoped_snapshot(db.pool(), "b").await;
    sqlx::query("CREATE TRIGGER fail_company_purge_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.action='永久删除账套' BEGIN SELECT RAISE(ABORT,'purge-audit-failed'); END").execute(db.pool()).await.unwrap();
    assert!(
        super::companies::permanent_delete_company("a".into(), app.state())
            .await
            .unwrap_err()
            .contains("purge-audit-failed")
    );
    assert_eq!(scoped_snapshot(db.pool(), "a").await, a);
    assert_eq!(scoped_snapshot(db.pool(), "b").await, b);
    assert!(super::companies::cleanup_expired_companies(app.state())
        .await
        .is_err());
    assert_eq!(scoped_snapshot(db.pool(), "a").await, a);
    assert_eq!(scoped_snapshot(db.pool(), "b").await, b);
    assert!(sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(db.pool())
        .await
        .unwrap()
        .is_empty());
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}
