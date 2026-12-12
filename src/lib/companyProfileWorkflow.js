import { isValidChinaRegion, isValidEnableYear } from './companyReferenceData.js'
export const companyProfileStorageKey='accounting-preview-companies-v1'
export const companyProfileFields=['code','name','tax_id','tax_type','industry','accounting_system','province','city','district','enterprise_type','service_start','service_end','enable_year','enable_month','contact','phone','email','address']
export const companyPolicyFields=['accounting_system','enable_year','enable_month']
const stringFields=companyProfileFields.filter(key=>!['code','name','enable_year','enable_month'].includes(key))
const text=value=>typeof value==='string'&&Boolean(value.trim())
const same=(left,right)=>JSON.stringify(left??null)===JSON.stringify(right??null)
export function validateCompanyProfileContext(context,companyId){
  const row=context?.company
  if(!row||row.id!==companyId)throw new Error('企业资料不属于当前账套')
  if(row.is_deleted===1)throw new Error('当前账套已删除，不能读取当前主体资料')
  if(!text(row.code)||!text(row.name)||stringFields.some(key=>row[key]!=null&&typeof row[key]!=='string')||['enable_year','enable_month'].some(key=>row[key]!=null&&!Number.isSafeInteger(row[key]))||![0,1].includes(row.is_active)||![0,1].includes(row.is_deleted)||!['created_at','updated_at'].every(key=>typeof row[key]==='string')||typeof context.policy_locked!=='boolean')throw new Error('企业资料字段或初始化口径无效')
  return context
}
export function companyProfileDraft(company){return Object.fromEntries(companyProfileFields.map(key=>[key,company[key]==null?'':String(company[key])]))}
export function assertCompanyProfileCurrent(original,current){
  if(!original||!current||Object.keys(original).some(key=>!same(original[key],current[key])))throw new Error('企业资料原定义已发生变化或缺失，请刷新后重新核对')
}
function date(value){const parsed=new Date(value+'T00:00:00Z');if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==value)throw new Error('服务日期无效')}
export function validateCompanyProfileChanges(original,input,locked){
  if(!text(input.code)||!text(input.name)||input.code.length>64||input.name.length>200)throw new Error('企业编码和名称不能为空或超长')
  for(const key of stringFields)if(input[key]!=null&&typeof input[key]!=='string'||typeof input[key]==='string'&&input[key].length>(key==='address'?4000:400))throw new Error('企业登记字段无效或超长')
  if(locked&&companyPolicyFields.some(key=>!same(input[key],original[key])))throw new Error('账套已初始化，不能直接修改或清空会计口径及启用期；会计准则迁移仍须专门处理')
  if(!same(input.accounting_system,original.accounting_system)&&input.accounting_system!=null&&!['small_enterprise','enterprise','non_profit','cooperative'].includes(input.accounting_system))throw new Error('会计制度无效')
  if(!same(input.tax_type,original.tax_type)&&input.tax_type!=null&&!['general','small'].includes(input.tax_type))throw new Error('纳税人类型登记无效')
  if(['enable_year','enable_month'].some(key=>!same(input[key],original[key]))&&!(input.enable_year===null&&input.enable_month===null)&&(!isValidEnableYear(input.enable_year)||!Number.isInteger(input.enable_month)||input.enable_month<1||input.enable_month>12))throw new Error('启用年份和月份须完整有效')
  if(['province','city','district'].some(key=>!same(input[key],original[key]))){const region={province:input.province||'',city:input.city||'',district:input.district||''};if(Object.values(region).some(Boolean)&&!isValidChinaRegion(region))throw new Error('省市区登记组合无效')}
  if(['service_start','service_end'].some(key=>!same(input[key],original[key]))){for(const key of ['service_start','service_end'])if(input[key])date(input[key]);if(input.service_start&&input.service_end&&input.service_start>input.service_end)throw new Error('服务结束日期不能早于开始日期')}
  return input
}
export function completeCompanyProfileInput(original,partial){
  return {...Object.fromEntries(companyProfileFields.map(key=>[key,partial[key]===undefined?original[key]??null:partial[key]])),expected_company:original}
}
export function companyProfileInput(context,draft){
  const original=context.company,prior=companyProfileDraft(original),input={}
  for(const key of companyProfileFields){
    const value=draft[key]
    if(typeof value!=='string')throw new Error('企业编辑字段无效')
    input[key]=value===prior[key]?original[key]??null:key==='enable_year'||key==='enable_month'?value.trim()===''?null:Number(value):value.trim()||null
  }
  input.code=draft.code.trim();input.name=draft.name.trim()
  validateCompanyProfileChanges(original,input,context.policy_locked)
  return {...input,expected_company:original}
}
function storedArray(storage,key){
  if(!storage)throw new Error('浏览器企业资料存储不可用')
  let value
  try{value=JSON.parse(storage.getItem(key)||'[]')}catch{throw new Error('浏览器企业资料或初始化存储损坏')}
  if(!Array.isArray(value)||value.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw new Error('浏览器企业资料存储无效')
  return value
}
export function readCompanyProfileCompanies(storage){
  if(!storage?.getItem(companyProfileStorageKey)&&storage?.getItem('accounting-preview-company-info-v1'))throw new Error('发现旧版主体资料，须先确认原账套归属并迁移，不能自动猜配')
  const rows=storedArray(storage,companyProfileStorageKey)
  if(rows.some(row=>!text(row.id))||new Set(rows.map(row=>row.id)).size!==rows.length)throw new Error('企业资料标识无效或重复')
  for(const row of rows)validateCompanyProfileContext({company:row,policy_locked:false},row.id)
  return rows
}
export function readCompanyProfilePreview(storage,companyId){
  const company=readCompanyProfileCompanies(storage).find(row=>row.id===companyId&&row.is_deleted===0)
  if(!company)throw new Error('未找到当前账套企业资料')
  let locked=false
  for(const key of ['accounting-preview-periods-v1','accounting-preview-account-code-data-v1','accounting-preview-vouchers-v1']){
    const rows=storedArray(storage,key)
    if(rows.some(row=>!text(row.company_id)))throw new Error('初始化资料缺少明确账套，不能判定会计口径')
    if(rows.some(row=>row.company_id===companyId))locked=true
  }
  return validateCompanyProfileContext({company,policy_locked:locked},companyId)
}
export function saveCompanyProfilePreview(storage,companyId,input){
  const context=readCompanyProfilePreview(storage,companyId),original=context.company
  if(original.is_active!==1)throw new Error('当前账套已停用，不能修改资料')
  assertCompanyProfileCurrent(input.expected_company,original)
  validateCompanyProfileChanges(original,input,context.policy_locked)
  const rows=readCompanyProfileCompanies(storage)
  if(rows.some(row=>row.id!==companyId&&row.code===input.code))throw new Error('企业编码已存在')
  const next={...original,...Object.fromEntries(companyProfileFields.map(key=>[key,input[key]])),updated_at:new Date().toISOString()}
  storage.setItem(companyProfileStorageKey,JSON.stringify(rows.map(row=>row.id===companyId?next:row)))
  return next
}
export function validateCompanyProfileReceipt(original,input,saved){
  try{
    validateCompanyProfileContext({company:saved,policy_locked:false},original.id)
    if(companyProfileFields.some(key=>!same(input[key],saved[key]))||['id','created_at','is_active','is_deleted','deleted_at','bank_name','bank_account'].some(key=>!same(original[key],saved[key])))throw new Error('原登记值与保存回读不同')
    return saved
  }catch{const error=new Error('企业资料保存回读不一致，请刷新核对实际记录，勿重复保存');error.name='CompanyProfileReceiptError';throw error}
}
