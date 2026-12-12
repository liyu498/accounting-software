import type { ReportSnapshot } from './api'
import type { BalanceSheetResult, CashFlowResult, EquityChangeResult, IncomeStatementResult } from '../stores/periodStore'

type SnapshotContent =
  | { type: 'balance_sheet'; report: BalanceSheetResult }
  | { type: 'income_statement' | 'income_quarter'; report: IncomeStatementResult }
  | { type: 'cash_flow' | 'cash_flow_quarter'; report: CashFlowResult }
  | { type: 'equity_change'; report: EquityChangeResult }

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('快照结构无效')
  return value as Record<string, unknown>
}

function amounts(row: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    if (typeof row[key] !== 'number' || !Number.isFinite(row[key])) throw new Error('快照金额缺失或无效')
  }
}

export function readReportSnapshot(
  snapshot: Pick<ReportSnapshot, 'companyId' | 'periodId' | 'reportType' | 'snapshotJson'>,
  companyId: string,
  periodId: string,
  reportType: string,
): SnapshotContent {
  const payload = record(JSON.parse(snapshot.snapshotJson))
  if (payload.schemaVersion !== 1) throw new Error('不支持此快照数据版本')
  if (snapshot.companyId !== companyId || payload.companyId !== companyId) throw new Error('快照不属于当前账套')
  if (snapshot.periodId !== periodId || payload.periodId !== periodId) throw new Error('快照不属于当前账期')
  if (snapshot.reportType !== reportType || payload.reportType !== reportType) throw new Error('快照报表类型不匹配')
  const report = record(payload.report)
  if (report.period_id !== periodId) throw new Error('快照报表账期不匹配')
  for (const key of ['template_name', 'accounting_system', 'reporting_frequency']) {
    if (typeof report[key] !== 'string' || !report[key]) throw new Error('快照报表元数据不完整')
  }
  if (report.is_statutory !== true || !Array.isArray(report.items)) throw new Error('快照法定报表结构无效')
  let itemAmounts: string[]
  switch (reportType) {
    case 'balance_sheet':
      amounts(report, ['total_assets', 'total_liabilities', 'total_equity', 'opening_total_assets', 'opening_total_liabilities', 'opening_total_equity'])
      itemAmounts = ['opening_balance', 'ending_balance']
      break
    case 'income_statement': case 'income_quarter':
      amounts(report, ['current_period_total', 'year_to_date_total', 'comparative_period_total'])
      if (!['monthly_ytd', 'current_comparative', 'nonprofit_activity_matrix'].includes(String(report.column_basis))) throw new Error('快照利润表列口径无效')
      itemAmounts = ['current_amount', 'year_to_date', 'comparative_amount', 'current_unrestricted_amount', 'current_restricted_amount', 'ytd_unrestricted_amount', 'ytd_restricted_amount']
      break
    case 'cash_flow': case 'cash_flow_quarter':
      amounts(report, ['net_increase', 'net_increase_year_to_date', 'net_increase_comparative', 'opening_cash_balance', 'ending_cash_balance', 'cash_balance_change', 'reconciliation_difference', 'unmapped_cash_amount', 'unmapped_voucher_count', 'mapping_conflict_count'])
      if (!['monthly_ytd', 'current_comparative'].includes(String(report.column_basis))) throw new Error('快照现金流量表列口径无效')
      itemAmounts = ['current_amount', 'year_to_date', 'comparative_amount']
      break
    case 'equity_change':
      if (!['statutory_matrix', 'component_rows'].includes(String(report.layout)) || !Array.isArray(report.columns)) throw new Error('快照权益变动表结构无效')
      for (const column of report.columns) {
        const value = record(column)
        if (typeof value.column_code !== 'string' || typeof value.column_name !== 'string') throw new Error('快照权益组成项目无效')
      }
      itemAmounts = ['opening_balance', 'current_increase', 'current_decrease', 'ending_balance']
      break
    default: throw new Error('不支持此快照报表类型')
  }
  const validateItems = (items: unknown[]) => {
    for (const value of items) {
      const row = record(value)
      if (typeof row.item_code !== 'string' || typeof row.item_name !== 'string') throw new Error('快照报表项目无效')
      amounts(row, [...itemAmounts, 'item_level', 'is_total'])
      if (reportType === 'balance_sheet' && typeof row.section !== 'string') throw new Error('快照资产负债分类无效')
      if (reportType === 'equity_change') {
        for (const key of ['values', 'comparative_values']) {
          if (!Array.isArray(row[key]) || row[key].some(amount => typeof amount !== 'number' || !Number.isFinite(amount))) throw new Error('快照权益矩阵金额无效')
          if (report.layout === 'statutory_matrix' && row[key].length !== (report.columns as unknown[]).length) throw new Error('快照权益矩阵金额列数不一致')
        }
      }
      if (row.children !== undefined) {
        if (!Array.isArray(row.children)) throw new Error('快照下级项目无效')
        validateItems(row.children)
      }
    }
  }
  validateItems(report.items)
  return { type: reportType, report } as unknown as SnapshotContent
}
