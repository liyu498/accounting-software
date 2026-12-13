import { BadgeCheck, Bot, Check, Combine, Copy, FilePlus2, FileText, FileUp, MessageSquarePlus, RefreshCw, RotateCcw, Search, SlidersHorizontal, Trash2, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherImportDialog } from '../../components/operations/VoucherImportDialog'
import { DetailDrawer } from '../../components/ui/DetailDrawer'
import { RowActionMenu } from '../../components/ui/RowActionMenu'
import { loadBrowserPreviewBusinessTags, loadBrowserPreviewVoucherTagIds } from '../../lib/browserPreviewBusinessTags.js'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import {copyAttachmentAssociations} from '../../lib/attachmentOriginals'
import { invoke, isTauri } from '../../lib/tauri'
import { foreignCurrencyDescription } from '../../lib/foreignCurrencyAmount.js'
import { createVoucherAnnotationPayloads } from '../../lib/voucherAnnotationWorkflow.js'
import { createMergedVoucherDraft } from '../../lib/voucherMergeWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { usePermission } from '../../lib/usePermission'
import { filterVoucherList, sortVoucherList } from '../../lib/voucherListFilters.js'
import { useBusinessTagStore, type BusinessTag } from '../../stores/businessTagStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'
import { readVoucherCollection, useVoucherStore, type Voucher } from '../../stores/voucherStore'

type VoucherTab = 'all' | 'draft' | 'approved' | 'unbalanced'
type AttachmentFilter = 'all' | 'with' | 'without'
type VoucherSortMode = 'date-desc' | 'date-asc' | 'number-asc' | 'number-desc' | 'amount-desc' | 'amount-asc' | 'created-desc'

const tabs: Array<{ id: VoucherTab; label: string }> = [
  { id: 'all', label: '全部凭证' },
  { id: 'draft', label: '待审核' },
  { id: 'approved', label: '已审核' },
  { id: 'unbalanced', label: '待平衡' },
]

function formatCurrency(value: number) {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 2,
  }).format(value)
}

function isBalanced(voucher: Voucher) {
  return Math.abs(voucher.total_debit - voucher.total_credit) < 0.005
}

function statusLabel(status: string) {
  if (status === 'approved') return '已审核'
  if (status === 'reversed') return '已红冲'
  if (status === 'draft') return '待审核'
  return status || '未知'
}

function statusClass(status: string) {
  if (status === 'approved') return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-300'
  if (status === 'reversed') return 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300'
  return 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300'
}

function panelClassName() {
  return 'overflow-hidden rounded-lg border border-slate-200 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]'
}

