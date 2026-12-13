import { useScopedCollection } from '../../lib/useScopedCollection'
import { invoiceApi, type Invoice, type InvoiceLine } from '../../lib/api'
import { validateInvoiceLines } from '../../lib/financialSourceValidation.js'
import { DetailDrawer } from '../ui/DetailDrawer'
import { LedgerAmount } from './LedgerAnalysisTables'

export function InvoiceDocument({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const { rows, error, loading, refresh } = useScopedCollection<InvoiceLine>(JSON.stringify([invoice.companyId, invoice.periodId, invoice.id]), async () => {
    const result = await invoiceApi.getLines(invoice.id, invoice.companyId)
    if (!result.success) throw new Error(result.error || '读取发票明细失败')
    return validateInvoiceLines(result.data || [], invoice)
  })
  const cell = 'break-words border border-slate-200 px-2 py-2 dark:border-[#2e3a4a]'
  return <DetailDrawer title={invoice.invoiceType === 'input' ? '进项发票详情' : '销项发票详情'} widthClass="max-w-3xl" onClose={onClose}>
    <article className="@container min-w-0 p-4">
      <div className="flex flex-wrap justify-between gap-2 border-b border-slate-200 pb-3 text-xs dark:border-[#2e3a4a]"><span className="break-all">发票号码：{invoice.invoiceNo}</span><span>开票日期：{invoice.invoiceDate}</span><span className="break-all">代码：{invoice.invoiceCode || '未提供'}</span></div>
      <div className="grid border-b border-slate-200 text-xs sm:grid-cols-2 dark:border-[#2e3a4a]">{[['购买方', invoice.buyerName, invoice.buyerTaxId], ['销售方', invoice.sellerName, invoice.sellerTaxId]].map(([label, name, taxId]) => <dl key={label} className="min-w-0 space-y-2 py-3 sm:pr-3"><dt className="font-semibold">{label}</dt><dd className="break-words">{name || '未提供名称'}</dd><dd className="break-all text-slate-600 dark:text-slate-400">税号：{taxId || '未提供'}</dd></dl>)}</div>
      {loading ? <p className="py-6 text-sm">正在读取货物明细...</p> : error ? <div role="alert" className="py-4 text-xs text-red-700 dark:text-red-300">读取明细失败：{error}<button type="button" onClick={() => void refresh()} className="ml-3 border border-current px-2 py-1">重试明细</button></div> : rows.length === 0 ? <p className="py-6 text-sm">此发票尚未补齐货物或服务明细。</p> : <>
        <table aria-label="发票货物明细" className="mt-3 hidden w-full table-fixed border-collapse text-xs @[40rem]:table"><colgroup>{[26, 8, 10, 14, 16, 10, 16].map((width, index) => <col key={index} style={{ width: width + '%' }} />)}</colgroup><thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{['名称 / 规格', '单位', '数量', '单价', '金额', '税率', '税额'].map(label => <th key={label} scope="col" className={cell + ' text-left font-medium'}>{label}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={row.id}><th scope="row" className={cell + ' text-left font-normal'}>{row.itemName}<small className="mt-1 block text-slate-600 dark:text-slate-400">{row.specification || ''}</small></th><td className={cell}>{row.unit || '未提供'}</td><td className={cell + ' text-right'}>{row.quantity ?? '未提供'}</td><td className={cell + ' text-right'}>{row.unitPrice === null ? '未提供' : row.unitPrice}</td><td className={cell + ' text-right'}><LedgerAmount value={row.amount} /></td><td className={cell + ' text-right'}>{row.taxRate === null ? '未提供' : row.taxRate * 100 + '%'}</td><td className={cell + ' text-right'}><LedgerAmount value={row.taxAmount} /></td></tr>)}</tbody></table>
        <div className="divide-y divide-slate-200 @[40rem]:hidden dark:divide-[#26303d]">{rows.map(row => <section key={row.id} className="py-3"><h3 className="break-words text-sm font-semibold">{row.itemName}</h3><p className="mt-1 break-words text-xs text-slate-600 dark:text-slate-400">{row.specification} · {row.unit || '未提供单位'}</p><dl className="mt-2 grid grid-cols-2 gap-2 text-xs"><div><dt>数量</dt><dd>{row.quantity ?? '未提供'}</dd></div><div><dt>单价</dt><dd>{row.unitPrice ?? '未提供'}</dd></div><div><dt>金额</dt><dd><LedgerAmount value={row.amount} /></dd></div><div><dt>税额</dt><dd><LedgerAmount value={row.taxAmount} /></dd></div></dl></section>)}</div>
      </>}
      <dl className="mt-3 flex flex-wrap justify-end gap-x-6 gap-y-2 border-y border-slate-200 py-3 text-xs dark:border-[#2e3a4a]">{[['金额合计', invoice.amount], ['税额合计', invoice.taxAmount], ['价税合计', invoice.totalAmount]].map(([label, value]) => <div key={label}><dt className="text-slate-600 dark:text-slate-400">{label}</dt><dd className="mt-1 font-semibold"><LedgerAmount value={Number(value)} /></dd></div>)}</dl>
      <p className="mt-3 break-words text-xs">备注：{invoice.remarks || '无'}</p>
    </article>
  </DetailDrawer>
}
