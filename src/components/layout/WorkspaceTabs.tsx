import { RefreshCw, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { cn } from '../../lib/utils'
import {
  closeWorkspace,
  refreshWorkspace,
  subscribeWorkspaces,
  visitWorkspace,
  workspaceKey,
  workspacePath,
  workspaceScope,
  workspaceSnapshot,
} from '../../lib/workspaceSession.js'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import { usePeriodStore } from '../../stores/periodStore'

export function WorkspaceTabs({ labels }: { labels: Record<string, string> }) {
  const location = useLocation()
  const navigate = useNavigate()
  const userId = useAuthStore((state) => state.user?.id)
  const companyId = useCompanyStore((state) => state.selectedCompanyId)
  const periodId = usePeriodStore((state) => state.currentPeriodId)
  const scope = workspaceScope(userId, companyId, periodId)
  const path = workspacePath(location.pathname, location.search)
  const key = workspaceKey(scope, path)
  const tabs = (
    useSyncExternalStore(subscribeWorkspaces, workspaceSnapshot) as {
      key: string
      scope: string
      path: string
      label: string
      dirty: boolean
    }[]
  ).filter((tab) => tab.scope === scope)
  const [pendingAction, setPendingAction] = useState<{ key: string; mode: 'close' | 'refresh' } | null>(null)
  const tabListRef = useRef<HTMLElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    visitWorkspace(scope, '/dashboard', '首页')
    const label =
      labels[location.pathname] ||
      (location.pathname.startsWith('/vouchers/edit/')
        ? '编辑会计凭证'
        : location.pathname.startsWith('/vouchers/')
          ? '凭证详情'
          : '业务页面')
    visitWorkspace(scope, path, label)
  }, [scope, path, location.pathname, labels])

  useEffect(() => {
    tabListRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [key, tabs.length])

  useEffect(() => {
    setPendingAction(null)
  }, [scope])

  useEffect(() => {
    if (!pendingAction) return
    const previous = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    const buttons = dialog?.querySelectorAll<HTMLButtonElement>('button')
    buttons?.[0]?.focus()
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setPendingAction(null)
      }
      if (event.key === 'Tab' && buttons?.length) {
        const target = event.shiftKey ? buttons[0] : buttons[buttons.length - 1]
        if (document.activeElement === target) {
          event.preventDefault()
          ;(event.shiftKey ? buttons[buttons.length - 1] : buttons[0]).focus()
        }
      }
    }
    dialog?.addEventListener('keydown', keydown)
    return () => {
      dialog?.removeEventListener('keydown', keydown)
      if (previous?.isConnected) previous.focus()
    }
  }, [pendingAction])

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (workspaceSnapshot().some((tab) => tab.dirty)) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  const close = (targetKey: string) => {
    const index = tabs.findIndex((tab) => tab.key === targetKey)
    closeWorkspace(targetKey)
    setPendingAction(null)
    if (targetKey === key) navigate(tabs[index - 1]?.path || '/dashboard')
  }

  const refresh = (targetKey: string) => {
    refreshWorkspace(targetKey)
    setPendingAction(null)
  }

  const closeOthers = () => {
    const dirtyOthers = tabs.filter((tab) => tab.key !== key && tab.path !== '/dashboard' && tab.dirty)
    if (dirtyOthers.length > 0) {
      setPendingAction({ key: dirtyOthers[0].key, mode: 'close' })
      return
    }
    tabs
      .filter((tab) => tab.key !== key && tab.path !== '/dashboard')
      .forEach((tab) => closeWorkspace(tab.key))
  }

  return (
    <>
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-slate-50/80 px-3 dark:border-[#26303d] dark:bg-[#10151c] sm:px-4">
        <nav
          ref={tabListRef}
          aria-label="已打开页面"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pt-1.5"
        >
          {tabs.map((tab) => {
            const active = tab.key === key
            return (
              <div
                key={tab.key}
                className={cn(
                  'group flex shrink-0 items-center rounded-t-md border-x border-t',
                  active
                    ? 'border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]'
                    : 'border-transparent hover:bg-white/60 dark:hover:bg-[#19212b]',
                )}
              >
                <button
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => navigate(tab.path)}
                  className={cn(
                    'h-8 max-w-44 truncate px-2.5 text-xs font-medium',
                    active
                      ? 'text-[#145369] dark:text-[#7dd3fc]'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white',
                  )}
                >
                  {tab.dirty && <span className="mr-1 inline-block text-amber-600 dark:text-amber-400">●</span>}
                  {tab.label}
                </button>
                {active && (
                  <button
                    type="button"
                    aria-label={`刷新${tab.label}`}
                    title={`刷新${tab.label}`}
                    onClick={() =>
                      tab.dirty ? setPendingAction({ key: tab.key, mode: 'refresh' }) : refresh(tab.key)
                    }
                    className="flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-[#1c2430] dark:hover:text-slate-200"
                  >
                    <RefreshCw className="h-3 w-3" />
                  </button>
                )}
                {tab.path !== '/dashboard' && (
                  <button
                    type="button"
                    aria-label={`关闭${tab.label}`}
                    title={`关闭${tab.label}`}
                    onClick={() =>
                      tab.dirty ? setPendingAction({ key: tab.key, mode: 'close' }) : close(tab.key)
                    }
                    className="mr-1 flex h-6 w-6 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-[#1c2430] dark:hover:text-slate-200"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )
          })}
        </nav>
        {tabs.length > 2 && (
          <button
            type="button"
            onClick={closeOthers}
            className="ml-2 hidden shrink-0 rounded px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-[#1c2430] dark:hover:text-slate-200 sm:inline-flex"
          >
            关闭其他
          </button>
        )}
      </div>

      {pendingAction && (
        <div
          ref={dialogRef}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label={pendingAction.mode === 'refresh' ? '刷新未保存页面' : '关闭未保存页面'}
        >
          <section className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-5 text-sm shadow-elevated dark:border-[#344254] dark:bg-[#141b23]">
            <h2 className="font-semibold text-slate-900 dark:text-slate-100">放弃尚未保存的凭证？</h2>
            <p className="mt-2 text-xs leading-5 text-slate-600 dark:text-slate-300">
              本页未保存的修改和待保存附件将被清除，其他页面不受影响。
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="h-8 rounded-md border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:text-slate-200 dark:hover:bg-[#1c2430]"
              >
                继续编辑
              </button>
              <button
                type="button"
                onClick={() =>
                  pendingAction.mode === 'refresh'
                    ? refresh(pendingAction.key)
                    : close(pendingAction.key)
                }
                className="h-8 rounded-md bg-rose-600 px-3 text-xs font-medium text-white hover:bg-rose-700"
              >
                {pendingAction.mode === 'refresh' ? '放弃并刷新' : '放弃并关闭'}
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  )
}
