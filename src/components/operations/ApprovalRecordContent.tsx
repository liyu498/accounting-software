import { getAgentActionPolicy, type ApprovalRecord } from '../../lib/approvalPolicy'

export const approvalButton = 'inline-flex h-8 items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-3 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#18202a] dark:text-slate-200 dark:hover:bg-[#1a232e]'
export const approvalPrimary = 'inline-flex h-8 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]'
export const approvalField = 'mt-2 min-h-20 w-full min-w-0 rounded-md border border-slate-300 bg-white p-2 text-xs text-slate-900 dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
export const approvalStatus = { pending: '待审批', approved: '已批准', rejected: '已拒绝', expired: '已失效' }
const labels: Record<string,string> = { before: '变更前', after: '变更后', count: '数量', amount: '金额', total: '合计', invoice_id: '发票ID', invoice_no: '发票号码', transaction_id: '流水ID', document_id: '原件ID' }

function Value({ value }: { value: unknown }) {
  if (Array.isArray(value)) return <ul className="space-y-1">{value.map((item,index) => <li key={index}><Value value={item} /></li>)}</ul>
  if (value && typeof value === 'object') return <dl className="grid min-w-0 gap-2 sm:grid-cols-2">{Object.entries(value).map(([key,item]) => <div key={key} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{Object.prototype.hasOwnProperty.call(labels,key) ? labels[key] : key}</dt><dd className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]"><Value value={item} /></dd></div>)}</dl>
  return <span className="whitespace-pre-wrap tabular-nums [overflow-wrap:anywhere]">{value === null ? '未提供' : typeof value === 'boolean' ? value ? '是' : '否' : String(value)}</span>
}

export function ApprovalRecordContent({ record }: { record: ApprovalRecord }) {
  const policy = getAgentActionPolicy(record.actionCode)
  return <div className="min-w-0 space-y-3 text-xs leading-5 tabular-nums">
    <section><h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{policy.label}</h3><p className="mt-1 text-slate-600 dark:text-slate-300">{approvalStatus[record.status]} · 发起人 {record.createdBy}</p></section>
    <section className="border-t border-slate-200 pt-3 dark:border-[#26303d]"><h3 className="mb-2 font-semibold">影响范围 · {record.targetIds.length} 项</h3>{Object.keys(record.summary).length ? <Value value={record.summary} /> : <p>未提供精简摘要</p>}<details className="mt-2"><summary>受影响对象标识</summary><Value value={record.targetIds} /></details></section>
    <section className="border-t border-slate-200 pt-3 dark:border-[#26303d]"><h3 className="mb-2 font-semibold">依据来源</h3>{record.evidenceRefs.length ? <ul className="space-y-2">{record.evidenceRefs.map((ref,index) => <li key={index} className="min-w-0 border-l-2 border-slate-200 pl-3 dark:border-[#344254]"><Value value={ref} /></li>)}</ul> : <p>未提供依据引用</p>}</section>
    <section className="border-t border-slate-200 pt-3 dark:border-[#26303d]"><h3 className="font-semibold">操作影响</h3><p className="mt-2">{record.authorizationLevel === 'L1' ? '仅产生可逆草稿或建议，不自动入账。' : record.authorizationLevel === 'L2' ? '涉及入账、红冲、恢复或结账。后续红冲、恢复、反结账仍须满足相应会计校验和权限。' : '对外发送或不可逆变更。批准不能撤回已完成的外部提交或永久删除，请逐项核对原始依据。'}</p><p className="mt-2 text-slate-600 dark:text-slate-400">此处记录审批决定，不代表业务动作已经执行。</p></section>
    <section className="border-t border-slate-200 pt-3 dark:border-[#26303d]"><h3 className="font-semibold">绑定快照指纹</h3><p className="mt-2 break-all font-mono">{record.snapshotFingerprint}</p></section>
    {record.status !== 'pending' && <section className="border-t border-slate-200 pt-3 dark:border-[#26303d]"><h3 className="font-semibold">决策记录 · {approvalStatus[record.status]}</h3><dl className="mt-2 space-y-1"><div><dt className="inline text-slate-600 dark:text-slate-400">决策人：</dt><dd className="inline [overflow-wrap:anywhere]">{record.decidedBy || '未记录'}</dd></div><div><dt className="inline text-slate-600 dark:text-slate-400">决策时间：</dt><dd className="inline tabular-nums">{record.decidedAt || '未记录'}</dd></div></dl>{record.decisionReason && <p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">拒绝原因：{record.decisionReason}</p>}
      {record.ruleSuggestionStatus === 'pending_review' && <span className="mt-2 inline-block rounded border border-amber-200 bg-amber-50 px-2 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300">待确认规则建议</span>}
    </section>}
  </div>
}
