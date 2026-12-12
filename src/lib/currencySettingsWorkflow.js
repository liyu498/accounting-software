import Decimal from 'decimal.js'
import { currencyPreviewStorageKey, readPreviewCurrencies, validateCurrencyCollection } from './browserPreviewCurrencies.js'
import { readForeignOpeningPreview } from './currencyOpeningWorkflow.js'

export const closingRateStorageKey = 'accounting-preview-currency-closing-rates-v1'
const currencyKeys = ['id','company_id','code','name','exchange_rate','is_base']
const closingKeys = ['id','company_id','period_id','currency_id','exchange_rate','rate_date','source','version','created_at','updated_at','updated_by']
const text = value => typeof value === 'string' && Boolean(value.trim())
const same = (a,b,keys) => keys.every(key => (a?.[key]??null)===(b?.[key]??null))
const preserve = (value,old) => value===old ? old : value.trim()
function originalMatches(old,current,keys) { if (!old || !current || !same(old,current,keys)) throw new Error('原定义已变化或缺失，请刷新核对') }
function readArray(storage,key,label) {
  let rows
  try { rows=JSON.parse(storage.getItem(key)||'[]') } catch { throw new Error(`${label}资料损坏或无法读取`) }
  if(!Array.isArray(rows)) throw new Error(`${label}资料不是列表`)
  return rows
}
function validateRate(value) {
  if(!['string','number'].includes(typeof value) || String(value).trim()==='') throw new Error('汇率不能为空')
  let rate
  try { rate=new Decimal(value) } catch { throw new Error('汇率无效') }
  if(!rate.isFinite() || !rate.gt(0) || rate.gt(1000000) || rate.decimalPlaces()>8) throw new Error('汇率须大于零、不超过1000000且最多8位小数')
  return rate.toNumber()
}
function basePolicy(row,original,rows) {
  const owned=rows.filter(item=>item.company_id===row.company_id)
  if(original && (original.is_base!==row.is_base || original.is_base===1 && original.code!==row.code)) throw new Error('本位币身份变更需要独立迁移，不能直接切换币种档案')
  if(row.is_base===1 && row.exchange_rate!==1) throw new Error('本位币汇率必须为1')
  if(!original && row.is_base===1 && (owned.length || row.code!=='CNY')) throw new Error('本位币不能直接切换；空账套仅可初始化CNY')
  if(row.is_base===0 && owned.filter(item=>item.is_base===1).length!==1) throw new Error('本位币资料缺失或重复，请先核对原定义')
}
export function currencySettingsInput(draft,companyId,rows,original=null) {
  if(!text(companyId) || original && original.company_id!==companyId) throw new Error('币种不属于当前账套')
  const code=preserve(draft.code,original?.code), name=preserve(draft.name,original?.name)
  const normalized=code===original?.code ? code : code.toUpperCase()
  if(!/^[A-Za-z]{3,12}$/.test(normalized.trim()) || !name.trim() || [...name].length>200) throw new Error('币种编码须为3至12位字母，名称不能为空且不超过200字')
  const row={company_id:companyId,code:normalized,name,exchange_rate:validateRate(draft.rate),is_base:draft.isBase?1:0}
  basePolicy(row,original,rows)
  if(rows.some(item=>item.company_id===companyId && item.id!==original?.id && item.code.trim().toUpperCase()===row.code.trim().toUpperCase())) throw new Error('币种编码已存在')
  return {...row,expected_currency:original}
}
function validDate(value) { try { return /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value } catch { return false } }
export function closingRateInput(draft,companyId,period,currencies,original=null) {
  if(!period || period.company_id!==companyId || !text(period.id)) throw new Error('汇率账期不存在或不属于当前账套')
  if(period.status!=='open') throw new Error('账期已结账，不能修改期末汇率')
  const currency=currencies.find(row=>row.company_id===companyId && row.id===draft.currencyId && row.is_base===0)
  if(!currency) throw new Error('请选择当前账套的外币币种')
  const bases=currencies.filter(row=>row.company_id===companyId&&row.is_base===1)
  if(bases.length!==1)throw new Error('本位币资料缺失或重复，请先核对')
  if(!validDate(draft.rateDate) || draft.rateDate<period.start_date || draft.rateDate>period.end_date) throw new Error('汇率来源日期必须是本账期内有效日期')
  const source=preserve(draft.source,original?.source)
  if(!source.trim() || [...source].length>200) throw new Error('请填写汇率来源，最多200字')
  return {company_id:companyId,period_id:period.id,currency_id:draft.currencyId,exchange_rate:validateRate(draft.rate),rate_date:draft.rateDate,source,expected_rate:original,expected_currency:currency,expected_base_currency:bases[0]}
}
function validateClosingCollection(rows) {
  const ids=new Set(), scopes=new Set()
  for(const row of rows) {
    if(!row || !['id','company_id','period_id','currency_id','source','updated_by','created_at','updated_at'].every(key=>text(row[key])) || !validDate(row.rate_date) || !Number.isSafeInteger(row.version) || row.version<1) throw new Error('期末汇率资料无效')
    validateRate(row.exchange_rate)
    const scope=row.company_id+'\0'+row.period_id+'\0'+row.currency_id
    if(ids.has(row.id)||scopes.has(scope)) throw new Error('期末汇率重复')
    ids.add(row.id);scopes.add(scope)
  }
  return rows
}
export function readClosingRatesPreview(storage,companyId,periodId=null) {
  return validateClosingCollection(readArray(storage,closingRateStorageKey,'期末汇率')).filter(row=>(!companyId || row.company_id===companyId) && (!periodId || row.period_id===periodId))
}
export function currencyPreviewReferences(storage,row) {
  const refs={voucher_entries:0,template_entries:0,closing_rates:0,opening_allocations:0,external_rows:0}
  for(const voucher of readArray(storage,'accounting-preview-vouchers-v1','凭证')) {
    if(!Array.isArray(voucher.entries)) {if((voucher.company_id??voucher.companyId)===row.company_id)throw new Error('凭证引用无法核对');continue}
    refs.voucher_entries+=voucher.entries.filter(entry=>entry.currency_id===row.id).length
  }
  for(const value of readArray(storage,'accounting-preview-voucher-templates-v1','模板')) {
    const header=value.template??value
    let entries
    try { entries=typeof header.entries_json==='string'?JSON.parse(header.entries_json):value.entries } catch { if(header.company_id===row.company_id)throw new Error('模板引用资料损坏');continue }
    if(!Array.isArray(entries)||entries.some(entry=>!entry||typeof entry!=='object'||Array.isArray(entry)||entry.currency_id!=null&&!text(entry.currency_id))) {if(header.company_id===row.company_id)throw new Error('模板引用无法核对');continue}
    refs.template_entries+=entries.filter(entry=>entry.currency_id===row.id).length
  }
  refs.closing_rates=readClosingRatesPreview(storage,null).filter(rate=>rate.currency_id===row.id).length
  refs.opening_allocations=readForeignOpeningPreview(storage,null,null).reduce((sum,set)=>sum+Number(set.base_currency_id===row.id)+set.allocations.filter(line=>line.currency_id===row.id).length,0)
  return refs
}
const used = refs => Object.values(refs).some(value=>value>0)
export async function readCurrencySettings(companyId,invoke,{storage}={}) {
  let bundle
  if(storage) {
    const currencies=readPreviewCurrencies(storage,companyId)
    const usage=currencies.map(row=>{try{return {currency_id:row.id,references:currencyPreviewReferences(storage,row),error:null}}catch(error){return {currency_id:row.id,references:null,error:String(error)}}})
    bundle={currencies,usage}
  } else bundle=await invoke('get_currency_settings',{companyId})
  validateCurrencyCollection(bundle?.currencies,companyId)
  if(!Array.isArray(bundle.usage)||bundle.usage.length!==bundle.currencies.length||new Set(bundle.usage.map(row=>row.currency_id)).size!==bundle.usage.length||bundle.usage.some(row=>!bundle.currencies.some(currency=>currency.id===row.currency_id)||!(row.error?text(row.error)&&row.references===null:row.references&&['voucher_entries','template_entries','closing_rates','opening_allocations','external_rows'].every(key=>Number.isSafeInteger(row.references[key])&&row.references[key]>=0)))) throw new Error('币种引用核对资料无效')
  return bundle
}
export async function readClosingRates(companyId,period,invoke,{storage,currencies}={}) {
  if(!period || period.company_id!==companyId) throw new Error('汇率账期不属于当前账套')
  const rows=storage?readClosingRatesPreview(storage,companyId,period.id):await invoke('get_currency_closing_rates',{companyId,periodId:period.id})
  if(!Array.isArray(rows) || rows.some(row=>row.company_id!==companyId || row.period_id!==period.id)) throw new Error('期末汇率不属于当前账套或账期')
  validateClosingCollection(rows)
  validateCurrencyCollection(currencies,companyId)
  if(rows.some(row=>!currencies.some(currency=>currency.id===row.currency_id&&currency.is_base===0))) throw new Error('期末汇率引用的外币币种缺失或身份已变化，请核对')
  return rows
}
function writeOnce(storage,key,rows) {
  const raw=JSON.stringify(rows)
  storage.setItem(key,raw)
  if(storage.getItem(key)!==raw) {const error=new Error('保存回读不一致，请刷新核对实际资料，勿重复保存');error.name='CurrencyReceiptError';throw error}
}
export function validateCurrencyReceipt(expected,saved) {
  try { validateCurrencyCollection([saved],expected.company_id);if(!same(expected,saved,currencyKeys.filter(key=>key!=='id'))||expected.id&&expected.id!==saved.id)throw new Error();return saved }
  catch {const error=new Error('币种保存回读不一致，请刷新核对实际资料，勿重复保存');error.name='CurrencyReceiptError';throw error}
}
export function validateClosingReceipt(input,saved,original) {
  try { validateClosingCollection([saved]);if(!same(input,saved,['company_id','period_id','currency_id','exchange_rate','rate_date','source'])||saved.version!==(original?.version??0)+1||original&&(saved.id!==original.id||saved.created_at!==original.created_at))throw new Error();return saved }
  catch {const error=new Error('期末汇率保存回读不一致，请刷新核对实际资料，勿重复保存');error.name='CurrencyReceiptError';throw error}
}
export function persistCurrencyDefinitionPreview(storage,input,original,{remove=false}={}) {
  const all=validateCurrencyCollection(readArray(storage,currencyPreviewStorageKey,'币种')),index=all.findIndex(row=>row.id===original?.id)
  if(original) originalMatches(original,all[index],currencyKeys)
  if(remove) {
    if(original.is_base===1) throw new Error('本位币不能删除')
    if(used(currencyPreviewReferences(storage,original))) throw new Error('币种仍被凭证、模板或汇率引用，不能删除')
    const next=all.filter((_,i)=>i!==index);writeOnce(storage,currencyPreviewStorageKey,next);return null
  }
  const values=currencySettingsInput({code:input.code,name:input.name,rate:String(input.exchange_rate),isBase:input.is_base===1},input.company_id,all,original)
  if(original && original.code!==values.code && used(currencyPreviewReferences(storage,original))) throw new Error('币种已有引用，不能直接改码')
  if(!original && values.is_base===1) {
    if(readArray(storage,'accounting-preview-vouchers-v1','凭证').some(row=>row.company_id===input.company_id)||readArray(storage,'accounting-preview-initial-balances-v2','期初').some(row=>row.companyId===input.company_id)) throw new Error('存在历史凭证或期初，本位币初始化需单独核对')
  }
  const {expected_currency,...fields}=values
  const saved={...(original?all[index]:{}),...fields,id:original?.id??crypto.randomUUID()}
  const next=original?all.map((row,i)=>i===index?saved:row):[...all,saved]
  validateCurrencyCollection(next);writeOnce(storage,currencyPreviewStorageKey,next)
  return validateCurrencyReceipt(saved,saved)
}
export function persistClosingRatePreview(storage,input,original,{period,actor,remove=false}) {
  const currencies=readPreviewCurrencies(storage,input.company_id)
  originalMatches(input.expected_currency,currencies.find(row=>row.id===input.currency_id),currencyKeys)
  originalMatches(input.expected_base_currency,currencies.find(row=>row.is_base===1),currencyKeys)
  if(currencies.filter(row=>row.is_base===1).length!==1) throw new Error('本位币资料缺失，请先核对')
  const checked=closingRateInput({currencyId:input.currency_id,rate:String(input.exchange_rate),rateDate:input.rate_date,source:input.source},input.company_id,period,currencies,original)
  const all=validateClosingCollection(readArray(storage,closingRateStorageKey,'期末汇率')),current=all.find(row=>row.company_id===input.company_id&&row.period_id===input.period_id&&row.currency_id===input.currency_id)
  if(original) originalMatches(original,current,closingKeys)
  else if(current) throw new Error('本账期汇率已登记，请刷新核对原定义')
  if(remove) {if(!original)throw new Error('缺少汇率原定义');writeOnce(storage,closingRateStorageKey,all.filter(row=>row.id!==current.id));return null}
  const {expected_rate,expected_currency,expected_base_currency,...fields}=checked,now=new Date().toISOString()
  const saved={...current,...fields,id:current?.id??crypto.randomUUID(),version:(current?.version??0)+1,created_at:current?.created_at??now,updated_at:now,updated_by:actor||'本机预览'}
  const next=current?all.map(row=>row.id===current.id?saved:row):[...all,saved]
  validateClosingCollection(next);writeOnce(storage,closingRateStorageKey,next)
  return validateClosingReceipt(checked,saved,original)
}
