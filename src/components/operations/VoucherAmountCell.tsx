import { useState, type KeyboardEvent } from 'react'
import { evaluateVoucherAmount, negateVoucherAmount } from '../../lib/voucherAmountExpression.js'

export const voucherMoneyUnits = ['百', '十', '亿', '千', '百', '十', '万', '千', '百', '十', '元', '角', '分']

export function VoucherMoneyGrid({ amount = '', heading = false }: { amount?: string; heading?: boolean }) {
  let digits = ''
  try {
    digits = amount ? evaluateVoucherAmount(amount).replace(/[-.]/g, '').padStart(3, '0') : ''
  } catch {
    /* Keep invalid expressions in the input, not in the money grid. */
  }
  return (
    <span
      aria-hidden="true"
      className={`voucher-money-grid grid grid-cols-[repeat(13,minmax(0,1fr))] ${
        heading ? 'h-7 text-[10px] font-medium text-slate-500 dark:text-slate-400' : 'h-12 font-mono text-sm tabular-nums'
      } ${Number(amount) < 0 ? 'text-rose-700 dark:text-rose-300' : 'text-slate-900 dark:text-slate-100'}`}
    >
      {voucherMoneyUnits.map((unit, index) => {
        const borderClass =
          index === 11
            ? 'border-rose-400/80 dark:border-rose-700/80'
            : [2, 6, 9].includes(index)
              ? 'border-emerald-500/65 dark:border-emerald-700/75'
              : 'border-slate-200 dark:border-[#26303d]'
        return (
          <span key={index} className={`flex min-w-0 items-center justify-center border-l ${borderClass}`}>
            {heading ? unit : digits[digits.length - 13 + index] || ''}
          </span>
        )
      })}
    </span>
  )
}

export function VoucherAmountCell({
  value,
  label,
  onChange,
  onBalance,
  onSwap,
  onNegate,
}: {
  value: string
  label: string
  onChange: (value: string) => void
  onBalance: () => void
  onSwap: () => void
  onNegate?: () => void
}) {
  const [error, setError] = useState('')
  const commit = () => {
    try {
      const result = evaluateVoucherAmount(value)
      setError('')
      onChange(result)
      return true
    } catch (reason) {
      setError(String(reason instanceof Error ? reason.message : reason))
      return false
    }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === '=') {
      event.preventDefault()
      onBalance()
      setError('')
    }
    if (event.key === '~') {
      event.preventDefault()
      try {
        if (onNegate) onNegate()
        else onChange(negateVoucherAmount(value))
        setError('')
      } catch {
        commit()
      }
    }
    if (event.key === ' ') {
      event.preventDefault()
      if (commit()) onSwap()
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      if (!commit()) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
  }
  return (
    <div className="voucher-amount-cell relative h-12 min-w-0 focus-within:z-10">
      <div className="pointer-events-none absolute inset-0">
        <VoucherMoneyGrid amount={value} />
      </div>
      {value.trim().startsWith('-') && (
        <span aria-hidden="true" className="pointer-events-none absolute left-1 top-0.5 text-xs text-rose-600 dark:text-rose-300">
          −
        </span>
      )}
      <input
        aria-label={label}
        aria-invalid={Boolean(error)}
        title={error || '输入金额或四则算式'}
        value={value}
        onChange={(event) => {
          setError('')
          onChange(event.target.value)
        }}
        onBlur={commit}
        onKeyDown={onKeyDown}
        placeholder=""
        className={`voucher-amount-input absolute inset-0 h-full w-full min-w-0 bg-transparent px-2 text-right font-mono text-sm text-transparent caret-[#145369] outline-none focus:bg-white focus:text-slate-900 focus:ring-2 focus:ring-inset focus:ring-[#145369] dark:caret-[#67c6df] dark:focus:bg-[#141b23] dark:focus:text-white dark:focus:ring-[#67c6df] ${
          Number(value) < 0 ? 'voucher-red-amount' : ''
        } ${error ? 'ring-2 ring-inset ring-rose-500' : ''}`}
      />
      {error && (
        <span
          role="alert"
          className="absolute right-0 top-full z-20 max-w-64 rounded border border-rose-300 bg-rose-50 px-2 py-1 text-xs text-rose-800 shadow-card dark:border-rose-800 dark:bg-[#1a232e] dark:text-rose-300"
        >
          {error}
        </span>
      )}
    </div>
  )
}
