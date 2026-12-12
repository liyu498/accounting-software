import {lazy,Suspense,useEffect,useState} from 'react'
import {DocumentDialog} from './DocumentDialog'
import {readAttachmentOriginal} from '../../lib/attachmentOriginals'
import type {RawAttachmentRecord} from '../../lib/api'

const PdfCanvas=lazy(()=>import('./AttachmentPdfCanvas'))
function OriginalImage({bytes,row}:{bytes:Uint8Array;row:RawAttachmentRecord}){
  const [url,setUrl]=useState(''),[error,setError]=useState('')
  useEffect(()=>{const next=URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>],{type:row.original_mime!}));setUrl(next);return()=>URL.revokeObjectURL(next)},[bytes,row.original_mime])
  return error?<p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>:url?<img data-original-document alt={row.record.file_name} src={url} className="mx-auto max-h-[65dvh] max-w-full object-contain" onError={()=>setError('图片原件无法解码，可另存原件核对。')} onLoad={e=>{if(e.currentTarget.naturalWidth*e.currentTarget.naturalHeight>16_000_000)setError('图片像素过大，当前不能预览，可另存原件核对。')}}/>:null
}
export function AttachmentOriginalPreview({row,onClose}:{row:RawAttachmentRecord;onClose:()=>void}){
  const [bytes,setBytes]=useState<Uint8Array|null>(null),[error,setError]=useState('')
  useEffect(()=>{let active=true;setBytes(null);setError('');readAttachmentOriginal(row).then(value=>{if(active)setBytes(value)}).catch(e=>{if(active)setError(String(e))});return()=>{active=false}},[row])
  return <DocumentDialog title={row.record.file_name} label="附件原件预览" width="max-w-5xl" onClose={onClose}><div className="min-w-0 p-4">
    {error?<p role="alert" className="text-xs text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{error}</p>:!bytes?<p role="status" className="text-xs">正在核验并读取原件…</p>:row.original_mime==='application/pdf'?<Suspense fallback={<p role="status" className="text-xs">正在加载PDF查看器…</p>}><PdfCanvas bytes={bytes}/></Suspense>:row.original_mime?.startsWith('image/')?<OriginalImage bytes={bytes} row={row}/>:<p className="text-xs">此格式不能在页面内预览，请另存原件。</p>}
  </div></DocumentDialog>
}
