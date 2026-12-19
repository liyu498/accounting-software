import { confirmAction } from '../../components/ui/ConfirmDialog'
import { Eye, FilePenLine, Plus, Power, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { AiL1RuleSuggestionsPanel } from '../../components/operations/AiL1RuleSuggestionsPanel'
import { draftRuleFromL1Rejection, type ApprovalRecord } from '../../lib/approvalPolicy'
import { assertMatchingRuleCurrent, isReportMapping, matchingReferences, matchingRuleInput, readMatchingPreview, readMatchingRuleAudit, readMatchingRuleData, saveMatchingPreview, validateMatchingRules } from '../../lib/matchingRuleWorkflow.js'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import type { MatchingRule, MatchingRuleScope } from '../../stores/matchingRuleStore'

type RuleVariant = 'invoice' | 'bill' | 'cash' | 'equity' | 'training'
type Draft = { name: string; conditionText: string; actionText: string; targetAccountCode: string; voucherTemplateId: string; sourceAccountCode: string; cashDirection: string; cashFlowItemCode: string; summaryKeyword: string; priority: string; isEnabled: boolean }
type RuleInput = ReturnType<typeof matchingRuleInput>
type References = ReturnType<typeof matchingReferences>
type RuleData = { rules: MatchingRule[]; references: References }
type RuleAudit = Awaited<ReturnType<typeof readMatchingRuleAudit>>[number]
type Change = { kind: 'save' | 'toggle' | 'delete'; original: MatchingRule | null; input?: RuleInput }
const profiles: Record<RuleVariant, { title: string; scope: MatchingRuleScope; path: string; link: string }> = {
  training: { title: 'AI规则定义', scope: 'ai_training', path: '/ai/suggestions', link: '凭证建议' },
  invoice: { title: '发票匹配规则', scope: 'invoice', path: '/invoices/input', link: '进项发票' },
  bill: { title: '流水匹配规则', scope: 'bill', path: '/bills', link: '账单一览' },
  cash: { title: '现金流量映射', scope: 'cash_flow', path: '/reports/cash-flow', link: '现金流量表' },
  equity: { title: '权益变动映射', scope: 'equity_change', path: '/reports/equity-change', link: '所有者权益变动表' },
}
const button = 'inline-flex h-8 items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]'
const inputClass = 'h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const muted = 'text-slate-500 dark:text-slate-400'
const cell = 'break-words border-b border-slate-200 p-3 align-top dark:border-[#26303d]'
const linkClass = 'text-[#145369] underline dark:text-[#67c6df]'
const directionLabel = (value: string | null) => ({ inflow: '现金流入', outflow: '现金流出', increase: '权益增加', decrease: '权益减少' }[value] || value || '未配置')
const emptyDraft = (scope: MatchingRuleScope): Draft => ({ name: '', conditionText: '', actionText: '', targetAccountCode: '', voucherTemplateId: '', sourceAccountCode: '', cashDirection: scope === 'equity_change' ? 'increase' : 'inflow', cashFlowItemCode: '', summaryKeyword: '', priority: '50', isEnabled: false })
const draftFrom = (row: MatchingRule): Draft => ({ name: row.name, conditionText: row.condition_text, actionText: row.action_text, targetAccountCode: row.target_account_code || '', voucherTemplateId: row.voucher_template_id || '', sourceAccountCode: row.source_account_code || '', cashDirection: row.cash_direction || '', cashFlowItemCode: row.cash_flow_item_code || '', summaryKeyword: row.summary_keyword || '', priority: String(row.priority), isEnabled: row.is_enabled === 1 })
const rawInput = (row: MatchingRule): RuleInput => ({ company_id: row.company_id, rule_scope: row.rule_scope, name: row.name, condition_text: row.condition_text, action_text: row.action_text, target_account_code: row.target_account_code, voucher_template_id: row.voucher_template_id, source_account_code: row.source_account_code, cash_direction: row.cash_direction, cash_flow_item_code: row.cash_flow_item_code, summary_keyword: row.summary_keyword, priority: row.priority, is_enabled: row.is_enabled })

export function InvoiceMatchingRuleWorkspace() { return <MatchingRuleWorkspace variant="invoice" /> }
export function AiTrainingRulesWorkspace() { return <MatchingRuleWorkspace variant="training" /> }
export function BillMatchingRuleWorkspace() { return <MatchingRuleWorkspace variant="bill" /> }
export function CashFlowMappingWorkspace() { return <MatchingRuleWorkspace variant="cash" /> }
export function EquityChangeMappingWorkspace() { return <MatchingRuleWorkspace variant="equity" /> }

function MatchingRuleWorkspace({ variant }: { variant: RuleVariant }) {
  const profile = profiles[variant]
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const companyId = selectedCompanyId || (!isTauri ? 'browser-preview-company' : null)
  const company = useCompanyStore(state => state.companies.find(row => row.id === companyId))
  const scope = { companyId: companyId || '', ruleScope: profile.scope, accountingSystem: company?.accounting_system }
  const key = JSON.stringify([companyId, profile.scope, scope.accountingSystem])
  const collection = useScopedCollection<RuleData>(key, async () => [await readMatchingRuleData(scope, invoke, { preview: !isTauri, storage: !isTauri ? window.localStorage : undefined })], Boolean(companyId && company))
  const audit = useScopedCollection<RuleAudit>(key, () => readMatchingRuleAudit(scope, invoke), Boolean(companyId && company))
  const rules = collection.rows[0]?.rules || []
  const refs = collection.rows[0]?.references
  const mapping = isReportMapping(profile.scope)
  const [params, setParams] = useSearchParams()
  const [keyword, setKeyword] = useState(''), [status, setStatus] = useState('all')
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(20)
  const [editing, setEditing] = useState<MatchingRule | null | undefined>()
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(profile.scope))
  const [rejectionSource,setRejectionSource] = useState<ApprovalRecord | null>(null)
  const [change, setChange] = useState<Change | null>(null)
  const [auditView, setAuditView] = useState<RuleAudit | null>(null)
  const [showRules, setShowRules] = useState(false)
  const [ack, setAck] = useState(false), [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(''), [notice, setNotice] = useState('')
  const initialDraft = useRef(''), previousKey = useRef(key)
  useEffect(() => {
    if (previousKey.current !== key) { previousKey.current = key; setParams({}, { replace: true }) }
    setKeyword(''); setStatus('all'); setPage(1); setEditing(undefined); setRejectionSource(null); setChange(null); setAuditView(null); setShowRules(false); setAck(false); setBusy(false); setFailure(''); setNotice('')
  }, [key])
  useEffect(() => { setPage(1) }, [keyword, status])
  const ready = collection.ready && !busy
  const filtered = rules.filter(row => (status === 'all' || row.is_enabled === (status === 'enabled' ? 1 : 0)) && [row.name, row.condition_text, row.action_text, row.target_account_code, row.source_account_code, row.cash_flow_item_code, row.summary_keyword, row.voucher_template_id].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const pagination = paginateOperationalRows(filtered, page, pageSize)
  const viewing = rules.find(row => row.id === params.get('rule'))
  const accountName = (code: string | null) => refs?.accounts.find(row => row.code === code)?.name || '当前科目未提供'
  const templateName = (id: string | null) => refs?.voucherTemplates.find(row => row.template.id === id)?.template.name || '当前模板未提供'
  const sourceText = (row: MatchingRule) => mapping ? [row.source_account_code || '来源未配置', directionLabel(row.cash_direction)].join(' · ') : row.condition_text
  const targetText = (row: MatchingRule) => mapping ? (row.cash_flow_item_code || '项目未配置') + ' · ' + row.action_text : [row.target_account_code ? row.target_account_code + ' · ' + accountName(row.target_account_code) : '科目未关联', row.voucher_template_id ? '模板：' + templateName(row.voucher_template_id) : '模板未关联'].join('；')
  const refresh = async () => { if (!busy) { const stamp = collection.captureScope(); setParams({}, { replace: true }); setNotice(''); await collection.refresh(); if (collection.isCurrent(stamp)) await audit.refresh() } }
  const openEditor = (row: MatchingRule | null) => {
    if (!ready) return
    const value = row ? draftFrom(row) : emptyDraft(profile.scope)
    setDraft(value); initialDraft.current = JSON.stringify(value); setEditing(row); setRejectionSource(null); setFailure('')
  }
  const onDraftRuleFromRejection = (record:ApprovalRecord) => {
    if (!ready || variant!=='training' || record.companyId!==companyId) return
    try {
      const source=draftRuleFromL1Rejection(record)
      const value={...emptyDraft(profile.scope),name:source.ruleName,conditionText:source.keyword,actionText:source.notes,isEnabled:false}
      setDraft(value);initialDraft.current=JSON.stringify(value);setRejectionSource(record);setEditing(null);setFailure('')
    } catch(error) { setNotice(documentErrorMessage(error)) }
  }
  const closeEditor = async () => { if (!busy && (JSON.stringify(draft) === initialDraft.current || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的规则修改？' }))) setEditing(undefined) }
  const updateDraft = (field: keyof Draft, value: string | boolean) => setDraft(current => ({ ...current, [field]: value }))
  const openChange = (value: Change) => { if (ready) { setChange(value); setAck(false); setFailure('') } }
  const closeChange = () => { if (!busy) { if (change?.kind === 'save') setEditing(change.original); setChange(null) } }

  const persist = async (pending: Change) => {
    if (!ready || !companyId) return
    const stamp = collection.captureScope(); setBusy(true); setFailure('')
    try {
      const fresh = await readMatchingRuleData(scope, invoke, { preview: !isTauri, storage: !isTauri ? window.localStorage : undefined }) as RuleData
      if (!collection.isCurrent(stamp)) return
      if (pending.original) assertMatchingRuleCurrent(pending.original, fresh.rules.find(row => row.id === pending.original.id), scope)
      const input = pending.input
      if (input && fresh.rules.some(row => row.id !== pending.original?.id && row.name.trim() === input.name)) throw new Error('同名规则已存在，请刷新后核对')
      if (input && !(pending.kind === 'toggle' && input.is_enabled === 0)) {
        const asRule = { ...input, id: pending.original?.id || 'new', hit_count: 0, created_at: '', updated_at: '' } as MatchingRule
        const checked = matchingRuleInput(draftFrom(asRule), scope, fresh.references, pending.original)
        if (Object.keys(input).some(key => (input[key] ?? null) !== (checked[key] ?? null))) throw new Error('关联资料已发生变化，请重新读取并复核规则')
      }
      let saved: MatchingRule | null = null
      if (!isTauri) {
        const all = readMatchingPreview(window.localStorage) as MatchingRule[]
        if (pending.original) assertMatchingRuleCurrent(pending.original, all.find(row => row.id === pending.original.id), scope)
        if (pending.kind === 'delete') saveMatchingPreview(window.localStorage, all.filter(row => row.id !== pending.original.id))
        else {
          const now = new Date().toISOString()
          saved = { ...pending.original, ...input, id: pending.original?.id || 'preview-rule-' + crypto.randomUUID(), hit_count: pending.original?.hit_count || 0, created_at: pending.original ? pending.original.created_at : now, updated_at: now } as MatchingRule
          saveMatchingPreview(window.localStorage, pending.original ? all.map(row => row.id === saved.id ? saved : row) : [...all, saved])
        }
      } else if (pending.kind === 'delete') await invoke('delete_matching_rule', { id: pending.original.id, companyId, expectedRule: pending.original })
      else saved = await invoke<MatchingRule>(pending.original ? 'update_matching_rule' : 'create_matching_rule', { id: pending.original?.id, input: { ...input, expected_rule: pending.original } })
      if (!collection.isCurrent(stamp)) return
      if (saved) {
        validateMatchingRules([saved], scope)
        if (pending.original && saved.id !== pending.original.id || Object.keys(input).some(key => (saved[key] ?? null) !== (input[key] ?? null))) throw new Error('保存回读定义不一致，请刷新核对，勿重复写入')
      }
      setEditing(undefined); setChange(null); setNotice(pending.kind === 'delete' ? '规则已删除。' : '规则定义已保存。')
      await collection.refresh()
      if (collection.isCurrent(stamp)) await audit.refresh()
    } catch (error) { if (collection.isCurrent(stamp)) setFailure(documentErrorMessage(error)) }
    finally { if (collection.isCurrent(stamp)) setBusy(false) }
  }
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!ready || editing === undefined || !refs) return
    try {
      const input = matchingRuleInput(draft, scope, refs, editing)
      const pending: Change = { kind: 'save', original: editing, input }
      if (input.is_enabled === 1 || editing?.is_enabled === 1) { setEditing(undefined); openChange(pending) }
      else await persist(pending)
    } catch (error) { setFailure(documentErrorMessage(error)) }
  }
  const exportStamp = collection.captureScope()
  const exportRows = filtered.map(row => [row.name, row.condition_text, row.action_text, row.source_account_code || '未关联', directionLabel(row.cash_direction), row.cash_flow_item_code || '未关联', row.summary_keyword || '未配置', row.target_account_code || '未关联', row.voucher_template_id || '未关联', row.priority, row.hit_count, row.is_enabled === 1 ? '启用' : '停用', row.created_at || '未记录', row.updated_at || '未记录'])
  const actions = (row: MatchingRule) => <div className="flex flex-wrap justify-end gap-1.5">
    <button type="button" aria-label={'查看规则 ' + row.name} title="只读查看规则" disabled={!ready} className={button + ' w-7 px-0'} onClick={() => setParams({ rule: row.id }, { replace: true })}><Eye className="h-3.5 w-3.5" /></button>
    <button type="button" aria-label={'编辑规则 ' + row.name} title="编辑规则" disabled={!ready} className={button + ' w-7 px-0'} onClick={() => openEditor(row)}><FilePenLine className="h-3.5 w-3.5" /></button>
    <button type="button" aria-label={(row.is_enabled === 1 ? '停用' : '启用') + '规则 ' + row.name} title={row.is_enabled === 1 ? '停用规则' : '启用规则'} disabled={!ready} className={button + ' w-7 px-0'} onClick={() => openChange({ kind: 'toggle', original: row, input: { ...rawInput(row), is_enabled: row.is_enabled === 1 ? 0 : 1 } })}><Power className="h-3.5 w-3.5" /></button>
    <button type="button" aria-label={'删除规则 ' + row.name} title="删除规则" disabled={!ready} className={button + ' w-7 px-0'} onClick={() => openChange({ kind: 'delete', original: row })}><Trash2 className="h-3.5 w-3.5" /></button>
  </div>
  return <main data-operational-export-root className="@container min-w-0 rounded-lg border border-slate-200/90 bg-white text-slate-900 dark:border-[#26303d] dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-1.5 dark:border-[#26303d]">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2"><h1 className="text-base font-semibold">{profile.title}</h1><p className={'break-words text-xs ' + muted}>{company?.name || '未选择账套'}{mapping && refs?.reportTemplate ? ' · ' + refs.reportTemplate.template_name : ''}</p></div>
      <div className="flex max-w-full flex-wrap gap-2"><button type="button" aria-label="刷新规则" title="刷新规则" disabled={busy || collection.loading} className={button + ' w-8 px-0'} onClick={() => void refresh()}><RefreshCw className="h-4 w-4" /></button><button type="button" className={button} onClick={() => setShowRules(true)}>规则与日志</button><OperationalExportActions sourceResource="settings" key={key} title={profile.title + '定义'} companyName={company?.name} periodLabel="账套规则" exportHeaders={['规则名称', '原条件', '原处理动作', '来源科目', '方向', '报表项目', '摘要关键词', '目标科目', '凭证模板ID', '优先级', '原命中数', '状态', '创建时间', '更新时间']} exportRows={exportRows} disabled={!ready} onNotice={value => { if (collection.isCurrent(exportStamp)) setNotice(value) }} /><button type="button" className="inline-flex h-8 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50" disabled={!ready || mapping && !refs?.reportTemplate} onClick={() => openEditor(null)}><Plus className="h-3.5 w-3.5" />新增规则</button></div>
    </header>
    <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1 text-xs dark:border-[#26303d]">{[['规则数量', rules.length], ['已启用', rules.filter(row => row.is_enabled === 1).length], ['原记录命中', rules.reduce((sum, row) => sum + row.hit_count, 0)], ['关联待核对', rules.filter(row => mapping ? !refs?.sourceAccounts.some(account => account.code === row.source_account_code) || !refs?.reportItems.some(item => item.item_code === row.cash_flow_item_code) : Boolean(row.target_account_code && !refs?.targetAccounts.some(account => account.code === row.target_account_code) || row.voucher_template_id && !refs?.voucherTemplates.some(item => item.template.id === row.voucher_template_id))).length]].map(([label, value]) => <div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className={'text-xs ' + muted}>{label}</dt><dd className="break-words font-semibold tabular-nums">{collection.ready ? value : '—'}</dd></div>)}</dl>
    <nav aria-label="规则关联页面" className="flex flex-wrap gap-4 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]"><Link className={linkClass} to={profile.path}>{profile.link}</Link><Link className={linkClass} to={mapping ? '/settings/report-formulas' : '/settings/voucher-templates'}>{mapping ? '报表公式' : '凭证模板'}</Link></nav>
    <div className="flex flex-wrap items-end gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]"><Field label="搜索规则" className="min-w-40 flex-1"><input aria-label="搜索规则" className={inputClass} value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="名称 / 科目编码 / 条件 / 项目" /></Field><Field label="规则状态" className="w-32"><select aria-label="规则状态" className={inputClass} value={status} onChange={event => setStatus(event.target.value)}><option value="all">全部状态</option><option value="enabled">启用</option><option value="disabled">停用</option></select></Field></div>
    {notice && <p role="status" className={'break-words border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d] ' + muted}>{notice}</p>}
    {collection.error && <p role="alert" className="break-words px-4 py-3 text-sm text-red-700 dark:text-red-300">{collection.error}</p>}
    {variant === 'training' && company && companyId && <AiL1RuleSuggestionsPanel companyId={companyId} onDraftRuleFromRejection={onDraftRuleFromRejection} disabled={!ready || editing!==undefined || Boolean(change)} />}
    {!companyId || !company ? <p className="p-6 text-sm">请先读取并选择当前账套。</p> : collection.loading ? <p role="status" className="p-6 text-sm">正在读取规则及关联资料…</p> : collection.ready && <>
      {mapping && !refs?.reportTemplate && <p role="alert" className="px-4 py-2 text-sm text-amber-800 dark:text-amber-300">当前账套未提供适用报表模板，不能新增或启用映射。</p>}
      {params.has('rule') && !viewing && <p role="alert" className="px-4 py-2 text-sm text-red-700 dark:text-red-300">指定规则不存在或不属于当前账套。</p>}
      {filtered.length ? <><table aria-label={profile.title + '定义清单'} className="hidden w-full table-fixed text-left text-xs @[62rem]:table"><colgroup>{['24%', '26%', '22%', '12%', '16%'].map((width, index) => <col key={index} style={{ width }} />)}</colgroup><thead className="bg-slate-50/90 dark:bg-[#18202a]"><tr>{['规则 / 状态', mapping ? profile.scope === 'cash_flow' ? '对方科目 / 现金方向' : '权益科目 / 增减方向' : '匹配条件', mapping ? '报表项目 / 关键词' : '处理目标', '优先级 / 命中', '操作'].map(label => <th key={label} scope="col" className={cell}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row => <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-[#1d2633]"><td className={cell}><button type="button" className={'text-left font-medium ' + linkClass} onClick={() => setParams({ rule: row.id }, { replace: true })}>{row.name}</button><p className={'mt-2 ' + muted}>{row.is_enabled === 1 ? '启用' : '停用'}</p></td><td className={cell}>{sourceText(row)}{mapping && <p className={'mt-1 ' + muted}>{accountName(row.source_account_code)}</p>}</td><td className={cell}>{targetText(row)}<p className={'mt-1 ' + muted}>{mapping ? row.summary_keyword ? '摘要包含：' + row.summary_keyword : '未限定摘要关键词' : row.action_text}</p></td><td className={cell + ' tabular-nums'}><p>{row.priority}</p><p className={'mt-1 ' + muted}>命中 {row.hit_count}</p></td><td className={cell}>{actions(row)}</td></tr>)}</tbody></table><div className="divide-y divide-slate-200 @[62rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><h2 className="break-words text-sm font-semibold">{row.name}</h2><p className={'mt-1 ' + muted}>{row.is_enabled === 1 ? '启用' : '停用'} · 优先级 {row.priority} · 原命中 {row.hit_count}</p><dl className="mt-3 grid grid-cols-2 gap-3"><Info label={mapping ? '来源科目 / 方向' : '匹配条件'} value={sourceText(row)} /><Info label={mapping ? '报表项目' : '处理目标'} value={targetText(row)} /><Info label={mapping ? '摘要关键词' : '处理动作'} value={mapping ? row.summary_keyword || '未限定' : row.action_text} /><Info label="更新时间" value={row.updated_at || '未记录'} /></dl><div className="mt-3">{actions(row)}</div></article>)}</div></> : <p className="p-6 text-sm">当前筛选没有规则定义。</p>}
      <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={value => { setPageSize(value); setPage(1) }} />
    </>}
    {!showRules && audit.error && <p role="alert" className="px-3 py-1 text-xs text-rose-700 dark:text-rose-300">{audit.error}</p>}
    {showRules && <DocumentDialog title="规则与日志" width="max-w-3xl" onClose={() => setShowRules(false)}><div className="p-4 text-xs"><div className={'mt-2 max-w-[75ch] space-y-2 leading-6 ' + muted}><p>{mapping ? '现金流映射按现金凭证的对方科目分类，权益映射按权益科目分类；所选科目按实际层级包含下级，摘要关键词可进一步限定。重新生成报表时使用当前启用映射，已保存的历史报表版本不会自动改写。冲突和未分类结果仍须在报表中复核。' : '当前入口维护条件和处理目标的定义。文字条件尚无自动匹配执行器，不代表已生成或审核凭证；原记录命中数不作为实时执行证明。'}</p><p><Link className={linkClass} to="/settings/audit-log">系统操作日志</Link></p></div><div className="mt-4 border-t border-slate-200 pt-3 dark:border-[#26303d]"><h2 className="text-sm font-semibold">当前类型最近变更</h2>{audit.error ? <p role="alert" className="mt-2 break-words text-red-700 dark:text-red-300">{audit.error}</p> : audit.loading ? <p role="status" className={'mt-2 ' + muted}>正在读取规则日志…</p> : audit.rows.length ? <ol className="mt-2 divide-y divide-slate-200 dark:divide-[#26303d]">{audit.rows.slice(0,20).map(row => <li key={row.id} className="min-w-0 py-3"><div className="flex flex-wrap gap-2"><span>{row.action}</span><button type="button" aria-label={'查看规则日志 ' + (row.after || row.before).name} className={'break-words text-left ' + linkClass} onClick={() => { setShowRules(false); setAuditView(row) }}>{(row.after || row.before).name}</button><span className={muted}>{row.result === 'success' ? '成功' : row.result === 'failed' ? '失败' : row.result}</span></div><p className={'mt-1 break-words ' + muted}>{row.operator || '操作人未记录'} · {row.created_at}</p></li>)}</ol> : <p className={'mt-2 ' + muted}>当前读取范围暂无此类型的变更记录。</p>}<p className={'mt-2 ' + muted}>日志接口本次最多读取200条，此处展示当前类型最近20条。</p></div></div></DocumentDialog>}
    {viewing && refs && <DocumentDialog title="规则定义详情" onClose={() => setParams({}, { replace: true })} width="max-w-3xl"><RuleDefinition rule={viewing} refs={refs} /></DocumentDialog>}
    {auditView && <DocumentDialog title="规则变更记录" onClose={() => setAuditView(null)} width="max-w-5xl"><div className={'border-b border-slate-200 p-4 text-xs dark:border-[#26303d] ' + muted}>{auditView.action} · {auditView.operator || '操作人未记录'} · {auditView.created_at}</div><div className="grid min-w-0 gap-4 p-4 md:grid-cols-2">{[['修改前', auditView.before], ['修改后', auditView.after]].map(([label, definition]) => <section key={label} aria-label={label} className="min-w-0"><h2 className="px-4 text-sm font-semibold">{label}</h2>{definition ? <RuleDefinition rule={definition} refs={refs} /> : <p className={'p-4 text-xs ' + muted}>{label === '修改前' ? '新增前没有此定义。' : '原定义已删除。'}</p>}</section>)}</div></DocumentDialog>}
    {editing !== undefined && refs && <DocumentDialog title="规则编辑" onClose={() => void closeEditor()} busy={busy} width="max-w-3xl"><form onSubmit={event => void save(event)}>
      {rejectionSource && <div className="border-b border-amber-200 bg-amber-50 p-4 text-xs text-amber-800 dark:border-amber-900 dark:bg-[#18202a] dark:text-amber-300"><p>来源于 L1 审批拒绝，默认以禁用草稿打开，请核对后人工启用</p><p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">来源审批单：{rejectionSource.id} · 拒绝原因：{rejectionSource.decisionReason}</p></div>}
      {failure && <p role="alert" className="break-words p-4 text-sm text-red-700 dark:text-red-300">{failure}</p>}
      <div className="grid gap-4 p-4 sm:grid-cols-2"><Field label="规则名称"><input required aria-label="规则名称" className={inputClass} value={draft.name} onChange={event => updateDraft('name', event.target.value)} /></Field><Field label="优先级"><input required type="number" min="0" max="9999" step="1" aria-label="优先级" className={inputClass} value={draft.priority} onChange={event => updateDraft('priority', event.target.value)} /></Field>
      {mapping ? <><Field label={profile.scope === 'cash_flow' ? '对方科目' : '权益科目'}><VoucherAccountCombobox compact value={draft.sourceAccountCode} options={refs.sourceAccounts} accountName={accountName(draft.sourceAccountCode)} label={profile.scope === 'cash_flow' ? '规则对方科目' : '规则权益科目'} onChange={code => updateDraft('sourceAccountCode', code)} /></Field><Field label={profile.scope === 'equity_change' ? '权益方向' : '现金方向'}><select aria-label={profile.scope === 'equity_change' ? '权益方向' : '现金方向'} className={inputClass} value={draft.cashDirection} onChange={event => updateDraft('cashDirection', event.target.value)}>{(profile.scope === 'equity_change' ? ['increase', 'decrease'] : ['inflow', 'outflow']).map(value => <option key={value} value={value}>{directionLabel(value)}</option>)}</select></Field><Field label={profile.scope === 'equity_change' ? '法定原因项目' : '现金流量项目'} className="sm:col-span-2"><select required aria-label="规则报表项目" className={inputClass} value={draft.cashFlowItemCode} onChange={event => updateDraft('cashFlowItemCode', event.target.value)}><option value="">请选择实际报表项目</option>{draft.cashFlowItemCode && !refs.reportItems.some(row => row.item_code === draft.cashFlowItemCode) && <option value={draft.cashFlowItemCode} disabled>{draft.cashFlowItemCode}（原项目当前不可选）</option>}{refs.reportItems.map(row => <option key={row.id} value={row.item_code}>{row.item_code} · {row.item_name}</option>)}</select></Field><Field label="摘要关键词" className="sm:col-span-2"><input aria-label="摘要关键词" className={inputClass} value={draft.summaryKeyword} onChange={event => updateDraft('summaryKeyword', event.target.value)} /></Field></> : <><Field label="匹配条件" className="sm:col-span-2"><textarea required aria-label="匹配条件" rows={3} className={inputClass + ' h-auto py-2'} value={draft.conditionText} onChange={event => updateDraft('conditionText', event.target.value)} /></Field><Field label="处理动作" className="sm:col-span-2"><input required aria-label="处理动作" className={inputClass} value={draft.actionText} onChange={event => updateDraft('actionText', event.target.value)} /></Field><Field label="目标科目"><VoucherAccountCombobox compact value={draft.targetAccountCode} accountName={accountName(draft.targetAccountCode)} options={refs.targetAccounts} label="规则目标科目" onChange={code => updateDraft('targetAccountCode', code)} /></Field><Field label="凭证模板"><select aria-label="规则凭证模板" className={inputClass} value={draft.voucherTemplateId} onChange={event => updateDraft('voucherTemplateId', event.target.value)}><option value="">未关联模板</option>{draft.voucherTemplateId && !refs.voucherTemplates.some(row => row.template.id === draft.voucherTemplateId) && <option value={draft.voucherTemplateId} disabled>{draft.voucherTemplateId}（原模板当前不可选）</option>}{refs.voucherTemplates.map(row => <option key={row.template.id} value={row.template.id}>{row.template.name}</option>)}</select></Field></>}
      <label className="flex items-center gap-2 text-xs sm:col-span-2"><input type="checkbox" checked={draft.isEnabled} onChange={event => updateDraft('isEnabled', event.target.checked)} />启用此规则</label></div>
      <footer className="flex justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" className={button} disabled={busy} onClick={() => void closeEditor()}>取消</button><button type="submit" className={button} disabled={!ready}>{busy ? '正在保存' : '保存规则'}</button></footer>
    </form></DocumentDialog>}
    {change && <DocumentDialog title="规则变更确认" onClose={closeChange} busy={busy} width="max-w-2xl"><div className="space-y-4 p-4 text-sm">
      {failure && <p role="alert" className="break-words text-red-700 dark:text-red-300">{failure}</p>}
      <p className="break-words">{change.kind === 'delete' ? '删除' : change.kind === 'toggle' ? change.input.is_enabled === 1 ? '启用' : '停用' : '保存启用状态下的'}规则：{change.input?.name || change.original?.name}</p>
      <p className={'text-xs leading-6 ' + muted}>{mapping ? '重新生成当前及历史期间的报表时，分类结果可能随当前映射改变；不会改写原始凭证或已保存报表版本。' : '此操作维护规则定义，不会执行文字条件、自动审核凭证或发起收付款。'}{change.kind === 'delete' ? '删除后不能从此页面恢复。' : ''}</p>
      <label className="flex items-start gap-2 text-xs leading-6"><input type="checkbox" className="mt-1" aria-label="确认当前规则变更" checked={ack} onChange={event => setAck(event.target.checked)} />已核对规则、处理目标和影响范围</label>
    </div><footer className="flex justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" className={button} disabled={busy} onClick={closeChange}>取消</button><button type="button" className={button} disabled={!ready || !ack} onClick={() => void persist(change)}>{busy ? '正在处理' : '确认变更'}</button></footer></DocumentDialog>}
  </main>
}

function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <div className={'min-w-0 space-y-1 ' + className}><p className={'text-xs ' + muted}>{label}</p>{children}</div>
}
function Info({ label, value }: { label: string; value: ReactNode }) {
  return <div className="min-w-0"><dt className={muted}>{label}</dt><dd className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{value}</dd></div>
}
function RuleDefinition({ rule, refs }: { rule: MatchingRule; refs?: References }) {
  const mapping = isReportMapping(rule.rule_scope)
  return <div className="p-4 text-sm"><h2 className="break-words font-semibold">{rule.name}</h2><dl className="mt-4 grid gap-4 text-xs sm:grid-cols-2">{[
    ['规则类型', rule.rule_scope], ['状态', rule.is_enabled === 1 ? '启用' : '停用'], ['原条件', rule.condition_text], ['原处理动作', rule.action_text],
    ['来源科目', rule.source_account_code || '未关联'], ['方向', directionLabel(rule.cash_direction)], ['报表项目编码', rule.cash_flow_item_code || '未关联'], ['摘要关键词', rule.summary_keyword || '未限定'],
    ['目标科目', rule.target_account_code || '未关联'], ['凭证模板ID', rule.voucher_template_id || '未关联'], ['优先级', rule.priority], ['原记录命中', rule.hit_count],
    ['创建时间', rule.created_at || '未记录'], ['更新时间', rule.updated_at || '未记录'],
    ...(mapping ? [['当前报表模板', refs?.reportTemplate?.template_name || '未提供'], ['当前项目名称', refs?.reportItems.find(row => row.item_code === rule.cash_flow_item_code)?.item_name || '当前不可选']] : []),
  ].map(([label, value]) => <Info key={label} label={label as string} value={value} />)}</dl></div>
}
