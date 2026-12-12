import assert from 'node:assert/strict'
import test from 'node:test'
import { browserPreviewAuxiliaryCategories, browserPreviewAuxiliaryItems, browserPreviewAccountAuxiliarySetup } from '../src/lib/browserPreviewAuxiliary.js'
const workflow = await import('../src/lib/archiveProfileWorkflow.js').catch(() => ({}))
const companyId = 'a'
const category = { id: 'customers', company_id: companyId, code: 'CUST', name: '客户', is_system: 1, sort_order: 1 }
const subjects = [{ company_id: companyId, code: '1122', name: '应收账款', is_enabled: 1, is_detail: 1, parent_code: null }]
test('archive metadata rejects damaged structured remarks and preserves unrelated extensions', () => {
  assert.equal(typeof workflow.readArchiveMetadata, 'function', 'strict archive metadata reading is missing')
  const raw = '@archive-profile:{"subject":"1122","taxNo":"original","extra":{"source":false},"budget":"0"}'
  assert.deepEqual(workflow.readArchiveMetadata(raw), { subject: '1122', taxNo: 'original', extra: { source: false }, budget: '0' })
  assert.deepEqual(workflow.readArchiveMetadata('旧备注'), { remark: '旧备注' })
  assert.throws(() => workflow.readArchiveMetadata('@archive-profile:{broken'), /损坏/)
  assert.throws(() => workflow.readArchiveMetadata('@archive-profile:[]'), /无效/)
})
test('archive editing requires actual owned leaf subject codes rather than names', () => {
  assert.equal(typeof workflow.validateArchiveDraft, 'function', 'archive subject validation is missing')
  const draft = { code: 'C1', name: '原客户', metadata: { subject: '1122', taxNo: 'original' } }
  assert.equal(workflow.validateArchiveDraft('customerArchive', draft, subjects, companyId).metadata.subject, '1122')
  for (const subject of ['应收账款', '1122 应收账款', 'wrong']) assert.throws(() => workflow.validateArchiveDraft('customerArchive', { ...draft, metadata: { ...draft.metadata, subject } }, subjects, companyId), /科目/)
  assert.throws(() => workflow.validateArchiveDraft('customerArchive', draft, [{ ...subjects[0], is_enabled: 0 }], companyId), /科目/)
})
test('project budgets and department headcounts retain zero and refuse invalid precision or dates', () => {
  assert.equal(typeof workflow.validateArchiveDraft, 'function', 'archive numeric validation is missing')
  const draft = { code: 'P', name: '项目', metadata: { subject: '1122', budget: '0', start: '2026-11-30' } }
  assert.equal(workflow.validateArchiveDraft('projectArchive', draft, subjects, companyId).metadata.budget, '0')
  for (const budget of ['-1', '0.001', 'NaN', '100000000000']) assert.throws(() => workflow.validateArchiveDraft('projectArchive', { ...draft, metadata: { ...draft.metadata, budget } }, subjects, companyId), /预算/)
  assert.throws(() => workflow.validateArchiveDraft('projectArchive', { ...draft, metadata: { ...draft.metadata, start: '2026-02-30' } }, subjects, companyId), /日期/)
  assert.throws(() => workflow.validateArchiveDraft('departmentArchive', { ...draft, metadata: { subject: '1122', people: '1.5' } }, subjects, companyId), /人数/)
})
test('archive bundles reject foreign or orphaned records rather than displaying another company', () => {
  assert.equal(typeof workflow.validateArchiveBundle, 'function', 'archive collection ownership validation is missing')
  const item = { id: 'c', category_id: category.id, company_id: companyId, code: 'C1', name: '原客户', is_enabled: 1, remarks: null }
  assert.equal(workflow.validateArchiveBundle({ categories: [category], items: [item], accounts: subjects }, companyId).items.length, 1)
  assert.throws(() => workflow.validateArchiveBundle({ categories: [category], items: [{ ...item, company_id: 'b' }], accounts: subjects }, companyId), /账套/)
  assert.throws(() => workflow.validateArchiveBundle({ categories: [category], items: [{ ...item, category_id: 'missing' }], accounts: subjects }, companyId), /类别/)
})
test('archive preview saves retain all companies and unknown sections and surface quota errors', () => {
  assert.equal(typeof workflow.saveArchivePreviewItem, 'function', 'strict archive persistence is missing')
  const document = { categories: [category], items: [], unknown: { keep: true } }, storage = new Map([['accounting-preview-auxiliary-archive-v1', JSON.stringify(document)]])
  const io = { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) }
  const row = { id: 'c', category_id: category.id, company_id: companyId, code: 'C1', name: '客户', is_enabled: 1, remarks: '@archive-profile:{"subject":"1122","taxNo":"original"}' }
  workflow.saveArchivePreviewItem(io, row, null)
  assert.deepEqual(JSON.parse(storage.values().next().value).unknown, { keep: true })
  io.setItem = () => { throw new Error('QuotaExceeded') }
  assert.throws(() => workflow.saveArchivePreviewItem(io, { ...row, name: '修改' }, row), /QuotaExceeded/)
  storage.set('accounting-preview-auxiliary-archive-v1', '{broken')
  assert.throws(() => workflow.saveArchivePreviewItem(io, { ...row, name: '修改' }, row), /损坏/)
})
test('voucher auxiliary selection reads the same persisted archive IDs and names', () => {
  const row = { id:'real-customer-id',category_id:category.id,company_id:companyId,code:'C1',name:'已保存客户',is_enabled:1,remarks:null }
  const storage = { getItem:key=>key==='accounting-preview-auxiliary-archive-v1'?JSON.stringify({categories:[category],items:[row]}):null }
  assert.deepEqual(browserPreviewAuxiliaryCategories(companyId,storage),[category])
  assert.deepEqual(browserPreviewAuxiliaryItems(companyId,storage),[row])
  assert.equal(browserPreviewAccountAuxiliarySetup(companyId,'1122',storage).categories[0].category_id,'customers')
})
