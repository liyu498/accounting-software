import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { ArrowLeft, BadgeCheck, Copy, FileDown, FilePenLine, FileText, MessageSquarePlus, Printer, RotateCcw, Trash2, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { loadBrowserPreviewBusinessTags, loadBrowserPreviewVoucherTagIds } from '../../lib/browserPreviewBusinessTags.js'
import {copyAttachmentAssociations} from '../../lib/attachmentOriginals'
import {VoucherElectronicAttachments} from '../../components/operations/VoucherElectronicAttachments'
import { exportHtmlToPdf, sanitizePrintableHtml } from '../../lib/pdfExport'
import { isTauri } from '../../lib/tauri'
import { foreignCurrencyDescription } from '../../lib/foreignCurrencyAmount.js'
import { normalizeVoucherAnnotation } from '../../lib/voucherAnnotationWorkflow.js'
import { buildVoucherPrintHtml } from '../../lib/voucherPrint.js'
import { operationalExportFileBase } from '../../lib/operationalExport'
import {downloadNewExport,recordExportJob} from '../../lib/exportJobs'
import { useBusinessTagStore, type BusinessTag } from '../../stores/businessTagStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'
import { useVoucherStore, type Voucher, type VoucherEntry, type VoucherLog } from '../../stores/voucherStore'
import { VoucherReadOnlyAmount, VoucherSheetTable } from '../../components/operations/VoucherSheetTable'

function formatCurrency(value: number) {
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2 }).format(value)
}

function formatDateTime(value: string | null) {
  if (!value) return '未记录'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
}

