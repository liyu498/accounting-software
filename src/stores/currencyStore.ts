import { create } from 'zustand'
import { invoke } from '../lib/tauri'
import { validateCurrencyCollection } from '../lib/browserPreviewCurrencies.js'

export interface Currency {
  id: string
  company_id: string
  code: string
  name: string
  exchange_rate: number
  is_base: number
}

export interface ExchangeAdjustmentItem {
  currency_code: string
  currency_name: string
  exchange_rate: number
  account_code: string
  account_name: string
  original_balance: number
  adjusted_balance: number
  difference: number
  direction: string
}

interface CurrencyState {
  currencies: Currency[]
  ownerCompanyId: string | null
  isLoading: boolean
  error: string | null

  fetchCurrencies: (companyId: string) => Promise<void>
  createCurrency: (input: {
    company_id: string
    code: string
    name: string
    exchange_rate: number
    is_base?: number
  }) => Promise<Currency>
  updateCurrency: (input: {
    id: string
    company_id: string
    code?: string
    name?: string
    exchange_rate?: number
    is_base?: number
    expected_currency: Currency
  }) => Promise<Currency>
  deleteCurrency: (id: string, companyId: string, expectedCurrency: Currency) => Promise<void>
  calculateExchangeAdjustment: (companyId: string, periodId: string) => Promise<ExchangeAdjustmentItem[]>
  getBaseCurrency: () => Currency | undefined
}

let readSequence = 0
export const useCurrencyStore = create<CurrencyState>((set, get) => ({
  currencies: [],
  ownerCompanyId: null,
  isLoading: false,
  error: null,

  fetchCurrencies: async (companyId) => {
    const sequence = ++readSequence
    set({ currencies: [], ownerCompanyId: companyId, isLoading: true, error: null })
    try {
      const data = await invoke<Currency[]>('get_currencies', { companyId })
      validateCurrencyCollection(data, companyId)
      if (sequence === readSequence) set({ currencies: data, isLoading: false })
    } catch (e) {
      if (sequence === readSequence) set({ currencies: [], error: String(e), isLoading: false })
    }
  },

  createCurrency: async (input) => {
    const sequence = readSequence
    const result = await invoke<Currency>('create_currency', { input })
    if (sequence === readSequence && get().ownerCompanyId === input.company_id) set((state) => ({ currencies: [...state.currencies, result] }))
    return result
  },

  updateCurrency: async (input) => {
    const sequence = readSequence
    const result = await invoke<Currency>('update_currency', { input })
    if (sequence === readSequence && get().ownerCompanyId === input.company_id) set((state) => ({
      currencies: state.currencies.map((c) => (c.id === result.id ? result : c)),
    }))
    return result
  },

  deleteCurrency: async (id, companyId, expectedCurrency) => {
    const sequence = readSequence
    await invoke('delete_currency', { id, companyId, expectedCurrency })
    if (sequence === readSequence && get().ownerCompanyId === companyId) set((state) => ({ currencies: state.currencies.filter((c) => c.id !== id) }))
  },

  calculateExchangeAdjustment: async (companyId, periodId) => {
    return await invoke<ExchangeAdjustmentItem[]>('calculate_exchange_adjustment', {
      companyId,
      periodId,
    })
  },

  getBaseCurrency: () => {
    return get().currencies.find((c) => c.is_base === 1)
  },
}))
