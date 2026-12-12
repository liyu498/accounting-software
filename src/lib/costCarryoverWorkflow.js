import Decimal from 'decimal.js'
import { validateScopedIds } from './financialSourceValidation.js'
import { selectableAccountSubjects } from './companyAccountMapping.js'
import { readInventoryArray, writeInventoryStorage } from './inventoryMasterWorkflow.js'
import { movementKeys, validateMovementRows } from './inventoryMovementWorkflow.js'

export const costKeys={...movementKeys,vouchers:'accounting-preview-vouchers-v1'}
const text=value=>typeof value==='string'&&Boolean(value.trim())
const optional=value=>value===null||typeof value==='string'
export const costSubjectCode=value=>typeof value==='string'?value.trim().split(/\s+/)[0]:''
export const costIsLinked=row=>Boolean(row.voucherId||row.voucherNo||row.status==='已生成凭证')
function cents(value){const scaled=value*100;if(typeof value!=='number'||!Number.isFinite(value)||Math.abs(value)>=1e11||Math.abs(scaled-Math.round(scaled))>Number.EPSILON*Math.max(1,Math.abs(scaled))*8)throw new Error('成本与差异金额须有限、最多两位小数且小于一千亿元');return Math.round(scaled)}
function date(value,period){const parsed=new Date(value+'T00:00:00Z');if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==value||value.slice(0,7)!==period||period.startsWith('0000'))throw new Error('结转日期须为所属账期的有效日期')}
function fields(row){
  if(![row.id,row.companyId,row.batchNo,row.sourceBillNo,row.inventoryName,row.valuationMethod,row.debitSubject,row.creditSubject].every(text)||!['待确认','已核验','异常','已生成凭证'].includes(row.status)||![row.voucherId,row.voucherNo,row.sourceDocument].every(optional))throw new Error('成本结转字段或状态无效')
  date(row.carryoverDate,row.period);if(cents(row.costAmount)<=0)throw new Error('结转成本必须大于零');cents(row.differenceAmount)
}
export function validateCostCarryovers(rows,scope){validateScopedIds(rows,scope.companyId);for(const row of rows){if(row.period!==scope.period)throw new Error('成本结转不属于当前账期');fields(row)}if(new Set(rows.map(row=>row.batchNo)).size!==rows.length||new Set(rows.map(row=>row.sourceBillNo)).size!==rows.length)throw new Error('成本结转批次或出库来源重复');return rows}
export function costCarryoverSummary(rows){const total=select=>rows.reduce((sum,row)=>sum.plus(select(row)),new Decimal(0)).toNumber();return{cost:total(row=>row.costAmount),positiveDifference:total(row=>Math.max(row.differenceAmount,0)),negativeDifference:total(row=>Math.max(-row.differenceAmount,0)),unreviewed:rows.filter(row=>!costIsLinked(row)&&row.status!=='已核验').length,linked:rows.filter(costIsLinked).length}}
export function costCarryoverSourceIssue(row,movements,scope){
  try{fields(row);const matches=movements.filter(source=>source.companyId===scope.companyId&&source.period===scope.period&&source.billNo===row.sourceBillNo);if(matches.length!==1)throw new Error('出库来源缺失或重复');const source=matches[0];validateMovementRows([source],scope)
    if(!['销售出库','其他出库'].includes(source.movementType)||source.direction!=='outbound'||!['已核验','已生成凭证'].includes(source.status)||!source.inventoryItemId||!source.warehouseId||cents(source.amount)!==cents(row.costAmount)||source.movementDate!==row.carryoverDate||source.inventoryName!==row.inventoryName)throw new Error('出库来源状态、关联或锁定成本与结转记录不一致')
    if(row.valuationMethod!=='移动加权')throw new Error('当前核验引擎仅支持移动加权，不能将其他方法登记为已核验')
    return null
  }catch(error){return '成本来源需核对：'+error.message}
}
function subjectPair(row,subjects){
  const choices=selectableAccountSubjects(subjects,row.companyId);const debit=choices.find(subject=>subject.code===costSubjectCode(row.debitSubject));const credit=choices.find(subject=>subject.code===costSubjectCode(row.creditSubject))
  if(!debit||!credit||debit.code===credit.code)throw new Error('请选择本账套已启用且不同的末级借贷科目');return{debit,credit}
}
export function costReviewInput(record,draft,scope,subjects,movements){
  validateCostCarryovers([record],scope);if(scope.status!=='open'||costIsLinked(record))throw new Error('已结账或已关联凭证的结转记录不能复核')
  const sourceIssue=costCarryoverSourceIssue(record,movements,scope);if(sourceIssue)throw new Error(sourceIssue)
  if(typeof draft.differenceAmount==='string'&&!draft.differenceAmount.trim())throw new Error('请填写差异金额')
  const difference=Number(draft.differenceAmount);cents(difference)
  if(!['待确认','已核验','异常'].includes(draft.status)||(draft.status==='已核验'&&difference!==0))throw new Error('仅无差异记录可标记为已核验')
  const pair=subjectPair({...record,debitSubject:draft.debitSubject,creditSubject:draft.creditSubject},subjects)
  return{...record,debitSubject:pair.debit.code,creditSubject:pair.credit.code,differenceAmount:difference,status:draft.status,sourceDocument:draft.sourceDocument.trim()||null}
}
export function costVoucherPrefill(record,subjects,period){
  fields(record);if(record.period!==period||record.status!=='已核验'||record.differenceAmount!==0||costIsLinked(record))throw new Error('成本结转须在本期完成无差异核验且未关联凭证')
  const{debit,credit}=subjectPair(record,subjects);const summary='结转'+record.inventoryName+'成本'
  return{voucherDate:record.carryoverDate,summary,referenceNumber:record.batchNo,entries:[{accountCode:debit.code,accountName:debit.name,direction:'debit',amount:String(record.costAmount),summary,docNumber:record.batchNo},{accountCode:credit.code,accountName:credit.name,direction:'credit',amount:String(record.costAmount),summary,docNumber:record.batchNo}]}
}
export function assertCostVoucherEntries(record,subjects,period,dateValue,entries){
  const prefill=costVoucherPrefill(record,subjects,period);date(dateValue,period);const expected={debit:prefill.entries[0].accountCode,credit:prefill.entries[1].accountCode};const totals={debit:0,credit:0}
  if(!Array.isArray(entries)||!entries.length)throw new Error('缺少成本结转分录')
  for(const entry of entries){if(!['debit','credit'].includes(entry.direction)||entry.account_code!==expected[entry.direction]||cents(entry.amount)<=0)throw new Error('凭证分录必须使用已核验成本的借贷科目和正数金额');totals[entry.direction]+=cents(entry.amount)}
  if(totals.debit!==cents(record.costAmount)||totals.credit!==cents(record.costAmount))throw new Error('凭证金额与已核验成本不一致')
}
function state(scope,storage){
  const periods=readInventoryArray(costKeys.periods,storage).filter(row=>row.company_id===scope.companyId&&row.period_year+'-'+String(row.period_month).padStart(2,'0')===scope.period)
  if(periods.length!==1||periods[0].status!=='open')throw new Error('账期不存在或已结账，不能维护成本结转')
  const records=readInventoryArray(costKeys.carryovers,storage);if(records.some(row=>!text(row.id)||!text(row.companyId))||new Set(records.map(row=>row.id)).size!==records.length)throw new Error('结转来源标识无效或重复')
  validateCostCarryovers(records.filter(row=>row.companyId===scope.companyId&&row.period===scope.period),scope)
  const movements=validateMovementRows(readInventoryArray(costKeys.movements,storage).filter(row=>row.companyId===scope.companyId&&row.period===scope.period),scope)
  return{records,movements,period:periods[0]}
}
export function savePreviewCostReview(id,draft,scope,subjects,storage=globalThis.localStorage){
  const current=state(scope,storage);const row=current.records.find(row=>row.id===id&&row.companyId===scope.companyId&&row.period===scope.period);if(!row)throw new Error('成本结转来源不存在或不属于当前账套')
  const result={...costReviewInput(row,draft,{...scope,status:'open'},subjects,current.movements),updatedAt:new Date().toISOString()};writeInventoryStorage([[costKeys.carryovers,current.records.map(row=>row.id===id?result:row)]],storage);return result
}
export function persistPreviewCostVoucher(id,input,voucher,subjects,scope,storage=globalThis.localStorage){
  const current=state(scope,storage);const row=current.records.find(row=>row.id===id&&row.companyId===scope.companyId&&row.period===scope.period);if(!row)throw new Error('成本结转来源不存在或不属于当前账套')
  const issue=costCarryoverSourceIssue(row,current.movements,scope);if(issue)throw new Error(issue)
  assertCostVoucherEntries(row,subjects,scope.period,input.voucher_date,input.entries)
  if(voucher.company_id!==scope.companyId||voucher.period_id!==current.period.id)throw new Error('成本凭证归属不一致')
  const vouchers=readInventoryArray(costKeys.vouchers,storage);if(vouchers.some(existing=>existing.id===voucher.id))throw new Error('凭证标识重复')
  const linked={...row,voucherId:voucher.id,voucherNo:voucher.voucher_number,status:'已生成凭证',updatedAt:new Date().toISOString()}
  writeInventoryStorage([[costKeys.carryovers,current.records.map(record=>record.id===id?linked:record)],[costKeys.vouchers,[voucher,...vouchers]]],storage)
}
