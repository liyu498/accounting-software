import Decimal from 'decimal.js'
import type { AccountingPeriod, GeneralLedgerItem, TrialBalanceItem, TrialBalanceResult } from '../stores/periodStore'

export const balanceAmountKeys = ['opening_debit', 'opening_credit', 'period_debit', 'period_credit', 'cumulative_debit', 'cumulative_credit', 'closing_debit', 'closing_credit'] as const
export const balanceGroupLabels = ['期初余额', '本期发生额', '本年累计发生额', '期末余额']
export type BalanceAmountKey = typeof balanceAmountKeys[number]
export type LedgerFilters = {
  fromCode: string; toCode: string; minLevel: number; maxLevel: number
  hideZero: boolean; hideInactive: boolean; detailOnly: boolean; keyword: string
}
export const defaultLedgerFilters: LedgerFilters = {
  fromCode: '', toCode: '', minLevel: 1, maxLevel: 99,
  hideZero: false, hideInactive: false, detailOnly: false, keyword: '',
}
export function ledgerSum(values: number[]) {
  const result = values.reduce((sum, value) => {
    if (!Number.isFinite(value)) throw new Error('账簿金额无效，请重新取数')
    return sum.plus(value)
  }, new Decimal(0)).toDecimalPlaces(2).toNumber()
  if (!Number.isFinite(result)) throw new Error('账簿合计超出可显示范围')
  return result
}

export function ledgerPeriodRange<T extends Pick<AccountingPeriod, 'id' | 'company_id' | 'period_year' | 'period_month'>>(periods: T[], companyId: string, fromId: string, toId: string): T[] {
  const start = periods.find(period => period.id === fromId)
  const end = periods.find(period => period.id === toId)
  if (!start || !end || start.company_id !== companyId || end.company_id !== companyId) throw new Error('请选择当前账套的起止账期')
  const ordinal = (period: T) => period.period_year * 12 + period.period_month
  if (ordinal(start) > ordinal(end)) throw new Error('起始账期不能晚于截止账期')
  const range = periods.filter(period => period.company_id === companyId && ordinal(period) >= ordinal(start) && ordinal(period) <= ordinal(end)).sort((a, b) => ordinal(a) - ordinal(b))
  if (new Set(range.map(ordinal)).size !== range.length) throw new Error('区间内存在重复会计期间，请先修复账期')
  if (new Set(range.map(ordinal)).size !== ordinal(end) - ordinal(start) + 1) throw new Error('区间内缺少会计期间，请先补齐账期')
  return range
}

export function ledgerDetailTotals(items: TrialBalanceItem[]) {
  const leaves = items.filter(item => item.is_detail)
  return Object.fromEntries(balanceAmountKeys.map(key => [key, ledgerSum(leaves.map(item => item[key]))])) as Record<BalanceAmountKey, number>
}

export function aggregateLedgerBalances(reports: TrialBalanceResult[]): TrialBalanceResult {
  if (!reports.length) throw new Error('没有可汇总的账簿数据')
  const first = new Map(reports[0].items.map(item => [item.account_code, item]))
  const last = new Map(reports[reports.length - 1].items.map(item => [item.account_code, item]))
  const byPeriod = reports.map(report => new Map(report.items.map(item => [item.account_code, item])))
  const accounts = new Map(reports.flatMap(report => report.items.map(item => [item.account_code, item] as const)))
  const items = [...accounts.values()].map(item => {
    const opening = first.get(item.account_code), ending = last.get(item.account_code)
    const activity = byPeriod.map(accounts => accounts.get(item.account_code))
    return {
      ...item,
      opening_debit: opening?.opening_debit ?? 0, opening_credit: opening?.opening_credit ?? 0,
      period_debit: ledgerSum(activity.map(row => row?.period_debit ?? 0)),
      period_credit: ledgerSum(activity.map(row => row?.period_credit ?? 0)),
      cumulative_debit: ending?.cumulative_debit ?? 0, cumulative_credit: ending?.cumulative_credit ?? 0,
      closing_debit: ending?.closing_debit ?? 0, closing_credit: ending?.closing_credit ?? 0,
    }
  }).sort((a, b) => a.account_code.localeCompare(b.account_code, 'en'))
  const totals = ledgerDetailTotals(items)
  return {
    items,
    total_opening_debit: totals.opening_debit, total_opening_credit: totals.opening_credit,
    total_period_debit: totals.period_debit, total_period_credit: totals.period_credit,
    total_cumulative_debit: totals.cumulative_debit, total_cumulative_credit: totals.cumulative_credit,
    total_closing_debit: totals.closing_debit, total_closing_credit: totals.closing_credit,
    is_balanced: ['opening', 'period', 'closing'].every(key => Math.abs(totals[`${key}_debit`] - totals[`${key}_credit`]) < 0.01),
  }
}

