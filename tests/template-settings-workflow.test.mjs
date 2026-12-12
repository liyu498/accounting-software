import assert from 'node:assert/strict'
import test from 'node:test'
import * as workflow from '../src/lib/templateSettingsWorkflow.js'
const entry = (direction, amount = null) => ({ account_code: direction === 'debit' ? '1001' : '6001', account_name: direction === 'debit' ? '现金旧称' : '收入', direction, amount, summary: '原摘要', auxiliary_type: null, auxiliary_id: null })
const record = entries => ({ template: { id: 't', company_id: 'a', type_id: 'type', name: '原模板', entries_json: JSON.stringify(entries) }, entries: entries.map(({ extra, ...row }) => row) })
const refs = { accounts: [{ company_id: 'a', code: '1001', name: '现金新称', is_detail: 1, is_enabled: 1 }, { company_id: 'a', code: '6001', name: '收入', is_detail: 1, is_enabled: 1 }], categories: [], items: [], currencies: [], links: [] }
test('full template entries use authoritative raw JSON and preserve unknown dimensions', () => {
  assert.equal(typeof workflow.readTemplateRecord, 'function', 'complete template reader is missing')
  const entries = [entry('debit', 20.25), entry('credit', 20.25), entry('debit', -.29), entry('credit', -.29), entry('debit'), entry('credit')]
  Object.assign(entries[0], { doc_number: 'D1', quantity: 2, unit_price: 10.125, unit: '件', extra: { keep: true } })
  const result = workflow.readTemplateRecord(record(entries), 'a')
  assert.deepEqual(result.entries, entries)
  const input = workflow.templateSettingsInput({ name: '只改名', typeId: 'type', entries: result.entries }, 'a', [{ id: 'type', company_id: 'a' }], refs)
  assert.deepEqual(JSON.parse(input.entries_json), entries)
})
test('fixed red amounts balance in exact cents while pending amounts stay unknown', () => {
  assert.equal(typeof workflow.templateAmountSummary, 'function')
  assert.deepEqual(workflow.templateAmountSummary([entry('debit', -.29), entry('credit', -.29)]), { debit: -.29, credit: -.29, pending: 0, balanced: true })
  assert.equal(workflow.templateAmountSummary([entry('debit', 1), entry('credit')]).balanced, null)
  for (const amount of [0, .001, Infinity, 999999999999999]) assert.throws(() => workflow.templateSettingsInput({ name: '模板', typeId: 'type', entries: [entry('debit', amount), entry('credit', amount)] }, 'a', [{ id: 'type', company_id: 'a' }], refs), /金额/)
  assert.throws(() => workflow.templateSettingsInput({ name: '模板', typeId: 'type', entries: [entry('debit', .29), entry('credit', .28)] }, 'a', [{ id: 'type', company_id: 'a' }], refs), /平衡/)
})
test('actual current-company leaf subjects and dimensions are checked without replacing snapshots', () => {
  assert.equal(typeof workflow.templateSettingsInput, 'function')
  const entries = [entry('debit', 3), entry('credit', 3)]
  for (const accounts of [[], refs.accounts.map(row => ({ ...row, is_enabled: 0 })), [...refs.accounts, { company_id: 'a', code: '100101', name: '子科目', is_detail: 1, is_enabled: 1, parent_code: '1001' }]]) assert.throws(() => workflow.templateSettingsInput({ name: '模板', typeId: 'type', entries }, 'a', [{ id: 'type', company_id: 'a' }], { ...refs, accounts }), /末级科目/)
  Object.assign(entries[0], { currency_id: 'usd', exchange_rate: 7.25, auxiliary_type: 'cat', auxiliary_id: 'customer', auxiliary_items: [{ auxiliary_category_id: 'cat', auxiliary_item_id: 'customer' }] })
  const dimensions = { ...refs, currencies: [{ company_id: 'a', id: 'usd', exchange_rate: 7.2 }], categories: [{ company_id: 'a', id: 'cat' }], items: [{ company_id: 'a', id: 'customer', category_id: 'cat', is_enabled: 1 }], links: [{ company_id: 'a', account_code: '1001', auxiliary_category_id: 'cat' }] }
  assert.deepEqual(JSON.parse(workflow.templateSettingsInput({ name: '模板', typeId: 'type', entries }, 'a', [{ id: 'type', company_id: 'a' }], dimensions).entries_json), entries)
  assert.throws(() => workflow.templateSettingsInput({ name: '模板', typeId: 'type', entries }, 'a', [{ id: 'type', company_id: 'a' }], { ...dimensions, links: [] }), /辅助/)
  assert.throws(() => workflow.readTemplateRecord(record(entries), 'b'), /账套/)
  assert.throws(() => workflow.readTemplateRecord({ ...record(entries), template: { ...record(entries).template, entries_json: 'broken' } }, 'a'), /分录/)
})
test('browser mutations reject corruption, conflicts and failed persistence without deleting foreign records', () => {
  assert.equal(typeof workflow.saveTemplatePreview, 'function')
  const entries = [entry('debit'), entry('credit')], original = record(entries), other = { ...record(entries), template: { ...record(entries).template, id: 'foreign', company_id: 'b' }, extra: 'keep' }
  let raw = JSON.stringify([original, other])
  const storage = { getItem: () => raw, setItem: (_, value) => { raw = value } }
  const updated = { ...original, template: { ...original.template, name: '新名称' } }
  workflow.saveTemplatePreview(storage, 'templates', 'a', updated, original)
  assert.deepEqual(JSON.parse(raw)[1], other)
  assert.throws(() => workflow.saveTemplatePreview(storage, 'templates', 'a', updated, original), /变化/)
  raw = '{bad'; assert.throws(() => workflow.saveTemplatePreview(storage, 'templates', 'a', updated, original), /损坏/)
  raw = JSON.stringify([original]); storage.setItem = () => { throw new Error('QuotaExceeded') }
  assert.throws(() => workflow.saveTemplatePreview(storage, 'templates', 'a', updated, original), /QuotaExceeded/)
  assert.deepEqual(JSON.parse(raw), [original])
})
test('malformed optional dimensions are rejected before a document can reach rendering or storage', () => {
  for (const changes of [{ doc_number: {} }, { quantity: '2' }, { auxiliary_items: 'broken' }, { auxiliary_items: [{ auxiliary_category_id: 'cat' }] }]) {
    const entries = [entry('debit'), entry('credit')]
    Object.assign(entries[0], changes)
    assert.throws(() => workflow.readTemplateRecord(record(entries), 'a'), /分录/)
  }
})
