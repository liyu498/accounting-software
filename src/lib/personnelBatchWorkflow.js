import Decimal from 'decimal.js'
import { payrollFigures } from './personnelWorkflow.js'

const monthPattern = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/
const zero = new Decimal(0)
const round = value => value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
const strictMonth = label => {
  if (typeof label !== 'string' || !monthPattern.test(label)) throw new Error('月份必须为有效的 YYYY-MM')
  return label
}
const labelOf = (year, month) => String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0')
const centsOf = value => {
  if (!Number.isFinite(value) || value < 0 || value >= 1e11) throw new Error('人员资料金额无效')
  return round(new Decimal(value).times(100))
}
const yuan = value => value.div(100).toNumber()
const sum = values => values.reduce((total, value) => total.plus(value), zero)

export function previousMonthLabel(period) {
  const [year, month] = strictMonth(period).split('-').map(Number)
  if (year === 1 && month === 1) throw new Error('该期间没有可用的上一月份')
  return month === 1 ? labelOf(year - 1, 12) : labelOf(year, month - 1)
}

export function ytdPriorMonths(period) {
  const [year, month] = strictMonth(period).split('-').map(Number)
  return Array.from({ length: month - 1 }, (_, index) => labelOf(year, index + 1))
}

const isLocked = row => Boolean(row.voucherId) || row.status === '已生成凭证'
const firstStatus = (employee, period) => employee.employmentStatus !== '在职' ? '非在职，排除' :
  employee.entryDate && employee.entryDate.slice(0, 7) > period ? '尚未入职，排除' : null
function byEmployee(rows, companyId, period) {
  const map = new Map()
  for (const row of rows) {
    if (row.companyId !== companyId || row.period !== period) continue
    if (map.has(row.employeeId)) throw new Error('同一人员在同一月份有多条登记，请先核对')
    map.set(row.employeeId, row)
  }
  return map
}
const result = (employee, state, reason, values = {}) => ({ employee, state, reason, input: null, ...values })
const totals = (rows, ...fields) => Object.fromEntries(fields.map(field => [
  field, yuan(sum(rows.filter(row => row.input).map(row => centsOf(row.values[field])))),
]))
const authorized = (companyId, employees) => employees.filter(row => row.companyId === companyId)
const readOnly = employees => ({ locked: true, rows: employees.map(employee => result(employee, 'locked', '本期批次已关联凭证，只读')) })

function rateAmounts(defaults) {
  const numeric = (field, decimals, max) => {
    const value = String(defaults?.[field] ?? '').trim()
    if (!new RegExp('^\\d+(?:\\.\\d{1,' + decimals + '})?$').test(value)) throw new Error('请输入完整的基数和三项显式费率')
    const number = new Decimal(value)
    if (number.gt(max) || (field === 'contributionBase' && (number.isZero() || number.eq(max)))) throw new Error('缴费基数须大于零且在金额范围内，费率须为 0 至 100%')
    return number
  }
  const city = typeof defaults?.city === 'string' ? defaults.city.trim() : ''
  if (!city) throw new Error('请填写缴费城市')
  const base = numeric('contributionBase', 2, 1e11)
  const multiply = key => yuan(round(base.times(numeric(key, 6, 100))))
  return { city, contributionBase: base.toNumber(), companyAmount: multiply('companyRate'),
    personalAmount: multiply('personalRate'), fundAmount: multiply('fundRate') }
}

