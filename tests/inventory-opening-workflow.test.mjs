import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcileInventoryOpening, inventoryOpeningScope, validateInventoryOpeningRows, finalizePreviewOpening, savePreviewOpening, openingKeys } from '../src/lib/inventoryOpeningWorkflow.js'
import { inventoryKeys } from '../src/lib/inventoryMasterWorkflow.js'

const scope = { companyId: 'c', periodId: 'p', period: '2026-01', startDate: '2026-01-01', status: 'open', openingPeriodId: 'p', openingPeriodLabel: '2026-01' }
const item = { id: 'i', companyId: 'c', inventorySubject: 'INV 库存商品', status: '启用', itemCode: 'I', itemName: '商品', unit: '箱' }
const warehouse = { id: 'w', companyId: 'c', status: '启用', warehouseName: '主仓' }
const row = { id: 'r', companyId: 'c', periodId: 'p', period: '2026-01', inventoryItemId: 'i', warehouseId: 'w', itemCode: 'I', itemName: '商品', warehouseName: '主仓', unit: '箱', inventorySubject: 'INV 库存商品', quantity: 2, amount: 0.29, status: '草稿', movementId: null, confirmedAt: null, confirmedBy: null, createdBy: '原登记人', createdAt: '原创建时间' }
const subject = { code: 'INV', name: '库存商品', company_id: 'c', is_detail: 1, is_enabled: 1, parent_code: null }
const ledger = [{ companyId: 'c', period: '2026-01', accountCode: 'INV', openingDebit: 0.28, openingCredit: 0 }]
const final = [{ companyId: 'c', period: '2026-01', finalizedAt: '2026-01-01' }]
function storage() {
  const data = new Map([[inventoryKeys.opening, [row]], [inventoryKeys.items, [item]], [openingKeys.warehouses, [warehouse]], [openingKeys.financial, ledger], [openingKeys.financialFinals, final], [openingKeys.periods, [{ id: 'p', company_id: 'c', period_year: 2026, period_month: 1, start_date: '2026-01-01', status: 'open' }]]].map(([k,v]) => [k, JSON.stringify(v)]))
  return { data, getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k) }
}

test('opening reconciliation uses cents per subject, never cancels opposite mismatches', () => {
  const result = reconcileInventoryOpening(scope, [row], [item], ledger, final, [], [], [subject])
  assert.equal(result.isReconciled, false); assert.equal(result.differenceAmount, 0.01); assert.equal(result.canFinalize, false)
  assert.deepEqual(result.subjects, [{ accountCode: 'INV', accountName: '库存商品', detailAmount: 0.29, ledgerAmount: 0.28, differenceAmount: 0.01 }])
  const offset = reconcileInventoryOpening(scope, [row, { ...row, id: 'r2', inventoryItemId: 'i2', inventorySubject: 'OTHER', amount: 0.28 }], [item], [...ledger, { ...ledger[0], accountCode: 'OTHER', openingDebit: 0.29 }], final, [], [], [subject])
  assert.equal(offset.differenceAmount, 0); assert.equal(offset.isReconciled, false)
  assert.throws(() => validateInventoryOpeningRows([{ ...row, amount: 1.001 }], scope), /两位小数/)
  assert.throws(() => validateInventoryOpeningRows([{ ...row, periodId: 'other' }], scope), /账期/)
})

test('opening scope respects configured enable month and closed or business locks', () => {
  const periods = [{ id: 'early', company_id: 'c', period_year: 2025, period_month: 12, start_date: '2025-12-01', status: 'open' }, { id: 'p', company_id: 'c', period_year: 2026, period_month: 1, start_date: '2026-01-01', status: 'open' }]
  assert.equal(inventoryOpeningScope({ id: 'c', enable_year: 2026, enable_month: 1 }, periods[0], periods, ledger, final).openingPeriodId, 'p')
  assert.equal(inventoryOpeningScope({ id: 'c' }, periods[0], periods, ledger, final).openingPeriodId, 'p')
  assert.equal(reconcileInventoryOpening({ ...scope, openingPeriodId: 'other' }, [], [], [], final, [], [], []).canEdit, false)
  assert.equal(reconcileInventoryOpening({ ...scope, status: 'closed' }, [], [], [], final, [], [], []).canFinalize, false)
  assert.equal(reconcileInventoryOpening(scope, [], [], [], final, [], [{ companyId: 'c', period: scope.period, status: '已核验' }], []).canEdit, false)
  assert.equal(reconcileInventoryOpening(scope, [], [], [], final, [], [], []).canFinalize, true, 'zero stock is allowed after financial finalization')
})

