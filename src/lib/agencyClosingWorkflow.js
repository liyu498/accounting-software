import {valuationEqual} from './currencyValuationWorkflow.js'
const text=v=>typeof v==='string'&&Boolean(v.trim()),fingerprint=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const statuses=['queued','awaiting_approval','prechecked','processing','blocked','completed','completed_with_errors','cancelled']
export function normalizeAgencyBatchPeriod(value){return typeof value==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(value)&&Number(value.slice(0,4))>=1900?value:''}
export function validateAgencyClosingTasks(rows,period){
  if(!Array.isArray(rows)||new Set(rows.map(r=>r.id)).size!==rows.length||rows.some(r=>!text(r.id)||r.period!==period))throw Error('批量任务账期或标识回读不一致')
  const result=rows.filter(r=>r.task_type==='closing_precheck')
  if(result.some(r=>!text(r.task_name)||!statuses.includes(r.status)||![0,1].includes(r.requires_approval)))throw Error('结账任务字段或状态无效')
  return result
}
export function validateAgencyClosingContext(context,id,period){
  const task=context?.task
  if(!task||task.id!==id||task.period!==period||task.task_type!=='closing_precheck'||!statuses.includes(task.status)||![0,1].includes(task.requires_approval)||!Array.isArray(context.logs)||!Array.isArray(context.results)||typeof context.fresh!=='boolean'||typeof context.running!=='boolean')throw Error('批量结账任务归属或记录无效')
  const report=r=>{
    if(!r||r.task_id!==id||r.period!==period||!fingerprint(r.fingerprint)||!Array.isArray(r.companies)||new Set(r.companies.map(c=>c.company_id)).size!==r.companies.length)throw Error('逐企业预检范围或指纹无效')
    for(const c of r.companies){
      if(![c.company_id,c.company_code,c.company_name].every(text)||c.period_id!==null&&!text(c.period_id)||c.source_fingerprint!==null&&!fingerprint(c.source_fingerprint)||typeof c.can_close!=='boolean'||!Array.isArray(c.checks)||!c.checks.length||new Set(c.checks.map(v=>v.code)).size!==c.checks.length)throw Error('逐企业预检字段缺失或重复')
      for(const v of c.checks){if(![v.code,v.name,v.detail,v.path].every(text)||!['passed','blocked'].includes(v.status)||!['/settings/period-management','/vouchers','/reports/trial-balance','/period-closing','/settings/currencies?view=revaluation'].includes(v.path)||![v.amount,v.target_amount,v.difference].every(a=>a===null||typeof a==='number'&&Number.isFinite(a))||![0,3].includes([v.amount,v.target_amount,v.difference].filter(a=>a===null).length))throw Error('财务检查金额、状态或处理入口无效')}
      const passed=c.period_id!==null&&fingerprint(c.source_fingerprint)&&c.checks.every(v=>v.status==='passed')
      if(c.can_close!==passed||passed&&!['sequence','drafts','closing_trial','settlement','foreign_currency_closing'].every(code=>c.checks.some(v=>v.code===code)))throw Error('通过结账预检的实际依据不完整')
    }
  }
  report(context.current)
  const saved=context.snapshot
  if(saved!==null){if(!saved||saved.task_id!==id||!Number.isSafeInteger(saved.version)||saved.version<1||!text(saved.checked_by)||!text(saved.checked_at)||task.requires_approval!==1)throw Error('已保存财务预检版本或操作者无效');report(saved.report)}
  const same=Boolean(saved&&saved.report.fingerprint===context.current.fingerprint)
  if(same&&!valuationEqual(saved.report,context.current)||context.fresh!==same)throw Error('预检原定义、当前来源或新鲜度回读不一致')
  if(new Set(context.logs.map(l=>l.id)).size!==context.logs.length||context.logs.some(l=>![l.id,l.action,l.operator,l.created_at,l.detail].every(text)))throw Error('结账审计记录无效')
  if(new Set(context.results.map(r=>r.company_id)).size!==context.results.length||context.results.some(r=>r.task_id!==id||!text(r.id)||!text(r.company_id)||!['prechecked','processing','blocked','completed','excluded'].includes(r.status)||saved&&!saved.report.companies.some(c=>c.company_id===r.company_id)))throw Error('逐企业执行记录归属或状态无效')
  if(saved&&(context.results.length!==saved.report.companies.length||context.results.some(r=>{const c=saved.report.companies.find(c=>c.company_id===r.company_id);const allowed=task.status==='awaiting_approval'?['prechecked']:task.status==='prechecked'?['prechecked','excluded']:task.status==='processing'?['processing','completed','blocked','excluded']:['blocked','cancelled'].includes(task.status)?['prechecked','blocked','excluded']:['completed','blocked','excluded'];return r.period_id!==c.period_id||!c.can_close&&r.status!=='blocked'||c.can_close&&!allowed.includes(r.status)||r.status==='excluded'&&(r.result_summary!=='审批时人工排除，本次不结账'||r.error_message!=null)})))throw Error('逐企业执行结果缺失或不属于审批范围')
  return context
}
export function agencyClosingActions(context){
  const passing=(context.snapshot?.report??context.current).companies.filter(r=>r.can_close).length,blocked=(context.snapshot?.report??context.current).companies.length-passing
  const included=passing-context.results.filter(r=>r.status==='excluded').length
  return{canPrecheck:!context.running&&['queued','blocked','awaiting_approval','prechecked'].includes(context.task.status),canApprove:!context.running&&context.task.status==='awaiting_approval'&&context.fresh&&passing>0,canExecute:!context.running&&context.task.status==='prechecked'&&context.task.requires_approval===1&&context.fresh&&included>0,canResume:context.task.status==='processing'&&context.task.requires_approval===1&&Boolean(context.snapshot)&&!context.running&&included>0,passing,blocked}
}
export function validateAgencyClosingSelection(report,ids){
  const passing=new Set(report.companies.filter(c=>c.can_close).map(c=>c.company_id))
  if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!text(id)||!passing.has(id)))throw Error('至少选择一户通过预检的企业，不能纳入阻断或未知企业')
  return ids
}
export function agencyClosingExportRows(context,saved=false){
  const report=saved?context.snapshot?.report:context.current
  if(!report)throw Error('没有已保存的财务预检')
  return report.companies.flatMap(c=>c.checks.map(v=>{const actual=context.results.find(r=>r.company_id===c.company_id);return[c.company_name,c.company_code,report.period,c.period_id??'',c.can_close?'财务预检通过':'阻断',v.name,v.detail,v.amount??'',v.target_amount??'',v.difference??'',v.status==='passed'?'通过':'阻断',saved?context.snapshot.version:'当前核对',c.source_fingerprint??'',report.fingerprint,actual?.status??'未执行',actual?.error_message??'']}))
}
