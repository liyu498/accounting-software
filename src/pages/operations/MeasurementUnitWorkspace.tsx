import { FilePenLine, Plus, RefreshCw, Search } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { InventoryEditor, InventoryField, InventoryInfo, inventoryButton as button, inventoryCell as cell, inventoryInput as inputClass, inventoryMuted as muted } from '../../components/operations/InventoryMasterParts'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { measurementUnitApi, type InventoryItem, type MeasurementUnit } from '../../lib/api'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { inventoryKeys, inventoryPreviewBusiness, inventoryUnitUsed, readInventoryArray, validateInventoryUnits, writePreviewUnit } from '../../lib/inventoryMasterWorkflow.js'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'

type Draft = { unitName: string; unitGroup: string; baseUnit: string; conversionRate: string; precisionDigits: string; remark: string }
const blank = (): Draft => ({ unitName: '', unitGroup: '', baseUnit: '', conversionRate: '1', precisionDigits: '2', remark: '' })
const fromRow = (row: MeasurementUnit): Draft => ({ unitName: row.unitName, unitGroup: row.unitGroup || '', baseUnit: row.baseUnit || '', conversionRate: String(row.conversionRate), precisionDigits: String(row.precisionDigits), remark: row.remark || '' })
const relation = (row: MeasurementUnit) => row.baseUnit ? '1 ' + row.unitName + ' = ' + row.conversionRate + ' ' + row.baseUnit : row.conversionRate === 1 ? '基础单位（未登记换算目标）' : '未登记换算目标'

