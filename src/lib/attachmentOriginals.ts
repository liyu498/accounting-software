import {useEffect} from 'react'
import {attachmentOriginalApi,type ApiResponse,type RawAttachmentRecord,type AttachmentTarget,type AttachmentEntityKind,type AttachmentReceipt} from './api'
import {invoke,isTauri} from './tauri'
import {useAuthStore,currentActorName} from '../stores/authStore'
import {useCompanyStore} from '../stores/companyStore'
import {userHasPermission,type Resource,type Action} from './usePermission'
import {useScopedCollection} from './useScopedCollection'
import {base64Bytes} from './exportArtifactWorkflow.js'
import {attachmentEntityResources,prepareAttachmentFiles,validateAttachment,verifiedAttachmentBytes,registerPreviewAttachments,readPreviewAttachments,previewAttachmentAction,copyPreviewAttachments,readPreviewAttachmentActivity,MAX_ATTACHMENT_PREVIEW_BYTES} from './attachmentOriginalWorkflow.js'
import {attachmentSourceStamp,previewAttachmentTargets,previewAttachmentPeriods,requireAttachmentPeriod,legacyAttachmentRows} from './attachmentSources.js'

export type AttachmentScope={companyId:string;period:string}
export type AttachmentView={raw:RawAttachmentRecord;target:AttachmentTarget|null;readonlyReason:string}
export const attachmentSources=[['vouchers','会计凭证与原始单据'],['invoices','发票'],['bank','银行流水'],['payroll','人员与薪酬'],['inventory','采购、销售与存货'],['tax','税务申报'],['reports','财务报表'],['ledger','会计账簿'],['settings','服务合同与其他资料']] as const
export const attachmentKinds=[['voucher','会计凭证'],['invoice','发票'],['bank_transaction','银行流水'],['document','原始单据'],['order','采购/销售订单'],['tax_task','申报任务'],['contract','服务合同']] as const
const CHANGE='accounting-attachment-originals-updated'
const actorStamp=()=>JSON.stringify(useAuthStore.getState().user)
function result<T>(r:ApiResponse<T>):T{if(!r.success||r.data===undefined)throw Error(r.error||'附件接口未返回有效记录');return r.data}
function scopeAllowed(company:string,write=false){
  const user=useAuthStore.getState().user,entry=useCompanyStore.getState().companies.find(c=>c.id===company&&!c.is_deleted)
  if(!user||!useAuthStore.getState().isAuthenticated)throw Error('请先登录后访问附件')
  if(!entry)throw Error('附件账套不存在或不在当前可访问范围')
  if(write&&!entry.is_active)throw Error('账套已停用，附件仅可查看')
  if(!userHasPermission(user,'settings','view'))throw Error('没有附件台账查看权限')
}
export function attachmentPermission(row:Pick<RawAttachmentRecord,'source_resource'|'entity_kind'>,action:Action){
  const user=useAuthStore.getState().user
  if(!user)return false
  if(user.role==='admin')return true
  return Boolean(row.source_resource&&userHasPermission(user,'settings','view')&&userHasPermission(user,row.source_resource as Resource,action)&&(!row.entity_kind||userHasPermission(user,attachmentEntityResources[row.entity_kind] as Resource,action)))
}
function requirePermission(row:Pick<RawAttachmentRecord,'source_resource'|'entity_kind'>,action:Action){if(!attachmentPermission(row,action))throw Error('当前账户无权执行此来源或关联实体的附件操作')}
function changed(){
  window.dispatchEvent(new Event(CHANGE));window.dispatchEvent(new Event('accounting-local-file-registry-updated'));window.dispatchEvent(new Event('accounting-audit-logs-updated'))
  if(typeof BroadcastChannel!=='undefined'){const channel=new BroadcastChannel(CHANGE);channel.postMessage('updated');channel.close()}
}
export function subscribeAttachmentChanges(listener:()=>void){
  window.addEventListener(CHANGE,listener);window.addEventListener('storage',listener)
  const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel(CHANGE):null
  if(channel)channel.onmessage=listener
  return()=>{window.removeEventListener(CHANGE,listener);window.removeEventListener('storage',listener);channel?.close()}
}
function previewGuard(company:string,verify:()=>void){
  const actor=actorStamp(),stamp=attachmentSourceStamp(localStorage)
  return()=>{scopeAllowed(company,true);if(actorStamp()!==actor||attachmentSourceStamp(localStorage)!==stamp)throw Error('附件操作期间会话或业务来源已变化，请刷新核对');verify()}
}
function actualPreviewTarget(company:string,period:string,kind:AttachmentEntityKind,id:string){
  const target=previewAttachmentTargets(localStorage,company,period,kind).find((r:any)=>r.id===id)
  if(!target)throw Error('附件实际单据不存在或账期/账套不一致')
  return target as AttachmentTarget
}
function previewMutable(row:RawAttachmentRecord){
  requireAttachmentPeriod(localStorage,row.record.company_id,row.record.period)
  if(row.entity_kind){const target=actualPreviewTarget(row.record.company_id,row.record.period,row.entity_kind,row.entity_id!);if(!target.can_associate)throw Error(target.readonly_reason)}
}
export async function attachmentTargets(company:string,period:string,kind:AttachmentEntityKind):Promise<AttachmentTarget[]>{
  scopeAllowed(company);requirePermission({source_resource:attachmentEntityResources[kind],entity_kind:null},'view')
  const rows=isTauri?result(await attachmentOriginalApi.targets(company,period,kind)):previewAttachmentTargets(localStorage,company,period,kind)
  return rows.map((r:AttachmentTarget)=>({...r,can_associate:r.can_associate&&attachmentPermission({source_resource:attachmentEntityResources[kind],entity_kind:null},'edit'),readonly_reason:!attachmentPermission({source_resource:attachmentEntityResources[kind],entity_kind:null},'edit')?'没有此业务模块的修改权限':r.readonly_reason}))
}
export async function attachmentRecords(company:string,period:string|null):Promise<RawAttachmentRecord[]>{
  scopeAllowed(company)
  let rows:RawAttachmentRecord[]
  if(isTauri)rows=result(await attachmentOriginalApi.list(company,period))
  else{
    const stored=await readPreviewAttachments(company),ids=new Set(stored.map((r:RawAttachmentRecord)=>r.record.id))
    rows=[...stored,...legacyAttachmentRows(localStorage,company).filter((r:RawAttachmentRecord)=>!ids.has(r.record.id))]
  }
  for(const row of rows){validateAttachment(row);if(row.record.company_id!==company)throw Error('附件列表包含另一账套记录')}
  return rows.filter(r=>(!period||r.record.period===period)&&attachmentPermission(r,'view')).sort((a,b)=>b.record.created_at.localeCompare(a.record.created_at)||b.record.id.localeCompare(a.record.id))
}
export async function attachmentViews(company:string,period:string|null):Promise<AttachmentView[]>{
  const rows=await attachmentRecords(company,period)
  const periods=isTauri?await invoke<any[]>('get_accounting_periods',{companyId:company}):previewAttachmentPeriods(localStorage,company)
  const open=new Set(periods.filter(p=>p.status==='open').map(p=>`${p.period_year}-${String(p.period_month).padStart(2,'0')}`)),targets=new Map<string,AttachmentTarget[]>()
  for(const row of rows)if(row.entity_kind){const key=JSON.stringify([row.record.period,row.entity_kind]);if(!targets.has(key))targets.set(key,await attachmentTargets(company,row.record.period,row.entity_kind))}
  return rows.map(raw=>{
    const target=raw.entity_kind?targets.get(JSON.stringify([raw.record.period,raw.entity_kind]))?.find(t=>t.id===raw.entity_id)||null:null
    const readonlyReason=!useCompanyStore.getState().companies.find(c=>c.id===company)?.is_active?'账套已停用，附件只读':!open.has(raw.record.period)?'附件账期不存在或已关闭':raw.entity_kind&&!target?'实际关联单据已不存在':target&&!target.can_associate?target.readonly_reason:!attachmentPermission(raw,'edit')?'没有此来源或关联实体的修改权限':''
    return {raw,target,readonlyReason}
  })
}
export function useAttachmentRecords(company:string,period:string|null,enabled=true,identity=''){
  const user=useAuthStore(s=>s.user),key=`attachment:${company}:${period??'all'}:${identity}:${JSON.stringify(user)}`
  const available=useCompanyStore(s=>s.companies.some(c=>c.id===company&&!c.is_deleted))
  const data=useScopedCollection<AttachmentView>(key,()=>attachmentViews(company,period),enabled&&Boolean(company)&&available)
  useEffect(()=>subscribeAttachmentChanges(()=>void data.refresh()),[data.refresh])
  return data
}
export async function registerAttachmentFiles(scope:AttachmentScope,files:File[],source:string,entity?:Pick<AttachmentTarget,'kind'|'id'>){
  scopeAllowed(scope.companyId,true);const actor=actorStamp();requirePermission({source_resource:source,entity_kind:null},'create')
  if(entity)requirePermission({source_resource:attachmentEntityResources[entity.kind],entity_kind:null},'edit')
  const prepared=await prepareAttachmentFiles(files)
  scopeAllowed(scope.companyId,true);if(actor!==actorStamp())throw Error('文件读取期间登录账户已变化，未登记附件')
  const input={company_id:scope.companyId,period:scope.period,source_resource:source,entity_kind:entity?.kind||null,entity_id:entity?.id||null}
  let rows:RawAttachmentRecord[]
  if(isTauri)rows=result(await attachmentOriginalApi.register(prepared.map((p:any)=>({...input,file_name:p.file_name,sha256:p.sha256,base64:base64Bytes(p.bytes)}))))
  else{
    const guard=previewGuard(scope.companyId,()=>{
      requireAttachmentPeriod(localStorage,scope.companyId,scope.period);requirePermission({source_resource:source,entity_kind:null},'create')
      if(entity){requirePermission({source_resource:attachmentEntityResources[entity.kind],entity_kind:null},'edit');const target=actualPreviewTarget(scope.companyId,scope.period,entity.kind,entity.id);if(!target.can_associate)throw Error(target.readonly_reason)}
    })
    rows=await registerPreviewAttachments(prepared,input,currentActorName(),guard)
  }
  if(!Array.isArray(rows)||rows.length!==files.length||rows.some((r,i)=>r.record.company_id!==scope.companyId||r.record.period!==scope.period||r.record.file_name!==prepared[i].file_name||r.original_sha256!==prepared[i].sha256||r.original_state!=='stored'||r.entity_kind!==input.entity_kind||r.entity_id!==input.entity_id))throw Error('附件登记回执不一致，请刷新核对，勿重复上传')
  rows.forEach(validateAttachment);changed();return rows
}
export async function associateAttachment(row:RawAttachmentRecord,target:AttachmentTarget|null,legacySource?:string){
  validateAttachment(row);scopeAllowed(row.record.company_id,true);requirePermission(row,'edit')
  if(row.source_resource&&legacySource||!row.source_resource&&(!legacySource||useAuthStore.getState().user?.role!=='admin'))throw Error('旧记录须由管理员明确选择来源，已有来源不能改写')
  const source=row.source_resource||legacySource!,relation={source_resource:source,entity_kind:target?.kind||null,entity_id:target?.id||null}
  requirePermission({source_resource:source,entity_kind:target?.kind||null},'edit')
  let saved:RawAttachmentRecord
  if(isTauri)saved=result(await attachmentOriginalApi.associate({expected:row,entity_kind:relation.entity_kind,entity_id:relation.entity_id,target_revision:target?.revision||null,legacy_source_resource:legacySource||null}))
  else{
    const guard=previewGuard(row.record.company_id,()=>{previewMutable(row);requirePermission(row,'edit');requirePermission(relation,'edit');if(target){const current=actualPreviewTarget(row.record.company_id,row.record.period,target.kind,target.id);if(!current.can_associate||current.revision!==target.revision)throw Error('所选单据已变化或已锁定，请重新选择')}})
    saved=(await previewAttachmentAction(row,'associate',currentActorName(),guard,relation)).row
  }
  validateAttachment(saved);if(saved.record.id!==row.record.id||saved.record.company_id!==row.record.company_id||saved.original_id!==row.original_id||saved.entity_id!==relation.entity_id||saved.entity_kind!==relation.entity_kind)throw Error('附件关联回执不一致，请刷新核对')
  changed();return saved
}
function checkReceipt(row:RawAttachmentRecord,r:AttachmentReceipt){if(r.file_name!==row.record.file_name||r.sha256!==row.original_sha256||r.byte_length!==row.original_size||r.mime_type!==row.original_mime)throw Error('附件原件回执与原登记不一致');return r}
function readGuard(row:RawAttachmentRecord,action:Action){return()=>{scopeAllowed(row.record.company_id);requirePermission(row,action)}}
export async function readAttachmentOriginal(row:RawAttachmentRecord){
  validateAttachment(row);readGuard(row,'view')()
  if(row.original_state!=='stored')throw Error('附件未保存原件或原件已删除')
  if(row.original_size!>MAX_ATTACHMENT_PREVIEW_BYTES)throw Error('超过25MiB的原件仅可核验和另存')
  let bytes:Uint8Array
  if(isTauri){
    const response=result(await attachmentOriginalApi.read(row.record.id,row.original_sha256!));checkReceipt(row,response.receipt)
    if(response.base64.length>Math.ceil(MAX_ATTACHMENT_PREVIEW_BYTES/3)*4)throw Error('附件返回原字节超出范围')
    bytes=Uint8Array.from(atob(response.base64),c=>c.charCodeAt(0));await verifiedAttachmentBytes(row,bytes)
  }else bytes=(await previewAttachmentAction(row,'read',currentActorName(),readGuard(row,'view'))).bytes
  readGuard(row,'view')();changed();return bytes
}
export async function verifyAttachmentOriginal(row:RawAttachmentRecord){
  validateAttachment(row);readGuard(row,'view')()
  if(isTauri)checkReceipt(row,result(await attachmentOriginalApi.verify(row.record.id,row.original_sha256!)))
  else await previewAttachmentAction(row,'verify',currentActorName(),readGuard(row,'view'))
  changed()
}
export async function downloadAttachmentOriginal(row:RawAttachmentRecord){
  validateAttachment(row);readGuard(row,'export')();if(row.original_state!=='stored')throw Error('附件没有可另存的原件')
  if(isTauri){
    const actor=actorStamp(),{save}=await import('@tauri-apps/plugin-dialog')
    const safe=row.record.file_name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'')||'attachment'
    const path=await save({title:'另存附件原件',defaultPath:safe});if(!path)return false
    if(actor!==actorStamp())throw Error('登录账户已变化，未保存附件副本')
    readGuard(row,'export')();checkReceipt(row,result(await attachmentOriginalApi.download(row.record.id,row.original_sha256!,path)))
  }else{
    const {bytes}=await previewAttachmentAction(row,'download',currentActorName(),readGuard(row,'export'))
    const url=URL.createObjectURL(new Blob([bytes],{type:row.original_mime!})),link=document.createElement('a')
    try{link.href=url;link.download=row.record.file_name;document.body.appendChild(link);link.click()}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}
  }
  changed();return true
}
export async function deleteAttachmentOriginal(row:RawAttachmentRecord){
  validateAttachment(row);scopeAllowed(row.record.company_id,true);requirePermission(row,'edit');requirePermission(row,'delete')
  const saved=isTauri?result(await attachmentOriginalApi.removeOriginal(row)):(await previewAttachmentAction(row,'delete',currentActorName(),previewGuard(row.record.company_id,()=>{previewMutable(row);requirePermission(row,'edit');requirePermission(row,'delete')}))).row
  validateAttachment(saved);if(saved.record.id!==row.record.id||saved.record.company_id!==row.record.company_id||saved.original_sha256!==row.original_sha256||saved.original_state!=='deleted')throw Error('附件删除回执不一致，请刷新核对，勿重复删除')
  changed();return saved
}
export async function copyAttachmentAssociations(scope:AttachmentScope,sourceId:string,targetId:string){
  scopeAllowed(scope.companyId,true);requirePermission({source_resource:'vouchers',entity_kind:null},'edit')
  let copied
  if(isTauri)copied=result(await attachmentOriginalApi.copyAssociations(scope.companyId,scope.period,sourceId,targetId))
  else{
    const stored=await readPreviewAttachments(scope.companyId),ids=new Set(stored.map((r:any)=>r.record.id)),all=[...stored,...legacyAttachmentRows(localStorage,scope.companyId).filter((r:any)=>!ids.has(r.record.id))]
    const sources=all.filter((r:any)=>r.record.period===scope.period&&(r.entity_kind==='voucher'&&r.entity_id===sourceId||!r.entity_kind&&r.record.related_document===sourceId))
    const source=actualPreviewTarget(scope.companyId,scope.period,'voucher',sourceId),target=actualPreviewTarget(scope.companyId,scope.period,'voucher',targetId)
    const guard=previewGuard(scope.companyId,()=>{requireAttachmentPeriod(localStorage,scope.companyId,scope.period);if(sourceId===targetId||!target.can_associate)throw Error('目标须为不同的开放账期草稿凭证');requirePermission({source_resource:'vouchers',entity_kind:null},'edit');for(const row of sources)requirePermission(row,'view');if(actualPreviewTarget(scope.companyId,scope.period,'voucher',sourceId).revision!==source.revision||actualPreviewTarget(scope.companyId,scope.period,'voucher',targetId).revision!==target.revision)throw Error('源凭证或目标凭证已变化')})
    copied=await copyPreviewAttachments(sources,{company_id:scope.companyId,source_id:sourceId,target_id:targetId},currentActorName(),guard)
  }
  if(copied.records.some((r:any)=>r.record.company_id!==scope.companyId||r.record.period!==scope.period||r.entity_kind!=='voucher'||r.entity_id!==targetId))throw Error('附件复制回执不一致，请进入已生成凭证核对')
  changed();return copied
}
export async function attachmentActivity(company:string){
  const rows=await attachmentRecords(company,null),ids=new Set(rows.map(r=>r.record.id))
  const activity=isTauri?await invoke<any[]>('get_operation_audit_logs',{companyId:company,moduleName:'附件中心'}):await readPreviewAttachmentActivity(company,[...ids])
  return activity.filter(r=>r.company_id===company&&ids.has(r.object_ref))
}
