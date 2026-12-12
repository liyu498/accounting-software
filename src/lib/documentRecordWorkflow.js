import Decimal from 'decimal.js'
import { validateScopedIds } from './financialSourceValidation.js'

const storageKey = 'accounting-preview-document-business-data-v2'
export const documentTypes = {
  register: ['费用报销', '差旅报销', '业务招待', '收款票据', '付款票据', '商业汇票', '采购入库', '销售出库', '合同', '其他'],
  receipt: ['收款票据', '付款票据', '商业汇票'],
  expense: ['费用报销', '差旅报销', '业务招待'],
  contract: ['销售合同', '采购合同', '服务合同', '技术合同', '其他合同'],
}
export const documentAttachmentStates = ['待补附件', '附件齐全', '待复核', '已归档']
export const documentErrorMessage = failure => String(failure instanceof Error ? failure.message : failure).replace(/^(?:Error:\s*)+/, '')
export function belongsToDocumentMode(row, mode) {
  if (mode === 'register') return true
  if (mode === 'contract') return /合同/.test(row.businessType)
  return mode === 'expense' ? documentTypes.expense.includes(row.businessType) || /报销/.test(row.businessType) : /票据|收款|付款|汇票/.test(row.businessType)
}
export function documentReceiptKind(row) { return /收款/.test(row.businessType) ? '收款票据' : /付款/.test(row.businessType) ? '付款票据' : '商业及其他票据' }
function cents(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1e11) throw new Error('单据金额必须有限、非负且小于一千亿元')
  const scaled = new Decimal(value).times(100); const rounded = scaled.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
  if (scaled.minus(rounded).abs().gt(Number.EPSILON * Math.max(Math.abs(scaled.toNumber()), 1) * 8)) throw new Error('单据金额最多保留两位小数')
  return rounded
}
export function sumDocumentMoney(values) {
  const total = values.reduce((sum, value) => sum.plus(cents(value)), new Decimal(0))
  if (!Number.isSafeInteger(total.toNumber())) throw new Error('单据合计超出范围')
  return total.div(100).toNumber()
}
export function validateDocumentFields(row, period) {
  const date = row.businessDate ?? row.business_date
  const code = row.documentCode ?? row.document_code
  const type = row.businessType ?? row.business_type
  const parsed = new Date(date + 'T00:00:00Z')
  if (typeof period !== 'string' || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(period) || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date || date.slice(0, 7) !== period) throw new Error('业务日期须为当前账期的有效日期')
  if (typeof code !== 'string' || !code.trim() || typeof type !== 'string' || !type.trim()) throw new Error('请填写单据编号和业务类型')
  if (cents(row.amount).lte(0)) throw new Error('单据金额必须大于零')
  const rate = row.stampTaxRate ?? row.stamp_tax_rate
  if (rate !== undefined && rate !== null && (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1)) throw new Error('登记印花税率须为 0% 至 100% 之间的有限数值')
}
export function validateDocumentCollection(rows, scope) {
  validateScopedIds(rows, scope.companyId)
  for (const row of rows) {
    if (row.period !== scope.period) throw new Error('单据不属于当前账期')
    validateDocumentFields(row, scope.period)
    if (typeof row.attachmentStatus !== 'string' || !row.attachmentStatus || typeof row.status !== 'string' || !row.status) throw new Error('单据资料或登记状态无效')
    for (const key of ['partner', 'owner', 'stampTaxItem', 'voucherId', 'voucherNumber']) if (row[key] !== null && typeof row[key] !== 'string') throw new Error('单据登记字段无效')
  }
  if (new Set(rows.map(row => row.documentCode)).size !== rows.length) throw new Error('单据编号重复')
  return rows
}
export const documentLinked = row => Boolean(row.voucherId) || row.status === '已生成凭证'
export const documentMaterialsComplete = row => ['附件齐全', '已归档'].includes(row.attachmentStatus)
const recordKeys = ['id','companyId','period','businessDate','documentCode','businessType','partner','amount','owner','attachmentStatus','stampTaxItem','stampTaxRate','voucherId','voucherNumber','status','createdAt','updatedAt']
export function documentOriginalToRaw(row) {
  const rawKeys = ['id','company_id','period','business_date','document_code','business_type','partner','amount','owner','attachment_status','stamp_tax_item','stamp_tax_rate','voucher_id','voucher_number','status','created_at','updated_at']
  return Object.fromEntries(recordKeys.map((key,index) => [rawKeys[index], row[key]]))
}
export function assertDocumentOriginal(original, current) {
  if (!original || !current || recordKeys.some(key => JSON.stringify(original[key]) !== JSON.stringify(current[key]))) throw new Error('单据原定义已变化或缺失，请刷新后重新核对')
}
export function validateDocumentReceipt(input, saved, original) {
  try {
    validateDocumentCollection([saved], { companyId: input.companyId, period: input.period })
    for (const key of ['businessDate','documentCode','businessType','amount','attachmentStatus','partner','owner','stampTaxItem','stampTaxRate']) if ((saved[key] ?? null) !== (input[key] ?? null)) throw new Error('保存字段不同')
    if (original && ['id','companyId','period','voucherId','voucherNumber','status','createdAt'].some(key => (saved[key] ?? null) !== (original[key] ?? null))) throw new Error('原记录关联被改写')
    return saved
  } catch { const error = new Error('单据保存回读不一致，请刷新核对实际记录，勿重复保存'); error.name = 'DocumentReceiptError'; throw error }
}
export function documentTaxRateLabel(value) { return value == null ? '未登记' : new Decimal(value).times(100).toString() + '%' }
export function documentDraftFromRecord(row) {
  return { businessDate: row.businessDate, documentCode: row.documentCode, businessType: row.businessType, partner: row.partner || '', amount: String(row.amount), owner: row.owner || '', attachmentStatus: row.attachmentStatus, stampTaxItem: row.stampTaxItem || '', stampTaxRate: row.stampTaxRate == null ? '' : new Decimal(row.stampTaxRate).times(100).toString() }
}
export function documentDraftInput(draft, scope) {
  const stampTaxRate = draft.stampTaxRate.trim() ? new Decimal(draft.stampTaxRate).div(100).toNumber() : undefined
  const input = { companyId: scope.companyId, period: scope.period, businessDate: draft.businessDate, documentCode: draft.documentCode.trim(), businessType: draft.businessType.trim(), partner: draft.partner.trim() || undefined, amount: draft.amount.trim() ? Number(draft.amount) : NaN, owner: draft.owner.trim() || undefined, attachmentStatus: draft.attachmentStatus, stampTaxItem: draft.stampTaxItem.trim() || undefined, stampTaxRate }
  validateDocumentFields(input, scope.period)
  if (!documentAttachmentStates.includes(input.attachmentStatus)) throw new Error('请选择有效的资料状态登记')
  return input
}
export function readBrowserDocumentData(storage = globalThis.localStorage) {
  const text = storage.getItem(storageKey)
  if (text === null) return { documentRecords: [], businessOrders: [] }
  const data = JSON.parse(text)
  if (!data || typeof data !== 'object' || !Array.isArray(data.documentRecords) || !Array.isArray(data.businessOrders)) throw new Error('浏览器单据资料无效')
  return data
}
export function writeBrowserDocumentRecord(record, storage = globalThis.localStorage, original) {
  validateDocumentCollection([record], { companyId: record.companyId, period: record.period })
  const data = readBrowserDocumentData(storage)
  const existing = data.documentRecords.find(row => row.id === record.id)
  if (existing && (existing.companyId !== record.companyId || existing.period !== record.period)) throw new Error('原单据不属于当前账套或账期')
  if (existing && documentLinked(existing)) throw new Error('单据已关联凭证，不可修改')
  if (original !== undefined) assertDocumentOriginal(original, existing)
  if (data.documentRecords.some(row => row.id !== record.id && row.companyId === record.companyId && row.documentCode.trim() === record.documentCode.trim())) throw new Error('该单据编号已在当前账套登记')
  const next = { ...existing, ...record }
  storage.setItem(storageKey, JSON.stringify({ ...data, documentRecords: [next, ...data.documentRecords.filter(row => row.id !== record.id)] }))
  return next
}
