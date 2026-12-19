import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planTaxAutoCollection } from '../src/lib/taxAutoCollectionWorkflow.js'
import { agencyPipelineRoles, buildAgencyDispatchPayload, buildAgencyRolePipeline, classifyAgencyRolePipeline } from '../src/lib/agencyRolePipelineWorkflow.js'

const company = { id: 'c1', tax_type: 'general', accounting_system: 'small_enterprise' }
const period = { id: 'p1', company_id: 'c1', period_year: 2026, period_month: 11 }
const scope = { companyId: company.id, period: '2026-11' }
const invoice = (id, invoiceType, amount, taxAmount, status = 'verified', more = {}) => ({
  id, invoiceNo: id, companyId: company.id, periodId: period.id, invoiceType, amount, taxAmount, status, ...more,
})
const line = (item_name, current_amount, item_level = 1) => ({ item_name, current_amount, item_level })
const defaults = { surchargeRate: .12, surchargeHalfReduction: false, smallScaleExemptionEnabled: false, citEffectiveRate: .25 }
const sources = {
  company, period, invoices: [invoice('O1', 'output', 1000, 130), invoice('I1', 'input', 300, 39, 'matched')],
  payrollRecords: [], socialSecurityRecords: [], documentRecords: [],
  trialBalance: { items: [], is_balanced: true }, balanceSheet: { total_assets: 3142.03, is_balanced: true },
  incomeStatement: { items: [line('一、营业收入', 1000), line('减：营业成本', 600), line('管理费用', 100), line('其中：费用子项', 80, 2), line('减：所得税费用', 22)] },
  vouchers: [], existingTasks: [],
}
const plan = (extra = {}, options = {}) => planTaxAutoCollection({ ...sources, ...extra, options: { ...defaults, ...options } })
const rows = result => result.rows.map(row => row.input)
const fields = item => [item.taxableAmount, item.deductionAmount, item.payableAmount]

test('general VAT uses only scoped reviewed data and keeps excess input tax as a carryforward', () => {
  const baseline = plan({ invoices: [
    ...sources.invoices, invoice('ignored', 'output', 500, 65, 'verified', { periodId: 'prior' }),
    invoice('external', 'input', 500, 65, 'verified', { companyId: 'other' }),
  ] })
  assert.deepEqual(fields(rows(baseline)[0]), [1000, 39, 91])
  assert.equal(baseline.summary.carry, 0)
  const carry = plan({ invoices: [invoice('O1', 'output', 50, 6.5), invoice('I1', 'input', 400, 52.01, 'matched')] })
  assert.deepEqual(fields(rows(carry)[0]), [50, 52.01, 0])
  assert.equal(carry.summary.carry, 45.51)
  assert.match(rows(carry)[0].sourceSnapshot, /期末留抵税额 ¥45.51/)
  assert.deepEqual(fields(rows(carry)[1]), [0, 0, 0])
  assert.throws(() => plan({ company: { ...company, tax_type: null } }), /资格不明/)
})

test('small-scale VAT never deducts input tax; exemption requires explicit simulation', () => {
  const extra = { company: { ...company, tax_type: 'small' } }
  assert.deepEqual(fields(rows(plan(extra))[0]), [1000, 0, 130])
  const result = rows(plan(extra, { smallScaleExemptionEnabled: true }))
  assert.deepEqual(fields(result[0]), [1000, 0, 0])
  assert.match(result[0].sourceSnapshot, /显式选择.*口径模拟全额免征/)
  assert.equal(result[1].payableAmount, 0)
  assert.equal(rows(plan({}, { smallScaleExemptionEnabled: true }))[0].payableAmount, 91)
})

test('three surcharge rates and halfway relief use integer-cent rounding', () => {
  const extra = { invoices: [invoice('O1', 'output', 33.4, 3.34)] }
  for (const [surchargeRate, amount] of [[.12, .4], [.10, .33], [.06, .2]]) {
    assert.deepEqual(fields(rows(plan(extra, { surchargeRate }))[1]), [3.34, 0, amount])
  }
  assert.deepEqual(fields(rows(plan(extra, { surchargeRate: .10, surchargeHalfReduction: true }))[1]), [3.34, .17, .16])
  assert.throws(() => plan(extra, { surchargeRate: .11 }), /口径/)
})

test('payroll and social summaries stay scoped; stamp tax rounds per document', () => {
  const payroll = { ...scope, baseSalary: 1000.02, bonus: 65.01, socialPersonal: 120.01, taxAmount: 33.02 }
  const social = { ...scope, contributionBase: 4211.42, companyAmount: 300.03, personalAmount: 121.04, fundAmount: 294.13 }
  const result = rows(plan({
    payrollRecords: [payroll, { ...payroll, period: '2026-10' }],
    socialSecurityRecords: [social, { ...social, companyId: 'other' }],
    documentRecords: [
      { ...scope, stampTaxRate: .005, amount: 1 }, { ...scope, stampTaxRate: .005, amount: 1 },
      { ...scope, stampTaxRate: null, amount: 42 }, { ...scope, stampTaxRate: 0, amount: 20 },
      { ...scope, stampTaxRate: .1, amount: 2, period: '2026-10' },
    ],
  }))
  assert.deepEqual(fields(result[2]), [1065.03, 120.01, 33.02])
  assert.deepEqual(fields(result[3]), [4211.42, 0, 421.07])
  assert.match(result[3].sourceSnapshot, /公积金 ¥294.13 单列/)
  assert.deepEqual(fields(result[4]), [2, 0, .02])
})

