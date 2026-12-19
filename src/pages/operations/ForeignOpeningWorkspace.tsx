import { confirmAction } from '../../components/ui/ConfirmDialog'
import { Eye, FilePenLine, Plus, RefreshCw, SlidersHorizontal, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { documentButton as button, documentInput as input, documentCell } from '../../components/operations/DocumentWorkspaceParts'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { foreignOpeningDeletionInput, foreignOpeningDifference, foreignOpeningInput, persistForeignOpeningPreview, readForeignOpeningContext, validateForeignOpeningReceipt } from '../../lib/currencyOpeningWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import type { AccountCode } from '../../stores/accountStore'
import { useCompanyStore } from '../../stores/companyStore'
import type { Currency } from '../../stores/currencyStore'
import { usePeriodStore } from '../../stores/periodStore'

type Line = { id:string;set_id:string;company_id:string;currency_id:string;original_balance:number;base_balance:number }
type Opening = { id:string;company_id:string;period_id:string;account_code:string;base_currency_id:string;base_currency_balance:number;source:string;version:number;created_at:string;updated_at:string;updated_by:string;allocations:Line[] }
type Control = { account:AccountCode;initial_id:string;opening_debit:number;opening_credit:number;updated_at:string;financial_source:string }
type Context = { company_id:string;period_id:string;opening_period_id:string;opening_period_label:string;period_status:string;financial_finalized_at:string|null;base_currency:Currency;currencies:Currency[];controls:Control[];sets:Opening[] }
type Draft = { accountCode:string;baseCurrencyBalance:string;source:string;allocations:{currencyId:string;originalBalance:string;baseBalance:string}[] }
type Log = { id:string;company_id:string;module_name:string;action:string;operator:string;created_at:string;object_ref:string;detail:string|null }
const muted='text-slate-600 dark:text-slate-400', border='border-slate-200 dark:border-[#26303d]', cell=documentCell+' [overflow-wrap:anywhere]', icon=button+' w-8 px-0'
const amount=(value:number|null|undefined,places=2)=>value==null?'待核对':value.toLocaleString('zh-CN',{minimumFractionDigits:places===2?2:0,maximumFractionDigits:places})
const blank:Draft={accountCode:'',baseCurrencyBalance:'',source:'',allocations:[]}

export function ForeignOpeningWorkspace() {
  const companyId=useCompanyStore(state=>state.selectedCompanyId),company=useCompanyStore(state=>state.companies.find(row=>row.id===state.selectedCompanyId))
  const periodId=usePeriodStore(state=>state.currentPeriodId),period=usePeriodStore(state=>state.periods.find(row=>row.company_id===companyId&&row.id===state.currentPeriodId))
  const scope=(companyId||'')+'\0'+(periodId||'')+'\0'+period?.status
  const load=async()=>{
    if(!companyId||!periodId)throw new Error('请选择账套和账期')
    if(isTauri)return readForeignOpeningContext(companyId,periodId,invoke)
    const accounts=await invoke<AccountCode[]>('get_account_codes',{companyId}),currencies=await invoke<Currency[]>('get_currencies',{companyId})
    return readForeignOpeningContext(companyId,periodId,invoke,{storage:localStorage,company,period,accounts,currencies})
  }
  const state=useScopedCollection<Context>(scope,async()=>[await load()],Boolean(companyId&&periodId)),data=state.rows[0]
  const [keyword,setKeyword]=useState(''),[filter,setFilter]=useState('all'),[page,setPage]=useState(1),[size,setSize]=useState(20)
  const [editor,setEditor]=useState<{draft:Draft;original:Opening|null;changed:boolean}|null>(null),[view,setView]=useState<string|null>(null),[removing,setRemoving]=useState<Opening|null>(null),[ack,setAck]=useState(false),[rules,setRules]=useState(false)
  const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('')
  const pending=useRef<object|null>(null)
  useEffect(()=>{setEditor(null);setView(null);setRemoving(null);setRules(false);setBusy(false);setUncertain(false);setNotice('');setError('');setKeyword('');setFilter('all');setPage(1);pending.current=null},[scope])
  const logs=useScopedCollection<Log>(scope+'\0logs',async()=>{
    if(!isTauri)return []
    const rows=await invoke<Log[]>('get_operation_audit_logs',{companyId,moduleName:'外币期初',limit:100})
    if(!Array.isArray(rows)||rows.some(row=>row.company_id!==companyId||row.module_name!=='外币期初'))throw new Error('日志不属于当前账套或模块')
    return rows
  },rules&&Boolean(companyId))
  const opening=data?.opening_period_id===periodId
  const writable=Boolean(state.ready&&opening&&data?.period_status==='open'&&company?.is_active!==0&&!company?.is_deleted&&!busy&&!uncertain)
  const setFor=(code:string)=>data?.sets.find(row=>row.account_code===code)
  const controlFor=(code:string)=>data?.controls.find(row=>row.account.code===code)
  const codes=[...new Set([...(data?.controls.filter(row=>row.account.is_detail===1||setFor(row.account.code)).map(row=>row.account.code)||[]),...(data?.sets.map(row=>row.account_code)||[])])]
  const rows=codes.map(code=>{const control=controlFor(code),set=setFor(code),difference=set?foreignOpeningDifference(set,control):null;return {code,control,set,difference,status:!set?'未分配':difference===null?'待核对':difference!==0?'有差额':data?.financial_finalized_at?'已锁定':'已核对'}})
  const filtered=rows.filter(row=>(filter==='all'||(filter==='pending'?row.status!=='已核对'&&row.status!=='已锁定':row.status===filter))&&[row.code,row.control?.account.name,row.set?.source].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const paged=paginateOperationalRows(filtered,page,size)
  const exportHeaders=['科目编码','科目名称','启用期间','币种','原币净额','本币账面净额','科目本币期初','分配差额','来源','版本','核对状态']
  const exportRows = filtered.flatMap(row=>{
    const common=[row.code,row.control?.account.name||'科目资料缺失',data?.opening_period_label||''],net=row.control?row.control.opening_debit-row.control.opening_credit:null
    if(!row.set)return [[...common,'','','',net??'','','','','未分配']]
    const lines=[{currency_id:row.set.base_currency_id,original_balance:row.set.base_currency_balance,base_balance:row.set.base_currency_balance},...row.set.allocations]
    return lines.map(line=>[...common,data?.currencies.find(currency=>currency.id===line.currency_id)?.code||line.currency_id,line.original_balance,line.base_balance,net??'',row.difference??'',row.set!.source,row.set!.version,row.status])
  })
  const refresh=async()=>{setEditor(null);setRemoving(null);setView(null);setError('');const stamp=state.captureScope();await state.refresh();if(state.isCurrent(stamp))setUncertain(false)}
  const open=(original:Opening|null)=>{if(!writable||original&&data?.financial_finalized_at)return;setError('');setEditor({original:original?structuredClone(original):null,changed:false,draft:original?{accountCode:original.account_code,baseCurrencyBalance:String(original.base_currency_balance),source:original.source,allocations:original.allocations.map(line=>({currencyId:line.currency_id,originalBalance:String(line.original_balance),baseBalance:String(line.base_balance)}))}:structuredClone(blank)})}
  const close=async ()=>{if(!busy&&(!editor?.changed||await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的修改？' })))setEditor(null)}
  const change=(patch:Partial<Draft>)=>setEditor(current=>current?{...current,changed:true,draft:{...current.draft,...patch}}:current)
  const save=async(event:FormEvent)=>{
    event.preventDefault();if(!writable||!data||(!editor&&!removing)||pending.current||removing&&!ack)return
    const stamp=state.captureScope();pending.current=stamp;setBusy(true);setError('')
    try {
      const input=removing?foreignOpeningDeletionInput(removing,data):foreignOpeningInput(editor!.draft,data,editor!.original)
      if(removing){if(isTauri)await invoke('delete_currency_opening',{input});else persistForeignOpeningPreview(localStorage,input,await load(),removing,{remove:true})}
      else {
        const saved=isTauri?await invoke<Opening>('save_currency_opening',{input}):persistForeignOpeningPreview(localStorage,input,await load(),editor!.original)
        validateForeignOpeningReceipt(input,saved,editor!.original)
      }
      if(state.isCurrent(stamp)){setEditor(null);setRemoving(null);setNotice(removing?'外币期初分配已删除。':'外币期初分配已保存；财务期初和正式账簿未改写。');await state.refresh()}
    }catch(failure){if(state.isCurrent(stamp)){setError(String(failure));if((failure as Error).name==='CurrencyReceiptError')setUncertain(true)}}
    finally{if(pending.current===stamp)pending.current=null;if(state.isCurrent(stamp))setBusy(false)}
  }
  const selected=view?setFor(view):undefined,selectedControl=view?controlFor(view):undefined
  const actions=(row:typeof rows[number])=><div className="flex flex-wrap justify-end gap-1">
    <button type="button" className={icon} title="查看期初原定义" aria-label={'查看外币期初 '+row.code} disabled={!row.set} onClick={()=>setView(row.code)}><Eye className="h-4 w-4"/></button>
    <button type="button" className={icon} title={row.set?'编辑外币分配':'登记外币分配'} aria-label={(row.set?'编辑外币期初 ':'登记外币期初 ')+row.code} disabled={!writable||Boolean(row.set&&data?.financial_finalized_at)||row.control?.account.is_enabled!==1} onClick={()=>{if(row.set)open(row.set);else{open(null);setEditor({original:null,changed:false,draft:{...structuredClone(blank),accountCode:row.code}})}}}><FilePenLine className="h-4 w-4"/></button>
    <button type="button" className={icon} title="删除外币分配" aria-label={'删除外币期初 '+row.code} disabled={!writable||!row.set||Boolean(data?.financial_finalized_at)} onClick={()=>{setRemoving(structuredClone(row.set!));setAck(false);setError('')}}><Trash2 className="h-4 w-4"/></button>
  </div>
  return <section data-operational-export-root className="min-h-full min-w-0 bg-white p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className={'flex min-w-0 flex-wrap items-start justify-between gap-3 border-b pb-3 '+border}>
      <div className="min-w-0"><h1 className="text-base font-semibold">外币期初</h1><p className={'mt-1 break-words text-xs '+muted}>{company?.name||'未选择账套'}{data?' · 启用期间 '+data.opening_period_label+' · 本位币 '+data.base_currency.code:''}</p></div>
      <div className="flex min-w-0 flex-wrap gap-2"><OperationalExportActions sourceResource="vouchers" title="外币期初分配" companyName={company?.name} periodLabel={data?.opening_period_label} exportHeaders={exportHeaders} exportRows={exportRows} exportColumnFormats={{'原币净额':'0.######','本币账面净额':'0.00','科目本币期初':'0.00','分配差额':'0.00','版本':'0'}} disabled={!state.ready||!opening} onNotice={setNotice}/><button type="button" className={icon} title="刷新外币期初" aria-label="刷新外币期初" disabled={busy} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/></button><button type="button" className={button} onClick={()=>setRules(true)}><SlidersHorizontal className="h-4 w-4"/>规则与日志</button><Link className={button} to="/settings/initial-balances">财务期初</Link><Link className={button} to="/settings/currencies">币种与汇率</Link><button type="button" className={button+' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'} disabled={!writable||!data?.controls.some(row=>row.account.is_detail===1&&row.account.is_enabled===1&&!setFor(row.account.code))} onClick={()=>open(null)}><Plus className="h-4 w-4"/>登记分配</button></div>
    </header>
    <nav className={'flex flex-wrap gap-2 border-b py-2 '+border}><Link className={button} to="/settings/initial-balances?view=foreign-dimensions">辅助原币期初</Link></nav>
    {notice&&<p role="status" className={'border-b py-3 text-xs [overflow-wrap:anywhere] '+border}>{notice}</p>}
    {uncertain&&<p role="alert" className="py-3 text-sm text-red-700 dark:text-red-300">保存回读异常，当前资料待核对。</p>}
    {state.error&&<p role="alert" className="py-3 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{state.error}</p>}
    {state.loading&&<p role="status" className={'py-6 text-sm '+muted}>读取外币期初…</p>}
    {data&&!opening&&<p role="alert" className="py-6 text-sm">请切换至启用期间 {data.opening_period_label} 查看和维护外币期初。</p>}
    {data&&opening&&<>
      <div className={'flex min-w-0 flex-wrap items-end gap-3 border-b py-3 '+border}><label className="min-w-0 flex-1 text-xs">科目 / 来源<input type="search" aria-label="搜索外币期初" className={input+' mt-1'} value={keyword} onChange={event=>{setKeyword(event.target.value);setPage(1)}}/></label><label className="min-w-0 text-xs">核对状态<select className={input+' mt-1'} value={filter} onChange={event=>{setFilter(event.target.value);setPage(1)}}><option value="all">全部</option><option value="pending">待处理</option><option value="已核对">已核对</option><option value="已锁定">已锁定</option></select></label></div>
      <div className="hidden min-w-0 lg:block"><table className="w-full table-fixed text-left text-xs"><colgroup>{[12,22,15,15,12,10,14].map((width,i)=><col key={i} style={{width:width+'%'}}/>)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['科目编码','科目名称','科目本币期初','本币分配合计','分配差额','状态','操作'].map(label=><th key={label} className={cell+' font-semibold'}>{label}</th>)}</tr></thead><tbody>{paged.rows.map(row=>{const net=row.control?row.control.opening_debit-row.control.opening_credit:null;return <tr key={row.code}><td className={cell+' font-mono'}>{row.code}</td><td className={cell}>{row.control?.account.name||'科目资料缺失'}</td><td className={cell+' font-mono'}>{amount(net)}</td><td className={cell+' font-mono'}>{row.set?amount(net==null?null:net+row.difference):'未分配'}</td><td className={cell+' font-mono'}>{row.set?amount(row.difference):'—'}</td><td className={cell}>{row.status}</td><td className={cell}>{actions(row)}</td></tr>})}</tbody></table></div>
      <div className={'divide-y lg:hidden '+border}>{paged.rows.map(row=><article key={row.code} className="min-w-0 py-3"><div className="flex min-w-0 items-start justify-between gap-2"><div className="min-w-0"><p className="break-all font-mono text-sm">{row.code}</p><p className="mt-1 break-words text-sm">{row.control?.account.name||'科目资料缺失'}</p></div>{actions(row)}</div><dl className="mt-3 grid min-w-0 grid-cols-2 gap-3 text-xs">{[['科目本币期初',row.control?amount(row.control.opening_debit-row.control.opening_credit):'待核对'],['分配差额',row.set?amount(row.difference):'未分配'],['状态',row.status]].map(([label,value])=><div className="min-w-0" key={label}><dt className={muted}>{label}</dt><dd className="mt-1 [overflow-wrap:anywhere]">{value}</dd></div>)}</dl></article>)}</div>
      {!filtered.length&&<p className={'py-6 text-sm '+muted}>{keyword?'无匹配科目。':'暂无财务期初控制资料。'} {!keyword&&<Link to="/settings/initial-balances" className="text-[#145369] underline dark:text-[#67c6df]">登记财务期初</Link>}</p>}
      <OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={value=>{setSize(value);setPage(1)}}/>
    </>}
    {view&&selected&&<DocumentDialog title="外币期初原定义" onClose={()=>setView(null)} width="max-w-4xl"><div className="p-4 text-sm"><h3 className="break-words font-semibold">{selected.account_code} · {selectedControl?.account.name||'科目资料缺失'}</h3><dl className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">{[['启用期间',data!.opening_period_label],['本位币部分净额',amount(selected.base_currency_balance)],['科目本币期初',selectedControl?amount(selectedControl.opening_debit-selectedControl.opening_credit):'待核对'],['分配差额',amount(foreignOpeningDifference(selected,selectedControl))],['来源',selected.source],['版本',String(selected.version)],['登记人',selected.updated_by],['更新时间',selected.updated_at]].map(([label,value])=><div className="min-w-0" key={label}><dt className={'text-xs '+muted}>{label}</dt><dd className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</dd></div>)}</dl><h3 className="mt-5 text-sm font-semibold">外币组成</h3>{selected.allocations.length?<div className={'mt-2 divide-y '+border}>{selected.allocations.map(line=><dl key={line.id} className="grid min-w-0 gap-3 py-3 text-xs sm:grid-cols-3"><div className="min-w-0"><dt className={muted}>币种</dt><dd className="mt-1 [overflow-wrap:anywhere]">{data!.currencies.find(currency=>currency.id===line.currency_id)?.code||line.currency_id}</dd></div><div><dt className={muted}>原币净额</dt><dd className="mt-1 break-all font-mono">{amount(line.original_balance,6)}</dd></div><div><dt className={muted}>本币账面净额</dt><dd className="mt-1 break-all font-mono">{amount(line.base_balance)}</dd></div></dl>)}</div>:<p className={'mt-2 text-xs '+muted}>已明确登记为仅本位币组成。</p>}</div></DocumentDialog>}
    {(editor||removing)&&data&&<DocumentDialog title={removing?'删除外币期初':editor?.original?'编辑外币期初':'登记外币期初'} onClose={removing?()=>{if(!busy)setRemoving(null)}:close} busy={busy} width="max-w-4xl"><form className="p-4" onSubmit={event=>void save(event)}>
      {removing?<><p className="break-words text-sm">{removing.account_code} · {controlFor(removing.account_code)?.account.name} · {removing.source}</p><label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" checked={ack} onChange={event=>setAck(event.target.checked)} className="mt-1"/>确认删除该科目的外币期初分配</label></>:editor&&<fieldset disabled={busy} className="min-w-0"><div className="grid min-w-0 gap-3 sm:grid-cols-2"><div className="min-w-0 text-xs">会计科目{editor.original?<p className="mt-2 [overflow-wrap:anywhere]">{editor.original.account_code} · {controlFor(editor.original.account_code)?.account.name}</p>:<VoucherAccountCombobox compact value={editor.draft.accountCode} options={data.controls.filter(row=>row.account.is_detail===1&&row.account.is_enabled===1&&!setFor(row.account.code)).map(row=>row.account)} label="外币期初会计科目" onChange={code=>change({accountCode:code})}/>}</div><div className="text-xs"><p className={muted}>科目本币期初</p><p className="mt-2 font-mono">{editor.draft.accountCode&&controlFor(editor.draft.accountCode)?amount(controlFor(editor.draft.accountCode)!.opening_debit-controlFor(editor.draft.accountCode)!.opening_credit):'未选择科目'}</p></div><label className="min-w-0 text-xs">本位币部分净额<input required aria-label="本位币部分净额" className={input+' mt-1'} type="number" step="0.01" value={editor.draft.baseCurrencyBalance} onChange={event=>change({baseCurrencyBalance:event.target.value})}/></label><label className="min-w-0 text-xs">期初来源<input required aria-label="期初来源" maxLength={200} className={input+' mt-1'} value={editor.draft.source} onChange={event=>change({source:event.target.value})}/></label></div><div className={'mt-4 flex flex-wrap items-center justify-between gap-2 border-b pb-2 '+border}><h3 className="text-sm font-semibold">外币组成</h3><button type="button" className={button} disabled={!data.currencies.some(row=>row.is_base===0&&!editor.draft.allocations.some(line=>line.currencyId===row.id))} onClick={()=>change({allocations:[...editor.draft.allocations,{currencyId:'',originalBalance:'',baseBalance:''}]})}><Plus className="h-4 w-4"/>增加币种行</button></div><div className={'divide-y '+border}>{editor.draft.allocations.map((line,index)=><div key={index} className="grid min-w-0 gap-3 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_2rem]"><label className="min-w-0 text-xs">币种<select required aria-label={'第'+(index+1)+'行币种'} className={input+' mt-1'} value={line.currencyId} onChange={event=>change({allocations:editor.draft.allocations.map((row,i)=>i===index?{...row,currencyId:event.target.value}:row)})}><option value="">请选择外币</option>{data.currencies.filter(row=>row.is_base===0&&(row.id===line.currencyId||!editor.draft.allocations.some(item=>item.currencyId===row.id))).map(row=><option key={row.id} value={row.id}>{row.code} · {row.name}</option>)}</select></label><label className="min-w-0 text-xs">原币净额（借正贷负）<input required aria-label={'第'+(index+1)+'行原币净额'} type="number" step="0.000001" className={input+' mt-1'} value={line.originalBalance} onChange={event=>change({allocations:editor.draft.allocations.map((row,i)=>i===index?{...row,originalBalance:event.target.value}:row)})}/></label><label className="min-w-0 text-xs">本币账面净额（借正贷负）<input required aria-label={'第'+(index+1)+'行本币账面净额'} type="number" step="0.01" className={input+' mt-1'} value={line.baseBalance} onChange={event=>change({allocations:editor.draft.allocations.map((row,i)=>i===index?{...row,baseBalance:event.target.value}:row)})}/></label><button type="button" className={icon+' sm:mt-5'} title="移除币种行" aria-label={'移除第'+(index+1)+'行币种'} onClick={()=>change({allocations:editor.draft.allocations.filter((_,i)=>i!==index)})}><Trash2 className="h-4 w-4"/></button></div>)}</div></fieldset>}
      {error&&<p role="alert" className="mt-3 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{error}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">{uncertain&&<button type="button" className={button} onClick={()=>void refresh()}>核对实际资料</button>}<button type="button" className={button} disabled={busy} onClick={removing?()=>setRemoving(null):close}>取消</button><button type="submit" className={button+' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'} disabled={!writable||Boolean(removing&&!ack)}>{busy?'保存中':removing?'确认删除':'保存分配'}</button></div>
    </form></DocumentDialog>}
    {rules&&<DocumentDialog title="规则与日志" onClose={()=>setRules(false)} width="max-w-4xl"><div className="p-4"><h3 className="text-sm font-semibold">期初核对</h3><ul className={'mt-2 list-disc space-y-2 pl-5 text-xs '+muted}><li>原币与原账簿本币账面额独立登记，不以当前默认或期末汇率反推。</li><li>本位币部分与各外币本币账面额的净额合计须等于科目财务期初。不同币种原币不合计。</li><li>财务期初确认锁定已登记分配；未登记的旧资料仅在开放启用期间一次性补录，不改写正式账簿。</li></ul><h3 className="mt-5 text-sm font-semibold">操作日志</h3>{logs.error?<p role="alert" className="mt-3 text-xs text-red-700 dark:text-red-300">{logs.error}</p>:logs.loading?<p className="mt-3 text-xs">读取日志…</p>:!logs.rows.length?<p className={'mt-3 text-xs '+muted}>暂无操作记录。</p>:<ol className={'mt-2 divide-y '+border}>{logs.rows.map(row=><li key={row.id} className="min-w-0 py-3 text-xs"><div className="flex flex-wrap justify-between gap-2"><strong>{row.action}</strong><span className={muted}>{row.operator} · {row.created_at}</span></div><p className="mt-1 break-all">{row.object_ref}</p><details className="mt-2"><summary className="cursor-pointer">控制余额与原定义</summary><pre className="mt-2 whitespace-pre-wrap break-all">{row.detail||'未记录'}</pre></details></li>)}</ol>}</div></DocumentDialog>}
  </section>
}
