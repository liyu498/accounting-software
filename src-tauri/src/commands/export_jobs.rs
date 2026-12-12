use crate::commands::auth::authenticated_actor;
use crate::db::{CreateExportJobInput, Database, DbPool, ExportJobRecord};
use tauri::State;

pub(super) const EXPORT_JOB_SELECT: &str = r#"
    SELECT j.id, j.scope_kind, j.company_id, j.source_resource, j.file_name, j.module_name, j.format,
           j.data_scope, j.fingerprint, j.operator, j.status, j.template_kind,
           j.row_count, j.expires_at, j.created_at,
           a.sha256 AS artifact_sha256, a.byte_length AS artifact_size,
           a.deleted_at AS artifact_deleted_at,
           CASE WHEN a.deleted_at IS NOT NULL THEN 'deleted'
                WHEN a.job_id IS NOT NULL THEN 'stored'
                WHEN j.format = '打印预览' THEN 'print'
                ELSE 'missing' END AS artifact_state
    FROM export_jobs j LEFT JOIN export_artifacts a ON a.job_id=j.id
"#;

pub(super) async fn authorize_scope(
    pool: &DbPool,
    token: &str,
    command: &str,
    scope: &str,
    company_id: Option<&str>,
) -> Result<String, String> {
    let user_id = super::auth::validate_session_token(token)?;
    match (scope, company_id) {
        ("agency", None) => {
            super::auth::authorize_user_command(
                pool,
                &user_id,
                "get_agency_adapter_authorizations",
                &serde_json::json!({}),
            )
            .await?;
        }
        ("account", Some(id)) if !id.trim().is_empty() => {}
        _ => return Err("导出任务范围与账套不一致".into()),
    }
    super::auth::authorize_user_command(
        pool,
        &user_id,
        command,
        &serde_json::json!({"companyId": company_id}),
    )
    .await?;
    authenticated_actor(pool, token).await
}

pub(super) async fn read_job(
    c: &mut sqlx::SqliteConnection,
    id: &str,
) -> Result<ExportJobRecord, String> {
    sqlx::query_as(&format!("{EXPORT_JOB_SELECT} WHERE j.id=?"))
        .bind(id)
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "导出记录不存在".into())
}

fn validate_input(input: &CreateExportJobInput) -> Result<(), String> {
    if input
        .source_resource
        .as_deref()
        .is_some_and(|r| !super::auth::valid_export_resource(r))
    {
        return Err("导出来源权限类型无效".into());
    }
    if !matches!(input.scope_kind.as_str(), "account" | "agency") {
        return Err("导出任务范围仅支持账套或机构".to_string());
    }
    let company_id = input
        .company_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if (input.scope_kind == "account" && company_id.is_none())
        || (input.scope_kind == "agency" && company_id.is_some())
    {
        return Err("账套导出必须指定账套，机构导出不能绑定单一账套".to_string());
    }
    if input.file_name.trim().is_empty()
        || input.module_name.trim().is_empty()
        || input.format.trim().is_empty()
        || input.data_scope.trim().is_empty()
        || input.fingerprint.trim().is_empty()
        || input.template_kind.trim().is_empty()
    {
        return Err("导出文件、模块、格式、数据范围、任务指纹和模板类型不能为空".to_string());
    }
    if input.fingerprint.len() > 128 || input.row_count < 0 {
        return Err("导出任务指纹或数据行数无效".to_string());
    }
    if input.file_name.chars().count() > 240
        || input
            .file_name
            .chars()
            .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
        || [&input.module_name, &input.data_scope, &input.template_kind]
            .iter()
            .any(|s| s.chars().count() > 1000 || s.chars().any(char::is_control))
    {
        return Err("导出文件名或元数据无效".into());
    }
    if !matches!(
        input.status.as_deref().unwrap_or("已完成"),
        "已完成" | "待确认" | "异常"
    ) {
        return Err("导出任务状态无效".to_string());
    }
    Ok(())
}

