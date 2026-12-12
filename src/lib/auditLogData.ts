import {automationApi,type OperationAuditLog} from './api'
import {isTauri} from './tauri'
import {listExportJobs} from './exportJobs'
import {readPreviewExportActivity} from './exportArtifactWorkflow.js'
import {readPreviewAuditDocument,validateAuditRows} from './auditLogWorkflow.js'
import {useAuthStore} from '../stores/authStore'
import {userHasPermission} from './usePermission'
import {attachmentActivity} from './attachmentOriginals'

export async function readScopedAuditLogs(companyId:string):Promise<OperationAuditLog[]> {
  if(!companyId||!userHasPermission(useAuthStore.getState().user,'settings','view'))throw Error('当前账户无权读取此账套审计记录')
  let rows:OperationAuditLog[]
  if(isTauri){
    const response=await automationApi.getOperationAuditLogs({companyId})
    if(!response.success||!Array.isArray(response.data))throw Error(response.error||'审计列表未返回有效记录')
    rows=response.data
  }else{
    const document=readPreviewAuditDocument(localStorage)
    const stored=document.operationAuditLogs??[]
    if(stored.some((r:any)=>!r||typeof r!=='object'||r.company_id!=null&&typeof r.company_id!=='string'))throw Error('本机审计记录账套字段损坏')
    rows=stored.filter((r:any)=>r.company_id===companyId).map((r:any)=>({id:r.id,companyId:r.company_id,companyName:r.company_name??null,moduleName:r.module_name,action:r.action,objectRef:r.object_ref??null,riskLevel:r.risk_level,result:r.result,detail:r.detail??null,operator:r.operator??null,createdAt:r.created_at}))
    const jobs=await listExportJobs('account',companyId)
    const originals=await readPreviewExportActivity('account',companyId,jobs.map(j=>j.id),false)
    rows.push(...originals.map((r:any)=>({id:r.id,companyId:r.company_id,companyName:null,moduleName:r.module_name,action:r.action,objectRef:r.object_ref,riskLevel:r.risk_level,result:r.result,detail:r.detail,operator:r.operator,createdAt:r.created_at})))
    const attachments=await attachmentActivity(companyId)
    rows.push(...attachments.map((r:any)=>({id:r.id,companyId:r.company_id,companyName:null,moduleName:r.module_name,action:r.action,objectRef:r.object_ref,riskLevel:r.risk_level,result:r.result,detail:r.detail,operator:r.operator,createdAt:r.created_at})))
  }
  return validateAuditRows(rows,companyId)
}
