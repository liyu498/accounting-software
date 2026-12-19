import Decimal from 'decimal.js'
import { assertLocalFileWithinLimit, MAX_STRUCTURED_IMPORT_FILE_BYTES } from './fileLimits.ts'

export const MAX_IMPORT_ROWS = 10_000
export const MAX_IMPORT_COLUMNS = 128
const cellText = value => String(value ?? '').trim()
const hasValue = value => cellText(value) !== ''
const headerKey = value => cellText(value).normalize('NFKC').replace(/[\s*＊:：]/g, '').toLowerCase()
const summaryLine = row => /^(合计|本页小计|总计|制表说明|边界说明)/.test(cellText(row.find(hasValue)))

export function decodeCsvBytes(bytes) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' }
  } catch {
    return { text: new TextDecoder('gb18030', { fatal: true }).decode(bytes), encoding: 'GB18030' }
  }
}

export function parseCsvRows(text) {
  const rows = []
  let row = [], field = '', state = 'start'
  const pushField = () => {
    if (row.length >= MAX_IMPORT_COLUMNS) throw Error('导入文件不能超过 128 列')
    row.push(field)
    field = ''
    state = 'start'
  }
  const pushRow = () => {
    pushField()
    if (rows.length >= MAX_IMPORT_ROWS) throw Error('导入文件不能超过 10,000 行')
    rows.push(row)
    row = []
  }
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i]
    if (state === 'quoted') {
      if (ch === '"') state = 'closed'
      else field += ch
    } else if (ch === ',' || ch === '\r' || ch === '\n') {
      if (ch === ',') pushField()
      else {
        pushRow()
        if (ch === '\r' && text[i + 1] === '\n') i++
      }
    } else if (ch === '"' && state === 'closed') {
      field += '"'
      state = 'quoted'
    } else if (ch === '"' && state === 'start') {
      state = 'quoted'
    } else if (ch === '"' || state === 'closed') {
      throw Error(`CSV 第 ${rows.length + 1} 行引号格式错误`)
    } else {
      field += ch
      state = 'plain'
    }
  }
  if (state === 'quoted') throw Error(`CSV 第 ${rows.length + 1} 行引号未闭合`)
  if (row.length || field || state !== 'start') pushRow()
  return rows
}

function checkDimensions(rows) {
  if (rows.length > MAX_IMPORT_ROWS) throw Error('导入文件不能超过 10,000 行')
  if (rows.some(row => row.length > MAX_IMPORT_COLUMNS)) throw Error('导入文件不能超过 128 列')
}

export async function readStructuredImportFile(file) {
  assertLocalFileWithinLimit(file, MAX_STRUCTURED_IMPORT_FILE_BYTES, '导入文件')
  if (/\.csv$/i.test(file.name)) {
    const { text, encoding } = decodeCsvBytes(await file.arrayBuffer())
    return { rows: parseCsvRows(text), encoding }
  }
  if (!/\.xlsx$/i.test(file.name)) throw Error('请选择 .xlsx 或 .csv 文件')
  // Request only the first worksheet. Keep its original row coordinates for preflight.
  const { readSheet } = await import('read-excel-file/browser')
  const rows = await readSheet(file)
  checkDimensions(rows)
  return { rows, encoding: 'XLSX' }
}

