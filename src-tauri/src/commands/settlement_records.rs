use crate::commands::period_guard::ensure_period_label_open_on_connection;
use crate::db::{
    CreateSettlementRecordInput, Database, SettlementRecord, UpdateSettlementRecordInput,
};
use tauri::State;

fn optional_text(value: Option<&String>) -> Option<&str> {
    value
        .map(String::as_str)
        .map(str::trim)
        .filter(|item| !item.is_empty())
}

fn validate_settlement(
    settlement_type: &str,
    settlement_no: &str,
    settlement_date: &str,
    counterparty: &str,
    total_amount: f64,
    settled_amount: f64,
) -> Result<f64, String> {
    if !matches!(settlement_type, "receivable" | "payable") {
        return Err("核销类型必须为应收或应付".to_string());
    }
    if settlement_no.trim().is_empty()
        || settlement_date.trim().is_empty()
        || counterparty.trim().is_empty()
    {
        return Err(
            "核销编号、日期、往来单位不能为空，且核销金额必须介于零和应收应付金额之间".to_string(),
        );
    }
    let total = amount_cents(total_amount)?;
    let settled = amount_cents(settled_amount)?;
    if total <= 0 || settled > total {
        return Err("核销金额须介于零和单据总额之间，单据总额须大于零".into());
    }
    Ok((total - settled) as f64 / 100.0)
}

fn amount_cents(value: f64) -> Result<i64, String> {
    let scaled = value * 100.0;
    if !value.is_finite()
        || value < 0.0
        || value >= 100_000_000_000.0
        || (value != 0.0 && scaled.round() == 0.0)
        || (scaled - scaled.round()).abs() > f64::EPSILON * scaled.abs().max(1.0) * 8.0
    {
        return Err("核销金额必须有限、非负、最多两位小数且小于一千亿元".into());
    }
    Ok(scaled.round() as i64)
}
fn validate_date(date: &str, period: &str) -> Result<(), String> {
    let parsed =
        chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| "核销登记日期无效")?;
    if parsed.format("%Y-%m-%d").to_string() != date
        || parsed.format("%Y-%m").to_string() != period
        || period.starts_with("0000")
    {
        return Err("核销登记日期须为当前账期的有效日期".into());
    }
    Ok(())
}
fn derived_status(settled: f64, balance: f64) -> &'static str {
    if settled == 0.0 {
        "待核销"
    } else if balance == 0.0 {
        "已核销"
    } else {
        "部分核销"
    }
}

async fn read_records(
    company_id: &str,
    period: Option<&str>,
    settlement_type: &str,
    pool: &crate::db::DbPool,
) -> Result<Vec<SettlementRecord>, String> {
    if company_id.trim().is_empty() || !matches!(settlement_type, "receivable" | "payable") {
        return Err("账套或核销类型无效".into());
    }
    if let Some(label) = period {
        validate_date(&format!("{label}-01"), label)?;
    }
    sqlx::query_as("SELECT * FROM settlement_records WHERE company_id = ?1 AND (?2 IS NULL OR period = ?2) AND settlement_type = ?3 ORDER BY settlement_date DESC, created_at DESC, id")
        .bind(company_id).bind(period).bind(settlement_type).fetch_all(pool).await.map_err(|error| format!("查询核销台账失败: {error}"))
}

#[tauri::command]
pub async fn get_settlement_records(
    company_id: String,
    period: Option<String>,
    settlement_type: String,
    db: State<'_, Database>,
) -> Result<Vec<SettlementRecord>, String> {
    read_records(&company_id, period.as_deref(), &settlement_type, db.pool()).await
}

