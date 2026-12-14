import { agentActionPolicies, getAgentActionPolicy, mapApprovalRecord, validateCreateApproval, validateApprovalDecision, validateApprovalPeriod, type CreateApprovalInput, type DecideApprovalInput } from './approvalPolicy'
import { readPreviewAuditDocument, previewAuditKey } from './auditLogWorkflow.js'

export interface ApprovalPreviewContext {
  actor: string
  check: (companyId: string | null, resource: string, action: string) => void
  period: (companyId: string, period: string, periodId: string) => void
  targets: (kind: string, ids: string[], companyId: string, period: string, periodId: string) => void
}
function keys(value: any, allowed: string[]) {
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!allowed.includes(key))) throw Error('审批输入字段无效')
}
function createInput(raw: any): CreateApprovalInput {
  keys(raw,['company_id','period','period_id','action_code','target_ids_json','summary_json','evidence_refs_json','snapshot_fingerprint'])
  return {companyId:raw.company_id,period:raw.period,periodId:raw.period_id,actionCode:raw.action_code,targetIds:JSON.parse(raw.target_ids_json),summary:JSON.parse(raw.summary_json),evidenceRefs:JSON.parse(raw.evidence_refs_json),snapshotFingerprint:raw.snapshot_fingerprint}
}
export function approvalPreview(storage: Storage, command: string, payload: any, ctx: ApprovalPreviewContext) {
  if(command==='get_agent_action_policies'){ctx.check(null,'settings','view');return structuredClone(agentActionPolicies)}
  const before=storage?.getItem(previewAuditKey), document=readPreviewAuditDocument(storage)
  const rows=document.approvalRecords??[]
  if(!Array.isArray(rows)||new Set(rows.map(row=>row?.id)).size!==rows.length)throw Error('审批存储损坏或标识重复')
  const records=rows.map(mapApprovalRecord)
  if(command==='get_approval_records'){
    keys(payload,['companyId','period','status','actionCode'])
    if(typeof payload.companyId!=='string'||!payload.companyId.trim())throw Error('必须指定审批账套')
    if(payload.period!=null)validateApprovalPeriod(payload.period)
    if(payload.status!=null&&!['pending','approved','rejected','expired'].includes(payload.status))throw Error('审批状态无效')
    if(payload.actionCode!=null)getAgentActionPolicy(payload.actionCode)
    ctx.check(payload.companyId,'settings','view')
    return rows.filter((row,index)=>records[index].companyId===payload.companyId&&(!payload.period||row.period===payload.period)&&(!payload.status||row.status===payload.status)&&(!payload.actionCode||row.action_code===payload.actionCode)).slice().reverse()
  }
  const now=new Date().toISOString(),raw=payload.input
  let row:any, action:string,guard:()=>void
  if(command==='create_approval_record'){
    const input=createInput(raw),p=validateCreateApproval(input)
    guard=()=>{ctx.check(input.companyId,'vouchers','create');ctx.check(input.companyId,p.resource,p.createAction);ctx.period(input.companyId,input.period,input.periodId);ctx.targets(p.targetKind,input.targetIds,input.companyId,input.period,input.periodId)}
    guard()
    row={id:crypto.randomUUID(),...raw,authorization_level:p.authorizationLevel,initiator_kind:'agent',status:'pending',allow_similar_draft:0,decision_reason:null,rule_suggestion_status:null,created_by:ctx.actor,decided_by:null,decided_at:null,created_at:now,updated_at:now}
    action='创建智能体审批'
  }else if(command==='decide_approval_record'){
    keys(raw,['id','expected_company_id','expected_period','expected_snapshot_fingerprint','decision','allow_similar_draft','decision_reason','second_confirmation'])
    const index=rows.findIndex(row=>row.id===raw.id&&row.company_id===raw.expected_company_id)
    if(index<0)throw Error('审批不存在或不属于当前账套')
    const original=records[index],p=getAgentActionPolicy(original.actionCode)
    const decision={id:raw.id,expectedCompanyId:raw.expected_company_id,expectedPeriod:raw.expected_period,expectedSnapshotFingerprint:raw.expected_snapshot_fingerprint,authorizationLevel:p.authorizationLevel,decision:raw.decision,allowSimilarDraft:raw.allow_similar_draft??false,decisionReason:raw.decision_reason??undefined,secondConfirmation:raw.second_confirmation??false} as DecideApprovalInput
    validateApprovalDecision(original,decision)
    guard=()=>{ctx.check(original.companyId,'vouchers','approve');ctx.check(original.companyId,p.resource,p.decisionAction);ctx.period(original.companyId,original.period,original.periodId);ctx.targets(p.targetKind,original.targetIds,original.companyId,original.period,original.periodId)}
    guard()
    row={...rows[index],status:raw.decision,allow_similar_draft:decision.allowSimilarDraft?1:0,decision_reason:decision.decisionReason?.trim()||null,rule_suggestion_status:p.authorizationLevel==='L1'&&raw.decision==='rejected'?'pending_review':null,decided_by:ctx.actor,decided_at:now,updated_at:now}
    action='决策智能体审批'
  }else throw Error('审批命令无效')
  if(!ctx.actor?.trim())throw Error('缺少实际审批操作人')
  mapApprovalRecord(row)
  const next=command==='create_approval_record'?[...rows,row]:rows.map(old=>old.id===row.id?row:old)
  const log={id:crypto.randomUUID(),company_id:row.company_id,module_name:'智能体审批',action,object_ref:row.id,risk_level:'high',result:'success',operator:ctx.actor,created_at:now,detail:JSON.stringify({action_code:row.action_code,authorization_level:row.authorization_level,snapshot_fingerprint:row.snapshot_fingerprint,decision_reason:row.decision_reason,status:row.status})}
  const encoded=JSON.stringify({...document,approvalRecords:next,operationAuditLogs:[log,...(document.operationAuditLogs??[])]})
  guard()
  if(storage.getItem(previewAuditKey)!==before)throw Error('审批存储已变化，请刷新核对')
  try{
    storage.setItem(previewAuditKey,encoded)
    if(storage.getItem(previewAuditKey)!==encoded)throw Error('审批存储回读不一致')
    guard()
  }catch(error){
    try{if(storage.getItem(previewAuditKey)!==before){if(before==null)storage.removeItem(previewAuditKey);else storage.setItem(previewAuditKey,before)}if(storage.getItem(previewAuditKey)!==before)throw Error('原资料恢复未确认')}
    catch(recovery){throw Error('审批保存失败，恢复未确认：'+String(recovery))}
    throw error
  }
  return row
}
