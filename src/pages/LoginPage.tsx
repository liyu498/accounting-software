import { Eye, EyeOff, Lock, ShieldCheck, User } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { invoke, isTauri } from "../lib/tauri";
import { useAuthStore } from "../stores/authStore";

type AuthSetupStatus = {
  initialized: boolean;
};

const inputClassName =
  "rounded-md border-slate-300 pl-9 pr-9 text-sm dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100 dark:placeholder:text-slate-500";

export function LoginPage() {
  const [username, setUsername] = useState("");
  const [realName, setRealName] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [checkingSetup, setCheckingSetup] = useState(isTauri);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const navigate = useNavigate();
  const { login, isAuthenticated } = useAuthStore();

  useEffect(() => {
    if (!isTauri) {
      setCheckingSetup(false);
      return;
    }

    let active = true;
    void invoke<AuthSetupStatus>("get_auth_setup_status").then(
      (status) => {
        if (!active) return;
        setSetupRequired(!status.initialized);
        setCheckingSetup(false);
      },
      (reason) => {
        if (!active) return;
        setError(`无法读取管理员初始化状态：${String(reason)}`);
        setCheckingSetup(false);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (isAuthenticated) navigate("/", { replace: true });
  }, [isAuthenticated, navigate]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");

    if (!username.trim() || !password) {
      setError("请输入用户名和密码");
      return;
    }
    if (setupRequired && !realName.trim()) {
      setError("请输入管理员姓名");
      return;
    }
    if (setupRequired && Array.from(username.trim()).length < 2) {
      setError("管理员用户名至少需要 2 个字符");
      return;
    }
    if (setupRequired && Array.from(password).length < 6) {
      setError("密码至少需要 6 位");
      return;
    }
    if (setupRequired && password !== passwordConfirm) {
      setError("两次输入的密码不一致");
      return;
    }

    setIsLoading(true);
    try {
      if (setupRequired) {
        await invoke("initialize_admin", {
          input: {
            username: username.trim(),
            password,
            real_name: realName.trim(),
          },
        });
        setSetupRequired(false);
      }

      const success = await login(username.trim(), password);
      if (success) {
        navigate("/", { replace: true });
      } else {
        setError(useAuthStore.getState().error || "用户名或密码错误");
      }
    } catch (reason) {
      setError(`${setupRequired ? "初始化" : "登录"}失败：${String(reason)}`);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f4f7fa] p-4 text-slate-900 dark:bg-[#0b0f14] dark:text-slate-100">
      <section className="w-full max-w-sm overflow-hidden rounded-lg border border-slate-200 bg-white shadow-card dark:border-[#26303d] dark:bg-[#141b23]">
        <header className="border-b border-slate-200 bg-slate-50/70 px-6 py-5 dark:border-[#26303d] dark:bg-[#19212b]">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-md bg-[#145369] text-sm font-semibold text-white dark:bg-[#1e738e]">
              账
            </div>
            <div>
              <h1 className="text-sm font-semibold text-slate-900 dark:text-slate-100">AI 代理记账</h1>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                {setupRequired ? "首次启动管理员初始化" : "多账套财税桌面工作台"}
              </p>
            </div>
          </div>
        </header>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {setupRequired && (
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                管理员姓名
              </span>
              <div className="relative">
                <ShieldCheck className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <Input
                  value={realName}
                  onChange={(event) => setRealName(event.target.value)}
                  className={inputClassName}
                  autoComplete="name"
                  disabled={checkingSetup || isLoading}
                />
              </div>
            </label>
          )}

          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
              用户名
            </span>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                className={inputClassName}
                autoComplete="username"
                disabled={checkingSetup || isLoading}
              />
            </div>
          </label>

          <div className="block">
            <label htmlFor="login-password" className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
              密码
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                id="login-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className={inputClassName}
                autoComplete={setupRequired ? "new-password" : "current-password"}
                disabled={checkingSetup || isLoading}
              />
              <button
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
                disabled={checkingSetup || isLoading}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
                title={showPassword ? "隐藏密码" : "显示密码"}
                className="absolute right-1 top-0.5 flex h-7 w-7 items-center justify-center rounded text-slate-500 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-400 dark:hover:text-white"
              >
                {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          {setupRequired && (
            <div className="block">
              <label htmlFor="login-password-confirm" className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                确认密码
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <Input
                  id="login-password-confirm"
                  type={showPasswordConfirm ? "text" : "password"}
                  value={passwordConfirm}
                  onChange={(event) => setPasswordConfirm(event.target.value)}
                  className={inputClassName}
                  autoComplete="new-password"
                  disabled={checkingSetup || isLoading}
                />
                <button
                  type="button"
                  onClick={() => setShowPasswordConfirm((visible) => !visible)}
                  disabled={checkingSetup || isLoading}
                  aria-label={showPasswordConfirm ? "隐藏确认密码" : "显示确认密码"}
                  aria-pressed={showPasswordConfirm}
                  title={showPasswordConfirm ? "隐藏确认密码" : "显示确认密码"}
                  className="absolute right-1 top-0.5 flex h-7 w-7 items-center justify-center rounded text-slate-500 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50 dark:text-slate-400 dark:hover:text-white"
                >
                  {showPasswordConfirm ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <p className="mt-1.5 text-[11px] leading-5 text-slate-500 dark:text-slate-400">
                至少 6 位，支持大小写字母、数字与符号。
              </p>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300"
            >
              {error}
            </p>
          )}

          <Button
            type="submit"
            size="md"
            loading={isLoading}
            disabled={checkingSetup}
            className="w-full"
          >
            {checkingSetup ? "正在检查" : setupRequired ? "创建管理员并进入系统" : "登录"}
          </Button>
        </form>
      </section>
    </main>
  );
}
