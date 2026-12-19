import { RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { socialSecurityApi, type SocialSecurityRecord } from '../../lib/api/personnel'
import { documentErrorMessage } from '../../lib/documentRecordWorkflow.js'
import { planSocialSecurityBatch, previousMonthLabel } from '../../lib/personnelBatchWorkflow.js'
import { sumPersonnelMoney, validateSocial } from '../../lib/personnelWorkflow.js'
import { DocumentDialog } from './DocumentDialog'
import { byId, controlClass, responseData, secondaryClass } from './autoMatchSession'
import {
  PersonnelBatchContext, PersonnelBatchFooter, PersonnelBatchNotice, PersonnelBatchPreview, readBatchEmployees,
  usePersonnelBatch, usePersonnelBatchSelection, type BatchRow, type PersonnelBatchProps,
} from './PersonnelBatchDialogParts'
import { personnelMoney, PersonnelSummary } from './PersonnelWorkspaceParts'

type Input = Parameters<typeof socialSecurityApi.createSocialSecurityRecord>[0]
const columns = [
  { key: 'contributionBase', label: '缴费基数' }, { key: 'companyAmount', label: '单位社保' },
  { key: 'personalAmount', label: '个人社保' }, { key: 'fundAmount', label: '单位公积金' },
] as const
const defaults = { city: '', contributionBase: '', companyRate: '', personalRate: '', fundRate: '' }

export function SocialSecurityBatchDialog(props: PersonnelBatchProps) {
  const [mode, setMode] = useState('copy_previous')
  const [rates, setRates] = useState(defaults)
  const { companyId, period } = props
  const session = usePersonnelBatch(props, mode, async () => {
    const previous = mode === 'copy_previous' ? previousMonthLabel(period) : null
    const [employees, current, prior] = await Promise.all([
      readBatchEmployees(companyId), socialSecurityApi.getSocialSecurityRecords({ companyId, period }),
      previous ? socialSecurityApi.getSocialSecurityRecords({ companyId, period: previous }) : null,
    ])
    const normalize = (response: typeof current, label: string) => byId<SocialSecurityRecord>(
      validateSocial(responseData(response, '社保缴费资料读取失败'), { companyId, period: label, employees }),
    )
    return { employees, currentRecords: normalize(current, period), previousRecords: previous && prior ? normalize(prior, previous) : [] }
  }, '社保公积金', '批量生成社保缴费资料')
  const { snapshot } = session
  const { plan, error } = useMemo(() => {
    if (!snapshot) return {}
    try { return { plan: planSocialSecurityBatch({ ...snapshot, companyId, period, mode, defaults: rates }) } }
    catch (failure) { return { error: documentErrorMessage(failure) } }
  }, [snapshot, companyId, period, mode, rates])
  const rows: BatchRow<Input>[] = plan?.rows || []
  const selection = usePersonnelBatchSelection(rows)
  const disabled = session.busy || session.partial || session.loading
  const sum = (fields: Array<'companyAmount' | 'personalAmount' | 'fundAmount'>) =>
    personnelMoney(sumPersonnelMoney(selection.selected.flatMap(row => fields.map(field => row.input![field]))))
  const write = () => session.write(selection.selected, async row =>
    responseData(await socialSecurityApi.createSocialSecurityRecord(row.input!), '社保缴费资料新增失败'),
  (row, saved) => {
    const expected = row.input!
    if (saved.companyId !== companyId || saved.period !== period || saved.employeeId !== expected.employeeId || !saved.id ||
      saved.voucherId || saved.status === '已生成凭证' || (saved.city || '') !== (expected.city || '') ||
      columns.some(({ key }) => saved[key] !== expected[key])) throw new Error('保存回读不一致，请核对已登记资料')
  })
  return <DocumentDialog title="批量生成社保" width="max-w-5xl" busy={session.busy} onClose={session.close}>
    <div className="space-y-3 p-4 text-xs">
      <PersonnelBatchContext props={props}/>
      <fieldset disabled={disabled} className="flex min-w-0 flex-wrap items-end gap-3">
        <label className="grid min-w-0 gap-1">生成方式<select className={controlClass} value={mode} onChange={event => { setMode(event.target.value); selection.reset() }}>
          <option value="copy_previous">沿用上期缴费</option><option value="rate_init">按统一基数与显式费率初始化</option>
        </select></label>
        {mode === 'rate_init' && ([
          ['city', '缴费城市'], ['contributionBase', '缴费基数（元）'], ['companyRate', '单位社保比例（%）'],
          ['personalRate', '个人社保比例（%）'], ['fundRate', '单位公积金比例（%）'],
        ] as const).map(([key,label]) => <label key={key} className="grid min-w-0 gap-1">{label}
          <input className={controlClass + ' w-32 tabular-nums'} inputMode={key === 'city' ? 'text' : 'decimal'} value={rates[key]}
            onChange={event => setRates(previous => ({ ...previous, [key]: event.target.value }))}/>
        </label>)}
        <button type="button" className={secondaryClass} onClick={() => { selection.reset(); session.recalculate() }}><RefreshCw size={14}/>重新预览</button>
      </fieldset>
      <PersonnelBatchNotice loading={session.loading} error={session.error || error} locked={Boolean(plan?.locked)}/>
      {plan && <><PersonnelSummary ready items={[
        ['待写入', selection.selected.length + ' 条'], ['已存在跳过', rows.filter(row => row.state === 'existing').length + ' 条'],
        ['上期缺失 / 排除', rows.filter(row => row.state === 'missing' || row.state === 'excluded').length + ' 条'],
        ['单位承担合计', sum(['companyAmount', 'fundAmount'])], ['个人社保合计', sum(['personalAmount'])],
      ]}/>
        <PersonnelBatchPreview rows={rows} columns={[...columns]} preparation={row => row.values?.city && <p className="text-slate-600 dark:text-slate-300">{row.values.city}</p>}
          excluded={selection.excluded} choose={selection.choose} disabled={disabled} label="社保批量预览"/>
      </>}
    </div>
    <PersonnelBatchFooter busy={session.busy} partial={session.partial} close={session.close} disabled={disabled || !!session.error || !selection.selected.length}
      write={() => void write()} label="写入所选缴费资料"/>
  </DocumentDialog>
}
