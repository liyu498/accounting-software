import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { Eye, FilePenLine, Landmark, ListChecks, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { BankAutoReconciliationDialog } from '../../components/operations/BankAutoReconciliationDialog'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { BankTransactionDocument } from '../../components/operations/BankLedgerTable'
import { LedgerAmount } from '../../components/operations/LedgerAnalysisTables'
import { bankReconciliationApi, bankTransactionApi, type BankReconciliationRecord, type BankTransaction } from '../../lib/api'
import { moneyDifference, validateBankCollection, validateReconciliationCollection } from '../../lib/financialSourceValidation.js'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { isTauri } from '../../lib/tauri'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type ReconciliationDraft = { reconciliationNo: string; reconciliationDate: string; bankTransactionId: string; accountName: string; transactionNo: string; summary: string; bankAmount: string; bookAmount: string; voucherNo: string; matchStatus: string; owner: string; status: string; note: string }
type Sources = { records: BankReconciliationRecord[]; transactions: BankTransaction[] }
const emptyDraft: ReconciliationDraft = { reconciliationNo: '', reconciliationDate: '', bankTransactionId: '', accountName: '', transactionNo: '', summary: '', bankAmount: '', bookAmount: '', voucherNo: '', matchStatus: '待人工对账', owner: '', status: '待处理', note: '' }
const state = (record: BankReconciliationRecord) => Math.abs(record.differenceAmount) >= 0.005 ? '有差异' : record.status === '已完成' ? '已核对' : '待核对'
const toolBaseClass = 'inline-flex h-8 items-center justify-center gap-1 rounded-md border px-2.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50'
const toolClass = `${toolBaseClass} border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a]`
const activeToolClass = `${toolBaseClass} border-[#145369] bg-[#145369] text-white hover:bg-[#0f4052] dark:border-[#67c6df] dark:bg-[#1a6780] dark:text-white dark:hover:bg-[#1f7894]`
const inputClass = 'h-8 min-w-0 max-w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
const draftFromRecord = (row: BankReconciliationRecord): ReconciliationDraft => ({ reconciliationNo: row.reconciliationNo, reconciliationDate: row.reconciliationDate, bankTransactionId: row.bankTransactionId || '', accountName: row.accountName, transactionNo: row.transactionNo, summary: row.summary || '', bankAmount: row.bankAmount.toFixed(2), bookAmount: row.bookAmount.toFixed(2), voucherNo: row.voucherNo || '', matchStatus: row.matchStatus || '待人工对账', owner: row.owner || '', status: row.status, note: row.note || '' })

export function BankReconciliationWorkspace() {
  const companyId = useCompanyStore(row => row.selectedCompanyId) || (isTauri ? null : 'browser-preview-company')
  const company = useCompanyStore(state => state.companies.find(row => row.id === companyId))
  const periods = usePeriodStore(state => state.periods)
  const currentPeriodId = usePeriodStore(state => state.currentPeriodId)
  const setCurrentPeriod = usePeriodStore(state => state.setCurrentPeriod)
  const fetchPeriods = usePeriodStore(state => state.fetchPeriods)
  const currentPeriod = periods.find(row => row.id === currentPeriodId && row.company_id === companyId) || (!isTauri ? loadBrowserPreviewOpenPeriod(companyId) : undefined)
  const period = previewPeriodLabel(currentPeriod)
  const queryScope = JSON.stringify([companyId, period, currentPeriod?.id])
  const [scope, setScope] = useState('全部')
  const [keyword, setKeyword] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [draft, setDraft] = useState(emptyDraft)
  const [editorScope, setEditorScope] = useState<string | null>(null)
  const [editingRecord, setEditingRecord] = useState<BankReconciliationRecord | null>(null)
  const [autoScope, setAutoScope] = useState<string | null>(null)
  const [showEditor, setShowEditor] = useState(false)
  const [viewRecord, setViewRecord] = useState<BankReconciliationRecord | null>(null)
  const [viewTransaction, setViewTransaction] = useState<BankTransaction | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => { if (companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, periods, fetchPeriods])
  const { rows: sources, ready, loading, error, refresh, captureScope, isCurrent } = useScopedCollection<Sources>(queryScope, async () => {
    const reconciliation = await bankReconciliationApi.getBankReconciliationRecords({ companyId, period })
    if (!reconciliation.success) throw new Error(reconciliation.error || '读取对账记录失败')
    const bank = await bankTransactionApi.getBankTransactions({ companyId, period })
    if (!bank.success) throw new Error(bank.error || '读取银行来源流水失败')
    return [{ records: validateReconciliationCollection(reconciliation.data || [], { companyId, period }), transactions: validateBankCollection(bank.data || [], { companyId, period }) }]
  }, Boolean(companyId && period))
  const records = sources[0]?.records || []
  const transactions = sources[0]?.transactions || []
  const writable = ready && currentPeriod?.status === 'open'
  useEffect(() => { setShowEditor(false); setAutoScope(null); setViewRecord(null); setViewTransaction(null); setSaving(false); setEditingRecord(null); setPage(1); setNotice(null) }, [queryScope])
  const filtered = useMemo(() => records.filter(row => (scope === '全部' || (scope === '未达账项' ? row.matchStatus === '未达账项' : state(row) === scope)) && [row.reconciliationNo, row.transactionNo, row.accountName, row.summary, row.voucherNo, row.owner].join(' ').toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase())), [sources, scope, keyword])
  const pagination = paginateOperationalRows(filtered, page, pageSize)
  const openCreate = () => { if (!writable) return; setEditorScope(queryScope); setEditingRecord(null); setDraft({ ...emptyDraft, reconciliationDate: currentPeriod.end_date }); setNotice(null); setShowEditor(true) }
  const openEdit = (row: BankReconciliationRecord) => { if (!writable) return; setEditorScope(queryScope); setEditingRecord(row); setDraft(draftFromRecord(row)); setNotice(null); setShowEditor(true) }
  const saveRecord = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!writable || editorScope !== queryScope || saving) return
    const bankAmount = Number(draft.bankAmount); const bookAmount = Number(draft.bookAmount)
    if (!draft.reconciliationNo.trim() || !draft.accountName.trim() || !draft.transactionNo.trim() || !draft.reconciliationDate || !draft.bankAmount.trim() || !draft.bookAmount.trim() || ![bankAmount, bookAmount].every(Number.isFinite) || bankAmount < 0 || bookAmount < 0 || bankAmount >= 1e11 || bookAmount >= 1e11) { setNotice('请补齐对账编号、日期、账户、流水号及有效的金额，单笔金额须小于一千亿元。'); return }
    if (!draft.reconciliationDate.startsWith(period + '-')) { setNotice('对账日期不属于当前账期。'); return }
    if (!['待处理', '已完成', '异常'].includes(draft.status) || !['待人工对账', '已匹配', '未达账项', '金额不符'].includes(draft.matchStatus)) { setNotice('请选择有效的对账状态和匹配结论。'); return }
    if (draft.status === '已完成' && (moneyDifference(bankAmount, bookAmount) !== 0 || draft.matchStatus !== '已匹配')) { setNotice('有差异或尚未标记已匹配的记录不能设为已完成。'); return }
    const source = transactions.find(row => row.id === draft.bankTransactionId)
    if (draft.bankTransactionId && (!source || source.accountName !== draft.accountName || source.serialNo !== draft.transactionNo || moneyDifference(source.incomeAmount || source.expenseAmount, bankAmount) !== 0)) { setNotice('来源流水已变化，请重新选择流水并核对金额。'); return }
    const expected = captureScope()
    setSaving(true)
    const input = { companyId, period, reconciliationNo: draft.reconciliationNo.trim(), reconciliationDate: draft.reconciliationDate, bankTransactionId: draft.bankTransactionId || undefined, accountName: draft.accountName.trim(), transactionNo: draft.transactionNo.trim(), summary: draft.summary.trim() || undefined, bankAmount, bookAmount, voucherNo: draft.voucherNo.trim() || undefined, matchStatus: draft.matchStatus, owner: draft.owner.trim() || undefined, status: draft.status, note: draft.note.trim() || undefined }
    const result = editingRecord ? await bankReconciliationApi.updateBankReconciliationRecord({ ...input, id: editingRecord.id }) : await bankReconciliationApi.createBankReconciliationRecord(input)
    if (!isCurrent(expected)) return
    setSaving(false)
    if (!result.success) { setNotice('保存对账失败：' + result.error); return }
    setShowEditor(false); setNotice('对账记录已保存，未生成或审核凭证。')
    await refresh()
  }
  const cell = 'break-words border-b border-slate-200 px-2.5 py-2 align-top dark:border-[#26303d]'
  const number = (row: BankReconciliationRecord) => <button type="button" aria-label={'查看对账 ' + row.reconciliationNo} onClick={() => setViewRecord(row)} className="break-all text-left font-mono text-[#145369] hover:underline dark:text-[#67c6df]">{row.reconciliationNo}</button>
  const actions = (row: BankReconciliationRecord) => <div role="group" aria-label={row.reconciliationNo + '操作'} className="flex justify-end gap-1"><button type="button" title="编辑对账" aria-label="编辑对账" disabled={!writable || saving} onClick={() => openEdit(row)} className={toolClass}><FilePenLine className="h-3.5 w-3.5" /></button>{row.bankTransactionId && <button type="button" title="查看来源流水" aria-label="查看来源流水" disabled={!transactions.some(item => item.id === row.bankTransactionId)} onClick={() => setViewTransaction(transactions.find(item => item.id === row.bankTransactionId))} className={toolClass}><Eye className="h-3.5 w-3.5" /></button>}</div>
  return <main className="min-w-0 text-slate-900 dark:text-slate-100"><section data-operational-export-root className="min-w-0 rounded-lg border border-slate-200/90 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]"><h1 className="flex items-center gap-2 text-base font-semibold"><Landmark className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />银行对账</h1><div className="flex flex-wrap gap-2"><WorkspaceRulesButton><p className="py-2 text-slate-500 dark:text-slate-400">对账清单差异为银行金额减登记账面金额；手工录入的凭证号仅作备注。银企自动对账另按绑定银行科目预检余额调节表，使用本地流水和凭证，不读取或调用银行外部系统。</p>{notice && <p className="py-2">{notice}</p>}</WorkspaceRulesButton><OperationalExportActions sourceResource="bank" title="银行对账清单" companyName={company?.name} periodLabel={period} disabled={!ready} exportHeaders={['对账日期', '对账号', '流水号', '银行账户', '银行金额', '登记账面金额', '差异', '凭证号备注', '负责人', '处理状态', '匹配结论']} exportRows={filtered.map(row => [row.reconciliationDate, row.reconciliationNo, row.transactionNo, row.accountName, row.bankAmount, row.bookAmount, row.differenceAmount, row.voucherNo || '', row.owner || '', state(row), row.matchStatus || '待人工对账'])} onNotice={setNotice} /><button type="button" onClick={() => void refresh()} disabled={loading || saving} className={toolClass}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" disabled={!writable || saving} onClick={() => setAutoScope(queryScope)} className={toolClass}><ListChecks className="h-3.5 w-3.5" />银企自动对账</button><button type="button" disabled={!writable} onClick={openCreate} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50"><Plus className="h-3.5 w-3.5" />新建对账</button></div></header>
    <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]"><select aria-label="银行对账账期" value={currentPeriod?.id || ''} onChange={event => setCurrentPeriod(event.target.value)} className={inputClass}><option value="" disabled>选择账期</option>{periods.filter(row => row.company_id === companyId).map(row => <option value={row.id} key={row.id}>{row.period_year}-{String(row.period_month).padStart(2, '0')}{row.status === 'open' ? '' : ' · 已结账'}</option>)}</select>{ready && <><span>对账记录 {records.length} 笔</span><span>待核对 {records.filter(row => state(row) === '待核对').length} 笔</span><span>差异绝对值合计 <LedgerAmount value={records.reduce((sum, row) => sum + Math.abs(row.differenceAmount), 0)} /></span></>}<span className="ml-auto text-slate-500 dark:text-slate-400">单位：元</span></div>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d]"><div className="flex flex-wrap gap-1">{['全部', '待核对', '有差异', '已核对', '未达账项'].map(value => <button key={value} type="button" aria-pressed={scope === value} onClick={() => { setScope(value); setPage(1) }} className={scope === value ? activeToolClass : toolClass}>{value}</button>)}</div><input type="search" aria-label="搜索银行对账" placeholder="对账号 / 流水号 / 凭证号备注" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} className={inputClass} /></div>
    {error && <p role="alert" className="p-4 text-xs text-red-700 dark:text-red-300">读取银行对账失败：{error}</p>}{notice && <p role="status" className="px-4 py-2 text-xs">{notice}</p>}{loading && <p className="p-4 text-xs">正在读取对账及来源流水...</p>}{!period && <p className="p-4 text-xs">请选择当前账套的账期。</p>}
    {ready && <><section className="@container min-w-0"><table aria-label="银行对账清单" className="hidden w-full table-fixed border-collapse text-xs @[58rem]:table"><colgroup>{[17, 20, 12, 12, 12, 17, 10].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50/90 text-slate-600 dark:bg-[#18202a] dark:text-slate-300"><tr>{['对账号 / 日期', '账户 / 流水', '银行金额', '登记账面金额', '差异', '状态 / 凭证号备注', '操作'].map(label => <th key={label} scope="col" className={cell + ' text-left font-medium'}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row => <tr key={row.id}><th scope="row" className={cell + ' text-left font-normal'}>{number(row)}<small className="mt-1 block text-slate-500 dark:text-slate-400">{row.reconciliationDate}</small></th><td className={cell}>{row.accountName}<small className="mt-1 block break-all text-slate-500 dark:text-slate-400">{row.transactionNo}</small></td>{[row.bankAmount, row.bookAmount, row.differenceAmount].map((value, index) => <td key={index} className={cell + ' text-right tabular-nums'}><LedgerAmount value={value} /></td>)}<td className={cell}>{state(row)} · {row.matchStatus || '待人工对账'}<small className="mt-1 block text-slate-500 dark:text-slate-400">{row.voucherNo || '无凭证号备注'} · {row.owner || '未分配'}</small></td><td className={cell}>{actions(row)}</td></tr>)}</tbody></table><div className="divide-y divide-slate-200 @[58rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row => <section key={row.id} className="min-w-0 px-3 py-3 text-xs"><div className="flex flex-wrap justify-between gap-2">{number(row)}<span>{state(row)}</span></div><p className="mt-2 break-words">{row.accountName} · {row.transactionNo}</p><dl className="mt-3 grid grid-cols-3 gap-3">{['银行金额', '登记账面金额', '差异'].map((label, index) => <div key={label} className="min-w-0"><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className="mt-1 tabular-nums"><LedgerAmount value={[row.bankAmount, row.bookAmount, row.differenceAmount][index]} /></dd></div>)}</dl><div className="mt-3">{actions(row)}</div></section>)}</div></section>{!filtered.length && <p className="p-4 text-center text-xs">当前筛选没有对账记录。</p>}<OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} /></>}
  </section>
  {autoScope === queryScope && writable && companyId && period && currentPeriod && <BankAutoReconciliationDialog key={queryScope} companyId={companyId} periodId={currentPeriod.id} period={period} endDate={currentPeriod.end_date} onClose={() => setAutoScope(null)} onComplete={message => { setAutoScope(null); setNotice(message); void refresh() }} />}
  {viewRecord && viewRecord.companyId === companyId && viewRecord.period === period && <DocumentDialog title={'对账记录 · ' + viewRecord.reconciliationNo} label="银行对账详情" onClose={() => setViewRecord(null)} width="max-w-3xl"><dl className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">{[['对账号', viewRecord.reconciliationNo], ['对账日期', viewRecord.reconciliationDate], ['银行账户', viewRecord.accountName], ['流水号', viewRecord.transactionNo], ['凭证号备注', viewRecord.voucherNo || '无'], ['处理状态', state(viewRecord)], ['交易摘要', viewRecord.summary || '无'], ['差异说明', viewRecord.note || '无']].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}{['银行金额', '登记账面金额', '差异'].map((label, index) => <div key={label}><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1"><LedgerAmount value={[viewRecord.bankAmount, viewRecord.bookAmount, viewRecord.differenceAmount][index]} /></dd></div>)}</dl></DocumentDialog>}
  {viewTransaction && viewTransaction.companyId === companyId && viewTransaction.period === period && <BankTransactionDocument row={viewTransaction} onClose={() => setViewTransaction(null)} />}
  {showEditor && editorScope === queryScope && <ReconciliationEditor transactions={transactions} draft={draft} saving={saving} notice={notice} onChange={setDraft} onClose={() => setShowEditor(false)} onSubmit={saveRecord} />}
  </main>
}

