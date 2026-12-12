import { selectableAccountSubjects, validateAccountSubjects } from './companyAccountMapping.js'

export const matchingPreviewStorageKey = 'accounting-preview-matching-rules-v1'
const scopes = ['invoice', 'bill', 'cash_flow', 'equity_change', 'ai_training']
const text = value => typeof value === 'string' && value.trim().length > 0
const optionalText = value => value == null || typeof value === 'string'
export const isReportMapping = scope => ['cash_flow', 'equity_change'].includes(scope)

function validateRows(rows) {
  if (!Array.isArray(rows)) throw new Error('匹配规则不是有效列表')
  const ids = new Set(), names = new Set()
  for (const row of rows) {
    if (!row || ![row.id, row.company_id, row.name, row.condition_text, row.action_text].every(text) || !scopes.includes(row.rule_scope)) throw new Error('匹配规则字段无效')
    if (!Number.isSafeInteger(row.priority) || row.priority < 0 || row.priority > 9999 || ![0, 1].includes(row.is_enabled) || !Number.isSafeInteger(row.hit_count) || row.hit_count < 0) throw new Error('匹配规则顺序、状态或命中数无效')
    if (!['target_account_code', 'voucher_template_id', 'source_account_code', 'cash_direction', 'cash_flow_item_code', 'summary_keyword', 'created_at', 'updated_at'].every(key => optionalText(row[key]))) throw new Error('匹配规则关联资料无效')
    const name = JSON.stringify([row.company_id, row.rule_scope, row.name.trim()])
    if (ids.has(row.id) || names.has(name)) throw new Error('匹配规则标识或名称重复')
    ids.add(row.id); names.add(name)
  }
  return rows
}

export function validateMatchingRules(rows, scope) {
  validateRows(rows)
  if (!scope.companyId || !scopes.includes(scope.ruleScope) || rows.some(row => row.company_id !== scope.companyId || row.rule_scope !== scope.ruleScope)) throw new Error('匹配规则归属与当前账套或类型不一致')
  return [...rows].sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id))
}

function readArray(storage, key) {
  if (!storage) throw new Error('浏览器规则存储不可用')
  let rows
  try { rows = JSON.parse(storage.getItem(key) || '[]') } catch { throw new Error('浏览器规则存储损坏，请先恢复资料') }
  if (!Array.isArray(rows)) throw new Error('浏览器规则存储格式无效')
  return rows
}
export function readMatchingPreview(storage) {
  return validateRows(readArray(storage, matchingPreviewStorageKey))
}
export function saveMatchingPreview(storage, rows) {
  if (!storage) throw new Error('浏览器规则存储不可用')
  validateRows(rows)
  storage.setItem(matchingPreviewStorageKey, JSON.stringify(rows))
}

function activeReportTemplate(templates, scope) {
  if (!Array.isArray(templates) || new Set(templates.map(row => row?.id)).size !== templates.length) throw new Error('报表模板资料无效或标识重复')
  for (const row of templates) {
    if (!row || !text(row.id) || !text(row.template_name) || !text(row.report_type) || row.accounting_system !== scope.accountingSystem || !(row.company_id === scope.companyId || row.company_id === null && row.is_system === 1)) throw new Error('报表模板不属于当前账套或会计准则')
  }
  const candidates = templates.filter(row => row.report_type === scope.ruleScope)
  const own = candidates.filter(row => row.company_id === scope.companyId)
  const system = candidates.filter(row => row.company_id === null)
  if (own.length > 1 || !own.length && system.length > 1) throw new Error('当前报表存在多个生效模板，请先核对模板')
  return own[0] || system[0] || null
}

