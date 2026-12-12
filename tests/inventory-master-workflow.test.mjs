import assert from 'node:assert/strict'
import test from 'node:test'
const workflow = await import('../src/lib/inventoryMasterWorkflow.js').catch(() => null)
const unit = { id: 'u', companyId: 'c', unitName: '箱', unitGroup: '数量', baseUnit: '件', conversionRate: 10, precisionDigits: 0, remark: null, status: '启用', createdAt: '', updatedAt: '' }
const item = { id: 'i', companyId: 'c', itemCode: 'I', itemName: '商品', specification: null, unitId: 'u', unit: '箱', categoryId: 'cat', category: '原分类', taxRate: 0.051234, defaultSubject: 'INV', inventorySubject: 'INV', costSubject: 'COGS', valuationMethod: '移动加权', safetyStock: 0, status: '启用', createdAt: '', updatedAt: '' }
const category = { id: 'cat', companyId: 'c', categoryCode: 'C', categoryName: '商品类', inventorySubject: 'INV', costSubject: 'COGS', status: '启用', createdAt: '', updatedAt: '' }
const subjects = ['INV', 'COGS'].map(code => ({ company_id: 'c', code, name: code + '科目', is_enabled: 1, is_detail: 1, parent_code: null }))
function storageFor(data = {}) { const map = new Map(Object.entries(data)); return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) } }

test('inventory sources reject bad scope, duplicate identities and damaged numeric fields without dropping rows', () => {
  assert.ok(workflow)
  const input = { items: [item], units: [unit], categories: [category], boms: [] }
  assert.equal(workflow.validateInventoryMaster(input, 'c').items.length, 1)
  for (const bad of [{ ...item, safetyStock: Infinity }, { ...item, taxRate: NaN }, { ...item, companyId: 'foreign' }]) assert.throws(() => workflow.validateInventoryMaster({ ...input, items: [bad] }, 'c'))
  assert.throws(() => workflow.validateInventoryMaster({ ...input, items: [item, item] }, 'c'))
  assert.throws(() => workflow.validateInventoryMaster({ ...input, units: [{ ...unit, conversionRate: 0 }] }, 'c'))
  assert.throws(() => workflow.readInventoryArray('bad', storageFor({ bad: '{broken' })))
})

test('inventory draft keeps zero and exact percentages and only accepts explicitly selectable subject choices', () => {
  assert.ok(workflow)
  const draft = workflow.inventoryItemDraft(item, subjects, 'c')
  assert.equal(draft.taxRate, '5.1234'); assert.equal(draft.safetyStock, '0'); assert.equal(draft.unitId, 'u')
  const input = workflow.inventoryItemInput(draft, 'c', [unit], [category], subjects, item)
  assert.equal(input.taxRate, 0.051234); assert.equal(input.inventorySubject, 'INV')
  assert.throws(() => workflow.inventoryItemInput({ ...draft, inventorySubject: 'free text' }, 'c', [unit], [category], subjects, item))
  assert.throws(() => workflow.inventoryItemInput({ ...draft, safetyStock: 'Infinity' }, 'c', [unit], [category], subjects, item))
  assert.equal(workflow.inventoryItemDraft({ ...item, unitId: null }, subjects, 'c').unitId, '')
})

test('unit semantics are locked by actual inventory references and preview rename rolls back both tables on failure', () => {
  assert.ok(workflow)
  const storage = storageFor({ [workflow.inventoryKeys.units]: JSON.stringify([unit]), [workflow.inventoryKeys.items]: JSON.stringify([{ ...item, extra: 'keep' }]), [workflow.inventoryKeys.movements]: JSON.stringify([{ companyId: 'c', inventoryItemId: 'i' }]) })
  assert.equal(workflow.inventoryUnitUsed(unit, [item], [{ companyId: 'c', inventoryItemId: 'i' }]), true)
  assert.equal(workflow.inventoryUnitUsed(unit, [item], [{ companyId: 'other', inventoryItemId: 'i' }]), false)
  assert.throws(() => workflow.writePreviewUnit({ ...unit, conversionRate: 10.000000001 }, storage), /已有库存业务/)
  const set = storage.setItem; let failed = false
  storage.setItem = (key, value) => { if (!failed && key === workflow.inventoryKeys.items) { failed = true; throw new Error('quota') } return set(key, value) }
  assert.throws(() => workflow.writePreviewUnit({ ...unit, unitName: '标准箱' }, storage), /quota/)
  assert.equal(JSON.parse(storage.getItem(workflow.inventoryKeys.units))[0].unitName, '箱')
  storage.setItem = set; workflow.writePreviewUnit({ ...unit, unitName: '标准箱' }, storage)
  assert.equal(JSON.parse(storage.getItem(workflow.inventoryKeys.items))[0].unit, '标准箱')
  assert.equal(JSON.parse(storage.getItem(workflow.inventoryKeys.items))[0].extra, 'keep')
})

test('inventory preview preserves unknown fields and rejects foreign updates, duplicate codes and historical unit remapping', () => {
  assert.ok(workflow)
  const storage = storageFor({ [workflow.inventoryKeys.items]: JSON.stringify([{ ...item, extra: 'keep' }]), [workflow.inventoryKeys.units]: JSON.stringify([unit]), [workflow.inventoryKeys.movements]: JSON.stringify([{ companyId: 'c', inventoryItemId: 'i' }]) })
  workflow.writePreviewItem({ ...item, itemName: '新商品名' }, storage)
  assert.equal(JSON.parse(storage.getItem(workflow.inventoryKeys.items))[0].extra, 'keep')
  assert.throws(() => workflow.writePreviewItem({ ...item, companyId: 'other' }, storage))
  assert.throws(() => workflow.writePreviewItem({ ...item, id: 'new' }, storage), /重复/)
  assert.throws(() => workflow.writePreviewItem({ ...item, unitId: 'other' }, storage), /已有库存业务/)
})
