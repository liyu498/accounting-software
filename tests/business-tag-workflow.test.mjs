import assert from 'node:assert/strict'
import test from 'node:test'
const workflow=await import('../src/lib/businessTagWorkflow.js').catch(()=>({}))
const tag={id:'t',company_id:'a',name:'原标签',applicable_modules:'发票、凭证 / 历史模块',color_name:'原紫色',auto_rule:'原人工复核条件',usage_count:0,remarks:'原备注',is_enabled:1,created_at:'',updated_at:'',extra:{keep:false}}
test('tag renaming retains legacy modules, exact registration and unknown color instead of replacing them',()=>{
  assert.equal(typeof workflow.businessTagDraft,'function')
  const draft=workflow.businessTagDraft(tag),input=workflow.businessTagInput({...draft,name:'新标签'},'a',tag)
  assert.equal(input.applicable_modules,tag.applicable_modules);assert.equal(input.color_name,'原紫色');assert.equal(input.auto_rule,tag.auto_rule);assert.equal(input.is_enabled,1);assert.deepEqual(input.expected_tag,tag)
})
test('tag changes reject invalid flags, missing scope and invented new module or color identities',()=>{
  assert.equal(typeof workflow.businessTagInput,'function')
  const draft=workflow.businessTagDraft(tag)
  for(const change of [{name:''},{modules:[]},{colorName:'伪造颜色'},{modules:['未实现模块']}])assert.throws(()=>workflow.businessTagInput({...draft,...change},'a',tag))
  assert.throws(()=>workflow.validateBusinessTags([{...tag,is_enabled:2}],'a'))
  assert.throws(()=>workflow.validateBusinessTags([{...tag,company_id:'b'}],'a'))
})
test('tag preview saves preserve another company and unknown fields, reject stale originals and propagate quota failures',()=>{
  assert.equal(typeof workflow.saveBusinessTagPreview,'function')
  const values=new Map([['accounting-preview-business-tags-v1',JSON.stringify([tag,{...tag,id:'other',company_id:'b'}])]])
  const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}
  const input=workflow.businessTagInput({...workflow.businessTagDraft(tag),name:'实际保存'},'a',tag)
  const saved=workflow.saveBusinessTagPreview(storage,input,'t')
  assert.equal(saved.name,'实际保存');assert.deepEqual(saved.extra,{keep:false});assert.equal(saved.created_at,'');assert.equal(JSON.parse(values.get('accounting-preview-business-tags-v1')).find(row=>row.id==='other').company_id,'b')
  assert.throws(()=>workflow.saveBusinessTagPreview(storage,input,'t'),/原定义/)
  storage.setItem=()=>{throw new Error('QuotaExceeded')};assert.throws(()=>workflow.saveBusinessTagPreview(storage,workflow.businessTagInput({...workflow.businessTagDraft(saved),name:'不能保存'},'a',saved),'t'),/QuotaExceeded/)
  values.set('accounting-preview-business-tags-v1','{broken');assert.throws(()=>workflow.saveBusinessTagPreview(storage,input,'t'))
})
test('tag save receipt mismatches require reconciliation instead of publishing a fabricated definition',()=>{
  assert.equal(typeof workflow.validateBusinessTagReceipt,'function')
  const input=workflow.businessTagInput({...workflow.businessTagDraft(tag),name:'应保存名称'},'a',tag)
  assert.throws(()=>workflow.validateBusinessTagReceipt(input,{...tag,name:'错误名称'},tag),error=>error.name==='BusinessTagReceiptError')
})
