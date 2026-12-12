import assert from 'node:assert/strict'
import test from 'node:test'
import { createBrowserPreviewVoucher, copyBrowserPreviewVoucher, updateBrowserPreviewVoucher, reverseBrowserPreviewVoucher, setBrowserPreviewVoucherStatus } from '../src/lib/browserPreviewVouchers.js'
import { createMergedVoucherDraft } from '../src/lib/voucherMergeWorkflow.js'
import { createVoucherTemplateEntries, applyVoucherTemplateToDraft } from '../src/lib/voucherTemplateWorkflow.js'
import { buildVoucherPrintHtml } from '../src/lib/voucherPrint.js'
import { parseBrowserVoucherSheetRows } from '../src/lib/browserVoucherImport.js'
import { foreignToBaseAmount } from '../src/lib/foreignCurrencyAmount.js'

const entries = [
  { account_code: '1002', account_name: '银行存款', direction: 'debit', amount: 71.25, currency_id: 'usd', exchange_rate: 7.125, original_amount: 10 },
  { account_code: '2203', account_name: '预收账款', direction: 'credit', amount: 71.25 },
]
const input = { company_id: 'c', period_id: 'p', voucher_word_id: 'w', voucher_date: '2026-12-03', entries }

test('foreign original amount and transaction rate survive create, edit and red reversal independently of base amounts', () => {
  const voucher = createBrowserPreviewVoucher({ input, vouchers: [] })
  assert.equal(voucher.entries[0].original_amount, 10)
  assert.equal(voucher.entries[1].original_amount, null)
  assert.equal(voucher.total_debit, 71.25)
  const changed = entries.map(row => ({ ...row, amount: 142.5, ...(row.currency_id ? { original_amount: 20 } : {}) }))
  const updated = updateBrowserPreviewVoucher({ input: { id: voucher.id, entries: changed }, companyId: 'c', vouchers: [voucher] }).voucher
  assert.equal(updated.entries[0].original_amount, 20)
  const result = reverseBrowserPreviewVoucher({ id: updated.id, companyId: 'c', vouchers: [{ ...updated, status: 'approved' }] })
  assert.equal(result.reversal.entries[0].original_amount, -20)
  assert.equal(result.reversal.entries[0].amount, -142.5)
  assert.equal(result.reversal.entries[0].exchange_rate, 7.125)
})

test('foreign writes reject missing basis, invalid rate, orphan dimensions and mismatched or opposite-signed conversion', () => {
  for (const patch of [
    { original_amount: null }, { original_amount: 0 }, { original_amount: -10 },
    { original_amount: Infinity }, { original_amount: 10.0000001 },
    { exchange_rate: null }, { exchange_rate: 0 }, { exchange_rate: Infinity },
    { exchange_rate: 7.125000001 }, { original_amount: 9 }, { currency_id: null },
  ]) assert.throws(() => createBrowserPreviewVoucher({ input: { ...input, entries: [{ ...entries[0], ...patch }, entries[1]] }, vouchers: [] }), /原币|外币|汇率|本币/)
})

test('conversion uses decimal half-away rounding, including negative ties', () => {
  for (const sign of [1, -1]) {
    const voucher = createBrowserPreviewVoucher({ input: { ...input, entries: [
      { ...entries[0], amount: sign * 1.01, original_amount: sign, exchange_rate: 1.005 },
      { ...entries[1], amount: sign * 1.01 },
    ] }, vouchers: [] })
    assert.equal(voucher.entries[0].original_amount, sign)
  }
})

test('conversion keeps all product digits before cent rounding instead of rounding a below-half value twice', () => {
  assert.equal(foreignToBaseAmount('599999.999999', '1000.00000001'), '600000000.00')
  assert.equal(foreignToBaseAmount('-599999.999999', '1000.00000001'), '-600000000.00')
  assert.throws(() => foreignToBaseAmount('1000000000', '1'), /原币/)
  assert.throws(() => foreignToBaseAmount('1', '1000000.00000001'), /汇率/)
})

test('template roundtrip retains explicit original amount; legacy missing originals remain missing', () => {
  const draft = { accountCode: '1002', accountName: '银行存款', direction: 'debit', amount: '71.25', currencyId: 'usd', exchangeRate: '7.125', originalAmount: '10' }
  const saved = createVoucherTemplateEntries([draft])
  assert.equal(saved[0].original_amount, 10)
  const applied = applyVoucherTemplateToDraft({}, saved)
  assert.equal(applied.entries[0].originalAmount, '10')
  const legacy = { ...saved[0] }; delete legacy.original_amount
  assert.equal(applyVoucherTemplateToDraft({}, [legacy]).entries[0].originalAmount, '')
})

test('printed original basis is explicit, including legacy missing basis and rates equal to one', () => {
  const html = buildVoucherPrintHtml({ voucher: {}, entries: [entries[0], { ...entries[0], original_amount: null }, { ...entries[0], original_amount: 71.25, exchange_rate: 1 }] })
  assert.match(html, /原币 10/)
  assert.match(html, /原币 待补录/)
  assert.match(html, /汇率 1/)
})

test('Excel parsing preserves explicit currency identity, original amount and transaction rate without shadowing base amount', () => {
  const parsed = parseBrowserVoucherSheetRows([
    ['日期', '摘要', '科目编码', '方向', '金额', '币种标识', '原币金额', '汇率'],
    ['2026-12-03', '外币收款', '1002', '借', 71.25, 'usd', 10, 7.125],
  ], 'standard')
  assert.equal(parsed.error_count, 0)
  assert.equal(parsed.rows[0].amount, 71.25)
  assert.equal(parsed.rows[0].original_amount, 10)
  assert.equal(parsed.rows[0].exchange_rate, 7.125)
  assert.equal(parsed.rows[0].currency_id, 'usd')
  const bad = parseBrowserVoucherSheetRows([
    ['日期', '摘要', '科目编码', '方向', '金额', '币种标识', '原币金额', '汇率'],
    ['2026-12-03', '外币收款', '1002', '借', 71.25, 'usd', '', 7.125],
  ], 'standard')
  assert.ok(bad.error_count > 0)
})

test('legacy missing originals remain reversible but cannot be newly approved', () => {
  const voucher = createBrowserPreviewVoucher({ input, vouchers: [] })
  delete voucher.entries[0].original_amount
  const copy = copyBrowserPreviewVoucher({ id: voucher.id, companyId: 'c', vouchers: [voucher] })
  assert.equal(copy.entries[0].original_amount, null)
  assert.throws(() => setBrowserPreviewVoucherStatus({ id: voucher.id, companyId: 'c', status: 'approved', vouchers: [voucher] }), /原币/)
  const result = reverseBrowserPreviewVoucher({ id: voucher.id, companyId: 'c', vouchers: [{ ...voucher, status: 'approved' }] })
  assert.equal(result.reversal.entries[0].original_amount, null)
  assert.equal(result.reversal.entries[0].amount, -71.25)
})

test('voucher merge retains original amount per source entry, without netting currencies or rewriting source vouchers', () => {
  const voucher = createBrowserPreviewVoucher({ input, vouchers: [] })
  const copy = copyBrowserPreviewVoucher({ id: voucher.id, companyId: 'c', vouchers: [voucher] })
  const originals = structuredClone([voucher, copy])
  const merged = createMergedVoucherDraft([voucher, copy])
  assert.deepEqual(merged.entries.filter(row => row.currency_id).map(row => row.original_amount), [10, 10])
  assert.deepEqual([voucher, copy], originals)
})
