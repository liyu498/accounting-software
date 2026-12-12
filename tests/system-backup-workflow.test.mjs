import assert from 'node:assert/strict'
import test from 'node:test'
import {validateBackupSnapshot,validateBackupVerification,validateBackupStatus,backupVerificationState,confirmBackupRestore,backupKind} from '../src/lib/systemBackupWorkflow.js'

const snapshot={id:'accounting-original.db',fileName:'accounting-original.db',createdAt:'2026-12-12T01:00:00+00:00',sizeBytes:4096}
const report={id:snapshot.id,fileName:snapshot.id,valid:true,sha256:'a'.repeat(64),sizeBytes:4096,checkedAt:'2026-12-12T02:00:00+00:00',checkedBy:'实际管理员',snapshotModifiedAt:snapshot.createdAt,integrityValid:true,foreignKeysValid:true,compatible:true,schemaVersion:14,targetSchemaVersion:28,companyCount:2,voucherCount:0,periodCount:0,message:'实际预检通过'}
const status={scope:'instance',currentSchemaVersion:28,automaticIntervalHours:24,automaticRetention:30,pendingRestore:null,verifications:[report],unreadableVerifications:0,lastRestoreEvent:null}
test('whole instance backup models require actual metadata, verifications and explicit scope',()=>{
  assert.equal(validateBackupSnapshot(snapshot),snapshot)
  assert.equal(validateBackupVerification(report),report)
  assert.equal(validateBackupStatus(status),status)
  assert.throws(()=>validateBackupStatus({...status,scope:'company'}))
  assert.throws(()=>validateBackupSnapshot({...snapshot,sizeBytes:NaN}))
  assert.throws(()=>validateBackupSnapshot({...snapshot,id:'../accounting.db'}))
  assert.throws(()=>validateBackupVerification({...report,sha256:'metadata-checksum'}))
  assert.throws(()=>validateBackupVerification({...report,valid:true,compatible:false}))
  assert.throws(()=>validateBackupVerification({...report,companyCount:null}))
})
test('backup source changes invalidate approval and full exact filename confirmation is required',()=>{
  assert.equal(backupVerificationState(snapshot,undefined).kind,'unchecked')
  assert.equal(backupVerificationState(snapshot,report).kind,'passed')
  assert.equal(backupVerificationState({...snapshot,sizeBytes:4097},report).kind,'changed')
  assert.equal(backupVerificationState({...snapshot,createdAt:'2026-12-12T03:00:00Z'},report).kind,'changed')
  assert.equal(backupVerificationState(snapshot,{...report,valid:false,compatible:false}).kind,'failed')
  assert.equal(confirmBackupRestore(snapshot,report,snapshot.fileName,true),true)
  for(const[name,ack]of[['original.db',true],[snapshot.fileName+' ',true],[snapshot.fileName,false]])assert.equal(confirmBackupRestore(snapshot,report,name,ack),false)
  assert.equal(backupKind(snapshot),'手动命名')
})
test('damaged pending plans stay cancellable by the actual marker digest, never become valid recovery evidence',()=>{
  const damaged={markerSha256:'b'.repeat(64),request:null,error:'原记录损坏'}
  assert.equal(validateBackupStatus({...status,pendingRestore:damaged}).pendingRestore,damaged)
  assert.throws(()=>validateBackupStatus({...status,pendingRestore:{...damaged,error:null}}))
  assert.throws(()=>validateBackupStatus({...status,pendingRestore:{...damaged,markerSha256:'unverified'}}))
  const legacy={...damaged,request:{backup_id:'old.db',actor:'旧管理员',scheduled_at:'未核清',safety_backup_id:'safety.db',snapshot_sha256:null,snapshot_size_bytes:null,source_state_sha256:null}}
  assert.equal(validateBackupStatus({...status,pendingRestore:legacy}).pendingRestore,legacy)
  assert.throws(()=>validateBackupStatus({...status,pendingRestore:{...legacy,error:null}}))
})
test('unknown restore results and zero source counts are preserved without inventing success or data',()=>{
  const event={id:'r',companyId:null,moduleName:'系统备份',action:'旧恢复',createdAt:'旧时间',operator:null,detail:null,objectRef:null,result:'unknown-history'}
  assert.equal(validateBackupStatus({...status,lastRestoreEvent:event}).lastRestoreEvent.result,'unknown-history')
  assert.equal(validateBackupVerification(report).voucherCount,0)
  assert.equal(validateBackupVerification({...report,valid:false,compatible:false,companyCount:null}).companyCount,null)
  assert.throws(()=>validateBackupStatus({...status,lastRestoreEvent:{...event,companyId:'a'}}))
})
