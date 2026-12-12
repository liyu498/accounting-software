use crate::commands::period_guard::ensure_period_label_open_on_connection;
use crate::db::{CreateDocumentRecordInput, Database, DocumentRecord, UpdateDocumentRecordInput};
use tauri::State;

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;
    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("document-layout-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query(
            "INSERT INTO companies(id,code,name) VALUES ('c1','C1','测试'),('c2','C2','其他')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES ('p1','c1',2026,11,'2026-11-01','2026-11-30','open')").execute(db.pool()).await.unwrap();
        (db, path)
    }
    fn value() -> serde_json::Value {
        serde_json::json!({"company_id":"c1","period":"2026-11","business_date":"2026-11-12","document_code":"DOC-1","business_type":"业务招待","partner":"登记报销人","owner":"登记经办人","amount":0.29,"attachment_status":"待复核","stamp_tax_item":"原登记税目","stamp_tax_rate":0.0003})
    }
    #[tokio::test]
    async fn document_updates_reject_an_entire_stale_original_even_with_the_same_timestamp() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_document_record(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        let mut input = value();
        input["id"] = row.id.clone().into();
        input["expected_record"] = serde_json::to_value(&row).unwrap();
        input["partner"] = "已经复核保存的相对方".into();
        update_document_record(
            serde_json::from_value(input.clone()).unwrap(),
            state.clone(),
        )
        .await
        .unwrap();
        input["partner"] = "不应覆盖的迟到修改".into();
        assert!(
            update_document_record(serde_json::from_value(input).unwrap(), state)
                .await
                .is_err(),
            "stale document original overwrote the current record"
        );
        let saved: String = sqlx::query_scalar("SELECT partner FROM document_records WHERE id=?")
            .bind(&row.id)
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(saved, "已经复核保存的相对方");
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "document original conflict");
    }

    #[tokio::test]
    async fn document_update_mutated_readback_rolls_back() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_document_record(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER mutate_document AFTER UPDATE ON document_records BEGIN UPDATE document_records SET partner='触发器改写' WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let mut input = value();
        input["id"] = row.id.clone().into();
        input["expected_record"] = serde_json::to_value(&row).unwrap();
        input["partner"] = "本次应保存".into();
        assert!(
            update_document_record(serde_json::from_value(input).unwrap(), state)
                .await
                .is_err(),
            "mutated document readback committed"
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT partner FROM document_records WHERE id=?")
                .bind(&row.id)
                .fetch_one(db.pool())
                .await
                .unwrap(),
            "登记报销人"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "document mutated readback");
    }
    #[tokio::test]
    async fn document_update_newly_closed_period_rolls_back() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_document_record(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER close_after_document AFTER UPDATE ON document_records BEGIN UPDATE accounting_periods SET status='closed' WHERE company_id=NEW.company_id; END").execute(db.pool()).await.unwrap();
        let mut input = value();
        input["id"] = row.id.clone().into();
        input["expected_record"] = serde_json::to_value(&row).unwrap();
        input["partner"] = "本次应保存".into();
        assert!(
            update_document_record(serde_json::from_value(input).unwrap(), state)
                .await
                .is_err(),
            "document committed after period was closed"
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT status FROM accounting_periods WHERE id='p1'")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            "open"
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT partner FROM document_records WHERE id=?")
                .bind(&row.id)
                .fetch_one(db.pool())
                .await
                .unwrap(),
            "登记报销人"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "document period readback");
    }

    #[tokio::test]
    async fn document_inputs_reject_invalid_cents_dates_and_rates_without_writing() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        for (key, bad) in [
            ("amount", serde_json::json!(0.001)),
            ("business_date", serde_json::json!("2026-11-31")),
            ("business_date", serde_json::json!("2026-10-01")),
            ("stamp_tax_rate", serde_json::json!(-1)),
            ("stamp_tax_rate", serde_json::json!(2)),
            ("attachment_status", serde_json::json!("伪造状态")),
        ] {
            let mut input = value();
            input[key] = bad;
            assert!(
                create_document_record(serde_json::from_value(input).unwrap(), state.clone())
                    .await
                    .is_err(),
                "invalid document field accepted: {key}"
            );
        }
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM document_records")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "document validation");
    }

    #[tokio::test]
    async fn document_registration_preserves_tax_metadata_and_enforces_company_wide_codes() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        for bad in [f64::NAN, f64::INFINITY, -1.0, 100_000_000_000.0] {
            let mut input: CreateDocumentRecordInput = serde_json::from_value(value()).unwrap();
            input.amount = bad;
            assert!(create_document_record(input, state.clone()).await.is_err());
            let mut input: CreateDocumentRecordInput = serde_json::from_value(value()).unwrap();
            input.stamp_tax_rate = Some(bad);
            assert!(create_document_record(input, state.clone()).await.is_err());
        }
        let row = create_document_record(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        let mut changed = value();
        changed["id"] = row.id.clone().into();
        changed["expected_record"] = serde_json::to_value(&row).unwrap();
        changed["partner"] = "修改后的登记人".into();
        let updated =
            update_document_record(serde_json::from_value(changed).unwrap(), state.clone())
                .await
                .unwrap();
        assert_eq!(updated.stamp_tax_rate, Some(0.0003));
        assert_eq!(updated.stamp_tax_item.as_deref(), Some("原登记税目"));
        assert_eq!(updated.amount, 0.29);
        sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES ('p0','c1',2026,10,'2026-10-01','2026-10-31','open'),('other','c2',2026,11,'2026-11-01','2026-11-30','open')").execute(db.pool()).await.unwrap();
        let mut duplicate = value();
        duplicate["period"] = "2026-10".into();
        duplicate["business_date"] = "2026-10-12".into();
        assert!(
            create_document_record(serde_json::from_value(duplicate).unwrap(), state.clone())
                .await
                .unwrap_err()
                .contains("编号")
        );
        let mut other = value();
        other["company_id"] = "c2".into();
        assert!(
            create_document_record(serde_json::from_value(other).unwrap(), state.clone())
                .await
                .is_ok()
        );
        assert_eq!(
            get_document_records("c1".into(), "2026-11".into(), state)
                .await
                .unwrap()
                .len(),
            1
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "document metadata");
    }

    #[tokio::test]
    async fn document_updates_and_voucher_sources_reject_closed_foreign_or_linked_records() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_document_record(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        let mut changed = value();
        changed["id"] = row.id.clone().into();
        changed["expected_record"] = serde_json::to_value(&row).unwrap();
        changed["amount"] = serde_json::json!(0.3);
        let mut connection = db.pool().acquire().await.unwrap();
        assert!(
            validate_voucher_source(&mut connection, "c1", &row.id, "2026-11", 0.29)
                .await
                .is_ok()
        );
        assert!(
            validate_voucher_source(&mut connection, "c1", &row.id, "2026-11", 0.3)
                .await
                .is_err()
        );
        assert!(
            validate_voucher_source(&mut connection, "c2", &row.id, "2026-11", 0.29)
                .await
                .is_err()
        );
        drop(connection);
        sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        assert!(update_document_record(
            serde_json::from_value(changed.clone()).unwrap(),
            state.clone()
        )
        .await
        .is_err());
        let mut connection = db.pool().acquire().await.unwrap();
        assert!(
            validate_voucher_source(&mut connection, "c1", &row.id, "2026-11", 0.29)
                .await
                .is_err()
        );
        drop(connection);
        sqlx::query("UPDATE accounting_periods SET status='open' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        let mut foreign = changed.clone();
        foreign["company_id"] = "c2".into();
        assert!(
            update_document_record(serde_json::from_value(foreign).unwrap(), state.clone())
                .await
                .is_err()
        );
        sqlx::query("INSERT INTO voucher_words(id,company_id,word_code,word_name) VALUES ('word','c1','记','记')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO vouchers(id,company_id,period_id,voucher_word_id,voucher_number,voucher_date) VALUES ('linked','c1','p1','word','记1','2026-11-12')").execute(db.pool()).await.unwrap();
        sqlx::query("UPDATE document_records SET voucher_id='linked',status='待审核' WHERE id=?")
            .bind(&row.id)
            .execute(db.pool())
            .await
            .unwrap();
        assert!(
            update_document_record(serde_json::from_value(changed).unwrap(), state.clone())
                .await
                .is_err()
        );
        let mut connection = db.pool().acquire().await.unwrap();
        assert!(
            validate_voucher_source(&mut connection, "c1", &row.id, "2026-11", 0.29)
                .await
                .is_err()
        );
        drop(connection);
        assert_eq!(
            sqlx::query_scalar::<_, f64>("SELECT amount FROM document_records WHERE id=?")
                .bind(&row.id)
                .fetch_one(db.pool())
                .await
                .unwrap(),
            0.29
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "document guards");
    }

    #[tokio::test]
    async fn document_failed_readback_rolls_back_new_and_updated_metadata() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let row = create_document_record(serde_json::from_value(value()).unwrap(), state.clone())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER document_update_readback AFTER UPDATE ON document_records BEGIN DELETE FROM document_records WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let mut changed = value();
        changed["id"] = row.id.clone().into();
        changed["expected_record"] = serde_json::to_value(&row).unwrap();
        changed["stamp_tax_rate"] = serde_json::json!(0.001);
        changed["partner"] = "不应保存".into();
        assert!(
            update_document_record(serde_json::from_value(changed).unwrap(), state.clone())
                .await
                .is_err()
        );
        let original: (f64, String) =
            sqlx::query_as("SELECT stamp_tax_rate,partner FROM document_records WHERE id=?")
                .bind(&row.id)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(original, (0.0003, "登记报销人".into()));
        sqlx::query("DROP TRIGGER document_update_readback")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER document_create_readback AFTER INSERT ON document_records BEGIN DELETE FROM document_records WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let mut new = value();
        new["document_code"] = "DOC-2".into();
        assert!(
            create_document_record(serde_json::from_value(new).unwrap(), state.clone())
                .await
                .is_err()
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM document_records")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            1
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "document rollback");
    }
}

