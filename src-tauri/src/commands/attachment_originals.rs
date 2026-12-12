use super::attachment_targets as targets;
use crate::db::{Database, LocalFileRecord};
use base64::Engine;
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use std::collections::HashMap;
use tauri::State;

const MAX_BYTES: usize = 100 * 1024 * 1024;
const SELECT: &str = r#"SELECT r.id,r.record_kind,r.company_id,r.period,r.module_name,r.operation,
 r.file_name,r.file_size,r.file_format,r.checksum,r.status,r.row_count,r.column_preview,
 r.preview_rows,r.validation_note,r.written_row_count,r.failed_row_count,r.failure_rows,
 r.related_document,r.operator,r.created_at,r.updated_at,
 d.source_resource,d.entity_kind,d.entity_id,d.content_id AS original_id,
 c.sha256 AS original_sha256,c.byte_length AS original_size,c.mime_type AS original_mime,
 c.stored_by AS original_stored_by,c.stored_at AS original_stored_at,d.original_deleted_at,d.original_deleted_by,
 CASE WHEN d.content_id IS NULL THEN 'missing'
      WHEN c.id IS NULL THEN 'invalid'
      WHEN d.original_deleted_at IS NOT NULL THEN 'deleted' ELSE 'stored' END AS original_state
 FROM local_file_records r LEFT JOIN attachment_original_links d ON d.record_id=r.id
 LEFT JOIN attachment_contents c ON c.id=d.content_id AND c.company_id=r.company_id"#;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize, sqlx::FromRow)]
pub struct AttachmentRecord {
    #[sqlx(flatten)]
    pub record: LocalFileRecord,
    pub source_resource: Option<String>,
    pub entity_kind: Option<String>,
    pub entity_id: Option<String>,
    pub original_id: Option<String>,
    pub original_sha256: Option<String>,
    pub original_size: Option<i64>,
    pub original_mime: Option<String>,
    pub original_stored_by: Option<String>,
    pub original_stored_at: Option<String>,
    pub original_deleted_at: Option<String>,
    pub original_deleted_by: Option<String>,
    pub original_state: String,
}
#[derive(Debug, serde::Deserialize)]
pub struct CreateAttachmentOriginalInput {
    pub company_id: String,
    pub period: String,
    pub source_resource: String,
    pub file_name: String,
    pub base64: String,
    pub sha256: String,
    pub entity_kind: Option<String>,
    pub entity_id: Option<String>,
}

#[derive(Debug, serde::Deserialize)]
pub struct AssociateAttachmentInput {
    pub expected: AttachmentRecord,
    pub entity_kind: Option<String>,
    pub entity_id: Option<String>,
    pub target_revision: Option<String>,
    // Only an administrator can explicitly classify a legacy metadata-only record.
    pub legacy_source_resource: Option<String>,
}

#[derive(Debug, serde::Serialize)]
pub struct AttachmentReceipt {
    pub file_name: String,
    pub sha256: String,
    pub byte_length: i64,
    pub mime_type: String,
}

#[derive(Debug, serde::Serialize)]
pub struct AttachmentOriginal {
    pub receipt: AttachmentReceipt,
    pub base64: String,
}

#[derive(Debug, serde::Serialize)]
pub struct CopiedAttachments {
    pub records: Vec<AttachmentRecord>,
    pub copied_count: usize,
    pub existing_count: usize,
}

async fn row_permission(
    c: &mut SqliteConnection,
    a: &Actor,
    row: &AttachmentRecord,
    action: &str,
) -> Result<(), String> {
    require(c, a, row.source_resource.as_deref(), action).await?;
    if let (Some(kind), Some(id)) = (&row.entity_kind, &row.entity_id) {
        require(c, a, Some(targets::resource(kind)?), action).await?;
        if targets::verify_owner(c, &row.record.company_id, kind, id).await? {
            targets::read(c, &row.record.company_id, kind, id).await?;
        }
    }
    Ok(())
}

async fn mutable_target(
    c: &mut SqliteConnection,
    row: &AttachmentRecord,
) -> Result<Option<targets::AttachmentTarget>, String> {
    open_period(c, &row.record.company_id, &row.record.period).await?;
    if let (Some(kind), Some(id)) = (&row.entity_kind, &row.entity_id) {
        let target = targets::read(c, &row.record.company_id, kind, id).await?;
        targets::editable(&target, &row.record.period)?;
        Ok(Some(target))
    } else {
        Ok(None)
    }
}

pub(super) async fn audit_visible(
    c: &mut SqliteConnection,
    token: &str,
    company: &str,
    id: &str,
) -> Result<bool, String> {
    let a = actor(c, token, company).await?;
    let row: Option<AttachmentRecord> = sqlx::query_as(&format!("{SELECT} WHERE r.id=? AND r.company_id=? AND r.record_kind='attachment' AND r.deleted_at IS NULL"))
        .bind(id).bind(company).fetch_optional(&mut *c).await.map_err(|e| e.to_string())?;
    let Some(row) = row else {
        return Ok(false);
    };
    validate(&row)?;
    if !allowed(c, &a, row.source_resource.as_deref(), "view").await? {
        return Ok(false);
    }
    if let Some(kind) = &row.entity_kind {
        if !allowed(c, &a, Some(targets::resource(kind)?), "view").await? {
            return Ok(false);
        }
        if targets::verify_owner(c, company, kind, row.entity_id.as_deref().unwrap_or("")).await? {
            targets::read(c, company, kind, row.entity_id.as_deref().unwrap_or("")).await?;
        }
    }
    Ok(true)
}

