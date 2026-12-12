import Decimal from 'decimal.js'
import { validateScopedIds } from './financialSourceValidation.js'

function cents(value, signed = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || (!signed && value < 0) || Math.abs(value) >= 1e11) throw new Error('人员资料金额无效')
  const scaled = new Decimal(value).times(100)
  const rounded = scaled.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
  if (scaled.minus(rounded).abs().gt(Number.EPSILON * Math.max(Math.abs(scaled.toNumber()), 1) * 8)) throw new Error('人员资料金额最多保留两位小数')
  return rounded.toNumber()
}
export function sumPersonnelMoney(values) {
  const total = values.reduce((sum, value) => sum.plus(cents(value, true)), new Decimal(0))
  if (!Number.isSafeInteger(total.toNumber())) throw new Error('人员资料金额合计超出范围')
  return total.div(100).toNumber()
}
export function payrollFigures(row) {
  const gross = cents(row.baseSalary) + cents(row.bonus)
  const deductions = cents(row.taxAmount) + cents(row.socialPersonal)
  return { gross: gross / 100, deductions: deductions / 100, net: (gross - deductions) / 100 }
}
function validMonth(value) {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new Error('人员资料月份无效')
}
export function validateEmployees(rows, companyId) {
  validateScopedIds(rows, companyId)
  for (const row of rows) {
    if (typeof row.employeeCode !== 'string' || !row.employeeCode.trim() || typeof row.name !== 'string' || !row.name.trim() || !['在职', '离职', '停用'].includes(row.employmentStatus)) throw new Error('人员编码、姓名或任职状态无效')
    for (const field of ['idNo', 'mobile', 'department', 'position', 'entryDate']) if (row[field] !== null && typeof row[field] !== 'string') throw new Error('人员档案字段无效')
    if (row.entryDate) {
      const date = new Date(row.entryDate + 'T00:00:00Z')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.entryDate) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== row.entryDate) throw new Error('人员入职日期无效')
    }
  }
  if (new Set(rows.map(row => row.employeeCode)).size !== rows.length) throw new Error('人员编码重复')
  return rows
}
function validateJoined(rows, scope, uniquePerson) {
  validateScopedIds(rows, scope.companyId)
  validateEmployees(scope.employees, scope.companyId)
  validMonth(scope.period)
  for (const row of rows) if (!scope.employees.some(person => person.id === row.employeeId) || typeof row.employeeName !== 'string' || !row.employeeName.trim()) throw new Error('记录人员不属于当前账套')
  if (uniquePerson && new Set(rows.map(row => row.employeeId)).size !== rows.length) throw new Error('本期人员记录重复')
}
export function validatePayroll(rows, scope) {
  validateJoined(rows, scope, true)
  for (const row of rows) {
    if (row.period !== scope.period) throw new Error('薪酬记录不属于当前账期')
    if (cents(row.netSalary, true) !== Math.round(payrollFigures(row).net * 100)) throw new Error('实发金额与工资及扣款不一致')
  }
  return rows
}
export function validateSocial(rows, scope) {
  validateJoined(rows, scope, true)
  for (const row of rows) {
    if (row.period !== scope.period) throw new Error('社保记录不属于当前账期')
    for (const field of ['contributionBase', 'companyAmount', 'personalAmount', 'fundAmount']) cents(row[field])
  }
  return rows
}
export function validateDeductions(rows, scope) {
  validateJoined(rows, scope, false)
  for (const row of rows) {
    validMonth(row.startMonth)
    if (row.endMonth) validMonth(row.endMonth)
    if (row.startMonth > scope.period || (row.endMonth && row.endMonth < scope.period)) throw new Error('扣除记录不在当前有效月份内')
    if (typeof row.deductionType !== 'string' || !row.deductionType.trim()) throw new Error('扣除项目无效')
    cents(row.monthlyAmount)
  }
  return rows
}
export function deductionEndsThisMonth(row, period) { return Boolean(row.endMonth && row.endMonth === period) }
export function employeeMissingFields(row) {
  return [['idNo', '证件号'], ['department', '部门'], ['position', '岗位'], ['mobile', '手机号'], ['entryDate', '入职日期']].filter(([key]) => !row[key]?.trim()).map(([, label]) => label)
}
export function personnelBatchLinks(rows) { return [...new Set(rows.map(row => row.voucherId).filter(value => typeof value === 'string' && value))] }
export function maskPersonnelValue(value) {
  if (!value) return '待补'
  const head = value.length > 8 ? 3 : 1
  const tail = value.length > 8 ? 4 : 1
  return value.length <= 2 ? '*'.repeat(value.length) : value.slice(0, head) + '*'.repeat(Math.max(4, value.length - head - tail)) + value.slice(-tail)
}
