import assert from 'node:assert/strict'
import test from 'node:test'
import { buildBusinessVoucherPrefill } from '../src/lib/businessVoucherSourceWorkflow.js'

let workflow
try { workflow = await import('../src/lib/accountTransferWorkflow.js') } catch { /* Assert the missing behavior below. */ }
const accounts = ['FROM', 'TO', 'FEE'].map(code => ({ company_id: 'c1', code, name: code + '明细', is_enabled: 1, is_detail: 1, parent_code: null }))
const companyAccounts = ['FROM', 'TO'].map((subject_code, index) => ({ id: 'a' + index, company_id: 'c1', account_name: '同名账户', account_number: 'TEST-' + index, subject_code, status: '启用', account_type: '银行账户', opening_balance: 0 }))
const record = { id: 't1', companyId: 'c1', period: '2026-11', transferDate: '2026-11-12', fromAccount: '同名账户', toAccount: '同名账户', fromAccountId: 'a0', toAccountId: 'a1', feeSubjectCode: 'FEE', amount: 0.29, fee: 0.01, serialNo: 'ZZ1', voucherId: null, status: '待确认' }
const build = (changes = {}) => buildBusinessVoucherPrefill({ kind: 'account_transfer', record, accounts, companyAccounts, periodLabel: record.period, ...changes })

test('transfer vouchers use actual account IDs and an explicit fee subject, including same-name accounts', () => {
  assert.deepEqual(build().entries.map(({ accountCode, direction, amount }) => ({ accountCode, direction, amount })), [
    { accountCode: 'TO', direction: 'debit', amount: '0.29' },
    { accountCode: 'FEE', direction: 'debit', amount: '0.01' },
    { accountCode: 'FROM', direction: 'credit', amount: '0.3' },
  ])
})
test('legacy, foreign, inactive and ambiguous transfer accounts never fall back to parsing names', () => {
  for (const change of [{ fromAccountId: null }, { fromAccountId: 'missing' }, { fromAccountId: 'a1' }, { feeSubjectCode: null }, { fromAccount: '已改名的历史账户' }]) assert.throws(() => build({ record: { ...record, ...change } }), /账户|科目/)
  for (const rows of [[], [{ ...companyAccounts[0], company_id: 'foreign' }, companyAccounts[1]], [{ ...companyAccounts[0], status: '停用' }, companyAccounts[1]], [...companyAccounts, { ...companyAccounts[0], id: 'duplicate' }]]) assert.throws(() => build({ companyAccounts: rows }), /账户|科目/)
  assert.throws(() => build({ accounts: accounts.map(row => ({ ...row, company_id: 'foreign' })) }), /账户|科目/)
  assert.equal(build({ record: { ...record, fee: 0, feeSubjectCode: null } }).entries.length, 2)
})
test('transfer collection keeps legacy references unknown and rejects invalid cents, dates and scope', () => {
  assert.ok(workflow, 'account transfer validation is missing')
  const scope = { companyId: 'c1', period: '2026-11' }
  assert.equal(workflow.validateTransfers([{ ...record, fromAccountId: null, toAccountId: null }], scope).length, 1)
  for (const changed of [{ amount: null }, { amount: 0 }, { amount: Infinity }, { amount: 0.001 }, { fee: -1 }, { fee: 0.001 }, { transferDate: '2026-11-31' }, { transferDate: '2026-10-01' }, { companyId: 'foreign' }, { period: '2026-10' }]) assert.throws(() => workflow.validateTransfers([{ ...record, ...changed }], scope))
  assert.equal(workflow.transferFigures(record).outflow, 0.3)
  assert.equal(workflow.sumTransferMoney([0.29, 0.01]), 0.3)
})
test('transfer error feedback does not expose repeated JavaScript Error prefixes', () => {
  assert.equal(typeof workflow?.transferErrorMessage, 'function', 'readable transfer errors are missing')
  assert.equal(workflow.transferErrorMessage(new Error('Error: 模拟保存失败')), '模拟保存失败')
  assert.equal(workflow.transferErrorMessage('Error: Error: 账户已停用'), '账户已停用')
})
