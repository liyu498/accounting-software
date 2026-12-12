import { validateAccountSubjects } from './companyAccountMapping.js'

export const reportFormulaKeys = { templates: 'accounting-preview-report-templates-v1', items: 'accounting-preview-report-formulas-v1' }
export const reportMeasures = [['', '报表默认口径'], ['opening', '期初余额'], ['debit', '本期借方发生额'], ['credit', '本期贷方发生额'], ['cdebit', '本年累计借方'], ['ccredit', '本年累计贷方'], ['closing_d', '期末借方余额'], ['closing_c', '期末贷方余额']]
const text = value => typeof value === 'string' && Boolean(value.trim())
const object = value => value && typeof value === 'object' && !Array.isArray(value)
export const formulaAccountSupported = code => typeof code === 'string' && /^[\p{L}\p{N}_.]+$/u.test(code)

// This describes the existing native plus/minus account-token contract, not an arithmetic engine.
export function reportFormulaTerms(formula) {
  if (!text(formula) || formula.length > 16384) throw new Error('公式不能为空或超出长度范围')
  const parts = formula.trim().split(/([+-])/)
  let index = 0, sign = 1
  if (!parts[0].trim()) { if (!['+', '-'].includes(parts[1])) throw new Error('公式格式无效'); sign = parts[1] === '-' ? -1 : 1; index = 2 }
  const terms = []
  for (; index < parts.length; index += 2) {
    const token = parts[index].trim(), split = token.split(':')
    const measure = split.length === 2 ? split[0].trim() : '', accountCode = split.at(-1).trim()
    if (split.length > 2 || !reportMeasures.some(([value]) => value === measure) || !formulaAccountSupported(accountCode)) throw new Error('公式仅支持真实科目及已支持取数类型的加减运算')
    terms.push({ sign, measure, accountCode })
    if (index + 1 < parts.length) sign = parts[index + 1] === '-' ? -1 : 1
  }
  return terms
}

export function validateReportTemplates(rows, scope) {
  if (!Array.isArray(rows) || new Set(rows.map(row => row?.id)).size !== rows.length) throw new Error('报表模板列表无效或标识重复')
  for (const row of rows) {
    if (!row || ![row.id, row.template_name, row.template_code, row.report_type].every(text) || !['balance_sheet', 'income_statement', 'cash_flow', 'equity_change'].includes(row.report_type) || ![0, 1].includes(row.is_system) || ![0, 1].includes(row.is_statutory) || row.accounting_system !== scope.accountingSystem || !(row.company_id === scope.companyId && row.is_system === 0 || row.company_id === null && row.is_system === 1)) throw new Error('报表模板不属于当前账套或会计准则')
    if (typeof row.reporting_frequency !== 'string' || row.form_code != null && typeof row.form_code !== 'string' || row.created_at != null && typeof row.created_at !== 'string') throw new Error('报表模板显示资料无效')
  }
  const owned = rows.filter(row => row.company_id === scope.companyId)
  if (new Set(owned.map(row => row.report_type)).size !== owned.length) throw new Error('同一报表存在多个账套生效模板')
  return rows
}

export function validateReportItems(rows, templates) {
  if (!Array.isArray(rows) || new Set(rows.map(row => row?.id)).size !== rows.length) throw new Error('报表项目列表无效或标识重复')
  const ids = new Map(rows.map(row => [row.id, row]))
  for (const row of rows) {
    if (!row || ![row.id, row.template_id, row.item_code, row.item_name].every(text) || !templates.some(template => template.id === row.template_id) || !Number.isSafeInteger(row.item_level) || row.item_level < 1 || row.item_level > 9 || !Number.isSafeInteger(row.sort_order) || ![0, 1].includes(row.is_total) || ![0, 1].includes(row.is_enabled) || ![-1, 1].includes(row.calculation_sign) || row.formula != null && typeof row.formula !== 'string' || row.line_number != null && typeof row.line_number !== 'string' || row.parent_id != null && !text(row.parent_id)) throw new Error('报表项目字段或模板归属无效')
    if (rows.some(other => other.id !== row.id && other.template_id === row.template_id && other.item_code === row.item_code)) throw new Error('报表项目编码重复')
    const seen = new Set([row.id]); let parent = row.parent_id
    while (parent) {
      const ancestor = ids.get(parent)
      if (!ancestor || ancestor.template_id !== row.template_id || seen.has(parent)) throw new Error('报表项目层级引用缺失、跨模板或存在循环')
      seen.add(parent); parent = ancestor.parent_id
    }
  }
  return rows
}

function readArray(storage, key) {
  if (!storage) throw new Error('浏览器报表存储不可用')
  let rows
  try { rows = JSON.parse(storage.getItem(key) || '[]') } catch { throw new Error('浏览器报表资料损坏，请先恢复原资料') }
  if (!Array.isArray(rows)) throw new Error('浏览器报表资料损坏：不是列表')
  return rows
}

