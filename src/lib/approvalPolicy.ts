import policyJson from './agentActionPolicies.json?raw'

export type ApprovalLevel = 'L0' | 'L1' | 'L2' | 'L3'
export type AgentActionCode = 'query_invoices' | 'query_bank_transactions' | 'query_ledgers_and_reports' | 'export_local_report' | 'suggest_voucher_draft' | 'suggest_invoice_bank_matching' | 'approve_voucher' | 'reverse_approve_voucher' | 'reverse_voucher' | 'restore_voucher' | 'close_period' | 'reopen_period' | 'agency_batch_close_period' | 'submit_tax_declaration' | 'permanent_delete_voucher' | 'delete_company_vouchers' | 'deliver_external_report'
export interface AgentActionPolicy {
  readonly actionCode: AgentActionCode
  readonly authorizationLevel: ApprovalLevel
  readonly label: string
  readonly resource: string
  readonly createAction: string
  readonly decisionAction: string
  readonly targetKind: 'none' | 'voucher' | 'period' | 'tax_task' | 'company'
  readonly requiresSecondConfirmation: boolean
  readonly supportsSimilarDraft: boolean
}
export const agentActionPolicies: readonly AgentActionPolicy[] = Object.freeze(JSON.parse(policyJson).map((row: AgentActionPolicy) => Object.freeze(row)))
export function getAgentActionPolicy(code: string): AgentActionPolicy {
  const policy = agentActionPolicies.find(row => row.actionCode === code)
  if (!policy) throw Error('智能体动作编码无效')
  return policy
}
export function validateAgentPolicies(value: unknown): readonly AgentActionPolicy[] {
  if (!Array.isArray(value) || value.length!==agentActionPolicies.length || value.some((row,index)=>!row || Object.keys(row).length!==Object.keys(agentActionPolicies[index]).length || Object.entries(agentActionPolicies[index]).some(([key,v])=>row[key]!==v))) throw Error('服务端动作定级与当前客户端不一致')
  return agentActionPolicies
}
export const isLocalExportWithoutApproval = (code: AgentActionCode) => code === 'export_local_report' && getAgentActionPolicy(code).authorizationLevel === 'L0'
export type L1AgentActionCode = 'suggest_voucher_draft' | 'suggest_invoice_bank_matching'
export const L1_AGENT_ACTION_CODES = Object.freeze(agentActionPolicies.filter(p => p.authorizationLevel === 'L1').map(p => p.actionCode as L1AgentActionCode))
export const isL1AgentActionCode = (code: unknown): code is L1AgentActionCode => typeof code === 'string' && L1_AGENT_ACTION_CODES.includes(code as L1AgentActionCode)
export interface AgentL1AutoAllowPolicy {
  companyId: string; actionCode: L1AgentActionCode; enabled: boolean; updatedBy: string | null; updatedAt: string | null
}
export interface SetAgentL1AutoAllowInput { companyId: string; actionCode: L1AgentActionCode; enabled: boolean }
export function mapAgentL1AutoAllowPolicy(raw: any): AgentL1AutoAllowPolicy {
  if (!raw || !text(raw.company_id) || !isL1AgentActionCode(raw.action_code) || typeof raw.enabled !== 'boolean' || !(raw.updated_by == null && raw.updated_at == null && !raw.enabled || text(raw.updated_by,512) && text(raw.updated_at))) throw Error('L1 授权策略字段或定级无效')
  return { companyId:raw.company_id, actionCode:raw.action_code, enabled:raw.enabled, updatedBy:raw.updated_by??null, updatedAt:raw.updated_at??null }
}
export function l1RejectionKeyword(record: ApprovalRecord): string {
  for (const key of ['keyword','counterparty','summary','title']) {
    const value = Object.prototype.hasOwnProperty.call(record.summary,key) ? record.summary[key] : null
    if (typeof value === 'string' && value.trim()) return [...value.trim()].slice(0,200).join('')
  }
  return ''
}
export function draftRuleFromL1Rejection(record: ApprovalRecord) {
  if (record.authorizationLevel !== 'L1' || !isL1AgentActionCode(record.actionCode) || record.status !== 'rejected' || record.ruleSuggestionStatus !== 'pending_review' || !record.decisionReason?.trim()) throw Error('仅可从待人工确认的 L1 拒绝记录起草')
  return { ruleName:`[L1拒绝建议] ${getAgentActionPolicy(record.actionCode).label} (${record.period})`, keyword:l1RejectionKeyword(record), notes:`来源审批单：${record.id}\n拒绝原因：${record.decisionReason}\n请人工复核匹配条件与处理目标，不代表自动执行。`, isEnabled:false as const }
}
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired'
export interface ApprovalRecord {
  id: string; companyId: string; period: string; periodId: string; actionCode: AgentActionCode; authorizationLevel: ApprovalLevel; initiatorKind: 'agent'; status: ApprovalStatus
  targetIds: string[]; summary: Record<string, unknown>; evidenceRefs: (string | Record<string, unknown>)[]; snapshotFingerprint: string; allowSimilarDraft: boolean
  decisionReason: string | null; ruleSuggestionStatus: 'pending_review' | null; createdBy: string; decidedBy: string | null; decidedAt: string | null; createdAt: string; updatedAt: string
}
export interface CreateApprovalInput {
  companyId: string; period: string; periodId: string; actionCode: AgentActionCode; targetIds: string[]; summary: Record<string, unknown>; evidenceRefs: (string | Record<string, unknown>)[]; snapshotFingerprint: string
}
export interface ApprovalContext { expectedCompanyId: string; expectedPeriod: string; expectedSnapshotFingerprint: string }
type DecisionContext = ApprovalContext & { id: string; decisionReason?: string }
export type DecideApprovalInput = DecisionContext & (
  { authorizationLevel: 'L1'; decision: 'approved'; allowSimilarDraft?: boolean; secondConfirmation?: false } |
  { authorizationLevel: 'L1'; decision: 'rejected'; allowSimilarDraft?: false; secondConfirmation?: false } |
  { authorizationLevel: 'L2'; decision: 'approved' | 'rejected'; allowSimilarDraft?: false; secondConfirmation?: false } |
  { authorizationLevel: 'L3'; decision: 'approved'; allowSimilarDraft?: false; secondConfirmation: true } |
  { authorizationLevel: 'L3'; decision: 'rejected'; allowSimilarDraft?: false; secondConfirmation?: false }
)
const text = (value: unknown, max = 128): value is string => typeof value === 'string' && Boolean(value.trim()) && [...value].length <= max
export function validateApprovalPeriod(period: unknown) {
  if (typeof period !== 'string' || !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(period) || period.startsWith('0000')) throw Error('审批账期无效')
}
export function validateApprovalDecisionReason(decision: string, reason: unknown): string | null {
  if (reason != null && (typeof reason !== 'string' || [...reason].length > 2000)) throw Error('审批原因无效')
  const value = typeof reason === 'string' ? reason.trim() : ''
  if (decision === 'rejected' && !value) throw Error('拒绝审批必须填写有效原因')
  return value || null
}
export function mapApprovalRecord(raw: any): ApprovalRecord {
  const policy=getAgentActionPolicy(raw?.action_code)
  if (raw.authorization_level!==policy.authorizationLevel || raw.initiator_kind!=='agent' || !['pending','approved','rejected','expired'].includes(raw.status) || ![0,1].includes(raw.allow_similar_draft) || raw.allow_similar_draft===1 && (policy.authorizationLevel!=='L1'||raw.status!=='approved')) throw Error('审批记录定级或状态损坏')
  validateApprovalPeriod(raw.period)
  const parsed={targetIds:JSON.parse(raw.target_ids_json),summary:JSON.parse(raw.summary_json),evidenceRefs:JSON.parse(raw.evidence_refs_json)}
  validateCreateApproval({companyId:raw.company_id,period:raw.period,periodId:raw.period_id,actionCode:raw.action_code,snapshotFingerprint:raw.snapshot_fingerprint,...parsed})
  validateApprovalDecisionReason(raw.status, raw.decision_reason)
  if (!text(raw.id) || !text(raw.created_by,512) || !text(raw.created_at,128) || !text(raw.updated_at,128) || raw.decision_reason!=null && typeof raw.decision_reason!=='string' || raw.status==='rejected' && !raw.decision_reason?.trim() || raw.status==='pending' && (raw.decided_by!=null||raw.decided_at!=null||raw.decision_reason!=null||raw.rule_suggestion_status!=null) || raw.status!=='pending' && (!text(raw.decided_by,512)||!text(raw.decided_at,128)) || (raw.rule_suggestion_status??null)!==(policy.authorizationLevel==='L1'&&raw.status==='rejected'?'pending_review':null)) throw Error('审批记录决策留痕损坏')
  return { id:raw.id,companyId:raw.company_id,period:raw.period,periodId:raw.period_id,actionCode:raw.action_code,authorizationLevel:raw.authorization_level,initiatorKind:'agent',status:raw.status,...parsed,snapshotFingerprint:raw.snapshot_fingerprint,allowSimilarDraft:raw.allow_similar_draft===1,decisionReason:raw.decision_reason??null,ruleSuggestionStatus:raw.rule_suggestion_status??null,createdBy:raw.created_by,decidedBy:raw.decided_by??null,decidedAt:raw.decided_at??null,createdAt:raw.created_at,updatedAt:raw.updated_at }
}
function compact(value: unknown, depth = 0): boolean {
  if (depth > 3) return false
  if (Array.isArray(value)) return value.length <= 20 && value.every(item => (item === null || typeof item !== 'object') && compact(item, depth + 1))
  if (value && typeof value === 'object') return Object.keys(value).length <= 30 && Object.entries(value).every(([key,item]) => !['rows','entries','lines','response_payload'].includes(key) && compact(item,depth + 1))
  return typeof value === 'string' ? [...value].length <= 1000 : value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)
}
export function validateCreateApproval(input: CreateApprovalInput) {
  const allowed = ['companyId','period','periodId','actionCode','targetIds','summary','evidenceRefs','snapshotFingerprint']
  if (!input || Object.keys(input).some(key => !allowed.includes(key))) throw Error('审批创建字段无效，不能伪造定级、发起人或状态')
  const p = getAgentActionPolicy(input.actionCode)
  validateApprovalPeriod(input.period)
  if (p.authorizationLevel === 'L0') throw Error('L0 自动执行，不创建待审批记录')
  if (!text(input.companyId) || !text(input.periodId) || !text(input.snapshotFingerprint,256) || !Array.isArray(input.targetIds) || input.targetIds.length > 1000 || input.targetIds.some(id => !text(id)) || new Set(input.targetIds).size !== input.targetIds.length) throw Error('审批范围、指纹或受影响对象ID无效')
  if (!input.summary || Array.isArray(input.summary) || typeof input.summary !== 'object' || !compact(input.summary) || !Array.isArray(input.evidenceRefs) || input.evidenceRefs.length > 100 || input.evidenceRefs.some(ref => typeof ref !== 'string' && (!ref || typeof ref !== 'object' || Array.isArray(ref)) || !compact(ref))) throw Error('审批只允许精简摘要与依据引用')
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
  if (size(input.summary)>8192 || size(input.evidenceRefs)>65536 || size(input.targetIds)>131072) throw Error('审批摘要或依据过大')
  return p
}
export function assertApprovalContextMatches(record: ApprovalRecord, context: ApprovalContext) {
  if (!text(context.expectedCompanyId) || !text(context.expectedSnapshotFingerprint,256) || record.companyId !== context.expectedCompanyId || record.period !== context.expectedPeriod || record.snapshotFingerprint !== context.expectedSnapshotFingerprint) throw Error('审批账套、账期或快照不一致')
  validateApprovalPeriod(context.expectedPeriod)
}
export function validateApprovalDecision(record: ApprovalRecord, input: DecideApprovalInput) {
  const allowed = ['id','expectedCompanyId','expectedPeriod','expectedSnapshotFingerprint','authorizationLevel','decision','decisionReason','allowSimilarDraft','secondConfirmation']
  if (!input || Object.keys(input).some(key => !allowed.includes(key))) throw Error('审批决策字段无效')
  assertApprovalContextMatches(record,input)
  const p=getAgentActionPolicy(record.actionCode)
  if (input.id !== record.id || record.status !== 'pending' || record.initiatorKind !== 'agent' || record.authorizationLevel !== p.authorizationLevel || input.authorizationLevel !== p.authorizationLevel || !['approved','rejected'].includes(input.decision)) throw Error('审批定级、身份或状态无效')
  if (input.allowSimilarDraft !== undefined && typeof input.allowSimilarDraft !== 'boolean' || input.secondConfirmation !== undefined && typeof input.secondConfirmation !== 'boolean') throw Error('审批授权选项无效')
  if (input.allowSimilarDraft && (p.authorizationLevel !== 'L1' || input.decision !== 'approved')) throw Error('仅 L1 批准支持同类草稿授权')
  if (p.authorizationLevel === 'L3' && input.decision === 'approved' && !input.secondConfirmation) throw Error('L3 批准必须二次确认')
  validateApprovalDecisionReason(input.decision,input.decisionReason)
  return p
}
