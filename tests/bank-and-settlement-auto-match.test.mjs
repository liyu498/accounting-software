import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planBankReconciliation } from '../src/lib/bankAutoReconciliationWorkflow.js'
import { planCounterpartySettlement } from '../src/lib/counterpartyAutoSettlementWorkflow.js'
import { readBrowserReconciliations, writeBrowserReconciliation } from '../src/lib/bankReconciliationPreview.js'
import { runBrowserSettlementCommand } from '../src/lib/settlementRecordWorkflow.js'

const period = '2026-11'
const companyId = 'c1'
const endDate = period + '-30'
const account = { id: 'a1', company_id: companyId, account_name: '基本户', subject_code: '100201' }
const bank = (id, amount, options = {}) => ({
  id, companyAccountId: account.id, accountName: account.account_name, serialNo: id,
  transactionDate: period + '-08', createdAt: '2026-11-08T08:00:00Z', period, companyId,
  incomeAmount: Math.max(amount, 0), expenseAmount: Math.max(-amount, 0), balance: null, counterparty: '客户Ａ', ...options,
})
const voucher = (id, amount, options = {}) => ({
  id, voucher_number: '记-' + id, voucher_date: period + '-08', status: 'approved', is_deleted: 0,
  entries: [{ line_num: 1, account_code: '100201', direction: amount > 0 ? 'debit' : 'credit', amount: Math.abs(amount) }],
  ...options,
})
const trialItems = [{ account_code: '100201', opening_debit: 500, opening_credit: 0, closing_debit: 545.21, closing_credit: 0 }]
const planBank = overrides => planBankReconciliation({ account, transactions: [], records: [], vouchers: [], trialItems, period, endDate, ...overrides })

test('1002: four unmatched classes reconcile to the cent; latest known balance and explicit zero override', () => {
  const input = {
    transactions: [bank('credit', 23.99, { balance: 523.99 }), bank('debit', -10.02, { balance: 513.97, createdAt: '2026-11-08T11:00:00Z' }), bank('other-account', 32, { companyAccountId: 'other', balance: 0 })],
    vouchers: [voucher('in', 63.22), voucher('out', -18.01), voucher('draft', -3.13, { status: 'draft' }), voucher('removed', 90, { is_deleted: 1 }), voucher('reversed', 90, { status: 'reversed' }), voucher('reversal', -90, { reversal_of_id: 'r' })],
    includeBook: true,
  }
  const withDrafts = planBank(input)
  assert.equal(withDrafts.statement, 513.97)
  assert.equal(withDrafts.draftCount, 1)
  assert.deepEqual(withDrafts.adjustment, [63.22, 21.14, 23.99, 10.02])
  assert.equal(withDrafts.bookClosing, 542.08)
  assert.equal(withDrafts.adjustedBank, 556.05)
  assert.equal(withDrafts.adjustedBook, 556.05)
  assert.equal(withDrafts.difference, 0)
  assert.equal(withDrafts.rows.filter(row => row.input.transactionNo.startsWith('BOOK-')).length, 3)
  const onlyApproved = planBank({ ...input, includeDrafts: false, statementOverride: 0 })
  assert.equal(onlyApproved.statement, 0)
  assert.equal(onlyApproved.bookClosing, 545.21)
  assert.equal(onlyApproved.difference, -513.97)
  const missing = planBank({ ...input, transactions: [bank('only', 13.97)] })
  assert.deepEqual([missing.statement, missing.adjustedBank, missing.difference], [null, null, null])
})

test('bank reservations respect explicit multi-line links, cent mismatches, unique date and full-period matches', () => {
  const vouchers = [voucher('explicit', 20), voucher('mismatch', 14), voucher('same', 31), voucher('other', 31, { voucher_date: period + '-10' }),
    voucher('ago', -51, { voucher_date: period + '-02' }), voucher('amb-a', 40), voucher('amb-b', 40)]
  vouchers[0].entries.push({ line_num: 2, account_code: '100201', direction: 'debit', amount: 3.01 })
  const transactions = [
    bank('explicit', 23.01, { voucherId: 'explicit' }), bank('bad', 14.01, { voucherId: 'mismatch' }), bank('day', 31),
    bank('month', -51), bank('amb', 40), bank('unmatched', -200), bank('stale', 14, { voucherId: 'old' }),
  ]
  const plan = planBank({ transactions, vouchers })
  const row = id => plan.rows.find(row => row.input.bankTransactionId === id).input
  assert.deepEqual([row('explicit').status, row('explicit').bookAmount, row('explicit').voucherNo], ['已完成', 23.01, '记-explicit'])
  assert.deepEqual([row('bad').status, row('bad').matchStatus, row('bad').bookAmount], ['异常', '金额不符', 14])
  assert.deepEqual([row('day').voucherNo, row('month').voucherNo], ['记-same', '记-ago'])
  assert.equal(row('amb').matchStatus, '待人工对账')
  assert.match(row('amb').note, /记-amb-a、记-amb-b/)
  assert.equal(row('unmatched').note, '银行已付企业未付')
  assert.equal(row('stale').matchStatus, '待人工对账')
  const contested = planBank({ transactions: [bank('t1', 20), bank('t2', 20)], vouchers: [voucher('single', 20)] })
  assert.ok(contested.rows.every(row => row.input.matchStatus === '待人工对账'))
})

