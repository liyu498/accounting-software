import { approvalsApi, automationApi, bankTransactionApi, invoiceApi, type AutomationJob, type BankTransaction, type Invoice, type InvoiceLine } from './api'
import { validateAiJobs } from './aiOperationsWorkflow.js'
import { buildAiVoucherSuggestionPrefill } from './aiVoucherSuggestionWorkflow.js'
import { selectableAccountSubjects, validateAccountSubjects, validateCompanyAccounts } from './companyAccountMapping.js'
import { validateBankCollection, validateInvoiceCollection, validateInvoiceLines } from './financialSourceValidation.js'
import { bindRequiredRuleAuxiliary, planRuleVoucher, prepareExecutionRules } from './matchingRuleExecutionWorkflow.js'
import { readMatchingPreview, readMatchingRuleData } from './matchingRuleWorkflow.js'
import { RULE_MATCH_JOB, ruleSuggestionFingerprint, ruleSuggestionKind } from './ruleBatchEvidence.js'
import { invoke, isTauri } from './tauri'
import type { AccountAuxiliarySetup, AuxiliaryItem } from '../stores/auxiliaryStore'
import type { AccountCode } from '../stores/accountStore'
import { useAuthStore } from '../stores/authStore'
import { companyAccountApi } from '../stores/companyAccountStore'
import { useCompanyStore } from '../stores/companyStore'
import { usePeriodStore } from '../stores/periodStore'

export type RuleBatchMode = 'output_invoice' | 'input_invoice' | 'bank_transaction'
export type RuleSource = Invoice | BankTransaction
export type RulePlan = ReturnType<typeof planRuleVoucher>
export type RuleScope = { companyId: string; periodId: string; period: string; endDate: string }
export type VoucherWord = { id: string; company_id: string; word_code: string; word_name: string; is_enabled: number }
type Entry = {
  account_code: string; account_name: string; direction: 'debit' | 'credit'; amount: number; summary: string
  doc_number?: string; auxiliary_items?: { auxiliary_category_id: string; auxiliary_item_id: string }[]
}
type DraftReceipt = { id: string; company_id: string; period_id: string; voucher_number: string; status: string }
export const failureMessage = (error: unknown) => error instanceof Error ? error.message : String(error)
const moduleNames: Record<RuleBatchMode, string> = { output_invoice: '销项发票', input_invoice: '进项发票', bank_transaction: '银行流水' }
export const ruleSuggestionSource = (mode: RuleBatchMode) => '规则制证 · ' + moduleNames[mode]
export const ruleSuggestionOrigin = (job: AutomationJob) => ruleSuggestionKind(job.suggestionNo)
  ? (Object.keys(moduleNames) as RuleBatchMode[]).find(mode => ruleSuggestionSource(mode) === job.sourceModule)
  : undefined

export function validateRuleSuggestionOrigin(job: AutomationJob, mode: RuleBatchMode, source: RuleSource) {
  if (!source || source.voucherId || job.sourceId !== source.id || source.companyId !== job.companyId) {
    throw Error('原业务单据不存在或已关联凭证，不能重复制证')
  }
  const bank = mode === 'bank_transaction'
  const value = bank ? (source as BankTransaction).incomeAmount || (source as BankTransaction).expenseAmount : (source as Invoice).totalAmount
  if (value <= 0 || Math.round(value * 100) !== Math.round(job.suggestionAmount * 100)
    || (bank ? source.status === '已生成凭证' : source.status !== 'verified')) {
    throw Error('原业务单据金额或状态已变化，请重新核对')
  }
}

export function batchScopeGuard(scope: RuleScope, isCurrent: () => boolean) {
  const actor = useAuthStore.getState().user?.id
  const href = window.location.href
  return () => isCurrent() && useAuthStore.getState().user?.id === actor
    && window.location.href === href && useCompanyStore.getState().selectedCompanyId === scope.companyId
    && usePeriodStore.getState().currentPeriodId === scope.periodId
    && usePeriodStore.getState().periods.some(row => row.id === scope.periodId && row.company_id === scope.companyId
      && row.status === 'open' && row.end_date === scope.endDate)
}

