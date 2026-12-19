import Decimal from 'decimal.js'
import { accountMappingIssue, selectableAccountSubjects } from './companyAccountMapping.js'
import { validateMatchingRules } from './matchingRuleWorkflow.js'

export const ruleText = value => String(value ?? '').normalize('NFKC').trim().toLowerCase()
const text = value => String(value ?? '').trim()
const unquote = value => value.replace(/^(?:"(.*)"|“(.*)”|‘(.*)’|'(.*)')$/s, (_, ...parts) => parts.slice(0, 4).find(part => part !== undefined)).trim()
const directions = {
  income: ['收入', '收款', '贷', '转入', 'inflow'],
  expense: ['支出', '付款', '借', '转出', 'outflow'],
  output: ['销项', 'output'],
  input: ['进项', 'input'],
}
const fieldKey = new Map(Object.entries({
  direction: ['方向', '类型'], party: ['对方', '对方包含'], buyer: ['购方'], seller: ['销方'],
  items: ['商品', '项目'], summary: ['摘要', '摘要包含', '备注'], rate: ['税率'],
}).flatMap(([key, names]) => names.map(name => [name, key])))
const isBank = mode => mode === 'bank_transaction'
const isOutput = mode => mode === 'output_invoice'

function splitOutsideQuotes(value, separators) {
  let end = '', start = 0
  const segments = []
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (end) { if (char === end) end = '' }
    else if (['"', '“', '\u2018'].includes(char)) end = char === '“' ? '”' : char === '\u2018' ? '\u2019' : char
    else if (separators.includes(char)) { segments.push(value.slice(start, i).trim()); start = i + 1 }
  }
  return end ? [] : [...segments, value.slice(start).trim()]
}

function normalizedRate(value) {
  if (value === null || value === undefined || value === '') return null
  const str = ruleText(value)
  if (str === '免税') return '0'
  if (!/^(?:\d+\.?\d*|\.\d+)%?$/.test(str)) return null
  let result = new Decimal(str.replace(/%$/, ''))
  if (str.endsWith('%') || result.gt(1)) result = result.div(100)
  return result.lte(1) ? result.toString() : null
}

export function ruleSourceFields(mode, row, lines = []) {
  const bank = isBank(mode)
  const direction = bank ? row.incomeAmount > 0 ? 'income' : 'expense' : isOutput(mode) ? 'output' : 'input'
  const party = bank ? row.counterparty : isOutput(mode) ? row.buyerName : row.sellerName
  const counterpartCode = bank ? row.counterpartyCode : isOutput(mode) ? row.buyerTaxId : row.sellerTaxId
  const summary = bank ? row.summary : row.remarks
  const items = lines.map(line => line.itemName)
  return {
    direction, summary: ruleText(summary), party: ruleText(party),
    buyer: bank ? '' : ruleText(row.buyerName), seller: bank ? '' : ruleText(row.sellerName),
    items: ruleText(items.join(' ')),
    rate: bank ? null : normalizedRate(row.taxRate),
    searchable: ruleText([party, summary, ...directions[direction], ...items].join(' ')),
    identities: [party, counterpartCode].map(ruleText).filter(Boolean),
    keyword: text(party || summary || items[0] || directions[direction][0]),
  }
}

export function matchesRuleCondition(rule, fields) {
  const summary = unquote(ruleText(rule.summary_keyword))
  if (summary && !fields.summary.includes(summary)) return false
  const clauses = splitOutsideQuotes(ruleText(rule.condition_text), ';')
  if (!clauses.length) return false
  return clauses.every(clause => {
    const branches = splitOutsideQuotes(clause, '|/')
    if (!branches.length || branches.some(branch => !branch)) return false
    let inherited = 'searchable'
    return branches.map(branch => {
      const prefix = /^([^:]+):/.exec(branch)
      if (prefix && fieldKey.has(prefix[1].trim())) inherited = fieldKey.get(prefix[1].trim())
      const value = unquote(prefix && fieldKey.has(prefix[1].trim()) ? branch.slice(prefix[0].length).trim() : branch)
      if (!value) return false
      if (inherited === 'direction') return directions[fields.direction]?.includes(value) === true
      if (inherited === 'rate') return fields.rate !== null && fields.rate === normalizedRate(value)
      return fields[inherited].includes(value)
    }).some(Boolean)
  })
}

