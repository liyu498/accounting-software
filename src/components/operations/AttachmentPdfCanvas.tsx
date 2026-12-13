import {useEffect,useRef,useState} from 'react'
import {ChevronLeft,ChevronRight,ZoomIn,ZoomOut,RotateCcw} from 'lucide-react'
import type {PDFDocumentProxy,PDFDocumentLoadingTask} from 'pdfjs-dist/legacy/build/pdf.mjs'
const button='inline-flex h-8 w-8 shrink-0 items-center justify-center border border-slate-300 disabled:opacity-50 dark:border-[#2e3a4a]'
export default function AttachmentPdfCanvas({bytes}:{bytes:Uint8Array}){
  const [pdf,setPdf]=useState<PDFDocumentProxy|null>(null),[page,setPage]=useState(1),[zoom,setZoom]=useState(1),[width,setWidth]=useState(300),[error,setError]=useState(''),[loading,setLoading]=useState(true)
  const host=useRef<HTMLDivElement>(null),frame=useRef<HTMLDivElement>(null)
  const engine=useRef<typeof import('../../lib/pdfEngine')|null>(null)
  useEffect(()=>{
    let active=true;setPdf(null);setPage(1);setZoom(1);setError('');setLoading(true)
    const base=new URL(import.meta.env.BASE_URL+'pdfjs/',location.href).href
    let task:PDFDocumentLoadingTask|null=null
    void(async()=>{
      const loaded=await import('../../lib/pdfEngine');if(!active)return
      engine.current=loaded
      // Canvas rendering only: no annotation HTML, links, scripting sandbox, or XFA layer.
      task=loaded.getDocument({data:bytes.slice(),cMapUrl:base+'cmaps/',standardFontDataUrl:base+'standard_fonts/',wasmUrl:base+'wasm/',iccUrl:base+'iccs/',useWorkerFetch:true,enableXfa:false,stopAtErrors:true,maxImageSize:16_000_000,canvasMaxAreaInBytes:64_000_000})
      const doc=await task.promise;if(active)setPdf(doc)
    })().catch(e=>{if(active){setError(e?.name==='PasswordException'?'PDF已加密，需要密码，当前不能预览，可另存原件。':'PDF原件无法解析：'+String(e));setLoading(false)}})
    return()=>{active=false;void task?.destroy().catch(()=>{})}
  },[bytes])
  useEffect(()=>{
    const node=frame.current;if(!node)return
    const observer=new ResizeObserver(()=>setWidth(Math.max(1,node.clientWidth-2)));observer.observe(node)
    setWidth(Math.max(1,node.clientWidth-2));return()=>observer.disconnect()
  },[])
  useEffect(()=>{
    if(!pdf||!host.current||!engine.current)return
    const annotationMode=engine.current.AnnotationMode.DISABLE
    let active=true,task:any=null;setLoading(true);setError('');host.current.replaceChildren()
    void(async()=>{
      const source=await pdf.getPage(page);if(!active)return
      const original=source.getViewport({scale:1}),viewport=source.getViewport({scale:width/original.width*zoom})
      const ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(16_000_000/(viewport.width*viewport.height)))
      if(!Number.isFinite(ratio)||ratio<=0||viewport.width<=0||viewport.height<=0)throw Error('PDF页面尺寸无效')
      const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.floor(viewport.width*ratio));canvas.height=Math.max(1,Math.floor(viewport.height*ratio))
      canvas.style.width=`${viewport.width}px`;canvas.style.height=`${viewport.height}px`;canvas.setAttribute('aria-label',`PDF第${page}页`);canvas.setAttribute('role','img');canvas.dataset.originalDocument='true'
      task=source.render({canvas,viewport,transform:[ratio,0,0,ratio,0,0],annotationMode})
      await task.promise
      if(active&&host.current){host.current.replaceChildren(canvas);setLoading(false)}
    })().catch(e=>{if(active&&e?.name!=='RenderingCancelledException'){setError('PDF页面渲染失败：'+String(e));setLoading(false)}})
    return()=>{active=false;task?.cancel()}
  },[pdf,page,width,zoom])
  return <div className="min-w-0">
    <div className="mb-3 flex min-w-0 flex-wrap items-center justify-center gap-2 text-xs">
      <button className={button} type="button" aria-label="上一页原件" title="上一页" disabled={!pdf||page<=1||loading} onClick={()=>setPage(p=>p-1)}><ChevronLeft className="h-4 w-4"/></button><span aria-live="polite">第 {page} / {pdf?.numPages??'…'} 页</span><button className={button} type="button" aria-label="下一页原件" title="下一页" disabled={!pdf||page>=(pdf?.numPages??1)||loading} onClick={()=>setPage(p=>p+1)}><ChevronRight className="h-4 w-4"/></button>
      <button className={button} type="button" title="缩小原件" aria-label="缩小原件" disabled={!pdf||zoom<=1||loading} onClick={()=>setZoom(z=>Math.max(1,z-.25))}><ZoomOut className="h-4 w-4"/></button><span>{Math.round(zoom*100)}%</span><button className={button} type="button" title="放大原件" aria-label="放大原件" disabled={!pdf||zoom>=2||loading} onClick={()=>setZoom(z=>Math.min(2,z+.25))}><ZoomIn className="h-4 w-4"/></button><button className={button} type="button" title="适合宽度" aria-label="原件适合宽度" disabled={!pdf||loading} onClick={()=>setZoom(1)}><RotateCcw className="h-4 w-4"/></button>
    </div>
    {loading&&<p role="status" className="py-4 text-xs">正在渲染原件…</p>}{error&&<p role="alert" className="py-4 text-xs text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{error}</p>}
    <div ref={frame} tabIndex={0} role="region" aria-label="PDF原件滚动区域" className="max-h-[65dvh] min-w-0 overflow-auto bg-neutral-200 dark:bg-[#18202a]"><div ref={host} className="min-w-0"/></div>
  </div>
}
