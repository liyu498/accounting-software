import assert from 'node:assert/strict'
import test from 'node:test'
let workflow
try { workflow = await import('../src/lib/fixedAssetWorkflow.js') } catch { /* Missing behavior is asserted below. */ }
const asset = { id: 'a1', companyId: 'c1', period: '2026-11', assetCode: 'FA1', assetName: '测试设备', categoryId: 'cat1', category: '设备', startDate: '2026-10-12', originalValue: 0.29, usefulLifeMonths: 2, residualRate: 0, depreciationMethod: '平均年限法', assetAccount: '1601', accumulatedDepreciationAccount: '1602', expenseAccount: '6602', openingAccumulatedDepreciation: 0, openingDepreciationMonths: 0, sourceDocument: '原登记资料', status: '待确认', createdAt: '', updatedAt: '' }
const category = { id: 'cat1', company_id: 'c1', code: 'EQ', name: '设备', useful_life_months: 2, residual_rate: 0, depreciation_method: '平均年限法', asset_account: '1601', accumulated_depreciation_account: '1602', expense_account: '6602', is_enabled: 1, created_at: '', updated_at: '' }
const scope = { companyId: 'c1', period: '2026-11' }
const line = { id: 'l1', batchId: 'b1', companyId: 'c1', period: '2026-11', assetId: 'a1', assetCode: '原编码', assetName: '原名称', category: '原类别', depreciationMethod: '平均年限法', expenseAccount: '6602', accumulatedDepreciationAccount: '1602', depreciableAmount: 0.29, monthsDepreciated: 1, openingAccumulatedDepreciation: 0, depreciationAmount: 0.15, closingAccumulatedDepreciation: 0.15, closingNetValue: 0.14, voucherId: null, status: '待复核', createdAt: '', updatedAt: '' }
const batch = { id: 'b1', companyId: 'c1', period: '2026-11', assetCount: 1, depreciationAmount: 0.15, voucherId: null, voucherNumber: null, status: '待复核', createdAt: '', updatedAt: '' }
const subjects = ['1601', '1602', '6602'].map(code => ({ code, name: code + '科目', company_id: 'c1', parent_code: null, is_detail: 1, is_enabled: 1 }))
test('asset values reject damaged dates and non-cent amounts but permit historical activation and rounded depreciable limits', () => {
  assert.ok(workflow, 'fixed asset workflow missing')
  assert.equal(workflow.validateAssetFields(asset).depreciable, 0.29)
  assert.equal(workflow.validateAssetFields({ ...asset, startDate: '2025-01-01', residualRate: 0.05, openingAccumulatedDepreciation: 0.28 }).depreciable, 0.28)
  for (const change of [{ startDate: '2026-02-30' }, { originalValue: Infinity }, { originalValue: null }, { originalValue: 0.001 }, { openingAccumulatedDepreciation: 0.001 }, { openingAccumulatedDepreciation: 0.3 }, { residualRate: NaN }, { openingDepreciationMonths: 3 }]) assert.throws(() => workflow.validateAssetFields({ ...asset, ...change }))
})
test('asset snapshot validates batch totals, actual voucher links and source scopes without replacing historical line labels', () => {
  assert.ok(workflow)
  const snapshot = workflow.validateAssetSnapshot([asset], [category], batch, [line], scope)
  assert.equal(snapshot.lines[0].assetName, '原名称'); assert.equal(snapshot.legacySummary, false)
  assert.equal(workflow.validateAssetSnapshot([asset], [category], batch, [], scope).legacySummary, true)
  for (const [b, l] of [[{ ...batch, depreciationAmount: 0.16 }, line], [batch, { ...line, companyId: 'foreign' }], [batch, { ...line, closingAccumulatedDepreciation: 0.16 }], [{ ...batch, voucherId: 'real-voucher' }, line], [null, line]]) assert.throws(() => workflow.validateAssetSnapshot([asset], [category], b, [l], scope))
  assert.throws(() => workflow.validateAssetSnapshot([{ ...asset, period: '2026-12' }], [category], null, [], scope))
})
test('asset draft editing retains recorded policy and never guesses a category by matching names', () => {
  assert.ok(workflow)
  const draft = workflow.assetDraftFromRecord({ ...asset, categoryId: null, residualRate: 0.0007 })
  assert.equal(draft.categoryId, ''); assert.equal(draft.residualRate, '0.07')
  const input = workflow.assetDraftInput({ ...workflow.assetDraftFromRecord(asset), assetName: '已修改名称' }, scope, [category])
  assert.equal(input.originalValue, 0.29); assert.equal(input.sourceDocument, '原登记资料')
  assert.throws(() => workflow.assetDraftInput({ ...draft, categoryId: '' }, scope, [category]))
})
test('browser asset writes keep unknown metadata and snapshotted subjects and reject foreign or posted policy changes', () => {
  assert.ok(workflow)
  const data = new Map(); const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
  storage.setItem('accounting-preview-fixed-asset-data-v1', JSON.stringify([{ ...asset, extra: 'keep' }]))
  storage.setItem('accounting-preview-depreciation-lines-v1', JSON.stringify([line]))
  storage.setItem('accounting-preview-depreciation-batches-v1', JSON.stringify([batch]))
  const updated = workflow.writeBrowserAsset({ ...asset, assetName: '新名称' }, [category], storage)
  assert.equal(updated.extra, 'keep'); assert.equal(updated.expenseAccount, '6602')
  assert.throws(() => workflow.writeBrowserAsset({ ...asset, originalValue: 0.3 }, [category], storage), /折旧/)
  assert.throws(() => workflow.writeBrowserAsset({ ...asset, companyId: 'foreign' }, [category], storage), /账套/)
  storage.setItem('accounting-preview-fixed-asset-data-v1', '{bad'); assert.throws(() => workflow.readBrowserAssets(storage))
})
test('category drafts require selected owned structural leaf subjects and retain disabled historical mappings only while disabled', () => {
  assert.equal(typeof workflow?.categoryDraftInput, 'function', 'category subject validation missing')
  const draft = workflow.categoryDraftFromRecord(category)
  assert.equal(workflow.categoryDraftInput(draft, 'c1', subjects).assetAccount, '1601')
  assert.throws(() => workflow.categoryDraftInput({ ...draft, assetAccount: 'foreign' }, 'c1', subjects))
  assert.throws(() => workflow.categoryDraftInput(draft, 'c1', [...subjects, { ...subjects[0], code: 'CHILD', parent_code: '1601' }]))
  const inactive = subjects.map(row => ({ ...row, is_enabled: 0 }))
  assert.doesNotThrow(() => workflow.categoryDraftInput({ ...draft, isEnabled: false }, 'c1', inactive, category))
  assert.throws(() => workflow.categoryDraftInput(draft, 'c1', inactive, category))
})
test('browser category rename is atomic with asset labels and never rewrites snapshotted asset policy', () => {
  assert.equal(typeof workflow?.writeBrowserAssetCategory, 'function', 'category preview transaction missing')
  const data = new Map(); let writes = 0
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => { writes++; if (writes === 2) throw new Error('模拟第二步失败'); data.set(key, value) }, removeItem: key => data.delete(key) }
  data.set(workflow.assetStorageKey, JSON.stringify([asset])); data.set(workflow.categoryStorageKey, JSON.stringify([category]))
  const next = { ...category, name: '新类别名称', expense_account: 'NEW' }
  assert.throws(() => workflow.writeBrowserAssetCategory(next, storage), /模拟第二步失败/)
  assert.equal(JSON.parse(data.get(workflow.categoryStorageKey))[0].name, '设备')
  assert.equal(JSON.parse(data.get(workflow.assetStorageKey))[0].category, '设备')
  workflow.writeBrowserAssetCategory(next, storage)
  const retained = JSON.parse(data.get(workflow.assetStorageKey))[0]
  assert.equal(retained.category, '新类别名称'); assert.equal(retained.expenseAccount, '6602'); assert.equal(retained.residualRate, 0)
})
