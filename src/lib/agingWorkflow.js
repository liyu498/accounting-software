import { buildCounterpartyDetail } from './counterpartyReportWorkflow.js'

export const agingBucketLabels = ['0-30天', '31-60天', '61-90天', '90天以上', '未到登记日']
function dateNumber(value) {
  const date = new Date(`${value}T00:00:00Z`)
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error('账龄日期无效')
  return date.getTime() / 86400000
}
function money(value) { if (!Number.isFinite(value) || Math.abs(value) > 1e15) throw new Error('账龄汇总金额超出范围'); return Math.round(value * 100) / 100 }
export function buildAgingReport(records, { companyId, asOfDate, threshold }) {
  const asOf = dateNumber(asOfDate)
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 36500) throw new Error('账龄阈值须为 0 至 36500 天')
  if (!Array.isArray(records) || records.some(row => row.companyId !== companyId || !['receivable', 'payable'].includes(row.settlementType))) throw new Error('账龄资料不属于当前账套或类型')
  if (records.some(row => typeof row.id !== 'string' || !row.id) || new Set(records.map(row => row.id)).size !== records.length) throw new Error('核销单据标识无效或重复')
  const all = [...buildCounterpartyDetail(records, 'receivable'), ...buildCounterpartyDetail(records, 'payable')]
  const groups = new Map()
  const rows = []
  let receivable = 0; let payable = 0; let overThreshold = 0; let future = 0
  for (const record of all) {
    const elapsed = asOf - dateNumber(record.settlementDate)
    if (record.balanceAmount === 0) continue
    const days = elapsed < 0 ? null : elapsed
    const bucket = days === null ? 4 : days <= 30 ? 0 : days <= 60 ? 1 : days <= 90 ? 2 : 3
    const name = record.counterparty.trim() || '未指定往来单位'
    const key = JSON.stringify([record.settlementType, name])
    const attention = record.status === '异常'
    const row = { record, days, bucket, groupKey: key, attention, overThreshold: days !== null && days > threshold ? record.balanceAmount : 0 }
    rows.push(row)
    const group = groups.get(key) || { key, name, type: record.settlementType, count: 0, balance: 0, buckets: [0, 0, 0, 0, 0], overThreshold: 0 }
    group.count += 1; group.balance = money(group.balance + record.balanceAmount)
    group.buckets[bucket] = money(group.buckets[bucket] + record.balanceAmount)
    group.overThreshold = money(group.overThreshold + row.overThreshold)
    groups.set(key, group)
    if (record.settlementType === 'receivable') receivable = money(receivable + record.balanceAmount)
    else payable = money(payable + record.balanceAmount)
    overThreshold = money(overThreshold + row.overThreshold)
    if (days === null) future = money(future + record.balanceAmount)
  }
  rows.sort((a, b) => (b.days ?? -1) - (a.days ?? -1) || a.record.id.localeCompare(b.record.id))
  return { rows, groups: [...groups.values()].sort((a, b) => b.balance - a.balance || a.key.localeCompare(b.key)), metrics: { receivable, payable, overThreshold, future } }
}
