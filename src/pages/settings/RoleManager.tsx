import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, ChevronRight, Edit2, Eye, EyeOff, KeyRound, Plus, RefreshCw, Shield, Trash2, Users, X } from 'lucide-react'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { automationApi } from '../../lib/api'
import { useCompanyStore, type Company } from '../../stores/companyStore'
import { usePermission } from '../../lib/usePermission'
import { useSearchParams } from 'react-router-dom'
import { AgentAuthorizationPolicyPanel } from '../../components/operations/AgentAuthorizationPolicyPanel'

interface Role {
  id: string
  name: string
  code: string
  description: string
  is_system: number
  created_at: string
}

interface RolePermission {
  id: string
  role_id: string
  resource: string
  action: string
}

interface RoleWithPermissions {
  role: Role
  permissions: RolePermission[]
}

interface UserWithRole {
  id: string
  username: string
  real_name: string
  role: string
  role_id: string | null
  role_name: string | null
  company_ids: string[]
}

type ScopeCompany = Pick<Company, 'id' | 'code' | 'name' | 'tax_id' | 'tax_type'>

type MemberDraft = {
  username: string
  realName: string
  password: string
  passwordConfirm: string
  roleId: string
  companyIds: Set<string>
}

const emptyMemberDraft = (): MemberDraft => ({
  username: '',
  realName: '',
  password: '',
  passwordConfirm: '',
  roleId: '',
  companyIds: new Set(),
})

const isPasswordLongEnough = (password: string) => Array.from(password).length >= 6

const RESOURCES = [
  { key: 'vouchers', label: '凭证与审核' },
  { key: 'invoices', label: '发票与采集' },
  { key: 'tax', label: '税务申报' },
  { key: 'reports', label: '财务报表' },
  { key: 'ledger', label: '账簿查询' },
  { key: 'period', label: '期间结账' },
  { key: 'bank', label: '银行与结算' },
  { key: 'inventory', label: '存货与资产' },
  { key: 'payroll', label: '人事与薪税' },
  { key: 'settings', label: '账套与设置' },
  { key: 'users', label: '成员与权限' },
]

const ACTIONS = [
  { key: 'view', label: '查看' },
  { key: 'create', label: '新增' },
  { key: 'edit', label: '编辑' },
  { key: 'approve', label: '审核' },
  { key: 'export', label: '导出' },
  { key: 'delete', label: '删除' },
]

const previewPermission = (roleId: string, resource: string, action: string): RolePermission => ({
  id: `${roleId}-${resource}-${action}`,
  role_id: roleId,
  resource,
  action,
})

const ROLE_PREVIEW_STORAGE_KEY = 'accounting-preview-role-manager-v1'

type PreviewRoleManagerData = {
  roles: RoleWithPermissions[]
  users: UserWithRole[]
}

function createPermissionDraft(permissions: RolePermission[] = []) {
  return Object.fromEntries(RESOURCES.map((resource) => [
    resource.key,
    new Set(permissions.filter((permission) => permission.resource === resource.key).map((permission) => permission.action)),
  ])) as Record<string, Set<string>>
}

function getPermissionCount(role: RoleWithPermissions) {
  return role.permissions.length
}

function emptyPreviewRoleManagerData(): PreviewRoleManagerData {
  return { roles: [], users: [] }
}

function loadPreviewRoleManagerData(): PreviewRoleManagerData {
  if (typeof window === 'undefined') return emptyPreviewRoleManagerData()
  try {
    const parsed = JSON.parse(window.localStorage.getItem(ROLE_PREVIEW_STORAGE_KEY) || 'null') as Partial<PreviewRoleManagerData> | null
    if (!parsed || !Array.isArray(parsed.roles) || !Array.isArray(parsed.users)) return emptyPreviewRoleManagerData()
    return {
      roles: parsed.roles.filter((item): item is RoleWithPermissions => Boolean(item?.role?.id && item.role.name && Array.isArray(item.permissions))).map((item) => ({ role: { ...item.role }, permissions: item.permissions.map((permission) => ({ ...permission })) })),
      users: parsed.users.filter((item): item is UserWithRole => Boolean(item?.id && item.username)).map((item) => ({ ...item, company_ids: Array.isArray(item.company_ids) ? [...item.company_ids] : [] })),
    }
  } catch {
    return emptyPreviewRoleManagerData()
  }
}

function savePreviewRoleManagerData(data: PreviewRoleManagerData) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(ROLE_PREVIEW_STORAGE_KEY, JSON.stringify(data))
  } catch {
    // Browser preview remains read-only when local storage is unavailable.
  }
}

