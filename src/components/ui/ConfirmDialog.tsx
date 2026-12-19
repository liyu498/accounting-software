import { useId, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

export interface ConfirmDialogOptions {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'default' | 'danger'
}

type Request = {
  options: ConfirmDialogOptions
  scope: string
  origin: HTMLElement | null
  wasDisabled: boolean
  parent: HTMLDialogElement | null
  resolve: (result: boolean) => void
}

const listeners = new Set<() => void>()
let request: Request | null = null
let hostReady = false
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const snapshot = () => request
const scope = () => JSON.stringify([
  useAuthStore.getState().user?.id,
  useCompanyStore.getState().selectedCompanyId,
  usePeriodStore.getState().currentPeriodId,
  window.location.href,
])
const publish = () => { listeners.forEach(listener => listener()) }

function finish(item: Request, result: boolean) {
  if (request !== item) return
  const approved = result && item.scope === scope()
    && (!item.origin || item.origin.isConnected)
    && (item.wasDisabled || !item.origin?.matches(':disabled,[aria-disabled="true"]'))
    && (!item.parent || (item.parent.isConnected && item.parent.open))
  request = null
  publish()
  item.resolve(approved)
}

export function confirmAction(input: string | ConfirmDialogOptions): Promise<boolean> {
  if (!hostReady || request) return Promise.resolve(false)
  const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const requestedScope = scope()
  return new Promise<boolean>(resolve => {
    request = {
      options: typeof input === 'string' ? { message: input } : input,
      scope: requestedScope, origin, wasDisabled: origin?.matches(':disabled,[aria-disabled="true"]') ?? false,
      parent: origin?.closest('dialog') ?? null, resolve,
    }
    publish()
  }).then(approved => approved && requestedScope === scope())
}

export function ConfirmDialogHost() {
  const current = useSyncExternalStore(subscribe, snapshot, () => null)
  const location = useLocation()
  const ref = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const descId = useId()

  useLayoutEffect(() => {
    hostReady = true
    const invalidate = () => {
      if (request && request.scope !== scope()) finish(request, false)
    }
    const stop = [useAuthStore.subscribe(invalidate), useCompanyStore.subscribe(invalidate), usePeriodStore.subscribe(invalidate)]
    return () => {
      hostReady = false
      stop.forEach(unsubscribe => unsubscribe())
      if (request) finish(request, false)
    }
  }, [])
  useLayoutEffect(() => {
    if (request && request.scope !== scope()) finish(request, false)
  }, [location])
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!current || !dialog || request !== current) return
    if (current.scope !== scope()) { finish(current, false); return }
    try {
      dialog.showModal()
      cancelRef.current?.focus()
    } catch {
      finish(current, false)
    }
    return () => {
      if (dialog.open) dialog.close()
      if (current.scope === scope() && current.origin?.isConnected) current.origin.focus()
    }
  }, [current])

  if (!current) return null
  const { title = '操作确认', message, confirmLabel = '确认', cancelLabel = '取消', tone = 'default' } = current.options
  const confirmColor = tone === 'danger'
    ? 'bg-rose-600 hover:bg-rose-700 text-white'
    : 'bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); finish(current, false) }}
      onClose={event => { if (!event.currentTarget.open) finish(current, false) }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          finish(current, false)
        } else if (event.key === 'Tab') {
          event.preventDefault()
          const next = document.activeElement === cancelRef.current ? confirmRef : cancelRef
          next.current?.focus()
        }
      }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-md overflow-auto rounded-lg border border-slate-200 bg-white p-5 text-slate-900 shadow-elevated backdrop:bg-slate-950/45 backdrop:backdrop-blur-[1px] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-100"
    >
      <h2 id={titleId} className="break-words text-base font-semibold">{title}</h2>
      <p id={descId} className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">{message}</p>
      <footer className="mt-5 flex flex-wrap justify-end gap-2">
        <button ref={cancelRef} type="button" data-confirm-action="cancel" className="min-h-8 rounded-md border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-[#344254] dark:text-slate-200 dark:hover:bg-[#18202a]" onClick={() => finish(current, false)}>{cancelLabel}</button>
        <button ref={confirmRef} type="button" data-confirm-action="confirm" className={'min-h-8 rounded-md px-3 py-1 text-xs font-medium ' + confirmColor} onClick={() => finish(current, true)}>{confirmLabel}</button>
      </footer>
    </dialog>
  )
}
