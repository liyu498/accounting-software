import { RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { payrollApi, socialSecurityApi, specialDeductionApi, type PayrollRecord, type SocialSecurityRecord, type SpecialDeductionRecord } from '../../lib/api/personnel'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { type calculateCumulativeWithholdingIit, planPayrollBatch, previousMonthLabel, ytdPriorMonths } from '../../lib/personnelBatchWorkflow.js'
import { sumPersonnelMoney, validateDeductions, validatePayroll, validateSocial } from '../../lib/personnelWorkflow.js'
import { DocumentDialog } from './DocumentDialog'
import { byId, controlClass, responseData, secondaryClass } from './autoMatchSession'
import {
  PersonnelBatchContext, PersonnelBatchFooter, PersonnelBatchNotice, PersonnelBatchPreview, readBatchEmployees,
  usePersonnelBatch, usePersonnelBatchSelection, type BatchRow, type PersonnelBatchProps,
} from './PersonnelBatchDialogParts'
import { personnelMoney, PersonnelSummary } from './PersonnelWorkspaceParts'

type Input = Parameters<typeof payrollApi.createPayrollRecord>[0] & { id?: string }
type Values = { baseSalary: number; bonus: number; taxAmount: number; socialPersonal: number; netSalary: number; gross: number }
type Iit = ReturnType<typeof calculateCumulativeWithholdingIit>
type Row = BatchRow<Input, Values> & { iit?: Iit }
const columns: Array<{ key: keyof Values; label: string }> = [
  { key: 'baseSalary', label: '基本工资' }, { key: 'bonus', label: '奖金' }, { key: 'socialPersonal', label: '个人社保' },
  { key: 'taxAmount', label: '预扣个税' }, { key: 'netSalary', label: '实发工资' },
]
const initial = { mode: 'copy_previous', includePreviousBonus: false, syncSocialPersonal: false, estimateCumulativeIit: false }

export function PayrollBatchDialog(props: PersonnelBatchProps) {
  const [options, setOptions] = useState(initial)
  const { companyId, period } = props
  const { mode, syncSocialPersonal, estimateCumulativeIit } = options
  const session = usePersonnelBatch(props, JSON.stringify([mode, syncSocialPersonal, estimateCumulativeIit]), async () => {
    const prior = mode === 'copy_previous' ? previousMonthLabel(period) : null
    const months = estimateCumulativeIit ? ytdPriorMonths(period) : []
    const payrollMonths = [...new Set([period, ...(prior ? [prior] : []), ...months])]
    const [employees, payroll, social, deductions] = await Promise.all([
      readBatchEmployees(companyId),
      Promise.all(payrollMonths.map(label => payrollApi.getPayrollRecords({ companyId, period: label }))),
      syncSocialPersonal ? socialSecurityApi.getSocialSecurityRecords({ companyId, period }) : null,
      estimateCumulativeIit ? Promise.all([...months, period].map(label => specialDeductionApi.getSpecialDeductionRecords({ companyId, period: label }))) : [],
    ])
    const payrollByMonth = Object.fromEntries(payrollMonths.map((label, index) => [label, byId<PayrollRecord>(
      validatePayroll(responseData(payroll[index], '薪酬读取失败：' + label), { companyId, period: label, employees }),
    )]))
    const ytdSpecialDeductionsByPeriod = Object.fromEntries(deductions.map((response, index) => {
      const label = [...months, period][index]
      return [label, byId<SpecialDeductionRecord>(
        validateDeductions(responseData(response, '专项附加扣除读取失败：' + label), { companyId, period: label, employees }),
      )]
    }))
    return {
      employees, currentRecords: payrollByMonth[period], previousRecords: prior ? payrollByMonth[prior] : [],
      ytdPriorRecords: months.flatMap(label => payrollByMonth[label]), ytdSpecialDeductionsByPeriod,
      currentSocialRecords: social ? byId<SocialSecurityRecord>(validateSocial(responseData(social, '当期社保读取失败'), { companyId, period, employees })) : [],
    }
  }, '薪酬表', '薪酬批生成与累计预扣个税测算')
  const { snapshot } = session
  const { plan, error } = useMemo(() => {
    if (!snapshot) return {}
    try { return { plan: planPayrollBatch({ ...snapshot, companyId, period, options }) } }
    catch (failure) { return { error: documentErrorMessage(failure) } }
  }, [snapshot, companyId, period, options])
  const rows: Row[] = plan?.rows || []
  const selection = usePersonnelBatchSelection(rows)
  const disabled = session.busy || session.partial || session.loading
  const sum = (field: keyof Values) => personnelMoney(sumPersonnelMoney(selection.selected.map(row => row.values![field])))
  const write = () => session.write(selection.selected, async row => {
    const input = row.input!
    return responseData(input.id ? await payrollApi.updatePayrollRecord({ ...input, id: input.id }) :
      await payrollApi.createPayrollRecord(input), '薪酬保存失败')
  }, (row, saved) => {
    const expected = row.input!
    if (saved.companyId !== companyId || saved.period !== period || saved.employeeId !== expected.employeeId || !saved.id ||
      (expected.id && saved.id !== expected.id) || saved.voucherId || saved.status === '已生成凭证' ||
      columns.some(({key}) => saved[key as keyof PayrollRecord] !== row.values![key])) throw new Error('保存回读不一致，请核对已登记薪酬')
  })
  const change = (key: 'includePreviousBonus' | 'syncSocialPersonal' | 'estimateCumulativeIit', checked: boolean) => {
    setOptions(previous => ({ ...previous, [key]: checked }))
  }
  return <DocumentDialog title="批量生成与个税测算" width="max-w-5xl" busy={session.busy} onClose={session.close}>
    <div className="space-y-3 p-4 text-xs">
      <PersonnelBatchContext props={props}/>
      <fieldset disabled={disabled} className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-2">
        <label className="grid min-w-0 gap-1">处理方式<select className={controlClass} value={mode} onChange={event => {
          setOptions(previous => ({ ...previous, mode: event.target.value })); selection.reset()
        }}><option value="copy_previous">沿用上期薪酬草拟缺失人员</option><option value="sync_existing">联动更新本期未制证薪酬行</option></select></label>
        {mode === 'copy_previous' && <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={options.includePreviousBonus}
          onChange={event => change('includePreviousBonus', event.target.checked)}/>沿用上期奖金</label>}
        <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={syncSocialPersonal}
          onChange={event => change('syncSocialPersonal', event.target.checked)}/>同步当期社保个人扣款</label>
        <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={estimateCumulativeIit}
          onChange={event => change('estimateCumulativeIit', event.target.checked)}/>启用累计预扣法个税本地测算</label>
        <button type="button" className={secondaryClass} onClick={() => { selection.reset(); session.recalculate() }}><RefreshCw size={14}/>重新测算</button>
      </fieldset>
      <p className="break-words text-slate-600 dark:text-slate-300">基于本地已登记年内累计数据的预估测算。新入职或跨单位的累计数据及最终申报，以自然人电子税务局为准。</p>
      {mode === 'copy_previous' && !estimateCumulativeIit && <p className="text-slate-600 dark:text-slate-300">新增薪酬行不沿用上期扣款；未启用个税测算时，新增行个税为零。</p>}
      <PersonnelBatchNotice loading={session.loading} error={session.error || error} locked={Boolean(plan?.locked)}/>
      {plan && <><PersonnelSummary ready items={[
        ['待写入', selection.selected.length + ' 条'], ['应发合计', sum('gross')], ['社保扣款合计', sum('socialPersonal')],
        [estimateCumulativeIit ? '个税测算合计' : '登记个税合计', sum('taxAmount')], ['实发合计', sum('netSalary')],
        ['异常 / 跳过', rows.filter(row => !row.input).length + ' 条'],
      ]}/>
        <PersonnelBatchPreview rows={rows} columns={columns} preparation={(row: Row) => row.iit &&
          <p className="tabular-nums text-slate-600 dark:text-slate-300">{row.iit.rate * 100}% · 计税月数 {row.iit.taxableMonths}</p>}
          details={(row: Row) => row.iit && <IitDetails iit={row.iit}/>} excluded={selection.excluded} choose={selection.choose} disabled={disabled} label="薪酬批量预览"/>
      </>}
    </div>
    <PersonnelBatchFooter busy={session.busy} partial={session.partial} close={session.close} disabled={disabled || !!session.error || !selection.selected.length}
      write={() => void write()} label="写入所选薪酬资料"/>
  </DocumentDialog>
}

function IitDetails({ iit }: { iit: Iit }) {
  return <dl aria-label="累计预扣测算明细" className="grid gap-x-4 gap-y-2 border border-slate-200 bg-slate-50 p-2 text-xs sm:grid-cols-3 dark:border-[#26303d] dark:bg-[#18202a]">
    {[
      ['累计收入', iit.ytdGrossCents], ['累计基本减除费用', iit.basicDeductionCents], ['累计个人社保', iit.ytdSocialPersonalCents],
      ['累计专项附加扣除', iit.ytdSpecialDeductionCents], ['累计应纳税所得额', iit.taxableIncomeCents], ['速算扣除数', iit.quickDeductionCents],
      ['累计应预扣税额', iit.cumulativeTaxCents], ['往期已登记预扣税额', iit.ytdPaidTaxCents], ['本期应预扣税额', iit.currentTaxCents],
    ].map(([label, value]) => <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-2">
      <dt className="text-slate-600 dark:text-slate-300">{label}</dt><dd className="tabular-nums">{personnelMoney(Number(value) / 100)}</dd>
    </div>)}
  </dl>
}