const field = (id, label, aliases = [], required = false) => ({ id, label, aliases: [label, ...aliases], required })
const invoiceFields = (input) => [
  field('invoiceNo', '发票号码', ['数电票号码', '数字化电子发票号码', '票号'], true),
  field('invoiceDate', '开票日期', ['发票日期', '日期'], true),
  field('counterpartyName', input ? '销售方名称' : '购买方名称', input
    ? ['销方名称', '供应商名称', '开票方名称', '销售方']
    : ['购方名称', '客户名称', '购买方'], !input),
  field('amount', '不含税金额', ['明细金额', '金额', '不含税收入', '合计金额'], true),
  field('taxAmount', '税额', ['明细税额', '销项税额', '进项税额', '合计税额']),
  field('taxRate', '税率', ['征收率', '税率/征收率']),
  field('totalAmount', '价税合计', ['含税金额', '明细价税合计']),
  field('invoiceCode', '发票代码'),
  field('counterpartyTaxId', input ? '销售方纳税人识别号' : '购买方纳税人识别号', input
    ? ['销方税号', '销售方税号'] : ['购方税号', '购买方税号']),
  field('invoiceStatus', '发票状态'),
  field('itemName', '项目名称', ['货物或应税劳务名称', '货物或应税劳务、服务名称', '商品名称', '货物名称']),
  field('specification', '规格型号'),
  field('unit', '单位'),
  field('quantity', '数量'),
  field('unitPrice', '单价'),
  field('taxClassificationCode', '税收分类编码'),
  field('remarks', '备注', ['业务备注']),
  field('invoiceAmount', '发票汇总金额', ['发票合计金额', '合计金额']),
  field('invoiceTaxAmount', '发票汇总税额', ['发票合计税额', '合计税额']),
  field('invoiceTotalAmount', '发票价税合计', ['发票含税金额', '汇总价税合计']),
]
const bankFields = [
  field('transactionDate', '交易日期', ['记账日期', '交易时间', '日期'], true),
  field('serialNo', '流水号', ['交易流水号', '银行流水号', '凭证号']),
  field('incomeAmount', '收入金额', ['贷方发生额', '贷方金额', '转入金额', '收款金额', '收入']),
  field('expenseAmount', '支出金额', ['借方发生额', '借方金额', '转出金额', '付款金额', '支出']),
  field('singleAmount', '交易金额', ['发生额', '金额']),
  field('direction', '收支方向', ['借贷标志', '交易方向', '收支标志']),
  field('counterparty', '对方户名', ['对方名称', '交易对手', '收(付)方名称', '对方账号名称']),
  field('summary', '摘要', ['交易摘要', '用途', '附言', '备注']),
  field('balance', '账户余额', ['余额', '本次余额', '交易后余额']),
]
export const batchImportFields = {
  output_invoice: invoiceFields(false),
  input_invoice: invoiceFields(true),
  bank_transaction: bankFields,
}

export function autoMapImportHeaders(headers, mode) {
  const columns = headers.map(headerKey)
  const taken = new Set()
  return Object.fromEntries(batchImportFields[mode].map(({ id, aliases }) => {
    const index = aliases.map(headerKey)
      .map(alias => columns.findIndex((value, i) => value && value === alias && !taken.has(i)))
      .find(i => i >= 0)
    if (index !== undefined) taken.add(index)
    return [id, index ?? -1]
  }))
}

export function prepareImportTable(rows, mode) {
  checkDimensions(rows)
  const nonEmpty = rows.flatMap((values, index) => values.some(hasValue) ? [{ values, rowNumber: index + 1 }] : [])
  const candidates = nonEmpty.slice(0, 15).filter(row => row.values.filter(value => typeof value === 'string' && hasValue(value)).length >= 3)
  let header, best = -1
  for (const row of candidates) {
    const scoreMode = item => Object.values(autoMapImportHeaders(row.values, item)).filter(index => index >= 0).length
    const score = mode ? scoreMode(mode) : Math.max(...Object.keys(batchImportFields).map(scoreMode))
    if (score > best) { header = row; best = score }
  }
  if (!header && !mode) header = nonEmpty[0]
  if (!header) throw Error('前 15 个非空行内未找到至少包含 3 列文本的表头')
  const data = nonEmpty.filter(row => row.rowNumber > header.rowNumber)
  while (data.length && summaryLine(data[data.length - 1].values)) data.pop()
  const width = data.reduce((max, row) => Math.max(max, row.values.length), header.values.length)
  const headers = Array.from({ length: width }, (_, i) => cellText(header.values[i]))
  return { headers, data, headerRowNumber: header.rowNumber, mapping: mode ? autoMapImportHeaders(headers, mode) : {} }
}

export function normalizeImportDate(raw) {
  let date = ''
  if (raw instanceof Date && Number.isFinite(+raw)) date = raw.toISOString().slice(0, 10)
  else {
    const value = cellText(raw).normalize('NFKC')
    const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(value)
    const split = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:(?:\s+|T)\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(value)
    const parts = compact || split
    if (parts) date = [parts[1], parts[2].padStart(2, '0'), parts[3].padStart(2, '0')].join('-')
    else if (/^\d{1,5}(?:\.\d+)?$/.test(value) && +value >= 61) {
      date = new Date(Date.UTC(1899, 11, 30) + Math.floor(+value) * 86_400_000).toISOString().slice(0, 10)
    }
  }
  const parsed = new Date(date + 'T00:00:00Z')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) throw Error('日期无效')
  return date
}

