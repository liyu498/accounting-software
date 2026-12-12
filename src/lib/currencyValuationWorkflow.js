import DecimalLibrary from 'decimal.js'
import {resolvedCurrencyEntries} from './currencyAttributionWorkflow.js'
import { validateEndPeriod } from './periodEndWorkflow.js'
import { validateForeignCurrencyEntry } from './foreignCurrencyAmount.js'
import { foreignOpeningPreviewContext } from './currencyOpeningWorkflow.js'
import { dimensionIssue, dimensionPreviewContext } from './currencyDimensionWorkflow.js'
import { browserPreviewAccountAuxiliaryLinks, browserPreviewAuxiliaryCategories, browserPreviewAuxiliaryItems } from './browserPreviewAuxiliary.js'
import { readClosingRatesPreview } from './currencySettingsWorkflow.js'
const Decimal=DecimalLibrary.clone({precision:48})
export const valuationPolicyKey='accounting-preview-currency-account-policies-v1'
const text=v=>typeof v==='string'&&Boolean(v.trim())
const order=(a,b)=>a<b?-1:a>b?1:0
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v
export const valuationEqual=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b))
const decimal=(v,p=2)=>{let n;try{n=new Decimal(v)}catch{throw new Error('外币来源金额无效')}if(!n.isFinite()||n.decimalPlaces()>p||n.abs().gt(p===6?'999999999.999999':'999999999999.99'))throw new Error('外币来源金额精度或范围无效');return n}
export const valuationCombination=items=>JSON.stringify(items.map(i=>[i.auxiliary_category_id,i.auxiliary_item_id]).sort((a,b)=>order(a[0],b[0])))
export function effectiveValuationPolicy(policies,periods,period,account){
  return policies.filter(p=>p.account_code===account&&periods.some(t=>t.id===p.period_id&&t.start_date<=period.start_date)).sort((a,b)=>order(periods.find(p=>p.id===b.period_id).start_date,periods.find(p=>p.id===a.period_id).start_date))[0]??null
}
function validatePolicy(row){
  if(!row||!['id','company_id','period_id','account_code','source','balance_start_period_id','created_at','updated_at','updated_by'].every(k=>text(row[k]))||!Number.isSafeInteger(row.version)||row.version<1||[...row.source].length>200||!['registered','zero_inception'].includes(row.opening_mode))throw new Error('外币项目原定义无效')
  if(!((row.classification==='monetary'&&['profit_loss','manual'].includes(row.treatment))||(row.classification==='historical_cost'&&row.treatment==='none')||(row.classification==='manual_valuation'&&row.treatment==='manual')))throw new Error('外币项目分类或差额处理口径无效')
  return row
}
export function readValuationPolicies(storage){let rows;try{rows=JSON.parse(storage.getItem(valuationPolicyKey)||'[]')}catch{throw new Error('外币项目存储损坏或无法读取')}if(!Array.isArray(rows))throw new Error('外币项目资料不是列表');const ids=new Set(),scopes=new Set();for(const row of rows){validatePolicy(row);const k=JSON.stringify([row.company_id,row.period_id,row.account_code]);if(ids.has(row.id)||scopes.has(k))throw new Error('外币项目原定义重复');ids.add(row.id);scopes.add(k)}return rows}
export function validateValuationPolicyContext(context,company=context?.company_id,period=context?.period?.id){
  if(!context||context.company_id!==company||context.period?.id!==period||!Array.isArray(context.periods)||!Array.isArray(context.accounts)||!Array.isArray(context.policies)||!text(context.opening_period_id)||!context.periods.some(p=>p.id===context.opening_period_id))throw new Error('外币项目配置不属于当前账套或账期')
  for(const p of context.periods)validateEndPeriod(p,company)
  validateEndPeriod(context.period,company)
  if(!context.periods.some(p=>valuationEqual(p,context.period))||new Set(context.periods.map(p=>p.id)).size!==context.periods.length||new Set(context.periods.map(p=>p.start_date)).size!==context.periods.length||context.accounts.some(a=>a.company_id!==company)||new Set(context.accounts.map(a=>a.code)).size!==context.accounts.length)throw new Error('外币项目的科目或账期资料无效')
  const scopes=new Set()
  for(const p of context.policies){validatePolicy(p);const k=JSON.stringify([p.period_id,p.account_code]);if(p.company_id!==company||!context.accounts.some(a=>a.code===p.account_code)||!context.periods.some(t=>t.id===p.period_id)||!context.periods.some(t=>t.id===p.balance_start_period_id)||scopes.has(k))throw new Error('外币项目原定义范围无效或重复');scopes.add(k)}
  return context
}
export function valuationPolicyInput(draft,context,old=null){
  validateValuationPolicyContext(context)
  if(context.period.status!=='open'||context.periods.some(p=>p.status==='closed'&&p.start_date>context.period.start_date))throw new Error('已结账或后续账期已锁定，不能改写外币项目口径')
  const account=context.accounts.find(a=>a.code===draft.accountCode)
  if(!account||account.is_enabled!==1||account.is_detail!==1||context.accounts.some(a=>a.parent_code===account.code))throw new Error('请选择已启用结构末级科目')
  if(draft.classification==='monetary'&&!['asset','liability'].includes(account.account_type))throw new Error('货币性项目只支持资产或负债科目')
  if(!['asset','liability','equity'].includes(account.account_type))throw new Error('外币余额项目只支持资产、负债或权益科目')
  const own=context.policies.find(p=>p.period_id===context.period.id&&p.account_code===draft.accountCode)??null
  if(!valuationEqual(own,old))throw new Error('外币项目原定义已变化，请刷新核对')
  if(context.policies.some(p=>p.account_code===account.code&&context.periods.find(t=>t.id===p.period_id).start_date>context.period.start_date))throw new Error('已有后续期间配置，不能追溯改写生效口径')
  const source=draft.source===old?.source?draft.source:draft.source?.trim()
  const start=context.periods.find(p=>p.id===draft.balanceStartPeriodId)
  if(!start||start.start_date>context.period.start_date)throw new Error('余额起算期间无效')
  if(draft.openingMode==='registered'&&start.id!==context.opening_period_id)throw new Error('已登记期初必须从账套启用期间累计')
  const fields={company_id:context.company_id,period_id:context.period.id,account_code:account.code,classification:draft.classification,treatment:draft.treatment,opening_mode:draft.openingMode,balance_start_period_id:start.id,source}
  validatePolicy({...fields,id:'new',version:1,created_at:'new',updated_at:'new',updated_by:'new'})
  return {...fields,expected_policy:old,expected_effective:effectiveValuationPolicy(context.policies,context.periods,context.period,account.code),expected_period:context.period,expected_start_period:start,expected_account:account}
}
export function valuationPolicyDeletionInput(context,old){
  validateValuationPolicyContext(context)
  if(!old||old.period_id!==context.period.id||!valuationEqual(context.policies.find(p=>p.id===old.id),old))throw new Error('本期外币项目原定义已变化或缺失')
  if(context.period.status!=='open'||context.periods.some(p=>p.status==='closed'&&p.start_date>context.period.start_date)||context.policies.some(p=>p.account_code===old.account_code&&context.periods.find(t=>t.id===p.period_id).start_date>context.period.start_date))throw new Error('已结账或已有后续配置，不能删除本期口径')
  return {...old,expected_policy:old,expected_effective:effectiveValuationPolicy(context.policies,context.periods,context.period,old.account_code),expected_period:context.period,expected_start_period:context.periods.find(p=>p.id===old.balance_start_period_id),expected_account:context.accounts.find(a=>a.code===old.account_code)}
}
export function validateValuationPolicyReceipt(input,saved,old){try{validatePolicy(saved);if(['company_id','period_id','account_code','classification','treatment','opening_mode','balance_start_period_id','source'].some(k=>input[k]!==saved[k])||saved.version!==(old?.version??0)+1||old&&(saved.id!==old.id||saved.created_at!==old.created_at))throw new Error();return saved}catch{const e=new Error('外币项目保存回读不一致，请核对实际资料，勿重复保存');e.name='CurrencyReceiptError';throw e}}
export function persistValuationPolicyPreview(storage,input,context,old,{remove=false}={}){
  const all=readValuationPolicies(storage),current=all.find(p=>p.company_id===input.company_id&&p.period_id===input.period_id&&p.account_code===input.account_code)??null
  const actual={...context,policies:all.filter(p=>p.company_id===input.company_id)}
  if(!valuationEqual(old,current)||!valuationEqual(input.expected_policy,current)||!valuationEqual(input.expected_period,context.period)||!valuationEqual(input.expected_start_period,context.periods.find(p=>p.id===input.balance_start_period_id))||!valuationEqual(input.expected_account,context.accounts.find(a=>a.code===input.account_code))||!valuationEqual(input.expected_effective,effectiveValuationPolicy(actual.policies,actual.periods,actual.period,input.account_code)))throw new Error('外币项目原定义或生效口径已变化')
  if(remove)valuationPolicyDeletionInput(actual,old)
  else valuationPolicyInput({accountCode:input.account_code,classification:input.classification,treatment:input.treatment,openingMode:input.opening_mode,balanceStartPeriodId:input.balance_start_period_id,source:input.source},actual,old)
  if(input.opening_mode==='zero_inception'&&!remove)throw new Error('零余额启用须由桌面账簿核对历史来源，预览不代替确认')
  if(remove&&!old)throw new Error('缺少本期外币项目原定义')
  const now=new Date().toISOString(),saved=remove?null:{...old,...Object.fromEntries(['company_id','period_id','account_code','classification','treatment','opening_mode','balance_start_period_id','source'].map(k=>[k,input[k]])),id:old?.id||crypto.randomUUID(),version:(old?.version??0)+1,created_at:old?.created_at||now,updated_at:now,updated_by:'本机预览'}
  if(saved)validateValuationPolicyReceipt(input,saved,old)
  const raw=JSON.stringify(all.filter(p=>p.id!==old?.id).concat(saved?[saved]:[]));storage.setItem(valuationPolicyKey,raw)
  if(storage.getItem(valuationPolicyKey)!==raw){const e=new Error('外币项目存储回读不一致');e.name='CurrencyReceiptError';throw e}return saved
}
export function buildValuationPositions(source){
  validateValuationPolicyContext({company_id:source.company_id,period:source.period,periods:source.periods,accounts:source.accounts,policies:source.policies,opening_period_id:source.opening_period?.id})
  const currencies=new Map(source.currencies.map(c=>[c.id,c])),base=source.currencies.find(c=>c.is_base===1)
  if(!base||base.exchange_rate!==1||source.currencies.some(c=>c.company_id!==source.company_id)||new Set(source.currencies.map(c=>c.id)).size!==source.currencies.length)throw new Error('外币取数币种原定义无效')
  const resolved=resolvedCurrencyEntries(source)
  const periods=new Map(source.periods.map(p=>[p.id,p])),issues=[...source.issues],positions=new Map(),foreignAccounts=new Set([...source.openings.filter(r=>r.currency_id!==base.id).map(r=>r.account_code),...resolved.map(r=>r.entry).filter(r=>r.currency_id&&['approved','reversed'].includes(r.status)&&r.is_deleted===0).map(r=>r.account_code)])
  const group=(account,currency,items)=>{
    const combination_key=valuationCombination(items),key=JSON.stringify([account,currency,combination_key]);if(positions.has(key))return positions.get(key)
    const origin=source.opening_accounts?.find(r=>r.account_code===account),policy=effectiveValuationPolicy(source.policies,source.periods,source.period,account)
    const row={key,account_code:account,currency_id:currency,combination_key,auxiliary_items:[...items].sort((a,b)=>order(a.auxiliary_category_id,b.auxiliary_category_id)),policy,original:new Decimal(0),base:new Decimal(0),unknown:!origin||Boolean(origin.issue),issues:[],sources:[]}
    if(!origin)row.issues.push('缺少明确外币期初或零余额启用来源');else if(origin.issue)row.issues.push(origin.issue)
    positions.set(key,row);return row
  }
  const dimensionIssues=(account,items)=>{
    const result=[],cats=new Set()
    for(const a of items){if(cats.has(a.auxiliary_category_id)||!source.links.some(l=>l.account_code===account&&l.auxiliary_category_id===a.auxiliary_category_id)||!source.items.some(i=>i.id===a.auxiliary_item_id&&i.category_id===a.auxiliary_category_id))result.push('辅助项目缺失、重复或未关联');cats.add(a.auxiliary_category_id)}
    if(source.links.some(l=>l.account_code===account&&l.is_required===1&&!cats.has(l.auxiliary_category_id)))result.push('必填辅助项目缺失');return result
  }
  for(const r of source.openings){
    const row=group(r.account_code,r.currency_id,r.auxiliary_items)
    row.base=row.base.plus(decimal(r.base_balance));if(r.original_balance==null){row.unknown=true;row.issues.push('期初缺少原币')}else row.original=row.original.plus(decimal(r.original_balance,6))
    if(r.explicit_zero&&(r.original_balance!==0||r.base_balance!==0||r.auxiliary_items.length))throw new Error('零余额确认来源无效')
    if(r.issue)row.issues.push(r.issue);if(!r.explicit_zero)row.issues.push(...dimensionIssues(r.account_code,r.auxiliary_items));row.sources.push({kind:'opening',id:r.source_id,period_id:source.opening_accounts?.find(a=>a.account_code===r.account_code)?.start_period_id||source.opening_period.id,original_amount:r.original_balance,base_amount:r.base_balance})
  }
  for(const {entry:e,carrying} of resolved){
    if(!['approved','reversed'].includes(e.status)||e.is_deleted!==0)continue
    const period=periods.get(e.period_id);if(!period)throw new Error('凭证账期缺失或不属于当前账套')
    if(period.start_date>source.period.start_date)continue
    const account=source.accounts.find(a=>a.code===e.account_code);if(!account)throw new Error('凭证科目不存在')
    if(!['asset','liability','equity'].includes(account.account_type))continue
    if(!e.currency_id&&!foreignAccounts.has(e.account_code))continue
    const origin=source.opening_accounts?.find(a=>a.account_code===e.account_code),start=origin?periods.get(origin.start_period_id):source.opening_period
    const row=group(e.account_code,e.currency_id??null,e.auxiliary_items),sign=e.direction==='debit'?1:e.direction==='credit'?-1:null
    if(start&&period.start_date<start.start_date){row.unknown=true;row.issues.push('余额起算前仍有已记账凭证 '+e.voucher_number);continue}
    if(sign===null)throw new Error('外币分录借贷方向无效')
    const local=decimal(e.amount).mul(sign);row.base=row.base.plus(local)
    if(!e.currency_id){row.unknown=true;row.issues.push('本币分录未明确归属币种，不能自动分摊')}
    else if(!currencies.has(e.currency_id)||currencies.get(e.currency_id).is_base===1){row.unknown=true;row.issues.push('外币分录币种引用无效')}
    else if(e.original_amount==null){row.unknown=true;row.issues.push('凭证缺少原币金额 '+e.voucher_number)}
    else {row.original=row.original.plus(decimal(e.original_amount,6).mul(sign));try{if(!carrying)validateForeignCurrencyEntry(e)}catch(error){row.issues.push(error.message)}}
    row.issues.push(...dimensionIssues(e.account_code,e.auxiliary_items));row.sources.push({kind:carrying?'carrying_adjustment':'voucher',id:e.id,voucher_id:e.voucher_id,voucher_number:e.voucher_number,period_id:e.period_id,original_amount:e.original_amount==null?null:e.original_amount===0?0:new Decimal(e.original_amount).mul(sign).toNumber(),base_amount:local.toNumber()})
  }
  for(const account of new Set([...positions.values()].map(r=>r.account_code))){
    const rows=[...positions.values()].filter(r=>r.account_code===account),control=source.balances?.find(b=>b.account_code===account),total=rows.reduce((n,r)=>n.plus(r.base),new Decimal(0))
    if(!source.opening_finalized)for(const r of rows)r.issues.push('财务期初尚未确认')
    if(!control)for(const r of rows)r.issues.push('本期正式账面余额未取数')
    else if(!total.eq(decimal(control.closing_debit).minus(decimal(control.closing_credit))))for(const r of rows)r.issues.push('累计本币与本期正式账面余额不一致')
    if(rows.some(r=>r.currency_id===null))for(const r of rows)r.issues.push('存在未归属本币分录，外币账面来源未核清')
  }
  const output=[...positions.values()].map(r=>{
    const origin=source.opening_accounts?.find(a=>a.account_code===r.account_code)
    if(!r.sources.some(s=>s.kind==='opening')&&origin&&!origin.issue)r.sources.unshift({kind:'zero_opening',id:origin.source_id,period_id:origin.start_period_id,original_amount:0,base_amount:0})
    let original_balance=r.unknown?null:r.original.toNumber(),base_balance=r.base.toNumber(),adjusted_balance=null,difference=null,status='blocked'
    try{decimal(base_balance);if(original_balance!==null)decimal(original_balance,6)}catch{r.issues.push('累计余额超出精度或范围');original_balance=null}
    if(!r.policy)r.issues.push('货币性项目未配置')
    r.issues.push(...issues)
    if(!r.issues.length&&original_balance!==null){
      if(r.currency_id===base.id)status='base'
      else if(r.policy.classification==='historical_cost')status='excluded'
      else if(r.policy.classification==='manual_valuation')status='manual'
      else{
        const quotes=source.closing_rates.filter(q=>q.currency_id===r.currency_id&&q.company_id===source.company_id&&q.period_id===source.period.id)
        if(quotes.length!==1)r.issues.push('期末汇率缺失或重复')
        else{
          const quote=quotes[0],rate=new Decimal(quote.exchange_rate)
          if(!rate.isFinite()||rate.lte(0)||rate.gt(1000000)||rate.decimalPlaces()>8||quote.rate_date<source.period.start_date||quote.rate_date>source.period.end_date||!text(quote.source))r.issues.push('期末汇率原定义无效')
          else{const target=r.original.mul(rate).toDecimalPlaces(2,Decimal.ROUND_HALF_UP);try{decimal(target.toString());const delta=target.minus(r.base);decimal(delta.toString());adjusted_balance=target.toNumber();difference=delta.toNumber();status=r.policy.treatment==='manual'?'manual':target.eq(r.base)?'no_change':'ready'}catch{r.issues.push('折算结果超出范围')}}
        }
      }
    }
    if(r.issues.length)status='blocked'
    return {key:r.key,account_code:r.account_code,currency_id:r.currency_id,combination_key:r.combination_key,auxiliary_items:r.auxiliary_items,policy:r.policy,original_balance,base_balance,adjusted_balance,difference,status,issues:[...new Set(r.issues)],sources:r.sources}
  }).sort((a,b)=>order(a.account_code,b.account_code)||order(a.currency_id||'',b.currency_id||'')||order(a.combination_key,b.combination_key))
  return {positions:output,issues:[...new Set(issues)]}
}
export function valuationPreviewPolicyContext(storage,{company,period,periods,accounts}){
  const own=periods.filter(p=>p.company_id===company.id),label=company.enable_year&&company.enable_month?String(company.enable_year).padStart(4,'0')+'-'+String(company.enable_month).padStart(2,'0'):null
  let initial;try{initial=JSON.parse(storage.getItem('accounting-preview-initial-balances-v2')||'[]')}catch{throw new Error('财务期初资料损坏')}
  if(!Array.isArray(initial))throw new Error('财务期初资料不是列表')
  const first=label||initial.filter(r=>r.companyId===company.id).map(r=>r.period).sort()[0]
  const opening=own.find(p=>p.start_date.slice(0,7)===first)
  if(!opening)throw new Error('账套启用账期不存在，请先核对启用资料')
  return validateValuationPolicyContext({company_id:company.id,period,periods:own,accounts,policies:readValuationPolicies(storage).filter(p=>p.company_id===company.id),opening_period_id:opening.id})
}
export async function readValuationPreviewContext(storage,options){
  const policy=valuationPreviewPolicyContext(storage,options),{company,period,accounts,currencies}=options,opening_period=policy.periods.find(p=>p.id===policy.opening_period_id)
  const parent=foreignOpeningPreviewContext(storage,{company,period:opening_period,accounts,currencies})
  const categories=browserPreviewAuxiliaryCategories(company.id,storage),items=browserPreviewAuxiliaryItems(company.id,storage),links=accounts.flatMap(a=>browserPreviewAccountAuxiliaryLinks(company.id,a.code,storage))
  const openings=[],opening_accounts=[]
  for(const set of parent.sets){
    let issue=null
    if(links.some(l=>l.account_code===set.account_code)){
      const context=dimensionPreviewContext(storage,parent,set.account_code,categories,links.filter(l=>l.account_code===set.account_code),items)
      issue=dimensionIssue(context)||null
      if(context.definition){for(const c of context.definition.cells)openings.push({account_code:set.account_code,currency_id:c.currency_id,original_balance:c.original_balance,base_balance:c.base_balance,auxiliary_items:c.auxiliary_items,source_id:c.id,issue:null,explicit_zero:false});for(const id of JSON.parse(context.definition.zero_currencies_json))openings.push({account_code:set.account_code,currency_id:id,original_balance:0,base_balance:0,auxiliary_items:[],source_id:context.definition.id,issue:null,explicit_zero:true})}
      else for(const c of [{currency_id:set.base_currency_id,base_balance:set.base_currency_balance},...set.allocations])openings.push({account_code:set.account_code,currency_id:c.currency_id,original_balance:null,base_balance:c.base_balance,auxiliary_items:[],source_id:set.id,issue:'辅助维度原币期初未分配',explicit_zero:false})
    }else for(const c of [{id:set.id,currency_id:set.base_currency_id,original_balance:set.base_currency_balance,base_balance:set.base_currency_balance},...set.allocations])openings.push({account_code:set.account_code,currency_id:c.currency_id,original_balance:c.original_balance,base_balance:c.base_balance,auxiliary_items:[],source_id:c.id,issue:null,explicit_zero:false})
    const control=parent.controls.find(c=>c.account.code===set.account_code),sum=set.allocations.reduce((n,r)=>n.plus(decimal(r.base_balance)),decimal(set.base_currency_balance))
    if(!control||!sum.eq(decimal(control.opening_debit).minus(decimal(control.opening_credit))))issue='科目外币期初与财务期初不一致'
    opening_accounts.push({account_code:set.account_code,start_period_id:opening_period.id,source_id:set.id,issue})
  }
  let vouchers;try{vouchers=JSON.parse(storage.getItem('accounting-preview-vouchers-v1')||'[]')}catch{throw new Error('凭证资料损坏')}
  if(!Array.isArray(vouchers))throw new Error('凭证资料不是列表')
  const entries=[],issues=['浏览器预览没有完整正式账面控制，需在桌面账簿核对']
  for(const voucher of vouchers.filter(v=>v.company_id===company.id)){
    if(!['draft','approved','reversed','error'].includes(voucher.status)||![0,1].includes(voucher.is_deleted??0)||!Array.isArray(voucher.entries))throw new Error('凭证来源状态或分录无效')
    if(!['approved','reversed'].includes(voucher.status)||voucher.is_deleted===1)continue
    const p=policy.periods.find(p=>p.id===voucher.period_id);if(!p)throw new Error('凭证账期不属于当前账套')
    if(p.start_date<opening_period.start_date||p.start_date>period.start_date)continue
    if(voucher.voucher_date<p.start_date||voucher.voucher_date>p.end_date)throw new Error('凭证日期与所属账期不一致')
    for(const row of voucher.entries){const aux=[...(row.auxiliary_items||[])];if(row.auxiliary_type||row.auxiliary_id){if(!items.some(i=>i.id===row.auxiliary_id&&i.category_id===row.auxiliary_type))issues.push('旧辅助标识无法核对 '+voucher.voucher_number);else if(!aux.some(a=>a.auxiliary_category_id===row.auxiliary_type&&a.auxiliary_item_id===row.auxiliary_id)){if(aux.some(a=>a.auxiliary_category_id===row.auxiliary_type))issues.push('旧辅助标识与分录关联冲突 '+voucher.voucher_number);else aux.push({auxiliary_category_id:row.auxiliary_type,auxiliary_item_id:row.auxiliary_id})}}
      entries.push({id:row.id,voucher_id:voucher.id,voucher_number:voucher.voucher_number,period_id:p.id,voucher_date:voucher.voucher_date,voucher_version:voucher.version,status:voucher.status,is_deleted:0,account_code:row.account_code,currency_id:row.currency_id??null,direction:row.direction,amount:row.amount,original_amount:row.original_amount??null,exchange_rate:row.exchange_rate??null,auxiliary_items:aux})
    }
  }
  for(const account of accounts){const p=effectiveValuationPolicy(policy.policies,policy.periods,period,account.code);if(p?.opening_mode==='zero_inception'&&!opening_accounts.some(a=>a.account_code===account.code))opening_accounts.push({account_code:account.code,start_period_id:p.balance_start_period_id,source_id:p.id,issue:'零余额启用历史须在桌面账簿核对'})}
  const source={company_id:company.id,period,opening_period,periods:policy.periods,accounts,currencies,policies:policy.policies,opening_finalized:Boolean(parent.financial_finalized_at),opening_accounts,openings,entries,closing_rates:readClosingRatesPreview(storage,company.id,period.id),balances:[],links,items:items.map(({id,company_id,category_id,code,name,is_enabled})=>({id,company_id,category_id,code,name,is_enabled})),categories,issues}
  const result=buildValuationPositions(source),raw=new TextEncoder().encode(JSON.stringify(stable(source))),hash=await crypto.subtle.digest('SHA-256',raw),fingerprint=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
  return {source,...result,fingerprint,checked_at:new Date().toISOString()}
}
export function validateValuationContext(context,company,period){
  if(!context?.source||context.source.company_id!==company||context.source.period?.id!==period||!text(context.checked_at)||!/^[a-f0-9]{64}$/.test(context.fingerprint)||!Array.isArray(context.positions)||new Set(context.positions.map(p=>p.key)).size!==context.positions.length)throw new Error('累计外币来源范围或指纹无效')
  const rebuilt=buildValuationPositions(context.source)
  if(rebuilt.positions.length!==context.positions.length)throw new Error('累计外币分组回读不一致')
  for(const row of context.positions){const expected=rebuilt.positions.find(p=>p.key===row.key);if(!expected||!['ready','no_change','manual','excluded','base','blocked'].includes(row.status)||!Array.isArray(row.issues)||!Array.isArray(row.sources)||!valuationEqual(row.policy,expected.policy)||['account_code','currency_id','combination_key','original_balance','base_balance'].some(k=>row[k]!==expected[k])||row.status!=='blocked'&&['adjusted_balance','difference','status'].some(k=>row[k]!==expected[k])||row.status==='blocked'&&!row.issues.length)throw new Error('累计外币余额或核对状态回读不一致')}
  return context
}
