import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {attachmentMime,prepareAttachmentFiles,validateAttachment,verifiedAttachmentBytes} from '../src/lib/attachmentOriginalWorkflow.js'
import {previewAttachmentTargets,requireAttachmentPeriod,legacyAttachmentRows} from '../src/lib/attachmentSources.js'

const bytes=new TextEncoder().encode('%PDF-1.7\noriginal evidence\n%%EOF'),sha=createHash('sha256').update(bytes).digest('hex')
const record=()=>({record:{id:'file',record_kind:'attachment',company_id:'a',period:'2026-12',file_name:'evidence.pdf',file_size:bytes.length,checksum:sha,related_document:'v'},source_resource:'vouchers',entity_kind:'voucher',entity_id:'v',original_state:'stored',original_id:'content',original_size:bytes.length,original_sha256:sha,original_mime:'application/pdf',original_deleted_at:null,original_deleted_by:null})
test('attachment original preparation uses actual SHA-256, size and content type',async()=>{
  const file=new File([bytes],'evidence.pdf'),prepared=await prepareAttachmentFiles([file]);assert.equal(prepared[0].sha256,sha);assert.deepEqual(prepared[0].bytes,bytes)
  assert.equal(attachmentMime(new TextEncoder().encode('<svg onload="alert(1)">')),'application/octet-stream')
  assert.equal(attachmentMime(new Uint8Array([137,80,78,71,13,10,26,10])),'image/png')
  await assert.rejects(prepareAttachmentFiles([]));await assert.rejects(prepareAttachmentFiles([new File([],'empty.pdf')]))
  await assert.rejects(prepareAttachmentFiles(Array.from({length:21},()=>file)))
  await assert.rejects(prepareAttachmentFiles([new File([bytes],'../escape.pdf')]))
})
test('attachment verification never regenerates deleted or metadata-only files',async()=>{
  validateAttachment(record());await verifiedAttachmentBytes(record(),bytes)
  await assert.rejects(verifiedAttachmentBytes(record(),new Uint8Array(bytes.length)),/SHA-256/)
  await assert.rejects(verifiedAttachmentBytes({...record(),original_state:'missing'},null),/未保存/)
  assert.throws(()=>validateAttachment({...record(),entity_id:'other'}),/关联/)
  assert.throws(()=>validateAttachment({...record(),original_size:1}),/长度/)
  assert.throws(()=>validateAttachment({...record(),original_state:'deleted'}),/删除/)
})
const storage=values=>({getItem:key=>key in values?JSON.stringify(values[key]):null})
test('preview target selection reads real IDs and open periods without inferring invoice months',()=>{
  const s=storage({'accounting-preview-periods-v1':[{id:'p',company_id:'a',period_year:2026,period_month:12,status:'open'}],'accounting-preview-vouchers-v1':[{id:'v',company_id:'a',period_id:'p',status:'draft',voucher_number:'记-1'},{id:'approved',company_id:'a',period_id:'p',status:'approved',voucher_number:'记-2'},{id:'foreign',company_id:'b',period_id:'p',status:'draft',voucher_number:'记-3'}],'accounting-preview-invoices-v1':[{id:'no-period',company_id:'a',invoice_no:'INV',invoice_date:'2026-12-01',status:'pending'}]})
  requireAttachmentPeriod(s,'a','2026-12');const targets=previewAttachmentTargets(s,'a','2026-12','voucher');assert.equal(targets.length,2);assert.equal(targets[0].id,'v');assert.equal(targets[1].can_associate,false)
  assert.deepEqual(previewAttachmentTargets(s,'a','2026-12','invoice'),[])
  assert.throws(()=>requireAttachmentPeriod(s,'b','2026-12'))
})
test('legacy attachment metadata is not promoted to a real file or verified entity',()=>{
  const rows=legacyAttachmentRows(storage({'accounting_local_attachment_records_v1':[{id:'old',companyId:'a',period:'2026-12',sourceModule:'工资',fileName:'old.pdf',fileSize:1,fileFormat:'PDF',checksum:'fnv',relatedDocument:'记字001',status:'已关联'}]}),'a')
  assert.equal(rows[0].source_resource,null);assert.equal(rows[0].entity_id,null);assert.equal(rows[0].original_state,'missing');assert.equal(rows[0].record.related_document,'记字001')
})
