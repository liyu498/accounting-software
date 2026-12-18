import { ChevronDown, Menu, Monitor, Moon, Search, Sun, User } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { cn } from '../../lib/utils'
import { recordAuditLog } from '../../lib/exportJobs'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'
import { useThemeStore, type ThemeMode } from '../../stores/themeStore'
import { SystemRestoreNotice } from '../operations/SystemRestoreNotice'
import { CommandPalette } from './CommandPalette'

interface DesktopShellProps {
  mode: 'agency' | 'account'
  sidebarContent: (closeMobile: () => void) => ReactNode
  headerLeft: ReactNode
  subHeader?: ReactNode
  children: ReactNode
}

export function DesktopShell({
  mode,
  sidebarContent,
  headerLeft,
  subHeader,
  children,
}: DesktopShellProps) {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)
  const [showUserMenu, setShowUserMenu] = useState(false)
  const { user, logout } = useAuthStore()
  const selectedCompany = useCompanyStore((state) =>
    state.companies.find((company) => company.id === state.selectedCompanyId),
  )
  const currentPeriod = usePeriodStore((state) =>
    state.periods.find((period) => period.id === state.currentPeriodId),
  )
  const navigate = useNavigate()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCommandOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const periodText = currentPeriod
    ? `${currentPeriod.period_year}-${String(currentPeriod.period_month).padStart(2, '0')}`
    : '未选择账期'

  const handleLogout = () => {
    recordAuditLog({
      module: mode === 'agency' ? '机构顶栏' : '账套顶栏',
      action: '退出登录',
      object: user?.username || 'admin',
      level: '普通',
      result: '成功',
      voucher: `${periodText}/${selectedCompany?.name || '机构总览'}`,
      attachment: '顶栏操作快照',
    })
    setShowUserMenu(false)
    logout()
    navigate('/login')
  }

  return (
    <div className="flex h-screen overflow-hidden bg-[#f4f7fa] text-slate-900 dark:bg-[#0b0f14] dark:text-slate-100">
      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/40 backdrop-blur-[1px] lg:hidden"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}

      {/* Left Sidebar */}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-[228px] shrink-0 flex-col border-r border-slate-200 bg-[#f1f5f9] text-slate-800 transition-transform duration-150 dark:border-[#26303d] dark:bg-[#10151c] dark:text-slate-200 lg:static lg:translate-x-0',
          isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        {/* Brand + Mode Segmented Control */}
        <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-slate-200 px-3.5 dark:border-[#26303d]">
          <Link
            to="/"
            onClick={() => setIsMobileMenuOpen(false)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#145369] text-xs font-semibold text-white dark:bg-[#1e738e]"
          >
            账
          </Link>
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
              AI 代理记账
            </div>
            <div className="truncate text-[11px] text-slate-600 dark:text-slate-400">
              多账套财税工作台
            </div>
          </div>
        </div>

        <div className="border-b border-slate-200 p-2 dark:border-[#26303d]">
          <div
            className="grid grid-cols-2 rounded-md bg-slate-200/75 p-0.5 text-xs dark:bg-[#19212b]"
            role="group"
            aria-label="工作模式切换"
          >
            <Link
              to="/"
              onClick={() => setIsMobileMenuOpen(false)}
              className={cn(
                'flex h-7 items-center justify-center rounded font-medium',
                mode === 'agency'
                  ? 'bg-white text-[#145369] ring-1 ring-inset ring-slate-200/80 dark:bg-[#141b23] dark:text-[#67c6df] dark:ring-[#26303d]'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200',
              )}
            >
              机构总览
            </Link>
            <Link
              to={selectedCompany ? '/dashboard' : '/'}
              onClick={() => setIsMobileMenuOpen(false)}
              className={cn(
                'flex h-7 items-center justify-center rounded font-medium',
                mode === 'account'
                  ? 'bg-white text-[#145369] ring-1 ring-inset ring-slate-200/80 dark:bg-[#141b23] dark:text-[#67c6df] dark:ring-[#26303d]'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200',
              )}
            >
              当前账套
            </Link>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-2 py-2.5" aria-label="主导航">
          {sidebarContent(() => setIsMobileMenuOpen(false))}
        </nav>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="relative z-[60] flex h-11 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 dark:border-[#26303d] dark:bg-[#141b23] sm:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen((open) => !open)}
              aria-label="打开菜单"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-[#344254] dark:text-slate-300 dark:hover:bg-[#1c2430] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            {headerLeft}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="hidden h-8 items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-500 hover:border-slate-300 hover:bg-white hover:text-slate-800 dark:border-[#344254] dark:bg-[#19212b] dark:text-slate-400 dark:hover:border-[#4c5f78] dark:hover:text-slate-200 md:inline-flex"
              title="全局搜索客户、账期或功能 (⌘K)"
            >
              <Search className="h-3.5 w-3.5" />
              <span>快速跳转</span>
              <kbd className="rounded border border-slate-200 bg-white px-1 py-0.5 font-mono text-[10px] text-slate-500 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-400">
                ⌘K
              </kbd>
            </button>

            <ThemeToggle />

            <div className="relative">
              <button
                type="button"
                aria-label={`${user?.username || 'admin'} 账户菜单`}
                title="账户菜单"
                aria-expanded={showUserMenu}
                onClick={() => setShowUserMenu((open) => !open)}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"
              >
                <User className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                <span className="hidden sm:inline">{user?.username || 'admin'}</span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              </button>
              {showUserMenu && (
                <>
                  <div className="fixed inset-0 z-[70]" onClick={() => setShowUserMenu(false)} />
                  <div className="animate-fade-in absolute right-0 top-full z-[80] mt-1.5 w-48 rounded-lg border border-slate-200 bg-white py-1 text-slate-700 shadow-elevated dark:border-[#344254] dark:bg-[#1a232e] dark:text-slate-200">
                    <div className="border-b border-slate-100 px-3 py-2 dark:border-[#26303d]">
                      <div className="text-xs font-semibold">
                        {user?.realName || user?.username || 'admin'}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {mode === 'agency' ? '代理机构操作员' : '当前账套操作员'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowUserMenu(false)
                        navigate('/agency/permissions')
                      }}
                      className="block w-full px-3 py-1.5 text-left text-xs hover:bg-slate-50 dark:hover:bg-[#222c3a]"
                    >
                      权限与密码设置
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowUserMenu(false)
                        navigate('/settings/audit-log')
                      }}
                      className="block w-full px-3 py-1.5 text-left text-xs hover:bg-slate-50 dark:hover:bg-[#222c3a]"
                    >
                      操作审计日志
                    </button>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="block w-full border-t border-slate-100 px-3 py-1.5 text-left text-xs text-rose-600 hover:bg-rose-50 dark:border-[#26303d] dark:text-rose-300 dark:hover:bg-rose-950/40"
                    >
                      退出登录
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        <SystemRestoreNotice />
        {subHeader}
        <main className="min-h-0 flex-1 overflow-auto p-2.5 lg:p-3">{children}</main>
      </div>

      <CommandPalette open={commandOpen} onClose={() => setCommandOpen(false)} />
    </div>
  )
}

function ThemeToggle() {
  const { mode, setMode } = useThemeStore()
  const [showMenu, setShowMenu] = useState(false)
  const themeOptions: { value: ThemeMode; label: string; icon: ReactNode }[] = [
    { value: 'system', label: '跟随系统', icon: <Monitor className="h-3.5 w-3.5" /> },
    { value: 'light', label: '浅色', icon: <Sun className="h-3.5 w-3.5" /> },
    { value: 'dark', label: '深色', icon: <Moon className="h-3.5 w-3.5" /> },
  ]
  const currentIcon =
    mode === 'dark' ? (
      <Moon className="h-3.5 w-3.5" />
    ) : mode === 'light' ? (
      <Sun className="h-3.5 w-3.5" />
    ) : (
      <Monitor className="h-3.5 w-3.5" />
    )

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setShowMenu(!showMenu)}
        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-300 dark:hover:bg-[#1c2430]"
        title="主题设置"
        aria-label="主题设置"
        aria-haspopup="menu"
        aria-expanded={showMenu}
      >
        {currentIcon}
      </button>
      {showMenu && (
        <>
          <div className="fixed inset-0 z-[70]" onClick={() => setShowMenu(false)} />
          <div
            role="menu"
            aria-label="系统主题"
            className="animate-fade-in absolute right-0 top-full z-[80] mt-1.5 min-w-[120px] rounded-lg border border-slate-200 bg-white py-1 shadow-elevated dark:border-[#344254] dark:bg-[#1a232e]"
          >
            {themeOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={mode === option.value}
                onClick={() => {
                  setMode(option.value)
                  setShowMenu(false)
                }}
                className={cn(
                  'flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs',
                  mode === option.value
                    ? 'bg-[#e9f3f6] font-medium text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]'
                    : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-[#222c3a]',
                )}
              >
                {option.icon}
                {option.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
