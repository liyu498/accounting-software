import React, { useMemo, useState, useSyncExternalStore } from 'react'
import {
  Activity,
  BadgeDollarSign,
  BookOpen,
  Bot,
  Briefcase,
  Calculator,
  ChevronDown,
  Coins,
  FileBarChart,
  FileCheck2,
  FileText,
  FolderArchive,
  HandCoins,
  Landmark,
  LayoutDashboard,
  Package,
  ReceiptText,
  Settings,
  Shield,
  SlidersHorizontal,
  TrendingUp,
  Users,
} from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { cn } from '../../lib/utils'
import {
  isExtendedModulesEnabled,
  setExtendedModulesEnabled,
} from '../../lib/navigationConfig'
import {
  subscribeWorkspaces,
  workspaceKey,
  workspacePath,
  workspaceScope,
  workspaceSnapshot,
} from '../../lib/workspaceSession.js'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'
import { CompanySelector } from '../settings/CompanySelector'
import { DesktopShell } from './DesktopShell'
import { ModuleSubNav } from './ModuleSubNav'
import { WorkspaceTabs } from './WorkspaceTabs'

interface SidebarItem {
  id: string
  label: string
  icon: React.ReactNode
  path: string
  matchPaths?: string[]
}

interface SidebarSection {
  id: string
  label: string
  items: SidebarItem[]
}

const topLevelItems: SidebarItem[] = [
  { id: 'dashboard', label: '工作台', icon: <LayoutDashboard className="h-4 w-4" />, path: '/dashboard' },
  { id: 'notifications', label: '通知待办', icon: <FileCheck2 className="h-4 w-4" />, path: '/notifications' },
]

