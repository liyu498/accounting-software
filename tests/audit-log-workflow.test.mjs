import test from 'node:test'
import assert from 'node:assert/strict'

const workflow=()=>import('../src/lib/auditLogWorkflow.js')
const row=(extra={})=>({id:'event-a',companyId:'a',companyName:'隔离企业',moduleName:'凭证',action:'审核凭证',objectRef:'voucher-a',riskLevel:'normal',result:'success',detail:'{"before":null,"after":{"amount":0.29}}',operator:'实际操作人',createdAt:'2026-12-11 00:30:00',...extra})

test('unknown audit results and missing actors are never represented as success or system actions',async()=>{
  const {auditResult,auditRisk,auditActor}=await workflow()
  assert.equal(auditResult('unexpected'),'unknown');assert.equal(auditResult(null),'unknown');assert.equal(auditResult('rejected'),'failed');assert.equal(auditResult('待审批'),'pending');assert.equal(auditResult('success'),'success')
  assert.equal(auditRisk('unclassified'),'unknown');assert.equal(auditRisk('high'),'high');assert.equal(auditActor(null),'操作人未记录')
  assert.equal(auditResult('constructor'),'unknown');assert.equal(auditRisk('__proto__'),'unknown')
})
test('audit rows must belong to the exact company and cannot reuse an event ID',async()=>{
  const {validateAuditRows}=await workflow()
  assert.equal(validateAuditRows([row()],'a').length,1)
  assert.throws(()=>validateAuditRows([row({companyId:'b'})],'a'),/账套/)
  assert.throws(()=>validateAuditRows([row(),row()],'a'),/重复/)
  assert.throws(()=>validateAuditRows([row({createdAt:null})],'a'),/字段/)
})
test('SQLite audit time is UTC and invalid times are not guessed',async()=>{
  const {auditTimestamp}=await workflow()
  assert.equal(auditTimestamp('2026-12-31 18:30:00'),Date.UTC(2026,11,31,18,30))
  assert.equal(auditTimestamp('2027-01-01T02:30:00+08:00'),Date.UTC(2026,11,31,18,30))
  assert.ok(Number.isNaN(auditTimestamp('unknown')))
})
test('filters search all matching records, including history older than 200 events',async()=>{
  const {filterAuditRows}=await workflow()
  const rows=Array.from({length:225},(_,i)=>row({id:'event-'+i,action:i===224?'末条核对':'审核凭证',result:i===224?'failed':'success'}))
  assert.deepEqual(filterAuditRows(rows,{query:'末条',result:'failed'}).map(r=>r.id),['event-224'])
  assert.equal(filterAuditRows(rows,{result:'unknown'}).length,0)
})
test('detail rendering redacts credential fields and does not expose legacy authorization prose',async()=>{
  const {auditDetail}=await workflow()
  const value=auditDetail('{"before":{"password":"REDACTION_SENTINEL"},"after":{"amount":0.29,"api_key":"REDACTION_SENTINEL"}}','凭证')
  assert.ok(value.includes('0.29'));assert.ok(!value.includes('REDACTION_SENTINEL'))
  assert.ok(!auditDetail('legacy authorization material','接口授权').includes('legacy authorization material'))
})

test('preview audit saves preserve unrelated state and rejected storage never reports success',async()=>{
  const {appendPreviewAudit}=await workflow()
  const key='accounting-preview-agency-data-v1',initial=JSON.stringify({contracts:[{id:'keep'}],operationAuditLogs:[]}),items=new Map([[key,initial]])
  let denied=false,mismatch=false
  const storage={getItem:k=>{if(mismatch&&items.get(k)?.includes('audit-save')){mismatch=false;return 'invalid readback'}return items.get(k)??null},setItem:(k,v)=>{if(denied)throw Error('storage denied');items.set(k,v)},removeItem:k=>items.delete(k)}
  const record={id:'audit-save',company_id:'a',module_name:'凭证',action:'复核',operator:'实际操作人',created_at:'2026-12-11T00:00:00Z',risk_level:'normal',result:'success'}
  denied=true;assert.throws(()=>appendPreviewAudit(storage,record),/保存失败/);assert.equal(items.get(key),initial)
  denied=false;mismatch=true;assert.throws(()=>appendPreviewAudit(storage,record),/保存失败/);assert.equal(items.get(key),initial)
  appendPreviewAudit(storage,record);const stored=JSON.parse(items.get(key));assert.deepEqual(stored.contracts,[{id:'keep'}]);assert.equal(stored.operationAuditLogs[0].id,'audit-save')
})
