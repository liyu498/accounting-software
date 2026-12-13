import { invoke } from "../tauri";
import type { ApiResponse } from './shared';

export interface ReportSnapshot {
  id: string;
  companyId: string;
  periodId: string;
  reportType: string;
  version: number;
  templateId: string | null;
  templateName: string;
  snapshotJson: string;
  sourceFingerprint: string;
  templateFingerprint: string | null;
  generatedBy: string;
  generatedAt: string;
  publishedAt: string;
}

interface RawReportSnapshot {
  id: string;
  company_id: string;
  period_id: string;
  report_type: string;
  version: number;
  template_id: string | null;
  template_name: string;
  snapshot_json: string;
  source_fingerprint: string;
  template_fingerprint: string | null;
  generated_by: string;
  generated_at: string;
  published_at: string;
}

function mapReportSnapshot(snapshot: RawReportSnapshot): ReportSnapshot {
  return {
    id: snapshot.id,
    companyId: snapshot.company_id,
    periodId: snapshot.period_id,
    reportType: snapshot.report_type,
    version: snapshot.version,
    templateId: snapshot.template_id,
    templateName: snapshot.template_name,
    snapshotJson: snapshot.snapshot_json,
    sourceFingerprint: snapshot.source_fingerprint,
    templateFingerprint: snapshot.template_fingerprint,
    generatedBy: snapshot.generated_by,
    generatedAt: snapshot.generated_at,
    publishedAt: snapshot.published_at,
  };
}

export interface Subject {
  code: string;
  name: string;
  type: string;
  level: number;
  parentCode: string | null;
}

export interface Voucher {
  id: string;
  companyId: string | null;
  number: string;
  date: string;
  summary: string | null;
  amount: number;
  status: "draft" | "approved" | "posted" | "reversed";
  attachmentCount: number;
  createdBy: string | null;
  createdAt: string | null;
  modifiedBy: string | null;
  modifiedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  entries?: VoucherEntry[];
}

export interface VoucherEntry {
  id: string;
  voucherId: string;
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
  summary: string | null;
  entryIndex: number;
}

export interface VoucherWithEntries extends Voucher {
  entries: VoucherEntry[];
}

