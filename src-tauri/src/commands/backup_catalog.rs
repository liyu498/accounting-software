use super::backups::{self, LocalBackupSnapshot, LocalBackupVerification};
use crate::db::{secure_private_directory, secure_private_file, Database};
use chrono::Utc;
use sha2::{Digest, Sha256};
use sqlx::{Column, Row, SqliteConnection, TypeInfo, ValueRef};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

pub(super) fn file_digest(path: &Path) -> Result<(String, u64), String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    let mut length = 0;
    let mut buffer = [0; 65536];
    loop {
        let read = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
        length += read as u64;
    }
    Ok((format!("{:x}", digest.finalize()), length))
}

pub(super) fn digest_bytes(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) struct SnapshotLease {
    directory: PathBuf,
    pub path: PathBuf,
    pub report: LocalBackupVerification,
    source: PathBuf,
    original: LocalBackupSnapshot,
}

impl Drop for SnapshotLease {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_dir_all(&self.directory) {
            log::warn!("Unable to remove private backup verification staging: {error}");
        }
    }
}

impl SnapshotLease {
    pub async fn source_unchanged(&self) -> Result<(), String> {
        let current = backups::snapshot_from_path(&self.source)?;
        if current != self.original {
            return Err("备份文件资料已变化，请刷新后重新核验".into());
        }
        let path = self.source.clone();
        let actual = tokio::task::spawn_blocking(move || file_digest(&path))
            .await
            .map_err(|e| e.to_string())??;
        if actual != (self.report.sha256.clone(), self.report.size_bytes) {
            return Err("备份原字节已变化，请重新核验".into());
        }
        Ok(())
    }
}

async fn open_readonly(path: &Path) -> Result<sqlx::SqlitePool, String> {
    sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            sqlx::sqlite::SqliteConnectOptions::new()
                .filename(path)
                .read_only(true)
                .create_if_missing(false),
        )
        .await
        .map_err(|e| e.to_string())
}

