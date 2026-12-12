import Decimal from 'decimal.js'
import { validateScopedIds } from './financialSourceValidation.js'
import { selectableAccountSubjects } from './companyAccountMapping.js'

export const inventoryKeys = {
  items: 'accounting-preview-inventory-item-data-v1', units: 'accounting-preview-measurement-unit-data-v1', categories: 'accounting-preview-inventory-category-data-v1', boms: 'accounting-preview-inventory-bom-data-v1',
  movements: 'accounting-preview-inventory-movement-data-v1', opening: 'accounting-preview-inventory-opening-data-v1', counts: 'accounting-preview-inventory-stocktake-line-data-v1',
}
const text = value => typeof value === 'string' && Boolean(value.trim())
const optional = value => value === null || typeof value === 'string'
export const inventoryPercent = value => value == null ? '未登记' : new Decimal(value).times(100).toString() + '%'
export function validateInventoryUnits(units, companyId) {
  validateScopedIds(units, companyId)
  for (const row of units) if (!text(row.unitName) || ![row.unitGroup, row.baseUnit, row.remark].every(optional) || typeof row.conversionRate !== 'number' || !Number.isFinite(row.conversionRate) || row.conversionRate <= 0 || !Number.isSafeInteger(row.precisionDigits) || row.precisionDigits < 0 || !['启用', '停用'].includes(row.status)) throw new Error('计量单位参数无效')
  if (new Set(units.map(row => row.unitName.trim())).size !== units.length) throw new Error('计量单位名称重复')
  return units
}
export function validateInventoryItems(items, companyId) {
  validateScopedIds(items, companyId)
  for (const row of items) if (![row.itemCode, row.itemName, row.unit, row.valuationMethod].every(text) || ![row.unitId, row.categoryId, row.category, row.specification, row.defaultSubject].every(optional) || typeof row.safetyStock !== 'number' || !Number.isFinite(row.safetyStock) || row.safetyStock < 0 || (row.taxRate !== null && (typeof row.taxRate !== 'number' || !Number.isFinite(row.taxRate) || row.taxRate < 0 || row.taxRate > 1)) || !['启用', '停用'].includes(row.status) || ![row.inventorySubject, row.costSubject].every(value => typeof value === 'string')) throw new Error('存货档案字段或数值无效')
  if (new Set(items.map(row => row.itemCode.trim())).size !== items.length) throw new Error('存货编码重复')
  return items
}
export function validateInventoryMaster(data, companyId) {
  validateInventoryItems(data.items, companyId); validateInventoryUnits(data.units, companyId); validateScopedIds(data.categories, companyId); validateScopedIds(data.boms, companyId)
  for (const row of data.categories) if (![row.categoryCode, row.categoryName, row.inventorySubject, row.costSubject].every(text) || !['启用', '停用'].includes(row.status)) throw new Error('存货分类无效')
  if (new Set(data.categories.map(row => row.categoryCode.trim())).size !== data.categories.length) throw new Error('存货分类编码重复')
  for (const row of data.boms) {
    if (![row.bomCode, row.bomName, row.version, row.parentItemId, row.parentItemName, row.parentUnit].every(text) || !['启用', '停用'].includes(row.status)) throw new Error('BOM 主表字段无效')
    validateScopedIds(row.lines, companyId)
    for (const line of row.lines) if (line.bomId !== row.id || ![line.componentItemId, line.componentItemCode, line.componentItemName, line.componentUnit].every(text) || typeof line.quantity !== 'number' || !Number.isFinite(line.quantity) || line.quantity <= 0 || typeof line.lossRate !== 'number' || !Number.isFinite(line.lossRate) || line.lossRate < 0 || line.lossRate >= 1) throw new Error('BOM 组件字段或数量无效')
    if (new Set(row.lines.map(line => line.componentItemId)).size !== row.lines.length) throw new Error('BOM 组件重复')
  }
  if (new Set(data.boms.map(row => row.bomCode.trim())).size !== data.boms.length || new Set(data.boms.map(row => JSON.stringify([row.parentItemId, row.version]))).size !== data.boms.length) throw new Error('BOM 编码或成品版本重复')
  return data
}
export function inventorySubjectCode(value, subjects, companyId) {
  const source = String(value || '').trim(); if (!source) return ''
  const options = subjects.filter(row => row.company_id === companyId)
  const exact = options.find(row => row.code === source || row.code === source.split(/\s+/)[0]); if (exact) return exact.code
  const named = options.filter(row => row.name === source); return named.length === 1 ? named[0].code : source
}
export function requireInventorySubject(value, subjects, companyId, previous) {
  const code = inventorySubjectCode(value, subjects, companyId)
  if (previous !== undefined && code === inventorySubjectCode(previous, subjects, companyId)) return code
  if (!selectableAccountSubjects(subjects, companyId).some(row => row.code === code)) throw new Error('请选择当前账套已启用的末级科目')
  return code
}
export function inventoryItemDraft(row, subjects, companyId) {
  return { itemCode: row.itemCode, itemName: row.itemName, specification: row.specification || '', unitId: row.unitId || '', categoryId: row.categoryId || '', taxRate: row.taxRate == null ? '' : new Decimal(row.taxRate).times(100).toString(), inventorySubject: inventorySubjectCode(row.inventorySubject, subjects, companyId), costSubject: inventorySubjectCode(row.costSubject, subjects, companyId), safetyStock: String(row.safetyStock) }
}
export function inventoryItemInput(draft, companyId, units, categories, subjects, old = null) {
  const unit = units.find(row => row.id === draft.unitId && row.companyId === companyId)
  const category = categories.find(row => row.id === draft.categoryId && row.companyId === companyId)
  if (!unit || (unit.status !== '启用' && unit.id !== old?.unitId)) throw new Error('请选择计量单位；新单位须启用')
  if (draft.categoryId && (!category || (category.status !== '启用' && category.id !== old?.categoryId))) throw new Error('请选择本账套已启用分类')
  const input = { companyId, itemCode: draft.itemCode.trim(), itemName: draft.itemName.trim(), specification: draft.specification.trim() || undefined, unitId: unit.id, categoryId: category?.id, taxRate: draft.taxRate.trim() ? new Decimal(draft.taxRate).div(100).toNumber() : undefined, inventorySubject: requireInventorySubject(draft.inventorySubject, subjects, companyId, old?.inventorySubject), costSubject: requireInventorySubject(draft.costSubject, subjects, companyId, old?.costSubject), safetyStock: draft.safetyStock.trim() ? Number(draft.safetyStock) : NaN, valuationMethod: '移动加权' }
  validateInventoryItems([{ ...input, id: old?.id || 'new', unit: unit.unitName, category: category?.categoryName || null, categoryId: category?.id || null, specification: input.specification || null, defaultSubject: old?.defaultSubject || null, taxRate: input.taxRate ?? null, status: old?.status || '启用' }], companyId)
  return { ...input, defaultSubject: old ? old.defaultSubject || undefined : input.inventorySubject }
}
export function readInventoryArray(key, storage = globalThis.localStorage) {
  const raw = storage.getItem(key); if (raw === null) return []
  const rows = JSON.parse(raw); if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object')) throw new Error('浏览器存货资料无效')
  return rows
}
export function writeInventoryStorage(values, storage = globalThis.localStorage) {
  const before = values.map(([key]) => [key, storage.getItem(key)])
  try { for (const [key, rows] of values) storage.setItem(key, JSON.stringify(rows)) }
  catch (error) {
    try { for (const [key, raw] of before) { if (raw === null) storage.removeItem(key); else storage.setItem(key, raw) } } catch { throw new Error('存货预览保存失败且无法恢复原存储，请停止修改并检查存储') }
    throw error
  }
}
export function inventoryItemUsed(item, rows) { return rows.some(row => row.companyId === item.companyId && row.inventoryItemId === item.id) }
export function inventoryUnitUsed(unit, items, rows) { return items.some(item => item.companyId === unit.companyId && item.unitId === unit.id && inventoryItemUsed(item, rows)) }
export function inventoryPreviewBusiness(storage = globalThis.localStorage) { return [inventoryKeys.movements, inventoryKeys.opening, inventoryKeys.counts].flatMap(key => readInventoryArray(key, storage)) }
export function writePreviewUnit(record, storage = globalThis.localStorage) {
  validateInventoryUnits([record], record.companyId)
  const units = readInventoryArray(inventoryKeys.units, storage); const items = readInventoryArray(inventoryKeys.items, storage); const old = units.find(row => row.id === record.id)
  if (old && old.companyId !== record.companyId) throw new Error('计量单位不属于当前账套')
  if (units.some(row => row.id !== record.id && row.companyId === record.companyId && row.unitName.trim() === record.unitName.trim())) throw new Error('单位名称重复')
  if (old && ['unitGroup', 'baseUnit', 'conversionRate', 'precisionDigits'].some(key => old[key] !== record[key]) && inventoryUnitUsed(old, items, inventoryPreviewBusiness(storage))) throw new Error('已有库存业务，不能修改计量单位定义')
  const next = { ...old, ...record }
  writeInventoryStorage([[inventoryKeys.units, [next, ...units.filter(row => row.id !== next.id)]], [inventoryKeys.items, items.map(row => row.companyId === record.companyId && row.unitId === record.id ? { ...row, unit: record.unitName, updatedAt: record.updatedAt } : row)]], storage)
  return next
}
export function writePreviewItem(record, storage = globalThis.localStorage) {
  validateInventoryItems([record], record.companyId)
  const items = readInventoryArray(inventoryKeys.items, storage); const old = items.find(row => row.id === record.id)
  if (old && old.companyId !== record.companyId) throw new Error('存货不属于当前账套')
  if (items.some(row => row.id !== record.id && row.companyId === record.companyId && row.itemCode.trim() === record.itemCode.trim())) throw new Error('存货编码重复')
  if (old && old.unitId !== record.unitId && inventoryItemUsed(old, inventoryPreviewBusiness(storage))) throw new Error('已有库存业务的存货不能更换计量单位')
  const next = { ...old, ...record }; writeInventoryStorage([[inventoryKeys.items, [next, ...items.filter(row => row.id !== next.id)]]], storage); return next
}
