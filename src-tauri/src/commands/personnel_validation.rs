pub(super) fn amount_cents(value: f64) -> Result<i64, String> {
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
pub(super) fn payroll_net(base: f64, bonus: f64, tax: f64, social: f64) -> Result<f64, String> {
    let gross = amount_cents(base)? + amount_cents(bonus)?;
    let net = gross - amount_cents(tax)? - amount_cents(social)?;
    if net < 0 || gross >= 10_000_000_000_000 {
        return Err("扣款不能超过应发金额，应发金额须小于一千亿元".into());
    }
    Ok(net as f64 / 100.0)
}
pub(super) fn month(value: &str) -> Result<(), String> {
    let date = chrono::NaiveDate::parse_from_str(&format!("{value}-01"), "%Y-%m-%d")
        .map_err(|_| "月份必须为有效的 YYYY-MM".to_string())?;
    use chrono::Datelike;
    if date.year() < 1 || date.format("%Y-%m").to_string() != value {
        return Err("月份必须为有效的 YYYY-MM".into());
    }
    Ok(())
}
pub(super) fn deduction_window(start: &str, end: Option<&str>, amount: f64) -> Result<(), String> {
    month(start.trim())?;
    amount_cents(amount)?;
    if let Some(end) = end.map(str::trim).filter(|s| !s.is_empty()) {
        month(end)?;
        if end < start.trim() {
            return Err("结束月份不能早于起始月份".into());
        }
    }
    Ok(())
}
pub(super) fn employee_fields(
    code: &str,
    name: &str,
    status: Option<&str>,
    date: Option<&str>,
) -> Result<(), String> {
    if code.trim().is_empty()
        || name.trim().is_empty()
        || !["在职", "离职", "停用"].contains(&status.unwrap_or("在职"))
    {
        return Err("人员编码、姓名和任职状态必须有效".into());
    }
    if let Some(date) = date.filter(|date| !date.is_empty()) {
        let parsed = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| "入职日期无效".to_string())?;
        if parsed.format("%Y-%m-%d").to_string() != date {
            return Err("入职日期无效".into());
        }
    }
    Ok(())
}
pub(super) async fn ensure_batch_unposted(
    connection: &mut sqlx::SqliteConnection,
    company: &str,
    period: &str,
    table: &str,
) -> Result<(), String> {
    if !["payroll_records", "social_security_records"].contains(&table) {
        return Err("人员批次类型无效".into());
    }
    let exists:bool=sqlx::query_scalar(&format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE company_id=? AND period=? AND (voucher_id IS NOT NULL OR status='已生成凭证'))")).bind(company).bind(period).fetch_one(connection).await.map_err(|e|e.to_string())?;
    if exists {
        return Err("本期批次已关联凭证，不能新增或修改明细".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::commands::{employees, payroll, social_security, special_deductions};
    use crate::db::*;
    use tauri::Manager;

    async fn fixture() -> (Database, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("personnel-inputs-{}", uuid::Uuid::new_v4()));
        let db = Database::new(path.clone()).await.unwrap();
        sqlx::query("INSERT INTO companies(id,code,name) VALUES ('c1','C1','人员验收'),('c2','C2','其他账套')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO employees(id,company_id,employee_code,name) VALUES ('e1','c1','E001','同名人员'),('e2','c1','E002','同名人员'),('foreign','c2','E001','同名人员')").execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO accounting_periods(id,company_id,period_year,period_month,start_date,end_date,status) VALUES ('p1','c1',2026,11,'2026-11-01','2026-11-30','open'),('old','c1',2026,10,'2026-10-01','2026-10-31','closed')").execute(db.pool()).await.unwrap();
        (db, path)
    }
    fn payroll_input(value: f64) -> CreatePayrollRecordInput {
        CreatePayrollRecordInput {
            company_id: "c1".into(),
            employee_id: "e1".into(),
            period: "2026-11".into(),
            base_salary: value,
            bonus: Some(0.01),
            tax_amount: Some(0.01),
            social_personal: Some(0.02),
        }
    }
    fn social_input(value: f64) -> CreateSocialSecurityRecordInput {
        CreateSocialSecurityRecordInput {
            company_id: "c1".into(),
            employee_id: "e1".into(),
            period: "2026-11".into(),
            city: None,
            contribution_base: 8000.0,
            company_amount: value,
            personal_amount: 0.02,
            fund_amount: 0.04,
        }
    }
    fn deduction_input(month: &str) -> CreateSpecialDeductionRecordInput {
        CreateSpecialDeductionRecordInput {
            company_id: "c1".into(),
            employee_id: "e1".into(),
            deduction_type: "子女教育".into(),
            start_month: month.into(),
            end_month: None,
            monthly_amount: 1200.0,
            source: None,
        }
    }

    #[tokio::test]
    async fn personnel_inputs_require_exact_finite_amounts_and_calendar_months() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        for value in [f64::INFINITY, f64::NAN, -1.0, 0.001, 100_000_000_000.0] {
            assert!(
                payroll::create_payroll_record(payroll_input(value), state.clone())
                    .await
                    .is_err(),
                "invalid salary accepted: {value}"
            );
            assert!(
                social_security::create_social_security_record(social_input(value), state.clone())
                    .await
                    .is_err(),
                "invalid social amount accepted: {value}"
            );
            let mut deduction = deduction_input("2026-11");
            deduction.monthly_amount = value;
            assert!(
                special_deductions::create_special_deduction_record(deduction, state.clone())
                    .await
                    .is_err(),
                "invalid deduction amount accepted: {value}"
            );
        }
        for month in ["2026-13", "2026-1", "0000-01", "invalid"] {
            assert!(
                special_deductions::create_special_deduction_record(
                    deduction_input(month),
                    state.clone()
                )
                .await
                .is_err(),
                "invalid month accepted: {month}"
            );
        }
        let mut negative_net = payroll_input(0.0);
        negative_net.bonus = Some(0.0);
        assert!(payroll::create_payroll_record(negative_net, state.clone())
            .await
            .is_err());
        let exact = payroll::create_payroll_record(payroll_input(0.29), state.clone())
            .await
            .unwrap();
        assert_eq!(exact.net_salary, 0.27);
        let social =
            social_security::create_social_security_record(social_input(0.03), state.clone())
                .await
                .unwrap();
        assert_eq!(social.company_amount, 0.03);
        assert_eq!(social.personal_amount, 0.02);
        assert_eq!(social.fund_amount, 0.04);
        let mut foreign = deduction_input("2026-11");
        foreign.employee_id = "foreign".into();
        assert!(
            special_deductions::create_special_deduction_record(foreign, state.clone())
                .await
                .is_err()
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "personnel inputs fixture");
    }
    #[tokio::test]
    async fn personnel_inputs_lock_entire_posted_batch_and_rollback_failed_readback() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let first = payroll::create_payroll_record(payroll_input(0.29), state.clone())
            .await
            .unwrap();
        sqlx::query("UPDATE payroll_records SET status='已生成凭证' WHERE id=?")
            .bind(&first.id)
            .execute(db.pool())
            .await
            .unwrap();
        let mut second = payroll_input(100.0);
        second.employee_id = "e2".into();
        assert!(
            payroll::create_payroll_record(second, state.clone())
                .await
                .is_err(),
            "new rows must not mutate an already posted payroll batch"
        );
        let first_social =
            social_security::create_social_security_record(social_input(0.03), state.clone())
                .await
                .unwrap();
        sqlx::query("UPDATE social_security_records SET status='已生成凭证' WHERE id=?")
            .bind(&first_social.id)
            .execute(db.pool())
            .await
            .unwrap();
        let mut second_social = social_input(100.0);
        second_social.employee_id = "e2".into();
        assert!(
            social_security::create_social_security_record(second_social, state.clone())
                .await
                .is_err()
        );
        sqlx::query("UPDATE payroll_records SET status='待确认' WHERE id=?")
            .bind(&first.id)
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER remove_saved_payroll AFTER UPDATE ON payroll_records BEGIN DELETE FROM payroll_records WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let input = UpdatePayrollRecordInput {
            id: first.id.clone(),
            company_id: "c1".into(),
            employee_id: "e1".into(),
            period: "2026-11".into(),
            base_salary: 500.0,
            bonus: None,
            tax_amount: None,
            social_personal: None,
        };
        assert!(payroll::update_payroll_record(input, state.clone())
            .await
            .is_err());
        let net: Option<f64> =
            sqlx::query_scalar("SELECT net_salary FROM payroll_records WHERE id=?")
                .bind(&first.id)
                .fetch_optional(db.pool())
                .await
                .unwrap();
        assert_eq!(
            net,
            Some(0.27),
            "readback failure must roll back the whole payroll edit"
        );
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "personnel batch fixture");
    }
    #[tokio::test]
    async fn personnel_inputs_validate_employee_dates_and_status_without_changing_foreign_rows() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        for (status, date) in [("unknown", "2026-11-01"), ("在职", "2026-02-30")] {
            let input = CreateEmployeeInput {
                company_id: "c1".into(),
                employee_code: "new".into(),
                name: "新增人员".into(),
                id_no: None,
                department: None,
                position: None,
                mobile: None,
                entry_date: Some(date.into()),
                employment_status: Some(status.into()),
            };
            assert!(employees::create_employee(input, state.clone())
                .await
                .is_err());
        }
        let foreign = UpdateEmployeeInput {
            id: "foreign".into(),
            company_id: "c1".into(),
            employee_code: "new".into(),
            name: "不可改写".into(),
            id_no: None,
            department: None,
            position: None,
            mobile: None,
            entry_date: None,
            employment_status: Some("离职".into()),
        };
        assert!(employees::update_employee(foreign, state.clone())
            .await
            .is_err());
        let name: String = sqlx::query_scalar("SELECT name FROM employees WHERE id='foreign'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(name, "同名人员");
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "employee validation fixture");
    }

    #[tokio::test]
    async fn personnel_inputs_keep_closed_foreign_and_failed_updates_unchanged() {
        let (db, path) = fixture().await;
        let app = tauri::test::mock_app();
        app.manage(db.clone());
        let state = app.state::<Database>();
        let payroll = payroll::create_payroll_record(payroll_input(0.29), state.clone())
            .await
            .unwrap();
        let social =
            social_security::create_social_security_record(social_input(0.03), state.clone())
                .await
                .unwrap();
        let deduction = special_deductions::create_special_deduction_record(
            deduction_input("2026-11"),
            state.clone(),
        )
        .await
        .unwrap();
        let mut foreign_payroll = payroll_input(100.0);
        foreign_payroll.employee_id = "foreign".into();
        assert!(
            payroll::create_payroll_record(foreign_payroll, state.clone())
                .await
                .unwrap_err()
                .contains("人员")
        );
        let mut foreign_social = social_input(100.0);
        foreign_social.employee_id = "foreign".into();
        assert!(
            social_security::create_social_security_record(foreign_social, state.clone())
                .await
                .unwrap_err()
                .contains("人员")
        );
        sqlx::query("UPDATE accounting_periods SET status='closed' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        let salary_update = || UpdatePayrollRecordInput {
            id: payroll.id.clone(),
            company_id: "c1".into(),
            employee_id: "e1".into(),
            period: "2026-11".into(),
            base_salary: 100.0,
            bonus: None,
            tax_amount: None,
            social_personal: None,
        };
        let social_update = || UpdateSocialSecurityRecordInput {
            id: social.id.clone(),
            company_id: "c1".into(),
            city: Some("不可改写".into()),
            contribution_base: 8000.0,
            company_amount: 1600.0,
            personal_amount: 400.0,
            fund_amount: 500.0,
        };
        assert!(
            payroll::update_payroll_record(salary_update(), state.clone())
                .await
                .unwrap_err()
                .contains("已结账")
        );
        assert!(
            social_security::update_social_security_record(social_update(), state.clone())
                .await
                .unwrap_err()
                .contains("已结账")
        );
        assert_eq!(
            payroll::get_payroll_records("c1".into(), "2026-11".into(), state.clone())
                .await
                .unwrap()[0]
                .net_salary,
            0.27
        );
        let mut other = salary_update();
        other.company_id = "c2".into();
        assert!(payroll::update_payroll_record(other, state.clone())
            .await
            .is_err());
        let mut other_social = social_update();
        other_social.company_id = "c2".into();
        assert!(
            social_security::update_social_security_record(other_social, state.clone())
                .await
                .is_err()
        );
        sqlx::query("UPDATE accounting_periods SET status='open' WHERE id='p1'")
            .execute(db.pool())
            .await
            .unwrap();
        for (month, amount) in [("2026-13", 1200.0), ("2026-11", f64::INFINITY)] {
            let invalid = UpdateSpecialDeductionRecordInput {
                id: deduction.id.clone(),
                company_id: "c1".into(),
                deduction_type: "子女教育".into(),
                start_month: month.into(),
                end_month: None,
                monthly_amount: amount,
                source: None,
            };
            assert!(
                special_deductions::update_special_deduction_record(invalid, state.clone())
                    .await
                    .is_err()
            );
        }
        sqlx::query("CREATE TRIGGER remove_saved_social AFTER UPDATE ON social_security_records BEGIN DELETE FROM social_security_records WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        assert!(
            social_security::update_social_security_record(social_update(), state.clone())
                .await
                .is_err()
        );
        let fund: Option<f64> =
            sqlx::query_scalar("SELECT fund_amount FROM social_security_records WHERE id=?")
                .bind(&social.id)
                .fetch_optional(db.pool())
                .await
                .unwrap();
        assert_eq!(fund, Some(0.04));
        sqlx::query("CREATE TRIGGER remove_saved_deduction AFTER UPDATE ON special_deduction_records BEGIN DELETE FROM special_deduction_records WHERE id=NEW.id; END").execute(db.pool()).await.unwrap();
        let changed = UpdateSpecialDeductionRecordInput {
            id: deduction.id.clone(),
            company_id: "c1".into(),
            deduction_type: "子女教育".into(),
            start_month: "2026-11".into(),
            end_month: None,
            monthly_amount: 900.0,
            source: None,
        };
        assert!(
            special_deductions::update_special_deduction_record(changed, state.clone())
                .await
                .is_err()
        );
        let amount: Option<f64> =
            sqlx::query_scalar("SELECT monthly_amount FROM special_deduction_records WHERE id=?")
                .bind(&deduction.id)
                .fetch_optional(db.pool())
                .await
                .unwrap();
        assert_eq!(amount, Some(1200.0));
        db.pool().close().await;
        crate::test_support::remove_test_data_dir(&path, "personnel update fixture");
    }
}
