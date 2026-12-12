import assert from 'node:assert/strict'
import test from 'node:test'
const workflow = await import('../src/lib/companyProfileWorkflow.js').catch(() => ({}))
const company = { id:'a',code:'A',name:'原公司',tax_id:null,contact:'原联系人',phone:'masked',email:null,address:'原地址',bank_name:'原开户行',bank_account:'legacy-registration',tax_type:null,industry:null,accounting_system:null,province:null,city:null,district:null,enterprise_type:null,service_start:null,service_end:null,enable_year:null,enable_month:null,is_active:1,is_deleted:0,deleted_at:null,created_at:'',updated_at:'',extra:{keep:false} }
test('company profile drafts preserve unknown policy instead of inventing current year and defaults',()=>{
  assert.equal(typeof workflow.companyProfileDraft,'function','actual company profile draft conversion is missing')
  const draft=workflow.companyProfileDraft(company)
  assert.equal(draft.accounting_system,'');assert.equal(draft.enable_year,'');assert.equal(draft.enterprise_type,'');assert.equal(draft.tax_type,'')
  assert.equal(draft.contact,'原联系人')
})
test('company profile input retains null policy and original snapshot while updating contacts',()=>{
  assert.equal(typeof workflow.companyProfileInput,'function','full company profile input is missing')
  const draft={...workflow.companyProfileDraft(company),name:'新公司',contact:'新联系人'}
  const input=workflow.companyProfileInput({company,policy_locked:true},draft)
  assert.equal(input.accounting_system,null);assert.equal(input.enable_year,null);assert.equal(input.contact,'新联系人');assert.deepEqual(input.expected_company,company)
})
test('initialized company policy cannot be changed or cleared through profile editing',()=>{
  assert.equal(typeof workflow.companyProfileInput,'function','company policy protection is missing')
  const original={...company,accounting_system:'small_enterprise',enable_year:2026,enable_month:11}
  const draft=workflow.companyProfileDraft(original)
  for(const change of [{accounting_system:''},{accounting_system:'non_profit'},{enable_year:'2025'},{enable_month:'12'}])assert.throws(()=>workflow.companyProfileInput({company:original,policy_locked:true},{...draft,...change}),/初始化|口径|启用/)
})
test('service dates use real calendar dates and valid order without requiring a false registration',()=>{
  assert.equal(typeof workflow.companyProfileInput,'function','company calendar validation is missing')
  const draft=workflow.companyProfileDraft(company)
  for(const change of [{service_start:'2026-02-30'},{service_start:'2026-12-01',service_end:'2026-11-01'}])assert.throws(()=>workflow.companyProfileInput({company,policy_locked:false},{...draft,...change}),/日期|服务/)
  assert.equal(workflow.companyProfileInput({company,policy_locked:false},draft).service_start,null)
})
test('company preview saves preserve another company and extensions, and reject stale or failed persistence',()=>{
  assert.equal(typeof workflow.saveCompanyProfilePreview,'function','strict company persistence is missing')
  const other={...company,id:'b',code:'B',name:'乙公司'},values=new Map([['accounting-preview-companies-v1',JSON.stringify([company,other])]])
  const storage={getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value)}
  const input=workflow.companyProfileInput({company,policy_locked:false},{...workflow.companyProfileDraft(company),name:'真实保存'})
  const saved=workflow.saveCompanyProfilePreview(storage,'a',input)
  assert.equal(saved.name,'真实保存');assert.deepEqual(saved.extra,{keep:false});assert.equal(saved.bank_account,'legacy-registration');assert.equal(saved.created_at,'')
  assert.equal(JSON.parse(values.get('accounting-preview-companies-v1'))[1].name,'乙公司')
  assert.throws(()=>workflow.saveCompanyProfilePreview(storage,'a',input),/变化/)
  storage.setItem=()=>{throw new Error('QuotaExceeded')}
  const next=workflow.companyProfileInput({company:saved,policy_locked:false},{...workflow.companyProfileDraft(saved),name:'失败改名'})
  assert.throws(()=>workflow.saveCompanyProfilePreview(storage,'a',next),/QuotaExceeded/)
  values.set('accounting-preview-companies-v1','{broken');assert.throws(()=>workflow.saveCompanyProfilePreview(storage,'a',next),/损坏/)
})
test('company profile context rejects wrong company and malformed stored initialization evidence',()=>{
  assert.equal(typeof workflow.validateCompanyProfileContext,'function','company context ownership validation is missing')
  assert.throws(()=>workflow.validateCompanyProfileContext({company:{...company,id:'b'},policy_locked:false},'a'),/账套/)
  assert.throws(()=>workflow.validateCompanyProfileContext({company:{...company,is_deleted:1},policy_locked:false},'a'),/删除/)
  const values=new Map([['accounting-preview-companies-v1',JSON.stringify([company])],['accounting-preview-periods-v1','{broken']])
  const storage={getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value)}
  assert.throws(()=>workflow.readCompanyProfilePreview(storage,'a'),/损坏/)
})
test('a committed but malformed company receipt is marked for explicit reconciliation',()=>{
  assert.equal(typeof workflow.validateCompanyProfileReceipt,'function','company receipt validation is missing')
  const input=workflow.companyProfileInput({company,policy_locked:false},{...workflow.companyProfileDraft(company),name:'预期名称'})
  assert.throws(()=>workflow.validateCompanyProfileReceipt(company,input,{...company,name:'错误名称'}),error=>error.name==='CompanyProfileReceiptError')
})
