import { confirmAction } from '../../components/ui/ConfirmDialog'
import { FilePenLine, LockKeyhole, RefreshCw, SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChinaRegionSelect } from '../../components/forms/ChinaRegionSelect'
import { DocumentDialog } from '../../components/operations/DocumentDialog'
import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { accountingSystemLabels } from '../../lib/constants'
import { buildEnableYearOptions, enterpriseTypeOptions, industryOptions, withCurrentReferenceOption } from '../../lib/companyReferenceData.js'
import { assertCompanyProfileCurrent, companyProfileDraft, companyProfileInput, validateCompanyProfileContext } from '../../lib/companyProfileWorkflow.js'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { invoke, isTauri } from '../../lib/tauri'
import { useScopedCollection } from '../../lib/useScopedCollection'
import { useCompanyStore, type Company } from '../../stores/companyStore'

type Context={company:Company;policy_locked:boolean}
type Draft=Record<string,string>
type Audit={id:string;action:string;operator:string;created_at:string;before:Company|null;after:Company|null}
const buttonBase = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 border px-2 text-xs disabled:cursor-not-allowed disabled:opacity-40'
const button = buttonBase + ' border-slate-300 hover:bg-slate-50 dark:border-[#2e3a4a] dark:hover:bg-[#1a232e]'
const primaryButton = buttonBase + ' border-[#145369] bg-[#145369] text-white hover:bg-[#0f4052] dark:border-[#1a6780] dark:bg-[#1a6780] dark:hover:bg-[#1f7894]'
const field='h-9 w-full min-w-0 border border-slate-300 bg-white px-2 text-sm text-slate-900 dark:border-[#2e3a4a] dark:bg-[#141b23] dark:text-slate-100'
const muted='text-slate-600 dark:text-slate-400'
const groups:Array<{title:string;fields:Array<[keyof Company,string]>}>=[
  {title:'账套主体',fields:[['code','企业编码'],['name','企业名称'],['tax_id','纳税人识别号'],['tax_type','纳税人类型登记']]},
  {title:'会计口径',fields:[['accounting_system','会计制度'],['enable_year','启用年登记'],['enable_month','启用月登记']]},
  {title:'联系与地区',fields:[['contact','联系人'],['phone','联系电话登记'],['email','电子邮箱登记'],['address','办公地址登记'],['province','省份登记'],['city','城市登记'],['district','区县登记']]},
  {title:'服务与分类',fields:[['industry','行业登记'],['enterprise_type','企业类型登记'],['service_start','服务开始日期登记'],['service_end','服务结束日期登记']]}
]
const display=(key:keyof Company,value:unknown):string=>value===null||value===undefined||value===''?'未登记':key==='accounting_system'?(accountingSystemLabels[String(value)]||String(value)):key==='tax_type'?({general:'一般纳税人',small:'小规模纳税人'}[String(value)]||String(value)):String(value)
const mask=(value:string|null)=>value?'****'+value.slice(-4):'未登记'
const validDate=(value:string)=>{const date=new Date(value+'T00:00:00Z');return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value}
const accountingSystems=Object.entries(accountingSystemLabels)