export const subjectApi = {
  getAll: async (companyId: string): Promise<ApiResponse<Subject[]>> => {
    try {
      const result = (await invoke("get_subjects", { companyId })) as Subject[];
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  get: async (
    code: string,
    companyId: string,
  ): Promise<ApiResponse<Subject | null>> => {
    try {
      const result = (await invoke("get_subject", {
        code,
        companyId,
      })) as Subject | null;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getByType: async (
    type: string,
    companyId: string,
  ): Promise<ApiResponse<Subject[]>> => {
    try {
      const result = (await invoke("get_subjects_by_type", {
        type_: type,
        companyId,
      })) as Subject[];
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  create: async (
    subject: {
      code: string;
      name: string;
      type: string;
      level: number;
      parentCode?: string;
    },
    companyId: string,
  ): Promise<ApiResponse<Subject>> => {
    try {
      const input = {
        code: subject.code,
        name: subject.name,
        type_: subject.type,
        level: subject.level,
        parent_code: subject.parentCode,
        company_id: companyId,
      };
      const result = (await invoke("create_subject", { input })) as Subject;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  update: async (
    code: string,
    subject: {
      code: string;
      name: string;
      type: string;
      level: number;
      parentCode?: string;
    },
    companyId: string,
  ): Promise<ApiResponse<Subject>> => {
    try {
      const input = {
        code: subject.code,
        name: subject.name,
        type_: subject.type,
        level: subject.level,
        parent_code: subject.parentCode,
        company_id: companyId,
      };
      const result = (await invoke("update_subject", {
        code,
        companyId,
        input,
      })) as Subject;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  delete: async (
    code: string,
    companyId: string,
  ): Promise<ApiResponse<void>> => {
    try {
      await invoke("delete_subject", { code, companyId });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  search: async (
    keyword: string,
    companyId: string,
  ): Promise<ApiResponse<Subject[]>> => {
    try {
      const result = (await invoke("search_subjects", {
        keyword,
        companyId,
      })) as Subject[];
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const voucherApi = {
  getAll: async (companyId?: string): Promise<ApiResponse<Voucher[]>> => {
    try {
      const result = (await invoke("get_vouchers", { companyId })) as Voucher[];
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  get: async (id: string): Promise<ApiResponse<VoucherWithEntries | null>> => {
    try {
      const result = (await invoke("get_voucher", {
        id,
      })) as VoucherWithEntries | null;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  create: async (voucher: {
    companyId?: string;
    number: string;
    date: string;
    summary?: string;
    amount: number;
    status?: string;
    attachmentCount?: number;
    entries: Array<{
      accountCode: string;
      accountName: string;
      debit?: number;
      credit?: number;
      summary?: string;
    }>;
  }): Promise<ApiResponse<VoucherWithEntries>> => {
    try {
      const input = {
        account_id: voucher.companyId,
        number: voucher.number,
        date: voucher.date,
        summary: voucher.summary,
        amount: voucher.amount,
        status: voucher.status,
        attachment_count: voucher.attachmentCount,
        entries: voucher.entries.map((e, i) => ({
          account_code: e.accountCode,
          account_name: e.accountName,
          debit: e.debit ?? 0,
          credit: e.credit ?? 0,
          entry_summary: e.summary,
          entry_index: i,
        })),
      };
      const result = (await invoke("create_voucher", {
        input,
      })) as VoucherWithEntries;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  update: async (
    id: string,
    voucher: {
      number?: string;
      date?: string;
      summary?: string;
      amount?: number;
      status?: string;
      attachmentCount?: number;
      entries?: Array<{
        accountCode: string;
        accountName: string;
        debit?: number;
        credit?: number;
        summary?: string;
      }>;
    },
  ): Promise<ApiResponse<VoucherWithEntries>> => {
    try {
      const input: Record<string, unknown> = {};
      if (voucher.number !== undefined) input.number = voucher.number;
      if (voucher.date !== undefined) input.date = voucher.date;
      if (voucher.summary !== undefined) input.summary = voucher.summary;
      if (voucher.amount !== undefined) input.amount = voucher.amount;
      if (voucher.status !== undefined) input.status = voucher.status;
      if (voucher.attachmentCount !== undefined)
        input.attachment_count = voucher.attachmentCount;
      if (voucher.entries) {
        input.entries = voucher.entries.map((e) => ({
          account_code: e.accountCode,
          account_name: e.accountName,
          debit: e.debit ?? 0,
          credit: e.credit ?? 0,
          entry_summary: e.summary,
        }));
      }
      const result = (await invoke("update_voucher", {
        id,
        input,
        companyId: undefined,
      })) as VoucherWithEntries;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  delete: async (id: string): Promise<ApiResponse<void>> => {
    try {
      await invoke("delete_voucher", { id });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  approve: async (
    id: string,
    companyId: string,
  ): Promise<ApiResponse<Voucher>> => {
    try {
      const result = (await invoke("approve_voucher", {
        id,
        companyId,
      })) as Voucher;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  reverseApprove: async (
    id: string,
    companyId: string,
  ): Promise<ApiResponse<Voucher>> => {
    try {
      const result = (await invoke("reverse_approve_voucher", {
        id,
        companyId,
      })) as Voucher;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  reverse: async (
    id: string,
    companyId: string,
  ): Promise<ApiResponse<Voucher>> => {
    try {
      const result = (await invoke("reverse_voucher", {
        id,
        companyId,
      })) as Voucher;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  copy: async (id: string): Promise<ApiResponse<VoucherWithEntries>> => {
    try {
      const result = (await invoke("copy_voucher", {
        id,
      })) as VoucherWithEntries;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getEntries: async (
    voucherId: string,
  ): Promise<ApiResponse<VoucherEntry[]>> => {
    try {
      const result = (await invoke("get_voucher_entries", {
        voucherId,
      })) as VoucherEntry[];
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  reorganizeNumbers: async (
    periodId: string,
    companyId: string,
  ): Promise<ApiResponse<void>> => {
    try {
      await invoke("reorganize_voucher_numbers", { periodId, companyId });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  batchApprove: async (
    ids: string[],
    companyId: string,
  ): Promise<ApiResponse<void>> => {
    try {
      await invoke("batch_approve_vouchers", { ids, companyId });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  batchReverseApprove: async (
    ids: string[],
    companyId: string,
  ): Promise<ApiResponse<void>> => {
    try {
      await invoke("batch_reverse_approve_vouchers", { ids, companyId });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const reportSnapshotApi = {
  publishReportSnapshot: async (input: {
    companyId: string;
    periodId: string;
    reportType: string;
  }): Promise<ApiResponse<ReportSnapshot>> => {
    try {
      const result = (await invoke(
        "publish_report_snapshot",
        input,
      )) as RawReportSnapshot;
      return { success: true, data: mapReportSnapshot(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  getReportSnapshots: async (filters: {
    companyId: string;
    periodId: string;
    reportType: string;
  }): Promise<ApiResponse<ReportSnapshot[]>> => {
    try {
      const result = (await invoke(
        "get_report_snapshots",
        filters,
      )) as RawReportSnapshot[];
      return { success: true, data: result.map(mapReportSnapshot) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  getReportSnapshot: async (input: {
    id: string;
    companyId: string;
  }): Promise<ApiResponse<ReportSnapshot>> => {
    try {
      const result = (await invoke(
        "get_report_snapshot",
        input,
      )) as RawReportSnapshot;
      return { success: true, data: mapReportSnapshot(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
