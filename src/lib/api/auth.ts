import { invoke } from "../tauri";
import type { ApiResponse } from './shared';

export interface User {
  id: string;
  username: string;
  realName: string;
  role: string;
}

export const authApi = {
  login: async (
    username: string,
    password: string,
  ): Promise<ApiResponse<{ token: string; user: User }>> => {
    try {
      const result = (await invoke("login", {
        request: { username, password },
      })) as { success: boolean; token?: string; user?: User; error?: string };
      if (result.success && result.user) {
        return {
          success: true,
          data: { token: result.token!, user: result.user },
        };
      }
      return { success: false, error: result.error };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  logout: async (): Promise<ApiResponse<void>> => {
    try {
      await invoke("logout");
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },

  checkAuth: async (): Promise<
    ApiResponse<{ isAuthenticated: boolean; user?: User }>
  > => {
    try {
      const result = (await invoke("check", { token: null })) as {
        is_authenticated: boolean;
        user?: User;
      };
      return {
        success: true,
        data: { isAuthenticated: result.is_authenticated, user: result.user },
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  },
};
