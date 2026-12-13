export interface SubNavTab {
  label: string
  path: string
}

export interface SubNavGroup {
  id: string
  title: string
  ariaLabel?: string
  tabs: SubNavTab[]
}

export interface SearchableNavItem {
  id: string
  label: string
  group: string
  path: string
  scope: 'agency' | 'account'
  keywords?: string
}

export const AGENCY_NAV_GROUPS: Array<{
  id: string
  label: string
  path: string
  matchPaths: string[]
}> = [
  { id: 'agency-clients', label: '客户账套', path: '/', matchPaths: ['/', '/agency/clients'] },
  {
    id: 'agency-batch',
    label: '批量作业',
    path: '/agency/batch-ops',
    matchPaths: ['/agency/batch-ops', '/agency/health-check', '/agency/automation'],
  },
  {
    id: 'agency-auth',
    label: '授权中心',
    path: '/agency/authorizations',
    matchPaths: ['/agency/authorizations'],
  },
  {
    id: 'agency-stats',
    label: '数据统计',
    path: '/agency/data-stats',
    matchPaths: ['/agency/data-stats'],
  },
  {
    id: 'agency-downloads',
    label: '下载中心',
    path: '/agency/downloads',
    matchPaths: ['/agency/downloads'],
  },
  {
    id: 'agency-service',
    label: '服务与权限',
    path: '/agency/service-contracts',
    matchPaths: ['/agency/service-contracts', '/agency/invoice-management', '/agency/permissions'],
  },
]

