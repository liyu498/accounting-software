import {attachmentEntityResources} from './attachmentOriginalWorkflow.js'

const keys={periods:'accounting-preview-periods-v1',voucher:'accounting-preview-vouchers-v1',invoice:'accounting-preview-invoices-v1',agency:'accounting-preview-agency-data-v1',documents:'accounting-preview-document-business-data-v2',companies:'accounting-preview-companies-v1',legacy:'accounting_local_attachment_records_v1'}
function read(storage,key,fallback){const text=storage.getItem(key);if(text===null)return fallback;try{return JSON.parse(text)}catch{throw Error('附件业务来源存储损坏，请先恢复资料')}}
function rows(value){if(!Array.isArray(value)||value.some(v=>!v||typeof v!=='object'||typeof v.id!=='string'||!v.id)||new Set(value.map(v=>v.id)).size!==value.length)throw Error('附件业务来源列表无效或ID重复');return value}
export function attachmentSourceStamp(storage){return JSON.stringify(Object.values(keys).map(key=>[key,storage.getItem(key)]))}
export function previewAttachmentPeriods(storage,company){return rows(read(storage,keys.periods,[])).filter(p=>p.company_id===company)}
export function requireAttachmentPeriod(storage,company,period){
  const matching=previewAttachmentPeriods(storage,company).filter(p=>`${p.period_year}-${String(p.period_month).padStart(2,'0')}`===period)
  if(matching.length!==1||matching[0].status!=='open')throw Error('附件账期不存在或已关闭，仅可查看原记录')
  return matching[0]
}
export function previewAttachmentTargets(storage,company,period,kind){
  if(!attachmentEntityResources[kind])throw Error('不支持的附件实体类型')
  const periods=previewAttachmentPeriods(storage,company)
  let source
  if(kind==='voucher'||kind==='invoice')source=read(storage,keys[kind],[])
  else if(kind==='document'||kind==='order'){
    const doc=read(storage,keys.documents,{documentRecords:[],businessOrders:[]})
    source=doc[kind==='document'?'documentRecords':'businessOrders']
  }else{
    const agency=read(storage,keys.agency,{})
    if(!agency||typeof agency!=='object'||Array.isArray(agency))throw Error('附件业务来源登记损坏')
    const field={bank_transaction:'bankTransactions',tax_task:'taxDeclarationTasks',contract:'contracts'}[kind]
    source=Object.hasOwn(agency,field)?agency[field]:[]
  }
  let open=true;try{requireAttachmentPeriod(storage,company,period)}catch{open=false}
  return rows(source).filter(r=>(r.company_id??r.companyId)===company).flatMap(row=>{
    const r=row,ownPeriod=kind==='contract'?null:(kind==='voucher'||kind==='invoice')?periods.find(p=>p.id===r.period_id):null
    const actualPeriod=kind==='contract'?null:ownPeriod?`${ownPeriod.period_year}-${String(ownPeriod.period_month).padStart(2,'0')}`:kind==='voucher'||kind==='invoice'?null:r.period
    if(kind!=='contract'&&actualPeriod!==period)return []
    const status=kind==='tax_task'?r.declaration_status:kind==='contract'?`${r.status} / ${r.archive_status}`:r.status||''
    const voucherId=r.voucher_id??r.voucherId
    const editable=kind==='voucher'?r.status==='draft'&&!r.is_deleted:kind==='invoice'?r.status==='pending'&&!voucherId:kind==='tax_task'?r.declaration_status==='draft'&&!r.confirmed_at&&!r.receipt_no:kind==='contract'?r.status==='active'&&['pending','missing'].includes(r.archive_status):!voucherId&&{bank_transaction:['待处理','待确认','已匹配','异常'],document:['待审核','待确认','异常'],order:['待确认','处理中','异常']}[kind].includes(r.status)
    const label=kind==='voucher'?r.voucher_number:kind==='invoice'?r.invoice_no:kind==='bank_transaction'?r.serial_no:kind==='document'?r.document_code??r.documentCode:kind==='order'?r.order_no??r.orderNo:kind==='tax_task'?`${r.form_name} / ${r.tax_type}`:r.contract_no
    if(typeof label!=='string'||!label.trim())throw Error('附件实际业务编号缺失')
    return [{id:r.id,kind,label,period:actualPeriod,status,can_associate:open&&editable,readonly_reason:!open?'附件账期不存在或已关闭':editable?'':'对象已审核、已生成凭证、已确认或已归档，仅可查看附件',revision:JSON.stringify(r)}]
  })
}
export function legacyAttachmentRows(storage,company,period=null){
  return rows(read(storage,keys.legacy,[])).filter(r=>r.companyId===company&&(!period||r.period===period)).map(r=>({record:{id:r.id,record_kind:'attachment',company_id:r.companyId,period:r.period,module_name:r.sourceModule||'旧来源未核清',operation:null,file_name:r.fileName,file_size:r.fileSize,file_format:r.fileFormat,checksum:r.checksum,status:r.status,row_count:null,column_preview:null,preview_rows:null,validation_note:null,written_row_count:null,failed_row_count:null,failure_rows:null,related_document:r.relatedDocument||null,operator:r.operator||'',created_at:r.createdAt||'',updated_at:r.createdAt||''},source_resource:null,entity_kind:null,entity_id:null,original_id:null,original_sha256:null,original_size:null,original_mime:null,original_stored_by:null,original_stored_at:null,original_deleted_at:null,original_deleted_by:null,original_state:'missing'}))
}
