import { selectableAccountSubjects, validateAccountSubjects } from './companyAccountMapping.js'

export const settlementRulesKey = 'accounting-preview-settlement-rules-v1'
export const settlementRuleTypes = { profit_loss: '损益结转', depreciation: '折旧摊销结转', tax_accrual: '税费科目结转', custom: '自定义科目结转' }
const text = value => typeof value === 'string' && Boolean(value.trim())
const optional = value => value === undefined || value === null || typeof value === 'string'
const clean = value => typeof value === 'string' && value.trim() ? value.trim() : null

export function parseSettlementSources(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return []
  let codes
  if (raw.startsWith('[')) {
    try { codes = JSON.parse(raw) } catch { throw new Error('来源科目列表格式损坏') }
  } else codes = raw.replace(/^来源科目\s*[:：]\s*/, '').split(/[,，、;；\s]+/)
  if (!Array.isArray(codes) || codes.some(code => typeof code !== 'string' || !code || code.trim() !== code || [...code].length > 64 || /[\u0000-\u001f]/.test(code) || (!raw.startsWith('[') && !/^[A-Za-z0-9_.-]+$/.test(code)))) throw new Error('来源科目编码不支持算式，请明确选择实际科目')
  if (new Set(codes).size !== codes.length) throw new Error('来源科目重复')
  return codes
}

export function resolveSettlementTarget(value, accounts) {
  const raw = String(value ?? '').trim()
  if (accounts.some(row => row.code === raw)) return raw
  const legacy = raw.match(/^(\d{3,12})(?:\s+[^+*/=]+)?$/)?.[1]
  return legacy && accounts.some(row => row.code === legacy) ? legacy : raw
}

export function validateSettlementRules(rows, companyId) {
  if (!Array.isArray(rows) || new Set(rows.map(row => row?.id)).size !== rows.length) throw new Error('结转规则标识无效或重复')
  for (const row of rows) {
    if (!row || !text(row.id) || !text(row.company_id) || (companyId && row.company_id !== companyId) || !text(row.name) || !Object.hasOwn(settlementRuleTypes, row.rule_type) || !Number.isInteger(row.priority) || row.priority < 0 || row.priority > 9999 || ![0, 1].includes(row.is_enabled) || !['source_formula', 'target_account_code', 'voucher_word_id', 'summary_template'].every(key => optional(row[key]))) throw new Error('结转规则字段无效或不属于当前账套')
  }
  return rows
}

export function ruleHasHistory(rule, vouchers = []) { return rule.has_history === 1 || vouchers.some(row => row.settlement_rule_id === rule.id) }
export function assertSettlementRuleRemovable(rule, vouchers) {
  if (ruleHasHistory(rule, vouchers)) throw new Error('规则已有历史凭证，不能删除；可停用后新建后续规则')
}

function definition(rule, accounts) {
  let sources
  try { sources = parseSettlementSources(rule.source_formula).sort() } catch { sources = rule.source_formula }
  return JSON.stringify([rule.rule_type, rule.rule_type === 'profit_loss' ? null : sources, resolveSettlementTarget(rule.target_account_code, accounts), clean(rule.voucher_word_id), clean(rule.summary_template)])
}

