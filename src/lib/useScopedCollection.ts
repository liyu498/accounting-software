import { useCallback, useEffect, useRef, useState } from 'react'

type ScopeStamp = { key: string; revision: number }
export function useScopedCollection<T>(scope: string, read: () => Promise<T[]>, enabled = true) {
  const loader = useRef(read); loader.current = read
  const scopeRef = useRef<ScopeStamp>({ key: scope, revision: 0 })
  if (scopeRef.current.key !== scope) scopeRef.current = { key: scope, revision: scopeRef.current.revision + 1 }
  const mounted = useRef(true)
  const sequence = useRef(0)
  const [data, setData] = useState<T[]>([])
  const [loadedScope, setLoadedScope] = useState<ScopeStamp | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const captureScope = useCallback(() => scopeRef.current, [])
  const isCurrent = useCallback((expected: ScopeStamp) => mounted.current && expected?.key === scopeRef.current.key && expected.revision === scopeRef.current.revision, [])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; sequence.current += 1 } }, [])
  const refresh = useCallback(async () => {
    const request = ++sequence.current
    const expected = captureScope()
    const active = () => isCurrent(expected) && sequence.current === request
    setData([]); setLoadedScope(null); setError(null); setLoading(true)
    try {
      if (!enabled) return
      const rows = await loader.current()
      if (!Array.isArray(rows)) throw new Error('返回资料不是有效列表')
      if (active()) setData(rows)
    } catch (failure) { if (active()) setError(String(failure)) }
    finally { if (active()) { setLoading(false); setLoadedScope(expected) } }
  }, [captureScope, enabled, isCurrent, scope])
  useEffect(() => { void refresh() }, [refresh])
  const ready = enabled && !loading && !error && loadedScope !== null && isCurrent(loadedScope)
  return { rows: ready ? data : [], ready, loading, error, refresh, isCurrent, captureScope }
}
