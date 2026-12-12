import { FileDown, FileSpreadsheet, Printer } from 'lucide-react'
import { useRef, useState } from 'react'
import { useCompanyStore } from '../../stores/companyStore'
import { canUseExportSource, downloadNewExport, recordExportJob, type ExportResource } from '../../lib/exportJobs'
import {useAuthStore} from '../../stores/authStore'
import { exportHtmlToPdf, sanitizePrintableHtml } from '../../lib/pdfExport'
import { buildOperationalPrintHtml, createOperationalExportModel, operationalExportFileBase } from '../../lib/operationalExport'
import { exportRowsToXlsx } from '../../lib/xlsxExport'

interface OperationalExportActionsProps {
  title: string
  scopeKind?: 'account' | 'agency'
  sourceResource: ExportResource
  companyName?: string
  periodLabel?: string
  exportHeaders?: string[]
  exportRows?: Array<Array<string | number>>
  exportColumnFormats?: Record<string, string>
  onNotice?: (message: string) => void
  onFailure?: (format: 'Excel' | 'PDF' | '打印预览', error: unknown) => Promise<void>
  disabled?: boolean
}

interface TableSnapshot {
  headers: string[]
  rows: string[][]
}

function tableSnapshot(trigger: HTMLButtonElement | null): TableSnapshot | null {
  const root = trigger?.closest('[data-operational-export-root]')
  if (!root) return null
  const tables = Array.from(root.querySelectorAll('table'))
  const table = tables.sort((left, right) => right.querySelectorAll('tbody tr').length - left.querySelectorAll('tbody tr').length)[0]
  if (!table) return null

  const headers = Array.from(table.querySelectorAll('thead th')).map((cell) => cell.textContent || '')
  const rows = Array.from(table.querySelectorAll('tbody tr'))
    .map((row) => Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent || ''))
    .filter((row) => row.length > 0)
  return headers.length > 0 ? { headers, rows } : null
}

function generatedAtLabel() {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date()).replace(/\//g, '-')
}

function columnWidths(headers: string[], rows: string[][]) {
  return headers.map((header, index) => ({
    wch: Math.min(36, Math.max(12, header.length + 4, ...rows.map((row) => (row[index] || '').length + 2))),
  }))
}

