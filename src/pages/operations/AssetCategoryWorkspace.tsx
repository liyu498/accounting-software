import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { FilePenLine, Plus, Power, RefreshCw, Search, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { selectableAccountSubjects, validateAccountSubjects } from '../../lib/companyAccountMapping.js'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { assetStorageKey, assetRateLabel, categoryDraftFromRecord, categoryDraftInput, categoryStorageKey, depreciationMethods, readAssetStorage, validateAssetCategories, writeAssetStorageTransaction, writeBrowserAssetCategory } from '../../lib/fixedAssetWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import type { AccountCode } from '../../stores/accountStore'
import { getAssetCategories, useAssetCategoryStore, type AssetCategory } from '../../stores/assetCategoryStore'
import { useCompanyStore } from '../../stores/companyStore'

type Draft = { code: string; name: string; usefulLifeMonths: string; residualRate: string; depreciationMethod: string; assetAccount: string; accumulatedDepreciationAccount: string; expenseAccount: string; isEnabled: boolean }
type Sources = { categories: AssetCategory[]; subjects: AccountCode[] }
const blank = (): Draft => ({ code: '', name: '', usefulLifeMonths: '60', residualRate: '0', depreciationMethod: '平均年限法', assetAccount: '', accumulatedDepreciationAccount: '', expenseAccount: '', isEnabled: true })
const button = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 border border-slate-300 px-2 text-xs hover:border-slate-500 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
const inputClass = 'h-9 w-full min-w-0 border border-slate-300 bg-transparent px-2 text-sm dark:border-[#2e3a4a]'
const cell = 'break-words border-b border-slate-200 px-2 py-3 align-top dark:border-[#26303d]'
const muted = 'text-slate-600 dark:text-slate-400'

export function AssetCategoryWorkspace() {
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const scope = JSON.stringify([companyId])
  const collection = useScopedCollection<Sources>(scope, async () => {
    const categories = isTauri ? await getAssetCategories(companyId!) : readAssetStorage(categoryStorageKey).filter((row: AssetCategory) => row.company_id === companyId)
    const subjects = validateAccountSubjects(await invoke<AccountCode[]>('get_account_codes', { companyId }), companyId)
    return [{ categories: validateAssetCategories(categories, companyId), subjects }]
  }, Boolean(companyId))
  const categories = collection.rows[0]?.categories || []; const subjects = collection.rows[0]?.subjects || []
  const [keyword, setKeyword] = useState(''); const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [viewingId, setViewingId] = useState<string | null>(null); const [editing, setEditing] = useState<AssetCategory | null | undefined>(undefined)
  const [editorScope, setEditorScope] = useState(''); const [draft, setDraft] = useState<Draft>(blank)
  const [busy, setBusy] = useState(false); const [notice, setNotice] = useState<string | null>(null); const [failure, setFailure] = useState<string | null>(null)
  useEffect(() => { setViewingId(null); setEditing(undefined); setBusy(false); setNotice(null); setFailure(null); setKeyword(''); setStatus('all'); setPage(1) }, [scope])
  useEffect(() => { setPage(1) }, [keyword, status, pageSize])
  const filteredRecords = categories.filter(row => (status === 'all' || (status === 'enabled' ? row.is_enabled === 1 : status === 'disabled' ? row.is_enabled === 0 : !row.expense_account)) && [row.code, row.name, row.depreciation_method, row.asset_account, row.accumulated_depreciation_account, row.expense_account].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const categoryPage = paginateOperationalRows(filteredRecords, page, pageSize)
  const exportHeaders = ['类别编码', '类别名称', '使用期限(月)', '残值率', '折旧方法', '资产科目', '累计折旧科目', '费用科目', '启用状态']
  const exportRows = filteredRecords.map(row => [row.code, row.name, row.useful_life_months, row.residual_rate, row.depreciation_method, row.asset_account, row.accumulated_depreciation_account, row.expense_account || '未登记', row.is_enabled ? '启用' : '停用'])
  const viewing = categories.find(row => row.id === viewingId)
  const openEditor = (row: AssetCategory | null) => { if (!collection.ready || busy) return; setEditing(row); setEditorScope(scope); setFailure(null); setNotice(null); setDraft(row ? categoryDraftFromRecord(row) : blank()) }
  const saveCategory = async (event: FormEvent) => {
    event.preventDefault(); if (!collection.ready || busy || editing === undefined || editorScope !== scope || !companyId) return
    let input
    try { input = categoryDraftInput(draft, companyId, subjects, editing); if (categories.some(row => row.id !== editing?.id && row.code === input.code)) throw new Error('当前账套类别编码重复') }
    catch (error) { setFailure(documentErrorMessage(error)); return }
    const expected = collection.captureScope(); setBusy(true); setFailure(null)
    try {
      if (isTauri) {
        if (editing) await useAssetCategoryStore.getState().updateAssetCategory(editing.id, input)
        else await useAssetCategoryStore.getState().createAssetCategory(input)
      } else {
        const now = new Date().toISOString()
        writeBrowserAssetCategory({ ...editing, id: editing?.id || 'preview-category-' + crypto.randomUUID(), company_id: companyId, code: input.code, name: input.name, useful_life_months: input.usefulLifeMonths, residual_rate: input.residualRate, depreciation_method: input.depreciationMethod, asset_account: input.assetAccount, accumulated_depreciation_account: input.accumulatedDepreciationAccount, expense_account: input.expenseAccount || null, is_enabled: input.isEnabled ? 1 : 0, created_at: editing?.created_at || now, updated_at: now })
      }
      if (!collection.isCurrent(expected)) return
      setEditing(undefined); setNotice('资产类别已保存，既有资产计提政策未改写。'); await collection.refresh()
    } catch (error) { if (collection.isCurrent(expected)) setFailure('保存类别失败：' + documentErrorMessage(error)) }
    finally { if (collection.isCurrent(expected)) setBusy(false) }
  }
  const mutate = async (row: AssetCategory, action: 'toggle' | 'delete') => {
    if (!collection.ready || busy || !companyId) return
    if (action === 'delete' && !await confirmAction({ title: '删除确认', confirmLabel: '确认删除', tone: 'danger', message: '删除资产类别 ' + row.code + '？已有资产引用的类别不能删除。' })) return
    const expected = collection.captureScope(); setBusy(true); setFailure(null); setNotice(null)
    try {
      if (isTauri) {
        if (action === 'delete') await useAssetCategoryStore.getState().deleteAssetCategory(row.id, companyId)
        else await useAssetCategoryStore.getState().toggleAssetCategory(row.id, companyId)
      } else if (action === 'delete') {
        if (readAssetStorage(assetStorageKey).some((asset: { companyId: string; categoryId: string | null }) => asset.companyId === companyId && asset.categoryId === row.id)) throw new Error('已有固定资产引用该类别，不能删除')
        writeAssetStorageTransaction([[categoryStorageKey, readAssetStorage(categoryStorageKey).filter((item: AssetCategory) => item.id !== row.id)]])
      } else {
        const next = { ...row, is_enabled: row.is_enabled ? 0 : 1, updated_at: new Date().toISOString() }
        categoryDraftInput(categoryDraftFromRecord(next), companyId, subjects, row)
        writeBrowserAssetCategory(next)
      }
      if (!collection.isCurrent(expected)) return
      setNotice(action === 'delete' ? '类别已删除。' : '类别启用状态已更新。'); await collection.refresh()
    } catch (error) { if (collection.isCurrent(expected)) setFailure('类别操作失败：' + documentErrorMessage(error)) }
    finally { if (collection.isCurrent(expected)) setBusy(false) }
  }
  const identity = (row: AssetCategory) => <><button type="button" aria-label={'查看资产类别 ' + row.code} className="break-all text-left font-medium text-[#145369] dark:text-[#67c6df]" onClick={() => setViewingId(row.id)}>{row.code}</button><p className="mt-1 break-words">{row.name}</p></>
  const actions = (row: AssetCategory) => <div className="flex flex-wrap justify-end gap-2"><button type="button" aria-label={'编辑资产类别 ' + row.code} title="编辑类别" disabled={busy || !collection.ready} onClick={() => openEditor(row)} className={button + ' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5" /></button><button type="button" aria-label={(row.is_enabled ? '停用' : '启用') + '资产类别 ' + row.code} title={row.is_enabled ? '停用类别' : '启用类别'} disabled={busy || !collection.ready} onClick={() => void mutate(row, 'toggle')} className={button + ' w-8 px-0'}><Power className="h-3.5 w-3.5" /></button><button type="button" aria-label={'删除资产类别 ' + row.code} title="删除类别" disabled={busy || !collection.ready} onClick={() => void mutate(row, 'delete')} className={button + ' w-8 px-0'}><Trash2 className="h-3.5 w-3.5" /></button></div>
  return <main data-operational-export-root className="@container min-h-full min-w-0 bg-white text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">资产类别与计提政策</h1><p className={'mt-1 break-words text-xs ' + muted}>{company?.name}</p></div><div className="flex min-w-0 flex-wrap gap-2"><WorkspaceRulesButton><p className={'mt-2 max-w-[75ch] leading-6 ' + muted}>类别默认政策复制到新资产；改名只同步类别名称，不追溯修改既有资产折旧方法、金额或科目快照。当前仅平均年限法支持自动计算，其他方法仅登记。启用类别使用本账套已启用末级科目；停用不会删除历史政策。已有资产引用的类别不得删除，操作不会自动制证。</p><Link to="/settings/audit-log" className="mt-2 inline-block text-[#145369] dark:text-[#67c6df]">系统操作日志</Link></WorkspaceRulesButton><OperationalExportActions sourceResource="inventory" title="资产类别与计提政策" companyName={company?.name} exportHeaders={exportHeaders} exportRows={exportRows} exportColumnFormats={{ '残值率': '0.########%' }} disabled={!collection.ready} onNotice={setNotice} /><button type="button" className={button} disabled={busy} onClick={() => void collection.refresh()}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" disabled={!collection.ready || busy} onClick={() => openEditor(null)} className={button + ' bg-[#145369] text-white hover:bg-[#0f4052]'}><Plus className="h-3.5 w-3.5" />新增类别</button></div></header>
    <nav aria-label="资产配置关联业务" className="flex flex-wrap gap-x-4 border-b border-slate-200 px-3 py-2.5 text-xs dark:border-[#26303d]"><Link to="/depreciation" className="text-[#145369] dark:text-[#67c6df]">资产卡片与折旧</Link><Link to="/settings/account-codes" className="text-[#145369] dark:text-[#67c6df]">会计科目</Link></nav>
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[['类别总数', categories.length], ['启用类别', categories.filter(row => row.is_enabled === 1).length], ['待补费用科目', categories.filter(row => !row.expense_account).length], ['非平均年限法', categories.filter(row => row.depreciation_method !== '平均年限法').length]].map(([label, value]) => <div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className={'text-xs ' + muted}>{label}</dt><dd className="font-semibold tabular-nums">{collection.ready ? value : '—'}</dd></div>)}</dl>
    <div className="flex flex-wrap gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]"><select aria-label="类别状态筛选" value={status} onChange={event => setStatus(event.target.value)} className={inputClass + ' basis-48'}>{[['all', '全部类别'], ['enabled', '启用'], ['disabled', '停用'], ['missing', '未登记费用科目']].map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><label className="relative min-w-0 flex-1 basis-56"><Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-500" /><input aria-label="搜索资产类别" className={inputClass + ' pl-8'} placeholder="类别编码 / 名称 / 方法 / 科目" value={keyword} onChange={event => setKeyword(event.target.value)} /></label></div>
    {notice && <p role="status" className="p-3 text-xs">{notice}</p>}{failure && editing === undefined && <p role="alert" className="p-3 text-sm text-red-700 dark:text-red-300">{failure}</p>}{collection.error && <p role="alert" className="p-3 text-sm text-red-700 dark:text-red-300">类别资料读取失败：{documentErrorMessage(collection.error)}</p>}{collection.loading && <p className="p-6 text-center text-sm">正在读取类别及科目...</p>}
    {collection.ready && <>{!filteredRecords.length ? <p className="p-6 text-center text-sm">当前范围没有资产类别。</p> : <><table aria-label="资产类别政策表" className="hidden w-full table-fixed text-left text-xs @[56rem]:table"><colgroup>{['20%', '24%', '30%', '10%', '16%'].map((width, index) => <col key={index} style={{ width }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['类别编码 / 名称', '默认计提政策', '默认科目', '状态', '操作'].map(label => <th key={label} scope="col" className={cell}>{label}</th>)}</tr></thead><tbody>{categoryPage.rows.map(row => <tr key={row.id}><td className={cell}>{identity(row)}</td><td className={cell}><p>{row.depreciation_method}</p><p className="mt-1">{row.useful_life_months} 月 · 残值 {assetRateLabel(row.residual_rate)}</p></td><td className={cell}><p>资产：{row.asset_account}</p><p className="mt-1">累计折旧：{row.accumulated_depreciation_account}</p><p className="mt-1">费用：{row.expense_account || '未登记'}</p></td><td className={cell}>{row.is_enabled ? '启用' : '停用'}</td><td className={cell}>{actions(row)}</td></tr>)}</tbody></table><div className="divide-y divide-slate-200 @[56rem]:hidden dark:divide-[#26303d]">{categoryPage.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="min-w-0 font-normal">{identity(row)}</h2><span>{row.is_enabled ? '启用' : '停用'}</span></div><dl className="my-3 grid gap-3 sm:grid-cols-2">{[['默认计提政策', row.depreciation_method + ' · ' + row.useful_life_months + ' 月'], ['残值率', assetRateLabel(row.residual_rate)], ['资产科目', row.asset_account], ['累计折旧科目', row.accumulated_depreciation_account], ['费用科目', row.expense_account || '未登记']].map(([label, value]) => <Info key={label} label={label} value={value} />)}</dl>{actions(row)}</article>)}</div></>}<OperationalPagination page={categoryPage} onPageChange={setPage} onPageSizeChange={setPageSize} /></>}
    {viewing && collection.ready && <DocumentDialog title="资产类别详情" width="max-w-3xl" onClose={() => setViewingId(null)}><div className="p-4"><h2 className="break-all text-base font-semibold">{viewing.code} · {viewing.name}</h2><dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">{[['启用状态', viewing.is_enabled ? '启用' : '停用'], ['折旧方法', viewing.depreciation_method], ['使用期限(月)', String(viewing.useful_life_months)], ['残值率', assetRateLabel(viewing.residual_rate)], ['资产科目', viewing.asset_account], ['累计折旧科目', viewing.accumulated_depreciation_account], ['费用科目', viewing.expense_account || '未登记']].map(([label, value]) => <Info key={label} label={label} value={value} />)}</dl></div></DocumentDialog>}
    {editing !== undefined && editorScope === scope && <CategoryEditor key={scope + (editing?.id || 'new')} draft={draft} setDraft={setDraft} subjects={subjects} companyId={companyId!} editing={Boolean(editing)} busy={busy} failure={failure} onClose={() => setEditing(undefined)} onSubmit={saveCategory} />}
  </main>
}
function Info({ label, value }: { label: string; value: string }) { return <div className="min-w-0"><dt className={'text-xs ' + muted}>{label}</dt><dd className="mt-1 break-words">{value}</dd></div> }
function CategoryEditor({ draft, setDraft, subjects, companyId, editing, busy, failure, onClose, onSubmit }: { draft: Draft; setDraft: (draft: Draft) => void; subjects: AccountCode[]; companyId: string; editing: boolean; busy: boolean; failure: string | null; onClose: () => void; onSubmit: (event: FormEvent) => void }) {
  const initial = useRef(JSON.stringify(draft)); const close = async () => { if (!busy && (initial.current === JSON.stringify(draft) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的类别修改？' }))) onClose() }
  const change = (key: keyof Draft, value: string | boolean) => setDraft({ ...draft, [key]: value })
  const options = selectableAccountSubjects(subjects, companyId)
  return <DocumentDialog title={editing ? '编辑资产类别' : '新增资产类别'} label="资产类别编辑" width="max-w-2xl" busy={busy} onClose={() => void close()}><form onSubmit={onSubmit}>{failure && <p role="alert" className="px-4 pt-3 text-sm text-red-700 dark:text-red-300">{failure}</p>}<fieldset disabled={busy} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">{([['code', '类别编码', 'text'], ['name', '类别名称', 'text'], ['usefulLifeMonths', '使用期限(月)', 'number'], ['residualRate', '残值率(%)', 'number']] as Array<[keyof Draft, string, string]>).map(([key, label, type]) => <label key={key} className="grid min-w-0 gap-1">{label}<input aria-label={label} required className={inputClass} type={type} min={key === 'usefulLifeMonths' ? '1' : key === 'residualRate' ? '0' : undefined} max={key === 'residualRate' ? '100' : undefined} step={key === 'usefulLifeMonths' ? '1' : key === 'residualRate' ? 'any' : undefined} value={String(draft[key])} onChange={event => change(key, event.target.value)} /></label>)}<label className="grid min-w-0 gap-1">折旧方法<select aria-label="折旧方法" className={inputClass} value={draft.depreciationMethod} onChange={event => change('depreciationMethod', event.target.value)}>{[...new Set([...depreciationMethods, draft.depreciationMethod])].map(value => <option key={value}>{value}</option>)}</select></label><label className="flex items-center gap-2"><input type="checkbox" checked={draft.isEnabled} onChange={event => change('isEnabled', event.target.checked)} />启用类别</label>{([['assetAccount', '资产明细科目'], ['accumulatedDepreciationAccount', '累计折旧明细科目'], ['expenseAccount', '折旧费用明细科目']] as Array<[keyof Draft, string]>).map(([key, label]) => <div key={key} className="min-w-0"><p>{label}</p><VoucherAccountCombobox compact label={label} value={String(draft[key])} accountName={subjects.find(row => row.code === draft[key])?.name || '原科目（当前不可选）'} options={options} onChange={value => change(key, value)} /></div>)}</fieldset><footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]"><button type="button" disabled={busy} className={button} onClick={() => void close()}>取消</button><button type="submit" disabled={busy} className={button + ' bg-[#145369] text-white hover:bg-[#0f4052]'}>{busy ? '保存中...' : '保存类别'}</button></footer></form></DocumentDialog>
}
