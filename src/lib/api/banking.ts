import { invoke } from "../tauri";
import type { ApiResponse } from './shared';

export interface BankTransaction {
  id: string;
  companyId: string;
  period: string;
  accountName: string;
  companyAccountId: string | null;
  serialNo: string;
  transactionDate: string;
  counterparty: string | null;
  summary: string | null;
  incomeAmount: number;
  expenseAmount: number;
  balance: number | null;
  receiptStatus: string;
  matchResult: string | null;
  voucherId: string | null;
  voucherNumber: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface SettlementRecord {
  id: string;
  companyId: string;
  period: string;
  settlementType: "receivable" | "payable";
  settlementNo: string;
  settlementDate: string;
  counterparty: string;
  invoiceNo: string | null;
  transactionNo: string | null;
  totalAmount: number;
  settledAmount: number;
  balanceAmount: number;
  settlementMethod: string;
  owner: string | null;
  status: string;
  sourceDocument: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BankReconciliationRecord {
  id: string;
  companyId: string;
  period: string;
  reconciliationNo: string;
  reconciliationDate: string;
  bankTransactionId: string | null;
  accountName: string;
  transactionNo: string;
  summary: string | null;
  bankAmount: number;
  bookAmount: number;
  differenceAmount: number;
  voucherNo: string | null;
  matchStatus: string;
  owner: string | null;
  status: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AccountTransfer {
  id: string;
  companyId: string;
  period: string;
  transferDate: string;
  fromAccount: string;
  toAccount: string;
  fromAccountId: string | null;
  toAccountId: string | null;
  feeSubjectCode: string | null;
  amount: number;
  fee: number;
  serialNo: string | null;
  voucherId: string | null;
  voucherNumber: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

type RawBankTransaction = {
  id: string;
  company_id: string;
  period: string;
  account_name: string;
  company_account_id: string | null;
  serial_no: string;
  transaction_date: string;
  counterparty: string | null;
  summary: string | null;
  income_amount: number;
  expense_amount: number;
  balance: number | null;
  receipt_status: string;
  match_result: string | null;
  voucher_id: string | null;
  voucher_number: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawSettlementRecord = {
  id: string;
  company_id: string;
  period: string;
  settlement_type: "receivable" | "payable";
  settlement_no: string;
  settlement_date: string;
  counterparty: string;
  invoice_no: string | null;
  transaction_no: string | null;
  total_amount: number;
  settled_amount: number;
  balance_amount: number;
  settlement_method: string;
  owner: string | null;
  status: string;
  source_document: string | null;
  created_at: string;
  updated_at: string;
};

type RawBankReconciliationRecord = {
  id: string;
  company_id: string;
  period: string;
  reconciliation_no: string;
  reconciliation_date: string;
  bank_transaction_id: string | null;
  account_name: string;
  transaction_no: string;
  summary: string | null;
  bank_amount: number;
  book_amount: number;
  difference_amount: number;
  voucher_no: string | null;
  match_status: string;
  owner: string | null;
  status: string;
  note: string | null;
  created_at: string;
  updated_at: string;
};

type RawAccountTransfer = {
  id: string;
  company_id: string;
  period: string;
  transfer_date: string;
  from_account: string;
  to_account: string;
  from_account_id: string | null;
  to_account_id: string | null;
  fee_subject_code: string | null;
  amount: number;
  fee: number;
  serial_no: string | null;
  voucher_id: string | null;
  voucher_number: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

const mapBankTransaction = (item: RawBankTransaction): BankTransaction => ({
  id: item.id,
  companyId: item.company_id,
  period: item.period,
  accountName: item.account_name,
  companyAccountId: item.company_account_id ?? null,
  serialNo: item.serial_no,
  transactionDate: item.transaction_date,
  counterparty: item.counterparty,
  summary: item.summary,
  incomeAmount: item.income_amount,
  expenseAmount: item.expense_amount,
  balance: item.balance,
  receiptStatus: item.receipt_status,
  matchResult: item.match_result,
  voucherId: item.voucher_id ?? null,
  voucherNumber: item.voucher_number ?? null,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapSettlementRecord = (item: RawSettlementRecord): SettlementRecord => ({
  id: item.id,
  companyId: item.company_id,
  period: item.period,
  settlementType: item.settlement_type,
  settlementNo: item.settlement_no,
  settlementDate: item.settlement_date,
  counterparty: item.counterparty,
  invoiceNo: item.invoice_no,
  transactionNo: item.transaction_no,
  totalAmount: item.total_amount,
  settledAmount: item.settled_amount,
  balanceAmount: item.balance_amount,
  settlementMethod: item.settlement_method,
  owner: item.owner,
  status: item.status,
  sourceDocument: item.source_document,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapBankReconciliationRecord = (
  item: RawBankReconciliationRecord,
): BankReconciliationRecord => ({
  id: item.id,
  companyId: item.company_id,
  period: item.period,
  reconciliationNo: item.reconciliation_no,
  reconciliationDate: item.reconciliation_date,
  bankTransactionId: item.bank_transaction_id,
  accountName: item.account_name,
  transactionNo: item.transaction_no,
  summary: item.summary,
  bankAmount: item.bank_amount,
  bookAmount: item.book_amount,
  differenceAmount: item.difference_amount,
  voucherNo: item.voucher_no,
  matchStatus: item.match_status,
  owner: item.owner,
  status: item.status,
  note: item.note,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapAccountTransfer = (item: RawAccountTransfer): AccountTransfer => ({
  id: item.id,
  companyId: item.company_id,
  period: item.period,
  transferDate: item.transfer_date,
  fromAccount: item.from_account,
  toAccount: item.to_account,
  fromAccountId: item.from_account_id ?? null,
  toAccountId: item.to_account_id ?? null,
  feeSubjectCode: item.fee_subject_code ?? null,
  amount: item.amount,
  fee: item.fee,
  serialNo: item.serial_no,
  voucherId: item.voucher_id,
  voucherNumber: item.voucher_number,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

export const bankTransactionApi = {
  getBankTransactions: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<BankTransaction[]>> => {
    try {
      const result = (await invoke("get_bank_transactions", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawBankTransaction[];
      return { success: true, data: result.map(mapBankTransaction) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createBankTransaction: async (input: {
    companyId: string;
    period: string;
    accountName: string;
    companyAccountId: string;
    serialNo: string;
    transactionDate: string;
    counterparty?: string;
    summary?: string;
    incomeAmount: number;
    expenseAmount: number;
    balance?: number;
    receiptStatus?: string;
  }): Promise<ApiResponse<BankTransaction>> => {
    try {
      const result = (await invoke("create_bank_transaction", {
        input: {
          company_id: input.companyId,
          period: input.period,
          account_name: input.accountName,
          company_account_id: input.companyAccountId,
          serial_no: input.serialNo,
          transaction_date: input.transactionDate,
          counterparty: input.counterparty,
          summary: input.summary,
          income_amount: input.incomeAmount,
          expense_amount: input.expenseAmount,
          balance: input.balance,
          receipt_status: input.receiptStatus,
        },
      })) as RawBankTransaction;
      return { success: true, data: mapBankTransaction(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateBankTransaction: async (input: {
    id: string;
    companyId: string;
    accountName: string;
    companyAccountId: string;
    serialNo: string;
    transactionDate: string;
    counterparty?: string;
    summary?: string;
    incomeAmount: number;
    expenseAmount: number;
    balance?: number;
    receiptStatus?: string;
  }): Promise<ApiResponse<BankTransaction>> => {
    try {
      const result = (await invoke("update_bank_transaction", {
        input: {
          id: input.id,
          company_id: input.companyId,
          account_name: input.accountName,
          company_account_id: input.companyAccountId,
          serial_no: input.serialNo,
          transaction_date: input.transactionDate,
          counterparty: input.counterparty,
          summary: input.summary,
          income_amount: input.incomeAmount,
          expense_amount: input.expenseAmount,
          balance: input.balance,
          receipt_status: input.receiptStatus,
        },
      })) as RawBankTransaction;
      return { success: true, data: mapBankTransaction(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const settlementRecordApi = {
  getSettlementRecords: async (filters: {
    companyId: string;
    period?: string;
    settlementType: "receivable" | "payable";
  }): Promise<ApiResponse<SettlementRecord[]>> => {
    try {
      const result = (await invoke("get_settlement_records", {
        companyId: filters.companyId,
        period: filters.period,
        settlementType: filters.settlementType,
      })) as RawSettlementRecord[];
      return { success: true, data: result.map(mapSettlementRecord) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createSettlementRecord: async (input: {
    companyId: string;
    period: string;
    settlementType: "receivable" | "payable";
    settlementNo: string;
    settlementDate: string;
    counterparty: string;
    invoiceNo?: string;
    transactionNo?: string;
    totalAmount: number;
    settledAmount: number;
    settlementMethod?: string;
    owner?: string;
    status?: string;
    sourceDocument?: string;
  }): Promise<ApiResponse<SettlementRecord>> => {
    try {
      const result = (await invoke("create_settlement_record", {
        input: {
          company_id: input.companyId,
          period: input.period,
          settlement_type: input.settlementType,
          settlement_no: input.settlementNo,
          settlement_date: input.settlementDate,
          counterparty: input.counterparty,
          invoice_no: input.invoiceNo,
          transaction_no: input.transactionNo,
          total_amount: input.totalAmount,
          settled_amount: input.settledAmount,
          settlement_method: input.settlementMethod,
          owner: input.owner,
          status: input.status,
          source_document: input.sourceDocument,
        },
      })) as RawSettlementRecord;
      return { success: true, data: mapSettlementRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateSettlementRecord: async (input: {
    id: string;
    companyId: string;
    settlementNo: string;
    settlementDate: string;
    counterparty: string;
    invoiceNo?: string;
    transactionNo?: string;
    totalAmount: number;
    settledAmount: number;
    settlementMethod?: string;
    owner?: string;
    status?: string;
    sourceDocument?: string;
  }): Promise<ApiResponse<SettlementRecord>> => {
    try {
      const result = (await invoke("update_settlement_record", {
        input: {
          id: input.id,
          company_id: input.companyId,
          settlement_no: input.settlementNo,
          settlement_date: input.settlementDate,
          counterparty: input.counterparty,
          invoice_no: input.invoiceNo,
          transaction_no: input.transactionNo,
          total_amount: input.totalAmount,
          settled_amount: input.settledAmount,
          settlement_method: input.settlementMethod,
          owner: input.owner,
          status: input.status,
          source_document: input.sourceDocument,
        },
      })) as RawSettlementRecord;
      return { success: true, data: mapSettlementRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const bankReconciliationApi = {
  getBankReconciliationRecords: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<BankReconciliationRecord[]>> => {
    try {
      const result = (await invoke("get_bank_reconciliation_records", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawBankReconciliationRecord[];
      return { success: true, data: result.map(mapBankReconciliationRecord) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createBankReconciliationRecord: async (
    input: any,
  ): Promise<ApiResponse<BankReconciliationRecord>> => {
    try {
      const result = (await invoke("create_bank_reconciliation_record", {
        input: {
          ...input,
          company_id: input.companyId,
          bank_transaction_id: input.bankTransactionId,
          reconciliation_no: input.reconciliationNo,
          reconciliation_date: input.reconciliationDate,
          account_name: input.accountName,
          transaction_no: input.transactionNo,
          bank_amount: input.bankAmount,
          book_amount: input.bookAmount,
          voucher_no: input.voucherNo,
          match_status: input.matchStatus,
        },
      })) as RawBankReconciliationRecord;
      return { success: true, data: mapBankReconciliationRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateBankReconciliationRecord: async (
    input: any,
  ): Promise<ApiResponse<BankReconciliationRecord>> => {
    try {
      const result = (await invoke("update_bank_reconciliation_record", {
        input: {
          ...input,
          company_id: input.companyId,
          bank_transaction_id: input.bankTransactionId,
          reconciliation_no: input.reconciliationNo,
          reconciliation_date: input.reconciliationDate,
          account_name: input.accountName,
          transaction_no: input.transactionNo,
          bank_amount: input.bankAmount,
          book_amount: input.bookAmount,
          voucher_no: input.voucherNo,
          match_status: input.matchStatus,
        },
      })) as RawBankReconciliationRecord;
      return { success: true, data: mapBankReconciliationRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const accountTransferApi = {
  getAccountTransfers: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<AccountTransfer[]>> => {
    try {
      const result = (await invoke("get_account_transfers", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawAccountTransfer[];
      return { success: true, data: result.map(mapAccountTransfer) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createAccountTransfer: async (input: {
    companyId: string;
    period: string;
    transferDate: string;
    fromAccount: string;
    toAccount: string;
    fromAccountId: string;
    toAccountId: string;
    feeSubjectCode?: string;
    amount: number;
    fee?: number;
    serialNo?: string;
  }): Promise<ApiResponse<AccountTransfer>> => {
    try {
      const result = (await invoke("create_account_transfer", {
        input: {
          company_id: input.companyId,
          period: input.period,
          transfer_date: input.transferDate,
          from_account: input.fromAccount,
          to_account: input.toAccount,
          from_account_id: input.fromAccountId,
          to_account_id: input.toAccountId,
          fee_subject_code: input.feeSubjectCode,
          amount: input.amount,
          fee: input.fee,
          serial_no: input.serialNo,
        },
      })) as RawAccountTransfer;
      return { success: true, data: mapAccountTransfer(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateAccountTransfer: async (input: {
    id: string;
    companyId: string;
    transferDate: string;
    fromAccount: string;
    toAccount: string;
    fromAccountId: string;
    toAccountId: string;
    feeSubjectCode?: string;
    amount: number;
    fee?: number;
    serialNo?: string;
  }): Promise<ApiResponse<AccountTransfer>> => {
    try {
      const result = (await invoke("update_account_transfer", {
        input: {
          id: input.id,
          company_id: input.companyId,
          transfer_date: input.transferDate,
          from_account: input.fromAccount,
          to_account: input.toAccount,
          from_account_id: input.fromAccountId,
          to_account_id: input.toAccountId,
          fee_subject_code: input.feeSubjectCode,
          amount: input.amount,
          fee: input.fee,
          serial_no: input.serialNo,
        },
      })) as RawAccountTransfer;
      return { success: true, data: mapAccountTransfer(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
