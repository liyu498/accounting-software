import assert from 'node:assert/strict'
import test from 'node:test'
import { matchExecutionRule, matchesRuleCondition, planRuleVoucher, prepareExecutionRules, recommendRuleAccounts, ruleSourceFields } from '../src/lib/matchingRuleExecutionWorkflow.js'
import { ruleSuggestionFingerprint } from '../src/lib/ruleBatchEvidence.js'

const scope = { companyId: 'test-company', periodId: 'test-period', period: '2026-11', endDate: '2026-11-30' }
const rule = (id, changes = {}) => ({
  id, company_id: scope.companyId, rule_scope: 'invoice', name: id, priority: 10, is_enabled: 1,
  condition_text: '技术', action_text: '生成草稿', target_account_code: '6001', hit_count: 0, ...changes,
})
const invoice = {
  id: 'test-invoice', companyId: scope.companyId, periodId: scope.periodId, invoiceType: 'output',
  buyerName: 'ＡＢＣ 公司', buyerTaxId: 'CUSTOMER-01', sellerName: '示例本公司', status: 'verified', voucherId: null,
  invoiceDate: '2026-11-06', invoiceNo: 'OUT-1', amount: 0.1, taxAmount: 0.2, totalAmount: 0.1 + 0.2, taxRate: 0.13,
  remarks: ' 维护费 ＱＡ ',
}
const bank = { id: 'bank', companyId: scope.companyId, period: scope.period, serialNo: 'BANK-1', companyAccountId: 'bank-account',
  transactionDate: '2026-11-07', counterparty: 'ＡＢＣ 公司', summary: '技术款', incomeAmount: 100.01, expenseAmount: 0, status: '待匹配' }
const lines = [{ itemName: '技术服务 / 运维' }]
const accounts = [['100201', '银行基本户'], ['112201','应收账款-客户'], ['2202','应付账款'],
  ['22210101','应交增值税销项税额'], ['22210102','应交增值税进项税额'], ['6001','主营业务收入'], ['6602','管理费用']]
  .map(([code, name]) => ({ company_id: scope.companyId, code, name, is_enabled: 1, is_detail: 1 }))
const mapping = [{ id: 'bank-account', company_id: scope.companyId, account_type: '银行账户', status: '启用', subject_code: '100201' }]
const setups = Object.fromEntries(accounts.map(account => [account.code, { categories: [] }]))
function plan(mode, source, changes = {}) {
  const { rules = [rule('normal', { rule_scope: mode === 'bank_transaction' ? 'bill' : 'invoice', target_account_code: mode === 'input_invoice' ? '6602' : '6001' })], options = accounts, auxiliaryItems = [], accountSetups = setups, voucherTemplates = [], overrides, defaults } = changes
  return planRuleVoucher({ mode, scope, source, lines, override: overrides,
    defaults: defaults || recommendRuleAccounts(mode, options),
    data: { accounts: options, setups: accountSetups, auxiliaryItems, companyAccounts: mapping, voucherTemplates, rules: prepareExecutionRules(rules, scope.companyId, mode) },
  })
}

test('normalizes fullwidth text, fields, quoted punctuation, AND/OR and summary keyword', () => {
  const fields = ruleSourceFields('output_invoice', invoice, lines)
  assert.ok(matchesRuleCondition(rule('A', { condition_text: '类型：进项／ｏｕｔｐｕｔ；对方包含： “ＡＢＣ” ; 商品：“服务 / 运维”；税率：１３％|免税', summary_keyword: '“ＱＡ”' }), fields))
  assert.ok(matchesRuleCondition(rule('A', { condition_text: '销方:示例本；购方:ABC；摘要包含:“维护”' }), fields))
  assert.ok(matchesRuleCondition(rule('A', { condition_text: '技术；税率:0.13' }), fields))
  assert.ok(!matchesRuleCondition(rule('A', { condition_text: '技术；税率:免税' }), fields))
  assert.ok(!matchesRuleCondition(rule('A', { condition_text: '销项|进项；商品:不存在；' }), fields))
  assert.ok(!matchesRuleCondition(rule('A', { condition_text: '技术', summary_keyword: 'ABC 公司' }), fields))
  assert.ok(!matchesRuleCondition(rule('A', { condition_text: '商品：' }), fields))
  assert.ok(!matchesRuleCondition(rule('A', { condition_text: '商品：“技术' }), fields))
  assert.ok(matchesRuleCondition(rule('A', { condition_text: '方向：支出/借；摘要:技术' }), ruleSourceFields('bank_transaction', { ...bank, incomeAmount: 0, expenseAmount: 5 })))
})

test('prioritizes business scope, then ticket order, and refuses differing same-priority targets', () => {
  const group = list => prepareExecutionRules(list, scope.companyId, 'output_invoice')
  const fields = ruleSourceFields('output_invoice', invoice, lines)
  const fallback = rule('training', { rule_scope: 'ai_training', priority: 888 })
  const low = rule('low', { priority: 1, target_account_code: '6602' })
  const a = rule('a', { name: '甲', priority: 10 }), b = rule('b', { name: '乙', priority: 10 })
  const disabled = rule('disabled', { is_enabled: 0, priority: 99, target_account_code: '6602' })
  assert.equal(matchExecutionRule(group([fallback, low, b, a, disabled]), fields).rules[0].id, 'a')
  assert.equal(matchExecutionRule(group([fallback, { ...a, condition_text: '不存在' }, disabled]), fields).rules[0].id, 'training')
  assert.equal(matchExecutionRule(group([disabled]), fields).status, 'unmatched')
  const conflict = matchExecutionRule(group([a, { ...b, voucher_template_id: 'template-1' }]), fields)
  assert.equal(conflict.failureCategory, 'match_ambiguous')
  assert.equal(conflict.status, 'ambiguous')
  assert.deepEqual(conflict.rules.map(row => row.id), ['a','b'])
})

