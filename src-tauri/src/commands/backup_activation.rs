use super::{
    backup_catalog,
    backups::{self, AppliedLocalRestore, PendingLocalRestore},
};
use crate::db::{secure_private_directory, secure_private_file, Database};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path};

const MARKER: &str = "pending-restore.json";
const JOURNAL: &str = ".restore-activation.json";
const ORIGINAL: &str = ".restore-original.db";
const STAGING: &str = ".restore-staging.db";

pub(crate) async fn open_database(directory: std::path::PathBuf) -> Result<Database, String> {
    let (applied, mut failure) = backups::apply_pending_restore_safely(&directory).await;
    if applied.is_none() && directory.join(JOURNAL).exists() {
        return Err(failure.unwrap_or_else(|| "存在未解决的恢复中断现场，未打开数据库".into()));
    }
    let opened = Database::new(directory.clone()).await;
    let database = match opened {
        Ok(value) => value,
        Err(error) if applied.is_some() => {
            recover_interrupted(&directory).await?;
            failure = Some(format!("恢复后的数据库启动预检失败，已回到原库：{error}"));
            Database::new(directory.clone())
                .await
                .map_err(|e| e.to_string())?
        }
        Err(error) => return Err(error.to_string()),
    };
    let database = if let Some(applied) = applied.filter(|_| failure.is_none()) {
        let completion = async {
            backups::record_applied_restore(&database, &applied).await?;
            finalize(&directory, &applied)
        }
        .await;
        if let Err(error) = completion {
            database.pool().close().await;
            recover_interrupted(&directory).await?;
            failure = Some(format!("恢复完成确认失败，已回到原库：{error}"));
            Database::new(directory.clone())
                .await
                .map_err(|e| e.to_string())?
        } else {
            database
        }
    } else {
        database
    };
    if let Some(error) = failure {
        backups::record_restore_failure(&database, &error).await?;
    }
    Ok(database)
}

pub(crate) struct LocalInstanceGuard {
    _file: fs::File,
}

pub(crate) fn lock_instance(directory: &Path) -> Result<LocalInstanceGuard, String> {
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    secure_private_directory(directory).map_err(|e| e.to_string())?;
    let path = directory.join(".accounting-instance.lock");
    if fs::symlink_metadata(&path).is_ok_and(|value| !value.file_type().is_file()) {
        return Err("本地数据库进程锁不是普通文件".into());
    }
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(&path).map_err(|e| e.to_string())?;
    secure_private_file(&path).map_err(|e| e.to_string())?;
    file.try_lock()
        .map_err(|_| "另一个应用进程正在使用本地数据库，不能重复启动或执行恢复".to_string())?;
    Ok(LocalInstanceGuard { _file: file })
}

#[derive(Serialize, Deserialize)]
struct Journal {
    version: u8,
    request_sha256: String,
    request: PendingLocalRestore,
}

fn read_private(path: &Path) -> Result<Vec<u8>, String> {
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.file_type().is_file() || meta.len() > 65536 {
        return Err("恢复控制文件不是合法普通文件".into());
    }
    fs::read(path).map_err(|e| e.to_string())
}

fn write_journal(directory: &Path, journal: &Journal) -> Result<(), String> {
    let path = directory.join(JOURNAL);
    let bytes = serde_json::to_vec(journal).map_err(|e| e.to_string())?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&path).map_err(|e| e.to_string())?;
    secure_private_file(&path).map_err(|e| e.to_string())?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())
}

