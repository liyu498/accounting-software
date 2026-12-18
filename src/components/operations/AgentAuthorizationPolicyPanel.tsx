import { LockKeyhole, RefreshCw } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { approvalsApi } from '../../lib/api'
import { getAgentActionPolicy, type AgentActionPolicy, type AgentL1AutoAllowPolicy } from '../../lib/approvalPolicy'
import { auditTimeLabel } from '../../lib/auditLogWorkflow.js'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'
import { useAuthStore } from '../../stores/authStore'

const groups = [['L0','自动执行 · 仅记录审计'],['L1','先审核 · 可授权同类草稿'],['L2','每次必审 · 不可降级'],['L3','高危二次确认 · 永久锁定']] as const
type Data = { policies: readonly AgentActionPolicy[]; grants: AgentL1AutoAllowPolicy[] }
export function AgentAuthorizationPolicyPanel({ canEdit }: { canEdit: boolean }) {
  const { selectedCompanyId, companies } = useCompanyStore()
  const company = companies.find(c => c.id === selectedCompanyId && c.is_active === 1 && !c.is_deleted)
  const { currentPeriodId, periods } = usePeriodStore()
  const period = periods.find(p => p.id === currentPeriodId && p.company_id === company?.id)
  const user = useAuthStore(s => s.user)
  const scope = JSON.stringify([company?.id,user])
  const collection = useScopedCollection<Data>(scope,async () => {
    const [policies,grants] = await Promise.all([approvalsApi.getPolicies(),approvalsApi.getL1AutoAllowPolicies(company!.id)])
    if (!policies.success || !policies.data || !grants.success || !grants.data) throw Error(policies.error || grants.error || '读取授权策略失败')
    return [{ policies:policies.data, grants:grants.data }]
  },Boolean(company))
  const lock = useRef(false)
  const [saving,setSaving] = useState<string | null>(null)
  const [notice,setNotice] = useState<{scope:string;text:string;failed:boolean} | null>(null)
  const data = collection.rows[0]
  const change = async (grant: AgentL1AutoAllowPolicy) => {
    if (!company || !canEdit || !collection.ready || lock.current) return
    const stamp = collection.captureScope()
    lock.current = true; setSaving(scope); setNotice(null)
    try {
      const result = await approvalsApi.setL1AutoAllowPolicy({companyId:company.id,actionCode:grant.actionCode,enabled:!grant.enabled})
      if (!collection.isCurrent(stamp)) return
      if (!result.success || !result.data) throw Error(result.error || '策略保存回执缺失')
      setNotice({scope,text:`${getAgentActionPolicy(grant.actionCode).label}：${result.data.enabled ? '已允许同类草稿自动执行' : '已恢复先审核'}`,failed:false})
    } catch (error) {
      if (collection.isCurrent(stamp)) setNotice({scope,text:`保存失败，请刷新核对实际策略：${String(error)}`,failed:true})
    } finally {
      if (collection.isCurrent(stamp)) { await collection.refresh(); setSaving(null) }
      lock.current = false
    }
  }
  if (!company) return <section className="p-4 text-sm">请先选择一个启用且未删除的活动账套，再配置 AI 动作授权。</section>
  return <section aria-label="AI 动作授权策略" className="min-w-0 text-xs">
    <header className="mb-3 flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><h2 className="font-semibold">{company.name} · AI 动作授权</h2><p className="mt-1 text-slate-600 dark:text-slate-400">{period ? `${period.period_year}-${String(period.period_month).padStart(2,'0')}` : '未选择期间'} · 策略按账套生效，仅适用于智能体动作，人工日常操作保持原流程。</p></div><button type="button" title="刷新 AI 动作授权" aria-label="刷新 AI 动作授权" disabled={saving===scope || collection.loading} onClick={() => {setNotice(null);void collection.refresh()}} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-300 dark:border-[#2e3a4a]"><RefreshCw className="h-4 w-4" /></button></header>
    {notice?.scope===scope && <p role={notice.failed ? 'alert' : 'status'} className={notice.failed ? 'mb-3 break-words text-rose-700 dark:text-rose-300' : 'mb-3 break-words text-emerald-700 dark:text-emerald-300'}>{notice.text}</p>}
    {collection.error && <p role="alert" className="mb-3 break-words text-rose-700 dark:text-rose-300">{collection.error}</p>}
    {collection.loading && <p role="status">正在读取当前账套授权策略…</p>}
    {data && <div className="grid min-w-0 gap-3 lg:grid-cols-2">{groups.map(([level,title]) => <section key={level} aria-label={`${level} ${title}`} className="min-w-0 rounded-lg border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <h3 className="border-b border-slate-200 px-3 py-2 font-semibold dark:border-[#26303d]">{level} · {title}</h3>
      <ul className="divide-y divide-slate-200 px-3 dark:divide-[#26303d]">{data.policies.filter(p => p.authorizationLevel===level).map(p => {
        const grant=data.grants.find(g => g.actionCode===p.actionCode)
        return <li key={p.actionCode} className="min-w-0 py-2 [overflow-wrap:anywhere]"><div className="flex flex-wrap items-start justify-between gap-2"><span className="font-medium">{p.label}</span>{level==='L1' && grant ? <label className="flex items-center gap-2"><input type="checkbox" role="switch" className="h-3.5 w-3.5 shrink-0 accent-[#145369] dark:accent-[#67c6df]" aria-label={`允许同类草稿自动执行 ${p.label}`} checked={grant.enabled} disabled={!canEdit || saving===scope} onChange={() => void change(grant)} />允许同类草稿自动执行</label> : <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300"><LockKeyhole className="h-3 w-3" />{level==='L0' ? '自动执行并审计' : level==='L2' ? '每次需审批确认' : '不可关闭二次确认'}</span>}</div>
          {p.actionCode==='export_local_report' && <p className="mt-1 text-slate-600 dark:text-slate-300">export_local_report · 日常本地 Excel / PDF 导出，不弹 L3 确认。</p>}
          {grant && <p className="mt-1 tabular-nums text-slate-600 dark:text-slate-400"><span className={grant.enabled ? 'rounded bg-[#e9f3f6] px-1.5 py-0.5 text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]' : 'rounded bg-slate-50 px-1.5 py-0.5 text-slate-600 dark:bg-[#18202a] dark:text-slate-300'}>{grant.enabled ? '已启用' : '未启用'}</span> · {grant.updatedBy || '尚未配置'}{grant.updatedAt ? ` · ${auditTimeLabel(grant.updatedAt)}` : ''}</p>}
        </li>
      })}</ul>
      {level==='L1' && <p className="px-3 pb-3"><Link to="/ai/rules" className="text-[#145369] underline dark:text-[#67c6df]">查看拒绝建议与 AI 规则</Link></p>}
    </section>)}</div>}
  </section>
}
