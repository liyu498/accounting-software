import { invoke } from "../tauri";
import { documentOriginalToRaw } from "../documentRecordWorkflow.js";
import type { ApiResponse } from './shared';

export interface DocumentRecord {
  id: string;
  companyId: string;
  period: string;
  businessDate: string;
  documentCode: string;
  businessType: string;
  partner: string | null;
  amount: number;
  owner: string | null;
  attachmentStatus: string;
  stampTaxItem: string | null;
  stampTaxRate: number | null;
  voucherId: string | null;
  voucherNumber: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface BusinessOrder {
  id: string;
  companyId: string;
  period: string;
  orderType: "purchase" | "sales";
  orderNo: string;
  businessDate: string;
  counterparty: string;
  goodsName: string;
  amount: number;
  fulfillmentStatus: string;
  invoiceStatus: string;
  settlementStatus: string;
  status: string;
  sourceDocument: string | null;
  voucherId: string | null;
  voucherNumber: string | null;
  createdAt: string;
  updatedAt: string;
}

type RawDocumentRecord = {
  id: string;
  company_id: string;
  period: string;
  business_date: string;
  document_code: string;
  business_type: string;
  partner: string | null;
  amount: number;
  owner: string | null;
  attachment_status: string;
  stamp_tax_item: string | null;
  stamp_tax_rate: number | null;
  voucher_id: string | null;
  voucher_number: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawBusinessOrder = {
  id: string;
  company_id: string;
  period: string;
  order_type: "purchase" | "sales";
  order_no: string;
  business_date: string;
  counterparty: string;
  goods_name: string;
  amount: number;
  fulfillment_status: string;
  invoice_status: string;
  settlement_status: string;
  status: string;
  source_document: string | null;
  voucher_id: string | null;
  voucher_number: string | null;
  created_at: string;
  updated_at: string;
};

const mapDocumentRecord = (item: RawDocumentRecord): DocumentRecord => ({
  id: item.id,
  companyId: item.company_id,
  period: item.period,
  businessDate: item.business_date,
  documentCode: item.document_code,
  businessType: item.business_type,
  partner: item.partner,
  amount: item.amount,
  owner: item.owner,
  attachmentStatus: item.attachment_status,
  stampTaxItem: item.stamp_tax_item,
  stampTaxRate: item.stamp_tax_rate,
  voucherId: item.voucher_id,
  voucherNumber: item.voucher_number,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapBusinessOrder = (item: RawBusinessOrder): BusinessOrder => ({
  id: item.id,
  companyId: item.company_id,
  period: item.period,
  orderType: item.order_type,
  orderNo: item.order_no,
  businessDate: item.business_date,
  counterparty: item.counterparty,
  goodsName: item.goods_name,
  amount: item.amount,
  fulfillmentStatus: item.fulfillment_status,
  invoiceStatus: item.invoice_status,
  settlementStatus: item.settlement_status,
  status: item.status,
  sourceDocument: item.source_document,
  voucherId: item.voucher_id,
  voucherNumber: item.voucher_number,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

export const documentRecordApi = {
  getDocumentRecords: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<DocumentRecord[]>> => {
    try {
      const result = (await invoke("get_document_records", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawDocumentRecord[];
      return { success: true, data: result.map(mapDocumentRecord) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createDocumentRecord: async (input: {
    companyId: string;
    period: string;
    businessDate: string;
    documentCode: string;
    businessType: string;
    partner?: string;
    amount: number;
    owner?: string;
    attachmentStatus?: string;
    stampTaxItem?: string;
    stampTaxRate?: number;
  }): Promise<ApiResponse<DocumentRecord>> => {
    try {
      const result = (await invoke("create_document_record", {
        input: {
          company_id: input.companyId,
          period: input.period,
          business_date: input.businessDate,
          document_code: input.documentCode,
          business_type: input.businessType,
          partner: input.partner,
          amount: input.amount,
          owner: input.owner,
          attachment_status: input.attachmentStatus,
          stamp_tax_item: input.stampTaxItem,
          stamp_tax_rate: input.stampTaxRate,
        },
      })) as RawDocumentRecord;
      return { success: true, data: mapDocumentRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateDocumentRecord: async (input: {
    id: string;
    companyId: string;
    businessDate: string;
    documentCode: string;
    businessType: string;
    partner?: string;
    amount: number;
    owner?: string;
    attachmentStatus?: string;
    stampTaxItem?: string;
    stampTaxRate?: number;
    expectedRecord: DocumentRecord;
  }): Promise<ApiResponse<DocumentRecord>> => {
    try {
      const result = (await invoke("update_document_record", {
        input: {
          id: input.id,
          expected_record: documentOriginalToRaw(input.expectedRecord),
          company_id: input.companyId,
          business_date: input.businessDate,
          document_code: input.documentCode,
          business_type: input.businessType,
          partner: input.partner,
          amount: input.amount,
          owner: input.owner,
          attachment_status: input.attachmentStatus,
          stamp_tax_item: input.stampTaxItem,
          stamp_tax_rate: input.stampTaxRate,
        },
      })) as RawDocumentRecord;
      return { success: true, data: mapDocumentRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const businessOrderApi = {
  getBusinessOrders: async (filters: {
    companyId: string;
    period: string;
    orderType: "purchase" | "sales";
  }): Promise<ApiResponse<BusinessOrder[]>> => {
    try {
      const result = (await invoke("get_business_orders", {
        companyId: filters.companyId,
        period: filters.period,
        orderType: filters.orderType,
      })) as RawBusinessOrder[];
      return { success: true, data: result.map(mapBusinessOrder) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createBusinessOrder: async (input: {
    companyId: string;
    period: string;
    orderType: "purchase" | "sales";
    orderNo: string;
    businessDate: string;
    counterparty: string;
    goodsName: string;
    amount: number;
    fulfillmentStatus?: string;
    invoiceStatus?: string;
    settlementStatus?: string;
    status?: string;
    sourceDocument?: string;
  }): Promise<ApiResponse<BusinessOrder>> => {
    try {
      const result = (await invoke("create_business_order", {
        input: {
          company_id: input.companyId,
          period: input.period,
          order_type: input.orderType,
          order_no: input.orderNo,
          business_date: input.businessDate,
          counterparty: input.counterparty,
          goods_name: input.goodsName,
          amount: input.amount,
          fulfillment_status: input.fulfillmentStatus,
          invoice_status: input.invoiceStatus,
          settlement_status: input.settlementStatus,
          status: input.status,
          source_document: input.sourceDocument,
        },
      })) as RawBusinessOrder;
      return { success: true, data: mapBusinessOrder(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateBusinessOrder: async (input: {
    id: string;
    companyId: string;
    orderNo: string;
    businessDate: string;
    counterparty: string;
    goodsName: string;
    amount: number;
    fulfillmentStatus?: string;
    invoiceStatus?: string;
    settlementStatus?: string;
    status?: string;
    sourceDocument?: string;
  }): Promise<ApiResponse<BusinessOrder>> => {
    try {
      const result = (await invoke("update_business_order", {
        input: {
          id: input.id,
          company_id: input.companyId,
          order_no: input.orderNo,
          business_date: input.businessDate,
          counterparty: input.counterparty,
          goods_name: input.goodsName,
          amount: input.amount,
          fulfillment_status: input.fulfillmentStatus,
          invoice_status: input.invoiceStatus,
          settlement_status: input.settlementStatus,
          status: input.status,
          source_document: input.sourceDocument,
        },
      })) as RawBusinessOrder;
      return { success: true, data: mapBusinessOrder(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
