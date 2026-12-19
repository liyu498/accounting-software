import {useEffect,useRef,useState,type FormEvent} from 'react'
import {ArrowUpRight,ClipboardCheck,LockKeyhole,Plus,RefreshCw,ScrollText,X} from 'lucide-react'
import {useNavigate} from 'react-router-dom'
import {DocumentDialog} from '../../components/operations/DocumentDialog'
import {OperationalExportActions} from '../../components/operations/OperationalExportActions'
import {agencyClosingActions,agencyClosingExportRows,validateAgencyClosingContext,validateAgencyClosingTasks,validateAgencyClosingSelection} from '../../lib/agencyClosingWorkflow.js'
import {documentErrorMessage} from '../../lib/documentRecordWorkflow.js'
import {invoke,isTauri} from '../../lib/tauri'
import {useScopedCollection} from '../../lib/useScopedCollection'
import {useAuthStore} from '../../stores/authStore'
import {useCompanyStore} from '../../stores/companyStore'
import {usePeriodStore} from '../../stores/periodStore'

type Check={code:string;name:string;status:string;detail:string;amount:number|null;target_amount:number|null;difference:number|null;path:string}
type Company={company_id:string;company_code:string;company_name:string;period_id:string|null;can_close:boolean;source_fingerprint:string|null;checks:Check[]}
type Task={id:string;task_type:string;task_name:string;period:string;status:string;requires_approval:number;created_at:string;result_summary:string|null}
type Report={task_id:string;period:string;companies:Company[];fingerprint:string}
type Context={task:Task;current:Report;snapshot:{task_id:string;version:number;report:Report;checked_by:string;checked_at:string}|null;fresh:boolean;running:boolean;logs:{id:string;action:string;operator:string;detail:string;created_at:string}[];results:{id:string;company_id:string;task_id:string;status:string;result_summary:string|null;error_message:string|null}[]}
const button='inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]'
const muted='text-slate-500 dark:text-slate-400'
const border='border-slate-200 dark:border-[#26303d]'
const labels:Record<string,string>={queued:'待财务预检',awaiting_approval:'待审批',prechecked:'已审批，未执行',processing:'执行中',blocked:'已阻断',completed:'已完成',completed_with_errors:'部分完成',cancelled:'已取消'}
const outcomes:Record<string,string>={prechecked:'预检通过，尚未结账',processing:'执行中',blocked:'未执行或已阻断',completed:'该次执行已结账',excluded:'审批时已排除，本次不结账'}
const money=(v:number|null)=>v===null?'未取数':v.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})

