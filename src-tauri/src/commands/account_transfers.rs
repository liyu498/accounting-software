use crate::commands::company_accounts::{ensure_subject, ensure_transfer_account};
use crate::commands::period_guard::ensure_period_label_open_on_connection;
use crate::db::{
    AccountTransfer, CreateAccountTransferInput, Database, UpdateAccountTransferInput,
};
use tauri::State;

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("transfer-ui-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query(
            "INSERT INTO companies(id,code,name) VALUES ('c1','C1','测试'),('c2','C2','其他')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES ('p1','c1',2026,11,'2026-11-01','2026-11-30','open')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,level,is_detail,is_enabled) VALUES ('c1','FROM','转出明细','asset','debit',1,1,1),('c1','TO','转入明细','asset','debit',1,1,1),('c1','FEE','手续费','expense','debit',1,1,1),('c1','OFF','停用科目','asset','debit',1,1,0)").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO company_accounts(id,company_id,account_name,account_number,subject_code,status) VALUES ('a0','c1','同名账户','TEST-0','FROM','启用'),('a1','c1','同名账户','TEST-1','TO','启用'),('foreign','c2','同名账户','TEST-2','TO','启用'),('off','c1','停用户','TEST-3','OFF','停用')").execute(db.pool()).await.unwrap();
        (db, path)
    }
    fn value() -> serde_json::Value {
        serde_json::json!({"company_id":"c1","period":"2026-11","transfer_date":"2026-11-12","from_account":"同名账户","to_account":"同名账户","from_account_id":"a0","to_account_id":"a1","fee_subject_code":"FEE","amount":0.29,"fee":0.01,"serial_no":"ZZ1"})
    }
    #[tokio::test]
    async fn transfer_identity_distinguishes_same_name_accounts_and_records_fee_subject() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_account_transfer(serde_json::from_value(value()).unwrap(), state)
            .await
            .expect("different IDs with the same name are valid");
        let row = serde_json::to_value(row).unwrap();
        assert_eq!(row["from_account_id"], "a0");
        assert_eq!(row["to_account_id"], "a1");
        assert_eq!(row["fee_subject_code"], "FEE");
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "transfer identity");
    }
    #[tokio::test]
    async fn transfer_validation_rejects_bad_money_dates_and_references_without_writing() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        for (key, changed) in [
            ("amount", serde_json::json!(0.001)),
            ("amount", serde_json::json!(0)),
            ("fee", serde_json::json!(-1)),
            ("fee", serde_json::json!(0.001)),
            ("transfer_date", serde_json::json!("2026-11-31")),
            ("transfer_date", serde_json::json!("2026-10-01")),
            ("from_account_id", serde_json::json!("foreign")),
            ("from_account_id", serde_json::json!("off")),
            ("from_account_id", serde_json::json!("a1")),
            ("from_account_id", serde_json::Value::Null),
            ("fee_subject_code", serde_json::json!("OFF")),
        ] {
            let mut input = value();
            input[key] = changed;
            assert!(
                create_account_transfer(serde_json::from_value(input).unwrap(), state.clone())
                    .await
                    .is_err(),
                "invalid field accepted: {key}"
            );
        }
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM account_transfers")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "transfer validation");
    }

    #[tokio::test]
    async fn transfer_updates_preserve_closed_foreign_linked_and_failed_readback_records() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_account_transfer(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        let mut changed = value();
        changed["id"] = row.id.clone().into();
        changed["fee"] = serde_json::json!(0.02);
        sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(update_account_transfer(
            serde_json::from_value(changed.clone()).unwrap(),
            state.clone()
        )
        .await
        .is_err());
        sqlx::query("UPDATE accounting_periods SET status='open' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut foreign = changed.clone();
        foreign["company_id"] = "c2".into();
        assert!(
            update_account_transfer(serde_json::from_value(foreign).unwrap(), state.clone())
                .await
                .is_err()
        );
        sqlx::query("INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES ('word','c1','记','记')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,voucher_date) VALUES ('linked','c1','p1','word','记1','2026-11-12')").execute(db.pool()).await.unwrap();
        sqlx::query("UPDATE account_transfers SET voucher_id='linked',status='待确认' WHERE id=?")
            .bind(&row.id)
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            update_account_transfer(
                serde_json::from_value(changed.clone()).unwrap(),
                state.clone()
            )
            .await
            .is_err(),
            "actual voucher ID locks the record independently of status"
        );
        sqlx::query("UPDATE account_transfers SET voucher_id=NULL WHERE id=?")
            .bind(&row.id)
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER transfer_failed_readback AFTER UPDATE ON account_transfers BEGIN DELETE FROM account_transfers WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        assert!(
            update_account_transfer(serde_json::from_value(changed).unwrap(), state.clone())
                .await
                .is_err()
        );
        let old: (f64, f64, String, String) = sqlx::query_as(
            "SELECT amount,fee,from_account_id,to_account_id FROM account_transfers WHERE id=?",
        )
        .bind(&row.id)
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(old, (0.29, 0.01, "a0".into(), "a1".into()));
        sqlx::query("DROP TRIGGER transfer_failed_readback")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER transfer_create_readback AFTER INSERT ON account_transfers BEGIN DELETE FROM account_transfers WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        assert!(
            create_account_transfer(serde_json::from_value(value()).unwrap(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM account_transfers")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            1
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "transfer rollback");
    }

    #[tokio::test]
    async fn transfer_voucher_source_requires_live_mapping_and_prevents_historical_remapping() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_account_transfer(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        for bad in [f64::NAN, f64::INFINITY, -1.0, 100_000_000_000.0] {
            let mut input: CreateAccountTransferInput = serde_json::from_value(value()).unwrap();
            input.amount = bad;
            assert!(create_account_transfer(input, state.clone()).await.is_err());
        }
        let mut connection = db.pool().acquire().await.unwrap();
        assert!(
            validate_voucher_source(&mut connection, "c1", &row.id, "2026-11", 0.3)
                .await
                .is_ok()
        );
        assert!(
            validate_voucher_source(&mut connection, "c1", &row.id, "2026-11", 0.31)
                .await
                .is_err()
        );
        assert!(
            validate_voucher_source(&mut connection, "c2", &row.id, "2026-11", 0.3)
                .await
                .is_err()
        );
        sqlx::query("UPDATE account_transfers SET from_account_id=NULL WHERE id=?")
            .bind(&row.id)
            .execute(&mut *connection)
            .await
            .unwrap();
        assert!(
            validate_voucher_source(&mut connection, "c1", &row.id, "2026-11", 0.3)
                .await
                .is_err(),
            "legacy text cannot be parsed into an account"
        );
        sqlx::query("UPDATE account_transfers SET from_account_id='a0' WHERE id=?")
            .bind(&row.id)
            .execute(&mut *connection)
            .await
            .unwrap();
        sqlx::query("UPDATE company_accounts SET status='停用' WHERE id='a0'")
            .execute(&mut *connection)
            .await
            .unwrap();
        assert!(
            validate_voucher_source(&mut connection, "c1", &row.id, "2026-11", 0.3)
                .await
                .is_err()
        );
        sqlx::query("UPDATE company_accounts SET status='启用' WHERE id='a0'")
            .execute(&mut *connection)
            .await
            .unwrap();
        drop(connection);
        sqlx::query("INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,level,is_detail,is_enabled) VALUES ('c1','NEW','新明细','asset','debit',1,1,1)").execute(db.pool()).await.unwrap();
        let new_mapping = serde_json::json!({"company_id":"c1","account_name":"同名账户","account_type":"银行账户","account_number":"TEST-0","subject_code":"NEW","opening_balance":0,"status":"启用"});
        assert!(crate::commands::company_accounts::update_company_account(
            "a0".into(),
            serde_json::from_value(new_mapping).unwrap(),
            state.clone()
        )
        .await
        .unwrap_err()
        .contains("历史科目关联"));
        assert_eq!(
            sqlx::query_scalar::<_, String>(
                "SELECT subject_code FROM company_accounts WHERE id='a0'"
            )
            .fetch_one(db.pool())
            .await
            .unwrap(),
            "FROM"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "transfer source mapping");
    }
}

#[tauri::command]
pub async fn get_account_transfers(
    company_id: String,
    period: String,
    db: State<'_, Database>,
) -> Result<Vec<AccountTransfer>, String> {
    sqlx::query_as("SELECT * FROM account_transfers WHERE company_id = ? AND period = ? ORDER BY transfer_date DESC, created_at DESC").bind(company_id).bind(period).fetch_all(db.pool()).await.map_err(|error| format!("查询账户转账失败: {error}"))
}

#[tauri::command]
pub async fn create_account_transfer(
    input: CreateAccountTransferInput,
    db: State<'_, Database>,
) -> Result<AccountTransfer, String> {
    let fee = input.fee.unwrap_or(0.0);
    validate_fields(&input.transfer_date, &input.period, input.amount, fee)?;
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始转账登记失败: {e}"))?;
    ensure_period_label_open_on_connection(
        &mut tx,
        &input.company_id,
        &input.period,
        "新增账户转账",
    )
    .await?;
    validate_accounts(
        &mut tx,
        &input.company_id,
        input.from_account_id.as_deref(),
        input.to_account_id.as_deref(),
        &input.from_account,
        &input.to_account,
        fee,
        input.fee_subject_code.as_deref(),
    )
    .await?;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO account_transfers (id, company_id, period, transfer_date, from_account, to_account, amount, fee, serial_no,from_account_id,to_account_id,fee_subject_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(&id).bind(&input.company_id).bind(&input.period).bind(&input.transfer_date).bind(input.from_account.trim()).bind(input.to_account.trim()).bind(input.amount).bind(fee).bind(input.serial_no.as_deref()).bind(input.from_account_id.as_deref()).bind(input.to_account_id.as_deref()).bind(if fee>0.0 {input.fee_subject_code.as_deref()} else {None}).execute(&mut *tx).await.map_err(|error| format!("新增账户转账失败: {error}"))?;
    let row = sqlx::query_as("SELECT * FROM account_transfers WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("查询新增账户转账失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交转账失败: {e}"))?;
    Ok(row)
}

#[tauri::command]
pub async fn update_account_transfer(
    input: UpdateAccountTransferInput,
    db: State<'_, Database>,
) -> Result<AccountTransfer, String> {
    let fee = input.fee.unwrap_or(0.0);
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始转账修改失败: {e}"))?;
    let period: String =
        sqlx::query_scalar("SELECT period FROM account_transfers WHERE id = ? AND company_id = ?")
            .bind(&input.id)
            .bind(&input.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| format!("查询账户转账账期失败: {error}"))?
            .ok_or_else(|| "未找到当前账套的账户转账".to_string())?;
    validate_fields(&input.transfer_date, &period, input.amount, fee)?;
    ensure_period_label_open_on_connection(&mut tx, &input.company_id, &period, "修改账户转账")
        .await?;
    validate_accounts(
        &mut tx,
        &input.company_id,
        input.from_account_id.as_deref(),
        input.to_account_id.as_deref(),
        &input.from_account,
        &input.to_account,
        fee,
        input.fee_subject_code.as_deref(),
    )
    .await?;
    let affected = sqlx::query("UPDATE account_transfers SET transfer_date = ?, from_account = ?, to_account = ?, amount = ?, fee = ?, serial_no = ?,from_account_id=?,to_account_id=?,fee_subject_code=?, updated_at = datetime('now') WHERE id = ? AND company_id = ? AND status != '已生成凭证' AND voucher_id IS NULL")
        .bind(&input.transfer_date).bind(input.from_account.trim()).bind(input.to_account.trim()).bind(input.amount).bind(fee).bind(input.serial_no.as_deref()).bind(input.from_account_id.as_deref()).bind(input.to_account_id.as_deref()).bind(if fee>0.0 {input.fee_subject_code.as_deref()} else {None}).bind(&input.id).bind(&input.company_id)
        .execute(&mut *tx).await.map_err(|error| format!("更新账户转账失败: {error}"))?;
    if affected.rows_affected() == 0 {
        return Err("未找到可编辑的账户转账，已生成凭证的记录不可修改".to_string());
    }
    let row = sqlx::query_as("SELECT * FROM account_transfers WHERE id = ? AND company_id = ?")
        .bind(&input.id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("查询更新账户转账失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交转账修改失败: {e}"))?;
    Ok(row)
}

fn amount_cents(value: f64) -> Result<i64, String> {
    let scaled = value * 100.0;
    if !value.is_finite()
        || value < 0.0
        || value >= 100_000_000_000.0
        || (scaled - scaled.round()).abs() > f64::EPSILON * scaled.abs().max(1.0) * 8.0
    {
        return Err("金额必须有限、非负、最多两位小数且小于一千亿元".into());
    }
    Ok(scaled.round() as i64)
}

pub(super) async fn validate_voucher_source(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    source_id: &str,
    period: &str,
    debit: f64,
) -> Result<(), String> {
    let row: AccountTransfer =
        sqlx::query_as("SELECT * FROM account_transfers WHERE id=? AND company_id=?")
            .bind(source_id)
            .bind(company)
            .fetch_optional(&mut *connection)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("转账来源不存在或不属于当前账套")?;
    if row.period != period || row.voucher_id.is_some() || row.status == "已生成凭证" {
        return Err("转账来源账期不匹配或已关联凭证".into());
    }
    validate_fields(&row.transfer_date, &row.period, row.amount, row.fee)?;
    ensure_period_label_open_on_connection(connection, company, period, "生成转账凭证").await?;
    validate_accounts(
        connection,
        company,
        row.from_account_id.as_deref(),
        row.to_account_id.as_deref(),
        &row.from_account,
        &row.to_account,
        row.fee,
        row.fee_subject_code.as_deref(),
    )
    .await?;
    if amount_cents(row.amount)? + amount_cents(row.fee)? != amount_cents(debit)? {
        return Err("凭证金额与转账来源金额不一致".into());
    }
    Ok(())
}
fn validate_fields(date: &str, period: &str, amount: f64, fee: f64) -> Result<(), String> {
    let parsed = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|_| "转账日期无效")?;
    if parsed.format("%Y-%m-%d").to_string() != date
        || parsed.format("%Y-%m").to_string() != period
        || !period.chars().next().is_some_and(|c| c.is_ascii_digit())
        || period.starts_with("0000")
    {
        return Err("转账日期须属于当前账期".into());
    }
    let amount = amount_cents(amount)?;
    let fee = amount_cents(fee)?;
    if amount <= 0 || amount + fee >= 10_000_000_000_000 {
        return Err("转账金额必须为正且转出合计小于一千亿元".into());
    }
    Ok(())
}
#[allow(clippy::too_many_arguments)]
async fn validate_accounts(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    from_id: Option<&str>,
    to_id: Option<&str>,
    from_name: &str,
    to_name: &str,
    fee: f64,
    fee_code: Option<&str>,
) -> Result<(), String> {
    let from = from_id.filter(|s| !s.is_empty()).ok_or("请选择转出账户")?;
    let to = to_id.filter(|s| !s.is_empty()).ok_or("请选择转入账户")?;
    if from == to {
        return Err("转出和转入账户必须不同".into());
    }
    let from_code = ensure_transfer_account(connection, company, from, from_name).await?;
    let to_code = ensure_transfer_account(connection, company, to, to_name).await?;
    if from_code == to_code {
        return Err("转出和转入账户须关联独立科目".into());
    }
    if fee > 0.0 {
        ensure_subject(connection, company, fee_code.unwrap_or("")).await?;
    }
    Ok(())
}
