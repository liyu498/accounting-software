function amount(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || String(value).trim() === '' || !Number.isFinite(Number(value))) throw new Error('发票金额无效或缺失')
  return Number(value)
}
export function normalizeInvoiceRecord(record) {
  return {
    id: record.id,
    companyId: record.companyId ?? record.company_id ?? null,
    periodId: record.periodId ?? record.period_id ?? null,
    invoiceType: record.invoiceType ?? record.invoice_type,
    invoiceNo: record.invoiceNo ?? record.invoice_no,
    invoiceCode: record.invoiceCode ?? record.invoice_code ?? null,
    invoiceDate: record.invoiceDate ?? record.invoice_date,
    amount: amount(record.amount),
    taxAmount: amount(record.taxAmount ?? record.tax_amount),
    totalAmount: amount(record.totalAmount ?? record.total_amount),
    taxRate: record.taxRate ?? record.tax_rate ?? null,
    sellerName: record.sellerName ?? record.seller_name ?? null,
    sellerTaxId: record.sellerTaxId ?? record.seller_tax_id ?? null,
    buyerName: record.buyerName ?? record.buyer_name ?? null,
    buyerTaxId: record.buyerTaxId ?? record.buyer_tax_id ?? null,
    status: record.status,
    voucherId: record.voucherId ?? record.voucher_id ?? null,
    remarks: record.remarks ?? null,
    createdAt: record.createdAt ?? record.created_at,
    updatedAt: record.updatedAt ?? record.updated_at,
  }
}
