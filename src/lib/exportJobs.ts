import { useEffect, useState } from 'react'
import { currentActorName, useAuthStore } from '../stores/authStore'
import { useCompanyStore } from '../stores/companyStore'
import { invoke, isTauri } from './tauri'
import {userHasPermission,type Resource} from './usePermission'
import {base64Bytes,downloadOriginalBytes,exportScopeKey,prepareExportArtifact,previewArtifactAction,readPreviewExportActivity,readPreviewExportJobs,savePreviewExport,validateExportJob} from './exportArtifactWorkflow.js'

const STORAGE_KEY = 'accounting_export_jobs_v1'
const AUDIT_STORAGE_KEY = 'accounting_audit_logs_v1'
const CHANGE_EVENT = 'accounting-export-jobs-updated'
const AUDIT_CHANGE_EVENT = 'accounting-audit-logs-updated'
export type ExportResource = Exclude<Resource,'users'|'period'>

function notifyExportChanged(job?: ExportJob) {
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT,{detail:job}))
  if(typeof BroadcastChannel!=='undefined'){const channel=new BroadcastChannel(CHANGE_EVENT);channel.postMessage('updated');channel.close()}
}
function assertScope(scopeKind: ExportJob['scopeKind'],companyId:string|null) {
  exportScopeKey(scopeKind,companyId)
  const user=useAuthStore.getState().user
  if(!user)throw Error('请先登录后访问导出原件')
  if(scopeKind==='agency'&&user.role!=='admin')throw Error('当前账户无权访问机构下载中心')
  if(!isTauri&&scopeKind==='account'&&!useCompanyStore.getState().companies.some(c=>c.id===companyId&&!c.is_deleted))throw Error('导出账套不存在或不在当前可访问范围')
}
export function canUseExportSource(job:Pick<ExportJob,'scopeKind'|'sourceResource'>,action:'view'|'export'|'delete') {
  const user=useAuthStore.getState().user
  if(!user)return false
  if(user.role==='admin')return true
  if(job.scopeKind==='agency'||!job.sourceResource)return false
  const source=job.sourceResource as Resource
  return userHasPermission(user,'settings','view')&&userHasPermission(user,source,action==='delete'?'view':action)&&(action!=='delete'||userHasPermission(user,'settings','delete'))
}
function authorizeArtifact(job:ExportJob,action:'verify'|'download'|'delete') {
  validateExportJob(job);assertScope(job.scopeKind,job.companyId)
  if(!canUseExportSource(job,action==='download'?'export':action==='delete'?'delete':'view'))throw Error('当前账户无权执行该来源模块的原件操作')
}

export interface ExportJob {
  id: string
  scopeKind: 'account' | 'agency'
  companyId: string | null
  fileName: string
  moduleName: string
  format: string
  scope: string
  hash: string
  operator: string
  createdAt: string
  expireAt: string
  status: '已完成' | '待确认' | '异常'
  templateKind: string
  rowCount: number
  sourceResource?: string | null
  artifactSha256?: string | null
  artifactSize?: number | null
  artifactState?: 'stored' | 'deleted' | 'missing' | 'print'
  artifactDeletedAt?: string | null
}

export interface RawExportJob {
  id: string
  scope_kind: 'account' | 'agency'
  company_id: string | null
  file_name: string
  module_name: string
  format: string
  data_scope: string
  fingerprint: string
  operator: string
  status: ExportJob['status']
  template_kind: string
  row_count: number
  expires_at: string | null
  created_at: string
  source_resource?: string | null
  artifact_sha256?: string | null
  artifact_size?: number | null
  artifact_state?: ExportJob['artifactState']
  artifact_deleted_at?: string | null
}

export interface ExportArtifactReceipt {
  file_name: string
  sha256: string
  byte_length: number
}

export async function verifyExportArtifact(job: ExportJob) {
  authorizeArtifact(job,'verify')
  if (!isTauri) {await previewArtifactAction(job,'verify',currentActorName(),authorizeArtifact);notifyExportChanged();return artifactReceipt(job)}
  const actual=await invoke<ExportArtifactReceipt>('verify_export_artifact', { jobId: job.id, expectedSha256: job.artifactSha256 || '' })
  validateReceipt(job,actual);notifyExportChanged();return actual
}

