import { confirmAction } from '../ui/ConfirmDialog'
import { useRef, type FormEvent, type ReactNode } from 'react'
import { DocumentDialog } from './DocumentDialog'
import { VoucherAccountCombobox } from './VoucherAccountCombobox'
import { selectableAccountSubjects } from '../../lib/companyAccountMapping.js'
import type { AccountCode } from '../../stores/accountStore'

export const inventoryButton = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium hover:border-slate-400 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
export const inventoryInput = 'h-9 w-full min-w-0 rounded-md border border-slate-300 bg-transparent px-2.5 text-sm disabled:opacity-60 dark:border-[#2e3a4a]'
export const inventoryCell = 'break-words border-b border-slate-200 px-2.5 py-2.5 align-top dark:border-[#26303d]'
export const inventoryMuted = 'text-slate-600 dark:text-slate-400'
export function InventoryInfo({ label, value }: { label: string; value: ReactNode }) { return <div className="min-w-0"><dt className={'text-xs ' + inventoryMuted}>{label}</dt><dd className="mt-1 break-words">{value}</dd></div> }
export function InventoryField({ label, children }: { label: string; children: ReactNode }) { return <label className="grid min-w-0 gap-1 text-xs">{label}{children}</label> }
export function InventorySubjectPicker({ label, value, subjects, companyId, onChange }: { label: string; value: string; subjects: AccountCode[]; companyId: string; onChange: (value: string) => void }) {
  return <div className="min-w-0 text-xs"><p>{label}</p><VoucherAccountCombobox compact label={label} value={value} accountName={subjects.find(row => row.code === value)?.name || '原科目（当前不可选）'} options={selectableAccountSubjects(subjects, companyId)} onChange={onChange} /></div>
}
export function InventoryEditor({ label, title, draft, busy, failure, onClose, onSubmit, children, wide = false }: { label: string; title: string; draft: unknown; busy: boolean; failure: string | null; onClose: () => void; onSubmit: (event: FormEvent) => void; children: ReactNode; wide?: boolean }) {
  const initial = useRef(JSON.stringify(draft))
  const close = async () => { if (!busy && (initial.current === JSON.stringify(draft) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的修改？' }))) onClose() }
  return <DocumentDialog title={title} label={label} width={wide ? 'max-w-4xl' : 'max-w-2xl'} busy={busy} onClose={() => void close()}><form onSubmit={onSubmit}>{failure && <p role="alert" className="px-4 pt-3 text-sm text-red-700 dark:text-red-300">{failure}</p>}<fieldset disabled={busy} className="min-w-0 p-4">{children}</fieldset><footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]"><button type="button" disabled={busy} className={inventoryButton} onClick={() => void close()}>取消</button><button type="submit" disabled={busy} className={inventoryButton + ' bg-[#145369] text-white hover:bg-[#0f4052]'}>{busy ? '保存中...' : '保存'}</button></footer></form></DocumentDialog>
}
