import Decimal from 'decimal.js'

const key = 'accounting-preview-bank-reconciliations-v1'
const field = value => typeof value === 'string' ? value.trim() : ''

export function readBrowserReconciliations(storage) {
  const rows = JSON.parse(storage.getItem(key) ?? '[]')
  if (!Array.isArray(rows)) throw new Error('浏览器银行对账登记无效')
  return rows
}

function money(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1e11) {
    throw new Error('对账金额必须有限、非负且小于一千亿元')
  }
  const scaled = new Decimal(value).times(100)
  const rounded = scaled.round()
  if (scaled.minus(rounded).abs().gt(Number.EPSILON * Math.max(scaled.toNumber(), 1) * 2)) {
    throw new Error('对账金额最多保留两位小数')
  }
  return rounded
}

export function writeBrowserReconciliation(storage, input, { update, sources, assertOpen, now, id }) {
  const rows = readBrowserReconciliations(storage)
  const company = field(input.company_id)
  const previous = update && rows.find(row => row.id === input.id && row.company_id === company)
  if (update && !previous) throw new Error('未找到当前账套的银行对账记录')
  const period = previous?.period || field(input.period)
  const reconciliation_no = field(input.reconciliation_no)
  const reconciliation_date = field(input.reconciliation_date)
  const account_name = field(input.account_name)
  const transaction_no = field(input.transaction_no)
  if (!reconciliation_no || !account_name || !transaction_no) throw new Error('对账编号、账户和流水号不能为空')
  const date = new Date(reconciliation_date + 'T00:00:00Z')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reconciliation_date) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== reconciliation_date || reconciliation_date.slice(0, 7) !== period) {
    throw new Error('对账日期须为当前账期的有效日期')
  }
  assertOpen(company, period)
  const bank = money(input.bank_amount)
  const book = money(input.book_amount)
  const difference = bank.minus(book)
  const status = field(input.status) || '待处理'
  const match_status = field(input.match_status) || '待人工对账'
  if (!['待处理', '已完成', '异常'].includes(status) ||
      !['待人工对账', '已匹配', '未达账项', '金额不符'].includes(match_status)) throw new Error('对账状态或匹配结论无效')
  if (status === '已完成' && (!difference.isZero() || match_status !== '已匹配')) throw new Error('有差异或尚未匹配的记录不能设为已完成')
  const bank_transaction_id = field(input.bank_transaction_id) || null
  if (bank_transaction_id) {
    const source = sources.find(row => row.id === bank_transaction_id && row.company_id === company && row.period === period)
    if (!source) throw new Error('来源流水不存在或不属于当前账套和账期')
    const income = money(source.income_amount), expense = money(source.expense_amount)
    if (income.isZero() === expense.isZero()) throw new Error('来源流水收支方向无效')
    if (source.account_name !== account_name || source.serial_no !== transaction_no || !income.plus(expense).eq(bank)) {
      throw new Error('来源流水的账户、流水号或金额已变化，请重新选择并核对')
    }
  }
  if (rows.some(row => row.id !== previous?.id && row.company_id === company && row.reconciliation_no === reconciliation_no)) throw new Error('该对账编号已在当前账套登记')
  const row = {
    id: previous?.id || id, company_id: company, period, reconciliation_no, reconciliation_date, account_name, transaction_no, bank_transaction_id,
    bank_amount: bank.div(100).toNumber(), book_amount: book.div(100).toNumber(), difference_amount: difference.div(100).toNumber(),
    status, match_status, summary: field(input.summary) || null, voucher_no: field(input.voucher_no) || null,
    owner: field(input.owner) || null, note: field(input.note) || null, created_at: previous?.created_at || now, updated_at: now,
  }
  storage.setItem(key, JSON.stringify([row, ...rows.filter(item => item.id !== row.id)]))
  return row
}
