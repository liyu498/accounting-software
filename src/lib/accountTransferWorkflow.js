import Decimal from 'decimal.js'
import { validateScopedIds } from './financialSourceValidation.js'
import { accountMappingIssue, selectableAccountSubjects } from './companyAccountMapping.js'

export function transferErrorMessage(failure) {
  return String(failure instanceof Error ? failure.message : failure).replace(/^(?:Error:\s*)+/, '')
}
function cents(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1e11) throw new Error('转账金额必须有限、非负且小于一千亿元')
  const scaled = new Decimal(value).times(100)
  const rounded = scaled.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
  if (scaled.minus(rounded).abs().gt(Number.EPSILON * Math.max(Math.abs(scaled.toNumber()), 1) * 8)) throw new Error('转账金额最多保留两位小数')
  return rounded
}
export function transferFigures(row) {
  const amount = cents(row.amount); const fee = cents(row.fee)
  if (amount.lte(0) || amount.plus(fee).gte(1e13)) throw new Error('转账金额必须为正，转出合计须小于一千亿元')
  return { amount: amount.div(100).toNumber(), fee: fee.div(100).toNumber(), outflow: amount.plus(fee).div(100).toNumber() }
}
export function sumTransferMoney(values) {
  const result = values.reduce((sum, value) => sum.plus(cents(value)), new Decimal(0))
  if (!Number.isSafeInteger(result.toNumber())) throw new Error('转账合计超出范围')
  return result.div(100).toNumber()
}
export function validateTransferDate(value, period) {
  const parsed = new Date(value + 'T00:00:00Z')
  if (typeof period !== 'string' || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(period) || typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value || value.slice(0, 7) !== period) throw new Error('转账日期须为当前账期的有效日期')
}
export function validateTransfers(rows, scope) {
  validateScopedIds(rows, scope.companyId)
  for (const row of rows) {
    if (row.period !== scope.period) throw new Error('转账不属于当前账期')
    validateTransferDate(row.transferDate, scope.period); transferFigures(row)
    for (const key of ['fromAccount', 'toAccount', 'status']) if (typeof row[key] !== 'string' || !row[key].trim()) throw new Error('转账账户或状态无效')
    for (const key of ['fromAccountId', 'toAccountId', 'feeSubjectCode', 'voucherId']) if (row[key] !== null && row[key] !== undefined && (typeof row[key] !== 'string' || !row[key])) throw new Error('转账关联标识无效')
  }
  return rows
}
export function resolveTransferMapping(record, companyAccounts, subjects) {
  const companyId = record.companyId ?? record.company_id
  const fromId = record.fromAccountId ?? record.from_account_id
  const toId = record.toAccountId ?? record.to_account_id
  if (!fromId || !toId) throw new Error('历史转账待关联转出和转入账户，请先编辑完善')
  if (fromId === toId) throw new Error('转出和转入账户必须不同')
  const resolve = id => {
    const row = companyAccounts.find(row => row.id === id && row.company_id === companyId)
    if (!row || row.status !== '启用') throw new Error('转账账户不存在、不属于当前账套或已停用')
    const issue = accountMappingIssue(row, companyAccounts, subjects)
    if (issue) throw new Error('转账账户科目无效：' + issue)
    return row
  }
  const from = resolve(fromId); const to = resolve(toId)
  const fromName = record.fromAccount ?? record.from_account
  const toName = record.toAccount ?? record.to_account
  if ((fromName !== undefined && fromName !== from.account_name) || (toName !== undefined && toName !== to.account_name)) throw new Error('账户档案名称已变更，请编辑转账重新确认账户')
  if (from.subject_code === to.subject_code) throw new Error('转出和转入账户须关联独立科目')
  const feeCode = record.feeSubjectCode ?? record.fee_subject_code
  const feeSubject = record.fee > 0 ? selectableAccountSubjects(subjects, companyId).find(row => row.code === feeCode) : null
  if (record.fee > 0 && !feeSubject) throw new Error('请选择本账套已启用的手续费明细科目')
  return { from, to, feeSubject }
}