export function filterLedgerBalances(items: TrialBalanceItem[], filters: LedgerFilters) {
  if (filters.fromCode && filters.toCode && filters.fromCode > filters.toCode) throw new Error('起始科目不能大于截止科目')
  if (filters.minLevel > filters.maxLevel) throw new Error('起始级次不能大于截止级次')
  const query = filters.keyword.trim().toLocaleLowerCase()
  return items.filter(item =>
    (!filters.fromCode || item.account_code >= filters.fromCode)
    && (!filters.toCode || item.account_code <= filters.toCode)
    && item.account_level >= filters.minLevel && item.account_level <= filters.maxLevel
    && (!filters.detailOnly || item.is_detail)
    && (!filters.hideZero || Math.abs(item.closing_debit - item.closing_credit) >= 0.005)
    && (!filters.hideInactive || Math.abs(item.period_debit) >= 0.005 || Math.abs(item.period_credit) >= 0.005)
    && (!query || `${item.account_code} ${item.account_name}`.toLocaleLowerCase().includes(query)))
}

export function accountSummaryRows(items: GeneralLedgerItem[]) {
  return items.map(item => ({
    code: item.account_code, name: item.account_name,
    voucherCount: new Set(item.entries.map(entry => entry.voucher_id).filter(Boolean)).size,
    values: [item.account_code, item.account_name, item.period_debit, item.period_credit] as Array<string | number>,
  }))
}

export function aggregateGeneralLedgers(reports: GeneralLedgerItem[][]): GeneralLedgerItem[] {
  if (!reports.length) return []
  const first = new Map(reports[0].map(item => [item.account_code, item]))
  const last = new Map(reports[reports.length - 1].map(item => [item.account_code, item]))
  const accounts = new Map(reports.flatMap(items => items.map(item => [item.account_code, item] as const)))
  const byPeriod = reports.map(items => new Map(items.map(item => [item.account_code, item])))
  return [...accounts.values()].map(item => {
    const opening = first.get(item.account_code), ending = last.get(item.account_code)
    const activity = byPeriod.map(accounts => accounts.get(item.account_code))
    return {
      ...item,
      opening_debit: opening?.opening_debit ?? 0, opening_credit: opening?.opening_credit ?? 0,
      period_debit: ledgerSum(activity.map(row => row?.period_debit ?? 0)),
      period_credit: ledgerSum(activity.map(row => row?.period_credit ?? 0)),
      closing_debit: ending?.closing_debit ?? 0, closing_credit: ending?.closing_credit ?? 0,
      entries: activity.flatMap(row => row?.entries || []),
    }
  }).sort((a, b) => a.account_code.localeCompare(b.account_code, 'en'))
}

