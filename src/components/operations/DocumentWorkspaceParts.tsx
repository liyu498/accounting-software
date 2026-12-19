import { confirmAction } from '../ui/ConfirmDialog'
import { WorkspaceRulesButton } from './WorkspaceRulesButton'
import { FilePenLine, FilePlus2, Plus, RefreshCw, Search } from 'lucide-react'
import { useRef } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { DocumentRecord } from '../../lib/api'
import { documentAttachmentStates, documentErrorMessage, documentLinked, documentTaxRateLabel, documentTypes } from '../../lib/documentRecordWorkflow.js'
import type { DocumentWorkspace } from '../../lib/useDocumentRecords'
import { buildVoucherSourcePath } from '../../lib/voucherSourceWorkflow.js'
import { DocumentDialog } from './DocumentDialog'
import { OperationalExportActions } from './OperationalExportActions'

export const documentButton = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium hover:border-slate-400 disabled:opacity-50 dark:border-[#2e3a4a] dark:hover:border-slate-500'
export const documentInput = 'h-9 w-full min-w-0 rounded-md border border-slate-300 bg-transparent px-2.5 text-sm dark:border-[#2e3a4a]'
export const documentCell = 'break-words border-b border-slate-200 px-2.5 py-2.5 align-top dark:border-[#26303d]'
export const documentMoney = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const documentNoun = (state: DocumentWorkspace) => state.mode === 'expense' ? '报销单' : state.mode === 'receipt' ? '票据' : '单据'
export const documentStateText = (row: DocumentRecord) => row.voucherId ? '已关联凭证' : row.status === '已生成凭证' ? '凭证标识缺失' : row.status

export function DocumentHeader({ state, title, exportHeaders, exportRows, exportColumnFormats }: { state: DocumentWorkspace; title: string; exportHeaders: string[]; exportRows: Array<Array<string | number>>; exportColumnFormats?: Record<string, string> }) {
  return <>
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-3 dark:border-[#26303d]">
      <div className="min-w-0"><h1 className="text-base font-semibold">{title}</h1><p className="mt-1 break-words text-xs text-slate-600 dark:text-slate-400">{[state.company?.name, state.period, state.currentPeriod?.status === 'closed' ? '已结账' : ''].filter(Boolean).join(' · ')}</p><nav aria-label="单据关联业务" className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">{[['/attachments', '附件中心']].map(([path, name]) => <Link key={path} to={path} className="text-[#145369] hover:underline dark:text-[#67c6df]">{name}</Link>)}{state.mode === 'register' && <Link to="/tax/stamp" className="text-[#145369] hover:underline dark:text-[#67c6df]">印花税登记</Link>}{state.mode === 'receipt' && <><Link to="/bank" className="text-[#145369] hover:underline dark:text-[#67c6df]">银行流水</Link><Link to="/bank/reconciliation" className="text-[#145369] hover:underline dark:text-[#67c6df]">银行对账</Link></>}</nav></div>
      <div className="flex min-w-0 flex-wrap gap-2">
        <DocumentRules state={state} />
        <OperationalExportActions sourceResource="settings" title={title} companyName={state.company?.name} periodLabel={state.period} exportHeaders={exportHeaders} exportRows={exportRows} exportColumnFormats={exportColumnFormats} disabled={!state.ready} onNotice={state.setNotice} />
        <button type="button" onClick={() => void state.refresh()} disabled={state.saving} className={documentButton}><RefreshCw className="h-3.5 w-3.5" />刷新</button>
        <button type="button" onClick={() => state.openEditor(null)} disabled={!state.writable || state.saving} className={documentButton + ' border-transparent bg-[#145369] text-white hover:bg-[#0f4052]'}><Plus className="h-3.5 w-3.5" />{state.mode === 'expense' ? '新增报销单' : state.mode === 'receipt' ? '登记票据' : '登记单据'}</button>
      </div>
    </header>
  </>
}
export function DocumentSummary({ state, items }: { state: DocumentWorkspace; items: Array<[string, string | number]> }) {
  return <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]">{items.map(([label, value]) => <div key={label} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt><dd className="break-words font-semibold tabular-nums">{state.ready ? value : '—'}</dd></div>)}</dl>
}
export function DocumentSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <label className="relative min-w-0 flex-1"><Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-500" /><input aria-label="搜索单据" placeholder="编号 / 类别 / 往来方 / 经办人" value={value} onChange={event => onChange(event.target.value)} className={documentInput + ' pl-8'} /></label>
}
export function DocumentFeedback({ state }: { state: DocumentWorkspace }) {
  return <>{state.notice && state.editing === undefined && <p role="status" className="p-3 text-xs">{state.notice}</p>}{state.error && <p role="alert" className="p-3 text-sm text-red-700 dark:text-red-300">资料读取失败：{documentErrorMessage(state.error)}</p>}{!state.companyId || !state.period ? <p className="p-6 text-center text-sm">请选择账套和账期。</p> : state.loading && <p className="p-6 text-center text-sm">正在读取单据登记...</p>}</>
}
export function DocumentIdentity({ row, state }: { row: DocumentRecord; state: DocumentWorkspace }) {
  return <><button type="button" aria-label={'查看' + documentNoun(state) + ' ' + row.documentCode} onClick={() => state.setViewingId(row.id)} className="break-all text-left font-medium text-[#145369] hover:underline dark:text-[#67c6df]">{row.documentCode}</button><p className="mt-1 text-slate-600 dark:text-slate-400">{row.businessDate}</p></>
}
export function DocumentVoucherAction({ row, state }: { row: DocumentRecord; state: DocumentWorkspace }) {
  const navigate = useNavigate()
  return row.voucherId ? <Link to={'/vouchers/detail/' + encodeURIComponent(row.voucherId)} className={documentButton}>查看凭证</Link> : <button type="button" disabled={!state.writable || documentLinked(row)} onClick={() => navigate(buildVoucherSourcePath({ kind: 'document_record', id: row.id }))} className={documentButton}><FilePlus2 className="h-3.5 w-3.5" />生成凭证</button>
}
export function DocumentActions({ row, state }: { row: DocumentRecord; state: DocumentWorkspace }) {
  return <div className="flex flex-wrap justify-end gap-2"><DocumentVoucherAction row={row} state={state} /><button type="button" title={'编辑' + documentNoun(state)} aria-label={'编辑' + documentNoun(state) + ' ' + row.documentCode} disabled={!state.writable || state.saving || documentLinked(row)} onClick={() => state.openEditor(row)} className={documentButton + ' w-8 px-0'}><FilePenLine className="h-3.5 w-3.5" /></button></div>
}
export function DocumentCompactRows({ rows, state }: { rows: DocumentRecord[]; state: DocumentWorkspace }) {
  const partnerLabel = state.mode === 'expense' ? '报销人登记' : state.mode === 'receipt' ? '出票/收款方' : '往来单位/部门'
  return <div className="divide-y divide-slate-200 @[55rem]:hidden dark:divide-[#26303d]">{rows.map(row => <article key={row.id} className="min-w-0 p-3 text-xs"><div className="flex items-start justify-between gap-3"><h2 className="font-normal"><DocumentIdentity row={row} state={state} /></h2><strong className="break-all text-right tabular-nums">{documentMoney(row.amount)}</strong></div><dl className="mt-3 grid grid-cols-2 gap-4">{[['业务类型', row.businessType], [partnerLabel, row.partner || '未登记'], ['经办人登记', row.owner || '未登记'], ['资料状态登记', row.attachmentStatus]].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl><div className="mt-4 flex flex-wrap items-center justify-between gap-2"><span>{documentStateText(row)}</span><DocumentActions row={row} state={state} /></div></article>)}</div>
}
export function DocumentRules({ state }: { state: DocumentWorkspace }) {
  return <WorkspaceRulesButton><p className="mt-2 leading-6 text-slate-600 dark:text-slate-400">资料状态和经办人均为人工登记，不替代文件原件或审批签名。保存不自动生成或过账凭证，不发起付款；已结账或已关联凭证的单据只读。{state.mode === 'receipt' ? '票面金额不代表银行到账，当前未登记承兑、背书或到期兑付。' : state.mode === 'expense' ? '报销登记不代表审批通过或款项已支付。' : '印花税目和税率为登记资料，未填写不代表不适用或零税率。'}</p></WorkspaceRulesButton>
}
export function DocumentWindows({ state }: { state: DocumentWorkspace }) {
  const row = state.viewing
  const noun = documentNoun(state)
  return <>
    {row && state.ready && <DocumentDialog title={noun + '详情'} onClose={() => state.setViewingId(null)} width="max-w-3xl"><div className="p-4 text-sm"><div className="flex flex-wrap justify-between gap-3 border-b border-slate-200 pb-3 dark:border-[#26303d]"><div className="min-w-0"><h2 className="break-all font-semibold">{row.documentCode}</h2><p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{row.businessDate} · {row.businessType}</p></div><strong className="break-all text-lg tabular-nums">{documentMoney(row.amount)}</strong></div><dl className="mt-4 grid gap-4 sm:grid-cols-2">{[[state.mode === 'expense' ? '报销人登记' : state.mode === 'receipt' ? '出票/收款方' : '往来单位/部门', row.partner || '未登记'], ['经办人登记', row.owner || '未登记'], ['资料状态登记', row.attachmentStatus], ['登记状态', documentStateText(row)], ['印花税税目', row.stampTaxItem || '未登记'], ['登记印花税率', documentTaxRateLabel(row.stampTaxRate)]].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl><div className="mt-5 border-t border-slate-200 pt-3 dark:border-[#26303d]"><DocumentVoucherAction row={row} state={state} /></div></div></DocumentDialog>}
    {state.editing !== undefined && <DocumentEditor state={state} />}
  </>
}
function DocumentEditor({ state }: { state: DocumentWorkspace }) {
  const { draft } = state
  const initial = useRef(JSON.stringify(draft))
  const close = async () => { if (!state.saving && (initial.current === JSON.stringify(draft) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的单据修改？' }))) state.closeEditor() }
  const change = (key: keyof typeof draft, value: string) => state.setDraft({ ...draft, [key]: value })
  const label = state.mode === 'register' ? '单据登记编辑' : state.mode === 'expense' ? '费用报销编辑' : '票据编辑'
  const partnerLabel = state.mode === 'expense' ? '报销人登记' : state.mode === 'receipt' ? '出票/收款方' : '往来单位/部门'
  const types = [...new Set([...documentTypes[state.mode], ...(state.editing ? [state.editing.businessType] : [])])]
  return <DocumentDialog title={(state.editing ? '编辑' : '新增') + documentNoun(state)} label={label} width="max-w-2xl" onClose={() => void close()} busy={state.saving}><form onSubmit={state.save}>
    {state.notice && <p role="alert" className="px-4 py-3 text-sm text-red-700 dark:text-red-300">{state.notice}</p>}
    <fieldset disabled={state.saving} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">
      <label className="grid min-w-0 gap-1">业务日期<input aria-label="业务日期" type="date" required value={draft.businessDate} onChange={event => change('businessDate', event.target.value)} className={documentInput} /></label>
      <label className="grid min-w-0 gap-1">单据编号<input aria-label="单据编号" required value={draft.documentCode} onChange={event => change('documentCode', event.target.value)} className={documentInput} /></label>
      <label className="grid min-w-0 gap-1">业务类型<select aria-label="业务类型" value={draft.businessType} onChange={event => change('businessType', event.target.value)} className={documentInput}>{types.map(type => <option key={type}>{type}</option>)}</select></label>
      <label className="grid min-w-0 gap-1">{partnerLabel}<input aria-label={partnerLabel} value={draft.partner} onChange={event => change('partner', event.target.value)} className={documentInput} /></label>
      <label className="grid min-w-0 gap-1">金额<input aria-label="金额" type="number" min="0.01" max="99999999999.99" step="0.01" required value={draft.amount} onChange={event => change('amount', event.target.value)} className={documentInput} /></label>
      <label className="grid min-w-0 gap-1">经办人登记<input aria-label="经办人登记" value={draft.owner} onChange={event => change('owner', event.target.value)} className={documentInput} /></label>
      <label className="grid min-w-0 gap-1 sm:col-span-2">资料状态登记<select aria-label="资料状态登记" value={draft.attachmentStatus} onChange={event => change('attachmentStatus', event.target.value)} className={documentInput}>{[...new Set([...documentAttachmentStates, draft.attachmentStatus])].map(status => <option key={status}>{status}</option>)}</select></label>
      <details open={state.mode === 'register' || undefined} className="border-t border-slate-200 pt-3 sm:col-span-2 dark:border-[#26303d]"><summary className="cursor-pointer">税务登记</summary><div className="mt-3 grid gap-4 sm:grid-cols-2"><label className="grid min-w-0 gap-1">印花税税目<input aria-label="印花税税目" value={draft.stampTaxItem} onChange={event => change('stampTaxItem', event.target.value)} className={documentInput} /></label><label className="grid min-w-0 gap-1">登记印花税率（%）<input aria-label="登记印花税率（%）" type="number" min="0" max="100" step="any" value={draft.stampTaxRate} onChange={event => change('stampTaxRate', event.target.value)} className={documentInput} /></label></div></details>
    </fieldset>
    <footer className="flex justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" disabled={state.saving} onClick={() => void close()} className={documentButton}>取消</button><button type="submit" disabled={state.saving} className={documentButton + ' bg-[#145369] text-white hover:bg-[#0f4052]'}>{state.saving ? '保存中...' : '保存' + documentNoun(state)}</button></footer>
  </form></DocumentDialog>
}
