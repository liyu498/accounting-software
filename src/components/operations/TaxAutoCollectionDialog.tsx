import { ListChecks, RefreshCw } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { automationApi, type TaxDeclarationTask } from '../../lib/api/automation'
import { documentRecordApi, type DocumentRecord } from '../../lib/api/documents'
import { invoiceApi, type Invoice } from '../../lib/api/invoices'
import { payrollApi, socialSecurityApi, type PayrollRecord, type SocialSecurityRecord } from '../../lib/api/personnel'
import { previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { documentErrorMessage, validateDocumentCollection } from '../../lib/documentRecordWorkflow.js'
import { validateInvoiceCollection, validateScopedIds } from '../../lib/financialSourceValidation.js'
import { citRates, planTaxAutoCollection, surchargeRates, taxAutoCollectionTotals } from '../../lib/taxAutoCollectionWorkflow.js'
import { assertTaxSnapshotCurrent, canEditTaxTask, readTaxSnapshot, validateTaxTasks } from '../../lib/taxWorkflow.js'
import { invoke } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { readAllVoucherPages } from '../../lib/voucherListData.js'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore, type Company } from '../../stores/companyStore'
import type { AccountingPeriod, BalanceSheetResult, IncomeStatementResult, TrialBalanceResult } from '../../stores/periodStore'
import type { Voucher } from '../../stores/voucherStore'
import { confirmAction } from '../ui/ConfirmDialog'
import { DocumentDialog } from './DocumentDialog'
import { amountText, byId, cellClass, controlClass, primaryClass, responseData, secondaryClass, warningClass } from './autoMatchSession'

type Input = Parameters<typeof automationApi.upsertTaxDeclarationTask>[0]
type Props = { company: Company; period: AccountingPeriod; isCurrent: () => boolean; onClose: (notice?: string) => void }
type Row = {
  key: string; taxType: string; formName: string; source: string; riskCount: number; view: string;
  taxableAmount: number; deductionAmount: number; payableAmount: number; locked: boolean;
  original?: TaxDeclarationTask; input: Input | null;
}
const identity = (row: {taxType: string; formName: string}) => JSON.stringify([row.taxType.trim(), row.formName.trim()])

async function readSources(scope: { companyId: string; period: string }, periodId: string, active: () => boolean) {
  const [invoices, payroll, social, documents, trialBalance, balanceSheet, incomeStatement, vouchers, snapshot] = await Promise.all([
    invoiceApi.getAll(scope.companyId, undefined, periodId), payrollApi.getPayrollRecords(scope), socialSecurityApi.getSocialSecurityRecords(scope),
    documentRecordApi.getDocumentRecords(scope), invoke<TrialBalanceResult>('get_trial_balance', { periodId }),
    invoke<BalanceSheetResult>('get_balance_sheet', { periodId }), invoke<IncomeStatementResult>('get_income_statement', { periodId }),
    readAllVoucherPages({ company_id: scope.companyId, period_id: periodId },
      input => invoke<{ total: number; vouchers: Voucher[] }>('query_vouchers', { input }), active) as Promise<Voucher[]>,
    readTaxSnapshot(scope, automationApi),
  ] as const)
  const invoiceRows = responseData<Invoice[]>(invoices, '发票读取失败')
  validateScopedIds(invoiceRows, scope.companyId)
  if (invoiceRows.some(row => row.invoiceType !== 'input' && row.invoiceType !== 'output')) throw new Error('发票类型不明')
  for (const type of ['input', 'output']) validateInvoiceCollection(invoiceRows.filter(row => row.invoiceType === type), { companyId: scope.companyId, periodId, type })
  const scopedRows = <T extends { id: string; period: string; companyId: string }>(rows: T[]) => {
    validateScopedIds(rows, scope.companyId)
    if (rows.some(row => row.period !== scope.period)) throw new Error('工资或社保不属于当前账期')
    return byId(rows)
  }
  if (![trialBalance, balanceSheet, incomeStatement].every(report => Array.isArray(report?.items)) ||
    (balanceSheet.period_id && balanceSheet.period_id !== periodId) || (incomeStatement.period_id && incomeStatement.period_id !== periodId)) {
    throw new Error('报表取数不完整或不属于当前账期')
  }
  return {
    invoices: byId(invoiceRows), payrollRecords: scopedRows(responseData<PayrollRecord[]>(payroll, '工资表读取失败')),
    socialSecurityRecords: scopedRows(responseData<SocialSecurityRecord[]>(social, '社保表读取失败')),
    documentRecords: byId<DocumentRecord>(validateDocumentCollection(responseData<DocumentRecord[]>(documents, '单据台账读取失败'), scope)),
    trialBalance, balanceSheet, incomeStatement, vouchers: byId(vouchers),
    existingTasks: byId(snapshot.tasks as TaxDeclarationTask[]),
  }
}