test('income uses current operating amounts, not subtotals, prior year or income tax expenses; fallback is transparent', () => {
  const registered = rows(plan())[5]
  assert.deepEqual(fields(registered), [1000, 700, 75])
  assert.match(registered.sourceSnapshot, /本地预估测算.*利润表取数.*会计利润 ¥300.00/)
  const entry = (account_code, period_debit, period_credit, is_detail = true) => ({ account_code, period_debit, period_credit, is_detail })
  const fallback = rows(plan({
    incomeStatement: { items: [] },
    trialBalance: { is_balanced: true, items: [entry('5001', 0, 100.05), entry('5602', 120.15, 0, false), entry('560201', 120.15, 0), entry('1002', 3000, 0)] },
  }, { citEffectiveRate: .05 }))[5]
  assert.deepEqual(fields(fallback), [100.05, 120.15, 0])
  assert.match(fallback.sourceSnapshot, /科目余额表损益估算.*会计利润 ¥-20.10/)
})

test('source risks propagate to draft inputs; finance is untaxed and final tasks never enter writes', () => {
  const result = plan({
    invoices: [...sources.invoices, invoice('P1', 'input', 40, 1, 'pending'), invoice('R1', 'output', 40, 1, 'rejected')],
    vouchers: [
      { id: 'draft', company_id: company.id, period_id: period.id, status: 'draft' },
      { id: 'deleted', company_id: company.id, period_id: period.id, status: 'draft', is_deleted: 1 },
      { id: 'history', company_id: company.id, period_id: 'prior', status: 'draft' },
    ],
    trialBalance: { items: [], is_balanced: false }, balanceSheet: { total_assets: 3142.03, is_balanced: false },
    existingTasks: [
      { ...scope, taxType: '增值税及附加', formName: '增值税纳税申报表', declarationStatus: 'confirmed' },
      { ...scope, taxType: '印花税', formName: '印花税纳税申报表', declarationStatus: 'submitted' },
    ],
  })
  assert.equal(result.summary.locked, 2)
  assert.equal(result.summary.count, 5)
  assert.equal(result.summary.riskCount, 5)
  assert.deepEqual(result.risks.map(row => row.count), [2, 1, 2])
  assert.equal(result.rows[0].input, null)
  assert.equal(result.rows[4].input, null)
  const finance = rows(result)[6]
  assert.deepEqual(fields(finance), [3142.03, 0, 0])
  assert.equal(finance.riskCount, 5)
  assert.equal(finance.validationStatus, 'review_required')
  assert.match(finance.sourceSnapshot, /资产负债表不平衡、试算平衡表不平衡/)
  assert.ok(rows(result).filter(Boolean).every(row => row.collectStatus === 'collected' && row.declarationStatus === 'draft'))
})

const progress = {
  companyId: 'agency-1', period: '2026-11', invoiceCount: 3, invoicePendingCount: 0,
  voucherCount: 4, approvedVoucherCount: 4, taxTaskCount: 2, declaredTaxTaskCount: 2, paidTaxTaskCount: 2, riskCount: 0,
}
test('pipeline gives priority to risk, classifies every bucket and exposes ordered stage states and direct routes', () => {
  const cases = [
    [{ riskCount: 1, invoiceCount: 0 }, 'risk', '/risk-check', ['blocked', 'done', 'done', 'done']],
    [{ invoicePendingCount: 1, voucherCount: 0, taxTaskCount: 0 }, 'collect', '/invoices/output', ['active', 'pending', 'pending', 'pending']],
    [{ voucherCount: 0, taxTaskCount: 0 }, 'bookkeep', '/vouchers', ['done', 'active', 'pending', 'pending']],
    [{ approvedVoucherCount: 1, taxTaskCount: 0 }, 'review', '/vouchers', ['done', 'done', 'active', 'pending']],
    [{ paidTaxTaskCount: 1 }, 'tax', '/tax/workspace', ['done', 'done', 'done', 'active']],
    [{}, 'done', '/dashboard', ['done', 'done', 'done', 'done']],
  ]
  const inputs = cases.map(([fields], i) => ({ ...progress, ...fields, companyId: 'agency-' + i }))
  const result = buildAgencyRolePipeline(inputs)
  assert.deepEqual(result.counts, { all: 6, collect: 1, bookkeep: 1, review: 1, tax: 1, risk: 1, done: 1 })
  assert.deepEqual(result.rows.map(row => [row.main.key, row.main.path, row.stages.map(stage => stage.state)]), cases.map(row => row.slice(1)))
  assert.equal(classifyAgencyRolePipeline({ ...progress, taxTaskCount: 0 }).main.key, 'tax')
  assert.equal(classifyAgencyRolePipeline({ ...progress, declaredTaxTaskCount: 1 }).main.key, 'tax')
})

test('dispatch validates scope and maps the same local payload into existing cooperation records', () => {
  const targets = [{ ...progress }, { ...progress, companyId: 'agency-2', period: '2026-10' }]
  const draft = { role: 'review', owner: '复核员', recipient: '内勤', dueDate: '2026-12-31', note: ' 请核对\n原凭证 ' }
  const payload = buildAgencyDispatchPayload(targets, draft)
  assert.equal(payload.length, 2)
  assert.deepEqual(payload[1], { companyId: 'agency-2', materialType: agencyPipelineRoles[2].name, owner: '复核员',
    customerContact: '内勤', todoTitle: '审核结账岗｜2026-10｜截止 2026-12-31｜请核对 原凭证', replyStatus: 'pending' })
  assert.throws(() => buildAgencyDispatchPayload([progress, progress], draft), /重复/)
  assert.throws(() => buildAgencyDispatchPayload(targets, { ...draft, role: 'risk' }), /请选择岗位/)
  assert.throws(() => buildAgencyDispatchPayload(targets, { ...draft, dueDate: '2026-11-31' }), /有效截止日期/)
  assert.throws(() => buildAgencyDispatchPayload(targets, { ...draft, note: ' ' }), /催办说明/)
})