function unwrap<T>(response: { success: boolean; data?: T; error?: string }, fallback: string): T {
  if (!response.success || response.data == null) throw Error(response.error || fallback)
  return response.data
}

export async function readRulePolicy(companyId: string) {
  return unwrap(await approvalsApi.getL1AutoAllowPolicies(companyId), 'L1 策略读取失败')
    .find(row => row.actionCode === 'suggest_voucher_draft')!.enabled
}

export async function readBatchWords(companyId: string) {
  const rows = await invoke<VoucherWord[]>('get_voucher_words', { companyId })
  if (!Array.isArray(rows) || new Set(rows.map(row => row?.id)).size !== rows.length ||
    rows.some(row => !row?.id || row.company_id !== companyId || !row.word_name || ![0, 1].includes(row.is_enabled))) throw Error('凭证字归属或状态无效')
  return rows.filter(row => row.is_enabled === 1)
}
export const defaultBatchWord = (rows: VoucherWord[]) => (rows.find(row => row.word_code === '记' || row.word_name === '记') || rows[0])?.id || ''

async function inChunks<T, R>(rows: T[], action: (row: T) => Promise<R>) {
  const values: R[] = []
  for (let i = 0; i < rows.length; i += 8) values.push(...await Promise.all(rows.slice(i, i + 8).map(action)))
  return values
}

export async function readRuleAuxiliary(scope: RuleScope, codes: string[], active: () => boolean) {
  const args = { companyId: scope.companyId }
  const [items, setups] = await Promise.all([
    invoke<AuxiliaryItem[]>('get_all_auxiliary_items', args),
    inChunks([...new Set(codes)].sort(), async accountCode => {
      if (!active()) throw Error('操作范围已变化')
      const row = await invoke<AccountAuxiliarySetup | null>('get_account_auxiliary_setup', { ...args, accountCode })
      if (!row && !isTauri) return [accountCode, null] as const
      if (!row || row.account_code !== accountCode || !Array.isArray(row.categories)
        || new Set(row.categories.map(item => item.category_id)).size !== row.categories.length
        || row.categories.some(item => !item.category_id || !item.category_name || ![0, 1].includes(item.is_required))) {
        throw Error(`科目 ${accountCode} 辅助核算设置无效`)
      }
      return [accountCode, row] as const
    }),
  ])
  if (!Array.isArray(items) || new Set(items.map(item => item?.id)).size !== items.length
    || items.some(item => !item?.id || item.company_id !== scope.companyId || !item.category_id || ![0, 1].includes(item.is_enabled))) throw Error('辅助核算档案归属或内容无效')
  return { setups: Object.fromEntries(setups), auxiliaryItems: items }
}

export async function readRuleSources(mode: RuleBatchMode, scope: RuleScope) {
  const { companyId, periodId, period } = scope
  if (mode === 'bank_transaction') return validateBankCollection(unwrap(await bankTransactionApi.getBankTransactions({ companyId, period }), '读取银行流水失败'), { companyId, period }) as BankTransaction[]
  const type = mode === 'output_invoice' ? 'output' : 'input'
  return validateInvoiceCollection(unwrap(await invoiceApi.getAll(companyId, type, periodId), '读取发票失败'), { companyId, periodId, type }) as Invoice[]
}

