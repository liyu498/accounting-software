use crate::db::Database;
use serde::{Deserialize, Serialize};
use tauri::State;

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    async fn database() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("account-mapping-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query("INSERT INTO companies (id,code,name) VALUES ('c1','C1','账户测试'),('c2','C2','其他账套')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO account_codes (company_id,code,name,account_type,normal_balance,level,parent_code,is_detail,is_enabled) VALUES ('c1','1002','银行存款','asset','debit',1,NULL,0,1),('c1','BANK-A','基本户','asset','debit',2,'1002',1,1),('c1','BANK-B','一般户','asset','debit',2,'1002',1,1),('c1','OFF','停用明细','asset','debit',2,'1002',1,0),('c2','FOREIGN','他账套明细','asset','debit',1,NULL,1,1)").execute(db.pool()).await.unwrap();
        (db, path)
    }

    fn input(subject: &str, number: &str) -> CompanyAccountInput {
        CompanyAccountInput {
            company_id: "c1".into(),
            account_name: "同名基本户".into(),
            account_type: "银行账户".into(),
            bank_name: None,
            account_number: number.into(),
            subject_code: subject.into(),
            opening_balance: 0.0,
            attachment_note: None,
            status: "启用".into(),
        }
    }

    #[tokio::test]
    async fn account_mapping_requires_owned_enabled_structural_leaf_and_unique_mapping() {
        let (db, path) = database().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        for code in ["1002 银行存款", "1002", "FOREIGN", "OFF", "missing"] {
            assert!(
                create_company_account(input(code, code), state.clone())
                    .await
                    .is_err(),
                "invalid mapping accepted: {code}"
            );
        }
        // An incorrectly flagged parent is still not a structural leaf.
        sqlx::query("UPDATE account_codes SET is_detail=1 WHERE company_id='c1' AND code='1002'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            create_company_account(input("1002", "parent"), state.clone())
                .await
                .is_err()
        );
        let first = create_company_account(input("BANK-A", "A1"), state.clone())
            .await
            .unwrap();
        assert_eq!(first.subject_code, "BANK-A");
        assert!(
            create_company_account(input("BANK-A", "duplicate"), state.clone())
                .await
                .is_err()
        );
        let second = create_company_account(input("BANK-B", "A2"), state.clone())
            .await
            .unwrap();
        assert_ne!(first.id, second.id);
        assert_eq!(first.account_name, second.account_name);
        assert!(
            update_company_account(second.id.clone(), input("BANK-A", "A2"), state.clone())
                .await
                .is_err()
        );
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM company_accounts")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 2);
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "account mapping fixture");
    }

    #[tokio::test]
    async fn legacy_account_without_mapping_can_be_disabled_but_not_reenabled_unmapped() {
        let (db, path) = database().await;
        sqlx::query("INSERT INTO company_accounts(id,company_id,account_name,account_number,subject_code) VALUES ('legacy','c1','同名基本户','old','1002 银行存款')").execute(db.pool()).await.unwrap();
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let mut legacy = input("1002 银行存款", "old");
        legacy.status = "停用".into();
        let disabled = update_company_account("legacy".into(), legacy.clone(), state.clone())
            .await
            .unwrap();
        assert_eq!(disabled.status, "停用");
        sqlx::query("UPDATE company_accounts SET subject_code='' WHERE id='legacy'")
            .execute(db.pool())
            .await
            .unwrap();
        legacy.subject_code = "".into();
        assert!(
            update_company_account("legacy".into(), legacy.clone(), state.clone())
                .await
                .is_ok(),
            "a migrated unassigned account can still be disabled"
        );
        legacy.status = "启用".into();
        assert!(
            update_company_account("legacy".into(), legacy, state.clone())
                .await
                .is_err()
        );
        let fixed = update_company_account("legacy".into(), input("BANK-A", "old"), state.clone())
            .await
            .unwrap();
        assert_eq!(fixed.subject_code, "BANK-A");
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "legacy mapping fixture");
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct CompanyAccount {
    pub id: String,
    pub company_id: String,
    pub account_name: String,
    pub account_type: String,
    pub bank_name: Option<String>,
    pub account_number: String,
    pub subject_code: String,
    pub opening_balance: f64,
    pub attachment_note: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CompanyAccountInput {
    pub company_id: String,
    pub account_name: String,
    pub account_type: String,
    pub bank_name: Option<String>,
    pub account_number: String,
    pub subject_code: String,
    pub opening_balance: f64,
    pub attachment_note: Option<String>,
    pub status: String,
}

fn validate(input: &CompanyAccountInput) -> Result<(), String> {
    if input.account_name.trim().is_empty()
        || input.account_type.trim().is_empty()
        || input.account_number.trim().is_empty()
        || (input.subject_code.trim().is_empty() && input.status != "停用")
        || !input.opening_balance.is_finite()
        || !["银行账户", "现金账户", "第三方支付账户", "其他资金账户"]
            .contains(&input.account_type.as_str())
        || !["启用", "停用"].contains(&input.status.as_str())
    {
        return Err("账户名称、类型、账号、默认科目和状态必须有效".to_string());
    }
    Ok(())
}

pub(super) async fn ensure_subject(
    connection: &mut sqlx::SqliteConnection,
    company_id: &str,
    code: &str,
) -> Result<(), String> {
    let valid: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM account_codes a WHERE a.company_id=? AND a.code=? AND a.is_enabled=1 AND a.is_detail=1 AND NOT EXISTS(SELECT 1 FROM account_codes child WHERE child.company_id=a.company_id AND child.parent_code=a.code))")
        .bind(company_id).bind(code).fetch_one(connection).await.map_err(|e| format!("读取账户科目失败: {e}"))?;
    if !valid {
        return Err("请选择本账套已启用的明细科目，不能保存科目名称或上级科目".into());
    }
    Ok(())
}

