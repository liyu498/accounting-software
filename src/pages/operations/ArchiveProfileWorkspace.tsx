import { confirmAction } from '../../components/ui/ConfirmDialog'
import { Eye, FilePenLine, Plus, Power, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { OperationalPagination } from '../../components/operations/OperationalPagination'
import { VoucherAccountCombobox } from '../../components/operations/VoucherAccountCombobox'
import { archiveCategory, archiveMetadataIssue, archivePrefix, archiveProfiles, assertArchiveCurrent, readArchiveMetadata, readArchiveWorkspace, saveArchivePreviewItem, validateArchiveDraft } from '../../lib/archiveProfileWorkflow.js'
import type { AuxiliaryArchiveKind } from '../../lib/auxiliaryArchiveProfile'
import { paginateOperationalRows } from '../../lib/operationalPagination'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import type { AuxiliaryItem } from '../../stores/auxiliaryStore'
import { useCompanyStore } from '../../stores/companyStore'

type ArchiveData = Awaited<ReturnType<typeof readArchiveWorkspace>>
type Draft = { code: string; name: string; metadata: Record<string, unknown> }
type Audit = { id: string; company_id: string; module_name: string; action: string; object_ref: string; operator: string; created_at: string; before: AuxiliaryItem | null; after: AuxiliaryItem | null }
const allProfiles = Object.entries(archiveProfiles) as Array<[AuxiliaryArchiveKind, { title: string; path: string }]>
const buttonBase = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 border px-2 text-xs disabled:cursor-not-allowed disabled:opacity-40'
const button = buttonBase + ' border-slate-300 hover:bg-slate-50 dark:border-[#2e3a4a] dark:hover:bg-[#1a232e]'
const primaryButton = buttonBase + ' border-[#145369] bg-[#145369] text-white hover:bg-[#0f4052] dark:border-[#1a6780] dark:bg-[#1a6780] dark:hover:bg-[#1f7894]'
const icon = button + ' w-8 px-0'
const fieldClass = 'h-9 w-full min-w-0 border border-slate-300 bg-white px-2 text-sm text-slate-900 dark:border-[#2e3a4a] dark:bg-[#141b23] dark:text-slate-100'
const cell = 'break-words border-b border-slate-200 px-3 py-3 align-top dark:border-[#26303d] [overflow-wrap:anywhere]'
const muted = 'text-slate-600 dark:text-slate-400'
const freshDraft = (): Draft => ({ code: '', name: '', metadata: {} })
const display = (value: unknown) => value === undefined || value === null || value === '' ? '未登记' : typeof value === 'string' ? value : JSON.stringify(value)
const metadata = (row: AuxiliaryItem): Record<string, unknown> => { try { return readArchiveMetadata(row.remarks) } catch { return {} } }
const exportValue = (value: unknown, type: string) => {
  if ((type === 'money' || type === 'integer') && typeof value === 'string' && /^(0|[1-9]\d*)(\.\d{1,2})?$/.test(value) && Number(value) < 1e11 && (type !== 'integer' || Number.isSafeInteger(Number(value)))) return Number(value)
  return value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value)
}
export function CustomerArchiveWorkspace() { return <ArchiveProfileWorkspace kind="customerArchive" /> }
export function SupplierArchiveWorkspace() { return <ArchiveProfileWorkspace kind="supplierArchive" /> }
export function OtherContactArchiveWorkspace() { return <ArchiveProfileWorkspace kind="otherContactArchive" /> }
export function ProjectArchiveWorkspace() { return <ArchiveProfileWorkspace kind="projectArchive" /> }
export function DepartmentArchiveWorkspace() { return <ArchiveProfileWorkspace kind="departmentArchive" /> }

