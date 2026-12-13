import { invoke } from "../tauri";
import type { ApiResponse } from './shared';

export interface Company {
  id: string;
  name: string;
  accountingSystem: string;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyMemoRecord {
  id: string;
  companyId: string;
  content: string;
  reminderDate: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyTodo {
  id: string;
  companyId: string;
  companyName: string | null;
  period: string | null;
  title: string;
  sourceModule: string;
  priority: "normal" | "high" | "blocking";
  owner: string | null;
  dueDate: string | null;
  relatedEntry: string | null;
  evidence: string | null;
  note: string | null;
  status: "open" | "review" | "blocked" | "completed";
  completedAt: string | null;
  completedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export const companyApi = {
  getAll: async (): Promise<ApiResponse<Company[]>> => {
    try {
      const result = (await invoke("get_companies")) as Company[];
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  get: async (id: string): Promise<ApiResponse<Company | null>> => {
    try {
      const result = (await invoke("get_company", { id })) as Company | null;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  create: async (company: {
    name: string;
    accountingSystem?: string;
  }): Promise<ApiResponse<Company>> => {
    try {
      const input = {
        name: company.name,
        accounting_system: company.accountingSystem,
      };
      const result = (await invoke("create_company", { input })) as Company;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  update: async (
    id: string,
    company: { name: string; accountingSystem?: string },
  ): Promise<ApiResponse<Company>> => {
    try {
      const input = {
        name: company.name,
        accounting_system: company.accountingSystem,
      };
      const result = (await invoke("update_company", { id, input })) as Company;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  delete: async (id: string): Promise<ApiResponse<void>> => {
    try {
      await invoke("delete_company", { id });
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const companyMemoApi = {
  getAll: async (): Promise<ApiResponse<CompanyMemoRecord[]>> => {
    try {
      const result = (await invoke("get_company_memos")) as CompanyMemoRecord[];
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  upsert: async (input: {
    companyId: string;
    content: string;
    reminderDate?: string;
  }): Promise<ApiResponse<CompanyMemoRecord>> => {
    try {
      const result = (await invoke("upsert_company_memo", {
        input: {
          company_id: input.companyId,
          content: input.content,
          reminder_date: input.reminderDate || null,
        },
      })) as CompanyMemoRecord;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};

export const companyTodoApi = {
  getAll: async (filters: {
    companyId: string;
    period?: string;
    status?: string;
  }): Promise<ApiResponse<CompanyTodo[]>> => {
    try {
      const result = (await invoke(
        "get_company_todos",
        filters,
      )) as CompanyTodo[];
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  create: async (input: {
    companyId: string;
    period?: string;
    title: string;
    sourceModule: string;
    priority?: CompanyTodo["priority"];
    owner?: string;
    dueDate?: string;
    relatedEntry?: string;
    evidence?: string;
    note?: string;
  }): Promise<ApiResponse<CompanyTodo>> => {
    try {
      const result = (await invoke("create_company_todo", {
        input: {
          company_id: input.companyId,
          period: input.period || null,
          title: input.title,
          source_module: input.sourceModule,
          priority: input.priority || "normal",
          owner: input.owner || null,
          due_date: input.dueDate || null,
          related_entry: input.relatedEntry || null,
          evidence: input.evidence || null,
          note: input.note || null,
        },
      })) as CompanyTodo;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  complete: async (input: {
    id: string;
    companyId: string;
    note?: string;
  }): Promise<ApiResponse<CompanyTodo>> => {
    try {
      const result = (await invoke("complete_company_todo", {
        input: {
          id: input.id,
          company_id: input.companyId,
          note: input.note || null,
        },
      })) as CompanyTodo;
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
