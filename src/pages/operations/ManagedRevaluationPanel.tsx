import { BadgeCheck, Eye, FilePlus2, RotateCcw, Trash2, Undo2 } from 'lucide-react'
import { useEffect, useState, type MutableRefObject, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { documentButton as button, documentCell as cell } from '../../components/operations/DocumentWorkspaceParts'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { managedRevaluationStates, validateManagedCreationReceipt, validateManagedRevaluationDetail, validateManagedTransitionReceipt } from '../../lib/currencyRevaluationManagedWorkflow.js'
import { invoke, isTauri } from '../../lib/tauri'
import { usePermission } from '../../lib/usePermission'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { ManagedRevaluationEntries } from './ManagedRevaluationEntries'
import type { Voucher, VoucherEntry } from '../../stores/voucherStore'
import type { Bundle, Preview } from './CurrencyRevaluationWorkspace'

export type ManagedSummary = { id: string; company_id: string; period_id: string; voucher_id: string; voucher_number: string; reversal_voucher_id: string | null; reversal_number: string | null; state: string; version: number; source_fingerprint: string; plan_fingerprint: string; post_fingerprint: string | null; source_note: string; total_debit: number; total_credit: number; created_at: string; updated_at: string; created_by: string; updated_by: string; integrity_error: string | null }
type Journal = { voucher: Omit<Voucher, 'entries'>; entries: VoucherEntry[]; auxiliary_rows: { id: string; entry_id: string; auxiliary_category_id: string; auxiliary_item_id: string }[] }
type ReferenceName={id:string;company_id:string;code:string;name:string}
export type Detail = { batch: Omit<ManagedSummary, 'voucher_number' | 'reversal_number' | 'integrity_error'> & { preview_json: string; voucher_basis_json: string; reversal_basis_json: string | null; owned_attributions_json: string; reversal_attributions_json: string }; journal: Journal; reversal: Journal | null; references:{currencies:ReferenceName[];categories:ReferenceName[];items:(ReferenceName&{category_id:string})[]} }
type Mode = 'create' | 'approve' | 'unapprove' | 'reverse' | 'cancel' | 'view'
type Intent = { mode: Mode; detail: Detail | null; preview: Preview | null }
type ScopeGuard = Pick<ReturnType<typeof useScopedCollection<never>>, 'captureScope' | 'isCurrent'>
const labels = { create: '生成调汇草稿', approve: '审核调汇凭证', unapprove: '反审核调汇凭证', reverse: '红冲调汇凭证', cancel: '作废调汇草稿', view: '调汇批次详情' }
const confirmations = { create: '确认仅生成草稿，尚未过账', approve: '确认更新本币账面余额，原币数量不变', unapprove: '确认撤回本批次的本币调整及归属，恢复待审核', reverse: '确认保留原凭证并生成同侧负数红字凭证', cancel: '确认作废草稿并保留历史，不从回收站恢复' }
const muted = 'text-slate-600 dark:text-slate-400', border = 'border-slate-200 dark:border-[#26303d]', icon = button + ' w-8 px-0'
const money = (v: number) => v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const time = (v: string) => Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : v

export function ManagedRevaluationPanel({ context, companyName, companyActive, preview, busy, uncertain, setBusy, setUncertain, setNotice, onRefresh, onClearPreview, scopeState, pending }: {
  context: Bundle; companyName: string; companyActive: boolean; preview: Preview | null; busy: boolean; uncertain: boolean; setBusy: (v: boolean) => void; setUncertain: (v: boolean) => void; setNotice: (v: string) => void; onRefresh: () => Promise<void>; onClearPreview: () => void; scopeState: ScopeGuard; pending: MutableRefObject<object | null>
}) {
  const { canCreate, canApprove, canDelete } = usePermission()
  const [intent, setIntent] = useState<Intent | null>(null), [ack, setAck] = useState(false), [error, setError] = useState('')
  const scope = context.company_id + '\0' + context.period.id + '\0' + context.period.status
  useEffect(() => { setIntent(null); setAck(false); setError('') }, [scope])
  const writable = isTauri && companyActive && context.period.status === 'open' && !busy && !uncertain
  const futureClosed = Boolean(context.book?.source.periods.some(p => p.start_date > context.period.start_date && p.status === 'closed'))
  const active = context.batches.some(b => ['draft', 'approved'].includes(b.state))
  const allowed = (mode: Mode) => mode === 'view' || writable && (mode === 'cancel' ? canDelete('vouchers') : !futureClosed && (mode === 'create' ? canCreate('vouchers') : canApprove('vouchers')))
  const stale = (b: ManagedSummary) => context.book ? b.source_fingerprint !== context.book.fingerprint : true
  const open = async (mode: Mode, row?: ManagedSummary) => {
    if (pending.current || busy || !allowed(mode)) return
    if (mode === 'create') { if (!preview || !context.book || active || preview.input.expected_fingerprint !== context.book.fingerprint) return; setIntent({ mode, preview, detail: null }); setAck(false); setError(''); return }
    if (!row) return
    const stamp = scopeState.captureScope(); pending.current = stamp; setBusy(true); setError('')
    try {
      const detail = await invoke<Detail>('get_currency_revaluation_batch', { companyId: context.company_id, id: row.id })
      validateManagedRevaluationDetail(detail, context.company_id, context.period.id, row.id)
      if (detail.batch.version !== row.version || detail.batch.state !== row.state) throw Error('批次状态已变化，请刷新实际台账')
      if (scopeState.isCurrent(stamp)) { setIntent({ mode, detail, preview: null }); setAck(false) }
    } catch (e) { if (scopeState.isCurrent(stamp)) setError(String(e)) }
    finally { if (pending.current === stamp) pending.current = null; if (scopeState.isCurrent(stamp)) setBusy(false) }
  }
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!intent || intent.mode === 'view' || !ack || !allowed(intent.mode) || pending.current) return
    const stamp = scopeState.captureScope(); pending.current = stamp; setBusy(true); setError('')
    try {
      const mode = intent.mode
      if (mode === 'create') {
        if (!intent.preview || !context.book || active) throw Error('调汇预览已失效或本期批次已被占用')
        const created = await invoke<Detail>('create_currency_revaluation_draft', { input: { company_id: context.company_id, period_id: context.period.id, expected_preview: intent.preview } })
        validateManagedCreationReceipt(created, intent.preview, context.book, context.words)
      } else {
        if (!intent.detail) throw Error('受管批次原定义缺失')
        const command = { approve: 'approve_voucher', unapprove: 'reverse_approve_voucher', reverse: 'reverse_voucher', cancel: 'delete_voucher' }[mode]
        const receipt = await invoke(command, { id: intent.detail.batch.voucher_id, companyId: context.company_id })
        const after = await invoke<Detail>('get_currency_revaluation_batch', { companyId: context.company_id, id: intent.detail.batch.id })
        validateManagedTransitionReceipt(intent.detail, after, mode, receipt)
      }
      if (scopeState.isCurrent(stamp)) { setIntent(null); onClearPreview(); await onRefresh(); if (scopeState.isCurrent(stamp)) setNotice(labels[mode] + '完成，已重新读取实际台账。') }
    } catch (e) { if (scopeState.isCurrent(stamp)) { setError(String(e)); setUncertain(true) } }
    finally { if (pending.current === stamp) pending.current = null; if (scopeState.isCurrent(stamp)) setBusy(false) }
  }
  const actions = (b: ManagedSummary) => <div className="flex flex-wrap justify-end gap-1">
    <button type="button" className={icon} title="查看调汇批次" aria-label={'查看调汇批次 ' + b.id} disabled={busy} onClick={() => void open('view', b)}><Eye className="h-4 w-4" /></button>
    {b.state === 'draft' && <><button type="button" className={icon} title={stale(b) ? '来源已变化，须作废后重新核对' : '审核调汇凭证'} aria-label={'审核调汇 ' + b.id} disabled={!allowed('approve') || stale(b) || Boolean(b.integrity_error)} onClick={() => void open('approve', b)}><BadgeCheck className="h-4 w-4" /></button><button type="button" className={icon} title="作废调汇草稿" aria-label={'作废调汇 ' + b.id} disabled={!allowed('cancel') || Boolean(b.integrity_error)} onClick={() => void open('cancel', b)}><Trash2 className="h-4 w-4" /></button></>}
    {b.state === 'approved' && <><button type="button" className={icon} title="反审核调汇凭证" aria-label={'反审核调汇 ' + b.id} disabled={!allowed('unapprove') || Boolean(b.integrity_error)} onClick={() => void open('unapprove', b)}><Undo2 className="h-4 w-4" /></button><button type="button" className={icon} title="红冲调汇凭证" aria-label={'红冲调汇 ' + b.id} disabled={!allowed('reverse') || Boolean(b.integrity_error)} onClick={() => void open('reverse', b)}><RotateCcw className="h-4 w-4" /></button></>}
  </div>
  const stateLabel = (b: ManagedSummary) => b.integrity_error ? '原定义待核对' : managedRevaluationStates[b.state] + (b.state === 'draft' && stale(b) ? ' · 来源已变化' : b.state === 'approved' && context.book && b.post_fingerprint !== context.book.fingerprint ? ' · 审核后来源已变化' : '')
  const detail = intent?.detail, p: Preview | null = detail ? JSON.parse(detail.batch.preview_json) : intent?.preview || null
  return <section aria-label="受管调汇批次" data-operational-export-root className={'min-w-0 border-t py-4 ' + border}>
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h2 className="text-sm font-semibold">调汇批次</h2><p className={'mt-1 text-xs ' + muted}>本期 {context.batches.length} 批 · {active ? '已有待处理或已审核批次' : '无占用批次'}</p></div><div className="flex min-w-0 flex-wrap gap-2"><OperationalExportActions sourceResource="vouchers" title="期末调汇批次台账" companyName={companyName} periodLabel={context.period.end_date} exportHeaders={['原凭证', '状态', '原凭证借方', '原凭证贷方', '红字凭证', '调汇依据', '版本', '创建人', '最后经办人', '更新时间', '来源指纹']} exportRows={context.batches.map(b => [b.voucher_number, stateLabel(b), b.total_debit, b.total_credit, b.reversal_number || '', b.source_note, b.version, b.created_by, b.updated_by, b.updated_at, b.source_fingerprint])} exportColumnFormats={{ '原凭证借方': '0.00', '原凭证贷方': '0.00', '版本': '0' }} disabled={!context.batches.length || busy || uncertain || context.batches.some(b => Boolean(b.integrity_error))} onNotice={setNotice} /><button type="button" className={button + ' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'} disabled={!allowed('create') || !preview?.lines.length || !context.book || active} onClick={() => void open('create')}><FilePlus2 className="h-4 w-4" />生成调汇草稿</button></div></header>
    {error && <p role="alert" className="mt-3 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{error}</p>}
    {!context.batches.length ? <p className={'py-5 text-xs ' + muted}>暂无调汇批次。</p> : <><table className="mt-3 hidden w-full table-fixed text-left text-xs lg:table"><colgroup>{[24, 17, 13, 24, 22].map((w, i) => <col key={i} style={{ width: w + '%' }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['凭证 / 红字凭证', '状态', '原凭证金额', '调汇依据 / 经办人', '操作'].map(t => <th key={t} className={cell}>{t}</th>)}</tr></thead><tbody>{context.batches.map(b => <tr key={b.id}><td className={cell + ' [overflow-wrap:anywhere]'}><Link className="text-[#145369] underline dark:text-[#67c6df]" to={'/vouchers/detail/' + encodeURIComponent(b.voucher_id)}>{b.voucher_number}</Link>{b.reversal_voucher_id && <Link className="mt-2 block text-red-700 underline dark:text-red-300" to={'/vouchers/detail/' + encodeURIComponent(b.reversal_voucher_id)}>{b.reversal_number}</Link>}</td><td className={cell}>{stateLabel(b)}<p className={'mt-1 ' + muted}>版本 {b.version}</p></td><td className={cell + ' break-all font-mono'}>{money(b.total_debit)}</td><td className={cell + ' [overflow-wrap:anywhere]'}>{b.source_note}<p className={'mt-1 ' + muted}>{b.updated_by} · {time(b.updated_at)}</p>{b.integrity_error && <p className="mt-1 text-red-700 dark:text-red-300">{b.integrity_error}</p>}</td><td className={cell}>{actions(b)}</td></tr>)}</tbody></table><div className="mt-3 divide-y divide-slate-200 lg:hidden dark:divide-[#26303d]">{context.batches.map(b => <article className="min-w-0 py-3 text-xs" key={b.id}><div className="flex min-w-0 items-start justify-between gap-2"><div className="min-w-0"><Link className="font-semibold text-[#145369] underline [overflow-wrap:anywhere] dark:text-[#67c6df]" to={'/vouchers/detail/' + encodeURIComponent(b.voucher_id)}>{b.voucher_number}</Link><p className="mt-2 break-words">{stateLabel(b)}</p></div>{actions(b)}</div><dl className="mt-3 grid min-w-0 grid-cols-2 gap-3">{[['原凭证金额', money(b.total_debit)], ['版本', String(b.version)], ['调汇依据', b.source_note], ['经办人', b.updated_by]].map(([k, v]) => <div key={k} className="min-w-0"><dt className={muted}>{k}</dt><dd className="mt-1 [overflow-wrap:anywhere]">{v}</dd></div>)}</dl>{b.reversal_voucher_id && <Link className="mt-3 inline-block text-red-700 underline dark:text-red-300" to={'/vouchers/detail/' + encodeURIComponent(b.reversal_voucher_id)}>{b.reversal_number}</Link>}{b.integrity_error && <p className="mt-2 break-words text-red-700 dark:text-red-300">{b.integrity_error}</p>}</article>)}</div></>}
    {uncertain && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">操作结果待核对，已停止继续处理。<button type="button" className={button + ' ml-2'} disabled={busy} onClick={() => void onRefresh()}>核对实际批次</button></p>}
    {intent && p && <DocumentDialog title={labels[intent.mode]} busy={busy} onClose={() => { if (!busy) setIntent(null) }} width="max-w-4xl"><div className="min-w-0 p-4 text-xs">
      <dl className="grid min-w-0 grid-cols-2 gap-4">{[['原凭证',detail?.journal.voucher.voucher_number||'待编号草稿'],['状态',detail?managedRevaluationStates[detail.batch.state]:'尚未制证'],['调汇日期',p.input.voucher_date],['借贷合计（各）',money(p.total_debit)],['依据',p.input.source],['实际经办人',detail?.batch.updated_by||'以实际登录会话记录']].map(([k,v])=><div className="min-w-0" key={k}><dt className={muted}>{k}</dt><dd className="mt-1 [overflow-wrap:anywhere]">{v}</dd></div>)}</dl>
      {detail?<><ManagedRevaluationEntries detail={detail} companyName={companyName} onNotice={setNotice}/>{detail.reversal&&<ManagedRevaluationEntries detail={detail} red companyName={companyName} onNotice={setNotice}/>}</>:<section aria-label="制证前逐组核对" className="mt-4 divide-y divide-slate-200 dark:divide-[#26303d]">{p.positions.map(r=><article key={r.position_key} className="min-w-0 py-3"><h3 className="font-semibold [overflow-wrap:anywhere]">{r.account_code} · {context.book?.source.currencies.find(c=>c.id===r.currency_id)?.code||r.currency_id}</h3><p className={'mt-1 [overflow-wrap:anywhere] '+muted}>{r.auxiliary_items.map(a=>{const item=context.book?.source.items.find(i=>i.id===a.auxiliary_item_id&&i.category_id===a.auxiliary_category_id);return item?item.code+' · '+item.name:'辅助项目待核对 '+a.auxiliary_item_id}).join(' / ')||'无辅助项目'}</p><dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">{[['原币余额',r.original_balance.toLocaleString('zh-CN',{maximumFractionDigits:6})],['本币账面',money(r.base_balance)],['折算目标',money(r.adjusted_balance)],['本币差额',money(r.difference)]].map(([k,v])=><div className="min-w-0" key={k}><dt className={muted}>{k}</dt><dd className="mt-1 break-all font-mono">{v}</dd></div>)}</dl></article>)}</section>}
      {intent.mode==='view'&&detail?<details className="mt-4"><summary className="cursor-pointer">创建时核对指纹</summary><p className="mt-2 break-all font-mono">{detail.batch.source_fingerprint}</p><p className="mt-2 break-all font-mono">{detail.batch.plan_fingerprint}</p></details>:<form aria-label={labels[intent.mode]+'确认'} className={'mt-4 border-t pt-4 '+border} onSubmit={e=>void save(e)}><label className="flex min-w-0 items-start gap-2"><input type="checkbox" checked={ack} disabled={busy||uncertain} onChange={e=>setAck(e.target.checked)}/>{confirmations[intent.mode]}</label>{error&&<p role="alert" className="mt-3 text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{error}</p>}{uncertain&&<button type="button" className={button+' mt-3'} disabled={busy} onClick={()=>void onRefresh()}>核对实际批次</button>}<footer className="mt-5 flex flex-wrap justify-end gap-2"><button type="button" className={button} disabled={busy} onClick={()=>setIntent(null)}>取消</button><button type="submit" className={button+' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'} disabled={!ack||!allowed(intent.mode)}>{busy?'处理中':'确认'+labels[intent.mode]}</button></footer></form>}
    </div></DocumentDialog>}
  </section>
}