export async function downloadExportArtifact(job: ExportJob, targetPath?: string) {
  authorizeArtifact(job,'download')
  if (!isTauri) {
    const actual=await previewArtifactAction(job,'download',currentActorName(),authorizeArtifact)
    downloadOriginalBytes(actual.bytes,job.fileName,job.format);notifyExportChanged();return artifactReceipt(job)
  }
  const path=targetPath??await (await import('@tauri-apps/plugin-dialog')).save({defaultPath:job.fileName,filters:[{name:job.format,extensions:[job.format==='PDF'?'pdf':'xlsx']}]})
  if(!path)return null
  authorizeArtifact(job,'download')
  const actual=await invoke<ExportArtifactReceipt>('download_export_artifact', { jobId: job.id, expectedSha256: job.artifactSha256 || '', targetPath:path })
  validateReceipt(job,actual);notifyExportChanged();return actual
}

export async function deleteExportArtifact(job: ExportJob) {
  authorizeArtifact(job,'delete')
  if (!isTauri) {const actual=await previewArtifactAction(job,'delete',currentActorName(),authorizeArtifact);notifyExportChanged(actual.job);return actual.job as ExportJob}
  const record = await invoke<RawExportJob>('delete_export_artifact', { jobId: job.id, expectedSha256: job.artifactSha256 || '' })
  const mapped = mapRawExportJob(record)
  validateExportJob(mapped)
  if(mapped.id!==job.id||mapped.companyId!==job.companyId||mapped.scopeKind!==job.scopeKind||mapped.artifactSha256!==job.artifactSha256||mapped.artifactState!=='deleted')throw Error('原件删除回读不一致，请刷新核对实际记录')
  notifyExportChanged(mapped)
  return mapped
}
function artifactReceipt(job:ExportJob):ExportArtifactReceipt {return {file_name:job.fileName,sha256:job.artifactSha256||'',byte_length:job.artifactSize??0}}
function validateReceipt(job:ExportJob,actual:ExportArtifactReceipt) {const wanted=artifactReceipt(job);if(!actual||actual.file_name!==wanted.file_name||actual.sha256!==wanted.sha256||actual.byte_length!==wanted.byte_length)throw Error('原件操作回执不一致，请核对实际文件')}

export async function downloadNewExport(job:ExportJob,blob:Blob) {
  if(!isTauri)return downloadExportArtifact(job)
  authorizeArtifact(job,'download')
  const actual=await prepareExportArtifact(blob,job.fileName,job.format)
  if(actual.sha256!==job.artifactSha256||actual.bytes.length!==job.artifactSize)throw Error('新导出文件与归档原件不一致')
  downloadOriginalBytes(actual.bytes,job.fileName,job.format)
  return artifactReceipt(job)
}

export interface AuditLog {
  id: string
  time: string
  operator: string
  module: string
  action: string
  object: string
  level: '普通' | '中' | '高'
  result: '成功' | '待审批' | '失败'
  terminal: string
  status: '已通过' | '待确认' | '异常'
  voucher: string
  attachment: string
}

interface RecordExportJobInput {
  scopeKind: 'account' | 'agency'
  companyId?: string | null
  fileName: string
  moduleName: string
  format: string
  scope: string
  templateKind: string
  rowCount: number
  status?: ExportJob['status']
  sourceResource: ExportResource
  artifact?: Blob
}

interface RecordAuditLogInput {
  module: string
  action: string
  object: string
  level?: AuditLog['level']
  result?: AuditLog['result']
  status?: AuditLog['status']
  voucher?: string
  attachment?: string
}

