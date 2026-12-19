import { ListChecks } from 'lucide-react'
import { useMemo, useState } from 'react'
import { bankTransactionApi, settlementRecordApi } from '../../lib/api/banking'
import { invoiceApi } from '../../lib/api/invoices'
import { previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { planCounterpartySettlement } from '../../lib/counterpartyAutoSettlementWorkflow.js'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { validateBankCollection, validateInvoiceCollection } from '../../lib/financialSourceValidation.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { validateSettlementCollection } from '../../lib/settlementRecordWorkflow.js'
import { usePeriodStore } from '../../stores/periodStore'
import { DocumentDialog } from './DocumentDialog'
import { OperationalPagination } from './OperationalPagination'
import { amountText, byId, cellClass, controlClass, primaryClass, responseData, secondaryClass, useAutoMatchSession, warningClass, type AutoMatchDialogProps } from './autoMatchSession'

type SettlementPlanRow = {
  key: string
  no: string
  party: string
  reason: string
  total: number
  added: number
  remaining?: number
  group?: string
  action: 'create' | 'update' | 'skip'
  allocations?: { serial: string; amount: number }[]
  input?: Parameters<typeof settlementRecordApi.createSettlementRecord>[0] & { id?: string }
}

export function SettlementAutoMatchDialog(props: AutoMatchDialogProps & { mode: 'receivable' | 'payable' }) {
  const { companyId, periodId, period, endDate, mode } = props
  const [includeOpenInvoices, setIncludeOpenInvoices] = useState(true)
  const [filter, setFilter] = useState('全部')
  const [excluded, setExcluded] = useState(new Set<string>())
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const session = useAutoMatchSession(props, async () => {
    const type = mode === 'receivable' ? 'output' : 'input'
    const [invoices, bank, settlements] = await Promise.all([
      invoiceApi.getAll(companyId, type, periodId), bankTransactionApi.getBankTransactions({ companyId, period }),
      settlementRecordApi.getSettlementRecords({ companyId, settlementType: mode }),
    ])
    return {
      invoices: byId(validateInvoiceCollection(responseData(invoices, '读取发票失败'), { companyId, periodId, type })),
      transactions: byId(validateBankCollection(responseData(bank, '读取银行流水失败'), { companyId, period })),
      records: byId(validateSettlementCollection(responseData(settlements, '读取核销台账失败'), { companyId, period: undefined, settlementType: mode })),
      closedPeriods: usePeriodStore.getState().periods.filter(row => row.company_id === companyId && row.status === 'closed').map(previewPeriodLabel).filter(Boolean).sort(),
    }
  })
  const { snapshot } = session
  const { plan, issue } = useMemo(() => {
    if (!snapshot) return {}
    try { return { plan: planCounterpartySettlement({ ...snapshot, companyId, period, mode, endDate, includeOpenInvoices }) } }
    catch (failure) { return { issue: documentErrorMessage(failure) } }
  }, [snapshot, companyId, period, mode, endDate, includeOpenInvoices])
  const rows: SettlementPlanRow[] = plan?.rows || []
  const candidates = rows.filter(row => row.action !== 'skip' && row.input)
  const selected = candidates.filter(row => !excluded.has(row.group!))
  const filtered = rows.filter(row => filter === '全部' || (row.action === 'skip') === (filter === '异常与跳过'))
  const displayed = paginateOperationalRows(filtered, page, pageSize)
  const setGroup = (group: string, checked: boolean) => setExcluded(previous => {
    const next = new Set(previous)
    if (checked) next.delete(group)
    else next.add(group)
    return next
  })
  const save = () => session.write('单据自动核销', selected, async row => {
    const input = row.input!
    const result = responseData(row.action === 'update' && input.id ?
      await settlementRecordApi.updateSettlementRecord({ ...input, id: input.id }) : await settlementRecordApi.createSettlementRecord(input), '核销登记写入失败')
    return { objectRef: result.settlementNo, detail: [result.invoiceNo, result.transactionNo, result.status, '本次核销 ¥' + amountText(row.added)].filter(Boolean).join(' · ') }
  })
  const disabled = session.loading || session.busy
  return <DocumentDialog title="单据自动核销" width="max-w-5xl" busy={session.busy} onClose={props.onClose}>
    <div className="space-y-3 p-4 text-xs">
      {session.loading && <p role="status">正在读取发票、银行流水与各期核销台账…</p>}
      {(session.error || issue) && <p role="alert" className={warningClass}>{session.error || issue}</p>}
      {plan && <>
        <dl aria-label="核销预检摘要" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-slate-200 pb-2 dark:border-[#26303d]">
          {[['科目', mode === 'receivable' ? '1122 应收账款' : '2202 应付账款'], ['可写入', candidates.length + ' 笔'], ['待复核发票', plan.pending + ' 张'], ['预计核销', '¥' + amountText(plan.totalAdded)]].map(([label, value]) =>
            <div className="flex items-baseline gap-1.5" key={label}><dt className="text-slate-600 dark:text-slate-300">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd></div>)}
        </dl>
        {!!plan.history && <p className={warningClass}>含历史已结账未清记录，不自动跨期改写（{plan.history} 笔）。</p>}
        {!!plan.excess.length && <ul className={warningClass + ' space-y-1 tabular-nums'}>{plan.excess.map(row => <li className="break-words" key={row.party}>{row.party}：{row.reason}</li>)}</ul>}
        <div className="flex flex-wrap justify-between gap-2">
          <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={includeOpenInvoices} disabled={disabled} onChange={event => { setIncludeOpenInvoices(event.target.checked); setPage(1) }} />同时登记尚无收付款匹配的已复核发票挂账（待核销）</label>
          <label className="flex items-center gap-2">预检筛选<select aria-label="预检筛选" value={filter} disabled={disabled} onChange={event => { setFilter(event.target.value); setPage(1) }} className={controlClass}>{['全部', '本次可写入', '异常与跳过'].map(value => <option key={value}>{value}</option>)}</select></label>
        </div>
        <table aria-label="核销写入预览" className="w-full table-fixed text-left">
          <thead className="bg-slate-50 dark:bg-[#18202a]"><tr>
            <th scope="col" className={cellClass + ' w-10'}><span className="sr-only">选择写入记录</span><input type="checkbox" aria-label="选择全部可写入记录" disabled={disabled || !candidates.length} checked={!!candidates.length && selected.length === candidates.length} onChange={event => setExcluded(event.target.checked ? new Set() : new Set(candidates.map(row => row.group!)))} /></th>
            <th scope="col" className={cellClass + ' font-medium'}>往来单位 / 单号</th>
            {['单据金额', '本次核销', '剩余金额'].map(label => <th key={label} scope="col" className={cellClass + ' w-[13%] text-right font-medium'}>{label}</th>)}
            <th scope="col" className={cellClass + ' w-[28%] font-medium'}>预检结果 / 来源流水</th>
          </tr></thead>
          <tbody>{displayed.rows.map(row => <tr key={row.key}>
            <td className={cellClass}>{row.group && <input type="checkbox" aria-label={'写入 ' + row.no} title={row.added ? '同一往来单位的实际冲抵按 FIFO 一起写入' : undefined} checked={!excluded.has(row.group)} disabled={disabled} onChange={event => setGroup(row.group!, event.target.checked)} />}</td>
            <td className={cellClass}>{row.party || '—'}<span className="block tabular-nums text-slate-600 dark:text-slate-300">{row.no || '—'}</span></td>
            {[row.total, row.added, row.remaining].map((amount, index) => <td key={index} className={cellClass + ' text-right tabular-nums'}>{amount == null ? '—' : amountText(amount)}</td>)}
            <td className={cellClass}>{row.reason}{row.allocations?.length ? <span className="block tabular-nums text-slate-600 dark:text-slate-300">{row.allocations.map(item => item.serial + ' ¥' + amountText(item.amount)).join('、')}</span> : null}</td>
          </tr>)}</tbody>
        </table>
        {!filtered.length && <p className="py-2 text-center">当前筛选没有预检记录。</p>}
        {filtered.length > 20 && <OperationalPagination page={displayed} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />}
      </>}
    </div>
    <footer className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-white px-4 py-3 dark:border-[#26303d] dark:bg-[#141b23]">
      {session.error && <button type="button" onClick={() => { setExcluded(new Set()); setPage(1); void session.reload() }} disabled={disabled} className={secondaryClass}>重新预检</button>}
      <button type="button" onClick={props.onClose} disabled={session.busy} className={secondaryClass}>取消</button>
      <button type="button" onClick={() => void save()} disabled={!selected.length || disabled || Boolean(session.error)} className={primaryClass}><ListChecks size={14} />{session.busy ? '写入中…' : '写入核销登记（' + selected.length + '）'}</button>
    </footer>
  </DocumentDialog>
}
