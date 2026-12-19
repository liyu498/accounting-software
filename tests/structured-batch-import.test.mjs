import assert from 'node:assert/strict'
import test from 'node:test'
import { autoMapImportHeaders, batchImportTemplate, decodeCsvBytes, normalizeImportDate, parseCsvRows, prepareImportTable, previewStructuredImport, readStructuredImportFile } from '../src/lib/structuredBatchImportWorkflow.js'

const periodLabel = '2026-11'
function preview(mode, rows, options, remap) {
  const table = prepareImportTable(typeof rows === 'string' ? parseCsvRows(rows) : rows, mode)
  return previewStructuredImport(table, { ...table.mapping, ...remap }, { mode, periodLabel, ...options })
}
const invoiceHeader = ['发票号码', '发票代码', '开票日期', '购买方名称', '不含税金额', '税额', '税率', '价税合计']
const bankHeader = ['交易日期', '流水号', '交易金额', '收支方向', '账户余额']

test('UTF-8, BOM and GB18030 use one strict RFC-4180 parser', async () => {
  const sample = '日期,摘要,交易金额\r\n2026-11-26,"附言""一""\r\n第二行","12,345.67"\n2026-11-27,,'
  const rows = [['日期', '摘要', '交易金额'], ['2026-11-26', '附言"一"\r\n第二行', '12,345.67'], ['2026-11-27', '', '']]
  for (const prefix of ['', '\uFEFF']) {
    const file = new File([prefix + sample], 'utf.csv')
    assert.deepEqual(await readStructuredImportFile(file), { rows, encoding: 'UTF-8' })
  }
  // GBK encodes 交易金额 as these eight bytes; GB18030 also supports four-byte characters.
  const raw = Buffer.concat([Buffer.from('bdbbd2d7bdf0b6ee', 'hex'), Buffer.from(','),
    Buffer.from('9439fc36', 'hex')])
  const decoded = decodeCsvBytes(raw)
  assert.equal(decoded.encoding, 'GB18030')
  assert.equal(decoded.text, '交易金额,😀')
  assert.throws(() => parseCsvRows('a,b\n"unclosed'), /引号未闭合/)
  assert.throws(() => parseCsvRows('a,"b"c'), /引号格式错误/)
  assert.throws(() => parseCsvRows('a,b"c'), /引号格式错误/)
})

test('enforces file and table bounds and detects leading headers and footer rows', async () => {
  await assert.rejects(readStructuredImportFile(new File([], 'empty.csv')), /空文件/)
  await assert.rejects(readStructuredImportFile({ size: 25 * 1024 ** 2 + 1, name: 'large.xlsx' }), /25 MB/)
  assert.throws(() => parseCsvRows('a,'.repeat(128)), /128 列/)
  assert.throws(() => parseCsvRows('a\n'.repeat(10001)), /10,000 行/)
  assert.throws(() => prepareImportTable([Array(129).fill('A')], 'output_invoice'), /128 列/)
  const table = prepareImportTable([
    [], ['账户明细查询', '制表时间', '账号：001'], ['交易日期', '流水号', '借方金额', '贷方金额'],
    [], ['2026-11-02', 'A001', '', 50], ['本页小计', '', '', 50], ['合计'], ['总计'], ['制表说明'],
  ], 'bank_transaction')
  assert.equal(table.headerRowNumber, 3)
  assert.deepEqual(table.data.map(row => row.rowNumber), [5])
  assert.equal(table.mapping.incomeAmount, 3)
  assert.equal(table.mapping.expenseAmount, 2)
  const leadingSummary = prepareImportTable([
    ['摘要', '交易日期', '流水号', '交易金额'],
    ['合计款项到账', '2026-11-02', 'B1', 25], ['第二笔', '2026-11-03', 'B2', 20], ['总计', '', '', 45],
  ], 'bank_transaction')
  assert.deepEqual(leadingSummary.data.map(row => row.rowNumber), [2, 3])
})

