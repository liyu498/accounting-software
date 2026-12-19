import { taxPeriodPattern } from './taxWorkflow.js'

export const agencyPipelineRoles = [
  { key: 'collect', name: '收票采集岗', filter: '1 收票采集', short: '收票', path: '/invoices/output', action: '直达收票' },
  { key: 'bookkeep', name: '记账制证岗', filter: '2 记账制证', short: '制证', path: '/vouchers', action: '直达制证' },
  { key: 'review', name: '审核结账岗', filter: '3 审核结账', short: '审核', path: '/vouchers', action: '直达审核' },
  { key: 'tax', name: '计税申报岗', filter: '4 计税申报', short: '报税', path: '/tax/workspace', action: '直达报税' },
]
const risk = { key: 'risk', name: '风险阻断', filter: '风险阻断', path: '/risk-check', action: '直达风控' }
const done = { key: 'done', name: '本期已闭环', filter: '本期已闭环', path: '/dashboard', action: '查看总览' }
export const agencyPipelineFilters = [{ key: 'all', filter: '全部' }, ...agencyPipelineRoles, risk, done]

export function classifyAgencyRolePipeline(row) {
  const complete = [
    row.invoiceCount > 0 && row.invoicePendingCount === 0,
    row.voucherCount > 0,
    row.voucherCount > 0 && row.approvedVoucherCount >= row.voucherCount,
    row.taxTaskCount > 0 && row.declaredTaxTaskCount >= row.taxTaskCount && row.paidTaxTaskCount >= row.taxTaskCount,
  ]
  const next = complete.indexOf(false)
  const main = row.riskCount > 0 ? risk : next < 0 ? done : agencyPipelineRoles[next]
  const blocked = row.riskCount > 0 ? (next < 0 ? complete.length - 1 : next) : -1
  return {
    companyId: row.companyId, period: row.period, main,
    stages: agencyPipelineRoles.map((role, index) => ({ ...role,
      state: index === blocked ? 'blocked' : complete[index] ? 'done' : index === next ? 'active' : 'pending',
    })),
  }
}

export function buildAgencyRolePipeline(progressRows) {
  const rows = progressRows.map(classifyAgencyRolePipeline)
  const counts = Object.fromEntries(agencyPipelineFilters.map(({ key }) => [key, 0]))
  counts.all = rows.length
  for (const row of rows) counts[row.main.key]++
  return { rows, counts }
}

export function buildAgencyDispatchPayload(targets, { role, owner, recipient, dueDate, note }) {
  const job = agencyPipelineRoles.find(row => row.key === role)
  const date = new Date(dueDate + 'T00:00:00Z')
  if (!job || !Array.isArray(targets) || !targets.length) throw new Error('请选择岗位及至少一户正常账套')
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(dueDate) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== dueDate) throw new Error('请填写有效截止日期')
  const clean = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  const instructions = clean(note), responsible = clean(owner), contact = clean(recipient)
  if (!instructions || instructions.length > 200 || responsible.length > 60 || contact.length > 80) throw new Error('请填写 1 至 200 字催办说明，并核对责任人和接收人备注长度')
  const seen = new Set()
  return targets.map(target => {
    if (!clean(target.companyId) || seen.has(target.companyId) || !taxPeriodPattern.test(target.period)) throw new Error('派工账套重复或账期无效')
    seen.add(target.companyId)
    return {
      companyId: target.companyId, materialType: job.name, owner: responsible || undefined, customerContact: contact || undefined,
      todoTitle: `${job.name}｜${target.period}｜截止 ${dueDate}｜${instructions}`, replyStatus: 'pending',
    }
  })
}
