use super::agency;
use crate::db::Database;
use tauri::Manager;

async fn fixture() -> (Database, std::path::PathBuf) {
    let path = std::env::temp_dir().join(format!("agency-closing-{}", uuid::Uuid::new_v4()));
    let db = Database::new(path.clone()).await.unwrap();
    for (id, code, name) in [
        ("good", "G", "结账通过企业"),
        ("draft", "D", "草稿待处理企业"),
        ("missing", "M", "未建账期企业"),
        ("deleted", "X", "已删除企业"),
    ] {
        sqlx::query("INSERT INTO companies(id,code,name,accounting_system,is_deleted) VALUES(?,?,?,'small_enterprise',?)").bind(id).bind(code).bind(name).bind(i32::from(id=="deleted")).execute(db.pool()).await.unwrap();
    }
    for id in ["good", "draft"] {
        for (sql,bindings) in [
            ("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES(?1||'-jan',?1,2026,1,'2026-01-01','2026-01-31','closed'),(?1||'-feb',?1,2026,2,'2026-02-01','2026-02-28','open')",true),
            ("INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES(?1||'-word',?1,'记','记')",true),
            ("INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,is_detail) VALUES(?1,'1001','现金','asset','debit',1),(?1,'2001','短期借款','liability','credit',1),(?1,'3103','本年利润','equity','credit',1)",true),
            ("INSERT INTO account_balances(id,period_id,account_code) VALUES(?1||'-cash',?1||'-feb','1001'),(?1||'-loan',?1||'-feb','2001')",true),
            ("INSERT INTO settlement_rules(id,company_id,name,rule_type,target_account_code,is_enabled) VALUES(?1||'-rule',?1,'损益结转','profit_loss','3103',1)",true),
        ] {assert!(bindings);sqlx::query(sql).bind(id).execute(db.pool()).await.unwrap();}
    }
    sqlx::query("INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,total_debit,total_credit) VALUES('pending','draft','draft-feb','draft-word','记-1',1,'2026-02-28','draft',0.29,0.29)").execute(db.pool()).await.unwrap();
    sqlx::query("INSERT INTO agency_batch_tasks(id,task_type,task_name,period,customer_scope,status,risk_level,requires_approval) VALUES('close','closing_precheck','批量结账预检','2026-02','待结账客户','queued','high',1)").execute(db.pool()).await.unwrap();
    (db, path)
}

