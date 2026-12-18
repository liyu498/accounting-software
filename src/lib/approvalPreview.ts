import { agentActionPolicies, getAgentActionPolicy, L1_AGENT_ACTION_CODES, isL1AgentActionCode, mapAgentL1AutoAllowPolicy, mapApprovalRecord, validateCreateApproval, validateApprovalDecision, validateApprovalPeriod, type CreateApprovalInput, type DecideApprovalInput } from './approvalPolicy'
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
function commit(storage: Storage,before:string|null,encoded:string,guard:()=>void) {
  guard()
  if(storage.getItem(previewAuditKey)!==before)throw Error('审批存储已变化，请刷新核对')
  try {
    storage.setItem(previewAuditKey,encoded)
    if(storage.getItem(previewAuditKey)!==encoded)throw Error('审批存储回读不一致')
    guard()
  } catch(error) {
    try { if(storage.getItem(previewAuditKey)!==before){if(before==null)storage.removeItem(previewAuditKey);else storage.setItem(previewAuditKey,before)}if(storage.getItem(previewAuditKey)!==before)throw Error('原资料恢复未确认') }
    catch(recovery){throw Error('审批保存失败，恢复未确认：'+String(recovery))}
    throw error
  }
}
export function approvalPreview(storage: Storage, command: string, payload: any, ctx: ApprovalPreviewContext) {
  if(command==='get_agent_action_policies'){ctx.check(null,'settings','view');return structuredClone(agentActionPolicies)}
  const before=storage?.getItem(previewAuditKey), document=readPreviewAuditDocument(storage)
  const l1Rows=document.agentL1Policies??[]
  if(!Array.isArray(l1Rows) || new Set(l1Rows.map(r=>`${r?.company_id}:${r?.action_code}`)).size!==l1Rows.length)throw Error('L1 策略存储损坏或重复')
  l1Rows.forEach(mapAgentL1AutoAllowPolicy)
  const company=(value:any)=>{if(typeof value!=='string'||!value.trim())throw Error('必须指定活动账套');return value}
  const upsert=(companyId:string,actionCode:string)=>({company_id:companyId,action_code:actionCode,enabled:true,updated_by:ctx.actor,updated_at:new Date().toISOString()})
  if(command==='get_agent_l1_auto_allow_policies'){
    keys(payload,['companyId']);const id=company(payload.companyId);ctx.check(id,'settings','view')
    return L1_AGENT_ACTION_CODES.map(code=>l1Rows.find(r=>r.company_id===id&&r.action_code===code)??{company_id:id,action_code:code,enabled:false,updated_by:null,updated_at:null})
  }
  if(command==='set_agent_l1_auto_allow_policy'){
    const raw=payload.input;keys(raw,['company_id','action_code','enabled']);const id=company(raw.company_id)
    if(!isL1AgentActionCode(raw.action_code)||typeof raw.enabled!=='boolean')throw Error('仅 L1 动作支持配置同类草稿自动放行，L0/L2/L3 策略不可更改')
    const guard=()=>ctx.check(id,'settings','edit');guard()
    const row={...upsert(id,raw.action_code),enabled:raw.enabled};mapAgentL1AutoAllowPolicy(row)
    const log={id:crypto.randomUUID(),company_id:id,module_name:'智能体授权',action:'更新 L1 自动放行策略',object_ref:`${id}:${raw.action_code}`,risk_level:'medium',result:'success',detail:JSON.stringify({action_code:raw.action_code,enabled:raw.enabled}),operator:ctx.actor,created_at:row.updated_at}
    commit(storage,before,JSON.stringify({...document,agentL1Policies:[...l1Rows.filter(r=>r.company_id!==id||r.action_code!==raw.action_code),row],operationAuditLogs:[log,...(document.operationAuditLogs??[])]}),guard)
    return row
  }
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
    guard=()=>{ctx.check(original.companyId,'vouchers','approve');ctx.check(original.companyId,p.resource,p.decisionAction);if(decision.allowSimilarDraft)ctx.check(original.companyId,'settings','edit');ctx.period(original.companyId,original.period,original.periodId);ctx.targets(p.targetKind,original.targetIds,original.companyId,original.period,original.periodId)}
    guard()
    row={...rows[index],status:raw.decision,allow_similar_draft:decision.allowSimilarDraft?1:0,decision_reason:decision.decisionReason?.trim()||null,rule_suggestion_status:p.authorizationLevel==='L1'&&raw.decision==='rejected'?'pending_review':null,decided_by:ctx.actor,decided_at:now,updated_at:now}
    action='决策智能体审批'
  }else throw Error('审批命令无效')
  if(!ctx.actor?.trim())throw Error('缺少实际审批操作人')
  mapApprovalRecord(row)
  const next=command==='create_approval_record'?[...rows,row]:rows.map(old=>old.id===row.id?row:old)
  const log={id:crypto.randomUUID(),company_id:row.company_id,module_name:'智能体审批',action,object_ref:row.id,risk_level:'high',result:'success',operator:ctx.actor,created_at:now,detail:JSON.stringify({action_code:row.action_code,authorization_level:row.authorization_level,snapshot_fingerprint:row.snapshot_fingerprint,decision_reason:row.decision_reason,status:row.status})}
  const agentL1Policies=row.allow_similar_draft===1?[...l1Rows.filter(r=>r.company_id!==row.company_id||r.action_code!==row.action_code),upsert(row.company_id,row.action_code)]:l1Rows
  const encoded=JSON.stringify({...document,agentL1Policies,approvalRecords:next,operationAuditLogs:[log,...(document.operationAuditLogs??[])]})
  commit(storage,before,encoded,guard)
  return row
}
