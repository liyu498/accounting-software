import {useEffect,useState} from 'react'
import {Copy,Download,Eye,Image,RefreshCw} from 'lucide-react'
import {useAttachmentRecords,attachmentPermission,downloadAttachmentOriginal,copyAttachmentAssociations,type AttachmentView} from '../../lib/attachmentOriginals'
import {AttachmentRecordDetails,attachmentStateLabel} from './AttachmentRecordDetails'
import {AttachmentOriginalPreview} from './AttachmentOriginalPreview'
import {formatLocalFileSize} from '../../lib/localFileRegistry'
import {MAX_ATTACHMENT_PREVIEW_BYTES} from '../../lib/attachmentOriginalWorkflow.js'

const button='flex h-8 w-8 items-center justify-center border border-slate-300 disabled:opacity-50 dark:border-[#2e3a4a]'
export function VoucherElectronicAttachments({companyId,period,voucherId,copySources=[]}:{companyId:string;period:string;voucherId:string;copySources?:string[]}){
  const [open,setOpen]=useState(Boolean(copySources.length))
  const data=useAttachmentRecords(companyId,period,open&&Boolean(companyId&&period&&voucherId),voucherId),[detail,setDetail]=useState<AttachmentView|null>(null),[preview,setPreview]=useState<AttachmentView|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState('')
  useEffect(()=>{setDetail(null);setPreview(null);setError('');setBusy('')},[companyId,period,voucherId])
  const [remaining,setRemaining]=useState<string[]>([])
  const sourceKey=JSON.stringify(copySources)
  useEffect(()=>{setRemaining([...new Set(copySources.filter(id=>typeof id==='string'&&id&&id!==voucherId))]);if(copySources.length)setOpen(true)},[companyId,period,voucherId,sourceKey])
  const retryCopy=async()=>{
    const stamp=data.captureScope();setBusy('copy');setError('')
    try{for(const source of remaining){await copyAttachmentAssociations({companyId,period},source,voucherId);if(data.isCurrent(stamp))setRemaining(rows=>rows.filter(id=>id!==source))}}catch(e){if(data.isCurrent(stamp))setError('现有草稿保持不变，附件关联仍未完成：'+String(e))}finally{if(data.isCurrent(stamp))setBusy('')}
  }
  const rows=data.rows.filter(v=>v.raw.entity_kind==='voucher'?v.raw.entity_id===voucherId:!v.raw.entity_kind&&v.raw.record.related_document===voucherId)
  const download=async(v:AttachmentView)=>{const stamp=data.captureScope();setBusy(v.raw.record.id);setError('');try{await downloadAttachmentOriginal(v.raw)}catch(e){if(data.isCurrent(stamp))setError(String(e))}finally{if(data.isCurrent(stamp))setBusy('')}}
  return <details open={open} onToggle={e=>{if(e.target===e.currentTarget)setOpen(e.currentTarget.open)}} className="min-w-0 border-b border-slate-200 px-4 py-2 dark:border-[#2e3a4a]"><summary className="cursor-pointer text-xs font-medium">电子附件{open?`（${data.ready?rows.length:'未取数'}）`:''}</summary>
    <div className="flex justify-end pt-2"><button type="button" className={button} title="刷新凭证电子附件" aria-label="刷新凭证电子附件" disabled={Boolean(busy)} onClick={()=>void data.refresh()}><RefreshCw className="h-4 w-4"/></button></div>
    {remaining.length>0&&<button type="button" className="mt-2 inline-flex h-8 items-center gap-1 border border-slate-300 px-2 text-xs disabled:opacity-50 dark:border-[#2e3a4a]" disabled={Boolean(busy)||!data.ready||!attachmentPermission({source_resource:'vouchers',entity_kind:null},'edit')} onClick={()=>void retryCopy()}><Copy className="h-4 w-4"/>补齐电子附件关联</button>}
    {(data.error||error)&&<p role="alert" className="py-3 text-xs text-red-700 [overflow-wrap:anywhere] dark:text-red-300">读取或保存附件未完成：{data.error||error}</p>}
    {data.loading?<p className="py-3 text-xs">正在读取实际电子附件…</p>:data.ready&&!rows.length?<p className="py-3 text-xs text-slate-600 dark:text-slate-400">当前凭证没有已登记的电子附件。</p>:null}
    {rows.map(v=><article key={v.raw.record.id} className="min-w-0 border-b border-slate-200 py-3 text-xs last:border-0 dark:border-[#26303d]"><strong className="font-medium [overflow-wrap:anywhere]">{v.raw.record.file_name}</strong><p className="mt-1 text-slate-600 dark:text-slate-400">{v.raw.record.file_format} · {formatLocalFileSize(v.raw.record.file_size)} · {attachmentStateLabel(v.raw.original_state)}{!v.raw.entity_kind?' · 历史关联未核实':''}</p><div className="mt-2 flex flex-wrap gap-2"><button type="button" className={button} title="查看电子附件登记" aria-label={'查看电子附件登记 '+v.raw.record.id} onClick={()=>setDetail(v)}><Eye className="h-4 w-4"/></button><button type="button" className={button} title="预览电子附件原件" aria-label={'预览电子附件原件 '+v.raw.record.id} disabled={v.raw.original_state!=='stored'||v.raw.original_size!>MAX_ATTACHMENT_PREVIEW_BYTES||!(v.raw.original_mime==='application/pdf'||v.raw.original_mime?.startsWith('image/'))} onClick={()=>setPreview(v)}><Image className="h-4 w-4"/></button><button type="button" className={button} title="另存电子附件原件" aria-label={'另存电子附件原件 '+v.raw.record.id} disabled={Boolean(busy)||v.raw.original_state!=='stored'||!attachmentPermission(v.raw,'export')} onClick={()=>void download(v)}><Download className="h-4 w-4"/></button></div></article>)}
    {detail&&detail.raw.record.company_id===companyId&&attachmentPermission(detail.raw,'view')&&<AttachmentRecordDetails view={detail} onClose={()=>setDetail(null)}/>}
    {preview&&preview.raw.record.company_id===companyId&&attachmentPermission(preview.raw,'view')&&<AttachmentOriginalPreview row={preview.raw} onClose={()=>setPreview(null)}/>}
  </details>
}