async fn insert_export_job_record(
    connection: &mut sqlx::SqliteConnection,
    input: CreateExportJobInput,
    actor: &str,
) -> Result<ExportJobRecord, String> {
    validate_input(&input)?;
    let artifact = super::export_artifacts::decode_input(&input)?;
    let id = uuid::Uuid::new_v4().to_string();
    let status = input.status.as_deref().unwrap_or("已完成");
    let created_at = chrono::Utc::now().to_rfc3339();
    let wanted = ExportJobRecord {
        id: id.clone(),
        scope_kind: input.scope_kind.trim().into(),
        company_id: input.company_id.as_deref().map(str::trim).map(String::from),
        source_resource: input.source_resource.clone(),
        file_name: input.file_name.trim().into(),
        module_name: input.module_name.trim().into(),
        format: input.format.trim().into(),
        data_scope: input.data_scope.trim().into(),
        fingerprint: input.fingerprint.trim().into(),
        operator: actor.into(),
        status: status.into(),
        template_kind: input.template_kind.trim().into(),
        row_count: input.row_count,
        expires_at: None,
        created_at: created_at.clone(),
        artifact_sha256: artifact.as_ref().map(|(_, sha)| sha.clone()),
        artifact_size: artifact.as_ref().map(|(bytes, _)| bytes.len() as i64),
        artifact_deleted_at: None,
        artifact_state: if artifact.is_some() {
            "stored"
        } else if input.format == "打印预览" {
            "print"
        } else {
            "missing"
        }
        .into(),
    };
    let mut transaction = connection;
    sqlx::query(
        r#"INSERT INTO export_jobs
           (id, scope_kind, company_id, source_resource, file_name, module_name, format,
            data_scope, fingerprint, operator, status, template_kind,
            row_count, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"#,
    )
    .bind(&id)
    .bind(input.scope_kind.trim())
    .bind(
        input
            .company_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty()),
    )
    .bind(&input.source_resource)
    .bind(input.file_name.trim())
    .bind(input.module_name.trim())
    .bind(input.format.trim())
    .bind(input.data_scope.trim())
    .bind(input.fingerprint.trim())
    .bind(actor)
    .bind(status)
    .bind(input.template_kind.trim())
    .bind(input.row_count)
    .bind(Option::<String>::None)
    .bind(&created_at)
    .execute(&mut *transaction)
    .await
    .map_err(|error| format!("保存导出任务失败: {error}"))?;
    if let Some((bytes, sha)) = artifact {
        sqlx::query(
            "INSERT INTO export_artifacts(job_id,content,sha256,byte_length) VALUES(?,?,?,?)",
        )
        .bind(&id)
        .bind(&bytes)
        .bind(sha)
        .bind(bytes.len() as i64)
        .execute(&mut *transaction)
        .await
        .map_err(|e| e.to_string())?;
    }
    sqlx::query(
        r#"INSERT INTO operation_audit_logs
           (id, company_id, module_name, action, object_ref, risk_level, result, detail, operator, created_at)
           VALUES (?, ?, '下载中心', '登记导出任务', ?, ?, ?, ?, ?, datetime('now'))"#,
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(
        input
            .company_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty()),
    )
    .bind(&id)
    .bind(if input.template_kind == "tax" {
        "medium"
    } else {
        "normal"
    })
    .bind(if status == "异常" { "failed" } else { "success" })
    .bind(format!(
        "{} · {} · {} 行 · {}",
        input.file_name.trim(),
        input.format.trim(),
        input.row_count,
        input.fingerprint.trim()
    ))
    .bind(actor)
    .execute(&mut *transaction)
    .await
    .map_err(|error| format!("写入导出任务审计失败: {error}"))?;
    let actual = read_job(&mut transaction, &id).await?;
    if actual != wanted {
        return Err("导出任务回读不一致，已回滚".into());
    }
    if actual.artifact_state == "stored" {
        super::export_artifacts::read_verified(
            &mut transaction,
            &actual,
            actual.artifact_sha256.as_deref().ok_or("原件摘要缺失")?,
        )
        .await?;
    }
    Ok(actual)
}

