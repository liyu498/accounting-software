import { invoke } from "../tauri";
import type { ApiResponse } from './shared';
import type { AutomationJob, RawAutomationJob, AdapterAuthorization, RawAdapterAuthorization } from './automation';
import { mapAutomationJob, mapAdapterAuthorization } from './automation';

export interface AgencyServiceContract {
  id: string;
  companyId: string;
  companyName: string | null;
  contractNo: string;
  servicePackage: string;
  serviceStart: string;
  serviceEnd: string;
  monthlyFee: number;
  renewalStatus: string;
  owner: string | null;
  archiveStatus: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgencyFeeCollection {
  id: string;
  companyId: string;
  companyName: string | null;
  period: string;
  receivableAmount: number;
  receivedAmount: number;
  arrearsAmount: number;
  invoiceStatus: string;
  paymentStatus: string;
  collector: string | null;
  lastFollowUp: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgencyCollaborationItem {
  id: string;
  companyId: string;
  companyName: string | null;
  todoTitle: string;
  materialType: string | null;
  customerContact: string | null;
  reminderCount: number;
  lastContactAt: string | null;
  replyStatus: string;
  owner: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgencyDeliveryTicket {
  id: string;
  companyId: string;
  companyName: string | null;
  ticketNo: string;
  taskName: string;
  period: string;
  currentStage: string;
  slaStatus: string;
  owner: string | null;
  deliveryStatus: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgencyBatchTask {
  id: string;
  taskType: string;
  taskName: string;
  period: string;
  customerScope: string;
  status: string;
  progressCurrent: number;
  progressTotal: number | null;
  resultSummary: string | null;
  riskLevel: string;
  operator: string | null;
  requiresApproval: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgencyBatchTaskItem {
  id: string;
  taskId: string;
  companyId: string;
  companyName: string | null;
  periodId: string | null;
  action: string;
  status: string;
  resultSummary: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgencyHealthCheckItem {
  id: string;
  companyId: string;
  companyName: string | null;
  moduleName: string;
  riskMessage: string;
  riskLevel: string;
  owner: string | null;
  resolutionStatus: string;
}

export interface AgencyOperationOverview {
  serviceContracts: number;
  expiringContracts: number;
  receivableAmount: number;
  arrearsAmount: number;
  pendingCollaboration: number;
  overdueCollaboration: number;
  openTickets: number;
  blockedTickets: number;
}

export interface AgencyCompanyProgress {
  companyId: string;
  period: string;
  invoiceCount: number;
  invoicePendingCount: number;
  voucherCount: number;
  approvedVoucherCount: number;
  taxTaskCount: number;
  collectedTaxTaskCount: number;
  declaredTaxTaskCount: number;
  paidTaxTaskCount: number;
  riskCount: number;
  latestActivityAt: string | null;
}

type RawAgencyServiceContract = {
  id: string;
  company_id: string;
  company_name: string | null;
  contract_no: string;
  service_package: string;
  service_start: string;
  service_end: string;
  monthly_fee: number;
  renewal_status: string;
  owner: string | null;
  archive_status: string;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawAgencyFeeCollection = {
  id: string;
  company_id: string;
  company_name: string | null;
  period: string;
  receivable_amount: number;
  received_amount: number;
  arrears_amount: number;
  invoice_status: string;
  payment_status: string;
  collector: string | null;
  last_follow_up: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawAgencyCollaborationItem = {
  id: string;
  company_id: string;
  company_name: string | null;
  todo_title: string;
  material_type: string | null;
  customer_contact: string | null;
  reminder_count: number;
  last_contact_at: string | null;
  reply_status: string;
  owner: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawAgencyDeliveryTicket = {
  id: string;
  company_id: string;
  company_name: string | null;
  ticket_no: string;
  task_name: string;
  period: string;
  current_stage: string;
  sla_status: string;
  owner: string | null;
  delivery_status: string;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawAgencyBatchTask = {
  id: string;
  task_type: string;
  task_name: string;
  period: string;
  customer_scope: string;
  status: string;
  progress_current: number;
  progress_total: number | null;
  result_summary: string | null;
  risk_level: string;
  operator: string | null;
  requires_approval: number;
  created_at: string;
  updated_at: string;
};

type RawAgencyBatchTaskItem = {
  id: string;
  task_id: string;
  company_id: string;
  company_name: string | null;
  period_id: string | null;
  action: string;
  status: string;
  result_summary: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
};

type RawAgencyHealthCheckItem = {
  id: string;
  company_id: string;
  company_name: string | null;
  module_name: string;
  risk_message: string;
  risk_level: string;
  owner: string | null;
  resolution_status: string;
};

type RawAgencyOperationOverview = {
  service_contracts: number;
  expiring_contracts: number;
  receivable_amount: number;
  arrears_amount: number;
  pending_collaboration: number;
  overdue_collaboration: number;
  open_tickets: number;
  blocked_tickets: number;
};

type RawAgencyCompanyProgress = {
  company_id: string;
  period: string;
  invoice_count: number;
  invoice_pending_count: number;
  voucher_count: number;
  approved_voucher_count: number;
  tax_task_count: number;
  collected_tax_task_count: number;
  declared_tax_task_count: number;
  paid_tax_task_count: number;
  risk_count: number;
  latest_activity_at: string | null;
};

const mapAgencyServiceContract = (
  item: RawAgencyServiceContract,
): AgencyServiceContract => ({
  id: item.id,
  companyId: item.company_id,
  companyName: item.company_name,
  contractNo: item.contract_no,
  servicePackage: item.service_package,
  serviceStart: item.service_start,
  serviceEnd: item.service_end,
  monthlyFee: item.monthly_fee,
  renewalStatus: item.renewal_status,
  owner: item.owner,
  archiveStatus: item.archive_status,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapAgencyFeeCollection = (
  item: RawAgencyFeeCollection,
): AgencyFeeCollection => ({
  id: item.id,
  companyId: item.company_id,
  companyName: item.company_name,
  period: item.period,
  receivableAmount: item.receivable_amount,
  receivedAmount: item.received_amount,
  arrearsAmount: item.arrears_amount,
  invoiceStatus: item.invoice_status,
  paymentStatus: item.payment_status,
  collector: item.collector,
  lastFollowUp: item.last_follow_up,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapAgencyCollaborationItem = (
  item: RawAgencyCollaborationItem,
): AgencyCollaborationItem => ({
  id: item.id,
  companyId: item.company_id,
  companyName: item.company_name,
  todoTitle: item.todo_title,
  materialType: item.material_type,
  customerContact: item.customer_contact,
  reminderCount: item.reminder_count,
  lastContactAt: item.last_contact_at,
  replyStatus: item.reply_status,
  owner: item.owner,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapAgencyDeliveryTicket = (
  item: RawAgencyDeliveryTicket,
): AgencyDeliveryTicket => ({
  id: item.id,
  companyId: item.company_id,
  companyName: item.company_name,
  ticketNo: item.ticket_no,
  taskName: item.task_name,
  period: item.period,
  currentStage: item.current_stage,
  slaStatus: item.sla_status,
  owner: item.owner,
  deliveryStatus: item.delivery_status,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapAgencyBatchTask = (item: RawAgencyBatchTask): AgencyBatchTask => ({
  id: item.id,
  taskType: item.task_type,
  taskName: item.task_name,
  period: item.period,
  customerScope: item.customer_scope,
  status: item.status,
  progressCurrent: item.progress_current,
  progressTotal: item.progress_total,
  resultSummary: item.result_summary,
  riskLevel: item.risk_level,
  operator: item.operator,
  requiresApproval: item.requires_approval === 1,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapAgencyBatchTaskItem = (
  item: RawAgencyBatchTaskItem,
): AgencyBatchTaskItem => ({
  id: item.id,
  taskId: item.task_id,
  companyId: item.company_id,
  companyName: item.company_name,
  periodId: item.period_id,
  action: item.action,
  status: item.status,
  resultSummary: item.result_summary,
  errorMessage: item.error_message,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapAgencyHealthCheckItem = (
  item: RawAgencyHealthCheckItem,
): AgencyHealthCheckItem => ({
  id: item.id,
  companyId: item.company_id,
  companyName: item.company_name,
  moduleName: item.module_name,
  riskMessage: item.risk_message,
  riskLevel: item.risk_level,
  owner: item.owner,
  resolutionStatus: item.resolution_status,
});

const mapAgencyOperationOverview = (
  item: RawAgencyOperationOverview,
): AgencyOperationOverview => ({
  serviceContracts: item.service_contracts,
  expiringContracts: item.expiring_contracts,
  receivableAmount: item.receivable_amount,
  arrearsAmount: item.arrears_amount,
  pendingCollaboration: item.pending_collaboration,
  overdueCollaboration: item.overdue_collaboration,
  openTickets: item.open_tickets,
  blockedTickets: item.blocked_tickets,
});

const mapAgencyCompanyProgress = (
  item: RawAgencyCompanyProgress,
): AgencyCompanyProgress => ({
  companyId: item.company_id,
  period: item.period,
  invoiceCount: item.invoice_count,
  invoicePendingCount: item.invoice_pending_count,
  voucherCount: item.voucher_count,
  approvedVoucherCount: item.approved_voucher_count,
  taxTaskCount: item.tax_task_count,
  collectedTaxTaskCount: item.collected_tax_task_count,
  declaredTaxTaskCount: item.declared_tax_task_count,
  paidTaxTaskCount: item.paid_tax_task_count,
  riskCount: item.risk_count,
  latestActivityAt: item.latest_activity_at,
});

export const agencyApi = {
  getServiceContracts: async (
    filters: { companyId?: string; status?: string } = {},
  ): Promise<ApiResponse<AgencyServiceContract[]>> => {
    try {
      const result = (await invoke(
        "get_agency_service_contracts",
        filters,
      )) as RawAgencyServiceContract[];
      return { success: true, data: result.map(mapAgencyServiceContract) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createServiceContract: async (input: {
    companyId: string;
    contractNo: string;
    servicePackage: string;
    serviceStart: string;
    serviceEnd: string;
    monthlyFee: number;
    owner?: string;
  }): Promise<ApiResponse<AgencyServiceContract>> => {
    try {
      const result = (await invoke("create_agency_service_contract", {
        input: {
          company_id: input.companyId,
          contract_no: input.contractNo,
          service_package: input.servicePackage,
          service_start: input.serviceStart,
          service_end: input.serviceEnd,
          monthly_fee: input.monthlyFee,
          owner: input.owner,
        },
      })) as RawAgencyServiceContract;
      return { success: true, data: mapAgencyServiceContract(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateServiceContract: async (input: {
    id: string;
    companyId: string;
    contractNo: string;
    servicePackage: string;
    serviceStart: string;
    serviceEnd: string;
    monthlyFee: number;
    renewalStatus: string;
    archiveStatus: string;
    status: string;
    owner?: string;
  }): Promise<ApiResponse<AgencyServiceContract>> => {
    try {
      const result = (await invoke("update_agency_service_contract", {
        input: {
          id: input.id,
          company_id: input.companyId,
          contract_no: input.contractNo,
          service_package: input.servicePackage,
          service_start: input.serviceStart,
          service_end: input.serviceEnd,
          monthly_fee: input.monthlyFee,
          renewal_status: input.renewalStatus,
          archive_status: input.archiveStatus,
          status: input.status,
          owner: input.owner,
        },
      })) as RawAgencyServiceContract;
      return { success: true, data: mapAgencyServiceContract(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getFeeCollections: async (
    filters: { companyId?: string; period?: string; status?: string } = {},
  ): Promise<ApiResponse<AgencyFeeCollection[]>> => {
    try {
      const result = (await invoke(
        "get_agency_fee_collections",
        filters,
      )) as RawAgencyFeeCollection[];
      return { success: true, data: result.map(mapAgencyFeeCollection) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createFeeCollection: async (input: {
    companyId: string;
    period: string;
    receivableAmount: number;
    receivedAmount: number;
    invoiceStatus?: string;
    paymentStatus?: string;
    collector?: string;
  }): Promise<ApiResponse<AgencyFeeCollection>> => {
    try {
      const result = (await invoke("create_agency_fee_collection", {
        input: {
          company_id: input.companyId,
          period: input.period,
          receivable_amount: input.receivableAmount,
          received_amount: input.receivedAmount,
          invoice_status: input.invoiceStatus,
          payment_status: input.paymentStatus,
          collector: input.collector,
        },
      })) as RawAgencyFeeCollection;
      return { success: true, data: mapAgencyFeeCollection(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateFeeCollection: async (input: {
    id: string;
    companyId: string;
    period: string;
    receivableAmount: number;
    receivedAmount: number;
    invoiceStatus: string;
    paymentStatus: string;
    collector?: string;
    lastFollowUp?: string;
    status: string;
  }): Promise<ApiResponse<AgencyFeeCollection>> => {
    try {
      const result = (await invoke("update_agency_fee_collection", {
        input: {
          id: input.id,
          company_id: input.companyId,
          period: input.period,
          receivable_amount: input.receivableAmount,
          received_amount: input.receivedAmount,
          invoice_status: input.invoiceStatus,
          payment_status: input.paymentStatus,
          collector: input.collector,
          last_follow_up: input.lastFollowUp,
          status: input.status,
        },
      })) as RawAgencyFeeCollection;
      return { success: true, data: mapAgencyFeeCollection(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getCollaborationItems: async (
    filters: { companyId?: string; status?: string } = {},
  ): Promise<ApiResponse<AgencyCollaborationItem[]>> => {
    try {
      const result = (await invoke(
        "get_agency_collaboration_items",
        filters,
      )) as RawAgencyCollaborationItem[];
      return { success: true, data: result.map(mapAgencyCollaborationItem) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createCollaborationItem: async (input: {
    companyId: string;
    todoTitle: string;
    materialType?: string;
    customerContact?: string;
    replyStatus?: string;
    owner?: string;
  }): Promise<ApiResponse<AgencyCollaborationItem>> => {
    try {
      const result = (await invoke("create_agency_collaboration_item", {
        input: {
          company_id: input.companyId,
          todo_title: input.todoTitle,
          material_type: input.materialType,
          customer_contact: input.customerContact,
          reply_status: input.replyStatus,
          owner: input.owner,
        },
      })) as RawAgencyCollaborationItem;
      return { success: true, data: mapAgencyCollaborationItem(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateCollaborationItem: async (input: {
    id: string;
    companyId: string;
    todoTitle: string;
    materialType?: string;
    customerContact?: string;
    replyStatus: string;
    owner?: string;
    reminderCount: number;
    lastContactAt?: string;
    status: string;
  }): Promise<ApiResponse<AgencyCollaborationItem>> => {
    try {
      const result = (await invoke("update_agency_collaboration_item", {
        input: {
          id: input.id,
          company_id: input.companyId,
          todo_title: input.todoTitle,
          material_type: input.materialType,
          customer_contact: input.customerContact,
          reply_status: input.replyStatus,
          owner: input.owner,
          reminder_count: input.reminderCount,
          last_contact_at: input.lastContactAt,
          status: input.status,
        },
      })) as RawAgencyCollaborationItem;
      return { success: true, data: mapAgencyCollaborationItem(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getDeliveryTickets: async (
    filters: { companyId?: string; period?: string; status?: string } = {},
  ): Promise<ApiResponse<AgencyDeliveryTicket[]>> => {
    try {
      const result = (await invoke(
        "get_agency_delivery_tickets",
        filters,
      )) as RawAgencyDeliveryTicket[];
      return { success: true, data: result.map(mapAgencyDeliveryTicket) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getBatchTasks: async (
    filters: { period?: string; status?: string } = {},
  ): Promise<ApiResponse<AgencyBatchTask[]>> => {
    try {
      const result = (await invoke(
        "get_agency_batch_tasks",
        filters,
      )) as RawAgencyBatchTask[];
      return { success: true, data: result.map(mapAgencyBatchTask) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  createBatchTasks: async (input: {
    period: string;
    taskTypes?: string[];
  }): Promise<ApiResponse<{ created: number; skipped: number }>> => {
    try {
      const result = (await invoke("create_agency_batch_tasks", {
        input: {
          period: input.period,
          task_types: input.taskTypes,
        },
      })) as { created: number; skipped: number };
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  runBatchTaskPrecheck: async (input: {
    id: string;
  }): Promise<ApiResponse<AgencyBatchTask>> => {
    try {
      const result = (await invoke("run_agency_batch_task_precheck", {
        input: {
          id: input.id,
        },
      })) as RawAgencyBatchTask;
      return { success: true, data: mapAgencyBatchTask(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  reviewBatchTask: async (input: {
    id: string;
    decision: "approved" | "rejected";
  }): Promise<ApiResponse<AgencyBatchTask>> => {
    try {
      const result = (await invoke("review_agency_batch_task", {
        input: {
          id: input.id,
          decision: input.decision,
        },
      })) as RawAgencyBatchTask;
      return { success: true, data: mapAgencyBatchTask(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  runBatchTask: async (input: {
    id: string;
  }): Promise<ApiResponse<AgencyBatchTask>> => {
    try {
      const result = (await invoke("run_agency_batch_task", {
        input: { id: input.id },
      })) as RawAgencyBatchTask;
      return { success: true, data: mapAgencyBatchTask(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getBatchTaskItems: async (
    taskId: string,
  ): Promise<ApiResponse<AgencyBatchTaskItem[]>> => {
    try {
      const result = (await invoke("get_agency_batch_task_items", {
        taskId,
      })) as RawAgencyBatchTaskItem[];
      return { success: true, data: result.map(mapAgencyBatchTaskItem) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getHealthChecks: async (
    period = "2026-05",
  ): Promise<ApiResponse<AgencyHealthCheckItem[]>> => {
    try {
      const result = (await invoke("get_agency_health_checks", {
        period,
      })) as RawAgencyHealthCheckItem[];
      return { success: true, data: result.map(mapAgencyHealthCheckItem) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getAutomationJobs: async (
    filters: { period?: string; status?: string } = {},
  ): Promise<ApiResponse<AutomationJob[]>> => {
    try {
      const result = (await invoke(
        "get_agency_automation_jobs",
        filters,
      )) as RawAutomationJob[];
      return { success: true, data: result.map(mapAutomationJob) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getAuthorizations: async (
    filters: { adapterType?: string } = {},
  ): Promise<ApiResponse<AdapterAuthorization[]>> => {
    try {
      const result = (await invoke("get_agency_adapter_authorizations", {
        adapterType: filters.adapterType,
      })) as RawAdapterAuthorization[];
      return { success: true, data: result.map(mapAdapterAuthorization) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getOverview: async (
    period = "2026-05",
  ): Promise<ApiResponse<AgencyOperationOverview>> => {
    try {
      const result = (await invoke("get_agency_operation_overview", {
        period,
      })) as RawAgencyOperationOverview;
      return { success: true, data: mapAgencyOperationOverview(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getCompanyProgress: async (
    period?: string,
  ): Promise<ApiResponse<AgencyCompanyProgress[]>> => {
    try {
      const result = (await invoke("get_agency_company_progress", {
        period,
      })) as RawAgencyCompanyProgress[];
      return { success: true, data: result.map(mapAgencyCompanyProgress) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