test('binds only actual enabled leaf codes and unique template-derived targets', () => {
  const rules = [rule('template', { target_account_code: null, voucher_template_id: 'tpl' })]
  const template = { template: { id: 'tpl', company_id: scope.companyId }, entries: [
    { account_code: '112201', direction: 'debit' }, { account_code: '6001', direction: 'credit' }, { account_code: '22210101', direction: 'credit' },
  ] }
  assert.equal(plan('output_invoice', invoice, { rules, voucherTemplates: [template] }).status, 'ready')
  assert.equal(plan('output_invoice', invoice, { options: accounts.map(row => row.code === '6001' ? { ...row, is_enabled: 0 } : row) }).status, 'invalid_account')
  const child = { ...accounts.at(-1), code: '600101', parent_code: '6001' }
  assert.equal(plan('output_invoice', invoice, { options: [...accounts, child] }).status, 'invalid_account')
  assert.equal(recommendRuleAccounts('output_invoice', accounts.filter(row => row.code !== '22210101')).tax, '')
  assert.equal(plan('output_invoice', invoice, { rules: [], overrides: '6001' }).status, 'ready')
})

test('builds balanced cents, checks invoice totals and parks prior input on period end', () => {
  const out = plan('output_invoice', invoice)
  assert.equal(out.status, 'ready')
  assert.deepEqual(out.entries.map(row => [row.direction,row.account_code,row.amount]), [
    ['debit','112201',0.3], ['credit','6001',0.1], ['credit','22210101',0.2],
  ])
  assert.equal(plan('output_invoice', { ...invoice, totalAmount: 0.31 }).status, 'invalid_source')
  assert.equal(plan('output_invoice', { ...invoice, invoiceDate: '2026-10-01' }).status, 'invalid_source')
  const incoming = { ...invoice, invoiceType: 'input', invoiceDate: '2026-10-30' }
  const result = plan('input_invoice', incoming)
  assert.deepEqual(result.entries.map(entry => [entry.direction, entry.account_code, entry.amount]), [
    ['debit','6602',0.1], ['debit','22210102',0.2], ['credit','2202',0.3],
  ])
  assert.equal(result.voucherDate, '2026-11-30')
  assert.equal(result.source.invoiceDate, '2026-10-30')
  assert.equal(plan('input_invoice', { ...incoming, invoiceDate: '2026-12-01' }).status, 'invalid_source')
  const inflow = plan('bank_transaction', bank)
  const outflow = plan('bank_transaction', { ...bank, incomeAmount: 0, expenseAmount: 51.23 })
  assert.deepEqual(inflow.entries.map(entry => [entry.direction,entry.account_code,entry.amount]), [['debit','100201',100.01], ['credit','6001',100.01]])
  assert.deepEqual(outflow.entries.map(entry => [entry.direction,entry.account_code,entry.amount]), [['debit','6001',51.23], ['credit','100201',51.23]])
  assert.equal(plan('bank_transaction', { ...bank, companyAccountId: null }).status, 'invalid_account')
  assert.equal(plan('bank_transaction', { ...bank, incomeAmount: 1, expenseAmount: 2 }).status, 'invalid_source')
})

test('binds exactly one enabled, same-company auxiliary item per required dimension', () => {
  const changes = { accountSetups: { ...setups, '112201': { categories: [{ category_id: 'customers', category_name: '客户', is_required: 1 }] } } }
  const item = { id: 'item-1', code: 'customer-01', name: '其他名称', company_id: scope.companyId, category_id: 'customers', is_enabled: 1 }
  const bound = plan('output_invoice', invoice, { ...changes, auxiliaryItems: [item, { ...item, id: 'foreign-item', company_id: 'foreign' }] })
  assert.deepEqual(bound.entries[0].auxiliary_items, [{ auxiliary_category_id: 'customers', auxiliary_item_id: 'item-1' }])
  assert.equal(plan('output_invoice', invoice, changes).status, 'needs_auxiliary')
  const duplicate = { ...item, id: 'item-2', code: 'B', name: 'abc 公司' }
  assert.match(plan('output_invoice', invoice, { ...changes, auxiliaryItems: [item, duplicate] }).message, /多个命中/)
})

test('approval fingerprints bind source and posting substance, not the mutable workflow status', async () => {
  const job = { id: 'one', companyId: scope.companyId, period: scope.period, sourceModule: '规则制证', sourceId: 'bank-1', suggestionNo: 'RULE-REVIEW-1', debitSubject: '1', creditSubject: '2', suggestionAmount: 1.23, resultSummary: '技术费', riskLevel: 'normal' }
  assert.equal(await ruleSuggestionFingerprint(job), await ruleSuggestionFingerprint({ ...job, status: 'confirmed', reviewer: '操作员' }))
  assert.notEqual(await ruleSuggestionFingerprint(job), await ruleSuggestionFingerprint({ ...job, suggestionAmount: 1.24 }))
  assert.notEqual(await ruleSuggestionFingerprint(job), await ruleSuggestionFingerprint({ ...job, sourceId: 'bank-2' }))
})
