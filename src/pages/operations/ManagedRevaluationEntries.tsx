import { OperationalExportActions } from '../../components/operations/OperationalExportActions'
import { managedRevaluationEntries } from '../../lib/currencyRevaluationManagedWorkflow.js'
import type { Detail } from './ManagedRevaluationPanel'

const muted='text-slate-600 dark:text-slate-400'
const money=(v:number)=>v.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})
const quantity=(v:number)=>v.toLocaleString('zh-CN',{maximumFractionDigits:6})

export function ManagedRevaluationEntries({detail,red=false,companyName,onNotice}:{detail:Detail;red?:boolean;companyName:string;onNotice:(v:string)=>void}) {
  const rows=managedRevaluationEntries(detail,red),title=red?'红字凭证分录':'原凭证分录'
  const headers=['实际凭证','行号','分录性质','科目编码','科目名称','来源科目','来源币种（当前档案）','来源币种ID','来源辅助（当前档案）','分录辅助（当前档案）','借方金额','贷方金额','原币数量变动','创建时原币余额','创建时本币账面','创建时折算目标','创建时差额']
  return <section data-operational-export-root aria-label={title} className="mt-5 min-w-0">
    <header className="flex min-w-0 flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-semibold">{title}</h3><OperationalExportActions sourceResource="vouchers" title={title} companyName={companyName} periodLabel={detail.journal.voucher.voucher_date} exportHeaders={headers} exportRows={rows.map(r=>[r.voucher_number,r.line_num,r.role==='carrying'?'本币账面调整':'损益对方',r.account_code,r.account_name,r.source_account_code,r.source_currency_label,r.source_currency_id,r.source_auxiliary_label,r.entry_auxiliary_label,r.debit,r.credit,r.original_quantity_change??'',r.source_original_balance,r.source_base_balance,r.source_target_balance,r.source_difference])} exportColumnFormats={{'借方金额':'0.00','贷方金额':'0.00','原币数量变动':'0.######','创建时原币余额':'0.######','创建时本币账面':'0.00','创建时折算目标':'0.00','创建时差额':'0.00'}} onNotice={onNotice}/></header>
    <div className="mt-3 divide-y divide-slate-200 dark:divide-[#26303d]">{rows.map(r=><article key={r.id} aria-label={title+' 第'+r.line_num+'行'} data-revaluation-role={r.role} className="grid min-w-0 gap-3 py-4 text-xs sm:grid-cols-[minmax(0,1fr)_7rem_7rem]">
      <div className="min-w-0"><strong className="[overflow-wrap:anywhere]">{r.line_num} · {r.account_code} · {r.account_name}</strong><p className={'mt-1 '+muted}>{r.role==='carrying'?'本币账面调整':'损益对方'}</p><dl className="mt-3 min-w-0 space-y-2">
        <div className="min-w-0"><dt className={muted}>来源科目 / 币种（当前档案）</dt><dd className="mt-1 [overflow-wrap:anywhere]">{r.source_account_code} · {r.source_currency_label}</dd></div>
        <div className="min-w-0"><dt className={muted}>分录辅助（当前档案）</dt><dd className="mt-1 [overflow-wrap:anywhere]">{r.entry_auxiliary_label}</dd></div>
        {r.role==='offset'&&<div className="min-w-0"><dt className={muted}>对应来源辅助（当前档案）</dt><dd className="mt-1 [overflow-wrap:anywhere]">{r.source_auxiliary_label}</dd></div>}
      </dl></div>
      <dl className="min-w-0"><dt className={muted}>借方金额</dt><dd className={'mt-1 break-all font-mono'+(r.debit<0?' text-red-700 dark:text-red-300':'')}>{r.direction==='debit'?money(r.debit):'—'}</dd></dl>
      <dl className="min-w-0"><dt className={muted}>贷方金额</dt><dd className={'mt-1 break-all font-mono'+(r.credit<0?' text-red-700 dark:text-red-300':'')}>{r.direction==='credit'?money(r.credit):'—'}</dd></dl>
      {r.role==='carrying'&&<dl className="grid min-w-0 grid-cols-2 gap-3 sm:col-span-3 lg:grid-cols-5">{[['原币数量变动',quantity(r.original_quantity_change!)],['创建时原币余额',quantity(r.source_original_balance)],['创建时本币账面',money(r.source_base_balance)],['创建时折算目标',money(r.source_target_balance)],['创建时差额',money(r.source_difference)]].map(([label,value])=><div className="min-w-0" key={label}><dt className={muted}>{label}</dt><dd className="mt-1 break-all font-mono">{value}</dd></div>)}</dl>}
    </article>)}</div>
  </section>
}