export function matchingReferences({ accounts, reportTemplates, reportItems, voucherTemplates }, scope) {
  validateAccountSubjects(accounts, scope.companyId)
  if (!Array.isArray(voucherTemplates) || new Set(voucherTemplates.map(row => row?.template?.id)).size !== voucherTemplates.length) throw new Error('凭证模板资料无效或重复')
  for (const row of voucherTemplates) {
    if (!row?.template || !text(row.template.id) || !text(row.template.name) || row.template.company_id !== scope.companyId || !Array.isArray(row.entries)) throw new Error('凭证模板不属于当前账套或内容无效')
  }
  const reportTemplate = isReportMapping(scope.ruleScope) ? activeReportTemplate(reportTemplates, scope) : null
  if (!Array.isArray(reportItems) || new Set(reportItems.map(row => row?.id)).size !== reportItems.length) throw new Error('报表项目资料无效或重复')
  if (reportItems.some(row => !row || row.template_id !== reportTemplate?.id || ![row.id, row.item_code, row.item_name].every(text) || !Number.isSafeInteger(row.item_level) || ![0, 1].includes(row.is_total) || ![0, 1].includes(row.is_enabled))) throw new Error('报表项目不属于当前模板或字段无效')
  if (new Set(reportItems.map(row => row.item_code)).size !== reportItems.length) throw new Error('报表项目编码重复')
  const enabled = accounts.filter(row => row.is_enabled === 1)
  return {
    accounts,
    sourceAccounts: enabled.filter(row => scope.ruleScope !== 'equity_change' || row.account_type === 'equity'),
    targetAccounts: selectableAccountSubjects(accounts, scope.companyId),
    reportTemplate,
    reportItems: reportItems.filter(row => row.is_enabled === 1 && row.is_total === 0 && (scope.ruleScope === 'equity_change' ? row.item_level >= 2 : row.item_level > 1 || row.formula != null || row.item_name.includes('汇率变动'))),
    voucherTemplates,
  }
}

export async function readMatchingRuleData(scope, call, { preview = false, storage } = {}) {
  if (!text(scope.companyId) || !scopes.includes(scope.ruleScope)) throw new Error('请先选择有效账套和规则类型')
  const rules = validateMatchingRules(preview ? readMatchingPreview(storage).filter(row => row.company_id === scope.companyId && row.rule_scope === scope.ruleScope) : await call('get_matching_rules', { companyId: scope.companyId, ruleScope: scope.ruleScope }), scope)
  const accounts = await call('get_account_codes', { companyId: scope.companyId })
  let reportTemplates = [], reportItems = [], voucherTemplates = []
  if (isReportMapping(scope.ruleScope)) {
    reportTemplates = await call('get_report_templates', { companyId: scope.companyId })
    const template = activeReportTemplate(reportTemplates, scope)
    if (template) reportItems = await call('get_report_items', { companyId: scope.companyId, templateId: template.id })
  } else if (preview) {
    const stored = readArray(storage, 'accounting-preview-voucher-templates-v1')
    if (stored.some(row => !row?.template || !text(row.template.company_id) || !text(row.template.id))) throw new Error('浏览器凭证模板存储无效')
    voucherTemplates = stored.filter(row => row.template.company_id === scope.companyId)
  } else {
    const types = await call('get_voucher_template_types', { companyId: scope.companyId })
    if (!Array.isArray(types) || new Set(types.map(row => row?.id)).size !== types.length || types.some(row => !row || !text(row.id) || row.company_id !== scope.companyId)) throw new Error('凭证模板分类归属无效')
    for (const type of types) {
      const rows = await call('get_voucher_templates', { companyId: scope.companyId, typeId: type.id })
      if (!Array.isArray(rows) || rows.some(row => row?.template?.type_id !== type.id)) throw new Error('凭证模板分类与返回资料不一致')
      voucherTemplates.push(...rows)
    }
  }
  return { rules, references: matchingReferences({ accounts, reportTemplates, reportItems, voucherTemplates }, scope) }
}

