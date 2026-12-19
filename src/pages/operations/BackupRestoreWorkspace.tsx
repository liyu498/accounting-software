import {useEffect,useRef,useState} from 'react'
import {AlertTriangle,ArchiveRestore,Ban,DatabaseBackup,Download,Eye,FileCheck2,RefreshCw,RotateCcw,ScrollText} from 'lucide-react'
import {DocumentDialog} from '../../components/operations/DocumentDialog'
import {OperationalExportActions} from '../../components/operations/OperationalExportActions'
import {OperationalPagination} from '../../components/operations/OperationalPagination'
import {automationApi,type LocalBackupSnapshot,type LocalBackupVerification,type OperationAuditLog,type PendingRestoreStatus} from '../../lib/api'
import {createSystemBackup,verifySystemBackup,exportSystemBackup,scheduleSystemRestore,cancelSystemRestore,useSystemBackups} from '../../lib/systemBackups'
import {backupKind,backupVerificationState,confirmBackupRestore} from '../../lib/systemBackupWorkflow.js'
import {auditActor,auditDetail,auditResult,auditTimeLabel} from '../../lib/auditLogWorkflow.js'
import {paginateOperationalRows} from '../../lib/operationalPagination'
import {formatLocalFileSize} from '../../lib/localFileRegistry'
import {useScopedCollection} from '../../lib/useScopedCollection'
import {useAuthStore} from '../../stores/authStore'
import {isTauri} from '../../lib/tauri'

const border='border-slate-200 dark:border-[#26303d]',muted='text-slate-600 dark:text-slate-400'
const button='inline-flex h-8 shrink-0 items-center justify-center gap-1 border border-slate-300 px-2 text-xs hover:border-slate-500 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
const field='mt-1 h-8 w-full min-w-0 border border-slate-300 bg-transparent px-2 text-xs dark:border-[#2e3a4a]'
const exportHeaders=['快照文件','备份范围','名称分类','文件修改时间','原文件字节数','核验状态','上次核验原件SHA-256','上次核验时间','上次核验人','来源结构版本','预检目标版本','企业数','凭证数','账期数']
type SnapshotView={snapshot:LocalBackupSnapshot;report:LocalBackupVerification|undefined}

function Fields({rows}:{rows:[string,string|number][]}){
  return <dl className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] gap-3 text-xs">{rows.map(([label,value])=><div className="contents" key={label}><dt className={muted}>{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd></div>)}</dl>
}
function SnapshotDetails({view,onClose}:{view:SnapshotView;onClose:()=>void}){
  const {snapshot:s,report:r}=view,state=backupVerificationState(s,r)
  const rows:[string,string|number][]=[['快照文件',s.fileName],['备份范围','本机整个数据库，包含全部本地账套及系统档案'],['名称分类',backupKind(s)],['读取时修改时间',auditTimeLabel(s.createdAt)],['原文件字节数',s.sizeBytes],['登记匹配状态',state.label],['上次核验摘要',r?.sha256||'未核验'],['上次核验时间',r?auditTimeLabel(r.checkedAt):'未核验'],['上次核验人',r?.checkedBy||'未登记'],['核验时修改时间',r?auditTimeLabel(r.snapshotModifiedAt):'未核验'],['SQLite完整性',r?(r.integrityValid?'通过':'未通过'):'未核验'],['外键检查',r?(r.foreignKeysValid?'通过':'未通过或未完成'):'未核验'],['结构升级预检',r?(r.compatible?'通过':'未通过或未完成'):'未核验'],['来源结构版本',r?.schemaVersion??'未识别'],['预检目标版本',r?.targetSchemaVersion??'未核验'],['企业数',r?.companyCount??'未取数'],['凭证数',r?.voucherCount??'未取数'],['账期数',r?.periodCount??'未取数'],['核验原说明',r?.message||'未执行原件核验'],['文件标识',s.id]]
  return <DocumentDialog title="备份原记录" width="max-w-3xl" onClose={onClose}><div className="min-w-0 p-4"><Fields rows={rows}/></div></DocumentDialog>
}

