import { Check, FilePlus2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { invoiceApi, type BankTransaction, type Invoice } from '../../lib/api'
import { batchScopeGuard, failureMessage, readRuleSources, type RuleBatchMode, type RuleScope, type RuleSource } from '../../lib/ruleBatchVoucher'
import { confirmAction } from '../ui/ConfirmDialog'
import { RuleBatchVoucherDialog, ruleBatchButton } from './RuleBatchVoucherDialog'

export type LedgerSelection<T> = { header: ReactNode; cell: (row: T) => ReactNode }
export function useLedgerSelection<T extends { id: string }>({
  key, rows, eligible, label, enabled,
}: { key: string; rows: T[]; eligible: (row: T) => boolean; label: (row: T) => string; enabled: boolean }) {
  const [selection, update] = useState({ key, ids: [] as string[] })
  const selectable = rows.filter(eligible)
  const selected = selection.key === key ? selectable.filter(row => selection.ids.includes(row.id)) : []
  const all = selectable.length > 0 && selectable.length === selected.length
  const header = <input type="checkbox" aria-label="全选本页可处理记录" checked={all} disabled={!enabled || !selectable.length}
    ref={node => { if (node) node.indeterminate = !all && selected.length > 0 }}
    onChange={event => update({ key, ids: event.target.checked ? selectable.map(row => row.id) : [] })} />
  const cell = (row: T) => eligible(row) ? <input type="checkbox" aria-label={`选择 ${label(row)}`} checked={selected.some(item => item.id === row.id)} disabled={!enabled}
    onChange={event => update({ key, ids: event.target.checked ? [...selected.map(item => item.id), row.id] : selected.filter(item => item.id !== row.id).map(item => item.id) })} /> : null
  return { selected, header, cell, clear: () => update({ key, ids: [] }) }
}

export function useLedgerRuleBatch<T extends RuleSource>({ mode, scope, rows, enabled, selectionKey, onNotice, refresh }: {
  mode: RuleBatchMode; scope: RuleScope; rows: T[]; enabled: boolean; selectionKey: string
  onNotice: (message: string) => void; refresh: () => Promise<void>
}) {
  const bank = mode === 'bank_transaction'
  const [opened, setOpened] = useState<{ context: string; rows: T[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const context = JSON.stringify([scope.companyId, scope.periodId, scope.endDate, mode])
  const latest = useRef({ enabled, context })
  latest.current = { enabled, context }
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { setOpened(null); setBusy(false) }, [context])
  const valid = () => mounted.current && latest.current.enabled && latest.current.context === context
  const eligible = (row: T) => !row.voucherId && (bank
    ? (row as BankTransaction).status !== '已生成凭证'
    : ['verified', 'pending'].includes((row as Invoice).status))
  const selection = useLedgerSelection({
    key: selectionKey, rows, eligible, enabled: enabled && !busy,
    label: row => bank ? (row as BankTransaction).serialNo : (row as Invoice).invoiceNo,
  })
  const selected = selection.selected
  const pending = bank ? [] : (selected as Invoice[]).filter(row => row.status === 'pending')
  const ruleCandidates = (selected.length ? selected : rows).filter(row => eligible(row) && (bank || (row as Invoice).status === 'verified'))

  async function review() {
    if (!enabled || busy || !pending.length || lock.current) return
    const active = batchScopeGuard(scope, valid)
    if (!active()) return
    lock.current = true
    const input = mode === 'input_invoice'
    try {
      if (!await confirmAction({
        title: '批量本地复核',
        message: `确认复核 ${pending.length} 张${input ? '进项' : '销项'}发票？仅作本地人工复核登记，非外部税局联网认证；不自动制证或过账。`,
      }) || !active()) return
      setBusy(true)
      const fresh = await readRuleSources(mode, scope) as Invoice[]
      if (!active()) return
      let passed = 0
      const failed: string[] = []
      for (const row of pending) {
        if (!active()) return
        const actual = fresh.find(item => item.id === row.id)
        if (!actual || actual.status !== 'pending' || actual.voucherId || JSON.stringify(actual) !== JSON.stringify(row)) {
          failed.push(row.invoiceNo + '：原票状态或内容已变化')
          continue
        }
        const result = input ? await invoiceApi.createTaxEvent(row.id, scope.companyId, {
          eventType: 'certification_review_passed', deductionPeriod: scope.period, deductibleTaxAmount: row.taxAmount,
          source: '批量本地人工复核', remarks: '仅本地复核，非外部税局联网认证。',
        }) : await invoiceApi.reviewOutput(row.id, scope.companyId)
        if (result.success) passed++
        else failed.push(`${row.invoiceNo}：${result.error || '复核失败'}`)
      }
      if (active()) {
        selection.clear(); onNotice(`批量本地复核：成功 ${passed} 张，失败 ${failed.length} 张。${failed.join('；')} 未向税务机关提交。`)
        await refresh()
      }
    } catch (error) {
      if (active()) onNotice('批量复核失败：' + failureMessage(error))
    } finally {
      lock.current = false
      if (mounted.current && latest.current.context === context) setBusy(false)
    }
  }
  const controls = <>
    {pending.length > 0 && <button type="button" className={ruleBatchButton} disabled={!enabled || busy} onClick={() => void review()}><Check aria-hidden="true" className="h-3.5 w-3.5" />批量复核（{pending.length}）</button>}
    <button type="button" className={ruleBatchButton} disabled={!enabled || busy || !ruleCandidates.length}
      title={!ruleCandidates.length ? bank ? '本页没有未关联凭证的流水' : '请选择已复核且未关联凭证的发票' : undefined}
      onClick={() => setOpened({ context, rows: ruleCandidates })}><FilePlus2 aria-hidden="true" className="h-3.5 w-3.5" />规则制证</button>
  </>
  const dialog = opened?.context === context && <RuleBatchVoucherDialog mode={mode} scope={scope} sources={opened.rows} isCurrent={valid}
    onClose={() => setOpened(null)} onComplete={message => { setOpened(null); selection.clear(); onNotice(message); void refresh() }} />
  return { selection, controls, dialog }
}
