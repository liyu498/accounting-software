import assert from 'node:assert/strict'
import test from 'node:test'

let workflow
try { workflow = await import('../src/lib/personnelWorkflow.js') } catch { /* Fails explicitly until implemented. */ }
const employees = ['e1', 'e2'].map((id, index) => ({ id, companyId: 'c1', employeeCode: 'E00' + (index + 1), name: '同名人员', department: '财务部', position: '会计', idNo: null, mobile: null, entryDate: '2026-11-01', employmentStatus: index ? '离职' : '在职' }))
const payroll = { id: 'p1', companyId: 'c1', period: '2026-11', employeeId: 'e1', employeeName: '同名人员', baseSalary: 0.29, bonus: 0.01, taxAmount: 0.01, socialPersonal: 0.02, netSalary: 0.27, voucherId: null, status: '待确认' }
const scope = { companyId: 'c1', period: '2026-11', employees }

test('payroll amounts preserve exact cents and do not silently coerce invalid input', () => {
  assert.ok(workflow, 'personnel workflow is missing')
  assert.deepEqual(workflow.payrollFigures(payroll), { gross: 0.3, deductions: 0.03, net: 0.27 })
  for (const value of [null, '', '0.29', Infinity, NaN, -1, 0.001, 1e11]) assert.throws(() => workflow.payrollFigures({ ...payroll, baseSalary: value }), /金额/)
})
test('personnel joins use exact company and employee IDs, retaining inactive and same-name records', () => {
  assert.ok(workflow)
  assert.equal(workflow.validateEmployees(employees, 'c1').length, 2)
  assert.equal(workflow.validatePayroll([{ ...payroll, employeeId: 'e2' }], scope).length, 1)
  for (const row of [{ ...payroll, companyId: 'other' }, { ...payroll, employeeId: 'missing' }, { ...payroll, period: '2026-10' }, { ...payroll, netSalary: 0.28 }]) assert.throws(() => workflow.validatePayroll([row], scope))
  assert.throws(() => workflow.validatePayroll([payroll, { ...payroll, id: 'duplicate-person' }], scope), /重复/)
  assert.throws(() => workflow.validateEmployees([...employees, { ...employees[0], id: 'other-id' }], 'c1'), /重复/)
})
test('social contributions keep company, personal and unit housing amounts separate', () => {
  assert.ok(workflow)
  const row = { id: 's1', companyId: 'c1', period: '2026-11', employeeId: 'e2', employeeName: '同名人员', contributionBase: 0.29, companyAmount: 0.03, personalAmount: 0.02, fundAmount: 0.04, status: '待确认' }
  assert.equal(workflow.validateSocial([row], scope).length, 1)
  assert.equal(workflow.sumPersonnelMoney([row.companyAmount, row.fundAmount]), 0.07)
  for (const value of [null, NaN, Infinity, -1, 0.001]) assert.throws(() => workflow.validateSocial([{ ...row, companyAmount: value }], scope), /金额/)
})
test('deduction periods are exact calendar months and ending means this month, not all year', () => {
  assert.ok(workflow)
  const row = { id: 'd1', companyId: 'c1', employeeId: 'e1', employeeName: '同名人员', deductionType: '子女教育', startMonth: '2026-01', endMonth: '2026-11', monthlyAmount: 1200, source: '手工登记', status: '待确认' }
  assert.equal(workflow.validateDeductions([row], scope).length, 1)
  assert.equal(workflow.deductionEndsThisMonth(row, '2026-11'), true)
  assert.equal(workflow.deductionEndsThisMonth({ ...row, endMonth: '2026-12' }, '2026-11'), false)
  assert.equal(workflow.validateDeductions([{ ...row, endMonth: null }], scope).length, 1)
  for (const changed of [{ startMonth: '2026-13' }, { startMonth: '2026-1' }, { startMonth: '2026-12' }, { endMonth: '2026-10' }, { monthlyAmount: null }]) assert.throws(() => workflow.validateDeductions([{ ...row, ...changed }], scope))
})
test('missing personnel details are explicit and linked batch IDs never collapse to the first voucher', () => {
  assert.ok(workflow)
  assert.deepEqual(workflow.employeeMissingFields(employees[0]), ['证件号', '手机号'])
  assert.deepEqual(workflow.personnelBatchLinks([{ voucherId: 'v1' }, { voucherId: 'v2' }, { voucherId: 'v1' }, { voucherId: null }]), ['v1', 'v2'])
})
