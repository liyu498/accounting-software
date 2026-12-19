import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import {
  BadgeCheck,
  Calculator,
  CalendarDays,
  CircleAlert,
  ClipboardList,
  FileCheck2,
  Landmark,
  Loader2,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  Send,
  Settings2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ForeignOpeningWorkspace } from "./ForeignOpeningWorkspace";
import { OperationalExportActions } from "../../components/operations/OperationalExportActions";
import { AccountingReportExportActions } from "../../components/operations/AccountingReportExportActions";
import { LedgerAmount } from "../../components/operations/LedgerAnalysisTables";
import { OperationalPagination } from "../../components/operations/OperationalPagination";
import { AuxiliaryOpeningEditor } from "../../components/operations/AuxiliaryOpeningEditor";
import { VoucherAccountCombobox } from "../../components/operations/VoucherAccountCombobox";
import {
  automationApi,
  type TaxCalendarDay,
  type TaxDeadlineRule,
  type TaxDeclarationTask,
} from "../../lib/api";
import {
  buildBrowserInitialBalanceFinalization,
} from "../../lib/browserInitialBalanceWorkflow.js";
import {
  loadBrowserPreviewOpenPeriod,
  previewPeriodLabel,
} from "../../lib/browserPreviewPeriod";
import { invoke, isTauri } from "../../lib/tauri";
import { initialBalanceProblem, initialBalanceTotals, initialBalanceExport } from "../../lib/initialBalancePresentation";
import { assertForeignOpeningPreviewReconciled, readForeignOpeningPreview } from "../../lib/currencyOpeningWorkflow.js";
import { ForeignOpeningDimensionsWorkspace } from './ForeignOpeningDimensionsWorkspace';
import { paginateOperationalRows } from "../../lib/operationalPagination";
import type { AccountCode } from "../../stores/accountStore";
import { useCompanyStore } from "../../stores/companyStore";
import {
  usePeriodStore,
  type InitialBalanceRow,
  type InitialBalanceContext,
} from "../../stores/periodStore";

type BalanceScope = "all" | "debit" | "credit" | "invalid";
type InitialBalanceDraft = {
  accountCode: string;
  accountName: string;
  openingDebit: string;
  openingCredit: string;
};
type BrowserInitialBalance = {
  companyId: string;
  period: string;
  accountCode: string;
  accountName: string;
  openingDebit: number;
  openingCredit: number;
  sourceNote: string;
  updatedAt: string;
};
type BrowserInitialBalanceFinalization = {
  companyId: string;
  period: string;
  totalDebit: number;
  totalCredit: number;
  finalizedBy: string;
  finalizedAt: string;
};
type TaxTaskDraft = {
  taxType: string;
  formName: string;
  sourceSnapshot: string;
  taxableAmount: string;
  deductionAmount: string;
  payableAmount: string;
  riskCount: string;
  adapterCode: string;
};
type TaxDeadlineRuleDraft = {
  taxType: string;
  filingFrequency: string;
  dueMonthOffset: string;
  dueDay: string;
  adjustmentPolicy: string;
  effectiveFrom: string;
  effectiveTo: string;
  sourceName: string;
  sourceUrl: string;
};
type TaxCalendarDayDraft = {
  calendarDate: string;
  dayType: string;
  reason: string;
  sourceName: string;
  sourceUrl: string;
};
type TaxConfigurationPanel = "rules" | "calendar" | null;

const initialBalanceStorageKey = "accounting-preview-initial-balances-v2";
const initialBalanceFinalizationStorageKey =
  "accounting-preview-initial-balance-finalizations-v1";
const taxTypes = [
  "增值税及附加",
  "扣缴所得税",
  "企业所得税",
  "印花税",
  "社保费",
  "财报报送",
  "非税收入",
];
const balanceScopes: Array<{ id: BalanceScope; label: string }> = [
  { id: "all", label: "全部科目" },
  { id: "debit", label: "有借方余额" },
  { id: "credit", label: "有贷方余额" },
  { id: "invalid", label: "异常资料" },
];
const emptyBalanceDraft: InitialBalanceDraft = {
  accountCode: "",
  accountName: "",
  openingDebit: "",
  openingCredit: "",
};
const emptyTaxTaskDraft: TaxTaskDraft = {
  taxType: "增值税及附加",
  formName: "",
  sourceSnapshot: "",
  taxableAmount: "",
  deductionAmount: "",
  payableAmount: "",
  riskCount: "0",
  adapterCode: "",
};
const emptyTaxDeadlineRuleDraft: TaxDeadlineRuleDraft = {
  taxType: "增值税及附加",
  filingFrequency: "monthly",
  dueMonthOffset: "",
  dueDay: "",
  adjustmentPolicy: "next_workday",
  effectiveFrom: "",
  effectiveTo: "",
  sourceName: "",
  sourceUrl: "",
};
const emptyTaxCalendarDayDraft: TaxCalendarDayDraft = {
  calendarDate: "",
  dayType: "holiday",
  reason: "",
  sourceName: "",
  sourceUrl: "",
};

function currency(value: number) {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: "CNY",
    minimumFractionDigits: 2,
  }).format(value);
}

function numericValue(value: string) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : NaN;
}

function loadBrowserInitialBalances(): BrowserInitialBalance[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(initialBalanceStorageKey) || "null",
    ) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is BrowserInitialBalance =>
      Boolean(
        item &&
        typeof item === "object" &&
        typeof (item as BrowserInitialBalance).companyId === "string" &&
        typeof (item as BrowserInitialBalance).period === "string" &&
        typeof (item as BrowserInitialBalance).accountCode === "string" &&
        typeof (item as BrowserInitialBalance).accountName === "string" &&
        Number.isFinite((item as BrowserInitialBalance).openingDebit) &&
        Number.isFinite((item as BrowserInitialBalance).openingCredit),
      ),
    );
  } catch {
    return [];
  }
}

function saveBrowserInitialBalances(records: BrowserInitialBalance[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      initialBalanceStorageKey,
      JSON.stringify(records),
    );
  } catch {
    // Keep the current browser preview interactive when persistent storage is unavailable.
  }
}

function loadBrowserInitialBalanceFinalizations(): BrowserInitialBalanceFinalization[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(initialBalanceFinalizationStorageKey) ||
        "null",
    ) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is BrowserInitialBalanceFinalization =>
      Boolean(
        item &&
        typeof item === "object" &&
        typeof (item as BrowserInitialBalanceFinalization).companyId ===
          "string" &&
        typeof (item as BrowserInitialBalanceFinalization).period ===
          "string" &&
        typeof (item as BrowserInitialBalanceFinalization).finalizedAt ===
          "string",
      ),
    );
  } catch {
    return [];
  }
}

function saveBrowserInitialBalanceFinalizations(
  records: BrowserInitialBalanceFinalization[],
) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(
    initialBalanceFinalizationStorageKey,
    JSON.stringify(records),
  );
}

function statusClass(status: string) {
  if (status === "校验通过" || status === "已确认")
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-300";
  if (status === "待校验" || status === "待确认")
    return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300";
  return "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300";
}

function panelClassName() {
  return "border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#141b23]";
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
      {message}
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
      <p className="mt-1 break-words text-xs leading-5 text-slate-800 dark:text-slate-100">
        {value}
      </p>
    </div>
  );
}

function ScopeNotice({
  companyName,
  periodLabel,
}: {
  companyName?: string;
  periodLabel: string;
}) {
  return (
    <div className="flex flex-col gap-1 border-b border-sky-200 bg-[#e9f3f6] px-4 py-2 text-xs text-sky-800 dark:border-sky-900/70 dark:bg-[#132b36]/30 dark:text-sky-200 sm:flex-row sm:items-center sm:justify-between">
      <span>
        范围：{companyName || "未选择账套"} · {periodLabel || "未选择账期"}
      </span>
      <span>仅维护本地账套资料</span>
    </div>
  );
}

