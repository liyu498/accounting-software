import { Link } from 'react-router-dom'
import { auxiliaryAmountKeys, auxiliaryBalanceGroups, auxiliaryGroupLabels, auxiliaryTotals } from '../../lib/auxiliaryLedgerPresentation'
import type { AuxiliaryBalanceRow } from '../../stores/auxiliaryStore'
import { NullableLedgerAmount } from './LedgerEntryTable'

export function AuxiliaryBalanceTable({ rows }: { rows: AuxiliaryBalanceRow[] }) {
  const groups = auxiliaryBalanceGroups(rows)
  const totals = auxiliaryTotals(rows)
  const border = 'break-words border border-slate-200 px-2 py-2 dark:border-[#2e3a4a]'
  const heading = 'bg-slate-50 dark:bg-[#18202a]'
  const path = (id: string, code?: string) => `/reports/auxiliary-ledger?item=${encodeURIComponent(id)}${code ? `&account=${encodeURIComponent(code)}` : ''}`
  const table = (indexes: number[], name: string, className: string) => <table aria-label={name} className={`w-full table-fixed border-collapse text-xs ${className}`}>
    <colgroup><col style={{ width: indexes.length === 4 ? '28%' : '40%' }} />{indexes.flatMap(group => [0, 1].map(side => <col key={`${group}-${side}`} style={{ width: `${(indexes.length === 4 ? 72 : 60) / indexes.length / 2}%` }} />))}</colgroup>
    <thead className={heading}><tr><th scope="col" rowSpan={2} className={`${border} text-left font-medium`}>辅助项目 / 会计科目</th>{indexes.map(group => <th key={group} scope="colgroup" colSpan={2} className={`${border} text-center font-medium`}>{auxiliaryGroupLabels[group]}</th>)}</tr><tr>{indexes.flatMap(group => ['借方', '贷方'].map(side => <th key={`${group}-${side}`} scope="col" className={`${border} text-center font-medium`}>{side}</th>))}</tr></thead>
    {groups.map(group => <tbody key={group.id}><tr className={`${heading} font-semibold`}><th scope="row" className={`${border} text-left`}><Link to={path(group.id)} className="text-sky-700 hover:underline dark:text-[#67c6df]">{group.code} {group.name}</Link></th>{indexes.flatMap(index => [0, 1].map(side => <td key={`${index}-${side}`} className={`${border} text-right`}><NullableLedgerAmount value={group.totals[auxiliaryAmountKeys[index * 2 + side]]} /></td>))}</tr>{group.rows.map(row => <tr key={row.account_code} className="hover:bg-slate-50 dark:hover:bg-neutral-900/60"><th scope="row" className={`${border} pl-5 text-left font-normal`}><Link to={path(group.id, row.account_code)} className="text-sky-700 hover:underline dark:text-[#67c6df]">{row.account_code} {row.account_name}</Link></th>{indexes.flatMap(index => [0, 1].map(side => <td key={`${index}-${side}`} className={`${border} text-right`}><NullableLedgerAmount value={row[auxiliaryAmountKeys[index * 2 + side]]} /></td>))}</tr>)}</tbody>)}
    <tfoot className={`${heading} font-semibold`}><tr><th scope="row" className={`${border} text-left`}>科目明细合计</th>{indexes.flatMap(index => [0, 1].map(side => <td key={`${index}-${side}`} className={`${border} text-right`}><NullableLedgerAmount value={totals[auxiliaryAmountKeys[index * 2 + side]]} /></td>))}</tr></tfoot>
  </table>
  return <section aria-label="辅助余额表正文" className="min-w-0">
    {table([0, 1, 2, 3], '辅助余额表', 'hidden xl:table')}
    <div className="hidden space-y-3 md:block xl:hidden">{table([0, 3], '辅助余额表期初期末', '')}{table([1, 2], '辅助余额表发生额', '')}</div>
    <div className="divide-y divide-slate-200 md:hidden dark:divide-neutral-700">{groups.map(group => <section key={group.id} className="py-3"><h3 className="break-words text-sm font-semibold"><Link to={path(group.id)} className="text-sky-700 dark:text-[#67c6df]">{group.code} {group.name}</Link></h3>{group.rows.map(row => <section key={row.account_code} className="mt-3 border-t border-slate-200 pt-3 dark:border-[#2e3a4a]"><Link to={path(group.id, row.account_code)} className="break-words text-xs text-sky-700 dark:text-[#67c6df]">{row.account_code} {row.account_name}</Link><dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{auxiliaryAmountKeys.map((key, index) => <div key={key} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{auxiliaryGroupLabels[Math.floor(index / 2)]}{index % 2 ? '贷方' : '借方'}</dt><dd className="mt-1"><NullableLedgerAmount value={row[key]} /></dd></div>)}</dl></section>)}</section>)}</div>
    <section aria-label="科目明细合计" className="border-t border-slate-200 py-3 md:hidden dark:border-[#2e3a4a]"><h3 className="text-sm font-semibold">科目明细合计</h3><dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{auxiliaryAmountKeys.map((key, index) => <div key={key} className="min-w-0"><dt className="text-slate-600 dark:text-slate-400">{auxiliaryGroupLabels[Math.floor(index / 2)]}{index % 2 ? '贷方' : '借方'}</dt><dd className="mt-1 font-semibold"><NullableLedgerAmount value={totals[key]} /></dd></div>)}</dl></section>
  </section>
}