test('invoice synonyms favor the corresponding party and exact duplicate identity', () => {
  const headers = ['票号', '购买方', '开票方名称', '销售方税号', '购方税号', '合计金额', '发票日期', '数字化电子发票号码']
  assert.deepEqual(Object.values(autoMapImportHeaders(headers, 'input_invoice')).slice(0, 4), [7, 6, 2, 5])
  assert.equal(autoMapImportHeaders(headers, 'output_invoice').counterpartyTaxId, 4)
  const data = preview('output_invoice', [invoiceHeader, ['00042', 'Ａ', '2026-11-01', '购方', 30, 0, '免税', 30]], {
    existingInvoices: [{ invoiceCode: 'A', invoiceNo: '00042' }],
  })
  assert.equal(data.duplicateCount, 1)
  assert.equal(data.ready.length, 0)
})

test('sums noncontiguous invoice lines by exact cent and rejects inconsistent aggregate columns', () => {
  const header = [...invoiceHeader, '货物或应税劳务、服务名称', '合计金额', '合计税额', '发票价税合计']
  const valid = [
    header, ['X', '', '2026/11/1', '购方', 0.1, 0.01, 13, 0.11, '服务一', 0.3, 0.03, 0.33],
    ['Y', 'C', '20261102', '另一购方', 2, 0, 0, 2, '服务三', 2, 0, 2],
    ['X', '', '2026-11-01', '购方', 0.2, 0.02, 0.13, 0.22, '服务二', '', '', ''],
  ]
  const ok = preview('output_invoice', valid)
  assert.equal(ok.ready.length, 2)
  assert.deepEqual(ok.ready[0].sourceRows, [2, 4])
  assert.deepEqual(ok.ready[0].record.lines.map(line => line.itemName), ['服务一', '服务二'])
  assert.deepEqual([ok.ready[0].record.amount, ok.ready[0].record.taxAmount, ok.ready[0].record.taxRate], [0.3, 0.03, 0.13])
  valid[1][9] = 0.31
  assert.deepEqual(preview('output_invoice', valid).rows.map(row => row.status), ['error', 'ready', 'error'])
  valid[1][9] = 0.3
  valid[1][7] = 0.12
  assert.equal(preview('output_invoice', valid).errorCount, 2)
  valid[1][7] = 0.33
  valid[3][7] = 0.33
  assert.equal(preview('output_invoice', valid).ready.length, 2)
})

test('single summary invoice gets an identical generated line; contradictory duplicate rows are blocked', () => {
  const header = [...invoiceHeader, '备注', '发票状态']
  const row = ['INV', '', new Date('2026-11-05T00:00Z'), '客户', '1,234.56', '0.01', '0%', 1234.57, '代理服务', '正常']
  const duplicate = [...row]
  const ok = preview('output_invoice', [header, row, duplicate])
  assert.equal(ok.duplicateCount, 1)
  const invoice = ok.ready[0].record
  assert.equal(invoice.amount, 1234.56)
  assert.equal(invoice.lines.length, 1)
  assert.deepEqual(invoice.lines.map(line => [line.itemName, line.amount, line.taxAmount, line.taxRate]), [['代理服务', 1234.56, 0.01, 0]])
  duplicate[3] = '矛盾购方'
  assert.equal(preview('output_invoice', [header, row, duplicate]).errorCount, 2)
  for (const status of ['作废', '已作废', '红冲全额作废', '异常']) {
    assert.match(preview('output_invoice', [header, [...row.slice(0, 9), status]]).rows[0].message, /发票状态/)
  }
  assert.match(preview('output_invoice', [header, [1234567890123456, ...row.slice(1)]]).rows[0].message, /丢失精度/)
})

