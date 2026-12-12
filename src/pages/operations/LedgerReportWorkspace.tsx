import { BookOpenCheck, Filter, RefreshCw, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AccountingReportExportActions } from '../../components/operations/AccountingReportExportActions'
import { GeneralLedgerTable } from '../../components/operations/GeneralLedgerTable'
import { AccountSummaryTable, MultiColumnTable, TrialBalanceTable } from '../../components/operations/LedgerAnalysisTables'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { accountingStandardLabels } from '../../lib/constants'
import type { AccountingHeaderGroup } from '../../lib/accountingReportExport'
import {
  accountSummaryRows, aggregateGeneralLedgers, aggregateLedgerBalances, balanceExportTable,
  defaultLedgerFilters, filterLedgerBalances, generalLedgerExportRows, generalLedgerGroups,
  generalLedgerHeaders, ledgerDetailTotals, ledgerPeriodRange, ledgerSum, multiColumnAnalysis,
  type LedgerFilters,
} from '../../lib/ledgerPresentation'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { isTauri } from '../../lib/tauri'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore, type AccountingPeriod, type GeneralLedgerItem, type TrialBalanceResult } from '../../stores/periodStore'

type LedgerView = 'overview' | 'trialBalance' | 'accountSummary' | 'generalLedger' | 'multiColumn'
type LedgerQuery = { from: string; to: string; filters: LedgerFilters }
type PeriodFrame = { period: AccountingPeriod; trial: TrialBalanceResult; general: GeneralLedgerItem[] }
const pages = [
  ['trialBalance', 'trial-balance', '科目余额表'], ['accountSummary', 'account-summary', '科目汇总表'],
  ['generalLedger', 'general-ledger', '总账'], ['subsidiary', 'subsidiary-ledger', '明细账'],
  ['auxiliaryLedger', 'auxiliary-ledger', '辅助核算账'], ['auxiliaryBalance', 'auxiliary-balance', '辅助余额表'],
  ['multiColumn', 'multi-column-ledger', '多栏账'],
] as const
const periodName = (period?: Pick<AccountingPeriod, 'period_year' | 'period_month'>) => period ? `${period.period_year}-${String(period.period_month).padStart(2, '0')}` : ''
const inputClass = 'h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const buttonClass = 'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]'