export const MODULE_SUB_NAV_GROUPS: SubNavGroup[] = [
  {
    id: 'agency-batch',
    title: '机构批量作业',
    tabs: [
      { label: '批量操作', path: '/agency/batch-ops' },
      { label: '健康体检', path: '/agency/health-check' },
      { label: '财税自动化', path: '/agency/automation' },
    ],
  },
  {
    id: 'agency-service',
    title: '服务与权限',
    tabs: [
      { label: '服务合同', path: '/agency/service-contracts' },
      { label: '开票管理', path: '/agency/invoice-management' },
      { label: '权限设置', path: '/agency/permissions' },
    ],
  },
  {
    id: 'invoices',
    title: '发票管理',
    tabs: [
      { label: '销项发票', path: '/invoices/output' },
      { label: '进项发票', path: '/invoices/input' },
      { label: '票据凭证匹配', path: '/matching' },
    ],
  },
  {
    id: 'bank-cash',
    title: '资金流水',
    tabs: [
      { label: '银行流水', path: '/bank' },
      { label: '账单一览', path: '/bills' },
      { label: '银行对账', path: '/bank/reconciliation' },
      { label: '账户转账', path: '/transfers' },
    ],
  },
  {
    id: 'documents',
    title: '单据与报销',
    ariaLabel: '原始资料',
    tabs: [
      { label: '单据登记', path: '/documents' },
      { label: '票据', path: '/receipts' },
      { label: '费用报销', path: '/expenses/reimbursements' },
    ],
  },
  {
    id: 'payroll',
    title: '薪资与人员',
    ariaLabel: '人事业务',
    tabs: [
      { label: '薪酬表', path: '/payroll' },
      { label: '人员登记', path: '/employees' },
      { label: '社保公积金', path: '/social-security' },
      { label: '专项附加扣除', path: '/special-deductions' },
    ],
  },
  {
    id: 'assets',
    title: '固定资产',
    tabs: [
      { label: '折旧摊销', path: '/depreciation' },
      { label: '资产类别', path: '/settings/asset-categories' },
    ],
  },
  {
    id: 'files',
    title: '文件与附件',
    tabs: [
      { label: '附件中心', path: '/attachments' },
      { label: '导入历史', path: '/imports' },
      { label: '下载中心', path: '/downloads' },
    ],
  },
  {
    id: 'vouchers',
    title: '会计凭证',
    tabs: [
      { label: '凭证清单', path: '/vouchers' },
      { label: '新增凭证', path: '/vouchers/new' },
      { label: '凭证回收箱', path: '/settings/voucher-recycle' },
    ],
  },
  {
    id: 'ledgers',
    title: '账簿查询',
    ariaLabel: '账簿',
    tabs: [
      { label: '账簿总览', path: '/reports/ledgers' },
      { label: '科目余额表', path: '/reports/trial-balance' },
      { label: '科目汇总表', path: '/reports/account-summary' },
      { label: '总账', path: '/reports/general-ledger' },
      { label: '明细账', path: '/reports/subsidiary-ledger' },
      { label: '多栏账', path: '/reports/multi-column-ledger' },
      { label: '辅助余额表', path: '/reports/auxiliary-balance' },
      { label: '辅助核算账', path: '/reports/auxiliary-ledger' },
    ],
  },
  {
    id: 'settlement',
    title: '往来与核销',
    tabs: [
      { label: '应收核销', path: '/settlement/receivable' },
      { label: '应付核销', path: '/settlement/payable' },
      { label: '往来账龄', path: '/aging' },
    ],
  },
  {
    id: 'closing',
    title: '期末与风控',
    tabs: [
      { label: '期末结转', path: '/period-closing' },
      { label: '风险检查', path: '/risk-check' },
      { label: '结账管理', path: '/settings/period-management' },
    ],
  },
  {
    id: 'statements',
    title: '财务主表',
    ariaLabel: '财务报表',
    tabs: [
      { label: '报表总览', path: '/reports' },
      { label: '资产负债表', path: '/reports/balance-sheet' },
      { label: '利润表', path: '/reports/income-statement' },
      { label: '利润表季报', path: '/reports/income-quarter' },
      { label: '现金流量表', path: '/reports/cash-flow' },
      { label: '现金流量表季报', path: '/reports/cash-flow-quarter' },
      { label: '所有者权益变动表', path: '/reports/equity-change' },
    ],
  },
  {
    id: 'operating-reports',
    title: '往来与经营报表',
    tabs: [
      { label: '应收汇总表', path: '/reports/receivable-summary' },
      { label: '应收明细表', path: '/reports/receivable-detail' },
      { label: '应付汇总表', path: '/reports/payable-summary' },
      { label: '应付明细表', path: '/reports/payable-detail' },
      { label: '经营状况表', path: '/reports/operating-status' },
      { label: '经营业绩表', path: '/reports/operating-performance' },
    ],
  },
  {
    id: 'tax',
    title: '税务申报',
    tabs: [
      { label: '申报工作台', path: '/tax/workspace' },
      { label: '申报日历', path: '/tax/calendar' },
      { label: '税务报表总览', path: '/tax/reports' },
      { label: '增值税及附加', path: '/tax/vat' },
      { label: '扣缴所得税', path: '/tax/withholding' },
      { label: '印花税', path: '/tax/stamp' },
      { label: '企业所得税', path: '/tax/income' },
      { label: '社保费', path: '/tax/social-security' },
      { label: '财报报送', path: '/tax/finance-report' },
      { label: '非税收入', path: '/tax/non-tax' },
      { label: '回执缴款书', path: '/tax/receipts' },
    ],
  },
  {
    id: 'ai',
    title: 'AI 作业与规则',
    tabs: [
      { label: '任务队列', path: '/ai/jobs' },
      { label: '识别结果', path: '/ai/recognition' },
      { label: '凭证建议', path: '/ai/suggestions' },
      { label: '规则定义', path: '/ai/rules' },
    ],
  },
  {
    id: 'company-init',
    title: '企业与期初',
    tabs: [
      { label: '企业信息', path: '/settings/company-info' },
      { label: '期初余额', path: '/settings/initial-balances' },
      { label: '申报初始化', path: '/settings/tax-init' },
      { label: '历史凭证', path: '/settings/history-vouchers' },
      { label: '历史余额', path: '/settings/history-balances' },
      { label: '历史总账', path: '/settings/history-general-ledger' },
      { label: '历史明细', path: '/settings/history-subsidiary-ledger' },
    ],
  },
  {
    id: 'archives',
    title: '往来与辅助',
    tabs: [
      { label: '客户', path: '/settings/customers' },
      { label: '供应商', path: '/settings/suppliers' },
      { label: '其他往来', path: '/settings/other-contacts' },
      { label: '项目', path: '/settings/projects' },
      { label: '部门', path: '/settings/departments' },
      { label: '辅助类别', path: '/settings/auxiliary-categories' },
      { label: '辅助项目', path: '/settings/auxiliary-items' },
      { label: '账户登记', path: '/settings/accounts' },
      { label: '合同台账', path: '/settings/contracts' },
      { label: '业务标签', path: '/settings/tags' },
    ],
  },
  {
    id: 'subjects-rules',
    title: '科目与规则',
    tabs: [
      { label: '会计科目', path: '/settings/account-codes' },
      { label: '币别汇率', path: '/settings/currencies' },
      { label: '凭证模板', path: '/settings/voucher-templates' },
      { label: '常用摘要', path: '/settings/common-digests' },
      { label: '报表公式', path: '/settings/report-formulas' },
      { label: '发票规则', path: '/settings/invoice-rules' },
      { label: '流水规则', path: '/settings/bill-rules' },
      { label: '现金流映射', path: '/settings/cash-flow-mapping' },
      { label: '权益映射', path: '/settings/equity-change-mapping' },
      { label: '结转规则', path: '/settings/settlement-rules' },
    ],
  },
  {
    id: 'system-security',
    title: '系统与安全',
    tabs: [
      { label: '设置总览', path: '/settings' },
      { label: '审计日志', path: '/settings/audit-log' },
      { label: '打印模板', path: '/settings/print-templates' },
      { label: '税局接口', path: '/settings/tax-adapters' },
      { label: '银行接口', path: '/settings/bank-adapters' },
      { label: '备份恢复', path: '/settings/backup-restore' },
    ],
  },
  {
    id: 'inventory-ext',
    title: '存货与成本',
    tabs: [
      { label: '存货档案', path: '/inventory' },
      { label: '期初库存', path: '/inventory/opening' },
      { label: '出入库单', path: '/inventory/movements' },
      { label: '库存盘点', path: '/inventory/stocktakes' },
      { label: '成本结转', path: '/cost-carryover' },
      { label: '计量单位', path: '/units' },
    ],
  },
]

