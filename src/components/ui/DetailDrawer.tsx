import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

interface DetailDrawerProps {
  title: string
  subtitle?: string
  label?: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  busy?: boolean
  widthClass?: string
  includeDialogRole?: boolean
}

export function DetailDrawer({
  title,
  subtitle,
  label = title,
  onClose,
  children,
  footer,
  busy = false,
  widthClass = 'max-w-2xl',
  includeDialogRole = true,
}: DetailDrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    panelRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      if (previous?.isConnected) previous.focus()
    }
  }, [busy, onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/35 backdrop-blur-[1px]"
      {...(includeDialogRole ? { role: 'dialog', 'aria-modal': true, 'aria-label': label } : {})}
      onClick={() => {
        if (!busy) onClose()
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className={`animate-slide-in-right flex h-full w-full flex-col border-l border-slate-200 bg-white text-slate-900 shadow-elevated outline-none dark:border-[#26303d] dark:bg-[#141b23] dark:text-slate-100 ${widthClass}`}
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-[#26303d]">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="关闭窗口"
            title="关闭窗口"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:border-[#344254] dark:text-slate-400 dark:hover:bg-[#1c2430] dark:hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && (
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50/70 px-5 py-3 dark:border-[#26303d] dark:bg-[#19212b]">
            {footer}
          </footer>
        )}
      </div>
    </div>
  )
}
