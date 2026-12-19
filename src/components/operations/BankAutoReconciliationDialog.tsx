import { Download, ListChecks } from 'lucide-react'
import { useMemo, useState } from 'react'
import { companyAccountApi } from '../../stores/companyAccountStore'
import type { AccountCode } from '../../stores/accountStore'
import type { TrialBalanceResult } from '../../stores/periodStore'
import type { Voucher } from '../../stores/voucherStore'
import { bankReconciliationApi, bankTransactionApi, type BankReconciliationRecord } from '../../lib/api/banking'
import { adjustmentLabels, planBankReconciliation } from '../../lib/bankAutoReconciliationWorkflow.js'
import { accountMappingIssue, validateAccountSubjects, validateCompanyAccounts } from '../../lib/companyAccountMapping.js'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { validateBankCollection, validateReconciliationCollection } from '../../lib/financialSourceValidation.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { readAllVoucherPages } from '../../lib/voucherListData.js'
import { DocumentDialog } from './DocumentDialog'
import { OperationalPagination } from './OperationalPagination'
import { amountText, byId, cellClass, controlClass, primaryClass, responseData, secondaryClass, useAutoMatchSession, warningClass, type AutoMatchDialogProps } from './autoMatchSession'

type BankPlanRow = {
  key: string
  action: 'create' | 'update' | 'skip'
  reason: string
  input: Pick<BankReconciliationRecord, 'transactionNo' | 'bankAmount' | 'bookAmount' | 'matchStatus'> &
    Partial<BankReconciliationRecord>
}

