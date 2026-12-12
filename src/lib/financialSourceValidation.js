import Decimal from 'decimal.js'

const finite = value => Number.isFinite(value) && Math.abs(value) <= 1e15
export function moneyDifference(left, right) {
  if (![left, right].every(finite)) throw new Error('比较金额无效或缺失')
  return new Decimal(left).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).minus(new Decimal(right).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)).toNumber()
}
function date(value) {
  const parsed = new Date(value + 'T00:00:00Z')
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error('单据日期无效')
}
export function validateScopedIds(rows, companyId) {
  if (!Array.isArray(rows) || rows.some(row => !row || row.companyId !== companyId)) throw new Error('资料不属于当前账套')
  if (rows.some(row => typeof row.id !== 'string' || !row.id || ['undefined', 'null'].includes(row.id)) || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('资料标识无效或重复')
  return rows
}
export function validateInvoiceCollection(rows, scope) {
  validateScopedIds(rows, scope.companyId)
  for (const row of rows) {
    if (row.periodId !== scope.periodId || row.invoiceType !== scope.type) throw new Error('发票不属于当前账期或进销项类型')
    date(row.invoiceDate)
    if (![row.amount, row.taxAmount, row.totalAmount].every(finite) || row.amount <= 0 || row.taxAmount < 0 || Math.abs(row.amount + row.taxAmount - row.totalAmount) >= 0.005 || (row.taxRate !== null && (!finite(row.taxRate) || row.taxRate < 0 || row.taxRate > 1))) throw new Error('发票金额无效或价税合计不一致')
    if (!['pending', 'verified', 'matched', 'rejected'].includes(row.status)) throw new Error('发票状态无效')
  }
  return rows
}
export function validateInvoiceLines(rows, invoice) {
  validateScopedIds(rows, invoice.companyId)
  if (new Set(rows.map(row => row.lineNo)).size !== rows.length) throw new Error('发票明细行号重复')
  let amount = 0; let tax = 0
  for (const row of rows) {
    if (row.invoiceId !== invoice.id || !Number.isInteger(row.lineNo) || row.lineNo <= 0) throw new Error('发票明细不属于当前发票或行号无效')
    if (typeof row.itemName !== 'string' || !row.itemName.trim() || ![row.amount, row.taxAmount].every(finite) || row.amount <= 0 || row.taxAmount < 0 || (row.taxRate !== null && (!finite(row.taxRate) || row.taxRate < 0 || row.taxRate > 1)) || (row.quantity !== null && (!finite(row.quantity) || row.quantity <= 0)) || (row.unitPrice !== null && (!finite(row.unitPrice) || row.unitPrice < 0))) throw new Error('发票明细金额或数量无效')
    amount += row.amount; tax += row.taxAmount
  }
  if (rows.length && (Math.abs(amount - invoice.amount) >= 0.005 || Math.abs(tax - invoice.taxAmount) >= 0.005)) throw new Error('发票明细合计与表头不一致')
  return rows
}
export function validateBankCollection(rows, scope) {
  validateScopedIds(rows, scope.companyId)
  for (const row of rows) {
    if (row.period !== scope.period) throw new Error('流水不属于当前账期')
    date(row.transactionDate)
    if (![row.incomeAmount, row.expenseAmount].every(finite) || row.incomeAmount < 0 || row.expenseAmount < 0 || (row.incomeAmount > 0) === (row.expenseAmount > 0) || (row.balance !== null && !finite(row.balance))) throw new Error('流水金额无效或收支方向冲突')
  }
  return rows
}
export function validateReconciliationCollection(rows, scope) {
  validateScopedIds(rows, scope.companyId)
  for (const row of rows) {
    if (row.period !== scope.period) throw new Error('对账记录不属于当前账期')
    date(row.reconciliationDate)
    if (![row.bankAmount, row.bookAmount, row.differenceAmount].every(finite) || row.bankAmount < 0 || row.bookAmount < 0 || Math.abs(row.bankAmount - row.bookAmount - row.differenceAmount) >= 0.005) throw new Error('对账金额无效或差异不一致')
  }
  return rows
}
