import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { Check, ClipboardCheck, Eye, Plus, RefreshCw, RotateCcw } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { canReopenPeriod, validatePeriodCollection, validatePeriodCreation } from '../../lib/periodSettingsWorkflow.js'
import { validateEndPeriod } from '../../lib/periodEndWorkflow.js'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore, type AccountingPeriod } from '../../stores/periodStore'

const button='inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium hover:border-slate-400 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
const inputClass='h-9 w-full min-w-0 rounded-md border border-slate-300 bg-transparent px-2.5 text-sm dark:border-[#2e3a4a]'
const cell='break-words border-b border-slate-200 px-2.5 py-2.5 align-top dark:border-[#26303d]'
const muted='text-slate-500 dark:text-slate-400'
const label=(row:AccountingPeriod)=>validateEndPeriod(row,row.company_id)

export function PeriodManagementWorkspace(){
  const navigate=useNavigate()
  const selectedCompanyId=useCompanyStore(state=>state.selectedCompanyId)
  const companyId=selectedCompanyId||(isTauri?null:'browser-preview-company')
  const company=useCompanyStore(state=>state.companies.find(row=>row.id===companyId))
  const currentPeriodId=usePeriodStore(state=>state.currentPeriodId)
  const collection=useScopedCollection<AccountingPeriod>(companyId||'',async()=>validatePeriodCollection(await invoke<AccountingPeriod[]>('get_accounting_periods',{companyId}),companyId),Boolean(companyId))
  const {rows,ready}=collection
  const [scope,setScope]=useState('all');const [keyword,setKeyword]=useState('');const [page,setPage]=useState(1);const [pageSize,setPageSize]=useState(20)
  const [viewId,setViewId]=useState('');const [creating,setCreating]=useState(false);const [reopenId,setReopenId]=useState('')
  const [year,setYear]=useState(2026);const [month,setMonth]=useState(1);const [selectAfterCreate,setSelectAfterCreate]=useState(false)
  const [acknowledged,setAcknowledged]=useState(false);const [busy,setBusy]=useState(false);const [notice,setNotice]=useState('');const [failure,setFailure]=useState<string|null>(null)
  useEffect(()=>{setScope('all');setKeyword('');setPage(1);setViewId('');setCreating(false);setReopenId('');setBusy(false);setNotice('');setFailure(null);setAcknowledged(false)},[companyId])
  useEffect(()=>setPage(1),[keyword,scope])
  const selected=rows.find(row=>row.id===viewId);const reopening=rows.find(row=>row.id===reopenId)
  const filtered=rows.filter(row=>(scope==='all'||(scope==='current'?row.id===currentPeriodId:row.status===scope))&&[label(row),row.closed_by,row.status==='closed'?'已结账':'开放中'].join(' ').includes(keyword.trim()))
  const pagination=paginateOperationalRows(filtered,page,pageSize)
  const active=rows.find(row=>row.id===currentPeriodId)
  const choose=(row:AccountingPeriod)=>{
    if(!ready||busy)return
    usePeriodStore.setState({periods:rows})
    usePeriodStore.getState().setCurrentPeriod(row.id)
  }
  const refresh=()=>{setViewId('');setReopenId('');setNotice('');void collection.refresh()}
  const openCreate=()=>{
    const latest=rows[0];const nextYear=latest?latest.period_year+(latest.period_month===12?1:0):new Date().getFullYear();const nextMonth=latest?latest.period_month%12+1:new Date().getMonth()+1
    setYear(nextYear);setMonth(nextMonth);setSelectAfterCreate(false);setFailure(null);setCreating(true)
  }
  const updateGlobal=(row:AccountingPeriod)=>{
    usePeriodStore.setState(state=>({periods:[row,...state.periods.filter(item=>item.company_id===companyId&&item.id!==row.id)],dataVersion:state.dataVersion+1}))
  }
  const create=async(event:FormEvent)=>{
    event.preventDefault();if(!companyId||!ready||busy)return
    const stamp=collection.captureScope();const currentAtStart=usePeriodStore.getState().currentPeriodId
    setBusy(true);setFailure(null)
    try{
      const input=validatePeriodCreation({year,month},rows,companyId)
      const result=await invoke<AccountingPeriod>('create_accounting_period',{input})
      validateEndPeriod(result,companyId)
      if(result.period_year!==year||result.period_month!==month||result.status!=='open')throw new Error('新增账期响应的年月或状态无效')
      if(collection.isCurrent(stamp)){
        updateGlobal(result)
        if(selectAfterCreate&&usePeriodStore.getState().currentPeriodId===currentAtStart)usePeriodStore.getState().setCurrentPeriod(result.id)
        setCreating(false);setNotice(label(result)+' 已创建。');await collection.refresh()
      }
    }catch(error){if(collection.isCurrent(stamp))setFailure(documentErrorMessage(error))}
    finally{if(collection.isCurrent(stamp))setBusy(false)}
  }
  const reopen=async(event:FormEvent)=>{
    event.preventDefault();if(!companyId||!ready||busy||!acknowledged||!reopening||!canReopenPeriod(reopening,rows))return
    const stamp=collection.captureScope();const id=reopening.id;setBusy(true);setFailure(null)
    try{
      const result=await invoke<AccountingPeriod>('reopen_period',{periodId:id})
      validateEndPeriod(result,companyId)
      if(result.id!==id||result.status!=='open')throw new Error('反结账响应状态或归属无效')
      if(collection.isCurrent(stamp)){updateGlobal(result);setReopenId('');setNotice(label(result)+' 已恢复开放，须重新核验后才能再次结账。');await collection.refresh()}
    }catch(error){if(collection.isCurrent(stamp))setFailure(documentErrorMessage(error))}
    finally{if(collection.isCurrent(stamp))setBusy(false)}
  }
  const actions=(row:AccountingPeriod)=><div className="flex flex-wrap justify-end gap-2">
    <button type="button" title="只读查看账期记录" aria-label={'查看账期 '+label(row)} className={button+' w-8 px-0'} disabled={busy} onClick={()=>setViewId(row.id)}><Eye className="h-3.5 w-3.5"/></button>
    <button type="button" title={row.id===currentPeriodId?'当前已选账期':'切换至此账期；已结账月份仅供只读查询'} aria-label={'切换账期 '+label(row)} className={button+' w-8 px-0'} disabled={busy||row.id===currentPeriodId} onClick={()=>choose(row)}><Check className="h-3.5 w-3.5"/></button>
    {row.status==='open'?<button type="button" title="进入完整结账预检" aria-label={'结账检查 '+label(row)} className={button+' w-8 px-0'} disabled={busy} onClick={()=>{choose(row);navigate('/period-closing')}}><ClipboardCheck className="h-3.5 w-3.5"/></button>:<button type="button" title={canReopenPeriod(row,rows)?'反结账须人工确认并写入高风险审计':'须先反结账后续已结账月份'} aria-label={'反结账 '+label(row)} className={button+' w-8 px-0'} disabled={busy||!canReopenPeriod(row,rows)} onClick={()=>{setReopenId(row.id);setAcknowledged(false);setFailure(null)}}><RotateCcw className="h-3.5 w-3.5"/></button>}
  </div>
  return <main data-operational-export-root className="@container min-h-full min-w-0 bg-white text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">结账管理</h1><p className={'mt-1 break-words text-xs '+muted}>{company?.name||'未选择账套'} · {active?label(active)+(active.status==='closed'?' · 已结账，只读':''):'未选择账期'}</p></div><div className="flex max-w-full flex-wrap gap-2"><WorkspaceRulesButton><p className={'mt-2 max-w-[75ch] leading-6 '+muted}>结账统一进入期末预检，强制验证结转规则、草稿凭证、试算平衡和账表勾稽。本页不直接跳过检查锁定账期。反结账按已结账月份逆序执行；桌面端写入高风险审计记录，并非提交审批申请。已结账月份可以直接选择进行只读查询，无须为查账而反结账。浏览器只修改本机预览期间，不代表数据库或税局状态。</p><Link to="/period-closing" className="mt-2 inline-block text-[#145369] underline dark:text-[#67c6df]">期末结账检查</Link><Link to="/settings/audit-log" className="ml-4 inline-block text-[#145369] underline dark:text-[#67c6df]">系统操作日志</Link></WorkspaceRulesButton><button type="button" aria-label="刷新账期清单" title="重新读取当前账套账期" className={button+' w-8 px-0'} disabled={busy} onClick={refresh}><RefreshCw className="h-3.5 w-3.5"/></button><OperationalExportActions sourceResource="ledger" title="会计期间登记" companyName={company?.name} exportHeaders={['年度','月份','账期','起始日期','截止日期','状态','当前选取','关账人记录','关账时间记录']} exportRows={filtered.map(row=>[row.period_year,row.period_month,label(row),row.start_date,row.end_date,row.status==='closed'?'已结账':'开放中',row.id===currentPeriodId?'是':'否',row.closed_by||'未记录',row.closed_at||'未记录'])} exportColumnFormats={{'年度':'0','月份':'0'}} disabled={!ready||busy}/><button type="button" className={button+' border-transparent bg-[#145369] text-white hover:bg-[#0f4052]'} disabled={!ready||busy} onClick={openCreate}><Plus className="h-3.5 w-3.5"/>新增账期</button></div></header>
    {notice&&<p role="status" className="border-b border-slate-200 p-3 text-sm dark:border-[#26303d]">{notice}</p>}
    {collection.error&&<p role="alert" className="break-words p-3 text-sm text-red-700 dark:text-red-300">{documentErrorMessage(collection.error)}</p>}
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[['全部账期',ready?rows.length+' 期':'—'],['开放中',ready?rows.filter(row=>row.status==='open').length+' 期':'—'],['已结账',ready?rows.filter(row=>row.status==='closed').length+' 期':'—'],['当前选取',ready?(active?label(active):'未选择'):'—']].map(([name,value])=><div key={name} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className={'text-xs '+muted}>{name}</dt><dd className="break-words font-semibold tabular-nums">{value}</dd></div>)}</dl>
    <nav aria-label="会计期间状态" className="flex flex-wrap border-b border-slate-200 px-3 dark:border-[#26303d]">{[['all','全部账期'],['open','开放中'],['closed','已结账'],['current','当前选取']].map(([value,name])=><button key={value} type="button" aria-pressed={scope===value} onClick={()=>setScope(value)} className={'h-10 border-b-2 px-3 text-xs font-medium '+(scope===value?'border-[#145369] text-[#145369] dark:border-[#67c6df] dark:text-[#67c6df]':'border-transparent')}>{name}</button>)}</nav>
    {!companyId?<p className="p-6 text-sm">请选择账套。</p>:collection.loading?<p className="p-6 text-sm">正在读取会计期间...</p>:null}
    {ready&&<><div className="border-b border-slate-200 p-3 dark:border-[#26303d]"><input aria-label="搜索会计期间" placeholder="账期、状态或原关账人" className={inputClass+' max-w-xl'} value={keyword} onChange={event=>setKeyword(event.target.value)}/></div>
      {filtered.length?<><table aria-label="会计期间清单" className="hidden w-full table-fixed text-left text-xs @[58rem]:table"><colgroup>{['16%','20%','14%','20%','14%','16%'].map((width,index)=><col key={index} style={{width}}/>)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['账期','起止日期','状态','关账时间记录','原关账人','操作'].map(name=><th key={name} scope="col" className={cell}>{name}</th>)}</tr></thead><tbody>{pagination.rows.map(row=><tr key={row.id}><td className={cell+' tabular-nums'}>{label(row)}{row.id===currentPeriodId&&<p className={'mt-1 '+muted}>当前选取</p>}</td><td className={cell+' tabular-nums'}><p>{row.start_date}</p><p className={'mt-1 '+muted}>至 {row.end_date}</p></td><td className={cell}>{row.status==='closed'?'已结账':'开放中'}</td><td className={cell+' tabular-nums'}>{row.closed_at||'未记录'}</td><td className={cell}>{row.closed_by||'未记录'}</td><td className={cell}>{actions(row)}</td></tr>)}</tbody></table>
      <div className="divide-y divide-slate-200 @[58rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row=><article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="font-semibold tabular-nums">{label(row)}{row.id===currentPeriodId?' · 当前选取':''}</h2><span>{row.status==='closed'?'已结账':'开放中'}</span></div><p className={'mt-2 tabular-nums '+muted}>{row.start_date} 至 {row.end_date}</p><dl className="mt-3 grid grid-cols-2 gap-3">{[['原关账人',row.closed_by||'未记录'],['关账时间',row.closed_at||'未记录']].map(([name,value])=><div key={name} className="min-w-0"><dt className={muted}>{name}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl><div className="mt-3">{actions(row)}</div></article>)}</div></>:<p className="p-6 text-sm">当前筛选没有会计期间。</p>}
      <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={setPageSize}/>
    </>}
    {selected&&ready&&<DocumentDialog title={label(selected)+' · 账期记录'} label="会计期间详情" width="max-w-2xl" onClose={()=>setViewId('')}><dl className="grid grid-cols-2 gap-5 p-4 text-sm">{[['账期',label(selected)],['状态',selected.status==='closed'?'已结账':'开放中'],['起始日期',selected.start_date],['截止日期',selected.end_date],['关账人记录',selected.closed_by||'未记录'],['关账时间记录',selected.closed_at||'未记录'],['期初确认人',selected.initial_balances_finalized_by||'未记录'],['期初确认时间',selected.initial_balances_finalized_at||'未记录']].map(([name,value])=><div key={name} className="min-w-0"><dt className={'text-xs '+muted}>{name}</dt><dd className="mt-1 break-words tabular-nums">{value}</dd></div>)}</dl></DocumentDialog>}
    {creating&&<DocumentDialog title="新增会计期间" label="新增账期" width="max-w-xl" busy={busy} onClose={()=>setCreating(false)}><form onSubmit={create}>{failure&&<p role="alert" className="break-words p-3 text-sm text-red-700 dark:text-red-300">{failure}</p>}<fieldset disabled={busy} className="grid min-w-0 grid-cols-2 gap-4 p-4"><label className="min-w-0 text-xs">账期年份<input aria-label="账期年份" required type="number" min="1" max="9999" step="1" value={year} onChange={event=>setYear(Number(event.target.value))} className={inputClass+' mt-1'}/></label><label className="min-w-0 text-xs">账期月份<select aria-label="账期月份" value={month} onChange={event=>setMonth(Number(event.target.value))} className={inputClass+' mt-1'}>{Array.from({length:12},(_,index)=><option key={index} value={index+1}>{index+1}月</option>)}</select></label><label className="col-span-2 flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 shrink-0" checked={selectAfterCreate} onChange={event=>setSelectAfterCreate(event.target.checked)}/>创建后切换到此账期</label></fieldset><footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-4 dark:border-[#26303d]"><button type="button" className={button} disabled={busy} onClick={()=>setCreating(false)}>取消</button><button type="submit" className={button+' border-transparent bg-[#145369] text-white hover:bg-[#0f4052]'} disabled={!ready||busy}><Plus className="h-3.5 w-3.5"/>{busy?'保存中...':'创建账期'}</button></footer></form></DocumentDialog>}
    {reopening&&ready&&<DocumentDialog title={label(reopening)+' · 反结账'} label="反结账确认" width="max-w-2xl" busy={busy} onClose={()=>setReopenId('')}><form onSubmit={reopen}>{failure&&<p role="alert" className="break-words p-3 text-sm text-red-700 dark:text-red-300">{failure}</p>}<fieldset disabled={busy} className="min-w-0 space-y-4 p-4 text-sm"><p>{company?.name} · {label(reopening)}</p><p>原关账人：{reopening.closed_by||'未记录'}。恢复开放后，凭证和报表可能再次变更，必须重新执行结账检查。此操作直接反结账，不是申请审批。</p><label className="flex items-start gap-2"><input type="checkbox" className="mt-1 shrink-0" checked={acknowledged} onChange={event=>setAcknowledged(event.target.checked)}/>确认恢复此账期，并重新核验凭证、结转和账表</label></fieldset><footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-4 dark:border-[#26303d]"><button type="button" className={button} disabled={busy} onClick={()=>setReopenId('')}>取消</button><button type="submit" className={button+' border-transparent bg-[#145369] text-white hover:bg-[#0f4052]'} disabled={!acknowledged||busy||!canReopenPeriod(reopening,rows)}><RotateCcw className="h-3.5 w-3.5"/>{busy?'恢复中...':'确认反结账'}</button></footer></form></DocumentDialog>}
  </main>
}