export function OperationalExportActions({ title, scopeKind = 'account', sourceResource, companyName, periodLabel, exportHeaders, exportRows, exportColumnFormats, onNotice, onFailure, disabled = false }: OperationalExportActionsProps) {
  useAuthStore(state=>state.user)
  const permitted=canUseExportSource({scopeKind,sourceResource},'export')
  disabled=disabled||!permitted
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState<'xlsx' | 'pdf' | 'print' | null>(null)
  const [status, setStatus] = useState('')

  const notify = (message: string) => {
    setStatus(message)
    onNotice?.(message)
  }

  const reportFailure = async (format: 'Excel' | 'PDF' | '打印预览', error: unknown) => {
    try { await onFailure?.(format, error) }
    catch (auditError) { notify(`${format} 操作失败：${String(error)}；失败日志记录也未完成：${String(auditError)}`) }
  }

  const prepare = () => {
    if (disabled) return null
    const snapshot = exportHeaders && exportRows ? { headers: exportHeaders, rows: exportRows } : tableSnapshot(triggerRef.current)
    if (!snapshot) {
      notify('当前页面没有可导出的列表数据。')
      return null
    }
    const model = createOperationalExportModel({
      title,
      companyName: companyName?.trim() || (scopeKind === 'agency' ? '机构（名称未登记）' : undefined),
      periodLabel,
      generatedAt: generatedAtLabel(),
      headers: snapshot.headers,
      rows: snapshot.rows,
    })
    if (model.headers.length === 0) {
      notify('当前列表没有可导出的业务字段。')
      return null
    }
    return model
  }

  const exportExcel = async () => {
    const model = prepare()
    if (!model) return
    const companyId = scopeKind === 'agency' ? null : useCompanyStore.getState().selectedCompanyId
    setBusy('xlsx')
    try {
      const fileName = `${operationalExportFileBase(model.title, periodLabel)}.xlsx`
      const columnFormats: Record<number, string> = {}
      model.headers.forEach((header, index) => { const format = exportColumnFormats?.[header]; if (format) columnFormats[index] = format })
      const artifact = await exportRowsToXlsx({
        sheetRows: model.sheetRows,
        columnWidths: columnWidths(model.headers, model.rows),
        sheetName: model.title,
        fileName,
        merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(model.headers.length - 1, 0) } }],
        columnFormats,
        deferDownload:true,
      })
      const job=await recordExportJob({ scopeKind, companyId, sourceResource, artifact, fileName, moduleName: title, format: 'Excel', scope: periodLabel || '当前筛选', templateKind: scopeKind === 'agency' ? 'agency-list' : 'operational', rowCount: model.rows.length })
      await downloadNewExport(job,artifact)
      notify(`已归档 ${model.rows.length} 条记录的原件，并发起 Excel 下载。`)
    } catch (error) {
      notify(`Excel 导出或下载中心登记失败：${String(error)}`)
      await reportFailure('Excel', error)
    } finally {
      setBusy(null)
    }
  }

  const exportPdf = async () => {
    const model = prepare()
    if (!model) return
    const companyId = scopeKind === 'agency' ? null : useCompanyStore.getState().selectedCompanyId
    setBusy('pdf')
    try {
      const fileName = `${operationalExportFileBase(model.title, periodLabel)}.pdf`
      const artifact = await exportHtmlToPdf({
        html: buildOperationalPrintHtml(model),
        fileName,
        pageTitle: model.title,
        deferDownload:true,
      })
      const job=await recordExportJob({ scopeKind, companyId, sourceResource, artifact, fileName, moduleName: title, format: 'PDF', scope: periodLabel || '当前筛选', templateKind: scopeKind === 'agency' ? 'agency-list' : 'operational', rowCount: model.rows.length })
      await downloadNewExport(job,artifact)
      notify(`已归档 ${model.rows.length} 条记录的原件，并发起 PDF 下载。`)
    } catch (error) {
      notify(`PDF 导出或下载中心登记失败：${String(error)}`)
      await reportFailure('PDF', error)
    } finally {
      setBusy(null)
    }
  }

  const printList = async () => {
    const model = prepare()
    if (!model) return
    const companyId = scopeKind === 'agency' ? null : useCompanyStore.getState().selectedCompanyId
    setBusy('print')
    const printWindow = window.open('', '_blank')
    if (!printWindow) {
      notify('浏览器阻止了打印窗口，请允许本应用打开打印预览后重试。')
      await reportFailure('打印预览', new Error('浏览器阻止了打印窗口'))
      setBusy(null)
      return
    }
    try {
      printWindow.document.write(sanitizePrintableHtml(buildOperationalPrintHtml(model)))
      printWindow.document.close()
      printWindow.focus()
      await recordExportJob({ scopeKind, companyId, sourceResource, fileName: `${operationalExportFileBase(model.title, periodLabel)}-print`, moduleName: title, format: '打印预览', scope: periodLabel || '当前筛选', templateKind: scopeKind === 'agency' ? 'agency-list' : 'operational', rowCount: model.rows.length })
      printWindow.print()
      notify(`已打开 ${model.rows.length} 条当前筛选记录的打印预览。`)
    } catch (error) {
      printWindow.close()
      notify(`打印任务未完成：${String(error)}`)
      await reportFailure('打印预览', error)
    } finally {
      setBusy(null)
    }
  }

  const buttonClass = 'inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:border-[#145369] hover:bg-[#e9f3f6]/50 hover:text-[#145369] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:border-[#67c6df] dark:hover:bg-[#132b36] dark:hover:text-[#67c6df]'

  return <div className="flex flex-wrap gap-2" aria-label={`${title}导出操作`}>
    <button ref={triggerRef} type="button" disabled={disabled || busy !== null} onClick={() => void exportExcel()} className={buttonClass} title="导出当前筛选列表为 Excel"><FileSpreadsheet className="h-3.5 w-3.5" />导出Excel</button>
    <button type="button" disabled={disabled || busy !== null} onClick={() => void exportPdf()} className={buttonClass} title="导出当前筛选列表为 PDF"><FileDown className="h-3.5 w-3.5" />导出PDF</button>
    <button type="button" disabled={disabled || busy !== null} onClick={() => void printList()} className={buttonClass} title="打印当前筛选列表"><Printer className="h-3.5 w-3.5" />打印</button>
    <span className="sr-only" role="status" aria-live="polite">{status}</span>
  </div>
}