function useInitializationScope() {
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId);
  const selectedCompany = useCompanyStore((state) =>
    state.companies.find((company) => company.id === state.selectedCompanyId),
  );
  const periods = usePeriodStore((state) => state.periods);
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId);
  const fetchPeriods = usePeriodStore((state) => state.fetchPeriods);
  const companyId =
    selectedCompanyId || (isTauri ? null : "browser-preview-company");
  const currentPeriod = periods.find((period) => period.id === currentPeriodId);
  const previewPeriod = isTauri
    ? undefined
    : loadBrowserPreviewOpenPeriod(selectedCompanyId);
  const periodLabel =
    previewPeriodLabel(currentPeriod) || previewPeriodLabel(previewPeriod);
  const periodId =
    currentPeriodId ||
    (previewPeriod
      ? `browser-preview-period-${previewPeriodLabel(previewPeriod)}`
      : null);

  useEffect(() => {
    if (companyId && isTauri) void fetchPeriods(companyId);
  }, [companyId, fetchPeriods]);

  return {
    companyId,
    companyName: selectedCompany?.name,
    periodId,
    periodLabel,
    currentPeriod,
  };
}

function BalanceEditor({
  accounts,
  draft,
  saving,
  onCancel,
  onChange,
  onSubmit,
}: {
  accounts: AccountCode[];
  draft: InitialBalanceDraft;
  saving: boolean;
  onCancel: () => void;
  onChange: (draft: InitialBalanceDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form
      aria-label="财务期初录入"
      onSubmit={onSubmit}
      className="border-b border-slate-200 p-3 dark:border-[#2e3a4a]"
    >
      <fieldset disabled={saving} className="grid min-w-0 gap-3 sm:grid-cols-4">
      <label className="min-w-0 text-xs text-slate-600 dark:text-slate-300 sm:col-span-2">
        会计科目
        <VoucherAccountCombobox compact
          label="期初余额科目"
          value={draft.accountCode}
          options={accounts}
          onChange={(code) => {
            const account = accounts.find(
              (item) => item.code === code,
            );
            onChange({
              ...draft,
              accountCode: code,
              accountName: account?.name || draft.accountName,
            });
          }}
        />
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        借方期初
        <input
          type="number" min="0" step="0.01" aria-label="财务借方期初"
          value={draft.openingDebit}
          onChange={(event) =>
            onChange({ ...draft, openingDebit: event.target.value })
          }
          inputMode="decimal"
          placeholder="0.00"
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        />
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        贷方期初
        <input
          type="number" min="0" step="0.01" aria-label="财务贷方期初"
          value={draft.openingCredit}
          onChange={(event) =>
            onChange({ ...draft, openingCredit: event.target.value })
          }
          inputMode="decimal"
          placeholder="0.00"
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        />
      </label>
      <div className="flex items-end gap-2 sm:col-span-4">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex h-8 items-center gap-1 bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}保存期初
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-8 items-center border border-slate-300 px-3 text-xs text-slate-700 hover:bg-white dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          取消
        </button>
      </div>
      </fieldset>
    </form>
  );
}

export function InitialBalanceWorkspace() {
  const [params] = useSearchParams();
  return params.get("view") === "foreign" ? <ForeignOpeningWorkspace /> : params.get("view") === "foreign-dimensions" ? <ForeignOpeningDimensionsWorkspace /> : <FinancialInitialBalanceWorkspace />;
}