export function prepareExecutionRules(rules, companyId, mode) {
  return [isBank(mode) ? 'bill' : 'invoice', 'ai_training']
    .map(ruleScope => validateMatchingRules(rules.filter(rule => rule.rule_scope === ruleScope), { companyId, ruleScope })
      .filter(rule => rule.is_enabled === 1))
}

export function matchExecutionRule(groups, fields) {
  for (const rules of groups) {
    const matches = rules.filter(rule => matchesRuleCondition(rule, fields))
    if (!matches.length) continue
    const top = matches.filter(rule => rule.priority === matches[0].priority)
    if (new Set(top.map(rule => JSON.stringify([text(rule.target_account_code), text(rule.voucher_template_id)]))).size > 1) {
      return { status: 'ambiguous', failureCategory: 'match_ambiguous', rules: top }
    }
    return { status: 'matched', rules: [top[0]] }
  }
  return { status: 'unmatched', rules: [] }
}

export function recommendRuleAccounts(mode, accounts) {
  if (isBank(mode)) return { settlement: '', tax: '' }
  const output = isOutput(mode)
  const unique = choices => choices.length === 1 ? choices[0].code : ''
  const prefix = output ? '1122' : '2202'
  const named = output ? /应收账款/ : /应付账款/
  const taxName = output ? /销项税/ : /进项税/
  return {
    settlement: accounts.find(row => row.code === prefix)?.code
      || unique(accounts.filter(row => row.code.startsWith(prefix) || named.test(row.name))),
    tax: unique(accounts.filter(row => taxName.test(row.name) && (row.code.startsWith('2221') || /增值税|进项税额|销项税额/.test(row.name)))),
  }
}

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value
}

function amount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw Error('单据金额无效')
  const result = new Decimal(value)
  // SQLite REAL may return a sub-cent binary artifact; reject actual excess precision.
  const cents = result.toDecimalPlaces(2)
  if (result.minus(cents).abs().gt('0.0000001') || cents.lt(0) || cents.gte('100000000000')) throw Error('金额超出范围或不是有效分值')
  return cents
}

export function bindRequiredRuleAuxiliary(entries, identities, setups, auxiliaryItems, companyId) {
  return entries.map(entry => {
    const code = entry.account_code
    if (!Object.hasOwn(setups, code)) throw Error(`科目 ${code} 尚未核对辅助核算`)
    const setup = setups[code]
    const required = setup?.categories.filter(item => item.is_required === 1) ?? []
    const bindings = required.map(category => {
      const candidates = auxiliaryItems.filter(item => item.company_id === companyId && item.category_id === category.category_id && item.is_enabled === 1
        && [item.name, item.code].some(value => identities.includes(ruleText(value))))
      if (candidates.length !== 1) throw Error(`${code} 的必填辅助项「${category.category_name}」${candidates.length ? '有多个命中' : '没有命中'}`)
      return { auxiliary_category_id: category.category_id, auxiliary_item_id: candidates[0].id }
    })
    return bindings.length ? { ...entry, auxiliary_items: bindings } : entry
  })
}

