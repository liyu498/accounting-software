import assert from 'node:assert/strict'
import test from 'node:test'
import * as workflow from '../src/lib/reportFormulaWorkflow.js'
const scope = { companyId: 'a', accountingSystem: 'enterprise' }
const template = { id: 'custom', company_id: 'a', accounting_system: 'enterprise', is_system: 0, is_statutory: 0, template_code: 'CUSTOM', template_name: '账套利润表', report_type: 'income_statement', form_code: null, reporting_frequency: '月报', created_at: null }
const item = { id: 'total', template_id: 'custom', item_code: 'IS015', item_name: '净利润', parent_id: null, item_level: 1, sort_order: 10, line_number: '15', formula: null, is_total: 1, calculation_sign: 1, is_enabled: 1 }
const accounts = [{ company_id: 'a', code: '1001', name: '现金', is_enabled: 1, is_detail: 1 }, { company_id: 'a', code: '6001', name: '收入', is_enabled: 1, is_detail: 1 }]
test('automatic report totals remain null-formula records during metadata editing', () => {
  assert.equal(typeof workflow.reportItemInput, 'function', 'automatic total editing workflow is missing')
  const input = workflow.reportItemInput({ ...workflow.reportItemDraft(item), itemName: '净利润新名称' }, template, [item], accounts, scope, item)
  assert.equal(input.formula, '')
  assert.equal(input.is_total, 1)
  assert.equal(input.expected_item.formula, null)
  assert.throws(() => workflow.reportItemInput({ ...workflow.reportItemDraft(item), sortOrder: '' }, template, [item], accounts, scope, item), /排序/)
})
test('formula tokens retain signs and measures while malformed or unknown references are rejected', () => {
  assert.equal(typeof workflow.reportFormulaTerms, 'function')
  assert.deepEqual(workflow.reportFormulaTerms('-opening:1001+credit:6001'), [{ sign: -1, measure: 'opening', accountCode: '1001' }, { sign: 1, measure: 'credit', accountCode: '6001' }])
  for (const formula of ['unknown:1001', '1001++6001', '1001+', '(1001)', '1001*2', '1001 / 2', 'debit:', '1001 6001']) assert.throws(() => workflow.reportFormulaTerms(formula), /公式/)
  assert.throws(() => workflow.reportItemInput({ ...workflow.reportItemDraft(item), formulaMode: 'formula', formula: '9999' }, template, [item], accounts, scope, item), /科目/)
})
test('template sources must match the actual company and accounting system without fallback', async () => {
  assert.equal(typeof workflow.readReportFormulaData, 'function')
  const call = async command => command === 'get_report_templates' ? [{ ...template, accounting_system: 'small_enterprise' }] : []
  await assert.rejects(workflow.readReportFormulaData(scope, call), /准则/)
  const calls = []
  const good = await workflow.readReportFormulaData(scope, async (command, args) => { calls.push({ command, args }); return command === 'get_report_templates' ? [template] : command === 'get_account_codes' ? accounts : [item] })
  assert.equal(good.items[0].formula, null)
  assert.deepEqual(calls.find(row => row.command === 'get_report_items').args, { templateId: 'custom', companyId: 'a' })
})
test('browser formula persistence preserves other companies and blocks corrupted stores, conflicts and quota failure', () => {
  assert.equal(typeof workflow.saveReportFormulaPreview, 'function')
  const foreign = { ...item, id: 'foreign', company_id: 'b', template_id: 'foreign-template', extra: 'keep' }, original = { ...item, company_id: 'a', extra: 'own' }
  const values = new Map([['accounting-preview-report-formulas-v1', JSON.stringify([original, foreign])]])
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) }
  const updated = { ...original, item_name: '修改名称' }
  workflow.saveReportFormulaPreview(storage, scope, template, updated, original)
  assert.deepEqual(JSON.parse(values.get('accounting-preview-report-formulas-v1'))[1], foreign)
  assert.throws(() => workflow.saveReportFormulaPreview(storage, scope, template, updated, original), /变化/)
  values.set('accounting-preview-report-formulas-v1', '{broken')
  assert.throws(() => workflow.saveReportFormulaPreview(storage, scope, template, updated, original), /损坏/)
  values.set('accounting-preview-report-formulas-v1', JSON.stringify([original, foreign])); storage.setItem = () => { throw new Error('QuotaExceeded') }
  assert.throws(() => workflow.saveReportFormulaPreview(storage, scope, template, updated, original), /QuotaExceeded/)
  assert.equal(JSON.parse(values.get('accounting-preview-report-formulas-v1'))[0].item_name, '净利润')
})
test('system-template IDs never expose another companys preview definitions', async () => {
  const system = { ...template, id: 'sys', company_id: null, is_system: 1, is_statutory: 1 }
  const storage = { getItem: key => JSON.stringify(key === 'accounting-preview-report-templates-v1' ? [system] : [{ ...item, id: 'private', template_id: 'sys', company_id: 'b' }]) }
  const result = await workflow.readReportFormulaData(scope, async () => accounts, { preview: true, storage })
  assert.equal(result.items.length, 0, 'shared template IDs must not bypass company isolation')
})
test('preview cloning compares definitions without order sensitivity and remaps the whole hierarchy', () => {
  const system = { ...template, id: 'sys', company_id: null, is_system: 1, is_statutory: 1, form_code: '原标准表号' }
  const root = { ...item, id: 'p', template_id: 'sys', company_id: '__system__', item_code: 'IS000', item_name: '标题', sort_order: 1 }
  const child = { ...item, id: 'c', template_id: 'sys', company_id: '__system__', item_code: 'IS001', parent_id: 'p', item_level: 2, formula: 'credit:6001', sort_order: 2, is_total: 0 }
  const values = new Map([['accounting-preview-report-templates-v1', JSON.stringify([system])], ['accounting-preview-report-formulas-v1', JSON.stringify([child, root])]])
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
  const copied = workflow.cloneReportFormulaPreview(storage, scope, system, [root, child])
  const rows = JSON.parse(values.get('accounting-preview-report-formulas-v1')).filter(row => row.template_id === copied.id)
  assert.equal(copied.is_system, 0); assert.equal(copied.is_statutory, 0); assert.equal(copied.form_code, null)
  assert.notEqual(rows.find(row => row.item_code === 'IS000').id, 'p')
  assert.equal(rows.find(row => row.item_code === 'IS001').parent_id, rows.find(row => row.item_code === 'IS000').id)
  assert.equal(rows.find(row => row.item_code === 'IS001').formula, 'credit:6001')
})
test('two-key preview clone failure restores the original header and item arrays', () => {
  const system = { ...template, id: 'sys', company_id: null, is_system: 1, is_statutory: 1 }
  const source = [{ ...item, template_id: 'sys', company_id: '__system__' }]
  const originalHeaders = JSON.stringify([system]), originalItems = JSON.stringify(source)
  const values = new Map([['accounting-preview-report-templates-v1', originalHeaders], ['accounting-preview-report-formulas-v1', originalItems]])
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => { if (key === 'accounting-preview-report-formulas-v1') throw new Error('QuotaExceeded'); values.set(key, value) }, removeItem: key => values.delete(key) }
  assert.throws(() => workflow.cloneReportFormulaPreview(storage, scope, system, source), error => error.message === 'QuotaExceeded')
  assert.equal(values.get('accounting-preview-report-templates-v1'), originalHeaders)
  assert.equal(values.get('accounting-preview-report-formulas-v1'), originalItems)
})
test('template display metadata is validated and enabled state is an explicit saved setting', () => {
  assert.throws(() => workflow.validateReportTemplates([{ ...template, form_code: {} }], scope), /模板/)
  const input = workflow.reportItemInput({ ...workflow.reportItemDraft(item), isEnabled: false }, template, [item], accounts, scope, item)
  assert.equal(input.is_enabled, 0)
})
