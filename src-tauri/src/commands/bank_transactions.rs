use crate::commands::company_accounts::ensure_bank_account;
use crate::commands::period_guard::ensure_period_label_open_on_connection;
use crate::db::{
    BankTransaction, CreateBankTransactionInput, Database, UpdateBankTransactionInput,
};
use tauri::State;

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    #[tokio::test]
    async fn bank_identity_is_explicit_company_scoped_and_not_guessed_from_name() {
        let path = std::env::temp_dir().join(format!("bank-identity-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query(
            "INSERT INTO companies(id,code,name) VALUES ('c1','C1','测试'),('c2','C2','其他')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES ('p1','c1',2026,11,'2026-11-01','2026-11-30','open')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO account_codes(company_id,code,name,account_type,normal_balance,level,is_detail,is_enabled) VALUES ('c1','BANK-A','银行A','asset','debit',1,1,1),('c1','BANK-B','银行B','asset','debit',1,1,1)").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO company_accounts(id,company_id,account_name,account_number,subject_code,status) VALUES ('a1','c1','基本户','111','BANK-A','启用'),('a2','c1','基本户','222','BANK-B','启用'),('foreign','c2','基本户','333','BANK-A','启用'),('off','c1','停用户','444','BANK-A','停用')").execute(db.pool()).await.unwrap();
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let base = serde_json::json!({"company_id":"c1","period":"2026-11","account_name":"基本户","serial_no":"B1","transaction_date":"2026-11-12","income_amount":0.29,"expense_amount":0,"balance":0,"company_account_id":"foreign"});
        for id in ["foreign", "missing", "off", ""] {
            let mut value = base.clone();
            value["company_account_id"] = id.into();
            assert!(
                create_bank_transaction(serde_json::from_value(value).unwrap(), state.clone())
                    .await
                    .is_err(),
                "invalid bank reference accepted: {id}"
            );
        }
        let mut value = base.clone();
        value["company_account_id"] = "a2".into();
        let row = create_bank_transaction(serde_json::from_value(value).unwrap(), state.clone())
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(&row).unwrap()["company_account_id"],
            "a2"
        );
        // An account name is a display snapshot, not identity; mismatched names are rejected.
        let mut wrong = base.clone();
        wrong["company_account_id"] = "a1".into();
        wrong["account_name"] = "伪造户名".into();
        wrong["serial_no"] = "B2".into();
        assert!(
            create_bank_transaction(serde_json::from_value(wrong).unwrap(), state.clone())
                .await
                .is_err()
        );
        let mut changed = base.clone();
        changed["id"] = row.id.clone().into();
        changed["company_account_id"] = "a1".into();
        let updated = update_bank_transaction(
            serde_json::from_value(changed.clone()).unwrap(),
            state.clone(),
        )
        .await
        .unwrap();
        assert_eq!(
            serde_json::to_value(updated).unwrap()["company_account_id"],
            "a1"
        );
        sqlx::query("INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES ('word','c1','记','记')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,voucher_date) VALUES ('linked','c1','p1','word','记1','2026-11-12')").execute(db.pool()).await.unwrap();
        sqlx::query("UPDATE bank_transactions SET voucher_id='linked' WHERE id=?")
            .bind(&row.id)
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            update_bank_transaction(serde_json::from_value(changed).unwrap(), state.clone())
                .await
                .is_err()
        );
        let unchanged: String =
            sqlx::query_scalar("SELECT company_account_id FROM bank_transactions WHERE id=?")
                .bind(&row.id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(unchanged, "a1");
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "bank identity fixture");
    }
}

#[tauri::command]
pub async fn get_bank_transactions(
    company_id: String,
    period: String,
    db: State<'_, Database>,
) -> Result<Vec<BankTransaction>, String> {
    sqlx::query_as(
        "SELECT * FROM bank_transactions WHERE company_id = ? AND period = ? ORDER BY transaction_date DESC, created_at DESC",
    )
    .bind(company_id)
    .bind(period)
    .fetch_all(db.pool())
    .await
    .map_err(|error| format!("查询银行流水失败: {error}"))
}

