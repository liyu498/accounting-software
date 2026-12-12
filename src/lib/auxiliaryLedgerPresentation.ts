import Decimal from 'decimal.js'
import type { AuxiliaryBalanceRow, AuxiliaryLedgerRow } from '../stores/auxiliaryStore'

export const auxiliaryAmountKeys = ['beginning_debit', 'beginning_credit', 'period_debit', 'period_credit', 'cumulative_debit', 'cumulative_credit', 'ending_debit', 'ending_credit'] as const
export const auxiliaryGroupLabels = ['期初余额', '本期发生额', '本年累计发生额', '期末余额']
export const auxiliaryLedgerHeaders = ['日期', '凭证字号', '摘要', '会计科目', '借方', '贷方', '方向', '余额']

export function auxiliaryTotals(rows: AuxiliaryBalanceRow[]) {
  return Object.fromEntries(auxiliaryAmountKeys.map(key => [key, rows.some(row => row[key] === null) ? null : rows.reduce((sum, row) => sum.plus(row[key]!), new Decimal(0)).toDecimalPlaces(2).toNumber()])) as Record<typeof auxiliaryAmountKeys[number], number | null>
}
export function auxiliaryBalanceGroups(rows: AuxiliaryBalanceRow[]) {
  const groups = new Map<string, { id: string; code: string; name: string; rows: AuxiliaryBalanceRow[] }>()
  for (const row of rows) {
    const group = groups.get(row.auxiliary_item_id) || { id: row.auxiliary_item_id, code: row.auxiliary_item_code, name: row.auxiliary_item_name, rows: [] }
    group.rows.push(row)
    groups.set(group.id, group)
  }
  return [...groups.values()].map(group => ({ ...group, totals: auxiliaryTotals(group.rows) }))
}
export function auxiliaryBalanceExport(rows: AuxiliaryBalanceRow[]) {
  const totals = auxiliaryTotals(rows)
  return {
    headers: ['项目编码', '项目名称', '会计科目', ...auxiliaryGroupLabels.flatMap(group => [`${group}借方`, `${group}贷方`])],
    headerGroups: auxiliaryGroupLabels.map((label, index) => ({ label, startColumn: index * 2 + 3, endColumn: index * 2 + 4 })),
    rows: [...rows.map(row => [row.auxiliary_item_code, row.auxiliary_item_name, `${row.account_code} ${row.account_name}`, ...auxiliaryAmountKeys.map(key => row[key] ?? '待分配')]), ['合计', '', '', ...auxiliaryAmountKeys.map(key => totals[key] ?? '待分配')]] as Array<Array<string | number>>,
  }
}
export function auxiliaryLedgerExport(rows: AuxiliaryLedgerRow[]) {
  return rows.map(row => [row.date, row.voucher_number, row.summary, `${row.account_code} ${row.account_name}`.trim(), row.row_kind === 'opening' ? '' : row.debit, row.row_kind === 'opening' ? '' : row.credit, row.balance_direction, row.balance ?? '待分配'])
}
