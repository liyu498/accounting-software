import { reportFormulaTerms } from './reportFormulaWorkflow.js'
import { parseSettlementSources } from './settlementRuleWorkflow.js'
import { accountStorageKey, readAccountStorage, validateAccountSettings } from './browserPreviewAccounts.js'
import { browserPreviewAccountAuxiliaryFlags } from './browserPreviewAuxiliary.js'
export { accountStorageKey, readAccountStorage, validateAccountSettings }
export const accountTypes = [['asset','资产类'],['liability','负债类'],['equity','权益类'],['cost','成本类'],['income','收入类'],['expense','费用类'],['revenue','收入类（revenue）']]
const keys = ['company_id','code','name','account_type','normal_balance','level','parent_code','is_detail','is_enabled','has_quantity','default_unit','has_auxiliary']
export const accountTypeLabel = value => accountTypes.find(([code])=>code===value)?.[1] || value
export function accountDraft(row){return {code:row?.code||'',name:row?.name||'',type:row?.account_type||'asset',balance:row?.normal_balance||'debit',parentCode:row?.parent_code||'',detail:row?row.is_detail===1:true,quantity:row?.has_quantity===1,unit:row?.default_unit??'',auxiliary:row?.has_auxiliary===1}}
export function assertAccountOriginal(original,current){if(!original||!current||keys.some(key=>(original[key]??null)!==(current[key]??null)))throw new Error('科目原定义已变化或缺失，请刷新重新核对')}
export function accountInput(draft,companyId,rows,original){
  const parent=rows.find(row=>row.code===draft.parentCode)
  if(draft.parentCode&&(!parent||parent.code===draft.code||parent.is_enabled!==1))throw new Error('请选择当前账套启用的真实上级科目')
  const input={company_id:companyId,code:draft.code.trim(),name:original&&draft.name===original.name?original.name:draft.name.trim(),account_type:parent?.account_type||draft.type,normal_balance:parent?.normal_balance||draft.balance,level:parent?parent.level+1:1,parent_code:parent?.code||null,is_detail:draft.detail?1:0,is_enabled:original?.is_enabled??1,has_quantity:draft.quantity?1:0,default_unit:original&&draft.unit===(original.default_unit??'')?original.default_unit:draft.unit.trim()||null,has_auxiliary:draft.auxiliary?1:0,expected_account:original||null}
  if(!companyId||!input.code||input.code.length>64||!input.name||input.name.length>200||!['debit','credit'].includes(input.normal_balance)||input.level>9)throw new Error('科目编码、名称、方向或级次无效')
  if(!accountTypes.some(([code])=>code===input.account_type)&&input.account_type!==original?.account_type)throw new Error('科目类别标识无效')
  if(original&&input.code!==original.code)throw new Error('不能直接修改科目编码')
  if(input.has_quantity&&!input.default_unit)throw new Error('数量核算需要计量单位')
  if(rows.some(row=>row.code===input.code&&row.code!==original?.code))throw new Error('科目编码已存在')
  const visited=new Set([input.code]);let ancestor=parent
  while(ancestor){if(visited.has(ancestor.code))throw new Error('上级科目存在循环');visited.add(ancestor.code);ancestor=rows.find(row=>row.code===ancestor.parent_code)}
  if(original&&rows.some(row=>row.parent_code===original.code)&&keys.filter(key=>!['name','is_enabled'].includes(key)).some(key=>(input[key]??null)!==(original[key]??null)))throw new Error('有下级科目的结构须通过迁移处理，本页只能改名')
  return input
}
export function validateAccountReceipt(input,saved,original){try{validateAccountSettings([saved],input.company_id);for(const key of keys)if((saved[key]??null)!==(input[key]??null))throw new Error('科目回读字段不同');if(original&&saved.code!==original.code)throw new Error('科目编码不同');return saved}catch{const error=new Error('科目保存回读不一致，请刷新核对实际资料，勿重复保存');error.name='AccountReceiptError';throw error}}
const hierarchyOnly=(original,saved)=>original.is_detail!==saved.is_detail&&keys.filter(key=>!['name','is_detail','is_enabled'].includes(key)).every(key=>(original[key]??null)===(saved[key]??null))
function effectivePreviewAccount(storage,row){if(!row)return row;const flags=browserPreviewAccountAuxiliaryFlags(row.company_id,storage);return flags.has(row.code)?{...row,has_auxiliary:flags.get(row.code)?1:0}:row}
export function saveAccountPreview(storage,input,original,currentRows){
  const stored=readAccountStorage(storage),visible=stored.filter(row=>row.company_id===input.company_id&&!row.is_deleted)
  const current=visible.find(row=>row.code===input.code)||currentRows?.find(row=>row.code===input.code)
  if(original)assertAccountOriginal(original,effectivePreviewAccount(storage,current))
  else if(current)throw new Error('科目编码已存在')
  const {expected_account,...values}=input
  const saved={...current,...values}
  if(original&&keys.filter(key=>!['name','is_enabled'].includes(key)).some(key=>(original[key]??null)!==(saved[key]??null)))assertAccountPreviewUnused(storage,original,{keepReportIdentity:hierarchyOnly(original,saved)})
  validateAccountReceipt(input,saved,original)
  const result=[...stored.filter(row=>row.company_id!==input.company_id||row.code!==input.code),saved]
  if(input.parent_code){const parent=currentRows?.find(row=>row.code===input.parent_code)||visible.find(row=>row.code===input.parent_code);if(!parent)throw new Error('上级科目缺失');if(parent.is_detail===1)assertAccountPreviewUnused(storage,parent,{keepReportIdentity:true});const index=result.findIndex(row=>row.company_id===input.company_id&&row.code===parent.code);const value={...parent,is_detail:0};if(index<0)result.push(value);else result[index]=value}
  if(original?.parent_code&&original.parent_code!==saved.parent_code)restoreParent(result,original,currentRows||visible)
  storage.setItem(accountStorageKey,JSON.stringify(result));return saved
}
function restoreParent(rows,old,currentRows){if(!currentRows.some(row=>row.code!==old.code&&row.parent_code===old.parent_code)){const parent=currentRows.find(row=>row.code===old.parent_code);if(parent){const index=rows.findIndex(row=>row.company_id===old.company_id&&row.code===parent.code);const value={...parent,is_detail:1};if(index<0)rows.push(value);else rows[index]=value}}}
const referenceStores=['accounting-preview-vouchers-v1','accounting-preview-voucher-templates-v1','accounting-preview-company-accounts-v2','accounting-preview-auxiliary-archive-v1','accounting-preview-auxiliary-archives-v2','accounting-preview-matching-rules-v1','accounting-preview-settlement-rules-v1','accounting-preview-fixed-asset-data-v1','accounting-preview-asset-categories-v1','accounting-preview-inventory-item-data-v1','accounting-preview-inventory-category-data-v1','accounting-preview-inventory-opening-data-v1']
const referenceFields=new Set(['account_code','accountCode','subject_code','subjectCode','default_subject','defaultSubject','inventory_subject','inventorySubject','cost_subject','costSubject','asset_account','assetAccount','accumulated_depreciation_account','accumulatedDepreciationAccount','expense_account','expenseAccount','target_account_code','source_account_code','defaultAccount','default_account','debit_subject','credit_subject','debitSubject','creditSubject','fee_subject_code','feeSubjectCode'])
export function assertAccountPreviewUnused(storage,row,{keepReportIdentity=false}={}){
  function visit(value,owner){if(!value||typeof value!=='object')return;const company=value.company_id??value.companyId??owner;if(company&&company!==row.company_id)return;if(Array.isArray(value)){for(const child of value)visit(child,company);return}
    const referenced=()=>{throw new Error('该科目已被预览凭证或资料引用，不能变更结构或删除')}
    if(!keepReportIdentity&&typeof value.formula==='string'&&value.formula.trim()&&reportFormulaTerms(value.formula).some(term=>term.accountCode===row.code))referenced()
    if(value.rule_type&&value.rule_type!=='profit_loss'&&parseSettlementSources(value.source_formula).includes(row.code))referenced()
    for(const [key,child] of Object.entries(value)){if(key==='account_link_scopes')continue;if(referenceFields.has(key)&&child===row.code)referenced();if(key==='entries_json'&&typeof child==='string')visit(JSON.parse(child),company);else visit(child,company)}}
  for(const key of [...referenceStores,'accounting-preview-currency-openings-v1','accounting-preview-currency-account-policies-v1','accounting-preview-report-formulas-v1','accounting-preview-initial-balances-v2','accounting-preview-depreciation-lines-v1','accounting-preview-cost-carryover-data-v1','accounting-preview-inventory-stocktake-line-data-v1','accounting-preview-account-transfer-data-v1','accounting-preview-agency-data-v1']){const raw=storage.getItem(key);if(raw)visit(JSON.parse(raw),null)}
}
export function deleteAccountPreview(storage,original,currentRows){
  assertAccountOriginal(original,currentRows.find(row=>row.code===original.code))
  if(currentRows.some(row=>row.parent_code===original.code))throw new Error('科目有下级，不能删除')
  assertAccountPreviewUnused(storage,original)
  const stored=readAccountStorage(storage),current=stored.find(row=>row.company_id===original.company_id&&row.code===original.code)
  if(current)assertAccountOriginal(original,effectivePreviewAccount(storage,current))
  const rows=stored.filter(row=>row.company_id!==original.company_id||row.code!==original.code)
  rows.push({...original,is_deleted:1});if(original.parent_code)restoreParent(rows,original,currentRows)
  storage.setItem(accountStorageKey,JSON.stringify(rows))
}
