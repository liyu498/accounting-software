import { accountingLayoutData } from './accounting-layout-data.mjs'

export function p2bReviewData() {
  const { company, period } = accountingLayoutData()
  const previous = { ...period, id: 'p2b-closed-period', period_month: 10, start_date: '2026-10-01', end_date: '2026-10-31', status: 'closed' }
  const entries = Array.from({ length: 6 }, (_, index) => ({ id: 'p2b-entry-' + index, voucher_id: 'p2b-voucher', line_num: index + 1, account_code: index % 2 ? '2203' : '1001', account_name: index % 2 ? '预收账款' : '库存现金', direction: index % 2 ? 'credit' : 'debit', amount: 100, summary: '界面验收逐行摘要 ' + (index + 1), currency_id: index < 2 ? 'USD' : null, original_amount: index < 2 ? 20 : null, exchange_rate: index < 2 ? 5 : null }))
  const voucher = { id: 'p2b-voucher', company_id: company.id, period_id: period.id, voucher_word_id: 'p2b-word', voucher_number: '记字第001号', sequence_num: 1, voucher_date: '2026-11-15', summary: '核对服务收款与分录（模拟数据）', reference_number: 'QA-P2B-202611', attachment_count: 3, status: 'draft', total_debit: 300, total_credit: 300, version: 1, created_by: '界面验收制单员', approved_by: null, is_deleted: 0, entries }
  const invoices = ['input', 'output'].map(type => ({ id: 'p2b-' + type, company_id: company.id, period_id: period.id, invoice_type: type, invoice_no: type === 'input' ? 'QA-IN-202611001' : 'QA-OUT-202611001', invoice_code: 'QA-2026', invoice_date: '2026-11-12', amount: 1000, tax_amount: 130, total_amount: 1130, tax_rate: 0.13, seller_name: '界面验收供应商（模拟数据）', seller_tax_id: 'QA-SELLER', buyer_name: company.name, buyer_tax_id: 'QA-BUYER', remarks: '界面验收资料，非真实财税记录', status: type === 'input' ? 'pending' : 'verified', voucher_id: null, created_at: '2026-11-12', updated_at: '2026-11-12' }))
  const lines = invoices.map(invoice => ({ id: invoice.id + '-line', invoice_id: invoice.id, company_id: company.id, line_no: 1, item_name: '服务器租赁服务（模拟数据）', specification: '按月服务', unit: '月', quantity: 1, unit_price: 1000, amount: 1000, tax_rate: 0.13, tax_amount: 130, tax_category_code: 'QA', preferential_policy: null, verification_code: 'QA', created_at: '2026-11-12', updated_at: '2026-11-12' }))
  const bank = { id: 'p2b-bank', company_id: company.id, period: '2026-11', company_account_id: null, account_name: '界面验收基本户', serial_no: 'QA-BANK-202611001', transaction_date: '2026-11-15', counterparty: '界面验收客户（模拟数据）', summary: '服务收款（模拟数据）', income_amount: 1130, expense_amount: 0, balance: null, receipt_status: '待上传', match_result: null, voucher_id: null, voucher_number: null, status: '待匹配', created_at: '2026-11-15', updated_at: '2026-11-15' }
  const task = { id: 'p2b-tax', company_id: company.id, company_name: company.name, period: '2026-11', tax_type: '增值税', form_name: '增值税本地登记（模拟数据）', collect_status: 'collected', validation_status: 'passed', declaration_status: 'draft', source_snapshot: '界面验收取数依据；尚未提交税局或扣款', taxable_amount: 1000, deduction_amount: 130, payable_amount: 0, risk_count: 0, adapter_code: null, confirmed_by: null, confirmed_at: null, receipt_no: null, payment_status: 'unrecorded', payment_no: null, receipt_received_at: null, snapshot_version: 2, snapshot_fingerprint: 'p2b-review-only', created_at: '2026-11-12', updated_at: '2026-11-12' }
  return {
    company, period, previous, voucher, invoices,
    storage: {
      'accounting-preview-companies-v1': [{ ...company, tax_id: 'QA-UI-REVIEW' }],
      'accounting-preview-periods-v1': [previous, period],
      'accounting-workspace-selection-v1': { companyId: company.id, periodId: period.id },
      'accounting-preview-vouchers-v1': [voucher, { ...voucher, id: 'p2b-closed-voucher', period_id: previous.id, voucher_number: '记字第002号', voucher_date: '2026-10-15' }],
      'accounting-preview-invoices-v1': invoices,
      'accounting-preview-invoice-lines-v1': lines,
      'accounting-preview-business-tags-v1': [{ id: 'p2b-tag', company_id: company.id, name: '资料复核', applicable_modules: 'vouchers', color_name: 'teal', usage_count: 1, is_enabled: 1 }],
      'accounting-preview-voucher-tag-links-v1': [{ company_id: company.id, voucher_id: voucher.id, tag_ids: ['p2b-tag'] }],
      'accounting-preview-agency-data-v1': { bankTransactions: [bank], taxDeclarationTasks: [task] },
    },
  }
}
