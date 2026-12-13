import { invoke } from "../tauri";
import type { ApiResponse } from './shared';

export interface FixedAsset {
  id: string;
  policyLocked?: boolean | null;
  companyId: string;
  period: string;
  assetCode: string;
  assetName: string;
  category: string;
  categoryId: string | null;
  startDate: string;
  originalValue: number;
  usefulLifeMonths: number;
  residualRate: number;
  depreciationMethod: string;
  assetAccount: string;
  accumulatedDepreciationAccount: string;
  expenseAccount: string | null;
  openingAccumulatedDepreciation: number;
  openingDepreciationMonths: number;
  sourceDocument: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface DepreciationBatch {
  id: string;
  companyId: string;
  period: string;
  assetCount: number;
  depreciationAmount: number;
  voucherId: string | null;
  voucherNumber: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface FixedAssetDepreciationLine {
  id: string;
  batchId: string;
  companyId: string;
  period: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  category: string;
  depreciationMethod: string;
  expenseAccount: string;
  accumulatedDepreciationAccount: string;
  depreciableAmount: number;
  monthsDepreciated: number;
  openingAccumulatedDepreciation: number;
  depreciationAmount: number;
  closingAccumulatedDepreciation: number;
  closingNetValue: number;
  voucherId: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

type RawFixedAsset = {
  id: string;
  policy_locked?: boolean;
  company_id: string;
  period: string;
  asset_code: string;
  asset_name: string;
  category: string;
  category_id: string | null;
  start_date: string;
  original_value: number;
  useful_life_months: number;
  residual_rate: number;
  depreciation_method: string;
  asset_account: string;
  accumulated_depreciation_account: string;
  expense_account: string | null;
  opening_accumulated_depreciation: number;
  opening_depreciation_months: number;
  source_document: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawDepreciationBatch = {
  id: string;
  company_id: string;
  period: string;
  asset_count: number;
  depreciation_amount: number;
  voucher_id: string | null;
  voucher_number: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawFixedAssetDepreciationLine = {
  id: string;
  batch_id: string;
  company_id: string;
  period: string;
  asset_id: string;
  asset_code: string;
  asset_name: string;
  category: string;
  depreciation_method: string;
  expense_account: string;
  accumulated_depreciation_account: string;
  depreciable_amount: number;
  months_depreciated: number;
  opening_accumulated_depreciation: number;
  depreciation_amount: number;
  closing_accumulated_depreciation: number;
  closing_net_value: number;
  voucher_id: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

const mapFixedAsset = (item: RawFixedAsset): FixedAsset => ({
  id: item.id,
  policyLocked: typeof item.policy_locked === 'boolean' ? item.policy_locked : null,
  companyId: item.company_id,
  period: item.period,
  assetCode: item.asset_code,
  assetName: item.asset_name,
  category: item.category,
  categoryId: item.category_id,
  startDate: item.start_date,
  originalValue: item.original_value,
  usefulLifeMonths: item.useful_life_months,
  residualRate: item.residual_rate,
  depreciationMethod: item.depreciation_method,
  assetAccount: item.asset_account,
  accumulatedDepreciationAccount: item.accumulated_depreciation_account,
  expenseAccount: item.expense_account,
  openingAccumulatedDepreciation: item.opening_accumulated_depreciation,
  openingDepreciationMonths: item.opening_depreciation_months,
  sourceDocument: item.source_document,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapDepreciationBatch = (
  item: RawDepreciationBatch,
): DepreciationBatch => ({
  id: item.id,
  companyId: item.company_id,
  period: item.period,
  assetCount: item.asset_count,
  depreciationAmount: item.depreciation_amount,
  voucherId: item.voucher_id,
  voucherNumber: item.voucher_number,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapFixedAssetDepreciationLine = (
  item: RawFixedAssetDepreciationLine,
): FixedAssetDepreciationLine => ({
  id: item.id,
  batchId: item.batch_id,
  companyId: item.company_id,
  period: item.period,
  assetId: item.asset_id,
  assetCode: item.asset_code,
  assetName: item.asset_name,
  category: item.category,
  depreciationMethod: item.depreciation_method,
  expenseAccount: item.expense_account,
  accumulatedDepreciationAccount: item.accumulated_depreciation_account,
  depreciableAmount: item.depreciable_amount,
  monthsDepreciated: item.months_depreciated,
  openingAccumulatedDepreciation: item.opening_accumulated_depreciation,
  depreciationAmount: item.depreciation_amount,
  closingAccumulatedDepreciation: item.closing_accumulated_depreciation,
  closingNetValue: item.closing_net_value,
  voucherId: item.voucher_id,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

export const fixedAssetApi = {
  getFixedAssets: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<FixedAsset[]>> => {
    try {
      const result = (await invoke("get_fixed_assets", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawFixedAsset[];
      return { success: true, data: result.map(mapFixedAsset) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  getDepreciationBatch: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<DepreciationBatch | null>> => {
    try {
      const result = (await invoke("get_fixed_asset_depreciation_batch", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawDepreciationBatch | null;
      return {
        success: true,
        data: result ? mapDepreciationBatch(result) : null,
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  getDepreciationLines: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<FixedAssetDepreciationLine[]>> => {
    try {
      const result = (await invoke("get_fixed_asset_depreciation_lines", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawFixedAssetDepreciationLine[];
      return {
        success: true,
        data: result.map(mapFixedAssetDepreciationLine),
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  prepareDepreciationBatch: async (input: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<DepreciationBatch>> => {
    try {
      const result = (await invoke("prepare_fixed_asset_depreciation_batch", {
        companyId: input.companyId,
        period: input.period,
      })) as RawDepreciationBatch;
      return { success: true, data: mapDepreciationBatch(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createFixedAsset: async (input: {
    companyId: string;
    period: string;
    assetCode: string;
    assetName: string;
    categoryId: string;
    startDate: string;
    originalValue: number;
    usefulLifeMonths: number;
    residualRate?: number;
    openingAccumulatedDepreciation?: number;
    openingDepreciationMonths?: number;
    sourceDocument?: string;
  }): Promise<ApiResponse<FixedAsset>> => {
    try {
      const result = (await invoke("create_fixed_asset", {
        input: {
          company_id: input.companyId,
          period: input.period,
          asset_code: input.assetCode,
          asset_name: input.assetName,
          category_id: input.categoryId,
          start_date: input.startDate,
          original_value: input.originalValue,
          useful_life_months: input.usefulLifeMonths,
          residual_rate: input.residualRate,
          opening_accumulated_depreciation:
            input.openingAccumulatedDepreciation,
          opening_depreciation_months: input.openingDepreciationMonths,
          source_document: input.sourceDocument,
        },
      })) as RawFixedAsset;
      return { success: true, data: mapFixedAsset(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateFixedAsset: async (input: {
    id: string;
    companyId: string;
    assetCode: string;
    assetName: string;
    categoryId: string;
    startDate: string;
    originalValue: number;
    usefulLifeMonths: number;
    residualRate?: number;
    openingAccumulatedDepreciation?: number;
    openingDepreciationMonths?: number;
    sourceDocument?: string;
  }): Promise<ApiResponse<FixedAsset>> => {
    try {
      const result = (await invoke("update_fixed_asset", {
        input: {
          id: input.id,
          company_id: input.companyId,
          asset_code: input.assetCode,
          asset_name: input.assetName,
          category_id: input.categoryId,
          start_date: input.startDate,
          original_value: input.originalValue,
          useful_life_months: input.usefulLifeMonths,
          residual_rate: input.residualRate,
          opening_accumulated_depreciation:
            input.openingAccumulatedDepreciation,
          opening_depreciation_months: input.openingDepreciationMonths,
          source_document: input.sourceDocument,
        },
      })) as RawFixedAsset;
      return { success: true, data: mapFixedAsset(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