export function balanceExportTable(items: TrialBalanceItem[], showCumulative: boolean) {
  const groups = [0, 1, ...(showCumulative ? [2] : []), 3]
  const headers = ['科目编码', '科目名称', ...groups.flatMap(() => ['借方', '贷方'])]
  const headerGroups = groups.map((group, index) => ({ label: balanceGroupLabels[group], startColumn: index * 2 + 2, endColumn: index * 2 + 3 }))
  const rows: Array<Array<string | number>> = items.map(item => [item.account_code, item.account_name, ...groups.flatMap(group => [item[balanceAmountKeys[group * 2]], item[balanceAmountKeys[group * 2 + 1]]])])
  if (items.some(item => item.is_detail)) {
    const totals = ledgerDetailTotals(items)
    rows.push(['', '末级科目合计', ...groups.flatMap(group => [totals[balanceAmountKeys[group * 2]], totals[balanceAmountKeys[group * 2 + 1]]])])
  }
  return { headers, headerGroups, rows }
}

export function multiColumnAnalysis(item: GeneralLedgerItem | undefined, direction: 'debit' | 'credit', selectedCodes: string[]) {
  const subjects = [...new Map((item?.entries || []).map(entry => [entry.source_account_code || item.account_code, { code: entry.source_account_code || item.account_code, name: entry.source_account_name || item.account_name }])).values()].sort((a, b) => a.code.localeCompare(b.code, 'en'))
  const selected = subjects.filter(subject => selectedCodes.includes(subject.code))
  const hasOther = subjects.some(subject => !selectedCodes.includes(subject.code))
  const columns = [...selected, ...(hasOther ? [{ code: '__other', name: '其他科目' }] : [])]
  const rows = (item?.entries || []).map((entry, index) => ({
    key: `${entry.voucher_id}-${index}`, voucherId: entry.voucher_id,
    date: entry.voucher_date, voucher: entry.voucher_number, summary: entry.summary,
    amounts: columns.map(column => entry.direction === direction && (column.code === (entry.source_account_code || item.account_code) || (column.code === '__other' && !selectedCodes.includes(entry.source_account_code || item.account_code))) ? entry.amount : 0),
    debit: entry.direction === 'debit' ? entry.amount : 0,
    credit: entry.direction === 'credit' ? entry.amount : 0,
  }))
  const totals = [...columns.map((_, index) => ledgerSum(rows.map(row => row.amounts[index]))), ledgerSum(rows.map(row => row.debit)), ledgerSum(rows.map(row => row.credit))]
  return { subjects, columns, rows, totals }
}

export type GeneralLedgerLine = { summary: string; debit: number | null; credit: number | null; direction: string; balance: number }
export type GeneralLedgerGroup = { code: string; name: string; period: string; canOpenDetail: boolean; lines: GeneralLedgerLine[] }
export const generalLedgerHeaders = ['科目编码', '科目名称', '期间', '摘要', '借方', '贷方', '方向', '余额']

export function generalLedgerGroups(items: GeneralLedgerItem[], trial: TrialBalanceResult | null, period: string): GeneralLedgerGroup[] {
  const cumulativeByCode = new Map(trial?.items.map(item => [item.account_code, item]))
  const balance = (debit: number, credit: number) => {
    const net = debit - credit
    return { direction: net > 0.005 ? '借' : net < -0.005 ? '贷' : '平', balance: Math.abs(net) }
  }
  return items.map(item => {
    const cumulative = cumulativeByCode.get(item.account_code)
    const closing = balance(item.closing_debit, item.closing_credit)
    return {
      code: item.account_code,
      name: item.account_name,
      period,
      canOpenDetail: Boolean(item.account_code),
      lines: [
        { summary: '期初余额', debit: null, credit: null, ...balance(item.opening_debit, item.opening_credit) },
        { summary: '本期合计', debit: item.period_debit, credit: item.period_credit, ...closing },
        { summary: '本年累计', debit: cumulative?.cumulative_debit ?? null, credit: cumulative?.cumulative_credit ?? null, ...closing },
      ],
    }
  })
}
export function generalLedgerExportRows(groups: GeneralLedgerGroup[]): Array<Array<string | number>> {
  return groups.flatMap(group => group.lines.map(line => [group.code, group.name, group.period, line.summary, line.debit ?? '', line.credit ?? '', line.direction, line.balance]))
}
