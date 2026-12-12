import { create } from 'zustand'
import { invoke } from '../lib/tauri'
import { readTemplateRecord, readTemplateSettings } from '../lib/templateSettingsWorkflow'

export interface CommonDigest {
  id: string
  company_id: string
  content: string
}

export interface VoucherTemplateType {
  id: string
  company_id: string
  name: string
  sort_order: number
}

export interface TemplateEntry {
  account_code: string
  account_name: string
  direction: string
  amount?: number | null
  summary: string
  auxiliary_type: string | null
  auxiliary_id: string | null
  auxiliary_items?: {
    auxiliary_category_id: string
    auxiliary_item_id: string
  }[]
  doc_number?: string | null
  quantity?: number | null
  unit_price?: number | null
  unit?: string | null
  currency_id?: string | null
  exchange_rate?: number | null
  original_amount?: number | null
}

export interface VoucherTemplateWithEntries {
  template: {
    id: string
    type_id: string
    company_id: string
    name: string
    entries_json: string
  }
  entries: TemplateEntry[]
}

export interface VoucherTemplateInput {
  companyId: string
  typeId: string
  name: string
  entries: TemplateEntry[]
}

interface TemplateState {
  companyId: string | null
  commonDigests: CommonDigest[]
  voucherTemplateTypes: VoucherTemplateType[]
  voucherTemplates: VoucherTemplateWithEntries[]
  isLoading: boolean
  error: string | null
  fetchTemplateWorkspace(companyId: string): Promise<void>
  createVoucherTemplateType(input: { companyId: string; name: string; sortOrder?: number }): Promise<VoucherTemplateType>
  createCommonDigest(input: { companyId: string; content: string }): Promise<CommonDigest>
  updateCommonDigest(input: { id: string; companyId: string; content: string; expectedDigest?: CommonDigest }): Promise<CommonDigest>
  deleteCommonDigest(id: string, companyId: string, expectedDigest?: CommonDigest): Promise<void>
  createVoucherTemplate(input: VoucherTemplateInput): Promise<VoucherTemplateWithEntries>
  updateVoucherTemplate(input: VoucherTemplateInput & { id: string; expectedTemplate?: VoucherTemplateWithEntries['template'] }): Promise<VoucherTemplateWithEntries>
  deleteVoucherTemplate(id: string, companyId: string, expectedTemplate?: VoucherTemplateWithEntries['template']): Promise<void>
}

export const useTemplateStore = create<TemplateState>((set, get) => {
  let revision = 0
  const updateScope = (company: string, expected: number, apply: (state: TemplateState) => Partial<TemplateState>) => set(state => state.companyId === company && revision === expected ? apply(state) : {})
  return {
  companyId: null,
  commonDigests: [],
  voucherTemplateTypes: [],
  voucherTemplates: [],
  isLoading: false,
  error: null,

  fetchTemplateWorkspace: async (companyId) => {
    const request = ++revision
    set({ companyId, commonDigests: [], voucherTemplateTypes: [], voucherTemplates: [], isLoading: true, error: null })
    try {
      const [digestData, templateData] = await Promise.all([
        readTemplateSettings(companyId, 'digests', invoke),
        readTemplateSettings(companyId, 'templates', invoke),
      ])
      updateScope(companyId, request, () => ({
        commonDigests: digestData.digests,
        voucherTemplateTypes: templateData.types,
        voucherTemplates: templateData.templates,
        isLoading: false,
      }))
    } catch (error) {
      updateScope(companyId, request, () => ({ commonDigests: [], voucherTemplateTypes: [], voucherTemplates: [], error: String(error), isLoading: false }))
    }
  },

  createVoucherTemplateType: async (input) => {
    const request = revision
    const templateType = await invoke<VoucherTemplateType>('create_voucher_template_type', {
      input: { company_id: input.companyId, name: input.name, sort_order: input.sortOrder },
    })
    updateScope(input.companyId, request, state => ({ voucherTemplateTypes: [...state.voucherTemplateTypes, templateType].sort((left, right) => left.sort_order - right.sort_order || left.name.localeCompare(right.name)) }))
    return templateType
  },

  createCommonDigest: async (input) => {
    const request = revision
    const digest = await invoke<CommonDigest>('create_common_digest', { input: { company_id: input.companyId, content: input.content } })
    updateScope(input.companyId, request, state => ({ commonDigests: [...state.commonDigests, digest].sort((left, right) => left.content.localeCompare(right.content)) }))
    return digest
  },

  updateCommonDigest: async (input) => {
    const request = revision
    const expectedDigest = input.expectedDigest || get().commonDigests.find(row => row.id === input.id && row.company_id === input.companyId)
    const digest = await invoke<CommonDigest>('update_common_digest', { id: input.id, expectedDigest, input: { company_id: input.companyId, content: input.content } })
    updateScope(input.companyId, request, state => ({ commonDigests: state.commonDigests.map((item) => item.id === digest.id ? digest : item).sort((left, right) => left.content.localeCompare(right.content)) }))
    return digest
  },

  deleteCommonDigest: async (id, companyId, expectedDigest) => {
    const request = revision
    await invoke('delete_common_digest', { id, companyId, expectedDigest: expectedDigest || get().commonDigests.find(row => row.id === id && row.company_id === companyId) })
    updateScope(companyId, request, state => ({ commonDigests: state.commonDigests.filter((item) => item.id !== id) }))
  },

  createVoucherTemplate: async (input) => {
    const request = revision
    const template = await invoke<VoucherTemplateWithEntries['template']>('create_voucher_template', {
      input: { type_id: input.typeId, company_id: input.companyId, name: input.name, entries_json: JSON.stringify(input.entries) },
    })
    const result = readTemplateRecord({ template, entries: [] }, input.companyId)
    if (template.name !== input.name.trim() || template.type_id !== input.typeId || template.entries_json !== JSON.stringify(input.entries)) throw new Error('模板保存回读不一致，请刷新核对')
    updateScope(input.companyId, request, state => ({ voucherTemplates: [...state.voucherTemplates, result] }))
    return result
  },

  updateVoucherTemplate: async (input) => {
    const request = revision
    const template = await invoke<VoucherTemplateWithEntries['template']>('update_voucher_template', {
      id: input.id,
      expectedTemplate: input.expectedTemplate || get().voucherTemplates.find(row => row.template.id === input.id && row.template.company_id === input.companyId)?.template,
      input: { type_id: input.typeId, company_id: input.companyId, name: input.name, entries_json: JSON.stringify(input.entries) },
    })
    const result = readTemplateRecord({ template, entries: [] }, input.companyId)
    if (template.id !== input.id || template.name !== input.name.trim() || template.type_id !== input.typeId || template.entries_json !== JSON.stringify(input.entries)) throw new Error('模板保存回读不一致，请刷新核对')
    updateScope(input.companyId, request, state => ({ voucherTemplates: state.voucherTemplates.map((item) => item.template.id === template.id ? result : item) }))
    return result
  },

  deleteVoucherTemplate: async (id, companyId, expectedTemplate) => {
    const request = revision
    await invoke('delete_voucher_template', { id, companyId, expectedTemplate: expectedTemplate || get().voucherTemplates.find(row => row.template.id === id && row.template.company_id === companyId)?.template })
    updateScope(companyId, request, state => ({ voucherTemplates: state.voucherTemplates.filter((item) => item.template.id !== id) }))
  },
}})
