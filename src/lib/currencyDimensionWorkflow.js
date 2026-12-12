import DecimalLibrary from 'decimal.js'
const Decimal=DecimalLibrary.clone({precision:48})
export const dimensionStorageKey='accounting-preview-currency-dimensions-v1'
export const auxiliaryOpeningStorageKey='accounting-preview-auxiliary-openings-v1'
const text=v=>typeof v==='string'&&Boolean(v.trim())
const order=(a,b)=>a<b?-1:a>b?1:0
const by=key=>(a,b)=>order(a[key],b[key])
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v
export const dimensionEqual=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b))
function amount(v,places=2){
  if(!['string','number'].includes(typeof v)||String(v).trim()==='')throw new Error('期初金额不能为空')
  let n;try{n=new Decimal(v)}catch{throw new Error('期初金额无效')}
  if(!n.isFinite()||n.decimalPlaces()>places||n.abs().gt(places===6?'999999999.999999':'999999999999.99'))throw new Error('期初金额精度或范围无效')
  return n
}
const units=(n,p=2)=>amount(n,p).mul(new Decimal(10).pow(p)).toFixed(0)
const net=row=>amount(row.opening_debit).minus(amount(row.opening_credit))
const pairs=items=>items.map(row=>[row.auxiliary_category_id,row.auxiliary_item_id]).sort((a,b)=>order(a[0],b[0]))
export const dimensionCombinationKey=items=>JSON.stringify(pairs(items))
export function dimensionBuckets(source){return [{currency_id:source.parent.base_currency_id,original_balance:source.parent.base_currency_balance,base_balance:source.parent.base_currency_balance},...source.parent.allocations].sort(by('currency_id'))}
export function dimensionBasis(source){
  return {company_id:source.company_id,period_id:source.period_id,account_code:source.account_code,parent_id:source.parent.id,parent_version:source.parent.version,base_currency_id:source.base_currency.id,
    control_debit:units(source.control.opening_debit),control_credit:units(source.control.opening_credit),
    currencies:dimensionBuckets(source).map(row=>({currency_id:row.currency_id,original_units:units(row.original_balance,6),base_units:units(row.base_balance)})),
    links:source.links.map(row=>({category_id:row.auxiliary_category_id,is_required:row.is_required})).sort(by('category_id')),
    financial_auxiliary:source.financial_auxiliary.map(row=>({category_id:row.category_id,set_id:row.set?.id??null,allocations:row.allocations.map(a=>({id:a.id,item_id:a.item_id,debit:units(a.opening_debit),credit:units(a.opening_credit)})).sort(by('item_id'))})).sort(by('category_id'))}
}
function sourceValid(context){
  const s=context?.source
  if(!s||!['company_id','period_id','account_code'].every(k=>text(s[k]))||!Array.isArray(context.items)||!Array.isArray(s.links)||!Array.isArray(s.categories)||!Array.isArray(s.financial_auxiliary)||!Array.isArray(s.currencies))throw new Error('辅助原币期初来源无效')
  const own=row=>row?.company_id===s.company_id
  if(!own(s.parent)||s.parent.period_id!==s.period_id||s.parent.account_code!==s.account_code||!own(s.control?.account)||s.control.account.code!==s.account_code||!own(s.base_currency)||s.base_currency.id!==s.parent.base_currency_id||s.base_currency.is_base!==1||s.base_currency.exchange_rate!==1)throw new Error('辅助原币期初来源范围不一致')
  const buckets=dimensionBuckets(s),ids=new Set(buckets.map(r=>r.currency_id))
  if(ids.size!==buckets.length||s.currencies.length!==ids.size||s.currencies.some(r=>!own(r)||!ids.has(r.id))||new Set(s.currencies.map(r=>r.id)).size!==ids.size)throw new Error('币种原定义缺失或重复')
  if(!Number.isSafeInteger(s.parent.version)||s.parent.version<1)throw new Error('原币期初版本无效')
  if(!amount(s.parent.base_currency_balance).plus(s.parent.allocations.reduce((n,r)=>n.plus(amount(r.base_balance)),new Decimal(0))).eq(net(s.control)))throw new Error('科目原币分配与财务期初不一致')
  const categories=new Set()
  for(const link of s.links){
    if(!own(link)||link.account_code!==s.account_code||categories.has(link.auxiliary_category_id)||![0,1].includes(link.is_required)||!s.categories.some(c=>own(c)&&c.id===link.auxiliary_category_id))throw new Error('辅助类别关联缺失或重复')
    categories.add(link.auxiliary_category_id)
  }
  if(!categories.size)throw new Error('当前科目未关联辅助类别')
  if(s.financial_auxiliary.length!==categories.size||new Set(s.financial_auxiliary.map(r=>r.category_id)).size!==categories.size)throw new Error('辅助财务期初来源无效')
  for(const row of s.financial_auxiliary){
    if(!categories.has(row.category_id)||!Array.isArray(row.allocations))throw new Error('辅助财务期初来源无效')
    if(!row.set)throw new Error('请先明确登记各辅助类别的财务期初，零余额也需确认')
    if(!own(row.set)||row.set.period_id!==s.period_id||row.set.account_code!==s.account_code||row.set.category_id!==row.category_id)throw new Error('辅助财务期初不属于当前范围')
    const items=new Set();let total=new Decimal(0)
    for(const a of row.allocations){
      if(!own(a)||a.set_id!==row.set.id||items.has(a.item_id)||!context.items.some(i=>own(i)&&i.id===a.item_id&&i.category_id===row.category_id)||amount(a.opening_debit).lt(0)||amount(a.opening_credit).lt(0)||amount(a.opening_debit).gt(0)&&amount(a.opening_credit).gt(0))throw new Error('辅助财务期初项目或金额无效')
      items.add(a.item_id);total=total.plus(net(a))
    }
    if(!total.eq(net(s.control)))throw new Error('辅助财务期初与科目期初不一致')
  }
  if(context.items.some(i=>!own(i)||!text(i.id)||!categories.has(i.category_id)||!text(i.code)||!text(i.name)||![0,1].includes(i.is_enabled))||new Set(context.items.map(i=>i.id)).size!==context.items.length)throw new Error('辅助项目目录无效或重复')
  dimensionBasis(s)
  return s
}
function reconcile(cells,zeros,context,{writing=false}={}){
  const s=sourceValid(context),buckets=dimensionBuckets(s),keys=new Set(),zeroSet=new Set(zeros)
  if(!Array.isArray(cells)||cells.length>5000||!Array.isArray(zeros)||zeros.length!==zeroSet.size)throw new Error('辅助原币分配行无效或重复')
  const currencyTotals=new Map(),margins=new Map()
  for(const cell of cells){
    if(!buckets.some(b=>b.currency_id===cell.currency_id)||zeroSet.has(cell.currency_id)||!Array.isArray(cell.auxiliary_items))throw new Error('币种缺失或零余额确认与分配行冲突')
    const cats=new Set()
    for(const a of cell.auxiliary_items){
      const item=context.items.find(i=>i.id===a.auxiliary_item_id&&i.category_id===a.auxiliary_category_id)
      if(cats.has(a.auxiliary_category_id)||!s.links.some(l=>l.auxiliary_category_id===a.auxiliary_category_id)||!item||writing&&item.is_enabled!==1)throw new Error('辅助项目缺失、停用或类别重复')
      cats.add(a.auxiliary_category_id)
      margins.set(item.id,(margins.get(item.id)||new Decimal(0)).plus(amount(cell.base_balance)))
    }
    if(s.links.some(l=>l.is_required===1&&!cats.has(l.auxiliary_category_id)))throw new Error('必填辅助类别未选择项目')
    const key=JSON.stringify([cell.currency_id,dimensionCombinationKey(cell.auxiliary_items)])
    if(keys.has(key))throw new Error('同币种辅助组合重复')
    keys.add(key)
    const total=currencyTotals.get(cell.currency_id)||[new Decimal(0),new Decimal(0)]
    currencyTotals.set(cell.currency_id,[total[0].plus(amount(cell.original_balance,6)),total[1].plus(amount(cell.base_balance))])
    if(cell.currency_id===s.base_currency.id&&!amount(cell.original_balance,6).eq(amount(cell.base_balance)))throw new Error('本位币原币与本币金额须一致')
  }
  for(const id of zeros){const b=buckets.find(b=>b.currency_id===id);if(!b||!amount(b.original_balance,6).isZero()||!amount(b.base_balance).isZero())throw new Error('只有零余额币种可确认无辅助余额')}
  for(const b of buckets){const total=currencyTotals.get(b.currency_id);if(!total&&!zeroSet.has(b.currency_id))throw new Error('币种未分配，零余额也需明确确认');if(total&&(!total[0].eq(amount(b.original_balance,6))||!total[1].eq(amount(b.base_balance))))throw new Error('币种原币或本币合计不一致')}
  const expected=new Map(s.financial_auxiliary.flatMap(r=>r.allocations.map(a=>[a.item_id,net(a)])))
  for(const id of new Set([...expected.keys(),...margins.keys()]))if(!(expected.get(id)||new Decimal(0)).eq(margins.get(id)||0))throw new Error('辅助项目本币期初分配不一致')
}
export function dimensionInput(draft,context,old=null){
  const s=sourceValid(context)
  if(context.period_status!=='open')throw new Error('已结账期间不能修改辅助原币期初')
  if(context.opening_period_id!==s.period_id)throw new Error('只能在启用期间登记辅助原币期初')
  if(!dimensionEqual(context.definition??null,old))throw new Error('辅助原币期初原定义已变化')
  if(context.finalized_at&&old)throw new Error('辅助原币期初已确认锁定')
  if(s.control.account.is_enabled!==1||s.control.account.is_detail!==1)throw new Error('只支持已启用末级科目')
  const note=draft.sourceNote===old?.source_note?draft.sourceNote:draft.sourceNote?.trim()
  if(!text(note)||[...note].length>200)throw new Error('请填写分配来源，最多200字')
  if(!Array.isArray(draft.cells)||!Array.isArray(draft.zeroCurrencies))throw new Error('辅助原币分配资料无效')
  const cells=draft.cells.map(r=>({currency_id:r.currencyId,original_balance:amount(r.originalBalance,6).toNumber(),base_balance:amount(r.baseBalance).toNumber(),auxiliary_items:r.auxiliaryItems.map(a=>({auxiliary_category_id:a.categoryId,auxiliary_item_id:a.itemId})).sort(by('auxiliary_category_id'))})).sort((a,b)=>order(a.currency_id,b.currency_id)||order(dimensionCombinationKey(a.auxiliary_items),dimensionCombinationKey(b.auxiliary_items)))
  reconcile(cells,draft.zeroCurrencies,context,{writing:true})
  const ids=new Set(cells.flatMap(r=>r.auxiliary_items.map(a=>a.auxiliary_item_id)))
  return {company_id:s.company_id,period_id:s.period_id,account_code:s.account_code,source_note:note,cells,zero_currencies:[...draft.zeroCurrencies].sort(order),expected_definition:old,expected_source:s,expected_items:context.items.filter(i=>ids.has(i.id)).sort(by('id')),expected_finalized_at:context.finalized_at??null}
}
export function dimensionIssue(context){
  try{sourceValid(context);if(!context.definition)throw new Error('辅助原币期初未分配');const d=context.definition;if(!dimensionEqual(JSON.parse(d.source_basis_json),dimensionBasis(context.source)))throw new Error('辅助原币期初来源已变化，需重新核对');reconcile(d.cells,JSON.parse(d.zero_currencies_json),context);return ''}catch(e){return e.message}
}
export function dimensionDraft(definition){return definition?{sourceNote:definition.source_note,zeroCurrencies:JSON.parse(definition.zero_currencies_json),cells:definition.cells.map(c=>({currencyId:c.currency_id,originalBalance:String(c.original_balance),baseBalance:String(c.base_balance),auxiliaryItems:c.auxiliary_items.map(a=>({categoryId:a.auxiliary_category_id,itemId:a.auxiliary_item_id}))}))}:{sourceNote:'',zeroCurrencies:[],cells:[]}}
function readArray(storage,key){let value;try{value=JSON.parse(storage.getItem(key)||'[]')}catch{throw new Error('辅助原币期初资料损坏或无法读取')}if(!Array.isArray(value))throw new Error('辅助原币期初资料不是列表');return value}
function definitions(rows){
  const ids=new Set(),scopes=new Set()
  for(const d of rows){
    if(!d||!['id','company_id','period_id','account_code','parent_set_id','source_basis_json','zero_currencies_json','source_note','created_at','updated_at','updated_by'].every(k=>text(d[k]))||!Number.isSafeInteger(d.version)||d.version<1||!Array.isArray(d.cells))throw new Error('辅助原币期初原定义无效')
    const scope=JSON.stringify([d.company_id,d.period_id,d.account_code]);if(ids.has(d.id)||scopes.has(scope))throw new Error('辅助原币期初原定义重复');ids.add(d.id);scopes.add(scope)
    try{if(!JSON.parse(d.source_basis_json)||!Array.isArray(JSON.parse(d.zero_currencies_json)))throw new Error()}catch{throw new Error('辅助原币期初来源记录损坏')}
    const keys=new Set(),cellIds=new Set()
    for(const c of d.cells){const k=JSON.stringify([c.currency_id,c.combination_key]);if(!text(c.id)||c.definition_id!==d.id||c.company_id!==d.company_id||!text(c.currency_id)||!Array.isArray(c.auxiliary_items)||c.combination_key!==dimensionCombinationKey(c.auxiliary_items)||keys.has(k)||cellIds.has(c.id)||new Set(c.auxiliary_items.map(a=>a.auxiliary_category_id)).size!==c.auxiliary_items.length||c.auxiliary_items.some(a=>!text(a.auxiliary_category_id)||!text(a.auxiliary_item_id)))throw new Error('辅助原币期初组合记录无效');keys.add(k);cellIds.add(c.id);amount(c.original_balance,6);amount(c.base_balance)}
  }return rows
}
export function readDimensionPreview(storage,company,period,account){return definitions(readArray(storage,dimensionStorageKey)).find(r=>r.company_id===company&&r.period_id===period&&r.account_code===account)??null}
export function validateDimensionContext(context,company,period,account){
  const s=context?.source
  if(!s||s.company_id!==company||s.period_id!==period||s.account_code!==account||s.parent?.company_id!==company||s.parent.period_id!==period||s.parent.account_code!==account||s.control?.account?.company_id!==company||s.control.account.code!==account||s.base_currency?.company_id!==company||!Array.isArray(s.links)||!Array.isArray(s.categories)||!Array.isArray(s.financial_auxiliary)||!Array.isArray(s.currencies)||!Array.isArray(context.items)||!text(context.opening_period_id)||!['open','closed'].includes(context.period_status))throw new Error('辅助原币期初不属于当前账套或来源无效')
  if(s.links.some(l=>l.company_id!==company||l.account_code!==account)||s.categories.some(c=>c.company_id!==company)||s.currencies.some(c=>c.company_id!==company)||context.items.some(i=>i.company_id!==company))throw new Error('辅助原币来源引用不属于当前账套')
  if(context.definition){definitions([context.definition]);const d=context.definition;if(d.company_id!==company||d.period_id!==period||d.account_code!==account||d.parent_set_id!==s.parent.id)throw new Error('辅助原币期初原定义范围无效')}
  return context
}
export function dimensionPreviewContext(storage,parentContext,account,categories,links,items){
  const p=parentContext,s={company_id:p.company_id,period_id:p.period_id,account_code:account,parent:p.sets.find(r=>r.account_code===account),control:p.controls.find(r=>r.account.code===account),base_currency:p.base_currency}
  if(!s.parent||!s.control)throw new Error('请先登记该科目的外币与财务期初')
  const ids=new Set([s.base_currency.id,...s.parent.allocations.map(r=>r.currency_id)]),cats=new Set(links.map(r=>r.auxiliary_category_id)),financial=readArray(storage,auxiliaryOpeningStorageKey)
  s.currencies=p.currencies.filter(r=>ids.has(r.id));s.links=links.slice().sort(by('auxiliary_category_id'));s.categories=categories.filter(r=>cats.has(r.id)).sort(by('id'))
  s.financial_auxiliary=s.links.map(l=>{const matches=financial.filter(r=>r.set?.company_id===p.company_id&&r.set?.period_id===p.period_id&&r.set?.account_code===account&&r.category_id===l.auxiliary_category_id);if(matches.length>1)throw new Error('辅助财务期初来源重复');return matches[0]||{category_id:l.auxiliary_category_id,set:null,allocations:[]}})
  return {source:s,items:items.filter(r=>cats.has(r.category_id)).map(({id,company_id,category_id,code,name,is_enabled})=>({id,company_id,category_id,code,name,is_enabled})).sort(by('id')),definition:readDimensionPreview(storage,p.company_id,p.period_id,account),period_status:p.period_status,finalized_at:p.financial_finalized_at,opening_period_id:p.opening_period_id}
}
export function validateDimensionReceipt(input,saved,old){
  try{definitions([saved]);const values=cells=>cells.map(({currency_id,original_balance,base_balance,auxiliary_items})=>({currency_id,original_balance,base_balance,auxiliary_items:[...auxiliary_items].sort(by('auxiliary_category_id'))})).sort((a,b)=>order(a.currency_id,b.currency_id)||order(dimensionCombinationKey(a.auxiliary_items),dimensionCombinationKey(b.auxiliary_items)))
    if(['company_id','period_id','account_code','source_note'].some(k=>saved[k]!==input[k])||saved.parent_set_id!==input.expected_source.parent.id||!dimensionEqual(JSON.parse(saved.source_basis_json),dimensionBasis(input.expected_source))||!dimensionEqual(JSON.parse(saved.zero_currencies_json),input.zero_currencies)||!dimensionEqual(values(saved.cells),values(input.cells))||saved.version!==(old?.version??0)+1||old&&(saved.id!==old.id||saved.created_at!==old.created_at))throw new Error()
    return saved
  }catch{const e=new Error('辅助原币期初保存回读不一致，请核对实际资料，勿重复保存');e.name='CurrencyReceiptError';throw e}
}
export function dimensionDeletionInput(context){
  if(context.period_status!=='open'||context.opening_period_id!==context.source.period_id)throw new Error('已结账或非启用期间不能删除')
  if(context.finalized_at)throw new Error('辅助原币期初已确认锁定')
  if(!context.definition)throw new Error('缺少辅助原币期初原定义')
  return {company_id:context.source.company_id,period_id:context.source.period_id,account_code:context.source.account_code,source_note:context.definition.source_note,cells:[],zero_currencies:[],expected_definition:context.definition,expected_source:context.source,expected_items:[],expected_finalized_at:context.finalized_at??null}
}
export function persistDimensionPreview(storage,input,context,old,{remove=false}={}){
  const all=definitions(readArray(storage,dimensionStorageKey)),current=all.find(r=>r.company_id===input.company_id&&r.period_id===input.period_id&&r.account_code===input.account_code)??null
  if(!dimensionEqual(current,old)||!dimensionEqual(input.expected_definition,old)||!dimensionEqual(input.expected_source,context.source)||(input.expected_finalized_at??null)!==(context.finalized_at??null))throw new Error('辅助原币期初原定义或来源已变化，请刷新核对')
  let saved
  if(remove)dimensionDeletionInput({...context,definition:current})
  else{
    const checked=dimensionInput(dimensionDraft({...input,zero_currencies_json:JSON.stringify(input.zero_currencies)}),{...context,definition:current},old)
    if(!dimensionEqual(checked.expected_items,input.expected_items))throw new Error('所选辅助项目原定义已变化')
    const id=old?.id||crypto.randomUUID(),now=new Date().toISOString()
    saved={id,company_id:input.company_id,period_id:input.period_id,account_code:input.account_code,parent_set_id:context.source.parent.id,source_basis_json:JSON.stringify(dimensionBasis(context.source)),zero_currencies_json:JSON.stringify(input.zero_currencies),source_note:input.source_note,version:(old?.version??0)+1,created_at:old?.created_at||now,updated_at:now,updated_by:'本机预览',cells:input.cells.map(c=>({...c,id:old?.cells.find(r=>r.currency_id===c.currency_id&&r.combination_key===dimensionCombinationKey(c.auxiliary_items))?.id||crypto.randomUUID(),definition_id:id,company_id:input.company_id,combination_key:dimensionCombinationKey(c.auxiliary_items)}))}
    validateDimensionReceipt(input,saved,old)
  }
  const raw=JSON.stringify(all.filter(r=>r.id!==current?.id).concat(saved?[saved]:[]));storage.setItem(dimensionStorageKey,raw)
  if(storage.getItem(dimensionStorageKey)!==raw){const e=new Error('辅助原币期初存储回读不一致，请核对实际资料');e.name='CurrencyReceiptError';throw e}
  return saved??null
}