async fn same_target(
    c: &mut SqliteConnection,
    company: &str,
    expected: &targets::AttachmentTarget,
) -> Result<(), String> {
    if targets::read(c, company, &expected.kind, &expected.id).await? != *expected {
        return Err("附件关联对象已变化，操作已回滚".into());
    }
    Ok(())
}

async fn reauthorize(
    c: &mut SqliteConnection,
    token: &str,
    a: &Actor,
    row: &AttachmentRecord,
    action: &str,
) -> Result<(), String> {
    let actual = actor(c, token, &row.record.company_id).await?;
    if actual.name != a.name || actual.role != a.role || actual.role_id != a.role_id {
        return Err("登录权限已变化，操作已回滚".into());
    }
    row_permission(c, &actual, row, action).await
}

fn receipt(row: &AttachmentRecord) -> Result<AttachmentReceipt, String> {
    Ok(AttachmentReceipt {
        file_name: row.record.file_name.clone(),
        sha256: row.original_sha256.clone().ok_or("附件原件摘要缺失")?,
        byte_length: row.original_size.ok_or("附件原件长度缺失")?,
        mime_type: row.original_mime.clone().ok_or("附件原件类型缺失")?,
    })
}
fn valid_sha(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub(super) fn mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(b"%PDF-") {
        "application/pdf"
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "application/octet-stream"
    }
}
fn decode(input: &CreateAttachmentOriginalInput) -> Result<Vec<u8>, String> {
    if input.file_name.trim().is_empty()
        || input.file_name.chars().count() > 240
        || input
            .file_name
            .chars()
            .any(|c| c.is_control() || "/\\".contains(c))
        || !valid_sha(&input.sha256)
        || input.base64.len() > MAX_BYTES.div_ceil(3) * 4
        || !super::auth::valid_export_resource(&input.source_resource)
    {
        return Err("附件文件名、来源、大小或摘要无效".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&input.base64)
        .map_err(|_| "附件编码无效")?;
    if bytes.is_empty()
        || bytes.len() > MAX_BYTES
        || format!("{:x}", Sha256::digest(&bytes)) != input.sha256
    {
        return Err("附件原件为空、超过100MiB或SHA-256校验失败".into());
    }
    Ok(bytes)
}
struct Actor {
    role: String,
    role_id: Option<String>,
    name: String,
}
async fn actor(c: &mut SqliteConnection, token: &str, company: &str) -> Result<Actor, String> {
    if company.trim().is_empty() {
        return Err("附件账套不能为空".into());
    }
    let id = super::auth::validate_session_token(token)?;
    let (username, real, role, role_id): (String, String, String, Option<String>) =
        sqlx::query_as("SELECT username,real_name,role,role_id FROM users WHERE id=?")
            .bind(&id)
            .fetch_optional(&mut *c)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("当前登录用户不存在")?;
    if role != "admin" {
        let assigned: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM user_companies WHERE user_id=? AND company_id=?",
        )
        .bind(&id)
        .bind(company)
        .fetch_one(&mut *c)
        .await
        .map_err(|e| e.to_string())?;
        if assigned == 0 {
            return Err("当前账户无权访问该账套附件".into());
        }
    }
    let exists: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM companies WHERE id=? AND is_deleted=0")
            .bind(company)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    if exists != 1
        || !super::auth::connection_permission(c, &role, role_id.as_deref(), "settings", "view")
            .await?
    {
        return Err("账套不可用或没有附件台账查看权限".into());
    }
    let name = if real.trim().is_empty() || real.trim() == username.trim() {
        username.trim().to_owned()
    } else {
        format!("{} ({})", real.trim(), username.trim())
    };
    Ok(Actor {
        role,
        role_id,
        name,
    })
}
async fn allowed(
    c: &mut SqliteConnection,
    a: &Actor,
    source: Option<&str>,
    action: &str,
) -> Result<bool, String> {
    let Some(source) = source else {
        return Ok(a.role == "admin");
    };
    if !super::auth::valid_export_resource(source) {
        return Err("附件来源权限登记损坏".into());
    }
    super::auth::connection_permission(c, &a.role, a.role_id.as_deref(), source, action).await
}
async fn require(
    c: &mut SqliteConnection,
    a: &Actor,
    source: Option<&str>,
    action: &str,
) -> Result<(), String> {
    if !allowed(c, a, source, action).await? {
        return Err("当前账户无权执行此来源附件操作".into());
    }
    Ok(())
}
async fn open_period(c: &mut SqliteConnection, company: &str, period: &str) -> Result<(), String> {
    if period.len() != 7
        || period.bytes().enumerate().any(|(i, b)| {
            if i == 4 {
                b != b'-'
            } else {
                !b.is_ascii_digit()
            }
        })
    {
        return Err("附件账期格式无效".into());
    }
    let year: i64 = period[..4].parse().map_err(|_| "附件账期年份无效")?;
    let month: i64 = period[5..].parse().map_err(|_| "附件账期月份无效")?;
    if !(1900..=9999).contains(&year) || !(1..=12).contains(&month) {
        return Err("附件账期无效".into());
    }
    let state:Option<String>=sqlx::query_scalar("SELECT p.status FROM accounting_periods p JOIN companies c ON c.id=p.company_id WHERE p.company_id=? AND p.period_year=? AND p.period_month=? AND c.is_active=1 AND c.is_deleted=0").bind(company).bind(year).bind(month).fetch_optional(c).await.map_err(|e|e.to_string())?;
    if state.as_deref() != Some("open") {
        return Err("附件登记账期不存在、已关闭或账套已停用".into());
    }
    Ok(())
}
fn validate(row: &AttachmentRecord) -> Result<(), String> {
    if row.record.record_kind != "attachment"
        || row.original_state == "invalid"
        || (row.entity_kind.is_some() != row.entity_id.is_some())
    {
        return Err("附件关联或原件归属登记损坏".into());
    }
    if let Some(source) = &row.source_resource {
        if !super::auth::valid_export_resource(source) {
            return Err("附件来源权限登记损坏".into());
        }
    }
    if let Some(id) = &row.entity_id {
        targets::resource(row.entity_kind.as_deref().unwrap_or(""))?;
        if row.record.related_document.as_ref() != Some(id) {
            return Err("附件实体ID与原登记不一致".into());
        }
    }
    if row.original_id.is_some()
        && (!row.original_sha256.as_deref().is_some_and(valid_sha)
            || !row
                .original_size
                .is_some_and(|n| n > 0 && n <= MAX_BYTES as i64)
            || row.original_mime.is_none())
    {
        return Err("附件原件摘要或长度登记损坏".into());
    }
    if row.original_id.is_some()
        && (row.source_resource.is_none()
            || row.original_size != Some(row.record.file_size)
            || row.original_sha256.as_deref() != Some(row.record.checksum.as_str()))
    {
        return Err("附件元数据与原件内容登记不一致".into());
    }
    if (row.original_state == "deleted") != row.original_deleted_at.is_some()
        || row.original_deleted_at.is_some() != row.original_deleted_by.is_some()
    {
        return Err("附件原件删除登记不一致".into());
    }
    Ok(())
}
async fn read(c: &mut SqliteConnection, id: &str) -> Result<AttachmentRecord, String> {
    let row: AttachmentRecord = sqlx::query_as(&format!(
        "{SELECT} WHERE r.id=? AND r.record_kind='attachment' AND r.deleted_at IS NULL"
    ))
    .bind(id)
    .fetch_optional(c)
    .await
    .map_err(|e| e.to_string())?
    .ok_or("附件记录不存在或已移除")?;
    validate(&row)?;
    Ok(row)
}
async fn write_audit(
    c: &mut SqliteConnection,
    row: &AttachmentRecord,
    action: &str,
    actor: &str,
    detail: serde_json::Value,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'附件中心',?,?,'medium','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(&row.record.company_id).bind(action).bind(&row.record.id).bind(detail.to_string()).bind(actor).execute(c).await.map_err(|e|format!("附件操作审计失败: {e}"))?;
    Ok(())
}
async fn verified(
    c: &mut SqliteConnection,
    row: &AttachmentRecord,
    sha: &str,
) -> Result<Vec<u8>, String> {
    validate(row)?;
    if row.original_state != "stored" {
        return Err("附件未保存原件或原件已删除，不能从元数据重造文件".into());
    }
    if row.original_sha256.as_deref() != Some(sha) {
        return Err("附件原件摘要已变化，请刷新核对".into());
    }
    let length: Option<i64> = sqlx::query_scalar(
        "SELECT length(content) FROM attachment_contents WHERE id=? AND company_id=?",
    )
    .bind(&row.original_id)
    .bind(&row.record.company_id)
    .fetch_optional(&mut *c)
    .await
    .map_err(|e| e.to_string())?
    .flatten();
    if length != row.original_size || !length.is_some_and(|n| n > 0 && n <= MAX_BYTES as i64) {
        return Err("附件原件缺失或长度不一致".into());
    }
    let bytes: Vec<u8> = sqlx::query_scalar("SELECT content FROM attachment_contents WHERE id=?")
        .bind(&row.original_id)
        .fetch_one(c)
        .await
        .map_err(|e| e.to_string())?;
    if format!("{:x}", Sha256::digest(&bytes)) != sha
        || Some(mime(&bytes)) != row.original_mime.as_deref()
    {
        return Err("附件原件SHA-256或内容类型校验失败".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn register_attachment_originals(
    input: Vec<CreateAttachmentOriginalInput>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Vec<AttachmentRecord>, String> {
    if input.is_empty() || input.len() > 20 {
        return Err("每批请选择1至20份附件原件".into());
    }
    let mut prepared = Vec::new();
    let mut total = 0usize;
    for item in &input {
        let bytes = decode(item)?;
        total += bytes.len();
        if total > MAX_BYTES {
            return Err("每批附件原件合计不能超过100MiB".into());
        }
        prepared.push(bytes)
    }
    let company = &input[0].company_id;
    let period = &input[0].period;
    if input
        .iter()
        .any(|i| &i.company_id != company || &i.period != period)
    {
        return Err("同批附件必须属于同一账套和账期".into());
    }
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let a = actor(&mut tx, &auth_token, company).await?;
    open_period(&mut tx, company, period).await?;
    let seal = super::currency_revaluation_guard::Seal::capture(&mut tx, company).await?;
    let mut target_proofs = Vec::new();
    let mut wanted = Vec::new();
    for (item, bytes) in input.iter().zip(&prepared) {
        require(&mut tx, &a, Some(&item.source_resource), "create").await?;
        match (&item.entity_kind, &item.entity_id) {
            (Some(kind), Some(id)) => {
                require(&mut tx, &a, Some(targets::resource(kind)?), "edit").await?;
                let target = targets::read(&mut tx, company, kind, id).await?;
                targets::editable(&target, period)?;
                target_proofs.push(target);
            }
            (None, None) => (),
            _ => return Err("附件实体类型和ID必须同时提供".into()),
        }
        let existing:Option<(String,i64,String)>=sqlx::query_as("SELECT id,byte_length,mime_type FROM attachment_contents WHERE company_id=? AND sha256=?").bind(company).bind(&item.sha256).fetch_optional(&mut*tx).await.map_err(|e|e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();
        let content_id = if let Some((id, size, kind)) = existing {
            if size != bytes.len() as i64 || kind != mime(bytes) {
                return Err("已存内容摘要的长度或类型不一致".into());
            }
            let current: Option<Vec<u8>> =
                sqlx::query_scalar("SELECT content FROM attachment_contents WHERE id=?")
                    .bind(&id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
            if current.as_ref().is_some_and(|v| v != bytes) {
                return Err("同摘要的已存原件不一致，未覆盖原资料".into());
            }
            if current.is_none() {
                sqlx::query("UPDATE attachment_contents SET content=? WHERE id=?")
                    .bind(bytes)
                    .bind(&id)
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            id
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            sqlx::query("INSERT INTO attachment_contents(id,company_id,sha256,byte_length,mime_type,content,stored_by,stored_at) VALUES(?,?,?,?,?,?,?,?)").bind(&id).bind(company).bind(&item.sha256).bind(bytes.len() as i64).bind(mime(bytes)).bind(bytes).bind(&a.name).bind(&now).execute(&mut*tx).await.map_err(|e|e.to_string())?;
            id
        };
        let duplicate:i64=sqlx::query_scalar("SELECT COUNT(*) FROM local_file_records r JOIN attachment_original_links d ON d.record_id=r.id WHERE r.company_id=? AND r.period=? AND r.file_name=? AND d.content_id=? AND d.source_resource=? AND d.entity_kind IS ? AND d.entity_id IS ? AND d.original_deleted_at IS NULL AND r.deleted_at IS NULL").bind(company).bind(period).bind(&item.file_name).bind(&content_id).bind(&item.source_resource).bind(&item.entity_kind).bind(&item.entity_id).fetch_one(&mut*tx).await.map_err(|e|e.to_string())?;
        if duplicate > 0 {
            return Err("该原件已登记，请先核对现有记录，勿重复上传".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let format = std::path::Path::new(&item.file_name)
            .extension()
            .map(|v| v.to_string_lossy().to_uppercase())
            .unwrap_or_else(|| "未知格式".into());
        sqlx::query("INSERT INTO local_file_records(id,record_kind,company_id,period,module_name,operation,file_name,file_size,file_format,checksum,status,related_document,operator,created_at,updated_at) VALUES(?,'attachment',?,?,?,'归档附件原件',?,?,?,?,?,?,?,?,?)").bind(&id).bind(company).bind(period).bind(&item.source_resource).bind(&item.file_name).bind(bytes.len() as i64).bind(format).bind(&item.sha256).bind(if item.entity_id.is_some() {"已关联"} else {"待确认"}).bind(&item.entity_id).bind(&a.name).bind(&now).bind(&now).execute(&mut*tx).await.map_err(|e|e.to_string())?;
        sqlx::query("INSERT INTO attachment_original_links(record_id,source_resource,content_id,entity_kind,entity_id) VALUES(?,?,?,?,?)").bind(&id).bind(&item.source_resource).bind(&content_id).bind(&item.entity_kind).bind(&item.entity_id).execute(&mut*tx).await.map_err(|e|e.to_string())?;
        let row = read(&mut tx, &id).await?;
        verified(&mut tx, &row, &item.sha256).await?;
        write_audit(&mut tx,&row,"归档附件原件",&a.name,serde_json::json!({"file_name":item.file_name,"sha256":item.sha256,"byte_length":bytes.len(),"source_resource":item.source_resource})).await?;
        wanted.push(row);
    }
    for row in &wanted {
        if read(&mut tx, &row.record.id).await? != *row {
            return Err("附件原登记回读不一致，已回滚".into());
        }
        verified(&mut tx, row, row.original_sha256.as_deref().unwrap_or("")).await?;
    }
    seal.verify(&mut tx)
        .await
        .map_err(|_| "附件操作意外改变财务资料，已回滚")?;
    for target in target_proofs {
        if targets::read(&mut tx, company, &target.kind, &target.id).await? != target {
            return Err("附件关联对象回读已变化，已回滚".into());
        }
    }
    let current_actor = actor(&mut tx, &auth_token, company).await?;
    if current_actor.name != a.name
        || current_actor.role != a.role
        || current_actor.role_id != a.role_id
    {
        return Err("登录权限发生变化，附件归档已回滚".into());
    }
    for item in &input {
        require(
            &mut tx,
            &current_actor,
            Some(&item.source_resource),
            "create",
        )
        .await?;
        if let Some(kind) = &item.entity_kind {
            require(
                &mut tx,
                &current_actor,
                Some(targets::resource(kind)?),
                "edit",
            )
            .await?;
        }
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(wanted)
}

#[tauri::command]
pub async fn get_attachment_records(
    company_id: String,
    period: Option<String>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Vec<AttachmentRecord>, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let a = actor(&mut tx, &auth_token, &company_id).await?;
    let rows:Vec<AttachmentRecord>=sqlx::query_as(&format!("{SELECT} WHERE r.company_id=? AND (? IS NULL OR r.period=?) AND r.record_kind='attachment' AND r.deleted_at IS NULL ORDER BY r.created_at DESC,r.id DESC")).bind(&company_id).bind(&period).bind(&period).fetch_all(&mut*tx).await.map_err(|e|e.to_string())?;
    let mut permission = HashMap::new();
    let mut visible = Vec::new();
    for row in rows {
        validate(&row)?;
        let key = row.source_resource.clone();
        let can = if let Some(v) = permission.get(&key) {
            *v
        } else {
            let v = allowed(&mut tx, &a, key.as_deref(), "view").await?;
            permission.insert(key, v);
            v
        };
        if can {
            if let Some(kind) = &row.entity_kind {
                if !allowed(&mut tx, &a, Some(targets::resource(kind)?), "view").await? {
                    continue;
                }
                if targets::verify_owner(
                    &mut tx,
                    &company_id,
                    kind,
                    row.entity_id.as_deref().unwrap_or(""),
                )
                .await?
                {
                    targets::read(
                        &mut tx,
                        &company_id,
                        kind,
                        row.entity_id.as_deref().unwrap_or(""),
                    )
                    .await?;
                }
            }
            visible.push(row)
        }
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(visible)
}

#[tauri::command]
pub async fn get_attachment_targets(
    company_id: String,
    period: String,
    entity_kind: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Vec<targets::AttachmentTarget>, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let a = actor(&mut tx, &auth_token, &company_id).await?;
    require(&mut tx, &a, Some(targets::resource(&entity_kind)?), "view").await?;
    let mut rows = targets::list(&mut tx, &company_id, &period, &entity_kind).await?;
    let can_edit = allowed(&mut tx, &a, Some(targets::resource(&entity_kind)?), "edit").await?;
    let period_reason = open_period(&mut tx, &company_id, &period).await.err();
    for row in &mut rows {
        if !can_edit || period_reason.is_some() {
            row.can_associate = false;
            row.readonly_reason = period_reason
                .clone()
                .unwrap_or_else(|| "没有该模块的修改权限".into());
        }
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn associate_attachment_original(
    input: AssociateAttachmentInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AttachmentRecord, String> {
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let row = read(&mut tx, &input.expected.record.id).await?;
    if row != input.expected {
        return Err("附件登记已变化，请刷新后再关联".into());
    }
    let company = &row.record.company_id;
    let a = actor(&mut tx, &auth_token, company).await?;
    row_permission(&mut tx, &a, &row, "edit").await?;
    let previous_target = mutable_target(&mut tx, &row).await?;
    let source = match (&row.source_resource, &input.legacy_source_resource) {
        (Some(source), None) => Some(source.clone()),
        (None, Some(source)) if a.role == "admin" && super::auth::valid_export_resource(source) => {
            Some(source.clone())
        }
        _ => return Err("来源分类不可改写，旧记录需管理员明确选择来源".into()),
    };
    require(&mut tx, &a, source.as_deref(), "edit").await?;
    let target = match (&input.entity_kind, &input.entity_id, &input.target_revision) {
        (Some(kind), Some(id), Some(revision)) => {
            require(&mut tx, &a, Some(targets::resource(kind)?), "edit").await?;
            let target = targets::read(&mut tx, company, kind, id).await?;
            targets::editable(&target, &row.record.period)?;
            if &target.revision != revision {
                return Err("所选单据已变化，请重新选择".into());
            }
            Some(target)
        }
        (None, None, None) => None,
        _ => return Err("关联单据必须提供真实类型、ID和最新版本".into()),
    };
    if row.entity_kind == input.entity_kind
        && row.entity_id == input.entity_id
        && row.source_resource == source
    {
        return Err("附件关联未发生变化".into());
    }
    let seal = super::currency_revaluation_guard::Seal::capture(&mut tx, company).await?;
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("INSERT INTO attachment_original_links(record_id,source_resource,entity_kind,entity_id) VALUES(?,?,?,?) ON CONFLICT(record_id) DO UPDATE SET source_resource=excluded.source_resource,entity_kind=excluded.entity_kind,entity_id=excluded.entity_id")
        .bind(&row.record.id).bind(&source).bind(&input.entity_kind).bind(&input.entity_id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    let status = if target.is_some() {
        "已关联"
    } else {
        "待确认"
    };
    sqlx::query("UPDATE local_file_records SET related_document=?,status=?,operator=?,updated_at=? WHERE id=?")
        .bind(&input.entity_id).bind(status).bind(&a.name).bind(&now).bind(&row.record.id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    let mut expected = row.clone();
    expected.source_resource = source;
    expected.entity_kind = input.entity_kind;
    expected.entity_id = input.entity_id.clone();
    expected.record.related_document = input.entity_id;
    expected.record.status = status.into();
    expected.record.operator = a.name.clone();
    expected.record.updated_at = now;
    write_audit(&mut tx, &expected, "变更附件实体关联", &a.name, serde_json::json!({"previous_kind":row.entity_kind,"previous_id":row.entity_id,"entity_kind":expected.entity_kind,"entity_id":expected.entity_id,"legacy_source_resource":input.legacy_source_resource})).await?;
    let actual = read(&mut tx, &row.record.id).await?;
    if actual != expected {
        return Err("附件关联回读不一致，已回滚".into());
    }
    if let Some(target) = previous_target {
        same_target(&mut tx, company, &target).await?;
    }
    if let Some(target) = target {
        same_target(&mut tx, company, &target).await?;
    }
    if actual.original_state == "stored" {
        verified(
            &mut tx,
            &actual,
            actual.original_sha256.as_deref().unwrap_or(""),
        )
        .await?;
    }
    seal.verify(&mut tx)
        .await
        .map_err(|_| "附件关联意外改变财务资料，已回滚")?;
    reauthorize(&mut tx, &auth_token, &a, &actual, "edit").await?;
    open_period(&mut tx, company, &actual.record.period).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(actual)
}

async fn access_original(
    record_id: String,
    expected_sha256: String,
    auth_token: String,
    target_path: Option<String>,
    inline: bool,
    db: State<'_, Database>,
) -> Result<AttachmentOriginal, String> {
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let row = read(&mut tx, &record_id).await?;
    let a = actor(&mut tx, &auth_token, &row.record.company_id).await?;
    let action = if target_path.is_some() {
        "export"
    } else {
        "view"
    };
    row_permission(&mut tx, &a, &row, action).await?;
    if inline && row.original_size.is_some_and(|n| n > 25 * 1024 * 1024) {
        return Err("超过25MiB的原件仅支持核验和另存，不在页面内加载".into());
    }
    let seal =
        super::currency_revaluation_guard::Seal::capture(&mut tx, &row.record.company_id).await?;
    let target_proof = if let (Some(kind), Some(id)) = (&row.entity_kind, &row.entity_id) {
        if targets::verify_owner(&mut tx, &row.record.company_id, kind, id).await? {
            Some(targets::read(&mut tx, &row.record.company_id, kind, id).await?)
        } else {
            None
        }
    } else {
        None
    };
    let bytes = verified(&mut tx, &row, &expected_sha256).await?;
    let copy = if let Some(path) = &target_path {
        let target = std::path::Path::new(path);
        if let Some(extension) = std::path::Path::new(&row.record.file_name).extension() {
            if !target.extension().is_some_and(|v| {
                v.to_string_lossy()
                    .eq_ignore_ascii_case(&extension.to_string_lossy())
            }) {
                return Err("保存副本的扩展名必须与原件一致".into());
            }
        }
        Some(super::export_artifacts::StagedCopy::write(target, &bytes)?)
    } else {
        None
    };
    let event = if copy.is_some() {
        "另存附件原件"
    } else if inline {
        "读取附件原件"
    } else {
        "核验附件原件"
    };
    write_audit(&mut tx, &row, event, &a.name, serde_json::json!({"sha256":expected_sha256,"byte_length":bytes.len(),"file_name":row.record.file_name})).await?;
    if read(&mut tx, &record_id).await? != row {
        return Err("附件原登记已变化，操作已回滚".into());
    }
    verified(&mut tx, &row, &expected_sha256).await?;
    if let Some(target) = target_proof {
        same_target(&mut tx, &row.record.company_id, &target).await?;
    }
    seal.verify(&mut tx)
        .await
        .map_err(|_| "读取附件意外改变财务资料，已回滚")?;
    reauthorize(&mut tx, &auth_token, &a, &row, action).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    if let Some(copy) = copy {
        copy.retain();
    }
    Ok(AttachmentOriginal {
        receipt: receipt(&row)?,
        base64: if inline {
            base64::engine::general_purpose::STANDARD.encode(bytes)
        } else {
            String::new()
        },
    })
}

#[tauri::command]
pub async fn read_attachment_original(
    record_id: String,
    expected_sha256: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AttachmentOriginal, String> {
    access_original(record_id, expected_sha256, auth_token, None, true, db).await
}
#[tauri::command]
pub async fn verify_attachment_original(
    record_id: String,
    expected_sha256: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AttachmentReceipt, String> {
    Ok(
        access_original(record_id, expected_sha256, auth_token, None, false, db)
            .await?
            .receipt,
    )
}
#[tauri::command]
pub async fn download_attachment_original(
    record_id: String,
    expected_sha256: String,
    target_path: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AttachmentReceipt, String> {
    Ok(access_original(
        record_id,
        expected_sha256,
        auth_token,
        Some(target_path),
        false,
        db,
    )
    .await?
    .receipt)
}

#[tauri::command]
pub async fn delete_attachment_original(
    expected: AttachmentRecord,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<AttachmentRecord, String> {
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let row = read(&mut tx, &expected.record.id).await?;
    if row != expected || row.original_state != "stored" {
        return Err("附件状态已变化或没有可删除原件，请刷新核对".into());
    }
    let company = &row.record.company_id;
    let a = actor(&mut tx, &auth_token, company).await?;
    row_permission(&mut tx, &a, &row, "edit").await?;
    require(&mut tx, &a, row.source_resource.as_deref(), "delete").await?;
    if let Some(kind) = &row.entity_kind {
        require(&mut tx, &a, Some(targets::resource(kind)?), "delete").await?;
    }
    let target_proof = mutable_target(&mut tx, &row).await?;
    let seal = super::currency_revaluation_guard::Seal::capture(&mut tx, company).await?;
    let before: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT content FROM attachment_contents WHERE id=? AND company_id=?")
            .bind(&row.original_id)
            .bind(company)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query("UPDATE attachment_original_links SET original_deleted_at=?,original_deleted_by=? WHERE record_id=?").bind(&now).bind(&a.name).bind(&row.record.id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    let live: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachment_original_links d JOIN local_file_records r ON r.id=d.record_id WHERE d.content_id=? AND d.original_deleted_at IS NULL AND r.deleted_at IS NULL").bind(&row.original_id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
    if live == 0 {
        sqlx::query("UPDATE attachment_contents SET content=NULL WHERE id=? AND company_id=?")
            .bind(&row.original_id)
            .bind(company)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }
    sqlx::query("UPDATE local_file_records SET operator=?,updated_at=? WHERE id=?")
        .bind(&a.name)
        .bind(&now)
        .bind(&row.record.id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let mut wanted = row.clone();
    wanted.original_state = "deleted".into();
    wanted.original_deleted_at = Some(now.clone());
    wanted.original_deleted_by = Some(a.name.clone());
    wanted.record.operator = a.name.clone();
    wanted.record.updated_at = now;
    write_audit(&mut tx, &wanted, "删除本条附件原件", &a.name, serde_json::json!({"sha256":row.original_sha256,"remaining_aliases":live,"content_cleared":live==0})).await?;
    let actual = read(&mut tx, &row.record.id).await?;
    let (content, deleted_by): (Option<Vec<u8>>, Option<String>) = sqlx::query_as("SELECT c.content,d.original_deleted_by FROM attachment_original_links d JOIN attachment_contents c ON c.id=d.content_id WHERE d.record_id=?").bind(&row.record.id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
    let actual_live: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachment_original_links d JOIN local_file_records r ON r.id=d.record_id WHERE d.content_id=? AND d.original_deleted_at IS NULL AND r.deleted_at IS NULL").bind(&row.original_id).fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;
    if actual != wanted
        || deleted_by.as_deref() != Some(&a.name)
        || actual_live != live
        || content != if live == 0 { None } else { before }
    {
        return Err("附件删除回读不一致，已回滚".into());
    }
    if let Some(target) = target_proof {
        same_target(&mut tx, company, &target).await?;
    }
    seal.verify(&mut tx)
        .await
        .map_err(|_| "附件删除意外改变财务资料，已回滚")?;
    reauthorize(&mut tx, &auth_token, &a, &actual, "edit").await?;
    row_permission(&mut tx, &a, &actual, "delete").await?;
    open_period(&mut tx, company, &row.record.period).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(actual)
}

#[tauri::command]
pub async fn copy_attachment_associations(
    company_id: String,
    period: String,
    source_voucher_id: String,
    target_voucher_id: String,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<CopiedAttachments, String> {
    if source_voucher_id == target_voucher_id {
        return Err("源凭证和目标凭证不能相同".into());
    }
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let a = actor(&mut tx, &auth_token, &company_id).await?;
    require(&mut tx, &a, Some("vouchers"), "view").await?;
    require(&mut tx, &a, Some("vouchers"), "edit").await?;
    open_period(&mut tx, &company_id, &period).await?;
    let source = targets::read(&mut tx, &company_id, "voucher", &source_voucher_id).await?;
    let target = targets::read(&mut tx, &company_id, "voucher", &target_voucher_id).await?;
    if source.period.as_deref() != Some(&period) {
        return Err("源凭证账期不一致".into());
    }
    targets::editable(&target, &period)?;
    let seal = super::currency_revaluation_guard::Seal::capture(&mut tx, &company_id).await?;
    let sources: Vec<AttachmentRecord> = sqlx::query_as(&format!("{SELECT} WHERE r.company_id=? AND r.period=? AND r.deleted_at IS NULL AND r.record_kind='attachment' AND ((d.entity_kind='voucher' AND d.entity_id=?) OR (d.record_id IS NULL AND r.related_document=?)) ORDER BY r.created_at,r.id"))
        .bind(&company_id).bind(&period).bind(&source_voucher_id).bind(&source_voucher_id).fetch_all(&mut *tx).await.map_err(|e| e.to_string())?;
    let mut records = Vec::new();
    let mut copied_count = 0;
    let now = chrono::Utc::now().to_rfc3339();
    for row in &sources {
        validate(row)?;
        row_permission(&mut tx, &a, row, "view").await?;
        if row.original_state == "stored" {
            verified(&mut tx, row, row.original_sha256.as_deref().unwrap_or("")).await?;
        }
        let existing: Vec<AttachmentRecord> = sqlx::query_as(&format!("{SELECT} WHERE r.company_id=? AND r.period=? AND r.record_kind='attachment' AND r.deleted_at IS NULL AND d.entity_kind='voucher' AND d.entity_id=? AND d.source_resource IS ? AND d.content_id IS ? AND d.original_deleted_at IS ? AND r.file_name=? AND r.checksum=? ORDER BY r.created_at,r.id"))
            .bind(&company_id).bind(&period).bind(&target_voucher_id).bind(&row.source_resource).bind(&row.original_id).bind(&row.original_deleted_at).bind(&row.record.file_name).bind(&row.record.checksum).fetch_all(&mut *tx).await.map_err(|e| e.to_string())?;
        if let Some(existing) = existing.into_iter().next() {
            validate(&existing)?;
            if existing.original_state == "stored" {
                verified(
                    &mut tx,
                    &existing,
                    existing.original_sha256.as_deref().unwrap_or(""),
                )
                .await?;
            }
            records.push(existing);
            continue;
        }
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO local_file_records(id,record_kind,company_id,period,module_name,operation,file_name,file_size,file_format,checksum,status,row_count,column_preview,preview_rows,validation_note,written_row_count,failed_row_count,failure_rows,related_document,operator,created_at,updated_at) SELECT ?,'attachment',company_id,period,module_name,'复制凭证附件关联',file_name,file_size,file_format,checksum,'已关联',row_count,column_preview,preview_rows,validation_note,written_row_count,failed_row_count,failure_rows,?,?,?,? FROM local_file_records WHERE id=?")
            .bind(&id).bind(&target_voucher_id).bind(&a.name).bind(&now).bind(&now).bind(&row.record.id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
        let deleted_by: Option<String> = sqlx::query_scalar(
            "SELECT original_deleted_by FROM attachment_original_links WHERE record_id=?",
        )
        .bind(&row.record.id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?
        .flatten();
        sqlx::query("INSERT INTO attachment_original_links(record_id,source_resource,entity_kind,entity_id,content_id,original_deleted_at,original_deleted_by) VALUES(?,?,'voucher',?,?,?,?)")
            .bind(&id).bind(&row.source_resource).bind(&target_voucher_id).bind(&row.original_id).bind(&row.original_deleted_at).bind(&deleted_by).execute(&mut *tx).await.map_err(|e| e.to_string())?;
        let actual = read(&mut tx, &id).await?;
        let mut expected = row.clone();
        expected.record.id = id;
        expected.record.operation = Some("复制凭证附件关联".into());
        expected.record.status = "已关联".into();
        expected.record.related_document = Some(target_voucher_id.clone());
        expected.record.operator = a.name.clone();
        expected.record.created_at = now.clone();
        expected.record.updated_at = now.clone();
        expected.entity_kind = Some("voucher".into());
        expected.entity_id = Some(target_voucher_id.clone());
        if actual != expected {
            return Err("复制附件关联回读不一致，已回滚".into());
        }
        write_audit(&mut tx, &actual, "复制凭证附件关联", &a.name, serde_json::json!({"source_voucher_id":source_voucher_id,"target_voucher_id":target_voucher_id,"source_record_id":row.record.id,"original_state":row.original_state,"sha256":row.original_sha256})).await?;
        records.push(actual);
        copied_count += 1;
    }
    for row in sources.iter().chain(&records) {
        if read(&mut tx, &row.record.id).await? != *row {
            return Err("复制附件源记录或目标记录已变化，已回滚".into());
        }
        if row.original_state == "stored" {
            verified(&mut tx, row, row.original_sha256.as_deref().unwrap_or("")).await?;
        }
        reauthorize(&mut tx, &auth_token, &a, row, "view").await?;
    }
    same_target(&mut tx, &company_id, &source).await?;
    same_target(&mut tx, &company_id, &target).await?;
    seal.verify(&mut tx)
        .await
        .map_err(|_| "复制附件意外改变财务资料，已回滚")?;
    let current = actor(&mut tx, &auth_token, &company_id).await?;
    require(&mut tx, &current, Some("vouchers"), "edit").await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(CopiedAttachments {
        existing_count: records.len() - copied_count,
        copied_count,
        records,
    })
}
