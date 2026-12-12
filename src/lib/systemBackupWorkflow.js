const text=value=>typeof value==='string'&&Boolean(value.trim())
const integer=value=>Number.isSafeInteger(value)&&value>=0
const instant=value=>text(value)&&/(?:Z|[+-]\d\d:\d\d)$/.test(value)&&Number.isFinite(Date.parse(value))
const sha=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)

export function validateBackupSnapshot(row){
  if(!row||!text(row.id)||row.id!==row.fileName||/[\x00-\x1f\x7f/\\]/.test(row.id)||!instant(row.createdAt)||!integer(row.sizeBytes))throw Error('系统备份文件登记无效')
  return row
}
export function validateBackupVerification(row){
  if(!row||!text(row.id)||row.id!==row.fileName||!sha(row.sha256)||!integer(row.sizeBytes)||!instant(row.checkedAt)||!instant(row.snapshotModifiedAt)||!text(row.checkedBy)||typeof row.message!=='string'||!['valid','integrityValid','foreignKeysValid','compatible'].every(k=>typeof row[k]==='boolean')||!Number.isSafeInteger(row.targetSchemaVersion)||row.targetSchemaVersion<1||row.schemaVersion!=null&&(!Number.isSafeInteger(row.schemaVersion)||row.schemaVersion<1)||!['companyCount','voucherCount','periodCount'].every(k=>row[k]===null||integer(row[k]))||row.valid!==(row.integrityValid&&row.foreignKeysValid&&row.compatible)||row.valid&&['schemaVersion','companyCount','voucherCount','periodCount'].some(k=>row[k]===null))throw Error('系统备份校验回执不完整或不一致')
  return row
}
export function validateBackupStatus(row){
  if(!row||row.scope!=='instance'||!Number.isSafeInteger(row.currentSchemaVersion)||row.currentSchemaVersion<1||!integer(row.automaticIntervalHours)||!integer(row.automaticRetention)||!integer(row.unreadableVerifications)||!Array.isArray(row.verifications))throw Error('系统备份范围或状态无效')
  const ids=new Set()
  for(const verification of row.verifications){validateBackupVerification(verification);if(ids.has(verification.id))throw Error('系统备份校验记录重复');ids.add(verification.id)}
  const pending=row.pendingRestore
  if(pending!==null){
    if(!pending||!sha(pending.markerSha256)||pending.error!==null&&typeof pending.error!=='string'||pending.request===null&&!text(pending.error))throw Error('待恢复请求状态无效')
    const request=pending.request
    if(request!==null&&(!request||!['backup_id','safety_backup_id','actor','scheduled_at'].every(k=>typeof request[k]==='string')||!['snapshot_sha256','source_state_sha256'].every(k=>request[k]===null||typeof request[k]==='string')||request.snapshot_size_bytes!==null&&!integer(request.snapshot_size_bytes)))throw Error('待恢复原定义不完整')
    if(!pending.error&&(!sha(request.snapshot_sha256)||!sha(request.source_state_sha256)||request.snapshot_size_bytes===null))throw Error('待恢复请求缺少有效校验依据')
  }
  const event=row.lastRestoreEvent
  if(event!==null&&(!event||!text(event.id)||event.companyId!==null||event.moduleName!=='系统备份'||!text(event.action)||typeof event.createdAt!=='string'||['operator','result','detail','objectRef'].some(k=>event[k]!=null&&typeof event[k]!=='string')))throw Error('恢复结果事件范围或字段无效')
  return row
}
export function backupVerificationState(snapshot,report){
  validateBackupSnapshot(snapshot)
  if(!report)return {kind:'unchecked',label:'尚未核验',canUse:false}
  validateBackupVerification(report)
  if(report.id!==snapshot.id||report.sizeBytes!==snapshot.sizeBytes||report.snapshotModifiedAt!==snapshot.createdAt)return {kind:'changed',label:'文件已变化，需重验',canUse:false}
  return report.valid?{kind:'passed',label:'预检通过',canUse:true}:{kind:'failed',label:'预检失败',canUse:false}
}
export function confirmBackupRestore(snapshot,report,typedName,acknowledged){
  return acknowledged===true&&typedName===snapshot.fileName&&backupVerificationState(snapshot,report).canUse
}
export function backupKind(snapshot){
  return snapshot.id.startsWith('accounting-')?'手动命名':snapshot.id.startsWith('automatic-')?'自动命名':snapshot.id.startsWith('pre-restore-')?'恢复前命名':'历史或其他文件'
}