export async function readRuleBatch(mode: RuleBatchMode, scope: RuleScope, sources: RuleSource[], active: () => boolean) {
  const { companyId } = scope
  const bank = mode === 'bank_transaction'
  const [primary, fallback, words, policy, companyAccounts, lines] = await Promise.all([
    readMatchingRuleData({ companyId, ruleScope: bank ? 'bill' : 'invoice' }, invoke, { preview: !isTauri, storage: localStorage }),
    isTauri ? invoke('get_matching_rules', { companyId, ruleScope: 'ai_training' })
      : readMatchingPreview(localStorage).filter(row => row.company_id === companyId && row.rule_scope === 'ai_training'),
    readBatchWords(companyId),
    readRulePolicy(companyId).then(enabled => ({ enabled, error: '' })).catch(error => ({ enabled: null, error: failureMessage(error) })),
    bank ? companyAccountApi.getAll(companyId).then(rows => validateCompanyAccounts(rows, companyId)) : [],
    bank ? [] : inChunks(sources as Invoice[], async row => {
      if (!active()) throw Error('操作范围已变化')
      try {
        const lines: InvoiceLine[] = validateInvoiceLines(unwrap(await invoiceApi.getLines(row.id, companyId), '读取发票明细失败'), row)
        return [row.id, { lines, error: '' }] as const
      } catch (error) {
        return [row.id, { lines: [], error: failureMessage(error) }] as const
      }
    }),
  ])
  const groups = prepareExecutionRules([...primary.rules, ...(fallback as any[])], companyId, mode)
  return { rules: groups, accounts: primary.references.accounts as AccountCode[], voucherTemplates: primary.references.voucherTemplates,
    companyAccounts, words, policy, lines: Object.fromEntries(lines), setups: {}, auxiliaryItems: [] as AuxiliaryItem[] }
}
export type RuleBatchData = Awaited<ReturnType<typeof readRuleBatch>>

export async function createBatchDraft(scope: RuleScope, word: string, draft: {
  voucherDate: string; summary: string; reference: string; entries: Entry[]; aiId?: string; bankId?: string
}) {
  // The existing native command allocates the number and writes only 'draft'.
  const saved = await invoke<DraftReceipt>('create_voucher', { input: {
    company_id: scope.companyId, period_id: scope.periodId, voucher_word_id: word, voucher_date: draft.voucherDate,
    summary: draft.summary, reference_number: draft.reference, entries: draft.entries, attachment_count: 0,
    status: 'draft', ai_suggestion_id: draft.aiId, bank_transaction_id: draft.bankId,
  } })
  if (saved?.status !== 'draft' || saved.company_id !== scope.companyId || saved.period_id !== scope.periodId || !saved.id || !saved.voucher_number) {
    throw Error('凭证回执异常，请先核对台账，不要重复生成')
  }
  return saved
}

export const eligibleAiBatchJob = (row: AutomationJob, scope: RuleScope) => row.jobType === 'voucher_suggestion'
  && row.companyId === scope.companyId && row.period === scope.period && row.status === 'confirmed'
  && !row.generatedVoucherId && !row.generatedVoucherNumber && ['normal', 'low', 'medium'].includes(row.riskLevel)

export function buildBatchAiEntries(job: AutomationJob, scope: RuleScope, accounts: AccountCode[], auxiliary: Awaited<ReturnType<typeof readRuleAuxiliary>>) {
  if (!eligibleAiBatchJob(job, scope)) throw Error('建议已变化、尚未确认、已关联或不属于当前账期')
  const prefill = buildAiVoucherSuggestionPrefill({ job, accounts: selectableAccountSubjects(accounts, scope.companyId), companyId: scope.companyId, periodLabel: scope.period })
  const entries: Entry[] = prefill.entries.map(row => ({
    account_code: row.accountCode, account_name: row.accountName, direction: row.direction,
    amount: Number(row.amount), summary: row.summary, doc_number: row.docNumber,
  }))
  // Manual AI suggestions do not contain a structured counterparty; do not guess from free text.
  return { prefill, entries: bindRequiredRuleAuxiliary(entries, [], auxiliary.setups, auxiliary.auxiliaryItems, scope.companyId) as Entry[] }
}

export function rulePlanSupportsSuggestion(plan: RulePlan) {
  return plan.status === 'ambiguous' || plan.status === 'ready' && plan.entries.length === 2
    && !plan.entries.some(line => line.auxiliary_items?.length)
}

