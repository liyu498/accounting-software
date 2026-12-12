import { Link } from 'react-router-dom'
import { generalLedgerHeaders, type GeneralLedgerGroup } from '../../lib/ledgerPresentation'

const numberFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const number = (value: number | null) => value === null ? '' : numberFormat.format(value)
const amountClass = (value: number | null) => `break-words text-right tabular-nums ${value !== null && value < 0 ? 'text-red-600 dark:text-red-400' : ''}`

export function GeneralLedgerTable({ groups }: { groups: GeneralLedgerGroup[] }) {
  const border = 'border border-slate-200 px-2 py-2 dark:border-[#2e3a4a]'
  const accountLink = (group: GeneralLedgerGroup, withCode = false) => group.canOpenDetail
    ? <Link to={`/reports/subsidiary-ledger?account=${encodeURIComponent(group.code)}`} className="text-sky-700 hover:underline dark:text-[#67c6df]">{withCode ? `${group.code} ` : ''}{group.name}</Link>
    : <span>{withCode ? `${group.code} ` : ''}{group.name}</span>
  return <section aria-label="总账正文" className="min-w-0">
    <table aria-label="总账" className="hidden w-full table-fixed border-collapse text-xs lg:table">
      <colgroup>{[8, 18, 10, 15, 15, 15, 5, 14].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
      <thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{generalLedgerHeaders.map(header => <th key={header} scope="col" className={`${border} break-words text-center font-medium`}>{header}</th>)}</tr></thead>
      <tbody>{groups.flatMap(group => group.lines.map((line, index) => <tr key={`${group.period}-${group.code}-${index}`} className={index === 2 ? 'bg-slate-50 dark:bg-[#18202a]' : 'hover:bg-slate-50 dark:hover:bg-neutral-900/50'}>
        {index === 0 && <><td rowSpan={3} className={`${border} align-top font-mono`}>{group.code}</td><td rowSpan={3} className={`${border} break-words align-top`}>{accountLink(group)}</td><td rowSpan={3} className={`${border} whitespace-nowrap align-top`}>{group.period}</td></>}
        <td className={border}>{line.summary}</td><td className={`${border} ${amountClass(line.debit)}`}>{number(line.debit)}</td><td className={`${border} ${amountClass(line.credit)}`}>{number(line.credit)}</td><td className={`${border} text-center`}>{line.direction}</td><td className={`${border} ${amountClass(line.balance)}`}>{number(line.balance)}</td>
      </tr>))}</tbody>
    </table>
    <div className="divide-y divide-slate-200 lg:hidden dark:divide-neutral-700">{groups.map(group => <section key={`${group.period}-${group.code}`} className="min-w-0 py-3">
      <div className="flex items-start justify-between gap-2"><div className="min-w-0 break-words text-sm font-semibold">{accountLink(group, true)}</div><span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">{group.period}</span></div>
      {group.lines.map(line => <div key={line.summary} className="mt-3 text-xs"><div className="flex justify-between gap-2 font-medium"><span>{line.summary}</span><span>{line.direction} {number(line.balance)}</span></div>{line.debit !== null && <dl className="mt-1 grid grid-cols-2 gap-2"><div className="flex min-w-0 justify-between gap-2"><dt className="text-slate-500 dark:text-slate-400">借方</dt><dd className={amountClass(line.debit)}>{number(line.debit)}</dd></div><div className="flex min-w-0 justify-between gap-2"><dt className="text-slate-500 dark:text-slate-400">贷方</dt><dd className={amountClass(line.credit)}>{number(line.credit)}</dd></div></dl>}</div>)}
    </section>)}</div>
  </section>
}
