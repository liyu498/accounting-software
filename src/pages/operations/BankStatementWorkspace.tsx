import { confirmAction } from '../../components/ui/ConfirmDialog'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  ClipboardCheck,
  CloudDownload,
  FilePlus2,
  FilePenLine,
  Landmark,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
  type FormEvent,
} from "react";
import { Link, useNavigate } from "react-router-dom";
import { OperationalExportActions } from "../../components/operations/OperationalExportActions";
import { BankLedgerTable, BankTransactionDocument } from "../../components/operations/BankLedgerTable";
import { DocumentDialog } from "../../components/operations/DocumentDialog";
import { WorkspaceRulesButton } from "../../components/operations/WorkspaceRulesButton";
import { BatchImportButton, StructuredBatchImportDialog } from "../../components/operations/StructuredBatchImportDialog";
import { useLedgerRuleBatch } from "../../components/operations/LedgerRuleBatch";
import { RowActionMenu } from "../../components/ui/RowActionMenu";
import { useScopedCollection } from "../../lib/useScopedCollection";
import { validateBankCollection, validateScopedIds } from "../../lib/financialSourceValidation.js";
import { OperationalPagination } from "../../components/operations/OperationalPagination";
import {
  automationApi,
  bankTransactionApi,
  type BankTransaction,
  type ExternalBankSyncItem,
} from "../../lib/api";
import {
  loadBrowserPreviewOpenPeriod,
  previewPeriodLabel,
} from "../../lib/browserPreviewPeriod";
import { invoke, isTauri } from "../../lib/tauri";
import { companyAccountApi, type CompanyAccount } from "../../stores/companyAccountStore";
import type { AccountCode } from "../../stores/accountStore";
import { accountMappingIssue, validateAccountSubjects, validateCompanyAccounts } from "../../lib/companyAccountMapping.js";
import { buildVoucherSourcePath } from "../../lib/voucherSourceWorkflow.js";
import { paginateOperationalRows } from "../../lib/operationalPagination";
import { useCompanyStore } from "../../stores/companyStore";
import { usePeriodStore } from "../../stores/periodStore";

type BankScope = "all" | "income" | "expense" | "unmatched" | "receipt" | "completed";
type BankDraft = {
  companyAccountId: string;
  accountName: string;
  serialNo: string;
  transactionDate: string;
  counterparty: string;
  summary: string;
  incomeAmount: string;
  expenseAmount: string;
  balance: string;
  receiptStatus: string;
};

const emptyDraft: BankDraft = {
  companyAccountId: "",
  accountName: "",
  serialNo: "",
  transactionDate: "",
  counterparty: "",
  summary: "",
  incomeAmount: "",
  expenseAmount: "",
  balance: "",
  receiptStatus: "待上传",
};

const bankScopes: Array<{ id: BankScope; label: string }> = [
  { id: "all", label: "本期流水" },
  { id: "income", label: "收入流水" },
  { id: "expense", label: "支出流水" },
  { id: "unmatched", label: "待匹配" },
];

function formatCurrency(value: number) {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: "CNY",
    minimumFractionDigits: 2,
  }).format(value);
}

function recordStatus(record: BankTransaction) {
  if (record.voucherId || record.status === "已生成凭证") return "已生成凭证";
  if (record.matchResult) return "已匹配";
  return "待匹配";
}

function statusClass(status: string) {
  if (status === "已生成凭证")
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-300";
  if (status === "已匹配")
    return "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-[#67c6df]";
  return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300";
}

function draftFromRecord(record: BankTransaction): BankDraft {
  return {
    companyAccountId: record.companyAccountId || "",
    accountName: record.accountName,
    serialNo: record.serialNo,
    transactionDate: record.transactionDate,
    counterparty: record.counterparty || "",
    summary: record.summary || "",
    incomeAmount: record.incomeAmount ? String(record.incomeAmount) : "",
    expenseAmount: record.expenseAmount ? String(record.expenseAmount) : "",
    balance: record.balance === null ? "" : String(record.balance),
    receiptStatus: record.receiptStatus || "待上传",
  };
}

