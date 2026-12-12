import assert from 'node:assert/strict'
import test from 'node:test'
import { initialBalanceProblem, initialBalanceTotals, initialBalanceExport } from '../src/lib/initialBalancePresentation.ts'
const row = (code, debit, credit = 0, changes = {}) => ({ account_code: code, account_name: code, is_detail: true, is_enabled: true, opening_debit: debit, opening_credit: credit, ...changes })
test('initial amounts use persisted draft rows, decimal totals and numeric zero exports', () => {
  const rows = [row('A', 0.1), row('B', 0.2), row('C', 0, 0.3), row('ZERO', 0)]
  assert.deepEqual(initialBalanceTotals(rows), { debit: 0.3, credit: 0.3, difference: 0 })
  const exported = initialBalanceExport(rows)
  assert.deepEqual(exported.headers, ['科目编码', '科目名称', '借方期初', '贷方期初'])
  assert.deepEqual(exported.rows[3], ['ZERO', 'ZERO', 0, 0])
  assert.deepEqual(exported.rows.at(-1), ['登记金额合计', '', 0.3, 0.3])
})
test('initial data errors cannot be hidden as valid zero amounts', () => {
  for (const record of [row('A', -1), row('A', Infinity), row('A', 1e308), row('A', 1, 1), row('A', 0.001), row('PARENT', 1, 0, { is_detail: false }), row('OFF', 1, 0, { is_enabled: false })]) assert.ok(initialBalanceProblem(record))
  assert.equal(initialBalanceProblem(row('ZERO', 0)), '')
  assert.equal(initialBalanceProblem(row('A', 0.1 + 0.2)), '')
  assert.throws(() => initialBalanceTotals([row('A', NaN)]), /金额/)
})