export function planSocialSecurityBatch({ companyId, period, employees, currentRecords, previousRecords, mode, defaults }) {
  strictMonth(period)
  const people = authorized(companyId, employees)
  const current = byEmployee(currentRecords, companyId, period)
  if ([...current.values()].some(isLocked)) return readOnly(people)
  if (!['copy_previous', 'rate_init'].includes(mode)) throw new Error('请选择有效社保生成方式')
  const prior = mode === 'copy_previous' ? byEmployee(previousRecords, companyId, previousMonthLabel(period)) : new Map()
  const rates = mode === 'rate_init' ? rateAmounts(defaults) : null
  const rows = people.map(employee => {
    const exclusion = firstStatus(employee, period)
    if (exclusion) return result(employee, 'excluded', exclusion)
    if (current.has(employee.id)) return result(employee, 'existing', '已存在，跳过')
    const previous = prior.get(employee.id)
    if (mode === 'copy_previous' && !previous) return result(employee, 'missing', '上期无记录，跳过（可切换按费率初始化或单笔新增）')
    const values = rates || {
      city: previous.city ?? undefined, contributionBase: previous.contributionBase, companyAmount: previous.companyAmount,
      personalAmount: previous.personalAmount, fundAmount: previous.fundAmount,
    }
    return result(employee, 'create', mode === 'copy_previous' ? '沿用上期缴费' : '按显式费率初始化', {
      values, input: { companyId, employeeId: employee.id, period, ...values },
    })
  })
  return { locked: false, rows, totals: totals(rows, 'companyAmount', 'personalAmount', 'fundAmount') }
}

const brackets = [
  [3600000, 0.03, 0], [14400000, 0.10, 252000], [30000000, 0.20, 1692000], [42000000, 0.25, 3192000],
  [66000000, 0.30, 5292000], [96000000, 0.35, 8592000], [Infinity, 0.45, 18192000],
]
const integerCents = value => {
  if (!(typeof value === 'number' || Decimal.isDecimal(value))) throw new Error('累计金额必须为非负整数分')
  const number = new Decimal(value)
  if (!number.isInteger() || number.lt(0) || number.gt(Number.MAX_SAFE_INTEGER)) throw new Error('累计金额必须为非负整数分且在支持范围内')
  return number
}

export function calculateCumulativeWithholdingIit({ ytdGrossCents, ytdSocialPersonalCents, ytdSpecialDeductionCents, ytdPaidTaxCents, taxableMonths }) {
  if (!Number.isInteger(taxableMonths) || taxableMonths < 1 || taxableMonths > 12) throw new Error('计税月数必须为 1 至 12 的整数')
  const [gross, social, special, paid] = [ytdGrossCents, ytdSocialPersonalCents, ytdSpecialDeductionCents, ytdPaidTaxCents].map(integerCents)
  const standard = new Decimal(500000).times(taxableMonths)
  const taxable = Decimal.max(zero, gross.minus(standard).minus(social).minus(special))
  const [, rate, quickDeductionCents] = brackets.find(([upper]) => taxable.lte(upper))
  const cumulative = Decimal.max(zero, round(taxable.times(rate)).minus(quickDeductionCents))
  return {
    taxableMonths, ytdGrossCents: gross.toNumber(), basicDeductionCents: standard.toNumber(), ytdSocialPersonalCents: social.toNumber(),
    ytdSpecialDeductionCents: special.toNumber(), taxableIncomeCents: taxable.toNumber(), rate, quickDeductionCents,
    cumulativeTaxCents: cumulative.toNumber(), ytdPaidTaxCents: paid.toNumber(),
    currentTaxCents: Decimal.max(zero, cumulative.minus(paid)).toNumber(),
  }
}

