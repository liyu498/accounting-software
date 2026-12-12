import Decimal from 'decimal.js'
import type { InitialBalanceRow } from '../stores/periodStore'

type InitialLine = Pick<InitialBalanceRow, 'account_code' | 'account_name' | 'is_detail' | 'is_enabled' | 'opening_debit' | 'opening_credit'>
export function initialBalanceProblem(row: InitialLine) {
  if (!row.is_detail) return '不是末级科目'
  if (!row.is_enabled) return '科目已停用或不存在'
  const amounts = [row.opening_debit, row.opening_credit]
  if (amounts.some(value => !Number.isFinite(value) || !Number.isFinite(value * 100) || value < 0)) return '金额必须为非负有限数'
  if (amounts.some(value => Math.abs(value * 100 - Math.round(value * 100)) > 0.000001)) return '金额最多两位小数'
  if (row.opening_debit > 0 && row.opening_credit > 0) return '不能同时登记借贷两侧'
  return ''
}
export function initialBalanceTotals(rows: InitialLine[]) {
  if (rows.some(row => !Number.isFinite(row.opening_debit) || !Number.isFinite(row.opening_credit))) throw new Error('期初金额无效，请重新读取')
  const debit = rows.reduce((sum, row) => sum.plus(row.opening_debit), new Decimal(0)).toDecimalPlaces(2)
  const credit = rows.reduce((sum, row) => sum.plus(row.opening_credit), new Decimal(0)).toDecimalPlaces(2)
  return { debit: debit.toNumber(), credit: credit.toNumber(), difference: debit.minus(credit).abs().toNumber() }
}
export function initialBalanceExport(rows: InitialLine[]) {
  const totals = initialBalanceTotals(rows)
  return { headers: ['科目编码', '科目名称', '借方期初', '贷方期初'], rows: [...rows.map(row => [row.account_code, row.account_name, row.opening_debit, row.opening_credit]), ['登记金额合计', '', totals.debit, totals.credit]] as Array<Array<string | number>> }
}
