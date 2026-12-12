import { useEffect, useState, type FormEvent } from 'react'
import { documentRecordApi, type DocumentRecord } from './api'
import { assertDocumentOriginal, belongsToDocumentMode, documentDraftFromRecord, documentDraftInput, documentErrorMessage, documentLinked, documentTypes, readBrowserDocumentData, validateDocumentCollection, validateDocumentReceipt, writeBrowserDocumentRecord } from './documentRecordWorkflow.js'
import { loadBrowserPreviewOpenPeriod, previewPeriodLabel } from './browserPreviewPeriod'
import { isTauri } from './tauri'
import { useScopedCollection } from './useScopedCollection'
import { useCompanyStore } from '../stores/companyStore'
import { usePeriodStore } from '../stores/periodStore'

export type DocumentMode = 'register' | 'receipt' | 'expense' | 'contract'
export type DocumentDraft = { businessDate: string; documentCode: string; businessType: string; partner: string; amount: string; owner: string; attachmentStatus: string; stampTaxItem: string; stampTaxRate: string }
const emptyDraft = (mode: DocumentMode, date: string): DocumentDraft => ({ businessDate: date, documentCode: '', businessType: documentTypes[mode][0], partner: '', amount: '', owner: '', attachmentStatus: '待补附件', stampTaxItem: '', stampTaxRate: '' })

export function useDocumentRecords(mode: DocumentMode) {
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const { periods, currentPeriodId, fetchPeriods } = usePeriodStore()
  const currentPeriod = periods.find(row => row.id === currentPeriodId && row.company_id === companyId)
  const previewPeriod = !isTauri ? loadBrowserPreviewOpenPeriod(selectedCompanyId) : undefined
  const period = previewPeriodLabel(currentPeriod) || previewPeriodLabel(previewPeriod)
  const defaultDate = currentPeriod?.end_date || previewPeriod?.end_date || ''
  useEffect(() => { if (companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId) }, [companyId, fetchPeriods, periods])
  const scope = JSON.stringify([companyId, period, mode])
  const collection = useScopedCollection<DocumentRecord>(scope, async () => {
    const response = isTauri ? await documentRecordApi.getDocumentRecords({ companyId: companyId!, period: period! }) : { success: true, data: readBrowserDocumentData().documentRecords.filter((row: DocumentRecord) => row.companyId === companyId && row.period === period) }
    if (!response.success) throw new Error('error' in response ? response.error : '读取单据失败')
    return validateDocumentCollection(response.data, { companyId, period })
  }, Boolean(companyId && period))
  const records = collection.rows.filter(row => belongsToDocumentMode(row, mode))
  const writable = collection.ready && (currentPeriod || previewPeriod)?.status === 'open'
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [editing, setEditing] = useState<DocumentRecord | null | undefined>(undefined)
  const [editorScope, setEditorScope] = useState('')
  const [draft, setDraft] = useState<DocumentDraft>(() => emptyDraft(mode, defaultDate))
  const [saving, setSaving] = useState(false); const [notice, setNotice] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState(false)
  useEffect(() => { setViewingId(null); setEditing(undefined); setSaving(false); setNotice(null); setUncertain(false) }, [scope])
  const openEditor = (row: DocumentRecord | null) => {
    if (!writable || saving || uncertain || (row && documentLinked(row))) return
    setEditorScope(scope); setEditing(row); setNotice(null)
    setDraft(row ? documentDraftFromRecord(row) : emptyDraft(mode, defaultDate))
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!writable || !companyId || !period || saving || uncertain || editing === undefined || editorScope !== scope || (editing && documentLinked(editing))) return
    let input
    try {
      input = documentDraftInput(draft, { companyId, period })
      if (!belongsToDocumentMode(input, mode)) throw new Error('业务类型不属于当前单据页面')
      if (collection.rows.some(row => row.id !== editing?.id && row.documentCode === input.documentCode)) throw new Error('该单据编号已在当前账套登记')
    } catch (failure) { setNotice(documentErrorMessage(failure)); return }
    const expected = collection.captureScope(); setSaving(true)
    try {
      const fresh = isTauri ? await documentRecordApi.getDocumentRecords({companyId,period}) : {success:true,data:readBrowserDocumentData().documentRecords.filter((row:DocumentRecord)=>row.companyId===companyId&&row.period===period)}
      if (!collection.isCurrent(expected)) return
      if (!fresh.success) throw new Error('error' in fresh ? fresh.error : '读取原单据失败')
      const actual = validateDocumentCollection(fresh.data,{companyId,period})
      if (editing) assertDocumentOriginal(editing,actual.find((row:DocumentRecord)=>row.id===editing.id))
      let saved
      if (isTauri) {
        const response = editing ? await documentRecordApi.updateDocumentRecord({ ...input, id: editing.id, expectedRecord: editing }) : await documentRecordApi.createDocumentRecord(input)
        if (!response.success) throw new Error(response.error || '未知错误')
        saved = response.data
      } else {
        const now = new Date().toISOString()
        saved = writeBrowserDocumentRecord({ ...editing, ...input, id: editing?.id || 'preview-document-' + crypto.randomUUID(), partner: input.partner || null, owner: input.owner || null, stampTaxItem: input.stampTaxItem || null, stampTaxRate: input.stampTaxRate ?? null, voucherId: null, voucherNumber: null, status: editing?.status || '待审核', createdAt: editing?.createdAt ?? now, updatedAt: now },undefined,editing||undefined)
      }
      if (!collection.isCurrent(expected)) return
      validateDocumentReceipt(input,saved,editing)
      setEditing(undefined); setNotice('单据登记已保存。'); await collection.refresh()
    } catch (failure) { if (collection.isCurrent(expected)) { setNotice('保存单据失败：' + documentErrorMessage(failure)); if ((failure as Error)?.name==='DocumentReceiptError') setUncertain(true) } }
    finally { if (collection.isCurrent(expected)) setSaving(false) }
  }
  const refresh=async()=>{if(saving)return;const expected=collection.captureScope();await collection.refresh();if(collection.isCurrent(expected))setUncertain(false)}
  return { ...collection, refresh, mode, scope, companyId, company, period, currentPeriod, records, writable:writable&&!uncertain, uncertain, viewing: records.find(row => row.id === viewingId), setViewingId, editing: editorScope === scope ? editing : undefined, openEditor, closeEditor: () => setEditing(undefined), draft, setDraft, saving, notice, setNotice, save }
}
export type DocumentWorkspace = ReturnType<typeof useDocumentRecords>
