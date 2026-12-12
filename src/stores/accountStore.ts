import { create } from 'zustand'
import { invoke } from '../lib/tauri'
import { validateAccountSubjects } from '../lib/companyAccountMapping.js'

export interface AccountCode {
  code: string
  company_id: string
  name: string
  account_type: string
  normal_balance: string
  level: number
  parent_code: string | null
  is_detail: number
  is_enabled: number
  has_quantity: number
  default_unit: string | null
  has_auxiliary: number
}

interface AccountCodeState {
  accounts: AccountCode[]
  isLoading: boolean
  error: string | null
  readCompanyId: string | null
  readError: string | null

  fetchAccounts: (companyId: string) => Promise<void>
  fetchAccountsByType: (accountType: string, companyId: string) => Promise<AccountCode[]>
  fetchDetailAccounts: (companyId: string, parentCode?: string) => Promise<AccountCode[]>
  getAccountByCode: (code: string) => AccountCode | undefined
  getSubAccounts: (parentCode: string) => AccountCode[]
  searchAccounts: (keyword: string, companyId: string) => Promise<AccountCode[]>

  createAccount: (input: {
    code: string
    company_id: string
    name: string
    account_type: string
    normal_balance?: string
    level: number
    parent_code?: string
    is_detail?: number
    has_quantity?: number
    default_unit?: string
    has_auxiliary?: number
  }) => Promise<AccountCode>

  updateAccount: (
    code: string,
    companyId: string,
    input: {
      code: string
      company_id: string
      name: string
      account_type: string
      normal_balance?: string
      level: number
      parent_code?: string
      is_detail?: number
      has_quantity?: number
      default_unit?: string
      has_auxiliary?: number
      expected_account: AccountCode
    },
  ) => Promise<AccountCode>

  toggleAccount: (code: string, companyId: string, expectedAccount: AccountCode) => Promise<AccountCode>
  deleteAccount: (code: string, companyId: string, expectedAccount: AccountCode) => Promise<void>
}

let readSequence=0
export const useAccountStore = create<AccountCodeState>((set, get) => ({
  accounts: [],
  isLoading: false,
  error: null,
  readCompanyId: null,
  readError: null,

  fetchAccounts: async (companyId) => {
    const request=++readSequence
    set({ accounts:[], isLoading: true, error: null, readCompanyId:companyId,readError:null })
    try {
      const result = validateAccountSubjects(await invoke<AccountCode[]>('get_account_codes', { companyId }),companyId)
      if(request===readSequence)set({ accounts: result, isLoading: false })
    } catch (error) {
      if(request===readSequence)set({ accounts:[], error: String(error), readError:String(error), isLoading: false })
    }
  },

  fetchAccountsByType: async (accountType, companyId) => {
    try {
      return await invoke<AccountCode[]>('get_account_codes_by_type', {
        accountType,
        companyId,
      })
    } catch (error) {
      set({ error: String(error) })
      return []
    }
  },

  fetchDetailAccounts: async (companyId, parentCode) => {
    try {
      return await invoke<AccountCode[]>('get_detail_account_codes', {
        companyId,
        parentCode: parentCode || undefined,
      })
    } catch (error) {
      set({ error: String(error) })
      return []
    }
  },

  getAccountByCode: (code) => {
    return get().accounts.find((a) => a.code === code)
  },

  getSubAccounts: (parentCode) => {
    return get().accounts.filter((a) => a.parent_code === parentCode)
  },

  searchAccounts: async (keyword, companyId) => {
    try {
      return await invoke<AccountCode[]>('search_account_codes', { keyword, companyId })
    } catch (error) {
      set({ error: String(error) })
      return []
    }
  },

  createAccount: async (input) => {
    const request=readSequence
    try {
      const result = await invoke<AccountCode>('create_account_code', { input })
      if(request===readSequence&&get().readCompanyId===input.company_id)await get().fetchAccounts(input.company_id)
      return result
    } catch (error) {
      if(request===readSequence&&get().readCompanyId===input.company_id)set({ error: String(error) })
      throw error
    }
  },

  updateAccount: async (code, companyId, input) => {
    const request=readSequence
    try {
      const result = await invoke<AccountCode>('update_account_code', {
        code,
        companyId,
        input,
      })
      if(request===readSequence&&get().readCompanyId===companyId)await get().fetchAccounts(companyId)
      return result
    } catch (error) {
      if(request===readSequence&&get().readCompanyId===companyId)set({ error: String(error) })
      throw error
    }
  },

  toggleAccount: async (code, companyId, expectedAccount) => {
    const request=readSequence
    try {
      const result = await invoke<AccountCode>('toggle_account_code', { code, companyId, expectedAccount, isEnabled:expectedAccount.is_enabled===1?0:1 })
      if(request===readSequence&&get().readCompanyId===companyId)await get().fetchAccounts(companyId)
      return result
    } catch (error) {
      if(request===readSequence&&get().readCompanyId===companyId)set({ error: String(error) })
      throw error
    }
  },

  deleteAccount: async (code, companyId, expectedAccount) => {
    const request=readSequence
    try {
      await invoke('delete_account_code', { code, companyId, expectedAccount })
      if(request===readSequence&&get().readCompanyId===companyId)await get().fetchAccounts(companyId)
    } catch (error) {
      if(request===readSequence&&get().readCompanyId===companyId)set({ error: String(error) })
      throw error
    }
  },
}))
