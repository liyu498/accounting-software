import { ExportSplitButton } from './ExportSplitButton'
import { useState } from 'react'
import { canUseExportSource, downloadNewExport, recordExportJob, type ExportResource } from '../../lib/exportJobs'
import {useCompanyStore} from '../../stores/companyStore'
import {useAuthStore} from '../../stores/authStore'
import {
  accountingReportFileBase,
  buildAccountingReportPrintHtml,
  createAccountingReportExportModel,
  type AccountingReportKind,
  type AccountingHeaderGroup,
  type AccountingReportLayout,
} from '../../lib/accountingReportExport'
import { exportHtmlToPdf, sanitizePrintableHtml } from '../../lib/pdfExport'
import { exportRowsToXlsx } from '../../lib/xlsxExport'

interface AccountingReportExportActionsProps {
  sourceResource: ExportResource
  title: string
  companyName?: string
  periodLabel?: string
  accountingStandard?: string
  formCode?: string | null
  unit?: string
  reportKind: AccountingReportKind
  layout?: AccountingReportLayout
  exportHeaders: string[]
  headerGroups?: AccountingHeaderGroup[]
  exportRows: Array<Array<string | number>>
  onNotice?: (message: string) => void
  disabled?: boolean
}

function generatedAtLabel() {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date()).replace(/\//g, '-')
}

function columnWidths(headers: string[], rows: Array<Array<string | number>>) {
  return headers.map((header, index) => ({
    wch: Math.min(40, Math.max(10, header.length + 4, ...rows.map((row) => String(row[index] ?? '').length + 2))),
  }))
}

export function AccountingReportExportActions(props: AccountingReportExportActionsProps) {
  useAuthStore(state=>state.user)
  const permitted=canUseExportSource({scopeKind:'account',sourceResource:props.sourceResource},'export')
  const [busy, setBusy] = useState<'xlsx' | 'pdf' | 'print' | null>(null)
  const [status, setStatus] = useState('')
  const notify = (message: string) => {
    setStatus(message)
    props.onNotice?.(message)
  }
  const prepare = () => createAccountingReportExportModel({
    title: props.title,
    companyName: props.companyName,
    periodLabel: props.periodLabel,
    accountingStandard: props.accountingStandard,
    formCode: props.formCode,
    unit: props.unit,
    generatedAt: generatedAtLabel(),
    reportKind: props.reportKind,
    layout: props.layout,
    headers: props.exportHeaders,
    headerGroups: props.headerGroups,
    rows: props.exportRows,
  })
  const exportExcel = async () => {
    if(props.disabled||!permitted)return
    const companyId=useCompanyStore.getState().selectedCompanyId
    const model = prepare()
    setBusy('xlsx')
    try {
      const fileName = `${accountingReportFileBase(model.title, model.periodLabel)}.xlsx`
      const artifact=await exportRowsToXlsx({
        sheetRows: model.sheetRows,
        columnWidths: columnWidths(model.headers, props.exportRows),
        sheetName: model.title,
        fileName,
        merges: model.xlsxMerges,
        orientation: model.orientation,
        stickyRowsCount: 6,
        showGridLines: false,
        deferDownload:true,
      })
      const job=await recordExportJob({ scopeKind: 'account', companyId, sourceResource:props.sourceResource, artifact, fileName, moduleName: props.title, format: 'Excel', scope: model.periodLabel, templateKind: 'accounting', rowCount: model.rows.length })
      await downloadNewExport(job,artifact)
      notify(`已归档 ${model.rows.length} 行会计报表原件，并发起下载。`)
    } catch (error) {
      notify(`Excel 导出或下载中心登记失败：${String(error)}`)
    } finally {
      setBusy(null)
    }
  }
  const exportPdf = async () => {
    if(props.disabled||!permitted)return
    const companyId=useCompanyStore.getState().selectedCompanyId
    const model = prepare()
    setBusy('pdf')
    try {
      const fileName = `${accountingReportFileBase(model.title, model.periodLabel)}.pdf`
      const artifact=await exportHtmlToPdf({
        html: buildAccountingReportPrintHtml(model),
        fileName,
        pageTitle: model.title,
        deferDownload:true,
      })
      const job=await recordExportJob({ scopeKind: 'account', companyId, sourceResource:props.sourceResource, artifact, fileName, moduleName: props.title, format: 'PDF', scope: model.periodLabel, templateKind: 'accounting', rowCount: model.rows.length })
      await downloadNewExport(job,artifact)
      notify(`已归档 ${model.rows.length} 行会计报表原件，并发起 PDF 下载。`)
    } catch (error) {
      notify(`PDF 导出或下载中心登记失败：${String(error)}`)
    } finally {
      setBusy(null)
    }
  }
  const printReport = async () => {
    if(props.disabled||!permitted)return
    const companyId=useCompanyStore.getState().selectedCompanyId
    const model = prepare()
    const printWindow = window.open('', '_blank')
    if (!printWindow) {
      notify('浏览器阻止了打印窗口，请允许本应用打开打印预览后重试。')
      return
    }
    setBusy('print')
    try {
      printWindow.document.write(sanitizePrintableHtml(buildAccountingReportPrintHtml(model)))
      printWindow.document.close()
      printWindow.focus()
      await recordExportJob({ scopeKind: 'account', companyId, sourceResource:props.sourceResource, fileName: `${accountingReportFileBase(model.title, model.periodLabel)}-print`, moduleName: props.title, format: '打印预览', scope: model.periodLabel, templateKind: 'accounting', rowCount: model.rows.length })
      printWindow.print()
      notify(`已打开 ${model.title} 打印预览。`)
    } catch (error) {
      printWindow.close()
      notify(`打印任务未完成：${String(error)}`)
    } finally {
      setBusy(null)
    }
  }
  return <ExportSplitButton title={props.title} excelLabel="导出Excel" aria-label="更多导出与打印" disabled={props.disabled || !permitted || busy !== null} onExcel={exportExcel} onPdf={exportPdf} onPrint={printReport} status={status} />
}
