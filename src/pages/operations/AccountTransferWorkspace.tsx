import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { ArrowRight, FilePenLine, FilePlus2, Plus, RefreshCw, Search } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { accountTransferApi, type AccountTransfer } from '../../lib/api'
import { resolveTransferMapping, sumTransferMoney, transferErrorMessage, transferFigures, validateTransferDate, validateTransfers } from '../../lib/accountTransferWorkflow.js'
import { accountMappingIssue, selectableAccountSubjects, validateAccountSubjects, validateCompanyAccounts } from '../../lib/companyAccountMapping.js'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { buildVoucherSourcePath } from '../../lib/voucherSourceWorkflow.js'
import type { AccountCode } from '../../stores/accountStore'
import { companyAccountApi, type CompanyAccount } from '../../stores/companyAccountStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type TransferDraft = { transferDate: string; fromAccountId: string; toAccountId: string; amount: string; fee: string; feeSubjectCode: string; serialNo: string }
type Sources = { records: AccountTransfer[]; accounts: CompanyAccount[]; subjects: AccountCode[] }
const previewKey = 'accounting-preview-account-transfer-data-v1'
const button = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]'
const input = 'h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const cell = 'break-words border-b border-slate-200 px-3 py-2.5 align-top dark:border-[#26303d]'
const money = (amount: number) => amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const emptyDraft = (date: string): TransferDraft => ({ transferDate: date, fromAccountId: '', toAccountId: '', amount: '', fee: '0', feeSubjectCode: '', serialNo: '' })
function previewTransfers(): AccountTransfer[] {
  const rows = JSON.parse(localStorage.getItem(previewKey) || '[]')
  if (!Array.isArray(rows)) throw new Error('浏览器转账资料无效')
  return rows
}

export function AccountTransferWorkspace() {
  const navigate = useNavigate()
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const { periods, currentPeriodId, fetchPeriods } = usePeriodStore()
  const currentPeriod = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const previewPeriod = !isTauri ? loadBrowserPreviewOpenPeriod(selectedCompanyId) : undefined
  const period = previewPeriodLabel(currentPeriod) || previewPeriodLabel(previewPeriod)
  const defaultDate = currentPeriod?.end_date || previewPeriod?.end_date || ''
  useEffect(() => { if (companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, fetchPeriods, periods])
  const scope = JSON.stringify([companyId, period])
  const { rows, ready, loading, error, refresh, captureScope, isCurrent } = useScopedCollection<Sources>(scope, async () => {
    const accounts = validateCompanyAccounts(await companyAccountApi.getAll(companyId!), companyId)
    const subjects = validateAccountSubjects(await invoke<AccountCode[]>('get_account_codes', { companyId }), companyId)
    const response = isTauri ? await accountTransferApi.getAccountTransfers({ companyId: companyId!, period: period! }) : { success: true, data: previewTransfers().filter(row => row.companyId === companyId && row.period === period) }
    if (!response.success) throw new Error('error' in response ? response.error : '读取转账失败')
    return [{ accounts, subjects, records: validateTransfers(response.data, { companyId, period }) }]
  }, Boolean(companyId && period))
  const accounts = rows[0]?.accounts || []; const subjects = rows[0]?.subjects || []; const records = rows[0]?.records || []
  const writable = ready && (currentPeriod || previewPeriod)?.status === 'open'
  const [keyword, setKeyword] = useState(''); const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [editing, setEditing] = useState<AccountTransfer | null | undefined>(undefined)
  const [draft, setDraft] = useState<TransferDraft>(() => emptyDraft(defaultDate))
  const [editorScope, setEditorScope] = useState(''); const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => { setViewingId(null); setEditing(undefined); setSaving(false); setNotice(null); setKeyword(''); setStatus('all'); setPage(1) }, [scope])
  const linked = (row: AccountTransfer) => Boolean(row.voucherId) || row.status === '已生成凭证'
  const mappingIssue = (row: AccountTransfer) => { try { resolveTransferMapping(row, accounts, subjects); return null } catch (failure) { return transferErrorMessage(failure) } }
  const filtered = records.filter(row => (status === 'all' || (status === 'linked' ? linked(row) : status === 'unmapped' ? Boolean(mappingIssue(row)) : !linked(row))) && [row.serialNo, row.fromAccount, row.toAccount, row.fromAccountId, row.toAccountId].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const pagination = paginateOperationalRows(filtered, page, pageSize)
  const viewing = records.find(row => row.id === viewingId)
  const total = sumTransferMoney(filtered.map(row => row.amount)); const fees = sumTransferMoney(filtered.map(row => row.fee))
  const outflow = sumTransferMoney(filtered.map(row => transferFigures(row).outflow))
  const eligible = accounts.filter(row => row.status === '启用' && !accountMappingIssue(row, accounts, subjects))
  const subjectOptions = selectableAccountSubjects(subjects, companyId)
  const accountText = (name: string, id: string | null) => {
    const account = accounts.find(row => row.id === id)
    return <><span className="break-words">{name}</span><span className="mt-1 block text-slate-600 dark:text-slate-400">{account ? `尾号 ${account.account_number.slice(-4)} · ${account.subject_code}` : '历史记录待关联'}</span></>
  }
  const openEditor = (row: AccountTransfer | null) => {
    if (!writable || saving || (row && linked(row))) return
    setEditorScope(scope); setEditing(row); setNotice(null)
    setDraft(row ? { transferDate: row.transferDate, fromAccountId: row.fromAccountId || '', toAccountId: row.toAccountId || '', amount: String(row.amount), fee: String(row.fee), feeSubjectCode: row.feeSubjectCode || '', serialNo: row.serialNo || '' } : emptyDraft(defaultDate))
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!writable || !companyId || !period || saving || editing === undefined || editorScope !== scope || (editing && linked(editing))) return
    let figures; let mapping
    try {
      validateTransferDate(draft.transferDate, period)
      figures = transferFigures({ amount: draft.amount.trim() ? Number(draft.amount) : NaN, fee: draft.fee.trim() ? Number(draft.fee) : 0 })
      mapping = resolveTransferMapping({ ...draft, companyId, fee: figures.fee }, accounts, subjects)
    } catch (failure) { setNotice(transferErrorMessage(failure)); return }
    const values = { companyId, period, transferDate: draft.transferDate, fromAccountId: mapping.from.id, toAccountId: mapping.to.id, fromAccount: mapping.from.account_name, toAccount: mapping.to.account_name, amount: figures.amount, fee: figures.fee, feeSubjectCode: figures.fee > 0 ? draft.feeSubjectCode : undefined, serialNo: draft.serialNo.trim() || undefined }
    const expected = captureScope(); setSaving(true)
    try {
      if (isTauri) {
        const result = editing ? await accountTransferApi.updateAccountTransfer({ ...values, id: editing.id }) : await accountTransferApi.createAccountTransfer(values)
        if (!result.success) throw new Error(result.error || '未知错误')
      } else {
        const now = new Date().toISOString()
        const record: AccountTransfer = { ...values, id: editing?.id || 'preview-transfer-' + crypto.randomUUID(), serialNo: values.serialNo || null, feeSubjectCode: values.feeSubjectCode || null, voucherId: null, voucherNumber: null, status: '待确认', createdAt: editing?.createdAt || now, updatedAt: now }
        localStorage.setItem(previewKey, JSON.stringify([record, ...previewTransfers().filter(row => row.id !== record.id)]))
      }
      if (!isCurrent(expected)) return
      setEditing(undefined); setNotice('转账登记已保存。'); await refresh()
    } catch (failure) { if (isCurrent(expected)) setNotice('保存转账失败：' + transferErrorMessage(failure)) }
    finally { if (isCurrent(expected)) setSaving(false) }
  }
  const voucherAction = (record: AccountTransfer) => record.voucherId
    ? <Link to={'/vouchers/detail/' + encodeURIComponent(record.voucherId)} className={button}>查看凭证</Link>
    : <button type="button" title={mappingIssue(record) || '生成待复核草稿'} disabled={!writable || linked(record) || Boolean(mappingIssue(record))} onClick={() => navigate(buildVoucherSourcePath({ kind: 'account_transfer', id: record.id }))} className={button}><FilePlus2 className="h-3.5 w-3.5" />生成凭证</button>
  const actions = (row: AccountTransfer) => <div className="flex flex-wrap justify-end gap-2">{voucherAction(row)}<button type="button" title="编辑转账" aria-label={'编辑转账 ' + (row.serialNo || row.id)} disabled={!writable || linked(row) || saving} onClick={() => openEditor(row)} className={button + ' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5" /></button></div>
  const identity = (row: AccountTransfer) => <><button type="button" aria-label={'查看转账 ' + (row.serialNo || row.id)} onClick={() => setViewingId(row.id)} className="break-all font-medium text-[#145369] hover:underline dark:text-[#67c6df]">{row.serialNo || '未登记编号'}</button><span className="mt-1 block text-slate-500 dark:text-slate-400">{row.transferDate}</span></>
  const statusText = (row: AccountTransfer) => row.voucherId ? '已关联凭证' : row.status === '已生成凭证' ? '凭证标识缺失' : mappingIssue(row) ? '待完善账户关联' : row.status
  const exportHeaders = ['日期', '流水编号', '转出账户', '转出账户ID', '转出科目', '转入账户', '转入账户ID', '转入科目', '转账金额', '手续费', '转出合计', '手续费科目', '状态', '凭证号']
  const exportRows = filtered.map(row => [row.transferDate, row.serialNo || '', row.fromAccount, row.fromAccountId || '未关联', accounts.find(account => account.id === row.fromAccountId)?.subject_code || '', row.toAccount, row.toAccountId || '未关联', accounts.find(account => account.id === row.toAccountId)?.subject_code || '', row.amount, row.fee, transferFigures(row).outflow, row.feeSubjectCode || '', statusText(row), row.voucherNumber || ''])

  return <main className="min-w-0 text-slate-900 dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 rounded-lg border border-slate-200/90 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]">
        <div className="min-w-0"><h1 className="text-base font-semibold">账户转账</h1><p className="mt-1 break-words text-xs text-slate-500 dark:text-slate-400">{[company?.name, period, currentPeriod?.status === 'closed' ? '已结账' : ''].filter(Boolean).join(' · ')}</p></div>
        <div className="flex min-w-0 flex-wrap gap-2"><WorkspaceRulesButton><p className="mt-2 leading-6 text-slate-500 dark:text-slate-400">转出合计＝转账金额＋手续费。登记仅维护本地资料，不发起银行转账，不自动生成或过账凭证。账户通过档案 ID 关联，历史未关联记录需先编辑完善；已结账或已关联凭证的记录只读。手续费由所选明细科目入账。</p></WorkspaceRulesButton><OperationalExportActions sourceResource="bank" title="账户转账清单" companyName={company?.name} periodLabel={period} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!ready} onNotice={setNotice} /><button type="button" disabled={saving} onClick={() => void refresh()} className={button}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" disabled={!writable || saving} onClick={() => openEditor(null)} className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50"><Plus className="h-3.5 w-3.5" />登记转账</button></div>
      </header>
      <nav aria-label="资金业务" className="flex flex-wrap gap-x-4 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]"><Link to="/settings/accounts" className="text-[#145369] hover:underline dark:text-[#67c6df]">账户档案</Link><Link to="/bank" className="text-[#145369] hover:underline dark:text-[#67c6df]">银行流水</Link><Link to="/bank/reconciliation" className="text-[#145369] hover:underline dark:text-[#67c6df]">银行对账</Link></nav>
      <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{[['筛选转账金额', money(total)], ['筛选手续费', money(fees)], ['筛选转出合计', money(outflow)], ['筛选笔数', filtered.length]].map(([label, value]) => <div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className="text-xs text-slate-500 dark:text-slate-400">{label}</dt><dd className="break-words font-semibold tabular-nums">{ready ? value : '—'}</dd></div>)}</dl>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]"><label className="relative min-w-0 flex-1"><Search className="absolute left-2.5 top-2 h-4 w-4 text-slate-400" /><input aria-label="搜索转账" placeholder="流水编号 / 转出账户 / 转入账户" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} className={input + ' pl-8'} /></label><select aria-label="转账范围" value={status} onChange={event => { setStatus(event.target.value); setPage(1) }} className={input + ' max-w-36'}><option value="all">全部转账</option><option value="pending">未制证</option><option value="linked">已关联凭证</option><option value="unmapped">待完善关联</option></select><span className="text-xs text-slate-500 dark:text-slate-400">单位：元</span></div>
      {notice && editing === undefined && <p role="status" className="px-4 py-2 text-xs">{notice}</p>}
      {error && <p role="alert" className="p-4 text-sm text-red-700 dark:text-red-300">资料读取失败：{transferErrorMessage(error)}</p>}
      {!companyId || !period ? <p className="p-6 text-center text-sm">请选择账套和账期。</p> : loading && <p className="p-6 text-center text-sm">正在读取转账及账户档案...</p>}
      {ready && <div className="@container min-w-0">
        <table aria-label="账户转账台账" className="hidden w-full table-fixed text-left text-xs @[58rem]:table"><colgroup>{[13, 18, 18, 11, 10, 12, 18].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50/90 text-slate-600 dark:bg-[#18202a] dark:text-slate-300"><tr>{['编号 / 日期', '转出账户', '转入账户', '转账金额', '手续费', '状态', '操作'].map(label => <th key={label} scope="col" className={cell + ' font-medium'}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row => <tr key={row.id}><th scope="row" className={cell + ' text-left font-normal'}>{identity(row)}</th><td className={cell}>{accountText(row.fromAccount, row.fromAccountId)}</td><td className={cell}>{accountText(row.toAccount, row.toAccountId)}</td><td className={cell + ' break-all text-right tabular-nums'}>{money(row.amount)}</td><td className={cell + ' break-all text-right tabular-nums'}>{money(row.fee)}</td><td className={cell}>{statusText(row)}</td><td className={cell}>{actions(row)}</td></tr>)}</tbody><tfoot className="bg-slate-50/90 font-semibold dark:bg-[#18202a]"><tr><th colSpan={3} className={cell}>筛选合计 · {filtered.length} 笔</th><td className={cell + ' break-all text-right tabular-nums'}>{money(total)}</td><td className={cell + ' break-all text-right tabular-nums'}>{money(fees)}</td><td colSpan={2} className={cell}>转出合计 {money(outflow)}</td></tr></tfoot></table>
        <div className="divide-y divide-slate-200 @[58rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="font-normal">{identity(row)}</h2><span>{statusText(row)}</span></div><div className="mt-3 grid min-w-0 grid-cols-[minmax(0,1fr)_1rem_minmax(0,1fr)] items-start gap-3"><div className="min-w-0"><p className="mb-1 text-slate-500 dark:text-slate-400">转出账户</p>{accountText(row.fromAccount, row.fromAccountId)}</div><ArrowRight aria-hidden="true" className="mt-5 h-4 w-4" /><div className="min-w-0"><p className="mb-1 text-slate-500 dark:text-slate-400">转入账户</p>{accountText(row.toAccount, row.toAccountId)}</div></div><dl className="mt-4 grid grid-cols-3 gap-3">{[['转账金额', row.amount], ['手续费', row.fee], ['转出合计', transferFigures(row).outflow]].map(([label, amount]) => <div key={label} className="min-w-0"><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className="mt-1 break-all tabular-nums">{money(Number(amount))}</dd></div>)}</dl><div className="mt-4">{actions(row)}</div></article>)}</div>
        {!filtered.length && <p className="p-6 text-center text-sm">当前范围没有转账记录。</p>}<OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={value => { setPageSize(value); setPage(1) }} />
      </div>}
    </section>
    {viewing && ready && <DocumentDialog title="资金调拨详情" width="max-w-3xl" onClose={() => setViewingId(null)}><div className="p-4 text-sm"><div className="flex flex-wrap justify-between gap-3 border-b border-slate-200 pb-3 dark:border-[#26303d]"><h2 className="font-semibold">{viewing.serialNo || '未登记编号'}</h2><span>{viewing.transferDate} · {statusText(viewing)}</span></div><div className="mt-4 grid min-w-0 gap-4 sm:grid-cols-[minmax(0,1fr)_1rem_minmax(0,1fr)]"><div className="min-w-0"><h3 className="mb-2 text-xs text-slate-600 dark:text-slate-400">转出账户</h3>{accountText(viewing.fromAccount, viewing.fromAccountId)}</div><ArrowRight aria-hidden="true" className="h-4 w-4 sm:mt-6" /><div className="min-w-0"><h3 className="mb-2 text-xs text-slate-600 dark:text-slate-400">转入账户</h3>{accountText(viewing.toAccount, viewing.toAccountId)}</div></div><dl className="mt-5 grid grid-cols-3 gap-3 border-y border-slate-200 py-4 dark:border-[#26303d]">{[['转账金额', viewing.amount], ['手续费', viewing.fee], ['转出合计', transferFigures(viewing).outflow]].map(([label, amount]) => <div key={label} className="min-w-0"><dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-all font-semibold tabular-nums">{money(Number(amount))}</dd></div>)}</dl><p className="mt-3 break-words text-xs">手续费科目：{viewing.feeSubjectCode ? viewing.feeSubjectCode + ' ' + (subjects.find(row => row.code === viewing.feeSubjectCode)?.name || '待核对') : viewing.fee > 0 ? '历史记录待关联' : '无手续费'}</p>{mappingIssue(viewing) && <p className="mt-3 text-xs">{mappingIssue(viewing)}</p>}<div className="mt-4 flex flex-wrap items-center gap-2">{voucherAction(viewing)}<Link to="/bank" className={button}>核对银行流水</Link></div></div></DocumentDialog>}
    {editing !== undefined && editorScope === scope && <TransferEditor draft={draft} editing={Boolean(editing)} saving={saving} notice={notice} accounts={eligible} subjects={subjectOptions} onChange={setDraft} onSubmit={save} onClose={() => setEditing(undefined)} />}
  </main>
}

function FundingPicker({ label, value, accounts, onChange }: { label: string; value: string; accounts: CompanyAccount[]; onChange: (value: string) => void }) {
  const [keyword, setKeyword] = useState('')
  const options = accounts.filter(row => row.id === value || [row.account_name, row.account_number, row.subject_code, row.bank_name].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  return <div className="min-w-0 space-y-1"><label className="grid gap-1 text-xs">搜索{label}<input aria-label={'搜索' + label} placeholder="账户名 / 尾号 / 科目编码" value={keyword} onChange={event => setKeyword(event.target.value)} className={input} /></label><label className="grid gap-1 text-xs">{label}<select aria-label={label} required value={value} onChange={event => onChange(event.target.value)} className={input}><option value="">请选择资金账户</option>{value && !accounts.some(row => row.id === value) && <option value={value} disabled>原账户不可用，请重新选择</option>}{options.map(row => <option key={row.id} value={row.id}>{row.account_name} · 尾号 {row.account_number.slice(-4)} · {row.subject_code}</option>)}</select></label></div>
}

function TransferEditor({ draft, editing, saving, notice, accounts, subjects, onChange, onClose, onSubmit }: { draft: TransferDraft; editing: boolean; saving: boolean; notice: string | null; accounts: CompanyAccount[]; subjects: AccountCode[]; onChange: (draft: TransferDraft) => void; onClose: () => void; onSubmit: (event: FormEvent) => void }) {
  const initial = useRef(JSON.stringify(draft))
  const close = async () => { if (!saving && (initial.current === JSON.stringify(draft) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的转账修改？' }))) onClose() }
  let figures = null
  try { if (draft.amount.trim()) figures = transferFigures({ amount: Number(draft.amount), fee: Number(draft.fee || 0) }) } catch { /* Keep incomplete numeric input editable. */ }
  return <DocumentDialog title={editing ? '编辑账户转账' : '登记账户转账'} label="账户转账编辑" width="max-w-3xl" busy={saving} onClose={() => void close()}><form onSubmit={onSubmit}>
    {notice && <p role="alert" className="px-4 py-3 text-sm text-red-700 dark:text-red-300">{notice}</p>}
    <fieldset disabled={saving} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">
      <label className="grid gap-1">转账日期<input aria-label="转账日期" type="date" required value={draft.transferDate} onChange={event => onChange({ ...draft, transferDate: event.target.value })} className={input} /></label>
      <label className="grid gap-1">银行流水编号<input aria-label="银行流水编号" value={draft.serialNo} onChange={event => onChange({ ...draft, serialNo: event.target.value })} className={input} /></label>
      <FundingPicker label="转出账户" value={draft.fromAccountId} accounts={accounts} onChange={fromAccountId => onChange({ ...draft, fromAccountId })} /><FundingPicker label="转入账户" value={draft.toAccountId} accounts={accounts} onChange={toAccountId => onChange({ ...draft, toAccountId })} />
      <label className="grid gap-1">转账金额<input aria-label="转账金额" type="number" min="0.01" max="99999999999.99" step="0.01" required value={draft.amount} onChange={event => onChange({ ...draft, amount: event.target.value })} className={input} /></label>
      <label className="grid gap-1">手续费<input aria-label="手续费" type="number" min="0" max="99999999999.99" step="0.01" value={draft.fee} onChange={event => onChange({ ...draft, fee: event.target.value })} className={input} /></label>
      {Number(draft.fee) > 0 && <div className="min-w-0 sm:col-span-2"><p>手续费明细科目</p><VoucherAccountCombobox compact label="手续费明细科目" value={draft.feeSubjectCode} options={subjects} onChange={feeSubjectCode => onChange({ ...draft, feeSubjectCode })} /></div>}
      <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 pt-3 text-sm sm:col-span-2 dark:border-[#26303d]"><span>转出合计</span><strong className="tabular-nums">{figures ? money(figures.outflow) : '—'}</strong></div>
    </fieldset>
    <footer className="flex justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" disabled={saving} onClick={() => void close()} className={button}>取消</button><button type="submit" disabled={saving} className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50">{saving ? '保存中...' : '保存转账'}</button></footer>
  </form></DocumentDialog>
}
