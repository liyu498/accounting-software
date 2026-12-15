import { useEffect, useRef, useState } from 'react'
import { approvalsApi } from '../../lib/api'
import { getAgentActionPolicy, validateApprovalDecision, type ApprovalRecord, type DecideApprovalInput } from '../../lib/approvalPolicy'
import { useAuthStore } from '../../stores/authStore'
import { userHasPermission, type Resource, type Action } from '../../lib/usePermission'

export interface ApprovalViewProps {
  record: ApprovalRecord
  companyName?: string
  currentCompanyId: string
  currentPeriod: string
  onClose: () => void
  onDecided: (record: ApprovalRecord) => void
}
export function useApprovalDecision(props: ApprovalViewProps) {
  const [busy,setBusy] = useState(false), [error,setError] = useState(''), [uncertain,setUncertain] = useState(false)
  const lock = useRef(false), mounted = useRef(true), latest = useRef(props)
  latest.current = props
  const user = useAuthStore(state => state.user), authenticated = useAuthStore(state => state.isAuthenticated)
  const policy = getAgentActionPolicy(props.record.actionCode)
  const permitted = authenticated && Boolean(user && (user.role === 'admin' || userHasPermission(user,'vouchers','approve') && userHasPermission(user,policy.resource as Resource,policy.decisionAction as Action)))
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const mismatch = props.currentCompanyId !== props.record.companyId || props.currentPeriod !== props.record.period
  const submit = async (input: DecideApprovalInput) => {
    if (lock.current || uncertain || !permitted) return
    if (!useAuthStore.getState().isAuthenticated || JSON.stringify(useAuthStore.getState().user) !== JSON.stringify(user)) return
    const start = latest.current, identity = JSON.stringify(useAuthStore.getState().user)
    const signature = (value: ApprovalViewProps) => JSON.stringify([value.currentCompanyId,value.currentPeriod,value.record])
    const stamp = signature(start)
    const active = () => mounted.current && signature(latest.current) === stamp && useAuthStore.getState().isAuthenticated && JSON.stringify(useAuthStore.getState().user) === identity
    try {
      validateApprovalDecision(start.record,input)
      if (input.decision === 'approved' && mismatch) throw Error('当前账套或账期与审批记录不一致，禁止批准')
    } catch (failure) { setError(String(failure)); return }
    lock.current = true; setBusy(true); setError('')
    try {
      const result = await approvalsApi.decideRecord(input)
      if (!active()) return
      if (!result.success || !result.data) throw Error(result.error || '审批回执缺失')
      start.onDecided(result.data)
    } catch (failure) { if (active()) { setError(String(failure)); setUncertain(true) } }
    finally { lock.current = false; if (mounted.current) setBusy(false) }
  }
  return {busy,error,mismatch,submit,disabled:busy || uncertain || !permitted}
}
