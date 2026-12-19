import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { ArrowLeft, Ban, CheckCircle2, FilePenLine, Plus, RefreshCw, Search } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { InventoryEditor, InventoryField, InventoryInfo, InventorySubjectPicker, inventoryButton as button, inventoryCell as cell, inventoryInput as inputClass, inventoryMuted as muted } from '../../components/operations/InventoryMasterParts'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { inventoryItemApi, inventoryMasterDataApi, inventoryStocktakeApi, type InventoryItem, type InventoryStocktake, type InventoryStocktakeLine, type InventoryWarehouse } from '../../lib/api'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { selectableAccountSubjects, validateAccountSubjects } from '../../lib/companyAccountMapping.js'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { validateScopedIds } from '../../lib/financialSourceValidation.js'
import { readInventoryArray } from '../../lib/inventoryMasterWorkflow.js'
import { validateWarehouses } from '../../lib/inventoryMovementWorkflow.js'
import { addPreviewStocktakeItem, confirmPreviewStocktake, countPreviewStocktake, createPreviewStocktake, stocktakeEpsilon, stocktakeKeys, stocktakeSummary, stocktakeVariance, validateStocktakeLines, validateStocktakes, voidPreviewStocktake } from '../../lib/inventoryStocktakeWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import type { AccountCode } from '../../stores/accountStore'
import { currentActorName } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type Scope={companyId:string;periodId:string;period:string;status:string}
type Word={id:string;company_id:string;word_code:string;word_name:string;is_enabled:number}
type Sources={headers:InventoryStocktake[];items:InventoryItem[];warehouses:InventoryWarehouse[];subjects:AccountCode[];words:Word[]}
const money=(value:number)=>new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'}).format(value)
const number=(value:number)=>value!==0&&Math.abs(value)<1e-9?String(value):value.toLocaleString('zh-CN',{maximumFractionDigits:12})
const bookCost=(row:InventoryStocktakeLine)=>row.bookQuantity>stocktakeEpsilon?row.bookAmount/row.bookQuantity:0
const stateLabel=(row:InventoryStocktakeLine)=>row.actualQuantity===null?'未盘':row.varianceQuantity>stocktakeEpsilon?'盘盈':row.varianceQuantity< -stocktakeEpsilon?'盘亏':'相符'