function FinancialInitialBalanceWorkspace() {
  const { companyId, companyName, periodId, periodLabel, currentPeriod } = useInitializationScope();
  const company = useCompanyStore(state => state.companies.find(item => item.id === state.selectedCompanyId));
  const getInitialBalances = usePeriodStore(state => state.getInitialBalances);
  const saveInitialBalance = usePeriodStore(state => state.saveInitialBalance);
  const deleteInitialBalance = usePeriodStore(state => state.deleteInitialBalance);
  const validateInitialBalances = usePeriodStore(state => state.validateInitialBalances);
  const finalizeInitialBalances = usePeriodStore(state => state.finalizeInitialBalances);
  const [context, setContext] = useState<InitialBalanceContext | null>(null);
  const [accounts, setAccounts] = useState<AccountCode[]>([]);
  const [scope, setScope] = useState<BalanceScope>("all");
  const [keyword, setKeyword] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [showEditor, setShowEditor] = useState(false);
  const [draft, setDraft] = useState<InitialBalanceDraft>(emptyBalanceDraft);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const request = useRef(0);
  const scopeKey = String(companyId) + "|" + String(periodId);
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  const openingLabel = company?.enable_year && company?.enable_month
    ? String(company.enable_year) + "-" + String(company.enable_month).padStart(2, "0")
    : periodLabel;

  const refresh = useCallback(async () => {
    const version = ++request.current;
    setContext(null);
    setAccounts([]);
    if (!companyId || !periodId || !periodLabel) { setLoading(false); return false; }
    setLoading(true);
    try {
      const options = await invoke<AccountCode[]>("get_account_codes", { companyId });
      let data: InitialBalanceContext;
      if (isTauri) {
        data = await getInitialBalances(periodId, companyId);
      } else {
        const records = loadBrowserInitialBalances().filter(row => row.companyId === companyId && row.period === periodLabel);
        const finalization = loadBrowserInitialBalanceFinalizations().find(row => row.companyId === companyId && row.period === periodLabel);
        data = {
          rows: records.map(row => {
            const account = options.find(item => item.code === row.accountCode);
            return { account_code: row.accountCode, account_name: account?.name || row.accountName,
              account_type: account?.account_type || "", account_level: account?.level || 1,
              is_detail: account?.is_detail === 1, is_enabled: account?.is_enabled === 1,
              opening_debit: row.openingDebit, opening_credit: row.openingCredit, updated_at: row.updatedAt };
          }),
          finalized_at: finalization?.finalizedAt || null, finalized_by: finalization?.finalizedBy || null,
          period_status: currentPeriod?.status || "open", opening_period_id: openingLabel === periodLabel ? periodId : "",
          opening_period_label: openingLabel,
        };
      }
      if (version !== request.current) return false;
      setContext(data); setAccounts(options); return true;
    } catch (error) {
      if (version === request.current) setNotice("读取期初资料失败：" + String(error));
      return false;
    } finally { if (version === request.current) setLoading(false); }
  }, [companyId, periodId, periodLabel, getInitialBalances, openingLabel, currentPeriod?.status]);

  useEffect(() => {
    setShowEditor(false); setDraft(emptyBalanceDraft); setBusy(""); setNotice(""); setPage(1);
  }, [scopeKey]);
  useEffect(() => { void refresh(); return () => { request.current += 1; }; }, [refresh]);
  const rows = useMemo(() => context?.rows || [], [context]);
  const finalized = Boolean(context?.finalized_at);
  const canEdit = Boolean(context && context.period_status === "open" && !finalized && context.opening_period_id === periodId);
  const enabledAccounts = accounts.filter(account => account.is_enabled === 1 && account.is_detail === 1);
  const metrics = initialBalanceTotals(rows);
  const problems = rows.filter(row => initialBalanceProblem(row));
  const visibleRows = rows.filter(row => {
    const matches = scope === "all" || (scope === "debit" && row.opening_debit > 0)
      || (scope === "credit" && row.opening_credit > 0) || (scope === "invalid" && Boolean(initialBalanceProblem(row)));
    return matches && (row.account_code + " " + row.account_name).toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase());
  });
  const balancePage = paginateOperationalRows(visibleRows, page, pageSize);
  const exported = initialBalanceExport(visibleRows);
  const filteredTotals = initialBalanceTotals(visibleRows);
  const amount = (value: number) => <LedgerAmount value={value} />;
  const openEditor = (row?: InitialBalanceRow) => {
    if (!canEdit || busy) return;
    setDraft(row ? { accountCode: row.account_code, accountName: row.account_name,
      openingDebit: String(row.opening_debit), openingCredit: String(row.opening_credit) } : emptyBalanceDraft);
    setShowEditor(true); setNotice("");
  };
  const runChange = async (action: string, task: () => Promise<void>, success: string) => {
    if (!canEdit || busy) return;
    const target = scopeKey;
    setBusy(action); setNotice("");
    try {
      await task();
      if (target !== currentScope.current) return;
      setShowEditor(false);
      if (await refresh()) setNotice(success);
    } catch (error) {
      if (target === currentScope.current) setNotice(error instanceof DOMException && error.name === "AbortError" ? error.message : action + "失败：" + String(error));
    } finally { if (target === currentScope.current) setBusy(""); }
  };
  const saveBalance = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!companyId || !periodId || !canEdit) return;
    const selected = enabledAccounts.find(account => account.code === draft.accountCode);
    if (!selected) { setNotice("请从目录中选择当前账套的已启用末级科目。"); return; }
    const openingDebit = numericValue(draft.openingDebit), openingCredit = numericValue(draft.openingCredit);
    const problem = initialBalanceProblem({ account_code: selected.code, account_name: selected.name,
      is_detail: true, is_enabled: true, opening_debit: openingDebit, opening_credit: openingCredit });
    if (problem) { setNotice(problem); return; }
    await runChange("保存期初", async () => {
      if (isTauri) await saveInitialBalance({ period_id: periodId, account_code: selected.code, opening_debit: openingDebit, opening_credit: openingCredit }, companyId);
      else {
        const records = loadBrowserInitialBalances();
        const existing = records.find(row => row.companyId === companyId && row.period === periodLabel && row.accountCode === selected.code);
        saveBrowserInitialBalances([...records.filter(row => !(row.companyId === companyId && row.period === periodLabel && row.accountCode === selected.code)),
          { companyId, period: periodLabel, accountCode: selected.code, accountName: selected.name,
            openingDebit, openingCredit, sourceNote: existing?.sourceNote || "", updatedAt: new Date().toISOString() }]);
      }
    }, "期初草稿已保存。尚未确认建账。");
  };
  const validate = async () => {
    if (!companyId || !periodId || !context || busy) return;
    const target = scopeKey;
    setBusy("试算");
    try {
      if (!isTauri) assertForeignOpeningPreviewReconciled(localStorage,companyId,periodId,periodLabel,loadBrowserInitialBalances());
      const result = isTauri ? await validateInitialBalances(periodId, companyId)
        : { message: problems.length ? "存在异常期初资料，不能确认。" : metrics.difference < 0.005 ? "期初借贷试算平衡。" : "期初借贷不平衡，请核对登记金额。" };
      if (target === currentScope.current) setNotice(result.message);
    } catch (error) { if (target === currentScope.current) setNotice("试算失败：" + String(error)); }
    finally { if (target === currentScope.current) setBusy(""); }
  };
  const finalize = async () => {
    if (!companyId || !periodId || !canEdit || busy) return;
    const target = scopeKey;
    await runChange("确认期初", async () => {
      if (isTauri) {
        const result = await validateInitialBalances(periodId, companyId);
        if (!result.is_balanced) throw new Error(result.message);
      }
      if (target !== currentScope.current || !await confirmAction("确认锁定 " + periodLabel + " 的财务期初及已登记辅助、外币期初吗？确认后不能直接修改。") || target !== currentScope.current) throw new DOMException("已取消确认。", "AbortError");
      if (isTauri) await finalizeInitialBalances(periodId, companyId);
      else {
        assertForeignOpeningPreviewReconciled(localStorage,companyId,periodId,periodLabel,loadBrowserInitialBalances());
        const result = buildBrowserInitialBalanceFinalization({ records: loadBrowserInitialBalances(), companyId, period: periodLabel, finalizedBy: "浏览器预览" }) as BrowserInitialBalanceFinalization;
        saveBrowserInitialBalanceFinalizations([...loadBrowserInitialBalanceFinalizations().filter(row => row.companyId !== companyId || row.period !== periodLabel), result]);
      }
    }, "财务期初已确认并锁定。");
  };
  const remove = async (row: InitialBalanceRow) => {
    if (!companyId || !periodId || !canEdit || busy || !await confirmAction({ title: '删除确认', confirmLabel: '确认删除', tone: 'danger', message: "删除 " + row.account_code + " " + row.account_name + " 的期初草稿及其辅助期初分配？会计凭证不受影响。" })) return;
    await runChange("删除期初", async () => {
      if (isTauri) await deleteInitialBalance(periodId, companyId, row.account_code);
      else {
        if (readForeignOpeningPreview(localStorage,companyId,periodId).some(set=>set.account_code===row.account_code)) throw new Error("请先显式删除该科目的外币期初分配，再删除财务期初");
        saveBrowserInitialBalances(loadBrowserInitialBalances().filter(item => !(item.companyId === companyId && item.period === periodLabel && item.accountCode === row.account_code)));
      }
    }, "期初草稿及对应辅助分配已删除。");
  };
  const actions = (row: InitialBalanceRow) => <div className="flex flex-wrap justify-end gap-1">
    <button type="button" aria-label={"编辑期初 " + row.account_code} title="编辑期初" disabled={!canEdit || Boolean(busy) || !row.is_detail || !row.is_enabled} onClick={() => openEditor(row)} className="inline-flex h-8 w-8 items-center justify-center border border-slate-300 disabled:opacity-40 dark:border-[#2e3a4a]"><Pencil className="h-3.5 w-3.5" /></button>
    <button type="button" aria-label={"删除期初 " + row.account_code} title="删除期初" disabled={!canEdit || Boolean(busy)} onClick={() => void remove(row)} className="inline-flex h-8 w-8 items-center justify-center border border-slate-300 text-red-700 disabled:opacity-40 dark:border-[#2e3a4a] dark:text-red-400"><Trash2 className="h-3.5 w-3.5" /></button>
  </div>;
  const button = "inline-flex h-8 items-center gap-1 border border-slate-300 px-2 text-xs disabled:opacity-40 dark:border-[#2e3a4a]";
  return <main className="min-h-full min-w-0 bg-slate-50 p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 border border-slate-200 bg-white dark:border-[#2e3a4a] dark:bg-[#141b23]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-3 dark:border-[#2e3a4a]">
        <h1 className="flex items-center gap-2 text-sm font-semibold"><Landmark className="h-4 w-4" />期初余额</h1>
        <div className="flex flex-wrap gap-2">
          <WorkspaceRulesButton><p className="pt-2 leading-5">仅维护账套启用期间的末级科目期初。登记金额尚未写入正式账簿；借贷平衡，辅助及已登记外币分配核对一致后才能确认。已有外币分配须先单独移除；删除草稿同步移除辅助分配，不删除凭证。</p>{context?.finalized_at && <p className="pt-1">确认人：{context.finalized_by || "未记录"} · {context.finalized_at}</p>}</WorkspaceRulesButton>
          <AccountingReportExportActions sourceResource="tax" title={finalized ? "期初余额（已确认）" : "期初余额草稿"} companyName={companyName} periodLabel={periodLabel} reportKind="ledger" exportHeaders={exported.headers} exportRows={exported.rows} disabled={!context || loading || Boolean(busy) || problems.length > 0} onNotice={setNotice} />
          <Link to="/settings/initial-balances?view=foreign" className={button}>外币期初</Link>
          <button type="button" className={button} disabled={loading || Boolean(busy)} onClick={() => { setNotice(""); void refresh(); }}><RefreshCw className="h-3.5 w-3.5" />刷新</button>
          <button type="button" className={button} disabled={!context || loading || Boolean(busy)} onClick={() => void validate()}><Calculator className="h-3.5 w-3.5" />试算平衡</button>
          <button type="button" className={button} disabled={!canEdit || loading || Boolean(busy) || metrics.difference >= 0.005 || problems.length > 0} onClick={() => void finalize()}><BadgeCheck className="h-3.5 w-3.5" />{finalized ? "期初已确认" : "确认期初"}</button>
          <button type="button" className="inline-flex h-8 items-center gap-1 bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] px-3 text-xs text-white hover:bg-[#0f4052] disabled:opacity-40" disabled={!canEdit || loading || Boolean(busy) || !enabledAccounts.length} onClick={() => openEditor()}><Plus className="h-3.5 w-3.5" />登记期初</button>
        </div>
      </header>
      <div className="flex flex-wrap justify-between gap-2 border-b border-slate-200 px-3 py-2 text-xs dark:border-[#2e3a4a]">
        <span className="min-w-0 break-words">{companyName || "未选择账套"} · {periodLabel || "未选择账期"} · 单位：元</span>
        <span>{context ? finalized ? "已确认" : context.period_status !== "open" ? "已结账" : "未确认" : loading ? "读取中" : "未读取"}</span>
      </div>
      {company && (!company.enable_year || !company.enable_month) && <p className="border-b border-slate-200 p-3 text-xs text-amber-900 dark:border-[#2e3a4a] dark:text-amber-200">旧账套尚未明确启用期间。删除最后一笔期初前，请先在 <Link to="/settings/company-info" className="text-sky-700 underline dark:text-[#67c6df]">企业资料</Link> 中确认启用期间。</p>}
      {context && context.opening_period_id !== periodId && <p className="border-b border-slate-200 p-3 text-xs text-amber-900 dark:border-[#2e3a4a] dark:text-amber-200">当前不是启用期间，请切换至 {context.opening_period_label} 维护期初。</p>}
      {!isTauri && <p className="px-3 pt-3 text-xs text-slate-600 dark:text-slate-400">浏览器预览资料，不写入桌面账簿。</p>}
      {notice && <p role="status" className="break-words border-b border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-[#18202a] dark:text-amber-200">{notice}</p>}
      {showEditor && canEdit && <BalanceEditor accounts={enabledAccounts} draft={draft} saving={Boolean(busy)} onCancel={() => setShowEditor(false)} onSubmit={event => void saveBalance(event)} onChange={next => {
        if (next.accountCode !== draft.accountCode) {
          const saved = rows.find(row => row.account_code === next.accountCode);
          setDraft({ ...next, openingDebit: saved ? String(saved.opening_debit) : "", openingCredit: saved ? String(saved.opening_credit) : "" });
        } else setDraft(next);
      }} />}
      {context && <dl aria-label="期初试算汇总" className="flex flex-wrap gap-x-6 gap-y-2 border-b border-slate-200 p-3 text-xs dark:border-[#2e3a4a]">
        <div><dt className="inline text-slate-600 dark:text-slate-400">登记科目：</dt><dd className="inline font-semibold">{rows.length}</dd></div>
        <div><dt className="inline text-slate-600 dark:text-slate-400">借方：</dt><dd className="inline font-semibold">{amount(metrics.debit)}</dd></div>
        <div><dt className="inline text-slate-600 dark:text-slate-400">贷方：</dt><dd className="inline font-semibold">{amount(metrics.credit)}</dd></div>
        <div><dt className="inline text-slate-600 dark:text-slate-400">差额：</dt><dd className="inline font-semibold">{amount(metrics.difference)}</dd></div>
      </dl>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-3 dark:border-[#2e3a4a]"><div className="flex flex-wrap gap-1">{balanceScopes.map(item => <button key={item.id} type="button" aria-pressed={scope === item.id} onClick={() => { setScope(item.id); setPage(1); }} className={button + (scope === item.id ? " bg-[#e9f3f6] text-sky-800 dark:bg-[#1e2936] dark:text-sky-200" : "")}>{item.label}</button>)}</div><input type="search" aria-label="搜索期初科目" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1); }} placeholder="科目编码 / 名称" className="h-8 w-full border border-slate-300 bg-transparent px-2 text-xs sm:w-60 dark:border-[#2e3a4a]" /></div>
      <section aria-label="财务期初正文" className="min-w-0 p-3">
        {loading ? <p role="status" className="py-8 text-center text-sm">正在读取期初资料...</p> : !context ? <p className="py-8 text-center text-sm text-slate-600 dark:text-slate-400">请选择账套和账期；读取失败时不会以零余额代替。</p> : !visibleRows.length ? <p className="py-8 text-center text-sm text-slate-600 dark:text-slate-400">当前范围没有已登记的期初资料。</p> : <>
          <table aria-label="财务期初余额" className="hidden w-full table-fixed border-collapse text-xs md:table"><colgroup>{[14, 30, 19, 19, 18].map((width, index) => <col key={index} style={{ width: String(width) + "%" }} />)}</colgroup>
            <thead className="bg-slate-50 dark:bg-[#18202a]"><tr>{["科目编码", "科目名称", "借方期初", "贷方期初", "操作"].map(label => <th key={label} scope="col" className={"border border-slate-200 px-2 py-2 font-medium dark:border-[#2e3a4a] " + (["借方期初", "贷方期初", "操作"].includes(label) ? "text-right" : "text-left")}>{label}</th>)}</tr></thead>
            <tbody>{balancePage.rows.map(row => <tr key={row.account_code} className="hover:bg-slate-50 dark:hover:bg-neutral-900"><td className="break-all border border-slate-200 px-2 py-2 font-mono dark:border-[#2e3a4a]">{row.account_code}</td><td className="break-words border border-slate-200 px-2 py-2 dark:border-[#2e3a4a]">{row.account_name}{initialBalanceProblem(row) && <p className="mt-1 text-red-700 dark:text-red-400">{initialBalanceProblem(row)}</p>}</td><td className="break-words border border-slate-200 px-2 py-2 text-right dark:border-[#2e3a4a]">{amount(row.opening_debit)}</td><td className="break-words border border-slate-200 px-2 py-2 text-right dark:border-[#2e3a4a]">{amount(row.opening_credit)}</td><td className="border border-slate-200 px-2 py-2 dark:border-[#2e3a4a]">{actions(row)}</td></tr>)}</tbody>
            <tfoot className="bg-slate-50 font-semibold dark:bg-[#18202a]"><tr><th colSpan={2} scope="row" className="border border-slate-200 px-2 py-2 text-left dark:border-[#2e3a4a]">登记金额合计</th><td className="border border-slate-200 px-2 py-2 text-right dark:border-[#2e3a4a]">{amount(filteredTotals.debit)}</td><td className="border border-slate-200 px-2 py-2 text-right dark:border-[#2e3a4a]">{amount(filteredTotals.credit)}</td><td className="border border-slate-200 dark:border-[#2e3a4a]" /></tr></tfoot>
          </table>
          <div className="divide-y divide-slate-200 md:hidden dark:divide-[#26303d]">{balancePage.rows.map(row => <section key={row.account_code} className="py-3"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><h2 className="break-words text-sm font-semibold">{row.account_code} {row.account_name}</h2>{initialBalanceProblem(row) && <p className="mt-1 text-xs text-red-700 dark:text-red-400">{initialBalanceProblem(row)}</p>}</div>{actions(row)}</div><dl className="mt-2 grid grid-cols-2 gap-3 text-xs"><div><dt className="text-slate-600 dark:text-slate-400">借方期初</dt><dd className="mt-1">{amount(row.opening_debit)}</dd></div><div><dt className="text-slate-600 dark:text-slate-400">贷方期初</dt><dd className="mt-1">{amount(row.opening_credit)}</dd></div></dl></section>)}</div>
          <OperationalPagination page={balancePage} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1); }} />
        </>}
      </section>
      {companyId && periodId && <fieldset disabled={Boolean(busy) || loading} className="m-0 min-w-0 border-0 p-0"><AuxiliaryOpeningEditor companyId={companyId} periodId={periodId} periodLabel={periodLabel} revision={rows} onSaved={() => { void refresh(); }} /></fieldset>}
    </section>
  </main>;
}