export function BankAutoReconciliationDialog(props: AutoMatchDialogProps) {
  const { companyId, period, periodId, endDate } = props
  const [accountId, setAccountId] = useState('')
  const [drafts, setDrafts] = useState(true)
  const [includeBook, setIncludeBook] = useState(false)
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string>()
  const session = useAutoMatchSession(props, async active => {
    const scope = { companyId, period }
    const [bank, reconciliation, accounts, subjects, trial, vouchers] = await Promise.all([
      bankTransactionApi.getBankTransactions(scope), bankReconciliationApi.getBankReconciliationRecords(scope),
      companyAccountApi.getAll(companyId), invoke<AccountCode[]>('get_account_codes', { companyId }),
      invoke<TrialBalanceResult>('get_trial_balance', { periodId }),
      readAllVoucherPages({ company_id: companyId, period_id: periodId },
        input => invoke<{ total: number; vouchers: Voucher[] }>('query_vouchers', { input }), active) as Promise<Voucher[]>,
    ])
    validateCompanyAccounts(accounts, companyId)
    validateAccountSubjects(subjects, companyId)
    return {
      accounts: byId(accounts.filter(account => account.status === '启用' && account.account_type === '银行账户' &&
        !accountMappingIssue(account, accounts, subjects))),
      transactions: byId(validateBankCollection(responseData(bank, '读取银行流水失败'), scope)),
      records: byId(validateReconciliationCollection(responseData(reconciliation, '读取对账记录失败'), scope)),
      vouchers: byId(vouchers), trialItems: isTauri ? trial.items : [
        ...trial.items,
        ...accounts.filter(account => !trial.items.some(row => row.account_code === account.subject_code)).map(account => ({
          account_code: account.subject_code, opening_debit: 0, opening_credit: 0, closing_debit: 0, closing_credit: 0,
        })),
      ],
    }
  })
  const data = session.snapshot
  const account = data?.accounts.find(item => item.id === accountId) || data?.accounts[0]
  const override = account ? overrides[account.id] ?? '' : ''
  const { plan, issue } = useMemo(() => {
    if (!account || !data) return {}
    try {
      if (override && (!/^-?\d+(\.\d{1,2})?$/.test(override) || Math.abs(Number(override)) >= 1e11)) throw new Error('对账单余额须为有效金额，最多两位小数')
      return { plan: planBankReconciliation({
        ...data, account, period, endDate, includeDrafts: drafts, includeBook,
        statementOverride: override ? Number(override) : null,
      }) }
    } catch (failure) {
      return { issue: documentErrorMessage(failure) }
    }
  }, [account, data, period, endDate, drafts, includeBook, override])
  const rows: BankPlanRow[] = plan?.rows || []
  const eligible = rows.filter(row => row.action !== 'skip')
  const display = paginateOperationalRows(rows, page, pageSize)
  const conclusion = !plan || plan.difference === null ? '待补对账单余额' : plan.difference === 0 ? '调节相符' : '存在未明差额 ¥' + amountText(plan.difference)
  const draftLabel = drafts ? '含草稿 ' + (plan?.draftCount ?? 0) + ' 张' : '仅已审核'
  const disabled = session.loading || session.busy
  const save = () => session.write('银企自动对账', eligible, async row => {
    const result = responseData(row.action === 'update' && row.input.id ?
      await bankReconciliationApi.updateBankReconciliationRecord(row.input) : await bankReconciliationApi.createBankReconciliationRecord(row.input), '银行对账登记写入失败')
    return { objectRef: result.reconciliationNo, detail: [result.transactionNo, result.voucherNo, result.matchStatus, '差额 ¥' + amountText(result.differenceAmount)].filter(Boolean).join(' · ') }
  })
  const exportBalance = async () => {
    if (!plan || !account || exporting) return
    setExporting(true); setExportError(undefined)
    try {
      const { exportRowsToXlsx } = await import('../../lib/xlsxExport')
      await exportRowsToXlsx({
        fileName: '银行存款余额调节表-' + period + '.xlsx', sheetName: '银行存款余额调节表',
        columnWidths: [{ wch: 32 }, { wch: 22 }, { wch: 32 }, { wch: 22 }], columnFormats: { 1: '#,##0.00', 3: '#,##0.00' },
        sheetRows: [
          ['银行存款余额调节表'], [period, subjectLabel(account), draftLabel], [],
          ['银行对账单项目', '金额（元）', '企业日记账项目', '金额（元）'],
          ['银行对账单期末余额', plan.statement ?? '未提供对账单余额', '企业银行存款日记账期末余额', plan.bookClosing],
          ['加：' + adjustmentLabels[0], plan.adjustment[0], '加：' + adjustmentLabels[2], plan.adjustment[2]],
          ['减：' + adjustmentLabels[1], plan.adjustment[1], '减：' + adjustmentLabels[3], plan.adjustment[3]],
          ['调节后银行存款余额', plan.adjustedBank ?? '未确定', '调节后企业账面余额', plan.adjustedBook],
          ['调节后差额', plan.difference ?? '未确定', conclusion],
          ['待人工复核', plan.manualCount, '金额不符及匹配歧义按未勾对列示'],
        ],
      })
    } catch (failure) { setExportError('导出失败：' + documentErrorMessage(failure)) }
    finally { setExporting(false) }
  }

  return <DocumentDialog title="银企自动对账" width="max-w-5xl" busy={session.busy} onClose={props.onClose}>
    <div className="space-y-3 p-4 text-xs">
      {session.loading && <p role="status">正在读取账户、试算平衡表与凭证分录…</p>}
      {(session.error || issue || exportError) && <p role="alert" className={warningClass}>{session.error || issue || exportError}</p>}
      {data && !account && <p className={warningClass}>没有绑定唯一启用末级科目的银行账户。</p>}
      {account && <fieldset disabled={disabled} className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-2">
        <label className="grid min-w-0 gap-1">银行账户<select className={controlClass} value={account.id} onChange={event => { setAccountId(event.target.value); setPage(1) }}>{data?.accounts.map(item => <option value={item.id} key={item.id}>{subjectLabel(item)}</option>)}</select></label>
        <label className="grid min-w-0 gap-1">对账单期末余额（元）<input type="text" inputMode="decimal" className={controlClass + ' w-40 text-right tabular-nums'} placeholder={plan?.statement == null ? '手工填写' : amountText(plan.statement)} value={override} onChange={event => setOverrides(previous => ({ ...previous, [account.id]: event.target.value }))} /></label>
        <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={drafts} onChange={event => { setDrafts(event.target.checked); setPage(1) }} />账面口径包含待审核草稿凭证</label>
      </fieldset>}
      {plan && <section aria-label="银行存款余额调节表" className="rounded-lg border border-slate-200 dark:border-[#26303d]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-[#26303d]">
          <div className="flex flex-wrap items-baseline gap-2"><h3 className="text-sm font-semibold">银行存款余额调节表</h3><span className="font-medium tabular-nums text-[#145369] dark:text-[#67c6df]">{draftLabel}</span></div>
          <button type="button" className={secondaryClass} onClick={() => void exportBalance()} disabled={disabled || exporting}><Download size={14} />导出余额调节表</button>
        </div>
        <table aria-label="1002 余额调节表" className="w-full table-fixed text-left">
          <thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['银行对账单项目', '金额（元）', '企业日记账项目', '金额（元）'].map((label, index) => <th key={index} scope="col" className={cellClass + (index % 2 ? ' w-[21%] text-right tabular-nums' : ' font-medium')}>{label}</th>)}</tr></thead>
          <tbody>{[
            ['银行对账单期末余额', plan.statement ?? '未提供对账单余额', '企业银行存款日记账期末余额', plan.bookClosing],
            ['加：' + adjustmentLabels[0], plan.adjustment[0], '加：' + adjustmentLabels[2], plan.adjustment[2]],
            ['减：' + adjustmentLabels[1], plan.adjustment[1], '减：' + adjustmentLabels[3], plan.adjustment[3]],
            ['调节后银行存款余额', plan.adjustedBank ?? '未确定', '调节后企业账面余额', plan.adjustedBook],
          ].map((row, index) => <tr key={index} className={index === 3 ? 'font-semibold' : undefined}>{row.map((value, i) => <td key={i} className={cellClass + (i % 2 ? ' text-right tabular-nums' : '')}>{typeof value === 'number' ? amountText(value) : value}</td>)}</tr>)}</tbody>
        </table>
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
          <span className="tabular-nums text-slate-600 dark:text-slate-300">科目期初 {amountText(plan.opening)} ＋ 所选凭证净额；试算平衡期末 {amountText(plan.trialClosing)}</span>
          <span className="font-semibold tabular-nums">调节后差额：{plan.difference === null ? '—' : amountText(plan.difference)} · {conclusion}</span>
        </div>
      </section>}
      {!!(plan?.unassignedCount || plan?.manualCount) && <div className={warningClass}>
        {!!plan?.manualCount && <p>{plan.manualCount} 笔流水有差异或匹配歧义，调节表按未勾对列示，仍需人工复核。</p>}
        {!!plan?.unassignedCount && <p>{plan.unassignedCount} 笔同名流水未绑定银行账户，未纳入调节表。</p>}
      </div>}
      {plan && <>
        <div className="flex flex-wrap justify-between gap-2"><label className="flex items-center gap-2"><input type="checkbox" checked={includeBook} disabled={disabled} onChange={event => { setIncludeBook(event.target.checked); setPage(1) }} />同步将企业已记账但银行未达的分录写入对账清单</label><span className="tabular-nums">可写入 {eligible.length} 笔 / 共 {rows.length} 笔</span></div>
        <table aria-label="银行对账写入预览" className="w-full table-fixed text-left">
          <thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['流水号 / 凭证', '银行金额', '账面金额', '匹配结论 / 写入结果'].map((label, index) => <th key={label} scope="col" className={cellClass + (index === 1 || index === 2 ? ' w-[15%] text-right' : ' font-medium')}>{label}</th>)}</tr></thead>
          <tbody>{display.rows.map((row, index) => <tr key={row.key + ':' + index}>
            <td className={cellClass + ' tabular-nums'}>{row.input.transactionNo}{row.input.voucherNo && <span className="block text-slate-600 dark:text-slate-300">{row.input.voucherNo}</span>}</td>
            <td className={cellClass + ' text-right tabular-nums'}>{amountText(row.input.bankAmount)}</td><td className={cellClass + ' text-right tabular-nums'}>{amountText(row.input.bookAmount)}</td>
            <td className={cellClass}>{row.input.matchStatus} · {row.action === 'create' ? '新增' : row.action === 'update' ? '更新' : '跳过'}<span className="block text-slate-600 dark:text-slate-300">{row.reason}</span></td>
          </tr>)}</tbody>
        </table>
        {!rows.length && <p className="py-2 text-center">当前口径无待预检记录。</p>}
        {rows.length > 20 && <OperationalPagination page={display} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />}
      </>}
    </div>
    <footer className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-white px-4 py-3 dark:border-[#26303d] dark:bg-[#141b23]">
      {session.error && <button type="button" onClick={() => void session.reload()} disabled={disabled} className={secondaryClass}>重新预检</button>}
      <button type="button" onClick={props.onClose} disabled={session.busy} className={secondaryClass}>取消</button>
      <button type="button" onClick={() => void save()} disabled={!eligible.length || disabled || Boolean(session.error)} className={primaryClass}><ListChecks size={14} />{session.busy ? '写入中…' : '写入对账清单'}</button>
    </footer>
  </DocumentDialog>
}

function subjectLabel(account: { account_name: string; subject_code: string }) {
  return account.account_name + ' · ' + account.subject_code
}
