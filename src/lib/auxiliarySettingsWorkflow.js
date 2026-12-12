import {archivePrefix,assertArchiveCurrent,readArchiveMetadata,readArchivePreview,archivePreviewKey,validateArchiveBundle} from './archiveProfileWorkflow.js'
export const auxiliaryLegacyKey='accounting-preview-auxiliary-archives-v2'
export const auxiliaryKeys={category:['id','company_id','code','name','is_system','sort_order'],item:['id','company_id','category_id','code','name','is_enabled','remarks'],link:['id','company_id','account_code','auxiliary_category_id','is_required']}
export function validateAuxiliaryBundle(bundle,companyId){
  validateArchiveBundle(bundle,companyId)
  if(new Set(bundle.categories.map(row=>row.code.toUpperCase())).size!==bundle.categories.length)throw new Error('辅助类别编码重复，请先核对原资料')
  if(new Set(bundle.items.map(row=>row.category_id+'\0'+row.code)).size!==bundle.items.length)throw new Error('同类别辅助项目编码重复')
  return bundle
}
export function validateAuxiliaryLinks(rows,companyId,accountCode,categories){
  if(!Array.isArray(rows)||rows.some(row=>!row||!row.id||row.company_id!==companyId||row.account_code!==accountCode||![0,1].includes(row.is_required)||!categories.some(cat=>cat.id===row.auxiliary_category_id))||new Set(rows.map(row=>row.id)).size!==rows.length||new Set(rows.map(row=>row.auxiliary_category_id)).size!==rows.length)throw new Error('科目关联无效、重复或不属于当前账套')
  return rows
}
export async function readAuxiliaryBundle(companyId,invoke,{storage}={}){
  if(storage){const legacy=storage.getItem(auxiliaryLegacyKey);if(legacy){let value;try{value=JSON.parse(legacy)}catch{throw new Error('旧版辅助资料损坏，请先核对原文件')};if(['categories','items'].some(key=>Array.isArray(value?.[key])&&value[key].some(row=>row.company_id===companyId||row.company_id==='browser-preview')))throw new Error('存在旧版辅助设置资料，需先核对合并，未覆盖原资料')}}
  const categories=await invoke('get_auxiliary_categories',{companyId}),items=await invoke('get_all_auxiliary_items',{companyId}),accounts=await invoke('get_account_codes',{companyId})
  return validateAuxiliaryBundle({categories,items,accounts},companyId)
}
export function assertAuxiliaryOriginal(kind,old,current){if(!old||!current||auxiliaryKeys[kind].some(key=>(old[key]??null)!==(current[key]??null)))throw new Error('辅助原定义已变化或缺失，请刷新核对')}
const preserve=(value,old)=>value===old?old:value.trim()
export function auxiliaryCategoryInput(draft,companyId,categories,original){
  const code=preserve(draft.code,original?.code),name=preserve(draft.name,original?.name),sort_order=Number(draft.sortOrder)
  if(!code.trim()||code.length>64||!name.trim()||name.length>200||!draft.sortOrder.trim()||!Number.isInteger(sort_order)||sort_order<0||sort_order>2147483647)throw new Error('类别编码、名称或显示顺序无效')
  if(original?.is_system===1)throw new Error('系统预置辅助核算类别不能修改')
  if(categories.some(row=>row.id!==original?.id&&row.code.toUpperCase()===code.toUpperCase()))throw new Error('辅助类别编码已存在')
  return{company_id:companyId,code,name,sort_order,expected_category:original||null}
}
export function auxiliaryItemDraft(row,categoryId=''){const metadata=readArchiveMetadata(row?.remarks);return{code:row?.code||'',name:row?.name||'',categoryId:row?.category_id||categoryId,remarks:metadata.remark||''}}
export function auxiliaryItemInput(draft,companyId,bundle,original){
  const code=preserve(draft.code,original?.code),name=preserve(draft.name,original?.name)
  if(!code.trim()||code.length>64||!name.trim()||name.length>200||!bundle.categories.some(row=>row.id===draft.categoryId))throw new Error('项目编码、名称或所属类别无效')
  if(bundle.items.some(row=>row.id!==original?.id&&row.category_id===draft.categoryId&&row.code===code))throw new Error('同类别项目编码已存在')
  const structured=original?.remarks?.startsWith(archivePrefix),metadata=readArchiveMetadata(original?.remarks)
  if(structured&&(original.code!==code||original.category_id!==draft.categoryId))throw new Error('结构化档案的编码和类别请在对应档案中维护')
  const remarks=structured?(draft.remarks===(metadata.remark||'')?original.remarks:archivePrefix+JSON.stringify({...metadata,remark:draft.remarks})):draft.remarks===(original?.remarks||'')?original?.remarks??null:draft.remarks||null
  return{company_id:companyId,category_id:draft.categoryId,code,name,remarks,expected_item:original||null}
}
export function validateAuxiliaryReceipt(kind,expected,saved){try{if(!saved||!saved.id||auxiliaryKeys[kind].some(key=>key!=='id'&&key in expected&&(saved[key]??null)!==(expected[key]??null))||expected.id&&saved.id!==expected.id)throw new Error();return saved}catch{const error=new Error('辅助保存回读不一致，请刷新核对实际资料，勿重复保存');error.name='AuxiliaryReceiptError';throw error}}
export function assertAuxiliaryPreviewUnused(storage,kind,row,bundle){
  if(kind==='category'&&(bundle.items.some(item=>item.category_id===row.id)||(readArchivePreview(storage)?.account_links||[]).some(link=>link.auxiliary_category_id===row.id&&link.company_id===row.company_id)))throw new Error('辅助类别仍有项目或科目关联')
  const fields=kind==='category'?['auxiliary_category_id','category_id']:['auxiliary_item_id','auxiliary_id','item_id']
  const visit=(value,owner)=>{if(!value||typeof value!=='object')return;const company=value.company_id??value.companyId??owner;if(company&&company!==row.company_id)return;if(Array.isArray(value)){for(const child of value)visit(child,company);return}for(const[key,child]of Object.entries(value)){if(fields.includes(key)&&child===row.id)throw new Error('辅助资料已在凭证、模板或期初中引用');if(key==='entries_json'&&typeof child==='string')visit(JSON.parse(child),company);else visit(child,company)}}
  for(const key of ['accounting-preview-vouchers-v1','accounting-preview-voucher-templates-v1','accounting-preview-auxiliary-openings-v1','accounting-preview-currency-dimensions-v1']){const raw=storage.getItem(key);if(raw)visit(JSON.parse(raw),null)}
}
export function persistAuxiliaryPreview(storage,bundle,kind,row,original,{remove=false}={}){
  const doc=readArchivePreview(storage)||{categories:[],items:[]}
  if(!doc.categories.some(item=>item.company_id===row.company_id)){doc.categories.push(...bundle.categories);doc.items.push(...bundle.items)}
  const key=kind==='category'?'categories':kind==='item'?'items':'account_links';doc[key]??=[]
  if(kind==='link'){
    if(!doc.account_link_scopes?.some(scope=>scope.company_id===row.company_id&&scope.account_code===row.account_code))for(const link of bundle.links||[])if(!doc.account_links.some(current=>current.id===link.id))doc.account_links.push(link)
    const vouchers=JSON.parse(storage.getItem('accounting-preview-vouchers-v1')||'[]')
    if(!Array.isArray(vouchers)||vouchers.some(v=>(v.company_id??v.companyId)===row.company_id&&v.entries?.some(entry=>(entry.account_code??entry.accountCode)===row.account_code)))throw new Error('科目已有凭证或来源损坏，辅助口径须通过迁移处理')
    const balances=JSON.parse(storage.getItem('accounting-preview-initial-balances-v2')||'[]')
    if(!Array.isArray(balances))throw new Error('期初资料无效，无法核对辅助口径')
    if(balances.some(balance=>(balance.companyId??balance.company_id)===row.company_id&&(balance.accountCode??balance.account_code)===row.account_code))throw new Error('科目已有期初登记，请先核对辅助口径')
  }
  const index=doc[key].findIndex(item=>item.id===row.id)
  if(original){assertAuxiliaryOriginal(kind,original,doc[key][index]);if(kind==='item')assertArchiveCurrent(original,doc[key][index])}
  else if(index>=0)throw new Error('辅助资料标识已存在')
  if(kind==='category'&&original?.is_system===1)throw new Error('系统预置辅助核算类别不能删除或修改')
  if(remove&&kind!=='link')assertAuxiliaryPreviewUnused(storage,kind,original,bundle)
  if(kind==='category'&&original&&original.code!==row.code&&bundle.items.some(item=>item.category_id===original.id))throw new Error('已有项目的辅助类别不能直接改变编码口径')
  if(kind==='item'&&original&&original.category_id!==row.category_id)assertAuxiliaryPreviewUnused(storage,kind,original,bundle)
  if(kind==='item'&&!remove&&doc.items.some(item=>item.id!==row.id&&item.company_id===row.company_id&&item.category_id===row.category_id&&item.code===row.code))throw new Error('同类别项目编码已存在')
  if(remove)doc[key].splice(index,1);else if(index<0)doc[key].push(row);else doc[key][index]={...doc[key][index],...row}
  if(kind==='link'){doc.account_link_scopes??=[];if(!doc.account_link_scopes.some(scope=>scope.company_id===row.company_id&&scope.account_code===row.account_code))doc.account_link_scopes.push({company_id:row.company_id,account_code:row.account_code})}
  if(kind==='category'&&new Set(doc.categories.filter(item=>item.company_id===row.company_id).map(item=>item.code.toUpperCase())).size!==doc.categories.filter(item=>item.company_id===row.company_id).length)throw new Error('辅助类别编码已存在')
  validateAuxiliaryBundle({categories:doc.categories.filter(item=>item.company_id===row.company_id),items:doc.items.filter(item=>item.company_id===row.company_id),accounts:bundle.accounts},row.company_id)
  storage.setItem(archivePreviewKey,JSON.stringify(doc));return row
}
