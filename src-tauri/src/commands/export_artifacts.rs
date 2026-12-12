use super::export_jobs::{authorize_scope, read_job};
use crate::db::{CreateExportJobInput, Database, DbPool, ExportJobRecord};
use base64::Engine;
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use tauri::State;

const MAX_BYTES: usize = 25 * 1024 * 1024;

#[derive(Debug, serde::Serialize)]
pub struct ArtifactReceipt {
    pub file_name: String,
    pub sha256: String,
    pub byte_length: i64,
}

pub(super) fn decode_input(i: &CreateExportJobInput) -> Result<Option<(Vec<u8>, String)>, String> {
    let Some(a) = &i.artifact else {
        return Ok(None);
    };
    if i.source_resource.is_none() {
        return Err("归档原件必须明确来源模块权限".into());
    }
    if a.base64.len() > MAX_BYTES.div_ceil(3) * 4
        || a.sha256.len() != 64
        || !a
            .sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        || i.status.as_deref().unwrap_or("已完成") != "已完成"
    {
        return Err("导出原件大小、摘要或状态无效（单文件上限25MiB）".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&a.base64)
        .map_err(|_| "导出原件编码无效")?;
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err("导出原件不能为空或超过25MiB".into());
    }
    let valid_format = match i.format.as_str() {
        "Excel" => {
            i.file_name.to_ascii_lowercase().ends_with(".xlsx") && bytes.starts_with(b"PK\x03\x04")
        }
        "PDF" => i.file_name.to_ascii_lowercase().ends_with(".pdf") && bytes.starts_with(b"%PDF-"),
        _ => false,
    };
    if !valid_format || format!("{:x}", Sha256::digest(&bytes)) != a.sha256 {
        return Err("导出原件格式或SHA-256内容校验失败".into());
    }
    Ok(Some((bytes, a.sha256.clone())))
}

pub(super) async fn read_verified(
    c: &mut SqliteConnection,
    r: &ExportJobRecord,
    expected_sha256: &str,
) -> Result<Vec<u8>, String> {
    if r.artifact_state != "stored" {
        return Err(match r.artifact_state.as_str() {
            "deleted" => "归档原件已手动删除，不能再次下载",
            "print" => "打印预览不生成归档文件",
            _ => "该记录没有保存原件，不能从任务信息重建文件",
        }
        .into());
    }
    if r.artifact_sha256.as_deref() != Some(expected_sha256) {
        return Err("原件摘要已变化，请刷新后重新核对".into());
    }
    let size: Option<i64> = sqlx::query_scalar(
        "SELECT length(content) FROM export_artifacts WHERE job_id=? AND deleted_at IS NULL",
    )
    .bind(&r.id)
    .fetch_optional(&mut *c)
    .await
    .map_err(|e| e.to_string())?
    .flatten();
    if size != r.artifact_size || !size.is_some_and(|s| s > 0 && s <= MAX_BYTES as i64) {
        return Err("归档原件缺失或长度不一致，已阻止下载".into());
    }
    let bytes: Vec<u8> = sqlx::query_scalar("SELECT content FROM export_artifacts WHERE job_id=?")
        .bind(&r.id)
        .fetch_one(&mut *c)
        .await
        .map_err(|e| e.to_string())?;
    if format!("{:x}", Sha256::digest(&bytes)) != expected_sha256 {
        return Err("归档原件SHA-256校验失败，已阻止下载".into());
    }
    Ok(bytes)
}

async fn audit(
    c: &mut SqliteConnection,
    r: &ExportJobRecord,
    action: &str,
    actor: &str,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'下载中心',?,?,'normal','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(&r.company_id).bind(action).bind(&r.id)
        .bind(serde_json::json!({"file_name":r.file_name,"sha256":r.artifact_sha256,"byte_length":r.artifact_size}).to_string())
        .bind(actor).execute(c).await.map_err(|e| format!("记录原件操作审计失败: {e}"))?;
    Ok(())
}

