import { BookOpenCheck, Copy, Eye, FilePlus2, Pencil, Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { assertReportItemCurrent, cloneReportFormulaPreview, formulaAccountSupported, readReportFormulaData, readReportFormulaNotes, reportFormulaTerms, reportItemDraft, reportItemInput, reportMeasures, saveReportFormulaPreview } from '../../lib/reportFormulaWorkflow'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore } from '../../stores/companyStore'
import type { ReportItem, ReportTemplate } from '../../stores/reportTemplateStore'

type Draft = ReturnType<typeof reportItemDraft>
type Editor = { kind: 'edit' | 'delete' | 'clone'; item?: ReportItem }
type FormulaNote = { id: string; action: string; operator: string; created_at: string; before: Partial<ReportItem & ReportTemplate> | null; after: Partial<ReportItem & ReportTemplate> | null }
const field = 'mt-1 min-h-9 w-full min-w-0 border border-slate-300 bg-white px-2 text-sm outline-none focus:border-[#145369] dark:focus:border-[#67c6df] dark:border-[#2e3a4a] dark:bg-[#0e131a] dark:text-slate-100'
const buttonBase = 'inline-flex min-h-8 items-center justify-center gap-1 border px-2 text-xs disabled:opacity-40'
const button = buttonBase + ' border-slate-300 dark:border-[#2e3a4a]'
const primaryButton = buttonBase + ' border-[#145369] bg-[#145369] text-white hover:bg-[#0f4052] dark:border-[#1a6780] dark:bg-[#1a6780] dark:hover:bg-[#1f7894]'
const iconButton = button + ' h-8 w-8 shrink-0 px-0'
const border = 'border-slate-200 dark:border-[#2e3a4a]'
const muted = 'text-slate-600 dark:text-slate-400'
const systems = { enterprise: '企业会计准则', small_enterprise: '小企业会计准则', non_profit: '民间非营利组织会计制度', cooperative: '农民专业合作社会计制度' }
const reportPaths = { balance_sheet: '/reports/balance-sheet', income_statement: '/reports/income-statement', cash_flow: '/reports/cash-flow', equity_change: '/reports/equity-change' }
const order = (a: ReportItem, b: ReportItem) => a.sort_order - b.sort_order || a.item_code.localeCompare(b.item_code) || a.id.localeCompare(b.id)

