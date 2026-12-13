import { Calculator, Eye, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { documentButton as button, documentInput as input, documentCell as cell } from '../../components/operations/DocumentWorkspaceParts'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { readValuationPreviewContext, validateValuationContext } from '../../lib/currencyValuationWorkflow.js'
import { revaluationPreviewInput, validateRevaluationPreviewReceipt, validateRevaluationWords } from '../../lib/currencyRevaluationWorkflow.js'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { validateManagedRevaluationContext } from '../../lib/currencyRevaluationManagedWorkflow.js'
import { ManagedRevaluationPanel, type ManagedSummary } from './ManagedRevaluationPanel'
import type { AccountCode } from '../../stores/accountStore'
import { useCompanyStore } from '../../stores/companyStore'
import type { Currency } from '../../stores/currencyStore'
import { usePeriodStore, type AccountingPeriod } from '../../stores/periodStore'

type Selection = { auxiliary_category_id: string; auxiliary_item_id: string }
type Word = { id: string; company_id: string; word_code: string; word_name: string; is_enabled: number }
type Position = { key: string; account_code: string; currency_id: string | null; auxiliary_items: Selection[]; original_balance: number | null; base_balance: number; adjusted_balance: number | null; difference: number | null; status: string; issues: string[]; sources: { kind: string; id: string; voucher_id?: string | null; voucher_number?: string | null; period_id: string; original_amount: number | null; base_amount: number }[] }
export type Book = { source: { company_id: string; period: AccountingPeriod; periods: AccountingPeriod[]; accounts: AccountCode[]; currencies: Currency[]; links: { company_id: string; account_code: string; auxiliary_category_id: string; is_required: number }[]; categories: { id: string; company_id: string; name: string }[]; items: { id: string; company_id: string; category_id: string; code: string; name: string; is_enabled: number }[] }; positions: Position[]; fingerprint: string; checked_at: string; issues: string[] }
type Draft = { wordId: string; offsetAccountCode: string; offsetAuxiliaryItems: Selection[]; source: string; acknowledgeManual: boolean }
type Line = { line_num: number; position_key: string; role: string; account_code: string; account_name: string; auxiliary_items: Selection[]; direction: string; amount: number; carrying_currency_id: string | null; original_quantity_change: number | null }
export type Preview = { input: { expected_fingerprint: string; source: string; voucher_date: string }; word: Word; lines: Line[]; positions: { position_key: string;account_code:string;currency_id:string;auxiliary_items:Selection[];original_balance:number;base_balance:number;adjusted_balance:number;difference:number }[]; exclusions: { position_key: string; account_code: string; currency_id: string | null; status: string; auxiliary_items: Selection[] }[]; total_debit: number; total_credit: number; status: string; plan_fingerprint: string; checked_at: string }
export type Bundle = { company_id: string; period: AccountingPeriod; book: Book | null; words: Word[]; source_error: string | null; batches: ManagedSummary[] }
type Log = { id: string; company_id: string; module_name: string; action: string; operator: string; created_at: string; detail: string | null }
const emptyDraft = (): Draft => ({ wordId: '', offsetAccountCode: '', offsetAuxiliaryItems: [], source: '', acknowledgeManual: false })
const muted = 'text-slate-600 dark:text-slate-400', border = 'border-slate-200 dark:border-[#26303d]', icon = button + ' w-8 px-0'
const statuses: Record<string, string> = { ready: '差额待复核', blocked: '来源待核对', base: '本位币部分', excluded: '历史成本不重估', no_change: '无调汇差额', manual: '专项处理，不纳入' }
const number = (n: number | null | undefined, places = 2) => n == null ? '待核对' : n.toLocaleString('zh-CN', { minimumFractionDigits: places === 2 ? 2 : 0, maximumFractionDigits: places })

export function CurrencyRevaluationWorkspace() {
  const companyId = useCompanyStore(s => s.selectedCompanyId), company = useCompanyStore(s => s.companies.find(c => c.id === s.selectedCompanyId))
  const periodId = usePeriodStore(s => s.currentPeriodId), periods = usePeriodStore(s => s.periods), period = periods.find(p => p.company_id === companyId && p.id === periodId)
  const scope = (companyId || '') + '\0' + (periodId || '') + '\0' + period?.status
  const state = useScopedCollection<Bundle>(scope, async () => {
    if (!companyId || !periodId || !company || !period) throw new Error('请选择账套和账期')
    if (isTauri) return [validateManagedRevaluationContext(await invoke<Bundle>('get_currency_revaluation_context', { companyId, periodId }), companyId, periodId)]
    const book = await readValuationPreviewContext(localStorage, { company, period, periods, accounts: await invoke<AccountCode[]>('get_account_codes', { companyId }), currencies: await invoke<Currency[]>('get_currencies', { companyId }) })
    validateValuationContext(book, companyId, periodId)
    const words = validateRevaluationWords(await invoke<Word[]>('get_voucher_words', { companyId }), companyId)
    return [{ company_id: companyId, period, book, words, source_error: null, batches: [] }]
  }, Boolean(company && period))
  const book = state.rows[0]?.book, words = state.rows[0]?.words || []
  const [draft, setDraft] = useState<Draft>(emptyDraft), [preview, setPreview] = useState<Preview | null>(null), [traceKey, setTraceKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [rules, setRules] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const pending = useRef<object | null>(null)
  useEffect(() => { setDraft(emptyDraft()); setPreview(null); setTraceKey(null); setBusy(false); setUncertain(false); setRules(false); setError(''); setNotice(''); pending.current = null }, [scope])
  const logs = useScopedCollection<Log>(scope + '\0logs', async () => {
    if (!isTauri) return []
    const rows = await invoke<Log[]>('get_operation_audit_logs', { companyId, moduleName: '期末调汇', limit: 100 })
    if (!Array.isArray(rows) || rows.some(r => r.company_id !== companyId || r.module_name !== '期末调汇')) throw new Error('调汇日志归属无效')
    return rows
  }, rules && Boolean(companyId))
  const ready = Boolean(state.ready && book), closed = Boolean(book && (book.source.period.status !== 'open' || book.source.periods.some(p => p.status === 'closed' && p.start_date > book.source.period.start_date)))
  const eligible = Boolean(isTauri && ready && !closed && company?.is_active !== 0 && !company?.is_deleted && !busy && !uncertain)
  const account = (code: string) => book?.source.accounts.find(a => a.code === code)
  const currency = (id: string | null) => id ? book?.source.currencies.find(c => c.id === id)?.code || id : '本币'
  const auxiliary = (items: Selection[]) => items.map(a => { const c = book?.source.categories.find(c => c.id === a.auxiliary_category_id), i = book?.source.items.find(i => i.id === a.auxiliary_item_id); return (c?.name || a.auxiliary_category_id) + '：' + (i ? i.code + ' ' + i.name : a.auxiliary_item_id) }).join(' / ') || '无辅助项目'
  const trace = book?.positions.find(p => p.key === traceKey), sourceProblems = book ? [...book.issues, ...book.positions.flatMap(p => p.issues.map(e => p.account_code + ' · ' + currency(p.currency_id) + ' · ' + e))] : []
  const targetLinks = book?.source.links.filter(l => l.account_code === draft.offsetAccountCode) || []
  const staleAuxiliary = Boolean(book && draft.offsetAuxiliaryItems.some(a => !targetLinks.some(l => l.auxiliary_category_id === a.auxiliary_category_id) || !book.source.items.some(i => i.id === a.auxiliary_item_id && i.category_id === a.auxiliary_category_id && i.is_enabled === 1)))
  const change = (patch: Partial<Draft>) => { setDraft(d => ({ ...d, ...patch })); setPreview(null); setError(''); setNotice('') }
  const refresh = async () => { setPreview(null); setTraceKey(null); setError(''); setNotice(''); const stamp = state.captureScope(); await state.refresh(); if (state.isCurrent(stamp)) setUncertain(false) }
  const calculate = async (e: FormEvent) => {
    e.preventDefault()
    if (!eligible || !book || pending.current) return
    const stamp = state.captureScope(); pending.current = stamp; setBusy(true); setError(''); setNotice(''); setPreview(null)
    try {
      const input = revaluationPreviewInput(draft, book, words)
      const result = await invoke<Preview>('preview_currency_revaluation', { input })
      validateRevaluationPreviewReceipt(result, input, book, words)
      if (state.isCurrent(stamp)) setPreview(result)
    } catch (failure) { if (state.isCurrent(stamp)) { setError(String(failure)); if (String(failure).includes('回读不一致')) setUncertain(true) } }
    finally { if (pending.current === stamp) pending.current = null; if (state.isCurrent(stamp)) setBusy(false) }
  }
  const exportHeaders = ['行号', '分录性质', '科目编码', '科目名称', '辅助组合', '归属币种', '借方金额', '贷方金额', '原币数量变动', '调汇日期', '调汇依据', '来源指纹', '预览指纹']
  const exportRows = preview?.lines.map(l => [l.line_num, l.role === 'carrying' ? '本币账面调整' : '损益对方', l.account_code, l.account_name, auxiliary(l.auxiliary_items), l.carrying_currency_id ? currency(l.carrying_currency_id) : '', l.direction === 'debit' ? l.amount : '', l.direction === 'credit' ? l.amount : '', l.original_quantity_change ?? '', preview.input.voucher_date, preview.input.source, preview.input.expected_fingerprint, preview.plan_fingerprint]) || []
  const sourceAction = (key: string) => <button type="button" className={icon} aria-label={'查看调汇来源 ' + key} title="查看调汇来源" onClick={() => setTraceKey(key)}><Eye className="h-4 w-4" /></button>
  return <section data-operational-export-root className="min-h-full min-w-0 bg-white p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <header className={'flex min-w-0 flex-wrap items-start justify-between gap-3 border-b pb-3 ' + border}>
      <div className="min-w-0"><h1 className="text-base font-semibold">期末调汇</h1><p className={'mt-1 text-xs [overflow-wrap:anywhere] ' + muted}>{company?.name || '未选择账套'} · {period?.end_date || '未选择账期'}{closed ? ' · 历史只读' : ''}</p></div>
      <div className="flex min-w-0 flex-wrap gap-2"><OperationalExportActions sourceResource="vouchers" key={preview?.plan_fingerprint || scope} title="期末调汇待复核分录（未过账）" companyName={company?.name} periodLabel={period?.end_date} exportHeaders={exportHeaders} exportRows={exportRows} exportColumnFormats={{ '借方金额': '0.00', '贷方金额': '0.00', '原币数量变动': '0.######' }} disabled={!ready || !preview?.lines.length || busy || uncertain} onNotice={setNotice} /><button type="button" className={icon} aria-label="刷新调汇来源" title="刷新调汇来源" disabled={busy} onClick={() => void refresh()}><RefreshCw className="h-4 w-4" /></button><button type="button" className={button} onClick={() => setRules(true)}><SlidersHorizontal className="h-4 w-4" />规则与日志</button></div>
    </header>
    <nav aria-label="币种核算视图" className={'flex flex-wrap gap-2 border-b py-3 ' + border}>{[['', '币种目录'], ['closing', '期末汇率'], ['monetary', '项目口径'], ['valuation', '累计余额'], ['attributions', '调整归属'], ['revaluation', '期末调汇']].map(([key, text]) => <Link key={key} aria-current={key === 'revaluation' ? 'page' : undefined} className={button + (key === 'revaluation' ? ' text-[#145369] dark:text-[#67c6df]' : '')} to={'/settings/currencies' + (key ? '?view=' + key : '')}>{text}</Link>)}</nav>
    {!company || !period ? <p className="py-6 text-sm">请选择账套和账期。</p> : state.loading ? <p role="status" className={'py-6 text-sm ' + muted}>读取调汇来源…</p> : null}
    {state.error && <p role="alert" className="py-3 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{state.error}</p>}
    {state.rows[0]?.source_error && <p role="alert" className="py-3 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{state.rows[0].source_error}</p>}
    {notice && <p role="status" className="py-3 text-xs [overflow-wrap:anywhere]">{notice}</p>}
    {book && <>
      <dl className={'grid grid-cols-2 gap-3 border-b py-3 text-xs sm:grid-cols-4 ' + border}>{[['核对项目', String(book.positions.length)], ['损益调汇', String(book.positions.filter(p => p.status === 'ready').length)], ['专项处理', String(book.positions.filter(p => p.status === 'manual').length)], ['来源核对', sourceProblems.length ? '待核对 ' + sourceProblems.length + ' 项' : '已核对']].map(([k, v]) => <div key={k} className="min-w-0"><dt className={muted}>{k}</dt><dd className="mt-1 break-words font-semibold">{v}</dd></div>)}</dl>
      {!isTauri && <p role="status" className="py-3 text-xs text-amber-800 dark:text-amber-200">浏览器缺少完整正式账簿控制，调汇须在桌面账簿复核。</p>}
      {sourceProblems.length > 0 && <details className={'border-b py-3 text-xs ' + border} open><summary className="cursor-pointer font-semibold text-amber-800 dark:text-amber-200">来源待核对</summary><ul className="mt-2 space-y-2">{[...new Set(sourceProblems)].map((p, i) => <li key={i} className="[overflow-wrap:anywhere]">{p}</li>)}</ul><Link className="mt-3 inline-block text-[#145369] underline dark:text-[#67c6df]" to="/settings/currencies?view=valuation">累计余额核对</Link></details>}
      <form aria-label="期末调汇条件" onSubmit={e => void calculate(e)} className={'border-b py-4 ' + border}>
        <fieldset disabled={!eligible} className="grid min-w-0 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
          <label className="min-w-0">凭证字<select aria-label="调汇凭证字" required className={input + ' mt-1'} value={draft.wordId} onChange={e => change({ wordId: e.target.value })}><option value="">请选择</option>{words.filter(w => w.is_enabled === 1).map(w => <option key={w.id} value={w.id}>{w.word_code} · {w.word_name}</option>)}</select></label>
          <div className="min-w-0">损益对方科目<VoucherAccountCombobox compact label="调汇损益科目" value={draft.offsetAccountCode} options={book.source.accounts.filter(a => ['expense', 'income', 'revenue'].includes(a.account_type) && a.is_enabled === 1 && a.is_detail === 1 && a.has_quantity === 0 && !book.source.accounts.some(r => r.parent_code === a.code))} onChange={code => change({ offsetAccountCode: code, offsetAuxiliaryItems: [] })} /></div>
          <div className="min-w-0"><span className={muted}>调汇日期</span><p className="mt-3 font-mono">{book.source.period.end_date}</p></div>
          {targetLinks.map(l => <div key={l.auxiliary_category_id} className="min-w-0">{book.source.categories.find(c => c.id === l.auxiliary_category_id)?.name || l.auxiliary_category_id}{l.is_required === 1 ? '（必填）' : '（选填）'}<VoucherAccountCombobox compact label={'调汇对方辅助 ' + l.auxiliary_category_id} value={draft.offsetAuxiliaryItems.find(a => a.auxiliary_category_id === l.auxiliary_category_id)?.auxiliary_item_id || ''} options={book.source.items.filter(i => i.category_id === l.auxiliary_category_id && i.is_enabled === 1).map(i => ({ code: i.id, displayCode: i.code, name: i.name }))} onChange={id => change({ offsetAuxiliaryItems: draft.offsetAuxiliaryItems.filter(a => a.auxiliary_category_id !== l.auxiliary_category_id).concat(id ? [{ auxiliary_category_id: l.auxiliary_category_id, auxiliary_item_id: id }] : []) })} /></div>)}
          <label className="min-w-0 sm:col-span-2 lg:col-span-3">调汇依据<input aria-label="调汇依据" required maxLength={200} value={draft.source} onChange={e => change({ source: e.target.value })} className={input + ' mt-1'} /></label>
          {book.positions.some(p => p.status === 'manual') && <label className="flex min-w-0 items-start gap-2 sm:col-span-2 lg:col-span-3"><input type="checkbox" checked={draft.acknowledgeManual} onChange={e => change({ acknowledgeManual: e.target.checked })} />确认专项计量项目不纳入本次损益调汇，另行复核处理</label>}
        </fieldset>
        {staleAuxiliary && <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 text-xs text-amber-800 dark:text-amber-200"><span>损益辅助关联或项目已变化，原选择待重新确认。</span><button type="button" className={button} disabled={!eligible} onClick={() => change({ offsetAuxiliaryItems: [] })}>重新确认辅助项目</button></div>}
        {error && <p role="alert" className="mt-3 text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-300">{error}</p>}
        {uncertain && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">预览回读待核对。<button type="button" className={button + ' ml-2'} onClick={() => void refresh()}>重新读取实际来源</button></p>}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className={'text-xs ' + muted}>当前试算未制证</p><button type="submit" className={button + ' bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white'} disabled={!eligible || sourceProblems.length > 0}><Calculator className="h-4 w-4" />{busy ? '核对中' : '预览调汇分录'}</button></div>
      </form>
      {preview && <section aria-label="调汇待复核分录" className="min-w-0 py-4">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h2 className="text-sm font-semibold">{preview.lines.length ? '待复核分录' : preview.status === 'manual_only' ? '仅有专项处理项目' : '无损益调汇差额'}</h2><p className={'mt-1 text-xs [overflow-wrap:anywhere] ' + muted}>{preview.word.word_name} · {preview.input.voucher_date} · {preview.checked_at}</p></div><dl className="grid grid-cols-2 gap-6 text-xs">{[['借方合计', preview.total_debit], ['贷方合计', preview.total_credit]].map(([k, v]) => <div key={k} className="min-w-0"><dt className={muted}>{k}</dt><dd className="mt-1 break-all font-mono">{number(Number(v))}</dd></div>)}</dl></div>
        {preview.lines.length > 0 && <><table className="mt-3 hidden w-full table-fixed text-left text-xs lg:table"><colgroup>{[5, 31, 12, 15, 15, 14, 8].map((w, i) => <col key={i} style={{ width: w + '%' }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['行', '科目 / 辅助项目', '归属币种', '借方金额', '贷方金额', '原币数量变动', '依据'].map(t => <th key={t} className={cell}>{t}</th>)}</tr></thead><tbody>{preview.lines.map(l => <tr key={l.line_num}><td className={cell}>{l.line_num}</td><td className={cell + ' [overflow-wrap:anywhere]'}>{l.account_code} · {l.account_name}<p className={'mt-1 ' + muted}>{auxiliary(l.auxiliary_items)}</p><p className={'mt-1 ' + muted}>{l.role === 'carrying' ? '本币账面调整' : '损益对方'}</p></td><td className={cell + ' break-all'}>{currency(l.carrying_currency_id)}</td><td className={cell + ' break-all font-mono'}>{l.direction === 'debit' ? number(l.amount) : '—'}</td><td className={cell + ' break-all font-mono'}>{l.direction === 'credit' ? number(l.amount) : '—'}</td><td className={cell}>{l.original_quantity_change === 0 ? '0（不变）' : '不适用'}</td><td className={cell}>{sourceAction(l.position_key)}</td></tr>)}</tbody></table><div className="mt-3 divide-y divide-slate-200 lg:hidden dark:divide-[#26303d]">{preview.lines.map(l => <article key={l.line_num} className="min-w-0 py-3 text-xs"><div className="flex min-w-0 items-start justify-between gap-2"><div className="min-w-0"><h3 className="font-semibold [overflow-wrap:anywhere]">{l.line_num} · {l.account_code} · {l.account_name}</h3><p className={'mt-1 [overflow-wrap:anywhere] ' + muted}>{auxiliary(l.auxiliary_items)}</p></div>{sourceAction(l.position_key)}</div><dl className="mt-3 grid min-w-0 grid-cols-2 gap-3">{[['分录性质', l.role === 'carrying' ? '本币账面调整' : '损益对方'], ['归属币种', currency(l.carrying_currency_id)], [l.direction === 'debit' ? '借方金额' : '贷方金额', number(l.amount)], ['原币数量变动', l.original_quantity_change === 0 ? '0（不变）' : '不适用']].map(([k, v]) => <div key={k} className="min-w-0"><dt className={muted}>{k}</dt><dd className="mt-1 break-all">{v}</dd></div>)}</dl></article>)}</div></>}
        <details className="mt-4 text-xs"><summary className="cursor-pointer">不纳入项目（{preview.exclusions.length}）</summary><ul className="mt-3 divide-y divide-slate-200 dark:divide-[#26303d]">{preview.exclusions.map(e => <li key={e.position_key} className="flex min-w-0 items-start justify-between gap-2 py-3"><div className="min-w-0 [overflow-wrap:anywhere]">{e.account_code} · {account(e.account_code)?.name} · {currency(e.currency_id)}<p className={'mt-1 ' + muted}>{auxiliary(e.auxiliary_items)} · {statuses[e.status]}</p></div>{sourceAction(e.position_key)}</li>)}</ul></details>
        <details className="mt-4 text-xs"><summary className="cursor-pointer">来源与预览指纹</summary><p className="mt-2 break-all font-mono">{preview.input.expected_fingerprint}</p><p className="mt-2 break-all font-mono">{preview.plan_fingerprint}</p></details>
      </section>}
    </>}
    {trace && book && <DocumentDialog title="调汇取数依据" onClose={() => setTraceKey(null)} width="max-w-4xl"><div className="min-w-0 p-4 text-xs"><h2 className="font-semibold [overflow-wrap:anywhere]">{trace.account_code} · {account(trace.account_code)?.name} · {currency(trace.currency_id)}</h2><p className={'mt-2 [overflow-wrap:anywhere] ' + muted}>{auxiliary(trace.auxiliary_items)}</p><dl className="mt-4 grid min-w-0 grid-cols-2 gap-4">{[['累计原币', number(trace.original_balance, 6)], ['本币账面', number(trace.base_balance)], ['期末折算', trace.adjusted_balance == null ? '不适用 / 待核对' : number(trace.adjusted_balance)], ['差额', trace.difference == null ? '不适用 / 待核对' : number(trace.difference)]].map(([k, v]) => <div key={k} className="min-w-0"><dt className={muted}>{k}</dt><dd className="mt-1 break-all font-mono">{v}</dd></div>)}</dl><ol className="mt-4 divide-y divide-slate-200 dark:divide-[#26303d]">{trace.sources.map((s, i) => <li key={s.id + i} className="min-w-0 py-3"><p className="[overflow-wrap:anywhere]">{s.voucher_number || (s.kind === 'zero_opening' ? '明确零额来源' : '外币期初')} · {book.source.periods.find(p => p.id === s.period_id)?.start_date.slice(0, 7)}</p><p className={'mt-2 break-all ' + muted}>原币 {number(s.original_amount, 6)} · 本币 {number(s.base_amount)}</p>{s.voucher_id && <Link className="mt-2 inline-block text-[#145369] underline dark:text-[#67c6df]" to={'/vouchers/detail/' + encodeURIComponent(s.voucher_id)}>查看原凭证</Link>}</li>)}</ol></div></DocumentDialog>}
    {rules && <DocumentDialog title="规则与日志" onClose={() => setRules(false)} width="max-w-3xl"><div className="min-w-0 p-4 text-xs"><h2 className="font-semibold">期末调汇口径</h2><ul className={'mt-3 list-disc space-y-2 pl-4 ' + muted}><li>货币性资产、负债的损益差额逐科目、币种及完整辅助组合保留，不跨币种抵销。</li><li>本币账面调整不改变原币数量。纯本币分录不能填造零原币交易或使用默认汇率倒算。</li><li>历史成本不重估；专项计量明确排除并另行复核。缺失来源及未核对余额不视为零。</li><li>预览不等于制证、审核或过账。</li></ul><h2 className="mt-5 font-semibold">操作日志</h2>{logs.error ? <p role="alert" className="mt-3 text-red-700 dark:text-red-300">{logs.error}</p> : logs.loading ? <p className="mt-3">读取日志…</p> : !logs.rows.length ? <p className={'mt-3 ' + muted}>暂无操作记录。</p> : <ol className="mt-3 divide-y divide-slate-200 dark:divide-[#26303d]">{logs.rows.map(l => <li className="min-w-0 py-3" key={l.id}><strong>{l.action}</strong><p className={'mt-2 [overflow-wrap:anywhere] ' + muted}>{l.operator} · {l.created_at}</p><details className="mt-2"><summary className="cursor-pointer">原始记录</summary><pre className="mt-2 whitespace-pre-wrap break-all">{l.detail || '未记录'}</pre></details></li>)}</ol>}</div></DocumentDialog>}
    {state.ready && state.rows[0] && <ManagedRevaluationPanel context={state.rows[0]} companyName={company?.name || ''} companyActive={Boolean(company && company.is_active !== 0 && !company.is_deleted)} preview={preview} busy={busy} uncertain={uncertain} setBusy={setBusy} setUncertain={setUncertain} setNotice={setNotice} onRefresh={refresh} onClearPreview={() => setPreview(null)} scopeState={state} pending={pending} />}
  </section>
}