function decimal(raw, label, options = {}) {
  const { optional = false, money = false, signed = false } = options
  let value = cellText(raw).normalize('NFKC').replace(/^[¥￥]\s*/, '').replace(/−/g, '-')
  if (!value && optional) return undefined
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value) && !/^[+-]?\.\d+$/.test(value)) throw Error(`${label}不是有效数字`)
  value = value.replace(/,/g, '')
  const amount = new Decimal(value)
  if ((!signed && amount.lt(0)) || amount.abs().gt('10000000000000')) throw Error(`${label}超出允许范围`)
  return money ? amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : amount
}

const zero = new Decimal(0)
const money = (value, label, optional = false) => decimal(value, label, { money: true, optional })
function taxRate(value) {
  const raw = cellText(value).normalize('NFKC')
  if (!raw) return undefined
  if (raw === '免税') return 0
  let rate = decimal(raw.replace(/%$/, ''), '税率')
  if (raw.endsWith('%') || rate.gt(1)) rate = rate.div(100)
  if (rate.gt(1)) throw Error('税率必须在 0 至 100% 之间')
  return rate.toNumber()
}

function identifier(value, label) {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || Math.abs(value) >= 1e15)) {
    throw Error(`${label}在 Excel 中可能已丢失精度，请按文本格式重新导出原始标识`)
  }
  return cellText(value).normalize('NFKC')
}
export const invoiceImportKey = (code, no) => JSON.stringify([cellText(code).normalize('NFKC'), cellText(no).normalize('NFKC')])

function issue(row, description, message, status = 'error') {
  return { rowNumber: row.rowNumber, sourceRows: [row.rowNumber], description, status, message, amount: null, record: null }
}

function valid(row, description, amount, record, sourceRows = [row.rowNumber]) {
  return { rowNumber: row.rowNumber, sourceRows, description, amount, record, status: 'ready', message: '可导入' }
}

