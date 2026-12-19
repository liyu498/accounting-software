import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { Eye, Link2, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { InvoiceDocument } from '../../components/operations/InvoiceDocument'
import { LedgerAmount } from '../../components/operations/LedgerAnalysisTables'
import { invoiceApi, type Invoice } from '../../lib/api'
import { moneyDifference, validateInvoiceCollection, validateScopedIds } from '../../lib/financialSourceValidation.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { previewPeriodLabel, loadBrowserPreviewOpenPeriod } from '../../lib/browserPreviewPeriod'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'
import { readVoucherCollection, type Voucher } from '../../stores/voucherStore'

type MatchingSources = { invoices: Invoice[]; vouchers: Voucher[] }
type MatchingFilter = '全部' | '待匹配' | '待复核' | '已关联' | '差异复核' | '异常'
const inputClass = 'h-8 min-w-0 max-w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const toolBaseClass = 'inline-flex h-8 items-center justify-center gap-1 rounded-md border px-2.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50'
const toolClass = `${toolBaseClass} border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]`
const activeToolClass = `${toolBaseClass} border-[#145369] bg-[#145369] text-white hover:bg-[#0f4052] dark:border-[#67c6df] dark:bg-[#1a6780] dark:text-white dark:hover:bg-[#1f7894]`

export function InvoiceVoucherMatchingWorkspace() {
  const companyId = useCompanyStore(state => state.selectedCompanyId) || (isTauri ? null : 'browser-preview-company')
  const company = useCompanyStore(state => state.companies.find(row => row.id === companyId))
  const periods = usePeriodStore(state => state.periods)
  const periodId = usePeriodStore(state => state.currentPeriodId)
  const period = periods.find(row => row.id === periodId && row.company_id === companyId) || (!isTauri ? loadBrowserPreviewOpenPeriod(companyId) : undefined)
  const setCurrentPeriod = usePeriodStore(state => state.setCurrentPeriod)
  const periodLabel = previewPeriodLabel(period)
  const queryScope = JSON.stringify([companyId, period?.id])
  const [selectedId, setSelectedId] = useState('')
  const [voucherId, setVoucherId] = useState('')
  const [keyword, setKeyword] = useState('')
  const [voucherKeyword, setVoucherKeyword] = useState('')
  const [filter, setFilter] = useState<MatchingFilter>('全部')
  const [matching, setMatching] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [viewInvoice, setViewInvoice] = useState<Invoice | null>(null)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const { rows: sources, ready, loading, error, refresh, captureScope, isCurrent } = useScopedCollection<MatchingSources>(queryScope, async () => {
    const response = await invoiceApi.getAll(companyId, undefined, period.id)
    if (!response.success) throw new Error(response.error || '读取发票失败')
    const invoices = validateScopedIds(response.data || [], companyId) as Invoice[]
    if (invoices.some(row => !['input', 'output'].includes(row.invoiceType))) throw new Error('发票类型无效')
    for (const type of ['input', 'output']) validateInvoiceCollection(invoices.filter(row => row.invoiceType === type), { companyId, periodId: period.id, type })
    const vouchers = await readVoucherCollection({ company_id: companyId, period_id: period.id })
    if (vouchers.some(row => ![row.total_debit, row.total_credit].every(Number.isFinite))) throw new Error('凭证金额无效')
    return [{ invoices, vouchers: vouchers.filter(row => row.is_deleted !== 1) }]
  }, Boolean(companyId && period))
  const invoices = sources[0]?.invoices || []
  const vouchers = sources[0]?.vouchers || []
  const byId = new Map(vouchers.map(row => [row.id, row]))
  const state = (invoice: Invoice): MatchingFilter => {
    if (invoice.status === 'rejected') return '异常'
    if (invoice.voucherId) {
      const voucher = byId.get(invoice.voucherId)
      if (!voucher) return '异常'
      return Math.abs(moneyDifference(invoice.totalAmount, voucher.total_debit)) !== 0 ? '差异复核' : '已关联'
    }
    return invoice.status === 'verified' ? '待匹配' : '待复核'
  }
  const selected = invoices.find(row => row.id === selectedId)
  const selectedVoucher = byId.get(selected?.voucherId || voucherId)
  const candidates = vouchers.filter(row => row.status === 'draft')
  const searchedCandidates = candidates.filter(row => row.id === voucherId || [row.voucher_number, row.summary, row.reference_number].join(' ').toLocaleLowerCase().includes(voucherKeyword.trim().toLocaleLowerCase()))
  const eligibleInvoice = selected?.status === 'verified' && !selected.voucherId
  const canMatch = ready && period?.status === 'open' && eligibleInvoice && selectedVoucher?.status === 'draft' && !matching
  const difference = selected && selectedVoucher ? Math.abs(moneyDifference(selected.totalAmount, selectedVoucher.total_debit)) : null
  const visible = useMemo(() => invoices.filter(row => (filter === '全部' || state(row) === filter) && [row.invoiceNo, row.sellerName, row.buyerName, row.voucherId ? byId.get(row.voucherId)?.voucher_number : ''].join(' ').toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase())), [sources, filter, keyword])
  const pagination = paginateOperationalRows(visible, page, pageSize)
  useEffect(() => { setSelectedId(''); setVoucherId(''); setVoucherKeyword(''); setNotice(null); setMatching(false); setViewInvoice(null); setPage(1) }, [queryScope])
  const choose = (invoice: Invoice) => { setSelectedId(invoice.id); setVoucherId(invoice.voucherId || ''); setVoucherKeyword(''); setNotice(null) }
  const handleMatch = async () => {
    if (!canMatch || !selected || !selectedVoucher) return
    const expected = captureScope()
    if (!await confirmAction('确认关联发票 ' + selected.invoiceNo + ' 与凭证 ' + selectedVoucher.voucher_number + '？' + (difference !== 0 ? '金额差异为 ' + difference.toFixed(2) + ' 元，差异不会自动消除。' : '金额已核对一致。'))) return
    if (!isCurrent(expected)) return
    setMatching(true)
    try {
      await invoke('match_invoice_to_voucher', { invoiceId: selected.id, voucherId: selectedVoucher.id, companyId })
      if (!isCurrent(expected)) return
      setNotice('发票已关联草稿凭证；凭证仍需独立审核。')
      setSelectedId(''); setVoucherId('')
      await refresh()
    } catch (failure) { if (isCurrent(expected)) setNotice('关联失败：' + String(failure)) }
    finally { if (isCurrent(expected)) setMatching(false) }
  }
  const amount = (value: number | null) => value === null ? '未关联' : <LedgerAmount value={value} />
  const invoiceChoice = (invoice: Invoice) => <button type="button" aria-pressed={selectedId === invoice.id} aria-label={'复核发票 ' + invoice.invoiceNo} onClick={() => choose(invoice)} className="break-all text-left font-mono text-[#145369] hover:underline dark:text-[#67c6df]">{invoice.invoiceNo}</button>
  const cell = 'break-words border-b border-slate-200 px-2.5 py-2 align-top dark:border-[#26303d]'
  return <main className="min-w-0 text-slate-900 dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 rounded-lg border border-slate-200/90 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]"><h1 className="flex items-center gap-2 text-base font-semibold"><Link2 className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />票据凭证匹配</h1><div className="flex flex-wrap gap-2">
        <WorkspaceRulesButton><p className="py-2 text-slate-500 dark:text-slate-400">仅已复核且未关联的发票可关联同账期草稿凭证；已审核、已红冲和已删除凭证不可作为新目标。金额差异保留，不代表完成凭证审核或税务认证。</p>{!isTauri && <p className="py-2">浏览器预览的关联操作仅更新本机预览数据；不会提交税局、银行或其他外部系统。</p>}{notice && <p className="py-2">{notice}</p>}</WorkspaceRulesButton>
        <OperationalExportActions sourceResource="invoices" title="票据凭证匹配清单" companyName={company?.name} periodLabel={periodLabel} disabled={!ready} exportHeaders={['发票号', '开票日期', '往来单位', '价税合计', '目标凭证', '凭证金额', '金额差异', '处理状态']} exportRows={visible.map(row => { const voucher = byId.get(row.voucherId); return [row.invoiceNo, row.invoiceDate, (row.invoiceType === 'input' ? row.sellerName : row.buyerName) || '未提供', row.totalAmount, voucher?.voucher_number || row.voucherId || '未关联', voucher ? voucher.total_debit : '未关联', voucher ? Math.abs(moneyDifference(row.totalAmount, voucher.total_debit)) : '未关联', state(row)] })} onNotice={setNotice} />
        <button type="button" disabled={loading || matching} onClick={() => { setSelectedId(''); setVoucherId(''); void refresh() }} className={toolClass}><RefreshCw className="h-3.5 w-3.5" />刷新候选</button>
      </div></header>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]"><select aria-label="匹配账期" value={period?.id || ''} onChange={event => setCurrentPeriod(event.target.value)} className={inputClass}><option disabled value="">选择账期</option>{periods.filter(row => row.company_id === companyId).map(row => <option key={row.id} value={row.id}>{row.period_year}-{String(row.period_month).padStart(2, '0')}{row.status === 'open' ? '' : ' · 已结账'}</option>)}</select>{ready && <><span>发票 {invoices.length} 张</span><span>待匹配 {invoices.filter(row => state(row) === '待匹配').length} 张</span><span>凭证 {vouchers.length} 张 / 草稿 {candidates.length} 张</span></>}<span className="ml-auto text-slate-500 dark:text-slate-400">单位：元</span></div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]"><div className="flex flex-wrap gap-1">{(['全部', '待匹配', '待复核', '已关联', '差异复核', '异常'] as MatchingFilter[]).map(value => <button type="button" key={value} aria-pressed={filter === value} onClick={() => { setFilter(value); setPage(1) }} className={filter === value ? activeToolClass : toolClass}>{value}</button>)}</div><label className="flex min-w-0 items-center gap-2"><Search className="h-4 w-4 shrink-0 text-slate-400" /><input type="search" aria-label="搜索匹配发票" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} placeholder="票号 / 单位 / 凭证" className={inputClass} /></label></div>
      {error && <p role="alert" className="p-4 text-xs text-red-700 dark:text-red-300">读取匹配资料失败：{error}</p>}
      {notice && <p role="status" className="px-4 py-2 text-xs">{notice}</p>}
      {!period && <p className="p-4 text-xs">请选择当前账套的账期。</p>}
      {loading && <p className="p-4 text-xs">正在读取发票及全部凭证...</p>}
      {ready && <>
        <section className="@container min-w-0"><table aria-label="发票匹配清单" className="hidden w-full table-fixed border-collapse text-xs @[50rem]:table"><colgroup>{[18, 23, 14, 19, 16, 10].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50/90 text-slate-600 dark:bg-[#18202a] dark:text-slate-300"><tr>{['发票 / 日期', '往来单位', '价税合计', '关联凭证 / 差异', '处理状态', '查看'].map(label => <th key={label} scope="col" className={cell + ' text-left font-medium'}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(invoice => { const voucher = byId.get(invoice.voucherId); return <tr key={invoice.id} className={selectedId === invoice.id ? 'bg-[#e9f3f6]/70 dark:bg-[#132b36]' : ''}><th scope="row" className={cell + ' text-left font-normal'}>{invoiceChoice(invoice)}<small className="mt-1 block text-slate-600 dark:text-slate-300">{invoice.invoiceDate}</small></th><td className={cell}>{(invoice.invoiceType === 'input' ? invoice.sellerName : invoice.buyerName) || '未提供'}<small className="mt-1 block text-slate-600 dark:text-slate-300">{invoice.invoiceType === 'input' ? '进项' : '销项'}</small></td><td className={cell + ' text-right tabular-nums'}>{amount(invoice.totalAmount)}</td><td className={cell}>{invoice.voucherId ? <Link to={'/vouchers/detail/' + encodeURIComponent(invoice.voucherId)} className="break-all text-[#145369] hover:underline dark:text-[#67c6df]">{voucher?.voucher_number || '查看关联凭证'}</Link> : '未关联'}{voucher && <small className="mt-1 block">差异 {amount(Math.abs(moneyDifference(invoice.totalAmount, voucher.total_debit)))}</small>}</td><td className={cell}>{state(invoice)}</td><td className={cell}><button type="button" title="查看发票详情" aria-label={'查看发票 ' + invoice.invoiceNo} onClick={() => setViewInvoice(invoice)} className={toolClass}><Eye className="h-3.5 w-3.5" /></button></td></tr> })}</tbody></table>
        <div className="divide-y divide-slate-200 @[50rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(invoice => <section key={invoice.id} className="min-w-0 px-3 py-3 text-xs"><div className="flex flex-wrap justify-between gap-2">{invoiceChoice(invoice)}<span>{state(invoice)}</span></div><p className="mt-2 break-words">{(invoice.invoiceType === 'input' ? invoice.sellerName : invoice.buyerName) || '未提供'}</p><div className="mt-2 flex flex-wrap items-center justify-between gap-3">{amount(invoice.totalAmount)}<button type="button" aria-label={'查看发票 ' + invoice.invoiceNo} onClick={() => setViewInvoice(invoice)} className={toolClass}><Eye className="h-3.5 w-3.5" /></button></div></section>)}</div></section>
        {!visible.length && <p className="p-4 text-center text-xs">当前筛选没有发票。</p>}
        <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />
        {selected && <section aria-label="人工关联复核" className="grid min-w-0 gap-4 border-t border-slate-200 p-4 lg:grid-cols-2 dark:border-[#26303d]">
          <div className="min-w-0 space-y-3 text-xs"><h2 className="text-sm font-semibold">发票核对 · {selected.invoiceNo}</h2><p className="break-words">{(selected.invoiceType === 'input' ? selected.sellerName : selected.buyerName) || '未提供往来单位'} · {selected.invoiceDate}</p><dl className="grid grid-cols-3 gap-3">{[['不含税金额', selected.amount], ['税额', selected.taxAmount], ['价税合计', selected.totalAmount]].map(([label, value]) => <div key={String(label)} className="min-w-0"><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className="mt-1 tabular-nums">{amount(Number(value))}</dd></div>)}</dl><p>发票状态：{state(selected)}</p>{!eligibleInvoice && <p role="status">{selected.voucherId ? '已有凭证关联，当前只读。' : '需先在发票模块完成复核，才能关联草稿凭证。'}</p>}</div>
          <div className="min-w-0 space-y-3 text-xs"><h2 className="text-sm font-semibold">{selected.voucherId ? '关联凭证' : '目标草稿凭证'}</h2>
            {eligibleInvoice && <><input type="search" aria-label="搜索目标凭证" placeholder="凭证号 / 摘要 / 来源单号" value={voucherKeyword} onChange={event => setVoucherKeyword(event.target.value)} className={inputClass + ' w-full'} /><select aria-label="目标凭证" value={voucherId} disabled={matching} onChange={event => setVoucherId(event.target.value)} className={inputClass + ' w-full'}><option value="">请选择草稿凭证</option>{searchedCandidates.map(row => <option key={row.id} value={row.id}>{row.voucher_number} · {row.total_debit.toFixed(2)} · {row.summary || '无摘要'}</option>)}</select>{!searchedCandidates.length && <p role="status">无匹配草稿凭证。</p>}</>}
            {selectedVoucher && <><p className="break-words">{selectedVoucher.voucher_number} · {selectedVoucher.summary || '无摘要'}</p><div className="flex flex-wrap gap-4"><span>凭证金额 {amount(selectedVoucher.total_debit)}</span><span>金额差异 {amount(difference)}</span></div><Link to={'/vouchers/detail/' + encodeURIComponent(selectedVoucher.id)} className="inline-block text-[#145369] underline dark:text-[#67c6df]">查看凭证</Link></>}
            <button type="button" disabled={!canMatch} onClick={() => void handleMatch()} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:cursor-not-allowed disabled:opacity-50"><Link2 className="h-3.5 w-3.5" />{matching ? '正在关联...' : '确认人工关联'}</button>
          </div>
        </section>}
      </>}
    </section>
    {viewInvoice && viewInvoice.companyId === companyId && viewInvoice.periodId === period?.id && <InvoiceDocument invoice={viewInvoice} onClose={() => setViewInvoice(null)} />}
  </main>
}
