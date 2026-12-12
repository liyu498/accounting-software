import Decimal from 'decimal.js'

const finalStates = new Set(['confirmed', 'archived', 'submitted', 'completed'])
const text = value => typeof value === 'string' ? value.trim() : ''
export const taxPeriodPattern = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/

function validDate(value) {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
export function taxMoney(value) {
  const scaled = value * 100
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e15 || Math.abs(scaled - Math.round(scaled)) > Number.EPSILON * Math.max(1, Math.abs(scaled)) * 8) throw new Error('申报金额必须有限、在支持范围内且至多两位小数')
  return new Decimal(value).toDecimalPlaces(2).toNumber()
}
export function validateTaxTasks(rows, scope) {
  if (!Array.isArray(rows) || !text(scope.companyId) || !taxPeriodPattern.test(scope.period)) throw new Error('申报事项列表或账套账期范围无效')
  const ids = new Set(), identities = new Set()
  for (const row of rows) {
    if (!row || !text(row.id) || row.companyId !== scope.companyId || row.period !== scope.period || !text(row.taxType) || !text(row.formName)) throw new Error('申报事项归属或身份无效')
    const identity = JSON.stringify([row.taxType.trim(), row.formName.trim()])
    if (ids.has(row.id) || identities.has(identity)) throw new Error('申报事项标识或税种表单重复')
    ids.add(row.id); identities.add(identity)
    for (const key of ['taxableAmount', 'deductionAmount', 'payableAmount']) taxMoney(row[key])
    if (!Number.isSafeInteger(row.riskCount) || row.riskCount < 0 || !Number.isSafeInteger(row.snapshotVersion) || row.snapshotVersion < 0) throw new Error('申报风险数量或快照版本无效')
    for (const key of ['collectStatus', 'validationStatus', 'declarationStatus', 'paymentStatus']) if (!text(row[key])) throw new Error('申报事项缺少状态')
    for (const key of ['sourceSnapshot', 'adapterCode', 'confirmedBy', 'confirmedAt', 'receiptNo', 'paymentNo', 'receiptReceivedAt', 'snapshotFingerprint', 'createdAt', 'updatedAt']) if (row[key] != null && typeof row[key] !== 'string') throw new Error('申报事项文字或时间字段无效')
  }
  return rows
}
export const taxIsCollected = row => ['collected', '已取数'].includes(row.collectStatus)
export const taxHasRisk = row => row.riskCount > 0 || ['failed', 'review_required', '需复核'].includes(row.validationStatus)
export const taxIsFinal = row => finalStates.has(text(row.declarationStatus).toLowerCase())
export function taxValidationLabel(row) {
  return ({ passed: '校验通过', pending: '待校验', review_required: '需复核', failed: '校验失败' })[row.validationStatus] || row.validationStatus
}
export function taxCollectionLabel(row) {
  return ({ collected: '已取数', not_collected: '未取数' })[row.collectStatus] || row.collectStatus
}
export function taxStage(row) {
  const state = text(row.declarationStatus).toLowerCase()
  const states = { confirmed: '本地已确认', submitted: '渠道已提交', completed: '渠道已完成', archived: '已归档', rejected: '渠道已退回' }
  if (states[state]) return states[state]
  if (!['draft', 'ready'].includes(state)) return '状态待核对：' + row.declarationStatus
  if (taxHasRisk(row)) return '风险待复核'
  if (!taxIsCollected(row)) return '待取数'
  if (row.validationStatus !== 'passed') return '待校验'
  return '待本地确认'
}
export const receiptTime = row => row.receiptReceivedAt || '未记录'
export const taxPaymentLabel = row => ({ unrecorded: '未记录', pending: '待缴款', paid: '已缴款', failed: '缴款失败', unpaid: '未缴款' })[row.paymentStatus] || row.paymentStatus
export function canConfirmTaxTask(row) {
  return ['draft', 'ready', 'rejected'].includes(text(row.declarationStatus).toLowerCase()) && taxIsCollected(row) && row.validationStatus === 'passed' && row.riskCount === 0 && row.snapshotVersion > 0 && Boolean(text(row.snapshotFingerprint)) && Boolean(text(row.sourceSnapshot))
}
export const canEditTaxTask = row => ['draft', 'ready', 'rejected'].includes(text(row.declarationStatus).toLowerCase())
function classify(value) {
  if (/个人所得税|扣缴|个税/.test(value)) return 'withholding'
  if (/企业所得税/.test(value)) return 'income'
  if (/增值税|附加税|附加/.test(value)) return 'vat'
  if (/印花税/.test(value)) return 'stamp'
  if (/社保|社会保险/.test(value)) return 'socialSecurity'
  if (/财报|财务报表|资产负债|利润表|现金流/.test(value)) return 'finance'
  if (/非税|工会经费|残保金|水利建设/.test(value)) return 'nonTax'
  return null
}
export const taxTaskView = row => classify(row.taxType) || classify(row.formName) || 'other'
export const taxTaskMatchesView = (view, row) => ['overview', 'receipts', 'all'].includes(view) || taxTaskView(row) === view
export function taxAmountTotals(rows) {
  const values = { taxable: new Decimal(0), deduction: new Decimal(0), payable: new Decimal(0) }
  for (const row of rows) {
    if (taxTaskView(row) === 'finance') continue
    for (const [name, key] of [['taxable', 'taxableAmount'], ['deduction', 'deductionAmount'], ['payable', 'payableAmount']]) values[name] = values[name].plus(taxMoney(row[key]))
  }
  for (const value of Object.values(values)) if (value.abs().gt(1e15)) throw new Error('申报登记金额合计超出支持范围')
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.toNumber()]))
}
export function validateTaxSchedules(rows, tasks, scope) {
  if (!Array.isArray(rows)) throw new Error('申报排期资料不是有效列表')
  const byId = new Map(tasks.map(row => [row.id, row])), seen = new Set()
  for (const row of rows) {
    const task = byId.get(row?.taskId)
    if (!task || row.period !== scope.period || row.taxType !== task.taxType || row.formName !== task.formName || seen.has(row.taskId)) throw new Error('申报排期与事项范围不一致或重复')
    seen.add(row.taskId)
    if (row.configurationStatus === 'configured') {
      if (!validDate(row.dueDate) || !text(row.ruleId) || !text(row.sourceName) || !text(row.calculationBasis)) throw new Error('已配置申报期限缺少有效日期、规则或来源')
    } else if (row.configurationStatus !== 'unconfigured' || row.dueDate != null) throw new Error('未配置申报期限不能提供推测日期')
  }
  if (seen.size !== tasks.length) throw new Error('申报排期资料不完整')
  return rows
}
export function safeTaxSourceUrl(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null } catch { return null }
}
export async function readTaxSnapshot(scope, api, { calendar = false } = {}) {
  const response = await api.getTaxDeclarationTasks({ companyId: scope.companyId, period: scope.period })
  if (!response?.success) throw new Error(response?.error || '申报事项读取失败')
  const tasks = validateTaxTasks(response.data, scope)
  taxAmountTotals(tasks)
  let schedules = []
  if (calendar) {
    const result = await api.getTaxDeclarationSchedules({ companyId: scope.companyId, period: scope.period })
    if (!result?.success) throw new Error(result?.error || '申报期限读取失败')
    schedules = validateTaxSchedules(result.data, tasks, scope)
  }
  return { tasks, schedules }
}
export function taxMonthDays(month) {
  if (!taxPeriodPattern.test(month)) throw new Error('日历月份无效')
  const first = new Date(month + '-01T00:00:00Z')
  const last = new Date(first); last.setUTCMonth(last.getUTCMonth() + 1, 0)
  const leading = (first.getUTCDay() + 6) % 7
  const count = Math.ceil((leading + last.getUTCDate()) / 7) * 7
  const start = new Date(first); start.setUTCDate(1 - leading)
  return Array.from({ length: count }, (_, index) => { const date = new Date(start); date.setUTCDate(start.getUTCDate() + index); return date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999 ? '' : date.toISOString().slice(0, 10) })
}

