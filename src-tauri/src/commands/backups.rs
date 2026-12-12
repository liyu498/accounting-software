use crate::db::{secure_private_directory, secure_private_file, Database};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::State;

static BACKUP_OPERATIONS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackupSnapshot {
    pub id: String,
    pub file_name: String,
    pub created_at: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackupVerification {
    pub id: String,
    pub file_name: String,
    pub valid: bool,
    pub message: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub checked_at: String,
    pub checked_by: String,
    pub snapshot_modified_at: String,
    pub integrity_valid: bool,
    pub foreign_keys_valid: bool,
    pub compatible: bool,
    pub schema_version: Option<i64>,
    pub target_schema_version: i64,
    pub company_count: Option<i64>,
    pub voucher_count: Option<i64>,
    pub period_count: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackupExport {
    pub backup_id: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub message: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingLocalRestore {
    pub backup_id: String,
    pub actor: String,
    pub scheduled_at: String,
    pub safety_backup_id: String,
    #[serde(default)]
    pub snapshot_sha256: Option<String>,
    #[serde(default)]
    pub snapshot_size_bytes: Option<u64>,
    #[serde(default)]
    pub source_state_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackupRestoreSchedule {
    pub backup_id: String,
    pub safety_backup_id: String,
    pub scheduled_at: String,
    pub restart_required: bool,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingRestoreStatus {
    pub marker_sha256: String,
    pub request: Option<PendingLocalRestore>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackupStatus {
    pub scope: &'static str,
    pub current_schema_version: i64,
    pub automatic_interval_hours: i64,
    pub automatic_retention: usize,
    pub pending_restore: Option<PendingRestoreStatus>,
    pub verifications: Vec<LocalBackupVerification>,
    pub unreadable_verifications: usize,
    pub last_restore_event: Option<crate::db::OperationAuditLog>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelLocalRestoreResult {
    pub marker_sha256: String,
    pub backup_id: Option<String>,
    pub safety_backup_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone)]
pub(crate) struct AppliedLocalRestore {
    pub backup_id: String,
    pub actor: String,
    pub scheduled_at: String,
    pub safety_backup_id: String,
    pub request_sha256: String,
}

const PENDING_RESTORE_FILE: &str = "pending-restore.json";
const AUTOMATIC_BACKUP_PREFIX: &str = "automatic";
const AUTOMATIC_BACKUP_INTERVAL_HOURS: i64 = 24;
pub(crate) const AUTOMATIC_BACKUP_RETENTION: usize = 30;

async fn backup_actor(
    connection: &mut sqlx::SqliteConnection,
    token: &str,
) -> Result<String, String> {
    let user = super::auth::validate_session_token(token)?;
    let (role, username, name): (String, String, String) =
        sqlx::query_as("SELECT role,username,real_name FROM users WHERE id=?")
            .bind(user)
            .fetch_optional(connection)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("当前登录用户不存在")?;
    if role != "admin" {
        return Err("系统备份包含全部本地账套，仅平台管理员可访问".into());
    }
    Ok(
        if name.trim().is_empty() || name.trim() == username.trim() {
            username.trim().into()
        } else {
            format!("{} ({})", name.trim(), username.trim())
        },
    )
}

fn require_no_pending(db: &Database) -> Result<(), String> {
    if db
        .app_data_dir()
        .join(PENDING_RESTORE_FILE)
        .try_exists()
        .map_err(|e| e.to_string())?
    {
        return Err("已有全库恢复待下次启动执行；请先取消恢复，或退出并重新打开应用".into());
    }
    Ok(())
}

pub(crate) fn authorize_restore_operation(db: &Database, command: &str) -> Result<(), String> {
    if matches!(
        command,
        "get_local_backup_status" | "list_local_backups" | "cancel_local_backup_restore"
    ) || command.starts_with("get_")
        || command.starts_with("list_")
        || command.starts_with("check_")
    {
        return Ok(());
    }
    require_no_pending(db)
}

fn pending_bytes(db: &Database) -> Result<Option<Vec<u8>>, String> {
    let path = db.app_data_dir().join(PENDING_RESTORE_FILE);
    let meta = match fs::symlink_metadata(&path) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.file_type().is_file() || meta.len() > 65536 {
        return Err("恢复请求不是可读取的普通小文件，请先检查本地恢复标记".into());
    }
    fs::read(path).map(Some).map_err(|e| e.to_string())
}

async fn write_backup_audit(
    connection: &mut sqlx::SqliteConnection,
    action: &str,
    id: Option<&str>,
    detail: &str,
    actor: &str,
    result: &str,
    risk: &str,
) -> Result<(), String> {
    let before = super::backup_catalog::business_digest(connection).await?;
    let audit_id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,NULL,'系统备份',?,?,?,?,?,?)")
        .bind(&audit_id).bind(action).bind(id).bind(risk).bind(result).bind(detail).bind(actor)
        .execute(&mut *connection).await.map_err(|e| e.to_string())?;
    let actual: (Option<String>, String, String, Option<String>, String, String, Option<String>, Option<String>) = sqlx::query_as("SELECT company_id,module_name,action,object_ref,risk_level,result,detail,operator FROM operation_audit_logs WHERE id=?")
        .bind(&audit_id).fetch_one(&mut *connection).await.map_err(|e| e.to_string())?;
    if actual
        != (
            None,
            "系统备份".into(),
            action.into(),
            id.map(str::to_string),
            risk.into(),
            result.into(),
            Some(detail.into()),
            Some(actor.into()),
        )
    {
        return Err("备份日志回读与实际操作不一致，操作未提交".into());
    }
    if super::backup_catalog::business_digest(connection).await? != before {
        return Err("备份审计期间业务或系统档案发生异常变化，操作未提交".into());
    }
    Ok(())
}

#[derive(Debug)]
pub(crate) struct AutomaticBackupMaintenance {
    pub created: Option<LocalBackupSnapshot>,
    pub retained_count: usize,
    pub deleted_count: usize,
}

fn backup_directory(db: &Database) -> Result<std::path::PathBuf, String> {
    backup_directory_for(&db.app_data_dir())
}

pub(super) fn backup_directory_for(app_data_dir: &Path) -> Result<std::path::PathBuf, String> {
    let directory = app_data_dir.join("backups");
    if fs::symlink_metadata(&directory).is_ok_and(|v| v.file_type().is_symlink()) {
        return Err("备份目录不能使用符号链接".into());
    }
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Unable to create backup directory: {error}"))?;
    secure_private_directory(&directory)
        .map_err(|error| format!("Unable to secure backup directory: {error}"))?;
    for entry in fs::read_dir(&directory)
        .map_err(|error| format!("Unable to inspect backup directory: {error}"))?
    {
        let entry = entry.map_err(|error| format!("Unable to inspect backup entry: {error}"))?;
        if entry
            .file_type()
            .map_err(|error| format!("Unable to inspect backup entry type: {error}"))?
            .is_file()
        {
            secure_private_file(&entry.path())
                .map_err(|error| format!("Unable to secure backup file: {error}"))?;
        }
    }
    Ok(directory)
}

pub(super) fn snapshot_from_path(path: &std::path::Path) -> Result<LocalBackupSnapshot, String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("Unable to read backup metadata: {error}"))?;
    if !metadata.file_type().is_file() {
        return Err("备份必须是普通文件，不能使用符号链接或特殊设备".into());
    }
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "Backup file name is invalid".to_string())?
        .to_string();
    let modified_at = metadata
        .modified()
        .map_err(|error| format!("Unable to read backup timestamp: {error}"))?;

    Ok(LocalBackupSnapshot {
        id: file_name.clone(),
        file_name,
        created_at: DateTime::<Utc>::from(modified_at).to_rfc3339(),
        size_bytes: metadata.len(),
    })
}

pub(super) fn local_backup_path(
    db: &Database,
    backup_id: &str,
) -> Result<std::path::PathBuf, String> {
    local_backup_path_for(&db.app_data_dir(), backup_id)
}

pub(super) fn local_backup_path_for(
    app_data_dir: &Path,
    backup_id: &str,
) -> Result<std::path::PathBuf, String> {
    let requested_path = Path::new(backup_id);
    let is_plain_file_name = requested_path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|file_name| file_name == backup_id);
    let is_database = requested_path
        .extension()
        .and_then(|extension| extension.to_str())
        == Some("db");
    if !is_plain_file_name || !is_database {
        return Err("Backup identifier is invalid".to_string());
    }

    let path = backup_directory_for(app_data_dir)?.join(backup_id);
    if !fs::symlink_metadata(&path).is_ok_and(|value| value.file_type().is_file()) {
        return Err("Backup file does not exist".to_string());
    }
    Ok(path)
}

pub(super) async fn verify_sqlite_snapshot(path: &Path) -> Result<(), String> {
    let mut file =
        fs::File::open(path).map_err(|error| format!("Unable to open backup file: {error}"))?;
    let mut header = [0_u8; 16];
    let bytes_read = file
        .read(&mut header)
        .map_err(|error| format!("Unable to read backup file: {error}"))?;
    if bytes_read != header.len() || header != *b"SQLite format 3\0" {
        return Err("文件不是有效的 SQLite 快照".to_string());
    }

    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .create_if_missing(false);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(|error| format!("Unable to open backup database: {error}"))?;
    let integrity: String = sqlx::query_scalar("PRAGMA quick_check")
        .fetch_one(&pool)
        .await
        .map_err(|error| format!("Unable to verify backup integrity: {error}"))?;
    pool.close().await;
    if integrity.trim().eq_ignore_ascii_case("ok") {
        Ok(())
    } else {
        Err(format!("SQLite 完整性校验失败: {integrity}"))
    }
}

async fn create_backup_snapshot(
    db: &Database,
    prefix: &str,
) -> Result<LocalBackupSnapshot, String> {
    create_backup_snapshot_at(db, prefix, Utc::now()).await
}

async fn create_backup_snapshot_at(
    db: &Database,
    prefix: &str,
    created_at: DateTime<Utc>,
) -> Result<LocalBackupSnapshot, String> {
    let directory = backup_directory(db)?;
    let timestamp = created_at.format("%Y%m%d-%H%M%S-%3f");
    let file_name = format!("{prefix}-{timestamp}.db");
    let target_path = directory.join(&file_name);
    let target_sql = target_path.to_string_lossy().replace('\'', "''");

    sqlx::query(&format!("VACUUM INTO '{target_sql}'"))
        .execute(db.pool())
        .await
        .map_err(|error| format!("Unable to create backup snapshot: {error}"))?;
    secure_private_file(&target_path)
        .map_err(|error| format!("Unable to secure backup snapshot: {error}"))?;

    snapshot_from_path(&target_path)
}

fn automatic_backup_timestamp(path: &Path) -> Option<DateTime<Utc>> {
    let value = path.file_name()?.to_str()?;
    let timestamp = value
        .strip_prefix(&format!("{AUTOMATIC_BACKUP_PREFIX}-"))?
        .strip_suffix(".db")?;
    chrono::NaiveDateTime::parse_from_str(timestamp, "%Y%m%d-%H%M%S-%3f")
        .ok()
        .map(|value| value.and_utc())
}

fn automatic_backup_paths(directory: &Path) -> Result<Vec<PathBuf>, String> {
    let paths = fs::read_dir(directory)
        .map_err(|error| format!("Unable to read automatic backups: {error}"))?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_file()
                && path.extension().and_then(|extension| extension.to_str()) == Some("db")
                && path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with(&format!("{AUTOMATIC_BACKUP_PREFIX}-")))
        })
        .collect::<Vec<_>>();
    Ok(paths)
}

