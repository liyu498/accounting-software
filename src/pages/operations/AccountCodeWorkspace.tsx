import { confirmAction } from '../../components/ui/ConfirmDialog'
import { FilePenLine, Plus, Power, RefreshCw, Search, SlidersHorizontal, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { documentButton as button, documentCell as cell, documentInput as input } from '../../components/operations/DocumentWorkspaceParts'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { accountDraft, accountInput, accountTypeLabel, accountTypes, assertAccountOriginal, deleteAccountPreview, readAccountStorage, saveAccountPreview, validateAccountReceipt, validateAccountSettings } from '../../lib/accountSettingsWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import { useAccountStore, type AccountCode } from '../../stores/accountStore'

const muted = 'text-slate-600 dark:text-slate-400'
type Action = {row:AccountCode; kind:'delete'|'toggle'}
type Log = {id:string; company_id:string; module_name:string; action:string; operator:string; created_at:string; detail:string|null}
const enabled = (row:AccountCode) => row.is_enabled===1?'启用':'停用'
const definition = (row:AccountCode) => [
  ['科目编码',row.code],['科目名称',row.name],['原类别标识',row.account_type],['类别',accountTypeLabel(row.account_type)],
  ['余额方向',row.normal_balance==='credit'?'贷方':'借方'],['级次',String(row.level)],['上级科目',row.parent_code||'无'],
  ['末级明细',row.is_detail===1?'是':'否'],['数量核算',row.has_quantity===1?'启用':'未启用'],['原计量单位登记',row.default_unit??'未登记'],
  ['辅助核算',row.has_auxiliary===1?'启用':'未启用'],['状态',enabled(row)],['账套标识',row.company_id],
]
export function AccountCodeWorkspace(){
  const selected=useCompanyStore(state=>state.selectedCompanyId)
  const company=useCompanyStore(state=>state.companies.find(row=>row.id===state.selectedCompanyId))
  const companyId=selected||(isTauri?null:'browser-preview-company')
  const [searchParams]=useSearchParams()
  const read=async()=>{
    if(!isTauri)readAccountStorage()
    return validateAccountSettings(await invoke<AccountCode[]>('get_account_codes',{companyId}),companyId) as AccountCode[]
  }
  const state=useScopedCollection<AccountCode>(companyId||'',read,Boolean(companyId))
  const [keyword,setKeyword]=useState(''),[type,setType]=useState('all'),[filter,setFilter]=useState('all')
  const [page,setPage]=useState(1),[size,setSize]=useState(20)
  const [view,setView]=useState<AccountCode|null>(null),[editor,setEditor]=useState<AccountCode|null|undefined>(undefined)
  const [editorScope,setEditorScope]=useState(''),[draft,setDraft]=useState(()=>accountDraft())
  const [action,setAction]=useState<Action|null>(null),[ack,setAck]=useState(false)
  const [saving,setSaving]=useState(false),[notice,setNotice]=useState<string|null>(null),[uncertain,setUncertain]=useState(false)
  const [rules,setRules]=useState(false),[logs,setLogs]=useState<Log[]>([]),[logError,setLogError]=useState<string|null>(null),[logView,setLogView]=useState<Log|null>(null)
  const openedCreate=useRef(false)
  useEffect(()=>{setView(null);setEditor(undefined);setAction(null);setSaving(false);setNotice(null);setUncertain(false);setRules(false);setLogs([]);setLogView(null);setPage(1);openedCreate.current=false},[companyId])
  const writable=state.ready&&!uncertain&&!saving
  const openEditor=(row:AccountCode|null)=>{if(!writable)return;setNotice(null);setEditorScope(companyId!);setEditor(row);setDraft(accountDraft(row));setView(null)}
  useEffect(()=>{if(state.ready&&searchParams.get('create')==='1'&&!openedCreate.current){openedCreate.current=true;openEditor(null)}},[state.ready,searchParams])
  const refresh=async()=>{if(saving)return;const stamp=state.captureScope();await state.refresh();if(state.isCurrent(stamp))setUncertain(false)}
  const filtered=state.rows.filter(row=>(type==='all'||row.account_type===type)&&(filter==='all'||filter==='enabled'&&row.is_enabled===1||filter==='disabled'&&row.is_enabled===0||filter==='detail'&&row.is_detail===1||filter==='auxiliary'&&row.has_auxiliary===1||filter==='quantity'&&row.has_quantity===1)&&(!keyword.trim()||[row.code,row.name,row.account_type,accountTypeLabel(row.account_type),row.parent_code,row.default_unit].join(' ').toLowerCase().includes(keyword.trim().toLowerCase())))
  const paged=paginateOperationalRows(filtered,page,size)
  const beginAction=(row:AccountCode,kind:Action['kind'])=>{if(!writable)return;setNotice(null);setAction({row,kind});setAck(false)}
  const save=async(event:FormEvent)=>{
    event.preventDefault();if(!writable||!companyId||editor===undefined||editorScope!==companyId)return
    let values:ReturnType<typeof accountInput>
    try{values=accountInput(draft,companyId,state.rows,editor)}catch(error){setNotice(String(error));return}
    const stamp=state.captureScope();setSaving(true);let submitted=false
    try{
      const fresh=await read();if(!state.isCurrent(stamp))return
      if(editor)assertAccountOriginal(editor,fresh.find(row=>row.code===editor.code))
      values=accountInput(draft,companyId,fresh,editor)
      const saved=isTauri?await invoke<AccountCode>(editor?'update_account_code':'create_account_code',editor?{code:editor.code,companyId,input:values}:{input:values}):saveAccountPreview(localStorage,values,editor,fresh)
      submitted=true;if(!state.isCurrent(stamp))return
      validateAccountReceipt(values,saved,editor)
      const actual=await read();if(!state.isCurrent(stamp))return
      validateAccountReceipt(values,actual.find(row=>row.code===saved.code),editor)
      setEditor(undefined);setNotice('科目定义已保存。');await state.refresh()
      if(state.isCurrent(stamp))void useAccountStore.getState().fetchAccounts(companyId)
    }catch(error){if(state.isCurrent(stamp)){setNotice('保存科目失败：'+String(error));if(submitted||(error as Error)?.name==='AccountReceiptError')setUncertain(true)}}
    finally{if(state.isCurrent(stamp))setSaving(false)}
  }
  const confirm=async()=>{
    if(!writable||!companyId||!action||!ack)return
    const {row,kind}=action,stamp=state.captureScope();setSaving(true);let submitted=false
    try{
      const fresh=await read();if(!state.isCurrent(stamp))return;assertAccountOriginal(row,fresh.find(item=>item.code===row.code))
      const next={...row,is_enabled:row.is_enabled===1?0:1}
      if(kind==='delete'){
        if(isTauri)await invoke('delete_account_code',{code:row.code,companyId,expectedAccount:row});else deleteAccountPreview(localStorage,row,fresh)
      }else{
        if(next.is_enabled===0&&fresh.some(item=>item.parent_code===row.code&&item.is_enabled===1))throw new Error('仍有启用下级，不能停用上级科目')
        if(next.is_enabled===1&&row.parent_code&&!fresh.some(item=>item.code===row.parent_code&&item.is_enabled===1))throw new Error('上级科目已停用或缺失')
        const saved=isTauri?await invoke<AccountCode>('toggle_account_code',{code:row.code,companyId,expectedAccount:row,isEnabled:next.is_enabled}):saveAccountPreview(localStorage,next,row,fresh)
        submitted=true;validateAccountReceipt(next,saved,row)
      }
      submitted=true;if(!state.isCurrent(stamp))return
      const actual=await read();if(!state.isCurrent(stamp))return
      if(kind==='delete'){if(actual.some(item=>item.code===row.code))throw new Error('删除回读不一致，请刷新核对实际科目')}
      else validateAccountReceipt(next,actual.find(item=>item.code===row.code),row)
      setAction(null);setNotice(kind==='delete'?'科目已删除。':'科目状态已保存。');await state.refresh()
      if(state.isCurrent(stamp))void useAccountStore.getState().fetchAccounts(companyId)
    }catch(error){if(state.isCurrent(stamp)){setNotice('保存科目变更失败：'+String(error));if(submitted)setUncertain(true)}}
    finally{if(state.isCurrent(stamp))setSaving(false)}
  }
  const openRules=async()=>{
    setRules(true);setLogs([]);setLogError(null);if(!isTauri||!companyId)return
    const stamp=state.captureScope()
    try{const rows=await invoke<Log[]>('get_operation_audit_logs',{companyId,moduleName:'会计科目',limit:200});if(rows.some(row=>row.company_id!==companyId||row.module_name!=='会计科目'))throw new Error('日志不属于当前账套或模块');if(state.isCurrent(stamp))setLogs(rows.slice(0,50))}
    catch(error){if(state.isCurrent(stamp))setLogError(String(error))}
  }
  const actions=(row:AccountCode)=><div className="flex flex-wrap justify-end gap-2">
    <button aria-label={'编辑科目 '+row.code} title="编辑科目" disabled={!writable} onClick={()=>openEditor(row)} className={button+' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5"/></button>
    <button aria-label={(row.is_enabled===1?'停用':'启用')+'科目 '+row.code} title={row.is_enabled===1?'停用科目':'启用科目'} disabled={!writable} onClick={()=>beginAction(row,'toggle')} className={button+' w-8 px-0'}><Power className="h-3.5 w-3.5"/></button>
    <button aria-label={'删除科目 '+row.code} title="删除科目" disabled={!writable||state.rows.some(item=>item.parent_code===row.code)} onClick={()=>beginAction(row,'delete')} className={button+' w-8 px-0'}><Trash2 className="h-3.5 w-3.5"/></button>
  </div>
  const identity=(row:AccountCode)=><button aria-label={'查看科目 '+row.code+' '+row.name} onClick={()=>setView(row)} className="break-words text-left text-[#145369] underline dark:text-[#67c6df]"><span className="block break-all font-mono">{row.code}</span><span className="mt-1 block font-medium">{row.name}</span></button>
  return <div data-operational-export-root className="@container min-h-full min-w-0 bg-white p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 py-3 dark:border-[#26303d]"><div><h1 className="text-base font-semibold">会计科目</h1><p className={'mt-1 break-words text-xs '+muted}>{company?.name||'未选择账套'}</p></div><div className="flex flex-wrap gap-2">
      <OperationalExportActions sourceResource="settings" title="会计科目" companyName={company?.name} exportHeaders={['科目编码','科目名称','类别','原类别标识','余额方向','级次','上级科目','末级','数量核算','原计量单位登记','辅助核算','状态']} exportRows={filtered.map(row=>[row.code,row.name,accountTypeLabel(row.account_type),row.account_type,row.normal_balance==='credit'?'贷方':'借方',row.level,row.parent_code||'',row.is_detail===1?'是':'否',row.has_quantity===1?'启用':'未启用',row.default_unit??'',row.has_auxiliary===1?'启用':'未启用',enabled(row)])} disabled={!state.ready||uncertain} onNotice={setNotice}/>
      <button aria-label="刷新会计科目" title="刷新会计科目" disabled={saving} onClick={()=>void refresh()} className={button+' w-8 px-0'}><RefreshCw className="h-4 w-4"/></button><button onClick={()=>void openRules()} className={button}><SlidersHorizontal className="h-3.5 w-3.5"/>规则与日志</button><button disabled={!writable} onClick={()=>openEditor(null)} className={button+' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'}><Plus className="h-3.5 w-3.5"/>新增科目</button>
    </div></header>
    <nav aria-label="科目关联设置" className="flex flex-wrap gap-4 border-b border-slate-200 py-3 text-xs dark:border-[#26303d]">{[['/settings/initial-balances','期初余额'],['/settings/auxiliary-categories','辅助核算'],['/settings/voucher-templates','凭证模板'],['/settings/report-formulas','报表公式']].map(([path,name])=><Link key={path} to={path} className="text-[#145369] underline dark:text-[#67c6df]">{name}</Link>)}</nav>
    <div className="flex flex-wrap items-end gap-3 border-b border-slate-200 py-3 text-xs dark:border-[#26303d]"><label className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-slate-500"/><span className="sr-only">搜索科目</span><input aria-label="搜索科目" placeholder="编码 / 名称 / 上级 / 单位" value={keyword} onChange={event=>{setKeyword(event.target.value);setPage(1)}} className={input+' pl-8'}/></label><label className="grid gap-1">类别筛选<select value={type} onChange={event=>{setType(event.target.value);setPage(1)}} className={input}><option value="all">全部类别</option>{[...new Set(state.rows.map(row=>row.account_type))].map(type=><option key={type} value={type}>{accountTypeLabel(type)}</option>)}</select></label><label className="grid gap-1">核算筛选<select value={filter} onChange={event=>{setFilter(event.target.value);setPage(1)}} className={input}>{[['all','全部科目'],['enabled','启用'],['disabled','停用'],['detail','末级'],['quantity','数量核算'],['auxiliary','辅助核算']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label></div>
    {notice&&editor===undefined&&!action&&<p role="status" className="py-3 text-xs">{notice}</p>}{uncertain&&<p role="alert" className="py-3 text-xs text-red-700 dark:text-red-300">上次保存结果待核对，请刷新实际科目后再操作。</p>}
    {state.error&&<p role="alert" className="py-4 text-sm text-red-700 dark:text-red-300">读取科目失败：{state.error}</p>}{state.loading&&<p role="status" className="py-6 text-sm">正在读取科目…</p>}{!companyId&&<p className="py-6 text-sm">请先选择账套。</p>}
    {state.ready&&<><table aria-label="会计科目目录" className="hidden w-full table-fixed text-left text-xs @[60rem]:table"><colgroup>{[25,16,9,17,17,16].map((width,index)=><col key={index} style={{width:width+'%'}}/>)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['科目编码 / 名称','类别 / 方向','级次','上级 / 明细','数量 / 辅助','状态 / 操作'].map(label=><th key={label} className="px-2 py-3 font-medium">{label}</th>)}</tr></thead><tbody>{paged.rows.map(row=><tr key={row.code}><td className={cell}>{identity(row)}</td><td className={cell}>{accountTypeLabel(row.account_type)}<p className={'mt-1 '+muted}>{row.normal_balance==='credit'?'贷方':'借方'}</p></td><td className={cell+' tabular-nums'}>{row.level}</td><td className={cell}>{row.parent_code||'无上级'}<p className={'mt-1 '+muted}>{row.is_detail===1?'末级明细':'汇总科目'}</p></td><td className={cell}>{row.has_quantity===1?'数量 '+(row.default_unit||'单位未登记'):'不启用数量'}<p className={'mt-1 '+muted}>{row.has_auxiliary===1?'启用辅助':'不启用辅助'}</p></td><td className={cell}><p className="mb-2 text-right">{enabled(row)}</p>{actions(row)}</td></tr>)}</tbody></table>
      <div className="divide-y divide-slate-200 @[60rem]:hidden dark:divide-[#26303d]">{paged.rows.map(row=><article key={row.code} className="min-w-0 py-4 text-xs"><div className="flex items-start justify-between gap-3">{identity(row)}<span>{enabled(row)}</span></div><dl className="mt-3 grid grid-cols-2 gap-4">{[['类别',accountTypeLabel(row.account_type)],['余额方向',row.normal_balance==='credit'?'贷方':'借方'],['级次 / 上级',row.level+' / '+(row.parent_code||'无')],['核算口径',[row.is_detail===1?'末级':'汇总',row.has_quantity===1?'数量 '+(row.default_unit||'未登记单位'):'',row.has_auxiliary===1?'辅助':''].filter(Boolean).join(' · ')]].map(([label,value])=><Detail key={label} label={label} value={value}/>)}</dl><div className="mt-4">{actions(row)}</div></article>)}</div>
      {!filtered.length&&<p className="py-8 text-center text-sm">没有符合筛选的会计科目。</p>}<div className={'border-t border-slate-200 py-3 text-xs dark:border-[#26303d] '+muted}>筛选科目 {filtered.length} 个</div><OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={value=>{setSize(value);setPage(1)}}/></>}
    {view&&state.ready&&<DocumentDialog title="科目原定义" onClose={()=>setView(null)} width="max-w-2xl"><Definition row={view}/></DocumentDialog>}
    {editor!==undefined&&editorScope===companyId&&<AccountEditor key={companyId+':'+(editor?.code||'new')} original={editor} rows={state.rows} draft={draft} setDraft={setDraft} saving={saving} blocked={uncertain} notice={notice} onClose={()=>setEditor(undefined)} onSubmit={save}/>}
    {action&&<DocumentDialog title={action.kind==='delete'?'删除科目确认':(action.row.is_enabled===1?'停用':'启用')+'科目确认'} onClose={()=>setAction(null)} busy={saving} width="max-w-2xl"><Definition row={action.row}/>{notice&&<p role="alert" className="px-4 py-2 text-xs text-red-700 dark:text-red-300">{notice}</p>}<div className="border-t border-slate-200 p-4 text-xs dark:border-[#26303d]"><label className="flex items-center gap-2"><input type="checkbox" checked={ack} disabled={saving} onChange={event=>setAck(event.target.checked)}/>已核对本次科目变更</label><div className="mt-4 flex justify-end gap-2"><button className={button} disabled={saving} onClick={()=>setAction(null)}>取消</button><button className={button+' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'} disabled={!writable||!ack} onClick={()=>void confirm()}>{action.kind==='delete'?'确认删除':action.row.is_enabled===1?'确认停用':'确认启用'}</button></div></div></DocumentDialog>}
    {rules&&<DocumentDialog title="规则与日志" onClose={()=>{setRules(false);setLogView(null)}} width="max-w-3xl"><div className={'space-y-4 p-4 text-xs leading-6 '+muted}><p>新增下级采用明确选中的原科目编码，并继承类别、方向和下一级次。既有核算结构有引用时只能改名，不能直接当作会计准则或历史余额迁移。改名后按当前科目名称取数的历史页面可能同步变化，原凭证快照不会自动改写。</p><p>启停和删除需分别确认；停用不删除已有凭证，也不等于撤销全部规则引用。数量和辅助开关是科目属性，具体单位换算、辅助类别关联和期初仍在各自页面维护。</p>{!isTauri?<p>浏览器预览没有原生认证变更日志。</p>:<><h3 className="font-semibold text-slate-900 dark:text-slate-100">最近科目变更</h3>{logError&&<p role="alert">日志读取失败：{logError}</p>}{!logs.length&&!logError&&<p>没有可显示的变更记录。</p>}{logs.map(log=><button key={log.id} onClick={()=>setLogView(log)} className="block w-full border-b border-slate-200 py-2 text-left dark:border-[#26303d]">{log.action} · {log.operator} · {log.created_at||'时间未登记'}</button>)}<p>最多读取200条，当前显示最近50条。</p></>}</div></DocumentDialog>}
    {logView&&<DocumentDialog title="科目变更原定义" onClose={()=>setLogView(null)} width="max-w-4xl"><pre className="whitespace-pre-wrap break-all p-4 text-xs">{formatLog(logView.detail)}</pre></DocumentDialog>}
  </div>
}
function formatLog(value:string|null){if(!value)return '未登记变更原文';try{return JSON.stringify(JSON.parse(value),null,2)}catch{return value}}
function Detail({label,value}:{label:string;value:string}){return <div className="min-w-0"><dt className={'text-xs '+muted}>{label}</dt><dd className="mt-1 break-words">{value}</dd></div>}
function Definition({row}:{row:AccountCode}){return <dl className="grid gap-4 p-4 text-sm sm:grid-cols-2">{definition(row).map(([label,value])=><Detail key={label} label={label} value={value}/>)}</dl>}
function AccountEditor({original,rows,draft,setDraft,saving,blocked,notice,onClose,onSubmit}:{original:AccountCode|null;rows:AccountCode[];draft:ReturnType<typeof accountDraft>;setDraft:(draft:ReturnType<typeof accountDraft>)=>void;saving:boolean;blocked:boolean;notice:string|null;onClose:()=>void;onSubmit:(event:FormEvent)=>void}){
  const initial=useRef(JSON.stringify(draft)),close=async ()=>{if(!saving&&(initial.current===JSON.stringify(draft)||await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的科目修改？' })))onClose()}
  const parent=rows.find(row=>row.code===draft.parentCode),hasChildren=Boolean(original&&rows.some(row=>row.parent_code===original.code))
  const parentOptions=rows.filter(row=>row.is_enabled===1&&row.level<9&&row.code!==draft.code&&!hasAncestor(row,draft.code,rows))
  const field=(key:'code'|'name'|'unit',label:string)=><label className="grid min-w-0 gap-1">{label}<input aria-label={label} required={key!=='unit'||draft.quantity} readOnly={key==='code'&&Boolean(original)} value={draft[key]} onChange={event=>setDraft({...draft,[key]:event.target.value})} className={input}/></label>
  const selectedType=parent?.account_type||draft.type,types=[...accountTypes,...(accountTypes.some(([code])=>code===selectedType)?[]:[[selectedType,selectedType]])]
  return <DocumentDialog title={original?'编辑会计科目':'新增会计科目'} onClose={() => void close()} busy={saving} width="max-w-2xl"><form onSubmit={onSubmit}>{notice&&<p role="alert" className="px-4 py-3 text-xs text-red-700 dark:text-red-300">{notice}</p>}<fieldset disabled={saving||blocked} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">{field('code','科目编码')}{field('name','科目名称')}
    <fieldset disabled={hasChildren} className="contents"><div className="min-w-0"><label className="block">上级科目<VoucherAccountCombobox compact label="上级科目" value={draft.parentCode} accountName={parent?.name} options={parentOptions} onChange={code=>setDraft({...draft,parentCode:code})}/></label></div><div><p className={muted}>级次</p><p className="mt-3 tabular-nums">{parent?parent.level+1:1}</p></div>
      <label className="grid min-w-0 gap-1">科目类别<select aria-label="科目类别" disabled={Boolean(parent)} value={selectedType} onChange={event=>setDraft({...draft,type:event.target.value})} className={input}>{types.map(([code,label])=><option key={code} value={code}>{label}</option>)}</select></label><label className="grid min-w-0 gap-1">余额方向<select aria-label="余额方向" disabled={Boolean(parent)} value={parent?.normal_balance||draft.balance} onChange={event=>setDraft({...draft,balance:event.target.value})} className={input}><option value="debit">借方</option><option value="credit">贷方</option></select></label>
      {[['detail','末级明细科目'],['quantity','启用数量核算'],['auxiliary','启用辅助核算']].map(([key,label])=><label key={key} className="flex items-center gap-2"><input type="checkbox" checked={draft[key]} onChange={event=>setDraft({...draft,[key]:event.target.checked})}/>{label}</label>)}{field('unit','计量单位登记')}
    </fieldset></fieldset><footer className="flex justify-end gap-2 border-t border-slate-200 p-4 dark:border-[#26303d]"><button type="button" onClick={() => void close()} disabled={saving} className={button}>取消</button><button type="submit" disabled={saving||blocked} className={button+' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'}>保存科目</button></footer></form></DocumentDialog>
}
function hasAncestor(row:AccountCode,code:string,rows:AccountCode[]){const seen=new Set<string>();let current:AccountCode|undefined=row;while(current?.parent_code){if(current.parent_code===code||seen.has(current.parent_code))return true;seen.add(current.parent_code);current=rows.find(row=>row.code===current!.parent_code)}return false}
