import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Eye, FilePlus2, FolderPlus, Pencil, Plus, RefreshCw, Search, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { selectableAccountSubjects } from '../../lib/companyAccountMapping'
import { assertTemplateCurrent, readTemplateRecord, readTemplateReferences, readTemplateSettings, saveTemplatePreview, templateAmountSummary, templateSettingsInput } from '../../lib/templateSettingsWorkflow'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { invoke, isTauri } from '../../lib/tauri'
import { useCompanyStore } from '../../stores/companyStore'
import type { CommonDigest, TemplateEntry, VoucherTemplateWithEntries } from '../../stores/templateStore'

type Mode = 'digests' | 'templates'
type Row = { key: string; entry: TemplateEntry; fixed: boolean; expanded: boolean }
type Editor = { kind: 'digest' | 'type' | 'template' | 'deleteDigest' | 'deleteTemplate'; original?: any }
const field = 'mt-1 min-h-9 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-sm text-slate-900 outline-none focus:border-[#145369] dark:border-[#2e3a4a] dark:bg-[#0e131a] dark:text-slate-100 dark:focus:border-[#67c6df]'
const buttonBase = 'inline-flex min-h-8 items-center justify-center gap-1 rounded-md border px-2.5 text-xs font-medium disabled:opacity-40'
const button = buttonBase + ' border-slate-300 dark:border-[#2e3a4a]'
const primaryButton = buttonBase + ' border-[#145369] bg-[#145369] text-white hover:bg-[#0f4052] dark:border-[#1a6780] dark:bg-[#1a6780] dark:hover:bg-[#1f7894]'
const iconButton = button + ' h-8 w-8 shrink-0 px-0'
const muted = 'text-slate-600 dark:text-slate-400'
const border = 'border-slate-200 dark:border-[#2e3a4a]'
const currency = (value: number | null | undefined) => value == null ? '待填' : value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const wrapRow = (entry: TemplateEntry): Row => ({ key: crypto.randomUUID(), entry: structuredClone(entry), fixed: entry.amount != null, expanded: false })
const newEntry = (direction: string): TemplateEntry => ({ account_code: '', account_name: '', direction, amount: null, summary: '', auxiliary_type: null, auxiliary_id: null })
const briefAux = (entry: TemplateEntry, refs: any) => {
  const pairs = entry.auxiliary_items?.length ? entry.auxiliary_items : entry.auxiliary_type ? [{ auxiliary_category_id: entry.auxiliary_type, auxiliary_item_id: entry.auxiliary_id }] : []
  return pairs.map(pair => (refs?.categories.find(row => row.id === pair.auxiliary_category_id)?.name || pair.auxiliary_category_id) + '：' + (pair.auxiliary_item_id ? refs?.items.find(row => row.id === pair.auxiliary_item_id)?.name || pair.auxiliary_item_id : '待填')).join('；')
}

export function CommonDigestWorkspace() { return <TemplateSettingsWorkspace mode="digests" /> }
export function VoucherTemplateWorkspace() { return <TemplateSettingsWorkspace mode="templates" /> }

