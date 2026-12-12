import { Link } from 'react-router-dom'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  FileCheck2,
  FilePlus2,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '../components/ui/Button'
import { hasDashboardDataScope } from '../lib/dashboardDataScope.js'
import { recordAuditLog } from '../lib/exportJobs'
import { automationApi, bankTransactionApi, type AutomationJob, type BankTransaction, type TaxDeclarationTask } from '../lib/api'
import { cn } from '../lib/utils'
import { useCompanyStore } from '../stores/companyStore'
import { useInvoiceStore } from '../stores/invoiceStore'
import { usePeriodStore } from '../stores/periodStore'
import { useVoucherStore } from '../stores/voucherStore'

type DashboardTodo = {
  module: string
  text: string
  due: string
  path: string
}

type DashboardProgress = {
  name: string
  percent: number
  description: string
  path: string
}

const dashboardProgressDefinitions: Array<Pick<DashboardProgress, 'name' | 'description' | 'path'>> = [
  { name: '资料采集', description: '发票、流水、工资与社保', path: '/invoices/output' },
  { name: 'AI 识别与建议', description: 'OCR、分类与规则建议', path: '/ai/jobs' },
  { name: '凭证核算', description: '制证、审核与附件追溯', path: '/vouchers' },
  { name: '报表与申报', description: '报表重算、税表取数确认', path: '/tax/workspace' },
]

function percentOf(completed: number, total: number) {
  return total > 0 ? Math.round((completed / total) * 100) : 0
}

function automationIsCompleted(job: AutomationJob) {
  return ['completed', 'confirmed'].includes(job.status.toLowerCase())
}

function automationNeedsReview(job: AutomationJob) {
  return ['queued', 'running', 'review', 'needs_review', 'awaiting_confirmation'].includes(job.status.toLowerCase())
}

function taxTaskStatus(task: TaxDeclarationTask) {
  if (task.declarationStatus === 'confirmed' || task.declarationStatus === 'submitted') return '已确认'
  if (task.validationStatus === 'passed') return '校验通过'
  if (task.riskCount > 0) return '需复核'
  return '待取数'
}