function ArchiveProfileWorkspace({ kind }: { kind: AuxiliaryArchiveKind }) {
  const profile = archiveProfiles[kind]
  const companyId = useCompanyStore(state => state.selectedCompanyId) || ''
  const company = useCompanyStore(state => state.companies.find(row => row.id === companyId))
  const key = JSON.stringify([companyId, kind])
  const read = () => readArchiveWorkspace(companyId, invoke, { preview: !isTauri, storage: !isTauri ? window.localStorage : undefined })
  const collection = useScopedCollection<ArchiveData>(key, async () => [await read()], Boolean(companyId && company))
  const data = collection.rows[0]
  let category: ArchiveData['categories'][number] | null = null, categoryError = ''
  try { category = data ? archiveCategory(data.categories, kind) : null } catch (failure) { categoryError = String(failure) }
  const items: AuxiliaryItem[] = (data?.items || []).filter(row => row.category_id === category?.id).sort((a,b) => a.code.localeCompare(b.code,'zh-CN'))
  const [query,setQuery] = useState(''), [status,setStatus] = useState('all')
  const [page,setPage] = useState(1), [pageSize,setPageSize] = useState(20)
  const [viewing,setViewing] = useState<AuxiliaryItem | null>(null), [editing,setEditing] = useState<AuxiliaryItem | null | undefined>()
  const [draft,setDraft] = useState<Draft>(freshDraft), [toggle,setToggle] = useState<AuxiliaryItem | null>(null)
  const [rules,setRules] = useState(false), [auditView,setAuditView] = useState<Audit | null>(null)
  const [busy,setBusy] = useState(false), [ack,setAck] = useState(false), [uncertain,setUncertain] = useState(false)
  const [notice,setNotice] = useState(''), [error,setError] = useState('')
  const epoch = useRef(0), originalDraft = useRef('')
  const logs = useScopedCollection<Audit>(key, async () => {
    if (!isTauri) return []
    const rows = await invoke<any[]>('get_operation_audit_logs',{companyId,moduleName:'基础档案'})
    if (!Array.isArray(rows) || rows.some(row=>row.company_id!==companyId||row.module_name!=='基础档案')) throw new Error('档案日志归属无效')
    return rows.map(row=>{let detail;try{detail=JSON.parse(row.detail)}catch{throw new Error('档案日志内容损坏')}if(!detail?.before&&!detail?.after)throw new Error('档案日志缺少原定义');return {...row,before:detail.before||null,after:detail.after||null}}).filter(row=>[row.before,row.after].some(item=>item?.category_id===category?.id)).slice(0,50)
  }, rules && Boolean(category))
  useEffect(()=>{epoch.current++;setViewing(null);setEditing(undefined);setToggle(null);setRules(false);setAuditView(null);setBusy(false);setAck(false);setUncertain(false);setNotice('');setError('');setQuery('');setStatus('all');setPage(1)},[key])
  useEffect(()=>{setPage(1)},[query,status])
  const writable = collection.ready && Boolean(category) && !categoryError && company?.is_active === 1 && !busy && !uncertain
  const filtered = items.filter(row=>(status==='all'||row.is_enabled===(status==='enabled'?1:0))&&[row.code,row.name,...Object.values(metadata(row))].map(display).join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const pagination = paginateOperationalRows(filtered,page,pageSize)
  const subjectName = (code: unknown) => data?.accounts.find(row=>row.code===code)?.name || '当前科目未提供'
  const subjectLabel = (row: AuxiliaryItem) => {const code=metadata(row).subject;return code ? String(code)+' · '+subjectName(code) : '未登记'}
  const refresh = async () => {if(busy)return;const stamp=collection.captureScope();setViewing(null);setNotice('');setError('');await collection.refresh();if(collection.isCurrent(stamp))setUncertain(false)}
  const openEditor = (row: AuxiliaryItem | null) => {if(!writable)return;try{const value=row?{code:row.code,name:row.name,metadata:readArchiveMetadata(row.remarks)}:freshDraft();setDraft(value);originalDraft.current=JSON.stringify(value);setEditing(row);setError('')}catch(failure){setNotice(String(failure))}}
  const closeEditor = async () => {if(!busy&&(JSON.stringify(draft)===originalDraft.current||await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的档案修改？' })))setEditing(undefined)}
  const save = async (event: FormEvent) => {
    event.preventDefault();if(!writable||!category||!data||editing===undefined)return
    const stamp=collection.captureScope(),version=epoch.current,original=editing
    setBusy(true);setError('');let received=false
    try{
      const current=await read();if(!collection.isCurrent(stamp)||version!==epoch.current)return
      const actualCategory=archiveCategory(current.categories,kind);if(actualCategory?.id!==category.id)throw new Error('档案类别已变化，请刷新后重试')
      if(original)assertArchiveCurrent(original,current.items.find(row=>row.id===original.id))
      const value=validateArchiveDraft(kind,draft,current.accounts,companyId)
      if(current.items.some(row=>row.id!==original?.id&&row.category_id===category.id&&row.code===value.code))throw new Error('同类别档案编码已存在')
      const input={company_id:companyId,category_id:category.id,code:value.code,name:value.name,remarks:archivePrefix+JSON.stringify(value.metadata)}
      const saved=isTauri?await invoke<AuxiliaryItem>(original?'update_auxiliary_item':'create_auxiliary_item',original?{id:original.id,input:{...input,expected_item:original}}:{input}):saveArchivePreviewItem(window.localStorage,{...original,...input,id:original?.id||crypto.randomUUID(),is_enabled:original?.is_enabled??1},original,current.categories)
      received=true
      if(!collection.isCurrent(stamp)||version!==epoch.current)return
      if(!saved||!saved.id||original&&saved.id!==original.id||Object.keys(input).some(key=>saved[key]!==input[key])||saved.is_enabled!==(original?.is_enabled??1))throw new Error('保存回读不一致，请刷新核对实际档案，勿重复创建')
      setEditing(undefined);setNotice('档案已保存。');await collection.refresh()
    }catch(failure){if(collection.isCurrent(stamp)&&version===epoch.current){setError(String(failure));if(received)setUncertain(true)}}finally{if(collection.isCurrent(stamp)&&version===epoch.current)setBusy(false)}
  }
  const changeStatus = async () => {
    if(!writable||!toggle||!ack)return
    const stamp=collection.captureScope(),version=epoch.current,original=toggle
    setBusy(true);setError('');let received=false
    try{
      const current=await read();if(!collection.isCurrent(stamp)||version!==epoch.current)return
      assertArchiveCurrent(original,current.items.find(row=>row.id===original.id))
      if(!original.is_enabled)validateArchiveDraft(kind,{code:original.code,name:original.name,metadata:readArchiveMetadata(original.remarks)},current.accounts,companyId)
      const wanted={...original,is_enabled:original.is_enabled===1?0:1}
      const saved=isTauri?await invoke<AuxiliaryItem>('toggle_auxiliary_item',{id:original.id,companyId,expectedItem:original}):saveArchivePreviewItem(window.localStorage,wanted,original,current.categories)
      received=true;if(!collection.isCurrent(stamp)||version!==epoch.current)return
      try{assertArchiveCurrent(wanted,saved)}catch{throw new Error('状态回读不一致，请刷新核对实际档案')}
      setToggle(null);setNotice('档案状态已更新。');await collection.refresh()
    }catch(failure){if(collection.isCurrent(stamp)&&version===epoch.current){setError(String(failure));if(received)setUncertain(true)}}finally{if(collection.isCurrent(stamp)&&version===epoch.current)setBusy(false)}
  }
  const fields = profile.fields
  const exportRows = filtered.map(row=>{const value=metadata(row);return [row.code,row.name,...fields.map(item=>exportValue(value[item.key],item.type)),String(value.subject||''),row.is_enabled===1?'启用':'停用',archiveMetadataIssue(row)]})
  const identity = (row: AuxiliaryItem) => <button type="button" aria-label={'查看档案 '+row.name+' '+row.code} onClick={()=>{setViewing(row);setError('')}} className="break-words text-left font-medium text-[#145369] underline dark:text-[#67c6df]">{row.name}<span className={'mt-1 block text-xs font-normal '+muted}>{row.code}</span></button>
  const actions = (row: AuxiliaryItem) => <div className="flex justify-end gap-1"><button title="查看档案" aria-label={'查看定义 '+row.code} onClick={()=>setViewing(row)} className={icon}><Eye className="h-3.5 w-3.5"/></button><button title="编辑档案" aria-label={'编辑档案 '+row.code} disabled={!writable||Boolean(archiveMetadataIssue(row))} onClick={()=>openEditor(row)} className={icon}><FilePenLine className="h-3.5 w-3.5"/></button><button title={row.is_enabled?'停用档案':'启用档案'} aria-label={(row.is_enabled?'停用档案 ':'启用档案 ')+row.code} disabled={!writable} onClick={()=>{setToggle(row);setAck(false);setError('')}} className={icon}><Power className="h-3.5 w-3.5"/></button></div>
  return <div className="min-h-full min-w-0 bg-white p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100" data-operational-export-root>
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 py-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">{profile.title}</h1><p className={'mt-1 break-words text-xs '+muted}>{company?.name||'未选择账套'}</p></div><div className="flex min-w-0 flex-wrap gap-2"><OperationalExportActions sourceResource="settings" title={profile.title} companyName={company?.name} exportHeaders={['编码','名称',...fields.map(item=>item.label),'默认科目编码登记','状态','资料异常']} exportRows={exportRows} disabled={!collection.ready||Boolean(categoryError)||!category||uncertain} onNotice={setNotice}/><button aria-label="刷新档案" title="刷新档案" disabled={busy} onClick={()=>void refresh()} className={icon}><RefreshCw className="h-4 w-4"/></button><button onClick={()=>{setRules(true);setError('')}} className={button}><SlidersHorizontal className="h-3.5 w-3.5"/>规则与日志</button><button disabled={!writable} onClick={()=>openEditor(null)} className={primaryButton}><Plus className="h-3.5 w-3.5"/>新增{profile.title}</button></div></header>
    <nav aria-label="基础档案" className="flex flex-wrap gap-x-4 gap-y-2 border-b border-slate-200 py-3 text-xs dark:border-[#26303d]">{allProfiles.map(([id,item])=><Link key={id} aria-current={id===kind?'page':undefined} className={id===kind?'font-semibold':'text-[#145369] underline dark:text-[#67c6df]'} to={'/settings/'+item.path}>{item.title}</Link>)}<Link to={profile.sourcePath} className="text-[#145369] underline dark:text-[#67c6df]">{profile.sourceLabel}</Link></nav>
    <div className="flex flex-wrap items-end gap-3 border-b border-slate-200 py-3 text-xs dark:border-[#26303d]"><label className="grid min-w-0 flex-1 gap-1">搜索档案<input aria-label="搜索档案" value={query} onChange={event=>setQuery(event.target.value)} className={fieldClass}/></label><label className="grid gap-1">档案状态<select aria-label="档案状态" value={status} onChange={event=>setStatus(event.target.value)} className={fieldClass}><option value="all">全部状态</option><option value="enabled">启用</option><option value="disabled">停用</option></select></label><span className={'pb-2 '+muted}>{collection.ready?filtered.length:'--'} 条</span></div>
    {notice&&<p role="status" className="py-3 text-xs">{notice}</p>}{uncertain&&<p role="alert" className="py-3 text-sm text-red-700 dark:text-red-300">上次保存结果待核对，请刷新实际档案后再操作。</p>}
    {(collection.error||categoryError)&&<p role="alert" className="py-3 text-sm text-red-700 dark:text-red-300">档案读取失败：{collection.error||categoryError}</p>}
    {!companyId?<p className="py-8 text-center text-sm">请选择账套。</p>:collection.loading?<p className="py-8 text-center text-sm">正在读取档案...</p>:collection.ready&&!category?<p role="alert" className="py-8 text-center text-sm">未找到对应的实际辅助类别，请核对辅助核算设置。</p>:null}
    {collection.ready&&category&&<><table aria-label={profile.title+'台账'} className="hidden w-full table-fixed text-left text-xs xl:table"><colgroup><col style={{width:'22%'}}/>{fields.map(item=><col key={item.key} style={{width:'14%'}}/>)}<col style={{width:'16%'}}/><col style={{width:'8%'}}/><col style={{width:'12%'}}/></colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr><th className={cell}>名称 / 编码</th>{fields.map(item=><th key={item.key} className={cell}>{item.label}</th>)}<th className={cell}>默认科目登记</th><th className={cell}>状态</th><th className={cell+' text-right'}>操作</th></tr></thead><tbody>{pagination.rows.map(row=><tr key={row.id}><td className={cell}>{identity(row)}{archiveMetadataIssue(row)&&<p className="mt-1 text-red-700 dark:text-red-300">结构化资料待核对</p>}</td>{fields.map(item=><td key={item.key} className={cell}>{display(metadata(row)[item.key])}</td>)}<td className={cell}>{subjectLabel(row)}</td><td className={cell}>{row.is_enabled?'启用':'停用'}</td><td className={cell}>{actions(row)}</td></tr>)}</tbody></table>
    <div className="divide-y divide-slate-200 xl:hidden dark:divide-[#26303d]">{pagination.rows.map(row=><article key={row.id} className="min-w-0 py-4 text-xs"><div className="flex justify-between gap-3">{identity(row)}<span>{row.is_enabled?'启用':'停用'}</span></div><dl className="my-4 grid min-w-0 grid-cols-2 gap-4">{fields.map(item=><Detail key={item.key} label={item.label} value={metadata(row)[item.key]}/>)}<Detail label="默认科目登记" value={subjectLabel(row)}/></dl>{archiveMetadataIssue(row)&&<p className="mb-3 text-red-700 dark:text-red-300">结构化资料待核对</p>}{actions(row)}</article>)}</div>{pagination.rows.length===0&&<p className="py-8 text-center text-sm">暂无符合条件的档案。</p>}<OperationalPagination page={pagination} onPageChange={setPage} onPageSizeChange={size=>{setPageSize(size);setPage(1)}}/></>}
    {viewing&&collection.ready&&<DocumentDialog title={profile.title+'详情'} onClose={()=>setViewing(null)} width="max-w-3xl"><ArchiveDocument row={viewing} profile={profile} subjectLabel={subjectLabel(viewing)}/></DocumentDialog>}
    {editing!==undefined&&<DocumentDialog title={(editing?'编辑':'新增')+profile.title} onClose={() => void closeEditor()} busy={busy} width="max-w-2xl"><form onSubmit={save}>{error&&<Failure>{error}</Failure>}<fieldset disabled={busy||uncertain} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2"><label className="grid min-w-0 gap-1">档案编码<input aria-label="档案编码" required maxLength={64} value={draft.code} onChange={event=>setDraft({...draft,code:event.target.value})} className={fieldClass}/></label><label className="grid min-w-0 gap-1">档案名称<input aria-label="档案名称" required maxLength={200} value={draft.name} onChange={event=>setDraft({...draft,name:event.target.value})} className={fieldClass}/></label>{fields.map(item=><label key={item.key} className="grid min-w-0 gap-1">{item.label}<input aria-label={item.label} required={item.key==='taxNo'} type={item.type==='date'?'date':item.type==='money'||item.type==='integer'?'number':'text'} min={item.type==='money'||item.type==='integer'?0:undefined} step={item.type==='integer'?1:item.type==='money'?'0.01':undefined} value={typeof draft.metadata[item.key]==='string'?draft.metadata[item.key] as string:''} onChange={event=>setDraft({...draft,metadata:{...draft.metadata,[item.key]:event.target.value}})} className={fieldClass}/></label>)}<div className="grid min-w-0 gap-1"><span>默认科目登记</span><VoucherAccountCombobox label="档案默认科目" value={String(draft.metadata.subject||'')} options={data?.subjects||[]} onChange={subject=>setDraft({...draft,metadata:{...draft.metadata,subject}})} compact/></div>{kind!=='otherContactArchive'&&<label className="grid min-w-0 gap-1 sm:col-span-2">备注<textarea aria-label="备注" value={String(draft.metadata.remark||'')} onChange={event=>setDraft({...draft,metadata:{...draft.metadata,remark:event.target.value}})} className={fieldClass+' min-h-20 py-2'}/></label>}</fieldset><footer className="flex justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button type="button" disabled={busy} onClick={() => void closeEditor()} className={button}>取消</button><button type="submit" disabled={!writable} className={primaryButton}>保存档案</button></footer></form></DocumentDialog>}
    {toggle&&<DocumentDialog title={toggle.is_enabled?'停用档案':'启用档案'} onClose={()=>{if(!busy)setToggle(null)}} busy={busy} width="max-w-xl"><div className="p-4 text-sm">{error&&<Failure>{error}</Failure>}<p className="break-words">{toggle.code} · {toggle.name}</p><p className={'mt-3 text-xs leading-6 '+muted}>更改共享辅助项目的当前状态，不改写原凭证。现有业务模块是否引用该项目，由各模块分别校验。</p><label className="mt-4 flex items-start gap-2 text-xs"><input type="checkbox" disabled={busy} checked={ack} onChange={event=>setAck(event.target.checked)}/>已核对本次状态变更</label></div><footer className="flex justify-end gap-2 border-t border-slate-200 p-3 dark:border-[#26303d]"><button disabled={busy} onClick={()=>setToggle(null)} className={button}>取消</button><button disabled={!ack||!writable} onClick={()=>void changeStatus()} className={primaryButton}>确认变更</button></footer></DocumentDialog>}
    {rules&&<DocumentDialog title="规则与日志" onClose={()=>setRules(false)} width="max-w-3xl"><div className="p-4 text-xs"><p className={'leading-6 '+muted}>本页维护实际辅助核算项目。默认科目、合同、税率、上级部门及人数均为登记字段，不代表自动匹配、合同ID关联、组织树或实时人数。其他往来沿用原职员类别，不迁移或合并历史项目。更改当前档案可能影响按当前名称显示的历史账簿，原凭证快照不自动改写。</p><h3 className="mt-5 font-semibold">最近变更</h3>{!isTauri?<p className="mt-3">浏览器预览没有原生认证审计。</p>:logs.error?<Failure>{logs.error}</Failure>:logs.loading?<p className="mt-3">正在读取日志...</p>:<><p className={'mt-2 '+muted}>本次最多读取200条基础档案日志，当前类别显示最近50条。</p>{logs.rows.map(row=><button key={row.id} onClick={()=>setAuditView(row)} className="flex w-full flex-wrap justify-between gap-2 border-b border-slate-200 py-3 text-left dark:border-[#26303d]"><span>{row.action} · {row.operator}</span><span>{row.created_at||'时间未记录'}</span></button>)}{!logs.rows.length&&<p className="mt-3">没有本次读取范围内的变更。</p>}</>}</div></DocumentDialog>}
    {auditView&&<DocumentDialog title="档案变更原定义" onClose={()=>setAuditView(null)}><div className="grid gap-5 p-4 sm:grid-cols-2">{([['变更前',auditView.before],['变更后',auditView.after]] as const).map(([label,row])=><section key={label} className="min-w-0"><h3 className="mb-3 text-sm font-semibold">{label}</h3>{row?<ArchiveDocument row={row} profile={profile} subjectLabel={String(metadata(row).subject||'未登记')}/>:<p className="text-xs">不存在</p>}</section>)}</div></DocumentDialog>}
  </div>
}
function ArchiveDocument({row,profile,subjectLabel}:{row:AuxiliaryItem;profile:typeof archiveProfiles[AuxiliaryArchiveKind];subjectLabel:string}) {
  const value=metadata(row),issue=archiveMetadataIssue(row)
  const handled=['subject',...profile.fields.map(item=>item.key)]
  return <div className="min-w-0 p-4"><h2 className="break-words text-sm font-semibold">{row.name}</h2><dl className="mt-4 grid min-w-0 gap-4 text-xs sm:grid-cols-2"><Detail label="档案编码" value={row.code}/><Detail label="当前状态" value={row.is_enabled?'启用':'停用'}/><Detail label="实际辅助项目ID" value={row.id}/><Detail label="实际类别ID" value={row.category_id}/>{profile.fields.map(item=><Detail key={item.key} label={item.label} value={value[item.key]}/>)}<Detail label="默认科目编码登记" value={subjectLabel}/></dl>{issue&&<Failure>{issue}</Failure>}<details className="mt-5 border-t border-slate-200 pt-3 text-xs dark:border-[#26303d]"><summary className="cursor-pointer">其他登记与原始备注</summary><dl className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">{Object.entries(value).filter(([key])=>!handled.includes(key)).map(([key,content])=><Detail key={key} label={key} value={content}/>)}</dl><pre className="mt-4 whitespace-pre-wrap break-all text-xs">{row.remarks??'未登记'}</pre></details></div>
}
function Detail({label,value}:{label:string;value:unknown}) {return <div className="min-w-0"><dt className={muted}>{label}</dt><dd className="mt-1 break-words [overflow-wrap:anywhere]">{display(value)}</dd></div>}
function Failure({children}:{children:ReactNode}) {return <p role="alert" className="p-3 text-sm text-red-700 dark:text-red-300">{children}</p>}