export function ReportFormulaWorkspace() {
  const navigate = useNavigate()
  const companyId = useCompanyStore(state => state.selectedCompanyId) || ''
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const accountingSystem = company?.accounting_system || ''
  const scope = { companyId, accountingSystem }
  const preview = { preview: !isTauri, storage: typeof window === 'undefined' ? undefined : window.localStorage }
  const data = useScopedCollection(companyId + ':' + accountingSystem, async () => [await readReportFormulaData(scope, invoke, preview)], Boolean(companyId && accountingSystem))
  const { templates = [], items = [], accounts = [] } = data.rows[0] || {}
  const [templateId, setTemplateId] = useState(''), [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(20)
  const [view, setView] = useState<ReportItem | null>(null), [editor, setEditor] = useState<Editor | null>(null)
  const [draft, setDraft] = useState<Draft>(() => reportItemDraft(null)), [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [formError, setFormError] = useState('')
  const [measure, setMeasure] = useState(''), [operator, setOperator] = useState(1), [accountCode, setAccountCode] = useState('')
  const [rulesOpen, setRulesOpen] = useState(false), [logView, setLogView] = useState<any>(null)
  const activeTemplate: ReportTemplate | undefined = templates.find(row => row.id === templateId) || templates.find(row => row.company_id === companyId) || templates[0]
  const isSystemTemplate = activeTemplate?.is_system === 1
  const selection = useRef({ key: '' })
  const selectionKey = companyId + ':' + accountingSystem + ':' + (activeTemplate?.id || '')
  if (selection.current.key !== selectionKey) selection.current = { key: selectionKey }
  useEffect(() => { setTemplateId(''); setKeyword(''); setPage(1); setEditor(null); setView(null); setRulesOpen(false); setLogView(null); setNotice(''); setBusy(false) }, [companyId, accountingSystem])
  useEffect(() => { setEditor(null); setView(null); setLogView(null); setBusy(false); setPage(1) }, [activeTemplate?.id])
  const currentItems = items.filter(row => row.template_id === activeTemplate?.id).sort(order)
  const filtered = currentItems.filter(row => [row.item_code, row.line_number, row.item_name, row.formula].join(' ').toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase()))
  const paged = paginateOperationalRows<ReportItem>(filtered, page, pageSize)
  const custom = templates.find(row => row.company_id === companyId && row.report_type === activeTemplate?.report_type)
  const logs = useScopedCollection<FormulaNote>(companyId + ':' + (activeTemplate?.id || ''), async () => await readReportFormulaNotes(scope, activeTemplate, invoke) as FormulaNote[], Boolean(rulesOpen && isTauri && activeTemplate))
  const exportHeaders = ['模板名称', '会计准则', '模板属性', '项目编码', '行次', '项目名称', '层级', '排序', '上级项目ID', '汇总项目', '汇总方向', '取数方式', '科目公式', '状态']
  const exportRows = filtered.map(row => [activeTemplate.template_name, systems[accountingSystem] || accountingSystem, isSystemTemplate ? '系统标准' : '账套自定义', row.item_code, row.line_number || '', row.item_name, row.item_level, row.sort_order, row.parent_id || '', row.is_total === 1 ? '是' : '否', row.calculation_sign === -1 ? '减项' : '加项', row.formula === null ? '无科目公式' : '科目公式', row.formula ?? '', row.is_enabled === 1 ? '启用' : '停用'])
  const stamp = data.captureScope(), selectedStamp = selection.current
  const active = () => data.isCurrent(stamp) && selection.current === selectedStamp
  const openEditor = (kind: Editor['kind'], item?: ReportItem) => {
    setEditor({ kind, item }); setFormError(''); setAck(false); setAccountCode(''); setMeasure(''); setOperator(1)
    setDraft(item ? reportItemDraft(item) : { ...reportItemDraft(null), sortOrder: String(Math.max(0, ...currentItems.map(row => row.sort_order)) + 10), formulaMode: 'formula' })
  }
  const close = () => { setEditor(null); setFormError('') }
  const addTerm = (event: React.MouseEvent<HTMLButtonElement>) => {
    const control = event.currentTarget.closest('form')?.querySelector<HTMLInputElement>('input[role="combobox"]')
    if (!control?.reportValidity() || !accounts.some(row => row.code === accountCode && row.is_enabled === 1) || !formulaAccountSupported(accountCode)) return
    const token = (measure ? measure + ':' : '') + accountCode
    setDraft(current => ({ ...current, formula: current.formula.trim() + (current.formula.trim() ? operator === -1 ? '-' : '+' : operator === -1 ? '-' : '') + token }))
  }
  const persist = async (event: FormEvent) => {
    event.preventDefault()
    if (!editor || !activeTemplate || !data.ready || busy || !ack) return
    const capturedScope = data.captureScope(), capturedSelection = selection.current
    const current = () => data.isCurrent(capturedScope) && selection.current === capturedSelection
    const template = activeTemplate, original = editor.item, kind = editor.kind
    setBusy(true); setFormError('')
    try {
      const fresh = await readReportFormulaData(scope, invoke, preview)
      if (!current()) return
      const freshTemplate = fresh.templates.find(row => row.id === template.id)
      assertReportItemCurrent(template, freshTemplate)
      if (kind === 'clone') {
        const sourceItems = fresh.items.filter(row => row.template_id === template.id)
        if (JSON.stringify([...sourceItems].sort(order)) !== JSON.stringify([...currentItems].sort(order))) throw new Error('源报表项目已发生变化，请重新复核')
        const copied = isTauri ? await invoke<ReportTemplate>('clone_report_template_for_company', { companyId, templateId: template.id, expectedTemplate: template, expectedItems: sourceItems }) : cloneReportFormulaPreview(window.localStorage, scope, template, sourceItems)
        if (!copied?.id || copied.company_id !== companyId || copied.accounting_system !== accountingSystem || copied.report_type !== template.report_type || copied.is_system !== 0 || copied.is_statutory !== 0) throw new Error('账套模板复制回读不一致，请刷新核对')
        if (!current()) return
        setEditor(null); setBusy(false); setTemplateId(copied.id); setNotice('账套模板已就绪。'); await data.refresh(); return
      }
      if (original) assertReportItemCurrent(original, fresh.items.find(row => row.id === original.id))
      if (kind === 'delete') {
        if (isTauri) await invoke('delete_report_item', { companyId, id: original.id, expectedItem: original })
        else saveReportFormulaPreview(window.localStorage, scope, template, null, original)
      } else {
        const input = reportItemInput(draft, freshTemplate, fresh.items, fresh.accounts, scope, original)
        if (isTauri) {
          const saved = original ? await invoke<ReportItem>('update_report_item', { companyId, input }) : await invoke<ReportItem>('create_report_item', { companyId, templateId: template.id, itemCode: input.item_code, itemName: input.item_name, itemLevel: input.item_level, parentId: input.parent_id, sortOrder: input.sort_order, isTotal: input.is_total, isEnabled: input.is_enabled, formula: input.formula, lineNumber: input.line_number, calculationSign: input.calculation_sign })
          if (!saved?.id || saved.template_id !== template.id || original && saved.id !== original.id || saved.item_code !== input.item_code || saved.item_name !== input.item_name || saved.item_level !== input.item_level || saved.sort_order !== input.sort_order || saved.is_total !== input.is_total || saved.calculation_sign !== input.calculation_sign || (saved.line_number ?? '') !== input.line_number || (saved.formula ?? '') !== input.formula || (saved.parent_id ?? null) !== input.parent_id || saved.is_enabled !== input.is_enabled) throw new Error('项目保存回读不一致，请刷新核对')
        } else {
          const { expected_item, id, ...definition } = input
          saveReportFormulaPreview(window.localStorage, scope, template, { ...original, ...definition, id: original?.id || crypto.randomUUID(), template_id: template.id, company_id: companyId, formula: input.formula || null, line_number: input.line_number || null }, original)
        }
      }
      if (!current()) return
      setEditor(null); setBusy(false); setNotice(kind === 'delete' ? '项目已删除。' : '项目已保存。')
      await data.refresh()
    } catch (failure) { if (current()) { setFormError(String(failure)); setBusy(false) } }
  }
  return <div className="min-h-full min-w-0 bg-white p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100" data-operational-export-root>
    <header className={'flex flex-wrap items-center justify-between gap-3 border-b pb-3 ' + border}><div><h1 className="text-base font-semibold">报表公式</h1><p className={'mt-1 break-words text-xs ' + muted}>{company?.name || '未选择账套'} · {systems[accountingSystem] || '准则未配置'}</p></div><div className="flex min-w-0 flex-wrap gap-2">
      <OperationalExportActions sourceResource="reports" title={(activeTemplate?.template_name || '报表') + '公式清单'} companyName={company?.name} exportHeaders={exportHeaders} exportRows={exportRows} disabled={!data.ready || !activeTemplate} onNotice={message => { if (active()) setNotice(message) }} />
      <button className={iconButton} aria-label="刷新公式" title="刷新公式" disabled={data.loading || busy} onClick={() => void data.refresh()}><RefreshCw className="h-4 w-4" /></button>
      <button className={button} disabled={!activeTemplate} onClick={() => navigate(reportPaths[activeTemplate.report_type])}><BookOpenCheck className="h-4 w-4" />查看报表</button>
      <button className={button} disabled={!activeTemplate} onClick={() => setRulesOpen(true)}><Settings2 className="h-4 w-4" />规则与日志</button>
      {isSystemTemplate && <button className={button} disabled={!data.ready || busy} onClick={() => custom ? setTemplateId(custom.id) : openEditor('clone')}><Copy className="h-4 w-4" />{custom ? '打开账套模板' : '复制为账套模板'}</button>}
      <button className={primaryButton} disabled={!data.ready || !activeTemplate || isSystemTemplate || busy} onClick={() => openEditor('edit')}><FilePlus2 className="h-4 w-4" />新增项目</button>
    </div></header>
    <div className="grid min-w-0 gap-3 py-3 sm:grid-cols-2"><label className="min-w-0 text-xs">报表模板<select className={field} value={activeTemplate?.id || ''} onChange={event => { setTemplateId(event.target.value); setKeyword(''); setPage(1) }} disabled={!data.ready || busy}><option value="" disabled>未配置</option>{templates.map(template => <option key={template.id} value={template.id}>{template.template_name} · {template.is_system === 1 ? '系统标准' : '账套自定义'}</option>)}</select></label><label className="min-w-0 text-xs">项目、行次或公式<input className={field} aria-label="搜索报表项目" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} /></label></div>
    {activeTemplate && <div className={'mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs ' + muted}><span>{isSystemTemplate ? '系统标准 · 只读' : '账套自定义 · 非法定标准模板'}</span><span>{currentItems.length} 行</span><span>{activeTemplate.form_code || '无标准表号'}</span><span>{isSystemTemplate && custom ? '当前取数优先使用账套模板' : '当前生效模板'}</span></div>}
    {notice && <p role="status" className="mb-3 text-xs">{notice}</p>}
    {data.error && <p role="alert" className="py-4 text-sm text-red-700 dark:text-red-300">{data.error}</p>}
    {!companyId ? <p className="py-8 text-sm">请选择账套。</p> : data.loading ? <p role="status" className="py-8 text-sm">读取报表定义…</p> : data.ready && !activeTemplate ? <p className="py-8 text-sm">当前账套未配置可用的报表模板。</p> : data.ready && <>
      <div className={'hidden border-y md:block ' + border}><table className="w-full table-fixed text-left text-xs"><colgroup><col className="w-[7%]" /><col className="w-[24%]" /><col className="w-[8%]" /><col className="w-[40%]" /><col className="w-[9%]" /><col className="w-[12%]" /></colgroup><thead className={'bg-slate-50 dark:bg-[#18202a] ' + muted}><tr>{['行次', '报表项目 / 编码', '层级 / 排序', '取数定义', '汇总', '操作'].map(label => <th key={label} className="px-2 py-2 font-medium">{label}</th>)}</tr></thead><tbody>{paged.rows.map(item => <tr key={item.id} className={'border-t align-top ' + border}><td className="break-words px-2 py-3 font-mono">{item.line_number || '—'}</td><td className="min-w-0 px-2 py-3"><p className="break-words font-medium" style={{ paddingLeft: Math.min(item.item_level - 1, 4) * 8 }}>{item.item_name}</p><p className={'mt-1 break-all font-mono ' + muted}>{item.item_code}{item.is_enabled === 0 ? ' · 停用' : ''}</p></td><td className="px-2 py-3 font-mono">{item.item_level} / {item.sort_order}</td><td className="break-all px-2 py-3 font-mono">{item.formula === null ? <span className={muted}>无科目公式</span> : item.formula || '空字符串定义'}</td><td className="px-2 py-3">{item.is_total === 1 ? '汇总' : item.calculation_sign === -1 ? '减项' : '加项'}</td><td className="px-2 py-3"><Actions item={item} readOnly={isSystemTemplate} onView={setView} onEdit={item => openEditor('edit', item)} onDelete={item => openEditor('delete', item)} /></td></tr>)}</tbody></table></div>
      <div className={'border-y md:hidden ' + border}>{paged.rows.map(item => <article key={item.id} className={'min-w-0 border-b py-3 last:border-0 ' + border}><div className="flex items-start justify-between gap-2"><h2 className="min-w-0 break-words text-sm font-semibold">{item.item_name}</h2><Actions item={item} readOnly={isSystemTemplate} onView={setView} onEdit={item => openEditor('edit', item)} onDelete={item => openEditor('delete', item)} /></div><p className={'mt-2 break-words text-xs ' + muted}>{item.item_code} · 行次 {item.line_number || '—'} · 层级 {item.item_level} · 排序 {item.sort_order} · {item.is_total === 1 ? '汇总' : item.calculation_sign === -1 ? '减项' : '加项'}{item.is_enabled === 0 ? ' · 停用' : ''}</p><p className="mt-2 break-all font-mono text-xs">{item.formula ?? '无科目公式'}</p></article>)}</div>
      {!paged.rows.length && <p className={'p-6 text-sm ' + muted}>{keyword ? '无匹配项目。' : '当前模板暂无项目。'}</p>}
      <OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />
    </>}
    {view && <DocumentDialog title="报表项目定义" onClose={() => setView(null)}><ItemDefinition item={view} accounts={accounts} /></DocumentDialog>}
    {editor && activeTemplate && <DocumentDialog title={editor.kind === 'edit' ? editor.item ? '编辑报表项目' : '新增报表项目' : editor.kind === 'clone' ? '复制为账套模板' : '删除报表项目'} busy={busy} onClose={close} width={editor.kind === 'edit' ? 'max-w-4xl' : 'max-w-2xl'}><form className="min-w-0 p-4" onSubmit={event => void persist(event)}><fieldset disabled={busy} className="min-w-0">
      {editor.kind === 'edit' ? <><div className="grid min-w-0 grid-cols-2 gap-3"><label className="col-span-2 min-w-0 text-xs">项目名称<input required className={field} value={draft.itemName} onChange={event => setDraft(current => ({ ...current, itemName: event.target.value }))} /></label><label className="min-w-0 text-xs">项目编码<input required readOnly={Boolean(editor.item)} className={field} value={draft.itemCode} onChange={event => setDraft(current => ({ ...current, itemCode: event.target.value }))} /></label><label className="min-w-0 text-xs">行次<input className={field} value={draft.lineNumber} onChange={event => setDraft(current => ({ ...current, lineNumber: event.target.value }))} /></label>
      {!editor.item && <label className="min-w-0 text-xs">上级项目<select className={field} value={draft.parentId} onChange={event => { const parent = currentItems.find(row => row.id === event.target.value); setDraft(current => ({ ...current, parentId: parent?.id || '', itemLevel: String(parent ? parent.item_level + 1 : 1) })) }}><option value="">无上级</option>{currentItems.filter(row => row.item_level < 9).map(row => <option key={row.id} value={row.id}>{row.item_code} · {row.item_name}</option>)}</select></label>}
      <label className="min-w-0 text-xs">项目层级<input required readOnly={Boolean(editor.item || draft.parentId)} type="number" min="1" max="9" step="1" className={field} value={draft.itemLevel} onChange={event => setDraft(current => ({ ...current, itemLevel: event.target.value }))} /></label><label className="min-w-0 text-xs">排序<input required type="number" min="0" max="9999" step="1" className={field} value={draft.sortOrder} onChange={event => setDraft(current => ({ ...current, sortOrder: event.target.value }))} /></label>
      <label className="min-w-0 text-xs">汇总方向<select className={field} value={draft.calculationSign} onChange={event => setDraft(current => ({ ...current, calculationSign: Number(event.target.value) }))}><option value={1}>加项</option><option value={-1}>减项</option></select></label><label className="flex min-h-9 items-center gap-2 text-xs"><input type="checkbox" checked={draft.isTotal} onChange={event => setDraft(current => ({ ...current, isTotal: event.target.checked }))} />汇总项目</label></div>
      <label className="mt-3 flex min-h-9 items-center gap-2 text-xs"><input type="checkbox" checked={draft.isEnabled} onChange={event => setDraft(current => ({ ...current, isEnabled: event.target.checked }))} />启用项目</label>
      <div className="mt-4 flex flex-wrap gap-0" role="group" aria-label="取数方式">{[['formula', '科目公式'], ['automatic', '无科目公式']].map(([value, label]) => <button type="button" key={value} aria-pressed={draft.formulaMode === value} className={draft.formulaMode === value ? primaryButton : button} onClick={() => setDraft(current => ({ ...current, formulaMode: value }))}>{label}</button>)}</div>
      {draft.formulaMode === 'formula' && <><label className="mt-3 block min-w-0 text-xs">取数公式<textarea required className={field + ' min-h-24 py-2 font-mono'} value={draft.formula} onChange={event => setDraft(current => ({ ...current, formula: event.target.value }))} /></label><div className="mt-3 grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-[4rem_minmax(0,1fr)_minmax(0,2fr)_2rem] sm:items-end"><label className="min-w-0 text-xs">运算<select className={field} value={operator} onChange={event => setOperator(Number(event.target.value))}><option value={1}>+</option><option value={-1}>−</option></select></label><label className="min-w-0 text-xs">取数类型<select className={field} value={measure} onChange={event => setMeasure(event.target.value)}>{reportMeasures.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><div className="min-w-0 text-xs">会计科目<VoucherAccountCombobox compact label="插入公式科目" options={accounts.filter(row => row.is_enabled === 1 && formulaAccountSupported(row.code))} value={accountCode} onChange={setAccountCode} /></div><button className={iconButton + ' min-h-9'} type="button" title="插入取数项" aria-label="插入取数项" disabled={!accountCode} onClick={addTerm}><Plus className="h-4 w-4" /></button></div></>}
      </> : <p className="break-words text-sm">{editor.kind === 'clone' ? '复制“' + activeTemplate.template_name + '”后，当前账套重新取数将优先使用副本；副本不再具有法定标准模板身份。' : '删除“' + editor.item.item_name + '”？下级项目和实际映射引用会阻止删除。'}</p>}
      <div className={'mt-4 border-t pt-3 text-xs ' + border}><p className={muted}>重新生成历史期间报表也会使用当前定义；不会自动覆盖历史已归档报表。</p><label className="mt-3 flex items-start gap-2"><input type="checkbox" className="mt-0.5 shrink-0" checked={ack} onChange={event => setAck(event.target.checked)} />已复核本次报表定义变更</label></div>
    </fieldset>{formError && <p role="alert" className="mt-3 break-words text-sm text-red-700 dark:text-red-300">{formError}</p>}<footer className="mt-4 flex justify-end gap-2"><button className={button} type="button" disabled={busy} onClick={close}>取消</button><button className={primaryButton} disabled={busy || !ack || !data.ready} type="submit">{busy ? '处理中…' : editor.kind === 'edit' ? '保存项目' : editor.kind === 'clone' ? '确认复制' : '确认删除'}</button></footer></form></DocumentDialog>}
    {rulesOpen && activeTemplate && <DocumentDialog title="报表规则与日志" onClose={() => { setRulesOpen(false); setLogView(null) }}><div className="min-w-0 p-4"><section className={'border-b pb-4 ' + border}><h2 className="text-sm font-semibold">当前取数口径</h2><p className={'mt-2 text-xs leading-6 ' + muted}>{activeTemplate.report_type === 'income_statement' ? '默认科目项按科目余额方向取净发生额；累计列使用年初至当前月发生额。无公式汇总行累计此前明细的加减结果。' : activeTemplate.report_type === 'balance_sheet' ? '默认科目项按余额方向取期末或期初净额；借贷方向余额项在期初列取期初同方向余额。无公式汇总行使用当前段落的同层级累计。' : '现金流及权益报表还读取实际映射和内置控制行；空科目公式不等于缺失待补，也不代表固定零。'} 父科目包含实际下级科目，取数项仅支持加减；不支持任意数学公式。</p></section><section className="pt-4"><h2 className="text-sm font-semibold">变更记录</h2>{!isTauri ? <p className={'mt-3 text-xs ' + muted}>当前为本机浏览器预览，无原生变更记录。</p> : logs.loading ? <p role="status" className="py-4 text-xs">读取记录…</p> : logs.error ? <p role="alert" className="py-4 text-xs text-red-700 dark:text-red-300">{logs.error}</p> : <><ol className="mt-2">{logs.rows.map(row => <li key={row.id} className={'flex min-w-0 flex-wrap items-center justify-between gap-2 border-b py-3 text-xs ' + border}><div className="min-w-0 break-words">{({ create: '新增项目', update: '修改项目', delete: '删除项目', clone: '复制模板' })[row.action]} · {row.after?.item_name || row.before?.item_name || row.after?.template_name || '原定义'}<p className={'mt-1 ' + muted}>{row.operator || '操作人未记录'} · {row.created_at || '时间未记录'}</p></div><button type="button" className={iconButton} aria-label="查看变更前后" title="查看变更前后" onClick={() => setLogView(row)}><Eye className="h-4 w-4" /></button></li>)}</ol>{!logs.rows.length && <p className={'py-4 text-xs ' + muted}>暂无变更记录。</p>}<p className={'mt-3 text-xs ' + muted}>最近50条记录</p></>}</section>{logView && <section className={'mt-4 border-t pt-4 ' + border}><h2 className="text-sm font-semibold">变更前后</h2><div className="mt-2 grid min-w-0 gap-4 md:grid-cols-2">{[['修改前', logView.before], ['修改后', logView.after]].map(([label, row]) => <div key={label} className="min-w-0"><h3 className="px-1 text-xs font-semibold">{label}</h3>{row?.item_code ? <ItemDefinition item={row} accounts={accounts} /> : row?.template_code ? <dl className="mt-3 space-y-2 text-xs"><div>{row.template_name}</div><div>{row.template_code}</div><div>{row.accounting_system}</div></dl> : <p className={'py-4 text-xs ' + muted}>无此定义</p>}</div>)}</div></section>}</div></DocumentDialog>}
  </div>
}

function Actions({ item, readOnly, onView, onEdit, onDelete }: { item: ReportItem; readOnly: boolean; onView: (row: ReportItem) => void; onEdit: (row: ReportItem) => void; onDelete: (row: ReportItem) => void }) {
  return <div className="flex shrink-0 flex-wrap gap-1"><button className={iconButton} title="查看项目" aria-label={'查看项目 ' + item.item_name} onClick={() => onView(item)}><Eye className="h-4 w-4" /></button><button className={iconButton} title="编辑项目" aria-label={'编辑项目 ' + item.item_name} disabled={readOnly} onClick={() => onEdit(item)}><Pencil className="h-4 w-4" /></button><button className={iconButton} title="删除项目" aria-label={'删除项目 ' + item.item_name} disabled={readOnly} onClick={() => onDelete(item)}><Trash2 className="h-4 w-4" /></button></div>
}
function ItemDefinition({ item, accounts }: { item: ReportItem; accounts: any[] }) {
  let terms = [], error = ''
  if (item.formula !== null) try { terms = reportFormulaTerms(item.formula) } catch (failure) { error = String(failure) }
  return <div className="min-w-0 p-4"><dl className="grid min-w-0 grid-cols-2 gap-3 text-xs">{[['项目名称', item.item_name], ['项目编码', item.item_code], ['行次', item.line_number || '未登记'], ['层级 / 排序', item.item_level + ' / ' + item.sort_order], ['上级项目ID', item.parent_id || '无上级'], ['类型', item.is_total === 1 ? '汇总项目' : '明细项目'], ['汇总方向', item.calculation_sign === -1 ? '减项' : '加项'], ['状态', item.is_enabled === 1 ? '启用' : '停用']].map(([label, value]) => <div key={label} className="min-w-0"><dt className={muted}>{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}</dl><div className={'mt-4 border-t pt-3 ' + border}><h3 className="text-xs font-semibold">{item.formula === null ? '无科目公式' : '科目公式'}</h3>{item.formula !== null && <p className="mt-2 break-all font-mono text-xs">{item.formula || '空字符串定义'}</p>}{error && <p role="alert" className="mt-2 break-words text-xs text-red-700 dark:text-red-300">{error}</p>}<ol className="mt-2 space-y-2 text-xs">{terms.map((term, index) => <li key={index} className="break-words">{term.sign === -1 ? '减' : '加'} · {reportMeasures.find(([value]) => value === term.measure)?.[1]} · {term.accountCode} · {accounts.find(row => row.code === term.accountCode)?.name || '科目已不在当前档案'}</li>)}</ol></div></div>
}
