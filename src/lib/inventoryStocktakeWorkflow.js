import Decimal from 'decimal.js'
import { validateScopedIds } from './financialSourceValidation.js'
import { readInventoryArray, writeInventoryStorage } from './inventoryMasterWorkflow.js'
import { movementKeys, validateMovementRows, validateWarehouses } from './inventoryMovementWorkflow.js'
import { selectableAccountSubjects } from './companyAccountMapping.js'
import { createBrowserPreviewVoucher } from './browserPreviewVouchers.js'

export const stocktakeKeys={...movementKeys,headers:'accounting-preview-inventory-stocktake-data-v1',lines:'accounting-preview-inventory-stocktake-line-data-v1',vouchers:'accounting-preview-vouchers-v1'}
export const stocktakeEpsilon=0.000001
const text=value=>typeof value==='string'&&Boolean(value.trim())
const optional=value=>value===null||typeof value==='string'
const posted=row=>['已核验','已生成凭证'].includes(row.status)
const codeOf=value=>{const code=typeof value==='string'?value.trim().split(/\s+/)[0]:'';if(!/^[a-zA-Z0-9._-]+$/.test(code))throw new Error('存货科目编码无效');return code}
function money(value){if(typeof value!=='number'||!Number.isFinite(value))throw new Error('盘点金额无效');const scaled=value*100;if(!Number.isSafeInteger(Math.round(scaled))||Math.abs(scaled-Math.round(scaled))>Number.EPSILON*Math.max(1,Math.abs(scaled))*8)throw new Error('盘点金额超过两位小数或安全范围');return Math.round(scaled)}
function validDate(value,period){const parsed=new Date(value+'T00:00:00Z');if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==value||value.slice(0,7)!==period||period.startsWith('0000'))throw new Error('盘点日期须为当前账期的有效日期')}
export function stocktakeVariance(line,actualValue,costValue){
  if(actualValue===null||actualValue===undefined||(typeof actualValue==='string'&&!actualValue.trim()))throw new Error('请录入实盘数量')
  const actual=Number(actualValue);const book=line.bookQuantity;const amount=line.bookAmount
  const supplied=costValue===null||costValue===undefined||costValue===''?undefined:Number(costValue)
  if(!Number.isFinite(book)||book<0||!Number.isFinite(actual)||actual<0||!Number.isFinite(amount)||amount<0||(supplied!==undefined&&(!Number.isFinite(supplied)||supplied<0)))throw new Error('账面与实盘数量、金额或单位成本无效')
  money(amount);if(book<=stocktakeEpsilon&&amount!==0)throw new Error('账面零数量存在非零金额，请先核对来源')
  const difference=new Decimal(actual).minus(book);const bookCost=book>stocktakeEpsilon?amount/book:0
  if(difference.abs().lte(stocktakeEpsilon))return{varianceQuantity:0,varianceAmount:0,unitCost:bookCost}
  const unitCost=book>stocktakeEpsilon?bookCost:supplied
  if(!Number.isFinite(unitCost)||unitCost<=0)throw new Error('账面无库存的盘盈必须填写有效的实盘单位成本')
  const varianceAmount=actual===0&&difference.isNegative()?-amount:difference.times(book>stocktakeEpsilon?new Decimal(amount).div(book):unitCost).toDecimalPlaces(2,Decimal.ROUND_HALF_UP).toNumber()
  if(Math.abs(varianceAmount)<0.01||Math.abs(varianceAmount)>=1e11)throw new Error('盘点差异金额须至少0.01元且小于一千亿元')
  money(varianceAmount);return{varianceQuantity:difference.toNumber(),varianceAmount,unitCost}
}
export function validateStocktakes(rows,scope){
  validateScopedIds(rows,scope.companyId)
  for(const row of rows){
    if(row.periodId!==scope.periodId||row.period!==scope.period)throw new Error('盘点单不属于当前账期')
    validDate(row.stocktakeDate,row.period)
    if(![row.stocktakeNo,row.warehouseId,row.warehouseName,row.createdBy,row.createdAt].every(text)||!['草稿','已确认','已作废'].includes(row.status)||![row.note,row.voucherId,row.confirmedAt,row.confirmedBy,row.voidedAt,row.voidedBy].every(optional)||!Number.isSafeInteger(row.sourceMovementMaxRowid)||row.sourceMovementMaxRowid<0)throw new Error('盘点单状态、来源或字段无效')
  }
  if(new Set(rows.map(row=>row.stocktakeNo)).size!==rows.length)throw new Error('盘点单编号重复')
  return rows
}
export function validateStocktakeLines(rows,header){
  validateScopedIds(rows,header.companyId)
  if(new Set(rows.map(row=>row.inventoryItemId)).size!==rows.length)throw new Error('盘点存货重复')
  for(const row of rows){
    if(row.stocktakeId!==header.id||![row.inventoryItemId,row.itemCode,row.itemName,row.unit].every(text)||!Number.isFinite(row.bookQuantity)||row.bookQuantity<0||!Number.isFinite(row.bookUnitCost)||row.bookUnitCost<0||row.bookAmount<0||!Number.isFinite(row.varianceQuantity)||![row.reason,row.movementId].every(optional))throw new Error('盘点明细不属于当前单据或数值无效')
    money(row.bookAmount);money(row.varianceAmount);codeOf(row.inventorySubject)
    if(row.actualQuantity===null){if(row.varianceQuantity!==0||row.varianceAmount!==0)throw new Error('未盘点明细不能有已确认差异')}
    else{const calculated=stocktakeVariance(row,row.actualQuantity,row.actualUnitCost);if(Math.abs(calculated.varianceQuantity-row.varianceQuantity)>stocktakeEpsilon||money(calculated.varianceAmount)!==money(row.varianceAmount))throw new Error('盘点差异与实盘结果不一致')}
  }
  return rows
}
export function stocktakeSummary(lines){const counted=lines.filter(row=>row.actualQuantity!==null);return{uncounted:lines.length-counted.length,gain:counted.filter(row=>row.varianceAmount>0).reduce((sum,row)=>sum.plus(row.varianceAmount),new Decimal(0)).toNumber(),loss:counted.filter(row=>row.varianceAmount<0).reduce((sum,row)=>sum.plus(Math.abs(row.varianceAmount)),new Decimal(0)).toNumber(),different:counted.filter(row=>Math.abs(row.varianceQuantity)>stocktakeEpsilon).length}}
function allRows(key,storage){const rows=readInventoryArray(key,storage);if(rows.some(row=>!text(row.id)||!text(row.companyId))||new Set(rows.map(row=>row.id)).size!==rows.length)throw new Error('盘点来源标识无效或重复');return rows}
function state(scope,storage){
  const period=readInventoryArray(stocktakeKeys.periods,storage).filter(row=>row.id===scope.periodId&&row.company_id===scope.companyId&&row.period_year+'-'+String(row.period_month).padStart(2,'0')===scope.period)
  if(period.length!==1||period[0].status!=='open')throw new Error('账期不存在或已结账，不能维护盘点')
  const headers=allRows(stocktakeKeys.headers,storage);const ownedHeaders=validateStocktakes(headers.filter(row=>row.companyId===scope.companyId&&row.periodId===scope.periodId),scope)
  const lines=allRows(stocktakeKeys.lines,storage)
  const items=allRows(stocktakeKeys.items,storage).filter(row=>row.companyId===scope.companyId);validateScopedIds(items,scope.companyId)
  if(items.some(row=>![row.itemCode,row.itemName,row.unit,row.inventorySubject].every(text)||!['启用','停用'].includes(row.status)))throw new Error('存货档案字段无效')
  const warehouses=validateWarehouses(allRows(stocktakeKeys.warehouses,storage).filter(row=>row.companyId===scope.companyId),scope.companyId)
  const movements=allRows(stocktakeKeys.movements,storage);validateMovementRows(movements.filter(row=>row.companyId===scope.companyId),scope,true)
  return{headers,ownedHeaders,lines,items,warehouses,movements}
}
function draft(state,id,scope){const header=state.ownedHeaders.find(row=>row.id===id);if(!header||header.status!=='草稿')throw new Error('仅本账套当前账期的草稿盘点单可操作');validDate(header.stocktakeDate,scope.period);return header}
function warehouseSources(state,scope,warehouseId,date){
  const sources=state.movements.filter(row=>row.companyId===scope.companyId&&row.warehouseId===warehouseId&&posted(row))
  if(sources.some(row=>!row.direction||!state.items.some(item=>item.id===row.inventoryItemId)))throw new Error('仓库存在未关联存货或缺方向的已核验记录')
  if(sources.some(row=>row.movementDate>date))throw new Error('盘点日期之后已有核验库存业务，不能追溯改写后续成本')
  return sources
}
function signature(rows){return JSON.stringify(rows.map(row=>[row.id,row.inventoryItemId,row.direction,row.movementDate,row.quantity,row.amount,row.status,row.confirmedAt]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))))}
function balance(sources,itemId){let quantity=new Decimal(0);let amount=new Decimal(0);for(const row of sources.filter(row=>row.inventoryItemId===itemId)){const sign=row.direction==='inbound'?1:-1;quantity=quantity.plus(new Decimal(row.quantity).times(sign));amount=amount.plus(new Decimal(row.amount).times(sign))}const value=amount.toNumber();money(value);if(quantity.lt(-stocktakeEpsilon)||amount.lt(0)||(quantity.abs().lte(stocktakeEpsilon)&&!amount.isZero()))throw new Error('仓库账面数量与金额异常');return{quantity:Decimal.max(0,quantity).toNumber(),amount:value}}
function snapshot(header,item,sources){const book=balance(sources,item.id);const now=new Date().toISOString();return{id:crypto.randomUUID(),stocktakeId:header.id,companyId:header.companyId,inventoryItemId:item.id,itemCode:item.itemCode,itemName:item.itemName,unit:item.unit,inventorySubject:item.inventorySubject,bookQuantity:book.quantity,bookAmount:book.amount,bookUnitCost:book.quantity>stocktakeEpsilon?book.amount/book.quantity:0,actualQuantity:null,actualUnitCost:null,varianceQuantity:0,varianceAmount:0,reason:null,movementId:null,createdAt:now,updatedAt:now}}
export function createPreviewStocktake(input,scope,actor,storage=globalThis.localStorage){
  const current=state(scope,storage);validDate(input.stocktakeDate,scope.period)
  const warehouse=current.warehouses.find(row=>row.id===input.warehouseId&&row.status==='启用');if(!warehouse)throw new Error('请选择本账套启用的盘点仓库')
  if(current.ownedHeaders.some(row=>row.warehouseId===warehouse.id&&row.status==='草稿'))throw new Error('当前仓库本期已有草稿，请先完成或作废')
  const sources=warehouseSources(current,scope,warehouse.id,input.stocktakeDate);const now=new Date().toISOString()
  const sequence=Math.max(0,...current.ownedHeaders.map(row=>Number(row.stocktakeNo.split('-').at(-1))||0))+1
  const header={id:crypto.randomUUID(),companyId:scope.companyId,periodId:scope.periodId,period:scope.period,stocktakeNo:'PD-'+scope.period.replace('-','')+'-'+String(sequence).padStart(3,'0'),stocktakeDate:input.stocktakeDate,warehouseId:warehouse.id,warehouseName:warehouse.warehouseName,status:'草稿',note:input.note.trim()||null,sourceMovementMaxRowid:sources.length,sourceSignature:signature(sources),voucherId:null,confirmedAt:null,confirmedBy:null,voidedAt:null,voidedBy:null,createdBy:actor,updatedBy:actor,createdAt:now,updatedAt:now}
  const lines=current.items.map(item=>snapshot(header,item,sources)).filter(row=>Math.abs(row.bookQuantity)>stocktakeEpsilon||Math.abs(row.bookAmount)>=0.005)
  validateStocktakes([header],scope);validateStocktakeLines(lines,header)
  writeInventoryStorage([[stocktakeKeys.headers,[...current.headers,header]],[stocktakeKeys.lines,[...current.lines,...lines]]],storage);return header
}
export function addPreviewStocktakeItem(id,itemId,scope,actor,storage=globalThis.localStorage){
  const current=state(scope,storage);const header=draft(current,id,scope);const item=current.items.find(row=>row.id===itemId&&row.status==='启用');if(!item)throw new Error('请选择本账套启用存货')
  if(current.lines.some(row=>row.stocktakeId===header.id&&row.inventoryItemId===item.id))throw new Error('该存货已在盘点单中')
  const sources=warehouseSources(current,scope,header.warehouseId,header.stocktakeDate);const line=snapshot(header,item,sources);validateStocktakeLines([line],header)
  writeInventoryStorage([[stocktakeKeys.lines,[...current.lines,line]],[stocktakeKeys.headers,current.headers.map(row=>row.id===header.id?{...row,updatedBy:actor,updatedAt:new Date().toISOString()}:row)]],storage);return line
}
export function countPreviewStocktake(id,input,scope,actor,storage=globalThis.localStorage){
  const current=state(scope,storage);const line=current.lines.find(row=>row.id===id&&row.companyId===scope.companyId);if(!line)throw new Error('盘点明细不属于当前账套')
  const header=draft(current,line.stocktakeId,scope);const calculated=stocktakeVariance(line,input.actualQuantity,input.actualUnitCost)
  const reason=input.reason.trim()||null;if(Math.abs(calculated.varianceQuantity)>stocktakeEpsilon&&!reason)throw new Error('存在盘盈/盘亏时须填写差异原因')
  const now=new Date().toISOString();const result={...line,actualQuantity:Number(input.actualQuantity),actualUnitCost:calculated.unitCost,varianceQuantity:calculated.varianceQuantity,varianceAmount:calculated.varianceAmount,reason,updatedAt:now}
  validateStocktakeLines([result],header)
  writeInventoryStorage([[stocktakeKeys.lines,current.lines.map(row=>row.id===id?result:row)],[stocktakeKeys.headers,current.headers.map(row=>row.id===header.id?{...row,updatedBy:actor,updatedAt:now}:row)]],storage);return result
}
export function voidPreviewStocktake(id,scope,actor,storage=globalThis.localStorage){const current=state(scope,storage);const header=draft(current,id,scope);const now=new Date().toISOString();const result={...header,status:'已作废',voidedAt:now,voidedBy:actor,updatedBy:actor,updatedAt:now};writeInventoryStorage([[stocktakeKeys.headers,current.headers.map(row=>row.id===id?result:row)]],storage);return result}
export function confirmPreviewStocktake(id,scope,adjustmentCode,subjects,words,actor,storage=globalThis.localStorage){
  const current=state(scope,storage);const header=draft(current,id,scope);const lines=validateStocktakeLines(current.lines.filter(row=>row.stocktakeId===id&&row.companyId===scope.companyId),header)
  if(!lines.length||lines.some(row=>row.actualQuantity===null))throw new Error('全部明细须录入实盘数量后才能确认')
  const sources=warehouseSources(current,scope,header.warehouseId,header.stocktakeDate)
  if(!header.sourceSignature||header.sourceSignature!==signature(sources))throw new Error('库存快照已变化或不完整，请作废并重新盘点')
  const currentItems=current.items.filter(item=>{const book=balance(sources,item.id);return book.quantity>stocktakeEpsilon||book.amount!==0})
  if(currentItems.some(item=>!lines.some(row=>row.inventoryItemId===item.id)))throw new Error('仓库存货项目已变化，请重新盘点')
  for(const line of lines){const book=balance(sources,line.inventoryItemId);if(Math.abs(book.quantity-line.bookQuantity)>stocktakeEpsilon||money(book.amount)!==money(line.bookAmount))throw new Error('账面库存已变化，请重新盘点');if(Math.abs(line.varianceQuantity)>stocktakeEpsilon&&!line.reason?.trim())throw new Error('盘点差异原因缺失')}
  const affected=lines.filter(row=>Math.abs(row.varianceQuantity)>stocktakeEpsilon);const choices=selectableAccountSubjects(subjects,scope.companyId)
  const adjustment=choices.find(row=>row.code===adjustmentCode)
  if(affected.length&&!adjustment)throw new Error('请选择本账套已启用的末级盘点差异科目')
  const now=new Date().toISOString();const entries=new Map();const movements=[];const linked=new Map()
  const entry=(account,direction,amount)=>{const key=JSON.stringify([account.code,direction]);const old=entries.get(key);const total=new Decimal(old?.amount||0).plus(amount);if(total.gte(1e11))throw new Error('盘点凭证金额须小于一千亿元，请拆分盘点批次');entries.set(key,{account_code:account.code,account_name:account.name,direction,amount:total.toNumber(),summary:'库存盘点差异调整 '+header.stocktakeNo})}
  for(const line of affected){
    const account=choices.find(row=>row.code===codeOf(line.inventorySubject));if(!account||account.code===adjustment.code)throw new Error('存货科目无效、非末级或与差异科目相同')
    const gain=line.varianceQuantity>0;const amount=Math.abs(line.varianceAmount);const quantity=Math.abs(line.varianceQuantity);const movementId=crypto.randomUUID()
    movements.push({id:movementId,companyId:scope.companyId,period:scope.period,movementDate:header.stocktakeDate,billNo:header.stocktakeNo+'-'+String(movements.length+1).padStart(3,'0'),movementType:gain?'盘盈入库':'盘亏出库',inventoryName:line.itemName,warehouse:header.warehouseName,warehouseId:header.warehouseId,counterparty:null,unit:line.unit,quantity,amount,inventoryItemId:line.inventoryItemId,direction:gain?'inbound':'outbound',unitCost:new Decimal(amount).div(quantity).toDecimalPlaces(6).toNumber(),confirmedAt:now,sourceDocument:'盘点单 '+header.stocktakeNo,status:'已核验',createdAt:now,updatedAt:now});linked.set(line.id,movementId)
    entry(account,gain?'debit':'credit',amount);entry(adjustment,gain?'credit':'debit',amount)
  }
  const debitTotal=[...entries.values()].filter(row=>row.direction==='debit').reduce((sum,row)=>sum.plus(row.amount),new Decimal(0));if(debitTotal.gte(1e11))throw new Error('盘点凭证合计须小于一千亿元，请拆分盘点批次')
  const vouchers=readInventoryArray(stocktakeKeys.vouchers,storage);if(vouchers.some(row=>!text(row.id)||!text(row.company_id))||new Set(vouchers.map(row=>row.id)).size!==vouchers.length)throw new Error('凭证来源标识无效或重复')
  let voucher=null
  if(affected.length){const word=words.filter(row=>row.company_id===scope.companyId&&row.is_enabled===1).sort((a,b)=>a.word_code.localeCompare(b.word_code))[0];if(!word)throw new Error('当前账套没有启用凭证字')
    const sequence=Math.max(0,...vouchers.filter(row=>row.company_id===scope.companyId&&row.period_id===scope.periodId).map(row=>Number(row.sequence_num)||0))+1
    voucher=createBrowserPreviewVoucher({input:{company_id:scope.companyId,period_id:scope.periodId,voucher_word_id:word.id,voucher_number:word.word_name+'字第'+String(sequence).padStart(3,'0')+'号',voucher_date:header.stocktakeDate,summary:'库存盘点差异调整 '+header.stocktakeNo,reference_number:header.stocktakeNo,created_by:actor,entries:[...entries.values()]},vouchers,now:new Date(now)})
  }
  const result={...header,status:'已确认',voucherId:voucher?.id||null,confirmedAt:now,confirmedBy:actor,updatedBy:actor,updatedAt:now}
  writeInventoryStorage([[stocktakeKeys.movements,[...current.movements,...movements]],[stocktakeKeys.lines,current.lines.map(row=>linked.has(row.id)?{...row,movementId:linked.get(row.id),updatedAt:now}:row)],[stocktakeKeys.vouchers,voucher?[...vouchers,voucher]:vouchers],[stocktakeKeys.headers,current.headers.map(row=>row.id===id?result:row)]],storage);return result
}