function LedgerReportWorkspace({ view }: { view: LedgerView }) {
  const [searchParams] = useSearchParams()
  const companyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(item => item.id === state.selectedCompanyId))
  const periods = usePeriodStore(state => state.periods)
  const currentPeriodId = usePeriodStore(state => state.currentPeriodId)
  const fetchTrialBalance = usePeriodStore(state => state.fetchTrialBalance)
  const getGeneralLedger = usePeriodStore(state => state.getGeneralLedger)
  const initialQuery = (): LedgerQuery => ({ from: currentPeriodId || '', to: currentPeriodId || '', filters: { ...defaultLedgerFilters, fromCode: searchParams.get('account') || '', toCode: searchParams.get('account') || '' } })
  const [draft, setDraft] = useState(initialQuery)
  const [query, setQuery] = useState(initialQuery)
  const [frames, setFrames] = useState<PeriodFrame[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [queryOpen, setQueryOpen] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [showCumulative, setShowCumulative] = useState(true)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [rootCode, setRootCode] = useState('')
  const [direction, setDirection] = useState<'debit' | 'credit'>('debit')
  const [multiColumns, setMultiColumns] = useState<Record<string, string[]>>({})
  const requestVersion = useRef(0)
  const isBalance = view === 'overview' || view === 'trialBalance'
  const title = pages.find(item => item[0] === view)?.[2] || '账簿总览'
  const companyPeriods = useMemo(() => periods.filter(period => period.company_id === companyId).sort((a, b) => a.period_year - b.period_year || a.period_month - b.period_month), [companyId, periods])

  const refresh = useCallback(async () => {
    const request = ++requestVersion.current
    setLoading(true); setNotice(null); setFrames([])
    try {
      if (!companyId || !query.from || !query.to) return
      const scope = ledgerPeriodRange(periods, companyId, query.from, query.to)
      filterLedgerBalances([], query.filters)
      if (!isTauri) throw new Error('浏览器预览不生成伪造账簿数据。请在桌面应用中读取实际账套。')
      const loadPeriod = async (periodId: string) => {
        const [trial, general] = await Promise.all([fetchTrialBalance(periodId), isBalance ? Promise.resolve([] as GeneralLedgerItem[]) : getGeneralLedger(periodId)])
        return { period: scope.find(period => period.id === periodId)!, trial, general }
      }
      const next: PeriodFrame[] = []
      // Bound concurrent native queries when reviewing long historical ranges.
      for (let index = 0; index < scope.length; index += 4) {
        next.push(...await Promise.all(scope.slice(index, index + 4).map(period => loadPeriod(period.id))))
        if (request !== requestVersion.current) return
      }
      setFrames(next)
    } catch (error) {
      if (request === requestVersion.current) setNotice(`读取账簿失败：${String(error)}`)
    } finally {
      if (request === requestVersion.current) setLoading(false)
    }
  }, [companyId, fetchTrialBalance, getGeneralLedger, isBalance, periods, query])
  useEffect(() => { void refresh(); return () => { requestVersion.current += 1 } }, [refresh])

  const balances = useMemo(() => frames.length ? aggregateLedgerBalances(frames.map(frame => frame.trial)) : null, [frames])
  const filteredBalances = useMemo(() => filterLedgerBalances(balances?.items || [], { ...query.filters, keyword: isBalance ? keyword : '' }), [balances, isBalance, keyword, query.filters])
  const eligibleCodes = useMemo(() => new Set(filteredBalances.map(item => item.account_code)), [filteredBalances])
  const general = useMemo(() => aggregateGeneralLedgers(frames.map(frame => frame.general)).filter(item => eligibleCodes.has(item.account_code)), [eligibleCodes, frames])
  const matches = (item: GeneralLedgerItem) => `${item.account_code} ${item.account_name} ${item.entries.map(entry => `${entry.voucher_number} ${entry.summary}`).join(' ')}`.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase())
  const summary = accountSummaryRows(general.filter(matches))
  const summaryTotals: [number, number] = [ledgerSum(summary.map(row => Number(row.values[2]))), ledgerSum(summary.map(row => Number(row.values[3])))]
  const groups = useMemo(() => frames.flatMap(frame => generalLedgerGroups(frame.general.filter(item => eligibleCodes.has(item.account_code) && matches(item)), frame.trial, periodName(frame.period))), [eligibleCodes, frames, keyword])
  const accountOptions = isBalance
    ? (balances?.items || []).map(item => ({ code: item.account_code, name: item.account_name }))
    : aggregateGeneralLedgers(frames.map(frame => frame.general)).map(item => ({ code: item.account_code, name: item.account_name }))
  const root = general.find(item => item.account_code === rootCode)
  useEffect(() => { if (!general.some(item => item.account_code === rootCode)) setRootCode(general[0]?.account_code || '') }, [general, rootCode])
  const availableColumns = multiColumnAnalysis(root, direction, []).subjects
  const selectedColumns = multiColumns[rootCode] || availableColumns.slice(0, 3).map(item => item.code)
  const analysis = multiColumnAnalysis(root ? { ...root, entries: root.entries.filter(entry => `${entry.voucher_number} ${entry.summary} ${entry.source_account_code} ${entry.source_account_name}`.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase())) } : undefined, direction, selectedColumns)
  const rowCount = isBalance ? filteredBalances.length : view === 'generalLedger' ? groups.length : view === 'multiColumn' ? analysis.rows.length : summary.length
  const pagination = paginateOperationalRows(Array.from({ length: rowCount }, (_, index) => index), page, pageSize)
  const paged = <T,>(items: T[]) => items.slice((pagination.page - 1) * pagination.pageSize, pagination.page * pagination.pageSize)
  const rangeLabel = frames.length ? [periodName(frames[0].period), ...(frames.length > 1 ? [periodName(frames[frames.length - 1].period)] : [])].join(' 至 ') : '未取数'
  const exportTable = useMemo<{ headers: string[]; rows: Array<Array<string | number>>; headerGroups?: AccountingHeaderGroup[] }>(() => {
    if (isBalance) return balanceExportTable(filteredBalances, showCumulative)
    if (view === 'generalLedger') return { headers: generalLedgerHeaders, rows: generalLedgerExportRows(groups) }
    if (view === 'multiColumn') return { headers: ['日期', '凭证字号', '摘要', ...analysis.columns.map(item => `${item.code === '__other' ? '' : `${item.code} `}${item.name}`), '借方合计', '贷方合计'], rows: [...analysis.rows.map(row => [row.date, row.voucher, row.summary, ...row.amounts, row.debit, row.credit]), ['', '', '合计', ...analysis.totals]] }
    return { headers: ['科目编码', '科目名称', '借方金额', '贷方金额'], rows: [...summary.map(row => row.values), ['', '合计', ...summaryTotals]] }
  }, [analysis, filteredBalances, groups, isBalance, showCumulative, summary, summaryTotals, view])
  const changeFilter = <K extends keyof LedgerFilters,>(key: K, value: LedgerFilters[K]) => setDraft(current => ({ ...current, filters: { ...current.filters, [key]: value } }))

  return <main className="min-w-0 text-slate-900 dark:text-slate-100">
    <section className="min-w-0 rounded-lg border border-slate-200/90 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]" data-operational-export-root>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]">
        <h1 className="flex items-center gap-2 text-base font-semibold"><BookOpenCheck className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />{title}</h1>
        <div className="flex flex-wrap gap-2">
          <AccountingReportExportActions sourceResource="ledger" title={title} companyName={company?.name} periodLabel={rangeLabel} accountingStandard={accountingStandardLabels[company?.accounting_system || '']} reportKind="ledger" exportHeaders={exportTable.headers} exportRows={exportTable.rows} headerGroups={exportTable.headerGroups} disabled={loading || frames.length === 0} onNotice={setNotice} />
          <button type="button" onClick={() => void refresh()} disabled={loading} className={buttonClass}><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />重新取数</button>
        </div>
      </header>
      <nav aria-label="账簿" className="flex flex-wrap border-b border-slate-200 px-3 text-xs dark:border-[#26303d]">{pages.map(([key, path, label]) => <Link key={key} to={`/reports/${path}`} aria-current={view === key ? 'page' : undefined} className={`border-b-2 px-3 py-2.5 transition-colors ${view === key ? 'border-[#145369] font-medium text-[#145369] dark:border-[#67c6df] dark:text-[#67c6df]' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'}`}>{label}</Link>)}</nav>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]">
        <button type="button" aria-expanded={queryOpen} aria-controls="ledger-query" onClick={() => setQueryOpen(open => !open)} className={buttonClass}><Filter className="h-3.5 w-3.5" />{queryOpen ? '隐藏查询条件' : '显示查询条件'}</button>
        <span>{rangeLabel}</span>
        {isBalance && <label className="flex items-center gap-1.5"><input type="checkbox" checked={showCumulative} onChange={event => setShowCumulative(event.target.checked)} />显示本年累计</label>}
        <label className="ml-auto flex h-8 w-64 max-w-full items-center gap-2 rounded-md border border-slate-300 bg-white px-2.5 dark:border-[#344254] dark:bg-[#0e131a]"><Search className="h-3.5 w-3.5 shrink-0 text-slate-400" /><input aria-label="搜索账簿科目或摘要" type="search" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} placeholder={isBalance ? '科目编码 / 名称' : '科目 / 凭证 / 摘要'} className="min-w-0 flex-1 bg-transparent outline-none" /></label>
      </div>
      {queryOpen && <form id="ledger-query" aria-label="账簿查询条件" onSubmit={event => {
        event.preventDefault()
        try { ledgerPeriodRange(periods, companyId, draft.from, draft.to); filterLedgerBalances([], draft.filters); setLoading(true); setQuery({ ...draft, filters: { ...draft.filters } }); setPage(1) }
        catch (error) { setNotice(String(error)) }
      }} className="border-b border-slate-200 bg-slate-50/70 p-4 dark:border-[#26303d] dark:bg-[#19212b]">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          {(['from', 'to'] as const).map(key => <label key={key} className="min-w-0 text-xs"><span>{key === 'from' ? '起始账期' : '截止账期'}</span><select aria-label={key === 'from' ? '起始账期' : '截止账期'} value={draft[key]} onChange={event => setDraft(current => ({ ...current, [key]: event.target.value }))} className={`${inputClass} mt-1`}><option value="">请选择</option>{companyPeriods.map(period => <option key={period.id} value={period.id}>{periodName(period)}</option>)}</select></label>)}
          {(['fromCode', 'toCode'] as const).map(key => <label key={key} className="min-w-0 text-xs"><span>{key === 'fromCode' ? '起始科目' : '截止科目'}</span><VoucherAccountCombobox value={draft.filters[key]} options={accountOptions} label={key === 'fromCode' ? '起始科目' : '截止科目'} compact onChange={value => changeFilter(key, value)} /></label>)}
          {isBalance && (['minLevel', 'maxLevel'] as const).map(key => <label key={key} className="min-w-0 text-xs"><span>{key === 'minLevel' ? '起始级次' : '截止级次'}</span><select value={draft.filters[key]} onChange={event => changeFilter(key, Number(event.target.value))} className={`${inputClass} mt-1`}>{[...Array.from({ length: 10 }, (_, i) => i + 1), 99].map(level => <option key={level} value={level}>{level === 99 ? '不限' : level}</option>)}</select></label>)}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
          {([['hideZero', '余额为0不显示'], ['hideInactive', '无发生额不显示'], ['detailOnly', '仅末级科目']] as const).filter(([key]) => isBalance || key !== 'detailOnly').map(([key, label]) => <label key={key} className="flex items-center gap-1.5"><input type="checkbox" checked={draft.filters[key]} onChange={event => changeFilter(key, event.target.checked)} />{label}</label>)}
          <button type="submit" className="ml-auto inline-flex h-8 items-center justify-center rounded-md bg-[#145369] px-3.5 text-xs font-medium text-white hover:bg-[#0f4052]">查询</button>
          <button type="button" onClick={() => { const next = initialQuery(); setDraft(next); setQuery(next); setPage(1); setKeyword('') }} className={buttonClass}>重置</button>
        </div>
      </form>}
      <details className="border-b border-slate-200 px-4 py-2 text-xs text-slate-500 dark:border-[#26303d] dark:text-slate-400"><summary className="cursor-pointer">规则与日志</summary><div className="space-y-1 py-2 leading-5"><p>账簿页仅查询当前账套与账期；取数和筛选不会修改凭证或账期状态。</p><p>区间发生额按月累计，期初取首月、期末及本年累计取末月。合计仅汇总末级科目，不重复累加父级。</p><p>多栏账按实际来源科目分析，未选列的来源并入其他科目。借方分析与贷方分析分别保留原方向和红字金额。</p></div></details>
      {notice && <p role="status" className="border-b border-amber-200 px-4 py-2 text-xs text-amber-800 dark:border-[#26303d] dark:text-amber-300">{notice}</p>}
      {view === 'multiColumn' && <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3 text-xs dark:border-[#26303d]">
        <label className="w-72 max-w-full"><span>分析科目</span><VoucherAccountCombobox value={rootCode} options={general.map(item => ({ code: item.account_code, name: item.account_name }))} label="多栏账分析科目" compact onChange={code => { setRootCode(code); setPage(1) }} /></label>
        <div role="group" aria-label="分析方向" className="flex rounded-md border border-slate-300 p-0.5 dark:border-[#2d3a4b]">{(['debit', 'credit'] as const).map(value => <button key={value} type="button" aria-pressed={direction === value} onClick={() => setDirection(value)} className={`h-7 rounded px-3 ${direction === value ? 'bg-[#145369] text-white' : ''}`}>{value === 'debit' ? '借方分析' : '贷方分析'}</button>)}</div>
        <details className="max-w-full"><summary className="cursor-pointer">分析列 {selectedColumns.length}</summary><div className="mt-2 flex max-h-48 flex-wrap gap-3 overflow-y-auto">{availableColumns.map(item => <label key={item.code} className="flex items-start gap-1.5"><input type="checkbox" checked={selectedColumns.includes(item.code)} disabled={!selectedColumns.includes(item.code) && selectedColumns.length >= 4} onChange={event => { setMultiColumns(current => ({ ...current, [rootCode]: event.target.checked ? [...selectedColumns, item.code] : selectedColumns.filter(code => code !== item.code) })); setPage(1) }} />{item.code} {item.name}</label>)}</div></details>
      </div>}
      {loading ? <p role="status" className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">正在读取账簿...</p> : <section className="min-w-0 p-3">
        <h2 className="mb-1 text-center text-lg font-semibold">{title}{view === 'multiColumn' && root ? ` · ${root.account_name}` : ''}</h2>
        <div className="mb-3 flex flex-wrap justify-between gap-2 text-xs"><span className="break-words">{company?.name || '未选择账套'} · {rangeLabel}</span><span>单位：元</span></div>
        {frames.length > 0 && (isBalance ? <TrialBalanceTable rows={paged(filteredBalances)} totals={filteredBalances.some(item => item.is_detail) ? ledgerDetailTotals(filteredBalances) : null} showCumulative={showCumulative} /> : view === 'generalLedger' ? <GeneralLedgerTable groups={paged(groups)} /> : view === 'multiColumn' ? <MultiColumnTable analysis={{ ...analysis, rows: paged(analysis.rows) }} /> : <AccountSummaryTable rows={paged(summary)} totals={summaryTotals} />)}
        {!rowCount && <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">{frames.length ? '当前筛选范围没有账簿记录' : '请选择账套与有效账期后读取账簿'}</p>}
        <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />
      </section>}
    </section>
  </main>
}

export function LedgerOverviewWorkspace() { return <LedgerReportWorkspace view="overview" /> }
export function TrialBalanceWorkspace() { return <LedgerReportWorkspace view="trialBalance" /> }
export function AccountSummaryWorkspace() { return <LedgerReportWorkspace view="accountSummary" /> }
export function GeneralLedgerWorkspace() { return <LedgerReportWorkspace view="generalLedger" /> }
export function MultiColumnLedgerWorkspace() { return <LedgerReportWorkspace view="multiColumn" /> }
