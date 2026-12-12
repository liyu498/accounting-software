import { create } from 'zustand'
import { invoke } from '../lib/tauri'
import type { AccountCode } from './accountStore'

export interface AuxiliaryCategory {
  id: string
  company_id: string
  name: string
  code: string
  is_system: number
  sort_order: number
}

export interface AuxiliaryItem {
  id: string
  category_id: string
  company_id: string
  code: string
  name: string
  is_enabled: number
  remarks: string | null
}

export interface AccountAuxiliaryLink {
  id: string
  account_code: string
  company_id: string
  auxiliary_category_id: string
  is_required: number
}

export interface VoucherEntryAuxiliary {
  id: string
  entry_id: string
  auxiliary_category_id: string
  auxiliary_item_id: string
}

export interface AuxiliaryLedgerRow {
  row_kind: 'opening' | 'entry' | 'period_total' | 'year_total'
  date: string
  voucher_id: string | null
  entry_id: string | null
  voucher_number: string
  account_code: string
  account_name: string
  summary: string
  direction: string
  amount: number
  debit: number
  credit: number
  balance_direction: string
  balance: number | null
}

export interface AuxiliaryBalanceRow {
  auxiliary_item_id: string
  auxiliary_item_name: string
  auxiliary_item_code: string
  account_code: string
  account_name: string
  beginning_debit: number | null
  beginning_credit: number | null
  period_debit: number
  period_credit: number
  cumulative_debit: number
  cumulative_credit: number
  ending_debit: number | null
  ending_credit: number | null
}

export interface AuxiliaryOpeningIssue { account_code: string; account_name: string; category_id: string; category_name: string; ledger_opening: number; allocated_opening: number }
export interface AuxiliaryReport<T> { rows: T[]; opening_issues: AuxiliaryOpeningIssue[]; opening_period_id: string }
export interface AuxiliaryOpening { item_id: string; item_code: string; item_name: string; account_code: string; account_name: string; category_id: string; opening_debit: number; opening_credit: number }

export interface AccountAuxiliarySetup {
  account_code: string
  account_name: string
  categories: { link_id: string; category_id: string; category_name: string; category_code: string; is_required: number }[]
}

interface AuxiliaryState {
  categories: AuxiliaryCategory[]
  items: AuxiliaryItem[]
  isLoading: boolean
  error: string | null
  categoryReadCompanyId: string | null
  categoryReadError: string | null
  itemReadCompanyId: string | null
  itemReadError: string | null

  // Categories
  fetchCategories: (companyId: string) => Promise<void>
  createCategory: (input: { company_id: string; name: string; code: string; sort_order?: number }) => Promise<AuxiliaryCategory>
  updateCategory: (id: string, input: { company_id: string; name: string; code: string; sort_order?: number }) => Promise<AuxiliaryCategory>
  deleteCategory: (id: string, companyId: string) => Promise<void>

  // Items
  fetchItems: (categoryId: string, companyId: string) => Promise<void>
  fetchAllItems: (companyId: string) => Promise<void>
  createItem: (input: { category_id: string; company_id: string; code: string; name: string; remarks?: string }) => Promise<AuxiliaryItem>
  updateItem: (id: string, input: { category_id: string; company_id: string; code: string; name: string; remarks?: string }) => Promise<AuxiliaryItem>
  deleteItem: (id: string, companyId: string) => Promise<void>
  toggleItem: (id: string, companyId: string) => Promise<void>

  // Links
  fetchAccountLinks: (accountCode: string, companyId: string) => Promise<AccountAuxiliaryLink[]>
  linkAccount: (input: { account_code: string; company_id: string; auxiliary_category_id: string; is_required?: number; expected_account: AccountCode; expected_link: AccountAuxiliaryLink | null }) => Promise<void>
  unlinkAccount: (id: string, companyId: string, expectedLink: AccountAuxiliaryLink) => Promise<void>

  // Entry auxiliaries
  fetchEntryAuxiliaries: (entryId: string) => Promise<VoucherEntryAuxiliary[]>

  // Ledger
  fetchAuxiliaryLedger: (params: { auxiliary_item_id: string; company_id: string; period_id?: string; start_date?: string; end_date?: string; account_code?: string }) => Promise<AuxiliaryReport<AuxiliaryLedgerRow>>
  fetchAuxiliaryBalance: (auxiliaryCategoryId: string, periodId: string, companyId: string) => Promise<AuxiliaryReport<AuxiliaryBalanceRow>>
  fetchAccountSetup: (accountCode: string, companyId: string) => Promise<AccountAuxiliarySetup | null>
}