function TemplateSettingsWorkspace({ mode }: { mode: Mode }) {
  const companyId = useCompanyStore(state => state.selectedCompanyId) || ''
  const company = useCompanyStore(state => state.companies.find(row => row.id === state.selectedCompanyId))
  const preview = { preview: !isTauri, storage: typeof window === 'undefined' ? undefined : window.localStorage }
  const data = useScopedCollection(companyId + ':' + mode, async () => [await readTemplateSettings(companyId, mode, invoke, preview)], Boolean(companyId))
  const { digests = [], types = [], templates = [] } = data.rows[0] || {}
  const [keyword, setKeyword] = useState(''), [typeId, setTypeId] = useState('all')
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(20)
  const [editor, setEditor] = useState<Editor | null>(null), [view, setView] = useState<any>(null)
  const [name, setName] = useState(''), [draftType, setDraftType] = useState(''), [sortOrder, setSortOrder] = useState('0')
  const [rows, setRows] = useState<Row[]>([])
  const [busy, setBusy] = useState(false), [formError, setFormError] = useState(''), [notice, setNotice] = useState('')
  useEffect(() => { setEditor(null); setView(null); setBusy(false); setFormError(''); setNotice(''); setKeyword(''); setTypeId('all'); setPage(1) }, [companyId, mode])
  const referenceEntries = editor?.kind === 'template' ? rows.map(row => row.entry) : view?.template ? view.entries : []
  const referenceScope = companyId + ':' + [...new Set(referenceEntries.map(row => row.account_code).filter(Boolean))].sort().join(',')
  const reference = useScopedCollection(referenceScope, async () => [await readTemplateReferences(companyId, referenceEntries, invoke)], Boolean(companyId && (editor?.kind === 'template' || view?.template)))
  const refs = reference.rows[0]
  const accounts = refs ? selectableAccountSubjects(refs.accounts, companyId) : []
  const term = keyword.trim().toLocaleLowerCase()
  const filtered = mode === 'digests' ? digests.filter(row => row.content.toLocaleLowerCase().includes(term)) : templates.filter(row => (typeId === 'all' || row.template.type_id === typeId) && [row.template.name, types.find(type => type.id === row.template.type_id)?.name, ...row.entries.flatMap(entry => [entry.summary, entry.account_code, entry.account_name])].join(' ').toLocaleLowerCase().includes(term))
  const paged = paginateOperationalRows<any>(filtered, page, pageSize)
  const exportHeaders = mode === 'digests' ? ['摘要内容', '字符数'] : ['模板名称', '分类', '行次', '摘要', '科目编码', '科目名称', '方向', '固定金额', '金额状态', '单据号', '数量', '单价', '单位', '币种标识', '汇率', '辅助项目标识', '原币金额']
  const exportRows = mode === 'digests' ? filtered.map((row: any) => [row.content, [...row.content].length]) : filtered.flatMap((row: VoucherTemplateWithEntries) => row.entries.map((entry, index) => [row.template.name, types.find(type => type.id === row.template.type_id)?.name || '', index + 1, entry.summary, entry.account_code, entry.account_name, entry.direction === 'debit' ? '借' : '贷', entry.amount ?? '', entry.amount == null ? '待填' : '固定', entry.doc_number || '', entry.quantity ?? '', entry.unit_price ?? '', entry.unit || '', entry.currency_id || '', entry.exchange_rate ?? '', JSON.stringify(entry.auxiliary_items || (entry.auxiliary_type ? [{ auxiliary_category_id: entry.auxiliary_type, auxiliary_item_id: entry.auxiliary_id }] : [])), entry.original_amount ?? '']))
  const title = mode === 'digests' ? '常用摘要' : '凭证模板'
  const open = (kind: Editor['kind'], original?: any) => {
    setFormError(''); setName(kind === 'digest' ? original?.content || '' : original?.template?.name || '')
    setDraftType(original?.template?.type_id || types[0]?.id || ''); setSortOrder(String(types.length))
    setRows(original?.entries?.map(wrapRow) || [wrapRow(newEntry('debit')), wrapRow(newEntry('credit'))])
    setEditor({ kind, original })
  }
  const update = (key: string, changes: Partial<TemplateEntry>) => setRows(current => current.map(row => row.key === key ? { ...row, entry: { ...row.entry, ...changes } } : row))
  const move = (index: number, offset: number) => setRows(current => { const next = [...current]; [next[index], next[index + offset]] = [next[index + offset], next[index]]; return next })
  const updateAux = (row: Row, categoryId: string, itemId: string) => {
    const pairs = row.entry.auxiliary_items?.map(pair => ({ ...pair })) || (row.entry.auxiliary_type && row.entry.auxiliary_id ? [{ auxiliary_category_id: row.entry.auxiliary_type, auxiliary_item_id: row.entry.auxiliary_id }] : [])
    const next = pairs.filter(pair => pair.auxiliary_category_id !== categoryId)
    if (itemId) next.push({ auxiliary_category_id: categoryId, auxiliary_item_id: itemId })
    update(row.key, { auxiliary_items: next, auxiliary_type: next[0]?.auxiliary_category_id || null, auxiliary_id: next[0]?.auxiliary_item_id || null })
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!editor || !data.ready || busy) return
    const stamp = data.captureScope(), original = editor.original, kind = editor.kind
    setBusy(true); setFormError('')
    try {
      const fresh = await readTemplateSettings(companyId, mode, invoke, preview)
      if (!data.isCurrent(stamp)) return
      if (kind === 'digest') {
        const content = name.trim()
        if (!content) throw new Error('摘要内容不能为空')
        if (original) assertTemplateCurrent(original, fresh.digests.find(row => row.id === original.id), 'digests')
        if (fresh.digests.some(row => row.id !== original?.id && row.content.trim() === content)) throw new Error('当前账套已存在相同摘要')
        if (isTauri) {
          const saved = await invoke<CommonDigest>(original ? 'update_common_digest' : 'create_common_digest', { ...(original ? { id: original.id, expectedDigest: original } : {}), input: { company_id: companyId, content } })
          if (!saved?.id || saved.company_id !== companyId || saved.content !== content || original && saved.id !== original.id) throw new Error('摘要保存回读不一致，请刷新核对')
        }
        else saveTemplatePreview(window.localStorage, 'digests', companyId, { ...original, id: original?.id || crypto.randomUUID(), company_id: companyId, content }, original)
      } else if (kind === 'type') {
        if (!name.trim() || !/^\d+$/.test(sortOrder) || Number(sortOrder) > 9999) throw new Error('分类名称不能为空，排序须为0至9999的整数')
        if (fresh.types.some(row => row.name.trim() === name.trim())) throw new Error('当前账套已存在同名分类')
        if (isTauri) {
          const saved = await invoke<any>('create_voucher_template_type', { input: { company_id: companyId, name: name.trim(), sort_order: Number(sortOrder) } })
          if (!saved?.id || saved.company_id !== companyId || saved.name !== name.trim() || saved.sort_order !== Number(sortOrder)) throw new Error('分类保存回读不一致，请刷新核对')
        }
        else saveTemplatePreview(window.localStorage, 'types', companyId, { id: crypto.randomUUID(), company_id: companyId, name: name.trim(), sort_order: Number(sortOrder) })
      } else if (kind === 'template') {
        if (rows.some(row => row.fixed && row.entry.amount == null)) throw new Error('固定金额不能为空，可切换为待填')
        const entries = rows.map(row => row.entry)
        const references = await readTemplateReferences(companyId, entries, invoke)
        if (!data.isCurrent(stamp)) return
        if (original) assertTemplateCurrent(original, fresh.templates.find(row => row.template.id === original.template.id), 'templates')
        if (fresh.templates.some(row => row.template.id !== original?.template.id && row.template.name.trim() === name.trim())) throw new Error('当前账套已存在同名模板')
        const input = templateSettingsInput({ name, typeId: draftType, entries }, companyId, fresh.types, references)
        if (isTauri) {
          const saved = await invoke<any>(original ? 'update_voucher_template' : 'create_voucher_template', { ...(original ? { id: original.template.id, expectedTemplate: original.template } : {}), input })
          readTemplateRecord({ template: saved }, companyId)
          if (saved.name !== input.name || saved.type_id !== input.type_id || saved.entries_json !== input.entries_json || original && saved.id !== original.template.id) throw new Error('模板保存回读不一致，请刷新核对')
        }
        else saveTemplatePreview(window.localStorage, 'templates', companyId, { ...original, template: { ...original?.template, id: original?.template.id || crypto.randomUUID(), company_id: companyId, name: input.name, type_id: input.type_id, entries_json: input.entries_json }, entries }, original)
      } else {
        const template = kind === 'deleteTemplate', collection = template ? 'templates' : 'digests'
        const current = template ? fresh.templates.find(row => row.template.id === original.template.id) : fresh.digests.find(row => row.id === original.id)
        assertTemplateCurrent(original, current, collection)
        if (isTauri) await invoke(template ? 'delete_voucher_template' : 'delete_common_digest', { id: template ? original.template.id : original.id, companyId, ...(template ? { expectedTemplate: original.template } : { expectedDigest: original }) })
        else saveTemplatePreview(window.localStorage, collection, companyId, null, original)
      }
      if (!data.isCurrent(stamp)) return
      setEditor(null); setNotice(kind.startsWith('delete') ? '已删除。' : '已保存。')
      await data.refresh()
    } catch (error) { if (data.isCurrent(stamp)) setFormError(String(error)) }
    finally { if (data.isCurrent(stamp)) setBusy(false) }
  }
  const noticeStamp = data.captureScope()
  return <div className="min-h-full min-w-0 bg-white p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100" data-operational-export-root>
    <header className={'flex flex-wrap items-center justify-between gap-3 border-b pb-3 ' + border}><div><h1 className="text-base font-semibold">{title}</h1><p className={'mt-1 text-xs ' + muted}>{company?.name || '未选择账套'} · {mode === 'digests' ? '维护高频业务常用摘要短语，制单时可直接检索复用' : '维护标准分录模板与分类，制单时一键套用与重算'}</p></div>
      <div className="flex min-w-0 flex-wrap gap-2"><OperationalExportActions sourceResource="vouchers" title={title + '清单'} companyName={company?.name} exportHeaders={exportHeaders} exportRows={exportRows} exportColumnFormats={{ '原币金额': '#,##0.######', '汇率': '0.########' }} disabled={!data.ready} onNotice={message => { if (data.isCurrent(noticeStamp)) setNotice(message) }} />
        <button className={iconButton} title="刷新" aria-label="刷新" disabled={data.loading || busy} onClick={() => void data.refresh()}><RefreshCw className="h-4 w-4" /></button>
        {mode === 'templates' && <button className={button} disabled={!data.ready} onClick={() => open('type')}><FolderPlus className="h-4 w-4" />新增分类</button>}
        <button className={primaryButton} disabled={!data.ready || mode === 'templates' && !types.length} onClick={() => open(mode === 'templates' ? 'template' : 'digest')}><FilePlus2 className="h-4 w-4" />{mode === 'templates' ? '新增模板' : '新增摘要'}</button>
      </div>
    </header>
    <div className="flex flex-wrap items-end gap-3 py-3"><label className="min-w-0 flex-1 text-xs"><span className="flex items-center gap-1"><Search className="h-3.5 w-3.5" />{mode === 'templates' ? '模板、摘要或科目' : '摘要内容'}</span><input aria-label="搜索内容" className={field} value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1) }} /></label>
      {mode === 'templates' && <label className="min-w-0 text-xs">模板分类<select className={field} value={typeId} onChange={event => { setTypeId(event.target.value); setPage(1) }}><option value="all">全部分类</option>{types.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}</select></label>}
      <span className={'pb-2 text-xs ' + muted}>{data.ready ? filtered.length + (mode === 'templates' ? ' 份模板' : ' 条摘要') : '—'}</span>
    </div>
    {notice && <p role="status" className="mb-3 text-xs">{notice}</p>}
    {data.error && <p role="alert" className="py-4 text-sm text-red-700 dark:text-red-300">{data.error}</p>}
    {!companyId ? <p className="py-8 text-sm">请选择账套。</p> : data.loading ? <p role="status" className="py-8 text-sm">读取中…</p> : data.ready && <>
      <div className={'border-y ' + border}>
        <div className={'hidden gap-3 bg-slate-50 px-3 py-2 text-xs font-semibold dark:bg-[#18202a] sm:grid ' + (mode === 'templates' ? 'sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem_minmax(0,1fr)_7rem]' : 'sm:grid-cols-[minmax(0,1fr)_5rem_7rem]')}><span>{mode === 'templates' ? '模板名称' : '摘要内容'}</span>{mode === 'templates' && <span>分类</span>}<span>{mode === 'templates' ? '分录数' : '字符数'}</span>{mode === 'templates' && <span>金额配置</span>}<span>操作</span></div>
        {paged.rows.map(row => <article key={row.template?.id || row.id} className={'grid min-w-0 gap-3 border-t px-3 py-3 text-xs sm:items-center ' + border + (mode === 'templates' ? ' sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem_minmax(0,1fr)_7rem]' : ' sm:grid-cols-[minmax(0,1fr)_5rem_7rem]')}>
          <div className="min-w-0 whitespace-pre-wrap break-words font-medium">{row.template?.name || row.content}</div>
          {mode === 'templates' && <span className="break-words">{types.find(type => type.id === row.template.type_id)?.name}</span>}
          <span className={muted}>{mode === 'templates' ? row.entries.length + ' 行' : [...row.content].length + ' 字'}</span>
          {mode === 'templates' && <AmountSummary entries={row.entries} compact />}
          <div className="flex gap-1"><button className={iconButton} title="查看" aria-label={'查看' + (mode === 'templates' ? '模板 ' + row.template.name : '摘要')} onClick={() => setView(row)}><Eye className="h-4 w-4" /></button><button className={iconButton} title="编辑" aria-label={mode === 'templates' ? '编辑模板 ' + row.template.name : '编辑摘要'} onClick={() => open(mode === 'templates' ? 'template' : 'digest', row)}><Pencil className="h-4 w-4" /></button><button className={iconButton} title="删除" aria-label={mode === 'templates' ? '删除模板 ' + row.template.name : '删除摘要'} onClick={() => open(mode === 'templates' ? 'deleteTemplate' : 'deleteDigest', row)}><Trash2 className="h-4 w-4" /></button></div>
        </article>)}
        {!paged.rows.length && <p className={'p-6 text-sm ' + muted}>{mode === 'templates' && !types.length ? '暂无分类。' : keyword ? '无匹配记录。' : '暂无记录。'}</p>}
      </div>
      <OperationalPagination page={paged} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />
    </>}
    {view && <DocumentDialog title={view.template ? '凭证模板 · ' + view.template.name : '常用摘要'} onClose={() => setView(null)}>
      {view.template ? <div className="p-4"><div className={'mb-3 text-xs ' + muted}>{types.find(type => type.id === view.template.type_id)?.name} · {view.entries.length} 行</div>{reference.error && <p role="alert" className="mb-3 text-xs text-red-700 dark:text-red-300">引用名称读取失败：{reference.error}</p>}<TemplateDocument entries={view.entries} refs={refs} /></div> : <p className="whitespace-pre-wrap break-words p-4 text-sm">{view.content}</p>}
    </DocumentDialog>}
    {editor && <DocumentDialog title={editor.kind === 'template' ? editor.original ? '编辑凭证模板' : '新增凭证模板' : editor.kind === 'digest' ? editor.original ? '编辑常用摘要' : '新增常用摘要' : editor.kind === 'type' ? '新增模板分类' : '确认删除'} busy={busy} width={editor.kind === 'template' ? 'max-w-6xl' : 'max-w-lg'} onClose={() => setEditor(null)}>
      <form onSubmit={save} className="min-w-0 p-4">
        <fieldset disabled={busy} className="min-w-0">
          {editor.kind.startsWith('delete') ? <p className="break-words text-sm">删除“{editor.original.template?.name || editor.original.content}”？</p> : <>
            <div className={'grid min-w-0 gap-3 ' + (editor.kind === 'template' ? 'sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : '')}><label className="min-w-0 text-xs">{editor.kind === 'template' ? '模板名称' : editor.kind === 'type' ? '分类名称' : '摘要内容'}{editor.kind === 'digest' ? <textarea required className={field + ' min-h-24 py-2'} value={name} onChange={event => setName(event.target.value)} /> : <input required className={field} value={name} onChange={event => setName(event.target.value)} />}</label>
              {editor.kind === 'template' && <label className="min-w-0 text-xs">分类<select required className={field} value={draftType} onChange={event => setDraftType(event.target.value)}><option value="">请选择</option>{types.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}</select></label>}
              {editor.kind === 'type' && <label className="min-w-0 text-xs">排序<input required type="number" min="0" max="9999" step="1" className={field} value={sortOrder} onChange={event => setSortOrder(event.target.value)} /></label>}
            </div>
            {editor.kind === 'template' && <>
              {reference.loading && <p role="status" className="mt-3 text-xs">读取科目与辅助资料…</p>}
              {reference.error && <p role="alert" className="mt-3 text-xs text-red-700 dark:text-red-300">{reference.error}<button type="button" className={button + ' ml-2'} onClick={() => void reference.refresh()}>重试</button></p>}
              <ol className={'mt-4 border-y ' + border}>{rows.map((row, index) => <li key={row.key} className={'min-w-0 border-b py-3 last:border-0 ' + border}>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold">分录 {index + 1}</span><div className="flex gap-1"><button type="button" className={iconButton} disabled={index === 0} title="上移分录" aria-label={'上移分录 ' + (index + 1)} onClick={() => move(index, -1)}><ArrowUp className="h-3.5 w-3.5" /></button><button type="button" className={iconButton} disabled={index === rows.length - 1} title="下移分录" aria-label={'下移分录 ' + (index + 1)} onClick={() => move(index, 1)}><ArrowDown className="h-3.5 w-3.5" /></button><button type="button" className={iconButton} disabled={rows.length <= 2} title="删除分录" aria-label={'删除分录 ' + (index + 1)} onClick={() => setRows(current => current.filter(item => item.key !== row.key))}><Trash2 className="h-3.5 w-3.5" /></button></div></div>
                <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_4rem_6rem_minmax(0,1fr)]">
                  <label className="col-span-2 min-w-0 text-xs sm:col-span-1">摘要<input aria-label={'分录 ' + (index + 1) + ' 摘要'} className={field} value={row.entry.summary} onChange={event => update(row.key, { summary: event.target.value })} /></label>
                  <div className="col-span-2 min-w-0 text-xs sm:col-span-1">会计科目<VoucherAccountCombobox compact label={'分录 ' + (index + 1) + ' 会计科目'} value={row.entry.account_code} accountName={row.entry.account_name} options={accounts} onChange={code => update(row.key, { account_code: code, account_name: accounts.find(account => account.code === code)?.name || '' })} /></div>
                  <label className="min-w-0 text-xs">方向<select aria-label={'分录 ' + (index + 1) + ' 方向'} className={field} value={row.entry.direction} onChange={event => update(row.key, { direction: event.target.value })}><option value="debit">借</option><option value="credit">贷</option></select></label>
                  <label className="min-w-0 text-xs">金额配置<select aria-label={'分录 ' + (index + 1) + ' 金额配置'} className={field} value={row.fixed ? 'fixed' : 'pending'} onChange={event => setRows(current => current.map(item => item.key === row.key ? { ...item, fixed: event.target.value === 'fixed', entry: { ...item.entry, amount: null } } : item))}><option value="pending">待填</option><option value="fixed">固定</option></select></label>
                  <label className="col-span-2 min-w-0 text-xs lg:col-span-1">固定金额<input aria-label={'分录 ' + (index + 1) + ' 固定金额'} disabled={!row.fixed} required={row.fixed} type="number" step="0.01" className={field + (row.entry.amount != null && row.entry.amount < 0 ? ' text-red-700 dark:text-red-300' : '')} value={row.entry.amount ?? ''} onChange={event => update(row.key, { amount: event.target.value === '' ? null : Number(event.target.value) })} /></label>
                </div>
                <button type="button" aria-expanded={row.expanded} onClick={() => setRows(current => current.map(item => item.key === row.key ? { ...item, expanded: !item.expanded } : item))} className={'mt-2 flex min-h-8 items-center gap-1 text-xs ' + muted}>{row.expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}辅助与数量外币{row.entry.doc_number || row.entry.quantity != null || row.entry.currency_id || row.entry.auxiliary_type || row.entry.auxiliary_items?.length ? ' · 已配置' : ''}</button>
                {row.expanded && <div className="mt-2 grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
                  <label className="min-w-0 text-xs">单据号<input className={field} value={row.entry.doc_number || ''} onChange={event => update(row.key, { doc_number: event.target.value || null })} /></label>
                  {(['quantity', 'unit_price', 'exchange_rate', 'original_amount'] as const).map(key => <label key={key} className="min-w-0 text-xs">{{ quantity: '数量', unit_price: '单价', exchange_rate: '汇率', original_amount: '原币金额' }[key]}<input aria-label={'分录 ' + (index + 1) + ' ' + { quantity: '数量', unit_price: '单价', exchange_rate: '汇率', original_amount: '原币金额' }[key]} className={field} type="number" step="any" value={row.entry[key] ?? ''} onChange={event => update(row.key, { [key]: event.target.value === '' ? null : Number(event.target.value) })} /></label>)}
                  <label className="min-w-0 text-xs">单位<input className={field} value={row.entry.unit || ''} onChange={event => update(row.key, { unit: event.target.value || null })} /></label>
                  <label className="min-w-0 text-xs">币种<select className={field} value={row.entry.currency_id || ''} onChange={event => update(row.key, { currency_id: event.target.value || null })}><option value="">待填 / 本位币</option>{row.entry.currency_id && !refs?.currencies.some(currency => currency.id === row.entry.currency_id) && <option value={row.entry.currency_id}>失效币种 · {row.entry.currency_id}</option>}{refs?.currencies.map(currency => <option key={currency.id} value={currency.id}>{currency.code} · {currency.name}</option>)}</select></label>
                  {[...new Set([...(refs?.links.filter(link => link.account_code === row.entry.account_code).map(link => link.auxiliary_category_id) || []), ...(row.entry.auxiliary_items?.map(pair => pair.auxiliary_category_id) || []), row.entry.auxiliary_type].filter(Boolean))].map(categoryId => <label key={categoryId} className="min-w-0 text-xs">{refs?.categories.find(category => category.id === categoryId)?.name || categoryId}<select aria-label={'分录 ' + (index + 1) + ' 辅助 ' + categoryId} className={field} value={row.entry.auxiliary_items?.find(pair => pair.auxiliary_category_id === categoryId)?.auxiliary_item_id || (row.entry.auxiliary_type === categoryId ? row.entry.auxiliary_id : '') || ''} onChange={event => updateAux(row, categoryId, event.target.value)}><option value="">待填</option>{refs?.items.filter(item => item.category_id === categoryId && item.is_enabled === 1).map(item => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}{(() => { const id = row.entry.auxiliary_items?.find(pair => pair.auxiliary_category_id === categoryId)?.auxiliary_item_id || (row.entry.auxiliary_type === categoryId ? row.entry.auxiliary_id : null); return id && !refs?.items.some(item => item.id === id && item.is_enabled === 1) ? <option value={id}>失效项目 · {id}</option> : null })()}</select></label>)}
                </div>}
              </li>)}</ol>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3"><button type="button" className={button} onClick={() => setRows(current => [...current, wrapRow(newEntry('debit'))])}><Plus className="h-4 w-4" />新增分录</button><AmountSummary entries={rows.map(row => row.entry)} /></div>
            </>}
          </>}
        </fieldset>
        {formError && <p role="alert" className="mt-3 whitespace-pre-wrap break-words text-sm text-red-700 dark:text-red-300">{formError}</p>}
        <div className="mt-4 flex justify-end gap-2"><button type="button" className={button} disabled={busy} onClick={() => setEditor(null)}>取消</button><button type="submit" className={primaryButton} disabled={busy || !data.ready || editor.kind === 'template' && !reference.ready}>{busy ? '保存中…' : editor.kind === 'template' ? '保存模板' : editor.kind.startsWith('delete') ? '确认删除' : '保存'}</button></div>
      </form>
    </DocumentDialog>}
  </div>
}

function AmountSummary({ entries, compact = false }: { entries: TemplateEntry[]; compact?: boolean }) {
  const sum = templateAmountSummary(entries)
  return <div className={'min-w-0 break-words text-xs ' + muted}>{sum.pending ? <span>待填 {sum.pending} 行{!compact && ' · 已定借 ' + currency(sum.debit) + ' / 贷 ' + currency(sum.credit)}</span> : compact ? <span>固定 · {sum.balanced ? '已平衡' : '未平衡'}</span> : <span>借 {currency(sum.debit)} / 贷 {currency(sum.credit)} · {sum.balanced ? '已平衡' : '未平衡'}</span>}</div>
}

function TemplateDocument({ entries, refs }: { entries: TemplateEntry[]; refs: any }) {
  const known = new Set(['account_code', 'account_name', 'direction', 'amount', 'summary', 'auxiliary_type', 'auxiliary_id', 'auxiliary_items', 'doc_number', 'quantity', 'unit_price', 'unit', 'currency_id', 'exchange_rate', 'original_amount'])
  return <div aria-label="模板完整分录" className="min-w-0"><ol className={'border-y ' + border}>{entries.map((entry, index) => <li key={index} className={'min-w-0 border-b py-3 last:border-0 ' + border}><div className="grid min-w-0 grid-cols-2 gap-3 text-xs sm:grid-cols-[2rem_minmax(0,1fr)_minmax(0,1fr)_7rem]"><span className={muted}>{index + 1}</span><span className="whitespace-pre-wrap break-words">{entry.summary || '—'}</span><span className="break-words">{entry.account_code} · {entry.account_name}</span><span className={'font-mono ' + (entry.amount != null && entry.amount < 0 ? 'text-red-700 dark:text-red-300' : '')}>{entry.direction === 'debit' ? '借' : '贷'} {currency(entry.amount)}</span></div><dl className={'mt-2 grid min-w-0 grid-cols-1 gap-1 text-xs sm:grid-cols-2 ' + muted}>{[['单据号', entry.doc_number], ['数量 / 单位', entry.quantity == null && !entry.unit ? null : (entry.quantity ?? '待填') + ' / ' + (entry.unit || '—')], ['单价', entry.unit_price], ['币种 / 汇率', !entry.currency_id && entry.exchange_rate == null ? null : (refs?.currencies.find(row => row.id === entry.currency_id)?.code || entry.currency_id || '待填') + ' / ' + (entry.exchange_rate ?? '待填')], ['原币金额', entry.original_amount ?? (entry.currency_id ? '待补录' : null)], ['辅助项目', briefAux(entry, refs)], ...Object.entries(entry).filter(([key]) => !known.has(key)).map(([key, value]) => [key, JSON.stringify(value)])].filter(([, value]) => value != null && value !== '').map(([label, value]) => <div key={String(label)} className="flex min-w-0 gap-2"><dt className="shrink-0">{label}</dt><dd className="min-w-0 break-all">{value}</dd></div>)}</dl></li>)}</ol><div className="mt-3"><AmountSummary entries={entries} /></div></div>
}
