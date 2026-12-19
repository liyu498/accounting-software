import assert from 'node:assert/strict'
import { test } from 'node:test'
import Decimal from 'decimal.js'
import { calculateCumulativeWithholdingIit, planPayrollBatch, planSocialSecurityBatch, previousMonthLabel, ytdPriorMonths } from '../src/lib/personnelBatchWorkflow.js'

const companyId = 'C1', period = '2026-03'
const person = (id, options = {}) => ({ id, companyId, name: '人员 ' + id, employeeCode: id, employmentStatus: '在职', entryDate: null, ...options })
const social = (employeeId, month = period, options = {}) => ({
  id: 's-' + employeeId + '-' + month, period: month, companyId, employeeId, city: '苏州',
  contributionBase: 1320.29, companyAmount: 80.02, personalAmount: 30.03, fundAmount: 50.04, voucherId: null, status: '待确认', ...options,
})
const payroll = (employeeId, month = period, options = {}) => ({
  id: 'p-' + employeeId + '-' + month, period: month, companyId, employeeId, baseSalary: 18000, bonus: 120,
  socialPersonal: 400, taxAmount: 100, voucherId: null, status: '待确认', ...options,
})
const defaults = { city: '苏州', contributionBase: '1.00', companyRate: '1.5', personalRate: '0.5', fundRate: '0.4' }
const people = ['A', 'B', 'C'].map(id => person(id))
const planSocial = (changes = {}) => planSocialSecurityBatch({
  companyId, period, employees: people, currentRecords: [], previousRecords: [], mode: 'copy_previous', defaults, ...changes,
})
const planPay = (changes = {}, options = {}) => planPayrollBatch({
  companyId, period, employees: people, currentRecords: [], previousRecords: [],
  ytdPriorRecords: [], currentSocialRecords: [], ytdSpecialDeductionsByPeriod: {},
  ...changes, options: { mode: 'copy_previous', ...options },
})

test('month helpers validate strict labels, handle a year boundary and enumerate only prior months of the year', () => {
  assert.equal(previousMonthLabel('2026-01'), '2025-12')
  assert.equal(previousMonthLabel('2026-11'), '2026-10')
  assert.deepEqual(ytdPriorMonths('2026-01'), [])
  assert.deepEqual(ytdPriorMonths('2026-05'), ['2026-01', '2026-02', '2026-03', '2026-04'])
  for (const value of ['2026-00', '2026-13', '0000-01', '2026-5', ' 2026-05', null]) {
    assert.throws(() => previousMonthLabel(value), /月份/)
    assert.throws(() => ytdPriorMonths(value), /月份/)
  }
})

test('social copies only eligible, missing employees and excludes other companies and disallowed dates or status', () => {
  const employees = [...people, person('left', { employmentStatus: '离职' }), person('off', { employmentStatus: '停用' }),
    person('future', { entryDate: '2026-04-01' }), person('other', { companyId: 'C2' })]
  const old = social('A', '2026-02')
  const result = planSocial({ employees, currentRecords: [social('B')], previousRecords: [old,
    social('B', '2026-02'), social('C', '2026-02', { companyId: 'C2' }), social('future', '2026-02')] })
  assert.deepEqual(result.rows.map(row => row.state), ['create', 'existing', 'missing', 'excluded', 'excluded', 'excluded'])
  assert.deepEqual(result.rows[0].input, { companyId, employeeId: 'A', period, city: old.city, contributionBase: old.contributionBase,
    companyAmount: old.companyAmount, personalAmount: old.personalAmount, fundAmount: old.fundAmount })
  assert.match(result.rows[2].reason, /上期无记录/)
})

test('explicit social percentage initialization rounds each field at the cent and blocks an entire linked batch', () => {
  const result = planSocial({ mode: 'rate_init' })
  assert.deepEqual(result.rows.map(row => [row.input.companyAmount, row.input.personalAmount, row.input.fundAmount]), Array(3).fill([.02, .01, 0]))
  assert.deepEqual(result.totals, { companyAmount: .06, personalAmount: .03, fundAmount: 0 })
  assert.throws(() => planSocial({ mode: 'rate_init', defaults: { ...defaults, city: '' } }), /城市/)
  assert.throws(() => planSocial({ mode: 'rate_init', defaults: { ...defaults, personalRate: '' } }), /显式费率/)
  assert.throws(() => planSocial({ mode: 'rate_init', defaults: { ...defaults, companyRate: 100.1 } }), /100%/)
  for (const row of [social('A', period, { voucherId: 'voucher' }), social('A', period, { status: '已生成凭证' })]) {
    const locked = planSocial({ currentRecords: [row], mode: 'rate_init' })
    assert.equal(locked.locked, true)
    assert.ok(locked.rows.every(item => item.input === null))
  }
})

