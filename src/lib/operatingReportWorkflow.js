function money(value) {
  if (!Number.isFinite(value) || Math.abs(value) > 1e15) throw new Error('经营报表金额无效，请核对原报表')
  return Math.round((value + Math.sign(value) * Number.EPSILON) * 100) / 100
}
function ratio(value, base, scale = 100) {
  return value === null || base === null || base <= 0 ? null : money(value / base * scale)
}
function flatten(items = [], seen = new Set(), depth = 0) {
  if (!Array.isArray(items) || depth > 32) throw new Error('报表项目结构无效')
  return items.flatMap(item => {
    if (!item || typeof item.item_code !== 'string' || !item.item_code) throw new Error('报表项目标识无效')
    if (seen.has(item.item_code)) throw new Error('报表项目标识重复')
    seen.add(item.item_code)
    return [{ ...item, level: item.item_level || depth + 1 }, ...flatten(item.children || [], seen, depth + 1)]
  })
}
function amount(item, key) { return item ? money(item[key]) : null }
function named(items, name) {
  const matches = items.filter(item => String(item.item_name || '').replace(/^(?:[一二三四五六七八九十百\d]+[、.．]|(?:减|加)[：:])\s*/, '').replace(/[（(].*$/, '').trim() === name)
  return matches.length === 1 ? matches[0] : undefined
}
export function buildOperatingStatus(balanceSheet) {
  const items = flatten(balanceSheet.items)
  const totalAssets = money(balanceSheet.total_assets)
  const totalLiabilities = money(balanceSheet.total_liabilities)
  const totalEquity = money(balanceSheet.total_equity)
  const openingAssets = money(balanceSheet.opening_total_assets)
  const currentAssets = amount(named(items, '流动资产合计'), 'ending_balance')
  const currentLiabilities = amount(named(items, '流动负债合计'), 'ending_balance')
  return {
    metrics: {
      totalAssets, totalLiabilities, totalEquity,
      workingCapital: currentAssets === null || currentLiabilities === null ? null : money(currentAssets - currentLiabilities),
      currentRatio: ratio(currentAssets, currentLiabilities, 1),
      debtRatio: ratio(totalLiabilities, totalAssets),
      assetGrowth: ratio(totalAssets - openingAssets, openingAssets),
      balanced: Boolean(balanceSheet.is_balanced),
    },
    rows: items.map(item => {
      const opening = money(item.opening_balance)
      const ending = money(item.ending_balance)
      return { code: item.item_code, name: item.item_name, level: item.level, total: Number(item.is_total) === 1, kind: item.item_code === 'BS799' ? '平衡控制' : ({ asset: '资产', liability: '负债', equity: '权益' }[item.section] || '其他'), opening, ending, change: money(ending - opening), share: ratio(ending, totalAssets) }
    }),
  }
}
export function buildOperatingPerformance(incomeStatement) {
  const items = flatten(incomeStatement.items)
  const nonprofit = incomeStatement.accounting_system === 'non_profit'
  const cooperative = incomeStatement.accounting_system === 'cooperative'
  const labels = { revenue: nonprofit ? '收入合计' : cooperative ? '经营收入' : '营业收入', cost: nonprofit ? '费用合计' : cooperative ? '经营支出' : '营业成本', gross: nonprofit ? '收支结余' : '毛利润', operating: cooperative ? '经营收益' : '营业利润', net: nonprofit ? '净资产变动额' : cooperative ? '本年盈余' : '净利润' }
  const revenue = amount(named(items, labels.revenue), 'current_amount')
  const cost = amount(named(items, labels.cost), 'current_amount')
  const grossProfit = revenue === null || cost === null ? null : money(revenue - cost)
  const operatingProfit = nonprofit ? null : amount(named(items, labels.operating), 'current_amount')
  const netProfit = money(incomeStatement.current_period_total)
  return {
    labels,
    metrics: { revenue, cost, grossProfit, grossMargin: ratio(grossProfit, revenue), operatingProfit, operatingMargin: ratio(operatingProfit, revenue), netProfit, netMargin: ratio(netProfit, revenue), yearToDateProfit: money(incomeStatement.year_to_date_total) },
    rows: items.map(item => {
      const current = money(item.current_amount)
      return { code: item.item_code, name: item.item_name, level: item.level, current, yearToDate: money(item.year_to_date), share: ratio(current, revenue), total: Number(item.is_total) === 1 }
    }),
  }
}
