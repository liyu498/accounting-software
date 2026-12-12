import Decimal from 'decimal.js'

export const currencyPreviewStorageKey = 'accounting-preview-currencies-v1'
export function validateCurrencyCollection(rows, companyId = null) {
  if (!Array.isArray(rows)) throw new Error('币种资料不是列表')
  const ids = new Set(), codes = new Set(), bases = new Set()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !['id', 'company_id', 'code', 'name'].every(key => typeof row[key] === 'string' && row[key].trim()) || ![0, 1].includes(row.is_base) || typeof row.exchange_rate !== 'number' || !Number.isFinite(row.exchange_rate) || row.exchange_rate <= 0 || row.exchange_rate > 100000000 || new Decimal(row.exchange_rate).decimalPlaces() > 8) throw new Error('币种资料或汇率无效')
    if (companyId && row.company_id !== companyId) throw new Error('币种不属于当前账套')
    const code = row.company_id + ':' + row.code.trim().toUpperCase()
    if (ids.has(row.id) || codes.has(code)) throw new Error('币种标识或编码重复')
    if (row.is_base === 1 && (row.exchange_rate !== 1 || bases.has(row.company_id))) throw new Error('本位币定义或汇率无效')
    ids.add(row.id); codes.add(code)
    if (row.is_base === 1) bases.add(row.company_id)
  }
  return rows
}

export function readPreviewCurrencies(storage, companyId) {
  let rows
  try { rows = JSON.parse(storage.getItem(currencyPreviewStorageKey) || '[]') }
  catch { throw new Error('币种资料无法读取或已损坏，请先恢复原始资料') }
  return validateCurrencyCollection(rows).filter(row => row.company_id === companyId)
}
