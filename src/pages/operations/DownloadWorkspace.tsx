import {useEffect,useRef,useState} from 'react'
import {Download,Eye,FileCheck2,RefreshCw,RotateCcw,ScrollText,Trash2} from 'lucide-react'
import {DocumentDialog} from '../../components/operations/DocumentDialog'
import {OperationalExportActions} from '../../components/operations/OperationalExportActions'
import {OperationalPagination} from '../../components/operations/OperationalPagination'
import {paginateOperationalRows} from '../../lib/operationalPagination'
import {canUseExportSource,deleteExportArtifact,downloadExportArtifact,listExportActivity,listExportJobs,subscribeExportChanges,verifyExportArtifact,type ExportActivity,type ExportJob} from '../../lib/exportJobs'
import {originalStateLabel} from '../../lib/exportArtifactWorkflow.js'
import {formatLocalFileSize} from '../../lib/localFileRegistry'
import {useScopedCollection} from '../../lib/useScopedCollection'
import {useAuthStore} from '../../stores/authStore'
import {useCompanyStore} from '../../stores/companyStore'

const border='border-slate-200 dark:border-[#26303d]',muted='text-slate-600 dark:text-slate-400'
const button='inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium hover:border-slate-400 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
const field='mt-1 h-8 w-full min-w-0 rounded-md border border-slate-300 bg-transparent px-2 text-xs dark:border-[#2e3a4a]'
const labels=['文件名','文件格式','来源模块','数据范围','数据行数','生成状态','创建人','创建时间','原件状态','原件字节数','SHA-256内容摘要','任务指纹（非内容摘要）','原件删除时间','任务ID']
function date(value:string){const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toLocaleString('zh-CN',{hour12:false})}
function values(j:ExportJob){return[j.fileName,j.format,j.moduleName,j.scope,String(j.rowCount),j.status,j.operator,date(j.createdAt),originalStateLabel(j),j.artifactSize==null?'无原件':String(j.artifactSize),j.artifactSha256||'未保存',j.hash,j.artifactDeletedAt?date(j.artifactDeletedAt):'未删除',j.id]}

