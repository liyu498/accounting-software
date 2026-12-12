import { Building2, Calendar, Check, ChevronDown, Plus, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { loadBrowserPreviewOpenPeriod } from '../../lib/browserPreviewPeriod'
import { isTauri } from '../../lib/tauri'
import { cn } from '../../lib/utils'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

export function CompanySelector() {
  const [companyOpen, setCompanyOpen] = useState(false)
  const [periodOpen, setPeriodOpen] = useState(false)
  const [companyQuery, setCompanyQuery] = useState('')
  const containerRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  const { companies, selectedCompanyId, selectCompany, fetchCompanies } = useCompanyStore()
  const { periods, currentPeriodId, setCurrentPeriod, fetchPeriods, periodReadError, isLoading } = usePeriodStore()

  useEffect(() => {
    fetchCompanies().catch(() => {})
  }, [fetchCompanies])

  useEffect(() => {
    if (selectedCompanyId) {
      void fetchPeriods(selectedCompanyId)
    }
  }, [selectedCompanyId, fetchPeriods])

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setCompanyOpen(false)
        setPeriodOpen(false)
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setCompanyOpen(false)
        setPeriodOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [])

  useEffect(() => {
    if (!companyOpen) return
    setCompanyQuery('')
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 10)
    return () => window.clearTimeout(timer)
  }, [companyOpen])

  const currentCompany = companies.find((c) => c.id === selectedCompanyId)
  const currentPeriod = periods.find((p) => p.id === currentPeriodId)
  const browserPreviewPeriod = isTauri ? null : loadBrowserPreviewOpenPeriod(selectedCompanyId)
  const hasBrowserPreviewPeriod = Boolean(!isTauri && browserPreviewPeriod)
  const companyLabel = currentCompany
    ? `${currentCompany.code} · ${currentCompany.name}`
    : hasBrowserPreviewPeriod
      ? '浏览器预览账套'
      : '选择客户账套'
  const periodLabel = currentPeriod
    ? `${currentPeriod.period_year}-${String(currentPeriod.period_month).padStart(2, '0')}`
    : browserPreviewPeriod
      ? `${browserPreviewPeriod.period_year}-${String(browserPreviewPeriod.period_month).padStart(2, '0')}`
      : '未选择账期'

  const companyPeriods = useMemo(
    () => periods.filter((p) => p.company_id === selectedCompanyId),
    [periods, selectedCompanyId],
  )
  const periodYears = useMemo(
    () => [...new Set(companyPeriods.map((p) => p.period_year))].sort((a, b) => b - a),
    [companyPeriods],
  )

  const selectedYear = currentPeriod?.period_year ?? new Date().getFullYear()
  const selectedMonth = currentPeriod?.period_month ?? (new Date().getMonth() + 1)

  const filteredCompanies = useMemo(() => {
    const q = companyQuery.trim().toLowerCase()
    return companies.filter((company) => {
      if (!q) return true
      return [company.name, company.code, company.tax_id || '']
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
  }, [companies, companyQuery])

  const handleSelectCompany = (companyId: string) => {
    if (companyId !== selectedCompanyId) {
      setCurrentPeriod(null)
    }
    selectCompany(companyId)
    setCompanyOpen(false)
  }

  const handleYearChange = (year: number) => {
    const target = companyPeriods.find((p) => p.period_year === year && p.period_month === selectedMonth)
    if (target) {
      setCurrentPeriod(target.id)
    } else {
      const firstInYear = companyPeriods.find((p) => p.period_year === year)
      if (firstInYear) setCurrentPeriod(firstInYear.id)
    }
  }

  const handleMonthChange = (month: number) => {
    const target = companyPeriods.find((p) => p.period_year === selectedYear && p.period_month === month)
    if (target) {
      setCurrentPeriod(target.id)
    }
  }

  return (
    <div className="relative flex w-full min-w-0 items-center gap-1.5" ref={containerRef}>
      {/* Searchable Company Selector */}
      <div className="relative min-w-0 flex-1 sm:max-w-[300px]">
        <button
          type="button"
          onClick={() => {
            setCompanyOpen((open) => !open)
            setPeriodOpen(false)
          }}
          aria-expanded={companyOpen}
          aria-haspopup="listbox"
          className={cn(
            'inline-flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50/70 px-2.5 text-xs font-medium text-slate-900 transition-colors hover:border-slate-300 hover:bg-white dark:border-[#344254] dark:bg-[#19212b] dark:text-slate-100 dark:hover:border-[#4c5f78]',
            companyOpen && 'border-[#145369] bg-white ring-2 ring-[#145369]/15 dark:border-[#67c6df] dark:ring-[#67c6df]/20',
          )}
        >
          <Building2 className="h-3.5 w-3.5 shrink-0 text-[#145369] dark:text-[#67c6df]" />
          <span className="min-w-0 flex-1 truncate text-left tabular-nums">{companyLabel}</span>
          <ChevronDown
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform',
              companyOpen && 'rotate-180',
            )}
          />
        </button>

        {companyOpen && (
          <div className="animate-fade-in absolute left-0 top-full z-[80] mt-1.5 w-[min(22rem,calc(100vw-1rem))] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-elevated dark:border-[#344254] dark:bg-[#1a232e]">
            <div className="border-b border-slate-200 p-2 dark:border-[#26303d]">
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={companyQuery}
                  onChange={(event) => setCompanyQuery(event.target.value)}
                  placeholder="搜索客户名称、编码或税号..."
                  className="h-8 w-full rounded-md border border-slate-200 bg-slate-50 pl-8 pr-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#145369] focus:bg-white focus:outline-none dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                />
              </div>
            </div>

            <div className="max-h-60 overflow-y-auto p-1" role="listbox" aria-label="客户账套列表">
              {filteredCompanies.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  {companies.length === 0 ? '暂无客户账套' : '未找到匹配的客户账套'}
                </div>
              ) : (
                filteredCompanies.map((company) => {
                  const selected = company.id === selectedCompanyId
                  return (
                    <button
                      key={company.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => handleSelectCompany(company.id)}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors',
                        selected
                          ? 'bg-[#e9f3f6] text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]'
                          : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-[#222c3a]',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                          selected
                            ? 'border-[#145369] bg-[#145369] text-white dark:border-[#67c6df] dark:bg-[#1e738e]'
                            : 'border-slate-300 dark:border-slate-600',
                        )}
                      >
                        {selected && <Check className="h-2.5 w-2.5" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium">{company.name}</div>
                        <div className="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {company.code}
                          {company.tax_id ? ` · ${company.tax_id}` : ''}
                        </div>
                      </div>
                    </button>
                  )
                })
              )}
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-2.5 py-2 dark:border-[#26303d] dark:bg-[#19212b]">
              <button
                type="button"
                onClick={() => {
                  setCompanyOpen(false)
                  navigate('/')
                }}
                className="text-xs font-medium text-slate-600 hover:text-[#145369] dark:text-slate-300 dark:hover:text-[#67c6df]"
              >
                全部客户列表
              </button>
              <button
                type="button"
                onClick={() => {
                  setCompanyOpen(false)
                  navigate('/?createCompany=1')
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#145369] hover:underline dark:text-[#67c6df]"
              >
                <Plus className="h-3.5 w-3.5" />
                新增账套
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Period Selector */}
      <div className="relative shrink-0">
        <button
          type="button"
          onClick={() => {
            setPeriodOpen((open) => !open)
            setCompanyOpen(false)
          }}
          aria-expanded={periodOpen}
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50/70 px-2.5 text-xs font-medium tabular-nums text-slate-900 transition-colors hover:border-slate-300 hover:bg-white dark:border-[#344254] dark:bg-[#19212b] dark:text-slate-100 dark:hover:border-[#4c5f78]',
            periodOpen && 'border-[#145369] bg-white ring-2 ring-[#145369]/15 dark:border-[#67c6df] dark:ring-[#67c6df]/20',
          )}
        >
          <Calendar className="h-3.5 w-3.5 text-slate-400" />
          <span className="whitespace-nowrap">{periodLabel}</span>
          <ChevronDown
            className={cn(
              'h-3.5 w-3.5 text-slate-400 transition-transform',
              periodOpen && 'rotate-180',
            )}
          />
        </button>

        {periodOpen && (
          <div className="animate-fade-in absolute left-0 top-full z-[80] mt-1.5 w-64 rounded-lg border border-slate-200 bg-white p-3 shadow-elevated dark:border-[#344254] dark:bg-[#1a232e]">
            {periodReadError && (
              <p role="alert" className="mb-2 break-words text-xs text-rose-700 dark:text-rose-300">
                {periodReadError}
              </p>
            )}
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">切换会计期间</span>
              {currentPeriod && (
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10px] font-medium',
                    currentPeriod.status === 'closed'
                      ? 'bg-slate-100 text-slate-600 dark:bg-[#222c3a] dark:text-slate-300'
                      : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
                  )}
                >
                  {currentPeriod.status === 'closed' ? '已结账' : '开放中'}
                </span>
              )}
            </div>
            {selectedCompanyId && companyPeriods.length > 0 ? (
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={selectedYear}
                  onChange={(e) => handleYearChange(Number(e.target.value))}
                  className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:border-[#145369] focus:outline-none dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                  title="选择年份"
                >
                  {periodYears.map((year) => (
                    <option key={year} value={year}>
                      {year}年
                    </option>
                  ))}
                </select>
                <select
                  value={selectedMonth}
                  onChange={(e) => handleMonthChange(Number(e.target.value))}
                  className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:border-[#145369] focus:outline-none dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                  title="选择月份"
                >
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
                    const periodForMonth = companyPeriods.find(
                      (p) => p.period_year === selectedYear && p.period_month === m,
                    )
                    return (
                      <option key={m} value={m} disabled={!periodForMonth}>
                        {String(m).padStart(2, '0')}月{!periodForMonth ? ' (未建)' : ''}
                      </option>
                    )
                  })}
                </select>
              </div>
            ) : (
              <p className="py-2 text-xs text-slate-500 dark:text-slate-400">
                {selectedCompanyId ? '当前账套暂无可用账期' : '请先选择客户账套'}
              </p>
            )}
          </div>
        )}
      </div>

      {periodReadError && (
        <button
          type="button"
          title={periodReadError}
          aria-label="重试账期读取"
          disabled={isLoading}
          onClick={() => selectedCompanyId && void fetchPeriods(selectedCompanyId, true)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )
}
