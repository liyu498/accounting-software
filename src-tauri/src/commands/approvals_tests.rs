use super::approvals::*;
use crate::db::Database;
use serde_json::{json, Value};
use tauri::Manager;

async fn fixture() -> (
    tauri::App<tauri::test::MockRuntime>,
    Database,
    std::path::PathBuf,
    String,
) {
    let path = std::env::temp_dir().join(format!("approval-core-{}", uuid::Uuid::new_v4()));
    let db = Database::new(path.clone()).await.unwrap();
    for sql in [
        "INSERT INTO companies(id,code,name) VALUES('a','A','审批测试'),('b','B','隔离企业')",
        "INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date) VALUES('p','a',2026,12,'2026-12-01','2026-12-31'),('old','a',2026,11,'2026-11-01','2026-11-30'),('foreign','b',2026,12,'2026-12-01','2026-12-31')",
        "INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES('word','a','J','记'),('foreign-word','b','J','记')",
        "INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date) VALUES('v1','a','p','word','J1',1,'2026-12-01'),('v2','a','p','word','J2',2,'2026-12-02'),('other-period','a','old','word','J3',3,'2026-11-01'),('other-company','b','foreign','foreign-word','J1',1,'2026-12-01')",
        "INSERT INTO tax_declaration_tasks(id,company_id,period,tax_type,form_name) VALUES('tax-task','a','2026-12','vat','审批测试申报表')",
    ] { sqlx::query(sql).execute(db.pool()).await.unwrap(); }
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    (app, db, path, token)
}
fn input(code: &str) -> Value {
    let ids = match code {
        "approve_voucher"
        | "reverse_approve_voucher"
        | "reverse_voucher"
        | "restore_voucher"
        | "permanent_delete_voucher" => json!(["v1", "v2"]),
        "close_period" | "reopen_period" | "agency_batch_close_period" => json!(["p"]),
        "submit_tax_declaration" => json!(["tax-task"]),
        "delete_company_vouchers" => json!(["a"]),
        _ => json!(["draft-source"]),
    };
    json!({"company_id":"a","period":"2026-12","period_id":"p","action_code":code,"target_ids_json":ids.to_string(),"summary_json":"{\"count\":2}","evidence_refs_json":"[\"invoice-ref\"]","snapshot_fingerprint":"source-v1"})
}
fn decision(row: &ApprovalRecord, status: &str) -> Value {
    json!({"id":row.id,"expected_company_id":row.company_id,"expected_period":row.period,"expected_snapshot_fingerprint":row.snapshot_fingerprint,"decision":status,"decision_reason":"人工核查原因"})
}
fn l1_input(company: &str, code: &str, enabled: bool) -> SetAgentL1AutoAllowInput {
    SetAgentL1AutoAllowInput {
        company_id: company.into(),
        action_code: code.into(),
        enabled,
    }
}
#[tokio::test]
async fn l1_policy_defaults_persist_and_audit_without_allowing_other_levels() {
    let (app, db, path, token) = fixture().await;
    let initial = get_agent_l1_auto_allow_policies("a".into(), token.clone(), app.state())
        .await
        .unwrap();
    assert_eq!(initial.len(), 2);
    assert!(initial
        .iter()
        .all(|p| !p.enabled && p.updated_by.is_none() && p.updated_at.is_none()));
    for enabled in [true, false] {
        let row = set_agent_l1_auto_allow_policy(
            l1_input("a", "suggest_voucher_draft", enabled),
            token.clone(),
            app.state(),
        )
        .await
        .unwrap();
        assert_eq!(row.enabled, enabled);
        assert!(row.updated_by.unwrap().contains("实际调汇复核人"));
        assert!(row.updated_at.is_some());
    }
    let logs:Vec<(String,String,String,String,String)>=sqlx::query_as("SELECT module_name,object_ref,risk_level,result,detail FROM operation_audit_logs WHERE action='更新 L1 自动放行策略' ORDER BY rowid").fetch_all(db.pool()).await.unwrap();
    assert_eq!(logs.len(), 2);
    for (index, log) in logs.iter().enumerate() {
        assert_eq!(
            (&log.0, &log.1, &log.2, &log.3),
            (
                &"智能体授权".into(),
                &"a:suggest_voucher_draft".into(),
                &"medium".into(),
                &"success".into()
            )
        );
        assert_eq!(
            serde_json::from_str::<Value>(&log.4).unwrap(),
            json!({"action_code":"suggest_voucher_draft","enabled":index==0})
        );
    }
    for p in policies().iter().filter(|p| p.authorization_level != "L1") {
        assert!(set_agent_l1_auto_allow_policy(
            l1_input("a", &p.action_code, true),
            token.clone(),
            app.state()
        )
        .await
        .unwrap_err()
        .contains("仅 L1"));
    }
    assert!(set_agent_l1_auto_allow_policy(
        l1_input("a", "unknown", true),
        token.clone(),
        app.state()
    )
    .await
    .is_err());
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM agent_l1_auto_allow_policies")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        1
    );
    for company in ["", "missing", "b"] {
        if company == "b" {
            sqlx::query("UPDATE companies SET is_active=0 WHERE id='b'")
                .execute(db.pool())
                .await
                .unwrap();
        }
        assert!(
            get_agent_l1_auto_allow_policies(company.into(), token.clone(), app.state())
                .await
                .is_err()
        );
        assert!(set_agent_l1_auto_allow_policy(
            l1_input(company, "suggest_voucher_draft", true),
            token.clone(),
            app.state()
        )
        .await
        .is_err());
    }
    let mut tx = db.pool().begin().await.unwrap();
    for company in ["a", "b"] {
        Database::insert_account_codes_for_system(&mut tx,company,"small_enterprise").await.unwrap();
    }
    tx.commit().await.unwrap();
    drop(app);
    db.pool().close().await;
    let reopened = Database::new(path.clone()).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT enabled FROM agent_l1_auto_allow_policies WHERE company_id='a'"
        )
        .fetch_one(reopened.pool())
        .await
        .unwrap(),
        0
    );
    super::currency_valuation_tests::cleanup(reopened, path).await;
}
#[tokio::test]
async fn l1_policies_require_edit_and_assigned_company_and_roll_back_failed_audits() {
    let (app, db, path, token) = fixture().await;
    sqlx::query("CREATE TRIGGER fail_l1_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.action='更新 L1 自动放行策略' BEGIN SELECT RAISE(ABORT,'policy-audit-failed'); END").execute(db.pool()).await.unwrap();
    assert!(set_agent_l1_auto_allow_policy(
        l1_input("a", "suggest_voucher_draft", true),
        token.clone(),
        app.state()
    )
    .await
    .unwrap_err()
    .contains("policy-audit-failed"));
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM agent_l1_auto_allow_policies")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        0
    );
    sqlx::query("DROP TRIGGER fail_l1_audit")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE users SET role='accountant',role_id=NULL WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO user_companies(id,user_id,company_id) VALUES('l1-assignment','reval-user','a')").execute(db.pool()).await.unwrap();
    assert_eq!(
        get_agent_l1_auto_allow_policies("a".into(), token.clone(), app.state())
            .await
            .unwrap()
            .len(),
        2
    );
    assert!(set_agent_l1_auto_allow_policy(
        l1_input("a", "suggest_voucher_draft", true),
        token.clone(),
        app.state()
    )
    .await
    .is_err());
    assert!(
        get_agent_l1_auto_allow_policies("b".into(), token.clone(), app.state())
            .await
            .is_err()
    );
    sqlx::query("UPDATE users SET role='manager' WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(set_agent_l1_auto_allow_policy(
        l1_input("b", "suggest_voucher_draft", true),
        token.clone(),
        app.state()
    )
    .await
    .is_err());
    assert!(
        set_agent_l1_auto_allow_policy(
            l1_input("a", "suggest_voucher_draft", true),
            token,
            app.state()
        )
        .await
        .unwrap()
        .enabled
    );
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}
#[tokio::test]
async fn l1_approval_and_policy_commit_atomically_and_reject_late_policy_mutation() {
    let (app, db, path, token) = fixture().await;
    let row = create_approval_record(
        serde_json::from_value(input("suggest_voucher_draft")).unwrap(),
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    let mut request = decision(&row, "approved");
    request["allow_similar_draft"] = json!(true);
    for (name,statement) in [
        ("fail_grant_audit","CREATE TRIGGER fail_grant_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.action='决策智能体审批' BEGIN SELECT RAISE(ABORT,'decision-audit-failed'); END"),
        ("tamper_grant_audit","CREATE TRIGGER tamper_grant_audit AFTER INSERT ON operation_audit_logs WHEN NEW.action='决策智能体审批' BEGIN UPDATE agent_l1_auto_allow_policies SET enabled=0 WHERE company_id=NEW.company_id; END"),
    ] {
        sqlx::query(statement).execute(db.pool()).await.unwrap();
        assert!(decide_approval_record(serde_json::from_value(request.clone()).unwrap(),token.clone(),app.state()).await.is_err());
        assert_eq!(sqlx::query_scalar::<_,String>("SELECT status FROM approval_records WHERE id=?").bind(&row.id).fetch_one(db.pool()).await.unwrap(),"pending");
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM agent_l1_auto_allow_policies").fetch_one(db.pool()).await.unwrap(),0);
        sqlx::query(&format!("DROP TRIGGER {name}")).execute(db.pool()).await.unwrap();
    }
    decide_approval_record(
        serde_json::from_value(request).unwrap(),
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    let grants = get_agent_l1_auto_allow_policies("a".into(), token.clone(), app.state())
        .await
        .unwrap();
    assert!(
        grants
            .iter()
            .find(|p| p.action_code == row.action_code)
            .unwrap()
            .enabled
    );
    assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM operation_audit_logs WHERE object_ref=? AND action='决策智能体审批'").bind(&row.id).fetch_one(db.pool()).await.unwrap(),1);
    set_agent_l1_auto_allow_policy(
        l1_input("a", "suggest_voucher_draft", false),
        token,
        app.state(),
    )
    .await
    .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT allow_similar_draft FROM approval_records WHERE id=?")
            .bind(&row.id)
            .fetch_one(db.pool())
            .await
            .unwrap(),
        1
    );
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}
#[test]
fn policies_are_single_source_and_local_export_is_l0() {
    let policies = policies();
    assert_eq!(policies.len(), 17);
    for (level, count) in [("L0", 4), ("L1", 2), ("L2", 7), ("L3", 4)] {
        assert_eq!(
            policies
                .iter()
                .filter(|p| p.authorization_level == level)
                .count(),
            count
        );
    }
    assert_eq!(
        policies
            .iter()
            .find(|p| p.action_code == "export_local_report")
            .unwrap()
            .authorization_level,
        "L0"
    );
    assert!(policies.iter().all(
        |p| p.supports_similar_draft == (p.authorization_level == "L1")
            && p.requires_second_confirmation == (p.authorization_level == "L3")
    ));
    assert_eq!(
        policies
            .iter()
            .map(|p| &p.action_code)
            .collect::<std::collections::HashSet<_>>()
            .len(),
        17
    );
}
#[tokio::test]
async fn every_approval_action_records_decisions_without_executing_business_operations() {
    let (app, db, path, token) = fixture().await;
    let before: Vec<(String, String)> =
        sqlx::query_as("SELECT id,status FROM vouchers ORDER BY id")
            .fetch_all(db.pool())
            .await
            .unwrap();
    for p in policies().iter().filter(|p| p.authorization_level != "L0") {
        let row = create_approval_record(
            serde_json::from_value(input(&p.action_code)).unwrap(),
            token.clone(),
            app.state(),
        )
        .await
        .unwrap();
        let mut request = decision(&row, "approved");
        request["second_confirmation"] = json!(p.requires_second_confirmation);
        let mut forged = request.clone();
        forged["always_allow"] = json!(true);
        assert!(serde_json::from_value::<DecideApprovalInput>(forged).is_err());
        let saved = decide_approval_record(
            serde_json::from_value(request).unwrap(),
            token.clone(),
            app.state(),
        )
        .await
        .unwrap();
        assert_eq!(saved.authorization_level, p.authorization_level);
        assert_eq!(saved.status, "approved");
    }
    assert_eq!(
        sqlx::query_as::<_, (String, String)>("SELECT id,status FROM vouchers ORDER BY id")
            .fetch_all(db.pool())
            .await
            .unwrap(),
        before
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM accounting_periods WHERE status<>'open'"
        )
        .fetch_one(db.pool())
        .await
        .unwrap(),
        0
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT declaration_status FROM tax_declaration_tasks WHERE id='tax-task'"
        )
        .fetch_one(db.pool())
        .await
        .unwrap(),
        "draft"
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM approval_records WHERE status='approved'"
        )
        .fetch_one(db.pool())
        .await
        .unwrap(),
        13
    );
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}
#[tokio::test]
async fn creation_derives_level_and_rejects_invalid_scope_payloads_and_l0() {
    let (app, db, path, token) = fixture().await;
    assert_eq!(
        get_agent_action_policies(token.clone(), app.state())
            .await
            .unwrap()
            .len(),
        17
    );
    for (field, value) in [
        ("company_id", json!("b")),
        ("period_id", json!("old")),
        ("period", json!("2026-13")),
        ("action_code", json!("unknown")),
        ("action_code", json!("export_local_report")),
        ("target_ids_json", json!("[\"v1\",\"other-company\"]")),
        ("target_ids_json", json!("[\"v1\",\"other-period\"]")),
        ("target_ids_json", json!("[\"v1\",\"v1\"]")),
        ("summary_json", json!("{\"rows\":[1,2]}")),
        ("summary_json", json!("[]")),
        ("evidence_refs_json", json!("{}")),
        ("snapshot_fingerprint", json!(" ")),
    ] {
        let mut request = input("approve_voucher");
        request[field] = value;
        assert!(
            create_approval_record(
                serde_json::from_value(request).unwrap(),
                token.clone(),
                app.state()
            )
            .await
            .is_err(),
            "accepted field {field}"
        );
    }
    for field in [
        "authorization_level",
        "initiator_kind",
        "created_by",
        "allow_similar_draft",
        "always_allow",
    ] {
        let mut request = input("suggest_voucher_draft");
        request[field] = json!("forged");
        assert!(serde_json::from_value::<CreateApprovalInput>(request).is_err());
    }
    let row = create_approval_record(
        serde_json::from_value(input("approve_voucher")).unwrap(),
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    assert_eq!(row.authorization_level, "L2");
    assert_eq!(row.initiator_kind, "agent");
    assert_eq!(row.allow_similar_draft, 0);
    assert!(row.created_by.contains("实际调汇复核人"));
    assert!(
        get_approval_records("a".into(), None, None, None, "invalid".into(), app.state())
            .await
            .is_err()
    );
    assert_eq!(
        get_approval_records(
            "a".into(),
            Some("2026-12".into()),
            Some("pending".into()),
            Some("approve_voucher".into()),
            token,
            app.state()
        )
        .await
        .unwrap(),
        vec![row]
    );
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}
#[tokio::test]
async fn decisions_enforce_context_levels_second_confirmation_and_single_use() {
    let (app, db, path, token) = fixture().await;
    for code in [
        "suggest_voucher_draft",
        "approve_voucher",
        "delete_company_vouchers",
    ] {
        let row = create_approval_record(
            serde_json::from_value(input(code)).unwrap(),
            token.clone(),
            app.state(),
        )
        .await
        .unwrap();
        for (field, value) in [
            ("expected_company_id", json!("b")),
            ("expected_period", json!("2026-11")),
            ("expected_snapshot_fingerprint", json!("stale")),
            ("decision", json!("pending")),
        ] {
            let mut request = decision(&row, "approved");
            request[field] = value;
            assert!(decide_approval_record(
                serde_json::from_value(request).unwrap(),
                token.clone(),
                app.state()
            )
            .await
            .is_err());
        }
        let mut request = decision(&row, "approved");
        request["allow_similar_draft"] = json!(true);
        request["second_confirmation"] = json!(true);
        if row.authorization_level != "L1" {
            assert!(decide_approval_record(
                serde_json::from_value(request.clone()).unwrap(),
                token.clone(),
                app.state()
            )
            .await
            .is_err());
            request["allow_similar_draft"] = json!(false);
        }
        if row.authorization_level == "L3" {
            request["second_confirmation"] = json!(false);
            assert!(decide_approval_record(
                serde_json::from_value(request.clone()).unwrap(),
                token.clone(),
                app.state()
            )
            .await
            .is_err());
            request["second_confirmation"] = json!(true);
        }
        let saved = decide_approval_record(
            serde_json::from_value(request.clone()).unwrap(),
            token.clone(),
            app.state(),
        )
        .await
        .unwrap();
        assert_eq!(saved.status, "approved");
        assert_eq!(
            saved.allow_similar_draft,
            i64::from(row.authorization_level == "L1")
        );
        assert!(saved.decided_by.is_some());
        assert!(decide_approval_record(
            serde_json::from_value(request).unwrap(),
            token.clone(),
            app.state()
        )
        .await
        .is_err());
        let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM operation_audit_logs WHERE object_ref=? AND action='决策智能体审批'").bind(&row.id).fetch_one(db.pool()).await.unwrap();
        assert_eq!(count, 1);
    }
    let row = create_approval_record(
        serde_json::from_value(input("suggest_invoice_bank_matching")).unwrap(),
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    let mut reject = decision(&row, "rejected");
    reject["decision_reason"] = json!(" ");
    assert!(decide_approval_record(
        serde_json::from_value(reject.clone()).unwrap(),
        token.clone(),
        app.state()
    )
    .await
    .is_err());
    sqlx::query("INSERT INTO matching_rules(id,company_id,rule_scope,name,condition_text,action_text) VALUES('live-rule','a','invoice','现行规则','保留条件','保留动作')").execute(db.pool()).await.unwrap();
    let before: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT id,condition_text,action_text,is_enabled FROM matching_rules ORDER BY id",
    )
    .fetch_all(db.pool())
    .await
    .unwrap();
    reject["decision_reason"] = json!(" 不采用此建议 ");
    let rejected =
        decide_approval_record(serde_json::from_value(reject).unwrap(), token, app.state())
            .await
            .unwrap();
    assert_eq!(
        rejected.rule_suggestion_status.as_deref(),
        Some("pending_review")
    );
    assert_eq!(rejected.decision_reason.as_deref(), Some("不采用此建议"));
    assert_eq!(
        sqlx::query_as::<_, (String, String, String, i64)>(
            "SELECT id,condition_text,action_text,is_enabled FROM matching_rules ORDER BY id"
        )
        .fetch_all(db.pool())
        .await
        .unwrap(),
        before
    );
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn legacy_schema_upgrade_preserves_audit_and_reopens_idempotently() {
    let (app, db, path, token) = fixture().await;
    let mut tx = db.pool().begin().await.unwrap();
    for company in ["a", "b"] {
        Database::insert_account_codes_for_system(&mut tx, company, "small_enterprise")
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
    // Reproduce the pre-P3-B schema without altering any production migration path.
    for sql in [
        "DROP TABLE approval_records",
        "DROP TRIGGER trg_operation_audit_logs_no_delete",
        "DROP TRIGGER trg_operation_audit_logs_no_update",
        "DROP TRIGGER trg_operation_audit_logs_no_replace",
        "INSERT INTO operation_audit_logs(id,company_id,module_name,action,created_at) VALUES('legacy','a','历史模块','原始动作','legacy-unverified-time')",
    ] { sqlx::query(sql).execute(db.pool()).await.unwrap(); }
    drop(app);
    db.pool().close().await;
    let migrated = Database::new(path.clone()).await.unwrap();
    let app = tauri::test::mock_app();
    app.manage(migrated.clone());
    let row = create_approval_record(
        serde_json::from_value(input("suggest_voucher_draft")).unwrap(),
        token,
        app.state(),
    )
    .await
    .unwrap();
    drop(app);
    migrated.pool().close().await;
    let reopened = Database::new(path.clone()).await.unwrap();
    assert_eq!(
        sqlx::query_as::<_, ApprovalRecord>("SELECT * FROM approval_records WHERE id=?")
            .bind(&row.id)
            .fetch_one(reopened.pool())
            .await
            .unwrap(),
        row
    );
    assert_eq!(
        sqlx::query_as::<_, (String, String, String)>(
            "SELECT module_name,action,created_at FROM operation_audit_logs WHERE id='legacy'"
        )
        .fetch_one(reopened.pool())
        .await
        .unwrap(),
        (
            "历史模块".into(),
            "原始动作".into(),
            "legacy-unverified-time".into()
        )
    );
    assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND (name LIKE 'trg_approval_records_%' OR name LIKE 'trg_operation_audit_logs_%')").fetch_one(reopened.pool()).await.unwrap(), 6);
    assert!(
        sqlx::query("DELETE FROM operation_audit_logs WHERE id='legacy'")
            .execute(reopened.pool())
            .await
            .is_err()
    );
    super::currency_valuation_tests::cleanup(reopened, path).await;
}
#[tokio::test]
async fn sqlite_guards_freeze_all_snapshot_fields_and_reject_replacement() {
    let (app, db, path, token) = fixture().await;
    let row = create_approval_record(
        serde_json::from_value(input("suggest_voucher_draft")).unwrap(),
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    for (field, value) in [
        ("id", "'new-id'"),
        ("company_id", "'b'"),
        ("period", "'2026-11'"),
        ("period_id", "'old'"),
        ("action_code", "'close_period'"),
        ("authorization_level", "'L3'"),
        ("initiator_kind", "'human'"),
        ("target_ids_json", "'[\"changed\"]'"),
        ("summary_json", "'{\"changed\":true}'"),
        ("evidence_refs_json", "'[\"changed\"]'"),
        ("snapshot_fingerprint", "'changed'"),
        ("created_by", "'changed'"),
        ("created_at", "'changed'"),
    ] {
        let sql=format!("UPDATE approval_records SET {field}={value},status='approved',decided_by='actor',decided_at='now' WHERE id=?");
        let error = sqlx::query(&sql)
            .bind(&row.id)
            .execute(db.pool())
            .await
            .unwrap_err();
        assert!(
            error.to_string().contains("不可变决策"),
            "field {field}: {error}"
        );
    }
    for statement in [
        "DELETE FROM approval_records WHERE id=?",
        "UPDATE approval_records SET updated_at='changed' WHERE id=?",
        "INSERT OR REPLACE INTO approval_records SELECT * FROM approval_records WHERE id=?",
    ] {
        assert!(sqlx::query(statement)
            .bind(&row.id)
            .execute(db.pool())
            .await
            .is_err());
    }
    sqlx::query("UPDATE approval_records SET status='expired',decided_by='expiry-service',decided_at=datetime('now') WHERE id=?").bind(&row.id).execute(db.pool()).await.unwrap();
    assert!(
        sqlx::query("UPDATE approval_records SET status='approved' WHERE id=?")
            .bind(&row.id)
            .execute(db.pool())
            .await
            .is_err()
    );
    assert!(decide_approval_record(
        serde_json::from_value(decision(&row, "approved")).unwrap(),
        token,
        app.state()
    )
    .await
    .is_err());
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}
#[tokio::test]
async fn decision_and_audit_roll_back_together_and_concurrent_decisions_cannot_repeat() {
    let (app, db, path, token) = fixture().await;
    let row = create_approval_record(
        serde_json::from_value(input("suggest_voucher_draft")).unwrap(),
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    sqlx::query("CREATE TRIGGER reject_approval_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.action='决策智能体审批' BEGIN SELECT RAISE(ABORT,'audit-failed'); END").execute(db.pool()).await.unwrap();
    assert!(decide_approval_record(
        serde_json::from_value(decision(&row, "approved")).unwrap(),
        token.clone(),
        app.state()
    )
    .await
    .is_err());
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT status FROM approval_records WHERE id=?")
            .bind(&row.id)
            .fetch_one(db.pool())
            .await
            .unwrap(),
        "pending"
    );
    sqlx::query("DROP TRIGGER reject_approval_audit")
        .execute(db.pool())
        .await
        .unwrap();
    let request = decision(&row, "approved");
    let (a, b) = tokio::join!(
        decide_approval_record(
            serde_json::from_value(request.clone()).unwrap(),
            token.clone(),
            app.state()
        ),
        decide_approval_record(
            serde_json::from_value(request).unwrap(),
            token.clone(),
            app.state()
        )
    );
    assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1);
    assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM operation_audit_logs WHERE object_ref=? AND action='决策智能体审批'").bind(&row.id).fetch_one(db.pool()).await.unwrap(),1);
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}
#[tokio::test]
async fn commands_enforce_base_resource_and_company_assignment_permissions() {
    let (app, db, path, token) = fixture().await;
    let row = create_approval_record(
        serde_json::from_value(input("permanent_delete_voucher")).unwrap(),
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO roles(id,name,code) VALUES('approval-role','审批测试角色','approval-custom')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE users SET role='custom',role_id='approval-role' WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    for (resource, action) in [
        ("settings", "view"),
        ("vouchers", "create"),
        ("vouchers", "approve"),
    ] {
        sqlx::query("INSERT INTO role_permissions(id,role_id,resource,action) VALUES(?,'approval-role',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(resource).bind(action).execute(db.pool()).await.unwrap();
    }
    assert!(
        get_approval_records("a".into(), None, None, None, token.clone(), app.state())
            .await
            .is_err()
    );
    sqlx::query(
        "INSERT INTO user_companies(id,user_id,company_id) VALUES('assignment','reval-user','a')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    assert_eq!(
        get_approval_records("a".into(), None, None, None, token.clone(), app.state())
            .await
            .unwrap()
            .len(),
        1
    );
    assert!(
        get_approval_records("b".into(), None, None, None, token.clone(), app.state())
            .await
            .is_err()
    );
    let mut request = decision(&row, "approved");
    request["second_confirmation"] = json!(true);
    assert!(decide_approval_record(
        serde_json::from_value(request.clone()).unwrap(),
        token.clone(),
        app.state()
    )
    .await
    .is_err());
    sqlx::query("INSERT INTO role_permissions(id,role_id,resource,action) VALUES('delete-grant','approval-role','vouchers','delete')").execute(db.pool()).await.unwrap();
    assert!(
        decide_approval_record(serde_json::from_value(request).unwrap(), token, app.state())
            .await
            .is_ok()
    );
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}