test('preview opening upsert preserves origin, rejects stale scope and linked subjects', () => {
  const store = storage()
  const updated = savePreviewOpening(scope, { inventoryItemId: 'i', warehouseId: 'w', quantity: 3, amount: 0.28 }, [subject], '实际操作人', store, 'r')
  assert.equal(updated.id, 'r'); assert.equal(updated.createdBy, '原登记人'); assert.equal(updated.updatedBy, '实际操作人')
  assert.throws(() => savePreviewOpening(scope, { inventoryItemId: 'i', warehouseId: 'changed', quantity: 3, amount: 0.28 }, [subject], '实际操作人', store, 'r'), /存货与仓库/)
  const parent = [{ ...subject, code: 'INV1', parent_code: 'INV' }]
  assert.throws(() => savePreviewOpening(scope, { inventoryItemId: 'i', warehouseId: 'w', quantity: 3, amount: 0.28 }, [subject, ...parent], '实际操作人', store, 'r'), /末级科目/)
})

test('preview confirmation rechecks live sources, has synchronous rollback and no financial voucher', () => {
  const store = storage()
  assert.throws(() => finalizePreviewOpening(scope, [subject], '实际操作人', store), /不一致/)
  store.setItem(openingKeys.financial, JSON.stringify([{ ...ledger[0], openingDebit: 0.29 }]))
  const before = new Map(store.data); const original = store.setItem; let failed = false
  store.setItem = (k,v) => { if (k === inventoryKeys.movements && !failed) { failed = true; throw new Error('模拟写入失败') } original(k,v) }
  assert.throws(() => finalizePreviewOpening(scope, [subject], '实际操作人', store), /模拟写入失败/)
  assert.deepEqual(store.data, before)
  store.setItem = original; finalizePreviewOpening(scope, [subject], '实际操作人', store)
  const movements = JSON.parse(store.getItem(inventoryKeys.movements))
  assert.equal(movements.length, 1); assert.equal(movements[0].movementDate, '2026-01-01'); assert.equal(movements[0].status, '已核验'); assert.equal(movements[0].unitCost, 0.145)
  assert.equal(JSON.parse(store.getItem(inventoryKeys.opening))[0].confirmedBy, '实际操作人')
  assert.equal(store.getItem('accounting-preview-vouchers-v1'), null)
  assert.throws(() => finalizePreviewOpening(scope, [subject], '实际操作人', store), /锁定/)
  store.setItem(inventoryKeys.opening, 'broken json')
  assert.throws(() => finalizePreviewOpening(scope, [subject], '实际操作人', store), SyntaxError)
})

test('preview opening writes reject newly closed periods, duplicate identities and foreign edits', () => {
  const store = storage()
  store.setItem(openingKeys.periods, JSON.stringify([{ id: 'p', company_id: 'c', period_year: 2026, period_month: 1, start_date: '2026-01-01', status: 'closed' }]))
  assert.throws(() => savePreviewOpening(scope, { inventoryItemId: 'i', warehouseId: 'w', quantity: 1, amount: 1 }, [subject], '实际操作人', store, 'r'), /已结账/)
  assert.equal(JSON.parse(store.getItem(inventoryKeys.opening))[0].amount, 0.29)
  const duplicate = storage(); duplicate.setItem(inventoryKeys.opening, JSON.stringify([row, { ...row, companyId: 'other' }]))
  assert.throws(() => finalizePreviewOpening(scope, [subject], '实际操作人', duplicate), /标识无效或重复/)
  const foreign = storage(); foreign.setItem(inventoryKeys.opening, JSON.stringify([{ ...row, companyId: 'other' }]))
  assert.throws(() => savePreviewOpening(scope, { inventoryItemId: 'i', warehouseId: 'w', quantity: 1, amount: 1 }, [subject], '实际操作人', foreign, 'r'), /存货与仓库/)
  assert.equal(JSON.parse(foreign.getItem(inventoryKeys.opening))[0].companyId, 'other')
})
