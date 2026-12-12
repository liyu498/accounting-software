import assert from 'node:assert/strict'
import test from 'node:test'
const flow = await import('../src/lib/currencySettingsWorkflow.js').catch(() => null)
const cny = { id:'cny', company_id:'a', code:'CNY', name:'人民币', exchange_rate:1, is_base:1 }
const usd = { id:'usd', company_id:'a', code:'USD', name:'美元', exchange_rate:7.125, is_base:0 }
const period = { id:'p', company_id:'a', start_date:'2026-11-01', end_date:'2026-11-30', status:'open' }
const storage = initial => { const map=new Map(Object.entries(initial)); return {getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,value)} }
const input = { company_id:'a',code:'USD',name:'美元',exchange_rate:7.125,is_base:0 }

test('currency definitions keep unchanged legacy spelling and reject duplicate, invalid and base identity changes',()=>{
  assert.ok(flow,'currency settings workflow missing')
  const old={...usd,code:' usd ',name:' 美元 ',extra:{keep:false}}, rows=[cny,old]
  assert.deepEqual(flow.currencySettingsInput({code:old.code,name:old.name,rate:'7.25',isBase:false},'a',rows,old),{...input,code:old.code,name:old.name,exchange_rate:7.25,expected_currency:old})
  for(const patch of [{name:''},{rate:'Infinity'},{rate:'0'},{rate:'7.123456789'},{rate:'1000001'},{isBase:true}]) assert.throws(()=>flow.currencySettingsInput({code:'EUR',name:'欧元',rate:'8',isBase:false,...patch},'a',rows),/币种|汇率|本位币/)
  assert.throws(()=>flow.currencySettingsInput({code:'usd',name:'重复',rate:'7',isBase:false},'a',rows),/存在/)
  assert.throws(()=>flow.currencySettingsInput({code:'USD',name:cny.name,rate:'1',isBase:true},'a',rows,cny),/本位币/)
})
test('preview uses complete original snapshots, checks actual references, preserves unrelated data and never rewrites voucher quotes',()=>{
  assert.ok(flow,'currency settings workflow missing')
  const other={...usd,id:'b-usd',company_id:'b'},raw=[cny,{...usd,extra:{keep:0}},other]
  const doc=storage({'accounting-preview-currencies-v1':JSON.stringify(raw),'accounting-preview-vouchers-v1':JSON.stringify([{id:'v',company_id:'a',entries:[{currency_id:'usd',exchange_rate:6.9,original_amount:10,amount:69}]}])})
  const saved=flow.persistCurrencyDefinitionPreview(doc,{...input,name:'美元新名称',exchange_rate:7.25},usd)
  assert.equal(saved.exchange_rate,7.25)
  const actual=JSON.parse(doc.getItem('accounting-preview-currencies-v1'))
  assert.deepEqual(actual[1].extra,{keep:0});assert.deepEqual(actual[2],other)
  assert.equal(JSON.parse(doc.getItem('accounting-preview-vouchers-v1'))[0].entries[0].exchange_rate,6.9)
  assert.throws(()=>flow.persistCurrencyDefinitionPreview(doc,{...input,name:'旧名称'},usd),/原定义/)
  assert.throws(()=>flow.persistCurrencyDefinitionPreview(doc,{...saved,code:'USX'},saved),/引用|使用/)
  assert.throws(()=>flow.persistCurrencyDefinitionPreview(doc,saved,saved,{remove:true}),/引用|使用/)
  assert.throws(()=>flow.persistCurrencyDefinitionPreview(doc,cny,cny,{remove:true}),/本位币/)
})
test('closing quotes are period-specific, sourced and versioned, not copied from default transaction quotes',()=>{
  assert.ok(flow,'currency settings workflow missing')
  const doc=storage({'accounting-preview-currencies-v1':JSON.stringify([cny,usd])})
  assert.deepEqual(flow.readClosingRatesPreview(doc,'a','p'),[])
  const draft={currencyId:'usd',rate:'7.3',rateDate:'2026-11-28',source:'期末报价登记'}
  const prepared=flow.closingRateInput(draft,'a',period,[cny,usd])
  const saved=flow.persistClosingRatePreview(doc,prepared,null,{period,actor:'预览复核员'})
  assert.equal(saved.exchange_rate,7.3);assert.equal(saved.version,1);assert.equal(saved.updated_by,'预览复核员')
  assert.equal(flow.readClosingRatesPreview(doc,'a','p')[0].id,saved.id)
  assert.deepEqual(flow.readClosingRatesPreview(doc,'a','p-other'),[])
  assert.equal(JSON.parse(doc.getItem('accounting-preview-currencies-v1'))[1].exchange_rate,7.125)
  const updated=flow.persistClosingRatePreview(doc,{...prepared,exchange_rate:7.4},saved,{period,actor:'预览复核员'})
  assert.equal(updated.version,2)
  assert.throws(()=>flow.persistClosingRatePreview(doc,prepared,saved,{period,actor:'预览复核员'}),/原定义/)
  for(const patch of [{currencyId:'cny'},{currencyId:'foreign'},{source:''},{rateDate:'2026-12-01'},{rateDate:'2026-11-31'},{rate:'0'},{rate:'7.123456789'}]) assert.throws(()=>flow.closingRateInput({...draft,...patch},'a',period,[cny,usd]),/汇率|币种|日期|来源/)
  assert.throws(()=>flow.closingRateInput(draft,'a',{...period,status:'closed'},[cny,usd]),/结账/)
  assert.throws(()=>flow.persistCurrencyDefinitionPreview(doc,{...usd,code:'USX'},usd),/引用|使用/)
})
test('currency and closing-rate storage failures and bad receipts are surfaced without repeating writes',()=>{
  assert.ok(flow,'currency settings workflow missing')
  const doc=storage({'accounting-preview-currencies-v1':JSON.stringify([cny,usd])})
  const before=doc.getItem('accounting-preview-currencies-v1')
  const blocked={getItem:doc.getItem,setItem:()=>{throw new Error('QuotaExceeded')}}
  assert.throws(()=>flow.persistCurrencyDefinitionPreview(blocked,{...input,name:'新'},usd),/QuotaExceeded/)
  assert.equal(doc.getItem('accounting-preview-currencies-v1'),before)
  assert.throws(()=>flow.validateCurrencyReceipt({...usd,name:'新'},{...usd,name:'被改写'}),/回读/)
  assert.throws(()=>flow.readClosingRatesPreview({getItem:()=>'{broken'},'a','p'),/汇率/)
})

