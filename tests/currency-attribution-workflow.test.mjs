import test from 'node:test'
import assert from 'node:assert/strict'
import {currencyValuationData} from './fixtures/currency-valuation-data.mjs'
import {buildValuationPositions} from '../src/lib/currencyValuationWorkflow.js'
const flow=await import('../src/lib/currencyAttributionWorkflow.js').catch(()=>null)
test('local carrying adjustments require explicit currency splits without inventing original quantities',()=>{
  assert.ok(flow,'currency attribution workflow missing')
  const {source}=currencyValuationData(),entry=source.entries[1]
  Object.assign(entry,{currency_id:null,original_amount:null,exchange_rate:null})
  const draft={entryId:entry.id,source:'原调汇明细复核',confirmNoOriginalChange:true,parts:[{currencyId:'usd',baseAmount:String(entry.amount)}]}
  const input=flow.currencyAttributionInput(draft,{source,fingerprint:'a'.repeat(64)},null)
  assert.equal(input.parts[0].base_amount,entry.amount)
  assert.throws(()=>flow.currencyAttributionInput({...draft,confirmNoOriginalChange:false},{source,fingerprint:'a'.repeat(64)},null),/原币/)
  assert.throws(()=>flow.currencyAttributionInput({...draft,parts:[{currencyId:'usd',baseAmount:'0.01'}]},{source,fingerprint:'a'.repeat(64)},null),/合计/)
  const row={id:'attr',company_id:'a',period_id:source.period.id,entry_id:entry.id,entry_basis_json:flow.currencyAttributionBasis(entry),source:draft.source,version:1,created_at:'now',updated_at:'now',updated_by:'复核员',parts:[{id:'part',attribution_id:'attr',currency_id:'usd',base_amount:entry.amount}]}
  source.attributions=[row]
  const resolved=flow.resolvedCurrencyEntries(source).find(r=>r.entry.id===entry.id)
  assert.equal(resolved.carrying,true);assert.equal(resolved.entry.original_amount,0);assert.equal(resolved.entry.currency_id,'usd')
  assert.equal(entry.currency_id,null,'must not rewrite the original voucher')
  const trace=buildValuationPositions(source).positions.flatMap(p=>p.sources).find(t=>t.kind==='carrying_adjustment')
  assert.equal(Object.is(trace.original_amount,-0),false,'explicit unchanged original quantity must not display negative zero')
})
test('attribution definitions retain signed cents, current-period versions and source identity',()=>{
  assert.ok(flow,'currency attribution workflow missing')
  const {source}=currencyValuationData(),entry=source.entries[1]
  Object.assign(entry,{currency_id:null,original_amount:null,exchange_rate:null,amount:-0.3})
  const draft={entryId:entry.id,source:'红字调汇原单',confirmNoOriginalChange:true,parts:[{currencyId:'usd',baseAmount:'-0.30'}]}
  const context={source,fingerprint:'a'.repeat(64)},input=flow.currencyAttributionInput(draft,context,null)
  assert.equal(input.parts[0].base_amount,-0.3)
  assert.throws(()=>flow.currencyAttributionInput({...draft,parts:[...draft.parts,...draft.parts]},context,null),/重复/)
  assert.throws(()=>flow.currencyAttributionInput({...draft,parts:[{currencyId:'cny',baseAmount:'-0.30'}]},context,null),/外币/)
  const saved={id:'a',company_id:'a',period_id:source.period.id,entry_id:entry.id,entry_basis_json:flow.currencyAttributionBasis(entry),source:draft.source,version:1,created_at:'now',updated_at:'now',updated_by:'复核员',parts:[{id:'p',attribution_id:'a',currency_id:'usd',base_amount:-0.3}]}
  source.attributions=[saved]
  entry.voucher_number='整理后编号';entry.status='reversed';entry.voucher_version++
  assert.equal(flow.resolvedCurrencyEntries(source).find(r=>r.carrying).entry.amount,-0.3)
  entry.amount=-0.31
  assert.throws(()=>flow.resolvedCurrencyEntries(source),/来源.*变化|原定义/)
})
test('attribution receipts must preserve the original entry basis and exact currency parts',()=>{
  assert.ok(flow,'currency attribution workflow missing')
  const {source}=currencyValuationData(),entry=source.entries[1];Object.assign(entry,{currency_id:null,original_amount:null,exchange_rate:null})
  const input=flow.currencyAttributionInput({entryId:entry.id,source:'原始依据',confirmNoOriginalChange:true,parts:[{currencyId:'usd',baseAmount:'7'}]},{source,fingerprint:'a'.repeat(64)},null)
  const saved={id:'attr',company_id:'a',period_id:source.period.id,entry_id:entry.id,entry_basis_json:flow.currencyAttributionBasis(entry),source:'原始依据',version:1,created_at:'now',updated_at:'now',updated_by:'复核员',parts:[{id:'p',attribution_id:'attr',currency_id:'usd',base_amount:7}]}
  assert.equal(flow.validateCurrencyAttributionReceipt(input,saved,null,entry),saved)
  assert.throws(()=>flow.validateCurrencyAttributionReceipt(input,{...saved,entry_basis_json:'{}'},null,entry),/回读/)
})
