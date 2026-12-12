import test from 'node:test'
import assert from 'node:assert/strict'
import { buildBankVoucherPrefill } from '../src/lib/bankVoucherWorkflow.js'

const subjects = [
  { company_id: 'c1', code: '1002', name: '银行存款', is_enabled: 1, is_detail: 1, parent_code: null },
  { company_id: 'c1', code: 'BANK-B', name: '一般户', is_enabled: 1, is_detail: 1, parent_code: '1002' },
]
const record = { id: 'bank', companyId: 'c1', companyAccountId: 'a2', accountName: '同名基本户', period: '2026-11', transactionDate: '2026-11-12', serialNo: 'B1', incomeAmount: 0.29, expenseAmount: 0 }
const companyAccounts = [
  { id: 'a1', company_id: 'c1', account_name: '同名基本户', subject_code: '1002', status: '启用', account_type: '银行账户' },
  { id: 'a2', company_id: 'c1', account_name: '同名基本户', subject_code: 'BANK-B', status: '启用', account_type: '银行账户' },
]
test('bank voucher prefill follows account identity and canonical subject, not names or fixed 1002', () => {
  const draft = buildBankVoucherPrefill({ record, accounts: subjects, companyAccounts, periodLabel: '2026-11' })
  assert.equal(draft.entries[0].accountCode, 'BANK-B')
  assert.equal(draft.entries[0].accountName, '一般户')
  assert.equal(draft.entries[0].amount, '0.29')
  const legacy = buildBankVoucherPrefill({ record: { ...record, companyAccountId: null }, accounts: subjects, companyAccounts, periodLabel: '2026-11' })
  assert.equal(legacy.entries[0].accountCode, '', 'unassigned history must not guess a bank subject')
})
test('bank voucher mapped identity rejects foreign, missing, disabled and ambiguous subjects', () => {
  for (const rows of [[], [{ ...companyAccounts[1], company_id: 'foreign' }], [{ ...companyAccounts[1], status: '停用' }], [{ ...companyAccounts[1], subject_code: '1002 银行存款' }], [{ ...companyAccounts[1], subject_code: '1002' }], [companyAccounts[1], { ...companyAccounts[1], id: 'duplicate' }]]) {
    assert.throws(() => buildBankVoucherPrefill({ record, accounts: subjects, companyAccounts: rows, periodLabel: '2026-11' }), /账户|科目/)
  }
  assert.throws(() => buildBankVoucherPrefill({ record, accounts: subjects.map(row => ({ ...row, company_id: 'foreign' })), companyAccounts, periodLabel: '2026-11' }), /科目/)
})
