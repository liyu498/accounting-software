import { BookOpenText, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AccountingReportExportActions } from '../../components/operations/AccountingReportExportActions'
import { LedgerEntryTable, type LedgerDisplayRow } from '../../components/operations/LedgerEntryTable'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { accountingStandardLabels } from '../../lib/constants'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import type { AccountCode } from '../../stores/accountStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore, type SubsidiaryLedgerItem } from '../../stores/periodStore'
import { AuxiliaryWorkspace } from './AuxiliaryLedgerWorkspace'

export function SubsidiaryLedgerWorkspace() {
  const [params, setParams] = useSearchParams()
  const requestedAccount = params.get('account') || ''
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(item => item.id === state.selectedCompanyId))
  const periodId = usePeriodStore(state => state.currentPeriodId)
  const period = usePeriodStore(state => state.periods.find(item => item.id === state.currentPeriodId))
  const getSubsidiaryLedger = usePeriodStore(state => state.getSubsidiaryLedger)
  const [accounts, setAccounts] = useState<AccountCode[]>([])
  const [directoryLoading, setDirectoryLoading] = useState(false)
  const [selectedAccountCode, setSelectedAccountCode] = useState(requestedAccount)
  const [directoryKeyword, setDirectoryKeyword] = useState('')
  const [keyword, setKeyword] = useState('')
  const [rows, setRows] = useState<SubsidiaryLedgerItem[]>([])
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const request = useRef(0)
  const periodLabel = period ? `${period.period_year}-${String(period.period_month).padStart(2, '0')}` : ''
  useEffect(() => {
    let cancelled = false
    setAccounts([])
    setDirectoryLoading(false)
    setNotice('')
    if (!selectedCompanyId || !periodId || !isTauri) return
    setDirectoryLoading(true)
    invoke<AccountCode[]>('get_account_codes', { companyId: selectedCompanyId }).then(result => { if (!cancelled) setAccounts(result) }).catch(error => { if (!cancelled) setNotice(`读取科目目录失败：${String(error)}`) }).finally(() => { if (!cancelled) setDirectoryLoading(false) })
    return () => { cancelled = true }
  }, [selectedCompanyId, periodId, revision])
  useEffect(() => {
    if (!accounts.length) { setSelectedAccountCode(''); return }
    if (requestedAccount && !accounts.some(item => item.code === requestedAccount)) {
      setSelectedAccountCode(''); setNotice('请求的科目不存在或不属于当前账套，请重新选择。'); return
    }
    setSelectedAccountCode(current => requestedAccount || (accounts.some(item => item.code === current) ? current : accounts[0].code))
  }, [accounts, requestedAccount])
  useEffect(() => {
    const version = ++request.current
    setRows([])
    setLoading(false)
    if (!selectedCompanyId || !periodId || !accounts.some(item => item.code === selectedAccountCode) || !isTauri) return
    setLoading(true)
    getSubsidiaryLedger(periodId, selectedAccountCode).then(result => { if (version === request.current) { setRows(result); setNotice('') } }).catch(error => { if (version === request.current) setNotice(`读取明细账失败：${String(error)}`) }).finally(() => { if (version === request.current) setLoading(false) })
    return () => { request.current += 1 }
  }, [selectedCompanyId, periodId, selectedAccountCode, getSubsidiaryLedger, accounts, revision])
  const directory = accounts.filter(item => `${item.code} ${item.name}`.toLocaleLowerCase().includes(directoryKeyword.trim().toLocaleLowerCase()))
  const selected = accounts.find(item => item.code === selectedAccountCode)
  const dimensionLabel = selected && !selected.is_detail ? '本方科目' : '对方科目'
  const dimension = (row: SubsidiaryLedgerItem) => selected && !selected.is_detail ? row.voucher_id ? `${row.account_code} ${row.account_name}` : '' : row.opposite_account
  const filtered = rows.filter(row => `${row.voucher_date} ${row.voucher_number} ${row.summary} ${row.opposite_account} ${row.account_code} ${row.account_name}`.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase()))
  const paged = paginateOperationalRows(filtered, page, pageSize)
  const display: LedgerDisplayRow[] = paged.rows.map((row, index) => ({ id: row.entry_id || `${row.voucher_id || 'opening'}-${index}`, date: row.voucher_date, voucherId: row.voucher_id || null, voucher: row.voucher_number, summary: row.summary, dimension: dimension(row), debit: row.voucher_id ? row.debit : null, credit: row.voucher_id ? row.credit : null, direction: row.balance_direction, balance: row.balance, summaryRow: !row.voucher_id }))
  const exportRows = filtered.map(row => [row.voucher_date, row.voucher_number, row.summary, dimension(row), row.voucher_id ? row.debit : '', row.voucher_id ? row.credit : '', row.balance_direction, row.balance])
  return <main className="min-w-0 text-slate-900 dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 rounded-lg border border-slate-200/90 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]"><h1 className="flex items-center gap-2 text-base font-semibold"><BookOpenText className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />明细账</h1><div className="flex flex-wrap gap-2"><AccountingReportExportActions sourceResource="ledger" title="明细账" companyName={company?.name} periodLabel={periodLabel} accountingStandard={accountingStandardLabels[company?.accounting_system || '']} reportKind="ledger" exportHeaders={['日期', '凭证字号', '摘要', dimensionLabel, '借方', '贷方', '方向', '余额']} exportRows={exportRows} disabled={loading || directoryLoading || !rows.length} onNotice={setNotice} /><button type="button" onClick={() => setRevision(value => value + 1)} disabled={loading || directoryLoading} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]"><RefreshCw className="h-3.5 w-3.5" />重新取数</button></div></header>
      <details className="border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]"><summary className="cursor-pointer text-slate-500 dark:text-slate-400">规则与日志</summary><p className="pt-2 leading-5">账簿页仅查询当前账套与账期，已审核及已红冲原凭证参与取数。查询不会改写凭证和期末余额。</p></details>
      {notice && <p role="status" className="break-words border-b border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-[#19212b] dark:text-amber-200">{notice}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]"><div className="min-w-0"><h2 className="break-words text-sm font-semibold">{selected ? `${selected.code} ${selected.name}` : '未选择科目'}</h2><p className="mt-1 break-words text-xs text-slate-500 dark:text-slate-400">{company?.name} · {periodLabel} · 单位：元</p></div><input type="search" aria-label="搜索账簿明细" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} placeholder="日期 / 凭证 / 摘要" className="h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs sm:w-64 dark:border-[#344254] dark:bg-[#0e131a]" /></div>
      <div className="grid min-w-0 xl:grid-cols-[minmax(0,1fr)_14rem]">
        <nav aria-label="科目目录" className="order-first min-w-0 border-b border-slate-200 p-3 dark:border-[#26303d] xl:order-last xl:border-b-0 xl:border-l"><div className="flex items-center justify-between text-xs"><h3 className="font-semibold">科目目录</h3><span>{directory.length} 项</span></div><input type="search" aria-label="搜索账簿科目" value={directoryKeyword} onChange={event => setDirectoryKeyword(event.target.value)} placeholder="科目编码 / 名称" className="mt-2 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-[#344254] dark:bg-[#0e131a]" /><div className="mt-2 flex max-h-40 flex-wrap gap-1 overflow-y-auto xl:max-h-[65vh] xl:flex-col xl:flex-nowrap">{directory.map(account => <button key={account.code} type="button" style={{ paddingLeft: `${8 + Math.min(Math.max(0, (account.level || 1) - 1), 5) * 10}px` }} aria-label={`${account.code} ${account.name}`} aria-current={selectedAccountCode === account.code ? 'true' : undefined} onClick={() => { setSelectedAccountCode(account.code); setParams({ account: account.code }, { replace: true }); setPage(1) }} className={`min-h-8 min-w-0 shrink-0 break-words rounded-md px-2 py-1.5 text-left text-xs xl:w-full ${selectedAccountCode === account.code ? 'bg-[#e9f3f6] font-medium text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]' : 'hover:bg-slate-50 dark:hover:bg-[#1d2633]'}`}><span className="mr-2 font-mono">{account.code}</span>{account.name}{!account.is_detail ? '（汇总）' : !account.is_enabled ? '（停用）' : ''}</button>)}</div>{!directory.length && <p className="py-4 text-xs text-slate-500 dark:text-slate-400">无匹配科目</p>}</nav>
        <div className="min-w-0 p-3">{loading || directoryLoading ? <p role="status" className="py-10 text-center text-sm">正在读取明细账...</p> : filtered.length ? <><LedgerEntryTable title="明细账" dimensionLabel={dimensionLabel} rows={display} /><OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} /></> : <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">{isTauri ? '当前范围没有账簿记录。' : '浏览器预览不生成伪造账簿数据，请在桌面应用读取。'}</p>}</div>
      </div>
    </section>
  </main>
}

export function AuxiliaryLedgerWorkspace() { return <AuxiliaryWorkspace view="ledger" /> }
export function AuxiliaryBalanceWorkspace() { return <AuxiliaryWorkspace view="balance" /> }
