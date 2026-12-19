import { Download, Upload } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { automationApi, bankTransactionApi, invoiceApi, type Invoice } from '../../lib/api'
import { recordAuditLog } from '../../lib/exportJobs'
import { validateScopedIds } from '../../lib/financialSourceValidation.js'
import { fileChecksum, formatLocalFileSize, recordLocalImportJob, updateLocalImportJobCommit, type LocalImportFailure } from '../../lib/localFileRegistry'
import { batchImportFields, batchImportTemplate, invoiceImportKey, prepareImportTable, previewStructuredImport, readStructuredImportFile } from '../../lib/structuredBatchImportWorkflow.js'
import { isTauri } from '../../lib/tauri'
import { exportRowsToXlsx } from '../../lib/xlsxExport'
import { useAuthStore } from '../../stores/authStore'
import { useCompanyStore } from '../../stores/companyStore'
import type { CompanyAccount } from '../../stores/companyAccountStore'
import { usePeriodStore } from '../../stores/periodStore'
import { confirmAction } from '../ui/ConfirmDialog'
import { DocumentDialog } from './DocumentDialog'

type Mode = 'output_invoice' | 'input_invoice' | 'bank_transaction'
type Props = {
  mode: Mode
  companyId: string
  periodId: string
  periodLabel: string
  accounts?: CompanyAccount[]
  existingSerials?: string[]
  isCurrent: () => boolean
  onClose: () => void
  onComplete: (notice: string) => void
}
type LoadedFile = { file: File; encoding: string; checksum: string; table: ReturnType<typeof prepareImportTable> }
const names: Record<Mode, string> = { output_invoice: '销项发票', input_invoice: '进项发票', bank_transaction: '银行流水' }
const tool = 'inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#18202a]'
const select = 'mt-1 h-8 w-full min-w-0 rounded-md border bg-white px-2 text-xs text-slate-900 dark:bg-[#0e131a] dark:text-slate-100'
const border = 'border-slate-300 dark:border-[#344254]'
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

export function BatchImportButton({ onClick, disabled, title }: { onClick: () => void; disabled: boolean; title?: string }) {
  return <button type="button" className={tool} disabled={disabled} onClick={onClick} title={title}><Upload aria-hidden="true" className="h-3.5 w-3.5" />批量导入</button>
}

