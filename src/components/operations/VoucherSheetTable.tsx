import type { ReactNode } from 'react'
import { toChineseCurrencyUppercase } from '../../lib/voucherEntryWorkflow.js'
import { VoucherMoneyGrid } from './VoucherAmountCell'

const money = (amount: number) =>
  new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 2 }).format(amount)

export function VoucherSheetTable({
  children,
  debit,
  credit,
  actions = true,
}: {
  children: ReactNode
  debit: number
  credit: number
  actions?: boolean
}) {
  return (
    <table
      aria-label="凭证分录"
      className="w-full table-fixed border border-slate-300 text-left text-xs dark:border-[#344254]"
    >
      <colgroup>
        <col className="w-[5%]" />
        <col className={actions ? 'w-[23%]' : 'w-[25%]'} />
        <col className="w-[28%]" />
        <col className="w-[21%]" />
        <col className="w-[21%]" />
        {actions && <col className="w-[2%]" />}
      </colgroup>
      <thead className="bg-slate-50/90 text-slate-700 dark:bg-[#18202a] dark:text-slate-200">
        <tr className="border-b border-slate-300 dark:border-[#344254]">
          <th rowSpan={2} scope="col" className="border-r border-slate-300 text-center font-semibold dark:border-[#344254]">
            #
          </th>
          <th rowSpan={2} scope="col" className="border-r border-slate-300 px-3 text-center font-semibold dark:border-[#344254]">
            摘要
          </th>
          <th rowSpan={2} scope="col" className="border-r border-slate-300 px-3 text-center font-semibold dark:border-[#344254]">
            会计科目
          </th>
          <th scope="col" className="h-7 border-r border-slate-300 text-center font-semibold dark:border-[#344254]">
            借方金额
          </th>
          <th scope="col" className="h-7 text-center font-semibold">
            贷方金额
          </th>
          {actions && (
            <th rowSpan={2} scope="col" className="border-l border-slate-200 dark:border-[#26303d]">
              <span className="sr-only">操作</span>
            </th>
          )}
        </tr>
        <tr className="h-7 border-b border-slate-300 dark:border-[#344254]">
          <th className="border-r border-slate-300 font-normal dark:border-[#344254]">
            <VoucherMoneyGrid heading />
          </th>
          <th className="font-normal">
            <VoucherMoneyGrid heading />
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-200 dark:divide-[#26303d]">{children}</tbody>
      <tfoot className="border-t-2 border-slate-300 bg-slate-50/70 dark:border-[#344254] dark:bg-[#18202a]">
        <tr className="h-11">
          <td colSpan={3} className="px-3 text-xs font-medium text-slate-700 dark:text-slate-200">
            合计：<span className="font-semibold text-slate-900 dark:text-slate-100">{toChineseCurrencyUppercase(debit)}</span>
          </td>
          <td className="border-x border-slate-300 px-2.5 text-right font-mono text-sm font-semibold tabular-nums dark:border-[#344254]">
            <span className={debit < 0 ? 'text-rose-700 dark:text-rose-300' : 'text-slate-900 dark:text-slate-100'}>
              {money(debit)}
            </span>
          </td>
          <td className="px-2.5 text-right font-mono text-sm font-semibold tabular-nums">
            <span className={credit < 0 ? 'text-rose-700 dark:text-rose-300' : 'text-slate-900 dark:text-slate-100'}>
              {money(credit)}
            </span>
          </td>
          {actions && <td className="border-l border-slate-200 dark:border-[#26303d]" />}
        </tr>
      </tfoot>
    </table>
  )
}

export function VoucherReadOnlyAmount({ value }: { value?: number }) {
  return (
    <div className="relative" title={value === undefined ? undefined : money(value)}>
      <span className={`sr-only ${value !== undefined && value < 0 ? 'text-rose-700 dark:text-rose-300' : ''}`}>
        {value === undefined ? '' : money(value)}
      </span>
      {value !== undefined && value < 0 && (
        <span aria-hidden="true" className="absolute left-1 top-0.5 text-xs text-rose-700 dark:text-rose-300">
          -
        </span>
      )}
      <VoucherMoneyGrid amount={value === undefined ? '' : String(value)} />
    </div>
  )
}
