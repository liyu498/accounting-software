import { Link, useLocation } from 'react-router-dom'
import { cn } from '../../lib/utils'
import { getModuleSubNav } from '../../lib/navigationConfig'

export function ModuleSubNav() {
  const location = useLocation()
  const group = getModuleSubNav(location.pathname)

  if (!group || group.tabs.length <= 1) return null

  return (
    <div className="border-b border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]">
      <nav
        aria-label={group.ariaLabel ?? `${group.title}子模块`}
        className="flex items-center gap-1 overflow-x-auto px-3 py-1.5 sm:px-4"
      >
        <span className="mr-2 hidden shrink-0 text-[11px] font-medium text-slate-600 dark:text-slate-400 md:inline">
          {group.title}
        </span>
        {group.tabs.map((tab) => {
          const active = location.pathname === tab.path
          return (
            <Link
              key={tab.path}
              to={tab.path}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'relative inline-flex h-7 shrink-0 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap',
                active
                  ? 'bg-[#e9f3f6] text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-[#1c2430] dark:hover:text-white',
              )}
            >
              {tab.label}
            </Link>
          )
        })}
      </nav>
    </div>
  )
}
