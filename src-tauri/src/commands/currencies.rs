use super::{
    auth::authenticated_actor,
    currency_settings::{self, ClosingRate, CurrencySettings, SaveClosingRateInput},
};
use crate::db::{Database, DbPool};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, sqlx::FromRow)]
pub struct Currency {
    pub id: String,
    pub company_id: String,
    pub code: String,
    pub name: String,
    pub exchange_rate: f64,
    pub is_base: i32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateCurrencyInput {
    pub company_id: String,
    pub code: String,
    pub name: String,
    pub exchange_rate: f64,
    pub is_base: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateCurrencyInput {
    pub id: String,
    pub company_id: String,
    pub code: Option<String>,
    pub name: Option<String>,
    pub exchange_rate: Option<f64>,
    pub is_base: Option<i32>,
    pub expected_currency: Option<Currency>,
}

#[tauri::command]
pub async fn get_currencies(
    company_id: String,
    db: State<'_, Database>,
) -> Result<Vec<Currency>, String> {
    let currencies: Vec<Currency> =
        sqlx::query_as("SELECT * FROM currencies WHERE company_id = ? ORDER BY is_base DESC, code")
            .bind(&company_id)
            .fetch_all(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;
    Ok(currencies)
}

#[tauri::command]
pub async fn create_currency(
    input: CreateCurrencyInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Currency, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    create_currency_record(input, db.pool(), &actor).await
}

async fn create_currency_record(
    input: CreateCurrencyInput,
    pool: &DbPool,
    actor: &str,
) -> Result<Currency, String> {
    currency_settings::save_definition(pool, None, input, None, actor).await
}

#[tauri::command]
pub async fn update_currency(
    input: UpdateCurrencyInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<Currency, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    update_currency_record(input, db.pool(), &actor).await
}

async fn update_currency_record(
    input: UpdateCurrencyInput,
    pool: &DbPool,
    actor: &str,
) -> Result<Currency, String> {
    let expected = input
        .expected_currency
        .ok_or("缺少币种原定义，请先刷新核对")?;
    let fields = CreateCurrencyInput {
        company_id: input.company_id,
        code: input.code.unwrap_or_else(|| expected.code.clone()),
        name: input.name.unwrap_or_else(|| expected.name.clone()),
        exchange_rate: input.exchange_rate.unwrap_or(expected.exchange_rate),
        is_base: Some(input.is_base.unwrap_or(expected.is_base)),
    };
    currency_settings::save_definition(pool, Some(&input.id), fields, Some(&expected), actor).await
}

#[tauri::command]
pub async fn delete_currency(
    id: String,
    company_id: String,
    expected_currency: Option<Currency>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    currency_settings::remove_definition(
        db.pool(),
        &id,
        &company_id,
        &expected_currency.ok_or("缺少币种原定义，请先刷新核对")?,
        &actor,
    )
    .await
}

#[tauri::command]
pub async fn get_currency_settings(
    company_id: String,
    db: State<'_, Database>,
) -> Result<CurrencySettings, String> {
    currency_settings::get_settings(db.pool(), &company_id).await
}
#[tauri::command]
pub async fn get_currency_closing_rates(
    company_id: String,
    period_id: String,
    db: State<'_, Database>,
) -> Result<Vec<ClosingRate>, String> {
    currency_settings::read_quotes(db.pool(), &company_id, &period_id).await
}
#[tauri::command]
pub async fn save_currency_closing_rate(
    input: SaveClosingRateInput,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<ClosingRate, String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    currency_settings::save_quote(db.pool(), input, &actor).await
}
#[tauri::command]
pub async fn delete_currency_closing_rate(
    company_id: String,
    expected_rate: ClosingRate,
    expected_currency: Option<Currency>,
    expected_base_currency: Option<Currency>,
    auth_token: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    let actor = authenticated_actor(db.pool(), &auth_token).await?;
    currency_settings::remove_quote(
        db.pool(),
        &company_id,
        &expected_rate,
        expected_currency,
        expected_base_currency,
        &actor,
    )
    .await
}

/// Calculate exchange rate difference at period end (期末调汇)
/// Returns a list of adjustment entries needed for foreign currency accounts
#[tauri::command]
pub async fn calculate_exchange_adjustment(
    company_id: String,
    period_id: String,
    db: State<'_, Database>,
) -> Result<Vec<ExchangeAdjustmentItem>, String> {
    let owned: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM accounting_periods WHERE id=? AND company_id=?")
            .bind(&period_id)
            .bind(&company_id)
            .fetch_one(db.pool())
            .await
            .map_err(|error| error.to_string())?;
    if owned != 1 {
        return Err("账期不存在或不属于当前账套".into());
    }
    let currencies: Vec<Currency> =
        sqlx::query_as("SELECT * FROM currencies WHERE company_id = ? AND is_base = 0")
            .bind(&company_id)
            .fetch_all(db.pool())
            .await
            .map_err(|e| format!("Database error: {}", e))?;

    if currencies.is_empty() {
        return Ok(vec![]);
    }

    let mut tx = db.pool().begin().await.map_err(|e| e.to_string())?;
    let context =
        super::currency_valuation_sources::read_sources(&mut tx, &company_id, &period_id).await?;
    let mut blockers = context.issues.clone();
    for row in &context.positions {
        if row.status == "blocked" {
            blockers.extend(
                row.issues
                    .iter()
                    .map(|i| format!("{}：{}", row.account_code, i)),
            );
        }
        if row.status == "manual" {
            blockers.push(format!(
                "{} 须按专项计量或差额政策人工处理",
                row.account_code
            ));
        }
    }
    blockers.sort();
    blockers.dedup();
    if !blockers.is_empty() {
        return Err(blockers.join("；"));
    }
    let mut result = Vec::new();
    for row in &context.positions {
        if row.status != "ready" {
            continue;
        }
        let currency = context
            .source
            .currencies
            .iter()
            .find(|c| Some(&c.id) == row.currency_id.as_ref())
            .ok_or("外币币种引用缺失")?;
        let account = context
            .source
            .accounts
            .iter()
            .find(|a| a.code == row.account_code)
            .ok_or("外币科目引用缺失")?;
        let quote = context
            .source
            .closing_rates
            .iter()
            .find(|q| q.currency_id == currency.id)
            .ok_or("期末汇率缺失")?;
        let difference = row.difference.ok_or("差额尚未核对")?;
        result.push(ExchangeAdjustmentItem {
            currency_code: currency.code.clone(),
            currency_name: currency.name.clone(),
            exchange_rate: quote.exchange_rate,
            account_code: account.code.clone(),
            account_name: account.name.clone(),
            original_balance: row.original_balance.ok_or("原币余额尚未核对")?,
            adjusted_balance: row.adjusted_balance.ok_or("折算余额尚未核对")?,
            difference,
            direction: if difference > 0.0 { "debit" } else { "credit" }.into(),
            auxiliary_items: row.auxiliary_items.clone(),
            source_fingerprint: context.fingerprint.clone(),
        });
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(result)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExchangeAdjustmentItem {
    pub currency_code: String,
    pub currency_name: String,
    pub exchange_rate: f64,
    pub account_code: String,
    pub account_name: String,
    pub original_balance: f64,
    pub adjusted_balance: f64,
    pub difference: f64,
    pub direction: String,
    pub auxiliary_items: Vec<super::currency_dimensions::Selection>,
    pub source_fingerprint: String,
}

#[cfg(test)]
mod tests {
    use super::{
        create_currency_record, update_currency_record, CreateCurrencyInput, UpdateCurrencyInput,
    };
    use crate::db::Database;

    async fn test_database(name: &str) -> (Database, std::path::PathBuf) {
        let data_dir = std::env::temp_dir().join(format!(
            "accounting-currency-{name}-test-{}",
            uuid::Uuid::new_v4()
        ));
        let database = Database::new(data_dir.clone())
            .await
            .expect("initializes test database");
        sqlx::query(
            "INSERT INTO companies (id, code, name) VALUES ('company-1', 'C001', '测试企业')",
        )
        .execute(database.pool())
        .await
        .expect("creates company");
        sqlx::query(
            "INSERT INTO currencies (id, company_id, code, name, exchange_rate, is_base) VALUES ('cny', 'company-1', 'CNY', '人民币', 1, 1)",
        )
        .execute(database.pool())
        .await
        .expect("creates base currency");
        (database, data_dir)
    }

    async fn cleanup(database: Database, data_dir: std::path::PathBuf) {
        database.pool().close().await;
        crate::test_support::remove_test_data_dir(&data_dir, "removes test data directory");
    }

    #[tokio::test]
    async fn failed_currency_creation_preserves_existing_base_currency() {
        let (database, data_dir) = test_database("create-rollback").await;
        sqlx::query(
            "CREATE TRIGGER reject_usd_currency BEFORE INSERT ON currencies WHEN NEW.code = 'USD' BEGIN SELECT RAISE(ABORT, 'forced currency failure'); END",
        )
        .execute(database.pool())
        .await
        .expect("installs failure trigger");

        let result = create_currency_record(
            CreateCurrencyInput {
                company_id: "company-1".to_string(),
                code: "USD".to_string(),
                name: "美元".to_string(),
                exchange_rate: 7.1,
                is_base: Some(0),
            },
            database.pool(),
            "currency-test-actor",
        )
        .await;
        assert!(
            result.unwrap_err().contains("forced currency failure"),
            "test must reach the actual insertion failure"
        );

        let base: i32 = sqlx::query_scalar("SELECT is_base FROM currencies WHERE id = 'cny'")
            .fetch_one(database.pool())
            .await
            .expect("reads original base currency");
        assert_eq!(base, 1);
        cleanup(database, data_dir).await;
    }

    #[tokio::test]
    async fn default_currency_quote_is_not_a_period_end_valuation_basis() {
        use tauri::Manager;
        let (database, data_dir) = test_database("missing-period-basis").await;
        sqlx::query("INSERT INTO currencies (id,company_id,code,name,exchange_rate,is_base) VALUES ('usd','company-1','USD','美元',7.1,0)").execute(database.pool()).await.unwrap();
        sqlx::query("INSERT INTO accounting_periods (id,company_id,period_year,period_month,start_date,end_date) VALUES ('p','company-1',2026,12,'2026-12-01','2026-12-31')").execute(database.pool()).await.unwrap();
        let app = tauri::test::mock_app();
        app.manage(database);
        let result = super::calculate_exchange_adjustment(
            "company-1".into(),
            "p".into(),
            app.state::<Database>(),
        )
        .await;
        assert!(
            result.is_err(),
            "default transaction quotes must not pretend to be configured closing quotes"
        );
        app.state::<Database>().pool().close().await;
        drop(app);
        crate::test_support::remove_test_data_dir(&data_dir, "remove closing-basis test data");
    }

    #[tokio::test]
    async fn valuation_policies_require_explicit_versioned_storage_without_seeded_classifications()
    {
        let (db, path) = test_database("explicit-valuation-policy").await;
        let tables:i64=sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='currency_account_policies'").fetch_one(db.pool()).await.unwrap();
        assert_eq!(
            tables, 1,
            "valuation policies need explicit period-versioned persistence"
        );
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currency_account_policies")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(n, 0, "account names must never seed classifications");
        cleanup(db, path).await;
    }

    #[tokio::test]
    async fn base_currency_switch_requires_dedicated_migration() {
        let (database, data_dir) = test_database("update-rollback").await;
        sqlx::query(
            "INSERT INTO currencies (id, company_id, code, name, exchange_rate, is_base) VALUES ('usd', 'company-1', 'USD', '美元', 7.1, 0)",
        )
        .execute(database.pool())
        .await
        .expect("creates alternate currency");
        let original = sqlx::query_as("SELECT * FROM currencies WHERE id='usd'")
            .fetch_one(database.pool())
            .await
            .unwrap();

        let result = update_currency_record(
            UpdateCurrencyInput {
                id: "usd".to_string(),
                company_id: "company-1".to_string(),
                code: None,
                name: None,
                exchange_rate: Some(1.0),
                is_base: Some(1),
                expected_currency: Some(original),
            },
            database.pool(),
            "currency-test-actor",
        )
        .await;
        assert!(result.unwrap_err().contains("迁移"));

        let states: Vec<(String, i32)> = sqlx::query_as(
            "SELECT id, is_base FROM currencies WHERE company_id = 'company-1' ORDER BY id",
        )
        .fetch_all(database.pool())
        .await
        .expect("reads currency states");
        assert_eq!(states, vec![("cny".to_string(), 1), ("usd".to_string(), 0)]);
        cleanup(database, data_dir).await;
    }

    #[tokio::test]
    async fn currency_definitions_reject_invalid_names_rates_and_base_switches() {
        let (database, data_dir) = test_database("definition-guards").await;
        for (name, exchange_rate, is_base) in [
            ("", 7.125, 0),
            ("美元", f64::INFINITY, 0),
            ("美元", f64::NAN, 0),
            ("美元", 7.123456789, 0),
            ("美元", 1000001.0, 0),
            ("美元", 1.0, 2),
            ("美元", 1.0, 1),
        ] {
            let result = create_currency_record(
                CreateCurrencyInput {
                    company_id: "company-1".into(),
                    code: "USD".into(),
                    name: name.into(),
                    exchange_rate,
                    is_base: Some(is_base),
                },
                database.pool(),
                "currency-test-actor",
            )
            .await;
            assert!(
                result.is_err(),
                "invalid definition accepted: {name} {exchange_rate} {is_base}"
            );
        }
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM currencies")
            .fetch_one(database.pool())
            .await
            .unwrap();
        assert_eq!(count, 1);
        cleanup(database, data_dir).await;
    }
}