#[cfg(test)]
async fn create_export_job_record(
    pool: &DbPool,
    input: CreateExportJobInput,
    actor: &str,
) -> Result<ExportJobRecord, String> {
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let row = insert_export_job_record(&mut tx, input, actor).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}

async fn get_export_job_records(
    pool: &DbPool,
    scope_kind: &str,
    company_id: Option<&str>,
) -> Result<Vec<ExportJobRecord>, String> {
    if !matches!(scope_kind, "account" | "agency") {
        return Err("导出任务范围无效".to_string());
    }
    if scope_kind == "account" {
        let company_id = company_id
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "查看账套导出任务前必须选择账套".to_string())?;
        sqlx::query_as(&format!(
            "{EXPORT_JOB_SELECT} WHERE j.scope_kind = 'account' AND j.company_id = ? ORDER BY j.created_at DESC, j.id DESC"
        ))
        .bind(company_id)
        .fetch_all(pool)
        .await
        .map_err(|error| format!("查询账套导出任务失败: {error}"))
    } else {
        sqlx::query_as(&format!(
            "{EXPORT_JOB_SELECT} WHERE j.scope_kind = 'agency' AND j.company_id IS NULL ORDER BY j.created_at DESC, j.id DESC"
        ))
        .fetch_all(pool)
        .await
        .map_err(|error| format!("查询机构导出任务失败: {error}"))
    }
}

