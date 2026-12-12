import assert from 'node:assert/strict'
import test from 'node:test'

const workflow = await import('../src/lib/matchingRuleWorkflow.js').catch(() => null)
const scope = { companyId: 'a', ruleScope: 'cash_flow', accountingSystem: 'enterprise' }
const rule = { id: 'r', company_id: 'a', rule_scope: 'cash_flow', name: '收款分类', condition_text: '原条件', action_text: '原项目名称', target_account_code: null, voucher_template_id: null, source_account_code: 'ROOT', cash_direction: 'inflow', cash_flow_item_code: 'CF1', summary_keyword: null, priority: 50, is_enabled: 0, hit_count: 7, created_at: '2026-11-01', updated_at: '2026-11-30' }
const accounts = [
  { company_id: 'a', code: 'ROOT', name: '往来根科目', parent_code: null, account_type: 'asset', is_enabled: 1, is_detail: 1 },
  { company_id: 'a', code: 'LEAF', name: '应收客户', parent_code: 'ROOT', account_type: 'asset', is_enabled: 1, is_detail: 1 },
  { company_id: 'a', code: 'OFF', name: '停用科目', parent_code: null, account_type: 'equity', is_enabled: 0, is_detail: 1 },
  { company_id: 'a', code: 'EQUITY', name: '实收资本', parent_code: null, account_type: 'equity', is_enabled: 1, is_detail: 1 },
]
const templates = [
  { id: 'system', company_id: null, accounting_system: 'enterprise', report_type: 'cash_flow', is_system: 1, template_name: '系统现金流量表' },
  { id: 'custom', company_id: 'a', accounting_system: 'enterprise', report_type: 'cash_flow', is_system: 0, template_name: '账套现金流量表' },
]
const items = [
  { id: 'detail', template_id: 'custom', item_code: 'CF1', item_name: '销售商品收款', item_level: 2, is_total: 0, is_enabled: 1, line_number: '1', formula: null },
  { id: 'sum', template_id: 'custom', item_code: 'TOTAL', item_name: '合计', item_level: 1, is_total: 1, is_enabled: 1, line_number: '2', formula: null },
  { id: 'disabled', template_id: 'custom', item_code: 'OLD', item_name: '停用项目', item_level: 2, is_total: 0, is_enabled: 0, line_number: '3', formula: null },
]
const draft = { name: '人工分类', conditionText: '', actionText: '', targetAccountCode: '', voucherTemplateId: '', sourceAccountCode: 'ROOT', cashDirection: 'inflow', cashFlowItemCode: 'CF1', summaryKeyword: '销售', priority: '30', isEnabled: false }

test('matching rule reads reject foreign scopes, duplicate identities and malformed counters', () => {
  assert.notEqual(workflow, null, 'matching workflow is missing')
  assert.equal(workflow.validateMatchingRules([rule], scope)[0].hit_count, 7)
  for (const patch of [{ company_id: 'b' }, { rule_scope: 'bill' }, { priority: 0.5 }, { is_enabled: 2 }, { hit_count: -1 }]) {
    assert.throws(() => workflow.validateMatchingRules([{ ...rule, ...patch }], scope))
  }
  assert.throws(() => workflow.validateMatchingRules([rule, { ...rule, id: 'second' }], scope))
})

test('report mappings use the actual company template and enabled detail report items', () => {
  const refs = workflow.matchingReferences({ accounts, reportTemplates: templates, reportItems: items, voucherTemplates: [] }, scope)
  assert.equal(refs.reportTemplate.id, 'custom')
  assert.deepEqual(refs.reportItems.map(item => item.item_code), ['CF1'])
  assert.deepEqual(refs.sourceAccounts.map(item => item.code), ['ROOT', 'LEAF', 'EQUITY'])
  assert.deepEqual(refs.targetAccounts.map(item => item.code), ['LEAF', 'EQUITY'])
  assert.throws(() => workflow.matchingReferences({ accounts: [{ ...accounts[0], company_id: 'b' }], reportTemplates: templates, reportItems: items, voucherTemplates: [] }, scope))
  assert.throws(() => workflow.matchingReferences({ accounts, reportTemplates: [{ ...templates[0], accounting_system: 'small_enterprise' }], reportItems: [], voucherTemplates: [] }, scope))
})

test('mapping drafts derive actual account, direction and report project instead of accepting names as ids', () => {
  const refs = workflow.matchingReferences({ accounts, reportTemplates: templates, reportItems: items, voucherTemplates: [] }, scope)
  const input = workflow.matchingRuleInput(draft, scope, refs)
  assert.equal(input.source_account_code, 'ROOT')
  assert.equal(input.cash_flow_item_code, 'CF1')
  assert.equal(input.action_text, '销售商品收款')
  assert.equal(input.priority, 30)
  assert.equal(input.is_enabled, 0)
  for (const patch of [{ sourceAccountCode: '往来根科目' }, { cashFlowItemCode: 'TOTAL' }, { cashFlowItemCode: 'OLD' }, { cashDirection: 'increase' }, { priority: '' }, { priority: '10000' }]) {
    assert.throws(() => workflow.matchingRuleInput({ ...draft, ...patch }, scope, refs))
  }
})