export async function readRuleSuggestionJobs(scope: RuleScope) {
  return validateAiJobs(unwrap(await automationApi.getAutomationJobs({ companyId: scope.companyId, period: scope.period }), '读取既有建议失败'), scope) as AutomationJob[]
}

export async function pushRuleSuggestion(scope: RuleScope, mode: RuleBatchMode, plan: RulePlan, enabled: boolean, active: () => boolean) {
  if (!active() || !rulePlanSupportsSuggestion(plan)) throw Error('已失去当前操作范围或该记录不能推送')
  const sourceModule = ruleSuggestionSource(mode)
  const failed = plan.status === 'ambiguous'
  const number = failed ? undefined : `RULE-${enabled ? 'AUTO' : 'REVIEW'}-${crypto.randomUUID()}`
  const job = unwrap(await automationApi.createAutomationJob({
    companyId: scope.companyId, period: scope.period, sourceModule, sourceId: plan.id,
    jobType: failed ? RULE_MATCH_JOB : 'voucher_suggestion',
    status: failed ? 'queued' : 'waiting_confirmation',
    resultSummary: failed ? `${plan.ref} · ${plan.message}` : plan.summary,
    failureCategory: failed ? 'match_ambiguous' : undefined,
    suggestionNo: number, debitSubject: plan.entries.find(row => row.direction === 'debit')?.account_code,
    creditSubject: plan.entries.find(row => row.direction === 'credit')?.account_code,
    suggestionAmount: failed ? undefined : plan.amount,
  }), '登记建议失败')
  validateAiJobs([job], scope)
  if (!active() || job.sourceId !== plan.id || job.sourceModule !== sourceModule || job.status !== (failed ? 'queued' : 'waiting_confirmation')
    || job.jobType !== (failed ? RULE_MATCH_JOB : 'voucher_suggestion') || !failed && job.suggestionNo !== number) {
    throw Error('任务已登记但回执或范围已变化，请在 AI 任务队列核对')
  }
  if (failed || enabled) {
    const status = failed ? 'failed' : 'confirmed'
    const updated = await automationApi.updateAutomationJobStatus({
      id: job.id, companyId: scope.companyId, status, expectedJob: job,
      failureCategory: failed ? 'match_ambiguous' : undefined, isCurrent: active,
    })
    if (!updated.success || updated.data?.id !== job.id || updated.data?.status !== status) {
      throw Error(`任务 ${job.id} 已登记，状态更新未确认：${updated.error || '回执异常'}`)
    }
  } else {
    const snapshotFingerprint = await ruleSuggestionFingerprint(job)
    if (!active()) throw Error(`建议 ${job.id} 已登记，作用域已变化，未提交审批`)
    const approval = await approvalsApi.createRecord({
      companyId: scope.companyId, period: scope.period, periodId: scope.periodId, actionCode: 'suggest_voucher_draft',
      targetIds: [job.id], summary: { keyword: [...plan.fields.keyword].slice(0, 200).join(''), title: '凭证建议 · ' + plan.ref.slice(0, 100), count: 1 },
      evidenceRefs: [{ sourceId: plan.id, suggestionId: job.id }], snapshotFingerprint,
    })
    if (!approval.success) throw Error(`建议 ${job.id} 已登记，但待审批未确认：${approval.error || '请核对审批记录'}`)
  }
}

export async function writeRuleBatchAudit(scope: RuleScope, action: string, success: number, failures: string[]) {
  const result = await automationApi.writeOperationAuditLog({
    companyId: scope.companyId, moduleName: '批量制证', action, objectRef: scope.periodId,
    result: success && !failures.length ? 'success' : 'failed',
    detail: JSON.stringify({ period: scope.period, success, failed: failures.length, failures }),
  })
  if (!result.success) throw Error(result.error || '批次审计未保存')
}