export function getModuleSubNav(pathname: string): SubNavGroup | null {
  return MODULE_SUB_NAV_GROUPS.find((group) => group.tabs.some((tab) => tab.path === pathname)) || null
}

const EXTENDED_MODULES_STORAGE_KEY = 'accounting-extended-modules-v1'

export function isExtendedModulesEnabled(companyId: string | null | undefined): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = JSON.parse(window.localStorage.getItem(EXTENDED_MODULES_STORAGE_KEY) || '{}')
    const key = companyId || 'default'
    return Boolean(raw && typeof raw === 'object' && raw[key])
  } catch {
    return false
  }
}

export function setExtendedModulesEnabled(companyId: string | null | undefined, enabled: boolean) {
  if (typeof window === 'undefined') return
  try {
    const raw = JSON.parse(window.localStorage.getItem(EXTENDED_MODULES_STORAGE_KEY) || '{}')
    const next = raw && typeof raw === 'object' ? { ...raw } : {}
    next[companyId || 'default'] = enabled
    window.localStorage.setItem(EXTENDED_MODULES_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // ignore storage errors
  }
}

export const ALL_SEARCHABLE_NAV_ITEMS: SearchableNavItem[] = [
  { id: 'cmd-home', label: '客户账套列表', group: '机构总览', path: '/', scope: 'agency', keywords: '首页 客户 总览 账套' },
  { id: 'cmd-agency-clients', label: '客户总览（机构视图）', group: '机构总览', path: '/agency/clients', scope: 'agency', keywords: '机构 客户' },
  { id: 'cmd-agency-batch', label: '机构批量操作', group: '机构总览', path: '/agency/batch-ops', scope: 'agency', keywords: '批量 申报 结账 采集' },
  { id: 'cmd-agency-health', label: '机构健康体检', group: '机构总览', path: '/agency/health-check', scope: 'agency', keywords: '风险 体检 扫描' },
  { id: 'cmd-agency-auto', label: '机构财税自动化', group: '机构总览', path: '/agency/automation', scope: 'agency', keywords: '自动化 任务' },
  { id: 'cmd-agency-auth', label: '机构授权中心', group: '机构总览', path: '/agency/authorizations', scope: 'agency', keywords: '税局 银行 授权' },
  { id: 'cmd-agency-stats', label: '机构数据统计', group: '机构总览', path: '/agency/data-stats', scope: 'agency', keywords: '统计 分析' },
  { id: 'cmd-agency-dl', label: '机构下载中心', group: '机构总览', path: '/agency/downloads', scope: 'agency', keywords: '下载 导出' },
  { id: 'cmd-agency-contracts', label: '服务合同与收费', group: '机构总览', path: '/agency/service-contracts', scope: 'agency', keywords: '合同 收费 协同' },
  { id: 'cmd-agency-invoice', label: '机构开票管理', group: '机构总览', path: '/agency/invoice-management', scope: 'agency', keywords: '开票 服务费' },
  { id: 'cmd-agency-perm', label: '角色权限管理', group: '机构总览', path: '/agency/permissions', scope: 'agency', keywords: '角色 权限 密码' },

  { id: 'cmd-dashboard', label: '账套工作台', group: '总览', path: '/dashboard', scope: 'account', keywords: '首页 看板 待办 进度' },
  { id: 'cmd-notifications', label: '通知待办', group: '总览', path: '/notifications', scope: 'account', keywords: '消息 提醒 待办' },

  ...MODULE_SUB_NAV_GROUPS.filter((g) => !g.id.startsWith('agency-')).flatMap((group) =>
    group.tabs.map((tab) => ({
      id: `cmd-${group.id}-${tab.path}`,
      label: tab.label,
      group: group.title,
      path: tab.path,
      scope: 'account' as const,
      keywords: `${group.title} ${tab.label}`,
    })),
  ),
  { id: 'cmd-purchase', label: '采购管理', group: '扩展业务', path: '/purchase', scope: 'account', keywords: '采购 订单 扩展' },
  { id: 'cmd-sales', label: '销售管理', group: '扩展业务', path: '/sales', scope: 'account', keywords: '销售 订单 扩展' },
]