export function CompanyInfoWorkspace(){
  const selectedCompanyId=useCompanyStore(state=>state.selectedCompanyId)||''
  const updateCompany=useCompanyStore(state=>state.updateCompany)
  const key=selectedCompanyId
  const profileReads=useRef(0)
  const read=async():Promise<Context>=>{
    const stamp=collection.captureScope(),request=++profileReads.current
    const current=validateCompanyProfileContext(await invoke<Context>('get_company_profile_context',{id:selectedCompanyId}),selectedCompanyId)
    if(collection.isCurrent(stamp)&&request===profileReads.current)useCompanyStore.setState(state=>({companies:state.companies.map(row=>row.id===selectedCompanyId?current.company:row)}))
    return current
  }
  const collection=useScopedCollection<Context>(key,async()=>[await read()],Boolean(selectedCompanyId))
  const context=collection.rows[0],company=context?.company
  const [editing,setEditing]=useState(false),[draft,setDraft]=useState<Draft>({})
  const [busy,setBusy]=useState(false),[ack,setAck]=useState(false),[uncertain,setUncertain]=useState(false)
  const [notice,setNotice]=useState(''),[error,setError]=useState('')
  const [rules,setRules]=useState(false),[auditView,setAuditView]=useState<Audit|null>(null)
  const epoch=useRef(0),initialDraft=useRef(''),original=useRef<Company|null>(null)
  const logs=useScopedCollection<Audit>(key,async()=>{
    if(!isTauri)return []
    const rows=await invoke<any[]>('get_operation_audit_logs',{companyId:selectedCompanyId,moduleName:'企业资料'})
    if(!Array.isArray(rows)||rows.some(row=>row.company_id!==selectedCompanyId||row.module_name!=='企业资料'||row.object_ref!==selectedCompanyId))throw new Error('企业资料日志归属无效')
    return rows.map(row=>{let detail;try{detail=JSON.parse(row.detail)}catch{throw new Error('企业资料日志内容损坏')}if(!detail?.before&&!detail?.after)throw new Error('企业资料日志缺少原定义');for(const value of [detail.before,detail.after].filter(Boolean))validateCompanyProfileContext({company:value,policy_locked:false},selectedCompanyId);return {...row,before:detail.before||null,after:detail.after||null}}).slice(0,50)
  },rules&&Boolean(selectedCompanyId))
  useEffect(()=>{epoch.current++;setEditing(false);setRules(false);setAuditView(null);setBusy(false);setAck(false);setUncertain(false);setNotice('');setError('');original.current=null},[key])
  const writable=collection.ready&&Boolean(company)&&company.is_active===1&&company.is_deleted===0&&!busy&&!uncertain
  const refresh=async()=>{if(busy)return;const stamp=collection.captureScope();setNotice('');setError('');await collection.refresh();if(collection.isCurrent(stamp))setUncertain(false)}
  const openEditor=()=>{if(!writable||!company)return;const value=companyProfileDraft(company);original.current=company;initialDraft.current=JSON.stringify(value);setDraft(value);setAck(false);setError('');setEditing(true)}
  const closeEditor=async ()=>{if(!busy&&(JSON.stringify(draft)===initialDraft.current||await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '放弃尚未保存的企业资料修改？' })))setEditing(false)}
  const change=(key:string,value:string)=>setDraft(current=>({...current,[key]:value}))
  const save=async(event:FormEvent)=>{
    event.preventDefault();if(!writable||!ack||!context||!original.current)return
    const stamp=collection.captureScope(),version=epoch.current,before=original.current
    setBusy(true);setError('')
    try{
      const current=await read();if(!collection.isCurrent(stamp)||version!==epoch.current)return
      assertCompanyProfileCurrent(before,current.company)
      const input=companyProfileInput(current,draft)
      await updateCompany(selectedCompanyId,input)
      if(!collection.isCurrent(stamp)||version!==epoch.current)return
      setEditing(false);setNotice('企业资料已保存。');await collection.refresh()
    }catch(failure){if(collection.isCurrent(stamp)&&version===epoch.current){setError(documentErrorMessage(failure));if((failure as Error)?.name==='CompanyProfileReceiptError')setUncertain(true)}}finally{if(collection.isCurrent(stamp)&&version===epoch.current)setBusy(false)}
  }
  const exportRows:Array<Array<string|number>>=company?groups.flatMap(group=>group.fields.map(([key,label])=>[label,company[key]===null||company[key]===undefined?'':typeof company[key]==='number'?company[key] as number:display(key,company[key])])):[]
  const editorField=(name:string,label:string,type='text')=><label className="grid min-w-0 gap-1">{label}<input aria-label={label} required={name==='code'||name==='name'} maxLength={name==='address'?4000:name==='code'?64:name==='name'?200:400} type={type} value={draft[name]||''} onChange={event=>change(name,event.target.value)} className={field}/></label>
  return <div className="min-h-full min-w-0 bg-white p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100" data-operational-export-root>
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 py-3 dark:border-[#26303d]"><div className="min-w-0"><h1 className="text-base font-semibold">企业资料</h1><p className={'mt-1 break-words text-xs '+muted}>{company?.code||'未选择账套'}{company?' · '+(company.is_active?'启用':'停用'):''}</p></div><div className="flex min-w-0 flex-wrap gap-2"><OperationalExportActions sourceResource="settings" title="企业资料" companyName={company?.name} exportHeaders={['资料项目','原登记值']} exportRows={exportRows} disabled={!collection.ready||uncertain} onNotice={setNotice}/><button aria-label="刷新企业资料" title="刷新企业资料" disabled={busy} onClick={()=>void refresh()} className={button+' w-8 px-0'}><RefreshCw className="h-4 w-4"/></button><button onClick={()=>setRules(true)} className={button}><SlidersHorizontal className="h-3.5 w-3.5"/>规则与日志</button><button onClick={openEditor} disabled={!writable} className={primaryButton}><FilePenLine className="h-3.5 w-3.5"/>编辑资料</button></div></header>
    <nav aria-label="主体资料关联" className="flex flex-wrap gap-x-4 gap-y-2 border-b border-slate-200 py-3 text-xs dark:border-[#26303d]"><Link to="/settings/accounts" className="text-[#145369] underline dark:text-[#67c6df]">账户登记</Link><Link to="/settings/period-management" className="text-[#145369] underline dark:text-[#67c6df]">结账管理</Link><Link to="/settings/tax-adapters" className="text-[#145369] underline dark:text-[#67c6df]">税务接口配置</Link></nav>
    {notice&&<p role="status" className="py-3 text-xs">{notice}</p>}{uncertain&&<Failure>上次保存结果待核对，请刷新实际企业资料后再操作。</Failure>}
    {collection.error&&<Failure>企业资料读取失败：{documentErrorMessage(collection.error)}</Failure>}
    {!selectedCompanyId?<p className="py-8 text-center text-sm"><Link to="/" className="text-[#145369] underline dark:text-[#67c6df]">返回机构首页选择账套</Link>，再查看企业资料。</p>:collection.loading?<p className="py-8 text-center text-sm">正在读取企业资料...</p>:null}
    {collection.ready&&company&&<CompanyDocument company={company} locked={context.policy_locked}/>}
    {editing&&context&&<DocumentDialog title="编辑企业资料" onClose={() => void closeEditor()} busy={busy} width="max-w-3xl"><form onSubmit={save}><p className={'break-words border-b border-slate-200 px-4 py-3 text-xs dark:border-[#26303d] '+muted}>{company?.code} · {company?.name}</p>{error&&<Failure>{error}</Failure>}<fieldset disabled={busy||uncertain} className="grid min-w-0 gap-4 p-4 text-xs sm:grid-cols-2">{editorField('code','企业编码')}{editorField('name','企业名称')}{editorField('tax_id','纳税人识别号')}<label className="grid min-w-0 gap-1">纳税人类型登记<select aria-label="纳税人类型登记" value={draft.tax_type||''} onChange={event=>change('tax_type',event.target.value)} className={field}><option value="">未登记</option>{withCurrentReferenceOption(['general','small'],draft.tax_type).map(value=><option key={value} value={value}>{display('tax_type',value)}</option>)}</select></label>
      <div className="border-t border-slate-200 pt-3 sm:col-span-2 dark:border-[#26303d]">{context.policy_locked?<><h2 className="flex items-center gap-2 font-semibold"><LockKeyhole className="h-3.5 w-3.5"/>会计口径已锁定</h2><dl className="mt-3 grid gap-4 sm:grid-cols-3">{(['accounting_system','enable_year','enable_month'] as const).map((key,index)=><Detail key={key} label={['会计制度','启用年登记','启用月登记'][index]} value={display(key,company?.[key])}/>)}</dl></>:<div className="grid gap-4 sm:grid-cols-2"><label className="grid min-w-0 gap-1">会计制度<select aria-label="会计制度" value={draft.accounting_system||''} onChange={event=>change('accounting_system',event.target.value)} className={field}><option value="">未登记</option>{withCurrentReferenceOption(accountingSystems.map(([key])=>key),draft.accounting_system).map(value=><option key={value} value={value}>{display('accounting_system',value)}</option>)}</select></label><div className="grid grid-cols-2 gap-2"><label className="grid min-w-0 gap-1">启用年登记<select aria-label="启用年登记" value={draft.enable_year||''} onChange={event=>change('enable_year',event.target.value)} className={field}><option value="">未登记</option>{withCurrentReferenceOption(buildEnableYearOptions(new Date().getFullYear(),draft.enable_year),draft.enable_year).map(value=><option key={value}>{value}</option>)}</select></label><label className="grid min-w-0 gap-1">启用月登记<select aria-label="启用月登记" value={draft.enable_month||''} onChange={event=>change('enable_month',event.target.value)} className={field}><option value="">未登记</option>{withCurrentReferenceOption(Array.from({length:12},(_,index)=>String(index+1)),draft.enable_month).map(value=><option key={value}>{value}</option>)}</select></label></div></div>}</div>
      {editorField('contact','联系人')}{editorField('phone','联系电话登记')}{editorField('email','电子邮箱登记','email')}{editorField('address','办公地址登记')}
      <div className="min-w-0 border-t border-slate-200 pt-3 sm:col-span-2 dark:border-[#26303d]"><div className="mb-2 flex items-center justify-between gap-3"><span>注册地区登记</span><button type="button" title="清空地区登记" aria-label="清空地区登记" className={button+' w-8 px-0'} onClick={()=>setDraft(value=>({...value,province:'',city:'',district:''}))}><X className="h-3.5 w-3.5"/></button></div><ChinaRegionSelect value={{province:draft.province||'',city:draft.city||'',district:draft.district||''}} onChange={region=>setDraft(value=>({...value,...region}))} className={field}/></div>
      <label className="grid min-w-0 gap-1">行业登记<select aria-label="行业登记" value={draft.industry||''} onChange={event=>change('industry',event.target.value)} className={field}><option value="">未登记</option>{withCurrentReferenceOption(industryOptions,draft.industry).map(value=><option key={value}>{value}</option>)}</select></label><label className="grid min-w-0 gap-1">企业类型登记<select aria-label="企业类型登记" value={draft.enterprise_type||''} onChange={event=>change('enterprise_type',event.target.value)} className={field}><option value="">未登记</option>{withCurrentReferenceOption(enterpriseTypeOptions,draft.enterprise_type).map(value=><option key={value}>{value}</option>)}</select></label>
      {editorField('service_start','服务开始日期登记',draft.service_start&&!validDate(draft.service_start)?'text':'date')}{editorField('service_end','服务结束日期登记',draft.service_end&&!validDate(draft.service_end)?'text':'date')}
    </fieldset><footer className="border-t border-slate-200 p-4 dark:border-[#26303d]"><label className="mb-4 flex items-start gap-2 text-xs"><input type="checkbox" disabled={busy||uncertain} checked={ack} onChange={event=>setAck(event.target.checked)}/>已核对本次主体资料变更</label><div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={() => void closeEditor()} className={button}>取消</button><button type="submit" disabled={!writable||!ack} className={primaryButton}>保存资料</button></div></footer></form></DocumentDialog>}
    {rules&&<DocumentDialog title="规则与日志" onClose={()=>setRules(false)} width="max-w-3xl"><div className="p-4 text-xs"><p className={'leading-6 '+muted}>本页维护当前账套的主体登记，不代表税务机关身份验证或正式资格变更。已初始化账套不能直接修改或清空会计制度及启用期，迁移流程仍须专门核对。服务期间为登记资料，不代替机构服务合同。重新取数可能使用当前登记，不自动改写原凭证和已归档快照。本页不会保存税局、个税或工商密码，也不发起外部请求。</p><h2 className="mt-5 font-semibold">最近变更</h2>{!isTauri?<p className="mt-3">浏览器预览没有原生认证审计。</p>:logs.error?<Failure>{documentErrorMessage(logs.error)}</Failure>:logs.loading?<p className="mt-3">正在读取日志...</p>:<><p className={'mt-3 '+muted}>本次最多读取200条企业资料日志，显示最近50条。</p>{logs.rows.map(row=><button key={row.id} onClick={()=>setAuditView(row)} className="flex w-full flex-wrap justify-between gap-2 border-b border-slate-200 py-3 text-left dark:border-[#26303d]"><span>{row.action} · {row.operator}</span><span>{row.created_at||'时间未登记'}</span></button>)}{!logs.rows.length&&<p className="mt-3">暂无本次读取范围内的变更。</p>}</>}</div></DocumentDialog>}
    {auditView&&<DocumentDialog title="企业资料变更原定义" onClose={()=>setAuditView(null)}><div className="grid gap-5 p-4 md:grid-cols-2">{([['变更前',auditView.before],['变更后',auditView.after]] as const).map(([label,row])=><section key={label} className="min-w-0"><h2 className="text-sm font-semibold">{label}</h2>{row?<CompanyDocument company={row}/>:<p className="mt-3 text-xs">不存在</p>}</section>)}</div></DocumentDialog>}
  </div>
}
function CompanyDocument({company,locked=false}:{company:Company;locked?:boolean}){return <div className="min-w-0"><h2 className="break-words pt-5 text-base font-semibold">{company.name}</h2>{groups.map(group=><section key={group.title} className="border-b border-slate-200 py-4 dark:border-[#26303d]"><div className="flex flex-wrap items-center justify-between gap-3"><h3 className="text-sm font-semibold">{group.title}</h3>{group.title==='会计口径'&&locked&&<span className={'inline-flex items-center gap-1 text-xs '+muted}><LockKeyhole className="h-3.5 w-3.5"/>已初始化</span>}</div><dl className="mt-4 grid min-w-0 gap-x-6 gap-y-4 text-sm sm:grid-cols-2 xl:grid-cols-3">{group.fields.map(([key,label])=><Detail key={key} label={label} value={display(key,company[key])}/>)}</dl></section>)}<dl className="grid min-w-0 gap-4 py-4 text-xs sm:grid-cols-2"><Detail label="原创建时间" value={company.created_at||'未登记'}/><Detail label="原更新时间" value={company.updated_at||'未登记'}/></dl>{(company.bank_name||company.bank_account)&&<details className="border-t border-slate-200 py-3 text-xs dark:border-[#26303d]"><summary className="cursor-pointer">旧开户登记</summary><dl className="mt-3 grid gap-4 sm:grid-cols-2"><Detail label="原开户行登记" value={company.bank_name||'未登记'}/><Detail label="原账号登记（脱敏）" value={mask(company.bank_account)}/></dl></details>}</div>}
function Detail({label,value}:{label:string;value:string}){return <div className="min-w-0"><dt className={'text-xs '+muted}>{label}</dt><dd className="mt-1 break-words [overflow-wrap:anywhere]">{value}</dd></div>}
function Failure({children}:{children:ReactNode}){return <p role="alert" className="p-3 text-sm text-red-700 dark:text-red-300">{children}</p>}
