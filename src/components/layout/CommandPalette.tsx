import { Building2, Calendar, CornerDownLeft, FileSearch, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ALL_SEARCHABLE_NAV_ITEMS } from '../../lib/navigationConfig'
import { cn } from '../../lib/utils'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

interface CommandEntry {
  id: string
  kind: 'company' | 'period' | 'nav'
  title: string
  subtitle: string
  badge?: string
  onSelect: () => void
}

export function CommandPalette({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  const companies = useCompanyStore((state) => state.companies)
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId)
  const selectCompany = useCompanyStore((state) => state.selectCompany)
  const periods = usePeriodStore((state) => state.periods)
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId)
  const setCurrentPeriod = usePeriodStore((state) => state.setCurrentPeriod)
  const fetchPeriods = usePeriodStore((state) => state.fetchPeriods)
  const fetchVoucherWords = usePeriodStore((state) => state.fetchVoucherWords)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIndex(0)
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10)
    return () => window.clearTimeout(timer)
  }, [open])

  const entries = useMemo<CommandEntry[]>(() => {
    const q = query.trim().toLowerCase()
    const items: CommandEntry[] = []

    const companyPeriods = periods
      .filter((period) => period.company_id === selectedCompanyId)
      .sort((a, b) => (b.period_year - a.period_year) || (b.period_month - a.period_month))

    for (const company of companies.filter((item) => item.is_active === 1)) {
      const text = `${company.name} ${company.code} ${company.tax_id || ''}`.toLowerCase()
      if (q && !text.includes(q)) continue
      items.push({
        id: `company-${company.id}`,
        kind: 'company',
        title: company.name,
        subtitle: `${company.code}${company.tax_id ? ` · ${company.tax_id}` : ''}`,
        badge: company.id === selectedCompanyId ? '当前账套' : '切换账套',
        onSelect: () => {
          if (company.id !== selectedCompanyId) setCurrentPeriod(null)
          selectCompany(company.id)
          void fetchPeriods(company.id)
          void fetchVoucherWords(company.id)
          onClose()
          navigate('/dashboard')
        },
      })
    }

    for (const period of companyPeriods.slice(0, q ? 12 : 4)) {
      const label = `${period.period_year}-${String(period.period_month).padStart(2, '0')}`
      if (q && !label.includes(q) && !'账期'.includes(q)) continue
      items.push({
        id: `period-${period.id}`,
        kind: 'period',
        title: `切换账期 ${label}`,
        subtitle: period.status === 'closed' ? '已结账（只读）' : '开放中',
        badge: period.id === currentPeriodId ? '当前' : undefined,
        onSelect: () => {
          setCurrentPeriod(period.id)
          onClose()
        },
      })
    }

    for (const nav of ALL_SEARCHABLE_NAV_ITEMS) {
      const text = `${nav.label} ${nav.group} ${nav.keywords || ''} ${nav.path}`.toLowerCase()
      if (q && !text.includes(q)) continue
      items.push({
        id: nav.id,
        kind: 'nav',
        title: nav.label,
        subtitle: nav.group,
        badge: nav.scope === 'agency' ? '机构' : undefined,
        onSelect: () => {
          onClose()
          navigate(nav.path)
        },
      })
    }

    return items.slice(0, 24)
  }, [
    companies,
    currentPeriodId,
    fetchPeriods,
    fetchVoucherWords,
    navigate,
    onClose,
    periods,
    query,
    selectCompany,
    selectedCompanyId,
    setCurrentPeriod,
  ])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  if (!open) return null

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((prev) => (entries.length ? (prev + 1) % entries.length : 0))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((prev) => (entries.length ? (prev - 1 + entries.length) % entries.length : 0))
    } else if (event.key === 'Enter' && entries[activeIndex]) {
      event.preventDefault()
      entries[activeIndex].onSelect()
    }
  }

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center bg-slate-950/40 px-4 pt-[12vh] backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="全局快捷跳转"
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="animate-fade-in w-full max-w-xl overflow-hidden rounded-lg border border-slate-200 bg-white shadow-elevated dark:border-[#344254] dark:bg-[#141b23]"
      >
        <div className="flex items-center gap-2.5 border-b border-slate-200 px-3.5 py-2.5 dark:border-[#26303d]">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索客户名称、编码、税号、账期或功能页面..."
            className="h-7 w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭搜索"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-[#1c2430] dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[52vh] overflow-y-auto p-1.5">
          {entries.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              未找到匹配的客户账套或功能入口
            </p>
          ) : (
            entries.map((entry, index) => {
              const Icon =
                entry.kind === 'company' ? Building2 : entry.kind === 'period' ? Calendar : FileSearch
              const isActive = index === activeIndex
              return (
                <button
                  key={entry.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={entry.onSelect}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-xs transition-colors',
                    isActive
                      ? 'bg-[#e9f3f6] text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]'
                      : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-[#1c2430]',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0 opacity-75" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{entry.title}</div>
                    <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {entry.subtitle}
                    </div>
                  </div>
                  {entry.badge && (
                    <span className="shrink-0 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:border-[#344254] dark:bg-[#1a232e] dark:text-slate-300">
                      {entry.badge}
                    </span>
                  )}
                  {isActive && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 opacity-70" />}
                </button>
              )
            })
          )}
        </div>
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-3.5 py-2 text-[11px] text-slate-500 dark:border-[#26303d] dark:bg-[#19212b] dark:text-slate-400">
          <span>↑↓ 选择 · Enter 跳转 · Esc 关闭</span>
          <span className="font-mono">⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  )
}
