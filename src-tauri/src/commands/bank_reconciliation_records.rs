use crate::commands::period_guard::ensure_period_label_open_on_connection;
use crate::db::{
    BankReconciliationRecord, CreateBankReconciliationRecordInput, Database, DbPool,
    UpdateBankReconciliationRecordInput,
};
use chrono::NaiveDate;
use sqlx::SqliteConnection;
use tauri::State;

fn optional_text(value: Option<&String>) -> Option<&str> {
    value
        .map(String::as_str)
        .map(str::trim)
        .filter(|item| !item.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_non_finite_reconciliation_amounts() {
        for (bank, book) in [
            (f64::NAN, 0.0),
            (100.0, f64::INFINITY),
            (f64::INFINITY, 1.0),
        ] {
            assert!(validate("R1", "2026-11-10", "基本户", "B1", bank, book).is_err());
        }
    }

    fn fields() -> serde_json::Value {
        serde_json::json!({ "company_id": "c1", "period": "2026-11", "reconciliation_no": "RC-1", "reconciliation_date": "2026-11-10", "bank_transaction_id": "b1", "account_name": "基本户", "transaction_no": "B1", "bank_amount": 0.29, "book_amount": 0.28, "status": "待处理", "match_status": "待人工对账" })
    }
    fn input() -> CreateBankReconciliationRecordInput {
        serde_json::from_value(fields()).unwrap()
    }
    fn edit(id: &str) -> UpdateBankReconciliationRecordInput {
        let mut value = fields();
        value["id"] = id.into();
        serde_json::from_value(value).unwrap()
    }
    async fn fixture() -> (Database, std::path::PathBuf) {
        let dir =
            std::env::temp_dir().join(format!("bank-reconciliation-{}", uuid::Uuid::new_v4()));
        let db = Database::new(dir.clone()).await.unwrap();
        for statement in [
            "INSERT INTO companies (id, code, name) VALUES ('c1','C1','对账测试'),('c2','C2','其他账套')",
            "INSERT INTO accounting_periods (id,company_id,period_year,period_month,start_date,end_date,status) VALUES ('p1','c1',2026,11,'2026-11-01','2026-11-30','open'),('old','c1',2026,10,'2026-10-01','2026-10-31','closed'),('p2','c2',2026,11,'2026-11-01','2026-11-30','open')",
            "INSERT INTO bank_transactions (id,company_id,period,account_name,serial_no,transaction_date,income_amount,expense_amount) VALUES ('b1','c1','2026-11','基本户','B1','2026-11-10',0.29,0),('b2','c2','2026-11','基本户','B1','2026-11-10',0.29,0),('old-bank','c1','2026-10','基本户','B-OLD','2026-10-10',0.29,0)",
        ] { sqlx::query(statement).execute(db.pool()).await.unwrap(); }
        (db, dir)
    }

    #[test]
    fn reconciliation_values_are_valid_dates_and_exact_cents() {
        assert_eq!(
            validate("R", "2026-11-10", "A", "B", 0.29, 0.28).unwrap(),
            0.01
        );
        assert_eq!(
            validate("R", "2026-11-10", "A", "B", 0.28, 0.29).unwrap(),
            -0.01
        );
        for (date, bank, book) in [
            ("2026-02-30", 1.0, 1.0),
            ("wrong", 1.0, 1.0),
            ("2026-11-10", 0.291, 0.29),
            ("2026-11-10", 1e20, 1.0),
        ] {
            assert!(validate("R", date, "A", "B", bank, book).is_err());
        }
    }

    #[tokio::test]
    async fn reconciliation_writes_validate_source_identity_not_only_its_id() {
        let (db, dir) = fixture().await;
        for id in ["b2", "old-bank", "missing"] {
            let mut bad = input();
            bad.bank_transaction_id = Some(id.into());
            if id == "old-bank" {
                bad.transaction_no = "B-OLD".into();
            }
            assert!(
                create_record(db.pool(), bad).await.is_err(),
                "foreign or missing source {id} must be rejected"
            );
        }
        let mut bad = input();
        bad.account_name = "其他账户".into();
        assert!(create_record(db.pool(), bad).await.is_err());
        let mut bad = input();
        bad.transaction_no = "OTHER".into();
        assert!(create_record(db.pool(), bad).await.is_err());
        let mut bad = input();
        bad.bank_amount = 0.30;
        assert!(create_record(db.pool(), bad).await.is_err());
        sqlx::query("UPDATE bank_transactions SET expense_amount=0.01 WHERE id='b1'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            create_record(db.pool(), input()).await.is_err(),
            "dual-sided source must not be confirmed"
        );
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM bank_reconciliation_records")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 0);
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&dir, "removes reconciliation source fixture");
    }

    #[tokio::test]
    async fn reconciliation_completion_requires_matched_cents_and_period_dates() {
        let (db, dir) = fixture().await;
        let mut bad = input();
        bad.status = Some("已完成".into());
        bad.match_status = Some("已匹配".into());
        assert!(
            create_record(db.pool(), bad).await.is_err(),
            "a one-cent difference blocks completion"
        );
        let mut bad = input();
        bad.book_amount = 0.29;
        bad.status = Some("已完成".into());
        assert!(
            create_record(db.pool(), bad).await.is_err(),
            "equal amounts alone do not confirm a manual match"
        );
        for (status, conclusion) in [("未知状态", "待人工对账"), ("待处理", "未知结论")]
        {
            let mut bad = input();
            bad.status = Some(status.into());
            bad.match_status = Some(conclusion.into());
            assert!(create_record(db.pool(), bad).await.is_err());
        }
        let mut bad = input();
        bad.reconciliation_date = "2026-10-10".into();
        assert!(
            create_record(db.pool(), bad).await.is_err(),
            "date cannot be written into a different period"
        );
        let mut bad = input();
        bad.period = "2026-10".into();
        bad.reconciliation_date = "2026-10-10".into();
        bad.bank_transaction_id = None;
        assert!(
            create_record(db.pool(), bad).await.is_err(),
            "closed periods remain read only"
        );
        let mut valid = input();
        valid.book_amount = 0.29;
        valid.status = Some("已完成".into());
        valid.match_status = Some("已匹配".into());
        let row = create_record(db.pool(), valid).await.unwrap();
        assert_eq!(row.difference_amount, 0.0);
        assert_eq!(row.status, "已完成");
        let mut manual = input();
        manual.reconciliation_no = "RC-MANUAL".into();
        manual.bank_transaction_id = None;
        manual.book_amount = 0.29;
        manual.status = Some("已完成".into());
        manual.match_status = Some("已匹配".into());
        assert!(create_record(db.pool(), manual)
            .await
            .unwrap()
            .bank_transaction_id
            .is_none());
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(
            &dir,
            "removes reconciliation completion fixture",
        );
    }

    #[tokio::test]
    async fn reconciliation_updates_are_scoped_closed_and_rollback_readback_failure() {
        let (db, dir) = fixture().await;
        let row = create_record(db.pool(), input()).await.unwrap();
        let mut invalid_completion = edit(&row.id);
        invalid_completion.status = Some("已完成".into());
        invalid_completion.match_status = Some("已匹配".into());
        assert!(update_record(db.pool(), invalid_completion).await.is_err());
        sqlx::query("UPDATE bank_transactions SET income_amount=0.30 WHERE id='b1'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            update_record(db.pool(), edit(&row.id)).await.is_err(),
            "stale source snapshots must not overwrite a changed transaction"
        );
        sqlx::query("UPDATE bank_transactions SET income_amount=0.29 WHERE id='b1'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut changed = edit(&row.id);
        changed.book_amount = 0.30;
        let row = update_record(db.pool(), changed).await.unwrap();
        assert_eq!(row.period, "2026-11");
        assert_eq!(row.difference_amount, -0.01);
        let mut wrong_owner = edit(&row.id);
        wrong_owner.company_id = "c2".into();
        assert!(update_record(db.pool(), wrong_owner).await.is_err());
        let mut wrong_source = edit(&row.id);
        wrong_source.bank_transaction_id = Some("b2".into());
        assert!(update_record(db.pool(), wrong_source).await.is_err());
        sqlx::query("CREATE TRIGGER fail_reconciliation_readback AFTER UPDATE ON bank_reconciliation_records BEGIN DELETE FROM bank_reconciliation_records WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        assert!(update_record(db.pool(), edit(&row.id)).await.is_err());
        sqlx::query("DROP TRIGGER fail_reconciliation_readback")
            .execute(db.pool())
            .await
            .unwrap();
        let saved: (String, f64, f64) = sqlx::query_as("SELECT period,book_amount,difference_amount FROM bank_reconciliation_records WHERE id=?").bind(&row.id).fetch_one(db.pool()).await.unwrap();
        assert_eq!(saved, ("2026-11".into(), 0.30, -0.01));
        sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(update_record(db.pool(), edit(&row.id)).await.is_err());
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&dir, "removes reconciliation rollback fixture");
    }
}
fn validate(
    no: &str,
    date: &str,
    account: &str,
    transaction_no: &str,
    bank_amount: f64,
    book_amount: f64,
) -> Result<f64, String> {
    if no.trim().is_empty()
        || date.trim().is_empty()
        || account.trim().is_empty()
        || transaction_no.trim().is_empty()
        || !bank_amount.is_finite()
        || !book_amount.is_finite()
        || bank_amount < 0.0
        || book_amount < 0.0
    {
        return Err("对账编号、日期、账户、流水号不能为空，金额必须有限且不得小于零".to_string());
    }
    let parsed = NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d").map_err(|_| "对账日期无效")?;
    if parsed.format("%Y-%m-%d").to_string() != date.trim() {
        return Err("对账日期必须为完整日历日期".into());
    }
    Ok((money_cents(bank_amount)? - money_cents(book_amount)?) as f64 / 100.0)
}
fn money_cents(value: f64) -> Result<i64, String> {
    if !value.is_finite() || value < 0.0 || value >= 100_000_000_000.0 {
        return Err("对账金额必须有限、非负且小于一千亿元".into());
    }
    let scaled = value * 100.0;
    let rounded = scaled.round();
    let tolerance = f64::EPSILON * scaled.abs().max(1.0) * 2.0;
    if (scaled - rounded).abs() > tolerance {
        return Err("对账金额最多保留两位小数".into());
    }
    Ok(rounded as i64)
}

fn validate_metadata(
    period: &str,
    date: &str,
    status: Option<&String>,
    conclusion: Option<&String>,
    difference: f64,
) -> Result<(), String> {
    if !date.trim().starts_with(&format!("{}-", period.trim())) {
        return Err("对账日期不属于当前账期".into());
    }
    let status = optional_text(status).unwrap_or("待处理");
    let conclusion = optional_text(conclusion).unwrap_or("待人工对账");
    if !["待处理", "已完成", "异常"].contains(&status)
        || !["待人工对账", "已匹配", "未达账项", "金额不符"].contains(&conclusion)
    {
        return Err("对账状态或匹配结论无效".into());
    }
    if status == "已完成" && (difference != 0.0 || conclusion != "已匹配") {
        return Err("有差异或尚未匹配的记录不能设为已完成".into());
    }
    Ok(())
}

async fn validate_source(
    connection: &mut SqliteConnection,
    company: &str,
    period: &str,
    source_id: Option<&String>,
    account: &str,
    serial: &str,
    bank_amount: f64,
) -> Result<(), String> {
    let Some(id) = optional_text(source_id) else {
        return Ok(());
    };
    let source: Option<(String, String, f64, f64)> = sqlx::query_as(
        "SELECT account_name, serial_no, income_amount, expense_amount FROM bank_transactions WHERE id=? AND company_id=? AND period=?"
    ).bind(id).bind(company.trim()).bind(period.trim()).fetch_optional(connection).await.map_err(|error| format!("读取对账来源失败: {error}"))?;
    let Some((source_account, source_serial, income, expense)) = source else {
        return Err("来源流水不存在或不属于当前账套和账期".into());
    };
    let income = money_cents(income)?;
    let expense = money_cents(expense)?;
    if (income > 0) == (expense > 0) {
        return Err("来源流水收支方向无效".into());
    }
    if source_account != account.trim()
        || source_serial != serial.trim()
        || income + expense != money_cents(bank_amount)?
    {
        return Err("来源流水的账户、流水号或金额已变化，请重新选择并核对".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn get_bank_reconciliation_records(
    company_id: String,
    period: String,
    db: State<'_, Database>,
) -> Result<Vec<BankReconciliationRecord>, String> {
    sqlx::query_as("SELECT * FROM bank_reconciliation_records WHERE company_id = ? AND period = ? ORDER BY reconciliation_date DESC, created_at DESC").bind(company_id).bind(period).fetch_all(db.pool()).await.map_err(|error| format!("查询银行对账记录失败: {error}"))
}
#[tauri::command]
pub async fn create_bank_reconciliation_record(
    input: CreateBankReconciliationRecordInput,
    db: State<'_, Database>,
) -> Result<BankReconciliationRecord, String> {
    create_record(db.pool(), input).await
}

async fn create_record(
    pool: &DbPool,
    input: CreateBankReconciliationRecordInput,
) -> Result<BankReconciliationRecord, String> {
    if input.company_id.trim().is_empty() || input.period.trim().is_empty() {
        return Err("账套和账期不能为空".to_string());
    }
    let difference_amount = validate(
        &input.reconciliation_no,
        &input.reconciliation_date,
        &input.account_name,
        &input.transaction_no,
        input.bank_amount,
        input.book_amount,
    )?;
    validate_metadata(
        &input.period,
        &input.reconciliation_date,
        input.status.as_ref(),
        input.match_status.as_ref(),
        difference_amount,
    )?;
    let mut connection = pool
        .begin()
        .await
        .map_err(|error| format!("启动银行对账事务失败: {error}"))?;
    ensure_period_label_open_on_connection(
        &mut connection,
        &input.company_id,
        &input.period,
        "新增银行对账记录",
    )
    .await?;
    validate_source(
        &mut connection,
        &input.company_id,
        &input.period,
        input.bank_transaction_id.as_ref(),
        &input.account_name,
        &input.transaction_no,
        input.bank_amount,
    )
    .await?;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO bank_reconciliation_records (id, company_id, period, reconciliation_no, reconciliation_date, bank_transaction_id, account_name, transaction_no, summary, bank_amount, book_amount, difference_amount, voucher_no, match_status, owner, status, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(&id).bind(input.company_id.trim()).bind(input.period.trim()).bind(input.reconciliation_no.trim()).bind(input.reconciliation_date.trim()).bind(optional_text(input.bank_transaction_id.as_ref())).bind(input.account_name.trim()).bind(input.transaction_no.trim()).bind(optional_text(input.summary.as_ref())).bind(input.bank_amount).bind(input.book_amount).bind(difference_amount).bind(optional_text(input.voucher_no.as_ref())).bind(optional_text(input.match_status.as_ref()).unwrap_or("待人工对账")).bind(optional_text(input.owner.as_ref())).bind(optional_text(input.status.as_ref()).unwrap_or("待处理")).bind(optional_text(input.note.as_ref())).execute(&mut *connection).await.map_err(|error| format!("新增银行对账记录失败: {error}"))?;
    let saved =
        sqlx::query_as("SELECT * FROM bank_reconciliation_records WHERE id = ? AND company_id = ?")
            .bind(id)
            .bind(&input.company_id)
            .fetch_one(&mut *connection)
            .await
            .map_err(|error| format!("查询新增银行对账记录失败: {error}"))?;
    connection
        .commit()
        .await
        .map_err(|error| format!("提交银行对账事务失败: {error}"))?;
    Ok(saved)
}

#[tauri::command]
pub async fn update_bank_reconciliation_record(
    input: UpdateBankReconciliationRecordInput,
    db: State<'_, Database>,
) -> Result<BankReconciliationRecord, String> {
    update_record(db.pool(), input).await
}

async fn update_record(
    pool: &DbPool,
    input: UpdateBankReconciliationRecordInput,
) -> Result<BankReconciliationRecord, String> {
    if input.id.trim().is_empty() {
        return Err("对账标识不能为空".to_string());
    }
    let difference_amount = validate(
        &input.reconciliation_no,
        &input.reconciliation_date,
        &input.account_name,
        &input.transaction_no,
        input.bank_amount,
        input.book_amount,
    )?;
    let mut connection = pool
        .begin()
        .await
        .map_err(|error| format!("启动银行对账事务失败: {error}"))?;
    let period: String = sqlx::query_scalar(
        "SELECT period FROM bank_reconciliation_records WHERE id = ? AND company_id = ?",
    )
    .bind(&input.id)
    .bind(&input.company_id)
    .fetch_optional(&mut *connection)
    .await
    .map_err(|error| format!("查询银行对账记录账期失败: {error}"))?
    .ok_or_else(|| "未找到当前账套的银行对账记录".to_string())?;
    validate_metadata(
        &period,
        &input.reconciliation_date,
        input.status.as_ref(),
        input.match_status.as_ref(),
        difference_amount,
    )?;
    ensure_period_label_open_on_connection(
        &mut connection,
        &input.company_id,
        &period,
        "修改银行对账记录",
    )
    .await?;
    validate_source(
        &mut connection,
        &input.company_id,
        &period,
        input.bank_transaction_id.as_ref(),
        &input.account_name,
        &input.transaction_no,
        input.bank_amount,
    )
    .await?;
    let affected=sqlx::query("UPDATE bank_reconciliation_records SET reconciliation_no=?, reconciliation_date=?, bank_transaction_id=?, account_name=?, transaction_no=?, summary=?, bank_amount=?, book_amount=?, difference_amount=?, voucher_no=?, match_status=?, owner=?, status=?, note=?, updated_at=datetime('now') WHERE id=? AND company_id=?").bind(input.reconciliation_no.trim()).bind(input.reconciliation_date.trim()).bind(optional_text(input.bank_transaction_id.as_ref())).bind(input.account_name.trim()).bind(input.transaction_no.trim()).bind(optional_text(input.summary.as_ref())).bind(input.bank_amount).bind(input.book_amount).bind(difference_amount).bind(optional_text(input.voucher_no.as_ref())).bind(optional_text(input.match_status.as_ref()).unwrap_or("待人工对账")).bind(optional_text(input.owner.as_ref())).bind(optional_text(input.status.as_ref()).unwrap_or("待处理")).bind(optional_text(input.note.as_ref())).bind(&input.id).bind(&input.company_id).execute(&mut *connection).await.map_err(|error|format!("更新银行对账记录失败: {error}"))?;
    if affected.rows_affected() == 0 {
        return Err("未找到当前账套的银行对账记录".to_string());
    }
    let saved =
        sqlx::query_as("SELECT * FROM bank_reconciliation_records WHERE id=? AND company_id=?")
            .bind(input.id)
            .bind(input.company_id)
            .fetch_one(&mut *connection)
            .await
            .map_err(|error| format!("查询更新银行对账记录失败: {error}"))?;
    connection
        .commit()
        .await
        .map_err(|error| format!("提交银行对账事务失败: {error}"))?;
    Ok(saved)
}
