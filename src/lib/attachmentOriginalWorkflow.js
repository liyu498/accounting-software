import {contentDigest,exportResources} from './exportArtifactWorkflow.js'

export const ATTACHMENT_DB='accounting-attachment-originals-v1'
export const MAX_ATTACHMENT_BYTES=100*1024*1024
export const MAX_ATTACHMENT_PREVIEW_BYTES=25*1024*1024
export const attachmentEntityResources={voucher:'vouchers',invoice:'invoices',bank_transaction:'bank',document:'vouchers',order:'inventory',tax_task:'tax',contract:'settings'}
export function attachmentMime(bytes){
  const prefix=(...v)=>v.every((b,i)=>bytes[i]===b)
  if(prefix(37,80,68,70,45))return 'application/pdf'
  if(prefix(137,80,78,71,13,10,26,10))return 'image/png'
  if(prefix(255,216,255))return 'image/jpeg'
  const text=new TextDecoder().decode(bytes.slice(0,12))
  if(/^GIF8[79]a/.test(text))return 'image/gif'
  if(text.startsWith('RIFF')&&text.slice(8,12)==='WEBP')return 'image/webp'
  return 'application/octet-stream'
}
export async function prepareAttachmentFiles(files){
  if(!Array.isArray(files)||!files.length||files.length>20)throw Error('每批请选择1至20份附件原件')
  if(files.reduce((n,f)=>n+f.size,0)>MAX_ATTACHMENT_BYTES)throw Error('每批附件合计不能超过100MiB')
  const result=[]
  for(const file of files){
    if(!(file instanceof Blob)||!file.size||file.size>MAX_ATTACHMENT_BYTES||typeof file.name!=='string'||!file.name.trim()||[...file.name].length>240||/[\x00-\x1f\x7f/\\]/.test(file.name))throw Error('附件文件名或大小无效')
    const bytes=new Uint8Array(await file.arrayBuffer())
    if(bytes.length!==file.size)throw Error('附件实际长度与文件登记不一致')
    result.push({file_name:file.name,bytes,sha256:await contentDigest(bytes),mime_type:attachmentMime(bytes)})
  }
  return result
}
export function validateAttachment(row){
  const r=row?.record
  if(!r||r.record_kind!=='attachment'||!['id','company_id','period','file_name','checksum'].every(k=>typeof r[k]==='string'&&r[k])||!Number.isSafeInteger(r.file_size)||r.file_size<=0||r.file_size>MAX_ATTACHMENT_BYTES||!['stored','missing','deleted'].includes(row.original_state))throw Error('附件登记字段损坏')
  if(row.source_resource!=null&&!exportResources.includes(row.source_resource))throw Error('附件来源权限登记无效')
  if((row.entity_kind!=null)!==(row.entity_id!=null)||row.entity_kind!=null&&(!attachmentEntityResources[row.entity_kind]||r.related_document!==row.entity_id))throw Error('附件实体关联登记不一致')
  if(row.original_state!=='missing'&&(!row.original_id||!row.source_resource||!/^[0-9a-f]{64}$/.test(row.original_sha256)||row.original_size!==r.file_size||row.original_sha256!==r.checksum||typeof row.original_mime!=='string'||!row.original_mime))throw Error('附件原件摘要、长度或类型无效')
  if((row.original_state==='deleted')!==Boolean(row.original_deleted_at)||(row.original_deleted_at!=null)!==(row.original_deleted_by!=null))throw Error('附件删除登记无效')
  return row
}
export const sameAttachment=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
export const equalAttachmentBytes=(a,b)=>a instanceof Uint8Array&&b instanceof Uint8Array&&a.length===b.length&&a.every((v,i)=>v===b[i])
export async function verifiedAttachmentBytes(row,content){
  validateAttachment(row)
  if(row.original_state!=='stored')throw Error('未保存原件或原件已删除，不能据元数据重造文件')
  const bytes=content instanceof Uint8Array?content:content instanceof ArrayBuffer?new Uint8Array(content):null
  if(!bytes||bytes.length!==row.original_size)throw Error('附件原件缺失或长度不一致')
  if(await contentDigest(bytes)!==row.original_sha256||attachmentMime(bytes)!==row.original_mime)throw Error('附件原件SHA-256或内容类型校验失败')
  return bytes
}
const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error||Error('附件存储请求失败'))})
async function transact(mode,work){
  if(!globalThis.indexedDB)throw Error('当前环境无法保存附件原件')
  const db=await new Promise((resolve,reject)=>{
    const r=indexedDB.open(ATTACHMENT_DB,1)
    r.onupgradeneeded=()=>{for(const name of ['records','contents','activity'])if(!r.result.objectStoreNames.contains(name)){const s=r.result.createObjectStore(name,{keyPath:'id'});s.createIndex('company_id','company_id')}}
    r.onerror=()=>reject(r.error||Error('附件存储打开失败'));r.onblocked=()=>reject(Error('附件存储被旧窗口占用，请关闭旧窗口后重试'))
    r.onsuccess=()=>{r.result.onversionchange=()=>r.result.close();resolve(r.result)}
  })
  try{
    const tx=db.transaction(['records','contents','activity'],mode),done=new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error||Error('附件事务已回滚'));tx.onerror=()=>{}})
    void done.catch(()=>{})
    try{const result=await work(tx);await done;return result}catch(error){try{tx.abort()}catch{}await done.catch(()=>{});throw error}
  }finally{db.close()}
}
const stored=r=>({...r,id:r.record.id,company_id:r.record.company_id})
function raw(r){if(!r)return null;const {id,company_id,...value}=r;return validateAttachment(value)}
function event(row,action,actor,detail={}){
  if(typeof actor!=='string'||!actor.trim())throw Error('缺少实际附件操作人')
  return {id:crypto.randomUUID(),company_id:row.record.company_id,module_name:'附件中心',action,object_ref:row.record.id,risk_level:'medium',result:'success',operator:actor,created_at:new Date().toISOString(),detail:JSON.stringify({sha256:row.original_sha256,file_name:row.record.file_name,...detail})}
}
async function commitRecord(tx,row,action,actor,detail){
  await request(tx.objectStore('records').put(stored(row)))
  await request(tx.objectStore('activity').add(event(row,action,actor,detail)))
  const actual=raw(await request(tx.objectStore('records').get(row.record.id)))
  if(!sameAttachment(actual,row))throw Error('附件登记回读不一致，已回滚')
  return actual
}
export async function readPreviewAttachments(company){
  return transact('readonly',async tx=>{
    const rows=(await request(tx.objectStore('records').index('company_id').getAll(company))).map(raw)
    if(rows.some(r=>r.record.company_id!==company))throw Error('附件账套范围损坏')
    return rows
  })
}
export async function registerPreviewAttachments(prepared,scope,actor,guard){
  for(const file of prepared)await verifiedAttachmentBytes(makeRecord(file,scope,actor,'check','check',new Date().toISOString()),file.bytes)
  return transact('readwrite',async tx=>{
    guard('create')
    const records=tx.objectStore('records'),contents=tx.objectStore('contents'),now=new Date().toISOString()
    const previous=(await request(records.index('company_id').getAll(scope.company_id))).map(raw),result=[]
    for(const file of prepared){
      const id=JSON.stringify([scope.company_id,file.sha256])
      if([...previous,...result].some(r=>r.record.period===scope.period&&r.record.file_name===file.file_name&&r.original_id===id&&r.source_resource===scope.source_resource&&r.entity_kind===(scope.entity_kind||null)&&r.entity_id===(scope.entity_id||null)&&r.original_state==='stored'))throw Error('该原件已登记，请勿重复上传')
      const old=await request(contents.get(id))
      if(old&&(old.company_id!==scope.company_id||old.sha256!==file.sha256||old.byte_length!==file.bytes.length||old.mime_type!==file.mime_type||old.bytes&&!equalAttachmentBytes(new Uint8Array(old.bytes),file.bytes)))throw Error('同摘要的原件登记或内容不一致')
      const content=old?{...old,bytes:file.bytes.slice().buffer}:{id,company_id:scope.company_id,sha256:file.sha256,byte_length:file.bytes.length,mime_type:file.mime_type,bytes:file.bytes.slice().buffer,stored_by:actor,stored_at:now}
      await request(contents.put(content))
      const row=makeRecord(file,scope,actor,crypto.randomUUID(),id,now)
      row.original_stored_by=content.stored_by;row.original_stored_at=content.stored_at
      result.push(await commitRecord(tx,row,'归档附件原件',actor))
      const actual=await request(contents.get(id))
      if(!actual||!equalAttachmentBytes(new Uint8Array(actual.bytes),file.bytes))throw Error('附件原字节回读不一致')
    }
    guard('create');return result
  })
}
function makeRecord(file,scope,actor,id,contentId,now){
  return validateAttachment({record:{id,record_kind:'attachment',company_id:scope.company_id,period:scope.period,module_name:scope.source_resource,operation:'归档附件原件',file_name:file.file_name,file_size:file.bytes.length,file_format:file.file_name.includes('.')?file.file_name.split('.').pop().toUpperCase():'未知格式',checksum:file.sha256,status:scope.entity_id?'已关联':'待确认',row_count:null,column_preview:null,preview_rows:null,validation_note:null,written_row_count:null,failed_row_count:null,failure_rows:null,related_document:scope.entity_id||null,operator:actor,created_at:now,updated_at:now},source_resource:scope.source_resource,entity_kind:scope.entity_kind||null,entity_id:scope.entity_id||null,original_id:contentId,original_sha256:file.sha256,original_size:file.bytes.length,original_mime:file.mime_type,original_stored_by:actor,original_stored_at:now,original_deleted_at:null,original_deleted_by:null,original_state:'stored'})
}
export async function previewAttachmentAction(expected,action,actor,guard,association){
  validateAttachment(expected)
  const snapshot=await transact('readonly',async tx=>({row:raw(await request(tx.objectStore('records').get(expected.record.id))),content:expected.original_id?await request(tx.objectStore('contents').get(expected.original_id)):null}))
  const row=snapshot.row||expected
  if(!sameAttachment(row,expected)||!snapshot.row&&expected.original_state!=='missing')throw Error('附件原定义已变化，请刷新核对')
  guard(action)
  if(['read','verify','download'].includes(action))await verifiedAttachmentBytes(row,snapshot.content?.bytes)
  if(snapshot.content&&snapshot.content.company_id!==row.record.company_id)throw Error('附件原件账套不一致')
  return transact('readwrite',async tx=>{
    const records=tx.objectStore('records'),contents=tx.objectStore('contents')
    const actual=raw(await request(records.get(row.record.id))),content=row.original_id?await request(contents.get(row.original_id)):null
    if(!sameAttachment(actual,snapshot.row)||JSON.stringify(content&&{...content,bytes:null})!==JSON.stringify(snapshot.content&&{...snapshot.content,bytes:null})||Boolean(content?.bytes)!==Boolean(snapshot.content?.bytes)||content?.bytes&&!equalAttachmentBytes(new Uint8Array(content.bytes),new Uint8Array(snapshot.content.bytes)))throw Error('附件在核验期间已变化，请刷新重试')
    guard(action)
    let wanted=structuredClone(row)
    const now=new Date().toISOString()
    if(action==='delete'){
      if(row.original_state!=='stored')throw Error('当前附件没有可删除的原件')
      wanted.original_state='deleted';wanted.original_deleted_at=now;wanted.original_deleted_by=actor;wanted.record.updated_at=now;wanted.record.operator=actor
      const others=(await request(records.index('company_id').getAll(row.record.company_id))).map(raw)
      if(!others.some(r=>r.record.id!==row.record.id&&r.original_id===row.original_id&&r.original_state==='stored'))await request(contents.put({...content,bytes:null}))
    }else if(action==='associate'){
      wanted.source_resource=association.source_resource;wanted.entity_kind=association.entity_kind;wanted.entity_id=association.entity_id
      wanted.record.related_document=association.entity_id;wanted.record.status=association.entity_id?'已关联':'待确认';wanted.record.operator=actor;wanted.record.updated_at=now
      validateAttachment(wanted)
      if(sameAttachment(wanted,row))throw Error('附件关联未改变')
    }else if(!['read','verify','download'].includes(action))throw Error('不支持的附件操作')
    await commitRecord(tx,wanted,{read:'读取附件原件',verify:'核验附件原件',download:'发起附件原件下载',delete:'删除本条附件原件',associate:'变更附件实体关联'}[action],actor)
    guard(action)
    return {row:wanted,bytes:['read','verify','download'].includes(action)?new Uint8Array(content.bytes):null}
  })
}
export async function copyPreviewAttachments(sources,scope,actor,guard){
  const snapshots=[]
  for(const row of sources){
    const snapshot=await transact('readonly',async tx=>({row:raw(await request(tx.objectStore('records').get(row.record.id))),content:row.original_id?await request(tx.objectStore('contents').get(row.original_id)):null}))
    if(snapshot.row&&!sameAttachment(snapshot.row,row)||!snapshot.row&&row.original_state!=='missing')throw Error('源附件已变化')
    if(row.original_state==='stored')await verifiedAttachmentBytes(row,snapshot.content?.bytes)
    snapshots.push(snapshot)
  }
  return transact('readwrite',async tx=>{
    guard();const records=tx.objectStore('records'),now=new Date().toISOString(),result=[];let copied_count=0
    const previous=(await request(records.index('company_id').getAll(scope.company_id))).map(raw)
    for(let i=0;i<sources.length;i++){
      const row=sources[i],current=raw(await request(records.get(row.record.id))),content=row.original_id?await request(tx.objectStore('contents').get(row.original_id)):null,snapshot=snapshots[i]
      if(!sameAttachment(current,snapshot.row)||JSON.stringify(content&&{...content,bytes:null})!==JSON.stringify(snapshot.content&&{...snapshot.content,bytes:null})||Boolean(content?.bytes)!==Boolean(snapshot.content?.bytes)||content?.bytes&&!equalAttachmentBytes(new Uint8Array(content.bytes),new Uint8Array(snapshot.content.bytes)))throw Error('源附件在复制期间发生变化')
      const old=[...previous,...result].find(r=>r.entity_kind==='voucher'&&r.entity_id===scope.target_id&&r.record.file_name===row.record.file_name&&r.record.checksum===row.record.checksum&&r.original_id===row.original_id&&r.original_deleted_at===row.original_deleted_at&&r.source_resource===row.source_resource)
      if(old){result.push(old);continue}
      const wanted={...row,record:{...row.record,id:crypto.randomUUID(),operation:'复制凭证附件关联',status:'已关联',related_document:scope.target_id,operator:actor,created_at:now,updated_at:now},entity_kind:'voucher',entity_id:scope.target_id}
      result.push(await commitRecord(tx,wanted,'复制凭证附件关联',actor,{source_record_id:row.record.id,source_voucher_id:scope.source_id,target_voucher_id:scope.target_id}));copied_count++
    }
    guard();return {records:result,copied_count,existing_count:result.length-copied_count}
  })
}
export async function readPreviewAttachmentActivity(company,ids){
  const allowed=new Set(ids)
  return transact('readonly',async tx=>{
    const rows=await request(tx.objectStore('activity').index('company_id').getAll(company))
    if(rows.some(r=>r.company_id!==company||!r.id||!r.action||!r.operator||!r.created_at))throw Error('附件实际日志损坏')
    return rows.filter(r=>allowed.has(r.object_ref)).sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.id.localeCompare(a.id))
  })
}
