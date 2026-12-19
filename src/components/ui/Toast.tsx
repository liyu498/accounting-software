import React, { createContext, useContext, useState, useCallback } from 'react'
import { X, CheckCircle, AlertCircle, Info, AlertTriangle } from 'lucide-react'
import { cn } from '../../lib/utils'

type ToastType = 'success' | 'error' | 'info' | 'warning'

interface Toast {
  id: string
  message: string
  type: ToastType
  duration?: number
}

interface ToastContextValue {
  toasts: Toast[]
  addToast: (message: string, type?: ToastType, duration?: number) => void
  removeToast: (id: string) => void
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined)

export function useToast() {
  const context = useContext(ToastContext)
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider')
  }
  return context
}

interface ToastProviderProps {
  children: React.ReactNode
}

export function ToastProvider({ children }: ToastProviderProps) {
  const [toasts, setToasts] = useState<Toast[]>([])

  const addToast = useCallback((message: string, type: ToastType = 'info', duration: number = 3000) => {
    const id = Math.random().toString(36).substring(2, 9)
    setToasts((prev) => [...prev, { id, message, type, duration }])

    if (duration > 0) {
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id))
      }, duration)
    }
  }, [])

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  return (
    <ToastContext.Provider value={{ toasts, addToast, removeToast }}>
      {children}
      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </ToastContext.Provider>
  )
}

interface ToastContainerProps {
  toasts: Toast[]
  onRemove: (id: string) => void
}

function ToastContainer({ toasts, onRemove }: ToastContainerProps) {
  if (toasts.length === 0) return null

  return (
    <div className="fixed inset-x-4 bottom-4 z-50 flex flex-col gap-2 sm:left-auto sm:w-full sm:max-w-sm">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onRemove={onRemove} />
      ))}
    </div>
  )
}

interface ToastItemProps {
  toast: Toast
  onRemove: (id: string) => void
}

const toastIcons: Record<ToastType, React.ReactNode> = {
  success: <CheckCircle aria-hidden className="h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-300" />,
  error: <AlertCircle aria-hidden className="h-5 w-5 shrink-0 text-rose-700 dark:text-rose-300" />,
  info: <Info aria-hidden className="h-5 w-5 shrink-0 text-[#145369] dark:text-[#67c6df]" />,
  warning: <AlertTriangle aria-hidden className="h-5 w-5 shrink-0 text-amber-800 dark:text-amber-300" />,
}

const toastStyles: Record<ToastType, string> = {
  success: 'bg-emerald-50 border-emerald-200 dark:bg-[#141b23] dark:border-emerald-800',
  error: 'bg-rose-50 border-rose-200 dark:bg-[#141b23] dark:border-rose-800',
  info: 'bg-[#e9f3f6] border-[#b7d5df] dark:bg-[#132b36] dark:border-[#265363]',
  warning: 'bg-amber-50 border-amber-200 dark:bg-[#141b23] dark:border-amber-800',
}

function ToastItem({ toast, onRemove }: ToastItemProps) {
  return (
    <div
      className={cn(
        'flex items-start gap-3 p-4 rounded-lg border shadow-lg animate-slide-in',
        toastStyles[toast.type]
      )}
    >
      {toastIcons[toast.type]}
      <p role={toast.type === 'error' ? 'alert' : 'status'} className="min-w-0 flex-1 text-sm text-slate-800 [overflow-wrap:anywhere] dark:text-slate-100">{toast.message}</p>
      <button
        type="button"
        onClick={() => onRemove(toast.id)}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white"
        aria-label="关闭提示"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  )
}

// Convenience hooks for common toast types
export function useSuccessToast() {
  const { addToast } = useToast()
  return useCallback(
    (message: string, duration?: number) => addToast(message, 'success', duration),
    [addToast]
  )
}

export function useErrorToast() {
  const { addToast } = useToast()
  return useCallback(
    (message: string, duration?: number) => addToast(message, 'error', duration),
    [addToast]
  )
}

export function useInfoToast() {
  const { addToast } = useToast()
  return useCallback(
    (message: string, duration?: number) => addToast(message, 'info', duration),
    [addToast]
  )
}

export function useWarningToast() {
  const { addToast } = useToast()
  return useCallback(
    (message: string, duration?: number) => addToast(message, 'warning', duration),
    [addToast]
  )
}
