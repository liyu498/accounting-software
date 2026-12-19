import {useEffect,useState} from 'react'
import {Eye,RefreshCw,RotateCcw,ScrollText} from 'lucide-react'
import {DocumentDialog} from '../../components/operations/DocumentDialog'
import {OperationalExportActions} from '../../components/operations/OperationalExportActions'
import {OperationalPagination} from '../../components/operations/OperationalPagination'
import {type OperationAuditLog} from '../../lib/api'
import {readScopedAuditLogs} from '../../lib/auditLogData'
import {auditActor,auditDetail,auditResult,auditRisk,auditTimeLabel,filterAuditRows} from '../../lib/auditLogWorkflow.js'
import {subscribeExportChanges} from '../../lib/exportJobs'
import {paginateOperationalRows} from '../../lib/operationalPagination'
import {useScopedCollection} from '../../lib/useScopedCollection'
import {userHasPermission} from '../../lib/usePermission'
import {useCompanyStore} from '../../stores/companyStore'
import {useAuthStore} from '../../stores/authStore'

const border='border-slate-200 dark:border-[#26303d]',muted='text-slate-600 dark:text-slate-400'
const button='inline-flex h-8 shrink-0 items-center justify-center gap-1 border border-slate-300 px-2 text-xs hover:border-slate-500 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
const field='mt-1 h-8 w-full min-w-0 border border-slate-300 bg-transparent px-2 text-xs dark:border-[#2e3a4a]'
const results:Record<string,string>={success:'已完成',pending:'待复核',failed:'失败',unknown:'结果未识别'}
const risks:Record<string,string>={normal:'普通',medium:'中风险',high:'高风险',critical:'严重风险',unknown:'风险未识别'}
const headers=['记录时间','操作人','模块','动作','对象引用','账套ID','原风险标记','原处理结果','展示风险','展示结果','脱敏操作依据','事件ID']
const values=(r:OperationAuditLog)=>[auditTimeLabel(r.createdAt),auditActor(r.operator),r.moduleName,r.action,r.objectRef||'对象未记录',r.companyId||'未归属',r.riskLevel??'未记录',r.result??'未记录',risks[auditRisk(r.riskLevel)],results[auditResult(r.result)],auditDetail(r.detail,r.moduleName),r.id]
const tone=(r:OperationAuditLog)=>auditResult(r.result)==='failed'?'text-red-700 dark:text-red-300':auditResult(r.result)==='pending'||auditResult(r.result)==='unknown'?'text-amber-800 dark:text-amber-300':muted

