import Decimal from 'decimal.js'
import { sumDocumentMoney, validateDocumentFields } from './documentRecordWorkflow.js'
import { validateScopedIds } from './financialSourceValidation.js'

const key = 'accounting-preview-settlement-data-v1'
export const sumSettlementMoney = values => sumDocumentMoney(values)
export function settlementFigures(row) {
  const total = sumSettlementMoney([row.totalAmount]); const settled = sumSettlementMoney([row.settledAmount])
  if (row.settledAmount !== 0 && settled === 0) throw new Error('核销金额不可含不足一分的非零值')
  if (total <= 0 || settled > total) throw new Error('核销金额须介于零和单据总额之间，单据总额须大于零')
  const balance = new Decimal(total).minus(settled).toNumber()
  return { total, settled, balance, status: settled === 0 ? '待核销' : balance === 0 ? '已核销' : '部分核销' }
}
export function validateSettlementFields(row, period) {
  if (!['receivable', 'payable'].includes(row.settlementType)) throw new Error('核销类型必须为应收或应付')
  validateDocumentFields({ businessDate: row.settlementDate, documentCode: row.settlementNo, businessType: row.settlementType, amount: row.totalAmount }, period)
  if (typeof row.counterparty !== 'string' || !row.counterparty.trim()) throw new Error('请填写往来单位登记名称')
  return settlementFigures(row)
}
export function validateSettlementCollection(rows, scope) {
  validateScopedIds(rows, scope.companyId)
  const codes = new Set()
  return rows.map(row => {
    if ((scope.period && row.period !== scope.period) || row.settlementType !== scope.settlementType) throw new Error('核销登记不属于当前账期或应收应付类型')
    const figures = validateSettlementFields(row, row.period)
    // Legacy balances were stored after floating-point subtraction, including cancellation error.
    const tolerance = Number.EPSILON * Math.max(figures.total, figures.settled, 1) * 8
    if (!Number.isFinite(row.balanceAmount) || row.balanceAmount < 0 || row.balanceAmount >= 1e11 || new Decimal(row.balanceAmount).minus(figures.balance).abs().gt(tolerance)) throw new Error('核销剩余金额无效或与总额、累计核销登记不一致')
    const balance = figures.balance
    const code = row.settlementNo.trim()
    if (codes.has(code)) throw new Error('核销登记编号重复')
    codes.add(code)
    for (const field of ['invoiceNo', 'transactionNo', 'owner', 'sourceDocument']) if (row[field] !== null && typeof row[field] !== 'string') throw new Error('核销来源或经办人登记无效')
    if (typeof row.settlementMethod !== 'string' || typeof row.status !== 'string') throw new Error('核销方式或登记状态无效')
    return { ...row, totalAmount: figures.total, settledAmount: figures.settled, balanceAmount: balance }
  })
}
export function settlementDraftFromRecord(row) {
  return { settlementNo: row.settlementNo, settlementDate: row.settlementDate, counterparty: row.counterparty, invoiceNo: row.invoiceNo || '', transactionNo: row.transactionNo || '', totalAmount: String(row.totalAmount), settledAmount: String(row.settledAmount), settlementMethod: row.settlementMethod, owner: row.owner || '', sourceDocument: row.sourceDocument || '' }
}
export function settlementDraftInput(draft, scope) {
  const input = { ...scope, settlementNo: draft.settlementNo.trim(), settlementDate: draft.settlementDate, counterparty: draft.counterparty.trim(), invoiceNo: draft.invoiceNo.trim() || undefined, transactionNo: draft.transactionNo.trim() || undefined, owner: draft.owner.trim() || undefined, sourceDocument: draft.sourceDocument.trim() || undefined, settlementMethod: draft.settlementMethod.trim() || '待人工核销', totalAmount: draft.totalAmount.trim() ? Number(draft.totalAmount) : NaN, settledAmount: draft.settledAmount.trim() ? Number(draft.settledAmount) : NaN }
  const figures = validateSettlementFields(input, scope.period)
  return { ...input, totalAmount: figures.total, settledAmount: figures.settled, status: figures.status }
}
export function readBrowserSettlements(storage = globalThis.localStorage) {
  const text = storage.getItem(key)
  if (text === null) return []
  const data = JSON.parse(text)
  if (!Array.isArray(data) || data.some(row => !row || typeof row !== 'object')) throw new Error('浏览器核销登记无效')
  return data
}
export function writeBrowserSettlement(record, storage = globalThis.localStorage) {
  const [normalized] = validateSettlementCollection([record], { companyId: record.companyId, period: record.period, settlementType: record.settlementType })
  const data = readBrowserSettlements(storage)
  const previous = data.find(row => row.id === record.id)
  if (previous && (previous.companyId !== record.companyId || previous.period !== record.period || previous.settlementType !== record.settlementType)) throw new Error('原核销登记不属于当前账套、账期或类型')
  if (data.some(row => row.id !== record.id && row.companyId === record.companyId && row.settlementType === record.settlementType && row.settlementNo.trim() === record.settlementNo.trim())) throw new Error('该核销编号已在当前账套同类型登记')
  const next = { ...previous, ...normalized, status: settlementFigures(normalized).status }
  storage.setItem(key, JSON.stringify([next, ...data.filter(row => row.id !== record.id)]))
  return next
}

