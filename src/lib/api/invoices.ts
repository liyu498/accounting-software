import { invoke } from "../tauri";
import { normalizeInvoiceRecord } from "../invoiceRecord.js";
import type { ApiResponse } from './shared';

export interface Invoice {
  id: string;
  companyId: string | null;
  periodId: string | null;
  invoiceType: "input" | "output";
  invoiceNo: string;
  invoiceCode: string | null;
  invoiceDate: string;
  amount: number;
  taxAmount: number;
  totalAmount: number;
  taxRate: number | null;
  sellerName: string | null;
  sellerTaxId: string | null;
  buyerName: string | null;
  buyerTaxId: string | null;
  status: "pending" | "verified" | "matched" | "rejected";
  voucherId: string | null;
  remarks: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceLine {
  id: string;
  invoiceId: string;
  companyId: string;
  lineNo: number;
  itemName: string;
  specification: string | null;
  unit: string | null;
  quantity: number | null;
  unitPrice: number | null;
  amount: number;
  taxRate: number | null;
  taxAmount: number;
  taxClassificationCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceLineInput {
  itemName: string;
  specification?: string;
  unit?: string;
  quantity?: number;
  unitPrice?: number;
  amount: number;
  taxRate?: number;
  taxAmount: number;
  taxClassificationCode?: string;
}

export type InvoiceTaxEventType =
  | "certification_review_passed"
  | "deduction_declared"
  | "deduction_transferred_out"
  | "not_deductible";

export interface InvoiceTaxEvent {
  id: string;
  invoiceId: string;
  companyId: string;
  eventType: InvoiceTaxEventType;
  deductionPeriod: string | null;
  deductibleTaxAmount: number;
  source: string;
  referenceNo: string | null;
  remarks: string | null;
  operator: string;
  occurredAt: string;
}

function normalizeInvoiceLine(record: Record<string, unknown>): InvoiceLine {
  return {
    id: String(record.id),
    invoiceId: String(record.invoice_id),
    companyId: String(record.company_id),
    lineNo: Number(record.line_no),
    itemName: String(record.item_name),
    specification:
      record.specification == null ? null : String(record.specification),
    unit: record.unit == null ? null : String(record.unit),
    quantity: record.quantity == null ? null : Number(record.quantity),
    unitPrice: record.unit_price == null ? null : Number(record.unit_price),
    amount: Number(record.amount),
    taxRate: record.tax_rate == null ? null : Number(record.tax_rate),
    taxAmount: Number(record.tax_amount),
    taxClassificationCode:
      record.tax_classification_code == null
        ? null
        : String(record.tax_classification_code),
    createdAt: String(record.created_at),
    updatedAt: String(record.updated_at),
  };
}

function normalizeInvoiceTaxEvent(
  record: Record<string, unknown>,
): InvoiceTaxEvent {
  return {
    id: String(record.id),
    invoiceId: String(record.invoice_id),
    companyId: String(record.company_id),
    eventType: String(record.event_type) as InvoiceTaxEventType,
    deductionPeriod:
      record.deduction_period == null ? null : String(record.deduction_period),
    deductibleTaxAmount: Number(record.deductible_tax_amount),
    source: String(record.source),
    referenceNo:
      record.reference_no == null ? null : String(record.reference_no),
    remarks: record.remarks == null ? null : String(record.remarks),
    operator: String(record.operator),
    occurredAt: String(record.occurred_at),
  };
}

export const invoiceApi = {
  getAll: async (
    companyId?: string,
    invoiceType?: string,
    periodId?: string,
  ): Promise<ApiResponse<Invoice[]>> => {
    try {
      const result = (await invoke("get_invoices", {
        companyId,
        invoiceType,
        periodId,
      })) as Record<string, unknown>[];
      return {
        success: true,
        data: result.map(
          (invoice) => normalizeInvoiceRecord(invoice) as Invoice,
        ),
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  get: async (
    id: string,
    companyId: string,
  ): Promise<ApiResponse<Invoice | null>> => {
    try {
      const result = (await invoke("get_invoice", { id, companyId })) as Record<
        string,
        unknown
      > | null;
      return {
        success: true,
        data: result ? (normalizeInvoiceRecord(result) as Invoice) : null,
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  create: async (invoice: {
    companyId?: string;
    periodId?: string;
    invoiceType: "input" | "output";
    invoiceNo: string;
    invoiceCode?: string;
    invoiceDate: string;
    amount: number;
    taxAmount: number;
    taxRate?: number;
    sellerName?: string;
    sellerTaxId?: string;
    buyerName?: string;
    buyerTaxId?: string;
    remarks?: string;
    lines: InvoiceLineInput[];
  }): Promise<ApiResponse<Invoice>> => {
    try {
      const input = {
        company_id: invoice.companyId,
        period_id: invoice.periodId,
        invoice_type: invoice.invoiceType,
        invoice_no: invoice.invoiceNo,
        invoice_code: invoice.invoiceCode,
        invoice_date: invoice.invoiceDate,
        amount: invoice.amount,
        tax_amount: invoice.taxAmount,
        tax_rate: invoice.taxRate,
        seller_name: invoice.sellerName,
        seller_tax_id: invoice.sellerTaxId,
        buyer_name: invoice.buyerName,
        buyer_tax_id: invoice.buyerTaxId,
        remarks: invoice.remarks,
        lines: invoice.lines.map((line) => ({
          item_name: line.itemName,
          specification: line.specification,
          unit: line.unit,
          quantity: line.quantity,
          unit_price: line.unitPrice,
          amount: line.amount,
          tax_rate: line.taxRate,
          tax_amount: line.taxAmount,
          tax_classification_code: line.taxClassificationCode,
        })),
      };
      const result = (await invoke("create_invoice", { input })) as Record<
        string,
        unknown
      >;
      return { success: true, data: normalizeInvoiceRecord(result) as Invoice };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  updateWithLines: async (
    id: string,
    invoice: {
      companyId: string;
      periodId?: string;
      invoiceType?: string;
      invoiceNo?: string;
      invoiceCode?: string;
      invoiceDate?: string;
      amount?: number;
      taxAmount?: number;
      taxRate?: number;
      sellerName?: string;
      sellerTaxId?: string;
      buyerName?: string;
      buyerTaxId?: string;
      remarks?: string;
    },
    lines: InvoiceLineInput[],
  ): Promise<ApiResponse<Invoice>> => {
    try {
      const input: Record<string, unknown> = { company_id: invoice.companyId };
      if (invoice.periodId) input.period_id = invoice.periodId;
      if (invoice.invoiceType) input.invoice_type = invoice.invoiceType;
      if (invoice.invoiceNo) input.invoice_no = invoice.invoiceNo;
      if (invoice.invoiceCode) input.invoice_code = invoice.invoiceCode;
      if (invoice.invoiceDate) input.invoice_date = invoice.invoiceDate;
      if (invoice.amount !== undefined) input.amount = invoice.amount;
      if (invoice.taxAmount !== undefined) input.tax_amount = invoice.taxAmount;
      if (invoice.taxRate !== undefined) input.tax_rate = invoice.taxRate;
      if (invoice.sellerName) input.seller_name = invoice.sellerName;
      if (invoice.sellerTaxId) input.seller_tax_id = invoice.sellerTaxId;
      if (invoice.buyerName) input.buyer_name = invoice.buyerName;
      if (invoice.buyerTaxId) input.buyer_tax_id = invoice.buyerTaxId;
      if (invoice.remarks) input.remarks = invoice.remarks;
      const result = (await invoke("update_invoice_with_lines", {
        id,
        input,
        lines: lines.map((line) => ({
          item_name: line.itemName,
          specification: line.specification,
          unit: line.unit,
          quantity: line.quantity,
          unit_price: line.unitPrice,
          amount: line.amount,
          tax_rate: line.taxRate,
          tax_amount: line.taxAmount,
          tax_classification_code: line.taxClassificationCode,
        })),
      })) as Record<string, unknown>;
      return { success: true, data: normalizeInvoiceRecord(result) as Invoice };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  reviewOutput: async (
    invoiceId: string,
    companyId: string,
  ): Promise<ApiResponse<Invoice>> => {
    try {
      const result = (await invoke("review_output_invoice", {
        invoiceId,
        companyId,
      })) as Record<string, unknown>;
      return { success: true, data: normalizeInvoiceRecord(result) as Invoice };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  delete: async (id: string, companyId: string): Promise<ApiResponse<void>> => {
    try {
      await invoke("delete_invoice", { id, companyId });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  matchToVoucher: async (
    invoiceId: string,
    voucherId: string,
    companyId: string,
  ): Promise<ApiResponse<void>> => {
    try {
      await invoke("match_invoice_to_voucher", {
        invoiceId,
        voucherId,
        companyId,
      });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getByVoucher: async (
    voucherId: string,
    companyId: string,
  ): Promise<ApiResponse<Invoice[]>> => {
    try {
      const result = (await invoke("get_invoices_by_voucher", {
        voucherId,
        companyId,
      })) as Record<string, unknown>[];
      return {
        success: true,
        data: result.map(
          (invoice) => normalizeInvoiceRecord(invoice) as Invoice,
        ),
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getLines: async (
    invoiceId: string,
    companyId: string,
  ): Promise<ApiResponse<InvoiceLine[]>> => {
    try {
      const result = (await invoke("get_invoice_lines", {
        invoiceId,
        companyId,
      })) as Record<string, unknown>[];
      return { success: true, data: result.map(normalizeInvoiceLine) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  replaceLines: async (
    invoiceId: string,
    companyId: string,
    lines: InvoiceLineInput[],
  ): Promise<ApiResponse<InvoiceLine[]>> => {
    try {
      const result = (await invoke("replace_invoice_lines", {
        invoiceId,
        companyId,
        lines: lines.map((line) => ({
          item_name: line.itemName,
          specification: line.specification,
          unit: line.unit,
          quantity: line.quantity,
          unit_price: line.unitPrice,
          amount: line.amount,
          tax_rate: line.taxRate,
          tax_amount: line.taxAmount,
          tax_classification_code: line.taxClassificationCode,
        })),
      })) as Record<string, unknown>[];
      return { success: true, data: result.map(normalizeInvoiceLine) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  getTaxEvents: async (
    invoiceId: string,
    companyId: string,
  ): Promise<ApiResponse<InvoiceTaxEvent[]>> => {
    try {
      const result = (await invoke("get_invoice_tax_events", {
        invoiceId,
        companyId,
      })) as Record<string, unknown>[];
      return { success: true, data: result.map(normalizeInvoiceTaxEvent) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  createTaxEvent: async (
    invoiceId: string,
    companyId: string,
    input: {
      eventType: InvoiceTaxEventType;
      deductionPeriod?: string;
      deductibleTaxAmount: number;
      source: string;
      referenceNo?: string;
      remarks?: string;
    },
  ): Promise<ApiResponse<InvoiceTaxEvent>> => {
    try {
      const result = (await invoke("create_invoice_tax_event", {
        invoiceId,
        companyId,
        input: {
          event_type: input.eventType,
          deduction_period: input.deductionPeriod,
          deductible_tax_amount: input.deductibleTaxAmount,
          source: input.source,
          reference_no: input.referenceNo,
          remarks: input.remarks,
        },
      })) as Record<string, unknown>;
      return { success: true, data: normalizeInvoiceTaxEvent(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
