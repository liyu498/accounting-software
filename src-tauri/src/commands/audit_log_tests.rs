use crate::db::Database;
use tauri::Manager;

#[tokio::test]
async fn audit_reader_preserves_full_company_history() {
    let path =
        std::env::temp_dir().join(format!("accounting-audit-reader-{}", uuid::Uuid::new_v4()));
    let db = Database::new(path.clone()).await.unwrap();
    sqlx::query(
        "INSERT INTO companies(id,code,name) VALUES('a','A','审计隔离企业'),('b','B','另一企业')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    sqlx::query("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<225) INSERT INTO operation_audit_logs(id,company_id,module_name,action,risk_level,result,created_at) SELECT 'event-'||x,'a','凭证','审核凭证','normal','success','2026-12-31 18:30:00' FROM n").execute(db.pool()).await.unwrap();
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action) VALUES('foreign-event','b','凭证','另一企业动作')").execute(db.pool()).await.unwrap();
    let rows = super::automation::get_operation_audit_logs(
        Some("a".into()),
        None,
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(
        rows.len(),
        225,
        "the audit reader must not silently lose history before the latest 200 events"
    );
    assert!(rows.iter().all(|r| r.company_id.as_deref() == Some("a")));
    assert!(rows
        .iter()
        .all(|r| chrono::DateTime::parse_from_rfc3339(&r.created_at)
            .unwrap()
            .timestamp()
            == 1798741800));
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT created_at FROM operation_audit_logs WHERE id='event-1'"
        )
        .fetch_one(db.pool())
        .await
        .unwrap(),
        "2026-12-31 18:30:00"
    );
    assert!(super::automation::get_operation_audit_logs(
        Some("a".into()),
        None,
        "invalid-session".into(),
        app.state::<Database>()
    )
    .await
    .is_err());
    sqlx::query(
        "INSERT INTO operation_audit_logs(id,company_id,module_name,action,created_at) VALUES('legacy-event','a','凭证','旧时间记录','legacy-unverified-time')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let legacy = super::automation::get_operation_audit_logs(
        Some("a".into()),
        None,
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .expect("one unknown legacy timestamp must not hide the entire audit history");
    assert_eq!(
        legacy
            .iter()
            .find(|r| r.id == "legacy-event")
            .unwrap()
            .created_at,
        "legacy-unverified-time"
    );
    sqlx::query("UPDATE users SET role='viewer',role_id=NULL WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO user_companies(id,user_id,company_id) VALUES('audit-a','reval-user','a')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    assert_eq!(
        super::automation::get_operation_audit_logs(
            Some("a".into()),
            None,
            token.clone(),
            app.state::<Database>()
        )
        .await
        .unwrap()
        .len(),
        226
    );
    assert!(super::automation::get_operation_audit_logs(
        Some("b".into()),
        None,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(super::automation::get_operation_audit_logs(
        None,
        None,
        token,
        app.state::<Database>()
    )
    .await
    .is_err());
    for sql in ["DELETE FROM operation_audit_logs WHERE id='event-1'", "UPDATE operation_audit_logs SET action='tampered' WHERE id='event-1'", "INSERT OR REPLACE INTO operation_audit_logs(id,company_id,module_name,action) VALUES('event-1','a','凭证','tampered')"] {
        assert!(sqlx::query(sql).execute(db.pool()).await.is_err());
    }
    super::currency_valuation_tests::cleanup(db, path).await;
}
