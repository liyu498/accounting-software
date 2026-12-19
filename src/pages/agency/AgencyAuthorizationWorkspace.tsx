import {useEffect,useRef,useState,type FormEvent} from 'react'
import {ArrowUpRight,Eye,FilePenLine,Plus,RefreshCw,ScrollText} from 'lucide-react'
import {useNavigate} from 'react-router-dom'
import {DocumentDialog} from '../../components/operations/DocumentDialog'
import {OperationalExportActions} from '../../components/operations/OperationalExportActions'
import {OperationalPagination} from '../../components/operations/OperationalPagination'
import {paginateOperationalRows} from '../../lib/operationalPagination'
import {authorizationAccountLabel,authorizationAuditDetail,authorizationInput,authorizationNeedsReminder,authorizationState,authorizationTypes,validateAgencyAuthorizations} from '../../lib/agencyAuthorizationWorkflow.js'
import {type RawAdapterAuthorization as Authorization} from '../../lib/api'
import {invoke} from '../../lib/tauri'
import {useScopedCollection} from '../../lib/useScopedCollection'
import {useAuthStore} from '../../stores/authStore'
import {useCompanyStore,type Company} from '../../stores/companyStore'

type Source={companies:Company[];records:Authorization[]}
const button='inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]'
const border='border-slate-200 dark:border-[#26303d]',muted='text-slate-500 dark:text-slate-400'
const field='mt-1 h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] disabled:opacity-60 dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const types=Object.entries(authorizationTypes) as [string,string][]
const stateOptions=[['pending','待授权'],['configured','已配置待验证'],['expired','已过期'],['disabled','已停用']]
const headers=['企业','授权类型','渠道编码','地区','登记状态','当前状态','账号掩码','登录身份','能力范围','最近验证','到期日期','风险备注','创建时间','更新时间','记录ID']
const day=()=>{const d=new Date();return[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')}
const empty=()=>({company_id:'',adapter_type:'tax',adapter_code:'',region:'',auth_status:'pending',account_mask:'',login_identity:'',capability_scope:'',expires_at:'',risk_message:''})

export function AgencyAuthorizationWorkspace(){
  const navigate=useNavigate(),admin=useAuthStore(s=>s.user?.role==='admin'),pending=useRef(false)
  const [query,setQuery]=useState(''),[company,setCompany]=useState(''),[type,setType]=useState(''),[status,setStatus]=useState(''),[detail,setDetail]=useState<Authorization|null>(null),[editor,setEditor]=useState<Authorization|null|undefined>(undefined),[draft,setDraft]=useState(empty),[busy,setBusy]=useState(false),[ack,setAck]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[rules,setRules]=useState(false)
  const source=useScopedCollection<Source>('agency-authorizations',async()=>{
    const companies=await invoke<Company[]>('get_companies')
    const records=validateAgencyAuthorizations(await invoke<Authorization[]>('get_agency_adapter_authorizations',{adapterType:null}),companies)
    return[{companies,records}]
  })
  const data=source.rows[0],today=day(),records=data?.records??[]
  const [page,setPage]=useState(1),[pageSize,setPageSize]=useState(20)
  useEffect(()=>setPage(1),[query,company,type,status])
  const logs=useScopedCollection<any>('agency-authorization-logs',async()=>{
    const values=await invoke<any[]>('get_operation_audit_logs',{companyId:null,moduleName:'接口授权'})
    if(!Array.isArray(values)||values.some(r=>r.module_name!=='接口授权'||![r.id,r.action,r.detail,r.operator,r.created_at].every(v=>typeof v==='string')))throw Error('授权日志回读无效')
    return values
  },rules)
  const visible=records.filter(r=>(!company||r.company_id===company)&&(!type||r.adapter_type===type)&&(!status||(status==='due'?authorizationNeedsReminder(r,today):authorizationState(r,today)===status))&&(!query.trim()||[r.company_name,r.adapter_code,authorizationAccountLabel(r),r.login_identity,r.capability_scope,r.risk_message].join(' ').toLowerCase().includes(query.trim().toLowerCase())))
  const paged=paginateOperationalRows(visible,page,pageSize)
  const refresh=async()=>{setError('');setEditor(undefined);setDetail(null);setUncertain(false);await source.refresh()}
  const edit=(row:Authorization|null)=>{
    if(!admin||busy||!source.ready||row?.auth_status==='authorized')return
    setEditor(row);setDraft(row?{...empty(),...Object.fromEntries(Object.keys(empty()).map(k=>[k,row[k as keyof Authorization]??''])),account_mask:row.account_mask?.includes('*')?row.account_mask:'',expires_at:row.expires_at?.slice(0,10)??''}:empty());setAck(false);setError('');setUncertain(false)
  }
  const enter=(r:Authorization)=>{
    if(!admin||busy||!['tax','bank'].includes(r.adapter_type)||!data?.companies.some(c=>c.id===r.company_id&&c.is_active===1&&!c.is_deleted))return
    useCompanyStore.getState().selectCompany(r.company_id);navigate(r.adapter_type==='tax'?'/settings/tax-adapters':'/settings/bank-adapters')
  }
  const save=async(event:FormEvent)=>{
    event.preventDefault();if(!admin||busy||uncertain||!ack||pending.current||editor===undefined||!data)return
    let input;try{input=authorizationInput(draft,editor)}catch(failure){setError(String(failure));return}
    const stamp=source.captureScope();pending.current=true;setBusy(true);setError('')
    try{
      const actual=await invoke<Authorization>('upsert_adapter_authorization',{input})
      validateAgencyAuthorizations([actual],data.companies)
      if(editor&&actual.id!==editor.id||['company_id','adapter_type','adapter_code','region','auth_status','account_mask','login_identity','capability_scope','last_checked_at','expires_at','risk_message'].some(k=>actual[k as keyof Authorization]!==input[k]))throw Error('授权保存回读不一致，请核对实际记录')
      if(source.isCurrent(stamp)){setEditor(undefined);setNotice('授权登记已保存，外部验证状态未由本次维护授予。');await source.refresh()}
    }catch(failure){if(source.isCurrent(stamp)){setError(String(failure));setUncertain(true)}}finally{pending.current=false;if(source.isCurrent(stamp))setBusy(false)}
  }
  const values=(r:Authorization)=>[r.company_name??r.company_id,authorizationTypes[r.adapter_type],r.adapter_code,r.region??'',r.auth_status,authorizationState(r,today),authorizationAccountLabel(r),r.login_identity??'',r.capability_scope??'',r.last_checked_at??'',r.expires_at??'',r.risk_message??'',r.created_at,r.updated_at,r.id]
  const rowActions=(r:Authorization)=><div className="flex flex-wrap justify-end gap-1"><button type="button" className={button+' w-8 px-0'} title="查看授权登记" aria-label={'查看授权 '+r.id} onClick={()=>setDetail(r)}><Eye className="h-4 w-4"/></button><button type="button" className={button+' w-8 px-0'} title={r.auth_status==='authorized'?'已验证记录只读':'编辑授权登记'} aria-label={'编辑授权 '+r.id} disabled={!admin||busy||r.auth_status==='authorized'||!data?.companies.some(c=>c.id===r.company_id&&c.is_active===1)} onClick={()=>edit(r)}><FilePenLine className="h-4 w-4"/></button></div>
  return <section aria-label="机构授权登记" data-operational-export-root className="min-w-0 rounded-lg border border-slate-200/90 bg-white text-slate-900 dark:border-[#26303d] dark:bg-[#141b23] dark:text-slate-100">
    <header className={'flex min-w-0 flex-wrap items-center justify-between gap-3 border-b p-4 '+border}><h1 className="text-base font-semibold">授权登记与状态</h1><div className="flex flex-wrap gap-2"><button type="button" className={button+' w-8 px-0'} title="刷新实际授权记录" aria-label="刷新授权记录" disabled={busy} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/></button><button type="button" className={button} disabled={!admin||!source.ready||busy} onClick={()=>edit(null)}><Plus className="h-4 w-4"/>新增授权登记</button><button type="button" className={button} onClick={()=>setRules(true)}><ScrollText className="h-4 w-4"/>规则与日志</button></div></header>
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[['登记记录',records.length],['验证有效',records.filter(r=>authorizationState(r,today)==='已验证授权').length],['待授权或验证',records.filter(r=>['待授权','已配置待验证'].includes(authorizationState(r,today))).length],['过期或停用',records.filter(r=>['已过期','已停用'].includes(authorizationState(r,today))).length]].map(([label,value])=><div className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5" key={label}><dt className={'text-xs '+muted}>{label}</dt><dd className="font-semibold tabular-nums">{source.ready?value:'未取数'}</dd></div>)}</dl>
    <div className={'flex min-w-0 flex-wrap items-end gap-3 border-b p-4 text-xs '+border}>
      <label className="min-w-0 flex-1">客户、渠道或能力范围<input aria-label="搜索授权登记" value={query} onChange={e=>setQuery(e.target.value)} className={field}/></label>
      <label className="min-w-0">企业<select aria-label="筛选授权企业" value={company} onChange={e=>setCompany(e.target.value)} className={field+' max-w-52'}><option value="">全部企业</option>{data?.companies.map(c=><option key={c.id} value={c.id}>{c.name}{c.is_active===1?'':'（已停用）'}</option>)}</select></label>
      <label>授权类型<select aria-label="筛选授权类型" value={type} onChange={e=>setType(e.target.value)} className={field}><option value="">全部类型</option>{types.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      <label>当前状态<select aria-label="筛选授权状态" value={status} onChange={e=>setStatus(e.target.value)} className={field}><option value="">全部状态</option><option value="due">30日到期提醒（含已过期）</option>{['待授权','已配置待验证','已验证授权','已过期','已停用'].map(v=><option key={v}>{v}</option>)}</select></label>
      <OperationalExportActions sourceResource="settings" scopeKind="agency" periodLabel="不限账期" title="机构授权登记" exportHeaders={headers} exportRows={visible.map(values)} disabled={!source.ready||busy} onNotice={setNotice}/>
    </div>
    {(source.error||error)&&editor===undefined&&<p role="alert" className="p-4 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{source.error||error}</p>}
    {notice&&<p role="status" className="p-4 text-xs [overflow-wrap:anywhere]">{notice}</p>}
    {source.loading?<p className={'p-6 text-xs '+muted}>正在读取实际授权登记…</p>:source.ready&&!visible.length?<p className={'p-6 text-xs '+muted}>当前范围没有授权登记。</p>:null}
    <div className="hidden min-w-0 lg:block"><table className="w-full table-fixed text-left text-xs"><caption className="sr-only">机构授权登记台账</caption><colgroup>{[22,12,18,22,16,10].map((w,i)=><col key={i} style={{width:w+'%'}}/>)}</colgroup><thead className="bg-slate-50/90 dark:bg-[#18202a]"><tr>{['企业与渠道','授权类型','身份与账号','能力范围','状态与期限','操作'].map(v=><th className="px-4 py-3 font-medium" key={v}>{v}</th>)}</tr></thead><tbody>{paged.rows.map(r=><tr className={'border-b align-top '+border} key={r.id}><td className="px-4 py-3 [overflow-wrap:anywhere]"><strong className="font-medium">{r.company_name??r.company_id}</strong><p className={'mt-1 '+muted}>{r.adapter_code}</p></td><td className="px-4 py-3 [overflow-wrap:anywhere]">{authorizationTypes[r.adapter_type]}<p className={'mt-1 '+muted}>{r.region??'未登记地区'}</p></td><td className="px-4 py-3 [overflow-wrap:anywhere]">{r.login_identity??'未登记身份'}<p className={'mt-1 '+muted}>{authorizationAccountLabel(r)}</p></td><td className="px-4 py-3 [overflow-wrap:anywhere]">{r.capability_scope??'未登记能力范围'}{r.risk_message&&<p className="mt-2 text-red-700 dark:text-red-300">{r.risk_message}</p>}</td><td className="px-4 py-3 [overflow-wrap:anywhere]">{authorizationState(r,today)}<p className={'mt-1 '+muted}>{r.expires_at?'到期 '+r.expires_at:'未登记到期日'}</p></td><td className="px-3 py-3">{rowActions(r)}</td></tr>)}</tbody></table></div>
    <div className="min-w-0 px-4 lg:hidden">{paged.rows.map(r=><article aria-label={'授权登记 '+r.adapter_code} className={'min-w-0 border-b py-4 '+border} key={r.id}><div className="flex flex-wrap justify-between gap-2"><h2 className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{r.company_name??r.company_id}</h2>{rowActions(r)}</div><p className={'mt-2 text-xs [overflow-wrap:anywhere] '+muted}>{authorizationTypes[r.adapter_type]} · {r.adapter_code}</p><dl className="mt-3 grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] gap-2 text-xs">{[['当前状态',authorizationState(r,today)],['账号掩码',authorizationAccountLabel(r)],['能力范围',r.capability_scope??'未登记'],['到期日期',r.expires_at??'未登记'],['风险备注',r.risk_message??'无']].map(([k,v])=><div key={k} className="contents"><dt className={muted}>{k}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{v}</dd></div>)}</dl></article>)}</div>
    <OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={size=>{setPageSize(size);setPage(1)}}/>
    {detail&&<DocumentDialog title="授权登记原定义" onClose={()=>setDetail(null)} width="max-w-3xl"><div className="min-w-0 p-4"><dl className="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] gap-3 text-xs">{headers.map((label,i)=><div className="contents" key={label}><dt className={muted}>{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{values(detail)[i]||'未登记'}</dd></div>)}</dl>{['tax','bank'].includes(detail.adapter_type)&&<button type="button" className={button+' mt-5'} disabled={!admin||!data?.companies.some(c=>c.id===detail.company_id&&c.is_active===1)} onClick={()=>enter(detail)}><ArrowUpRight className="h-4 w-4"/>进入对应企业连接配置</button>}</div></DocumentDialog>}
    {editor!==undefined&&<DocumentDialog title={editor?'编辑授权登记':'新增授权登记'} busy={busy} onClose={()=>setEditor(undefined)} width="max-w-3xl"><form className="min-w-0 p-4" onSubmit={e=>void save(e)}><div className="grid min-w-0 gap-4 text-xs sm:grid-cols-2">
      <label className="min-w-0">企业<select required aria-label="登记企业" disabled={Boolean(editor)||busy} value={draft.company_id} onChange={e=>setDraft(d=>({...d,company_id:e.target.value}))} className={field}><option value="">请选择企业</option>{data?.companies.filter(c=>c.is_active===1&&!c.is_deleted).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>授权类型<select aria-label="登记授权类型" disabled={Boolean(editor)||busy} value={draft.adapter_type} onChange={e=>setDraft(d=>({...d,adapter_type:e.target.value}))} className={field}>{types.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      <label className="min-w-0">渠道编码<input required aria-label="登记渠道编码" maxLength={128} disabled={Boolean(editor)||busy} value={draft.adapter_code} onChange={e=>setDraft(d=>({...d,adapter_code:e.target.value}))} className={field}/></label>
      <label>登记状态<select aria-label="登记状态" disabled={busy} value={draft.auth_status} onChange={e=>setDraft(d=>({...d,auth_status:e.target.value}))} className={field}>{stateOptions.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      {(['region','account_mask','login_identity','capability_scope','expires_at','risk_message'] as const).map((key,i)=><label className="min-w-0" key={key}>{['地区','账号掩码','登录身份','能力范围','到期日期','风险备注'][i]}<input aria-label={['登记地区','登记账号掩码','登记登录身份','登记能力范围','登记到期日期','登记风险备注'][i]} type={key==='expires_at'?'date':'text'} min={key==='expires_at'?'1900-01-01':undefined} maxLength={key==='account_mask'?128:500} disabled={busy} value={draft[key]} onChange={e=>setDraft(d=>({...d,[key]:e.target.value}))} className={field}/></label>)}
    </div><label className="mt-5 flex items-start gap-2 text-xs"><input type="checkbox" checked={ack} disabled={busy||uncertain} onChange={e=>setAck(e.target.checked)}/>确认仅维护本地登记，不代表完成外部授权或连接验证。</label>{error&&<p role="alert" className="mt-4 text-xs text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{error}</p>}<footer className="mt-5 flex flex-wrap justify-end gap-2">{uncertain&&<button type="button" className={button} disabled={busy} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/>核对实际记录</button>}<button type="button" className={button} disabled={busy} onClick={()=>setEditor(undefined)}>取消</button><button type="submit" className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50" disabled={!admin||busy||uncertain||!ack}>{busy?'正在保存…':'保存授权登记'}</button></footer></form></DocumentDialog>}
    {rules&&<DocumentDialog title="授权规则与日志" onClose={()=>setRules(false)} width="max-w-3xl"><div className="min-w-0 p-4 text-xs"><p className="leading-6">仅保存脱敏账号及本地登记。已验证状态和验证时间由受控连接流程写入；配置更改需重新验证。此处不会登录外部系统、发起申报或付款。</p><h2 className="mt-5 font-semibold">实际授权日志</h2>{logs.error&&<p role="alert" className="mt-3 text-red-700 dark:text-red-300">{logs.error}</p>}{logs.loading?<p className={'mt-3 '+muted}>正在读取日志…</p>:!logs.rows.length?<p className={'mt-3 '+muted}>暂无授权日志。</p>:logs.rows.map(r=><article className={'min-w-0 border-b py-3 '+border} key={r.id}><strong>{r.action}</strong><p className={'mt-1 [overflow-wrap:anywhere] '+muted}>{r.operator} · {r.created_at}</p><details className="mt-2"><summary>脱敏变更记录</summary><pre className="mt-2 whitespace-pre-wrap break-all">{authorizationAuditDetail(r.detail)}</pre></details></article>)}</div></DocumentDialog>}
  </section>
}
