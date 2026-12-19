import { confirmAction } from '../../components/ui/ConfirmDialog'
import { FilePenLine, LockKeyhole, Plus, RefreshCw, Search, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { InventoryEditor, InventoryField, InventoryInfo, inventoryButton as button, inventoryCell as cell, inventoryInput as inputClass, inventoryMuted as muted } from '../../components/operations/InventoryMasterParts'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { inventoryItemApi, inventoryMasterDataApi, inventoryOpeningApi, type InventoryItem, type InventoryOpeningBalance, type InventoryOpeningReconciliation, type InventoryWarehouse } from '../../lib/api'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { selectableAccountSubjects, validateAccountSubjects } from '../../lib/companyAccountMapping.js'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { validateScopedIds } from '../../lib/financialSourceValidation.js'
import { readInventoryArray } from '../../lib/inventoryMasterWorkflow.js'
import { deletePreviewOpening, finalizePreviewOpening, openingKeys, readPreviewOpening, savePreviewOpening, validateInventoryOpeningRows } from '../../lib/inventoryOpeningWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import type { AccountCode } from '../../stores/accountStore'
import { currentActorName } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type Draft = { inventoryItemId: string; warehouseId: string; quantity: string; amount: string }
type Scope = { companyId: string; periodId: string; period: string; startDate: string; status: string; company?: unknown }
type Sources = { rows: InventoryOpeningBalance[]; items: InventoryItem[]; warehouses: InventoryWarehouse[]; subjects: AccountCode[]; reconciliation: InventoryOpeningReconciliation; scope: Scope }
const emptyDraft = (): Draft => ({ inventoryItemId: '', warehouseId: '', quantity: '', amount: '' })
const currency = (value: number) => new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(value)
const quantity = (value: number) => value < 1e-9 ? String(value) : value.toLocaleString('zh-CN', { maximumFractionDigits: 12 })

export function InventoryOpeningWorkspace() {
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const periods = usePeriodStore(state => state.periods)
  const currentPeriodId = usePeriodStore(state => state.currentPeriodId)
  const fetchPeriods = usePeriodStore(state => state.fetchPeriods)
  let previewError: string | null = null
  if (!isTauri) { try { readInventoryArray(openingKeys.periods) } catch (error) { previewError = documentErrorMessage(error) } }
  const selectedPeriod = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const current = selectedPeriod || (!currentPeriodId && !isTauri ? loadBrowserPreviewOpenPeriod(companyId) : undefined)
  const period = previewPeriodLabel(current); const periodId = current?.id
  const key = JSON.stringify([companyId, periodId, period, current?.status, company?.enable_year, company?.enable_month])
  useEffect(() => { if (isTauri && companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, fetchPeriods, periods])
  const collection = useScopedCollection<Sources>(key, async () => {
    if (!companyId || !current || !period) throw new Error('请选择本账套的会计期间')
    const scope = { companyId, periodId: current.id, period, startDate: current.start_date, status: current.status, company: company || { id: companyId } }
    const subjects = validateAccountSubjects(await invoke<AccountCode[]>('get_account_codes', { companyId }), companyId)
    if (!isTauri) return [{ ...readPreviewOpening(scope, subjects), subjects }]
    const a = await inventoryOpeningApi.getInventoryOpeningBalances({ companyId, periodId: current.id })
    const b = await inventoryOpeningApi.getInventoryOpeningReconciliation({ companyId, periodId: current.id })
    const c = await inventoryItemApi.getInventoryItems({ companyId })
    const d = await inventoryMasterDataApi.getInventoryWarehouses({ companyId })
    if (!a.success || !b.success || !c.success || !d.success || !a.data || !b.data || !c.data || !d.data) throw new Error(a.error || b.error || c.error || d.error || '期初库存来源读取失败')
    const reconciliation = b.data
    if (reconciliation.companyId !== companyId || reconciliation.periodId !== current.id || reconciliation.period !== period || !reconciliation.openingPeriodId || !reconciliation.openingPeriodLabel || !Array.isArray(reconciliation.subjects) || ![reconciliation.detailAmount, reconciliation.ledgerAmount, reconciliation.differenceAmount].every(Number.isFinite) || reconciliation.subjects.some(row => !row.accountCode || ![row.detailAmount, row.ledgerAmount, row.differenceAmount].every(Number.isFinite))) throw new Error('期初核对来源缺失、无效或不属于当前账期')
    validateInventoryOpeningRows(a.data, scope); validateScopedIds(c.data, companyId); validateScopedIds(d.data, companyId)
    return [{ rows: a.data, reconciliation, items: c.data, warehouses: d.data, subjects, scope }]
  }, Boolean(companyId && current && period && !previewError))
  const data = collection.rows[0]; const rows = data?.rows || []; const items = data?.items || []; const warehouses = data?.warehouses || []; const reconciliation = data?.reconciliation
  const [view, setView] = useState<'detail' | 'subjects'>('detail')
  const [keyword, setKeyword] = useState(''); const [warehouseId, setWarehouseId] = useState('all'); const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [viewing, setViewing] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ row: InventoryOpeningBalance | null; stamp: ReturnType<typeof collection.captureScope> } | null>(null)
  const [draft, setDraft] = useState<Draft>(emptyDraft); const [busy, setBusy] = useState(false); const [failure, setFailure] = useState<string | null>(null); const [notice, setNotice] = useState('')
  useEffect(() => { setEditing(null); setViewing(null); setBusy(false); setFailure(null); setNotice(''); setKeyword(''); setWarehouseId('all'); setStatus('all'); setPage(1) }, [key])
  useEffect(() => setPage(1), [keyword, warehouseId, status, view])
  const filtered = rows.filter(row => (warehouseId === 'all' || row.warehouseId === warehouseId) && (status === 'all' || row.status === status) && [row.itemCode, row.itemName, row.warehouseName, row.inventorySubject].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const rowPage = paginateOperationalRows(filtered, page, pageSize)
  const detail = rows.find(row => row.id === viewing)
  const canEdit = collection.ready && reconciliation?.canEdit === true && !busy
  const canFinalize = collection.ready && reconciliation?.canFinalize === true && !busy
  const openEditor = (row: InventoryOpeningBalance | null) => {
    if (!canEdit || (row && row.status !== '草稿')) return
    setDraft(row ? { inventoryItemId: row.inventoryItemId, warehouseId: row.warehouseId, quantity: String(row.quantity), amount: String(row.amount) } : emptyDraft())
    setFailure(null); setEditing({ row, stamp: collection.captureScope() })
  }
  const mutate = async (work: () => Promise<void>, message: string) => {
    const stamp = collection.captureScope(); setBusy(true); setFailure(null); setNotice('')
    try { await work(); if (collection.isCurrent(stamp)) { setEditing(null); setNotice(message); await collection.refresh() } }
    catch (error) { if (collection.isCurrent(stamp)) { const message = documentErrorMessage(error); if (editing) setFailure(message); else setNotice(message) } }
    finally { if (collection.isCurrent(stamp)) setBusy(false) }
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!data || !editing || !canEdit || !collection.isCurrent(editing.stamp)) return
    const amount = Number(draft.amount); const count = Number(draft.quantity)
    const item = items.find(row => row.id === draft.inventoryItemId && row.status === '启用')
    const warehouse = warehouses.find(row => row.id === draft.warehouseId && row.status === '启用')
    try {
      if (!item || !warehouse) throw new Error('请选择本账套启用的存货与仓库')
      if (editing.row && (editing.row.inventoryItemId !== item.id || editing.row.warehouseId !== warehouse.id)) throw new Error('编辑时不能改变存货与仓库')
      if (!editing.row && rows.some(row => row.inventoryItemId === item.id && row.warehouseId === warehouse.id)) throw new Error('同一存货与仓库已登记，请编辑原明细')
      if (!selectableAccountSubjects(data.subjects, companyId).some(row => row.code === item.inventorySubject.trim().split(/\s+/)[0])) throw new Error('存货科目须为本账套已启用末级科目')
      validateInventoryOpeningRows([{ ...editing.row, id: editing.row?.id || 'new', companyId, periodId, period, inventoryItemId: item.id, warehouseId: warehouse.id, itemCode: item.itemCode, itemName: item.itemName, warehouseName: warehouse.warehouseName, unit: item.unit, inventorySubject: item.inventorySubject, quantity: count, amount, status: '草稿', movementId: null }], data.scope)
    } catch (error) { setFailure(documentErrorMessage(error)); return }
    await mutate(async () => {
      const input = { companyId: companyId!, periodId: periodId!, inventoryItemId: item!.id, warehouseId: warehouse!.id, quantity: count, amount }
      if (!isTauri) savePreviewOpening(data.scope, input, data.subjects, currentActorName(), localStorage, editing.row?.id || null)
      else { const result = await inventoryOpeningApi.saveInventoryOpeningBalance(input); if (!result.success) throw new Error(result.error || '保存期初库存失败') }
    }, '期初库存已保存。')
  }
  const remove = async (row: InventoryOpeningBalance) => {
    if (!data || !canEdit || row.status !== '草稿' || !await confirmAction({ title: '删除确认', confirmLabel: '确认删除', tone: 'danger', message: '确认删除 ' + row.itemCode + ' / ' + row.warehouseName + ' 的期初库存？' })) return
    void mutate(async () => {
      if (!isTauri) deletePreviewOpening(data.scope, row.id, data.subjects)
      else { const result = await inventoryOpeningApi.deleteInventoryOpeningBalance({ id: row.id, companyId: companyId! }); if (!result.success) throw new Error(result.error || '删除期初库存失败') }
    }, '期初库存明细已删除。')
  }
  const finalize = async () => {
    if (!data || !canFinalize || !await confirmAction('确认并锁定本期全部期初库存？确认后不可修改，将生成已核验期初入库记录，不生成会计凭证。')) return
    void mutate(async () => {
      if (!isTauri) finalizePreviewOpening(data.scope, data.subjects, currentActorName())
      else { const result = await inventoryOpeningApi.finalizeInventoryOpeningBalances({ companyId: companyId!, periodId: periodId! }); if (!result.success) throw new Error(result.error || '确认期初库存失败') }
    }, '期初库存已确认锁定，已生成期初入库核验记录。')
  }
  const identity = (row: InventoryOpeningBalance) => <button type="button" aria-label={'查看期初库存 ' + row.itemCode + ' ' + row.itemName + ' ' + row.warehouseName} title="查看期初明细" onClick={() => setViewing(row.id)} className="block max-w-full break-words text-left text-[#145369] underline-offset-2 hover:underline dark:text-[#67c6df]"><span className="font-mono">{row.itemCode}</span><span className="mt-1 block text-slate-900 dark:text-slate-100">{row.itemName}</span></button>
  const actions = (row: InventoryOpeningBalance) => row.status === '草稿' ? <div className="flex flex-wrap gap-1"><button type="button" aria-label={'编辑期初库存 ' + row.itemCode + ' ' + row.warehouseName} title="编辑期初明细" disabled={!canEdit} className={button + ' w-8 px-0'} onClick={() => openEditor(row)}><FilePenLine className="h-3.5 w-3.5" /></button><button type="button" aria-label={'删除期初库存 ' + row.itemCode + ' ' + row.warehouseName} title="删除期初明细" disabled={!canEdit} className={button + ' w-8 px-0'} onClick={() => remove(row)}><Trash2 className="h-3.5 w-3.5" /></button></div> : <span className={muted}>已锁定</span>
  const exportHeaders = view === 'detail' ? ['存货编码', '存货名称', '仓库', '单位', '存货科目', '期初数量', '期初金额', '状态'] : ['科目编码', '科目名称', '库存明细金额', '账面期初金额', '差异金额']
  const exportRows = view === 'detail' ? filtered.map(row => [row.itemCode, row.itemName, row.warehouseName, row.unit, row.inventorySubject, row.quantity, row.amount, row.status]) : (reconciliation?.subjects || []).map(row => [row.accountCode, row.accountName || '科目名称未登记', row.detailAmount, row.ledgerAmount, row.differenceAmount])

  return <main data-operational-export-root className="@container min-h-full min-w-0 bg-white text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">期初库存</h1><p className={'mt-1 break-words text-xs ' + muted}>{company?.name || '未选择账套'} · {period || '未选择账期'} · 启用账期 {reconciliation?.openingPeriodLabel || '待核实'}</p></div><div className="flex max-w-full flex-wrap gap-2"><button type="button" aria-label="刷新期初库存" title="刷新期初库存" disabled={busy} className={button + ' w-8 px-0'} onClick={() => void collection.refresh()}><RefreshCw className="h-3.5 w-3.5" /></button><OperationalExportActions sourceResource="inventory" title={view === 'detail' ? '期初库存明细' : '期初库存科目核对'} companyName={company?.name} periodLabel={period || ''} exportHeaders={exportHeaders} exportRows={exportRows} exportColumnFormats={{ '期初数量': '0.############', '期初金额': '0.00', '库存明细金额': '0.00', '账面期初金额': '0.00', '差异金额': '0.00' }} disabled={!collection.ready || busy} /><button type="button" disabled={!canEdit} className={button} onClick={() => openEditor(null)}><Plus className="h-3.5 w-3.5" />新增明细</button><button type="button" disabled={!canFinalize} className={button + ' bg-[#145369] text-white hover:bg-[#0f4052]'} onClick={() => void finalize()}><LockKeyhole className="h-3.5 w-3.5" />{reconciliation?.inventoryOpeningFinalized ? '已锁定' : '确认并锁定'}</button></div></header>
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[['库存明细金额', reconciliation ? currency(reconciliation.detailAmount) : '—'], ['账面期初金额', reconciliation ? currency(reconciliation.ledgerAmount) : '—'], ['差异科目', reconciliation ? reconciliation.subjects.filter(row => row.differenceAmount !== 0).length + ' 项' : '—'], ['存货 / 仓库', collection.ready ? new Set(rows.map(row => row.inventoryItemId)).size + ' / ' + new Set(rows.map(row => row.warehouseId)).size : '—']].map(([label, value]) => <div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className={'text-xs ' + muted}>{label}</dt><dd className="break-words font-semibold tabular-nums">{value}</dd></div>)}</dl>
    {notice && <p role="status" className="break-words border-b border-slate-200 px-4 py-2 text-sm dark:border-[#26303d]">{notice}</p>}
    {(collection.error || previewError) && <p role="alert" className="break-words p-4 text-sm text-red-700 dark:text-red-300">{collection.error || previewError}</p>}
    {!companyId || !current ? <p className="p-6 text-sm">请选择账套及所属会计期间。</p> : collection.loading ? <p className="p-6 text-sm">正在读取期初库存与财务核对资料...</p> : null}
    {collection.ready && <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]"><p className="min-w-0 break-words">{reconciliation?.message}</p><Link to="/settings/initial-balances" className="text-[#145369] underline dark:text-[#67c6df]">财务期初余额</Link></div>
      <nav aria-label="期初库存视图" className="flex flex-wrap gap-4 border-b border-slate-200 px-4 dark:border-[#26303d]">{([['detail', '库存明细'], ['subjects', '科目核对']] as const).map(([value, name]) => <button type="button" key={value} aria-current={view === value ? 'page' : undefined} className={'min-h-10 border-b-2 px-1 text-sm ' + (view === value ? 'border-[#145369] text-[#145369] dark:border-sky-400 dark:text-[#67c6df]' : 'border-transparent')} onClick={() => setView(value)}>{name}</button>)}</nav>
      {view === 'subjects' ? <section aria-label="逐科目期初核对" className="min-w-0"><div className="flex flex-wrap gap-4 border-b border-slate-200 p-3 text-xs dark:border-[#26303d]"><span>财务建账：{reconciliation?.financialOpeningFinalized ? '已确认' : '未确认'}</span><span>库存锁定：{reconciliation?.inventoryOpeningFinalized ? '已锁定' : '未锁定'}</span><span>科目核对：{reconciliation?.isReconciled ? '一致' : '不一致'}</span></div><table aria-label="期初库存科目核对表" className="w-full table-fixed text-left text-xs"><colgroup>{['28%', '24%', '24%', '24%'].map((width, index) => <col key={index} style={{ width }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['存货科目', '库存明细金额', '账面期初金额', '差异金额'].map(label => <th key={label} scope="col" className={cell}>{label}</th>)}</tr></thead><tbody>{reconciliation?.subjects.map(row => <tr key={row.accountCode}><td className={cell}><span className="font-mono">{row.accountCode}</span><p className={'mt-1 ' + muted}>{row.accountName || '科目名称未登记'}</p></td>{[row.detailAmount, row.ledgerAmount, row.differenceAmount].map((value, index) => <td key={index} className={cell + ' tabular-nums ' + (index === 2 && value !== 0 ? 'text-red-700 dark:text-red-300' : '')}>{currency(value)}</td>)}</tr>)}</tbody><tfoot><tr><th scope="row" className={cell}>合计</th><td className={cell}>{currency(reconciliation!.detailAmount)}</td><td className={cell}>{currency(reconciliation!.ledgerAmount)}</td><td className={cell}>{currency(reconciliation!.differenceAmount)}</td></tr></tfoot></table>{!reconciliation?.subjects.length && <p className="p-6 text-sm">未登记存货核算科目。</p>}</section> : <>
        <div className="flex flex-wrap gap-2 border-b border-slate-200 p-3 dark:border-[#26303d]"><label className="relative min-w-0 flex-[1_1_16rem]"><Search aria-hidden className={'absolute left-2 top-3 h-3.5 w-3.5 ' + muted} /><input aria-label="搜索期初库存" className={inputClass + ' pl-7'} placeholder="存货编码、名称、仓库、科目" value={keyword} onChange={event => setKeyword(event.target.value)} /></label><select aria-label="筛选仓库" className={inputClass + ' max-w-48'} value={warehouseId} onChange={event => setWarehouseId(event.target.value)}><option value="all">全部仓库</option>{warehouses.map(row => <option key={row.id} value={row.id}>{row.warehouseName}</option>)}</select><select aria-label="筛选期初状态" className={inputClass + ' max-w-40'} value={status} onChange={event => setStatus(event.target.value)}><option value="all">全部状态</option><option>草稿</option><option>已确认</option></select></div>
        {filtered.length ? <><table aria-label="期初库存明细台账" className="hidden w-full table-fixed text-left text-xs @[56rem]:table"><colgroup>{['22%', '13%', '16%', '13%', '15%', '12%', '9%'].map((width, index) => <col key={index} style={{ width }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['存货 / 单位', '仓库', '库存科目', '期初数量', '期初金额', '状态', '操作'].map(label => <th key={label} scope="col" className={cell}>{label}</th>)}</tr></thead><tbody>{rowPage.rows.map(row => <tr key={row.id}><td className={cell}>{identity(row)}<p className={'mt-1 ' + muted}>{row.unit}</p></td><td className={cell}>{row.warehouseName}</td><td className={cell}>{row.inventorySubject}</td><td className={cell + ' tabular-nums'}>{quantity(row.quantity)} {row.unit}</td><td className={cell + ' tabular-nums'}>{currency(row.amount)}</td><td className={cell}>{row.status}</td><td className={cell}>{actions(row)}</td></tr>)}</tbody></table><div className="divide-y divide-slate-200 @[56rem]:hidden dark:divide-[#26303d]">{rowPage.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3">{identity(row)}{actions(row)}</div><dl className="mt-3 grid grid-cols-2 gap-3">{[['仓库', row.warehouseName], ['存货科目', row.inventorySubject], ['期初数量', quantity(row.quantity) + ' ' + row.unit], ['期初金额', currency(row.amount)], ['状态', row.status]].map(([label, value]) => <InventoryInfo key={label} label={label} value={value} />)}</dl></article>)}</div></> : <p className="p-6 text-sm">当前范围没有期初库存明细。</p>}
        <OperationalPagination page={rowPage} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </>}
    </>}
    {detail && <DocumentDialog title={detail.itemCode + ' · ' + detail.itemName} label="期初库存详情" width="max-w-3xl" onClose={() => setViewing(null)}><dl className="grid grid-cols-2 gap-5 p-4 text-sm">{[['存货编码', detail.itemCode], ['存货名称', detail.itemName], ['仓库', detail.warehouseName], ['计量单位', detail.unit], ['所属期', detail.period], ['库存科目', detail.inventorySubject], ['期初数量', quantity(detail.quantity)], ['期初金额', currency(detail.amount)], ['确认状态', detail.status], ['期初入库关联', detail.movementId || '尚未生成'], ['登记人', detail.createdBy || '未登记'], ['最后修改人', detail.updatedBy || '未登记'], ['确认人', detail.confirmedBy || '未确认'], ['确认时间', detail.confirmedAt || '未确认']].map(([label, value]) => <InventoryInfo key={label} label={label} value={value} />)}</dl></DocumentDialog>}
    {editing && data && collection.isCurrent(editing.stamp) && <InventoryEditor title={editing.row ? '编辑期初库存' : '新增期初库存'} label="期初库存编辑" draft={draft} busy={busy} failure={failure} onClose={() => setEditing(null)} onSubmit={save}><div className="grid gap-4 sm:grid-cols-2"><InventoryField label="存货档案"><select aria-label="存货档案" required disabled={Boolean(editing.row)} className={inputClass} value={draft.inventoryItemId} onChange={event => setDraft({ ...draft, inventoryItemId: event.target.value })}><option value="">请选择存货</option>{items.filter(row => row.status === '启用' || row.id === draft.inventoryItemId).map(row => <option key={row.id} value={row.id}>{row.itemCode} · {row.itemName} · {row.unit}</option>)}</select></InventoryField><InventoryField label="仓库"><select aria-label="仓库" required disabled={Boolean(editing.row)} className={inputClass} value={draft.warehouseId} onChange={event => setDraft({ ...draft, warehouseId: event.target.value })}><option value="">请选择仓库</option>{warehouses.filter(row => row.status === '启用' || row.id === draft.warehouseId).map(row => <option key={row.id} value={row.id}>{row.warehouseName}</option>)}</select></InventoryField><InventoryField label="期初数量"><input aria-label="期初数量" required type="number" min="0" step="any" className={inputClass} value={draft.quantity} onChange={event => setDraft({ ...draft, quantity: event.target.value })} /></InventoryField><InventoryField label="期初金额"><input aria-label="期初金额" required type="number" min="0.01" step="0.01" className={inputClass} value={draft.amount} onChange={event => setDraft({ ...draft, amount: event.target.value })} /></InventoryField><dl className="grid gap-4 sm:col-span-2 sm:grid-cols-2"><InventoryInfo label="存货科目" value={items.find(row => row.id === draft.inventoryItemId)?.inventorySubject || '未选择存货'} /><InventoryInfo label="单位成本" value={Number(draft.quantity) > 0 && Number(draft.amount) > 0 ? (Number(draft.amount) / Number(draft.quantity)).toLocaleString('zh-CN', { maximumFractionDigits: 6 }) : '—'} /></dl></div></InventoryEditor>}
  </main>
}