export function RoleManager({ scope = 'agency' }: { scope?: 'agency' | 'company' }) {
  const { selectedCompanyId, companies, fetchCompanies } = useCompanyStore()
  const { canView, isAdmin, hasPermission } = usePermission()
  const [searchParams,setSearchParams] = useSearchParams()
  const [roles, setRoles] = useState<RoleWithPermissions[]>([])
  const [users, setUsers] = useState<UserWithRole[]>([])
  const [activeTab, setActiveTab] = useState<'roles' | 'users' | 'agent-policies'>(() => searchParams.get('tab')==='agent-policies' ? 'agent-policies' : searchParams.get('tab')==='users' ? 'users' : 'roles')
  useEffect(() => { const tab=searchParams.get('tab');setActiveTab(tab==='agent-policies' ? 'agent-policies' : tab==='users' ? 'users' : 'roles') },[searchParams])
  const selectTab = (tab: 'roles' | 'users' | 'agent-policies') => {setActiveTab(tab);setSearchParams(previous=>{const next=new URLSearchParams(previous);next.set('tab',tab);return next},{replace:true})}
  const [userPageNumber, setUserPageNumber] = useState(1)
  const [userPageSize, setUserPageSize] = useState(20)
  const [expandedRole, setExpandedRole] = useState<string | null>(null)
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null)
  const [showEditor, setShowEditor] = useState(false)
  const [roleName, setRoleName] = useState('')
  const [roleCode, setRoleCode] = useState('')
  const [roleDescription, setRoleDescription] = useState('')
  const [permissionDraft, setPermissionDraft] = useState<Record<string, Set<string>>>(createPermissionDraft())
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [scopeUser, setScopeUser] = useState<UserWithRole | null>(null)
  const [scopeCompanyIds, setScopeCompanyIds] = useState<Set<string>>(new Set())
  const [pendingRoleDeletion, setPendingRoleDeletion] = useState<RoleWithPermissions | null>(null)
  const [memberDraft, setMemberDraft] = useState<MemberDraft | null>(null)
  const [resetTarget, setResetTarget] = useState<UserWithRole | null>(null)
  const [resetPassword, setResetPassword] = useState('')
  const [savingMember, setSavingMember] = useState(false)

  const writePermissionAudit = (action: string, object: string, detail: string) => {
    if (!isTauri) return
    void automationApi.writeOperationAuditLog({
      moduleName: '机构权限管理',
      action,
      objectRef: object,
      riskLevel: '高',
      result: '成功',
      detail,
    })
  }

  const loadData = useCallback(async () => {
    setLoading(true)
    setNotice(null)
    if (!isTauri) {
      const preview = loadPreviewRoleManagerData()
      setRoles(preview.roles)
      setUsers(preview.users)
      setLoading(false)
      return
    }

    try {
      const [rolesData, usersData] = await Promise.all([
        invoke<RoleWithPermissions[]>('get_roles'),
        invoke<UserWithRole[]>('get_users_with_roles', {
          companyId: scope === 'company' ? selectedCompanyId || undefined : undefined,
        }),
      ])
      setRoles(rolesData)
      setUsers(usersData)
    } catch (error) {
      console.error('Failed to load roles:', error)
      setNotice('权限数据加载失败，请检查本机数据库与当前登录身份。')
    } finally {
      setLoading(false)
    }
  }, [scope, selectedCompanyId])

  useEffect(() => {
    if(activeTab!=='agent-policies') loadData()
  }, [loadData,activeTab])

  useEffect(() => {
    if (!isTauri && !loading) savePreviewRoleManagerData({ roles, users })
  }, [loading, roles, users])

  useEffect(() => {
    void fetchCompanies()
  }, [fetchCompanies])

  const selectedRole = useMemo(() => roles.find((item) => item.role.id === editingRoleId) ?? null, [editingRoleId, roles])
  const isEditorOpen = showEditor || Boolean(selectedRole)
  const assignmentCount = users.filter((user) => user.role_id).length
  const userPage = useMemo(
    () => paginateOperationalRows(users, userPageNumber, userPageSize),
    [userPageNumber, userPageSize, users],
  )
  const scopeCompanies = useMemo<ScopeCompany[]>(() => {
    const activeCompanies = companies
      .filter((company) => company.is_deleted !== 1)
      .map(({ id, code, name, tax_id, tax_type }) => ({ id, code, name, tax_id, tax_type }))
    return activeCompanies
  }, [companies])

  const openNewRole = () => {
    setEditingRoleId(null)
    setRoleName('')
    setRoleCode('')
    setRoleDescription('')
    setPermissionDraft(createPermissionDraft())
    setShowEditor(true)
  }

  const openEditRole = (role: RoleWithPermissions) => {
    setEditingRoleId(role.role.id)
    setRoleName(role.role.name)
    setRoleCode(role.role.code)
    setRoleDescription(role.role.description)
    setPermissionDraft(createPermissionDraft(role.permissions))
    setShowEditor(false)
  }

  const closeEditor = () => {
    setShowEditor(false)
    setEditingRoleId(null)
    setPermissionDraft(createPermissionDraft())
  }

  const togglePermission = (resource: string, action: string) => {
    setPermissionDraft((previous) => {
      const next = { ...previous }
      const values = new Set(next[resource] || [])
      if (values.has(action)) values.delete(action)
      else values.add(action)
      next[resource] = values
      return next
    })
  }

  const draftPermissions = () => RESOURCES.flatMap((resource) =>
    [...(permissionDraft[resource.key] || [])].map((action) => ({ resource: resource.key, action })),
  )

  const saveRole = async () => {
    const name = roleName.trim()
    const code = roleCode.trim().toLowerCase().replace(/\s+/g, '_')
    if (!name || !code) {
      setNotice('请填写角色名称和角色编码。')
      return
    }
    const permissions = draftPermissions()

    if (!isTauri) {
      if (selectedRole) {
        setRoles((current) => current.map((item) => item.role.id === selectedRole.role.id
          ? { ...item, role: { ...item.role, name, code, description: roleDescription.trim() }, permissions: permissions.map((item) => previewPermission(selectedRole.role.id, item.resource, item.action)) }
          : item))
        setNotice(`已在预览数据中更新“${name}”。`)
      } else {
        const id = `preview-role-${Date.now()}`
        setRoles((current) => [...current, {
          role: { id, name, code, description: roleDescription.trim() || '未填写角色说明。', is_system: 0, created_at: new Date().toISOString() },
          permissions: permissions.map((item) => previewPermission(id, item.resource, item.action)),
        }])
        setNotice(`已在预览数据中新增“${name}”。`)
      }
      closeEditor()
      return
    }

    try {
      if (selectedRole) {
        await invoke('update_role', { input: { id: selectedRole.role.id, name, description: roleDescription.trim(), permissions } })
      } else {
        await invoke('create_role', { input: { name, code, description: roleDescription.trim(), permissions } })
      }
      closeEditor()
      await loadData()
      writePermissionAudit(selectedRole ? '更新角色权限' : '新增角色权限', `${code}｜${name}`, `${permissions.length} 项权限`)
      setNotice(selectedRole ? '角色权限已保存。' : '角色已创建。')
    } catch (error) {
      console.error('Failed to save role:', error)
      setNotice('角色保存失败，请检查角色编码是否重复。')
    }
  }

  const deleteRole = (role: RoleWithPermissions) => {
    if (role.role.is_system === 1) return
    setPendingRoleDeletion(role)
  }

  const confirmRoleDeletion = async () => {
    const role = pendingRoleDeletion
    if (!role) return
    setPendingRoleDeletion(null)
    if (!isTauri) {
      setRoles((current) => current.filter((item) => item.role.id !== role.role.id))
      setUsers((current) => current.map((user) => user.role_id === role.role.id ? { ...user, role_id: null, role_name: null } : user))
      setNotice(`已从预览数据中删除“${role.role.name}”。`)
      return
    }
    try {
      await invoke('delete_role', { id: role.role.id })
      await loadData()
      writePermissionAudit('删除角色权限', `${role.role.code}｜${role.role.name}`, '已解除成员角色关联')
      setNotice('角色已删除。')
    } catch (error) {
      console.error('Failed to delete role:', error)
      setNotice('角色删除失败，该角色可能仍被成员引用。')
    }
  }

  const updateUserRole = async (user: UserWithRole, roleId: string) => {
    const nextRole = roles.find((item) => item.role.id === roleId)
    if (!nextRole) return
    if (!isTauri) {
      setUsers((current) => current.map((item) => item.id === user.id ? {
        ...item,
        role_id: roleId,
        role_name: nextRole.role.name,
        role: nextRole.role.code,
      } : item))
      setNotice(`已在预览数据中更新 ${user.real_name} 的角色。`)
      return
    }
    try {
      await invoke('update_user_role', { input: { userId: user.id, roleId } })
      await loadData()
      writePermissionAudit('调整成员角色', `${user.username}｜${nextRole.role.name}`, '成员角色已变更')
      setNotice('成员角色已更新。')
    } catch (error) {
      console.error('Failed to update user role:', error)
      setNotice('成员授权失败，请稍后重试。')
    }
  }

  const openCompanyScopeEditor = (user: UserWithRole) => {
    const availableIds = scopeCompanies.map((company) => company.id)
    const selectedIds = user.company_ids.includes('all') ? availableIds : user.company_ids
    setScopeUser(user)
    setScopeCompanyIds(new Set(selectedIds))
  }

  const closeCompanyScopeEditor = () => {
    setScopeUser(null)
    setScopeCompanyIds(new Set())
  }

  const toggleCompanyScope = (companyId: string) => {
    setScopeCompanyIds((current) => {
      const next = new Set(current)
      if (next.has(companyId)) next.delete(companyId)
      else next.add(companyId)
      return next
    })
  }

  const toggleAllCompanyScopes = () => {
    const availableIds = scopeCompanies.map((company) => company.id)
    setScopeCompanyIds((current) => current.size === availableIds.length ? new Set() : new Set(availableIds))
  }

  const saveCompanyScope = async () => {
    if (!scopeUser) return
    const availableIds = scopeCompanies.map((company) => company.id)
    const nextIds = [...scopeCompanyIds].filter((companyId) => availableIds.includes(companyId))
    if (nextIds.length === 0) {
      setNotice('请至少选择一个可见账套；如需取消成员访问，请先停用成员或调整其角色。')
      return
    }

    if (!isTauri) {
      setUsers((current) => current.map((user) => user.id === scopeUser.id ? { ...user, company_ids: nextIds } : user))
      closeCompanyScopeEditor()
      setNotice(`已在预览数据中更新 ${scopeUser.real_name} 的可见账套范围。`)
      return
    }

    const previousIds = scopeUser.company_ids.includes('all') ? availableIds : scopeUser.company_ids
    const previousSet = new Set(previousIds)
    const nextSet = new Set(nextIds)
    try {
      await Promise.all([
        ...nextIds.filter((companyId) => !previousSet.has(companyId)).map((companyId) => invoke('link_user_company', { input: { userId: scopeUser.id, companyId } })),
        ...previousIds.filter((companyId) => !nextSet.has(companyId)).map((companyId) => invoke('unlink_user_company', { input: { userId: scopeUser.id, companyId } })),
      ])
      closeCompanyScopeEditor()
      await loadData()
      writePermissionAudit('调整成员账套范围', `${scopeUser.username}｜${nextIds.length} 个账套`, '已更新可见账套关联')
      setNotice(`已保存 ${scopeUser.real_name} 的可见账套范围。`)
    } catch (error) {
      console.error('Failed to update user company scope:', error)
      setNotice('保存成员账套范围失败，请检查成员权限和本机数据库。')
    }
  }

  const openMemberEditor = () => {
    if (!roles.length) {
      setNotice('请先创建至少一个角色，再新增登录成员。')
      return
    }
    if (!scopeCompanies.length) {
      setNotice('请先完成企业建档，再为成员分配账套范围。')
      return
    }
    setMemberDraft({
      ...emptyMemberDraft(),
      roleId: roles.find((item) => item.role.code === 'accountant')?.role.id || roles[0].role.id,
    })
  }

  const toggleMemberCompany = (companyId: string) => {
    setMemberDraft((current) => {
      if (!current) return current
      const companyIds = new Set(current.companyIds)
      if (companyIds.has(companyId)) companyIds.delete(companyId)
      else companyIds.add(companyId)
      return { ...current, companyIds }
    })
  }

  const saveMember = async () => {
    if (!memberDraft) return
    const username = memberDraft.username.trim()
    const realName = memberDraft.realName.trim()
    if (!username || !realName || !memberDraft.roleId || memberDraft.companyIds.size === 0) {
      setNotice('请填写成员姓名、登录账号，并选择角色和至少一个账套。')
      return
    }
    if (memberDraft.password !== memberDraft.passwordConfirm) {
      setNotice('两次输入的成员密码不一致。')
      return
    }
    if (!isPasswordLongEnough(memberDraft.password)) {
      setNotice('成员密码至少需要 6 位。')
      return
    }
    const role = roles.find((item) => item.role.id === memberDraft.roleId)
    if (!role) return
    setSavingMember(true)
    try {
      if (isTauri) {
        await invoke('create_user', {
          input: {
            username,
            realName,
            password: memberDraft.password,
            roleId: memberDraft.roleId,
            companyIds: [...memberDraft.companyIds],
          },
        })
        await loadData()
      } else {
        setUsers((current) => [...current, {
          id: `preview-user-${Date.now()}`,
          username,
          real_name: realName,
          role: role.role.code,
          role_id: role.role.id,
          role_name: role.role.name,
          company_ids: [...memberDraft.companyIds],
        }])
      }
      writePermissionAudit('新增登录成员', `${username}｜${role.role.name}`, `${memberDraft.companyIds.size} 个账套`)
      setMemberDraft(null)
      setActiveTab('users')
      setNotice(`成员 ${realName} 已创建，可使用设置的初始密码登录。`)
    } catch (error) {
      console.error('Failed to create user:', error)
      setNotice(`成员创建失败：${String(error)}`)
    } finally {
      setSavingMember(false)
    }
  }

  const saveResetPassword = async () => {
    if (!resetTarget) return
    if (!isPasswordLongEnough(resetPassword)) {
      setNotice('新密码至少需要 6 位。')
      return
    }
    setSavingMember(true)
    try {
      if (isTauri) {
        await invoke('reset_user_password', {
          input: { userId: resetTarget.id, password: resetPassword },
        })
      }
      writePermissionAudit('重置成员密码', resetTarget.username, '管理员已设置新的登录密码')
      setResetTarget(null)
      setResetPassword('')
      setNotice(`已重置 ${resetTarget.real_name} 的登录密码。`)
    } catch (error) {
      console.error('Failed to reset user password:', error)
      setNotice(`密码重置失败：${String(error)}`)
    } finally {
      setSavingMember(false)
    }
  }

  if (activeTab === 'agent-policies' ? !canView('settings') : !canView('users')) {
    return <div className="flex h-64 items-center justify-center text-sm text-slate-500">您没有权限查看机构成员与角色配置。</div>
  }

  return (
    <div className="min-w-0 space-y-3 px-3 pt-3 text-slate-900 dark:text-slate-100">
      <section className="border border-slate-200 bg-white dark:border-[#2e3a4a] dark:bg-[#18202a]">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-[#2e3a4a]">
          <div className="flex min-w-0 items-center gap-2">
            <Shield className="h-4 w-4 shrink-0 text-[#145369] dark:text-[#67c6df]" />
            <div className="min-w-0">
              <h1 className="text-sm font-semibold">机构角色与成员授权</h1>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">维护跨客户账套的操作边界；账套内资料权限仍由角色和数据归属共同控制。</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {activeTab!=='agent-policies' && <button type="button" onClick={loadData} className="inline-flex h-8 items-center gap-1 border border-slate-300 px-2 text-xs text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#2e3a4a] dark:text-slate-200" title="刷新角色与成员数据">
              <RefreshCw className="h-3.5 w-3.5" /> 刷新
            </button>}
            {isAdmin && activeTab === 'roles' && <button type="button" onClick={openNewRole} className="inline-flex h-8 items-center gap-1 bg-[#145369] px-2.5 text-xs font-medium text-white hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894]"><Plus className="h-3.5 w-3.5" /> 新增角色</button>}
            {isAdmin && activeTab === 'users' && <button type="button" onClick={openMemberEditor} className="inline-flex h-8 items-center gap-1 bg-[#145369] px-2.5 text-xs font-medium text-white hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894]"><Plus className="h-3.5 w-3.5" /> 新增成员</button>}
          </div>
        </div>

        {activeTab!=='agent-policies' && <div className="grid border-b border-slate-200 sm:grid-cols-3 dark:border-[#2e3a4a]">
          {[
            ['角色数量', String(roles.length), Shield],
            ['已授权成员', String(assignmentCount), Users],
            ['高权限角色', String(roles.filter((item) => item.role.is_system === 1).length), KeyRound],
          ].map(([label, value, Icon]) => {
            const StatIcon = Icon as typeof Shield
            return <div key={label as string} className="flex h-16 items-center gap-2 border-b border-slate-200 px-3 last:border-b-0 sm:border-b-0 sm:border-r sm:last:border-r-0 dark:border-[#2e3a4a]"><StatIcon className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" /><div><p className="text-xs text-slate-500 dark:text-slate-400">{label as string}</p><p className="mt-0.5 text-lg font-semibold tabular-nums">{value as string}</p></div></div>
          })}
        </div>}

        <div className="flex min-h-9 flex-wrap items-end gap-1 border-b border-slate-200 px-3 dark:border-[#2e3a4a]">
          <button type="button" onClick={() => selectTab('roles')} className={`h-9 border-b-2 px-2.5 text-xs font-medium ${activeTab === 'roles' ? 'border-[#145369] text-[#145369] dark:border-[#67c6df] dark:text-[#67c6df]' : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'}`}>角色与权限矩阵</button>
          <button type="button" onClick={() => selectTab('users')} className={`h-9 border-b-2 px-2.5 text-xs font-medium ${activeTab === 'users' ? 'border-[#145369] text-[#145369] dark:border-[#67c6df] dark:text-[#67c6df]' : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'}`}>成员授权</button>
          <button type="button" onClick={() => selectTab('agent-policies')} className={`h-9 border-b-2 px-2.5 text-xs font-medium ${activeTab === 'agent-policies' ? 'border-[#145369] text-[#145369] dark:border-[#67c6df] dark:text-[#67c6df]' : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'}`}>AI 动作授权</button>
        </div>
      </section>

      {notice && <div className="flex items-center justify-between border border-[#b7d5df] bg-[#e9f3f6] px-3 py-2 text-xs text-[#145369] dark:border-[#265363] dark:bg-[#1e2936] dark:text-[#67c6df]"><span>{notice}</span><button type="button" onClick={() => setNotice(null)} title="关闭提示"><X className="h-3.5 w-3.5" /></button></div>}

      {activeTab === 'agent-policies' ? <AgentAuthorizationPolicyPanel canEdit={hasPermission('settings','edit')} /> : loading ? <div className="flex h-40 items-center justify-center border border-slate-200 bg-white text-sm text-slate-500 dark:border-[#2e3a4a] dark:bg-[#18202a] dark:text-slate-400">正在加载角色与成员授权数据...</div> : activeTab === 'roles' ? (
        <section className="overflow-hidden border border-slate-200 bg-white dark:border-[#2e3a4a] dark:bg-[#18202a]">
          <div className="flex h-9 items-center justify-between border-b border-slate-200 px-3 dark:border-[#2e3a4a]"><h2 className="text-sm font-semibold">角色清单</h2><span className="text-xs text-slate-500 dark:text-slate-400">点击角色查看权限矩阵与生效范围</span></div>
          <div className="hidden min-w-0 lg:block">
            <table className="w-full table-fixed text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 dark:bg-[#1e2936] dark:text-slate-300"><tr><th className="w-9 px-3 py-2"></th><th className="w-[20%] px-3 py-2 font-medium">角色</th><th className="px-3 py-2 font-medium">职责范围</th><th className="w-[10%] px-3 py-2 font-medium">权限项</th><th className="w-[10%] px-3 py-2 font-medium">类型</th><th className="w-[18%] px-3 py-2 text-right font-medium">操作</th></tr></thead>
              <tbody>
                {roles.map((item) => {
                  const expanded = expandedRole === item.role.id
                  return <RoleRow key={item.role.id} role={item} expanded={expanded} canEdit={isAdmin} canDelete={isAdmin} onToggle={() => setExpandedRole(expanded ? null : item.role.id)} onEdit={() => openEditRole(item)} onDelete={() => deleteRole(item)} />
                })}
              </tbody>
            </table>
          </div>
          <div className="space-y-2 p-3 lg:hidden">
            {roles.map((item) => {
              const expanded = expandedRole === item.role.id
              return <article key={item.role.id} className="border border-slate-200 p-3 dark:border-[#2e3a4a]">
                <div className="flex items-start justify-between gap-3">
                  <button type="button" onClick={() => setExpandedRole(expanded ? null : item.role.id)} className="flex min-w-0 items-start gap-2 text-left">
                    <ChevronRight className={`mt-0.5 h-4 w-4 shrink-0 text-slate-500 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                    <span className="min-w-0"><span className="block font-medium">{item.role.name}</span><span className="mt-0.5 block font-mono text-[11px] text-slate-500">{item.role.code}</span></span>
                  </button>
                  <span className="text-xs text-slate-500">{getPermissionCount(item)} 项权限</span>
                </div>
                <p className="mt-2 text-xs leading-5 text-slate-600 dark:text-slate-300">{item.role.description || '未填写角色说明。'}</p>
                {item.role.is_system === 1 ? <span className="mt-2 inline-flex border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300">系统角色</span> :
                  <span className="mt-2 inline-flex border border-slate-200 px-1.5 py-0.5 text-xs text-slate-600 dark:border-[#344254] dark:text-slate-300">自定义</span>}
                {item.role.is_system !== 1 && isAdmin && <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => openEditRole(item)} className="inline-flex h-7 items-center gap-1 border border-slate-300 px-2 text-xs dark:border-[#2e3a4a]"><Edit2 className="h-3.5 w-3.5" />编辑</button>
                  <button type="button" onClick={() => deleteRole(item)} className="inline-flex h-7 items-center gap-1 border border-red-200 px-2 text-xs text-red-700 dark:border-red-900 dark:text-red-300"><Trash2 className="h-3.5 w-3.5" />删除</button>
                </div>}
                {expanded && <div className="mt-3 border-t border-slate-200 pt-3 dark:border-[#2e3a4a]"><PermissionMatrix permissions={createPermissionDraft(item.permissions)} readOnly /></div>}
              </article>
            })}
          </div>
          {!roles.length && <div className="px-3 py-10 text-center text-sm text-slate-500 dark:text-slate-400">当前没有可用角色，请先新增角色并配置权限。</div>}
        </section>
      ) : (
        <section className="overflow-hidden border border-slate-200 bg-white dark:border-[#2e3a4a] dark:bg-[#18202a]">
          <div className="flex h-9 items-center justify-between border-b border-slate-200 px-3 dark:border-[#2e3a4a]"><h2 className="text-sm font-semibold">成员授权</h2><span className="text-xs text-slate-500 dark:text-slate-400">角色变更将写入机构操作留痕；高风险权限须由管理员复核。</span></div>
          <div className="hidden min-w-0 lg:block">
            <table className="w-full table-fixed text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 dark:bg-[#1e2936] dark:text-slate-300">
                <tr><th className="w-[16%] px-3 py-2 font-medium">成员</th><th className="w-[16%] px-3 py-2 font-medium">登录账号</th><th className="w-[14%] px-3 py-2 font-medium">可见账套</th><th className="w-[14%] px-3 py-2 font-medium">当前角色</th><th className="px-3 py-2 text-right font-medium">变更授权</th></tr>
              </thead>
              <tbody>{userPage.rows.map((user) => <tr key={user.id} className="border-t border-slate-100 hover:bg-slate-50 dark:border-[#26303d] dark:hover:bg-[#1a232e]">
                <td className="break-words px-3 py-2.5 font-medium">{user.real_name}</td>
                <td className="break-words px-3 py-2.5 font-mono text-slate-500 dark:text-slate-400">{user.username}</td>
                <td className="px-3 py-2.5">{user.company_ids.includes('all') ? '全部客户账套' : `${user.company_ids.length} 个账套`}</td>
                <td className="px-3 py-2.5"><span className="inline-flex border border-slate-200 px-1.5 py-0.5 text-slate-700 dark:border-[#2e3a4a] dark:text-slate-200">{user.role_name || user.role || '未分配'}</span></td>
                <td className="px-3 py-2.5 text-right">{isAdmin ? <div className="flex flex-wrap justify-end gap-2">
                  <select value={user.role_id || ''} onChange={(event) => updateUserRole(user, event.target.value)} className="h-7 min-w-28 border border-slate-300 bg-white px-2 text-xs text-slate-700 dark:border-[#2e3a4a] dark:bg-[#0e131a] dark:text-slate-100" title={`为${user.real_name}分配角色`}><option value="">选择角色</option>{roles.map((role) => <option key={role.role.id} value={role.role.id}>{role.role.name}</option>)}</select>
                  {scope === 'agency' && <button type="button" onClick={() => openCompanyScopeEditor(user)} className="inline-flex h-7 items-center gap-1 border border-slate-300 px-2 text-xs text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#2e3a4a] dark:text-slate-200" title={`设置${user.real_name}的可见账套范围`}><KeyRound className="h-3.5 w-3.5" /> 账套范围</button>}
                  <button type="button" onClick={() => { setResetTarget(user); setResetPassword('') }} className="inline-flex h-7 items-center gap-1 border border-slate-300 px-2 text-xs text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#2e3a4a] dark:text-slate-200" title={`重置${user.real_name}的登录密码`}><KeyRound className="h-3.5 w-3.5" /> 重置密码</button>
                </div> : <span className="text-slate-400">只读</span>}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <div className="space-y-2 p-3 lg:hidden">{userPage.rows.map((user) => <article key={user.id} className="border border-slate-200 p-3 dark:border-[#2e3a4a]">
            <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="break-words text-sm font-medium">{user.real_name}</p><p className="mt-0.5 break-words font-mono text-xs text-slate-500 dark:text-slate-400">{user.username}</p></div><span className="shrink-0 border border-slate-200 px-1.5 py-0.5 text-xs dark:border-[#2e3a4a]">{user.role_name || user.role || '未分配'}</span></div>
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">可见范围：{user.company_ids.includes('all') ? '全部客户账套' : `${user.company_ids.length} 个账套`}</p>
            {isAdmin ? <div className="mt-3 grid gap-2 sm:grid-cols-3"><select value={user.role_id || ''} onChange={(event) => updateUserRole(user, event.target.value)} className="h-8 min-w-0 border border-slate-300 bg-white px-2 text-xs dark:border-[#2e3a4a] dark:bg-[#0e131a]" title={`为${user.real_name}分配角色`}><option value="">选择角色</option>{roles.map((role) => <option key={role.role.id} value={role.role.id}>{role.role.name}</option>)}</select>{scope === 'agency' && <button type="button" onClick={() => openCompanyScopeEditor(user)} className="inline-flex h-8 items-center justify-center gap-1 border border-slate-300 px-2 text-xs dark:border-[#2e3a4a]"><KeyRound className="h-3.5 w-3.5" />账套范围</button>}<button type="button" onClick={() => { setResetTarget(user); setResetPassword('') }} className="inline-flex h-8 items-center justify-center gap-1 border border-slate-300 px-2 text-xs dark:border-[#2e3a4a]"><KeyRound className="h-3.5 w-3.5" />重置密码</button></div> : <p className="mt-3 text-xs text-slate-400">只读</p>}
          </article>)}</div>
          {!users.length && <div className="px-3 py-10 text-center text-sm text-slate-500 dark:text-slate-400">当前没有机构成员记录。</div>}
          <OperationalPagination page={userPage} onPageChange={setUserPageNumber} onPageSizeChange={(size) => { setUserPageSize(size); setUserPageNumber(1) }} />
        </section>
      )}

      {isEditorOpen && <RoleEditor isEditing={Boolean(selectedRole)} name={roleName} code={roleCode} description={roleDescription} permissions={permissionDraft} onName={setRoleName} onCode={setRoleCode} onDescription={setRoleDescription} onToggle={togglePermission} onCancel={closeEditor} onSave={saveRole} />}
      {scopeUser && <UserCompanyScopeEditor user={scopeUser} companies={scopeCompanies} companyIds={scopeCompanyIds} onToggle={toggleCompanyScope} onToggleAll={toggleAllCompanyScopes} onCancel={closeCompanyScopeEditor} onSave={saveCompanyScope} />}
      {memberDraft && <MemberEditor draft={memberDraft} roles={roles} companies={scopeCompanies} saving={savingMember} onChange={setMemberDraft} onToggleCompany={toggleMemberCompany} onCancel={() => setMemberDraft(null)} onSave={saveMember} />}
      {resetTarget && <PasswordResetDialog user={resetTarget} password={resetPassword} saving={savingMember} onPassword={setResetPassword} onCancel={() => { setResetTarget(null); setResetPassword('') }} onSave={saveResetPassword} />}
      {pendingRoleDeletion && <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4" role="dialog" aria-modal="true" aria-label="确认删除角色权限"><section className="w-full max-w-md border border-slate-300 bg-white shadow-xl dark:border-[#2e3a4a] dark:bg-[#18202a]">
        <div className="border-b border-slate-200 px-4 py-3 dark:border-[#2e3a4a]"><h2 className="text-sm font-semibold">确认删除角色权限</h2><p className="mt-1 text-xs text-slate-600 dark:text-slate-300">确认删除“{pendingRoleDeletion.role.name}”吗？删除角色后，已分配成员需要重新授权。</p></div>
        <div className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">该操作仅变更本机机构权限配置，不会修改客户账套数据或向外部系统发送请求。</div>
        <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#2e3a4a]"><button type="button" onClick={() => setPendingRoleDeletion(null)} className="h-8 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#2e3a4a] dark:text-slate-200 dark:hover:bg-[#1a232e]">取消</button>
          <button type="button" onClick={() => void confirmRoleDeletion()} className="h-8 rounded-md bg-rose-700 px-3 text-xs font-medium text-white hover:bg-rose-800 dark:bg-rose-800 dark:hover:bg-rose-700">删除角色</button>
        </div>
      </section></div>}
    </div>
  )
}

function RoleRow({ role, expanded, canEdit, canDelete, onToggle, onEdit, onDelete }: { role: RoleWithPermissions; expanded: boolean; canEdit: boolean; canDelete: boolean; onToggle: () => void; onEdit: () => void; onDelete: () => void }) {
  return <>
    <tr className="border-t border-slate-100 hover:bg-slate-50 dark:border-[#26303d] dark:hover:bg-[#1a232e]">
      <td className="px-3 py-2.5"><button type="button" onClick={onToggle} className="inline-flex h-5 w-5 items-center justify-center text-slate-500 hover:text-[#145369] dark:text-slate-400 dark:hover:text-[#67c6df]" title={expanded ? '收起权限矩阵' : '展开权限矩阵'}><ChevronRight className={`h-4 w-4 transition-transform ${expanded ? 'rotate-90' : ''}`} /></button></td>
      <td className="px-3 py-2.5"><div className="flex items-center gap-2"><Shield className="h-3.5 w-3.5 text-[#145369] dark:text-[#67c6df]" /><div><p className="font-medium">{role.role.name}</p><p className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">{role.role.code}</p></div></div></td>
      <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">{role.role.description || '未填写角色说明。'}</td>
      <td className="px-3 py-2.5 tabular-nums">{getPermissionCount(role)} 项</td>
      <td className="px-3 py-2.5">{role.role.is_system === 1 ? <span className="border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-amber-800 dark:border-amber-800 dark:bg-[#1e2936] dark:text-amber-300">系统角色</span> :
        <span className="border border-slate-200 px-1.5 py-0.5 text-slate-600 dark:border-[#2e3a4a] dark:text-slate-300">自定义</span>}</td>
      <td className="px-3 py-2.5 text-right">{canEdit && role.role.is_system !== 1 && <button type="button" onClick={onEdit} className="mr-2 inline-flex h-7 items-center gap-1 border border-slate-300 px-2 text-xs text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#2e3a4a] dark:text-slate-200"><Edit2 className="h-3.5 w-3.5" /> 编辑</button>}
        {canDelete && role.role.is_system !== 1 && <button type="button" onClick={onDelete} className="inline-flex h-7 items-center gap-1 border border-rose-200 px-2 text-xs text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/30"><Trash2 className="h-3.5 w-3.5" /> 删除</button>}</td>
    </tr>
    {expanded && <tr className="border-t border-slate-100 bg-slate-50 dark:border-[#26303d] dark:bg-[#18202a]"><td colSpan={6} className="p-3"><div className="mb-2 flex items-center gap-2"><KeyRound className="h-3.5 w-3.5 text-[#145369] dark:text-[#67c6df]" /><h3 className="text-xs font-semibold">权限矩阵</h3><span className="text-xs text-slate-500 dark:text-slate-400">当前角色可执行的业务动作</span></div><PermissionMatrix permissions={createPermissionDraft(role.permissions)} readOnly /></td></tr>}
  </>
}

function PermissionMatrix({ permissions, onToggle, readOnly }: { permissions: Record<string, Set<string>>; onToggle?: (resource: string, action: string) => void; readOnly: boolean }) {
  return (
    <div className="overflow-x-auto border border-slate-200 dark:border-[#2e3a4a]">
      <table className="min-w-[680px] w-full text-xs">
        <thead className="bg-white text-slate-500 dark:bg-[#18202a] dark:text-slate-400">
          <tr>
            <th className="w-36 px-2 py-2 text-left font-medium">业务模块</th>
            {ACTIONS.map((action) => <th key={action.key} className="px-2 py-2 text-center font-medium">{action.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {RESOURCES.map((resource) => (
            <tr key={resource.key} className="border-t border-slate-100 dark:border-[#26303d]">
              <td className="px-2 py-2 font-medium text-slate-700 dark:text-slate-200">{resource.label}</td>
              {ACTIONS.map((action) => {
                const checked = permissions[resource.key]?.has(action.key) ?? false
                return (
                  <td key={action.key} className="px-2 py-2 text-center">
                    {readOnly ? (
                      <span className={`inline-flex h-4 w-4 items-center justify-center border ${checked ? 'border-green-500 bg-green-500 text-white' : 'border-slate-300 dark:border-[#2e3a4a]'}`}>
                        {checked && <Check className="h-3 w-3" />}
                      </span>
                    ) : (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => onToggle?.(resource.key, action.key)}
                        title={`${resource.label} - ${action.label}`}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-[#145369] focus:ring-[#145369] dark:border-[#2e3a4a]"
                      />
                    )}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function RoleEditor({ isEditing, name, code, description, permissions, onName, onCode, onDescription, onToggle, onCancel, onSave }: { isEditing: boolean; name: string; code: string; description: string; permissions: Record<string, Set<string>>; onName: (value: string) => void; onCode: (value: string) => void; onDescription: (value: string) => void; onToggle: (resource: string, action: string) => void; onCancel: () => void; onSave: () => void }) {
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" role="dialog" aria-modal="true" aria-label={isEditing ? '编辑角色权限' : '新增角色'}><section className="max-h-[calc(100vh-2rem)] w-full max-w-5xl overflow-auto border border-slate-300 bg-white shadow-xl dark:border-[#2e3a4a] dark:bg-[#18202a]"><div className="flex h-11 items-center justify-between border-b border-slate-200 px-4 dark:border-[#2e3a4a]"><div><h2 className="text-sm font-semibold">{isEditing ? '编辑角色权限' : '新增机构角色'}</h2><p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">权限变更应经过机构内部审批；涉及申报、删除和账期操作须保留审计记录。</p></div><button type="button" onClick={onCancel} className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white" title="关闭"><X className="h-4 w-4" /></button></div><div className="space-y-3 p-4"><div className="grid gap-3 md:grid-cols-[1fr_1fr_2fr]"><label className="grid gap-1 text-xs text-slate-600 dark:text-slate-300">角色名称 *<input value={name} onChange={(event) => onName(event.target.value)} className="h-8 border border-slate-300 bg-white px-2 text-sm text-slate-900 dark:border-[#2e3a4a] dark:bg-[#0e131a] dark:text-white" placeholder="例如：税务复核员" /></label><label className="grid gap-1 text-xs text-slate-600 dark:text-slate-300">角色编码 *<input value={code} onChange={(event) => onCode(event.target.value)} className="h-8 border border-slate-300 bg-white px-2 font-mono text-sm text-slate-900 dark:border-[#2e3a4a] dark:bg-[#0e131a] dark:text-white" placeholder="tax_reviewer" /></label><label className="grid gap-1 text-xs text-slate-600 dark:text-slate-300">职责说明<input value={description} onChange={(event) => onDescription(event.target.value)} className="h-8 border border-slate-300 bg-white px-2 text-sm text-slate-900 dark:border-[#2e3a4a] dark:bg-[#0e131a] dark:text-white" placeholder="描述可操作的客户、模块和职责边界" /></label></div><div><div className="mb-2 flex items-center gap-2"><KeyRound className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" /><h3 className="text-sm font-semibold">权限矩阵</h3><span className="text-xs text-slate-500 dark:text-slate-400">至少配置查看权限后再分配给成员。</span></div><PermissionMatrix permissions={permissions} onToggle={onToggle} readOnly={false} /></div></div><div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#2e3a4a]"><button type="button" onClick={onCancel} className="h-8 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#2e3a4a] dark:text-slate-200 dark:hover:bg-[#1a232e]">取消</button><button type="button" onClick={onSave} className="h-8 bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894]">保存角色</button></div></section></div>
}

function UserCompanyScopeEditor({ user, companies, companyIds, onToggle, onToggleAll, onCancel, onSave }: { user: UserWithRole; companies: ScopeCompany[]; companyIds: Set<string>; onToggle: (companyId: string) => void; onToggleAll: () => void; onCancel: () => void; onSave: () => void }) {
  const allSelected = companies.length > 0 && companies.every((company) => companyIds.has(company.id))
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" role="dialog" aria-modal="true" aria-label="设置账套范围"><section className="w-full max-w-2xl border border-slate-300 bg-white shadow-xl dark:border-[#2e3a4a] dark:bg-[#18202a]"><div className="flex h-11 items-center justify-between border-b border-slate-200 px-4 dark:border-[#2e3a4a]"><div><h2 className="text-sm font-semibold">设置账套范围</h2><p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{user.real_name} 仅能访问下列已授权客户账套；角色权限仍决定可执行的动作。</p></div><button type="button" onClick={onCancel} className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white" title="关闭"><X className="h-4 w-4" /></button></div><div className="p-4"><div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-2 text-xs dark:border-[#2e3a4a]"><label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200"><input type="checkbox" checked={allSelected} onChange={onToggleAll} className="h-3.5 w-3.5 rounded border-slate-300 text-[#145369] focus:ring-[#145369] dark:border-[#2e3a4a]" />全部当前启用账套</label><span className="text-slate-500 dark:text-slate-400">已选择 {companyIds.size} / {companies.length}</span></div><div className="max-h-72 divide-y divide-slate-100 overflow-y-auto border border-slate-200 dark:divide-[#26303d] dark:border-[#2e3a4a]">{companies.map((company) => <label key={company.id} className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-[#1a232e]"><input type="checkbox" checked={companyIds.has(company.id)} onChange={() => onToggle(company.id)} className="h-3.5 w-3.5 rounded border-slate-300 text-[#145369] focus:ring-[#145369] dark:border-[#2e3a4a]" /><span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium text-slate-900 dark:text-white">{company.name}</span><span className="block truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">{company.code} · {company.tax_id || '未维护税号'}</span></span><span className="text-[11px] text-slate-500 dark:text-slate-400">{company.tax_type || '未设置'}</span></label>)}{companies.length === 0 && <p className="px-3 py-8 text-center text-sm text-slate-500 dark:text-slate-400">当前没有可授权的启用账套，请先在首页完成企业建档。</p>}</div></div><div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#2e3a4a]"><button type="button" onClick={onCancel} className="h-8 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#2e3a4a] dark:text-slate-200 dark:hover:bg-[#1a232e]">取消</button><button type="button" onClick={onSave} className="h-8 bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894]">保存范围</button></div></section></div>
}

function MemberEditor({ draft, roles, companies, saving, onChange, onToggleCompany, onCancel, onSave }: { draft: MemberDraft; roles: RoleWithPermissions[]; companies: ScopeCompany[]; saving: boolean; onChange: (draft: MemberDraft) => void; onToggleCompany: (companyId: string) => void; onCancel: () => void; onSave: () => void }) {
  const inputClassName = 'h-8 border border-slate-300 bg-white px-2 text-sm text-slate-900 dark:border-[#2e3a4a] dark:bg-[#0e131a] dark:text-white'
  const [showPassword, setShowPassword] = useState(false)
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false)
  const allSelected = companies.length > 0 && companies.every((company) => draft.companyIds.has(company.id))
  const toggleAll = () => onChange({
    ...draft,
    companyIds: allSelected ? new Set() : new Set(companies.map((company) => company.id)),
  })

  return <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="新增成员">
    <section className="max-h-[calc(100vh-2rem)] w-full max-w-3xl overflow-auto border border-slate-300 bg-white shadow-xl dark:border-[#2e3a4a] dark:bg-[#18202a]">
      <div className="flex min-h-12 items-center justify-between gap-3 border-b border-slate-200 px-4 py-2 dark:border-[#2e3a4a]">
        <div><h2 className="text-sm font-semibold">新增成员</h2><p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">创建本机登录账号，并同时设置角色和允许访问的客户账套。</p></div>
        <button type="button" onClick={onCancel} className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white" title="关闭"><X className="h-4 w-4" /></button>
      </div>
      <div className="space-y-4 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-xs text-slate-600 dark:text-slate-300">成员姓名 *<input value={draft.realName} onChange={(event) => onChange({ ...draft, realName: event.target.value })} className={inputClassName} autoComplete="name" placeholder="例如：王会计" /></label>
          <label className="grid gap-1 text-xs text-slate-600 dark:text-slate-300">登录账号 *<input value={draft.username} onChange={(event) => onChange({ ...draft, username: event.target.value })} className={inputClassName} autoComplete="username" placeholder="2-64 位账号" /></label>
          <div className="grid gap-1 text-xs text-slate-600 dark:text-slate-300">
            <label htmlFor="member-initial-password">初始密码 *</label>
            <div className="relative">
              <input id="member-initial-password" type={showPassword ? 'text' : 'password'} value={draft.password} onChange={(event) => onChange({ ...draft, password: event.target.value })} className={`${inputClassName} w-full pr-9`} autoComplete="new-password" placeholder="至少 6 位" />
              <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? '隐藏初始密码' : '显示初始密码'} aria-pressed={showPassword} title={showPassword ? '隐藏初始密码' : '显示初始密码'} className="absolute right-0 top-0 flex h-8 w-8 items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white">{showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
            </div>
          </div>
          <div className="grid gap-1 text-xs text-slate-600 dark:text-slate-300">
            <label htmlFor="member-confirm-password">确认密码 *</label>
            <div className="relative">
              <input id="member-confirm-password" type={showPasswordConfirm ? 'text' : 'password'} value={draft.passwordConfirm} onChange={(event) => onChange({ ...draft, passwordConfirm: event.target.value })} className={`${inputClassName} w-full pr-9`} autoComplete="new-password" placeholder="再次输入初始密码" />
              <button type="button" onClick={() => setShowPasswordConfirm((visible) => !visible)} aria-label={showPasswordConfirm ? '隐藏确认密码' : '显示确认密码'} aria-pressed={showPasswordConfirm} title={showPasswordConfirm ? '隐藏确认密码' : '显示确认密码'} className="absolute right-0 top-0 flex h-8 w-8 items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white">{showPasswordConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
            </div>
          </div>
          <label className="grid gap-1 text-xs text-slate-600 dark:text-slate-300 sm:col-span-2">机构角色 *<select value={draft.roleId} onChange={(event) => onChange({ ...draft, roleId: event.target.value })} className={inputClassName}><option value="">选择角色</option>{roles.map((item) => <option key={item.role.id} value={item.role.id}>{item.role.name} · {item.role.code}</option>)}</select></label>
        </div>
        <p className="border-l-2 border-amber-400 pl-2 text-xs leading-5 text-slate-500 dark:text-slate-400">密码至少 6 位，可自由使用大小写字母、数字和符号。创建后不会再次显示明文密码。</p>
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-semibold">可访问账套 *</h3><label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300"><input type="checkbox" checked={allSelected} onChange={toggleAll} className="h-3.5 w-3.5 rounded border-slate-300 text-[#145369] focus:ring-[#145369] dark:border-[#2e3a4a]" />全部当前启用账套</label></div>
          <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto border border-slate-200 dark:divide-[#26303d] dark:border-[#2e3a4a]">{companies.map((company) => <label key={company.id} className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-[#1a232e]"><input type="checkbox" checked={draft.companyIds.has(company.id)} onChange={() => onToggleCompany(company.id)} className="h-3.5 w-3.5 rounded border-slate-300 text-[#145369] focus:ring-[#145369] dark:border-[#2e3a4a]" /><span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium">{company.name}</span><span className="block truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">{company.code} · {company.tax_id || '未维护税号'}</span></span><span className="text-[11px] text-slate-500 dark:text-slate-400">{company.tax_type || '未设置'}</span></label>)}</div>
          <p className="mt-1 text-right text-[11px] text-slate-500 dark:text-slate-400">已选择 {draft.companyIds.size} / {companies.length}</p>
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#2e3a4a]"><button type="button" onClick={onCancel} disabled={saving} className="h-8 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2e3a4a] dark:text-slate-200 dark:hover:bg-[#1a232e]">取消</button><button type="button" onClick={onSave} disabled={saving} className="h-8 bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:cursor-wait disabled:opacity-60 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]">{saving ? '正在创建...' : '创建成员'}</button></div>
    </section>
  </div>
}

function PasswordResetDialog({ user, password, saving, onPassword, onCancel, onSave }: { user: UserWithRole; password: string; saving: boolean; onPassword: (password: string) => void; onCancel: () => void; onSave: () => void }) {
  const [showPassword, setShowPassword] = useState(false)

  return <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="重置密码">
    <section className="w-full max-w-md border border-slate-300 bg-white shadow-xl dark:border-[#2e3a4a] dark:bg-[#18202a]">
      <div className="flex min-h-12 items-center justify-between gap-3 border-b border-slate-200 px-4 py-2 dark:border-[#2e3a4a]"><div><h2 className="text-sm font-semibold">重置密码</h2><p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{user.real_name} · {user.username}</p></div><button type="button" onClick={onCancel} className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white" title="关闭"><X className="h-4 w-4" /></button></div>
      <div className="space-y-2 p-4">
        <div className="grid gap-1 text-xs text-slate-600 dark:text-slate-300">
          <label htmlFor="member-reset-password">新密码 *</label>
          <div className="relative">
            <input id="member-reset-password" type={showPassword ? 'text' : 'password'} value={password} onChange={(event) => onPassword(event.target.value)} autoComplete="new-password" className="h-8 w-full border border-slate-300 bg-white px-2 pr-9 text-sm text-slate-900 dark:border-[#2e3a4a] dark:bg-[#0e131a] dark:text-white" placeholder="至少 6 位" />
            <button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? '隐藏新密码' : '显示新密码'} aria-pressed={showPassword} title={showPassword ? '隐藏新密码' : '显示新密码'} className="absolute right-0 top-0 flex h-8 w-8 items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white">{showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
          </div>
        </div>
        <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">密码至少 6 位，可自由使用大小写字母、数字和符号；保存后原密码立即失效。</p>
      </div>
      <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#2e3a4a]"><button type="button" onClick={onCancel} disabled={saving} className="h-8 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#2e3a4a] dark:text-slate-200 dark:hover:bg-[#1a232e]">取消</button><button type="button" onClick={onSave} disabled={saving} className="h-8 bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:cursor-wait disabled:opacity-60 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]">{saving ? '正在保存...' : '确认重置'}</button></div>
    </section>
  </div>
}
