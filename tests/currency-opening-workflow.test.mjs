import assert from 'node:assert/strict'
import test from 'node:test'
const flow = await import('../src/lib/currencyOpeningWorkflow.js').catch(() => null)
const cny = { id:'cny', company_id:'a', code:'CNY', name:'人民币', exchange_rate:1, is_base:1 }
const usd = { id:'usd', company_id:'a', code:'USD', name:'美元', exchange_rate:7.9, is_base:0 }
const account = { company_id:'a',code:'1002',name:'银行存款',account_type:'asset',normal_balance:'debit',level:1,parent_code:null,is_detail:1,is_enabled:1,has_quantity:0,has_auxiliary:0,default_unit:null }
const control = { account, initial_id:'initial',opening_debit:100,opening_credit:0,updated_at:'original',financial_source:'draft' }
const context = { company_id:'a',period_id:'p',opening_period_id:'p',opening_period_label:'2026-11',period_status:'open',financial_finalized_at:null,base_currency:cny,currencies:[cny,usd],controls:[control],sets:[] }
const draft = { accountCode:'1002',baseCurrencyBalance:'28.75',source:'启用前原账簿',allocations:[{currencyId:'usd',originalBalance:'10.123456',baseBalance:'71.25'}] }
const storage = initial => { const rows=new Map(Object.entries(initial));return {getItem:key=>rows.get(key)??null,setItem:(key,value)=>rows.set(key,value)} }