test('closing-rate readers reject unknown or base-currency references instead of hiding them as unregistered',async()=>{
  assert.ok(flow,'currency settings workflow missing')
  const quote={id:'r',company_id:'a',period_id:'p',currency_id:'missing',exchange_rate:7.3,rate_date:'2026-11-28',source:'期末登记',version:1,created_at:'2026-12-01T00:00:00Z',updated_at:'2026-12-01T00:00:00Z',updated_by:'复核员'}
  await assert.rejects(flow.readClosingRates('a',period,async()=>[quote],{currencies:[cny,usd]}),/币种/)
  await assert.rejects(flow.readClosingRates('a',period,async()=>[{...quote,currency_id:'cny'}],{currencies:[cny,usd]}),/币种/)
})

test('preview base initialization does not ignore saved opening balances or damaged opening sources',()=>{
  for(const raw of [JSON.stringify([{companyId:'a',period:'2026-11',accountCode:'1001',openingDebit:10}]),'{broken']) {
    const doc=storage({'accounting-preview-initial-balances-v2':raw})
    assert.throws(()=>flow.persistCurrencyDefinitionPreview(doc,cny,null),/期初|损坏/)
    assert.equal(doc.getItem('accounting-preview-currencies-v1'),null)
  }
})

test('reference checks include explicit cross-company IDs and do not treat malformed currency IDs as no reference',()=>{
  const doc=storage({'accounting-preview-vouchers-v1':JSON.stringify([{company_id:'b',entries:[{currency_id:'usd'}]}])})
  assert.equal(flow.currencyPreviewReferences(doc,usd).voucher_entries,1)
  doc.setItem('accounting-preview-voucher-templates-v1',JSON.stringify([{company_id:'a',entries_json:'[{"currency_id":7}]'}]))
  assert.throws(()=>flow.currencyPreviewReferences(doc,usd),/引用/)
})

test('currency usage includes original currency opening allocations, including explicit zero balances',()=>{
  const set={id:'set',company_id:'a',period_id:'p',account_code:'1002',base_currency_id:'cny',base_currency_balance:0,source:'零额期初',version:1,created_at:'original',updated_at:'original',updated_by:'actor',allocations:[{id:'line',set_id:'set',company_id:'a',currency_id:'usd',original_balance:0,base_balance:0}]}
  const doc=storage({'accounting-preview-currency-openings-v1':JSON.stringify([set])})
  assert.equal(flow.currencyPreviewReferences(doc,usd).opening_allocations,1)
  assert.equal(flow.currencyPreviewReferences(doc,cny).opening_allocations,1)
})
