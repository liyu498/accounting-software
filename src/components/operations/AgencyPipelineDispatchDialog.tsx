import { ClipboardList } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { agencyPipelineRoles, buildAgencyDispatchPayload } from '../../lib/agencyRolePipelineWorkflow.js'
import { agencyApi } from '../../lib/api/agency'
import { automationApi } from '../../lib/api/automation'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import { DocumentDialog } from './DocumentDialog'
import { controlClass, primaryClass, responseData, secondaryClass, warningClass } from './autoMatchSession'

export type AgencyDispatchTarget = { companyId: string; name: string; period: string; role: string }
type Props = { targets: AgencyDispatchTarget[]; onClose: (notice?: string, written?: string[]) => void }
const textarea = 'min-h-20 w-full min-w-0 resize-y rounded-md border border-slate-300 bg-white p-2 text-xs dark:border-[#344254] dark:bg-[#0e131a]'

export function AgencyPipelineDispatchDialog({ targets, onClose }: Props) {
  const suggested = targets[0]?.role
  const [role, setRole] = useState(targets.every(row => row.role === suggested) && agencyPipelineRoles.some(row => row.key === suggested) ? suggested : '')
  const [owner, setOwner] = useState('')
  const [recipient, setRecipient] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [written, setWritten] = useState<string[]>([])
  const ref = useRef({ actor: useAuthStore.getState().user?.id, url: window.location.href, alive: true, writing: false })
  useEffect(() => { ref.current.alive = true; return () => { ref.current.alive = false } }, [])
  const sameActor = () => !!ref.current.actor && useAuthStore.getState().user?.id === ref.current.actor
  const active = () => ref.current.alive && sameActor() && ref.current.url === window.location.href
  const close = () => onClose(written.length ? error : undefined, written)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!active() || ref.current.writing || written.length) return
    let inputs: Array<Parameters<typeof agencyApi.createCollaborationItem>[0]>
    try { inputs = buildAgencyDispatchPayload(targets, { role, owner, recipient, dueDate, note }) }
    catch (failure) { setError(documentErrorMessage(failure)); return }
    ref.current.writing = true
    setBusy(true); setError('')
    const completed: string[] = []
    let target = ''
    try {
      for (const input of inputs) {
        if (!active()) return
        target = targets.find(row => row.companyId === input.companyId)?.name || input.companyId
        if (!useCompanyStore.getState().companies.some(company => company.id === input.companyId && company.is_active && !company.is_deleted)) {
          throw new Error('账套已停用、删除或不再可见')
        }
        const record = responseData(await agencyApi.createCollaborationItem(input), '创建协同事项失败')
        completed.push(input.companyId)
        if (record.companyId !== input.companyId || record.todoTitle !== input.todoTitle || record.materialType !== input.materialType ||
          record.status !== 'pending' || record.replyStatus !== 'pending' || !record.id) throw new Error('保存回读不一致，请在协同台账核对')
        if (!sameActor()) return
        responseData(await automationApi.writeOperationAuditLog({
          companyId: input.companyId, moduleName: '机构-岗位协同', action: '岗位催办/派工',
          objectRef: record.id, detail: input.todoTitle,
        }), '协同事项已写入，但审计留痕失败')
      }
      if (active()) onClose(`已为 ${completed.length} 户创建本地岗位协同事项，未发送外部通知。`, completed)
    } catch (failure) {
      if (active()) {
        setWritten(completed)
        setError(`已写入 ${completed.length} 户，本次已停止。${target}：${documentErrorMessage(failure)}`)
      }
    } finally {
      ref.current.writing = false
      if (active()) setBusy(false)
    }
  }
  return <DocumentDialog title="岗位催办/派工" width="max-w-2xl" busy={busy} onClose={close}>
    <form onSubmit={submit}>
      <div className="space-y-4 p-4 text-xs">
        <section aria-label="待派工账套" className="rounded-lg border border-slate-200 dark:border-[#26303d]">
          <h3 className="border-b border-slate-200 bg-slate-50 px-3 py-2 font-medium tabular-nums dark:border-[#26303d] dark:bg-[#18202a]">待派工账套 · {targets.length} 户</h3>
          <ul className="max-h-40 overflow-y-auto divide-y divide-slate-200 dark:divide-[#26303d]">{targets.map(row =>
            <li key={row.companyId} className="flex flex-wrap justify-between gap-x-3 px-3 py-2"><span className="min-w-0 break-words">{row.name}</span><span className="tabular-nums text-slate-600 dark:text-slate-300">{row.period}</span></li>)}</ul>
        </section>
        <fieldset disabled={busy || !!written.length} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="grid min-w-0 gap-1">目标岗位<select value={role} onChange={event => setRole(event.target.value)} className={controlClass} required>
            <option value="" disabled>请选择目标岗位</option>{agencyPipelineRoles.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
          </select></label>
          <label className="grid min-w-0 gap-1">截止日期<input type="date" value={dueDate} onChange={event => setDueDate(event.target.value)} className={controlClass + ' w-full tabular-nums'} required/></label>
          <label className="grid min-w-0 gap-1">责任人备注<input value={owner} onChange={event => setOwner(event.target.value)} maxLength={60} className={controlClass}/></label>
          <label className="grid min-w-0 gap-1">接收人备注<input value={recipient} onChange={event => setRecipient(event.target.value)} maxLength={80} className={controlClass}/></label>
          <label className="grid min-w-0 gap-1 sm:col-span-2">催办说明<textarea value={note} onChange={event => setNote(event.target.value)} className={textarea} maxLength={200} required/></label>
        </fieldset>
        {error && <p role="alert" className={warningClass}>{error}</p>}
        <p className="text-slate-600 dark:text-slate-300">仅登记本地协同事项，不向接收人发送外部通知。</p>
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]">
        <button type="button" className={secondaryClass} onClick={close} disabled={busy}>{written.length ? '关闭' : '取消'}</button>
        <button type="submit" className={primaryClass} disabled={busy || !!written.length}><ClipboardList size={14}/>{busy ? '登记中…' : '登记岗位派工'}</button>
      </footer>
    </form>
  </DocumentDialog>
}