export function BackupRestoreWorkspace(){
  const user=useAuthStore(s=>s.user),key=JSON.stringify(user),source=useSystemBackups(),data=source.data
  const [query,setQuery]=useState(''),[kind,setKind]=useState(''),[state,setState]=useState(''),[page,setPage]=useState(1),[size,setSize]=useState(20)
  const [detail,setDetail]=useState<SnapshotView|null>(null),[restore,setRestore]=useState<SnapshotView|null>(null),[cancel,setCancel]=useState<PendingRestoreStatus|null>(null)
  const [typed,setTyped]=useState(''),[ack,setAck]=useState(false),[rules,setRules]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState(false)
  const running=useRef<object|null>(null)
  const activity=useScopedCollection<OperationAuditLog>('system-backup-activity:'+key,async()=>{
    const response=await automationApi.getOperationAuditLogs({moduleName:'系统备份'})
    if(!response.success||!Array.isArray(response.data))throw Error(response.error||'未返回系统备份日志')
    if(response.data.some(r=>r.companyId!==null||r.moduleName!=='系统备份'))throw Error('系统备份日志包含错误范围')
    return response.data
  },source.enabled&&rules)
  useEffect(()=>{setDetail(null);setRestore(null);setCancel(null);setRules(false);setBusy('');setError('');setNotice('');setUncertain(false);setPage(1);running.current=null},[key])
  useEffect(()=>setPage(1),[query,kind,state])
  const snapshots=data?.snapshots||[],status=data?.status,pending=status?.pendingRestore,ready=source.enabled&&source.ready
  const reportFor=(s:LocalBackupSnapshot)=>status?.verifications.find(r=>r.id===s.id)
  const views=snapshots.map(snapshot=>({snapshot,report:reportFor(snapshot)})),needle=query.trim().toLowerCase()
  const filtered=views.filter(v=>(!needle||[v.snapshot.fileName,v.report?.sha256,v.report?.checkedBy].join(' ').toLowerCase().includes(needle))&&(!kind||backupKind(v.snapshot)===kind)&&(!state||backupVerificationState(v.snapshot,v.report).kind===state))
  const paged=paginateOperationalRows(filtered,page,size),writable=ready&&!pending&&!busy&&!uncertain
  const totalBytes=snapshots.reduce((sum,row)=>sum+row.sizeBytes,0)
  const refresh=async()=>{if(running.current)return;setError('');setNotice('');setUncertain(false);setDetail(null);setRestore(null);setCancel(null);await source.refresh();if(rules)await activity.refresh()}
  const operate=async(action:string,work:()=>Promise<string|null>)=>{
    if(!ready||running.current||uncertain)return
    const task={stamp:source.captureScope()};running.current=task;setBusy(action);setError('');setNotice('')
    try{const message=await work();if(source.isCurrent(task.stamp)){setRestore(null);setCancel(null);setTyped('');setAck(false);if(message)setNotice(message)}}
    catch(reason){if(source.isCurrent(task.stamp)){setError(String(reason));setUncertain(true)}}
    finally{if(running.current===task){running.current=null;if(source.isCurrent(task.stamp)){setBusy('');await source.refresh();if(rules)await activity.refresh()}}}
  }
  const actions=(v:SnapshotView)=>{
    const match=backupVerificationState(v.snapshot,v.report),disabled=!ready||Boolean(busy),id=v.snapshot.id
    return <div className="ml-auto grid w-[140px] grid-cols-4 gap-1">{[
      {label:'查看备份原记录',Icon:Eye,disabled,onClick:()=>setDetail(v)},
      {label:'核验系统备份',Icon:FileCheck2,disabled:!writable,onClick:()=>void operate('verify:'+id,async()=>{const report=await verifySystemBackup(v.snapshot);return report.message})},
      {label:'导出备份副本',Icon:Download,disabled:!writable||!match.canUse,onClick:()=>void operate('export:'+id,async()=>{const saved=await exportSystemBackup(v.snapshot,v.report!);return saved?saved.message:'已取消副本另存，原件保持不变。'})},
      {label:'安排全库恢复',Icon:ArchiveRestore,disabled:!writable||!match.canUse,onClick:()=>{setRestore(v);setAck(false);setTyped('');setError('')}},
    ].map(({label,Icon,...props})=><button type="button" key={label} className={button+' w-8 px-0'} title={label} aria-label={label+' '+id} {...props}><Icon className="h-4 w-4"/></button>)}</div>
  }
  const errorNotice=()=>(source.error||error)&&<p role="alert" className="py-3 text-xs text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{source.error||error}{uncertain?'。请刷新核对实际状态，勿重复提交。':''}</p>
  const restoreReady=Boolean(writable&&restore?.report&&confirmBackupRestore(restore.snapshot,restore.report,typed,ack))
  return <section aria-label="系统备份台账" data-operational-export-root className="min-h-full min-w-0 bg-white p-4 text-slate-900 [overflow-wrap:anywhere] dark:bg-[#141b23] dark:text-slate-100">
    <header className={'flex min-w-0 flex-wrap items-start justify-between gap-3 border-b pb-4 '+border}><div className="min-w-0"><h1 className="text-base font-semibold">系统备份恢复</h1><p className={'mt-1 text-xs '+muted}>本机全部账套与系统档案 · 不随顶部公司或账期切换</p></div><div className="flex flex-wrap gap-2"><button type="button" className={button+' w-8 px-0'} title="刷新系统备份" aria-label="刷新系统备份" disabled={Boolean(busy)||!source.enabled} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/></button><button type="button" className={button} onClick={()=>setRules(true)}><ScrollText className="h-4 w-4"/>规则与日志</button><button type="button" className={button} disabled={!writable} onClick={()=>void operate('create',async()=>{const row=await createSystemBackup();return '已创建整库快照：'+row.fileName})}><DatabaseBackup className="h-4 w-4"/>{busy==='create'?'正在创建…':'创建全库快照'}</button></div></header>
    {!isTauri?<p role="status" className={'py-4 text-xs '+muted}>浏览器不能读取或创建本机数据库备份。未读取桌面文件，不生成模拟快照。</p>:!source.enabled?<p role="alert" className="py-4 text-xs text-red-700 dark:text-red-300">整库备份包含所有本地账套，仅平台管理员可访问。</p>:null}
    {ready&&pending&&<section aria-label="待启动全库恢复" className={'border-b py-4 text-xs '+border}><h2 className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200"><AlertTriangle className="h-4 w-4 shrink-0"/>待下次启动执行全库恢复</h2><div className="mt-3"><Fields rows={[
      ['所选快照',pending.request?.backup_id||'请求损坏，目标无法确认'],['安排时间',pending.request?auditTimeLabel(pending.request.scheduled_at):'无法确认'],['实际安排人',pending.request?.actor||'无法确认'],['恢复前安全快照',pending.request?.safety_backup_id||'无法确认'],['所选原件摘要',pending.request?.snapshot_sha256||'缺少旧校验依据'],['请求状态',pending.error||'等待退出并重新打开应用；有新增或变化将拒绝覆盖'],
    ]}/></div><div className="mt-3"><button type="button" className={button} disabled={Boolean(busy)||uncertain} onClick={()=>{setCancel(pending);setAck(false);setError('')}}><Ban className="h-4 w-4"/>取消待启动恢复</button></div></section>}
    {ready&&!pending&&status?.lastRestoreEvent&&<section aria-label="最近恢复事件" className={'border-b py-3 text-xs '+border}><strong className="font-medium">{status.lastRestoreEvent.action}</strong><p className={'mt-1 '+muted}>{auditTimeLabel(status.lastRestoreEvent.createdAt)} · {auditActor(status.lastRestoreEvent.operator)} · {({success:'已完成',failed:'失败，未确认恢复完成',pending:'待处理',unknown:'结果未识别'}[auditResult(status.lastRestoreEvent.result)])}</p><details className="mt-2"><summary>原事件依据</summary><pre className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{auditDetail(status.lastRestoreEvent.detail,status.lastRestoreEvent.moduleName)}</pre></details></section>}
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[
      ['快照文件',snapshots.length],['文件合计',Number.isSafeInteger(totalBytes)?formatLocalFileSize(totalBytes):'超出精确展示范围'],['预检通过',views.filter(v=>backupVerificationState(v.snapshot,v.report).canUse).length],['待启动恢复',pending?1:0],
    ].map(([label,value])=><div className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5" key={label}><dt className={'text-xs '+muted}>{label}</dt><dd className="font-semibold tabular-nums">{ready?value:'未取数'}</dd></div>)}</dl>
    <div className={'flex min-w-0 flex-wrap items-end gap-3 border-b py-3 text-xs '+border}><label className="min-w-[10rem] flex-1">文件、摘要或核验人<input aria-label="搜索系统备份" className={field} value={query} onChange={e=>setQuery(e.target.value)}/></label><label>名称分类<select aria-label="筛选备份名称分类" className={field} value={kind} onChange={e=>setKind(e.target.value)}><option value="">全部</option>{['手动命名','自动命名','恢复前命名','历史或其他文件'].map(v=><option key={v}>{v}</option>)}</select></label><label>核验状态<select aria-label="筛选备份核验状态" className={field} value={state} onChange={e=>setState(e.target.value)}><option value="">全部</option>{[['unchecked','尚未核验'],['passed','预检通过'],['failed','预检失败'],['changed','文件已变化']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><button type="button" className={button+' w-8 px-0'} title="重置备份筛选" aria-label="重置备份筛选" onClick={()=>{setQuery('');setKind('');setState('')}}><RotateCcw className="h-4 w-4"/></button>
      <OperationalExportActions scopeKind="agency" sourceResource="settings" title="系统备份清单" companyName="本机全部账套" periodLabel="不限期间" exportHeaders={exportHeaders} exportRows={filtered.map(v=>[v.snapshot.fileName,'本机整个数据库',backupKind(v.snapshot),auditTimeLabel(v.snapshot.createdAt),v.snapshot.sizeBytes,backupVerificationState(v.snapshot,v.report).label,v.report?.sha256||'',v.report?auditTimeLabel(v.report.checkedAt):'',v.report?.checkedBy||'',v.report?.schemaVersion??'',v.report?.targetSchemaVersion??'',v.report?.companyCount??'',v.report?.voucherCount??'',v.report?.periodCount??''])} disabled={!ready||Boolean(pending)||Boolean(busy)||uncertain} onNotice={setNotice}/>
    </div>
    {ready&&Boolean(status?.unreadableVerifications)&&<p role="alert" className="py-3 text-xs text-amber-900 dark:text-amber-200">{status!.unreadableVerifications} 条历史核验记录无法确认，请重新核验相关文件。</p>}
    {!restore&&!cancel&&errorNotice()}{notice&&<p role="status" className="py-3 text-xs">{notice}</p>}
    {source.enabled&&source.loading?<p role="status" className={'py-4 text-xs '+muted}>正在读取本机整库备份清单…</p>:ready&&!filtered.length?<p className={'py-5 text-xs '+muted}>当前筛选没有实际备份文件。</p>:null}
    <div className="hidden min-w-0 xl:block"><table className="w-full table-fixed text-left text-xs"><caption className="sr-only">本机整库备份文件与核验状态</caption><colgroup>{[33,20,25,22].map((w,i)=><col key={i} style={{width:w+'%'}}/>)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['快照文件','文件修改时间与大小','核验依据','操作'].map(label=><th className="px-2 py-3 font-medium" key={label}>{label}</th>)}</tr></thead><tbody>{paged.rows.map(v=><tr className={'border-b align-top '+border} key={v.snapshot.id}><td className="px-2 py-3"><strong className="font-medium">{v.snapshot.fileName}</strong><p className={'mt-1 '+muted}>{backupKind(v.snapshot)} · 整库文件</p></td><td className="px-2 py-3">{auditTimeLabel(v.snapshot.createdAt)}<p className={'mt-1 '+muted}>{formatLocalFileSize(v.snapshot.sizeBytes)}</p></td><td className="px-2 py-3">{backupVerificationState(v.snapshot,v.report).label}{v.report&&<p className={'mt-1 '+muted}>{auditTimeLabel(v.report.checkedAt)} · {v.report.checkedBy}</p>}</td><td className="px-2 py-3">{actions(v)}</td></tr>)}</tbody></table></div>
    <div className="min-w-0 xl:hidden">{paged.rows.map(v=><article aria-label={'备份记录 '+v.snapshot.id} className={'min-w-0 border-b py-4 text-xs '+border} key={v.snapshot.id}><h2 className="text-sm font-medium">{v.snapshot.fileName}</h2><p className={'mt-1 '+muted}>{backupKind(v.snapshot)} · {formatLocalFileSize(v.snapshot.sizeBytes)} · {auditTimeLabel(v.snapshot.createdAt)}</p><p className="mt-2">{backupVerificationState(v.snapshot,v.report).label}</p>{v.report&&<p className={'mt-1 '+muted}>{auditTimeLabel(v.report.checkedAt)} · {v.report.checkedBy}</p>}<div className="mt-3">{actions(v)}</div></article>)}</div>
    <OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={n=>{setSize(n);setPage(1)}}/>
    {detail&&source.enabled&&<SnapshotDetails view={detail} onClose={()=>setDetail(null)}/>}
    {restore&&source.enabled&&<DocumentDialog title="确认覆盖全部本地账套" width="max-w-2xl" busy={Boolean(busy)} onClose={()=>setRestore(null)}><div className="min-w-0 p-4 text-xs"><p className="font-medium text-red-700 dark:text-red-300">恢复会替换整个本地数据库，不限于顶部选中的公司。</p><div className="mt-4"><Fields rows={[
      ['所选快照',restore.snapshot.fileName],['已核验摘要',restore.report?.sha256||'未核验'],['原件大小',restore.snapshot.sizeBytes+' 字节'],['企业数',restore.report?.companyCount??'未取数'],['凭证数',restore.report?.voucherCount??'未取数'],
    ]}/></div><fieldset disabled={Boolean(busy)||uncertain} className="mt-4 min-w-0"><legend className="sr-only">全库恢复确认</legend><label className="flex items-start gap-2"><input type="checkbox" aria-label="确认恢复影响全部本地账套" checked={ack} onChange={e=>setAck(e.target.checked)}/>确认影响全部本地账套及系统档案，恢复前将先创建当前整库安全快照。</label><label className="mt-4 block">输入所选快照文件名<input aria-label="确认恢复快照文件名" autoComplete="off" className={field} value={typed} onChange={e=>setTyped(e.target.value)}/></label></fieldset>{errorNotice()}<footer className="mt-4 flex flex-wrap justify-end gap-2">{uncertain&&<button type="button" className={button} disabled={Boolean(busy)} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/>刷新核对</button>}<button type="button" className={button} disabled={Boolean(busy)} onClick={()=>setRestore(null)}>取消</button><button type="button" className={button+' text-red-700 dark:text-red-300'} disabled={!restoreReady} onClick={()=>void operate('restore',async()=>{const scheduled=await scheduleSystemRestore(restore.snapshot,restore.report!);return scheduled.message+' 恢复前安全快照：'+scheduled.safetyBackupId})}><ArchiveRestore className="h-4 w-4"/>{busy==='restore'?'正在安排…':'安排全库恢复'}</button></footer></div></DocumentDialog>}
    {cancel&&source.enabled&&<DocumentDialog title="取消待启动恢复" width="max-w-xl" busy={Boolean(busy)} onClose={()=>setCancel(null)}><div className="min-w-0 p-4 text-xs"><Fields rows={[
      ['所选快照',cancel.request?.backup_id||'无法解析的恢复请求'],['请求摘要',cancel.markerSha256],['保留安全快照',cancel.request?.safety_backup_id||'原定义不可确认'],
    ]}/><label className="mt-4 flex items-start gap-2"><input type="checkbox" aria-label="确认仅取消恢复请求" checked={ack} disabled={Boolean(busy)||uncertain} onChange={e=>setAck(e.target.checked)}/>仅取消待执行请求，保留现有数据库和全部快照文件。</label>{errorNotice()}<footer className="mt-4 flex flex-wrap justify-end gap-2">{uncertain&&<button type="button" className={button} disabled={Boolean(busy)} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/>刷新核对</button>}<button type="button" className={button} disabled={Boolean(busy)} onClick={()=>setCancel(null)}>返回</button><button type="button" className={button} disabled={!ack||Boolean(busy)||uncertain||!ready} onClick={()=>void operate('cancel',async()=>{const cancelled=await cancelSystemRestore(cancel);return cancelled.message})}><Ban className="h-4 w-4"/>{busy==='cancel'?'正在取消…':'确认取消请求'}</button></footer></div></DocumentDialog>}
    {rules&&<DocumentDialog title="系统备份规则与日志" width="max-w-3xl" onClose={()=>setRules(false)}><div className="min-w-0 p-4 text-xs"><h2 className="font-semibold">整库恢复范围</h2><p className={'mt-2 leading-6 '+muted}>快照包含整个本地数据库。用户另存文件及数据库外的配置不在SQLite快照内。原件在隔离副本进行结构升级预检；替换时重验所选字节和当前数据库，变化将阻止覆盖。</p><h2 className="mt-4 font-semibold">自动快照保留</h2><p className={'mt-2 leading-6 '+muted}>{ready?'每'+status!.automaticIntervalHours+'小时启动检查一次，自动快照最多保留'+status!.automaticRetention+'份。':'尚未读取桌面自动备份策略。'}手动快照与恢复前安全快照不作自动清理。名称分类只按文件名前缀展示，不替代归档人或来源证明。</p><h2 className="mt-4 font-semibold">实际操作日志</h2>{!source.enabled?<p className={'mt-2 '+muted}>当前无权读取桌面系统备份日志。</p>:activity.loading?<p role="status" className="py-3">正在读取实际日志…</p>:activity.error?<p role="alert" className="py-3 text-red-700 dark:text-red-300">{activity.error}</p>:activity.ready&&!activity.rows.length?<p className={'py-3 '+muted}>没有已记录的系统备份事件。</p>:activity.rows.map(r=><article className={'min-w-0 border-b py-3 '+border} key={r.id}><strong className="font-medium">{r.action}</strong><p className={'mt-1 '+muted}>{auditTimeLabel(r.createdAt)} · {auditActor(r.operator)} · {r.objectRef||'系统级事件'}</p><details className="mt-2"><summary>原事件依据</summary><pre className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{auditDetail(r.detail,r.moduleName)}</pre></details></article>)}</div></DocumentDialog>}
  </section>
}
