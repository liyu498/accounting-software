import { FilePlus2, Send } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { invoiceApi } from '../../lib/api'
import { selectableAccountSubjects } from '../../lib/companyAccountMapping.js'
import { planRuleVoucher, recommendRuleAccounts } from '../../lib/matchingRuleExecutionWorkflow.js'
import { batchScopeGuard, createBatchDraft, defaultBatchWord, failureMessage, pushRuleSuggestion, readRuleAuxiliary, readRuleBatch, readRulePolicy, readRuleSources, readRuleSuggestionJobs, rulePlanSupportsSuggestion, ruleSuggestionSource, writeRuleBatchAudit, type RuleBatchData, type RuleBatchMode, type RulePlan, type RuleScope, type RuleSource } from '../../lib/ruleBatchVoucher'
import { buildVoucherSourcePath } from '../../lib/voucherSourceWorkflow.js'
import { useAuthStore } from '../../stores/authStore'
import { confirmAction } from '../ui/ConfirmDialog'
import { DocumentDialog } from './DocumentDialog'
import { VoucherAccountCombobox } from './VoucherAccountCombobox'

export const ruleBatchButton = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#18202a]'
const primary = 'inline-flex min-h-8 items-center gap-1.5 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]'
const border = 'border-slate-200 dark:border-[#26303d]'
const muted = 'text-slate-600 dark:text-slate-300'
const control = 'h-8 min-w-0 rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-[#344254] dark:bg-[#0e131a]'
const link = 'text-[#145369] underline dark:text-[#67c6df]'
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
const cell = 'px-2.5 py-2 align-top [overflow-wrap:anywhere]'

type Props = { mode: RuleBatchMode; scope: RuleScope; sources: RuleSource[]; isCurrent: () => boolean; onClose: () => void; onComplete: (notice: string) => void }
type Auxiliary = Awaited<ReturnType<typeof readRuleAuxiliary>>

function makePlans(mode: RuleBatchMode, scope: RuleScope, data: RuleBatchData, sources: RuleSource[], defaults: { settlement: string; tax: string }, overrides: Record<string, string>, auxiliary?: Auxiliary) {
  return sources.map(source => {
    const details = data.lines[source.id]
    const plan = planRuleVoucher({ mode, scope, source, lines: details?.lines || [], data: { ...data, ...auxiliary }, defaults, override: overrides[source.id] })
    return details?.error ? { ...plan, status: 'invalid_source', entries: [], amount: null, message: '发票明细读取失败：' + details.error } : plan
  })
}
const planCodes = (plans: RulePlan[]) => [...new Set(plans.flatMap(row => row.entries.map(entry => entry.account_code)))].sort()
const fingerprint = (plan: RulePlan) => JSON.stringify([
  plan.status, plan.ref, plan.voucherDate, plan.entries, plan.amount, plan.summary, plan.fields.identities,
  plan.rules.map(rule => [rule.id, rule.name, rule.priority, rule.condition_text, rule.summary_keyword, rule.target_account_code, rule.voucher_template_id]),
])

