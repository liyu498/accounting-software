import { AlertTriangle, Check, X } from 'lucide-react'
import { useState } from 'react'
import { DocumentDialog } from './DocumentDialog'
import { ApprovalRecordContent, approvalButton, approvalField, approvalPrimary } from './ApprovalRecordContent'
import { useApprovalDecision, type ApprovalViewProps } from './useApprovalDecision'

export function L3ApprovalDialog(props: ApprovalViewProps) {
  const {record} = props, state = useApprovalDecision(props)
  const [confirmed,setConfirmed] = useState(false), [rejecting,setRejecting] = useState(false), [reason,setReason] = useState('')
  const pending = record.status === 'pending' && record.authorizationLevel === 'L3'
  const submit = (decision: 'approved' | 'rejected') => {
    if (!pending || decision === 'approved' && !confirmed) return
    const context = {id:record.id,expectedCompanyId:record.companyId,expectedPeriod:record.period,expectedSnapshotFingerprint:record.snapshotFingerprint,authorizationLevel:'L3' as const,decisionReason:reason || undefined}
    void state.submit(decision === 'approved' ? {...context,decision,secondConfirmation:true} : {...context,decision})
  }
  return <DocumentDialog title={`${props.companyName || record.companyId} · ${record.period}`} label="L3 智能体强审批" width="max-w-2xl" busy={state.busy} onClose={props.onClose}>
    <div className="min-w-0 space-y-4 p-5"><p className="flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-xs leading-6 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300"><AlertTriangle className="mt-1 h-4 w-4 shrink-0" /><span>L3 对外/不可逆强审批。须逐次核对影响范围和原始依据，并完成本次二次确认。</span></p>
      {state.mismatch && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">当前账套或账期与记录不一致，禁止批准。仅可关闭或拒绝。</p>}
      <ApprovalRecordContent record={record} />
      {pending && !rejecting && <label className="flex items-start gap-2 text-xs leading-6"><input type="checkbox" className="mt-1 shrink-0" checked={confirmed} disabled={state.disabled || state.mismatch} onChange={event => setConfirmed(event.target.checked)} />我已核对本次账套、账期、影响范围与不可逆风险，确认本次批准。</label>}
      {pending && rejecting && <label className="block text-xs">拒绝原因<textarea autoFocus required maxLength={2000} aria-label="拒绝原因" className={approvalField} disabled={state.disabled} value={reason} onChange={event => setReason(event.target.value)} /></label>}
      {state.error && <p role="alert" className="text-xs text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300">{state.error} 请关闭后刷新核对实际记录，勿重复提交。</p>}
      <footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-4 dark:border-[#26303d]"><button type="button" className={approvalButton} disabled={state.busy} onClick={props.onClose}>关闭</button>{pending && <><button type="button" className={approvalButton} disabled={state.disabled || rejecting && !reason.trim()} onClick={() => rejecting ? submit('rejected') : setRejecting(true)}><X className="h-3.5 w-3.5" />{rejecting ? '确认拒绝' : '拒绝'}</button><button type="button" className={approvalPrimary} disabled={state.disabled || state.mismatch || !confirmed || rejecting} onClick={() => submit('approved')}><Check className="h-3.5 w-3.5" />确认本次批准</button></>}</footer>
    </div>
  </DocumentDialog>
}
