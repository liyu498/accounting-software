use crate::db::{AdapterAuthorization, DbPool, UpsertAdapterAuthorizationInput};
use sqlx::SqliteConnection;

const SELECT:&str="SELECT a.id,a.company_id,c.name AS company_name,a.adapter_type,a.adapter_code,a.region,a.auth_status,a.account_mask,a.login_identity,a.capability_scope,a.last_checked_at,a.expires_at,a.risk_message,a.created_at,a.updated_at FROM adapter_authorizations a LEFT JOIN companies c ON c.id=a.company_id WHERE a.company_id=? AND a.adapter_type=? AND a.adapter_code=?";
async fn read(
    c: &mut SqliteConnection,
    i: &UpsertAdapterAuthorizationInput,
) -> Result<Option<AdapterAuthorization>, String> {
    sqlx::query_as(SELECT)
        .bind(&i.company_id)
        .bind(&i.adapter_type)
        .bind(&i.adapter_code)
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())
}
fn definition(r: &AdapterAuthorization) -> Result<serde_json::Value, String> {
    let mut v = serde_json::to_value(r).map_err(|e| e.to_string())?;
    v.as_object_mut()
        .ok_or("授权原定义无效")?
        .remove("company_name");
    Ok(v)
}
fn field(v: &mut Option<String>) -> Result<(), String> {
    *v = v
        .take()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if v.as_ref()
        .is_some_and(|s| s.chars().count() > 500 || s.chars().any(char::is_control))
    {
        return Err("登记字段过长或包含控制字符".into());
    }
    Ok(())
}
pub(crate) async fn save(
    pool: &DbPool,
    mut i: UpsertAdapterAuthorizationInput,
    actor: &str,
) -> Result<AdapterAuthorization, String> {
    i.company_id = i.company_id.trim().into();
    i.adapter_type = i.adapter_type.trim().into();
    i.adapter_code = i.adapter_code.trim().into();
    if i.company_id.is_empty()
        || i.adapter_code.is_empty()
        || i.adapter_code.chars().count() > 128
        || i.adapter_code.chars().any(char::is_control)
        || !matches!(
            i.adapter_type.as_str(),
            "tax" | "bank" | "individual_tax" | "industrial_commercial" | "invoice_pool"
        )
    {
        return Err("授权企业、类型或渠道编码无效".into());
    }
    for v in [
        &mut i.region,
        &mut i.account_mask,
        &mut i.login_identity,
        &mut i.capability_scope,
        &mut i.expires_at,
        &mut i.risk_message,
    ] {
        field(v)?;
    }
    if i.account_mask
        .as_ref()
        .is_some_and(|s| !s.contains('*') || s.chars().count() > 128)
    {
        return Err("账号仅可填写脱敏掩码，如 ****1234".into());
    }
    if let Some(value) = &i.expires_at {
        use chrono::Datelike;
        let d = chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|_| "到期日期无效")?;
        if d.format("%Y-%m-%d").to_string() != *value || !(1900..=9999).contains(&d.year()) {
            return Err("到期日期无效".into());
        }
    }
    let status = i.auth_status.as_deref().unwrap_or("pending");
    if !matches!(
        status,
        "pending" | "configured" | "expired" | "disabled" | "authorized"
    ) {
        return Err("接口授权状态无效".into());
    }
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(&i.company_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if active != 1 {
        return Err("企业不存在、已停用或已删除".into());
    }
    let before = read(&mut tx, &i).await?;
    match (&before, &i.expected_original) {
        (None, None) => {}
        (Some(a), Some(b)) if definition(a)? == definition(b)? => {}
        _ => return Err("授权原定义已变化或缺失，请重新读取后核对".into()),
    }
    if status == "authorized"
        || before
            .as_ref()
            .is_some_and(|r| r.auth_status == "authorized")
    {
        return Err("已验证授权只读，须使用受控连接流程重新配置和验证".into());
    }
    if i.last_checked_at != before.as_ref().and_then(|r| r.last_checked_at.clone()) {
        return Err("验证时间只能由受控连接验证写入".into());
    }
    let seal = super::currency_revaluation_guard::Seal::capture(&mut tx, &i.company_id).await?;
    let now = chrono::Utc::now().to_rfc3339();
    let id = before
        .as_ref()
        .map(|r| r.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let wanted = AdapterAuthorization {
        id: id.clone(),
        company_id: i.company_id.clone(),
        company_name: sqlx::query_scalar("SELECT name FROM companies WHERE id=?")
            .bind(&i.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?,
        adapter_type: i.adapter_type.clone(),
        adapter_code: i.adapter_code.clone(),
        region: i.region.clone(),
        auth_status: status.into(),
        account_mask: i.account_mask.clone(),
        login_identity: i.login_identity.clone(),
        capability_scope: i.capability_scope.clone(),
        last_checked_at: i.last_checked_at.clone(),
        expires_at: i.expires_at.clone(),
        risk_message: i.risk_message.clone(),
        created_at: before
            .as_ref()
            .map(|r| r.created_at.clone())
            .unwrap_or_else(|| now.clone()),
        updated_at: now.clone(),
    };
    sqlx::query("INSERT INTO adapter_authorizations(id,company_id,adapter_type,adapter_code,region,auth_status,account_mask,login_identity,capability_scope,last_checked_at,expires_at,risk_message,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(company_id,adapter_type,adapter_code) DO UPDATE SET region=excluded.region,auth_status=excluded.auth_status,account_mask=excluded.account_mask,login_identity=excluded.login_identity,capability_scope=excluded.capability_scope,expires_at=excluded.expires_at,risk_message=excluded.risk_message,updated_at=excluded.updated_at")
        .bind(&id).bind(&i.company_id).bind(&i.adapter_type).bind(&i.adapter_code).bind(&i.region).bind(status).bind(&i.account_mask).bind(&i.login_identity).bind(&i.capability_scope).bind(&i.last_checked_at).bind(&i.expires_at).bind(&i.risk_message).bind(&wanted.created_at).bind(&now).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    let mut audit_before = before.clone();
    if let Some(row) = &mut audit_before {
        if row.account_mask.as_ref().is_some_and(|s| !s.contains('*')) {
            row.account_mask = None;
        }
    }
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'接口授权','维护接口授权元数据',?,'high','success',?,?)").bind(uuid::Uuid::new_v4().to_string()).bind(&i.company_id).bind(&id).bind(serde_json::to_string(&serde_json::json!({"before":audit_before,"after":wanted})).map_err(|e|e.to_string())?).bind(actor).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    let actual = read(&mut tx, &i).await?.ok_or("授权保存回读缺失")?;
    if definition(&actual)? != definition(&wanted)? {
        return Err("授权回读不一致，已回滚".into());
    }
    seal.verify(&mut tx).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(actual)
}
