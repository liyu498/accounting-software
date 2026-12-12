import assert from 'node:assert/strict'
import test from 'node:test'
import {currencyDimensionData} from './fixtures/currency-dimension-data.mjs'
import {assertForeignOpeningPreviewReconciled,foreignOpeningDeletionInput,persistForeignOpeningPreview} from '../src/lib/currencyOpeningWorkflow.js'
const flow=await import('../src/lib/currencyDimensionWorkflow.js').catch(()=>null)
const storage=()=>{const map=new Map();return {getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,value)}}
test('joint currency and auxiliary cells reconcile both independent original amounts and category marginals',()=>{
  assert.ok(flow,'joint auxiliary currency workflow missing')
  const {context,draft}=currencyDimensionData(),input=flow.dimensionInput(draft,context,null)
  assert.equal(input.cells.length,3);assert.equal(input.cells.find(row=>row.currency_id==='usd'&&row.original_balance===4.123456).base_balance,31.25)
  assert.equal(input.expected_items.length,4)
  assert.equal(flow.dimensionBasis(context.source).parent_version,1)
})
test('matching currency totals do not hide a wrong auxiliary marginal or duplicated joint key',()=>{
  assert.ok(flow,'joint auxiliary currency workflow missing')
  const {context,draft}=currencyDimensionData(),wrong=structuredClone(draft)
  wrong.cells[2].auxiliaryItems[1].itemId='pa'
  assert.throws(()=>flow.dimensionInput(wrong,context,null),/辅助.*不一致/)
  assert.throws(()=>flow.dimensionInput({...draft,cells:[...draft.cells,draft.cells[0]]},context,null),/重复/)
  const missing=structuredClone(draft);missing.cells[0].auxiliaryItems=[]
  assert.throws(()=>flow.dimensionInput(missing,context,null),/必填/)
})
test('zero currency components need an explicit no-auxiliary-balance acknowledgment',()=>{
  assert.ok(flow,'joint auxiliary currency workflow missing')
  const {context}=currencyDimensionData(),zero=structuredClone(context)
  zero.source.parent.base_currency_balance=0;zero.source.parent.allocations[0].original_balance=0;zero.source.parent.allocations[0].base_balance=0
  zero.source.control.opening_debit=0
  zero.source.financial_auxiliary.forEach(row=>row.allocations=[])
  assert.throws(()=>flow.dimensionInput({sourceNote:'零余额确认',zeroCurrencies:[],cells:[]},zero,null),/零余额|未分配/)
  assert.equal(flow.dimensionInput({sourceNote:'零余额确认',zeroCurrencies:['cny','usd'],cells:[]},zero,null).zero_currencies.length,2)
})
test('source fingerprints survive normal financial confirmation but detect parent or auxiliary balance changes',()=>{
  assert.ok(flow,'joint auxiliary currency workflow missing')
  const {context}=currencyDimensionData(),posted=structuredClone(context.source)
  posted.control.initial_id='posted-balance';posted.control.financial_source='posted';posted.control.updated_at='confirmed'
  assert.deepEqual(flow.dimensionBasis(posted),flow.dimensionBasis(context.source))
  posted.parent.version=2;assert.notDeepEqual(flow.dimensionBasis(posted),flow.dimensionBasis(context.source))
  posted.parent.version=1;posted.financial_auxiliary[0].allocations[0].opening_debit=68.74
  assert.notDeepEqual(flow.dimensionBasis(posted),flow.dimensionBasis(context.source))
})
test('preview writes preserve the complete definition and reject stale reads, closed periods and failed storage',()=>{
  assert.ok(flow,'joint auxiliary currency workflow missing')
  const {context,draft}=currencyDimensionData(),doc=storage(),input=flow.dimensionInput(draft,context,null)
  const saved=flow.persistDimensionPreview(doc,input,context,null)
  assert.equal(saved.version,1);assert.equal(saved.cells.find(row=>row.original_balance===4.123456).base_balance,31.25)
  assert.throws(()=>flow.persistDimensionPreview(doc,input,context,null),/原定义/)
  assert.throws(()=>flow.dimensionInput(draft,{...context,period_status:'closed'},null),/结账/)
  assert.throws(()=>flow.dimensionInput(draft,{...context,definition:saved,finalized_at:'confirmed'},saved),/锁定/)
  assert.throws(()=>flow.persistDimensionPreview({getItem:()=>null,setItem:()=>{throw new Error('QuotaExceeded')}},input,context,null),/QuotaExceeded/)
  assert.throws(()=>flow.validateDimensionReceipt(input,{...saved,cells:[]},null),/回读/)
})
test('absent financial auxiliary sources are not zero and selected directory changes reject stale saves',()=>{
  const {context,draft}=currencyDimensionData(),missing=structuredClone(context)
  missing.source.financial_auxiliary[0].set=null;missing.source.financial_auxiliary[0].allocations=[]
  assert.throws(()=>flow.dimensionInput(draft,missing,null),/明确登记/)
  const input=flow.dimensionInput(draft,context,null),changed=structuredClone(context)
  changed.items[0].name='晚到更名'
  assert.throws(()=>flow.persistDimensionPreview(storage(),input,changed,null),/原定义已变化/)
  assert.throws(()=>flow.validateDimensionContext({...context,definition:{company_id:'b'}},'a','p','1002'),/原定义/)
})
test('source changes and corrupt receipts remain visible while ordinary item renames preserve historical reconciliation',()=>{
  const {context,draft}=currencyDimensionData(),doc=storage(),input=flow.dimensionInput(draft,context,null),saved=flow.persistDimensionPreview(doc,input,context,null)
  const current={...structuredClone(context),definition:saved};current.items[0].name='历史更名';current.items[0].is_enabled=0
  assert.equal(flow.dimensionIssue(current),'')
  current.source.parent.version++;assert.match(flow.dimensionIssue(current),/来源已变化/)
  assert.throws(()=>flow.readDimensionPreview({getItem:()=>'{broken'},'a','p','1002'),/损坏/)
  assert.throws(()=>flow.persistDimensionPreview({getItem:()=>null,setItem:()=>{}},input,context,null),/回读不一致/)
})
test('credit opening combinations preserve signed original amounts and independent carrying values',()=>{
  const {context,draft}=currencyDimensionData(),s=context.source
  s.control.opening_credit=s.control.opening_debit;s.control.opening_debit=0
  s.parent.base_currency_balance=-s.parent.base_currency_balance
  for(const row of s.parent.allocations){row.original_balance=-row.original_balance;row.base_balance=-row.base_balance}
  for(const a of s.financial_auxiliary)for(const row of a.allocations){row.opening_credit=row.opening_debit;row.opening_debit=0}
  for(const row of draft.cells){row.originalBalance=String(-Number(row.originalBalance));row.baseBalance=String(-Number(row.baseBalance))}
  const input=flow.dimensionInput(draft,context,null),saved=flow.persistDimensionPreview(storage(),input,context,null)
  assert.ok(saved.cells.some(row=>row.original_balance===-4.123456&&row.base_balance===-31.25))
  assert.equal(flow.dimensionIssue({...context,definition:saved}),'')
})
test('actual preview financial confirmation and parent deletion honor the joint allocation source',()=>{
  const {context,draft}=currencyDimensionData(),s=context.source,doc=storage(),records=[{companyId:'a',period:'2026-11',accountCode:'1002',openingDebit:100,openingCredit:0,updatedAt:'original'}]
  for(const[key,value]of Object.entries({'accounting-preview-currencies-v1':s.currencies,'accounting-preview-account-code-data-v1':[s.control.account],'accounting-preview-currency-openings-v1':[s.parent],'accounting-preview-auxiliary-openings-v1':s.financial_auxiliary,'accounting-preview-auxiliary-archive-v1':{categories:s.categories,items:context.items.map(i=>({...i,remarks:null})),account_links:s.links,account_link_scopes:[{company_id:'a',account_code:'1002'}]}}))doc.setItem(key,JSON.stringify(value))
  assert.throws(()=>assertForeignOpeningPreviewReconciled(doc,'a','p','2026-11',records),/未分配/)
  flow.persistDimensionPreview(doc,flow.dimensionInput(draft,context,null),context,null)
  assert.doesNotThrow(()=>assertForeignOpeningPreviewReconciled(doc,'a','p','2026-11',records))
  const parent={company_id:'a',period_id:'p',opening_period_id:'p',opening_period_label:'2026-11',period_status:'open',financial_finalized_at:null,base_currency:s.base_currency,currencies:s.currencies,controls:[s.control],sets:[s.parent]}
  assert.throws(()=>persistForeignOpeningPreview(doc,foreignOpeningDeletionInput(s.parent,parent),parent,s.parent,{remove:true}),/先删除辅助原币/)
  assert.equal(JSON.parse(doc.getItem('accounting-preview-currency-openings-v1')).length,1)
})
