import { type ChangeEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  BarChart3,
  Building2,
  CheckSquare,
  ChevronDown,
  CloudDownload,
  ClipboardList,
  Download,
  KeyRound,
  Notebook,
  Plus,
  Search,
  SlidersHorizontal,
  UploadCloud,
} from 'lucide-react'
import { DesktopShell } from '../components/layout/DesktopShell'
import { ChinaRegionSelect } from '../components/forms/ChinaRegionSelect'
import { AgencyPipelineDispatchDialog, type AgencyDispatchTarget } from '../components/operations/AgencyPipelineDispatchDialog'
import { DocumentDialog } from '../components/operations/DocumentDialog'
import { OperationalPagination } from '../components/operations/OperationalPagination'
import { Button } from '../components/ui/Button'
import { DetailDrawer } from '../components/ui/DetailDrawer'
import { RowActionMenu, type RowActionItem } from '../components/ui/RowActionMenu'
import { useWarningToast } from '../components/ui/Toast'
import { agencyApi, automationApi, companyMemoApi, type AdapterAuthorization, type AgencyCompanyProgress } from '../lib/api'
import { agencyPipelineFilters, buildAgencyRolePipeline, type classifyAgencyRolePipeline } from '../lib/agencyRolePipelineWorkflow.js'
import { previewPeriodLabel } from '../lib/browserPreviewPeriod'
import { assertCompanyProfileCurrent, companyProfileDraft, companyProfileInput, validateCompanyProfileContext } from '../lib/companyProfileWorkflow.js'
import {
  buildEnableYearOptions,
  defaultChinaRegion,
  enterpriseTypeOptions,
  industryOptions,
  isValidEnableYear,
  withCurrentReferenceOption,
} from '../lib/companyReferenceData.js'
import { validateCompanyCreation } from '../lib/companyValidation.js'
import { AccountingSystem, accountingSystemLabels, TaxpayerType } from '../lib/constants'
import { downloadNewExport, recordAuditLog, recordExportJob } from '../lib/exportJobs'
import { assertLocalFileWithinLimit, MAX_STRUCTURED_IMPORT_FILE_BYTES } from '../lib/fileLimits'
import { buildFilterValues } from '../lib/filterOptions.js'
import { AGENCY_NAV_GROUPS } from '../lib/navigationConfig'
import { paginateOperationalRows } from '../lib/operationalPagination'
import { invoke, isTauri } from '../lib/tauri'
import { cn } from '../lib/utils'
import { exportRowsToXlsx } from '../lib/xlsxExport'
import { currentActorName, useAuthStore } from '../stores/authStore'
import { useCompanyStore, type Company } from '../stores/companyStore'
import { usePeriodStore } from '../stores/periodStore'

interface AccountRow {
  id: string
  code: string
  name: string
  taxId: string
  region: string
  enterpriseType: string
  taxType: string
  collectStatus: string
  importedAt: string
  servicePeriod: string
  period: string
  taxOffice: string
  status: string
}

interface CompanyMemo {
  content: string
  reminderDate: string
  updatedAt: string
}

const COMPANY_MEMO_STORAGE_KEY = 'accounting-company-memos-v1'

function loadCompanyMemos(): Record<string, CompanyMemo> {
  if (typeof window === 'undefined') return {}
  try {
    const saved = JSON.parse(window.localStorage.getItem(COMPANY_MEMO_STORAGE_KEY) || '{}')
    return saved && typeof saved === 'object' ? saved : {}
  } catch {
    return {}
  }
}

function saveCompanyMemos(memos: Record<string, CompanyMemo>) {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(COMPANY_MEMO_STORAGE_KEY, JSON.stringify(memos))
}

const currentYear = new Date().getFullYear()

const emptyCompanyForm = {
  name: '',
  code: '',
  taxId: '',
  province: defaultChinaRegion.province,
  city: defaultChinaRegion.city,
  district: defaultChinaRegion.district,
  taxpayerType: 'general' as TaxpayerType,
  accountingSystem: 'small_enterprise' as AccountingSystem,
  enableYear: currentYear,
  enableMonth: new Date().getMonth() + 1,
  serviceStart: '',
  serviceEnd: '',
  industry: '',
  enterpriseType: '私营有限责任公司',
  taxLoginPerson: '',
  taxLoginIdentity: '',
  taxLoginMethod: '',
  taxLoginAccount: '',
  individualVerifyMethod: '待确认',
  businessContactPhone: '',
  businessContactEmail: '',
}

type CompanyForm = typeof emptyCompanyForm
type CompanyProfileContext = { company: Company; policy_locked: boolean }
const authorizationFields = ['taxLoginPerson', 'taxLoginIdentity', 'taxLoginMethod', 'taxLoginAccount', 'individualVerifyMethod', 'businessContactPhone', 'businessContactEmail'] as const
const authorizationDefinition = (form: CompanyForm) => JSON.stringify(authorizationFields.map((key) => form[key]))

interface CompanyImportCandidate {
  code: string
  name: string
  tax_id: string
  tax_type: TaxpayerType
  industry: string
  accounting_system: AccountingSystem
  province: string
  city: string
  district: string
  enterprise_type: string
  service_start: string
  service_end: string
  enable_year: number
  enable_month: number
}

function normalizeCompanyImportHeader(value: string) {
  return value.replace(/\s+/g, '').replace(/[：:*]/g, '').trim()
}

function findCompanyImportHeaderRow(rows: string[][]) {
  return rows.findIndex((row) => {
    const headers = row.map((value) => normalizeCompanyImportHeader(value))
    return (
      headers.some((header) => header.includes('企业名称') || header.includes('客户名称')) &&
      headers.some((header) => header.includes('纳税人识别号') || header.includes('税号'))
    )
  })
}

function parseCsvTable(text: string) {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        cell += '"'
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (char === ',' && !quoted) {
      row.push(cell.trim())
      cell = ''
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell.trim())
      if (row.some(Boolean)) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += char
    }
  }

  row.push(cell.trim())
  if (row.some(Boolean)) rows.push(row)
  return rows
}

function importCellText(value: unknown) {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return value === null || value === undefined ? '' : String(value).trim()
}

async function readCompanyImportTable(file: File) {
  assertLocalFileWithinLimit(file, MAX_STRUCTURED_IMPORT_FILE_BYTES, '企业档案导入文件')
  const fileName = file.name.toLowerCase()
  if (fileName.endsWith('.xlsx')) {
    const { readSheet } = await import('read-excel-file/browser')
    const rows = await readSheet(file)
    return rows.map((row) => row.map(importCellText))
  }
  if (fileName.endsWith('.csv')) return parseCsvTable(await file.text())
  throw new Error('仅支持 .xlsx 或 .csv 企业档案文件')
}

function importValue(row: Record<string, string>, ...aliases: string[]) {
  for (const alias of aliases) {
    const value = row[normalizeCompanyImportHeader(alias)]
    if (value) return value
  }
  return ''
}

function mapImportedTaxpayerType(value: string): TaxpayerType {
  return value.includes('一般') ? 'general' : 'small'
}

function mapImportedAccountingSystem(value: string): AccountingSystem {
  if (value.includes('企业会计准则') && !value.includes('小企业')) return 'enterprise'
  if (value.includes('民间非营利')) return 'non_profit'
  if (value.includes('合作社')) return 'cooperative'
  return 'small_enterprise'
}

function parseImportedEnablePeriod(row: Record<string, string>) {
  const period = importValue(row, '启用期间', '账期')
  const match = period.match(/((?:19|20)\d{2})\D+(\d{1,2})/)
  const importedYear = Number(importValue(row, '启用年')) || Number(match?.[1]) || currentYear
  const year = isValidEnableYear(importedYear, currentYear) ? importedYear : currentYear
  const month = Number(importValue(row, '启用月')) || Number(match?.[2]) || new Date().getMonth() + 1
  return { enable_year: year, enable_month: Math.min(Math.max(month, 1), 12) }
}

function buildCompanyImportCandidate(
  row: Record<string, string>,
  index: number,
): { candidate?: CompanyImportCandidate; error?: string } {
  const name = importValue(row, '企业名称', '客户名称')
  const taxId = importValue(row, '纳税人识别号', '税号')
  if (!name || !taxId) return { error: `第 ${index + 1} 行缺少企业名称或纳税人识别号` }
  const accountingSystemValue = importValue(row, '会计制度')
  if (accountingSystemValue.includes('政府')) return { error: `第 ${index + 1} 行为政府会计制度，当前账套模板暂不支持导入` }

  const region = importValue(row, '地区').split(/[\s/，,]+/).filter(Boolean)
  const { enable_year, enable_month } = parseImportedEnablePeriod(row)
  return {
    candidate: {
      code: importValue(row, '企业编码', '客户编码', '编码') || `KHIMP${Date.now().toString().slice(-8)}${String(index + 1).padStart(3, '0')}`,
      name,
      tax_id: taxId,
      tax_type: mapImportedTaxpayerType(importValue(row, '纳税人资格', '纳税人类型')),
      industry: importValue(row, '会计行业', '行业'),
      accounting_system: mapImportedAccountingSystem(accountingSystemValue),
      province: importValue(row, '省', '省份') || region[0] || '',
      city: importValue(row, '市', '城市') || region[1] || '',
      district: importValue(row, '区县', '区/县', '区') || region[2] || '',
      enterprise_type: importValue(row, '企业类型'),
      service_start: importValue(row, '服务期限起', '服务开始'),
      service_end: importValue(row, '服务期限止', '服务结束'),
      enable_year,
      enable_month,
    },
  }
}

function maskAuthorizationAccount(value: string) {
  const normalized = value.trim()
  if (!normalized) return '未维护账号'
  if (normalized.length <= 2) return '*'.repeat(normalized.length)
  return `${normalized.slice(0, 2)}${'*'.repeat(Math.max(2, normalized.length - 4))}${normalized.slice(-2)}`
}

function buildCompanyAuthorizationInputs(companyId: string, company: CompanyForm) {
  const region = [company.province, company.city, company.district].filter(Boolean).join(' ')
  const riskMessage = '待完成合法授权验证；不保存密码、不执行真实提交'
  const inputs: Array<Parameters<typeof automationApi.upsertAdapterAuthorization>[0]> = []

  if (company.taxLoginAccount.trim()) {
    inputs.push({
      companyId,
      adapterType: 'tax',
      adapterCode: 'agency-account-set',
      region,
      authStatus: 'pending',
      accountMask: maskAuthorizationAccount(company.taxLoginAccount),
      loginIdentity: [company.taxLoginPerson, company.taxLoginIdentity, company.taxLoginMethod].filter(Boolean).join(' / ') || '待维护',
      capabilityScope: '税务资料采集/税种认定/申报包生成/回执归档',
      riskMessage,
    })
  }

  if (company.individualVerifyMethod !== '待确认') {
    inputs.push({
      companyId,
      adapterType: 'individual_tax',
      adapterCode: 'agency-account-set',
      region,
      authStatus: 'pending',
      accountMask: '未维护账号',
      loginIdentity: company.individualVerifyMethod,
      capabilityScope: '个税验证/申报包生成/回执归档',
      riskMessage,
    })
  }

  if ([company.businessContactPhone, company.businessContactEmail].some(Boolean)) {
    inputs.push({
      companyId,
      adapterType: 'industrial_commercial',
      adapterCode: 'agency-account-set',
      region,
      authStatus: 'pending',
      accountMask: maskAuthorizationAccount(company.businessContactPhone),
      loginIdentity: '工商联络员',
      capabilityScope: '企业基础资料采集/工商联络信息校验',
      riskMessage,
    })
  }

  return inputs
}