const coreSections: SidebarSection[] = [
  {
    id: 'business',
    label: '业务采集',
    items: [
      {
        id: 'invoices',
        label: '发票管理',
        icon: <ReceiptText className="h-4 w-4" />,
        path: '/invoices/output',
        matchPaths: ['/invoices/output', '/invoices/input', '/matching'],
      },
      {
        id: 'bank-cash',
        label: '资金流水',
        icon: <Landmark className="h-4 w-4" />,
        path: '/bank',
        matchPaths: ['/bank', '/bills', '/bank/reconciliation', '/transfers'],
      },
      {
        id: 'documents',
        label: '单据报销',
        icon: <FileText className="h-4 w-4" />,
        path: '/documents',
        matchPaths: ['/documents', '/receipts', '/expenses/reimbursements'],
      },
      {
        id: 'payroll',
        label: '薪资社保',
        icon: <HandCoins className="h-4 w-4" />,
        path: '/payroll',
        matchPaths: ['/payroll', '/employees', '/social-security', '/special-deductions'],
      },
      {
        id: 'depreciation',
        label: '固定资产',
        icon: <Calculator className="h-4 w-4" />,
        path: '/depreciation',
        matchPaths: ['/depreciation', '/settings/asset-categories'],
      },
      {
        id: 'attachments',
        label: '文件附件',
        icon: <FolderArchive className="h-4 w-4" />,
        path: '/attachments',
        matchPaths: ['/attachments', '/imports', '/downloads'],
      },
    ],
  },
  {
    id: 'finance',
    label: '财务核算',
    items: [
      {
        id: 'vouchers',
        label: '会计凭证',
        icon: <FileText className="h-4 w-4" />,
        path: '/vouchers',
        matchPaths: ['/vouchers', '/vouchers/new', '/settings/voucher-recycle'],
      },
      {
        id: 'ledgers',
        label: '账簿查询',
        icon: <BookOpen className="h-4 w-4" />,
        path: '/reports/trial-balance',
        matchPaths: [
          '/reports/ledgers',
          '/reports/trial-balance',
          '/reports/account-summary',
          '/reports/general-ledger',
          '/reports/subsidiary-ledger',
          '/reports/multi-column-ledger',
          '/reports/auxiliary-balance',
          '/reports/auxiliary-ledger',
        ],
      },
      {
        id: 'settlement',
        label: '往来核销',
        icon: <Coins className="h-4 w-4" />,
        path: '/settlement/receivable',
        matchPaths: ['/settlement/receivable', '/settlement/payable', '/aging'],
      },
      {
        id: 'period-closing',
        label: '期末与风控',
        icon: <Shield className="h-4 w-4" />,
        path: '/period-closing',
        matchPaths: ['/period-closing', '/risk-check', '/settings/period-management'],
      },
    ],
  },
  {
    id: 'reports',
    label: '财务报表',
    items: [
      {
        id: 'statements',
        label: '会计主表',
        icon: <FileBarChart className="h-4 w-4" />,
        path: '/reports/balance-sheet',
        matchPaths: [
          '/reports',
          '/reports/balance-sheet',
          '/reports/income-statement',
          '/reports/income-quarter',
          '/reports/cash-flow',
          '/reports/cash-flow-quarter',
          '/reports/equity-change',
        ],
      },
      {
        id: 'operating-reports',
        label: '往来与经营',
        icon: <TrendingUp className="h-4 w-4" />,
        path: '/reports/receivable-summary',
        matchPaths: [
          '/reports/receivable-summary',
          '/reports/receivable-detail',
          '/reports/payable-summary',
          '/reports/payable-detail',
          '/reports/operating-status',
          '/reports/operating-performance',
        ],
      },
    ],
  },
  {
    id: 'tax',
    label: '税务申报',
    items: [
      {
        id: 'tax-workspace',
        label: '申报工作台',
        icon: <BadgeDollarSign className="h-4 w-4" />,
        path: '/tax/workspace',
        matchPaths: [
          '/tax/workspace',
          '/tax/calendar',
          '/tax/reports',
          '/tax/vat',
          '/tax/withholding',
          '/tax/stamp',
          '/tax/income',
          '/tax/social-security',
          '/tax/finance-report',
          '/tax/non-tax',
          '/tax/receipts',
        ],
      },
    ],
  },
  {
    id: 'ai-modules',
    label: 'AI自动化',
    items: [
      {
        id: 'ai-jobs',
        label: 'AI 作业与规则',
        icon: <Bot className="h-4 w-4" />,
        path: '/ai/jobs',
        matchPaths: ['/ai/jobs', '/ai/recognition', '/ai/suggestions', '/ai/rules'],
      },
    ],
  },
  {
    id: 'settings-nav',
    label: '账套设置',
    items: [
      {
        id: 'company-init',
        label: '企业与期初',
        icon: <Activity className="h-4 w-4" />,
        path: '/settings/company-info',
        matchPaths: [
          '/settings/company-info',
          '/settings/initial-balances',
          '/settings/tax-init',
          '/settings/history-vouchers',
          '/settings/history-balances',
          '/settings/history-general-ledger',
          '/settings/history-subsidiary-ledger',
        ],
      },
      {
        id: 'archives',
        label: '往来与辅助',
        icon: <Users className="h-4 w-4" />,
        path: '/settings/customers',
        matchPaths: [
          '/settings/customers',
          '/settings/suppliers',
          '/settings/other-contacts',
          '/settings/projects',
          '/settings/departments',
          '/settings/auxiliary-categories',
          '/settings/auxiliary-items',
          '/settings/accounts',
          '/settings/contracts',
          '/settings/tags',
        ],
      },
      {
        id: 'subjects-rules',
        label: '科目与规则',
        icon: <SlidersHorizontal className="h-4 w-4" />,
        path: '/settings/account-codes',
        matchPaths: [
          '/settings/account-codes',
          '/settings/currencies',
          '/settings/voucher-templates',
          '/settings/common-digests',
          '/settings/report-formulas',
          '/settings/invoice-rules',
          '/settings/bill-rules',
          '/settings/cash-flow-mapping',
          '/settings/equity-change-mapping',
          '/settings/settlement-rules',
        ],
      },
      {
        id: 'system-security',
        label: '系统与安全',
        icon: <Settings className="h-4 w-4" />,
        path: '/settings/audit-log',
        matchPaths: [
          '/settings',
          '/settings/audit-log',
          '/settings/print-templates',
          '/settings/tax-adapters',
          '/settings/bank-adapters',
          '/settings/backup-restore',
        ],
      },
    ],
  },
]