async fn ensure_unique_subject(
    connection: &mut sqlx::SqliteConnection,
    company_id: &str,
    code: &str,
    except_id: &str,
) -> Result<(), String> {
    let duplicate: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM company_accounts WHERE company_id=? AND subject_code=? AND status='启用' AND id!=?)")
        .bind(company_id).bind(code).bind(except_id).fetch_one(connection).await.map_err(|e| format!("读取账户科目关联失败: {e}"))?;
    if duplicate {
        return Err("该明细科目已关联其他启用账户，请使用独立明细科目".into());
    }
    Ok(())
}

pub(super) async fn ensure_bank_account(
    connection: &mut sqlx::SqliteConnection,
    company_id: &str,
    account_id: &str,
    account_name: &str,
) -> Result<String, String> {
    let row: Option<(String,String,String,String)> = sqlx::query_as("SELECT account_name,subject_code,status,account_type FROM company_accounts WHERE id=? AND company_id=?")
        .bind(account_id).bind(company_id).fetch_optional(&mut *connection).await.map_err(|e| format!("读取银行账户失败: {e}"))?;
    let Some((name, code, status, kind)) = row else {
        return Err("请选择本账套的银行账户".into());
    };
    if status != "启用" || kind != "银行账户" {
        return Err("请选择已启用的银行账户".into());
    }
    if name != account_name.trim() {
        return Err("流水账户名称与所选账户不一致，请重新选择".into());
    }
    ensure_subject(connection, company_id, &code).await?;
    ensure_unique_subject(connection, company_id, &code, account_id).await?;
    Ok(code)
}

pub(super) async fn ensure_transfer_account(
    connection: &mut sqlx::SqliteConnection,
    company_id: &str,
    account_id: &str,
    snapshot_name: &str,
) -> Result<String, String> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT account_name,subject_code,status FROM company_accounts WHERE id=? AND company_id=?",
    )
    .bind(account_id)
    .bind(company_id)
    .fetch_optional(&mut *connection)
    .await
    .map_err(|e| format!("读取转账账户失败: {e}"))?;
    let Some((name, code, status)) = row else {
        return Err("请选择本账套的资金账户".into());
    };
    if status != "启用" || name != snapshot_name.trim() {
        return Err("转账账户已停用或名称与档案不一致，请重新选择".into());
    }
    ensure_subject(connection, company_id, &code).await?;
    ensure_unique_subject(connection, company_id, &code, account_id).await?;
    Ok(code)
}

