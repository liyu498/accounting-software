import { Check, Eye, FilePlus2, Play, Plus, RefreshCw, Settings2, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { DetailDrawer } from '../../components/ui/DetailDrawer'
import { AgentApprovalPanel } from '../../components/operations/AgentApprovalPanel'
import { AttachmentOriginalPreview } from '../../components/operations/AttachmentOriginalPreview'
import { attachmentRecords } from '../../lib/attachmentOriginals'
import type { RawAttachmentRecord } from '../../lib/api'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { useLedgerSelection, type LedgerSelection } from '../../components/operations/LedgerRuleBatch'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { VoucherReadOnlyAmount, VoucherSheetTable } from '../../components/operations/VoucherSheetTable'
import { automationApi, invoiceApi, type AutomationJob, type AiProviderConfig } from '../../lib/api'
import { assertAiCurrent, canRunAiRecognition, exactAiAmount, readAiWorkspace, readRecognitionRuns, recognitionTypes, validateAiJobs, matchingAiOriginals } from '../../lib/aiOperationsWorkflow.js'
import { automationJobConfidenceLabel, automationJobRiskLabel, automationJobStatusLabel, automationJobTypeLabel, automationJobFailureCategories, automationJobFailureCategoryLabel, automationJobFailureNextStep } from '../../lib/automationJob.js'
import { validateAiVoucherSuggestion } from '../../lib/aiVoucherSuggestionWorkflow.js'
import { batchScopeGuard, buildBatchAiEntries, createBatchDraft, defaultBatchWord, eligibleAiBatchJob, failureMessage, readBatchWords, readRuleAuxiliary, readRuleSources, ruleSuggestionOrigin, validateRuleSuggestionOrigin, writeRuleBatchAudit } from '../../lib/ruleBatchVoucher'
import { confirmAction } from '../../components/ui/ConfirmDialog'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { buildVoucherSourcePath } from '../../lib/voucherSourceWorkflow.js'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type View = 'queue' | 'recognition' | 'suggestions'
type AiData = Awaited<ReturnType<typeof readAiWorkspace>>
type Run = Awaited<ReturnType<typeof readRecognitionRuns>>[number]
type Popup = { kind: 'job' | 'suggestion' | 'provider' | 'run' | 'review' | 'rules'; job?: AutomationJob; decision?: string }
const freshDraft = () => ({ jobType: 'invoice_recognition', sourceModule: '', sourceId: '', sourceFile: '', summary: '', riskLevel: 'normal', debitAccountCode: '', creditAccountCode: '', suggestionAmount: '' })
const freshProvider = () => ({ id: '', providerName: '', endpoint: '', model: '', credentialEnv: '', timeoutSeconds: '30', maxFileBytes: '1048576', isEnabled: false })
const titles = { queue: 'AI任务队列', recognition: '识别结果', suggestions: '凭证建议' }
const border = 'border-slate-200 dark:border-[#26303d]'
const muted = 'text-slate-600 dark:text-slate-400'
const field = 'mt-1 min-h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const button = 'inline-flex min-h-8 items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]'
const primary = 'inline-flex min-h-8 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:cursor-not-allowed disabled:opacity-40'
const icon = button + ' w-8 shrink-0 px-0'
const cell = 'break-words border-b border-slate-200 p-3 align-top dark:border-[#26303d] [overflow-wrap:anywhere]'
const fileName = (value: string | null) => value?.split(/[\\/]/).pop() || '未登记文件'
const isRecognition = (job: AutomationJob) => recognitionTypes.includes(job.jobType)
const isSuggestion = (job: AutomationJob) => job.jobType === 'voucher_suggestion'
const money = (value: number | null) => value === null ? '未登记金额' : value.toLocaleString('zh-CN', { style: 'currency', currency: 'CNY' })

