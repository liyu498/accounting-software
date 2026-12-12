import { Link } from 'react-router-dom'
import { balanceAmountKeys, balanceGroupLabels, type ledgerDetailTotals, type accountSummaryRows, type multiColumnAnalysis } from '../../lib/ledgerPresentation'
import type { TrialBalanceItem } from '../../stores/periodStore'

const format = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const border = 'border border-slate-200 px-2 py-2 dark:border-[#2e3a4a]'
const heading = 'bg-slate-50 text-slate-700 dark:bg-[#18202a] dark:text-slate-200'
export function LedgerAmount({ value }: { value: number }) {
  return <span className={`break-words tabular-nums ${value < 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{format.format(value)}</span>
}
const accountPath = (item: TrialBalanceItem) => `/reports/subsidiary-ledger?account=${encodeURIComponent(item.account_code)}`

function CompactLedgerTotals({ title = '合计', labels, values, className }: { title?: string; labels: string[]; values: number[]; className: string }) {
  return <section aria-label={title} className={`border-t border-slate-200 py-3 dark:border-[#2e3a4a] ${className}`}>
    <h3 className="text-sm font-semibold">{title}</h3>
    <dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{labels.map((label, index) => <div key={label} className="min-w-0"><dt className="break-words text-slate-500 dark:text-slate-400">{label}</dt><dd className="mt-1 font-semibold"><LedgerAmount value={values[index]} /></dd></div>)}</dl>
  </section>
}

export function TrialBalanceTable({ rows, totals, showCumulative }: {
  rows: TrialBalanceItem[]
  totals: ReturnType<typeof ledgerDetailTotals> | null
  showCumulative: boolean
}) {
  const groups = [0, 1, ...(showCumulative ? [2] : []), 3]
  const table = (visibleGroups: number[], label: string, className: string) => <table aria-label={label} className={`w-full table-fixed border-collapse text-xs ${className}`}>
    <colgroup><col style={{ width: '10%' }} /><col style={{ width: visibleGroups.length === 4 ? '18%' : '30%' }} />{visibleGroups.flatMap(group => [0, 1].map(side => <col key={`${group}-${side}`} style={{ width: `${(visibleGroups.length === 4 ? 72 : 60) / visibleGroups.length / 2}%` }} />))}</colgroup>
    <thead className={heading}>
      <tr><th scope="col" rowSpan={2} className={`${border} text-left font-medium`}>科目编码</th><th scope="col" rowSpan={2} className={`${border} text-left font-medium`}>科目名称</th>{visibleGroups.map(group => <th key={group} scope="colgroup" colSpan={2} className={`${border} text-center font-medium`}>{balanceGroupLabels[group]}</th>)}</tr>
      <tr>{visibleGroups.flatMap(group => ['借方', '贷方'].map(side => <th key={`${group}-${side}`} scope="col" className={`${border} text-center font-medium`}>{side}</th>))}</tr>
    </thead>
    <tbody>{rows.map(item => <tr key={item.account_code} className={`hover:bg-slate-50 dark:hover:bg-neutral-900/60 ${item.is_detail ? '' : 'font-semibold'}`}>
      <td className={`${border} break-all font-mono`}><Link to={accountPath(item)} className="text-sky-700 hover:underline dark:text-[#67c6df]">{item.account_code}</Link></td>
      <td className={`${border} break-words`} style={{ paddingLeft: `${8 + Math.min(Math.max(0, item.account_level - 1), 5) * 12}px` }}>{item.account_name}</td>
      {visibleGroups.flatMap(group => [0, 1].map(side => <td key={`${group}-${side}`} className={`${border} text-right`}><LedgerAmount value={item[balanceAmountKeys[group * 2 + side]]} /></td>))}
    </tr>)}</tbody>
    {totals && <tfoot className={`${heading} font-semibold`}><tr><th colSpan={2} scope="row" className={`${border} text-left`}>末级科目合计</th>{visibleGroups.flatMap(group => [0, 1].map(side => <td key={`${group}-${side}`} className={`${border} text-right`}><LedgerAmount value={totals[balanceAmountKeys[group * 2 + side]]} /></td>))}</tr></tfoot>}
  </table>
  return <section aria-label="科目余额表正文" className="min-w-0">
    {table(groups, '科目余额表', 'hidden xl:table')}
    <div className="hidden space-y-3 md:block xl:hidden">{table([0, 3], '科目余额表期初期末', '')}{table([1, ...(showCumulative ? [2] : [])], '科目余额表发生额', '')}</div>
    <div className="divide-y divide-slate-200 md:hidden dark:divide-neutral-700">{rows.map(item => <section key={item.account_code} className="py-3">
      <Link to={accountPath(item)} className="break-words text-sm font-semibold text-sky-700 hover:underline dark:text-[#67c6df]">{item.account_code} {item.account_name}</Link>
      {groups.map(group => <div key={group} className="mt-2 text-xs"><h3 className="font-medium">{balanceGroupLabels[group]}</h3><dl className="mt-1 grid grid-cols-2 gap-x-3">{['借方', '贷方'].map((side, index) => <div key={side} className="flex min-w-0 justify-between gap-2"><dt className="text-slate-500 dark:text-slate-400">{side}</dt><dd className="min-w-0 text-right"><LedgerAmount value={item[balanceAmountKeys[group * 2 + index]]} /></dd></div>)}</dl></div>)}
    </section>)}</div>
    {totals && <CompactLedgerTotals title="末级科目合计" className="md:hidden" labels={groups.flatMap(group => ['借方', '贷方'].map(side => `${balanceGroupLabels[group]}${side}`))} values={groups.flatMap(group => [totals[balanceAmountKeys[group * 2]], totals[balanceAmountKeys[group * 2 + 1]]])} />}
  </section>
}

export function AccountSummaryTable({ rows, totals }: {
  rows: ReturnType<typeof accountSummaryRows>
  totals: [number, number]
}) {
  return <section aria-label="科目汇总表正文" className="min-w-0">
    <table aria-label="科目汇总表" className="hidden w-full table-fixed border-collapse text-xs md:table">
      <colgroup><col style={{ width: '15%' }} /><col style={{ width: '35%' }} /><col style={{ width: '25%' }} /><col style={{ width: '25%' }} /></colgroup>
      <thead className={heading}><tr>{['科目编码', '科目名称', '借方金额', '贷方金额'].map(header => <th scope="col" key={header} className={`${border} text-left font-medium`}>{header}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.code} className="hover:bg-slate-50 dark:hover:bg-neutral-900/60"><td className={`${border} break-all font-mono`}><Link to={`/reports/general-ledger?account=${encodeURIComponent(row.code)}`} className="text-sky-700 hover:underline dark:text-[#67c6df]">{row.code}</Link></td><td className={`${border} break-words`} title={`${row.voucherCount} 张凭证`}>{row.name}</td>{row.values.slice(2).map((value, index) => <td key={index} className={`${border} text-right`}><LedgerAmount value={Number(value)} /></td>)}</tr>)}</tbody>
      <tfoot className={`${heading} font-semibold`}><tr><th scope="row" colSpan={2} className={`${border} text-left`}>合计</th>{totals.map((value, index) => <td key={index} className={`${border} text-right`}><LedgerAmount value={value} /></td>)}</tr></tfoot>
    </table>
    <div className="divide-y divide-slate-200 md:hidden dark:divide-neutral-700">{rows.map(row => <section key={row.code} className="py-3"><Link to={`/reports/general-ledger?account=${encodeURIComponent(row.code)}`} className="break-words text-sm font-semibold text-sky-700 dark:text-[#67c6df]">{row.code} {row.name}</Link><dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{['借方金额', '贷方金额'].map((label, index) => <div key={label}><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className="mt-1"><LedgerAmount value={Number(row.values[index + 2])} /></dd></div>)}</dl></section>)}</div>
    <CompactLedgerTotals className="md:hidden" labels={['借方金额', '贷方金额']} values={totals} />
  </section>
}

export function MultiColumnTable({ analysis }: { analysis: ReturnType<typeof multiColumnAnalysis> }) {
  const columns = [...analysis.columns.map(column => `${column.code === '__other' ? '' : `${column.code} `}${column.name}`), '借方合计', '贷方合计']
  const table = (indexes: number[], name: string, className: string) => <table aria-label={name} className={`w-full table-fixed border-collapse text-xs ${className}`}>
      <colgroup><col style={{ width: '12%' }} /><col style={{ width: '15%' }} /><col style={{ width: '23%' }} />{indexes.map(index => <col key={index} style={{ width: `${50 / indexes.length}%` }} />)}</colgroup>
      <thead className={heading}><tr>{['日期', '凭证字号', '摘要', ...indexes.map(index => columns[index])].map(header => <th scope="col" key={header} className={`${border} break-words text-left font-medium`}>{header}</th>)}</tr></thead>
      <tbody>{analysis.rows.map(row => <tr key={row.key} className="hover:bg-slate-50 dark:hover:bg-neutral-900/60"><td className={`${border} break-words`}>{row.date}</td><td className={`${border} break-words`}><Link to={`/vouchers/detail/${row.voucherId}`} className="text-sky-700 hover:underline dark:text-[#67c6df]">{row.voucher}</Link></td><td className={`${border} break-words`}>{row.summary}</td>{indexes.map(index => <td key={index} className={`${border} text-right`}><LedgerAmount value={[...row.amounts, row.debit, row.credit][index]} /></td>)}</tr>)}</tbody>
      <tfoot className={`${heading} font-semibold`}><tr><th scope="row" colSpan={3} className={`${border} text-left`}>合计</th>{indexes.map(index => <td key={index} className={`${border} text-right`}><LedgerAmount value={analysis.totals[index]} /></td>)}</tr></tfoot>
    </table>
  const parts = Array.from({ length: Math.max(1, Math.ceil(analysis.columns.length / 2)) }, (_, part) => [
    ...analysis.columns.map((_, index) => index).slice(part * 2, part * 2 + 2), columns.length - 2, columns.length - 1,
  ])
  return <section aria-label="多栏账正文" className="min-w-0">
    {table(columns.map((_, index) => index), '多栏账', 'hidden xl:table')}
    <div className="hidden space-y-3 lg:block xl:hidden">{parts.map((indexes, part) => <div key={part}>{table(indexes, `多栏账分析${part + 1}`, '')}</div>)}</div>
    <div className="divide-y divide-slate-200 lg:hidden dark:divide-neutral-700">{analysis.rows.map(row => <section key={row.key} className="py-3"><div className="flex flex-wrap justify-between gap-2 text-xs"><Link to={`/vouchers/detail/${row.voucherId}`} className="text-sky-700 hover:underline dark:text-[#67c6df]">{row.voucher}</Link><span>{row.date}</span></div><p className="mt-1 break-words text-sm">{row.summary}</p><dl className="mt-2 grid grid-cols-2 gap-3 text-xs">{[...row.amounts, row.debit, row.credit].map((value, index) => <div key={index} className="min-w-0"><dt className="break-words text-slate-500 dark:text-slate-400">{columns[index]}</dt><dd className="mt-1"><LedgerAmount value={value} /></dd></div>)}</dl></section>)}</div>
    <CompactLedgerTotals className="lg:hidden" labels={columns} values={analysis.totals} />
  </section>
}
