import DecimalLibrary from 'decimal.js'
import {validateValuationContext,valuationEqual} from './currencyValuationWorkflow.js'
const Decimal=DecimalLibrary.clone({precision:48})
const amount=value=>{const d=new Decimal(value);if(!d.isFinite()||d.decimalPlaces()>2||d.abs().gt('999999999999.99'))throw new Error('调汇金额精度或范围无效');return d}
const sorted=items=>[...items].sort((a,b)=>a.auxiliary_category_id<b.auxiliary_category_id?-1:a.auxiliary_category_id>b.auxiliary_category_id?1:0)
function leaf(source,code){
  const account=source.accounts.find(a=>a.code===code)
  if(!account||account.company_id!==source.company_id||account.is_enabled!==1||account.is_detail!==1||source.accounts.some(a=>a.parent_code===code))throw new Error('调汇须使用本账套已启用结构末级科目')
  return account
}
function dimensions(source,code,items){
  if(!Array.isArray(items)||items.length>100)throw new Error('调汇辅助组合数量无效')
  const categories=new Set()
  for(const item of items){
    if(!item||categories.has(item.auxiliary_category_id)||!source.links.some(l=>l.company_id===source.company_id&&l.account_code===code&&l.auxiliary_category_id===item.auxiliary_category_id)||!source.categories.some(c=>c.id===item.auxiliary_category_id&&c.company_id===source.company_id)||!source.items.some(i=>i.id===item.auxiliary_item_id&&i.category_id===item.auxiliary_category_id&&i.company_id===source.company_id&&i.is_enabled===1))throw new Error('调汇辅助项目未关联、已停用、不属于当前账套或重复')
    categories.add(item.auxiliary_category_id)
  }
  if(source.links.some(l=>l.account_code===code&&l.is_required===1&&!categories.has(l.auxiliary_category_id)))throw new Error('调汇必填辅助项目缺失')
}
export function validateRevaluationWords(words,company){
  if(!Array.isArray(words)||new Set(words.map(w=>w.id)).size!==words.length||words.some(w=>!w||!w.id||w.company_id!==company||!w.word_code||!w.word_name||![0,1].includes(w.is_enabled)))throw new Error('调汇凭证字归属或原定义无效')
  return words
}
export function revaluationPreviewInput(draft,book,words){
  const input={company_id:book?.source?.company_id,period_id:book?.source?.period?.id,expected_fingerprint:book?.fingerprint,expected_word:words.find(w=>w.id===draft.wordId),voucher_date:book?.source?.period?.end_date,offset_account_code:draft.offsetAccountCode,offset_auxiliary_items:sorted(draft.offsetAuxiliaryItems||[]),source:typeof draft.source==='string'?draft.source.trim():'',acknowledge_manual:draft.acknowledgeManual===true}
  expectedRevaluationPlan(input,book,words)
  return input
}
export function expectedRevaluationPlan(input,book,words){
  validateValuationContext(book,input.company_id,input.period_id)
  validateRevaluationWords(words,input.company_id)
  const {source}=book
  if(source.period.status!=='open'||source.periods.some(p=>p.status==='closed'&&p.start_date>source.period.start_date))throw new Error('本期已结账或后续账期已锁定，不能预览新调汇凭证')
  if(input.expected_fingerprint!==book.fingerprint)throw new Error('调汇来源已变化，请重新读取账簿并复核')
  if(input.voucher_date!==source.period.end_date)throw new Error('期末调汇日期须为当前账期最后一日')
  if(typeof input.source!=='string'||!input.source.trim()||[...input.source].length>200)throw new Error('请填写不超过200字的调汇依据')
  const word=words.find(w=>w.id===input.expected_word?.id&&w.is_enabled===1)
  if(!word||!valuationEqual(word,input.expected_word))throw new Error('调汇凭证字缺失、已停用或已变化')
  const offset=leaf(source,input.offset_account_code)
  if(!['expense','income','revenue'].includes(offset.account_type)||offset.has_quantity!==0)throw new Error('调汇差额须明确选择不带数量核算的损益科目')
  dimensions(source,offset.code,input.offset_auxiliary_items)
  if(book.issues.length||book.positions.some(p=>p.status==='blocked'||p.issues.length))throw new Error('调汇来源尚未核清，请先检查累计余额、原币和正式本币余额')
  const manual=book.positions.some(p=>p.status==='manual')
  if(manual&&!input.acknowledge_manual)throw new Error('存在专项计量项目，须明确确认不纳入本次损益调汇')
  if(!book.positions.length)throw new Error('暂无已核对的外币余额来源')
  const positions=[],exclusions=[],lines=[];let total=new Decimal(0)
  for(const p of book.positions){
    if(['base','excluded','no_change','manual'].includes(p.status)){exclusions.push({position_key:p.key,account_code:p.account_code,currency_id:p.currency_id,status:p.status,auxiliary_items:p.auxiliary_items});continue}
    if(p.status!=='ready'||p.policy?.classification!=='monetary'||p.policy?.treatment!=='profit_loss')throw new Error('调汇来源处理口径无效')
    const account=leaf(source,p.account_code)
    if(!['asset','liability'].includes(account.account_type))throw new Error('自动损益调汇仅支持货币性资产或负债')
    dimensions(source,account.code,p.auxiliary_items)
    if(!source.currencies.some(c=>c.id===p.currency_id&&c.is_base===0&&c.company_id===input.company_id))throw new Error('调汇来源外币缺失')
    if(p.difference===null||p.original_balance===null||p.adjusted_balance===null)throw new Error('调汇原币或折算差额缺失')
    const delta=amount(p.difference),negative=delta.isNegative(),value=delta.abs().toNumber()
    if(delta.isZero())throw new Error('差额为零的项目不能生成调汇分录')
    total=total.plus(delta.abs())
    for(const [role,acct,aux,direction,carrying] of [['carrying',account,p.auxiliary_items,negative?'credit':'debit',p.currency_id],['offset',offset,sorted(input.offset_auxiliary_items),negative?'debit':'credit',null]]){
      lines.push({line_num:lines.length+1,position_key:p.key,role,account_code:acct.code,account_name:acct.name,auxiliary_items:aux,direction,amount:value,currency_id:null,original_amount:null,exchange_rate:null,carrying_currency_id:carrying,original_quantity_change:carrying===null?null:0})
    }
    positions.push({position_key:p.key,account_code:p.account_code,currency_id:p.currency_id,auxiliary_items:p.auxiliary_items,original_balance:p.original_balance,base_balance:p.base_balance,adjusted_balance:p.adjusted_balance,difference:p.difference})
  }
  if(lines.length>1000)throw new Error('调汇预览超过1000条分录，请先核对项目范围')
  const value=amount(total).toNumber()
  return {input:{...input,source:input.source.trim(),offset_auxiliary_items:sorted(input.offset_auxiliary_items)},word,offset_account:offset,positions,exclusions,lines,total_debit:value,total_credit:value,status:value!==0?'ready':manual?'manual_only':'no_change'}
}
export function validateRevaluationPreviewReceipt(receipt,input,book,words){
  try{
    const expected=expectedRevaluationPlan(input,book,words)
    if(!receipt||!/^[a-f0-9]{64}$/.test(receipt.plan_fingerprint)||typeof receipt.checked_at!=='string'||!Number.isFinite(Date.parse(receipt.checked_at))||!Object.keys(expected).every(key=>valuationEqual(receipt[key],expected[key])))throw new Error()
    return receipt
  }catch{throw new Error('调汇预览回读不一致，请重新读取实际来源并核对')}
}
