use super::backups;
use crate::db::Database;
use tauri::Manager;

#[tokio::test]
async fn system_backup_public_operations_require_the_actual_platform_admin() {
    let (app, db, path, token) = fixture().await;
    let (saved, report) = backup(&app, &token).await;
    sqlx::query("UPDATE users SET role='manager',role_id=NULL WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(
        backups::list_local_backups(token.clone(), app.state::<Database>())
            .await
            .is_err()
    );
    assert!(
        backups::get_local_backup_status(token.clone(), app.state::<Database>())
            .await
            .is_err()
    );
    assert!(
        backups::create_local_backup(token.clone(), app.state::<Database>())
            .await
            .is_err()
    );
    assert!(
        backups::verify_local_backup(saved.id.clone(), token.clone(), app.state::<Database>())
            .await
            .is_err()
    );
    assert!(backups::export_local_backup(
        saved.id.clone(),
        path.join("denied.db").to_string_lossy().into(),
        Some(report.sha256.clone()),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(backups::schedule_local_backup_restore(
        saved.id,
        Some(report.sha256),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(
        backups::cancel_local_backup_restore("a".repeat(64), token, app.state::<Database>())
            .await
            .is_err()
    );
    assert!(!path.join("denied.db").exists());
    assert!(!path.join("pending-restore.json").exists());
    db.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove backup admin fixture");
}

#[tokio::test]
async fn system_backup_cancellation_checks_the_current_digest_and_rolls_back_audit_failure() {
    let (app, db, path, token) = fixture().await;
    let raw = b"{broken restore request";
    std::fs::write(path.join("pending-restore.json"), raw).unwrap();
    let state = backups::get_local_backup_status(token.clone(), app.state::<Database>())
        .await
        .unwrap();
    let pending = state.pending_restore.unwrap();
    assert!(pending.request.is_none());
    assert!(pending.error.is_some());
    assert!(backups::cancel_local_backup_restore(
        "a".repeat(64),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert_eq!(
        std::fs::read(path.join("pending-restore.json")).unwrap(),
        raw
    );
    sqlx::query("CREATE TRIGGER cancel_backup_fail BEFORE INSERT ON operation_audit_logs WHEN NEW.action='取消备份恢复' BEGIN SELECT RAISE(ABORT,'test cancel audit unavailable'); END").execute(db.pool()).await.unwrap();
    assert!(backups::cancel_local_backup_restore(
        pending.marker_sha256.clone(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert_eq!(
        std::fs::read(path.join("pending-restore.json")).unwrap(),
        raw
    );
    sqlx::query("DROP TRIGGER cancel_backup_fail")
        .execute(db.pool())
        .await
        .unwrap();
    let cancelled = backups::cancel_local_backup_restore(
        pending.marker_sha256.clone(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(cancelled.marker_sha256, pending.marker_sha256);
    assert_eq!(cancelled.backup_id, None);
    assert!(!path.join("pending-restore.json").exists());
    assert_eq!(company_name(&db).await, "系统备份隔离企业甲");
    let state = backups::get_local_backup_status(token, app.state::<Database>())
        .await
        .unwrap();
    assert!(state.pending_restore.is_none());
    assert_eq!(state.last_restore_event.unwrap().action, "取消备份恢复");
    db.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove cancellation fixture");
}

#[tokio::test]
async fn system_backup_startup_never_overwrites_new_live_data_or_a_changed_snapshot() {
    for change_original in [true, false] {
        let (app, db, path, token) = fixture().await;
        let (saved, report) = backup(&app, &token).await;
        sqlx::query("UPDATE companies SET name='确认恢复前的新资料' WHERE id='a'")
            .execute(db.pool())
            .await
            .unwrap();
        let scheduled = backups::schedule_local_backup_restore(
            saved.id.clone(),
            Some(report.sha256),
            token,
            app.state::<Database>(),
        )
        .await
        .unwrap();
        if change_original {
            let original = sqlx::sqlite::SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    sqlx::sqlite::SqliteConnectOptions::new()
                        .filename(path.join("backups").join(saved.id))
                        .create_if_missing(false),
                )
                .await
                .unwrap();
            sqlx::query("UPDATE companies SET name='原件在确认后被替换' WHERE id='a'")
                .execute(&original)
                .await
                .unwrap();
            original.close().await;
        } else {
            sqlx::query("UPDATE companies SET name='确认之后仍有新资料' WHERE id='a'")
                .execute(db.pool())
                .await
                .unwrap();
        }
        db.pool().close().await;
        drop(db);
        drop(app);
        let opened = super::backup_activation::open_database(path.clone())
            .await
            .unwrap();
        assert_eq!(
            company_name(&opened).await,
            if change_original {
                "确认恢复前的新资料"
            } else {
                "确认之后仍有新资料"
            }
        );
        assert!(!path.join("pending-restore.json").exists());
        assert!(path
            .join("backups")
            .join(scheduled.safety_backup_id)
            .is_file());
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE action='备份恢复失败'"
            )
            .fetch_one(opened.pool())
            .await
            .unwrap(),
            1
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM operation_audit_logs WHERE action='完成备份恢复'"
            )
            .fetch_one(opened.pool())
            .await
            .unwrap(),
            0
        );
        opened.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "remove stale restore fixture");
    }
}

#[tokio::test]
async fn system_backup_interrupted_activation_restores_the_original_without_claiming_completion() {
    let (app, db, path, token) = fixture().await;
    let (saved, report) = backup(&app, &token).await;
    sqlx::query("UPDATE companies SET name='中断前的当前资料' WHERE id='a'")
        .execute(db.pool())
        .await
        .unwrap();
    backups::schedule_local_backup_restore(
        saved.id,
        Some(report.sha256),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    db.pool().close().await;
    drop(db);
    drop(app);
    let activated = backups::apply_pending_restore(&path)
        .await
        .unwrap()
        .unwrap();
    assert!(path.join(".restore-original.db").is_file());
    assert!(path.join(".restore-activation.json").is_file());
    assert!(path.join("pending-restore.json").is_file());
    drop(activated);
    let reopened = super::backup_activation::open_database(path.clone())
        .await
        .unwrap();
    assert_eq!(company_name(&reopened).await, "中断前的当前资料");
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE action='完成备份恢复'"
        )
        .fetch_one(reopened.pool())
        .await
        .unwrap(),
        0
    );
    let failure: String =
        sqlx::query_scalar("SELECT detail FROM operation_audit_logs WHERE action='备份恢复失败'")
            .fetch_one(reopened.pool())
            .await
            .unwrap();
    assert!(failure.contains("未完成"));
    assert!(!path.join(".restore-activation.json").exists());
    assert!(!path.join("pending-restore.json").exists());
    reopened.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove interrupted activation fixture");
}

#[tokio::test]
async fn system_backup_failed_completion_audit_rolls_back_before_the_application_opens() {
    let (app, db, path, token) = fixture().await;
    sqlx::query("CREATE TRIGGER completion_fail BEFORE INSERT ON operation_audit_logs WHEN NEW.action='完成备份恢复' BEGIN SELECT RAISE(ABORT,'test completed audit unavailable'); END").execute(db.pool()).await.unwrap();
    let (saved, report) = backup(&app, &token).await;
    sqlx::query("DROP TRIGGER completion_fail")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE companies SET name='完成确认失败应保留的原库' WHERE id='a'")
        .execute(db.pool())
        .await
        .unwrap();
    backups::schedule_local_backup_restore(
        saved.id,
        Some(report.sha256),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    db.pool().close().await;
    drop(db);
    drop(app);
    let reopened = super::backup_activation::open_database(path.clone())
        .await
        .unwrap();
    assert_eq!(company_name(&reopened).await, "完成确认失败应保留的原库");
    let failure: String =
        sqlx::query_scalar("SELECT detail FROM operation_audit_logs WHERE action='备份恢复失败'")
            .fetch_one(reopened.pool())
            .await
            .unwrap();
    assert!(failure.contains("完成确认失败"));
    assert!(!path.join(".restore-activation.json").exists());
    reopened.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove failed completion fixture");
}

#[tokio::test]
async fn system_backup_copy_audit_failure_keeps_existing_files_and_business_rows_unchanged() {
    let (app, db, path, token) = fixture().await;
    let (saved, report) = backup(&app, &token).await;
    let target = path.join("new-copy.db");
    sqlx::query("CREATE TRIGGER copy_damage AFTER INSERT ON operation_audit_logs WHEN NEW.action='导出备份快照' BEGIN UPDATE companies SET name='unexpected' WHERE id='a'; END").execute(db.pool()).await.unwrap();
    assert!(backups::export_local_backup(
        saved.id.clone(),
        target.to_string_lossy().into(),
        Some(report.sha256.clone()),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(!target.exists());
    assert_eq!(company_name(&db).await, "系统备份隔离企业甲");
    sqlx::query("DROP TRIGGER copy_damage")
        .execute(db.pool())
        .await
        .unwrap();
    let copy = backups::export_local_backup(
        saved.id.clone(),
        target.to_string_lossy().into(),
        Some(report.sha256.clone()),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(copy.sha256, report.sha256);
    assert_eq!(
        super::backup_catalog::file_digest(&target).unwrap(),
        (report.sha256.clone(), report.size_bytes)
    );
    assert!(backups::export_local_backup(
        saved.id,
        target.to_string_lossy().into(),
        Some(report.sha256.clone()),
        token,
        app.state::<Database>()
    )
    .await
    .is_err());
    assert_eq!(
        super::backup_catalog::file_digest(&target).unwrap(),
        (report.sha256, report.size_bytes)
    );
    db.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove backup copy fixture");
}

#[test]
fn system_backup_instance_lock_excludes_another_handle_and_releases_on_drop() {
    let path =
        std::env::temp_dir().join(format!("accounting-backup-lock-{}", uuid::Uuid::new_v4()));
    let lock = super::backup_activation::lock_instance(&path).unwrap();
    assert!(super::backup_activation::lock_instance(&path).is_err());
    drop(lock);
    let lock = super::backup_activation::lock_instance(&path).unwrap();
    drop(lock);
    crate::test_support::remove_test_data_dir(&path, "remove instance lock fixture");
}

async fn fixture() -> (
    tauri::App<tauri::test::MockRuntime>,
    Database,
    std::path::PathBuf,
    String,
) {
    let path =
        std::env::temp_dir().join(format!("accounting-system-backup-{}", uuid::Uuid::new_v4()));
    let db = Database::new(path.clone()).await.unwrap();
    sqlx::query("INSERT INTO companies(id,code,name) VALUES('a','A','系统备份隔离企业甲'),('b','B','系统备份隔离企业乙')")
        .execute(db.pool()).await.unwrap();
    let mut transaction = db.pool().begin().await.unwrap();
    for company in ["a", "b"] {
        Database::insert_account_codes_for_system(&mut transaction, company, "small_enterprise")
            .await
            .unwrap();
    }
    transaction.commit().await.unwrap();
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    (app, db, path, token)
}

async fn company_name(db: &Database) -> String {
    sqlx::query_scalar("SELECT name FROM companies WHERE id='a'")
        .fetch_one(db.pool())
        .await
        .unwrap()
}

async fn backup(
    app: &tauri::App<tauri::test::MockRuntime>,
    token: &str,
) -> (
    backups::LocalBackupSnapshot,
    backups::LocalBackupVerification,
) {
    let saved = backups::create_local_backup(token.into(), app.state::<Database>())
        .await
        .unwrap();
    let report =
        backups::verify_local_backup(saved.id.clone(), token.into(), app.state::<Database>())
            .await
            .unwrap();
    assert!(report.valid, "{}", report.message);
    (saved, report)
}

#[tokio::test]
async fn system_backup_reports_real_bytes_actual_actor_and_durable_verification_without_changing_the_original(
) {
    let (app, db, path, token) = fixture().await;
    let (saved, report) = backup(&app, &token).await;
    assert_eq!(report.company_count, Some(2));
    assert_eq!(report.voucher_count, Some(0));
    assert_eq!(report.schema_version, Some(28));
    assert_eq!(report.checked_by, "实际调汇复核人 (reval-reviewer)");
    assert_eq!(
        (report.sha256.clone(), report.size_bytes),
        super::backup_catalog::file_digest(&path.join("backups").join(&saved.id)).unwrap()
    );
    assert_eq!(report.snapshot_modified_at, saved.created_at);
    let status = backups::get_local_backup_status(token.clone(), app.state::<Database>())
        .await
        .unwrap();
    assert_eq!(status.scope, "instance");
    assert_eq!(status.verifications.len(), 1);
    assert_eq!(status.verifications[0].sha256, report.sha256);
    assert_eq!(company_name(&db).await, "系统备份隔离企业甲");
    assert!(std::fs::read_dir(&path).unwrap().all(|v| !v
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".backup-inspect-")));
    db.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove verified backup fixture");
}

#[tokio::test]
async fn system_backup_restore_binds_the_verified_original_and_retains_the_latest_complete_pre_restore_state(
) {
    let (app, db, path, token) = fixture().await;
    let (saved, report) = backup(&app, &token).await;
    sqlx::query("UPDATE companies SET name='恢复前的新资料' WHERE id='a'")
        .execute(db.pool())
        .await
        .unwrap();
    let schedule = backups::schedule_local_backup_restore(
        saved.id.clone(),
        Some(report.sha256.clone()),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let status = backups::get_local_backup_status(token.clone(), app.state::<Database>())
        .await
        .unwrap();
    let request = status.pending_restore.unwrap().request.unwrap();
    assert_eq!(
        request.snapshot_sha256.as_deref(),
        Some(report.sha256.as_str())
    );
    assert_eq!(request.snapshot_size_bytes, Some(report.size_bytes));
    assert_eq!(request.safety_backup_id, schedule.safety_backup_id);
    assert!(backups::authorize_restore_operation(&db, "create_voucher").is_err());
    assert!(backups::authorize_restore_operation(&db, "get_operation_audit_logs").is_ok());
    assert!(backups::create_local_backup(token, app.state::<Database>())
        .await
        .is_err());
    db.pool().close().await;
    drop(app);
    drop(db);
    let restored = super::backup_activation::open_database(path.clone())
        .await
        .unwrap();
    assert_eq!(company_name(&restored).await, "系统备份隔离企业甲");
    assert!(!path.join("pending-restore.json").exists());
    assert!(!path.join(".restore-activation.json").exists());
    assert!(!path.join(".restore-original.db").exists());
    let original: String =
        sqlx::query_scalar("SELECT operator FROM operation_audit_logs WHERE action='完成备份恢复'")
            .fetch_one(restored.pool())
            .await
            .unwrap();
    assert_eq!(original, "实际调汇复核人 (reval-reviewer)");
    let safety = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            sqlx::sqlite::SqliteConnectOptions::new()
                .filename(path.join("backups").join(schedule.safety_backup_id))
                .read_only(true)
                .create_if_missing(false),
        )
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT name FROM companies WHERE id='a'")
            .fetch_one(&safety)
            .await
            .unwrap(),
        "恢复前的新资料"
    );
    safety.close().await;
    restored.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove real full instance restore fixture");
}

#[tokio::test]
async fn system_backup_rejects_a_valid_sqlite_file_that_is_not_an_accounting_database() {
    let (app, db, path, token) = fixture().await;
    let directory = path.join("backups");
    std::fs::create_dir_all(&directory).unwrap();
    let foreign = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            sqlx::sqlite::SqliteConnectOptions::new()
                .filename(directory.join("foreign.db"))
                .create_if_missing(true),
        )
        .await
        .unwrap();
    sqlx::query("CREATE TABLE unrelated_data(value TEXT)")
        .execute(&foreign)
        .await
        .unwrap();
    foreign.close().await;
    let result = backups::verify_local_backup("foreign.db".into(), token, app.state::<Database>())
        .await
        .unwrap();
    assert!(!result.valid, "a healthy unrelated SQLite database must not be presented as a restorable accounting snapshot");
    db.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "remove system backup fixture");
}
