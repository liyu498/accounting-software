use super::{export_artifacts as files, export_jobs as jobs};
use crate::db::{CreateExportJobInput, Database, ExportJobRecord};
use base64::Engine;
use sha2::{Digest, Sha256};
use tauri::Manager;

const PDF: &[u8] = b"%PDF-1.7\noriginal report\n%%EOF";

#[tokio::test]
async fn export_registry_keeps_history_beyond_the_previous_recent_limit() {
    let (app, db, path, token) = fixture().await;
    sqlx::query("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<225) INSERT INTO export_jobs(id,scope_kind,company_id,file_name,module_name,format,data_scope,fingerprint,operator,status,template_kind,row_count) SELECT 'history-'||x,'account','a','历史.pdf','历史导出','PDF','2026-12','metadata-'||x,'历史操作人','已完成','accounting',1 FROM n").execute(db.pool()).await.unwrap();
    let rows = jobs::get_export_jobs(
        "account".into(),
        Some("a".into()),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(
        rows.len(),
        225,
        "pagination must not silently drop older original records"
    );
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_activity_is_limited_to_permitted_jobs_and_actual_scope() {
    let (app, db, path, token) = fixture().await;
    let a = save(&app, &token, input(Some(PDF), Some("a"))).await;
    save(&app, &token, input(Some(PDF), Some("b"))).await;
    save(&app, &token, input(Some(PDF), None)).await;
    files::verify_export_artifact(
        a.id.clone(),
        a.artifact_sha256.clone().unwrap(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let logs = jobs::get_export_activity(
        "account".into(),
        Some("a".into()),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(logs.len(), 2);
    assert!(logs
        .iter()
        .all(|r| r.object_ref.as_deref() == Some(&a.id) && r.company_id.as_deref() == Some("a")));
    for log in &logs {
        let stored: String =
            sqlx::query_scalar("SELECT created_at FROM operation_audit_logs WHERE id=?")
                .bind(&log.id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        let original = chrono::NaiveDateTime::parse_from_str(&stored, "%Y-%m-%d %H:%M:%S")
            .unwrap()
            .and_utc();
        let returned = chrono::DateTime::parse_from_rfc3339(&log.created_at).expect(
            "activity timestamps must explicitly carry UTC, not the viewer's local timezone",
        );
        assert_eq!(returned.timestamp(), original.timestamp());
        assert_eq!(returned.offset().local_minus_utc(), 0);
    }
    if let Ok(target) = std::env::var("EXPORT_ARCHIVE_UI_FIXTURE_PATH") {
        let companies = super::companies::get_companies(token.clone(), app.state::<Database>())
            .await
            .unwrap();
        let account = jobs::get_export_jobs(
            "account".into(),
            Some("a".into()),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        let agency = jobs::get_export_jobs(
            "agency".into(),
            None,
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        std::fs::write(target,serde_json::to_vec_pretty(&serde_json::json!({"companies":companies,"account":account,"agency":agency,"activity":logs})).unwrap()).unwrap();
    }
    sqlx::query(
        "INSERT INTO user_companies(id,user_id,company_id) VALUES('scope-a','reval-user','a')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("INSERT INTO roles(id,name,code,description,is_system) VALUES('file-bank','银行文件员','file-bank','',0)").execute(db.pool()).await.unwrap();
    sqlx::query("INSERT INTO role_permissions(id,role_id,resource,action) VALUES('file-settings','file-bank','settings','view'),('file-banker','file-bank','bank','view')").execute(db.pool()).await.unwrap();
    sqlx::query("UPDATE users SET role='custom',role_id='file-bank' WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(jobs::get_export_activity(
        "account".into(),
        Some("a".into()),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .unwrap()
    .is_empty());
    assert!(jobs::get_export_activity(
        "account".into(),
        Some("b".into()),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(jobs::get_export_activity(
        "agency".into(),
        None,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_archive_keeps_an_actual_excel_workbook_byte_for_byte() {
    let (app, db, path, token) = fixture().await;
    let mut workbook = rust_xlsxwriter::Workbook::new();
    workbook
        .add_worksheet()
        .write_string(0, 0, "真实Excel原件")
        .unwrap()
        .write_number(1, 0, -123.45)
        .unwrap();
    let bytes = workbook.save_to_buffer().unwrap();
    let mut i = input(Some(&bytes), Some("a"));
    i.file_name = "原件.xlsx".into();
    i.format = "Excel".into();
    let row = save(&app, &token, i).await;
    let target = path.join("再次下载.xlsx");
    files::download_export_artifact(
        row.id.clone(),
        row.artifact_sha256.clone().unwrap(),
        target.to_string_lossy().into(),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(target).unwrap(), bytes);
    cleanup(db, path).await;
}
fn input(bytes: Option<&[u8]>, company: Option<&str>) -> CreateExportJobInput {
    serde_json::from_value(serde_json::json!({
        "scope_kind":if company.is_some(){"account"}else{"agency"},"company_id":company,"source_resource":"reports",
        "file_name":"原件.pdf","module_name":"原件测试","format":"PDF","data_scope":"2026-12",
        "fingerprint":"not-a-content-digest","template_kind":"accounting","row_count":1,
        "artifact":bytes.map(|b|serde_json::json!({"base64":base64::engine::general_purpose::STANDARD.encode(b),"sha256":format!("{:x}",Sha256::digest(b))}))
    })).unwrap()
}
async fn fixture() -> (
    tauri::App<tauri::test::MockRuntime>,
    Database,
    std::path::PathBuf,
    String,
) {
    let path = std::env::temp_dir().join(format!(
        "accounting-export-artifact-{}",
        uuid::Uuid::new_v4()
    ));
    let db = Database::new(path.clone()).await.unwrap();
    sqlx::query(
        "INSERT INTO companies(id,code,name) VALUES('a','A','原件隔离企业'),('b','B','另一企业')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let mut tx = db.pool().begin().await.unwrap();
    for id in ["a", "b"] {
        Database::insert_account_codes_for_system(&mut tx, id, "small_enterprise")
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    (app, db, path, token)
}
async fn save(
    app: &tauri::App<tauri::test::MockRuntime>,
    token: &str,
    i: CreateExportJobInput,
) -> ExportJobRecord {
    jobs::create_export_job(i, token.into(), app.state::<Database>())
        .await
        .unwrap()
}
async fn audits(db: &Database) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='下载中心'")
        .fetch_one(db.pool())
        .await
        .unwrap()
}
async fn cleanup(db: Database, path: std::path::PathBuf) {
    super::currency_valuation_tests::cleanup(db, path).await
}

#[tokio::test]
async fn export_original_survives_business_changes_and_repeated_downloads() {
    let (app, db, path, token) = fixture().await;
    let row = save(&app, &token, input(Some(PDF), Some("a"))).await;
    let sha = row.artifact_sha256.clone().unwrap();
    assert_eq!(row.artifact_state, "stored");
    assert_eq!(row.artifact_size, Some(PDF.len() as i64));
    assert_eq!(row.expires_at, None);
    sqlx::query("UPDATE companies SET name='修改后的业务名称' WHERE id='a'")
        .execute(db.pool())
        .await
        .unwrap();
    for n in 0..2 {
        let target = path.join(format!("download-{n}.pdf"));
        let receipt = files::download_export_artifact(
            row.id.clone(),
            sha.clone(),
            target.to_string_lossy().into(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert_eq!(receipt.sha256, sha);
        assert_eq!(std::fs::read(&target).unwrap(), PDF);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&target).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }
    let receipt = files::verify_export_artifact(
        row.id.clone(),
        sha.clone(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(receipt.byte_length, PDF.len() as i64);
    let logs: Vec<(String, String)> = sqlx::query_as(
        "SELECT action,operator FROM operation_audit_logs WHERE module_name='下载中心'",
    )
    .fetch_all(db.pool())
    .await
    .unwrap();
    assert_eq!(logs.len(), 4);
    assert!(logs
        .iter()
        .all(|(_, actor)| actor == "实际调汇复核人 (reval-reviewer)"));
    assert_eq!(
        jobs::get_export_jobs(
            "account".into(),
            Some("a".into()),
            token,
            app.state::<Database>()
        )
        .await
        .unwrap(),
        vec![row]
    );
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_original_never_overwrites_files_or_follows_a_target_symlink() {
    let (app, db, path, token) = fixture().await;
    let row = save(&app, &token, input(Some(PDF), Some("a"))).await;
    let sha = row.artifact_sha256.unwrap();
    let target = path.join("existing.pdf");
    std::fs::write(&target, b"keep user file").unwrap();
    assert!(files::download_export_artifact(
        row.id.clone(),
        sha.clone(),
        target.to_string_lossy().into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert_eq!(std::fs::read(&target).unwrap(), b"keep user file");
    #[cfg(unix)]
    {
        let link = path.join("link.pdf");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(files::download_export_artifact(
            row.id.clone(),
            sha.clone(),
            link.to_string_lossy().into(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"keep user file");
    }
    for target in [
        path.join("wrong.xlsx").to_string_lossy().into_owned(),
        "relative.pdf".into(),
        path.join("missing/out.pdf").to_string_lossy().into_owned(),
    ] {
        assert!(files::download_export_artifact(
            row.id.clone(),
            sha.clone(),
            target.clone(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert!(!std::path::Path::new(&target).exists());
    }
    assert_eq!(audits(&db).await, 1);
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_missing_print_deleted_and_damaged_files_are_not_reconstructed() {
    let (app, db, path, token) = fixture().await;
    let missing = save(&app, &token, input(None, Some("a"))).await;
    assert_eq!(missing.artifact_state, "missing");
    let mut print = input(None, Some("a"));
    print.format = "打印预览".into();
    let print = save(&app, &token, print).await;
    assert_eq!(print.artifact_state, "print");
    for row in [missing, print] {
        assert!(files::verify_export_artifact(
            row.id.clone(),
            "".into(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert!(files::download_export_artifact(
            row.id,
            "".into(),
            path.join("blocked.pdf").to_string_lossy().into(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert!(!path.join("blocked.pdf").exists());
    }
    let original = save(&app, &token, input(Some(PDF), Some("a"))).await;
    let sha = original.artifact_sha256.clone().unwrap();
    for bytes in [b"short".to_vec(), vec![b'x'; PDF.len()]] {
        sqlx::query("UPDATE export_artifacts SET content=? WHERE job_id=?")
            .bind(bytes)
            .bind(&original.id)
            .execute(db.pool())
            .await
            .unwrap();
        assert!(files::verify_export_artifact(
            original.id.clone(),
            sha.clone(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert!(files::download_export_artifact(
            original.id.clone(),
            sha.clone(),
            path.join("blocked.pdf").to_string_lossy().into(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert!(!path.join("blocked.pdf").exists());
    }
    assert!(files::delete_export_artifact(
        original.id.clone(),
        "wrong-original".into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let deleted = files::delete_export_artifact(
        original.id.clone(),
        sha.clone(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(deleted.artifact_state, "deleted");
    assert_eq!(deleted.artifact_sha256, Some(sha.clone()));
    assert!(deleted.artifact_deleted_at.is_some());
    assert!(files::verify_export_artifact(
        original.id.clone(),
        sha.clone(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(files::delete_export_artifact(
        original.id.clone(),
        sha,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert_eq!(audits(&db).await, 4);
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_original_scope_is_resolved_from_the_persisted_job() {
    let (app, db, path, token) = fixture().await;
    let a = save(&app, &token, input(Some(PDF), Some("a"))).await;
    let b = save(&app, &token, input(Some(PDF), Some("b"))).await;
    let agency = save(&app, &token, input(Some(PDF), None)).await;
    sqlx::query(
        "INSERT INTO user_companies(id,user_id,company_id) VALUES('only-a','reval-user','a')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE users SET role='viewer' WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    assert_eq!(
        jobs::get_export_jobs(
            "account".into(),
            Some("a".into()),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .unwrap(),
        vec![a.clone()]
    );
    assert!(jobs::get_export_jobs(
        "account".into(),
        Some("b".into()),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(jobs::get_export_jobs(
        "agency".into(),
        None,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(jobs::get_export_jobs(
        "agency".into(),
        Some("a".into()),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(jobs::get_export_jobs(
        "account".into(),
        None,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    files::verify_export_artifact(
        a.id.clone(),
        a.artifact_sha256.clone().unwrap(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    for row in [b, agency] {
        assert!(files::verify_export_artifact(
            row.id.clone(),
            row.artifact_sha256.clone().unwrap(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert!(files::download_export_artifact(
            row.id.clone(),
            row.artifact_sha256.clone().unwrap(),
            path.join("forbidden.pdf").to_string_lossy().into(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert!(files::delete_export_artifact(
            row.id.clone(),
            row.artifact_sha256.unwrap(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
    }
    assert!(jobs::create_export_job(
        input(Some(PDF), Some("a")),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(files::delete_export_artifact(
        a.id.clone(),
        a.artifact_sha256.clone().unwrap(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(files::download_export_artifact(
        a.id.clone(),
        a.artifact_sha256.clone().unwrap(),
        path.join("viewer.pdf").to_string_lossy().into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(!path.join("forbidden.pdf").exists());
    assert_eq!(audits(&db).await, 4);
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_original_requires_the_source_module_permission_not_only_download_access() {
    let (app, db, path, token) = fixture().await;
    let row = save(&app, &token, input(Some(PDF), Some("a"))).await;
    sqlx::query("INSERT INTO roles(id,name,code,description,is_system) VALUES('download-role','银行下载员','download-banker','',0)").execute(db.pool()).await.unwrap();
    for (id, resource, action) in [
        ("dv", "settings", "view"),
        ("de", "settings", "export"),
        ("dd", "settings", "delete"),
        ("bv", "bank", "view"),
        ("be", "bank", "export"),
    ] {
        sqlx::query("INSERT INTO role_permissions(id,role_id,resource,action) VALUES(?,'download-role',?,?)").bind(id).bind(resource).bind(action).execute(db.pool()).await.unwrap();
    }
    sqlx::query(
        "INSERT INTO user_companies(id,user_id,company_id) VALUES('assigned','reval-user','a')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE users SET role='custom',role_id='download-role' WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(
        jobs::get_export_jobs(
            "account".into(),
            Some("a".into()),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .unwrap()
        .is_empty(),
        "bank-only user must not see unrelated report originals"
    );
    assert!(files::verify_export_artifact(
        row.id.clone(),
        row.artifact_sha256.clone().unwrap(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(files::download_export_artifact(
        row.id.clone(),
        row.artifact_sha256.clone().unwrap(),
        path.join("source-denied.pdf").to_string_lossy().into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(files::delete_export_artifact(
        row.id.clone(),
        row.artifact_sha256.clone().unwrap(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    sqlx::query("INSERT INTO role_permissions(id,role_id,resource,action) VALUES('rv','download-role','reports','view')").execute(db.pool()).await.unwrap();
    assert_eq!(
        jobs::get_export_jobs(
            "account".into(),
            Some("a".into()),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .unwrap(),
        vec![row.clone()]
    );
    files::verify_export_artifact(
        row.id.clone(),
        row.artifact_sha256.clone().unwrap(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert!(files::download_export_artifact(
        row.id.clone(),
        row.artifact_sha256.clone().unwrap(),
        path.join("source-denied.pdf").to_string_lossy().into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(!path.join("source-denied.pdf").exists());
    sqlx::query("INSERT INTO role_permissions(id,role_id,resource,action) VALUES('re','download-role','reports','export')").execute(db.pool()).await.unwrap();
    files::download_export_artifact(
        row.id.clone(),
        row.artifact_sha256.clone().unwrap(),
        path.join("source-allowed.pdf").to_string_lossy().into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(path.join("source-allowed.pdf")).unwrap(), PDF);
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_original_and_task_roll_back_on_audit_or_readback_failures() {
    for trigger in [
        "CREATE TRIGGER damage AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='下载中心' BEGIN SELECT RAISE(ABORT,'audit failed'); END",
        "CREATE TRIGGER damage AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='下载中心' BEGIN UPDATE export_artifacts SET content=x'42' WHERE job_id=NEW.object_ref; END",
        "CREATE TRIGGER damage AFTER INSERT ON export_jobs BEGIN UPDATE export_jobs SET file_name='tampered.pdf' WHERE id=NEW.id; END",
    ] {
        let(app,db,path,token)=fixture().await;sqlx::query(trigger).execute(db.pool()).await.unwrap();
        assert!(jobs::create_export_job(input(Some(PDF),Some("a")),token,app.state::<Database>()).await.is_err(),"must not accept side effects: {trigger}");
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM export_jobs").fetch_one(db.pool()).await.unwrap(),0);
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM export_artifacts").fetch_one(db.pool()).await.unwrap(),0);assert_eq!(audits(&db).await,0);cleanup(db,path).await;
    }
}

#[tokio::test]
async fn export_delete_and_download_roll_back_when_the_audit_fails() {
    let (app, db, path, token) = fixture().await;
    let row = save(&app, &token, input(Some(PDF), Some("a"))).await;
    let sha = row.artifact_sha256.clone().unwrap();
    sqlx::query("CREATE TRIGGER damage AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='下载中心' BEGIN SELECT RAISE(ABORT,'audit failed'); END").execute(db.pool()).await.unwrap();
    assert!(files::delete_export_artifact(
        row.id.clone(),
        sha.clone(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(files::verify_export_artifact(
        row.id.clone(),
        sha.clone(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let target = path.join("rolled-back.pdf");
    assert!(files::download_export_artifact(
        row.id.clone(),
        sha,
        target.to_string_lossy().into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(!target.exists());
    assert_eq!(
        jobs::get_export_jobs(
            "account".into(),
            Some("a".into()),
            token,
            app.state::<Database>()
        )
        .await
        .unwrap(),
        vec![row]
    );
    assert_eq!(audits(&db).await, 1);
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_archive_rejects_invalid_bytes_digest_names_and_print_artifacts() {
    let (app, db, path, token) = fixture().await;
    for n in 0..10 {
        let mut i = input(Some(PDF), Some("a"));
        match n {
            0 => i.artifact.as_mut().unwrap().sha256 = "0".repeat(64),
            1 => i.artifact.as_mut().unwrap().base64 = "bad!".into(),
            2 => i.file_name = "../escape.pdf".into(),
            3 => i.format = "打印预览".into(),
            4 => i.file_name = "original.xlsx".into(),
            5 => i = input(Some(b""), Some("a")),
            6 => i.status = Some("异常".into()),
            7 => i.artifact.as_mut().unwrap().base64 = "A".repeat(34952537),
            8 => i = input(Some(b"wrong magic"), Some("a")),
            _ => i.source_resource = None,
        }
        assert!(
            jobs::create_export_job(i, token.clone(), app.state::<Database>())
                .await
                .is_err(),
            "invalid case {n}"
        );
    }
    assert_eq!(audits(&db).await, 0);
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_v26_upgrade_preserves_legacy_records_without_inventing_originals() {
    let (app, db, path, token) = fixture().await;
    let row = save(&app, &token, input(None, Some("a"))).await;
    drop(app);
    sqlx::query("UPDATE export_jobs SET expires_at='2020-01-01' WHERE id=?")
        .bind(&row.id)
        .execute(db.pool())
        .await
        .unwrap();
    for sql in [
        "DROP TABLE attachment_original_links",
        "DROP TABLE attachment_contents",
    ] {
        sqlx::query(sql).execute(db.pool()).await.unwrap();
    }
    sqlx::query("DROP TABLE export_artifacts")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("ALTER TABLE export_jobs DROP COLUMN source_resource")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("DELETE FROM schema_migrations WHERE version>=27")
        .execute(db.pool())
        .await
        .unwrap();
    db.pool().close().await;
    let db = Database::new(path.clone()).await.unwrap();
    let mut c = db.pool().acquire().await.unwrap();
    let actual = jobs::read_job(&mut c, &row.id).await.unwrap();
    assert_eq!(actual.artifact_state, "missing");
    assert_eq!(actual.expires_at.as_deref(), Some("2020-01-01"));
    assert_eq!(actual.fingerprint, row.fingerprint);
    assert_eq!(actual.artifact_sha256, None);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM export_artifacts")
            .fetch_one(&mut *c)
            .await
            .unwrap(),
        0
    );
    drop(c);
    cleanup(db, path).await;
}

#[tokio::test]
async fn export_copies_and_tombstones_roll_back_late_metadata_or_content_changes() {
    for statement in [
        "UPDATE export_jobs SET file_name='late-change.pdf' WHERE id=NEW.object_ref;",
        "UPDATE export_artifacts SET content=x'42',deleted_at=NULL,deleted_by=NULL WHERE job_id=NEW.object_ref;",
    ] {
        let(app,db,path,token)=fixture().await;let row=save(&app,&token,input(Some(PDF),Some("a"))).await;
        sqlx::query(&format!("CREATE TRIGGER late_damage AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='下载中心' BEGIN {statement} END")).execute(db.pool()).await.unwrap();
        let sha=row.artifact_sha256.clone().unwrap();let target=path.join("late-rollback.pdf");
        assert!(files::download_export_artifact(row.id.clone(),sha.clone(),target.to_string_lossy().into(),token.clone(),app.state::<Database>()).await.is_err());assert!(!target.exists());
        assert!(files::delete_export_artifact(row.id.clone(),sha.clone(),token.clone(),app.state::<Database>()).await.is_err());
        assert_eq!(jobs::get_export_jobs("account".into(),Some("a".into()),token,app.state::<Database>()).await.unwrap(),vec![row]);
        let original:Vec<u8>=sqlx::query_scalar("SELECT content FROM export_artifacts").fetch_one(db.pool()).await.unwrap();assert_eq!(original,PDF);assert_eq!(audits(&db).await,1);cleanup(db,path).await;
    }
}

#[tokio::test]
async fn export_original_travels_with_a_real_database_backup() {
    let (app, db, path, token) = fixture().await;
    let row = save(&app, &token, input(Some(PDF), Some("a"))).await;
    let snapshot = super::backups::create_local_backup(token.clone(), app.state::<Database>())
        .await
        .unwrap();
    files::delete_export_artifact(
        row.id.clone(),
        row.artifact_sha256.clone().unwrap(),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let restored_path = std::env::temp_dir().join(format!(
        "accounting-export-restored-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir(&restored_path).unwrap();
    std::fs::copy(
        path.join("backups").join(snapshot.id),
        restored_path.join("accounting.db"),
    )
    .unwrap();
    let restored = Database::new(restored_path.clone()).await.unwrap();
    let mut c = restored.pool().acquire().await.unwrap();
    let original = jobs::read_job(&mut c, &row.id).await.unwrap();
    assert_eq!(original, row);
    assert_eq!(
        files::read_verified(
            &mut c,
            &original,
            original.artifact_sha256.as_deref().unwrap()
        )
        .await
        .unwrap(),
        PDF
    );
    drop(c);
    cleanup(restored, restored_path).await;
    cleanup(db, path).await;
}