test('equity mappings only offer enabled equity accounts and the actual equity report', () => {
  const equityScope = { ...scope, ruleScope: 'equity_change' }
  const refs = workflow.matchingReferences({ accounts, reportTemplates: [{ ...templates[1], report_type: 'equity_change' }], reportItems: [{ ...items[0], item_code: 'EQ321' }], voucherTemplates: [] }, equityScope)
  assert.deepEqual(refs.sourceAccounts.map(item => item.code), ['EQUITY'])
  assert.throws(() => workflow.matchingRuleInput({ ...draft, sourceAccountCode: 'LEAF', cashDirection: 'increase', cashFlowItemCode: 'EQ321' }, equityScope, refs))
  assert.equal(workflow.matchingRuleInput({ ...draft, sourceAccountCode: 'EQUITY', cashDirection: 'increase', cashFlowItemCode: 'EQ321' }, equityScope, refs).cash_direction, 'increase')
})

test('invoice and bill policies only link actual detail accounts and company voucher template ids', () => {
  const invoiceScope = { ...scope, ruleScope: 'invoice' }
  const voucherTemplates = [{ template: { id: 'vt', company_id: 'a', type_id: 'type', name: '收款凭证' }, entries: [{ account_code: 'LEAF', account_name: '应收客户', direction: 'debit', summary: '收款' }] }]
  const refs = workflow.matchingReferences({ accounts, reportTemplates: [], reportItems: [], voucherTemplates }, invoiceScope)
  const policy = { ...draft, conditionText: '人工记录的票种条件', actionText: '人工复核用途', targetAccountCode: 'LEAF', voucherTemplateId: 'vt' }
  assert.equal(workflow.matchingRuleInput(policy, invoiceScope, refs).voucher_template_id, 'vt')
  for (const patch of [{ targetAccountCode: 'ROOT' }, { targetAccountCode: 'OFF' }, { voucherTemplateId: '收款凭证' }]) {
    assert.throws(() => workflow.matchingRuleInput({ ...policy, ...patch }, invoiceScope, refs))
  }
})

test('matching rule stale definitions block an overwrite even when timestamps are unchanged', () => {
  assert.doesNotThrow(() => workflow.assertMatchingRuleCurrent(rule, { ...rule }, scope))
  assert.throws(() => workflow.assertMatchingRuleCurrent(rule, { ...rule, cash_flow_item_code: 'CF2' }, scope))
  assert.throws(() => workflow.assertMatchingRuleCurrent(rule, undefined, scope))
})

test('preview rule writes preserve other scopes and unknown fields and propagate storage failures', () => {
  const foreign = { ...rule, id: 'foreign', company_id: 'b', extra: 'foreign-metadata' }
  let raw = JSON.stringify([{ ...rule, extra: 'kept' }, foreign])
  const storage = { getItem: () => raw, setItem: (_key, value) => { raw = value } }
  const rows = workflow.readMatchingPreview(storage)
  workflow.saveMatchingPreview(storage, rows.map(row => row.id === 'r' ? { ...row, priority: 20 } : row))
  assert.equal(JSON.parse(raw)[0].extra, 'kept'); assert.deepEqual(JSON.parse(raw)[1], foreign)
  const before = raw
  assert.throws(() => workflow.saveMatchingPreview({ ...storage, setItem: () => { throw new Error('disk-full') } }, rows), /disk-full/)
  assert.equal(raw, before)
  raw = '{broken'; assert.throws(() => workflow.readMatchingPreview(storage), /存储损坏/)
})

test('matching data loader only reads the requested company and active report template', async () => {
  const calls = []
  const call = async (command, args) => {
    calls.push({ command, args })
    if (command === 'get_matching_rules') return [rule]
    if (command === 'get_account_codes') return accounts
    if (command === 'get_report_templates') return templates
    if (command === 'get_report_items') { assert.equal(args.templateId, 'custom'); return items }
    throw new Error('Unexpected command: ' + command)
  }
  const result = await workflow.readMatchingRuleData(scope, call)
  assert.equal(result.rules[0].id, 'r'); assert.equal(result.references.reportTemplate.id, 'custom')
  assert.equal(calls.length, 4); assert.ok(calls.every(row => row.args.companyId === 'a'))
  await assert.rejects(() => workflow.readMatchingRuleData(scope, async command => { if (command === 'get_matching_rules') throw new Error('read-failed'); return [] }), /read-failed/)
})

test('rule audit retains deleted definitions and filters by actual scope rather than current rule ids', async () => {
  assert.equal(typeof workflow.readMatchingRuleAudit, 'function')
  const log = { id: 'log', company_id: 'a', company_name: '隔离账套', module_name: '匹配规则', action: '删除规则', object_ref: 'r', risk_level: 'medium', result: 'success', detail: JSON.stringify({ before: rule, after: null }), operator: '实际维护员', created_at: '2026-11-30' }
  const rows = await workflow.readMatchingRuleAudit(scope, async (command, args) => {
    assert.equal(command, 'get_operation_audit_logs'); assert.equal(args.companyId, 'a'); assert.equal(args.moduleName, '匹配规则')
    return [log, { ...log, id: 'other-scope', object_ref: 'invoice', detail: JSON.stringify({ before: { ...rule, id: 'invoice', rule_scope: 'invoice' }, after: null }) }]
  })
  assert.equal(rows.length, 1); assert.equal(rows[0].before.name, '收款分类'); assert.equal(rows[0].after, null)
  await assert.rejects(() => workflow.readMatchingRuleAudit(scope, async () => [{ ...log, company_id: 'b' }]))
  await assert.rejects(() => workflow.readMatchingRuleAudit(scope, async () => [{ ...log, detail: '{bad' }]))
})
