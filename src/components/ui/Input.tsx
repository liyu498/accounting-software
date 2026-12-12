import React from 'react'
import { cn } from '../../lib/utils'

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: string
  error?: string
  hint?: string
  size?: 'sm' | 'md' | 'lg'
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, label, error, hint, id, size = 'md', ...props }, ref) => {
    const inputId = id || label?.toLowerCase().replace(/\s+/g, '-')
    const sizeClasses: Record<'sm' | 'md' | 'lg', string> = {
      sm: 'h-7 px-2 text-xs',
      md: 'h-8 px-2.5 text-sm',
      lg: 'h-10 px-3 text-sm',
    }

    return (
      <div className="flex flex-col gap-1">
        {label && (
          <label
            htmlFor={inputId}
            className="text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          className={cn(
            'rounded-md border border-slate-300 bg-white text-slate-900 placeholder:text-slate-400',
            'transition-colors focus:outline-none focus:border-[#145369] focus:ring-2 focus:ring-[#145369]/15',
            'disabled:bg-slate-50 disabled:text-slate-500 disabled:cursor-not-allowed',
            'dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-[#67c6df] dark:focus:ring-[#67c6df]/20',
            error && 'border-rose-500 focus:ring-rose-500/20 focus:border-rose-500',
            sizeClasses[size],
            className,
          )}
          {...props}
        />
        {error && <span className="text-xs text-rose-600 dark:text-rose-400">{error}</span>}
        {hint && !error && <span className="text-xs text-slate-500 dark:text-slate-400">{hint}</span>}
      </div>
    )
  },
)

Input.displayName = 'Input'

export { Input }
