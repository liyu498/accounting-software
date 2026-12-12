import test from 'node:test'
import assert from 'node:assert/strict'
import {currencyValuationData} from './fixtures/currency-valuation-data.mjs'
const flow=await import('../src/lib/currencyValuationWorkflow.js').catch(()=>null)
test('valuation accumulates opening and approved signed activity across periods, not default quotes or only this month',()=>{
  assert.ok(flow,'currency valuation workflow missing')
  const {source}=currencyValuationData(),result=flow.buildValuationPositions(source),row=result.positions.find(r=>r.currency_id==='usd')
  assert.equal(row.original_balance,10.5);assert.equal(row.base_balance,74.75);assert.equal(row.adjusted_balance,75.6);assert.equal(row.difference,0.85);assert.equal(row.status,'ready')
  assert.equal(row.sources.length,4);assert.deepEqual(result.issues,[])
})
test('reversed originals remain posted alongside their signed reversal, consistent with the actual ledger',()=>{
  const {source}=currencyValuationData();source.entries[0].status='reversed'
  assert.equal(flow.buildValuationPositions(source).positions[0].original_balance,10.5)
})
test('missing originals and unassigned local activity never become zero or an inferred foreign balance',()=>{
  assert.ok(flow,'currency valuation workflow missing')
  const {source}=currencyValuationData();source.entries[0].original_amount=null
  const row=flow.buildValuationPositions(source).positions.find(r=>r.currency_id==='usd')
  assert.equal(row.original_balance,null);assert.equal(row.adjusted_balance,null);assert.match(row.issues.join(' '),/缺少原币/)
  const next=currencyValuationData().source;next.entries[0].currency_id=null;next.entries[0].original_amount=null;next.entries[0].exchange_rate=null
  assert.ok(flow.buildValuationPositions(next).positions.some(r=>r.currency_id===null&&r.original_balance===null&&r.status==='blocked'))
})
test('historical cost and special-policy projects do not silently create profit-loss adjustments',()=>{
  assert.ok(flow,'currency valuation workflow missing')
  const {source}=currencyValuationData();source.policies[0].classification='historical_cost';source.policies[0].treatment='none'
  let row=flow.buildValuationPositions(source).positions[0];assert.equal(row.status,'excluded');assert.equal(row.adjusted_balance,null);assert.equal(row.difference,null)
  source.policies[0].classification='monetary';source.policies[0].treatment='manual'
  row=flow.buildValuationPositions(source).positions[0];assert.equal(row.status,'manual');assert.equal(row.difference,0.85)
})
test('each auxiliary combination carries its own signed amounts once and missing required dimensions block',()=>{
  assert.ok(flow,'currency valuation workflow missing')
  const {source}=currencyValuationData();source.links=[{company_id:'a',account_code:'1002',auxiliary_category_id:'customer',is_required:1}];source.categories=[{id:'customer',company_id:'a',code:'CUS',name:'客户'}];source.items=[{id:'item',company_id:'a',category_id:'customer',code:'C1',name:'客户甲',is_enabled:1}]
  for(const row of [...source.openings,...source.entries])row.auxiliary_items=[{auxiliary_category_id:'customer',auxiliary_item_id:'item'}]
  assert.equal(flow.buildValuationPositions(source).positions[0].original_balance,10.5)
  source.entries[0].auxiliary_items=[]
  assert.ok(flow.buildValuationPositions(source).positions.some(r=>r.issues.some(i=>i.includes('必填辅助'))))
})
test('an explicitly confirmed empty auxiliary currency has no required item but is not an unknown opening',()=>{
  const {source}=currencyValuationData();source.entries=[];source.links=[{company_id:'a',account_code:'1002',auxiliary_category_id:'customer',is_required:1}]
  source.openings=[{...source.openings[0],original_balance:0,base_balance:0,explicit_zero:true}];source.balances[0].closing_debit=0
  const row=flow.buildValuationPositions(source).positions[0];assert.equal(row.status,'no_change');assert.equal(row.original_balance,0)
})
test('legacy stored transaction rates must reconcile with their independent original amount',()=>{
  const {source}=currencyValuationData();source.entries[0].exchange_rate=8
  assert.match(flow.buildValuationPositions(source).positions[0].issues.join(' '),/折算不一致/)
})
test('policy writes are versioned, explicit about treatment and reject stale, closed or invalid account definitions',()=>{
  assert.ok(flow,'currency valuation workflow missing')
  const {source,policy,account,periods}=currencyValuationData(),context={company_id:'a',period:source.period,periods,accounts:[account],policies:[policy],opening_period_id:'opening'}
  const draft={accountCode:'1002',classification:'monetary',treatment:'profit_loss',openingMode:'registered',balanceStartPeriodId:'opening',source:'本期合同复核'}
  const input=flow.valuationPolicyInput(draft,context,null);assert.equal(input.expected_effective.id,'policy');assert.equal(input.expected_policy,null)
  assert.throws(()=>flow.valuationPolicyInput({...draft,treatment:''},context,null),/处理口径/)
  assert.throws(()=>flow.valuationPolicyInput(draft,{...context,period:{...source.period,status:'closed'},periods:periods.map(p=>({...p,status:'closed'}))},null),/结账/)
  assert.throws(()=>flow.valuationPolicyInput(draft,{...context,accounts:[{...account,account_type:'equity'}]},null),/货币性/)
})
test('preview policy overrides preserve history and reject stale originals, storage errors and bad receipts',()=>{
  const {source,policy,account,periods}=currencyValuationData(),context={company_id:'a',period:source.period,periods,accounts:[account],policies:[policy],opening_period_id:'opening'},map=new Map([[flow.valuationPolicyKey,JSON.stringify([policy])]]),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)}
  const draft={accountCode:'1002',classification:'monetary',treatment:'profit_loss',openingMode:'registered',balanceStartPeriodId:'opening',source:'本期合同复核'},input=flow.valuationPolicyInput(draft,context,null)
  const saved=flow.persistValuationPolicyPreview(storage,input,context,null);assert.equal(saved.version,1);assert.equal(flow.readValuationPolicies(storage).find(p=>p.id==='policy').source,policy.source)
  assert.throws(()=>flow.persistValuationPolicyPreview(storage,input,context,null),/原定义/)
  assert.throws(()=>flow.validateValuationPolicyReceipt(input,{...saved,treatment:'manual'},null),/回读/)
  const current={...context,policies:flow.readValuationPolicies(storage)},remove=flow.valuationPolicyDeletionInput(current,saved)
  flow.persistValuationPolicyPreview(storage,remove,current,saved,{remove:true});assert.equal(flow.readValuationPolicies(storage).length,1)
  assert.throws(()=>flow.persistValuationPolicyPreview({getItem:()=>JSON.stringify([policy]),setItem:()=>{throw new Error('quota')}},input,context,null),/quota/)
})
