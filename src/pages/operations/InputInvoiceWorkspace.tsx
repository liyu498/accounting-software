import { confirmAction } from '../../components/ui/ConfirmDialog'
import { BadgeCheck, Bot, Check, ClipboardCheck, CloudDownload, FilePlus2, FileText, History, Pencil, RefreshCw, Search, Trash2, Waypoints, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { BatchImportButton, StructuredBatchImportDialog } from '../../components/operations/StructuredBatchImportDialog'
import { useLedgerRuleBatch } from '../../components/operations/LedgerRuleBatch'
import { InvoiceDocument } from '../../components/operations/InvoiceDocument'
import { InvoiceLedgerTable } from '../../components/operations/InvoiceLedgerTable'
import { RowActionMenu } from '../../components/ui/RowActionMenu'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { validateInvoiceCollection, validateInvoiceLines, validateScopedIds } from '../../lib/financialSourceValidation.js'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { InvoiceLineEditor, emptyInvoiceLineDraft, invoiceLineDraftFromRecord, parseInvoiceLineDrafts, type InvoiceLineDraft } from '../../components/operations/InvoiceLineEditor'
import { automationApi, invoiceApi, type ExternalInvoiceSyncItem, type Invoice, type InvoiceTaxEvent, type InvoiceTaxEventType } from '../../lib/api'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { isTauri } from '../../lib/tauri'
import { buildVoucherSourcePath } from '../../lib/voucherSourceWorkflow.js'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type InvoiceTab = 'ledger' | 'pending' | 'verified' | 'exceptions'

type InvoiceDraft = {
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

const emptyInvoiceDraft: InvoiceDraft = {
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

const tabs: Array<{ id: InvoiceTab; label: string }> = [
  { id: 'ledger', label: '进项台账' },
  { id: 'pending', label: '待认证' },
  { id: 'verified', label: '已认证' },
  { id: 'exceptions', label: '异常票' },
]

function formatCurrency(value: number) {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 2,
  }).format(value)
}

function invoiceStatusLabel(status: Invoice['status']) {
  return {
    pending: '待认证',
    verified: '已认证',
    matched: '已匹配',
    rejected: '异常',
  }[status]
}

function InvoiceStatus({ status }: { status: Invoice['status'] }) {
  const classes = {
    pending: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300',
    verified: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-300',
    matched: 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-[#67c6df]',
    rejected: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300',
  }[status]

  return <span className={`inline-flex border px-2 py-0.5 text-xs ${classes}`}>{invoiceStatusLabel(status)}</span>
}

function workspacePanelClassName() {
  return 'border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#141b23]'
}

function draftFromInvoice(invoice: Invoice): InvoiceDraft {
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

export function InputInvoiceWorkspace() {
  const navigate = useNavigate()
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId)
  const selectedCompany = useCompanyStore((state) => state.companies.find((company) => company.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId)
  const [activeTab, setActiveTab] = useState<InvoiceTab>('ledger')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [notice, setNotice] = useState<string | null>(null)
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null)
  const [showEditor, setShowEditor] = useState(false)
  const [draft, setDraft] = useState<InvoiceDraft>(emptyInvoiceDraft)
  const [lineDrafts, setLineDrafts] = useState<InvoiceLineDraft[]>([emptyInvoiceLineDraft()])
  const [saving, setSaving] = useState(false)
  const [taxHistoryInvoice, setTaxHistoryInvoice] = useState<Invoice | null>(null)
  const [taxEvents, setTaxEvents] = useState<InvoiceTaxEvent[]>([])
  const [taxEventsLoading, setTaxEventsLoading] = useState(false)
  const [showStagedInvoices, setShowStagedInvoices] = useState(false)
  const [invoicePoolCursor, setInvoicePoolCursor] = useState<string | undefined>()
  const [syncingInvoicePool, setSyncingInvoicePool] = useState(false)
  const periods = usePeriodStore(state => state.periods)
  const setCurrentPeriod = usePeriodStore(state => state.setCurrentPeriod)
  const currentPeriod = periods.find(period => period.id === currentPeriodId && period.company_id === companyId)
  const queryScope = JSON.stringify([companyId, currentPeriod?.id, 'input'])
  const [editorScope, setEditorScope] = useState<string | null>(null)
  const [viewInvoice, setViewInvoice] = useState<Invoice | null>(null)
  const [taxError, setTaxError] = useState<string | null>(null)
  const editRequest = useRef(0)
  const taxRequest = useRef(0)
  const periodLabel = currentPeriod ? `${currentPeriod.period_year}-${String(currentPeriod.period_month).padStart(2, '0')}` : ''

  const { rows: invoices, loading, ready, error: readError, refresh, isCurrent, captureScope } = useScopedCollection<Invoice>(queryScope, async () => {
    const result = await invoiceApi.getAll(companyId, 'input', currentPeriod.id)
    if (!result.success) throw new Error(result.error || '读取进项发票失败')
    return validateInvoiceCollection(result.data || [], { companyId, periodId: currentPeriod.id, type: 'input' })
  }, Boolean(companyId && currentPeriod))
  const { rows: stagedInvoices, ready: stagedReady, error: stagedError, refresh: refreshStagedInvoices } = useScopedCollection<ExternalInvoiceSyncItem>(queryScope + '-staging', async () => {
    const result = await automationApi.getExternalInvoiceSyncItems({ companyId, reviewStatus: 'pending_review' })
    if (!result.success) throw new Error(result.error || '读取票池待复核资料失败')
    return validateScopedIds(result.data || [], companyId)
  }, Boolean(companyId && currentPeriod))
  const writable = ready && currentPeriod?.status === 'open'
  const [batchScope, setBatchScope] = useState<ReturnType<typeof captureScope> | null>(null)
  const closeBatch = useCallback(() => setBatchScope(null), [])
  useEffect(() => {
    editRequest.current += 1; taxRequest.current += 1
    setShowEditor(false); setEditingInvoice(null); setViewInvoice(null); setTaxHistoryInvoice(null)
    setTaxEvents([]); setTaxError(null); setTaxEventsLoading(false)
    setPage(1); setNotice(null); setSaving(false); setInvoicePoolCursor(undefined); setShowStagedInvoices(false); setSyncingInvoicePool(false)
  }, [queryScope])

  const syncInvoicePool = async () => {
    const expected = captureScope()
    if (!writable || !periodLabel) {
      setNotice('请先选择账套和开放账期，再同步发票票池。')
      return
    }
    if (!isTauri) {
      setNotice('真实发票池同步仅支持桌面版；浏览器预览不会连接票池或生成正式发票。')
      return
    }
    const authorizations = await automationApi.getAdapterAuthorizations({ companyId, adapterType: 'invoice_pool' })
    if (!isCurrent(expected)) return
    const authorization = authorizations.success
      ? authorizations.data?.find((item) => item.authStatus === 'authorized' && /票池|发票|invoice/i.test(item.capabilityScope || ''))
      : undefined
    if (!authorization) {
      setNotice('没有已验证且具备发票同步能力的票池渠道，请先到“设置 > 授权中心”配置并验证。')
      return
    }
    const confirmed = await confirmAction(`确认通过已验证渠道“${authorization.adapterCode}”同步 ${periodLabel} 进项发票？外部数据只进入待复核区，不会直接生成正式发票或凭证。`)
    if (!confirmed || !isCurrent(expected)) return
    setSyncingInvoicePool(true)
    const result = await automationApi.syncExternalInvoicePool({
      companyId,
      authorizationId: authorization.id,
      period: periodLabel,
      sourceCursor: invoicePoolCursor,
      syncConfirmed: true,
    })
    if (!isCurrent(expected)) return
    setSyncingInvoicePool(false)
    if (!result.success || !result.data) {
      setNotice(`同步发票票池失败：${result.error || '未知错误'}`)
      return
    }
    setInvoicePoolCursor(result.data.nextCursor || undefined)
    setShowStagedInvoices(true)
    setNotice(`票池同步完成：待复核 ${result.data.stagedCount} 张，重复 ${result.data.duplicateCount} 张；未生成凭证。`)
    await refreshStagedInvoices()
  }

  const reviewStagedInvoice = async (item: ExternalInvoiceSyncItem, action: 'import' | 'reject') => {
    if (!writable || !stagedReady) return
    const expected = captureScope()
    const confirmed = await confirmAction(action === 'import'
      ? `确认将票池发票 ${item.invoiceNo} 导入为本地待认证发票？不会自动认证、抵扣或生成凭证。`
      : `确认驳回票池发票 ${item.invoiceNo}？`)
    if (!confirmed || !isCurrent(expected)) return
    const result = action === 'import'
      ? await automationApi.importExternalInvoiceSyncItem({ companyId, itemId: item.id, reviewConfirmed: true, reviewNote: '进项发票工作台人工复核导入' })
      : await automationApi.rejectExternalInvoiceSyncItem({ companyId, itemId: item.id, reviewConfirmed: true, reviewNote: '进项发票工作台人工复核驳回' })
    if (!isCurrent(expected)) return
    if (!result.success) {
      setNotice(`${action === 'import' ? '导入' : '驳回'}票池发票失败：${result.error || '未知错误'}`)
      return
    }
    setNotice(action === 'import'
      ? `票池发票 ${item.invoiceNo} 已导入待认证台账；未自动认证、抵扣或生成凭证。`
      : `票池发票 ${item.invoiceNo} 已驳回并留痕。`)
    await Promise.all([refresh(), refreshStagedInvoices()])
  }

  const visibleInvoices = useMemo(() => {
    const normalizedKeyword = keyword.trim().toLowerCase()
    return invoices.filter((invoice) => {
      const inTab = activeTab === 'ledger'
        || (activeTab === 'pending' && invoice.status === 'pending')
        || (activeTab === 'verified' && ['verified', 'matched'].includes(invoice.status))
        || (activeTab === 'exceptions' && invoice.status === 'rejected')
      const text = [invoice.invoiceNo, invoice.invoiceCode, invoice.sellerName, invoice.sellerTaxId, invoice.remarks]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return inTab && (!normalizedKeyword || text.includes(normalizedKeyword))
    })
  }, [activeTab, invoices, keyword])
  const pagination = useMemo(() => paginateOperationalRows(visibleInvoices, page, pageSize), [page, pageSize, visibleInvoices])
  const ruleBatch = useLedgerRuleBatch({
    mode: 'input_invoice', scope: { companyId: selectedCompanyId || '', periodId: currentPeriod?.id || '', period: periodLabel, endDate: currentPeriod?.end_date || '' },
    rows: pagination.rows, enabled: Boolean(selectedCompanyId && writable && !saving),
    selectionKey: JSON.stringify([queryScope, activeTab, page, pageSize, keyword]), onNotice: setNotice, refresh,
  })

  const metrics = useMemo(() => ({
    taxAmount: invoices.filter((invoice) => ['verified', 'matched'].includes(invoice.status)).reduce((total, invoice) => total + invoice.taxAmount, 0),
    pending: invoices.filter((invoice) => invoice.status === 'pending').length,
    exceptions: invoices.filter((invoice) => invoice.status === 'rejected').length,
  }), [invoices])

  const openCreate = () => {
    if (!writable) return
    setEditorScope(queryScope); setNotice(null)
    setEditingInvoice(null)
    setDraft({ ...emptyInvoiceDraft, buyerName: selectedCompany?.name || '' })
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
      setNotice('当前账套或账期不可写，请重新查询后再维护进项发票。')
      return
    }
    const amount = Number(draft.amount)
    const taxAmount = Number(draft.taxAmount || 0)
    const taxRate = Number(draft.taxRate || 0)
    if (!draft.invoiceNo.trim() || !draft.invoiceDate || !Number.isFinite(amount) || amount <= 0 || !Number.isFinite(taxAmount) || taxAmount < 0 || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      setNotice('请填写发票号码、开票日期以及有效的金额、税额和税率。')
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
      invoiceType: 'input' as const,
      invoiceNo: draft.invoiceNo.trim(),
      invoiceCode: draft.invoiceCode.trim() || undefined,
      invoiceDate: draft.invoiceDate,
      amount,
      taxAmount,
      taxRate: taxRate / 100,
      sellerName: draft.sellerName.trim() || undefined,
      sellerTaxId: draft.sellerTaxId.trim() || undefined,
      buyerName: draft.buyerName.trim() || undefined,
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
      setNotice(`${editingInvoice ? '更新' : '新增'}进项发票失败：${headerResult.error || '未知错误'}`)
      return
    }
    setSaving(false)
    setShowEditor(false)
    setNotice(editingInvoice ? '进项发票及明细已更新。' : '进项发票及明细已登记，待人工认证复核。')
    await refresh()
  }

  const markVerified = async (invoice: Invoice) => {
    if (!writable || invoice.companyId !== companyId) return
    const expected = captureScope()
    const result = await invoiceApi.createTaxEvent(invoice.id, companyId, {
      eventType: 'certification_review_passed',
      deductionPeriod: periodLabel || undefined,
      deductibleTaxAmount: invoice.taxAmount,
      source: '人工认证复核',
      remarks: '本地复核记录，不代表税务机关认证、勾选或申报结果。',
    })
    if (!isCurrent(expected)) return
    if (!result.success) {
      setNotice(`登记认证复核失败：${result.error || '未知错误'}`)
      return
    }
    setNotice(`发票 ${invoice.invoiceNo} 已追加本地认证复核记录；未向税务机关提交。`)
    await refresh()
  }

  const openTaxHistory = async (invoice: Invoice) => {
    if (!ready) return
    const expected = captureScope(); const request = ++taxRequest.current
    setNotice(null); setTaxHistoryInvoice(invoice); setTaxEvents([]); setTaxError(null); setTaxEventsLoading(true)
    try {
      const result = await invoiceApi.getTaxEvents(invoice.id, companyId)
      if (!isCurrent(expected) || taxRequest.current !== request) return
      if (!result.success) throw new Error(result.error || '读取税务历史失败')
      const events = validateScopedIds(result.data || [], companyId)
      if (events.some(event => event.invoiceId !== invoice.id)) throw new Error('税务历史不属于当前发票')
      setTaxEvents(events)
    } catch (error) { if (isCurrent(expected) && taxRequest.current === request) setTaxError(String(error)) }
    finally { if (isCurrent(expected) && taxRequest.current === request) setTaxEventsLoading(false) }
  }

  const saveTaxEvent = async (eventType: InvoiceTaxEventType, deductionPeriod: string, deductibleTaxAmount: number, source: string, remarks: string) => {
    if (!writable || !taxHistoryInvoice || taxError || taxEventsLoading) return false
    const expected = captureScope()
    const result = await invoiceApi.createTaxEvent(taxHistoryInvoice.id, companyId, {
      eventType,
      deductionPeriod: deductionPeriod || undefined,
      deductibleTaxAmount,
      source,
      remarks: remarks || undefined,
    })
    if (!isCurrent(expected)) return false
    if (!result.success) {
      setNotice(`登记进项税处理失败：${result.error || '未知错误'}`)
      return false
    }
    taxRequest.current += 1
    setTaxHistoryInvoice(null)
    setNotice('进项税处理记录已追加并写入操作审计。')
    await refresh()
    return true
  }

  const deleteInvoice = async (invoice: Invoice) => {
    if (!writable || invoice.status !== 'pending') return
    const expected = captureScope()
    if (!await confirmAction({ title: '删除确认', confirmLabel: '确认删除', tone: 'danger', message: `确认删除待认证进项发票 ${invoice.invoiceNo}？此操作会同步删除其明细。` })) return
    if (!isCurrent(expected)) return
    const result = await invoiceApi.delete(invoice.id, companyId)
    if (!isCurrent(expected)) return
    if (!result.success) {
      setNotice(`删除进项发票失败：${result.error || '未知错误'}`)
      return
    }
    setNotice(`待认证进项发票 ${invoice.invoiceNo} 已删除并写入操作审计。`)
    await refresh()
  }

  const renderActions = (invoice: Invoice) => (
    <div className="flex flex-wrap justify-end gap-1">
      {invoice.status === 'pending' && <button type="button" disabled={!writable || saving} title="认证复核" aria-label="认证复核" onClick={() => void markVerified(invoice)} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-emerald-300 bg-white text-xs text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-[#141b23] dark:text-emerald-300 dark:hover:bg-emerald-950/30"><BadgeCheck className="h-3.5 w-3.5" /></button>}
      {invoice.status === 'verified' && <button type="button" disabled={!writable || saving} title="新建凭证" aria-label="新建凭证" onClick={() => navigate(buildVoucherSourcePath({ kind: 'invoice', id: invoice.id }))} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#b7d5df] bg-[#e9f3f6]/70 text-xs text-[#145369] hover:bg-[#e9f3f6] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]"><FileText className="h-3.5 w-3.5" /></button>}
      {invoice.status === 'pending' && <button type="button" disabled={!writable || saving} title="编辑" aria-label="编辑" onClick={() => void openEdit(invoice)} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><Pencil className="h-3.5 w-3.5" /></button>}
      <RowActionMenu label={`发票 ${invoice.invoiceNo} 更多操作`} items={[
        { id: 'tax-history', label: '税务记录', onClick: () => void openTaxHistory(invoice) },
        { id: 'matching', label: '凭证匹配', onClick: () => navigate('/matching') },
        ...(invoice.status === 'pending' ? [{ id: 'delete', label: '删除进项发票', tone: 'danger' as const, disabled: !writable || saving, onClick: () => void deleteInvoice(invoice) }] : []),
      ]} />
    </div>
  )

  return (
    <main className="min-w-0 text-slate-900 dark:text-slate-100">
      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]" data-operational-export-root>
        <header className="flex flex-col gap-2 border-b border-slate-200 px-3 py-1.5 dark:border-[#26303d] lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />
            <h1 className="text-base font-semibold">进项发票</h1>
            <span className="min-w-0 break-words text-xs text-slate-600 dark:text-slate-400">{selectedCompany?.name}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <WorkspaceRulesButton><p>票池记录复核并导入后仍为待认证。认证和抵扣变更可从发票的税务记录查看。</p></WorkspaceRulesButton>
            <OperationalExportActions sourceResource="invoices" title="进项发票清单" companyName={selectedCompany?.name} periodLabel={periodLabel} disabled={!ready} exportHeaders={['开票日期', '发票号码', '销售方', '不含税金额', '税额', '认证状态', '业务备注']} exportRows={visibleInvoices.map((invoice) => [invoice.invoiceDate, invoice.invoiceNo, invoice.sellerName || '待补销售方', invoice.amount, invoice.taxAmount, invoiceStatusLabel(invoice.status), invoice.remarks || ''])} onNotice={setNotice} />
            <button type="button" onClick={() => navigate('/ai/suggestions')} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:border-[#67c6df] dark:hover:text-[#67c6df]"><Bot className="h-3.5 w-3.5" />AI 建议</button>
            <button type="button" onClick={() => void syncInvoicePool()} disabled={!writable || syncingInvoicePool} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:border-[#145369] hover:text-[#145369] disabled:opacity-60 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200"><CloudDownload className="h-3.5 w-3.5" />{syncingInvoicePool ? '同步中...' : invoicePoolCursor ? '继续同步票池' : '同步票池'}</button>
            <button type="button" onClick={() => setShowStagedInvoices((value) => !value)} className="inline-flex h-8 items-center gap-1 rounded-md border border-amber-300 bg-amber-50/70 px-2.5 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300"><ClipboardCheck className="h-3.5 w-3.5" />票池待复核 {stagedInvoices.length}</button>
            <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><RefreshCw className="h-3.5 w-3.5" />刷新</button>
            <BatchImportButton disabled={!selectedCompanyId || !writable} onClick={() => setBatchScope(captureScope())} />
            {ruleBatch.controls}
            <button type="button" onClick={openCreate} disabled={!writable} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50 dark:bg-[#1e738e] dark:hover:bg-[#2487a6]"><FilePlus2 className="h-3.5 w-3.5" />登记进项票</button>
          </div>
        </header>

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-200 px-3 py-1 dark:border-[#26303d]">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <select aria-label="进项发票账期" value={currentPeriod?.id || ''} onChange={event => setCurrentPeriod(event.target.value)} className="h-8 max-w-full rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-[#344254] dark:bg-[#0e131a]"><option value="" disabled>选择账期</option>{periods.filter(period => period.company_id === companyId).map(period => <option key={period.id} value={period.id}>{period.period_year}-{String(period.period_month).padStart(2, '0')}{period.status === 'open' ? '' : ' · 已结账'}</option>)}</select>
            <div className="inline-flex flex-wrap rounded-md border border-slate-200 bg-slate-50 p-0.5 dark:border-[#344254] dark:bg-[#0e131a]">{tabs.map((tab) => <button key={tab.id} type="button" onClick={() => { setActiveTab(tab.id); setPage(1) }} className={`h-7 rounded px-2.5 text-xs font-medium ${activeTab === tab.id ? 'bg-white text-[#145369] dark:bg-[#141b23] dark:text-[#67c6df]' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'}`}>{tab.label}</button>)}</div>
            <label className="relative block w-full sm:w-56"><Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" /><input type="search" aria-label="搜索进项发票" value={keyword} onChange={(event) => { setKeyword(event.target.value); setPage(1) }} placeholder="搜索发票号码、销方或备注" className="h-8 w-full rounded-md border border-slate-300 bg-white pl-8 pr-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100" /></label>
          </div>
          {ready && <dl className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            <Metric label="进项发票" value={`${invoices.length} 张`} />
            <Metric label="已复核票面税额" value={formatCurrency(metrics.taxAmount)} tone="text-emerald-700 dark:text-emerald-400" />
            <Metric label="待认证" value={`${metrics.pending} 张`} tone="text-amber-700 dark:text-amber-400" />
            <Metric label="异常票" value={`${metrics.exceptions} 张`} tone="text-rose-700 dark:text-rose-400" />
          </dl>}
        </div>

        {readError && <p role="alert" className="p-4 text-xs text-red-700 dark:text-red-300">读取进项发票失败：{readError}</p>}
        {!currentPeriod && <p className="p-4 text-xs">请选择当前账套的账期。</p>}
        {notice && <div className="border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-sky-200">{notice}</div>}
        {showStagedInvoices && (
          <section className="border-b border-amber-200 bg-amber-50/40 p-3 dark:border-amber-900/70 dark:bg-amber-950/10" aria-label="票池待复核">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div><h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">票池待复核</h2><p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">逐张核对销方、号码、日期和金额后再导入；导入后仍为待认证发票。</p></div>
              <button type="button" onClick={() => setShowStagedInvoices(false)} className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100">收起</button>
            </div>
            {stagedError ? <p role="alert" className="py-3 text-xs text-red-700 dark:text-red-300">{stagedError}<button type="button" onClick={() => void refreshStagedInvoices()} className="ml-3 underline">重试票池</button></p> : !stagedReady ? <p className="py-3 text-xs">正在读取票池资料...</p> : stagedInvoices.length === 0 ? <p className="border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">当前没有待复核的票池发票。</p> : (
              <div className="grid gap-2 lg:grid-cols-2">
                {stagedInvoices.map((item) => (
                  <article key={item.id} className="rounded-lg border border-slate-200 bg-white p-3 text-xs dark:border-[#26303d] dark:bg-[#141b23]">
                    <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="font-mono font-medium text-slate-900 dark:text-slate-100">{item.invoiceNo}</p><p className="mt-1 truncate text-slate-500 dark:text-slate-400">{item.sellerName || '未返回销售方'} · {item.invoiceDate}</p></div><span className="shrink-0 font-medium tabular-nums text-slate-900 dark:text-slate-100">{formatCurrency(item.totalAmount)}</span></div>
                    <div className="mt-2 grid grid-cols-3 gap-2 text-slate-500 dark:text-slate-400"><span>金额 {formatCurrency(item.amount)}</span><span>税额 {formatCurrency(item.taxAmount)}</span><span>币种 {item.currency}</span></div>
                    <div className="mt-3 flex justify-end gap-2"><button type="button" onClick={() => void reviewStagedInvoice(item, 'reject')} className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-300 px-2 text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/30"><X className="h-3.5 w-3.5" />驳回</button><button type="button" onClick={() => void reviewStagedInvoice(item, 'import')} className="inline-flex h-7 items-center gap-1 rounded-md bg-[#145369] px-2 text-white hover:bg-[#0f4052]"><Check className="h-3.5 w-3.5" />复核并导入</button></div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}
        {!companyId && <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">请选择账套后查看或登记进项发票。</div>}
        {companyId && loading && <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">正在读取进项发票...</div>}
        {ready && <>
          <InvoiceLedgerTable rows={pagination.rows} type="input" selection={ruleBatch.selection} status={invoice => <InvoiceStatus status={invoice.status} />} actions={renderActions} onView={setViewInvoice} />
          {visibleInvoices.length === 0 && <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">当前范围没有进项发票。</div>}
          <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1) }} />
        </>}
      </section>

      {viewInvoice && viewInvoice.companyId === companyId && viewInvoice.periodId === currentPeriod?.id && <InvoiceDocument invoice={viewInvoice} onClose={() => setViewInvoice(null)} />}
      {ruleBatch.dialog}
      {batchScope && selectedCompanyId && currentPeriod && isCurrent(batchScope) && <StructuredBatchImportDialog
        mode="input_invoice" companyId={selectedCompanyId} periodId={currentPeriod.id} periodLabel={periodLabel}
        isCurrent={() => writable && isCurrent(batchScope)} onClose={closeBatch}
        onComplete={message => { closeBatch(); setNotice(message); void refresh() }}
      />}
      {showEditor && editorScope === queryScope && <InvoiceEditor draft={draft} lineDrafts={lineDrafts} editing={Boolean(editingInvoice)} saving={saving} notice={notice} onChange={setDraft} onLinesChange={setLineDrafts} onClose={() => setShowEditor(false)} onSubmit={saveInvoice} />}
      {taxHistoryInvoice && <TaxHistoryDialog invoice={taxHistoryInvoice} events={taxEvents} loading={taxEventsLoading} error={taxError} notice={notice} writable={writable} onRetry={() => void openTaxHistory(taxHistoryInvoice)} defaultPeriod={periodLabel} onClose={() => { taxRequest.current += 1; setTaxHistoryInvoice(null) }} onSave={saveTaxEvent} />}
    </main>
  )
}

function Metric({ label, value, tone = 'text-slate-900 dark:text-slate-100' }: { label: string; value: string; tone?: string }) {
  return <div className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className={'break-words font-semibold tabular-nums ' + tone}>{value}</dd></div>
}

function InvoiceEditor({ draft, lineDrafts, editing, saving, notice, onChange, onLinesChange, onClose, onSubmit }: { draft: InvoiceDraft; lineDrafts: InvoiceLineDraft[]; editing: boolean; saving: boolean; notice: string | null; onChange: (draft: InvoiceDraft) => void; onLinesChange: (drafts: InvoiceLineDraft[]) => void; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const initial = useRef(JSON.stringify([draft, lineDrafts]))
  const close = async () => { if (!saving && (initial.current === JSON.stringify([draft, lineDrafts]) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的发票修改？' }))) onClose() }
  const fields: Array<{ key: keyof InvoiceDraft; label: string; type?: string; required?: boolean; min?: string; step?: string; span?: boolean }> = [
    { key: 'invoiceNo', label: '发票号码', required: true }, { key: 'invoiceCode', label: '发票代码' }, { key: 'invoiceDate', label: '开票日期', type: 'date', required: true }, { key: 'amount', label: '不含税金额', type: 'number', required: true, min: '0.01', step: '0.01' }, { key: 'taxAmount', label: '税额', type: 'number', min: '0', step: '0.01' }, { key: 'taxRate', label: '税率（%）', type: 'number', min: '0', step: '0.01' }, { key: 'sellerName', label: '销售方名称' }, { key: 'sellerTaxId', label: '销售方税号' }, { key: 'buyerName', label: '购买方名称' }, { key: 'buyerTaxId', label: '购买方税号' }, { key: 'remarks', label: '业务备注', span: true },
  ]
  return <DocumentDialog title={editing ? '编辑进项发票' : '登记进项发票'} label="进项发票编辑" onClose={() => void close()} busy={saving}>
    <form onSubmit={onSubmit}>
      {notice && <p role="alert" className="border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]">{notice}</p>}
      <fieldset disabled={saving} className="min-w-0">
        <div className="grid min-w-0 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">{fields.map(field => <label key={field.key} className={'grid min-w-0 gap-1 text-xs text-slate-600 dark:text-slate-300 ' + (field.span ? 'sm:col-span-2 lg:col-span-3' : '')}><span>{field.label}{field.required ? ' *' : ''}</span><input required={field.required} type={field.type || 'text'} min={field.min} step={field.step} value={draft[field.key]} onChange={event => onChange({ ...draft, [field.key]: event.target.value })} className="h-8 min-w-0 border border-slate-300 bg-transparent px-2 text-sm text-slate-900 dark:border-[#2e3a4a] dark:text-slate-100" /></label>)}</div>
        <InvoiceLineEditor drafts={lineDrafts} onChange={onLinesChange} headerAmount={draft.amount} headerTaxAmount={draft.taxAmount} disabled={saving} />
      </fieldset>
      <footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]"><button type="button" disabled={saving} onClick={() => void close()} className="h-8 rounded-md border border-slate-300 px-3 text-xs hover:bg-slate-50 dark:border-[#2d3a4b] dark:hover:bg-[#222c3a]">取消</button><button disabled={saving} type="submit" className="h-8 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-60">{saving ? '保存中...' : editing ? '保存修改' : '登记发票'}</button></footer>
    </form>
  </DocumentDialog>
}

function taxEventLabel(type: InvoiceTaxEventType) {
  return { certification_review_passed: '认证复核通过', deduction_declared: '抵扣申报记录', deduction_transferred_out: '进项税额转出', not_deductible: '确认不抵扣' }[type]
}

function TaxHistoryDialog({ invoice, events, loading, error, writable, onRetry, notice, defaultPeriod, onClose, onSave }: { invoice: Invoice; events: InvoiceTaxEvent[]; loading: boolean; error: string | null; writable: boolean; onRetry: () => void; notice: string | null; defaultPeriod: string; onClose: () => void; onSave: (eventType: InvoiceTaxEventType, deductionPeriod: string, deductibleTaxAmount: number, source: string, remarks: string) => Promise<boolean> }) {
  const [eventType, setEventType] = useState<InvoiceTaxEventType>(invoice.status === 'pending' ? 'certification_review_passed' : 'deduction_declared')
  const [deductionPeriod, setDeductionPeriod] = useState(defaultPeriod)
  const [amount, setAmount] = useState(String(invoice.taxAmount))
  const [source, setSource] = useState('人工复核')
  const [remarks, setRemarks] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const value = Number(amount)
    if (!Number.isFinite(value) || value < 0 || value > invoice.taxAmount) return
    setSaving(true)
    const saved = await onSave(eventType, deductionPeriod, value, source.trim(), remarks.trim())
    setSaving(false)
    if (saved) setRemarks('')
  }
  return <DocumentDialog title={'认证与抵扣历史 · ' + invoice.invoiceNo} label="进项税务记录" onClose={onClose} busy={saving} width="max-w-3xl">
    <p className="px-4 py-2 text-xs text-slate-600 dark:text-slate-400">追加式本地记录不可修改或删除，也不代表税务机关受理结果。</p>
    {notice && <p role="status" className="px-4 py-2 text-xs">{notice}</p>}
    {error && <p role="alert" className="px-4 py-3 text-xs text-red-700 dark:text-red-300">{error}<button type="button" onClick={onRetry} className="ml-3 underline">重试历史</button></p>}
    <form onSubmit={submit}><fieldset disabled={saving || loading || Boolean(error) || !writable} className="grid min-w-0 gap-3 border-b border-slate-200 p-4 text-xs sm:grid-cols-2 dark:border-[#26303d]">
      <label className="grid gap-1">处理类型<select value={eventType} onChange={event => setEventType(event.target.value as InvoiceTaxEventType)} className="h-8 border border-slate-300 bg-transparent px-2 dark:border-[#2e3a4a]">{invoice.status === 'pending' ? <option value="certification_review_passed">认证复核通过</option> : <><option value="deduction_declared">抵扣申报记录</option><option value="deduction_transferred_out">进项税额转出</option><option value="not_deductible">确认不抵扣</option></>}</select></label>
      <label className="grid gap-1">所属期<input type="month" value={deductionPeriod} onChange={event => setDeductionPeriod(event.target.value)} className="h-8 min-w-0 border border-slate-300 bg-transparent px-2 dark:border-[#2e3a4a]" /></label>
      <label className="grid gap-1">本次税额<input required type="number" min="0" max={invoice.taxAmount} step="0.01" value={amount} onChange={event => setAmount(event.target.value)} className="h-8 min-w-0 border border-slate-300 bg-transparent px-2 dark:border-[#2e3a4a]" /></label>
      <label className="grid gap-1">来源<input required value={source} onChange={event => setSource(event.target.value)} className="h-8 min-w-0 border border-slate-300 bg-transparent px-2 dark:border-[#2e3a4a]" /></label>
      <label className="grid gap-1 sm:col-span-2">备注<input value={remarks} onChange={event => setRemarks(event.target.value)} className="h-8 min-w-0 border border-slate-300 bg-transparent px-2 dark:border-[#2e3a4a]" /></label>
      <div className="flex justify-end sm:col-span-2"><button type="submit" className="h-8 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-60">{saving ? '保存中...' : '追加记录'}</button></div>
    </fieldset></form>
    <div className="divide-y divide-slate-200 px-4 text-xs dark:divide-[#26303d]">{loading ? <p className="py-4">正在读取历史...</p> : !error && events.length === 0 ? <p className="py-4 text-slate-600 dark:text-slate-400">暂无认证或抵扣历史。</p> : events.map(event => <article key={event.id} className="grid min-w-0 gap-2 py-3 sm:grid-cols-[10rem_7rem_minmax(0,1fr)]"><div><p className="font-medium">{taxEventLabel(event.eventType)}</p><p className="mt-1 text-slate-600 dark:text-slate-400">{event.occurredAt.slice(0, 19).replace('T', ' ')}</p></div><div>{event.deductionPeriod || '未指定期间'}<p className="mt-1">{formatCurrency(event.deductibleTaxAmount)}</p></div><div className="break-words">{event.source} · {event.operator}<p className="mt-1 text-slate-600 dark:text-slate-400">{event.remarks || '无备注'}</p></div></article>)}</div>
  </DocumentDialog>
}
