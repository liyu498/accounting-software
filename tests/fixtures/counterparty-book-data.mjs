// Disposable presentation data; native tests independently verify the accounting calculations.
export function counterpartyBookData(base) {
  const categories = [{ id: 'customers', name: '客户' }, { id: 'suppliers', name: '供应商' }].map(item => ({ ...item, company_id: base.company.id, code: item.id, is_system: 0, sort_order: 1 }))
  const chart = [
    { code: '1122', name: '应收账款', account_type: 'asset', normal_balance: 'debit', is_detail: 0, parent_code: null },
    { code: 'ALPHA', name: '往来甲', account_type: 'asset', normal_balance: 'debit', is_detail: 1, parent_code: '1122' },
    { code: 'BETA', name: '往来乙', account_type: 'asset', normal_balance: 'debit', is_detail: 1, parent_code: '1122', is_enabled: 0 },
    { code: '2202', name: '应付账款', account_type: 'liability', normal_balance: 'credit', is_detail: 1, parent_code: null },
  ].map(item => ({ company_id: base.company.id, level: item.parent_code ? 2 : 1, is_enabled: 1, has_auxiliary: 1, ...item }))
  const row = (id, code, name, begin, debit, credit, end, yearDebit = debit, yearCredit = credit) => ({ auxiliary_item_id: id, auxiliary_item_code: code, auxiliary_item_name: name, account_code: '1122', account_name: '应收账款', beginning_debit: Math.max(begin, 0), beginning_credit: Math.max(-begin, 0), period_debit: debit, period_credit: credit, cumulative_debit: yearDebit, cumulative_credit: yearCredit, ending_debit: Math.max(end, 0), ending_credit: Math.max(-end, 0) })
  const receivable = [row('customer-a', 'A01', '同名单位', 700, -50, 80, 570, 50), row('customer-b', 'B01', '同名单位', 400, 200, 0, 600), row('zero', 'Z01', '零余额客户', 0, 0, 0, 0), row('', '--', '未指定往来单位', 0, 30, 0, 30)]
  const payable = [row('supplier-a', 'S01', '供应商甲', -200, 30, 50, -220)]
  const entry = (kind, summary, debit, credit, balance, id, date = '2026-11-02', account = 'ALPHA') => ({ row_kind: kind, date, summary, account_code: kind === 'entry' ? account : '1122', account_name: kind === 'entry' ? (account === 'BETA' ? '往来乙（停用）' : '往来甲') : '应收账款', debit, credit, direction: debit ? 'debit' : 'credit', amount: debit || credit, balance_direction: balance < 0 ? '贷' : '借', balance: Math.abs(balance), voucher_id: id ? `voucher-${id}` : null, entry_id: id || null, voucher_number: id ? `记字第${id}号` : '' })
  const entries = {
    'customer-a': [entry('opening', '期初余额', 0, 0, 700), entry('entry', '往来红字调整', -50, 0, 650, 'red'), entry('entry', '往来收款', 0, 80, 570, 'receipt', '2026-11-03', 'BETA'), entry('entry', '原凭证', 20, 0, 590, 'original'), entry('entry', '原凭证红字冲回', -20, 0, 570, 'reversal'), entry('period_total', '本期合计', -50, 80, 570), entry('year_total', '本年累计', 50, 80, 570)],
    'customer-b': [entry('opening', '期初余额', 0, 0, 400), entry('entry', '单位乙赊销', 200, 0, 600, 'sales'), entry('period_total', '本期合计', 200, 0, 600)],
    'supplier-a': [entry('opening', '期初余额', 0, 0, -200), entry('entry', '供应商付款', 30, 0, -170, 'payment'), entry('entry', '供应商采购', 0, 50, -220, 'purchase'), entry('period_total', '本期合计', 30, 50, -220)],
    '': [entry('opening', '期初余额', 0, 0, 0), entry('entry', '尚未指定往来项目', 30, 0, 30, 'unassigned'), entry('period_total', '本期合计', 30, 0, 30)],
    zero: [entry('opening', '期初余额', 0, 0, 0)],
  }
  return { ...base, categories, chart, receivable, payable, entries }
}