pub(crate) async fn maintain_automatic_backups(
    db: &Database,
) -> Result<AutomaticBackupMaintenance, String> {
    maintain_automatic_backups_at(db, Utc::now()).await
}

async fn maintain_automatic_backups_at(
    db: &Database,
    now: DateTime<Utc>,
) -> Result<AutomaticBackupMaintenance, String> {
    let directory = backup_directory(db)?;
    let existing = automatic_backup_paths(&directory)?;
    let latest = existing
        .iter()
        .filter_map(|path| automatic_backup_timestamp(path))
        .max();
    let create_due = latest.is_none_or(|created_at| {
        now.signed_duration_since(created_at)
            >= chrono::Duration::hours(AUTOMATIC_BACKUP_INTERVAL_HOURS)
    });
    let created = if create_due {
        Some(create_backup_snapshot_at(db, AUTOMATIC_BACKUP_PREFIX, now).await?)
    } else {
        None
    };

    let mut automatic = automatic_backup_paths(&directory)?;
    automatic.sort_by(|left, right| {
        automatic_backup_timestamp(right)
            .cmp(&automatic_backup_timestamp(left))
            .then_with(|| right.file_name().cmp(&left.file_name()))
    });
    let mut deleted_count = 0;
    for path in automatic.iter().skip(AUTOMATIC_BACKUP_RETENTION) {
        fs::remove_file(path)
            .map_err(|error| format!("Unable to prune automatic backup: {error}"))?;
        deleted_count += 1;
    }
    let retained_count = automatic.len().min(AUTOMATIC_BACKUP_RETENTION);

    if created.is_some() || deleted_count > 0 {
        sqlx::query(
            r#"INSERT INTO operation_audit_logs
               (id, company_id, module_name, action, object_ref, risk_level, result, detail, operator)
               VALUES (?, NULL, '系统备份', '自动备份维护', ?, 'normal', 'success', ?, '系统启动')"#,
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(created.as_ref().map(|snapshot| snapshot.id.as_str()))
        .bind(format!(
            "自动备份间隔={}小时，保留上限={}份，本次创建={}，清理={}份，当前保留={}份",
            AUTOMATIC_BACKUP_INTERVAL_HOURS,
            AUTOMATIC_BACKUP_RETENTION,
            created.is_some(),
            deleted_count,
            retained_count
        ))
        .execute(db.pool())
        .await
        .map_err(|error| format!("Unable to record automatic backup audit: {error}"))?;
    }

    Ok(AutomaticBackupMaintenance {
        created,
        retained_count,
        deleted_count,
    })
}

fn write_pending_restore(app_data_dir: &Path, pending: &PendingLocalRestore) -> Result<(), String> {
    let marker = app_data_dir.join(PENDING_RESTORE_FILE);
    if marker.exists() {
        return Err("已有待执行的恢复任务，请先重启应用完成恢复".to_string());
    }
    let temporary = app_data_dir.join(format!(
        ".{PENDING_RESTORE_FILE}-{}.tmp",
        uuid::Uuid::new_v4()
    ));
    let payload = serde_json::to_vec_pretty(pending)
        .map_err(|error| format!("Unable to serialize restore request: {error}"))?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|error| format!("Unable to create restore request: {error}"))?;
    secure_private_file(&temporary)
        .map_err(|error| format!("Unable to secure restore request: {error}"))?;
    file.write_all(&payload)
        .and_then(|_| file.sync_all())
        .map_err(|error| format!("Unable to persist restore request: {error}"))?;
    let activated = fs::hard_link(&temporary, &marker).map_err(|error| {
        format!("Unable to activate restore request without overwriting another request: {error}")
    });
    let _ = fs::remove_file(&temporary);
    activated
}