export function MeasurementUnitWorkspace() {
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId)
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company'); const scope = JSON.stringify([companyId])
  const collection = useScopedCollection<MeasurementUnit>(scope, async () => {
    if (!isTauri) {
      const items = readInventoryArray(inventoryKeys.items) as InventoryItem[]; const business = inventoryPreviewBusiness()
      return validateInventoryUnits(readInventoryArray(inventoryKeys.units).filter((row: MeasurementUnit) => row.companyId === companyId).map((row: MeasurementUnit) => ({ ...row, definitionLocked: inventoryUnitUsed(row, items, business) })), companyId)
    }
    const result = await measurementUnitApi.getMeasurementUnits({ companyId: companyId! })
    if (!result.success) throw new Error(result.error || '计量单位读取失败')
    return validateInventoryUnits(result.data, companyId)
  }, Boolean(companyId))
  const records = collection.rows
  const [keyword, setKeyword] = useState(''); const [group, setGroup] = useState('all'); const [mode, setMode] = useState('all')
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20)
  const [viewingId, setViewingId] = useState<string | null>(null); const [editing, setEditing] = useState<MeasurementUnit | null | undefined>(undefined)
  const [draft, setDraft] = useState<Draft>(blank); const [editorScope, setEditorScope] = useState('')
  const [busy, setBusy] = useState(false); const [failure, setFailure] = useState<string | null>(null); const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => { setViewingId(null); setEditing(undefined); setBusy(false); setFailure(null); setNotice(null); setKeyword(''); setMode('all'); setGroup('all'); setPage(1) }, [scope])
  useEffect(() => setPage(1), [keyword, group, mode, pageSize])
  const groups = [...new Set(records.map(row => row.unitGroup || '未分组'))]
  const filteredRecords = records.filter(row => (group === 'all' || (row.unitGroup || '未分组') === group) && (mode === 'all' || (mode === 'locked' ? row.definitionLocked !== false : mode === 'integer' ? row.precisionDigits === 0 : Boolean(row.baseUnit && row.baseUnit !== row.unitName))) && [row.unitName, row.unitGroup, row.baseUnit, row.remark].join(' ').toLowerCase().includes(keyword.trim().toLowerCase()))
  const unitPage = paginateOperationalRows(filteredRecords, page, pageSize)
  const exportHeaders = ['单位名称', '单位组', '基础单位登记', '换算倍率', '数量小数位登记', '状态', '备注', '更新时间']
  const exportRows = filteredRecords.map(row => [row.unitName, row.unitGroup || '未分组', row.baseUnit || '未登记', row.conversionRate, row.precisionDigits, row.status, row.remark || '', row.updatedAt])
  const viewing = records.find(row => row.id === viewingId)
  const openEditor = (row: MeasurementUnit | null) => { if (!collection.ready || busy) return; setEditing(row); setDraft(row ? fromRow(row) : blank()); setEditorScope(scope); setFailure(null); setNotice(null) }
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!companyId || !collection.ready || busy || editing === undefined || editorScope !== scope) return
    const input = { companyId, unitName: draft.unitName.trim(), unitGroup: draft.unitGroup.trim() || undefined, baseUnit: draft.baseUnit.trim() || undefined, conversionRate: draft.conversionRate.trim() ? Number(draft.conversionRate) : NaN, precisionDigits: draft.precisionDigits.trim() ? Number(draft.precisionDigits) : NaN, remark: draft.remark.trim() || undefined }
    try {
      validateInventoryUnits([{ ...input, id: editing?.id || 'new', unitGroup: input.unitGroup || null, baseUnit: input.baseUnit || null, remark: input.remark || null, status: editing?.status || '启用' }], companyId)
      if (records.some(row => row.id !== editing?.id && row.unitName === input.unitName)) throw new Error('单位名称重复')
    } catch (error) { setFailure(documentErrorMessage(error)); return }
    const expected = collection.captureScope(); setBusy(true); setFailure(null)
    try {
      if (isTauri) {
        const result = editing ? await measurementUnitApi.updateMeasurementUnit({ ...input, id: editing.id }) : await measurementUnitApi.createMeasurementUnit(input)
        if (!result.success) throw new Error(result.error || '单位保存失败')
      } else {
        const now = new Date().toISOString()
        writePreviewUnit({ ...editing, ...input, id: editing?.id || 'preview-unit-' + crypto.randomUUID(), unitGroup: input.unitGroup || null, baseUnit: input.baseUnit || null, remark: input.remark || null, status: editing?.status || '启用', createdAt: editing?.createdAt || now, updatedAt: now })
      }
      if (!collection.isCurrent(expected)) return
      setEditing(undefined); setNotice('计量单位已保存，既有库存业务记录未改写。'); await collection.refresh()
    } catch (error) { if (collection.isCurrent(expected)) setFailure('单位保存失败：' + documentErrorMessage(error)) }
    finally { if (collection.isCurrent(expected)) setBusy(false) }
  }
  const identity = (row: MeasurementUnit) => <button type="button" aria-label={'查看计量单位 ' + row.unitName} className="break-all text-left font-medium text-[#145369] dark:text-[#67c6df]" onClick={() => setViewingId(row.id)}>{row.unitName}</button>
  const action = (row: MeasurementUnit) => <button type="button" aria-label={'编辑计量单位 ' + row.unitName} title="编辑单位" disabled={busy || !collection.ready} onClick={() => openEditor(row)} className={button + ' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5" /></button>
  const locked = Boolean(editing && editing.definitionLocked !== false)
  return <main data-operational-export-root className="@container min-h-full min-w-0 bg-white text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">计量单位与换算登记</h1><p className={'mt-1 break-words text-xs ' + muted}>{company?.name}</p></div><div className="flex min-w-0 flex-wrap gap-2"><OperationalExportActions sourceResource="inventory" title="计量单位与换算登记" companyName={company?.name} exportHeaders={exportHeaders} exportRows={exportRows} exportColumnFormats={{ '换算倍率': '0.############', '数量小数位登记': '0' }} disabled={!collection.ready} onNotice={setNotice} /><button type="button" disabled={busy} className={button} onClick={() => void collection.refresh()}><RefreshCw className="h-3.5 w-3.5" />刷新</button><button type="button" disabled={!collection.ready || busy} className={button + ' bg-[#145369] text-white hover:bg-[#0f4052]'} onClick={() => openEditor(null)}><Plus className="h-3.5 w-3.5" />新增单位</button></div></header>
    <nav aria-label="单位关联业务" className="flex flex-wrap gap-x-4 border-b border-slate-200 px-3 py-2.5 text-xs dark:border-[#26303d]"><Link to="/inventory" className="text-[#145369] dark:text-[#67c6df]">存货档案与物料清单</Link><Link to="/inventory/movements" className="text-[#145369] dark:text-[#67c6df]">出入库单</Link></nav>
    <p className={'border-b border-slate-200 p-3 text-xs dark:border-[#26303d] ' + muted}>{collection.ready ? records.length + ' 个单位 · ' + groups.length + ' 个单位组 · ' + records.filter(row => row.definitionLocked !== false).length + ' 个定义已锁定或待核实' : '—'}</p>
    <div className="flex flex-wrap gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]"><select aria-label="单位组筛选" className={inputClass + ' basis-40'} value={group} onChange={event => setGroup(event.target.value)}><option value="all">全部单位组</option>{groups.map(value => <option key={value}>{value}</option>)}</select><select aria-label="单位类型筛选" className={inputClass + ' basis-40'} value={mode} onChange={event => setMode(event.target.value)}>{[['all', '全部单位'], ['conversion', '不同单位换算'], ['integer', '整数精度登记'], ['locked', '定义锁定 / 待核实']].map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><label className="relative min-w-0 flex-1 basis-56"><Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-500" /><input aria-label="搜索计量单位" className={inputClass + ' pl-8'} placeholder="名称 / 单位组 / 基础单位 / 备注" value={keyword} onChange={event => setKeyword(event.target.value)} /></label></div>
    {notice && <p role="status" className="p-3 text-xs">{notice}</p>}{collection.error && <p role="alert" className="p-3 text-sm text-red-700 dark:text-red-300">单位资料读取失败：{documentErrorMessage(collection.error)}</p>}{collection.loading && <p className="p-6 text-center text-sm">正在读取计量单位...</p>}
    {collection.ready && <>{filteredRecords.length ? <><table aria-label="计量单位换算表" className="hidden w-full table-fixed text-left text-xs @[56rem]:table"><colgroup>{['20%', '28%', '16%', '28%', '8%'].map((width, index) => <col key={index} style={{ width }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['单位 / 分组', '换算登记关系', '数量小数位', '状态 / 备注', '操作'].map(label => <th scope="col" key={label} className={cell}>{label}</th>)}</tr></thead><tbody>{unitPage.rows.map(row => <tr key={row.id}><td className={cell}>{identity(row)}<p className={'mt-1 ' + muted}>{row.unitGroup || '未分组'}</p></td><td className={cell}>{relation(row)}</td><td className={cell + ' tabular-nums'}>{row.precisionDigits}</td><td className={cell}><p>{row.status} · {row.definitionLocked === false ? '定义可调整' : '定义锁定 / 待核实'}</p><p className={'mt-1 ' + muted}>{row.remark || '备注未登记'}</p></td><td className={cell}>{action(row)}</td></tr>)}</tbody></table><div className="divide-y divide-slate-200 @[56rem]:hidden dark:divide-[#26303d]">{unitPage.rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="font-normal">{identity(row)}</h2>{action(row)}</div><dl className="mt-3 grid grid-cols-2 gap-4">{[['单位组', row.unitGroup || '未分组'], ['数量小数位登记', String(row.precisionDigits)], ['换算登记关系', relation(row)], ['状态', row.status], ['备注', row.remark || '未登记'], ['定义', row.definitionLocked === false ? '可调整' : '锁定 / 待核实']].map(([label, value]) => <InventoryInfo key={label} label={label} value={value} />)}</dl></article>)}</div></> : <p className="p-6 text-center text-sm">当前范围没有计量单位。</p>}<OperationalPagination page={unitPage} onPageChange={setPage} onPageSizeChange={setPageSize} /></>}
    <details className="border-t border-slate-200 p-3 text-xs dark:border-[#26303d]"><summary className="cursor-pointer">规则与日志</summary><p className={'mt-2 max-w-[75ch] leading-6 ' + muted}>单位按实际 ID 关联存货；同名历史文字不猜配。换算倍率及数量精度是档案登记，当前出入库未自动执行多单位换算或精度截断。有库存业务后定义锁定，允许更名及改备注；更名只同步当前存货档案，不改历史业务单位。此处不生成凭证。</p><Link className="mt-2 inline-block text-[#145369] dark:text-[#67c6df]" to="/settings/audit-log">系统操作日志</Link></details>
    {viewing && collection.ready && <DocumentDialog title="计量单位详情" width="max-w-2xl" onClose={() => setViewingId(null)}><div className="p-4"><h2 className="break-words text-base font-semibold">{viewing.unitName}</h2><dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">{[['单位ID', viewing.id], ['单位组', viewing.unitGroup || '未分组'], ['换算登记关系', relation(viewing)], ['数量小数位登记', String(viewing.precisionDigits)], ['启用状态', viewing.status], ['备注', viewing.remark || '未登记']].map(([label, value]) => <InventoryInfo key={label} label={label} value={value} />)}</dl></div></DocumentDialog>}
    {editing !== undefined && editorScope === scope && <InventoryEditor key={scope + (editing?.id || 'new')} label="计量单位编辑" title={editing ? '编辑计量单位' : '新增计量单位'} draft={draft} busy={busy} failure={failure} onClose={() => setEditing(undefined)} onSubmit={save}>{locked && <p className={'mb-4 text-xs ' + muted}>单位定义已锁定或历史状态待核实，仅可修改名称和备注。</p>}<div className="grid gap-4 sm:grid-cols-2">{([['unitName', '单位名称', 'text'], ['unitGroup', '单位组', 'text'], ['baseUnit', '基础单位登记', 'text'], ['conversionRate', '换算倍率', 'number'], ['precisionDigits', '数量小数位登记', 'number'], ['remark', '备注', 'text']] as Array<[keyof Draft, string, string]>).map(([key, label, type]) => <InventoryField key={key} label={label}><input aria-label={label} className={inputClass} disabled={locked && !['unitName', 'remark'].includes(key)} required={['unitName', 'conversionRate', 'precisionDigits'].includes(key)} type={type} min={type === 'number' ? '0' : undefined} step={key === 'precisionDigits' ? '1' : key === 'conversionRate' ? 'any' : undefined} value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} /></InventoryField>)}</div></InventoryEditor>}
  </main>
}
