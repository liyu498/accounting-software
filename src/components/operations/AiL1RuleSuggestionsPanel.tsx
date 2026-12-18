import { FilePenLine, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { approvalsApi } from '../../lib/api'
import { getAgentActionPolicy, l1RejectionKeyword, type AgentL1AutoAllowPolicy, type ApprovalRecord } from '../../lib/approvalPolicy'
import { auditTimeLabel } from '../../lib/auditLogWorkflow.js'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useAuthStore } from '../../stores/authStore'

export function AiL1RuleSuggestionsPanel({companyId,onDraftRuleFromRejection,disabled}: {companyId:string;onDraftRuleFromRejection:(record:ApprovalRecord)=>void;disabled:boolean}) {
  const user=useAuthStore(s=>s.user)
  const collection=useScopedCollection<{grants:AgentL1AutoAllowPolicy[];records:ApprovalRecord[]}>(JSON.stringify([companyId,user]),async()=>{
    const [grants,records]=await Promise.all([approvalsApi.getL1AutoAllowPolicies(companyId),approvalsApi.getRecords({companyId,status:'rejected'})])
    if(!grants.success || !grants.data || !records.success || !records.data)throw Error(grants.error || records.error || '读取 L1 建议失败')
    return [{grants:grants.data,records:records.data.filter(r=>r.authorizationLevel==='L1'&&r.ruleSuggestionStatus==='pending_review'&&r.decisionReason?.trim())}]
  },Boolean(companyId))
  const data=collection.rows[0],enabled=data?.grants.filter(p=>p.enabled) || []
  return <section aria-label="AI 规则建议与 L1 自动放行" className="min-w-0 border-b border-slate-200 p-3 text-xs dark:border-[#26303d]">
    <header className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">AI 规则建议与 L1 自动放行</h2><div className="flex flex-wrap items-center gap-3"><Link className="text-[#145369] underline dark:text-[#67c6df]" to="/settings/roles?tab=agent-policies">前往 AI 动作授权配置</Link><button type="button" title="刷新 L1 规则建议" aria-label="刷新 L1 规则建议" disabled={collection.loading || disabled} onClick={()=>void collection.refresh()} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 dark:border-[#2e3a4a]"><RefreshCw className="h-4 w-4" /></button></div></header>
    {collection.loading && <p role="status" className="mt-2">正在读取 L1 自动放行与拒绝建议…</p>}
    {collection.error && <p role="alert" className="mt-2 break-words text-rose-700 dark:text-rose-300">{collection.error}</p>}
    {data && <><p className="mt-2 tabular-nums text-slate-600 dark:text-slate-300">已启用 {enabled.length} 项，未启用 {data.grants.length-enabled.length} 项。{data.grants.map(p=>`${getAgentActionPolicy(p.actionCode).label}：${p.enabled?'已启用':'未启用'}`).join('；')}</p>
      {data.records.length ? <details open className="mt-3"><summary className="cursor-pointer font-medium">拒绝沉淀建议 · {data.records.length} 条待人工确认</summary><ul className="mt-2 max-h-64 divide-y divide-slate-200 overflow-y-auto dark:divide-[#26303d]">{data.records.map(record=><li key={record.id} className="min-w-0 py-3 [overflow-wrap:anywhere]"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">{getAgentActionPolicy(record.actionCode).label} · {record.period}</h3><span className="text-amber-800 dark:text-amber-300">待人工确认</span></div><p className="mt-1 tabular-nums text-slate-600 dark:text-slate-400">{record.decidedBy} · {auditTimeLabel(record.decidedAt)}</p><p className="mt-2 whitespace-pre-wrap">拒绝理由：{record.decisionReason}</p><p className="mt-1 text-slate-600 dark:text-slate-400">摘要：{l1RejectionKeyword(record)||'未提供可直接复用的关键词，起草后请人工补充。'}</p><button type="button" aria-label={`据此起草 AI 规则 ${record.id}`} disabled={disabled} onClick={()=>onDraftRuleFromRejection(record)} className="mt-2 inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 disabled:opacity-50 dark:border-[#2e3a4a]"><FilePenLine className="h-3.5 w-3.5" />据此起草 AI 规则</button></li>)}</ul></details> : <p className="mt-2 text-slate-600 dark:text-slate-400">暂无拒绝沉淀建议。L1 审批拒绝并填写原因后，将汇总至此供人工起草 AI 规则。</p>}
    </>}
  </section>
}
