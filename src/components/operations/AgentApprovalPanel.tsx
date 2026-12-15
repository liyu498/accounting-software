import { Eye, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { approvalsApi } from '../../lib/api'
import { getAgentActionPolicy, type ApprovalRecord } from '../../lib/approvalPolicy'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useAuthStore } from '../../stores/authStore'
import { ApprovalDrawer } from './ApprovalDrawer'
import { L3ApprovalDialog } from './L3ApprovalDialog'
import { approvalButton, approvalStatus } from './ApprovalRecordContent'

export function AgentApprovalPanel({ companyId,companyName,period }: { companyId: string; companyName?: string; period: string }) {
  const user = useAuthStore(state => state.user)
  const scope = JSON.stringify([companyId,period,user])
  const collection = useScopedCollection<ApprovalRecord>(scope,async () => {
    const [policies,records] = await Promise.all([approvalsApi.getPolicies(),approvalsApi.getRecords({companyId,period})])
    if (!policies.success || !records.success || !records.data) throw Error(policies.error || records.error || '读取审批记录失败')
    return records.data
  },Boolean(companyId && period))
  const [filter,setFilter] = useState('pending'), [selected,setSelected] = useState<{scope: string;record: ApprovalRecord} | null>(null), [notice,setNotice] = useState('')
  useEffect(() => {setSelected(null);setNotice('')},[scope])
  const records = collection.rows.filter(row => filter === 'all' || (filter === 'pending' ? row.status === 'pending' : row.status !== 'pending'))
  const active = selected?.scope === scope ? selected.record : null
  const onDecided = (record: ApprovalRecord) => { setSelected(null); setNotice(`${approvalStatus[record.status]} · ${getAgentActionPolicy(record.actionCode).label}`); void collection.refresh() }
  const viewer = active ? {record:active,companyName,currentCompanyId:companyId,currentPeriod:period,onClose:() => setSelected(null),onDecided} : null
  return <section aria-label="智能体待审批" className="my-3 min-w-0 rounded-md border border-slate-200 dark:border-[#26303d]">
    {notice && <p role="status" className="px-3 pt-2 text-xs">{notice}</p>}
    <details key={scope} open={collection.rows.some(row => row.status === 'pending') || Boolean(collection.error) || undefined}>
      <summary className="cursor-pointer px-3 py-2 text-xs font-semibold">智能体待审批 · {collection.loading ? '读取中' : collection.error ? '读取失败' : collection.ready ? collection.rows.some(row => row.status === 'pending') ? `${collection.rows.filter(row => row.status === 'pending').length} 条待审批` : '当前账套账期暂无待审批动作' : '未选择账套账期'}</summary>
      <div className="min-w-0 border-t border-slate-200 px-3 py-2 dark:border-[#26303d]"><div className="flex flex-wrap items-center justify-between gap-2"><div role="group" aria-label="审批记录筛选" className="flex flex-wrap gap-1">{[['pending','待审批'],['processed','已处理'],['all','全部']].map(([value,label]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)} className={filter === value ? 'h-8 rounded-md bg-[#e9f3f6] px-3 text-xs font-medium text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]' : approvalButton}>{label}</button>)}</div><button type="button" title="刷新审批记录" aria-label="刷新审批记录" className={approvalButton + ' w-8 px-0'} disabled={collection.loading || Boolean(active)} onClick={() => {setNotice('');void collection.refresh()}}><RefreshCw className="h-4 w-4" /></button></div>
        <p className="mt-2 text-xs tabular-nums text-slate-600 dark:text-slate-400">记录数：{collection.ready ? records.length : '—'}</p>
        {collection.error && <p role="alert" className="mt-2 text-xs text-rose-700 [overflow-wrap:anywhere] dark:text-rose-300">{collection.error}</p>}
        {collection.ready && !records.length ? <p className="py-2 text-xs text-slate-600 dark:text-slate-400">当前筛选无审批记录。</p> : <ul className="max-h-56 min-w-0 divide-y divide-slate-200 overflow-y-auto dark:divide-[#26303d]">{records.map(record => <li key={record.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2 text-xs"><div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{record.authorizationLevel} · {getAgentActionPolicy(record.actionCode).label}<p className="mt-1 text-slate-600 dark:text-slate-400">{approvalStatus[record.status]} · {record.targetIds.length} 项 · {record.period}</p></div><button type="button" className={approvalButton} aria-label={`查看审批 ${record.id}`} onClick={() => {setSelected({scope,record});setNotice('')}}><Eye className="h-3.5 w-3.5" />{record.status === 'pending' ? '核对审批' : '只读查看'}</button></li>)}</ul>}
      </div>
    </details>
    {collection.error && <p role="alert" className="px-3 pb-2 text-xs text-rose-700 dark:text-rose-300">审批记录读取失败，请展开后刷新核对。</p>}
    {viewer && (viewer.record.status === 'pending' && viewer.record.authorizationLevel === 'L3' ? <L3ApprovalDialog key={viewer.record.id} {...viewer} /> : <ApprovalDrawer key={viewer.record.id} {...viewer} />)}
  </section>
}