export async function readReportFormulaData(scope, invoke, { preview = false, storage } = {}) {
  if (!text(scope.companyId) || !['enterprise', 'small_enterprise', 'non_profit', 'cooperative'].includes(scope.accountingSystem)) throw new Error('请选择配置了会计准则的账套')
  const templates = validateReportTemplates(preview ? readArray(storage, reportFormulaKeys.templates).filter(row => row?.company_id === scope.companyId || row?.company_id === null && row.accounting_system === scope.accountingSystem) : await invoke('get_report_templates', { companyId: scope.companyId }), scope)
  let items = []
  if (preview) {
    const all = readArray(storage, reportFormulaKeys.items)
    if (all.some(row => !row || !text(row.id) || !text(row.company_id) || !text(row.template_id)) || new Set(all.map(row => row.id)).size !== all.length) throw new Error('浏览器报表项目资料损坏或标识重复')
    items = all.filter(row => row.company_id === scope.companyId || row.company_id === '__system__' && templates.some(template => template.id === row.template_id && template.is_system === 1))
  } else for (const template of templates) {
    const rows = await invoke('get_report_items', { templateId: template.id, companyId: scope.companyId })
    if (!Array.isArray(rows) || rows.some(row => row?.template_id !== template.id)) throw new Error('返回项目不属于当前报表模板')
    items.push(...rows)
  }
  validateReportItems(items, templates)
  const accounts = validateAccountSubjects(await invoke('get_account_codes', { companyId: scope.companyId }), scope.companyId)
  return { templates, items, accounts }
}

export const reportItemDraft = row => ({ itemCode: row?.item_code || '', itemName: row?.item_name || '', lineNumber: row?.line_number || '', itemLevel: String(row?.item_level ?? 1), sortOrder: String(row?.sort_order ?? 10), parentId: row?.parent_id || '', isTotal: row?.is_total === 1, isEnabled: row?.is_enabled !== 0, calculationSign: row?.calculation_sign === -1 ? -1 : 1, formulaMode: row?.formula == null ? 'automatic' : 'formula', formula: row?.formula ?? '' })

export function assertReportItemCurrent(original, current) {
  if (!current || JSON.stringify(original) !== JSON.stringify(current)) throw new Error('报表项目定义已发生变化或已删除，请刷新后重新维护')
}

export function reportItemInput(draft, template, items, accounts, scope, original = null) {
  validateReportTemplates([template], scope)
  if (template.is_system === 1 || template.company_id !== scope.companyId) throw new Error('系统标准模板只读，请先复制为账套模板')
  if (!text(draft.itemName) || !text(draft.itemCode)) throw new Error('项目名称和编码不能为空')
  if (!/^\d+$/.test(draft.sortOrder) || Number(draft.sortOrder) > 9999) throw new Error('排序须为0至9999的整数')
  if (!/^[1-9]$/.test(draft.itemLevel) || ![-1, 1].includes(draft.calculationSign) || typeof draft.isTotal !== 'boolean' || typeof draft.isEnabled !== 'boolean' || !['automatic', 'formula'].includes(draft.formulaMode)) throw new Error('层级、状态、汇总标记或取数方式无效')
  if (original && (draft.itemCode !== original.item_code || Number(draft.itemLevel) !== original.item_level || draft.parentId !== (original.parent_id || ''))) throw new Error('已有项目编码和层级须保留原定义')
  if (items.some(row => row.template_id === template.id && row.id !== original?.id && row.item_code === draft.itemCode.trim())) throw new Error('当前模板已存在该项目编码')
  const parent = draft.parentId ? items.find(row => row.id === draft.parentId && row.template_id === template.id) : null
  if (draft.parentId && (!parent || parent.item_level + 1 !== Number(draft.itemLevel))) throw new Error('上级项目不存在或层级不一致')
  let formula = ''
  if (draft.formulaMode === 'formula') {
    formula = draft.formula.trim()
    const terms = reportFormulaTerms(formula)
    if (terms.some(term => !accounts.some(account => account.company_id === scope.companyId && account.code === term.accountCode && account.is_enabled === 1))) throw new Error('公式引用了不存在、停用或其他账套的科目')
  }
  return { ...(original ? { id: original.id, expected_item: original } : {}), item_code: draft.itemCode.trim(), item_name: draft.itemName.trim(), item_level: Number(draft.itemLevel), parent_id: draft.parentId || null, sort_order: Number(draft.sortOrder), is_total: draft.isTotal ? 1 : 0, is_enabled: draft.isEnabled ? 1 : 0, calculation_sign: draft.calculationSign, line_number: draft.lineNumber.trim(), formula }
}

