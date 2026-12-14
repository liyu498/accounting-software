use super::*;

async fn rows(pool: &DbPool, table: &str) -> Vec<String> {
    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid")
            .bind(table)
            .fetch_all(pool)
            .await
            .unwrap();
    let columns = columns
        .iter()
        .map(|name| format!("\"{name}\""))
        .collect::<Vec<_>>()
        .join(",");
    sqlx::query_scalar(&format!(
        "SELECT json_array(rowid,{columns}) FROM \"{table}\" ORDER BY rowid"
    ))
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn objects(pool: &DbPool) -> Vec<(String, String, String)> {
    sqlx::query_as("SELECT type,name,sql FROM sqlite_master WHERE tbl_name IN ('operation_audit_logs','approval_records') AND sql IS NOT NULL ORDER BY type,name")
        .fetch_all(pool).await.unwrap()
}

async fn legacy(audit_fk: bool, approval_fk: bool) -> (Database, PathBuf) {
    let path = std::env::temp_dir().join(format!("evidence-retention-{}", uuid::Uuid::new_v4()));
    let db = Database::new(path.clone()).await.unwrap();
    sqlx::query("INSERT INTO companies(id,code,name) VALUES('a','A','历史证据企业')")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','a',2026,12,'2026-12-01','2026-12-31')").execute(db.pool()).await.unwrap();
    let mut tx = db.pool().begin().await.unwrap();
    Database::insert_account_codes_for_system(&mut tx, "a", "small_enterprise")
        .await
        .unwrap();
    // Test-only reconstruction of the exact legacy column contract, before seeding historical evidence.
    for (name, _) in EVIDENCE_TRIGGERS {
        sqlx::query(&format!("DROP TRIGGER \"{name}\""))
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    for (table, columns) in EVIDENCE_TABLES {
        sqlx::query(&format!("DROP TABLE {table}"))
            .execute(&mut *tx)
            .await
            .unwrap();
        let fk = match table {
            "operation_audit_logs" if audit_fk => ", FOREIGN KEY(company_id) REFERENCES companies(id)",
            "approval_records" if approval_fk => ", FOREIGN KEY(company_id) REFERENCES companies(id), FOREIGN KEY(period_id) REFERENCES accounting_periods(id)",
            _ => "",
        };
        sqlx::query(&format!("CREATE TABLE {table} ({columns}{fk})"))
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    Database::install_evidence_guards(&mut tx).await.unwrap();
    sqlx::query(
        "CREATE INDEX custom_evidence_action_idx ON operation_audit_logs(action,created_at)",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("CREATE TRIGGER custom_evidence_insert_guard BEFORE INSERT ON operation_audit_logs WHEN NEW.action='reject-fixture' BEGIN SELECT RAISE(ABORT,'custom-guard'); END").execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();
    sqlx::query("INSERT INTO operation_audit_logs(rowid,id,company_id,module_name,action,detail,operator,created_at) VALUES(42,'old-audit','a','旧模块','旧动作',?,NULL,'legacy-unverified-time'),(88,'global-audit',NULL,'机构','历史全局动作',NULL,'历史操作人','2000-01-01 00:00:00')")
        .bind("带换行\n和特殊值\0的原始文本").execute(db.pool()).await.unwrap();
    for (id, status, allow, reason, suggestion, actor, at) in [
        ("pending", "pending", 0, None, None, None, None),
        (
            "approved",
            "approved",
            1,
            None,
            None,
            Some("历史批准人"),
            Some("old-approved-at"),
        ),
        (
            "rejected",
            "rejected",
            0,
            Some("保留原拒绝原因"),
            Some("pending_review"),
            Some("历史拒绝人"),
            Some("old-rejected-at"),
        ),
        (
            "expired",
            "expired",
            0,
            None,
            None,
            Some("历史到期任务"),
            Some("old-expired-at"),
        ),
    ] {
        sqlx::query("INSERT INTO approval_records(rowid,id,company_id,period,period_id,action_code,authorization_level,initiator_kind,status,allow_similar_draft,decision_reason,rule_suggestion_status,created_by,decided_by,decided_at,created_at,updated_at,target_ids_json,summary_json,evidence_refs_json,snapshot_fingerprint) VALUES(?,?,'a','2026-12','p','suggest_voucher_draft','L1','agent',?,?,?,?,'原创建人',?,?,'legacy-created-at','legacy-updated-at','[\"source-中文\"]','{\"count\":2}','[\"原始引用\"]','original-fingerprint')")
            .bind(100+rows(db.pool(),"approval_records").await.len() as i64*10).bind(id).bind(status).bind(allow).bind(reason).bind(suggestion).bind(actor).bind(at)
            .execute(db.pool()).await.unwrap();
    }
    (db, path)
}

async fn protected(pool: &DbPool) {
    let mut c = pool.acquire().await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("PRAGMA foreign_keys")
            .fetch_one(&mut *c)
            .await
            .unwrap(),
        1
    );
    for (table, _) in EVIDENCE_TABLES {
        assert!(!Database::evidence_has_foreign_keys(&mut c, table)
            .await
            .unwrap());
    }
    drop(c);
    for sql in [
        "DELETE FROM operation_audit_logs WHERE id='old-audit'",
        "UPDATE operation_audit_logs SET detail='tampered' WHERE id='old-audit'",
        "INSERT OR REPLACE INTO operation_audit_logs SELECT * FROM operation_audit_logs WHERE id='old-audit'",
        "DELETE FROM approval_records WHERE id='pending'",
        "UPDATE approval_records SET status='approved',summary_json='{}',decided_by='changed',decided_at='now' WHERE id='pending'",
        "UPDATE approval_records SET updated_at='changed' WHERE id='approved'",
        "INSERT OR REPLACE INTO approval_records SELECT * FROM approval_records WHERE id='pending'",
        "INSERT INTO operation_audit_logs(id,module_name,action) VALUES('custom-rejected','test','reject-fixture')",
    ] { assert!(sqlx::query(sql).execute(pool).await.is_err(),"guard accepted {sql}"); }
    let names: Vec<String> =
        sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type='trigger'")
            .fetch_all(pool)
            .await
            .unwrap();
    for (name, _) in EVIDENCE_TRIGGERS {
        assert!(names.iter().any(|n| n == name));
    }
    for name in [
        "idx_audit_logs_company_module",
        "idx_approval_records_scope",
        "idx_approval_records_fingerprint",
        "custom_evidence_action_idx",
    ] {
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name=?"
            )
            .bind(name)
            .fetch_one(pool)
            .await
            .unwrap(),
            1
        );
    }
    assert!(sqlx::query("INSERT INTO approval_records(id,company_id,period,period_id,action_code,authorization_level,initiator_kind,snapshot_fingerprint,created_by) VALUES('invalid','a','0000-12','p','suggest_voucher_draft','L1','agent','fingerprint','actor')").execute(pool).await.is_err());
    let mut decision = pool.begin().await.unwrap();
    assert_eq!(sqlx::query("UPDATE approval_records SET status='approved',allow_similar_draft=1,decided_by='actual-reviewer',decided_at='now' WHERE id='pending'").execute(&mut *decision).await.unwrap().rows_affected(),1);
    assert!(
        sqlx::query("UPDATE approval_records SET updated_at='changed' WHERE id='pending'")
            .execute(&mut *decision)
            .await
            .is_err()
    );
    decision.rollback().await.unwrap();
}

#[tokio::test]
async fn evidence_retention_legacy_foreign_keys_upgrade_losslessly_and_reopen_idempotently() {
    for (audit_fk, approval_fk) in [(true, true), (true, false), (false, true)] {
        let (db, path) = legacy(audit_fk, approval_fk).await;
        let before_audit = rows(db.pool(), "operation_audit_logs").await;
        let before_approvals = rows(db.pool(), "approval_records").await;
        db.pool().close().await;
        let upgraded = Database::new(path.clone()).await.unwrap();
        assert_eq!(
            rows(upgraded.pool(), "operation_audit_logs").await,
            before_audit
        );
        assert_eq!(
            rows(upgraded.pool(), "approval_records").await,
            before_approvals
        );
        protected(upgraded.pool()).await;
        let schema = objects(upgraded.pool()).await;
        let version: i64 = sqlx::query_scalar("PRAGMA schema_version")
            .fetch_one(upgraded.pool())
            .await
            .unwrap();
        upgraded.pool().close().await;
        let reopened = Database::new(path.clone()).await.unwrap();
        assert_eq!(
            rows(reopened.pool(), "operation_audit_logs").await,
            before_audit
        );
        assert_eq!(
            rows(reopened.pool(), "approval_records").await,
            before_approvals
        );
        assert_eq!(objects(reopened.pool()).await, schema);
        // Test the evidence initializer itself: no DDL changes on its no-foreign-key path.
        let before: i64 = sqlx::query_scalar("PRAGMA schema_version")
            .fetch_one(reopened.pool())
            .await
            .unwrap();
        Database::ensure_immutable_evidence_schema(reopened.pool())
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("PRAGMA schema_version")
                .fetch_one(reopened.pool())
                .await
                .unwrap(),
            before
        );
        assert_eq!(before, version);
        protected(reopened.pool()).await;
        reopened.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "remove upgraded evidence fixture");
    }
}

