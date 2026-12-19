import Decimal from 'decimal.js'
import { settlementFigures, validateSettlementFields } from './settlementRecordWorkflow.js'

const partyName = value => String(value ?? '').normalize('NFKC').trim()
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const compareDateNo = (a, b) => compare(a.date, b.date) || compare(a.no, b.no) || compare(a.id, b.id)
const serials = value => String(value ?? '').split(/[、，,；;\n]/).map(value => value.trim()).filter(Boolean)
const inPeriod = (date, period) => date?.slice(0, 7) === period
const reviewed = invoice => ['verified', 'matched'].includes(invoice.status)
const historyReason = '含历史已结账未清记录，不自动跨期改写'

export function planCounterpartySettlement({ companyId, period, mode, endDate, invoices, transactions, records, closedPeriods = [], includeOpenInvoices = true }) {
  const rows = [], groups = new Map(), funds = new Map(), excess = []
  const registered = new Map(), invoiceBuckets = new Map()
  const occupied = new Set(records.flatMap(row => [String(row.transactionNo ?? '').trim(), ...serials(row.transactionNo)]))
  const reject = (key, no, party, reason, amount) => rows.push({ key, no, party, reason, total: amount, added: 0, action: 'skip' })
  const add = (map, key, item) => {
    const bucket = map.get(key) || []
    bucket.push(item)
    map.set(key, bucket)
  }
  for (const row of records) if (row.invoiceNo) add(registered, row.invoiceNo.trim(), row)
  for (const invoice of invoices) if (reviewed(invoice)) add(invoiceBuckets, invoice.invoiceNo, invoice)
  for (const row of records) {
    if (row.balanceAmount <= 0) continue
    const party = partyName(row.counterparty)
    const no = row.invoiceNo || row.settlementNo
    const key = 'record:' + row.id
    if (row.period !== period) {
      reject(key, no, party, closedPeriods.includes(row.period) ? historyReason : '其他账期未清记录，不自动跨期改写', row.totalAmount)
    } else if (!party || (row.invoiceNo && registered.get(row.invoiceNo.trim())?.length > 1)) {
      reject(key, no, party, !party ? '缺少往来单位名称' : '发票已有多条核销登记，待人工核对', row.totalAmount)
    } else {
      const invoice = row.invoiceNo && invoiceBuckets.get(row.invoiceNo)?.[0]
      add(groups, party, { key, no, date: invoice?.invoiceDate || row.settlementDate, id: row.id, original: row, total: row.totalAmount, settled: row.settledAmount })
    }
  }
  for (const invoice of invoices) {
    const party = partyName(mode === 'receivable' ? invoice.buyerName : invoice.sellerName)
    const no = invoice.invoiceNo
    const key = 'invoice:' + invoice.id
    const originals = registered.get(no) || []
    if (!reviewed(invoice)) reject(key, no, party, invoice.status === 'pending' ? '发票待复核' : '发票未通过复核', invoice.totalAmount)
    else if (originals.length) {
      if (!originals.some(row => row.period === period && row.balanceAmount > 0)) reject(key, no, party, '发票已登记，跳过', invoice.totalAmount)
    } else if (!party || !no || invoiceBuckets.get(no).length !== 1) {
      reject(key, no, party, !party ? '缺少往来单位名称' : '发票号码缺失或重复，待人工核对', invoice.totalAmount)
    } else {
      add(groups, party, { key, no, date: invoice.invoiceDate, id: invoice.id, total: invoice.totalAmount, settled: 0 })
    }
  }
  const seenSerials = new Set(), duplicateSerials = new Set()
  for (const bank of transactions) {
    if (seenSerials.has(bank.serialNo)) duplicateSerials.add(bank.serialNo)
    seenSerials.add(bank.serialNo)
  }
  for (const bank of transactions) {
    const amount = mode === 'receivable' ? bank.incomeAmount : bank.expenseAmount
    if (!(amount > 0)) continue
    const party = partyName(bank.counterparty)
    const reason = !party ? '缺少往来单位名称' : occupied.has(bank.serialNo) ? '流水已用于核销，跳过' :
      !bank.serialNo || duplicateSerials.has(bank.serialNo) || serials(bank.serialNo).length !== 1 ? '流水号缺失、重复或含分隔符，待人工核对' :
      !inPeriod(bank.transactionDate, period) ? '流水日期不在本期' : null
    if (reason) reject('bank:' + bank.id, bank.serialNo, party, reason, amount)
    else add(funds, party, { id: bank.id, no: bank.serialNo, date: bank.transactionDate, remaining: new Decimal(settlementFigures({ totalAmount: amount, settledAmount: 0 }).total) })
  }
  const direction = mode === 'receivable' ? '收款' : '付款'
  for (const party of [...new Set([...groups.keys(), ...funds.keys()])].sort(compare)) {
    const targets = (groups.get(party) || []).sort(compareDateNo)
    const cash = (funds.get(party) || []).sort(compareDateNo)
    let next = 0
    for (const target of targets) {
      const original = target.original
      const figures = settlementFigures({ totalAmount: target.total, settledAmount: target.settled })
      let remaining = new Decimal(figures.balance)
      const allocations = []
      while (remaining.gt(0) && next < cash.length) {
        const source = cash[next]
        const amount = Decimal.min(remaining, source.remaining)
        allocations.push({ serial: source.no, date: source.date, amount: amount.toNumber() })
        source.remaining = source.remaining.minus(amount)
        remaining = remaining.minus(amount)
        if (source.remaining.isZero()) next += 1
      }
      const added = new Decimal(figures.balance).minus(remaining).toNumber()
      if (!added && (original || !includeOpenInvoices)) {
        reject(target.key, target.no, party, '本期无可用' + direction, target.total)
        continue
      }
      const flowNos = allocations.map(item => item.serial)
      const invoiceNo = original ? original.invoiceNo : target.no
      const trace = [original?.sourceDocument, invoiceNo ? '发票 ' + invoiceNo : null,
        allocations.length ? direction + '流水 ' + allocations.map(row => row.serial + ' ¥' + row.amount.toFixed(2)).join('、') : null].filter(Boolean)
      const input = {
        id: original?.id, companyId, period, settlementType: mode,
        settlementNo: original?.settlementNo || 'AUTO-' + (mode === 'receivable' ? 'AR-' : 'AP-') + target.id,
        settlementDate: allocations.at(-1)?.date || endDate,
        counterparty: original?.counterparty || party, invoiceNo: invoiceNo ?? undefined, owner: original?.owner ?? undefined,
        transactionNo: [...new Set([original?.transactionNo, ...flowNos].filter(Boolean))].join('、') || undefined,
        totalAmount: figures.total, settledAmount: new Decimal(figures.total).minus(remaining).toNumber(),
        settlementMethod: added ? '银企流水自动核销' : '发票自动挂账', sourceDocument: [...new Set(trace)].join('；'),
      }
      const result = validateSettlementFields(input, period)
      // A party's paid rows are one selection group to preserve FIFO and avoid
      // consuming a shared bank serial when only one of its targets is selected.
      rows.push({ key: target.key, no: target.no, party, input, total: figures.total, added, remaining: result.balance,
        group: added ? 'party:' + party : target.key, action: original ? 'update' : 'create', reason: result.status, allocations })
    }
    const unused = cash.reduce((total, item) => total.plus(item.remaining), new Decimal(0))
    if (unused.gt(0)) excess.push({ party, amount: unused.toNumber(), reason: direction + '超出本期可核销单据 ¥' + unused.toFixed(2) + '，超出部分未自动冲抵' })
  }
  return { rows, excess, pending: invoices.filter(invoice => invoice.status === 'pending').length,
    history: rows.filter(row => row.reason === historyReason).length,
    totalAdded: rows.reduce((sum, row) => sum.plus(row.added), new Decimal(0)).toNumber() }
}
