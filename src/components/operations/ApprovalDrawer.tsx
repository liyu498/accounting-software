import { Check, X } from 'lucide-react'
import { useState } from 'react'
import { DetailDrawer } from '../ui/DetailDrawer'
import { ApprovalRecordContent, approvalButton, approvalField, approvalPrimary } from './ApprovalRecordContent'
import { useApprovalDecision, type ApprovalViewProps } from './useApprovalDecision'

export function ApprovalDrawer(props: ApprovalViewProps) {
  const {record} = props, state = useApprovalDecision(props)
  const [allowSimilarDraft,setAllowSimilarDraft] = useState(false), [rejecting,setRejecting] = useState(false), [reason,setReason] = useState('')
  const pending = record.status === 'pending' && (record.authorizationLevel === 'L1' || record.authorizationLevel === 'L2')
  const submit = (decision: 'approved' | 'rejected') => {
    if (!pending) return
    const context = {id:record.id,expectedCompanyId:record.companyId,expectedPeriod:record.period,expectedSnapshotFingerprint:record.snapshotFingerprint,decisionReason:reason || undefined}
    if (record.authorizationLevel === 'L1') void state.submit(decision === 'approved' ? {...context,authorizationLevel:'L1',decision,allowSimilarDraft} : {...context,authorizationLevel:'L1',decision})
    else void state.submit({...context,authorizationLevel:'L2',decision})
  }
  return <DetailDrawer title={`${props.companyName || record.companyId} · ${record.period}`} label="智能体审批详情" widthClass="max-w-2xl" busy={state.busy} onClose={props.onClose} footer={<>
    <button type="button" className={approvalButton} disabled={state.busy} onClick={props.onClose}>关闭</button>
    {pending && <><button type="button" className={approvalButton} disabled={state.disabled || rejecting && !reason.trim()} onClick={() => rejecting ? submit('rejected') : setRejecting(true)}><X className="h-3.5 w-3.5" />{rejecting ? '确认拒绝' : '拒绝'}</button><button type="button" className={approvalPrimary} disabled={state.disabled || state.mismatch || rejecting} onClick={() => submit('approved')}><Check className="h-3.5 w-3.5" />批准</button></>}
  </>}><div className="min-w-0 space-y-4 p-5">
    <span className={'inline-block rounded border px-2 py-1 text-xs font-medium ' + (record.authorizationLevel === 'L1' ? 'border-[#b7d5df] bg-[#e9f3f6] text-[#145369] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]' : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300')}>{record.authorizationLevel} {record.authorizationLevel === 'L1' ? '可逆草稿 / 建议' : record.authorizationLevel === 'L2' ? '入账 / 结账影响' : '对外 / 不可逆操作'}</span>
    {state.mismatch && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300">当前账套或账期与记录不一致，禁止批准。请核对上下文；仅可关闭或拒绝。</p>}
    <ApprovalRecordContent record={record} />
    {pending && record.authorizationLevel === 'L1' && <label className="flex items-start gap-2 text-xs leading-6"><input type="checkbox" className="mt-1" disabled={state.disabled} checked={allowSimilarDraft} onChange={event => setAllowSimilarDraft(event.target.checked)} />同类草稿始终允许</label>}
    {pending && rejecting && <div><label className="block text-xs">拒绝原因<textarea autoFocus required maxLength={2000} aria-label="拒绝原因" className={approvalField} disabled={state.disabled} value={reason} onChange={event => setReason(event.target.value)} /></label>{record.authorizationLevel === 'L1' && <p className="mt-2 text-xs leading-6 text-slate-600 dark:text-slate-300">原因仅记入审批记录并生成待人工确认规则建议，不会自动改写生效中的匹配规则。</p>}</div>}
    {state.error && <p role="alert" className="text-xs text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300">{state.error} 请关闭后刷新核对实际记录，勿重复提交。</p>}
  </div></DetailDrawer>
}
