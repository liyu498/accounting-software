import { validateEndPeriod } from './periodEndWorkflow.js'

export function validatePeriodCollection(rows, companyId) {
  if (!Array.isArray(rows) || new Set(rows.map(row => row?.id)).size !== rows.length) throw new Error('会计期间列表无效或标识重复')
  const labels = rows.map(row => validateEndPeriod(row, companyId))
  if (new Set(labels).size !== labels.length) throw new Error('会计年月重复')
  return [...rows].sort((a, b) => b.start_date.localeCompare(a.start_date))
}

export function choosePeriodId(rows, companyId, selectedId) {
  const periods = validatePeriodCollection(rows, companyId)
  return periods.find(row => row.id === selectedId)?.id || periods.find(row => row.status === 'open')?.id || periods[0]?.id || null
}

export function validatePeriodCreation({ year, month }, rows, companyId) {
  validatePeriodCollection(rows, companyId)
  if (!companyId || !Number.isInteger(year) || year < 1 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12) throw new Error('会计期间的年份或月份无效')
  if (rows.some(row => row.period_year === year && row.period_month === month)) throw new Error('会计期间已存在，请勿重复创建')
  return { company_id: companyId, period_year: year, period_month: month }
}

export function canReopenPeriod(period, rows) {
  return period?.status === 'closed' && !rows.some(row => row.company_id === period.company_id && row.status === 'closed' && row.start_date > period.start_date)
}
