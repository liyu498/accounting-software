use crate::db::Database;
use tauri::Manager;

async fn fixture() -> (Database, std::path::PathBuf) {
    let path = std::env::temp_dir().join(format!(
        "accounting-adapter-metadata-{}",
        uuid::Uuid::new_v4()
    ));
    let db = Database::new(path.clone()).await.unwrap();
    sqlx::query(
        "INSERT INTO companies(id,code,name) VALUES('a','A','授权隔离验收'),('b','B','另一企业')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    (db, path)
}
fn input(extra: serde_json::Value) -> crate::db::UpsertAdapterAuthorizationInput {
    let mut v = serde_json::json!({"company_id":"a","adapter_type":"bank","adapter_code":"bank-local","auth_status":"configured","account_mask":"****1234","capability_scope":"流水导入"});
    for (k, value) in extra.as_object().unwrap() {
        v[k] = value.clone();
    }
    serde_json::from_value(v).unwrap()
}
#[tokio::test]
async fn adapter_metadata_requires_original_and_rejects_stale_edits() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    let row = super::automation::upsert_adapter_authorization(
        input(serde_json::json!({})),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert!(super::automation::upsert_adapter_authorization(
        input(serde_json::json!({"region":"上海"})),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let saved = super::automation::upsert_adapter_authorization(
        input(serde_json::json!({"region":"上海","expected_original":row})),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(saved.id, row.id);
    assert_eq!(saved.region.as_deref(), Some("上海"));
    assert!(super::automation::upsert_adapter_authorization(
        input(serde_json::json!({"region":"北京","expected_original":row})),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    if let Ok(target) = std::env::var("AGENCY_AUTHORIZATION_UI_FIXTURE_PATH") {
        let companies = super::companies::get_companies(token.clone(), app.state::<Database>())
            .await
            .unwrap();
        let records =
            super::agency::get_agency_adapter_authorizations(None, app.state::<Database>())
                .await
                .unwrap();
        let logs = super::automation::get_operation_audit_logs(
            None,
            Some("接口授权".into()),
            token,
            app.state::<Database>(),
        )
        .await
        .unwrap();
        std::fs::write(target,serde_json::to_vec_pretty(&serde_json::json!({"created":row,"updated":saved,"records":records,"companies":companies,"logs":logs})).unwrap()).unwrap();
    }
    super::currency_valuation_tests::cleanup(db, path).await;
}
#[tokio::test]
async fn adapter_metadata_rolls_back_audit_errors_and_late_readback_side_effects() {
    for statement in [
        "CREATE TRIGGER damage AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='接口授权' BEGIN SELECT RAISE(ABORT,'audit failed'); END",
        "CREATE TRIGGER damage AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='接口授权' BEGIN UPDATE adapter_authorizations SET region='changed after save' WHERE id=NEW.object_ref; END",
        "CREATE TRIGGER damage AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='接口授权' BEGIN UPDATE companies SET name='changed after save' WHERE id='a'; END",
    ] {
        let(db,path)=fixture().await;let(app,token)=super::currency_revaluation_managed_tests::actor(&db).await;
        let original=super::automation::upsert_adapter_authorization(input(serde_json::json!({})),token.clone(),app.state::<Database>()).await.unwrap();
        sqlx::query(statement).execute(db.pool()).await.unwrap();
        assert!(super::automation::upsert_adapter_authorization(input(serde_json::json!({"region":"上海","expected_original":original})),token,app.state::<Database>()).await.is_err());
        let actual=super::automation::get_adapter_authorizations("a".into(),None,app.state::<Database>()).await.unwrap();
        assert_eq!(actual[0].region,None);assert_eq!(actual[0].company_name.as_deref(),Some("授权隔离验收"));
        let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='接口授权'").fetch_one(db.pool()).await.unwrap();assert_eq!(count,1);
        super::currency_valuation_tests::cleanup(db,path).await;
    }
}
#[tokio::test]
async fn adapter_metadata_verified_records_and_inactive_companies_are_not_writable() {
    for verified in [true, false] {
        let (db, path) = fixture().await;
        let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
        assert!(super::automation::upsert_adapter_authorization(
            input(serde_json::json!({})),
            "invalid-session".into(),
            app.state::<Database>()
        )
        .await
        .is_err());
        super::automation::upsert_adapter_authorization(
            input(serde_json::json!({})),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        sqlx::query(if verified {"UPDATE adapter_authorizations SET auth_status='authorized',last_checked_at='2026-12-10T12:00:00Z' WHERE company_id='a'"}else{"UPDATE companies SET is_active=0 WHERE id='a'"}).execute(db.pool()).await.unwrap();
        let row = super::automation::get_adapter_authorizations(
            "a".into(),
            None,
            app.state::<Database>(),
        )
        .await
        .unwrap()
        .remove(0);
        assert!(super::automation::upsert_adapter_authorization(input(serde_json::json!({"region":"上海","expected_original":row,"last_checked_at":row.last_checked_at})),token,app.state::<Database>()).await.is_err());
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name='接口授权'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(count, 1);
        super::currency_valuation_tests::cleanup(db, path).await;
    }
}
#[tokio::test]
async fn adapter_metadata_does_not_copy_legacy_unmasked_values_into_audits() {
    let (db, path) = fixture().await;
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    let row = super::automation::upsert_adapter_authorization(
        input(serde_json::json!({})),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    sqlx::query(
        "UPDATE adapter_authorizations SET account_mask='legacy-unmasked-value' WHERE id=?",
    )
    .bind(&row.id)
    .execute(db.pool())
    .await
    .unwrap();
    let before = super::automation::get_adapter_authorizations(
        "a".into(),
        Some("bank".into()),
        app.state::<Database>(),
    )
    .await
    .unwrap()
    .remove(0);
    super::automation::upsert_adapter_authorization(
        input(serde_json::json!({"expected_original":before})),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM operation_audit_logs WHERE detail LIKE '%legacy-unmasked-value%'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!(count, 0);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn adapter_metadata_cannot_store_unmasked_accounts_or_forge_verified_evidence() {
    for change in [
        serde_json::json!({"auth_status":"authorized"}),
        serde_json::json!({"account_mask":"123456789"}),
        serde_json::json!({"expires_at":"2026-02-30"}),
        serde_json::json!({"last_checked_at":"2026-12-10"}),
        serde_json::json!({"adapter_type":"unsupported"}),
    ] {
        let (db, path) = fixture().await;
        let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
        assert!(super::automation::upsert_adapter_authorization(
            input(change),
            token,
            app.state::<Database>()
        )
        .await
        .is_err());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM adapter_authorizations")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 0);
        super::currency_valuation_tests::cleanup(db, path).await;
    }
}
