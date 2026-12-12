import test from 'node:test'
import assert from 'node:assert/strict'
import {currencyValuationData} from './fixtures/currency-valuation-data.mjs'
import {buildValuationPositions} from '../src/lib/currencyValuationWorkflow.js'
const flow=await import('../src/lib/currencyRevaluationWorkflow.js').catch(()=>null)
const word={id:'word',company_id:'a',word_code:'J',word_name:'记',is_enabled:1}
function data(){const{source,account}=currencyValuationData();source.accounts.push({...account,code:'6603',name:'汇兑损益',account_type:'expense'});return {book:{source,...buildValuationPositions(source),fingerprint:'a'.repeat(64),checked_at:new Date().toISOString()},words:[word],draft:{wordId:'word',offsetAccountCode:'6603',offsetAuxiliaryItems:[],source:'期末逐笔复核',acknowledgeManual:false}}}
test('revaluation preview retains currency and auxiliary grouping without inventing original movements',()=>{
  assert.ok(flow,'revaluation preview workflow missing');const {book,words,draft}=data(),i=flow.revaluationPreviewInput(draft,book,words),p=flow.expectedRevaluationPlan(i,book,words)
  assert.equal(i.voucher_date,'2026-12-31');assert.equal(p.total_debit,0.85);assert.equal(p.total_credit,0.85);assert.equal(p.lines.length,2);assert.equal(p.positions[0].original_balance,10.5)
  assert.deepEqual(p.lines.map(l=>[l.direction,l.amount,l.carrying_currency_id,l.original_quantity_change,l.currency_id,l.original_amount,l.exchange_rate]),[['debit',0.85,'usd',0,null,null,null],['credit',0.85,null,null,null,null,null]])
  assert.equal(book.source.entries.length,5);assert.equal(book.source.attributions,undefined)
})
test('revaluation receipt rejects altered amounts, direction, raw original, target, source and omitted exclusions',()=>{
  assert.ok(flow);const{book,words,draft}=data(),i=flow.revaluationPreviewInput(draft,book,words),p={...flow.expectedRevaluationPlan(i,book,words),plan_fingerprint:'b'.repeat(64),checked_at:new Date().toISOString()}
  assert.equal(flow.validateRevaluationPreviewReceipt(p,i,book,words),p)
  for(const change of [r=>r.lines[0].amount=0.86,r=>r.lines[0].direction='credit',r=>r.lines[0].original_amount=0,r=>r.lines[1].account_code='1002',r=>r.input.expected_fingerprint='c'.repeat(64),r=>r.lines=[],r=>r.positions[0].difference=99,r=>r.total_debit=0,r=>r.status='approved',r=>r.input.source='篡改来源']){const bad=structuredClone(p);change(bad);assert.throws(()=>flow.validateRevaluationPreviewReceipt(bad,i,book,words),/回读/)}
})
test('source errors, stale input, disabled or parent target, missing target selection and special policy are not silently ignored',()=>{
  assert.ok(flow);let{book,words,draft}=data();assert.throws(()=>flow.revaluationPreviewInput({...draft,offsetAccountCode:''},book,words),/科目/)
  assert.throws(()=>flow.revaluationPreviewInput({...draft,source:''},book,words),/依据/)
  assert.throws(()=>flow.revaluationPreviewInput(draft,book,[{...word,is_enabled:0}]),/凭证字/)
  book.source.accounts.find(a=>a.code==='6603').is_enabled=0;assert.throws(()=>flow.revaluationPreviewInput(draft,book,words),/末级/)
  ;({book,words,draft}=data());book.source.policies[0].treatment='manual';Object.assign(book,buildValuationPositions(book.source));assert.throws(()=>flow.revaluationPreviewInput(draft,book,words),/专项/)
  const i=flow.revaluationPreviewInput({...draft,acknowledgeManual:true},book,words),p=flow.expectedRevaluationPlan(i,book,words);assert.equal(p.lines.length,0);assert.equal(p.status,'manual_only');assert.equal(p.exclusions[0].status,'manual');assert.throws(()=>flow.validateRevaluationPreviewReceipt({...p,exclusions:[],plan_fingerprint:'b'.repeat(64),checked_at:new Date().toISOString()},i,book,words),/回读/)
  ;({book,words,draft}=data());const i2=flow.revaluationPreviewInput(draft,book,words);assert.throws(()=>flow.expectedRevaluationPlan({...i2,expected_fingerprint:'b'.repeat(64)},book,words),/来源/)
  book.source.entries[1].original_amount=null;Object.assign(book,buildValuationPositions(book.source));assert.throws(()=>flow.revaluationPreviewInput(draft,book,words),/来源/)
})
test('target auxiliaries use actual IDs, require every mandatory category and reject duplicate or disabled items',()=>{
  assert.ok(flow);const{book,words,draft}=data();book.source.categories=[{id:'department',company_id:'a',code:'DEP',name:'部门'}];book.source.links=[{id:'l',company_id:'a',account_code:'6603',auxiliary_category_id:'department',is_required:1}];book.source.items=[{id:'d',category_id:'department',company_id:'a',code:'FIN',name:'财务',is_enabled:1}];Object.assign(book,buildValuationPositions(book.source))
  assert.throws(()=>flow.revaluationPreviewInput(draft,book,words),/辅助/);draft.offsetAuxiliaryItems=[{auxiliary_category_id:'department',auxiliary_item_id:'d'}];const i=flow.revaluationPreviewInput(draft,book,words);assert.equal(flow.expectedRevaluationPlan(i,book,words).lines[1].auxiliary_items[0].auxiliary_item_id,'d')
  assert.throws(()=>flow.revaluationPreviewInput({...draft,offsetAuxiliaryItems:[...draft.offsetAuxiliaryItems,...draft.offsetAuxiliaryItems]},book,words),/辅助/);book.source.items[0].is_enabled=0;assert.throws(()=>flow.revaluationPreviewInput(draft,book,words),/辅助/)
})
