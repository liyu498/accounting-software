import { ArrowRight, CalendarClock, RefreshCw, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { AccountingReportExportActions } from '../../components/operations/AccountingReportExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { LedgerAmount } from '../../components/operations/LedgerAnalysisTables'
import { settlementRecordApi, type SettlementRecord } from '../../lib/api'
import { agingBucketLabels, buildAgingReport } from '../../lib/agingWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { isTauri } from '../../lib/tauri'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type AgingReport = ReturnType<typeof buildAgingReport>
const inputClass = 'h-8 max-w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const cell = 'break-words border border-slate-200 px-2.5 py-2 dark:border-[#26303d]'
const heading = 'bg-slate-50/90 text-slate-700 dark:bg-[#18202a] dark:text-slate-200'
const typeName = (type: string) => type === 'receivable' ? '应收' : '应付'
function today() { const date = new Date(); return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-') }

export function AgingWorkspace() {
  const navigate = useNavigate()
  const companyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const periods = usePeriodStore(state => state.periods)
  const setCurrentPeriod = usePeriodStore(state => state.setCurrentPeriod)
  const [conditions, setConditions] = useState({ asOfDate: today(), threshold: 30 })
  const [draftDate, setDraftDate] = useState(conditions.asOfDate)
  const [draftThreshold, setDraftThreshold] = useState('30')
  const [formError, setFormError] = useState<string | null>(null)
  const [records, setRecords] = useState<SettlementRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState<string | null>(null)
  const [loadedScope, setLoadedScope] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [view, setView] = useState<'summary' | 'detail'>('summary')
  const [type, setType] = useState('all')
  const [keyword, setKeyword] = useState('')
  const [onlyThreshold, setOnlyThreshold] = useState(false)
  const [unit, setUnit] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const scope = JSON.stringify([companyId, conditions])
  const scopeRef = useRef(scope); scopeRef.current = scope
  const requestRef = useRef(0)
  const ready = Boolean(companyId && !loading && !readError && scope === loadedScope)
  const refresh = useCallback(async () => {
    const request = ++requestRef.current
    const active = () => scopeRef.current === scope && requestRef.current === request
    setLoading(true); setReadError(null); setRecords([]); setLoadedScope(null)
    try {
      if (!companyId) return
      let result: SettlementRecord[]
      if (isTauri) {
        const [receivable, payable] = await Promise.all([
          settlementRecordApi.getSettlementRecords({ companyId, settlementType: 'receivable' }),
          settlementRecordApi.getSettlementRecords({ companyId, settlementType: 'payable' }),
        ])
        if (!receivable.success || !payable.success) throw new Error([receivable.error, payable.error].filter(Boolean).join('；'))
        if (receivable.data?.some(row => row.settlementType !== 'receivable') || payable.data?.some(row => row.settlementType !== 'payable')) throw new Error('核销类型响应不一致')
        result = [...(receivable.data || []), ...(payable.data || [])]
      } else {
        const parsed = JSON.parse(localStorage.getItem('accounting-preview-settlement-data-v1') || '[]')
        if (!Array.isArray(parsed)) throw new Error('核销预览资料格式无效')
        result = parsed.filter(row => row.companyId === companyId)
      }
      buildAgingReport(result, { companyId, ...conditions })
      if (active()) setRecords(result)
    } catch (error) { if (active()) setReadError('读取往来账龄失败：' + String(error)) }
    finally { if (active()) { setLoading(false); setLoadedScope(scope) } }
  }, [companyId, conditions, scope])
  useEffect(() => { setPage(1); setUnit(null); void refresh() }, [refresh])
  useEffect(() => () => { requestRef.current += 1 }, [])
  const report = useMemo(() => ready ? buildAgingReport(records, { companyId, ...conditions }) : null, [companyId, conditions, ready, records])
  const query = keyword.trim().toLocaleLowerCase()
  const rows = (report?.rows || []).filter(row => (type === 'all' || row.record.settlementType === type) && (!onlyThreshold || row.overThreshold > 0) && (!query || [row.record.counterparty, row.record.settlementNo, row.record.owner, row.record.invoiceNo, row.record.transactionNo].join(' ').toLocaleLowerCase().includes(query)))
  const groups = useMemo(() => report ? buildAgingReport(rows.map(row => row.record), { companyId, ...conditions }).groups : [], [companyId, conditions, report, rows])
  const selectedRows = unit ? rows.filter(row => row.groupKey === unit) : rows
  const pagination = paginateOperationalRows(view === 'summary' ? groups : selectedRows, page, pageSize)
  const groupPage = paginateOperationalRows(groups, page, pageSize)
  const detailPage = paginateOperationalRows(selectedRows, page, pageSize)
  const exportHeaders = view === 'summary' ? ['类型', '往来单位', '当前未清', ...agingBucketLabels, '超过阈值金额'] : ['类型', '往来单位', '单据编号', '原账期', '登记日期', '当前未清', '登记日起天数', '账龄区间', '状态']
  const exportRows = view === 'summary' ? groups.map(row => [typeName(row.type), row.name, row.balance, ...row.buckets, row.overThreshold]) : selectedRows.map(row => [typeName(row.record.settlementType), row.record.counterparty, row.record.settlementNo, row.record.period, row.record.settlementDate, row.record.balanceAmount, row.days ?? '未到登记日', agingBucketLabels[row.bucket], row.record.status])
  const apply = (event: FormEvent) => {
    event.preventDefault()
    try {
      const next = { asOfDate: draftDate, threshold: Number(draftThreshold) }
      if (!draftThreshold.trim()) throw new Error('请输入账龄阈值')
      buildAgingReport([], { companyId, ...next })
      setFormError(null); setConditions(next)
    } catch (error) { setFormError(String(error)) }
  }
  const source = (record: SettlementRecord) => {
    const period = periods.find(row => row.company_id === companyId && String(row.period_year) + '-' + String(row.period_month).padStart(2, '0') === record.period)
    if (!period) { setNotice('原单据账期未加载，无法跳转核对。'); return }
    setCurrentPeriod(period.id)
    navigate('/settlement/' + record.settlementType + '?recordId=' + encodeURIComponent(record.id))
  }
  return <main className="min-w-0 text-slate-900 dark:text-slate-100">
    <section className="min-w-0 rounded-lg border border-slate-200/90 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]">
        <div>
          <h1 className="flex items-center gap-2 text-base font-semibold"><CalendarClock className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />往来账龄</h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">按核销台账登记日期与应收/应付未清余额测算往来账龄区间分布</p>
        </div>
        <div className="flex flex-wrap gap-2"><AccountingReportExportActions sourceResource="reports" title={view === 'summary' ? '账龄分布汇总' : '未清单据明细'} companyName={company?.name} periodLabel={'当前余额 · 账龄计算日 ' + conditions.asOfDate} reportKind="management_statement" exportHeaders={exportHeaders} exportRows={exportRows} onNotice={setNotice} disabled={!ready || Boolean(formError)} /><button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]"><RefreshCw className="h-3.5 w-3.5" />重新取数</button></div>
      </header>
      <form onSubmit={apply} className="flex flex-wrap items-end gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]">
        <label className="min-w-0 text-xs">账龄计算日<input aria-label="账龄计算日" type="date" value={draftDate} onChange={event => setDraftDate(event.target.value)} className={inputClass + ' mt-1 block'} required /></label>
        <label className="min-w-0 text-xs">关注阈值（天）<input aria-label="账龄关注阈值" type="number" min={0} max={36500} step={1} value={draftThreshold} onChange={event => setDraftThreshold(event.target.value)} className={inputClass + ' mt-1 block w-28'} required /></label>
        <button type="submit" className="h-8 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052]">应用条件</button>
        <details className="ml-auto max-w-full text-xs"><summary className="cursor-pointer py-2 text-slate-600 dark:text-slate-300">规则与日志</summary><div className="max-w-prose space-y-2 py-2 leading-5 text-slate-500 dark:text-slate-400"><p>当前未清余额覆盖本账套全部账期，按台账往来名称与应收/应付分别汇总，不是会计账面余额。账龄计算日只影响天数，不还原该日期的历史核销余额。</p><p>天数按核销台账登记日期测算，不代表发票开具日或合同到期日；超过关注阈值不代表合同逾期，未来登记日期单列。查询不会发起催收、付款或修改记录。</p>{!isTauri && <p>浏览器预览仅展示本地核销账龄。</p>}</div></details>
      </form>
      {formError && <p role="alert" className="px-4 py-2 text-xs text-red-700 dark:text-red-300">{formError}</p>}
      {notice && <p role="status" className="px-4 py-2 text-xs">{notice}</p>}
      {readError ? <p role="alert" className="p-6 text-sm text-red-700 dark:text-red-300">{readError}</p> : !companyId ? <p className="p-6 text-sm">请选择账套。</p> : loading ? <p className="p-6 text-sm">正在读取全部账期未清单据...</p> : report && <>
        <dl className="flex flex-wrap gap-x-8 gap-y-2 border-b border-slate-200 px-4 py-3 text-xs dark:border-[#26303d]">{[['应收未清', report.metrics.receivable], ['应付未清', report.metrics.payable], ['超过阈值', report.metrics.overThreshold], ['未来单据', report.metrics.future]].map(([label, amount]) => <div key={String(label)}><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className="mt-1 text-base font-semibold tabular-nums"><LedgerAmount value={Number(amount)} /></dd></div>)}</dl>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]">
          <div role="group" aria-label="账龄视图" className="inline-flex rounded-md border border-slate-300 p-0.5 dark:border-[#2d3a4b]">{(['summary', 'detail'] as const).map(value => <button key={value} type="button" aria-pressed={view === value} onClick={() => { setView(value); setUnit(null); setPage(1) }} className={'h-7 rounded px-3 ' + (view === value ? 'bg-[#145369] text-white' : '')}>{value === 'summary' ? '分布汇总' : '单据明细'}</button>)}</div>
          <select aria-label="账龄业务类型" value={type} onChange={event => { setType(event.target.value); setPage(1); setUnit(null) }} className={inputClass}><option value="all">全部类型</option><option value="receivable">应收</option><option value="payable">应付</option></select>
          <label className="flex items-center gap-1"><input type="checkbox" checked={onlyThreshold} onChange={event => { setOnlyThreshold(event.target.checked); setPage(1) }} />仅超过阈值</label>
          <label className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-slate-300 bg-white px-2.5 dark:border-[#344254] dark:bg-[#0e131a]"><Search className="h-3.5 w-3.5 shrink-0 text-slate-400" /><input aria-label="搜索账龄单据" type="search" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} placeholder="单位 / 单据 / 负责人" className="min-w-0 bg-transparent outline-none" /></label>
        </div>
        <section className="@container min-w-0 px-4 pb-4">
          <div className="py-4 text-center"><h2 className="text-xl font-semibold">{view === 'summary' ? '账龄分布汇总' : '未清单据明细'}</h2><p className="mt-1 text-sm">账龄计算日：{conditions.asOfDate}</p></div>
          <div className="mb-3 flex flex-wrap justify-between gap-2 text-xs"><span className="break-words">编制单位：{company?.name} · 全部账期当前未清单据</span><span>单位：元</span></div>
          {unit && <button type="button" onClick={() => { setUnit(null); setPage(1) }} className={inputClass + ' mb-2'}>全部往来单位</button>}
          {view === 'summary' ? <AgingSummary rows={groupPage.rows} onSelect={key => { setUnit(key); setView('detail'); setPage(1) }} /> : <AgingDetail rows={detailPage.rows} onSource={source} />}
          {pagination.totalItems === 0 && <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">当前筛选没有未清单据。</p>}
          <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />
        </section>
      </>}
    </section>
  </main>
}

function AgingSummary({ rows, onSelect }: { rows: AgingReport['groups']; onSelect: (key: string) => void }) {
  const name = (row: AgingReport['groups'][number]) => <button type="button" aria-label={'查看账龄明细 ' + typeName(row.type) + ' ' + row.name} onClick={() => onSelect(row.key)} className="break-words text-left text-[#145369] hover:underline dark:text-[#67c6df]">{row.name}</button>
  return <><table aria-label="账龄分布汇总" className="hidden w-full table-fixed border-collapse text-xs @[48rem]:table"><colgroup>{[7, 21, 12, 12, 12, 12, 12, 12].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className={heading}><tr>{['类型', '往来单位', '当前未清', ...agingBucketLabels].map(label => <th key={label} scope="col" className={cell + ' text-left font-medium'}>{label}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row.key}><td className={cell}>{typeName(row.type)}</td><th scope="row" className={cell + ' text-left font-normal'}>{name(row)}</th>{[row.balance, ...row.buckets].map((value, index) => <td key={index} className={cell + ' text-right tabular-nums'}><LedgerAmount value={value} /></td>)}</tr>)}</tbody></table>
    <div className="divide-y divide-slate-200 @[48rem]:hidden dark:divide-[#26303d]">{rows.map(row => <section key={row.key} className="py-3"><h3 className="text-sm font-semibold">{typeName(row.type)} · {name(row)}</h3><dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{['当前未清', ...agingBucketLabels].map((label, index) => <div key={label}><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className="mt-1 tabular-nums"><LedgerAmount value={[row.balance, ...row.buckets][index]} /></dd></div>)}</dl></section>)}</div></>
}
function AgingDetail({ rows, onSource }: { rows: AgingReport['rows']; onSource: (record: SettlementRecord) => void }) {
  return <><table aria-label="未清单据明细" className="hidden w-full table-fixed border-collapse text-xs @[48rem]:table"><thead className={heading}><tr>{['类型 / 单位', '核销单号', '原账期 / 登记日期', '当前未清', '登记日起天数', '区间 / 状态', '操作'].map(label => <th key={label} scope="col" className={cell + ' text-left font-medium'}>{label}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row.record.id}><td className={cell}>{typeName(row.record.settlementType)}<br />{row.record.counterparty}</td><td className={cell}>{row.record.settlementNo}</td><td className={cell}>{row.record.period}<br />{row.record.settlementDate}</td><td className={cell + ' text-right tabular-nums'}><LedgerAmount value={row.record.balanceAmount} /></td><td className={cell + ' text-right tabular-nums'}>{row.days ?? '未到日期'}</td><td className={cell}>{agingBucketLabels[row.bucket]}<br />{row.record.status}</td><td className={cell}><button type="button" onClick={() => onSource(row.record)} className="inline-flex items-center gap-1 text-[#145369] hover:underline dark:text-[#67c6df]">核对台账<ArrowRight className="h-3.5 w-3.5" /></button></td></tr>)}</tbody></table>
    <div className="divide-y divide-slate-200 @[48rem]:hidden dark:divide-[#26303d]">{rows.map(row => <section key={row.record.id} className="py-3"><h3 className="break-words text-sm font-semibold">{typeName(row.record.settlementType)} · {row.record.counterparty}</h3><p className="mt-1 break-words text-xs">{row.record.settlementNo} · {row.record.settlementDate}</p><dl className="mt-2 grid grid-cols-2 gap-3 text-xs"><div><dt>当前未清</dt><dd className="mt-1 tabular-nums"><LedgerAmount value={row.record.balanceAmount} /></dd></div><div><dt>登记日起天数</dt><dd className="mt-1 tabular-nums">{row.days ?? '未到日期'} · {agingBucketLabels[row.bucket]}</dd></div></dl><button type="button" onClick={() => onSource(row.record)} className="mt-2 inline-flex items-center gap-1 text-xs text-[#145369] hover:underline dark:text-[#67c6df]">核对台账<ArrowRight className="h-3.5 w-3.5" /></button></section>)}</div></>
}
