import DecimalLibrary from 'decimal.js'
import { validateCurrencyCollection } from './browserPreviewCurrencies.js'
import { readPreviewCurrencies } from './browserPreviewCurrencies.js'
import { readAccountStorage } from './browserPreviewAccounts.js'
import { browserPreviewAccountAuxiliaryLinks, browserPreviewAuxiliaryCategories, browserPreviewAuxiliaryItems } from './browserPreviewAuxiliary.js'
import { dimensionIssue, dimensionPreviewContext, readDimensionPreview } from './currencyDimensionWorkflow.js'

const Decimal = DecimalLibrary.clone({ precision:48 })
export const foreignOpeningStorageKey = 'accounting-preview-currency-openings-v1'
const text = value => typeof value==='string'&&Boolean(value.trim())
const stable = value => Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value
const equal = (a,b) => JSON.stringify(stable(a))===JSON.stringify(stable(b))
function number(value,label,places=2,limit='999999999999.99') {
  if(!['string','number'].includes(typeof value)||String(value).trim()==='')throw new Error(label+'不能为空')
  let amount
  try{amount=new Decimal(value)}catch{throw new Error(label+'无效')}
  if(!amount.isFinite()||amount.decimalPlaces()>places||amount.abs().gt(limit))throw new Error(label+'精度或范围无效')
  return amount
}
const base = value => number(value,'本币余额')
const original = value => number(value,'原币余额',6,'999999999.999999')
function array(storage,key,label) {
  let value
  try{value=JSON.parse(storage.getItem(key)||'[]')}catch{throw new Error(label+'资料损坏或无法读取')}
  if(!Array.isArray(value))throw new Error(label+'资料不是列表')
  return value
}
function validateSets(rows) {
  const ids=new Set(),scopes=new Set()
  for(const set of rows) {
    if(!set||!['id','company_id','period_id','account_code','base_currency_id','source','created_at','updated_at','updated_by'].every(key=>text(set[key]))||!Number.isSafeInteger(set.version)||set.version<1||!Array.isArray(set.allocations)||set.allocations.length>1000)throw new Error('外币期初原定义无效')
    base(set.base_currency_balance)
    const scope=set.company_id+'\0'+set.period_id+'\0'+set.account_code, currencies=new Set()
    if(ids.has(set.id)||scopes.has(scope))throw new Error('外币期初原定义重复')
    ids.add(set.id);scopes.add(scope)
    for(const line of set.allocations) {
      if(!line||!text(line.id)||line.set_id!==set.id||line.company_id!==set.company_id||!text(line.currency_id)||currencies.has(line.currency_id))throw new Error('外币期初币种行无效或重复')
      currencies.add(line.currency_id);original(line.original_balance);base(line.base_balance)
    }
  }
  return rows
}
export function readForeignOpeningPreview(storage,companyId,periodId) {
  return validateSets(array(storage,foreignOpeningStorageKey,'外币期初')).filter(row=>(!companyId||row.company_id===companyId)&&(!periodId||row.period_id===periodId))
}
export function validateForeignOpeningContext(context,companyId=context?.company_id,periodId=context?.period_id) {
  if(!context||context.company_id!==companyId||context.period_id!==periodId||!text(context.opening_period_id)||!Array.isArray(context.controls)||!Array.isArray(context.sets)||!['open','closed'].includes(context.period_status))throw new Error('外币期初范围不属于当前账套或账期')
  validateCurrencyCollection(context.currencies,companyId)
  const bases=context.currencies.filter(row=>row.is_base===1)
  if(bases.length!==1||!equal(context.base_currency,bases[0]))throw new Error('本位币原定义无效')
  const accounts=new Set()
  for(const row of context.controls) {
    if(!row?.account||row.account.company_id!==companyId||!text(row.account.code)||accounts.has(row.account.code)||!text(row.initial_id))throw new Error('财务期初控制资料无效')
    accounts.add(row.account.code)
    const debit=base(row.opening_debit),credit=base(row.opening_credit)
    if(debit.lt(0)||credit.lt(0)||debit.gt(0)&&credit.gt(0))throw new Error('财务期初控制余额无效')
  }
  validateSets(context.sets)
  if(context.sets.some(row=>row.company_id!==companyId||row.period_id!==periodId||row.base_currency_id!==context.base_currency.id||row.allocations.some(line=>!context.currencies.some(currency=>currency.id===line.currency_id&&currency.is_base===0))))throw new Error('外币期初币种引用或范围已变化')
  return context
}
export function foreignOpeningDifference(set,control) {
  const net=base(set.base_currency_balance).plus(set.allocations.reduce((sum,line)=>sum.plus(base(line.base_balance)),new Decimal(0)))
  if(!control)return null
  return net.minus(base(control.opening_debit).minus(base(control.opening_credit))).toNumber()
}
export function foreignOpeningInput(draft,context,expectedSet=null) {
  validateForeignOpeningContext(context)
  if(context.period_id!==context.opening_period_id)throw new Error('只能在账套启用期间登记外币期初')
  if(context.period_status!=='open')throw new Error('已结账期间不能修改外币期初')
  const control=context.controls.find(row=>row.account.code===draft.accountCode)
  if(!control)throw new Error('请先登记该科目的财务期初')
  if(control.account.is_enabled!==1||control.account.is_detail!==1)throw new Error('请选择已启用末级科目')
  const current=context.sets.find(row=>row.account_code===draft.accountCode)
  if(!equal(expectedSet,current??null))throw new Error('外币期初原定义已变化，请刷新核对')
  if(context.financial_finalized_at&&current)throw new Error('外币期初已随财务期初确认锁定')
  if(!Array.isArray(draft.allocations)||draft.allocations.length>1000)throw new Error('外币期初币种行无效或超过1000行')
  const ids=new Set(),currencies=[]
  const allocations=draft.allocations.map(row=>{
    const currency=context.currencies.find(item=>item.id===row.currencyId&&item.is_base===0)
    if(!currency)throw new Error('外币币种不存在或为本位币')
    if(ids.has(currency.id))throw new Error('外币币种不能重复')
    ids.add(currency.id);currencies.push(currency)
    return {currency_id:currency.id,original_balance:original(row.originalBalance).toNumber(),base_balance:base(row.baseBalance).toNumber()}
  }).sort((a,b)=>a.currency_id.localeCompare(b.currency_id))
  const source=draft.source===expectedSet?.source?draft.source:draft.source.trim()
  if(!text(source)||[...source].length>200)throw new Error('请填写期初来源，最多200字')
  const balance=base(draft.baseCurrencyBalance)
  if(allocations.reduce((sum,row)=>sum.plus(base(row.base_balance).abs()),balance.abs()).gt('999999999999.99'))throw new Error('本币分配合计超出范围')
  const row={company_id:context.company_id,period_id:context.period_id,account_code:draft.accountCode,base_currency_id:context.base_currency.id,base_currency_balance:balance.toNumber(),source,allocations}
  const difference=foreignOpeningDifference(row,control)
  if(difference!==0)throw new Error('外币期初本币分配与财务期初不一致，差额 '+new Decimal(difference).toFixed(2))
  return {...row,expected_set:expectedSet,expected_control:control,expected_base_currency:context.base_currency,expected_currencies:currencies.sort((a,b)=>a.id.localeCompare(b.id)),expected_finalized_at:context.financial_finalized_at??null}
}
export function validateForeignOpeningReceipt(input,saved,old) {
  try {
    validateSets([saved])
    for(const key of ['company_id','period_id','account_code','base_currency_id','base_currency_balance','source'])if(!equal(input[key],saved[key]))throw new Error()
    const values=rows=>rows.map(({currency_id,original_balance,base_balance})=>({currency_id,original_balance,base_balance})).sort((a,b)=>a.currency_id.localeCompare(b.currency_id))
    if(!equal(values(input.allocations),values(saved.allocations))||saved.version!==(old?.version??0)+1||old&&(saved.id!==old.id||saved.created_at!==old.created_at))throw new Error()
    return saved
  }catch{const error=new Error('外币期初保存回读不一致，请核对实际资料，勿重复保存');error.name='CurrencyReceiptError';throw error}
}
export function foreignOpeningDeletionInput(set,context) {
  validateForeignOpeningContext(context)
  if(context.financial_finalized_at)throw new Error('外币期初已确认锁定')
  if(context.period_status!=='open'||context.period_id!==context.opening_period_id)throw new Error('已结账或非启用期间不能删除')
  const control=context.controls.find(row=>row.account.code===set.account_code)
  if(!control)throw new Error('财务期初控制资料缺失')
  return {...set,expected_set:set,expected_control:control,expected_base_currency:context.base_currency,expected_currencies:set.allocations.map(line=>context.currencies.find(row=>row.id===line.currency_id)),expected_finalized_at:context.financial_finalized_at??null}
}
export function persistForeignOpeningPreview(storage,input,context,old,{remove=false}={}) {
  validateForeignOpeningContext(context)
  const all=validateSets(array(storage,foreignOpeningStorageKey,'外币期初')),current=all.find(row=>row.company_id===input.company_id&&row.period_id===input.period_id&&row.account_code===input.account_code)
  if(!equal(old,current??null))throw new Error('外币期初原定义已变化，请刷新核对')
  if(context.financial_finalized_at&&current)throw new Error('外币期初已确认锁定')
  if(!equal(input.expected_control,context.controls.find(row=>row.account.code===input.account_code))||!equal(input.expected_base_currency,context.base_currency)||(input.expected_finalized_at??null)!==(context.financial_finalized_at??null))throw new Error('财务期初或本位币原定义已变化')
  let saved
  if(remove) {if(!old)throw new Error('缺少外币期初原定义');if(context.period_status!=='open'||context.period_id!==context.opening_period_id)throw new Error('已结账或非启用期间不能删除');if(readDimensionPreview(storage,input.company_id,input.period_id,input.account_code))throw new Error('请先删除辅助原币期初分配')}
  else {
    const checked=foreignOpeningInput({accountCode:input.account_code,baseCurrencyBalance:String(input.base_currency_balance),source:input.source,allocations:input.allocations.map(line=>({currencyId:line.currency_id,originalBalance:String(line.original_balance),baseBalance:String(line.base_balance)}))},{...context,sets:all.filter(row=>row.company_id===context.company_id&&row.period_id===context.period_id)},old)
    if(!equal(checked.expected_currencies,input.expected_currencies))throw new Error('外币原定义已变化')
    const {expected_set,expected_control,expected_base_currency,expected_currencies,expected_finalized_at,...fields}=checked, now=new Date().toISOString(), id=current?.id||crypto.randomUUID()
    saved={...current,...fields,id,version:(current?.version??0)+1,created_at:current?.created_at||now,updated_at:now,updated_by:'本机预览',allocations:fields.allocations.map(line=>({...current?.allocations.find(row=>row.currency_id===line.currency_id),...line,id:current?.allocations.find(row=>row.currency_id===line.currency_id)?.id||crypto.randomUUID(),set_id:id,company_id:context.company_id}))}
    validateForeignOpeningReceipt(checked,saved,old)
  }
  const raw=JSON.stringify(all.filter(row=>row.id!==current?.id).concat(saved?[saved]:[]))
  storage.setItem(foreignOpeningStorageKey,raw)
  if(storage.getItem(foreignOpeningStorageKey)!==raw){const error=new Error('外币期初存储回读不一致，请核对实际资料');error.name='CurrencyReceiptError';throw error}
  return saved??null
}

