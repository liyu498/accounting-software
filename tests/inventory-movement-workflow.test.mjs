import assert from 'node:assert/strict'
import test from 'node:test'
const workflow = await import('../src/lib/inventoryMovementWorkflow.js').catch(() => null)
const scope = { companyId: 'c', period: '2026-05', status: 'open' }
const item = { id: 'i', companyId: 'c', itemCode: 'I', itemName: '商品', unit: '箱', safetyStock: 0, status: '启用', valuationMethod: '移动加权', inventorySubject: 'INV', costSubject: 'COGS' }
const warehouses = [{ id: 'w1', companyId: 'c', warehouseCode: 'W1', warehouseName: '改名仓', status: '启用' }, { id: 'w2', companyId: 'c', warehouseCode: 'W2', warehouseName: '主仓', status: '启用' }]
const inbound = { id: 'in1', companyId: 'c', period: '2026-05', movementDate: '2026-05-01', billNo: 'IN1', movementType: '采购入库', inventoryItemId: 'i', inventoryName: '商品', warehouseId: 'w1', warehouse: '主仓', direction: 'inbound', unit: '箱', quantity: 10, amount: 100, unitCost: 10, status: '已核验', createdAt: '2026-05-01', confirmedAt: '2026-05-01', counterparty: null, sourceDocument: null }
const outbound = { ...inbound, id: 'out', movementDate: '2026-05-02', billNo: 'OUT', movementType: '销售出库', direction: 'outbound', quantity: 5, amount: 0, unitCost: 0, status: '待确认', confirmedAt: null, createdAt: '2026-05-02' }
function storage() { const data = new Map(); return { data, getItem: key => data.get(key) ?? null, setItem: (key,value) => data.set(key,value), removeItem: key => data.delete(key) } }

test('movement balances and confirmation keep reused warehouse names separate by ID', () => {
  assert.ok(workflow, 'movement-specific workflow is missing')
  const rows = [inbound, { ...inbound, id: 'in2', billNo: 'IN2', warehouseId: 'w2', amount: 1000, unitCost: 100 }, outbound]
  const balances = workflow.movementStockBalances(rows, [item], warehouses, scope)
  assert.equal(balances.length, 2); assert.equal(balances.find(row => row.warehouseId === 'w1').amount, 100)
  const store = storage()
  store.setItem(workflow.movementKeys.movements, JSON.stringify(rows)); store.setItem(workflow.movementKeys.items, JSON.stringify([item])); store.setItem(workflow.movementKeys.warehouses, JSON.stringify(warehouses)); store.setItem(workflow.movementKeys.periods, JSON.stringify([{ company_id: 'c', period_year: 2026, period_month: 5, status: 'open' }]))
  const confirmed = workflow.confirmPreviewMovement('out', scope, store)
  assert.equal(confirmed.amount, 50); assert.equal(confirmed.unitCost, 10)
  const after = JSON.parse(store.getItem(workflow.movementKeys.movements)); assert.equal(after.find(row => row.id === 'in2').amount, 1000)
})

test('movement input rejects bad cents, dates, mismatched direction and foreign scope', () => {
  assert.ok(workflow)
  const draft = { movementDate: '2026-05-03', billNo: 'NEW', movementType: '采购入库', inventoryItemId: 'i', warehouseId: 'w1', quantity: '2.5', amount: '0.29', counterparty: '', sourceDocument: '' }
  assert.equal(workflow.movementInput(draft, scope, [item], warehouses).quantity, 2.5)
  for (const bad of [{ ...draft, amount: '1.001' }, { ...draft, movementDate: '2026-04-31' }, { ...draft, movementDate: '2026-06-01' }, { ...draft, warehouseId: 'foreign' }, { ...draft, quantity: 'Infinity' }]) assert.throws(() => workflow.movementInput(bad, scope, [item], warehouses))
  assert.throws(() => workflow.validateMovementRows([{ ...outbound, direction: 'inbound' }], scope))
  assert.throws(() => workflow.validateMovementRows([{ ...outbound, companyId: 'foreign' }], scope))
  assert.throws(() => workflow.movementInput(draft, { ...scope, status: 'closed' }, [item], warehouses), /已结账/)
})

test('preview confirmation refuses missing identity, later records and changed closed status', () => {
  assert.ok(workflow)
  const store = storage(); const keys = workflow.movementKeys
  store.setItem(keys.items, JSON.stringify([item])); store.setItem(keys.warehouses, JSON.stringify(warehouses)); store.setItem(keys.periods, JSON.stringify([{ company_id: 'c', period_year: 2026, period_month: 5, status: 'open' }]))
  store.setItem(keys.movements, JSON.stringify([inbound, { ...outbound, warehouseId: null }]))
  assert.throws(() => workflow.confirmPreviewMovement('out', scope, store), /仓库/)
  store.setItem(keys.movements, JSON.stringify([inbound, outbound, { ...inbound, id: 'later', billNo: 'LATER', movementDate: '2026-05-03' }]))
  assert.throws(() => workflow.confirmPreviewMovement('out', scope, store), /更晚/)
  store.setItem(keys.periods, JSON.stringify([{ company_id: 'c', period_year: 2026, period_month: 5, status: 'closed' }]))
  assert.throws(() => workflow.confirmPreviewMovement('out', scope, store), /已结账/)
})

test('preview carryover deduplicates only within actual company and never posts a voucher', () => {
  assert.ok(workflow)
  const store = storage(); const keys = workflow.movementKeys
  store.setItem(keys.items, JSON.stringify([item])); store.setItem(keys.warehouses, JSON.stringify(warehouses)); store.setItem(keys.periods, JSON.stringify([{ company_id: 'c', period_year: 2026, period_month: 5, status: 'open' }]))
  store.setItem(keys.movements, JSON.stringify([{ ...outbound, status: '已核验', amount: 50, unitCost: 10, confirmedAt: '2026-05-02' }]))
  store.setItem(keys.carryovers, JSON.stringify([{ id: 'foreign', companyId: 'other', period: '2026-05', sourceBillNo: 'OUT', costAmount: 999 }]))
  const created = workflow.carryoverPreviewMovement('out', scope, store)
  assert.equal(created.costAmount, 50); assert.equal(created.voucherId, null)
  assert.equal(workflow.carryoverPreviewMovement('out', scope, store).id, created.id)
  assert.equal(JSON.parse(store.getItem(keys.carryovers)).length, 2)
})
