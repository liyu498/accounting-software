import assert from 'node:assert/strict'
import test from 'node:test'
import { generalLedgerGroups, generalLedgerExportRows } from '../src/lib/ledgerPresentation.ts'
import { accountingLayoutData } from './fixtures/accounting-layout-data.mjs'
import * as presentation from '../src/lib/ledgerPresentation.ts'

test('general ledger groups opening, current and true cumulative activity without changing signs', () => {
  const data = accountingLayoutData()
  data.general[0].period_debit = -25
  const groups = generalLedgerGroups(data.general, data.trial, '2026-11')
  assert.equal(groups.length, 3)
  assert.deepEqual(groups[0].lines.map(line => line.summary), ['期初余额', '本期合计', '本年累计'])
  assert.equal(groups[0].lines[0].debit, null)
  assert.equal(groups[0].lines[0].balance, 1000)
  assert.equal(groups[0].lines[1].debit, -25)
  assert.equal(groups[0].lines[2].debit, 250)
  assert.equal(groups[1].lines[0].direction, '贷')
  const rows = generalLedgerExportRows(groups)
  assert.equal(rows.length, 9)
  assert.deepEqual(rows[2], ['1001', '库存现金', '2026-11', '本年累计', 250, 0, '借', 1200])
})

test('missing cumulative activity remains unknown rather than copying current activity', () => {
  const { general } = accountingLayoutData()
  const [group] = generalLedgerGroups(general, null, '2026-11')
  assert.equal(group.lines[2].debit, null)
  assert.equal(group.lines[2].credit, null)
  assert.equal(generalLedgerExportRows([group])[2][4], '')
})

test('general-ledger detail links support summary accounts and reject blank codes', () => {
  const { general, trial } = accountingLayoutData()
  trial.items[0].is_detail = false
  const groups = generalLedgerGroups(general, trial, '2026-11')
  assert.equal(groups[0].canOpenDetail, true)
  assert.equal(groups[1].canOpenDetail, true)
  assert.equal(generalLedgerGroups(general, null, '2026-11')[0].canOpenDetail, true)
  assert.equal(generalLedgerGroups([{ ...general[0], account_code: '' }], trial, '2026-11')[0].canOpenDetail, false)
})

test('ledger range validates company, ordering and missing months before reading reports', () => {
  assert.equal(typeof presentation.ledgerPeriodRange, 'function')
  const periods = [
    { id: 'oct', company_id: 'c', period_year: 2026, period_month: 10 },
    { id: 'nov', company_id: 'c', period_year: 2026, period_month: 11 },
    { id: 'other', company_id: 'd', period_year: 2026, period_month: 11 },
    { id: 'jan', company_id: 'c', period_year: 2027, period_month: 1 },
  ]
  assert.deepEqual(presentation.ledgerPeriodRange(periods, 'c', 'oct', 'nov').map(item => item.id), ['oct', 'nov'])
  assert.throws(() => presentation.ledgerPeriodRange(periods, 'c', 'nov', 'oct'), /起始/)
  assert.throws(() => presentation.ledgerPeriodRange(periods, 'c', 'oct', 'other'), /账套/)
  assert.throws(() => presentation.ledgerPeriodRange(periods, 'c', 'nov', 'jan'), /缺少/)
  assert.throws(() => presentation.ledgerPeriodRange([...periods, { ...periods[0], id: 'duplicate' }], 'c', 'oct', 'nov'), /重复/)
})

test('balance exports retain grouped headers, numeric zeros and leaf-only totals', () => {
  const { trial } = accountingLayoutData()
  const table = presentation.balanceExportTable(trial.items, true)
  assert.deepEqual(table.headerGroups.map(group => group.label), ['期初余额', '本期发生额', '本年累计发生额', '期末余额'])
  assert.equal(table.rows[0][4], 200)
  assert.equal(table.rows[0][5], 0)
  assert.equal(table.rows.at(-1)[4], 200)
  assert.equal(presentation.balanceExportTable(trial.items, false).headers.length, 8)
})

