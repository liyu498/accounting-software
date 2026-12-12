use crate::db::{
    CreateMeasurementUnitInput, Database, MeasurementUnit, UpdateMeasurementUnitInput,
};
use tauri::State;

fn optional_text(value: Option<&String>) -> Option<&str> {
    value
        .map(String::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

async fn unit_has_inventory_business(
    connection: &mut sqlx::SqliteConnection,
    company_id: &str,
    unit_id: &str,
) -> Result<bool, String> {
    sqlx::query_scalar(
        r#"SELECT EXISTS(
            SELECT 1 FROM inventory_items i
            WHERE i.company_id = ? AND i.unit_id = ? AND (
                EXISTS (SELECT 1 FROM inventory_movements m WHERE m.inventory_item_id = i.id)
                OR EXISTS (SELECT 1 FROM inventory_opening_balances o WHERE o.inventory_item_id = i.id)
                OR EXISTS (SELECT 1 FROM inventory_stocktake_lines s WHERE s.inventory_item_id = i.id)
            )
        )"#,
    )
    .bind(company_id)
    .bind(unit_id)
    .fetch_one(connection)
    .await
    .map_err(|error| format!("检查计量单位历史业务失败: {error}"))
}
#[derive(Debug, Clone, serde::Serialize, sqlx::FromRow)]
pub struct MeasurementUnitView {
    #[serde(flatten)]
    #[sqlx(flatten)]
    unit: MeasurementUnit,
    definition_locked: bool,
}
#[tauri::command]
pub async fn get_measurement_units(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<MeasurementUnitView>, String> {
    sqlx::query_as("SELECT u.*, EXISTS(SELECT 1 FROM inventory_items i WHERE i.company_id=u.company_id AND i.unit_id=u.id AND (EXISTS(SELECT 1 FROM inventory_movements m WHERE m.inventory_item_id=i.id) OR EXISTS(SELECT 1 FROM inventory_opening_balances o WHERE o.inventory_item_id=i.id) OR EXISTS(SELECT 1 FROM inventory_stocktake_lines s WHERE s.inventory_item_id=i.id))) AS definition_locked FROM measurement_units u WHERE u.company_id=? ORDER BY u.unit_name")
        .bind(company_id)
        .fetch_all(db.pool())
        .await
        .map_err(|e| format!("查询计量单位失败: {e}"))
}
#[tauri::command]
pub async fn create_measurement_unit(
    input: CreateMeasurementUnitInput,
    db: State<'_, Database>,
) -> Result<MeasurementUnit, String> {
    if input.unit_name.trim().is_empty()
        || !input.conversion_rate.is_finite()
        || input.conversion_rate <= 0.0
        || input.precision_digits < 0
    {
        return Err("单位名称不能为空，换算率必须大于零".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let mut transaction = db.pool().begin().await.map_err(|e| e.to_string())?;
    sqlx::query("INSERT INTO measurement_units (id,company_id,unit_name,unit_group,base_unit,conversion_rate,precision_digits,remark) VALUES (?,?,?,?,?,?,?,?)").bind(&id).bind(&input.company_id).bind(input.unit_name.trim()).bind(optional_text(input.unit_group.as_ref())).bind(optional_text(input.base_unit.as_ref())).bind(input.conversion_rate).bind(input.precision_digits).bind(optional_text(input.remark.as_ref())).execute(&mut *transaction).await.map_err(|e|format!("新增计量单位失败: {e}"))?;
    let record = sqlx::query_as("SELECT * FROM measurement_units WHERE id=? AND company_id=?")
        .bind(id)
        .bind(&input.company_id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(|e| format!("查询新增计量单位失败: {e}"))?;
    transaction.commit().await.map_err(|e| e.to_string())?;
    Ok(record)
}
#[tauri::command]
pub async fn update_measurement_unit(
    input: UpdateMeasurementUnitInput,
    db: State<'_, Database>,
) -> Result<MeasurementUnit, String> {
    update_measurement_unit_record(input, db.inner()).await
}

pub(crate) async fn update_measurement_unit_record(
    input: UpdateMeasurementUnitInput,
    db: &Database,
) -> Result<MeasurementUnit, String> {
    if input.id.trim().is_empty()
        || input.unit_name.trim().is_empty()
        || !input.conversion_rate.is_finite()
        || input.conversion_rate <= 0.0
        || input.precision_digits < 0
    {
        return Err("单位名称不能为空，换算率必须大于零".into());
    }
    let mut transaction = db.pool().begin().await.map_err(|error| error.to_string())?;
    let current: MeasurementUnit =
        sqlx::query_as("SELECT * FROM measurement_units WHERE id = ? AND company_id = ?")
            .bind(&input.id)
            .bind(&input.company_id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|error| format!("查询计量单位失败: {error}"))?
            .ok_or_else(|| "未找到当前账套计量单位".to_string())?;
    let semantic_definition_changed = current.unit_group.as_deref()
        != optional_text(input.unit_group.as_ref())
        || current.base_unit.as_deref() != optional_text(input.base_unit.as_ref())
        || current.conversion_rate != input.conversion_rate
        || current.precision_digits != input.precision_digits;
    if semantic_definition_changed
        && unit_has_inventory_business(&mut transaction, &input.company_id, &input.id).await?
    {
        return Err(
            "已有库存业务引用该计量单位，不能修改单位组、基础单位、换算倍率或数量精度".into(),
        );
    }
    let affected=sqlx::query("UPDATE measurement_units SET unit_name=?,unit_group=?,base_unit=?,conversion_rate=?,precision_digits=?,remark=?,updated_at=datetime('now') WHERE id=? AND company_id=?").bind(input.unit_name.trim()).bind(optional_text(input.unit_group.as_ref())).bind(optional_text(input.base_unit.as_ref())).bind(input.conversion_rate).bind(input.precision_digits).bind(optional_text(input.remark.as_ref())).bind(&input.id).bind(&input.company_id).execute(&mut *transaction).await.map_err(|e|format!("更新计量单位失败: {e}"))?;
    if affected.rows_affected() == 0 {
        return Err("未找到当前账套计量单位".into());
    }
    sqlx::query("UPDATE inventory_items SET unit = ?, updated_at = datetime('now') WHERE company_id = ? AND unit_id = ?")
        .bind(input.unit_name.trim())
        .bind(&input.company_id)
        .bind(&input.id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| format!("同步存货计量单位失败: {error}"))?;
    let record = sqlx::query_as("SELECT * FROM measurement_units WHERE id=? AND company_id=?")
        .bind(&input.id)
        .bind(&input.company_id)
        .fetch_one(&mut *transaction)
        .await
        .map_err(|e| format!("查询更新计量单位失败: {e}"))?;
    transaction
        .commit()
        .await
        .map_err(|error| error.to_string())?;
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    async fn fixture() -> (Database, std::path::PathBuf) {
        let path =
            std::env::temp_dir().join(format!("accounting-unit-ui-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query("INSERT INTO companies(id,code,name) VALUES('c','C','隔离库存账套')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO measurement_units(id,company_id,unit_name,unit_group,base_unit,conversion_rate,precision_digits) VALUES('u','c','箱','数量','件',10,0)").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO inventory_items(id,company_id,item_code,item_name,unit,unit_id) VALUES('i','c','I','商品','箱','u')").execute(db.pool()).await.unwrap();
        (db, path)
    }
    #[tokio::test]
    async fn unit_inputs_reject_nonfinite_rates_and_create_readback_failure_restores_references() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        for rate in [f64::INFINITY, f64::NAN, f64::NEG_INFINITY] {
            assert!(create_measurement_unit(
                CreateMeasurementUnitInput {
                    company_id: "c".into(),
                    unit_name: "非法".into(),
                    unit_group: None,
                    base_unit: None,
                    conversion_rate: rate,
                    precision_digits: 0,
                    remark: None
                },
                app.state::<Database>()
            )
            .await
            .is_err());
        }
        sqlx::query("CREATE TRIGGER fail_unit_readback AFTER INSERT ON measurement_units BEGIN UPDATE inventory_items SET unit='坏单位' WHERE id='i'; DELETE FROM measurement_units WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        assert!(create_measurement_unit(
            CreateMeasurementUnitInput {
                company_id: "c".into(),
                unit_name: "新单位".into(),
                unit_group: None,
                base_unit: None,
                conversion_rate: 1.,
                precision_digits: 0,
                remark: None
            },
            app.state::<Database>()
        )
        .await
        .is_err());
        let name: String = sqlx::query_scalar("SELECT unit FROM inventory_items WHERE id='i'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(name, "箱");
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "unit validation");
    }
    #[tokio::test]
    async fn used_unit_locks_even_small_semantic_changes_and_exposes_real_history_flag() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let before = serde_json::to_value(
            get_measurement_units("c".into(), app.state::<Database>())
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            before[0].get("definition_locked"),
            Some(&serde_json::json!(false))
        );
        sqlx::query("INSERT INTO inventory_movements(id,company_id,period,movement_date,bill_no,movement_type,inventory_name,warehouse,unit,quantity,amount,inventory_item_id,status) VALUES('m','c','2026-01','2026-01-01','M','采购入库','商品','仓','箱',1,1,'i','待确认')").execute(db.pool()).await.unwrap();
        let result = update_measurement_unit_record(
            UpdateMeasurementUnitInput {
                id: "u".into(),
                company_id: "c".into(),
                unit_name: "标准箱".into(),
                unit_group: Some("数量".into()),
                base_unit: Some("件".into()),
                conversion_rate: 10.000000001,
                precision_digits: 0,
                remark: None,
            },
            &db,
        )
        .await;
        assert!(result
            .expect_err("tiny conversion changes still alter inventory semantics")
            .contains("已有库存业务"));
        let after = serde_json::to_value(
            get_measurement_units("c".into(), app.state::<Database>())
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            after[0].get("definition_locked"),
            Some(&serde_json::json!(true))
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "unit history flag");
    }
}
