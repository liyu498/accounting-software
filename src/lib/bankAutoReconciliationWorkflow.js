import Decimal from 'decimal.js'

export const adjustmentLabels = ['企业已收、银行未收', '企业已付、银行未付', '银行已收、企业未收', '银行已付、企业未付']
const sum = values => values.reduce((total, amount) => total.plus(amount), new Decimal(0))
const cents = value => new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const byDate = (a, b) => byText(a.transactionDate, b.transactionDate) || byText(a.createdAt, b.createdAt) || byText(a.id, b.id)

function reconciliationAction(input, key, records, prefix) {
  const originals = records.get(key) || []
  const original = originals[0]
  const same = original && ['bankAmount', 'bookAmount', 'matchStatus', 'status', 'voucherNo'].every(field => (input[field] ?? null) === (original[field] ?? null))
  const rank = { '待人工对账': 0, '未达账项': 0, '金额不符': 1, '已匹配': 2 }
  const action = !original ? 'create' : !same && originals.length === 1 && original.status !== '已完成' &&
    (rank[input.matchStatus] > (rank[original.matchStatus] ?? 0) ||
      (rank[input.matchStatus] >= (rank[original.matchStatus] ?? 0) && input.bookAmount !== original.bookAmount)) ? 'update' : 'skip'
  return { key, action, input: { ...input, id: original?.id, owner: original?.owner ?? undefined,
    reconciliationNo: original?.reconciliationNo || prefix }, reason: originals.length > 1 ? '已有重复对账记录，待人工核对' :
    action === 'skip' ? (same ? '已存在跳过' : '保留既有登记') : input.note }
}

