import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { FilePenLine, FilePlus2, ListChecks, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { SocialSecurityBatchDialog } from '../../components/operations/SocialSecurityBatchDialog'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { EmployeePicker, PersonnelFeedback, PersonnelForm, PersonnelHeader, PersonnelSearch, PersonnelSummary, PersonnelVoucherLinks, personnelButton, personnelCell, personnelInput, personnelMoney, personnelPath } from '../../components/operations/PersonnelWorkspaceParts'
import { employeeApi, socialSecurityApi, type Employee, type SocialSecurityRecord } from '../../lib/api'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { personnelBatchLinks, sumPersonnelMoney, validateEmployees, validateSocial } from '../../lib/personnelWorkflow.js'
import { isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { buildVoucherSourcePath } from '../../lib/voucherSourceWorkflow.js'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type SocialDraft = { employeeId: string; city: string; contributionBase: string; companyAmount: string; personalAmount: string; fundAmount: string }
const emptyDraft = (employeeId = ''): SocialDraft => ({ employeeId, city: '', contributionBase: '', companyAmount: '', personalAmount: '', fundAmount: '' })
export function SocialSecurityWorkspace() {
  const navigate = useNavigate(); const [params] = useSearchParams(); const targetId = params.get('employeeId') || ''
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const { periods, currentPeriodId, fetchPeriods } = usePeriodStore()
  const currentPeriod = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const period = previewPeriodLabel(currentPeriod) || (!isTauri ? previewPeriodLabel(loadBrowserPreviewOpenPeriod(selectedCompanyId)) : undefined)
  useEffect(() => { if (companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, fetchPeriods, periods])
  const queryScope = JSON.stringify([companyId, currentPeriodId, period, targetId])
  const { rows, ready, loading, error, refresh, captureScope, isCurrent } = useScopedCollection<{ employees: Employee[]; records: SocialSecurityRecord[] }>(queryScope, async () => {
    const employeeResponse = await employeeApi.getEmployees(companyId!)
    if (!employeeResponse.success) throw new Error(employeeResponse.error || '读取人员失败')
    const employees = validateEmployees(employeeResponse.data, companyId)
    const response = await socialSecurityApi.getSocialSecurityRecords({ companyId: companyId!, period: period! })
    if (!response.success) throw new Error(response.error || '读取社保失败')
    return [{ employees, records: validateSocial(response.data, { companyId, period, employees }) }]
  }, Boolean(companyId && period))
  const employees = rows[0]?.employees || []; const records = rows[0]?.records || []
  const person = (id: string) => employees.find(row => row.id === id)!
  const links = personnelBatchLinks(records); const batchLocked = links.length > 0 || records.some(row => row.status === '已生成凭证')
  const writable = ready && currentPeriod?.status === 'open' && !batchLocked
  const [keyword, setKeyword] = useState(''); const [status, setStatus] = useState('all'); const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [batchScope, setBatchScope] = useState('')
  const [viewing, setViewing] = useState<SocialSecurityRecord | null>(null); const [editing, setEditing] = useState<SocialSecurityRecord | null | undefined>(undefined)
  const [draft, setDraft] = useState<SocialDraft>(() => emptyDraft()); const [editorScope, setEditorScope] = useState('')
  const [saving, setSaving] = useState(false); const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => { setViewing(null); setEditing(undefined); setBatchScope(''); setSaving(false); setNotice(null); setKeyword(''); setPage(1) }, [queryScope])
  const filtered = useMemo(() => records.filter(row => (!targetId || row.employeeId === targetId) && (status === 'all' || (status === 'pending' && !row.voucherId) || (status === 'incomplete' && (!row.city || row.contributionBase === 0))) && [row.employeeName, person(row.employeeId).employeeCode, person(row.employeeId).department, row.city].join(' ').toLowerCase().includes(keyword.trim().toLowerCase())), [employees, records, targetId, status, keyword])
  const pagination = paginateOperationalRows(filtered, page, pageSize)
  const available = employees.filter(row => row.employmentStatus !== '停用' && (!row.entryDate || row.entryDate.slice(0, 7) <= period!) && !records.some(record => record.employeeId === row.id))
  const waiting = available.filter(row => row.employmentStatus === '在职' && (!targetId || row.id === targetId))
  const unitTotal = (row: SocialSecurityRecord) => sumPersonnelMoney([row.companyAmount, row.fundAmount])
  const unitSum = sumPersonnelMoney(filtered.flatMap(row => [row.companyAmount, row.fundAmount])); const personalSum = sumPersonnelMoney(filtered.map(row => row.personalAmount))
  const exportHeaders = ['人员编码', '姓名', '部门', '账期', '缴费城市', '缴费基数', '单位社保', '单位公积金', '单位承担合计', '个人社保', '登记状态', '凭证号']
  const exportRows = filtered.map(row => [person(row.employeeId).employeeCode, row.employeeName, person(row.employeeId).department || '', row.period, row.city || '', row.contributionBase, row.companyAmount, row.fundAmount, unitTotal(row), row.personalAmount, row.status, row.voucherNumber || '未关联'])
  const openEdit = (row: SocialSecurityRecord | null, employeeId = '') => {
    if (!writable || saving) return
    setEditorScope(queryScope); setEditing(row); setNotice(null)
    setDraft(row ? { employeeId: row.employeeId, city: row.city || '', contributionBase: String(row.contributionBase), companyAmount: String(row.companyAmount), personalAmount: String(row.personalAmount), fundAmount: String(row.fundAmount) } : emptyDraft(employeeId || targetId))
  }
  const saveRecord = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!writable || !companyId || !period || saving || editing === undefined || editorScope !== queryScope) return
    const values = { contributionBase: draft.contributionBase.trim() === '' ? NaN : Number(draft.contributionBase), companyAmount: draft.companyAmount.trim() === '' ? NaN : Number(draft.companyAmount), personalAmount: draft.personalAmount.trim() === '' ? NaN : Number(draft.personalAmount), fundAmount: draft.fundAmount.trim() === '' ? NaN : Number(draft.fundAmount) }
    const employeeId = editing?.employeeId || draft.employeeId
    try {
      validateSocial([{ ...values, id: 'draft', companyId, period, employeeId, employeeName: person(employeeId)?.name }], { companyId, period, employees })
      if (!editing && !available.some(row => row.id === employeeId)) throw new Error('请选择本期尚未登记缴费的有效人员')
    } catch (failure) { setNotice(String(failure)); return }
    const expected = captureScope(); setSaving(true)
    const input = { companyId, city: draft.city.trim() || undefined, ...values }
    const response = editing ? await socialSecurityApi.updateSocialSecurityRecord({ ...input, id: editing.id }) : await socialSecurityApi.createSocialSecurityRecord({ ...input, employeeId, period })
    if (!isCurrent(expected)) return
    setSaving(false)
    if (!response.success) { setNotice(`保存缴费资料失败：${response.error}`); return }
    setEditing(undefined); setNotice('缴费资料已保存。'); await refresh()
  }
  const identity = (row: SocialSecurityRecord) => <><button type="button" aria-label={'查看缴费 ' + person(row.employeeId).employeeCode + ' ' + row.employeeName} onClick={() => setViewing(row)} className="break-words text-left font-medium text-[#145369] dark:text-[#67c6df]">{row.employeeName}</button><p className="mt-1 text-slate-600 dark:text-slate-400">{person(row.employeeId).employeeCode} · {person(row.employeeId).department || '未分配'}</p></>
  const voucher = (row: SocialSecurityRecord) => row.voucherId ? <Link to={'/vouchers/detail/' + encodeURIComponent(row.voucherId)} className="break-all text-[#145369] dark:text-[#67c6df]">{row.voucherNumber || '查看凭证'}</Link> : <span>{row.status === '已生成凭证' ? '关联标识缺失' : row.status}</span>
  const action = (row: SocialSecurityRecord) => <button type="button" title="编辑缴费资料" aria-label={'编辑缴费 ' + person(row.employeeId).employeeCode} disabled={!writable || saving} onClick={() => openEdit(row)} className={personnelButton + ' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5" /></button>
  return <main className="min-h-full min-w-0 bg-slate-50 p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <PersonnelHeader title="社保公积金" context={[company?.name, period, currentPeriod?.status === 'closed' ? '已结账' : ''].filter(Boolean).join(' · ')} actions={<><WorkspaceRulesButton><p className="mt-2 leading-6 text-slate-600 dark:text-slate-400">单位承担＝单位社保＋单位公积金，个人社保单列核对。当前公积金字段对应单位承担，不包含未登记的个人公积金。本页仅登记金额，不推断缴费费率、不自动申报或扣款。已结账或批次存在凭证关联时只读。</p></WorkspaceRulesButton><OperationalExportActions sourceResource="payroll" title="社保公积金明细" companyName={company?.name} periodLabel={period} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!ready} onNotice={setNotice} /><PersonnelVoucherLinks ids={links} noun="社保" />{!links.length && <button type="button" disabled={!writable || !records.length || !records.some(row => unitTotal(row) > 0)} onClick={() => navigate(buildVoucherSourcePath({ kind: 'social_security_batch', id: period! }))} className={personnelButton}><FilePlus2 className="h-3.5 w-3.5" />生成社保凭证</button>}<button type="button" onClick={() => void refresh()} disabled={saving} className={personnelButton}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" disabled={!writable || saving} onClick={() => setBatchScope(queryScope)} className={personnelButton}><ListChecks className="h-3.5 w-3.5" />批量生成社保</button><button type="button" disabled={!writable || saving || !available.length} onClick={() => openEdit(null)} className={personnelButton + ' bg-[#145369] text-white'}><Plus className="h-3.5 w-3.5" />新增缴费资料</button></>} />
      <PersonnelSummary ready={ready} items={[["单位承担", personnelMoney(unitSum)], ["个人社保", personnelMoney(personalSum)], ["缴费人数", filtered.length], ["在职未登记", waiting.length]]} />
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 text-xs dark:border-[#26303d]"><PersonnelSearch value={keyword} onChange={value => { setKeyword(value); setPage(1) }} /><select aria-label="缴费资料范围" value={status} onChange={event => { setStatus(event.target.value); setPage(1) }} className={personnelInput + ' max-w-36'}><option value="all">全部记录</option><option value="pending">未制证</option><option value="incomplete">城市 / 基数待补</option></select>{targetId && <Link to="/social-security" className="underline">清除人员筛选</Link>}<span>单位：元</span></div>
      <PersonnelFeedback error={error} notice={editing === undefined ? notice : null} ready={ready} loading={loading} emptyScope={!companyId || !period} />
      {ready && <div className="@container min-w-0">
        <table aria-label="缴费承担方核对表" className="hidden w-full table-fixed text-left text-xs @[60rem]:table"><colgroup>{[18, 10, 12, 11, 11, 12, 11, 10, 5].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr><th rowSpan={2} className={personnelCell}>人员 / 部门</th><th rowSpan={2} className={personnelCell}>缴费城市</th><th rowSpan={2} className={personnelCell + ' text-right'}>缴费基数</th><th colSpan={3} className={personnelCell + ' text-center'}>单位承担</th><th rowSpan={2} className={personnelCell + ' text-right'}>个人社保</th><th rowSpan={2} className={personnelCell}>凭证 / 状态</th><th rowSpan={2} className={personnelCell}>操作</th></tr><tr>{['社保', '公积金', '合计'].map(label => <th key={label} scope="col" className={personnelCell + ' text-right font-medium'}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row => <tr key={row.id}><th scope="row" className={personnelCell + ' text-left font-normal'}>{identity(row)}</th><td className={personnelCell}>{row.city || '未登记'}</td>{[row.contributionBase, row.companyAmount, row.fundAmount, unitTotal(row), row.personalAmount].map((amount, index) => <td key={index} className={personnelCell + ' break-all text-right tabular-nums'}>{personnelMoney(amount)}</td>)}<td className={personnelCell}>{voucher(row)}</td><td className={personnelCell}>{action(row)}</td></tr>)}</tbody><tfoot className="bg-slate-50 font-semibold dark:bg-[#18202a]"><tr><th colSpan={2} className={personnelCell}>筛选合计</th>{[sumPersonnelMoney(filtered.map(row => row.contributionBase)), sumPersonnelMoney(filtered.map(row => row.companyAmount)), sumPersonnelMoney(filtered.map(row => row.fundAmount)), unitSum, personalSum].map((amount, index) => <td key={index} className={personnelCell + ' break-all text-right tabular-nums'}>{personnelMoney(amount)}</td>)}<td colSpan={2} className={personnelCell}>{filtered.length} 人</td></tr></tfoot></table>
        <div className="divide-y divide-slate-200 @[60rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><h2 className="text-sm font-normal">{identity(row)}</h2><p className="mt-2 text-slate-600 dark:text-slate-400">{row.city || '城市未登记'} · 基数 {personnelMoney(row.contributionBase)}</p><div className="mt-3 grid grid-cols-2 gap-4"><section className="min-w-0"><h3 className="font-semibold">单位承担</h3><dl className="mt-2 space-y-2">{[['社保', row.companyAmount], ['公积金', row.fundAmount], ['合计', unitTotal(row)]].map(([label, amount]) => <div key={String(label)} className="flex flex-wrap justify-between gap-1"><dt>{label}</dt><dd className="break-all tabular-nums">{personnelMoney(Number(amount))}</dd></div>)}</dl></section><section className="min-w-0 border-l border-slate-200 pl-4 dark:border-[#26303d]"><h3 className="font-semibold">个人承担</h3><p className="mt-2 text-slate-600 dark:text-slate-400">个人社保</p><p className="mt-2 break-all font-semibold tabular-nums">{personnelMoney(row.personalAmount)}</p></section></div><div className="mt-4 flex items-center justify-between gap-2">{voucher(row)}{action(row)}</div></article>)}</div>
        {!filtered.length && <p className="p-6 text-center text-sm">当前筛选没有缴费记录。</p>}
        <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={value => { setPageSize(value); setPage(1) }} />
        {waiting.length > 0 && <details className="border-t border-slate-200 p-3 text-xs dark:border-[#26303d]"><summary className="cursor-pointer">在职未登记人员 · {waiting.length} 人</summary><ul className="mt-2 divide-y divide-slate-200 dark:divide-[#26303d]">{waiting.map(row => <li key={row.id} className="flex items-center justify-between gap-3 py-2"><span>{row.employeeCode} · {row.name}</span><button type="button" disabled={!writable || saving} title="登记此人员缴费" aria-label={'登记缴费 ' + row.employeeCode} onClick={() => openEdit(null, row.id)} className={personnelButton + ' w-8 px-0'}><Plus className="h-3.5 w-3.5" /></button></li>)}</ul></details>}
      </div>}
    </section>
    {batchScope === queryScope && writable && companyId && period && currentPeriod && <SocialSecurityBatchDialog companyId={companyId} companyName={company?.name}
      period={period} periodId={currentPeriod.id} onClose={message => { setBatchScope(''); if (message) { setNotice(message); void refresh() } }}/>}
    {viewing && viewing.companyId === companyId && viewing.period === period && ready && <DocumentDialog title="社保缴费详情" onClose={() => setViewing(null)} width="max-w-2xl"><div className="p-4"><h2 className="font-semibold">{viewing.employeeName} · {person(viewing.employeeId).employeeCode}</h2><p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{viewing.period} · {viewing.city || '城市未登记'} · {person(viewing.employeeId).employmentStatus}</p><dl className="mt-5 grid gap-4 sm:grid-cols-2">{[['缴费基数', viewing.contributionBase], ['单位社保', viewing.companyAmount], ['单位公积金', viewing.fundAmount], ['单位承担合计', unitTotal(viewing)], ['个人社保', viewing.personalAmount]].map(([label, amount]) => <div key={String(label)} className="flex flex-wrap items-start justify-between gap-3 text-sm"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="break-all tabular-nums">{personnelMoney(Number(amount))}</dd></div>)}</dl><div className="mt-5 flex flex-wrap items-center gap-2 text-xs">{voucher(viewing)}<Link to={personnelPath('/payroll', viewing.employeeId)} className={personnelButton}>核对该人员薪酬</Link></div></div></DocumentDialog>}
    {editing !== undefined && editorScope === queryScope && <PersonnelForm title={editing ? '编辑缴费资料' : '新增缴费资料'} label="社保缴费编辑" draft={draft} saving={saving} notice={notice} onClose={() => setEditing(undefined)} onSubmit={saveRecord} submitLabel={editing ? '保存修改' : '保存缴费资料'}>
      <EmployeePicker employees={editing ? employees.filter(row => row.id === editing.employeeId) : available} value={draft.employeeId} disabled={Boolean(editing)} onChange={employeeId => setDraft({ ...draft, employeeId })} />
      <label className="grid min-w-0 gap-1">缴费城市<input value={draft.city} onChange={event => setDraft({ ...draft, city: event.target.value })} className={personnelInput} /></label>
      {([['contributionBase', '缴费基数'], ['companyAmount', '单位社保'], ['fundAmount', '单位公积金'], ['personalAmount', '个人社保']] as const).map(([key, label]) => <label key={key} className="grid min-w-0 gap-1">{label}<input aria-label={label} required type="number" min="0" max="99999999999.99" step="0.01" value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} className={personnelInput} /></label>)}
    </PersonnelForm>}
  </main>
}
