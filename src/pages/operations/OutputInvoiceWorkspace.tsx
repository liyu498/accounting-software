import { confirmAction } from '../../components/ui/ConfirmDialog'
import { BadgeCheck, Bot, FileOutput, FilePlus2, FileText, Pencil, RefreshCw, Search, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { InvoiceDocument } from '../../components/operations/InvoiceDocument'
import { InvoiceLedgerTable } from '../../components/operations/InvoiceLedgerTable'
import { RowActionMenu } from '../../components/ui/RowActionMenu'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { BatchImportButton, StructuredBatchImportDialog } from '../../components/operations/StructuredBatchImportDialog'
import { useLedgerRuleBatch } from '../../components/operations/LedgerRuleBatch'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { validateInvoiceCollection, validateInvoiceLines } from '../../lib/financialSourceValidation.js'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { InvoiceLineEditor, emptyInvoiceLineDraft, invoiceLineDraftFromRecord, parseInvoiceLineDrafts, type InvoiceLineDraft } from '../../components/operations/InvoiceLineEditor'
import { invoiceApi, type Invoice } from '../../lib/api'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { isTauri } from '../../lib/tauri'
import { buildVoucherSourcePath } from '../../lib/voucherSourceWorkflow.js'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type OutputInvoiceTab = 'ledger' | 'review' | 'voucher' | 'exceptions'

type OutputInvoiceDraft = {
  invoiceNo: string
  invoiceCode: string
  invoiceDate: string
  amount: string
  taxAmount: string
  taxRate: string
  sellerName: string
  sellerTaxId: string
  buyerName: string
  buyerTaxId: string
  remarks: string
}

const emptyDraft: OutputInvoiceDraft = {
  invoiceNo: '',
  invoiceCode: '',
  invoiceDate: '',
  amount: '',
  taxAmount: '',
  taxRate: '13',
  sellerName: '',
  sellerTaxId: '',
  buyerName: '',
  buyerTaxId: '',
  remarks: '',
}

const tabs: Array<{ id: OutputInvoiceTab; label: string }> = [
  { id: 'ledger', label: '销项台账' },
  { id: 'review', label: '待复核' },
  { id: 'voucher', label: '凭证联动' },
  { id: 'exceptions', label: '作废/异常' },
]

function formatCurrency(value: number) {
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2 }).format(value)
}

function statusLabel(status: Invoice['status']) {
  return {
    pending: '待复核',
    verified: '待生成凭证',
    matched: '已关联凭证',
    rejected: '作废/异常',
  }[status]
}

