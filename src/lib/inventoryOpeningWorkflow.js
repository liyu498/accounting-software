import Decimal from 'decimal.js'
import { validateScopedIds } from './financialSourceValidation.js'
import { inventoryKeys, readInventoryArray, writeInventoryStorage } from './inventoryMasterWorkflow.js'
import { selectableAccountSubjects } from './companyAccountMapping.js'

export const openingKeys = {
  warehouses: 'accounting-preview-inventory-warehouse-data-v1',
  financial: 'accounting-preview-initial-balances-v2',
  financialFinals: 'accounting-preview-initial-balance-finalizations-v1',
  finals: 'accounting-preview-inventory-opening-finalizations-v1',
  periods: 'accounting-preview-periods-v1',
}
const text = value => typeof value === 'string' && Boolean(value.trim())
function cents(value) {
  const scaled = value * 100
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1e11 || (value !== 0 && Math.round(scaled) === 0) || Math.abs(scaled - Math.round(scaled)) > Number.EPSILON * Math.max(1, Math.abs(scaled)) * 8) throw new Error('期初金额必须有限、非负、最多两位小数且小于一千亿元')
  return Math.round(scaled)
}
function add(left, right) { const result = left + right; if (!Number.isSafeInteger(result)) throw new Error('期初金额合计超出安全范围'); return result }
const codeOf = subject => { const code = typeof subject === 'string' ? subject.trim().split(/\s+/)[0] : ''; if (!/^[a-zA-Z0-9._-]+$/.test(code)) throw new Error('存货科目须以实际科目编码开头'); return code }
const label = period => `${period.period_year}-${String(period.period_month).padStart(2, '0')}`
export function inventoryOpeningScope(company, current, periods, financial, finalizations) {
  const owned = periods.filter(row => row.company_id === company.id)
  if (!current || current.company_id !== company.id || !owned.some(row => row.id === current.id)) throw new Error('账期不存在或不属于当前账套')
  const configured = Number.isInteger(company.enable_year) && company.enable_year > 0 && company.enable_month >= 1 && company.enable_month <= 12
  const candidates = owned.filter(row => !configured || (row.period_year === company.enable_year && row.period_month === company.enable_month))
  const priority = period => finalizations.some(row => row.companyId === company.id && row.period === label(period)) || financial.some(row => row.companyId === company.id && row.period === label(period)) ? 0 : 2
  const opening = candidates.sort((a,b) => priority(a) - priority(b) || label(a).localeCompare(label(b)) || a.id.localeCompare(b.id))[0]
  if (!opening) throw new Error('账套启用期间不存在，请先创建启用账期')
  return { companyId: company.id, periodId: current.id, period: label(current), startDate: current.start_date, status: current.status, openingPeriodId: opening.id, openingPeriodLabel: label(opening), company }
}
export function validateInventoryOpeningRows(rows, scope) {
  validateScopedIds(rows, scope.companyId)
  const combinations = new Set()
  for (const row of rows) {
    if (row.periodId !== scope.periodId || row.period !== scope.period) throw new Error('期初明细不属于当前账期')
    if (![row.inventoryItemId, row.warehouseId, row.itemCode, row.itemName, row.warehouseName, row.unit].every(text) || !Number.isFinite(row.quantity) || row.quantity <= 0 || cents(row.amount) <= 0 || !['草稿', '已确认'].includes(row.status)) throw new Error('期初库存明细数量、金额或状态无效')
    codeOf(row.inventorySubject)
    if ((row.status === '已确认' && !text(row.movementId)) || (row.status === '草稿' && row.movementId != null)) throw new Error('期初库存入库关联状态无效')
    const key = JSON.stringify([row.inventoryItemId, row.warehouseId]); if (combinations.has(key)) throw new Error('期初存货与仓库重复'); combinations.add(key)
  }
  return rows
}
export function reconcileInventoryOpening(scope, rows, items, financial, financialFinals, inventoryFinals, movements, subjects) {
  validateInventoryOpeningRows(rows, scope); validateScopedIds(items, scope.companyId)
  const details = new Map(); const ledger = new Map(); const codes = new Set(items.filter(row => row.status === '启用').map(row => codeOf(row.inventorySubject)))
  for (const row of rows) { const code = codeOf(row.inventorySubject); codes.add(code); details.set(code, add(details.get(code) || 0, cents(row.amount))) }
  for (const row of financial) {
    if (row.companyId !== scope.companyId || row.period !== scope.period || !text(row.accountCode) || ledger.has(row.accountCode)) throw new Error('财务期初来源账期或科目无效、重复')
    ledger.set(row.accountCode, cents(row.openingDebit) - cents(row.openingCredit))
  }
  const scopedFinals = (values, name) => {
    const matches = values.filter(row => row.companyId === scope.companyId && row.period === scope.period)
    if (matches.length > 1 || matches.some(row => !text(row.finalizedAt) || !Number.isFinite(Date.parse(row.finalizedAt)))) throw new Error(`${name}确认信息无效`)
    return matches.length === 1
  }
  const financialOpeningFinalized = scopedFinals(financialFinals, '财务期初'); const inventoryOpeningFinalized = scopedFinals(inventoryFinals, '库存期初')
  let detail = 0; let book = 0
  const reconciledSubjects = [...codes].sort().map(code => {
    const detailCents = details.get(code) || 0; const bookCents = ledger.get(code) || 0
    detail = add(detail, detailCents); book = add(book, bookCents)
    return { accountCode: code, accountName: subjects.find(row => row.company_id === scope.companyId && row.code === code)?.name || null, detailAmount: detailCents / 100, ledgerAmount: bookCents / 100, differenceAmount: add(detailCents, -bookCents) / 100 }
  })
  const mismatches = reconciledSubjects.filter(row => row.differenceAmount !== 0)
  const hasBusiness = movements.some(row => row.companyId === scope.companyId && row.period === scope.period && ['已核验', '已生成凭证'].includes(row.status))
  const canEdit = scope.status === 'open' && scope.periodId === scope.openingPeriodId && !inventoryOpeningFinalized && !hasBusiness
  const canFinalize = canEdit && financialOpeningFinalized && mismatches.length === 0
  const message = inventoryOpeningFinalized ? '期初库存已确认锁定' : scope.periodId !== scope.openingPeriodId ? `仅启用账期 ${scope.openingPeriodLabel} 可以维护期初库存` : scope.status !== 'open' ? '已结账期间不能维护期初库存' : hasBusiness ? '本期已有核验后的出入库记录，不能补录期初库存' : !financialOpeningFinalized ? '请先在期初余额模块完成试算平衡并确认建账' : mismatches.length ? `以下存货科目与财务期初余额不一致：${mismatches.map(row => row.accountCode).join('、')}` : '存货明细金额与财务期初余额一致，可以确认锁定'
  return { companyId: scope.companyId, periodId: scope.periodId, period: scope.period, openingPeriodId: scope.openingPeriodId, openingPeriodLabel: scope.openingPeriodLabel, canEdit, canFinalize, subjects: reconciledSubjects, detailAmount: detail / 100, ledgerAmount: book / 100, differenceAmount: add(detail, -book) / 100, isReconciled: !mismatches.length, financialOpeningFinalized, inventoryOpeningFinalized, message }
}
export function readPreviewOpening(scope, subjects, storage = globalThis.localStorage) {
  const owned = key => { const rows = readInventoryArray(key, storage); if (rows.some(row => !text(row.companyId))) throw new Error('存货来源缺少账套标识'); return rows.filter(row => row.companyId === scope.companyId) }
  const all = readInventoryArray(inventoryKeys.opening, storage)
  if (all.some(row => !text(row.id) || !text(row.companyId)) || new Set(all.map(row => row.id)).size !== all.length) throw new Error('期初来源标识无效或重复')
  const rows = owned(inventoryKeys.opening).filter(row => row.periodId === scope.periodId)
  const items = owned(inventoryKeys.items); const warehouses = owned(openingKeys.warehouses)
  validateScopedIds(items, scope.companyId); validateScopedIds(warehouses, scope.companyId)
  const financial = owned(openingKeys.financial); const financialFinals = owned(openingKeys.financialFinals)
  const periods = readInventoryArray(openingKeys.periods, storage)
  const current = periods.find(row => row.id === scope.periodId && row.company_id === scope.companyId)
  const liveScope = inventoryOpeningScope(scope.company || { id: scope.companyId }, current, periods, financial, financialFinals)
  if (liveScope.period !== scope.period || liveScope.startDate !== scope.startDate) throw new Error('当前账期已变化，请刷新')
  const reconciliation = reconcileInventoryOpening(liveScope, rows, items, financial.filter(row => row.period === scope.period), financialFinals, owned(openingKeys.finals), owned(inventoryKeys.movements), subjects)
  return { rows, all, items, warehouses, scope: liveScope, reconciliation }
}
function requireLiveItem(row, items, warehouses, subjects, companyId) {
  const item = items.find(item => item.id === row.inventoryItemId && item.status === '启用')
  const warehouse = warehouses.find(item => item.id === row.warehouseId && item.status === '启用')
  if (!item || !warehouse) throw new Error('请选择本账套启用的存货与仓库')
  if (!selectableAccountSubjects(subjects, companyId).some(subject => subject.code === codeOf(row.inventorySubject))) throw new Error('存货科目须为本账套已启用末级科目')
  return { item, warehouse }
}
export function savePreviewOpening(scope, draft, subjects, actor, storage = globalThis.localStorage, editingId = null) {
  const state = readPreviewOpening(scope, subjects, storage)
  if (!state.reconciliation.canEdit) throw new Error(state.reconciliation.message)
  const old = editingId ? state.rows.find(row => row.id === editingId) : null
  if (editingId && (!old || old.inventoryItemId !== draft.inventoryItemId || old.warehouseId !== draft.warehouseId)) throw new Error('编辑时不能改变存货与仓库')
  if (!old && state.rows.some(row => row.inventoryItemId === draft.inventoryItemId && row.warehouseId === draft.warehouseId)) throw new Error('同一存货与仓库已登记，请编辑原明细')
  const item = state.items.find(row => row.id === draft.inventoryItemId)
  const { warehouse } = requireLiveItem({ ...draft, inventorySubject: item?.inventorySubject }, state.items, state.warehouses, subjects, scope.companyId)
  const now = new Date().toISOString()
  const record = { ...old, ...draft, id: old?.id || crypto.randomUUID(), companyId: scope.companyId, periodId: scope.periodId, period: scope.period,
    itemCode: item.itemCode, itemName: item.itemName, unit: item.unit, inventorySubject: item.inventorySubject, warehouseName: warehouse.warehouseName, status: '草稿', movementId: null, confirmedAt: null, confirmedBy: null,
    createdBy: old?.createdBy || actor, createdAt: old?.createdAt || now, updatedBy: actor, updatedAt: now }
  validateInventoryOpeningRows([record], scope)
  writeInventoryStorage([[inventoryKeys.opening, old ? state.all.map(row => row.id === old.id ? record : row) : [...state.all, record]]], storage)
  return record
}
export function deletePreviewOpening(scope, id, subjects, storage = globalThis.localStorage) {
  const state = readPreviewOpening(scope, subjects, storage)
  if (!state.reconciliation.canEdit) throw new Error(state.reconciliation.message)
  if (!state.rows.some(row => row.id === id && row.status === '草稿')) throw new Error('明细不存在、已确认或不属于当前账套')
  writeInventoryStorage([[inventoryKeys.opening, state.all.filter(row => row.id !== id)]], storage)
}
export function finalizePreviewOpening(scope, subjects, actor, storage = globalThis.localStorage) {
  const state = readPreviewOpening(scope, subjects, storage)
  if (!state.reconciliation.canFinalize) throw new Error(state.reconciliation.message)
  const now = new Date().toISOString(); const confirmed = []; const created = []
  for (const row of state.rows) {
    if (row.status !== '草稿' || row.movementId) throw new Error('期初明细状态异常，不能重复生成入库记录')
    requireLiveItem(row, state.items, state.warehouses, subjects, scope.companyId)
    const unitCost = new Decimal(row.amount).div(row.quantity).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber()
    if (!Number.isFinite(unitCost)) throw new Error('期初单位成本超出计算范围')
    const id = crypto.randomUUID()
    created.push({ id, companyId: scope.companyId, period: scope.period, movementDate: scope.startDate, billNo: `OPEN-${scope.period.replace('-', '')}-${row.id}`, movementType: '期初入库', inventoryName: row.itemName, warehouse: row.warehouseName, counterparty: null, unit: row.unit, quantity: row.quantity, amount: row.amount, inventoryItemId: row.inventoryItemId, warehouseId: row.warehouseId, direction: 'inbound', unitCost, confirmedAt: now, sourceDocument: '期初库存', status: '已核验', createdAt: now, updatedAt: now })
    confirmed.push({ ...row, status: '已确认', movementId: id, confirmedAt: now, confirmedBy: actor, updatedBy: actor, updatedAt: now })
  }
  const byId = new Map(confirmed.map(row => [row.id, row]))
  writeInventoryStorage([[inventoryKeys.opening, state.all.map(row => byId.get(row.id) || row)], [inventoryKeys.movements, [...readInventoryArray(inventoryKeys.movements, storage), ...created]], [openingKeys.finals, [...readInventoryArray(openingKeys.finals, storage), { companyId: scope.companyId, period: scope.period, finalizedAt: now, finalizedBy: actor }]]], storage)
}
