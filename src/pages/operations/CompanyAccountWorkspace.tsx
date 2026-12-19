import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { Eye, FilePenLine, Plus, Power, RefreshCw, Search, WalletCards } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { accountMappingIssue, selectableAccountSubjects, validateAccountSubjects, validateCompanyAccounts } from '../../lib/companyAccountMapping.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import type { AccountCode } from '../../stores/accountStore'
import { companyAccountApi, type CompanyAccount, type CompanyAccountInput } from '../../stores/companyAccountStore'
import { useCompanyStore } from '../../stores/companyStore'

type AccountDraft = { accountName: string; accountType: string; bankName: string; accountNumber: string; subjectCode: string; openingBalance: string; attachmentNote: string; status: CompanyAccount['status'] }
type AccountSources = { accounts: CompanyAccount[]; subjects: AccountCode[] }
const previewStorageKey = 'accounting-preview-company-accounts-v2'
const accountTypes = ['银行账户', '现金账户', '第三方支付账户', '其他资金账户']
const emptyDraft = (): AccountDraft => ({ accountName: '', accountType: '银行账户', bankName: '', accountNumber: '', subjectCode: '', openingBalance: '0', attachmentNote: '', status: '启用' })
const buttonClass = 'inline-flex h-8 items-center justify-center gap-1 border border-slate-300 px-2 text-xs disabled:opacity-50 dark:border-[#2e3a4a]'
const inputClass = 'h-9 w-full min-w-0 border border-slate-300 bg-transparent px-2 text-sm dark:border-[#2e3a4a]'
const money = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const mask = (value: string) => value.length <= 4 ? value : '*'.repeat(Math.max(4, value.length - 4)) + value.slice(-4)

function previewAccounts(companyId: string): CompanyAccount[] {
  const rows = JSON.parse(localStorage.getItem(previewStorageKey) || '[]')
  if (!Array.isArray(rows)) throw new Error('浏览器账户档案无效')
  return validateCompanyAccounts(rows.filter(row => row?.company_id === companyId), companyId)
}
function persistPreview(companyId: string, accounts: CompanyAccount[]) {
  const rows = JSON.parse(localStorage.getItem(previewStorageKey) || '[]')
  if (!Array.isArray(rows)) throw new Error('浏览器账户档案无效')
  localStorage.setItem(previewStorageKey, JSON.stringify([...rows.filter(row => row?.company_id !== companyId), ...accounts]))
}
function fromAccount(row: CompanyAccount): AccountDraft {
  return { accountName: row.account_name, accountType: row.account_type, bankName: row.bank_name || '', accountNumber: row.account_number, subjectCode: row.subject_code, openingBalance: String(row.opening_balance), attachmentNote: row.attachment_note || '', status: row.status }
}