function invoiceRows(table, mapping, options) {
  const input = options.mode === 'input_invoice'
  const seen = new Set(options.existingInvoices.map(row => invoiceImportKey(row.invoiceCode, row.invoiceNo)))
  const detailed = mapping.itemName >= 0
  const rows = [], groups = new Map()
  const mapped = (row, key) => row.values[mapping[key]]

  for (const row of table.data) {
    try {
      const no = identifier(mapped(row, 'invoiceNo'), '发票号码')
      if (!no) throw Error('发票号码不能为空')
      const code = identifier(mapped(row, 'invoiceCode'), '发票代码')
      const key = invoiceImportKey(code, no)
      if (!groups.has(key)) groups.set(key, { no, code, entries: [] })
      groups.get(key).entries.push(row)
    } catch (error) {
      rows.push(issue(row, cellText(mapped(row, 'invoiceNo')), error.message))
    }
  }

  for (const [key, { no, code, entries }] of groups) {
    try {
      if (seen.has(key)) {
        rows.push(...entries.map(row => issue(row, no, '台账已存在同号发票，自动跳过', 'duplicate')))
        continue
      }
      const details = entries.map(row => {
        const get = id => mapped(row, id)
        const status = cellText(get('invoiceStatus'))
        if (status && !['正常', '正常发票', '已开具', '有效', '未作废'].includes(status)) throw Error(`发票状态「${status}」不是可直接导入的正常票状态`)
        const date = normalizeImportDate(get('invoiceDate'))
        if (date.slice(0, 7) !== options.periodLabel && !(input && options.allowPastInput && date < `${options.periodLabel}-01`)) {
          throw Error(`开票日期不属于当前账期 ${options.periodLabel}`)
        }
        const name = cellText(get('counterpartyName'))
        if (!input && !name) throw Error('购买方名称不能为空')
        const taxId = identifier(get('counterpartyTaxId'), input ? '销售方税号' : '购买方税号')
        const remarks = cellText(get('remarks'))
        const amount = money(get('amount'), '不含税金额')
        const tax = money(get('taxAmount'), '税额', true) ?? zero
        const rate = taxRate(get('taxRate'))
        if (amount.lte(0)) throw Error('不含税金额必须大于 0')
        const itemName = detailed ? cellText(get('itemName')) : remarks || (input ? '进项发票导入明细' : '销项开票导入明细')
        if (!itemName) throw Error('项目名称不能为空')
        const quantity = detailed ? decimal(get('quantity'), '数量', { optional: true }) : undefined
        if (quantity?.lte(0)) throw Error('数量必须大于 0')
        const line = {
          itemName, amount: amount.toNumber(), taxAmount: tax.toNumber(), taxRate: rate,
          specification: detailed ? cellText(get('specification')) || undefined : undefined,
          unit: detailed ? cellText(get('unit')) || undefined : undefined,
          quantity: quantity?.toNumber(),
          unitPrice: detailed ? decimal(get('unitPrice'), '单价', { optional: true })?.toNumber() : undefined,
          taxClassificationCode: detailed ? identifier(get('taxClassificationCode'), '税收分类编码') || undefined : undefined,
        }
        return {
          row, date, name, taxId, remarks, amount, tax, rate, line,
          total: money(get('totalAmount'), '价税合计', true),
          headerAmount: money(get('invoiceAmount'), '发票汇总金额', true),
          headerTax: money(get('invoiceTaxAmount'), '发票汇总税额', true),
          headerTotal: money(get('invoiceTotalAmount'), '发票价税合计', true),
        }
      })
      const [first, ...rest] = details
      if (rest.some(detail => detail.date !== first.date || detail.name !== first.name || detail.taxId !== first.taxId
        || (!detailed && (!detail.amount.eq(first.amount) || !detail.tax.eq(first.tax) || detail.rate !== first.rate
          || (detail.total?.toFixed(2) ?? '') !== (first.total?.toFixed(2) ?? ''))))) throw Error('同号发票的关键表头信息不一致')
      const included = detailed ? details : [first]
      const amount = included.reduce((sum, detail) => sum.plus(detail.amount), zero)
      const tax = included.reduce((sum, detail) => sum.plus(detail.tax), zero)
      const total = amount.plus(tax)
      if (amount.gt('10000000000000') || tax.gt('10000000000000')) throw Error('发票汇总金额或税额超出允许范围')
      const suppliedTotals = details.filter(detail => detail.total !== undefined)
      const totalsMatch = suppliedTotals.every(detail => detail.amount.plus(detail.tax).eq(detail.total))
        || (detailed && suppliedTotals.every(detail => total.eq(detail.total)))
      if (!totalsMatch || details.some(detail => (
        (detail.headerAmount && !amount.eq(detail.headerAmount))
        || (detail.headerTax && !tax.eq(detail.headerTax))
        || (detail.headerTotal && !total.eq(detail.headerTotal))
      ))) throw Error('价税合计或发票汇总金额、税额与明细不一致')
      const record = {
        invoiceType: input ? 'input' : 'output', invoiceNo: no, invoiceCode: code || undefined, invoiceDate: first.date,
        amount: amount.toNumber(), taxAmount: tax.toNumber(),
        taxRate: included.every(detail => detail.rate === first.rate) ? first.rate : undefined,
        ...(input ? { sellerName: first.name || undefined, sellerTaxId: first.taxId || undefined }
          : { buyerName: first.name, buyerTaxId: first.taxId || undefined }),
        remarks: included.find(detail => detail.remarks)?.remarks || undefined,
        lines: included.map(detail => detail.line),
      }
      rows.push(valid(first.row, no, total, record, included.map(detail => detail.row.rowNumber)))
      if (!detailed) rows.push(...rest.map(detail => issue(detail.row, no, '文件内同号发票重复，自动跳过', 'duplicate')))
    } catch (error) {
      rows.push(...entries.map(row => issue(row, no, error.message)))
    }
  }
  return rows
}

