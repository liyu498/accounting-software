import { invoke } from "../tauri";
import { automationJobSnapshot, aiProviderSnapshot } from "../aiOperationsWorkflow.js";
import { ruleSuggestionFingerprint, ruleSuggestionKind } from '../ruleBatchEvidence.js';
import { approvalsApi } from './approvals';
import type { ApiResponse } from './shared';

export interface AutomationJob {
  failureCategory: string | null;
  id: string;
  companyId: string;
  companyName: string | null;
  period: string | null;
  jobType: string;
  sourceModule: string;
  sourceId: string | null;
  sourceFile: string | null;
  suggestionNo: string | null;
  debitSubject: string | null;
  creditSubject: string | null;
  suggestionAmount: number | null;
  generatedVoucherId: string | null;
  generatedVoucherNumber: string | null;
  status: string;
  confidence: number | null;
  resultSummary: string | null;
  riskLevel: string;
  reviewer: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiProviderConfig {
  id: string;
  companyId: string;
  providerName: string;
  providerType: string;
  endpoint: string;
  model: string;
  credentialEnv: string;
  timeoutSeconds: number;
  maxFileBytes: number;
  isEnabled: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaxDeclarationTask {
  id: string;
  companyId: string;
  companyName: string | null;
  period: string;
  taxType: string;
  formName: string;
  collectStatus: string;
  validationStatus: string;
  declarationStatus: string;
  sourceSnapshot: string | null;
  taxableAmount: number;
  deductionAmount: number;
  payableAmount: number;
  riskCount: number;
  adapterCode: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  receiptNo: string | null;
  paymentStatus: string;
  paymentNo: string | null;
  receiptReceivedAt: string | null;
  snapshotVersion: number;
  snapshotFingerprint: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExternalInvoiceSyncItem {
  id: string;
  batchId: string;
  companyId: string;
  externalInvoiceId: string;
  invoiceType: string;
  invoiceCode: string | null;
  invoiceNo: string;
  invoiceDate: string;
  sellerName: string | null;
  sellerTaxId: string | null;
  buyerName: string | null;
  buyerTaxId: string | null;
  amount: number;
  taxAmount: number;
  totalAmount: number;
  taxRate: number | null;
  currency: string;
  reviewStatus: string;
  duplicateInvoiceId: string | null;
  payloadChecksum: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  importedInvoiceId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExternalInvoiceSyncResult {
  batchId: string;
  stagedCount: number;
  duplicateCount: number;
  nextCursor: string | null;
}

export interface ExternalBankSyncItem {
  id: string;
  batchId: string;
  companyId: string;
  externalTransactionId: string;
  accountMask: string;
  transactionDate: string;
  valueDate: string | null;
  direction: "income" | "expense";
  amount: number;
  currency: string;
  counterpartyName: string | null;
  counterpartyAccountMask: string | null;
  bankReference: string | null;
  summary: string | null;
  balance: number | null;
  reviewStatus: string;
  duplicateTransactionId: string | null;
  payloadChecksum: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  importedTransactionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExternalBankSyncResult {
  batchId: string;
  stagedCount: number;
  duplicateCount: number;
  nextCursor: string | null;
}

export interface TaxDeadlineRule {
  id: string;
  companyId: string;
  taxType: string;
  filingFrequency: string;
  dueMonthOffset: number;
  dueDay: number;
  adjustmentPolicy: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  sourceName: string;
  sourceUrl: string | null;
  isActive: boolean;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaxCalendarDay {
  id: string;
  companyId: string;
  calendarDate: string;
  dayType: string;
  reason: string;
  sourceName: string;
  sourceUrl: string | null;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaxDeclarationSchedule {
  taskId: string;
  taxType: string;
  formName: string;
  period: string;
  dueDate: string | null;
  ruleId: string | null;
  filingFrequency: string | null;
  calculationBasis: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  configurationStatus: string;
}

export interface AdapterAuthorization {
  id: string;
  companyId: string;
  companyName: string | null;
  adapterType: string;
  adapterCode: string;
  region: string | null;
  authStatus: string;
  accountMask: string | null;
  loginIdentity: string | null;
  capabilityScope: string | null;
  lastCheckedAt: string | null;
  expiresAt: string | null;
  riskMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdapterProviderConfig {
  id: string;
  companyId: string;
  authorizationId: string;
  providerName: string;
  endpoint: string;
  credentialEnv: string;
  timeoutSeconds: number;
  isEnabled: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OperationAuditLog {
  id: string;
  companyId: string | null;
  companyName: string | null;
  moduleName: string;
  action: string;
  objectRef: string | null;
  riskLevel: string;
  result: string;
  detail: string | null;
  operator: string | null;
  createdAt: string;
}

export type RawAutomationJob = {
  failure_category?: string | null;
  id: string;
  company_id: string;
  company_name: string | null;
  period: string | null;
  job_type: string;
  source_module: string;
  source_id: string | null;
  source_file: string | null;
  suggestion_no: string | null;
  debit_subject: string | null;
  credit_subject: string | null;
  suggestion_amount: number | null;
  generated_voucher_id: string | null;
  generated_voucher_number: string | null;
  status: string;
  confidence: number | null;
  result_summary: string | null;
  risk_level: string;
  reviewer: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

type RawAiProviderConfig = {
  id: string;
  company_id: string;
  provider_name: string;
  provider_type: string;
  endpoint: string;
  model: string;
  credential_env: string;
  timeout_seconds: number;
  max_file_bytes: number;
  is_enabled: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

type RawTaxDeclarationTask = {
  id: string;
  company_id: string;
  company_name: string | null;
  period: string;
  tax_type: string;
  form_name: string;
  collect_status: string;
  validation_status: string;
  declaration_status: string;
  source_snapshot: string | null;
  taxable_amount: number;
  deduction_amount: number;
  payable_amount: number;
  risk_count: number;
  adapter_code: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  receipt_no: string | null;
  payment_status: string;
  payment_no: string | null;
  receipt_received_at: string | null;
  snapshot_version: number;
  snapshot_fingerprint: string | null;
  created_at: string;
  updated_at: string;
};

type RawExternalInvoiceSyncItem = {
  id: string;
  batch_id: string;
  company_id: string;
  external_invoice_id: string;
  invoice_type: string;
  invoice_code: string | null;
  invoice_no: string;
  invoice_date: string;
  seller_name: string | null;
  seller_tax_id: string | null;
  buyer_name: string | null;
  buyer_tax_id: string | null;
  amount: number;
  tax_amount: number;
  total_amount: number;
  tax_rate: number | null;
  currency: string;
  review_status: string;
  duplicate_invoice_id: string | null;
  payload_checksum: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  imported_invoice_id: string | null;
  created_at: string;
  updated_at: string;
};

type RawExternalInvoiceSyncResult = {
  batch_id: string;
  staged_count: number;
  duplicate_count: number;
  next_cursor: string | null;
};

type RawExternalBankSyncItem = {
  id: string;
  batch_id: string;
  company_id: string;
  external_transaction_id: string;
  account_mask: string;
  transaction_date: string;
  value_date: string | null;
  direction: "income" | "expense";
  amount: number;
  currency: string;
  counterparty_name: string | null;
  counterparty_account_mask: string | null;
  bank_reference: string | null;
  summary: string | null;
  balance: number | null;
  review_status: string;
  duplicate_transaction_id: string | null;
  payload_checksum: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  imported_transaction_id: string | null;
  created_at: string;
  updated_at: string;
};

type RawExternalBankSyncResult = {
  batch_id: string;
  staged_count: number;
  duplicate_count: number;
  next_cursor: string | null;
};

type RawTaxDeadlineRule = {
  id: string;
  company_id: string;
  tax_type: string;
  filing_frequency: string;
  due_month_offset: number;
  due_day: number;
  adjustment_policy: string;
  effective_from: string;
  effective_to: string | null;
  source_name: string;
  source_url: string | null;
  is_active: number;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

type RawTaxCalendarDay = {
  id: string;
  company_id: string;
  calendar_date: string;
  day_type: string;
  reason: string;
  source_name: string;
  source_url: string | null;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

type RawTaxDeclarationSchedule = {
  task_id: string;
  tax_type: string;
  form_name: string;
  period: string;
  due_date: string | null;
  rule_id: string | null;
  filing_frequency: string | null;
  calculation_basis: string | null;
  source_name: string | null;
  source_url: string | null;
  configuration_status: string;
};

export type RawAdapterAuthorization = {
  id: string;
  company_id: string;
  company_name: string | null;
  adapter_type: string;
  adapter_code: string;
  region: string | null;
  auth_status: string;
  account_mask: string | null;
  login_identity: string | null;
  capability_scope: string | null;
  last_checked_at: string | null;
  expires_at: string | null;
  risk_message: string | null;
  created_at: string;
  updated_at: string;
};

type RawAdapterProviderConfig = {
  id: string;
  company_id: string;
  authorization_id: string;
  provider_name: string;
  endpoint: string;
  credential_env: string;
  timeout_seconds: number;
  is_enabled: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

export type RawOperationAuditLog = {
  id: string;
  company_id: string | null;
  company_name: string | null;
  module_name: string;
  action: string;
  object_ref: string | null;
  risk_level: string;
  result: string;
  detail: string | null;
  operator: string | null;
  created_at: string;
};

export const mapAutomationJob = (item: RawAutomationJob): AutomationJob => ({
  failureCategory: item.failure_category ?? null,
  id: item.id,
  companyId: item.company_id,
  companyName: item.company_name,
  period: item.period,
  jobType: item.job_type,
  sourceModule: item.source_module,
  sourceId: item.source_id,
  sourceFile: item.source_file,
  suggestionNo: item.suggestion_no,
  debitSubject: item.debit_subject,
  creditSubject: item.credit_subject,
  suggestionAmount: item.suggestion_amount,
  generatedVoucherId: item.generated_voucher_id,
  generatedVoucherNumber: item.generated_voucher_number,
  status: item.status,
  confidence: item.confidence,
  resultSummary: item.result_summary,
  riskLevel: item.risk_level,
  reviewer: item.reviewer,
  createdBy: item.created_by,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapAiProviderConfig = (
  item: RawAiProviderConfig,
): AiProviderConfig => ({
  id: item.id,
  companyId: item.company_id,
  providerName: item.provider_name,
  providerType: item.provider_type,
  endpoint: item.endpoint,
  model: item.model,
  credentialEnv: item.credential_env,
  timeoutSeconds: item.timeout_seconds,
  maxFileBytes: item.max_file_bytes,
  isEnabled: item.is_enabled === 1,
  createdBy: item.created_by,
  updatedBy: item.updated_by,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapTaxDeclarationTask = (
  item: RawTaxDeclarationTask,
): TaxDeclarationTask => ({
  id: item.id,
  companyId: item.company_id,
  companyName: item.company_name,
  period: item.period,
  taxType: item.tax_type,
  formName: item.form_name,
  collectStatus: item.collect_status,
  validationStatus: item.validation_status,
  declarationStatus: item.declaration_status,
  sourceSnapshot: item.source_snapshot,
  taxableAmount: item.taxable_amount,
  deductionAmount: item.deduction_amount,
  payableAmount: item.payable_amount,
  riskCount: item.risk_count,
  adapterCode: item.adapter_code,
  confirmedBy: item.confirmed_by,
  confirmedAt: item.confirmed_at,
  receiptNo: item.receipt_no,
  paymentStatus: item.payment_status,
  paymentNo: item.payment_no,
  receiptReceivedAt: item.receipt_received_at,
  snapshotVersion: item.snapshot_version,
  snapshotFingerprint: item.snapshot_fingerprint,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapExternalInvoiceSyncItem = (
  item: RawExternalInvoiceSyncItem,
): ExternalInvoiceSyncItem => ({
  id: item.id,
  batchId: item.batch_id,
  companyId: item.company_id,
  externalInvoiceId: item.external_invoice_id,
  invoiceType: item.invoice_type,
  invoiceCode: item.invoice_code,
  invoiceNo: item.invoice_no,
  invoiceDate: item.invoice_date,
  sellerName: item.seller_name,
  sellerTaxId: item.seller_tax_id,
  buyerName: item.buyer_name,
  buyerTaxId: item.buyer_tax_id,
  amount: item.amount,
  taxAmount: item.tax_amount,
  totalAmount: item.total_amount,
  taxRate: item.tax_rate,
  currency: item.currency,
  reviewStatus: item.review_status,
  duplicateInvoiceId: item.duplicate_invoice_id,
  payloadChecksum: item.payload_checksum,
  reviewedBy: item.reviewed_by,
  reviewedAt: item.reviewed_at,
  reviewNote: item.review_note,
  importedInvoiceId: item.imported_invoice_id,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapExternalBankSyncItem = (
  item: RawExternalBankSyncItem,
): ExternalBankSyncItem => ({
  id: item.id,
  batchId: item.batch_id,
  companyId: item.company_id,
  externalTransactionId: item.external_transaction_id,
  accountMask: item.account_mask,
  transactionDate: item.transaction_date,
  valueDate: item.value_date,
  direction: item.direction,
  amount: item.amount,
  currency: item.currency,
  counterpartyName: item.counterparty_name,
  counterpartyAccountMask: item.counterparty_account_mask,
  bankReference: item.bank_reference,
  summary: item.summary,
  balance: item.balance,
  reviewStatus: item.review_status,
  duplicateTransactionId: item.duplicate_transaction_id,
  payloadChecksum: item.payload_checksum,
  reviewedBy: item.reviewed_by,
  reviewedAt: item.reviewed_at,
  reviewNote: item.review_note,
  importedTransactionId: item.imported_transaction_id,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapTaxDeadlineRule = (item: RawTaxDeadlineRule): TaxDeadlineRule => ({
  id: item.id,
  companyId: item.company_id,
  taxType: item.tax_type,
  filingFrequency: item.filing_frequency,
  dueMonthOffset: item.due_month_offset,
  dueDay: item.due_day,
  adjustmentPolicy: item.adjustment_policy,
  effectiveFrom: item.effective_from,
  effectiveTo: item.effective_to,
  sourceName: item.source_name,
  sourceUrl: item.source_url,
  isActive: item.is_active === 1,
  updatedBy: item.updated_by,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapTaxCalendarDay = (item: RawTaxCalendarDay): TaxCalendarDay => ({
  id: item.id,
  companyId: item.company_id,
  calendarDate: item.calendar_date,
  dayType: item.day_type,
  reason: item.reason,
  sourceName: item.source_name,
  sourceUrl: item.source_url,
  updatedBy: item.updated_by,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapTaxDeclarationSchedule = (
  item: RawTaxDeclarationSchedule,
): TaxDeclarationSchedule => ({
  taskId: item.task_id,
  taxType: item.tax_type,
  formName: item.form_name,
  period: item.period,
  dueDate: item.due_date,
  ruleId: item.rule_id,
  filingFrequency: item.filing_frequency,
  calculationBasis: item.calculation_basis,
  sourceName: item.source_name,
  sourceUrl: item.source_url,
  configurationStatus: item.configuration_status,
});

export const mapAdapterAuthorization = (
  item: RawAdapterAuthorization,
): AdapterAuthorization => ({
  id: item.id,
  companyId: item.company_id,
  companyName: item.company_name,
  adapterType: item.adapter_type,
  adapterCode: item.adapter_code,
  region: item.region,
  authStatus: item.auth_status,
  accountMask: item.account_mask,
  loginIdentity: item.login_identity,
  capabilityScope: item.capability_scope,
  lastCheckedAt: item.last_checked_at,
  expiresAt: item.expires_at,
  riskMessage: item.risk_message,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapAdapterProviderConfig = (
  item: RawAdapterProviderConfig,
): AdapterProviderConfig => ({
  id: item.id,
  companyId: item.company_id,
  authorizationId: item.authorization_id,
  providerName: item.provider_name,
  endpoint: item.endpoint,
  credentialEnv: item.credential_env,
  timeoutSeconds: item.timeout_seconds,
  isEnabled: item.is_enabled === 1,
  createdBy: item.created_by,
  updatedBy: item.updated_by,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

export const mapOperationAuditLog = (
  item: RawOperationAuditLog,
): OperationAuditLog => ({
  id: item.id,
  companyId: item.company_id,
  companyName: item.company_name,
  moduleName: item.module_name,
  action: item.action,
  objectRef: item.object_ref,
  riskLevel: item.risk_level,
  result: item.result,
  detail: item.detail,
  operator: item.operator,
  createdAt: item.created_at,
});

export const automationApi = {
  getAutomationJobs: async (filters: {
    companyId: string;
    period?: string;
    status?: string;
  }): Promise<ApiResponse<AutomationJob[]>> => {
    try {
      const result = (await invoke("get_automation_jobs", {
        companyId: filters.companyId,
        period: filters.period,
        status: filters.status,
      })) as RawAutomationJob[];
      return { success: true, data: result.map(mapAutomationJob) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  createAutomationJob: async (input: {
    failureCategory?: string | null;
    companyId: string;
    period?: string;
    jobType: string;
    sourceModule: string;
    sourceId?: string;
    sourceFile?: string;
    suggestionNo?: string;
    debitSubject?: string;
    creditSubject?: string;
    suggestionAmount?: number;
    status?: string;
    confidence?: number;
    resultSummary?: string;
    riskLevel?: string;
    reviewer?: string;
  }): Promise<ApiResponse<AutomationJob>> => {
    try {
      const result = (await invoke("create_automation_job", {
        input: {
          company_id: input.companyId,
          period: input.period,
          job_type: input.jobType,
          failure_category: input.failureCategory,
          source_module: input.sourceModule,
          source_id: input.sourceId,
          source_file: input.sourceFile,
          suggestion_no: input.suggestionNo,
          debit_subject: input.debitSubject,
          credit_subject: input.creditSubject,
          suggestion_amount: input.suggestionAmount,
          status: input.status,
          confidence: input.confidence,
          result_summary: input.resultSummary,
          risk_level: input.riskLevel,
          reviewer: input.reviewer,
        },
      })) as RawAutomationJob;
      return { success: true, data: mapAutomationJob(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  updateAutomationJobStatus: async (input: {
    failureCategory?: string | null;
    id: string;
    companyId: string;
    status: string;
    confidence?: number;
    resultSummary?: string;
    riskLevel?: string;
    expectedJob?: AutomationJob;
    expectedRun?: Record<string, unknown>;
    isCurrent?: () => boolean;
  }): Promise<ApiResponse<AutomationJob>> => {
    try {
      const job = input.expectedJob;
      const kind = ruleSuggestionKind(job?.suggestionNo);
      if (kind && input.status === 'confirmed') {
        const checkScope = () => { if (input.isCurrent && !input.isCurrent()) throw Error('操作范围已变化'); };
        if (job.id !== input.id || job.companyId !== input.companyId || !job.period || job.jobType !== 'voucher_suggestion') throw Error('建议来源不一致');
        if (input.resultSummary !== undefined && input.resultSummary !== job.resultSummary) throw Error('确认时不能改写待审批建议摘要');
        checkScope();
        const automatic = kind === 'AUTO' ? await approvalsApi.getL1AutoAllowPolicies(input.companyId) : null;
        if (!automatic?.success || !automatic.data?.some(policy => policy.actionCode === 'suggest_voucher_draft' && policy.enabled)) {
          checkScope();
          const fingerprint = await ruleSuggestionFingerprint(job);
          const approvals = await approvalsApi.getRecords({ companyId: input.companyId, period: job.period, actionCode: 'suggest_voucher_draft', status: 'approved' });
          if (!approvals.success || !approvals.data?.some(record => record.targetIds.includes(job.id) && record.snapshotFingerprint === fingerprint)) {
            throw Error(approvals.error || '此规则建议须先在 AI 任务队列的待审批面板批准，再确认建议');
          }
        }
      }
      if (input.isCurrent && !input.isCurrent()) throw Error('操作范围已变化');
      const result = (await invoke("update_automation_job_status", {
        input: {
          id: input.id,
          company_id: input.companyId,
          status: input.status,
          confidence: input.confidence,
          result_summary: input.resultSummary,
          risk_level: input.riskLevel,
          expected_job: input.expectedJob ? automationJobSnapshot(input.expectedJob) : undefined,
          expected_run: input.expectedRun,
          failure_category: input.failureCategory,
        },
      })) as RawAutomationJob;
      return { success: true, data: mapAutomationJob(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getAiProviderConfigs: async (filters: {
    companyId: string;
  }): Promise<ApiResponse<AiProviderConfig[]>> => {
    try {
      const result = (await invoke("get_ai_provider_configs", {
        companyId: filters.companyId,
      })) as RawAiProviderConfig[];
      return { success: true, data: result.map(mapAiProviderConfig) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  upsertAiProviderConfig: async (input: {
    id?: string;
    companyId: string;
    providerName: string;
    providerType: string;
    endpoint: string;
    model: string;
    credentialEnv: string;
    timeoutSeconds: number;
    maxFileBytes: number;
    isEnabled: boolean;
    expectedConfig?: AiProviderConfig;
  }): Promise<ApiResponse<AiProviderConfig>> => {
    try {
      const result = (await invoke("upsert_ai_provider_config", {
        input: {
          id: input.id,
          company_id: input.companyId,
          provider_name: input.providerName,
          provider_type: input.providerType,
          endpoint: input.endpoint,
          model: input.model,
          credential_env: input.credentialEnv,
          timeout_seconds: input.timeoutSeconds,
          max_file_bytes: input.maxFileBytes,
          is_enabled: input.isEnabled ? 1 : 0,
          expected_config: input.expectedConfig ? aiProviderSnapshot(input.expectedConfig) : undefined,
        },
      })) as RawAiProviderConfig;
      return { success: true, data: mapAiProviderConfig(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  runAiRecognitionJob: async (input: {
    id: string;
    companyId: string;
    providerConfigId: string;
    disclosureConfirmed: boolean;
    expectedJob?: AutomationJob;
    expectedConfig?: AiProviderConfig;
  }): Promise<ApiResponse<AutomationJob>> => {
    try {
      const result = (await invoke("run_ai_recognition_job", {
        input: {
          id: input.id,
          company_id: input.companyId,
          provider_config_id: input.providerConfigId,
          disclosure_confirmed: input.disclosureConfirmed,
          expected_job: input.expectedJob ? automationJobSnapshot(input.expectedJob) : undefined,
          expected_config: input.expectedConfig ? aiProviderSnapshot(input.expectedConfig) : undefined,
        },
      })) as RawAutomationJob;
      return { success: true, data: mapAutomationJob(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getTaxDeclarationTasks: async (filters: {
    companyId: string;
    period?: string;
    declarationStatus?: string;
  }): Promise<ApiResponse<TaxDeclarationTask[]>> => {
    try {
      const result = (await invoke("get_tax_declaration_tasks", {
        companyId: filters.companyId,
        period: filters.period,
        declarationStatus: filters.declarationStatus,
      })) as RawTaxDeclarationTask[];
      return { success: true, data: result.map(mapTaxDeclarationTask) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getTaxDeadlineRules: async (filters: {
    companyId: string;
  }): Promise<ApiResponse<TaxDeadlineRule[]>> => {
    try {
      const result = (await invoke("get_tax_deadline_rules", {
        companyId: filters.companyId,
      })) as RawTaxDeadlineRule[];
      return { success: true, data: result.map(mapTaxDeadlineRule) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  upsertTaxDeadlineRule: async (input: {
    companyId: string;
    taxType: string;
    filingFrequency: string;
    dueMonthOffset: number;
    dueDay: number;
    adjustmentPolicy: string;
    effectiveFrom: string;
    effectiveTo?: string;
    sourceName: string;
    sourceUrl?: string;
    isActive?: boolean;
  }): Promise<ApiResponse<TaxDeadlineRule>> => {
    try {
      const result = (await invoke("upsert_tax_deadline_rule", {
        input: {
          company_id: input.companyId,
          tax_type: input.taxType,
          filing_frequency: input.filingFrequency,
          due_month_offset: input.dueMonthOffset,
          due_day: input.dueDay,
          adjustment_policy: input.adjustmentPolicy,
          effective_from: input.effectiveFrom,
          effective_to: input.effectiveTo,
          source_name: input.sourceName,
          source_url: input.sourceUrl,
          is_active: input.isActive === false ? 0 : 1,
        },
      })) as RawTaxDeadlineRule;
      return { success: true, data: mapTaxDeadlineRule(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getTaxCalendarDays: async (filters: {
    companyId: string;
    year: number;
  }): Promise<ApiResponse<TaxCalendarDay[]>> => {
    try {
      const result = (await invoke("get_tax_calendar_days", {
        companyId: filters.companyId,
        year: filters.year,
      })) as RawTaxCalendarDay[];
      return { success: true, data: result.map(mapTaxCalendarDay) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  upsertTaxCalendarDay: async (input: {
    companyId: string;
    calendarDate: string;
    dayType: string;
    reason: string;
    sourceName: string;
    sourceUrl?: string;
  }): Promise<ApiResponse<TaxCalendarDay>> => {
    try {
      const result = (await invoke("upsert_tax_calendar_day", {
        input: {
          company_id: input.companyId,
          calendar_date: input.calendarDate,
          day_type: input.dayType,
          reason: input.reason,
          source_name: input.sourceName,
          source_url: input.sourceUrl,
        },
      })) as RawTaxCalendarDay;
      return { success: true, data: mapTaxCalendarDay(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getTaxDeclarationSchedules: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<TaxDeclarationSchedule[]>> => {
    try {
      const result = (await invoke("get_tax_declaration_schedules", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawTaxDeclarationSchedule[];
      return { success: true, data: result.map(mapTaxDeclarationSchedule) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  upsertTaxDeclarationTask: async (input: {
    companyId: string;
    period: string;
    taxType: string;
    formName: string;
    collectStatus?: string;
    validationStatus?: string;
    declarationStatus?: string;
    sourceSnapshot?: string;
    taxableAmount?: number;
    deductionAmount?: number;
    payableAmount?: number;
    riskCount?: number;
    adapterCode?: string;
    receiptNo?: string;
    paymentStatus?: string;
    paymentNo?: string;
    receiptReceivedAt?: string;
  }): Promise<ApiResponse<TaxDeclarationTask>> => {
    try {
      const result = (await invoke("upsert_tax_declaration_task", {
        input: {
          company_id: input.companyId,
          period: input.period,
          tax_type: input.taxType,
          form_name: input.formName,
          collect_status: input.collectStatus,
          validation_status: input.validationStatus,
          declaration_status: input.declarationStatus,
          source_snapshot: input.sourceSnapshot,
          taxable_amount: input.taxableAmount,
          deduction_amount: input.deductionAmount,
          payable_amount: input.payableAmount,
          risk_count: input.riskCount,
          adapter_code: input.adapterCode,
          receipt_no: input.receiptNo,
          payment_status: input.paymentStatus,
          payment_no: input.paymentNo,
          receipt_received_at: input.receiptReceivedAt,
        },
      })) as RawTaxDeclarationTask;
      return { success: true, data: mapTaxDeclarationTask(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  confirmTaxDeclarationTask: async (input: {
    id: string;
    companyId: string;
  }): Promise<ApiResponse<TaxDeclarationTask>> => {
    try {
      const result = (await invoke("confirm_tax_declaration_task", {
        input: {
          id: input.id,
          company_id: input.companyId,
        },
      })) as RawTaxDeclarationTask;
      return { success: true, data: mapTaxDeclarationTask(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  submitTaxDeclarationTask: async (input: {
    companyId: string;
    taskId: string;
    authorizationId: string;
    submissionConfirmed: boolean;
  }): Promise<ApiResponse<TaxDeclarationTask>> => {
    try {
      const result = (await invoke("submit_tax_declaration_task", {
        input: {
          company_id: input.companyId,
          task_id: input.taskId,
          authorization_id: input.authorizationId,
          submission_confirmed: input.submissionConfirmed,
        },
      })) as RawTaxDeclarationTask;
      return { success: true, data: mapTaxDeclarationTask(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  syncTaxDeclarationReceipt: async (input: {
    companyId: string;
    taskId: string;
    authorizationId: string;
    syncConfirmed: boolean;
  }): Promise<ApiResponse<TaxDeclarationTask>> => {
    try {
      const result = (await invoke("sync_tax_declaration_receipt", {
        input: {
          company_id: input.companyId,
          task_id: input.taskId,
          authorization_id: input.authorizationId,
          sync_confirmed: input.syncConfirmed,
        },
      })) as RawTaxDeclarationTask;
      return { success: true, data: mapTaxDeclarationTask(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  syncExternalInvoicePool: async (input: {
    companyId: string;
    authorizationId: string;
    period: string;
    sourceCursor?: string;
    syncConfirmed: boolean;
  }): Promise<ApiResponse<ExternalInvoiceSyncResult>> => {
    try {
      const result = (await invoke("sync_external_invoice_pool", {
        input: {
          company_id: input.companyId,
          authorization_id: input.authorizationId,
          period: input.period,
          source_cursor: input.sourceCursor,
          sync_confirmed: input.syncConfirmed,
        },
      })) as RawExternalInvoiceSyncResult;
      return {
        success: true,
        data: {
          batchId: result.batch_id,
          stagedCount: result.staged_count,
          duplicateCount: result.duplicate_count,
          nextCursor: result.next_cursor,
        },
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getExternalInvoiceSyncItems: async (filters: {
    companyId: string;
    batchId?: string;
    reviewStatus?: string;
  }): Promise<ApiResponse<ExternalInvoiceSyncItem[]>> => {
    try {
      const result = (await invoke("get_external_invoice_sync_items", {
        companyId: filters.companyId,
        batchId: filters.batchId,
        reviewStatus: filters.reviewStatus,
      })) as RawExternalInvoiceSyncItem[];
      return { success: true, data: result.map(mapExternalInvoiceSyncItem) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  importExternalInvoiceSyncItem: async (input: {
    companyId: string;
    itemId: string;
    reviewConfirmed: boolean;
    reviewNote?: string;
  }): Promise<ApiResponse<ExternalInvoiceSyncItem>> => {
    try {
      const result = (await invoke("import_external_invoice_sync_item", {
        input: {
          company_id: input.companyId,
          item_id: input.itemId,
          review_confirmed: input.reviewConfirmed,
          review_note: input.reviewNote,
        },
      })) as RawExternalInvoiceSyncItem;
      return { success: true, data: mapExternalInvoiceSyncItem(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  rejectExternalInvoiceSyncItem: async (input: {
    companyId: string;
    itemId: string;
    reviewConfirmed: boolean;
    reviewNote?: string;
  }): Promise<ApiResponse<ExternalInvoiceSyncItem>> => {
    try {
      const result = (await invoke("reject_external_invoice_sync_item", {
        input: {
          company_id: input.companyId,
          item_id: input.itemId,
          review_confirmed: input.reviewConfirmed,
          review_note: input.reviewNote,
        },
      })) as RawExternalInvoiceSyncItem;
      return { success: true, data: mapExternalInvoiceSyncItem(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  syncExternalBankStatement: async (input: {
    companyId: string;
    authorizationId: string;
    period: string;
    sourceCursor?: string;
    syncConfirmed: boolean;
  }): Promise<ApiResponse<ExternalBankSyncResult>> => {
    try {
      const result = (await invoke("sync_external_bank_statement", {
        input: {
          company_id: input.companyId,
          authorization_id: input.authorizationId,
          period: input.period,
          source_cursor: input.sourceCursor,
          sync_confirmed: input.syncConfirmed,
        },
      })) as RawExternalBankSyncResult;
      return {
        success: true,
        data: {
          batchId: result.batch_id,
          stagedCount: result.staged_count,
          duplicateCount: result.duplicate_count,
          nextCursor: result.next_cursor,
        },
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getExternalBankSyncItems: async (filters: {
    companyId: string;
    batchId?: string;
    reviewStatus?: string;
  }): Promise<ApiResponse<ExternalBankSyncItem[]>> => {
    try {
      const result = (await invoke("get_external_bank_sync_items", {
        companyId: filters.companyId,
        batchId: filters.batchId,
        reviewStatus: filters.reviewStatus,
      })) as RawExternalBankSyncItem[];
      return { success: true, data: result.map(mapExternalBankSyncItem) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  importExternalBankSyncItem: async (input: {
    companyId: string;
    itemId: string;
    reviewConfirmed: boolean;
    reviewNote?: string;
  }): Promise<ApiResponse<ExternalBankSyncItem>> => {
    try {
      const result = (await invoke("import_external_bank_sync_item", {
        input: {
          company_id: input.companyId,
          item_id: input.itemId,
          review_confirmed: input.reviewConfirmed,
          review_note: input.reviewNote,
        },
      })) as RawExternalBankSyncItem;
      return { success: true, data: mapExternalBankSyncItem(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  rejectExternalBankSyncItem: async (input: {
    companyId: string;
    itemId: string;
    reviewConfirmed: boolean;
    reviewNote?: string;
  }): Promise<ApiResponse<ExternalBankSyncItem>> => {
    try {
      const result = (await invoke("reject_external_bank_sync_item", {
        input: {
          company_id: input.companyId,
          item_id: input.itemId,
          review_confirmed: input.reviewConfirmed,
          review_note: input.reviewNote,
        },
      })) as RawExternalBankSyncItem;
      return { success: true, data: mapExternalBankSyncItem(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getAdapterAuthorizations: async (filters: {
    companyId: string;
    adapterType?: string;
  }): Promise<ApiResponse<AdapterAuthorization[]>> => {
    try {
      const result = (await invoke("get_adapter_authorizations", {
        companyId: filters.companyId,
        adapterType: filters.adapterType,
      })) as RawAdapterAuthorization[];
      return { success: true, data: result.map(mapAdapterAuthorization) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  upsertAdapterAuthorization: async (input: {
    companyId: string;
    adapterType: string;
    adapterCode: string;
    region?: string;
    authStatus?: string;
    accountMask?: string;
    loginIdentity?: string;
    capabilityScope?: string;
    lastCheckedAt?: string;
    expiresAt?: string;
    riskMessage?: string;
    expectedOriginal?: AdapterAuthorization | null;
  }): Promise<ApiResponse<AdapterAuthorization>> => {
    try {
      const result = (await invoke("upsert_adapter_authorization", {
        input: {
          company_id: input.companyId,
          adapter_type: input.adapterType,
          adapter_code: input.adapterCode,
          region: input.region,
          auth_status: input.authStatus,
          account_mask: input.accountMask,
          login_identity: input.loginIdentity,
          capability_scope: input.capabilityScope,
          last_checked_at: input.expectedOriginal?.lastCheckedAt ?? null,
          expires_at: input.expiresAt,
          risk_message: input.riskMessage,
          expected_original: input.expectedOriginal ? {
            id: input.expectedOriginal.id, company_id: input.expectedOriginal.companyId,
            company_name: input.expectedOriginal.companyName, adapter_type: input.expectedOriginal.adapterType,
            adapter_code: input.expectedOriginal.adapterCode, region: input.expectedOriginal.region,
            auth_status: input.expectedOriginal.authStatus, account_mask: input.expectedOriginal.accountMask,
            login_identity: input.expectedOriginal.loginIdentity, capability_scope: input.expectedOriginal.capabilityScope,
            last_checked_at: input.expectedOriginal.lastCheckedAt, expires_at: input.expectedOriginal.expiresAt,
            risk_message: input.expectedOriginal.riskMessage, created_at: input.expectedOriginal.createdAt,
            updated_at: input.expectedOriginal.updatedAt,
          } : null,
        },
      })) as RawAdapterAuthorization;
      return { success: true, data: mapAdapterAuthorization(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getAdapterProviderConfig: async (input: {
    companyId: string;
    authorizationId: string;
  }): Promise<ApiResponse<AdapterProviderConfig | null>> => {
    try {
      const result = (await invoke("get_adapter_provider_config", {
        companyId: input.companyId,
        authorizationId: input.authorizationId,
      })) as RawAdapterProviderConfig | null;
      return {
        success: true,
        data: result ? mapAdapterProviderConfig(result) : null,
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  upsertAdapterProviderConfig: async (input: {
    id?: string;
    companyId: string;
    authorizationId: string;
    providerName: string;
    endpoint: string;
    credentialEnv: string;
    timeoutSeconds: number;
    isEnabled: boolean;
  }): Promise<ApiResponse<AdapterProviderConfig>> => {
    try {
      const result = (await invoke("upsert_adapter_provider_config", {
        input: {
          id: input.id,
          company_id: input.companyId,
          authorization_id: input.authorizationId,
          provider_name: input.providerName,
          endpoint: input.endpoint,
          credential_env: input.credentialEnv,
          timeout_seconds: input.timeoutSeconds,
          is_enabled: input.isEnabled ? 1 : 0,
        },
      })) as RawAdapterProviderConfig;
      return { success: true, data: mapAdapterProviderConfig(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  verifyAdapterAuthorization: async (input: {
    companyId: string;
    authorizationId: string;
  }): Promise<ApiResponse<AdapterAuthorization>> => {
    try {
      const result = (await invoke("verify_adapter_authorization", {
        input: {
          company_id: input.companyId,
          authorization_id: input.authorizationId,
        },
      })) as RawAdapterAuthorization;
      return { success: true, data: mapAdapterAuthorization(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  writeOperationAuditLog: async (input: {
    companyId?: string;
    moduleName: string;
    action: string;
    objectRef?: string;
    riskLevel?: string;
    result?: string;
    detail?: string;
  }): Promise<ApiResponse<OperationAuditLog>> => {
    try {
      const result = (await invoke("write_operation_audit_log", {
        input: {
          company_id: input.companyId,
          module_name: input.moduleName,
          action: input.action,
          object_ref: input.objectRef,
          risk_level: input.riskLevel,
          result: input.result,
          detail: input.detail,
        },
      })) as RawOperationAuditLog;
      return { success: true, data: mapOperationAuditLog(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getOperationAuditLogs: async (
    filters: { companyId?: string; moduleName?: string } = {},
  ): Promise<ApiResponse<OperationAuditLog[]>> => {
    try {
      const result = (await invoke("get_operation_audit_logs", {
        companyId: filters.companyId,
        moduleName: filters.moduleName,
      })) as RawOperationAuditLog[];
      return { success: true, data: result.map(mapOperationAuditLog) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
