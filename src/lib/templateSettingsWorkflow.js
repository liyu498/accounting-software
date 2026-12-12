import Decimal from 'decimal.js'
import { validateForeignCurrencyEntry } from './foreignCurrencyAmount.js'
import { selectableAccountSubjects, validateAccountSubjects } from './companyAccountMapping.js'

export const templateSettingsStorageKeys = {
  digests: 'accounting-preview-common-digests-v1',
  types: 'accounting-preview-voucher-template-types-v1',
  templates: 'accounting-preview-voucher-templates-v1',
}
const text = value => typeof value === 'string' && Boolean(value.trim())
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const clone = value => JSON.parse(JSON.stringify(value))
function entryShape(row) {
  return object(row) && text(row.account_code) && text(row.account_name) && ['debit', 'credit'].includes(row.direction) && typeof row.summary === 'string'
    && ['amount', 'quantity', 'unit_price', 'exchange_rate', 'original_amount'].every(key => row[key] == null || typeof row[key] === 'number' && Number.isFinite(row[key]))
    && ['doc_number', 'unit', 'currency_id', 'auxiliary_type', 'auxiliary_id'].every(key => row[key] == null || typeof row[key] === 'string')
    && (row.auxiliary_items == null || Array.isArray(row.auxiliary_items) && row.auxiliary_items.every(pair => object(pair) && text(pair.auxiliary_category_id) && text(pair.auxiliary_item_id)))
}

export function readTemplateRecord(value, companyId) {
  const header = value?.template
  if (!header || header.company_id !== companyId || ![header.id, header.type_id, header.name].every(text)) throw new Error('凭证模板无效或不属于当前账套')
  let entries
  try { entries = JSON.parse(header.entries_json) } catch { throw new Error(`模板“${header.name}”分录内容损坏` ) }
  if (!Array.isArray(entries) || !entries.length || !entries.every(entryShape)) throw new Error(`模板“${header.name}”分录内容无效`)
  // entries_json is the complete stored document; the native DTO may omit future fields.
  return { ...value, template: { ...header }, entries: clone(entries) }
}

export function templateAmountSummary(entries) {
  let debit = new Decimal(0), credit = new Decimal(0), pending = 0
  for (const row of entries) {
    if (row.amount == null || row.amount === '') { pending += 1; continue }
    if (!Number.isFinite(row.amount)) throw new Error('分录金额无效')
    if (row.direction === 'debit') debit = debit.plus(row.amount)
    else credit = credit.plus(row.amount)
  }
  return { debit: debit.toNumber(), credit: credit.toNumber(), pending, balanced: pending ? null : debit.eq(credit) }
}

