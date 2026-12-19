import { ListChecks } from 'lucide-react'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { automationApi } from '../../lib/api/automation'
import { employeeApi, type Employee } from '../../lib/api/personnel'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { validateEmployees } from '../../lib/personnelWorkflow.js'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'
import { confirmAction } from '../ui/ConfirmDialog'
import { byId, cellClass, primaryClass, responseData, secondaryClass, warningClass } from './autoMatchSession'
import { personnelMoney } from './PersonnelWorkspaceParts'

export type PersonnelBatchProps = {
  companyId: string; companyName?: string; period: string; periodId: string;
  onClose: (notice?: string) => void
}
export type BatchRow<T, V = T> = { employee: Employee; state: string; reason: string; input: T | null; values?: V }
type Metric<V> = { key: keyof V; label: string }
export const readBatchEmployees = async (companyId: string) => byId<Employee>(
  validateEmployees(responseData(await employeeApi.getEmployees(companyId), '人员档案读取失败'), companyId),
)

export function usePersonnelBatch<T>(props: PersonnelBatchProps, readKey: string, read: () => Promise<T>, moduleName: string, action: string) {
  const session = useRef({ actor: useAuthStore.getState().user?.id, url: window.location.href })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [partial, setPartial] = useState(false)
  const writing = useRef(false)
  const sameActor = () => Boolean(session.current.actor && useAuthStore.getState().user?.id === session.current.actor)
  const inScope = () => {
    const periods = usePeriodStore.getState()
    return sameActor() && session.current.url === window.location.href &&
      useCompanyStore.getState().selectedCompanyId === props.companyId && periods.currentPeriodId === props.periodId &&
      periods.periods.some(row => row.id === props.periodId && row.company_id === props.companyId && row.status === 'open')
  }
  const collection = useScopedCollection<T>(JSON.stringify([props.companyId, props.periodId, readKey]), async () => [await read()])
  const snapshot = collection.rows[0]
  const close = () => props.onClose(partial ? error : undefined)
  useEffect(() => {
    const leave = () => { if (!inScope()) props.onClose() }
    const unsubscribe = [useAuthStore.subscribe(leave), useCompanyStore.subscribe(leave), usePeriodStore.subscribe(leave)]
    return () => unsubscribe.forEach(fn => fn())
  }, [props.companyId, props.periodId])
  const recalculate = () => { if (!partial) { setError(''); void collection.refresh() } }

  async function write<R extends { employee: Employee }, S>(rows: R[], persist: (row: R) => Promise<S>, verify: (row: R, record: S) => void) {
    if (!snapshot || !rows.length || error || writing.current || !inScope()) return
    writing.current = true
    const stamp = collection.captureScope()
    const active = () => inScope() && collection.isCurrent(stamp)
    let saved = 0, detail = '', target = ''
    try {
      if (!await confirmAction({
        title: '确认' + action, confirmLabel: '确认写入', cancelLabel: '返回预览',
        message: `将写入 ${props.period} 的 ${rows.length} 条本地人员资料。不生成凭证、不申报或发薪。`,
      }) || !active()) return
      setBusy(true)
      const fresh = await read()
      if (!active()) return
      if (JSON.stringify(snapshot) !== JSON.stringify(fresh)) throw new Error('人员资料、来源或本期登记已变化，请重新预览')
      for (const row of rows) {
        if (!active()) break
        target = row.employee.employeeCode
        const receipt = await persist(row)
        saved++
        verify(row, receipt)
      }
    } catch (failure) {
      detail = (target ? target + '：' : '') + documentErrorMessage(failure)
    } finally {
      if (saved && sameActor()) {
        try {
          responseData(await automationApi.writeOperationAuditLog({
            companyId: props.companyId, moduleName, action, objectRef: props.period,
            result: detail ? 'partial' : 'success',
            detail: `已写入 ${saved} 条本地登记${detail ? '；已停止：' + detail : ''}`,
          }), '审计日志写入失败')
        } catch (failure) { detail += (detail ? '；' : '') + documentErrorMessage(failure) }
      }
      writing.current = false
      if (active()) {
        setBusy(false)
        if (detail) {
          setPartial(saved > 0); setError(`已写入 ${saved} 条，本次已停止。${detail}`)
        } else if (saved) props.onClose(`${action}：已写入 ${saved} 条本地资料。`)
      }
    }
  }
  return { snapshot, close, busy, partial, error: error || collection.error, writeError: error, loading: collection.loading, recalculate, write }
}

export function PersonnelBatchContext({ props }: { props: PersonnelBatchProps }) {
  return <p className="break-words text-xs tabular-nums text-slate-600 dark:text-slate-300">{props.companyName || '当前账套'} · {props.period} · 全账套批次</p>
}

