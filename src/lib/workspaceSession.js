let tabs = []
const drafts = new Map()
const listeners = new Set()
const notify = () => listeners.forEach(listener => listener())

export const workspaceScope = (userId, companyId, periodId) => JSON.stringify([userId || '', companyId || '', periodId || ''])
export const workspaceKey = (scope, path) => JSON.stringify([scope, path])
export const workspacePath = (pathname, search = '') => pathname === '/vouchers/new' ? pathname + search : pathname
export const workspaceSnapshot = () => tabs
export const subscribeWorkspaces = listener => { listeners.add(listener); return () => listeners.delete(listener) }
export const readWorkspaceDraft = key => drafts.get(key)

export function visitWorkspace(scope, path, label) {
  const key = workspaceKey(scope, path)
  if (tabs.some(tab => tab.key === key)) return
  tabs = [...tabs, { key, scope, path, label, dirty: false, revision: 0 }]
  notify()
}

export function saveWorkspaceDraft(key, draft, dirty) {
  drafts.set(key, draft)
  if (tabs.some(tab => tab.key === key && tab.dirty !== dirty)) {
    tabs = tabs.map(tab => tab.key === key ? { ...tab, dirty } : tab)
    notify()
  }
}

export function closeWorkspace(key) {
  drafts.delete(key)
  tabs = tabs.filter(tab => tab.key !== key)
  notify()
}

export function clearWorkspaceDraft(key) {
  drafts.delete(key)
  tabs = tabs.map(tab => tab.key === key ? { ...tab, dirty: false } : tab)
  notify()
}

export function refreshWorkspace(key) {
  drafts.delete(key)
  tabs = tabs.map(tab => tab.key === key ? { ...tab, dirty: false, revision: tab.revision + 1 } : tab)
  notify()
}
