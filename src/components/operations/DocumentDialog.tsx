import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

export function DocumentDialog({ title, label = title, onClose, children, busy = false, width = 'max-w-5xl' }: { title: string; label?: string; onClose: () => void; children: ReactNode; busy?: boolean; width?: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); return () => dialog?.close() }, [])
  return <dialog ref={ref} aria-label={label} onCancel={event => { event.preventDefault(); if (!busy) onClose() }} className={'m-auto max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] overflow-auto rounded-lg border border-slate-200 bg-white p-0 text-slate-900 shadow-elevated backdrop:bg-slate-950/45 backdrop:backdrop-blur-[1px] dark:border-[#26303d] dark:bg-[#141b23] dark:text-slate-100 ' + width}>
    <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3.5 dark:border-[#26303d] dark:bg-[#141b23]"><h2 className="min-w-0 break-words text-sm font-semibold">{title}</h2><button type="button" disabled={busy} onClick={onClose} aria-label="关闭窗口" title="关闭窗口" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:border-[#344254] dark:text-slate-400 dark:hover:bg-[#1c2430] dark:hover:text-white"><X className="h-4 w-4" /></button></header>
    {children}
  </dialog>
}