#[tokio::test]
async fn agency_closing_partial_selection_rejects_invalid_ids_and_preserves_exclusions_through_execution(
) {
    let (db, path) = fixture().await;
    sqlx::query("DELETE FROM vouchers WHERE id='pending'")
        .execute(db.pool())
        .await
        .unwrap();
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    agency::run_agency_batch_task_precheck(
        agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    let checked = super::agency_closing::get_agency_closing_precheck("close".into(), app.state())
        .await
        .unwrap();
    assert_eq!(
        checked
            .snapshot
            .as_ref()
            .unwrap()
            .report
            .companies
            .iter()
            .filter(|c| c.can_close)
            .count(),
        2
    );
    for ids in [
        vec![],
        vec!["good", "good"],
        vec!["missing"],
        vec!["unknown"],
        vec!["good", "missing"],
    ] {
        let result = agency::review_agency_batch_task(
            crate::db::ReviewAgencyBatchTaskInput {
                id: "close".into(),
                decision: "approved".into(),
                approved_company_ids: Some(ids.into_iter().map(str::to_string).collect()),
            },
            token.clone(),
            app.state(),
        )
        .await;
        assert!(result.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                "SELECT status FROM agency_batch_tasks WHERE id='close'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            "awaiting_approval"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM agency_batch_task_items WHERE status='excluded'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            0
        );
    }
    agency::review_agency_batch_task(
        crate::db::ReviewAgencyBatchTaskInput {
            id: "close".into(),
            decision: "approved".into(),
            approved_company_ids: Some(vec!["good".into()]),
        },
        token.clone(),
        app.state(),
    )
    .await
    .unwrap();
    let approved = super::agency_closing::get_agency_closing_precheck("close".into(), app.state())
        .await
        .unwrap();
    assert!(approved
        .task
        .result_summary
        .as_deref()
        .unwrap()
        .contains("人工排除1户"));
    let excluded = approved
        .results
        .iter()
        .find(|r| r.company_id == "draft")
        .unwrap();
    assert_eq!(excluded.status, "excluded");
    assert_eq!(
        excluded.result_summary.as_deref(),
        Some("审批时人工排除，本次不结账")
    );
    assert!(excluded.error_message.is_none());
    let detail: String=sqlx::query_scalar("SELECT detail FROM operation_audit_logs WHERE action='审批结账财务预检' AND object_ref='close'").fetch_one(db.pool()).await.unwrap();
    let detail: serde_json::Value = serde_json::from_str(&detail).unwrap();
    assert_eq!(detail["approved_company_ids"], serde_json::json!(["good"]));
    assert_eq!(detail["excluded_company_ids"], serde_json::json!(["draft"]));
    let before = {
        let mut c = db.pool().acquire().await.unwrap();
        super::currency_revaluation_guard::Scope::all("draft")
            .fingerprint(&mut c)
            .await
            .unwrap()
    };
    agency::run_agency_batch_task(
        crate::db::RunAgencyBatchTaskInput {
            id: "close".into(),
            resume: false,
        },
        token,
        app.state(),
    )
    .await
    .unwrap();
    let completed = super::agency_closing::get_agency_closing_precheck("close".into(), app.state())
        .await
        .unwrap();
    assert_eq!(completed.task.progress_current, 3);
    assert_eq!(
        completed
            .results
            .iter()
            .filter(|r| r.status == "excluded")
            .count(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT status FROM accounting_periods WHERE id='draft-feb'"
        )
        .fetch_one(db.pool())
        .await
        .unwrap(),
        "open"
    );
    let after = {
        let mut c = db.pool().acquire().await.unwrap();
        super::currency_revaluation_guard::Scope::all("draft")
            .fingerprint(&mut c)
            .await
            .unwrap()
    };
    assert_eq!(before, after);
    if let Ok(target) = std::env::var("AGENCY_CLOSING_PARTIAL_FIXTURE_PATH") {
        std::fs::write(target,serde_json::to_vec_pretty(&serde_json::json!({"partial_checked":checked,"partial_approved":approved,"partial_completed":completed})).unwrap()).unwrap();
    }
    drop(app);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_partial_scope_cannot_be_reincluded_and_resume_leaves_excluded_periods_open()
{
    for mode in ["tamper", "resume", "execute", "audit-failure"] {
        let (db, path) = fixture().await;
        sqlx::query("DELETE FROM vouchers WHERE id='pending'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("UPDATE companies SET is_active=0 WHERE id='missing'")
            .execute(db.pool())
            .await
            .unwrap();
        let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
        agency::run_agency_batch_task_precheck(
            agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
            token.clone(),
            app.state(),
        )
        .await
        .unwrap();
        if mode == "audit-failure" {
            sqlx::query("CREATE TRIGGER reinstate_excluded AFTER INSERT ON operation_audit_logs WHEN NEW.action='审批结账财务预检' BEGIN UPDATE agency_batch_task_items SET status='prechecked' WHERE company_id='draft'; END").execute(db.pool()).await.unwrap();
        }
        let result = agency::review_agency_batch_task(
            crate::db::ReviewAgencyBatchTaskInput {
                id: "close".into(),
                decision: "approved".into(),
                approved_company_ids: Some(vec!["good".into()]),
            },
            token.clone(),
            app.state(),
        )
        .await;
        if mode == "audit-failure" {
            assert!(result.is_err());
            assert_eq!(
                sqlx::query_scalar::<_, i64>(
                    "SELECT COUNT(*) FROM operation_audit_logs WHERE action='审批结账财务预检'"
                )
                .fetch_one(db.pool())
                .await
                .unwrap(),
                0
            );
            assert_eq!(
                sqlx::query_scalar::<_, String>(
                    "SELECT status FROM agency_batch_tasks WHERE id='close'"
                )
                .fetch_one(db.pool())
                .await
                .unwrap(),
                "awaiting_approval"
            );
        } else {
            result.unwrap();
            if mode == "tamper" {
                sqlx::query("UPDATE agency_batch_task_items SET status='prechecked' WHERE company_id='draft'").execute(db.pool()).await.unwrap();
            }
            if mode == "resume" {
                sqlx::query("UPDATE agency_batch_tasks SET status='processing' WHERE id='close'")
                    .execute(db.pool())
                    .await
                    .unwrap();
                sqlx::query("UPDATE agency_batch_task_items SET status='processing' WHERE company_id='good'").execute(db.pool()).await.unwrap();
            }
            let result = agency::run_agency_batch_task(
                crate::db::RunAgencyBatchTaskInput {
                    id: "close".into(),
                    resume: mode == "resume",
                },
                token,
                app.state(),
            )
            .await;
            if mode == "tamper" {
                assert!(result.is_err());
            } else {
                let result = result.unwrap();
                assert_eq!(result.status, "completed");
                assert_eq!(result.progress_current, 2);
                assert_eq!(
                    sqlx::query_scalar::<_, String>(
                        "SELECT status FROM agency_batch_task_items WHERE company_id='draft'"
                    )
                    .fetch_one(db.pool())
                    .await
                    .unwrap(),
                    "excluded"
                );
                assert_eq!(
                    sqlx::query_scalar::<_, i64>(
                        "SELECT COUNT(*) FROM operation_audit_logs WHERE action='本户结账完成'"
                    )
                    .fetch_one(db.pool())
                    .await
                    .unwrap(),
                    1
                );
            }
        }
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                "SELECT status FROM accounting_periods WHERE id='draft-feb'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            "open"
        );
        drop(app);
        super::currency_valuation_tests::cleanup(db, path).await;
    }
}

#[tokio::test]
async fn agency_closing_precheck_reads_real_companies_and_preserves_financial_records() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    let before = {
        let mut c = db.pool().acquire().await.unwrap();
        super::currency_revaluation_guard::Scope::all("good")
            .fingerprint(&mut c)
            .await
            .unwrap()
    };
    let result = agency::run_agency_batch_task_precheck(
        agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let items = agency::get_agency_batch_task_items("close".into(), app.state::<Database>())
        .await
        .unwrap();
    assert_eq!(
        items.len(),
        3,
        "a precheck must inspect all three actual undeleted companies"
    );
    assert_eq!(result.status, "awaiting_approval");
    assert_eq!(
        items
            .iter()
            .find(|i| i.company_id == "good")
            .unwrap()
            .status,
        "prechecked"
    );
    let draft = items.iter().find(|i| i.company_id == "draft").unwrap();
    assert_eq!(draft.status, "blocked");
    assert!(draft.error_message.as_ref().unwrap().contains("草稿"));
    let missing = items.iter().find(|i| i.company_id == "missing").unwrap();
    assert_eq!(missing.status, "blocked");
    assert!(missing.error_message.as_ref().unwrap().contains("账期"));
    let after = {
        let mut c = db.pool().acquire().await.unwrap();
        super::currency_revaluation_guard::Scope::all("good")
            .fingerprint(&mut c)
            .await
            .unwrap()
    };
    assert_eq!(before, after);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_approval_rejects_changed_financial_sources() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    agency::run_agency_batch_task_precheck(
        agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    sqlx::query("UPDATE account_balances SET opening_debit=1,closing_debit=1 WHERE id='good-cash'")
        .execute(db.pool())
        .await
        .unwrap();
    let result = agency::review_agency_batch_task(
        crate::db::ReviewAgencyBatchTaskInput {
            approved_company_ids: None,
            id: "close".into(),
            decision: "approved".into(),
        },
        token,
        app.state::<Database>(),
    )
    .await;
    assert!(result.unwrap_err().contains("重新预检"));
    let status: String =
        sqlx::query_scalar("SELECT status FROM agency_batch_tasks WHERE id='close'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(status, "awaiting_approval");
    let status: String =
        sqlx::query_scalar("SELECT status FROM accounting_periods WHERE id='good-feb'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(status, "open");
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_execution_rejects_legacy_generic_prechecked_state() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    sqlx::query("UPDATE agency_batch_tasks SET status='prechecked' WHERE id='close'")
        .execute(db.pool())
        .await
        .unwrap();
    let result = agency::run_agency_batch_task(
        crate::db::RunAgencyBatchTaskInput {
            id: "close".into(),
            resume: false,
        },
        token.clone(),
        app.state::<Database>(),
    )
    .await;
    assert!(result.unwrap_err().contains("逐企业财务预检"));
    let status: String =
        sqlx::query_scalar("SELECT status FROM accounting_periods WHERE id='good-feb'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(status, "open");
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_approval_rejects_forged_excluded_execution_result() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    agency::run_agency_batch_task_precheck(
        agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    sqlx::query("UPDATE agency_batch_task_items SET status='completed' WHERE task_id='close' AND company_id='draft'").execute(db.pool()).await.unwrap();
    let result = agency::review_agency_batch_task(
        crate::db::ReviewAgencyBatchTaskInput {
            approved_company_ids: None,
            id: "close".into(),
            decision: "approved".into(),
        },
        token,
        app.state::<Database>(),
    )
    .await;
    assert!(result.unwrap_err().contains("执行记录"));
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_actual_lifecycle_only_closes_the_approved_passing_scope() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    let initial =
        super::agency_closing::get_agency_closing_precheck("close".into(), app.state::<Database>())
            .await
            .unwrap();
    agency::run_agency_batch_task_precheck(
        agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let checked =
        super::agency_closing::get_agency_closing_precheck("close".into(), app.state::<Database>())
            .await
            .unwrap();
    agency::review_agency_batch_task(
        crate::db::ReviewAgencyBatchTaskInput {
            approved_company_ids: None,
            id: "close".into(),
            decision: "approved".into(),
        },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let approved =
        super::agency_closing::get_agency_closing_precheck("close".into(), app.state::<Database>())
            .await
            .unwrap();
    let result = agency::run_agency_batch_task(
        crate::db::RunAgencyBatchTaskInput {
            id: "close".into(),
            resume: false,
        },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(result.status, "completed_with_errors");
    let items = agency::get_agency_batch_task_items("close".into(), app.state::<Database>())
        .await
        .unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(items.iter().filter(|i| i.status == "completed").count(), 1);
    let states: Vec<(String, String)> = sqlx::query_as(
        "SELECT company_id,status FROM accounting_periods WHERE period_month=2 ORDER BY company_id",
    )
    .fetch_all(db.pool())
    .await
    .unwrap();
    assert_eq!(
        states,
        vec![
            ("draft".into(), "open".into()),
            ("good".into(), "closed".into())
        ]
    );
    let completed =
        super::agency_closing::get_agency_closing_precheck("close".into(), app.state::<Database>())
            .await
            .unwrap();
    let created = agency::create_agency_batch_tasks(
        crate::db::CreateAgencyBatchTasksInput {
            period: "2026-02".into(),
            task_types: Some(vec!["closing_precheck".into()]),
        },
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(created.created,1,"a terminal partial closing must allow a new explicitly reviewed task for remaining companies");
    let next_id: String = sqlx::query_scalar(
        "SELECT id FROM agency_batch_tasks WHERE task_type='closing_precheck' AND id!='close'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    let next_initial =
        super::agency_closing::get_agency_closing_precheck(next_id, app.state::<Database>())
            .await
            .unwrap();
    if let Ok(target) = std::env::var("AGENCY_CLOSING_UI_FIXTURE_PATH") {
        std::fs::write(target,serde_json::to_vec_pretty(&serde_json::json!({"initial":initial,"checked":checked,"approved":approved,"completed":completed,"items":items,"next_initial":next_initial})).unwrap()).unwrap();
    }
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_precheck_rolls_back_late_audit_side_effects() {
    for sql in [
        "CREATE TRIGGER bad_precheck AFTER INSERT ON operation_audit_logs WHEN NEW.action='执行结账财务预检' BEGIN UPDATE account_balances SET opening_debit=1,closing_debit=1 WHERE id='good-cash'; END",
        "CREATE TRIGGER bad_precheck AFTER INSERT ON operation_audit_logs WHEN NEW.action='执行结账财务预检' BEGIN UPDATE agency_closing_prechecks SET checked_by='其他人'; END",
        "CREATE TRIGGER bad_precheck BEFORE INSERT ON operation_audit_logs WHEN NEW.action='执行结账财务预检' BEGIN SELECT RAISE(ABORT,'audit failure'); END",
    ] {
        let (db,path)=fixture().await;let (app,token)=super::currency_revaluation_managed_tests::actor(&db).await;
        sqlx::query(sql).execute(db.pool()).await.unwrap();
        assert!(agency::run_agency_batch_task_precheck(agency::RunAgencyBatchTaskPrecheckInput{id:"close".into()},token,app.state::<Database>()).await.is_err());
        let actual:(String,i64,i64,f64)=sqlx::query_as("SELECT (SELECT status FROM agency_batch_tasks WHERE id='close'),(SELECT COUNT(*) FROM agency_closing_prechecks),(SELECT COUNT(*) FROM agency_batch_task_items),(SELECT closing_debit FROM account_balances WHERE id='good-cash')").fetch_one(db.pool()).await.unwrap();assert_eq!(actual,("queued".into(),0,0,0.0));
        super::currency_valuation_tests::cleanup(db,path).await;
    }
}

#[tokio::test]
async fn agency_closing_receipt_failure_rolls_back_the_period_and_its_audits() {
    for statement in [
        "CREATE TRIGGER fail_receipt BEFORE UPDATE ON agency_batch_task_items WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'receipt failure'); END",
        "CREATE TRIGGER fail_receipt AFTER INSERT ON operation_audit_logs WHEN NEW.action='本户结账完成' BEGIN UPDATE accounting_periods SET status='open' WHERE id='good-feb'; END",
    ] {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    agency::run_agency_batch_task_precheck(
        agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    agency::review_agency_batch_task(
        crate::db::ReviewAgencyBatchTaskInput {
            approved_company_ids: None,
            id: "close".into(),
            decision: "approved".into(),
        },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    sqlx::query(statement).execute(db.pool()).await.unwrap();
    let result = agency::run_agency_batch_task(
        crate::db::RunAgencyBatchTaskInput { id: "close".into(), resume: false },
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(result.status, "blocked");
    let actual:(String,i64)=sqlx::query_as("SELECT (SELECT status FROM accounting_periods WHERE id='good-feb'),(SELECT COUNT(*) FROM operation_audit_logs WHERE action IN('结账','本户结账完成'))").fetch_one(db.pool()).await.unwrap();
    assert_eq!(actual, ("open".into(), 0));
    super::currency_valuation_tests::cleanup(db, path).await;
    }
}

#[tokio::test]
async fn agency_closing_atomic_guard_rejects_balanced_but_unreviewed_changes() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    agency::run_agency_batch_task_precheck(
        agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    agency::review_agency_batch_task(
        crate::db::ReviewAgencyBatchTaskInput {
            approved_company_ids: None,
            id: "close".into(),
            decision: "approved".into(),
        },
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let context =
        super::agency_closing::get_agency_closing_precheck("close".into(), app.state::<Database>())
            .await
            .unwrap();
    let saved = context.snapshot.unwrap();
    let row = saved
        .report
        .companies
        .iter()
        .find(|c| c.company_id == "good")
        .unwrap();
    let item = context
        .results
        .iter()
        .find(|r| r.company_id == "good")
        .unwrap();
    let request = super::agency_closing::CloseRequest {
        task_id: "close".into(),
        item_id: item.id.clone(),
        company_id: "good".into(),
        period_id: "good-feb".into(),
        source_fingerprint: row.source_fingerprint.clone().unwrap(),
        snapshot_version: saved.version,
        report_fingerprint: saved.report.fingerprint,
    };
    for sql in [
        "UPDATE agency_batch_tasks SET status='processing' WHERE id='close'",
        "UPDATE agency_batch_task_items SET status='processing' WHERE company_id='good'",
        "UPDATE account_balances SET opening_debit=1,closing_debit=1 WHERE id='good-cash'",
        "UPDATE account_balances SET opening_credit=1,closing_credit=1 WHERE id='good-loan'",
    ] {
        sqlx::query(sql).execute(db.pool()).await.unwrap();
    }
    {
        let mut c = db.pool().acquire().await.unwrap();
        assert!(
            super::periods::build_accounting_reconciliation_on_connection(&mut c, "good-feb")
                .await
                .unwrap()
                .is_reconciled
        );
    }
    let result =
        super::periods::close_period_from_precheck(db.pool(), &request, "实际执行人").await;
    assert!(result.unwrap_err().contains("来源已变化"));
    let actual:(String,f64)=sqlx::query_as("SELECT (SELECT status FROM accounting_periods WHERE id='good-feb'),(SELECT closing_debit FROM account_balances WHERE id='good-cash')").fetch_one(db.pool()).await.unwrap();
    assert_eq!(actual, ("open".into(), 1.0));
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_unknown_currency_sources_remain_unknown_not_zero() {
    let (db, path) = fixture().await;
    for sql in [
        "INSERT INTO currencies(id,company_id,code,name,exchange_rate,is_base) VALUES('base','good','CNY','人民币',1,1),('fx','good','USD','美元',7,0)",
        "INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,total_debit,total_credit) VALUES('bad-fx','good','good-feb','good-word','记-2',2,'2026-02-28','approved',0.29,0.29)",
        "INSERT INTO voucher_entries(id,voucher_id,line_num,account_code,account_name,direction,amount,currency_id) VALUES('fx-line','bad-fx',1,'1001','现金','debit',0.29,'fx'),('other-line','bad-fx',2,'2001','借款','credit',0.29,NULL)",
    ]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
    let (app, _) = super::currency_revaluation_managed_tests::actor(&db).await;
    let context =
        super::agency_closing::get_agency_closing_precheck("close".into(), app.state::<Database>())
            .await
            .unwrap();
    let row = context
        .current
        .companies
        .iter()
        .find(|c| c.company_id == "good")
        .unwrap();
    let fx = row
        .checks
        .iter()
        .find(|c| c.code == "foreign_currency_closing")
        .unwrap();
    assert_eq!(fx.status, "blocked");
    assert_eq!(fx.amount, None);
    assert_eq!(fx.target_amount, None);
    assert_eq!(fx.difference, None);
    assert!(!row.can_close);
    if let Ok(target) = std::env::var("AGENCY_CLOSING_UNKNOWN_FIXTURE_PATH") {
        std::fs::write(target, serde_json::to_vec_pretty(&context).unwrap()).unwrap();
    }
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_resume_skips_committed_companies_and_rechecks_pending_sources() {
    for (changed, finish_all) in [(false, false), (true, false), (false, true)] {
        let (db, path) = fixture().await;
        let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
        sqlx::query("UPDATE vouchers SET is_deleted=1 WHERE id='pending'")
            .execute(db.pool())
            .await
            .unwrap();
        agency::run_agency_batch_task_precheck(
            agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        agency::review_agency_batch_task(
            crate::db::ReviewAgencyBatchTaskInput {
                approved_company_ids: None,
                id: "close".into(),
                decision: "approved".into(),
            },
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let approved = super::agency_closing::get_agency_closing_precheck(
            "close".into(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let saved = approved.snapshot.as_ref().unwrap();
        sqlx::query(
            "UPDATE agency_batch_tasks SET status='processing',progress_current=1 WHERE id='close'",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("UPDATE agency_batch_task_items SET status='processing' WHERE task_id='close' AND status='prechecked'").execute(db.pool()).await.unwrap();
        let first = saved
            .report
            .companies
            .iter()
            .find(|c| c.company_id == "draft")
            .unwrap();
        let item = approved
            .results
            .iter()
            .find(|r| r.company_id == "draft")
            .unwrap();
        let request = super::agency_closing::CloseRequest {
            task_id: "close".into(),
            item_id: item.id.clone(),
            company_id: "draft".into(),
            period_id: "draft-feb".into(),
            source_fingerprint: first.source_fingerprint.clone().unwrap(),
            snapshot_version: saved.version,
            report_fingerprint: saved.report.fingerprint.clone(),
        };
        super::periods::close_period_from_precheck(db.pool(), &request, "中断前实际执行人")
            .await
            .unwrap();
        if finish_all {
            let row = saved
                .report
                .companies
                .iter()
                .find(|c| c.company_id == "good")
                .unwrap();
            let item = approved
                .results
                .iter()
                .find(|r| r.company_id == "good")
                .unwrap();
            let request = super::agency_closing::CloseRequest {
                task_id: "close".into(),
                item_id: item.id.clone(),
                company_id: "good".into(),
                period_id: "good-feb".into(),
                source_fingerprint: row.source_fingerprint.clone().unwrap(),
                snapshot_version: saved.version,
                report_fingerprint: saved.report.fingerprint.clone(),
            };
            super::periods::close_period_from_precheck(db.pool(), &request, "中断前实际执行人")
                .await
                .unwrap();
        }
        if changed {
            for sql in ["UPDATE account_balances SET opening_debit=1,closing_debit=1 WHERE id='good-cash'","UPDATE account_balances SET opening_credit=1,closing_credit=1 WHERE id='good-loan'"]{sqlx::query(sql).execute(db.pool()).await.unwrap();}
        }
        let interrupted = super::agency_closing::get_agency_closing_precheck(
            "close".into(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let resume_input = || {
            serde_json::from_value::<crate::db::RunAgencyBatchTaskInput>(
                serde_json::json!({"id":"close","resume":true}),
            )
            .unwrap()
        };
        assert!(!interrupted.running);
        let result = if !changed && !finish_all {
            let (a, b) = tokio::join!(
                agency::run_agency_batch_task(
                    resume_input(),
                    token.clone(),
                    app.state::<Database>()
                ),
                agency::run_agency_batch_task(
                    resume_input(),
                    token.clone(),
                    app.state::<Database>()
                )
            );
            assert_ne!(
                a.is_ok(),
                b.is_ok(),
                "concurrent resume must not submit twice"
            );
            a.or(b).unwrap()
        } else {
            agency::run_agency_batch_task(resume_input(), token.clone(), app.state::<Database>())
                .await
                .unwrap()
        };
        assert_eq!(result.status, "completed_with_errors");
        let states:Vec<(String,String)>=sqlx::query_as("SELECT company_id,status FROM accounting_periods WHERE period_month=2 ORDER BY company_id").fetch_all(db.pool()).await.unwrap();
        assert_eq!(
            states,
            vec![
                ("draft".into(), "closed".into()),
                (
                    "good".into(),
                    if changed { "open" } else { "closed" }.into()
                )
            ]
        );
        let audits: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM operation_audit_logs WHERE action='结账'")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(audits, if changed { 1 } else { 2 });
        let receipt_actor:String=sqlx::query_scalar("SELECT operator FROM operation_audit_logs WHERE action='本户结账完成' AND json_extract(detail,'$.company_id')='draft'").fetch_one(db.pool()).await.unwrap();
        assert_eq!(receipt_actor, "中断前实际执行人");
        assert!(
            agency::run_agency_batch_task(resume_input(), token, app.state::<Database>())
                .await
                .is_err()
        );
        let resumed = super::agency_closing::get_agency_closing_precheck(
            "close".into(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        if !changed && !finish_all {
            if let Ok(target) = std::env::var("AGENCY_CLOSING_INTERRUPTED_FIXTURE_PATH") {
                std::fs::write(
                    target,
                    serde_json::to_vec_pretty(
                        &serde_json::json!({"interrupted":interrupted,"resumed":resumed}),
                    )
                    .unwrap(),
                )
                .unwrap();
            }
        }
        super::currency_valuation_tests::cleanup(db, path).await;
    }
}

#[tokio::test]
async fn agency_closing_failure_receipt_cannot_change_financial_sources() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    agency::run_agency_batch_task_precheck(
        agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    agency::review_agency_batch_task(
        crate::db::ReviewAgencyBatchTaskInput {
            approved_company_ids: None,
            id: "close".into(),
            decision: "approved".into(),
        },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    for sql in [
        "CREATE TRIGGER fail_close BEFORE UPDATE OF status ON accounting_periods WHEN NEW.status='closed' BEGIN SELECT RAISE(ABORT,'模拟单户结账失败'); END",
        "CREATE TRIGGER alter_failure_audit AFTER INSERT ON operation_audit_logs WHEN NEW.action='本户结账阻断' BEGIN UPDATE account_balances SET opening_debit=1,closing_debit=1 WHERE id='good-cash'; UPDATE account_balances SET opening_credit=1,closing_credit=1 WHERE id='good-loan'; END",
    ] {sqlx::query(sql).execute(db.pool()).await.unwrap();}
    let result = agency::run_agency_batch_task(
        crate::db::RunAgencyBatchTaskInput {
            id: "close".into(),
            resume: false,
        },
        token,
        app.state::<Database>(),
    )
    .await;
    let balances:Vec<(f64,f64)>=sqlx::query_as("SELECT closing_debit,closing_credit FROM account_balances WHERE period_id='good-feb' ORDER BY id").fetch_all(db.pool()).await.unwrap();
    assert_eq!(balances, vec![(0., 0.), (0., 0.)]);
    assert!(result.is_err());
    let failed: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM operation_audit_logs WHERE action='本户结账阻断'")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(failed, 0);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_rejected_snapshot_remains_readable_without_execution() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    agency::run_agency_batch_task_precheck(
        agency::RunAgencyBatchTaskPrecheckInput { id: "close".into() },
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    agency::review_agency_batch_task(
        crate::db::ReviewAgencyBatchTaskInput {
            approved_company_ids: None,
            id: "close".into(),
            decision: "rejected".into(),
        },
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let actual =
        super::agency_closing::get_agency_closing_precheck("close".into(), app.state::<Database>())
            .await
            .unwrap();
    assert_eq!(actual.task.status, "blocked");
    assert!(actual
        .results
        .iter()
        .all(|r| r.status == "prechecked" || r.status == "blocked"));
    assert!(actual.results.iter().all(|r| r.status != "completed"));
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn agency_closing_migration_preserves_legacy_state_without_inventing_evidence() {
    let (db, path) = fixture().await;
    let mut tx = db.pool().begin().await.unwrap();
    for id in ["good", "draft", "missing", "deleted"] {
        Database::insert_account_codes_for_system(&mut tx, id, "small_enterprise")
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
    sqlx::query("UPDATE agency_batch_tasks SET status='prechecked' WHERE id='close'")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("DROP TABLE agency_closing_prechecks")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("DROP TABLE export_artifacts")
        .execute(db.pool())
        .await
        .unwrap();
    for sql in [
        "DROP TABLE attachment_original_links",
        "DROP TABLE attachment_contents",
    ] {
        sqlx::query(sql).execute(db.pool()).await.unwrap();
    }
    sqlx::query("ALTER TABLE export_jobs DROP COLUMN source_resource")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("DELETE FROM schema_migrations WHERE version>=26")
        .execute(db.pool())
        .await
        .unwrap();
    db.pool().close().await;
    let db = Database::new(path.clone()).await.unwrap();
    let actual:(i64,String,i64,i64)=sqlx::query_as("SELECT (SELECT MAX(version) FROM schema_migrations),(SELECT status FROM agency_batch_tasks WHERE id='close'),(SELECT COUNT(*) FROM agency_closing_prechecks),(SELECT COUNT(*) FROM vouchers WHERE id='pending')").fetch_one(db.pool()).await.unwrap();
    assert_eq!(actual, (28, "prechecked".into(), 0, 1));
    super::currency_valuation_tests::cleanup(db, path).await;
}