#[tauri::command]
pub async fn get_local_backup_status(
    auth_token: String,
    db: State<'_, Database>,
) -> Result<LocalBackupStatus, String> {
    let _operation = BACKUP_OPERATIONS.lock().await;
    let mut connection = db.pool().acquire().await.map_err(|e| e.to_string())?;
    backup_actor(&mut connection, &auth_token).await?;
    let pending_restore = pending_bytes(&db)?.map(|bytes| {
        let parsed = serde_json::from_slice::<PendingLocalRestore>(&bytes);
        let (request, error) = match parsed {
            Ok(value) => {
                let error = if value.snapshot_sha256.as_deref().is_none_or(|v| !valid_sha256(v)) || value.source_state_sha256.as_deref().is_none_or(|v| !valid_sha256(v)) || value.snapshot_size_bytes.is_none() {
                    Some("旧恢复请求缺少原件或当前数据库校验依据，启动时不会直接执行；请先取消并重新核验".into())
                } else { None };
                (Some(value), error)
            },
            Err(_) => (None, Some("恢复请求内容损坏，无法确认目标；可取消请求，原数据库和快照保留".into())),
        };
        PendingRestoreStatus { marker_sha256: super::backup_catalog::digest_bytes(&bytes), request, error }
    });
    let logs: Vec<(String, Option<String>, String)> = sqlx::query_as("SELECT detail,object_ref,operator FROM operation_audit_logs WHERE company_id IS NULL AND module_name='系统备份' AND action='核验系统备份' ORDER BY created_at DESC,id DESC")
        .fetch_all(&mut *connection).await.map_err(|e| e.to_string())?;
    let mut latest = std::collections::BTreeMap::<String, LocalBackupVerification>::new();
    let mut unreadable_verifications = 0;
    for (detail, object, actor) in logs {
        let report = serde_json::from_str::<LocalBackupVerification>(&detail);
        let Ok(report) = report else {
            unreadable_verifications += 1;
            continue;
        };
        if object.as_deref() != Some(report.id.as_str())
            || report.checked_by != actor
            || !valid_sha256(&report.sha256)
            || DateTime::parse_from_rfc3339(&report.checked_at).is_err()
        {
            unreadable_verifications += 1;
            continue;
        }
        let replace = latest.get(&report.id).is_none_or(|old| {
            DateTime::parse_from_rfc3339(&report.checked_at).unwrap()
                > DateTime::parse_from_rfc3339(&old.checked_at).unwrap()
        });
        if replace {
            latest.insert(report.id.clone(), report);
        }
    }
    let last_restore_event = sqlx::query_as("SELECT id,company_id,NULL AS company_name,module_name,action,object_ref,risk_level,result,detail,operator,COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',created_at),created_at) AS created_at FROM operation_audit_logs WHERE company_id IS NULL AND module_name='系统备份' AND action IN ('安排备份恢复','取消备份恢复','完成备份恢复','备份恢复失败') ORDER BY rowid DESC LIMIT 1")
        .fetch_optional(&mut *connection).await.map_err(|e| e.to_string())?;
    Ok(LocalBackupStatus {
        scope: "instance",
        current_schema_version: crate::db::LATEST_SCHEMA_VERSION,
        automatic_interval_hours: AUTOMATIC_BACKUP_INTERVAL_HOURS,
        automatic_retention: AUTOMATIC_BACKUP_RETENTION,
        pending_restore,
        verifications: latest.into_values().collect(),
        unreadable_verifications,
        last_restore_event,
    })
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
}

struct CancellingRestore {
    original: std::path::PathBuf,
    parked: std::path::PathBuf,
    committed: bool,
}
impl Drop for CancellingRestore {
    fn drop(&mut self) {
        if !self.committed && !self.original.exists() {
            if let Err(error) = fs::rename(&self.parked, &self.original) {
                log::error!("Unable to roll back restore cancellation: {error}");
            }
        }
    }
}

