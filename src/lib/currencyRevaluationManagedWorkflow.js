import DecimalLibrary from 'decimal.js'
import {validateEndPeriod} from './periodEndWorkflow.js'
import {validateValuationContext,valuationEqual} from './currencyValuationWorkflow.js'
import {validateRevaluationWords,validateRevaluationPreviewReceipt} from './currencyRevaluationWorkflow.js'
import {currencyAttributionBasis} from './currencyAttributionWorkflow.js'
const Decimal=DecimalLibrary.clone({precision:48}),fingerprint=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),text=v=>typeof v==='string'&&Boolean(v.trim())
export const managedRevaluationStates={draft:'待审核',approved:'已审核',cancelled:'已作废',reversed:'已红冲'}
const money=v=>{if(typeof v!=='number'||!Number.isFinite(v))throw Error();const d=new Decimal(v);if(d.decimalPlaces()>2||d.abs().gt('999999999999.99'))throw Error();return d}
function batch(b,company,period){
  if(!b||b.company_id!==company||b.period_id!==period||!['id','voucher_id','source_note','created_at','updated_at','created_by','updated_by'].every(k=>text(b[k]))||!Object.hasOwn(managedRevaluationStates,b.state)||!Number.isSafeInteger(b.version)||b.version<1||!fingerprint(b.source_fingerprint)||!fingerprint(b.plan_fingerprint)||b.post_fingerprint!==null&&!fingerprint(b.post_fingerprint)||!money(b.total_debit).gt(0)||!money(b.total_credit).eq(b.total_debit))throw Error('调汇批次原定义无效')
  if((b.state==='reversed')!==text(b.reversal_voucher_id))throw Error('调汇批次红冲关联无效')
}
export function validateManagedRevaluationContext(context,company,period){
  if(!context||context.company_id!==company||context.period?.id!==period)throw Error('调汇台账范围不一致')
  validateEndPeriod(context.period,company);validateRevaluationWords(context.words,company)
  if(context.book){validateValuationContext(context.book,company,period);if(context.source_error!==null||!valuationEqual(context.book.source.period,context.period))throw Error('调汇台账来源回读不一致')}
  else if(!text(context.source_error))throw Error('调汇台账来源缺失，不能视为无余额')
  try{
    if(!Array.isArray(context.batches)||new Set(context.batches.map(b=>b.id)).size!==context.batches.length||new Set(context.batches.map(b=>b.voucher_id)).size!==context.batches.length||context.batches.filter(b=>['draft','approved'].includes(b.state)).length>1)throw Error()
    for(const b of context.batches){batch(b,company,period);if(!text(b.voucher_number)||b.integrity_error!==null&&!text(b.integrity_error))throw Error()}
  }catch{throw Error('调汇批次原定义、关联或范围无效')}
  return context
}
function immutable(j){const value=structuredClone(j);for(const key of ['status','approved_by','approved_at','reversed_by','reversed_at','is_deleted','deleted_at','modified_by','modified_at','voucher_number','sequence_num','attachment_count'])delete value.voucher[key];return value}
function plan(b){
  const p=JSON.parse(b.preview_json)
  if(p.status!=='ready'||p.input.company_id!==b.company_id||p.input.period_id!==b.period_id||p.input.expected_fingerprint!==b.source_fingerprint||p.plan_fingerprint!==b.plan_fingerprint||p.input.source!==b.source_note||p.total_debit!==b.total_debit||p.total_credit!==b.total_credit||!valuationEqual(p.word,p.input.expected_word)||p.word.company_id!==b.company_id||p.offset_account.company_id!==b.company_id||p.offset_account.code!==p.input.offset_account_code||!Array.isArray(p.positions)||!p.positions.length||p.lines.length!==p.positions.length*2||p.lines.length>1000||new Set(p.positions.map(r=>r.position_key)).size!==p.positions.length)throw Error()
  let sum=new Decimal(0)
  p.positions.forEach((r,index)=>{
    const delta=money(r.difference);if(delta.isZero()||!money(r.base_balance).plus(delta).eq(money(r.adjusted_balance))||typeof r.original_balance!=='number'||!Number.isFinite(r.original_balance)||new Decimal(r.original_balance).decimalPlaces()>6)throw Error()
    const lines=p.lines.slice(index*2,index*2+2),negative=delta.isNegative()
    for(const [i,line] of lines.entries()){
      if(line.line_num!==index*2+i+1||line.position_key!==r.position_key||line.role!==(i===0?'carrying':'offset')||line.account_code!==(i===0?r.account_code:p.offset_account.code)||!money(line.amount).eq(delta.abs())||line.direction!==(i===0?(negative?'credit':'debit'):(negative?'debit':'credit'))||line.currency_id!==null||line.original_amount!==null||line.exchange_rate!==null||line.carrying_currency_id!==(i===0?r.currency_id:null)||line.original_quantity_change!==(i===0?0:null)||!valuationEqual(line.auxiliary_items,i===0?r.auxiliary_items:p.input.offset_auxiliary_items))throw Error()
    }
    sum=sum.plus(delta.abs())
  })
  if(!sum.eq(p.total_debit)||!sum.eq(p.total_credit)||!Array.isArray(p.exclusions)||p.exclusions.some(r=>!['base','excluded','manual','no_change'].includes(r.status))||p.exclusions.some(r=>r.status==='manual')&&!p.input.acknowledge_manual)throw Error()
  return p
}
function journal(j,b,p,red){
  const v=j?.voucher,sign=red?-1:1
  if(!v||v.id!==(red?b.reversal_voucher_id:b.voucher_id)||v.company_id!==b.company_id||v.period_id!==b.period_id||v.currency_revaluation_batch_id!==b.id||v.voucher_word_id!==p.word.id||v.voucher_date!==p.input.voucher_date||v.is_system!==1||v.reference_number!=='FX-'+b.id||v.reversal_of_id!==(red?b.voucher_id:null)||!money(v.total_debit).eq(money(p.total_debit).mul(sign))||!money(v.total_credit).eq(money(p.total_credit).mul(sign))||!Array.isArray(j.entries)||j.entries.length!==p.lines.length||new Set(j.entries.map(e=>e.id)).size!==j.entries.length||!valuationEqual(JSON.parse(red?b.reversal_basis_json:b.voucher_basis_json),immutable(j)))throw Error()
  const expectedStatus=red?'approved':({draft:'draft',approved:'approved',cancelled:'draft',reversed:'reversed'})[b.state]
  if(v.status!==expectedStatus||v.is_deleted!==(!red&&b.state==='cancelled'?1:0))throw Error()
  j.entries.forEach((e,i)=>{const l=p.lines[i];if(!text(e.id)||e.voucher_id!==v.id||e.line_num!==l.line_num||e.account_code!==l.account_code||e.account_name!==l.account_name||e.direction!==l.direction||!money(e.amount).eq(money(l.amount).mul(sign))||!valuationEqual(e.auxiliary_items,l.auxiliary_items)||['original_amount','currency_id','exchange_rate','quantity','unit_price','unit','auxiliary_id','auxiliary_type','doc_number'].some(k=>e[k]!==null))throw Error()})
  const definitions=JSON.parse(red?b.reversal_attributions_json:b.owned_attributions_json),posted=red||['approved','reversed'].includes(b.state),carrying=p.lines.filter(l=>l.carrying_currency_id!==null)
  if(!Array.isArray(definitions)||definitions.length!==(posted?carrying.length:0)||new Set(definitions.map(d=>d.entry_id)).size!==definitions.length)throw Error()
  for(const d of definitions){
    const e=j.entries.find(e=>e.id===d.entry_id),l=p.lines.find(l=>l.line_num===e?.line_num)
    if(!e||d.company_id!==b.company_id||d.period_id!==b.period_id||d.source!=='受管调汇 '+b.id||d.version!==1||!Array.isArray(d.parts)||d.parts.length!==1||d.parts[0].attribution_id!==d.id||d.parts[0].currency_id!==l.carrying_currency_id||!money(d.parts[0].base_amount).eq(e.amount))throw Error()
    const basis=currencyAttributionBasis({id:e.id,voucher_id:v.id,period_id:v.period_id,voucher_date:v.voucher_date,account_code:e.account_code,currency_id:e.currency_id,direction:e.direction,amount:e.amount,original_amount:e.original_amount,exchange_rate:e.exchange_rate,auxiliary_items:e.auxiliary_items})
    if(!valuationEqual(JSON.parse(d.entry_basis_json),JSON.parse(basis)))throw Error()
  }
}
export function validateManagedRevaluationDetail(detail,company,period,id){
  try{const b=detail.batch;batch(b,company,period);if(b.id!==id)throw Error();const p=plan(b);journal(detail.journal,b,p,false);if(b.state==='reversed')journal(detail.reversal,b,p,true);else if(detail.reversal!==null||b.reversal_basis_json!==null||b.reversal_attributions_json!=='[]')throw Error();references(detail.references,p,company);return detail}
  catch{throw Error('受管调汇原定义或凭证回读不一致，请核对实际批次')}
}
function references(refs,p,company){
  const selections=p.lines.flatMap(l=>l.auxiliary_items),wanted={currencies:new Set(p.positions.map(r=>r.currency_id)),categories:new Set(selections.map(a=>a.auxiliary_category_id)),items:new Set(selections.map(a=>a.auxiliary_item_id))}
  for(const key of Object.keys(wanted)){
    const rows=refs?.[key]
    if(!Array.isArray(rows)||new Set(rows.map(r=>r.id)).size!==rows.length||rows.some(r=>!wanted[key].has(r.id)||r.company_id!==company||typeof r.code!=='string'||typeof r.name!=='string'||key==='items'&&!text(r.category_id)))throw Error('当前档案回读范围无效')
  }
}
export function managedRevaluationEntries(detail,red=false){
  validateManagedRevaluationDetail(detail,detail.batch.company_id,detail.batch.period_id,detail.batch.id)
  const j=red?detail.reversal:detail.journal;if(!j)throw Error('实际红字凭证不存在')
  const p=JSON.parse(detail.batch.preview_json),refs=detail.references
  const label=(row,fallback)=>row&&text(row.code)&&text(row.name)?row.code+' · '+row.name:fallback
  const auxiliary=items=>items.map(a=>{
    const category=refs.categories.find(c=>c.id===a.auxiliary_category_id),item=refs.items.find(i=>i.id===a.auxiliary_item_id&&i.category_id===a.auxiliary_category_id)
    return label(category,'辅助类别档案缺失（'+a.auxiliary_category_id+'）')+'：'+label(item,'辅助项目档案缺失（'+a.auxiliary_item_id+'）')
  }).join(' / ')||'无辅助项目'
  return j.entries.map((e,i)=>{
    const l=p.lines[i],position=p.positions.find(r=>r.position_key===l.position_key)
    return{...e,voucher_number:j.voucher.voucher_number,role:l.role,position_key:l.position_key,source_account_code:position.account_code,source_currency_id:position.currency_id,source_currency_label:label(refs.currencies.find(c=>c.id===position.currency_id),'币种档案缺失（'+position.currency_id+'）'),carrying_currency_id:l.carrying_currency_id,source_auxiliary_label:auxiliary(position.auxiliary_items),entry_auxiliary_label:auxiliary(e.auxiliary_items),original_quantity_change:l.original_quantity_change,source_original_balance:position.original_balance,source_base_balance:position.base_balance,source_target_balance:position.adjusted_balance,source_difference:position.difference,debit:e.direction==='debit'?e.amount:0,credit:e.direction==='credit'?e.amount:0}
  })
}
export function validateManagedCreationReceipt(detail,preview,book,words){
  try{
    validateManagedRevaluationDetail(detail,book.source.company_id,book.source.period.id,detail.batch.id)
    const b=detail.batch,p=JSON.parse(b.preview_json)
    validateRevaluationPreviewReceipt(p,preview.input,book,words)
    const stable=v=>Object.fromEntries(Object.entries(v).filter(([key])=>key!=='checked_at'))
    if(b.state!=='draft'||b.version!==1||!valuationEqual(stable(p),stable(preview)))throw Error()
    return detail
  }catch{throw Error('调汇制证回读不一致，请核对实际批次，勿重复制证')}
}
export function validateManagedTransitionReceipt(before,after,action,receipt){
  try{
    const old=before.batch,b=after.batch
    validateManagedRevaluationDetail(after,old.company_id,old.period_id,old.id)
    const target={approve:'approved',unapprove:'draft',reverse:'reversed',cancel:'cancelled'}[action]
    if(!target||b.state!==target||b.version!==old.version+1||['voucher_id','source_fingerprint','plan_fingerprint','preview_json','voucher_basis_json','created_at','created_by'].some(k=>!valuationEqual(b[k],old[k])))throw Error()
    if(action!=='cancel'){
      const actual=action==='reverse'?after.reversal.voucher:after.journal.voucher
      if(!receipt||['id','company_id','period_id','status','is_deleted','currency_revaluation_batch_id','total_debit','total_credit','reversal_of_id','approved_by','approved_at','reversed_by','reversed_at'].some(k=>!valuationEqual(receipt[k],actual[k])))throw Error()
    }
    return after
  }catch{throw Error('调汇状态回读不一致，请核对实际批次，勿重复处理')}
}