#[tauri::command]
pub async fn get_document_records(
    company_id: String,
    period: String,
    db: State<'_, Database>,
) -> Result<Vec<DocumentRecord>, String> {
    sqlx::query_as("SELECT * FROM document_records WHERE company_id = ? AND period = ? ORDER BY business_date DESC, created_at DESC, id DESC")
        .bind(company_id)
        .bind(period)
        .fetch_all(db.pool())
        .await
        .map_err(|error| format!("查询登记单据失败: {error}"))
}

#[tauri::command]
pub async fn create_document_record(
    input: CreateDocumentRecordInput,
    db: State<'_, Database>,
) -> Result<DocumentRecord, String> {
    validate_fields(
        &input.business_date,
        &input.period,
        &input.document_code,
        &input.business_type,
        input.amount,
        input.attachment_status.as_deref(),
        input.stamp_tax_rate,
    )?;
    let mut tx = db
        .pool()
        .begin()
        .await
        .map_err(|e| format!("开始单据登记失败: {e}"))?;
    ensure_period_label_open_on_connection(
        &mut tx,
        &input.company_id,
        &input.period,
        "新增业务单据",
    )
    .await?;
    let id = uuid::Uuid::new_v4().to_string();
    ensure_unique_code(&mut tx, &input.company_id, input.document_code.trim(), &id).await?;
    sqlx::query(
        "INSERT INTO document_records (id, company_id, period, business_date, document_code, business_type, partner, amount, owner, attachment_status, stamp_tax_item, stamp_tax_rate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id).bind(&input.company_id).bind(input.period.trim()).bind(input.business_date.trim()).bind(input.document_code.trim()).bind(input.business_type.trim())
    .bind(input.partner.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.amount).bind(input.owner.as_deref().map(str::trim).filter(|value| !value.is_empty()))
    .bind(input.attachment_status.as_deref().unwrap_or("待补附件"))
    .bind(input.stamp_tax_item.as_deref().map(str::trim).filter(|value| !value.is_empty()))
    .bind(input.stamp_tax_rate)
    .execute(&mut *tx).await.map_err(|error| format!("新增登记单据失败: {error}"))?;
    let row = sqlx::query_as("SELECT * FROM document_records WHERE id = ? AND company_id = ?")
        .bind(id)
        .bind(&input.company_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|error| format!("查询新增登记单据失败: {error}"))?;
    tx.commit()
        .await
        .map_err(|e| format!("提交单据登记失败: {e}"))?;
    Ok(row)
}

#[tauri::command]
pub async fn update_document_record(
    input: UpdateDocumentRecordInput,
    db: State<'_, Database>,
) -> Result<DocumentRecord, String> {
    let mut tx = db
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("开始单据修改失败: {e}"))?;
    let original: DocumentRecord =
        sqlx::query_as("SELECT * FROM document_records WHERE id = ? AND company_id = ?")
            .bind(&input.id)
            .bind(&input.company_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|error| format!("查询业务单据账期失败: {error}"))?
            .ok_or_else(|| "未找到当前账套的业务单据".to_string())?;
    let expected = input
        .expected_record
        .as_ref()
        .ok_or("缺少单据原定义，请重新读取")?;
    if serde_json::to_value(expected).map_err(|e| e.to_string())?
        != serde_json::to_value(&original).map_err(|e| e.to_string())?
    {
        return Err("单据原定义已发生变化，请刷新后重新核对".into());
    }
    let period = original.period.clone();
    validate_fields(
        &input.business_date,
        &period,
        &input.document_code,
        &input.business_type,
        input.amount,
        input.attachment_status.as_deref(),
        input.stamp_tax_rate,
    )?;
    ensure_period_label_open_on_connection(&mut tx, &input.company_id, &period, "修改业务单据")
        .await?;
    ensure_unique_code(
        &mut tx,
        &input.company_id,
        input.document_code.trim(),
        &input.id,
    )
    .await?;
    let affected = sqlx::query("UPDATE document_records SET business_date = ?, document_code = ?, business_type = ?, partner = ?, amount = ?, owner = ?, attachment_status = ?, stamp_tax_item = ?, stamp_tax_rate = ?, updated_at = datetime('now') WHERE id = ? AND company_id = ? AND status != '已生成凭证' AND voucher_id IS NULL")
        .bind(input.business_date.trim()).bind(input.document_code.trim()).bind(input.business_type.trim()).bind(input.partner.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.amount).bind(input.owner.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.attachment_status.as_deref().unwrap_or("待补附件")).bind(input.stamp_tax_item.as_deref().map(str::trim).filter(|value| !value.is_empty())).bind(input.stamp_tax_rate).bind(&input.id).bind(&input.company_id)
        .execute(&mut *tx).await.map_err(|error| format!("更新登记单据失败: {error}"))?;
    if affected.rows_affected() == 0 {
        return Err("未找到可编辑的登记单据，已生成凭证的单据不可修改".to_string());
    }
    let row: DocumentRecord =
        sqlx::query_as("SELECT * FROM document_records WHERE id = ? AND company_id = ?")
            .bind(&input.id)
            .bind(&input.company_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|error| format!("查询更新登记单据失败: {error}"))?;
    let expected_after = DocumentRecord {
        business_date: input.business_date.trim().into(),
        document_code: input.document_code.trim().into(),
        business_type: input.business_type.trim().into(),
        partner: input
            .partner
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned),
        amount: input.amount,
        owner: input
            .owner
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned),
        attachment_status: input
            .attachment_status
            .as_deref()
            .unwrap_or("待补附件")
            .into(),
        stamp_tax_item: input
            .stamp_tax_item
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned),
        stamp_tax_rate: input.stamp_tax_rate,
        updated_at: row.updated_at.clone(),
        ..original
    };
    if serde_json::to_value(&expected_after).map_err(|e| e.to_string())?
        != serde_json::to_value(&row).map_err(|e| e.to_string())?
    {
        return Err("单据保存回读不一致，事务已回滚".into());
    }
    ensure_period_label_open_on_connection(&mut tx, &input.company_id, &period, "复核单据保存")
        .await?;
    tx.commit()
        .await
        .map_err(|e| format!("提交单据修改失败: {e}"))?;
    Ok(row)
}