export function PersonnelBatchFooter({ busy, partial, disabled, close, write, label }: {
  busy: boolean; partial: boolean; disabled: boolean; close: () => void; write: () => void; label: string
}) {
  return <footer className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-white px-4 py-3 dark:border-[#26303d] dark:bg-[#141b23]">
    <button type="button" className={secondaryClass} disabled={busy} onClick={close}>{partial ? '关闭并刷新' : '取消'}</button>
    <button type="button" className={primaryClass} disabled={disabled || busy} onClick={write}><ListChecks size={14}/>{busy ? '写入中…' : label}</button>
  </footer>
}

export function usePersonnelBatchSelection<R extends BatchRow<unknown, unknown>>(rows: R[]) {
  const [excluded, setExcluded] = useState(new Set<string>())
  const selected = rows.filter(row => row.input && !excluded.has(row.employee.id))
  const choose = (employeeId: string, checked: boolean) => setExcluded(previous => {
    const next = new Set(previous)
    if (checked) next.delete(employeeId)
    else next.add(employeeId)
    return next
  })
  return { selected, excluded, choose, reset: () => setExcluded(new Set()) }
}

export function PersonnelBatchPreview<T, V>({ rows, columns, preparation, details, excluded, choose, disabled, label }: {
  rows: BatchRow<T, V>[]; columns: Metric<V>[]; preparation?: (row: BatchRow<T,V>) => ReactNode;
  details?: (row: BatchRow<T,V>) => ReactNode; excluded: Set<string>; choose: (id: string, checked: boolean) => void;
  disabled: boolean; label: string
}) {
  const [expanded, setExpanded] = useState<string>()
  const [page, setPage] = useState(1)
  const size = 12
  const pages = Math.max(1, Math.ceil(rows.length / size)), current = Math.min(page, pages)
  const pageRows = rows.slice((current - 1) * size, current * size)
  const identity = (row: BatchRow<T,V>) => <><span className="font-medium">{row.employee.name}</span><span className="block tabular-nums text-slate-600 dark:text-slate-300">{row.employee.employeeCode}</span></>
  const status = (row: BatchRow<T,V>) => <div className="space-y-1">
    <p className={row.state === 'blocked' ? 'break-words font-medium text-rose-700 dark:text-rose-300' : 'break-words'}>{row.reason}</p>
    {preparation?.(row)}
    {details?.(row) && <button type="button" className="text-[#145369] hover:underline dark:text-[#67c6df]"
      aria-expanded={expanded === row.employee.id} onClick={() => setExpanded(expanded === row.employee.id ? undefined : row.employee.id)}>累计测算明细</button>}
  </div>
  const choice = (row: BatchRow<T,V>) => <input type="checkbox" aria-label={'选择 ' + row.employee.employeeCode}
    checked={Boolean(row.input && !excluded.has(row.employee.id))} disabled={disabled || !row.input} onChange={event => choose(row.employee.id, event.target.checked)}/>
  const amount = (row: BatchRow<T,V>, key: keyof V) => {
    const value = row.values?.[key]
    return typeof value === 'number' ? personnelMoney(value) : '—'
  }
  if (!rows.length) return <p className="border-t border-slate-200 py-4 text-center dark:border-[#26303d]">当前账套暂无可预览人员。</p>
  return <>
    <table aria-label={label} className="hidden w-full table-fixed text-left text-xs md:table">
      <thead className="bg-slate-50 dark:bg-[#18202a]"><tr>
        <th scope="col" className={cellClass + ' w-12'}>选择</th><th scope="col" className={cellClass + ' w-[16%]'}>人员</th>
        {columns.map(column => <th scope="col" key={column.label} className={cellClass + ' w-[11%] text-right'}>{column.label}</th>)}
        <th scope="col" className={cellClass}>状态 / 取数说明</th>
      </tr></thead>
      <tbody>{pageRows.map(row => <Fragment key={row.employee.id}>
        <tr><td className={cellClass}>{choice(row)}</td><th scope="row" className={cellClass + ' font-normal'}>{identity(row)}</th>
          {columns.map(column => <td className={cellClass + ' text-right tabular-nums'} key={column.label}>{amount(row, column.key)}</td>)}
          <td className={cellClass}>{status(row)}</td></tr>
        {expanded === row.employee.id && details?.(row) && <tr><td colSpan={columns.length + 3} className={cellClass}>{details(row)}</td></tr>}
      </Fragment>)}</tbody>
    </table>
    <div aria-label={label} className="divide-y divide-slate-200 md:hidden dark:divide-[#26303d]">{pageRows.map(row => <section key={row.employee.id} className="space-y-2 py-3">
      <div className="flex items-start gap-2">{choice(row)}<div className="min-w-0 break-words">{identity(row)}</div></div>
      {row.values && <dl className="grid grid-cols-2 gap-2">{columns.map(column => <div key={column.label} className="min-w-0 break-words text-right tabular-nums">
        <dt className="text-slate-600 dark:text-slate-300">{column.label}</dt><dd>{amount(row, column.key)}</dd></div>)}</dl>}
      {status(row)}
      {expanded === row.employee.id && details?.(row)}
    </section>)}</div>
    {pages > 1 && <div className="flex flex-wrap items-center justify-end gap-2 tabular-nums">
      <span>第 {current} / {pages} 页</span><button type="button" className={secondaryClass} disabled={current === 1} onClick={() => setPage(current - 1)}>上一页</button>
      <button type="button" className={secondaryClass} disabled={current === pages} onClick={() => setPage(current + 1)}>下一页</button>
    </div>}
  </>
}

export function PersonnelBatchNotice({ loading, error, locked }: { loading: boolean; error?: string | null; locked: boolean }) {
  return <>{loading && <p role="status">正在读取本地人员与账期资料…</p>}
    {(error || locked) && <p role="alert" className={warningClass}>{error || '本期批次已关联凭证，只读。'}</p>}</>
}