const extendedBusinessItems: SidebarItem[] = [
  { id: 'purchase-management', label: '采购管理', icon: <Briefcase className="h-4 w-4" />, path: '/purchase' },
  { id: 'sales-management', label: '销售管理', icon: <Briefcase className="h-4 w-4" />, path: '/sales' },
  {
    id: 'inventory-ext',
    label: '存货与成本',
    icon: <Package className="h-4 w-4" />,
    path: '/inventory',
    matchPaths: [
      '/inventory',
      '/inventory/opening',
      '/inventory/movements',
      '/inventory/stocktakes',
      '/cost-carryover',
      '/units',
    ],
  },
]

const extraTabLabelEntries: Array<{ label: string; path: string }> = [
  { label: '期初库存', path: '/inventory/opening' },
  { label: '库存盘点', path: '/inventory/stocktakes' },
]

const extraTabLabels: Record<string, string> = {
  '/dashboard': '工作台',
  '/notifications': '通知待办',
  '/invoices/output': '销项发票',
  '/invoices/input': '进项发票',
  '/matching': '票据凭证匹配',
  '/bank': '银行流水',
  '/bills': '账单一览',
  '/bank/reconciliation': '银行对账',
  '/transfers': '账户转账',
  '/documents': '单据登记',
  '/receipts': '票据',
  '/expenses/reimbursements': '费用报销',
  '/payroll': '薪酬表',
  '/employees': '人员登记',
  '/social-security': '社保公积金',
  '/special-deductions': '专项附加扣除',
  '/depreciation': '折旧摊销',
  '/settings/asset-categories': '资产类别',
  '/attachments': '附件中心',
  '/imports': '导入历史',
  '/downloads': '下载中心',
  '/vouchers': '会计凭证',
  '/vouchers/new': '新增会计凭证',
  '/settings/voucher-recycle': '会计凭证回收箱',
  '/reports/ledgers': '账簿总览',
  '/reports/trial-balance': '科目余额表',
  '/reports/account-summary': '科目汇总表',
  '/reports/general-ledger': '总账',
  '/reports/subsidiary-ledger': '明细账',
  '/reports/multi-column-ledger': '多栏账',
  '/reports/auxiliary-balance': '辅助余额表',
  '/reports/auxiliary-ledger': '辅助核算账',
  '/settlement/receivable': '应收核销',
  '/settlement/payable': '应付核销',
  '/aging': '往来账龄',
  '/period-closing': '期末结转',
  '/risk-check': '风险检查',
  '/settings/period-management': '结账管理',
  '/reports': '财务报表',
  '/reports/balance-sheet': '资产负债表',
  '/reports/income-statement': '利润表',
  '/reports/income-quarter': '利润表季报',
  '/reports/cash-flow': '现金流量表',
  '/reports/cash-flow-quarter': '现金流量表季报',
  '/reports/equity-change': '所有者权益变动表',
  '/reports/receivable-summary': '应收汇总表',
  '/reports/receivable-detail': '应收明细表',
  '/reports/payable-summary': '应付汇总表',
  '/reports/payable-detail': '应付明细表',
  '/reports/operating-status': '经营状况表',
  '/reports/operating-performance': '经营业绩表',
  '/tax/workspace': '申报工作台',
  '/tax/calendar': '申报日历',
  '/tax/reports': '税务报表总览',
  '/tax/vat': '增值税及附加',
  '/tax/withholding': '扣缴所得税',
  '/tax/stamp': '印花税',
  '/tax/income': '企业所得税',
  '/tax/social-security': '社保费',
  '/tax/finance-report': '财报报送',
  '/tax/non-tax': '非税收入',
  '/tax/receipts': '回执缴款书',
  '/ai/jobs': 'AI任务队列',
  '/ai/recognition': '识别结果',
  '/ai/suggestions': '凭证建议',
  '/ai/rules': 'AI规则定义',
  '/settings/company-info': '企业信息',
  '/settings/initial-balances': '期初余额',
  '/settings/tax-init': '申报初始化',
  '/settings/history-vouchers': '历史凭证',
  '/settings/history-balances': '历史科目余额表',
  '/settings/history-general-ledger': '历史总账',
  '/settings/history-subsidiary-ledger': '历史明细账',
  '/settings/customers': '客户',
  '/settings/suppliers': '供应商',
  '/settings/other-contacts': '其他往来',
  '/settings/projects': '项目',
  '/settings/departments': '部门',
  '/settings/auxiliary-categories': '辅助核算类别',
  '/settings/auxiliary-items': '辅助核算项目',
  '/settings/accounts': '账户登记',
  '/settings/contracts': '合同台账',
  '/settings/tags': '业务标签',
  '/settings/account-codes': '科目',
  '/settings/currencies': '币别管理',
  '/settings/voucher-templates': '凭证模板',
  '/settings/common-digests': '常用摘要',
  '/settings/report-formulas': '报表公式',
  '/settings/invoice-rules': '发票匹配规则',
  '/settings/bill-rules': '流水匹配规则',
  '/settings/cash-flow-mapping': '现金流量映射',
  '/settings/equity-change-mapping': '权益变动映射',
  '/settings/settlement-rules': '结转规则',
  '/settings': '设置总览',
  '/settings/audit-log': '审计日志',
  '/settings/print-templates': '打印模板',
  '/settings/tax-adapters': '税局接口配置',
  '/settings/bank-adapters': '银行接口配置',
  '/settings/backup-restore': '备份恢复',
  '/purchase': '采购管理',
  '/sales': '销售管理',
  '/inventory': '存货设置',
  '/inventory/opening': '期初库存',
  '/inventory/movements': '出入库单',
  '/inventory/stocktakes': '库存盘点',
  '/cost-carryover': '成本结转',
  '/units': '计量单位',
}