export function taxDraftInput(draft, current, scope) {
  if (!text(scope.companyId) || !taxPeriodPattern.test(scope.period)) throw new Error('请选择有效账套和账期')
  if (current) { validateTaxTasks([current], scope); if (!canEditTaxTask(current)) throw new Error('已确认或已提交的事项只能查看，不能覆盖原快照') }
  const parseAmount = value => {
    if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') throw new Error('必须明确填写登记金额，零金额请填0')
    const valueText = String(value).trim()
    if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(valueText)) throw new Error('登记金额必须为至多两位小数的数字')
    return taxMoney(Number(valueText))
  }
  const collectStatus = ({ 已取数: 'collected', 未取数: 'not_collected' })[draft.collectStatus] || draft.collectStatus
  const validationStatus = ({ 校验通过: 'passed', 待确认: 'pending', 需复核: 'review_required' })[draft.validationStatus] || draft.validationStatus
  if (!['collected', 'not_collected', '待补资料'].includes(collectStatus) || !['passed', 'pending', 'review_required', 'failed'].includes(validationStatus)) throw new Error('取数或校验状态无效，请明确选择')
  const riskText = String(draft.riskCount ?? '').trim()
  if (!/^\d+$/.test(riskText) || !Number.isSafeInteger(Number(riskText))) throw new Error('风险项必须为明确的非负整数')
  const input = {
    companyId: scope.companyId, period: scope.period, taxType: text(draft.taxType), formName: text(draft.formName),
    collectStatus, validationStatus, declarationStatus: current?.declarationStatus || 'draft', sourceSnapshot: text(draft.sourceSnapshot),
    taxableAmount: parseAmount(draft.taxableAmount), deductionAmount: parseAmount(draft.deductionAmount), payableAmount: parseAmount(draft.payableAmount), riskCount: Number(riskText),
    adapterCode: current?.adapterCode || text(draft.adapterCode), receiptNo: current?.receiptNo || '', paymentStatus: current?.paymentStatus || 'unrecorded', paymentNo: current?.paymentNo || '', receiptReceivedAt: current?.receiptReceivedAt || '',
  }
  if (!input.taxType || !input.formName) throw new Error('税种与申报表名称不能为空')
  if (current && (input.taxType !== current.taxType || input.formName !== current.formName)) throw new Error('已登记事项的税种和表名不能更换')
  return input
}
export function assertTaxSnapshotCurrent(original, current, scope) {
  validateTaxTasks([original], scope)
  if (!current) throw new Error('事项已变化或不存在，请刷新重新复核')
  validateTaxTasks([current], scope)
  const keys = ['id','taxType','formName','collectStatus','validationStatus','declarationStatus','sourceSnapshot','taxableAmount','deductionAmount','payableAmount','riskCount','adapterCode','receiptNo','paymentStatus','paymentNo','receiptReceivedAt','snapshotVersion','snapshotFingerprint']
  if (keys.some(key => current[key] !== original[key])) throw new Error('事项快照、状态或金额已变化，请刷新后重新复核')
}
export const taxImportHeaders = ['税种','申报表','所属期','取数状态','校验状态','计税依据(元)','抵扣/减免(元)','应缴金额(元)','风险项','取数依据/人工复核说明','授权适配器代码']
export function parseTaxImportRows(rows, scope, existing) {
  if (!Array.isArray(rows)) throw new Error('初始化文件不是有效工作表')
  validateTaxTasks(existing, scope)
  const normalize = value => String(value ?? '').replace(/[（(].*?[）)]/g, '').replace(/\s/g, '')
  const headerIndex = rows.findIndex(row => Array.isArray(row) && row.some(value => normalize(value) === '税种') && row.some(value => normalize(value) === '申报表'))
  if (headerIndex < 0) throw new Error('初始化模板缺少税种和申报表表头')
  const headers = rows[headerIndex].map(normalize)
  if (new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length) throw new Error('初始化模板表头重复')
  const indexes = taxImportHeaders.map(header => headers.indexOf(normalize(header)))
  if (indexes.slice(0, 10).some(index => index < 0)) throw new Error('初始化模板缺少必要列')
  const seen = new Set(), inputs = []
  for (let index = headerIndex + 1; index < rows.length; index++) {
    const row = rows[index]
    if (!Array.isArray(row)) throw new Error('初始化文件含无效行')
    if (row.every(value => value == null || String(value).trim() === '')) continue
    if (row[0] === '制表说明') break
    const values = indexes.map(column => column < 0 ? '' : row[column])
    const [taxType, formName, period, collectStatus, validationStatus, taxableAmount, deductionAmount, payableAmount, riskCount, sourceSnapshot, adapterCode] = values
    if (String(period).trim() !== scope.period) throw new Error('第' + (index + 1) + '行不属于当前账期')
    const identity = JSON.stringify([String(taxType ?? '').trim(), String(formName ?? '').trim()])
    if (seen.has(identity)) throw new Error('初始化模板申报事项重复')
    seen.add(identity)
    const current = existing.find(item => item.taxType === String(taxType ?? '').trim() && item.formName === String(formName ?? '').trim())
    try { inputs.push(taxDraftInput({ taxType, formName, collectStatus: collectStatus || 'not_collected', validationStatus: validationStatus || 'pending', taxableAmount, deductionAmount, payableAmount, riskCount, sourceSnapshot, adapterCode }, current, scope)) } catch (error) { throw new Error('第' + (index + 1) + '行：' + error.message) }
    if (inputs.length > 2000) throw new Error('一次初始化最多2000个事项')
  }
  if (!inputs.length) throw new Error('初始化模板没有可写入事项')
  return inputs
}

