import { confirmAction } from '../../components/ui/ConfirmDialog'
import { Check, Eye, FilePenLine, FileSpreadsheet, ListChecks, Plus, RefreshCw, Send, Settings2, Upload } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { DetailDrawer } from '../../components/ui/DetailDrawer'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { TaxAutoCollectionDialog } from '../../components/operations/TaxAutoCollectionDialog'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { TaxRules, TaxTaskDocument, taxButton, taxCell, taxInput, taxMuted, taxNumber } from '../../components/operations/TaxTaskDocument'
import { automationApi, type AdapterAuthorization, type OperationAuditLog, type TaxDeclarationTask } from '../../lib/api'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { assertLocalFileWithinLimit, MAX_STRUCTURED_IMPORT_FILE_BYTES } from '../../lib/fileLimits'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { assertTaxSnapshotCurrent, canConfirmTaxTask, canEditTaxTask, parseTaxImportRows, receiptTime, taxAmountTotals, taxCollectionLabel, taxDraftInput, taxImportHeaders, taxPaymentLabel, taxStage, taxValidationLabel, validateTaxTasks } from '../../lib/taxWorkflow.js'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useTaxData } from '../../lib/useTaxData'
import { exportRowsToXlsx } from '../../lib/xlsxExport'
import { useAuthStore } from '../../stores/authStore'

type TaxInput=Parameters<typeof automationApi.upsertTaxDeclarationTask>[0]
type Draft={taxType:string;formName:string;collectStatus:string;validationStatus:string;sourceSnapshot:string;taxableAmount:string;deductionAmount:string;payableAmount:string;riskCount:string}
type ExternalAction={kind:'submit'|'sync';rows:TaxDeclarationTask[];authorization:AdapterAuthorization}
const emptyDraft=():Draft=>({taxType:'',formName:'',collectStatus:'not_collected',validationStatus:'pending',sourceSnapshot:'',taxableAmount:'0',deductionAmount:'0',payableAmount:'0',riskCount:'0'})
const taskDraft=(row:TaxDeclarationTask):Draft=>({taxType:row.taxType,formName:row.formName,collectStatus:row.collectStatus==='已取数'?'collected':row.collectStatus==='未取数'?'not_collected':row.collectStatus,validationStatus:({校验通过:'passed',待确认:'pending',需复核:'review_required'} as Record<string,string>)[row.validationStatus]||row.validationStatus,sourceSnapshot:row.sourceSnapshot||'',taxableAmount:String(row.taxableAmount),deductionAmount:String(row.deductionAmount),payableAmount:String(row.payableAmount),riskCount:String(row.riskCount)})
const identity=(row:{taxType:string;formName:string})=>JSON.stringify([row.taxType,row.formName])
const capabilities=(value:string|null)=>{try{const parsed=JSON.parse(value||'[]');if(Array.isArray(parsed))return parsed.filter(item=>typeof item==='string')}catch{}return(value||'').split(/[\s,，;；|]+/).filter(Boolean)}
const labelFor=(kind:'submit'|'sync')=>kind==='submit'?'提交税局':'同步回执'