async function persistCompanyAuthorizationMetadata(
  companyId: string,
  company: CompanyForm,
  original?: CompanyForm,
  originals: AdapterAuthorization[] | null = [],
) {
  if (original && originals === null) return false
  const fieldsByType = {
    tax: ['taxLoginPerson', 'taxLoginIdentity', 'taxLoginMethod', 'taxLoginAccount'],
    individual_tax: ['individualVerifyMethod'],
    industrial_commercial: ['businessContactPhone', 'businessContactEmail'],
  } as const
  const changedTypes = original
    ? Object.entries(fieldsByType)
        .filter(([, fields]) => fields.some((key) => company[key] !== original[key]))
        .map(([type]) => type)
    : null
  const inputs = buildCompanyAuthorizationInputs(companyId, company).filter(
    (input) => !changedTypes || changedTypes.includes(input.adapterType),
  )
  if (changedTypes?.some((type) => !inputs.some((input) => input.adapterType === type))) return false
  if (inputs.length === 0) return true
  const results = await Promise.all(
    inputs.map((input) =>
      automationApi.upsertAdapterAuthorization({
        ...input,
        expectedOriginal:
          originals?.find(
            (row) =>
              row.companyId === companyId &&
              row.adapterType === input.adapterType &&
              row.adapterCode === input.adapterCode,
          ) ?? null,
      }),
    ),
  )
  return results.every((result) => result.success)
}

function parseTaxAuthorizationIdentity(value: string | null) {
  const [person = '', identity = '', method = ''] = value?.split(' / ') ?? []
  const persons = ['法人', '财务负责人', '办税员']
  const identities = ['法人', '财务负责人', '办税员', '代理记账人员']
  const methods = ['电子税务局授权', '办税人员授权', '代理记账授权']
  return {
    taxLoginPerson: persons.includes(person) ? person : '',
    taxLoginIdentity: identities.includes(identity) ? identity : '',
    taxLoginMethod: methods.includes(method) ? method : '',
  }
}

const agencyIcons: Record<string, React.ReactNode> = {
  'agency-clients': <Building2 className="h-4 w-4" />,
  'agency-batch': <CheckSquare className="h-4 w-4" />,
  'agency-auth': <KeyRound className="h-4 w-4" />,
  'agency-stats': <BarChart3 className="h-4 w-4" />,
  'agency-downloads': <Download className="h-4 w-4" />,
  'agency-service': <Notebook className="h-4 w-4" />,
}

