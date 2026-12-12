import assert from 'node:assert/strict'
import test from 'node:test'

let workflow
try { workflow = await import('../src/lib/documentRecordWorkflow.js') } catch { /* Missing behavior is asserted below. */ }
const row = { id: 'd1', companyId: 'c1', period: '2026-11', businessDate: '2026-11-12', documentCode: 'DOC-1', businessType: '业务招待', partner: '登记报销人', owner: '登记经办人', amount: 0.29, attachmentStatus: '待复核', stampTaxItem: '原登记税目', stampTaxRate: 0.0003, voucherId: null, voucherNumber: null, status: '待审核', createdAt: '', updatedAt: '' }
const scope = { companyId: 'c1', period: '2026-11' }

test('document domains include every offered expense type without reclassifying contracts as receipts', () => {
  assert.ok(workflow, 'document workflow is missing')
  for (const businessType of ['费用报销', '差旅报销', '业务招待']) assert.equal(workflow.belongsToDocumentMode({ ...row, businessType }, 'expense'), true)
  assert.equal(workflow.belongsToDocumentMode({ ...row, businessType: '商业汇票' }, 'receipt'), true)
  assert.equal(workflow.belongsToDocumentMode({ ...row, businessType: '合同' }, 'receipt'), false)
})
test('contract scope keeps explicit legacy contract types but never treats expense tax metadata as a contract', () => {
  assert.equal(workflow.belongsToDocumentMode({ ...row, businessType: '战略合作合同' }, 'contract'), true)
  assert.equal(workflow.belongsToDocumentMode(row, 'contract'), false)
  assert.equal(workflow.documentDraftFromRecord({ ...row, businessType: '战略合作合同', attachmentStatus: '附件齐全', stampTaxRate: 0 }).businessType, '战略合作合同')
})
test('document collection validates exact company, month, calendar dates, cents and registered rates', () => {
  assert.ok(workflow)
  assert.equal(workflow.validateDocumentCollection([row], scope).length, 1)
  assert.equal(workflow.sumDocumentMoney([0.29, 0.01]), 0.3)
  for (const change of [{ companyId: 'foreign' }, { period: '2026-10' }, { businessDate: '2026-11-31' }, { businessDate: '2026-10-01' }, { amount: null }, { amount: Infinity }, { amount: 0.001 }, { amount: 0 }, { stampTaxRate: NaN }, { stampTaxRate: -1 }, { stampTaxRate: 2 }]) assert.throws(() => workflow.validateDocumentCollection([{ ...row, ...change }], scope))
})
test('editing through specialized pages preserves stamp metadata and represents an unknown rate as unknown', () => {
  assert.ok(workflow)
  const draft = workflow.documentDraftFromRecord(row)
  assert.equal(draft.stampTaxRate, '0.03')
  const input = workflow.documentDraftInput({ ...draft, partner: '修改后的登记报销人' }, scope)
  assert.equal(input.stampTaxRate, 0.0003)
  assert.equal(input.stampTaxItem, '原登记税目')
  assert.equal(input.amount, 0.29)
  assert.equal(workflow.documentDraftFromRecord({ ...row, stampTaxRate: null }).stampTaxRate, '')
  assert.equal(typeof workflow.documentTaxRateLabel, 'function', 'exact registered-rate presentation is missing')
  assert.equal(workflow.documentTaxRateLabel(0.0007), '0.07%')
  assert.equal(workflow.documentTaxRateLabel(null), '未登记')
  assert.throws(() => workflow.documentDraftInput({ ...draft, stampTaxRate: '-1' }, scope))
})
test('browser document writes preserve orders, reject linked or foreign records and enforce company-wide document codes', () => {
  assert.ok(workflow)
  const values = new Map(); const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  const key = 'accounting-preview-document-business-data-v2'
  storage.setItem(key, JSON.stringify({ documentRecords: [row], businessOrders: [{ id: 'order-kept' }], extra: 'retained' }))
  workflow.writeBrowserDocumentRecord({ ...row, partner: '已修改' }, storage)
  const saved = JSON.parse(storage.getItem(key)); assert.equal(saved.documentRecords[0].partner, '已修改'); assert.equal(saved.businessOrders[0].id, 'order-kept'); assert.equal(saved.extra, 'retained')
  assert.throws(() => workflow.writeBrowserDocumentRecord({ ...row, id: 'new', period: '2026-12', businessDate: '2026-12-01' }, storage), /编号/)
  assert.throws(() => workflow.writeBrowserDocumentRecord({ ...row, companyId: 'foreign' }, storage), /账套/)
  storage.setItem(key, JSON.stringify({ ...saved, documentRecords: [{ ...row, voucherId: 'actual-link', status: '待审核' }] }))
  assert.throws(() => workflow.writeBrowserDocumentRecord(row, storage), /凭证/)
  storage.setItem(key, '{invalid'); assert.throws(() => workflow.readBrowserDocumentData(storage))
})
test('document original and receipt checks reject silent overwrites and inconsistent replies', () => {
  assert.equal(typeof workflow.assertDocumentOriginal, 'function')
  assert.throws(() => workflow.assertDocumentOriginal(row, { ...row, partner: '其他人已修改' }), /原定义/)
  assert.equal(typeof workflow.validateDocumentReceipt, 'function')
  const input = workflow.documentDraftInput({ ...workflow.documentDraftFromRecord(row), partner: '本次新登记' }, scope)
  assert.throws(() => workflow.validateDocumentReceipt(input, { ...row, partner: '错误回读' }, row), error => error.name === 'DocumentReceiptError')
  assert.equal(workflow.validateDocumentReceipt(input, { ...row, partner: '本次新登记' }, row).partner, '本次新登记')
})
