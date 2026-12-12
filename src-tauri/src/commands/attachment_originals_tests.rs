use super::attachment_originals as files;
use crate::db::Database;
use base64::Engine;
use sha2::{Digest, Sha256};
use tauri::Manager;

const ORIGINAL: &[u8] = b"%PDF-1.7\nattachment original byte evidence\n%%EOF";
fn input(company: &str) -> files::CreateAttachmentOriginalInput {
    serde_json::from_value(serde_json::json!({"company_id":company,"period":"2026-12","source_resource":"vouchers","file_name":"original.pdf","sha256":format!("{:x}",Sha256::digest(ORIGINAL)),"base64":base64::engine::general_purpose::STANDARD.encode(ORIGINAL)})).unwrap()
}
async fn fixture() -> (
    tauri::App<tauri::test::MockRuntime>,
    Database,
    std::path::PathBuf,
    String,
) {
    let path = std::env::temp_dir().join(format!(
        "accounting-attachment-original-{}",
        uuid::Uuid::new_v4()
    ));
    let db = Database::new(path.clone()).await.unwrap();
    sqlx::query(
        "INSERT INTO companies(id,code,name) VALUES('a','A','附件隔离企业'),('b','B','另一企业')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    let mut tx = db.pool().begin().await.unwrap();
    for company in ["a", "b"] {
        Database::insert_account_codes_for_system(&mut tx, company, "small_enterprise")
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
    sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES('pa','a',2026,12,'2026-12-01','2026-12-31','open'),('pb','b',2026,12,'2026-12-01','2026-12-31','open')").execute(db.pool()).await.unwrap();
    sqlx::query("INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES('wa','a','J','记'),('wb','b','J','记')").execute(db.pool()).await.unwrap();
    sqlx::query("INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,total_debit,total_credit) VALUES('source','a','pa','wa','记-1',1,'2026-12-01','draft',12,12),('target','a','pa','wa','记-2',2,'2026-12-02','draft',24,24),('approved','a','pa','wa','记-3',3,'2026-12-03','approved',36,36),('foreign','b','pb','wb','记-1',1,'2026-12-01','draft',48,48)").execute(db.pool()).await.unwrap();
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    (app, db, path, token)
}
#[tokio::test]
async fn attachment_registration_saves_actual_original_and_authenticated_actor() {
    let (app, db, path, token) = fixture().await;
    let saved = files::register_attachment_originals(
        vec![input("a")],
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .expect("new attachment must archive real bytes, not only metadata");
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].original_state, "stored");
    assert_eq!(saved[0].record.operator, "实际调汇复核人 (reval-reviewer)");
    assert_eq!(
        saved[0].original_sha256.as_deref(),
        Some(format!("{:x}", Sha256::digest(ORIGINAL)).as_str())
    );
    let bytes: Vec<u8> = sqlx::query_scalar("SELECT content FROM attachment_contents WHERE id=?")
        .bind(saved[0].original_id.as_ref().unwrap())
        .fetch_one(db.pool())
        .await
        .unwrap();
    assert_eq!(bytes, ORIGINAL);
    let listed = files::get_attachment_records("a".into(), None, token, app.state::<Database>())
        .await
        .unwrap();
    assert_eq!(listed, saved);
    super::currency_valuation_tests::cleanup(db, path).await;
}
#[tokio::test]
async fn attachment_legacy_metadata_does_not_become_an_archived_original() {
    let (app, db, path, token) = fixture().await;
    sqlx::query("INSERT INTO local_file_records(id,record_kind,company_id,period,module_name,file_name,file_size,file_format,checksum,operator) VALUES('old','attachment','a','2026-12','会计凭证','old.pdf',12,'PDF','legacy-checksum','历史操作人')").execute(db.pool()).await.unwrap();
    let rows = files::get_attachment_records(
        "a".into(),
        Some("2026-12".into()),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].original_state, "missing");
    assert_eq!(rows[0].original_sha256, None);
    assert_eq!(rows[0].source_resource, None);
    assert_eq!(rows[0].record.checksum, "legacy-checksum");
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_registration_links_only_actual_open_draft_entities() {
    let (app, db, path, token) = fixture().await;
    for id in ["missing", "foreign", "approved"] {
        let mut i = input("a");
        i.entity_kind = Some("voucher".into());
        i.entity_id = Some(id.into());
        assert!(files::register_attachment_originals(
            vec![i],
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
    }
    let mut i = input("a");
    i.entity_kind = Some("voucher".into());
    i.entity_id = Some("source".into());
    let rows =
        files::register_attachment_originals(vec![i], token.clone(), app.state::<Database>())
            .await
            .expect("actual draft voucher must accept its original attachment");
    assert_eq!(rows[0].entity_id.as_deref(), Some("source"));
    assert_eq!(rows[0].record.related_document.as_deref(), Some("source"));
    assert_eq!(rows[0].record.status, "已关联");
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT attachment_count FROM vouchers WHERE id='source'")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        0,
        "electronic files must not overwrite manually counted paper originals"
    );
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_registration_rolls_back_late_financial_side_effects() {
    let (app, db, path, token) = fixture().await;
    sqlx::query("CREATE TRIGGER attachment_damage AFTER INSERT ON operation_audit_logs WHEN NEW.module_name='附件中心' BEGIN UPDATE vouchers SET total_debit=999 WHERE id='source'; END").execute(db.pool()).await.unwrap();
    assert!(
        files::register_attachment_originals(vec![input("a")], token, app.state::<Database>())
            .await
            .is_err(),
        "attachment audit must not commit an unrelated financial change"
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM attachment_contents")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        sqlx::query_scalar::<_, f64>("SELECT total_debit FROM vouchers WHERE id='source'")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        12.0
    );
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_legacy_metadata_commands_do_not_bypass_unclassified_visibility() {
    let (app, db, path, token) = fixture().await;
    sqlx::query("INSERT INTO local_file_records(id,record_kind,company_id,period,module_name,file_name,file_size,file_format,checksum,operator) VALUES('unknown','attachment','a','2026-12','未核清','private-legacy.pdf',18,'PDF','legacy','原操作者')").execute(db.pool()).await.unwrap();
    sqlx::query(
        "INSERT INTO user_companies(id,user_id,company_id) VALUES('assigned','reval-user','a')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE users SET role='manager',role_id=NULL WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    let padded_update = serde_json::from_value(
        serde_json::json!({"id":" unknown ","company_id":" a ","status":"异常"}),
    )
    .unwrap();
    assert!(super::local_files::update_local_file_record(
        padded_update,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let update = serde_json::from_value(
        serde_json::json!({"id":"unknown","company_id":"a","status":"异常"}),
    )
    .unwrap();
    assert!(super::local_files::update_local_file_record(
        update,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let delete =
        serde_json::from_value(serde_json::json!({"id":"unknown","company_id":"a"})).unwrap();
    assert!(super::local_files::delete_local_file_record(
        delete,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(files::get_attachment_records(
        "a".into(),
        None,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .unwrap()
    .is_empty());
    let saved = files::register_attachment_originals(
        vec![input("a")],
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .expect("manager can still archive explicitly classified voucher originals");
    assert_eq!(
        files::get_attachment_records("a".into(), None, token.clone(), app.state::<Database>())
            .await
            .unwrap(),
        saved
    );
    super::currency_valuation_tests::cleanup(db, path).await;
}

async fn linked(
    app: &tauri::App<tauri::test::MockRuntime>,
    token: &str,
) -> files::AttachmentRecord {
    let mut i = input("a");
    i.entity_kind = Some("voucher".into());
    i.entity_id = Some("source".into());
    files::register_attachment_originals(vec![i], token.into(), app.state::<Database>())
        .await
        .unwrap()
        .remove(0)
}
async fn count(db: &Database, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(db.pool())
        .await
        .unwrap()
}
#[tokio::test]
async fn attachment_shared_original_copy_delete_and_reupload_do_not_resurrect_tombstones() {
    let (app, db, path, token) = fixture().await;
    let saved = linked(&app, &token).await;
    let result = files::copy_attachment_associations(
        "a".into(),
        "2026-12".into(),
        "source".into(),
        "target".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(result.copied_count, 1);
    assert_eq!(count(&db, "attachment_contents").await, 1);
    assert_eq!(result.records[0].original_id, saved.original_id);
    let retry = files::copy_attachment_associations(
        "a".into(),
        "2026-12".into(),
        "source".into(),
        "target".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(retry.copied_count, 0);
    assert_eq!(retry.existing_count, 1);
    let deleted = files::delete_attachment_original(saved, token.clone(), app.state::<Database>())
        .await
        .unwrap();
    assert_eq!(deleted.original_state, "deleted");
    let copy = result.records[0].clone();
    let sha = copy.original_sha256.clone().unwrap();
    let bytes = files::read_attachment_original(
        copy.record.id.clone(),
        sha.clone(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(bytes.base64)
            .unwrap(),
        ORIGINAL
    );
    files::delete_attachment_original(copy, token.clone(), app.state::<Database>())
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, Option<Vec<u8>>>("SELECT content FROM attachment_contents")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        None
    );
    let reuploaded = linked(&app, &token).await;
    assert_eq!(reuploaded.original_id, deleted.original_id);
    assert!(files::read_attachment_original(
        deleted.record.id,
        sha,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert_eq!(count(&db, "attachment_contents").await, 1);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT attachment_count FROM vouchers WHERE id='target'")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        0
    );
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_original_read_and_save_verify_bytes_without_overwriting_existing_paths() {
    let (app, db, path, token) = fixture().await;
    let row = linked(&app, &token).await;
    let sha = row.original_sha256.clone().unwrap();
    let target = path.join("copy.pdf");
    files::download_attachment_original(
        row.record.id.clone(),
        sha.clone(),
        target.to_string_lossy().into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), ORIGINAL);
    assert!(files::download_attachment_original(
        row.record.id.clone(),
        sha.clone(),
        target.to_string_lossy().into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert_eq!(std::fs::read(&target).unwrap(), ORIGINAL);
    sqlx::query("UPDATE attachment_contents SET content=x'42'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(files::verify_attachment_original(
        row.record.id.clone(),
        sha.clone(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let corrupt_target = path.join("corrupt.pdf");
    assert!(files::download_attachment_original(
        row.record.id,
        sha,
        corrupt_target.to_string_lossy().into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(!corrupt_target.exists());
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_association_uses_revision_and_protects_approved_and_closed_periods() {
    let (app, db, path, token) = fixture().await;
    let row = linked(&app, &token).await;
    let targets = files::get_attachment_targets(
        "a".into(),
        "2026-12".into(),
        "voucher".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let target = targets.iter().find(|r| r.id == "target").unwrap();
    assert!(
        !targets
            .iter()
            .find(|r| r.id == "approved")
            .unwrap()
            .can_associate
    );
    let make = |expected, revision: &str| {
        serde_json::from_value::<files::AssociateAttachmentInput>(serde_json::json!({"expected":expected,"entity_kind":"voucher","entity_id":"target","target_revision":revision})).unwrap()
    };
    assert!(files::associate_attachment_original(
        make(&row, "stale"),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let moved = files::associate_attachment_original(
        make(&row, &target.revision),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(moved.entity_id.as_deref(), Some("target"));
    assert!(files::associate_attachment_original(
        make(&row, &target.revision),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    sqlx::query("UPDATE vouchers SET status='approved' WHERE id='target'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(files::delete_attachment_original(
        moved.clone(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    sqlx::query("UPDATE vouchers SET status='draft' WHERE id='target'")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='pa'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(files::delete_attachment_original(
        moved.clone(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    files::verify_attachment_original(
        moved.record.id,
        moved.original_sha256.unwrap(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .expect("closed books retain readonly access to originals");
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_batch_failure_and_failed_download_audit_leave_no_partial_writes() {
    let (app, db, path, token) = fixture().await;
    let mut invalid = input("a");
    invalid.sha256 = "0".repeat(64);
    assert!(files::register_attachment_originals(
        vec![input("a"), invalid],
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert_eq!(count(&db, "attachment_contents").await, 0);
    let row = linked(&app, &token).await;
    let before = count(&db, "operation_audit_logs").await;
    sqlx::query("CREATE TRIGGER fail_attachment_audit BEFORE INSERT ON operation_audit_logs WHEN NEW.action='另存附件原件' BEGIN SELECT RAISE(ABORT,'test audit unavailable'); END").execute(db.pool()).await.unwrap();
    let target = path.join("failed.pdf");
    assert!(files::download_attachment_original(
        row.record.id,
        row.original_sha256.unwrap(),
        target.to_string_lossy().into(),
        token,
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(!target.exists());
    assert_eq!(count(&db, "operation_audit_logs").await, before);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_source_entity_and_company_permissions_are_independent() {
    let (app, db, path, token) = fixture().await;
    let mut i = input("a");
    i.source_resource = "payroll".into();
    i.entity_kind = Some("voucher".into());
    i.entity_id = Some("source".into());
    let saved =
        files::register_attachment_originals(vec![i], token.clone(), app.state::<Database>())
            .await
            .unwrap()
            .remove(0);
    sqlx::query("INSERT INTO roles(id,name,code,is_system) VALUES('files','附件角色','files',0)")
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("INSERT INTO role_permissions(id,role_id,resource,action) VALUES('s','files','settings','view'),('v','files','vouchers','view')").execute(db.pool()).await.unwrap();
    sqlx::query(
        "INSERT INTO user_companies(id,user_id,company_id) VALUES('assigned','reval-user','a')",
    )
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query("UPDATE users SET role='custom',role_id='files' WHERE id='reval-user'")
        .execute(db.pool())
        .await
        .unwrap();
    let hidden_logs = super::automation::get_operation_audit_logs(
        Some("a".into()),
        Some("附件中心".into()),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert!(
        hidden_logs.is_empty(),
        "audit permission must not reveal inaccessible payroll attachment names"
    );
    assert!(files::get_attachment_records(
        "a".into(),
        None,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .unwrap()
    .is_empty());
    assert!(files::get_attachment_records(
        "b".into(),
        None,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(files::read_attachment_original(
        saved.record.id.clone(),
        saved.original_sha256.clone().unwrap(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    sqlx::query("INSERT INTO role_permissions(id,role_id,resource,action) VALUES('p','files','payroll','view')").execute(db.pool()).await.unwrap();
    assert_eq!(
        super::automation::get_operation_audit_logs(
            Some("a".into()),
            Some("附件中心".into()),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .unwrap()
        .len(),
        1
    );
    assert_eq!(
        files::get_attachment_records("a".into(), None, token.clone(), app.state::<Database>())
            .await
            .unwrap(),
        vec![saved.clone()]
    );
    files::verify_attachment_original(
        saved.record.id.clone(),
        saved.original_sha256.clone().unwrap(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let target = path.join("denied.pdf");
    assert!(files::download_attachment_original(
        saved.record.id.clone(),
        saved.original_sha256.clone().unwrap(),
        target.to_string_lossy().into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(files::delete_attachment_original(
        saved.clone(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    sqlx::query("DELETE FROM role_permissions WHERE id='v'")
        .execute(db.pool())
        .await
        .unwrap();
    assert!(
        files::get_attachment_records("a".into(), None, token.clone(), app.state::<Database>())
            .await
            .unwrap()
            .is_empty(),
        "payroll access alone cannot reveal a linked voucher"
    );
    assert!(
        super::automation::get_operation_audit_logs(
            Some("a".into()),
            Some("附件中心".into()),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .unwrap()
        .is_empty(),
        "removing entity permission must hide old attachment audit entries too"
    );
    assert!(!target.exists());
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_entity_registry_checks_all_seven_real_record_kinds() {
    let (app, db, path, token) = fixture().await;
    for sql in [
        "INSERT INTO invoices(id,company_id,period_id,invoice_type,invoice_no,invoice_date) VALUES('invoice','a','pa','input','INV-1','2026-12-01')",
        "INSERT INTO bank_transactions(id,company_id,period,account_name,serial_no,transaction_date) VALUES('bank','a','2026-12','账户','BANK-1','2026-12-01')",
        "INSERT INTO document_records(id,company_id,period,business_date,document_code,business_type) VALUES('doc','a','2026-12','2026-12-01','DOC-1','报销')",
        "INSERT INTO business_orders(id,company_id,period,order_type,order_no,business_date,counterparty,goods_name) VALUES('order','a','2026-12','purchase','PO-1','2026-12-01','供应商','材料')",
        "INSERT INTO tax_declaration_tasks(id,company_id,period,tax_type,form_name) VALUES('tax','a','2026-12','VAT','申报表')",
        "INSERT INTO agency_service_contracts(id,company_id,contract_no,service_package,service_start,service_end) VALUES('contract','a','CT-1','代账','2026-01-01','2026-12-31')",
    ] { sqlx::query(sql).execute(db.pool()).await.unwrap(); }
    for (kind, id) in [
        ("voucher", "source"),
        ("invoice", "invoice"),
        ("bank_transaction", "bank"),
        ("document", "doc"),
        ("order", "order"),
        ("tax_task", "tax"),
        ("contract", "contract"),
    ] {
        let options = files::get_attachment_targets(
            "a".into(),
            "2026-12".into(),
            kind.into(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert!(
            options.iter().any(|v| v.id == id && v.can_associate),
            "{kind} should resolve actual scoped target"
        );
        let mut i = input("a");
        i.entity_kind = Some(kind.into());
        i.entity_id = Some(id.into());
        let rows =
            files::register_attachment_originals(vec![i], token.clone(), app.state::<Database>())
                .await
                .unwrap();
        assert_eq!(rows[0].entity_kind.as_deref(), Some(kind));
    }
    assert_eq!(
        count(&db, "attachment_contents").await,
        1,
        "seven entities share one archived content, not seven copies"
    );
    let mut invalid = input("a");
    invalid.period = "中--12".into();
    assert!(files::register_attachment_originals(
        vec![invalid],
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_managed_rows_cannot_be_mutated_through_legacy_metadata_commands() {
    let (app, db, path, token) = fixture().await;
    let row = linked(&app, &token).await;
    let update=serde_json::from_value(serde_json::json!({"id":row.record.id,"company_id":"a","status":"异常","related_document":"fake"})).unwrap();
    assert!(super::local_files::update_local_file_record(
        update,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let delete =
        serde_json::from_value(serde_json::json!({"id":row.record.id,"company_id":"a"})).unwrap();
    assert!(super::local_files::delete_local_file_record(
        delete,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let copy=serde_json::from_value(serde_json::json!({"company_id":"a","period":"2026-12","source_document":"source","target_document":"target"})).unwrap();
    assert!(super::local_files::copy_local_voucher_attachments(
        copy,
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert_eq!(
        files::get_attachment_records("a".into(), None, token.clone(), app.state::<Database>())
            .await
            .unwrap(),
        vec![row]
    );
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_v27_upgrade_preserves_unverified_legacy_text_without_inventing_originals() {
    let (app, db, path, token) = fixture().await;
    sqlx::query("INSERT INTO local_file_records(id,record_kind,company_id,period,module_name,file_name,file_size,file_format,checksum,related_document,status,operator) VALUES('old','attachment','a','2026-12','原始资料','old.pdf',18,'PDF','old-checksum','记字第001号','已关联','历史录入员')").execute(db.pool()).await.unwrap();
    for sql in [
        "DROP TABLE attachment_original_links",
        "DROP TABLE attachment_contents",
        "DELETE FROM schema_migrations WHERE version=28",
    ] {
        sqlx::query(sql).execute(db.pool()).await.unwrap();
    }
    db.pool().close().await;
    drop(app);
    drop(db);
    let db = Database::new(path.clone()).await.unwrap();
    let app = tauri::test::mock_app();
    app.manage(db.clone());
    let rows = files::get_attachment_records("a".into(), None, token, app.state::<Database>())
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].original_state, "missing");
    assert_eq!(rows[0].entity_id, None);
    assert_eq!(
        rows[0].record.related_document.as_deref(),
        Some("记字第001号")
    );
    assert_eq!(rows[0].record.checksum, "old-checksum");
    assert_eq!(count(&db, "attachment_contents").await, 0);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT MAX(version) FROM schema_migrations")
            .fetch_one(db.pool())
            .await
            .unwrap(),
        28
    );
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_real_original_and_association_survive_a_database_backup() {
    let (app, db, path, token) = fixture().await;
    let row = linked(&app, &token).await;
    let snapshot = super::backups::create_local_backup(token.clone(), app.state::<Database>())
        .await
        .unwrap();
    files::delete_attachment_original(row.clone(), token.clone(), app.state::<Database>())
        .await
        .unwrap();
    let restored_path = std::env::temp_dir().join(format!(
        "accounting-attachment-restored-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir(&restored_path).unwrap();
    std::fs::copy(
        path.join("backups").join(snapshot.id),
        restored_path.join("accounting.db"),
    )
    .unwrap();
    let restored = Database::new(restored_path.clone()).await.unwrap();
    let restored_app = tauri::test::mock_app();
    restored_app.manage(restored.clone());
    assert_eq!(
        files::get_attachment_records(
            "a".into(),
            None,
            token.clone(),
            restored_app.state::<Database>()
        )
        .await
        .unwrap(),
        vec![row.clone()]
    );
    let saved = files::read_attachment_original(
        row.record.id,
        row.original_sha256.unwrap(),
        token,
        restored_app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(saved.base64)
            .unwrap(),
        ORIGINAL
    );
    super::currency_valuation_tests::cleanup(restored, restored_path).await;
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_download_rejects_symlinks_and_removes_only_its_failed_new_copy() {
    let (app, db, path, token) = fixture().await;
    let row = linked(&app, &token).await;
    #[cfg(unix)]
    {
        let existing = path.join("existing.pdf");
        std::fs::write(&existing, b"keep user file").unwrap();
        let link = path.join("link.pdf");
        std::os::unix::fs::symlink(&existing, &link).unwrap();
        assert!(files::download_attachment_original(
            row.record.id.clone(),
            row.original_sha256.clone().unwrap(),
            link.to_string_lossy().into(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert_eq!(std::fs::read(existing).unwrap(), b"keep user file");
    }
    sqlx::query("CREATE TRIGGER damage_after_attachment_copy AFTER INSERT ON operation_audit_logs WHEN NEW.action='另存附件原件' BEGIN UPDATE attachment_contents SET content=x'42'; END").execute(db.pool()).await.unwrap();
    let target = path.join("late-damage.pdf");
    assert!(files::download_attachment_original(
        row.record.id.clone(),
        row.original_sha256.clone().unwrap(),
        target.to_string_lossy().into(),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    assert!(!target.exists());
    let bytes: Vec<u8> = sqlx::query_scalar("SELECT content FROM attachment_contents")
        .fetch_one(db.pool())
        .await
        .unwrap();
    assert_eq!(bytes, ORIGINAL);
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_legacy_classification_requires_explicit_choice_and_does_not_create_bytes() {
    let (app, db, path, token) = fixture().await;
    sqlx::query("INSERT INTO local_file_records(id,record_kind,company_id,period,module_name,file_name,file_size,file_format,checksum,related_document,status,operator) VALUES('legacy','attachment','a','2026-12','旧来源','legacy.pdf',18,'PDF','historical-checksum','自由编号','已关联','旧操作人')").execute(db.pool()).await.unwrap();
    let row =
        files::get_attachment_records("a".into(), None, token.clone(), app.state::<Database>())
            .await
            .unwrap()
            .remove(0);
    let options = files::get_attachment_targets(
        "a".into(),
        "2026-12".into(),
        "voucher".into(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    let target = options.iter().find(|r| r.id == "target").unwrap();
    let make = |source| {
        serde_json::from_value::<files::AssociateAttachmentInput>(serde_json::json!({"expected":row,"entity_kind":"voucher","entity_id":"target","target_revision":target.revision,"legacy_source_resource":source})).unwrap()
    };
    assert!(files::associate_attachment_original(
        make(None::<&str>),
        token.clone(),
        app.state::<Database>()
    )
    .await
    .is_err());
    let changed = files::associate_attachment_original(
        make(Some("vouchers")),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(changed.entity_id.as_deref(), Some("target"));
    assert_eq!(changed.original_state, "missing");
    assert_eq!(changed.record.checksum, "historical-checksum");
    assert_eq!(count(&db, "attachment_contents").await, 0);
    assert!(files::read_attachment_original(
        changed.record.id,
        "0".repeat(64),
        token,
        app.state::<Database>()
    )
    .await
    .is_err());
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_company_purge_clears_only_its_content_links_and_metadata() {
    let (app, db, path, token) = fixture().await;
    linked(&app, &token).await;
    let b = files::register_attachment_originals(
        vec![input("b")],
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap()
    .remove(0);
    super::companies::permanent_delete_company("a".into(), app.state::<Database>())
        .await
        .unwrap();
    assert_eq!(count(&db, "attachment_contents").await, 1);
    assert_eq!(count(&db, "attachment_original_links").await, 1);
    let actual = files::read_attachment_original(
        b.record.id,
        b.original_sha256.unwrap(),
        token,
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(actual.base64)
            .unwrap(),
        ORIGINAL
    );
    let violations: Vec<(String, Option<i64>, String, i64)> =
        sqlx::query_as("PRAGMA foreign_key_check")
            .fetch_all(db.pool())
            .await
            .unwrap();
    assert!(violations.is_empty());
    super::currency_valuation_tests::cleanup(db, path).await;
}

#[tokio::test]
async fn attachment_history_remains_readonly_after_entity_removal_without_accepting_foreign_owners()
{
    let (app, db, path, token) = fixture().await;
    let row = linked(&app, &token).await;
    sqlx::query("DELETE FROM vouchers WHERE id='source'")
        .execute(db.pool())
        .await
        .unwrap();
    let rows =
        files::get_attachment_records("a".into(), None, token.clone(), app.state::<Database>())
            .await
            .expect("removed business objects must not break the original archive index");
    assert_eq!(rows, vec![row.clone()]);
    let bytes = files::read_attachment_original(
        row.record.id.clone(),
        row.original_sha256.clone().unwrap(),
        token.clone(),
        app.state::<Database>(),
    )
    .await
    .unwrap();
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(bytes.base64)
            .unwrap(),
        ORIGINAL
    );
    assert!(
        files::delete_attachment_original(row.clone(), token.clone(), app.state::<Database>())
            .await
            .is_err(),
        "unverifiable historical entities remain readonly"
    );
    sqlx::query("UPDATE attachment_original_links SET entity_id='foreign' WHERE record_id=?")
        .bind(&row.record.id)
        .execute(db.pool())
        .await
        .unwrap();
    sqlx::query("UPDATE local_file_records SET related_document='foreign' WHERE id=?")
        .bind(&row.record.id)
        .execute(db.pool())
        .await
        .unwrap();
    assert!(
        files::get_attachment_records("a".into(), None, token.clone(), app.state::<Database>())
            .await
            .is_err(),
        "a real foreign-company owner is not a removed historical entity"
    );
    super::currency_valuation_tests::cleanup(db, path).await;
}
