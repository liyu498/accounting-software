use crate::db::{
    AiProviderConfig, AutomationJob, CreateAutomationJobInput, DbPool,
    UpdateAutomationJobStatusInput, UpsertAiProviderConfigInput,
};
use serde::Serialize;
use sqlx::SqliteConnection;

pub(super) const JOB_SELECT: &str = "SELECT j.*,c.name AS company_name FROM automation_jobs j LEFT JOIN companies c ON c.id=j.company_id WHERE j.id=? AND j.company_id=?";
const CONFIG_SELECT: &str = "SELECT * FROM ai_provider_configs WHERE id=? AND company_id=?";
pub(super) fn validate_failure_category(value: Option<&str>) -> Result<(), String> {
    if value.is_some_and(|category| {
        ![
            "recognition_failed",
            "match_ambiguous",
            "voucher_number_conflict",
        ]
        .contains(&category)
    }) {
        return Err("AI失败分类无效".into());
    }
    Ok(())
}
pub(super) fn equal<T: Serialize>(actual: &T, expected: &T) -> Result<(), String> {
    if serde_json::to_value(actual).map_err(|e| e.to_string())?
        != serde_json::to_value(expected).map_err(|e| e.to_string())?
    {
        return Err("AI原始定义已发生变化，请刷新后重新复核".into());
    }
    Ok(())
}
pub(super) async fn current_job(
    connection: &mut SqliteConnection,
    id: &str,
    company: &str,
) -> Result<AutomationJob, String> {
    sqlx::query_as(JOB_SELECT)
        .bind(id)
        .bind(company)
        .fetch_optional(connection)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("任务不存在或不属于当前账套".into())
}
pub(super) async fn active_company(
    connection: &mut SqliteConnection,
    company: &str,
) -> Result<(), String> {
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM companies WHERE id=? AND is_active=1 AND is_deleted=0",
    )
    .bind(company)
    .fetch_one(connection)
    .await
    .map_err(|e| e.to_string())?;
    if count != 1 {
        return Err("账套不存在或已停用".into());
    }
    Ok(())
}
pub(super) async fn open_period(
    connection: &mut SqliteConnection,
    company: &str,
    period: Option<&str>,
) -> Result<(), String> {
    active_company(connection, company).await?;
    let period = period.ok_or("AI任务缺少明确账期，不能修改")?;
    super::personnel_validation::month(period)?;
    super::period_guard::ensure_period_label_open_on_connection(
        connection,
        company,
        period,
        "维护AI任务",
    )
    .await
}
pub(super) async fn suggestion(
    connection: &mut SqliteConnection,
    job: &AutomationJob,
) -> Result<(), String> {
    let amount = job.suggestion_amount.ok_or("建议金额缺失")?;
    if !amount.is_finite() || super::personnel_validation::amount_cents(amount.abs())? == 0 {
        return Err("建议金额须为非零有效金额，最多两位小数".into());
    }
    let debit = job.debit_subject.as_deref().ok_or("借方科目缺失")?;
    let credit = job.credit_subject.as_deref().ok_or("贷方科目缺失")?;
    if debit == credit {
        return Err("借贷科目不能相同".into());
    }
    for code in [debit, credit] {
        let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM account_codes a WHERE company_id=? AND code=? AND is_enabled=1 AND is_detail=1 AND NOT EXISTS(SELECT 1 FROM account_codes child WHERE child.company_id=a.company_id AND child.parent_code=a.code)").bind(&job.company_id).bind(code).fetch_one(&mut *connection).await.map_err(|e|e.to_string())?;
        if count != 1 {
            return Err("建议科目须为当前账套启用的真实末级编码，不能按名称猜配".into());
        }
    }
    Ok(())
}
async fn audit(
    connection: &mut SqliteConnection,
    company: &str,
    id: &str,
    action: &str,
    before: serde_json::Value,
    after: serde_json::Value,
    actor: &str,
) -> Result<(), String> {
    sqlx::query("INSERT INTO operation_audit_logs(id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES(?,?,'AI自动化',?,?,'high','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(company).bind(action).bind(id).bind(serde_json::json!({"before":before,"after":after}).to_string()).bind(actor).execute(connection).await.map_err(|e|e.to_string())?;
    Ok(())
}
pub(super) async fn create(
    pool: &DbPool,
    input: CreateAutomationJobInput,
    actor: &str,
) -> Result<AutomationJob, String> {
    validate_failure_category(input.failure_category.as_deref())?;
    if input.company_id.trim().is_empty()
        || input.job_type.trim().is_empty()
        || input.source_module.trim().is_empty()
    {
        return Err("账套、任务类型和来源不能为空".into());
    }
    let status = input
        .status
        .as_deref()
        .unwrap_or(if input.job_type == "voucher_suggestion" {
            "waiting_confirmation"
        } else {
            "queued"
        });
    if status
        != if input.job_type == "voucher_suggestion" {
            "waiting_confirmation"
        } else {
            "queued"
        }
        || input.confidence.is_some()
        || input.reviewer.is_some()
    {
        return Err("新任务不能伪造识别结果、置信度或人工复核状态".into());
    }
    let risk = input.risk_level.as_deref().unwrap_or("normal");
    if !["normal", "low", "medium", "high", "blocked"].contains(&risk) {
        return Err("风险状态无效".into());
    }
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    open_period(&mut tx, &input.company_id, input.period.as_deref()).await?;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO automation_jobs(id,company_id,period,job_type,source_module,source_id,source_file,suggestion_no,debit_subject,credit_subject,suggestion_amount,status,result_summary,risk_level,created_by,failure_category) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(&id).bind(&input.company_id).bind(&input.period).bind(&input.job_type).bind(&input.source_module).bind(&input.source_id).bind(&input.source_file).bind(&input.suggestion_no).bind(&input.debit_subject).bind(&input.credit_subject).bind(input.suggestion_amount).bind(status).bind(&input.result_summary).bind(risk).bind(actor).bind(&input.failure_category).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    let row = current_job(&mut tx, &id, &input.company_id).await?;
    if row.job_type == "voucher_suggestion" {
        suggestion(&mut tx, &row).await?;
    }
    let expected = AutomationJob {
        failure_category: input.failure_category,
        id: id.clone(),
        company_id: input.company_id.clone(),
        company_name: row.company_name.clone(),
        period: input.period,
        job_type: input.job_type,
        source_module: input.source_module,
        source_id: input.source_id,
        source_file: input.source_file,
        suggestion_no: input.suggestion_no,
        debit_subject: input.debit_subject,
        credit_subject: input.credit_subject,
        suggestion_amount: input.suggestion_amount,
        generated_voucher_id: None,
        generated_voucher_number: None,
        status: status.into(),
        confidence: None,
        result_summary: input.result_summary,
        risk_level: risk.into(),
        reviewer: None,
        created_by: Some(actor.into()),
        created_at: row.created_at.clone(),
        updated_at: row.updated_at.clone(),
    };
    equal(&row, &expected)?;
    audit(
        &mut tx,
        &row.company_id,
        &id,
        "登记AI任务",
        serde_json::Value::Null,
        serde_json::to_value(&row).map_err(|e| e.to_string())?,
        actor,
    )
    .await?;
    let verified = current_job(&mut tx, &id, &row.company_id).await?;
    equal(&verified, &expected)?;
    open_period(&mut tx, &row.company_id, row.period.as_deref()).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(verified)
}
pub(super) async fn review(
    pool: &DbPool,
    input: UpdateAutomationJobStatusInput,
    actor: &str,
) -> Result<AutomationJob, String> {
    validate_failure_category(input.failure_category.as_deref())?;
    let expected = input.expected_job.ok_or("缺少AI任务原始快照，请重新读取")?;
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let row = current_job(&mut tx, &input.id, &input.company_id).await?;
    equal(&row, &expected)?;
    open_period(&mut tx, &row.company_id, row.period.as_deref()).await?;
    if row.generated_voucher_id.is_some() || row.generated_voucher_number.is_some() {
        return Err("任务已关联凭证，不能重置复核状态".into());
    }
    if input.confidence.is_some() && input.confidence != row.confidence
        || input
            .risk_level
            .as_ref()
            .is_some_and(|risk| risk != &row.risk_level)
    {
        return Err("人工复核不能改写原识别置信度或降低原风险".into());
    }
    if ["high", "blocked"].contains(&row.risk_level.as_str()) && input.status != "failed" {
        return Err("高风险或阻断任务不能确认，请先核对来源".into());
    }
    let recognition = [
        "invoice_recognition",
        "document_ocr",
        "classification",
        "bank_statement_recognition",
        "receipt_recognition",
        "document_recognition",
        "payroll_recognition",
    ]
    .contains(&row.job_type.as_str());
    if row.job_type == "voucher_suggestion" {
        if row.status != "waiting_confirmation" || input.status != "confirmed" {
            return Err("凭证建议须从待复核状态人工确认，不能跳过复核或重置".into());
        }
        suggestion(&mut tx, &row).await?;
    } else if recognition {
        if row.status != "pending_review"
            || !["completed", "failed"].contains(&input.status.as_str())
        {
            return Err("识别结果尚未返回待复核状态，不能完成复核".into());
        }
        let run:super::automation::AiRecognitionRun=sqlx::query_as("SELECT * FROM ai_provider_runs WHERE job_id=? AND company_id=? ORDER BY rowid DESC LIMIT 1").bind(&row.id).bind(&row.company_id).fetch_optional(&mut *tx).await.map_err(|e|e.to_string())?.ok_or("没有可供复核的实际识别结果")?;
        if run.status != "pending_review" {
            return Err("最新执行结果不可复核".into());
        }
        equal(
            &serde_json::to_value(&run).map_err(|e| e.to_string())?,
            input
                .expected_run
                .as_ref()
                .ok_or("缺少已查看的原识别结果快照")?,
        )?;
        let payload = run.response_payload.as_deref().ok_or("没有原始识别结果")?;
        let parsed: serde_json::Value =
            serde_json::from_str(payload).map_err(|_| "原识别结果损坏")?;
        use sha2::{Digest, Sha256};
        if !parsed.is_object()
            || run.response_checksum.as_deref()
                != Some(&format!("{:x}", Sha256::digest(payload.as_bytes())))
            || parsed
                .get("summary")
                .and_then(|v| v.as_str())
                .map(str::trim)
                != row.result_summary.as_deref()
            || parsed.get("confidence").and_then(|v| v.as_f64()) != row.confidence
        {
            return Err("原识别结果与任务或校验值不一致".into());
        }
    } else if !["queued", "pending_review", "review", "waiting_confirmation"]
        .contains(&row.status.as_str())
        || !["completed", "failed"].contains(&input.status.as_str())
    {
        return Err("任务状态不允许此人工复核流转".into());
    }
    let failure_category = if input.status == "failed" {
        input.failure_category.or(row.failure_category.clone())
    } else {
        None
    };
    sqlx::query("UPDATE automation_jobs SET status=?,result_summary=COALESCE(?,result_summary),reviewer=?,failure_category=?,updated_at=datetime('now') WHERE id=? AND company_id=?").bind(&input.status).bind(&input.result_summary).bind(actor).bind(&failure_category).bind(&row.id).bind(&row.company_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    let saved = current_job(&mut tx, &row.id, &row.company_id).await?;
    let expected = AutomationJob {
        failure_category,
        status: input.status,
        result_summary: input.result_summary.or(row.result_summary.clone()),
        reviewer: Some(actor.into()),
        updated_at: saved.updated_at.clone(),
        ..row.clone()
    };
    equal(&saved, &expected)?;
    audit(
        &mut tx,
        &row.company_id,
        &row.id,
        "复核自动化任务",
        serde_json::to_value(&row).map_err(|e| e.to_string())?,
        serde_json::to_value(&saved).map_err(|e| e.to_string())?,
        actor,
    )
    .await?;
    let verified = current_job(&mut tx, &row.id, &row.company_id).await?;
    equal(&verified, &expected)?;
    open_period(&mut tx, &row.company_id, row.period.as_deref()).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(verified)
}
pub(super) async fn provider(
    pool: &DbPool,
    input: UpsertAiProviderConfigInput,
    actor: &str,
) -> Result<AiProviderConfig, String> {
    for value in [
        &input.company_id,
        &input.provider_name,
        &input.endpoint,
        &input.model,
        &input.credential_env,
    ] {
        if value.trim().is_empty() {
            return Err("识别服务配置字段不能为空".into());
        }
    }
    if input.provider_type != "generic_json"
        || !(5..=120).contains(&input.timeout_seconds)
        || !(1024..=20 * 1024 * 1024).contains(&input.max_file_bytes)
        || ![0, 1].contains(&input.is_enabled)
    {
        return Err("识别服务类型、超时、文件大小或启用状态无效".into());
    }
    super::automation::validate_ai_provider_endpoint(&input.endpoint)?;
    super::automation::validate_credential_env(&input.credential_env)?;
    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    active_company(&mut tx, &input.company_id).await?;
    let before: Option<AiProviderConfig> = if let Some(id) = &input.id {
        let current: AiProviderConfig = sqlx::query_as(CONFIG_SELECT)
            .bind(id)
            .bind(&input.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("识别服务不存在或归属改变")?;
        equal(
            &current,
            input
                .expected_config
                .as_ref()
                .ok_or("缺少识别服务原始快照")?,
        )?;
        Some(current)
    } else {
        None
    };
    let id = before
        .as_ref()
        .map(|v| v.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if before.is_some() {
        sqlx::query("UPDATE ai_provider_configs SET provider_name=?,endpoint=?,model=?,credential_env=?,timeout_seconds=?,max_file_bytes=?,is_enabled=?,updated_by=?,updated_at=datetime('now') WHERE id=? AND company_id=?").bind(input.provider_name.trim()).bind(input.endpoint.trim()).bind(input.model.trim()).bind(input.credential_env.trim()).bind(input.timeout_seconds).bind(input.max_file_bytes).bind(input.is_enabled).bind(actor).bind(&id).bind(&input.company_id).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    } else {
        sqlx::query("INSERT INTO ai_provider_configs(id,company_id,provider_name,provider_type,endpoint,model,credential_env,timeout_seconds,max_file_bytes,is_enabled,created_by,updated_by) VALUES(?,?,?,'generic_json',?,?,?,?,?,?,?,?)").bind(&id).bind(&input.company_id).bind(input.provider_name.trim()).bind(input.endpoint.trim()).bind(input.model.trim()).bind(input.credential_env.trim()).bind(input.timeout_seconds).bind(input.max_file_bytes).bind(input.is_enabled).bind(actor).bind(actor).execute(&mut *tx).await.map_err(|e|e.to_string())?;
    }
    let saved: AiProviderConfig = sqlx::query_as(CONFIG_SELECT)
        .bind(&id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    let expected = AiProviderConfig {
        id: id.clone(),
        company_id: input.company_id.clone(),
        provider_name: input.provider_name.trim().into(),
        provider_type: input.provider_type,
        endpoint: input.endpoint.trim().into(),
        model: input.model.trim().into(),
        credential_env: input.credential_env.trim().into(),
        timeout_seconds: input.timeout_seconds,
        max_file_bytes: input.max_file_bytes,
        is_enabled: input.is_enabled,
        created_by: before
            .as_ref()
            .map(|row| row.created_by.clone())
            .unwrap_or_else(|| actor.into()),
        updated_by: actor.into(),
        created_at: saved.created_at.clone(),
        updated_at: saved.updated_at.clone(),
    };
    equal(&saved, &expected)?;
    audit(
        &mut tx,
        &input.company_id,
        &id,
        "维护识别服务配置",
        serde_json::to_value(before).map_err(|e| e.to_string())?,
        serde_json::to_value(&saved).map_err(|e| e.to_string())?,
        actor,
    )
    .await?;
    let verified: AiProviderConfig = sqlx::query_as(CONFIG_SELECT)
        .bind(&id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    equal(&verified, &expected)?;
    active_company(&mut tx, &input.company_id).await?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(verified)
}