test('range balances use first opening, signed period sums and last closing and cumulative', () => {
  assert.equal(typeof presentation.aggregateLedgerBalances, 'function')
  const { trial } = accountingLayoutData()
  const first = structuredClone(trial), last = structuredClone(trial)
  first.items[0].period_debit = 0.1
  last.items[0].period_debit = -0.3
  last.items[0].opening_debit = 1500
  last.items[0].closing_debit = 1600
  last.items[0].cumulative_debit = 700
  const before = JSON.stringify([first, last])
  const result = presentation.aggregateLedgerBalances([first, last])
  assert.equal(result.items[0].opening_debit, 1000)
  assert.equal(result.items[0].period_debit, -0.2)
  assert.equal(result.items[0].closing_debit, 1600)
  assert.equal(result.items[0].cumulative_debit, 700)
  assert.equal(JSON.stringify([first, last]), before)
})

test('balance filters and totals preserve red activity and never double count parent rows', () => {
  assert.equal(typeof presentation.filterLedgerBalances, 'function')
  const { trial } = accountingLayoutData()
  const leaf = { ...trial.items[0], account_code: '100101', account_level: 2, period_debit: -25 }
  const parent = { ...leaf, account_code: '1001', account_level: 1, is_detail: false }
  const inactive = { ...trial.items[2], account_code: '100102', account_level: 2, period_debit: 0, period_credit: 0, closing_debit: 0, closing_credit: 0 }
  const rows = presentation.filterLedgerBalances([parent, leaf, inactive], { fromCode: '1001', toCode: '100199', minLevel: 1, maxLevel: 9, hideZero: false, hideInactive: true, detailOnly: false, keyword: '' })
  assert.deepEqual(rows.map(item => item.account_code), ['1001', '100101'])
  assert.equal(presentation.ledgerDetailTotals(rows).period_debit, -25)
})

test('summary table counts unique vouchers and exposes only signed debit and credit totals', () => {
  assert.equal(typeof presentation.accountSummaryRows, 'function')
  const { general } = accountingLayoutData()
  general[0].entries.push({ ...general[0].entries[0], amount: -50 })
  general[0].period_debit = 150
  const rows = presentation.accountSummaryRows(general)
  assert.equal(rows[0].voucherCount, 1)
  assert.deepEqual(rows[0].values, ['1001', '库存现金', 150, 0])
})

test('general ledger range keeps chronological entries and endpoint balances', () => {
  assert.equal(typeof presentation.aggregateGeneralLedgers, 'function')
  const { general } = accountingLayoutData()
  const first = structuredClone(general), last = structuredClone(general)
  first[0].period_debit = -25
  last[0].opening_debit = 1500
  last[0].entries[0].voucher_id = 'later-voucher'
  const rows = presentation.aggregateGeneralLedgers([first, last])
  assert.equal(rows[0].opening_debit, 1000)
  assert.equal(rows[0].closing_debit, 1200)
  assert.equal(rows[0].period_debit, 175)
  assert.deepEqual(rows[0].entries.map(entry => entry.voucher_id), ['ui-voucher', 'later-voucher'])
})

test('multi-column analysis uses actual source subjects, includes unselected subjects and preserves credit and red values', () => {
  assert.equal(typeof presentation.multiColumnAnalysis, 'function')
  const { general } = accountingLayoutData()
  const root = general[0]
  root.entries = [
    { ...root.entries[0], source_account_code: '100101', source_account_name: '账户甲', amount: 100 },
    { ...root.entries[0], source_account_code: '100102', source_account_name: '账户乙', amount: -25 },
    { ...root.entries[0], source_account_code: '100101', source_account_name: '账户甲', direction: 'credit', amount: 30 },
  ]
  const result = presentation.multiColumnAnalysis(root, 'debit', ['100101'])
  assert.deepEqual(result.subjects.map(item => item.code), ['100101', '100102'])
  assert.deepEqual(result.rows.map(row => row.amounts), [[100, 0], [0, -25], [0, 0]])
  assert.deepEqual(result.totals, [100, -25, 75, 30])
  const credit = presentation.multiColumnAnalysis(root, 'credit', ['100101'])
  assert.deepEqual(credit.rows.map(row => row.amounts), [[0, 0], [0, 0], [30, 0]])
})
