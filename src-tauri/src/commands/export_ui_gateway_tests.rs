use crate::db::{CreateExportJobInput, Database};
use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{BufRead, Write};
use tauri::Manager;

fn argument(args: &Value, key: &str) -> Result<String, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(String::from)
        .ok_or_else(|| format!("缺少参数 {key}"))
}
fn optional(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(String::from)
}
fn reply(value: Value) {
    println!("EXPORT_UI {}", value);
    std::io::stdout().flush().unwrap();
}

async fn dispatch(
    command: &str,
    args: Value,
    token: &str,
    app: &tauri::App<tauri::test::MockRuntime>,
) -> Result<Value, String> {
    let db = app.state::<Database>();
    if command == "test_seed_attachment_entities" {
        for sql in [
            "INSERT OR IGNORE INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES('attachment-p','a',2026,12,'2026-12-01','2026-12-31','open')",
            "INSERT OR IGNORE INTO voucher_words(id,company_id,word_code,word_name) VALUES('attachment-word','a','J','记')",
            "INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,total_debit,total_credit) SELECT 'attachment-source','a',p.id,w.id,'记-1',1,'2026-12-01','draft',12,12 FROM accounting_periods p CROSS JOIN voucher_words w WHERE p.company_id='a' AND p.period_year=2026 AND p.period_month=12 AND w.company_id='a' LIMIT 1",
            "INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,sequence_num,voucher_date,status,total_debit,total_credit) SELECT 'attachment-target','a',p.id,w.id,'记-2',2,'2026-12-02','draft',24,24 FROM accounting_periods p CROSS JOIN voucher_words w WHERE p.company_id='a' AND p.period_year=2026 AND p.period_month=12 AND w.company_id='a' LIMIT 1",
            "INSERT INTO local_file_records(id,record_kind,company_id,period,module_name,file_name,file_size,file_format,checksum,operator) VALUES('attachment-legacy','attachment','a','2026-12','旧资料','legacy.pdf',18,'PDF','old-checksum','历史操作人')",
        ] { sqlx::query(sql).execute(db.pool()).await.map_err(|e|e.to_string())?; }
        return Ok(Value::Null);
    }
    if command == "test_attachment_summary" {
        let row:(i64,i64,i64,f64)=sqlx::query_as("SELECT (SELECT COUNT(*) FROM attachment_contents),(SELECT COUNT(*) FROM attachment_original_links),(SELECT COUNT(*) FROM vouchers WHERE company_id='a'),(SELECT COALESCE(SUM(total_debit),0) FROM vouchers WHERE company_id='a')").fetch_one(db.pool()).await.map_err(|e|e.to_string())?;
        return Ok(json!({"contents":row.0,"links":row.1,"vouchers":row.2,"total_debit":row.3}));
    }
    if command == "test_seed_audit" {
        for row in args.as_array().ok_or("审计夹具必须为列表")? {
            sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
                .bind(argument(row,"id")?).bind(argument(row,"company_id")?).bind(argument(row,"module_name")?).bind(argument(row,"action")?).bind(optional(row,"object_ref"))
                .bind(argument(row,"risk_level")?).bind(argument(row,"result")?).bind(optional(row,"detail")).bind(optional(row,"operator")).bind(argument(row,"created_at")?)
                .execute(db.pool()).await.map_err(|e|e.to_string())?;
        }
        return Ok(Value::Null);
    }
    if command == "test_audit_read_unavailable" {
        let query = if args.as_bool() == Some(true) {
            "ALTER TABLE operation_audit_logs RENAME TO audit_temporarily_unavailable"
        } else {
            "ALTER TABLE audit_temporarily_unavailable RENAME TO operation_audit_logs"
        };
        sqlx::query(query)
            .execute(db.pool())
            .await
            .map_err(|e| e.to_string())?;
        return Ok(Value::Null);
    }
    if command == "test_seed_companies" {
        let rows = args.as_array().ok_or("企业夹具必须为列表")?;
        for row in rows {
            let id = argument(row, "id")?;
            let name = argument(row, "name")?;
            sqlx::query("INSERT OR IGNORE INTO companies(id,code,name) VALUES(?,?,?)")
                .bind(&id)
                .bind(&id)
                .bind(name)
                .execute(db.pool())
                .await
                .map_err(|e| e.to_string())?;
        }
        return Ok(Value::Null);
    }
    if command == "test_set_role" {
        let role = argument(&args, "role")?;
        if !["admin", "viewer", "accountant"].contains(&role.as_str()) {
            return Err("夹具角色不支持".into());
        }
        sqlx::query("UPDATE users SET role=?,role_id=NULL WHERE id='reval-user'")
            .bind(role)
            .execute(db.pool())
            .await
            .map_err(|e| e.to_string())?;
        sqlx::query("INSERT OR IGNORE INTO user_companies(id,user_id,company_id) VALUES('gateway-a','reval-user','a')").execute(db.pool()).await.map_err(|e|e.to_string())?;
        return Ok(Value::Null);
    }
    if !matches!(command, "check" | "get_auth_setup_status")
        && args.get("authToken").and_then(Value::as_str) != Some(token)
    {
        return Err("隔离测试会话不一致".into());
    }
    match command {
        "get_attachment_records" => serde_json::to_value(
            super::attachment_originals::get_attachment_records(
                argument(&args, "companyId")?,
                optional(&args, "period"),
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "get_attachment_targets" => serde_json::to_value(
            super::attachment_originals::get_attachment_targets(
                argument(&args, "companyId")?,
                argument(&args, "period")?,
                argument(&args, "entityKind")?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "register_attachment_originals" => serde_json::to_value(
            super::attachment_originals::register_attachment_originals(
                serde_json::from_value(args["input"].clone()).map_err(|e| e.to_string())?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "associate_attachment_original" => serde_json::to_value(
            super::attachment_originals::associate_attachment_original(
                serde_json::from_value(args["input"].clone()).map_err(|e| e.to_string())?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "read_attachment_original" => serde_json::to_value(
            super::attachment_originals::read_attachment_original(
                argument(&args, "recordId")?,
                argument(&args, "expectedSha256")?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "verify_attachment_original" => serde_json::to_value(
            super::attachment_originals::verify_attachment_original(
                argument(&args, "recordId")?,
                argument(&args, "expectedSha256")?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "download_attachment_original" => serde_json::to_value(
            super::attachment_originals::download_attachment_original(
                argument(&args, "recordId")?,
                argument(&args, "expectedSha256")?,
                argument(&args, "targetPath")?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "delete_attachment_original" => serde_json::to_value(
            super::attachment_originals::delete_attachment_original(
                serde_json::from_value(args["expected"].clone()).map_err(|e| e.to_string())?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "copy_attachment_associations" => serde_json::to_value(
            super::attachment_originals::copy_attachment_associations(
                argument(&args, "companyId")?,
                argument(&args, "period")?,
                argument(&args, "sourceVoucherId")?,
                argument(&args, "targetVoucherId")?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "get_operation_audit_logs" => serde_json::to_value(
            super::automation::get_operation_audit_logs(
                optional(&args, "companyId"),
                optional(&args, "moduleName"),
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "check" => serde_json::to_value(super::auth::check(optional(&args, "token"), db).await?)
            .map_err(|e| e.to_string()),
        "get_auth_setup_status" => {
            serde_json::to_value(super::auth::get_auth_setup_status(db).await?)
                .map_err(|e| e.to_string())
        }
        "get_companies" => {
            serde_json::to_value(super::companies::get_companies(token.into(), db).await?)
                .map_err(|e| e.to_string())
        }
        "get_accounting_periods" => serde_json::to_value(
            super::periods::get_accounting_periods(argument(&args, "companyId")?, db).await?,
        )
        .map_err(|e| e.to_string()),
        "ensure_periods" => serde_json::to_value(
            super::periods::ensure_periods(argument(&args, "companyId")?, db).await?,
        )
        .map_err(|e| e.to_string()),
        "get_voucher_words" => serde_json::to_value(
            super::periods::get_voucher_words(argument(&args, "companyId")?, db).await?,
        )
        .map_err(|e| e.to_string()),
        "create_export_job" => serde_json::to_value(
            super::export_jobs::create_export_job(
                serde_json::from_value::<CreateExportJobInput>(
                    args.get("input").cloned().ok_or("缺少归档输入")?,
                )
                .map_err(|e| e.to_string())?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "get_export_jobs" => serde_json::to_value(
            super::export_jobs::get_export_jobs(
                argument(&args, "scopeKind")?,
                optional(&args, "companyId"),
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "get_export_activity" => serde_json::to_value(
            super::export_jobs::get_export_activity(
                argument(&args, "scopeKind")?,
                optional(&args, "companyId"),
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "verify_export_artifact" => serde_json::to_value(
            super::export_artifacts::verify_export_artifact(
                argument(&args, "jobId")?,
                argument(&args, "expectedSha256")?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "delete_export_artifact" => serde_json::to_value(
            super::export_artifacts::delete_export_artifact(
                argument(&args, "jobId")?,
                argument(&args, "expectedSha256")?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        "download_export_artifact" => serde_json::to_value(
            super::export_artifacts::download_export_artifact(
                argument(&args, "jobId")?,
                argument(&args, "expectedSha256")?,
                argument(&args, "targetPath")?,
                token.into(),
                db,
            )
            .await?,
        )
        .map_err(|e| e.to_string()),
        _ => Err(format!("隔离导出网关不支持命令：{command}")),
    }
}

#[tokio::test]
async fn export_ui_gateway_uses_actual_handlers_and_private_temporary_database() {
    let path = std::env::temp_dir().join(format!(
        "accounting-export-ui-gateway-{}",
        uuid::Uuid::new_v4()
    ));
    let db = Database::new(path.clone()).await.unwrap();
    sqlx::query("INSERT INTO companies(id,code,name,enable_year,enable_month) VALUES('a','A','原件联调企业甲',2026,12),('b','B','原件联调企业乙',2026,12)").execute(db.pool()).await.unwrap();
    let mut tx = db.pool().begin().await.unwrap();
    for id in ["a", "b"] {
        Database::insert_account_codes_for_system(&mut tx, id, "small_enterprise")
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
    let (app, token) = super::currency_revaluation_managed_tests::actor(&db).await;
    let bytes = b"%PDF-1.7\ngateway original\n%%EOF";
    let digest = format!("{:x}", Sha256::digest(bytes));
    let input = json!({"scope_kind":"account","company_id":"a","source_resource":"reports","file_name":"gateway.pdf","module_name":"原件联调","format":"PDF","data_scope":"2026-12","fingerprint":"gateway","template_kind":"accounting","row_count":1,"artifact":{"base64":base64::engine::general_purpose::STANDARD.encode(bytes),"sha256":digest}});
    let created = dispatch(
        "create_export_job",
        json!({"input":input,"authToken":token}),
        &token,
        &app,
    )
    .await
    .unwrap();
    let copy = path.join("gateway-copy.pdf");
    let receipt = dispatch(
        "download_export_artifact",
        json!({"jobId":created["id"],"expectedSha256":digest,"targetPath":copy,"authToken":token}),
        &token,
        &app,
    )
    .await
    .unwrap();
    assert_eq!(receipt["sha256"], digest);
    assert_eq!(std::fs::read(copy).unwrap(), bytes);
    assert!(dispatch(
        "get_export_jobs",
        json!({"scopeKind":"account","companyId":"a","authToken":"wrong-session"}),
        &token,
        &app
    )
    .await
    .is_err());
    if std::env::var("EXPORT_UI_STDIO_GATEWAY").as_deref() == Ok("1") {
        let check = super::auth::check(Some(token.clone()), app.state::<Database>())
            .await
            .unwrap();
        let companies = super::companies::get_companies(token.clone(), app.state::<Database>())
            .await
            .unwrap();
        // Session material is streamed in memory only; no token is written to a fixture file.
        reply(
            json!({"ready":true,"token":token,"check":check,"companies":companies,"directory":path}),
        );
        let mut count = 0;
        for line in std::io::stdin().lock().lines() {
            let line = line.unwrap();
            if line.len() > 40 * 1024 * 1024 {
                panic!("隔离网关请求过大")
            }
            let message: Value = serde_json::from_str(&line).unwrap();
            let result = dispatch(
                message["command"].as_str().unwrap(),
                message.get("args").cloned().unwrap_or_else(|| json!({})),
                &token,
                &app,
            )
            .await;
            reply(match result {
                Ok(value) => json!({"id":message["id"],"value":value}),
                Err(error) => json!({"id":message["id"],"error":error}),
            });
            count += 1;
        }
        assert!(
            count > 0,
            "interactive gateway must exercise actual commands"
        );
    }
    db.pool().close().await;
    crate::test_support::remove_test_data_dir(&path, "removes private export UI gateway");
}
