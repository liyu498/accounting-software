import { Link } from 'react-router-dom'
import { auxiliaryAmountKeys, auxiliaryGroupLabels, auxiliaryTotals } from '../../lib/auxiliaryLedgerPresentation'
import type { AuxiliaryBalanceRow } from '../../stores/auxiliaryStore'
import { NullableLedgerAmount } from './LedgerEntryTable'

export function CounterpartyBalanceTable({ title, rows, totalRows, cumulative, path }: { title: string; rows: AuxiliaryBalanceRow[]; totalRows: AuxiliaryBalanceRow[]; cumulative: boolean; path: (id: string) => string }) {
  const groups = [0, 1, ...(cumulative ? [2] : []), 3]
  const totals = auxiliaryTotals(totalRows)
  const cell = 'break-words border border-slate-200 px-2 py-2 dark:border-[#2e3a4a]'
  const heading = 'bg-slate-50 font-medium text-slate-700 dark:bg-[#18202a] dark:text-slate-200'
  const table = (visible: number[], label: string, className: string) => <table aria-label={label} className={`w-full table-fixed border-collapse text-xs ${className}`}>
    <colgroup><col style={{ width: '12%' }} /><col style={{ width: '22%' }} />{visible.flatMap(group => [0, 1].map(side => <col key={`${group}-${side}`} style={{ width: `${66 / visible.length / 2}%` }} />))}</colgroup>
    <thead className={heading}><tr><th scope="col" rowSpan={2} className={`${cell} text-left`}>单位编码</th><th scope="col" rowSpan={2} className={`${cell} text-left`}>往来单位</th>{visible.map(group => <th key={group} scope="colgroup" colSpan={2} className={`${cell} text-center`}>{auxiliaryGroupLabels[group]}</th>)}</tr><tr>{visible.flatMap(group => ['借方', '贷方'].map(side => <th key={`${group}-${side}`} scope="col" className={`${cell} text-center`}>{side}</th>))}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.auxiliary_item_id} className="hover:bg-slate-50 dark:hover:bg-neutral-900/60"><td className={`${cell} font-mono`}>{row.auxiliary_item_code}</td><th scope="row" className={`${cell} text-left font-normal`}><Link to={path(row.auxiliary_item_id)} className="text-sky-700 hover:underline dark:text-[#67c6df]">{row.auxiliary_item_name}</Link></th>{visible.flatMap(group => [0, 1].map(side => <td key={`${group}-${side}`} className={`${cell} text-right`}><NullableLedgerAmount value={row[auxiliaryAmountKeys[group * 2 + side]]} /></td>))}</tr>)}</tbody>
    <tfoot className={heading}><tr><th scope="row" colSpan={2} className={`${cell} text-left`}>筛选合计</th>{visible.flatMap(group => [0, 1].map(side => <td key={`${group}-${side}`} className={`${cell} text-right`}><NullableLedgerAmount value={totals[auxiliaryAmountKeys[group * 2 + side]]} /></td>))}</tr></tfoot>
  </table>
  return <section aria-label={`${title}正文`} className="min-w-0">
    {table(groups, title, 'hidden xl:table')}
    <div className="hidden space-y-3 md:block xl:hidden">{table([0, 3], `${title}期初期末`, '')}{table([1, ...(cumulative ? [2] : [])], `${title}发生额`, '')}</div>
    <div className="divide-y divide-slate-200 md:hidden dark:divide-neutral-700">{rows.map(row => <section key={row.auxiliary_item_id} className="py-3"><h3 className="break-words text-sm font-semibold"><Link to={path(row.auxiliary_item_id)} className="text-sky-700 dark:text-[#67c6df]">{row.auxiliary_item_code} {row.auxiliary_item_name}</Link></h3><dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{groups.flatMap(group => [0, 1].map(side => <div key={`${group}-${side}`} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{auxiliaryGroupLabels[group]}{side ? '贷方' : '借方'}</dt><dd className="mt-1"><NullableLedgerAmount value={row[auxiliaryAmountKeys[group * 2 + side]]} /></dd></div>))}</dl></section>)}<section className="py-3"><h3 className="text-sm font-semibold">筛选合计</h3><dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{groups.flatMap(group => [0, 1].map(side => <div key={`${group}-${side}`} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{auxiliaryGroupLabels[group]}{side ? '贷方' : '借方'}</dt><dd className="mt-1"><NullableLedgerAmount value={totals[auxiliaryAmountKeys[group * 2 + side]]} /></dd></div>))}</dl></section></div>
  </section>
}
