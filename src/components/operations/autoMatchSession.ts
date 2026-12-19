import { useLayoutEffect, useRef, useState } from 'react'
import { automationApi } from '../../lib/api/automation'
import type { ApiResponse } from '../../lib/api/shared'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { isTauri } from '../../lib/tauri'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'
import { confirmAction } from '../ui/ConfirmDialog'

export type AutoMatchDialogProps = {
  companyId: string
  periodId: string
  period: string
  endDate: string
  onClose: () => void
  onComplete: (notice: string) => void
}

export const secondaryClass = 'inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#344254] dark:bg-[#18202a] dark:text-slate-200 dark:hover:bg-[#1e2936]'
export const primaryClass = 'inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]'
export const controlClass = 'h-8 min-w-0 max-w-full rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-[#344254] dark:bg-[#0e131a]'
export const warningClass = 'rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/45 dark:text-amber-200'
export const cellClass = 'break-words border-b border-slate-200 px-2.5 py-2 align-top dark:border-[#26303d]'
export const amountText = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function responseData<T>(response: ApiResponse<T>, message: string): T {
  if (!response.success || response.data === undefined) throw new Error(response.error || message)
  return response.data
}

export function byId<T extends { id: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.id.localeCompare(b.id))
}

export function useAutoMatchSession<T>(props: AutoMatchDialogProps, read: (active: () => boolean) => Promise<T>) {
  const { companyId, period, periodId } = props
  const state = useRef({ actor: useAuthStore.getState().user?.id, company: useCompanyStore.getState().selectedCompanyId, url: window.location.href })
  const refs = useRef({ read, props })
  refs.current = { read, props }
  const alive = useRef(false)
  const invalidated = useRef(false)
  const locked = useRef(false)
  const loadId = useRef(0)
  const [snapshot, setSnapshot] = useState<T>()
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()

  const sameActor = () => Boolean(state.current.actor) && state.current.actor === useAuthStore.getState().user?.id
  const sameScope = () => {
    const store = usePeriodStore.getState()
    const selected = store.periods.find(row => row.id === store.currentPeriodId && row.company_id === companyId) ||
      (!isTauri ? loadBrowserPreviewOpenPeriod(companyId) : undefined)
    return sameActor() && useCompanyStore.getState().selectedCompanyId === state.current.company &&
      selected?.id === periodId && selected.status === 'open' && previewPeriodLabel(selected) === period && state.current.url === window.location.href
  }
  const active = () => alive.current && !invalidated.current && sameScope()

  async function reload() {
    const request = ++loadId.current
    const current = () => active() && request === loadId.current
    setSnapshot(undefined); setError(undefined); setLoading(true)
    try {
      const data = await refs.current.read(current)
      if (current()) setSnapshot(data)
    } catch (failure) {
      if (current()) setError(documentErrorMessage(failure))
    } finally {
      if (current()) setLoading(false)
    }
  }

  useLayoutEffect(() => {
    alive.current = true
    const invalidate = () => {
      if (sameScope()) return
      invalidated.current = true
      refs.current.props.onClose()
    }
    const subscriptions = [useAuthStore.subscribe(invalidate), useCompanyStore.subscribe(invalidate), usePeriodStore.subscribe(invalidate)]
    if (!sameScope()) invalidate()
    else void reload()
    return () => { alive.current = false; loadId.current++; subscriptions.forEach(stop => stop()) }
  }, [companyId, period, periodId])

  async function write<R>(title: string, rows: R[], save: (row: R) => Promise<{ objectRef: string; detail: string }>) {
    if (!active() || !snapshot || !rows.length || locked.current || error) return
    locked.current = true
    let written = 0
    try {
      if (!await confirmAction({
        title: '确认' + title, confirmLabel: '确认写入', cancelLabel: '返回预检',
        message: `写入当前账期的 ${rows.length} 条登记。不生成、审核或过账凭证。`,
      }) || !active()) return
      setBusy(true)
      const fresh = await refs.current.read(active)
      if (!active()) return
      if (JSON.stringify(fresh) !== JSON.stringify(snapshot)) throw new Error('来源或已登记记录已变化，请重新预检')
      for (const row of rows) {
        if (!active()) return
        const receipt = await save(row)
        written++
        // A completed write still needs its original audit receipt if scope
        // changed during IPC, but never audit under another user's session.
        if (!sameActor()) return
        responseData(await automationApi.writeOperationAuditLog({
          companyId, moduleName: title, action: '批量登记', objectRef: receipt.objectRef,
          detail: period + ' · ' + receipt.detail,
        }), '登记已写入但审计留痕失败')
      }
      if (active()) refs.current.props.onComplete(`${title}已写入 ${written} 条登记。`)
    } catch (failure) {
      if (active()) setError(`已写入 ${written} 条，本次已停止。请重新预检并核对已登记记录：${documentErrorMessage(failure)}`)
    } finally {
      locked.current = false
      if (active()) setBusy(false)
    }
  }
  return { snapshot, loading, error, busy, reload, write }
}
