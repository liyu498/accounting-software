import { Search } from 'lucide-react'
import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router-dom'
import type { Employee } from '../../lib/api'
import { DocumentDialog } from './DocumentDialog'

export const personnelButton = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium hover:border-slate-400 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
export const personnelInput = 'h-9 w-full min-w-0 rounded-md border border-slate-300 bg-transparent px-2.5 text-sm dark:border-[#2e3a4a]'
export const personnelCell = 'break-words border-b border-slate-200 px-2.5 py-2.5 align-top dark:border-[#26303d]'
export const personnelMoney = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const personnelPath = (path: string, id: string) => path + '?employeeId=' + encodeURIComponent(id)

export function PersonnelHeader({ title, context, actions }: { title: string; context?: string; actions: ReactNode }) {
  return <>
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]">
      <div className="min-w-0"><h1 className="text-base font-semibold">{title}</h1>{context && <p className="mt-1 break-words text-xs text-slate-600 dark:text-slate-400">{context}</p>}</div>
      <div className="flex min-w-0 flex-wrap justify-end gap-2">{actions}</div>
    </header>
    <nav aria-label="人事业务" className="flex flex-wrap gap-x-4 border-b border-slate-200 px-3 text-xs dark:border-[#26303d]">{[['/employees', '人员登记'], ['/payroll', '薪酬表'], ['/social-security', '社保公积金'], ['/special-deductions', '专项附加扣除']].map(([path, label]) => <NavLink key={path} to={path} className={({ isActive }) => 'border-b-2 py-2.5 ' + (isActive ? 'border-[#145369] font-medium text-[#145369] dark:border-[#67c6df] dark:text-[#67c6df]' : 'border-transparent text-slate-600 dark:text-slate-400')}>{label}</NavLink>)}</nav>
  </>
}
export function PersonnelSummary({ items, ready }: { items: Array<[string, string | number]>; ready: boolean }) {
  return <dl className="grid grid-cols-2 border-b border-slate-200 sm:grid-cols-4 dark:border-[#26303d]">{items.map(([label, value]) => <div key={label} className="min-w-0 border-r border-slate-200 px-3 py-3 last:border-r-0 dark:border-[#26303d]"><dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-all text-base font-semibold tabular-nums">{ready ? value : '—'}</dd></div>)}</dl>
}
export function PersonnelSearch({ value, onChange, label = '搜索人员' }: { value: string; onChange: (value: string) => void; label?: string }) {
  return <label className="relative min-w-0 flex-1"><Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-500" /><input aria-label={label} value={value} onChange={event => onChange(event.target.value)} placeholder="编码 / 姓名 / 部门" className={personnelInput + ' pl-8'} /></label>
}
export function EmployeePicker({ employees, value, disabled = false, onChange }: { employees: Employee[]; value: string; disabled?: boolean; onChange: (value: string) => void }) {
  const [keyword, setKeyword] = useState('')
  const [includeInactive, setIncludeInactive] = useState(false)
  const filtered = employees.filter(row => row.id === value || ((row.employmentStatus === '在职' || includeInactive) && [row.employeeCode, row.name, row.department].join(' ').toLowerCase().includes(keyword.trim().toLowerCase())))
  return <div className="min-w-0 space-y-1 sm:col-span-2">
    {!disabled && <input aria-label="搜索可选人员" value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="人员编码 / 姓名 / 部门" className={personnelInput} />}
    {!disabled && employees.some(row => row.employmentStatus === '离职') && <label className="flex items-center gap-2 py-1"><input type="checkbox" checked={includeInactive} onChange={event => setIncludeInactive(event.target.checked)} />包含离职人员</label>}
    <label className="grid min-w-0 gap-1">人员<select aria-label="人员" required disabled={disabled} value={value} onChange={event => onChange(event.target.value)} className={personnelInput}><option value="">请选择人员</option>{filtered.map(row => <option key={row.id} value={row.id}>{row.employeeCode} · {row.name} · {row.department || '未分配'} · {row.employmentStatus}</option>)}</select></label>
  </div>
}
export function PersonnelForm({ title, label, draft, saving, notice, onClose, onSubmit, children, submitLabel }: { title: string; label: string; draft: unknown; saving: boolean; notice: string | null; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void; children: ReactNode; submitLabel: string }) {
  const initial = useRef(JSON.stringify(draft))
  const close = () => { if (!saving && (initial.current === JSON.stringify(draft) || window.confirm('放弃尚未保存的修改？'))) onClose() }
  return <DocumentDialog title={title} label={label} onClose={close} busy={saving} width="max-w-2xl">
    <form onSubmit={onSubmit}>
      {notice && <p role="alert" className="px-4 py-2 text-xs">{notice}</p>}
      <fieldset disabled={saving} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">{children}</fieldset>
      <footer className="flex justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" disabled={saving} onClick={close} className={personnelButton}>取消</button><button type="submit" disabled={saving} className={personnelButton + ' bg-[#145369] text-white hover:bg-[#0f4052] dark:hover:bg-[#0f4052]'}>{saving ? '保存中...' : submitLabel}</button></footer>
    </form>
  </DocumentDialog>
}
export function PersonnelFeedback({ error, notice, loading, ready, emptyScope }: { error: string | null; notice: string | null; loading: boolean; ready: boolean; emptyScope: boolean }) {
  return <>
    {notice && <p role="status" className="px-3 py-2 text-xs">{notice}</p>}
    {error && <p role="alert" className="px-3 py-3 text-sm text-red-700 dark:text-red-300">资料读取失败：{error}</p>}
    {!ready && loading && !emptyScope && <p className="p-6 text-center text-sm">正在读取人员资料...</p>}
    {emptyScope && <p className="p-6 text-center text-sm">请先选择账套和所需账期。</p>}
  </>
}
export function PersonnelVoucherLinks({ ids, noun }: { ids: string[]; noun: string }) {
  return <>{ids.map((id, index) => <Link key={id} to={'/vouchers/detail/' + encodeURIComponent(id)} className={personnelButton}>查看{noun}凭证{ids.length > 1 ? ` ${index + 1}` : ''}</Link>)}</>
}