export function BankStatementWorkspace({ view = 'ledger' }: { view?: 'ledger' | 'bills' }) {
  const navigate = useNavigate();
  const scopes: Array<{ id: BankScope; label: string }> = view === 'bills'
    ? [{ id: 'all', label: '全部账单' }, { id: 'receipt', label: '待补回单' }, { id: 'unmatched', label: '待匹配' }, { id: 'completed', label: '已生成凭证' }]
    : bankScopes;
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId);
  const selectedCompany = useCompanyStore((state) =>
    state.companies.find((company) => company.id === state.selectedCompanyId),
  );
  const companyId = selectedCompanyId || (isTauri ? null : 'browser-preview-company')
  const periods = usePeriodStore((state) => state.periods);
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId);
  const fetchPeriods = usePeriodStore((state) => state.fetchPeriods);
  const currentPeriod = periods.find(
    (candidate) => candidate.id === currentPeriodId && candidate.company_id === companyId,
  );
  const browserPreviewPeriod = isTauri
    ? undefined
    : loadBrowserPreviewOpenPeriod(selectedCompanyId);
  const period =
    previewPeriodLabel(currentPeriod) ||
    previewPeriodLabel(browserPreviewPeriod);
  const [scope, setScope] = useState<BankScope>("all");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingRecord, setEditingRecord] = useState<BankTransaction | null>(
    null,
  );
  const [showEditor, setShowEditor] = useState(false);
  const [draft, setDraft] = useState<BankDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [showStagedBankItems, setShowStagedBankItems] = useState(false);
  const [bankSyncCursor, setBankSyncCursor] = useState<string | undefined>();
  const [syncingBank, setSyncingBank] = useState(false);
  const queryScope = JSON.stringify([companyId, period]);
  const [editorScope, setEditorScope] = useState<string | null>(null);
  const [viewRecord, setViewRecord] = useState<BankTransaction | null>(null);
  const [accountFilter, setAccountFilter] = useState("");

  useEffect(() => {
    if (companyId && !periods.some(row => row.company_id === companyId)) void fetchPeriods(companyId);
  }, [companyId, fetchPeriods, periods]);

  const { rows: records, loading, ready, error: readError, refresh, isCurrent, captureScope } = useScopedCollection<BankTransaction>(queryScope, async () => {
    const result = await bankTransactionApi.getBankTransactions({ companyId, period });
    if (!result.success) throw new Error(result.error || "读取银行流水失败");
    return validateBankCollection(result.data || [], { companyId, period });
  }, Boolean(companyId && period));
  const accountSources = useScopedCollection<{ accounts: CompanyAccount[]; subjects: AccountCode[] }>(queryScope + '-accounts', async () => {
    const accounts = await companyAccountApi.getAll(companyId);
    const subjects = await invoke<AccountCode[]>('get_account_codes', { companyId });
    return [{ accounts: validateCompanyAccounts(accounts, companyId), subjects: validateAccountSubjects(subjects, companyId) }];
  }, Boolean(companyId && period));
  const availableAccounts = (accountSources.rows[0]?.accounts || []).filter(row => row.status === '启用' && row.account_type === '银行账户' && !accountMappingIssue(row, accountSources.rows[0]!.accounts, accountSources.rows[0]!.subjects));
  const { rows: stagedBankItems, ready: stagedReady, error: stagedError, refresh: refreshStagedBankItems } = useScopedCollection<ExternalBankSyncItem>(queryScope + "-staging", async () => {
    const result = await automationApi.getExternalBankSyncItems({ companyId, reviewStatus: "pending_review" });
    if (!result.success) throw new Error(result.error || "读取银行待复核失败");
    return validateScopedIds(result.data || [], companyId);
  }, Boolean(companyId && period));
  const writable = ready && currentPeriod?.status === "open";
  const [batchScope, setBatchScope] = useState<ReturnType<typeof captureScope> | null>(null);
  const closeBatch = useCallback(() => setBatchScope(null), []);
  const existingSerials = useMemo(() => records.map(record => record.serialNo), [records]);
  useEffect(() => {
    setShowEditor(false); setEditingRecord(null); setViewRecord(null); setPage(1); setNotice(null);
    setAccountFilter(""); setSaving(false); setBankSyncCursor(undefined); setShowStagedBankItems(false); setSyncingBank(false);
  }, [queryScope]);

  const syncBankStatement = async () => {
    const expected = captureScope();
    if (!writable || !period) {
      setNotice("请先选择账套和开放账期，再同步银行流水。");
      return;
    }
    if (!isTauri) {
      setNotice("真实银行流水同步仅支持桌面版；浏览器预览不会连接网银、生成流水或发起付款。");
      return;
    }
    const authorizations = await automationApi.getAdapterAuthorizations({
      companyId,
      adapterType: "bank",
    });
    if (!isCurrent(expected)) return;
    const authorization = authorizations.success
      ? authorizations.data?.find(
          (item) =>
            item.authStatus === "authorized" &&
            /bank_statement_sync|bank|流水|银行/i.test(item.capabilityScope || ""),
        )
      : undefined;
    if (!authorization) {
      setNotice("没有已验证且具备流水同步能力的银行渠道，请先到“设置 > 授权中心”配置并验证。");
      return;
    }
    const confirmed = await confirmAction(`确认通过已验证渠道“${authorization.adapterCode}”同步 ${period} 银行流水？外部数据只进入待复核区，不会直接生成正式流水、凭证或发起付款。`);
    if (!confirmed || !isCurrent(expected)) return;
    setSyncingBank(true);
    const result = await automationApi.syncExternalBankStatement({
      companyId,
      authorizationId: authorization.id,
      period,
      sourceCursor: bankSyncCursor,
      syncConfirmed: true,
    });
    if (!isCurrent(expected)) return;
    setSyncingBank(false);
    if (!result.success || !result.data) {
      setNotice(`同步银行流水失败：${result.error || "未知错误"}`);
      return;
    }
    setBankSyncCursor(result.data.nextCursor || undefined);
    setShowStagedBankItems(true);
    setNotice(
      `银行流水同步完成：待复核 ${result.data.stagedCount} 笔，重复 ${result.data.duplicateCount} 笔；未生成凭证或发起付款。`,
    );
    await refreshStagedBankItems();
  };

  const reviewStagedBankItem = async (
    item: ExternalBankSyncItem,
    action: "import" | "reject",
  ) => {
    if (!writable || !stagedReady) return;
    const expected = captureScope();
    const confirmed = await confirmAction(action === "import"
        ? `确认将 ${item.transactionDate} 的 ${item.direction === "income" ? "收入" : "支出"} ${formatCurrency(item.amount)} 导入本地流水？不会自动生成凭证或发起付款。`
        : `确认驳回外部流水 ${item.externalTransactionId}？`);
    if (!confirmed || !isCurrent(expected)) return;
    const result =
      action === "import"
        ? await automationApi.importExternalBankSyncItem({
            companyId,
            itemId: item.id,
            reviewConfirmed: true,
            reviewNote: "银行流水工作台人工复核导入",
          })
        : await automationApi.rejectExternalBankSyncItem({
            companyId,
            itemId: item.id,
            reviewConfirmed: true,
            reviewNote: "银行流水工作台人工复核驳回",
          });
    if (!isCurrent(expected)) return;
    if (!result.success) {
      setNotice(`${action === "import" ? "导入" : "驳回"}银行流水失败：${result.error || "未知错误"}`);
      return;
    }
    setNotice(
      action === "import"
        ? `外部流水 ${item.externalTransactionId} 已导入待处理台账；未生成凭证或发起付款。`
        : `外部流水 ${item.externalTransactionId} 已驳回并留痕。`,
    );
    await Promise.all([refresh(), refreshStagedBankItems()]);
  };

  const filteredRecords = useMemo(() => {
    const normalizedKeyword = keyword.trim().toLowerCase();
    return records.filter((record) => {
      const inScope =
        scope === "all" ||
        (scope === "income" && record.incomeAmount > 0) ||
        (scope === "expense" && record.expenseAmount > 0) ||
        (scope === "unmatched" && !record.voucherId && !record.matchResult && record.status !== '已生成凭证') ||
        (scope === "receipt" && (!record.receiptStatus || ['待上传', '待补回单'].includes(record.receiptStatus))) ||
        (scope === "completed" && (Boolean(record.voucherId) || record.status === '已生成凭证'));
      const content = [
        record.serialNo,
        record.accountName,
        record.counterparty,
        record.summary,
        record.matchResult,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return (
        inScope && (!accountFilter || (record.companyAccountId ? record.companyAccountId === accountFilter : 'legacy:' + record.accountName === accountFilter)) && (!normalizedKeyword || content.includes(normalizedKeyword))
      );
    });
  }, [accountFilter, keyword, records, scope]);
  const pagination = useMemo(
    () => paginateOperationalRows(filteredRecords, page, pageSize),
    [filteredRecords, page, pageSize],
  );
  const ruleBatch = useLedgerRuleBatch({
    mode: 'bank_transaction', scope: { companyId: selectedCompanyId || '', periodId: currentPeriod?.id || '', period, endDate: currentPeriod?.end_date || '' },
    rows: pagination.rows, enabled: Boolean(selectedCompanyId && writable && !saving),
    selectionKey: JSON.stringify([queryScope, view, scope, page, pageSize, accountFilter, keyword]), onNotice: setNotice, refresh,
  });

  const metrics = useMemo(
    () => ({
      income: records.reduce((total, record) => total + record.incomeAmount, 0),
      expense: records.reduce(
        (total, record) => total + record.expenseAmount,
        0,
      ),
      unmatched: records.filter((record) => !record.voucherId && !record.matchResult && record.status !== '已生成凭证').length,
      missingReceipt: records.filter(
        (record) => !record.receiptStatus || ['待上传', '待补回单'].includes(record.receiptStatus),
      ).length,
    }),
    [records],
  );

  const openCreate = () => {
    if (!writable || !accountSources.ready) return;
    setEditorScope(queryScope); setNotice(null);
    setEditingRecord(null);
    setDraft({ ...emptyDraft, transactionDate: period + '-01' });
    setShowEditor(true);
  };

  const openEdit = (record: BankTransaction) => {
    if (!writable || !accountSources.ready || record.voucherId || record.status === '已生成凭证') return;
    setEditorScope(queryScope); setNotice(null);
    setEditingRecord(record);
    const account = availableAccounts.find(row => row.id === record.companyAccountId);
    setDraft({ ...draftFromRecord(record), companyAccountId: account?.id || '', accountName: account?.account_name || record.accountName });
    setShowEditor(true);
  };

  const saveRecord = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!writable || !accountSources.ready || editorScope !== queryScope || saving) {
      setNotice("当前账期不可写，请重新查询后再维护银行流水。");
      return;
    }
    const incomeAmount = Number(draft.incomeAmount || 0);
    const expenseAmount = Number(draft.expenseAmount || 0);
    const balance =
      draft.balance.trim() === "" ? undefined : Number(draft.balance);
    const account = availableAccounts.find(row => row.id === draft.companyAccountId);
    if (
      !account ||
      !draft.accountName.trim() ||
      !draft.serialNo.trim() ||
      !draft.transactionDate ||
      !Number.isFinite(incomeAmount) ||
      !Number.isFinite(expenseAmount) ||
      incomeAmount < 0 ||
      expenseAmount < 0 ||
      (incomeAmount <= 0 && expenseAmount <= 0) ||
      (incomeAmount > 0 && expenseAmount > 0) ||
      (balance !== undefined && (!Number.isFinite(balance) || balance < 0))
    ) {
      setNotice(
        "请填写账户、流水号、日期和一项有效收支金额；收入与支出只能选择一项。",
      );
      return;
    }

    const expected = captureScope();
    setSaving(true);
    const input = {
      companyId,
      companyAccountId: account.id,
      accountName: account.account_name,
      serialNo: draft.serialNo.trim(),
      transactionDate: draft.transactionDate,
      counterparty: draft.counterparty.trim() || undefined,
      summary: draft.summary.trim() || undefined,
      incomeAmount,
      expenseAmount,
      balance,
      receiptStatus: draft.receiptStatus,
    };
    const result = editingRecord
      ? await bankTransactionApi.updateBankTransaction({
          ...input,
          id: editingRecord.id,
        })
      : await bankTransactionApi.createBankTransaction({ ...input, period });
    if (!isCurrent(expected)) return;
    setSaving(false);
    if (!result.success) {
      setNotice(
        `${editingRecord ? "更新" : "新增"}银行流水失败：${result.error || "未知错误"}`,
      );
      return;
    }
    setShowEditor(false);
    setNotice(
      editingRecord
        ? "银行流水已更新。"
        : "银行流水已登记，待匹配凭证或建立对账记录。",
    );
    await refresh();
  };

  const actions = (record: BankTransaction) => (
    <div className="flex flex-wrap justify-end gap-1">
      <button
        type="button"
        disabled={!ready || (!record.voucherId && !writable)}
        title={record.voucherId ? "查看凭证" : "生成凭证"} aria-label={record.voucherId ? "查看凭证" : "生成凭证"} onClick={() =>
          navigate(
            record.voucherId
              ? `/vouchers/detail/${record.voucherId}`
              : buildVoucherSourcePath({
                  kind: "bank_transaction",
                  id: record.id,
                }),
          )
        }
        className="inline-flex h-7 w-7 items-center justify-center border border-[#b7d5df] text-xs text-[#145369] hover:bg-[#e9f3f6] dark:border-[#265363] dark:text-[#67c6df] dark:hover:bg-[#132b36]"
      >
        <FilePlus2 className="h-3.5 w-3.5" /></button>
      <button
        type="button"
        disabled={!writable || !accountSources.ready || Boolean(record.voucherId) || record.status === "已生成凭证"}
        title="编辑" aria-label="编辑" onClick={() => openEdit(record)}
        className="inline-flex h-7 w-7 items-center justify-center border border-slate-300 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <FilePenLine className="h-3.5 w-3.5" /></button>
      <RowActionMenu label={`流水 ${record.serialNo} 更多操作`} items={[{ id: 'reconcile', label: '建立对账', disabled: !writable, onClick: () => navigate('/bank/reconciliation') }]} />
    </div>
  );

  return (
    <main className="min-w-0 text-slate-900 dark:text-slate-100">
      <section
        className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23]"
        data-operational-export-root
      >
        <header className="flex flex-col gap-2 border-b border-slate-200 px-3 py-1.5 dark:border-[#26303d] lg:flex-row lg:items-center lg:justify-between">
          <div className="shrink-0">
            <div className="flex items-center gap-2">
              <Landmark className="h-4 w-4 text-[#145369] dark:text-[#67c6df]" />
              <h1 className="whitespace-nowrap text-base font-semibold">{view === 'bills' ? '账单一览' : '银行流水'}</h1>
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap gap-2 lg:justify-end">
            <button
              type="button"
              onClick={() => navigate("/ai/suggestions")}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:border-[#67c6df] dark:hover:text-[#67c6df]"
            >
              <Bot className="h-3.5 w-3.5" />
              AI 建议
            </button>
            <button
              type="button"
              onClick={() => void syncBankStatement()}
              disabled={!writable || syncingBank}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:border-[#145369] hover:text-[#145369] disabled:opacity-60 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200"
            >
              <CloudDownload className="h-3.5 w-3.5" />
              {syncingBank ? "同步中..." : bankSyncCursor ? "继续同步银行流水" : "同步银行流水"}
            </button>
            <button
              type="button"
              onClick={() => setShowStagedBankItems((value) => !value)}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-amber-300 bg-amber-50/70 px-2.5 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300"
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              银行待复核 {stagedBankItems.length}
            </button>
            <WorkspaceRulesButton>
              <p>同步记录复核后才登记为正式流水。</p>
              <p><Link to="/settings/bill-rules" className="text-[#145369] underline dark:text-[#67c6df]">流水匹配规则</Link><Link to="/settings/audit-log" className="ml-4 text-[#145369] underline dark:text-[#67c6df]">系统操作日志</Link></p>
            </WorkspaceRulesButton>
            <OperationalExportActions sourceResource="bank"
              title={view === 'bills' ? '银行账单清单' : '银行流水清单'}
              companyName={selectedCompany?.name}
              periodLabel={period || undefined}
              disabled={!ready}
              exportHeaders={[
                "交易日期",
                "流水号",
                "账户",
                "对方",
                "摘要",
                "收入",
                "支出",
                "银行余额",
                "回单",
                "匹配状态",
              ]}
              exportRows={filteredRecords.map((record) => [
                record.transactionDate,
                record.serialNo,
                record.accountName,
                record.counterparty || "待补对方",
                record.summary || "未填写摘要",
                record.incomeAmount,
                record.expenseAmount,
                record.balance ?? "未提供",
                record.receiptStatus || "待上传",
                recordStatus(record),
              ])}
              onNotice={setNotice}
            />
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </button>
            <BatchImportButton
              disabled={!selectedCompanyId || !writable || !accountSources.ready || availableAccounts.length === 0}
              title={accountSources.ready && !availableAccounts.length ? '请先在设置 > 企业账户启用并映射银行账户' : undefined}
              onClick={() => setBatchScope(captureScope())}
            />
            {ruleBatch.controls}
            <button
              type="button"
              onClick={openCreate}
              disabled={!writable || !accountSources.ready || availableAccounts.length === 0}
              className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-[#1e738e] dark:hover:bg-[#2487a6]"
            >
              <Plus className="h-3.5 w-3.5" />
              {view === 'bills' ? '登记账单' : '登记流水'}
            </button>
          </div>
        </header>
        {ready && <dl className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-slate-200 px-3 py-1 text-xs dark:border-[#26303d]">
          <Metric
            label="本期收入"
            value={formatCurrency(metrics.income)}
            icon={ArrowDownLeft}
            tone="text-emerald-700 dark:text-emerald-400"
          />
          <Metric
            label="本期支出"
            value={formatCurrency(metrics.expense)}
            icon={ArrowUpRight}
            tone="text-amber-700 dark:text-amber-400"
          />
          <Metric
            label="待匹配"
            value={`${metrics.unmatched} 笔`}
            icon={Waypoints}
            tone="text-[#145369] dark:text-[#67c6df]"
          />
          <Metric
            label="待补回单"
            value={`${metrics.missingReceipt} 笔`}
            icon={ReceiptText}
            tone={
              metrics.missingReceipt
                ? "text-rose-700 dark:text-rose-400"
                : undefined
            }
          />
        </dl>}
        <div className="grid gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-[#26303d] xl:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="inline-flex w-fit flex-wrap rounded-md border border-slate-200 bg-slate-50 p-0.5 dark:border-[#344254] dark:bg-[#0e131a]">
            {scopes.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setScope(item.id);
                  setPage(1);
                }}
                className={`h-7 rounded px-2.5 text-xs font-medium ${scope === item.id ? "bg-white text-[#145369] dark:bg-[#141b23] dark:text-[#67c6df]" : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"}`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <label className="relative block">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="search" aria-label="搜索银行流水"
              value={keyword}
              onChange={(event) => {
                setKeyword(event.target.value);
                setPage(1);
              }}
              placeholder="搜索流水号、账户、对方或摘要"
              className="h-8 w-full rounded-md border border-slate-300 bg-white pl-8 pr-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
            />
          </label>
        </div>
        {readError && <p role="alert" className="p-4 text-xs text-red-700 dark:text-red-300">读取银行流水失败：{readError}</p>}
        {notice && (
          <div className="border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/30 dark:text-sky-200">
            {notice}
          </div>
        )}
        {showStagedBankItems && (
          <section
            className="border-b border-amber-200 bg-amber-50/40 p-3 dark:border-amber-900/70 dark:bg-amber-950/10"
            aria-label="银行待复核流水"
          >
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">银行待复核</h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  逐笔核对账号、日期、方向、金额和交易参考后再导入；导入后仍为待处理流水。
                </p>
              </div>
              <button type="button" onClick={() => setShowStagedBankItems(false)} className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100">收起</button>
            </div>
            {stagedError ? <p role="alert" className="py-3 text-xs text-red-700 dark:text-red-300">{stagedError}<button type="button" onClick={() => void refreshStagedBankItems()} className="ml-3 underline">重试待复核</button></p> : !stagedReady ? <p className="py-3 text-xs">正在读取待复核流水...</p> : stagedBankItems.length === 0 ? (
              <p className="border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">当前没有待复核的银行流水。</p>
            ) : (
              <div className="grid gap-2 xl:grid-cols-2">
                {stagedBankItems.map((item) => (
                  <article key={item.id} className="rounded-lg border border-slate-200 bg-white p-3 text-xs dark:border-[#26303d] dark:bg-[#141b23]">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900 dark:text-slate-100">{item.transactionDate} · {item.direction === "income" ? "收入" : "支出"} · {formatCurrency(item.amount)}</p>
                        <p className="mt-1 truncate text-slate-500 dark:text-slate-400">{item.accountMask} · {item.counterpartyName || "未返回对方名称"}</p>
                        <p className="mt-1 truncate text-slate-500 dark:text-slate-400">{item.bankReference || item.externalTransactionId} · {item.summary || "无摘要"}</p>
                      </div>
                      <span className="shrink-0 border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300">待复核</span>
                    </div>
                    <div className="mt-3 flex flex-wrap justify-end gap-2">
                      <button type="button" onClick={() => void reviewStagedBankItem(item, "reject")} className="h-7 border border-slate-300 px-2 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">驳回</button>
                      <button type="button" onClick={() => void reviewStagedBankItem(item, "import")} className="h-7 rounded-md bg-[#145369] px-2 text-xs font-medium text-white hover:bg-[#0f4052]">复核并导入</button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}
        {!companyId && (
          <Placeholder message="请选择账套后查看或维护银行流水。" />
        )}
        {companyId && !period && (
          <Placeholder message="请选择账期后读取本期银行流水。" />
        )}
        {companyId && period && loading && (
          <Placeholder message="正在读取银行流水..." />
        )}
        {ready && (
          <>
            <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-3 py-2 text-xs dark:border-[#26303d]"><select aria-label="银行账户筛选" value={accountFilter} onChange={event => { setAccountFilter(event.target.value); setPage(1); }} className="h-8 max-w-full border border-slate-300 bg-transparent px-2 dark:border-[#2e3a4a]"><option value="">全部账户</option>{[...new Map(records.map(row => [row.companyAccountId || 'legacy:' + row.accountName, row])).entries()].map(([id, row]) => { const account = accountSources.rows[0]?.accounts.find(account => account.id === id); return <option key={id} value={id}>{row.accountName} · {account ? '尾号 ' + account.account_number.slice(-4) : row.companyAccountId || '未关联'}</option>; })}</select><span className="ml-auto">单位：元</span></div>
            {accountSources.error && <p role="alert" className="px-3 py-2 text-xs">账户或科目读取失败，暂不可维护流水：{accountSources.error}<button type="button" onClick={() => void accountSources.refresh()} className="ml-2 underline">重试账户</button></p>}
            {accountSources.ready && !availableAccounts.length && <p className="px-3 py-2 text-xs">尚无已关联独立明细科目的启用银行账户。<Link to="/settings/accounts" className="ml-2 underline">前往设置 &gt; 企业账户</Link></p>}
            <BankLedgerTable rows={pagination.rows} selection={ruleBatch.selection} actions={actions} onView={setViewRecord} />
            {filteredRecords.length === 0 && (
              <Placeholder message="当前筛选没有银行流水。" />
            )}
            <OperationalPagination
              page={pagination}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          </>
        )}
      </section>
      {viewRecord && viewRecord.companyId === companyId && viewRecord.period === period && <BankTransactionDocument row={viewRecord} onClose={() => setViewRecord(null)} />}
      {ruleBatch.dialog}
      {batchScope && selectedCompanyId && currentPeriod && isCurrent(batchScope) && <StructuredBatchImportDialog
        mode="bank_transaction" companyId={selectedCompanyId} periodId={currentPeriod.id} periodLabel={period}
        accounts={availableAccounts} existingSerials={existingSerials}
        isCurrent={() => writable && accountSources.ready && isCurrent(batchScope)} onClose={closeBatch}
        onComplete={message => { closeBatch(); setNotice(message); void refresh() }}
      />}
      {showEditor && editorScope === queryScope && (
        <BankTransactionEditor
          draft={draft}
          editing={Boolean(editingRecord)}
          saving={saving}
          notice={notice}
          accounts={availableAccounts}
          originalAccount={editingRecord?.accountName}
          onChange={setDraft}
          onClose={() => setShowEditor(false)}
          onSubmit={saveRecord}
        />
      )}
    </main>
  );
}

function Metric({ label, value, icon: Icon, tone = "text-slate-900 dark:text-slate-100" }: { label: string; value: string; icon: LucideIcon; tone?: string }) {
  return <div className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5"><dt className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400"><Icon className="h-3.5 w-3.5" />{label}</dt><dd className={'break-words font-semibold tabular-nums ' + tone}>{value}</dd></div>;
}
function Placeholder({ message }: { message: string }) {
  return (
    <div className="p-7 text-center text-sm text-slate-500 dark:text-slate-400">
      {message}
    </div>
  );
}
function BankTransactionEditor({ draft, editing, saving, notice, accounts, originalAccount, onChange, onClose, onSubmit }: { draft: BankDraft; editing: boolean; saving: boolean; notice: string | null; accounts: CompanyAccount[]; originalAccount?: string; onChange: (draft: BankDraft) => void; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const initial = useRef(JSON.stringify(draft));
  const [direction, setDirection] = useState<'income' | 'expense'>(draft.expenseAmount ? 'expense' : 'income');
  const close = async () => { if (!saving && (initial.current === JSON.stringify(draft) || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: "放弃尚未保存的流水修改？" }))) onClose(); };
  const chooseDirection = (next: 'income' | 'expense') => {
    const amount = draft.incomeAmount || draft.expenseAmount;
    setDirection(next);
    onChange({ ...draft, incomeAmount: next === 'income' ? amount : '', expenseAmount: next === 'expense' ? amount : '' });
  };
  const fields: Array<{ key: keyof BankDraft; label: string; type?: string; required?: boolean }> = [{ key: 'serialNo', label: '流水号', required: true }, { key: 'transactionDate', label: '交易日期', type: 'date', required: true }, { key: 'counterparty', label: '对方户名' }, { key: 'balance', label: '银行余额', type: 'number' }];
  const inputClass = 'h-8 min-w-0 border border-slate-300 bg-transparent px-2 text-sm dark:border-[#2e3a4a]';
  return <DocumentDialog title={editing ? '编辑银行流水' : '登记银行流水'} label="银行流水编辑" onClose={() => void close()} busy={saving} width="max-w-3xl">
    <form onSubmit={onSubmit}>
      {notice && <p role="alert" className="px-4 py-2 text-xs">{notice}</p>}
      <fieldset disabled={saving} className="grid min-w-0 gap-3 p-4 text-xs sm:grid-cols-2">
        <label className="grid min-w-0 gap-1 sm:col-span-2">银行账户<select aria-label="银行账户" required value={draft.companyAccountId} onChange={event => { const account = accounts.find(row => row.id === event.target.value); onChange({ ...draft, companyAccountId: account?.id || '', accountName: account?.account_name || '' }); }} className={inputClass}><option value="">请选择银行账户</option>{accounts.map(row => <option key={row.id} value={row.id}>{row.account_name} · 尾号 {row.account_number.slice(-4)} · {row.subject_code}</option>)}</select>{originalAccount && !draft.companyAccountId && <span className="break-words text-slate-600 dark:text-slate-400">原账户：{originalAccount}（待明确关联）</span>}</label>
        <div role="group" aria-label="收支方向" className="flex items-center gap-2 sm:col-span-2"><span>收支方向</span>{(['income', 'expense'] as const).map(value => <button key={value} type="button" aria-pressed={direction === value} onClick={() => chooseDirection(value)} className={'h-8 rounded-md border px-3 ' + (direction === value ? 'border-[#145369] bg-[#145369] text-white' : 'border-slate-300 dark:border-[#2d3a4b]')}>{value === 'income' ? '收入' : '支出'}</button>)}</div>
        <label className="grid min-w-0 gap-1">交易金额 *<input aria-label="交易金额" required type="number" min="0.01" step="0.01" value={direction === 'income' ? draft.incomeAmount : draft.expenseAmount} onChange={event => onChange({ ...draft, incomeAmount: direction === 'income' ? event.target.value : '', expenseAmount: direction === 'expense' ? event.target.value : '' })} className={inputClass} /></label>
        {fields.map(field => <label key={field.key} className="grid min-w-0 gap-1">{field.label}{field.required ? ' *' : ''}<input required={field.required} type={field.type || 'text'} min={field.type === 'number' ? '0' : undefined} step={field.type === 'number' ? '0.01' : undefined} value={draft[field.key]} onChange={event => onChange({ ...draft, [field.key]: event.target.value })} className={inputClass} /></label>)}
        <label className="grid min-w-0 gap-1">回单标记<select value={draft.receiptStatus} onChange={event => onChange({ ...draft, receiptStatus: event.target.value })} className={inputClass}>{[...new Set(['待上传', '已上传', '无需回单', draft.receiptStatus])].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label className="grid min-w-0 gap-1 sm:col-span-2">交易摘要<input value={draft.summary} onChange={event => onChange({ ...draft, summary: event.target.value })} className={inputClass} /></label>
      </fieldset>
      <footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-[#26303d]"><button type="button" disabled={saving} onClick={() => void close()} className="h-8 rounded-md border border-slate-300 px-3 text-xs hover:bg-slate-50 dark:border-[#2d3a4b] dark:hover:bg-[#222c3a]">取消</button><button type="submit" disabled={saving} className="h-8 rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-60">{saving ? '保存中...' : editing ? '保存修改' : '登记流水'}</button></footer>
    </form>
  </DocumentDialog>;
}
