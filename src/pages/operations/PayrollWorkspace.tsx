import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { FilePenLine, FilePlus2, ListChecks, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { PayrollBatchDialog } from '../../components/operations/PayrollBatchDialog'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { EmployeePicker, PersonnelFeedback, PersonnelForm, PersonnelHeader, PersonnelSearch, PersonnelSummary, PersonnelVoucherLinks, personnelButton, personnelCell, personnelInput, personnelMoney, personnelPath } from '../../components/operations/PersonnelWorkspaceParts'
import { employeeApi, payrollApi, type Employee, type PayrollRecord } from '../../lib/api'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { payrollFigures, personnelBatchLinks, sumPersonnelMoney, validateEmployees, validatePayroll } from '../../lib/personnelWorkflow.js'
import { isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { buildVoucherSourcePath } from '../../lib/voucherSourceWorkflow.js'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type PayrollDraft = { employeeId: string; baseSalary: string; bonus: string; socialPersonal: string; taxAmount: string }
const emptyDraft = (employeeId = ''): PayrollDraft => ({ employeeId, baseSalary: '', bonus: '0', socialPersonal: '0', taxAmount: '0' })
export function PayrollWorkspace() {
  const navigate = useNavigate(); const [params] = useSearchParams(); const targetId = params.get('employeeId') || ''
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const { periods, currentPeriodId, fetchPeriods } = usePeriodStore()
  const currentPeriod = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const period = previewPeriodLabel(currentPeriod) || (!isTauri ? previewPeriodLabel(loadBrowserPreviewOpenPeriod(selectedCompanyId)) : undefined)
  useEffect(() => { if (companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, fetchPeriods, periods])
  const queryScope = JSON.stringify([companyId, currentPeriodId, period, targetId])
  const { rows, ready, loading, error, refresh, captureScope, isCurrent } = useScopedCollection<{ employees: Employee[]; records: PayrollRecord[] }>(queryScope, async () => {
    const employeeResponse = await employeeApi.getEmployees(companyId!)
    if (!employeeResponse.success) throw new Error(employeeResponse.error || '读取人员失败')
    const employees = validateEmployees(employeeResponse.data, companyId)
    const response = await payrollApi.getPayrollRecords({ companyId: companyId!, period: period! })
    if (!response.success) throw new Error(response.error || '读取薪酬失败')
    return [{ employees, records: validatePayroll(response.data, { companyId, period, employees }) }]
  }, Boolean(companyId && period))
  const employees = rows[0]?.employees || []; const records = rows[0]?.records || []
  const person = (id: string) => employees.find(row => row.id === id)!
  const links = personnelBatchLinks(records); const batchLocked = links.length > 0 || records.some(row => row.status === '已生成凭证')
  const writable = ready && currentPeriod?.status === 'open' && !batchLocked
  const [keyword, setKeyword] = useState(''); const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [batchScope, setBatchScope] = useState('')
  const [viewing, setViewing] = useState<PayrollRecord | null>(null); const [editing, setEditing] = useState<PayrollRecord | null | undefined>(undefined)
  const [draft, setDraft] = useState<PayrollDraft>(() => emptyDraft()); const [editorScope, setEditorScope] = useState('')
  const [saving, setSaving] = useState(false); const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => { setViewing(null); setEditing(undefined); setBatchScope(''); setSaving(false); setNotice(null); setKeyword(''); setPage(1) }, [queryScope])
  const filtered = useMemo(() => records.filter(row => (!targetId || row.employeeId === targetId) && (status === 'all' || (status === 'linked' ? Boolean(row.voucherId) : !row.voucherId)) && [person(row.employeeId).employeeCode, row.employeeName, person(row.employeeId).department].join(' ').toLowerCase().includes(keyword.trim().toLowerCase())), [employees, records, targetId, status, keyword])
  const pagination = paginateOperationalRows(filtered, page, pageSize)
  const total = (field: keyof PayrollRecord) => sumPersonnelMoney(filtered.map(row => row[field]))
  const gross = sumPersonnelMoney(filtered.map(row => payrollFigures(row).gross)); const deductions = sumPersonnelMoney(filtered.map(row => payrollFigures(row).deductions))
  const available = employees.filter(row => row.employmentStatus !== '停用' && (!row.entryDate || row.entryDate.slice(0, 7) <= period!) && !records.some(record => record.employeeId === row.id))
  const waiting = available.filter(row => row.employmentStatus === '在职' && (!targetId || row.id === targetId))
  const exportHeaders = ['人员编码', '姓名', '部门', '账期', '基本工资', '奖金', '应发合计', '个人社保', '登记个税', '扣款合计', '实发工资', '登记状态', '凭证号']
  const exportRows = filtered.map(row => [person(row.employeeId).employeeCode, row.employeeName, person(row.employeeId).department || '', row.period, row.baseSalary, row.bonus, payrollFigures(row).gross, row.socialPersonal, row.taxAmount, payrollFigures(row).deductions, row.netSalary, row.status, row.voucherNumber || '未关联'])
  const openEdit = (row: PayrollRecord | null, employeeId = '') => {
    if (!writable || saving) return
    setEditorScope(queryScope); setEditing(row); setNotice(null)
    setDraft(row ? { employeeId: row.employeeId, baseSalary: String(row.baseSalary), bonus: String(row.bonus), socialPersonal: String(row.socialPersonal), taxAmount: String(row.taxAmount) } : emptyDraft(employeeId || targetId))
  }
  const saveRecord = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!writable || !companyId || !period || saving || editing === undefined || editorScope !== queryScope) return
    const values = { baseSalary: draft.baseSalary.trim() === '' ? NaN : Number(draft.baseSalary), bonus: Number(draft.bonus || 0), socialPersonal: Number(draft.socialPersonal || 0), taxAmount: Number(draft.taxAmount || 0) }
    const employeeId = editing?.employeeId || draft.employeeId
    try {
      const figures = payrollFigures(values)
      if (figures.net < 0 || figures.gross >= 1e11) throw new Error('扣款不能超过应发金额，应发金额须小于一千亿元')
      if (!employees.some(row => row.id === employeeId) || (!editing && !available.some(row => row.id === employeeId))) throw new Error('请选择本期尚未登记工资的有效人员')
    } catch (failure) { setNotice(String(failure)); return }
    const input = { companyId, period, employeeId, ...values }; const expected = captureScope(); setSaving(true)
    const response = editing ? await payrollApi.updatePayrollRecord({ ...input, id: editing.id }) : await payrollApi.createPayrollRecord(input)
    if (!isCurrent(expected)) return
    setSaving(false)
    if (!response.success) { setNotice(`保存薪酬失败：${response.error}`); return }
    setEditing(undefined); setNotice('薪酬行已保存。'); await refresh()
  }
  const identity = (row: PayrollRecord) => <><button type="button" aria-label={'查看工资 ' + person(row.employeeId).employeeCode + ' ' + row.employeeName} onClick={() => setViewing(row)} className="break-words text-left font-medium text-[#145369] dark:text-[#67c6df]">{row.employeeName}</button><p className="mt-1 break-words text-slate-600 dark:text-slate-400">{person(row.employeeId).employeeCode} · {person(row.employeeId).department || '未分配'}</p></>
  const voucher = (row: PayrollRecord) => row.voucherId ? <Link to={'/vouchers/detail/' + encodeURIComponent(row.voucherId)} className="break-all text-[#145369] dark:text-[#67c6df]">{row.voucherNumber || '查看凭证'}</Link> : <span>{row.status === '已生成凭证' ? '关联标识缺失' : row.status}</span>
  const action = (row: PayrollRecord) => <button type="button" title="编辑薪酬行" aria-label={'编辑工资 ' + person(row.employeeId).employeeCode} disabled={!writable || saving} onClick={() => openEdit(row)} className={personnelButton + ' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5" /></button>
  const draftFigures = (() => { try { return draft.baseSalary.trim() ? payrollFigures({ baseSalary: Number(draft.baseSalary), bonus: Number(draft.bonus || 0), socialPersonal: Number(draft.socialPersonal || 0), taxAmount: Number(draft.taxAmount || 0) }) : null } catch { return null } })()
  return <main className="min-h-full min-w-0 bg-slate-50 p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <PersonnelHeader title="薪酬表" context={[company?.name, period, currentPeriod?.status === 'closed' ? '已结账' : ''].filter(Boolean).join(' · ')} actions={<><WorkspaceRulesButton><p className="mt-2 leading-6 text-slate-600 dark:text-slate-400">应发＝基本工资＋奖金；实发＝应发－个人社保－登记个税。个税可在批量弹窗显式开启本地预估，不自动申报或发起银行发薪。已结账或批次存在凭证关联时，薪酬行保持只读。</p></WorkspaceRulesButton><OperationalExportActions sourceResource="payroll" title="薪酬表" companyName={company?.name} periodLabel={period} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!ready} onNotice={setNotice} /><PersonnelVoucherLinks ids={links} noun="工资" />{!links.length && <button type="button" disabled={!writable || !records.length || !records.some(row => payrollFigures(row).gross > 0) || records.some(row => row.netSalary < 0)} onClick={() => navigate(buildVoucherSourcePath({ kind: 'payroll_batch', id: period! }))} className={personnelButton}><FilePlus2 className="h-3.5 w-3.5" />生成工资凭证</button>}<button type="button" onClick={() => void refresh()} disabled={saving} className={personnelButton}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" disabled={!writable || saving} onClick={() => setBatchScope(queryScope)} className={personnelButton}><ListChecks className="h-3.5 w-3.5" />批量生成与个税测算</button><button type="button" disabled={!writable || saving || !available.length} onClick={() => openEdit(null)} className={personnelButton + ' bg-[#145369] text-white'}><Plus className="h-3.5 w-3.5" />新增薪酬行</button></>} />
      <PersonnelSummary ready={ready} items={[["筛选应发", personnelMoney(gross)], ["筛选扣款", personnelMoney(deductions)], ["筛选实发", personnelMoney(total('netSalary'))], ["在职未登记", waiting.length]]} />
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 text-xs dark:border-[#26303d]"><PersonnelSearch value={keyword} onChange={value => { setKeyword(value); setPage(1) }} /><select aria-label="薪酬凭证范围" value={status} onChange={event => { setStatus(event.target.value); setPage(1) }} className={personnelInput + ' max-w-36'}><option value="all">全部记录</option><option value="unlinked">未制证</option><option value="linked">已关联凭证</option></select>{targetId && <Link to="/payroll" className="underline">清除人员筛选</Link>}<span>单位：元</span></div>
      <PersonnelFeedback error={error} notice={editing === undefined ? notice : null} ready={ready} loading={loading} emptyScope={!companyId || !period} />
      {ready && <div className="@container min-w-0">
        <table aria-label="工资分组核算表" className="hidden w-full table-fixed text-left text-xs @[62rem]:table"><colgroup>{[15, 9, 7, 9, 9, 8, 9, 10, 9, 5].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr><th rowSpan={2} className={personnelCell}>人员 / 部门</th><th colSpan={3} className={personnelCell + ' text-center'}>应发项目</th><th colSpan={3} className={personnelCell + ' text-center'}>个人扣款</th><th rowSpan={2} className={personnelCell + ' text-right'}>实发工资</th><th rowSpan={2} className={personnelCell}>凭证 / 状态</th><th rowSpan={2} className={personnelCell}>操作</th></tr><tr>{['基本工资', '奖金', '应发合计', '个人社保', '登记个税', '扣款合计'].map(label => <th key={label} scope="col" className={personnelCell + ' text-right font-medium'}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row => <tr key={row.id}><th scope="row" className={personnelCell + ' text-left font-normal'}>{identity(row)}</th>{[row.baseSalary, row.bonus, payrollFigures(row).gross, row.socialPersonal, row.taxAmount, payrollFigures(row).deductions, row.netSalary].map((amount, index) => <td key={index} className={personnelCell + ' break-all text-right tabular-nums ' + (index === 6 ? 'font-semibold' : '')}>{personnelMoney(amount)}</td>)}<td className={personnelCell}>{voucher(row)}</td><td className={personnelCell}>{action(row)}</td></tr>)}</tbody><tfoot className="bg-slate-50 font-semibold dark:bg-[#18202a]"><tr><th className={personnelCell}>筛选合计</th>{[total('baseSalary'), total('bonus'), gross, total('socialPersonal'), total('taxAmount'), deductions, total('netSalary')].map((amount, index) => <td key={index} className={personnelCell + ' break-all text-right tabular-nums'}>{personnelMoney(amount)}</td>)}<td colSpan={2} className={personnelCell}>{filtered.length} 人</td></tr></tfoot></table>
        <div className="divide-y divide-slate-200 @[62rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="text-sm font-normal">{identity(row)}</h2><div className="text-right"><p className="text-slate-600 dark:text-slate-400">实发工资</p><p className="mt-1 text-base font-semibold tabular-nums">{personnelMoney(row.netSalary)}</p></div></div><dl className="mt-4 grid grid-cols-3 gap-x-3 gap-y-4">{[['基本工资', row.baseSalary], ['奖金', row.bonus], ['应发合计', payrollFigures(row).gross], ['个人社保', row.socialPersonal], ['登记个税', row.taxAmount], ['扣款合计', payrollFigures(row).deductions]].map(([label, amount]) => <div key={String(label)} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-all tabular-nums">{personnelMoney(Number(amount))}</dd></div>)}</dl><div className="mt-4 flex items-center justify-between gap-2">{voucher(row)}{action(row)}</div></article>)}</div>
        {!filtered.length && <p className="p-6 text-center text-sm">当前筛选没有薪酬记录。</p>}
        <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={value => { setPageSize(value); setPage(1) }} />
        {waiting.length > 0 && <details className="border-t border-slate-200 p-3 text-xs dark:border-[#26303d]"><summary className="cursor-pointer">在职未登记人员 · {waiting.length} 人</summary><ul className="mt-2 divide-y divide-slate-200 dark:divide-[#26303d]">{waiting.map(row => <li key={row.id} className="flex items-center justify-between gap-3 py-2"><span>{row.employeeCode} · {row.name} · {row.department || '未分配'}</span><button type="button" disabled={!writable || saving} title="登记此人员薪酬" aria-label={'登记工资 ' + row.employeeCode} onClick={() => openEdit(null, row.id)} className={personnelButton + ' w-8 px-0'}><Plus className="h-3.5 w-3.5" /></button></li>)}</ul></details>}
      </div>}
    </section>
    {batchScope === queryScope && writable && companyId && period && currentPeriod && <PayrollBatchDialog companyId={companyId} companyName={company?.name}
      period={period} periodId={currentPeriod.id} onClose={message => { setBatchScope(''); if (message) { setNotice(message); void refresh() } }}/>}
    {viewing && viewing.companyId === companyId && viewing.period === period && ready && <DocumentDialog title="工资条" onClose={() => setViewing(null)} width="max-w-2xl"><div className="p-4"><div className="flex flex-wrap justify-between gap-3 border-b border-slate-200 pb-3 dark:border-[#26303d]"><h2 className="font-semibold">{viewing.employeeName} · {person(viewing.employeeId).employeeCode}</h2><span className="text-sm">{viewing.period} · 单位：元</span></div><dl className="mt-4 grid gap-4 sm:grid-cols-2">{[['基本工资', viewing.baseSalary], ['奖金', viewing.bonus], ['应发合计', payrollFigures(viewing).gross], ['个人社保', viewing.socialPersonal], ['登记个税', viewing.taxAmount], ['扣款合计', payrollFigures(viewing).deductions]].map(([label, amount]) => <div key={String(label)} className="flex items-start justify-between gap-3 text-sm"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="break-all tabular-nums">{personnelMoney(Number(amount))}</dd></div>)}</dl><div className="mt-5 flex justify-between gap-3 border-t border-slate-200 pt-4 dark:border-[#26303d]"><span>实发工资</span><strong className="tabular-nums">{personnelMoney(viewing.netSalary)}</strong></div><p className="mt-4 text-xs">任职：{person(viewing.employeeId).employmentStatus} · {person(viewing.employeeId).department || '未分配'}</p><div className="mt-3 flex flex-wrap items-center gap-2 text-xs">{voucher(viewing)}<Link to={personnelPath('/social-security', viewing.employeeId)} className={personnelButton}>核对该人员社保</Link></div></div></DocumentDialog>}
    {editing !== undefined && editorScope === queryScope && <PersonnelForm title={editing ? '编辑薪酬行' : '新增薪酬行'} label="薪酬行编辑" draft={draft} saving={saving} notice={notice} onClose={() => setEditing(undefined)} onSubmit={saveRecord} submitLabel={editing ? '保存修改' : '保存薪酬行'}>
      <EmployeePicker employees={editing ? employees.filter(row => row.id === editing.employeeId) : available} value={draft.employeeId} disabled={Boolean(editing)} onChange={employeeId => setDraft({ ...draft, employeeId })} />
      {([['baseSalary', '基本工资'], ['bonus', '奖金'], ['socialPersonal', '个人社保'], ['taxAmount', '登记个税']] as const).map(([key, label]) => <label key={key} className="grid min-w-0 gap-1">{label}<input aria-label={label} required={key === 'baseSalary'} type="number" min="0" max="99999999999.99" step="0.01" value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} className={personnelInput} /></label>)}
      <dl className="grid grid-cols-3 gap-3 border-t border-slate-200 pt-3 sm:col-span-2 dark:border-[#26303d]">{[['应发合计', draftFigures?.gross], ['扣款合计', draftFigures?.deductions], ['实发工资', draftFigures?.net]].map(([label, amount]) => <div key={String(label)} className="min-w-0"><dt>{label}</dt><dd className="mt-1 break-all font-semibold tabular-nums">{typeof amount === 'number' ? personnelMoney(amount) : '—'}</dd></div>)}</dl>
    </PersonnelForm>}
  </main>
}
