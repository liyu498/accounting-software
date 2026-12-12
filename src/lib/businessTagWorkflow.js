import { loadBrowserPreviewBusinessTags, saveBrowserPreviewBusinessTags } from './browserPreviewBusinessTags.js'
export const businessTagModules=['发票','流水','凭证']
export const businessTagColors=['蓝色','绿色','橙色','红色','灰色']
const keys=['id','company_id','name','applicable_modules','color_name','auto_rule','usage_count','remarks','is_enabled','created_at','updated_at']
const modules=value=>value.split(/[、,/|]/).map(value=>value.trim()).filter(Boolean)
export function validateBusinessTags(rows,companyId){
  if(!Array.isArray(rows))throw new Error('标签资料不是列表')
  if(new Set(rows.map(row=>row?.id)).size!==rows.length||new Set(rows.map(row=>row?.name)).size!==rows.length)throw new Error('标签标识或名称重复')
  for(const row of rows){
    if(!row||row.company_id!==companyId)throw new Error('标签不属于当前账套')
    if(['id','name','applicable_modules','color_name'].some(key=>typeof row[key]!=='string'||!row[key].trim())||![0,1].includes(row.is_enabled)||!Number.isSafeInteger(row.usage_count)||row.usage_count<0||['auto_rule','remarks','created_at','updated_at'].some(key=>row[key]!=null&&typeof row[key]!=='string'))throw new Error('标签登记字段无效')
  }
  return rows
}
export function businessTagDraft(row){return {name:row?.name||'',modules:row?modules(row.applicable_modules):[],colorName:row?.color_name||'蓝色',condition:row?.auto_rule??'',remarks:row?.remarks??'',enabled:row?row.is_enabled===1:true}}
export function assertBusinessTagOriginal(original,current){if(!original||!current||keys.some(key=>JSON.stringify(original[key]??null)!==JSON.stringify(current[key]??null)))throw new Error('标签原定义已变化或缺失，请刷新后重新核对')}
export function businessTagInput(draft,companyId,original){
  if(!companyId||!draft.name.trim()||draft.name.trim().length>100||!Array.isArray(draft.modules)||!draft.modules.length||new Set(draft.modules).size!==draft.modules.length||typeof draft.enabled!=='boolean')throw new Error('请填写有效标签名称并明确选择适用范围')
  const prior=businessTagDraft(original)
  if(draft.modules.some(value=>!businessTagModules.includes(value)&&!prior.modules.includes(value))||!businessTagColors.includes(draft.colorName)&&draft.colorName!==original?.color_name)throw new Error('范围或颜色标识无效')
  for(const value of [draft.condition,draft.remarks])if(typeof value!=='string'||value.length>4000)throw new Error('复核条件或备注无效或超长')
  const optional=(value,key,old)=>original&&value===old?original[key]??null:value.trim()||null
  return {company_id:companyId,name:draft.name.trim(),applicable_modules:original&&JSON.stringify(draft.modules)===JSON.stringify(prior.modules)?original.applicable_modules:draft.modules.join(' / '),color_name:draft.colorName,auto_rule:optional(draft.condition,'auto_rule',prior.condition),remarks:optional(draft.remarks,'remarks',prior.remarks),is_enabled:draft.enabled?1:0,expected_tag:original||null}
}
export function validateBusinessTagReceipt(input,saved,original){
  try{validateBusinessTags([saved],input.company_id);for(const key of ['name','applicable_modules','color_name','auto_rule','remarks','is_enabled'])if((saved[key]??null)!==(input[key]??null))throw new Error('保存字段不同');if(original&&['id','company_id','usage_count','created_at'].some(key=>(saved[key]??null)!==(original[key]??null)))throw new Error('原标识或关联被改写');return saved}
  catch{const error=new Error('标签保存回读不一致，请刷新核对实际登记，勿重复保存');error.name='BusinessTagReceiptError';throw error}
}
export function saveBusinessTagPreview(storage,input,id){
  const rows=validateBusinessTags(loadBrowserPreviewBusinessTags(input.company_id,storage),input.company_id),original=id?rows.find(row=>row.id===id):null
  if(id)assertBusinessTagOriginal(input.expected_tag,original)
  if(rows.some(row=>row.id!==id&&row.name===input.name))throw new Error('标签名称已存在')
  const {expected_tag,...values}=input
  const saved={...original,...values,id:original?.id||crypto.randomUUID(),usage_count:original?.usage_count||0,created_at:original?.created_at??new Date().toISOString(),updated_at:new Date().toISOString()}
  validateBusinessTagReceipt(input,saved,original)
  saveBrowserPreviewBusinessTags(input.company_id,[saved,...rows.filter(row=>row.id!==id)],storage)
  return saved
}