export function saveReportFormulaPreview(storage, scope, template, record, original = null) {
  validateReportTemplates([template], scope)
  if (template.is_system === 1) throw new Error('系统标准模板只读')
  const rows = readArray(storage, reportFormulaKeys.items)
  if (rows.some(row => !object(row) || !text(row.id) || !text(row.company_id) || !text(row.template_id)) || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('浏览器报表项目资料损坏')
  const id = (record || original)?.id, index = rows.findIndex(row => row.id === id)
  if (!text(id) || (record || original)?.company_id !== scope.companyId || (record || original)?.template_id !== template.id) throw new Error('项目不属于当前账套模板')
  if (original) assertReportItemCurrent(original, rows[index])
  else if (index >= 0) throw new Error('项目标识已存在')
  if (record) {
    if ((record.is_enabled === 0 || record.is_total === 1) && ['cash_flow', 'equity_change'].includes(template.report_type)) {
      const rules = readArray(storage, 'accounting-preview-matching-rules-v1')
      if (rules.some(row => row?.company_id === scope.companyId && row.rule_scope === template.report_type && row.cash_flow_item_code === record.item_code)) throw new Error('项目仍被报表映射规则引用，不能停用或改为汇总项目')
    }
    if (rows.some(row => row.id !== id && row.template_id === template.id && row.item_code === record.item_code)) throw new Error('项目编码重复')
    if (index < 0) rows.push(record); else rows[index] = { ...rows[index], ...record }
  } else {
    if (rows.some(row => row.parent_id === id)) throw new Error('项目仍有下级项目，不能删除')
    const rules = readArray(storage, 'accounting-preview-matching-rules-v1')
    if (rules.some(row => row?.company_id === scope.companyId && row.rule_scope === template.report_type && row.cash_flow_item_code === original.item_code)) throw new Error('项目仍被报表映射规则引用')
    rows.splice(index, 1)
  }
  validateReportItems(rows.filter(row => row.template_id === template.id), [template])
  storage.setItem(reportFormulaKeys.items, JSON.stringify(rows))
  return record
}

export function cloneReportFormulaPreview(storage, scope, source, sourceItems) {
  validateReportTemplates([source], scope)
  if (source.is_system !== 1) throw new Error('只能复制当前准则的系统标准模板')
  const templates = readArray(storage, reportFormulaKeys.templates), items = readArray(storage, reportFormulaKeys.items)
  const current = templates.find(row => row.id === source.id)
  assertReportItemCurrent(source, current)
  const byId = (left, right) => left.id.localeCompare(right.id)
  if (JSON.stringify(items.filter(row => row.template_id === source.id).sort(byId)) !== JSON.stringify([...sourceItems].sort(byId))) throw new Error('源报表项目已发生变化，请重新复核')
  const existing = templates.find(row => row.company_id === scope.companyId && row.report_type === source.report_type)
  if (existing) return existing
  const id = crypto.randomUUID(), ids = new Map(sourceItems.map(row => [row.id, crypto.randomUUID()]))
  const template = { ...source, id, company_id: scope.companyId, template_code: 'CUSTOM_' + id, template_name: source.template_name + '（账套自定义）', form_code: null, is_system: 0, is_statutory: 0, created_at: new Date().toISOString() }
  const cloned = sourceItems.map(row => ({ ...row, id: ids.get(row.id), template_id: id, company_id: scope.companyId, parent_id: row.parent_id ? ids.get(row.parent_id) : null }))
  validateReportItems(cloned, [template])
  const oldTemplates = storage.getItem(reportFormulaKeys.templates), oldItems = storage.getItem(reportFormulaKeys.items)
  try { storage.setItem(reportFormulaKeys.templates, JSON.stringify([...templates, template])); storage.setItem(reportFormulaKeys.items, JSON.stringify([...items, ...cloned])) }
  catch (failure) {
    try { for (const [key, value] of [[reportFormulaKeys.templates, oldTemplates], [reportFormulaKeys.items, oldItems]]) if (storage.getItem(key) !== value) { if (value === null) storage.removeItem(key); else storage.setItem(key, value) } }
    catch (rollback) { throw new Error(String(failure) + '；恢复原资料失败：' + String(rollback)) }
    throw failure
  }
  return template
}

export async function readReportFormulaNotes(scope, template, invoke) {
  validateReportTemplates([template], scope)
  const rows = await invoke('get_report_formula_notes', { companyId: scope.companyId, templateId: template.id, limit: 50 })
  if (!Array.isArray(rows) || new Set(rows.map(row => row?.id)).size !== rows.length) throw new Error('报表变更记录无效或标识重复')
  return rows.map(row => {
    if (!row || row.company_id !== scope.companyId || row.template_id !== template.id || !text(row.id) || !['create', 'update', 'delete', 'clone'].includes(row.action) || typeof row.operator !== 'string' || typeof row.created_at !== 'string') throw new Error('变更记录不属于当前账套模板或字段无效')
    let before, after
    try { before = row.before_json ? JSON.parse(row.before_json) : null; after = row.after_json ? JSON.parse(row.after_json) : null } catch { throw new Error('报表变更原始定义损坏') }
    if (!before && !after) throw new Error('变更记录缺少原始定义')
    for (const item of [before, after].filter(Boolean)) {
      if (!object(item) || !text(item.id)) throw new Error('变更记录的原始对象无效')
      if (row.report_item_id && (item.id !== row.report_item_id || item.template_id !== template.id || !text(item.item_name))) throw new Error('变更记录与原项目不一致')
      if (!row.report_item_id && row.action === 'clone' && !(item.id === template.id && item.company_id === scope.companyId || item.company_id === null && item.is_system === 1 && item.accounting_system === scope.accountingSystem)) throw new Error('复制记录与原模板不一致')
    }
    return { ...row, before, after }
  })
}
