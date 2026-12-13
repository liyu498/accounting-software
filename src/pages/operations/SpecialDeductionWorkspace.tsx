import { FilePenLine, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { EmployeePicker, PersonnelFeedback, PersonnelForm, PersonnelHeader, PersonnelSearch, PersonnelSummary, personnelButton, personnelCell, personnelInput, personnelMoney, personnelPath } from '../../components/operations/PersonnelWorkspaceParts'
import { employeeApi, specialDeductionApi, type Employee, type SpecialDeductionRecord } from '../../lib/api'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from '../../lib/browserPreviewPeriod'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { deductionEndsThisMonth, sumPersonnelMoney, validateDeductions, validateEmployees } from '../../lib/personnelWorkflow.js'
import { isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

type DeductionDraft = { employeeId: string; deductionType: string; startMonth: string; endMonth: string; monthlyAmount: string; source: string }
const deductionTypes = ['子女教育', '继续教育', '大病医疗', '住房贷款利息', '住房租金', '赡养老人', '婴幼儿照护']
export function SpecialDeductionWorkspace() {
  const [params] = useSearchParams(); const targetId = params.get('employeeId') || ''
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const { periods, currentPeriodId, fetchPeriods } = usePeriodStore()
  const currentPeriod = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const period = previewPeriodLabel(currentPeriod) || (!isTauri ? previewPeriodLabel(loadBrowserPreviewOpenPeriod(selectedCompanyId)) : undefined)
  useEffect(() => { if (companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, fetchPeriods, periods])
  const queryScope = JSON.stringify([companyId, period, targetId])
  const { rows, ready, loading, error, refresh, captureScope, isCurrent } = useScopedCollection<{ employees: Employee[]; records: SpecialDeductionRecord[] }>(queryScope, async () => {
    const employeeResponse = await employeeApi.getEmployees(companyId!)
    if (!employeeResponse.success) throw new Error(employeeResponse.error || '读取人员失败')
    const employees = validateEmployees(employeeResponse.data, companyId)
    const response = await specialDeductionApi.getSpecialDeductionRecords({ companyId: companyId!, period: period! })
    if (!response.success) throw new Error(response.error || '读取扣除记录失败')
    return [{ employees, records: validateDeductions(response.data, { companyId, period, employees }) }]
  }, Boolean(companyId && period))
  const employees = rows[0]?.employees || []; const records = rows[0]?.records || []
  const person = (id: string) => employees.find(row => row.id === id)!
  const [keyword, setKeyword] = useState(''); const [type, setType] = useState('all'); const [ending, setEnding] = useState(false)
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [viewing, setViewing] = useState<SpecialDeductionRecord | null>(null); const [editing, setEditing] = useState<SpecialDeductionRecord | null | undefined>(undefined)
  const [draft, setDraft] = useState<DeductionDraft>({ employeeId: '', deductionType: '子女教育', startMonth: '', endMonth: '', monthlyAmount: '', source: '' }); const [editorScope, setEditorScope] = useState('')
  const [saving, setSaving] = useState(false); const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => { setViewing(null); setEditing(undefined); setSaving(false); setNotice(null); setKeyword(''); setPage(1) }, [queryScope])
  const filtered = useMemo(() => records.filter(row => (!targetId || row.employeeId === targetId) && (type === 'all' || row.deductionType === type) && (!ending || deductionEndsThisMonth(row, period)) && [row.employeeName, person(row.employeeId).employeeCode, person(row.employeeId).department, row.source, row.deductionType].join(' ').toLowerCase().includes(keyword.trim().toLowerCase())), [employees, records, targetId, type, ending, keyword, period])
  const pagination = paginateOperationalRows(filtered, page, pageSize)
  const exportHeaders = ['人员编码', '姓名', '扣除项目', '开始月份', '结束月份', '本期登记金额', '资料来源备注', '登记状态']
  const exportRows = filtered.map(row => [person(row.employeeId).employeeCode, row.employeeName, row.deductionType, row.startMonth, row.endMonth || '未登记结束月', row.monthlyAmount, row.source, row.status])
  const openEdit = (row: SpecialDeductionRecord | null) => {
    if (!ready || saving) return
    setEditorScope(queryScope); setEditing(row); setNotice(null)
    setDraft(row ? { employeeId: row.employeeId, deductionType: row.deductionType, startMonth: row.startMonth, endMonth: row.endMonth || '', monthlyAmount: String(row.monthlyAmount), source: row.source } : { employeeId: targetId, deductionType: '子女教育', startMonth: period || '', endMonth: '', monthlyAmount: '', source: '手工登记' })
  }
  const saveRecord = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!ready || !companyId || !period || saving || editing === undefined || editorScope !== queryScope) return
    const employeeId = editing?.employeeId || draft.employeeId
    const monthlyAmount = draft.monthlyAmount.trim() === '' ? NaN : Number(draft.monthlyAmount)
    try {
      // Validate the proposed window from its own first month, not only today's list scope.
      validateDeductions([{ id: 'draft', companyId, employeeId, employeeName: person(employeeId)?.name, deductionType: draft.deductionType, startMonth: draft.startMonth, endMonth: draft.endMonth || null, monthlyAmount }], { companyId, period: draft.startMonth, employees })
      if (!editing && person(employeeId).employmentStatus !== '在职') throw new Error('新增资料请选择本账套在职人员')
    } catch (failure) { setNotice(String(failure)); return }
    const input = { companyId, deductionType: draft.deductionType, startMonth: draft.startMonth, endMonth: draft.endMonth || undefined, monthlyAmount, source: draft.source.trim() || undefined }
    const expected = captureScope(); setSaving(true)
    const response = editing ? await specialDeductionApi.updateSpecialDeductionRecord({ ...input, id: editing.id }) : await specialDeductionApi.createSpecialDeductionRecord({ ...input, employeeId })
    if (!isCurrent(expected)) return
    setSaving(false)
    if (!response.success) { setNotice(`保存扣除资料失败：${response.error}`); return }
    setEditing(undefined); setNotice('扣除资料已保存，仅显示当前月份内的登记记录。'); await refresh()
  }
  const identity = (row: SpecialDeductionRecord) => <><button type="button" aria-label={'查看扣除 ' + person(row.employeeId).employeeCode + ' ' + row.deductionType + ' ' + row.employeeName} onClick={() => setViewing(row)} className="break-words text-left font-medium text-[#145369] dark:text-[#67c6df]">{row.employeeName}</button><p className="mt-1 text-slate-600 dark:text-slate-400">{person(row.employeeId).employeeCode} · {person(row.employeeId).department || '未分配'}</p></>
  const action = (row: SpecialDeductionRecord) => <button type="button" title="编辑专项扣除资料" aria-label={'编辑扣除 ' + person(row.employeeId).employeeCode + ' ' + row.deductionType} disabled={!ready || saving} onClick={() => openEdit(row)} className={personnelButton + ' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5" /></button>
  return <main className="min-h-full min-w-0 bg-slate-50 p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <PersonnelHeader title="专项附加扣除" context={[company?.name, period, '本期有效登记'].filter(Boolean).join(' · ')} actions={<><OperationalExportActions sourceResource="payroll" title="专项附加扣除清单" companyName={company?.name} periodLabel={period} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!ready} onNotice={setNotice} /><button type="button" onClick={() => void refresh()} disabled={saving} className={personnelButton}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" disabled={!ready || saving || !employees.some(row => row.employmentStatus === '在职')} onClick={() => openEdit(null)} className={personnelButton + ' bg-[#145369] text-white'}><Plus className="h-3.5 w-3.5" />新增扣除资料</button></>} />
      <PersonnelSummary ready={ready} items={[["筛选登记额", personnelMoney(sumPersonnelMoney(filtered.map(row => row.monthlyAmount)))], ["涉及人员", new Set(filtered.map(row => row.employeeId)).size], ["本月结束", records.filter(row => deductionEndsThisMonth(row, period)).length], ["登记条数", filtered.length]]} />
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 text-xs dark:border-[#26303d]"><PersonnelSearch value={keyword} onChange={value => { setKeyword(value); setPage(1) }} /><select aria-label="扣除项目筛选" value={type} onChange={event => { setType(event.target.value); setPage(1) }} className={personnelInput + ' max-w-40'}><option value="all">全部项目</option>{[...new Set([...deductionTypes, ...records.map(row => row.deductionType)])].map(value => <option key={value}>{value}</option>)}</select><label className="flex items-center gap-1"><input type="checkbox" checked={ending} onChange={event => { setEnding(event.target.checked); setPage(1) }} />本月结束</label>{targetId && <Link to="/special-deductions" className="underline">清除人员筛选</Link>}<span>单位：元</span></div>
      <PersonnelFeedback error={error} notice={editing === undefined ? notice : null} ready={ready} loading={loading} emptyScope={!companyId || !period} />
      {ready && <div className="@container min-w-0">
        <table aria-label="专项扣除有效期台账" className="hidden w-full table-fixed text-left text-xs @[52rem]:table"><colgroup>{[21, 17, 24, 13, 18, 7].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['人员', '扣除项目', '有效月份', '本期登记额', '来源 / 登记状态', '操作'].map(label => <th key={label} scope="col" className={personnelCell + (label === '本期登记额' ? ' text-right' : '')}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row => <tr key={row.id}><th scope="row" className={personnelCell + ' text-left font-normal'}>{identity(row)}</th><td className={personnelCell}>{row.deductionType}</td><td className={personnelCell}><p>{row.startMonth} 至 {row.endMonth || '未登记结束月'}</p>{deductionEndsThisMonth(row, period) && <p className="mt-1 text-amber-800 dark:text-amber-300">本月结束</p>}</td><td className={personnelCell + ' break-all text-right tabular-nums'}>{personnelMoney(row.monthlyAmount)}</td><td className={personnelCell}>{row.source || '未登记来源'}<p className="mt-1 text-slate-600 dark:text-slate-400">{row.status}</p></td><td className={personnelCell}>{action(row)}</td></tr>)}</tbody><tfoot className="bg-slate-50 font-semibold dark:bg-[#18202a]"><tr><th colSpan={3} className={personnelCell}>筛选登记额合计</th><td className={personnelCell + ' break-all text-right tabular-nums'}>{personnelMoney(sumPersonnelMoney(filtered.map(row => row.monthlyAmount)))}</td><td colSpan={2} className={personnelCell}>{filtered.length} 条</td></tr></tfoot></table>
        <div className="divide-y divide-slate-200 @[52rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><h2 className="text-sm font-normal">{identity(row)}</h2><div className="mt-3 flex items-start justify-between gap-3"><p className="font-medium">{row.deductionType}</p><p className="break-all font-semibold tabular-nums">{personnelMoney(row.monthlyAmount)}</p></div><p className="mt-2">{row.startMonth} 至 {row.endMonth || '未登记结束月'}{deductionEndsThisMonth(row, period) ? ' · 本月结束' : ''}</p><p className="mt-2 break-words text-slate-600 dark:text-slate-400">{row.source || '未登记来源'}</p><div className="mt-3 flex items-center justify-between gap-2"><span>{row.status}</span>{action(row)}</div></article>)}</div>
        {!filtered.length && <p className="p-6 text-center text-sm">当前月份及筛选条件没有登记记录。</p>}
        <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={value => { setPageSize(value); setPage(1) }} />
      </div>}
      <details className="border-t border-slate-200 p-3 text-xs dark:border-[#26303d]"><summary className="cursor-pointer">规则与日志</summary><p className="mt-2 leading-6 text-slate-600 dark:text-slate-400">本页只显示起止月份覆盖当前账期的登记资料；“本月结束”仅指结束月等于所选月份。未登记结束月不代表永久符合扣除条件。本地金额、来源备注和登记状态不代表税务机关已核验、申报或实际扣除。资料修改不改写已生成的工资凭证。</p></details>
    </section>
    {viewing && viewing.companyId === companyId && ready && <DocumentDialog title="专项扣除详情" onClose={() => setViewing(null)} width="max-w-2xl"><div className="p-4"><h2 className="font-semibold">{viewing.employeeName} · {person(viewing.employeeId).employeeCode}</h2><dl className="mt-5 grid gap-4 text-sm sm:grid-cols-2">{[['扣除项目', viewing.deductionType], ['每月登记金额', personnelMoney(viewing.monthlyAmount)], ['开始月份', viewing.startMonth], ['结束月份', viewing.endMonth || '未登记结束月'], ['资料来源备注', viewing.source || '未登记'], ['登记状态', viewing.status], ['任职状态', person(viewing.employeeId).employmentStatus]].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl><Link to={personnelPath('/payroll', viewing.employeeId)} className={personnelButton + ' mt-5'}>查看该人员薪酬</Link></div></DocumentDialog>}
    {editing !== undefined && editorScope === queryScope && <PersonnelForm title={editing ? '编辑专项附加扣除' : '新增专项附加扣除'} label="专项附加扣除编辑" draft={draft} saving={saving} notice={notice} onClose={() => setEditing(undefined)} onSubmit={saveRecord} submitLabel={editing ? '保存修改' : '保存扣除资料'}>
      <EmployeePicker employees={editing ? employees.filter(row => row.id === editing.employeeId) : employees.filter(row => row.employmentStatus === '在职')} value={draft.employeeId} disabled={Boolean(editing)} onChange={employeeId => setDraft({ ...draft, employeeId })} />
      <label className="grid min-w-0 gap-1">扣除项目<select value={draft.deductionType} onChange={event => setDraft({ ...draft, deductionType: event.target.value })} className={personnelInput}>{[...new Set([...deductionTypes, draft.deductionType])].map(value => <option key={value}>{value}</option>)}</select></label>
      <label className="grid min-w-0 gap-1">每月登记金额<input required type="number" min="0" max="99999999999.99" step="0.01" value={draft.monthlyAmount} onChange={event => setDraft({ ...draft, monthlyAmount: event.target.value })} className={personnelInput} /></label>
      <label className="grid min-w-0 gap-1">开始月份<input required type="month" value={draft.startMonth} onChange={event => setDraft({ ...draft, startMonth: event.target.value })} className={personnelInput} /></label>
      <label className="grid min-w-0 gap-1">结束月份<input type="month" min={draft.startMonth || undefined} value={draft.endMonth} onChange={event => setDraft({ ...draft, endMonth: event.target.value })} className={personnelInput} /></label>
      <label className="grid min-w-0 gap-1 sm:col-span-2">资料来源备注<input aria-label="资料来源备注" value={draft.source} onChange={event => setDraft({ ...draft, source: event.target.value })} className={personnelInput} /></label>
    </PersonnelForm>}
  </main>
}