const incomes = new Set(['贷', '收', '收入', '转入', 'cr', 'credit'])
const expenses = new Set(['借', '支', '支出', '转出', 'dr', 'debit'])
function bankRows(table, mapping, options) {
  const existing = new Set(options.existingSerials.map(value => cellText(value).normalize('NFKC')))
  const seen = new Set()
  const split = mapping.incomeAmount >= 0 && mapping.expenseAmount >= 0
  return table.data.map(row => {
    const get = id => row.values[mapping[id]]
    let serial = cellText(get('serialNo'))
    try {
      if (mapping.serialNo >= 0) serial = identifier(get('serialNo'), '流水号')
      else if (options.generateSerials && /^[a-f\d]{64}$/i.test(options.checksum || '')) {
        serial = `IMP-${options.periodLabel.replace('-', '')}-${options.checksum.slice(0, 6).toUpperCase()}-${String(row.rowNumber).padStart(4, '0')}`
      }
      if (!serial) throw Error('流水号不能为空')
      if (existing.has(serial)) return issue(row, serial, '台账已存在同号流水，自动跳过', 'duplicate')
      const transactionDate = normalizeImportDate(get('transactionDate'))
      if (transactionDate.slice(0, 7) !== options.periodLabel) throw Error(`交易日期不属于当前账期 ${options.periodLabel}`)
      let income = zero, expense = zero
      if (split) {
        income = money(get('incomeAmount'), '收入金额', true) ?? zero
        expense = money(get('expenseAmount'), '支出金额', true) ?? zero
      } else {
        const amount = decimal(get('singleAmount'), '交易金额', { money: true, signed: true })
        if (mapping.direction >= 0) {
          const direction = cellText(get('direction')).normalize('NFKC').toLowerCase()
          if (incomes.has(direction)) {
            if (amount.lt(0)) throw Error('收入方向与负数金额冲突')
            income = amount
          } else if (expenses.has(direction)) expense = amount.abs()
          else throw Error('无法识别收支方向')
        } else if (amount.gt(0)) income = amount
        else expense = amount.abs()
      }
      if (income.gt(0) === expense.gt(0)) throw Error('收入和支出必须二选一并大于零')
      const balance = money(get('balance'), '账户余额', true)
      if (seen.has(serial)) return issue(row, serial, '文件内同号流水重复，自动跳过', 'duplicate')
      seen.add(serial)
      return valid(row, serial, income.plus(expense), {
        serialNo: serial, transactionDate, incomeAmount: income.toNumber(), expenseAmount: expense.toNumber(),
        balance: balance?.toNumber(), counterparty: cellText(get('counterparty')) || undefined, summary: cellText(get('summary')) || undefined,
      })
    } catch (error) {
      return issue(row, serial, error.message)
    }
  })
}

export function previewStructuredImport(table, mapping, options) {
  options = { existingInvoices: [], existingSerials: [], ...options }
  const fields = batchImportFields[options.mode]
  const missing = fields.filter(field => field.required && !(mapping[field.id] >= 0)).map(field => field.label)
  const bank = options.mode === 'bank_transaction'
  if (bank) {
    if (!(mapping.serialNo >= 0) && !options.generateSerials) missing.push('流水号（或勾选生成确定性流水号）')
    if (!(mapping.incomeAmount >= 0 && mapping.expenseAmount >= 0) && !(mapping.singleAmount >= 0)) missing.push('收入和支出两列，或交易金额')
  }
  const columns = Object.values(mapping).filter(index => index >= 0)
  if (new Set(columns).size !== columns.length) missing.push('同一源列只能映射到一个字段')
  const rows = (missing.length ? table.data.map(row => issue(row, '', '请先补齐列映射'))
    : bank ? bankRows(table, mapping, options) : invoiceRows(table, mapping, options))
    .sort((left, right) => left.rowNumber - right.rowNumber)
  const ready = rows.filter(row => row.status === 'ready')
  return {
    rows, ready, missing, rowCount: table.data.length,
    duplicateCount: rows.filter(row => row.status === 'duplicate').length,
    errorCount: rows.filter(row => row.status === 'error').length,
    totalAmount: ready.reduce((sum, row) => sum.plus(row.amount), zero).toFixed(2),
  }
}

export function batchImportTemplate(mode, periodLabel) {
  const date = `${periodLabel}-01`
  if (mode === 'bank_transaction') return [
    ['交易日期', '流水号', '收入金额', '支出金额', '对方户名', '摘要', '账户余额'],
    [date, '示例流水001', 1200, '', '示例客户', '货款', ''],
  ]
  return [
    ['发票号码', '发票代码', '开票日期', mode === 'input_invoice' ? '销售方名称' : '购买方名称', '不含税金额', '税额', '税率', '价税合计', '项目名称'],
    ['示例发票001', '', date, '示例企业', 100, 13, '13%', 113, '示例服务'],
  ]
}
