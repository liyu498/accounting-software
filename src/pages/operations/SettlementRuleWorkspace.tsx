import { Eye, FilePenLine, Plus, Power, RefreshCw, Trash2, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { selectableAccountSubjects } from '../../lib/companyAccountMapping.js'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { parseSettlementSources, readSettlementSettings, resolveSettlementTarget, ruleHasHistory, settlementRuleTypes, validateSettlementRuleInput, validateSettlementRules } from '../../lib/settlementRuleWorkflow.js'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import type { SettlementRule } from '../../stores/settlementRuleStore'

const button='inline-flex h-8 shrink-0 items-center justify-center gap-1 border border-slate-300 px-2 text-xs hover:border-slate-500 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
const inputClass='h-9 w-full min-w-0 border border-slate-300 bg-transparent px-2 text-sm dark:border-[#2e3a4a]'
const cell='break-words border-b border-slate-200 px-2 py-3 align-top dark:border-[#26303d]'
const muted='text-slate-600 dark:text-slate-400'
type Settings=Awaited<ReturnType<typeof readSettlementSettings>>
type Rule=SettlementRule&{has_history?:number}
type Draft={name:string;rule_type:string;sourceCodes:string[];target_account_code:string;voucher_word_id:string;summary_template:string;priority:number;is_enabled:number}
const emptyDraft=():Draft=>({name:'',rule_type:'profit_loss',sourceCodes:[],target_account_code:'',voucher_word_id:'',summary_template:'结转{账期}',priority:10,is_enabled:0})
const ruleTypes=settlementRuleTypes as Record<string,string>
const typeName=(value:string)=>ruleTypes[value]||value

export function SettlementRuleWorkspace(){
  const companyId=useCompanyStore(state=>state.selectedCompanyId)||(isTauri?null:'browser-preview-company')
  const company=useCompanyStore(state=>state.companies.find(row=>row.id===companyId))
  const collection=useScopedCollection<Settings>(companyId||'',async()=>[await readSettlementSettings(companyId,invoke)],Boolean(companyId))
  const data=collection.rows[0];const rules=(data?.rules||[]) as Rule[];const ready=collection.ready
  const [keyword,setKeyword]=useState('');const [kind,setKind]=useState('all');const [status,setStatus]=useState('all');const [page,setPage]=useState(1);const [pageSize,setPageSize]=useState(20)
  const [viewId,setViewId]=useState('');const [editing,setEditing]=useState<{id:string|null}|null>(null);const [draft,setDraft]=useState<Draft>(emptyDraft)
  const [sourceCandidate,setSourceCandidate]=useState('');const [sourceIssue,setSourceIssue]=useState('')
  const [confirmation,setConfirmation]=useState<{id:string;kind:'toggle'|'delete'}|null>(null);const [acknowledged,setAcknowledged]=useState(false)
  const [busy,setBusy]=useState(false);const [failure,setFailure]=useState<string|null>(null);const [notice,setNotice]=useState('')
  useEffect(()=>{setKeyword('');setKind('all');setStatus('all');setPage(1);setViewId('');setEditing(null);setConfirmation(null);setBusy(false);setFailure(null);setNotice('');setSourceCandidate('');setSourceIssue('')},[companyId])
  useEffect(()=>setPage(1),[keyword,kind,status])
  const subjects=selectableAccountSubjects(data?.accounts||[],companyId)
  const viewing=rules.find(row=>row.id===viewId);const existing=rules.find(row=>row.id===editing?.id);const actionRule=rules.find(row=>row.id===confirmation?.id)
  const locked=Boolean(existing&&ruleHasHistory(existing,data?.vouchers))
  const sourceCodes=(row:Rule)=>{try{return parseSettlementSources(row.source_formula)}catch{return null}}
  const sourceLabel=(row:Rule)=>row.rule_type==='profit_loss'?'启用的损益类结构末级科目':sourceCodes(row)?.join('、')||row.source_formula||'未配置'
  const accountName=(value:string|null)=>{const code=resolveSettlementTarget(value,data?.accounts||[]);const account=data?.accounts.find(row=>row.code===code);return account?code+' · '+account.name:(value||'未配置')}
  const filtered=rules.filter(row=>(kind==='all'||row.rule_type===kind)&&(status==='all'||row.is_enabled===Number(status))&&[row.name,typeName(row.rule_type),row.source_formula,accountName(row.target_account_code),row.summary_template].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const pagination=paginateOperationalRows(filtered,page,pageSize)
  const refresh=()=>{setViewId('');setEditing(null);setConfirmation(null);setNotice('');void collection.refresh()}
  const openEditor=(row:Rule|null)=>{
    setFailure(null);setSourceCandidate('');setSourceIssue('')
    if(row){
      let sources:string[]=[]
      try{sources=row.rule_type==='profit_loss'?[]:parseSettlementSources(row.source_formula)}catch(error){setSourceIssue(documentErrorMessage(error))}
      setDraft({name:row.name,rule_type:row.rule_type,sourceCodes:sources,target_account_code:resolveSettlementTarget(row.target_account_code,data?.accounts||[]),voucher_word_id:row.voucher_word_id||'',summary_template:row.summary_template||'',priority:row.priority,is_enabled:row.is_enabled})
    }else setDraft({...emptyDraft(),priority:Math.min(9999,Math.max(0,...rules.map(row=>row.priority))+10)})
    setEditing({id:row?.id||null})
  }
  const payload=(row:ReturnType<typeof validateSettlementRuleInput>)=>({...row,source_formula:row.source_formula||'',target_account_code:row.target_account_code||'',voucher_word_id:row.voucher_word_id||'',summary_template:row.summary_template||''})
  const checkReply=(row:Rule,input:ReturnType<typeof validateSettlementRuleInput>,id?:string)=>{
    validateSettlementRules([row],companyId)
    const sameDefinition=(['rule_type','source_formula','target_account_code','voucher_word_id','summary_template'] as const).every(key=>(row[key]??null)===(input[key]??null))
    if((id&&row.id!==id)||row.name!==input.name||row.is_enabled!==input.is_enabled||row.priority!==input.priority||!sameDefinition||![0,1].includes(row.has_history??-1))throw new Error('结转规则保存响应与提交内容不一致，请重新读取')
  }
  const save=async(event:FormEvent)=>{
    event.preventDefault();if(!ready||!data||!companyId||busy||!editing)return
    const stamp=collection.captureScope();setBusy(true);setFailure(null)
    try{
      const raw=locked?{...existing,name:draft.name,priority:draft.priority,is_enabled:draft.is_enabled}:{...existing,id:editing.id||undefined,company_id:companyId,name:draft.name,rule_type:draft.rule_type,source_formula:draft.rule_type==='profit_loss'?null:JSON.stringify(draft.sourceCodes),target_account_code:draft.target_account_code,voucher_word_id:draft.voucher_word_id,summary_template:draft.summary_template,priority:draft.priority,is_enabled:draft.is_enabled}
      const input=validateSettlementRuleInput(raw,companyId,data,existing||null)
      const row=await invoke<Rule>(existing?'update_settlement_rule':'create_settlement_rule',{input:payload(input)})
      checkReply(row,input,existing?.id)
      if(collection.isCurrent(stamp)){setEditing(null);setNotice(row.name+' 已保存；没有生成或审核凭证。');await collection.refresh()}
    }catch(error){if(collection.isCurrent(stamp))setFailure(documentErrorMessage(error))}
    finally{if(collection.isCurrent(stamp))setBusy(false)}
  }
  const execute=async(event:FormEvent)=>{
    event.preventDefault();if(!ready||!data||!companyId||!confirmation||!actionRule||busy||!acknowledged)return
    const stamp=collection.captureScope();setBusy(true);setFailure(null)
    try{
      if(confirmation.kind==='delete'){
        if(ruleHasHistory(actionRule,data.vouchers))throw new Error('规则已有历史凭证，不能删除')
        await invoke('delete_settlement_rule',{id:actionRule.id,companyId})
      }else{
        const input=validateSettlementRuleInput({...actionRule,is_enabled:actionRule.is_enabled===1?0:1},companyId,data,actionRule)
        checkReply(await invoke<Rule>('update_settlement_rule',{input:payload(input)}),input,actionRule.id)
      }
      if(collection.isCurrent(stamp)){setConfirmation(null);setNotice(actionRule.name+' 已'+(confirmation.kind==='delete'?'删除':actionRule.is_enabled===1?'停用':'启用')+'。');await collection.refresh()}
    }catch(error){if(collection.isCurrent(stamp))setFailure(documentErrorMessage(error))}
    finally{if(collection.isCurrent(stamp))setBusy(false)}
  }
  const ask=(row:Rule,kind:'toggle'|'delete')=>{setConfirmation({id:row.id,kind});setAcknowledged(false);setFailure(null)}
  const actions=(row:Rule)=><div className="flex flex-wrap justify-end gap-2">
    <button type="button" aria-label={'查看规则 '+row.name} title="查看规则原始定义" disabled={busy} className={button+' w-8 px-0'} onClick={()=>setViewId(row.id)}><Eye className="h-3.5 w-3.5"/></button>
    <button type="button" aria-label={'编辑规则 '+row.name} title={ruleHasHistory(row,data?.vouchers)?'已有历史凭证，仅可维护名称、顺序和启停':'编辑规则'} disabled={busy} className={button+' w-8 px-0'} onClick={()=>openEditor(row)}><FilePenLine className="h-3.5 w-3.5"/></button>
    <button type="button" aria-label={(row.is_enabled===1?'停用规则 ':'启用规则 ')+row.name} title={row.is_enabled===1?'停用后续执行':'启用须核验来源和目标科目'} disabled={busy} className={button+' w-8 px-0'} onClick={()=>ask(row,'toggle')}><Power className="h-3.5 w-3.5"/></button>
    <button type="button" aria-label={'删除规则 '+row.name} title={ruleHasHistory(row,data?.vouchers)?'已有历史凭证，只能停用，不能删除':'删除未使用规则'} disabled={busy||ruleHasHistory(row,data?.vouchers)} className={button+' w-8 px-0'} onClick={()=>ask(row,'delete')}><Trash2 className="h-3.5 w-3.5"/></button>
  </div>
  return <main data-operational-export-root className="@container min-h-full min-w-0 bg-white text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">结转规则</h1><p className={'mt-1 break-words text-xs '+muted}>{company?.name||'未选择账套'} · 账套级规则定义</p></div><div className="flex max-w-full flex-wrap gap-2"><button type="button" aria-label="刷新结转规则" title="重新读取规则和科目" className={button+' w-8 px-0'} disabled={busy} onClick={refresh}><RefreshCw className="h-3.5 w-3.5"/></button><OperationalExportActions sourceResource="ledger" title="结转规则定义" companyName={company?.name} exportHeaders={['执行顺序','规则名称','类型','来源口径','目标科目','凭证字','摘要模板','状态','历史凭证关联']} exportRows={filtered.map(row=>[row.priority,row.name,typeName(row.rule_type),sourceLabel(row),accountName(row.target_account_code),data?.words.find(word=>word.id===row.voucher_word_id)?.word_name||(!row.voucher_word_id?'自动选取启用凭证字':row.voucher_word_id),row.summary_template||'按规则名称生成',row.is_enabled===1?'启用':'停用',ruleHasHistory(row,data?.vouchers)?'已关联':'未关联'])} exportColumnFormats={{'执行顺序':'0'}} disabled={!ready||busy}/><Link to="/period-closing" className={button}>期末结转</Link><button type="button" className={button+' bg-[#145369] text-white hover:bg-[#0f4052]'} disabled={!ready||busy} onClick={()=>openEditor(null)}><Plus className="h-3.5 w-3.5"/>新增规则</button></div></header>
    {notice&&<p role="status" className="border-b border-slate-200 p-3 text-sm dark:border-[#26303d]">{notice}</p>}
    {collection.error&&<p role="alert" className="break-words p-3 text-sm text-red-700 dark:text-red-300">{documentErrorMessage(collection.error)}</p>}
    <dl className="grid grid-cols-2 divide-x divide-slate-200 border-b border-slate-200 sm:grid-cols-4 dark:divide-[#26303d] dark:border-[#26303d]">{[['全部规则',ready?rules.length+' 条':'—'],['启用',ready?rules.filter(row=>row.is_enabled===1).length+' 条':'—'],['停用',ready?rules.filter(row=>row.is_enabled===0).length+' 条':'—'],['已有历史凭证',ready?rules.filter(row=>ruleHasHistory(row,data?.vouchers)).length+' 条':'—']].map(([name,value])=><div key={name} className="min-w-0 p-3"><dt className={'text-xs '+muted}>{name}</dt><dd className="mt-1 break-words text-sm font-semibold tabular-nums">{value}</dd></div>)}</dl>
    {!companyId?<p className="p-6 text-sm">请选择账套。</p>:collection.loading?<p className="p-6 text-sm">正在读取规则、凭证字和真实科目...</p>:null}
    {ready&&<><div className="flex flex-wrap gap-2 border-b border-slate-200 p-3 dark:border-[#26303d]"><input aria-label="搜索结转规则" placeholder="规则、科目或摘要" className={inputClass+' flex-[1_1_16rem]'} value={keyword} onChange={event=>setKeyword(event.target.value)}/><select aria-label="筛选结转类型" className={inputClass+' max-w-48'} value={kind} onChange={event=>setKind(event.target.value)}><option value="all">全部类型</option>{Object.entries(ruleTypes).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select><select aria-label="筛选规则状态" className={inputClass+' max-w-32'} value={status} onChange={event=>setStatus(event.target.value)}><option value="all">全部状态</option><option value="1">启用</option><option value="0">停用</option></select></div>
      {filtered.length?<><table aria-label="结转规则清单" className="hidden w-full table-fixed text-left text-xs @[65rem]:table"><colgroup>{['7%','23%','32%','14%','24%'].map((width,index)=><col key={index} style={{width}}/>)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['顺序','规则 / 类型','取数口径 / 目标科目','状态 / 历史','操作'].map(name=><th scope="col" key={name} className={cell}>{name}</th>)}</tr></thead><tbody>{pagination.rows.map(row=><tr key={row.id}><td className={cell+' tabular-nums'}>{row.priority}</td><td className={cell}><button type="button" aria-label={'查看定义 '+row.name} onClick={()=>setViewId(row.id)} className="break-words text-left font-semibold text-[#145369] hover:underline dark:text-[#67c6df]">{row.name}</button><p className={'mt-2 '+muted}>{typeName(row.rule_type)}</p></td><td className={cell}><p>{sourceLabel(row)}</p><p className={'mt-2 '+muted}>目标 {accountName(row.target_account_code)}</p></td><td className={cell}><p>{row.is_enabled===1?'启用':'停用'}</p><p className={'mt-2 '+muted}>{ruleHasHistory(row,data?.vouchers)?'历史定义锁定':'尚未关联凭证'}</p></td><td className={cell}>{actions(row)}</td></tr>)}</tbody></table><div className="divide-y divide-slate-200 @[65rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row=><article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="min-w-0 break-words font-semibold">{row.priority} · {row.name}</h2><span>{row.is_enabled===1?'启用':'停用'}</span></div><p className={'mt-2 '+muted}>{typeName(row.rule_type)} · {ruleHasHistory(row,data?.vouchers)?'历史定义锁定':'尚未关联凭证'}</p><p className="mt-3 break-words">来源 {sourceLabel(row)}</p><p className="mt-2 break-words">目标 {accountName(row.target_account_code)}</p><div className="mt-3">{actions(row)}</div></article>)}</div></>:<p className="p-6 text-sm">当前筛选没有结转规则。</p>}
      <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={setPageSize}/>
    </>}
    <details className="border-t border-slate-200 p-3 text-xs dark:border-[#26303d]"><summary className="cursor-pointer">规则与日志</summary><p className={'mt-2 max-w-[75ch] leading-6 '+muted}>执行顺序越小越先处理。损益规则按实际损益类末级科目取数；其他类型按人工选择的来源科目净发生额结转，不执行折旧政策、税费测算或任意算式。来源与目标必须是启用的结构末级科目。规则保存不会自动生成或过账结转凭证；已有历史凭证的规则不改写会计定义，停用也不撤销历史凭证。</p><Link to="/settings/audit-log" className="mt-2 inline-block text-[#145369] underline dark:text-[#67c6df]">系统操作日志</Link></details>
    {viewing&&ready&&<DocumentDialog title={viewing.name+' · 规则定义'} label="结转规则详情" width="max-w-3xl" onClose={()=>setViewId('')}><dl className="grid grid-cols-2 gap-5 p-4 text-sm">{[['规则名称',viewing.name],['结转类型',typeName(viewing.rule_type)],['执行顺序',String(viewing.priority)],['状态',viewing.is_enabled===1?'启用':'停用'],['来源口径',sourceLabel(viewing)],['目标科目',accountName(viewing.target_account_code)],['摘要模板',viewing.summary_template||'按规则名称生成'],['凭证字',data?.words.find(word=>word.id===viewing.voucher_word_id)?.word_name||(!viewing.voucher_word_id?'自动选取启用凭证字':viewing.voucher_word_id)],['历史关联',ruleHasHistory(viewing,data?.vouchers)?'已有凭证，会计定义锁定':'尚未关联凭证']].map(([name,value])=><div key={name} className="min-w-0"><dt className={'text-xs '+muted}>{name}</dt><dd className="mt-1 break-words tabular-nums">{value}</dd></div>)}</dl></DocumentDialog>}
    {editing&&ready&&data&&<DocumentDialog title={existing?'编辑 '+existing.name:'新增结转规则'} label="结转规则编辑" width="max-w-3xl" busy={busy} onClose={()=>setEditing(null)}><form onSubmit={save}>{failure&&<p role="alert" className="break-words p-3 text-sm text-red-700 dark:text-red-300">{failure}</p>}<fieldset disabled={busy} className="grid min-w-0 gap-4 p-4 sm:grid-cols-2"><label className="min-w-0 text-xs">规则名称<input aria-label="规则名称" required maxLength={100} className={inputClass+' mt-1'} value={draft.name} onChange={event=>setDraft({...draft,name:event.target.value})}/></label><label className="min-w-0 text-xs">执行顺序<input aria-label="执行顺序" required type="number" min="0" max="9999" step="1" className={inputClass+' mt-1'} value={draft.priority} onChange={event=>setDraft({...draft,priority:Number(event.target.value)})}/></label><label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={draft.is_enabled===1} onChange={event=>setDraft({...draft,is_enabled:event.target.checked?1:0})}/>启用规则</label></fieldset>
      {locked&&<p className={'border-y border-slate-200 px-4 py-3 text-xs leading-6 dark:border-[#26303d] '+muted}>已有历史凭证，会计定义锁定；仅可修改名称、执行顺序和启停。新政策需新建规则。</p>}
      <fieldset disabled={busy||locked} className="grid min-w-0 gap-4 p-4 sm:grid-cols-2"><label className="min-w-0 text-xs">结转类型<select aria-label="规则结转类型" className={inputClass+' mt-1'} value={draft.rule_type} onChange={event=>{setDraft({...draft,rule_type:event.target.value});setSourceCandidate('')}}>{Object.entries(ruleTypes).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></label><div className="min-w-0 text-xs"><p>目标科目</p><VoucherAccountCombobox compact label="规则目标科目" value={draft.target_account_code} accountName={data.accounts.find(row=>row.code===draft.target_account_code)?.name} options={subjects} onChange={code=>setDraft({...draft,target_account_code:code})}/></div>
        {draft.rule_type!=='profit_loss'&&<div className="min-w-0 sm:col-span-2"><p className="text-xs">来源科目</p>{sourceIssue&&<p className="mt-2 break-words text-xs text-red-700 dark:text-red-300">{sourceIssue}；原值：{existing?.source_formula}</p>}<div className="mt-1 flex min-w-0 items-end gap-2"><div className="min-w-0 flex-1"><VoucherAccountCombobox compact label="添加规则来源科目" value={sourceCandidate} options={subjects.filter(row=>row.code!==draft.target_account_code&&!draft.sourceCodes.includes(row.code))} onChange={setSourceCandidate}/></div><button type="button" aria-label="添加来源科目" title="添加选中的实际来源科目" className={button+' h-9 w-9 px-0'} disabled={!sourceCandidate} onClick={()=>{setDraft({...draft,sourceCodes:[...draft.sourceCodes,sourceCandidate]});setSourceCandidate('');setSourceIssue('')}}><Plus className="h-4 w-4"/></button></div><ul className="mt-2 divide-y divide-slate-200 dark:divide-[#26303d]">{draft.sourceCodes.map(code=><li key={code} className="flex min-w-0 items-center justify-between gap-3 py-2 text-xs"><span className="min-w-0 break-words">{accountName(code)}</span><button type="button" title="移除来源科目" aria-label={'移除来源科目 '+code} className={button+' w-8 px-0'} onClick={()=>setDraft({...draft,sourceCodes:draft.sourceCodes.filter(value=>value!==code)})}><X className="h-3.5 w-3.5"/></button></li>)}</ul></div>}
        <label className="min-w-0 text-xs">凭证字<select aria-label="规则凭证字" className={inputClass+' mt-1'} value={draft.voucher_word_id} onChange={event=>setDraft({...draft,voucher_word_id:event.target.value})}><option value="">自动选取启用凭证字</option>{draft.voucher_word_id&&!data.words.some(word=>word.id===draft.voucher_word_id)&&<option value={draft.voucher_word_id} disabled>历史原值：{draft.voucher_word_id}</option>}{data.words.filter(word=>word.is_enabled===1||word.id===draft.voucher_word_id).map(word=><option key={word.id} value={word.id} disabled={word.is_enabled!==1}>{word.word_name}{word.is_enabled!==1?'（已停用）':''}</option>)}</select></label><label className="min-w-0 text-xs">摘要模板<input aria-label="规则摘要模板" maxLength={500} className={inputClass+' mt-1'} value={draft.summary_template} onChange={event=>setDraft({...draft,summary_template:event.target.value})}/></label>
      </fieldset><footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-4 dark:border-[#26303d]"><button type="button" className={button} disabled={busy} onClick={()=>setEditing(null)}>取消</button><button type="submit" className={button+' bg-[#145369] text-white hover:bg-[#0f4052]'} disabled={busy}><FilePenLine className="h-3.5 w-3.5"/>{busy?'保存中...':'保存规则'}</button></footer></form></DocumentDialog>}
    {confirmation&&actionRule&&ready&&<DocumentDialog title={(confirmation.kind==='delete'?'删除':actionRule.is_enabled===1?'停用':'启用')+' '+actionRule.name} label="规则变更确认" width="max-w-xl" busy={busy} onClose={()=>setConfirmation(null)}><form onSubmit={execute}>{failure&&<p role="alert" className="break-words p-3 text-sm text-red-700 dark:text-red-300">{failure}</p>}<fieldset disabled={busy} className="min-w-0 space-y-4 p-4 text-sm"><p>{actionRule.name}</p><p>{confirmation.kind==='delete'?'只删除未关联凭证的规则，不删除任何凭证。':'变更规则后续执行状态，不撤销或改写历史凭证。'}</p><label className="flex items-start gap-2"><input type="checkbox" className="mt-1 shrink-0" checked={acknowledged} onChange={event=>setAcknowledged(event.target.checked)}/>确认此规则变更</label></fieldset><footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-4 dark:border-[#26303d]"><button type="button" className={button} disabled={busy} onClick={()=>setConfirmation(null)}>取消</button><button type="submit" className={button+' bg-[#145369] text-white hover:bg-[#0f4052]'} disabled={!acknowledged||busy}>{busy?'处理中...':'确认变更'}</button></footer></form></DocumentDialog>}
  </main>
}