function safeStorage() {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function fnv1aHash(value: string) {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `h${(hash >>> 0).toString(16).padStart(8, '0')}`
}

function mapRawExportJob(record: RawExportJob): ExportJob {
  return {
    id: record.id,
    scopeKind: record.scope_kind,
    companyId: record.company_id,
    fileName: record.file_name,
    moduleName: record.module_name,
    format: record.format,
    scope: record.data_scope,
    hash: record.fingerprint,
    operator: record.operator,
    createdAt: record.created_at,
    expireAt: record.artifact_state === 'stored' ? '保留至手动删除' : record.artifact_state === 'deleted' ? '归档原件已删除' : record.format === '打印预览' ? '不生成文件' : '未保存原件',
    status: record.status,
    templateKind: record.template_kind,
    rowCount: record.row_count,
    sourceResource: record.source_resource || null,
    artifactSha256: record.artifact_sha256 || null,
    artifactSize: record.artifact_size ?? null,
    artifactState: record.artifact_state || (record.format === '打印预览' ? 'print' : 'missing'),
    artifactDeletedAt: record.artifact_deleted_at || null,
  }
}

function legacyExportJobs(): ExportJob[] {
  const storage = safeStorage()
  if (!storage) throw Error('旧导出任务存储无法读取')
  const parsed = JSON.parse(storage.getItem(STORAGE_KEY) || '[]') as ExportJob[]
  if(!Array.isArray(parsed))throw Error('旧导出任务列表格式损坏')
  return parsed.map(job=>validateExportJob({...job,sourceResource:null,artifactSha256:null,artifactSize:null,artifactDeletedAt:null,artifactState:job.format==='打印预览'?'print':'missing',expireAt:job.format==='打印预览'?'不生成文件':'未保存原件'}))
}
export async function listExportJobs(scopeKind:ExportJob['scopeKind'],companyId:string|null):Promise<ExportJob[]> {
  assertScope(scopeKind,companyId)
  const rows=isTauri?(await invoke<RawExportJob[]>('get_export_jobs',{scopeKind,companyId})).map(mapRawExportJob):[
    ...await readPreviewExportJobs(scopeKind,companyId),...legacyExportJobs().filter(r=>r.scopeKind===scopeKind&&r.companyId===companyId),
  ]
  const seen=new Set<string>()
  for(const row of rows){validateExportJob(row);if(row.scopeKind!==scopeKind||row.companyId!==companyId||seen.has(row.id))throw Error('导出任务回读范围或标识无效');seen.add(row.id)}
  return rows.filter(r=>canUseExportSource(r,'view')).sort((a,b)=>(Date.parse(b.createdAt)||0)-(Date.parse(a.createdAt)||0)||b.id.localeCompare(a.id))
}
export interface ExportActivity {id:string;company_id:string|null;module_name:string;action:string;object_ref:string;detail:string|null;operator:string|null;created_at:string}
export async function listExportActivity(scopeKind:ExportJob['scopeKind'],companyId:string|null):Promise<ExportActivity[]> {
  assertScope(scopeKind,companyId)
  const jobs=await listExportJobs(scopeKind,companyId),ids=new Set(jobs.map(r=>r.id))
  const rows=isTauri?await invoke<ExportActivity[]>('get_export_activity',{scopeKind,companyId}):await readPreviewExportActivity(scopeKind,companyId,[...ids])
  if(!Array.isArray(rows)||rows.some(r=>!ids.has(r.object_ref)||r.company_id!==companyId||r.module_name!=='下载中心'||!['id','action','object_ref','created_at'].every(k=>typeof r[k]==='string')||r.operator!=null&&typeof r.operator!=='string'||r.detail!=null&&typeof r.detail!=='string'))throw Error('导出操作日志回读无效')
  return rows
}
export function subscribeExportChanges(refresh:()=>void) {
  window.addEventListener(CHANGE_EVENT,refresh);window.addEventListener('storage',refresh)
  const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel(CHANGE_EVENT):null
  if(channel)channel.onmessage=refresh
  return()=>{window.removeEventListener(CHANGE_EVENT,refresh);window.removeEventListener('storage',refresh);channel?.close()}
}

export function listAuditLogs(): AuditLog[] {
  const storage = safeStorage()
  if (!storage) return []

  try {
    const parsed = JSON.parse(storage.getItem(AUDIT_STORAGE_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.slice(0, 100) : []
  } catch {
    return []
  }
}

function persistAuditLog(storage: Storage, log: AuditLog) {
  const logs = [log, ...listAuditLogs()].slice(0, 100)
  storage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(logs))
  window.dispatchEvent(new CustomEvent(AUDIT_CHANGE_EVENT, { detail: log }))
}

export function recordAuditLog(input: RecordAuditLogInput) {
  const storage = safeStorage()
  if (!storage) return null

  const result = input.result || '成功'
  const log: AuditLog = {
    id: `audit-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    time: new Date().toLocaleString('zh-CN'),
    operator: currentActorName(),
    module: input.module,
    action: input.action,
    object: input.object,
    level: input.level || '普通',
    result,
    terminal: 'local-desktop',
    status: input.status || (result === '失败' ? '异常' : result === '待审批' ? '待确认' : '已通过'),
    voucher: input.voucher || '-',
    attachment: input.attachment || '快照',
  }

  persistAuditLog(storage, log)
  return log
}

export async function recordExportJob(input: RecordExportJobInput) {
  const createdAt = new Date().toISOString(),actorId=useAuthStore.getState().user?.id
  const fingerprint = fnv1aHash([input.fileName, input.moduleName, input.format, input.scope, input.templateKind, input.rowCount, createdAt].join('|'))
  const companyId = input.scopeKind === 'agency'
    ? null
    : input.companyId === undefined
      ? useCompanyStore.getState().selectedCompanyId
      : input.companyId
  if (input.scopeKind === 'account' && !companyId) {
    throw new Error('登记账套导出任务前必须选择账套')
  }
  const authorize=()=>{
    assertScope(input.scopeKind,companyId)
    if(useAuthStore.getState().user?.id!==actorId||!canUseExportSource({scopeKind:input.scopeKind,sourceResource:input.sourceResource},'export'))throw Error('当前会话或来源模块导出权限已变化')
  }
  authorize()
  if(!input.artifact&&input.format!=='打印预览')throw Error('导出文件缺少实际生成原件，未登记成功')
  const artifact=input.artifact?await prepareExportArtifact(input.artifact,input.fileName,input.format):null
  if(input.format==='打印预览'&&artifact)throw Error('打印预览不能冒充归档文件')
  authorize()

  if (isTauri) {
    const record = await invoke<RawExportJob>('create_export_job', {
      input: {
        scope_kind: input.scopeKind,
        company_id: companyId,
        file_name: input.fileName,
        module_name: input.moduleName,
        format: input.format,
        data_scope: input.scope,
        fingerprint,
        status: input.status || '已完成',
        template_kind: input.templateKind,
        row_count: input.rowCount,
        source_resource: input.sourceResource || null,
        artifact: artifact?{base64:base64Bytes(artifact.bytes),sha256:artifact.sha256}:null,
      },
    })
    const job = mapRawExportJob(record)
    validateExportJob(job)
    if(job.scopeKind!==input.scopeKind||job.companyId!==companyId||job.fileName!==input.fileName||job.moduleName!==input.moduleName||job.format!==input.format||job.scope!==input.scope||job.sourceResource!==input.sourceResource||job.rowCount!==input.rowCount||job.hash!==fingerprint||job.artifactState!==(artifact?'stored':'print')||job.artifactSha256!==(artifact?.sha256??null)||job.artifactSize!==(artifact?.bytes.length??null))throw Error('导出归档回读不一致，请刷新下载中心核对')
    notifyExportChanged(job)
    return job
  }

  const job: ExportJob = {
    id: crypto.randomUUID(),
    scopeKind: input.scopeKind,
    companyId,
    fileName: input.fileName,
    moduleName: input.moduleName,
    format: input.format,
    scope: input.scope,
    hash: fingerprint,
    operator: currentActorName(),
    createdAt,
    expireAt: artifact?'保留至手动删除':'不生成文件',
    status: input.status || '已完成',
    templateKind: input.templateKind,
    rowCount: input.rowCount,
    sourceResource: input.sourceResource || null,
    artifactState: artifact?'stored':'print',
    artifactSha256:artifact?.sha256??null,
    artifactSize:artifact?.bytes.length??null,
    artifactDeletedAt:null,
  }
  const actual=await savePreviewExport(job,artifact,authorize)
  notifyExportChanged(actual)
  return actual as ExportJob
}


export function useAuditLogs() {
  const [logs, setLogs] = useState<AuditLog[]>(() => listAuditLogs())

  useEffect(() => {
    const refresh = () => setLogs(listAuditLogs())
    window.addEventListener(AUDIT_CHANGE_EVENT, refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener(AUDIT_CHANGE_EVENT, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [])

  return logs
}
