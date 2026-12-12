export const authorizationTypes={tax:'税务',individual_tax:'个税',bank:'银行',industrial_commercial:'工商',invoice_pool:'票池'}
const states={pending:'待授权',configured:'已配置待验证',authorized:'已验证授权',expired:'已过期',disabled:'已停用'}
const text=v=>typeof v==='string'&&Boolean(v.trim())
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&v.slice(0,4)>='1900'&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v
export function authorizationState(row,today){return row.auth_status!=='disabled'&&row.expires_at&&row.expires_at.slice(0,10)<today?'已过期':states[row.auth_status]??'状态异常'}
export function authorizationNeedsReminder(row,today){if(!row.expires_at||!date(today)||!date(row.expires_at.slice(0,10)))return false;const end=new Date(today+'T00:00:00Z');end.setUTCDate(end.getUTCDate()+30);return row.expires_at.slice(0,10)<=end.toISOString().slice(0,10)}
export function authorizationAccountLabel(row){return !row.account_mask?'未登记账号':row.account_mask.includes('*')?row.account_mask:'历史账号未脱敏，已隐藏'}
export function authorizationAuditDetail(value){
  try{const record=JSON.parse(value);if(!record||!Object.hasOwn(record,'before')||!record.after?.id)throw Error('legacy');const safe=r=>r?Object.fromEntries(['id','company_id','adapter_type','adapter_code','region','auth_status','login_identity','capability_scope','last_checked_at','expires_at','risk_message','created_at','updated_at'].map(k=>[k,r[k]]).concat([['account_mask',authorizationAccountLabel(r)]])):null;return JSON.stringify({before:safe(record.before),after:safe(record.after)},null,2)}catch{return '历史日志没有可展示的脱敏变更记录'}
}
export function validateAgencyAuthorizations(rows,companies){
  if(!Array.isArray(rows)||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error('授权记录不是有效列表或标识重复')
  for(const r of rows){if(![r.id,r.company_id,r.adapter_code,r.created_at,r.updated_at].every(text)||!Object.hasOwn(authorizationTypes,r.adapter_type)||!Object.hasOwn(states,r.auth_status)||!companies.some(c=>c.id===r.company_id)||[r.region,r.account_mask,r.login_identity,r.capability_scope,r.risk_message,r.last_checked_at,r.expires_at].some(v=>v!==null&&typeof v!=='string')||r.expires_at!==null&&!date(r.expires_at.slice(0,10)))throw Error('授权记录归属、状态或日期无效')}
  return rows
}
export function authorizationInput(draft,original){
  const result={...draft};for(const key of ['company_id','adapter_type','adapter_code']){if(!text(result[key]))throw Error('请选择企业、授权类型并填写渠道编码');result[key]=result[key].trim()}
  if(!Object.hasOwn(authorizationTypes,result.adapter_type)||!Object.hasOwn(states,result.auth_status)||result.auth_status==='authorized')throw Error('外部验证状态只能由受控连接验证写入')
  if(original&&(original.company_id!==result.company_id||original.adapter_type!==result.adapter_type||original.adapter_code!==result.adapter_code||original.auth_status==='authorized'))throw Error('已保存的企业、类型、渠道或已验证记录不能直接改写')
  for(const key of ['region','account_mask','login_identity','capability_scope','expires_at','risk_message']){result[key]=String(result[key]??'').trim()||null;if(result[key]?.length>500||/[\u0000-\u001f\u007f]/.test(result[key]??''))throw Error('登记字段过长或包含控制字符')}
  if(result.account_mask&&(!result.account_mask.includes('*')||result.account_mask.length>128))throw Error('账号仅可填写脱敏掩码，如 ****1234')
  if(result.expires_at&&!date(result.expires_at))throw Error('到期日期无效')
  result.expected_original=original??null;result.last_checked_at=original?.last_checked_at??null
  return result
}
const definition=r=>r?JSON.stringify(['id','company_id','adapter_type','adapter_code','region','auth_status','account_mask','login_identity','capability_scope','last_checked_at','expires_at','risk_message','created_at','updated_at'].map(k=>r[k])):null
const previewKey='accounting-preview-agency-data-v1'
function registry(storage){
  if(!storage)throw Error('本机存储不可用，授权未保存')
  const before=storage.getItem(previewKey),data=before?JSON.parse(before):{}
  if(!data||Array.isArray(data)||typeof data!=='object'||data.authorizations!==undefined&&!Array.isArray(data.authorizations)||data.operationAuditLogs!==undefined&&!Array.isArray(data.operationAuditLogs))throw Error('本机授权台账损坏，未覆盖原资料')
  return{before,data}
}
export function readAuthorizationPreview(storage,companies){
  const {data}=registry(storage)
  return validateAgencyAuthorizations((data.authorizations??[]).filter(r=>companies.some(c=>c.id===r.company_id&&!c.is_deleted)).map(r=>({...r,company_name:companies.find(c=>c.id===r.company_id).name})),companies)
}
export function saveAuthorizationPreview(input,storage,companies,now,actor){
  const {before,data}=registry(storage),key=previewKey
  const rows=data.authorizations??[],old=rows.find(r=>r.company_id===input.company_id&&r.adapter_type===input.adapter_type&&r.adapter_code===input.adapter_code)
  if(definition(old)!==definition(input.expected_original))throw Error('授权原定义已变化或缺失，请重新读取后核对')
  const company=companies.find(c=>c.id===input.company_id&&c.is_active===1&&!c.is_deleted)
  if(!company)throw Error('企业不存在、已停用或已删除')
  if(input.last_checked_at!==(old?.last_checked_at??null))throw Error('验证时间只能由受控连接验证写入')
  const clean=authorizationInput(input,old??null)
  const record={id:old?.id??crypto.randomUUID(),company_id:clean.company_id,company_name:company.name??null,adapter_type:clean.adapter_type,adapter_code:clean.adapter_code,region:clean.region,auth_status:clean.auth_status,account_mask:clean.account_mask,login_identity:clean.login_identity,capability_scope:clean.capability_scope,last_checked_at:clean.last_checked_at,expires_at:clean.expires_at,risk_message:clean.risk_message,created_at:old?.created_at??now,updated_at:now}
  data.authorizations=old?rows.map(r=>r.id===old.id?record:r):[...rows,record]
  data.operationAuditLogs=[{id:crypto.randomUUID(),company_id:record.company_id,company_name:record.company_name,module_name:'接口授权',action:'维护接口授权元数据',object_ref:record.id,risk_level:'high',result:'success',detail:JSON.stringify({before:old?{...old,account_mask:old.account_mask?.includes('*')?old.account_mask:null}:null,after:record}),operator:actor,created_at:now},...(data.operationAuditLogs??[])]
  const next=JSON.stringify(data)
  try{storage.setItem(key,next);if(storage.getItem(key)!==next)throw Error('本机授权保存回读不一致')}catch(error){try{if(before===null)storage.removeItem(key);else storage.setItem(key,before)}catch{}throw error}
  return record
}