export function foreignOpeningPreviewContext(storage,{company,period,accounts,currencies}) {
  if(!company||!period||period.company_id!==company.id)throw new Error('期初范围不属于当前账套')
  const records=array(storage,'accounting-preview-initial-balances-v2','财务期初'), finals=array(storage,'accounting-preview-initial-balance-finalizations-v1','财务期初确认')
  const label=period.start_date.slice(0,7), final=finals.find(row=>row.companyId===company.id&&row.period===label)
  if(final&&!text(final.finalizedAt))throw new Error('财务期初确认资料无效')
  const openingLabel=company.enable_year&&company.enable_month?String(company.enable_year)+'-'+String(company.enable_month).padStart(2,'0'):[...records.filter(row=>row.companyId===company.id).map(row=>row.period),...finals.filter(row=>row.companyId===company.id).map(row=>row.period)].sort()[0]||label
  const controls=records.filter(row=>row.companyId===company.id&&row.period===label).map(row=>{
    const account=accounts.find(account=>account.company_id===company.id&&account.code===row.accountCode)
    if(!account)throw new Error('财务期初科目资料缺失')
    return {account,initial_id:company.id+'\0'+label+'\0'+row.accountCode,opening_debit:row.openingDebit,opening_credit:row.openingCredit,updated_at:row.updatedAt??null,financial_source:final?'confirmed_preview':'draft'}
  })
  return validateForeignOpeningContext({company_id:company.id,period_id:period.id,opening_period_id:openingLabel===label?period.id:'other',opening_period_label:openingLabel,period_status:period.status,financial_finalized_at:final?.finalizedAt??null,base_currency:currencies.find(row=>row.is_base===1),currencies,controls,sets:readForeignOpeningPreview(storage,company.id,period.id)})
}
export async function readForeignOpeningContext(companyId,periodId,invoke,{storage,...options}={}) {
  const context=storage?foreignOpeningPreviewContext(storage,options):await invoke('get_currency_opening_context',{companyId,periodId})
  return validateForeignOpeningContext(context,companyId,periodId)
}
export function assertForeignOpeningPreviewReconciled(storage,companyId,periodId,periodLabel,records) {
  const sets=readForeignOpeningPreview(storage,companyId,periodId)
  for(const set of sets) {
    const record=records.find(row=>row.companyId===companyId&&row.period===periodLabel&&row.accountCode===set.account_code)
    if(!record||foreignOpeningDifference(set,{opening_debit:record.openingDebit,opening_credit:record.openingCredit})!==0)throw new Error('外币期初分配尚未与财务期初一致')
    const links=browserPreviewAccountAuxiliaryLinks(companyId,set.account_code,storage)
    if(links.length){
      const accounts=readAccountStorage(storage),currencies=readPreviewCurrencies(storage,companyId),account=accounts.find(a=>a.company_id===companyId&&a.code===set.account_code)
      if(!account)throw new Error('外币期初科目资料缺失')
      const parent={company_id:companyId,period_id:periodId,opening_period_id:periodId,period_status:'open',financial_finalized_at:null,base_currency:currencies.find(r=>r.is_base===1),currencies,sets,controls:[{account,initial_id:companyId+'\0'+periodLabel+'\0'+set.account_code,opening_debit:record.openingDebit,opening_credit:record.openingCredit,updated_at:record.updatedAt??null,financial_source:'draft'}]}
      const context=dimensionPreviewContext(storage,parent,set.account_code,browserPreviewAuxiliaryCategories(companyId,storage),links,browserPreviewAuxiliaryItems(companyId,storage)),issue=dimensionIssue(context)
      if(issue)throw new Error(issue)
    }
  }
}
