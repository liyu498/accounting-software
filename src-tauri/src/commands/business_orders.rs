use crate::commands::period_guard::ensure_period_label_open_on_connection;
use crate::db::{BusinessOrder, CreateBusinessOrderInput, Database, UpdateBusinessOrderInput};
use tauri::State;

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;
    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("orders-layout-{}", uuid::Uuid::new_v4()));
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
        serde_json::json!({"company_id":"c1","period":"2026-11","order_type":"purchase","order_no":"CG1","business_date":"2026-11-12","counterparty":"测试供应商","goods_name":"测试材料","amount":0.29,"fulfillment_status":"待入库","invoice_status":"待收票","settlement_status":"未付款","status":"处理中","source_document":"原始合同"})
    }
    #[tokio::test]
    async fn order_invalid_money_dates_and_stages_do_not_write() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        for (key, bad) in [
            ("amount", serde_json::json!(0.001)),
            ("business_date", serde_json::json!("2026-11-31")),
            ("business_date", serde_json::json!("2026-10-01")),
            ("fulfillment_status", serde_json::json!("已出库")),
            ("invoice_status", serde_json::json!("已开票")),
            ("settlement_status", serde_json::json!("已收款")),
        ] {
            let mut input = value();
            input[key] = bad;
            assert!(
                create_business_order(serde_json::from_value(input).unwrap(), state.clone())
                    .await
                    .is_err(),
                "invalid order accepted: {key}"
            );
        }
        for amount in [f64::NAN, f64::INFINITY, 0.0, -1.0, 100_000_000_000.0] {
            let mut input: CreateBusinessOrderInput = serde_json::from_value(value()).unwrap();
            input.amount = amount;
            assert!(create_business_order(input, state.clone()).await.is_err());
        }
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM business_orders")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "order inputs");
    }
    #[tokio::test]
    async fn order_unique_codes_and_actual_voucher_and_closed_period_locks() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_business_order(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        let mut duplicate = value();
        duplicate["period"] = "2026-10".into();
        duplicate["business_date"] = "2026-10-12".into();
        assert!(
            create_business_order(serde_json::from_value(duplicate).unwrap(), state.clone())
                .await
                .is_err(),
            "same type/code in another month accepted"
        );
        let mut changed = value();
        changed["id"] = row.id.clone().into();
        changed["company_id"] = "c2".into();
        assert!(update_business_order(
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
        assert!(update_business_order(
            serde_json::from_value(changed.clone()).unwrap(),
            state.clone()
        )
        .await
        .is_err());
        sqlx::query("UPDATE accounting_periods SET status='open' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES ('word','c1','记','记')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,voucher_date) VALUES ('linked','c1','p1','word','记1','2026-11-12')").execute(db.pool()).await.unwrap();
        sqlx::query("UPDATE business_orders SET voucher_id='linked',status='处理中' WHERE id=?")
            .bind(&row.id)
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            update_business_order(serde_json::from_value(changed).unwrap(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            get_business_orders("c1".into(), "2026-11".into(), "purchase".into(), state)
                .await
                .unwrap()
                .len(),
            1
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "order locks");
    }
    #[tokio::test]
    async fn order_source_rechecks_stored_calendar_and_exact_amount_in_posting_transaction() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_business_order(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        let mut tx = db.pool().begin().await.unwrap();
        assert!(
            validate_voucher_source(&mut tx, "c1", &row.id, "2026-11", 0.29)
                .await
                .is_ok()
        );
        assert!(
            validate_voucher_source(&mut tx, "c1", &row.id, "2026-11", 0.3)
                .await
                .is_err()
        );
        assert!(
            validate_voucher_source(&mut tx, "c2", &row.id, "2026-11", 0.29)
                .await
                .is_err()
        );
        assert!(
            validate_voucher_source(&mut tx, "c1", &row.id, "2026-10", 0.29)
                .await
                .is_err()
        );
        sqlx::query("UPDATE business_orders SET business_date='2026-11-31' WHERE id=?")
            .bind(&row.id)
            .execute(&mut *tx)
            .await
            .unwrap();
        assert!(
            validate_voucher_source(&mut tx, "c1", &row.id, "2026-11", 0.29)
                .await
                .is_err()
        );
        tx.rollback().await.unwrap();
        let mut completed = value();
        completed["id"] = row.id.into();
        completed["fulfillment_status"] = "已入库".into();
        completed["invoice_status"] = "已收票".into();
        completed["settlement_status"] = "已付款".into();
        completed["status"] = "未信任的客户端状态".into();
        let updated = update_business_order(serde_json::from_value(completed).unwrap(), state)
            .await
            .unwrap();
        assert_eq!(updated.status, "已完成");
        assert_eq!(updated.source_document.as_deref(), Some("原始合同"));
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "order source");
    }
    #[tokio::test]
    async fn order_write_readback_failure_rolls_back_all_fields() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_business_order(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER order_update_readback AFTER UPDATE ON business_orders BEGIN DELETE FROM business_orders WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let mut changed = value();
        changed["id"] = row.id.clone().into();
        changed["counterparty"] = "不应保存".into();
        assert!(
            update_business_order(serde_json::from_value(changed).unwrap(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT counterparty FROM business_orders WHERE id=?")
                .bind(&row.id)
                .fetch_one(db.pool())
                .await
                .unwrap(),
            "测试供应商"
        );
        sqlx::query("DROP TRIGGER order_update_readback")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER order_create_readback AFTER INSERT ON business_orders BEGIN DELETE FROM business_orders WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let mut new = value();
        new["order_no"] = "CG2".into();
        assert!(
            create_business_order(serde_json::from_value(new).unwrap(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM business_orders")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            1
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "order rollback");
    }
}

fn validate_order(
    order_type: &str,
    period: &str,
    order_no: &str,
    business_date: &str,
    counterparty: &str,
    goods_name: &str,
    amount: f64,
) -> Result<(), String> {
    if !matches!(order_type, "purchase" | "sales") {
        return Err("订单类型必须为采购或销售".to_string());
    }
    if order_no.trim().is_empty()
        || business_date.trim().is_empty()
        || counterparty.trim().is_empty()
        || goods_name.trim().is_empty()
    {
        return Err("订单编号、业务日期、往来单位、商品服务不能为空且金额必须大于零".to_string());
    }
    amount_cents(amount)?;
    let date = chrono::NaiveDate::parse_from_str(business_date, "%Y-%m-%d")
        .map_err(|_| "订单业务日期无效")?;
    if date.format("%Y-%m-%d").to_string() != business_date
        || date.format("%Y-%m").to_string() != period
        || period.starts_with("0000")
    {
        return Err("业务日期须为当前账期的有效日期".into());
    }
    Ok(())
}

fn amount_cents(amount: f64) -> Result<i64, String> {
    let scaled = amount * 100.0;
    if !amount.is_finite()
        || amount <= 0.0
        || amount >= 100_000_000_000.0
        || (scaled - scaled.round()).abs() > f64::EPSILON * scaled.abs().max(1.0) * 8.0
    {
        return Err("订单金额必须有限、大于零、最多两位小数且小于一千亿元".into());
    }
    Ok(scaled.round() as i64)
}
fn stages<'a>(
    kind: &str,
    fulfillment: Option<&'a String>,
    invoice: Option<&'a String>,
    settlement: Option<&'a String>,
) -> Result<(&'a str, &'a str, &'a str, &'static str), String> {
    let options = if kind == "purchase" {
        [
            ["待入库", "部分入库", "已入库"],
            ["待收票", "部分收票", "已收票"],
            ["未付款", "部分付款", "已付款"],
        ]
    } else {
        [
            ["待出库", "部分出库", "已出库"],
            ["待开票", "部分开票", "已开票"],
            ["未收款", "部分收款", "已收款"],
        ]
    };
    let fulfillment = optional_text(fulfillment).unwrap_or(options[0][0]);
    let invoice = optional_text(invoice).unwrap_or(options[1][0]);
    let settlement = optional_text(settlement).unwrap_or(options[2][0]);
    if !options[0].contains(&fulfillment)
        || !options[1].contains(&invoice)
        || !options[2].contains(&settlement)
    {
        return Err("订单履约、发票或结算登记状态无效".into());
    }
    Ok((
        fulfillment,
        invoice,
        settlement,
        if fulfillment == options[0][2] && invoice == options[1][2] && settlement == options[2][2] {
            "已完成"
        } else {
            "处理中"
        },
    ))
}

fn optional_text(value: Option<&String>) -> Option<&str> {
    value
        .map(String::as_str)
        .map(str::trim)
        .filter(|item| !item.is_empty())
}

#[tauri::command]
pub async fn get_business_orders(
    company_id: String,
    period: String,
    order_type: String,
    db: State<'_, Database>,
) -> Result<Vec<BusinessOrder>, String> {
    if !matches!(order_type.as_str(), "purchase" | "sales") {
        return Err("订单类型必须为采购或销售".to_string());
    }
    sqlx::query_as("SELECT * FROM business_orders WHERE company_id = ? AND period = ? AND order_type = ? ORDER BY business_date DESC, created_at DESC, id DESC")
        .bind(company_id)
        .bind(period)
        .bind(order_type)
        .fetch_all(db.pool())
        .await
        .map_err(|error| format!("查询业务订单失败: {error}"))
}

#[tauri::command]
pub async fn create_business_order(
    input: CreateBusinessOrderInput,
    db: State<'_, Database>,
) -> Result<BusinessOrder, String> {
    validate_order(
        &input.order_type,
        &input.period,
        &input.order_no,
        &input.business_date,
        &input.counterparty,
        &input.goods_name,
        input.amount,
    )?;
    if input.period.trim().is_empty() || input.company_id.trim().is_empty() {
        return Err("账套和账期不能为空".to_string());
    }
    let (fulfillment, invoice, settlement, status) = stages(
        &input.order_type,
        input.fulfillment_status.as_ref(),
        input.invoice_status.as_ref(),
        input.settlement_status.as_ref(),
    )?;
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始订单登记失败: {e}"))?;
    ensure_period_label_open_on_connection(
        &mut tx,
        &input.company_id,
        &input.period,
        "新增业务订单",
    )
    .await?;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO business_orders (id, company_id, period, order_type, order_no, business_date, counterparty, goods_name, amount, fulfillment_status, invoice_status, settlement_status, status, source_document) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(&id).bind(input.company_id.trim()).bind(input.period.trim()).bind(input.order_type.trim()).bind(input.order_no.trim()).bind(input.business_date.trim()).bind(input.counterparty.trim()).bind(input.goods_name.trim()).bind(input.amount)
        .bind(fulfillment).bind(invoice).bind(settlement).bind(status)
        .bind(optional_text(input.source_document.as_ref()))
        .execute(&mut *tx).await.map_err(|error| format!("新增业务订单失败: {error}"))?;
    let row = sqlx::query_as("SELECT * FROM business_orders WHERE id = ?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("查询新增业务订单失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交订单登记失败: {e}"))?;
    Ok(row)
}

#[tauri::command]
pub async fn update_business_order(
    input: UpdateBusinessOrderInput,
    db: State<'_, Database>,
) -> Result<BusinessOrder, String> {
    if input.id.trim().is_empty() {
        return Err("订单标识不能为空".to_string());
    }
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始订单修改失败: {e}"))?;
    let order: Option<(String, String)> = sqlx::query_as(
        "SELECT order_type, period FROM business_orders WHERE id = ? AND company_id = ?",
    )
    .bind(&input.id)
    .bind(&input.company_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|error| format!("查询业务订单失败: {error}"))?;
    let (order_type, period) = order.ok_or_else(|| "未找到当前账套的业务订单".to_string())?;
    ensure_period_label_open_on_connection(&mut tx, &input.company_id, &period, "修改业务订单")
        .await?;
    validate_order(
        &order_type,
        &period,
        &input.order_no,
        &input.business_date,
        &input.counterparty,
        &input.goods_name,
        input.amount,
    )?;
    let (fulfillment, invoice, settlement, status) = stages(
        &order_type,
        input.fulfillment_status.as_ref(),
        input.invoice_status.as_ref(),
        input.settlement_status.as_ref(),
    )?;
    let affected = sqlx::query("UPDATE business_orders SET order_no = ?, business_date = ?, counterparty = ?, goods_name = ?, amount = ?, fulfillment_status = ?, invoice_status = ?, settlement_status = ?, status = ?, source_document = ?, updated_at = datetime('now') WHERE id = ? AND company_id = ? AND voucher_id IS NULL AND status != '已生成凭证'")
        .bind(input.order_no.trim()).bind(input.business_date.trim()).bind(input.counterparty.trim()).bind(input.goods_name.trim()).bind(input.amount)
        .bind(fulfillment).bind(invoice).bind(settlement).bind(status)
        .bind(optional_text(input.source_document.as_ref()))
        .bind(&input.id).bind(&input.company_id).execute(&mut *tx).await.map_err(|error| format!("更新业务订单失败: {error}"))?;
    if affected.rows_affected() == 0 {
        return Err("未找到可编辑的业务订单，已生成凭证的订单不可修改".to_string());
    }
    let row = sqlx::query_as("SELECT * FROM business_orders WHERE id = ? AND company_id = ?")
        .bind(input.id)
        .bind(input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("查询更新业务订单失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交订单修改失败: {e}"))?;
    Ok(row)
}

pub(super) async fn validate_voucher_source(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    id: &str,
    period: &str,
    debit: f64,
) -> Result<(), String> {
    let row: BusinessOrder =
        sqlx::query_as("SELECT * FROM business_orders WHERE company_id=? AND id=?")
            .bind(company)
            .bind(id)
            .fetch_optional(&mut *connection)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("订单来源不存在或不属于当前账套")?;
    if row.period != period || row.voucher_id.is_some() || row.status == "已生成凭证" {
        return Err("订单来源账期不匹配或已关联凭证".into());
    }
    ensure_period_label_open_on_connection(connection, company, period, "生成订单凭证").await?;
    validate_order(
        &row.order_type,
        &row.period,
        &row.order_no,
        &row.business_date,
        &row.counterparty,
        &row.goods_name,
        row.amount,
    )?;
    if amount_cents(row.amount)? != amount_cents(debit)? {
        return Err("凭证金额与订单来源金额不一致".into());
    }
    Ok(())
}
