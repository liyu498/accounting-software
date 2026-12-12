import {useEffect} from 'react'
import {backupApi,type ApiResponse,type LocalBackupSnapshot,type LocalBackupStatus,type LocalBackupVerification,type PendingRestoreStatus} from './api'
import {validateBackupSnapshot,validateBackupStatus,validateBackupVerification,backupVerificationState} from './systemBackupWorkflow.js'
import {useAuthStore} from '../stores/authStore'
import {useScopedCollection} from './useScopedCollection'
import {isTauri} from './tauri'

const EVENT='accounting-system-backups-updated'
const actorKey=()=>JSON.stringify(useAuthStore.getState().user)
function allowed(){
  if(!isTauri)throw Error('浏览器不能读取、创建或恢复本机数据库备份')
  if(!useAuthStore.getState().isAuthenticated||useAuthStore.getState().user?.role!=='admin')throw Error('整库备份仅平台管理员可访问')
}
function result<T>(value:ApiResponse<T>):T{if(!value.success||value.data===undefined)throw Error(value.error||'备份接口未返回有效结果');return value.data}
function changed(){
  window.dispatchEvent(new Event(EVENT))
  if(typeof BroadcastChannel!=='undefined'){const channel=new BroadcastChannel(EVENT);channel.postMessage('updated');channel.close()}
}
function subscribe(listener:()=>void){
  window.addEventListener(EVENT,listener);window.addEventListener('focus',listener)
  const channel=typeof BroadcastChannel!=='undefined'?new BroadcastChannel(EVENT):null
  if(channel)channel.onmessage=listener
  return()=>{window.removeEventListener(EVENT,listener);window.removeEventListener('focus',listener);channel?.close()}
}
export async function systemBackupStatus():Promise<LocalBackupStatus>{
  allowed();const actor=actorKey(),state=result(await backupApi.getLocalBackupStatus());allowed()
  if(actor!==actorKey())throw Error('读取备份状态期间登录账户已变化')
  return validateBackupStatus(state)
}
export async function readSystemBackups(){
  allowed();const actor=actorKey(),snapshots=result(await backupApi.listLocalBackups())
  if(!Array.isArray(snapshots))throw Error('备份文件清单无效')
  const ids=new Set<string>()
  for(const row of snapshots){validateBackupSnapshot(row);if(ids.has(row.id))throw Error('备份文件标识重复');ids.add(row.id)}
  const status=await systemBackupStatus()
  if(actor!==actorKey())throw Error('读取备份清单期间账户已变化')
  return {snapshots:[...snapshots].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id)),status}
}
export function useSystemBackups(){
  const user=useAuthStore(s=>s.user),authenticated=useAuthStore(s=>s.isAuthenticated),enabled=isTauri&&authenticated&&user?.role==='admin'
  const source=useScopedCollection<Awaited<ReturnType<typeof readSystemBackups>>>(`system-backups:${JSON.stringify(user)}`,async()=>[await readSystemBackups()],enabled)
  useEffect(()=>subscribe(()=>void source.refresh()),[source.refresh])
  return {...source,enabled,data:source.rows[0]}
}
export function useSystemBackupStatus(){
  const user=useAuthStore(s=>s.user),authenticated=useAuthStore(s=>s.isAuthenticated),enabled=isTauri&&authenticated&&user?.role==='admin'
  const source=useScopedCollection<LocalBackupStatus>(`system-backup-status:${JSON.stringify(user)}`,async()=>[await systemBackupStatus()],enabled)
  useEffect(()=>subscribe(()=>void source.refresh()),[source.refresh])
  return {...source,enabled,status:source.rows[0]}
}
async function mutate<T>(run:()=>Promise<T>){
  allowed();const actor=actorKey()
  try{const value=await run();allowed();if(actor!==actorKey())throw Error('备份操作期间账户已变化，请重新登录后核对实际状态');return value}finally{changed()}
}
export const createSystemBackup=()=>mutate(async()=>validateBackupSnapshot(result(await backupApi.createLocalBackup())))
export const verifySystemBackup=(snapshot:LocalBackupSnapshot)=>mutate(async()=>{
  validateBackupSnapshot(snapshot)
  const report=validateBackupVerification(result(await backupApi.verifyLocalBackup(snapshot.id)))
  if(report.id!==snapshot.id||report.sizeBytes!==snapshot.sizeBytes||report.snapshotModifiedAt!==snapshot.createdAt)throw Error('备份资料在核验期间已变化，请刷新核对')
  return report as LocalBackupVerification
})
export const scheduleSystemRestore=(snapshot:LocalBackupSnapshot,report:LocalBackupVerification)=>mutate(async()=>{
  if(!backupVerificationState(snapshot,report).canUse)throw Error('请先重新核验所选备份')
  const scheduled=result(await backupApi.scheduleLocalBackupRestore(snapshot.id,report.sha256))
  if(scheduled.backupId!==snapshot.id||!scheduled.restartRequired||!scheduled.safetyBackupId||!scheduled.scheduledAt)throw Error('恢复安排回执不一致，请刷新核对，勿重复安排')
  return scheduled
})
export const cancelSystemRestore=(pending:PendingRestoreStatus)=>mutate(async()=>{
  const cancelled=result(await backupApi.cancelLocalBackupRestore(pending.markerSha256))
  if(cancelled.markerSha256!==pending.markerSha256||cancelled.backupId!==(pending.request?.backup_id??null)||cancelled.safetyBackupId!==(pending.request?.safety_backup_id??null))throw Error('取消恢复回执不一致，请刷新核对实际状态')
  return cancelled
})
export async function exportSystemBackup(snapshot:LocalBackupSnapshot,report:LocalBackupVerification){
  allowed();if(!backupVerificationState(snapshot,report).canUse)throw Error('请先重新核验所选备份')
  const actor=actorKey(),{save}=await import('@tauri-apps/plugin-dialog')
  const path=await save({title:'导出全库备份副本',defaultPath:snapshot.fileName,filters:[{name:'SQLite备份',extensions:['db']}]})
  if(!path)return null
  if(actor!==actorKey())throw Error('选择路径期间账户已变化，未导出备份')
  return mutate(async()=>{
    const exported=result(await backupApi.exportLocalBackup(snapshot.id,path,report.sha256))
    if(exported.backupId!==snapshot.id||exported.sha256!==report.sha256||exported.sizeBytes!==report.sizeBytes)throw Error('导出副本回执与核验原件不一致，请核对目标文件')
    return exported
  })
}
