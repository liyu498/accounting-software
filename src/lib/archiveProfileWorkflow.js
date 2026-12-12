import Decimal from 'decimal.js'
import { selectableAccountSubjects, validateAccountSubjects } from './companyAccountMapping.js'
export const archivePreviewKey = 'accounting-preview-auxiliary-archive-v1'
export const archivePrefix = '@archive-profile:'
const field = (key, label, type = 'text') => ({ key, label, type })
export const archiveProfiles = {
  customerArchive: { title: '客户档案', codes: ['CUST','CUSTOMER'], category: '客户', path: 'customers', fields: [field('taxNo','纳税人识别号'),field('bank','开户行登记'),field('contract','合同编号登记')], sourcePath: '/reports/receivable-summary', sourceLabel: '应收账簿' },
  supplierArchive: { title: '供应商档案', codes: ['SUPP','SUPPLIER'], category: '供应商', path: 'suppliers', fields: [field('alias','发票/流水别名登记'),field('taxNo','纳税人识别号'),field('taxRate','常用税率登记')], sourcePath: '/reports/payable-summary', sourceLabel: '应付账簿' },
  otherContactArchive: { title: '其他往来', codes: ['EMP','EMPLOYEE'], category: '职员', path: 'other-contacts', fields: [field('contactType','往来类型登记'),field('idNo','证件号/税号登记'),field('remark','备注')], sourcePath: '/reports/auxiliary-ledger', sourceLabel: '辅助明细账' },
  projectArchive: { title: '项目档案', codes: ['PROJ','PROJECT'], category: '项目', path: 'projects', fields: [field('owner','负责人登记'),field('start','开始日期','date'),field('budget','预算金额','money')], sourcePath: '/expenses/reimbursements', sourceLabel: '费用报销' },
  departmentArchive: { title: '部门档案', codes: ['DEPT','DEPARTMENT'], category: '部门', path: 'departments', fields: [field('parent','上级部门登记'),field('owner','负责人登记'),field('people','人数登记','integer')], sourcePath: '/employees', sourceLabel: '人员登记' },
}
const knownFields = ['taxNo','bank','subject','contract','alias','taxRate','contactType','idNo','owner','start','budget','parent','people','remark']
const text = value => typeof value === 'string' && Boolean(value.trim())
const object = value => value && typeof value === 'object' && !Array.isArray(value)
export function readArchiveMetadata(remarks) {
  if (remarks == null) return {}
  if (typeof remarks !== 'string') throw new Error('档案备注无效')
  if (!remarks.startsWith(archivePrefix)) return { remark: remarks }
  let value
  try { value = JSON.parse(remarks.slice(archivePrefix.length)) } catch { throw new Error('档案结构化资料损坏，原备注未改写') }
  if (!object(value) || knownFields.some(key => value[key] != null && typeof value[key] !== 'string')) throw new Error('档案结构化字段无效，原备注未改写')
  return value
}
export function archiveMetadataIssue(row) { try { readArchiveMetadata(row.remarks); return '' } catch (failure) { return failure.message } }
export function archiveCategory(categories, kind) {
  const profile = archiveProfiles[kind]
  if (!profile) throw new Error('档案类型无效')
  const matches = categories.filter(row => profile.codes.includes(row.code.toUpperCase()))
  if (matches.length > 1) throw new Error('存在多个对应档案类别，请先核对原类别')
  return matches[0] || null
}
export function validateArchiveBundle(bundle, companyId) {
  for (const key of ['categories','items']) {
    const rows = bundle[key]
    if (!Array.isArray(rows) || rows.some(row => !row || !text(row.id) || row.company_id !== companyId || !text(row.code) || !text(row.name)) || new Set(rows.map(row=>row.id)).size !== rows.length) throw new Error('档案资料无效、重复或不属于当前账套')
  }
  if (bundle.categories.some(row=>![0,1].includes(row.is_system)||!Number.isSafeInteger(row.sort_order))) throw new Error('档案类别字段无效')
  if (bundle.items.some(row=>!bundle.categories.some(category=>category.id===row.category_id)||![0,1].includes(row.is_enabled)||row.remarks!=null&&typeof row.remarks!=='string')) throw new Error('档案类别关联或字段无效')
  validateAccountSubjects(bundle.accounts,companyId)
  return {...bundle,subjects:selectableAccountSubjects(bundle.accounts,companyId)}
}
function decimal(value, label, integer = false) {
  let number
  try { number = new Decimal(value) } catch { throw new Error(label+'无效') }
  if (!number.isFinite() || number.isNegative() || number.gte(1e11) || number.decimalPlaces() > (integer ? 0 : 2)) throw new Error(label+(integer?'须为非负整数':'须为非负金额，最多两位小数且小于一千亿元'))
  return number
}
export function validateArchiveDraft(kind,draft,accounts,companyId) {
  if (!archiveProfiles[kind] || !text(draft.code) || !text(draft.name) || draft.code.trim().length>64 || draft.name.trim().length>200) throw new Error('档案编码和名称不能为空或超长')
  const metadata = readArchiveMetadata(archivePrefix+JSON.stringify(draft.metadata))
  if (!selectableAccountSubjects(accounts,companyId).some(row=>row.code===metadata.subject)) throw new Error('请明确选择当前账套启用的末级科目编码')
  if (['customerArchive','supplierArchive'].includes(kind)&&!text(metadata.taxNo)) throw new Error('请填写纳税人识别号')
  if (text(metadata.budget)) decimal(metadata.budget,'预算金额')
  if (text(metadata.people)) decimal(metadata.people,'人数',true)
  if (text(metadata.start)) {
    const date = new Date(metadata.start+'T00:00:00Z')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(metadata.start)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==metadata.start) throw new Error('项目开始日期无效')
  }
  if (text(metadata.taxRate)) { const rate=metadata.taxRate.trim().replace(/%$/,'');let number;try{number=new Decimal(rate)}catch{throw new Error('常用税率无效')}if(!number.isFinite()||number.lt(0)||number.gt(100))throw new Error('常用税率须为0至100百分数') }
  return {code:draft.code.trim(),name:draft.name.trim(),metadata}
}
export function assertArchiveCurrent(original,current) {
  if (!current||Object.keys(original).some(key=>JSON.stringify(original[key]??null)!==JSON.stringify(current[key]??null))) throw new Error('原档案已发生变化，请刷新后重新核对')
}
export function readArchivePreview(storage) {
  if (!storage) throw new Error('浏览器档案存储不可用')
  const raw=storage.getItem(archivePreviewKey)
  if (raw==null) return null
  let document
  try{document=JSON.parse(raw)}catch{throw new Error('浏览器档案存储损坏，请先恢复原资料')}
  if(!object(document)||!Array.isArray(document.categories)||!Array.isArray(document.items))throw new Error('浏览器档案存储无效')
  for(const key of ['categories','items'])if(document[key].some(row=>!object(row)||!text(row.id)||!text(row.company_id))||new Set(document[key].map(row=>row.id)).size!==document[key].length)throw new Error('浏览器档案标识无效或重复')
  return document
}
export function saveArchivePreviewItem(storage,row,original,categories=[]) {
  const document=readArchivePreview(storage)||{categories,items:[]}
  for (const category of categories.filter(item=>item.company_id===row.company_id)) {
    if (!document.categories.some(item=>item.id===category.id)) document.categories.push(category)
  }
  const index=document.items.findIndex(item=>item.id===row.id)
  if(original)assertArchiveCurrent(original,document.items[index]);else if(index>=0)throw new Error('档案标识已存在')
  if(!document.categories.some(category=>category.id===row.category_id&&category.company_id===row.company_id))throw new Error('档案类别不属于当前账套')
  if(document.items.some(item=>item.id!==row.id&&item.company_id===row.company_id&&item.category_id===row.category_id&&item.code===row.code))throw new Error('同类别档案编码已存在')
  if(index>=0)document.items[index]={...document.items[index],...row};else document.items.push(row)
  storage.setItem(archivePreviewKey,JSON.stringify(document))
  return row
}
export async function readArchiveWorkspace(companyId,invoke,{preview=false,storage}={}) {
  let categories,items
  const document=preview?readArchivePreview(storage):null
  if(document){categories=document.categories.filter(row=>row.company_id===companyId);items=document.items.filter(row=>row.company_id===companyId);if(!categories.length)categories=await invoke('get_auxiliary_categories',{companyId})}
  else{categories=await invoke('get_auxiliary_categories',{companyId});items=preview?[]:await invoke('get_all_auxiliary_items',{companyId})}
  const accounts=await invoke('get_account_codes',{companyId})
  return validateArchiveBundle({categories,items,accounts},companyId)
}