export function StructuredBatchImportDialog({ mode, companyId, periodId, periodLabel, accounts, existingSerials, isCurrent, onClose, onComplete }: Props) {
  const bank = mode === 'bank_transaction'
  const invoiceType = mode === 'input_invoice' ? 'input' : 'output'
  const moduleName = names[mode]
  const [loaded, setLoaded] = useState<LoadedFile | null>(null)
  const [mapping, setMapping] = useState<Record<string, number>>({})
  const [accountId, setAccountId] = useState(accounts?.length === 1 ? accounts[0].id : '')
  const [pastInput, setPastInput] = useState(false)
  const [generateSerials, setGenerateSerials] = useState(false)
  const [skipErrors, setSkipErrors] = useState(false)
  const [filter, setFilter] = useState('all')
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [knownInvoices, setKnownInvoices] = useState<Invoice[] | null>(null)
  const [lookupError, setLookupError] = useState('')
  const [lookupAttempt, setLookupAttempt] = useState(0)
  const upload = useRef<HTMLInputElement>(null)
  const alive = useRef(false)
  const invalidated = useRef(false)
  const submitting = useRef(false)
  const readSequence = useRef(0)
  const currentProps = useRef({ isCurrent, accounts })
  currentProps.current = { isCurrent, accounts }
  const scope = useRef({
    actorId: useAuthStore.getState().user?.id,
    selectedCompanyId: useCompanyStore.getState().selectedCompanyId,
    periodId: usePeriodStore.getState().currentPeriodId,
    url: window.location.href,
  })
  const sameActor = () => useAuthStore.getState().user?.id === scope.current.actorId
  const scopeMatches = () => sameActor()
    && useCompanyStore.getState().selectedCompanyId === scope.current.selectedCompanyId
    && usePeriodStore.getState().currentPeriodId === scope.current.periodId
    && usePeriodStore.getState().periods.some(period => period.id === periodId && period.company_id === companyId && period.status === 'open')
    && window.location.href === scope.current.url
  const active = () => alive.current && !invalidated.current && scopeMatches() && currentProps.current.isCurrent()
  useLayoutEffect(() => {
    alive.current = true
    const invalidate = () => {
      if (!scopeMatches()) {
        invalidated.current = true
        onClose()
      }
    }
    const stops = [useAuthStore.subscribe(invalidate), useCompanyStore.subscribe(invalidate), usePeriodStore.subscribe(invalidate)]
    return () => { alive.current = false; readSequence.current++; stops.forEach(stop => stop()) }
  }, [companyId, periodId, onClose])

  async function fetchExistingInvoices() {
    const result = await invoiceApi.getAll(companyId, invoiceType)
    if (!result.success) throw Error(result.error || '无法读取账套发票重号资料')
    const rows: Invoice[] = validateScopedIds(result.data, companyId)
    if (rows.some(invoice => invoice.invoiceType !== invoiceType || !invoice.invoiceNo.trim())) throw Error('发票重号资料与导入类型不一致')
    return rows
  }
  useEffect(() => {
    if (bank) return
    let cancelled = false
    void fetchExistingInvoices().then(rows => {
      if (!cancelled && active()) setKnownInvoices(rows)
    }).catch(error => {
      if (!cancelled && active()) setLookupError(messageOf(error))
    })
    return () => { cancelled = true }
  }, [bank, companyId, invoiceType, lookupAttempt])

  const selectedAccount = accounts?.find(account => account.id === accountId)
  const fields = batchImportFields[mode]
  const preview = useMemo(() => loaded ? previewStructuredImport(loaded.table, mapping, {
    mode, periodLabel, allowPastInput: pastInput, generateSerials, checksum: loaded.checksum,
    existingInvoices: knownInvoices ?? [], existingSerials: existingSerials ?? [],
  }) : null, [loaded, mapping, mode, periodLabel, pastInput, generateSerials, knownInvoices, existingSerials])
  const readyCount = preview?.ready.length || 0
  const canWrite = !busy && !reading && (bank ? Boolean(selectedAccount) : knownInvoices !== null)
    && !!preview && preview.missing.length === 0 && readyCount > 0 && (!preview.errorCount || skipErrors)
  const shown = preview?.rows.filter(row => filter === 'all' || (filter === 'ready' ? row.status === 'ready' : row.status !== 'ready')).slice(0, 50) ?? []

  async function read(file: File) {
    const request = ++readSequence.current
    setReading(true); setLoaded(null); setError(''); setSkipErrors(false); setFilter('all'); setGenerateSerials(false)
    try {
      const decoded = await readStructuredImportFile(file)
      const table = prepareImportTable(decoded.rows, mode)
      const checksum = await fileChecksum(file)
      if (request !== readSequence.current || !active()) return
      setMapping(table.mapping); setLoaded({ file, table, encoding: decoded.encoding, checksum })
    } catch (error) {
      if (request === readSequence.current && active()) setError(`读取文件失败：${messageOf(error)}`)
    } finally {
      if (request === readSequence.current && active()) setReading(false)
    }
  }

  async function downloadTemplate() {
    if (!active()) return
    setError('')
    try {
      const sheetRows = batchImportTemplate(mode, periodLabel)
      await exportRowsToXlsx({ sheetRows, sheetName: moduleName, fileName: moduleName + '导入模板.xlsx', columnWidths: sheetRows[0].map(() => ({ wch: 20 })), stickyRowsCount: 1 })
    } catch (error) {
      if (active()) setError(`无法下载模板：${messageOf(error)}`)
    }
  }

  async function commit() {
    if (!loaded || !preview || !canWrite || !active() || submitting.current) return
    submitting.current = true
    let registered = false
    let written = 0
    let duplicates = preview.duplicateCount
    const failures: LocalImportFailure[] = preview.rows.filter(row => row.status === 'error')
      .map(row => ({ rowNumber: row.rowNumber, message: row.message.slice(0, 240) }))
    try {
      if (!await confirmAction({
        title: '确认批量导入',
        message: `将 ${readyCount} 条${moduleName}写入当前账套 ${periodLabel} 的本地${bank ? '待匹配' : mode === 'input_invoice' ? '待认证' : '待复核'}台账。${failures.length ? `跳过 ${failures.length} 条错误行。` : ''}\n不自动认证、不自动生成凭证或过账、不连接外部系统。`,
        confirmLabel: '确认写入',
      }) || !active()) return
      setBusy(true); setProgress(0); setError('')
      const freshKeys = bank ? null : new Set((await fetchExistingInvoices()).map(invoice => invoiceImportKey(invoice.invoiceCode, invoice.invoiceNo)))
      if (!active()) return
      const job = await recordLocalImportJob({
        companyId, period: periodLabel, moduleName, operation: '智能列映射批量导入', file: loaded.file,
        prepared: { checksum: loaded.checksum, headers: loaded.table.headers, rows: loaded.table.data }, isCurrent: active,
      })
      if (!job) throw Error('无法登记导入批次，未写入任何业务记录')
      registered = true
      for (let i = 0; i < preview.ready.length; i++) {
        const row = preview.ready[i]
        if (!active() || (bank && !currentProps.current.accounts?.some(account => account.id === accountId))) {
          for (const skipped of preview.ready.slice(i)) {
            failures.push({ rowNumber: skipped.rowNumber, message: '操作范围或目标银行账户已变化，未写入' })
          }
          break
        }
        try {
          const record = row.record
          if (bank) {
            const result = await bankTransactionApi.createBankTransaction({
              ...record, companyId, period: periodLabel, accountName: selectedAccount.account_name, companyAccountId: selectedAccount.id,
            })
            if (!result.success) throw Error(result.error?.replace(/^Error: /, '') || '写入银行流水失败')
            written++
          } else {
            const key = invoiceImportKey(record.invoiceCode, record.invoiceNo)
            if (freshKeys.has(key)) duplicates++
            else {
              const result = await invoiceApi.create({ ...record, companyId, periodId })
              if (!result.success) throw Error(result.error || '写入发票失败')
              written++
              freshKeys.add(key)
            }
          }
        } catch (error) {
          failures.push({ rowNumber: row.rowNumber, message: messageOf(error).slice(0, 240) })
        }
        if (active()) setProgress(i + 1)
      }
      const summary = `批量导入完成：成功 ${written} 条，重复跳过 ${duplicates} 条，失败 ${failures.length} 条。可在「导入历史」查看批次留痕。`
      // A partially written batch still needs a receipt in its original scope.
      if (!sameActor()) return
      const warnings: string[] = []
      try {
        const updated = await updateLocalImportJobCommit(job.id, companyId, written, failures.length, failures, duplicates)
        if (!updated) throw Error('批次回执未保存')
      } catch (error) {
        warnings.push(`导入历史更新失败：${messageOf(error)}。`)
      }
      if (!sameActor()) return
      try {
        if (isTauri) {
          const audit = await automationApi.writeOperationAuditLog({
            companyId, moduleName, action: '智能列映射批量导入', objectRef: job.id,
            result: written ? 'success' : 'failed',
            detail: `${periodLabel} · ${loaded.file.name} · 成功 ${written} · 重复 ${duplicates} · 失败 ${failures.length}`,
          })
          if (!audit.success) throw Error(audit.error || '审计写入失败')
        } else if (!recordAuditLog({ module: moduleName, action: '智能列映射批量导入', object: job.id, result: written ? '成功' : '失败', attachment: loaded.file.name })) {
          throw Error('浏览器审计不可用')
        }
      } catch (error) {
        warnings.push(`汇总审计登记失败：${messageOf(error)}。`)
      }
      if (active()) onComplete(summary + warnings.join(''))
    } catch (error) {
      if (active()) {
        const message = `无法完成批量导入：${messageOf(error)}`
        if (registered) onComplete(`${message}。已写入 ${written} 条，请先核对台账与导入历史。`)
        else setError(message)
      }
    } finally {
      submitting.current = false
      if (active()) setBusy(false)
    }
  }

  const confirmButton = 'inline-flex h-8 items-center rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]'
  return <DocumentDialog title={moduleName + '批量导入'} width="max-w-5xl" busy={busy} onClose={onClose}>
    <fieldset disabled={busy} className="min-w-0 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-2.5">
        <input ref={upload} type="file" aria-label="选择导入文件" className="sr-only" tabIndex={-1} accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void read(file)
        }} />
        <button className={tool} type="button" onClick={() => upload.current?.click()}><Upload aria-hidden="true" className="h-3.5 w-3.5" />选择文件</button>
        <button className={tool} type="button" onClick={() => void downloadTemplate()}><Download aria-hidden="true" className="h-3.5 w-3.5" />下载标准模板</button>
        {reading && <span role="status" className="text-xs text-slate-600 dark:text-slate-300">读取文件中…</span>}
        {loaded && <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="min-w-0 [overflow-wrap:anywhere]">{loaded.file.name}</span>
          <span className="tabular-nums text-slate-600 dark:text-slate-300">{formatLocalFileSize(loaded.file.size)}</span>
          <span className="rounded border border-slate-200 px-1.5 py-0.5 dark:border-[#344254]">{loaded.encoding}</span>
        </div>}
      </div>
      {bank && <label className="mt-3 block max-w-xs text-xs font-medium">目标银行账户
        <select required className={select + ' ' + border} value={accountId} onChange={event => setAccountId(event.target.value)}>
          <option value="">请选择银行账户</option>
          {accounts?.map(account => <option key={account.id} value={account.id}>{account.account_name} · {account.account_number.slice(-4)}</option>)}
        </select>
      </label>}
      {mode === 'input_invoice' && <label className="mt-3 flex items-start gap-2 text-xs">
        <input type="checkbox" checked={pastInput} onChange={event => { setPastInput(event.target.checked); setSkipErrors(false) }} />允许归入前期开具的跨月待认证进项票
      </label>}
      {lookupError && <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 text-xs text-rose-700 dark:text-rose-300">
        无法完成账套发票查重：{lookupError}
        <button type="button" className={tool} onClick={() => { setLookupError(''); setLookupAttempt(value => value + 1) }}>重试</button>
      </div>}
      {!bank && !knownInvoices && !lookupError && <p role="status" className="mt-3 text-xs text-slate-600 dark:text-slate-300">读取账套发票重号资料…</p>}
      {loaded && preview && <>
        <section aria-label="列映射" className="mt-3 border-y border-slate-200 py-3 dark:border-[#26303d]">
          <h3 className="mb-2 text-xs font-semibold">列映射 <span className="font-normal tabular-nums text-slate-600 dark:text-slate-300">· 表头第 {loaded.table.headerRowNumber} 行</span></h3>
          <div className="grid grid-cols-1 gap-x-3 gap-y-2 min-[420px]:grid-cols-2 md:grid-cols-4 lg:grid-cols-5">
            {fields.map(({ id, label, required }) => {
              const value = mapping[id] ?? -1
              const missing = (required || id === 'serialNo' && !generateSerials) && value < 0
              return <label className="min-w-0 break-words text-xs" key={id}>{label}{required ? ' *' : ''}
                <select aria-label={label + '列映射'} aria-invalid={missing || undefined} className={select + ' ' + (missing ? 'border-rose-500 dark:border-rose-400' : border)}
                  value={value} onChange={event => {
                    const index = Number(event.target.value)
                    setSkipErrors(false)
                    setMapping(current => ({
                      ...Object.fromEntries(Object.entries(current).map(([key, column]) => [key, index >= 0 && column === index ? -1 : column])),
                      [id]: index,
                    }))
                  }}>
                  <option value={-1}>未映射</option>
                  {loaded.table.headers.map((header, index) => <option key={index} value={index}>{index + 1}. {header.slice(0, 80) || '无表头'}</option>)}
                </select>
              </label>
            })}
          </div>
          {bank && mapping.serialNo < 0 && <label className="mt-3 flex items-start gap-2 text-xs">
            <input type="checkbox" checked={generateSerials} onChange={event => { setGenerateSerials(event.target.checked); setSkipErrors(false) }} />无银行流水号列时按文件校验值与行号生成确定性流水号
          </label>}
          {preview.missing.length > 0 && <p className="mt-2 text-xs text-rose-700 dark:text-rose-300">待映射：{preview.missing.join('、')}</p>}
        </section>
        <dl aria-label="导入预检摘要" className="flex flex-wrap gap-x-4 gap-y-1 py-3 text-xs tabular-nums">
          <div className="flex gap-1"><dt>解析总行</dt><dd className="font-semibold">{preview.rowCount}</dd></div>
          <div className="flex gap-1"><dt>可导入</dt><dd className="font-semibold">{readyCount} {bank ? '笔' : '张'} · 合计金额 {money.format(Number(preview.totalAmount))}</dd></div>
          <div className="flex gap-1"><dt>重复跳过</dt><dd>{preview.duplicateCount}</dd></div>
          <div className="flex gap-1"><dt>错误阻断</dt><dd className={preview.errorCount ? 'font-semibold text-rose-700 dark:text-rose-300' : undefined}>{preview.errorCount}</dd></div>
        </dl>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold">逐行预检 <span className="font-normal text-slate-600 dark:text-slate-300">· 最多显示 50 条</span></h3>
          <select aria-label="预检结果筛选" className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-[#344254] dark:bg-[#0e131a]" value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="all">全部</option><option value="exception">仅看异常与重复</option><option value="ready">仅看可导入</option>
          </select>
        </div>
        <div role="region" aria-label="预检行列表" tabIndex={0} className="max-h-52 overflow-auto rounded-md border border-slate-200 dark:border-[#26303d]">
          <table aria-label="导入预览" className="w-full table-fixed border-collapse text-xs">
            <colgroup><col className="w-[12%]" /><col className="w-[22%]" /><col className="w-[20%]" /><col className="w-[46%]" /></colgroup>
            <thead className="sticky top-0 bg-slate-50 text-slate-700 dark:bg-[#18202a] dark:text-slate-200"><tr>
              <th scope="col" className="px-2 py-2 text-left font-medium">源行</th><th scope="col" className="px-2 text-left font-medium">{bank ? '流水号' : '发票号码'}</th><th scope="col" className="px-2 text-right font-medium">金额</th><th scope="col" className="px-2 text-left font-medium">预检结果</th>
            </tr></thead>
            <tbody>{shown.map(row => <tr key={row.rowNumber} className="border-t border-slate-200 dark:border-[#26303d]">
              <td className="px-2 py-2 tabular-nums [overflow-wrap:anywhere]">{row.sourceRows.length > 1 ? `${row.rowNumber} 等 ${row.sourceRows.length} 行` : row.rowNumber}</td>
              <td className="px-2 py-2 tabular-nums [overflow-wrap:anywhere]">{row.description || '—'}</td>
              <td className="px-2 py-2 text-right tabular-nums [overflow-wrap:anywhere]">
                {row.amount === null ? '—' : money.format(row.amount.toNumber())}
                {bank && row.record && <span className="ml-1.5 text-slate-600 dark:text-slate-300">{row.record.incomeAmount > 0 ? '收入' : '支出'}</span>}
              </td>
              <td className="px-2 py-2 [overflow-wrap:anywhere]"><span className={'inline-block rounded border px-1.5 py-0.5 ' + (row.status === 'ready'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                : row.status === 'duplicate' ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                  : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300')}>
                {row.status === 'duplicate' ? '重复跳过：' : row.status === 'error' ? '错误：' : ''}{row.message}</span></td>
            </tr>)}
              {!shown.length && <tr><td colSpan={4} className="px-2 py-3 text-center text-slate-600 dark:text-slate-300">没有符合条件的数据行</td></tr>}
            </tbody>
          </table>
        </div>
        {readyCount > 0 && preview.errorCount > 0 && <label className="mt-3 flex items-start gap-2 text-xs">
          <input type="checkbox" checked={skipErrors} onChange={event => setSkipErrors(event.target.checked)} />跳过错误与重复行，仅导入校验通过的 {readyCount} 条记录
        </label>}
      </>}
      {error && <p role="alert" className="mt-3 text-xs text-rose-700 dark:text-rose-300 [overflow-wrap:anywhere]">{error}</p>}
    </fieldset>
    <footer className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-white px-4 py-3 dark:border-[#26303d] dark:bg-[#141b23]">
      {busy && <span role="status" className="me-auto text-xs tabular-nums">已处理 {progress} / {readyCount} 条</span>}
      <button type="button" className={tool} disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className={confirmButton} disabled={!canWrite} onClick={() => void commit()}>确认导入 {readyCount} 条</button>
    </footer>
  </DocumentDialog>
}
