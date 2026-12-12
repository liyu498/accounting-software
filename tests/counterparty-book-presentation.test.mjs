import assert from 'node:assert/strict'
import test from 'node:test'

const presentation = async () => import('../src/lib/counterpartyBookPresentation.ts')
const row = (id, changes = {}) => ({ auxiliary_item_id: id, auxiliary_item_code: id || '--', auxiliary_item_name: id ? '同名单位' : '未指定往来单位', account_code: 'AR', account_name: '应收账款', beginning_debit: 100, beginning_credit: 0, period_debit: -0.1, period_credit: 0.2, cumulative_debit: 1, cumulative_credit: 0.2, ending_debit: 99.7, ending_credit: 0, ...changes })

test('counterparty books choose explicit unique directory names rather than fixed account prefixes', async () => {
  const { defaultCounterpartyScope } = await presentation()
  const accounts = [{ code: '1121', name: '应收账款', parent_code: null }, { code: '2202', name: '应付账款', parent_code: null }, { code: '112299', name: '无关科目', parent_code: null }]
  const categories = [{ id: 'cus', name: '客户' }, { id: 'sup', name: '供应商' }]
  assert.deepEqual(defaultCounterpartyScope(accounts, categories, 'receivable'), { account: '1121', category: 'cus' })
  assert.deepEqual(defaultCounterpartyScope(accounts, categories, 'payable'), { account: '2202', category: 'sup' })
  assert.equal(defaultCounterpartyScope([...accounts, { code: 'duplicate', name: '应收账款', parent_code: null }], categories, 'receivable').account, '')
})

test('counterparty numeric exports preserve IDs, red amounts, zero and unknown opening balances', async () => {
  const { counterpartyBookExport, filterCounterpartyRows } = await presentation()
  const rows = [row('a'), row('b', { period_debit: -0.2 }), row('', { ending_debit: null, beginning_debit: null })]
  const table = counterpartyBookExport(rows, false)
  assert.equal(table.headers.length, 8)
  assert.equal(table.rows.length, 4)
  assert.equal(table.rows[0][4], -0.1)
  assert.equal(table.rows.at(-1)[4], -0.4)
  assert.equal(table.rows[0][3], 0)
  assert.equal(table.rows[2][2], '待分配')
  assert.equal(table.rows.at(-1)[2], '待分配')
  assert.equal(filterCounterpartyRows(rows, '未指定', true).length, 1)
  assert.equal(filterCounterpartyRows([row('zero', { beginning_debit: 0, ending_debit: 0, period_debit: 0, period_credit: 0 })], '', true).length, 0)
  assert.throws(() => counterpartyBookExport([row('broken', { period_debit: Number.NaN })], true), /金额/)
})

test('counterparty responses reject cross-scope and invalid amounts before rendering', async () => {
  const { validateCounterpartyBook } = await presentation()
  const input = { company_id: 'c', period_id: 'p', account_code: 'AR', category_id: 'cat', item_id: null }
  const report = { ...input, selected_item_id: null, rows: [row('a')], entries: [], opening_issues: [], ledger_opening: 100, ledger_ending: 99.7 }
  validateCounterpartyBook(report, input)
  assert.throws(() => validateCounterpartyBook({ ...report, company_id: 'other' }, input), /范围/)
  assert.throws(() => validateCounterpartyBook({ ...report, selected_item_id: 'other' }, input), /范围/)
  assert.throws(() => validateCounterpartyBook({ ...report, rows: [row('a'), row('a')] }, input), /重复/)
  assert.throws(() => validateCounterpartyBook({ ...report, rows: [row('a', { period_credit: null })] }, input), /金额/)
})
