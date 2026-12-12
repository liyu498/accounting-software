import { useEffect } from 'react'
import { automationApi, type TaxDeclarationSchedule, type TaxDeclarationTask } from './api'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from './browserPreviewPeriod'
import { readInventoryArray } from './inventoryMasterWorkflow.js'
import { validateEndPeriod } from './periodEndWorkflow.js'
import { readTaxSnapshot } from './taxWorkflow.js'
import { isTauri } from './tauri'
import { useScopedCollection } from './useScopedCollection'
import { useCompanyStore } from '../stores/companyStore'
import { usePeriodStore } from '../stores/periodStore'

type TaxSnapshot = { tasks: TaxDeclarationTask[]; schedules: TaxDeclarationSchedule[] }
export function useTaxData(calendar = false) {
  const companyId = useCompanyStore(state => state.selectedCompanyId) || (isTauri ? null : 'browser-preview-company')
  const company = useCompanyStore(state => state.companies.find(row => row.id === companyId))
  const periods = usePeriodStore(state => state.periods)
  const currentPeriodId = usePeriodStore(state => state.currentPeriodId)
  const fetchPeriods = usePeriodStore(state => state.fetchPeriods)
  const current = periods.find(row => row.id === currentPeriodId && row.company_id === companyId) || (!currentPeriodId && !isTauri ? loadBrowserPreviewOpenPeriod(companyId) : undefined)
  let scopeError: string | null = null
  try { if (!isTauri) readInventoryArray('accounting-preview-periods-v1'); if (current) validateEndPeriod(current, companyId) } catch (error) { scopeError = String(error) }
  const period = previewPeriodLabel(current) || ''
  const scope = { companyId: companyId || '', period }
  const key = JSON.stringify([companyId, current?.id, current?.status, calendar])
  useEffect(() => { if (isTauri && companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, fetchPeriods, periods])
  const collection = useScopedCollection<TaxSnapshot>(key, async () => [await readTaxSnapshot(scope, automationApi, { calendar })], Boolean(companyId && current && !scopeError))
  return { ...collection, companyId, company, current, scope, key, period, scopeError, tasks: collection.rows[0]?.tasks || [], schedules: collection.rows[0]?.schedules || [] }
}
export type TaxData = ReturnType<typeof useTaxData>
