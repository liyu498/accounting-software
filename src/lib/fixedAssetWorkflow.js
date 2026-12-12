import Decimal from 'decimal.js'
import { sumDocumentMoney } from './documentRecordWorkflow.js'
import { validateScopedIds } from './financialSourceValidation.js'
import { selectableAccountSubjects } from './companyAccountMapping.js'

export const assetStorageKey = 'accounting-preview-fixed-asset-data-v1'
export const categoryStorageKey = 'accounting-preview-asset-categories-v1'
export const assetLineStorageKey = 'accounting-preview-depreciation-lines-v1'
export const assetBatchStorageKey = 'accounting-preview-depreciation-batches-v1'
export const depreciationMethods = ['平均年限法', '工作量法', '双倍余额递减法', '年数总和法']
export const sumAssetMoney = values => sumDocumentMoney(values)
export const assetRateLabel = value => new Decimal(value).times(100).toString() + '%'
export function assetPeriodIndex(value) {
  if (typeof value !== 'string' || !/^(19\d{2}|[2-9]\d{3})-(0[1-9]|1[0-2])$/.test(value)) throw new Error('资产账期格式须为有效 YYYY-MM')
  return Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7)) - 1
}
export function validateAssetFields(row) {
  assetPeriodIndex(row.period)
  const parsed = new Date(row.startDate + 'T00:00:00Z')
  if (typeof row.startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.startDate) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== row.startDate) throw new Error('固定资产启用日期无效')
  assetPeriodIndex(row.startDate.slice(0, 7))
  if (typeof row.assetCode !== 'string' || !row.assetCode.trim() || typeof row.assetName !== 'string' || !row.assetName.trim()) throw new Error('请填写资产编码和名称')
  const original = sumAssetMoney([row.originalValue]); const opening = sumAssetMoney([row.openingAccumulatedDepreciation])
  if (original <= 0 || (row.originalValue !== 0 && original === 0) || (row.openingAccumulatedDepreciation !== 0 && opening === 0) || !Number.isSafeInteger(row.usefulLifeMonths) || row.usefulLifeMonths <= 0 || !Number.isSafeInteger(row.openingDepreciationMonths) || row.openingDepreciationMonths < 0 || row.openingDepreciationMonths > row.usefulLifeMonths || typeof row.residualRate !== 'number' || !Number.isFinite(row.residualRate) || row.residualRate < 0 || row.residualRate > 1) throw new Error('资产金额、期限、残值率或期初已折旧月数无效')
  const depreciable = new Decimal(original).times(new Decimal(1).minus(row.residualRate)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber()
  if (opening > depreciable) throw new Error('期初累计折旧不得超过可折旧金额')
  return { original, opening, depreciable }
}
export function validateAssetCategories(rows, companyId) {
  if (!Array.isArray(rows)) throw new Error('资产类别不是有效列表')
  validateScopedIds(rows.map(row => ({ ...row, companyId: row.company_id })), companyId)
  for (const row of rows) {
    if (![row.code, row.name, row.depreciation_method, row.asset_account, row.accumulated_depreciation_account].every(value => typeof value === 'string' && value.trim()) || !Number.isSafeInteger(row.useful_life_months) || row.useful_life_months <= 0 || typeof row.residual_rate !== 'number' || !Number.isFinite(row.residual_rate) || row.residual_rate < 0 || row.residual_rate > 1 || ![0, 1].includes(row.is_enabled) || (row.expense_account !== null && typeof row.expense_account !== 'string')) throw new Error('资产类别参数无效')
  }
  if (new Set(rows.map(row => row.code.trim())).size !== rows.length) throw new Error('资产类别编码重复')
  return rows
}
export function validateAssetSnapshot(assets, categories, batch, lines, scope) {
  assetPeriodIndex(scope.period); validateScopedIds(assets, scope.companyId); validateAssetCategories(categories, scope.companyId); validateScopedIds(lines, scope.companyId)
  for (const row of assets) {
    validateAssetFields(row)
    if (row.period > scope.period || typeof row.category !== 'string' || typeof row.status !== 'string' || (row.categoryId !== null && typeof row.categoryId !== 'string') || (row.sourceDocument !== null && typeof row.sourceDocument !== 'string')) throw new Error('资产不属于当前取数范围或字段无效')
  }
  if (new Set(assets.map(row => row.assetCode.trim())).size !== assets.length) throw new Error('资产编码重复')
  if (!batch && lines.length) throw new Error('折旧明细缺少所属批次')
  if (batch) {
    validateScopedIds([batch], scope.companyId)
    if (batch.period !== scope.period || !Number.isSafeInteger(batch.assetCount) || batch.assetCount <= 0 || sumAssetMoney([batch.depreciationAmount]) <= 0 || (batch.voucherId !== null && typeof batch.voucherId !== 'string')) throw new Error('折旧批次归属或金额无效')
  }
  const legacySummary = Boolean(batch && !lines.length)
  for (const row of lines) {
    if (row.period !== scope.period || row.batchId !== batch.id || typeof row.assetId !== 'string' || !row.assetId || !Number.isSafeInteger(row.monthsDepreciated) || row.monthsDepreciated <= 0 || row.voucherId !== batch.voucherId || ![row.assetCode, row.assetName, row.expenseAccount, row.accumulatedDepreciationAccount].every(value => typeof value === 'string' && value.trim())) throw new Error('折旧明细归属、科目或凭证关联无效')
    for (const field of ['depreciableAmount', 'openingAccumulatedDepreciation', 'depreciationAmount', 'closingAccumulatedDepreciation', 'closingNetValue']) sumAssetMoney([row[field]])
    if (row.depreciationAmount <= 0 || sumAssetMoney([row.openingAccumulatedDepreciation, row.depreciationAmount]) !== row.closingAccumulatedDepreciation || row.closingAccumulatedDepreciation > row.depreciableAmount) throw new Error('折旧明细金额关系不一致')
  }
  if (new Set(lines.map(row => row.assetId)).size !== lines.length) throw new Error('本期资产折旧明细重复')
  if (batch && lines.length && (batch.assetCount !== lines.length || sumAssetMoney(lines.map(row => row.depreciationAmount)) !== batch.depreciationAmount)) throw new Error('折旧批次汇总与明细不一致')
  sumAssetMoney(assets.map(row => row.originalValue))
  return { assets, categories, batch, lines, legacySummary }
}
export function assetDraftFromRecord(row) {
  return { assetCode: row.assetCode, assetName: row.assetName, categoryId: row.categoryId || '', startDate: row.startDate, originalValue: String(row.originalValue), usefulLifeMonths: String(row.usefulLifeMonths), residualRate: new Decimal(row.residualRate).times(100).toString(), openingAccumulatedDepreciation: String(row.openingAccumulatedDepreciation), openingDepreciationMonths: String(row.openingDepreciationMonths), sourceDocument: row.sourceDocument || '' }
}
export function assetDraftInput(draft, scope, categories, previous = null) {
  const category = categories.find(row => row.id === draft.categoryId && row.company_id === scope.companyId)
  if (!category || (category.is_enabled !== 1 && category.id !== previous?.categoryId)) throw new Error('请选择资产类别；新类别须处于启用状态')
  const input = { ...scope, assetCode: draft.assetCode.trim(), assetName: draft.assetName.trim(), categoryId: category.id, startDate: draft.startDate, originalValue: draft.originalValue.trim() ? Number(draft.originalValue) : NaN, usefulLifeMonths: draft.usefulLifeMonths.trim() ? Number(draft.usefulLifeMonths) : NaN, residualRate: draft.residualRate.trim() ? new Decimal(draft.residualRate).div(100).toNumber() : NaN, openingAccumulatedDepreciation: draft.openingAccumulatedDepreciation.trim() ? Number(draft.openingAccumulatedDepreciation) : NaN, openingDepreciationMonths: draft.openingDepreciationMonths.trim() ? Number(draft.openingDepreciationMonths) : NaN, sourceDocument: draft.sourceDocument.trim() || undefined }
  validateAssetFields(input)
  return input
}
export function readAssetStorage(key, storage = globalThis.localStorage) {
  const text = storage.getItem(key)
  if (text === null) return []
  const rows = JSON.parse(text)
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object')) throw new Error('浏览器固定资产资料无效')
  return rows
}
export const readBrowserAssets = (storage = globalThis.localStorage) => readAssetStorage(assetStorageKey, storage)
export function assetHasHistory(asset, lines, batches) {
  return lines.some(row => row.companyId === asset.companyId && row.assetId === asset.id) || batches.some(batch => batch.companyId === asset.companyId && batch.period >= asset.period && batch.assetCount > 0 && !lines.some(row => row.batchId === batch.id))
}
export function assetPolicyChanged(old, next) {
  return ['categoryId', 'startDate', 'originalValue', 'usefulLifeMonths', 'residualRate', 'openingAccumulatedDepreciation', 'openingDepreciationMonths'].some(field => old[field] !== next[field])
}
export function writeBrowserAsset(record, categories, storage = globalThis.localStorage) {
  validateAssetFields(record)
  const rows = readBrowserAssets(storage); const old = rows.find(row => row.id === record.id)
  if (old && (old.companyId !== record.companyId || old.period !== record.period)) throw new Error('原资产不属于当前账套或登记账期')
  const category = categories.find(row => row.id === record.categoryId && row.company_id === record.companyId)
  if (!category || (category.is_enabled !== 1 && old?.categoryId !== category.id)) throw new Error('资产类别不存在或已停用')
  if (old && assetPolicyChanged(old, record) && assetHasHistory(old, readAssetStorage(assetLineStorageKey, storage), readAssetStorage(assetBatchStorageKey, storage))) throw new Error('已有折旧业务的资产不可修改计提政策')
  if (rows.some(row => row.id !== record.id && row.companyId === record.companyId && row.assetCode.trim() === record.assetCode.trim())) throw new Error('当前账套资产编码重复')
  const policy = old && old.categoryId === record.categoryId ? old : { depreciationMethod: category.depreciation_method, assetAccount: category.asset_account, accumulatedDepreciationAccount: category.accumulated_depreciation_account, expenseAccount: category.expense_account }
  const next = { ...old, ...record, category: category.name, depreciationMethod: policy.depreciationMethod, assetAccount: policy.assetAccount, accumulatedDepreciationAccount: policy.accumulatedDepreciationAccount, expenseAccount: policy.expenseAccount }
  storage.setItem(assetStorageKey, JSON.stringify([next, ...rows.filter(row => row.id !== record.id)]))
  return next
}
export const assetSubjectCode = value => String(value || '').trim().split(/\s+/)[0] || ''
export function categoryDraftFromRecord(row) {
  return { code: row.code, name: row.name, usefulLifeMonths: String(row.useful_life_months), residualRate: new Decimal(row.residual_rate).times(100).toString(), depreciationMethod: row.depreciation_method, assetAccount: assetSubjectCode(row.asset_account), accumulatedDepreciationAccount: assetSubjectCode(row.accumulated_depreciation_account), expenseAccount: assetSubjectCode(row.expense_account), isEnabled: row.is_enabled === 1 }
}
export function categoryDraftInput(draft, companyId, subjects, previous = null) {
  const input = { companyId, code: draft.code.trim(), name: draft.name.trim(), usefulLifeMonths: draft.usefulLifeMonths.trim() ? Number(draft.usefulLifeMonths) : NaN, residualRate: draft.residualRate.trim() ? new Decimal(draft.residualRate).div(100).toNumber() : NaN, depreciationMethod: draft.depreciationMethod, assetAccount: draft.assetAccount, accumulatedDepreciationAccount: draft.accumulatedDepreciationAccount, expenseAccount: draft.expenseAccount || undefined, isEnabled: draft.isEnabled }
  validateAssetCategories([{ id: previous?.id || 'new', company_id: companyId, code: input.code, name: input.name, useful_life_months: input.usefulLifeMonths, residual_rate: input.residualRate, depreciation_method: input.depreciationMethod, asset_account: input.assetAccount, accumulated_depreciation_account: input.accumulatedDepreciationAccount, expense_account: input.expenseAccount || null, is_enabled: input.isEnabled ? 1 : 0 }], companyId)
  if (!depreciationMethods.includes(input.depreciationMethod)) throw new Error('请选择有效折旧方法')
  const options = selectableAccountSubjects(subjects, companyId)
  for (const [field, oldField] of [['assetAccount', 'asset_account'], ['accumulatedDepreciationAccount', 'accumulated_depreciation_account'], ['expenseAccount', 'expense_account']]) {
    const code = input[field]
    if (!code && field === 'expenseAccount') continue
    if (!input.isEnabled && previous && code === assetSubjectCode(previous[oldField])) continue
    if (!options.some(row => row.code === code)) throw new Error('请选择当前账套已启用的末级科目')
  }
  return input
}
export function writeAssetStorageTransaction(values, storage = globalThis.localStorage) {
  const before = values.map(([key]) => [key, storage.getItem(key)])
  try { for (const [key, value] of values) storage.setItem(key, JSON.stringify(value)) }
  catch (failure) {
    try { for (const [key, value] of before) { if (value === null) storage.removeItem(key); else storage.setItem(key, value) } }
    catch { throw new Error('预览存储失败且无法恢复原资料，请停止修改并检查浏览器存储') }
    throw failure
  }
}
export function writeBrowserAssetCategory(record, storage = globalThis.localStorage) {
  validateAssetCategories([record], record.company_id)
  const categories = readAssetStorage(categoryStorageKey, storage); const assets = readBrowserAssets(storage)
  const old = categories.find(row => row.id === record.id)
  if (old && old.company_id !== record.company_id) throw new Error('类别不属于当前账套')
  if (categories.some(row => row.id !== record.id && row.company_id === record.company_id && row.code.trim() === record.code.trim())) throw new Error('资产类别编码重复')
  const next = { ...old, ...record }
  writeAssetStorageTransaction([[categoryStorageKey, [next, ...categories.filter(row => row.id !== record.id)]], [assetStorageKey, assets.map(row => row.companyId === record.company_id && row.categoryId === record.id ? { ...row, category: record.name } : row)]], storage)
  return next
}