export function Welcome() {
  const navigate = useNavigate()
  const location = useLocation()
  const warningToast = useWarningToast()
  const { companies, selectCompany, fetchCompanies, createCompany, updateCompany, deactivateCompany } = useCompanyStore()
  const { fetchPeriods, fetchVoucherWords } = usePeriodStore()
  const [searchQuery, setSearchQuery] = useState('')
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false)
  const [accountFilters, setAccountFilters] = useState({
    region: '',
    code: '',
    taxId: '',
    enterpriseType: '',
    taxType: '',
    collectStatus: '',
    period: '',
  })
  const [companyMemos, setCompanyMemos] = useState<Record<string, CompanyMemo>>(() =>
    isTauri ? {} : loadCompanyMemos(),
  )
  const [memoCompany, setMemoCompany] = useState<AccountRow | null>(null)
  const [memoDraft, setMemoDraft] = useState({ content: '', reminderDate: '' })
  const [statusFilter, setStatusFilter] = useState<'normal' | 'disabled'>('normal')
  const [accountView, setAccountView] = useState<'progress' | 'archive'>('progress')
  const [pipelineFilter, setPipelineFilter] = useState('all')
  const [dispatchTargets, setDispatchTargets] = useState<AgencyDispatchTarget[]>([])
  const [companyProgress, setCompanyProgress] = useState<Record<string, AgencyCompanyProgress>>({})
  const [companyProgressError, setCompanyProgressError] = useState<string | null>(null)
  const [selectedRows, setSelectedRows] = useState<Set<string>>(new Set())
  const [accountPageNumber, setAccountPageNumber] = useState(1)
  const [accountPageSize, setAccountPageSize] = useState(20)
  const [showAddModal, setShowAddModal] = useState(false)
  const [newCompany, setNewCompany] = useState<CompanyForm>(emptyCompanyForm)
  const [editingCompanyId, setEditingCompanyId] = useState<string | null>(null)
  const [editingCompanyContext, setEditingCompanyContext] = useState<CompanyProfileContext | null>(null)
  const [companySaveBusy, setCompanySaveBusy] = useState(false)
  const [companyEditError, setCompanyEditError] = useState('')
  const [companySaveUncertain, setCompanySaveUncertain] = useState(false)
  const companyEditorRequest = useRef(0)
  const companyEntryRequest = useRef(0)
  const originalAuthorization = useRef<CompanyForm | null>(null)
  const originalAuthorizationRows = useRef<AdapterAuthorization[] | null>(null)
  const [operationNotice, setOperationNotice] = useState<string | null>(null)
  const [pendingRiskAction, setPendingRiskAction] = useState<{
    action: 'deactivate' | 'delete'
    ids: string[]
    label: string
  } | null>(null)
  const companyImportRef = useRef<HTMLInputElement>(null)

  const resetCompanyEditor = (open = false) => {
    if (companySaveBusy) return
    companyEditorRequest.current++
    setEditingCompanyId(null)
    setEditingCompanyContext(null)
    setCompanyEditError('')
    setCompanySaveUncertain(false)
    setNewCompany(emptyCompanyForm)
    setShowAddModal(open)
    originalAuthorization.current = null
    originalAuthorizationRows.current = null
  }
  useEffect(() => () => { companyEditorRequest.current++ }, [])
  useEffect(() => () => { companyEntryRequest.current++ }, [])

  useEffect(() => {
    fetchCompanies().catch((err) => console.error('[Welcome] fetchCompanies failed:', err))
  }, [fetchCompanies])

  useEffect(() => {
    agencyApi.getCompanyProgress().then((result) => {
      if (!result.success || !result.data) {
        setCompanyProgressError(result.error || '客户进度加载失败')
        return
      }
      setCompanyProgress(Object.fromEntries(result.data.map((item) => [item.companyId, item])))
      setCompanyProgressError(null)
    })
  }, [])

  useEffect(() => {
    if (!isTauri) {
      setCompanyMemos(loadCompanyMemos())
      return
    }
    companyMemoApi.getAll().then((result) => {
      if (!result.success || !result.data) {
        console.error('[Welcome] getCompanyMemos failed:', result.error)
        return
      }
      setCompanyMemos(
        Object.fromEntries(
          result.data.map((memo) => [
            memo.companyId,
            {
              content: memo.content,
              reminderDate: memo.reminderDate || '',
              updatedAt: memo.updatedAt,
            },
          ]),
        ),
      )
    })
  }, [])

  useEffect(() => {
    if (new URLSearchParams(location.search).get('createCompany') === '1') {
      resetCompanyEditor(true)
    }
    if (new URLSearchParams(location.search).get('importCompanies') === '1') {
      setOperationNotice('请选择企业 Excel 或 CSV 文件导入；仅处理基础档案。')
      companyImportRef.current?.click()
    }
  }, [location.search])

  const realRows = useMemo<AccountRow[]>(
    () =>
      companies.map((company) => {
        const progress = companyProgress[company.id]
        return {
          id: company.id,
          code: company.code,
          name: company.name,
          taxId: company.tax_id || '',
          region: [company.province, company.city, company.district].filter(Boolean).join('') || '-',
          enterpriseType: company.enterprise_type || '未设置',
          taxType: company.tax_type === 'general' ? '一般纳税人' : '小规模纳税人',
          collectStatus:
            !progress || progress.invoiceCount === 0
              ? '待采集'
              : progress.invoicePendingCount > 0
                ? `待处理 ${progress.invoicePendingCount}`
                : '已采集',
          importedAt: company.created_at?.slice(0, 16).replace('T', ' ') || '-',
          servicePeriod:
            company.service_start || company.service_end
              ? `${company.service_start || '-'} 至 ${company.service_end || '-'}`
              : '-',
          period:
            progress?.period ||
            `${company.enable_year || currentYear}-${String(company.enable_month || 1).padStart(2, '0')}`,
          taxOffice: company.city ? `${company.city}主管税务机关` : '-',
          status: company.is_active ? '做账中' : '停用',
        }
      }),
    [companies, companyProgress],
  )

  const allRows = realRows
  const accountFilterOptions = useMemo(
    () => ({
      region: buildFilterValues(allRows.map((row) => row.region), accountFilters.region),
      enterpriseType: buildFilterValues(allRows.map((row) => row.enterpriseType), accountFilters.enterpriseType),
      taxType: buildFilterValues(allRows.map((row) => row.taxType), accountFilters.taxType),
      collectStatus: buildFilterValues(allRows.map((row) => row.collectStatus), accountFilters.collectStatus),
      period: buildFilterValues(allRows.map((row) => row.period), accountFilters.period),
    }),
    [
      accountFilters.collectStatus,
      accountFilters.enterpriseType,
      accountFilters.period,
      accountFilters.region,
      accountFilters.taxType,
      allRows,
    ],
  )

  const filteredAccounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return allRows.filter((row) => {
      const statusMatch = statusFilter === 'disabled' ? row.status === '停用' : row.status !== '停用'
      if (!statusMatch) return false
      const textAccountFields = [
        [accountFilters.code, row.code],
        [accountFilters.taxId, row.taxId],
      ]
      const selectionAccountFields = [
        [accountFilters.region, row.region],
        [accountFilters.enterpriseType, row.enterpriseType],
        [accountFilters.taxType, row.taxType],
        [accountFilters.collectStatus, row.collectStatus],
        [accountFilters.period, row.period],
      ]
      const textFiltersMatch = textAccountFields.every(
        ([filterValue, rowValue]) => !filterValue.trim() || rowValue.toLowerCase().includes(filterValue.trim().toLowerCase()),
      )
      const selectionFiltersMatch = selectionAccountFields.every(
        ([filterValue, rowValue]) => !filterValue || rowValue === filterValue,
      )
      if (!textFiltersMatch || !selectionFiltersMatch) return false
      return !q || [row.name, row.code, row.taxId, row.taxType, row.taxOffice].some((value) => value.toLowerCase().includes(q))
    })
  }, [accountFilters, allRows, searchQuery, statusFilter])

  const pipeline = useMemo(() => buildAgencyRolePipeline(filteredAccounts
    .filter(row => row.status !== '停用' && companyProgress[row.id]).map(row => companyProgress[row.id])), [filteredAccounts, companyProgress])
  const pipelineById = useMemo(() => new Map<string, ReturnType<typeof classifyAgencyRolePipeline>>(
    pipeline.rows.map((row: ReturnType<typeof classifyAgencyRolePipeline>) => [row.companyId, row])), [pipeline])
  const showPipeline = accountView === 'progress' && statusFilter === 'normal'
  const rows = showPipeline && pipelineFilter !== 'all' ? filteredAccounts.filter(row => pipelineById.get(row.id)?.main.key === pipelineFilter) : filteredAccounts
  const accountPage = paginateOperationalRows(rows, accountPageNumber, accountPageSize)
  const dispatchRows = showPipeline ? rows.filter(row => selectedRows.has(row.id) && pipelineById.has(row.id)) : []
  const openDispatch = (targets: AccountRow[]) => {
    setDispatchTargets(targets.flatMap(row => {
      const phase = pipelineById.get(row.id)
      return phase ? [{ companyId: row.id, name: row.name, period: phase.period, role: phase.main.key }] : []
    }))
  }

  useEffect(() => {
    setAccountPageNumber(1)
  }, [accountFilters, searchQuery, statusFilter, accountView, pipelineFilter])

  const activeFilterCount = useMemo(
    () => Object.values(accountFilters).filter((value) => value.trim().length > 0).length,
    [accountFilters],
  )

  const activeAccountFilterScope = useMemo(() => {
    const filters = [
      `账套状态=${statusFilter === 'normal' ? '正常' : '停用'}`,
      searchQuery.trim() && `关键词=${searchQuery.trim()}`,
      accountFilters.region.trim() && `地区=${accountFilters.region.trim()}`,
      accountFilters.code.trim() && `企业编码=${accountFilters.code.trim()}`,
      accountFilters.taxId.trim() && `纳税人识别号=${accountFilters.taxId.trim()}`,
      accountFilters.enterpriseType.trim() && `企业类型=${accountFilters.enterpriseType.trim()}`,
      accountFilters.taxType.trim() && `纳税人资格=${accountFilters.taxType.trim()}`,
      accountFilters.collectStatus.trim() && `采集状态=${accountFilters.collectStatus.trim()}`,
      accountFilters.period.trim() && `账期=${accountFilters.period.trim()}`,
    ].filter(Boolean)
    return filters.join('；')
  }, [accountFilters, searchQuery, statusFilter])

  const summaryStats = useMemo(() => {
    const activeAccounts = allRows.filter((row) => row.status !== '停用').length
    const generalTaxpayers = allRows.filter((row) => row.taxType.includes('一般纳税人')).length
    const smallTaxpayers = allRows.filter((row) => row.taxType.includes('小规模')).length
    const pendingCollection = allRows.filter((row) => row.collectStatus.includes('待采集')).length
    const riskClients = Object.values(companyProgress).filter((p) => (p.riskCount || 0) > 0).length
    const pendingMemos = Object.values(companyMemos).filter((memo) => memo.content.trim().length > 0).length
    return {
      total: allRows.length,
      activeAccounts,
      generalTaxpayers,
      smallTaxpayers,
      pendingCollection,
      riskClients,
      pendingMemos,
    }
  }, [allRows, companyMemos, companyProgress])

  const recordWelcomeAudit = (
    action: string,
    object: string,
    level: '普通' | '中' | '高' = '普通',
    result: '成功' | '待审批' | '失败' = '成功',
  ) => {
    const status = result === '失败' ? '异常' : result === '待审批' ? '待确认' : '已通过'
    recordAuditLog({
      module: '机构-账套管理',
      action,
      object,
      level,
      result,
      status,
      voucher: activeAccountFilterScope,
      attachment: '操作快照',
    })
    if (!isTauri) return

    void automationApi.writeOperationAuditLog({
      moduleName: '机构-账套管理',
      action,
      objectRef: `机构账套｜${object}`,
      riskLevel: level,
      result,
      detail: `${status}｜${activeAccountFilterScope}`,
    })
  }

  const handleSelectCompany = async (companyId: string, targetPath = '/dashboard') => {
    const request = ++companyEntryRequest.current
    const actor = useAuthStore.getState().user?.id
    const current = () => request === companyEntryRequest.current && actor === useAuthStore.getState().user?.id &&
      useCompanyStore.getState().selectedCompanyId === companyId
    recordWelcomeAudit('进入账套', `账套-${companyId}`)
    selectCompany(companyId)
    await fetchPeriods(companyId)
    if (!current()) return
    const { periods, periodReadError, setCurrentPeriod } = usePeriodStore.getState()
    const scoped = periods.filter(row => row.company_id === companyId)
    const preferred = companyProgress[companyId]?.period
    const active = scoped.filter(row => row.status === 'open').sort((a, b) => b.start_date.localeCompare(a.start_date))
    const target = active.find(row => previewPeriodLabel(row) === preferred) ?? active[0] ??
      scoped.find(row => previewPeriodLabel(row) === preferred) ?? scoped.find(row => row.id === usePeriodStore.getState().currentPeriodId)
    if (target) setCurrentPeriod(target.id)
    else if (targetPath !== '/dashboard' || periodReadError) {
      setOperationNotice('未读取到该账套的有效会计期间，请核对账期后重试。')
      return
    }
    await fetchVoucherWords(companyId)
    if (current()) navigate(targetPath)
  }

  const handleCreateCompany = async (shouldContinue = false) => {
    if (companySaveBusy || companySaveUncertain) return
    setCompanyEditError('')
    if (editingCompanyId) {
      const context = editingCompanyContext
      if (!context || context.company.id !== editingCompanyId) {
        setCompanyEditError('未读取企业原资料，请关闭后重新编辑。')
        return
      }
      const request = companyEditorRequest.current
      setCompanySaveBusy(true)
      try {
        const current = validateCompanyProfileContext(
          await invoke<CompanyProfileContext>('get_company_profile_context', { id: editingCompanyId }),
          editingCompanyId,
        )
        if (request !== companyEditorRequest.current) return
        assertCompanyProfileCurrent(context.company, current.company)
        const draft = {
          ...companyProfileDraft(context.company),
          code: newCompany.code,
          name: newCompany.name,
          tax_id: newCompany.taxId,
          tax_type: newCompany.taxpayerType,
          industry: newCompany.industry,
          accounting_system: newCompany.accountingSystem,
          province: newCompany.province,
          city: newCompany.city,
          district: newCompany.district,
          enterprise_type: newCompany.enterpriseType,
          service_start: newCompany.serviceStart,
          service_end: newCompany.serviceEnd,
          enable_year: newCompany.enableYear ? String(newCompany.enableYear) : '',
          enable_month: newCompany.enableMonth ? String(newCompany.enableMonth) : '',
        }
        const company = await updateCompany(editingCompanyId, companyProfileInput(current, draft))
        if (request !== companyEditorRequest.current) return
        let authorizationSaved = true
        if (originalAuthorization.current && authorizationDefinition(newCompany) !== authorizationDefinition(originalAuthorization.current)) {
          try {
            authorizationSaved = await persistCompanyAuthorizationMetadata(
              company.id,
              newCompany,
              originalAuthorization.current,
              originalAuthorizationRows.current,
            )
          } catch {
            authorizationSaved = false
          }
        }
        if (request !== companyEditorRequest.current) return
        recordWelcomeAudit('保存企业档案', company.name, '中')
        const message = authorizationSaved ? '企业档案已保存' : '企业档案已保存，但授权元数据保存失败；请核对后单独补充。'
        setOperationNotice(message)
        warningToast(message)
        setShowAddModal(false)
        setEditingCompanyId(null)
        setEditingCompanyContext(null)
        setNewCompany(emptyCompanyForm)
      } catch (failure) {
        if (request === companyEditorRequest.current) {
          setCompanyEditError(String(failure))
          if ((failure as Error)?.name === 'CompanyProfileReceiptError') setCompanySaveUncertain(true)
        }
      } finally {
        if (request === companyEditorRequest.current) setCompanySaveBusy(false)
      }
      return
    }
    const validationMessage = validateCompanyCreation(newCompany)
    if (validationMessage) {
      warningToast(validationMessage)
      return
    }

    const company = await createCompany({
      code: newCompany.code.trim() || `KH${Date.now().toString().slice(-6)}`,
      name: newCompany.name,
      tax_id: newCompany.taxId,
      tax_type: newCompany.taxpayerType,
      industry: newCompany.industry,
      accounting_system: newCompany.accountingSystem,
      province: newCompany.province,
      city: newCompany.city,
      district: newCompany.district,
      enterprise_type: newCompany.enterpriseType,
      service_start: newCompany.serviceStart,
      service_end: newCompany.serviceEnd,
      enable_year: newCompany.enableYear,
      enable_month: newCompany.enableMonth,
    })
    const authorizationSaved = await persistCompanyAuthorizationMetadata(company.id, newCompany)
    recordWelcomeAudit('新增企业', newCompany.name, '中')

    if (shouldContinue) {
      setNewCompany(emptyCompanyForm)
      warningToast(authorizationSaved ? '已保存，继续新增下一户客户' : '企业已保存，授权元数据待后续补充')
      return
    }

    setShowAddModal(false)
    await handleSelectCompany(company.id)
  }

  function requestCompanyRiskAction(action: 'deactivate' | 'delete', ids: string[], label: string) {
    if (ids.length === 0) return
    setPendingRiskAction({ action, ids, label })
  }

  const confirmCompanyRiskAction = async () => {
    if (!pendingRiskAction) return

    if (pendingRiskAction.action === 'delete') {
      recordWelcomeAudit('提交批量删除审批', pendingRiskAction.label, '高', '待审批')
      setOperationNotice(`${pendingRiskAction.label} 的删除申请已提交审批；审批通过前不会删除任何账套数据。`)
      warningToast('删除申请已提交审批，当前不会删除账套数据')
      setSelectedRows(new Set())
      setPendingRiskAction(null)
      return
    }

    await Promise.all(pendingRiskAction.ids.map((id) => deactivateCompany(id)))
    recordWelcomeAudit('确认停用账套', pendingRiskAction.label, '高')
    setOperationNotice(`${pendingRiskAction.label} 已停用；可在“停用”筛选中查看。`)
    warningToast('账套已停用')
    setSelectedRows(new Set())
    setPendingRiskAction(null)
  }

  const handleBatchDeactivate = () => {
    const ids = Array.from(selectedRows)
    if (ids.length === 0) {
      warningToast('请先勾选需要停用的账套')
      return
    }
    requestCompanyRiskAction('deactivate', ids, `${ids.length} 户账套`)
  }

  const handleBatchDelete = () => {
    const ids = Array.from(selectedRows)
    if (ids.length === 0) {
      warningToast('请先勾选需要删除的账套')
      return
    }
    requestCompanyRiskAction('delete', ids, `${ids.length} 户账套`)
  }

  const handleCollect = async (company?: AccountRow) => {
    const candidateRows = company
      ? [company]
      : selectedRows.size > 0
        ? rows.filter((row) => selectedRows.has(row.id))
        : rows
    const targets = candidateRows

    if (targets.length === 0) {
      warningToast('请选择至少一个本地账套后创建采集预检任务')
      return
    }

    let created = 0
    let skipped = 0
    let failed = 0
    for (const target of targets) {
      const existing = await automationApi.getAutomationJobs({ companyId: target.id, period: target.period })
      const hasActivePreflight = (existing.data || []).some(
        (job) => job.jobType === 'tax_profile_collection' && ['queued', 'running', 'review'].includes(job.status),
      )
      if (hasActivePreflight) {
        skipped += 1
        continue
      }

      const result = await automationApi.createAutomationJob({
        companyId: target.id,
        period: target.period,
        jobType: 'tax_profile_collection',
        sourceModule: '机构-账套管理',
        sourceId: target.id,
        status: 'queued',
        resultSummary: '待检查税务授权、办税人信息和采集范围；不执行真实税局登录、资料抓取或外部提交',
        riskLevel: 'high',
      })
      if (result.success) created += 1
      else failed += 1
    }

    const targetLabel = company ? `${company.code}-${company.name}` : `${targets.length} 户账套`
    recordWelcomeAudit('创建税务资料采集预检', `${targetLabel} / 新建${created} / 跳过${skipped} / 失败${failed}`, '高', '待审批')
    setOperationNotice(`${targetLabel} 已创建 ${created} 个采集预检任务，跳过 ${skipped} 个已有队列任务，失败 ${failed} 个。`)
    warningToast(`采集预检：新建 ${created}，跳过 ${skipped}，失败 ${failed}`)
  }

  const handleImportCompanies = () => {
    companyImportRef.current?.click()
  }

  const handleCompanyImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    try {
      const table = await readCompanyImportTable(file)
      const headerRowIndex = findCompanyImportHeaderRow(table)
      if (headerRowIndex === -1) throw new Error('未找到“企业名称/纳税人识别号”表头行')

      const headers = table[headerRowIndex].map((header) => normalizeCompanyImportHeader(header))
      const forbiddenImportHeaders = ['密码', '账号', '验证码', 'Cookie']
      const forbiddenColumns = headers.filter((header) => forbiddenImportHeaders.some((keyword) => header.includes(keyword)))
      if (forbiddenColumns.length > 0) throw new Error(`导入文件包含敏感列：${forbiddenColumns.join('、')}。请删除后重试`)

      const importedRows = table
        .slice(headerRowIndex + 1)
        .filter((row) => row.some((value) => value.trim()))
        .map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] || ''])))
      const candidates = importedRows.map((row, index) => buildCompanyImportCandidate(row, index))
      const invalidRows = candidates.filter((item) => item.error).map((item) => item.error!)
      const previousCompanyId = useCompanyStore.getState().selectedCompanyId
      await fetchCompanies()
      const existingCompanies = useCompanyStore.getState().companies
      const existingCodes = new Set(existingCompanies.map((company) => company.code))
      const existingTaxIds = new Set(existingCompanies.map((company) => company.tax_id).filter(Boolean))
      let imported = 0
      let skipped = invalidRows.length

      for (const item of candidates) {
        const candidate = item.candidate
        if (!candidate) continue
        if (existingCodes.has(candidate.code) || existingTaxIds.has(candidate.tax_id)) {
          skipped += 1
          continue
        }
        await createCompany(candidate)
        existingCodes.add(candidate.code)
        existingTaxIds.add(candidate.tax_id)
        imported += 1
      }

      await fetchCompanies()
      selectCompany(previousCompanyId)
      const result = `已导入 ${imported} 户，跳过 ${skipped} 行`
      recordWelcomeAudit('导入企业清单', `${file.name} / ${result}`, '中', skipped > 0 ? '待审批' : '成功')
      setOperationNotice(`${result}。导入仅处理企业基础档案。`)
      warningToast(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      recordWelcomeAudit('导入企业清单失败', file.name, '中', '失败')
      warningToast(`企业导入失败：${message}`)
    } finally {
      event.target.value = ''
    }
  }

  const handleExportCompanies = async () => {
    const exportedAt = new Date().toLocaleString('zh-CN')
    const fileName = `账套管理-客户企业档案-${statusFilter}-${exportedAt.replace(/[\\/:\s]/g, '')}.xlsx`
    const sheetRows = [
      ['账套管理-客户企业档案'],
      ['机构', 'AI 代理记账', '筛选条件', activeAccountFilterScope],
      ['导出时间', exportedAt, '记录数', `${rows.length}`, '导出人', currentActorName()],
      [],
      ['编码', '企业名称', '纳税人识别号', '企业类型', '纳税人资格', '采集状态', '客户导入时间', '服务期限', '账期', '主管税务机关', '状态'],
      ...rows.map((company) => [
        company.code,
        company.name,
        company.taxId,
        company.enterpriseType,
        company.taxType,
        company.collectStatus,
        company.importedAt,
        company.servicePeriod,
        company.period,
        company.taxOffice,
        company.status,
      ]),
      [],
      ['制表说明', '账套管理按当前筛选导出，采集、税务授权校验、删除和停用等高风险动作仅记录审计。'],
    ]
    try {
      const artifact = await exportRowsToXlsx({
        sheetRows,
        columnWidths: [
          { wch: 12 },
          { wch: 28 },
          { wch: 24 },
          { wch: 18 },
          { wch: 14 },
          { wch: 18 },
          { wch: 20 },
          { wch: 22 },
          { wch: 10 },
          { wch: 26 },
          { wch: 12 },
        ],
        sheetName: '账套管理',
        fileName,
        deferDownload: true,
      })
      const job = await recordExportJob({
        scopeKind: 'agency',
        sourceResource: 'settings',
        artifact,
        fileName,
        moduleName: '机构-账套管理',
        format: 'Excel',
        scope: activeAccountFilterScope,
        templateKind: 'agency',
        rowCount: rows.length,
      })
      await downloadNewExport(job, artifact)
      setOperationNotice(`${fileName} 原件已归档并开始下载。`)
    } catch (error) {
      setOperationNotice(`${fileName} 归档或下载未完成：${String(error)}`)
    }
  }

  const handleEditCompany = async (company: AccountRow) => {
    if (companySaveBusy) return
    const request = ++companyEditorRequest.current
    setOperationNotice(null)
    let context: CompanyProfileContext
    try {
      context = validateCompanyProfileContext(
        await invoke<CompanyProfileContext>('get_company_profile_context', { id: company.id }),
        company.id,
      )
      if (context.company.is_active !== 1) throw new Error('已停用账套不能修改主体资料')
    } catch (failure) {
      if (request === companyEditorRequest.current) setOperationNotice('企业资料读取失败：' + String(failure))
      return
    }
    let taxAuthorization = { taxLoginPerson: '', taxLoginIdentity: '', taxLoginMethod: '' }
    let individualVerifyMethod = emptyCompanyForm.individualVerifyMethod
    let authorizationNotice = ''
    let authorizationRows: AdapterAuthorization[] | null = null
    try {
      const response = await automationApi.getAdapterAuthorizations({ companyId: company.id })
      if (!response.success) throw new Error(response.error || '授权资料读取失败')
      const authorizations = response.data || []
      authorizationRows = authorizations
      const taxRow = authorizations.find((item) => item.adapterType === 'tax' && item.adapterCode === 'agency-account-set')
      const individualRow = authorizations.find((item) => item.adapterType === 'individual_tax' && item.adapterCode === 'agency-account-set')
      if (taxRow) taxAuthorization = parseTaxAuthorizationIdentity(taxRow.loginIdentity)
      if (individualRow?.loginIdentity) individualVerifyMethod = individualRow.loginIdentity
      if (authorizations.length) authorizationNotice = '已载入授权登记；未修改授权字段时不会重写原授权。'
    } catch {
      authorizationNotice = '授权登记读取失败；本次仅维护主体资料，未修改授权字段时不会覆盖原授权。'
    }
    if (request !== companyEditorRequest.current) return
    const persisted = context.company
    const form = {
      ...emptyCompanyForm,
      name: persisted.name,
      code: persisted.code,
      taxId: persisted.tax_id ?? '',
      taxpayerType: (persisted.tax_type ?? '') as TaxpayerType,
      province: persisted.province ?? '',
      city: persisted.city ?? '',
      district: persisted.district ?? '',
      accountingSystem: (persisted.accounting_system ?? '') as AccountingSystem,
      industry: persisted.industry ?? '',
      enterpriseType: persisted.enterprise_type ?? '',
      enableYear: persisted.enable_year ?? 0,
      enableMonth: persisted.enable_month ?? 0,
      serviceStart: persisted.service_start ?? '',
      serviceEnd: persisted.service_end ?? '',
      ...taxAuthorization,
      individualVerifyMethod,
    }
    setEditingCompanyId(company.id)
    setEditingCompanyContext(context)
    setCompanyEditError('')
    setCompanySaveUncertain(false)
    originalAuthorization.current = form
    originalAuthorizationRows.current = authorizationRows
    setNewCompany(form)
    setShowAddModal(true)
    if (authorizationNotice) setOperationNotice(authorizationNotice)
    recordWelcomeAudit('编辑企业', persisted.code + '-' + persisted.name, '中')
  }

  const handleDeleteCompany = (company: AccountRow) => {
    requestCompanyRiskAction('delete', [company.id], `${company.code}-${company.name}`)
  }

  const handleDeactivateCompany = (company: AccountRow) => {
    requestCompanyRiskAction('deactivate', [company.id], `${company.code}-${company.name}`)
  }

  const handleMemoCompany = (company: AccountRow) => {
    const saved = companyMemos[company.id]
    setMemoCompany(company)
    setMemoDraft({ content: saved?.content || '', reminderDate: saved?.reminderDate || '' })
  }

  const handleSaveCompanyMemo = async () => {
    if (!memoCompany) return
    const content = memoDraft.content.trim()
    if (!content) {
      warningToast('请填写备忘录内容')
      return
    }
    let savedMemo: CompanyMemo = {
      content,
      reminderDate: memoDraft.reminderDate,
      updatedAt: new Date().toLocaleString('zh-CN'),
    }
    if (!isTauri) {
      const next = { ...companyMemos, [memoCompany.id]: savedMemo }
      saveCompanyMemos(next)
    } else {
      const result = await companyMemoApi.upsert({
        companyId: memoCompany.id,
        content,
        reminderDate: memoDraft.reminderDate,
      })
      if (!result.success || !result.data) {
        warningToast(result.error || '客户备忘录保存失败')
        return
      }
      savedMemo = {
        content: result.data.content,
        reminderDate: result.data.reminderDate || '',
        updatedAt: result.data.updatedAt,
      }
    }
    const next = { ...companyMemos, [memoCompany.id]: savedMemo }
    setCompanyMemos(next)
    recordWelcomeAudit(
      '保存备忘录',
      `${memoCompany.code}-${memoCompany.name}${memoDraft.reminderDate ? `｜提醒 ${memoDraft.reminderDate}` : ''}`,
    )
    setOperationNotice(
      `${memoCompany.name} 的备忘录已保存${memoDraft.reminderDate ? `（提醒日期：${memoDraft.reminderDate}）` : ''}。`,
    )
    setMemoCompany(null)
    setMemoDraft({ content: '', reminderDate: '' })
  }

  const handleTaxAuthorizationCheck = (company: AccountRow) => {
    recordWelcomeAudit('税务授权校验申请', `${company.code}-${company.name}`, '高', '待审批')
    setOperationNotice(`${company.name} 的税务授权已进入本地校验队列。`)
    warningToast('税务授权校验已记录到本地队列')
  }

  const allChecked = accountPage.rows.length > 0 && accountPage.rows.every((row) => selectedRows.has(row.id))

  const toggleAllRows = () => {
    setSelectedRows(previous => {
      const next = new Set(previous)
      for (const row of accountPage.rows) allChecked ? next.delete(row.id) : next.add(row.id)
      return next
    })
  }

  const toggleRow = (id: string) => {
    setSelectedRows((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const buildRowActions = (company: AccountRow): RowActionItem[] => [
    ...(showPipeline && pipelineById.has(company.id) ? [{ id: 'pipeline', label: '岗位催办/派工', onClick: () => openDispatch([company]) }] : []),
    { id: 'collect', label: '创建采集预检', onClick: () => void handleCollect(company) },
    { id: 'memo', label: '客户备忘录', onClick: () => handleMemoCompany(company) },
    { id: 'edit', label: '编辑企业档案', onClick: () => void handleEditCompany(company) },
    { id: 'auth', label: '校验税务授权', onClick: () => handleTaxAuthorizationCheck(company) },
    { id: 'deactivate', label: '停用账套', onClick: () => handleDeactivateCompany(company) },
    { id: 'delete', label: '提交删除审批', tone: 'danger', onClick: () => handleDeleteCompany(company) },
  ]

  const resetFilters = () => {
    setSearchQuery('')
    setAccountFilters({
      region: '',
      code: '',
      taxId: '',
      enterpriseType: '',
      taxType: '',
      collectStatus: '',
      period: '',
    })
  }

  return (
    <DesktopShell
      mode="agency"
      headerLeft={
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
            代理机构工作台
          </span>
          {!isTauri && (
            <span className="hidden rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300 sm:inline-flex">
              浏览器预览模式
            </span>
          )}
        </div>
      }
      sidebarContent={(closeMobile) => (
        <div className="space-y-0.5">
          {AGENCY_NAV_GROUPS.map((item) => {
            const active = item.matchPaths.includes(location.pathname)
            return (
              <Link
                key={item.id}
                to={item.path}
                onClick={closeMobile}
                className={cn(
                  'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-xs font-medium',
                  active
                    ? 'bg-[#e9f3f6] text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]'
                    : 'text-slate-700 hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-[#19212b] dark:hover:text-white',
                )}
              >
                <span
                  className={cn(
                    'shrink-0',
                    active ? 'text-[#145369] dark:text-[#67c6df]' : 'text-slate-400 dark:text-slate-500',
                  )}
                >
                  {agencyIcons[item.id]}
                </span>
                <span className="truncate">{item.label}</span>
              </Link>
            )
          })}
        </div>
      )}
    >
      <main className="mx-auto w-full max-w-[1440px]">
        <input
          ref={companyImportRef}
          type="file"
          accept=".xlsx,.csv"
          onChange={handleCompanyImportFile}
          className="hidden"
          aria-label="导入企业档案"
        />

        <section className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
          {/* Compact Page Header + Inline Summary Pills */}
          <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d] xl:flex-row xl:items-center xl:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">账套管理</h1>
              <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="客户账套概览指标">
                <SummaryPill label="客户数" value={summaryStats.total} />
                <SummaryPill label="启用" value={summaryStats.activeAccounts} tone="brand" />
                <SummaryPill label="一般纳税人" value={summaryStats.generalTaxpayers} />
                <SummaryPill label="小规模" value={summaryStats.smallTaxpayers} />
                <SummaryPill label="待采集" value={summaryStats.pendingCollection} tone={summaryStats.pendingCollection > 0 ? 'amber' : 'neutral'} />
                <SummaryPill label="风险" value={summaryStats.riskClients} tone={summaryStats.riskClients > 0 ? 'rose' : 'neutral'} />
                <SummaryPill label="备忘" value={summaryStats.pendingMemos} />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={handleImportCompanies}>
                <UploadCloud className="h-3.5 w-3.5" />
                导入
              </Button>
              <Button size="sm" variant="outline" onClick={handleExportCompanies}>
                <Download className="h-3.5 w-3.5" />
                导出
              </Button>
              <Button size="sm" variant="outline" onClick={() => void handleCollect()}>
                <CloudDownload className="h-3.5 w-3.5" />
                采集
              </Button>
              {selectedRows.size > 0 && (
                <RowActionMenu
                  label={`已选 ${selectedRows.size} 户批量操作`}
                  items={[
                    { id: 'batch-collect', label: `批量采集 (${selectedRows.size})`, onClick: () => void handleCollect() },
                    { id: 'batch-deactivate', label: `批量停用 (${selectedRows.size})`, onClick: handleBatchDeactivate },
                    { id: 'batch-delete', label: `提交批量删除 (${selectedRows.size})`, tone: 'danger', onClick: handleBatchDelete },
                  ]}
                />
              )}
              <Button size="sm" onClick={() => resetCompanyEditor(true)}>
                <Plus className="h-3.5 w-3.5" />
                新增账套
              </Button>
            </div>
          </div>

          {/* Compact Toolbar + Segmented Switches + Filter Bar */}
          <div className="space-y-2.5 border-b border-slate-200 bg-slate-50/60 px-4 py-2.5 dark:border-[#26303d] dark:bg-[#19212b]">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs dark:border-[#344254] dark:bg-[#0e131a]"
                  aria-label="账套管理视图"
                >
                  <button
                    type="button"
                    onClick={() => setAccountView('progress')}
                    className={cn(
                      'h-7 rounded px-2.5 font-medium',
                      accountView === 'progress'
                        ? 'bg-[#e9f3f6] text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300',
                    )}
                  >
                    客户进度
                  </button>
                  <button
                    type="button"
                    onClick={() => setAccountView('archive')}
                    className={cn(
                      'h-7 rounded px-2.5 font-medium',
                      accountView === 'archive'
                        ? 'bg-[#e9f3f6] text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300',
                    )}
                  >
                    账套档案
                  </button>
                </div>

                <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs dark:border-[#344254] dark:bg-[#0e131a]">
                  <button
                    type="button"
                    onClick={() => setStatusFilter('normal')}
                    className={cn(
                      'h-7 rounded px-2.5 font-medium',
                      statusFilter === 'normal'
                        ? 'bg-slate-100 text-slate-900 dark:bg-[#1c2430] dark:text-white'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400',
                    )}
                  >
                    正常
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('disabled')}
                    className={cn(
                      'h-7 rounded px-2.5 font-medium',
                      statusFilter === 'disabled'
                        ? 'bg-slate-100 text-slate-900 dark:bg-[#1c2430] dark:text-white'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400',
                    )}
                  >
                    停用
                  </button>
                </div>
              </div>

              <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
                <label className="relative min-w-[200px] flex-1 sm:max-w-xs">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="search"
                    aria-label="搜索企业名称"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="搜索企业名称、编码或税号"
                    className="h-8 w-full rounded-md border border-slate-300 bg-white pl-8 pr-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                  />
                </label>

                <button
                  type="button"
                  aria-expanded={showAdvancedFilters}
                  onClick={() => setShowAdvancedFilters((open) => !open)}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium',
                    showAdvancedFilters || activeFilterCount > 0
                      ? 'border-[#145369] bg-[#e9f3f6] text-[#145369] dark:border-[#67c6df] dark:bg-[#132b36] dark:text-[#67c6df]'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200',
                  )}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>筛选</span>
                  {activeFilterCount > 0 && (
                    <span className="rounded bg-[#145369] px-1 text-[10px] text-white dark:bg-[#1e738e]">
                      {activeFilterCount}
                    </span>
                  )}
                  <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', showAdvancedFilters && 'rotate-180')} />
                </button>

                {selectedRows.size === 0 && (
                  <div className="hidden items-center gap-1.5 sm:flex">
                    <button
                      type="button"
                      onClick={handleBatchDeactivate}
                      className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-300"
                    >
                      批量停用
                    </button>
                    <button
                      type="button"
                      onClick={handleBatchDelete}
                      className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-300"
                    >
                      批量删除
                    </button>
                  </div>
                )}
              </div>
            </div>

            {showAdvancedFilters && (
              <div className="animate-fade-in grid gap-2.5 border-t border-slate-200 pt-2.5 text-xs dark:border-[#26303d] sm:grid-cols-2 lg:grid-cols-4">
                <FilterField label="企业名称" value={searchQuery} onChange={setSearchQuery} placeholder="搜索企业名称" />
                <FilterField label="企业编码" value={accountFilters.code} onChange={(value) => setAccountFilters((filters) => ({ ...filters, code: value }))} placeholder="输入编码" />
                <FilterField label="纳税人识别号" value={accountFilters.taxId} onChange={(value) => setAccountFilters((filters) => ({ ...filters, taxId: value }))} placeholder="输入税号" />
                <FilterSelect label="地区" value={accountFilters.region} options={accountFilterOptions.region} onChange={(value) => setAccountFilters((filters) => ({ ...filters, region: value }))} />
                <FilterSelect label="企业类型" value={accountFilters.enterpriseType} options={accountFilterOptions.enterpriseType} onChange={(value) => setAccountFilters((filters) => ({ ...filters, enterpriseType: value }))} />
                <FilterSelect label="纳税人资格" value={accountFilters.taxType} options={accountFilterOptions.taxType} onChange={(value) => setAccountFilters((filters) => ({ ...filters, taxType: value }))} />
                <FilterSelect label="采集状态" value={accountFilters.collectStatus} options={accountFilterOptions.collectStatus} onChange={(value) => setAccountFilters((filters) => ({ ...filters, collectStatus: value }))} />
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <FilterSelect label="账期" value={accountFilters.period} options={accountFilterOptions.period} onChange={(value) => setAccountFilters((filters) => ({ ...filters, period: value }))} />
                  </div>
                  <Button size="sm" variant="ghost" onClick={resetFilters}>
                    重置
                  </Button>
                </div>
              </div>
            )}
          </div>

          {operationNotice && (
            <div role="status" className="border-b border-sky-200 bg-sky-50/70 px-4 py-2 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/30 dark:text-sky-200">
              {operationNotice}
            </div>
          )}

          {companyProgressError && (
            <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
              客户进度暂时不可用：{companyProgressError}
            </div>
          )}

          {/* Progress View Table */}
          {accountView === 'progress' && (
            <>
              {showPipeline && <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-[#26303d]">
                <div role="group" aria-label="四岗流水线筛选" className="flex min-w-0 flex-wrap gap-1">
                  {agencyPipelineFilters.map(({ key, filter }) => (
                    <button key={key} type="button" aria-pressed={pipelineFilter === key}
                      onClick={() => { setPipelineFilter(key); setSelectedRows(new Set()) }}
                      className={cn('inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs', pipelineFilter === key
                        ? 'border-[#b7d5df] bg-[#e9f3f6] font-medium text-[#145369] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200')}>
                      {filter}<span className="tabular-nums">{key === 'all' ? filteredAccounts.length : pipeline.counts[key]}</span>
                    </button>
                  ))}
                </div>
                <Button size="sm" variant="outline" disabled={!dispatchRows.length} onClick={() => openDispatch(dispatchRows)}>
                  <ClipboardList className="h-3.5 w-3.5"/>批量岗位派工{dispatchRows.length ? `（${dispatchRows.length}）` : ''}
                </Button>
              </div>}
              <div className="hidden overflow-x-auto xl:block">
                <table className="w-full table-fixed text-left text-xs">
                  <colgroup>
                    <col className="w-[3%]" />
                    <col className="w-[23%]" />
                    <col className="w-[8%]" />
                    <col className="w-[8%]" />
                    <col className="w-[11%]" />
                    <col className="w-[10%]" />
                    <col className="w-[10%]" />
                    <col className="w-[10%]" />
                    <col className="w-[6%]" />
                    <col className="w-[11%]" />
                  </colgroup>
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600 dark:border-[#26303d] dark:bg-[#18202a] dark:text-slate-300">
                    <tr>
                      <th className="px-3 py-2.5">
                        <input type="checkbox" aria-label="选择当前页全部账套" checked={allChecked} onChange={toggleAllRows} />
                      </th>
                      <th className="px-2 py-2.5">客户账套</th>
                      <th className="px-2 py-2.5">纳税人资格</th>
                      <th className="px-2 py-2.5">账期</th>
                      <th className="px-2 py-2.5">资料采集</th>
                      <th className="px-2 py-2.5">账务进度</th>
                      <th className="px-2 py-2.5">申报进度</th>
                      <th className="px-2 py-2.5">缴款进度</th>
                      <th className="px-2 py-2.5">风险</th>
                      <th className="px-3 py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#222c38]">
                    {accountPage.rows.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                          当前筛选范围暂无客户账套，可点击右上角“新增账套”或“导入”。
                        </td>
                      </tr>
                    ) : (
                      accountPage.rows.map((company) => {
                        const progress = companyProgress[company.id]
                        const phase = showPipeline ? pipelineById.get(company.id) : undefined
                        return (
                          <tr key={company.id} className="hover:bg-slate-50/90 dark:hover:bg-[#1d2633]">
                            <td className="px-3 py-2.5 align-middle">
                              <input
                                type="checkbox"
                                aria-label={`选择账套 ${company.name}`}
                                checked={selectedRows.has(company.id)}
                                onChange={() => toggleRow(company.id)}
                              />
                            </td>
                            <td className="px-2 py-2.5 align-middle">
                              <div className="flex min-w-0 items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleMemoCompany(company)}
                                  className={cn(
                                    'flex h-5 w-5 shrink-0 items-center justify-center rounded text-[11px]',
                                    companyMemos[company.id]
                                      ? 'bg-amber-50 text-amber-700 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-300'
                                      : 'text-slate-400 hover:bg-slate-100 hover:text-[#145369] dark:hover:bg-[#222c3a]',
                                  )}
                                  title={companyMemos[company.id]?.content || '添加备忘录'}
                                >
                                  {companyMemos[company.id] ? '●' : '✎'}
                                </button>
                                <div className="min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => void handleSelectCompany(company.id)}
                                    className="block max-w-full truncate text-left font-medium text-slate-900 hover:text-[#145369] dark:text-slate-100 dark:hover:text-[#67c6df]"
                                  >
                                    {company.name}
                                  </button>
                                  <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                                    {company.code}
                                    {company.taxId ? ` · ${company.taxId}` : ''}
                                  </div>
                                </div>
                              </div>
                              {phase && <PipelineStatus phase={phase}/>}
                            </td>
                            <td className="px-2 py-2.5 align-middle">
                              <span className="inline-flex rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-600 dark:border-[#344254] dark:bg-[#19212b] dark:text-slate-300">
                                {company.taxType === '一般纳税人' ? '一般纳税人' : '小规模'}
                              </span>
                            </td>
                            <td className="px-2 py-2.5 align-middle font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {company.period}
                            </td>
                            <td className="px-2 py-2.5 align-middle">
                              <CollectionProgress progress={progress} />
                            </td>
                            <td className="px-2 py-2.5 align-middle">
                              <ProgressFraction done={progress?.approvedVoucherCount || 0} total={progress?.voucherCount || 0} emptyLabel="暂无凭证" />
                            </td>
                            <td className="px-2 py-2.5 align-middle">
                              <ProgressFraction done={progress?.declaredTaxTaskCount || 0} total={progress?.taxTaskCount || 0} emptyLabel="待取数" />
                            </td>
                            <td className="px-2 py-2.5 align-middle">
                              <ProgressFraction done={progress?.paidTaxTaskCount || 0} total={progress?.taxTaskCount || 0} emptyLabel="待申报" />
                            </td>
                            <td className="px-2 py-2.5 align-middle">
                              <RiskCount value={progress?.riskCount || 0} />
                            </td>
                            <td className="px-2 py-2.5 align-middle">
                              <div className="flex flex-wrap items-center justify-end gap-1">
                                {phase && <button type="button" onClick={() => void handleSelectCompany(company.id, phase.main.path)} className="shrink-0 text-xs font-medium text-[#145369] hover:underline dark:text-[#67c6df]">{phase.main.action}</button>}
                                <button
                                  type="button"
                                  onClick={() => void handleSelectCompany(company.id)}
                                  className="text-xs font-medium text-[#145369] hover:underline dark:text-[#67c6df]"
                                >
                                  进入
                                </button>
                                <RowActionMenu label={`账套 ${company.name} 操作`} items={buildRowActions(company)} />
                              </div>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-[#222c38] xl:hidden">
                {accountPage.rows.length === 0 && <p className="px-4 py-8 text-center text-xs text-slate-600 dark:text-slate-300">当前筛选范围暂无客户账套。</p>}
                {accountPage.rows.map((company) => {
                  const progress = companyProgress[company.id]
                  const phase = showPipeline ? pipelineById.get(company.id) : undefined
                  return (
                    <article key={company.id} className="p-3">
                      <div className="flex items-start justify-between gap-3">
                        <label className="flex min-w-0 items-start gap-2">
                          <input
                            type="checkbox"
                            aria-label={`选择账套 ${company.name}`}
                            checked={selectedRows.has(company.id)}
                            onChange={() => toggleRow(company.id)}
                          />
                          <span className="min-w-0">
                            <span className="block break-words text-sm font-medium text-slate-900 dark:text-slate-100">
                              {company.name}
                            </span>
                            <span className="mt-0.5 block font-mono text-xs tabular-nums text-slate-500">
                              {company.code} · {company.period}
                            </span>
                          </span>
                        </label>
                        <RiskCount value={progress?.riskCount || 0} />
                      </div>
                      {phase && <PipelineStatus phase={phase}/>}
                      <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                        <div>
                          <dt className="text-slate-500">资料采集</dt>
                          <dd className="mt-0.5"><CollectionProgress progress={progress} /></dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">账务进度</dt>
                          <dd className="mt-0.5"><ProgressFraction done={progress?.approvedVoucherCount || 0} total={progress?.voucherCount || 0} emptyLabel="暂无凭证" /></dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">申报进度</dt>
                          <dd className="mt-0.5"><ProgressFraction done={progress?.declaredTaxTaskCount || 0} total={progress?.taxTaskCount || 0} emptyLabel="待取数" /></dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">缴款进度</dt>
                          <dd className="mt-0.5"><ProgressFraction done={progress?.paidTaxTaskCount || 0} total={progress?.taxTaskCount || 0} emptyLabel="待申报" /></dd>
                        </div>
                      </dl>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-slate-500">更新 {formatProgressTime(progress?.latestActivityAt)}</span>
                        <div className="flex flex-wrap items-center gap-3">
                          {phase && <button type="button" onClick={() => void handleSelectCompany(company.id, phase.main.path)} className="font-medium text-[#145369] hover:underline dark:text-[#67c6df]">{phase.main.action}</button>}
                          <button type="button" onClick={() => void handleSelectCompany(company.id)} className="font-medium text-[#145369] dark:text-[#67c6df]">
                            进入账套
                          </button>
                          <RowActionMenu label={`账套 ${company.name} 操作`} items={buildRowActions(company)} />
                        </div>
                      </div>
                    </article>
                  )
                })}
              </div>
            </>
          )}

          {/* Archive View Table */}
          {accountView === 'archive' && (
            <>
              <div className="hidden overflow-x-auto xl:block">
                <table className="w-full table-fixed text-left text-xs">
                  <colgroup>
                    <col className="w-[3%]" />
                    <col className="w-[8%]" />
                    <col className="w-[17%]" />
                    <col className="w-[14%]" />
                    <col className="w-[10%]" />
                    <col className="w-[9%]" />
                    <col className="w-[9%]" />
                    <col className="w-[12%]" />
                    <col className="w-[10%]" />
                    <col className="w-[8%]" />
                  </colgroup>
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600 dark:border-[#26303d] dark:bg-[#18202a] dark:text-slate-300">
                    <tr>
                      <th className="px-3 py-2.5">
                        <input type="checkbox" aria-label="选择当前页全部账套" checked={allChecked} onChange={toggleAllRows} />
                      </th>
                      <th className="px-2 py-2.5">编码</th>
                      <th className="px-2 py-2.5">企业名称</th>
                      <th className="px-2 py-2.5">纳税人识别号</th>
                      <th className="px-2 py-2.5">企业类型</th>
                      <th className="px-2 py-2.5">纳税人资格</th>
                      <th className="px-2 py-2.5">采集状态</th>
                      <th className="px-2 py-2.5">服务期限</th>
                      <th className="px-2 py-2.5">主管税务机关</th>
                      <th className="px-3 py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#222c38]">
                    {accountPage.rows.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                          当前筛选范围暂无客户档案。
                        </td>
                      </tr>
                    ) : (
                      accountPage.rows.map((company) => (
                        <tr key={company.id} className="hover:bg-slate-50/90 dark:hover:bg-[#1d2633]">
                          <td className="px-3 py-2.5 align-middle">
                            <input type="checkbox" aria-label={`选择账套 ${company.name}`} checked={selectedRows.has(company.id)} onChange={() => toggleRow(company.id)} />
                          </td>
                          <td className="truncate px-2 py-2.5 align-middle font-mono tabular-nums text-slate-500">{company.code}</td>
                          <td className="px-2 py-2.5 align-middle">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleMemoCompany(company)}
                                className="shrink-0 text-slate-400 hover:text-[#145369]"
                                title={companyMemos[company.id]?.content || '暂无备忘录'}
                              >
                                {companyMemos[company.id] ? '●' : '✎'}
                              </button>
                              <span className="truncate font-medium text-slate-900 dark:text-slate-100">{company.name}</span>
                            </div>
                          </td>
                          <td className="truncate px-2 py-2.5 align-middle font-mono tabular-nums text-slate-600 dark:text-slate-300">{company.taxId || '-'}</td>
                          <td className="truncate px-2 py-2.5 align-middle text-slate-600 dark:text-slate-300">{company.enterpriseType}</td>
                          <td className="px-2 py-2.5 align-middle">{company.taxType}</td>
                          <td className="px-2 py-2.5 align-middle"><CollectStatus value={company.collectStatus} /></td>
                          <td className="truncate px-2 py-2.5 align-middle tabular-nums text-slate-600 dark:text-slate-300">{company.servicePeriod}</td>
                          <td className="truncate px-2 py-2.5 align-middle text-slate-600 dark:text-slate-300">{company.taxOffice}</td>
                          <td className="px-3 py-2.5 align-middle">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleSelectCompany(company.id)}
                                className="text-xs font-medium text-[#145369] hover:underline dark:text-[#67c6df]"
                              >
                                进入
                              </button>
                              <RowActionMenu label={`账套 ${company.name} 操作`} items={buildRowActions(company)} />
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-[#222c38] xl:hidden">
                {accountPage.rows.map((company) => (
                  <article key={company.id} className="p-3">
                    <div className="flex items-start justify-between gap-3">
                      <label className="flex min-w-0 items-start gap-2">
                        <input
                          type="checkbox"
                          aria-label={`选择账套 ${company.name}`}
                          checked={selectedRows.has(company.id)}
                          onChange={() => toggleRow(company.id)}
                        />
                        <span className="min-w-0">
                          <span className="block break-words text-sm font-medium">{company.name}</span>
                          <span className="mt-0.5 block font-mono text-xs text-slate-500">{company.code}</span>
                        </span>
                      </label>
                      <CollectStatus value={company.collectStatus} />
                    </div>
                    <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                      <div><dt className="text-slate-500">企业类型</dt><dd className="mt-0.5 break-words">{company.enterpriseType}</dd></div>
                      <div><dt className="text-slate-500">纳税资格</dt><dd className="mt-0.5">{company.taxType}</dd></div>
                      <div><dt className="text-slate-500">账期</dt><dd className="mt-0.5">{company.period}</dd></div>
                      <div><dt className="text-slate-500">税号</dt><dd className="mt-0.5 truncate font-mono">{company.taxId || '-'}</dd></div>
                    </dl>
                    <div className="mt-3 flex items-center justify-end gap-3 text-xs">
                      <button type="button" onClick={() => void handleSelectCompany(company.id)} className="font-medium text-[#145369] dark:text-[#67c6df]">
                        进入账套
                      </button>
                      <RowActionMenu label={`账套 ${company.name} 操作`} items={buildRowActions(company)} />
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}

          <OperationalPagination
            page={accountPage}
            onPageChange={setAccountPageNumber}
            onPageSizeChange={(size) => {
              setAccountPageSize(size)
              setAccountPageNumber(1)
            }}
          />
        </section>

        {!!dispatchTargets.length && <AgencyPipelineDispatchDialog targets={dispatchTargets} onClose={(message, written = []) => {
          setDispatchTargets([])
          if (message) setOperationNotice(message)
          if (written.length) setSelectedRows(selected => new Set([...selected].filter(id => !written.includes(id))))
        }}/>}

        {pendingRiskAction && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[1px]" role="dialog" aria-modal="true" aria-label="确认高风险账套操作">
            <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white shadow-elevated dark:border-[#344254] dark:bg-[#141b23]">
              <div className="border-b border-slate-200 px-5 py-4 dark:border-[#26303d]">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {pendingRiskAction.action === 'delete' ? '提交删除审批' : '确认停用账套'}
                </h2>
                <p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">
                  {pendingRiskAction.action === 'delete'
                    ? '删除属于高风险操作。确认后仅提交本地审批申请，审批通过前不会删除任何账套数据。'
                    : '停用后账套将不再出现在正常列表中，可在停用账套中查看。'}
                </p>
              </div>
              <div className="px-5 py-4">
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                  操作对象：{pendingRiskAction.label}
                </p>
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-[#26303d]">
                <Button size="sm" variant="secondary" onClick={() => setPendingRiskAction(null)}>取消</Button>
                <Button size="sm" onClick={() => { void confirmCompanyRiskAction() }}>
                  {pendingRiskAction.action === 'delete' ? '提交删除审批' : '确认停用'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {memoCompany && (
          <div role="dialog" aria-modal="true" aria-label="客户备忘录">
            <DetailDrawer
              title="客户备忘录"
              subtitle={`${memoCompany.code} · ${memoCompany.name}`}
              widthClass="max-w-md"
              includeDialogRole={false}
              onClose={() => setMemoCompany(null)}
              footer={
                <>
                  <Button size="sm" variant="secondary" onClick={() => setMemoCompany(null)}>
                    取消
                  </Button>
                  <Button size="sm" type="submit" form="company-memo-form">
                    保存备忘录
                  </Button>
                </>
              }
            >
              <form
                id="company-memo-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void handleSaveCompanyMemo()
                }}
                className="space-y-4 p-5"
              >
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  备忘内容
                  <textarea
                    required
                    rows={6}
                    value={memoDraft.content}
                    onChange={(event) => setMemoDraft((draft) => ({ ...draft, content: event.target.value }))}
                    placeholder="记录客户沟通、待补资料或服务跟进事项"
                    className="mt-1.5 w-full resize-y rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  提醒日期
                  <input
                    type="date"
                    value={memoDraft.reminderDate}
                    onChange={(event) => setMemoDraft((draft) => ({ ...draft, reminderDate: event.target.value }))}
                    className="mt-1.5 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-sm text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                  />
                </label>
                <p className="text-[11px] leading-5 text-slate-500 dark:text-slate-400">
                  {isTauri ? '备忘录保存至本地数据库并保留留痕。' : '浏览器预览仅临时保存于本机浏览器。'}
                </p>
              </form>
            </DetailDrawer>
          </div>
        )}

        {showAddModal && (
          <DocumentDialog title={editingCompanyId ? '编辑企业' : '新增企业'} onClose={() => resetCompanyEditor()} busy={companySaveBusy} width="max-w-[1040px]">
            {companyEditError && (
              <p role="alert" className="break-words border-b border-rose-200 px-5 py-3 text-xs text-rose-700 dark:border-rose-900 dark:text-rose-300">
                {companyEditError}
              </p>
            )}
            {companySaveUncertain && (
              <div className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-5 py-3 text-xs dark:border-amber-900 dark:bg-amber-950/30">
                <p>上次保存结果待核对，不能重复保存。</p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const row = realRows.find((item) => item.id === editingCompanyId)
                    if (row) void handleEditCompany(row)
                  }}
                >
                  重新读取企业资料
                </Button>
              </div>
            )}
            <fieldset disabled={companySaveBusy || companySaveUncertain} className="min-w-0 px-5 py-5 sm:px-7">
              <FormSection title="企业基本信息">
                <FormRow label="企业名称" required className="xl:col-span-2">
                  <TextInput value={newCompany.name} onChange={(value) => setNewCompany({ ...newCompany, name: value })} />
                </FormRow>
                <FormRow label="地区" required>
                  <ChinaRegionSelect required value={newCompany} onChange={(region) => setNewCompany({ ...newCompany, ...region })} />
                </FormRow>
                <FormRow label="纳税人资格" required>
                  <div className="flex h-8 items-center gap-4">
                    <Radio checked={newCompany.taxpayerType === 'general'} label="一般纳税人" onChange={() => setNewCompany({ ...newCompany, taxpayerType: 'general' })} />
                    <Radio checked={newCompany.taxpayerType === 'small'} label="小规模纳税人" onChange={() => setNewCompany({ ...newCompany, taxpayerType: 'small' })} />
                  </div>
                </FormRow>
                <FormRow label="纳税人识别号" required>
                  <TextInput value={newCompany.taxId} onChange={(value) => setNewCompany({ ...newCompany, taxId: value })} />
                </FormRow>
                <FormRow label="企业编码">
                  <TextInput value={newCompany.code} onChange={(value) => setNewCompany({ ...newCompany, code: value })} placeholder={editingCompanyId ? '企业编码不能为空' : '不填则自动生成'} />
                </FormRow>
              </FormSection>

              <FormSection title="账套信息" warning="会计制度启用后无法修改，有业务数据后启用期间无法修改。">
                <FormRow label="会计制度" required>
                  {editingCompanyContext?.policy_locked ? (
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                      {accountingSystemLabels[editingCompanyContext.company.accounting_system || ''] || editingCompanyContext.company.accounting_system || '未登记'}
                    </span>
                  ) : (
                    <Select
                      value={newCompany.accountingSystem}
                      onChange={(value) => setNewCompany({ ...newCompany, accountingSystem: value as AccountingSystem })}
                      options={['', ...withCurrentReferenceOption(Object.keys(accountingSystemLabels), newCompany.accountingSystem)]}
                      labels={{ '': '未登记', ...accountingSystemLabels }}
                    />
                  )}
                </FormRow>
                <FormRow label="启用期间" required>
                  {editingCompanyContext?.policy_locked ? (
                    <span aria-label="已登记启用期间" className="text-xs font-medium text-slate-700 dark:text-slate-200">
                      {editingCompanyContext.company.enable_year ?? '未登记'} 年 / {editingCompanyContext.company.enable_month ?? '未登记'} 月
                    </span>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <Select
                        value={newCompany.enableYear ? String(newCompany.enableYear) : ''}
                        onChange={(value) => setNewCompany({ ...newCompany, enableYear: Number(value) })}
                        options={['', ...buildEnableYearOptions(currentYear, String(newCompany.enableYear))]}
                        labels={{ '': '未登记' }}
                      />
                      <Select
                        value={newCompany.enableMonth ? String(newCompany.enableMonth) : ''}
                        onChange={(value) => setNewCompany({ ...newCompany, enableMonth: Number(value) })}
                        options={['', ...Array.from({ length: 12 }, (_, index) => String(index + 1))]}
                        labels={{ '': '未登记', ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [String(index + 1), `${index + 1}月`])) }}
                      />
                    </div>
                  )}
                </FormRow>
                <FormRow label="服务期限起">
                  <TextInput type="date" value={newCompany.serviceStart} onChange={(value) => setNewCompany({ ...newCompany, serviceStart: value })} />
                </FormRow>
                <FormRow label="服务期限止">
                  <TextInput type="date" value={newCompany.serviceEnd} onChange={(value) => setNewCompany({ ...newCompany, serviceEnd: value })} />
                </FormRow>
                <FormRow label="会计行业">
                  <Select value={newCompany.industry} onChange={(value) => setNewCompany({ ...newCompany, industry: value })} options={['', ...withCurrentReferenceOption(industryOptions, newCompany.industry)]} labels={{ '': '--请选择--' }} />
                </FormRow>
                <FormRow label="企业类型">
                  <Select value={newCompany.enterpriseType} onChange={(value) => setNewCompany({ ...newCompany, enterpriseType: value })} options={['', ...withCurrentReferenceOption(enterpriseTypeOptions, newCompany.enterpriseType)]} labels={{ '': '未登记' }} />
                </FormRow>
              </FormSection>

              <FormSection title="税务授权信息">
                <FormRow label="人员" required={!editingCompanyId}>
                  <Select value={newCompany.taxLoginPerson} onChange={(value) => setNewCompany({ ...newCompany, taxLoginPerson: value })} options={['', '法人', '财务负责人', '办税员']} labels={{ '': '---请选择人员---' }} />
                </FormRow>
                <FormRow label="授权身份">
                  <Select value={newCompany.taxLoginIdentity} onChange={(value) => setNewCompany({ ...newCompany, taxLoginIdentity: value })} options={['', '法人', '财务负责人', '办税员', '代理记账人员']} labels={{ '': '--请选择--' }} />
                </FormRow>
                <FormRow label="授权方式" required={!editingCompanyId}>
                  <Select value={newCompany.taxLoginMethod} onChange={(value) => setNewCompany({ ...newCompany, taxLoginMethod: value })} options={['', '电子税务局授权', '办税人员授权', '代理记账授权']} labels={{ '': '---请选择授权方式---' }} />
                </FormRow>
                <FormRow label="账号标识（脱敏）">
                  <TextInput value={newCompany.taxLoginAccount} onChange={(value) => setNewCompany({ ...newCompany, taxLoginAccount: value })} />
                </FormRow>
              </FormSection>

              <FormSection title="个税与工商联络">
                <FormRow label="个税授权状态" required>
                  <Select value={newCompany.individualVerifyMethod} onChange={(value) => setNewCompany({ ...newCompany, individualVerifyMethod: value })} options={['待确认', '自然人电子税务局授权', '办税人员授权']} />
                </FormRow>
                <FormRow label="联系人手机（脱敏）">
                  <TextInput value={newCompany.businessContactPhone} onChange={(value) => setNewCompany({ ...newCompany, businessContactPhone: value })} />
                </FormRow>
                <FormRow label="联系人邮箱">
                  <TextInput value={newCompany.businessContactEmail} onChange={(value) => setNewCompany({ ...newCompany, businessContactEmail: value })} />
                </FormRow>
              </FormSection>
            </fieldset>
            <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50/70 px-5 py-3 dark:border-[#26303d] dark:bg-[#19212b]">
              <Button size="sm" disabled={companySaveBusy} variant="secondary" onClick={() => resetCompanyEditor()}>取消</Button>
              {!editingCompanyId && (
                <Button size="sm" variant="outline" onClick={() => void handleCreateCompany(true).catch((error) => setCompanyEditError(String(error)))}>
                  保存并新增
                </Button>
              )}
              <Button size="sm" disabled={companySaveBusy || companySaveUncertain} onClick={() => void handleCreateCompany(false).catch((error) => setCompanyEditError(String(error)))}>
                保存
              </Button>
            </div>
          </DocumentDialog>
        )}
      </main>
    </DesktopShell>
  )
}

function SummaryPill({
  label,
  value,
  tone = 'neutral',
}: {
  label: string
  value: number
  tone?: 'neutral' | 'brand' | 'amber' | 'rose'
}) {
  const classes = {
    neutral: 'border-slate-200 bg-slate-50 text-slate-700 dark:border-[#344254] dark:bg-[#19212b] dark:text-slate-300',
    brand: 'border-[#b7d5df] bg-[#e9f3f6] text-[#145369] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]',
    amber: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300',
    rose: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300',
  }[tone]

  return (
    <span className={cn('inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium tabular-nums', classes)}>
      <span className="font-normal">{label}</span>
      <span className="font-semibold">{value}</span>
    </span>
  )
}

function FilterField({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string
  value?: string
  placeholder?: string
  onChange?: (value: string) => void
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">{label}</span>
      <input
        value={value ?? ''}
        onChange={(event) => onChange?.(event.target.value)}
        placeholder={placeholder || '请输入'}
        className="h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
      />
    </label>
  )
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: string[]
  onChange: (value: string) => void
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
      >
        <option value="">全部</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option === '-' ? '未设置' : option}
          </option>
        ))}
      </select>
    </label>
  )
}

function PipelineStatus({ phase }: { phase: ReturnType<typeof classifyAgencyRolePipeline> }) {
  const states: Record<string, { text: string; dot: string }> = {
    done: { text: '完成', dot: 'bg-emerald-600 dark:bg-emerald-400' },
    active: { text: '当前', dot: 'bg-[#145369] dark:bg-[#67c6df]' },
    blocked: { text: '阻断', dot: 'bg-rose-600 dark:bg-rose-400' },
    pending: { text: '待处理', dot: 'bg-slate-400 dark:bg-slate-500' },
  }
  return <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
    <span className={phase.main.key === 'risk' ? 'font-medium text-rose-700 dark:text-rose-300' : 'font-medium text-[#145369] dark:text-[#67c6df]'}>{phase.main.name}</span>
    <ul className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-slate-600 dark:text-slate-300" aria-label="四岗状态">
      {phase.stages.map(role => <li key={role.key} title={role.name + '：' + states[role.state].text} className="inline-flex items-center gap-0.5">
        <span className={'h-1.5 w-1.5 shrink-0 rounded-full ' + states[role.state].dot} aria-hidden="true"/>
        {role.short}<span className="sr-only">：{states[role.state].text}</span>
      </li>)}
    </ul>
  </div>
}

function formatProgressTime(value?: string | null) {
  if (!value) return '暂无活动'
  return value.replace('T', ' ').slice(0, 16)
}

function ProgressFraction({ done, total, emptyLabel }: { done: number; total: number; emptyLabel: string }) {
  if (total <= 0) return <span className="text-slate-400 dark:text-slate-500">{emptyLabel}</span>
  const completed = done >= total
  return (
    <span className="inline-flex items-center gap-1.5 font-medium tabular-nums text-slate-700 dark:text-slate-200">
      <span className={cn('h-1.5 w-1.5 rounded-full', completed ? 'bg-emerald-500' : 'bg-amber-500')} />
      <span>{done}/{total}</span>
      <span className="text-[11px] text-slate-500 dark:text-slate-400">{completed ? '已完成' : '处理中'}</span>
    </span>
  )
}

function CollectionProgress({ progress }: { progress?: AgencyCompanyProgress }) {
  if (!progress || progress.invoiceCount <= 0) return <span className="text-slate-400 dark:text-slate-500">待采集</span>
  const ready = progress.invoiceCount - progress.invoicePendingCount
  return <ProgressFraction done={ready} total={progress.invoiceCount} emptyLabel="待采集" />
}

function RiskCount({ value }: { value: number }) {
  return value > 0 ? (
    <span className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
      {value} 项
    </span>
  ) : (
    <span className="text-slate-500 dark:text-slate-400">正常</span>
  )
}

function CollectStatus({ value }: { value: string }) {
  const cls = value.includes('失败')
    ? 'text-rose-600 dark:text-rose-300'
    : value.includes('警告') || value.includes('待处理')
      ? 'text-amber-700 dark:text-amber-300'
      : value.includes('成功') || value.includes('已采集')
        ? 'text-[#145369] dark:text-[#67c6df]'
        : 'text-slate-500 dark:text-slate-400'
  return <span className={cn('font-medium', cls)}>{value}</span>
}

function FormSection({ title, warning, children }: { title: string; warning?: string; children: React.ReactNode }) {
  return (
    <section className="mb-5 last:mb-0">
      <div className="mb-3 flex flex-wrap items-center gap-3 border-b border-slate-100 pb-2 dark:border-[#26303d]">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-800 dark:text-slate-200">{title}</h3>
        {warning && <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">{warning}</p>}
      </div>
      <div className="grid gap-x-6 gap-y-2.5 xl:grid-cols-2">{children}</div>
    </section>
  )
}

function FormRow({ label, required, children, className }: { label: string; required?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn('grid min-w-0 grid-cols-1 items-center gap-1 sm:grid-cols-[140px_minmax(0,1fr)] sm:gap-3', className)}>
      <span className="text-left text-xs font-medium text-slate-600 dark:text-slate-300 sm:text-right">
        {label}
        {required && <span aria-hidden="true" className="ml-0.5 text-rose-600 dark:text-rose-400">*</span>}
      </span>
      {children}
    </label>
  )
}

function TextInput({ value, onChange, placeholder, type = 'text' }: { value: string; onChange: (value: string) => void; placeholder?: string; type?: string }) {
  return (
    <input
      type={type}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      className="h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
    />
  )
}

function Select({
  value,
  options,
  labels,
  onChange,
}: {
  value: string
  options: string[]
  labels?: Record<string, string>
  onChange: (value: string) => void
}) {
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
    >
      {options.map((option) => (
        <option key={option} value={option}>
          {labels?.[option] || option}
        </option>
      ))}
    </select>
  )
}

function Radio({ checked, label, onChange }: { checked: boolean; label: string; onChange: () => void }) {
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200">
      <input type="radio" checked={checked} onChange={onChange} />
      {label}
    </label>
  )
}
