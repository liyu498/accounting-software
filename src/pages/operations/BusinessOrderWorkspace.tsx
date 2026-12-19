import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { FilePenLine, FilePlus2, Plus, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { businessOrderApi, type BusinessOrder } from '../../lib/api'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { documentErrorMessage, readBrowserDocumentData } from '../../lib/documentRecordWorkflow.js'
import { orderDraftFromRecord, orderDraftInput, orderLinked, orderStages, sumOrderMoney, validateOrderCollection, writeBrowserOrder } from '../../lib/businessOrderWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { buildVoucherSourcePath } from '../../lib/voucherSourceWorkflow.js'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

export type BusinessOrderMode = 'purchase' | 'sales'
type OrderScope = 'all' | 'fulfillmentStatus' | 'invoiceStatus' | 'settlementStatus'
type OrderDraft = { orderNo: string; businessDate: string; counterparty: string; goodsName: string; amount: string; fulfillmentStatus: string; invoiceStatus: string; settlementStatus: string; sourceDocument: string }
const button = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 border border-slate-300 px-2 text-xs hover:border-slate-500 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
const inputClass = 'h-9 w-full min-w-0 border border-slate-300 bg-transparent px-2 text-sm dark:border-[#2e3a4a]'
const cell = 'break-words border-b border-slate-200 px-2 py-3 align-top dark:border-[#26303d]'
const muted = 'text-slate-600 dark:text-slate-400'
const money = (amount: number) => amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const configs = {
  purchase: { noun: '采购订单', party: '供应商', goods: '采购商品 / 服务', fulfillment: '入库登记', invoice: '收票登记', settlement: '付款登记', invoicePath: '/invoices/input', invoiceLink: '进项发票', settlementPath: '/settlement/payable', settlementLink: '应付核销', pending: ['待入库', '待收票', '待付款'] },
  sales: { noun: '销售订单', party: '客户', goods: '销售商品 / 服务', fulfillment: '出库登记', invoice: '开票登记', settlement: '收款登记', invoicePath: '/invoices/output', invoiceLink: '销项发票', settlementPath: '/settlement/receivable', settlementLink: '应收核销', pending: ['待出库', '待开票', '待收款'] },
}
const emptyDraft = (mode: BusinessOrderMode, date: string): OrderDraft => ({ orderNo: '', businessDate: date, counterparty: '', goodsName: '', amount: '', sourceDocument: '', fulfillmentStatus: orderStages[mode].fulfillmentStatus[0], invoiceStatus: orderStages[mode].invoiceStatus[0], settlementStatus: orderStages[mode].settlementStatus[0] })
const stateText = (row: BusinessOrder) => row.voucherId ? '已关联凭证' : row.status === '已生成凭证' ? '凭证标识缺失' : row.status

export function BusinessOrderWorkspace({ mode }: { mode: BusinessOrderMode }) {
  const config = configs[mode]; const navigate = useNavigate()
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const { periods, currentPeriodId, fetchPeriods } = usePeriodStore()
  const currentPeriod = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const previewPeriod = !isTauri ? loadBrowserPreviewOpenPeriod(selectedCompanyId) : undefined
  const period = previewPeriodLabel(currentPeriod) || previewPeriodLabel(previewPeriod)
  const periodRecord = currentPeriod || previewPeriod
  useEffect(() => { if (companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, fetchPeriods, periods])
  const scopeKey = JSON.stringify([companyId, period, mode])
  const collection = useScopedCollection<BusinessOrder>(scopeKey, async () => {
    const response = isTauri ? await businessOrderApi.getBusinessOrders({ companyId: companyId!, period: period!, orderType: mode }) : { success: true, data: readBrowserDocumentData().businessOrders.filter((row: BusinessOrder) => row.companyId === companyId && row.period === period && row.orderType === mode) }
    if (!response.success) throw new Error('error' in response ? response.error : '读取订单失败')
    const rows = validateOrderCollection(response.data, { companyId, period, orderType: mode })
    sumOrderMoney(rows.map((row: BusinessOrder) => row.amount))
    return rows
  }, Boolean(companyId && period))
  const writable = collection.ready && periodRecord?.status === 'open'
  const [scope, setScope] = useState<OrderScope>('all')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [editing, setEditing] = useState<BusinessOrder | null | undefined>(undefined)
  const [editorScope, setEditorScope] = useState('')
  const [draft, setDraft] = useState<OrderDraft>(() => emptyDraft(mode, ''))
  const [saving, setSaving] = useState(false); const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => { setViewingId(null); setEditing(undefined); setSaving(false); setNotice(null); setPage(1); setScope('all'); setKeyword('') }, [scopeKey])
  const filteredOrders = useMemo(() => collection.rows.filter(row => (scope === 'all' || row[scope] !== orderStages[mode][scope][2]) && [row.orderNo, row.counterparty, row.goodsName, row.sourceDocument].filter(Boolean).join(' ').toLowerCase().includes(keyword.trim().toLowerCase())), [collection.rows, keyword, mode, scope])
  useEffect(() => { setPage(1) }, [scope, keyword, pageSize])
  const orderPage = paginateOperationalRows(filteredOrders, page, pageSize)
  const exportHeaders = ['业务日期', '订单编号', config.party, config.goods, '订单金额', config.fulfillment, config.invoice, config.settlement, '来源单据登记', '登记状态', '关联凭证']
  const exportRows = filteredOrders.map(row => [row.businessDate, row.orderNo, row.counterparty, row.goodsName, row.amount, row.fulfillmentStatus, row.invoiceStatus, row.settlementStatus, row.sourceDocument || '未登记', stateText(row), row.voucherNumber || row.voucherId || '未关联'])
  const viewing = collection.rows.find(row => row.id === viewingId)
  const activeEditor = editorScope === scopeKey ? editing : undefined
  const openEditor = (row: BusinessOrder | null) => {
    if (!writable || saving || (row && orderLinked(row))) return
    setEditing(row); setEditorScope(scopeKey); setNotice(null)
    setDraft(row ? orderDraftFromRecord(row) : emptyDraft(mode, periodRecord?.end_date || ''))
  }
  const saveOrder = async (event: FormEvent) => {
    event.preventDefault()
    if (!writable || saving || activeEditor === undefined || !companyId || !period || (activeEditor && orderLinked(activeEditor))) return
    let input
    try {
      input = orderDraftInput(draft, { companyId, period, orderType: mode })
      if (collection.rows.some(row => row.id !== activeEditor?.id && row.orderNo === input.orderNo)) throw new Error('该订单编号已在当前账套同类型登记')
    } catch (failure) { setNotice(documentErrorMessage(failure)); return }
    const expected = collection.captureScope(); setSaving(true)
    try {
      if (isTauri) {
        const response = activeEditor ? await businessOrderApi.updateBusinessOrder({ ...input, id: activeEditor.id }) : await businessOrderApi.createBusinessOrder(input)
        if (!response.success) throw new Error(response.error || '未知错误')
      } else {
        const now = new Date().toISOString()
        writeBrowserOrder({ ...activeEditor, ...input, id: activeEditor?.id || 'preview-order-' + crypto.randomUUID(), sourceDocument: input.sourceDocument || null, voucherId: null, voucherNumber: null, createdAt: activeEditor?.createdAt || now, updatedAt: now })
      }
      if (!collection.isCurrent(expected)) return
      setEditing(undefined); setNotice(config.noun + '已保存。'); await collection.refresh()
    } catch (failure) { if (collection.isCurrent(expected)) setNotice('保存订单失败：' + documentErrorMessage(failure)) }
    finally { if (collection.isCurrent(expected)) setSaving(false) }
  }
  const identity = (row: BusinessOrder) => <><button type="button" aria-label={'查看' + config.noun + ' ' + row.orderNo} onClick={() => setViewingId(row.id)} className="break-all text-left font-medium text-[#145369] dark:text-[#67c6df]">{row.orderNo}</button><p className={'mt-1 ' + muted}>{row.businessDate}</p></>
  const voucherAction = (row: BusinessOrder) => row.voucherId ? <Link className={button} to={'/vouchers/detail/' + encodeURIComponent(row.voucherId)}>查看凭证</Link> : <button type="button" className={button} disabled={!writable || orderLinked(row) || saving} onClick={() => navigate(buildVoucherSourcePath({ kind: 'business_order', id: row.id }))}><FilePlus2 className="h-3.5 w-3.5" />生成凭证</button>
  const actions = (row: BusinessOrder) => <div className="flex flex-wrap justify-end gap-2">{voucherAction(row)}<button type="button" aria-label={'编辑' + config.noun + ' ' + row.orderNo} title={'编辑' + config.noun} className={button + ' w-8 px-0'} disabled={!writable || saving || orderLinked(row)} onClick={() => openEditor(row)}><FilePenLine className="h-3.5 w-3.5" /></button></div>
  const summary = [
    ['筛选订单金额', money(sumOrderMoney(filteredOrders.map(row => row.amount)))],
    ...(['fulfillmentStatus', 'invoiceStatus', 'settlementStatus'] as const).map((key, index) => [config.pending[index], filteredOrders.filter(row => row[key] !== orderStages[mode][key][2]).length + ' 笔']),
  ]
  return <main data-operational-export-root className="@container min-h-full min-w-0 bg-white text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]">
      <div className="min-w-0"><h1 className="text-base font-semibold">{config.noun}与履约</h1><p className={'mt-1 break-words text-xs ' + muted}>{[company?.name, period, periodRecord?.status === 'closed' ? '已结账' : ''].filter(Boolean).join(' · ')}</p></div>
      <div className="flex min-w-0 flex-wrap gap-2"><WorkspaceRulesButton><p className={'mt-2 max-w-[75ch] leading-6 ' + muted}>履约、发票和款项状态均为人工登记，不代表库存变动、发票匹配或银行实收实付。来源单据为文字登记，尚未建立附件或订单关联。保存不自动生成或过账凭证；订单草稿金额未拆分税额，实际科目、收入确认和税额须人工复核。已结账或已关联凭证的订单只读。</p></WorkspaceRulesButton><OperationalExportActions sourceResource="settings" title={config.noun} companyName={company?.name} periodLabel={period} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!collection.ready} onNotice={setNotice} /><button type="button" className={button} disabled={saving} onClick={() => void collection.refresh()}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" className={button + ' bg-[#145369] text-white hover:bg-[#0f4052]'} disabled={!writable || saving} onClick={() => openEditor(null)}><Plus className="h-3.5 w-3.5" />新增{config.noun}</button></div>
    </header>
    <nav aria-label="订单关联业务" className="flex flex-wrap gap-x-4 border-b border-slate-200 px-3 py-2.5 text-xs dark:border-[#26303d]">{[['/purchase', '采购订单'], ['/sales', '销售订单'], [config.invoicePath, config.invoiceLink], [config.settlementPath, config.settlementLink], ['/inventory/movements', '出入库单'], ['/documents', '单据登记']].map(([path, label]) => <Link key={path} to={path} className="text-[#145369] dark:text-[#67c6df]">{label}</Link>)}</nav>
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{summary.map(([label, value]) => <div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className={'text-xs ' + muted}>{label}</dt><dd className="break-words font-semibold tabular-nums">{collection.ready ? value : '—'}</dd></div>)}</dl>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]">
      <div role="group" aria-label="订单进度筛选" className="flex max-w-full flex-wrap">{([['all', '全部订单'], ['fulfillmentStatus', config.pending[0]], ['invoiceStatus', config.pending[1]], ['settlementStatus', config.pending[2]]] as Array<[OrderScope, string]>).map(([key, label]) => <button type="button" key={key} aria-pressed={scope === key} className={button + (scope === key ? ' bg-slate-100 font-semibold dark:bg-[#1e2936]' : '')} onClick={() => setScope(key)}>{label}</button>)}</div>
      <label className="relative min-w-0 flex-1 basis-56"><Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-500" /><input aria-label="搜索订单" placeholder={'编号 / ' + config.party + ' / 商品服务 / 来源单据'} className={inputClass + ' pl-8'} value={keyword} onChange={event => setKeyword(event.target.value)} /></label>
    </div>
    {notice && activeEditor === undefined && <p role="status" className="p-3 text-xs">{notice}</p>}
    {collection.error && <p role="alert" className="p-3 text-sm text-red-700 dark:text-red-300">订单读取失败：{documentErrorMessage(collection.error)}</p>}
    {!companyId || !period ? <p className="p-6 text-center text-sm">请选择账套和账期。</p> : collection.loading ? <p className="p-6 text-center text-sm">正在读取订单...</p> : collection.ready && !filteredOrders.length && <p className="p-6 text-center text-sm">{collection.rows.length ? '没有符合条件的订单。' : '本期尚无' + config.noun + '。'}</p>}
    {collection.ready && filteredOrders.length > 0 && <>
      <table aria-label={config.noun + '台账'} className="hidden w-full table-fixed text-left text-xs @[58rem]:table"><colgroup><col style={{ width: '17%' }} /><col style={{ width: '21%' }} /><col style={{ width: '13%' }} /><col style={{ width: '27%' }} /><col style={{ width: '22%' }} /></colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr><th scope="col" className={cell}>订单 / 业务日期</th><th scope="col" className={cell}>{config.party} / 商品服务</th><th scope="col" className={cell + ' text-right'}>订单金额</th><th scope="col" className={cell}>{mode === 'purchase' ? '采购到货 · 收票 · 付款登记' : '销售发货 · 开票 · 收款登记'}</th><th scope="col" className={cell + ' text-right'}>凭证 / 操作</th></tr></thead><tbody>{orderPage.rows.map(row => <tr key={row.id}><td className={cell}>{identity(row)}</td><td className={cell}><p className="font-medium">{row.counterparty}</p><p className="mt-1">{row.goodsName}</p><p className={'mt-1 ' + muted}>来源：{row.sourceDocument || '未登记'}</p></td><td className={cell + ' break-all text-right tabular-nums'}>{money(row.amount)}</td><td className={cell}><StageLines row={row} mode={mode} /></td><td className={cell}><p className={'mb-2 text-right ' + muted}>{stateText(row)}</p>{actions(row)}</td></tr>)}</tbody><tfoot><tr className="bg-slate-50 font-semibold dark:bg-[#18202a]"><th scope="row" colSpan={2} className={cell}>筛选合计 · {filteredOrders.length} 笔</th><td className={cell + ' break-all text-right tabular-nums'}>{money(sumOrderMoney(filteredOrders.map(row => row.amount)))}</td><td colSpan={2} className={cell} /></tr></tfoot></table>
      <div className="divide-y divide-slate-200 @[58rem]:hidden dark:divide-[#26303d]">{orderPage.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="min-w-0 font-normal">{identity(row)}</h2><strong className="break-all text-right tabular-nums">{money(row.amount)}</strong></div><dl className="mt-3 grid gap-3 sm:grid-cols-2">{[[config.party, row.counterparty], [config.goods, row.goodsName], ['来源单据登记', row.sourceDocument || '未登记'], ['登记状态', stateText(row)]].map(([label, value]) => <div key={label} className="min-w-0"><dt className={muted}>{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl><div className="my-3 border-y border-slate-200 py-3 dark:border-[#26303d]"><StageLines row={row} mode={mode} /></div>{actions(row)}</article>)}</div>
    </>}
    {collection.ready && <OperationalPagination page={orderPage} onPageChange={setPage} onPageSizeChange={setPageSize} />}
    {viewing && collection.ready && <DocumentDialog title={config.noun + '详情'} width="max-w-3xl" onClose={() => setViewingId(null)}><div className="p-4"><div className="flex flex-wrap justify-between gap-3 border-b border-slate-200 pb-3 dark:border-[#26303d]"><div className="min-w-0"><h2 className="break-all text-base font-semibold">{viewing.orderNo}</h2><p className={'mt-1 text-xs ' + muted}>{viewing.businessDate} · {stateText(viewing)}</p></div><strong className="break-all text-lg tabular-nums">{money(viewing.amount)}</strong></div><dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">{[[config.party, viewing.counterparty], [config.goods, viewing.goodsName], ['来源单据登记', viewing.sourceDocument || '未登记'], ['关联凭证', viewing.voucherNumber || viewing.voucherId || '未关联']].map(([label, value]) => <div key={label} className="min-w-0"><dt className={'text-xs ' + muted}>{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl><div className="my-4 border-y border-slate-200 py-3 text-xs dark:border-[#26303d]"><StageLines row={viewing} mode={mode} /></div>{voucherAction(viewing)}</div></DocumentDialog>}
    {activeEditor !== undefined && <OrderEditor key={scopeKey + (activeEditor?.id || 'new')} mode={mode} draft={draft} setDraft={setDraft} editing={Boolean(activeEditor)} saving={saving} notice={notice} onClose={() => setEditing(undefined)} onSubmit={saveOrder} />}
  </main>
}
function StageLines({ row, mode }: { row: BusinessOrder; mode: BusinessOrderMode }) {
  const config = configs[mode]
  return <dl className="grid grid-cols-3 gap-2">{[[config.fulfillment, row.fulfillmentStatus], [config.invoice, row.invoiceStatus], [config.settlement, row.settlementStatus]].map(([label, value]) => <div className="min-w-0" key={label}><dt className={muted}>{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl>
}
function OrderEditor({ mode, draft, setDraft, editing, saving, notice, onClose, onSubmit }: { mode: BusinessOrderMode; draft: OrderDraft; setDraft: (draft: OrderDraft) => void; editing: boolean; saving: boolean; notice: string | null; onClose: () => void; onSubmit: (event: FormEvent) => void }) {
  const config = configs[mode]; const initial = useRef(JSON.stringify(draft))
  const close = async () => { if (!saving && (initial.current === JSON.stringify(draft) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的订单修改？' }))) onClose() }
  const change = (key: keyof OrderDraft, value: string) => setDraft({ ...draft, [key]: value })
  const fields: Array<[keyof OrderDraft, string, string]> = [['orderNo', '订单编号', 'text'], ['businessDate', '业务日期', 'date'], ['counterparty', config.party, 'text'], ['goodsName', '商品 / 服务', 'text'], ['amount', '订单金额', 'number'], ['sourceDocument', '来源单据登记', 'text']]
  return <DocumentDialog title={(editing ? '编辑' : '新增') + config.noun} label={config.noun + '编辑'} width="max-w-2xl" busy={saving} onClose={() => void close()}><form onSubmit={onSubmit}>
    {notice && <p role="alert" className="px-4 pt-3 text-sm text-red-700 dark:text-red-300">{notice}</p>}
    <fieldset disabled={saving} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">{fields.map(([key, label, type]) => <label key={key} className="grid min-w-0 gap-1">{label}<input aria-label={label} className={inputClass} required={key !== 'sourceDocument'} type={type} min={key === 'amount' ? '0.01' : undefined} max={key === 'amount' ? '99999999999.99' : undefined} step={key === 'amount' ? '0.01' : undefined} value={draft[key]} onChange={event => change(key, event.target.value)} /></label>)}
      <div className="grid min-w-0 gap-3 border-t border-slate-200 pt-3 sm:col-span-2 sm:grid-cols-3 dark:border-[#26303d]">{(['fulfillmentStatus', 'invoiceStatus', 'settlementStatus'] as const).map((key, index) => <label key={key} className="grid min-w-0 gap-1">{[config.fulfillment, config.invoice, config.settlement][index]}<select aria-label={[config.fulfillment, config.invoice, config.settlement][index]} value={draft[key]} onChange={event => change(key, event.target.value)} className={inputClass}>{[...new Set([...orderStages[mode][key], draft[key]])].map(value => <option key={value}>{value}</option>)}</select></label>)}</div>
    </fieldset>
    <footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]"><button type="button" disabled={saving} className={button} onClick={() => void close()}>取消</button><button type="submit" disabled={saving} className={button + ' bg-[#145369] text-white hover:bg-[#0f4052]'}>{saving ? '保存中...' : '保存订单'}</button></footer>
  </form></DocumentDialog>
}
