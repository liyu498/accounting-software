import { Link } from 'react-router-dom'
import { LedgerAmount } from './LedgerAnalysisTables'

export type LedgerDisplayRow = {
  id: string; date: string; voucherId: string | null; voucher: string; summary: string
  dimension: string; debit: number | null; credit: number | null; direction: string; balance: number | null
  summaryRow?: boolean
}
export function NullableLedgerAmount({ value }: { value: number | null }) {
  return value === null ? <span className="text-amber-800 dark:text-amber-300">待分配</span> : <LedgerAmount value={value} />
}
export function LedgerEntryTable({ title, dimensionLabel, rows }: { title: string; dimensionLabel: string; rows: LedgerDisplayRow[] }) {
  const voucher = (row: LedgerDisplayRow) => row.voucherId ? <Link to={`/vouchers/detail/${encodeURIComponent(row.voucherId)}`} title="查看原凭证" className="break-words text-sky-700 hover:underline dark:text-[#67c6df]">{row.voucher}</Link> : row.voucher
  const cell = 'break-words border border-slate-200 px-2 py-2 dark:border-[#2e3a4a]'
  return <section aria-label={`${title}正文`} className="@container min-w-0">
    <table aria-label={title} className="hidden w-full table-fixed border-collapse text-xs @[48rem]:table">
      <colgroup>{[11, 13, 22, 12, 12, 12, 5, 13].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
      <thead className="bg-slate-50 text-slate-700 dark:bg-[#18202a] dark:text-slate-200"><tr>{['日期', '凭证字号', '摘要', dimensionLabel, '借方', '贷方', '方向', '余额'].map(label => <th key={label} scope="col" className={`${cell} font-medium ${['借方', '贷方', '余额'].includes(label) ? 'text-right' : 'text-left'}`}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.id} className={row.summaryRow ? 'bg-slate-50 font-semibold dark:bg-[#18202a]' : 'hover:bg-slate-50 dark:hover:bg-neutral-900/60'}>
        <td className={cell}>{row.date}</td><td className={cell}>{voucher(row)}</td><td className={cell}>{row.summary}</td><td className={cell}>{row.dimension}</td>
        <td className={`${cell} text-right`}>{row.debit !== null && <LedgerAmount value={row.debit} />}</td><td className={`${cell} text-right`}>{row.credit !== null && <LedgerAmount value={row.credit} />}</td><td className={`${cell} text-center`}>{row.direction}</td><td className={`${cell} text-right`}><NullableLedgerAmount value={row.balance} /></td>
      </tr>)}</tbody>
    </table>
    <div className="divide-y divide-slate-200 @[48rem]:hidden dark:divide-neutral-700">{rows.map(row => <section key={row.id} className="py-3">
      <div className="flex flex-wrap justify-between gap-2 text-xs"><span>{voucher(row)}</span><span>{row.date}</span></div><p className={`mt-1 break-words text-sm ${row.summaryRow ? 'font-semibold' : ''}`}>{row.summary}</p>{row.dimension && <p className="mt-1 break-words text-xs text-slate-600 dark:text-slate-400">{dimensionLabel}：{row.dimension}</p>}
      <dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{[row.debit, row.credit].map((value, index) => value !== null && <div key={index} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{index ? '贷方' : '借方'}</dt><dd className="mt-1"><LedgerAmount value={value} /></dd></div>)}<div className="col-span-2 min-w-0"><dt className="text-slate-600 dark:text-slate-400">余额 · {row.direction}</dt><dd className="mt-1"><NullableLedgerAmount value={row.balance} /></dd></div></dl>
    </section>)}</div>
  </section>
}
