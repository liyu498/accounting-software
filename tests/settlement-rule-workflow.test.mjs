import assert from 'node:assert/strict'
import test from 'node:test'
import {buildSettlementRulePreview,extractSettlementSourceAccountCodes} from '../src/lib/settlementExecutionWorkflow.js'

const workflow=await import('../src/lib/settlementRuleWorkflow.js').catch(()=>null)
const accounts=[['REV','收入','income'],['TARGET','本年利润','equity'],['PARENT','误标末级父科目','asset'],['CHILD','下级','asset']].map(([code,name,account_type])=>({company_id:'c',code,name,account_type,is_enabled:1,is_detail:1,parent_code:code==='CHILD'?'PARENT':null,level:1}))
const rule={id:'r',company_id:'c',name:'自定义结转',rule_type:'custom',source_formula:'["REV"]',target_account_code:'TARGET',voucher_word_id:null,summary_template:null,priority:10,is_enabled:0}
const data={accounts,words:[{id:'word',company_id:'c',word_name:'记',is_enabled:1}],rules:[],vouchers:[]}
const input={...rule,voucher_word_id:'word'}
const storage=()=>{const map=new Map();return{getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,value),removeItem:key=>map.delete(key)}}

test('source selection retains actual alphanumeric and three-digit codes and rejects unsupported arithmetic',()=>{
  assert.deepEqual(extractSettlementSourceAccountCodes('["REV","331"]'),['REV','331'])
  assert.deepEqual(extractSettlementSourceAccountCodes('来源科目：660203, 1602'),['660203','1602'])
  assert.throws(()=>extractSettlementSourceAccountCodes('6602 * 0.1'),/算式|科目/)
  assert.deepEqual(extractSettlementSourceAccountCodes('["实际科目编码"]'),['实际科目编码'])
})

test('settlement totals cannot exceed the supported range by adding individually valid source accounts',()=>{
  const extra={...accounts[0],code:'REV2'}
  assert.throws(()=>buildSettlementRulePreview({rule:{...rule,is_enabled:1,source_formula:'["REV","REV2"]'},accounts:[...accounts,extra],vouchers:[{status:'approved',is_deleted:0,is_settlement:0,entries:['REV','REV2'].map(account_code=>({account_code,direction:'credit',amount:9e14}))}],periodLabel:'2026-11'}),/范围|合计/)
})

test('persisted browser history flags cannot replace actual voucher references',()=>{
  const store=storage();store.setItem(workflow.settlementRulesKey,JSON.stringify([{...input,has_history:1}]))
  const result=workflow.persistSettlementRule(store,{...input,target_account_code:'CHILD'},'c',data)
  assert.equal(result.target_account_code,'CHILD')
  assert.equal(Object.hasOwn(JSON.parse(store.getItem(workflow.settlementRulesKey))[0],'has_history'),false)
})

test('settlement preview uses structural leaves, exact signed cents and real source directions',()=>{
  const enabled={...rule,is_enabled:1}
  const vouchers=[{status:'approved',is_deleted:0,is_settlement:0,entries:[{account_code:'REV',direction:'credit',amount:0.29}]}]
  const preview=buildSettlementRulePreview({rule:enabled,accounts,vouchers,periodLabel:'2026-11'})
  assert.equal(preview.totalDebit,0.29);assert.equal(preview.entries[0].accountCode,'REV')
  assert.throws(()=>buildSettlementRulePreview({rule:{...enabled,target_account_code:'PARENT'},accounts,vouchers,periodLabel:'2026-11'}),/明细|末级/)
  assert.throws(()=>buildSettlementRulePreview({rule:enabled,accounts,vouchers:[{...vouchers[0],entries:[{account_code:'REV',direction:'invalid',amount:0.29}]}],periodLabel:'2026-11'}),/方向|分录/)
})

