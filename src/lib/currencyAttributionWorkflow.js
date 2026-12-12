import DecimalLibrary from 'decimal.js'
import {validateEndPeriod} from './periodEndWorkflow.js'
const Decimal=DecimalLibrary.clone({precision:48})
const text=v=>typeof v==='string'&&Boolean(v.trim())
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v
const equal=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b))
const amount=v=>{let n;try{if(!['string','number'].includes(typeof v)||String(v).trim()==='')throw Error();n=new Decimal(v)}catch{throw new Error('本币分配金额无效')}if(!n.isFinite()||n.isZero()||n.abs().gt('999999999999.99')||n.decimalPlaces()>2)throw new Error('本币分配须为非零金额且最多两位小数');return n}
export function currencyAttributionBasis(entry){const raw={...entry};for(const k of ['status','is_deleted','voucher_version','voucher_number'])delete raw[k];return JSON.stringify(stable(raw))}
export function effectiveCurrencyAttribution(source,entry){return(source.attributions||[]).filter(d=>d.entry_id===entry&&source.periods.some(p=>p.id===d.period_id&&p.start_date<=source.period.start_date)).sort((a,b)=>source.periods.find(p=>p.id===b.period_id).start_date.localeCompare(source.periods.find(p=>p.id===a.period_id).start_date))[0]??null}
function validateDefinition(source,entry,row){
  let basis;try{basis=JSON.parse(row.entry_basis_json)}catch{throw new Error('本币调整分录原定义损坏')}
  if(row.company_id!==source.company_id||row.entry_id!==entry.id||!Number.isSafeInteger(row.version)||row.version<1||!text(row.source)||[...row.source].length>200||!equal(basis,JSON.parse(currencyAttributionBasis(entry))))throw new Error('本币调整来源或原定义已变化，请核对实际分录')
  if(entry.currency_id!=null||entry.original_amount!=null||entry.exchange_rate!=null||!['approved','reversed'].includes(entry.status)||entry.is_deleted!==0)throw new Error('只能归属已记账的纯本币调整分录，不能覆盖原币资料')
  if(!Array.isArray(row.parts)||!row.parts.length||row.parts.length>100)throw new Error('本币调整至少需要一笔且最多100笔币种分配')
  const ids=new Set();let sum=new Decimal(0)
  for(const p of row.parts){if(p.attribution_id!==row.id||ids.has(p.currency_id)||!source.currencies.some(c=>c.id===p.currency_id&&c.company_id===source.company_id&&c.is_base===0))throw new Error('调整归属外币不存在、重复或不属于当前账套');ids.add(p.currency_id);sum=sum.plus(amount(p.base_amount))}
  if(!sum.eq(amount(entry.amount)))throw new Error('调整归属本币合计与原分录不一致')
}
export function resolvedCurrencyEntries(source){
  return source.entries.flatMap(entry=>{const row=effectiveCurrencyAttribution(source,entry.id);if(!row)return[{entry,carrying:false}];validateDefinition(source,entry,row);return row.parts.map(p=>({entry:{...entry,currency_id:p.currency_id,amount:p.base_amount,original_amount:0,exchange_rate:null},carrying:true}))})
}
export function currencyAttributionInput(draft,context,old){
  const source=context?.source;if(!source||!/^[a-f0-9]{64}$/.test(context.fingerprint))throw new Error('调整归属来源指纹无效')
  validateEndPeriod(source.period,source.company_id)
  if(source.period.status!=='open'||source.periods.some(p=>p.status==='closed'&&p.start_date>source.period.start_date))throw new Error('确认账期或后续账期已结账，不能改写调整归属')
  if(source.issues.length)throw new Error('账簿来源完整性尚未核对：'+source.issues.join('；'))
  const entry=source.entries.find(e=>e.id===draft.entryId),account=source.accounts.find(a=>a.code===entry?.account_code)
  if(!entry||!account||account.is_enabled!==1||account.is_detail!==1||source.accounts.some(a=>a.parent_code===account.code)||!['asset','liability'].includes(account.account_type))throw new Error('请选择当前账套启用的资产或负债末级分录')
  const policy=source.policies.filter(p=>p.account_code===account.code&&source.periods.some(t=>t.id===p.period_id&&t.start_date<=source.period.start_date)).sort((a,b)=>source.periods.find(t=>t.id===b.period_id).start_date.localeCompare(source.periods.find(t=>t.id===a.period_id).start_date))[0]
  if(policy?.classification!=='monetary')throw new Error('请先确认本期货币性项目口径')
  const own=(source.attributions||[]).find(d=>d.entry_id===entry.id&&d.period_id===source.period.id)??null
  if(!equal(own,old))throw new Error('本期调整归属原定义已变化')
  if((source.attributions||[]).some(d=>d.entry_id===entry.id&&source.periods.some(p=>p.id===d.period_id&&p.start_date>source.period.start_date)))throw new Error('已有后续调整归属，不允许追溯改写')
  if(!draft.confirmNoOriginalChange)throw new Error('须明确确认此调整不改变原币数量')
  const parts=draft.parts.map(p=>({currency_id:p.currencyId,base_amount:amount(p.baseAmount).toNumber()})),note=draft.source===old?.source?draft.source:draft.source?.trim()
  validateDefinition(source,entry,{id:'new',company_id:source.company_id,entry_id:entry.id,entry_basis_json:currencyAttributionBasis(entry),source:note,version:1,parts:parts.map(p=>({...p,attribution_id:'new'}))})
  return {company_id:source.company_id,period_id:source.period.id,entry_id:entry.id,source:note,confirms_no_original_change:true,parts,expected_definition:old,expected_fingerprint:context.fingerprint}
}
export function currencyAttributionDeleteInput(context,old){
  const s=context.source;if(!old||old.company_id!==s.company_id||old.period_id!==s.period.id||s.period.status!=='open'||s.periods.some(p=>p.status==='closed'&&p.start_date>s.period.start_date)||!equal((s.attributions||[]).find(d=>d.id===old.id),old)||(s.attributions||[]).some(d=>d.entry_id===old.entry_id&&s.periods.some(p=>p.id===d.period_id&&p.start_date>s.period.start_date)))throw new Error('本期调整归属已变化、锁定或不存在')
  return {company_id:s.company_id,period_id:s.period.id,entry_id:old.entry_id,source:old.source,confirms_no_original_change:true,parts:[],expected_definition:old,expected_fingerprint:context.fingerprint}
}
export function validateCurrencyAttributionReceipt(input,saved,old,entry){
  try{if(!saved||!entry||!text(saved.id)||!text(saved.updated_by)||!text(saved.created_at)||!text(saved.updated_at)||!equal(JSON.parse(saved.entry_basis_json),JSON.parse(currencyAttributionBasis(entry)))||['company_id','period_id','entry_id','source'].some(k=>saved[k]!==input[k])||saved.version!==(old?.version??0)+1||old&&(old.id!==saved.id||old.created_at!==saved.created_at)||new Set(saved.parts.map(p=>p.id)).size!==saved.parts.length||saved.parts.some(p=>!text(p.id)||p.attribution_id!==saved.id)||!equal([...input.parts].sort((a,b)=>a.currency_id.localeCompare(b.currency_id)),saved.parts.map(({currency_id,base_amount})=>({currency_id,base_amount})).sort((a,b)=>a.currency_id.localeCompare(b.currency_id))))throw Error();return saved}catch{const e=new Error('调整归属保存回读不一致，请核对实际资料，勿重复保存');e.name='CurrencyReceiptError';throw e}
}
