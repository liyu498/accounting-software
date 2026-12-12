import Decimal from 'decimal.js'
import { readBrowserDocumentData, sumDocumentMoney, validateDocumentFields } from './documentRecordWorkflow.js'
import { validateScopedIds } from './financialSourceValidation.js'

export const orderStages = {
  purchase: { fulfillmentStatus: ['待入库', '部分入库', '已入库'], invoiceStatus: ['待收票', '部分收票', '已收票'], settlementStatus: ['未付款', '部分付款', '已付款'] },
  sales: { fulfillmentStatus: ['待出库', '部分出库', '已出库'], invoiceStatus: ['待开票', '部分开票', '已开票'], settlementStatus: ['未收款', '部分收款', '已收款'] },
}
export const orderLinked = row => Boolean(row.voucherId) || row.status === '已生成凭证'
export const sumOrderMoney = values => sumDocumentMoney(values)
export function validateOrderFields(row, period) {
  const type = row.orderType ?? row.order_type
  if (!orderStages[type]) throw new Error('订单类型必须为采购或销售')
  validateDocumentFields({ businessDate: row.businessDate ?? row.business_date, documentCode: row.orderNo ?? row.order_no, businessType: type, amount: row.amount }, period)
  if (typeof row.counterparty !== 'string' || !row.counterparty.trim() || typeof (row.goodsName ?? row.goods_name) !== 'string' || !(row.goodsName ?? row.goods_name).trim()) throw new Error('请填写往来单位和商品服务')
}
export function validateOrderCollection(rows, scope) {
  validateScopedIds(rows, scope.companyId)
  for (const row of rows) {
    if (row.period !== scope.period || row.orderType !== scope.orderType) throw new Error('订单不属于当前账期或业务类型')
    validateOrderFields(row, scope.period)
    for (const key of ['fulfillmentStatus', 'invoiceStatus', 'settlementStatus', 'status']) if (typeof row[key] !== 'string' || !row[key]) throw new Error('订单登记状态无效')
    for (const key of ['sourceDocument', 'voucherId', 'voucherNumber']) if (row[key] !== null && typeof row[key] !== 'string') throw new Error('订单登记字段无效')
  }
  if (new Set(rows.map(row => row.orderNo.trim())).size !== rows.length) throw new Error('订单编号重复')
  return rows
}
export function orderDraftFromRecord(row) {
  return { orderNo: row.orderNo, businessDate: row.businessDate, counterparty: row.counterparty, goodsName: row.goodsName, amount: new Decimal(row.amount).toString(), fulfillmentStatus: row.fulfillmentStatus, invoiceStatus: row.invoiceStatus, settlementStatus: row.settlementStatus, sourceDocument: row.sourceDocument || '' }
}
export function orderDraftInput(draft, scope) {
  const input = { ...draft, ...scope, orderNo: draft.orderNo.trim(), counterparty: draft.counterparty.trim(), goodsName: draft.goodsName.trim(), sourceDocument: draft.sourceDocument.trim() || undefined, amount: draft.amount.trim() ? Number(draft.amount) : NaN }
  validateOrderFields(input, scope.period)
  for (const [key, options] of Object.entries(orderStages[scope.orderType])) if (!options.includes(input[key])) throw new Error('请选择当前订单类型的有效履约、发票和结算登记状态')
  input.status = Object.entries(orderStages[scope.orderType]).every(([key, options]) => input[key] === options[2]) ? '已完成' : '处理中'
  return input
}
export function writeBrowserOrder(record, storage = globalThis.localStorage) {
  validateOrderCollection([record], { companyId: record.companyId, period: record.period, orderType: record.orderType })
  const data = readBrowserDocumentData(storage)
  const old = data.businessOrders.find(row => row.id === record.id)
  if (old && (old.companyId !== record.companyId || old.period !== record.period || old.orderType !== record.orderType)) throw new Error('原订单不属于当前账套、账期或类型')
  if (old && orderLinked(old)) throw new Error('订单已关联凭证，不可修改')
  if (data.businessOrders.some(row => row.id !== record.id && row.companyId === record.companyId && row.orderType === record.orderType && row.orderNo.trim() === record.orderNo.trim())) throw new Error('该订单编号已在当前账套同类型登记')
  const next = { ...old, ...record }
  storage.setItem('accounting-preview-document-business-data-v2', JSON.stringify({ ...data, businessOrders: [next, ...data.businessOrders.filter(row => row.id !== record.id)] }))
  return next
}