export function TaxAutoCollectionDialog({ company, period, isCurrent, onClose }: Props) {
  const scope = { companyId: company.id, period: previewPeriodLabel(period)! }
  const session = useRef({ user: useAuthStore.getState().user?.id, url: window.location.href })
  const [options, setOptions] = useState({ surchargeRate: 0, surchargeHalfReduction: false, smallScaleExemptionEnabled: false, citEffectiveRate: 0 })
  const [excluded, setExcluded] = useState(new Set<string>())
  const [saving, setSaving] = useState(false)
  const [writeError, setWriteError] = useState('')
  const [needsRefresh, setNeedsRefresh] = useState(false)
  const writeLock = useRef(false)
  const sameActor = () => session.current.user && useAuthStore.getState().user?.id === session.current.user
  const validScope = () => {
    const state = useCompanyStore.getState()
    const current = state.companies.find(row => row.id === company.id)
    return Boolean(sameActor() && isCurrent() && window.location.href === session.current.url &&
      current?.tax_type === company.tax_type && current?.accounting_system === company.accounting_system)
  }
  const sources = useScopedCollection<Awaited<ReturnType<typeof readSources>>>(period.id, async () => [await readSources(scope, period.id, validScope)])
  const snapshot = sources.rows[0]
  const { plan, error } = useMemo(() => {
    if (!snapshot || !options.surchargeRate || !options.citEffectiveRate) return {}
    try { return { plan: planTaxAutoCollection({ ...snapshot, company, period, options }) } }
    catch (failure) { return { error: documentErrorMessage(failure) } }
  }, [snapshot, company, period, options])
  const rows: Row[] = plan?.rows || []
  const selection = rows.filter(row => row.input && !excluded.has(row.key))
  const summary = taxAutoCollectionTotals(selection)
  const choose = (key: string, checked: boolean) => setExcluded(previous => {
    const next = new Set(previous)
    if (checked) next.delete(key)
    else next.add(key)
    return next
  })
  const recalculate = () => {
    if (saving || needsRefresh) return
    setWriteError(''); setExcluded(new Set()); void sources.refresh()
  }
  const save = async () => {
    if (!validScope() || !snapshot || !selection.length || writeLock.current || writeError) return
    writeLock.current = true
    const stamp = sources.captureScope()
    const active = () => validScope() && sources.isCurrent(stamp)
    const completed: TaxDeclarationTask[] = []
    let problem = ''
    let form = ''
    try {
      if (!await confirmAction({
        title: '确认写入申报草稿', confirmLabel: '确认写入', cancelLabel: '返回预检',
        message: `写入 ${scope.period} 的 ${selection.length} 项本地申报草稿，未确认且不提交税局。`,
      }) || !active()) return
      setSaving(true)
      const fresh = await readSources(scope, period.id, active)
      if (!active()) return
      if (JSON.stringify(fresh) !== JSON.stringify(snapshot)) throw new Error('账表数据或申报快照已变化，请按口径重算')
      for (const row of selection) {
        if (!active()) break
        form = row.formName
        const input = row.input!
        const latest = await readTaxSnapshot(scope, automationApi)
        if (!active()) break
        const current = (latest.tasks as TaxDeclarationTask[]).find(item => identity(item) === row.key)
        if (current && !canEditTaxTask(current)) throw new Error('事项已确认或提交，禁止覆盖')
        if (row.original) assertTaxSnapshotCurrent(row.original, current, scope)
        else if (current) throw new Error('同名事项已存在，请重新预检')
        const saved = responseData(await automationApi.upsertTaxDeclarationTask(input), '申报草稿写入失败')
        completed.push(saved)
        validateTaxTasks([saved], scope)
        if (identity(saved) !== row.key || saved.declarationStatus !== 'draft' ||
          (row.original && row.original.id !== saved.id) || saved.snapshotVersion <= (row.original?.snapshotVersion ?? 0) || !saved.snapshotFingerprint ||
          ['collectStatus', 'validationStatus', 'sourceSnapshot', 'riskCount', 'taxableAmount', 'deductionAmount', 'payableAmount'].some(key => saved[key as keyof TaxDeclarationTask] !== input[key as keyof Input])) {
          throw new Error('草稿回读与预检不一致，请核对已保存事项，勿重复写入')
        }
      }
    } catch (failure) {
      problem = (form ? form + '：' : '') + documentErrorMessage(failure)
    } finally {
      if (completed.length && sameActor()) {
        const audit = await automationApi.writeOperationAuditLog({
          companyId: company.id, moduleName: '税务申报', action: '账表自动取数计税预检',
          objectRef: scope.period + '｜' + completed.map(row => row.id).join('、'), result: problem ? 'partial' : 'success',
          detail: `已写入 ${completed.length} 项本地申报草稿${problem ? '；已停止：' + problem : ''}`,
        })
        if (!audit.success) problem += (problem ? '；' : '') + '审计日志写入失败：' + (audit.error || '需人工核对')
      }
      writeLock.current = false
      if (active()) {
        setSaving(false)
        if (problem) {
          setNeedsRefresh(Boolean(completed.length)); setWriteError(`已写入 ${completed.length} 项，本次已停止。 ${problem}`)
        } else if (completed.length) onClose(`账表自动取数已写入 ${completed.length} 项本地申报草稿，未提交税局。`)
      }
    }
  }
  const dismiss = () => onClose(needsRefresh ? writeError : undefined)
  const disabled = saving || sources.loading || needsRefresh
  return <DocumentDialog title="账表自动取数" width="max-w-5xl" busy={saving} onClose={dismiss}>
    <div className="space-y-3 p-4 text-xs">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1"><h3 className="font-semibold">本地取数预检</h3><span className="break-words text-slate-600 dark:text-slate-300">{company.name} · {scope.period} · {company.tax_type === 'general' ? '一般纳税人' : company.tax_type === 'small' ? '小规模纳税人' : '纳税人资格未设置'}</span></div>
      <fieldset disabled={disabled} className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-2">
        <label className="grid min-w-0 gap-1">附加税率<select value={options.surchargeRate} className={controlClass} onChange={event => setOptions(value => ({ ...value, surchargeRate: Number(event.target.value) }))}><option value={0} disabled>选择附加税率</option>{surchargeRates.map(({rate,label}) => <option key={rate} value={rate}>{label}</option>)}</select></label>
        <label className="grid min-w-0 gap-1">企业所得税预估税率<select value={options.citEffectiveRate} className={controlClass} onChange={event => setOptions(value => ({ ...value, citEffectiveRate: Number(event.target.value) }))}><option value={0} disabled>选择预估税率</option>{citRates.map(({rate,label}) => <option key={rate} value={rate}>{label}</option>)}</select></label>
        <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={options.surchargeHalfReduction} onChange={event => setOptions(value => ({ ...value, surchargeHalfReduction: event.target.checked }))}/>小微/小规模减半征收（50%）</label>
        {company.tax_type === 'small' && <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={options.smallScaleExemptionEnabled} onChange={event => setOptions(value => ({ ...value, smallScaleExemptionEnabled: event.target.checked }))}/>小微免征增值税测算模拟</label>}
        <button type="button" className={secondaryClass} onClick={recalculate}><RefreshCw size={14}/>按口径重算</button>
      </fieldset>
      {sources.loading && <p role="status">正在读取本地账表和申报事项…</p>}
      {(writeError || sources.error || error) && <p role="alert" className={warningClass}>{writeError || documentErrorMessage(sources.error || error)}</p>}
      {!plan && !sources.loading && !sources.error && !error && <p className="border-t border-slate-200 py-3 text-slate-600 dark:border-[#26303d] dark:text-slate-300">待选择附加税率与企业所得税预估税率。</p>}
      {plan && <>
        <dl aria-label="计税预检汇总" className="flex flex-wrap gap-x-5 gap-y-1 border-y border-slate-200 py-2 dark:border-[#26303d]">
          {[['待写入', summary.count + ' 项'], ['所选税款测算合计', '¥' + amountText(summary.tax)], ['期末留抵', '¥' + amountText(plan.summary.carry)], ['来源风险', plan.summary.riskCount + ' 项'], ['已锁定跳过', plan.summary.locked + ' 项']].map(([label, value]) =>
            <div className="flex items-baseline gap-1.5" key={label}><dt className="text-slate-600 dark:text-slate-300">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd></div>)}
        </dl>
        {!!plan.risks.length && <ul aria-label="来源风险明细" className={warningClass + ' space-y-1'}>{plan.risks.map(issue => <li key={issue.kind} className="break-words">{issue.label} {issue.count} 项：{issue.references.slice(0, 6).join('、')}{issue.count > 6 ? ' 等' : ''}</li>)}</ul>}
        <table aria-label="账表取数候选" className="hidden w-full table-fixed text-left text-xs sm:table">
          <thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['选择', '税种 / 申报表', '计税依据', '扣除/减免', '应纳/应缴', '取数来源 / 状态'].map((label, i) => <th scope="col" key={label} className={cellClass + (i === 0 ? ' w-12' : i === 1 ? ' w-[23%]' : i > 1 && i < 5 ? ' w-[11%] text-right' : '')}>{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.key}>
            <td className={cellClass}><RowChoice row={row} disabled={disabled} checked={!!row.input && !excluded.has(row.key)} choose={choose}/></td>
            <th scope="row" className={cellClass + ' text-left font-medium'}>{row.formName}<span className="block font-normal text-slate-600 dark:text-slate-300">{row.taxType}</span></th>
            {[row.taxableAmount, row.deductionAmount, row.payableAmount].map((value, i) => <td key={i} className={cellClass + ' text-right tabular-nums'}>{amountText(value)}</td>)}
            <td className={cellClass}><RowSource row={row}/></td>
          </tr>)}</tbody>
        </table>
        <div aria-label="账表取数候选" className="divide-y divide-slate-200 dark:divide-[#26303d] sm:hidden">
          {rows.map(row => <section key={row.key} className="space-y-2 py-2">
            <div className="flex items-start gap-2"><RowChoice row={row} disabled={disabled} checked={!!row.input && !excluded.has(row.key)} choose={choose}/><h3 className="min-w-0 break-words font-semibold">{row.formName}<span className="block font-normal text-slate-600 dark:text-slate-300">{row.taxType}</span></h3></div>
            <dl className="grid grid-cols-3 gap-2 text-right tabular-nums">{[['计税依据', row.taxableAmount], ['扣除/减免', row.deductionAmount], ['应纳/应缴', row.payableAmount]].map(([label, amount]) => <div key={label} className="min-w-0 break-words"><dt className="text-slate-600 dark:text-slate-300">{label}</dt><dd>{amountText(Number(amount))}</dd></div>)}</dl>
            <RowSource row={row}/>
          </section>)}
        </div>
      </>}
    </div>
    <footer className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-white px-4 py-3 dark:border-[#26303d] dark:bg-[#141b23]">
      <button type="button" className={secondaryClass} onClick={dismiss} disabled={saving}>{needsRefresh ? '关闭并刷新' : '取消'}</button>
      <button type="button" className={primaryClass} onClick={() => void save()} disabled={disabled || !!writeError || !selection.length}><ListChecks size={14}/>{saving ? '写入中…' : '写入所选申报草稿'}</button>
    </footer>
  </DocumentDialog>
}

function RowSource({ row }: { row: Row }) {
  return <><p className="break-words font-medium">{row.locked ? '已确认/已提交锁定，跳过' : (row.original ? '更新草稿' : '新增草稿') + (row.riskCount ? ' · 需复核' : ' · 校验通过')}</p><p className="break-words text-slate-600 dark:text-slate-300">{row.source}</p></>
}

function RowChoice({ row, checked, disabled, choose }: { row: Row; checked: boolean; disabled: boolean; choose: (key: string, checked: boolean) => void }) {
  return <input type="checkbox" aria-label={'选择 ' + row.formName} checked={checked} disabled={disabled || row.locked} onChange={event => choose(row.key, event.target.checked)}/>
}