pub(super) async fn inspect(db: &Database, id: &str, actor: &str) -> Result<SnapshotLease, String> {
    let source = backups::local_backup_path(db, id)?;
    for suffix in ["-wal", "-journal", "-shm"] {
        if PathBuf::from(format!("{}{suffix}", source.display())).exists() {
            return Err("备份旁存在未确认的SQLite日志文件，不能作为独立快照核验".into());
        }
    }
    let original = backups::snapshot_from_path(&source)?;
    let directory = db
        .app_data_dir()
        .join(format!(".backup-inspect-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&directory).map_err(|e| e.to_string())?;
    secure_private_directory(&directory).map_err(|e| e.to_string())?;
    let mut lease = SnapshotLease {
        path: directory.join("original.db"),
        directory,
        source,
        original,
        report: LocalBackupVerification {
            id: id.into(),
            file_name: id.into(),
            valid: false,
            message: String::new(),
            sha256: String::new(),
            size_bytes: 0,
            checked_at: Utc::now().to_rfc3339(),
            checked_by: actor.into(),
            snapshot_modified_at: backups::snapshot_from_path(&backups::local_backup_path(
                db, id,
            )?)?
            .created_at,
            integrity_valid: false,
            foreign_keys_valid: false,
            compatible: false,
            schema_version: None,
            target_schema_version: crate::db::LATEST_SCHEMA_VERSION,
            company_count: None,
            voucher_count: None,
            period_count: None,
        },
    };
    let from = lease.source.clone();
    let to = lease.path.clone();
    let (sha256, size) = tokio::task::spawn_blocking(move || {
        let mut input = fs::File::open(from).map_err(|e| e.to_string())?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&to)
            .map_err(|e| e.to_string())?;
        secure_private_file(&to).map_err(|e| e.to_string())?;
        std::io::copy(&mut input, &mut output)
            .and_then(|_| output.flush())
            .and_then(|_| output.sync_all())
            .map_err(|e| e.to_string())?;
        file_digest(&to)
    })
    .await
    .map_err(|e| e.to_string())??;
    lease.report.sha256 = sha256;
    lease.report.size_bytes = size;
    let checked = inspect_staged(&mut lease).await;
    lease.report.message = match checked {
        Ok(()) => {
            lease.report.valid = true;
            "原件摘要、SQLite完整性、外键及结构升级预检通过；恢复范围为本机整个数据库。".into()
        }
        Err(error) => format!("备份不能用于恢复：{error}"),
    };
    lease.source_unchanged().await?;
    Ok(lease)
}

async fn inspect_staged(lease: &mut SnapshotLease) -> Result<(), String> {
    backups::verify_sqlite_snapshot(&lease.path).await?;
    lease.report.integrity_valid = true;
    let pool = open_readonly(&lease.path).await?;
    let checked: Result<(), String> = async {
        for (table, columns) in [
            ("companies", &["id", "code", "name"][..]),
            ("users", &["id", "username", "password_hash", "role"]),
            ("accounting_periods", &["id", "company_id", "status"]),
            ("account_codes", &["company_id", "code", "account_type"]),
            (
                "vouchers",
                &[
                    "id",
                    "company_id",
                    "period_id",
                    "status",
                    "total_debit",
                    "total_credit",
                ],
            ),
            (
                "voucher_entries",
                &["id", "voucher_id", "account_code", "amount"],
            ),
        ] {
            let rows = sqlx::query(&format!("PRAGMA table_info(\"{table}\")"))
                .fetch_all(&pool)
                .await
                .map_err(|e| e.to_string())?;
            let actual: Vec<String> = rows.iter().map(|row| row.get("name")).collect();
            if !columns
                .iter()
                .all(|name| actual.iter().any(|value| value == name))
            {
                return Err(format!("不是可识别的会计数据库，缺少 {table} 必要字段"));
            }
        }
        let applied: Vec<(i64, String, String)> =
            sqlx::query_as("SELECT version,name,checksum FROM schema_migrations ORDER BY version")
                .fetch_all(&pool)
                .await
                .map_err(|e| e.to_string())?;
        lease.report.schema_version = applied
            .last()
            .map(|row| row.0)
            .filter(|v| (1..=9_007_199_254_740_991).contains(v));
        Database::validate_backup_migrations(&applied)?;
        if !sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await
            .map_err(|e| e.to_string())?
            .is_empty()
        {
            return Err("快照存在外键不一致，不能确认关联数据完整".into());
        }
        lease.report.foreign_keys_valid = true;
        lease.report.company_count = Some(
            sqlx::query_scalar("SELECT COUNT(*) FROM companies")
                .fetch_one(&pool)
                .await
                .map_err(|e| e.to_string())?,
        );
        lease.report.voucher_count = Some(
            sqlx::query_scalar("SELECT COUNT(*) FROM vouchers")
                .fetch_one(&pool)
                .await
                .map_err(|e| e.to_string())?,
        );
        lease.report.period_count = Some(
            sqlx::query_scalar("SELECT COUNT(*) FROM accounting_periods")
                .fetch_one(&pool)
                .await
                .map_err(|e| e.to_string())?,
        );
        Ok(())
    }
    .await;
    pool.close().await;
    checked?;
    let migration_dir = lease.directory.join("migration");
    fs::create_dir(&migration_dir).map_err(|e| e.to_string())?;
    secure_private_directory(&migration_dir).map_err(|e| e.to_string())?;
    fs::copy(&lease.path, migration_dir.join("accounting.db")).map_err(|e| e.to_string())?;
    secure_private_file(&migration_dir.join("accounting.db")).map_err(|e| e.to_string())?;
    let migrated = Database::new(migration_dir)
        .await
        .map_err(|e| format!("隔离升级预检失败：{e}"))?;
    let foreign = sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(migrated.pool())
        .await
        .map_err(|e| e.to_string());
    migrated.pool().close().await;
    if !foreign?.is_empty() {
        return Err("升级副本存在外键不一致".into());
    }
    if file_digest(&lease.path)? != (lease.report.sha256.clone(), lease.report.size_bytes) {
        return Err("预检期间原件暂存字节发生变化".into());
    }
    lease.report.compatible = true;
    Ok(())
}

fn digest_field(digest: &mut Sha256, value: &[u8]) {
    digest.update((value.len() as u64).to_le_bytes());
    digest.update(value);
}

// Row ordering is not persistent SQLite state; schema and typed row contents are.
pub(super) async fn database_digest(connection: &mut SqliteConnection) -> Result<String, String> {
    digest_database(connection, true).await
}

pub(super) async fn business_digest(connection: &mut SqliteConnection) -> Result<String, String> {
    digest_database(connection, false).await
}

async fn digest_database(
    connection: &mut SqliteConnection,
    include_audit: bool,
) -> Result<String, String> {
    let schema: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
    ).fetch_all(&mut *connection).await.map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    for (kind, name, table, definition) in &schema {
        for value in [
            kind.as_str(),
            name.as_str(),
            table.as_str(),
            definition.as_deref().unwrap_or(""),
        ] {
            digest_field(&mut digest, value.as_bytes());
        }
    }
    for (_, name, _, _) in schema.iter().filter(|row| row.0 == "table") {
        if !include_audit && name == "operation_audit_logs" {
            continue;
        }
        digest_field(&mut digest, name.as_bytes());
        let query = format!("SELECT * FROM \"{}\"", name.replace('"', "\"\""));
        let mut rows = sqlx::query(&query).fetch(&mut *connection);
        let mut row_hashes = Vec::new();
        use futures_util::TryStreamExt;
        while let Some(row) = rows.try_next().await.map_err(|e| e.to_string())? {
            let mut row_digest = Sha256::new();
            for (index, column) in row.columns().iter().enumerate() {
                digest_field(&mut row_digest, column.name().as_bytes());
                let value = row.try_get_raw(index).map_err(|e| e.to_string())?;
                if value.is_null() {
                    digest_field(&mut row_digest, b"NULL");
                    continue;
                }
                let type_info = value.type_info();
                digest_field(&mut row_digest, type_info.name().as_bytes());
                let bytes = match type_info.name() {
                    "INTEGER" | "BOOLEAN" => row
                        .try_get::<i64, _>(index)
                        .map_err(|e| e.to_string())?
                        .to_le_bytes()
                        .to_vec(),
                    "REAL" => row
                        .try_get::<f64, _>(index)
                        .map_err(|e| e.to_string())?
                        .to_bits()
                        .to_le_bytes()
                        .to_vec(),
                    "BLOB" => row
                        .try_get::<Vec<u8>, _>(index)
                        .map_err(|e| e.to_string())?,
                    "TEXT" => row
                        .try_get::<String, _>(index)
                        .map_err(|e| e.to_string())?
                        .into_bytes(),
                    other => return Err(format!("不能确认数据库状态类型 {other}")),
                };
                digest_field(&mut row_digest, &bytes);
            }
            row_hashes.push(<[u8; 32]>::from(row_digest.finalize()));
        }
        row_hashes.sort_unstable();
        digest.update((row_hashes.len() as u64).to_le_bytes());
        for row in row_hashes {
            digest.update(row);
        }
    }
    Ok(format!("{:x}", digest.finalize()))
}

pub(super) async fn current_database_digest(path: &Path) -> Result<String, String> {
    let pool = open_readonly(path).await?;
    let result = async {
        let mut transaction = pool.begin().await.map_err(|e| e.to_string())?;
        let digest = database_digest(&mut transaction).await;
        transaction.rollback().await.map_err(|e| e.to_string())?;
        digest
    }
    .await;
    pool.close().await;
    result
}
