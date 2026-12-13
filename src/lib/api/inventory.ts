import { invoke } from "../tauri";
import type { ApiResponse } from './shared';

export interface CostCarryoverRecord {
  id: string;
  companyId: string;
  period: string;
  batchNo: string;
  carryoverDate: string;
  valuationMethod: string;
  sourceBillNo: string;
  inventoryName: string;
  debitSubject: string;
  creditSubject: string;
  costAmount: number;
  differenceAmount: number;
  voucherId: string | null;
  voucherNo: string | null;
  status: string;
  sourceDocument: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryMovement {
  id: string;
  companyId: string;
  period: string;
  movementDate: string;
  billNo: string;
  movementType: string;
  inventoryName: string;
  warehouse: string;
  counterparty: string | null;
  unit: string;
  quantity: number;
  amount: number;
  inventoryItemId: string | null;
  warehouseId: string | null;
  direction: "inbound" | "outbound" | null;
  unitCost: number;
  confirmedAt: string | null;
  sourceDocument: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryItem {
  id: string;
  unitLocked?: boolean | null;
  companyId: string;
  itemCode: string;
  itemName: string;
  specification: string | null;
  unit: string;
  unitId: string | null;
  taxRate: number | null;
  defaultSubject: string | null;
  category: string | null;
  categoryId: string | null;
  valuationMethod: string;
  inventorySubject: string;
  costSubject: string;
  safetyStock: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryCategory {
  id: string;
  companyId: string;
  categoryCode: string;
  categoryName: string;
  inventorySubject: string;
  costSubject: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryWarehouse {
  id: string;
  companyId: string;
  warehouseCode: string;
  warehouseName: string;
  location: string | null;
  manager: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryBomLine {
  id: string;
  bomId: string;
  companyId: string;
  componentItemId: string;
  componentItemCode: string;
  componentItemName: string;
  componentSpecification: string | null;
  componentUnit: string;
  quantity: number;
  lossRate: number;
  sortOrder: number;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryBom {
  id: string;
  companyId: string;
  bomCode: string;
  bomName: string;
  version: string;
  parentItemId: string;
  parentItemCode: string;
  parentItemName: string;
  parentSpecification: string | null;
  parentUnit: string;
  effectiveDate: string;
  expirationDate: string | null;
  status: string;
  note: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  lines: InventoryBomLine[];
}

export interface InventoryStockBalance {
  companyId: string;
  throughPeriod: string;
  warehouseId: string | null;
  inventoryItemId: string;
  itemCode: string;
  itemName: string;
  warehouse: string;
  unit: string;
  quantity: number;
  amount: number;
  averageUnitCost: number;
  safetyStock: number;
}

export interface InventoryOpeningBalance {
  id: string;
  companyId: string;
  periodId: string;
  period: string;
  inventoryItemId: string;
  warehouseId: string;
  itemCode: string;
  itemName: string;
  warehouseName: string;
  unit: string;
  inventorySubject: string;
  quantity: number;
  amount: number;
  status: string;
  movementId: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryOpeningReconciliation {
  companyId: string;
  periodId: string;
  period: string;
  openingPeriodId: string;
  openingPeriodLabel: string;
  canEdit: boolean;
  canFinalize: boolean;
  subjects: Array<{ accountCode: string; accountName: string | null; detailAmount: number; ledgerAmount: number; differenceAmount: number }>;
  detailAmount: number;
  ledgerAmount: number;
  differenceAmount: number;
  isReconciled: boolean;
  financialOpeningFinalized: boolean;
  inventoryOpeningFinalized: boolean;
  message: string;
}

export interface InventoryStocktake {
  id: string;
  companyId: string;
  periodId: string;
  period: string;
  stocktakeNo: string;
  stocktakeDate: string;
  warehouseId: string;
  warehouseName: string;
  status: string;
  note: string | null;
  sourceMovementMaxRowid: number;
  voucherId: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  voidedAt: string | null;
  voidedBy: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryStocktakeLine {
  id: string;
  stocktakeId: string;
  companyId: string;
  inventoryItemId: string;
  itemCode: string;
  itemName: string;
  unit: string;
  inventorySubject: string;
  bookQuantity: number;
  bookAmount: number;
  bookUnitCost: number;
  actualQuantity: number | null;
  actualUnitCost: number | null;
  varianceQuantity: number;
  varianceAmount: number;
  reason: string | null;
  movementId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MeasurementUnit {
  id: string;
  definitionLocked?: boolean | null;
  companyId: string;
  unitName: string;
  unitGroup: string | null;
  baseUnit: string | null;
  conversionRate: number;
  precisionDigits: number;
  remark: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

type RawCostCarryoverRecord = {
  id: string;
  company_id: string;
  period: string;
  batch_no: string;
  carryover_date: string;
  valuation_method: string;
  source_bill_no: string;
  inventory_name: string;
  debit_subject: string;
  credit_subject: string;
  cost_amount: number;
  difference_amount: number;
  voucher_id: string | null;
  voucher_no: string | null;
  status: string;
  source_document: string | null;
  created_at: string;
  updated_at: string;
};

type RawInventoryMovement = {
  id: string;
  company_id: string;
  period: string;
  movement_date: string;
  bill_no: string;
  movement_type: string;
  inventory_name: string;
  warehouse: string;
  counterparty: string | null;
  unit: string;
  quantity: number;
  amount: number;
  inventory_item_id: string | null;
  warehouse_id: string | null;
  direction: "inbound" | "outbound" | null;
  unit_cost: number;
  confirmed_at: string | null;
  source_document: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawInventoryItem = {
  id: string;
  unit_locked?: boolean;
  company_id: string;
  item_code: string;
  item_name: string;
  specification: string | null;
  unit: string;
  unit_id: string | null;
  tax_rate: number | null;
  default_subject: string | null;
  category: string | null;
  category_id: string | null;
  valuation_method: string;
  inventory_subject: string;
  cost_subject: string;
  safety_stock: number;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawInventoryCategory = {
  id: string;
  company_id: string;
  category_code: string;
  category_name: string;
  inventory_subject: string;
  cost_subject: string;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawInventoryWarehouse = {
  id: string;
  company_id: string;
  warehouse_code: string;
  warehouse_name: string;
  location: string | null;
  manager: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawInventoryBomLine = {
  id: string;
  bom_id: string;
  company_id: string;
  component_item_id: string;
  component_item_code: string;
  component_item_name: string;
  component_specification: string | null;
  component_unit: string;
  quantity: number;
  loss_rate: number;
  sort_order: number;
  note: string | null;
  created_at: string;
  updated_at: string;
};

type RawInventoryBom = {
  id: string;
  company_id: string;
  bom_code: string;
  bom_name: string;
  version: string;
  parent_item_id: string;
  parent_item_code: string;
  parent_item_name: string;
  parent_specification: string | null;
  parent_unit: string;
  effective_date: string;
  expiration_date: string | null;
  status: string;
  note: string | null;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
  lines: RawInventoryBomLine[];
};

type RawInventoryStockBalance = {
  company_id: string;
  through_period: string;
  warehouse_id: string | null;
  inventory_item_id: string;
  item_code: string;
  item_name: string;
  warehouse: string;
  unit: string;
  quantity: number;
  amount: number;
  average_unit_cost: number;
  safety_stock: number;
};

type RawInventoryOpeningBalance = {
  id: string;
  company_id: string;
  period_id: string;
  period: string;
  inventory_item_id: string;
  warehouse_id: string;
  item_code: string;
  item_name: string;
  warehouse_name: string;
  unit: string;
  inventory_subject: string;
  quantity: number;
  amount: number;
  status: string;
  movement_id: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

type RawInventoryOpeningReconciliation = {
  company_id: string;
  period_id: string;
  period: string;
  opening_period_id: string;
  opening_period_label: string;
  can_edit: boolean;
  can_finalize: boolean;
  subjects: Array<{ account_code: string; account_name: string | null; detail_amount: number; ledger_amount: number; difference_amount: number }>;
  detail_amount: number;
  ledger_amount: number;
  difference_amount: number;
  is_reconciled: boolean;
  financial_opening_finalized: boolean;
  inventory_opening_finalized: boolean;
  message: string;
};

type RawInventoryStocktake = {
  id: string;
  company_id: string;
  period_id: string;
  period: string;
  stocktake_no: string;
  stocktake_date: string;
  warehouse_id: string;
  warehouse_name: string;
  status: string;
  note: string | null;
  source_movement_max_rowid: number;
  voucher_id: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  voided_at: string | null;
  voided_by: string | null;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

type RawInventoryStocktakeLine = {
  id: string;
  stocktake_id: string;
  company_id: string;
  inventory_item_id: string;
  item_code: string;
  item_name: string;
  unit: string;
  inventory_subject: string;
  book_quantity: number;
  book_amount: number;
  book_unit_cost: number;
  actual_quantity: number | null;
  actual_unit_cost: number | null;
  variance_quantity: number;
  variance_amount: number;
  reason: string | null;
  movement_id: string | null;
  created_at: string;
  updated_at: string;
};

type RawMeasurementUnit = {
  id: string;
  definition_locked?: boolean;
  company_id: string;
  unit_name: string;
  unit_group: string | null;
  base_unit: string | null;
  conversion_rate: number;
  precision_digits: number;
  remark: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

const mapCostCarryoverRecord = (
  i: RawCostCarryoverRecord,
): CostCarryoverRecord => ({
  id: i.id,
  companyId: i.company_id,
  period: i.period,
  batchNo: i.batch_no,
  carryoverDate: i.carryover_date,
  valuationMethod: i.valuation_method,
  sourceBillNo: i.source_bill_no,
  inventoryName: i.inventory_name,
  debitSubject: i.debit_subject,
  creditSubject: i.credit_subject,
  costAmount: i.cost_amount,
  differenceAmount: i.difference_amount,
  voucherId: i.voucher_id,
  voucherNo: i.voucher_no,
  status: i.status,
  sourceDocument: i.source_document,
  createdAt: i.created_at,
  updatedAt: i.updated_at,
});

const mapInventoryMovement = (
  item: RawInventoryMovement,
): InventoryMovement => ({
  id: item.id,
  companyId: item.company_id,
  period: item.period,
  movementDate: item.movement_date,
  billNo: item.bill_no,
  movementType: item.movement_type,
  inventoryName: item.inventory_name,
  warehouse: item.warehouse,
  counterparty: item.counterparty,
  unit: item.unit,
  quantity: item.quantity,
  amount: item.amount,
  inventoryItemId: item.inventory_item_id,
  warehouseId: item.warehouse_id,
  direction: item.direction,
  unitCost: item.unit_cost,
  confirmedAt: item.confirmed_at,
  sourceDocument: item.source_document,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapInventoryItem = (item: RawInventoryItem): InventoryItem => ({
  id: item.id,
  unitLocked: typeof item.unit_locked === 'boolean' ? item.unit_locked : null,
  companyId: item.company_id,
  itemCode: item.item_code,
  itemName: item.item_name,
  specification: item.specification,
  unit: item.unit,
  unitId: item.unit_id,
  taxRate: item.tax_rate,
  defaultSubject: item.default_subject,
  category: item.category,
  categoryId: item.category_id,
  valuationMethod: item.valuation_method,
  inventorySubject: item.inventory_subject,
  costSubject: item.cost_subject,
  safetyStock: item.safety_stock,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapInventoryCategory = (
  item: RawInventoryCategory,
): InventoryCategory => ({
  id: item.id,
  companyId: item.company_id,
  categoryCode: item.category_code,
  categoryName: item.category_name,
  inventorySubject: item.inventory_subject,
  costSubject: item.cost_subject,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapInventoryWarehouse = (
  item: RawInventoryWarehouse,
): InventoryWarehouse => ({
  id: item.id,
  companyId: item.company_id,
  warehouseCode: item.warehouse_code,
  warehouseName: item.warehouse_name,
  location: item.location,
  manager: item.manager,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapInventoryBomLine = (item: RawInventoryBomLine): InventoryBomLine => ({
  id: item.id,
  bomId: item.bom_id,
  companyId: item.company_id,
  componentItemId: item.component_item_id,
  componentItemCode: item.component_item_code,
  componentItemName: item.component_item_name,
  componentSpecification: item.component_specification,
  componentUnit: item.component_unit,
  quantity: item.quantity,
  lossRate: item.loss_rate,
  sortOrder: item.sort_order,
  note: item.note,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapInventoryBom = (item: RawInventoryBom): InventoryBom => ({
  id: item.id,
  companyId: item.company_id,
  bomCode: item.bom_code,
  bomName: item.bom_name,
  version: item.version,
  parentItemId: item.parent_item_id,
  parentItemCode: item.parent_item_code,
  parentItemName: item.parent_item_name,
  parentSpecification: item.parent_specification,
  parentUnit: item.parent_unit,
  effectiveDate: item.effective_date,
  expirationDate: item.expiration_date,
  status: item.status,
  note: item.note,
  createdBy: item.created_by,
  updatedBy: item.updated_by,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
  lines: item.lines.map(mapInventoryBomLine),
});

const mapInventoryStockBalance = (
  item: RawInventoryStockBalance,
): InventoryStockBalance => ({
  companyId: item.company_id,
  throughPeriod: item.through_period,
  warehouseId: item.warehouse_id ?? null,
  inventoryItemId: item.inventory_item_id,
  itemCode: item.item_code,
  itemName: item.item_name,
  warehouse: item.warehouse,
  unit: item.unit,
  quantity: item.quantity,
  amount: item.amount,
  averageUnitCost: item.average_unit_cost,
  safetyStock: item.safety_stock,
});

const mapInventoryOpeningBalance = (
  item: RawInventoryOpeningBalance,
): InventoryOpeningBalance => ({
  id: item.id,
  companyId: item.company_id,
  periodId: item.period_id,
  period: item.period,
  inventoryItemId: item.inventory_item_id,
  warehouseId: item.warehouse_id,
  itemCode: item.item_code,
  itemName: item.item_name,
  warehouseName: item.warehouse_name,
  unit: item.unit,
  inventorySubject: item.inventory_subject,
  quantity: item.quantity,
  amount: item.amount,
  status: item.status,
  movementId: item.movement_id,
  confirmedAt: item.confirmed_at,
  confirmedBy: item.confirmed_by,
  createdBy: item.created_by,
  updatedBy: item.updated_by,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapInventoryOpeningReconciliation = (
  item: RawInventoryOpeningReconciliation,
): InventoryOpeningReconciliation => ({
  companyId: item.company_id,
  periodId: item.period_id,
  period: item.period,
  openingPeriodId: item.opening_period_id,
  openingPeriodLabel: item.opening_period_label,
  canEdit: item.can_edit === true,
  canFinalize: item.can_finalize === true,
  subjects: item.subjects?.map(row => ({ accountCode: row.account_code, accountName: row.account_name, detailAmount: row.detail_amount, ledgerAmount: row.ledger_amount, differenceAmount: row.difference_amount })),
  detailAmount: item.detail_amount,
  ledgerAmount: item.ledger_amount,
  differenceAmount: item.difference_amount,
  isReconciled: item.is_reconciled,
  financialOpeningFinalized: item.financial_opening_finalized,
  inventoryOpeningFinalized: item.inventory_opening_finalized,
  message: item.message,
});

const mapInventoryStocktake = (
  item: RawInventoryStocktake,
): InventoryStocktake => ({
  id: item.id,
  companyId: item.company_id,
  periodId: item.period_id,
  period: item.period,
  stocktakeNo: item.stocktake_no,
  stocktakeDate: item.stocktake_date,
  warehouseId: item.warehouse_id,
  warehouseName: item.warehouse_name,
  status: item.status,
  note: item.note,
  sourceMovementMaxRowid: item.source_movement_max_rowid,
  voucherId: item.voucher_id,
  confirmedAt: item.confirmed_at,
  confirmedBy: item.confirmed_by,
  voidedAt: item.voided_at,
  voidedBy: item.voided_by,
  createdBy: item.created_by,
  updatedBy: item.updated_by,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapInventoryStocktakeLine = (
  item: RawInventoryStocktakeLine,
): InventoryStocktakeLine => ({
  id: item.id,
  stocktakeId: item.stocktake_id,
  companyId: item.company_id,
  inventoryItemId: item.inventory_item_id,
  itemCode: item.item_code,
  itemName: item.item_name,
  unit: item.unit,
  inventorySubject: item.inventory_subject,
  bookQuantity: item.book_quantity,
  bookAmount: item.book_amount,
  bookUnitCost: item.book_unit_cost,
  actualQuantity: item.actual_quantity,
  actualUnitCost: item.actual_unit_cost,
  varianceQuantity: item.variance_quantity,
  varianceAmount: item.variance_amount,
  reason: item.reason,
  movementId: item.movement_id,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapMeasurementUnit = (item: RawMeasurementUnit): MeasurementUnit => ({
  id: item.id,
  definitionLocked: typeof item.definition_locked === 'boolean' ? item.definition_locked : null,
  companyId: item.company_id,
  unitName: item.unit_name,
  unitGroup: item.unit_group,
  baseUnit: item.base_unit,
  conversionRate: item.conversion_rate,
  precisionDigits: item.precision_digits,
  remark: item.remark,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

export const costCarryoverApi = {
  getCostCarryoverRecords: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<CostCarryoverRecord[]>> => {
    try {
      const r = (await invoke("get_cost_carryover_records", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawCostCarryoverRecord[];
      return { success: true, data: r.map(mapCostCarryoverRecord) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateCostCarryoverRecord: async (
    input: CostCarryoverRecord,
  ): Promise<ApiResponse<CostCarryoverRecord>> => {
    try {
      const r = (await invoke("update_cost_carryover_record", {
        input: {
          ...input,
          company_id: input.companyId,
          batch_no: input.batchNo,
          carryover_date: input.carryoverDate,
          valuation_method: input.valuationMethod,
          source_bill_no: input.sourceBillNo,
          inventory_name: input.inventoryName,
          debit_subject: input.debitSubject,
          credit_subject: input.creditSubject,
          cost_amount: input.costAmount,
          difference_amount: input.differenceAmount,
          voucher_no: input.voucherNo,
          source_document: input.sourceDocument,
        },
      })) as RawCostCarryoverRecord;
      return { success: true, data: mapCostCarryoverRecord(r) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const inventoryMasterDataApi = {
  getInventoryCategories: async (filters: {
    companyId: string;
  }): Promise<ApiResponse<InventoryCategory[]>> => {
    try {
      const result = (await invoke("get_inventory_categories", {
        companyId: filters.companyId,
      })) as RawInventoryCategory[];
      return { success: true, data: result.map(mapInventoryCategory) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createInventoryCategory: async (input: {
    companyId: string;
    categoryCode: string;
    categoryName: string;
    inventorySubject: string;
    costSubject: string;
    status?: string;
  }): Promise<ApiResponse<InventoryCategory>> => {
    try {
      const result = (await invoke("create_inventory_category", {
        input: {
          company_id: input.companyId,
          category_code: input.categoryCode,
          category_name: input.categoryName,
          inventory_subject: input.inventorySubject,
          cost_subject: input.costSubject,
          status: input.status,
        },
      })) as RawInventoryCategory;
      return { success: true, data: mapInventoryCategory(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateInventoryCategory: async (input: {
    id: string;
    companyId: string;
    categoryCode: string;
    categoryName: string;
    inventorySubject: string;
    costSubject: string;
    status: string;
  }): Promise<ApiResponse<InventoryCategory>> => {
    try {
      const result = (await invoke("update_inventory_category", {
        input: {
          id: input.id,
          company_id: input.companyId,
          category_code: input.categoryCode,
          category_name: input.categoryName,
          inventory_subject: input.inventorySubject,
          cost_subject: input.costSubject,
          status: input.status,
        },
      })) as RawInventoryCategory;
      return { success: true, data: mapInventoryCategory(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  getInventoryWarehouses: async (filters: {
    companyId: string;
  }): Promise<ApiResponse<InventoryWarehouse[]>> => {
    try {
      const result = (await invoke("get_inventory_warehouses", {
        companyId: filters.companyId,
      })) as RawInventoryWarehouse[];
      return { success: true, data: result.map(mapInventoryWarehouse) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createInventoryWarehouse: async (input: {
    companyId: string;
    warehouseCode: string;
    warehouseName: string;
    location?: string;
    manager?: string;
    status?: string;
  }): Promise<ApiResponse<InventoryWarehouse>> => {
    try {
      const result = (await invoke("create_inventory_warehouse", {
        input: {
          company_id: input.companyId,
          warehouse_code: input.warehouseCode,
          warehouse_name: input.warehouseName,
          location: input.location,
          manager: input.manager,
          status: input.status,
        },
      })) as RawInventoryWarehouse;
      return { success: true, data: mapInventoryWarehouse(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateInventoryWarehouse: async (input: {
    id: string;
    companyId: string;
    warehouseCode: string;
    warehouseName: string;
    location?: string;
    manager?: string;
    status: string;
  }): Promise<ApiResponse<InventoryWarehouse>> => {
    try {
      const result = (await invoke("update_inventory_warehouse", {
        input: {
          id: input.id,
          company_id: input.companyId,
          warehouse_code: input.warehouseCode,
          warehouse_name: input.warehouseName,
          location: input.location,
          manager: input.manager,
          status: input.status,
        },
      })) as RawInventoryWarehouse;
      return { success: true, data: mapInventoryWarehouse(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  getInventoryBoms: async (filters: {
    companyId: string;
  }): Promise<ApiResponse<InventoryBom[]>> => {
    try {
      const result = (await invoke("get_inventory_boms", {
        companyId: filters.companyId,
      })) as RawInventoryBom[];
      return { success: true, data: result.map(mapInventoryBom) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createInventoryBom: async (input: {
    companyId: string;
    bomCode: string;
    bomName: string;
    version: string;
    parentItemId: string;
    effectiveDate: string;
    expirationDate?: string;
    status?: string;
    note?: string;
    lines: Array<{
      componentItemId: string;
      quantity: number;
      lossRate: number;
      sortOrder: number;
      note?: string;
    }>;
  }): Promise<ApiResponse<InventoryBom>> => {
    try {
      const result = (await invoke("create_inventory_bom", {
        input: {
          company_id: input.companyId,
          bom_code: input.bomCode,
          bom_name: input.bomName,
          version: input.version,
          parent_item_id: input.parentItemId,
          effective_date: input.effectiveDate,
          expiration_date: input.expirationDate,
          status: input.status,
          note: input.note,
          lines: input.lines.map((line) => ({
            component_item_id: line.componentItemId,
            quantity: line.quantity,
            loss_rate: line.lossRate,
            sort_order: line.sortOrder,
            note: line.note,
          })),
        },
      })) as RawInventoryBom;
      return { success: true, data: mapInventoryBom(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateInventoryBom: async (input: {
    id: string;
    companyId: string;
    bomCode: string;
    bomName: string;
    version: string;
    parentItemId: string;
    effectiveDate: string;
    expirationDate?: string;
    status: string;
    note?: string;
    lines: Array<{
      componentItemId: string;
      quantity: number;
      lossRate: number;
      sortOrder: number;
      note?: string;
    }>;
  }): Promise<ApiResponse<InventoryBom>> => {
    try {
      const result = (await invoke("update_inventory_bom", {
        input: {
          id: input.id,
          company_id: input.companyId,
          bom_code: input.bomCode,
          bom_name: input.bomName,
          version: input.version,
          parent_item_id: input.parentItemId,
          effective_date: input.effectiveDate,
          expiration_date: input.expirationDate,
          status: input.status,
          note: input.note,
          lines: input.lines.map((line) => ({
            component_item_id: line.componentItemId,
            quantity: line.quantity,
            loss_rate: line.lossRate,
            sort_order: line.sortOrder,
            note: line.note,
          })),
        },
      })) as RawInventoryBom;
      return { success: true, data: mapInventoryBom(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const inventoryOpeningApi = {
  getInventoryOpeningBalances: async (filters: {
    companyId: string;
    periodId: string;
  }): Promise<ApiResponse<InventoryOpeningBalance[]>> => {
    try {
      const result = (await invoke("get_inventory_opening_balances", {
        companyId: filters.companyId,
        periodId: filters.periodId,
      })) as RawInventoryOpeningBalance[];
      return { success: true, data: result.map(mapInventoryOpeningBalance) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  getInventoryOpeningReconciliation: async (filters: {
    companyId: string;
    periodId: string;
  }): Promise<ApiResponse<InventoryOpeningReconciliation>> => {
    try {
      const result = (await invoke("get_inventory_opening_reconciliation", {
        companyId: filters.companyId,
        periodId: filters.periodId,
      })) as RawInventoryOpeningReconciliation;
      return { success: true, data: mapInventoryOpeningReconciliation(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  saveInventoryOpeningBalance: async (input: {
    companyId: string;
    periodId: string;
    inventoryItemId: string;
    warehouseId: string;
    quantity: number;
    amount: number;
  }): Promise<ApiResponse<InventoryOpeningBalance>> => {
    try {
      const result = (await invoke("save_inventory_opening_balance", {
        input: {
          company_id: input.companyId,
          period_id: input.periodId,
          inventory_item_id: input.inventoryItemId,
          warehouse_id: input.warehouseId,
          quantity: input.quantity,
          amount: input.amount,
        },
      })) as RawInventoryOpeningBalance;
      return { success: true, data: mapInventoryOpeningBalance(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  deleteInventoryOpeningBalance: async (input: {
    id: string;
    companyId: string;
  }): Promise<ApiResponse<void>> => {
    try {
      await invoke("delete_inventory_opening_balance", {
        id: input.id,
        companyId: input.companyId,
      });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  finalizeInventoryOpeningBalances: async (input: {
    companyId: string;
    periodId: string;
  }): Promise<ApiResponse<void>> => {
    try {
      await invoke("finalize_inventory_opening_balances", {
        companyId: input.companyId,
        periodId: input.periodId,
      });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const inventoryStocktakeApi = {
  getInventoryStocktakes: async (filters: {
    companyId: string;
    periodId: string;
  }): Promise<ApiResponse<InventoryStocktake[]>> => {
    try {
      const result = (await invoke("get_inventory_stocktakes", {
        companyId: filters.companyId,
        periodId: filters.periodId,
      })) as RawInventoryStocktake[];
      return { success: true, data: result.map(mapInventoryStocktake) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  getInventoryStocktakeLines: async (filters: {
    stocktakeId: string;
    companyId: string;
  }): Promise<ApiResponse<InventoryStocktakeLine[]>> => {
    try {
      const result = (await invoke("get_inventory_stocktake_lines", {
        stocktakeId: filters.stocktakeId,
        companyId: filters.companyId,
      })) as RawInventoryStocktakeLine[];
      return { success: true, data: result.map(mapInventoryStocktakeLine) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createInventoryStocktake: async (input: {
    companyId: string;
    periodId: string;
    stocktakeDate: string;
    warehouseId: string;
    note?: string;
  }): Promise<ApiResponse<InventoryStocktake>> => {
    try {
      const result = (await invoke("create_inventory_stocktake", {
        input: {
          company_id: input.companyId,
          period_id: input.periodId,
          stocktake_date: input.stocktakeDate,
          warehouse_id: input.warehouseId,
          note: input.note || null,
        },
      })) as RawInventoryStocktake;
      return { success: true, data: mapInventoryStocktake(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  addInventoryStocktakeLine: async (input: {
    companyId: string;
    stocktakeId: string;
    inventoryItemId: string;
  }): Promise<ApiResponse<InventoryStocktakeLine>> => {
    try {
      const result = (await invoke("add_inventory_stocktake_line", {
        input: {
          company_id: input.companyId,
          stocktake_id: input.stocktakeId,
          inventory_item_id: input.inventoryItemId,
        },
      })) as RawInventoryStocktakeLine;
      return { success: true, data: mapInventoryStocktakeLine(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  saveInventoryStocktakeCount: async (input: {
    companyId: string;
    lineId: string;
    actualQuantity: number;
    actualUnitCost?: number;
    reason?: string;
  }): Promise<ApiResponse<InventoryStocktakeLine>> => {
    try {
      const result = (await invoke("save_inventory_stocktake_count", {
        input: {
          company_id: input.companyId,
          line_id: input.lineId,
          actual_quantity: input.actualQuantity,
          actual_unit_cost: input.actualUnitCost ?? null,
          reason: input.reason || null,
        },
      })) as RawInventoryStocktakeLine;
      return { success: true, data: mapInventoryStocktakeLine(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  confirmInventoryStocktake: async (input: {
    id: string;
    companyId: string;
    adjustmentAccountCode?: string;
  }): Promise<ApiResponse<InventoryStocktake>> => {
    try {
      const result = (await invoke("confirm_inventory_stocktake", {
        id: input.id,
        companyId: input.companyId,
        adjustmentAccountCode: input.adjustmentAccountCode,
      })) as RawInventoryStocktake;
      return { success: true, data: mapInventoryStocktake(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  voidInventoryStocktake: async (input: {
    id: string;
    companyId: string;
  }): Promise<ApiResponse<InventoryStocktake>> => {
    try {
      const result = (await invoke("void_inventory_stocktake", {
        id: input.id,
        companyId: input.companyId,
      })) as RawInventoryStocktake;
      return { success: true, data: mapInventoryStocktake(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const inventoryMovementApi = {
  getInventoryMovements: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<InventoryMovement[]>> => {
    try {
      const result = (await invoke("get_inventory_movements", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawInventoryMovement[];
      return { success: true, data: result.map(mapInventoryMovement) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  getInventoryStockBalances: async (filters: {
    companyId: string;
    throughPeriod: string;
  }): Promise<ApiResponse<InventoryStockBalance[]>> => {
    try {
      const result = (await invoke("get_inventory_stock_balances", {
        companyId: filters.companyId,
        throughPeriod: filters.throughPeriod,
      })) as RawInventoryStockBalance[];
      return { success: true, data: result.map(mapInventoryStockBalance) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createInventoryMovement: async (input: {
    companyId: string;
    period: string;
    movementDate: string;
    billNo: string;
    movementType: string;
    inventoryItemId: string;
    warehouseId: string;
    counterparty?: string;
    quantity: number;
    amount: number;
    sourceDocument?: string;
  }): Promise<ApiResponse<InventoryMovement>> => {
    try {
      const result = (await invoke("create_inventory_movement", {
        input: {
          company_id: input.companyId,
          period: input.period,
          movement_date: input.movementDate,
          bill_no: input.billNo,
          movement_type: input.movementType,
          inventory_item_id: input.inventoryItemId,
          warehouse_id: input.warehouseId,
          counterparty: input.counterparty,
          quantity: input.quantity,
          amount: input.amount,
          source_document: input.sourceDocument,
        },
      })) as RawInventoryMovement;
      return { success: true, data: mapInventoryMovement(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateInventoryMovement: async (input: {
    id: string;
    companyId: string;
    movementDate: string;
    billNo: string;
    movementType: string;
    inventoryItemId: string;
    warehouseId: string;
    counterparty?: string;
    quantity: number;
    amount: number;
    sourceDocument?: string;
  }): Promise<ApiResponse<InventoryMovement>> => {
    try {
      const result = (await invoke("update_inventory_movement", {
        input: {
          id: input.id,
          company_id: input.companyId,
          movement_date: input.movementDate,
          bill_no: input.billNo,
          movement_type: input.movementType,
          inventory_item_id: input.inventoryItemId,
          warehouse_id: input.warehouseId,
          counterparty: input.counterparty,
          quantity: input.quantity,
          amount: input.amount,
          source_document: input.sourceDocument,
        },
      })) as RawInventoryMovement;
      return { success: true, data: mapInventoryMovement(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  confirmInventoryMovement: async (input: {
    id: string;
    companyId: string;
  }): Promise<ApiResponse<InventoryMovement>> => {
    try {
      const result = (await invoke("confirm_inventory_movement", {
        id: input.id,
        companyId: input.companyId,
      })) as RawInventoryMovement;
      return { success: true, data: mapInventoryMovement(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createCostCarryoverFromInventoryMovement: async (input: {
    id: string;
    companyId: string;
  }): Promise<ApiResponse<CostCarryoverRecord>> => {
    try {
      const result = (await invoke(
        "create_cost_carryover_from_inventory_movement",
        { id: input.id, companyId: input.companyId },
      )) as RawCostCarryoverRecord;
      return { success: true, data: mapCostCarryoverRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const inventoryItemApi = {
  getInventoryItems: async (filters: {
    companyId: string;
  }): Promise<ApiResponse<InventoryItem[]>> => {
    try {
      const result = (await invoke("get_inventory_items", {
        companyId: filters.companyId,
      })) as RawInventoryItem[];
      return { success: true, data: result.map(mapInventoryItem) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createInventoryItem: async (input: {
    companyId: string;
    itemCode: string;
    itemName: string;
    specification?: string;
    unitId: string;
    taxRate?: number;
    defaultSubject?: string;
    categoryId?: string;
    valuationMethod?: string;
    inventorySubject?: string;
    costSubject?: string;
    safetyStock?: number;
  }): Promise<ApiResponse<InventoryItem>> => {
    try {
      const result = (await invoke("create_inventory_item", {
        input: {
          company_id: input.companyId,
          item_code: input.itemCode,
          item_name: input.itemName,
          specification: input.specification,
          unit_id: input.unitId,
          tax_rate: input.taxRate,
          default_subject: input.defaultSubject,
          category_id: input.categoryId,
          valuation_method: input.valuationMethod,
          inventory_subject: input.inventorySubject,
          cost_subject: input.costSubject,
          safety_stock: input.safetyStock,
        },
      })) as RawInventoryItem;
      return { success: true, data: mapInventoryItem(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateInventoryItem: async (input: {
    id: string;
    companyId: string;
    itemCode: string;
    itemName: string;
    specification?: string;
    unitId: string;
    taxRate?: number;
    defaultSubject?: string;
    categoryId?: string;
    valuationMethod?: string;
    inventorySubject?: string;
    costSubject?: string;
    safetyStock?: number;
  }): Promise<ApiResponse<InventoryItem>> => {
    try {
      const result = (await invoke("update_inventory_item", {
        input: {
          id: input.id,
          company_id: input.companyId,
          item_code: input.itemCode,
          item_name: input.itemName,
          specification: input.specification,
          unit_id: input.unitId,
          tax_rate: input.taxRate,
          default_subject: input.defaultSubject,
          category_id: input.categoryId,
          valuation_method: input.valuationMethod,
          inventory_subject: input.inventorySubject,
          cost_subject: input.costSubject,
          safety_stock: input.safetyStock,
        },
      })) as RawInventoryItem;
      return { success: true, data: mapInventoryItem(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const measurementUnitApi = {
  getMeasurementUnits: async (filters: {
    companyId: string;
  }): Promise<ApiResponse<MeasurementUnit[]>> => {
    try {
      const result = (await invoke("get_measurement_units", {
        companyId: filters.companyId,
      })) as RawMeasurementUnit[];
      return { success: true, data: result.map(mapMeasurementUnit) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createMeasurementUnit: async (input: {
    companyId: string;
    unitName: string;
    unitGroup?: string;
    baseUnit?: string;
    conversionRate: number;
    precisionDigits: number;
    remark?: string;
  }): Promise<ApiResponse<MeasurementUnit>> => {
    try {
      const result = (await invoke("create_measurement_unit", {
        input: {
          company_id: input.companyId,
          unit_name: input.unitName,
          unit_group: input.unitGroup,
          base_unit: input.baseUnit,
          conversion_rate: input.conversionRate,
          precision_digits: input.precisionDigits,
          remark: input.remark,
        },
      })) as RawMeasurementUnit;
      return { success: true, data: mapMeasurementUnit(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateMeasurementUnit: async (input: {
    id: string;
    companyId: string;
    unitName: string;
    unitGroup?: string;
    baseUnit?: string;
    conversionRate: number;
    precisionDigits: number;
    remark?: string;
  }): Promise<ApiResponse<MeasurementUnit>> => {
    try {
      const result = (await invoke("update_measurement_unit", {
        input: {
          id: input.id,
          company_id: input.companyId,
          unit_name: input.unitName,
          unit_group: input.unitGroup,
          base_unit: input.baseUnit,
          conversion_rate: input.conversionRate,
          precision_digits: input.precisionDigits,
          remark: input.remark,
        },
      })) as RawMeasurementUnit;
      return { success: true, data: mapMeasurementUnit(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