function generatedAtLabel() {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date()).replace(/\//g, '-')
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

function operationLabel(log: VoucherLog) {
  return log.operation_type === 'ANNOTATION' ? '批注' : log.operation_type
}

export function VoucherDetailWorkspace() {
  const navigate = useNavigate()
  const { id: voucherId = '' } = useParams()
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId)
  const selectedCompany = useCompanyStore((state) => state.companies.find((company) => company.id === state.selectedCompanyId))
  const periods = usePeriodStore((state) => state.periods)
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const getVoucher = useVoucherStore((state) => state.getVoucher)
  const getVoucherEntries = useVoucherStore((state) => state.getVoucherEntries)
  const getVoucherLogs = useVoucherStore((state) => state.getVoucherLogs)
  const addVoucherAnnotation = useVoucherStore((state) => state.addVoucherAnnotation)
  const approveVoucher = useVoucherStore((state) => state.approveVoucher)
  const reverseApproveVoucher = useVoucherStore((state) => state.reverseApproveVoucher)
  const copyVoucher = useVoucherStore((state) => state.copyVoucher)
  const deleteVoucher = useVoucherStore((state) => state.deleteVoucher)
  const reverseVoucher = useVoucherStore((state) => state.reverseVoucher)
  const fetchBusinessTags = useBusinessTagStore((state) => state.fetchBusinessTags)
  const fetchVoucherTagIds = useBusinessTagStore((state) => state.fetchVoucherTagIds)
  const [voucher, setVoucher] = useState<Voucher | null>(null)
  const [entries, setEntries] = useState<VoucherEntry[]>([])
  const [logs, setLogs] = useState<VoucherLog[]>([])
  const [voucherTags, setVoucherTags] = useState<BusinessTag[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionId, setActionId] = useState<string | null>(null)
  const [printBusy, setPrintBusy] = useState<'pdf' | 'print' | null>(null)
  const [showAnnotationEditor, setShowAnnotationEditor] = useState(false)
  const [annotationDraft, setAnnotationDraft] = useState('')

  const refresh = useCallback(async () => {
    if (!voucherId || !companyId) {
      setVoucher(null)
      setEntries([])
      setLogs([])
      setVoucherTags([])
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const nextVoucher = await getVoucher(voucherId, companyId)
      if (!nextVoucher) {
        setVoucher(null)
        setEntries([])
        setLogs([])
        setVoucherTags([])
        return
      }
      const [nextEntries, nextLogs, nextTagIds] = await Promise.all([
        isTauri ? getVoucherEntries(nextVoucher.id) : Promise.resolve(nextVoucher.entries),
        getVoucherLogs(nextVoucher.id),
        isTauri
          ? fetchVoucherTagIds(nextVoucher.id, companyId)
          : Promise.resolve(loadBrowserPreviewVoucherTagIds(nextVoucher.id, companyId)),
      ])
      let availableTags: BusinessTag[]
      if (isTauri) {
        await fetchBusinessTags(companyId)
        availableTags = useBusinessTagStore.getState().businessTags
      } else {
        availableTags = loadBrowserPreviewBusinessTags(companyId)
      }
      setVoucher(nextVoucher)
      setEntries(nextEntries)
      setLogs(nextLogs)
      setVoucherTags(nextTagIds.map((tagId) => availableTags.find((tag) => tag.id === tagId)).filter((tag): tag is BusinessTag => Boolean(tag)))
      setNotice(null)
    } catch (error) {
      setNotice(`读取凭证详情失败：${String(error)}`)
    } finally {
      setLoading(false)
    }
  }, [companyId, fetchBusinessTags, fetchVoucherTagIds, getVoucher, getVoucherEntries, getVoucherLogs, voucherId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const balanced = voucher ? Math.abs(voucher.total_debit - voucher.total_credit) < 0.005 : false
  const entryMetrics = useMemo(() => ({ debit: entries.filter((entry) => entry.direction === 'debit').reduce((sum, entry) => sum + entry.amount, 0), credit: entries.filter((entry) => entry.direction === 'credit').reduce((sum, entry) => sum + entry.amount, 0) }), [entries])
  const voucherPeriod = voucher ? periods.find((period) => period.id === voucher.period_id) : undefined
  const periodClosed = voucherPeriod?.status === 'closed'
  const managedRevaluation = Boolean(voucher?.currency_revaluation_batch_id)
  const canMutate = Boolean(voucher && !managedRevaluation && companyId && !periodClosed && !voucher.is_deleted && voucher.status !== 'reversed')

  const runVoucherAction = async <T,>(id: string, action: () => Promise<T>, successMessage: string) => {
    if (!voucher || !companyId) return null
    if (periodClosed) {
      setNotice('该凭证所属账期已结账，不能执行写入操作。')
      return null
    }
    setActionId(id)
    try {
      const result = await action()
      setNotice(successMessage)
      return result
    } catch (error) {
      setNotice(`操作失败：${String(error)}`)
      return null
    } finally {
      setActionId(null)
    }
  }

  const handleApprove = async () => {
    if (!voucher || !companyId || voucher.status !== 'draft') return
    const result = await runVoucherAction('approve', () => approveVoucher(voucher.id, companyId), `凭证 ${voucher.voucher_number} 已审核。`)
    if (result) await refresh()
  }

  const handleReverseApprove = async () => {
    if (!voucher || !companyId || voucher.status !== 'approved') return
    const result = await runVoucherAction('reverse-approve', () => reverseApproveVoucher(voucher.id, companyId), `凭证 ${voucher.voucher_number} 已反审核。`)
    if (result) await refresh()
  }

  const handleCopy = async () => {
    if (!voucher || !companyId) return
    if(!voucherPeriod){setNotice('实际账期尚未加载，请刷新后再复制。');return}
    let attachmentFailure=''
    const copied = await runVoucherAction('copy', async () => {
      const nextVoucher = await copyVoucher(voucher.id, companyId)
      try{await copyAttachmentAssociations(
        { companyId, period: `${voucherPeriod.period_year}-${String(voucherPeriod.period_month).padStart(2,'0')}` },
        voucher.id,
        nextVoucher.id,
      )}catch(error){attachmentFailure=`草稿 ${nextVoucher.voucher_number} 已复制，电子附件关联未完成：${String(error)}。请补齐现有草稿的附件，勿再次复制凭证。`}
      return nextVoucher
    }, `已从 ${voucher.voucher_number} 复制一张草稿凭证，并保留业务标签和电子附件关联。`)
    if (copied) navigate(`/vouchers/edit/${copied.id}`,{state:{voucherNotice:attachmentFailure||'草稿凭证与电子附件关联已复制。',attachmentCopySources:attachmentFailure?[voucher.id]:[]}})
  }

  const handleDelete = async () => {
    if (!voucher || !companyId || voucher.status !== 'draft') return
    if (!await confirmAction({ title: '删除确认', confirmLabel: '确认删除', tone: 'danger', message: `确认删除草稿凭证 ${voucher.voucher_number} 吗？删除后可在凭证回收站恢复。桌面端会记录删除操作。` })) return
    const deleted = await runVoucherAction('delete', () => deleteVoucher(voucher.id, companyId), `草稿凭证 ${voucher.voucher_number} 已移入回收站。`)
    if (deleted !== null) navigate('/vouchers')
  }

  const handleReverse = async () => {
    if (!voucher || !companyId || voucher.status !== 'approved') return
    if (!await confirmAction({ title: '红冲确认', confirmLabel: '确认红冲', tone: 'danger', message: `确认红冲凭证 ${voucher.voucher_number} 吗？系统会创建反向凭证并保留操作留痕。` })) return
    const reversed = await runVoucherAction('reverse', () => reverseVoucher(voucher.id, companyId), `已为 ${voucher.voucher_number} 创建红冲凭证。`)
    if (reversed) navigate(`/vouchers/detail/${reversed.id}`)
  }

  const handleAnnotation = async () => {
    if (!voucher || !companyId || voucher.is_deleted) return
    setActionId('annotation')
    try {
      const content = normalizeVoucherAnnotation(annotationDraft)
      await addVoucherAnnotation({
        voucherId: voucher.id,
        companyId,
        content,
      })
      setAnnotationDraft('')
      setShowAnnotationEditor(false)
      setLogs(await getVoucherLogs(voucher.id))
      setNotice(`已为凭证 ${voucher.voucher_number} 添加批注。`)
    } catch (error) {
      setNotice(`添加批注失败：${String(error)}`)
    } finally {
      setActionId(null)
    }
  }

  const currentPrintHtml = () => {
    if (!voucher) return null
    return buildVoucherPrintHtml({
      companyName: selectedCompany?.name || '浏览器预览账套',
      periodLabel: voucher.voucher_date.slice(0, 7),
      generatedAt: generatedAtLabel(),
      voucher,
      entries,
    })
  }

  const printVoucher = () => {
    const html = currentPrintHtml()
    if (!html || !voucher) return
    setPrintBusy('print')
    const printWindow = window.open('', '_blank')
    if (!printWindow) {
      setNotice('浏览器阻止了打印窗口，请允许本应用打开打印预览后重试。')
      setPrintBusy(null)
      return
    }
    printWindow.document.write(sanitizePrintableHtml(html))
    printWindow.document.close()
    printWindow.focus()
    printWindow.print()
    setNotice(`已打开凭证 ${voucher.voucher_number} 的标准打印预览。`)
    setPrintBusy(null)
  }

  const exportVoucherPdf = async () => {
    const html = currentPrintHtml()
    if (!html || !voucher) return
    setPrintBusy('pdf')
    try {
      const fileName=`${operationalExportFileBase(`凭证-${voucher.voucher_number}`, voucher.voucher_date)}.pdf`
      const artifact=await exportHtmlToPdf({
        html,
        fileName,
        pageTitle: `记账凭证 ${voucher.voucher_number}`,
        deferDownload:true,
      })
      const job=await recordExportJob({scopeKind:'account',companyId,sourceResource:'vouchers',artifact,fileName,moduleName:'记账凭证',format:'PDF',scope:voucher.voucher_date,templateKind:'voucher',rowCount:entries.length})
      await downloadNewExport(job,artifact)
      setNotice(`凭证 ${voucher.voucher_number} 的 PDF 原件已归档，并发起下载。`)
    } catch (error) {
      setNotice(`凭证 PDF 生成失败：${String(error)}`)
    } finally {
      setPrintBusy(null)
    }
  }

  return <main className="min-w-0 text-slate-900 dark:text-slate-100">
    <section className="voucher-sheet mx-auto max-w-[1160px] overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <header className="flex flex-col gap-2.5 border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 dark:border-[#26303d] dark:bg-[#19212b] xl:flex-row xl:items-center xl:justify-between">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />
          <div>
            <h1 className="text-sm font-semibold">会计凭证详情</h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              查看记账凭证分录明细、借贷合计金额、电子附件与审核流转记录
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {voucher && <WorkspaceRulesButton><div className="flex items-center justify-between border-b border-slate-200 px-4 py-2 dark:border-slate-800"><h2 className="text-sm font-semibold">操作留痕</h2><span className="text-xs text-slate-500 dark:text-slate-400">批注和凭证生命周期操作均按时间留痕</span></div><div className="divide-y divide-slate-100 dark:divide-slate-800">{logs.map((log) => <div key={log.id} className="grid gap-2 px-4 py-3 text-xs sm:grid-cols-[10rem_minmax(0,1fr)_8rem]"><p className={`font-medium ${log.operation_type === 'ANNOTATION' ? 'text-sky-700 dark:text-[#67c6df]' : ''}`}>{operationLabel(log)}</p><p className="break-words text-slate-600 dark:text-slate-300">{log.after_data || log.before_data || '未保留可展示的变更摘要'}</p><p className="text-slate-500 dark:text-slate-400">{formatDateTime(log.created_at)}</p></div>)}{logs.length === 0 && <Placeholder message="当前凭证没有可展示的操作日志或批注。" />}</div></WorkspaceRulesButton>}
          <button type="button" onClick={() => navigate('/vouchers')} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><ArrowLeft className="h-3.5 w-3.5" />返回清单</button>
          {voucher && <button type="button" disabled={printBusy !== null} onClick={printVoucher} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><Printer className="h-3.5 w-3.5" />打印凭证</button>}
          {voucher && <button type="button" disabled={printBusy !== null} onClick={() => void exportVoucherPdf()} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><FileDown className="h-3.5 w-3.5" />导出凭证PDF</button>}
          {managedRevaluation ? <button type="button" onClick={() => navigate('/settings/currencies?view=revaluation')} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs dark:border-[#344254] dark:bg-[#141b23]"><RotateCcw className="h-3.5 w-3.5" />调汇台账</button> : <>
          {voucher?.status === 'draft' && <button type="button" disabled={!canMutate} onClick={() => navigate(`/vouchers/edit/${voucher.id}`)} className="inline-flex h-8 items-center gap-1 rounded-md border border-[#b7d5df] bg-[#e9f3f6]/70 px-2.5 text-xs font-medium text-[#145369] hover:bg-[#e9f3f6] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]"><FilePenLine className="h-3.5 w-3.5" />编辑草稿</button>}
          {voucher?.status === 'draft' && <button type="button" disabled={!canMutate || actionId !== null} onClick={() => void handleApprove()} className="inline-flex h-8 items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 text-xs text-emerald-700 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-emerald-800 dark:bg-[#141b23] dark:text-emerald-300 dark:hover:bg-emerald-950/30"><BadgeCheck className="h-3.5 w-3.5" />审核</button>}
          {voucher?.status === 'approved' && <button type="button" disabled={!canMutate || actionId !== null} onClick={() => void handleReverseApprove()} className="inline-flex h-8 items-center gap-1 rounded-md border border-amber-300 bg-white px-2.5 text-xs text-amber-700 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-800 dark:bg-[#141b23] dark:text-amber-300 dark:hover:bg-amber-950/30"><Undo2 className="h-3.5 w-3.5" />反审核</button>}
          {voucher && voucher.status !== 'reversed' && <button type="button" disabled={!canMutate || actionId !== null} onClick={() => void handleCopy()} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"><Copy className="h-3.5 w-3.5" />复制</button>}
          {voucher?.status === 'draft' && <button type="button" disabled={!canMutate || actionId !== null} onClick={() => void handleDelete()} className="inline-flex h-8 items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 text-xs text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-rose-800 dark:bg-[#141b23] dark:text-rose-300 dark:hover:bg-rose-950/30"><Trash2 className="h-3.5 w-3.5" />删除</button>}
          {voucher?.status === 'approved' && <button type="button" disabled={!canMutate || actionId !== null} onClick={() => void handleReverse()} className="inline-flex h-8 items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 text-xs text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-rose-800 dark:bg-[#141b23] dark:text-rose-300 dark:hover:bg-rose-950/30"><RotateCcw className="h-3.5 w-3.5" />红冲</button>}
          </>}
          {voucher && <button type="button" disabled={Boolean(voucher.is_deleted) || actionId !== null} onClick={() => setShowAnnotationEditor((current) => !current)} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:border-[#145369] hover:text-[#145369] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200"><MessageSquarePlus className="h-3.5 w-3.5" />添加批注</button>}
        </div>
      </header>

      {notice && <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-200">{notice}</div>}
      {Boolean(voucher?.is_deleted) && <p role="status" className="border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]">该凭证已移入回收箱，当前为只读查看。</p>}
      {showAnnotationEditor && voucher && !voucher.is_deleted && <div className="grid gap-3 border-b border-slate-200 bg-slate-50 p-3 dark:border-[#26303d] dark:bg-[#19212b] lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end"><label className="min-w-0 text-xs text-slate-600 dark:text-slate-300">凭证批注<textarea value={annotationDraft} onChange={(event) => setAnnotationDraft(event.target.value)} maxLength={500} rows={2} placeholder="记录复核意见、待补资料或处理说明" className="mt-1 w-full resize-y rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100" /></label><div className="flex gap-2"><button type="button" onClick={() => { setShowAnnotationEditor(false); setAnnotationDraft('') }} className="h-8 rounded-md border border-slate-300 px-3 text-xs text-slate-700 dark:border-[#2d3a4b] dark:text-slate-200">取消</button><button type="button" disabled={actionId === 'annotation'} onClick={() => void handleAnnotation()} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50"><MessageSquarePlus className="h-3.5 w-3.5" />{actionId === 'annotation' ? '保存中' : '保存批注'}</button></div></div>}
      {loading && <Placeholder message="正在读取凭证详情..." />}
      {!loading && !companyId && <Placeholder message="请选择账套后查看凭证详情。" />}
      {!loading && companyId && !voucher && <Placeholder message="未找到该凭证，可能已删除或不属于当前账套。" />}
      {!loading && voucher && <>
        <div className="grid gap-3 border-b border-slate-200 px-4 py-3 sm:grid-cols-2 lg:grid-cols-4 dark:border-[#2e3a4a]">
          <Info label="凭证日期" value={voucher.voucher_date} />
          <Info label="凭证字号" value={voucher.voucher_number} />
          <div><p className="text-xs text-slate-500 dark:text-slate-400">状态</p><span className={`mt-1 inline-flex border px-2 py-0.5 text-xs ${statusClass(voucher.status)}`}>{statusLabel(voucher.status)}{periodClosed ? ' · 已结账' : ''}</span></div>
          <Info label="原始附件张数" value={String(voucher.attachment_count || 0)} />
        </div>
        <details className="border-b border-slate-200 px-4 py-2 dark:border-[#2e3a4a]">
          <summary className="cursor-pointer text-xs font-medium">补充信息</summary>
          <div className="mt-3 grid gap-3 pb-2 sm:grid-cols-2">
            <Info label="凭证摘要" value={voucher.summary || '未填写'} />
            <Info label="来源参考号" value={voucher.reference_number || '未设置'} />
            <Info label="最后修改" value={`${voucher.modified_by || '未修改'} · ${formatDateTime(voucher.modified_at)}`} />
            <Info label="业务标签" value={voucherTags.map(tag => tag.name).join(' / ') || '未设置'} />
          </div>
        </details>
        <VoucherElectronicAttachments companyId={companyId||''} voucherId={voucher.id} period={voucherPeriod?`${voucherPeriod.period_year}-${String(voucherPeriod.period_month).padStart(2,'0')}`:''}/>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <h2 className="text-sm font-semibold">凭证分录</h2>
          <span className={`text-xs ${balanced ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>借贷{balanced ? '平衡' : '不平衡'}</span>
        </div>
        <div className="hidden px-4 pb-3 md:block">
          <VoucherSheetTable debit={entryMetrics.debit} credit={entryMetrics.credit} actions={false}>
            {Array.from({ length: Math.max(6, entries.length) }, (_, index) => {
              const entry = entries[index]
              return <tr key={entry?.id || `blank-${index}`} className="h-14 border-b border-slate-300 dark:border-[#2e3a4a]">
                <td className="border-r border-slate-300 text-center dark:border-[#2e3a4a]">{index + 1}</td>
                <td className="break-words border-r border-slate-300 px-2 py-2 text-sm dark:border-[#2e3a4a]">{entry ? entry.summary || voucher.summary : ''}</td>
                <td className="border-r border-slate-300 px-2 py-2 dark:border-[#2e3a4a]">{entry && <>
                  <p className="break-words text-sm"><span className="font-mono">{entry.account_code}</span> {entry.account_name}</p>
                  <p className="mt-1 break-words text-[11px] text-slate-500 dark:text-slate-400">{entryAuxiliaryLabel(entry)}</p>
                </>}</td>
                <td className="p-0"><VoucherReadOnlyAmount value={entry?.direction === 'debit' ? entry.amount : undefined} /></td>
                <td className="p-0"><VoucherReadOnlyAmount value={entry?.direction === 'credit' ? entry.amount : undefined} /></td>
              </tr>
            })}
          </VoucherSheetTable>
        </div>
        <div className="space-y-2 p-3 md:hidden">{entries.map(entry => <article key={entry.id} className="border border-slate-200 p-3 text-xs dark:border-[#2e3a4a]">
          <div className="flex flex-wrap items-start justify-between gap-2"><p className="min-w-0 break-words"><span className="font-mono">{entry.account_code}</span> {entry.account_name}</p><p className={`shrink-0 font-mono ${entry.amount < 0 ? 'text-red-700 dark:text-red-300' : ''}`}>{entry.direction === 'debit' ? '借' : '贷'} <span>{formatCurrency(entry.amount)}</span></p></div>
          <p className="mt-2 break-words text-slate-600 dark:text-slate-300">{entry.summary || voucher.summary}</p>
          {entryAuxiliaryLabel(entry) && <p className="mt-2 break-words text-slate-500 dark:text-slate-400">{entryAuxiliaryLabel(entry)}</p>}
        </article>)}</div>
        <div className="flex flex-wrap justify-between gap-x-6 gap-y-2 border-y border-slate-200 px-4 py-3 text-xs text-slate-600 dark:border-[#2e3a4a] dark:text-slate-300">
          <span>制单人：{voucher.created_by || '未记录'}</span><span>制单时间：{formatDateTime(voucher.created_at)}</span><span>审核人：{voucher.approved_by || '未审核'}</span><span>审核时间：{formatDateTime(voucher.approved_at)}</span>
        </div>

        {!isTauri && <details className="border-t border-slate-200 px-4 py-2 text-xs dark:border-[#2e3a4a]"><summary className="cursor-pointer text-slate-500 dark:text-slate-400">运行环境</summary><p className="py-2 text-slate-600 dark:text-slate-300">浏览器预览的凭证操作仅写入本机预览数据；不会提交税局、银行或其他外部系统。</p></details>}
      </>}
    </section>
  </main>
}

function entryAuxiliaryLabel(entry: VoucherEntry) {
  return [entry.auxiliary_type && `辅助：${entry.auxiliary_type}${entry.auxiliary_id ? ` / ${entry.auxiliary_id}` : ''}`, entry.doc_number && `单据：${entry.doc_number}`, entry.quantity != null && `数量：${entry.quantity} ${entry.unit || ''}`, foreignCurrencyDescription(entry)].filter(Boolean).join('；')
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><p className="text-xs text-slate-500 dark:text-slate-400">{label}</p><p className="mt-1 break-words text-xs leading-5 text-slate-800 dark:text-slate-100">{value}</p></div>
}

function Placeholder({ message }: { message: string }) {
  return <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">{message}</div>
}
