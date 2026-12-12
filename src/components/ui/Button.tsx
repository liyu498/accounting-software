import React from 'react'
import { Loader2 } from 'lucide-react'
import { cn } from '../../lib/utils'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger'
  size?: 'xs' | 'sm' | 'md' | 'lg'
  loading?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'primary', size = 'md', loading, disabled, children, type = 'button', ...props }, ref) => {
    const baseStyles =
      'inline-flex items-center justify-center font-medium rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/40 focus-visible:ring-offset-1 disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap'

    const variants = {
      primary:
        'bg-[#145369] text-white hover:bg-[#0f4052] active:bg-[#0b303e] dark:bg-[#1e738e] dark:text-white dark:hover:bg-[#2487a6]',
      secondary:
        'bg-slate-100 text-slate-800 hover:bg-slate-200 active:bg-slate-300 dark:bg-[#1c2430] dark:text-slate-100 dark:hover:bg-[#253040]',
      outline:
        'border border-slate-300 bg-white text-slate-700 hover:border-[#145369] hover:bg-[#e9f3f6]/60 hover:text-[#145369] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:border-[#67c6df] dark:hover:bg-[#132b36] dark:hover:text-[#67c6df]',
      ghost:
        'text-slate-600 hover:bg-slate-100 hover:text-slate-900 active:bg-slate-200 dark:text-slate-300 dark:hover:bg-[#1c2430] dark:hover:text-white',
      danger:
        'border border-rose-300 bg-white text-rose-700 hover:bg-rose-50 dark:border-rose-900/70 dark:bg-[#141b23] dark:text-rose-300 dark:hover:bg-rose-950/40',
    }

    const sizes = {
      xs: 'h-7 px-2.5 text-xs gap-1',
      sm: 'h-8 px-3 text-xs gap-1.5',
      md: 'h-9 px-4 text-sm gap-2',
      lg: 'h-10 px-5 text-sm gap-2',
    }

    return (
      <button
        ref={ref}
        type={type}
        className={cn(baseStyles, variants[variant], sizes[size], className)}
        disabled={disabled || loading}
        {...props}
      >
        {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {children}
      </button>
    )
  },
)

Button.displayName = 'Button'

export { Button }