export function templateSettingsInput(draft, companyId, types, refs) {
  if (!text(companyId) || !text(draft.name)) throw new Error('请填写模板名称并选择账套')
  if (!types.some(row => row.id === draft.typeId && row.company_id === companyId)) throw new Error('请选择当前账套的模板分类')
  validateAccountSubjects(refs.accounts, companyId)
  const accounts = selectableAccountSubjects(refs.accounts, companyId)
  const entries = draft.entries
  if (!Array.isArray(entries) || entries.length < 2) throw new Error('凭证模板至少需要两条分录')
  entries.forEach((row, index) => {
    const prefix = `第${index + 1}行：`
    if (!object(row)) throw new Error(prefix + '分录格式无效')
    if (row.original_amount != null) validateForeignCurrencyEntry(row)
    if (!accounts.some(account => account.code === row.account_code) || !text(row.account_name)) throw new Error(prefix + '请选择当前账套启用的末级科目')
    if (!['debit', 'credit'].includes(row.direction) || typeof row.summary !== 'string') throw new Error(prefix + '方向或摘要无效')
    if (row.amount != null) {
      if (typeof row.amount !== 'number' || !Number.isFinite(row.amount)) throw new Error(prefix + '固定金额无效')
      const amount = new Decimal(row.amount)
      if (amount.isZero() || amount.decimalPlaces() > 2 || amount.abs().gte('100000000000')) throw new Error(prefix + '固定金额须为非零两位小数，可使用红字负数')
    }
    for (const key of ['quantity', 'unit_price', 'exchange_rate']) if (row[key] != null && (typeof row[key] !== 'number' || !Number.isFinite(row[key]) || key === 'unit_price' && row[key] < 0 || key === 'exchange_rate' && row[key] <= 0)) throw new Error(prefix + '数量、单价或汇率无效')
    if (!entryShape(row)) throw new Error(prefix + '分录扩展信息格式无效')
    if (row.currency_id && !refs.currencies.some(currency => currency.id === row.currency_id && currency.company_id === companyId)) throw new Error(prefix + '币种不属于当前账套')
    const pairs = row.auxiliary_items ?? []
    if (!Array.isArray(pairs)) throw new Error(prefix + '辅助项目格式无效')
    if (row.auxiliary_id && !row.auxiliary_type) throw new Error(prefix + '辅助项目缺少类别')
    const combined = pairs.map(pair => ({ ...pair }))
    if (row.auxiliary_type && !combined.some(pair => pair.auxiliary_category_id === row.auxiliary_type)) combined.push({ auxiliary_category_id: row.auxiliary_type, auxiliary_item_id: row.auxiliary_id || null })
    if (new Set(pairs.map(pair => pair.auxiliary_category_id)).size !== pairs.length) throw new Error(prefix + '辅助类别重复')
    if (pairs.length && row.auxiliary_id && !pairs.some(pair => pair.auxiliary_category_id === row.auxiliary_type && pair.auxiliary_item_id === row.auxiliary_id)) throw new Error(prefix + '辅助兼容字段与多维辅助项目不一致')
    for (const pair of combined) {
      if (!refs.categories.some(category => category.id === pair.auxiliary_category_id && category.company_id === companyId) || !refs.links.some(link => link.company_id === companyId && link.account_code === row.account_code && link.auxiliary_category_id === pair.auxiliary_category_id)) throw new Error(prefix + '辅助类别未关联当前科目')
      if (pair.auxiliary_item_id && !refs.items.some(item => item.id === pair.auxiliary_item_id && item.company_id === companyId && item.category_id === pair.auxiliary_category_id && item.is_enabled === 1)) throw new Error(prefix + '辅助项目已停用或不属于当前类别')
    }
  })
  const totals = templateAmountSummary(entries)
  if (totals.balanced === false) throw new Error('固定金额借贷不平衡，请核对或设置待填金额')
  return { company_id: companyId, type_id: draft.typeId, name: draft.name.trim(), entries_json: JSON.stringify(entries) }
}

function validateCollection(rows, kind) {
  if (!Array.isArray(rows)) throw new Error('浏览器模板资料损坏：不是列表')
  const headers = rows.map(row => kind === 'templates' ? row?.template : row)
  if (headers.some(row => !object(row) || !text(row.id) || !text(row.company_id) || !text(kind === 'digests' ? row.content : row.name)) || new Set(headers.map(row => row.id)).size !== headers.length) throw new Error('浏览器模板资料损坏或标识重复')
  if (kind === 'templates') rows.forEach(row => readTemplateRecord(row, row.template.company_id))
  if (kind === 'types' && rows.some(row => !Number.isSafeInteger(row.sort_order))) throw new Error('浏览器模板分类排序损坏')
  return rows
}

export function readTemplatePreview(storage, kind, companyId = null) {
  if (!storage) throw new Error('浏览器模板存储不可用')
  let rows
  try { rows = JSON.parse(storage.getItem(templateSettingsStorageKeys[kind]) || '[]') } catch { throw new Error('浏览器模板资料损坏，请先恢复原始资料') }
  validateCollection(rows, kind)
  return companyId ? rows.filter(row => (kind === 'templates' ? row.template : row).company_id === companyId).map(row => kind === 'templates' ? readTemplateRecord(row, companyId) : row) : rows
}

export function assertTemplateCurrent(original, current, kind) {
  const snapshot = value => {
    if (kind !== 'templates' || !value) return value
    const { entries, ...document } = value
    return document
  }
  if (!current || JSON.stringify(snapshot(original)) !== JSON.stringify(snapshot(current))) throw new Error('原配置已发生变化或已删除，请刷新后重新维护')
}

