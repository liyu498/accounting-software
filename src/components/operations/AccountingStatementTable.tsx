import type { AccountingHeaderGroup, AccountingReportLayout } from '../../lib/accountingReportExport'

export type StatementLineStyle = { level: number; total: boolean }
type Cell = string | number
type Props = {
  title: string
  headers: string[]
  rows: Cell[][]
  layout: AccountingReportLayout
  headerGroups?: AccountingHeaderGroup[]
  lineStyles?: Record<string, StatementLineStyle>
  keyword?: string
}

const amountFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
function displayCell(value: Cell) {
  return typeof value === 'number' ? amountFormat.format(value) : value
}

export function AccountingStatementTable({ title, headers, rows, layout, headerGroups = [], lineStyles = {}, keyword = '' }: Props) {
  const dual = layout === 'balance_sheet_dual'
  const query = keyword.trim().toLocaleLowerCase()
  const filtered = query ? rows.filter(row => row.some(value => String(value).toLocaleLowerCase().includes(query))) : rows
  const styleFor = (row: Cell[], index: number) => lineStyles[String(row[(dual && index >= 4 ? 4 : 0) + 1])] || { level: 1, total: false }
  const groupsFor = (indexes: number[]) => headerGroups.filter(group => indexes.includes(group.startColumn) && indexes.includes(group.endColumn))
  const table = (indexes: number[], label: string, className: string) => {
    const groups = groupsFor(indexes)
    const groupedIndexes = new Set(groups.flatMap(group => Array.from({ length: group.endColumn - group.startColumn + 1 }, (_, i) => i + group.startColumn)))
    const nameWidth = dual ? (indexes.length === 8 ? 21 : 42) : headers.length <= 4 ? 52 : 30
    const numberWidth = dual ? (indexes.length === 8 ? 5 : 10) : 7
    const amountWidth = dual ? (indexes.length === 8 ? 12 : 24) : (100 - nameWidth - numberWidth) / (headers.length - 2)
    return <table aria-label={label} className={`w-full table-fixed border-collapse text-xs ${className}`}>
      <colgroup>{indexes.map(index => <col key={index} style={{ width: `${index === 0 || (dual && index === 4) ? nameWidth : index === 1 || (dual && index === 5) ? numberWidth : amountWidth}%` }} />)}</colgroup>
      <thead className="bg-slate-50 text-slate-700 dark:bg-[#18202a] dark:text-slate-200">
        <tr>{indexes.map(index => {
          const group = groups.find(item => item.startColumn === index)
          if (group) return <th key={index} scope="colgroup" colSpan={group.endColumn - group.startColumn + 1} className="border border-slate-200 px-2 py-2 text-center font-medium dark:border-[#2e3a4a]">{group.label}</th>
          if (groupedIndexes.has(index)) return null
          return <th key={index} scope="col" rowSpan={groups.length ? 2 : 1} className="break-words border border-slate-200 px-2 py-2 text-center font-medium dark:border-[#2e3a4a]">{headers[index]}</th>
        })}</tr>
        {groups.length > 0 && <tr>{indexes.filter(index => groupedIndexes.has(index)).map(index => <th key={index} scope="col" className="break-words border border-slate-200 px-2 py-2 text-center font-medium dark:border-[#2e3a4a]">{headers[index]}</th>)}</tr>}
      </thead>
      <tbody>{filtered.map((row, rowIndex) => <tr key={rowIndex} className="hover:bg-slate-50 dark:hover:bg-neutral-900/60">
        {indexes.map(index => {
          const value = row[index] ?? ''
          const name = index === 0 || (dual && index === 4)
          const line = index === 1 || (dual && index === 5)
          const style = styleFor(row, index)
          return <td key={index} className={`break-words border border-slate-200 px-2 py-2 dark:border-[#2e3a4a] ${name ? 'text-left' : line ? 'text-center text-slate-500 dark:text-slate-400' : 'text-right tabular-nums'} ${style.total ? 'bg-slate-50 font-semibold dark:bg-[#18202a]' : ''} ${typeof value === 'number' && value < 0 ? 'text-red-600 dark:text-red-400' : ''}`} style={name ? { paddingLeft: `${8 + Math.max(0, Math.min(style.level - 1, 5)) * 12}px` } : undefined}>{displayCell(value)}</td>
        })}
      </tr>)}</tbody>
    </table>
  }
  const mobileLines = (indexes: number[], label: string) => <section aria-label={label} className="min-w-0">
    {dual && <h3 className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold dark:border-[#2e3a4a] dark:bg-[#18202a]">{headers[indexes[0]]}</h3>}
    {filtered.filter(row => row[indexes[0]] !== '').map((row, rowIndex) => {
      const style = styleFor(row, indexes[0])
      return <div key={rowIndex} className={`border-b border-slate-200 px-3 py-2 dark:border-[#2e3a4a] ${style.total ? 'bg-slate-50 font-semibold dark:bg-[#18202a]' : ''}`}>
        <div className="flex items-start justify-between gap-3 text-sm"><span className="min-w-0 break-words" style={{ paddingLeft: `${Math.max(0, Math.min(style.level - 1, 5)) * 8}px` }}>{row[indexes[0]]}</span><span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">{row[indexes[1]]}</span></div>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">{indexes.slice(2).map(index => {
          const group = headerGroups.find(item => index >= item.startColumn && index <= item.endColumn)
          return <div key={index} className="min-w-0"><dt className="break-words text-slate-500 dark:text-slate-400">{group ? `${group.label} · ` : ''}{headers[index]}</dt><dd className={`mt-0.5 break-words tabular-nums ${typeof row[index] === 'number' && row[index] < 0 ? 'text-red-600 dark:text-red-400' : ''}`}>{displayCell(row[index] ?? '')}</dd></div>
        })}</dl>
      </div>
    })}
  </section>
  return <section aria-label={`${title}正文`} className="min-w-0">
    {table(headers.map((_, index) => index), title, dual ? 'hidden xl:table' : 'hidden md:table')}
    {dual && <div className="hidden space-y-4 md:block xl:hidden">{table([0, 1, 2, 3], `${title}资产部分`, '')}{table([4, 5, 6, 7], `${title}负债及权益部分`, '')}</div>}
    <div className="md:hidden">{dual ? <>{mobileLines([0, 1, 2, 3], '资产部分')}{mobileLines([4, 5, 6, 7], '负债及权益部分')}</> : mobileLines(headers.map((_, index) => index), title)}</div>
    {filtered.length === 0 && <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">{query ? '无匹配的报表项目' : '当前范围没有可展示的报表项目'}</p>}
  </section>
}