#[tokio::test]
async fn evidence_retention_rebuild_failure_restores_both_tables_triggers_and_all_rows() {
    let (db, path) = legacy(true, true).await;
    // The second replacement fails after the first table has been rebuilt inside the transaction.
    sqlx::query("CREATE TABLE __p3b2_approval_records(marker TEXT)")
        .execute(db.pool())
        .await
        .unwrap();
    let before_audit = rows(db.pool(), "operation_audit_logs").await;
    let before_approvals = rows(db.pool(), "approval_records").await;
    let before_schema = objects(db.pool()).await;
    assert!(Database::ensure_immutable_evidence_schema(db.pool())
        .await
        .is_err());
    assert_eq!(objects(db.pool()).await, before_schema);
    assert_eq!(rows(db.pool(), "operation_audit_logs").await, before_audit);
    assert_eq!(rows(db.pool(), "approval_records").await, before_approvals);
    let mut c = db.pool().acquire().await.unwrap();
    assert!(
        Database::evidence_has_foreign_keys(&mut c, "operation_audit_logs")
            .await
            .unwrap()
    );
    assert!(
        Database::evidence_has_foreign_keys(&mut c, "approval_records")
            .await
            .unwrap()
    );
    drop(c);
    assert!(
        sqlx::query("DELETE FROM operation_audit_logs WHERE id='old-audit'")
            .execute(db.pool())
            .await
            .is_err()
    );
    assert!(
        sqlx::query("DELETE FROM approval_records WHERE id='pending'")
            .execute(db.pool())
            .await
            .is_err()
    );
    sqlx::query("DROP TABLE __p3b2_approval_records")
        .execute(db.pool())
        .await
        .unwrap();
    Database::ensure_immutable_evidence_schema(db.pool())
        .await
        .unwrap();
    protected(db.pool()).await;
    db.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove failed migration fixture");
}