#[tauri::command]
pub async fn create_settlement_record(
    input: CreateSettlementRecordInput,
    db: State<'_, Database>,
) -> Result<SettlementRecord, String> {
    if input.company_id.trim().is_empty() || input.period.trim().is_empty() {
        return Err("账套和账期不能为空".to_string());
    }
    validate_date(&input.settlement_date, &input.period)?;
    let balance_amount = validate_settlement(
        &input.settlement_type,
        &input.settlement_no,
        &input.settlement_date,
        &input.counterparty,
        input.total_amount,
        input.settled_amount,
    )?;
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始核销登记失败: {e}"))?;
    ensure_period_label_open_on_connection(
        &mut tx,
        &input.company_id,
        &input.period,
        "新增核销记录",
    )
    .await?;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO settlement_records (id, company_id, period, settlement_type, settlement_no, settlement_date, counterparty, invoice_no, transaction_no, total_amount, settled_amount, balance_amount, settlement_method, owner, status, source_document) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(&id).bind(input.company_id.trim()).bind(input.period.trim()).bind(input.settlement_type.trim()).bind(input.settlement_no.trim()).bind(input.settlement_date.trim()).bind(input.counterparty.trim())
        .bind(optional_text(input.invoice_no.as_ref())).bind(optional_text(input.transaction_no.as_ref())).bind(input.total_amount).bind(input.settled_amount).bind(balance_amount)
        .bind(optional_text(input.settlement_method.as_ref()).unwrap_or("待人工核销")).bind(optional_text(input.owner.as_ref())).bind(derived_status(input.settled_amount,balance_amount)).bind(optional_text(input.source_document.as_ref()))
        .execute(&mut *tx).await.map_err(|error| format!("新增核销台账失败: {error}"))?;
    let row = sqlx::query_as("SELECT * FROM settlement_records WHERE id = ?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("查询新增核销台账失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交核销登记失败: {e}"))?;
    Ok(row)
}

#[tauri::command]
pub async fn update_settlement_record(
    input: UpdateSettlementRecordInput,
    db: State<'_, Database>,
) -> Result<SettlementRecord, String> {
    if input.id.trim().is_empty() {
        return Err("核销标识不能为空".to_string());
    }
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始核销修改失败: {e}"))?;
    let settlement: Option<(String, String)> = sqlx::query_as(
        "SELECT settlement_type, period FROM settlement_records WHERE id = ? AND company_id = ?",
    )
    .bind(&input.id)
    .bind(&input.company_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|error| format!("查询核销台账失败: {error}"))?;
    let (settlement_type, period) =
        settlement.ok_or_else(|| "未找到当前账套的核销记录".to_string())?;
    ensure_period_label_open_on_connection(&mut tx, &input.company_id, &period, "修改核销记录")
        .await?;
    validate_date(&input.settlement_date, &period)?;
    let balance_amount = validate_settlement(
        &settlement_type,
        &input.settlement_no,
        &input.settlement_date,
        &input.counterparty,
        input.total_amount,
        input.settled_amount,
    )?;
    let changed=sqlx::query("UPDATE settlement_records SET settlement_no = ?, settlement_date = ?, counterparty = ?, invoice_no = ?, transaction_no = ?, total_amount = ?, settled_amount = ?, balance_amount = ?, settlement_method = ?, owner = ?, status = ?, source_document = ?, updated_at = datetime('now') WHERE id = ? AND company_id = ?")
        .bind(input.settlement_no.trim()).bind(input.settlement_date.trim()).bind(input.counterparty.trim()).bind(optional_text(input.invoice_no.as_ref())).bind(optional_text(input.transaction_no.as_ref()))
        .bind(input.total_amount).bind(input.settled_amount).bind(balance_amount).bind(optional_text(input.settlement_method.as_ref()).unwrap_or("待人工核销")).bind(optional_text(input.owner.as_ref())).bind(derived_status(input.settled_amount,balance_amount)).bind(optional_text(input.source_document.as_ref()))
        .bind(&input.id).bind(&input.company_id).execute(&mut *tx).await.map_err(|error| format!("更新核销台账失败: {error}"))?;
    if changed.rows_affected() != 1 {
        return Err("未找到可修改的核销登记".into());
    }
    let row = sqlx::query_as("SELECT * FROM settlement_records WHERE id = ? AND company_id = ?")
        .bind(input.id)
        .bind(input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("查询更新核销台账失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交核销修改失败: {e}"))?;
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("settlement-layout-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query(
            "INSERT INTO companies(id,code,name) VALUES ('c1','C1','测试'),('c2','C2','其他')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES ('p1','c1',2026,11,'2026-11-01','2026-11-30','open'),('p0','c1',2026,10,'2026-10-01','2026-10-31','open')").execute(db.pool()).await.unwrap();
        (db, path)
    }
    fn value() -> serde_json::Value {
        serde_json::json!({"company_id":"c1","period":"2026-11","settlement_type":"receivable","settlement_no":"YS1","settlement_date":"2026-11-12","counterparty":"登记客户","invoice_no":"FP1","transaction_no":"LS1","total_amount":0.30,"settled_amount":0.29,"settlement_method":"人工登记","owner":"登记经办人","source_document":"原始合同","status":"未信任的客户端状态"})
    }
    #[tokio::test]
    async fn settlement_invalid_cents_dates_and_totals_never_write() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        for (key, bad) in [
            ("settled_amount", serde_json::json!(1e-20)),
            ("total_amount", serde_json::json!(0.301)),
            ("settled_amount", serde_json::json!(0.291)),
            ("settled_amount", serde_json::json!(0.31)),
            ("settlement_date", serde_json::json!("2026-11-31")),
            ("settlement_date", serde_json::json!("2026-10-12")),
        ] {
            let mut input = value();
            input[key] = bad;
            assert!(
                create_settlement_record(serde_json::from_value(input).unwrap(), state.clone())
                    .await
                    .is_err(),
                "invalid settlement accepted: {key}"
            );
        }
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM settlement_records")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "settlement inputs");
    }
    #[tokio::test]
    async fn settlement_preserves_exact_balance_sources_and_derived_status() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_settlement_record(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        assert_eq!(row.balance_amount, 0.01);
        assert_eq!(row.status, "部分核销");
        let mut updated = value();
        updated["id"] = row.id.clone().into();
        updated["settled_amount"] = serde_json::json!(0.3);
        let changed =
            update_settlement_record(serde_json::from_value(updated).unwrap(), state.clone())
                .await
                .unwrap();
        assert_eq!(changed.balance_amount, 0.0);
        assert_eq!(changed.status, "已核销");
        assert_eq!(changed.invoice_no.as_deref(), Some("FP1"));
        assert_eq!(changed.transaction_no.as_deref(), Some("LS1"));
        assert_eq!(changed.source_document.as_deref(), Some("原始合同"));
        let mut duplicate = value();
        duplicate["period"] = "2026-10".into();
        duplicate["settlement_date"] = "2026-10-12".into();
        assert!(create_settlement_record(
            serde_json::from_value(duplicate).unwrap(),
            state.clone()
        )
        .await
        .is_err());
        let mut other = value();
        other["settlement_type"] = "payable".into();
        assert!(
            create_settlement_record(serde_json::from_value(other).unwrap(), state.clone())
                .await
                .is_ok()
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "settlement values");
    }
    #[tokio::test]
    async fn settlement_closed_and_foreign_updates_keep_original_amounts() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_settlement_record(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        let mut changed = value();
        changed["id"] = row.id.clone().into();
        changed["company_id"] = "c2".into();
        assert!(update_settlement_record(
            serde_json::from_value(changed.clone()).unwrap(),
            state.clone()
        )
        .await
        .is_err());
        changed["company_id"] = "c1".into();
        sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            update_settlement_record(serde_json::from_value(changed).unwrap(), state.clone())
                .await
                .is_err()
        );
        let mut input = value();
        input["settlement_no"] = "YS2".into();
        assert!(
            create_settlement_record(serde_json::from_value(input).unwrap(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, f64>(
                "SELECT settled_amount FROM settlement_records WHERE id=?"
            )
            .bind(row.id)
            .fetch_one(db.pool())
            .await
            .unwrap(),
            0.29
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "settlement guards");
    }
    #[tokio::test]
    async fn settlement_failed_readback_rolls_back_new_and_updated_records() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_settlement_record(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER settlement_update_readback AFTER UPDATE ON settlement_records BEGIN DELETE FROM settlement_records WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let mut changed = value();
        changed["id"] = row.id.clone().into();
        changed["settled_amount"] = serde_json::json!(0.3);
        assert!(
            update_settlement_record(serde_json::from_value(changed).unwrap(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, f64>(
                "SELECT settled_amount FROM settlement_records WHERE id=?"
            )
            .bind(row.id)
            .fetch_one(db.pool())
            .await
            .unwrap(),
            0.29
        );
        sqlx::query("DROP TRIGGER settlement_update_readback")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER settlement_create_readback AFTER INSERT ON settlement_records BEGIN DELETE FROM settlement_records WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let mut new = value();
        new["settlement_no"] = "YS2".into();
        assert!(
            create_settlement_record(serde_json::from_value(new).unwrap(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM settlement_records")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            1
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "settlement rollback");
    }

    #[test]
    fn settlement_amounts_must_be_finite_before_persistence() {
        for (total, settled) in [
            (f64::INFINITY, 0.0),
            (100.0, f64::NAN),
            (100.0, f64::NEG_INFINITY),
        ] {
            assert!(
                validate_settlement("receivable", "R1", "2026-11-01", "客户", total, settled)
                    .is_err()
            );
        }
    }

    #[tokio::test]
    async fn aging_scope_reads_prior_and_current_periods_without_cross_company_or_type_leakage() {
        let dir = std::env::temp_dir().join(format!("aging-scope-{}", uuid::Uuid::new_v4()));
        let db = Database::new(dir.clone()).await.unwrap();
        for statement in [
            "INSERT INTO companies (id, code, name) VALUES ('c1', 'A1', '账龄验收'), ('c2', 'A2', '其他账套')",
            "INSERT INTO settlement_records (id, company_id, period, settlement_type, settlement_no, settlement_date, counterparty, total_amount, balance_amount) VALUES ('prior', 'c1', '2026-09', 'receivable', 'R1', '2026-09-01', '客户甲', 100, 100), ('current', 'c1', '2026-11', 'receivable', 'R2', '2026-11-01', '客户甲', 200, 200), ('payable', 'c1', '2026-11', 'payable', 'P1', '2026-11-01', '供应商甲', 300, 300), ('foreign', 'c2', '2026-11', 'receivable', 'R1', '2026-11-01', '其他客户', 400, 400)",
        ] { sqlx::query(statement).execute(db.pool()).await.unwrap(); }
        let all = read_records("c1", None, "receivable", db.pool())
            .await
            .unwrap();
        assert_eq!(
            all.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(),
            ["current", "prior"]
        );
        assert_eq!(
            read_records("c1", Some("2026-11"), "receivable", db.pool())
                .await
                .unwrap()
                .len(),
            1
        );
        assert!(read_records("c1", None, "invalid", db.pool())
            .await
            .is_err());
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&dir, "removes aging scope data");
    }
}