export function InventoryStocktakeWorkspace(){
  const selectedCompanyId=useCompanyStore(state=>state.selectedCompanyId);const company=useCompanyStore(state=>state.companies.find(row=>row.id===state.selectedCompanyId))
  const companyId=selectedCompanyId || (isTauri?null:'browser-preview-company')
  const periods=usePeriodStore(state=>state.periods);const currentPeriodId=usePeriodStore(state=>state.currentPeriodId);const fetchPeriods=usePeriodStore(state=>state.fetchPeriods)
  let previewError:string|null=null
  if(!isTauri){try{readInventoryArray(stocktakeKeys.periods)}catch(error){previewError=documentErrorMessage(error)}}
  const current=periods.find(row=>row.id===currentPeriodId&&row.company_id===companyId) || (!currentPeriodId&&!isTauri?loadBrowserPreviewOpenPeriod(companyId):undefined)
  const period=previewPeriodLabel(current);const key=JSON.stringify([companyId,current?.id,period,current?.status])
  const scope:Scope={companyId:companyId || '',periodId:current?.id || '',period:period || '',status:current?.status || ''}
  useEffect(()=>{if(isTauri&&companyId&&!periods.some(row=>row.company_id===companyId))void fetchPeriods(companyId)},[companyId,fetchPeriods,periods])
  const headers=useScopedCollection<Sources>(key,async()=>{
    let documents:InventoryStocktake[];let items:InventoryItem[];let warehouses:InventoryWarehouse[]
    if(isTauri){
      const a=await inventoryStocktakeApi.getInventoryStocktakes({companyId:companyId!,periodId:current!.id})
      const b=await inventoryItemApi.getInventoryItems({companyId:companyId!})
      const c=await inventoryMasterDataApi.getInventoryWarehouses({companyId:companyId!})
      if(!a.success||!b.success||!c.success||!a.data||!b.data||!c.data)throw new Error(a.error||b.error||c.error||'盘点来源读取失败')
      documents=a.data;items=b.data;warehouses=c.data
    }else{
      const owned=<T extends {companyId:string},>(key:string)=>{const rows=readInventoryArray(key);if(rows.some(row=>!row.companyId))throw new Error('盘点来源缺少账套标识');return rows.filter(row=>row.companyId===companyId) as T[]}
      documents=owned<InventoryStocktake>(stocktakeKeys.headers).filter(row=>row.periodId===current!.id);items=owned<InventoryItem>(stocktakeKeys.items);warehouses=owned<InventoryWarehouse>(stocktakeKeys.warehouses)
    }
    validateStocktakes(documents,scope);validateScopedIds(items,companyId);validateWarehouses(warehouses,companyId)
    const subjects=validateAccountSubjects(await invoke<AccountCode[]>('get_account_codes',{companyId}),companyId)
    const words=await invoke<Word[]>('get_voucher_words',{companyId})
    if(!Array.isArray(words)||words.some(row=>row.company_id!==companyId||!row.id||!row.word_name||!row.word_code||![0,1].includes(row.is_enabled)))throw new Error('凭证字来源无效或不属于当前账套')
    return[{headers:documents,items,warehouses,subjects,words}]
  },Boolean(companyId&&current&&period&&!previewError))
  const data=headers.rows[0];const documents=data?.headers || [];const items=data?.items || [];const warehouses=data?.warehouses || []
  const [selectedId,setSelectedId]=useState('');const [view,setView]=useState<'register'|'sheet'>('register');const [editMode,setEditMode]=useState(false)
  const selected=documents.find(row=>row.id===selectedId)
  const details=useScopedCollection<InventoryStocktakeLine>(JSON.stringify([key,selectedId]),async()=>{
    if(!selected)throw new Error('盘点单不属于当前账套或账期')
    let rows:InventoryStocktakeLine[]
    if(isTauri){const result=await inventoryStocktakeApi.getInventoryStocktakeLines({companyId:companyId!,stocktakeId:selected.id});if(!result.success||!result.data)throw new Error(result.error || '盘点明细读取失败');rows=result.data}
    else rows=readInventoryArray(stocktakeKeys.lines).filter((row:InventoryStocktakeLine)=>row.stocktakeId===selected.id&&row.companyId===companyId)
    return validateStocktakeLines(rows,selected)
  },headers.ready&&Boolean(selected))
  const lines=details.rows
  const [keyword,setKeyword]=useState('');const [status,setStatus]=useState('all');const [warehouseId,setWarehouseId]=useState('all');const [lineKeyword,setLineKeyword]=useState('');const [lineState,setLineState]=useState('all')
  const [page,setPage]=useState(1);const [pageSize,setPageSize]=useState(20)
  const [busy,setBusy]=useState(false);const [failure,setFailure]=useState<string|null>(null);const [notice,setNotice]=useState('')
  const [modal,setModal]=useState<'create'|'count'|'add'|'confirm'|null>(null);const [lineId,setLineId]=useState('');const [viewLineId,setViewLineId]=useState('')
  const [createDraft,setCreateDraft]=useState({stocktakeDate:'',warehouseId:'',note:''})
  const [countDraft,setCountDraft]=useState({actualQuantity:'',actualUnitCost:'',reason:''})
  const [addItemId,setAddItemId]=useState('');const [adjustmentCode,setAdjustmentCode]=useState('')
  useEffect(()=>{setSelectedId('');setView('register');setEditMode(false);setModal(null);setViewLineId('');setBusy(false);setFailure(null);setNotice('');setKeyword('');setStatus('all');setWarehouseId('all');setPage(1)},[key])
  useEffect(()=>{setModal(null);setViewLineId('');setBusy(false);setFailure(null);setLineKeyword('');setLineState('all');setPage(1)},[selectedId])
  useEffect(()=>setPage(1),[view,keyword,status,warehouseId,lineKeyword,lineState])
  const writable=headers.ready&&current?.status==='open'&&!busy
  const sheetWritable=writable&&details.ready&&selected?.status==='草稿'
  const editingActive=editMode&&sheetWritable
  const summary=stocktakeSummary(lines)
  const countLine=lines.find(row=>row.id===lineId);const viewedLine=lines.find(row=>row.id===viewLineId)
  const available=items.filter(item=>item.status==='启用'&&!lines.some(row=>row.inventoryItemId===item.id))
  const excludedCodes=new Set(lines.filter(row=>Math.abs(row.varianceQuantity)>stocktakeEpsilon).map(row=>row.inventorySubject.trim().split(/\s+/)[0]))
  const adjustmentChoices=selectableAccountSubjects(data?.subjects || [],companyId).filter(row=>!excludedCodes.has(row.code))
  const filtered=documents.filter(row=>(status==='all'||row.status===status)&&(warehouseId==='all'||row.warehouseId===warehouseId)&&[row.stocktakeNo,row.warehouseName,row.note,row.createdBy].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const filteredLines=lines.filter(row=>(lineState==='all'||stateLabel(row)===lineState)&&[row.itemCode,row.itemName,row.inventorySubject,row.reason].join(' ').toLowerCase().includes(lineKeyword.trim().toLowerCase()))
  const registerPage=paginateOperationalRows(filtered,page,pageSize);const linePage=paginateOperationalRows(filteredLines,page,pageSize)
  const choose=(id:string,edit=false)=>{setSelectedId(id);setView('sheet');setEditMode(edit);setNotice('')}
  const begin=(kind:typeof modal)=>{setFailure(null);setModal(kind)}
  const capture=()=>({header:headers.captureScope(),line:details.captureScope()})
  const isCurrent=(stamp:ReturnType<typeof capture>)=>headers.isCurrent(stamp.header)&&details.isCurrent(stamp.line)
  const mutate=async<T,>(work:()=>Promise<T>,message:string,after?:(result:T)=>void)=>{
    const stamp=capture();setBusy(true);setFailure(null);setNotice('')
    try{const result=await work();if(isCurrent(stamp)){setModal(null);setNotice(message);await headers.refresh();if(isCurrent(stamp))after?.(result)}}
    catch(error){if(isCurrent(stamp)){if(modal)setFailure(documentErrorMessage(error));else setNotice(documentErrorMessage(error))}}
    finally{if(isCurrent(stamp))setBusy(false)}
  }
  const create=async(event:FormEvent)=>{
    event.preventDefault();if(!writable)return
    await mutate(async()=>{
      if(!isTauri)return createPreviewStocktake(createDraft,scope,currentActorName())
      const result=await inventoryStocktakeApi.createInventoryStocktake({companyId:companyId!,periodId:current!.id,...createDraft});if(!result.success||!result.data)throw new Error(result.error || '创建盘点单失败');return result.data
    },'盘点单及账面快照已创建。',result=>{setSelectedId(result.id);setView('sheet');setEditMode(true)})
  }
  const saveCount=async(event:FormEvent)=>{
    event.preventDefault();if(!sheetWritable||!countLine)return
    try{const result=stocktakeVariance(countLine,countDraft.actualQuantity,countDraft.actualUnitCost);if(Math.abs(result.varianceQuantity)>stocktakeEpsilon&&!countDraft.reason.trim())throw new Error('存在盘盈/盘亏时须填写差异原因')}catch(error){setFailure(documentErrorMessage(error));return}
    await mutate(async()=>{
      if(!isTauri)return countPreviewStocktake(countLine.id,countDraft,scope,currentActorName())
      const result=await inventoryStocktakeApi.saveInventoryStocktakeCount({companyId:companyId!,lineId:countLine.id,actualQuantity:Number(countDraft.actualQuantity),actualUnitCost:countDraft.actualUnitCost.trim()?Number(countDraft.actualUnitCost):undefined,reason:countDraft.reason});if(!result.success||!result.data)throw new Error(result.error || '保存实盘失败');return result.data
    },'实盘数量和差异原因已保存。')
  }
  const add=async(event:FormEvent)=>{
    event.preventDefault();if(!sheetWritable||!selected)return
    await mutate(async()=>{
      if(!isTauri)return addPreviewStocktakeItem(selected.id,addItemId,scope,currentActorName())
      const result=await inventoryStocktakeApi.addInventoryStocktakeLine({companyId:companyId!,stocktakeId:selected.id,inventoryItemId:addItemId});if(!result.success||!result.data)throw new Error(result.error || '增加存货失败');return result.data
    },'存货已加入盘点明细。')
  }
  const confirm=async(event:FormEvent)=>{
    event.preventDefault();if(!sheetWritable||!selected||summary.uncounted||!lines.length)return
    if(summary.different&&!adjustmentChoices.some(row=>row.code===adjustmentCode)){setFailure('请选择本账套已启用的末级盘点差异科目');return}
    await mutate(async()=>{
      if(!isTauri)return confirmPreviewStocktake(selected.id,scope,adjustmentCode,data!.subjects,data!.words,currentActorName())
      const result=await inventoryStocktakeApi.confirmInventoryStocktake({id:selected.id,companyId:companyId!,adjustmentAccountCode:adjustmentCode || undefined});if(!result.success||!result.data)throw new Error(result.error || '确认盘点失败');return result.data
    },'盘点已确认；库存调整已核验，有差异时关联调整凭证草稿。',()=>setEditMode(false))
  }
  const voidDocument=async (row:InventoryStocktake)=>{
    if(!writable||row.status!=='草稿'||!await confirmAction({ title: '作废确认', confirmLabel: '确认作废', tone: 'danger', message: '确认作废盘点单 '+row.stocktakeNo+'？' }))return
    void mutate(async()=>{if(!isTauri)return voidPreviewStocktake(row.id,scope,currentActorName());const result=await inventoryStocktakeApi.voidInventoryStocktake({id:row.id,companyId:companyId!});if(!result.success||!result.data)throw new Error(result.error || '作废失败');return result.data},'盘点单已作废，库存及凭证不变。',()=>setEditMode(false))
  }
  const openCount=(row:InventoryStocktakeLine)=>{if(!editingActive)return;setLineId(row.id);setCountDraft({actualQuantity:row.actualQuantity===null?'':String(row.actualQuantity),actualUnitCost:row.actualUnitCost===null?'':String(row.actualUnitCost),reason:row.reason || ''});begin('count')}
  let variance:ReturnType<typeof stocktakeVariance>|null=null
  if(countLine&&countDraft.actualQuantity.trim()){try{variance=stocktakeVariance(countLine,countDraft.actualQuantity,countDraft.actualUnitCost)}catch{}}
  const registerIdentity=(row:InventoryStocktake)=><button type="button" aria-label={'查看盘点单 '+row.stocktakeNo} title="查看只读盘点单" className="max-w-full break-words text-left font-mono text-[#145369] hover:underline dark:text-[#67c6df]" onClick={()=>choose(row.id)}>{row.stocktakeNo}</button>
  const lineIdentity=(row:InventoryStocktakeLine)=><button type="button" aria-label={'查看盘点存货 '+row.itemCode} title="查看盘点存货详情" className="break-words text-left font-mono text-[#145369] hover:underline dark:text-[#67c6df]" onClick={()=>setViewLineId(row.id)}>{row.itemCode}</button>
  const lineAction=(row:InventoryStocktakeLine)=><button type="button" aria-label={'录入实盘 '+row.itemCode} title="录入或修改实盘数量" disabled={!editingActive} className={button+' w-8 px-0'} onClick={()=>openCount(row)}><FilePenLine className="h-3.5 w-3.5"/></button>
  const exportHeaders=view==='register'?['盘点单号','盘点日期','仓库快照','状态','说明','登记人','确认人','调整凭证ID']:['存货编码','存货名称','单位','账面数量','账面金额','账面均价','实盘数量','已存计价成本','差异数量','差异金额','差异原因','库存调整ID']
  const exportRows=view==='register'?filtered.map(row=>[row.stocktakeNo,row.stocktakeDate,row.warehouseName,row.status,row.note || '未登记',row.createdBy,row.confirmedBy || '未确认',row.voucherId || '未关联']):filteredLines.map(row=>[row.itemCode,row.itemName,row.unit,row.bookQuantity,row.bookAmount,bookCost(row),row.actualQuantity===null?'未盘':row.actualQuantity,row.actualUnitCost===null?'未登记':row.actualUnitCost,row.actualQuantity===null?'未盘':row.varianceQuantity,row.actualQuantity===null?'未盘':row.varianceAmount,row.reason || '未登记',row.movementId || '未生成'])
  return <main data-operational-export-root className="@container min-h-full min-w-0 bg-white text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">库存盘点</h1><p className={'mt-1 break-words text-xs '+muted}>{company?.name || '未选择账套'} · {period || '未选择账期'} · {current?(current.status==='open'?'开放期间':'已结账'):'待选择期间'}</p></div><div className="flex max-w-full flex-wrap gap-2"><WorkspaceRulesButton><p className={'mt-2 max-w-[75ch] leading-6 '+muted}>账面快照按真实仓库与存货ID确定。确认时重新核对库存及差异原因，不能追溯改写后续已核验成本。盘盈和盘亏分别保留；差异科目须人工选择本账套末级科目。确认产生已核验库存调整及待审核凭证，不等于凭证已审核入账。</p><Link to="/settings/audit-log" className="mt-2 inline-block text-[#145369] underline dark:text-[#67c6df]">系统操作日志</Link></WorkspaceRulesButton><button type="button" aria-label="刷新盘点数据" title="刷新盘点数据" disabled={busy} className={button+' w-8 px-0'} onClick={()=>void headers.refresh()}><RefreshCw className="h-3.5 w-3.5"/></button><OperationalExportActions sourceResource="inventory" title={view==='register'?'盘点单台账':(selected?.stocktakeNo || '盘点')+'明细'} companyName={company?.name} periodLabel={period || ''} exportHeaders={exportHeaders} exportRows={exportRows} exportColumnFormats={{'账面数量':'0.############','账面金额':'0.00','账面均价':'0.############','实盘数量':'0.############','已存计价成本':'0.############','差异数量':'0.############','差异金额':'0.00'}} disabled={!headers.ready||busy||(view==='sheet'&&!details.ready)}/><button type="button" disabled={!writable} className={button} onClick={()=>{setCreateDraft({stocktakeDate:current?.end_date || '',warehouseId:'',note:''});begin('create')}}><Plus className="h-3.5 w-3.5"/>新建盘点单</button></div></header>
    {notice&&<p role="status" className="break-words border-b border-slate-200 px-4 py-2 text-sm dark:border-[#26303d]">{notice}</p>}
    {(headers.error||previewError)&&<p role="alert" className="break-words p-4 text-sm text-red-700 dark:text-red-300">{headers.error||previewError}</p>}
    {!companyId||!current?<p className="p-6 text-sm">请选择账套及所属会计期间。</p>:headers.loading?<p className="p-6 text-sm">正在读取盘点台账...</p>:null}
    {headers.ready&&(view==='register'?<>
      <div className="flex flex-wrap gap-2 border-b border-slate-200 p-3 dark:border-[#26303d]"><label className="relative min-w-0 flex-[1_1_16rem]"><Search aria-hidden className={'absolute left-2 top-3 h-3.5 w-3.5 '+muted}/><input aria-label="搜索盘点单" className={inputClass+' pl-7'} placeholder="盘点单号、仓库、说明、登记人" value={keyword} onChange={event=>setKeyword(event.target.value)}/></label><select aria-label="筛选盘点状态" className={inputClass+' max-w-36'} value={status} onChange={event=>setStatus(event.target.value)}><option value="all">全部状态</option><option>草稿</option><option>已确认</option><option>已作废</option></select><select aria-label="筛选盘点仓库" className={inputClass+' max-w-44'} value={warehouseId} onChange={event=>setWarehouseId(event.target.value)}><option value="all">全部仓库</option>{warehouses.map(row=><option key={row.id} value={row.id}>{row.warehouseCode} · {row.warehouseName}</option>)}</select></div>
      {filtered.length?<><table aria-label="库存盘点台账" className="hidden w-full table-fixed text-left text-xs @[56rem]:table"><colgroup>{['22%','20%','26%','20%','12%'].map((width,index)=><col key={index} style={{width}}/>)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['盘点单 / 日期','仓库快照','说明 / 登记人','状态 / 凭证','操作'].map(label=><th scope="col" key={label} className={cell}>{label}</th>)}</tr></thead><tbody>{registerPage.rows.map(row=><tr key={row.id}><td className={cell}>{registerIdentity(row)}<p className={'mt-1 '+muted}>{row.stocktakeDate}</p></td><td className={cell}>{row.warehouseName}</td><td className={cell}><p>{row.note || '未登记说明'}</p><p className={'mt-1 '+muted}>{row.createdBy}</p></td><td className={cell}><p>{row.status}</p>{row.voucherId&&<Link to={'/vouchers/detail/'+row.voucherId} className="mt-1 inline-block text-[#145369] underline dark:text-[#67c6df]">调整凭证</Link>}</td><td className={cell}><button type="button" aria-label={'开始实盘 '+row.stocktakeNo} title="进入实盘录入" disabled={!writable||row.status!=='草稿'} className={button+' w-8 px-0'} onClick={()=>choose(row.id,true)}><FilePenLine className="h-3.5 w-3.5"/></button></td></tr>)}</tbody></table><div className="divide-y divide-slate-200 @[56rem]:hidden dark:divide-[#26303d]">{registerPage.rows.map(row=><article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex justify-between gap-3">{registerIdentity(row)}<span>{row.status}</span></div><dl className="mt-3 grid grid-cols-2 gap-3">{[['日期',row.stocktakeDate],['仓库快照',row.warehouseName],['说明',row.note || '未登记'],['登记人',row.createdBy]].map(([label,value])=><InventoryInfo key={label} label={label} value={value}/>)}</dl><button type="button" disabled={!writable||row.status!=='草稿'} className={button+' mt-3'} onClick={()=>choose(row.id,true)}><FilePenLine className="h-3.5 w-3.5"/>录入实盘</button></article>)}</div></>:<p className="p-6 text-sm">当前范围没有盘点单。</p>}
      <OperationalPagination page={registerPage} onPageChange={setPage} onPageSizeChange={setPageSize}/>
    </>:selected?<>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-4 dark:border-[#26303d]"><div className="min-w-0"><button type="button" className={button} onClick={()=>{setView('register');setEditMode(false)}}><ArrowLeft className="h-3.5 w-3.5"/>盘点台账</button><h2 className="mt-3 break-words text-sm font-semibold">{selected.stocktakeNo} · {selected.warehouseName}</h2><p className={'mt-1 break-words text-xs '+muted}>{selected.stocktakeDate} · {selected.status} · {selected.note || '无盘点说明'}</p></div><div className="flex max-w-full flex-wrap items-center gap-2"><div role="group" aria-label="盘点单模式" className="inline-flex border border-slate-300 dark:border-[#2e3a4a]"><button type="button" aria-pressed={!editingActive} className={'h-8 px-3 text-xs '+(!editingActive?'bg-slate-100 dark:bg-[#1e2936]':'')} onClick={()=>setEditMode(false)}>查看</button><button type="button" aria-pressed={editingActive} disabled={!sheetWritable} className={'h-8 px-3 text-xs disabled:opacity-50 '+(editingActive?'bg-slate-100 dark:bg-[#1e2936]':'')} onClick={()=>setEditMode(true)}>实盘录入</button></div><button type="button" disabled={!editingActive||!available.length} className={button} onClick={()=>{setAddItemId('');begin('add')}}><Plus className="h-3.5 w-3.5"/>增加存货</button><button type="button" disabled={!sheetWritable} className={button+' text-red-700 dark:text-red-300'} onClick={()=>voidDocument(selected)}><Ban className="h-3.5 w-3.5"/>作废</button><button type="button" disabled={!sheetWritable||!lines.length||summary.uncounted>0} className={button+' bg-[#145369] text-white hover:bg-[#0f4052]'} onClick={()=>{setAdjustmentCode('');begin('confirm')}}><CheckCircle2 className="h-3.5 w-3.5"/>确认盘点并生成调整</button>{selected.voucherId&&<Link to={'/vouchers/detail/'+selected.voucherId} className={button}>调整凭证</Link>}</div></div>
      <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[['盘点明细',details.ready?lines.length+' 项':'—'],['未盘明细',details.ready?summary.uncounted+' 项':'—'],['已盘盘盈金额',details.ready?money(summary.gain):'—'],['已盘盘亏金额',details.ready?money(summary.loss):'—']].map(([label,value])=><div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className={'text-xs '+muted}>{label}</dt><dd className="break-words font-semibold tabular-nums">{value}</dd></div>)}</dl>
      {details.error&&<div className="p-4"><p role="alert" className="break-words text-sm text-red-700 dark:text-red-300">{details.error}</p><button type="button" className={button+' mt-2'} onClick={()=>void details.refresh()}><RefreshCw className="h-3.5 w-3.5"/>重试盘点明细</button></div>}
      {details.loading&&<p className="p-6 text-sm">正在读取盘点明细...</p>}
      {details.ready&&<><div className="flex flex-wrap gap-2 border-b border-slate-200 p-3 dark:border-[#26303d]"><input aria-label="搜索盘点存货" className={inputClass+' min-w-0 flex-[1_1_16rem]'} placeholder="存货编码、名称、科目、差异原因" value={lineKeyword} onChange={event=>setLineKeyword(event.target.value)}/><select aria-label="筛选盘点结果" className={inputClass+' max-w-40'} value={lineState} onChange={event=>setLineState(event.target.value)}><option value="all">全部结果</option>{['未盘','盘盈','盘亏','相符'].map(value=><option key={value}>{value}</option>)}</select></div>
        {filteredLines.length?<><table aria-label="盘点数量与金额明细" className="hidden w-full table-fixed text-left text-xs @[60rem]:table"><colgroup>{['22%','20%','15%','20%','15%','8%'].map((width,index)=><col key={index} style={{width}}/>)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['存货 / 单位','账面数量 / 金额','实盘数量','盘盈/盘亏','原因 / 结果','操作'].map(label=><th scope="col" key={label} className={cell}>{label}</th>)}</tr></thead><tbody>{linePage.rows.map(row=><tr key={row.id}><td className={cell}>{lineIdentity(row)}<p className="mt-1">{row.itemName} · {row.unit}</p><p className={'mt-1 '+muted}>{row.inventorySubject}</p></td><td className={cell+' tabular-nums'}><p>{number(row.bookQuantity)} {row.unit}</p><p className="mt-1">{money(row.bookAmount)}</p><p className={'mt-1 '+muted}>均价 {number(bookCost(row))}</p></td><td className={cell+' tabular-nums'}>{row.actualQuantity===null?'未盘':number(row.actualQuantity)+' '+row.unit}</td><td className={cell+' tabular-nums'}>{row.actualQuantity===null?'未盘':<><p>{number(row.varianceQuantity)} {row.unit}</p><p className="mt-1">{money(row.varianceAmount)}</p></>}</td><td className={cell}><p>{stateLabel(row)}</p><p className={'mt-1 '+muted}>{row.reason || '未登记'}</p></td><td className={cell}>{lineAction(row)}</td></tr>)}</tbody></table><div className="divide-y divide-slate-200 @[60rem]:hidden dark:divide-[#26303d]">{linePage.rows.map(row=><article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex justify-between gap-3">{lineIdentity(row)}{lineAction(row)}</div><p className="mt-2">{row.itemName} · {stateLabel(row)}</p><dl className="mt-3 grid grid-cols-2 gap-3">{[['账面数量',number(row.bookQuantity)+' '+row.unit],['账面金额',money(row.bookAmount)],['实盘数量',row.actualQuantity===null?'未盘':number(row.actualQuantity)+' '+row.unit],['差异数量',row.actualQuantity===null?'未盘':number(row.varianceQuantity)+' '+row.unit],['差异金额',row.actualQuantity===null?'未盘':money(row.varianceAmount)],['差异原因',row.reason || '未登记']].map(([label,value])=><InventoryInfo key={label} label={label} value={value}/>)}</dl></article>)}</div></>:<p className="p-6 text-sm">当前范围没有盘点明细。</p>}
        <OperationalPagination page={linePage} onPageChange={setPage} onPageSizeChange={setPageSize}/>
        <dl className="grid grid-cols-2 gap-3 border-t border-slate-200 p-3 text-xs sm:grid-cols-4 dark:border-[#26303d]">{[['登记人',selected.createdBy],['最近修改人',selected.updatedBy],['确认人',selected.confirmedBy || '未确认'],['作废人',selected.voidedBy || '未作废']].map(([label,value])=><InventoryInfo key={label} label={label} value={value}/>)}</dl>
      </>}
    </>:<p className="p-6 text-sm">当前盘点单不存在或不属于当前账期。</p>)}
    {viewedLine&&<DocumentDialog title={viewedLine.itemCode+' · '+viewedLine.itemName} label="盘点存货详情" width="max-w-3xl" onClose={()=>setViewLineId('')}><dl className="grid grid-cols-2 gap-5 p-4 text-sm">{[['存货编码',viewedLine.itemCode],['存货科目',viewedLine.inventorySubject],['账面数量',number(viewedLine.bookQuantity)+' '+viewedLine.unit],['账面金额',money(viewedLine.bookAmount)],['账面均价',number(bookCost(viewedLine))],['实盘数量',viewedLine.actualQuantity===null?'未盘':number(viewedLine.actualQuantity)],['差异数量',viewedLine.actualQuantity===null?'未盘':number(viewedLine.varianceQuantity)],['差异金额',viewedLine.actualQuantity===null?'未盘':money(viewedLine.varianceAmount)],['差异原因',viewedLine.reason || '未登记'],['库存调整关联',viewedLine.movementId || '未生成']].map(([label,value])=><InventoryInfo key={label} label={label} value={value}/>)}</dl></DocumentDialog>}
    {modal==='create'&&<InventoryEditor title="新建盘点单" label="新建盘点单" draft={createDraft} busy={busy} failure={failure} onClose={()=>setModal(null)} onSubmit={create}><div className="grid gap-4 sm:grid-cols-2"><InventoryField label="盘点日期"><input aria-label="盘点日期" required type="date" min={current?.start_date} max={current?.end_date} className={inputClass} value={createDraft.stocktakeDate} onChange={event=>setCreateDraft({...createDraft,stocktakeDate:event.target.value})}/></InventoryField><InventoryField label="盘点仓库"><select aria-label="盘点仓库" required className={inputClass} value={createDraft.warehouseId} onChange={event=>setCreateDraft({...createDraft,warehouseId:event.target.value})}><option value="">请选择仓库</option>{warehouses.filter(row=>row.status==='启用').map(row=><option key={row.id} value={row.id}>{row.warehouseCode} · {row.warehouseName}</option>)}</select></InventoryField><InventoryField label="盘点说明"><input aria-label="盘点说明" className={inputClass} value={createDraft.note} onChange={event=>setCreateDraft({...createDraft,note:event.target.value})}/></InventoryField></div></InventoryEditor>}
    {modal==='count'&&countLine&&<InventoryEditor title={countLine.itemCode+' · 实盘录入'} label="实盘数量录入" draft={countDraft} busy={busy} failure={failure} onClose={()=>setModal(null)} onSubmit={saveCount}><dl className="mb-4 grid grid-cols-2 gap-4 text-sm"><InventoryInfo label="账面数量" value={number(countLine.bookQuantity)+' '+countLine.unit}/><InventoryInfo label="账面金额" value={money(countLine.bookAmount)}/></dl><div className="grid gap-4 sm:grid-cols-2"><InventoryField label={'实盘数量（'+countLine.unit+'）'}><input aria-label="实盘数量" required type="number" min="0" step="any" className={inputClass} value={countDraft.actualQuantity} onChange={event=>setCountDraft({...countDraft,actualQuantity:event.target.value})}/></InventoryField><InventoryField label="新发现存货单位成本"><input aria-label="新发现存货单位成本" type="number" min="0" step="any" disabled={countLine.bookQuantity>stocktakeEpsilon} className={inputClass} value={countDraft.actualUnitCost} onChange={event=>setCountDraft({...countDraft,actualUnitCost:event.target.value})}/></InventoryField><InventoryField label="差异原因"><input aria-label="差异原因" className={inputClass} value={countDraft.reason} onChange={event=>setCountDraft({...countDraft,reason:event.target.value})}/></InventoryField></div><dl className="mt-4 grid grid-cols-2 gap-4 border-t border-slate-200 pt-4 text-sm dark:border-[#26303d]"><InventoryInfo label="差异数量预核" value={variance?number(variance.varianceQuantity)+' '+countLine.unit:'尚未完成录入'}/><InventoryInfo label="差异金额预核" value={variance?money(variance.varianceAmount):'尚未完成录入'}/></dl></InventoryEditor>}
    {modal==='add'&&<InventoryEditor title="增加盘点存货" label="增加盘点存货" draft={addItemId} busy={busy} failure={failure} onClose={()=>setModal(null)} onSubmit={add}><InventoryField label="存货档案"><select aria-label="存货档案" required className={inputClass} value={addItemId} onChange={event=>setAddItemId(event.target.value)}><option value="">请选择存货</option>{available.map(row=><option key={row.id} value={row.id}>{row.itemCode} · {row.itemName} · {row.unit}</option>)}</select></InventoryField></InventoryEditor>}
    {modal==='confirm'&&selected&&<DocumentDialog title="确认盘点并生成调整" label="盘点确认" busy={busy} width="max-w-2xl" onClose={()=>setModal(null)}><form onSubmit={confirm}>{failure&&<p role="alert" className="px-4 pt-3 text-sm text-red-700 dark:text-red-300">{failure}</p>}<fieldset disabled={busy} className="min-w-0 space-y-4 p-4"><dl className="grid grid-cols-2 gap-4 text-sm"><InventoryInfo label="盘点单" value={selected.stocktakeNo}/><InventoryInfo label="差异明细" value={summary.different+' 项'}/><InventoryInfo label="盘盈金额" value={money(summary.gain)}/><InventoryInfo label="盘亏金额" value={money(summary.loss)}/></dl>{summary.different?<><InventorySubjectPicker label="盘点差异科目" value={adjustmentCode} companyId={companyId!} subjects={adjustmentChoices} onChange={setAdjustmentCode}/><p className={'text-xs '+muted}>确认后库存调整已核验，生成的调整凭证仍为待审核草稿。</p></>:<p className="text-sm">无盘点差异，不生成调整凭证。</p>}</fieldset><footer className="flex justify-end gap-2 border-t border-slate-200 p-4 dark:border-[#26303d]"><button type="button" disabled={busy} className={button} onClick={()=>setModal(null)}>取消</button><button type="submit" disabled={busy} className={button+' bg-[#145369] text-white hover:bg-[#0f4052]'}><CheckCircle2 className="h-3.5 w-3.5"/>{busy?'确认中...':'确认并生成调整'}</button></footer></form></DocumentDialog>}
  </main>
}
