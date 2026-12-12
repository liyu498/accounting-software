import assert from 'node:assert/strict'
import test from 'node:test'
import { accountDraft, accountInput, accountTypeLabel, assertAccountOriginal, deleteAccountPreview, readAccountStorage, saveAccountPreview, validateAccountReceipt, validateAccountSettings } from '../src/lib/accountSettingsWorkflow.js'

const row = {company_id:'c1',code:'A',name:'原科目',account_type:'asset',normal_balance:'debit',level:1,parent_code:null,is_detail:1,is_enabled:1,has_quantity:0,default_unit:null,has_auxiliary:0}
const storage = value => ({value, getItem(key){return key==='accounting-preview-account-code-data-v1'?this.value:null},setItem(key,value){this.value=value}})
test('account drafts retain legacy category identifiers and require an actual parent selection',()=>{
  const legacy={...row,account_type:'历史类别',default_unit:'原单位',extra:{keep:false}}
  const draft=accountDraft(legacy)
  const input=accountInput({...draft,name:'改名'},'c1',[legacy],legacy)
  assert.equal(input.account_type,'历史类别');assert.equal(input.default_unit,'原单位')
  assert.equal(accountTypeLabel('revenue'),'收入类（revenue）');assert.equal(accountTypeLabel('历史类别'),'历史类别')
  assert.throws(()=>accountInput({...accountDraft(),code:'B',name:'新科目',parentCode:'无匹配'},'c1',[row]),/上级/)
  assert.throws(()=>accountInput({...accountDraft(),code:'B',name:'新科目',type:'资产类'},'c1',[row]),/类别/)
  const child=accountInput({...accountDraft(),code:'B',name:'明细',parentCode:'A'},'c1',[row])
  assert.equal(child.level,2);assert.equal(child.account_type,'asset');assert.equal(child.parent_code,'A')
})
test('the seeded income identifier is the primary income label without marking it as historical',()=>{
  assert.equal(accountTypeLabel('income'),'收入类')
})
test('an unchanged historical account name is not normalized during a different field edit',()=>{
  const original={...row,name:'  历史原名称  '}
  const input=accountInput({...accountDraft(original),auxiliary:true},'c1',[original],original)
  assert.equal(input.name,original.name)
})
test('account source and original validation reject foreign rows, duplicates, invalid flags and stale definitions',()=>{
  assert.throws(()=>validateAccountSettings([{...row,company_id:'other'}],'c1'),/账套/)
  assert.throws(()=>validateAccountSettings([row,row],'c1'),/重复/)
  assert.throws(()=>validateAccountSettings([{...row,is_enabled:2}],'c1'),/字段/)
  assert.throws(()=>assertAccountOriginal(row,{...row,name:'并发改名'}),/原定义/)
  assert.throws(()=>validateAccountReceipt({...row,name:'保存值'},{...row,name:'不同值'},row),error=>error.name==='AccountReceiptError')
})
test('account preview persists current records without losing foreign or unknown metadata and reports storage failures',()=>{
  const other={...row,company_id:'other',extra:{keep:0}},original={...row,extra:{keep:false}}
  const store=storage(JSON.stringify([original,other]))
  const input=accountInput({...accountDraft(original),name:'改名'},'c1',[original],original)
  saveAccountPreview(store,input,original)
  const saved=readAccountStorage(store)
  assert.equal(saved.find(item=>item.company_id==='c1').name,'改名')
  assert.deepEqual(saved.find(item=>item.company_id==='c1').extra,{keep:false})
  assert.deepEqual(saved.find(item=>item.company_id==='other'),other)
  assert.throws(()=>saveAccountPreview(store,input,original),/原定义/)
  assert.throws(()=>readAccountStorage(storage('{broken')),/JSON|资料/)
  assert.throws(()=>readAccountStorage(storage('{}')),/列表/)
  const quota=storage(JSON.stringify([original]));quota.setItem=()=>{throw new Error('QuotaExceeded')}
  assert.throws(()=>saveAccountPreview(quota,input,original),/QuotaExceeded/)
  assert.equal(JSON.parse(quota.value)[0].name,original.name)
})
test('account preview moving the last child restores its former parent in the same stored chart',()=>{
  const parent={...row,is_detail:0},child={...row,code:'CHILD',level:2,parent_code:'A'}
  const store=storage(JSON.stringify([parent,child]))
  const input=accountInput({...accountDraft(child),parentCode:''},'c1',[parent,child],child)
  saveAccountPreview(store,input,child,[parent,child])
  const saved=readAccountStorage(store)
  assert.equal(saved.find(row=>row.code==='A').is_detail,1)
  assert.equal(saved.find(row=>row.code==='CHILD').parent_code,null)
})
test('account preview deletion preserves a tombstone and refuses actual voucher or account references',()=>{
  const data=new Map([['accounting-preview-account-code-data-v1',JSON.stringify([row])]])
  const store={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)}
  data.set('accounting-preview-vouchers-v1',JSON.stringify([{companyId:'c1',entries:[{accountCode:'A'}]}]))
  assert.throws(()=>deleteAccountPreview(store,row,[row]),/引用/)
  data.set('accounting-preview-vouchers-v1','[]')
  data.set('accounting-preview-company-accounts-v2',JSON.stringify([{company_id:'c1',subject_code:'A'}]))
  assert.throws(()=>deleteAccountPreview(store,row,[row]),/引用/)
  data.set('accounting-preview-company-accounts-v2',JSON.stringify([{company_id:'other',subject_code:'A'}]))
  deleteAccountPreview(store,row,[row]);assert.equal(readAccountStorage(store)[0].is_deleted,1)
})
test('account preview report formulas retain their exact referenced account rather than a prefix guess',()=>{
  const data=new Map([['accounting-preview-account-code-data-v1',JSON.stringify([row])],['accounting-preview-report-formulas-v1',JSON.stringify([{company_id:'c1',formula:'closing_d:A'}])]])
  const store={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)}
  assert.throws(()=>deleteAccountPreview(store,row,[row]),/引用/)
  data.set('accounting-preview-report-formulas-v1',JSON.stringify([{company_id:'c1',formula:'closing_d:AB'}]))
  deleteAccountPreview(store,row,[row])
  assert.equal(readAccountStorage(store)[0].is_deleted,1)
})
test('account preview protects actual canonical auxiliary links from deletion or structural edits',()=>{
  const original={...row,has_auxiliary:1}
  const data=new Map([['accounting-preview-account-code-data-v1',JSON.stringify([original])],['accounting-preview-auxiliary-archive-v1',JSON.stringify({categories:[{id:'cat',company_id:'c1',code:'TAG',name:'维度',is_system:0,sort_order:0}],items:[],account_links:[{id:'link',company_id:'c1',account_code:'A',auxiliary_category_id:'cat',is_required:1}]})]])
  const store={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)}
  assert.throws(()=>deleteAccountPreview(store,original,[original]),/引用/)
  const input=accountInput({...accountDraft(original),auxiliary:false},'c1',[original],original)
  assert.throws(()=>saveAccountPreview(store,input,original,[original]),/引用/)
  assert.equal(readAccountStorage(store)[0].has_auxiliary,1)
})
test('account preview compares the effective auxiliary flag while preserving actual stored metadata',()=>{
  const stored={...row,extra:{keep:false}},effective={...stored,has_auxiliary:1}
  const category={id:'cat',company_id:'c1',code:'TAG',name:'维度',is_system:0,sort_order:0}
  const data=new Map([['accounting-preview-account-code-data-v1',JSON.stringify([stored])],['accounting-preview-auxiliary-archive-v1',JSON.stringify({categories:[category],items:[],account_links:[{id:'link',company_id:'c1',account_code:'A',auxiliary_category_id:'cat',is_required:1}],account_link_scopes:[{company_id:'c1',account_code:'A'}]})]])
  const store={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)}
  const input=accountInput({...accountDraft(effective),name:'关联科目仅改名'},'c1',[effective],effective)
  saveAccountPreview(store,input,effective,[effective])
  const saved=readAccountStorage(store)[0];assert.equal(saved.name,'关联科目仅改名');assert.deepEqual(saved.extra,{keep:false})
  assert.throws(()=>saveAccountPreview(store,input,effective,[effective]),/原定义/)
  data.set('accounting-preview-auxiliary-archive-v1',JSON.stringify({categories:[category],items:[],account_links:[],account_link_scopes:[{company_id:'c1',account_code:'A'}]}))
  const cleared={...saved,has_auxiliary:0};deleteAccountPreview(store,cleared,[cleared]);assert.equal(readAccountStorage(store)[0].is_deleted,1)
})
test('an unused report summary reference permits adding a child without rewriting its formula',()=>{
  const data=new Map([['accounting-preview-account-code-data-v1',JSON.stringify([row])],['accounting-preview-report-formulas-v1',JSON.stringify([{company_id:'c1',formula:'closing_d:A'}])]])
  const store={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)}
  const input=accountInput({...accountDraft(),code:'B',name:'明细',parentCode:'A'},'c1',[row])
  saveAccountPreview(store,input,null,[row])
  assert.equal(readAccountStorage(store).find(row=>row.code==='A').is_detail,0)
  assert.equal(JSON.parse(data.get('accounting-preview-report-formulas-v1'))[0].formula,'closing_d:A')
})
test('an implicit profit-loss selector is not a pinned reference to an unused source account',()=>{
  const original={...row,account_type:'expense'}
  const target={...row,code:'TARGET',account_type:'equity',normal_balance:'credit'}
  const data=new Map([['accounting-preview-account-code-data-v1',JSON.stringify([original,target])],['accounting-preview-settlement-rules-v1',JSON.stringify([{company_id:'c1',rule_type:'profit_loss',source_formula:null,target_account_code:'TARGET'}])]])
  const store={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)}
  deleteAccountPreview(store,original,[original,target]);assert.equal(readAccountStorage(store).find(row=>row.code==='A').is_deleted,1)
})