export function RuleBatchVoucherDialog({ mode, scope, sources, isCurrent, onClose, onComplete }: Props) {
  const bank = mode === 'bank_transaction'
  const [data, setData] = useState<RuleBatchData | null>(null)
  const [wordOverride, setWord] = useState<string | null>(null)
  const [accountOverrides, setAccounts] = useState<{ settlement?: string; tax?: string }>({})
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [selection, setSelection] = useState<Record<string, boolean>>({})
  const [aux, setAux] = useState<{ key: string; value: Auxiliary } | null>(null)
  const [filter, setFilter] = useState('all')
  const [error, setError] = useState('')
  const [auxError, setAuxError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const running = useRef(false)
  const mounted = useRef(false)
  const current = useRef(isCurrent)
  current.current = isCurrent
  const activeRef = useRef<() => boolean>(() => false)
  useEffect(() => {
    mounted.current = true
    activeRef.current = batchScopeGuard(scope, () => mounted.current && current.current())
    return () => { mounted.current = false }
  }, [scope.companyId, scope.periodId, scope.endDate])
  const active = () => activeRef.current()
  useEffect(() => {
    let live = true
    setData(null); setError('')
    void readRuleBatch(mode, scope, sources, () => live && active()).then(result => {
      if (live && active()) setData(result)
    }).catch(error => { if (live && active()) setError(failureMessage(error)) })
    return () => { live = false }
  }, [attempt, mode, scope.companyId, scope.periodId])

  const options = data ? selectableAccountSubjects(data.accounts, scope.companyId) : []
  const defaults = { ...recommendRuleAccounts(mode, options), ...accountOverrides }
  const word = wordOverride ?? (data ? defaultBatchWord(data.words) : '')
  const provisional = data ? makePlans(mode, scope, data, sources, defaults, overrides) : []
  const codesKey = JSON.stringify(planCodes(provisional))
  const auxReady = aux?.key === codesKey
  useEffect(() => {
    if (!data) return
    let live = true
    setAuxError('')
    if (codesKey === '[]') setAux({ key: codesKey, value: { setups: {}, auxiliaryItems: [] } })
    else void readRuleAuxiliary(scope, JSON.parse(codesKey), () => live && active()).then(value => {
      if (live && active()) setAux({ key: codesKey, value })
    }).catch(error => { if (live && active()) setAuxError(failureMessage(error)) })
    return () => { live = false }
  }, [codesKey, data])

  const plans = data && auxReady ? makePlans(mode, scope, data, sources, defaults, overrides, aux.value) : provisional
  const currentlySelected = (row: RulePlan) => selection[row.id] ?? (row.status === 'ready')
  const selectedReady = plans.filter(row => row.status === 'ready' && currentlySelected(row))
  const selectedSuggestions = plans.filter(row => rulePlanSupportsSuggestion(row) && currentlySelected(row))
  const display = plans.filter(row => filter === 'all' || (filter === 'ready' ? row.status === 'ready' : row.status !== 'ready'))
  const unresolved = plans.filter(row => ['ambiguous', 'unmatched'].includes(row.status)).length
  const ready = plans.filter(row => row.status === 'ready')
  const total = ready.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100

  async function commit(kind: 'draft' | 'suggestion') {
    if (!active() || running.current || !data || !auxReady) return
    const selected = kind === 'draft' ? selectedReady : selectedSuggestions
    if (!selected.length || (kind === 'draft' && !word)) return
    running.current = true
    const actor = useAuthStore.getState().user?.id
    let wrote = false, success = 0
    const failures: string[] = []
    const action = kind === 'draft' ? '规则批量生成凭证草稿' : '规则批量推送 AI 建议'
    const policyText = data.policy.enabled === null ? '未核实策略' : data.policy.enabled ? 'L1 自动放行' : 'L1 待人工审批'
    try {
      if (!await confirmAction({
        title: action,
        message: kind === 'draft'
          ? `为 ${selected.length} 条记录生成本地草稿，并关联原发票或银行流水。不审核、不记账、不对外提交。`
          : `将 ${selected.length} 条记录推送到本地 AI 任务队列。两行建议按${policyText}处理，歧义只登记失败，不生成凭证。`,
      }) || !active()) return
      setBusy(true); setError('')
      const latest = await readRuleSources(mode, scope)
      if (!active()) return
      const candidates = selected.map(item => latest.find(row => row.id === item.id)).filter(Boolean)
      const fresh = await readRuleBatch(mode, scope, candidates, active)
      if (!active()) return
      if (kind === 'draft' && !fresh.words.some(row => row.id === word)) throw Error('凭证字已变化，请重新打开预检')
      const freshAux = await readRuleAuxiliary(scope, planCodes(makePlans(mode, scope, fresh, candidates, defaults, overrides)), active)
      if (!active()) return
      const refreshed = makePlans(mode, scope, fresh, candidates, defaults, overrides, freshAux)
      const jobs = kind === 'suggestion' ? await readRuleSuggestionJobs(scope) : []
      if (!active()) return
      const l1 = kind === 'suggestion' && selected.some(row => row.status !== 'ambiguous') ? await readRulePolicy(scope.companyId) : false
      if (!active()) return
      if (kind === 'suggestion' && selected.some(row => row.status !== 'ambiguous') && l1 !== data.policy.enabled) throw Error('L1 策略已变化，请重新打开预检后确认')
      for (const row of selected) {
        if (!active()) return
        const plan = refreshed.find(current => current.id === row.id)
        if (!plan || fingerprint(plan) !== fingerprint(row)) { failures.push(`${row.ref}：原单、科目或规则已变化，请重新预检`); continue }
        try {
          if (kind === 'draft') {
            wrote = true
            const voucher = await createBatchDraft(scope, word, {
              voucherDate: plan.voucherDate, summary: plan.summary, reference: plan.ref, entries: plan.entries, bankId: bank ? plan.id : undefined,
            })
            if (!bank) {
              if (!active()) {
                if (useAuthStore.getState().user?.id === actor) await writeRuleBatchAudit(scope, action, success, [`${row.ref}：已生成草稿 ${voucher.voucher_number}，切换范围后未关联；请人工挂接`]).catch(() => {})
                return
              }
              const linked = await invoiceApi.matchToVoucher(plan.id, voucher.id, scope.companyId)
              if (!linked.success) throw Error(`已生成草稿 ${voucher.voucher_number}，发票关联失败，请手工挂接且勿重制：${linked.error || '关联回执异常'}`)
            }
            success++
          } else {
            const duplicate = jobs.find(job => job.sourceId === plan.id && job.sourceModule === ruleSuggestionSource(mode)
              && (plan.status === 'ambiguous' ? job.jobType === 'rule_matching' : job.jobType === 'voucher_suggestion'))
            if (duplicate) throw Error(`已登记 AI 记录 ${duplicate.id}，请先核对此记录`)
            wrote = true
            await pushRuleSuggestion(scope, mode, plan, l1, active)
            success++
          }
        } catch (error) { failures.push(`${row.ref}：${failureMessage(error)}`) }
      }
      if (!active()) return
      try { await writeRuleBatchAudit(scope, action, success, failures) }
      catch (error) { failures.push('批次审计：' + failureMessage(error)) }
      if (active()) onComplete(`${action}：成功 ${success} 条，异常 ${failures.length} 条。${failures.join('；')}${kind === 'draft' ? ' 可在「会计凭证」查看草稿。' : ' 可在「AI任务队列」查看失败与审批，或在「凭证建议」查看建议。'}`)
    } catch (error) {
      if (active()) {
        if (wrote) onComplete(`批次已部分执行，请核对结果再重试：${failureMessage(error)}`)
        else setError(failureMessage(error))
      }
    } finally {
      running.current = false
      if (active()) setBusy(false)
    }
  }

  return <DocumentDialog title="规则制证" width="max-w-5xl" busy={busy} onClose={onClose}>
    <fieldset disabled={busy} className="min-w-0 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="tabular-nums">{scope.period}</span>
        <span>启用规则 {data ? data.rules[0].length : '—'} 条 · 训练回退 {data ? data.rules[1].length : '—'} 条</span>
        <Link className={link} to={bank ? '/settings/bill-rules' : '/settings/invoice-rules'}>匹配规则</Link>
        <span className={'rounded border px-1.5 py-0.5 ' + (data?.policy.enabled === true
          ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
          : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300')}>
          {data?.policy.enabled === true ? 'L1 自动放行已开启' : data?.policy.enabled === false ? 'L1 需人工审批' : 'L1 策略未核实'}
        </span>
      </div>
      {data && <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="grid min-w-0 content-start gap-1 text-xs">凭证字<select className={control} value={word} onChange={event => setWord(event.target.value)}>
          <option value="">请选择凭证字</option>{data.words.map(row => <option key={row.id} value={row.id}>{row.word_name}</option>)}
        </select></label>
        {!bank && <>
          <div className="min-w-0 text-xs">结算科目<VoucherAccountCombobox compact label="结算科目" value={defaults.settlement} options={options} onChange={code => setAccounts(value => ({ ...value, settlement: code }))} /></div>
          <div className="min-w-0 text-xs">税额科目<VoucherAccountCombobox compact label="税额科目" value={defaults.tax} options={options} onChange={code => setAccounts(value => ({ ...value, tax: code }))} /></div>
        </>}
      </div>}
      {data?.policy.error && <p className={'mt-2 text-xs ' + muted}>策略读取失败，暂不能推送可制证建议：{data.policy.error}</p>}
      {!data && !error && <p role="status" className="py-4 text-xs">读取匹配规则、科目和来源单据…</p>}
      {data && <>
        <dl aria-label="制证预检摘要" className={'mt-3 flex flex-wrap gap-x-5 gap-y-1 border-y py-2 text-xs tabular-nums ' + border}>
          <div className="flex gap-1"><dt>待处理总数</dt><dd>{sources.length}</dd></div>
          <div className="flex gap-1"><dt>可生成草稿</dt><dd className="font-semibold">{ready.length} 张 · {money.format(total)}</dd></div>
          <div className="flex gap-1"><dt>歧义 / 未命中</dt><dd>{unresolved}</dd></div>
          <div className="flex gap-1"><dt>缺辅助 / 异常</dt><dd>{plans.length - ready.length - unresolved}</dd></div>
        </dl>
        <div className="my-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <h3 className="font-semibold">分录预览</h3>
          {!auxReady && !auxError && <span role="status" className={muted}>核对辅助核算…</span>}
          <select aria-label="制证预检筛选" className={control} value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="all">全部</option><option value="ready">可生成草稿</option><option value="issues">需人工处理</option>
          </select>
        </div>
        <div role="region" aria-label="制证预览分录" tabIndex={0} className={'max-h-[26rem] overflow-auto rounded-md border ' + border}>
          <table className="w-full table-fixed border-collapse text-xs" aria-label="规则分录预览">
            <colgroup><col className="w-9" /><col className="w-[21%]" /><col className="w-[39%]" /><col /></colgroup>
            <thead className="sticky top-0 bg-slate-50 dark:bg-[#18202a]"><tr>
              {['勾选', '来源 / 规则', '借贷分录（元）', '预检结果'].map((label, index) => <th key={label} scope="col" className={cell + ' text-left font-medium'}>{index === 0 ? <span className="sr-only">{label}</span> : label}</th>)}
            </tr></thead>
            <tbody>{display.map(row => <tr key={row.id} className={'border-t ' + border}>
              <td className={cell}>{(row.status === 'ready' || row.status === 'ambiguous') && <input type="checkbox" aria-label={`勾选 ${row.ref}`} checked={currentlySelected(row)} onChange={event => setSelection(value => ({ ...value, [row.id]: event.target.checked }))} />}</td>
              <th scope="row" className={cell + ' text-left font-normal'}><span className="font-medium tabular-nums">{row.ref}</span><p className={'mt-1 ' + muted}>{row.rules.map(rule => rule.name).join('、') || '未命中'}</p></th>
              <td className={cell}>{row.entries.length ? <ul className="space-y-1">{row.entries.map(entry => <li key={entry.account_code} className="flex flex-wrap justify-between gap-x-2">
                <span>{entry.direction === 'debit' ? '借' : '贷'} · {entry.account_code} {entry.account_name}{entry.auxiliary_items?.length ? ' · 已绑定辅助' : ''}</span>
                <span className="ml-auto text-right tabular-nums">{money.format(entry.amount)}</span>
              </li>)}</ul> : '—'}</td>
              <td className={cell}>
                <span className={'inline-block rounded border px-1.5 py-0.5 ' + (row.status === 'ready'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300')}>{row.status === 'needs_auxiliary' && !auxReady ? '待核对辅助核算' : row.message}</span>
                {auxReady && row.status === 'needs_auxiliary' && <Link className={'mt-2 block ' + link} to={buildVoucherSourcePath({ kind: bank ? 'bank_transaction' : 'invoice', id: row.id })}>手工录单并补齐辅助项</Link>}
                {['unmatched', 'ambiguous', 'invalid_account', 'needs_auxiliary', 'ready'].includes(row.status) && <VoucherAccountCombobox compact label={`目标科目 ${row.ref}`} value={overrides[row.id] ?? ''} options={options} onChange={code => setOverrides(value => ({ ...value, [row.id]: code }))} />}
              </td>
            </tr>)}
              {!display.length && <tr><td colSpan={4} className={cell + ' text-center ' + muted}>没有符合条件的来源</td></tr>}
            </tbody>
          </table>
        </div>
      </>}
      {(error || auxError) && <p role="alert" className="mt-3 text-xs text-rose-700 dark:text-rose-300">{error || auxError} <button type="button" className={link} onClick={() => { setAux(null); setAttempt(value => value + 1) }}>重新读取</button></p>}
    </fieldset>
    <footer className={'sticky bottom-0 z-10 flex flex-wrap justify-end gap-2 border-t bg-white px-4 py-3 dark:bg-[#141b23] ' + border}>
      <button type="button" className={ruleBatchButton} disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className={ruleBatchButton} disabled={busy || !auxReady || !selectedSuggestions.length || data?.policy.enabled == null && selectedSuggestions.some(row => row.status !== 'ambiguous')} onClick={() => void commit('suggestion')}><Send aria-hidden="true" className="h-3.5 w-3.5" />推送至 AI 凭证建议（{selectedSuggestions.length} 条）</button>
      <button type="button" className={primary} disabled={busy || !auxReady || !word || !selectedReady.length} onClick={() => void commit('draft')}><FilePlus2 aria-hidden="true" className="h-3.5 w-3.5" />生成草稿凭证（{selectedReady.length} 张）</button>
    </footer>
  </DocumentDialog>
}
