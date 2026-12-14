import assert from 'node:assert/strict'
import test from 'node:test'
import { buildAiVoucherSuggestionPrefill } from '../src/lib/aiVoucherSuggestionWorkflow.js'
const workflow = await import('../src/lib/aiOperationsWorkflow.js').catch(() => ({}))
import { automationJobFailureCategories, automationJobFailureCategoryLabel, automationJobFailureNextStep } from '../src/lib/automationJob.js'
const scope = { companyId: 'a', period: '2026-11', periodId: 'p' }
const accounts = [{ company_id: 'a', code: 'EXP', name: '费用', is_enabled: 1, is_detail: 1, parent_code: null }, { company_id: 'a', code: 'CASH', name: '现金', is_enabled: 1, is_detail: 1, parent_code: null }]
const job = { failureCategory: null, id: 'j', companyId: 'a', companyName: '测试', period: scope.period, jobType: 'voucher_suggestion', sourceModule: '来源', sourceId: 'original', sourceFile: null, suggestionNo: 'S1', debitSubject: 'EXP', creditSubject: 'CASH', suggestionAmount: -0.29, generatedVoucherId: null, generatedVoucherNumber: null, status: 'confirmed', confidence: null, resultSummary: '冲回', riskLevel: 'normal', reviewer: '复核员', createdBy: '登记员', createdAt: '', updatedAt: '' }
test('AI voucher prefill supports exact signed cents and refuses name-based subject guesses', () => {
  const prefill = buildAiVoucherSuggestionPrefill({ job, accounts, periodLabel: scope.period, companyId: scope.companyId })
  assert.deepEqual(prefill.entries.map(row => row.amount), ['-0.29', '-0.29'])
  for (const suggestionAmount of [0, 0.291, NaN, Infinity, 1e11]) assert.throws(() => buildAiVoucherSuggestionPrefill({ job: { ...job, suggestionAmount }, accounts, periodLabel: scope.period }), /金额/)
  assert.throws(() => buildAiVoucherSuggestionPrefill({ job: { ...job, debitSubject: '费用' }, accounts, periodLabel: scope.period }), /科目/)
})
test('AI collections reject cross-period rows and out-of-range confidence instead of clamping', () => {
  assert.equal(typeof workflow.validateAiJobs, 'function', 'scoped AI source validation is missing')
  assert.equal(workflow.validateAiJobs([job], scope).length, 1)
  assert.throws(() => workflow.validateAiJobs([{ ...job, period: '2026-10' }], scope), /账期/)
  assert.throws(() => workflow.validateAiJobs([{ ...job, confidence: 4 }], scope), /置信度/)
})
test('AI failure categories are exact, snapshot-bound and preserved in preview records', () => {
  assert.deepEqual(automationJobFailureCategories, ['recognition_failed', 'match_ambiguous', 'voucher_number_conflict'])
  for (const [index, category] of automationJobFailureCategories.entries()) {
    const current = { ...job, failureCategory: category }
    assert.equal(workflow.validateAiJobs([current], scope)[0].failureCategory, category)
    assert.equal(workflow.automationJobSnapshot(current).failure_category, category)
    assert.equal(automationJobFailureCategoryLabel(category), ['识别失败', '匹配不确定', '凭证号冲突'][index])
    assert.equal(automationJobFailureNextStep(category), ['重新识别', '去匹配', '去整理断号'][index])
    assert.throws(() => workflow.assertAiCurrent(job, current), /变化/)
  }
  for (const failureCategory of [undefined, '', 'unknown', 1, false, {}, ' recognition_failed']) assert.throws(() => workflow.validateAiJobs([{ ...job, failureCategory }], scope), /分类/)
  const values = new Map(), storage = { getItem: k => values.get(k) || null, setItem: (k,v) => values.set(k,v) }
  workflow.saveAiPreviewRecord(storage, 'automationJobs', { id: 'j', company_id: 'a', failure_category: 'match_ambiguous' })
  assert.equal(workflow.readAiPreviewDocument(storage).automationJobs[0].failure_category, 'match_ambiguous')
  const before = [...values.values()][0]
  assert.throws(() => workflow.saveAiPreviewRecord(storage, 'automationJobs', { id: 'bad', company_id: 'a', failure_category: 'invalid' }), /分类/)
  assert.equal([...values.values()][0], before)
})
test('AI archived originals require matching identity or file and exact company and period', () => {
  const row = { record: { id: 'original', company_id: 'a', period: scope.period, file_name: 'source.pdf' }, original_state: 'stored' }
  const current = { ...job, sourceFile: '/archive/source.pdf' }
  assert.deepEqual(workflow.matchingAiOriginals([row], current), [row])
  for (const other of [{ ...row, record: { ...row.record, company_id: 'b' } }, { ...row, record: { ...row.record, period: '2026-10' } }, { ...row, original_state: 'missing' }, { ...row, original_state: 'deleted' }]) assert.deepEqual(workflow.matchingAiOriginals([other], current), [])
  assert.deepEqual(workflow.matchingAiOriginals([row], { ...job, sourceId: null, sourceFile: null }), [])
})
test('only the three implemented recognition protocols expose an executable action', () => {
  assert.equal(typeof workflow.canRunAiRecognition, 'function', 'executable protocols must not be guessed from labels')
  assert.equal(workflow.canRunAiRecognition({ jobType: 'document_ocr', status: 'queued', sourceFile: '/source.pdf' }), true)
  assert.equal(workflow.canRunAiRecognition({ jobType: 'bank_statement_recognition', status: 'queued', sourceFile: '/source.pdf' }), false)
  assert.equal(workflow.canRunAiRecognition({ jobType: 'invoice_recognition', status: 'processing', sourceFile: '/source.pdf' }), false)
})
test('recognition payloads preserve zero, false and structured fields without inventing output', () => {
  assert.equal(typeof workflow.recognitionDocument, 'function', 'actual stored recognition document is missing')
  assert.deepEqual(workflow.recognitionDocument({ status: 'pending_review', response_payload: JSON.stringify({ summary: '结果', confidence: 0, fields: { tax: 0, matched: false, nested: { code: 'A' } } }) }).fields, [['tax', '0'], ['matched', 'false'], ['nested', '{"code":"A"}']])
  assert.throws(() => workflow.recognitionDocument({ status: 'pending_review', response_payload: '{broken' }), /识别/)
})
test('strict AI preview persistence retains other sections and never swallows quota failures', () => {
  assert.equal(typeof workflow.saveAiPreviewRecord, 'function', 'strict preview storage is missing')
  const original = { automationJobs: [], aiProviderConfigs: [], contracts: [{ id: 'retain' }], unknown: 'keep' }, values = new Map([['accounting-preview-agency-data-v1', JSON.stringify(original)]])
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) }
  workflow.saveAiPreviewRecord(storage, 'automationJobs', { id: 'j', company_id: 'a', extra: 'unknown' }, null)
  assert.deepEqual(JSON.parse(values.values().next().value).contracts, original.contracts)
  storage.setItem = () => { throw new Error('QuotaExceeded') }
  assert.throws(() => workflow.saveAiPreviewRecord(storage, 'automationJobs', { id: 'other', company_id: 'a' }, null), /QuotaExceeded/)
  values.set('accounting-preview-agency-data-v1', '{broken'); assert.throws(() => workflow.saveAiPreviewRecord(storage, 'automationJobs', { id: 'other', company_id: 'a' }, null), /损坏/)
})