test('settlement keeps joint auxiliary groups instead of netting opposite projects away',()=>{
  const categories=['customer','project'].map(id=>({id,company_id:'c',code:id,name:id}))
  const items=[['ca','customer'],['cb','customer'],['pa','project'],['pb','project']].map(([id,category_id])=>({id,category_id,company_id:'c',code:id,name:id,is_enabled:1}))
  const links=categories.map(c=>({company_id:'c',account_code:'REV',auxiliary_category_id:c.id,is_required:1}))
  const group=(c,p)=>[{auxiliary_category_id:'customer',auxiliary_item_id:c},{auxiliary_category_id:'project',auxiliary_item_id:p}]
  const entry=(direction,values)=>({account_code:'REV',direction,amount:0.29,auxiliary_items:values})
  const params={rule:{...rule,is_enabled:1},accounts,periodLabel:'2026-11',auxiliary:{categories,items,links},vouchers:[{status:'approved',entries:[entry('debit',group('ca','pa')),entry('credit',group('cb','pb'))]}]}
  const preview=buildSettlementRulePreview(params)
  assert.equal(preview.entries.length,2);assert.equal(preview.totalDebit,0.29)
  assert.deepEqual(preview.entries[0].auxiliaryItems,group('ca','pa'));assert.match(preview.entries[1].auxiliaryLabel,/cb.*pb/)
  for(const bad of [[],group('ca','pb').concat(group('ca','pa')),group('ca','foreign')])assert.throws(()=>buildSettlementRulePreview({...params,vouchers:[{status:'approved',entries:[entry('debit',bad)]}]}),/辅助/)
  assert.throws(()=>buildSettlementRulePreview({...params,auxiliary:{categories,links,items:items.map(i=>i.id==='pa'?{...i,company_id:'foreign'}:i)}}),/辅助/)
  assert.throws(()=>buildSettlementRulePreview({...params,auxiliary:{categories,items,links:[...links,{company_id:'c',account_code:'TARGET',auxiliary_category_id:'project',is_required:1}]},vouchers:[{status:'approved',entries:[entry('debit',group('ca','pa'))]}]}),/必填.*辅助/)
})

test('rule writes validate real scope, types, priority, voucher word, distinct sources and target',()=>{
  assert.ok(workflow,'settlement rule workflow missing')
  const result=workflow.validateSettlementRuleInput(input,'c',data)
  assert.equal(result.is_enabled,0);assert.equal(result.source_formula,'["REV"]')
  for(const changes of [{company_id:'other'},{rule_type:'random'},{priority:0.5},{priority:-1},{is_enabled:2},{target_account_code:'PARENT'},{target_account_code:'REV'},{source_formula:'[]'},{voucher_word_id:'foreign'}])assert.throws(()=>workflow.validateSettlementRuleInput({...input,...changes},'c',data))
})

test('a used rule keeps its historical accounting definition and cannot be deleted',()=>{
  assert.ok(workflow)
  const history={...data,rules:[input],vouchers:[{id:'v',settlement_rule_id:'r',is_deleted:1,status:'reversed'}]}
  assert.throws(()=>workflow.validateSettlementRuleInput({...input,target_account_code:'CHILD'},'c',history,input),/历史|凭证/)
  assert.equal(workflow.validateSettlementRuleInput({...input,name:'改名',priority:20,is_enabled:1},'c',history,input).is_enabled,1)
  assert.throws(()=>workflow.assertSettlementRuleRemovable(input,history.vouchers),/历史|凭证/)
})

test('browser rule persistence surfaces corruption and write failures and preserves foreign metadata',()=>{
  assert.ok(workflow)
  const store=storage();const key='accounting-preview-settlement-rules-v1'
  store.setItem(key,JSON.stringify([{...rule,company_id:'other',id:'foreign',extra:'must remain'}]))
  const saved=workflow.persistSettlementRule(store,input,'c',data)
  assert.equal(saved.is_enabled,0)
  assert.equal(JSON.parse(store.getItem(key))[0].extra,'must remain')
  const before=store.getItem(key);const set=store.setItem;store.setItem=()=>{throw new Error('storage failed')}
  assert.throws(()=>workflow.persistSettlementRule(store,{...input,name:'改名'},'c',data),/storage failed/);assert.equal(store.getItem(key),before);store.setItem=set
  store.setItem(key,'{bad');assert.throws(()=>workflow.readSettlementRules(store),/损坏|读取/)
})
