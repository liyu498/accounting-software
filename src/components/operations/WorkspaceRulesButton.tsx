import { ScrollText } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { DocumentDialog } from './DocumentDialog'

export function WorkspaceRulesButton({ title = '规则与日志', children }: { title?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" onClick={() => setOpen(true)} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-[#18202a]"><ScrollText className="h-3.5 w-3.5" />{title}</button>
    {open && <DocumentDialog title={title} width="max-w-2xl" onClose={() => setOpen(false)}>
      <div className="space-y-2 break-words p-4 text-xs leading-6 text-slate-700 dark:text-slate-300">{children}</div>
    </DocumentDialog>}
  </>
}
