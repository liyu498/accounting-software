import { useEffect, useState, type ReactNode } from 'react'
import { FileText, Paperclip } from 'lucide-react'
import { formatLocalFileSize } from '../../lib/localFileRegistry'

type Reference = { title: string; fields: Array<[string, ReactNode]> }

function PendingAttachmentPreview({ file }: { file: File }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!/\.(png|jpe?g)$/i.test(file.name) || (file.type && !/^image\/(png|jpeg)$/i.test(file.type))) return
    const objectUrl = URL.createObjectURL(file)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [file])
  return <li className="min-w-0 py-2">
    <p className="flex items-start gap-1.5 font-medium"><FileText aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span className="break-all">{file.name}</span></p>
    <p className="mt-1 text-slate-600 dark:text-slate-400">{formatLocalFileSize(file.size)} · 待归档</p>
    {url && <img src={url} alt={file.name + '预览'} className="mt-2 max-h-56 w-full rounded border border-slate-200 bg-slate-50 object-contain dark:border-[#26303d] dark:bg-[#0e131a]" />}
    {/\.(pdf|ofd)$/i.test(file.name) && <p className="mt-1 text-slate-600 dark:text-slate-400">保存凭证后可在「电子附件」中快速预览原件。</p>}
  </li>
}

export function VoucherReferencePanel({ references, pending, savedAttachments, addAttachment, disabled }: {
  references: Reference[]
  pending: File[]
  savedAttachments?: ReactNode
  addAttachment: () => void
  disabled: boolean
}) {
  return <aside id="voucher-reference-panel" aria-label="单据对照资料" className="min-w-0 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white text-xs dark:divide-[#26303d] dark:border-[#26303d] dark:bg-[#141b23]">
    <header className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
      <h2 className="text-sm font-semibold">单据对照</h2>
      <button type="button" onClick={addAttachment} disabled={disabled} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 px-2 text-[#145369] hover:bg-[#e9f3f6] disabled:opacity-50 dark:border-[#344254] dark:text-[#67c6df] dark:hover:bg-[#132b36]"><Paperclip aria-hidden className="h-3.5 w-3.5" />添加对照附件</button>
    </header>
    {!references.length && !pending.length && !savedAttachments && <p className="p-3 text-slate-600 dark:text-slate-400">暂无来源单据或附件，可添加本机文件对照录入。</p>}
    {references.map((reference) => <section key={reference.title} className="px-3 py-2.5">
      <h3 className="break-all font-semibold">{reference.title}</h3>
      <dl className="mt-2 space-y-1.5">
        {reference.fields.map(([label, value]) => <div key={label} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2">
          <dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] tabular-nums">{value || '未登记'}</dd>
        </div>)}
      </dl>
    </section>)}
    {pending.length > 0 && <section className="px-3 py-2">
      <h3 className="font-semibold">待归档附件（{pending.length}）</h3>
      <ul className="divide-y divide-slate-200 dark:divide-[#26303d]">{pending.map(file => <PendingAttachmentPreview key={`${file.name}-${file.size}-${file.lastModified}`} file={file} />)}</ul>
    </section>}
    {savedAttachments}
  </aside>
}
