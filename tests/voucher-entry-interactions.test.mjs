import assert from 'node:assert/strict'
import test from 'node:test'

const math = await import('../src/lib/voucherAmountExpression.js').catch(() => null)
const session = await import('../src/lib/workspaceSession.js').catch(() => null)
const workflow = await import('../src/lib/voucherEntryWorkflow.js')

test('voucher amount expressions preserve decimal cents and operator precedence', () => {
  assert.ok(math, 'amount expression helper is missing')
  for (const [input, expected] of [['0.1+0.2', '0.30'], ['(100+20)*1.13', '135.60'], ['100/3', '33.33'], ['1.005', '1.01'], ['-20+5', '-15.00'], ['2×3＋4÷2', '8.00']]) {
    assert.equal(math.evaluateVoucherAmount(input), expected)
  }
})

test('voucher amount expressions reject executable code, invalid operations and excessive values', () => {
  assert.ok(math)
  for (const input of ['1/0', '1+', 'alert(1)', 'window.x', '2**3', '1,2', '99999999999999', '99999999999.999', 'true', '1'.repeat(300)]) {
    assert.throws(() => math.evaluateVoucherAmount(input), undefined, input)
  }
  assert.equal(math.evaluateVoucherAmount(''), '')
})

test('voucher balance uses evaluated expressions and can fill a selected occupied row', () => {
  assert.ok(math)
  const entries = [{ direction: 'debit', amount: '0.1+0.2' }, { direction: 'credit', amount: '0.1' }]
  assert.deepEqual(math.balanceVoucherEntry(entries, 1, 'credit'), { direction: 'credit', amount: '0.30' })
  assert.equal(math.voucherEntryTotals(entries).difference, 0.2)
  assert.throws(() => math.voucherEntryTotals([{ direction: 'debit', amount: '1/0' }]))
  assert.deepEqual(math.balanceVoucherEntry([{ direction: 'debit', amount: '-100' }, { direction: 'credit', amount: '' }], 1, 'credit'), { direction: 'credit', amount: '-100.00' })
  assert.equal(math.negateVoucherAmount('10+20'), '-30.00')
  assert.equal(math.negateVoucherAmount('-30'), '30.00')
})

test('workspace tabs deduplicate routes and keep unsaved drafts scoped and disposable', () => {
  assert.ok(session, 'workspace session helper is missing')
  const scope = session.workspaceScope('user-a', 'company-a', 'period-a')
  const key = session.workspaceKey(scope, '/vouchers/new')
  session.visitWorkspace(scope, '/vouchers/new', '新增凭证')
  session.visitWorkspace(scope, '/vouchers/new', '新增凭证')
  assert.equal(session.workspaceSnapshot().filter(tab => tab.scope === scope && tab.path === '/vouchers/new').length, 1)
  session.saveWorkspaceDraft(key, { draft: { summary: '未保存摘要' } }, true)
  assert.equal(session.readWorkspaceDraft(key).draft.summary, '未保存摘要')
  assert.equal(session.readWorkspaceDraft(session.workspaceKey(session.workspaceScope('user-a', 'company-b', 'period-a'), '/vouchers/new')), undefined)
  assert.equal(session.workspaceSnapshot().find(tab => tab.key === key).dirty, true)
  session.closeWorkspace(key)
  assert.equal(session.readWorkspaceDraft(key), undefined)
})

test('refreshing a workspace clears only its draft and increments only its remount revision', () => {
  assert.equal(typeof session.refreshWorkspace, 'function')
  const scope = session.workspaceScope('refresh-user', 'company', 'period')
  const otherScope = session.workspaceScope('refresh-user', 'company', 'other-period')
  const key = session.workspaceKey(scope, '/vouchers/new')
  const otherKey = session.workspaceKey(otherScope, '/vouchers/new')
  session.visitWorkspace(scope, '/vouchers/new', '新增凭证')
  session.visitWorkspace(otherScope, '/vouchers/new', '新增凭证')
  session.saveWorkspaceDraft(key, { summary: 'discard' }, true)
  session.saveWorkspaceDraft(otherKey, { summary: 'keep' }, true)
  session.refreshWorkspace(key)
  assert.equal(session.readWorkspaceDraft(key), undefined)
  assert.equal(session.workspaceSnapshot().find(tab => tab.key === key).revision, 1)
  assert.equal(session.workspaceSnapshot().find(tab => tab.key === key).dirty, false)
  assert.equal(session.readWorkspaceDraft(otherKey).summary, 'keep')
  assert.equal(session.workspaceSnapshot().find(tab => tab.key === otherKey).dirty, true)
  session.refreshWorkspace(key)
  assert.equal(session.workspaceSnapshot().find(tab => tab.key === key).revision, 2)
  session.closeWorkspace(key)
  session.closeWorkspace(otherKey)
})

test('voucher visible rows preserve existing amounts and create independently editable blank entries', () => {
  assert.equal(typeof workflow.padVoucherEntryRows, 'function')
  const source = [{ accountCode: '1002', direction: 'debit', amount: '-100.00', summary: '红字' }]
  const rows = workflow.padVoucherEntryRows(source)
  assert.equal(rows.length, 6)
  assert.deepEqual(rows[0], source[0])
  rows[5].summary = '第六行'
  rows[5].auxiliarySelections.project = 'project-1'
  assert.equal(rows[4].summary, '')
  assert.deepEqual(rows[4].auxiliarySelections, {})
  assert.equal(source.length, 1)
  assert.equal(workflow.padVoucherEntryRows(rows, 7).length, 7)
})
