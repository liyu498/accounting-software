import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

type AccountOption = { code: string; name: string; displayCode?: string }

export function VoucherAccountCombobox({ value, accountName, options, label, onChange, compact = false }: {
  value: string; accountName?: string; options: AccountOption[]; label: string; onChange: (code: string) => void; compact?: boolean
}) {
  const id = useId()
  const selected = options.find(account => account.code === value)
  const selectedLabel = value ? `${selected?.displayCode ?? value} · ${selected?.name || accountName || ''}` : ''
  const [query, setQuery] = useState(selectedLabel)
  const [open, setOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [active, setActive] = useState(0)
  const [position, setPosition] = useState({ left: 0, top: 0, width: 280, maxHeight: 280 })
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const keywords = showAll ? [] : query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const matches = options.filter(account => keywords.every(keyword => `${account.displayCode ?? account.code} · ${account.name}`.toLocaleLowerCase().includes(keyword)))
  const pending = Boolean(query.trim() && query !== selectedLabel)

  useEffect(() => { setQuery(selectedLabel) }, [selectedLabel])
  useEffect(() => { inputRef.current?.setCustomValidity(pending ? '请从匹配科目中选择一项' : '') }, [pending])
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(Math.max(rect.width, 280), window.innerWidth - 16)
      const below = window.innerHeight - rect.bottom - 8
      const above = rect.top - 8
      const flip = below < 180 && above > below
      const height = Math.min(280, flip ? above : below)
      setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: flip ? rect.top - height - 2 : rect.bottom + 2, width, maxHeight: Math.max(80, height) })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open])
  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !popupRef.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  useEffect(() => { if (open) popupRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }) }, [active, open, query])

  const choose = (account: AccountOption) => {
    inputRef.current?.focus()
    inputRef.current?.setCustomValidity('')
    setQuery(`${account.displayCode ?? account.code} · ${account.name}`)
    setOpen(false)
    setShowAll(false)
    if (value !== account.code) onChange(account.code)
  }
  return <div ref={containerRef} className={`relative min-w-0 ${compact ? 'mt-1 border border-slate-300 dark:border-[#2e3a4a]' : ''}`}>
    <input ref={inputRef} data-entry-field role="combobox" aria-label={label} aria-autocomplete="list" aria-expanded={open} aria-controls={open ? id : undefined} aria-activedescendant={open && matches[active] ? `${id}-${active}` : undefined} aria-invalid={pending || undefined} autoComplete="off" value={query} placeholder="编码 / 科目关键词" title={query || label}
      onFocus={event => { event.currentTarget.select(); setShowAll(false); setOpen(true); setActive(0) }}
      onBlur={event => { if (!popupRef.current?.contains(event.relatedTarget as Node)) setOpen(false) }}
      onChange={event => { setQuery(event.target.value); setShowAll(false); setActive(0); setOpen(true); if (!event.target.value) onChange('') }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); event.stopPropagation(); setOpen(true)
          setActive(index => Math.max(0, Math.min(matches.length - 1, open ? index + (event.key === 'ArrowDown' ? 1 : -1) : 0)))
        }
        if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setQuery(selectedLabel); setShowAll(false); setOpen(false) }
        if (event.key === 'Enter' && open && !matches[active]) { event.preventDefault(); event.stopPropagation() }
        if ((event.key === 'Enter' || event.key === 'Tab') && open && matches[active]) {
          if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation() }
          choose(matches[active])
        }
      }}
      className={`${compact ? 'h-9' : 'h-12'} w-full min-w-0 bg-transparent pl-2 pr-7 text-xs text-slate-900 outline-none focus:ring-2 focus:ring-inset focus:ring-[#145369] dark:text-slate-100 dark:focus:ring-[#67c6df]`} />
    <button type="button" tabIndex={-1} aria-label={`${label}选项`} title="展开科目选项" onMouseDown={event => event.preventDefault()} onClick={() => { inputRef.current?.focus(); setShowAll(true); setOpen(true); setActive(0) }} className="absolute right-0 top-0 flex h-full w-7 items-center justify-center text-slate-500 dark:text-slate-300"><ChevronDown className="h-3.5 w-3.5" /></button>
    {open && createPortal(<div ref={popupRef} id={id} role="listbox" aria-label={`${label}匹配结果`} style={{ position: 'fixed', ...position }} className="z-[60] overflow-y-auto border border-slate-300 bg-white py-1 text-xs text-slate-900 shadow-lg dark:border-[#2e3a4a] dark:bg-[#18202a] dark:text-slate-100">
      {matches.map((account, index) => <button key={account.code} id={`${id}-${index}`} type="button" role="option" tabIndex={-1} aria-selected={account.code === value} data-active={active === index} onMouseDown={event => event.preventDefault()} onClick={() => choose(account)} className={`flex min-h-9 w-full items-start gap-2 px-3 py-2 text-left ${active === index ? 'bg-[#e9f3f6] dark:bg-[#132b36]' : 'hover:bg-slate-50 dark:hover:bg-[#1a232e]'}`}><span className="w-4 shrink-0">{account.code === value && <Check className="h-3.5 w-3.5" />}</span><span className="max-w-[45%] shrink-0 break-all font-mono">{account.displayCode ?? account.code}</span><span className="min-w-0 break-words">{account.name}</span></button>)}
      {matches.length === 0 && <div role="option" aria-selected={false} aria-disabled="true" className="px-3 py-3 text-slate-600 dark:text-slate-300"><p role="status">无匹配科目</p></div>}
    </div>, containerRef.current?.closest('dialog') || document.body)}
  </div>
}
