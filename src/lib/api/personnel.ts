import { invoke } from "../tauri";
import type { ApiResponse } from './shared';

export interface Employee {
  id: string;
  companyId: string;
  employeeCode: string;
  name: string;
  idNo: string | null;
  department: string | null;
  position: string | null;
  mobile: string | null;
  entryDate: string | null;
  employmentStatus: string;
  createdAt: string;
  updatedAt: string;
}

export interface PayrollRecord {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  period: string;
  baseSalary: number;
  bonus: number;
  taxAmount: number;
  socialPersonal: number;
  netSalary: number;
  voucherId: string | null;
  voucherNumber: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface SocialSecurityRecord {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  period: string;
  city: string | null;
  contributionBase: number;
  companyAmount: number;
  personalAmount: number;
  fundAmount: number;
  voucherId: string | null;
  voucherNumber: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface SpecialDeductionRecord {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  deductionType: string;
  startMonth: string;
  endMonth: string | null;
  monthlyAmount: number;
  source: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

type RawEmployee = {
  id: string;
  company_id: string;
  employee_code: string;
  name: string;
  id_no: string | null;
  department: string | null;
  position: string | null;
  mobile: string | null;
  entry_date: string | null;
  employment_status: string;
  created_at: string;
  updated_at: string;
};

type RawPayrollRecord = {
  id: string;
  company_id: string;
  employee_id: string;
  employee_name: string;
  period: string;
  base_salary: number;
  bonus: number;
  tax_amount: number;
  social_personal: number;
  net_salary: number;
  voucher_id: string | null;
  voucher_number: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawSocialSecurityRecord = {
  id: string;
  company_id: string;
  employee_id: string;
  employee_name: string;
  period: string;
  city: string | null;
  contribution_base: number;
  company_amount: number;
  personal_amount: number;
  fund_amount: number;
  voucher_id: string | null;
  voucher_number: string | null;
  status: string;
  created_at: string;
  updated_at: string;
};

type RawSpecialDeductionRecord = {
  id: string;
  company_id: string;
  employee_id: string;
  employee_name: string;
  deduction_type: string;
  start_month: string;
  end_month: string | null;
  monthly_amount: number;
  source: string;
  status: string;
  created_at: string;
  updated_at: string;
};

const mapEmployee = (item: RawEmployee): Employee => ({
  id: item.id,
  companyId: item.company_id,
  employeeCode: item.employee_code,
  name: item.name,
  idNo: item.id_no,
  department: item.department,
  position: item.position,
  mobile: item.mobile,
  entryDate: item.entry_date,
  employmentStatus: item.employment_status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapPayrollRecord = (item: RawPayrollRecord): PayrollRecord => ({
  id: item.id,
  companyId: item.company_id,
  employeeId: item.employee_id,
  employeeName: item.employee_name,
  period: item.period,
  baseSalary: item.base_salary,
  bonus: item.bonus,
  taxAmount: item.tax_amount,
  socialPersonal: item.social_personal,
  netSalary: item.net_salary,
  voucherId: item.voucher_id,
  voucherNumber: item.voucher_number,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapSocialSecurityRecord = (
  item: RawSocialSecurityRecord,
): SocialSecurityRecord => ({
  id: item.id,
  companyId: item.company_id,
  employeeId: item.employee_id,
  employeeName: item.employee_name,
  period: item.period,
  city: item.city,
  contributionBase: item.contribution_base,
  companyAmount: item.company_amount,
  personalAmount: item.personal_amount,
  fundAmount: item.fund_amount,
  voucherId: item.voucher_id,
  voucherNumber: item.voucher_number,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

const mapSpecialDeductionRecord = (
  item: RawSpecialDeductionRecord,
): SpecialDeductionRecord => ({
  id: item.id,
  companyId: item.company_id,
  employeeId: item.employee_id,
  employeeName: item.employee_name,
  deductionType: item.deduction_type,
  startMonth: item.start_month,
  endMonth: item.end_month,
  monthlyAmount: item.monthly_amount,
  source: item.source,
  status: item.status,
  createdAt: item.created_at,
  updatedAt: item.updated_at,
});

export const employeeApi = {
  getEmployees: async (companyId: string): Promise<ApiResponse<Employee[]>> => {
    try {
      const result = (await invoke("get_employees", {
        companyId,
      })) as RawEmployee[];
      return { success: true, data: result.map(mapEmployee) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  createEmployee: async (input: {
    companyId: string;
    employeeCode: string;
    name: string;
    idNo?: string;
    department?: string;
    position?: string;
    mobile?: string;
    entryDate?: string;
    employmentStatus?: string;
  }): Promise<ApiResponse<Employee>> => {
    try {
      const result = (await invoke("create_employee", {
        input: {
          company_id: input.companyId,
          employee_code: input.employeeCode,
          name: input.name,
          id_no: input.idNo || undefined,
          department: input.department || undefined,
          position: input.position || undefined,
          mobile: input.mobile || undefined,
          entry_date: input.entryDate || undefined,
          employment_status: input.employmentStatus || undefined,
        },
      })) as RawEmployee;
      return { success: true, data: mapEmployee(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  updateEmployee: async (input: {
    id: string;
    companyId: string;
    employeeCode: string;
    name: string;
    idNo?: string;
    department?: string;
    position?: string;
    mobile?: string;
    entryDate?: string;
    employmentStatus?: string;
  }): Promise<ApiResponse<Employee>> => {
    try {
      const result = (await invoke("update_employee", {
        input: {
          id: input.id,
          company_id: input.companyId,
          employee_code: input.employeeCode,
          name: input.name,
          id_no: input.idNo || undefined,
          department: input.department || undefined,
          position: input.position || undefined,
          mobile: input.mobile || undefined,
          entry_date: input.entryDate || undefined,
          employment_status: input.employmentStatus || undefined,
        },
      })) as RawEmployee;
      return { success: true, data: mapEmployee(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const payrollApi = {
  getPayrollRecords: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<PayrollRecord[]>> => {
    try {
      const result = (await invoke("get_payroll_records", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawPayrollRecord[];
      return { success: true, data: result.map(mapPayrollRecord) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  createPayrollRecord: async (input: {
    companyId: string;
    employeeId: string;
    period: string;
    baseSalary: number;
    bonus?: number;
    taxAmount?: number;
    socialPersonal?: number;
  }): Promise<ApiResponse<PayrollRecord>> => {
    try {
      const result = (await invoke("create_payroll_record", {
        input: {
          company_id: input.companyId,
          employee_id: input.employeeId,
          period: input.period,
          base_salary: input.baseSalary,
          bonus: input.bonus,
          tax_amount: input.taxAmount,
          social_personal: input.socialPersonal,
        },
      })) as RawPayrollRecord;
      return { success: true, data: mapPayrollRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  updatePayrollRecord: async (input: {
    id: string;
    companyId: string;
    employeeId: string;
    period: string;
    baseSalary: number;
    bonus?: number;
    taxAmount?: number;
    socialPersonal?: number;
  }): Promise<ApiResponse<PayrollRecord>> => {
    try {
      const result = (await invoke("update_payroll_record", {
        input: {
          id: input.id,
          company_id: input.companyId,
          employee_id: input.employeeId,
          period: input.period,
          base_salary: input.baseSalary,
          bonus: input.bonus,
          tax_amount: input.taxAmount,
          social_personal: input.socialPersonal,
        },
      })) as RawPayrollRecord;
      return { success: true, data: mapPayrollRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const socialSecurityApi = {
  getSocialSecurityRecords: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<SocialSecurityRecord[]>> => {
    try {
      const result = (await invoke("get_social_security_records", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawSocialSecurityRecord[];
      return { success: true, data: result.map(mapSocialSecurityRecord) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createSocialSecurityRecord: async (input: {
    companyId: string;
    employeeId: string;
    period: string;
    city?: string;
    contributionBase: number;
    companyAmount: number;
    personalAmount: number;
    fundAmount: number;
  }): Promise<ApiResponse<SocialSecurityRecord>> => {
    try {
      const result = (await invoke("create_social_security_record", {
        input: {
          company_id: input.companyId,
          employee_id: input.employeeId,
          period: input.period,
          city: input.city,
          contribution_base: input.contributionBase,
          company_amount: input.companyAmount,
          personal_amount: input.personalAmount,
          fund_amount: input.fundAmount,
        },
      })) as RawSocialSecurityRecord;
      return { success: true, data: mapSocialSecurityRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateSocialSecurityRecord: async (input: {
    id: string;
    companyId: string;
    city?: string;
    contributionBase: number;
    companyAmount: number;
    personalAmount: number;
    fundAmount: number;
  }): Promise<ApiResponse<SocialSecurityRecord>> => {
    try {
      const result = (await invoke("update_social_security_record", {
        input: {
          id: input.id,
          company_id: input.companyId,
          city: input.city,
          contribution_base: input.contributionBase,
          company_amount: input.companyAmount,
          personal_amount: input.personalAmount,
          fund_amount: input.fundAmount,
        },
      })) as RawSocialSecurityRecord;
      return { success: true, data: mapSocialSecurityRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const specialDeductionApi = {
  getSpecialDeductionRecords: async (filters: {
    companyId: string;
    period: string;
  }): Promise<ApiResponse<SpecialDeductionRecord[]>> => {
    try {
      const result = (await invoke("get_special_deduction_records", {
        companyId: filters.companyId,
        period: filters.period,
      })) as RawSpecialDeductionRecord[];
      return { success: true, data: result.map(mapSpecialDeductionRecord) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  createSpecialDeductionRecord: async (input: {
    companyId: string;
    employeeId: string;
    deductionType: string;
    startMonth: string;
    endMonth?: string;
    monthlyAmount: number;
    source?: string;
  }): Promise<ApiResponse<SpecialDeductionRecord>> => {
    try {
      const result = (await invoke("create_special_deduction_record", {
        input: {
          company_id: input.companyId,
          employee_id: input.employeeId,
          deduction_type: input.deductionType,
          start_month: input.startMonth,
          end_month: input.endMonth,
          monthly_amount: input.monthlyAmount,
          source: input.source,
        },
      })) as RawSpecialDeductionRecord;
      return { success: true, data: mapSpecialDeductionRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
  updateSpecialDeductionRecord: async (input: {
    id: string;
    companyId: string;
    deductionType: string;
    startMonth: string;
    endMonth?: string;
    monthlyAmount: number;
    source?: string;
  }): Promise<ApiResponse<SpecialDeductionRecord>> => {
    try {
      const result = (await invoke("update_special_deduction_record", {
        input: {
          id: input.id,
          company_id: input.companyId,
          deduction_type: input.deductionType,
          start_month: input.startMonth,
          end_month: input.endMonth,
          monthly_amount: input.monthlyAmount,
          source: input.source,
        },
      })) as RawSpecialDeductionRecord;
      return { success: true, data: mapSpecialDeductionRecord(result) };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
