import { Save } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import Decimal from 'decimal.js'
import { invoke, isTauri } from '../../lib/tauri'
import type { AuxiliaryItem, AuxiliaryOpening } from '../../stores/auxiliaryStore'
import { VoucherAccountCombobox } from './VoucherAccountCombobox'
import { LedgerAmount } from './LedgerAnalysisTables'

type OpeningAccount = { account_code: string; account_name: string; category_id: string; category_name: string; opening_debit: number; opening_credit: number; locked: boolean }
type OpeningContext = { rows: AuxiliaryOpening[]; accounts: OpeningAccount[]; opening_period_id: string; opening_period_label: string }
type Allocation = { item_id: string; opening_debit: string; opening_credit: string }
const control = 'h-9 w-full min-w-0 border border-slate-300 bg-transparent px-2 text-xs dark:border-[#2e3a4a]'

export function AuxiliaryOpeningEditor({ companyId, periodId, periodLabel, revision, onSaved }: { companyId: string; periodId: string; periodLabel: string; revision: unknown; onSaved: () => void }) {
  const [context, setContext] = useState<OpeningContext | null>(null)
  const [items, setItems] = useState<AuxiliaryItem[]>([])
  const [account, setAccount] = useState('')
  const [category, setCategory] = useState('')
  const [rows, setRows] = useState<Allocation[]>([])
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [reload, setReload] = useState(0)
  const request = useRef(0)
  useEffect(() => {
    const version = ++request.current
    setContext(null); setItems([]); setRows([]); setNotice('')
    if (!isTauri || !companyId || !periodId) return
    Promise.all([invoke<OpeningContext>('get_auxiliary_opening_balances', { companyId, periodId }), invoke<AuxiliaryItem[]>('get_all_auxiliary_items', { companyId })]).then(([data, allItems]) => {
      if (version !== request.current) return
      setContext(data); setItems(allItems)
      setAccount(current => data.accounts.some(row => row.account_code === current) ? current : data.accounts[0]?.account_code || '')
    }).catch(error => { if (version === request.current) setNotice(`读取辅助期初失败：${String(error)}`) })
    return () => { request.current += 1 }
  }, [companyId, periodId, revision, reload])
  const categories = context?.accounts.filter(row => row.account_code === account) || []
  useEffect(() => { setCategory(current => categories.some(row => row.category_id === current) ? current : categories[0]?.category_id || '') }, [context, account])
  const selected = categories.find(row => row.category_id === category)
  useEffect(() => {
    if (!context || !selected) { setRows([]); return }
    const saved = context.rows.filter(row => row.account_code === account && row.category_id === category)
    setRows(items.filter(item => item.category_id === category && (item.is_enabled || saved.some(row => row.item_id === item.id))).map(item => {
      const existing = saved.find(row => row.item_id === item.id)
      return { item_id: item.id, opening_debit: existing ? String(existing.opening_debit) : '', opening_credit: existing ? String(existing.opening_credit) : '' }
    }))
  }, [context, selected, account, category, items])
  const expected = new Decimal(selected?.opening_debit || 0).minus(selected?.opening_credit || 0)
  let allocated: Decimal | null = new Decimal(0)
  for (const row of rows) {
    if (!Number.isFinite(Number(row.opening_debit || 0)) || !Number.isFinite(Number(row.opening_credit || 0))) { allocated = null; break }
    allocated = allocated.plus(row.opening_debit || 0).minus(row.opening_credit || 0)
  }
  const difference = allocated ? allocated.minus(expected).toDecimalPlaces(2).toNumber() : null
  const accounts = [...new Map((context?.accounts || []).map(row => [row.account_code, { code: row.account_code, name: row.account_name }])).values()]
  const disabled = !selected || selected.locked || saving
  const update = (id: string, key: 'opening_debit' | 'opening_credit', value: string) => setRows(current => current.map(row => row.item_id === id ? { ...row, [key]: value } : row))
  return <details className="border-t border-slate-200 dark:border-[#2e3a4a]"><summary className="cursor-pointer px-4 py-3 text-sm font-semibold">辅助项目期初 · {periodLabel}</summary><div className="min-w-0 px-4 pb-4">
    {notice && <p role="status" className="mb-3 break-words text-xs text-amber-800 dark:text-amber-200">{notice}</p>}
    {!isTauri ? <p className="text-xs text-slate-600 dark:text-slate-400">辅助期初请在桌面应用中维护。</p> : !context ? <p className="text-xs text-slate-600 dark:text-slate-400">{notice ? '辅助期初暂不可读取。' : '正在读取辅助期初...'}</p> : context.opening_period_id !== periodId ? <p className="text-xs text-slate-600 dark:text-slate-400">请切换至启用账期 {context.opening_period_label} 维护辅助期初。</p> : !accounts.length ? <p className="text-xs text-slate-600 dark:text-slate-400">当前没有关联辅助类别的末级科目。</p> : <form aria-label="辅助期初分配" onSubmit={async event => {
      event.preventDefault()
      if (disabled || difference !== 0) return
      const version = request.current
      setSaving(true); setNotice('')
      try {
        await invoke('save_auxiliary_opening_balances', { input: { company_id: companyId, period_id: periodId, account_code: account, category_id: category, allocations: rows.filter(row => Number(row.opening_debit || 0) || Number(row.opening_credit || 0)).map(row => ({ item_id: row.item_id, opening_debit: Number(row.opening_debit || 0), opening_credit: Number(row.opening_credit || 0) })) } })
        if (version !== request.current) return
        setReload(value => value + 1); onSaved()
      } catch (error) { if (version === request.current) setNotice(`保存辅助期初失败：${String(error)}`) }
      finally { setSaving(false) }
    }}>
      <fieldset disabled={saving} className="grid min-w-0 gap-3 sm:grid-cols-2"><div className="min-w-0 text-xs"><span>会计科目</span><VoucherAccountCombobox compact value={account} label="辅助期初科目" options={accounts} onChange={setAccount} /></div><label className="min-w-0 text-xs">辅助类别<select aria-label="辅助期初类别" value={category} onChange={event => setCategory(event.target.value)} className={`mt-1 ${control}`}>{categories.map(row => <option key={row.category_id} value={row.category_id}>{row.category_name}</option>)}</select></label></fieldset>
      {selected && <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs"><span>科目期初净额：<LedgerAmount value={expected.toNumber()} /></span><span>已分配：{allocated ? <LedgerAmount value={allocated.toNumber()} /> : '金额无效'}</span><span>差额：{difference === null ? '金额无效' : <LedgerAmount value={difference} />}</span>{selected.locked && <span className="text-slate-600 dark:text-slate-400">已锁定</span>}</div>}
      <fieldset disabled={disabled} className="mt-3 min-w-0"><div className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 border-b border-slate-200 py-2 text-xs font-semibold dark:border-[#2e3a4a]"><span>辅助项目</span><span>借方期初</span><span>贷方期初</span></div>{rows.map(row => {
        const item = items.find(item => item.id === row.item_id)
        return <div key={row.item_id} className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 border-b border-slate-200 py-2 text-xs dark:border-[#2e3a4a]"><span className="break-words">{item?.code} {item?.name}</span>{(['opening_debit', 'opening_credit'] as const).map((key, index) => <input key={key} type="number" min="0" step="0.01" inputMode="decimal" aria-label={`${item?.name}${index ? '贷方' : '借方'}期初`} value={row[key]} onChange={event => update(row.item_id, key, event.target.value)} placeholder="0.00" className={`${control} text-right tabular-nums`} />)}</div>
      })}<button type="submit" disabled={disabled || difference !== 0} className="mt-3 inline-flex h-8 items-center gap-1 bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] px-3 text-xs text-white hover:bg-[#0f4052] disabled:opacity-50"><Save className="h-3.5 w-3.5" />{saving ? '保存中...' : '保存辅助期初'}</button></fieldset>
    </form>}
  </div></details>
}