export function saveTemplatePreview(storage, kind, companyId, record, original = null) {
  const rows = readTemplatePreview(storage, kind)
  const header = value => kind === 'templates' ? value?.template : value
  const id = header(original || record)?.id
  if (header(record || original)?.company_id !== companyId) throw new Error('保存对象不属于当前账套')
  const index = rows.findIndex(row => header(row).id === id)
  if (original) assertTemplateCurrent(original, rows[index], kind)
  else if (index !== -1) throw new Error('配置标识已存在')
  if (record) {
    const name = kind === 'digests' ? 'content' : 'name'
    if (rows.some(row => header(row).company_id === companyId && header(row).id !== id && header(row)[name].trim() === header(record)[name].trim())) throw new Error('当前账套已存在相同名称或摘要')
    if (index === -1) rows.push(record)
    else rows[index] = { ...rows[index], ...record }
  } else {
    if (kind === 'templates') {
      let rules
      try { rules = JSON.parse(storage.getItem('accounting-preview-matching-rules-v1') || '[]') } catch { throw new Error('匹配规则资料损坏，不能确认模板引用') }
      if (!Array.isArray(rules)) throw new Error('匹配规则资料损坏')
      if (rules.some(row => row?.voucher_template_id === id)) throw new Error('模板仍被匹配规则引用，请先解除关联')
    }
    rows.splice(index, 1)
  }
  validateCollection(rows, kind)
  storage.setItem(templateSettingsStorageKeys[kind], JSON.stringify(rows))
  return record
}

export async function readTemplateSettings(companyId, mode, invoke, { preview = false, storage } = {}) {
  if (!text(companyId)) throw new Error('请先选择账套')
  if (mode === 'digests') {
    const digests = preview ? readTemplatePreview(storage, 'digests', companyId) : await invoke('get_common_digests', { companyId })
    validateCollection(digests, 'digests')
    if (digests.some(row => row.company_id !== companyId)) throw new Error('摘要不属于当前账套')
    return { digests, types: [], templates: [] }
  }
  const types = preview ? readTemplatePreview(storage, 'types', companyId) : await invoke('get_voucher_template_types', { companyId })
  validateCollection(types, 'types')
  if (types.some(row => row.company_id !== companyId)) throw new Error('分类不属于当前账套')
  let templates = []
  if (preview) templates = readTemplatePreview(storage, 'templates', companyId)
  else for (const type of types) {
    const rows = await invoke('get_voucher_templates', { companyId, typeId: type.id })
    if (!Array.isArray(rows) || rows.some(row => row?.template?.type_id !== type.id)) throw new Error('模板与分类不一致')
    templates.push(...rows.map(row => readTemplateRecord(row, companyId)))
  }
  validateCollection(templates, 'templates')
  if (templates.some(row => !types.some(type => type.id === row.template.type_id))) throw new Error('模板引用了不存在的分类')
  return { digests: [], types, templates }
}

export async function readTemplateReferences(companyId, entries, call) {
  const accounts = validateAccountSubjects(await call('get_account_codes', { companyId }), companyId)
  const categories = await call('get_auxiliary_categories', { companyId }), items = await call('get_all_auxiliary_items', { companyId }), currencies = await call('get_currencies', { companyId })
  const links = []
  for (const accountCode of [...new Set(entries.map(row => row.account_code).filter(Boolean))]) {
    const rows = await call('get_account_auxiliary_links', { companyId, accountCode })
    if (!Array.isArray(rows) || rows.some(row => row?.company_id !== companyId || row.account_code !== accountCode)) throw new Error('辅助关联不属于当前账套或科目')
    links.push(...rows)
  }
  for (const rows of [categories, items, currencies]) if (!Array.isArray(rows) || rows.some(row => row?.company_id !== companyId || !text(row.id)) || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('辅助或币种资料无效或不属于当前账套')
  if (categories.some(row => !text(row.name) || !text(row.code)) || items.some(row => !text(row.name) || !text(row.code) || !text(row.category_id) || ![0, 1].includes(row.is_enabled)) || currencies.some(row => !text(row.name) || !text(row.code) || !Number.isFinite(row.exchange_rate) || row.exchange_rate <= 0)) throw new Error('辅助或币种字段无效')
  return { accounts, categories, items, currencies, links }
}