#[tauri::command]
pub async fn get_export_jobs(
    scope_kind: String,
    company_id: Option<String>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Vec<ExportJobRecord>, String> {
    authorize_scope(
        db.pool(),
        &auth_token,
        "get_export_jobs",
        &scope_kind,
        company_id.as_deref(),
    )
    .await?;
    let rows = get_export_job_records(db.pool(), &scope_kind, company_id.as_deref()).await?;
    let mut visible = Vec::new();
    let mut permissions = std::collections::BTreeMap::new();
    for row in rows {
        let allowed = if let Some(allowed) = permissions.get(&row.source_resource) {
            *allowed
        } else {
            let allowed = super::auth::export_source_allowed(
                db.pool(),
                &auth_token,
                row.source_resource.as_deref(),
                "view",
            )
            .await?;
            permissions.insert(row.source_resource.clone(), allowed);
            allowed
        };
        if allowed {
            visible.push(row)
        }
    }
    Ok(visible)
}

#[tauri::command]
pub async fn get_export_activity(
    scope_kind: String,
    company_id: Option<String>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Vec<crate::db::OperationAuditLog>, String> {
    let jobs = get_export_jobs(scope_kind, company_id, auth_token, db.clone()).await?;
    if jobs.is_empty() {
        return Ok(Vec::new());
    }
    let ids = serde_json::to_string(&jobs.iter().map(|r| r.id.as_str()).collect::<Vec<_>>())
        .map_err(|e| e.to_string())?;
    sqlx::query_as(
        "SELECT id,company_id,NULL AS company_name,module_name,action,object_ref,
                risk_level,result,detail,operator,
                strftime('%Y-%m-%dT%H:%M:%fZ',created_at) AS created_at
         FROM operation_audit_logs
         WHERE module_name='下载中心' AND object_ref IN (SELECT value FROM json_each(?))
         ORDER BY operation_audit_logs.created_at DESC,rowid DESC LIMIT 100",
    )
    .bind(ids)
    .fetch_all(db.pool())
    .await
    .map_err(|e| format!("读取导出实际日志失败: {e}"))
}

#[tauri::command]
pub async fn create_export_job(
    input: CreateExportJobInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<ExportJobRecord, String> {
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    authorize_scope(
        db.pool(),
        &auth_token,
        "create_export_job",
        &input.scope_kind,
        input.company_id.as_deref(),
    )
    .await?;
    if !super::auth::export_source_allowed(
        db.pool(),
        &auth_token,
        input.source_resource.as_deref(),
        "export",
    )
    .await?
    {
        return Err("当前账户无权导出该来源模块".into());
    }
    let row = insert_export_job_record(&mut tx, input, &actor).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::{create_export_job_record, get_export_job_records};
    use crate::db::{CreateExportJobInput, Database};

    #[tokio::test]
    async fn generated_file_bytes_are_archived_without_expiry() {
        use base64::Engine;
        use sha2::{Digest, Sha256};
        let path = std::env::temp_dir().join(format!(
            "accounting-export-original-{}",
            uuid::Uuid::new_v4()
        ));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query("INSERT INTO companies(id,code,name) VALUES('original-company','ORIGINAL','原件隔离测试')").execute(db.pool()).await.unwrap();
        let bytes = b"%PDF-1.7\noriginal export, not current business data\n%%EOF";
        let sha = format!("{:x}", Sha256::digest(bytes));
        let input = serde_json::from_value(serde_json::json!({
            "scope_kind":"account","company_id":"original-company","source_resource":"reports","file_name":"原件.pdf",
            "module_name":"原件测试","format":"PDF","data_scope":"2026-12",
            "fingerprint":"metadata-only","template_kind":"accounting","row_count":1,
            "artifact":{"base64":base64::engine::general_purpose::STANDARD.encode(bytes),"sha256":sha}
        })).unwrap();
        let record = create_export_job_record(db.pool(), input, "实际操作人")
            .await
            .unwrap();
        let serialized = serde_json::to_value(&record).unwrap();
        assert_eq!(
            serialized["artifact_sha256"], sha,
            "must archive the generated original, not just its task fingerprint"
        );
        assert_eq!(
            record.expires_at, None,
            "originals do not expire automatically"
        );
        let saved: Vec<u8> =
            sqlx::query_scalar("SELECT content FROM export_artifacts WHERE job_id=?")
                .bind(&record.id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(saved, bytes);
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "removes original fixture");
    }

    #[tokio::test]
    async fn export_jobs_are_immutable_scoped_and_audited() {
        let data_dir =
            std::env::temp_dir().join(format!("accounting-export-jobs-{}", uuid::Uuid::new_v4()));
        let database = Database::new(data_dir.clone())
            .await
            .expect("initializes export database");
        sqlx::query(
            "INSERT INTO companies (id, code, name) VALUES ('company-1', 'C001', '导出测试企业')",
        )
        .execute(database.pool())
        .await
        .expect("creates company");

        create_export_job_record(
            database.pool(),
            CreateExportJobInput {
                scope_kind: "account".to_string(),
                company_id: Some("company-1".to_string()),
                source_resource: None,
                file_name: "明细账.xlsx".to_string(),
                module_name: "明细账".to_string(),
                format: "Excel".to_string(),
                data_scope: "2026-05".to_string(),
                fingerprint: "h12345678".to_string(),
                status: None,
                template_kind: "accounting".to_string(),
                row_count: 10,
                artifact: None,
            },
            "李会计",
        )
        .await
        .expect("creates account export job");
        create_export_job_record(
            database.pool(),
            CreateExportJobInput {
                scope_kind: "agency".to_string(),
                company_id: None,
                source_resource: None,
                file_name: "客户清单.pdf".to_string(),
                module_name: "机构-客户总览".to_string(),
                format: "PDF".to_string(),
                data_scope: "全部客户".to_string(),
                fingerprint: "h87654321".to_string(),
                status: None,
                template_kind: "agency".to_string(),
                row_count: 3,
                artifact: None,
            },
            "李会计",
        )
        .await
        .expect("creates agency export job");

        let account_jobs = get_export_job_records(database.pool(), "account", Some("company-1"))
            .await
            .expect("reads account exports");
        let agency_jobs = get_export_job_records(database.pool(), "agency", None)
            .await
            .expect("reads agency exports");
        assert_eq!(account_jobs.len(), 1);
        assert_eq!(agency_jobs.len(), 1);
        assert_eq!(account_jobs[0].operator, "李会计");
        let audits: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name = '下载中心' AND action = '登记导出任务' AND operator = '李会计'",
        )
        .fetch_one(database.pool())
        .await
        .expect("counts export audits");
        assert_eq!(audits, 2);

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(&data_dir, "removes export database");
    }
}
