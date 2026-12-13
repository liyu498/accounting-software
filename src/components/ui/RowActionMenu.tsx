import { MoreHorizontal } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../lib/utils'

export interface RowActionItem {
  id: string
  label: string
  onClick: () => void
  tone?: 'default' | 'danger'
  disabled?: boolean
}

export function RowActionMenu({
  label = '更多操作',
  items,
  disabled = false,
}: {
  label?: string
  items: RowActionItem[]
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ top: number; right: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const unavailable = disabled || !items.some(item => !item.disabled)

  useEffect(() => { if (unavailable) setOpen(false) }, [unavailable])

  useEffect(() => {
    if (!open || unavailable) return
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const estimatedHeight = Math.min(menuRef.current?.offsetHeight || items.length * 32 + 12, window.innerHeight - 16)
      const openUp = rect.bottom + estimatedHeight > window.innerHeight - 16
      setCoords({
        top: Math.max(8, Math.min(window.innerHeight - estimatedHeight - 8, openUp ? rect.top - estimatedHeight : rect.bottom + 4)),
        right: Math.max(8, Math.min(window.innerWidth - 152, window.innerWidth - rect.right)),
      })
    }
    updatePosition()
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        setOpen(false)
        return
      }
      if (!menuRef.current?.contains(document.activeElement) && document.activeElement !== triggerRef.current) return
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])
        const current = buttons.findIndex(button => button === document.activeElement)
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
        buttons[index]?.focus()
      }
    }
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [items.length, open, unavailable])

  useEffect(() => {
    if (open && coords && !unavailable) menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [open, Boolean(coords), unavailable])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        title={label}
        disabled={unavailable}
        aria-controls={open && !unavailable ? menuId : undefined}
        aria-haspopup="menu"
        aria-expanded={open && !unavailable}
        onClick={() => { if (!unavailable) setOpen((current) => !current) }}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:text-slate-300 dark:hover:bg-[#1c2430] dark:hover:text-white"
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>
      {open && coords && !unavailable && createPortal(
        <>
          <div className="fixed inset-0 z-[80]" onClick={() => setOpen(false)} />
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={label}
            style={{ top: coords.top, right: coords.right }}
            className="fixed z-[90] max-h-[calc(100dvh-16px)] min-w-[144px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-md border border-slate-200 bg-[color:var(--bg-elevated)] py-1 shadow-elevated dark:border-[#344254]"
          >
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                aria-label={item.label}
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false)
                  triggerRef.current?.focus()
                  item.onClick()
                }}
                className={cn(
                  'flex w-full items-center break-words px-3 py-1.5 text-left text-xs disabled:cursor-not-allowed disabled:opacity-40',
                  item.tone === 'danger'
                    ? 'text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/40'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-[#222c3a]',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </>, document.body
      )}
    </>
  )
}