export function DownloadWorkspace({scopeKind}:{scopeKind:'account'|'agency'}){
  const user=useAuthStore(s=>s.user),companyId=useCompanyStore(s=>scopeKind==='account'?s.selectedCompanyId:null)
  const company=useCompanyStore(s=>s.companies.find(c=>c.id===companyId))
  const allowed=Boolean(user)&&(scopeKind==='agency'?user.role==='admin':Boolean(companyId))
  const scope=`download:${scopeKind}:${companyId||''}:${user?.id}:${user?.role}:${JSON.stringify(user?.permissions)}`
  const source=useScopedCollection<ExportJob>(scope,()=>listExportJobs(scopeKind,companyId),allowed)
  const [query,setQuery]=useState(''),[format,setFormat]=useState(''),[state,setState]=useState(''),[module,setModule]=useState('')
  const [page,setPage]=useState(1),[pageSize,setPageSize]=useState(20),[detail,setDetail]=useState<ExportJob|null>(null),[confirm,setConfirm]=useState<ExportJob|null>(null)
  const [ack,setAck]=useState(false),[busy,setBusy]=useState<string|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[rules,setRules]=useState(false),[uncertain,setUncertain]=useState(false)
  const [checks,setChecks]=useState<Record<string,{sha:string;time:string}>>({})
  const running=useRef<any>(null)
  const activity=useScopedCollection<ExportActivity>(scope+':activity',()=>listExportActivity(scopeKind,companyId),allowed&&(rules||Boolean(detail)))
  useEffect(()=>subscribeExportChanges(()=>{void source.refresh();if(rules||detail)void activity.refresh()}),[source.refresh,activity.refresh,rules,detail])
  useEffect(()=>{setQuery('');setFormat('');setState('');setModule('');setPage(1);setDetail(null);setConfirm(null);setAck(false);setBusy(null);setError('');setNotice('');setRules(false);setUncertain(false);setChecks({})},[scope])
  useEffect(()=>setPage(1),[query,format,state,module])
  const records=source.rows,needle=query.trim().toLowerCase()
  const filtered=records.filter(j=>(!format||j.format===format)&&(!state||j.artifactState===state)&&(!module||j.moduleName===module)&&(!needle||[j.fileName,j.moduleName,j.scope,j.operator,j.hash,j.artifactSha256].join(' ').toLowerCase().includes(needle)))
  const paged=paginateOperationalRows(filtered,page,pageSize),ready=allowed&&source.ready
  const title=scopeKind==='agency'?'机构下载中心':'账套下载中心'
  const refresh=async()=>{if(busy)return;setError('');setNotice('');setDetail(null);setConfirm(null);setUncertain(false);setChecks({});await source.refresh();if(rules)await activity.refresh()}
  const operate=async(job:ExportJob,kind:'verify'|'download'|'delete')=>{
    if(!ready||uncertain||running.current&&source.isCurrent(running.current.stamp))return
    const task={stamp:source.captureScope(),jobId:job.id};running.current=task;setBusy(job.id);setError('');setNotice('')
    try{
      if(kind==='verify'){
        const actual=await verifyExportArtifact(job)
        if(source.isCurrent(task.stamp)){setChecks(c=>({...c,[job.id]:{sha:actual.sha256,time:new Date().toISOString()}}));setNotice('原件SHA-256与字节数校验通过。')}
      }else if(kind==='download'){
        const actual=await downloadExportArtifact(job)
        if(source.isCurrent(task.stamp))setNotice(actual?'原件校验通过，已发起保存。':'已取消另存，归档原件保持不变。')
      }else{
        await deleteExportArtifact(job)
        if(source.isCurrent(task.stamp)){setConfirm(null);setDetail(null);setNotice('归档原件已删除，任务和删除记录保留。');await source.refresh()}
      }
    }catch(failure){if(source.isCurrent(task.stamp)){setError(String(failure));setChecks(c=>{const next={...c};delete next[job.id];return next});if(kind==='delete')setUncertain(true)}}
    finally{if(running.current===task){running.current=null;if(source.isCurrent(task.stamp))setBusy(null)}}
  }
  const remove=(job:ExportJob)=>{setDetail(null);setConfirm(job);setAck(false);setError('');setUncertain(false)}
  const actions=(j:ExportJob)=><div className="flex flex-wrap justify-end gap-1">
    <button type="button" className={button+' w-8 px-0'} title="查看文件记录" aria-label={'查看文件 '+j.id} disabled={!ready||Boolean(busy)} onClick={()=>{setError('');setDetail(j)}}><Eye className="h-4 w-4"/></button>
    <button type="button" className={button+' w-8 px-0'} title="核验原件内容" aria-label={'核验原件 '+j.id} disabled={!ready||Boolean(busy)||uncertain||j.artifactState!=='stored'||!canUseExportSource(j,'view')} onClick={()=>void operate(j,'verify')}><FileCheck2 className="h-4 w-4"/></button>
    <button type="button" className={button+' w-8 px-0'} title="再次下载原件" aria-label={'再次下载 '+j.id} disabled={!ready||Boolean(busy)||uncertain||j.artifactState!=='stored'||!canUseExportSource(j,'export')} onClick={()=>void operate(j,'download')}><Download className="h-4 w-4"/></button>
    <button type="button" className={button+' w-8 px-0 text-red-700 dark:text-red-300'} title="删除归档原件" aria-label={'删除原件 '+j.id} disabled={!ready||Boolean(busy)||uncertain||j.artifactState!=='stored'||!canUseExportSource(j,'delete')} onClick={()=>remove(j)}><Trash2 className="h-4 w-4"/></button>
  </div>
  const original=(j:ExportJob)=><div className="min-w-0 [overflow-wrap:anywhere]"><span>{originalStateLabel(j)}</span>{j.artifactSha256&&<p className={'mt-1 font-mono text-[11px] '+muted} title={j.artifactSha256}>{j.artifactSha256.slice(0,12)}…</p>}{checks[j.id]?.sha===j.artifactSha256&&<p className={'mt-1 '+muted}>上次校验通过<br/>{date(checks[j.id].time)}</p>}</div>
  const logRows=(id?:string)=>{const rows=activity.rows.filter(r=>!id||r.object_ref===id);return <>{activity.error&&<p role="alert" className="mt-3 break-words text-red-700 dark:text-red-300">{activity.error}</p>}{activity.loading?<p className={'mt-3 '+muted}>正在读取实际操作记录…</p>:activity.ready&&!rows.length?<p className={'mt-3 '+muted}>最近操作中没有对应记录。</p>:rows.map(r=><article className={'min-w-0 border-b py-3 '+border} key={r.id}><strong className="font-medium">{r.action}</strong><p className={'mt-1 [overflow-wrap:anywhere] '+muted}>{records.find(j=>j.id===r.object_ref)?.fileName||r.object_ref}</p><p className={'mt-1 [overflow-wrap:anywhere] '+muted}>{r.operator||'操作人未记录'} · {date(r.created_at)}</p><details className="mt-2"><summary>操作依据</summary><pre className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{r.detail??'未记录操作依据'}</pre></details></article>)}</>}
  return <section aria-label={title} data-operational-export-root className="min-h-full min-w-0 bg-white p-4 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className={'flex min-w-0 flex-wrap items-start justify-between gap-3 border-b pb-4 '+border}><div className="min-w-0"><h1 className="text-base font-semibold">{title}</h1><p className={'mt-1 break-words text-xs '+muted}>{scopeKind==='agency'?'机构范围':company?.name||companyId||'未选择账套'} · 全部导出期间</p></div><div className="flex min-w-0 flex-wrap gap-2"><button type="button" className={button+' w-8 px-0'} title="重新读取文件记录" aria-label="刷新文件记录" disabled={Boolean(busy)} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/></button><button type="button" className={button} disabled={!allowed} onClick={()=>setRules(true)}><ScrollText className="h-4 w-4"/>规则与日志</button></div></header>
    {!allowed&&<p role="alert" className="py-4 text-sm text-red-700 dark:text-red-300">{scopeKind==='agency'?'当前账户无权访问机构下载中心。':'请先选择可访问的账套。'}</p>}
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[['导出记录',records.length],['原件已归档',records.filter(j=>j.artifactState==='stored').length],['原件已删除',records.filter(j=>j.artifactState==='deleted').length],['旧记录无原件',records.filter(j=>j.artifactState==='missing').length]].map(([label,value])=><div className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5" key={label}><dt className={'text-xs '+muted}>{label}</dt><dd className="font-semibold tabular-nums">{ready?value:'未取数'}</dd></div>)}</dl>
    <div className={'flex min-w-0 flex-wrap items-end gap-3 border-b py-4 text-xs '+border}><label className="min-w-[10rem] flex-1">文件、模块或内容摘要<input aria-label="搜索导出文件" className={field} value={query} onChange={e=>setQuery(e.target.value)}/></label><label className="min-w-0">文件格式<select aria-label="筛选文件格式" className={field} value={format} onChange={e=>setFormat(e.target.value)}><option value="">全部格式</option>{[...new Set(records.map(j=>j.format))].map(v=><option key={v}>{v}</option>)}</select></label><label className="min-w-0">来源模块<select aria-label="筛选来源模块" className={field+' max-w-48'} value={module} onChange={e=>setModule(e.target.value)}><option value="">全部模块</option>{[...new Set(records.map(j=>j.moduleName))].map(v=><option key={v}>{v}</option>)}</select></label><label className="min-w-0">原件状态<select aria-label="筛选原件状态" className={field} value={state} onChange={e=>setState(e.target.value)}><option value="">全部状态</option>{[['stored','原件已归档'],['deleted','原件已删除'],['missing','未保存原件'],['print','打印预览']].map(([v,label])=><option value={v} key={v}>{label}</option>)}</select></label><button type="button" className={button+' w-8 px-0'} title="重置筛选" aria-label="重置筛选" onClick={()=>{setQuery('');setFormat('');setModule('');setState('')}}><RotateCcw className="h-4 w-4"/></button>
      <OperationalExportActions sourceResource="settings" scopeKind={scopeKind} title={title+'记录'} companyName={scopeKind==='account'?company?.name:undefined} periodLabel="不限账期" exportHeaders={labels} exportRows={filtered.map(values)} disabled={!ready||Boolean(busy)||uncertain} onNotice={setNotice}/>
    </div>
    {(source.error||error)&&!confirm&&<p role="alert" className="py-4 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{source.error||error}</p>}
    {notice&&<p role="status" className="py-3 text-xs [overflow-wrap:anywhere]">{notice}</p>}
    {source.loading&&allowed?<p className={'py-5 text-xs '+muted}>正在读取导出原件记录…</p>:ready&&!filtered.length?<p className={'py-5 text-xs '+muted}>当前筛选没有导出记录。</p>:null}
    <div className="hidden min-w-0 xl:block"><table className="w-full table-fixed text-left text-xs"><caption className="sr-only">导出原件台账</caption><colgroup>{[27,18,14,16,10,15].map((w,i)=><col key={i} style={{width:w+'%'}}/>)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{(scopeKind==='agency'?['文件','机构归档来源','创建记录','原件状态','原件大小','操作']:['文件','账套模块与范围','创建记录','原件状态','原件大小','操作']).map(label=><th className="px-2 py-3 font-medium" key={label}>{label}</th>)}</tr></thead><tbody>{paged.rows.map(j=><tr className={'border-b align-top '+border} key={j.id}><td className="px-2 py-3 [overflow-wrap:anywhere]"><strong className="font-medium">{j.fileName}</strong><p className={'mt-1 '+muted}>{j.format} · {j.rowCount} 行 · {j.status}</p></td><td className="px-2 py-3 [overflow-wrap:anywhere]">{j.moduleName}<p className={'mt-1 '+muted}>{j.scope}</p></td><td className="px-2 py-3 [overflow-wrap:anywhere]">{j.operator}<p className={'mt-1 '+muted}>{date(j.createdAt)}</p></td><td className="px-2 py-3">{original(j)}</td><td className="px-2 py-3 [overflow-wrap:anywhere]">{j.artifactSize==null?'无原件':formatLocalFileSize(j.artifactSize)}</td><td className="px-1 py-3">{actions(j)}</td></tr>)}</tbody></table></div>
    <div className="min-w-0 xl:hidden">{paged.rows.map(j=><article aria-label={'导出原件 '+j.id} className={'min-w-0 border-b py-4 '+border} key={j.id}><h2 className="text-sm font-medium [overflow-wrap:anywhere]">{j.fileName}</h2><p className={'mt-1 text-xs [overflow-wrap:anywhere] '+muted}>{j.format} · {j.moduleName} · {j.rowCount} 行</p><dl className="mt-3 grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] gap-2 text-xs">{[['数据范围',j.scope],['创建记录',j.operator+' · '+date(j.createdAt)],['原件大小',j.artifactSize==null?'无原件':formatLocalFileSize(j.artifactSize)]].map(([k,v])=><div className="contents" key={k}><dt className={muted}>{k}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{v}</dd></div>)}<dt className={muted}>原件状态</dt><dd className="min-w-0">{original(j)}</dd></dl><div className="mt-3">{actions(j)}</div></article>)}</div>
    <OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={size=>{setPageSize(size);setPage(1)}}/>
    {detail&&allowed&&detail.scopeKind===scopeKind&&detail.companyId===companyId&&canUseExportSource(detail,'view')&&<DocumentDialog title="导出文件原记录" width="max-w-3xl" busy={Boolean(busy)} onClose={()=>setDetail(null)}><div className="min-w-0 p-4 text-xs"><dl className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] gap-3">{labels.map((label,i)=><div className="contents" key={label}><dt className={muted}>{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{values(detail)[i]}</dd></div>)}</dl><div className="mt-5">{actions(detail)}</div><h3 className="mt-5 font-semibold">最近实际操作</h3>{logRows(detail.id)}</div></DocumentDialog>}
    {confirm&&allowed&&canUseExportSource(confirm,'delete')&&<DocumentDialog title="删除归档原件" width="max-w-xl" busy={Boolean(busy)} onClose={()=>setConfirm(null)}><div className="min-w-0 p-4 text-xs"><p className="font-medium [overflow-wrap:anywhere]">{confirm.fileName}</p><p className={'mt-3 leading-6 '+muted}>将删除本地归档原件，保留任务、摘要及删除日志。不会删除已经另存的文件，也不会删除备份中的历史副本。</p><p className="mt-3 break-all font-mono text-[11px]">SHA-256：{confirm.artifactSha256}</p><label className="mt-5 flex items-start gap-2"><input type="checkbox" checked={ack} disabled={Boolean(busy)||uncertain} onChange={e=>setAck(e.target.checked)}/>确认删除这份归档原件。</label>{error&&<p role="alert" className="mt-4 text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{error}</p>}<footer className="mt-5 flex flex-wrap justify-end gap-2">{uncertain&&<button type="button" className={button} disabled={Boolean(busy)} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/>刷新核对实际状态</button>}<button type="button" className={button} disabled={Boolean(busy)} onClick={()=>setConfirm(null)}>取消</button><button type="button" className={button+' text-red-700 dark:text-red-300'} disabled={!ready||!ack||Boolean(busy)||uncertain} onClick={()=>void operate(confirm,'delete')}><Trash2 className="h-4 w-4"/>{busy?'正在删除…':'删除归档原件'}</button></footer></div></DocumentDialog>}
    {rules&&allowed&&<DocumentDialog title="下载规则与日志" width="max-w-3xl" onClose={()=>setRules(false)}><div className="min-w-0 p-4 text-xs"><h3 className="font-semibold">原件保留与校验</h3><p className={'mt-2 leading-6 '+muted}>归档原件不自动过期。再次下载会核对SHA-256和字节数，缺失、损坏或已删除的原件不能从任务信息重建。打印预览不产生归档文件。删除是逻辑清理，不代表安全擦除数据库或备份。</p><h3 className="mt-5 font-semibold">当前范围最近100条实际操作</h3>{logRows()}</div></DocumentDialog>}
  </section>
}