#[tauri::command]
pub async fn create_bank_transaction(
    input: CreateBankTransactionInput,
    db: State<'_, Database>,
) -> Result<BankTransaction, String> {
    if input.period.trim().is_empty()
        || input.account_name.trim().is_empty()
        || input.serial_no.trim().is_empty()
        || input.transaction_date.trim().is_empty()
        || input.income_amount < 0.0
        || input.expense_amount < 0.0
        || (input.income_amount <= 0.0 && input.expense_amount <= 0.0)
        || (input.income_amount > 0.0 && input.expense_amount > 0.0)
    {
        return Err("流水信息不完整，且收入和支出必须二选一并大于零".to_string());
    }
    if let Some(balance) = input.balance {
        if balance < 0.0 {
            return Err("账户余额不能为负数".to_string());
        }
    }
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始流水登记失败: {e}"))?;
    ensure_period_label_open_on_connection(
        &mut tx,
        &input.company_id,
        &input.period,
        "新增银行流水",
    )
    .await?;
    let account_id = input
        .company_account_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| "请选择本账套的银行账户".to_string())?;
    ensure_bank_account(&mut tx, &input.company_id, account_id, &input.account_name).await?;

    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        r#"
        INSERT INTO bank_transactions (
            id, company_id, period, account_name, serial_no, transaction_date, counterparty, summary,
            income_amount, expense_amount, balance, receipt_status, company_account_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        "#,
    )
    .bind(&id)
    .bind(&input.company_id)
    .bind(input.period.trim())
    .bind(input.account_name.trim())
    .bind(input.serial_no.trim())
    .bind(input.transaction_date.trim())
    .bind(input.counterparty.as_deref().map(str::trim).filter(|value| !value.is_empty()))
    .bind(input.summary.as_deref().map(str::trim).filter(|value| !value.is_empty()))
    .bind(input.income_amount)
    .bind(input.expense_amount)
    .bind(input.balance)
    .bind(input.receipt_status.as_deref().unwrap_or("待上传"))
    .bind(account_id)
    .execute(&mut *tx)
    .await
    .map_err(|error| format!("新增银行流水失败: {error}"))?;

    let row = sqlx::query_as("SELECT * FROM bank_transactions WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("查询新增银行流水失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交流水登记失败: {e}"))?;
    Ok(row)
}

#[tauri::command]
pub async fn update_bank_transaction(
    input: UpdateBankTransactionInput,
    db: State<'_, Database>,
) -> Result<BankTransaction, String> {
    if input.id.trim().is_empty()
        || input.account_name.trim().is_empty()
        || input.serial_no.trim().is_empty()
        || input.transaction_date.trim().is_empty()
        || input.income_amount < 0.0
        || input.expense_amount < 0.0
        || (input.income_amount <= 0.0 && input.expense_amount <= 0.0)
        || (input.income_amount > 0.0 && input.expense_amount > 0.0)
    {
        return Err("流水信息不完整，且收入和支出必须二选一并大于零".to_string());
    }
    if input.balance.is_some_and(|balance| balance < 0.0) {
        return Err("账户余额不能为负数".to_string());
    }
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始流水修改失败: {e}"))?;
    let period: String =
        sqlx::query_scalar("SELECT period FROM bank_transactions WHERE id = ? AND company_id = ?")
            .bind(&input.id)
            .bind(&input.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| format!("查询银行流水账期失败: {error}"))?
            .ok_or_else(|| "未找到当前账套的银行流水".to_string())?;
    ensure_period_label_open_on_connection(&mut tx, &input.company_id, &period, "修改银行流水")
        .await?;
    let account_id = input
        .company_account_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| "请选择本账套的银行账户".to_string())?;
    ensure_bank_account(&mut tx, &input.company_id, account_id, &input.account_name).await?;
    let affected = sqlx::query(
        r#"
        UPDATE bank_transactions
        SET account_name = ?, serial_no = ?, transaction_date = ?, counterparty = ?, summary = ?,
            income_amount = ?, expense_amount = ?, balance = ?, receipt_status = ?, company_account_id = ?, updated_at = datetime('now')
        WHERE id = ? AND company_id = ? AND status != '已生成凭证' AND voucher_id IS NULL
        "#,
    )
    .bind(input.account_name.trim())
    .bind(input.serial_no.trim())
    .bind(input.transaction_date.trim())
    .bind(input.counterparty.as_deref().map(str::trim).filter(|value| !value.is_empty()))
    .bind(input.summary.as_deref().map(str::trim).filter(|value| !value.is_empty()))
    .bind(input.income_amount)
    .bind(input.expense_amount)
    .bind(input.balance)
    .bind(input.receipt_status.as_deref().unwrap_or("待上传"))
    .bind(account_id)
    .bind(&input.id)
    .bind(&input.company_id)
    .execute(&mut *tx)
    .await
    .map_err(|error| format!("更新银行流水失败: {error}"))?;
    if affected.rows_affected() == 0 {
        return Err("未找到可编辑的银行流水，已生成凭证的流水不可修改".to_string());
    }
    let row = sqlx::query_as("SELECT * FROM bank_transactions WHERE id = ? AND company_id = ?")
        .bind(&input.id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("查询更新银行流水失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交流水修改失败: {e}"))?;
    Ok(row)
}
