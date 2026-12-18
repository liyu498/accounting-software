import { ChevronDown, FileDown, FileSpreadsheet, Printer } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'

const control = 'inline-flex h-8 shrink-0 items-center justify-center border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#18202a]'
const item = 'flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-[#18202a]'

export function ExportSplitButton({ title, excelLabel = '导出Excel', pdfLabel = '导出PDF', disabled, excelRef, onExcel, onPdf, onPrint, status, 'aria-label': label }: {
  title: string
  excelLabel?: string
  pdfLabel?: string
  disabled?: boolean
  excelRef?: Ref<HTMLButtonElement>
  onExcel: () => void
  onPdf: () => void
  onPrint: () => void
  status?: string
  'aria-label': string
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const open = menuOpen && !disabled
  useEffect(() => { if (disabled) setMenuOpen(false) }, [disabled])
  useLayoutEffect(() => {
    if (!open) return
    const position = () => {
      const anchor = trigger.current?.getBoundingClientRect()
      const element = menu.current
      if (!anchor || !element) return
      const { width, height } = element.getBoundingClientRect()
      const top = anchor.bottom + 4 + height <= window.innerHeight - 8 ? anchor.bottom + 4 : anchor.top - height - 4
      element.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, anchor.right - width)) + 'px'
      element.style.top = Math.max(8, top) + 'px'
    }
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && !trigger.current?.contains(event.target)) setMenuOpen(false)
    }
    position()
    menu.current?.querySelector('button')?.focus()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    document.addEventListener('pointerdown', closeOutside, true)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      document.removeEventListener('pointerdown', closeOutside, true)
    }
  }, [open])
  const close = () => { setMenuOpen(false); trigger.current?.focus() }
  return <div role="group" aria-label={title + '导出操作'} className="inline-flex">
    <button ref={excelRef} type="button" className={control + ' gap-1.5 rounded-l-md border px-2.5'} disabled={disabled} onClick={onExcel}><FileSpreadsheet className="h-3.5 w-3.5" />{excelLabel}</button>
    <button ref={trigger} type="button" className={control + ' w-7 rounded-r-md border-y border-r px-0'} disabled={disabled} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setMenuOpen(value => !value)} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setMenuOpen(true) } }}><ChevronDown className="h-3.5 w-3.5" /></button>
    {open && createPortal(<div id={menuId} ref={menu} role="menu" aria-label={label} className="fixed z-[90] min-w-36 max-w-[calc(100vw-16px)] rounded-md border border-slate-200 bg-white py-1 shadow-elevated dark:border-[#344254] dark:bg-[#1a232e]" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return }
      if (event.key === 'Tab') { close(); return }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }}>
      <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => { close(); onPdf() }}><FileDown className="h-3.5 w-3.5" />{pdfLabel}</button>
      <button type="button" role="menuitem" tabIndex={-1} className={item} onClick={() => { close(); onPrint() }}><Printer className="h-3.5 w-3.5" />打印</button>
    </div>, trigger.current?.closest('dialog') ?? document.body)}
    {status !== undefined && <span className="sr-only" role="status" aria-live="polite">{status}</span>}
  </div>
}
