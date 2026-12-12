import DecimalLibrary from 'decimal.js'

const Decimal = DecimalLibrary.clone({ precision: 48 })

const missing = value => value == null || value === ''
function decimal(value, label, places, limit) {
  if (missing(value) || !['number', 'string'].includes(typeof value)) throw new Error(`${label}不能为空`)
  let result
  try { result = new Decimal(value) } catch { throw new Error(`${label}无效`) }
  if (!result.isFinite() || result.decimalPlaces() > places || result.abs().gt(limit)) throw new Error(`${label}精度或范围无效`)
  return result
}

export function foreignToBaseAmount(originalAmount, exchangeRate) {
  const original = decimal(originalAmount, '原币金额', 6, '999999999.999999')
  const rate = decimal(exchangeRate, '汇率', 8, '1000000')
  if (original.isZero() || !rate.gt(0)) throw new Error('原币金额不能为零，汇率必须大于零')
  const base = original.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
  if (base.isZero() || base.abs().gt('999999999999.99')) throw new Error('折算本币金额为零或超出范围')
  return base.toFixed(2)
}

export function validateForeignCurrencyEntry(entry) {
  const currency = typeof entry.currency_id === 'string' ? entry.currency_id.trim() : ''
  if (!currency) {
    if (!missing(entry.original_amount) || !missing(entry.exchange_rate)) throw new Error('原币金额和汇率必须关联外币币种')
    return
  }
  const expected = foreignToBaseAmount(entry.original_amount, entry.exchange_rate)
  const actual = decimal(entry.amount, '本币金额', 2, '999999999999.99')
  if (!actual.eq(expected)) throw new Error(`本币金额与原币金额按汇率折算不一致，应为 ${expected}`)
}

export function updateForeignCurrencyDraft(entry, patch) {
  const next = { ...entry, ...patch }
  if (!next.currencyId) return { ...next, originalAmount: '', exchangeRate: '' }
  if (!missing(next.originalAmount) && !missing(next.exchangeRate)) {
    try { return { ...next, amount: foreignToBaseAmount(next.originalAmount, next.exchangeRate) } } catch { /* Incomplete typing remains visible and is validated on save. */ }
  }
  return next
}

export function foreignCurrencyDescription(entry) {
  if (!entry.currency_id) return ''
  const number = value => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 8 }).format(value)
  return `币种 ${entry.currency_code || entry.currency_id} · 原币 ${entry.original_amount == null ? '待补录' : number(entry.original_amount)} · 汇率 ${entry.exchange_rate == null ? '待补录' : number(entry.exchange_rate)}`
}
