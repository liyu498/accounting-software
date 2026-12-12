import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeInvoiceRecord } from '../src/lib/invoiceRecord.js'
import { validateInvoiceCollection, validateInvoiceLines, validateBankCollection } from '../src/lib/financialSourceValidation.js'
import * as validation from '../src/lib/financialSourceValidation.js'

const invoice = { id: 'i1', companyId: 'c1', periodId: 'p1', invoiceType: 'input', invoiceNo: 'INV1', invoiceDate: '2026-11-02', amount: 100, taxAmount: 13, totalAmount: 113, taxRate: 0.13, status: 'pending' }
const scope = { companyId: 'c1', periodId: 'p1', type: 'input' }
test('invoice normalization never turns malformed or missing amounts into zero', () => {
  for (const amount of [null, undefined, '', NaN, Infinity, 'not-a-number']) assert.throws(() => normalizeInvoiceRecord({ ...invoice, amount }), /金额/)
  assert.equal(normalizeInvoiceRecord({ ...invoice, amount: '100', taxAmount: 0, totalAmount: 100 }).taxAmount, 0)
})
test('invoice collections reject foreign scope, duplicate IDs and inconsistent totals', () => {
  assert.equal(validateInvoiceCollection([invoice], scope)[0].totalAmount, 113)
  for (const patch of [{ companyId: 'foreign' }, { periodId: 'p2' }, { invoiceType: 'output' }, { totalAmount: 114 }, { invoiceDate: '2026-02-30' }, { status: 'unknown' }]) assert.throws(() => validateInvoiceCollection([{ ...invoice, ...patch }], scope))
  assert.throws(() => validateInvoiceCollection([invoice, invoice], scope), /重复/)
})
test('invoice detail lines must belong to the header and reconcile before editing', () => {
  const line = { id: 'l1', invoiceId: 'i1', companyId: 'c1', lineNo: 1, itemName: '服务器租赁', quantity: null, unitPrice: null, amount: 100, taxAmount: 13, taxRate: 0.13 }
  assert.equal(validateInvoiceLines([line], invoice)[0].itemName, '服务器租赁')
  for (const patch of [{ companyId: 'foreign' }, { invoiceId: 'i2' }, { amount: null }, { taxAmount: 0 }]) assert.throws(() => validateInvoiceLines([{ ...line, ...patch }], invoice))
})
test('bank collections keep zero and unknown balances but reject wrong periods and dual-sided amounts', () => {
  const row = { id: 'b1', companyId: 'c1', period: '2026-11', serialNo: 'B1', transactionDate: '2026-11-02', accountName: '基本户', incomeAmount: 100, expenseAmount: 0, balance: null }
  assert.equal(validateBankCollection([row], { companyId: 'c1', period: '2026-11' })[0].balance, null)
  assert.equal(validateBankCollection([{ ...row, balance: 0 }], { companyId: 'c1', period: '2026-11' })[0].balance, 0)
  for (const patch of [{ companyId: 'foreign' }, { period: '2026-10' }, { incomeAmount: null }, { expenseAmount: 50 }, { balance: NaN }]) assert.throws(() => validateBankCollection([{ ...row, ...patch }], { companyId: 'c1', period: '2026-11' }))
})
test('reconciliation collections retain signed differences and reject invented totals or foreign periods', () => {
  assert.equal(typeof validation.validateReconciliationCollection, 'function')
  const row = { id: 'r1', companyId: 'c1', period: '2026-11', reconciliationDate: '2026-11-02', bankAmount: 400, bookAmount: 450, differenceAmount: -50 }
  const scope = { companyId: 'c1', period: '2026-11' }
  assert.equal(validation.validateReconciliationCollection([row], scope)[0].differenceAmount, -50)
  for (const patch of [{ companyId: 'other' }, { period: '2026-10' }, { bankAmount: null }, { bookAmount: Infinity }, { differenceAmount: 50 }, { reconciliationDate: '2026-02-30' }]) assert.throws(() => validation.validateReconciliationCollection([{ ...row, ...patch }], scope))
})
test('money differences use decimal cents rather than a one-cent tolerance', () => {
  assert.equal(typeof validation.moneyDifference, 'function')
  assert.equal(validation.moneyDifference(0.29, 0.28), 0.01)
  assert.equal(validation.moneyDifference(0.28, 0.29), -0.01)
  assert.equal(validation.moneyDifference(113, 113), 0)
  assert.equal(validation.moneyDifference(-12.34, 12.34), -24.68)
  for (const value of [null, undefined, '', '100', NaN, Infinity]) assert.throws(() => validation.moneyDifference(value, 0))
})