export function planRuleVoucher({ mode, source, lines, scope, data, defaults, override }) {
  const bank = isBank(mode), output = isOutput(mode)
  const fields = ruleSourceFields(mode, source, lines)
  const ref = text(bank ? source.serialNo : source.invoiceNo)
  const result = { id: source.id, ref, fields, source, rules: [], entries: [], amount: null, voucherDate: '', summary: text(bank ? source.summary : source.remarks) || `${bank ? '银行流水' : output ? '销项发票' : '进项发票'} ${ref}` }
  const failed = (status, message, extra = {}) => ({ ...result, status, message, ...extra })
  if (source.companyId !== scope.companyId || source.voucherId
      || (bank ? source.period !== scope.period || source.status === '已生成凭证'
        : source.periodId !== scope.periodId || source.status !== 'verified' || source.invoiceType !== (output ? 'output' : 'input'))) {
    return failed('invalid_source', '来源已关联、未复核或不属于当前账套账期')
  }
  const match = matchExecutionRule(data.rules, fields)
  result.rules = match.rules
  if (match.status === 'ambiguous' && !override) return failed('ambiguous', '同优先级规则冲突：' + match.rules.map(rule => rule.name).join('、'), { failureCategory: 'match_ambiguous' })
  if (match.status === 'unmatched' && !override) return failed('unmatched', '未命中启用规则，请选择目标科目')
  const byCode = new Map(selectableAccountSubjects(data.accounts, scope.companyId).map(account => [account.code, account]))
  let settlementCode = defaults.settlement
  if (bank) {
    const account = data.companyAccounts.find(row => row.id === source.companyAccountId && row.company_id === scope.companyId)
    if (!account || account.status !== '启用' || account.account_type !== '银行账户' || accountMappingIssue(account, data.companyAccounts, data.accounts)) {
      return failed('invalid_account', '来源流水未关联有效银行账户及末级科目')
    }
    settlementCode = account.subject_code
  }
  const preferredDirection = bank ? (fields.direction === 'income' ? 'credit' : 'debit') : output ? 'credit' : 'debit'
  const rule = match.rules[0]
  let target = override || text(rule?.target_account_code)
  if (!target && rule?.voucher_template_id) {
    const template = data.voucherTemplates.find(row => row.template.id === rule.voucher_template_id && row.template.company_id === scope.companyId)
    const choices = [...new Set((template?.entries || []).filter(line => line.direction === preferredDirection)
      .map(line => line.account_code)
      .filter(code => code !== settlementCode && code !== defaults.tax && !/^(1001|1002|1122|2202|2221)/.test(code)))]
    if (choices.length === 1) target = choices[0]
  }
  if (!byCode.has(target) || !byCode.has(settlementCode) || target === settlementCode) {
    return failed('invalid_account', '目标／结算科目缺失、不可用或相同，请核对末级科目')
  }

  try {
    const sourceDate = bank ? source.transactionDate : source.invoiceDate
    if (!date(sourceDate) || !date(scope.endDate) || !scope.endDate.startsWith(scope.period)) throw Error('单据或账期日期无效')
    const inPeriod = sourceDate.startsWith(scope.period + '-')
    if (sourceDate > scope.endDate || !inPeriod && (bank || output)) throw Error('来源日期不属于当前开放账期')
    result.voucherDate = inPeriod ? sourceDate : scope.endDate
    const left = amount(bank ? source.incomeAmount : source.amount)
    const right = amount(bank ? source.expenseAmount : source.taxAmount)
    if (bank ? left.gt(0) === right.gt(0) : left.lte(0)) throw Error('来源金额或收支方向无效')
    const gross = left.plus(right)
    if (!bank && !gross.eq(amount(source.totalAmount))) throw Error('发票不含税金额与税额之和不等于价税合计')
    const toEntry = (code, direction, value) => ({ account_code: code, account_name: byCode.get(code).name, direction, amount: value.toNumber(), summary: result.summary, doc_number: ref })
    if (!bank && right.gt(0) && (!byCode.has(defaults.tax) || [target, settlementCode].includes(defaults.tax))) {
      return failed('invalid_account', '请选择不同于结算／目标科目的真实末级税额科目')
    }
    const opposite = preferredDirection === 'debit' ? 'credit' : 'debit'
    const targetEntry = toEntry(target, preferredDirection, bank ? gross : left)
    const settlement = toEntry(settlementCode, opposite, gross)
    const taxEntry = !bank && right.gt(0) ? [toEntry(defaults.tax, preferredDirection, right)] : []
    const entries = opposite === 'debit' ? [settlement, targetEntry, ...taxEntry] : [targetEntry, ...taxEntry, settlement]
    result.entries = entries
    result.amount = gross.toNumber()
    try {
      result.entries = bindRequiredRuleAuxiliary(entries, fields.identities, data.setups, data.auxiliaryItems, scope.companyId)
    } catch (error) {
      return failed('needs_auxiliary', error.message)
    }
    return failed('ready', override ? '已人工选择科目' : '可生成草稿')
  } catch (error) {
    return failed('invalid_source', error.message)
  }
}