function StatusBadge({ status }: { status: Invoice['status'] }) {
  const classes = {
    pending: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300',
    verified: 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-[#67c6df]',
    matched: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-300',
    rejected: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300',
  }[status]

  return <span className={`inline-flex border px-2 py-0.5 text-xs ${classes}`}>{statusLabel(status)}</span>
}

function draftFromInvoice(invoice: Invoice): OutputInvoiceDraft {
  return {
    invoiceNo: invoice.invoiceNo,
    invoiceCode: invoice.invoiceCode || '',
    invoiceDate: invoice.invoiceDate,
    amount: String(invoice.amount),
    taxAmount: String(invoice.taxAmount),
    taxRate: String((invoice.taxRate || 0) * 100),
    sellerName: invoice.sellerName || '',
    sellerTaxId: invoice.sellerTaxId || '',
    buyerName: invoice.buyerName || '',
    buyerTaxId: invoice.buyerTaxId || '',
    remarks: invoice.remarks || '',
  }
}

export function OutputInvoiceWorkspace() {
  const navigate = useNavigate()
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId)
  const selectedCompany = useCompanyStore((state) => state.companies.find((company) => company.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId)
  const [activeTab, setActiveTab] = useState<OutputInvoiceTab>('ledger')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [notice, setNotice] = useState<string | null>(null)
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null)
  const [showEditor, setShowEditor] = useState(false)
  const [draft, setDraft] = useState<OutputInvoiceDraft>(emptyDraft)
  const [lineDrafts, setLineDrafts] = useState<InvoiceLineDraft[]>([emptyInvoiceLineDraft()])
  const [saving, setSaving] = useState(false)
  const periods = usePeriodStore(state => state.periods)
  const setCurrentPeriod = usePeriodStore(state => state.setCurrentPeriod)
  const currentPeriod = periods.find(period => period.id === currentPeriodId && period.company_id === companyId)
  const periodLabel = currentPeriod ? String(currentPeriod.period_year) + '-' + String(currentPeriod.period_month).padStart(2, '0') : ''
  const queryScope = JSON.stringify([companyId, currentPeriod?.id, 'output'])
  const [editorScope, setEditorScope] = useState<string | null>(null)
  const [viewInvoice, setViewInvoice] = useState<Invoice | null>(null)
  const editRequest = useRef(0)

  const { rows: invoices, loading, ready, error: readError, refresh, isCurrent, captureScope } = useScopedCollection<Invoice>(queryScope, async () => {
    const result = await invoiceApi.getAll(companyId, 'output', currentPeriod.id)
    if (!result.success) throw new Error(result.error || '读取销项发票失败')
    return validateInvoiceCollection(result.data || [], { companyId, periodId: currentPeriod.id, type: 'output' })
  }, Boolean(companyId && currentPeriod))
  const writable = ready && currentPeriod?.status === 'open'
  const [batchScope, setBatchScope] = useState<ReturnType<typeof captureScope> | null>(null)
  const closeBatch = useCallback(() => setBatchScope(null), [])
  useEffect(() => {
    editRequest.current += 1; setShowEditor(false); setEditingInvoice(null); setViewInvoice(null)
    setPage(1); setNotice(null); setSaving(false)
  }, [queryScope])

  const visibleInvoices = useMemo(() => {
    const normalizedKeyword = keyword.trim().toLowerCase()
    return invoices.filter((invoice) => {
      const inTab = activeTab === 'ledger'
        || (activeTab === 'review' && ['pending', 'verified'].includes(invoice.status))
        || (activeTab === 'voucher' && invoice.status === 'matched')
        || (activeTab === 'exceptions' && invoice.status === 'rejected')
      const text = [invoice.invoiceNo, invoice.invoiceCode, invoice.buyerName, invoice.buyerTaxId, invoice.remarks]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return inTab && (!normalizedKeyword || text.includes(normalizedKeyword))
    })
  }, [activeTab, invoices, keyword])
  const pagination = useMemo(() => paginateOperationalRows(visibleInvoices, page, pageSize), [page, pageSize, visibleInvoices])
  const ruleBatch = useLedgerRuleBatch({
    mode: 'output_invoice', scope: { companyId: selectedCompanyId || '', periodId: currentPeriod?.id || '', period: periodLabel, endDate: currentPeriod?.end_date || '' },
    rows: pagination.rows, enabled: Boolean(selectedCompanyId && writable && !saving),
    selectionKey: JSON.stringify([queryScope, activeTab, page, pageSize, keyword]), onNotice: setNotice, refresh,
  })

  const metrics = useMemo(() => ({
    amount: invoices.reduce((total, invoice) => total + invoice.amount, 0),
    taxAmount: invoices.reduce((total, invoice) => total + invoice.taxAmount, 0),
    toReview: invoices.filter((invoice) => ['pending', 'verified'].includes(invoice.status)).length,
    exceptions: invoices.filter((invoice) => invoice.status === 'rejected').length,
  }), [invoices])

  const openCreate = () => {
    if (!writable) return
    setEditorScope(queryScope); setNotice(null)
    setEditingInvoice(null)
    setDraft({ ...emptyDraft, sellerName: selectedCompany?.name || '' })
    setLineDrafts([emptyInvoiceLineDraft()])
    setShowEditor(true)
  }

  const openEdit = async (invoice: Invoice) => {
    if (!writable || invoice.status !== 'pending') return
    const expected = captureScope(); const request = ++editRequest.current
    const result = await invoiceApi.getLines(invoice.id, companyId)
    if (!isCurrent(expected) || editRequest.current !== request) return
    if (!result.success) { setNotice('读取发票明细失败：' + result.error); return }
    try {
      const lines = validateInvoiceLines(result.data || [], invoice)
      setEditingInvoice(invoice); setDraft(draftFromInvoice(invoice))
      setLineDrafts(lines.length ? lines.map(invoiceLineDraftFromRecord) : [emptyInvoiceLineDraft()])
      setEditorScope(queryScope); setNotice(null); setShowEditor(true)
    } catch (error) { setNotice('读取发票明细失败：' + String(error)) }
  }

  const saveInvoice = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!writable || editorScope !== queryScope || saving) {
      setNotice('当前账套或账期不可写，请重新查询后再维护销项发票。')
      return
    }
    const amount = Number(draft.amount)
    const taxAmount = Number(draft.taxAmount || 0)
    const taxRate = Number(draft.taxRate || 0)
    if (!draft.invoiceNo.trim() || !draft.invoiceDate || !draft.buyerName.trim() || !Number.isFinite(amount) || amount <= 0 || !Number.isFinite(taxAmount) || taxAmount < 0 || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      setNotice('请填写发票号码、开票日期、购方名称以及有效的金额、税额和税率。')
      return
    }
    const parsedLines = parseInvoiceLineDrafts(lineDrafts)
    if (parsedLines.error || !parsedLines.lines) {
      setNotice(parsedLines.error || '请补齐发票明细。')
      return
    }
    if (Math.round(parsedLines.amount * 100) !== Math.round(amount * 100) || Math.round(parsedLines.taxAmount * 100) !== Math.round(taxAmount * 100)) {
      setNotice('货物或服务明细的金额、税额必须分别与发票表头一致。')
      return
    }

    const expected = captureScope()
    setSaving(true)
    const input = {
      companyId,
      periodId: currentPeriod.id,
      invoiceType: 'output' as const,
      invoiceNo: draft.invoiceNo.trim(),
      invoiceCode: draft.invoiceCode.trim() || undefined,
      invoiceDate: draft.invoiceDate,
      amount,
      taxAmount,
      taxRate: taxRate / 100,
      sellerName: draft.sellerName.trim() || undefined,
      sellerTaxId: draft.sellerTaxId.trim() || undefined,
      buyerName: draft.buyerName.trim(),
      buyerTaxId: draft.buyerTaxId.trim() || undefined,
      remarks: draft.remarks.trim() || undefined,
      lines: parsedLines.lines,
    }
    const headerResult = editingInvoice
      ? await invoiceApi.updateWithLines(editingInvoice.id, { ...input, companyId }, parsedLines.lines)
      : await invoiceApi.create(input)

    if (!isCurrent(expected)) return
    if (!headerResult.success) {
      setSaving(false)
      setNotice(`${editingInvoice ? '更新' : '新增'}销项发票失败：${headerResult.error || '未知错误'}`)
      return
    }
    setSaving(false)
    setShowEditor(false)
    setNotice(editingInvoice ? '销项发票及明细已更新。' : '销项发票及明细已登记，待人工复核收入和税额。')
    await refresh()
  }

  const markReviewed = async (invoice: Invoice) => {
    if (!writable) return
    const expected = captureScope()
    const result = await invoiceApi.reviewOutput(invoice.id, companyId)
    if (!isCurrent(expected)) return
    if (!result.success) {
      setNotice(`更新复核状态失败：${result.error || '未知错误'}`)
      return
    }
    setNotice(`销项发票 ${invoice.invoiceNo} 已完成本地收入与税额复核，下一步请人工生成凭证。`)
    await refresh()
  }

  const deleteInvoice = async (invoice: Invoice) => {
    if (!writable || invoice.status !== 'pending') return
    const expected = captureScope()
    if (!await confirmAction({ title: '删除确认', confirmLabel: '确认删除', tone: 'danger', message: `确认删除待复核销项发票 ${invoice.invoiceNo}？此操作会同步删除其明细。` })) return
    if (!isCurrent(expected)) return
    const result = await invoiceApi.delete(invoice.id, companyId)
    if (!isCurrent(expected)) return
    if (!result.success) {
      setNotice(`删除销项发票失败：${result.error || '未知错误'}`)
      return
    }
    setNotice(`待复核销项发票 ${invoice.invoiceNo} 已删除并写入操作审计。`)
    await refresh()
  }

  const actions = (invoice: Invoice) => (
    <div className="flex flex-wrap justify-end gap-1">
      {invoice.status === 'pending' && <button type="button" disabled={!writable || saving} title="完成复核" aria-label="完成复核" onClick={() => void markReviewed(invoice)} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-emerald-300 bg-white text-xs text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-[#141b23] dark:text-emerald-300 dark:hover:bg-emerald-950/30"><BadgeCheck className="h-3.5 w-3.5" /></button>}
      {invoice.status === 'verified' && <button type="button" disabled={!writable || saving} title="新建凭证" aria-label="新建凭证" onClick={() => navigate(buildVoucherSourcePath({ kind: 'invoice', id: invoice.id }))} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#b7d5df] bg-[#e9f3f6]/70 text-xs text-[#145369] hover:bg-[#e9f3f6] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]"><FileText className="h-3.5 w-3.5" /></button>}
      {invoice.status === 'pending' && <button type="button" disabled={!writable || saving} title="编辑" aria-label="编辑" onClick={() => void openEdit(invoice)} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><Pencil className="h-3.5 w-3.5" /></button>}
      {invoice.status === 'pending' && <RowActionMenu label={`发票 ${invoice.invoiceNo} 更多操作`} items={[{ id: 'delete', label: '删除销项发票', tone: 'danger', disabled: !writable || saving, onClick: () => void deleteInvoice(invoice) }]} />}
    </div>
  )

  return (
    <main className="min-w-0 text-slate-900 dark:text-slate-100">
      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]" data-operational-export-root>
        <header className="flex flex-col gap-2 border-b border-slate-200 px-3 py-1.5 dark:border-[#26303d] lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2">
            <FileOutput className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />
            <h1 className="text-base font-semibold">销项发票</h1>
            <span className="min-w-0 break-words text-xs text-slate-600 dark:text-slate-400">{selectedCompany?.name}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <WorkspaceRulesButton><p>销项票复核后可关联凭证，作废和异常记录仍可在对应筛选范围内查看。</p></WorkspaceRulesButton>
            <OperationalExportActions sourceResource="invoices" title="销项发票清单" companyName={selectedCompany?.name} periodLabel={periodLabel} disabled={!ready} exportHeaders={['开票日期', '发票号码', '购方名称', '不含税收入', '销项税额', '复核状态', '关联凭证']} exportRows={visibleInvoices.map((invoice) => [invoice.invoiceDate, invoice.invoiceNo, invoice.buyerName || '待补购方', invoice.amount, invoice.taxAmount, statusLabel(invoice.status), invoice.voucherId || '未关联'])} onNotice={setNotice} />
            <button type="button" onClick={() => navigate('/ai/suggestions')} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:border-[#67c6df] dark:hover:text-[#67c6df]"><Bot className="h-3.5 w-3.5" />AI 建议</button>
            <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><RefreshCw className="h-3.5 w-3.5" />刷新</button>
            <BatchImportButton disabled={!selectedCompanyId || !writable} onClick={() => setBatchScope(captureScope())} />
            {ruleBatch.controls}
            <button type="button" onClick={openCreate} disabled={!writable} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50 dark:bg-[#1e738e] dark:hover:bg-[#2487a6]"><FilePlus2 className="h-3.5 w-3.5" />登记销项票</button>
          </div>
        </header>

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-200 px-3 py-1 dark:border-[#26303d]">
          <div className="flex min-w-0 flex-wrap items-center gap-2"><select aria-label="销项发票账期" value={currentPeriod?.id || ''} onChange={event => setCurrentPeriod(event.target.value)} className="h-8 max-w-full rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-[#344254] dark:bg-[#0e131a]"><option value="" disabled>选择账期</option>{periods.filter(period => period.company_id === companyId).map(period => <option key={period.id} value={period.id}>{period.period_year}-{String(period.period_month).padStart(2, '0')}{period.status === 'open' ? '' : ' · 已结账'}</option>)}</select>
            <div className="inline-flex flex-wrap rounded-md border border-slate-200 bg-slate-50 p-0.5 dark:border-[#344254] dark:bg-[#0e131a]">{tabs.map((tab) => <button key={tab.id} type="button" onClick={() => { setActiveTab(tab.id); setPage(1) }} className={`h-7 rounded px-2.5 text-xs font-medium ${activeTab === tab.id ? 'bg-white text-[#145369] dark:bg-[#141b23] dark:text-[#67c6df]' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'}`}>{tab.label}</button>)}</div>
            <label className="relative block w-full sm:w-56"><Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" /><input type="search" aria-label="搜索销项发票" value={keyword} onChange={(event) => { setKeyword(event.target.value); setPage(1) }} placeholder="搜索发票号码、购方或业务备注" className="h-8 w-full rounded-md border border-slate-300 bg-white pl-8 pr-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100" /></label>
          </div>
          {ready && <dl className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            <Metric label="销项发票" value={`${invoices.length} 张`} />
            <Metric label="不含税收入" value={formatCurrency(metrics.amount)} tone="text-emerald-700 dark:text-emerald-400" />
            <Metric label="销项税额" value={formatCurrency(metrics.taxAmount)} tone="text-amber-700 dark:text-amber-400" />
            <Metric label="待复核/制证" value={`${metrics.toReview} 张`} tone="text-[#145369] dark:text-[#67c6df]" />
            <Metric label="作废/异常" value={`${metrics.exceptions} 张`} tone="text-rose-700 dark:text-rose-400" />
          </dl>}
        </div>

        {readError && <p role="alert" className="p-4 text-xs text-red-700 dark:text-red-300">读取销项发票失败：{readError}</p>}
        {!currentPeriod && <p className="p-4 text-xs">请选择当前账套的账期。</p>}
        {notice && <div className="border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-sky-200">{notice}</div>}
        {!companyId && <Placeholder message="请选择账套后查看或登记销项发票。" />}
        {companyId && loading && <Placeholder message="正在读取销项发票..." />}
        {ready && <>
          <InvoiceLedgerTable rows={pagination.rows} type="output" selection={ruleBatch.selection} status={invoice => <StatusBadge status={invoice.status} />} actions={actions} onView={setViewInvoice} />
          {visibleInvoices.length === 0 && <Placeholder message="当前范围没有销项发票。" />}
          <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1) }} />
        </>}
      </section>

      {viewInvoice && viewInvoice.companyId === companyId && viewInvoice.periodId === currentPeriod?.id && <InvoiceDocument invoice={viewInvoice} onClose={() => setViewInvoice(null)} />}
      {ruleBatch.dialog}
      {batchScope && selectedCompanyId && currentPeriod && isCurrent(batchScope) && <StructuredBatchImportDialog
        mode="output_invoice" companyId={selectedCompanyId} periodId={currentPeriod.id} periodLabel={periodLabel}
        isCurrent={() => writable && isCurrent(batchScope)} onClose={closeBatch}
        onComplete={message => { closeBatch(); setNotice(message); void refresh() }}
      />}
      {showEditor && editorScope === queryScope && <OutputInvoiceEditor draft={draft} lineDrafts={lineDrafts} editing={Boolean(editingInvoice)} saving={saving} notice={notice} onChange={setDraft} onLinesChange={setLineDrafts} onClose={() => setShowEditor(false)} onSubmit={saveInvoice} />}
    </main>
  )
}

function Metric({ label, value, tone = 'text-slate-900 dark:text-slate-100' }: { label: string; value: string; tone?: string }) {
  return <div className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className={'break-words font-semibold tabular-nums ' + tone}>{value}</dd></div>
}

function Placeholder({ message }: { message: string }) {
  return <div className="p-7 text-center text-sm text-slate-500 dark:text-slate-400">{message}</div>
}

function OutputInvoiceEditor({ draft, lineDrafts, editing, saving, notice, onChange, onLinesChange, onClose, onSubmit }: { draft: OutputInvoiceDraft; lineDrafts: InvoiceLineDraft[]; editing: boolean; saving: boolean; notice: string | null; onChange: (draft: OutputInvoiceDraft) => void; onLinesChange: (drafts: InvoiceLineDraft[]) => void; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const initial = useRef(JSON.stringify([draft, lineDrafts]))
  const close = async () => { if (!saving && (initial.current === JSON.stringify([draft, lineDrafts]) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的发票修改？' }))) onClose() }
  const fields: Array<{ key: keyof OutputInvoiceDraft; label: string; type?: string; required?: boolean; min?: string; step?: string; span?: boolean }> = [
    { key: 'invoiceNo', label: '发票号码', required: true }, { key: 'invoiceCode', label: '发票代码' }, { key: 'invoiceDate', label: '开票日期', type: 'date', required: true }, { key: 'amount', label: '不含税收入', type: 'number', required: true, min: '0.01', step: '0.01' }, { key: 'taxAmount', label: '销项税额', type: 'number', min: '0', step: '0.01' }, { key: 'taxRate', label: '税率（%）', type: 'number', min: '0', step: '0.01' }, { key: 'buyerName', label: '购方名称', required: true }, { key: 'buyerTaxId', label: '购方税号' }, { key: 'sellerName', label: '销售方名称' }, { key: 'sellerTaxId', label: '销售方税号' }, { key: 'remarks', label: '货物/服务或业务备注', span: true },
  ]
  return <DocumentDialog title={editing ? '编辑销项发票' : '登记销项发票'} label="销项发票编辑" onClose={() => void close()} busy={saving}>
    <form onSubmit={onSubmit}>
      {notice && <p role="alert" className="border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]">{notice}</p>}
      <fieldset disabled={saving} className="min-w-0">
        <div className="grid min-w-0 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">{fields.map(field => <label key={field.key} className={'grid min-w-0 gap-1 text-xs text-slate-600 dark:text-slate-300 ' + (field.span ? 'sm:col-span-2 lg:col-span-3' : '')}><span>{field.label}{field.required ? ' *' : ''}</span><input required={field.required} type={field.type || 'text'} min={field.min} step={field.step} value={draft[field.key]} onChange={event => onChange({ ...draft, [field.key]: event.target.value })} className="h-8 min-w-0 border border-slate-300 bg-transparent px-2 text-sm text-slate-900 dark:border-[#2e3a4a] dark:text-slate-100" /></label>)}</div>
        <InvoiceLineEditor drafts={lineDrafts} onChange={onLinesChange} headerAmount={draft.amount} headerTaxAmount={draft.taxAmount} disabled={saving} />
      </fieldset>
      <footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]"><button type="button" disabled={saving} onClick={() => void close()} className="h-8 rounded-md border border-slate-300 px-3 text-xs hover:bg-slate-50 dark:border-[#2d3a4b] dark:hover:bg-[#222c3a]">取消</button><button disabled={saving} type="submit" className="h-8 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-60">{saving ? '保存中...' : editing ? '保存修改' : '登记销项票'}</button></footer>
    </form>
  </DocumentDialog>
}