export function planPayrollBatch({ companyId, period, employees, currentRecords, previousRecords, ytdPriorRecords,
  currentSocialRecords, ytdSpecialDeductionsByPeriod, options }) {
  const months = ytdPriorMonths(period)
  const people = authorized(companyId, employees)
  const current = byEmployee(currentRecords, companyId, period)
  if ([...current.values()].some(isLocked)) return readOnly(people)
  const { mode, includePreviousBonus = false, syncSocialPersonal = false, estimateCumulativeIit = false } = options
  if (!['copy_previous', 'sync_existing'].includes(mode)) throw new Error('请选择有效薪酬处理方式')
  const prior = mode === 'copy_previous' ? byEmployee(previousRecords, companyId, previousMonthLabel(period)) : new Map()
  const social = syncSocialPersonal ? byEmployee(currentSocialRecords, companyId, period) : new Map()
  const history = estimateCumulativeIit ? months.map(month => byEmployee(ytdPriorRecords, companyId, month)) : []
  const deductions = estimateCumulativeIit ? [...months, period].map(month => {
    const map = new Map(), seen = new Set()
    for (const row of ytdSpecialDeductionsByPeriod[month] ?? []) {
      if (row.companyId !== companyId || row.startMonth > month || (row.endMonth && row.endMonth < month)) continue
      if (seen.has(row.id)) throw new Error('同月专项附加扣除记录重复，请先核对')
      seen.add(row.id)
      map.set(row.employeeId, (map.get(row.employeeId) || zero).plus(centsOf(row.monthlyAmount)))
    }
    return map
  }) : []
  const rows = people.map(employee => {
    const existing = current.get(employee.id)
    const copying = mode === 'copy_previous'
    if (copying) {
      const exclusion = firstStatus(employee, period)
      if (exclusion) return result(employee, 'excluded', exclusion)
      if (existing) return result(employee, 'existing', '已存在，跳过')
      if (!prior.has(employee.id)) return result(employee, 'missing', '上期无记录，跳过')
    } else if (!existing) return result(employee, 'missing', '本期未登记薪酬，跳过')
    else if (!syncSocialPersonal && !estimateCumulativeIit) return result(employee, 'unchanged', '请选择需要联动的项目')
    const source = copying ? prior.get(employee.id) : existing
    const actualSocial = social.get(employee.id)
    const values = {
      baseSalary: source.baseSalary, bonus: copying && !includePreviousBonus ? 0 : source.bonus,
      socialPersonal: syncSocialPersonal && actualSocial ? actualSocial.personalAmount : existing?.socialPersonal ?? 0,
      taxAmount: existing?.taxAmount ?? 0,
    }
    const socialNote = syncSocialPersonal ? actualSocial ? '已同步当期个人社保' : '当期无社保记录，保留原值' : ''
    let iit
    if (estimateCumulativeIit) {
      const previous = history.map(map => map.get(employee.id)).filter(Boolean)
      iit = calculateCumulativeWithholdingIit({
        ytdGrossCents: sum([...previous, values].flatMap(row => [centsOf(row.baseSalary), centsOf(row.bonus)])),
        ytdSocialPersonalCents: sum([...previous, values].map(row => centsOf(row.socialPersonal))),
        ytdSpecialDeductionCents: sum(deductions.map(map => map.get(employee.id) || zero)),
        ytdPaidTaxCents: sum(previous.map(row => centsOf(row.taxAmount))), taxableMonths: previous.length + 1,
      })
      values.taxAmount = iit.currentTaxCents / 100
    }
    if (values.taxAmount >= 1e11) return result(employee, 'blocked', '测算个税超出金额范围，禁止写入', { values, iit })
    const figure = payrollFigures(values)
    if (figure.net < 0 || figure.gross >= 1e11) return result(employee, 'blocked',
      figure.net < 0 ? '扣款超过应发金额，禁止写入' : '应发金额超出范围，禁止写入', { values: { ...values, gross: figure.gross }, iit })
    const amounts = { ...values, gross: figure.gross, netSalary: figure.net }
    if (!copying && values.socialPersonal === existing.socialPersonal && values.taxAmount === existing.taxAmount) {
      return result(employee, 'unchanged', ['金额未变化，跳过', socialNote].filter(Boolean).join(' · '), { values: amounts, iit })
    }
    return result(employee, copying ? 'create' : 'update', [copying ? '沿用上期薪酬' : '联动更新', socialNote].filter(Boolean).join(' · '), {
      values: amounts, iit, input: { ...(existing ? { id: existing.id } : {}), companyId, employeeId: employee.id, period, ...values },
    })
  })
  return { locked: false, rows, totals: totals(rows, 'gross', 'socialPersonal', 'taxAmount', 'netSalary') }
}
