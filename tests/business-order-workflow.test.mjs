import assert from 'node:assert/strict'
import test from 'node:test'
import { buildBusinessVoucherPrefill } from '../src/lib/businessVoucherSourceWorkflow.js'

const row = { id: 'o1', companyId: 'c1', period: '2026-11', orderType: 'purchase', orderNo: 'CG1', businessDate: '2026-11-12', counterparty: '测试供应商', goodsName: '测试材料', amount: 0.29, fulfillmentStatus: '待入库', invoiceStatus: '待收票', settlementStatus: '未付款', sourceDocument: '原始合同', voucherId: null, voucherNumber: null, status: '处理中', createdAt: '', updatedAt: '' }
const scope = { companyId: 'c1', period: '2026-11', orderType: 'purchase' }

test('order voucher prefill rejects sub-cent money and invalid or cross-month calendar dates', () => {
  for (const change of [{ amount: 0.001 }, { amount: 0.291 }, { amount: Infinity }, { businessDate: '2026-11-31' }, { businessDate: '2026-10-12' }, { counterparty: '' }, { goodsName: '' }]) {
    assert.throws(() => buildBusinessVoucherPrefill({ kind: 'business_order', record: { ...row, ...change }, accounts: [], periodLabel: '2026-11' }), undefined, JSON.stringify(change))
  }
})

let workflow
try { workflow = await import('../src/lib/businessOrderWorkflow.js') } catch { /* Behavior is asserted below. */ }
test('order collection rejects foreign scopes, duplicate codes and damaged amounts instead of silently dropping rows', () => {
  assert.ok(workflow, 'order workflow missing')
  assert.equal(workflow.validateOrderCollection([row], scope).length, 1)
  for (const change of [{ companyId: 'c2' }, { orderType: 'sales' }, { period: '2026-10' }, { amount: null }, { amount: -1 }, { fulfillmentStatus: null }]) assert.throws(() => workflow.validateOrderCollection([{ ...row, ...change }], scope))
  assert.throws(() => workflow.validateOrderCollection([row, { ...row, id: 'o2' }], scope), /编号/)
  assert.equal(workflow.sumOrderMoney([0.29, 0.01]), 0.3)
})
test('order draft stages are mode-specific and aggregate completion is derived rather than trusted', () => {
  assert.ok(workflow)
  const draft = workflow.orderDraftFromRecord(row)
  const input = workflow.orderDraftInput({ ...draft, fulfillmentStatus: '已入库', invoiceStatus: '已收票', settlementStatus: '已付款' }, scope)
  assert.equal(input.status, '已完成'); assert.equal(input.amount, 0.29); assert.equal(input.sourceDocument, '原始合同')
  assert.throws(() => workflow.orderDraftInput({ ...draft, fulfillmentStatus: '已出库' }, scope))
  assert.equal(workflow.orderLinked({ ...row, voucherId: 'real-id', status: '处理中' }), true)
})
test('browser order writes retain documents and unknown metadata and enforce company-wide typed order numbers', () => {
  assert.ok(workflow)
  const values = new Map(); const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  const key = 'accounting-preview-document-business-data-v2'
  storage.setItem(key, JSON.stringify({ documentRecords: [{ id: 'keep-document' }], businessOrders: [{ ...row, legacyMetadata: 'retain' }], extra: 'keep' }))
  workflow.writeBrowserOrder({ ...row, counterparty: '已修改' }, storage)
  const saved = JSON.parse(storage.getItem(key))
  assert.equal(saved.documentRecords[0].id, 'keep-document'); assert.equal(saved.extra, 'keep'); assert.equal(saved.businessOrders[0].legacyMetadata, 'retain')
  assert.throws(() => workflow.writeBrowserOrder({ ...row, id: 'other', period: '2026-12', businessDate: '2026-12-01' }, storage), /编号/)
  assert.throws(() => workflow.writeBrowserOrder({ ...row, companyId: 'foreign' }, storage), /账套/)
  storage.setItem(key, JSON.stringify({ ...saved, businessOrders: [{ ...row, voucherId: 'real-id', status: '处理中' }] }))
  assert.throws(() => workflow.writeBrowserOrder(row, storage), /凭证/)
  storage.setItem(key, '{bad'); assert.throws(() => workflow.writeBrowserOrder(row, storage))
})
