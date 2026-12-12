import test from 'node:test'
import assert from 'node:assert/strict'
import {currencyValuationData} from './fixtures/currency-valuation-data.mjs'
import {buildValuationPositions} from '../src/lib/currencyValuationWorkflow.js'
import {expectedRevaluationPlan,revaluationPreviewInput} from '../src/lib/currencyRevaluationWorkflow.js'
const flow=await import('../src/lib/currencyRevaluationManagedWorkflow.js').catch(()=>null)
const normalize=j=>{const v=structuredClone(j);for(const k of ['status','approved_by','approved_at','reversed_by','reversed_at','is_deleted','deleted_at','modified_by','modified_at','voucher_number','sequence_num','attachment_count'])delete v.voucher[k];return JSON.stringify(v)}
function data(){
  const{source,account}=currencyValuationData();source.accounts.push({...account,code:'6603',name:'汇兑损益',account_type:'expense'})
  const book={source,...buildValuationPositions(source),fingerprint:'a'.repeat(64),checked_at:'2026-12-06T00:00:00Z'},word={id:'word',company_id:'a',word_code:'J',word_name:'记',is_enabled:1},input=revaluationPreviewInput({wordId:'word',offsetAccountCode:'6603',offsetAuxiliaryItems:[],source:'期末复核',acknowledgeManual:false},book,[word]),preview={...expectedRevaluationPlan(input,book,[word]),plan_fingerprint:'b'.repeat(64),checked_at:'2026-12-06T00:00:00Z'}
  const voucher={id:'voucher',company_id:'a',period_id:'current',voucher_word_id:'word',voucher_number:'记-6',sequence_num:6,voucher_date:'2026-12-31',summary:'期末调汇 · 期末复核',attachment_count:0,status:'draft',total_debit:0.85,total_credit:0.85,version:1,created_by:'真实经办人',created_at:'2026-12-06T00:00:00Z',modified_by:null,modified_at:null,approved_by:null,approved_at:null,reversed_by:null,reversed_at:null,reversal_of_id:null,is_system:1,reference_number:'FX-batch',is_settlement:0,settlement_rule_id:null,is_deleted:0,deleted_at:null,currency_revaluation_batch_id:'batch'}
  const journal={voucher,entries:preview.lines.map(l=>({id:'e'+l.line_num,voucher_id:'voucher',line_num:l.line_num,account_code:l.account_code,account_name:l.account_name,direction:l.direction,amount:l.amount,summary:voucher.summary,auxiliary_items:l.auxiliary_items,auxiliary_type:null,auxiliary_id:null,doc_number:null,quantity:null,unit_price:null,unit:null,currency_id:null,exchange_rate:null,original_amount:null,created_at:voucher.created_at})),auxiliary_rows:[]}
  const batch={id:'batch',company_id:'a',period_id:'current',voucher_id:'voucher',reversal_voucher_id:null,state:'draft',version:1,source_fingerprint:book.fingerprint,plan_fingerprint:preview.plan_fingerprint,preview_json:JSON.stringify(preview),voucher_basis_json:normalize(journal),reversal_basis_json:null,owned_attributions_json:'[]',reversal_attributions_json:'[]',post_fingerprint:null,source_note:preview.input.source,total_debit:0.85,total_credit:0.85,created_at:voucher.created_at,updated_at:voucher.created_at,created_by:'真实经办人',updated_by:'真实经办人'}
  const detail={batch,journal,reversal:null,references:{currencies:[{id:'usd',company_id:'a',code:'USD',name:'美元'}],categories:[],items:[]}},summary={...batch,voucher_number:voucher.voucher_number,reversal_number:null,integrity_error:null}
  return{book,words:[word],preview,detail,summary,context:{company_id:'a',period:source.period,book,words:[word],batches:[summary],source_error:null}}
}
test('managed revaluation context preserves controlled history when the current source cannot be read',()=>{
  assert.ok(flow,'managed revaluation workflow missing');const d=data();assert.equal(flow.validateManagedRevaluationContext(d.context,'a','current'),d.context)
  const broken={...d.context,book:null,source_error:'实际报价待修复'};assert.equal(flow.validateManagedRevaluationContext(broken,'a','current'),broken)
  assert.throws(()=>flow.validateManagedRevaluationContext({...broken,source_error:null},'a','current'),/来源/)
  assert.throws(()=>flow.validateManagedRevaluationContext({...d.context,batches:[d.summary,{...d.summary,id:'second',voucher_id:'second-voucher'}]},'a','current'),/批次/)
  assert.throws(()=>flow.validateManagedRevaluationContext(d.context,'b','current'),/范围/)
})
test('managed creation receipt must preserve the reviewed plan and raw pure-base entries',()=>{
  assert.ok(flow);const d=data();assert.equal(flow.validateManagedCreationReceipt(d.detail,d.preview,d.book,d.words),d.detail)
  for(const change of [r=>r.journal.entries[0].amount=99,r=>r.journal.entries[0].original_amount=0,r=>r.journal.entries[0].currency_id='usd',r=>r.journal.voucher.currency_revaluation_batch_id='wrong',r=>r.batch.source_fingerprint='c'.repeat(64),r=>r.batch.version=2]){const bad=structuredClone(d.detail);change(bad);bad.batch.voucher_basis_json=normalize(bad.journal);assert.throws(()=>flow.validateManagedCreationReceipt(bad,d.preview,d.book,d.words),/回读/)}
})
test('controlled detail is independently validated against plan, not only a matching stored journal basis',()=>{
  assert.ok(flow);const d=data();assert.equal(flow.validateManagedRevaluationDetail(d.detail,'a','current','batch'),d.detail)
  for(const change of [r=>r.journal.entries[0].direction='credit',r=>r.journal.entries[1].account_code='1002',r=>r.journal.entries[0].amount=0.86,r=>r.journal.entries.push({...r.journal.entries[0],id:'extra'})]){const bad=structuredClone(d.detail);change(bad);bad.batch.voucher_basis_json=normalize(bad.journal);assert.throws(()=>flow.validateManagedRevaluationDetail(bad,'a','current','batch'),/回读/)}
})
test('managed transition receipts reject wrong lifecycle versions, links and actual status',()=>{
  assert.ok(flow);const d=data(),cancelled=structuredClone(d.detail);cancelled.batch.state='cancelled';cancelled.batch.version=2;cancelled.journal.voucher.is_deleted=1;cancelled.journal.voucher.deleted_at='2026-12-06T01:00:00Z'
  assert.equal(flow.validateManagedTransitionReceipt(d.detail,cancelled,'cancel',null),cancelled)
  assert.throws(()=>flow.validateManagedTransitionReceipt(d.detail,{...cancelled,batch:{...cancelled.batch,version:3}},'cancel',null),/回读/)
  assert.throws(()=>flow.validateManagedTransitionReceipt(d.detail,cancelled,'approve',cancelled.journal.voucher),/回读/)
})
test('managed readonly entries distinguish source currency from the pure-base loss offset',()=>{
  assert.ok(flow?.managedRevaluationEntries,'managed readonly entry model missing')
  const d=data();d.detail.references={currencies:[{id:'usd',company_id:'a',code:'USD',name:'美元'}],categories:[],items:[]}
  const before=JSON.stringify(d.detail),rows=flow.managedRevaluationEntries(d.detail)
  assert.equal(rows.length,2);assert.equal(rows[0].source_currency_label,'USD · 美元');assert.equal(rows[0].carrying_currency_id,'usd');assert.equal(rows[0].original_quantity_change,0)
  assert.equal(rows[1].source_currency_label,'USD · 美元');assert.equal(rows[1].carrying_currency_id,null);assert.equal(rows[1].original_quantity_change,null);assert.equal(rows[1].role,'offset')
  assert.equal(rows[0].debit,0.85);assert.equal(rows[0].credit,0);assert.equal(rows[1].credit,0.85);assert.equal(JSON.stringify(d.detail),before)
  assert.throws(()=>flow.managedRevaluationEntries(d.detail,true),/红字/)
})
test('readonly names do not fabricate missing directories or expose another company',()=>{
  assert.ok(flow?.managedRevaluationEntries)
  const d=data();d.detail.references={currencies:[],categories:[],items:[]}
  assert.match(flow.managedRevaluationEntries(d.detail)[0].source_currency_label,/档案缺失.*usd/)
  d.detail.references.currencies=[{id:'usd',company_id:'b',code:'USD',name:'其他账套名称'}]
  assert.throws(()=>flow.managedRevaluationEntries(d.detail),/回读|范围|档案/)
})
