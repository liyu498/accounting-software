import Decimal from 'decimal.js'
import { validateScopedIds } from './financialSourceValidation.js'
import { inventoryKeys, readInventoryArray, writeInventoryStorage } from './inventoryMasterWorkflow.js'
import { openingKeys } from './inventoryOpeningWorkflow.js'
import { calculateInventoryBalance, calculateInventoryConfirmation, inventoryMovementDirection } from './inventoryValuation.js'

export const movementKeys = { movements: inventoryKeys.movements, items: inventoryKeys.items, warehouses: openingKeys.warehouses, periods: openingKeys.periods, carryovers: 'accounting-preview-cost-carryover-data-v1' }
export const manualMovementTypes = ['采购入库', '销售出库', '其他入库', '其他出库']
const text = value => typeof value === 'string' && Boolean(value.trim())
const optional = value => value == null || typeof value === 'string'
const posted = row => ['已核验', '已生成凭证'].includes(row.status)
function money(value) {
  const cents = value * 100
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1e11 || (value !== 0 && Math.round(cents) === 0) || Math.abs(cents - Math.round(cents)) > Number.EPSILON * Math.max(1, Math.abs(cents)) * 8) throw new Error('出入库金额须有限、非负、最多两位小数且小于一千亿元')
  return Math.round(cents) / 100
}
function date(value, period) {
  const parsed = new Date(value + 'T00:00:00Z')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== value || value.slice(0,7) !== period || period.startsWith('0000')) throw new Error('出入库日期须为所属账期的有效日期')
}
export function validateWarehouses(rows, companyId) {
  validateScopedIds(rows, companyId)
  if (rows.some(row => !text(row.warehouseCode) || !text(row.warehouseName) || !optional(row.location) || !optional(row.manager) || !['启用','停用'].includes(row.status)) || new Set(rows.map(row => row.warehouseCode)).size !== rows.length || new Set(rows.map(row => row.warehouseName)).size !== rows.length) throw new Error('仓库档案无效、编码或名称重复')
  return rows
}
export function validateMovementRows(rows, scope, allPeriods = false) {
  validateScopedIds(rows, scope.companyId)
  for (const row of rows) {
    if (!/^\d{4}-\d{2}$/.test(row.period) || (!allPeriods && row.period !== scope.period)) throw new Error('出入库资料不属于当前账期')
    date(row.movementDate, row.period)
    if (![row.billNo, row.inventoryName, row.warehouse, row.unit, row.createdAt].every(text) || ![row.inventoryItemId, row.warehouseId, row.counterparty, row.sourceDocument, row.confirmedAt, row.direction].every(optional) || !Number.isFinite(row.quantity) || row.quantity <= 0 || !Number.isFinite(row.unitCost) || row.unitCost < 0 || !['待确认','已核验','已生成凭证'].includes(row.status)) throw new Error('出入库字段、数量或状态无效')
    money(row.amount)
    const expected = inventoryMovementDirection(row.movementType)
    if (row.direction != null && row.direction !== expected) throw new Error('出入库方向与类型不一致')
    if (expected === 'inbound' && row.amount <= 0) throw new Error('入库金额必须大于零')
  }
  if (new Set(rows.map(row => row.billNo)).size !== rows.length) throw new Error('本账套单据编号重复')
  return rows
}
export function movementInput(draft, scope, items, warehouses) {
  if (scope.status !== 'open') throw new Error('已结账期间不能维护出入库单')
  date(draft.movementDate, scope.period)
  if (!manualMovementTypes.includes(draft.movementType) || !text(draft.billNo)) throw new Error('请填写单据编号并选择支持的业务类型')
  const item = items.find(row => row.companyId === scope.companyId && row.id === draft.inventoryItemId && row.status === '启用' && row.valuationMethod === '移动加权')
  const warehouse = warehouses.find(row => row.companyId === scope.companyId && row.id === draft.warehouseId && row.status === '启用')
  if (!item || !warehouse) throw new Error('请选择本账套启用的存货档案与仓库')
  const quantity = Number(draft.quantity); const amount = inventoryMovementDirection(draft.movementType) === 'inbound' ? money(Number(draft.amount)) : 0
  if (!Number.isFinite(quantity) || quantity <= 0 || (inventoryMovementDirection(draft.movementType) === 'inbound' && amount <= 0)) throw new Error('数量与入库金额必须大于零')
  return { companyId: scope.companyId, period: scope.period, movementDate: draft.movementDate, billNo: draft.billNo.trim(), movementType: draft.movementType, inventoryItemId: item.id, warehouseId: warehouse.id, counterparty: draft.counterparty.trim() || undefined, sourceDocument: draft.sourceDocument.trim() || undefined, quantity, amount }
}
export function movementStockBalances(rows, items, warehouses, scope) {
  validateMovementRows(rows, scope, true)
  if (rows.some(row => posted(row) && !row.direction)) throw new Error('历史库存缺少明确出入库方向，请先核对来源')
  const groups = new Map()
  for (const row of rows.filter(row => posted(row) && row.period <= scope.period && row.inventoryItemId)) {
    if (!row.direction) throw new Error('历史库存缺少明确出入库方向，请先核对来源')
    const key = JSON.stringify([row.inventoryItemId, row.warehouseId || null, row.warehouseId ? '' : row.warehouse])
    if (!groups.has(key)) groups.set(key, []); groups.get(key).push(row)
  }
  return [...groups.values()].map(records => {
    const first = records[0]; const item = items.find(row => row.id === first.inventoryItemId && row.companyId === scope.companyId)
    if (!item) throw new Error('库存来源关联存货不属于当前账套')
    const warehouse = warehouses.find(row => row.id === first.warehouseId && row.companyId === scope.companyId)
    if (first.warehouseId && !warehouse) throw new Error('库存来源关联仓库不属于当前账套')
    const balance = calculateInventoryBalance(records)
    return { companyId: scope.companyId, throughPeriod: scope.period, inventoryItemId: item.id, itemCode: item.itemCode, itemName: item.itemName, warehouseId: first.warehouseId || null, warehouse: warehouse?.warehouseName || first.warehouse, unit: item.unit, quantity: balance.quantity, amount: balance.amount, averageUnitCost: Math.abs(balance.quantity) < 0.000001 ? 0 : new Decimal(balance.amount).div(balance.quantity).toDecimalPlaces(6).toNumber(), safetyStock: item.safetyStock }
  })
}
export function validateStockBalances(rows, scope, items, warehouses) {
  if (!Array.isArray(rows) || rows.some(row => row.companyId !== scope.companyId || row.throughPeriod !== scope.period || !items.some(item => item.id === row.inventoryItemId) || (row.warehouseId !== null && !warehouses.some(item => item.id === row.warehouseId)) || ![row.itemCode,row.itemName,row.warehouse,row.unit].every(text) || ![row.quantity,row.amount,row.averageUnitCost,row.safetyStock].every(Number.isFinite))) throw new Error('库存余额来源缺失、无效或不属于当前账套/账期')
  const identities = rows.map(row => JSON.stringify([row.inventoryItemId,row.warehouseId,row.warehouseId ? '' : row.warehouse]))
  if (new Set(identities).size !== identities.length) throw new Error('库存余额身份重复')
  return rows
}
function previewState(scope, storage) {
  const periods = readInventoryArray(movementKeys.periods, storage)
  const matches = periods.filter(row => row.company_id === scope.companyId && row.period_year + '-' + String(row.period_month).padStart(2,'0') === scope.period)
  if (matches.length !== 1 || matches[0].status !== 'open') throw new Error('账期不存在或已结账，不能维护出入库单')
  const all = readInventoryArray(movementKeys.movements, storage)
  if (all.some(row => !text(row.companyId) || !text(row.id)) || new Set(all.map(row => row.id)).size !== all.length) throw new Error('出入库来源标识无效或重复')
  const rows = validateMovementRows(all.filter(row => row.companyId === scope.companyId), scope, true)
  const items = readInventoryArray(movementKeys.items, storage).filter(row => row.companyId === scope.companyId); validateScopedIds(items,scope.companyId)
  const warehouses = validateWarehouses(readInventoryArray(movementKeys.warehouses, storage).filter(row => row.companyId === scope.companyId),scope.companyId)
  return { all, rows, items, warehouses }
}
export function savePreviewMovement(draft, scope, id, storage = globalThis.localStorage) {
  const state = previewState(scope,storage); const input = movementInput(draft, { ...scope, status: 'open' }, state.items, state.warehouses)
  const old = id ? state.rows.find(row => row.id === id && row.period === scope.period && row.status === '待确认') : null
  if (id && !old) throw new Error('单据不存在、已核验或不属于当前账期')
  if (state.rows.some(row => row.id !== id && row.billNo === input.billNo)) throw new Error('本账套单据编号重复')
  const now = new Date().toISOString(); const item = state.items.find(row => row.id === input.inventoryItemId); const warehouse = state.warehouses.find(row => row.id === input.warehouseId)
  const row = { ...old, ...input, id: old?.id || crypto.randomUUID(), inventoryName: item.itemName, warehouse: warehouse.warehouseName, unit: item.unit, direction: inventoryMovementDirection(input.movementType), unitCost: 0, confirmedAt: null, status: '待确认', counterparty: input.counterparty || null, sourceDocument: input.sourceDocument || null, createdAt: old?.createdAt || now, updatedAt: now }
  validateMovementRows([row],scope)
  writeInventoryStorage([[movementKeys.movements, old ? state.all.map(existing => existing.id === old.id ? row : existing) : [...state.all,row]]],storage)
  return row
}
export function confirmPreviewMovement(id, scope, storage = globalThis.localStorage) {
  const state = previewState(scope,storage); const row = state.rows.find(row => row.id === id && row.period === scope.period)
  if (!row || row.status !== '待确认' || !row.inventoryItemId || !row.warehouseId || !row.direction) throw new Error('单据不可核验或未关联存货与仓库，请先编辑补齐')
  movementInput({ ...row, quantity: String(row.quantity), amount: String(row.amount), counterparty: row.counterparty || '', sourceDocument: row.sourceDocument || '' }, { ...scope, status: 'open' }, state.items,state.warehouses)
  const stock = state.rows.filter(other => posted(other) && other.inventoryItemId === row.inventoryItemId && other.warehouseId === row.warehouseId)
  if (stock.some(other => !other.direction)) throw new Error('历史库存缺少明确出入库方向，请先核对来源')
  const order = other => other.movementDate.localeCompare(row.movementDate) || other.createdAt.localeCompare(row.createdAt) || (other.id > row.id ? 1 : other.id < row.id ? -1 : 0)
  if (stock.some(other => order(other) > 0)) throw new Error('存在日期更晚的已核验记录，请按业务日期顺序核验')
  const balance = calculateInventoryBalance(stock.filter(other => order(other) < 0))
  const valuation = calculateInventoryConfirmation({ direction: row.direction, quantity: row.quantity, enteredAmount: row.amount, balanceQuantity: balance.quantity, balanceAmount: balance.amount })
  if (![valuation.unitCost,valuation.endingQuantity,valuation.endingAmount].every(Number.isFinite)) throw new Error('库存计价超出计算范围')
  money(valuation.amount)
  const now = new Date().toISOString(); const result = { ...row, amount: valuation.amount, unitCost: valuation.unitCost, status: '已核验', confirmedAt: now, updatedAt: now }
  writeInventoryStorage([[movementKeys.movements,state.all.map(other => other.id === id ? result : other)]],storage)
  return result
}
export function carryoverPreviewMovement(id, scope, storage = globalThis.localStorage) {
  const state = previewState(scope,storage); const row = state.rows.find(row => row.id === id && row.period === scope.period)
  if (!row || !posted(row) || !['销售出库','其他出库'].includes(row.movementType) || row.direction !== 'outbound' || row.amount <= 0) throw new Error('只有已核验且金额有效的出库单可以生成成本结转')
  money(row.amount); const item = state.items.find(item => item.id === row.inventoryItemId)
  if (!item) throw new Error('出库单未关联本账套存货档案')
  const all = readInventoryArray(movementKeys.carryovers,storage)
  const existing = all.filter(other => other.companyId === scope.companyId && other.period === scope.period && other.sourceBillNo === row.billNo)
  if (existing.length > 1) throw new Error('来源出库单存在重复成本结转，请先核对')
  if (existing.length) {
    const record = existing[0]
    if (![record.id,record.batchNo,record.debitSubject,record.creditSubject,record.status].every(text) || !optional(record.voucherId) || money(record.costAmount) <= 0) throw new Error('既有成本结转来源无效，请先核对')
    return record
  }
  if (![item.inventorySubject,item.costSubject].every(text)) throw new Error('存货科目登记缺失，请先完善档案')
  const now = new Date().toISOString(); const record = { id: crypto.randomUUID(), companyId: scope.companyId, period: scope.period, batchNo: 'CB-' + scope.period.replace('-','') + '-' + row.billNo, carryoverDate: row.movementDate, valuationMethod: item.valuationMethod, sourceBillNo: row.billNo, inventoryName: row.inventoryName, debitSubject: item.costSubject, creditSubject: item.inventorySubject, costAmount: row.amount, differenceAmount: 0, voucherId: null, voucherNo: null, status: '待确认', sourceDocument: row.sourceDocument || row.billNo, createdAt: now, updatedAt: now }
  writeInventoryStorage([[movementKeys.carryovers,[...all,record]]],storage)
  return record
}
export function savePreviewWarehouse(input, companyId, id, storage = globalThis.localStorage) {
  const all = readInventoryArray(movementKeys.warehouses,storage)
  if (all.some(row => !text(row.id) || !text(row.companyId)) || new Set(all.map(row => row.id)).size !== all.length) throw new Error('仓库来源标识无效或重复')
  const rows = validateWarehouses(all.filter(row => row.companyId === companyId),companyId)
  const old = id ? rows.find(row => row.id === id) : null
  if (id && !old) throw new Error('仓库不属于当前账套')
  const now = new Date().toISOString(); const row = { ...old,...input,id: old?.id || crypto.randomUUID(), companyId, warehouseCode: input.warehouseCode.trim(), warehouseName: input.warehouseName.trim(), location: input.location?.trim() || null, manager: input.manager?.trim() || null, createdAt: old?.createdAt || now, updatedAt: now }
  validateWarehouses([...rows.filter(other => other.id !== id),row],companyId)
  writeInventoryStorage([[movementKeys.warehouses,old ? all.map(other => other.id === old.id ? row : other) : [...all,row]]],storage)
  return row
}