function TaxTaskEditor({
  draft,
  saving,
  onChange,
  onCancel,
  onSubmit,
}: {
  draft: TaxTaskDraft;
  saving: boolean;
  onChange: (draft: TaxTaskDraft) => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form
      onSubmit={onSubmit}
      className="grid gap-3 border-b border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-[#0d1423] lg:grid-cols-4"
    >
      <label className="text-xs text-slate-600 dark:text-slate-300">
        税种
        <select
          value={draft.taxType}
          onChange={(event) =>
            onChange({ ...draft, taxType: event.target.value })
          }
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        >
          {taxTypes.map((taxType) => (
            <option key={taxType}>{taxType}</option>
          ))}
        </select>
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        申报表
        <input
          value={draft.formName}
          onChange={(event) =>
            onChange({ ...draft, formName: event.target.value })
          }
          placeholder="例如：增值税申报表"
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        />
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        税局适配器
        <select
          value={draft.adapterCode}
          onChange={(event) =>
            onChange({ ...draft, adapterCode: event.target.value })
          }
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        >
          <option value="">未选择</option>
          <option value="manual-review">人工复核</option>
        </select>
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        风险数
        <input
          value={draft.riskCount}
          onChange={(event) =>
            onChange({ ...draft, riskCount: event.target.value })
          }
          inputMode="numeric"
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        />
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300 lg:col-span-2">
        取数快照
        <input
          value={draft.sourceSnapshot}
          onChange={(event) =>
            onChange({ ...draft, sourceSnapshot: event.target.value })
          }
          placeholder="例如：销项、进项发票及账簿取数"
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        />
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        计税依据
        <input
          value={draft.taxableAmount}
          onChange={(event) =>
            onChange({ ...draft, taxableAmount: event.target.value })
          }
          inputMode="decimal"
          placeholder="0.00"
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        />
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        抵扣或减免
        <input
          value={draft.deductionAmount}
          onChange={(event) =>
            onChange({ ...draft, deductionAmount: event.target.value })
          }
          inputMode="decimal"
          placeholder="0.00"
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        />
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        应缴金额
        <input
          value={draft.payableAmount}
          onChange={(event) =>
            onChange({ ...draft, payableAmount: event.target.value })
          }
          inputMode="decimal"
          placeholder="0.00"
          className="mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100"
        />
      </label>
      <div className="flex items-end gap-2">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex h-8 items-center gap-1 bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-60 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]"
        >
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}保存任务
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-8 items-center border border-slate-300 px-3 text-xs text-slate-700 hover:bg-white dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          取消
        </button>
      </div>
    </form>
  );
}