#[tauri::command]
pub async fn cancel_local_backup_restore(
    expected_marker_sha256: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<CancelLocalRestoreResult, String> {
    let _operation = BACKUP_OPERATIONS.lock().await;
    let mut transaction = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let actor = backup_actor(&mut transaction, &auth_token).await?;
    let bytes = pending_bytes(&db)?.ok_or("当前没有待执行的恢复请求，请刷新核对")?;
    if !valid_sha256(&expected_marker_sha256)
        || super::backup_catalog::digest_bytes(&bytes) != expected_marker_sha256
    {
        return Err("恢复请求已变化，请刷新后重新确认取消".into());
    }
    let pending = serde_json::from_slice::<PendingLocalRestore>(&bytes).ok();
    let backup_id = pending.as_ref().map(|v| v.backup_id.clone());
    let safety_backup_id = pending.as_ref().map(|v| v.safety_backup_id.clone());
    write_backup_audit(&mut transaction, "取消备份恢复", backup_id.as_deref(), &serde_json::json!({"markerSha256":expected_marker_sha256,"safetyBackupId":safety_backup_id}).to_string(), &actor, "success", "critical").await?;
    if pending_bytes(&db)?.as_deref() != Some(bytes.as_slice()) {
        return Err("取消期间恢复请求已变化".into());
    }
    let mut parked = CancellingRestore {
        original: db.app_data_dir().join(PENDING_RESTORE_FILE),
        parked: db
            .app_data_dir()
            .join(format!(".cancelled-restore-{}.json", uuid::Uuid::new_v4())),
        committed: false,
    };
    fs::rename(&parked.original, &parked.parked).map_err(|e| e.to_string())?;
    if fs::read(&parked.parked).map_err(|e| e.to_string())? != bytes {
        return Err("取消请求原字节回读不一致".into());
    }
    backup_actor(&mut transaction, &auth_token).await?;
    transaction.commit().await.map_err(|e| e.to_string())?;
    parked.committed = true;
    fs::remove_file(&parked.parked)
        .map_err(|e| format!("取消已记录，但临时标记清理失败，请刷新核对：{e}"))?;
    Ok(CancelLocalRestoreResult {
        marker_sha256: expected_marker_sha256,
        backup_id,
        safety_backup_id,
        message: "恢复请求已取消，原数据库、所选快照和恢复前安全快照均保留。".into(),
    })
}

#[tauri::command]
pub async fn create_local_backup(
    auth_token: String,
    db: State<'_, Database>,
) -> Result<LocalBackupSnapshot, String> {
    let _operation = BACKUP_OPERATIONS.lock().await;
    let mut connection = db.pool().acquire().await.map_err(|e| e.to_string())?;
    backup_actor(&mut connection, &auth_token).await?;
    require_no_pending(&db)?;
    let snapshot = create_backup_snapshot(&db, "accounting").await?;
    let saved: Result<(), String> = async {
        let mut transaction = db.pool().begin_with("BEGIN IMMEDIATE").await.map_err(|e| e.to_string())?;
        let actor = backup_actor(&mut transaction, &auth_token).await?;
        let fingerprint = super::backup_catalog::file_digest(&local_backup_path(&db, &snapshot.id)?)?;
        let detail = serde_json::json!({"scope":"instance","sha256":fingerprint.0,"sizeBytes":fingerprint.1,"fileName":snapshot.file_name});
        write_backup_audit(&mut transaction, "创建系统备份", Some(&snapshot.id), &detail.to_string(), &actor, "success", "medium").await?;
        transaction.commit().await.map_err(|e| e.to_string())?;
        Ok(())
    }.await;
    if let Err(error) = saved {
        let _ = fs::remove_file(db.app_data_dir().join("backups").join(&snapshot.id));
        return Err(error);
    }
    Ok(snapshot)
}

#[tauri::command]
pub async fn list_local_backups(
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Vec<LocalBackupSnapshot>, String> {
    let _operation = BACKUP_OPERATIONS.lock().await;
    let mut connection = db.pool().acquire().await.map_err(|e| e.to_string())?;
    backup_actor(&mut connection, &auth_token).await?;
    let directory = backup_directory(&db)?;
    let mut snapshots = Vec::new();
    for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.extension().and_then(|v| v.to_str()) == Some("db") {
            snapshots.push(snapshot_from_path(&path)?);
        }
    }

    snapshots.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    Ok(snapshots)
}

#[tauri::command]
pub async fn verify_local_backup(
    backup_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<LocalBackupVerification, String> {
    let _operation = BACKUP_OPERATIONS.lock().await;
    let mut connection = db.pool().acquire().await.map_err(|e| e.to_string())?;
    let actor = backup_actor(&mut connection, &auth_token).await?;
    require_no_pending(&db)?;
    drop(connection);
    let lease = super::backup_catalog::inspect(&db, &backup_id, &actor).await?;
    let mut transaction = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let current_actor = backup_actor(&mut transaction, &auth_token).await?;
    if actor != current_actor {
        return Err("核验期间操作人已变化，请重新核验".into());
    }
    lease.source_unchanged().await?;
    let detail = serde_json::to_string(&lease.report).map_err(|e| e.to_string())?;
    write_backup_audit(
        &mut transaction,
        "核验系统备份",
        Some(&backup_id),
        &detail,
        &actor,
        if lease.report.valid {
            "success"
        } else {
            "failed"
        },
        if lease.report.valid { "normal" } else { "high" },
    )
    .await?;
    lease.source_unchanged().await?;
    transaction.commit().await.map_err(|e| e.to_string())?;
    Ok(lease.report.clone())
}

#[tauri::command]
pub async fn export_local_backup(
    backup_id: String,
    target_path: String,
    expected_sha256: Option<String>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<LocalBackupExport, String> {
    let _operation = BACKUP_OPERATIONS.lock().await;
    let mut connection = db.pool().acquire().await.map_err(|e| e.to_string())?;
    let actor = backup_actor(&mut connection, &auth_token).await?;
    require_no_pending(&db)?;
    drop(connection);
    let lease = super::backup_catalog::inspect(&db, &backup_id, &actor).await?;
    require_verified_selection(&lease.report, expected_sha256.as_deref())?;
    let source = lease.path.clone();
    verify_sqlite_snapshot(&source).await?;
    let target = Path::new(&target_path);
    let file_name = target
        .file_name()
        .and_then(|v| v.to_str())
        .filter(|v| !v.trim().is_empty())
        .ok_or("导出文件名无效")?
        .to_string();
    if target
        .extension()
        .and_then(|v| v.to_str())
        .is_none_or(|v| !v.eq_ignore_ascii_case("db"))
    {
        return Err("备份副本必须使用 .db 扩展名".into());
    }
    if target.exists() {
        return Err("目标备份文件已存在，请选择新的文件名".into());
    }
    let path = target.to_path_buf();
    let (copy, sha256, size_bytes) = tokio::task::spawn_blocking(move || {
        let mut input = fs::File::open(&source).map_err(|e| e.to_string())?;
        super::export_artifacts::StagedCopy::stream(&path, &mut input)
    })
    .await
    .map_err(|e| e.to_string())??;
    if sha256 != lease.report.sha256 || size_bytes != lease.report.size_bytes {
        return Err("备份副本与所核验原件不一致".into());
    }
    let mut transaction = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    if backup_actor(&mut transaction, &auth_token).await? != actor {
        return Err("导出期间操作人已变化".into());
    }
    require_no_pending(&db)?;
    lease.source_unchanged().await?;
    write_backup_audit(&mut transaction, "导出备份快照", Some(&backup_id),
        &serde_json::json!({"scope":"instance","fileName":file_name,"sha256":sha256,"sizeBytes":size_bytes}).to_string(),
        &actor, "success", "medium").await?;
    lease.source_unchanged().await?;
    if super::backup_catalog::file_digest(target)? != (sha256.clone(), size_bytes) {
        return Err("备份副本晚期回读不一致".into());
    }
    backup_actor(&mut transaction, &auth_token).await?;
    transaction.commit().await.map_err(|e| e.to_string())?;
    copy.retain();
    Ok(LocalBackupExport {
        backup_id,
        file_name: file_name.clone(),
        size_bytes,
        sha256,
        message: format!("整库备份副本已导出，原字节及SHA-256回读一致：{file_name}"),
    })
}

fn require_verified_selection(
    report: &LocalBackupVerification,
    expected: Option<&str>,
) -> Result<(), String> {
    if !report.valid {
        return Err(report.message.clone());
    }
    if expected.is_none_or(|v| !valid_sha256(v) || v != report.sha256) {
        return Err("所选备份与核验摘要不一致，请刷新并重新核验".into());
    }
    Ok(())
}

struct ActivatingRestore {
    marker: std::path::PathBuf,
    expected: Vec<u8>,
    committed: bool,
}
impl Drop for ActivatingRestore {
    fn drop(&mut self) {
        if !self.committed
            && fs::read(&self.marker).ok().as_deref() == Some(self.expected.as_slice())
        {
            let _ = fs::remove_file(&self.marker);
        }
    }
}

#[tauri::command]
pub async fn schedule_local_backup_restore(
    backup_id: String,
    expected_sha256: Option<String>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<LocalBackupRestoreSchedule, String> {
    let _operation = BACKUP_OPERATIONS.lock().await;
    let mut connection = db.pool().acquire().await.map_err(|e| e.to_string())?;
    let actor = backup_actor(&mut connection, &auth_token).await?;
    require_no_pending(&db)?;
    drop(connection);
    let lease = super::backup_catalog::inspect(&db, &backup_id, &actor).await?;
    require_verified_selection(&lease.report, expected_sha256.as_deref())?;
    let mut transaction = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    if backup_actor(&mut transaction, &auth_token).await? != actor {
        return Err("确认期间操作人已变化".into());
    }
    require_no_pending(&db)?;
    lease.source_unchanged().await?;
    // The reserved writer lock drains older writes; a separate read connection
    // captures the latest committed state without admitting another writer.
    let safety_snapshot = create_backup_snapshot(&db, "pre-restore").await?;
    let scheduled_at = Utc::now().to_rfc3339();
    write_backup_audit(&mut transaction, "安排备份恢复", Some(&backup_id),
        &serde_json::json!({"scope":"instance","sha256":lease.report.sha256,"sizeBytes":lease.report.size_bytes,
            "safetyBackupId":safety_snapshot.id,"scheduledAt":scheduled_at}).to_string(),
        &actor, "pending", "critical").await?;
    let pending = PendingLocalRestore {
        backup_id: backup_id.clone(),
        actor: actor.clone(),
        scheduled_at: scheduled_at.clone(),
        safety_backup_id: safety_snapshot.id.clone(),
        snapshot_sha256: Some(lease.report.sha256.clone()),
        snapshot_size_bytes: Some(lease.report.size_bytes),
        source_state_sha256: Some(super::backup_catalog::database_digest(&mut transaction).await?),
    };
    lease.source_unchanged().await?;
    backup_actor(&mut transaction, &auth_token).await?;
    let expected = serde_json::to_vec_pretty(&pending).map_err(|e| e.to_string())?;
    write_pending_restore(&db.app_data_dir(), &pending)?;
    let mut activating = ActivatingRestore {
        marker: db.app_data_dir().join(PENDING_RESTORE_FILE),
        expected,
        committed: false,
    };
    if pending_bytes(&db)?.as_deref() != Some(activating.expected.as_slice()) {
        return Err("恢复请求写入回读不一致".into());
    }
    transaction.commit().await.map_err(|e| e.to_string())?;
    activating.committed = true;
    Ok(LocalBackupRestoreSchedule { backup_id, safety_backup_id: safety_snapshot.id, scheduled_at,
        restart_required: true, message: "全库恢复已安排。请退出并重新打开应用；启动前会重验原件及当前数据库状态，有变化则不会覆盖。".into() })
}

pub(crate) async fn apply_pending_restore(
    app_data_dir: &Path,
) -> Result<Option<AppliedLocalRestore>, String> {
    super::backup_activation::apply(app_data_dir).await
}

pub(crate) async fn apply_pending_restore_safely(
    app_data_dir: &Path,
) -> (Option<AppliedLocalRestore>, Option<String>) {
    match apply_pending_restore(app_data_dir).await {
        Ok(applied) => (applied, None),
        Err(error) => {
            if let Err(recovery) = super::backup_activation::recover_interrupted(app_data_dir).await
            {
                return (None, Some(format!("{error}；中断现场尚未恢复：{recovery}")));
            }
            let marker = app_data_dir.join(PENDING_RESTORE_FILE);
            if marker.is_file() {
                let failed_name = format!(
                    "failed-restore-request-{}.json",
                    Utc::now().format("%Y%m%d-%H%M%S-%3f")
                );
                match backup_directory_for(app_data_dir).and_then(|directory| {
                    fs::rename(&marker, directory.join(failed_name))
                        .map_err(|rename_error| rename_error.to_string())
                }) {
                    Ok(()) => {}
                    Err(quarantine_error) => log::error!(
                        "Unable to quarantine failed restore request: {}",
                        quarantine_error
                    ),
                }
            }
            (None, Some(error))
        }
    }
}

pub(crate) async fn record_applied_restore(
    db: &Database,
    applied: &AppliedLocalRestore,
) -> Result<(), String> {
    let mut transaction = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    write_backup_audit(&mut transaction, "完成备份恢复", Some(&applied.backup_id),
        &serde_json::json!({"scope":"instance","scheduledAt":applied.scheduled_at,"safetyBackupId":applied.safety_backup_id,"requestSha256":applied.request_sha256}).to_string(),
        &applied.actor, "success", "critical").await?;
    transaction.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) async fn record_automatic_backup_failure(
    db: &Database,
    error: &str,
) -> Result<(), String> {
    sqlx::query(
        r#"INSERT INTO operation_audit_logs
           (id, company_id, module_name, action, object_ref, risk_level, result, detail, operator)
           VALUES (?, NULL, '系统备份', '自动备份失败', NULL, 'high', 'failed', ?, '系统启动')"#,
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(error)
    .execute(db.pool())
    .await
    .map_err(|audit_error| format!("Unable to record automatic backup failure: {audit_error}"))?;
    Ok(())
}

pub(crate) async fn record_restore_failure(db: &Database, error: &str) -> Result<(), String> {
    sqlx::query(
        r#"INSERT INTO operation_audit_logs
           (id, company_id, module_name, action, object_ref, risk_level, result, detail, operator)
           VALUES (?, NULL, '系统备份', '备份恢复失败', NULL, 'critical', 'failed', ?, '系统启动')"#,
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(error)
    .execute(db.pool())
    .await
    .map_err(|audit_error| format!("Unable to record restore failure audit: {audit_error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        apply_pending_restore, apply_pending_restore_safely, record_applied_restore,
        schedule_local_backup_restore, verify_local_backup, PendingLocalRestore,
        AUTOMATIC_BACKUP_RETENTION,
    };
    use crate::commands::{
        auth::{self, InitializeAdminInput, LoginRequest},
        companies,
    };
    use crate::db::{CreateCompanyInput, Database};
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use std::str::FromStr;
    use tauri::Manager;

    #[cfg(unix)]
    #[test]
    fn backup_storage_repairs_existing_file_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let app_dir = std::env::temp_dir().join(format!(
            "accounting-backup-permissions-test-{}",
            uuid::Uuid::new_v4()
        ));
        let backup_dir = app_dir.join("backups");
        std::fs::create_dir_all(&backup_dir).expect("creates backup directory");
        let backup = backup_dir.join("legacy.db");
        std::fs::write(&backup, b"legacy").expect("creates legacy backup");
        std::fs::set_permissions(&backup_dir, std::fs::Permissions::from_mode(0o777))
            .expect("widens backup directory");
        std::fs::set_permissions(&backup, std::fs::Permissions::from_mode(0o666))
            .expect("widens backup file");

        super::backup_directory_for(&app_dir).expect("secures backup storage");

        assert_eq!(
            std::fs::metadata(&backup_dir)
                .expect("reads backup directory metadata")
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(&backup)
                .expect("reads backup metadata")
                .permissions()
                .mode()
                & 0o777,
            0o600
        );

        crate::test_support::remove_test_data_dir(&app_dir, "removes backup test directory");
    }

    #[tokio::test]
    async fn automatic_backups_run_daily_and_prune_only_automatic_snapshots() {
        let app_dir = std::env::temp_dir().join(format!(
            "accounting-automatic-backup-test-{}",
            uuid::Uuid::new_v4()
        ));
        let database = Database::new(app_dir.clone())
            .await
            .expect("initializes automatic backup database");
        let started_at = chrono::Utc::now();

        let first = super::maintain_automatic_backups_at(&database, started_at)
            .await
            .expect("creates first automatic backup");
        assert!(first.created.is_some());
        assert_eq!(first.retained_count, 1);

        let repeated = super::maintain_automatic_backups_at(
            &database,
            started_at + chrono::Duration::hours(23),
        )
        .await
        .expect("skips repeated backup inside one day");
        assert!(repeated.created.is_none());
        assert_eq!(repeated.retained_count, 1);

        let next_day = super::maintain_automatic_backups_at(
            &database,
            started_at + chrono::Duration::hours(25),
        )
        .await
        .expect("creates next daily automatic backup");
        assert!(next_day.created.is_some());
        assert_eq!(next_day.retained_count, 2);

        let backup_dir = app_dir.join("backups");
        std::fs::copy(
            app_dir.join("accounting.db"),
            backup_dir.join("accounting-manual.db"),
        )
        .expect("creates manual backup fixture");
        std::fs::copy(
            app_dir.join("accounting.db"),
            backup_dir.join("pre-restore-safety.db"),
        )
        .expect("creates safety backup fixture");
        for index in 0..=AUTOMATIC_BACKUP_RETENTION {
            std::fs::copy(
                app_dir.join("accounting.db"),
                backup_dir.join(format!("automatic-fixture-{index:03}.db")),
            )
            .expect("creates automatic retention fixture");
        }

        let pruned = super::maintain_automatic_backups_at(
            &database,
            started_at + chrono::Duration::hours(26),
        )
        .await
        .expect("prunes old automatic backups");
        assert_eq!(pruned.retained_count, AUTOMATIC_BACKUP_RETENTION);
        assert!(pruned.deleted_count >= 3);
        assert!(backup_dir.join("accounting-manual.db").is_file());
        assert!(backup_dir.join("pre-restore-safety.db").is_file());

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(
            &app_dir,
            "removes automatic backup test directory",
        );
    }

    #[tokio::test]
    async fn exporting_backup_creates_verified_off_device_copy_without_overwrite() {
        let app_dir = std::env::temp_dir().join(format!(
            "accounting-backup-export-test-{}",
            uuid::Uuid::new_v4()
        ));
        let export_dir = std::env::temp_dir().join(format!(
            "accounting-backup-export-target-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&export_dir).expect("creates backup export directory");
        let database = Database::new(app_dir.clone())
            .await
            .expect("initializes backup export database");
        let (app, token) = super::super::currency_revaluation_managed_tests::actor(&database).await;
        let source = super::create_backup_snapshot(&database, "accounting")
            .await
            .expect("creates source backup");
        let target = export_dir.join("off-device-backup.db");
        let sha =
            super::super::backup_catalog::file_digest(&app_dir.join("backups").join(&source.id))
                .unwrap()
                .0;

        let exported = super::export_local_backup(
            source.id.clone(),
            target.to_string_lossy().into(),
            Some(sha.clone()),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .expect("exports verified backup");

        assert_eq!(exported.file_name, "off-device-backup.db");
        assert_eq!(exported.size_bytes, source.size_bytes);
        super::verify_sqlite_snapshot(&target)
            .await
            .expect("exported backup remains valid");
        let overwrite_error = super::export_local_backup(
            source.id.clone(),
            target.to_string_lossy().into(),
            Some(sha),
            token,
            app.state::<Database>(),
        )
        .await
        .expect_err("does not overwrite an existing off-device backup");
        assert!(overwrite_error.contains("已存在"));
        let audit_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE action = '导出备份快照' AND result = 'success'",
        )
        .fetch_one(database.pool())
        .await
        .expect("reads backup export audit");
        assert_eq!(audit_count, 1);

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(&app_dir, "removes backup export database");
        crate::test_support::remove_test_data_dir(&export_dir, "removes backup export directory");
    }

    #[tokio::test]
    async fn automatic_backup_failure_is_recorded_for_operator_review() {
        let app_dir = std::env::temp_dir().join(format!(
            "accounting-backup-failure-audit-test-{}",
            uuid::Uuid::new_v4()
        ));
        let database = Database::new(app_dir.clone())
            .await
            .expect("initializes backup failure audit database");

        super::record_automatic_backup_failure(&database, "磁盘空间不足")
            .await
            .expect("records automatic backup failure");

        let audit: (String, String, String) = sqlx::query_as(
            "SELECT result, risk_level, detail FROM operation_audit_logs WHERE action = '自动备份失败'",
        )
        .fetch_one(database.pool())
        .await
        .expect("reads automatic backup failure audit");
        assert_eq!(audit.0, "failed");
        assert_eq!(audit.1, "high");
        assert!(audit.2.contains("磁盘空间不足"));

        database.pool().close().await;
        crate::test_support::remove_test_data_dir(
            &app_dir,
            "removes backup failure audit database",
        );
    }

    async fn create_database(path: &std::path::Path, value: &str) {
        let options = SqliteConnectOptions::from_str(&format!("sqlite:{}", path.display()))
            .expect("builds sqlite options")
            .create_if_missing(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .expect("opens sqlite database");
        sqlx::query("CREATE TABLE restore_probe (value TEXT NOT NULL)")
            .execute(&pool)
            .await
            .expect("creates restore probe");
        sqlx::query("INSERT INTO restore_probe (value) VALUES (?)")
            .bind(value)
            .execute(&pool)
            .await
            .expect("stores restore probe");
        pool.close().await;
    }

    #[tokio::test]
    async fn release_recovery_pending_restore_replaces_database_before_connections_open() {
        let app_dir = std::env::temp_dir().join(format!(
            "accounting-backup-restore-test-{}",
            uuid::Uuid::new_v4()
        ));
        let backup_dir = app_dir.join("backups");
        std::fs::create_dir_all(&backup_dir).expect("creates backup directory");
        create_database(&app_dir.join("accounting.db"), "current").await;
        create_database(&backup_dir.join("restore-point.db"), "restored").await;
        let (sha, size) =
            super::super::backup_catalog::file_digest(&backup_dir.join("restore-point.db"))
                .unwrap();

        let pending = PendingLocalRestore {
            backup_id: "restore-point.db".to_string(),
            actor: "恢复管理员".to_string(),
            scheduled_at: "2026-10-27T10:00:00Z".to_string(),
            safety_backup_id: "pre-restore.db".to_string(),
            snapshot_sha256: Some(sha),
            snapshot_size_bytes: Some(size),
            source_state_sha256: Some(
                super::super::backup_catalog::current_database_digest(
                    &app_dir.join("accounting.db"),
                )
                .await
                .unwrap(),
            ),
        };
        std::fs::write(
            app_dir.join("pending-restore.json"),
            serde_json::to_vec(&pending).expect("serializes restore marker"),
        )
        .expect("writes restore marker");

        let applied = apply_pending_restore(&app_dir)
            .await
            .expect("applies pending restore")
            .expect("returns restore metadata");
        assert_eq!(applied.backup_id, "restore-point.db");
        assert_eq!(applied.actor, "恢复管理员");
        assert!(
            app_dir.join("pending-restore.json").exists(),
            "activation is not final until the restored database opens successfully"
        );

        let options = SqliteConnectOptions::from_str(&format!(
            "sqlite:{}",
            app_dir.join("accounting.db").display()
        ))
        .expect("builds restored sqlite options");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .expect("opens restored database");
        let value: String = sqlx::query_scalar("SELECT value FROM restore_probe")
            .fetch_one(&pool)
            .await
            .expect("reads restored content");
        assert_eq!(value, "restored");
        pool.close().await;
        super::super::backup_activation::finalize(&app_dir, &applied).unwrap();

        crate::test_support::remove_test_data_dir(
            &app_dir,
            "removes backup restore test directory",
        );
    }

    #[tokio::test]
    async fn release_recovery_invalid_pending_restore_is_quarantined_without_replacing_current_database(
    ) {
        let app_dir = std::env::temp_dir().join(format!(
            "accounting-backup-restore-failure-test-{}",
            uuid::Uuid::new_v4()
        ));
        let backup_dir = app_dir.join("backups");
        std::fs::create_dir_all(&backup_dir).expect("creates backup directory");
        create_database(&app_dir.join("accounting.db"), "current").await;
        std::fs::write(backup_dir.join("broken.db"), b"not a sqlite database")
            .expect("writes invalid backup");
        let pending = PendingLocalRestore {
            backup_id: "broken.db".to_string(),
            actor: "恢复管理员".to_string(),
            scheduled_at: "2026-10-27T10:00:00Z".to_string(),
            safety_backup_id: "pre-restore.db".to_string(),
            snapshot_sha256: None,
            snapshot_size_bytes: None,
            source_state_sha256: None,
        };
        std::fs::write(
            app_dir.join("pending-restore.json"),
            serde_json::to_vec(&pending).expect("serializes restore marker"),
        )
        .expect("writes restore marker");

        let (applied, failure) = apply_pending_restore_safely(&app_dir).await;
        assert!(applied.is_none());
        assert!(failure
            .as_deref()
            .is_some_and(|message| message.contains("invalid")));
        assert!(!app_dir.join("pending-restore.json").exists());
        assert!(std::fs::read_dir(&backup_dir)
            .expect("reads backup directory")
            .filter_map(Result::ok)
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with("failed-restore-request-")));

        let options = SqliteConnectOptions::from_str(&format!(
            "sqlite:{}",
            app_dir.join("accounting.db").display()
        ))
        .expect("builds current sqlite options");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .expect("opens current database");
        let value: String = sqlx::query_scalar("SELECT value FROM restore_probe")
            .fetch_one(&pool)
            .await
            .expect("reads current content");
        assert_eq!(value, "current");
        pool.close().await;

        crate::test_support::remove_test_data_dir(
            &app_dir,
            "removes failed restore test directory",
        );
    }

    #[tokio::test]
    async fn release_recovery_cross_version_restore_upgrades_v14_to_v28_and_preserves_data() {
        let run_id = uuid::Uuid::new_v4();
        let app_dir = std::env::temp_dir().join(format!("accounting-release-recovery-{run_id}"));
        let legacy_dir =
            std::env::temp_dir().join(format!("accounting-release-recovery-v14-{run_id}"));

        let legacy = Database::new(legacy_dir.clone())
            .await
            .expect("initializes source database before v14 snapshot conversion");
        let legacy_app = tauri::test::mock_app();
        assert!(
            legacy_app.manage(legacy),
            "manages source database for company initialization"
        );
        let legacy_state = legacy_app.state::<Database>();
        let legacy_company = companies::create_company(
            CreateCompanyInput {
                code: "LEGACY".to_string(),
                name: "跨版本恢复账套".to_string(),
                tax_id: Some("91310000RECOVERY001".to_string()),
                tax_type: Some("small".to_string()),
                industry: Some("软件和信息技术服务业".to_string()),
                accounting_system: Some("small_enterprise".to_string()),
                province: Some("上海市".to_string()),
                city: Some("上海市".to_string()),
                district: Some("浦东新区".to_string()),
                enterprise_type: Some("有限责任公司".to_string()),
                service_start: Some("2026-01-01".to_string()),
                service_end: Some("2026-12-31".to_string()),
                enable_year: Some(2026),
                enable_month: Some(1),
            },
            legacy_state.clone(),
        )
        .await
        .expect("creates a complete legacy account set");
        sqlx::query("CREATE TABLE release_restore_probe (value TEXT NOT NULL)")
            .execute(legacy_state.pool())
            .await
            .expect("creates legacy restore probe");
        sqlx::query("INSERT INTO release_restore_probe (value) VALUES ('legacy-v14')")
            .execute(legacy_state.pool())
            .await
            .expect("stores legacy restore probe");
        sqlx::query("DROP TABLE inventory_bom_items")
            .execute(legacy_state.pool())
            .await
            .expect("removes v15 BOM items from legacy fixture");
        sqlx::query("DROP TABLE inventory_boms")
            .execute(legacy_state.pool())
            .await
            .expect("removes v15 BOMs from legacy fixture");
        sqlx::query("DROP TABLE auxiliary_opening_allocations")
            .execute(legacy_state.pool())
            .await
            .unwrap();
        sqlx::query("DROP TABLE auxiliary_opening_sets")
            .execute(legacy_state.pool())
            .await
            .unwrap();
        sqlx::query("DROP INDEX idx_bank_account_period")
            .execute(legacy_state.pool())
            .await
            .unwrap();
        sqlx::query("ALTER TABLE bank_transactions DROP COLUMN company_account_id")
            .execute(legacy_state.pool())
            .await
            .unwrap();
        for statement in [
            "DROP TABLE attachment_original_links",
            "DROP TABLE attachment_contents",
            "DROP TABLE export_artifacts",
            "ALTER TABLE export_jobs DROP COLUMN source_resource",
            "DROP TABLE agency_closing_prechecks",
            "DROP INDEX idx_transfer_from_account",
            "DROP INDEX idx_transfer_to_account",
            "ALTER TABLE account_transfers DROP COLUMN from_account_id",
            "ALTER TABLE account_transfers DROP COLUMN to_account_id",
            "ALTER TABLE account_transfers DROP COLUMN fee_subject_code",
            "ALTER TABLE vouchers DROP COLUMN currency_revaluation_batch_id",
            "DROP TABLE currency_revaluation_batches",
            "ALTER TABLE voucher_entries DROP COLUMN original_amount",
            "DROP TABLE currency_closing_rates",
            "DROP TABLE currency_account_policies",
            "DROP TABLE currency_entry_attribution_parts",
            "DROP TABLE currency_entry_attributions",
            "DROP TABLE currency_opening_dimension_items",
            "DROP TABLE currency_opening_dimension_cells",
            "DROP TABLE currency_opening_dimensions",
            "DROP TABLE currency_opening_lines",
            "DROP TABLE currency_opening_sets",
        ] {
            sqlx::query(statement)
                .execute(legacy_state.pool())
                .await
                .unwrap();
        }
        sqlx::query("DELETE FROM schema_migrations WHERE version >= 15")
            .execute(legacy_state.pool())
            .await
            .expect("marks fixture as schema v14");
        legacy_state.pool().close().await;
        drop(legacy_state);
        drop(legacy_app);

        let current = Database::new(app_dir.clone())
            .await
            .expect("initializes current v28 database");
        sqlx::query("CREATE TABLE release_restore_probe (value TEXT NOT NULL)")
            .execute(current.pool())
            .await
            .expect("creates current restore probe");
        sqlx::query("INSERT INTO release_restore_probe (value) VALUES ('current-v18')")
            .execute(current.pool())
            .await
            .expect("stores current restore probe");
        let backup_dir = app_dir.join("backups");
        std::fs::create_dir_all(&backup_dir).expect("creates release recovery backup directory");
        let backup_id = "legacy-v14.db";
        std::fs::copy(legacy_dir.join("accounting.db"), backup_dir.join(backup_id))
            .expect("copies v14 snapshot into backup storage");

        let app = tauri::test::mock_app();
        assert!(
            app.manage(current),
            "manages current database for restore commands"
        );
        let state = app.state::<Database>();
        let admin_password = format!("A1!{}", uuid::Uuid::new_v4());
        auth::initialize_admin(
            InitializeAdminInput {
                username: "recoveryadmin".to_string(),
                password: admin_password.clone(),
                real_name: "恢复验收员".to_string(),
            },
            state.clone(),
        )
        .await
        .expect("initializes recovery administrator");
        let login = auth::login(
            LoginRequest {
                username: "recoveryadmin".to_string(),
                password: admin_password,
            },
            state.clone(),
        )
        .await
        .expect("logs in recovery administrator");
        let token = login.token.expect("recovery login returns token");

        let verification = verify_local_backup(backup_id.to_string(), token.clone(), state.clone())
            .await
            .expect("verifies v14 backup snapshot");
        assert!(
            verification.valid,
            "v14 snapshot must pass SQLite verification"
        );
        let schedule = schedule_local_backup_restore(
            backup_id.to_string(),
            Some(verification.sha256),
            token,
            state.clone(),
        )
        .await
        .expect("schedules cross-version restore");
        assert!(schedule.restart_required);
        assert!(backup_dir.join(&schedule.safety_backup_id).is_file());

        state.pool().close().await;
        drop(state);
        drop(app);
        let applied = apply_pending_restore(&app_dir)
            .await
            .expect("applies scheduled v14 restore")
            .expect("returns applied restore metadata");
        assert_eq!(applied.backup_id, backup_id);
        assert_eq!(applied.safety_backup_id, schedule.safety_backup_id);

        let restored = Database::new(app_dir.clone())
            .await
            .expect("opens restored snapshot and migrates it to v28");
        let schema_version: i64 = sqlx::query_scalar("SELECT MAX(version) FROM schema_migrations")
            .fetch_one(restored.pool())
            .await
            .expect("reads restored schema version");
        assert_eq!(schema_version, 28);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM attachment_contents")
                .fetch_one(restored.pool())
                .await
                .unwrap(),
            0,
            "old backups must not invent attachment originals"
        );
        let archived_originals: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM export_artifacts")
            .fetch_one(restored.pool())
            .await
            .unwrap();
        assert_eq!(
            archived_originals, 0,
            "old backups must not invent exported originals"
        );
        let prechecks: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agency_closing_prechecks")
            .fetch_one(restored.pool())
            .await
            .unwrap();
        assert_eq!(
            prechecks, 0,
            "migration must not invent financial precheck or approval evidence"
        );
        let managed:i64=sqlx::query_scalar("SELECT (SELECT COUNT(*) FROM currency_revaluation_batches)+(SELECT COUNT(*) FROM vouchers WHERE currency_revaluation_batch_id IS NOT NULL)").fetch_one(restored.pool()).await.unwrap();
        assert_eq!(
            managed, 0,
            "migration must not invent controlled batches or relabel historical vouchers"
        );
        let currency_openings: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM currency_opening_sets")
                .fetch_one(restored.pool())
                .await
                .unwrap();
        assert_eq!(
            currency_openings, 0,
            "upgrades must not derive foreign openings from base balances"
        );
        let closing_quotes: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currency_closing_rates")
            .fetch_one(restored.pool())
            .await
            .unwrap();
        assert_eq!(
            closing_quotes, 0,
            "upgrades must not infer closing quotes from currency defaults"
        );
        let original_column: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pragma_table_info('voucher_entries') WHERE name='original_amount'").fetch_one(restored.pool()).await.unwrap();
        assert_eq!(original_column, 1);
        let transfer_columns: i64 = sqlx::query_scalar("SELECT count(*) FROM pragma_table_info('account_transfers') WHERE name IN ('from_account_id','to_account_id','fee_subject_code')").fetch_one(restored.pool()).await.unwrap();
        assert_eq!(transfer_columns, 3);
        let bank_identity_column:i64=sqlx::query_scalar("SELECT COUNT(*) FROM pragma_table_info('bank_transactions') WHERE name='company_account_id'").fetch_one(restored.pool()).await.unwrap();
        assert_eq!(bank_identity_column, 1);
        let auxiliary_tables: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('auxiliary_opening_sets', 'auxiliary_opening_allocations')").fetch_one(restored.pool()).await.unwrap();
        assert_eq!(auxiliary_tables, 2);
        let bom_tables: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('inventory_boms', 'inventory_bom_items')",
        )
        .fetch_one(restored.pool())
        .await
        .expect("checks v15 BOM tables");
        assert_eq!(bom_tables, 2);
        let restored_company: String =
            sqlx::query_scalar("SELECT name FROM companies WHERE id = ?")
                .bind(&legacy_company.id)
                .fetch_one(restored.pool())
                .await
                .expect("reads preserved legacy business data");
        assert_eq!(restored_company, "跨版本恢复账套");
        let restored_probe: String = sqlx::query_scalar("SELECT value FROM release_restore_probe")
            .fetch_one(restored.pool())
            .await
            .expect("reads restored v14 probe");
        assert_eq!(restored_probe, "legacy-v14");

        record_applied_restore(&restored, &applied)
            .await
            .expect("records completed restore audit");
        let restore_audit_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM operation_audit_logs WHERE module_name = '系统备份' AND action = '完成备份恢复' AND result = 'success'",
        )
        .fetch_one(restored.pool())
        .await
        .expect("reads completed restore audit");
        assert_eq!(restore_audit_count, 1);

        let safety_options = SqliteConnectOptions::from_str(&format!(
            "sqlite:{}",
            backup_dir.join(&schedule.safety_backup_id).display()
        ))
        .expect("builds safety snapshot options")
        .read_only(true);
        let safety_pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(safety_options)
            .await
            .expect("opens pre-restore safety snapshot");
        let safety_probe: String = sqlx::query_scalar("SELECT value FROM release_restore_probe")
            .fetch_one(&safety_pool)
            .await
            .expect("reads pre-restore safety data");
        assert_eq!(safety_probe, "current-v18");
        safety_pool.close().await;

        restored.pool().close().await;
        crate::test_support::remove_test_data_dir(
            &app_dir,
            "removes release recovery application data",
        );
        crate::test_support::remove_test_data_dir(
            &legacy_dir,
            "removes release recovery v14 fixture",
        );
    }
}
