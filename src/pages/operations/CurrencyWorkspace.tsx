import { confirmAction } from '../../components/ui/ConfirmDialog'
import { Calculator, Eye, FilePenLine, Plus, RefreshCw, Search, SlidersHorizontal, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { documentButton as button, documentInput as input, documentCell as baseCell } from '../../components/operations/DocumentWorkspaceParts'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { closingRateInput, currencySettingsInput, persistClosingRatePreview, persistCurrencyDefinitionPreview, readClosingRates, readCurrencySettings, validateClosingReceipt, validateCurrencyReceipt } from '../../lib/currencySettingsWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import type { Currency } from '../../stores/currencyStore'
import { usePeriodStore } from '../../stores/periodStore'
import { CurrencyValuationWorkspace } from './CurrencyValuationWorkspace'
import { CurrencyAttributionWorkspace } from './CurrencyAttributionWorkspace'
import { CurrencyRevaluationWorkspace } from './CurrencyRevaluationWorkspace'

type References = { voucher_entries:number; template_entries:number; closing_rates:number; opening_allocations:number; external_rows:number }
type Usage = { currency_id:string; references:References|null; error:string|null }
type Bundle = { currencies:Currency[]; usage:Usage[] }
type Rate = { id:string; company_id:string; period_id:string; currency_id:string; exchange_rate:number; rate_date:string; source:string; version:number; created_at:string; updated_at:string; updated_by:string }
type Draft = { code:string; name:string; rate:string; isBase:boolean; currencyId:string; rateDate:string; source:string }
type Editor = { kind:'currency'|'rate'; currency:Currency|null; original:Currency|Rate|null; draft:Draft; changed:boolean }
type Selection = { kind:'currency'|'rate'; currency:Currency; rate?:Rate }
type Log = { id:string; company_id:string; module_name:string; action:string; object_ref:string; operator:string; created_at:string; detail:string|null }
const empty:Bundle={currencies:[],usage:[]}, cell=baseCell+' [overflow-wrap:anywhere]', muted='text-slate-600 dark:text-slate-400', border='border-slate-200 dark:border-[#26303d]'
const viewTabBase = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border px-2.5 text-xs font-medium'
const activeViewTab = viewTabBase + ' border-[#145369] bg-[#e9f3f6] text-[#145369] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]'
const inactiveViewTab = viewTabBase + ' border-slate-300 text-slate-700 hover:border-slate-400 dark:border-[#2e3a4a] dark:text-slate-300 dark:hover:border-slate-500'
const icon=button+' w-8 px-0', formatRate=(value:number)=>value.toLocaleString('zh-CN',{maximumFractionDigits:8,useGrouping:false})
const total=(usage?:Usage)=>usage?.references?Object.values(usage.references).reduce((a,b)=>a+b,0):null
const time=(value:string)=>{const date=new Date(value);return Number.isNaN(date.getTime())?value||'未记录':date.toLocaleString('zh-CN',{hour12:false})}

function CurrencyCatalogWorkspace() {
  const [params,setParams]=useSearchParams(), closing=params.get('view')==='closing'
  const companyId=useCompanyStore(state=>state.selectedCompanyId), company=useCompanyStore(state=>state.companies.find(row=>row.id===state.selectedCompanyId))
  const periodId=usePeriodStore(state=>state.currentPeriodId), period=usePeriodStore(state=>state.periods.find(row=>row.id===state.currentPeriodId&&row.company_id===companyId))
  const actor=useAuthStore(state=>state.user?.realName||state.user?.username||'本机预览')
  const scope=(companyId||'')+'\0'+(periodId||'')+'\0'+closing, options={storage:isTauri?undefined:localStorage}
  const state=useScopedCollection<Bundle>(scope,async()=>[await readCurrencySettings(companyId,invoke,options)],Boolean(companyId)), bundle=state.rows[0]||empty
  const quotes=useScopedCollection<Rate>(scope,()=>readClosingRates(companyId,period,invoke,{...options,currencies:bundle.currencies}),closing&&state.ready&&Boolean(period))
  const [keyword,setKeyword]=useState(''),[filter,setFilter]=useState('all'),[page,setPage]=useState(1),[size,setSize]=useState(20)
  const [editor,setEditor]=useState<Editor|null>(null),[view,setView]=useState<Selection|null>(null),[removing,setRemoving]=useState<Selection|null>(null),[ack,setAck]=useState(false)
  const [saving,setSaving]=useState(false),[uncertain,setUncertain]=useState(false),[formError,setFormError]=useState(''),[notice,setNotice]=useState<string|null>(null),[rules,setRules]=useState(false),[calculating,setCalculating]=useState(false)
  const logs=useScopedCollection<Log>(scope+'\0rules',async()=>{
    if(!isTauri)return []
    const rows=await invoke<Log[]>('get_operation_audit_logs',{companyId,moduleName:'币种汇率',limit:100})
    if(!Array.isArray(rows)||rows.some(row=>row.company_id!==companyId||row.module_name!=='币种汇率'))throw new Error('日志不属于当前账套或模块')
    return rows
  },rules&&Boolean(companyId))
  useEffect(()=>{setEditor(null);setView(null);setRemoving(null);setSaving(false);setUncertain(false);setRules(false);setFormError('');setNotice(null);setKeyword('');setFilter('all');setPage(1);setCalculating(false)},[scope])
  const usage=(currency:Currency)=>bundle.usage.find(row=>row.currency_id===currency.id)
  const quote=(currency:Currency)=>quotes.rows.find(row=>row.currency_id===currency.id)
  const ready=state.ready&&(!closing||quotes.ready), writable=ready&&!saving&&!uncertain&&Boolean(company)&&company?.is_active!==0&&!company?.is_deleted&&(!closing||period?.status==='open')
  const term=keyword.trim().toLowerCase()
  const filtered=bundle.currencies.filter(row=>(!closing||row.is_base===0)&&(!term||[row.code,row.name,quote(row)?.source].join(' ').toLowerCase().includes(term))&&(filter==='all'||(closing?(filter==='registered'?Boolean(quote(row)):!quote(row)):(filter==='base'?row.is_base===1:row.is_base===0))))
  const paged=paginateOperationalRows(filtered,page,size)
  const headers=closing?['币种编码','币种名称','适用期末','期末汇率','汇率来源日期','汇率来源','版本','登记人','更新时间']:['币种编码','币种名称','核算类型','默认交易汇率','引用核对']
  const exportRows = filtered.map(row=>{const rate=quote(row);return closing?[row.code,row.name,period?.end_date||'',rate?.exchange_rate??'',rate?.rate_date||'',rate?.source||'',rate?.version??'',rate?.updated_by||'',rate?.updated_at||'']:[row.code,row.name,row.is_base===1?'本位币':'外币',row.exchange_rate,total(usage(row))??'待核对']})
  const refresh=async()=>{const stamp=state.captureScope();setEditor(null);setRemoving(null);setView(null);setFormError('');await state.refresh();if(state.isCurrent(stamp)){if(closing)await quotes.refresh();setUncertain(false)}}
  const openCurrency=(row:Currency|null)=>{if(!writable)return;setFormError('');setEditor({kind:'currency',currency:row,original:row?structuredClone(row):null,changed:false,draft:{code:row?.code||(bundle.currencies.length?'':'CNY'),name:row?.name||(bundle.currencies.length?'':'人民币'),rate:String(row?.exchange_rate??1),isBase:row?row.is_base===1:!bundle.currencies.length,currencyId:'',rateDate:'',source:''}})}
  const openRate=(row:Currency)=>{if(!writable)return;const original=quote(row);setFormError('');setEditor({kind:'rate',currency:structuredClone(row),original:original?structuredClone(original):null,changed:false,draft:{code:'',name:'',isBase:false,currencyId:row.id,rate:original?String(original.exchange_rate):'',rateDate:original?.rate_date||period?.end_date||'',source:original?.source||''}})}
  const change=(key:keyof Draft,value:string|boolean)=>setEditor(current=>current?{...current,changed:true,draft:{...current.draft,[key]:value}}:current)
  const closeEditor=async ()=>{if(!saving&&(!editor?.changed||await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的修改？' })))setEditor(null)}
  const beginRemove=(row:Selection)=>{if(!writable)return;setRemoving(structuredClone(row));setAck(false);setFormError('')}
  const apply=async(event?:FormEvent)=>{
    event?.preventDefault();if(!writable||!companyId||!editor&&!removing||removing&&!ack)return
    const stamp=state.captureScope();setSaving(true);setFormError('')
    try {
      if(editor?.kind==='currency') {
        const original=editor.original as Currency|null, input=currencySettingsInput(editor.draft,companyId,bundle.currencies,original)
        const saved=isTauri?await invoke<Currency>(original?'update_currency':'create_currency',{input:{...input,...(original?{id:original.id}:{})}}):persistCurrencyDefinitionPreview(localStorage,input,original)
        validateCurrencyReceipt({...input,...(original?{id:original.id}:{})},saved)
      } else if(editor?.kind==='rate') {
        const original=editor.original as Rate|null, input=closingRateInput(editor.draft,companyId,period,bundle.currencies,original)
        const saved=isTauri?await invoke<Rate>('save_currency_closing_rate',{input}):persistClosingRatePreview(localStorage,input,original,{period,actor})
        validateClosingReceipt(input,saved,original)
      } else if(removing?.kind==='currency') {
        if(isTauri)await invoke('delete_currency',{id:removing.currency.id,companyId,expectedCurrency:removing.currency})
        else persistCurrencyDefinitionPreview(localStorage,removing.currency,removing.currency,{remove:true})
      } else if(removing?.rate) {
        if(isTauri)await invoke('delete_currency_closing_rate',{companyId,expectedRate:removing.rate,expectedCurrency:removing.currency,expectedBaseCurrency:bundle.currencies.find(row=>row.is_base===1)})
        else {const input=closingRateInput({currencyId:removing.currency.id,rate:String(removing.rate.exchange_rate),rateDate:removing.rate.rate_date,source:removing.rate.source},companyId,period,bundle.currencies,removing.rate);persistClosingRatePreview(localStorage,input,removing.rate,{period,actor,remove:true})}
      }
      if(!state.isCurrent(stamp))return
      setEditor(null);setRemoving(null);setNotice(removing?'已删除。':'已保存。');await state.refresh();if(closing&&state.isCurrent(stamp))await quotes.refresh()
    } catch(error) {if(state.isCurrent(stamp)){setFormError(String(error));if((error as Error).name==='CurrencyReceiptError')setUncertain(true)}}
    finally {if(state.isCurrent(stamp))setSaving(false)}
  }
  const calculate=async()=>{if(!isTauri||!companyId||!periodId||!ready)return;const stamp=state.captureScope();setCalculating(true);try{await invoke('calculate_exchange_adjustment',{companyId,periodId});if(state.isCurrent(stamp))setNotice('核对完成。')}catch(error){if(state.isCurrent(stamp))setNotice(String(error))}finally{if(state.isCurrent(stamp))setCalculating(false)}}
  const actions=(currency:Currency)=>{const rate=quote(currency),checked=usage(currency),identityLocked=currency.is_base===1||!checked?.references||Boolean(total(checked));return <div className="flex flex-wrap justify-end gap-1"><button type="button" className={icon} title="查看原定义" aria-label={(closing?'查看期末汇率 ':'查看币种 ')+currency.code} onClick={()=>setView({kind:closing?'rate':'currency',currency,rate})}><Eye className="h-4 w-4"/></button><button type="button" className={icon} title={closing?(rate?'修改期末汇率':'登记期末汇率'):'编辑币种'} aria-label={(closing?(rate?'修改期末汇率 ':'登记期末汇率 '):'编辑币种 ')+currency.code} disabled={!writable} onClick={()=>closing?openRate(currency):openCurrency(currency)}><FilePenLine className="h-4 w-4"/></button><button type="button" className={icon} title={closing?'删除期末汇率':currency.is_base===1?'本位币不能删除':'删除币种'} aria-label={(closing?'删除期末汇率 ':'删除币种 ')+currency.code} disabled={!writable||(closing?!rate:identityLocked)} onClick={()=>beginRemove({kind:closing?'rate':'currency',currency,rate})}><Trash2 className="h-4 w-4"/></button></div>}
  const selectedUsage=view?usage(view.currency):undefined
  const detail:[string,string][] = !view?[]:view.kind==='currency'?[['币种编码',view.currency.code],['币种名称',view.currency.name],['核算类型',view.currency.is_base===1?'本位币':'外币'],['默认交易汇率',formatRate(view.currency.exchange_rate)],['币种标识',view.currency.id],...(selectedUsage?.references?Object.entries(selectedUsage.references).map(([key,value])=>[({voucher_entries:'凭证及调整归属引用',template_entries:'模板分录引用',closing_rates:'期末汇率登记',opening_allocations:'外币期初引用',external_rows:'外部采集记录'} as Record<string,string>)[key],String(value)] as [string,string]):[['引用核对',selectedUsage?.error||'未读取'] as [string,string]])]:[['币种',view.currency.code+' · '+view.currency.name],['适用期末',period?.end_date||'未选择账期'],['登记状态',view.rate?'已登记':'未登记'],...(view.rate?[['期末汇率',formatRate(view.rate.exchange_rate)],['汇率来源日期',view.rate.rate_date],['汇率来源',view.rate.source],['版本',String(view.rate.version)],['登记人',view.rate.updated_by],['更新时间',time(view.rate.updated_at)],['汇率标识',view.rate.id]] as [string,string][]:[])]
  return <section className="min-h-full min-w-0 bg-white p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100" data-operational-export-root>
    <header className={'flex flex-wrap items-start justify-between gap-3 border-b pb-3 '+border}><div className="min-w-0"><h1 className="text-base font-semibold">币种与汇率</h1><p className={'mt-1 break-words text-xs '+muted}>{company?.name||'未选择账套'}{closing&&period?' · '+period.end_date+' · '+(period.status==='open'?'开放账期':'已结账'):''}</p></div><div className="flex min-w-0 flex-wrap gap-2"><OperationalExportActions sourceResource="bank" title={closing?'期末汇率台账':'币种目录'} companyName={company?.name} periodLabel={closing?period?.end_date:undefined} exportHeaders={headers} exportRows={exportRows} exportColumnFormats={{'默认交易汇率':'0.########','期末汇率':'0.########','版本':'0','引用核对':'0'}} disabled={!ready} onNotice={setNotice}/><button type="button" className={icon} title="刷新" aria-label="刷新币种与汇率" disabled={saving} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/></button><button type="button" className={button} onClick={()=>setRules(true)}><SlidersHorizontal className="h-4 w-4"/>规则与日志</button>{!closing&&<button type="button" className={button+' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'} disabled={!writable} onClick={()=>openCurrency(null)}><Plus className="h-4 w-4"/>新增币种</button>}{closing&&isTauri&&<button type="button" className={button} disabled={!ready||calculating} onClick={()=>void calculate()}><Calculator className="h-4 w-4"/>调汇核对</button>}</div></header>
    <nav aria-label="币种汇率视图" className={'flex flex-wrap gap-1 border-b py-3 '+border}>{[['catalog','币种目录'],['closing','期末汇率']].map(([key,label])=><button type="button" key={key} aria-pressed={closing===(key==='closing')} className={closing===(key==='closing') ? activeViewTab : inactiveViewTab} onClick={()=>setParams(key==='closing'?{view:'closing'}:{})}>{label}</button>)}<Link className={button} to="/settings/currencies?view=monetary">项目口径</Link><Link className={button} to="/settings/currencies?view=valuation">累计余额</Link><Link className={button} to="/settings/currencies?view=attributions">调整归属</Link><Link className={button} to="/settings/currencies?view=revaluation">期末调汇</Link></nav>
    {notice&&<p role="status" className={'border-b py-3 text-xs [overflow-wrap:anywhere] '+border}>{notice}</p>}
    {!companyId&&<p className="py-6 text-sm">请选择账套。</p>}
    {state.error&&<p role="alert" className="py-3 text-sm text-red-700 dark:text-red-300">{state.error}</p>}
    {closing&&!period&&<p role="alert" className="py-3 text-sm">请选择当前账套的账期。</p>}
    {closing&&quotes.error&&<p role="alert" className="py-3 text-sm text-red-700 dark:text-red-300">{quotes.error}</p>}
    {(state.loading||closing&&quotes.loading)&&<p role="status" className={'py-6 text-sm '+muted}>读取币种与汇率…</p>}
    {ready&&<><div className={'flex min-w-0 flex-wrap items-end gap-3 border-b py-3 '+border}><label className="relative min-w-0 flex-1"><span className="sr-only">搜索币种</span><Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-slate-500"/><input type="search" aria-label="搜索币种" className={input+' pl-8'} value={keyword} onChange={event=>{setKeyword(event.target.value);setPage(1)}} placeholder="币种编码 / 名称"/></label><label className="grid min-w-0 max-w-full gap-1 text-xs">{closing?'登记状态':'核算类型'}<select className={input} value={filter} onChange={event=>{setFilter(event.target.value);setPage(1)}}><option value="all">全部</option>{closing?<><option value="pending">未登记</option><option value="registered">已登记</option></>:<><option value="base">本位币</option><option value="foreign">外币</option></>}</select></label></div>
      <div className="hidden min-w-0 lg:block"><table className="w-full table-fixed text-left text-xs"><colgroup><col className="w-[12%]"/><col className="w-[22%]"/><col className="w-[13%]"/><col className="w-[17%]"/><col className="w-[22%]"/><col className="w-[14%]"/></colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{(closing?['币种编码','币种名称','期末汇率','来源日期 / 版本','汇率来源','操作']:['币种编码','币种名称','核算类型','默认交易汇率','引用核对','操作']).map(label=><th key={label} className={cell+' font-semibold'}>{label}</th>)}</tr></thead><tbody>{paged.rows.map(row=>{const rate=quote(row),count=total(usage(row));return <tr key={row.id}><td className={cell+' font-mono'}>{row.code}</td><td className={cell}>{row.name}</td>{closing?<><td className={cell+' font-mono'}>{rate?formatRate(rate.exchange_rate):'未登记'}</td><td className={cell}>{rate?<>{rate.rate_date}<span className={'mt-1 block '+muted}>版本 {rate.version}</span></>:'—'}</td><td className={cell}>{rate?.source||'—'}</td></>:<><td className={cell}>{row.is_base===1?'本位币':'外币'}</td><td className={cell+' font-mono'}>{formatRate(row.exchange_rate)}</td><td className={cell}>{count===null?<span title={usage(row)?.error||''}>待核对</span>:count+' 处引用'}</td></>}<td className={cell}>{actions(row)}</td></tr>})}</tbody></table></div>
      <div className={'divide-y lg:hidden '+border}>{paged.rows.map(row=>{const rate=quote(row),count=total(usage(row));return <article key={row.id} className="min-w-0 py-3"><div className="flex min-w-0 items-start justify-between gap-2"><div className="min-w-0"><p className="break-all font-mono text-sm">{row.code}</p><p className="mt-1 break-words text-sm">{row.name}</p></div>{actions(row)}</div><dl className="mt-3 grid min-w-0 grid-cols-2 gap-3 text-xs">{(closing?[['期末汇率',rate?formatRate(rate.exchange_rate):'未登记'],['来源日期',rate?.rate_date||'—'],['来源',rate?.source||'—'],['版本',rate?String(rate.version):'—']]:[['核算类型',row.is_base===1?'本位币':'外币'],['默认交易汇率',formatRate(row.exchange_rate)],['引用核对',count===null?'待核对':count+' 处引用']]).map(([label,value])=><div key={label} className="min-w-0"><dt className={muted}>{label}</dt><dd className="mt-1 [overflow-wrap:anywhere]">{value}</dd></div>)}</dl></article>})}</div>
      {!filtered.length&&<p className={'py-6 text-sm '+muted}>{keyword?'无匹配币种。':closing?'暂无外币币种。':'暂无币种定义。'}</p>}
      <OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={value=>{setSize(value);setPage(1)}}/>
    </>}
    {view&&state.ready&&<DocumentDialog title={view.kind==='currency'?'币种原定义':'期末汇率原定义'} onClose={()=>setView(null)} width="max-w-3xl"><dl className="grid min-w-0 gap-4 p-4 text-sm sm:grid-cols-2">{detail.map(([label,value])=><div key={label} className="min-w-0"><dt className={'text-xs '+muted}>{label}</dt><dd className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</dd></div>)}</dl></DocumentDialog>}
    {(editor||removing)&&<DocumentDialog title={removing?(removing.kind==='currency'?'删除币种':'删除期末汇率'):editor?.kind==='currency'?(editor.original?'编辑币种':'新增币种'):(editor?.original?'修改期末汇率':'登记期末汇率')} onClose={removing?()=>{if(!saving)setRemoving(null)}:closeEditor} busy={saving} width="max-w-2xl"><form className="p-4" onSubmit={event=>void apply(event)}>
      {removing?<><p className="break-words text-sm">{removing.currency.code} · {removing.currency.name}{removing.rate?' · '+period?.end_date+' · '+formatRate(removing.rate.exchange_rate):''}</p><label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" checked={ack} onChange={event=>setAck(event.target.checked)} className="mt-1"/>确认删除上述定义</label></>:editor?.kind==='currency'?<div className="grid min-w-0 gap-3 sm:grid-cols-2"><label className="min-w-0 text-xs">币种编码<input required aria-label="币种编码" className={input} value={editor.draft.code} disabled={Boolean(editor.currency&&(editor.currency.is_base===1||!usage(editor.currency)?.references||total(usage(editor.currency))))} onChange={event=>change('code',event.target.value)}/></label><label className="min-w-0 text-xs">币种名称<input required aria-label="币种名称" maxLength={200} className={input} value={editor.draft.name} onChange={event=>change('name',event.target.value)}/></label><label className="min-w-0 text-xs">默认交易汇率<input required aria-label="默认交易汇率" type="number" step="0.00000001" min="0" max="1000000" disabled={editor.draft.isBase} className={input} value={editor.draft.rate} onChange={event=>change('rate',event.target.value)}/></label><div className="text-xs"><p className={muted}>核算类型</p><p className="mt-2">{editor.draft.isBase?'本位币':'外币'}</p></div></div>:editor&&<div className="grid min-w-0 gap-3 sm:grid-cols-2"><div className="min-w-0 text-sm [overflow-wrap:anywhere]">{editor.currency?.code} · {editor.currency?.name}</div><div className="text-sm">适用期末 {period?.end_date}</div><label className="min-w-0 text-xs">期末汇率<input required aria-label="期末汇率" type="number" step="0.00000001" min="0" max="1000000" className={input} value={editor.draft.rate} onChange={event=>change('rate',event.target.value)}/></label><label className="min-w-0 text-xs">汇率来源日期<input required aria-label="汇率来源日期" type="date" min={period?.start_date} max={period?.end_date} className={input} value={editor.draft.rateDate} onChange={event=>change('rateDate',event.target.value)}/></label><label className="min-w-0 text-xs sm:col-span-2">汇率来源<textarea required aria-label="汇率来源" maxLength={200} className={input+' min-h-20 py-2'} value={editor.draft.source} onChange={event=>change('source',event.target.value)}/></label></div>}
      {editor?.currency&&editor.kind==='currency'&&usage(editor.currency)?.error&&<p role="alert" className="mt-3 text-xs text-red-700 dark:text-red-300">引用核对失败：{usage(editor.currency)?.error}</p>}
      {formError&&<p role="alert" className="mt-3 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{formError}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">{uncertain&&<button type="button" className={button} onClick={()=>void refresh()}><RefreshCw className="h-4 w-4"/>核对实际资料</button>}<button type="button" className={button} disabled={saving} onClick={removing?()=>setRemoving(null):closeEditor}>取消</button><button type="submit" className={button+' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'} disabled={!writable||Boolean(removing&&!ack)}>{saving?'保存中':removing?'确认删除':'保存定义'}</button></div>
    </form></DocumentDialog>}
    {rules&&<DocumentDialog title="规则与日志" onClose={()=>setRules(false)} width="max-w-4xl"><div className="p-4"><h2 className="text-sm font-semibold">核算规则</h2><ul className={'mt-2 list-disc space-y-2 pl-5 text-xs '+muted}><li>本位币身份变更须经独立迁移；已有引用的币种不能直接改码或删除。</li><li>默认交易汇率不改写历史凭证。期末汇率独立按账期登记，须有本账期内来源日期和来源。</li><li>已结账期间的期末汇率只读；缺失原币、期初或货币性项目配置不能确认调汇。</li></ul><h2 className="mt-5 text-sm font-semibold">操作日志</h2>{logs.loading?<p className={'mt-3 text-xs '+muted}>读取日志…</p>:logs.error?<p role="alert" className="mt-3 text-xs text-red-700 dark:text-red-300">{logs.error}</p>:!logs.rows.length?<p className={'mt-3 text-xs '+muted}>暂无操作记录。</p>:<ol className={'mt-2 divide-y '+border}>{logs.rows.map(row=><li key={row.id} className="min-w-0 py-3 text-xs"><div className="flex flex-wrap justify-between gap-2"><strong>{row.action}</strong><span className={muted}>{row.operator||'未记录'} · {time(row.created_at)}</span></div><p className={'mt-1 break-all '+muted}>{row.object_ref}</p><details className="mt-2"><summary className="cursor-pointer">原定义与保存结果</summary><pre className="mt-2 max-w-full whitespace-pre-wrap break-all">{row.detail||'未记录'}</pre></details></li>)}</ol>}</div></DocumentDialog>}
  </section>
}

export function CurrencyWorkspace(){
  const [params]=useSearchParams()
  return params.get('view')==='revaluation'?<CurrencyRevaluationWorkspace/>:params.get('view')==='attributions'?<CurrencyAttributionWorkspace/>:['monetary','valuation'].includes(params.get('view')||'')?<CurrencyValuationWorkspace/>:<CurrencyCatalogWorkspace/>
}