export function matchingRuleInput(draft, scope, refs, original = null) {
  if (!text(draft.name) || typeof draft.priority !== 'string' || !/^\d+$/.test(draft.priority) || Number(draft.priority) > 9999 || typeof draft.isEnabled !== 'boolean') throw new Error('请填写规则名称和0至9999的整数优先级')
  const input = {
    company_id: scope.companyId, rule_scope: scope.ruleScope, name: draft.name.trim(), priority: Number(draft.priority), is_enabled: draft.isEnabled ? 1 : 0,
    condition_text: draft.conditionText.trim(), action_text: draft.actionText.trim(),
    target_account_code: original?.target_account_code || null, voucher_template_id: original?.voucher_template_id || null,
    source_account_code: original?.source_account_code || null, cash_direction: original?.cash_direction || null, cash_flow_item_code: original?.cash_flow_item_code || null, summary_keyword: original?.summary_keyword || null,
  }
  if (isReportMapping(scope.ruleScope)) {
    if (!refs.sourceAccounts.some(row => row.code === draft.sourceAccountCode)) throw new Error('请选择当前账套启用的来源科目')
    const item = refs.reportItems.find(row => row.item_code === draft.cashFlowItemCode)
    if (!item || !(scope.ruleScope === 'cash_flow' ? ['inflow', 'outflow'] : ['increase', 'decrease']).includes(draft.cashDirection)) throw new Error('请选择有效方向和当前会计准则的明细报表项目')
    const direction = { inflow: '现金流入', outflow: '现金流出', increase: '权益增加', decrease: '权益减少' }[draft.cashDirection]
    Object.assign(input, { source_account_code: draft.sourceAccountCode, cash_direction: draft.cashDirection, cash_flow_item_code: draft.cashFlowItemCode, summary_keyword: draft.summaryKeyword.trim() || null, action_text: item.item_name, condition_text: direction + '；来源科目 ' + draft.sourceAccountCode + (draft.summaryKeyword.trim() ? '；摘要包含“' + draft.summaryKeyword.trim() + '”' : '') })
  } else {
    if (draft.targetAccountCode && !refs.targetAccounts.some(row => row.code === draft.targetAccountCode)) throw new Error('请选择当前账套启用的真实末级目标科目')
    if (draft.voucherTemplateId && !refs.voucherTemplates.some(row => row.template.id === draft.voucherTemplateId)) throw new Error('请选择当前账套实际凭证模板')
    Object.assign(input, { target_account_code: draft.targetAccountCode || null, voucher_template_id: draft.voucherTemplateId || null })
  }
  if (!input.condition_text || !input.action_text) throw new Error('请填写匹配条件和处理动作')
  return input
}

export function assertMatchingRuleCurrent(original, current, scope) {
  validateMatchingRules([original], scope)
  if (!current) throw new Error('规则已不存在，请刷新后重试')
  validateMatchingRules([current], scope)
  for (const key of ['id', 'company_id', 'rule_scope', 'name', 'condition_text', 'action_text', 'target_account_code', 'voucher_template_id', 'source_account_code', 'cash_direction', 'cash_flow_item_code', 'summary_keyword', 'priority', 'is_enabled', 'updated_at']) {
    if ((original[key] ?? null) !== (current[key] ?? null)) throw new Error('规则定义已发生变化，请刷新后重新复核')
  }
}

export async function readMatchingRuleAudit(scope, call) {
  const rows = await call('get_operation_audit_logs', { companyId: scope.companyId, moduleName: '匹配规则' })
  if (!Array.isArray(rows) || new Set(rows.map(row => row?.id)).size !== rows.length) throw new Error('规则日志列表无效')
  return rows.map(row => {
    if (!row || row.company_id !== scope.companyId || row.module_name !== '匹配规则' || ![row.id, row.action, row.object_ref, row.result, row.created_at].every(text)) throw new Error('规则日志不属于当前账套或字段无效')
    let detail
    try { detail = JSON.parse(row.detail) } catch { throw new Error('规则审计内容损坏，请核对系统日志') }
    if (!detail || typeof detail !== 'object' || !detail.before && !detail.after) throw new Error('规则审计未提供原始变更定义')
    for (const definition of [detail.before, detail.after].filter(Boolean)) {
      validateMatchingRules([definition], { ...scope, ruleScope: definition.rule_scope })
      if (definition.id !== row.object_ref || definition.rule_scope !== (detail.after || detail.before).rule_scope) throw new Error('规则日志对象与原定义不一致')
    }
    return { ...row, before: detail.before || null, after: detail.after || null }
  }).filter(row => (row.after || row.before).rule_scope === scope.ruleScope)
}