test('foreign opening preserves independent historic original and carrying balances instead of using a current rate',()=>{
  assert.ok(flow,'foreign opening workflow missing')
  const input=flow.foreignOpeningInput(draft,context,null)
  assert.equal(input.allocations[0].original_balance,10.123456)
  assert.equal(input.allocations[0].base_balance,71.25)
  assert.equal(input.base_currency_balance,28.75)
  assert.deepEqual(input.expected_control,control)
  assert.deepEqual(input.expected_base_currency,cny)
  assert.equal(input.expected_finalized_at,null)
})
test('foreign opening reconciles exact cents and supports credit balances and explicit zero components',()=>{
  assert.ok(flow,'foreign opening workflow missing')
  assert.throws(()=>flow.foreignOpeningInput({...draft,baseCurrencyBalance:'28.74'},context,null),/差额|一致/)
  const credit={...context,controls:[{...control,opening_debit:0,opening_credit:100}]}
  assert.equal(flow.foreignOpeningInput({...draft,baseCurrencyBalance:'-28.75',allocations:[{currencyId:'usd',originalBalance:'-10',baseBalance:'-71.25'}]},credit,null).allocations[0].original_balance,-10)
  assert.equal(flow.foreignOpeningInput({...draft,baseCurrencyBalance:'100',allocations:[]},context,null).allocations.length,0)
  assert.throws(()=>flow.foreignOpeningInput({...draft,baseCurrencyBalance:''},context,null),/不能为空/)
})
test('foreign opening rejects invalid precision, duplicate/base/foreign currencies, closed periods and changed original definitions',()=>{
  assert.ok(flow,'foreign opening workflow missing')
  for(const patch of [{currencyId:'cny'},{currencyId:'other'},{originalBalance:'0.0000001'},{baseBalance:'71.251'},{baseBalance:'Infinity'}])assert.throws(()=>flow.foreignOpeningInput({...draft,allocations:[{...draft.allocations[0],...patch}]},context,null),/币种|原币|本币/)
  assert.throws(()=>flow.foreignOpeningInput({...draft,allocations:[...draft.allocations,...draft.allocations]},context,null),/重复/)
  assert.throws(()=>flow.foreignOpeningInput(draft,{...context,period_status:'closed'},null),/结账/)
  assert.throws(()=>flow.foreignOpeningInput(draft,{...context,opening_period_id:'other'},null),/启用期间/)
  assert.throws(()=>flow.foreignOpeningInput(draft,{...context,controls:[]},null),/财务期初/)
})
test('preview allocation changes require the complete original and preserve unrelated records without posting financial balances',()=>{
  assert.ok(flow,'foreign opening workflow missing')
  const foreign={id:'foreign-set',company_id:'b',period_id:'other',account_code:'1002',base_currency_id:'b-cny',base_currency_balance:0,source:'其他账套',version:1,created_at:'original',updated_at:'original',updated_by:'other',allocations:[],future_metadata:{keep:0}}
  const doc=storage({'accounting-preview-currency-openings-v1':JSON.stringify([foreign])}),input=flow.foreignOpeningInput(draft,context,null)
  const saved=flow.persistForeignOpeningPreview(doc,input,context,null)
  assert.equal(saved.version,1)
  assert.equal(saved.allocations[0].base_balance,71.25)
  const changed={...context,sets:[saved]}
  const updated=flow.persistForeignOpeningPreview(doc,flow.foreignOpeningInput({...draft,source:'复核来源'},changed,saved),changed,saved)
  assert.equal(updated.version,2)
  assert.deepEqual(JSON.parse(doc.getItem('accounting-preview-currency-openings-v1')).find(row=>row.id==='foreign-set'),foreign)
  assert.throws(()=>flow.persistForeignOpeningPreview(doc,input,changed,saved),/原定义/)
  assert.equal(doc.getItem('accounting-preview-initial-balances-v2'),null)
  assert.throws(()=>flow.validateForeignOpeningReceipt(input,{...updated,base_currency_balance:0},saved),/回读/)
})
test('confirmed opening permits one explicit supplement but never edits or deletes a recorded allocation',()=>{
  assert.ok(flow,'foreign opening workflow missing')
  const locked={...context,financial_finalized_at:'confirmed',controls:[{...control,financial_source:'posted'}]}
  const prepared=flow.foreignOpeningInput(draft,locked,null),doc=storage({})
  const saved=flow.persistForeignOpeningPreview(doc,prepared,locked,null)
  assert.throws(()=>flow.foreignOpeningInput(draft,{...locked,sets:[saved]},saved),/锁定/)
  assert.throws(()=>flow.persistForeignOpeningPreview(doc,prepared,{...locked,sets:[saved]},saved,{remove:true}),/锁定/)
})
test('allocation source failures and quota errors do not turn unknown balances into zero',()=>{
  assert.ok(flow,'foreign opening workflow missing')
  const doc=storage({'accounting-preview-currency-openings-v1':'{broken'})
  assert.throws(()=>flow.readForeignOpeningPreview(doc,'a','p'),/外币期初/)
  const blocked={getItem:()=>null,setItem:()=>{throw new Error('QuotaExceeded')}}
  assert.throws(()=>flow.persistForeignOpeningPreview(blocked,flow.foreignOpeningInput(draft,context,null),context,null),/QuotaExceeded/)
})

test('preview financial confirmation and deletion cannot hide changed or missing foreign allocations',()=>{
  assert.ok(flow,'foreign opening workflow missing')
  const doc=storage({}),prepared=flow.foreignOpeningInput(draft,context,null),saved=flow.persistForeignOpeningPreview(doc,prepared,context,null)
  const records=[{companyId:'a',period:'2026-11',accountCode:'1002',openingDebit:100,openingCredit:0}]
  assert.doesNotThrow(()=>flow.assertForeignOpeningPreviewReconciled(doc,'a','p','2026-11',records))
  assert.throws(()=>flow.assertForeignOpeningPreviewReconciled(doc,'a','p','2026-11',[{...records[0],openingDebit:101}]),/外币期初/)
  const changed={...context,controls:[{...control,opening_debit:101}],sets:[saved]}
  const deletion=flow.foreignOpeningDeletionInput(saved,changed)
  flow.persistForeignOpeningPreview(doc,deletion,changed,saved,{remove:true})
  assert.deepEqual(flow.readForeignOpeningPreview(doc,'a','p'),[])
})
