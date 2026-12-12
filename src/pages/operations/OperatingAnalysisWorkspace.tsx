import { FileBarChart2, RefreshCw, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { AccountingReportExportActions } from '../../components/operations/AccountingReportExportActions'
import { LedgerAmount } from '../../components/operations/LedgerAnalysisTables'
import { buildOperatingPerformance, buildOperatingStatus } from '../../lib/operatingReportWorkflow.js'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type OperatingView = 'status' | 'performance'
type StatusReport = ReturnType<typeof buildOperatingStatus>
type PerformanceReport = ReturnType<typeof buildOperatingPerformance>
const inputClass = 'h-8 max-w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const cell = 'break-words border border-slate-200 px-2.5 py-2 dark:border-[#26303d]'
const heading = 'bg-slate-50/90 text-slate-700 dark:bg-[#18202a] dark:text-slate-200'
function formatted(value: number | null, suffix = '') { return value === null ? '不可计算' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(value) + suffix }

function OperatingAnalysisWorkspace({ view }: { view: OperatingView }) {
  const companyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const periods = usePeriodStore(state => state.periods)
  const currentPeriodId = usePeriodStore(state => state.currentPeriodId)
  const period = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const periodId = period?.id
  const setCurrentPeriod = usePeriodStore(state => state.setCurrentPeriod)
  const getBalanceSheet = usePeriodStore(state => state.getBalanceSheet)
  const getIncomeStatement = usePeriodStore(state => state.getIncomeStatement)
  const [model, setModel] = useState<StatusReport | PerformanceReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState<string | null>(null)
  const [loadedScope, setLoadedScope] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [category, setCategory] = useState('全部')
  const [hideZero, setHideZero] = useState(false)
  const scope = JSON.stringify([companyId, periodId, view])
  const scopeRef = useRef(scope); scopeRef.current = scope
  const requestRef = useRef(0)
  const ready = Boolean(companyId && periodId && !loading && !readError && loadedScope === scope && model)
  const status = ready && view === 'status' ? model as StatusReport : null
  const performance = ready && view === 'performance' ? model as PerformanceReport : null
  const title = view === 'status' ? '经营状况表' : '经营业绩表'
  const periodLabel = period ? String(period.period_year) + '-' + String(period.period_month).padStart(2, '0') : ''
  const sourcePath = view === 'status' ? '/reports/balance-sheet' : '/reports/income-statement'
  const sourceName = view === 'status' ? '资产负债表' : '利润表 / 业务活动表'
  const refresh = useCallback(async () => {
    const request = ++requestRef.current
    const active = () => scopeRef.current === scope && requestRef.current === request
    setLoading(true); setReadError(null); setLoadedScope(null); setModel(null); setWarning(null)
    try {
      if (!companyId || !periodId || !company) return
      if (view === 'status') {
        const result = await getBalanceSheet(periodId)
        if (!active()) return
        if (result.period_id !== periodId || result.accounting_system !== company.accounting_system) throw new Error('报表响应不属于当前账套或账期')
        const next = buildOperatingStatus(result)
        setModel(next)
        if (!result.is_balanced) setWarning('来源资产负债表不平衡，请先核对原表。')
      } else {
        const result = await getIncomeStatement(periodId)
        if (!active()) return
        if (result.period_id !== periodId || result.accounting_system !== company.accounting_system) throw new Error('报表响应不属于当前账套或账期')
        const next = buildOperatingPerformance(result)
        setModel(next)
        if (result.classification_complete === false) setWarning('来源报表分类尚未完成，请先核对原表。')
      }
    } catch (error) { if (active()) setReadError('读取' + title + '失败：' + String(error)) }
    finally { if (active()) { setLoading(false); setLoadedScope(scope) } }
  }, [company, companyId, getBalanceSheet, getIncomeStatement, periodId, scope, title, view])
  useEffect(() => { setCategory('全部'); setNotice(null); void refresh() }, [refresh])
  useEffect(() => () => { requestRef.current += 1 }, [])
  const query = keyword.trim().toLocaleLowerCase()
  const statusRows = useMemo(() => (status?.rows || []).filter(row => (category === '全部' || row.kind === category) && (!query || (row.code + ' ' + row.name).toLocaleLowerCase().includes(query)) && (!hideZero || row.opening !== 0 || row.ending !== 0)), [category, hideZero, query, status])
  const performanceRows = useMemo(() => (performance?.rows || []).filter(row => (!query || (row.code + ' ' + row.name).toLocaleLowerCase().includes(query)) && (!hideZero || row.current !== 0 || row.yearToDate !== 0)), [hideZero, performance, query])
  const exportHeaders = view === 'status' ? ['项目编码', '结构项目', '类别', '年初余额', '期末余额', '较年初变动', '资产占比（%）'] : ['项目编码', '业绩项目', '本期金额', '本年累计', '收入占比（%）', '项目类型']
  const exportRows = view === 'status' ? statusRows.map(row => [row.code, row.name, row.kind, row.opening, row.ending, row.change, row.share ?? '不可计算']) : performanceRows.map(row => [row.code, row.name, row.current, row.yearToDate, row.share ?? '不可计算', row.total ? '汇总' : '明细'])
  const indicators: Array<[string, number | null, string]> = status ? [['资产总额', status.metrics.totalAssets, ''], ['资产负债率', status.metrics.debtRatio, '%'], ['营运资金', status.metrics.workingCapital, ''], ['流动比率', status.metrics.currentRatio, ''], ['较年初增长', status.metrics.assetGrowth, '%']] : performance ? [[performance.labels.revenue, performance.metrics.revenue, ''], [performance.labels.gross, performance.metrics.grossProfit, ''], [performance.labels.gross === '收支结余' ? '收支结余率' : '毛利率', performance.metrics.grossMargin, '%'], [performance.labels.net, performance.metrics.netProfit, ''], ['本年累计' + performance.labels.net, performance.metrics.yearToDateProfit, '']] : []
  return <main className="min-w-0 text-slate-900 dark:text-slate-100">
    <section className="min-w-0 rounded-lg border border-slate-200/90 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]">
        <h1 className="flex items-center gap-2 text-base font-semibold"><FileBarChart2 className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />{title}</h1>
        <div className="flex flex-wrap gap-2"><AccountingReportExportActions sourceResource="reports" title={title} companyName={company?.name} periodLabel={periodLabel} accountingStandard={company?.accounting_system} reportKind="management_statement" exportHeaders={exportHeaders} exportRows={exportRows} onNotice={setNotice} disabled={!ready || Boolean(warning)} /><button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]"><RefreshCw className="h-3.5 w-3.5" />重新取数</button></div>
      </header>
      <nav aria-label="经营分析" className="flex flex-wrap border-b border-slate-200 px-3 text-xs dark:border-[#26303d]">{(['status', 'performance'] as const).map(value => <Link key={value} to={'/reports/operating-' + value} aria-current={view === value ? 'page' : undefined} className={'border-b-2 px-3 py-2.5 transition-colors ' + (view === value ? 'border-[#145369] font-medium text-[#145369] dark:border-[#67c6df] dark:text-[#67c6df]' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100')}>{value === 'status' ? '经营状况表' : '经营业绩表'}</Link>)}</nav>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2.5 text-xs dark:border-[#26303d]">
        <label className="flex items-center gap-2">账期<select aria-label="经营报表账期" value={periodId || ''} onChange={event => setCurrentPeriod(event.target.value)} className={inputClass}>{!periodId && <option value="">请选择</option>}{periods.filter(row => row.company_id === companyId).map(row => <option key={row.id} value={row.id}>{row.period_year}-{String(row.period_month).padStart(2, '0')}</option>)}</select></label>
        {view === 'status' && <select aria-label="经营结构类别" value={category} onChange={event => setCategory(event.target.value)} className={inputClass}>{['全部', '资产', '负债', '权益', '平衡控制', '其他'].map(value => <option key={value} value={value}>{value}</option>)}</select>}
        <label className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-slate-300 bg-white px-2.5 dark:border-[#344254] dark:bg-[#0e131a]"><Search className="h-3.5 w-3.5 shrink-0 text-slate-400" /><input type="search" aria-label="搜索经营报表项目" value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="编码 / 项目关键词" className="min-w-0 bg-transparent outline-none" /></label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={hideZero} onChange={event => setHideZero(event.target.checked)} />隐藏零额项目</label>
        <details className="ml-auto max-w-full"><summary className="cursor-pointer py-2 text-slate-600 dark:text-slate-300">规则与日志</summary><div className="max-w-prose space-y-2 py-2 leading-5 text-slate-500 dark:text-slate-400"><p>{view === 'status' ? '结构项目直接取资产负债表，不重复加总明细与汇总行。变动对比年初数，不冒充本月发生额。' : '业绩项目取当前准则的利润表或业务活动表，保留原项目及本期、本年累计。'} 缺少指标项目或分母不为正数时显示不可计算，不补零。</p><p>本表为内部管理分析。如需修正，请回到凭证或报表公式处理。</p><Link to={sourcePath} className="inline-block py-1 text-[#145369] underline dark:text-[#67c6df]">查看来源报表</Link></div></details>
      </div>
      {notice && <p role="status" className="px-4 py-2 text-xs">{notice}</p>}
      {readError ? <p role="alert" className="p-6 text-sm text-red-700 dark:text-red-300">{readError}</p> : !companyId || !periodId ? <p className="p-6 text-sm">请选择账套和账期。</p> : loading ? <p className="p-6 text-sm">正在读取经营分析...</p> : ready && <>
        {warning && <p role="alert" className="border-b border-amber-200 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:text-amber-200">{warning} 导出已禁用。</p>}
        <dl className="flex flex-wrap gap-x-8 gap-y-3 border-b border-slate-200 px-4 py-3 text-xs dark:border-[#26303d]">{indicators.map(([label, value, suffix]) => <div key={label}><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className={'mt-1 text-base font-semibold tabular-nums ' + (value !== null && value < 0 ? 'text-red-700 dark:text-red-300' : '')}>{formatted(value, suffix)}</dd></div>)}</dl>
        <section className="@container min-w-0 px-4 pb-4">
          <div className="py-4 text-center"><h2 className="text-xl font-semibold">{title}</h2><p className="mt-1 text-sm">{periodLabel}</p></div>
          <div className="mb-3 flex flex-wrap justify-between gap-2 text-xs"><span className="break-words">编制单位：{company?.name} · 来源：{sourceName}</span><span>单位：元</span></div>
          {view === 'status' ? <StatusTable rows={statusRows} /> : <PerformanceTable rows={performanceRows} />}
          {(view === 'status' ? statusRows.length : performanceRows.length) === 0 && <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">当前筛选没有报表项目。</p>}
          <div className="mt-3 text-right text-xs"><Link to={sourcePath} className="text-[#145369] underline dark:text-[#67c6df]">查看来源报表</Link></div>
        </section>
      </>}
    </section>
  </main>
}
function StatusTable({ rows }: { rows: StatusReport['rows'] }) {
  return <><table aria-label="经营状况明细" className="hidden w-full table-fixed border-collapse text-xs @[40rem]:table"><colgroup>{[30, 18, 18, 18, 16].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className={heading}><tr>{['结构项目', '年初余额', '期末余额', '较年初变动', '资产占比'].map(label => <th key={label} scope="col" className={cell + ' font-medium text-left'}>{label}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row.code} className={row.total ? heading + ' font-semibold' : ''}><th scope="row" className={cell + ' text-left font-normal'}><span style={{ paddingInlineStart: Math.min(Math.max(row.level - 1, 0), 3) * 10 }}>{row.name}</span><small className="mt-1 block text-slate-600 dark:text-slate-400">{row.code} · {row.kind}</small></th>{[row.opening, row.ending, row.change].map((value, index) => <td key={index} className={cell + ' text-right'}><LedgerAmount value={value} /></td>)}<td className={cell + ' text-right'}>{formatted(row.share, '%')}</td></tr>)}</tbody></table>
    <div className="divide-y divide-slate-200 @[40rem]:hidden dark:divide-neutral-700">{rows.map(row => <section key={row.code} className="py-3"><h3 className={'break-words text-sm ' + (row.total ? 'font-semibold' : '')}>{row.name}</h3><p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{row.code} · {row.kind}</p><dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{[['年初余额', row.opening], ['期末余额', row.ending], ['较年初变动', row.change], ['资产占比', formatted(row.share, '%')]].map(([label, value]) => <div key={String(label)}><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1">{typeof value === 'number' ? <LedgerAmount value={value} /> : value}</dd></div>)}</dl></section>)}</div></>
}
function PerformanceTable({ rows }: { rows: PerformanceReport['rows'] }) {
  return <><table aria-label="经营业绩明细" className="hidden w-full table-fixed border-collapse text-xs @[40rem]:table"><colgroup>{[38, 22, 22, 18].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className={heading}><tr>{['业绩项目', '本期金额', '本年累计', '收入占比'].map(label => <th key={label} scope="col" className={cell + ' font-medium text-left'}>{label}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row.code} className={row.total ? heading + ' font-semibold' : ''}><th scope="row" className={cell + ' text-left font-normal'}><span style={{ paddingInlineStart: Math.min(Math.max(row.level - 1, 0), 3) * 10 }}>{row.name}</span><small className="mt-1 block text-slate-600 dark:text-slate-400">{row.code}</small></th><td className={cell + ' text-right'}><LedgerAmount value={row.current} /></td><td className={cell + ' text-right'}><LedgerAmount value={row.yearToDate} /></td><td className={cell + ' text-right'}>{formatted(row.share, '%')}</td></tr>)}</tbody></table>
    <div className="divide-y divide-slate-200 @[40rem]:hidden dark:divide-neutral-700">{rows.map(row => <section key={row.code} className="py-3"><h3 className={'break-words text-sm ' + (row.total ? 'font-semibold' : '')}>{row.name}</h3><dl className="mt-2 grid grid-cols-2 gap-3 text-xs"><div><dt className="text-slate-600 dark:text-slate-400">本期金额</dt><dd className="mt-1"><LedgerAmount value={row.current} /></dd></div><div><dt className="text-slate-600 dark:text-slate-400">本年累计</dt><dd className="mt-1"><LedgerAmount value={row.yearToDate} /></dd></div><div><dt className="text-slate-600 dark:text-slate-400">收入占比</dt><dd className="mt-1">{formatted(row.share, '%')}</dd></div></dl></section>)}</div></>
}
export function OperatingStatusWorkspace() { return <OperatingAnalysisWorkspace view="status" /> }
export function OperatingPerformanceWorkspace() { return <OperatingAnalysisWorkspace view="performance" /> }
