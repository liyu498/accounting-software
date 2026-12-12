import {AlertTriangle,ArrowRight} from 'lucide-react'
import {Link,useLocation} from 'react-router-dom'
import {useSystemBackupStatus} from '../../lib/systemBackups'

export function SystemRestoreNotice(){
  const source=useSystemBackupStatus(),location=useLocation()
  if(!source.ready||!source.status?.pendingRestore||location.pathname==='/settings/backup-restore')return null
  return <div role="status" className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-950 [overflow-wrap:anywhere] dark:border-amber-900 dark:bg-[#292116] dark:text-amber-200"><AlertTriangle className="h-4 w-4 shrink-0"/><span className="min-w-0 flex-1">已有全库恢复待启动，业务写入已暂停。{source.status.pendingRestore.error?'恢复请求需重新核验。':''}</span><Link className="inline-flex shrink-0 items-center gap-1 underline" to="/settings/backup-restore">查看恢复请求<ArrowRight className="h-3.5 w-3.5"/></Link></div>
}