fn quarantine_request(directory: &Path) -> Result<(), String> {
    let marker = directory.join(MARKER);
    if fs::symlink_metadata(&marker).is_ok() {
        let target = backups::backup_directory_for(directory)?.join(format!(
            "failed-restore-request-{}.json",
            uuid::Uuid::new_v4()
        ));
        fs::rename(marker, target).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(crate) async fn recover_interrupted(directory: &Path) -> Result<bool, String> {
    let path = directory.join(JOURNAL);
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(false);
    }
    let journal: Journal = serde_json::from_slice(&read_private(&path)?)
        .map_err(|e| format!("恢复中断记录损坏，未覆盖现有数据库：{e}"))?;
    if journal.version != 1 {
        return Err("无法确认恢复中断记录版本，未自动替换数据库".into());
    }
    let current = directory.join("accounting.db");
    let original = directory.join(ORIGINAL);
    let expected = journal
        .request
        .source_state_sha256
        .as_deref()
        .ok_or("恢复中断记录缺少原库依据")?;
    if original.is_file() {
        if backup_catalog::current_database_digest(&original).await? != expected {
            return Err("中断恢复的原库与确认依据不一致，未执行替换".into());
        }
        let failed = backups::backup_directory_for(directory)?.join(format!(
            "failed-restore-database-{}.db",
            uuid::Uuid::new_v4()
        ));
        if current.exists() {
            fs::rename(&current, failed).map_err(|e| e.to_string())?;
        }
        fs::rename(&original, &current).map_err(|e| e.to_string())?;
        for suffix in ["-wal", "-shm", "-journal"] {
            let _ = fs::remove_file(directory.join(format!("accounting.db{suffix}")));
        }
    } else if !current.is_file()
        || backup_catalog::current_database_digest(&current).await? != expected
    {
        return Err("中断恢复缺少已核清的原库，未自动覆盖当前数据".into());
    }
    quarantine_request(directory)?;
    let _ = fs::remove_file(directory.join(STAGING));
    fs::remove_file(path).map_err(|e| e.to_string())?;
    Ok(true)
}

pub(crate) async fn apply(directory: &Path) -> Result<Option<AppliedLocalRestore>, String> {
    if recover_interrupted(directory).await? {
        return Err("检测到未完成的恢复，已保留并恢复原数据库；请重新核验确认".into());
    }
    let marker = directory.join(MARKER);
    if !marker.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    let request_bytes = read_private(&marker)?;
    let pending: PendingLocalRestore =
        serde_json::from_slice(&request_bytes).map_err(|e| e.to_string())?;
    let source = backups::local_backup_path_for(directory, &pending.backup_id)?;
    backups::verify_sqlite_snapshot(&source)
        .await
        .map_err(|e| format!("Pending restore snapshot is invalid: {e}"))?;
    let expected_hash = pending
        .snapshot_sha256
        .as_deref()
        .ok_or("旧恢复请求缺少原件摘要，禁止直接恢复")?;
    let expected_size = pending
        .snapshot_size_bytes
        .ok_or("旧恢复请求缺少原件长度")?;
    if backup_catalog::file_digest(&source)? != (expected_hash.into(), expected_size) {
        return Err("待恢复快照已被修改或替换，未覆盖当前数据库".into());
    }
    let expected_state = pending
        .source_state_sha256
        .as_deref()
        .ok_or("旧恢复请求缺少当前数据库状态依据")?;
    let current = directory.join("accounting.db");
    if !current.is_file() {
        return Err("当前数据库不存在，不能执行已安排的覆盖恢复".into());
    }
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            sqlx::sqlite::SqliteConnectOptions::new()
                .filename(&current)
                .create_if_missing(false),
        )
        .await
        .map_err(|e| e.to_string())?;
    let checkpoint: Result<(i64, i64, i64), _> = sqlx::query_as("PRAGMA wal_checkpoint(TRUNCATE)")
        .fetch_one(&pool)
        .await;
    pool.close().await;
    if checkpoint.map_err(|e| e.to_string())?.0 != 0 {
        return Err("数据库仍有其他连接占用，未执行覆盖恢复".into());
    }
    if backup_catalog::current_database_digest(&current).await? != expected_state {
        return Err("安排恢复后数据库已有新增或变化，未覆盖；请重新核验并安排恢复".into());
    }
    let staging = directory.join(STAGING);
    if staging.exists() {
        fs::remove_file(&staging).map_err(|e| e.to_string())?;
    }
    fs::copy(&source, &staging).map_err(|e| e.to_string())?;
    secure_private_file(&staging).map_err(|e| e.to_string())?;
    fs::OpenOptions::new()
        .write(true)
        .open(&staging)
        .and_then(|file| file.sync_all())
        .map_err(|e| e.to_string())?;
    if backup_catalog::file_digest(&staging)? != (expected_hash.into(), expected_size) {
        return Err("恢复暂存副本摘要回读失败".into());
    }
    if read_private(&marker)? != request_bytes {
        return Err("启动期间恢复请求已变化，未执行覆盖".into());
    }
    let request_sha256 = backup_catalog::digest_bytes(&request_bytes);
    write_journal(
        directory,
        &Journal {
            version: 1,
            request_sha256: request_sha256.clone(),
            request: pending.clone(),
        },
    )?;
    let original = directory.join(ORIGINAL);
    if original.exists() {
        fs::remove_file(&original).map_err(|e| e.to_string())?;
    }
    fs::rename(&current, &original).map_err(|e| e.to_string())?;
    if let Err(error) = fs::rename(&staging, &current) {
        let _ = fs::rename(&original, &current);
        return Err(error.to_string());
    }
    Ok(Some(AppliedLocalRestore {
        backup_id: pending.backup_id,
        actor: pending.actor,
        scheduled_at: pending.scheduled_at,
        safety_backup_id: pending.safety_backup_id,
        request_sha256,
    }))
}

pub(crate) fn finalize(directory: &Path, applied: &AppliedLocalRestore) -> Result<(), String> {
    if backup_catalog::digest_bytes(&read_private(&directory.join(MARKER))?)
        != applied.request_sha256
    {
        return Err("完成恢复时请求依据不一致，未清理原库".into());
    }
    let journal: Journal = serde_json::from_slice(&read_private(&directory.join(JOURNAL))?)
        .map_err(|e| e.to_string())?;
    if journal.version != 1 || journal.request_sha256 != applied.request_sha256 {
        return Err("完成恢复时中断记录不一致".into());
    }
    fs::remove_file(directory.join(MARKER)).map_err(|e| e.to_string())?;
    fs::remove_file(directory.join(JOURNAL)).map_err(|e| e.to_string())?;
    if let Err(error) = fs::remove_file(directory.join(ORIGINAL)) {
        log::warn!("Restored database is active; original staging cleanup deferred: {error}");
    }
    Ok(())
}
