import { Check, Eye, FileCheck2, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { TaxRules, TaxTaskDocument, taxButton, taxCell, taxInput, taxMuted, taxNumber } from '../../components/operations/TaxTaskDocument'
import { automationApi, type TaxDeclarationTask } from '../../lib/api'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { assertTaxSnapshotCurrent, canConfirmTaxTask, receiptTime, taxAmountTotals, taxCollectionLabel, taxPaymentLabel, taxStage, taxTaskMatchesView, taxValidationLabel, validateTaxTasks } from '../../lib/taxWorkflow.js'
import { useTaxData } from '../../lib/useTaxData'

type View = 'overview'|'vat'|'withholding'|'stamp'|'income'|'socialSecurity'|'finance'|'nonTax'|'receipts'
const definitions: Record<View, { title: string; source: Array<[string,string]> }> = {
  overview: { title:'税务报表总览',source:[] },
  vat: { title:'增值税及附加',source:[['/invoices/output','销项发票'],['/invoices/input','进项发票']] },
  withholding: { title:'扣缴所得税',source:[['/payroll','薪酬表'],['/employees','人员登记'],['/special-deductions','专项扣除']] },
  stamp: { title:'印花税',source:[['/documents','单据登记']] },
  income: { title:'企业所得税',source:[['/reports/income-statement','利润表']] },
  socialSecurity: { title:'社保费',source:[['/social-security','社保公积金'],['/employees','人员登记']] },
  finance: { title:'财报报送',source:[['/reports/balance-sheet','资产负债表'],['/reports/income-statement','利润表'],['/reports/cash-flow','现金流量表']] },
  nonTax: { title:'非税收入',source:[] },
  receipts: { title:'回执缴款书',source:[] },
}

function TaxReportWorkspace({view}:{view:View}) {
  const data=useTaxData();const definition=definitions[view]
  const [params,setParams]=useSearchParams()
  const [keyword,setKeyword]=useState('');const [mode,setMode]=useState<'list'|'statement'>(view==='overview'||view==='receipts'?'list':'statement')
  const [selectedId,setSelectedId]=useState('');const [page,setPage]=useState(1);const [pageSize,setPageSize]=useState(20)
  const [confirming,setConfirming]=useState<TaxDeclarationTask|null>(null);const [ack,setAck]=useState(false);const [busy,setBusy]=useState(false);const [failure,setFailure]=useState('');const [notice,setNotice]=useState('')
  useEffect(()=>{setKeyword('');setPage(1);setSelectedId('');setConfirming(null);setBusy(false);setFailure('');setNotice('');setAck(false)},[data.key,view])
  const tasks=data.tasks.filter(row=>taxTaskMatchesView(view,row))
  const filtered=tasks.filter(row=>[row.taxType,row.formName,row.sourceSnapshot,row.receiptNo,row.paymentNo,taxStage(row)].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const pagination=paginateOperationalRows(filtered,page,pageSize)
  const requested=params.get('task')
  const selected=filtered.find(row=>row.id===(requested||selectedId||filtered[0]?.id))
  const totals=taxAmountTotals(tasks)
  const open=(row:TaxDeclarationTask)=>{setParams({task:row.id},{replace:true});setSelectedId(row.id);setMode('statement')}
  const showConfirm=(row:TaxDeclarationTask)=>{setConfirming(row);setAck(false);setFailure('')}
  const confirm=async()=>{
    if(!data.ready||!confirming||!ack||busy||!data.companyId||!canConfirmTaxTask(confirming))return
    const stamp=data.captureScope();const original=confirming;setBusy(true);setFailure('')
    try{
      const fresh=await automationApi.getTaxDeclarationTasks(data.scope)
      if(!fresh.success)throw new Error(fresh.error||'确认前重新读取失败')
      validateTaxTasks(fresh.data,data.scope)
      const current=fresh.data!.find(row=>row.id===original.id)
      if(!data.isCurrent(stamp))return
      assertTaxSnapshotCurrent(original,current,data.scope)
      if(!current||!canConfirmTaxTask(current))throw new Error('事项快照或状态已变化，请关闭窗口并刷新后重新复核')
      const result=await automationApi.confirmTaxDeclarationTask({id:original.id,companyId:data.companyId})
      if(!result.success||!result.data)throw new Error(result.error||'本地确认失败')
      validateTaxTasks([result.data],data.scope)
      if(result.data.id!==original.id||result.data.declarationStatus!=='confirmed'||result.data.snapshotVersion<=original.snapshotVersion)throw new Error('确认回读与原事项不一致，请刷新核对，勿重复提交')
      if(data.isCurrent(stamp)){setConfirming(null);setNotice(original.formName+'已完成本地确认，尚未提交税局。');await data.refresh()}
    }catch(error){if(data.isCurrent(stamp))setFailure(documentErrorMessage(error))}
    finally{if(data.isCurrent(stamp))setBusy(false)}
  }
  const amountExport=view==='finance'?['登记金额']:['计税依据登记','抵扣/减免登记','应缴金额登记']
  const headers=view==='receipts'?['税种','申报表','所属期','事项状态','回执号码','回执收取时间','缴款状态','缴款书号码','本地确认人','快照版本','任务指纹']:['税种','申报表','所属期','取数状态','校验状态','事项状态',...amountExport,'风险项','来源快照','本地确认人','快照版本','任务指纹']
  const exportRows=filtered.map(row=>view==='receipts'?[row.taxType,row.formName,row.period,taxStage(row),row.receiptNo||'未记录',receiptTime(row),taxPaymentLabel(row),row.paymentNo||'未记录',row.confirmedBy||'未记录',row.snapshotVersion,row.snapshotFingerprint||'未生成']:[row.taxType,row.formName,row.period,taxCollectionLabel(row),taxValidationLabel(row),taxStage(row),...(view==='finance'?[row.payableAmount]:[row.taxableAmount,row.deductionAmount,row.payableAmount]),row.riskCount,row.sourceSnapshot||'未记录',row.confirmedBy||'未记录',row.snapshotVersion,row.snapshotFingerprint||'未生成'])
  const exportStamp=data.captureScope()
  const exportNotice=(message:string)=>{if(data.isCurrent(exportStamp))setNotice(message)}
  const exportFormats={'快照版本':'0','风险项':'0'}
  const actions=(row:TaxDeclarationTask)=><div className="flex flex-wrap justify-end gap-2"><button type="button" title="只读查看申报快照" aria-label={'查看申报事项 '+row.formName} disabled={busy} className={taxButton+' w-8 px-0'} onClick={()=>open(row)}><Eye className="h-3.5 w-3.5"/></button>{view!=='receipts'&&<button type="button" title="人工复核后执行本地确认，不提交税局" aria-label={'本地确认 '+row.formName} disabled={!data.ready||busy||!canConfirmTaxTask(row)} className={taxButton+' w-8 px-0'} onClick={()=>showConfirm(row)}><Check className="h-3.5 w-3.5"/></button>}</div>
  return <main data-operational-export-root className="@container min-w-0 rounded-lg border border-slate-200/90 bg-white text-slate-900 shadow-card dark:border-[#26303d] dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">{definition.title}</h1><p className={'mt-1 break-words text-xs '+taxMuted}>{data.company?.name||'未选择账套'} · {data.period||'未选择账期'}</p></div><div className="flex min-w-0 flex-wrap gap-2"><button type="button" title="重新读取申报事项，不重建快照" aria-label="刷新事项" onClick={()=>void data.refresh()} disabled={busy} className={taxButton+' w-8 px-0'}><RefreshCw className="h-3.5 w-3.5"/></button><OperationalExportActions sourceResource="tax" title={definition.title+'登记'} companyName={data.company?.name} periodLabel={data.period} exportHeaders={headers} exportRows={exportRows} exportColumnFormats={exportFormats} disabled={!data.ready||busy} key={data.key} onNotice={exportNotice}/></div></header>
    {notice&&<p role="status" className="break-words px-4 py-2 text-sm">{notice}</p>}
    {(data.error||data.scopeError)&&<p role="alert" className="break-words px-4 py-3 text-sm text-red-700 dark:text-red-300">{documentErrorMessage(data.error||data.scopeError)}</p>}
    <dl className="grid grid-cols-2 border-b border-slate-200 sm:grid-cols-4 dark:border-[#26303d]">{[['本期事项',tasks.length+' 项'],['本地已确认',tasks.filter(row=>row.declarationStatus==='confirmed').length+' 项'],[view==='finance'?'报送登记项':view==='receipts'?'回执号码已登记':'登记应缴合计',view==='finance'?tasks.length+' 项':view==='receipts'?tasks.filter(row=>Boolean(row.receiptNo)).length+' 项':taxNumber(totals.payable)],['风险待复核',tasks.filter(row=>row.riskCount>0||row.validationStatus==='failed'||row.validationStatus==='review_required').length+' 项']].map(([label,value])=><div key={label} className="min-w-0 border-r border-slate-200 px-4 py-2.5 last:border-r-0 dark:border-[#26303d]"><dt className={'text-xs '+taxMuted}>{label}</dt><dd className="mt-1 break-all text-base font-semibold tabular-nums">{data.ready?value:'—'}</dd></div>)}</dl>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]"><input aria-label="搜索税务事项" placeholder="税种 / 表单 / 来源 / 回执" value={keyword} onChange={event=>{setKeyword(event.target.value);setPage(1)}} className={taxInput+' max-w-md'}/><div className="flex flex-wrap gap-2"><button type="button" aria-pressed={mode==='list'} onClick={()=>setMode('list')} className={taxButton}>任务清单</button><button type="button" aria-pressed={mode==='statement'} onClick={()=>setMode('statement')} className={taxButton}>快照复核单</button></div></div>
    {!data.companyId||!data.period?<p className="p-6 text-sm">请选择账套和账期。</p>:data.loading?<p className="p-6 text-sm">正在读取申报事项...</p>:data.ready&&filtered.length===0?<p className="p-6 text-sm">{tasks.length?'当前筛选没有申报事项。':'本期没有此类申报登记。'}</p>:null}
    {data.ready&&filtered.length>0&&(mode==='statement'?<><div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]"><label className="grid min-w-0 max-w-xl flex-1 gap-1 text-xs">申报事项<select aria-label="申报事项" className={taxInput} value={selected?.id||''} onChange={event=>{setSelectedId(event.target.value);setParams({task:event.target.value},{replace:true})}}>{!selected&&<option value="">指定事项不在当前筛选范围</option>}{filtered.map(row=><option key={row.id} value={row.id}>{row.taxType} · {row.formName}</option>)}</select></label>{selected&&actions(selected)}</div>{selected?<TaxTaskDocument task={selected}/>:<p role="alert" className="p-6 text-sm">指定申报事项不存在于当前账套、账期或筛选范围。</p>}</>:<>
      <table aria-label={definition.title+'清单'} className="hidden w-full table-fixed text-left text-xs @[58rem]:table"><colgroup>{['30%','22%','24%','14%','10%'].map((width,index)=><col key={index} style={{width}}/>)}</colgroup><thead className="bg-slate-50/90 dark:bg-[#18202a]"><tr>{['税种 / 申报事项',view==='receipts'?'回执登记':'取数 / 校验',view==='receipts'?'缴款登记':'事项状态',view==='receipts'?'收取时间':'应缴金额登记','操作'].map(label=><th key={label} scope="col" className={taxCell}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row=><tr key={row.id}><td className={taxCell}><button type="button" onClick={()=>open(row)} className="break-words text-left font-medium text-[#145369] hover:underline dark:text-[#67c6df]">{row.formName}</button><p className={'mt-1 '+taxMuted}>{row.taxType} · {row.period}</p></td><td className={taxCell}>{view==='receipts'?<><p>{row.receiptNo||'未收回执'}</p><p className={'mt-1 '+taxMuted}>{taxStage(row)}</p></>:<><p>{taxCollectionLabel(row)} · {taxValidationLabel(row)}</p><p className={'mt-1 '+taxMuted}>风险登记 {row.riskCount} 项</p></>}</td><td className={taxCell}>{view==='receipts'?<><p>{taxPaymentLabel(row)}</p><p className={'mt-1 '+taxMuted}>{row.paymentNo||'未记录缴款书号码'}</p></>:<><p>{taxStage(row)}</p><p className={'mt-1 '+taxMuted}>{row.confirmedBy||'未记录复核人'}</p></>}</td><td className={taxCell+' tabular-nums'}>{view==='receipts'?receiptTime(row):view==='finance'?'不计为税额':taxNumber(row.payableAmount)}</td><td className={taxCell}>{actions(row)}</td></tr>)}</tbody></table>
      <div className="divide-y divide-slate-200 @[58rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row=><article key={row.id} className="min-w-0 p-3 text-xs"><h2 className="break-words font-semibold">{row.formName}</h2><p className={'mt-1 '+taxMuted}>{row.taxType} · {row.period}</p><dl className="mt-3 grid grid-cols-2 gap-3">{[['事项状态',taxStage(row)],[view==='receipts'?'缴款状态':'取数 / 校验',view==='receipts'?taxPaymentLabel(row):taxCollectionLabel(row)+' · '+taxValidationLabel(row)],[view==='receipts'?'回执号码':'应缴金额登记',view==='receipts'?row.receiptNo||'未记录':view==='finance'?'不计为税额':taxNumber(row.payableAmount)],[view==='receipts'?'回执收取时间':'风险项登记',view==='receipts'?receiptTime(row):row.riskCount+' 项']].map(([label,value])=><div key={label} className="min-w-0"><dt className={taxMuted}>{label}</dt><dd className="mt-1 break-words tabular-nums">{value}</dd></div>)}</dl><div className="mt-3">{actions(row)}</div></article>)}</div>
      <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={setPageSize}/>
    </>)}
    <TaxRules><p>本页为实际申报任务及原取数快照复核，不是已填制的法定税务申报表。财报报送的登记金额不计入应缴税额合计。</p>{definition.source.length>0&&<p className="flex flex-wrap gap-4">{definition.source.map(([path,label])=><Link key={path} to={path} className="text-[#145369] underline dark:text-[#67c6df]">{label}</Link>)}</p>}</TaxRules>
    {confirming&&data.ready&&<DocumentDialog title="确认本地申报事项" label="确认本地申报事项" width="max-w-2xl" busy={busy} onClose={()=>setConfirming(null)}>{failure&&<p role="alert" className="break-words p-4 text-sm text-red-700 dark:text-red-300">{failure}</p>}<div className="p-4 text-sm"><p className="break-words font-semibold">{confirming.formName}</p><p className={'mt-2 '+taxMuted}>{confirming.period} · v{confirming.snapshotVersion} · 应缴登记 {taxNumber(confirming.payableAmount)} 元</p><label className="mt-4 flex items-start gap-2"><input type="checkbox" aria-label="确认已复核此快照" checked={ack} disabled={busy} onChange={event=>setAck(event.target.checked)} className="mt-1 shrink-0"/>已复核此版本的取数、校验及金额。此次仅作本地确认，不提交税局或发起扣款。</label></div><footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" disabled={busy} onClick={()=>setConfirming(null)} className={taxButton}>取消</button><button type="button" disabled={!ack||busy||!canConfirmTaxTask(confirming)} onClick={()=>void confirm()} className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50"><FileCheck2 className="h-3.5 w-3.5"/>{busy?'确认中...':'确认本地申报'}</button></footer></DocumentDialog>}
  </main>
}

export function TaxReportOverviewWorkspace(){return <TaxReportWorkspace view="overview"/>}
export function VatTaxReportWorkspace(){return <TaxReportWorkspace view="vat"/>}
export function WithholdingTaxReportWorkspace(){return <TaxReportWorkspace view="withholding"/>}
export function StampTaxReportWorkspace(){return <TaxReportWorkspace view="stamp"/>}
export function IncomeTaxReportWorkspace(){return <TaxReportWorkspace view="income"/>}
export function SocialSecurityTaxReportWorkspace(){return <TaxReportWorkspace view="socialSecurity"/>}
export function FinanceTaxReportWorkspace(){return <TaxReportWorkspace view="finance"/>}
export function NonTaxRevenueReportWorkspace(){return <TaxReportWorkspace view="nonTax"/>}
export function DeclarationReceiptWorkspace(){return <TaxReportWorkspace view="receipts"/>}