export function CompanyAccountWorkspace() {
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const scope = JSON.stringify([companyId])
  const { rows, ready, loading, error, refresh, captureScope, isCurrent } = useScopedCollection<AccountSources>(scope, async () => {
    const accounts = isTauri ? await companyAccountApi.getAll(companyId!) : previewAccounts(companyId!)
    const subjects = await invoke<AccountCode[]>('get_account_codes', { companyId })
    return [{ accounts: validateCompanyAccounts(accounts, companyId), subjects: validateAccountSubjects(subjects, companyId) }]
  }, Boolean(companyId))
  const accounts = rows[0]?.accounts || []
  const subjects = rows[0]?.subjects || []
  const [keyword, setKeyword] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [notice, setNotice] = useState<string | null>(null)
  const [editing, setEditing] = useState<CompanyAccount | null | undefined>(undefined)
  const [viewing, setViewing] = useState<CompanyAccount | null>(null)
  const [editorScope, setEditorScope] = useState('')
  const [draft, setDraft] = useState<AccountDraft>(emptyDraft)
  const [saving, setSaving] = useState(false)
  useEffect(() => { setEditing(undefined); setViewing(null); setSaving(false); setNotice(null); setPage(1); setKeyword(''); setTypeFilter('all'); setStatusFilter('all') }, [scope])
  const options = selectableAccountSubjects(subjects, companyId)
  const issue = (row: CompanyAccount) => accountMappingIssue(row, accounts, subjects)
  const subjectName = (row: CompanyAccount) => subjects.find(subject => subject.code === row.subject_code)?.name
  const filtered = useMemo(() => accounts.filter(row => (typeFilter === 'all' || row.account_type === typeFilter) && (statusFilter === 'all' || row.status === statusFilter) && [row.account_name, row.account_number, row.bank_name, row.subject_code].join(' ').toLowerCase().includes(keyword.trim().toLowerCase())), [accounts, keyword, statusFilter, typeFilter])
  const pagination = paginateOperationalRows(filtered, page, pageSize)
  const exportHeaders = ['账户名称', '账户类型', '开户机构', '账户号码', '默认科目编码', '默认科目名称', '关联状态', '档案登记期初金额', '状态', '备注']
  const exportRows = filtered.map(row => [row.account_name, row.account_type, row.bank_name || '', mask(row.account_number), row.subject_code, subjectName(row) || '', issue(row) || '已关联', row.opening_balance, row.status, row.attachment_note || ''])
  const openEditor = (row: CompanyAccount | null) => {
    if (!ready || saving) return
    setEditorScope(scope); setEditing(row); setNotice(null)
    const next = row ? fromAccount(row) : emptyDraft()
    if (row && !options.some(option => option.code === row.subject_code)) next.subjectCode = ''
    setDraft(next)
  }
  const write = async (row: CompanyAccount | null, input: CompanyAccountInput) => {
    if (isTauri) return row ? companyAccountApi.update(row.id, input) : companyAccountApi.create(input)
    const now = new Date().toISOString()
    const record: CompanyAccount = { id: row?.id || `preview-account-${crypto.randomUUID()}`, company_id: input.companyId, account_name: input.accountName, account_type: input.accountType, bank_name: input.bankName || null, account_number: input.accountNumber, subject_code: input.subjectCode, opening_balance: input.openingBalance, attachment_note: input.attachmentNote || null, status: input.status, created_at: row?.created_at || now, updated_at: now }
    persistPreview(input.companyId, row ? accounts.map(item => item.id === row.id ? record : item) : [...accounts, record])
    return record
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!companyId || !ready || saving || editing === undefined || editorScope !== scope) return
    const openingBalance = draft.openingBalance.trim() === '' ? NaN : Number(draft.openingBalance)
    if (!draft.accountName.trim() || !draft.accountNumber.trim() || !options.some(row => row.code === draft.subjectCode) || !Number.isFinite(openingBalance)) { setNotice('请填写账户名称、号码、有效登记金额，并选择一项明细科目。'); return }
    if (accounts.some(row => row.id !== editing?.id && row.account_number === draft.accountNumber.trim())) { setNotice('该账户号码已经登记。'); return }
    if (draft.status === '启用' && accounts.some(row => row.id !== editing?.id && row.status === '启用' && row.subject_code === draft.subjectCode)) { setNotice('该明细科目已关联其他启用账户，请使用独立明细科目。'); return }
    const input: CompanyAccountInput = { companyId, accountName: draft.accountName.trim(), accountType: draft.accountType, bankName: draft.bankName.trim() || undefined, accountNumber: draft.accountNumber.trim(), subjectCode: draft.subjectCode, openingBalance, attachmentNote: draft.attachmentNote.trim() || undefined, status: draft.status }
    const expected = captureScope(); setSaving(true)
    try {
      await write(editing, input)
      if (!isCurrent(expected)) return
      setEditing(undefined); setNotice('账户档案已保存。'); await refresh()
    } catch (failure) { if (isCurrent(expected)) setNotice(`保存账户档案失败：${String(failure)}`) }
    finally { if (isCurrent(expected)) setSaving(false) }
  }
  const toggle = async (row: CompanyAccount) => {
    if (!ready || !companyId || saving) return
    if (row.status === '停用' && issue(row)) { openEditor(row); setNotice('请先选择有效的独立明细科目再启用账户。'); return }
    const next = row.status === '启用' ? '停用' : '启用'
    if (!await confirmAction(`确认${next}账户“${row.account_name}”（尾号 ${row.account_number.slice(-4)}）？不改写历史流水和凭证。`)) return
    const expected = captureScope(); setSaving(true)
    try {
      await write(row, { companyId, accountName: row.account_name, accountType: row.account_type, bankName: row.bank_name || undefined, accountNumber: row.account_number, subjectCode: row.subject_code, openingBalance: row.opening_balance, attachmentNote: row.attachment_note || undefined, status: next })
      if (!isCurrent(expected)) return
      setNotice(`账户已${next}。`); await refresh()
    } catch (failure) { if (isCurrent(expected)) setNotice(`${next}失败：${String(failure)}`) }
    finally { if (isCurrent(expected)) setSaving(false) }
  }
  const actions = (row: CompanyAccount) => <div role="group" aria-label={`${row.account_number.slice(-4)}账户操作`} className="flex justify-end gap-1">
    <button type="button" onClick={() => setViewing(row)} title="查看账户" aria-label="查看账户" className={buttonClass + ' w-8 px-0'}><Eye className="h-3.5 w-3.5" /></button>
    <button type="button" disabled={saving} onClick={() => openEditor(row)} title="编辑账户" aria-label="编辑账户" className={buttonClass + ' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5" /></button>
    <button type="button" disabled={saving} onClick={() => void toggle(row)} title={row.status === '启用' ? '停用账户' : '启用账户'} aria-label={row.status === '启用' ? '停用账户' : '启用账户'} className={buttonClass + ' w-8 px-0'}><Power className="h-3.5 w-3.5" /></button>
  </div>
  return <main className="min-h-full min-w-0 bg-slate-50 p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]"><h1 className="flex items-center gap-2 text-base font-semibold"><WalletCards className="h-4 w-4" />账户登记</h1><div className="flex flex-wrap gap-2"><WorkspaceRulesButton><p className="mt-3 leading-6 text-slate-600 dark:text-slate-400">登记期初金额仅为账户档案资料，不作为总账期初或自动对账余额。每个启用账户关联独立明细科目；历史未关联记录保留原值。停用不改写历史流水或凭证。此处不发起银行付款。</p></WorkspaceRulesButton><OperationalExportActions sourceResource="bank" title="账户档案清单" companyName={company?.name} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!ready} onNotice={setNotice} /><button type="button" onClick={() => void refresh()} disabled={saving} className={buttonClass}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" onClick={() => openEditor(null)} disabled={!ready || saving} className={buttonClass + ' border-[#145369] bg-[#145369] text-white'}><Plus className="h-3.5 w-3.5" />新增账户</button></div></header>
      <div className="grid grid-cols-2 divide-x divide-slate-200 border-b border-slate-200 sm:grid-cols-4 dark:divide-[#26303d] dark:border-[#26303d]">{[['账户数量', accounts.length], ['启用账户', accounts.filter(row => row.status === '启用').length], ['银行账户', accounts.filter(row => row.account_type === '银行账户').length], ['待完善科目', accounts.filter(row => issue(row)).length]].map(([label, value]) => <div key={label} className="px-4 py-3"><p className="text-xs text-slate-600 dark:text-slate-400">{label}</p><p className="mt-1 text-lg font-semibold tabular-nums">{ready ? value : '—'}</p></div>)}</div>
      <div className="grid gap-2 border-b border-slate-200 p-3 sm:grid-cols-[minmax(0,1fr)_10rem_8rem] dark:border-[#26303d]"><label className="relative min-w-0"><Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-500" /><input aria-label="搜索账户" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} placeholder="账户 / 号码 / 科目" className={inputClass + ' pl-8'} /></label><select aria-label="账户类型筛选" value={typeFilter} onChange={event => { setTypeFilter(event.target.value); setPage(1) }} className={inputClass}><option value="all">全部类型</option>{accountTypes.map(type => <option key={type}>{type}</option>)}</select><select aria-label="账户状态筛选" value={statusFilter} onChange={event => { setStatusFilter(event.target.value); setPage(1) }} className={inputClass}><option value="all">全部状态</option><option>启用</option><option>停用</option></select></div>
      {notice && editing === undefined && <p role="status" className="px-4 py-2 text-xs">{notice}</p>}
      {error && <p role="alert" className="px-4 py-3 text-sm text-red-700 dark:text-red-300">账户或科目读取失败：{error}</p>}
      {!companyId && <p className="p-6 text-center text-sm">请先选择账套。</p>}
      {loading && <p className="p-6 text-center text-sm">正在读取账户与科目...</p>}
      {ready && <div className="@container min-w-0">
        <div className="hidden @[56rem]:block"><table className="w-full table-fixed text-left text-xs"><colgroup>{['20%', '17%', '18%', '17%', '12%', '16%'].map((width, index) => <col key={index} style={{ width }} />)}</colgroup><thead className="border-b border-slate-200 bg-slate-50 dark:border-[#26303d] dark:bg-[#18202a]"><tr>{['账户 / 开户机构', '账户号码 / 类型', '明细科目', '关联状态', '登记期初金额', '操作'].map(label => <th key={label} className={'px-3 py-3 font-medium ' + (['登记期初金额', '操作'].includes(label) ? 'text-right' : '')}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row => <tr key={row.id} className="border-b border-slate-100 align-top dark:border-[#26303d]"><td className="break-words px-3 py-3"><button type="button" onClick={() => setViewing(row)} className="text-left font-medium text-[#145369] dark:text-[#67c6df]">{row.account_name}</button><p className="mt-1 text-slate-600 dark:text-slate-400">{row.bank_name || '—'}</p></td><td className="break-all px-3 py-3"><p className="font-mono">{mask(row.account_number)}</p><p className="mt-1 text-slate-600 dark:text-slate-400">{row.account_type} · {row.status}</p></td><td className="break-words px-3 py-3"><p>{row.subject_code || '—'}</p><p className="mt-1 text-slate-600 dark:text-slate-400">{subjectName(row) || ''}</p></td><td className="break-words px-3 py-3">{issue(row) || '已关联'}</td><td className="break-all px-3 py-3 text-right tabular-nums">{money(row.opening_balance)}</td><td className="px-3 py-3">{actions(row)}</td></tr>)}</tbody></table></div>
        <div className="divide-y divide-slate-200 @[56rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row => <article key={row.id} className="min-w-0 px-3 py-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="min-w-0 break-words text-sm font-medium">{row.account_name}</h2><span className="shrink-0">{row.status}</span></div><dl className="mt-3 grid grid-cols-2 gap-3">{[['账户号码', mask(row.account_number)], ['账户类型', row.account_type], ['明细科目', [row.subject_code, subjectName(row)].filter(Boolean).join(' · ') || '—'], ['关联状态', issue(row) || '已关联'], ['开户机构', row.bank_name || '—'], ['登记期初金额', money(row.opening_balance)]].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-all">{value}</dd></div>)}</dl><div className="mt-3">{actions(row)}</div></article>)}</div>
        {!filtered.length && <p className="p-6 text-center text-sm">当前筛选没有账户档案。</p>}
        <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />
      </div>}
    </section>
    {viewing && viewing.company_id === companyId && <DocumentDialog title="账户档案详情" onClose={() => setViewing(null)} width="max-w-2xl"><dl className="grid gap-4 p-4 text-sm sm:grid-cols-2">{[['账户名称', viewing.account_name], ['账户类型', viewing.account_type], ['开户机构', viewing.bank_name || '—'], ['账户号码', viewing.account_number], ['默认科目', viewing.subject_code || '待关联'], ['关联状态', issue(viewing) || '已关联'], ['登记期初金额', money(viewing.opening_balance)], ['状态', viewing.status], ['备注', viewing.attachment_note || '—']].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-all">{value}</dd></div>)}</dl></DocumentDialog>}
    {editing !== undefined && editorScope === scope && <AccountEditor key={editing?.id || 'new'} draft={draft} originalSubject={editing?.subject_code} editing={Boolean(editing)} options={options} saving={saving} notice={notice} onChange={setDraft} onClose={() => setEditing(undefined)} onSubmit={save} />}
  </main>
}

function AccountEditor({ draft, originalSubject, editing, options, saving, notice, onChange, onClose, onSubmit }: { draft: AccountDraft; originalSubject?: string; editing: boolean; options: AccountCode[]; saving: boolean; notice: string | null; onChange: (draft: AccountDraft) => void; onClose: () => void; onSubmit: (event: FormEvent) => void }) {
  const initial = useRef(JSON.stringify(draft))
  const close = async () => { if (!saving && (initial.current === JSON.stringify(draft) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的账户修改？' }))) onClose() }
  return <DocumentDialog title={editing ? '编辑账户档案' : '新增账户档案'} onClose={() => void close()} busy={saving} width="max-w-2xl"><form onSubmit={onSubmit}>
    {notice && <p role="alert" className="px-4 py-2 text-xs">{notice}</p>}
    <fieldset disabled={saving} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">
      <label className="grid min-w-0 gap-1">账户名称<input aria-label="账户名称" required value={draft.accountName} onChange={event => onChange({ ...draft, accountName: event.target.value })} className={inputClass} /></label>
      <label className="grid min-w-0 gap-1">账户类型<select value={draft.accountType} onChange={event => onChange({ ...draft, accountType: event.target.value })} className={inputClass}>{accountTypes.map(type => <option key={type}>{type}</option>)}</select></label>
      <label className="grid min-w-0 gap-1">开户机构<input value={draft.bankName} onChange={event => onChange({ ...draft, bankName: event.target.value })} className={inputClass} /></label>
      <label className="grid min-w-0 gap-1">账户号码<input aria-label="账户号码" required value={draft.accountNumber} onChange={event => onChange({ ...draft, accountNumber: event.target.value })} className={inputClass} /></label>
      <div className="min-w-0"><p>默认会计科目</p><VoucherAccountCombobox compact value={draft.subjectCode} options={options} label="默认会计科目" onChange={subjectCode => onChange({ ...draft, subjectCode })} />{originalSubject && !options.some(row => row.code === originalSubject) && <p className="mt-1 break-words text-slate-600 dark:text-slate-400">原登记科目：{originalSubject}</p>}</div>
      <label className="grid min-w-0 gap-1">登记期初金额<input type="number" required step="0.01" value={draft.openingBalance} onChange={event => onChange({ ...draft, openingBalance: event.target.value })} className={inputClass} /></label>
      <label className="grid min-w-0 gap-1">状态<select value={draft.status} onChange={event => onChange({ ...draft, status: event.target.value as CompanyAccount['status'] })} className={inputClass}><option>启用</option><option>停用</option></select></label>
      <label className="grid min-w-0 gap-1">备注<input value={draft.attachmentNote} onChange={event => onChange({ ...draft, attachmentNote: event.target.value })} className={inputClass} /></label>
    </fieldset><footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]"><button type="button" disabled={saving} onClick={() => void close()} className={buttonClass}>取消</button><button type="submit" disabled={saving} className={buttonClass + ' border-[#145369] bg-[#145369] text-white'}>{saving ? '正在保存' : editing ? '保存修改' : '保存账户'}</button></footer>
  </form></DocumentDialog>
}
