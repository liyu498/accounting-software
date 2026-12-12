import assert from 'node:assert/strict'
import test from 'node:test'
import { createBrowserPreviewVoucher, updateBrowserPreviewVoucher, reverseBrowserPreviewVoucher } from '../src/lib/browserPreviewVouchers.js'
import { parseBrowserVoucherSheetRows } from '../src/lib/browserVoucherImport.js'
import { buildBrowserPreviewBalanceSheet, buildBrowserPreviewTrialBalance } from '../src/lib/browserPreviewReports.js'
import { buildVoucherPrintHtml } from '../src/lib/voucherPrint.js'
import { buildSettlementRulePreview } from '../src/lib/settlementExecutionWorkflow.js'

const entries = [
  { account_code: '1002', account_name: '银行存款', direction: 'debit', amount: -100 },
  { account_code: '2203', account_name: '预收账款', direction: 'credit', amount: -100 },
]
const input = { company_id: 'c', period_id: 'p', voucher_word_id: 'w', voucher_date: '2026-11-21', entries }

test('red-letter voucher creation and editing preserve signed amounts and original directions', () => {
  const voucher = createBrowserPreviewVoucher({ input, vouchers: [] })
  assert.equal(voucher.total_debit, -100)
  assert.equal(voucher.entries[0].direction, 'debit')
  const updated = updateBrowserPreviewVoucher({ input: { id: voucher.id, entries: entries.map(entry => ({ ...entry, amount: -50 })) }, companyId: 'c', vouchers: [voucher] })
  assert.equal(updated.voucher.total_credit, -50)
  const trial = buildBrowserPreviewTrialBalance([{ ...voucher, status: 'approved' }], 'p')
  assert.equal(trial.total_period_debit, -100)
  assert.equal(trial.total_period_credit, -100)
  assert.equal(trial.is_balanced, true)
  for (const amount of [0, NaN, Infinity]) assert.throws(() => createBrowserPreviewVoucher({ input: { ...input, entries: entries.map(entry => ({ ...entry, amount })) }, vouchers: [] }))
})

test('red-letter vouchers import in both formats without changing debit-credit direction', () => {
  const chronological = parseBrowserVoucherSheetRows([
    ['日期', '凭证号', '摘要', '科目编码', '科目名称', '借方金额', '贷方金额'],
    ['2026-11-21', '记-1', '红字', '1002', '银行存款', -100, ''],
    ['', '', '红字', '2203', '预收账款', '', -100],
  ], 'chronological')
  assert.equal(chronological.error_count, 0)
  assert.deepEqual(chronological.rows.map(row => [row.direction, row.amount]), [['debit', -100], ['credit', -100]])
  const standard = parseBrowserVoucherSheetRows([
    ['日期', '摘要', '科目编码', '方向', '金额'],
    ['2026-11-21', '红字', '1002', '借', -100],
  ], 'standard')
  assert.equal(standard.error_count, 0)
})

test('red-letter print keeps negative amounts, uppercase total and red amount styling', () => {
  const html = buildVoucherPrintHtml({ voucher: { summary: '红字调整' }, entries })
  assert.match(html, /负壹佰元整/)
  assert.match(html, /red-amount/)
  assert.match(html, /-100\.00/)
})

test('reversing a red voucher negates amounts on the same side without inflating turnover', () => {
  const source = { ...createBrowserPreviewVoucher({ input, vouchers: [] }), status: 'approved' }
  const result = reverseBrowserPreviewVoucher({ id: source.id, companyId: 'c', reversedBy: '验收员', vouchers: [source] })
  assert.equal(result.reversal.entries[0].direction, 'debit')
  assert.equal(result.reversal.entries[0].amount, 100)
  const trial = buildBrowserPreviewTrialBalance(result.vouchers, 'p')
  assert.equal(trial.total_period_debit, 0)
  assert.equal(trial.total_period_credit, 0)
})

test('mixed red and positive entries keep signed turnover, including zero-net same-side adjustments', () => {
  const mixed = createBrowserPreviewVoucher({ input: { ...input, entries: [
    { ...entries[0], amount: 100 }, { ...entries[0], amount: -25 },
    { ...entries[1], amount: 75 },
  ] }, vouchers: [] })
  assert.equal(mixed.total_debit, 75)
  assert.equal(mixed.total_credit, 75)
  const adjustment = createBrowserPreviewVoucher({ input: { ...input, entries: [
    { ...entries[0], amount: -100 }, { ...entries[0], account_code: '1001', account_name: '库存现金', amount: 100 },
  ] }, vouchers: [] })
  assert.equal(adjustment.total_debit, 0)
  assert.equal(adjustment.total_credit, 0)
  assert.deepEqual(adjustment.entries.map(entry => entry.amount), [-100, 100])
  const trial = buildBrowserPreviewTrialBalance([{ ...adjustment, status: 'approved' }], 'p')
  assert.equal(trial.items.find(item => item.account_code === '1002').period_debit, -100)
  assert.equal(trial.items.find(item => item.account_code === '1001').period_debit, 100)
})

test('signed voucher totals cannot overflow even when every input amount is finite', () => {
  const overflowing = [
    { ...entries[0], amount: -Number.MAX_VALUE }, { ...entries[0], amount: -Number.MAX_VALUE },
    { ...entries[1], amount: -Number.MAX_VALUE }, { ...entries[1], amount: -Number.MAX_VALUE },
  ]
  assert.throws(() => createBrowserPreviewVoucher({ input: { ...input, entries: overflowing }, vouchers: [] }))
})

test('editing a red voucher rejects invalid directions rather than converting them into debit adjustments', () => {
  const voucher = createBrowserPreviewVoucher({ input, vouchers: [] })
  assert.throws(() => updateBrowserPreviewVoucher({ input: { id: voucher.id, entries: [
    { ...entries[0], direction: 'invalid', amount: -100 }, { ...entries[1], direction: 'debit', amount: 100 },
  ] }, companyId: 'c', vouchers: [voucher] }))
})

test('red-letter balance sheets keep negative balances in their account sections', () => {
  const voucher = { ...createBrowserPreviewVoucher({ input, vouchers: [] }), status: 'approved' }
  const sheet = buildBrowserPreviewBalanceSheet([voucher], 'p')
  const bank = sheet.items.find(item => item.item_code === '1002')
  const advance = sheet.items.find(item => item.item_code === '2203')
  assert.equal(bank.section, 'asset')
  assert.equal(bank.ending_balance, -100)
  assert.equal(advance.section, 'liability')
  assert.equal(advance.ending_balance, -100)
  assert.equal(sheet.total_assets, -100)
  assert.equal(sheet.total_liabilities, -100)
  assert.equal(sheet.total_equity, 0)
  assert.equal(sheet.is_balanced, true)
})

test('settlement preview offsets a reversed original with its red reversal', () => {
  const original = { ...createBrowserPreviewVoucher({ input, vouchers: [] }), status: 'approved' }
  const { vouchers } = reverseBrowserPreviewVoucher({ id: original.id, companyId: 'c', vouchers: [original] })
  assert.throws(() => buildSettlementRulePreview({
    rule: { id: 'rule', name: '调整结转', rule_type: 'custom', source_formula: '1002', target_account_code: '3103', is_enabled: 1 },
    periodLabel: '2026-11',
    accounts: [
      { code: '1002', name: '银行存款', account_type: 'asset' },
      { code: '3103', name: '本年利润', account_type: 'equity' },
    ],
    vouchers,
  }), /没有可结转/)
})
