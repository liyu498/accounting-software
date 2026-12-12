use num_bigint::{BigInt, Sign};
use std::str::FromStr;

pub(crate) fn decimal_units(
    value: f64,
    label: &str,
    places: usize,
    limit: &str,
) -> Result<BigInt, String> {
    if !value.is_finite() {
        return Err(format!("{label}无效"));
    }
    let text = value.to_string();
    let unsigned = text.strip_prefix('-').unwrap_or(&text);
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    let fraction = fraction.trim_end_matches('0');
    if fraction.len() > places {
        return Err(format!("{label}精度无效"));
    }
    let units = BigInt::from_str(&format!(
        "{whole}{fraction}{}",
        "0".repeat(places - fraction.len())
    ))
    .map_err(|_| format!("{label}无效"))?;
    if units > BigInt::from_str(limit).unwrap() {
        return Err(format!("{label}精度或范围无效"));
    }
    Ok(if value.is_sign_negative() {
        -units
    } else {
        units
    })
}

pub(crate) fn validate_exchange_rate(rate: f64) -> Result<(), String> {
    let units = decimal_units(rate, "汇率", 8, "100000000000000")?;
    if units.sign() != Sign::Plus {
        return Err("汇率必须大于零".into());
    }
    Ok(())
}

pub(crate) fn base_value(units: &BigInt) -> Result<f64, String> {
    let negative = units.sign() == Sign::Minus;
    let magnitude = if negative { -units } else { units.clone() };
    let value = format!(
        "{}{}.{:02}",
        if negative { "-" } else { "" },
        &magnitude / 100_i32,
        &magnitude % 100_i32
    )
    .parse::<f64>()
    .map_err(|_| "本币合计金额无效")?;
    if decimal_units(value, "本币合计金额", 2, "99999999999999")? != *units {
        return Err("本币合计金额超出精度或范围".into());
    }
    Ok(value)
}

pub(crate) fn validate_currency_amount(
    currency: Option<&str>,
    original: Option<f64>,
    rate: Option<f64>,
    amount: f64,
) -> Result<(), String> {
    if currency.is_none_or(|value| value.trim().is_empty()) {
        return if original.is_some() || rate.is_some() {
            Err("原币金额和汇率必须关联外币币种".into())
        } else {
            Ok(())
        };
    }
    let original = decimal_units(
        original.ok_or("外币分录缺少原币金额，请核对补录")?,
        "原币金额",
        6,
        "999999999999999",
    )?;
    let rate = decimal_units(
        rate.ok_or("外币分录缺少汇率")?,
        "汇率",
        8,
        "100000000000000",
    )?;
    if original.sign() == Sign::NoSign || rate.sign() != Sign::Plus {
        return Err("原币金额不能为零，汇率必须大于零".into());
    }
    // Six original decimals + eight rate decimals -> base cents, ties away from zero.
    let product = original * rate;
    let negative = product.sign() == Sign::Minus;
    let magnitude = if negative { -product } else { product };
    let divisor = BigInt::from(1_000_000_000_000_i64);
    let rounded: BigInt = (magnitude + &divisor / 2_i32) / divisor;
    let expected = if negative { -rounded } else { rounded };
    let actual = decimal_units(amount, "本币金额", 2, "99999999999999")?;
    if expected.sign() == Sign::NoSign || actual != expected {
        return Err("本币金额与原币金额按汇率折算不一致".into());
    }
    Ok(())
}

pub(crate) async fn ensure_foreign_currency(
    currency: Option<&str>,
    company: &str,
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), String> {
    let Some(id) = currency else {
        return Ok(());
    };
    let owned: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM currencies WHERE id=? AND company_id=? AND is_base=0",
    )
    .bind(id)
    .bind(company)
    .fetch_one(connection)
    .await
    .map_err(|error| error.to_string())?;
    if owned != 1 {
        return Err("外币币种不存在、为本位币或不属于当前账套".into());
    }
    Ok(())
}
