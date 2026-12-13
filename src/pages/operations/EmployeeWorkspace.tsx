import { FilePenLine, Plus, RefreshCw, WalletCards } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { PersonnelFeedback, PersonnelForm, PersonnelHeader, PersonnelSearch, PersonnelSummary, personnelButton, personnelCell, personnelInput, personnelPath } from '../../components/operations/PersonnelWorkspaceParts'
import { employeeApi, type Employee } from '../../lib/api'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { employeeMissingFields, maskPersonnelValue, validateEmployees } from '../../lib/personnelWorkflow.js'
import { isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'

type EmployeeDraft = { employeeCode: string; name: string; idNo: string; department: string; position: string; mobile: string; entryDate: string; employmentStatus: string }
const emptyDraft = (): EmployeeDraft => ({ employeeCode: '', name: '', idNo: '', department: '', position: '', mobile: '', entryDate: '', employmentStatus: '在职' })
const fromEmployee = (row: Employee): EmployeeDraft => ({ employeeCode: row.employeeCode, name: row.name, idNo: row.idNo || '', department: row.department || '', position: row.position || '', mobile: row.mobile || '', entryDate: row.entryDate || '', employmentStatus: row.employmentStatus })

export function EmployeeWorkspace() {
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const [params] = useSearchParams(); const targetId = params.get('employeeId') || ''
  const queryScope = JSON.stringify([companyId])
  const { rows: employees, ready, loading, error, refresh, captureScope, isCurrent } = useScopedCollection<Employee>(queryScope, async () => {
    const response = await employeeApi.getEmployees(companyId!)
    if (!response.success) throw new Error(response.error || '读取人员失败')
    return validateEmployees(response.data, companyId)
  }, Boolean(companyId))
  const [keyword, setKeyword] = useState(''); const [department, setDepartment] = useState('all'); const [status, setStatus] = useState('active')
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [viewing, setViewing] = useState<Employee | null>(null)
  const [editing, setEditing] = useState<Employee | null | undefined>(undefined)
  const [editorScope, setEditorScope] = useState(''); const [draft, setDraft] = useState<EmployeeDraft>(emptyDraft)
  const [saving, setSaving] = useState(false); const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => { setViewing(null); setEditing(undefined); setSaving(false); setNotice(null); setKeyword(''); setDepartment('all'); setPage(1) }, [queryScope])
  const departments = [...new Set(employees.map(row => row.department || '未分配'))].sort()
  const filtered = useMemo(() => employees.filter(row => (!targetId || row.id === targetId) && (department === 'all' || (row.department || '未分配') === department) && (targetId || status === 'all' || (status === 'active' && row.employmentStatus === '在职') || (status === 'inactive' && row.employmentStatus !== '在职') || (status === 'incomplete' && employeeMissingFields(row).length > 0)) && [row.employeeCode, row.name, row.department, row.position, row.idNo, row.mobile].join(' ').toLowerCase().includes(keyword.trim().toLowerCase())), [employees, department, keyword, status, targetId])
  const pagination = paginateOperationalRows(filtered, page, pageSize)
  const exportHeaders = ['人员编码', '姓名', '部门', '岗位', '证件号', '手机号', '入职日期', '任职状态', '待补资料']
  const exportRows = filtered.map(row => [row.employeeCode, row.name, row.department || '', row.position || '', maskPersonnelValue(row.idNo), maskPersonnelValue(row.mobile), row.entryDate || '', row.employmentStatus, employeeMissingFields(row).join('、')])
  const openEdit = (row: Employee | null) => { if (!ready || saving) return; setEditorScope(queryScope); setEditing(row); setDraft(row ? fromEmployee(row) : emptyDraft()); setNotice(null) }
  const saveEmployee = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!ready || !companyId || saving || editing === undefined || editorScope !== queryScope) return
    if (!draft.employeeCode.trim() || !draft.name.trim()) { setNotice('人员编码和姓名不能为空。'); return }
    if (employees.some(row => row.id !== editing?.id && row.employeeCode === draft.employeeCode.trim())) { setNotice('本账套已有此人员编码。'); return }
    const input = { companyId, employeeCode: draft.employeeCode.trim(), name: draft.name.trim(), idNo: draft.idNo.trim() || undefined, department: draft.department.trim() || undefined, position: draft.position.trim() || undefined, mobile: draft.mobile.trim() || undefined, entryDate: draft.entryDate || undefined, employmentStatus: draft.employmentStatus }
    const expected = captureScope(); setSaving(true)
    const response = editing ? await employeeApi.updateEmployee({ ...input, id: editing.id }) : await employeeApi.createEmployee(input)
    if (!isCurrent(expected)) return
    setSaving(false)
    if (!response.success) { setNotice(`保存人员失败：${response.error}`); return }
    setEditing(undefined); setNotice('人员档案已保存。'); await refresh()
  }
  const identity = (row: Employee) => <><button type="button" aria-label={'查看人员 ' + row.employeeCode + ' ' + row.name} onClick={() => setViewing(row)} className="break-words text-left font-medium text-[#145369] dark:text-[#67c6df]">{row.name}</button><p className="mt-1 font-mono text-xs text-slate-600 dark:text-slate-400">{row.employeeCode} · {row.employmentStatus}</p></>
  const actions = (row: Employee) => <div className="flex justify-end gap-1"><Link aria-label={'查看薪酬 ' + row.employeeCode} title="查看此人员薪酬" to={personnelPath('/payroll', row.id)} className={personnelButton + ' w-8 px-0'}><WalletCards className="h-3.5 w-3.5" /></Link><button type="button" aria-label={'编辑人员 ' + row.employeeCode} title="编辑人员档案" disabled={!ready || saving} onClick={() => openEdit(row)} className={personnelButton + ' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5" /></button></div>
  const chooseDepartment = (value: string) => { setDepartment(value); setPage(1) }
  return <main className="min-h-full min-w-0 bg-slate-50 p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <PersonnelHeader title="人员登记" context={company?.name} actions={<><OperationalExportActions sourceResource="payroll" title="人员档案清单" companyName={company?.name} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!ready} onNotice={setNotice} /><button type="button" onClick={() => void refresh()} disabled={saving} className={personnelButton}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" disabled={!ready || saving} onClick={() => openEdit(null)} className={personnelButton + ' bg-[#145369] text-white'}><Plus className="h-3.5 w-3.5" />新增人员</button></>} />
      <PersonnelSummary ready={ready} items={[["档案人数", employees.length], ["在职人员", employees.filter(row => row.employmentStatus === '在职').length], ["待补资料", employees.filter(row => employeeMissingFields(row).length).length], ["部门", departments.length]]} />
      <div className="flex flex-wrap gap-2 border-b border-slate-200 p-3 dark:border-[#26303d]"><PersonnelSearch value={keyword} onChange={value => { setKeyword(value); setPage(1) }} /><select aria-label="任职范围" value={status} onChange={event => { setStatus(event.target.value); setPage(1) }} className={personnelInput + ' max-w-40'}><option value="active">在职人员</option><option value="all">全部档案</option><option value="inactive">离职 / 停用</option><option value="incomplete">待补资料</option></select><select aria-label="部门筛选" value={department} onChange={event => chooseDepartment(event.target.value)} className={personnelInput + ' max-w-40 xl:hidden'}><option value="all">全部部门</option>{departments.map(value => <option key={value}>{value}</option>)}</select></div>
      <PersonnelFeedback error={error} notice={editing === undefined ? notice : null} ready={ready} loading={loading} emptyScope={!companyId} />
      {ready && <div className="grid min-w-0 xl:grid-cols-[10rem_minmax(0,1fr)]">
        <aside aria-label="部门目录" className="hidden border-r border-slate-200 px-2 py-3 text-xs xl:block dark:border-[#26303d]">{['all', ...departments].map(value => <button key={value} type="button" aria-pressed={department === value} onClick={() => chooseDepartment(value)} className={'mb-1 flex min-h-9 w-full items-center justify-between gap-2 break-words px-2 text-left ' + (department === value ? 'bg-[#e9f3f6] text-[#145369] dark:bg-[#1e2936] dark:text-[#67c6df]' : '')}><span>{value === 'all' ? '全部部门' : value}</span><span>{employees.filter(row => value === 'all' || (row.department || '未分配') === value).length}</span></button>)}</aside>
        <div className="@container min-w-0">
          <table aria-label="人员档案名册" className="hidden w-full table-fixed text-left text-xs @[48rem]:table"><colgroup>{[19, 23, 25, 21, 12].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['人员', '任职资料', '证件 / 联系方式', '资料完整度', '操作'].map(label => <th key={label} scope="col" className={personnelCell + ' font-medium'}>{label}</th>)}</tr></thead><tbody>{pagination.rows.map(row => <tr key={row.id}><th scope="row" className={personnelCell + ' text-left font-normal'}>{identity(row)}</th><td className={personnelCell}>{row.department || '未分配'} / {row.position || '未设置'}<p className="mt-1 text-slate-600 dark:text-slate-400">入职 {row.entryDate || '待补'}</p></td><td className={personnelCell}><p className="break-all font-mono">{maskPersonnelValue(row.idNo)}</p><p className="mt-1 font-mono">{maskPersonnelValue(row.mobile)}</p></td><td className={personnelCell}>{employeeMissingFields(row).length ? '待补：' + employeeMissingFields(row).join('、') : '完整'}</td><td className={personnelCell}>{actions(row)}</td></tr>)}</tbody></table>
          <div className="divide-y divide-slate-200 @[48rem]:hidden dark:divide-[#26303d]">{pagination.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><h2 className="text-sm font-normal">{identity(row)}</h2><dl className="mt-3 grid grid-cols-2 gap-3">{[['部门 / 岗位', (row.department || '未分配') + ' / ' + (row.position || '未设置')], ['入职日期', row.entryDate || '待补'], ['证件号', maskPersonnelValue(row.idNo)], ['手机号', maskPersonnelValue(row.mobile)]].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-all">{value}</dd></div>)}</dl><p className="mt-3">{employeeMissingFields(row).length ? '待补：' + employeeMissingFields(row).join('、') : '资料完整'}</p><div className="mt-3">{actions(row)}</div></article>)}</div>
          {!filtered.length && <p className="p-6 text-center text-sm">{targetId && !employees.some(row => row.id === targetId) ? '未找到此账套中的指定人员。' : '当前筛选没有人员档案。'}</p>}
          <OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={value => { setPageSize(value); setPage(1) }} />
        </div>
      </div>}
      <details className="border-t border-slate-200 p-3 text-xs dark:border-[#26303d]"><summary className="cursor-pointer">规则与日志</summary><p className="mt-2 leading-6 text-slate-600 dark:text-slate-400">人员编码在本账套内唯一；离职或停用不删除历史工资、缴费和扣除记录。名册及导出脱敏显示证件和电话，完整资料仅在档案详情及编辑中展示。</p></details>
    </section>
    {viewing?.companyId === companyId && <DocumentDialog title="人员档案详情" onClose={() => setViewing(null)} width="max-w-2xl"><div className="p-4"><h2 className="text-base font-semibold">{viewing.name} <span className="ml-2 font-mono text-sm">{viewing.employeeCode}</span></h2><p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{viewing.employmentStatus}</p><dl className="mt-5 grid gap-4 text-sm sm:grid-cols-2">{[['部门', viewing.department], ['岗位', viewing.position], ['证件号', viewing.idNo], ['手机号', viewing.mobile], ['入职日期', viewing.entryDate], ['待补资料', employeeMissingFields(viewing).join('、') || '完整']].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-all">{value || '未登记'}</dd></div>)}</dl><div className="mt-5 flex flex-wrap gap-2">{[['/payroll', '查看薪酬'], ['/social-security', '查看缴费'], ['/special-deductions', '查看扣除']].map(([path, label]) => <Link key={path} to={personnelPath(path, viewing.id)} className={personnelButton}>{label}</Link>)}</div></div></DocumentDialog>}
    {editing !== undefined && editorScope === queryScope && <PersonnelForm title={editing ? '编辑人员档案' : '新增人员档案'} label="人员档案编辑" draft={draft} saving={saving} notice={notice} onClose={() => setEditing(undefined)} onSubmit={saveEmployee} submitLabel={editing ? '保存修改' : '保存人员'}>
      {([['employeeCode', '人员编码'], ['name', '姓名'], ['department', '部门'], ['position', '岗位'], ['idNo', '证件号'], ['mobile', '手机号'], ['entryDate', '入职日期']] as const).map(([key, label]) => <label key={key} className="grid min-w-0 gap-1">{label}<input aria-label={label} required={['employeeCode', 'name'].includes(key)} type={key === 'entryDate' ? 'date' : 'text'} value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} className={personnelInput} /></label>)}
      <label className="grid min-w-0 gap-1">任职状态<select value={draft.employmentStatus} onChange={event => setDraft({ ...draft, employmentStatus: event.target.value })} className={personnelInput}>{['在职', '离职', '停用'].map(value => <option key={value}>{value}</option>)}</select></label>
    </PersonnelForm>}
  </main>
}
