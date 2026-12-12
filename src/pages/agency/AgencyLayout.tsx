import {
  BarChart3,
  Building2,
  CheckSquare,
  Download,
  KeyRound,
  Notebook,
} from 'lucide-react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { AGENCY_NAV_GROUPS } from '../../lib/navigationConfig'
import { cn } from '../../lib/utils'
import { DesktopShell } from '../../components/layout/DesktopShell'
import { ModuleSubNav } from '../../components/layout/ModuleSubNav'
import { agencyNavItems } from './agencyNav'

const agencyIcons: Record<string, React.ReactNode> = {
  'agency-clients': <Building2 className="h-4 w-4" />,
  'agency-batch': <CheckSquare className="h-4 w-4" />,
  'agency-auth': <KeyRound className="h-4 w-4" />,
  'agency-stats': <BarChart3 className="h-4 w-4" />,
  'agency-downloads': <Download className="h-4 w-4" />,
  'agency-service': <Notebook className="h-4 w-4" />,
}

export function AgencyLayout() {
  const location = useLocation()

  return (
    <DesktopShell
      mode="agency"
      headerLeft={
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
            代理机构工作台
          </span>
          <span className="hidden rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600 dark:border-[#344254] dark:bg-[#19212b] dark:text-slate-300 sm:inline-flex">
            跨客户批量管理
          </span>
        </div>
      }
      subHeader={<ModuleSubNav />}
      sidebarContent={(closeMobile) => (
        <div className="space-y-0.5">
          {AGENCY_NAV_GROUPS.map((item) => {
            const active = item.matchPaths.includes(location.pathname)
            const description = agencyNavItems.find((nav) => nav.path === item.path)?.description
            return (
              <Link
                key={item.id}
                to={item.path}
                title={description}
                onClick={closeMobile}
                className={cn(
                  'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-xs font-medium transition-colors',
                  active
                    ? 'bg-[#e9f3f6] text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]'
                    : 'text-slate-700 hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-[#19212b] dark:hover:text-white',
                )}
              >
                <span
                  className={cn(
                    'shrink-0',
                    active ? 'text-[#145369] dark:text-[#67c6df]' : 'text-slate-400 dark:text-slate-500',
                  )}
                >
                  {agencyIcons[item.id]}
                </span>
                <span className="truncate">{item.label}</span>
              </Link>
            )
          })}
        </div>
      )}
    >
      <div className="mx-auto w-full max-w-[1440px]">
        <Outlet />
      </div>
    </DesktopShell>
  )
}
