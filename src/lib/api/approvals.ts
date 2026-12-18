import { invoke } from '../tauri'
import { mapApprovalRecord, mapAgentL1AutoAllowPolicy, isL1AgentActionCode, L1_AGENT_ACTION_CODES, validateAgentPolicies, validateApprovalDecisionReason, validateCreateApproval, type AgentL1AutoAllowPolicy, type SetAgentL1AutoAllowInput, type ApprovalRecord, type CreateApprovalInput, type DecideApprovalInput } from '../approvalPolicy'
import type { ApiResponse } from './shared'

async function response<T>(work:()=>Promise<T>):Promise<ApiResponse<T>> {try{return{success:true,data:await work()}}catch(error){return{success:false,error:String(error)}}}
export const approvalsApi = {
  getPolicies: () => response(async () => validateAgentPolicies(await invoke('get_agent_action_policies'))),
  getL1AutoAllowPolicies: (companyId:string):Promise<ApiResponse<AgentL1AutoAllowPolicy[]>> => response(async () => {
    if(!companyId?.trim())throw Error('必须指定活动账套')
    const raw=await invoke<any[]>('get_agent_l1_auto_allow_policies',{companyId})
    if(!Array.isArray(raw))throw Error('L1 策略列表无效')
    const rows=raw.map(mapAgentL1AutoAllowPolicy)
    if(rows.length!==L1_AGENT_ACTION_CODES.length || new Set(rows.map(r=>r.actionCode)).size!==rows.length || rows.some(r=>r.companyId!==companyId))throw Error('L1 策略归属或完整性异常')
    return rows
  }),
  setL1AutoAllowPolicy: (input:SetAgentL1AutoAllowInput):Promise<ApiResponse<AgentL1AutoAllowPolicy>> => response(async () => {
    if(!input.companyId?.trim() || !isL1AgentActionCode(input.actionCode) || typeof input.enabled!=='boolean')throw Error('仅 L1 动作支持配置同类草稿自动放行')
    const row=mapAgentL1AutoAllowPolicy(await invoke('set_agent_l1_auto_allow_policy',{input:{company_id:input.companyId,action_code:input.actionCode,enabled:input.enabled}}))
    if(row.companyId!==input.companyId || row.actionCode!==input.actionCode || row.enabled!==input.enabled)throw Error('L1 策略回读不一致，请刷新核对')
    return row
  }),
  getRecords: (filters: {companyId:string;period?:string;status?:string;actionCode?:string}) => response(async () => {
    if (!filters.companyId?.trim()) throw Error('必须指定审批账套')
    const rows=await invoke<any[]>('get_approval_records',filters)
    if(!Array.isArray(rows))throw Error('审批列表无效')
    const records=rows.map(mapApprovalRecord)
    if(new Set(records.map(r=>r.id)).size!==records.length || records.some(r=>r.companyId!==filters.companyId || filters.period&&r.period!==filters.period || filters.status&&r.status!==filters.status || filters.actionCode&&r.actionCode!==filters.actionCode))throw Error('审批列表不属于查询范围')
    return records
  }),
  createRecord: (input:CreateApprovalInput) => response(async () => {
    const p=validateCreateApproval(input)
    const raw=await invoke('create_approval_record',{input:{company_id:input.companyId,period:input.period,period_id:input.periodId,action_code:input.actionCode,target_ids_json:JSON.stringify(input.targetIds),summary_json:JSON.stringify(input.summary),evidence_refs_json:JSON.stringify(input.evidenceRefs),snapshot_fingerprint:input.snapshotFingerprint}})
    const row=mapApprovalRecord(raw)
    if(row.companyId!==input.companyId||row.period!==input.period||row.periodId!==input.periodId||row.actionCode!==input.actionCode||row.authorizationLevel!==p.authorizationLevel||row.status!=='pending'||row.snapshotFingerprint!==input.snapshotFingerprint||JSON.stringify(row.targetIds)!==JSON.stringify(input.targetIds)||JSON.stringify(row.summary)!==JSON.stringify(input.summary)||JSON.stringify(row.evidenceRefs)!==JSON.stringify(input.evidenceRefs))throw Error('审批创建回读不一致，请刷新核查，勿重复创建')
    return row
  }),
  decideRecord: (input:DecideApprovalInput) => response(async () => {
    // Backend derives the level from the immutable record; this hint is never trusted by the server.
    if (!['L1','L2','L3'].includes(input.authorizationLevel) || input.allowSimilarDraft && (input.authorizationLevel!=='L1'||input.decision!=='approved') || input.authorizationLevel==='L3'&&input.decision==='approved'&&!input.secondConfirmation) throw Error('审批授权级别或二次确认无效')
    const allowed=['id','expectedCompanyId','expectedPeriod','expectedSnapshotFingerprint','authorizationLevel','decision','decisionReason','allowSimilarDraft','secondConfirmation']
    if(Object.keys(input).some(key=>!allowed.includes(key)))throw Error('审批决策字段无效')
    validateApprovalDecisionReason(input.decision,input.decisionReason)
    const row=mapApprovalRecord(await invoke('decide_approval_record',{input:{id:input.id,expected_company_id:input.expectedCompanyId,expected_period:input.expectedPeriod,expected_snapshot_fingerprint:input.expectedSnapshotFingerprint,decision:input.decision,decision_reason:input.decisionReason,allow_similar_draft:input.allowSimilarDraft??false,second_confirmation:input.secondConfirmation??false}}))
    if(row.id!==input.id||row.companyId!==input.expectedCompanyId||row.period!==input.expectedPeriod||row.snapshotFingerprint!==input.expectedSnapshotFingerprint||row.authorizationLevel!==input.authorizationLevel||row.status!==input.decision||row.allowSimilarDraft!==(input.allowSimilarDraft??false)||(row.decisionReason??'')!==(input.decisionReason?.trim()||''))throw Error('审批决策回读不一致，请刷新核对，勿重复决策')
    return row
  }),
}
