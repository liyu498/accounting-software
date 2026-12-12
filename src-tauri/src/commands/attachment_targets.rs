use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, sqlx::FromRow)]
pub struct AttachmentTarget {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub period: Option<String>,
    pub status: String,
    pub can_associate: bool,
    pub readonly_reason: String,
    pub revision: String,
}

pub(super) fn resource(kind: &str) -> Result<&'static str, String> {
    Ok(match kind {
        "voucher" | "document" => "vouchers",
        "invoice" => "invoices",
        "bank_transaction" => "bank",
        "order" => "inventory",
        "tax_task" => "tax",
        "contract" => "settings",
        _ => return Err("不支持的附件实体类型".into()),
    })
}

fn table(kind: &str) -> Result<&'static str, String> {
    Ok(match kind {
        "voucher" => "vouchers",
        "invoice" => "invoices",
        "bank_transaction" => "bank_transactions",
        "document" => "document_records",
        "order" => "business_orders",
        "tax_task" => "tax_declaration_tasks",
        "contract" => "agency_service_contracts",
        _ => return Err("不支持的附件实体类型".into()),
    })
}

pub(super) async fn verify_owner(
    c: &mut SqliteConnection,
    company: &str,
    kind: &str,
    id: &str,
) -> Result<bool, String> {
    let table = table(kind)?;
    let owner: Option<String> =
        sqlx::query_scalar(&format!("SELECT company_id FROM {table} WHERE id=?"))
            .bind(id)
            .fetch_optional(c)
            .await
            .map_err(|e| e.to_string())?;
    match owner {
        Some(owner) if owner != company => Err("附件关联对象不属于当前账套".into()),
        Some(_) => Ok(true),
        None => Ok(false),
    }
}

pub(super) async fn read(
    c: &mut SqliteConnection,
    company: &str,
    kind: &str,
    id: &str,
) -> Result<AttachmentTarget, String> {
    let table = table(kind)?;
    // Only the fixed registry above supplies table names; values remain bound parameters.
    let (label, period, status, editable) = match kind {
        "voucher" => (
            "t.voucher_number", "(SELECT printf('%04d-%02d',p.period_year,p.period_month) FROM accounting_periods p WHERE p.id=t.period_id AND p.company_id=t.company_id)",
            "t.status", "COALESCE(t.is_deleted,0)=0 AND t.status='draft'",
        ),
        "invoice" => (
            "t.invoice_no", "(SELECT printf('%04d-%02d',p.period_year,p.period_month) FROM accounting_periods p WHERE p.id=t.period_id AND p.company_id=t.company_id)",
            "COALESCE(t.status,'')", "t.status='pending' AND t.voucher_id IS NULL",
        ),
        "bank_transaction" => ("t.serial_no", "t.period", "t.status", "t.voucher_id IS NULL AND t.status IN ('待处理','待确认','已匹配','异常')"),
        "document" => ("t.document_code", "t.period", "t.status", "t.voucher_id IS NULL AND t.status IN ('待审核','待确认','异常')"),
        "order" => ("t.order_no", "t.period", "t.status", "t.voucher_id IS NULL AND t.status IN ('待确认','处理中','异常')"),
        "tax_task" => ("t.form_name || ' / ' || t.tax_type", "t.period", "t.declaration_status", "t.declaration_status='draft' AND t.confirmed_at IS NULL AND t.receipt_no IS NULL"),
        "contract" => ("t.contract_no", "NULL", "t.status || ' / ' || t.archive_status", "t.status='active' AND t.archive_status IN ('pending','missing')"),
        _ => unreachable!(),
    };
    let sql = format!("SELECT {label}, {period}, {status}, COALESCE(({editable}),0) FROM {table} t WHERE t.id=? AND t.company_id=?");
    let (label, period, status, can_associate): (String, Option<String>, String, bool) =
        sqlx::query_as(&sql)
            .bind(id)
            .bind(company)
            .fetch_optional(&mut *c)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("附件关联对象不存在或不属于当前账套")?;
    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info(?) ORDER BY cid")
            .bind(table)
            .fetch_all(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let fields = columns
        .iter()
        .map(|name| {
            format!(
                "'{}',t.\"{}\"",
                name.replace('\'', "''"),
                name.replace('"', "\"\"")
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    let snapshot: String = sqlx::query_scalar(&format!(
        "SELECT json_object({fields}) FROM {table} t WHERE t.id=? AND t.company_id=?"
    ))
    .bind(id)
    .bind(company)
    .fetch_one(c)
    .await
    .map_err(|e| e.to_string())?;
    Ok(AttachmentTarget {
        id: id.into(),
        kind: kind.into(),
        label,
        period,
        status,
        can_associate,
        readonly_reason: if can_associate {
            String::new()
        } else {
            "对象已审核、已生成凭证、已确认或已归档，仅可查看附件".into()
        },
        revision: format!("{:x}", Sha256::digest(snapshot.as_bytes())),
    })
}

pub(super) async fn list(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
    kind: &str,
) -> Result<Vec<AttachmentTarget>, String> {
    let table = table(kind)?;
    let ids: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT id FROM {table} WHERE company_id=? ORDER BY id"
    ))
    .bind(company)
    .fetch_all(&mut *c)
    .await
    .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for id in ids {
        let row = read(c, company, kind, &id).await?;
        if row.period.as_deref() == Some(period) || kind == "contract" {
            result.push(row);
        }
    }
    Ok(result)
}

pub(super) fn editable(target: &AttachmentTarget, period: &str) -> Result<(), String> {
    if (target.kind != "contract" && target.period.as_deref() != Some(period))
        || !target.can_associate
    {
        return Err("附件对象账期不一致，或对象已锁定为只读".into());
    }
    Ok(())
}