export function VoucherWorkspace() {
  const navigate = useNavigate()
  const { canEdit } = usePermission()
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId)
  const selectedCompany = useCompanyStore((state) => state.companies.find((company) => company.id === state.selectedCompanyId))
  const periods = usePeriodStore((state) => state.periods)
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId)
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const browserPreviewPeriod = useMemo(() => isTauri ? undefined : loadBrowserPreviewOpenPeriod(companyId), [companyId])
  const period = periods.find((item) => item.id === currentPeriodId && item.company_id === companyId) || browserPreviewPeriod
  const periodId = period?.id || null
  const setCurrentPeriod = usePeriodStore(state => state.setCurrentPeriod)
  const periodLabel = previewPeriodLabel(period) || '未选择账期'
  const periodClosed = period?.status === 'closed'

  const fetchBusinessTags = useCallback((companyId: string) => invoke<BusinessTag[]>('get_business_tags', { companyId }), [])
  const fetchVoucherTagIds = useCallback((voucherId: string, companyId: string) => invoke<string[]>('get_voucher_tag_ids', { voucherId, companyId }), [])
  const replaceVoucherTags = useBusinessTagStore((state) => state.replaceVoucherTags)
  const approveVoucher = useVoucherStore((state) => state.approveVoucher)
  const reverseApproveVoucher = useVoucherStore((state) => state.reverseApproveVoucher)
  const reverseVoucher = useVoucherStore((state) => state.reverseVoucher)
  const copyVoucher = useVoucherStore((state) => state.copyVoucher)
  const deleteVoucher = useVoucherStore((state) => state.deleteVoucher)
  const batchApprove = useVoucherStore((state) => state.batchApprove)
  const batchReverseApprove = useVoucherStore((state) => state.batchReverseApprove)
  const reorganizeNumbers = useVoucherStore((state) => state.reorganizeNumbers)
  const addVoucherAnnotation = useVoucherStore((state) => state.addVoucherAnnotation)
  const addVoucher = useVoucherStore((state) => state.addVoucher)

  const [loadedVouchers, setVouchers] = useState<Voucher[]>([])
  const [activeTab, setActiveTab] = useState<VoucherTab>('all')
  const [keyword, setKeyword] = useState('')
  const [showFilters, setShowFilters] = useState(false)
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [accountKeyword, setAccountKeyword] = useState('')
  const [tagName, setTagName] = useState('')
  const [attachmentFilter, setAttachmentFilter] = useState<AttachmentFilter>('all')
  const [sortMode, setSortMode] = useState<VoucherSortMode>('date-desc')
  const [showOriginalCurrency, setShowOriginalCurrency] = useState(false)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [selectedVoucherIds, setSelectedIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [actionId, setActionId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [showImportDialog, setShowImportDialog] = useState(false)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [showAnnotationEditor, setShowAnnotationEditor] = useState(false)
  const [annotationDraft, setAnnotationDraft] = useState('')
  const [previewBusinessTags, setPreviewBusinessTags] = useState<BusinessTag[]>([])
  const [previewVoucherTagIds, setPreviewVoucherTagIds] = useState<Record<string, string[]>>({})
  const dataScope = JSON.stringify([companyId, periodId])
  const scopeRef = useRef(dataScope)
  scopeRef.current = dataScope
  const requestRef = useRef(0)
  const actionRequest = useRef(0)
  const [loadedScope, setLoadedScope] = useState<string | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const filterError = startDate && endDate && startDate > endDate ? '开始日期不能晚于结束日期。' : null
  const dataReady = loadedScope === dataScope && !loading && !readError
  const vouchers = useMemo(() => dataReady ? loadedVouchers : [], [dataReady, loadedVouchers])
  const previewVoucher = vouchers.find(voucher => voucher.id === previewId)

  const refresh = useCallback(async () => {
    const request = ++requestRef.current
    const active = () => scopeRef.current === dataScope && requestRef.current === request
    setVouchers([])
    setLoadedScope(null)
    setReadError(null)
    setSelectedIds([])
    if (!companyId || !periodId) {
      setVouchers([])
      setSelectedIds([])
      setPreviewBusinessTags([])
      setPreviewVoucherTagIds({})
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const result = await readVoucherCollection({ company_id: companyId, period_id: periodId }, active)
      if (!active()) return
      if (isTauri) {
        const tags = await fetchBusinessTags(companyId)
        const links: Record<string, string[]> = {}
        for (let offset = 0; offset < result.length; offset += 16) {
          if (!active()) return
          const batch = await Promise.all(result.slice(offset, offset + 16).map(async voucher => [voucher.id, await fetchVoucherTagIds(voucher.id, companyId)] as const))
          Object.assign(links, Object.fromEntries(batch))
        }
        if (!active()) return
        setPreviewBusinessTags(tags)
        setPreviewVoucherTagIds(links)
      } else {
        setPreviewBusinessTags(loadBrowserPreviewBusinessTags(companyId))
        setPreviewVoucherTagIds(Object.fromEntries(result.map((voucher) => [voucher.id, loadBrowserPreviewVoucherTagIds(voucher.id, companyId)])))
      }
      if (active()) setVouchers(result)
    } catch (error) {
      if (active()) setReadError(`读取凭证失败：${String(error)}`)
    } finally {
      if (active()) { setLoading(false); setLoadedScope(dataScope) }
    }
  }, [companyId, dataScope, fetchBusinessTags, fetchVoucherTagIds, periodId])

  useEffect(() => {
    setPage(1)
    setNotice(null)
    setActionId(null)
    setShowAnnotationEditor(false)
    setAnnotationDraft('')
    setShowImportDialog(false)
    setPreviewId(null)
    actionRequest.current += 1
    void refresh()
  }, [refresh])

  useEffect(() => () => { requestRef.current += 1; actionRequest.current += 1 }, [])
  useEffect(() => { setSelectedIds([]) }, [activeTab, keyword, startDate, endDate, accountKeyword, tagName, attachmentFilter])

  const businessTags = previewBusinessTags
  const voucherTagIds = previewVoucherTagIds
  const tagNamesByVoucher = useMemo(() => Object.fromEntries(vouchers.map((voucher) => [
    voucher.id,
    (voucherTagIds[voucher.id] || []).map((tagId) => businessTags.find((tag) => tag.id === tagId)?.name).filter((name): name is string => Boolean(name)),
  ])), [businessTags, voucherTagIds, vouchers])
  const availableTagNames = useMemo(() => Array.from(new Set(Object.values(tagNamesByVoucher).flat())).sort((left, right) => left.localeCompare(right, 'zh-CN')), [tagNamesByVoucher])

  const visibleVouchers = useMemo(() => filterVoucherList(vouchers, {
    tab: activeTab,
    keyword,
    startDate,
    endDate,
    accountKeyword,
    tagName,
    attachmentFilter,
  }, tagNamesByVoucher) as Voucher[], [accountKeyword, activeTab, attachmentFilter, endDate, keyword, startDate, tagName, tagNamesByVoucher, vouchers])
  const sortedVouchers = useMemo(() => sortVoucherList(visibleVouchers, sortMode) as Voucher[], [sortMode, visibleVouchers])
  const selectedIds = useMemo(() => selectedVoucherIds.filter(id => visibleVouchers.some(voucher => voucher.id === id)), [selectedVoucherIds, visibleVouchers])
  const pagination = useMemo(() => paginateOperationalRows(sortedVouchers, page, pageSize), [page, pageSize, sortedVouchers])

  const metrics = useMemo(() => ({
    drafts: vouchers.filter((voucher) => voucher.status === 'draft').length,
    approved: vouchers.filter((voucher) => voucher.status === 'approved').length,
    unbalanced: vouchers.filter((voucher) => !isBalanced(voucher)).length,
    total: vouchers.reduce((sum, voucher) => sum + voucher.total_debit, 0),
  }), [vouchers])

  const selectedDraftIds = useMemo(() => selectedIds.filter((id) => vouchers.some((voucher) => voucher.id === id && voucher.status === 'draft' && !voucher.currency_revaluation_batch_id)), [selectedIds, vouchers])
  const selectedApprovedIds = useMemo(() => selectedIds.filter((id) => vouchers.some((voucher) => voucher.id === id && voucher.status === 'approved' && !voucher.currency_revaluation_batch_id)), [selectedIds, vouchers])
  const canMutate = Boolean(companyId && periodId && !periodClosed && dataReady && !filterError && actionId === null)
  const selectAllIds = pagination.rows.filter((voucher) => !voucher.currency_revaluation_batch_id && (voucher.status === 'draft' || voucher.status === 'approved')).map((voucher) => voucher.id)
  const allVisibleSelected = selectAllIds.length > 0 && selectAllIds.every((id) => selectedIds.includes(id))

  const ensureWriteAccess = () => {
    if (!dataReady || filterError || actionId !== null) return false
    if (!companyId || !periodId) {
      setNotice('请先选择账套和账期。')
      return false
    }
    if (periodClosed) {
      setNotice('已结账账期不允许反审核；凭证新增、审核、复制、删除、红冲和断号整理均已禁用。')
      return false
    }
    return true
  }

  const runAction = async (id: string, action: () => Promise<unknown>, successMessage: string) => {
    if (!ensureWriteAccess()) return
    setActionId(id)
    const request = ++actionRequest.current
    const active = () => scopeRef.current === dataScope && actionRequest.current === request
    let message = successMessage
    try {
      await action()
    } catch (error) {
      message = `操作未全部完成：${String(error)}。请核对刷新后的凭证状态。`
    } finally {
      if (active()) {
        await refresh()
        if (active()) { setNotice(message); setActionId(null) }
      }
    }
  }

  const handleApprove = (voucher: Voucher) => {
    if (!companyId || voucher.status !== 'draft') return
    void runAction(`approve-${voucher.id}`, () => approveVoucher(voucher.id, companyId), `凭证 ${voucher.voucher_number} 已审核。`)
  }

  const handleReverseApprove = (voucher: Voucher) => {
    if (!companyId || voucher.status !== 'approved') return
    if (periodClosed) {
      setNotice('已结账账期不允许反审核。')
      return
    }
    void runAction(`reverse-approve-${voucher.id}`, () => reverseApproveVoucher(voucher.id, companyId), `凭证 ${voucher.voucher_number} 已反审核。`)
  }

  const handleCopy = (voucher: Voucher) => {
    if (!companyId) return
    void runAction(`copy-${voucher.id}`, async () => {
      const copiedVoucher = await copyVoucher(voucher.id, companyId)
      try{await copyAttachmentAssociations(
        { companyId, period: periodLabel },
        voucher.id,
        copiedVoucher.id,
      )}catch(error){navigate(`/vouchers/edit/${copiedVoucher.id}`,{state:{voucherNotice:`草稿 ${copiedVoucher.voucher_number} 已复制，电子附件关联未完成：${String(error)}。请补齐现有草稿附件，勿再次复制凭证。`,attachmentCopySources:[voucher.id]}})}
      return copiedVoucher
    }, `已从 ${voucher.voucher_number} 复制一张草稿凭证，并保留其电子附件关联。`)
  }

  const handleDelete = (voucher: Voucher) => {
    if (!companyId || voucher.status !== 'draft') return
    if (!window.confirm(`确认删除草稿凭证 ${voucher.voucher_number} 吗？删除后可在凭证回收站恢复。`)) return
    void runAction(`delete-${voucher.id}`, () => deleteVoucher(voucher.id, companyId), `草稿凭证 ${voucher.voucher_number} 已移入回收站。`)
  }

  const handleReverse = (voucher: Voucher) => {
    if (!companyId || voucher.status !== 'approved') return
    if (!window.confirm(`确认红冲凭证 ${voucher.voucher_number} 吗？红冲会创建新的反向凭证并保留留痕。`)) return
    void runAction(`reverse-${voucher.id}`, () => reverseVoucher(voucher.id, companyId), `已为 ${voucher.voucher_number} 创建红冲凭证。`)
  }

  const handleBatchApprove = () => {
    if (!companyId) return
    const selectedIds = selectedDraftIds
    if (selectedIds.length === 0) {
      setNotice('请先勾选待审核凭证。')
      return
    }
    void runAction('batch-approve', () => batchApprove(selectedIds, companyId), `已批量审核 ${selectedIds.length} 张凭证。`)
  }

  const handleBatchReverseApprove = () => {
    if (!companyId) return
    if (periodClosed) {
      setNotice('已结账账期不允许反审核。')
      return
    }
    const approvedIds = selectedApprovedIds
    if (approvedIds.length === 0) {
      setNotice('请先勾选已审核凭证。')
      return
    }
    void runAction('batch-reverse-approve', () => batchReverseApprove(approvedIds, companyId), `已批量反审核 ${approvedIds.length} 张凭证。`)
  }

  const handleBatchDelete = () => {
    if (!companyId || selectedDraftIds.length === 0) {
      setNotice('请先勾选待审核草稿凭证。')
      return
    }
    if (!window.confirm(`确认批量删除 ${selectedDraftIds.length} 张草稿凭证吗？删除后可在凭证回收站恢复。`)) return
    void runAction('batch-delete', async () => {
      const results = await Promise.allSettled(selectedDraftIds.map((id) => deleteVoucher(id, companyId)))
      const failed = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failed.length) throw new Error(`${failed.length} 张凭证删除失败：${String(failed[0].reason)}`)
    }, `已将 ${selectedDraftIds.length} 张草稿凭证移入回收站。`)
  }

  const handleMergeDrafts = async () => {
    if (!ensureWriteAccess()) return
    if (!companyId || !periodId) {
      setNotice('请先选择账套和账期。')
      return
    }
    if (selectedDraftIds.length < 2) {
      setNotice('请至少勾选两张草稿凭证后再合并。')
      return
    }
    setActionId('merge-drafts')
    const request = ++actionRequest.current
    const active = () => scopeRef.current === dataScope && actionRequest.current === request
    let savedMerge:Voucher|null=null
    try {
      const sources = selectedDraftIds
        .map((id) => vouchers.find((voucher) => voucher.id === id))
        .filter((voucher): voucher is Voucher => Boolean(voucher))
      const input = createMergedVoucherDraft(sources, 'admin')
      const merged = await addVoucher(input)
      savedMerge=merged
      for (const source of sources) {
        await copyAttachmentAssociations(
          { companyId, period: periodLabel },
          source.id,
          merged.id,
        )
      }

      const inheritedTagIds = Array.from(
        new Set(sources.flatMap((source) => voucherTagIds[source.id] || [])),
      )
      const sourceNumbers = sources.map((source) => source.voucher_number).join('、')
      const followUpWrites = [
        replaceVoucherTags(merged.id, companyId, inheritedTagIds),
        addVoucherAnnotation({
          voucherId: merged.id,
          companyId,
          content: `由 ${sourceNumbers} 非破坏性合并生成，原凭证保持不变。`,
        }),
        ...sources.map((source) => addVoucherAnnotation({
          voucherId: source.id,
          companyId,
          content: `已合并生成草稿凭证 ${merged.voucher_number}，本凭证未删除。`,
        })),
      ]
      const followUpResults = await Promise.allSettled(followUpWrites)
      const followUpFailures = followUpResults.filter((result) => result.status === 'rejected').length
      if (!active()) return
      await refresh()
      if (!active()) return
      setNotice(followUpFailures
        ? `已生成合并草稿 ${merged.voucher_number}，但有 ${followUpFailures} 项标签或批注留痕写入失败，请进入详情复核。`
        : `已将 ${sources.length} 张草稿非破坏性合并为 ${merged.voucher_number}，原凭证保持不变。`)
    } catch (error) {
      if(savedMerge&&active()){
        navigate(`/vouchers/edit/${savedMerge.id}`,{state:{voucherNotice:`合并草稿 ${savedMerge.voucher_number} 已生成，但电子附件或后续留痕未全部完成：${String(error)}。请补齐现有草稿并核对标签及批注，勿再次合并。`,attachmentCopySources:selectedDraftIds}})
        return
      }
      if (active()) { await refresh(); if (active()) setNotice(`合并凭证未全部完成：${String(error)}。请核对是否已生成草稿。`) }
    } finally {
      if (active()) setActionId(null)
    }
  }

  const handleBatchAnnotation = async () => {
    if (!dataReady || filterError || actionId !== null || selectedIds.length === 0) return
    if (!companyId) {
      setNotice('请先选择账套。')
      return
    }
    setActionId('batch-annotation')
    const request = ++actionRequest.current
    const active = () => scopeRef.current === dataScope && actionRequest.current === request
    try {
      const payloads = createVoucherAnnotationPayloads({
        voucherIds: selectedIds,
        companyId,
        content: annotationDraft,
      })
      const results = await Promise.allSettled(payloads.map((payload) => addVoucherAnnotation(payload)))
      const failed = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failed.length) throw new Error(`${failed.length} 条批注未保存：${String(failed[0].reason)}`)
      if (!active()) return
      setAnnotationDraft('')
      setShowAnnotationEditor(false)
      setNotice(`已为 ${payloads.length} 张凭证添加批注。`)
    } catch (error) {
      if (active()) setNotice(`添加批注未全部完成：${String(error)}。请在凭证日志中核对已保存的批注。`)
    } finally {
      if (active()) setActionId(null)
    }
  }

  const handleReorganizeNumbers = () => {
    if (!companyId || !periodId) return
    if (!window.confirm(`确认整理 ${periodLabel} 的凭证断号吗？系统会重新编排当前账期凭证字号。`)) return
    void runAction('reorganize', () => reorganizeNumbers(periodId, companyId), '当前账期凭证字号已整理。')
  }

  const toggleVoucher = (id: string) => {
    setSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])
  }

  const toggleAll = () => {
    setSelectedIds(current => allVisibleSelected
      ? current.filter(id => !selectAllIds.includes(id))
      : [...new Set([...current, ...selectAllIds])])
  }

  const resetFilters = () => {
    setKeyword('')
    setStartDate('')
    setEndDate('')
    setAccountKeyword('')
    setTagName('')
    setAttachmentFilter('all')
    setPage(1)
  }

  const actionButton = (label: string, Icon: typeof FileText, onClick: () => void, tone = 'text-slate-700 dark:text-slate-300') => <button type="button" disabled={!canMutate} onClick={onClick} aria-label={label} title={label} className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-[#344254] dark:bg-[#141b23] dark:hover:bg-[#1c2430] ${tone}`}><Icon className="h-3.5 w-3.5" /></button>
  const voucherNumber = (voucher: Voucher) => <button type="button" aria-label={`预览凭证 ${voucher.voucher_number}`} title={`预览凭证 ${voucher.voucher_number}`} onClick={() => setPreviewId(voucher.id)} className="max-w-full break-words text-left font-mono text-[#145369] hover:underline dark:text-[#67c6df]">{voucher.voucher_number}</button>
  const renderActions = (voucher: Voucher) => <div role="group" aria-label={`${voucher.voucher_number}操作`} className="flex flex-wrap justify-end gap-1">
    <button type="button" onClick={() => navigate(`/vouchers/detail/${voucher.id}`)} className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:border-[#67c6df] dark:hover:text-[#67c6df]" title="查看凭证"><FileText className="h-3.5 w-3.5" />查看</button>
    {voucher.currency_revaluation_batch_id ? <button type="button" onClick={() => navigate('/settings/currencies?view=revaluation')} title="调汇台账" className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 px-2 text-xs dark:border-[#344254]"><RotateCcw className="h-3.5 w-3.5" />调汇台账</button> : <>
    {voucher.status === 'draft' && actionButton('审核', BadgeCheck, () => handleApprove(voucher), 'text-emerald-700 dark:text-emerald-300')}
    {voucher.status === 'approved' && actionButton('反审核', Undo2, () => handleReverseApprove(voucher), 'text-amber-700 dark:text-amber-300')}
    <RowActionMenu label={`${voucher.voucher_number} 更多操作`} disabled={!canMutate} items={[
      { id: 'copy', label: '复制', onClick: () => handleCopy(voucher), disabled: !canMutate },
      ...(voucher.status === 'draft' ? [{ id: 'delete', label: '删除', tone: 'danger' as const, onClick: () => handleDelete(voucher), disabled: !canMutate }] : []),
      ...(voucher.status === 'approved' ? [{ id: 'reverse', label: '红冲', tone: 'danger' as const, onClick: () => handleReverse(voucher), disabled: !canMutate }] : []),
    ]} />
    </>}
  </div>
  return <main className="min-w-0 text-slate-900 dark:text-slate-100">
    <section className={panelClassName()} data-operational-export-root>
      <header className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d] lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-2.5">
          <FileText className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />
          <h1 className="text-base font-semibold">会计凭证</h1>
          {dataReady && <div className="hidden flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 sm:flex">
            <span>本期凭证 {vouchers.length} 张</span>
            <span>·</span>
            <span className="text-emerald-700 dark:text-emerald-300">已审核 {metrics.approved}</span>
            <span>·</span>
            <span className="text-amber-700 dark:text-amber-300">待审核 {metrics.drafts}</span>
            {metrics.unbalanced > 0 && <><span>·</span><span className="font-medium text-rose-700 dark:text-rose-300">待平衡 {metrics.unbalanced}</span></>}
          </div>}
        </div>
        <div className="flex flex-wrap gap-2">
          <OperationalExportActions sourceResource="vouchers" disabled={!dataReady || Boolean(filterError) || actionId !== null} title="会计凭证清单" companyName={selectedCompany?.name} periodLabel={periodLabel} exportHeaders={['凭证字号', '日期', '摘要', '来源参考号', '业务标签', '制单人', '审核人', '借方金额', '贷方金额', '附件', '审核状态']} exportRows={sortedVouchers.map((voucher) => [voucher.voucher_number, voucher.voucher_date, voucher.summary || '未填写摘要', voucher.reference_number || '未设置', (tagNamesByVoucher[voucher.id] || []).join(' / ') || '未设置', voucher.created_by || '未记录', voucher.approved_by || '未审核', voucher.total_debit, voucher.total_credit, voucher.attachment_count || 0, statusLabel(voucher.status)])} onNotice={setNotice} />
          <button type="button" onClick={() => navigate('/ai/suggestions')} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:border-[#67c6df] dark:hover:text-[#67c6df]"><Bot className="h-3.5 w-3.5" />AI 建议</button>
          <button type="button" disabled={!canMutate} onClick={() => setShowImportDialog(true)} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><FileUp className="h-3.5 w-3.5" />批量导入</button>
          <button type="button" disabled={loading || actionId !== null} onClick={() => void refresh()} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><RefreshCw className="h-3.5 w-3.5" />刷新</button>
          <button type="button" disabled={!canMutate} onClick={() => navigate('/vouchers/new')} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#1e738e] dark:hover:bg-[#2487a6]"><FilePlus2 className="h-3.5 w-3.5" />新增凭证</button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200 bg-slate-50/50 px-4 py-2 text-xs dark:border-[#26303d] dark:bg-[#19212b]/50">
        <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300">账期<select aria-label="凭证账期" value={periodId || ''} onChange={event => setCurrentPeriod(event.target.value)} className="h-7 max-w-full rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-[#344254] dark:bg-[#0e131a]">{!periodId && <option value="">请选择</option>}{periods.filter(item => item.company_id === companyId).map(item => <option key={item.id} value={item.id}>{item.period_year}-{String(item.period_month).padStart(2, '0')}</option>)}</select></label>
        <div className="ml-auto flex items-center gap-3">
          <button type="button" onClick={() => navigate('/settings/voucher-recycle')} className="inline-flex h-7 items-center gap-1 text-slate-600 hover:text-[#145369] dark:text-slate-300 dark:hover:text-[#67c6df]"><Trash2 className="h-3.5 w-3.5" />凭证回收箱</button>
          <details className="max-w-full"><summary className="cursor-pointer py-1 text-slate-500 hover:text-slate-800 dark:text-slate-400">规则与日志</summary><div className="max-w-prose space-y-1.5 py-2 leading-5 text-slate-600 dark:text-slate-300"><p>当前账套：{selectedCompany?.name || '未选择'}；当前账期：{periodLabel}。列表只读取该账期内未删除凭证。</p><p>{periodClosed ? '已结账账期不允许反审核、删除或新增凭证。' : '审核、反审核、红冲与恢复均保留操作记录。'}删除草稿后可在回收箱恢复。</p></div></details>
        </div>
      </div>

      <div className="flex flex-col gap-2.5 border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d] lg:flex-row lg:items-center lg:justify-between">
        <div className="inline-flex w-fit flex-wrap rounded-md border border-slate-200 bg-slate-50 p-0.5 dark:border-[#344254] dark:bg-[#0e131a]">{tabs.map((tab) => <button key={tab.id} type="button" onClick={() => { setActiveTab(tab.id); setPage(1) }} className={`h-7 rounded px-2.5 text-xs font-medium ${activeTab === tab.id ? 'bg-white text-[#145369] shadow-card dark:bg-[#141b23] dark:text-[#67c6df]' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'}`}>{tab.label}</button>)}</div>
        <div className="flex w-full min-w-0 flex-wrap gap-2 lg:w-auto"><label className="relative block min-w-52 flex-1 lg:w-64"><Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" /><input type="search" aria-label="搜索凭证" value={keyword} onChange={(event) => { setKeyword(event.target.value); setPage(1) }} placeholder="搜索凭证、科目、来源或人员" className="h-8 w-full rounded-md border border-slate-300 bg-white pl-8 pr-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100" /></label><select aria-label="凭证排序" value={sortMode} onChange={(event) => { setSortMode(event.target.value as VoucherSortMode); setPage(1) }} className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-200"><option value="date-desc">日期从新到旧</option><option value="date-asc">日期从旧到新</option><option value="number-asc">凭证号升序</option><option value="number-desc">凭证号降序</option><option value="amount-desc">金额从高到低</option><option value="amount-asc">金额从低到高</option><option value="created-desc">制单时间从新到旧</option></select><button type="button" aria-pressed={showOriginalCurrency} onClick={() => setShowOriginalCurrency((current) => !current)} className={`inline-flex h-8 shrink-0 items-center rounded-md border px-2.5 text-xs font-medium ${showOriginalCurrency ? 'border-[#145369] bg-[#e9f3f6] text-[#145369] dark:border-[#67c6df] dark:bg-[#132b36] dark:text-[#67c6df]' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200'}`}>{showOriginalCurrency ? '隐藏原币' : '显示原币'}</button><button type="button" aria-expanded={showFilters} onClick={() => setShowFilters((current) => !current)} className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs font-medium ${showFilters ? 'border-[#145369] bg-[#e9f3f6] text-[#145369] dark:border-[#67c6df] dark:bg-[#132b36] dark:text-[#67c6df]' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200'}`}><SlidersHorizontal className="h-3.5 w-3.5" />显示查询条件</button></div>
      </div>

      {showFilters && <div className="grid gap-3 border-b border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-2 lg:grid-cols-5 dark:border-[#26303d] dark:bg-[#19212b]">
        <label className="text-xs text-slate-600 dark:text-slate-300">开始日期<input type="date" value={startDate} onChange={(event) => { setStartDate(event.target.value); setPage(1) }} className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100" /></label>
        <label className="text-xs text-slate-600 dark:text-slate-300">结束日期<input type="date" value={endDate} onChange={(event) => { setEndDate(event.target.value); setPage(1) }} className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100" /></label>
        <label className="text-xs text-slate-600 dark:text-slate-300">科目<input value={accountKeyword} onChange={(event) => { setAccountKeyword(event.target.value); setPage(1) }} placeholder="科目编码或名称" className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100" /></label>
        <label className="text-xs text-slate-600 dark:text-slate-300">业务标签<select value={tagName} onChange={(event) => { setTagName(event.target.value); setPage(1) }} className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"><option value="">全部标签</option>{availableTagNames.map((name) => <option key={name} value={name}>{name}</option>)}</select></label>
        <div className="flex min-w-0 items-end gap-2"><label className="min-w-0 flex-1 text-xs text-slate-600 dark:text-slate-300">附件状态<select value={attachmentFilter} onChange={(event) => { setAttachmentFilter(event.target.value as AttachmentFilter); setPage(1) }} className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"><option value="all">全部</option><option value="with">有附件</option><option value="without">无附件</option></select></label><button type="button" onClick={resetFilters} className="h-8 shrink-0 rounded-md border border-slate-300 bg-white px-3 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200">重置筛选</button></div>
      </div>}

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2 dark:border-[#26303d]"><p className="text-xs text-slate-500 dark:text-slate-400">已选 {selectedIds.length} 张。批量操作仅作用于符合状态的当前筛选结果。</p><div className="flex flex-wrap gap-1.5"><button type="button" disabled={!dataReady || Boolean(filterError) || !companyId || selectedIds.length === 0 || actionId !== null} onClick={() => setShowAnnotationEditor((current) => !current)} className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:border-[#145369] hover:text-[#145369] disabled:cursor-not-allowed disabled:opacity-45 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200"><MessageSquarePlus className="h-3.5 w-3.5" />批量批注</button><button type="button" disabled={!canMutate || selectedDraftIds.length < 2 || actionId !== null} onClick={() => void handleMergeDrafts()} className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:border-[#145369] hover:text-[#145369] disabled:cursor-not-allowed disabled:opacity-45 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200"><Combine className="h-3.5 w-3.5" />合并为草稿</button><button type="button" disabled={!canMutate || selectedDraftIds.length === 0 || actionId === 'batch-approve'} onClick={handleBatchApprove} className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 text-xs text-emerald-700 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-emerald-800 dark:bg-[#141b23] dark:text-emerald-300"><Check className="h-3.5 w-3.5" />批量审核</button><button type="button" disabled={!canMutate || selectedApprovedIds.length === 0 || actionId === 'batch-reverse-approve'} onClick={handleBatchReverseApprove} className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-300 bg-white px-2.5 text-xs text-amber-700 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-amber-800 dark:bg-[#141b23] dark:text-amber-300"><Undo2 className="h-3.5 w-3.5" />批量反审核</button><button type="button" disabled={!canMutate || selectedDraftIds.length === 0 || actionId === 'batch-delete'} onClick={handleBatchDelete} className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 text-xs text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-rose-800 dark:bg-[#141b23] dark:text-rose-300"><Trash2 className="h-3.5 w-3.5" />批量删除</button><button type="button" disabled={!canMutate || actionId === 'reorganize'} onClick={handleReorganizeNumbers} className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200"><RotateCcw className="h-3.5 w-3.5" />整理断号</button></div></div>
      {showAnnotationEditor && <div className="grid gap-3 border-b border-slate-200 bg-slate-50 p-3 dark:border-[#26303d] dark:bg-[#19212b] lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end"><label className="min-w-0 text-xs text-slate-600 dark:text-slate-300">批注内容<textarea value={annotationDraft} onChange={(event) => setAnnotationDraft(event.target.value)} maxLength={500} rows={2} placeholder="记录复核意见、待补资料或处理说明" className="mt-1 w-full resize-y rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100" /></label><div className="flex gap-2"><button type="button" onClick={() => { setShowAnnotationEditor(false); setAnnotationDraft('') }} className="h-8 rounded-md border border-slate-300 px-3 text-xs text-slate-700 dark:border-[#2d3a4b] dark:text-slate-200">取消</button><button type="button" disabled={actionId === 'batch-annotation'} onClick={() => void handleBatchAnnotation()} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50"><MessageSquarePlus className="h-3.5 w-3.5" />{actionId === 'batch-annotation' ? '保存中' : '保存批注'}</button></div></div>}

      {notice && <div role="status" className="border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-sky-200">{notice}</div>}
      {(readError || filterError) && <div role="alert" className="border-b border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/20 dark:text-red-200">{readError || filterError}</div>}
      {!companyId && <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">请选择账套后查看凭证。</div>}
      {companyId && !periodId && <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">请选择有效账期后查看本期凭证。</div>}
      {companyId && periodId && loading && <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">正在读取当前账期凭证...</div>}
      {companyId && periodId && dataReady && !filterError && <>
        <div className="hidden lg:block"><table aria-label="会计凭证清单" className="w-full table-fixed text-left text-xs"><thead className="bg-slate-50 text-slate-500 dark:bg-[#18202a] dark:text-slate-300"><tr><th className="w-[4%] px-2 py-2"><input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} aria-label="选择当前页凭证" /></th><th className="w-[10%] px-2 py-2 font-medium">凭证字号</th><th className="w-[10%] px-2 py-2 font-medium">日期</th><th className="w-[25%] px-2 py-2 font-medium">摘要、科目与业务标签</th><th className="w-[9%] px-2 py-2 text-right font-medium">借方金额</th><th className="w-[9%] px-2 py-2 text-right font-medium">贷方金额</th><th className="w-[8%] px-2 py-2 text-center font-medium">附件</th><th className="w-[9%] px-2 py-2 font-medium">审核状态</th><th className="w-[16%] px-2 py-2 text-right font-medium">操作</th></tr></thead><tbody className="divide-y divide-slate-100 dark:divide-[#26303d]">{pagination.rows.map((voucher) => <tr key={voucher.id} className="hover:bg-slate-50 dark:hover:bg-[#1d2633]"><td className="px-2 py-2"><input type="checkbox" disabled={!['draft', 'approved'].includes(voucher.status)} checked={selectedIds.includes(voucher.id)} onChange={() => toggleVoucher(voucher.id)} aria-label={`选择凭证 ${voucher.voucher_number}`} /></td><td className="truncate px-2 py-2 font-mono" title={voucher.voucher_number}>{voucherNumber(voucher)}</td><td className="break-words px-2 py-2">{voucher.voucher_date}</td><td className="px-2 py-2"><p className="truncate" title={voucher.summary || ''}>{voucher.summary || '未填写摘要'}</p>{voucher.reference_number && <p className="mt-1 truncate text-[11px] text-slate-500 dark:text-slate-400" title={`来源参考号：${voucher.reference_number}`}>来源参考号：{voucher.reference_number}</p>}{(tagNamesByVoucher[voucher.id] || []).length > 0 && <div className="mt-1 flex min-w-0 flex-wrap gap-1">{tagNamesByVoucher[voucher.id].map((name) => <span key={name} className="max-w-full truncate rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[11px] text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-[#67c6df]">{name}</span>)}</div>}<VoucherEntryPreview voucher={voucher} showOriginalCurrency={showOriginalCurrency} /><VoucherAuditPreview voucher={voucher} /></td><td className={`px-2 py-2 break-all text-right tabular-nums ${isBalanced(voucher) ? '' : 'text-rose-600 dark:text-rose-300'}`}><span className={voucher.total_debit < 0 ? "text-red-700 dark:text-red-300" : undefined}>{formatCurrency(voucher.total_debit)}</span></td><td className={`px-2 py-2 break-all text-right tabular-nums ${isBalanced(voucher) ? '' : 'text-rose-600 dark:text-rose-300'}`}><span className={voucher.total_credit < 0 ? "text-red-700 dark:text-red-300" : undefined}>{formatCurrency(voucher.total_credit)}</span></td><td className="px-2 py-2 text-center tabular-nums">{voucher.attachment_count || 0}</td><td className="px-2 py-2"><span className={`inline-flex rounded border px-2 py-0.5 text-xs ${statusClass(voucher.status)}`}>{statusLabel(voucher.status)}</span></td><td className="px-2 py-2">{renderActions(voucher)}</td></tr>)}</tbody></table></div>
        <div className="divide-y divide-slate-200 lg:hidden dark:divide-[#26303d]">{pagination.rows.map((voucher) => <article key={voucher.id} className="min-w-0 p-3"><div className="flex items-start gap-3"><input className="mt-1" type="checkbox" disabled={!['draft', 'approved'].includes(voucher.status)} checked={selectedIds.includes(voucher.id)} onChange={() => toggleVoucher(voucher.id)} aria-label={`选择凭证 ${voucher.voucher_number}`} /><div className="min-w-0 flex-1"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="truncate font-mono text-sm font-medium" title={voucher.voucher_number}>{voucherNumber(voucher)}</p><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{voucher.voucher_date} · 附件 {voucher.attachment_count || 0} 张</p></div><span className={`shrink-0 border px-2 py-0.5 text-xs ${statusClass(voucher.status)}`}>{statusLabel(voucher.status)}</span></div><p className="mt-3 truncate text-xs text-slate-700 dark:text-slate-200" title={voucher.summary || ''}>{voucher.summary || '未填写摘要'}</p>{voucher.reference_number && <p className="mt-1 break-all text-[11px] text-slate-500 dark:text-slate-400">来源参考号：{voucher.reference_number}</p>}{(tagNamesByVoucher[voucher.id] || []).length > 0 && <div className="mt-2 flex min-w-0 flex-wrap gap-1">{tagNamesByVoucher[voucher.id].map((name) => <span key={name} className="max-w-full truncate border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[11px] text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-[#67c6df]">{name}</span>)}</div>}<VoucherEntryPreview voucher={voucher} showOriginalCurrency={showOriginalCurrency} /><VoucherAuditPreview voucher={voucher} /><div className="mt-3 grid grid-cols-2 gap-3"><Info label="借方金额" value={formatCurrency(voucher.total_debit)} tone={voucher.total_debit < 0 || !isBalanced(voucher) ? 'text-red-700 dark:text-red-300' : undefined} /><Info label="贷方金额" value={formatCurrency(voucher.total_credit)} tone={voucher.total_debit < 0 || !isBalanced(voucher) ? 'text-red-700 dark:text-red-300' : undefined} /></div><div className="mt-3">{renderActions(voucher)}</div></div></div></article>)}{visibleVouchers.length === 0 && <div className="border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">当前筛选范围没有凭证。</div>}</div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400"><span>显示 {visibleVouchers.length} / {vouchers.length} 张，金额单位：元</span><span>本期借方合计 {formatCurrency(metrics.total)}</span></div>
        <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1) }} />
        {visibleVouchers.length === 0 && <p className="hidden p-6 text-center text-sm text-slate-600 dark:text-slate-400 lg:block">当前筛选范围没有凭证。</p>}
      </>}
    </section>
    {showImportDialog && companyId && periodId && <VoucherImportDialog companyId={companyId} periodId={periodId} onClose={() => setShowImportDialog(false)} onImported={async (message) => { if (scopeRef.current !== dataScope) return; await refresh(); if (scopeRef.current === dataScope) setNotice(message) }} />}
    {previewVoucher && <DetailDrawer title={`凭证预览 · ${previewVoucher.voucher_number}`} label="凭证快速预览" widthClass="max-w-2xl" onClose={() => setPreviewId(null)} footer={<>
      <button type="button" onClick={() => navigate(`/vouchers/detail/${previewVoucher.id}`)} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-3 text-xs dark:border-[#2e3a4a]"><FileText className="h-3.5 w-3.5" />打开完整详情</button>
      {previewVoucher.status === 'draft' && canMutate && canEdit('vouchers') && !previewVoucher.currency_revaluation_batch_id && <button type="button" onClick={() => navigate(`/vouchers/edit/${previewVoucher.id}`)} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs text-white hover:bg-[#0f4052] dark:bg-[#1a6780]"><FilePlus2 className="h-3.5 w-3.5" />编辑草稿</button>}
    </>}>
      <div className="min-w-0 space-y-4 p-4 text-xs">
        <dl className="grid min-w-0 grid-cols-2 gap-4">{[
          ['凭证日期', previewVoucher.voucher_date], ['审核状态', statusLabel(previewVoucher.status)],
          ['总摘要', previewVoucher.summary || '未填写摘要'], ['来源参考号', previewVoucher.reference_number || '未设置'],
          ['业务标签', (tagNamesByVoucher[previewVoucher.id] || []).join(' / ') || '未设置'], ['附件数', `${previewVoucher.attachment_count || 0} 张`],
          ['制单人', previewVoucher.created_by || '未记录'], ['审核人', previewVoucher.approved_by || '未审核'],
        ].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-words tabular-nums">{value}</dd></div>)}</dl>
        <table aria-label="凭证预览分录" className="w-full table-fixed border-collapse text-xs"><colgroup>{[28, 26, 8, 19, 19].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['科目编码 / 名称', '摘要', '方向', '借方金额', '贷方金额'].map((label, index) => <th key={label} scope="col" className={`break-words border-b border-slate-200 p-2 font-medium dark:border-[#26303d] ${index > 2 ? 'text-right' : 'text-left'}`}>{label}</th>)}</tr></thead><tbody>{previewVoucher.entries.map((entry, index) => <tr key={entry.id || index}>
          <th scope="row" className="break-words border-b border-slate-200 p-2 text-left align-top font-normal dark:border-[#26303d]"><span className="font-mono tabular-nums">{entry.account_code}</span><p>{entry.account_name}</p>{showOriginalCurrency && entry.currency_id && <p className="mt-1 text-slate-600 dark:text-slate-400">{foreignCurrencyDescription(entry)}</p>}</th>
          <td className="break-words border-b border-slate-200 p-2 align-top dark:border-[#26303d]">{entry.summary || '未填写摘要'}</td><td className="border-b border-slate-200 p-2 align-top dark:border-[#26303d]">{entry.direction === 'debit' ? '借' : '贷'}</td>
          {['debit', 'credit'].map(direction => <td key={direction} className={`break-all border-b border-slate-200 p-2 text-right align-top tabular-nums dark:border-[#26303d] ${entry.amount < 0 ? 'text-rose-700 dark:text-rose-300' : ''}`}>{entry.direction === direction ? formatCurrency(entry.amount) : '—'}</td>)}
        </tr>)}</tbody><tfoot><tr><th colSpan={3} scope="row" className="p-2 text-left font-medium">合计</th><td className="break-all p-2 text-right tabular-nums">{formatCurrency(previewVoucher.total_debit)}</td><td className="break-all p-2 text-right tabular-nums">{formatCurrency(previewVoucher.total_credit)}</td></tr></tfoot></table>
      </div>
    </DetailDrawer>}
  </main>
}

function Info({ label, value, tone = 'text-slate-900 dark:text-slate-100' }: { label: string; value: string; tone?: string }) {
  return <div><p className="text-xs text-slate-500 dark:text-slate-400">{label}</p><p className={`mt-1 text-sm font-medium tabular-nums ${tone}`}>{value}</p></div>
}

function VoucherEntryPreview({ voucher, showOriginalCurrency }: { voucher: Voucher; showOriginalCurrency: boolean }) {
  if (!voucher.entries.length) return null
  return <details className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
    <summary className="cursor-pointer py-0.5">{voucher.entries.length} 条分录</summary>
    <div className="space-y-1 py-1">{voucher.entries.map((entry) => {
      const originalText = showOriginalCurrency && entry.currency_id ? ` · ${foreignCurrencyDescription(entry)}` : ''
      return <p key={entry.id || `${entry.line_num}-${entry.account_code}`} className="break-words"><span className="font-mono">{entry.account_code}</span> {entry.account_name} · {entry.direction === 'debit' ? '借' : '贷'} <span className={entry.amount < 0 ? "text-red-700 dark:text-red-300" : undefined}>{formatCurrency(entry.amount)}</span>{originalText}<span className="block">{entry.summary}</span></p>
    })}</div>
  </details>
}

function VoucherAuditPreview({ voucher }: { voucher: Voucher }) {
  return <p className="mt-1 truncate text-[11px] text-slate-600 dark:text-slate-400" title={`制单人：${voucher.created_by || '未记录'}；审核人：${voucher.approved_by || '未审核'}`}>
    制单人：{voucher.created_by || '未记录'} · 审核人：{voucher.approved_by || '未审核'}
  </p>
}
