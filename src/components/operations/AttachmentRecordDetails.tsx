import {Link} from 'react-router-dom'
import {DocumentDialog} from './DocumentDialog'
import {attachmentKinds,attachmentSources,type AttachmentView} from '../../lib/attachmentOriginals'

export const attachmentStateLabel=(state:string)=>({stored:'原件已归档',missing:'未保存原件',deleted:'原件已删除'}[state]||'原件状态未核清')
export const attachmentSourceLabel=(value:string|null)=>attachmentSources.find(([key])=>key===value)?.[1]||'旧来源未分类'
export const attachmentTargetStatus=(value:string)=>value.split(' / ').map(v=>({draft:'草稿',approved:'已审核',reversed:'已红冲',pending:'待确认',verified:'已认证',matched:'已匹配',confirmed:'已确认',submitted:'已报送',archived:'已归档',active:'生效',completed:'已完成',suspended:'暂停',missing:'资料缺失'}[v]||v)).join(' / ')
export function attachmentDate(value:string|null){
  if(!value)return '未记录'
  const iso=/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(value)?value.replace(' ','T')+'Z':value
  if(!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(iso))return value+'（时区未核清）'
  const date=new Date(iso);return Number.isFinite(date.getTime())?date.toLocaleString('zh-CN',{hour12:false}):value+'（日期未核清）'
}
export function AttachmentRecordDetails({view,onClose}:{view:AttachmentView;onClose:()=>void}){
  const r=view.raw,meta=r.record
  const fields=[['附件名称',meta.file_name],['文件名格式',meta.file_format],['登记大小',`${meta.file_size} 字节`],['来源分类',attachmentSourceLabel(r.source_resource)],['原来源文字',meta.module_name],['账期',meta.period],['关联类型',attachmentKinds.find(([key])=>key===r.entity_kind)?.[1]||'未核实实体'],['实际单据编号',view.target?.label||'未关联真实单据'],['实体ID',r.entity_id||'未登记'],['旧关联文本',!r.entity_kind?meta.related_document||'未登记':'不适用'],['当前维护限制',view.readonlyReason||'开放账期，可按权限维护'],['原件状态',attachmentStateLabel(r.original_state)],['原件内容类型',r.original_mime||'未保存原件'],['原件SHA-256',r.original_sha256||'未保存原件'],['原登记校验值',meta.checksum],['内容首次归档人',r.original_stored_by||'未记录'],['内容首次归档时间',attachmentDate(r.original_stored_at)],['最近操作人',meta.operator||'未记录'],['登记时间',attachmentDate(meta.created_at)],['最后维护时间',attachmentDate(meta.updated_at)],['原件删除人',r.original_deleted_by||'未删除'],['原件删除时间',r.original_deleted_at?attachmentDate(r.original_deleted_at):'未删除'],['记录ID',meta.id]]
  return <DocumentDialog title="附件原始登记" width="max-w-3xl" onClose={onClose}><div className="min-w-0 p-4 text-xs"><dl className="grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] gap-3">{fields.map(([label,value])=><div className="contents" key={label}><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd></div>)}</dl>{r.entity_kind==='voucher'&&r.entity_id&&<Link onClick={onClose} className="mt-4 inline-block text-[#145369] underline dark:text-[#67c6df]" to={`/vouchers/detail/${encodeURIComponent(r.entity_id)}`}>查看关联凭证</Link>}</div></DocumentDialog>
}