export function AgencyClosingWorkspace({period,requestedTaskId,onChanged}:{period:string;requestedTaskId:string;onChanged:()=>Promise<void>}){
  const navigate=useNavigate()
  const [taskId,setTaskId]=useState(requestedTaskId),[query,setQuery]=useState(''),[preferSaved,setSaved]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[notice,setNotice]=useState(''),[failure,setFailure]=useState(''),[mode,setMode]=useState<'approve'|'reject'|'execute'|'resume'|null>(null),[ack,setAck]=useState(false),[rules,setRules]=useState(false)
  const pending=useRef<object|null>(null),admin=useAuthStore(s=>s.user?.role==='admin')
  const tasks=useScopedCollection<Task>(period,async()=>validateAgencyClosingTasks(await invoke<Task[]>('get_agency_batch_tasks',{period}),period),Boolean(period))
  const state=useScopedCollection<Context>(period+'\0'+taskId,async()=>[validateAgencyClosingContext(await invoke<Context>('get_agency_closing_precheck',{taskId}),taskId,period)],Boolean(period&&taskId))
  const data=state.rows[0],saved=preferSaved&&Boolean(data?.snapshot),actions=data?agencyClosingActions(data):null,report=data?(saved?data.snapshot?.report:data.current):null
  const selectionKey=JSON.stringify([period,taskId,data?.snapshot?.version,data?.snapshot?.report.fingerprint])
  const [selection,setSelection]=useState<{key:string;ids:string[]}>({key:'',ids:[]})
  const passing=(data?.snapshot?.report.companies||[]).filter(c=>c.can_close).map(c=>c.company_id)
  const selectedIds=selection.key===selectionKey?selection.ids:passing
  const includedIds=data?.task.status==='awaiting_approval'?selectedIds:passing.filter(id=>!data?.results.some(r=>r.company_id===id&&r.status==='excluded'))
  const excludedCount=passing.length-includedIds.length
  useEffect(()=>{if(requestedTaskId)setTaskId(requestedTaskId)},[requestedTaskId])
  useEffect(()=>{if(tasks.ready&&!tasks.rows.some(t=>t.id===taskId))setTaskId(tasks.rows[0]?.id||'')},[tasks.ready,tasks.rows,taskId])
  useEffect(()=>{setFailure('');setNotice('');setMode(null);setRules(false);setAck(false);setUncertain(false);setSaved(false);setQuery('');setBusy(false)},[period,taskId])
  const writable=isTauri&&admin&&!busy&&!uncertain
  const refresh=async()=>{setMode(null);setFailure('');await tasks.refresh();await state.refresh();setUncertain(false)}
  const operate=async(action:'precheck'|'approve'|'reject'|'execute'|'resume',event?:FormEvent)=>{
    event?.preventDefault();if(!data||!actions||!writable||pending.current||action!=='precheck'&&!ack)return
    if(action==='precheck'&&!actions.canPrecheck||action==='approve'&&!actions.canApprove||action==='execute'&&!actions.canExecute||action==='resume'&&!actions.canResume)return
    if(action==='approve'&&!selectedIds.length)return
    const stamp=state.captureScope();pending.current=stamp;setBusy(true);setFailure('')
    try{
      if(action==='approve')validateAgencyClosingSelection(data.snapshot?.report,selectedIds)
      const command=action==='precheck'?'run_agency_batch_task_precheck':action==='execute'||action==='resume'?'run_agency_batch_task':'review_agency_batch_task'
      const result=await invoke<Task>(command,{input:{id:taskId,...(action==='approve'||action==='reject'?{decision:action==='approve'?'approved':'rejected',...(action==='approve'?{approved_company_ids:selectedIds}:{})}:action==='resume'?{resume:true}:{})}})
      if(result.id!==taskId||result.period!==period||result.task_type!=='closing_precheck'||!labels[result.status])throw Error('操作回读归属或状态异常，请核对实际任务')
      if(state.isCurrent(stamp)){setMode(null);setSaved(true);await state.refresh();if(state.isCurrent(stamp)){setNotice(result.result_summary||labels[result.status]);await tasks.refresh();await onChanged()}}
    }catch(error){if(state.isCurrent(stamp)){setFailure(documentErrorMessage(error));setUncertain(true)}}finally{if(pending.current===stamp)pending.current=null;if(state.isCurrent(stamp))setBusy(false)}
  }
  const create=async()=>{
    if(!writable||!period)return;const stamp=state.captureScope();setBusy(true);setFailure('')
    const existing=new Set(tasks.rows.map(t=>t.id))
    try{
      const created=await invoke<{created:number;skipped:number}>('create_agency_batch_tasks',{input:{period,task_types:['closing_precheck']}})
      if(!Number.isSafeInteger(created.created)||!Number.isSafeInteger(created.skipped)||created.created<0||created.skipped<0||created.created+created.skipped!==1)throw Error('新建任务回读不一致，请核对实际任务')
      const actual=validateAgencyClosingTasks(await invoke<Task[]>('get_agency_batch_tasks',{period}),period)
      if(state.isCurrent(stamp)){await tasks.refresh();const next=actual.find(t=>!existing.has(t.id));if(next)setTaskId(next.id);setNotice(created.created?'已新建独立结账任务，须重新财务预检和审批。':'已有未完成任务，请核对现有记录。');await onChanged()}
    }catch(error){if(state.isCurrent(stamp)){setFailure(documentErrorMessage(error));setUncertain(true)}}finally{if(state.isCurrent(stamp))setBusy(false)}
  }
  const chooseMode=(value:typeof mode)=>{setAck(false);setFailure('');setMode(value)}
  const enter=(company:Company,path:string)=>{
    if(busy||!isTauri||!data?.current.companies.some(c=>c.company_id===company.company_id))return
    useCompanyStore.getState().selectCompany(company.company_id)
    usePeriodStore.getState().setCurrentPeriod(company.period_id)
    navigate(path)
  }
  const companies=(report?.companies||[]).filter(c=>!query.trim()||[c.company_name,c.company_code,...c.checks.map(v=>v.detail)].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  return <section data-operational-export-root aria-label="逐企业结账财务预检" className="min-w-0 rounded-lg border border-slate-200/90 bg-white text-slate-900 dark:border-[#26303d] dark:bg-[#141b23] dark:text-slate-100">
    <header className={'flex min-w-0 flex-wrap items-center justify-between gap-3 border-b p-4 '+border}>
      <div className="min-w-0"><h2 className="text-sm font-semibold">结账财务预检</h2><p className={'mt-1 text-xs '+muted}>{period||'未选择账期'} · {data?labels[data.task.status]:'未选择任务'}</p></div>
      <div className="flex max-w-full flex-wrap gap-2"><button type="button" aria-label="刷新结账财务预检" title="刷新实际来源与任务" className={button+' w-8 px-0'} disabled={busy} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/></button><button type="button" className={button} disabled={!writable||!period} onClick={()=>void create()}><Plus className="h-4 w-4"/>新建结账任务</button><button type="button" className={button} disabled={!data} onClick={()=>setRules(true)}><ScrollText className="h-4 w-4"/>规则与日志</button></div>
    </header>
    <div className={'flex min-w-0 flex-wrap items-end gap-3 border-b p-4 text-xs '+border}>
      <label className="min-w-0 flex-1">结账任务<select aria-label="结账任务" value={taskId} disabled={busy||tasks.loading} onChange={e=>setTaskId(e.target.value)} className="mt-1 h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 dark:border-[#344254] dark:bg-[#0e131a]"><option value="">未选择任务</option>{tasks.rows.map(t=><option key={t.id} value={t.id}>{t.task_name} · {labels[t.status]} · {t.created_at}</option>)}</select></label>
      <button type="button" className={button} disabled={!writable||!actions?.canPrecheck} onClick={()=>void operate('precheck')}><ClipboardCheck className="h-4 w-4"/>{data?.snapshot?'重新预检':'执行财务预检'}</button>
      <button type="button" className={button} disabled={!writable||!actions?.canApprove||!selectedIds.length} onClick={()=>chooseMode('approve')}>审批通过</button>
      <button type="button" aria-label="驳回财务预检" className={button+' w-8 px-0'} title="驳回财务预检" disabled={!writable||data?.task.status!=='awaiting_approval'} onClick={()=>chooseMode('reject')}><X className="h-4 w-4"/></button>
      <button type="button" className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50" disabled={!writable||!actions?.canExecute} onClick={()=>chooseMode('execute')}><LockKeyhole className="h-4 w-4"/>执行已审批结账</button>
      {data?.task.status==='processing'&&<button type="button" className={button} disabled={!writable||!actions?.canResume} onClick={()=>chooseMode('resume')}><RefreshCw className="h-4 w-4"/>核对并继续未完成企业</button>}
    </div>
    {!isTauri&&<p className={'border-b p-4 text-xs '+border}>浏览器预览缺少完整原生账簿，不能保存财务预检、审批或正式结账。</p>}
    {(tasks.error||state.error||failure)&&<p role="alert" className="p-4 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{documentErrorMessage(tasks.error||state.error||failure)}{uncertain&&<span className="mt-2 block">结果待核对，已停止继续操作。</span>}</p>}
    {notice&&<p role="status" className="p-4 text-sm [overflow-wrap:anywhere]">{notice}</p>}
    {actions?.canApprove&&isTauri&&admin&&!selectedIds.length&&<p role="status" className="px-4 py-2 text-xs text-amber-800 dark:text-amber-300">至少勾选一户预检通过企业后才可审批。</p>}
    {taskId&&state.loading?<p className={'p-6 text-xs '+muted}>正在核对各企业账簿…</p>:!taskId&&tasks.ready?<p className={'p-6 text-xs '+muted}>本期暂无结账任务。</p>:null}
    {data&&actions&&<>
      {data.task.status==='processing'&&<p role="status" className={'border-b p-4 text-xs '+border}>{data.running?'本进程正在执行此任务，请刷新核对逐户进度。':'本进程当前没有运行此任务。可核对后续办未完成企业，已提交企业不会重复结账。'}</p>}
      <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[['本次预检通过',actions.passing+' 户'],['本次阻断',actions.blocked+' 户'],['保存版本',data.snapshot?'第 '+data.snapshot.version+' 版':'未保存'],['预检依据',!data.snapshot?'尚未预检':data.fresh?'与当前来源一致':'历史记录，当前来源已变化']].map(([label,value])=><div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className={'text-xs '+muted}>{label}</dt><dd className="break-words font-semibold tabular-nums">{value}</dd></div>)}</dl>
      {data.snapshot&&<p className={'px-4 pt-3 text-xs [overflow-wrap:anywhere] '+muted}>第{data.snapshot.version}版 · {data.snapshot.checked_by} · {data.snapshot.checked_at}</p>}
      {!data.snapshot&&data.task.status==='prechecked'&&<p role="alert" className="p-4 text-xs text-amber-800 dark:text-amber-200">旧任务只有通用准备状态，没有逐企业财务预检。须重新预检和审批。</p>}
      <div className={'flex min-w-0 flex-wrap items-center justify-between gap-3 border-b p-4 '+border}>
        <label className="min-w-0 text-xs">企业或阻断原因<input aria-label="筛选预检企业" className="ml-2 h-8 max-w-full border border-slate-300 bg-transparent px-2 dark:border-[#2e3a4a]" value={query} onChange={e=>setQuery(e.target.value)}/></label>
        <div role="group" aria-label="财务预检记录视图" className="flex"><button type="button" aria-pressed={!saved} className={button+(!saved?' bg-slate-100 dark:bg-[#1e2936]':'')} onClick={()=>setSaved(false)}>当前核对</button><button type="button" aria-pressed={saved} disabled={!data.snapshot} className={button+(saved?' bg-slate-100 dark:bg-[#1e2936]':'')} onClick={()=>setSaved(true)}>已保存预检</button></div>
        <OperationalExportActions sourceResource="settings" scopeKind="agency" title={saved?'已保存结账财务预检':'当前结账财务核对'} periodLabel={period} exportHeaders={['企业名称','企业编码','账期','实际账期ID','预检判定','检查项','依据','来源金额','目标金额','差额','检查状态','保存版本','企业来源指纹','范围指纹','实际执行状态','执行错误']} exportRows={report?agencyClosingExportRows(data,saved):[]} exportColumnFormats={{'来源金额':'0.00','目标金额':'0.00','差额':'0.00'}} disabled={!report||busy} onNotice={setNotice}/>
      </div>
      <div className="min-w-0 px-4">{companies.map(c=>{const actual=data.results.find(r=>r.company_id===c.company_id);return <article aria-label={c.company_name+'结账检查'} key={c.company_id} className={'min-w-0 border-b py-4 '+border}>
        <header className="flex min-w-0 flex-wrap items-start justify-between gap-2"><div className="min-w-0"><h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{c.company_name}</h3><p className={'mt-1 text-xs [overflow-wrap:anywhere] '+muted}>{c.company_code} · {c.can_close?'本份预检通过':'本份预检阻断 · 不可纳入'}</p>{actions.canApprove&&isTauri&&admin&&c.can_close&&<label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" aria-label={`纳入本批结账 ${c.company_name}`} disabled={!writable} checked={selectedIds.includes(c.company_id)} onChange={event=>setSelection({key:selectionKey,ids:event.target.checked?[...selectedIds,c.company_id]:selectedIds.filter(id=>id!==c.company_id)})}/>纳入本批结账</label>}</div><span className="text-xs">{actual?outcomes[actual.status]:'尚未保存执行记录'}</span></header>
        {actual?.error_message&&<p className="mt-2 text-xs text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{actual.error_message}</p>}
        <dl className="mt-3 min-w-0 divide-y divide-slate-200 dark:divide-[#26303d]">{c.checks.map(v=><div className="grid min-w-0 gap-2 py-3 text-xs sm:grid-cols-[12rem_minmax(0,1fr)_2rem]" key={v.code}><dt className="min-w-0 break-words font-medium">{v.name} · {v.status==='passed'?'通过':'阻断'}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{v.detail}{v.code==='unavailable'||v.code==='source'||v.code==='foreign_currency_closing'?<p className={'mt-2 '+muted}>来源 {money(v.amount)} · 目标 {money(v.target_amount)} · 差额 {money(v.difference)}</p>:v.amount!==null?<p className={'mt-2 '+muted}>来源 {money(v.amount)} · 目标 {money(v.target_amount)} · 差额 {money(v.difference)}</p>:null}</dd><dd><button type="button" aria-label={'打开'+c.company_name+'的'+v.name} title={'进入该企业：'+v.name} disabled={!isTauri||busy||!data.current.companies.some(row=>row.company_id===c.company_id)} className={button+' w-8 px-0'} onClick={()=>enter(c,v.path)}><ArrowUpRight className="h-4 w-4"/></button></dd></div>)}</dl>
      </article>})}{!companies.length&&<p className={'py-6 text-xs '+muted}>当前范围没有匹配企业。</p>}</div>
    </>}
    {mode&&data&&actions&&<DocumentDialog title={mode==='resume'?'确认续办未完成结账':mode==='execute'?'确认本次批量结账':mode==='approve'?'审批财务预检':'驳回财务预检'} busy={busy} onClose={()=>setMode(null)} width="max-w-3xl">
      <form className="min-w-0 p-4 text-xs" onSubmit={e=>void operate(mode,e)}>
        <p>第{data.snapshot?.version}版 · {period} · {mode==='resume'?'待续办'+data.results.filter(r=>r.status==='processing').length+'户，已提交'+data.results.filter(r=>r.status==='completed').length+'户不重复。':excludedCount?'纳入'+includedIds.length+'户，审批排除'+excludedCount+'户，预检阻断跳过'+actions.blocked+'户。':'纳入'+actions.passing+'户，跳过'+actions.blocked+'户。'}</p>
        <ul className="mt-4 min-w-0 space-y-2">{data.snapshot?.report.companies.map(c=>{const outcome=data.results.find(r=>r.company_id===c.company_id)?.status;return <li className="[overflow-wrap:anywhere]" key={c.company_id}>{c.company_name} · {mode==='resume'?(outcome==='completed'?'此前已提交，本次不重复':outcome==='processing'?'核对原审批来源后继续':outcome==='excluded'?'审批排除不结账':'预检阻断跳过，不执行'):!c.can_close?'预检阻断跳过，不执行':includedIds.includes(c.company_id)?'纳入本次结账范围':'审批排除不结账'}</li>})}</ul>
        <label className="mt-5 flex items-start gap-2"><input type="checkbox" checked={ack} disabled={busy||uncertain} onChange={e=>setAck(e.target.checked)}/>{mode==='resume'?'我确认只续办尚未完成企业；来源变化时阻断，已结账企业不重复提交。':mode==='execute'?'我确认仅对本版预检通过范围逐户重验并结账，锁定后的账期不能继续录入。':mode==='approve'?'我已核对本版检查依据和纳入范围，审批不代表已经结账。':'我确认驳回本版预检，停止后续执行。'}</label>
        {failure&&<p role="alert" className="mt-3 text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{failure}</p>}
        <footer className="mt-5 flex justify-end gap-2"><button type="button" className={button} disabled={busy} onClick={()=>setMode(null)}>取消</button><button type="submit" className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50" disabled={!ack||!writable||mode==='approve'&&!selectedIds.length}>{busy?'处理中…':mode==='resume'?'确认核对并续办':mode==='execute'?'确认逐户结账':mode==='approve'?'确认审批通过':'确认驳回'}</button></footer>
      </form>
    </DocumentDialog>}
    {rules&&data&&<DocumentDialog title="结账规则与日志" onClose={()=>setRules(false)} width="max-w-3xl"><div className="min-w-0 p-4 text-xs"><h3 className="font-semibold">结账边界</h3><p className={'mt-3 leading-6 '+muted}>当前启用且未删除的企业按实际账期、凭证、结转、报表和外币检查核对。预检只保存本次依据；审批后来源变化须重新预检。正式执行逐户重验，仅处理本版通过范围。未知金额不作为零额。</p><h3 className="mt-5 font-semibold">实际操作日志</h3>{!data.logs.length?<p className={'mt-3 '+muted}>暂无操作记录。</p>:data.logs.map(l=><article className={'min-w-0 border-b py-3 '+border} key={l.id}><strong>{l.action}</strong><p className={'mt-1 [overflow-wrap:anywhere] '+muted}>{l.operator} · {l.created_at}</p><details className="mt-2"><summary>原始记录</summary><pre className="mt-2 whitespace-pre-wrap break-all">{l.detail}</pre></details></article>)}</div></DocumentDialog>}
  </section>
}
