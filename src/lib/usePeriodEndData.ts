import { useEffect } from 'react'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from './browserPreviewPeriod'
import { readInventoryArray } from './inventoryMasterWorkflow.js'
import { readPeriodEndSnapshot, validateEndPeriod } from './periodEndWorkflow.js'
import { invoke, isTauri } from './tauri'
import { useScopedCollection } from './useScopedCollection'
import { useCompanyStore } from '../stores/companyStore'
import { usePeriodStore } from '../stores/periodStore'

export type PeriodEndSnapshot=Awaited<ReturnType<typeof readPeriodEndSnapshot>>
export function usePeriodEndData(mode:'closing'|'risk'){
  const companyId=useCompanyStore(state=>state.selectedCompanyId)||(isTauri?null:'browser-preview-company')
  const company=useCompanyStore(state=>state.companies.find(row=>row.id===companyId))
  const periods=usePeriodStore(state=>state.periods);const currentPeriodId=usePeriodStore(state=>state.currentPeriodId);const fetchPeriods=usePeriodStore(state=>state.fetchPeriods)
  const current=periods.find(row=>row.id===currentPeriodId&&row.company_id===companyId)||(!currentPeriodId&&!isTauri?loadBrowserPreviewOpenPeriod(companyId):undefined)
  let scopeError:string|null=null
  try{if(!isTauri)readInventoryArray('accounting-preview-periods-v1');if(current)validateEndPeriod(current,companyId)}catch(error){scopeError=String(error)}
  const periodLabel=previewPeriodLabel(current)||'';const scope={companyId:companyId||'',periodId:current?.id||'',period:periodLabel}
  const key=JSON.stringify([companyId,current?.id,current?.status,mode])
  useEffect(()=>{if(isTauri&&companyId&&!periods.some(row=>row.company_id===companyId))void fetchPeriods(companyId)},[companyId,fetchPeriods,periods])
  const collection=useScopedCollection<PeriodEndSnapshot>(key,async()=>[await readPeriodEndSnapshot(scope,invoke,{closing:mode==='closing',risk:mode==='risk'})],Boolean(companyId&&current&&!scopeError))
  const data=collection.rows[0];return{companyId,company,scope,key,scopeError,current: data?.period||current,periodLabel,data,...collection}
}