export function TaxWorkspace(){
  const data=useTaxData()
  const userId=useAuthStore(state=>state.user?.id)||'preview'
  const columnStorageKey='accounting-tax-workspace-columns-v2:'+userId+':'+(data.companyId||'none')
  const [params,setParams]=useSearchParams()
  const [keyword,setKeyword]=useState('');const [taxType,setTaxType]=useState('');const [stage,setStage]=useState('');const [onlyRisk,setOnlyRisk]=useState(false)
  const [page,setPage]=useState(1);const [pageSize,setPageSize]=useState(20);const [selected,setSelected]=useState<Set<string>>(new Set())
  const [autoCollection, setAutoCollection] = useState<string | null>(null)
  const [viewId,setViewId]=useState('');const [editing,setEditing]=useState<TaxDeclarationTask|null|undefined>(undefined);const [draft,setDraft]=useState<Draft>(emptyDraft)
  const [busy,setBusy]=useState(false);const [notice,setNotice]=useState('');const [failure,setFailure]=useState('');const [ack,setAck]=useState(false)
  const [confirming,setConfirming]=useState<TaxDeclarationTask[]|null>(null);const [external,setExternal]=useState<ExternalAction|null>(null)
  const [importing,setImporting]=useState<TaxInput[]|null>(null);const [importName,setImportName]=useState('');const fileInput=useRef<HTMLInputElement>(null)
  const [columnSettings,setColumnSettings]=useState(false);const [columns,setColumns]=useState({amounts:true,channel:true,version:true})
  useEffect(()=>{
    setColumns({amounts:true,channel:true,version:true})
    try{
      const raw=window.localStorage.getItem(columnStorageKey)
      if(raw){const value=JSON.parse(raw);if(!value||typeof value!=='object'||['amounts','channel','version'].some(key=>typeof value[key]!=='boolean'))throw new Error('显示列配置无效');setColumns(value)}
      else{const legacy=JSON.parse(window.localStorage.getItem('accounting_tax_workspace_columns_v1:'+data.companyId)||'null');if(Array.isArray(legacy?.visibleKeys))setColumns({amounts:['sales','deduction','payable'].some(key=>legacy.visibleKeys.includes(key)),channel:true,version:true})}
    }catch(error){setNotice('显示列读取失败：'+documentErrorMessage(error))}
  },[columnStorageKey,data.companyId])
  const saveColumns=()=>{
    try{
      const raw=JSON.parse(window.localStorage.getItem(columnStorageKey)||'{}')
      if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('原显示列配置无效')
      window.localStorage.setItem(columnStorageKey,JSON.stringify({...raw,...columns}));setColumnSettings(false)
    }catch(error){setFailure('保存显示列失败：'+documentErrorMessage(error))}
  }
  const initialDraft=useRef('');const initialScope=useRef(data.key)
  useEffect(()=>{if(initialScope.current!==data.key){initialScope.current=data.key;setParams({}, {replace:true})}setKeyword('');setTaxType('');setStage('');setOnlyRisk(false);setPage(1);setSelected(new Set());setViewId('');setEditing(undefined);setAutoCollection(null);setConfirming(null);setExternal(null);setImporting(null);setBusy(false);setNotice('');setFailure('');setAck(false);setColumnSettings(false)},[data.key])
  useEffect(()=>{setPage(1);setSelected(new Set())},[keyword,taxType,stage,onlyRisk])
  const adapters=useScopedCollection<AdapterAuthorization>(data.key,async()=>{const result=await automationApi.getAdapterAuthorizations({companyId:data.companyId!,adapterType:'tax'});if(!result.success||!Array.isArray(result.data))throw new Error(result.error||'税务渠道读取失败');if(result.data.some(row=>row.companyId!==data.companyId||row.adapterType!=='tax'))throw new Error('税务渠道不属于当前账套');return result.data},Boolean(data.companyId&&data.period))
  const logs=useScopedCollection<OperationAuditLog>(data.key,async()=>{const result=await automationApi.getOperationAuditLogs({companyId:data.companyId!});if(!result.success||!Array.isArray(result.data))throw new Error(result.error||'税务日志读取失败');if(result.data.some(row=>row.companyId!==data.companyId))throw new Error('税务日志归属无效');return result.data.filter(row=>row.moduleName.startsWith('税务申报'))},Boolean(data.companyId&&data.period))
  const filtered=data.tasks.filter(row=>(!taxType||row.taxType===taxType)&&(!stage||row.declarationStatus===stage)&&(!onlyRisk||row.riskCount>0||['failed','review_required'].includes(row.validationStatus))&&[row.taxType,row.formName,row.sourceSnapshot,row.adapterCode,row.receiptNo,taxStage(row)].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const pagination=paginateOperationalRows(filtered,page,pageSize)
  const selectedRows=filtered.filter(row=>selected.has(row.id))
  const currentPageSelected=pagination.rows.length>0&&pagination.rows.every(row=>selected.has(row.id))
  const viewing=data.tasks.find(row=>row.id===(params.get('task')||viewId))
  const totals=taxAmountTotals(data.tasks)
  const ready=data.ready&&!busy
  const taxTypes=[...new Set(data.tasks.map(row=>row.taxType))]
  const showTask=(row:TaxDeclarationTask)=>{setViewId(row.id);setParams({task:row.id},{replace:true})}
  const closeTask=()=>{setViewId('');setParams({},{replace:true})}
  const refresh=async()=>{if(busy)return;closeTask();setNotice('');await data.refresh();await adapters.refresh();await logs.refresh()}
  const choose=(id:string,checked:boolean)=>setSelected(ids=>{const next=new Set(ids);checked?next.add(id):next.delete(id);return next})
  const choosePage=(checked:boolean)=>setSelected(ids=>{const next=new Set(ids);for(const row of pagination.rows)checked?next.add(row.id):next.delete(row.id);return next})
  const openEditor=(row:TaxDeclarationTask|null)=>{if(!ready||row&&!canEditTaxTask(row))return;const value=row?taskDraft(row):emptyDraft();setDraft(value);initialDraft.current=JSON.stringify(value);setEditing(row);setFailure('')}
  const closeEditor=async ()=>{if(!busy&&(JSON.stringify(draft)===initialDraft.current||await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的申报登记修改？' })))setEditing(undefined)}
  const changeDraft=(key:keyof Draft,value:string)=>setDraft(row=>({...row,[key]:value}))
  const freshTasks=async()=>{const result=await automationApi.getTaxDeclarationTasks(data.scope);if(!result.success||!result.data)throw new Error(result.error||'保存前读取事项失败');return validateTaxTasks(result.data,data.scope) as TaxDeclarationTask[]}
  const checkSaved=(row:TaxDeclarationTask,input:TaxInput,original?:TaxDeclarationTask|null)=>{
    validateTaxTasks([row],data.scope)
    if(original&&row.id!==original.id)throw new Error('保存回读事项标识不一致，请刷新核对')
    for(const key of ['taxType','formName','collectStatus','validationStatus','declarationStatus','taxableAmount','deductionAmount','payableAmount','riskCount'] as const)if(row[key]!==input[key])throw new Error('保存回读与登记内容不一致，请刷新核对，勿重复写入')
    if((row.sourceSnapshot||'')!==(input.sourceSnapshot||'')||(row.adapterCode||'')!==(input.adapterCode||'')||(row.receiptNo||'')!==(input.receiptNo||'')||(row.paymentNo||'')!==(input.paymentNo||''))throw new Error('保存回读丢失了原始来源或渠道/回执资料，请刷新核对')
  }
  const save=async(event:FormEvent)=>{
    event.preventDefault();if(!ready||editing===undefined)return
    const stamp=data.captureScope();const original=editing;setBusy(true);setFailure('')
    try{
      const input=taxDraftInput(draft,original,data.scope) as TaxInput
      const rows=await freshTasks();if(!data.isCurrent(stamp))return
      const current=rows.find(row=>identity(row)===identity(input))
      if(original)assertTaxSnapshotCurrent(original,current,data.scope);else if(current)throw new Error('此申报事项已存在，请编辑原记录')
      const response=await automationApi.upsertTaxDeclarationTask(input)
      if(!response.success||!response.data)throw new Error(response.error||'保存申报登记失败')
      checkSaved(response.data,input,original)
      if(data.isCurrent(stamp)){setEditing(undefined);setNotice(input.formName+'已保存本地登记，未提交税局。');await data.refresh();await logs.refresh()}
    }catch(error){if(data.isCurrent(stamp))setFailure(documentErrorMessage(error))}
    finally{if(data.isCurrent(stamp))setBusy(false)}
  }
  const requestConfirmation=(rows:TaxDeclarationTask[])=>{if(!ready||!rows.length)return;setConfirming(rows);setAck(false);setFailure('')}
  const confirm=async()=>{
    if(!ready||!confirming?.length||!ack||!data.companyId)return
    const stamp=data.captureScope();const targets=confirming;const successes=new Set<string>();const failures:string[]=[];setBusy(true);setFailure('')
    try{
      const fresh=await freshTasks();if(!data.isCurrent(stamp))return
      for(const row of targets){assertTaxSnapshotCurrent(row,fresh.find(item=>item.id===row.id),data.scope);if(!canConfirmTaxTask(row))throw new Error(row.formName+'未完成取数、校验或风险复核，或快照身份缺失')}
      for(const row of targets){
        if(!data.isCurrent(stamp))break
        const response=await automationApi.confirmTaxDeclarationTask({id:row.id,companyId:data.companyId})
        if(!response.success||!response.data){failures.push(row.formName+'：'+(response.error||'确认失败'));continue}
        try{validateTaxTasks([response.data],data.scope);if(response.data.id!==row.id||response.data.declarationStatus!=='confirmed'||response.data.snapshotVersion<=row.snapshotVersion)throw new Error('确认回读异常，请刷新核对，勿重复提交');successes.add(row.id)}catch(error){failures.push(row.formName+'：'+documentErrorMessage(error))}
      }
      if(data.isCurrent(stamp)){setSelected(ids=>new Set([...ids].filter(id=>!successes.has(id))));const remaining=targets.filter(row=>!successes.has(row.id));setConfirming(remaining.length?remaining:null);if(failures.length)setFailure('本地确认完成 '+successes.size+' 项，失败 '+failures.length+' 项。'+failures.join('；'));else setNotice('已完成 '+successes.size+' 项本地确认，尚未提交税局。');await data.refresh();await logs.refresh()}
    }catch(error){if(data.isCurrent(stamp))setFailure(documentErrorMessage(error))}
    finally{if(data.isCurrent(stamp))setBusy(false)}
  }
  const authorizationFor=(kind:'submit'|'sync',rows:TaxDeclarationTask[])=>{
    if(!adapters.ready||!rows.length||rows.some(row=>!row.adapterCode))return undefined
    const codes=new Set(rows.map(row=>row.adapterCode));if(codes.size!==1)return undefined
    if(rows.some(row=>!(kind==='submit'?['confirmed']:['submitted','completed','rejected']).includes(row.declarationStatus)))return undefined
    return adapters.rows.find(row=>row.adapterCode===rows[0].adapterCode&&row.authStatus==='authorized'&&(!row.expiresAt||Number.isFinite(Date.parse(row.expiresAt))&&Date.parse(row.expiresAt)>Date.now())&&capabilities(row.capabilityScope).some(value=>(kind==='submit'?['tax_submit','申报']:['tax_receipt_sync','receipt','回执']).includes(value)))
  }
  const requestExternal=(kind:'submit'|'sync')=>{const authorization=authorizationFor(kind,selectedRows);if(!ready||!authorization)return;setExternal({kind,rows:selectedRows,authorization});setAck(false);setFailure('')}
  const executeExternal=async()=>{
    if(!external||!ack||!ready||!data.companyId)return
    const stamp=data.captureScope();const pending=external;const successes=new Set<string>();const failures:string[]=[];setBusy(true);setFailure('')
    try{
      const fresh=await freshTasks();if(!data.isCurrent(stamp))return
      for(const row of pending.rows)assertTaxSnapshotCurrent(row,fresh.find(item=>item.id===row.id),data.scope)
      for(const row of pending.rows){
        if(!data.isCurrent(stamp))break
        const response=pending.kind==='submit'?await automationApi.submitTaxDeclarationTask({companyId:data.companyId,taskId:row.id,authorizationId:pending.authorization.id,submissionConfirmed:true}):await automationApi.syncTaxDeclarationReceipt({companyId:data.companyId,taskId:row.id,authorizationId:pending.authorization.id,syncConfirmed:true})
        if(!response.success||!response.data){failures.push(row.formName+'：'+(response.error||'渠道操作失败'));continue}
        try{validateTaxTasks([response.data],data.scope);if(response.data.id!==row.id||(pending.kind==='submit'?!['submitted','completed'].includes(response.data.declarationStatus):!['submitted','completed','rejected'].includes(response.data.declarationStatus)))throw new Error('渠道回读事项或状态不一致，请刷新核对，勿重复提交');for(const key of ['sourceSnapshot','taxableAmount','deductionAmount','payableAmount','riskCount','adapterCode','snapshotVersion','snapshotFingerprint'] as const)if(response.data[key]!==row[key])throw new Error('渠道回读改变了原确认快照，请刷新核对');successes.add(row.id)}catch(error){failures.push(row.formName+'：'+documentErrorMessage(error))}
      }
      if(data.isCurrent(stamp)){setSelected(ids=>new Set([...ids].filter(id=>!successes.has(id))));setExternal(null);setNotice(labelFor(pending.kind)+'：已完成 '+successes.size+' 项'+(failures.length?'，失败 '+failures.length+' 项，'+failures.join('；'):'')+'。结果以渠道返回记录为准，未发起付款。');await data.refresh();await adapters.refresh();await logs.refresh()}
    }catch(error){if(data.isCurrent(stamp))setFailure(documentErrorMessage(error))}
    finally{if(data.isCurrent(stamp))setBusy(false)}
  }
  const loadImport=async(event:React.ChangeEvent<HTMLInputElement>)=>{
    const file=event.target.files?.[0];event.target.value='';if(!file||!ready)return
    const stamp=data.captureScope();setBusy(true);setNotice('')
    try{if(!file.name.toLowerCase().endsWith('.xlsx'))throw new Error('初始化只支持.xlsx工作簿');assertLocalFileWithinLimit(file,MAX_STRUCTURED_IMPORT_FILE_BYTES,'申报初始化文件');const{readSheet}=await import('read-excel-file/browser');const rows=await readSheet(file);const inputs=parseTaxImportRows(rows,data.scope,data.tasks) as TaxInput[];if(data.isCurrent(stamp)){setImporting(inputs);setImportName(file.name);setAck(false);setFailure('')}}catch(error){if(data.isCurrent(stamp))setNotice(documentErrorMessage(error))}finally{if(data.isCurrent(stamp))setBusy(false)}
  }
  const saveImport=async()=>{
    if(!importing?.length||!ack||!ready)return
    const stamp=data.captureScope();const inputs=importing;const remaining:TaxInput[]=[];const failures:string[]=[];let completed=0;setBusy(true);setFailure('')
    try{
      const fresh=await freshTasks();if(!data.isCurrent(stamp))return
      for(const input of inputs){const original=data.tasks.find(row=>identity(row)===identity(input));const current=fresh.find(row=>identity(row)===identity(input));if(original)assertTaxSnapshotCurrent(original,current,data.scope);else if(current)throw new Error(input.formName+'已存在，请重新导入并复核')}
      for(const input of inputs){
        if(!data.isCurrent(stamp))break
        const response=await automationApi.upsertTaxDeclarationTask(input)
        try{if(!response.success||!response.data)throw new Error(response.error||'写入失败');checkSaved(response.data,input);completed++}catch(error){remaining.push(input);failures.push(input.formName+'：'+documentErrorMessage(error))}
      }
      if(data.isCurrent(stamp)){setImporting(remaining.length?remaining:null);if(failures.length)setFailure('本次已写入 '+completed+' 项，失败 '+remaining.length+' 项；重试仅处理下列剩余事项。'+failures.join('；'));else setNotice('初始化已写入 '+completed+' 项本地登记，未提交税局。');await data.refresh();await logs.refresh()}
    }catch(error){if(data.isCurrent(stamp))setFailure(documentErrorMessage(error))}
    finally{if(data.isCurrent(stamp))setBusy(false)}
  }
  const downloadTemplate=async()=>{
    if(!ready)return
    try{await exportRowsToXlsx({fileName:'税务申报初始化模板-'+data.period+'.xlsx',sheetName:'申报初始化',sheetRows:[['税务申报初始化模板'],['所属期',data.period],[],taxImportHeaders],columnWidths:taxImportHeaders.map(()=>({wch:22}))});setNotice('初始化模板已下载。')}catch(error){setNotice(documentErrorMessage(error))}
  }
  const autoCollectionKey = JSON.stringify([data.key, userId, data.company?.tax_type, data.company?.accounting_system])
  const exportStamp=data.captureScope()
  const exportNotice=(message:string)=>{if(data.isCurrent(exportStamp))setNotice(message)}
  const recordExportFailure=async(format:'Excel'|'PDF'|'打印预览',error:unknown)=>{
    const result=await automationApi.writeOperationAuditLog({companyId:data.companyId!,moduleName:'税务申报',action:'导出'+format+'登记失败',objectRef:data.period+'｜本地申报快照登记',riskLevel:'medium',result:'failed',detail:String(error)})
    if(!result.success)throw new Error(result.error||'失败日志记录失败')
    if(data.isCurrent(exportStamp))await logs.refresh()
  }
  const exportHeaders=['税种','申报表','所属期','取数状态','校验状态','事项状态','计税依据登记','抵扣/减免登记','应缴金额登记','风险项','来源快照','渠道代码','本地确认人','本地确认时间','快照版本','任务指纹','回执号码','回执收取时间','缴款状态','缴款书号码']
  const exportRows=filtered.map(row=>[row.taxType,row.formName,row.period,taxCollectionLabel(row),taxValidationLabel(row),taxStage(row),row.taxableAmount,row.deductionAmount,row.payableAmount,row.riskCount,row.sourceSnapshot||'未记录',row.adapterCode||'未关联',row.confirmedBy||'未记录',row.confirmedAt||'未记录',row.snapshotVersion,row.snapshotFingerprint||'未生成',row.receiptNo||'未记录',receiptTime(row),taxPaymentLabel(row),row.paymentNo||'未记录'])
  const actions=(row:TaxDeclarationTask)=><div className="flex flex-wrap justify-end gap-2"><button type="button" title="只读查看申报事项" aria-label={'查看申报事项 '+row.formName} className={taxButton+' w-8 px-0'} disabled={busy} onClick={()=>showTask(row)}><Eye className="h-3.5 w-3.5"/></button><button type="button" title="编辑本地取数登记" aria-label={'编辑申报事项 '+row.formName} className={taxButton+' w-8 px-0'} disabled={!ready||!canEditTaxTask(row)} onClick={()=>openEditor(row)}><FilePenLine className="h-3.5 w-3.5"/></button><button type="button" title="确认当前快照，不提交税局" aria-label={'本地确认 '+row.formName} className={taxButton+' w-8 px-0'} disabled={!ready||!canConfirmTaxTask(row)} onClick={()=>requestConfirmation([row])}><Check className="h-3.5 w-3.5"/></button></div>
  const displayColumns=4+Number(columns.amounts)+Number(columns.channel)
  return <main data-operational-export-root className="@container min-w-0 rounded-lg border border-slate-200/90 bg-white text-slate-900 dark:border-[#26303d] dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-1.5 dark:border-[#26303d]"><div className="flex min-w-0 flex-wrap items-baseline gap-x-2"><h1 className="text-base font-semibold">税务申报</h1><p className={'break-words text-xs '+taxMuted}>{data.company?.name||'未选择账套'}{data.current?.status==='closed'?' · 会计期间已结账':''}</p></div><div className="flex max-w-full flex-wrap gap-2"><button type="button" title="重新读取当前事项，不重建快照" aria-label="刷新事项" onClick={()=>void refresh()} disabled={busy} className={taxButton+' w-8 px-0'}><RefreshCw className="h-3.5 w-3.5"/></button><TaxRules toolbar><p>刷新不重建快照。本地确认保留原取数、渠道和风险登记。</p><p>渠道授权：{adapters.error?'读取失败，渠道操作禁用':adapters.ready?adapters.rows.length+' 条登记':'未读取'}。{adapters.error&&documentErrorMessage(adapters.error)}</p>{logs.error?<p role="alert">税务日志读取失败：{documentErrorMessage(logs.error)}</p>:<ul className="divide-y divide-slate-200 dark:divide-[#26303d]">{logs.rows.filter(row=>data.tasks.some(task=>row.objectRef?.includes(task.id))||row.objectRef?.includes(data.period)).slice(0,10).map(row=><li key={row.id} className="py-2"><p>{row.action} · {row.result} · {row.operator||'未记录操作者'} · {row.createdAt}</p><p className="break-words">{row.detail||row.objectRef||'未记录详情'}</p></li>)}</ul>}</TaxRules><OperationalExportActions sourceResource="tax" title="本地申报快照登记" companyName={data.company?.name} periodLabel={data.period} exportHeaders={exportHeaders} exportRows={exportRows} exportColumnFormats={{'风险项':'0','快照版本':'0'}} disabled={!data.ready||busy} key={data.key} onNotice={exportNotice} onFailure={recordExportFailure}/><button type="button" className={taxButton} disabled={!ready||!data.company||!data.current||Boolean(viewing)} onClick={()=>setAutoCollection(autoCollectionKey)}><ListChecks className="h-3.5 w-3.5"/>账表自动取数</button><Link to="/settings/tax-adapters" className="inline-flex h-8 items-center px-2 text-xs text-[#145369] hover:underline dark:text-[#67c6df]">授权中心</Link><button type="button" className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50" disabled={!ready} onClick={()=>openEditor(null)}><Plus className="h-3.5 w-3.5"/>新增事项</button></div></header>
    {notice&&<p role="status" className="break-words border-b border-slate-200 px-4 py-2 text-sm dark:border-[#26303d]">{notice}</p>}
    {(data.error||data.scopeError)&&<p role="alert" className="break-words px-4 py-3 text-sm text-red-700 dark:text-red-300">{documentErrorMessage(data.error||data.scopeError)}</p>}
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-0.5 dark:border-[#26303d]"><label className="grid min-w-0 flex-1 gap-1 text-xs"><span className="sr-only">搜索事项</span><input aria-label="搜索申报事项" placeholder="税种 / 表单 / 来源 / 渠道" value={keyword} onChange={event=>setKeyword(event.target.value)} className={taxInput}/></label><label className="grid min-w-0 gap-1 text-xs"><span className="sr-only">税种</span><select aria-label="税种筛选" className={taxInput} value={taxType} onChange={event=>setTaxType(event.target.value)}><option value="">全部税种</option>{taxTypes.map(value=><option key={value}>{value}</option>)}</select></label><label className="grid min-w-0 gap-1 text-xs"><span className="sr-only">事项状态</span><select aria-label="申报状态筛选" className={taxInput} value={stage} onChange={event=>setStage(event.target.value)}><option value="">全部状态</option>{[['draft','未确认'],['ready','待本地确认'],['confirmed','本地已确认'],['submitted','渠道已提交'],['completed','渠道已完成'],['rejected','渠道已退回'],['archived','已归档']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><label className="flex h-8 items-center gap-2 text-xs"><input type="checkbox" checked={onlyRisk} onChange={event=>setOnlyRisk(event.target.checked)}/>仅风险事项</label></div>
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-200 px-3 py-0.5 dark:border-[#26303d]">
      <dl className="flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs">{[['本期事项',data.tasks.length+' 项'],['本地已确认',data.tasks.filter(row=>row.declarationStatus==='confirmed').length+' 项'],['风险待复核',data.tasks.filter(row=>row.riskCount>0||['failed','review_required'].includes(row.validationStatus)).length+' 项'],['登记应缴合计',taxNumber(totals.payable)]].map(([label,value])=><div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className={'text-xs '+taxMuted}>{label}</dt><dd className="break-all font-semibold tabular-nums">{data.ready?value:'—'}</dd></div>)}</dl>
      <div className="flex flex-wrap items-center gap-2"><span className={'text-xs '+taxMuted}>已选 {selectedRows.length} / 筛选 {filtered.length} 项</span><div className="flex max-w-full flex-wrap gap-2"><button type="button" onClick={()=>fileInput.current?.click()} disabled={!ready} className={taxButton}><Upload className="h-3.5 w-3.5"/>导入初始化</button><button type="button" onClick={()=>void downloadTemplate()} disabled={!ready} className={taxButton}><FileSpreadsheet className="h-3.5 w-3.5"/>下载模板</button><button type="button" onClick={()=>requestConfirmation(selectedRows)} disabled={!ready||!selectedRows.length} className={taxButton}><Check className="h-3.5 w-3.5"/>批量本地确认</button><button type="button" title={authorizationFor('submit',selectedRows)?'将人工确认快照提交到已验证渠道':'须选中同渠道已确认事项，并具备有效申报授权'} disabled={!ready||!authorizationFor('submit',selectedRows)} onClick={()=>requestExternal('submit')} className={taxButton}><Send className="h-3.5 w-3.5"/>提交税局</button><button type="button" title="须选中已提交事项并具备有效回执授权" disabled={!ready||!authorizationFor('sync',selectedRows)} onClick={()=>requestExternal('sync')} className={taxButton}><RefreshCw className="h-3.5 w-3.5"/>同步回执</button><button type="button" aria-label="申报列设置" title="显示列设置" onClick={()=>{setColumnSettings(true);setFailure('')}} className={taxButton+' w-8 px-0'}><Settings2 className="h-3.5 w-3.5"/></button></div></div>
    </div>
    <input ref={fileInput} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={event=>void loadImport(event)}/>
    {!data.companyId||!data.period?<p className="p-6 text-sm">请选择账套和账期。</p>:data.loading?<p className="p-6 text-sm">正在读取本期申报事项...</p>:null}
    {data.ready&&<>{params.get('task')&&!viewing&&<p role="alert" className="p-3 text-sm text-red-700 dark:text-red-300">指定申报事项不存在于当前账套或账期。</p>}{filtered.length?<><table aria-label="本期申报清单" className="hidden w-full table-fixed text-left text-xs @[65rem]:table"><colgroup><col style={{width:'5%'}}/><col style={{width:'28%'}}/>{Array.from({length:displayColumns-1},(_,index)=><col key={index} style={{width:67/(displayColumns-1)+'%'}}/>)}</colgroup><thead className="bg-slate-50/90 dark:bg-[#18202a]"><tr><th scope="col" className={taxCell}><input type="checkbox" aria-label="全选当前页申报事项" checked={currentPageSelected} onChange={event=>choosePage(event.target.checked)}/></th><th scope="col" className={taxCell}>税种 / 申报事项</th><th scope="col" className={taxCell}>取数 / 校验</th>{columns.amounts&&<th scope="col" className={taxCell+' text-right'}>金额登记</th>}<th scope="col" className={taxCell}>事项状态</th>{columns.channel&&<th scope="col" className={taxCell}>渠道 / 回执</th>}<th scope="col" className={taxCell+' text-right'}>操作</th></tr></thead><tbody>{pagination.rows.map(row=><tr key={row.id}><td className={taxCell}><input type="checkbox" aria-label={'选择事项 '+row.formName} checked={selected.has(row.id)} onChange={event=>choose(row.id,event.target.checked)}/></td><td className={taxCell}><button type="button" onClick={()=>showTask(row)} className="break-words text-left font-medium text-[#145369] hover:underline dark:text-[#67c6df]">{row.formName}</button><p className={'mt-1 '+taxMuted}>{row.taxType} · {row.period}</p>{columns.version&&<p className={'mt-1 '+taxMuted}>快照 {row.snapshotVersion?'v'+row.snapshotVersion:'未生成'}</p>}</td><td className={taxCell}><p>{taxCollectionLabel(row)} · {taxValidationLabel(row)}</p><p className={'mt-1 '+taxMuted}>风险登记 {row.riskCount} 项</p></td>{columns.amounts&&<td className={taxCell+' text-right tabular-nums'}><p>{taxNumber(row.taxableAmount)}</p><p className={'mt-1 '+taxMuted}>抵减 {taxNumber(row.deductionAmount)}</p><p className="mt-1 font-medium">应缴 {taxNumber(row.payableAmount)}</p></td>}<td className={taxCell}><p>{taxStage(row)}</p><p className={'mt-1 '+taxMuted}>{row.confirmedBy||'未记录复核人'}</p></td>{columns.channel&&<td className={taxCell}><p>{row.adapterCode||'未关联渠道'}</p><p className={'mt-1 '+taxMuted}>{row.receiptNo||'未收回执'}</p></td>}<td className={taxCell}>{actions(row)}</td></tr>)}</tbody></table><div className="divide-y divide-slate-200 @[65rem]:hidden dark:divide-[#26303d]"><div className="p-3 text-xs"><label className="flex items-center gap-2"><input type="checkbox" aria-label="全选当前页申报事项" checked={currentPageSelected} onChange={event=>choosePage(event.target.checked)}/>全选当前页</label></div>{pagination.rows.map(row=><article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start gap-2"><input type="checkbox" aria-label={'选择事项 '+row.formName} checked={selected.has(row.id)} onChange={event=>choose(row.id,event.target.checked)} className="mt-1 shrink-0"/><div className="min-w-0 flex-1"><button type="button" onClick={()=>showTask(row)} className="break-words text-left font-medium text-[#145369] hover:underline dark:text-[#67c6df]">{row.formName}</button><p className={'mt-1 '+taxMuted}>{row.taxType} · {row.period}</p></div></div><dl className="mt-3 grid grid-cols-2 gap-3">{[['取数 / 校验',taxCollectionLabel(row)+' · '+taxValidationLabel(row)],['事项状态',taxStage(row)],['应缴金额登记',taxNumber(row.payableAmount)],['风险项登记',row.riskCount+' 项']].map(([label,value])=><div key={label} className="min-w-0"><dt className={taxMuted}>{label}</dt><dd className="mt-1 break-words tabular-nums">{value}</dd></div>)}</dl><div className="mt-3">{actions(row)}</div></article>)}</div></>:<p className="p-6 text-sm">{data.tasks.length?'当前筛选没有申报事项。':'本期尚无申报事项。'}</p>}<OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={setPageSize}/></>}
    {autoCollection === autoCollectionKey && data.ready && data.company && data.current && <TaxAutoCollectionDialog key={autoCollectionKey}
      company={data.company} period={data.current} isCurrent={() => data.isCurrent(exportStamp)} onClose={message => {
        setAutoCollection(null)
        if (message) { setNotice(message); void data.refresh(); void logs.refresh() }
      }}/>}
    {viewing&&data.ready&&<DetailDrawer title="申报事项详情" label="申报事项详情" widthClass="max-w-2xl" onClose={closeTask}><TaxTaskDocument task={viewing}/></DetailDrawer>}
    {editing!==undefined&&data.ready&&<DocumentDialog title={editing?'编辑本地申报事项':'新增本地申报事项'} label="申报事项编辑" width="max-w-3xl" busy={busy} onClose={() => void closeEditor()}><form onSubmit={save}>{failure&&<p role="alert" className="break-words p-4 text-sm text-red-700 dark:text-red-300">{failure}</p>}<fieldset disabled={busy} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">{[['taxType','税种'],['formName','申报表']].map(([key,label])=><label key={key} className="grid min-w-0 gap-1">{label}<input aria-label={label} required disabled={Boolean(editing)} value={draft[key as keyof Draft]} onChange={event=>changeDraft(key as keyof Draft,event.target.value)} className={taxInput}/></label>)}<label className="grid min-w-0 gap-1">取数状态<select aria-label="取数状态" value={draft.collectStatus} onChange={event=>changeDraft('collectStatus',event.target.value)} className={taxInput}>{[['not_collected','未取数'],['collected','已取数'],['待补资料','待补资料']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><label className="grid min-w-0 gap-1">校验状态<select aria-label="校验状态" value={draft.validationStatus} onChange={event=>changeDraft('validationStatus',event.target.value)} className={taxInput}>{[['pending','待校验'],['passed','校验通过'],['review_required','需复核'],['failed','校验失败']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>{[['taxableAmount','计税依据登记'],['deductionAmount','抵扣/减免登记'],['payableAmount','应缴金额登记'],['riskCount','风险项登记']].map(([key,label])=><label key={key} className="grid min-w-0 gap-1">{label}<input aria-label={label} required type="number" step={key==='riskCount'?'1':'0.01'} min={key==='riskCount'?0:undefined} value={draft[key as keyof Draft]} onChange={event=>changeDraft(key as keyof Draft,event.target.value)} className={taxInput}/></label>)}<label className="grid min-w-0 gap-1 sm:col-span-2">取数依据 / 人工复核说明<textarea aria-label="取数依据 / 人工复核说明" value={draft.sourceSnapshot} onChange={event=>changeDraft('sourceSnapshot',event.target.value)} className="min-h-24 w-full min-w-0 resize-y rounded-md border border-slate-300 bg-white p-2 text-sm dark:border-[#344254] dark:bg-[#0e131a]"/></label></fieldset><footer className="flex justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" disabled={busy} className={taxButton} onClick={() => void closeEditor()}>取消</button><button type="submit" disabled={!ready} className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50">{busy?'保存中...':'保存本地事项'}</button></footer></form></DocumentDialog>}
    {confirming&&data.ready&&<DocumentDialog title="确认本地申报事项" label="确认本地申报事项" width="max-w-2xl" busy={busy} onClose={()=>setConfirming(null)}>{failure&&<p role="alert" className="break-words p-4 text-sm text-red-700 dark:text-red-300">{failure}</p>}<div className="p-4 text-sm"><ul className="space-y-2">{confirming.map(row=><li key={row.id} className="break-words">{row.formName} · v{row.snapshotVersion} · 应缴登记 {taxNumber(row.payableAmount)} 元{!canConfirmTaxTask(row)&&<strong className="block text-red-700 dark:text-red-300">取数、校验、风险或快照身份尚未通过</strong>}</li>)}</ul><label className="mt-4 flex items-start gap-2"><input type="checkbox" aria-label="确认已复核所选快照" disabled={busy} checked={ack} onChange={event=>setAck(event.target.checked)} className="mt-1 shrink-0"/>已复核所选版本的取数、校验及登记金额；此次仅作本地确认，不提交税局或扣款。</label></div><footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" disabled={busy} className={taxButton} onClick={()=>setConfirming(null)}>取消</button><button type="button" disabled={!ack||!ready||confirming.some(row=>!canConfirmTaxTask(row))} className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50" onClick={()=>void confirm()}>{busy?'确认中...':'确认本地申报'}</button></footer></DocumentDialog>}
    {external&&data.ready&&<DocumentDialog title={'确认'+labelFor(external.kind)} label={'确认'+labelFor(external.kind)} width="max-w-2xl" busy={busy} onClose={()=>setExternal(null)}>{failure&&<p role="alert" className="break-words p-4 text-sm text-red-700 dark:text-red-300">{failure}</p>}<div className="space-y-4 p-4 text-sm"><p>目标渠道：{external.authorization.adapterCode} · {external.authorization.accountMask||'未提供账户掩码'}</p><ul>{external.rows.map(row=><li key={row.id} className="break-words">{row.formName} · {row.period} · v{row.snapshotVersion}</li>)}</ul><label className="flex items-start gap-2"><input type="checkbox" aria-label="确认所选渠道操作" checked={ack} disabled={busy} onChange={event=>setAck(event.target.checked)} className="mt-1 shrink-0"/>{external.kind==='submit'?'确认向此渠道发送所选已复核快照，可能产生真实申报记录，不发起付款。':'确认向此渠道请求所选事项的回执状态，不发起付款。'}</label></div><footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" disabled={busy} className={taxButton} onClick={()=>setExternal(null)}>取消</button><button type="button" disabled={!ack||!ready} className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50" onClick={()=>void executeExternal()}>{busy?'处理中...':'确认'+labelFor(external.kind)}</button></footer></DocumentDialog>}
    {importing&&data.ready&&<DocumentDialog title="申报初始化预览" label="申报初始化预览" width="max-w-3xl" busy={busy} onClose={()=>setImporting(null)}>{failure&&<p role="alert" className="break-words p-4 text-sm text-red-700 dark:text-red-300">{failure}</p>}<div className="p-4 text-sm"><p className="break-words">{importName} · {importing.length} 项 · {data.period}</p><div className="mt-4 divide-y divide-slate-200 dark:divide-[#26303d]">{importing.map(input=><dl key={identity(input)} className="grid min-w-0 grid-cols-2 gap-3 py-3 text-xs"><div className="col-span-2 min-w-0"><dt className={taxMuted}>{input.taxType}</dt><dd className="mt-1 break-words font-medium">{input.formName}</dd></div>{[['计税依据',taxNumber(input.taxableAmount!)],['抵扣/减免',taxNumber(input.deductionAmount!)],['应缴金额',taxNumber(input.payableAmount!)],['风险项',String(input.riskCount)]].map(([label,value])=><div key={label}><dt className={taxMuted}>{label}</dt><dd className="mt-1 tabular-nums">{value}</dd></div>)}</dl>)}</div><label className="mt-4 flex items-start gap-2"><input type="checkbox" aria-label="确认初始化登记范围" checked={ack} disabled={busy} onChange={event=>setAck(event.target.checked)} className="mt-1 shrink-0"/>已复核所属期和逐项登记内容，仅写入本地事项。逐项保存，部分失败不回滚已完成项。</label></div><footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" disabled={busy} className={taxButton} onClick={()=>setImporting(null)}>取消</button><button type="button" disabled={!ack||!ready} className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50" onClick={()=>void saveImport()}>{busy?'写入中...':'确认写入本地事项'}</button></footer></DocumentDialog>}
    {columnSettings&&<DocumentDialog title="申报清单显示列" label="申报清单显示列" width="max-w-lg" onClose={()=>setColumnSettings(false)}>{failure&&<p role="alert" className="break-words p-4 text-sm text-red-700 dark:text-red-300">{failure}</p>}<fieldset className="space-y-4 p-4 text-sm">{[['amounts','金额登记列'],['channel','渠道与回执列'],['version','快照版本']].map(([key,label])=><label key={key} className="flex items-center gap-2"><input type="checkbox" checked={columns[key as keyof typeof columns]} onChange={event=>setColumns(value=>({...value,[key]:event.target.checked}))}/>{label}</label>)}</fieldset><footer className="flex justify-end border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" className={taxButton} onClick={saveColumns}>保存显示列</button></footer></DocumentDialog>}
  </main>
}