export function AiRecordWorkspace({ view }: { view: View }) {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const requestedTask = params.get('task')
  const companyId = useCompanyStore(state => state.selectedCompanyId) || ''
  const company = useCompanyStore(state => state.companies.find(row => row.id === companyId))
  const periodId = usePeriodStore(state => state.currentPeriodId)
  const current = usePeriodStore(state => state.periods.find(row => row.id === periodId && row.company_id === companyId))
  const period = current ? `${current.period_year}-${String(current.period_month).padStart(2, '0')}` : ''
  const scope = { companyId, period, periodId: current?.id || '' }
  const key = JSON.stringify([companyId, current?.id, current?.status, view])
  const collection = useScopedCollection<AiData>(key, async () => [await readAiWorkspace(scope, automationApi, invoke)], Boolean(companyId && current))
  const { jobs = [], providers = [], accounts = [], subjects = [] } = collection.rows[0] || {}
  const [query, setQuery] = useState(''), [status, setStatus] = useState('all')
  const [failureCategory, setFailureCategory] = useState('all'), [reviewCategory, setReviewCategory] = useState('')
  const [originalPreview, setOriginalPreview] = useState<RawAttachmentRecord | null>(null)
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(20)
  const [viewing, setViewing] = useState<AutomationJob | null>(null), [popup, setPopup] = useState<Popup | null>(null)
  const [draft, setDraft] = useState(freshDraft), [providerDraft, setProviderDraft] = useState(freshProvider)
  const [providerOriginal, setProviderOriginal] = useState<AiProviderConfig | null>(null)
  const [chosenProvider, setChosenProvider] = useState(''), [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const epoch = useRef(0)
  const runs = useScopedCollection<Run>(key + ':' + (viewing?.id || ''), () => readRecognitionRuns(scope, viewing, invoke), Boolean(viewing && isRecognition(viewing)))
  const originals = useScopedCollection<RawAttachmentRecord>(key + ':originals:' + (viewing?.id || ''), async () => matchingAiOriginals(await attachmentRecords(companyId, period), viewing), Boolean(viewing))
  const logs = useScopedCollection<any>(key, async () => {
    const rows = await invoke<any[]>('get_operation_audit_logs', { companyId, moduleName: 'AI自动化' })
    if (!Array.isArray(rows) || rows.some(row => row.company_id !== companyId || row.module_name !== 'AI自动化')) throw new Error('AI日志归属无效')
    return rows
  }, popup?.kind === 'rules')
  useEffect(() => { epoch.current++; setPopup(null); setViewing(null); setBusy(false); setUncertain(false); setError(''); setNotice(''); setQuery(''); setStatus('all'); setFailureCategory('all'); setOriginalPreview(null); setPage(1) }, [key])
  useEffect(() => { if (collection.ready && requestedTask) { const found = jobs.find(row => row.id === requestedTask); if (found) setViewing(found); else setNotice('指定任务不属于当前账套及账期。') } }, [key, requestedTask, collection.ready])
  const ready = collection.ready && !busy && !uncertain, editable = ready && current?.status === 'open'
  const scoped = jobs.filter(job => view === 'queue' || (view === 'recognition' ? isRecognition(job) : isSuggestion(job)))
  const filtered = scoped.filter(job => (failureCategory === 'all' || job.failureCategory === failureCategory) && (status === 'all' || job.status === status) && [job.id, job.sourceModule, job.sourceFile, job.sourceId, job.suggestionNo, job.resultSummary, job.reviewer, job.debitSubject, job.creditSubject].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const paged = paginateOperationalRows<AutomationJob>(filtered, page, pageSize)
  const suggestScope = { ...scope, endDate: current?.end_date || '' }
  const batch = useLedgerSelection({
    key: JSON.stringify([key, page, pageSize, query, status, failureCategory]),
    rows: view === 'suggestions' ? paged.rows : [], enabled: editable,
    eligible: job => eligibleAiBatchJob(job, suggestScope), label: job => job.suggestionNo || job.id,
  })
  const batchRunning = useRef(false)
  const open = (value: Popup) => { epoch.current++; setPopup(value); setError(''); setAck(false); setChosenProvider(''); setReviewCategory(value.job?.failureCategory || ''); if (value.kind === 'job' || value.kind === 'suggestion') setDraft(freshDraft()) }
  const close = () => { if (!busy) { epoch.current++; setPopup(null); setError('') } }
  const providerEdit = (provider: AiProviderConfig | null) => {
    setProviderOriginal(provider)
    setProviderDraft(provider ? { id: provider.id, providerName: provider.providerName, endpoint: provider.endpoint, model: provider.model, credentialEnv: provider.credentialEnv, timeoutSeconds: String(provider.timeoutSeconds), maxFileBytes: String(provider.maxFileBytes), isEnabled: provider.isEnabled } : freshProvider())
  }
  const readFresh = () => readAiWorkspace(scope, automationApi, invoke)
  const generateBatchDrafts = async () => {
    if (view !== 'suggestions' || !editable || !batch.selected.length || batchRunning.current) return
    const stamp = collection.captureScope(), revision = epoch.current
    const active = batchScopeGuard(suggestScope, () => collection.isCurrent(stamp) && epoch.current === revision)
    const selected = batch.selected
    batchRunning.current = true
    try {
      if (!await confirmAction({ title: '批量生成凭证草稿', message: `为 ${selected.length} 条已确认建议生成并回填本地草稿，不自动审核或过账。` }) || !active()) return
      setBusy(true); setError('')
      const [fresh, words] = await Promise.all([readFresh(), readBatchWords(companyId)])
      if (!active()) return
      const word = defaultBatchWord(words)
      if (!word) throw Error('当前账套没有启用的凭证字')
      const validCodes = new Set(fresh.subjects.map(row => row.code))
      const codes = selected.flatMap(row => [row.debitSubject, row.creditSubject].filter(code => code && validCodes.has(code)))
      const auxiliary = await readRuleAuxiliary(suggestScope, codes, active)
      if (!active()) return
      const modes = [...new Set(selected.map(ruleSuggestionOrigin).filter(Boolean))]
      const sourceRows = new Map(await Promise.all(modes.map(async mode => [mode, await readRuleSources(mode, suggestScope)] as const)))
      if (!active()) return
      let success = 0
      const failures: string[] = []
      for (const job of selected) {
        if (!active()) return
        try {
          const actual = fresh.jobs.find(row => row.id === job.id)
          assertAiCurrent(job, actual)
          const { prefill, entries } = buildBatchAiEntries(actual, suggestScope, fresh.accounts, auxiliary)
          const origin = ruleSuggestionOrigin(actual)
          if (origin) validateRuleSuggestionOrigin(actual, origin, sourceRows.get(origin)?.find(row => row.id === actual.sourceId))
          const saved = await createBatchDraft(suggestScope, word, {
            voucherDate: suggestScope.endDate, summary: prefill.summary, reference: prefill.referenceNumber, entries, aiId: job.id,
            bankId: origin === 'bank_transaction' ? actual.sourceId : undefined,
          })
          if (origin && origin !== 'bank_transaction') {
            if (!active()) return
            const linked = await invoiceApi.matchToVoucher(actual.sourceId, saved.id, companyId)
            if (!linked.success) throw Error(`已生成草稿 ${saved.voucher_number}，原发票未关联，请手工挂接：${linked.error || '关联失败'}`)
          }
          success++
        } catch (error) { failures.push(`${job.suggestionNo || job.id}：${failureMessage(error)}`) }
      }
      if (!active()) return
      try { await writeRuleBatchAudit(suggestScope, 'AI建议批量生成草稿', success, failures) }
      catch (error) { failures.push('批次审计：' + failureMessage(error)) }
      if (active()) {
        batch.clear(); setNotice(`批量生成凭证草稿：成功 ${success} 条，异常 ${failures.length} 条。${failures.join('；')} 可在「会计凭证」查看结果。`)
        await collection.refresh()
      }
    } catch (error) {
      if (active()) setNotice('批量制证失败：' + failureMessage(error))
    } finally { batchRunning.current = false; if (active()) setBusy(false) }
  }
  const applySuggestion = async (job: AutomationJob) => {
    const stamp = collection.captureScope(), revision = epoch.current; setBusy(true); setError('')
    try {
      const fresh = await readFresh(); if (!collection.isCurrent(stamp) || epoch.current !== revision) return
      const actual = fresh.jobs.find(row => row.id === job.id); assertAiCurrent(job, actual)
      validateAiVoucherSuggestion({ job: actual, accounts: fresh.subjects, companyId, periodLabel: period })
      navigate(buildVoucherSourcePath({ kind: 'ai_suggestion', id: job.id }))
    } catch (failure) { if (collection.isCurrent(stamp) && epoch.current === revision) setError(String(failure)) }
    finally { if (collection.isCurrent(stamp) && epoch.current === revision) setBusy(false) }
  }
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!popup || (popup.kind === 'provider' ? !ready : !editable) || (['run', 'review', 'provider'].includes(popup.kind) && !ack)) return
    const stamp = collection.captureScope(), revision = epoch.current
    const active = () => collection.isCurrent(stamp) && epoch.current === revision
    let receiptReceived = false
    setBusy(true); setError('')
    try {
      const fresh = await readFresh(); if (!active()) return
      if (popup.kind === 'provider') {
        if (providerOriginal) assertAiCurrent(providerOriginal, fresh.providers.find(row => row.id === providerOriginal.id))
        if (!/^\d+$/.test(providerDraft.timeoutSeconds) || !/^\d+$/.test(providerDraft.maxFileBytes)) throw new Error('超时及文件上限须为整数')
        const result = await automationApi.upsertAiProviderConfig({ id: providerDraft.id || undefined, companyId, providerType: 'generic_json', providerName: providerDraft.providerName.trim(), endpoint: providerDraft.endpoint.trim(), model: providerDraft.model.trim(), credentialEnv: providerDraft.credentialEnv.trim(), timeoutSeconds: Number(providerDraft.timeoutSeconds), maxFileBytes: Number(providerDraft.maxFileBytes), isEnabled: providerDraft.isEnabled, expectedConfig: providerOriginal || undefined })
        if (!result.success || !result.data) throw new Error(result.error || '服务配置保存失败')
        receiptReceived = true
        const saved = result.data
        if (saved.companyId !== companyId || providerOriginal && saved.id !== providerOriginal.id || saved.providerName !== providerDraft.providerName.trim() || saved.endpoint !== providerDraft.endpoint.trim() || saved.model !== providerDraft.model.trim() || saved.credentialEnv !== providerDraft.credentialEnv.trim() || saved.timeoutSeconds !== Number(providerDraft.timeoutSeconds) || saved.maxFileBytes !== Number(providerDraft.maxFileBytes) || saved.isEnabled !== providerDraft.isEnabled) throw new Error('服务保存回读不一致，请刷新核对')
      } else if (popup.kind === 'job' || popup.kind === 'suggestion') {
        const proposal = popup.kind === 'suggestion'
        const input = { companyId, period, jobType: proposal ? 'voucher_suggestion' : draft.jobType, sourceModule: draft.sourceModule.trim(), sourceId: draft.sourceId.trim() || undefined, sourceFile: draft.sourceFile.trim() || undefined, resultSummary: draft.summary.trim() || undefined, riskLevel: draft.riskLevel, status: proposal ? 'waiting_confirmation' : 'queued', ...(proposal ? { suggestionNo: 'MANUAL-' + crypto.randomUUID(), debitSubject: draft.debitAccountCode, creditSubject: draft.creditAccountCode, suggestionAmount: exactAiAmount(draft.suggestionAmount) } : {}) }
        if (!input.sourceModule) throw new Error('来源模块不能为空')
        if (proposal) validateAiVoucherSuggestion({ job: { ...input, id: 'new' }, accounts: fresh.subjects, companyId, periodLabel: period, requireConfirmed: false })
        const result = await automationApi.createAutomationJob(input)
        if (!result.success || !result.data) throw new Error(result.error || '任务保存失败')
        receiptReceived = true
        validateAiJobs([result.data], scope)
        for (const name of Object.keys(input)) if ((result.data[name] ?? null) !== (input[name] ?? null)) throw new Error('任务保存回读不一致，请刷新核对')
      } else if (popup.job) {
        const actual = fresh.jobs.find(row => row.id === popup.job.id); assertAiCurrent(popup.job, actual)
        if (popup.kind === 'run') {
          const provider = fresh.providers.find(row => row.id === chosenProvider && row.isEnabled)
          if (!provider || !isTauri) throw new Error('请选择已启用的桌面识别服务')
          assertAiCurrent(providers.find(row => row.id === chosenProvider), provider)
          const result = await automationApi.runAiRecognitionJob({ id: actual.id, companyId, providerConfigId: provider.id, disclosureConfirmed: true, expectedJob: actual, expectedConfig: provider })
          if (!result.success || !result.data) throw new Error(result.error || '识别执行失败')
        receiptReceived = true
          validateAiJobs([result.data], scope)
          if (result.data.id !== actual.id || result.data.status !== 'pending_review') throw new Error('识别结果回读不一致，请刷新核对')
        } else {
          let expectedRun
          if (isRecognition(actual)) {
            if (!runs.ready || !runs.rows.length) throw new Error('尚未读取原识别结果')
            const latest = await readRecognitionRuns(scope, actual, invoke); assertAiCurrent(runs.rows[0], latest[0])
            const { document, ...raw } = latest[0]; expectedRun = raw
          }
          if (isSuggestion(actual)) validateAiVoucherSuggestion({ job: actual, accounts: fresh.subjects, companyId, periodLabel: period, requireConfirmed: false })
          const result = await automationApi.updateAutomationJobStatus({ id: actual.id, companyId, status: popup.decision, failureCategory: popup.decision === 'failed' ? reviewCategory || undefined : undefined, expectedJob: actual, expectedRun, ...(view === 'suggestions' ? { isCurrent: active } : {}) })
          if (!result.success || !result.data) throw new Error(result.error || '人工复核保存失败')
        receiptReceived = true
          validateAiJobs([result.data], scope)
          if (result.data.id !== actual.id || result.data.status !== popup.decision || !result.data.reviewer) throw new Error('复核保存回读不一致，请刷新核对')
          if (result.data.failureCategory !== (popup.decision === 'failed' ? reviewCategory || actual.failureCategory : null)) throw new Error('失败分类保存回读不一致，请刷新核对')
        }
      }
      if (!active()) return
      setPopup(null); setViewing(null); setBusy(false); setNotice('操作已保存。'); await collection.refresh()
    } catch (failure) { if (active()) { if (receiptReceived) { setUncertain(true); setNotice('保存回执异常，请关闭窗口并刷新核对实际记录，勿重复创建。') } setError(String(failure)); setBusy(false) } }
  }
  const pickFile = async () => {
    if (!isTauri) { setError('浏览器预览不读取本地文件'); return }
    const stamp = collection.captureScope(), revision = epoch.current
    try { const { open } = await import('@tauri-apps/plugin-dialog'); const selected = await open({ multiple: false, directory: false, filters: [{ name: '会计资料', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp'] }] }); if (typeof selected === 'string' && collection.isCurrent(stamp) && epoch.current === revision) setDraft(row => ({ ...row, sourceFile: selected })) }
    catch (failure) { if (collection.isCurrent(stamp) && epoch.current === revision) setError(String(failure)) }
  }
  const failureAction = (job: AutomationJob) => job.failureCategory === 'match_ambiguous' ? navigate('/matching') : job.failureCategory === 'voucher_number_conflict' ? navigate('/vouchers') : editable && isTauri && canRunAiRecognition(job) ? open({ kind: 'run', job }) : setViewing(job)
  const actions = (job: AutomationJob) => <div className="flex flex-wrap justify-end gap-1">{job.failureCategory && <><FailureCategory value={job.failureCategory} /><button className={button} onClick={() => failureAction(job)}>{automationJobFailureNextStep(job.failureCategory)}</button></>}<button className={icon} aria-label={(view === 'recognition' ? '查看识别结果 ' : view === 'suggestions' ? '查看建议 ' : '查看任务 ') + job.id} title="只读查看" onClick={() => { setViewing(job); setError('') }}><Eye className="h-4 w-4" /></button>{view === 'queue' && canRunAiRecognition(job) && <button className={icon} aria-label={'执行识别 ' + job.id} title="执行识别" disabled={!editable || !isTauri} onClick={() => open({ kind: 'run', job })}><Play className="h-4 w-4" /></button>}{job.generatedVoucherId && <Link className={button} to={'/vouchers/detail/' + job.generatedVoucherId}>凭证</Link>}</div>
  const accountName = (code: string | null) => accounts.find(row => row.code === code)?.name || '科目未在当前档案'
  const exportStamp = collection.captureScope()
  const exportHeaders = ['任务ID', '类型', '来源模块', '来源标识', '原文件路径', '建议号', '借方科目', '贷方科目', '建议金额', '原置信度', '风险', '状态', '原结果摘要', '复核人', '凭证ID', '登记人', '登记时间', '更新时间', '失败分类']
  const exportRows = filtered.map(job => [job.id, automationJobTypeLabel(job.jobType), job.sourceModule, job.sourceId || '', job.sourceFile || '', job.suggestionNo || '', job.debitSubject || '', job.creditSubject || '', job.suggestionAmount, job.confidence, automationJobRiskLabel(job.riskLevel), automationJobStatusLabel(job.status), job.resultSummary || '', job.reviewer || '', job.generatedVoucherId || '', job.createdBy || '', job.createdAt, job.updatedAt, job.failureCategory ? automationJobFailureCategoryLabel(job.failureCategory) : ''])
  return <div data-operational-export-root className="min-w-0 rounded-lg border border-slate-200/90 bg-white p-4 text-slate-900 dark:border-[#26303d] dark:bg-[#141b23] dark:text-slate-100">
    <header className={'flex flex-wrap items-start justify-between gap-3 border-b pb-3 ' + border}><div className="min-w-0"><h1 className="text-base font-semibold">{titles[view]}</h1><p className={'mt-1 break-words text-xs ' + muted}>{company?.name || '未选择账套'} · {period || '未选择账期'}{current?.status !== 'open' && current ? ' · 已结账，只读' : ''}</p></div><div className="flex min-w-0 flex-wrap gap-2"><OperationalExportActions sourceResource="vouchers" title={titles[view]} companyName={company?.name} periodLabel={period} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!collection.ready || uncertain} onNotice={value => { if (collection.isCurrent(exportStamp)) setNotice(value) }} /><button className={icon} title="刷新AI记录" aria-label="刷新AI记录" disabled={busy || collection.loading} onClick={() => { setViewing(null); setUncertain(false); setNotice(''); setError(''); void collection.refresh() }}><RefreshCw className="h-4 w-4" /></button><button className={button} onClick={() => open({ kind: 'rules' })}><Settings2 className="h-4 w-4" />规则与日志</button>{view !== 'suggestions' && <button className={button} disabled={!ready} onClick={() => { providerEdit(null); open({ kind: 'provider' }) }}><Settings2 className="h-4 w-4" />识别服务设置</button>}{view !== 'recognition' && <button className={primary} disabled={!editable} onClick={() => open({ kind: view === 'suggestions' ? 'suggestion' : 'job' })}><FilePlus2 className="h-4 w-4" />{view === 'suggestions' ? '登记建议' : '新建任务'}</button>}</div></header>
    <div className="flex min-w-0 flex-wrap items-end gap-3 py-3"><Field label={view === 'suggestions' ? '建议号、摘要或科目' : '任务、来源或文件'} className="flex-1"><input aria-label="搜索AI记录" className={field} value={query} onChange={event => { setQuery(event.target.value); setPage(1) }} /></Field><Field label="处理状态" className="w-36"><select className={field} value={status} onChange={event => { setStatus(event.target.value); setPage(1) }}><option value="all">全部状态</option>{[...new Set(scoped.map(job => job.status))].map(value => <option key={value as string} value={value as string}>{automationJobStatusLabel(value)}</option>)}</select></Field><Field label="失败分类" className="w-36"><select aria-label="失败分类" className={field} value={failureCategory} onChange={event => { setFailureCategory(event.target.value); setPage(1) }}><option value="all">全部分类</option>{automationJobFailureCategories.map(value => <option key={value} value={value}>{automationJobFailureCategoryLabel(value)}</option>)}</select></Field><span className={'pb-2 text-xs ' + muted}>{collection.ready ? filtered.length + ' 条' : '—'}</span></div>
    {view === 'queue' && <AgentApprovalPanel key={key} companyId={companyId} companyName={company?.name} period={period} />}
    {notice && <p role="status" className="mb-3 break-words text-xs">{notice}</p>}{collection.error && <p role="alert" className="py-4 text-sm text-red-700 dark:text-red-300">{collection.error}</p>}
    {view === 'suggestions' && batch.selected.length > 0 && <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
      <button type="button" className={button} disabled={!editable} onClick={() => void generateBatchDrafts()}><FilePlus2 aria-hidden="true" className="h-4 w-4" />批量生成凭证草稿（{batch.selected.length}）</button>
      <button type="button" className={button} disabled={busy} onClick={batch.clear}>清除选择</button>
    </div>}
    {!current ? <p className="py-8 text-sm">请选择账套和账期。</p> : collection.loading ? <p role="status" className="py-8 text-sm">读取AI来源记录…</p> : collection.ready && <><AiRegister view={view} jobs={paged.rows} actions={actions} accountName={accountName} selection={view === 'suggestions' ? batch : undefined} /><OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={value => { setPageSize(value); setPage(1) }} /></>}
    {viewing && !popup && <DetailDrawer title={isSuggestion(viewing) ? '凭证建议复核单' : isRecognition(viewing) ? '识别结果复核单' : '任务来源记录'} subtitle={`${company?.name || '未选择账套'} · ${period || '未选择账期'}`} onClose={() => { if (!busy) setViewing(null) }} busy={busy || Boolean(originalPreview)} widthClass="max-w-3xl" footer={<>
      {isSuggestion(viewing) && viewing.status === 'confirmed' && !viewing.generatedVoucherId && <button className={primary} disabled={!editable} onClick={() => void applySuggestion(viewing)}>带入凭证草稿</button>}{isSuggestion(viewing) && viewing.status === 'waiting_confirmation' && <button className={primary} disabled={!editable} onClick={() => open({ kind: 'review', job: viewing, decision: 'confirmed' })}><Check className="h-4 w-4" />确认建议</button>}{isRecognition(viewing) && viewing.status === 'pending_review' && <><button className={button} disabled={!editable || !runs.ready || !runs.rows.length} onClick={() => open({ kind: 'review', job: viewing, decision: 'failed' })}><X className="h-4 w-4" />需重查</button><button className={primary} disabled={!editable || !runs.ready || !runs.rows.length} onClick={() => open({ kind: 'review', job: viewing, decision: 'completed' })}><Check className="h-4 w-4" />人工复核通过</button></>}
    </>}><div className="space-y-4 p-4">
      <section aria-label="执行摘要与失败说明"><h2 className="text-sm font-semibold">执行摘要与失败说明</h2><p className="mt-2 break-words text-xs">{automationJobTypeLabel(viewing.jobType)} · {automationJobStatusLabel(viewing.status)}</p><p className="mt-2 whitespace-pre-wrap break-words text-xs">{viewing.resultSummary || '尚未返回执行摘要'}</p>{viewing.failureCategory && <div className="mt-2 flex flex-wrap items-center gap-2"><FailureCategory value={viewing.failureCategory} /><p className={'text-xs ' + muted}>{failureExplanation(viewing.failureCategory)}</p><button className={button} onClick={() => failureAction(viewing)}>{automationJobFailureNextStep(viewing.failureCategory)}</button></div>}</section>
      <section aria-label="展开层" className={'border-t pt-4 ' + border}><h2 className="mb-3 text-sm font-semibold">展开层 · 步骤输入与来源</h2><JobDefinition job={viewing} accounts={accounts} compact /><details className="mt-3 text-xs"><summary className="cursor-pointer">全部原始字段</summary><div className="mt-3"><JobDefinition job={viewing} accounts={accounts} /></div></details></section>
      <section aria-label="证据层" className={'border-t pt-4 ' + border}><h2 className="text-sm font-semibold">证据层 · 执行记录与归档原件</h2><div className="mt-2 space-y-2">{originals.loading ? <p role="status" className={'text-xs ' + muted}>核对当前账套归档原件…</p> : originals.error ? <Failure value={originals.error} /> : originals.rows.length ? originals.rows.map(row => <button key={row.record.id} className={button} onClick={() => setOriginalPreview(row)}>查看原件预览 · {row.record.file_name}</button>) : <p className={'text-xs ' + muted}>未关联当前账套已归档原件，不能从路径或文件名重造原件。</p>}</div>{isRecognition(viewing) ? <RunDocument loading={runs.loading} error={runs.error} rows={runs.rows} /> : <p className={'mt-3 text-xs ' + muted}>此任务没有识别服务执行记录；来源说明不作为识别证据。</p>}</section>
      {error && <Failure value={error} />}
    </div></DetailDrawer>}
    {originalPreview && <AttachmentOriginalPreview row={originalPreview} onClose={() => setOriginalPreview(null)} />}
    {popup && <DocumentDialog title={({ job: '新建AI任务', suggestion: '登记凭证建议', provider: '识别服务设置', run: '确认外发识别资料', review: '确认人工复核', rules: 'AI规则与日志' })[popup.kind]} busy={busy} onClose={close} width="max-w-3xl">{popup.kind === 'rules' ? <div className="p-4 text-xs"><p className={'leading-6 ' + muted}>识别仅在桌面端、用户逐次确认后发送所选文件。凭据不写入数据库，只引用桌面环境变量。来源说明不是识别结果，建议不会自动生成或入账凭证。</p><p className="mt-3"><Link className="text-[#145369] underline dark:text-[#67c6df]" to="/ai/rules">AI规则定义</Link></p><h2 className="mt-4 text-sm font-semibold">最近操作记录</h2>{logs.loading ? <p role="status" className="py-4">读取日志…</p> : logs.error ? <Failure value={logs.error} /> : <ol className="mt-3">{logs.rows.map(row => <li key={row.id} className={'border-b py-3 ' + border}><p className="break-words">{row.action} · {row.operator} · {row.created_at}</p><details className="mt-2"><summary className="cursor-pointer">原操作内容</summary><pre className="mt-2 whitespace-pre-wrap break-words font-mono [overflow-wrap:anywhere]">{row.detail}</pre></details></li>)}</ol>}<p className={'mt-3 ' + muted}>日志接口最近200条；浏览器预览没有原生认证审计。</p></div> : <form onSubmit={event => void save(event)} className="min-w-0 p-4"><fieldset disabled={busy} className="min-w-0">
      {popup.kind === 'job' || popup.kind === 'suggestion' ? <div className="grid min-w-0 gap-3 sm:grid-cols-2">{popup.kind === 'job' && <Field label="任务类型"><select className={field} value={draft.jobType} onChange={event => setDraft(row => ({ ...row, jobType: event.target.value }))}>{['invoice_recognition', 'document_ocr', 'classification'].map(type => <option key={type} value={type}>{automationJobTypeLabel(type)}</option>)}</select></Field>}<Field label="来源模块"><input required className={field} value={draft.sourceModule} onChange={event => setDraft(row => ({ ...row, sourceModule: event.target.value }))} /></Field><Field label="原始来源标识"><input className={field} value={draft.sourceId} onChange={event => setDraft(row => ({ ...row, sourceId: event.target.value }))} /></Field><Field label="来源文件"><div className="flex items-end gap-2"><input className={field} value={draft.sourceFile} onChange={event => setDraft(row => ({ ...row, sourceFile: event.target.value }))} /><button className={icon + ' min-h-9'} type="button" title="选择来源文件" aria-label="选择来源文件" onClick={() => void pickFile()}><Upload className="h-4 w-4" /></button></div></Field><Field label="风险级别"><select className={field} value={draft.riskLevel} onChange={event => setDraft(row => ({ ...row, riskLevel: event.target.value }))}>{['normal', 'medium', 'high', 'blocked'].map(value => <option key={value} value={value}>{automationJobRiskLabel(value)}</option>)}</select></Field>{popup.kind === 'suggestion' && <><Field label="借方科目"><VoucherAccountCombobox compact label="建议借方科目" value={draft.debitAccountCode} options={subjects} onChange={code => setDraft(row => ({ ...row, debitAccountCode: code }))} /></Field><Field label="贷方科目"><VoucherAccountCombobox compact label="建议贷方科目" value={draft.creditAccountCode} options={subjects} onChange={code => setDraft(row => ({ ...row, creditAccountCode: code }))} /></Field><Field label="建议金额"><input required inputMode="decimal" className={field} value={draft.suggestionAmount} onChange={event => setDraft(row => ({ ...row, suggestionAmount: event.target.value }))} /></Field></>}<Field label={popup.kind === 'suggestion' ? '建议摘要' : '来源说明'} className="sm:col-span-2"><textarea className={field + ' min-h-20 py-2'} value={draft.summary} onChange={event => setDraft(row => ({ ...row, summary: event.target.value }))} /></Field></div>
      : popup.kind === 'provider' ? <><Field label="当前配置"><select className={field} value={providerOriginal?.id || ''} onChange={event => providerEdit(providers.find(row => row.id === event.target.value) || null)}><option value="">新增服务</option>{providers.map(row => <option key={row.id} value={row.id}>{row.providerName} · {row.isEnabled ? '启用' : '停用'}</option>)}</select></Field><button type="button" className={icon + ' my-3'} title="新增服务" aria-label="新增识别服务" onClick={() => providerEdit(null)}><Plus className="h-4 w-4" /></button><div className="grid min-w-0 gap-3 sm:grid-cols-2">{[['providerName', '服务名称'], ['endpoint', 'HTTPS接口'], ['model', '模型'], ['credentialEnv', '凭据环境变量名'], ['timeoutSeconds', '超时秒数'], ['maxFileBytes', '文件上限（字节）']].map(([name, label]) => <Field key={name} label={label}><input required type={name === 'endpoint' ? 'url' : 'text'} className={field} value={providerDraft[name]} onChange={event => setProviderDraft(row => ({ ...row, [name]: event.target.value }))} /></Field>)}<label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={providerDraft.isEnabled} onChange={event => setProviderDraft(row => ({ ...row, isEnabled: event.target.checked }))} />启用服务</label></div></>
      : popup.kind === 'run' ? <><JobDefinition job={popup.job} accounts={accounts} /><Field label="外发服务"><select required className={field} value={chosenProvider} onChange={event => setChosenProvider(event.target.value)}><option value="">明确选择接收服务</option>{providers.filter(row => row.isEnabled).map(row => <option key={row.id} value={row.id}>{row.providerName} · {row.model} · {row.endpoint}</option>)}</select></Field><p className={'mt-3 break-words text-xs leading-6 ' + muted}>本次会将上方原文件内容发送至所选服务，返回后仍须人工复核；不会自动生成或入账凭证。</p></>
      : <><JobDefinition job={popup.job} accounts={accounts} />{popup.decision === 'failed' && <Field label="失败分类"><select aria-label="失败分类" className={field} value={reviewCategory} onChange={event => setReviewCategory(event.target.value)}><option value="">未指定（保留已有分类）</option>{automationJobFailureCategories.map(value => <option key={value} value={value}>{automationJobFailureCategoryLabel(value)}</option>)}</select></Field>}<p className={'mt-4 text-xs leading-6 ' + muted}>本次仅保存{popup.decision === 'confirmed' ? '建议确认' : popup.decision === 'completed' ? '识别结果人工复核' : '需重新检查来源'}结论，不自动写入业务单据或账簿。</p></>}
      {['provider', 'run', 'review'].includes(popup.kind) && <label className="mt-4 flex items-start gap-2 text-xs leading-6"><input type="checkbox" className="mt-1 shrink-0" checked={ack} onChange={event => setAck(event.target.checked)} />{popup.kind === 'run' ? '已核对本次文件、接收服务，并同意本次外发' : '已核对原始内容和本次变更'}</label>}</fieldset>{error && <Failure value={error} />}<footer className={'mt-4 flex justify-end gap-2 border-t pt-3 ' + border}><button className={button} type="button" disabled={busy} onClick={close}>取消</button><button className={primary} type="submit" disabled={(popup.kind === 'provider' ? !ready : !editable) || ['provider', 'run', 'review'].includes(popup.kind) && !ack || popup.kind === 'run' && (!chosenProvider || !isTauri)}>{busy ? '处理中…' : popup.kind === 'run' ? '确认外发并识别' : popup.kind === 'review' ? '保存复核结论' : '保存'}</button></footer></form>}</DocumentDialog>}
  </div>
}

function AiRegister({ view, jobs, actions, accountName, selection }: { view: View; jobs: AutomationJob[]; actions: (job: AutomationJob) => ReactNode; accountName: (code: string | null) => string; selection?: LedgerSelection<AutomationJob> }) {
  const headings = view === 'queue' ? ['任务类型 / 编号', '来源资料', '执行状态', '风险', '登记 / 更新', '操作'] : view === 'recognition' ? ['文件 / 任务', '原识别置信度', '当前复核状态', '原结果摘要', '操作'] : ['建议号 / 来源', '借贷科目', '建议金额', '人工确认 / 凭证', '操作']
  const values = (job: AutomationJob): ReactNode[] => view === 'queue' ? [<><strong>{automationJobTypeLabel(job.jobType)}</strong><p className={'mt-1 break-all ' + muted}>{job.id}</p></>, <>{job.sourceModule}<p className={'mt-1 ' + muted}>{job.sourceFile ? fileName(job.sourceFile) : job.sourceId || '未登记文件或标识'}</p></>, automationJobStatusLabel(job.status), automationJobRiskLabel(job.riskLevel), <>{job.createdBy || '登记人未知'}<p className={'mt-1 ' + muted}>{job.updatedAt || '时间未记录'}</p></>, actions(job)] : view === 'recognition' ? [<><strong>{fileName(job.sourceFile)}</strong><p className={'mt-1 break-all ' + muted}>{automationJobTypeLabel(job.jobType)} · {job.id}</p></>, automationJobConfidenceLabel(job), <>{automationJobStatusLabel(job.status)}<p className={'mt-1 ' + muted}>{job.reviewer || '未人工复核'} · {automationJobRiskLabel(job.riskLevel)}</p></>, job.resultSummary || '未返回识别摘要', actions(job)] : [<><strong>{job.suggestionNo || job.id}</strong><p className={'mt-1 ' + muted}>{job.sourceModule} · {job.resultSummary || '未登记摘要'}</p></>, <><p>借 · {job.debitSubject || '未登记'} · {accountName(job.debitSubject)}</p><p className="mt-1">贷 · {job.creditSubject || '未登记'} · {accountName(job.creditSubject)}</p></>, <span className={'font-mono ' + (job.suggestionAmount < 0 ? 'text-red-700 dark:text-red-300' : '')}>{money(job.suggestionAmount)}</span>, <>{automationJobStatusLabel(job.status)}<p className={'mt-1 ' + muted}>{job.generatedVoucherNumber || job.reviewer || '尚未确认'}</p></>, actions(job)]
  return <><table aria-label={titles[view] + '台账'} className={'hidden w-full table-fixed border-y text-left text-xs xl:table ' + border}><colgroup>{selection && <col className="w-8" />}{(view === 'queue' ? ['20%', '26%', '12%', '8%', '22%', '12%'] : ['25%', '26%', '14%', '23%', '12%']).map((width, index) => <col key={index} style={{ width }} />)}</colgroup><thead className="bg-slate-50/90 text-slate-600 dark:bg-[#18202a] dark:text-slate-300"><tr>{selection && <th scope="col" className={cell}>{selection.header}</th>}{headings.map(heading => <th key={heading} className={cell + ' font-medium'}>{heading}</th>)}</tr></thead><tbody>{jobs.map(job => <tr key={job.id} className="hover:bg-slate-50/70 dark:hover:bg-[#1d2633]">{selection && <td className={cell}>{selection.cell(job)}</td>}{values(job).map((value, index) => <td key={index} className={cell}>{value}</td>)}</tr>)}</tbody></table><div className={'border-y xl:hidden ' + border}>{jobs.map(job => <article key={job.id} className={'border-b py-3 text-xs last:border-0 ' + border}><div className="flex min-w-0 items-start justify-between gap-2"><h2 className="min-w-0 break-words text-sm font-semibold [overflow-wrap:anywhere]">{selection && <span className="mr-2 inline-block">{selection.cell(job)}</span>}{view === 'suggestions' ? job.suggestionNo || job.id : view === 'recognition' ? fileName(job.sourceFile) : automationJobTypeLabel(job.jobType)}</h2>{actions(job)}</div><dl className="mt-3 grid min-w-0 grid-cols-2 gap-3">{headings.slice(0,-1).map((heading,index)=><Info key={heading} label={heading} value={values(job)[index]} />)}</dl></article>)}</div>{!jobs.length && <p className={'py-8 text-sm ' + muted}>当前筛选没有记录。</p>}</>
}
function JobDefinition({ job, accounts, compact = false }: { job: AutomationJob; accounts: any[]; compact?: boolean }) {
  return <div className="min-w-0"><dl className="grid min-w-0 gap-3 text-xs sm:grid-cols-2">{[['任务ID', job.id], ['原始类型', job.jobType], ['所属期', job.period || '未登记'], ['来源模块', job.sourceModule], ['来源标识', job.sourceId || '未登记'], ['原文件路径', job.sourceFile || '未登记'], ['原状态', job.status], ['原风险', job.riskLevel], ['原置信度', job.confidence === null ? '未提供' : String(job.confidence)], ['建议号', job.suggestionNo || '未登记'], ['复核人', job.reviewer || '未人工复核'], ['登记人', job.createdBy || '未记录'], ['登记时间', job.createdAt || '未记录'], ['失败分类', job.failureCategory ? automationJobFailureCategoryLabel(job.failureCategory) : '未分类'], ['更新时间', job.updatedAt || '未记录'], ['凭证ID', job.generatedVoucherId || '未关联'], ['凭证号', job.generatedVoucherNumber || '未关联']].filter(([label]) => !compact || ['来源模块', '来源标识', '原文件路径', '原风险', '原置信度', '复核人'].includes(String(label))).map(([label, value]) => <Info key={label} label={label} value={value} />)}</dl><p className="mt-4 whitespace-pre-wrap break-words text-sm">{job.resultSummary || '没有原始说明'}</p>{isSuggestion(job) && job.suggestionAmount !== null && <div className="mt-4"><div className="hidden md:block"><VoucherSheetTable debit={job.suggestionAmount ?? 0} credit={job.suggestionAmount ?? 0} actions={false}>{['debit', 'credit'].map((direction, index) => { const code = direction === 'debit' ? job.debitSubject : job.creditSubject; return <tr key={direction} className={'h-14 border-b align-top ' + border}><td className="p-2">{index + 1}</td><td className="break-words p-2">{job.resultSummary || ''}</td><td className="break-words p-2">{code || '未登记'} · {accounts.find(row => row.code === code)?.name || '当前科目不可用'}</td><td className="border-x border-slate-300 dark:border-[#344254]">{direction === 'debit' && job.suggestionAmount !== null && <VoucherReadOnlyAmount value={job.suggestionAmount} />}</td><td>{direction === 'credit' && job.suggestionAmount !== null && <VoucherReadOnlyAmount value={job.suggestionAmount} />}</td></tr> })}</VoucherSheetTable></div><dl className="space-y-3 text-xs md:hidden"><Info label="借方科目" value={job.debitSubject || '未登记'} /><Info label="贷方科目" value={job.creditSubject || '未登记'} /><Info label="建议金额" value={money(job.suggestionAmount)} /></dl></div>}</div>
}
function RunDocument({ loading, error, rows }: { loading: boolean; error: string | null; rows: Run[] }) {
  return <section className={'mt-4 border-t pt-4 ' + border}><h2 className="text-sm font-semibold">原识别执行与字段</h2>{loading ? <p role="status" className="py-4 text-xs">读取执行记录…</p> : error ? <Failure value={error} /> : rows.length ? rows.map((run, index) => <details key={run.id} open={index === 0} className={'border-b py-3 text-xs ' + border}><summary className="cursor-pointer break-words">{run.provider_name} · {run.model} · {run.status} · {run.started_at || '时间未记录'}</summary><dl className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">{[['来源文件', run.source_file_name], ['来源校验值', run.source_checksum], ['原执行人', run.executed_by], ['响应校验值', run.response_checksum || '未返回'], ['错误', run.error_message || '无'], ['HTTP状态', run.http_status ?? '未记录']].map(([label, value]) => <Info key={label} label={label} value={value} />)}</dl><p className="mt-3 break-words">{run.document.summary || '未返回可复核内容'}</p><dl className="mt-3 divide-y divide-slate-200 dark:divide-[#26303d]">{run.document.fields.map(([name, value]) => <div key={name} className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3 py-2"><dt className="break-words [overflow-wrap:anywhere]">{name}</dt><dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{value}</dd></div>)}</dl><details className="mt-3"><summary className="cursor-pointer">原始响应载荷</summary><pre className="mt-2 whitespace-pre-wrap break-words font-mono [overflow-wrap:anywhere]">{run.response_payload || '未保存原始响应载荷'}</pre></details></details>) : <p className={'py-4 text-xs ' + muted}>当前任务没有实际执行记录，不能以来源说明代替识别字段。</p>}</section>
}
function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) { return <label className={'block min-w-0 text-xs ' + className}>{label}{children}</label> }
function failureExplanation(value: string) {
  return ({ recognition_failed: '请核查原件及服务返回；重新识别仍须逐次确认外发。', match_ambiguous: '匹配存在歧义，请人工核对业务对象与科目。', voucher_number_conflict: '凭证号存在冲突，请到凭证台账核查编号，不自动改号。' })[value] || '请核查任务来源。'
}
function FailureCategory({ value }: { value: string }) {
  const tone = value === 'recognition_failed' ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300' : value === 'match_ambiguous' ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300' : 'border-[#b7d5df] bg-[#e9f3f6] text-[#145369] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]'
  return <span className={'inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] ' + tone}>{automationJobFailureCategoryLabel(value)}</span>
}
function Info({ label, value }: { label: string; value: ReactNode }) { return <div className="min-w-0"><dt className={muted}>{label}</dt><dd className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{value}</dd></div> }
function Failure({ value }: { value: string }) { return <p role="alert" className="mt-4 break-words text-sm text-red-700 dark:text-red-300">{value}</p> }
