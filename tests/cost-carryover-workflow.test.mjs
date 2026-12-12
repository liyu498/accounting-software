import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { buildBusinessVoucherPrefill } from '../src/lib/businessVoucherSourceWorkflow.js'
const workflow=await import('../src/lib/costCarryoverWorkflow.js').catch(()=>null)
const scope={companyId:'c',period:'2026-11',status:'open'}
const row={id:'cb',companyId:'c',period:'2026-11',batchNo:'CB1',carryoverDate:'2026-11-02',valuationMethod:'移动加权',sourceBillNo:'OUT1',inventoryName:'商品',debitSubject:'COGS',creditSubject:'INV',costAmount:0.29,differenceAmount:0,voucherId:null,voucherNo:null,status:'待确认',sourceDocument:'原登记',createdAt:'2026-11-02',updatedAt:'2026-11-02'}
const movement={id:'out',companyId:'c',period:'2026-11',movementDate:'2026-11-02',billNo:'OUT1',movementType:'销售出库',direction:'outbound',inventoryItemId:'i',inventoryName:'商品',warehouseId:'w',warehouse:'原仓名',unit:'箱',quantity:1,unitCost:0.29,amount:0.29,status:'已核验',createdAt:'2026-11-02',confirmedAt:'2026-11-02',counterparty:null,sourceDocument:null}
const subjects=['COGS','INV','PARENT','CHILD'].map(code=>({company_id:'c',code,name:code,is_detail:1,is_enabled:1,parent_code:code==='CHILD'?'PARENT':null}))
const draft={debitSubject:'COGS',creditSubject:'INV',differenceAmount:'0',status:'已核验',sourceDocument:'实际依据'}
function storage(){const data=new Map();return{data,getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)}}
test('cost review IPC argument matches the actual frontend input envelope',()=>{
  assert.match(fs.readFileSync(new URL('../src-tauri/src/commands/cost_carryover_records.rs',import.meta.url),'utf8'),/pub async fn update_cost_carryover_record\(\s*input: UpdateCostCarryoverRecordInput/)
})
test('cost register validates scope, real dates, exact cents and separate gross differences',()=>{
  assert.ok(workflow,'cost-specific workflow missing')
  assert.deepEqual(workflow.costCarryoverSummary([row,{...row,id:'cb2',batchNo:'CB2',differenceAmount:-0.01},{...row,id:'cb3',batchNo:'CB3',differenceAmount:0.01}]),{cost:0.87,positiveDifference:0.01,negativeDifference:0.01,unreviewed:3,linked:0})
  for(const change of [{costAmount:0.291},{differenceAmount:0.001},{carryoverDate:'2026-11-31'},{companyId:'other'},{period:'2026-12'},{status:'处理中'}])assert.throws(()=>workflow.validateCostCarryovers([{...row,...change}],scope))
})
test('cost review requires an actual unchanged outbound source and explicitly selected structural subjects',()=>{
  assert.ok(workflow)
  const result=workflow.costReviewInput(row,draft,scope,subjects,[movement]);assert.equal(result.debitSubject,'COGS');assert.equal(result.costAmount,0.29);assert.equal(result.sourceDocument,'实际依据')
  for(const change of [{debitSubject:'PARENT'},{creditSubject:'COGS'},{differenceAmount:'0.01',status:'已核验'},{differenceAmount:'0.001'},{status:'已生成凭证'}])assert.throws(()=>workflow.costReviewInput(row,{...draft,...change},scope,subjects,[movement]))
  for(const change of [{amount:0.28},{status:'待确认'},{direction:null},{companyId:'other'},{movementDate:'2026-11-03'},{movementType:'盘亏出库'}])assert.ok(workflow.costCarryoverSourceIssue(row,[{...movement,...change}],scope))
  assert.throws(()=>workflow.costReviewInput(row,draft,{...scope,status:'closed'},subjects,[movement]))
  assert.throws(()=>workflow.costReviewInput({...row,voucherNo:'历史凭证'},draft,scope,subjects,[movement]))
})
test('cost voucher prefill rejects unreviewed differences, named guesses and invalid leaves',()=>{
  assert.ok(workflow)
  const checked={...row,status:'已核验'}
  const result=workflow.costVoucherPrefill(checked,subjects,'2026-11');assert.equal(result.entries[0].accountCode,'COGS');assert.equal(result.entries[0].amount,'0.29')
  for(const change of [{status:'待确认'},{differenceAmount:0.01},{debitSubject:'PARENT'},{debitSubject:'科目名称'},{creditSubject:'COGS'},{carryoverDate:'2026-11-31'}])assert.throws(()=>workflow.costVoucherPrefill({...checked,...change},subjects,'2026-11'))
})
test('preview review rereads live sources, preserves locked and unknown fields, and reports storage errors',()=>{
  assert.ok(workflow);const store=storage();const keys=workflow.costKeys
  for(const[key,rows]of[[keys.carryovers,[{...row,extra:'保留'}]],[keys.movements,[movement]],[keys.periods,[{id:'p',company_id:'c',period_year:2026,period_month:11,status:'open'}]]])store.setItem(key,JSON.stringify(rows))
  const before=new Map(store.data);const set=store.setItem;let fail=true;store.setItem=(key,value)=>{if(fail){fail=false;throw new Error('模拟复核保存失败')}set(key,value)}
  assert.throws(()=>workflow.savePreviewCostReview('cb',draft,scope,subjects,store),/模拟复核保存失败/);assert.deepEqual(store.data,before)
  store.setItem=set;const saved=workflow.savePreviewCostReview('cb',draft,scope,subjects,store);assert.equal(saved.extra,'保留');assert.equal(saved.createdAt,row.createdAt);assert.equal(saved.costAmount,0.29);assert.equal(saved.status,'已核验')
  store.setItem(keys.movements,JSON.stringify([{...movement,amount:0.28}]))
  assert.throws(()=>workflow.savePreviewCostReview('cb',draft,scope,subjects,store),/来源/)
  store.setItem(keys.carryovers,'{bad');assert.throws(()=>workflow.savePreviewCostReview('cb',draft,scope,subjects,store))
})
test('shared voucher entry cannot bypass cost review through a direct source link',()=>{
  assert.throws(()=>buildBusinessVoucherPrefill({kind:'cost_carryover',record:row,accounts:subjects,periodLabel:scope.period}),/核验/)
  assert.equal(buildBusinessVoucherPrefill({kind:'cost_carryover',record:{...row,status:'已核验'},accounts:subjects,periodLabel:scope.period}).entries[0].accountCode,'COGS')
})
test('preview cost voucher commit validates reviewed entries and restores the source if voucher persistence fails',()=>{
  assert.ok(workflow);const store=storage();const keys=workflow.costKeys
  for(const[key,rows]of[[keys.carryovers,[{...row,status:'已核验'}]],[keys.movements,[movement]],[keys.periods,[{id:'p',company_id:'c',period_year:2026,period_month:11,status:'open'}]]])store.setItem(key,JSON.stringify(rows))
  const input={voucher_date:row.carryoverDate,entries:[{account_code:'COGS',direction:'debit',amount:0.29},{account_code:'INV',direction:'credit',amount:0.29}]};const voucher={id:'v',company_id:'c',period_id:'p',voucher_number:'记字第001号',status:'draft'}
  const before=new Map(store.data);const set=store.setItem;let failed=false;store.setItem=(key,value)=>{if(key===keys.vouchers&&!failed){failed=true;throw new Error('模拟制证失败')}return set(key,value)}
  assert.throws(()=>workflow.persistPreviewCostVoucher('cb',input,voucher,subjects,scope,store),/模拟制证失败/);assert.deepEqual(store.data,before);store.setItem=set
  assert.throws(()=>workflow.persistPreviewCostVoucher('cb',{...input,entries:[{...input.entries[0],account_code:'CHILD'},input.entries[1]]},voucher,subjects,scope,store),/借贷科目/)
  workflow.persistPreviewCostVoucher('cb',input,voucher,subjects,scope,store);assert.equal(JSON.parse(store.getItem(keys.carryovers))[0].voucherId,'v');assert.equal(JSON.parse(store.getItem(keys.vouchers))[0].status,'draft')
})