test('bank rerun skips identical entries and completed records; updates unfinished only with progress', () => {
  const input = { transactions: [bank('linked', 21, { voucherId: 'a' })], vouchers: [voucher('a', 21), voucher('book', -11)], includeBook: true }
  const first = planBank(input)
  const records = first.rows.map((row, i) => ({ ...row.input, id: 'saved-' + i }))
  assert.ok(planBank({ ...input, records }).rows.every(row => row.action === 'skip' && row.reason === '已存在跳过'))
  records[0] = { ...records[0], status: '待处理', matchStatus: '未达账项', bookAmount: 0, owner: '经办人' }
  const improved = planBank({ ...input, records }).rows[0]
  assert.deepEqual([improved.action, improved.input.id, improved.input.owner], ['update', 'saved-0', '经办人'])
  records[0].status = '已完成'
  assert.equal(planBank({ ...input, records }).rows[0].action, 'skip')
})

const invoice = (invoiceNo, totalAmount, party, day, extra = {}) => ({
  id: invoiceNo, invoiceNo, totalAmount, status: 'verified', buyerName: party, sellerName: party, invoiceDate: period + '-' + day, ...extra,
})
const prior = (id, invoiceNo, totalAmount, settledAmount, more = {}) => ({
  id, invoiceNo, totalAmount, settledAmount, balanceAmount: Math.round((totalAmount - settledAmount) * 100) / 100,
  companyId, period, settlementType: 'receivable', counterparty: '客户A', settlementNo: id, settlementDate: period + '-03',
  settlementMethod: '人工', transactionNo: 'OLD-1', sourceDocument: '人工登记', ...more,
})
const planSettlement = overrides => planCounterpartySettlement({ companyId, period, mode: 'receivable', endDate, invoices: [], transactions: [], records: [], ...overrides })

test('FIFO normalizes party names and splits one bank receipt across existing and new targets to the cent', () => {
  const invoices = [invoice('later', 70.22, '客户Ａ', '06'), invoice('earlier', 18.21, ' 客户A ', '04'), invoice('open', 22, '甲', '09')]
  const transactions = [bank('FIFO-1', 55.13), bank('FIFO-2', 22.09, { counterparty: '客户A', transactionDate: period + '-10' }), bank('OLD-1', 10000)]
  const records = [prior('old', 'existing', 45.02, 20.01)]
  const plan = planSettlement({ invoices, transactions, records })
  const actual = plan.rows.filter(row => row.added > 0)
  assert.deepEqual(actual.map(row => [row.no, row.added, row.remaining]), [['existing', 25.01, 0], ['earlier', 18.21, 0], ['later', 34, 36.22]])
  assert.equal(new Set(actual.map(row => row.group)).size, 1)
  assert.deepEqual(actual[2].allocations.map(row => [row.serial, row.amount]), [['FIFO-1', 11.91], ['FIFO-2', 22.09]])
  assert.equal(actual[0].input.transactionNo, 'OLD-1、FIFO-1')
  assert.equal(actual[2].input.settlementDate, period + '-10')
  assert.equal(plan.totalAdded, 77.22)
  assert.equal(plan.rows.find(row => row.no === 'open').input.settlementMethod, '发票自动挂账')
  assert.equal(planSettlement({ invoices, transactions, records, includeOpenInvoices: false }).rows.find(row => row.no === 'open').action, 'skip')
  const saved = actual.map(row => ({ ...row.input, id: row.key, balanceAmount: row.remaining }))
  assert.ok(planSettlement({ invoices, transactions, records: saved, includeOpenInvoices: false }).rows.every(row => row.action === 'skip'))
})

