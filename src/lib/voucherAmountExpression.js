import jsep from 'jsep'
import Decimal from 'decimal.js'

const Money = Decimal.clone({ precision: 32, rounding: Decimal.ROUND_HALF_UP })

export function evaluateVoucherAmount(input) {
  const text = String(input ?? '').trim().replace(/[×÷＋−]/g, char => ({ '×': '*', '÷': '/', '＋': '+', '−': '-' })[char])
  if (!text) return ''
  if (text.length > 256 || !/^[\d.\s()+*/-]+$/.test(text)) throw new Error('请输入数字、四则运算符或括号')
  function calculate(node, depth = 0) {
    if (depth > 32) throw new Error('算式嵌套过深')
    if (node.type === 'Literal' && typeof node.value === 'number') return new Money(node.raw)
    if (node.type === 'UnaryExpression' && ['+', '-'].includes(node.operator)) {
      const value = calculate(node.argument, depth + 1)
      return node.operator === '-' ? value.negated() : value
    }
    if (node.type === 'BinaryExpression' && ['+', '-', '*', '/'].includes(node.operator)) {
      const left = calculate(node.left, depth + 1)
      const right = calculate(node.right, depth + 1)
      if (node.operator === '+') return left.plus(right)
      if (node.operator === '-') return left.minus(right)
      if (node.operator === '*') return left.times(right)
      if (right.isZero()) throw new Error('除数不能为零')
      return left.div(right)
    }
    throw new Error('仅支持四则运算和括号')
  }
  const value = calculate(jsep(text)).toDecimalPlaces(2)
  if (!value.isFinite() || value.abs().gte('100000000000')) throw new Error('金额超出可录入范围')
  return value.toFixed(2)
}

export function voucherEntryTotals(entries) {
  let debit = new Money(0)
  let credit = new Money(0)
  for (const entry of entries) {
    const amount = new Money(evaluateVoucherAmount(entry.amount) || 0)
    if (entry.direction === 'debit') debit = debit.plus(amount)
    else credit = credit.plus(amount)
  }
  return { debit: debit.toNumber(), credit: credit.toNumber(), difference: debit.minus(credit).abs().toNumber(), balanced: debit.eq(credit) }
}

export function balanceVoucherEntry(entries, index, direction) {
  const totals = voucherEntryTotals(entries.filter((_, row) => row !== index))
  const difference = new Money(totals.debit).minus(totals.credit)
  return { direction, amount: (direction === 'debit' ? difference.negated() : difference).toFixed(2) }
}

export function negateVoucherAmount(input) {
  const amount = evaluateVoucherAmount(input)
  return amount ? new Money(amount).negated().toFixed(2) : ''
}