let categoryReadSequence=0,itemReadSequence=0
function ownedRows<T extends {id:string;company_id:string;code:string;name:string}>(rows:T[],companyId:string){if(!Array.isArray(rows)||rows.some(row=>!row||row.company_id!==companyId||!row.id||!row.code||!row.name)||new Set(rows.map(row=>row.id)).size!==rows.length)throw new Error('辅助资料无效、重复或不属于当前账套');return rows}
export const useAuxiliaryStore = create<AuxiliaryState>((set, get) => ({
  categories: [],
  items: [],
  isLoading: false,
  error: null,
  categoryReadCompanyId:null,categoryReadError:null,itemReadCompanyId:null,itemReadError:null,

  fetchCategories: async (companyId) => {
    const request=++categoryReadSequence
    set({ categories:[],isLoading: true, error: null,categoryReadCompanyId:companyId,categoryReadError:null })
    try {
      const result = ownedRows(await invoke<AuxiliaryCategory[]>('get_auxiliary_categories', { companyId }),companyId)
      if(result.some(row=>![0,1].includes(row.is_system)||!Number.isSafeInteger(row.sort_order)))throw new Error('辅助类别字段无效')
      if(request===categoryReadSequence)set({ categories: result, isLoading: false })
    } catch (error) {
      if(request===categoryReadSequence)set({ categories:[],error: String(error),categoryReadError:String(error),isLoading: false })
    }
  },

  createCategory: async (input) => {
    const request=categoryReadSequence
    set({ isLoading: true, error: null })
    try {
      const result = await invoke<AuxiliaryCategory>('create_auxiliary_category', { input })
      if(request===categoryReadSequence&&get().categoryReadCompanyId===input.company_id)set((s) => ({ categories: [...s.categories, result], isLoading: false }))
      return result
    } catch (error) {
      if(request===categoryReadSequence&&get().categoryReadCompanyId===input.company_id)set({ error: String(error), isLoading: false })
      throw error
    }
  },

  updateCategory: async (id, input) => {
    const request=categoryReadSequence
    set({ isLoading: true, error: null })
    try {
      const original=get().categories.find(row=>row.id===id&&row.company_id===input.company_id)
      if(!original)throw new Error('未读取辅助类别原定义，请刷新')
      const result = await invoke<AuxiliaryCategory>('update_auxiliary_category', { id, input:{...input,expected_category:original} })
      if(request===categoryReadSequence&&get().categoryReadCompanyId===input.company_id)set((s) => ({
        categories: s.categories.map((c) => (c.id === id ? result : c)),
        isLoading: false,
      }))
      return result
    } catch (error) {
      if(request===categoryReadSequence&&get().categoryReadCompanyId===input.company_id)set({ error: String(error), isLoading: false })
      throw error
    }
  },

  deleteCategory: async (id, companyId) => {
    const request=categoryReadSequence
    try {
      const original=get().categories.find(row=>row.id===id&&row.company_id===companyId)
      if(!original)throw new Error('未读取辅助类别原定义，请刷新')
      await invoke('delete_auxiliary_category', { id, companyId,expectedCategory:original })
      if(request===categoryReadSequence&&get().categoryReadCompanyId===companyId)set((s) => ({ categories: s.categories.filter((c) => c.id !== id) }))
    } catch (error) {
      if(request===categoryReadSequence&&get().categoryReadCompanyId===companyId)set({ error: String(error) })
      throw error
    }
  },

  fetchItems: async (categoryId, companyId) => {
    const request=++itemReadSequence
    set({ items:[],isLoading: true, error: null,itemReadCompanyId:companyId,itemReadError:null })
    try {
      const result = ownedRows(await invoke<AuxiliaryItem[]>('get_auxiliary_items', { categoryId, companyId }),companyId)
      if(result.some(row=>row.category_id!==categoryId||![0,1].includes(row.is_enabled)))throw new Error('辅助项目类别或状态无效')
      if(request===itemReadSequence)set({ items: result, isLoading: false })
    } catch (error) {
      if(request===itemReadSequence)set({ items:[],error: String(error),itemReadError:String(error),isLoading: false })
    }
  },

  fetchAllItems: async (companyId) => {
    const request=++itemReadSequence
    set({ items:[],isLoading: true, error: null,itemReadCompanyId:companyId,itemReadError:null })
    try {
      const result = ownedRows(await invoke<AuxiliaryItem[]>('get_all_auxiliary_items', { companyId }),companyId)
      if(result.some(row=>!row.category_id||![0,1].includes(row.is_enabled)))throw new Error('辅助项目类别或状态无效')
      if(request===itemReadSequence)set({ items: result, isLoading: false })
    } catch (error) {
      if(request===itemReadSequence)set({ items:[],error: String(error),itemReadError:String(error),isLoading: false })
    }
  },

  createItem: async (input) => {
    const request=itemReadSequence
    set({ isLoading: true, error: null })
    try {
      const result = await invoke<AuxiliaryItem>('create_auxiliary_item', { input })
      if(request===itemReadSequence&&get().itemReadCompanyId===input.company_id)set((s) => ({ items: [...s.items, result], isLoading: false }))
      return result
    } catch (error) {
      if(request===itemReadSequence&&get().itemReadCompanyId===input.company_id)set({ error: String(error), isLoading: false })
      throw error
    }
  },

  updateItem: async (id, input) => {
    const request=itemReadSequence
    set({ isLoading: true, error: null })
    try {
      const original = get().items.find(row => row.id === id && row.company_id === input.company_id)
      if (!original) throw new Error('未读取辅助项目原定义，请刷新后重试')
      const result = await invoke<AuxiliaryItem>('update_auxiliary_item', { id, input: { ...input, expected_item: original } })
      if(request===itemReadSequence&&get().itemReadCompanyId===input.company_id)set((s) => ({
        items: s.items.map((i) => (i.id === id ? result : i)),
        isLoading: false,
      }))
      return result
    } catch (error) {
      if(request===itemReadSequence&&get().itemReadCompanyId===input.company_id)set({ error: String(error), isLoading: false })
      throw error
    }
  },

  deleteItem: async (id, companyId) => {
    const request=itemReadSequence
    try {
      const original=get().items.find(row=>row.id===id&&row.company_id===companyId)
      if(!original)throw new Error('未读取辅助项目原定义，请刷新')
      await invoke('delete_auxiliary_item', { id, companyId,expectedItem:original })
      if(request===itemReadSequence&&get().itemReadCompanyId===companyId)set((s) => ({ items: s.items.filter((i) => i.id !== id) }))
    } catch (error) {
      if(request===itemReadSequence&&get().itemReadCompanyId===companyId)set({ error: String(error) })
      throw error
    }
  },

  toggleItem: async (id, companyId) => {
    const request=itemReadSequence
    try {
      const original = get().items.find(row => row.id === id && row.company_id === companyId)
      if (!original) throw new Error('未读取辅助项目原定义，请刷新后重试')
      const result = await invoke<AuxiliaryItem>('toggle_auxiliary_item', { id, companyId, expectedItem: original })
      if(request===itemReadSequence&&get().itemReadCompanyId===companyId)set((s) => ({
        items: s.items.map((i) =>
          i.id === id ? result : i,
        ),
      }))
    } catch (error) {
      if(request===itemReadSequence&&get().itemReadCompanyId===companyId)set({ error: String(error) })
      throw error
    }
  },

  fetchAccountLinks: async (accountCode, companyId) => {
    try {
      return await invoke<AccountAuxiliaryLink[]>('get_account_auxiliary_links', { accountCode, companyId })
    } catch (error) {
      set({ error: String(error) })
      return []
    }
  },

  linkAccount: async (input) => {
    try {
      await invoke('link_account_auxiliary', { input })
    } catch (error) {
      set({ error: String(error) })
      throw error
    }
  },

  unlinkAccount: async (id,companyId,expectedLink) => {
    try {
      await invoke('unlink_account_auxiliary', { id,companyId,expectedLink })
    } catch (error) {
      set({ error: String(error) })
      throw error
    }
  },

  fetchEntryAuxiliaries: async (entryId) => {
    try {
      return await invoke<VoucherEntryAuxiliary[]>('get_voucher_entry_auxiliaries', { entryId })
    } catch (error) {
      set({ error: String(error) })
      return []
    }
  },

  fetchAuxiliaryLedger: async (params) => {
    try {
      return await invoke<AuxiliaryReport<AuxiliaryLedgerRow>>('get_auxiliary_ledger', {
        auxiliaryItemId: params.auxiliary_item_id, companyId: params.company_id, periodId: params.period_id,
        startDate: params.start_date, endDate: params.end_date, accountCode: params.account_code,
      })
    } catch (error) {
      set({ error: String(error) })
      throw error
    }
  },

  fetchAuxiliaryBalance: async (auxiliaryCategoryId, periodId, companyId) => {
    try {
      return await invoke<AuxiliaryReport<AuxiliaryBalanceRow>>('get_auxiliary_balance', {
        auxiliaryCategoryId,
        periodId,
        companyId,
      })
    } catch (error) {
      set({ error: String(error) })
      throw error
    }
  },

  fetchAccountSetup: async (accountCode, companyId) => {
    try {
      return await invoke<AccountAuxiliarySetup | null>('get_account_auxiliary_setup', { accountCode, companyId })
    } catch (error) {
      set({ error: String(error) })
      return null
    }
  },
}))
