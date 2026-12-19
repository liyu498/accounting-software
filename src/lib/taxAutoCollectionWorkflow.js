import Decimal from 'decimal.js'
import { canEditTaxTask, taxPeriodPattern } from './taxWorkflow.js'

export const surchargeRates = [
  { rate: 0.12, label: '12% · 市区（7%＋3%＋2%）' },
  { rate: 0.10, label: '10% · 县城（5%＋3%＋2%）' },
  { rate: 0.06, label: '6% · 其他' },
]
export const citRates = [{ rate: 0.05, label: '5% · 小微优惠模拟' }, { rate: 0.25, label: '25% · 标准口径模拟' }]
const zero = new Decimal(0)
const fairRound = amount => amount.toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
const moneyCents = amount => {
  if (!Number.isFinite(amount) || Math.abs(amount) > 1e13) throw new Error('账表金额无效或超出分值范围')
  return fairRound(new Decimal(amount).times(100))
}
const sum = amounts => amounts.reduce((total, amount) => total.plus(amount), zero)
const yuan = cents => cents.div(100).toNumber()
const textMoney = cents => '¥' + cents.div(100).toFixed(2)
const percent = rate => new Decimal(rate).times(100).toString() + '%'
const itemName = row => String(row.item_name ?? '').replace(/^(?:[一二三四五六七八九十]+、|(?:减|加)[：:])\s*/, '').replace(/[（(].*$/, '').trim()
const incomeNames = new Set(['营业收入', '经营收入', '收入合计'])
const costNames = new Set(['营业成本', '经营支出', '税金及附加', '营业税金及附加', '销售费用', '管理费用',
  '研发费用', '财务费用', '资产减值损失', '信用减值损失', '营业外支出', '费用合计'])

function readProfit(incomeStatement, trialBalance, accountingSystem) {
  const statement = incomeStatement.items.filter(row => (row.item_level ?? 1) <= 1)
  const revenueRows = statement.filter(row => incomeNames.has(itemName(row)))
  const costTotal = statement.find(row => itemName(row) === '成本费用合计')
  const costs = costTotal ? [costTotal] : statement.filter(row => costNames.has(itemName(row)))
  if (revenueRows.length === 1 && costs.length) {
    const revenue = moneyCents(revenueRows[0].current_amount)
    return { revenue, costs: sum(costs.map(row => moneyCents(row.current_amount))), source: '利润表取数（本期营业收入减成本费用，不含所得税费用）' }
  }
  // Match the chart's operating roots, including descendants. The preview
  // trial balance infers types from code prefixes, so its type alone is insufficient.
  const smallChart = accountingSystem === 'small_enterprise'
  const revenueCodes = smallChart ? ['5001', '5051'] : ['6001', '6051']
  const expenseCodes = smallChart ? ['5401', '5402', '5403', '5601', '5602', '5603', '5711'] :
    ['6401', '6402', '6403', '6601', '6602', '6603', '6701', '6702', '6711']
  const detail = trialBalance.items.filter(row => row.is_detail === true || row.is_detail === 1)
  const netDebit = row => moneyCents(row.period_debit).minus(moneyCents(row.period_credit))
  const revenueItems = detail.filter(row => revenueCodes.some(code => row.account_code.startsWith(code)) || /^(主营业务收入|其他业务收入|营业收入)$/.test(row.account_name))
  const costItems = detail.filter(row => expenseCodes.some(code => row.account_code.startsWith(code)) || costNames.has(row.account_name))
  return {
    revenue: sum(revenueItems.map(row => netDebit(row).neg())),
    costs: sum(costItems.map(netDebit)),
    source: `科目余额表损益估算（末级本期净发生额；收入 ${revenueItems.length} 项、成本费用 ${costItems.length} 项）`,
  }
}

const keyOf = row => JSON.stringify([row.taxType.trim(), row.formName.trim()])
const risk = (kind, label, rows, reference) => ({ kind, label, count: rows.length, references: rows.map(reference) })

export function taxAutoCollectionTotals(rows) {
  const writable = rows.filter(row => row.input)
  return { count: writable.length, tax: yuan(sum(writable.filter(row => row.view !== 'finance').map(row => moneyCents(row.payableAmount)))) }
}

export function planTaxAutoCollection({ company, period, invoices, payrollRecords, socialSecurityRecords,
  documentRecords, trialBalance, balanceSheet, incomeStatement, vouchers, existingTasks, options }) {
  if (!['general', 'small'].includes(company.tax_type)) throw new Error('纳税人资格不明，请先核对账套档案')
  const label = `${period.period_year}-${String(period.period_month).padStart(2, '0')}`
  if (period.company_id !== company.id || !taxPeriodPattern.test(label)) throw new Error('账套与计税期间不一致')
  if (!surchargeRates.some(item => item.rate === options.surchargeRate) || !citRates.some(item => item.rate === options.citEffectiveRate) ||
    typeof options.surchargeHalfReduction !== 'boolean' || typeof options.smallScaleExemptionEnabled !== 'boolean') throw new Error('请选择有效计税口径')
  if (typeof balanceSheet.is_balanced !== 'boolean' || typeof trialBalance.is_balanced !== 'boolean') throw new Error('报表平衡状态缺失')

  const localInvoices = invoices.filter(row => row.companyId === company.id && row.periodId === period.id)
  const verified = localInvoices.filter(row => ['verified', 'matched'].includes(row.status))
  const output = verified.filter(row => row.invoiceType === 'output')
  const input = verified.filter(row => row.invoiceType === 'input')
  const inPeriod = row => row.companyId === company.id && row.period === label
  const payroll = payrollRecords.filter(inPeriod)
  const social = socialSecurityRecords.filter(inPeriod)
  const stamp = documentRecords.filter(row => inPeriod(row) && row.stampTaxRate != null && row.stampTaxRate > 0)
  const invoiceRisk = risk('invoice', '未核验或已驳回发票', localInvoices.filter(row => ['pending', 'rejected'].includes(row.status)), row => row.invoiceNo || row.id)
  const voucherRisk = risk('voucher', '待审核草稿凭证', vouchers.filter(row => row.company_id === company.id &&
    row.period_id === period.id && !row.is_deleted && row.status === 'draft'), row => row.voucher_number || row.id)
  const reports = [!balanceSheet.is_balanced && '资产负债表不平衡', !trialBalance.is_balanced && '试算平衡表不平衡'].filter(Boolean)
  const reportRisk = risk('report', '报表平衡异常', reports, value => value)
  const risks = [invoiceRisk, voucherRisk, reportRisk].filter(issue => issue.count)
  const riskCount = risks.reduce((count, issue) => count + issue.count, 0)
  const issueSummary = risks.map(issue => issue.label + ' ' + issue.count + ' 项').join('；')
  const existing = new Map(existingTasks.filter(inPeriod).map(row => [keyOf(row), row]))
  const rows = []
  function append(view, taxType, formName, base, deduction, payable, source) {
    const key = keyOf({ taxType, formName })
    const original = existing.get(key)
    const locked = Boolean(original && !canEditTaxTask(original))
    const sourceSnapshot = `本地取数预检 · ${label} · ${source}${issueSummary ? '；待复核：' + issueSummary : ''}`
    const amounts = { taxableAmount: yuan(base), deductionAmount: yuan(deduction), payableAmount: yuan(payable) }
    rows.push({ key, view, taxType, formName, ...amounts, source, sourceSnapshot, riskCount, locked, original,
      input: locked ? null : {
        companyId: company.id, period: label, taxType, formName, ...amounts,
        collectStatus: 'collected', validationStatus: riskCount ? 'review_required' : 'passed',
        declarationStatus: 'draft', sourceSnapshot, riskCount,
        adapterCode: original?.adapterCode ?? undefined, receiptNo: original?.receiptNo ?? undefined,
        paymentStatus: original?.paymentStatus ?? 'unrecorded', paymentNo: original?.paymentNo ?? undefined,
        receiptReceivedAt: original?.receiptReceivedAt ?? undefined,
      },
    })
  }
  const general = company.tax_type === 'general'
  const exempt = !general && options.smallScaleExemptionEnabled
  const outputTax = sum(output.map(row => moneyCents(row.taxAmount)))
  const deductible = general ? sum(input.map(row => moneyCents(row.taxAmount))) : zero
  const carry = general ? Decimal.max(zero, deductible.minus(outputTax)) : zero
  const vat = exempt ? zero : Decimal.max(zero, outputTax.minus(deductible))
  append('vat', '增值税及附加', '增值税纳税申报表', sum(output.map(row => moneyCents(row.amount))), deductible, vat,
    `${general ? '一般纳税人' : '小规模纳税人'}；已核验销项 ${output.length} 张、销项税额 ${textMoney(outputTax)}` +
    (general ? `；已核验进项 ${input.length} 张${carry.gt(0) ? '；期末留抵税额 ' + textMoney(carry) : ''}` : '；不抵扣进项') +
    (exempt ? '；按用户显式选择的小微免征增值税口径模拟全额免征，未判断法定适用资格' : ''))
  const grossSurcharge = fairRound(vat.times(options.surchargeRate))
  const reduction = options.surchargeHalfReduction ? fairRound(grossSurcharge.div(2)) : zero
  append('vat', '增值税及附加', '城市维护建设税及教育费附加申报表', vat, reduction, grossSurcharge.minus(reduction),
    `以本期测算增值税为基数；附加税率 ${percent(options.surchargeRate)}${options.surchargeHalfReduction ? '；按所选口径减半征收（50%）' : ''}`)
  append('withholding', '扣缴个人所得税', '扣缴个人所得税报告表',
    sum(payroll.flatMap(row => [moneyCents(row.baseSalary), moneyCents(row.bonus)])),
    sum(payroll.map(row => moneyCents(row.socialPersonal))), sum(payroll.map(row => moneyCents(row.taxAmount))), `本期工资表 ${payroll.length} 笔；汇总工资、奖金、个人社保及预扣个税登记`)
  append('socialSecurity', '社保费', '社会保险费申报表', sum(social.map(row => moneyCents(row.contributionBase))), zero,
    sum(social.flatMap(row => [moneyCents(row.companyAmount), moneyCents(row.personalAmount)])),
    `本期社保表 ${social.length} 笔；公积金 ${textMoney(sum(social.map(row => moneyCents(row.fundAmount))))} 单列，不计入社保应缴`)
  append('stamp', '印花税', '印花税纳税申报表', sum(stamp.map(row => moneyCents(row.amount))), zero,
    sum(stamp.map(row => {
      if (!Number.isFinite(row.stampTaxRate) || row.stampTaxRate > 1) throw new Error('印花税单据税率无效')
      return fairRound(moneyCents(row.amount).times(row.stampTaxRate))
    })), `本期已登记税率的单据 ${stamp.length} 笔；逐笔计算税额并按分四舍五入`)
  const profit = readProfit(incomeStatement, trialBalance, company.accounting_system)
  const accountingProfit = profit.revenue.minus(profit.costs)
  append('income', '企业所得税', '企业所得税月(季)度预缴纳税申报表', profit.revenue, profit.costs,
    Decimal.max(zero, fairRound(accountingProfit.times(options.citEffectiveRate))),
    `本地预估测算；${profit.source}；会计利润 ${textMoney(accountingProfit)}；所选税负率 ${percent(options.citEffectiveRate)}`)
  append('finance', '财务报表报送', '财务报表报送登记', moneyCents(balanceSheet.total_assets), zero, zero,
    `本期资产负债表资产合计；${reports.length ? reports.join('、') : '资产负债表和试算平衡表均平衡'}；不计入税款合计`)
  return { rows, risks, summary: { ...taxAutoCollectionTotals(rows), riskCount, carry: yuan(carry), locked: rows.filter(row => row.locked).length } }
}