export function AuditLogWorkspace(){
  const companyId=useCompanyStore(s=>s.selectedCompanyId),company=useCompanyStore(s=>s.companies.find(c=>c.id===s.selectedCompanyId)),user=useAuthStore(s=>s.user)
  const allowed=Boolean(companyId)&&userHasPermission(user,'settings','view')
  const key=JSON.stringify(['audit',companyId,user?.id,user?.role,user?.permissions])
  const source=useScopedCollection<OperationAuditLog>(key,()=>readScopedAuditLogs(companyId!),allowed)
  const [query,setQuery]=useState(''),[moduleName,setModule]=useState(''),[result,setResult]=useState(''),[risk,setRisk]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState('')
  const [page,setPage]=useState(1),[pageSize,setPageSize]=useState(20),[detail,setDetail]=useState<{row:OperationAuditLog;key:string}|null>(null),[rules,setRules]=useState(false),[notice,setNotice]=useState('')
  useEffect(()=>{setQuery('');setModule('');setResult('');setRisk('');setFrom('');setTo('');setPage(1);setDetail(null);setRules(false);setNotice('')},[key])
  useEffect(()=>setPage(1),[query,moduleName,result,risk,from,to])
  useEffect(()=>subscribeExportChanges(()=>void source.refresh()),[source.refresh])
  const invalid=Boolean(from&&to&&from>to),ready=source.ready&&!invalid
  const rows=source.rows,filtered=invalid?[]:filterAuditRows(rows,{query,moduleName,result,risk,from,to}) as OperationAuditLog[],paged=paginateOperationalRows(filtered,page,pageSize)
  const reset=()=>{setQuery('');setModule('');setResult('');setRisk('');setFrom('');setTo('')}
  const view=(r:OperationAuditLog)=><button type="button" className={button+' w-8 px-0'} title="查看审计原记录" aria-label={'查看审计记录 '+r.id} disabled={!source.ready} onClick={()=>setDetail({row:r,key})}><Eye className="h-4 w-4"/></button>
  return <section aria-label="账套审计日志" data-operational-export-root className="min-h-full min-w-0 bg-white p-4 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className={'flex min-w-0 flex-wrap items-start justify-between gap-3 border-b pb-4 '+border}><div className="min-w-0"><h1 className="text-base font-semibold">审计日志</h1><p className={'mt-1 break-words text-xs '+muted}>{company?.name||companyId||'未选择账套'} · 全部操作期间</p></div><div className="flex min-w-0 flex-wrap gap-2"><button type="button" className={button+' w-8 px-0'} title="重新读取实际审计记录" aria-label="刷新审计记录" disabled={!allowed||source.loading} onClick={()=>{setDetail(null);setNotice('');void source.refresh()}}><RefreshCw className="h-4 w-4"/></button><button type="button" className={button} onClick={()=>setRules(true)}><ScrollText className="h-4 w-4"/>审计口径</button></div></header>
    {!allowed&&<p role="alert" className="py-4 text-sm text-red-700 dark:text-red-300">{!companyId?'请先选择账套。':'当前账户无权读取审计日志。'}</p>}
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[['实际记录',rows.length],['失败操作',rows.filter(r=>auditResult(r.result)==='failed').length],['待复核',rows.filter(r=>auditResult(r.result)==='pending').length],['结果未识别',rows.filter(r=>auditResult(r.result)==='unknown').length]].map(([label,value])=><div className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5" key={label}><dt className={'text-xs '+muted}>{label}</dt><dd className="font-semibold tabular-nums">{source.ready?value:'未取数'}</dd></div>)}</dl>
    <div className={'grid min-w-0 gap-3 border-b py-4 text-xs sm:grid-cols-2 xl:grid-cols-4 '+border}>
      <label className="min-w-0 sm:col-span-2">操作人、动作、对象或事件编号<input aria-label="搜索审计记录" className={field} value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <label className="min-w-0">业务模块<select aria-label="审计模块" className={field} value={moduleName} onChange={e=>setModule(e.target.value)}><option value="">全部模块</option>{[...new Set(rows.map(r=>r.moduleName))].sort().map(m=><option key={m}>{m}</option>)}</select></label>
      <label className="min-w-0">处理结果<select aria-label="审计结果" className={field} value={result} onChange={e=>setResult(e.target.value)}><option value="">全部结果</option>{Object.entries(results).map(([v,label])=><option value={v} key={v}>{label}</option>)}</select></label>
      <label className="min-w-0">风险标记<select aria-label="审计风险" className={field} value={risk} onChange={e=>setRisk(e.target.value)}><option value="">全部风险</option>{Object.entries(risks).map(([v,label])=><option value={v} key={v}>{label}</option>)}</select></label>
      <label className="min-w-0">起始日期<input aria-label="审计起始日期" type="date" className={field} value={from} onChange={e=>setFrom(e.target.value)}/></label>
      <label className="min-w-0">截止日期<input aria-label="审计截止日期" type="date" className={field} value={to} onChange={e=>setTo(e.target.value)}/></label>
      <div className="flex min-w-0 flex-wrap items-end gap-2"><button type="button" className={button+' w-8 px-0'} aria-label="重置审计筛选" title="重置筛选" onClick={reset}><RotateCcw className="h-4 w-4"/></button><OperationalExportActions sourceResource="settings" title="审计日志" companyName={company?.name} periodLabel={from||to?(from||'不限')+'至'+(to||'不限'):'全部期间'} exportHeaders={headers} exportRows={filtered.map(values)} disabled={!ready} onNotice={setNotice}/></div>
    </div>
    {invalid&&<p role="alert" className="py-3 text-xs text-red-700 dark:text-red-300">起始日期不能晚于截止日期。</p>}
    {source.error&&<p role="alert" className="py-4 text-sm [overflow-wrap:anywhere] text-red-700 dark:text-red-300">审计记录读取失败：{source.error}</p>}
    {notice&&<p role="status" className="py-3 text-xs [overflow-wrap:anywhere]">{notice}</p>}
    {source.loading&&allowed?<p className={'py-5 text-xs '+muted}>正在读取实际审计记录…</p>:ready&&!filtered.length?<p className={'py-5 text-xs '+muted}>当前筛选没有审计记录。</p>:null}
    <div className="hidden min-w-0 xl:block"><table className="w-full table-fixed text-left text-xs"><caption className="sr-only">审计事件台账</caption><colgroup>{[18,16,30,16,12,8].map((w,i)=><col key={i} style={{width:w+'%'}}/>)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['记录时间','操作人','业务事件与对象','处理结果','风险标记','原记录'].map(label=><th className="px-2 py-3 font-medium" key={label}>{label}</th>)}</tr></thead><tbody>{paged.rows.map(r=><tr className={'border-b align-top '+border} key={r.id}><td className="px-2 py-3 [overflow-wrap:anywhere]">{auditTimeLabel(r.createdAt)}</td><td className="px-2 py-3 [overflow-wrap:anywhere]">{auditActor(r.operator)}</td><td className="px-2 py-3 [overflow-wrap:anywhere]"><strong className="font-medium">{r.action}</strong><p className={'mt-1 '+muted}>{r.moduleName} · {r.objectRef||'对象未记录'}</p></td><td className={'px-2 py-3 [overflow-wrap:anywhere] '+tone(r)}>{results[auditResult(r.result)]}{auditResult(r.result)==='unknown'&&<p className={'mt-1 '+muted}>{r.result||'未记录'}</p>}</td><td className="px-2 py-3 [overflow-wrap:anywhere]">{risks[auditRisk(r.riskLevel)]}</td><td className="px-2 py-3">{view(r)}</td></tr>)}</tbody></table></div>
    <div className="min-w-0 xl:hidden">{paged.rows.map(r=><article key={r.id} className={'min-w-0 border-b py-4 text-xs '+border}><div className="flex min-w-0 items-start justify-between gap-3"><h2 className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{r.action}</h2>{view(r)}</div><p className={'mt-1 [overflow-wrap:anywhere] '+muted}>{r.moduleName} · {auditTimeLabel(r.createdAt)}</p><dl className="mt-3 grid min-w-0 grid-cols-[4rem_minmax(0,1fr)] gap-2">{[['操作人',auditActor(r.operator)],['对象引用',r.objectRef||'未记录'],['处理结果',results[auditResult(r.result)]+(auditResult(r.result)==='unknown'?' · '+(r.result||'未记录'):'')],['风险标记',risks[auditRisk(r.riskLevel)]]].map(([label,value])=><div className="contents" key={label}><dt className={muted}>{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd></div>)}</dl></article>)}</div>
    <OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={size=>{setPageSize(size);setPage(1)}}/>
    {detail?.key===key&&allowed&&<DocumentDialog title="审计原记录" onClose={()=>setDetail(null)} width="max-w-3xl"><div className="min-w-0 p-4 text-xs"><dl className="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] gap-3">{headers.filter(h=>h!=='脱敏操作依据').map((label,i)=><div className="contents" key={label}><dt className={muted}>{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{values(detail.row)[i<10?i:i+1]}</dd></div>)}</dl><h3 className="mt-5 font-semibold">脱敏操作依据</h3><pre className="mt-3 whitespace-pre-wrap [overflow-wrap:anywhere]">{auditDetail(detail.row.detail,detail.row.moduleName)}</pre></div></DocumentDialog>}
    {rules&&<DocumentDialog title="审计口径" onClose={()=>setRules(false)} width="max-w-2xl"><div className="p-4 text-xs leading-6"><p>当前账套全部操作期间，日期筛选按本机时区。未知结果和未知风险保留原标记，不作成功或低风险判断。</p><p className="mt-3">不提供新增、修改、删除或覆盖历史记录。导出会新增实际导出留痕，不改写原事件；凭据字段在展示和导出中隐藏，不代表历史数据库已安全擦除。</p><p className="mt-3">浏览器仅合并明确归属当前账套的已保存操作记录和原件事务日志；旧版无账套标识的本地日志不纳入。</p></div></DocumentDialog>}
  </section>
}