async fn migrate_legacy_account(company_id: &str, db: &Database) -> Result<(), String> {
    let count: (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM company_accounts WHERE company_id = ?")
            .bind(company_id)
            .fetch_one(db.pool())
            .await
            .map_err(|error| format!("读取账户档案失败: {error}"))?;
    if count.0 > 0 {
        return Ok(());
    }
    let legacy: Option<(String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT name, bank_name, bank_account FROM companies WHERE id = ?")
            .bind(company_id)
            .fetch_optional(db.pool())
            .await
            .map_err(|error| format!("读取企业银行资料失败: {error}"))?;
    if let Some((company_name, bank_name, Some(account_number))) = legacy {
        if !account_number.trim().is_empty() {
            let id = uuid::Uuid::new_v4().to_string();
            sqlx::query("INSERT OR IGNORE INTO company_accounts (id, company_id, account_name, account_type, bank_name, account_number, subject_code, attachment_note) VALUES (?, ?, ?, '银行账户', ?, ?, '', '从企业基础资料迁移，待选择明细科目')")
                .bind(id).bind(company_id).bind(format!("{company_name}基本账户")).bind(bank_name).bind(account_number)
                .execute(db.pool()).await.map_err(|error| format!("迁移企业银行资料失败: {error}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn get_company_accounts(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<CompanyAccount>, String> {
    migrate_legacy_account(&company_id, &db).await?;
    sqlx::query_as(
        "SELECT * FROM company_accounts WHERE company_id = ? ORDER BY status, account_name",
    )
    .bind(company_id)
    .fetch_all(db.pool())
    .await
    .map_err(|error| format!("查询账户档案失败: {error}"))
}

#[tauri::command]
pub async fn create_company_account(
    input: CompanyAccountInput,
    db: State<'_, Database>,
) -> Result<CompanyAccount, String> {
    validate(&input)?;
    let id = uuid::Uuid::new_v4().to_string();
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始账户登记失败: {e}"))?;
    ensure_subject(&mut tx, &input.company_id, input.subject_code.trim()).await?;
    if input.status == "启用" {
        ensure_unique_subject(&mut tx, &input.company_id, input.subject_code.trim(), &id).await?;
    }
    sqlx::query("INSERT INTO company_accounts (id, company_id, account_name, account_type, bank_name, account_number, subject_code, opening_balance, attachment_note, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(&id).bind(&input.company_id).bind(input.account_name.trim()).bind(input.account_type.trim()).bind(input.bank_name.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.account_number.trim()).bind(input.subject_code.trim()).bind(input.opening_balance).bind(input.attachment_note.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.status.trim())
        .execute(&mut *tx).await.map_err(|error| format!("新增账户档案失败: {error}"))?;
    let record = sqlx::query_as("SELECT * FROM company_accounts WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("读取账户档案失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交账户登记失败: {e}"))?;
    Ok(record)
}

#[tauri::command]
pub async fn update_company_account(
    id: String,
    input: CompanyAccountInput,
    db: State<'_, Database>,
) -> Result<CompanyAccount, String> {
    validate(&input)?;
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始账户修改失败: {e}"))?;
    let old: Option<String> =
        sqlx::query_scalar("SELECT subject_code FROM company_accounts WHERE id=? AND company_id=?")
            .bind(&id)
            .bind(&input.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    let old = old.ok_or_else(|| "账户档案不存在或不属于当前账套".to_string())?;
    if old != input.subject_code.trim() {
        let linked: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM bank_transactions WHERE company_account_id=? UNION ALL SELECT 1 FROM account_transfers WHERE from_account_id=? OR to_account_id=?)",
        )
        .bind(&id)
        .bind(&id)
        .bind(&id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        if linked {
            return Err("账户已有来源流水或转账，不能改写历史科目关联".into());
        }
    }
    if input.status != "停用" || old != input.subject_code.trim() {
        ensure_subject(&mut tx, &input.company_id, input.subject_code.trim()).await?;
    }
    if input.status == "启用" {
        ensure_unique_subject(&mut tx, &input.company_id, input.subject_code.trim(), &id).await?;
    }
    let result = sqlx::query("UPDATE company_accounts SET account_name = ?, account_type = ?, bank_name = ?, account_number = ?, subject_code = ?, opening_balance = ?, attachment_note = ?, status = ?, updated_at = datetime('now') WHERE id = ? AND company_id = ?")
        .bind(input.account_name.trim()).bind(input.account_type.trim()).bind(input.bank_name.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.account_number.trim()).bind(input.subject_code.trim()).bind(input.opening_balance).bind(input.attachment_note.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.status.trim()).bind(&id).bind(&input.company_id)
        .execute(&mut *tx).await.map_err(|error| format!("更新账户档案失败: {error}"))?;
    if result.rows_affected() == 0 {
        return Err("账户档案不存在或不属于当前账套".to_string());
    }
    let record = sqlx::query_as("SELECT * FROM company_accounts WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("读取账户档案失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交账户修改失败: {e}"))?;
    Ok(record)
}

#[tauri::command]
pub async fn delete_company_account(
    id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let result = sqlx::query("DELETE FROM company_accounts WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(company_id)
        .execute(db.pool())
        .await
        .map_err(|error| format!("删除账户档案失败: {error}"))?;
    if result.rows_affected() == 0 {
        return Err("账户档案不存在或不属于当前账套".to_string());
    }
    Ok(())
}