export function planBankReconciliation({ account, transactions, records, vouchers, trialItems, period, endDate, includeDrafts = true, includeBook = false, statementOverride = null }) {
  const subject = account.subject_code
  const bankRows = transactions.filter(row => row.companyAccountId === account.id).sort(byDate)
  if (bankRows.some(row => row.transactionDate.slice(0, 7) !== period)) throw new Error('银行流水日期不在当前账期，请核对来源后重试')
  const allowed = vouchers.filter(v => !v.is_deleted && !v.reversal_of_id && (v.status === 'approved' || (includeDrafts && v.status === 'draft')))
  const lines = allowed.flatMap(voucher => voucher.entries.filter(e => e.account_code === subject && e.amount !== 0).map(entry => {
    if (!['debit', 'credit'].includes(entry.direction) || !Number.isFinite(entry.amount)) throw new Error('银行科目分录金额或方向无效')
    return { voucher, entry, direction: (entry.direction === 'debit') === (entry.amount > 0) ? 'in' : 'out', amount: cents(entry.amount).abs() }
  }))
  const eligible = new Map(allowed.map(v => [v.id, v]))
  const existing = new Map()
  for (const row of records) {
    const key = row.bankTransactionId ? 'bank:' + row.bankTransactionId : JSON.stringify([row.accountName, row.transactionNo])
    const bucket = existing.get(key) || []
    bucket.push(row)
    existing.set(key, bucket)
  }
  const spent = new Set(), paired = new Set(), outcomes = new Map(), explicit = new Map()
  const amounts = row => cents(row.incomeAmount || row.expenseAmount)
  const direction = row => row.incomeAmount > 0 ? 'in' : 'out'
  const manual = (row, note) => outcomes.set(row.id, { book: 0, match: '待人工对账', status: '待处理', note })
  function resolve(row, candidates, note, voucher) {
    candidates.forEach(line => spent.add(line))
    const total = sum(candidates.map(line => line.amount))
    const ok = amounts(row).eq(total)
    if (ok) {
      candidates.forEach(line => paired.add(line))
    }
    outcomes.set(row.id, { book: total.toNumber(), match: ok ? '已匹配' : '金额不符', status: ok ? '已完成' : '异常', voucher: voucher.voucher_number, note: ok ? note : '显式关联凭证的银行科目同向金额不符' })
  }
  for (const row of bankRows) {
    if (!row.voucherId || !eligible.has(row.voucherId)) continue
    const key = row.voucherId + ':' + direction(row)
    const bucket = explicit.get(key) || []
    bucket.push(row)
    explicit.set(key, bucket)
  }
  for (const bucket of explicit.values()) {
    const first = bucket[0]
    const candidates = lines.filter(line => line.voucher.id === first.voucherId && line.direction === direction(first))
    if (bucket.length === 1) resolve(first, candidates, '显式凭证关联', eligible.get(first.voucherId))
    else {
      candidates.forEach(line => spent.add(line))
      bucket.forEach(row => manual(row, '多笔流水引用同一凭证同向分录，待人工对账'))
    }
  }
  // A completed record with a known voucher reserves the referenced lines even
  // if a different preview scope would choose another candidate today.
  for (const row of bankRows) {
    if (outcomes.has(row.id)) continue
    const completed = existing.get('bank:' + row.id)?.find(item => item.status === '已完成')
    if (!completed) continue
    const candidates = lines.filter(line => !spent.has(line) && line.voucher.voucher_number === completed.voucherNo && line.direction === direction(row))
    const exact = candidates.filter(line => line.amount.eq(amounts(row)))
    if (exact.length === 1) {
      resolve(row, exact, '保留既有已匹配凭证', exact[0].voucher)
    } else {
      candidates.forEach(line => spent.add(line))
      manual(row, '保留已完成登记；当前账面口径不能唯一复核该凭证')
    }
  }
  for (const row of bankRows) if (row.voucherId && !outcomes.has(row.id)) manual(row, '关联凭证不在当前有效账面口径，待人工对账')

  for (const sameDay of [true, false]) {
    const proposals = new Map(), claims = new Map()
    for (const row of bankRows.filter(row => !outcomes.has(row.id))) {
      const candidates = lines.filter(line => !spent.has(line) && line.direction === direction(row) && line.amount.eq(amounts(row)) &&
        (!sameDay || row.transactionDate === line.voucher.voucher_date))
      if (!candidates.length) continue
      proposals.set(row, candidates)
      for (const line of candidates) claims.set(line, (claims.get(line) || 0) + 1)
    }
    for (const [row, candidates] of proposals) {
      if (candidates.length === 1 && claims.get(candidates[0]) === 1) resolve(row, candidates, '自动同额匹配', candidates[0].voucher)
      else manual(row, '同额候选需人工确认：' + [...new Set(candidates.map(line => line.voucher.voucher_number))].sort().join('、'))
    }
    for (const candidates of proposals.values()) for (const line of candidates) spent.add(line)
  }

  const unmatchedBank = bankRows.filter(row => outcomes.get(row.id)?.match !== '已匹配')
  const unmatchedBook = lines.filter(line => !paired.has(line))
  const adjustment = [
    sum(unmatchedBook.filter(line => line.direction === 'in').map(line => line.amount)),
    sum(unmatchedBook.filter(line => line.direction === 'out').map(line => line.amount)),
    sum(unmatchedBank.filter(row => direction(row) === 'in').map(amounts)),
    sum(unmatchedBank.filter(row => direction(row) === 'out').map(amounts)),
  ]
  const trial = trialItems.find(row => row.account_code === subject)
  if (!trial) throw new Error('试算平衡表缺少当前银行科目，无法确认账面余额')
  const opening = cents(trial.opening_debit).minus(cents(trial.opening_credit))
  const fromVouchers = opening.plus(sum(lines.map(line => line.direction === 'in' ? line.amount : line.amount.neg())))
  const trialClosing = cents(trial.closing_debit).minus(cents(trial.closing_credit))
  const statement = statementOverride ?? bankRows.findLast(row => row.balance != null)?.balance ?? null
  const adjustedBank = statement === null ? null : cents(statement).plus(adjustment[0]).minus(adjustment[1])
  const adjustedBook = fromVouchers.plus(adjustment[2]).minus(adjustment[3])

  const bankActions = bankRows.map(row => {
    const result = outcomes.get(row.id) || { book: 0, match: '未达账项', status: '待处理', note: direction(row) === 'in' ? '银行已收企业未收' : '银行已付企业未付' }
    return reconciliationAction({
      companyId: account.company_id, period, reconciliationDate: row.transactionDate, bankTransactionId: row.id,
      accountName: row.accountName, transactionNo: row.serialNo, summary: row.summary ?? undefined,
      bankAmount: amounts(row).toNumber(), bookAmount: result.book, voucherNo: result.voucher, matchStatus: result.match, status: result.status, note: result.note,
    }, 'bank:' + row.id, existing, 'AUTO-BANK-' + row.id)
  })
  const bookActions = includeBook ? unmatchedBook.map(({ voucher, entry, amount, direction }) => {
    const transactionNo = 'BOOK-' + voucher.voucher_number + '-' + entry.line_num
    const identity = 'AUTO-BOOK-' + voucher.id + '-' + entry.line_num
    return { ...reconciliationAction({
      companyId: account.company_id, period, reconciliationDate: endDate, bankTransactionId: undefined,
      accountName: account.account_name, transactionNo, summary: entry.summary ?? voucher.summary ?? undefined,
      bankAmount: 0, bookAmount: amount.toNumber(), voucherNo: voucher.voucher_number, matchStatus: '未达账项', status: '待处理',
      note: direction === 'in' ? '企业已收银行未收' : '企业已付银行未付',
    }, JSON.stringify([account.account_name, transactionNo]), existing, identity), identity }
  }) : []
  // Voucher numbers may repeat between voucher words. The book-only key cannot
  // distinguish those rows under the current IPC contract.
  const bookKeys = new Map()
  for (const row of bookActions) bookKeys.set(row.key, (bookKeys.get(row.key) || 0) + 1)
  const rows = [...bankActions, ...bookActions.map(row => bookKeys.get(row.key) > 1 ? {
    ...row, key: row.identity, action: 'skip', reason: '账面未达单号重复，待人工核对',
  } : row)]
  return {
    rows, statement, opening: opening.toNumber(), bookClosing: fromVouchers.toNumber(),
    trialClosing: trialClosing.toNumber(), draftCount: allowed.filter(v => v.status === 'draft' && v.entries.some(e => e.account_code === subject)).length,
    adjustment: adjustment.map(amount => amount.toNumber()), adjustedBank: adjustedBank?.toNumber() ?? null,
    adjustedBook: adjustedBook.toNumber(), difference: adjustedBank?.minus(adjustedBook).toNumber() ?? null,
    manualCount: [...outcomes.values()].filter(row => row.match === '待人工对账' || row.match === '金额不符').length,
    unassignedCount: transactions.filter(row => !row.companyAccountId && row.accountName === account.account_name).length,
  }
}
