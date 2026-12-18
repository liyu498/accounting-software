import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { WorkspaceRulesButton } from './WorkspaceRulesButton'
import type { TaxDeclarationTask } from '../../lib/api'
import { receiptTime, taxCollectionLabel, taxPaymentLabel, taxStage, taxValidationLabel } from '../../lib/taxWorkflow.js'

export const taxButton = 'inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 aria-pressed:border-[#145369] aria-pressed:bg-[#e9f3f6] aria-pressed:text-[#145369] disabled:opacity-50 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-200 dark:hover:bg-[#222c3a] dark:aria-pressed:border-[#67c6df] dark:aria-pressed:bg-[#132b36] dark:aria-pressed:text-[#67c6df]'
export const taxInput = 'h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100'
export const taxMuted = 'text-slate-500 dark:text-slate-400'
export const taxCell = 'break-words border-b border-slate-200 px-3 py-2.5 align-top dark:border-[#26303d]'
export const taxNumber = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const taxFieldNames = { taxableAmount: '计税依据登记', deductionAmount: '抵扣/减免登记', payableAmount: '应缴金额登记' }

export function TaxTaskDocument({ task }: { task: TaxDeclarationTask }) {
  return <div className="min-w-0 p-4 text-sm">
    <header className="border-b border-slate-200 pb-3 dark:border-[#26303d]"><h2 className="break-words text-base font-semibold">{task.formName}</h2><p className={'mt-1 break-words text-xs ' + taxMuted}>{task.taxType} · {task.period} · {taxStage(task)}</p></header>
    <table aria-label="申报登记金额" className="mt-4 w-full table-fixed text-left text-sm"><thead className="bg-slate-50/90 dark:bg-[#18202a]"><tr><th scope="col" className={taxCell}>登记项目</th><th scope="col" className={taxCell + ' text-right'}>金额（元）</th></tr></thead><tbody>{Object.entries(taxFieldNames).map(([key, label]) => <tr key={key}><th scope="row" className={taxCell + ' font-normal'}>{label}</th><td className={taxCell + ' text-right tabular-nums'}>{taxNumber(task[key as keyof typeof taxFieldNames])}</td></tr>)}</tbody></table>
    <dl className="mt-5 grid min-w-0 gap-4 sm:grid-cols-2">{[['取数状态', taxCollectionLabel(task)], ['校验状态', taxValidationLabel(task)], ['风险项登记', task.riskCount + ' 项'], ['渠道代码', task.adapterCode || '未关联'], ['本地确认人', task.confirmedBy || '未记录'], ['本地确认时间', task.confirmedAt || '未记录'], ['回执号码', task.receiptNo || '未记录'], ['回执收取时间', receiptTime(task)], ['缴款状态', taxPaymentLabel(task)], ['缴款书号码', task.paymentNo || '未记录'], ['快照版本', task.snapshotVersion ? 'v' + task.snapshotVersion : '未生成'], ['更新时间', task.updatedAt || '未记录']].map(([label, value]) => <div key={label} className="min-w-0"><dt className={'text-xs ' + taxMuted}>{label}</dt><dd className="mt-1 break-words tabular-nums">{value}</dd></div>)}</dl>
    <section className="mt-5 border-t border-slate-200 pt-3 dark:border-[#26303d]"><h3 className={'text-xs ' + taxMuted}>取数快照原文</h3><p className="mt-2 whitespace-pre-wrap break-words text-sm">{task.sourceSnapshot || '未记录'}</p><h3 className={'mt-4 text-xs ' + taxMuted}>任务指纹</h3><p className="mt-2 break-all font-mono text-xs">{task.snapshotFingerprint || '未生成'}</p></section>
  </div>
}

export function TaxRules({ children, toolbar = false }: { children?: ReactNode; toolbar?: boolean }) {
  const content = <><p>{toolbar ? '本地确认不等于税局提交。登记金额与回执以原始记录为准。' : '本地确认不等于税局提交。回执号码、归档状态、缴款状态和收取时间分别保留原始记录，缺失信息不推定为完成。金额来自本地事项登记，不代替法定申报表计算或税局回执。'}</p>{children}<p><Link to="/tax/workspace" className="text-[#145369] underline dark:text-[#67c6df]">申报工作台</Link><Link to="/settings/audit-log" className="ml-4 text-[#145369] underline dark:text-[#67c6df]">系统操作日志</Link></p></>;
  if (toolbar) return <WorkspaceRulesButton title="规则与说明">{content}</WorkspaceRulesButton>;
  return <details className="border-t border-slate-200 px-4 py-2.5 text-xs dark:border-[#26303d]"><summary className="cursor-pointer text-slate-600 dark:text-slate-300">规则与日志</summary><div className={'mt-2 max-w-[75ch] space-y-2 leading-6 ' + taxMuted}>{content}</div></details>
}
