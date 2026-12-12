import assert from 'node:assert/strict'
import test from 'node:test'
const workflow=await import('../src/lib/agencyAuthorizationWorkflow.js').catch(()=>null)
const record=()=>({id:'a',company_id:'c',company_name:'测试企业',adapter_type:'bank',adapter_code:'local-channel',region:null,auth_status:'configured',account_mask:'****1234',login_identity:null,capability_scope:'流水导入',last_checked_at:null,expires_at:null,risk_message:null,created_at:'2026-12-10',updated_at:'2026-12-10'})
test('authorization list preserves actual status and separates expiry from external verification',()=>{
  assert.ok(workflow,'missing dedicated authorization workflow')
  const a=record();assert.equal(workflow.authorizationState(a,'2026-12-10'),'已配置待验证')
  a.auth_status='authorized';a.expires_at='2026-12-09';assert.equal(workflow.authorizationState(a,'2026-12-10'),'已过期')
  a.expires_at='2026-12-10';assert.equal(workflow.authorizationState(a,'2026-12-10'),'已验证授权')
})
test('authorization list rejects duplicates, wrong company and unsupported states instead of fabricating rows',()=>{
  assert.ok(workflow)
  const companies=[{id:'c',name:'测试企业',is_deleted:0,is_active:1}]
  assert.equal(workflow.validateAgencyAuthorizations([record()],companies).length,1)
  for(const change of [r=>r.company_id='other',r=>r.auth_status='success',r=>r.adapter_type='unknown',r=>r.expires_at='2026-02-30']){const r=record();change(r);assert.throws(()=>workflow.validateAgencyAuthorizations([r],companies))}
  assert.throws(()=>workflow.validateAgencyAuthorizations([record(),record()],companies))
})
test('authorization editing requires a masked account and cannot set external validation evidence',()=>{
  assert.ok(workflow)
  const base={company_id:'c',adapter_type:'bank',adapter_code:'local-channel',region:'上海',auth_status:'pending',account_mask:'****1234',login_identity:'财务',capability_scope:'流水',expires_at:'2026-12-31',risk_message:''}
  const result=workflow.authorizationInput(base,null)
  assert.equal(result.expected_original,null);assert.equal(result.last_checked_at,null)
  for(const change of [v=>v.account_mask='123456789',v=>v.auth_status='authorized',v=>v.expires_at='2026-02-30']){const v={...base};change(v);assert.throws(()=>workflow.authorizationInput(v,null))}
  const original=record();const edit=workflow.authorizationInput({...base,auth_status:'configured'},original)
  assert.deepEqual(edit.expected_original,original)
  assert.throws(()=>workflow.authorizationInput({...base,company_id:'other'},original))
})
test('preview authorization saves full originals without claiming external verification and rolls back failed storage',()=>{
  assert.ok(workflow?.saveAuthorizationPreview)
  let value=JSON.stringify({authorizations:[record()],otherRecords:['keep']});let fail=false
  const storage={getItem:()=>value,setItem:(key,v)=>{if(fail)throw Error('storage unavailable');value=v},removeItem:()=>{value=null}}
  const draft={...record(),region:'上海',expected_original:record()}
  const saved=workflow.saveAuthorizationPreview(draft,storage,[{id:'c',name:'测试企业',is_active:1,is_deleted:0}],'2026-12-10T12:00:00Z','本机复核')
  assert.equal(saved.region,'上海');assert.equal(saved.last_checked_at,null);assert.deepEqual(JSON.parse(value).otherRecords,['keep'])
  assert.throws(()=>workflow.saveAuthorizationPreview(draft,storage,[{id:'c',is_active:1,is_deleted:0}],'2026-12-10','本机复核'))
  const before=value;fail=true
  assert.throws(()=>workflow.saveAuthorizationPreview({...draft,expected_original:saved},storage,[{id:'c',is_active:1,is_deleted:0}],'2026-12-10','本机复核'))
  assert.equal(value,before)
})
test('legacy unmasked accounts are hidden from display and exports instead of being echoed',()=>{
  assert.ok(workflow?.authorizationAccountLabel)
  assert.equal(workflow.authorizationAccountLabel({...record(),account_mask:'legacy-private-value'}),'历史账号未脱敏，已隐藏')
  assert.equal(workflow.authorizationAccountLabel(record()),'****1234')
})
test('preview read errors never masquerade as an empty authorization list',()=>{
  assert.ok(workflow?.readAuthorizationPreview)
  assert.throws(()=>workflow.readAuthorizationPreview({getItem:()=>'{broken'},[]))
  assert.deepEqual(workflow.readAuthorizationPreview({getItem:()=>null},[]),[])
})
test('authorization audit display hides legacy free text and unmasks no old account values',()=>{
  assert.ok(workflow?.authorizationAuditDetail)
  assert.equal(workflow.authorizationAuditDetail('账号=legacy-unmasked-value'),'历史日志没有可展示的脱敏变更记录')
  const result=workflow.authorizationAuditDetail(JSON.stringify({before:{...record(),account_mask:'legacy-unmasked-value'},after:record()}))
  assert.ok(!result.includes('legacy-unmasked-value'));assert.ok(result.includes('****1234'))
})
test('authorization expiry reminders preserve the thirty-day calendar window including expired records',()=>{
  assert.ok(workflow?.authorizationNeedsReminder)
  const r=record();assert.equal(workflow.authorizationNeedsReminder(r,'2026-12-10'),false)
  for(const [expiry,want]of [['2026-12-09',true],['2027-01-09',true],['2027-01-10',false]])assert.equal(workflow.authorizationNeedsReminder({...r,expires_at:expiry},'2026-12-10'),want)
})
