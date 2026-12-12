const text=value=>typeof value==='string'&&Boolean(value.trim())
export const previewAuditKey='accounting-preview-agency-data-v1'
export function readPreviewAuditDocument(storage){
  if(!storage)throw Error('本机审计存储不可用')
  const raw=storage.getItem(previewAuditKey),document=raw?JSON.parse(raw):{}
  if(!document||typeof document!=='object'||Array.isArray(document)||document.operationAuditLogs!==undefined&&!Array.isArray(document.operationAuditLogs))throw Error('本机审计存储格式损坏')
  return document
}
export function appendPreviewAudit(storage,record){
  if(!record||!['id','module_name','action','operator','created_at'].every(k=>text(record[k])))throw Error('审计记录缺少实际操作字段')
  const before=storage?.getItem(previewAuditKey),document=readPreviewAuditDocument(storage)
  if(document.operationAuditLogs?.some(r=>r?.id===record.id))throw Error('审计事件标识重复')
  const encoded=JSON.stringify({...document,operationAuditLogs:[record,...(document.operationAuditLogs??[])]})
  try{
    storage.setItem(previewAuditKey,encoded)
    if(storage.getItem(previewAuditKey)!==encoded)throw Error('审计存储回读不一致')
  }catch(error){
    try{if(storage.getItem(previewAuditKey)!==before){if(before==null)storage.removeItem(previewAuditKey);else storage.setItem(previewAuditKey,before)}if(storage.getItem(previewAuditKey)!==before)throw Error('审计原资料恢复失败')}
    catch(recovery){throw Error('审计日志保存失败，原资料恢复未确认：'+String(recovery))}
    throw Error('审计日志保存失败：'+String(error))
  }
  return record
}
const resultValues={success:'success',completed:'success','已完成':'success',failed:'failed',error:'failed',rejected:'failed','失败':'failed',pending:'pending',review:'pending','待审批':'pending','待确认':'pending'}
const riskValues={normal:'normal',low:'normal','普通':'normal',medium:'medium','中':'medium',high:'high','高':'high',critical:'critical','严重':'critical'}
const known=(values,value)=>{const key=typeof value==='string'?value.toLowerCase():'';return Object.hasOwn(values,key)?values[key]:'unknown'}
export const auditResult=value=>known(resultValues,value)
export const auditRisk=value=>known(riskValues,value)
export function auditActor(value){return text(value)?value:'操作人未记录'}
export function auditTimestamp(value){
  if(typeof value!=='string')return NaN
  if(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value))return Date.parse(value.replace(' ','T')+'Z')
  if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return Date.parse(value)
  return NaN
}
export function auditTimeLabel(value){const time=auditTimestamp(value);return Number.isFinite(time)?new Date(time).toLocaleString('zh-CN',{hour12:false}):'时间未核清'+(value?' · '+value:'')}
export function validateAuditRows(rows,companyId){
  if(!text(companyId)||!Array.isArray(rows))throw Error('审计范围或列表无效')
  const ids=new Set()
  for(const row of rows){
    if(!row||row.companyId!==companyId)throw Error('审计记录不属于当前账套')
    if(!['id','moduleName','action'].every(k=>text(row[k]))||typeof row.createdAt!=='string'||['operator','detail','objectRef','companyName','riskLevel','result'].some(k=>row[k]!=null&&typeof row[k]!=='string'))throw Error('审计记录字段无效')
    if(ids.has(row.id))throw Error('审计事件标识重复')
    ids.add(row.id)
  }
  return rows
}
const sensitive=key=>/password|passwd|pwd|token|secret|cookie|credential|authorization|apikey|accesskey|privatekey|密码|密钥|验证码/.test(key.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,''))
function redactText(value){return value.replace(/\bBearer\s+\S+/gi,'Bearer [已隐藏]').replace(/((?:password|token|secret|api[_-]?key|cookie|密码|密钥|验证码)\s*[:=：]\s*)("[^"]*"|'[^']*'|[^\s,;，；]+)/gi,'$1[已隐藏]')}
export function auditDetail(value,moduleName=''){
  if(!text(value))return '未记录操作依据'
  try{
    const parsed=JSON.parse(value)
    const clean=(item,depth=0)=>{
      if(depth>30)return '[层级过深，未展开]'
      if(Array.isArray(item))return item.map(v=>clean(v,depth+1))
      if(item&&typeof item==='object')return Object.fromEntries(Object.entries(item).map(([k,v])=>[k,sensitive(k)?'[已隐藏]':/^(?:bank_account|account_mask|id_number|identity_number)$/i.test(k)&&typeof v==='string'&&!v.includes('*')?'[未脱敏值已隐藏]':clean(v,depth+1)]))
      return typeof item==='string'?redactText(item):item
    }
    return JSON.stringify(clean(parsed),null,2)
  }catch{
    if(/授权|连接|凭据|用户|安全|账号/.test(moduleName))return '历史非结构化说明未展开，避免显示未脱敏凭据。'
    return redactText(value)
  }
}
export function filterAuditRows(rows,{query='',moduleName='',result='',risk='',from='',to=''}={}){
  const term=query.trim().toLowerCase()
  return rows.filter(row=>{
    if(moduleName&&row.moduleName!==moduleName||result&&auditResult(row.result)!==result||risk&&auditRisk(row.riskLevel)!==risk)return false
    if(from||to){const time=auditTimestamp(row.createdAt);if(!Number.isFinite(time))return false;const d=new Date(time),day=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');if(from&&day<from||to&&day>to)return false}
    return !term||[row.id,row.createdAt,auditActor(row.operator),row.moduleName,row.action,row.objectRef,row.companyName,auditDetail(row.detail,row.moduleName)].join(' ').toLowerCase().includes(term)
  }).slice().sort((a,b)=>{const x=auditTimestamp(a.createdAt),y=auditTimestamp(b.createdAt);return(Number.isFinite(y)?y:-Infinity)-(Number.isFinite(x)?x:-Infinity)||b.id.localeCompare(a.id)})
}
