import { FileSpreadsheet, RefreshCw, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AccountingReportExportActions } from '../../components/operations/AccountingReportExportActions'
import { CounterpartyBalanceTable } from '../../components/operations/CounterpartyBalanceTable'
import { LedgerEntryTable } from '../../components/operations/LedgerEntryTable'
import { LedgerAmount } from '../../components/operations/LedgerAnalysisTables'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { auxiliaryLedgerExport, auxiliaryLedgerHeaders } from '../../lib/auxiliaryLedgerPresentation'
import { readCounterpartyBook, type CounterpartyBookReport } from '../../lib/counterpartyBookApi'
import { counterpartyBookExport, defaultCounterpartyScope, filterCounterpartyRows, validateCounterpartyBook } from '../../lib/counterpartyBookPresentation'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import type { AccountCode } from '../../stores/accountStore'
import type { AuxiliaryCategory } from '../../stores/auxiliaryStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

export function CounterpartyBookWorkspace({ mode, view, sourceControl }: { mode: 'receivable' | 'payable'; view: 'summary' | 'detail'; sourceControl: ReactNode }) {
  const companyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const periods = usePeriodStore(state => state.periods)
  const currentPeriodId = usePeriodStore(state => state.currentPeriodId)
  const setCurrentPeriod = usePeriodStore(state => state.setCurrentPeriod)
  const period = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const [params, setParams] = useSearchParams()
  const [accounts, setAccounts] = useState<AccountCode[]>([])
  const [categories, setCategories] = useState<AuxiliaryCategory[]>([])
  const [directoryCompany, setDirectoryCompany] = useState<string | null>(null)
  const [directoryError, setDirectoryError] = useState<string | null>(null)
  const [directoryLoading, setDirectoryLoading] = useState(true)
  const [directoryRevision, setDirectoryRevision] = useState(0)
  const [report, setReport] = useState<CounterpartyBookReport | null>(null)
  const [loadedScope, setLoadedScope] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [hideZero, setHideZero] = useState(false)
  const [cumulative, setCumulative] = useState(false)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const defaults = defaultCounterpartyScope(accounts, categories, mode)
  const account = params.has('account') ? params.get('account') || '' : defaults.account
  const category = params.has('category') ? params.get('category') || '' : defaults.category
  const item = view === 'detail' ? params.get('item') : null
  const start = params.get('start') || ''
  const end = params.get('end') || ''
  const [draftAccount, setDraftAccount] = useState(account)
  const [draftCategory, setDraftCategory] = useState(category)
  const [draftStart, setDraftStart] = useState(start)
  const [draftEnd, setDraftEnd] = useState(end)
  const [formError, setFormError] = useState<string | null>(null)
  const scope = JSON.stringify([companyId, period?.id, account, category, item, start, end, view])
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const requestRef = useRef(0)
  const directoryReady = directoryCompany === companyId && !directoryLoading && !directoryError
  const ready = Boolean(isTauri && directoryReady && account && category && period && loadedScope === scope && !loading && !readError && report)
  const data = ready ? report : null
  const title = `${mode === 'receivable' ? '应收' : '应付'}${view === 'summary' ? '汇总表' : '明细表'}`
  const periodLabel = period ? `${period.period_year}-${String(period.period_month).padStart(2, '0')}` : ''

  useEffect(() => {
    let cancelled = false
    setAccounts([]); setCategories([]); setDirectoryCompany(null); setDirectoryLoading(true); setDirectoryError(null)
    if (!companyId || !isTauri) { setDirectoryCompany(companyId); setDirectoryLoading(false); return }
    Promise.all([invoke<AccountCode[]>('get_account_codes', { companyId }), invoke<AuxiliaryCategory[]>('get_auxiliary_categories', { companyId })])
      .then(([nextAccounts, nextCategories]) => { if (!cancelled) { setAccounts(nextAccounts); setCategories(nextCategories); setDirectoryCompany(companyId) } })
      .catch(error => { if (!cancelled) setDirectoryError(`读取往来科目及类别失败：${String(error)}`) })
      .finally(() => { if (!cancelled) setDirectoryLoading(false) })
    return () => { cancelled = true }
  }, [companyId, directoryRevision])
  useEffect(() => { setDraftAccount(account); setDraftCategory(category); setDraftStart(start); setDraftEnd(end); setFormError(null) }, [account, category, start, end])
  const refresh = useCallback(async () => {
    const request = ++requestRef.current
    const active = () => scopeRef.current === scope && requestRef.current === request
    setReport(null); setLoadedScope(null); setReadError(null); setLoading(true)
    try {
      if (!isTauri || !directoryReady || !companyId || !period || !account || !category) return
      if (!accounts.some(row => row.code === account) || !categories.some(row => row.id === category)) throw new Error('请求的科目或类别不存在于当前账套，请重新选择或重置查询')
      const input = { company_id: companyId, period_id: period.id, account_code: account, category_id: category, item_id: item === '_unassigned' ? '' : item, start_date: start || undefined, end_date: end || undefined }
      const next = await readCounterpartyBook(input)
      if (!active()) return
      validateCounterpartyBook(next, input)
      setReport(next)
      if (view === 'detail' && item === null && next.rows.length) {
        const nextParams = new URLSearchParams({ account, category, item: next.rows[0].auxiliary_item_id || '_unassigned' })
        if (start) nextParams.set('start', start)
        if (end) nextParams.set('end', end)
        setParams(nextParams, { replace: true })
      }
    } catch (error) {
      if (active()) setReadError(`读取${title}失败：${String(error)}`)
    } finally {
      if (active()) { setLoading(false); setLoadedScope(scope) }
    }
  }, [account, accounts, categories, category, companyId, directoryReady, end, item, period, scope, setParams, start, title, view])
  useEffect(() => { setPage(1); setNotice(null); void refresh() }, [refresh])
  useEffect(() => () => { requestRef.current += 1 }, [])
  const filtered = useMemo(() => filterCounterpartyRows(data?.rows || [], keyword, hideZero), [data, hideZero, keyword])
  const pagination = useMemo(() => paginateOperationalRows(filtered, page, pageSize), [filtered, page, pageSize])
  const exported = useMemo(() => counterpartyBookExport(filtered, cumulative), [cumulative, filtered])
  const selectedRow = data?.rows.find(row => row.auxiliary_item_id === (item === '_unassigned' ? '' : item))
  const detailPath = (id: string) => {
    const next = new URLSearchParams({ account, category, item: id || '_unassigned' })
    if (start) next.set('start', start)
    if (end) next.set('end', end)
    return `/reports/${mode}-detail?${next}`
  }
  const displayRows = (data?.entries || []).map((row, index) => ({ id: row.entry_id || `${row.row_kind}-${index}`, date: row.date, voucherId: row.voucher_id, voucher: row.voucher_number, summary: row.summary, dimension: `${row.account_code} ${row.account_name}`.trim(), debit: row.row_kind === 'opening' ? null : row.debit, credit: row.row_kind === 'opening' ? null : row.credit, direction: row.balance_direction, balance: row.balance, summaryRow: row.row_kind !== 'entry' }))
  const inputClass = 'h-8 max-w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
  const query = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (draftStart && draftEnd && draftStart > draftEnd) { setFormError('开始日期不能晚于结束日期。'); return }
    const next = new URLSearchParams({ account: draftAccount, category: draftCategory })
    if (draftStart) next.set('start', draftStart)
    if (draftEnd) next.set('end', draftEnd)
    if (item !== null && draftAccount === account && draftCategory === category) next.set('item', item)
    setFormError(null)
    setParams(next)
  }

  return <main className="min-w-0 text-slate-900 dark:text-slate-100">
    <section className="min-w-0 rounded-lg border border-slate-200/90 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]">
        <h1 className="flex items-center gap-2 text-base font-semibold"><FileSpreadsheet className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />{title}</h1>
        <div className="flex flex-wrap gap-2">{sourceControl}<AccountingReportExportActions sourceResource="reports" title={title} companyName={company?.name} periodLabel={data ? `${data.start_date} 至 ${data.end_date}` : periodLabel} reportKind="management_statement" exportHeaders={view === 'summary' ? exported.headers : auxiliaryLedgerHeaders} headerGroups={view === 'summary' ? exported.headerGroups : undefined} exportRows={view === 'summary' ? exported.rows : auxiliaryLedgerExport(data?.entries || [])} onNotice={setNotice} disabled={!ready || Boolean(formError) || Boolean(data?.opening_issues.length)} /><button type="button" onClick={() => { if (directoryError) setDirectoryRevision(value => value + 1); else void refresh() }} disabled={loading || directoryLoading} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]"><RefreshCw className="h-3.5 w-3.5" />重新取数</button></div>
      </header>
      <nav aria-label="往来报表" className="flex flex-wrap border-b border-slate-200 px-3 text-xs dark:border-[#26303d]">{(['receivable', 'payable'] as const).flatMap(reportMode => (['summary', 'detail'] as const).map(reportView => <Link key={`${reportMode}-${reportView}`} to={`/reports/${reportMode}-${reportView}`} aria-current={mode === reportMode && view === reportView ? 'page' : undefined} className={`border-b-2 px-3 py-2.5 transition-colors ${mode === reportMode && view === reportView ? 'border-[#145369] font-medium text-[#145369] dark:border-[#67c6df] dark:text-[#67c6df]' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'}`}>{reportMode === 'receivable' ? '应收' : '应付'}{reportView === 'summary' ? '汇总表' : '明细表'}</Link>))}</nav>
      <form aria-label="往来账簿查询条件" onSubmit={query} className="border-b border-slate-200 bg-slate-50/60 p-4 dark:border-[#26303d] dark:bg-[#19212b]/60"><fieldset disabled={!isTauri || directoryLoading} className="grid min-w-0 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
        <label className="min-w-0 text-xs">账期<select aria-label="往来账期" value={period?.id || ''} onChange={event => setCurrentPeriod(event.target.value)} className={`${inputClass} mt-1 w-full`}>{!period && <option value="">请选择</option>}{periods.filter(row => row.company_id === companyId).map(row => <option key={row.id} value={row.id}>{row.period_year}-{String(row.period_month).padStart(2, '0')}</option>)}</select></label>
        <label className="min-w-0 text-xs">往来科目<VoucherAccountCombobox value={draftAccount} options={accounts.filter(row => row.account_type === (mode === 'receivable' ? 'asset' : 'liability')).map(row => ({ code: row.code, name: row.name + (row.is_enabled ? '' : '（停用）') }))} label="往来科目" onChange={code => { setDraftAccount(code); setFormError(null) }} compact /></label>
        <label className="min-w-0 text-xs">往来类别<select aria-label="往来类别" value={draftCategory} onChange={event => { setDraftCategory(event.target.value); setFormError(null) }} className={`${inputClass} mt-1 w-full`}><option value="">请选择</option>{categories.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label className="min-w-0 text-xs">开始日期<input type="date" aria-label="往来开始日期" value={draftStart} min={period?.start_date} max={period?.end_date} onChange={event => { setDraftStart(event.target.value); setFormError(null) }} className={`${inputClass} mt-1 w-full`} /></label>
        <label className="min-w-0 text-xs">结束日期<input type="date" aria-label="往来结束日期" value={draftEnd} min={period?.start_date} max={period?.end_date} onChange={event => { setDraftEnd(event.target.value); setFormError(null) }} className={`${inputClass} mt-1 w-full`} /></label>
        <div className="flex items-end gap-2"><button type="submit" className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052]"><Search className="h-3.5 w-3.5" />查询</button><button type="button" onClick={() => { setParams({}); setFormError(null) }} className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]">重置查询</button></div>
      </fieldset></form>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]">
        <label className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-slate-300 bg-white px-2.5 dark:border-[#344254] dark:bg-[#0e131a]"><Search className="h-3.5 w-3.5 shrink-0 text-slate-400" /><input type="search" aria-label="搜索往来单位" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} placeholder="单位编码 / 名称" className="min-w-0 bg-transparent outline-none" /></label>
        {view === 'summary' && <><label className="flex items-center gap-1"><input type="checkbox" checked={hideZero} onChange={event => { setHideZero(event.target.checked); setPage(1) }} />隐藏无发生及零余额</label><label className="flex items-center gap-1"><input type="checkbox" checked={cumulative} onChange={event => setCumulative(event.target.checked)} />显示本年累计</label></>}
        <details className="ml-auto max-w-full"><summary className="cursor-pointer py-1.5 text-slate-600 dark:text-slate-300">规则与日志</summary><div className="max-w-prose space-y-2 py-2 leading-5 text-slate-500 dark:text-slate-400"><p>账面余额取所选科目全部末级的已审核分录、红字及启用期已入账余额，不以核销单据代替账簿。期初未分配到往来项目时不显示伪造余额。</p><p>核销单据口径仅反映本期登记单据，不等同于总账。查看与查询均不修改凭证。</p></div></details>
      </div>
      {notice && <p role="status" className="px-4 py-2 text-xs">{notice}</p>}
      {formError && <p role="alert" className="px-4 py-2 text-xs text-red-700 dark:text-red-300">{formError}</p>}
      {!isTauri ? <p className="p-6 text-sm text-slate-500 dark:text-slate-400">会计账簿需在桌面应用读取实际账套。浏览器预览不生成模拟账面余额。</p> : directoryError || readError ? <p role="alert" className="p-6 text-sm text-red-700 dark:text-red-300">{directoryError || readError}</p> : !companyId || !period ? <p className="p-6 text-sm">请选择账套和账期。</p> : directoryLoading || loading ? <p className="p-6 text-sm">正在读取往来账簿...</p> : !account || !category ? <p className="p-6 text-sm">请选择往来科目及客户或供应商类别。</p> : data && <>
        {data.opening_issues.length > 0 && <div role="alert" className="space-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-200"><p>往来期初尚未分配完整，余额待分配，导出已禁用。</p>{data.opening_issues.map(issue => <p key={issue.account_code}>{issue.account_code} {issue.account_name}：账面期初 <LedgerAmount value={issue.ledger_opening} />，已分配 <LedgerAmount value={issue.allocated_opening} /></p>)}<Link to="/settings/initial-balances" className="inline-block py-1 underline">期初分配</Link></div>}
        {data.unassigned_entry_count > 0 && <p className="border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]">本期 {data.unassigned_entry_count} 笔分录缺少往来项目，已列入“未指定往来单位”，未从账簿中剔除。</p>}
        <section className="px-4 pb-4">
          <div className="py-4 text-center"><h2 className="text-xl font-semibold">{title}</h2><p className="mt-1 text-sm">{data.start_date} 至 {data.end_date}</p></div>
          <div className="mb-2 flex flex-wrap justify-between gap-2 text-xs"><span className="break-words">编制单位：{company?.name} · {data.account_code} {data.account_name} · {data.category_name}</span><span>单位：元</span></div>
          <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600 dark:text-slate-300"><span>科目账面期初：{data.ledger_opening < 0 ? '贷' : '借'} <LedgerAmount value={Math.abs(data.ledger_opening)} /></span><span>科目账面期末：{data.ledger_ending < 0 ? '贷' : '借'} <LedgerAmount value={Math.abs(data.ledger_ending)} /></span></div>
          {view === 'summary' ? <><CounterpartyBalanceTable title={title} rows={pagination.rows} totalRows={filtered} cumulative={cumulative} path={detailPath} /><OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} /></> : <div className="grid min-w-0 gap-3 lg:grid-cols-[13rem_minmax(0,1fr)]"><nav aria-label="往来单位目录" className="min-w-0 border-b border-slate-200 pb-3 lg:border-b-0 lg:border-r lg:pr-3 dark:border-[#26303d]"><h3 className="mb-2 text-sm font-semibold">{mode === 'receivable' ? '客户' : '供应商'}</h3><div className="max-h-80 overflow-y-auto">{filtered.map(row => <Link key={row.auxiliary_item_id} to={detailPath(row.auxiliary_item_id)} aria-current={selectedRow?.auxiliary_item_id === row.auxiliary_item_id ? 'page' : undefined} className={`block break-words rounded-md px-2 py-2 text-xs ${selectedRow?.auxiliary_item_id === row.auxiliary_item_id ? 'bg-[#e9f3f6] font-semibold text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]' : 'hover:bg-slate-50 dark:hover:bg-[#1d2633]'}`}>{row.auxiliary_item_code} {row.auxiliary_item_name}</Link>)}</div></nav><section className="min-w-0"><h3 className="mb-2 break-words text-sm font-semibold">{selectedRow ? `${selectedRow.auxiliary_item_code} ${selectedRow.auxiliary_item_name}` : '请选择往来单位'}</h3>{selectedRow && <LedgerEntryTable title={title} dimensionLabel="会计科目" rows={displayRows} />}</section></div>}
          {filtered.length === 0 && <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">当前筛选没有往来单位。</p>}
        </section>
      </>}
    </section>
  </main>
}
