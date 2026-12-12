import assert from 'node:assert/strict'
import test from 'node:test'
const workflow=await import('../src/lib/inventoryStocktakeWorkflow.js').catch(()=>null)
const scope={companyId:'c',periodId:'p',period:'2026-05',status:'open'}
const item={id:'i',companyId:'c',itemCode:'I',itemName:'商品',unit:'箱',inventorySubject:'INV',status:'启用'}
const warehouse={id:'w',companyId:'c',warehouseCode:'W',warehouseName:'主仓',status:'启用'}
const inbound={id:'m',companyId:'c',period:'2026-05',movementDate:'2026-05-01',billNo:'IN',movementType:'采购入库',inventoryItemId:'i',inventoryName:'商品',warehouseId:'w',warehouse:'主仓',direction:'inbound',unit:'箱',quantity:10,amount:200,unitCost:20,status:'已核验',createdAt:'2026-05-01',confirmedAt:'2026-05-01',counterparty:null,sourceDocument:null}
const subjects=['INV','ADJ'].map(code=>({company_id:'c',code,name:code==='INV'?'库存商品':'自定义盘点差异',is_enabled:1,is_detail:1,parent_code:null}))
const words=[{id:'word',company_id:'c',word_name:'记',word_code:'记',is_enabled:1}]
function storage(){const data=new Map();return{getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key),data}}
function seed(){assert.ok(workflow,'stocktake-specific workflow is missing');const store=storage();for(const[key,value]of[[workflow.stocktakeKeys.items,[item]],[workflow.stocktakeKeys.warehouses,[warehouse]],[workflow.stocktakeKeys.movements,[inbound]],[workflow.stocktakeKeys.periods,[{id:'p',company_id:'c',period_year:2026,period_month:5,status:'open'}]]])store.setItem(key,JSON.stringify(value));return store}

test('stocktake calculation retains unknown counts, zero actual count and exact full-loss amount',()=>{
  assert.ok(workflow)
  assert.throws(()=>workflow.stocktakeVariance({bookQuantity:10,bookAmount:200},'',undefined),/实盘/)
  assert.deepEqual(workflow.stocktakeVariance({bookQuantity:3000000,bookAmount:1},0,undefined),{varianceQuantity:-3000000,varianceAmount:-1,unitCost:1/3000000})
  assert.deepEqual(workflow.stocktakeVariance({bookQuantity:10,bookAmount:200},8,undefined),{varianceQuantity:-2,varianceAmount:-40,unitCost:20})
  assert.throws(()=>workflow.stocktakeVariance({bookQuantity:0,bookAmount:0},2,undefined),/成本/)
  assert.equal(workflow.stocktakeVariance({bookQuantity:0,bookAmount:0},2,15).varianceAmount,30)
})

test('stocktake summary keeps multiple losses positive without netting them against gains',()=>{
  assert.ok(workflow)
  const result=workflow.stocktakeSummary([{actualQuantity:8,varianceQuantity:-2,varianceAmount:-40},{actualQuantity:9,varianceQuantity:-1,varianceAmount:-20},{actualQuantity:11,varianceQuantity:1,varianceAmount:10},{actualQuantity:null,varianceQuantity:0,varianceAmount:0}])
  assert.deepEqual(result,{uncounted:1,gain:10,loss:60,different:3})
})

test('stocktake preview creates snapshots, keeps actor, and atomically adjusts inventory plus draft voucher',()=>{
  const store=seed();const head=workflow.createPreviewStocktake({stocktakeDate:'2026-05-31',warehouseId:'w',note:'备注'},scope,'实际操作者',store)
  const line=JSON.parse(store.getItem(workflow.stocktakeKeys.lines))[0];assert.equal(line.actualQuantity,null);assert.equal(line.bookAmount,200)
  workflow.countPreviewStocktake(line.id,{actualQuantity:'8',actualUnitCost:'',reason:'保管损耗'},scope,'实际操作者',store)
  assert.throws(()=>workflow.confirmPreviewStocktake(head.id,scope,'',subjects,words,'实际操作者',store),/差异科目/)
  const before=new Map(store.data);const set=store.setItem;let failed=false;store.setItem=(key,value)=>{if(key===workflow.stocktakeKeys.vouchers&&!failed){failed=true;throw new Error('模拟写入失败')}return set(key,value)}
  assert.throws(()=>workflow.confirmPreviewStocktake(head.id,scope,'ADJ',subjects,words,'实际操作者',store),/模拟写入失败/);assert.deepEqual(store.data,before)
  store.setItem=set;const result=workflow.confirmPreviewStocktake(head.id,scope,'ADJ',subjects,words,'实际操作者',store)
  assert.equal(result.status,'已确认');assert.equal(result.confirmedBy,'实际操作者');assert.ok(result.voucherId)
  const voucher=JSON.parse(store.getItem(workflow.stocktakeKeys.vouchers))[0];assert.equal(voucher.status,'draft');assert.equal(voucher.total_debit,40);assert.equal(voucher.created_by,'实际操作者');assert.ok(voucher.entries.some(row=>row.account_code==='ADJ'&&row.direction==='debit'&&row.amount===40));assert.ok(voucher.entries.some(row=>row.account_code==='INV'&&row.direction==='credit'&&row.amount===40))
  assert.equal(JSON.parse(store.getItem(workflow.stocktakeKeys.movements)).length,2)
  assert.throws(()=>workflow.confirmPreviewStocktake(head.id,scope,'ADJ',subjects,words,'实际操作者',store),/草稿/)
})

