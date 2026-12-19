import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { FilePenLine, ListChecks, Plus, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { SettlementAutoMatchDialog } from '../../components/operations/SettlementAutoMatchDialog'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { settlementRecordApi, type SettlementRecord } from '../../lib/api'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { settlementDraftFromRecord, settlementDraftInput, settlementFigures, sumSettlementMoney, validateSettlementCollection } from '../../lib/settlementRecordWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

export type SettlementMode = 'receivable' | 'payable'
type Horizon = 'period' | 'outstanding'
type SettlementDraft = { settlementNo: string; settlementDate: string; counterparty: string; invoiceNo: string; transactionNo: string; totalAmount: string; settledAmount: string; settlementMethod: string; owner: string; sourceDocument: string }
const configs = {
  receivable: { title: '应收核销', party: '客户登记', total: '应收单据总额', invoice: '销项发票号登记', transaction: '收款流水号登记', invoicePath: '/invoices/output', invoiceLink: '销项发票', reportPath: '/reports/receivable-summary', reportLink: '应收账簿' },
  payable: { title: '应付核销', party: '供应商登记', total: '应付单据总额', invoice: '进项发票号登记', transaction: '付款流水号登记', invoicePath: '/invoices/input', invoiceLink: '进项发票', reportPath: '/reports/payable-summary', reportLink: '应付账簿' },
}
const button = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium hover:border-slate-400 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
const inputClass = 'h-9 w-full min-w-0 rounded-md border border-slate-300 bg-transparent px-2.5 text-sm dark:border-[#2e3a4a]'
const cell = 'break-words border-b border-slate-200 px-2.5 py-2.5 align-top dark:border-[#26303d]'
const muted = 'text-slate-500 dark:text-slate-400'
const money = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const blankDraft = (date: string): SettlementDraft => ({ settlementNo: '', settlementDate: date, counterparty: '', invoiceNo: '', transactionNo: '', totalAmount: '', settledAmount: '0', settlementMethod: '', owner: '', sourceDocument: '' })

export function SettlementWorkspace({ mode }: { mode: SettlementMode }) {
  const config = configs[mode]
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedId = searchParams.get('recordId')
  const requestedScope = useRef('')
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const { periods, currentPeriodId, fetchPeriods } = usePeriodStore()
  const currentPeriod = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const previewPeriod = !isTauri ? loadBrowserPreviewOpenPeriod(selectedCompanyId) : undefined
  const period = previewPeriodLabel(currentPeriod) || previewPeriodLabel(previewPeriod)
  const periodRecord = currentPeriod || previewPeriod
  useEffect(() => { if (companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, fetchPeriods, periods])
  const [horizon, setHorizon] = useState<Horizon>('period')
  const ownerKey = JSON.stringify([companyId, period, mode])
  const scopeKey = JSON.stringify([companyId, period, periodRecord?.id, mode, horizon])
  const queryPeriod = horizon === 'period' ? period : undefined
  const collection = useScopedCollection<SettlementRecord>(scopeKey, async () => {
    const response = await settlementRecordApi.getSettlementRecords({ companyId: companyId!, period: queryPeriod, settlementType: mode })
    if (!response.success) throw new Error('error' in response ? response.error : '读取核销登记失败')
    const rows = validateSettlementCollection(response.data, { companyId, period: queryPeriod, settlementType: mode })
    for (const field of ['totalAmount', 'settledAmount', 'balanceAmount']) sumSettlementMoney(rows.map((row: SettlementRecord) => row[field as keyof SettlementRecord]))
    return rows
  }, Boolean(companyId && period))
  const writable = collection.ready && horizon === 'period' && periodRecord?.status === 'open'
  const records = useMemo(() => horizon === 'outstanding' ? collection.rows.filter(row => row.balanceAmount > 0) : collection.rows, [collection.rows, horizon])
  const [status, setStatus] = useState('all'); const [party, setParty] = useState(''); const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [autoScope, setAutoScope] = useState<string | null>(null)
  const [editing, setEditing] = useState<SettlementRecord | null | undefined>(undefined)
  const [editorScope, setEditorScope] = useState('')
  const [draft, setDraft] = useState<SettlementDraft>(() => blankDraft(''))
  const [saving, setSaving] = useState(false); const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => { setHorizon('period'); setKeyword('') }, [ownerKey])
  useEffect(() => { setViewingId(null); setEditing(undefined); setAutoScope(null); setSaving(false); setNotice(null); setParty(''); setStatus('all'); setPage(1) }, [scopeKey])
  const groups = useMemo(() => {
    const map = new Map<string, SettlementRecord[]>()
    for (const row of records) { const name = row.counterparty.trim(); map.set(name, [...(map.get(name) || []), row]) }
    return [...map].map(([name, rows]) => ({ name, count: rows.length, balance: sumSettlementMoney(rows.map(row => row.balanceAmount)) })).sort((left, right) => right.balance - left.balance || left.name.localeCompare(right.name, 'zh-CN'))
  }, [records])
  useEffect(() => { if (collection.ready && party && !groups.some(row => row.name === party)) setParty('') }, [collection.ready, groups, party])
  const filteredRecords = useMemo(() => records.filter(row => (!party || row.counterparty.trim() === party) && (status === 'all' || settlementFigures(row).status === status) && [row.settlementNo, row.counterparty, row.invoiceNo, row.transactionNo, row.owner, row.sourceDocument].filter(Boolean).join(' ').toLowerCase().includes(keyword.trim().toLowerCase())), [records, party, status, keyword])
  useEffect(() => { setPage(1) }, [party, status, keyword, pageSize])
  const settlementPage = paginateOperationalRows(filteredRecords, page, pageSize)
  const totals = { total: sumSettlementMoney(filteredRecords.map(row => row.totalAmount)), settled: sumSettlementMoney(filteredRecords.map(row => row.settledAmount)), balance: sumSettlementMoney(filteredRecords.map(row => row.balanceAmount)) }
  const exportHeaders = ['账期', '登记日期', '核销编号', config.party, config.total, '累计核销额', '剩余金额', '金额状态', config.invoice, config.transaction, '核销方式登记', '经办人登记', '来源单据登记']
  const exportRows = filteredRecords.map(row => [row.period, row.settlementDate, row.settlementNo, row.counterparty, row.totalAmount, row.settledAmount, row.balanceAmount, settlementFigures(row).status, row.invoiceNo || '未登记', row.transactionNo || '未登记', row.settlementMethod || '未登记', row.owner || '未登记', row.sourceDocument || '未登记'])
  const viewing = records.find(row => row.id === viewingId)
  useEffect(() => {
    if (!requestedId) { requestedScope.current = ''; return }
    if (!collection.ready) return
    const stamp = JSON.stringify([ownerKey, horizon, requestedId])
    if (requestedScope.current === stamp) return
    requestedScope.current = stamp
    const record = records.find(row => row.id === requestedId)
    if (record) setViewingId(record.id)
    else setNotice('未找到当前范围的核销登记。')
  }, [requestedId, collection.ready, records, ownerKey, horizon])
  const closeViewing = () => {
    setViewingId(null)
    if (requestedId) { const next = new URLSearchParams(searchParams); next.delete('recordId'); setSearchParams(next, { replace: true }) }
  }
  const activeEditor = editorScope === scopeKey ? editing : undefined
  const openEditor = (row: SettlementRecord | null) => {
    if (!writable || saving || (row && row.period !== period)) return
    setEditorScope(scopeKey); setEditing(row); setNotice(null); setDraft(row ? settlementDraftFromRecord(row) : blankDraft(periodRecord?.end_date || ''))
  }
  const saveRecord = async (event: FormEvent) => {
    event.preventDefault()
    if (!writable || saving || activeEditor === undefined || !companyId || !period) return
    let input
    try {
      input = settlementDraftInput(draft, { companyId, period, settlementType: mode })
      if (collection.rows.some(row => row.id !== activeEditor?.id && row.settlementNo === input.settlementNo)) throw new Error('该核销编号已在当前账套同类型登记')
    } catch (failure) { setNotice(documentErrorMessage(failure)); return }
    const expected = collection.captureScope(); setSaving(true)
    try {
      const result = activeEditor ? await settlementRecordApi.updateSettlementRecord({ ...input, id: activeEditor.id }) : await settlementRecordApi.createSettlementRecord(input)
      if (!result.success) throw new Error(result.error || '未知错误')
      if (!collection.isCurrent(expected)) return
      setEditing(undefined); setNotice('核销登记已保存。'); await collection.refresh()
    } catch (failure) { if (collection.isCurrent(expected)) setNotice('保存核销登记失败：' + documentErrorMessage(failure)) }
    finally { if (collection.isCurrent(expected)) setSaving(false) }
  }
  const identity = (row: SettlementRecord) => <><button type="button" aria-label={'查看' + config.title + ' ' + row.settlementNo} onClick={() => setViewingId(row.id)} className="break-all text-left font-medium text-[#145369] hover:underline dark:text-[#67c6df]">{row.settlementNo}</button><p className={'mt-1 ' + muted}>{row.settlementDate}</p>{horizon === 'outstanding' && <p className={'mt-1 ' + muted}>{row.period}</p>}</>
  const actions = (row: SettlementRecord) => <button type="button" aria-label={'编辑' + config.title + ' ' + row.settlementNo} title={'编辑' + config.title} disabled={!writable || saving || row.period !== period} className={button + ' w-8 px-0'} onClick={() => openEditor(row)}><FilePenLine className="h-3.5 w-3.5" /></button>
  return <main data-operational-export-root className="@container min-h-full min-w-0 bg-white text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">{config.title}</h1><p className={'mt-1 break-words text-xs ' + muted}>{[company?.name, horizon === 'period' ? period : '全部账期当前未清 · 只读', periodRecord?.status === 'closed' && horizon === 'period' ? '已结账' : ''].filter(Boolean).join(' · ')}</p></div><div className="flex min-w-0 flex-wrap gap-2"><WorkspaceRulesButton><p className={'mt-2 max-w-[75ch] leading-6 ' + muted}>本台账登记单据总额和累计核销额，不自动生成或过账凭证。手工填写的来源仅作登记。单据自动核销使用本地发票和流水按往来单位先进先出预检，不执行银行收付款。登记单位按名称分组，不等于客户档案身份去重；全部账期未清显示当前剩余金额，非历史余额快照。尚未记录逐次核销事件；已结账登记只读。</p><Link className="mt-2 inline-block text-[#145369] hover:underline dark:text-[#67c6df]" to="/settings/audit-log">系统操作日志</Link></WorkspaceRulesButton><OperationalExportActions sourceResource="bank" title={config.title + '登记台账'} companyName={company?.name} periodLabel={horizon === 'period' ? period : '全部账期当前未清'} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!collection.ready} onNotice={setNotice} /><button type="button" className={button} disabled={saving} onClick={() => void collection.refresh()}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" className={button} disabled={!writable || saving} onClick={() => setAutoScope(scopeKey)}><ListChecks className="h-3.5 w-3.5" />单据自动核销</button><button type="button" className={button + ' border-transparent bg-[#145369] text-white hover:bg-[#0f4052]'} disabled={!writable || saving} onClick={() => openEditor(null)}><Plus className="h-3.5 w-3.5" />新增{config.title}</button></div></header>
    <nav aria-label="核销关联业务" className="flex flex-wrap gap-x-3 gap-y-1 border-b border-slate-200 px-3 py-2 text-xs dark:border-[#26303d]">{[[config.invoicePath, config.invoiceLink], ['/bank', mode === 'receivable' ? '收款流水' : '付款流水'], [config.reportPath, config.reportLink]].map(([path, label]) => <Link key={path} to={path} className="text-[#145369] hover:underline dark:text-[#67c6df]">{label}</Link>)}</nav>
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[[config.total, money(totals.total)], ['累计核销额', money(totals.settled)], ['剩余金额', money(totals.balance)], ['未清登记', filteredRecords.filter(row => row.balanceAmount > 0).length + ' 笔']].map(([label, value]) => <div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className={'text-xs ' + muted}>{label}</dt><dd className="break-words font-semibold tabular-nums">{collection.ready ? value : '—'}</dd></div>)}</dl>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]"><div role="group" aria-label="核销查询范围" className="flex max-w-full flex-wrap gap-1">{([['period', '本期登记'], ['outstanding', '全部账期当前未清']] as Array<[Horizon, string]>).map(([key, label]) => <button key={key} type="button" aria-pressed={horizon === key} className={button + (horizon === key ? ' border-[#145369] bg-[#e9f3f6] font-semibold text-[#145369] dark:border-[#67c6df] dark:bg-[#1a232e] dark:text-[#67c6df]' : '')} onClick={() => setHorizon(key)}>{label}</button>)}</div><label className="min-w-0 text-xs">金额状态<select aria-label="金额状态" className={inputClass + ' mt-1'} value={status} onChange={event => setStatus(event.target.value)}>{['all', '待核销', '部分核销', ...(horizon === 'period' ? ['已核销'] : [])].map(value => <option key={value} value={value}>{value === 'all' ? '全部状态' : value}</option>)}</select></label><label className="min-w-0 flex-1 basis-52 @[68rem]:hidden"><span className="sr-only">登记单位</span><select aria-label="登记单位" className={inputClass} value={party} onChange={event => setParty(event.target.value)}><option value="">全部登记单位</option>{groups.map(row => <option key={row.name} value={row.name}>{row.name} · {row.count} 笔</option>)}</select></label><label className="relative min-w-0 flex-1 basis-64"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" /><input aria-label="搜索核销登记" className={inputClass + ' pl-8'} placeholder="核销编号 / 登记单位 / 发票 / 流水 / 经办人" value={keyword} onChange={event => setKeyword(event.target.value)} /></label></div>
    {notice && activeEditor === undefined && <p role="status" className="p-3 text-xs">{notice}</p>}{collection.error && <p role="alert" className="p-3 text-sm text-red-700 dark:text-red-300">核销登记读取失败：{documentErrorMessage(collection.error)}</p>}
    {!companyId || !period ? <p className="p-6 text-center text-sm">请选择账套和账期。</p> : collection.loading ? <p className="p-6 text-center text-sm">正在读取核销登记...</p> : null}
    {collection.ready && <div className="grid min-w-0 @[68rem]:grid-cols-[12rem_minmax(0,1fr)]"><aside aria-label="登记单位目录" className="hidden min-w-0 border-r border-slate-200 py-2 @[68rem]:block dark:border-[#26303d]"><h2 className="px-3 py-2 text-xs font-semibold">登记单位 · {groups.length}</h2><button type="button" aria-pressed={!party} onClick={() => setParty('')} className={'w-full break-words px-3 py-2 text-left text-xs ' + (!party ? 'bg-[#e9f3f6] font-semibold text-[#145369] dark:bg-[#1a232e] dark:text-[#67c6df]' : '')}>全部登记单位</button>{groups.map(row => <button key={row.name} type="button" aria-pressed={party === row.name} onClick={() => setParty(row.name)} className={'w-full min-w-0 px-3 py-2.5 text-left text-xs ' + (party === row.name ? 'bg-[#e9f3f6] font-medium text-[#145369] dark:bg-[#1a232e] dark:text-[#67c6df]' : '')}><span className="block break-words">{row.name}</span><span className={'mt-1 block break-all tabular-nums ' + muted}>{row.count} 笔 · 未清 {money(row.balance)}</span></button>)}</aside>
      <section aria-label={config.title + '登记台账'} className="@container min-w-0">
        {!filteredRecords.length ? <p className="p-6 text-center text-sm">{records.length ? '没有符合条件的核销登记。' : horizon === 'outstanding' ? '当前没有未清核销登记。' : '本期尚无核销登记。'}</p> : <>
          <table aria-label={config.title + '金额台账'} className="hidden w-full table-fixed text-left text-xs @[50rem]:table"><colgroup>{['18%', '18%', '12%', '12%', '12%', '18%', '10%'].map((width, index) => <col key={index} style={{ width }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr><th scope="col" rowSpan={2} className={cell}>核销编号 / 日期</th><th scope="col" rowSpan={2} className={cell}>{config.party}</th><th scope="colgroup" colSpan={3} className={cell + ' text-center'}>单据与累计核销登记 · 元</th><th scope="col" rowSpan={2} className={cell}>来源号码登记</th><th scope="col" rowSpan={2} className={cell + ' text-right'}>操作</th></tr><tr>{['单据总额', '累计核销额', '剩余金额'].map(label => <th key={label} scope="col" className={cell + ' text-right'}>{label}</th>)}</tr></thead><tbody>{settlementPage.rows.map(row => <tr key={row.id}><td className={cell}>{identity(row)}<p className="mt-2">{settlementFigures(row).status}{row.status === '异常' ? ' · 异常登记' : ''}</p></td><td className={cell}><p className="font-medium">{row.counterparty}</p><p className={'mt-1 ' + muted}>{row.settlementMethod || '方式未登记'}</p><p className={'mt-1 ' + muted}>经办：{row.owner || '未登记'}</p></td>{[row.totalAmount, row.settledAmount, row.balanceAmount].map((value, index) => <td key={index} className={cell + ' break-all text-right tabular-nums' + (index === 2 ? ' font-semibold' : '')}>{money(value)}</td>)}<td className={cell}><p>发票：{row.invoiceNo || '未登记'}</p><p className="mt-1">流水：{row.transactionNo || '未登记'}</p><p className={'mt-1 ' + muted}>{row.sourceDocument || '来源未登记'}</p></td><td className={cell + ' text-right'}>{actions(row)}</td></tr>)}</tbody><tfoot><tr className="bg-slate-50 font-semibold dark:bg-[#18202a]"><th scope="row" colSpan={2} className={cell}>筛选合计 · {filteredRecords.length} 笔</th>{[totals.total, totals.settled, totals.balance].map((value, index) => <td key={index} className={cell + ' break-all text-right tabular-nums'}>{money(value)}</td>)}<td colSpan={2} className={cell} /></tr></tfoot></table>
          <div className="divide-y divide-slate-200 @[50rem]:hidden dark:divide-[#26303d]">{settlementPage.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="min-w-0 font-normal">{identity(row)}</h2><span>{settlementFigures(row).status}</span></div><p className="mt-3 break-words font-medium">{row.counterparty}</p><AmountBand row={row} /><dl className="grid gap-3 sm:grid-cols-2">{[[config.invoice, row.invoiceNo || '未登记'], [config.transaction, row.transactionNo || '未登记'], ['经办人登记', row.owner || '未登记'], ['来源单据登记', row.sourceDocument || '未登记']].map(([label, value]) => <div key={label} className="min-w-0"><dt className={muted}>{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl><div className="mt-3 flex items-center justify-between gap-3"><span className={'break-words ' + muted}>{row.settlementMethod || '方式未登记'}</span>{actions(row)}</div></article>)}</div>
        </>}
        <OperationalPagination page={settlementPage} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </section>
    </div>}
    {autoScope === scopeKey && writable && companyId && period && periodRecord && <SettlementAutoMatchDialog key={scopeKey} mode={mode} companyId={companyId} periodId={periodRecord.id} period={period} endDate={periodRecord.end_date} onClose={() => setAutoScope(null)} onComplete={message => { setAutoScope(null); setNotice(message); void collection.refresh() }} />}
    {viewing && collection.ready && <DocumentDialog title={config.title + '详情'} width="max-w-3xl" onClose={closeViewing}><div className="p-4"><div className="border-b border-slate-200 pb-3 dark:border-[#26303d]"><h2 className="break-all text-base font-semibold">{viewing.settlementNo}</h2><p className={'mt-1 text-xs ' + muted}>{viewing.settlementDate} · {viewing.period} · {settlementFigures(viewing).status}</p></div><AmountBand row={viewing} /><dl className="grid gap-4 text-sm sm:grid-cols-2">{[[config.party, viewing.counterparty], ['核销方式登记', viewing.settlementMethod || '未登记'], [config.invoice, viewing.invoiceNo || '未登记'], [config.transaction, viewing.transactionNo || '未登记'], ['经办人登记', viewing.owner || '未登记'], ['来源单据登记', viewing.sourceDocument || '未登记'], ['创建记录时间', viewing.createdAt || '未记录'], ['最近修改时间', viewing.updatedAt || '未记录']].map(([label, value]) => <div key={label} className="min-w-0"><dt className={'text-xs ' + muted}>{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl></div></DocumentDialog>}
    {activeEditor !== undefined && <SettlementEditor key={scopeKey + (activeEditor?.id || 'new')} mode={mode} draft={draft} setDraft={setDraft} saving={saving} editing={Boolean(activeEditor)} notice={notice} onClose={() => setEditing(undefined)} onSubmit={saveRecord} />}
  </main>
}
function AmountBand({ row }: { row: SettlementRecord }) {
  return <dl className="my-4 grid grid-cols-3 gap-2 border-y border-slate-200 py-3 text-xs dark:border-[#26303d]">{[['单据总额', row.totalAmount], ['累计核销额', row.settledAmount], ['剩余金额', row.balanceAmount]].map(([label, value]) => <div key={label} className="min-w-0"><dt className={muted}>{label}</dt><dd className="mt-1 break-all font-semibold tabular-nums">{money(Number(value))}</dd></div>)}</dl>
}
function SettlementEditor({ mode, draft, setDraft, saving, editing, notice, onClose, onSubmit }: { mode: SettlementMode; draft: SettlementDraft; setDraft: (draft: SettlementDraft) => void; saving: boolean; editing: boolean; notice: string | null; onClose: () => void; onSubmit: (event: FormEvent) => void }) {
  const config = configs[mode]; const initial = useRef(JSON.stringify(draft))
  const close = async () => { if (!saving && (initial.current === JSON.stringify(draft) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的核销登记修改？' }))) onClose() }
  const change = (key: keyof SettlementDraft, value: string) => setDraft({ ...draft, [key]: value })
  let balance = '—'; let state = '—'
  try { const values = settlementFigures({ totalAmount: draft.totalAmount.trim() ? Number(draft.totalAmount) : NaN, settledAmount: draft.settledAmount.trim() ? Number(draft.settledAmount) : NaN }); balance = money(values.balance); state = values.status } catch { /* Invalid input has no invented balance. */ }
  const fields: Array<[keyof SettlementDraft, string, string]> = [['settlementNo', '核销编号', 'text'], ['settlementDate', '登记日期', 'date'], ['counterparty', config.party, 'text'], ['owner', '经办人登记', 'text'], ['invoiceNo', config.invoice, 'text'], ['transactionNo', config.transaction, 'text'], ['settlementMethod', '核销方式登记', 'text'], ['sourceDocument', '来源单据登记', 'text']]
  return <DocumentDialog title={(editing ? '编辑' : '新增') + config.title} label={config.title + '编辑'} width="max-w-2xl" busy={saving} onClose={() => void close()}><form onSubmit={onSubmit}>
    {notice && <p role="alert" className="px-4 pt-3 text-sm text-red-700 dark:text-red-300">{notice}</p>}
    <fieldset disabled={saving} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">{fields.map(([key, label, type]) => <label key={key} className="grid min-w-0 gap-1">{label}<input aria-label={label} className={inputClass} type={type} required={['settlementNo', 'settlementDate', 'counterparty'].includes(key)} value={draft[key]} onChange={event => change(key, event.target.value)} /></label>)}
      <div className="grid min-w-0 gap-4 border-t border-slate-200 pt-3 sm:col-span-2 sm:grid-cols-2 dark:border-[#26303d]">{([['totalAmount', config.total], ['settledAmount', '累计核销额']] as Array<[keyof SettlementDraft, string]>).map(([key, label]) => <label key={key} className="grid min-w-0 gap-1">{label}<input aria-label={label} className={inputClass} type="number" required min={key === 'totalAmount' ? '0.01' : '0'} step="0.01" max="99999999999.99" value={draft[key]} onChange={event => change(key, event.target.value)} /></label>)}<dl className="flex flex-wrap justify-between gap-3 sm:col-span-2"><div className="min-w-0"><dt className={muted}>剩余金额</dt><dd className="mt-1 break-all font-semibold tabular-nums">{balance}</dd></div><div><dt className={muted}>金额状态</dt><dd className="mt-1">{state}</dd></div></dl></div>
    </fieldset>
    <footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]"><button type="button" disabled={saving} onClick={() => void close()} className={button}>取消</button><button type="submit" disabled={saving} className={button + ' border-transparent bg-[#145369] text-white hover:bg-[#0f4052]'}>{saving ? '保存中...' : '保存核销登记'}</button></footer>
  </form></DocumentDialog>
}