const iit = (taxableCents, changes = {}) => calculateCumulativeWithholdingIit({
  ytdGrossCents: new Decimal(taxableCents).plus(500000), ytdSocialPersonalCents: 0,
  ytdSpecialDeductionCents: 0, ytdPaidTaxCents: 0, taxableMonths: 1, ...changes,
})
test('IIT correctly selects and crosses all seven brackets without floating-point boundary errors', () => {
  const brackets = [
    [3600000, .03, 0, 108000], [14400000, .10, 252000, 1188000], [30000000, .20, 1692000, 4308000],
    [42000000, .25, 3192000, 7308000], [66000000, .30, 5292000, 14508000], [96000000, .35, 8592000, 25008000],
  ]
  for (const [index, [amount, rate, quick, tax]] of brackets.entries()) {
    const exact = iit(amount)
    assert.deepEqual([exact.taxableIncomeCents, exact.rate, exact.quickDeductionCents, exact.currentTaxCents], [amount, rate, quick, tax])
    const next = iit(amount + 1)
    assert.equal(next.rate, brackets[index + 1]?.[1] ?? .45)
    assert.equal(next.currentTaxCents, tax)
  }
  assert.equal(iit(100000000).cumulativeTaxCents, 26808000)
  assert.equal(iit(50).currentTaxCents, 2)
})

test('IIT offsets historical withholding and floors excessive deductions or prior tax at zero', () => {
  assert.equal(iit(3600001, { ytdPaidTaxCents: 80000 }).currentTaxCents, 28000)
  assert.equal(iit(3600001, { ytdPaidTaxCents: 130000 }).currentTaxCents, 0)
  const result = iit(500000, { ytdSocialPersonalCents: 100000, ytdSpecialDeductionCents: 600000 })
  assert.deepEqual([result.taxableIncomeCents, result.cumulativeTaxCents, result.currentTaxCents], [0, 0, 0])
  for (const invalid of [{ ytdPaidTaxCents: -1 }, { ytdPaidTaxCents: .5 }, { taxableMonths: 0 }, { taxableMonths: 13 }]) {
    assert.throws(() => iit(12, invalid))
  }
})

test('payroll copies base salary without stale deductions, optional bonus, and skips existing or ineligible personnel', () => {
  const data = { employees: [...people, person('future', { entryDate: '2026-04-01' })], previousRecords: [
    payroll('A', '2026-02'), payroll('B', '2026-02'), payroll('future', '2026-02'),
  ], currentRecords: [payroll('B')] }
  const off = planPay(data)
  assert.deepEqual(off.rows.map(row => row.state), ['create', 'existing', 'missing', 'excluded'])
  assert.deepEqual([off.rows[0].input.bonus, off.rows[0].input.taxAmount, off.rows[0].input.socialPersonal], [0, 0, 0])
  assert.equal(planPay(data, { includePreviousBonus: true }).rows[0].values.netSalary, 18120)
})

test('payroll cumulative estimate uses observed salary months, only valid per-month deductions and current personal social insurance', () => {
  const deduction = { id: 'ded', companyId, employeeId: 'A', startMonth: '2026-01', endMonth: '2026-03', monthlyAmount: 1000 }
  const additional = { ...deduction, id: 'extra', startMonth: '2026-02', monthlyAmount: 500 }
  const result = planPay({
    previousRecords: [payroll('A', '2026-02')],
    ytdPriorRecords: [
      payroll('A', '2026-01', { baseSalary: 19000, bonus: 0, socialPersonal: 800, taxAmount: 100 }),
      payroll('A', '2026-02', { bonus: 0, socialPersonal: 900, taxAmount: 200 }),
      payroll('A', '2025-12', { baseSalary: 300000 }), payroll('A', '2026-02', { companyId: 'C2', baseSalary: 90000 }),
    ],
    currentSocialRecords: [social('A', period, { personalAmount: 600 })],
    ytdSpecialDeductionsByPeriod: {
      '2026-01': [deduction, additional],
      '2026-02': [deduction, additional],
      '2026-03': [deduction, additional, { ...deduction, id: 'ended', endMonth: '2026-02' }],
    },
  }, { estimateCumulativeIit: true, syncSocialPersonal: true })
  const row = result.rows[0]
  assert.deepEqual([row.iit.taxableMonths, row.iit.ytdGrossCents, row.iit.ytdSpecialDeductionCents, row.iit.ytdSocialPersonalCents,
    row.iit.ytdPaidTaxCents, row.iit.taxableIncomeCents], [3, 5500000, 400000, 230000, 30000, 3370000])
  assert.deepEqual([row.input.taxAmount, row.input.socialPersonal, row.values.netSalary], [711, 600, 16689])
})

test('sync updates current unposted rows, preserves missing social values and does not propose negative net or posted changes', () => {
  const changes = { currentRecords: [payroll('A'), payroll('B', period, { baseSalary: 100, bonus: 0, taxAmount: 0, socialPersonal: 40 }), payroll('C')],
    currentSocialRecords: [social('A', period, { personalAmount: 500 }), social('B', period, { personalAmount: 120 })] }
  const plan = planPay(changes, { mode: 'sync_existing', syncSocialPersonal: true })
  assert.equal(plan.rows[0].input.id, changes.currentRecords[0].id)
  assert.equal(plan.rows[0].input.socialPersonal, 500)
  assert.equal(plan.rows[1].state, 'blocked')
  assert.equal(plan.rows[1].input, null)
  assert.equal(plan.rows[1].values.netSalary, undefined)
  assert.equal(plan.rows[2].values.socialPersonal, 400)
  assert.match(plan.rows[2].reason, /当期无社保记录，保留原值/)
  const locked = planPay({ ...changes, currentRecords: [...changes.currentRecords, payroll('D', period, { voucherId: 'posted' })] },
    { mode: 'sync_existing', syncSocialPersonal: true })
  assert.equal(locked.locked, true)
  assert.ok(locked.rows.every(row => !row.input))
})