export function Dashboard() {
  const [operationNotice, setOperationNotice] = useState<string | null>(null)
  const [taxTasks, setTaxTasks] = useState<TaxDeclarationTask[]>([])
  const [automationJobs, setAutomationJobs] = useState<AutomationJob[]>([])
  const [bankTransactions, setBankTransactions] = useState<BankTransaction[]>([])
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId)
  const selectedCompany = useCompanyStore((state) =>
    state.companies.find((company) => company.id === state.selectedCompanyId),
  )
  const invoices = useInvoiceStore((state) => state.invoices)
  const fetchInvoices = useInvoiceStore((state) => state.fetchInvoices)
  const vouchers = useVoucherStore((state) => state.vouchers)
  const queryVouchers = useVoucherStore((state) => state.queryVouchers)
  const periods = usePeriodStore((state) => state.periods)
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId)
  const fetchPeriods = usePeriodStore((state) => state.fetchPeriods)
  const currentPeriod = useMemo(() => periods.find((period) => period.id === currentPeriodId), [currentPeriodId, periods])
  const currentPeriodLabel = currentPeriod
    ? `${currentPeriod.period_year}-${String(currentPeriod.period_month).padStart(2, '0')}`
    : ''
  const usesLiveDashboardData = hasDashboardDataScope({ companyId: selectedCompanyId, periodId: currentPeriodId })

  const reloadDashboardData = useCallback(async () => {
    if (!selectedCompanyId) return
    if (!currentPeriodId) {
      await fetchPeriods(selectedCompanyId)
      return
    }

    const [taxResult, jobsResult, bankResult] = await Promise.all([
      automationApi.getTaxDeclarationTasks({ companyId: selectedCompanyId, period: currentPeriodLabel }),
      automationApi.getAutomationJobs({ companyId: selectedCompanyId, period: currentPeriodLabel }),
      bankTransactionApi.getBankTransactions({ companyId: selectedCompanyId, period: currentPeriodLabel }),
      fetchInvoices({ company_id: selectedCompanyId, period_id: currentPeriodId }),
      queryVouchers({ company_id: selectedCompanyId, period_id: currentPeriodId, page: 1, page_size: 100 }),
    ])
    setTaxTasks(taxResult.success ? taxResult.data ?? [] : [])
    setAutomationJobs(jobsResult.success ? jobsResult.data ?? [] : [])
    setBankTransactions(bankResult.success ? bankResult.data ?? [] : [])
  }, [currentPeriodId, currentPeriodLabel, fetchInvoices, fetchPeriods, queryVouchers, selectedCompanyId])

  useEffect(() => {
    void reloadDashboardData()
  }, [reloadDashboardData])

  const outputInvoices = useMemo(() => invoices.filter((invoice) => invoice.invoice_type === 'output'), [invoices])
  const inputInvoices = useMemo(() => invoices.filter((invoice) => invoice.invoice_type === 'input'), [invoices])
  const matchedInvoices = useMemo(() => invoices.filter((invoice) => Boolean(invoice.voucher_id) || invoice.status === 'matched'), [invoices])
  const pendingVouchers = useMemo(() => vouchers.filter((voucher) => !['approved', 'posted'].includes(voucher.status.toLowerCase())), [vouchers])
  const unbalancedVouchers = useMemo(() => vouchers.filter((voucher) => voucher.total_debit !== voucher.total_credit), [vouchers])
  const pendingAutomationJobs = useMemo(() => automationJobs.filter(automationNeedsReview), [automationJobs])
  const pendingTaxTasks = useMemo(() => taxTasks.filter((task) => taxTaskStatus(task) !== '已确认'), [taxTasks])
  const pendingBankTransactions = useMemo(() => bankTransactions.filter((transaction) => transaction.status !== '已确认' && transaction.status !== '已生成凭证'), [bankTransactions])

  const stripMetrics = useMemo(() => {
    if (!usesLiveDashboardData) {
      return [
        { label: '销项发票', value: '0', sub: '暂无数据', path: '/invoices/output' },
        { label: '进项发票', value: '0', sub: '暂无数据', path: '/invoices/input' },
        { label: '银行流水', value: '0', sub: '暂无数据', path: '/bank' },
        { label: '会计凭证', value: '0', sub: '暂无数据', path: '/vouchers' },
        { label: 'AI 队列', value: '0', sub: '暂无数据', path: '/ai/jobs' },
        { label: '税务申报', value: '0', sub: '暂无数据', path: '/tax/workspace' },
      ]
    }
    return [
      { label: '销项发票', value: `${outputInvoices.length}`, sub: `已匹配 ${outputInvoices.filter((i) => i.voucher_id || i.status === 'matched').length}`, path: '/invoices/output' },
      { label: '进项发票', value: `${inputInvoices.length}`, sub: `未匹配 ${inputInvoices.filter((i) => !i.voucher_id && i.status !== 'matched').length}`, path: '/invoices/input' },
      { label: '银行流水', value: `${bankTransactions.length}`, sub: `待处理 ${pendingBankTransactions.length}`, path: '/bank' },
      { label: '会计凭证', value: `${vouchers.length}`, sub: `待审核 ${pendingVouchers.length}`, path: '/vouchers' },
      { label: 'AI 队列', value: `${automationJobs.length}`, sub: `待确认 ${pendingAutomationJobs.length}`, path: '/ai/jobs' },
      { label: '税务申报', value: `${taxTasks.length}`, sub: `待确认 ${pendingTaxTasks.length}`, path: '/tax/workspace' },
    ]
  }, [
    automationJobs.length,
    bankTransactions.length,
    inputInvoices,
    outputInvoices,
    pendingAutomationJobs.length,
    pendingBankTransactions.length,
    pendingTaxTasks.length,
    pendingVouchers.length,
    taxTasks.length,
    usesLiveDashboardData,
    vouchers.length,
  ])

  const todoRows = useMemo<DashboardTodo[]>(() => {
    if (!usesLiveDashboardData) return []
    const rows: DashboardTodo[] = []
    const pendingInputs = inputInvoices.filter((invoice) => !invoice.voucher_id && invoice.status !== 'matched').length
    if (pendingInputs > 0) rows.push({ module: '进项发票', text: `${pendingInputs} 张进项发票尚未匹配凭证`, due: '本期', path: '/invoices/input' })
    if (pendingBankTransactions.length > 0) rows.push({ module: '银行流水', text: `${pendingBankTransactions.length} 笔银行流水尚未匹配或生成凭证`, due: '本期', path: '/bank' })
    if (pendingAutomationJobs.length > 0) rows.push({ module: 'AI 自动化', text: `${pendingAutomationJobs.length} 项本地 AI 任务等待人工确认`, due: '本期', path: '/ai/jobs' })
    if (pendingVouchers.length > 0) rows.push({ module: '会计凭证', text: `${pendingVouchers.length} 张凭证尚未审核或过账`, due: '结账前', path: '/vouchers' })
    if (pendingTaxTasks.length > 0) rows.push({ module: '税务申报', text: `${pendingTaxTasks.length} 项税务任务尚未确认`, due: '本期', path: '/tax/workspace' })
    return rows
  }, [inputInvoices, pendingAutomationJobs.length, pendingBankTransactions.length, pendingTaxTasks.length, pendingVouchers.length, usesLiveDashboardData])

  const progress = useMemo<DashboardProgress[]>(() => {
    if (!usesLiveDashboardData) return dashboardProgressDefinitions.map((item) => ({ ...item, percent: 0 }))
    const invoiceTotal = invoices.length
    const recognized = automationJobs.filter((job) => job.jobType === 'document_ocr')
    return [
      { name: '资料采集', percent: percentOf(matchedInvoices.length, invoiceTotal), description: `已匹配 ${matchedInvoices.length}/${invoiceTotal}`, path: '/invoices/output' },
      { name: 'AI 识别与建议', percent: percentOf(recognized.filter(automationIsCompleted).length, recognized.length), description: `OCR 已完成 ${recognized.filter(automationIsCompleted).length}/${recognized.length}`, path: '/ai/jobs' },
      { name: '凭证核算', percent: percentOf(vouchers.length - pendingVouchers.length, vouchers.length), description: `已审核 ${vouchers.length - pendingVouchers.length}/${vouchers.length}`, path: '/vouchers' },
      { name: '报表与申报', percent: percentOf(taxTasks.filter((task) => taxTaskStatus(task) === '已确认').length, taxTasks.length), description: `已确认 ${taxTasks.filter((task) => taxTaskStatus(task) === '已确认').length}/${taxTasks.length}`, path: '/tax/workspace' },
    ]
  }, [automationJobs, invoices.length, matchedInvoices.length, pendingVouchers.length, taxTasks, usesLiveDashboardData, vouchers.length])

  const taxCalendarRows = useMemo(() => {
    if (!usesLiveDashboardData) return []
    return taxTasks.slice(0, 4).map((task) => ({ period: `所属期 ${task.period}`, name: task.taxType, status: taxTaskStatus(task) }))
  }, [taxTasks, usesLiveDashboardData])

  const risks = useMemo(() => {
    if (!usesLiveDashboardData) return [{ tone: 'green' as const, icon: CheckCircle2, text: '当前账期尚无已落库的风险检查数据。' }]
    const rows: Array<{ tone: 'red' | 'amber' | 'green'; icon: LucideIcon; text: string }> = []
    if (unbalancedVouchers.length > 0) rows.push({ tone: 'red', icon: AlertTriangle, text: `${unbalancedVouchers.length} 张凭证借贷不平，阻断结账。` })
    const unmatchedInputs = inputInvoices.filter((invoice) => !invoice.voucher_id && invoice.status !== 'matched').length
    if (unmatchedInputs > 0) rows.push({ tone: 'amber', icon: ClipboardList, text: `${unmatchedInputs} 张进项发票尚未匹配凭证。` })
    if (pendingBankTransactions.length > 0) rows.push({ tone: 'amber', icon: ClipboardList, text: `${pendingBankTransactions.length} 笔银行流水尚未匹配或生成凭证。` })
    const taxRisk = taxTasks.reduce((total, task) => total + task.riskCount, 0)
    if (taxRisk > 0) rows.push({ tone: 'amber', icon: ClipboardList, text: `${taxRisk} 项税务任务需要人工复核。` })
    if (rows.length === 0) rows.push({ tone: 'green', icon: CheckCircle2, text: invoices.length + vouchers.length + taxTasks.length + automationJobs.length > 0 ? '当前已落库数据未发现阻断风险。' : '当前账期尚无已落库的风险检查数据。' })
    return rows
  }, [automationJobs.length, inputInvoices, invoices.length, pendingBankTransactions.length, taxTasks, unbalancedVouchers.length, usesLiveDashboardData, vouchers.length])

  const handleRefreshProgress = () => {
    recordAuditLog({
      module: '账套工作台',
      action: '刷新业务处理进度',
      object: `${currentPeriodLabel || '未选择账期'}主链路看板`,
      level: '普通',
      result: '成功',
      status: '已通过',
      voucher: `${currentPeriodLabel || '未选择账期'}/工作台`,
      attachment: '进度快照',
    })
    void reloadDashboardData()
    setOperationNotice('已刷新当前账套的本地发票、凭证、AI 队列与税务任务。')
  }

  return (
    <main className="mx-auto max-w-[1440px] space-y-3">
      {/* Compact Header */}
      <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-card dark:border-[#26303d] dark:bg-[#141b23] sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">账套工作台</h1>
            {selectedCompany && (
              <span className="truncate rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600 dark:border-[#344254] dark:bg-[#19212b] dark:text-slate-300">
                {selectedCompany.name} · {currentPeriodLabel || '未选账期'}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            发票流水采集、AI 建议复核、凭证账簿与申报主链路概览。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={handleRefreshProgress}>
            <RefreshCw className="h-3.5 w-3.5" />
            刷新进度
          </Button>
          <Link
            to="/ai/jobs"
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:border-[#67c6df] dark:hover:text-[#67c6df]"
          >
            <Bot className="h-3.5 w-3.5" />
            AI 建议队列
          </Link>
          <Link
            to="/vouchers/new"
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] dark:bg-[#1e738e] dark:hover:bg-[#2487a6]"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            新增凭证
          </Link>
        </div>
      </div>

      {operationNotice && (
        <div className="rounded-md border border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/30 dark:text-sky-200">
          {operationNotice}
        </div>
      )}

      {/* Unified Horizontal Metrics Ribbon + 4-Step Pipeline */}
      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
        <div className="grid grid-cols-2 divide-x divide-y divide-slate-200 border-b border-slate-200 dark:divide-[#26303d] dark:border-[#26303d] md:grid-cols-3 md:divide-y-0 xl:grid-cols-6">
          {stripMetrics.map((item) => (
            <Link
              key={item.label}
              to={item.path}
              className="group block px-4 py-3 transition-colors hover:bg-slate-50 dark:hover:bg-[#19212b]"
            >
              <div className="text-[11px] font-medium text-slate-500 group-hover:text-[#145369] dark:text-slate-400 dark:group-hover:text-[#67c6df]">
                {item.label}
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {item.value}
                </span>
                <span className="truncate text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  {item.sub}
                </span>
              </div>
            </Link>
          ))}
        </div>

        <div className="grid gap-3 bg-slate-50/50 p-3 dark:bg-[#19212b]/50 md:grid-cols-2 xl:grid-cols-4">
          {progress.map((item, index) => (
            <Link
              key={item.name}
              to={item.path}
              className="rounded-md border border-slate-200 bg-white px-3 py-2.5 transition-colors hover:border-[#145369] dark:border-[#26303d] dark:bg-[#141b23] dark:hover:border-[#67c6df]"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-800 dark:text-slate-100">
                  {index + 1}. {item.name}
                </span>
                <span className="font-semibold tabular-nums text-[#145369] dark:text-[#67c6df]">
                  {item.percent}%
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-[#26303d]">
                <div
                  className="h-full rounded-full bg-[#145369] transition-all dark:bg-[#2a8fa8]"
                  style={{ width: `${item.percent}%` }}
                />
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {item.description}
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Main Content Split: Actionable Todos (Left 2/3) + Risk & Tax Calendar (Right 1/3) */}
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[1fr_340px]">
        <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">本期待办事项</h2>
            <Link to="/notifications" className="text-[11px] font-medium text-[#145369] hover:underline dark:text-[#67c6df]">
              全部待办 →
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600 dark:border-[#26303d] dark:bg-[#18202a] dark:text-slate-300">
                <tr>
                  <th className="px-4 py-2.5">模块</th>
                  <th className="px-4 py-2.5">待处理事项</th>
                  <th className="px-4 py-2.5">期限</th>
                  <th className="px-4 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#222c38]">
                {todoRows.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                      当前账期暂无待处理的本地任务。
                    </td>
                  </tr>
                ) : (
                  todoRows.map((item) => (
                    <tr key={`${item.module}-${item.text}`} className="hover:bg-slate-50/90 dark:hover:bg-[#1d2633]">
                      <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">{item.module}</td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{item.text}</td>
                      <td className="px-4 py-2.5 text-slate-500 dark:text-slate-400">{item.due}</td>
                      <td className="px-4 py-2.5 text-right">
                        <Link
                          to={item.path}
                          className="inline-flex items-center gap-1 font-medium text-[#145369] hover:underline dark:text-[#67c6df]"
                        >
                          处理
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <div className="space-y-3">
          <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]">
              <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">结账前风险检查</h2>
              <Link to="/risk-check" className="text-[11px] font-medium text-[#145369] hover:underline dark:text-[#67c6df]">
                详情
              </Link>
            </div>
            <div className="space-y-2 p-3 text-xs">
              {risks.map((risk) => (
                <div
                  key={risk.text}
                  className={cn(
                    'flex items-start gap-2 rounded-md border px-3 py-2',
                    risk.tone === 'red'
                      ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300'
                      : risk.tone === 'amber'
                        ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300',
                  )}
                >
                  <risk.icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="leading-5">{risk.text}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]">
              <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">本期税务日历</h2>
              <Link to="/tax/workspace" className="inline-flex items-center gap-1 text-[11px] font-medium text-[#145369] hover:underline dark:text-[#67c6df]">
                <FileCheck2 className="h-3 w-3" />
                申报台
              </Link>
            </div>
            <div className="space-y-1.5 p-3">
              {taxCalendarRows.length === 0 ? (
                <div className="rounded-md bg-slate-50 px-3 py-3 text-xs text-slate-500 dark:bg-[#19212b] dark:text-slate-400">
                  当前账期暂无已落库税务任务。
                </div>
              ) : (
                taxCalendarRows.map((item) => (
                  <div
                    key={`${item.name}-${item.period}`}
                    className="flex items-center justify-between rounded-md border border-slate-100 bg-slate-50/70 px-3 py-2 dark:border-[#26303d] dark:bg-[#19212b]"
                  >
                    <div className="flex items-center gap-2.5">
                      <CalendarDays className="h-3.5 w-3.5 text-[#145369] dark:text-[#67c6df]" />
                      <div>
                        <div className="text-xs font-medium text-slate-800 dark:text-slate-100">{item.name}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">{item.period}</div>
                      </div>
                    </div>
                    <span className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-300">
                      {item.status}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}