function TaxDeadlineRuleEditor({
  draft,
  rules,
  saving,
  onChange,
  onSubmit,
  onClose,
}: {
  draft: TaxDeadlineRuleDraft;
  rules: TaxDeadlineRule[];
  saving: boolean;
  onChange: (draft: TaxDeadlineRuleDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
}) {
  const fieldClass =
    "mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none focus:border-[#145369] dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100 dark:focus:border-sky-500";
  return (
    <section className="border-b border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-[#0d1423]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">申报期限规则</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">
            按税种和生效区间维护期限。法定来源必填；系统不会内置或推测法定日期。
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="h-8 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-white dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          收起
        </button>
      </div>
      <div className="mt-3 grid min-w-0 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <form
          onSubmit={onSubmit}
          className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          <label className="text-xs text-slate-600 dark:text-slate-300">
            税种
            <select
              value={draft.taxType}
              onChange={(event) =>
                onChange({ ...draft, taxType: event.target.value })
              }
              className={fieldClass}
            >
              {taxTypes.map((taxType) => (
                <option key={taxType}>{taxType}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            申报频率
            <select
              value={draft.filingFrequency}
              onChange={(event) =>
                onChange({ ...draft, filingFrequency: event.target.value })
              }
              className={fieldClass}
            >
              <option value="monthly">月度</option>
              <option value="quarterly">季度</option>
              <option value="annual">年度</option>
              <option value="event">按次</option>
            </select>
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            所属期后月份
            <input
              value={draft.dueMonthOffset}
              onChange={(event) =>
                onChange({ ...draft, dueMonthOffset: event.target.value })
              }
              inputMode="numeric"
              placeholder="0-24"
              className={fieldClass}
            />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            截止日
            <input
              value={draft.dueDay}
              onChange={(event) =>
                onChange({ ...draft, dueDay: event.target.value })
              }
              inputMode="numeric"
              placeholder="1-31"
              className={fieldClass}
            />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            工作日调整
            <select
              value={draft.adjustmentPolicy}
              onChange={(event) =>
                onChange({ ...draft, adjustmentPolicy: event.target.value })
              }
              className={fieldClass}
            >
              <option value="next_workday">遇非工作日顺延</option>
              <option value="none">不调整</option>
            </select>
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            生效日期
            <input
              type="date"
              value={draft.effectiveFrom}
              onChange={(event) =>
                onChange({ ...draft, effectiveFrom: event.target.value })
              }
              className={fieldClass}
            />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            失效日期（可选）
            <input
              type="date"
              value={draft.effectiveTo}
              onChange={(event) =>
                onChange({ ...draft, effectiveTo: event.target.value })
              }
              className={fieldClass}
            />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            法定来源
            <input
              value={draft.sourceName}
              onChange={(event) =>
                onChange({ ...draft, sourceName: event.target.value })
              }
              placeholder="文件或公告名称"
              className={fieldClass}
            />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300 sm:col-span-2 lg:col-span-3">
            来源链接（可选）
            <input
              value={draft.sourceUrl}
              onChange={(event) =>
                onChange({ ...draft, sourceUrl: event.target.value })
              }
              placeholder="https://"
              className={fieldClass}
            />
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-9 items-center gap-1 bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              保存规则
            </button>
          </div>
        </form>
        <div className="min-w-0 border-l border-slate-200 pl-4 dark:border-slate-800">
          <p className="text-xs font-medium">已维护规则 {rules.length} 条</p>
          <div className="mt-2 max-h-64 space-y-2 overflow-y-auto pr-1">
            {rules.map((rule) => (
              <div
                key={rule.id}
                className="border-b border-slate-200 pb-2 text-xs dark:border-slate-800"
              >
                <p className="font-medium">
                  {rule.taxType} · {rule.filingFrequency}
                </p>
                <p className="mt-1 text-slate-500 dark:text-slate-400">
                  所属期后 {rule.dueMonthOffset} 月第 {rule.dueDay} 日 · 生效{" "}
                  {rule.effectiveFrom}
                </p>
                <p
                  className="mt-1 truncate text-slate-500 dark:text-slate-400"
                  title={rule.sourceName}
                >
                  来源：{rule.sourceName}
                </p>
              </div>
            ))}
            {rules.length === 0 && (
              <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                尚未维护期限规则。
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function TaxCalendarDayEditor({
  draft,
  calendarDays,
  saving,
  onChange,
  onSubmit,
  onClose,
}: {
  draft: TaxCalendarDayDraft;
  calendarDays: TaxCalendarDay[];
  saving: boolean;
  onChange: (draft: TaxCalendarDayDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
}) {
  const fieldClass =
    "mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 outline-none focus:border-[#145369] dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100 dark:focus:border-sky-500";
  return (
    <section className="border-b border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-[#0d1423]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">工作日调整</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">
            仅维护有法定依据的节假日和调休工作日覆盖；普通周末由系统识别。
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="h-8 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-white dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          收起
        </button>
      </div>
      <div className="mt-3 grid min-w-0 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <form
          onSubmit={onSubmit}
          className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
          <label className="text-xs text-slate-600 dark:text-slate-300">
            调整日期
            <input
              type="date"
              value={draft.calendarDate}
              onChange={(event) =>
                onChange({ ...draft, calendarDate: event.target.value })
              }
              className={fieldClass}
            />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            日期类型
            <select
              value={draft.dayType}
              onChange={(event) =>
                onChange({ ...draft, dayType: event.target.value })
              }
              className={fieldClass}
            >
              <option value="holiday">休息日</option>
              <option value="workday">调休工作日</option>
            </select>
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            调整原因
            <input
              value={draft.reason}
              onChange={(event) =>
                onChange({ ...draft, reason: event.target.value })
              }
              placeholder="节假日或调休说明"
              className={fieldClass}
            />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            法定来源
            <input
              value={draft.sourceName}
              onChange={(event) =>
                onChange({ ...draft, sourceName: event.target.value })
              }
              placeholder="文件或公告名称"
              className={fieldClass}
            />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300 sm:col-span-2 lg:col-span-1">
            来源链接（可选）
            <input
              value={draft.sourceUrl}
              onChange={(event) =>
                onChange({ ...draft, sourceUrl: event.target.value })
              }
              placeholder="https://"
              className={fieldClass}
            />
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-9 items-center gap-1 bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              保存调整
            </button>
          </div>
        </form>
        <div className="min-w-0 border-l border-slate-200 pl-4 dark:border-slate-800">
          <p className="text-xs font-medium">
            当前年度覆盖 {calendarDays.length} 条
          </p>
          <div className="mt-2 max-h-64 space-y-2 overflow-y-auto pr-1">
            {calendarDays.map((day) => (
              <div
                key={day.id}
                className="border-b border-slate-200 pb-2 text-xs dark:border-slate-800"
              >
                <p className="font-medium">
                  {day.calendarDate} ·
                  {day.dayType === "workday" ? "调休工作日" : "休息日"}
                </p>
                <p className="mt-1 text-slate-500 dark:text-slate-400">
                  {day.reason} · 来源：{day.sourceName}
                </p>
              </div>
            ))}
            {calendarDays.length === 0 && (
              <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                当前年度没有工作日覆盖。
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function taskStatus(task: TaxDeclarationTask) {
  if (task.declarationStatus === "confirmed") return "已确认";
  if (task.validationStatus === "passed" && task.riskCount === 0)
    return "校验通过";
  if (task.validationStatus === "failed" || task.riskCount > 0) return "待复核";
  return "待校验";
}

function canConfirmTask(task: TaxDeclarationTask) {
  return (
    task.validationStatus === "passed" &&
    task.riskCount === 0 &&
    !["confirmed", "submitted", "archived", "completed"].includes(
      task.declarationStatus.toLowerCase(),
    )
  );
}

export function TaxInitializationWorkspace() {
  const { companyId, companyName, periodLabel } = useInitializationScope();
  const [tasks, setTasks] = useState<TaxDeclarationTask[]>([]);
  const [deadlineRules, setDeadlineRules] = useState<TaxDeadlineRule[]>([]);
  const [calendarDays, setCalendarDays] = useState<TaxCalendarDay[]>([]);
  const [keyword, setKeyword] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [showEditor, setShowEditor] = useState(false);
  const [draft, setDraft] = useState<TaxTaskDraft>(emptyTaxTaskDraft);
  const [configurationPanel, setConfigurationPanel] =
    useState<TaxConfigurationPanel>(null);
  const [deadlineDraft, setDeadlineDraft] = useState<TaxDeadlineRuleDraft>(
    emptyTaxDeadlineRuleDraft,
  );
  const [calendarDraft, setCalendarDraft] = useState<TaxCalendarDayDraft>(
    emptyTaxCalendarDayDraft,
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const refresh = useCallback(async () => {
    if (!companyId || !periodLabel) {
      setTasks([]);
      setDeadlineRules([]);
      setCalendarDays([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const year = Number(periodLabel.slice(0, 4));
    const [taskResult, ruleResult, calendarResult] = await Promise.all([
      automationApi.getTaxDeclarationTasks({
        companyId,
        period: periodLabel,
      }),
      automationApi.getTaxDeadlineRules({ companyId }),
      automationApi.getTaxCalendarDays({
        companyId,
        year: Number.isInteger(year) ? year : new Date().getFullYear(),
      }),
    ]);
    const failure = [taskResult, ruleResult, calendarResult].find(
      (result) => !result.success,
    );
    if (!failure) {
      setTasks(taskResult.data || []);
      setDeadlineRules(ruleResult.data || []);
      setCalendarDays(calendarResult.data || []);
      setNotice(null);
    } else {
      setTasks([]);
      setDeadlineRules([]);
      setCalendarDays([]);
      setNotice(`读取申报初始化资料失败：${failure.error || "未知错误"}`);
    }
    setLoading(false);
  }, [companyId, periodLabel]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const visibleTasks = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return tasks.filter(
      (task) =>
        !query ||
        `${task.taxType} ${task.formName} ${task.sourceSnapshot || ""} ${task.adapterCode || ""}`
          .toLowerCase()
          .includes(query),
    );
  }, [keyword, tasks]);
  const taskPage = useMemo(
    () => paginateOperationalRows(visibleTasks, page, pageSize),
    [page, pageSize, visibleTasks],
  );
  const exportHeaders = [
    "税种",
    "申报表",
    "取数快照",
    "计税依据",
    "抵扣/减免",
    "应缴金额",
    "风险",
    "状态",
    "税局适配器",
  ];
  const exportRows = useMemo(
    () =>
      visibleTasks.map((task) => [
        task.taxType,
        task.formName,
        task.sourceSnapshot || "未记录取数快照",
        currency(task.taxableAmount),
        currency(task.deductionAmount),
        currency(task.payableAmount),
        task.riskCount ? `${task.riskCount} 项` : "无",
        taskStatus(task),
        task.adapterCode || "未配置",
      ]),
    [visibleTasks],
  );
  const metrics = useMemo(
    () => ({
      total: tasks.length,
      passed: tasks.filter(
        (task) => task.validationStatus === "passed" && task.riskCount === 0,
      ).length,
      risk: tasks.reduce((sum, task) => sum + task.riskCount, 0),
      payable: tasks.reduce((sum, task) => sum + task.payableAmount, 0),
    }),
    [tasks],
  );
  const saveTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!companyId || !periodLabel)
      return setNotice("请先在顶部选择账套和账期。");
    const taxableAmount = numericValue(draft.taxableAmount);
    const deductionAmount = numericValue(draft.deductionAmount);
    const payableAmount = numericValue(draft.payableAmount);
    const riskCount = Number(draft.riskCount || 0);
    if (
      !draft.formName.trim() ||
      !Number.isFinite(taxableAmount) ||
      !Number.isFinite(deductionAmount) ||
      !Number.isFinite(payableAmount) ||
      [taxableAmount, deductionAmount, payableAmount].some(
        (value) => value < 0,
      ) ||
      !Number.isInteger(riskCount) ||
      riskCount < 0
    )
      return setNotice("请填写申报表，并维护非负金额和非负整数风险数。");
    setSaving(true);
    const result = await automationApi.upsertTaxDeclarationTask({
      companyId,
      period: periodLabel,
      taxType: draft.taxType,
      formName: draft.formName.trim(),
      collectStatus: "initialized",
      validationStatus: riskCount === 0 ? "pending" : "failed",
      declarationStatus: "draft",
      sourceSnapshot: draft.sourceSnapshot.trim() || undefined,
      taxableAmount,
      deductionAmount,
      payableAmount,
      riskCount,
      adapterCode: draft.adapterCode || undefined,
      paymentStatus: "unrecorded",
    });
    setSaving(false);
    if (!result.success)
      return setNotice(`保存申报初始化任务失败：${result.error || "未知错误"}`);
    setShowEditor(false);
    setNotice("申报初始化任务已保存，仍需完成取数和校验。");
    await refresh();
  };
  const saveDeadlineRule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isTauri)
      return setNotice(
        "期限规则须在桌面数据库中维护，浏览器预览不写入法定日期。",
      );
    if (!companyId) return setNotice("请先选择账套。");
    const dueMonthOffset = Number(deadlineDraft.dueMonthOffset);
    const dueDay = Number(deadlineDraft.dueDay);
    if (
      !Number.isInteger(dueMonthOffset) ||
      dueMonthOffset < 0 ||
      dueMonthOffset > 24 ||
      !Number.isInteger(dueDay) ||
      dueDay < 1 ||
      dueDay > 31 ||
      !deadlineDraft.effectiveFrom ||
      !deadlineDraft.sourceName.trim()
    ) {
      return setNotice(
        "请填写 0-24 的月份偏移、1-31 的截止日、生效日期和法定来源。",
      );
    }
    setSaving(true);
    const result = await automationApi.upsertTaxDeadlineRule({
      companyId,
      taxType: deadlineDraft.taxType,
      filingFrequency: deadlineDraft.filingFrequency,
      dueMonthOffset,
      dueDay,
      adjustmentPolicy: deadlineDraft.adjustmentPolicy,
      effectiveFrom: deadlineDraft.effectiveFrom,
      effectiveTo: deadlineDraft.effectiveTo || undefined,
      sourceName: deadlineDraft.sourceName.trim(),
      sourceUrl: deadlineDraft.sourceUrl.trim() || undefined,
    });
    setSaving(false);
    if (!result.success)
      return setNotice(`保存期限规则失败：${result.error || "未知错误"}`);
    setDeadlineDraft(emptyTaxDeadlineRuleDraft);
    setNotice("期限规则已保存；申报日历将按生效区间和工作日调整重新计算。");
    await refresh();
  };
  const saveCalendarDay = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isTauri)
      return setNotice(
        "工作日调整须在桌面数据库中维护，浏览器预览不会推测节假日。",
      );
    if (!companyId) return setNotice("请先选择账套。");
    if (
      !calendarDraft.calendarDate ||
      !calendarDraft.reason.trim() ||
      !calendarDraft.sourceName.trim()
    ) {
      return setNotice("请填写调整日期、调整原因和法定来源。");
    }
    setSaving(true);
    const result = await automationApi.upsertTaxCalendarDay({
      companyId,
      calendarDate: calendarDraft.calendarDate,
      dayType: calendarDraft.dayType,
      reason: calendarDraft.reason.trim(),
      sourceName: calendarDraft.sourceName.trim(),
      sourceUrl: calendarDraft.sourceUrl.trim() || undefined,
    });
    setSaving(false);
    if (!result.success)
      return setNotice(`保存工作日调整失败：${result.error || "未知错误"}`);
    setCalendarDraft(emptyTaxCalendarDayDraft);
    setNotice("工作日调整已保存；相关申报期限将按覆盖日历重新计算。");
    await refresh();
  };
  const confirmTask = async (task: TaxDeclarationTask) => {
    if (!companyId || !canConfirmTask(task)) return;
    setConfirmingId(task.id);
    const result = await automationApi.confirmTaxDeclarationTask({
      id: task.id,
      companyId,
    });
    setConfirmingId(null);
    if (!result.success || !result.data)
      return setNotice(`本地确认失败：${result.error || "未知错误"}`);
    setTasks((items) =>
      items.map((item) => (item.id === result.data!.id ? result.data! : item)),
    );
    setNotice(
      `已完成“${task.formName}”本地确认；不会自动向税局提交、扣款或生成回执。`,
    );
  };

  return (
    <main className="min-h-full min-w-0 bg-slate-50 p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
      <section className={panelClassName()} data-operational-export-root>
        <header className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Settings2 className="h-4 w-4 text-[#145369] dark:text-sky-400" />
              <h1 className="text-base font-semibold">申报初始化</h1>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              维护税种、取数快照、校验风险和本地确认状态。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                setConfigurationPanel((current) =>
                  current === "rules" ? null : "rules",
                )
              }
              disabled={!companyId || !isTauri}
              title={
                isTauri
                  ? "维护账套适用的申报期限规则"
                  : "期限规则须在桌面数据库中维护"
              }
              className="inline-flex h-8 items-center gap-1 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <CalendarDays className="h-3.5 w-3.5" />
              期限规则
            </button>
            <button
              type="button"
              onClick={() =>
                setConfigurationPanel((current) =>
                  current === "calendar" ? null : "calendar",
                )
              }
              disabled={!companyId || !isTauri}
              title={
                isTauri
                  ? "维护节假日和调休工作日覆盖"
                  : "工作日调整须在桌面数据库中维护"
              }
              className="inline-flex h-8 items-center gap-1 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Settings2 className="h-3.5 w-3.5" />
              工作日调整
            </button>
            <OperationalExportActions sourceResource="tax"
              title="税务申报准备清单"
              companyName={companyName}
              periodLabel={periodLabel}
              exportHeaders={exportHeaders}
              exportRows={exportRows}
              onNotice={setNotice}
            />
            <Link
              to="/settings/tax-adapters"
              className="inline-flex h-8 items-center gap-1 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Settings2 className="h-3.5 w-3.5" />
              税局适配器
            </Link>
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex h-8 items-center gap-1 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(emptyTaxTaskDraft);
                setShowEditor(true);
              }}
              disabled={!companyId || !periodLabel}
              className="inline-flex h-8 items-center gap-1 bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50 dark:bg-[#1a6780] dark:hover:bg-[#1f7894]"
            >
              <Plus className="h-3.5 w-3.5" />
              新增税表
            </button>
          </div>
        </header>
        <ScopeNotice companyName={companyName} periodLabel={periodLabel} />
        <div className="border-b border-sky-200 bg-[#e9f3f6] px-4 py-2 text-xs text-sky-800 dark:border-sky-900/70 dark:bg-[#132b36]/30 dark:text-sky-200">
          本页只维护本地申报准备资料和人工确认；不会自动向税局提交、扣款或生成回执。
        </div>
        {notice && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-200">
            {notice}
          </div>
        )}
        {configurationPanel === "rules" && (
          <TaxDeadlineRuleEditor
            draft={deadlineDraft}
            rules={deadlineRules}
            saving={saving}
            onChange={setDeadlineDraft}
            onSubmit={(event) => void saveDeadlineRule(event)}
            onClose={() => setConfigurationPanel(null)}
          />
        )}
        {configurationPanel === "calendar" && (
          <TaxCalendarDayEditor
            draft={calendarDraft}
            calendarDays={calendarDays}
            saving={saving}
            onChange={setCalendarDraft}
            onSubmit={(event) => void saveCalendarDay(event)}
            onClose={() => setConfigurationPanel(null)}
          />
        )}
        {showEditor && (
          <TaxTaskEditor
            draft={draft}
            saving={saving}
            onChange={setDraft}
            onCancel={() => setShowEditor(false)}
            onSubmit={(event) => void saveTask(event)}
          />
        )}
        <div className="grid divide-y divide-slate-200 border-b border-slate-200 sm:grid-cols-2 sm:divide-x sm:divide-y-0 xl:grid-cols-4 dark:divide-slate-800 dark:border-slate-800">
          <Metric
            icon={FileCheck2}
            label="已初始化税表"
            value={`${metrics.total} 项`}
            tone="sky"
          />
          <Metric
            icon={BadgeCheck}
            label="校验通过"
            value={`${metrics.passed} 项`}
            tone="emerald"
          />
          <Metric
            icon={CircleAlert}
            label="待复核风险"
            value={`${metrics.risk} 项`}
            tone={metrics.risk ? "rose" : "slate"}
          />
          <Metric
            icon={Calculator}
            label="应缴金额"
            value={currency(metrics.payable)}
            tone={metrics.payable ? "amber" : "slate"}
          />
        </div>
        <div className="flex flex-col gap-3 border-b border-slate-200 p-3 dark:border-slate-800 lg:flex-row lg:items-center lg:justify-between">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            确认条件：取数校验通过且无待复核风险。
          </p>
          <input
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              setPage(1);
            }}
            placeholder="搜索税种、申报表或取数来源"
            className="h-8 w-full border border-slate-300 bg-white px-2 text-xs text-slate-900 outline-none dark:border-slate-700 dark:bg-[#141b23] dark:text-slate-100 lg:w-72"
          />
        </div>
        {!companyId || !periodLabel ? (
          <EmptyState message="请选择账套和账期后维护申报初始化。" />
        ) : loading ? (
          <EmptyState message="正在读取当前账期申报初始化任务..." />
        ) : (
          <section>
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2 dark:border-slate-800">
              <h2 className="text-sm font-semibold">税务申报准备清单</h2>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {visibleTasks.length} 条任务
              </span>
            </div>
            <div className="hidden lg:block">
              <table className="w-full table-fixed text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 dark:bg-[#0d1423] dark:text-slate-400">
                  <tr>
                    <th className="w-28 px-3 py-3">税种</th>
                    <th className="w-40 px-3 py-3">申报表</th>
                    <th className="px-3 py-3">取数快照</th>
                    <th className="w-28 px-3 py-3 text-right">计税依据</th>
                    <th className="w-28 px-3 py-3 text-right">抵扣/减免</th>
                    <th className="w-28 px-3 py-3 text-right">应缴金额</th>
                    <th className="w-24 px-3 py-3 text-center">风险</th>
                    <th className="w-28 px-3 py-3 text-center">状态</th>
                    <th className="w-28 px-3 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {taskPage.rows.map((task) => {
                    const status = taskStatus(task);
                    return (
                      <tr key={task.id}>
                        <td className="px-3 py-3">{task.taxType}</td>
                        <td
                          className="truncate px-3 py-3"
                          title={task.formName}
                        >
                          {task.formName}
                        </td>
                        <td
                          className="truncate px-3 py-3 text-slate-500 dark:text-slate-400"
                          title={task.sourceSnapshot || ""}
                        >
                          {task.sourceSnapshot || "未记录取数快照"}
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums">
                          {currency(task.taxableAmount)}
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums">
                          {currency(task.deductionAmount)}
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums">
                          {currency(task.payableAmount)}
                        </td>
                        <td className="px-3 py-3 text-center">
                          {task.riskCount ? `${task.riskCount} 项` : "无"}
                        </td>
                        <td className="px-3 py-3 text-center">
                          <span
                            className={`inline-flex border px-2 py-0.5 text-xs ${statusClass(status)}`}
                          >
                            {status}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right">
                          {canConfirmTask(task) ? (
                            <button
                              type="button"
                              disabled={confirmingId === task.id}
                              onClick={() => void confirmTask(task)}
                              className="inline-flex items-center gap-1 text-[#145369] hover:underline disabled:opacity-50 dark:text-sky-400"
                            >
                              <Send className="h-3.5 w-3.5" />
                              本地确认
                            </button>
                          ) : (
                            <span className="text-slate-400 dark:text-slate-500">
                              {task.declarationStatus === "confirmed"
                                ? "已确认"
                                : "待校验"}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {visibleTasks.length === 0 && (
                <EmptyState message="当前账期没有申报初始化任务。新增税表后再完成取数与校验。" />
              )}
            </div>
            <div className="space-y-2 p-3 lg:hidden">
              {taskPage.rows.map((task) => {
                const status = taskStatus(task);
                return (
                  <article
                    key={task.id}
                    className="border border-slate-200 p-3 dark:border-slate-800"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p
                          className="truncate text-sm font-semibold"
                          title={`${task.taxType} · ${task.formName}`}
                        >
                          {task.taxType} · {task.formName}
                        </p>
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                          {task.sourceSnapshot || "未记录取数快照"}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 border px-2 py-0.5 text-xs ${statusClass(status)}`}
                      >
                        {status}
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-3">
                      <Info
                        label="应缴金额"
                        value={currency(task.payableAmount)}
                      />
                      <Info
                        label="风险"
                        value={
                          task.riskCount ? `${task.riskCount} 项待复核` : "无"
                        }
                      />
                    </div>
                    {canConfirmTask(task) && (
                      <button
                        type="button"
                        disabled={confirmingId === task.id}
                        onClick={() => void confirmTask(task)}
                        className="mt-3 text-xs text-[#145369] disabled:opacity-50 dark:text-sky-400"
                      >
                        本地确认
                      </button>
                    )}
                  </article>
                );
              })}
              {visibleTasks.length === 0 && (
                <EmptyState message="当前账期没有申报初始化任务。新增税表后再完成取数与校验。" />
              )}
            </div>
            <OperationalPagination
              page={taskPage}
              onPageChange={setPage}
              onPageSizeChange={(nextPageSize) => {
                setPageSize(nextPageSize);
                setPage(1);
              }}
            />
          </section>
        )}
        <footer className="border-t border-slate-200 px-4 py-3 text-xs leading-5 text-slate-500 dark:border-slate-800 dark:text-slate-400">
          税局 adapter
          仅用于配置和授权信息管理。真实申报、扣款、回执下载及归档，必须经合规授权和人工确认闭环。
        </footer>
      </section>
    </main>
  );
}

function Metric({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: typeof ClipboardList;
  label: string;
  value: string;
  tone: "sky" | "emerald" | "amber" | "rose" | "slate";
}) {
  const colors = {
    sky: "text-sky-700 dark:text-[#67c6df]",
    emerald: "text-emerald-700 dark:text-emerald-300",
    amber: "text-amber-600 dark:text-amber-400",
    rose: "text-rose-600 dark:text-rose-400",
    slate: "text-slate-700 dark:text-slate-200",
  };
  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <span>{label}</span>
        <Icon className="h-4 w-4" />
      </div>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${colors[tone]}`}>
        {value}
      </p>
    </div>
  );
}