const settlementFields = [
  ['id', 'id'], ['companyId', 'company_id'], ['period', 'period'], ['settlementType', 'settlement_type'],
  ['settlementNo', 'settlement_no'], ['settlementDate', 'settlement_date'], ['counterparty', 'counterparty'],
  ['invoiceNo', 'invoice_no'], ['transactionNo', 'transaction_no'], ['totalAmount', 'total_amount'],
  ['settledAmount', 'settled_amount'], ['balanceAmount', 'balance_amount'], ['settlementMethod', 'settlement_method'],
  ['owner', 'owner'], ['status', 'status'], ['sourceDocument', 'source_document'], ['createdAt', 'created_at'], ['updatedAt', 'updated_at'],
]
const asRaw = row => Object.fromEntries(settlementFields.map(([camel, raw]) => [raw, row[camel]]))
const optional = value => typeof value === 'string' ? value.trim() || null : null

export function runBrowserSettlementCommand(storage, command, filters, { assertOpen, now, id }) {
  const rows = readBrowserSettlements(storage)
  if (command === 'get_settlement_records') {
    const { companyId, period, settlementType } = filters
    if (!optional(companyId) || !['receivable', 'payable'].includes(settlementType)) throw new Error('账套或核销类型无效')
    if (period != null && !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error('核销账期无效')
    return rows.filter(row => row.companyId === companyId && (period == null || row.period === period) && row.settlementType === settlementType)
      .sort((a, b) => b.settlementDate.localeCompare(a.settlementDate) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).map(asRaw)
  }
  const input = filters.input || {}
  const companyId = optional(input.company_id)
  const previous = command === 'update_settlement_record' && rows.find(row => row.id === input.id && row.companyId === companyId)
  if (command === 'update_settlement_record' && !previous) throw new Error('未找到当前账套的核销记录')
  const period = previous?.period || input.period
  assertOpen(companyId, period)
  const row = {
    id: previous?.id || id, companyId, period, settlementType: previous?.settlementType || input.settlement_type,
    settlementNo: optional(input.settlement_no), settlementDate: input.settlement_date, counterparty: optional(input.counterparty),
    invoiceNo: optional(input.invoice_no), transactionNo: optional(input.transaction_no), sourceDocument: optional(input.source_document),
    totalAmount: input.total_amount, settledAmount: input.settled_amount, owner: optional(input.owner),
    settlementMethod: optional(input.settlement_method) || '待人工核销', createdAt: previous?.createdAt || now, updatedAt: now,
  }
  const figures = validateSettlementFields(row, period)
  return asRaw(writeBrowserSettlement({ ...row, balanceAmount: figures.balance, status: figures.status }, storage))
}