fn receipt(r: &ExportJobRecord) -> Result<ArtifactReceipt, String> {
    Ok(ArtifactReceipt {
        file_name: r.file_name.clone(),
        sha256: r.artifact_sha256.clone().ok_or("归档摘要缺失")?,
        byte_length: r.artifact_size.ok_or("归档长度缺失")?,
    })
}

async fn authorized_job(
    c: &mut SqliteConnection,
    pool: &DbPool,
    token: &str,
    command: &str,
    job_id: &str,
) -> Result<(ExportJobRecord, String), String> {
    let row = read_job(c, job_id).await?;
    let actor = authorize_scope(
        pool,
        token,
        command,
        &row.scope_kind,
        row.company_id.as_deref(),
    )
    .await?;
    let action = if command == "download_export_artifact" {
        "export"
    } else {
        "view"
    };
    if !super::auth::export_source_allowed(pool, token, row.source_resource.as_deref(), action)
        .await?
    {
        return Err("当前账户无权访问该原件的来源模块".into());
    }
    Ok((row, actor))
}

#[tauri::command]
pub async fn verify_export_artifact(
    job_id: String,
    expected_sha256: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<ArtifactReceipt, String> {
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let (row, actor) = authorized_job(
        &mut tx,
        db.pool(),
        &auth_token,
        "verify_export_artifact",
        &job_id,
    )
    .await?;
    read_verified(&mut tx, &row, &expected_sha256).await?;
    audit(&mut tx, &row, "核验导出原件", &actor).await?;
    if read_job(&mut tx, &job_id).await? != row {
        return Err("原件记录回读不一致，已回滚".into());
    }
    read_verified(&mut tx, &row, &expected_sha256).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    receipt(&row)
}

#[tauri::command]
pub async fn delete_export_artifact(
    job_id: String,
    expected_sha256: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<ExportJobRecord, String> {
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let (row, actor) = authorized_job(
        &mut tx,
        db.pool(),
        &auth_token,
        "delete_export_artifact",
        &job_id,
    )
    .await?;
    if row.artifact_state != "stored" || row.artifact_sha256.as_deref() != Some(&expected_sha256) {
        return Err("归档状态或摘要已变化，请刷新后重新核对".into());
    }
    let deleted_at = chrono::Utc::now().to_rfc3339();
    sqlx::query("UPDATE export_artifacts SET content=NULL,deleted_at=?,deleted_by=? WHERE job_id=? AND sha256=? AND deleted_at IS NULL")
        .bind(&deleted_at).bind(&actor).bind(&job_id).bind(&expected_sha256).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    audit(&mut tx, &row, "删除归档原件", &actor).await?;
    let mut wanted = row;
    wanted.artifact_state = "deleted".into();
    wanted.artifact_deleted_at = Some(deleted_at);
    let actual = read_job(&mut tx, &job_id).await?;
    let tombstone: (Option<Vec<u8>>, Option<String>) =
        sqlx::query_as("SELECT content,deleted_by FROM export_artifacts WHERE job_id=?")
            .bind(&job_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if actual != wanted || tombstone != (None, Some(actor)) {
        return Err("原件删除回读不一致，已回滚".into());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(actual)
}

// A failed audit or commit removes only the copy this call exclusively created.
pub(super) struct StagedCopy {
    path: std::path::PathBuf,
    file: Option<std::fs::File>,
    keep: bool,
}
impl StagedCopy {
    fn create(target: &Path) -> Result<Self, String> {
        if !target.is_absolute() || !target.parent().is_some_and(Path::is_dir) {
            return Err("请选择已有文件夹中的绝对保存路径".into());
        }
        let mut options = std::fs::OpenOptions::new();
        options.read(true).write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options
            .open(target)
            .map_err(|e| format!("保存副本失败（不会覆盖已有文件）: {e}"))?;
        Ok(Self {
            path: target.to_path_buf(),
            file: Some(file),
            keep: false,
        })
    }
    pub(super) fn write(target: &Path, bytes: &[u8]) -> Result<Self, String> {
        let mut copy = Self::create(target)?;
        let f = copy.file.as_mut().ok_or("保存文件句柄缺失")?;
        f.write_all(bytes)
            .and_then(|_| f.sync_all())
            .map_err(|e| e.to_string())?;
        f.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        let mut saved = Vec::with_capacity(bytes.len());
        f.read_to_end(&mut saved).map_err(|e| e.to_string())?;
        if saved != bytes {
            return Err("保存副本回读不一致".into());
        }
        Ok(copy)
    }
    pub(super) fn stream(
        target: &Path,
        source: &mut impl Read,
    ) -> Result<(Self, String, u64), String> {
        let mut copy = Self::create(target)?;
        let file = copy.file.as_mut().ok_or("保存文件句柄缺失")?;
        let mut input_hash = Sha256::new();
        let mut length = 0_u64;
        let mut buffer = [0_u8; 65536];
        loop {
            let read = source.read(&mut buffer).map_err(|e| e.to_string())?;
            if read == 0 {
                break;
            }
            file.write_all(&buffer[..read]).map_err(|e| e.to_string())?;
            input_hash.update(&buffer[..read]);
            length += read as u64;
        }
        file.sync_all().map_err(|e| e.to_string())?;
        file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        let mut output_hash = Sha256::new();
        let mut saved_length = 0_u64;
        loop {
            let read = file.read(&mut buffer).map_err(|e| e.to_string())?;
            if read == 0 {
                break;
            }
            output_hash.update(&buffer[..read]);
            saved_length += read as u64;
        }
        let digest = input_hash.finalize();
        if digest != output_hash.finalize() || length != saved_length {
            return Err("保存副本摘要或长度回读不一致".into());
        }
        Ok((copy, format!("{digest:x}"), length))
    }
    pub(super) fn retain(mut self) {
        self.keep = true;
    }
}
impl Drop for StagedCopy {
    fn drop(&mut self) {
        if !self.keep {
            #[cfg(unix)]
            let owned = {
                use std::os::unix::fs::MetadataExt;
                self.file
                    .as_ref()
                    .and_then(|f| f.metadata().ok())
                    .zip(std::fs::symlink_metadata(&self.path).ok())
                    .is_some_and(|(a, b)| a.dev() == b.dev() && a.ino() == b.ino())
            };
            #[cfg(not(unix))]
            let owned = self
                .file
                .as_ref()
                .and_then(|f| f.metadata().ok())
                .zip(std::fs::symlink_metadata(&self.path).ok())
                .is_some_and(|(a, b)| {
                    b.is_file()
                        && a.len() == b.len()
                        && a.created()
                            .ok()
                            .is_some_and(|t| b.created().ok() == Some(t))
                        && a.modified()
                            .ok()
                            .is_some_and(|t| b.modified().ok() == Some(t))
                });
            self.file.take();
            if owned {
                let _ = std::fs::remove_file(&self.path);
            }
        }
    }
}

#[tauri::command]
pub async fn download_export_artifact(
    job_id: String,
    expected_sha256: String,
    target_path: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<ArtifactReceipt, String> {
    let target = Path::new(&target_path);
    if !target.is_absolute() || !target.parent().is_some_and(Path::is_dir) {
        return Err("请选择已有文件夹中的绝对保存路径".into());
    }
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let (row, actor) = authorized_job(
        &mut tx,
        db.pool(),
        &auth_token,
        "download_export_artifact",
        &job_id,
    )
    .await?;
    let bytes = read_verified(&mut tx, &row, &expected_sha256).await?;
    let extension = if row.format == "Excel" {
        "xlsx"
    } else if row.format == "PDF" {
        "pdf"
    } else {
        return Err("该归档格式暂不支持保存".into());
    };
    if !target
        .extension()
        .is_some_and(|e| e.to_string_lossy().eq_ignore_ascii_case(extension))
    {
        return Err("保存文件扩展名与原件格式不一致".into());
    }
    let copy = StagedCopy::write(target, &bytes)?;
    audit(&mut tx, &row, "再次下载原件", &actor).await?;
    if read_job(&mut tx, &job_id).await? != row {
        return Err("原件记录回读不一致，已回滚".into());
    }
    read_verified(&mut tx, &row, &expected_sha256).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    copy.retain();
    receipt(&row)
}
