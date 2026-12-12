import { create } from 'zustand'
import { invoke } from '../lib/tauri'
import { validateReportItems, validateReportTemplates } from '../lib/reportFormulaWorkflow'

export interface ReportTemplate {
  id: string
  template_code: string
  template_name: string
  report_type: string
  company_id: string | null
  accounting_system: string
  form_code: string | null
  reporting_frequency: string
  is_statutory: number
  is_system: number
  created_at: string | null
}

export interface ReportItem {
  id: string
  template_id: string
  item_code: string
  item_name: string
  parent_id: string | null
  item_level: number
  sort_order: number
  is_total: number
  formula: string | null
  line_number: string | null
  calculation_sign: number
  is_enabled: number
}

interface ReportTemplateState {
  companyId: string | null
  reportTemplates: ReportTemplate[]
  reportItems: ReportItem[]
  isLoading: boolean
  error: string | null
  fetchReportTemplateWorkspace(companyId: string): Promise<void>
  cloneReportTemplate(templateId: string, companyId: string): Promise<ReportTemplate>
  createReportItem(input: { companyId: string; templateId: string; itemCode: string; itemName: string; itemLevel: number; sortOrder: number; isTotal: number; formula: string; lineNumber: string; calculationSign: number }): Promise<ReportItem>
  updateReportItem(input: { id: string; companyId: string; itemName: string; formula: string; sortOrder: number; isTotal: number; lineNumber: string; calculationSign: number }): Promise<ReportItem>
  deleteReportItem(id: string, companyId: string): Promise<void>
}

export const useReportTemplateStore = create<ReportTemplateState>((set, get) => {
  let revision = 0
  const updateScope = (companyId: string, expected: number, apply: (state: ReportTemplateState) => Partial<ReportTemplateState>) => set(state => state.companyId === companyId && revision === expected ? apply(state) : {})
  return {
  companyId: null,
  reportTemplates: [],
  reportItems: [],
  isLoading: false,
  error: null,

  fetchReportTemplateWorkspace: async (companyId) => {
    const request = ++revision
    set({ companyId, reportTemplates: [], reportItems: [], isLoading: true, error: null })
    try {
      const reportTemplates = await invoke<ReportTemplate[]>('get_report_templates', { companyId })
      validateReportTemplates(reportTemplates, { companyId, accountingSystem: reportTemplates[0]?.accounting_system })
      const itemGroups = await Promise.all(
        reportTemplates.map((template) => invoke<ReportItem[]>('get_report_items', {
          templateId: template.id,
          companyId,
        })),
      )
      const reportItems = validateReportItems(itemGroups.flat(), reportTemplates)
      updateScope(companyId, request, () => ({ reportTemplates, reportItems, isLoading: false }))
    } catch (error) {
      updateScope(companyId, request, () => ({ reportTemplates: [], reportItems: [], error: String(error), isLoading: false }))
    }
  },

  cloneReportTemplate: async (templateId, companyId) => {
    const request = revision
    const expectedTemplate = get().reportTemplates.find(row => row.id === templateId)
    const expectedItems = get().reportItems.filter(row => row.template_id === templateId)
    if (!expectedTemplate) throw new Error('请先读取当前账套的源报表模板')
    const template = await invoke<ReportTemplate>('clone_report_template_for_company', {
      templateId,
      companyId,
      expectedTemplate,
      expectedItems,
    })
    const items = await invoke<ReportItem[]>('get_report_items', {
      templateId: template.id,
      companyId,
    })
    validateReportItems(items, [template])
    updateScope(companyId, request, state => ({
      reportTemplates: [
        ...state.reportTemplates.filter((current) => current.id !== template.id),
        template,
      ],
      reportItems: [
        ...state.reportItems.filter((current) => current.template_id !== template.id),
        ...items,
      ],
    }))
    return template
  },

  createReportItem: async (input) => {
    const request = revision
    const item = await invoke<ReportItem>('create_report_item', {
      companyId: input.companyId,
      templateId: input.templateId,
      itemCode: input.itemCode,
      itemName: input.itemName,
      itemLevel: input.itemLevel,
      sortOrder: input.sortOrder,
      isTotal: input.isTotal,
      formula: input.formula,
      lineNumber: input.lineNumber,
      calculationSign: input.calculationSign,
    })
    updateScope(input.companyId, request, state => ({ reportItems: [...state.reportItems, item] }))
    return item
  },

  updateReportItem: async (input) => {
    const request = revision
    const expected = get().reportItems.find(row => row.id === input.id)
    const item = await invoke<ReportItem>('update_report_item', {
      companyId: input.companyId,
      input: {
        id: input.id,
        expected_item: expected,
        item_name: input.itemName,
        formula: input.formula,
        sort_order: input.sortOrder,
        is_total: input.isTotal,
        line_number: input.lineNumber,
        calculation_sign: input.calculationSign,
      },
    })
    updateScope(input.companyId, request, state => ({ reportItems: state.reportItems.map((current) => current.id === item.id ? item : current) }))
    return item
  },

  deleteReportItem: async (id, companyId) => {
    const request = revision
    await invoke('delete_report_item', { id, companyId, expectedItem: get().reportItems.find(row => row.id === id) })
    updateScope(companyId, request, state => ({ reportItems: state.reportItems.filter((current) => current.id !== id) }))
  },
}})
