import assert from 'node:assert/strict'
import test from 'node:test'
import * as ledger from '../src/lib/auxiliaryLedgerPresentation.ts'

const row = (changes = {}) => ({ auxiliary_item_id: 'a', auxiliary_item_code: 'A', auxiliary_item_name: '项目甲', account_code: '1122', account_name: '应收账款', beginning_debit: 10, beginning_credit: 0, period_debit: -0.3, period_credit: 0.1, cumulative_debit: 5, cumulative_credit: 1, ending_debit: 9.6, ending_credit: 0, ...changes })
test('auxiliary groups retain account rows, signed decimals, unknown balances and numeric exports', () => {
  assert.equal(typeof ledger.auxiliaryBalanceGroups, 'function')
  const rows = [row(), row({ account_code: '1221', account_name: '其他应收款', beginning_debit: null, ending_debit: null })]
  const groups = ledger.auxiliaryBalanceGroups(rows)
  assert.equal(groups.length, 1)
  assert.equal(groups[0].rows.length, 2)
  assert.equal(groups[0].totals.period_debit, -0.6)
  assert.equal(groups[0].totals.beginning_debit, null)
  const exported = ledger.auxiliaryBalanceExport(rows)
  assert.equal(exported.headers.length, 11)
  assert.equal(exported.rows[0][5], -0.3)
  assert.equal(exported.rows[1][3], '待分配')
  assert.equal(exported.rows.at(-1)[5], -0.6)
})
test('auxiliary entry exports preserve voucher, account, summary and numeric red amounts', () => {
  const rows = [{ row_kind: 'entry', date: '2026-11-10', voucher_id: 'v', voucher_number: '记-001', account_code: '1122', account_name: '应收账款', summary: '红字', debit: -10, credit: 0, balance_direction: '待分配', balance: null }]
  assert.deepEqual(ledger.auxiliaryLedgerHeaders, ['日期', '凭证字号', '摘要', '会计科目', '借方', '贷方', '方向', '余额'])
  assert.deepEqual(ledger.auxiliaryLedgerExport(rows)[0], ['2026-11-10', '记-001', '红字', '1122 应收账款', -10, 0, '待分配', '待分配'])
})
