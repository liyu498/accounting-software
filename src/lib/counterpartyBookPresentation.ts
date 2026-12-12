import { auxiliaryAmountKeys, auxiliaryGroupLabels, auxiliaryTotals } from './auxiliaryLedgerPresentation.ts'
import type { AuxiliaryBalanceRow } from '../stores/auxiliaryStore'
import type { CounterpartyBookInput, CounterpartyBookReport } from './counterpartyBookApi'

export function defaultCounterpartyScope(accounts: { code: string; name: string; parent_code: string | null }[], categories: { id: string; name: string }[], mode: 'receivable' | 'payable') {
  const accountsByName = accounts.filter(account => !account.parent_code && account.name === (mode === 'receivable' ? '应收账款' : '应付账款'))
  const categoriesByName = categories.filter(category => category.name === (mode === 'receivable' ? '客户' : '供应商'))
  return { account: accountsByName.length === 1 ? accountsByName[0].code : '', category: categoriesByName.length === 1 ? categoriesByName[0].id : '' }
}
export function filterCounterpartyRows(rows: AuxiliaryBalanceRow[], keyword: string, hideZero: boolean) {
  const query = keyword.trim().toLocaleLowerCase()
  return rows.filter(row => (!query || `${row.auxiliary_item_code} ${row.auxiliary_item_name}`.toLocaleLowerCase().includes(query))
    && (!hideZero || [row.beginning_debit, row.beginning_credit, row.period_debit, row.period_credit, row.ending_debit, row.ending_credit].some(amount => amount === null || amount !== 0)))
}
function validRows(rows: AuxiliaryBalanceRow[]) {
  if (rows.some(row => auxiliaryAmountKeys.some(key => row[key] === null ? ['period_debit', 'period_credit', 'cumulative_debit', 'cumulative_credit'].includes(key) : !Number.isFinite(row[key])))) throw new Error('往来账簿金额无效，请重新读取')
}
export function counterpartyBookExport(rows: AuxiliaryBalanceRow[], cumulative: boolean) {
  validRows(rows)
  const groups = [0, 1, ...(cumulative ? [2] : []), 3]
  const totals = auxiliaryTotals(rows)
  const keys = groups.flatMap(group => auxiliaryAmountKeys.slice(group * 2, group * 2 + 2))
  return {
    headers: ['单位编码', '往来单位', ...groups.flatMap(group => ['借方', '贷方'].map(side => `${auxiliaryGroupLabels[group]}${side}`))],
    headerGroups: groups.map((group, index) => ({ label: auxiliaryGroupLabels[group], startColumn: index * 2 + 2, endColumn: index * 2 + 3 })),
    rows: [...rows.map(row => [row.auxiliary_item_code, row.auxiliary_item_name, ...keys.map(key => row[key] ?? '待分配')]), ['筛选合计', '', ...keys.map(key => totals[key] ?? '待分配')]] as Array<Array<string | number>>,
  }
}
export function validateCounterpartyBook(report: CounterpartyBookReport, input: CounterpartyBookInput) {
  if (report.company_id !== input.company_id || report.period_id !== input.period_id || report.account_code !== input.account_code || report.category_id !== input.category_id || report.selected_item_id !== (input.item_id ?? null)) throw new Error('往来账簿响应与当前查询范围不一致')
  if (!Array.isArray(report.rows) || !Array.isArray(report.entries) || !Array.isArray(report.opening_issues) || !Number.isFinite(report.ledger_opening) || !Number.isFinite(report.ledger_ending)) throw new Error('往来账簿响应不完整')
  validRows(report.rows)
  if (report.rows.some(row => row.account_code !== input.account_code || typeof row.auxiliary_item_id !== 'string')) throw new Error('往来单位明细与科目范围不一致')
  if (new Set(report.rows.map(row => row.auxiliary_item_id)).size !== report.rows.length) throw new Error('往来账簿项目重复')
  if (report.entries.some(row => !Number.isFinite(row.debit) || !Number.isFinite(row.credit) || (row.balance !== null && !Number.isFinite(row.balance)))) throw new Error('往来明细金额无效')
}
