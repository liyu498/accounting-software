import assert from 'node:assert/strict'
import test from 'node:test'

let workflow
try { workflow = await import('../src/lib/settlementRecordWorkflow.js') } catch { /* Missing behavior is asserted below. */ }
const row = { id: 'r1', companyId: 'c1', period: '2026-11', settlementType: 'receivable', settlementNo: 'YS1', settlementDate: '2026-11-12', counterparty: '登记客户', totalAmount: 0.3, settledAmount: 0.29, balanceAmount: 0.01, invoiceNo: 'FP1', transactionNo: 'LS1', settlementMethod: '人工登记', owner: '登记经办人', status: '部分核销', sourceDocument: '原始合同', createdAt: '', updatedAt: '' }
const scope = { companyId: 'c1', period: '2026-11', settlementType: 'receivable' }
test('settlement figures use exact cents, preserve zero and reject sub-cent, missing and over-settled amounts', () => {
  assert.ok(workflow, 'settlement workflow missing')
  assert.deepEqual(workflow.settlementFigures(row), { total: 0.3, settled: 0.29, balance: 0.01, status: '部分核销' })
  assert.deepEqual(workflow.settlementFigures({ ...row, settledAmount: 0 }), { total: 0.3, settled: 0, balance: 0.3, status: '待核销' })
  assert.equal(workflow.settlementFigures({ ...row, settledAmount: 0.3 }).status, '已核销')
  for (const change of [{ totalAmount: null }, { totalAmount: Infinity }, { settledAmount: 0.291 }, { totalAmount: 0 }, { settledAmount: -1 }, { settledAmount: 0.31 }, { settledAmount: 1e-20 }]) assert.throws(() => workflow.settlementFigures({ ...row, ...change }))
})
test('settlement collection enforces ownership, type, month, calendar dates and actual stored balance', () => {
  assert.ok(workflow)
  assert.equal(workflow.validateSettlementCollection([row], scope).length, 1)
  const legacyFloat = { ...row, balanceAmount: 0.3 - 0.29 }
  assert.equal(workflow.validateSettlementCollection([legacyFloat], scope)[0].balanceAmount, 0.01)
  const largeLegacy = { ...row, totalAmount: 99999999999.99, settledAmount: 99999999999.98, balanceAmount: 99999999999.99 - 99999999999.98 }
  assert.equal(workflow.validateSettlementCollection([largeLegacy], scope)[0].balanceAmount, 0.01)
  assert.throws(() => workflow.validateSettlementCollection([{ ...largeLegacy, balanceAmount: 0.02 }], scope))
  const prior = { ...row, id: 'prior', settlementNo: 'OLD', period: '2026-10', settlementDate: '2026-10-12' }
  assert.equal(workflow.validateSettlementCollection([row, prior], { ...scope, period: undefined }).length, 2)
  for (const change of [{ companyId: 'foreign' }, { settlementType: 'payable' }, { period: '2026-10' }, { settlementDate: '2026-11-31' }, { settlementDate: '2026-10-12' }, { balanceAmount: null }, { balanceAmount: 0.02 }]) assert.throws(() => workflow.validateSettlementCollection([{ ...row, ...change }], scope))
  assert.throws(() => workflow.validateSettlementCollection([row, { ...row, id: 'r2' }], scope), /编号/)
})
test('settlement drafts preserve source references and derive balances and status without trusting client status', () => {
  assert.ok(workflow)
  const draft = workflow.settlementDraftFromRecord(row)
  const input = workflow.settlementDraftInput({ ...draft, settledAmount: '0.30', status: '伪造状态' }, scope)
  assert.equal(input.totalAmount, 0.3); assert.equal(input.settledAmount, 0.3); assert.equal(input.status, '已核销')
  assert.equal(input.invoiceNo, 'FP1'); assert.equal(input.transactionNo, 'LS1'); assert.equal(input.sourceDocument, '原始合同'); assert.equal(input.owner, '登记经办人')
  assert.throws(() => workflow.settlementDraftInput({ ...draft, settlementDate: '2026-10-12' }, scope))
  assert.throws(() => workflow.settlementDraftInput({ ...draft, settledAmount: '' }, scope))
})
test('browser settlement writes retain other modes and unknown metadata and reject foreign updates or cross-period duplicate codes', () => {
  assert.ok(workflow)
  const values = new Map(); const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  const key = 'accounting-preview-settlement-data-v1'
  const payable = { ...row, id: 'p1', settlementType: 'payable' }
  storage.setItem(key, JSON.stringify([{ ...row, extra: 'retained' }, payable]))
  workflow.writeBrowserSettlement({ ...row, counterparty: '已修改' }, storage)
  const saved = JSON.parse(storage.getItem(key)); assert.equal(saved[0].extra, 'retained'); assert.equal(saved[1].id, 'p1')
  assert.throws(() => workflow.writeBrowserSettlement({ ...row, companyId: 'foreign' }, storage), /账套/)
  assert.throws(() => workflow.writeBrowserSettlement({ ...row, id: 'new', period: '2026-10', settlementDate: '2026-10-12' }, storage), /编号/)
  storage.setItem(key, '{bad'); assert.throws(() => workflow.readBrowserSettlements(storage))
  const quota = { getItem: () => '[]', setItem: () => { throw new Error('模拟存储失败') } }
  assert.throws(() => workflow.writeBrowserSettlement(row, quota), /模拟存储失败/)
})
