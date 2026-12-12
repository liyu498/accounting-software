use crate::db::Database;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct AssetCategory {
    pub id: String,
    pub company_id: String,
    pub code: String,
    pub name: String,
    pub useful_life_months: i32,
    pub residual_rate: f64,
    pub depreciation_method: String,
    pub asset_account: String,
    pub accumulated_depreciation_account: String,
    pub expense_account: Option<String>,
    pub is_enabled: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AssetCategoryInput {
    pub company_id: String,
    pub code: String,
    pub name: String,
    pub useful_life_months: i32,
    pub residual_rate: f64,
    pub depreciation_method: String,
    pub asset_account: String,
    pub accumulated_depreciation_account: String,
    pub expense_account: Option<String>,
    pub is_enabled: Option<i32>,
}

fn validate(input: &AssetCategoryInput) -> Result<(), String> {
    if input.code.trim().is_empty()
        || input.name.trim().is_empty()
        || input.useful_life_months <= 0
        || !(0.0..=1.0).contains(&input.residual_rate)
        || input.asset_account.trim().is_empty()
        || input.accumulated_depreciation_account.trim().is_empty()
        || !["平均年限法", "工作量法", "双倍余额递减法", "年数总和法"]
            .contains(&input.depreciation_method.as_str())
        || ![0, 1].contains(&input.is_enabled.unwrap_or(1))
    {
        return Err("资产类别编码、名称、折旧年限、残值率和默认科目必须有效".to_string());
    }
    Ok(())
}

async fn validate_subjects(
    connection: &mut sqlx::SqliteConnection,
    input: &AssetCategoryInput,
    old: Option<&AssetCategory>,
) -> Result<(), String> {
    for (value, previous) in [
        (
            Some(input.asset_account.as_str()),
            old.map(|row| row.asset_account.as_str()),
        ),
        (
            Some(input.accumulated_depreciation_account.as_str()),
            old.map(|row| row.accumulated_depreciation_account.as_str()),
        ),
        (
            input.expense_account.as_deref(),
            old.and_then(|row| row.expense_account.as_deref()),
        ),
    ] {
        let code = value.unwrap_or("").split_whitespace().next().unwrap_or("");
        if code.is_empty() {
            continue;
        }
        if input.is_enabled == Some(0)
            && previous.is_some_and(|old| old.split_whitespace().next() == Some(code))
        {
            continue;
        }
        let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM account_codes account WHERE account.company_id=? AND account.code=? AND account.is_enabled=1 AND account.is_detail=1 AND NOT EXISTS(SELECT 1 FROM account_codes child WHERE child.company_id=account.company_id AND child.parent_code=account.code))").bind(&input.company_id).bind(code).fetch_one(&mut *connection).await.map_err(|e|e.to_string())?;
        if !valid {
            return Err(format!("科目 {code} 不是当前账套已启用末级科目"));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn get_asset_categories(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<AssetCategory>, String> {
    sqlx::query_as("SELECT * FROM asset_categories WHERE company_id = ? ORDER BY code, name")
        .bind(company_id)
        .fetch_all(db.pool())
        .await
        .map_err(|error| format!("查询资产类别失败: {error}"))
}

#[tauri::command]
pub async fn create_asset_category(
    input: AssetCategoryInput,
    db: State<'_, Database>,
) -> Result<AssetCategory, String> {
    validate(&input)?;
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    validate_subjects(&mut tx, &input, None).await?;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO asset_categories (id, company_id, code, name, useful_life_months, residual_rate, depreciation_method, asset_account, accumulated_depreciation_account, expense_account, is_enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(&id).bind(&input.company_id).bind(input.code.trim()).bind(input.name.trim()).bind(input.useful_life_months).bind(input.residual_rate).bind(input.depreciation_method.trim()).bind(input.asset_account.trim()).bind(input.accumulated_depreciation_account.trim()).bind(input.expense_account.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.is_enabled.unwrap_or(1))
        .execute(&mut *tx).await.map_err(|error| format!("新增资产类别失败: {error}"))?;
    let row = sqlx::query_as("SELECT * FROM asset_categories WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("读取资产类别失败: {error}"))?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}

#[tauri::command]
pub async fn update_asset_category(
    id: String,
    input: AssetCategoryInput,
    db: State<'_, Database>,
) -> Result<AssetCategory, String> {
    update_asset_category_record(&id, &input, db.pool()).await
}

pub(crate) async fn update_asset_category_record(
    id: &str,
    input: &AssetCategoryInput,
    pool: &SqlitePool,
) -> Result<AssetCategory, String> {
    validate(input)?;
    let mut tx = pool
        .begin()
        .await
        .map_err(|error| format!("开始更新资产类别失败: {error}"))?;
    let old: AssetCategory =
        sqlx::query_as("SELECT * FROM asset_categories WHERE id=? AND company_id=?")
            .bind(id)
            .bind(&input.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("资产类别不存在或不属于当前账套")?;
    validate_subjects(&mut tx, input, Some(&old)).await?;
    let result = sqlx::query("UPDATE asset_categories SET code = ?, name = ?, useful_life_months = ?, residual_rate = ?, depreciation_method = ?, asset_account = ?, accumulated_depreciation_account = ?, expense_account = ?, is_enabled = ?, updated_at = datetime('now') WHERE id = ? AND company_id = ?")
        .bind(input.code.trim()).bind(input.name.trim()).bind(input.useful_life_months).bind(input.residual_rate).bind(input.depreciation_method.trim()).bind(input.asset_account.trim()).bind(input.accumulated_depreciation_account.trim()).bind(input.expense_account.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.is_enabled.unwrap_or(1)).bind(id).bind(&input.company_id)
        .execute(&mut *tx).await.map_err(|error| format!("更新资产类别失败: {error}"))?;
    if result.rows_affected() == 0 {
        return Err("资产类别不存在或不属于当前账套".to_string());
    }
    sqlx::query("UPDATE fixed_assets SET category = ?, updated_at = datetime('now') WHERE category_id = ? AND company_id = ?")
        .bind(input.name.trim())
        .bind(id)
        .bind(&input.company_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| format!("同步固定资产类别名称失败: {error}"))?;
    let row = sqlx::query_as("SELECT * FROM asset_categories WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("读取资产类别失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|error| format!("提交资产类别更新失败: {error}"))?;
    Ok(row)
}

#[tauri::command]
pub async fn delete_asset_category(
    id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    delete_asset_category_record(&id, &company_id, db.pool()).await
}

pub(crate) async fn delete_asset_category_record(
    id: &str,
    company_id: &str,
    pool: &SqlitePool,
) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let referenced: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM fixed_assets WHERE category_id = ? AND company_id = ?",
    )
    .bind(id)
    .bind(company_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| format!("查询资产类别引用失败: {error}"))?;
    if referenced > 0 {
        return Err("已有固定资产引用该类别，不能删除".to_string());
    }
    let result = sqlx::query("DELETE FROM asset_categories WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(company_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| format!("删除资产类别失败: {error}"))?;
    if result.rows_affected() == 0 {
        return Err("资产类别不存在或不属于当前账套".to_string());
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn toggle_asset_category(
    id: String,
    company_id: String,
    db: State<'_, Database>,
) -> Result<AssetCategory, String> {
    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let old: AssetCategory =
        sqlx::query_as("SELECT * FROM asset_categories WHERE id=? AND company_id=?")
            .bind(&id)
            .bind(&company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("资产类别不存在或不属于当前账套")?;
    if old.is_enabled == 0 {
        validate_subjects(
            &mut tx,
            &AssetCategoryInput {
                company_id: company_id.clone(),
                code: old.code.clone(),
                name: old.name.clone(),
                useful_life_months: old.useful_life_months,
                residual_rate: old.residual_rate,
                depreciation_method: old.depreciation_method.clone(),
                asset_account: old.asset_account.clone(),
                accumulated_depreciation_account: old.accumulated_depreciation_account.clone(),
                expense_account: old.expense_account.clone(),
                is_enabled: Some(1),
            },
            None,
        )
        .await?;
    }
    let result = sqlx::query("UPDATE asset_categories SET is_enabled = CASE is_enabled WHEN 1 THEN 0 ELSE 1 END, updated_at = datetime('now') WHERE id = ? AND company_id = ?").bind(&id).bind(&company_id).execute(&mut *tx).await.map_err(|error| format!("切换资产类别状态失败: {error}"))?;
    if result.rows_affected() == 0 {
        return Err("资产类别不存在或不属于当前账套".to_string());
    }
    let row = sqlx::query_as("SELECT * FROM asset_categories WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("读取资产类别失败: {error}"))?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;
    async fn fixture() -> (Database, std::path::PathBuf) {
        let path =
            std::env::temp_dir().join(format!("asset-category-layout-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query(
            "INSERT INTO companies(id,code,name) VALUES ('c1','C1','测试'),('c2','C2','其他')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO account_codes(code,company_id,name,account_type,normal_balance,level,is_detail,is_enabled,parent_code) VALUES ('FA','c1','资产','asset','debit',1,1,1,NULL),('AD','c1','累计折旧','asset','credit',1,1,1,NULL),('EXP','c1','费用','expense','debit',1,1,1,NULL),('OFF','c1','停用','asset','debit',1,1,0,NULL),('P','c1','父级','asset','debit',1,1,1,NULL),('CHILD','c1','子级','asset','debit',2,1,1,'P'),('FOREIGN','c2','其他科目','asset','debit',1,1,1,NULL)").execute(db.pool()).await.unwrap();
        (db, path)
    }
    fn input() -> AssetCategoryInput {
        AssetCategoryInput {
            company_id: "c1".into(),
            code: "EQ".into(),
            name: "设备".into(),
            useful_life_months: 60,
            residual_rate: 0.05,
            depreciation_method: "平均年限法".into(),
            asset_account: "FA".into(),
            accumulated_depreciation_account: "AD".into(),
            expense_account: Some("EXP".into()),
            is_enabled: Some(1),
        }
    }
    #[tokio::test]
    async fn category_subjects_must_be_owned_enabled_structural_leaves() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        for subject in ["FOREIGN", "missing", "OFF", "P"] {
            let mut invalid = input();
            invalid.asset_account = subject.into();
            assert!(
                create_asset_category(invalid, state.clone()).await.is_err(),
                "invalid category subject accepted: {subject}"
            );
        }
        let row = create_asset_category(input(), state.clone()).await.unwrap();
        sqlx::query("UPDATE account_codes SET is_enabled=0 WHERE company_id='c1' AND code='EXP'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut disabled = input();
        disabled.is_enabled = Some(0);
        update_asset_category(row.id.clone(), disabled, state.clone())
            .await
            .unwrap();
        assert!(
            toggle_asset_category(row.id.clone(), "c1".into(), state.clone())
                .await
                .is_err()
        );
        assert!(
            delete_asset_category(row.id.clone(), "c2".into(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT is_enabled FROM asset_categories WHERE id=?")
                .bind(row.id)
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "category subjects");
    }
    #[tokio::test]
    async fn category_readback_failures_rollback_creation_rename_and_toggle() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_asset_category(input(), state.clone()).await.unwrap();
        sqlx::query("CREATE TRIGGER category_update_readback AFTER UPDATE ON asset_categories BEGIN DELETE FROM asset_categories WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let mut changed = input();
        changed.name = "不应保存".into();
        assert!(
            update_asset_category(row.id.clone(), changed, state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT name FROM asset_categories WHERE id=?")
                .bind(&row.id)
                .fetch_one(db.pool())
                .await
                .unwrap(),
            "设备"
        );
        assert!(
            toggle_asset_category(row.id.clone(), "c1".into(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT is_enabled FROM asset_categories WHERE id=?")
                .bind(&row.id)
                .fetch_one(db.pool())
                .await
                .unwrap(),
            1
        );
        sqlx::query("DROP TRIGGER category_update_readback")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER category_create_readback AFTER INSERT ON asset_categories BEGIN DELETE FROM asset_categories WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let mut new = input();
        new.code = "NEW".into();
        assert!(create_asset_category(new, state.clone()).await.is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM asset_categories")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            1
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "category rollback");
    }
}
