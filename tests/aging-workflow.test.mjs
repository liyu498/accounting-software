import assert from 'node:assert/strict'
import test from 'node:test'
import { buildAgingReport } from '../src/lib/agingWorkflow.js'

const record = (id, date, balance, type = 'receivable', name = '客户甲') => ({ id, companyId: 'c1', period: date.slice(0, 7), settlementType: type, settlementNo: id, settlementDate: date, counterparty: name, totalAmount: balance + 20, settledAmount: 20, balanceAmount: balance, status: '部分核销' })
const options = { companyId: 'c1', asOfDate: '2026-11-30', threshold: 30 }

test('aging includes prior-period unpaid documents and separates all boundaries without netting payables', () => {
  const report = buildAgingReport([
    record('d0', '2026-11-30', 10), record('d30', '2026-10-31', 20), record('d31', '2026-10-30', 30),
    record('d60', '2026-10-01', 40), record('d61', '2026-09-30', 50), record('d90', '2026-09-01', 60),
    record('d91', '2026-08-31', 70), record('future', '2026-12-01', 80), record('paid', '2026-08-01', 0),
    record('payable', '2026-10-01', 90, 'payable'),
  ], options)
  assert.equal(report.rows.length, 9)
  const customer = report.groups.find(row => row.type === 'receivable')
  assert.deepEqual(customer.buckets, [30, 70, 110, 70, 80])
  assert.equal(customer.balance, 360)
  assert.equal(report.rows.find(row => row.record.id === 'future').days, null)
  assert.equal(report.metrics.receivable, 360)
  assert.equal(report.metrics.payable, 90)
  assert.equal(report.metrics.overThreshold, 340)
})

test('aging rejects invalid dates, cross-company rows and inconsistent or missing amounts', () => {
  for (const row of [{ ...record('bad-date', '2026-02-30', 10) }, { ...record('foreign', '2026-11-01', 10), companyId: 'c2' }, { ...record('missing', '2026-11-01', 10), balanceAmount: null }, { ...record('wrong', '2026-11-01', 10), settledAmount: 50 }]) assert.throws(() => buildAgingReport([row], options))
  assert.throws(() => buildAgingReport([], { ...options, asOfDate: '2026-02-30' }), /日期/)
  assert.throws(() => buildAgingReport([record('same', '2026-11-01', 10), record('same', '2026-11-01', 10)], options), /重复/)
})
