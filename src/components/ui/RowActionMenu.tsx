import { MoreHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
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
}: {
  label?: string
  items: RowActionItem[]
}) {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ top: number; right: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const estimatedHeight = items.length * 32 + 12
      const openUp = rect.bottom + estimatedHeight > window.innerHeight - 16
      setCoords({
        top: openUp ? Math.max(8, rect.top - estimatedHeight) : rect.bottom + 4,
        right: Math.max(8, window.innerWidth - rect.right),
      })
    }
    updatePosition()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [items.length, open])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 dark:border-[#344254] dark:text-slate-300 dark:hover:bg-[#1c2430] dark:hover:text-white"
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>
      {open && coords && (
        <>
          <div className="fixed inset-0 z-[70]" onClick={() => setOpen(false)} />
          <div
            role="menu"
            aria-label={label}
            style={{ top: coords.top, right: coords.right }}
            className="animate-fade-in fixed z-[80] min-w-[144px] rounded-md border border-slate-200 bg-white py-1 shadow-elevated dark:border-[#344254] dark:bg-[#1a232e]"
          >
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false)
                  item.onClick()
                }}
                className={cn(
                  'flex w-full items-center px-3 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                  item.tone === 'danger'
                    ? 'text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/40'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-[#222c3a]',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  )
}