test('payable protects closed history and surfaces unallocated prepayment and incomplete names', () => {
  const historical = prior('closed', 'OLD-IN', 123, 12, { period: '2026-10', settlementDate: '2026-10-02', settlementType: 'payable', counterparty: '供应商Ａ' })
  const transactions = [bank('new', -80.21, { counterparty: '供应商A' }), bank('OLD-1', -10, { counterparty: '供应商A' }), bank('empty', -10, { counterparty: ' ' })]
  const invoices = [invoice('OLD-IN', 123, '供应商A', '01'), invoice('new-in', 30, '供应商Ａ', '03'), invoice('pending', 100, '供应商A', '04', { status: 'pending' }), invoice('no-party', 18, null, '05')]
  const p = planSettlement({ mode: 'payable', invoices, transactions, records: [historical], closedPeriods: [historical.period] })
  assert.equal(p.history, 1)
  assert.equal(p.pending, 1)
  assert.equal(p.excess[0].amount, 50.21)
  assert.match(p.excess[0].reason, /超出部分未自动冲抵/)
  assert.deepEqual(p.rows.filter(row => row.input).map(row => [row.no, row.added]), [['new-in', 30]])
  assert.equal(p.rows.filter(row => row.reason === '缺少往来单位名称').length, 2)
  assert.equal(p.rows.find(row => row.key === 'record:closed').action, 'skip')
})

const memoryStorage = () => {
  const data = new Map()
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
}
const assertOpen = (company, label) => { if (company !== companyId || label !== period) throw new Error('账期未开放') }
const meta = { now: '2026-11-30T12:00:00Z', id: 'preview-1', assertOpen }

test('browser bank records mirror native source, date, cent, closed-period and completion validation', () => {
  const storage = memoryStorage()
  const source = { id: 'b', company_id: companyId, period, account_name: '基本户', serial_no: '001', income_amount: 10.12, expense_amount: 0 }
  const input = { company_id: companyId, period, reconciliation_no: 'R1', reconciliation_date: endDate, bank_transaction_id: 'b', account_name: '基本户', transaction_no: '001', bank_amount: 10.12, book_amount: 10.13, match_status: '金额不符', status: '异常' }
  const write = (extra, update = false) => writeBrowserReconciliation(storage, { ...input, ...extra }, { ...meta, sources: [source], update })
  for (const extra of [{ status: '已完成' }, { account_name: '其他' }, { bank_amount: 10.13 }, { bank_transaction_id: 'foreign' }, { bank_amount: 10.123 }, { book_amount: Infinity }, { book_amount: -1 }, { reconciliation_date: '2026-11-31' }, { period: '2026-10', reconciliation_date: '2026-10-31' }]) assert.throws(() => write(extra))
  assert.equal(write({}).difference_amount, -0.01)
  assert.throws(() => write({}), /已在当前账套登记/)
  assert.equal(write({ id: meta.id, book_amount: 10.12, match_status: '已匹配', status: '已完成' }, true).difference_amount, 0)
  assert.equal(readBrowserReconciliations(storage).length, 1)
})

test('browser settlement retains historical storage shape and enforces update scope and decimal limits', () => {
  const storage = memoryStorage()
  const input = { company_id: companyId, period, settlement_type: 'payable', settlement_no: 'P1', settlement_date: endDate, counterparty: '供方', total_amount: 18.01, settled_amount: 10.02 }
  const invoke = (action, args, context = meta) => runBrowserSettlementCommand(storage, action, args, context)
  assert.equal(invoke('create_settlement_record', { input }).balance_amount, 7.99)
  for (const extra of [{ settled_amount: 18.02 }, { settled_amount: .001 }, { total_amount: -1 }, { company_id: 'wrong' }, { settlement_date: '2026-10-31' }]) assert.throws(() => invoke('update_settlement_record', { input: { ...input, id: meta.id, ...extra } }))
  assert.throws(() => invoke('update_settlement_record', { input: { ...input, id: meta.id } }, { ...meta, assertOpen: () => { throw Error('已结账') } }), /已结账/)
  assert.equal(invoke('update_settlement_record', { input: { ...input, id: meta.id, settled_amount: 18.01, settlement_type: 'receivable' } }).settlement_type, 'payable')
  assert.equal(invoke('get_settlement_records', { companyId, settlementType: 'payable' })[0].status, '已核销')
})