fn amount_cents(amount: f64) -> Result<i64, String> {
    let scaled = amount * 100.0;
    if !amount.is_finite()
        || amount <= 0.0
        || amount >= 100_000_000_000.0
        || (scaled - scaled.round()).abs() > f64::EPSILON * scaled.abs().max(1.0) * 8.0
    {
        return Err("单据金额必须有限、大于零、最多两位小数且小于一千亿元".into());
    }
    Ok(scaled.round() as i64)
}
fn validate_fields(
    date: &str,
    period: &str,
    code: &str,
    kind: &str,
    amount: f64,
    attachment: Option<&str>,
    rate: Option<f64>,
) -> Result<(), String> {
    let parsed =
        chrono::NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d").map_err(|_| "单据日期无效")?;
    if parsed.format("%Y-%m-%d").to_string() != date.trim()
        || parsed.format("%Y-%m").to_string() != period.trim()
        || period.starts_with("0000")
    {
        return Err("业务日期须为当前账期的有效日期".into());
    }
    if code.trim().is_empty() || kind.trim().is_empty() {
        return Err("单据编号和业务类型不能为空".into());
    }
    amount_cents(amount)?;
    if !["待补附件", "附件齐全", "待复核", "已归档"].contains(&attachment.unwrap_or("待补附件"))
    {
        return Err("资料状态登记无效".into());
    }
    if rate.is_some_and(|value| !value.is_finite() || !(0.0..=1.0).contains(&value)) {
        return Err("登记印花税率须为0%至100%之间的有限数值".into());
    }
    Ok(())
}
async fn ensure_unique_code(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    code: &str,
    except: &str,
) -> Result<(), String> {
    let exists:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM document_records WHERE company_id=? AND document_code=? AND id!=?)").bind(company).bind(code).bind(except).fetch_one(connection).await.map_err(|e|e.to_string())?;
    if exists {
        return Err("该单据编号已在当前账套登记".into());
    }
    Ok(())
}
pub(super) async fn validate_voucher_source(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    id: &str,
    period: &str,
    debit: f64,
) -> Result<(), String> {
    let row: DocumentRecord =
        sqlx::query_as("SELECT * FROM document_records WHERE company_id=? AND id=?")
            .bind(company)
            .bind(id)
            .fetch_optional(&mut *connection)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("单据来源不存在或不属于当前账套")?;
    if row.period != period || row.voucher_id.is_some() || row.status == "已生成凭证" {
        return Err("单据来源账期不匹配或已关联凭证".into());
    }
    ensure_period_label_open_on_connection(connection, company, period, "生成单据凭证").await?;
    validate_fields(
        &row.business_date,
        &row.period,
        &row.document_code,
        &row.business_type,
        row.amount,
        Some(&row.attachment_status),
        row.stamp_tax_rate,
    )?;
    if amount_cents(row.amount)? != amount_cents(debit)? {
        return Err("凭证金额与单据来源金额不一致".into());
    }
    Ok(())
}