export function validateSettlementRuleInput(input, companyId, data, existing = null) {
  const row = { ...input, id: input.id || existing?.id || 'new', name: String(input.name ?? '').trim(), source_formula: clean(input.source_formula), target_account_code: clean(input.target_account_code), voucher_word_id: clean(input.voucher_word_id), summary_template: clean(input.summary_template) }
  validateSettlementRules([row], companyId)
  if (row.name.length > 100 || (row.summary_template?.length || 0) > 500 || (row.source_formula?.length || 0) > 8192) throw new Error('规则名称、摘要或来源科目过长')
  if (data.rules.some(rule => rule.id !== row.id && rule.name.trim() === row.name)) throw new Error('规则名称已存在')
  const unchanged = existing && definition(row, data.accounts) === definition(existing, data.accounts)
  if (existing && ruleHasHistory(existing, data.vouchers) && !unchanged) throw new Error('规则已有历史凭证，不能改写原会计定义；请新建后续规则')
  if (existing && unchanged && row.is_enabled === 0) return row
  validateAccountSubjects(data.accounts, companyId)
  const details = selectableAccountSubjects(data.accounts, companyId)
  const target = resolveSettlementTarget(row.target_account_code, data.accounts)
  if (!details.some(account => account.code === target)) throw new Error('目标科目不存在、已停用或不是结构末级科目')
  const sources = row.rule_type === 'profit_loss' ? details.filter(account => ['income', 'revenue', 'expense'].includes(account.account_type)).map(account => account.code) : parseSettlementSources(row.source_formula)
  if (row.rule_type !== 'profit_loss' && !sources.length) throw new Error('请选择至少一个来源科目')
  if (sources.includes(target)) throw new Error('目标科目不能同时作为来源科目')
  if (sources.some(code => !details.some(account => account.code === code))) throw new Error('来源科目不存在、已停用或不是结构末级科目')
  if (row.voucher_word_id && data.words.filter(word => [word.id,word.word_code,word.word_name].includes(row.voucher_word_id) && word.company_id === companyId && word.is_enabled === 1).length !== 1) throw new Error('凭证字不存在、已停用、含糊或不属于当前账套')
  return { ...row, source_formula: row.rule_type === 'profit_loss' ? null : JSON.stringify(sources), target_account_code: target }
}

export function readSettlementRules(storage) {
  if (!storage) throw new Error('无法读取本机结转规则存储')
  let rows
  try { rows = JSON.parse(storage.getItem(settlementRulesKey) || '[]') } catch { throw new Error('结转规则存储损坏，请先恢复资料') }
  return validateSettlementRules(rows)
}

export function persistSettlementRule(storage, input, companyId, data) {
  const rows = readSettlementRules(storage)
  const existing = rows.find(row => row.id === input.id)
  if (existing && existing.company_id !== companyId) throw new Error('结转规则不属于当前账套')
  const actual = existing ? { ...existing, has_history: data.vouchers.some(row => row.settlement_rule_id === existing.id) ? 1 : 0 } : null
  const normalized = validateSettlementRuleInput(input, companyId, { ...data, rules: rows.filter(row => row.company_id === companyId) }, actual)
  const result = { ...existing, ...normalized, id: input.id || crypto.randomUUID() }
  delete result.has_history
  storage.setItem(settlementRulesKey, JSON.stringify(existing ? rows.map(row => row.id === result.id ? result : row) : [...rows, result]))
  return result
}

export function removeSettlementRule(storage, id, companyId, vouchers) {
  const rows = readSettlementRules(storage); const rule = rows.find(row => row.id === id && row.company_id === companyId)
  if (!rule) throw new Error('结转规则不存在或不属于当前账套')
  assertSettlementRuleRemovable({ ...rule, has_history: vouchers.some(row => row.settlement_rule_id === rule.id) ? 1 : 0 }, vouchers)
  storage.setItem(settlementRulesKey, JSON.stringify(rows.filter(row => row.id !== id)))
}

export async function readSettlementSettings(companyId, call) {
  const rules = validateSettlementRules(await call('get_settlement_rules', { companyId }), companyId)
  const accounts = validateAccountSubjects(await call('get_account_codes', { companyId }), companyId)
  const words = await call('get_voucher_words', { companyId })
  if (!Array.isArray(words) || new Set(words.map(row => row?.id)).size !== words.length || words.some(row => !text(row.id) || row.company_id !== companyId || !text(row.word_name) || ![0,1].includes(row.is_enabled))) throw new Error('凭证字资料无效或不属于当前账套')
  if (rules.some(rule => ![0, 1].includes(rule.has_history))) throw new Error('结转规则历史关联状态缺失，请重新读取')
  return { rules, accounts, words, vouchers: [] }
}