function ReconciliationEditor({ transactions, draft, saving, notice, onChange, onClose, onSubmit }: { transactions: BankTransaction[]; draft: ReconciliationDraft; saving: boolean; notice: string | null; onChange: (draft: ReconciliationDraft) => void; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const initial = useRef(JSON.stringify(draft))
  const [keyword, setKeyword] = useState('')
  const close = async () => { if (!saving && (initial.current === JSON.stringify(draft) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的对账修改？' }))) onClose() }
  const chooseTransaction = (id: string) => {
    const row = transactions.find(row => row.id === id)
    onChange(row ? { ...draft, bankTransactionId: row.id, accountName: row.accountName, transactionNo: row.serialNo, summary: row.summary || '', bankAmount: (row.incomeAmount || row.expenseAmount).toFixed(2) } : { ...draft, bankTransactionId: '' })
  }
  const fields: Array<{ key: keyof ReconciliationDraft; label: string; type?: string; required?: boolean; locked?: boolean }> = [{ key: 'reconciliationNo', label: '对账单号', required: true }, { key: 'reconciliationDate', label: '对账日期', type: 'date', required: true }, { key: 'accountName', label: '银行账户', required: true, locked: true }, { key: 'transactionNo', label: '流水号', required: true, locked: true }, { key: 'bankAmount', label: '银行金额', type: 'number', required: true, locked: true }, { key: 'bookAmount', label: '登记账面金额', type: 'number', required: true }, { key: 'voucherNo', label: '凭证号备注' }, { key: 'owner', label: '负责人' }, { key: 'summary', label: '交易摘要' }, { key: 'note', label: '差异说明' }]
  const filtered = transactions.filter(row => row.id === draft.bankTransactionId || [row.serialNo, row.accountName, row.counterparty, row.summary].join(' ').toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase()))
  return <DocumentDialog title="银行对账录入" label="银行对账编辑" onClose={() => void close()} busy={saving} width="max-w-3xl"><form onSubmit={onSubmit}>{notice && <p role="alert" className="px-4 py-2 text-xs">{notice}</p>}<fieldset disabled={saving} className="grid min-w-0 gap-3 p-4 text-xs sm:grid-cols-2"><div className="grid min-w-0 gap-2 sm:col-span-2"><input type="search" aria-label="搜索来源流水" value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="流水号 / 账户 / 对方 / 摘要" className={inputClass} /><label className="grid min-w-0 gap-1">来源银行流水<select aria-label="来源银行流水" value={draft.bankTransactionId} onChange={event => chooseTransaction(event.target.value)} className={inputClass}><option value="">手工登记（无流水关联）</option>{filtered.map(row => <option key={row.id} value={row.id}>{row.transactionDate} · {row.serialNo} · {row.accountName}</option>)}</select></label></div>{fields.map(field => <label key={field.key} className="grid min-w-0 gap-1"><span>{field.label}{field.required ? ' *' : ''}</span><input required={field.required} type={field.type || 'text'} min={field.type === 'number' ? '0' : undefined} max={field.type === 'number' ? '99999999999.99' : undefined} step={field.type === 'number' ? '0.01' : undefined} readOnly={field.locked && Boolean(draft.bankTransactionId)} value={draft[field.key]} onChange={event => onChange({ ...draft, [field.key]: event.target.value })} className={inputClass + (field.locked && draft.bankTransactionId ? ' bg-slate-50 dark:bg-[#19212b]' : '')} /></label>)}{([{ key: 'status', label: '处理状态', options: ['待处理', '已完成', '异常'] }, { key: 'matchStatus', label: '匹配结论', options: ['待人工对账', '已匹配', '未达账项', '金额不符'] }] as const).map(field => <label key={field.key} className="grid min-w-0 gap-1">{field.label}<select value={draft[field.key]} onChange={event => onChange({ ...draft, [field.key]: event.target.value })} className={inputClass}>{[...new Set([...field.options, draft[field.key]])].map(option => <option key={option} value={option}>{option}</option>)}</select></label>)}<p className="sm:col-span-2">差异：{draft.bankAmount.trim() && draft.bookAmount.trim() && [Number(draft.bankAmount), Number(draft.bookAmount)].every(Number.isFinite) ? moneyDifference(Number(draft.bankAmount), Number(draft.bookAmount)).toFixed(2) : '待填写'}</p></fieldset><footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]"><button type="button" disabled={saving} onClick={() => void close()} className={toolClass}>取消</button><button type="submit" disabled={saving} className="h-8 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50">{saving ? '保存中...' : '保存对账'}</button></footer></form></DocumentDialog>
}