test('blocks invalid and future dates, and only explicit input option admits prior-month invoices', () => {
  const rows = [
    invoiceHeader.map(name => name === '购买方名称' ? '供应商名称' : name),
    ['P', '', '2026年10月28日', '', 12, '', '免税', 12],
    ['F', '', '2026-12-01', '供应商', 12, 0, '0%', 12],
    ['B', '', '2026-11-31', '供应商', 12, 0, '0%', 12],
  ]
  assert.equal(preview('input_invoice', rows).errorCount, 3)
  const allowed = preview('input_invoice', rows, { allowPastInput: true })
  assert.equal(allowed.errorCount, 2)
  assert.equal(allowed.ready[0].record.invoiceDate, '2026-10-28')
  assert.equal(allowed.ready[0].record.lines[0].itemName, '进项发票导入明细')
  assert.equal(preview('output_invoice', [invoiceHeader, ['X', '', '2026-10-29', '客户', 12, 0]], { allowPastInput: true }).errorCount, 1)
  assert.equal(normalizeImportDate(46332), '2026-11-06')
})

test('bank direction, signs, absent balance and account balance rules', () => {
  const data = [
    bankHeader,
    ['2026-11-02 12:30:00', 'a', '12,345.67', 'CR', ''],
    ['2026-11-02', 'b', '35', '借', 0],
    ['2026-11-02', 'c', '19', 'unknown', ''],
    ['2026-10-02', 'd', 30, '收', ''],
    ['2026-11-02', 'e', 30, '收', '-2'],
    ['2026-11-02', 'f', -30, '收入', ''],
  ]
  const result = preview('bank_transaction', data)
  assert.deepEqual(result.ready.map(({ record }) => [record.incomeAmount, record.expenseAmount, record.balance]), [[12345.67, 0, undefined], [0, 35, 0]])
  assert.equal(result.errorCount, 4)
  const unsigned = preview('bank_transaction', [bankHeader, ['2026-11-02', 'a', -30, '', ''], ['2026-11-02', 'b', 5, '', '']], {}, { direction: -1 })
  assert.deepEqual(unsigned.ready.map(({ record }) => [record.incomeAmount, record.expenseAmount]), [[0, 30], [5, 0]])
  const split = preview('bank_transaction', [
    ['交易日期', '流水号', '贷方发生额', '借方发生额', '交易金额'],
    ['2026-11-02', 'a', 5, '', 80], ['2026-11-02', 'b', '', 9, 80],
    ['2026-11-02', 'c', 3, 1, 80], ['2026-11-02', 'd', '', '', 80],
  ])
  assert.deepEqual(split.ready.map(({ record }) => [record.incomeAmount, record.expenseAmount]), [[5, 0], [0, 9]])
  assert.equal(split.errorCount, 2)
})

test('bank existing / file duplicate and explicit stable fallback serial from file SHA-256', () => {
  const header = ['交易日期', '流水号', '交易金额']
  const rows = [header, ['2026-11-03', 'B', 10], ['2026-11-04', 'B', 12], ['2026-11-04', 'C', 30]]
  const result = preview('bank_transaction', rows, { existingSerials: ['C'] })
  assert.deepEqual(result.rows.map(row => row.status), ['ready', 'duplicate', 'duplicate'])
  const noSerial = [['交易日期', '交易金额', '摘要'], ['2026-11-03', 5, '客户付款']]
  assert.match(preview('bank_transaction', noSerial).missing[0], /流水号/)
  const options = { generateSerials: true, checksum: 'abcdef0123456789'.repeat(4) }
  const serialNo = preview('bank_transaction', noSerial, options).ready[0].record.serialNo
  assert.equal(serialNo, 'IMP-202611-ABCDEF-0002')
  assert.equal(preview('bank_transaction', noSerial, { ...options, existingSerials: [serialNo] }).duplicateCount, 1)
  for (const mode of ['bank_transaction', 'input_invoice', 'output_invoice']) assert.equal(preview(mode, batchImportTemplate(mode, periodLabel)).ready.length, 1)
})
