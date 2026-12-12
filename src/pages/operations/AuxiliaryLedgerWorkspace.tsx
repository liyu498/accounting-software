import { BookOpenText, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AccountingReportExportActions } from '../../components/operations/AccountingReportExportActions'
import { AuxiliaryBalanceTable } from '../../components/operations/AuxiliaryBalanceTable'
import { LedgerEntryTable, type LedgerDisplayRow } from '../../components/operations/LedgerEntryTable'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { auxiliaryBalanceExport, auxiliaryLedgerExport, auxiliaryLedgerHeaders } from '../../lib/auxiliaryLedgerPresentation'
import { accountingStandardLabels } from '../../lib/constants'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useAuxiliaryStore, type AuxiliaryBalanceRow, type AuxiliaryCategory, type AuxiliaryItem, type AuxiliaryLedgerRow, type AuxiliaryOpeningIssue } from '../../stores/auxiliaryStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore, type TrialBalanceItem } from '../../stores/periodStore'

const input = 'h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const button = 'inline-flex h-8 items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]'
type Query = { account: string; start: string; end: string }
export function AuxiliaryWorkspace({ view }: { view: 'ledger' | 'balance' }) {
  const [params] = useSearchParams()
  const requestedItem = params.get('item') || ''
  const requestedAccount = params.get('account') || ''
  const companyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(item => item.id === state.selectedCompanyId))
  const periodId = usePeriodStore(state => state.currentPeriodId)
  const period = usePeriodStore(state => state.periods.find(item => item.id === state.currentPeriodId))
  const fetchTrialBalance = usePeriodStore(state => state.fetchTrialBalance)
  const fetchAuxiliaryLedger = useAuxiliaryStore(state => state.fetchAuxiliaryLedger)
  const fetchAuxiliaryBalance = useAuxiliaryStore(state => state.fetchAuxiliaryBalance)
  const [scope, setScope] = useState<{ categories: AuxiliaryCategory[]; items: AuxiliaryItem[]; accounts: TrialBalanceItem[]; company: string } | null>(null)
  const [categoryId, setCategoryId] = useState('')
  const [itemId, setItemId] = useState('')
  const [balance, setBalance] = useState<AuxiliaryBalanceRow[] | null>(null)
  const [entries, setEntries] = useState<AuxiliaryLedgerRow[] | null>(null)
  const [issues, setIssues] = useState<AuxiliaryOpeningIssue[]>([])
  const [draft, setDraft] = useState<Query>({ account: requestedAccount, start: '', end: '' })
  const [query, setQuery] = useState(draft)
  const [showQuery, setShowQuery] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [directoryKeyword, setDirectoryKeyword] = useState('')
  const [hideZero, setHideZero] = useState(false)
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const request = useRef(0)
  const title = view === 'balance' ? '辅助余额表' : '辅助核算账'
  const periodLabel = period ? `${period.period_year}-${String(period.period_month).padStart(2, '0')}` : ''
  useEffect(() => {
    let cancelled = false
    setScope(null); setNotice(''); setCategoryId(''); setItemId(''); setBalance(null); setEntries(null); setIssues([])
    setDraft({ account: requestedAccount, start: '', end: '' }); setQuery({ account: requestedAccount, start: '', end: '' })
    if (!isTauri || !companyId || !periodId) return
    Promise.all([invoke<AuxiliaryCategory[]>('get_auxiliary_categories', { companyId }), invoke<AuxiliaryItem[]>('get_all_auxiliary_items', { companyId }), fetchTrialBalance(periodId)]).then(([categories, items, trial]) => {
      if (cancelled) return
      setScope({ categories, items, accounts: trial.items.filter(item => item.is_detail), company: companyId })
      const requested = items.find(item => item.id === requestedItem)
      const firstCategory = requested?.category_id || categories[0]?.id || ''
      setCategoryId(firstCategory)
      setItemId(requested?.id || items.find(item => item.category_id === firstCategory)?.id || '')
    }).catch(error => { if (!cancelled) setNotice(`读取辅助目录失败：${String(error)}`) })
    return () => { cancelled = true }
  }, [companyId, periodId, fetchTrialBalance, requestedItem, requestedAccount])
  const categories = scope?.company === companyId ? scope.categories : []
  const items = scope?.company === companyId ? scope.items.filter(item => item.category_id === categoryId) : []
  const selectedItemId = items.some(item => item.id === itemId) ? itemId : ''
  const selectedCategoryId = categories.some(item => item.id === categoryId) ? categoryId : ''
  const selectedCompanyId = companyId
  useEffect(() => {
    const version = ++request.current
    setBalance(null); setEntries(null); setIssues([]); setLoading(false)
    if (!isTauri || !selectedCompanyId || !periodId || !selectedCategoryId || (view === 'ledger' && !selectedItemId)) return
    setLoading(true)
    const load = async () => {
      if (view === 'balance') {
        const report = await fetchAuxiliaryBalance(selectedCategoryId, periodId, selectedCompanyId)
        if (request.current !== version) return
        setBalance(report.rows); setIssues(report.opening_issues)
      } else {
        const report = await fetchAuxiliaryLedger({ auxiliary_item_id: selectedItemId, company_id: selectedCompanyId, period_id: periodId, account_code: query.account || undefined, start_date: query.start || undefined, end_date: query.end || undefined })
        if (request.current !== version) return
        setEntries(report.rows); setIssues(report.opening_issues)
      }
      setNotice('')
    }
    void load().catch(error => { if (request.current === version) setNotice(`读取${title}失败：${String(error)}`) }).finally(() => { if (request.current === version) setLoading(false) })
    return () => { request.current += 1 }
  }, [selectedCompanyId, periodId, selectedCategoryId, selectedItemId, view, query, revision, fetchAuxiliaryBalance, fetchAuxiliaryLedger, title])
  const filteredBalance = useMemo(() => (balance || []).filter(row => (!query.account || row.account_code === query.account) && `${row.auxiliary_item_code} ${row.auxiliary_item_name} ${row.account_code} ${row.account_name}`.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase()) && (!hideZero || row.ending_debit === null || row.ending_credit === null || row.ending_debit !== row.ending_credit)), [balance, query.account, keyword, hideZero])
  const filteredEntries = useMemo(() => (entries || []).filter(row => row.row_kind !== 'entry' || `${row.date} ${row.voucher_number} ${row.summary} ${row.account_code} ${row.account_name}`.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase())), [entries, keyword])
  const paged = paginateOperationalRows(filteredEntries, page, pageSize)
  const display: LedgerDisplayRow[] = paged.rows.map((row, index) => ({ id: row.entry_id || `${row.row_kind}-${index}`, date: row.date, voucherId: row.voucher_id, voucher: row.voucher_number, summary: row.summary, dimension: `${row.account_code} ${row.account_name}`.trim(), debit: row.row_kind === 'opening' ? null : row.debit, credit: row.row_kind === 'opening' ? null : row.credit, direction: row.balance_direction, balance: row.balance, summaryRow: row.row_kind !== 'entry' }))
  const exported = view === 'balance' ? auxiliaryBalanceExport(filteredBalance) : { headers: auxiliaryLedgerHeaders, rows: auxiliaryLedgerExport(filteredEntries), headerGroups: undefined }
  const visibleItems = items.filter(item => `${item.code} ${item.name}`.toLocaleLowerCase().includes(directoryKeyword.trim().toLocaleLowerCase()))
  const currentItem = items.find(item => item.id === selectedItemId)
  return <main className="min-w-0 text-slate-900 dark:text-slate-100"><section data-operational-export-root className="min-w-0 rounded-lg border border-slate-200/90 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]"><h1 className="flex items-center gap-2 text-base font-semibold"><BookOpenText className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />{title}</h1><div className="flex flex-wrap gap-2"><AccountingReportExportActions sourceResource="ledger" title={title} companyName={company?.name} periodLabel={periodLabel} accountingStandard={accountingStandardLabels[company?.accounting_system || '']} reportKind="ledger" exportHeaders={exported.headers} exportRows={exported.rows} headerGroups={exported.headerGroups} disabled={loading || (balance === null && entries === null) || issues.length > 0} onNotice={setNotice} /><button type="button" onClick={() => setRevision(value => value + 1)} disabled={loading} className={button}><RefreshCw className="h-3.5 w-3.5" />重新取数</button></div></header>
    <nav aria-label="辅助账视图" className="flex flex-wrap gap-4 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]"><Link to="/reports/auxiliary-balance" aria-current={view === 'balance' ? 'page' : undefined} className="text-[#145369] hover:underline dark:text-[#67c6df]">辅助余额表</Link><Link to="/reports/auxiliary-ledger" aria-current={view === 'ledger' ? 'page' : undefined} className="text-[#145369] hover:underline dark:text-[#67c6df]">辅助核算账</Link><Link to="/settings/initial-balances" className="ml-auto text-[#145369] hover:underline dark:text-[#67c6df]">期初余额</Link></nav>
    <details className="border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]"><summary className="cursor-pointer text-slate-500 dark:text-slate-400">规则与日志</summary><p className="pt-2 leading-5">期初来自首个账期的辅助分配和此前已审核分录，本年累计仅计所选年度。红字保留原借贷方向和负数，已删除及未审核凭证不计入。摘要筛选不改变原账簿余额及合计。辅助期初未分配完整时余额标记待分配，暂停导出。</p></details>
    {notice && <p role="status" className="break-words border-b border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-[#19212b] dark:text-amber-200">{notice}</p>}
    {issues.length > 0 && <section aria-label="辅助期初核对" className="border-b border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-[#19212b] dark:text-amber-200"><h2 className="font-semibold">辅助期初尚未分配完整</h2><ul className="mt-1 space-y-1">{issues.map(issue => <li key={`${issue.account_code}-${issue.category_id}`} className="break-words">{issue.account_code} {issue.account_name} · {issue.category_name}：科目净额 {issue.ledger_opening.toFixed(2)}，已分配 {issue.allocated_opening.toFixed(2)}</li>)}</ul></section>}
    <nav aria-label="辅助类别" className="flex flex-wrap gap-1 border-b border-slate-200 px-4 py-2 dark:border-[#26303d]">{categories.map(category => <button key={category.id} type="button" aria-pressed={selectedCategoryId === category.id} onClick={() => { setCategoryId(category.id); setItemId(scope?.items.find(item => item.category_id === category.id)?.id || ''); setPage(1); setKeyword('') }} className={`${button} ${selectedCategoryId === category.id ? 'border-[#145369] bg-[#e9f3f6] font-medium text-[#145369] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]' : ''}`}>{category.name}</button>)}</nav>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]"><p className="min-w-0 break-words text-xs text-slate-500 dark:text-slate-400">{company?.name || '未选择账套'} · {periodLabel} · 单位：元{view === 'ledger' && currentItem ? ` · ${currentItem.code} ${currentItem.name}` : ''}</p><button type="button" aria-expanded={showQuery} onClick={() => setShowQuery(value => !value)} className={button}><Search className="h-3.5 w-3.5" />{showQuery ? '收起查询条件' : '显示查询条件'}</button></div>
    {showQuery && <form aria-label="辅助账查询条件" onSubmit={event => { event.preventDefault(); setQuery(draft); setPage(1) }} className="grid min-w-0 gap-3 border-b border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2 lg:grid-cols-4 dark:border-[#26303d] dark:bg-[#19212b]"><div className="min-w-0 text-xs"><span>会计科目</span><VoucherAccountCombobox compact label="辅助账会计科目" value={draft.account} options={(scope?.accounts || []).map(item => ({ code: item.account_code, name: item.account_name }))} onChange={account => setDraft(value => ({ ...value, account }))} /></div>{view === 'ledger' && <><label className="min-w-0 text-xs">起始日期<input type="date" aria-label="辅助账起始日期" value={draft.start} min={period?.start_date} max={period?.end_date} onChange={event => setDraft(value => ({ ...value, start: event.target.value }))} className={`mt-1 ${input}`} /></label><label className="min-w-0 text-xs">截止日期<input type="date" aria-label="辅助账截止日期" value={draft.end} min={draft.start || period?.start_date} max={period?.end_date} onChange={event => setDraft(value => ({ ...value, end: event.target.value }))} className={`mt-1 ${input}`} /></label></>}<div className="flex items-end gap-2"><button type="submit" className="h-8 rounded-md bg-[#145369] px-4 text-xs font-medium text-white hover:bg-[#0f4052]">查询</button><button type="button" className={button} onClick={() => { const reset = { account: '', start: '', end: '' }; setDraft(reset); setQuery(reset); setPage(1) }}>重置</button></div></form>}
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"><input type="search" aria-label="搜索辅助账明细" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} placeholder={view === 'balance' ? '项目 / 科目关键词' : '日期 / 凭证 / 摘要'} className={`${input} sm:w-72`} />{view === 'balance' && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={hideZero} onChange={event => setHideZero(event.target.checked)} />余额为零不显示</label>}</div>
    <div className={view === 'ledger' ? 'grid min-w-0 xl:grid-cols-[minmax(0,1fr)_14rem]' : 'min-w-0'}>
      {view === 'ledger' && <nav aria-label="辅助项目目录" className="order-first min-w-0 border-b border-slate-200 p-3 dark:border-[#26303d] xl:order-last xl:border-b-0 xl:border-l"><h2 className="text-xs font-semibold">辅助项目</h2><input type="search" aria-label="搜索辅助项目" value={directoryKeyword} onChange={event => setDirectoryKeyword(event.target.value)} placeholder="项目编码 / 名称" className={`mt-2 ${input}`} /><div className="mt-2 flex max-h-40 flex-wrap gap-1 overflow-y-auto xl:max-h-[65vh] xl:flex-col xl:flex-nowrap">{visibleItems.map(item => <button key={item.id} type="button" aria-current={selectedItemId === item.id ? 'true' : undefined} onClick={() => { setItemId(item.id); setPage(1) }} className={`min-h-8 min-w-0 shrink-0 break-words rounded-md px-2 py-1.5 text-left text-xs xl:w-full ${selectedItemId === item.id ? 'bg-[#e9f3f6] font-medium text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]' : 'hover:bg-slate-50 dark:hover:bg-[#1d2633]'}`}>{item.code} {item.name}{!item.is_enabled ? '（停用）' : ''}</button>)}</div>{!visibleItems.length && <p className="py-4 text-xs text-slate-500 dark:text-slate-400">无匹配项目</p>}</nav>}
      <div className="min-w-0 p-3">{loading ? <p role="status" className="py-10 text-center text-sm">正在读取辅助账...</p> : view === 'balance' && filteredBalance.length ? <AuxiliaryBalanceTable rows={filteredBalance} /> : view === 'ledger' && entries ? <><LedgerEntryTable title="辅助核算账" dimensionLabel="会计科目" rows={display} /><OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} /></> : <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">{isTauri ? '当前范围没有辅助账记录。' : '浏览器预览不生成伪造账簿数据，请在桌面应用读取。'}</p>}</div>
    </div>
  </section></main>
}