test('stocktake confirmation rechecks live snapshots and blocks old or foreign line updates',()=>{
  const store=seed();const head=workflow.createPreviewStocktake({stocktakeDate:'2026-05-31',warehouseId:'w',note:''},scope,'实际操作者',store);const line=JSON.parse(store.getItem(workflow.stocktakeKeys.lines))[0]
  workflow.countPreviewStocktake(line.id,{actualQuantity:'8',actualUnitCost:'',reason:'损耗'},scope,'实际操作者',store)
  store.setItem(workflow.stocktakeKeys.movements,JSON.stringify([{...inbound,quantity:8,amount:160}]))
  assert.throws(()=>workflow.confirmPreviewStocktake(head.id,scope,'ADJ',subjects,words,'实际操作者',store),/快照|变化/)
  assert.throws(()=>workflow.countPreviewStocktake(line.id,{actualQuantity:'0',actualUnitCost:'',reason:'损耗'},{...scope,companyId:'other'},'实际操作者',store))
  store.setItem(workflow.stocktakeKeys.periods,JSON.stringify([{id:'p',company_id:'c',period_year:2026,period_month:5,status:'closed'}]))
  assert.throws(()=>workflow.countPreviewStocktake(line.id,{actualQuantity:'0',actualUnitCost:'',reason:'损耗'},scope,'实际操作者',store),/已结账/)
})

test('stocktake draft can be voided, zero inventory items added, structural parent choices rejected',()=>{
  const store=seed();const keys=workflow.stocktakeKeys;store.setItem(keys.items,JSON.stringify([item,{...item,id:'new',itemCode:'NEW',itemName:'现场发现'}]))
  const head=workflow.createPreviewStocktake({stocktakeDate:'2026-05-31',warehouseId:'w',note:''},scope,'实际操作者',store)
  const added=workflow.addPreviewStocktakeItem(head.id,'new',scope,'实际操作者',store);assert.equal(added.bookQuantity,0);assert.equal(added.actualQuantity,null)
  assert.throws(()=>workflow.addPreviewStocktakeItem(head.id,'new',scope,'实际操作者',store),/已在/)
  assert.throws(()=>workflow.createPreviewStocktake({stocktakeDate:'2026-05-31',warehouseId:'w',note:''},scope,'实际操作者',store),/草稿/)
  workflow.voidPreviewStocktake(head.id,scope,'实际操作者',store);assert.equal(JSON.parse(store.getItem(keys.headers))[0].status,'已作废');assert.equal(store.getItem(keys.vouchers),null)
  const next=workflow.createPreviewStocktake({stocktakeDate:'2026-05-31',warehouseId:'w',note:''},scope,'实际操作者',store);const line=JSON.parse(store.getItem(keys.lines)).find(row=>row.stocktakeId===next.id);workflow.countPreviewStocktake(line.id,{actualQuantity:'8',actualUnitCost:'',reason:'差异'},scope,'实际操作者',store)
  assert.throws(()=>workflow.confirmPreviewStocktake(next.id,scope,'ADJ',[...subjects,{...subjects[1],code:'CHILD',parent_code:'ADJ'}],words,'实际操作者',store),/末级/)
})

test('stocktake aggregate voucher limit rejects before persisting any adjustment',()=>{
  const store=seed();const keys=workflow.stocktakeKeys
  store.setItem(keys.items,JSON.stringify([item,{...item,id:'i2',itemCode:'I2'}]))
  store.setItem(keys.movements,JSON.stringify([{...inbound,amount:60000000000,unitCost:6000000000},{...inbound,id:'m2',billNo:'IN2',inventoryItemId:'i2',amount:60000000000,unitCost:6000000000}]))
  const head=workflow.createPreviewStocktake({stocktakeDate:'2026-05-31',warehouseId:'w',note:''},scope,'实际操作者',store)
  for(const line of JSON.parse(store.getItem(keys.lines)))workflow.countPreviewStocktake(line.id,{actualQuantity:'0',actualUnitCost:'',reason:'损失'},scope,'实际操作者',store)
  const before=new Map(store.data)
  assert.throws(()=>workflow.confirmPreviewStocktake(head.id,scope,'ADJ',subjects,words,'实际操作者',store),/一千亿元|拆分/)
  assert.deepEqual(store.data,before)
})
