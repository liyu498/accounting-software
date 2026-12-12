export const EXPORT_ARCHIVE_DB='accounting-export-archives-v1'
export const MAX_EXPORT_BYTES=25*1024*1024
export const exportResources=['vouchers','invoices','tax','reports','ledger','payroll','bank','inventory','settings']
const definitionKeys=['id','scopeKind','companyId','fileName','moduleName','format','scope','hash','operator','createdAt','status','templateKind','rowCount','sourceResource','artifactSha256','artifactSize','artifactState','artifactDeletedAt']

export function exportScopeKey(kind,companyId){
  if(kind==='agency'&&companyId===null)return 'agency'
  if(kind==='account'&&typeof companyId==='string'&&companyId.trim())return 'account:'+companyId
  throw Error('导出范围与账套不一致')
}
export function originalStateLabel(job){return {stored:'原件已归档',deleted:'原件已删除',missing:'未保存原件',print:'打印预览，无文件'}[job.artifactState]||'原件状态无效'}
export function validateExportJob(job){
  if(!job||typeof job!=='object')throw Error('导出记录不是有效文档')
  exportScopeKey(job.scopeKind,job.companyId)
  if(!['id','fileName','moduleName','format','scope','hash','operator','createdAt','templateKind'].every(k=>typeof job[k]==='string'&&job[k].trim())||!Number.isSafeInteger(job.rowCount)||job.rowCount<0||!['已完成','待确认','异常'].includes(job.status))throw Error('导出记录字段缺失或无效')
  if(!['stored','deleted','missing','print'].includes(job.artifactState))throw Error('原件状态无效')
  if(job.sourceResource!=null&&!exportResources.includes(job.sourceResource))throw Error('导出来源权限类型无效')
  if(['stored','deleted'].includes(job.artifactState)&&(!/^[0-9a-f]{64}$/.test(job.artifactSha256)||!Number.isSafeInteger(job.artifactSize)||job.artifactSize<=0||job.artifactSize>MAX_EXPORT_BYTES||!exportResources.includes(job.sourceResource)||!['Excel','PDF'].includes(job.format)))throw Error('原件摘要、长度或来源无效')
  if(job.artifactState==='deleted'&&!(typeof job.artifactDeletedAt==='string'&&job.artifactDeletedAt))throw Error('原件删除时间缺失')
  if(job.artifactState==='stored'&&job.artifactDeletedAt!=null)throw Error('归档原件状态冲突')
  return job
}
function contentBytes(value){
  if(value instanceof ArrayBuffer)return new Uint8Array(value)
  if(value instanceof Uint8Array)return value
  throw Error('归档原件缺失或字节类型无效')
}
export async function contentDigest(bytes){
  if(!globalThis.crypto?.subtle)throw Error('当前环境无法执行SHA-256内容校验')
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('')
}
export async function prepareExportArtifact(blob,fileName,format){
  if(!(blob instanceof Blob)||blob.size===0)throw Error('导出原件不能为空')
  if(blob.size>MAX_EXPORT_BYTES)throw Error('单份导出原件不能超过25MiB')
  const bytes=new Uint8Array(await blob.arrayBuffer())
  const header=new TextDecoder().decode(bytes.slice(0,5))
  if(!((format==='PDF'&&/\.pdf$/i.test(fileName)&&header==='%PDF-')||(format==='Excel'&&/\.xlsx$/i.test(fileName)&&bytes[0]===80&&bytes[1]===75&&bytes[2]===3&&bytes[3]===4)))throw Error('导出原件格式与文件名不一致')
  return {bytes,sha256:await contentDigest(bytes)}
}
export function sameExportDefinition(a,b){return definitionKeys.every(k=>(a[k]??null)===(b[k]??null))}
export async function checkOriginal(expected,actual,value){
  validateExportJob(expected);validateExportJob(actual)
  if(!sameExportDefinition(expected,actual))throw Error('导出原定义已变化，请刷新后核对')
  if(actual.artifactState!=='stored')throw Error(actual.artifactState==='deleted'?'归档原件已删除':actual.artifactState==='print'?'打印预览不生成文件':'该记录没有保存原件，不能重建历史文件')
  const bytes=contentBytes(value)
  if(bytes.length!==actual.artifactSize)throw Error('归档原件长度不一致，已阻止下载')
  if(await contentDigest(bytes)!==actual.artifactSha256)throw Error('归档原件SHA-256内容校验失败，已阻止下载')
  return bytes
}
export function base64Bytes(bytes){
  let result=''
  for(let i=0;i<bytes.length;i+=16384)result+=String.fromCharCode(...bytes.subarray(i,i+16384))
  return btoa(result)
}
export function downloadOriginalBytes(bytes,fileName,format){
  const blob=new Blob([bytes],{type:format==='PDF'?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})
  const url=URL.createObjectURL(blob),link=document.createElement('a')
  try{link.href=url;link.download=fileName;document.body.appendChild(link);link.click()}
  finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}
}
const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error||Error('归档存储请求失败'))})
async function open(){
  if(!globalThis.indexedDB)throw Error('当前浏览器无法保存原件归档')
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open(EXPORT_ARCHIVE_DB,1)
    r.onupgradeneeded=()=>{
      const db=r.result
      for(const name of ['jobs','artifacts','activity']){
        if(!db.objectStoreNames.contains(name)){
          const store=db.createObjectStore(name,{keyPath:'id'})
          if(name!=='artifacts')store.createIndex('scopeKey','scopeKey')
        }
      }
    }
    r.onerror=()=>reject(r.error||Error('原件归档打开失败'))
    r.onblocked=()=>reject(Error('原件归档被其他窗口占用，请关闭旧窗口后重试'))
    r.onsuccess=()=>{r.result.onversionchange=()=>r.result.close();resolve(r.result)}
  })
}
async function transact(stores,mode,work){
  const db=await open()
  try{
    const tx=db.transaction(stores,mode)
    const done=new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error||Error('原件归档事务已回滚'));tx.onerror=()=>{}})
    // Observe an early abort immediately, while still propagating it to the caller.
    void done.catch(()=>{})
    try{const result=await work(tx);await done;return result}
    catch(error){try{tx.abort()}catch{}await done.catch(()=>{});throw error}
  }finally{db.close()}
}
function audit(job,action,actor){
  if(typeof actor!=='string'||!actor.trim())throw Error('缺少实际操作人')
  return {id:crypto.randomUUID(),scopeKey:exportScopeKey(job.scopeKind,job.companyId),company_id:job.companyId,module_name:'下载中心',action,object_ref:job.id,risk_level:'normal',result:'success',detail:JSON.stringify({file_name:job.fileName,sha256:job.artifactSha256??null,byte_length:job.artifactSize??null}),operator:actor,created_at:new Date().toISOString()}
}
export async function savePreviewExport(job,artifact,authorize=()=>{}){
  validateExportJob(job)
  const value={...job,scopeKey:exportScopeKey(job.scopeKind,job.companyId)}
  const bytes=artifact?new Uint8Array(artifact.bytes):null
  if(bytes)await checkOriginal(job,job,bytes)
  else if(job.artifactState!=='print')throw Error('文件导出必须同时保存原件')
  return transact(['jobs','artifacts','activity'],'readwrite',async tx=>{
    authorize(job)
    const jobs=tx.objectStore('jobs'),files=tx.objectStore('artifacts')
    await request(jobs.add(value))
    if(bytes)await request(files.add({id:job.id,bytes:bytes.buffer}))
    await request(tx.objectStore('activity').add(audit(job,'登记导出任务',job.operator)))
    const actual=await request(jobs.get(job.id))
    if(!actual||!sameExportDefinition(actual,job))throw Error('归档任务回读不一致')
    if(bytes){const saved=await request(files.get(job.id));if(!saved||!equalBytes(bytes,contentBytes(saved.bytes)))throw Error('归档原件回读不一致')}
    return actual
  })
}
export async function readPreviewExportJobs(scopeKind,companyId){
  const key=exportScopeKey(scopeKind,companyId)
  return transact(['jobs'],'readonly',async tx=>{
    const rows=await request(tx.objectStore('jobs').index('scopeKey').getAll(key))
    const seen=new Set()
    for(const row of rows){validateExportJob(row);if(row.scopeKey!==key||seen.has(row.id))throw Error('原件归档范围或标识重复');seen.add(row.id)}
    return rows
  })
}
function equalBytes(a,b){return a.length===b.length&&a.every((v,i)=>v===b[i])}
export async function previewArtifactAction(expected,action,actor,authorize){
  if(!['verify','download','delete'].includes(action))throw Error('原件操作类型无效')
  const snapshot=await transact(['jobs','artifacts'],'readonly',async tx=>({job:await request(tx.objectStore('jobs').get(expected.id)),file:await request(tx.objectStore('artifacts').get(expected.id))}))
  if(!snapshot.job)throw Error('原件记录不存在；旧任务不能重建文件')
  validateExportJob(snapshot.job)
  if(!sameExportDefinition(expected,snapshot.job)||snapshot.job.artifactState!=='stored')throw Error('原定义或归档状态已变化，请刷新后核对')
  authorize(snapshot.job,action)
  const bytes=snapshot.file?new Uint8Array(contentBytes(snapshot.file.bytes)):null
  if(action!=='delete')await checkOriginal(expected,snapshot.job,bytes)
  return transact(['jobs','artifacts','activity'],'readwrite',async tx=>{
    const jobs=tx.objectStore('jobs'),files=tx.objectStore('artifacts')
    const actual=await request(jobs.get(expected.id)),file=await request(files.get(expected.id))
    if(!actual||!sameExportDefinition(expected,actual)||Boolean(file)!==Boolean(snapshot.file)||(file&&!equalBytes(contentBytes(file.bytes),bytes)))throw Error('原件在核验期间发生变化，请重新读取')
    authorize(actual,action)
    let wanted=actual
    if(action==='delete'){
      wanted={...actual,artifactState:'deleted',artifactDeletedAt:new Date().toISOString(),expireAt:'归档原件已删除'}
      await request(files.delete(actual.id));await request(jobs.put(wanted))
    }
    await request(tx.objectStore('activity').add(audit(actual,{verify:'核验导出原件',download:'保存原件副本',delete:'删除归档原件'}[action],actor)))
    const after=await request(jobs.get(expected.id)),afterFile=await request(files.get(expected.id))
    if(!after||!sameExportDefinition(wanted,after)||(action==='delete'?Boolean(afterFile):!afterFile||!equalBytes(bytes,contentBytes(afterFile.bytes))))throw Error('原件操作回读不一致，已回滚')
    return {job:after,bytes:action==='delete'?null:bytes}
  })
}
export async function readPreviewExportActivity(scopeKind,companyId,allowedIds,recentOnly=true){
  const key=exportScopeKey(scopeKind,companyId),ids=new Set(allowedIds)
  return transact(['activity'],'readonly',async tx=>{
    const rows=await request(tx.objectStore('activity').index('scopeKey').getAll(key))
    if(rows.some(r=>r.scopeKey!==key||!['id','action','object_ref','operator','created_at','detail'].every(k=>typeof r[k]==='string')))throw Error('原件操作日志读取无效')
    const visible=rows.filter(r=>ids.has(r.object_ref)).sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.id.localeCompare(a.id))
    return recentOnly?visible.slice(0,100):visible
  })
}
