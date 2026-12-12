import { create } from 'zustand'
import { invoke } from '../lib/tauri'
import { completeCompanyProfileInput, validateCompanyProfileReceipt } from '../lib/companyProfileWorkflow.js'
import {
  loadWorkspaceSelection,
  saveSelectedCompanyId,
} from '../lib/workspaceSelection.js'

export interface Company {
  id: string
  code: string
  name: string
  tax_id: string | null
  contact: string | null
  phone: string | null
  email: string | null
  address: string | null
  bank_name: string | null
  bank_account: string | null
  tax_type: string | null
  industry: string | null
  accounting_system: string | null
  province: string | null
  city: string | null
  district: string | null
  enterprise_type: string | null
  service_start: string | null
  service_end: string | null
  enable_year: number | null
  enable_month: number | null
  is_active: number
  is_deleted: number
  deleted_at: string | null
  created_at: string
  updated_at: string
}

export type CompanyUpdateInput = Pick<Company, 'code' | 'name'> & Partial<Pick<Company, 'tax_id' | 'tax_type' | 'industry' | 'accounting_system' | 'province' | 'city' | 'district' | 'enterprise_type' | 'service_start' | 'service_end' | 'enable_year' | 'enable_month' | 'contact' | 'phone' | 'email' | 'address'>> & { expected_company?: Company }

interface CompanyState {
  companies: Company[]
  selectedCompanyId: string | null
  isLoading: boolean
  error: string | null

  fetchCompanies: () => Promise<void>
  getCompanyById: (id: string) => Company | undefined
  createCompany: (input: {
    code: string
    name: string
    tax_id?: string
    tax_type?: string
    industry?: string
    accounting_system?: string
    province?: string
    city?: string
    district?: string
    enterprise_type?: string
    service_start?: string
    service_end?: string
    enable_year?: number
    enable_month?: number
  }) => Promise<Company>
  updateCompany: (id: string, input: CompanyUpdateInput) => Promise<Company>
  deleteCompany: (id: string) => Promise<void>
  deactivateCompany: (id: string) => Promise<Company>
  activateCompany: (id: string) => Promise<Company>
  restoreCompany: (id: string) => Promise<Company>
  permanentDeleteCompany: (id: string) => Promise<void>
  getDeletedCompanies: () => Promise<Company[]>
  cleanupExpiredCompanies: () => Promise<number>
  selectCompany: (companyId: string | null) => void
}

export const useCompanyStore = create<CompanyState>((set, get) => ({
  companies: [],
  selectedCompanyId: loadWorkspaceSelection().companyId,
  isLoading: false,
  error: null,

  fetchCompanies: async () => {
    set({ isLoading: true, error: null })
    try {
      const result = await invoke<Company[]>('get_companies')
      const selectedCompanyId = get().selectedCompanyId
      const validSelectedCompanyId = result.some((company) => company.id === selectedCompanyId)
        ? selectedCompanyId
        : null
      if (validSelectedCompanyId !== selectedCompanyId) {
        saveSelectedCompanyId(validSelectedCompanyId)
      }
      set({ companies: result, selectedCompanyId: validSelectedCompanyId, isLoading: false })
    } catch (error) {
      set({ error: String(error), isLoading: false })
    }
  },

  getCompanyById: (id) => {
    return get().companies.find((c) => c.id === id)
  },

  createCompany: async (input) => {
    set({ isLoading: true, error: null })
    try {
      const result = await invoke<Company>('create_company', { input })
      // Re-fetch from backend to ensure consistency
      const allCompanies = await invoke<Company[]>('get_companies')
      set({
        companies: allCompanies,
        selectedCompanyId: result.id,
        isLoading: false,
      })
      saveSelectedCompanyId(result.id)
      return result
    } catch (error) {
      set({ error: String(error), isLoading: false })
      throw error
    }
  },

  updateCompany: async (id, input) => {
    set({ isLoading: true, error: null })
    try {
      const original = input.expected_company || get().companies.find(row => row.id === id)
      if (!original || original.id !== id) throw new Error('未读取当前企业资料原定义，请刷新后重试')
      const request = completeCompanyProfileInput(original, input)
      const result = await invoke<Company>('update_company', { id, input: request })
      validateCompanyProfileReceipt(original, request, result)
      set((state) => ({
        companies: state.companies.map((c) => (c.id === id ? result : c)),
        isLoading: false,
      }))
      return result
    } catch (error) {
      set({ error: String(error), isLoading: false })
      throw error
    }
  },

  deleteCompany: async (id) => {
    try {
      await invoke('delete_company', { id })
      const allCompanies = await invoke<Company[]>('get_companies')
      set((state) => ({
        companies: allCompanies,
        selectedCompanyId:
          state.selectedCompanyId === id ? null : state.selectedCompanyId,
      }))
      if (get().selectedCompanyId === null) saveSelectedCompanyId(null)
    } catch (error) {
      set({ error: String(error) })
      throw error
    }
  },

  deactivateCompany: async (id) => {
    try {
      const updated = await invoke<Company>('deactivate_company', { id })
      set((state) => ({
        companies: state.companies.map((c) => (c.id === id ? updated : c)),
      }))
      return updated
    } catch (error) {
      set({ error: String(error) })
      throw error
    }
  },

  activateCompany: async (id) => {
    try {
      const updated = await invoke<Company>('activate_company', { id })
      set((state) => ({
        companies: state.companies.map((c) => (c.id === id ? updated : c)),
      }))
      return updated
    } catch (error) {
      set({ error: String(error) })
      throw error
    }
  },

  restoreCompany: async (id) => {
    try {
      const updated = await invoke<Company>('restore_company', { id })
      const allCompanies = await invoke<Company[]>('get_companies')
      set({ companies: allCompanies })
      return updated
    } catch (error) {
      set({ error: String(error) })
      throw error
    }
  },

  permanentDeleteCompany: async (id) => {
    try {
      await invoke('permanent_delete_company', { id })
    } catch (error) {
      set({ error: String(error) })
      throw error
    }
  },

  getDeletedCompanies: async () => {
    try {
      return await invoke<Company[]>('get_deleted_companies')
    } catch (error) {
      set({ error: String(error) })
      return []
    }
  },

  cleanupExpiredCompanies: async () => {
    try {
      return await invoke<number>('cleanup_expired_companies')
    } catch (error) {
      set({ error: String(error) })
      return 0
    }
  },

  selectCompany: (companyId) => {
    saveSelectedCompanyId(companyId)
    set({ selectedCompanyId: companyId })
  },
}))