function isSidebarItemActive(item: SidebarItem, pathname: string) {
  if (item.path === pathname) return true
  if (item.matchPaths?.includes(pathname)) return true
  if (item.path === '/vouchers' && (pathname.startsWith('/vouchers/edit/') || pathname.startsWith('/vouchers/detail/'))) {
    return true
  }
  return false
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  const { user } = useAuthStore()
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId)
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId)
  const currentPeriod = usePeriodStore((state) =>
    state.periods.find((period) => period.id === state.currentPeriodId),
  )

  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set())
  const [extendedEnabled, setExtendedEnabled] = useState<boolean>(() =>
    isExtendedModulesEnabled(selectedCompanyId) ||
    extendedBusinessItems.some((item) => isSidebarItemActive(item, location.pathname)),
  )

  const workspaceTabs = useSyncExternalStore(subscribeWorkspaces, workspaceSnapshot) as {
    key: string
    revision: number
  }[]
  const workspaceId = workspaceKey(
    workspaceScope(user?.id, selectedCompanyId, currentPeriodId),
    workspacePath(location.pathname, location.search),
  )
  const workspaceRevision = workspaceTabs.find((tab) => tab.key === workspaceId)?.revision || 0

  const workspaceLabels = useMemo(
    () => ({
      ...extraTabLabels,
      ...Object.fromEntries(extraTabLabelEntries.map((item) => [item.path, item.label])),
    }),
    [],
  )

  const toggleSection = (sectionId: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev)
      if (next.has(sectionId)) next.delete(sectionId)
      else next.add(sectionId)
      return next
    })
  }

  const toggleExtended = () => {
    const next = !extendedEnabled
    setExtendedEnabled(next)
    setExtendedModulesEnabled(selectedCompanyId, next)
  }

  const periodStatusLabel = currentPeriod
    ? currentPeriod.status === 'closed'
      ? '已结账'
      : '开放中'
    : null

  return (
    <DesktopShell
      mode="account"
      headerLeft={
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="min-w-0 flex-1 sm:max-w-[430px]">
            <CompanySelector />
          </div>
          {periodStatusLabel && (
            <span
              className={cn(
                'hidden shrink-0 items-center rounded px-2 py-0.5 text-[11px] font-medium md:inline-flex',
                currentPeriod?.status === 'closed'
                  ? 'border border-slate-200 bg-slate-100 text-slate-600 dark:border-[#344254] dark:bg-[#19212b] dark:text-slate-300'
                  : 'border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300',
              )}
            >
              {periodStatusLabel}
            </span>
          )}
        </div>
      }
      subHeader={
        <>
          <WorkspaceTabs labels={workspaceLabels} />
          <ModuleSubNav />
        </>
      }
      sidebarContent={(closeMobile) => (
        <div className="space-y-3">
          <div className="space-y-0.5">
            {topLevelItems.map((item) => (
              <SidebarNavLink
                key={item.id}
                item={item}
                active={isSidebarItemActive(item, location.pathname)}
                onClick={closeMobile}
              />
            ))}
          </div>

          {coreSections.map((section) => {
            const collapsed = collapsedSections.has(section.id)
            return (
              <div key={section.id}>
                <button
                  type="button"
                  onClick={() => toggleSection(section.id)}
                  className="flex h-7 w-full items-center justify-between rounded px-2 text-[11px] font-semibold tracking-wide text-slate-600 hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#19212b] dark:hover:text-slate-200"
                >
                  <span>{section.label}</span>
                  <ChevronDown
                    className={cn('h-3 w-3 transition-transform', collapsed && '-rotate-90')}
                  />
                </button>
                {!collapsed && (
                  <div className="mt-0.5 space-y-0.5">
                    {section.items.map((item) => (
                      <SidebarNavLink
                        key={item.id}
                        item={item}
                        active={isSidebarItemActive(item, location.pathname)}
                        onClick={closeMobile}
                      />
                    ))}
                  </div>
                )}
              </div>
            )
          })}

          <div className="border-t border-slate-200 pt-2 dark:border-[#26303d]">
            <button
              type="button"
              onClick={toggleExtended}
              aria-expanded={extendedEnabled}
              className="flex h-7 w-full items-center justify-between rounded px-2 text-[11px] font-semibold text-slate-600 hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#19212b] dark:hover:text-slate-200"
            >
              <span>扩展业务（采销/存货）</span>
              <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-[#1c2430] dark:text-slate-300">
                {extendedEnabled ? '已启用' : '收起'}
              </span>
            </button>
            {extendedEnabled && (
              <div className="mt-1 space-y-0.5">
                {extendedBusinessItems.map((item) => (
                  <SidebarNavLink
                    key={item.id}
                    item={item}
                    active={isSidebarItemActive(item, location.pathname)}
                    onClick={closeMobile}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    >
      <div key={`${workspaceId}:${workspaceRevision}`} className="min-h-full min-w-0">
        {children}
      </div>
    </DesktopShell>
  )
}

function SidebarNavLink({
  item,
  active,
  onClick,
}: {
  item: SidebarItem
  active: boolean
  onClick: () => void
}) {
  return (
    <Link
      to={item.path}
      onClick={onClick}
      className={cn(
        'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-xs font-medium transition-colors',
        active
          ? 'bg-[#e9f3f6] text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]'
          : 'text-slate-700 hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-[#19212b] dark:hover:text-white',
      )}
    >
      <span className={cn('shrink-0', active ? 'text-[#145369] dark:text-[#67c6df]' : 'text-slate-400 dark:text-slate-500')}>
        {item.icon}
      </span>
      <span className="truncate">{item.label}</span>
    </Link>
  )
}