function validateRawTaxTasks(rows) {
  if (!Array.isArray(rows)) throw new Error('浏览器申报存储不是有效事项列表')
  const ids = new Set(), identities = new Set()
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') throw new Error('浏览器申报存储含无效事项')
    const task = Object.fromEntries(['id','company_id','company_name','period','tax_type','form_name','collect_status','validation_status','declaration_status','source_snapshot','taxable_amount','deduction_amount','payable_amount','risk_count','adapter_code','confirmed_by','confirmed_at','receipt_no','payment_status','payment_no','receipt_received_at','snapshot_version','snapshot_fingerprint','created_at','updated_at'].map(key => [key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()), raw[key]]))
    if (task.snapshotVersion == null) task.snapshotVersion = 0
    validateTaxTasks([task], { companyId: task.companyId, period: task.period })
    const identity = JSON.stringify([task.companyId, task.period, task.taxType, task.formName])
    if (ids.has(task.id) || identities.has(identity)) throw new Error('浏览器申报存储含重复事项')
    ids.add(task.id); identities.add(identity)
  }
  return rows
}
export function readTaxPreviewDocument(storage, key) {
  if (!storage) throw new Error('浏览器申报存储不可用')
  const raw = storage.getItem(key)
  let document
  try { document = raw == null ? {} : JSON.parse(raw) } catch { throw new Error('浏览器申报存储损坏，请先恢复资料') }
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('浏览器申报存储损坏，请先恢复资料')
  const rows = Object.hasOwn(document, 'taxDeclarationTasks') ? document.taxDeclarationTasks : []
  validateRawTaxTasks(rows)
  return { ...document, taxDeclarationTasks: rows.map(row => ({ ...row, snapshot_version: row.snapshot_version ?? 0, snapshot_fingerprint: row.snapshot_fingerprint ?? null })) }
}
export function saveTaxPreviewDocument(storage, key, document, rows) {
  if (!storage) throw new Error('浏览器申报存储不可用')
  validateRawTaxTasks(rows)
  storage.setItem(key, JSON.stringify({ ...document, taxDeclarationTasks: rows }))
}
