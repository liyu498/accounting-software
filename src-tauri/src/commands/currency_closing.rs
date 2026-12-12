use super::{currency_amounts::base_value, currency_opening::cents, currency_valuation_sources};
use crate::db::AccountingPeriod;
use num_bigint::BigInt;
use sqlx::SqliteConnection;
use std::collections::BTreeSet;

pub(crate) async fn check(
    c: &mut SqliteConnection,
    company: &str,
    period: &str,
) -> Result<super::periods::AccountingReconciliationCheck, String> {
    let p: AccountingPeriod =
        sqlx::query_as("SELECT * FROM accounting_periods WHERE id=? AND company_id=?")
            .bind(period)
            .bind(company)
            .fetch_one(&mut *c)
            .await
            .map_err(|e| e.to_string())?;
    let relevant: i64 = sqlx::query_scalar(r#"
        SELECT EXISTS (
          SELECT 1 FROM vouchers v JOIN voucher_entries e ON e.voucher_id=v.id
          LEFT JOIN currencies cu ON cu.id=e.currency_id
          LEFT JOIN accounting_periods p ON p.id=v.period_id
          WHERE v.company_id=?1 AND v.status IN ('approved','reversed') AND COALESCE(v.is_deleted,0)=0
            AND ((e.currency_id IS NOT NULL AND (cu.id IS NULL OR cu.company_id<>?1 OR cu.is_base<>1 OR (SELECT COUNT(*) FROM currencies bc WHERE bc.company_id=?1 AND bc.is_base=1)<>1))
              OR (e.currency_id IS NULL AND (e.original_amount IS NOT NULL OR e.exchange_rate IS NOT NULL))
              OR v.currency_revaluation_batch_id IS NOT NULL)
            AND (p.id IS NULL OR p.company_id<>?1 OR p.start_date<=?2)
          UNION ALL SELECT 1 FROM currency_opening_sets s LEFT JOIN accounting_periods p ON p.id=s.period_id
            WHERE s.company_id=?1 AND (p.id IS NULL OR p.company_id<>?1 OR p.start_date<=?2)
              AND (NOT EXISTS(SELECT 1 FROM currencies cu WHERE cu.id=s.base_currency_id AND cu.company_id=?1 AND cu.is_base=1)
                OR (SELECT COUNT(*) FROM currencies bc WHERE bc.company_id=?1 AND bc.is_base=1)<>1
                OR EXISTS(SELECT 1 FROM currency_opening_lines l LEFT JOIN currencies cu ON cu.id=l.currency_id WHERE l.set_id=s.id AND (cu.id IS NULL OR cu.company_id<>?1 OR cu.is_base<>1)))
          UNION ALL SELECT 1 FROM currency_account_policies s LEFT JOIN accounting_periods p ON p.id=s.period_id
            WHERE s.company_id=?1 AND (p.id IS NULL OR p.company_id<>?1 OR p.start_date<=?2)
          UNION ALL SELECT 1 FROM currency_entry_attributions s LEFT JOIN accounting_periods p ON p.id=s.period_id
            WHERE s.company_id=?1 AND (p.id IS NULL OR p.company_id<>?1 OR p.start_date<=?2)
          UNION ALL SELECT 1 FROM currency_revaluation_batches s LEFT JOIN accounting_periods p ON p.id=s.period_id
            WHERE s.company_id=?1 AND (p.id IS NULL OR p.company_id<>?1 OR p.start_date<=?2)
        )"#).bind(company).bind(&p.start_date).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
    let mut result = super::periods::AccountingReconciliationCheck {
        code: "foreign_currency_closing".into(),
        name: "外币期末完整性".into(),
        source: "当前逐币种及辅助组合差额绝对额".into(),
        target: "未处理损益调汇差额".into(),
        source_amount: 0.0,
        target_amount: 0.0,
        difference: 0.0,
        status: "passed".into(),
        available: Some(true),
        detail: "未登记需核对的外币业务；币种目录本身不作为业务发生额".into(),
    };
    if relevant == 0 {
        return Ok(result);
    }
    let evaluated = async {
        let incomplete:i64=sqlx::query_scalar("SELECT COUNT(*) FROM vouchers v JOIN voucher_entries e ON e.voucher_id=v.id LEFT JOIN accounting_periods p ON p.id=v.period_id WHERE v.company_id=?1 AND v.status IN ('approved','reversed') AND COALESCE(v.is_deleted,0)=0 AND e.currency_id IS NULL AND (e.original_amount IS NOT NULL OR e.exchange_rate IS NOT NULL) AND (p.id IS NULL OR p.company_id<>?1 OR p.start_date<=?2)")
            .bind(company).bind(&p.start_date).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
        if incomplete!=0 {return Err("已记账分录的原币金额或汇率未关联币种，不能自动推算".into());}
        let orphaned:i64=sqlx::query_scalar("SELECT COUNT(*) FROM vouchers v LEFT JOIN currency_revaluation_batches b ON b.id=v.currency_revaluation_batch_id AND b.company_id=v.company_id AND (b.voucher_id=v.id OR b.reversal_voucher_id=v.id) LEFT JOIN accounting_periods p ON p.id=v.period_id WHERE v.company_id=?1 AND v.currency_revaluation_batch_id IS NOT NULL AND b.id IS NULL AND (p.id IS NULL OR p.company_id<>?1 OR p.start_date<=?2)")
            .bind(company).bind(&p.start_date).fetch_one(&mut *c).await.map_err(|e|e.to_string())?;
        if orphaned!=0 {return Err("受管调汇标识与实际批次关联不一致".into());}
        let book = currency_valuation_sources::read_sources(c, company, period).await?;
        let ids: Vec<String> = sqlx::query_scalar("SELECT b.id FROM currency_revaluation_batches b LEFT JOIN accounting_periods p ON p.id=b.period_id WHERE b.company_id=? AND (p.id IS NULL OR p.company_id<>b.company_id OR p.start_date<=?) ORDER BY b.id")
            .bind(company).bind(&p.start_date).fetch_all(&mut *c).await.map_err(|e|e.to_string())?;
        for id in ids { super::currency_revaluation_batches::detail_on(c, company, &id).await?; }
        let mut reasons: BTreeSet<String> = book.issues.into_iter().collect();
        let mut difference = BigInt::from(0);
        let mut known = true;
        for row in &book.positions {
            let currency=book.source.currencies.iter().find(|c|Some(c.id.as_str())==row.currency_id.as_deref()).map(|c|c.code.as_str()).unwrap_or("币种待核");
            let items=row.auxiliary_items.iter().map(|a|book.source.items.iter().find(|i|i.id==a.auxiliary_item_id&&i.category_id==a.auxiliary_category_id).map(|i|format!("{} {}",i.code,i.name)).unwrap_or_else(||format!("辅助项目待核 {}",a.auxiliary_item_id))).collect::<Vec<_>>();
            let label=format!("{} / {} / {}",row.account_code,currency,if items.is_empty(){"无辅助项目".into()}else{items.join(" / ")});
            match row.status.as_str() {
                "base" | "excluded" | "no_change" => {},
                "ready" => {
                    let amount = cents(row.difference.ok_or("外币差额缺失")?)?;
                    difference += if amount < 0.into() { -amount } else { amount };
                    reasons.insert(format!("{label}：损益调汇差额待处理"));
                },
                "manual" => { known=false; reasons.insert(format!("{label}：专项人工计量尚未完成正式复核")); },
                _ => { known=false; for issue in &row.issues { reasons.insert(format!("{label}：{issue}")); } if row.issues.is_empty() { reasons.insert(format!("{label}：外币来源未核清")); } },
            }
        }
        if !book.source.issues.is_empty() { known=false; }
        Ok::<_, String>((difference, known, reasons, book.positions.len()))
    }.await;
    match evaluated {
        Ok((difference, known, reasons, count)) => {
            result.source_amount = base_value(&difference)?;
            result.difference = result.source_amount;
            result.available = Some(known);
            if reasons.is_empty() {
                result.detail=format!("按当前实际来源重算 {count} 个币种/辅助组合，已知损益调汇差额为零；历史成本项目未自动重估");
            } else {
                result.status = "blocked".into();
                result.detail = reasons
                    .iter()
                    .take(8)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("；");
                if reasons.len() > 8 {
                    result.detail += &format!("；另有 {} 项，详见币种累计余额", reasons.len() - 8);
                }
            }
        }
        Err(error) => {
            result.status = "blocked".into();
            result.available = Some(false);
            result.detail = format!("外币来源或受管调汇记录未核清：{error}");
        }
    }
    Ok(result)
}
