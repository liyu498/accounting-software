use crate::commands::auth::authenticated_actor;
use crate::commands::period_guard::ensure_period_label_open_on_connection;
use crate::db::{CostCarryoverRecord, Database, UpdateCostCarryoverRecordInput};
use tauri::State;
fn opt(v: Option<&String>) -> Option<&str> {
    v.map(String::as_str)
        .map(str::trim)
        .filter(|x| !x.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;
    async fn fixture() -> (
        tauri::App<tauri::test::MockRuntime>,
        Database,
        std::path::PathBuf,
        String,
    ) {
        let path = std::env::temp_dir().join(format!("cost-review-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query(
            "INSERT INTO companies(id,code,name) VALUES ('c','C','测试'),('other','O','其他')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES ('p','c',2026,11,'2026-11-01','2026-11-30','open')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,level,parent_code,is_detail,is_enabled) VALUES ('c','INV','存货','asset','debit',1,NULL,1,1),('c','COGS','成本','expense','debit',1,NULL,1,1),('c','PARENT','父科目','expense','debit',1,NULL,1,1),('c','CHILD','子科目','expense','debit',2,'PARENT',1,1)").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO inventory_items(id,company_id,item_code,item_name,unit,inventory_subject,cost_subject) VALUES ('i','c','I','商品','箱','INV','COGS')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO inventory_warehouses(id,company_id,warehouse_code,warehouse_name) VALUES ('w','c','W','仓库')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO inventory_movements(id,company_id,period,movement_date,bill_no,movement_type,inventory_name,warehouse,unit,quantity,amount,inventory_item_id,warehouse_id,direction,unit_cost,status) VALUES ('out','c','2026-11','2026-11-02','OUT1','销售出库','商品','仓库','箱',1,0.29,'i','w','outbound',0.29,'已核验')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO cost_carryover_records(id,company_id,period,batch_no,carryover_date,valuation_method,source_bill_no,inventory_name,debit_subject,credit_subject,cost_amount,difference_amount,status,source_document) VALUES ('cb','c','2026-11','CB1','2026-11-02','移动加权','OUT1','商品','COGS','INV',0.29,0,'待确认','原登记')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO voucher_words(id,company_id,word_code,word_name,is_enabled) VALUES ('word','c','记','记',1)").execute(db.pool()).await.unwrap();
        let secret = uuid::Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO users(id,username,password_hash,real_name,role) VALUES ('u','cost-reviewer',?,'实际复核人','admin')").bind(bcrypt::hash(&secret,4).unwrap()).execute(db.pool()).await.unwrap();
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let token = crate::commands::auth::login(
            crate::commands::auth::LoginRequest {
                username: "cost-reviewer".into(),
                password: secret,
            },
            app.state::<Database>(),
        )
        .await
        .unwrap()
        .token
        .unwrap();
        (app, db, path, token)
    }
    fn input() -> serde_json::Value {
        serde_json::json!({"id":"cb","company_id":"c","batch_no":"CB1","carryover_date":"2026-11-02","valuation_method":"移动加权","source_bill_no":"OUT1","inventory_name":"商品","debit_subject":"COGS","credit_subject":"INV","cost_amount":0.29,"difference_amount":0,"status":"已核验","source_document":"实际依据"})
    }
    fn voucher() -> crate::db::CreateVoucherInput {
        serde_json::from_value(serde_json::json!({"company_id":"c","period_id":"p","voucher_word_id":"word","voucher_date":"2026-11-02","business_source_kind":"cost_carryover","business_source_id":"cb","entries":[{"account_code":"COGS","account_name":"成本","direction":"debit","amount":0.29},{"account_code":"INV","account_name":"存货","direction":"credit","amount":0.29}]})).unwrap()
    }
    #[tokio::test]
    async fn cost_review_rejects_invalid_cents_status_subjects_and_changed_locked_fields() {
        let (app, db, path, token) = fixture().await;
        for (key, value) in [
            ("difference_amount", serde_json::json!(0.001)),
            ("difference_amount", serde_json::json!(0.01)),
            ("debit_subject", serde_json::json!("PARENT")),
            ("credit_subject", serde_json::json!("COGS")),
            ("status", serde_json::json!("已生成凭证")),
            ("cost_amount", serde_json::json!(0.28)),
        ] {
            let mut i = input();
            i[key] = value;
            assert!(
                update_cost_carryover_record(
                    serde_json::from_value(i).unwrap(),
                    token.clone(),
                    app.state::<Database>()
                )
                .await
                .is_err(),
                "invalid review accepted: {key}"
            );
        }
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                "SELECT status FROM cost_carryover_records WHERE id='cb'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            "待确认"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "cost invalid review");
    }
    #[tokio::test]
    async fn stocktake_loss_adjustment_cannot_generate_another_cost_voucher() {
        let (app, db, path, token) = fixture().await;
        sqlx::query("UPDATE inventory_movements SET movement_type='盘亏出库'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            crate::commands::inventory_movements::create_cost_carryover_from_inventory_movement(
                "out".into(),
                "c".into(),
                token,
                app.state::<Database>()
            )
            .await
            .is_err(),
            "stocktake adjustment duplicated into cost carryover"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "stocktake cost exclusion");
    }
    #[tokio::test]
    async fn cost_review_rechecks_actual_outbound_amount_state_and_calendar_date() {
        let (app, db, path, token) = fixture().await;
        for sql in [
            "UPDATE inventory_movements SET amount=0.28",
            "UPDATE inventory_movements SET status='待确认'",
            "UPDATE cost_carryover_records SET carryover_date='2026-11-31'",
            "UPDATE cost_carryover_records SET source_bill_no='missing'",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
            assert!(
                update_cost_carryover_record(
                    serde_json::from_value(input()).unwrap(),
                    token.clone(),
                    app.state::<Database>()
                )
                .await
                .is_err(),
                "damaged source accepted: {sql}"
            );
            sqlx::query("UPDATE inventory_movements SET amount=0.29,status='已核验'")
                .execute(db.pool())
                .await
                .unwrap();
            sqlx::query("UPDATE cost_carryover_records SET carryover_date='2026-11-02',source_bill_no='OUT1'").execute(db.pool()).await.unwrap();
        }
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "cost source guards");
    }
    #[tokio::test]
    async fn cost_voucher_requires_review_rechecks_source_and_respects_reviewed_subjects() {
        let (app, db, path, token) = fixture().await;
        assert!(
            crate::commands::vouchers::create_voucher(
                voucher(),
                token.clone(),
                app.state::<Database>()
            )
            .await
            .is_err(),
            "unreviewed source accepted"
        );
        let saved = update_cost_carryover_record(
            serde_json::from_value(input()).unwrap(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert_eq!(saved.cost_amount, 0.29);
        sqlx::query("UPDATE inventory_movements SET amount=0.28")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            crate::commands::vouchers::create_voucher(
                voucher(),
                token.clone(),
                app.state::<Database>()
            )
            .await
            .is_err(),
            "stale cost accepted"
        );
        sqlx::query("UPDATE inventory_movements SET amount=0.29")
            .execute(db.pool())
            .await
            .unwrap();
        let mut wrong = voucher();
        wrong.entries[0].account_code = "CHILD".into();
        assert!(
            crate::commands::vouchers::create_voucher(
                wrong,
                token.clone(),
                app.state::<Database>()
            )
            .await
            .is_err(),
            "different reviewed subject accepted"
        );
        let created = crate::commands::vouchers::create_voucher(
            voucher(),
            token.clone(),
            app.state::<Database>(),
        )
        .await
        .unwrap();
        assert_eq!(created.voucher.status, "draft");
        assert_eq!(created.voucher.total_debit, 0.29);
        assert!(update_cost_carryover_record(
            serde_json::from_value(input()).unwrap(),
            token,
            app.state::<Database>()
        )
        .await
        .is_err());
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "cost voucher source");
    }
    #[tokio::test]
    async fn cost_review_closed_foreign_and_readback_failure_preserve_original_and_audit() {
        let (app, db, path, token) = fixture().await;
        sqlx::query("UPDATE accounting_periods SET status='closed'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(update_cost_carryover_record(
            serde_json::from_value(input()).unwrap(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        sqlx::query("UPDATE accounting_periods SET status='open'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut foreign = input();
        foreign["company_id"] = "other".into();
        assert!(update_cost_carryover_record(
            serde_json::from_value(foreign).unwrap(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        sqlx::query("CREATE TRIGGER damage_cost_review AFTER UPDATE ON cost_carryover_records BEGIN UPDATE cost_carryover_records SET difference_amount='bad' WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        assert!(update_cost_carryover_record(
            serde_json::from_value(input()).unwrap(),
            token.clone(),
            app.state::<Database>()
        )
        .await
        .is_err());
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                "SELECT status FROM cost_carryover_records WHERE id='cb'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            "待确认"
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM operation_audit_logs WHERE action='复核成本结转'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            0
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "cost review rollback");
    }
}

fn cents(value: f64) -> Result<i64, String> {
    let scaled = value * 100.0;
    if !value.is_finite()
        || value.abs() >= 100_000_000_000.0
        || (scaled - scaled.round()).abs() > f64::EPSILON * scaled.abs().max(1.0) * 8.0
    {
        return Err("成本与差异金额须有限、最多两位小数且小于一千亿元".into());
    }
    Ok(scaled.round() as i64)
}
fn validate_date(value: &str, period: &str) -> Result<(), String> {
    let parsed =
        chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|_| "结转日期无效")?;
    if value.len() != 10
        || parsed.format("%Y-%m-%d").to_string() != value
        || !value.starts_with(period)
        || period.len() != 7
        || period.starts_with("0000")
    {
        return Err("结转日期不属于当前账期".into());
    }
    Ok(())
}
fn subject_code(value: &str) -> Result<&str, String> {
    let code = value.split_whitespace().next().unwrap_or("");
    if code.is_empty()
        || !code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
    {
        return Err("科目须使用真实编码".into());
    }
    Ok(code)
}
async fn subject(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    value: &str,
) -> Result<String, String> {
    let code = subject_code(value)?;
    let found:i64=sqlx::query_scalar("SELECT COUNT(*) FROM account_codes a WHERE a.company_id=? AND a.code=? AND a.is_enabled=1 AND a.is_detail=1 AND NOT EXISTS(SELECT 1 FROM account_codes child WHERE child.company_id=a.company_id AND child.parent_code=a.code)")
        .bind(company).bind(code).fetch_one(&mut *connection).await.map_err(|e|e.to_string())?;
    if found != 1 {
        return Err("请选择本账套已启用的结构末级科目".into());
    }
    Ok(code.to_string())
}
async fn validate_source(
    connection: &mut sqlx::SqliteConnection,
    row: &CostCarryoverRecord,
) -> Result<(), String> {
    validate_date(&row.carryover_date, &row.period)?;
    if row.batch_no.trim().is_empty()
        || row.inventory_name.trim().is_empty()
        || cents(row.cost_amount)? <= 0
    {
        return Err("结转批次、存货或成本无效".into());
    }
    cents(row.difference_amount)?;
    let sources: Vec<crate::db::InventoryMovement> = sqlx::query_as(
        "SELECT * FROM inventory_movements WHERE company_id=? AND period=? AND bill_no=?",
    )
    .bind(&row.company_id)
    .bind(&row.period)
    .bind(&row.source_bill_no)
    .fetch_all(&mut *connection)
    .await
    .map_err(|e| e.to_string())?;
    if sources.len() != 1 {
        return Err("成本出库来源缺失或重复".into());
    }
    let source = &sources[0];
    super::inventory_movements::validate_stored_movement(source)?;
    if source.direction.as_deref() != Some("outbound")
        || !matches!(source.movement_type.as_str(), "销售出库" | "其他出库")
        || !matches!(source.status.as_str(), "已核验" | "已生成凭证")
        || source.movement_date != row.carryover_date
        || source.inventory_name != row.inventory_name
        || cents(source.amount)? != cents(row.cost_amount)?
        || row.valuation_method != "移动加权"
    {
        return Err("成本来源状态、日期或锁定金额不一致".into());
    }
    let owned:i64=sqlx::query_scalar("SELECT COUNT(*) FROM inventory_items i JOIN inventory_warehouses w ON w.company_id=i.company_id WHERE i.company_id=? AND i.id=? AND w.id=?")
        .bind(&row.company_id).bind(source.inventory_item_id.as_deref().unwrap_or("")).bind(source.warehouse_id.as_deref().unwrap_or("")).fetch_one(&mut *connection).await.map_err(|e|e.to_string())?;
    if owned != 1 {
        return Err("成本来源存货或仓库不属于当前账套".into());
    }
    Ok(())
}
pub(super) async fn validate_voucher_source(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    id: &str,
    period: &str,
    voucher_date: &str,
    entries: &[crate::db::CreateVoucherEntryInput],
) -> Result<(), String> {
    let row: CostCarryoverRecord =
        sqlx::query_as("SELECT * FROM cost_carryover_records WHERE company_id=? AND id=?")
            .bind(company)
            .bind(id)
            .fetch_optional(&mut *connection)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("成本来源不存在或不属于当前账套")?;
    if row.period != period
        || row.status != "已核验"
        || row.voucher_id.is_some()
        || row.voucher_no.is_some()
        || cents(row.difference_amount)? != 0
    {
        return Err("成本结转须在本期完成无差异核验且未关联凭证".into());
    }
    ensure_period_label_open_on_connection(connection, company, period, "生成成本结转凭证").await?;
    validate_source(connection, &row).await?;
    validate_date(voucher_date, period)?;
    let debit = subject(connection, company, &row.debit_subject).await?;
    let credit = subject(connection, company, &row.credit_subject).await?;
    if debit == credit || entries.is_empty() {
        return Err("成本结转借贷科目必须不同且分录不能为空".into());
    }
    let (mut debit_total, mut credit_total) = (0_i64, 0_i64);
    for entry in entries {
        let amount = cents(entry.amount)?;
        if amount <= 0 {
            return Err("成本来源凭证须使用正数金额".into());
        }
        match entry.direction.as_str() {
            "debit" if entry.account_code == debit => {
                debit_total = debit_total.checked_add(amount).ok_or("成本金额超出范围")?
            }
            "credit" if entry.account_code == credit => {
                credit_total = credit_total.checked_add(amount).ok_or("成本金额超出范围")?
            }
            _ => return Err("凭证分录必须使用已核验成本的借贷科目".into()),
        }
    }
    if debit_total != cents(row.cost_amount)? || credit_total != cents(row.cost_amount)? {
        return Err("凭证金额与已核验成本不一致".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn get_cost_carryover_records(
    company_id: String,
    period: String,
    db: State<'_, Database>,
) -> Result<Vec<CostCarryoverRecord>, String> {
    sqlx::query_as("SELECT * FROM cost_carryover_records WHERE company_id=? AND period=? ORDER BY carryover_date DESC, created_at DESC").bind(company_id).bind(period).fetch_all(db.pool()).await.map_err(|e|format!("查询成本结转记录失败: {e}"))
}
#[tauri::command]
pub async fn update_cost_carryover_record(
    input: UpdateCostCarryoverRecordInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<CostCarryoverRecord, String> {
    let i = input;
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    let mut transaction = db.pool().begin().await.map_err(|e| e.to_string())?;
    let current: CostCarryoverRecord =
        sqlx::query_as("SELECT * FROM cost_carryover_records WHERE id=? AND company_id=?")
            .bind(&i.id)
            .bind(&i.company_id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("未找到当前账套的成本结转记录")?;
    ensure_period_label_open_on_connection(
        &mut transaction,
        &i.company_id,
        &current.period,
        "修改成本结转记录",
    )
    .await?;
    if current.voucher_id.is_some()
        || current.voucher_no.is_some()
        || current.status == "已生成凭证"
    {
        return Err("成本结转已关联凭证，不能修改来源和科目".into());
    }
    validate_source(&mut transaction, &current).await?;
    if i.batch_no != current.batch_no
        || i.carryover_date != current.carryover_date
        || i.valuation_method != current.valuation_method
        || i.source_bill_no != current.source_bill_no
        || i.inventory_name != current.inventory_name
        || cents(i.cost_amount)? != cents(current.cost_amount)?
    {
        return Err("出库来源、计价方法和锁定成本不能修改".into());
    }
    let status = opt(i.status.as_ref()).unwrap_or("待确认");
    let difference = cents(i.difference_amount.unwrap_or(0.0))?;
    if !matches!(status, "待确认" | "已核验" | "异常") || (status == "已核验" && difference != 0)
    {
        return Err("仅无差异记录可标记为已核验".into());
    }
    let debit = subject(&mut transaction, &i.company_id, &i.debit_subject).await?;
    let credit = subject(&mut transaction, &i.company_id, &i.credit_subject).await?;
    if debit == credit {
        return Err("成本结转借贷科目必须不同".into());
    }
    let changed=sqlx::query("UPDATE cost_carryover_records SET debit_subject=?,credit_subject=?,difference_amount=?,status=?,source_document=?,updated_at=datetime('now') WHERE id=? AND company_id=? AND voucher_id IS NULL AND voucher_no IS NULL AND status IN ('待确认','已核验','异常')")
        .bind(&debit).bind(&credit).bind(difference as f64/100.0).bind(status).bind(opt(i.source_document.as_ref())).bind(&i.id).bind(&i.company_id).execute(&mut *transaction).await.map_err(|e|e.to_string())?;
    if changed.rows_affected() != 1 {
        return Err("成本结转状态已变化，请刷新后重试".into());
    }
    sqlx::query("INSERT INTO operation_audit_logs (id,company_id,module_name,action,object_ref,risk_level,result,detail,operator) VALUES (?,?,'存货核算','复核成本结转',?,'normal','success',?,?)")
        .bind(uuid::Uuid::new_v4().to_string()).bind(&i.company_id).bind(&current.batch_no).bind(format!("借方科目={debit}; 贷方科目={credit}; 差异金额={:.2}; 状态={status}",difference as f64/100.0)).bind(actor).execute(&mut *transaction).await.map_err(|e|e.to_string())?;
    let record = sqlx::query_as("SELECT * FROM cost_carryover_records WHERE id=? AND company_id=?")
        .bind(&i.id)
        .bind(&i.company_id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(|e| e.to_string())?;
    transaction.commit().await.map_err(|e| e.to_string())?;
    Ok(record)
}
