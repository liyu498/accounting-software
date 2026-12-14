import Decimal from 'decimal.js'
import { validateAutomationJobFailureCategory } from './automationJob.js'
import { selectableAccountSubjects, validateAccountSubjects } from './companyAccountMapping.js'
export const aiPreviewKey = 'accounting-preview-agency-data-v1'
export const recognitionTypes = ['invoice_recognition', 'document_ocr', 'classification', 'bank_statement_recognition', 'receipt_recognition', 'document_recognition', 'payroll_recognition']
export function canRunAiRecognition(job) { return ['invoice_recognition', 'document_ocr', 'classification'].includes(job?.jobType) && ['queued', 'failed'].includes(job?.status) && typeof job?.sourceFile === 'string' && Boolean(job.sourceFile.trim()) }
const text = value => typeof value === 'string' && value.trim().length > 0
const optionalText = value => value == null || typeof value === 'string'
export function exactAiAmount(value) {
  if (value === null || value === undefined || value === '' || typeof value !== 'number' && typeof value !== 'string') throw new Error('建议金额缺失')
  let amount
  try { amount = new Decimal(value) } catch { throw new Error('建议金额无效') }
  if (!amount.isFinite() || amount.isZero() || amount.abs().gte(1e11) || amount.decimalPlaces() > 2) throw new Error('建议金额须为非零有效金额，最多两位小数且小于一千亿元')
  return amount.toNumber()
}
export function validateAiJobs(rows, scope) {
  if (!Array.isArray(rows) || new Set(rows.map(row => row?.id)).size !== rows.length) throw new Error('AI任务列表无效或标识重复')
  for (const row of rows) {
    if (!row || !text(row.id) || row.companyId !== scope.companyId || row.period !== scope.period) throw new Error('AI任务不属于当前账套或账期')
    if (![row.jobType, row.status, row.sourceModule, row.riskLevel].every(text) || !['companyName', 'sourceId', 'sourceFile', 'suggestionNo', 'debitSubject', 'creditSubject', 'generatedVoucherId', 'generatedVoucherNumber', 'resultSummary', 'reviewer', 'createdBy', 'createdAt', 'updatedAt'].every(key => optionalText(row[key]))) throw new Error('AI任务字段无效')
    if (row.confidence !== null && (!Number.isFinite(row.confidence) || row.confidence < 0 || row.confidence > 1)) throw new Error('AI置信度无效，须为0至1或未知')
    if (row.suggestionAmount !== null && !Number.isFinite(row.suggestionAmount)) throw new Error('AI建议金额无效')
    validateAutomationJobFailureCategory(row.failureCategory)
  }
  return rows
}
export function validateAiProviders(rows, scope) {
  if (!Array.isArray(rows) || new Set(rows.map(row => row?.id)).size !== rows.length) throw new Error('识别服务列表无效或标识重复')
  for (const row of rows) if (!row || row.companyId !== scope.companyId || ![row.id, row.providerName, row.providerType, row.endpoint, row.model, row.credentialEnv].every(text) || typeof row.isEnabled !== 'boolean' || !Number.isSafeInteger(row.timeoutSeconds) || row.timeoutSeconds < 5 || row.timeoutSeconds > 120 || !Number.isSafeInteger(row.maxFileBytes) || row.maxFileBytes < 1024 || row.maxFileBytes > 20 * 1024 * 1024) throw new Error('识别服务不属于当前账套或字段无效')
  return rows
}
export async function readAiWorkspace(scope, api, call) {
  if (!scope.companyId || !scope.periodId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(scope.period)) throw new Error('请选择有效账套和账期')
  const jobs = await api.getAutomationJobs({ companyId: scope.companyId, period: scope.period })
  if (!jobs.success) throw new Error(jobs.error || 'AI任务读取失败')
  validateAiJobs(jobs.data, scope)
  const providers = await api.getAiProviderConfigs({ companyId: scope.companyId })
  if (!providers.success) throw new Error(providers.error || '识别服务读取失败')
  const accounts = validateAccountSubjects(await call('get_account_codes', { companyId: scope.companyId }), scope.companyId)
  return { jobs: jobs.data, providers: validateAiProviders(providers.data, scope), accounts, subjects: selectableAccountSubjects(accounts, scope.companyId) }
}
const jobPairs = [['failureCategory','failure_category'],['companyId','company_id'],['companyName','company_name'],['jobType','job_type'],['sourceModule','source_module'],['sourceId','source_id'],['sourceFile','source_file'],['suggestionNo','suggestion_no'],['debitSubject','debit_subject'],['creditSubject','credit_subject'],['suggestionAmount','suggestion_amount'],['generatedVoucherId','generated_voucher_id'],['generatedVoucherNumber','generated_voucher_number'],['resultSummary','result_summary'],['riskLevel','risk_level'],['createdBy','created_by'],['createdAt','created_at'],['updatedAt','updated_at']]
export function automationJobSnapshot(row) {
  return { id: row.id, period: row.period, status: row.status, confidence: row.confidence, reviewer: row.reviewer, ...Object.fromEntries(jobPairs.map(([camel, raw]) => [raw, row[camel] ?? null])) }
}
export function aiProviderSnapshot(row) {
  return Object.fromEntries([['id','id'],['companyId','company_id'],['providerName','provider_name'],['providerType','provider_type'],['endpoint','endpoint'],['model','model'],['credentialEnv','credential_env'],['timeoutSeconds','timeout_seconds'],['maxFileBytes','max_file_bytes'],['createdBy','created_by'],['updatedBy','updated_by'],['createdAt','created_at'],['updatedAt','updated_at']].map(([camel,raw])=>[raw,row[camel]]).concat([['is_enabled', row.isEnabled ? 1 : 0]]))
}
export function assertAiCurrent(original, current) {
  if (!current || JSON.stringify(original) !== JSON.stringify(current)) throw new Error('AI原始定义已发生变化或已删除，请刷新后重新复核')
}
export function recognitionDocument(run) {
  if (!run.response_payload) return { summary: null, confidence: null, fields: [] }
  let payload
  try { payload = JSON.parse(run.response_payload) } catch { throw new Error('原始识别结果损坏') }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !text(payload.summary) || payload.fields != null && (typeof payload.fields !== 'object' || Array.isArray(payload.fields)) || payload.confidence != null && (!Number.isFinite(payload.confidence) || payload.confidence < 0 || payload.confidence > 1)) throw new Error('原始识别结果字段无效')
  return { summary: payload.summary, confidence: payload.confidence ?? null, fields: Object.entries(payload.fields || {}).map(([key,value])=>[key, value === null ? 'null' : typeof value === 'string' ? value : JSON.stringify(value)]) }
}
export async function readRecognitionRuns(scope, job, invoke) {
  validateAiJobs([job], scope)
  const rows = await invoke('get_ai_recognition_runs', { companyId: scope.companyId, jobId: job.id })
  if (!Array.isArray(rows) || new Set(rows.map(row=>row?.id)).size !== rows.length || rows.some(row=>!row || row.company_id!==scope.companyId || row.job_id!==job.id || !text(row.id) || !['running','pending_review','failed'].includes(row.status))) throw new Error('识别执行记录不属于当前任务或字段无效')
  return rows.map(row=>({...row, document:recognitionDocument(row)}))
}
export function matchingAiOriginals(rows, job) {
  if (!Array.isArray(rows)) throw new Error('归档原件列表无效')
  const name = job.sourceFile?.split(/[\\/]/).pop()
  return rows.filter(row => row?.record?.company_id === job.companyId && row.record.period === job.period && row.original_state === 'stored' &&
    (Boolean(job.sourceId) && [row.record.id, row.record.related_document].includes(job.sourceId) || Boolean(name) && row.record.file_name === name))
}
export function readAiPreviewDocument(storage) {
  if (!storage) throw new Error('浏览器AI存储不可用')
  let value
  try { value = JSON.parse(storage.getItem(aiPreviewKey) || '{}') } catch { throw new Error('浏览器AI存储损坏，请先恢复原资料') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('浏览器AI存储损坏')
  for (const key of ['automationJobs', 'aiProviderConfigs']) {
    if (value[key] === undefined) value[key] = []
    const rows = value[key]
    if (!Array.isArray(rows) || rows.some(row=>!row || !text(row.id) || !text(row.company_id)) || new Set(rows.map(row=>row.id)).size!==rows.length) throw new Error('浏览器AI资料无效或标识重复')
    if (key === 'automationJobs') rows.forEach(row => validateAutomationJobFailureCategory(row.failure_category ?? null))
  }
  return value
}
export function saveAiPreviewRecord(storage, kind, record, original) {
  if (!['automationJobs','aiProviderConfigs'].includes(kind) || !record || !text(record.id) || !text(record.company_id)) throw new Error('AI保存对象无效')
  if (kind === 'automationJobs') validateAutomationJobFailureCategory(record.failure_category ?? null)
  const document = readAiPreviewDocument(storage), rows = document[kind], index = rows.findIndex(row=>row.id===record.id)
  if (original) {
    const actual = rows[index]
    if (!actual || actual.company_id !== record.company_id || Object.keys(original).some(key=>JSON.stringify(actual[key] ?? null)!==JSON.stringify(original[key] ?? null))) throw new Error('AI原始定义已发生变化，请刷新后复核')
  } else if (index>=0) throw new Error('AI对象标识已存在')
  if (index>=0) rows[index] = {...rows[index], ...record}; else rows.push(record)
  storage.setItem(aiPreviewKey, JSON.stringify(document))
  return record
}
