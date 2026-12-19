import { confirmAction } from '../../components/ui/ConfirmDialog'
import {
  ArrowLeft,
  BookTemplate,
  Calculator,
  Keyboard,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FilePlus2,
  Landmark,
  Paperclip,
  Plus,
  RefreshCw,
  Save,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { VoucherAmountCell } from "../../components/operations/VoucherAmountCell";
import { VoucherSheetTable } from "../../components/operations/VoucherSheetTable";
import { VoucherAccountCombobox } from "../../components/operations/VoucherAccountCombobox";
import { VoucherReferencePanel } from "../../components/operations/VoucherReferencePanel";
import { balanceVoucherEntry, evaluateVoucherAmount, negateVoucherAmount, voucherEntryTotals } from "../../lib/voucherAmountExpression.js";
import { clearWorkspaceDraft, closeWorkspace, readWorkspaceDraft, saveWorkspaceDraft, workspaceKey, workspacePath, workspaceScope } from "../../lib/workspaceSession.js";
import { useAuthStore } from "../../stores/authStore";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  automationApi,
  accountTransferApi,
  bankTransactionApi,
  businessOrderApi,
  costCarryoverApi,
  documentRecordApi,
  fixedAssetApi,
  invoiceApi,
  payrollApi,
  socialSecurityApi,
  type AccountTransfer,
  type AutomationJob,
  type BankTransaction,
  type BusinessOrder,
  type CostCarryoverRecord,
  type DocumentRecord,
  type DepreciationBatch,
  type FixedAssetDepreciationLine,
  type Invoice,
  type PayrollRecord,
  type SocialSecurityRecord,
} from "../../lib/api";
import { buildAiVoucherSuggestionPrefill } from "../../lib/aiVoucherSuggestionWorkflow.js";
import { buildBankVoucherPrefill } from "../../lib/bankVoucherWorkflow.js";
import { companyAccountApi } from "../../stores/companyAccountStore";
import {
  buildBusinessVoucherPrefill,
  loadBrowserBusinessVoucherSource,
} from "../../lib/businessVoucherSourceWorkflow.js";
import {
  loadBrowserPreviewBusinessTags,
  loadBrowserPreviewVoucherTagIds,
  replaceBrowserPreviewVoucherTags,
} from "../../lib/browserPreviewBusinessTags.js";
import {
  createBrowserPreviewVoucherTemplate,
  createBrowserPreviewVoucherTemplateType,
  loadBrowserPreviewVoucherTemplates,
  loadBrowserPreviewVoucherTemplateTypes,
} from "../../lib/browserPreviewVoucherTemplates.js";
import { invoke, isTauri } from "../../lib/tauri";
import {registerAttachmentFiles} from '../../lib/attachmentOriginals';
import {MAX_ATTACHMENT_BYTES,prepareAttachmentFiles} from '../../lib/attachmentOriginalWorkflow.js';
import {VoucherElectronicAttachments} from '../../components/operations/VoucherElectronicAttachments';
import { updateForeignCurrencyDraft, validateForeignCurrencyEntry } from "../../lib/foreignCurrencyAmount.js";
import { readTemplateReferences, readTemplateSettings, templateSettingsInput } from "../../lib/templateSettingsWorkflow.js";
import {
  formatLocalFileSize,
} from "../../lib/localFileRegistry";
import {
  createNextVoucherDraft,
  getMissingRequiredAuxiliaryCategories,
  padVoucherEntryRows,
  hydrateAuxiliarySelections,
  resolveVoucherSubmitIntent,
  serializeAuxiliarySelections,
  toChineseCurrencyUppercase,
} from "../../lib/voucherEntryWorkflow.js";
import {
  buildInvoiceVoucherPrefill,
  canCreateVoucherFromInvoice,
  parseVoucherSourceSearch,
} from "../../lib/voucherSourceWorkflow.js";
import {
  applyVoucherTemplateToDraft,
  createVoucherTemplateEntries,
} from "../../lib/voucherTemplateWorkflow.js";
import {
  getSelectableVoucherTags,
  toggleVoucherTagId,
} from "../../lib/voucherTagWorkflow.js";
import { useAccountStore } from "../../stores/accountStore";
import {
  useAuxiliaryStore,
  type AccountAuxiliarySetup,
} from "../../stores/auxiliaryStore";
import {
  useBusinessTagStore,
  type BusinessTag,
} from "../../stores/businessTagStore";
import { useCompanyStore } from "../../stores/companyStore";
import { useCurrencyStore } from "../../stores/currencyStore";
import { usePeriodStore, type TrialBalanceResult } from "../../stores/periodStore";
import {
  useTemplateStore,
  type VoucherTemplateType,
  type VoucherTemplateWithEntries,
} from "../../stores/templateStore";
import { useVoucherStore, type Voucher } from "../../stores/voucherStore";

type EntryDraft = {
  accountCode: string;
  accountName: string;
  direction: "debit" | "credit";
  amount: string;
  summary: string;
  auxiliaryType: string;
  auxiliaryId: string;
  auxiliarySelections?: Record<string, string>;
  docNumber: string;
  quantity: string;
  unitPrice: string;
  unit: string;
  currencyId: string;
  exchangeRate: string;
  originalAmount?: string;
};
type VoucherDraft = {
  voucherDate: string;
  voucherNumber: string;
  summary: string;
  referenceNumber: string;
  attachmentCount: string;
  voucherWordId: string;
  entries: EntryDraft[];
};
type BusinessVoucherSourceKind =
  | "document_record"
  | "business_order"
  | "account_transfer"
  | "cost_carryover"
  | "payroll_batch"
  | "social_security_batch"
  | "depreciation_batch";
type PayrollBatchSource = {
  id: string;
  companyId: string;
  period: string;
  voucherDate: string;
  voucherId: string | null;
  voucherNumber: string | null;
  status: string;
  records: PayrollRecord[];
};
type SocialSecurityBatchSource = {
  id: string;
  companyId: string;
  period: string;
  voucherDate: string;
  voucherId: string | null;
  voucherNumber: string | null;
  status: string;
  records: SocialSecurityRecord[];
};
type DepreciationBatchSource = {
  id: string;
  companyId: string;
  period: string;
  voucherDate: string;
  voucherId: string | null;
  voucherNumber: string | null;
  status: string;
  records: FixedAssetDepreciationLine[];
  batch: DepreciationBatch | null;
};
type BusinessVoucherSourceRecord =
  | DocumentRecord
  | BusinessOrder
  | AccountTransfer
  | CostCarryoverRecord
  | PayrollBatchSource
  | SocialSecurityBatchSource
  | DepreciationBatchSource;
type BusinessVoucherSource = {
  kind: BusinessVoucherSourceKind;
  record: BusinessVoucherSourceRecord;
};

const emptyEntries = (): EntryDraft[] => [
  {
    accountCode: "",
    accountName: "",
    direction: "debit",
    amount: "",
    summary: "",
    auxiliaryType: "",
    auxiliaryId: "",
    auxiliarySelections: {},
    docNumber: "",
    quantity: "",
    unitPrice: "",
    unit: "",
    currencyId: "",
    exchangeRate: "",
  },
  {
    accountCode: "",
    accountName: "",
    direction: "credit",
    amount: "",
    summary: "",
    auxiliaryType: "",
    auxiliaryId: "",
    auxiliarySelections: {},
    docNumber: "",
    quantity: "",
    unitPrice: "",
    unit: "",
    currencyId: "",
    exchangeRate: "",
  },
];

function emptyDraft(): VoucherDraft {
  return {
    voucherDate: "",
    voucherNumber: "",
    summary: "",
    referenceNumber: "",
    attachmentCount: "0",
    voucherWordId: "",
    entries: emptyEntries(),
  };
}

function currency(value: number) {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: "CNY",
    minimumFractionDigits: 2,
  }).format(value);
}

function formatAuditTime(value: string | null) {
  if (!value) return "未记录";
  const date = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("zh-CN", { hour12: false });
}

function optionalNumber(value?: string) {
  if (!value?.trim()) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function businessSourcePresentation(source: BusinessVoucherSource) {
  const { kind, record } = source;
  if (kind === "document_record") {
    const item = record as DocumentRecord;
    return {
      title: `业务单据 ${item.documentCode}`,
      detail: `${item.businessDate} · ${item.businessType} · ${item.partner || "往来单位待补"}`,
      amount: item.amount,
    };
  }
  if (kind === "business_order") {
    const item = record as BusinessOrder;
    return {
      title: `${item.orderType === "sales" ? "销售" : "采购"}订单 ${item.orderNo}`,
      detail: `${item.businessDate} · ${item.counterparty} · ${item.goodsName}`,
      amount: item.amount,
    };
  }
  if (kind === "cost_carryover") {
    const item = record as CostCarryoverRecord;
    return {
      title: `成本结转 ${item.batchNo}`,
      detail: `${item.carryoverDate} · ${item.inventoryName} · ${item.valuationMethod}`,
      amount: item.costAmount,
    };
  }
  if (kind === "payroll_batch") {
    const item = record as PayrollBatchSource;
    return {
      title: `${item.period} 工资批次`,
      detail: `${item.records.length} 人 · 应发工资汇总`,
      amount: item.records.reduce(
        (total, row) => total + row.baseSalary + row.bonus,
        0,
      ),
    };
  }
  if (kind === "social_security_batch") {
    const item = record as SocialSecurityBatchSource;
    return {
      title: `${item.period} 社保公积金批次`,
      detail: `${item.records.length} 人 · 单位缴费汇总`,
      amount: item.records.reduce(
        (total, row) => total + row.companyAmount + row.fundAmount,
        0,
      ),
    };
  }
  if (kind === "depreciation_batch") {
    const item = record as DepreciationBatchSource;
    return {
      title: `${item.period} 固定资产折旧批次`,
      detail: `${item.records.length} 项资产 · 已计算并待复核`,
      amount: item.records.reduce(
        (total, row) => total + row.depreciationAmount,
        0,
      ),
    };
  }
  const item = record as AccountTransfer;
  return {
    title: `账户转账 ${item.serialNo || item.id}`,
    detail: `${item.transferDate} · ${item.fromAccount} 至 ${item.toAccount}`,
    amount: item.amount + item.fee,
  };
}

function voucherEntryPayload(entry: EntryDraft & { amount: number }) {
  const auxiliaryItems = serializeAuxiliarySelections(
    entry.auxiliarySelections ||
      hydrateAuxiliarySelections({
        auxiliary_type: entry.auxiliaryType,
        auxiliary_id: entry.auxiliaryId,
      }),
  );
  const firstAuxiliary = auxiliaryItems[0];
  return {
    account_code: entry.accountCode,
    account_name: entry.accountName,
    direction: entry.direction,
    amount: entry.amount,
    summary: entry.summary.trim() || undefined,
    auxiliary_type:
      firstAuxiliary?.auxiliary_category_id || entry.auxiliaryType || undefined,
    auxiliary_id:
      firstAuxiliary?.auxiliary_item_id || entry.auxiliaryId || undefined,
    auxiliary_items: auxiliaryItems.length ? auxiliaryItems : undefined,
    doc_number: entry.docNumber.trim() || undefined,
    quantity: optionalNumber(entry.quantity),
    unit_price: optionalNumber(entry.unitPrice),
    unit: entry.unit.trim() || undefined,
    currency_id: entry.currencyId || undefined,
    exchange_rate: optionalNumber(entry.exchangeRate),
    original_amount: optionalNumber(entry.originalAmount),
  };
}

const voucherKeys = [['Enter / Tab', '下一格'], ['=', '补平'], ['Space', '换向'], ['//', '复制摘要'], ['~', '红字'], ['⌘ / Ctrl+S', '保存'], ['F12', '保存并新增']];

function tagColorClassName(colorName: string, selected: boolean) {
  if (!selected)
    return "border-slate-300 bg-white text-slate-600 dark:border-[#2d3a4b] dark:bg-[#19212b] dark:text-slate-300";
  const classes: Record<string, string> = {
    蓝色:
      "border-sky-400 bg-[#e9f3f6] text-sky-800 dark:border-sky-600 dark:bg-[#132b36]/40 dark:text-sky-200",
    绿色:
      "border-emerald-400 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200",
    橙色:
      "border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200",
    红色:
      "border-rose-400 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950/40 dark:text-rose-200",
  };
  return (
    classes[colorName] ||
    "border-slate-500 bg-slate-100 text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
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

function draftFromVoucher(voucher: Voucher): VoucherDraft {
  return {
    voucherDate: voucher.voucher_date,
    voucherNumber: voucher.voucher_number,
    summary: voucher.summary || "",
    referenceNumber: voucher.reference_number || "",
    attachmentCount: String(voucher.attachment_count || 0),
    voucherWordId: voucher.voucher_word_id,
    entries: voucher.entries.length
      ? voucher.entries.map((entry) => {
          const auxiliarySelections = hydrateAuxiliarySelections(entry);
          const firstAuxiliary =
            serializeAuxiliarySelections(auxiliarySelections)[0];
          return {
          accountCode: entry.account_code,
          accountName: entry.account_name,
          direction: entry.direction === "credit" ? "credit" : "debit",
          amount: String(entry.amount),
          summary: entry.summary || "",
          auxiliaryType:
            firstAuxiliary?.auxiliary_category_id ||
            entry.auxiliary_type ||
            "",
          auxiliaryId:
            firstAuxiliary?.auxiliary_item_id || entry.auxiliary_id || "",
          auxiliarySelections,
          docNumber: entry.doc_number || "",
          quantity: entry.quantity == null ? "" : String(entry.quantity),
          unitPrice: entry.unit_price == null ? "" : String(entry.unit_price),
          unit: entry.unit || "",
          currencyId: entry.currency_id || "",
          originalAmount: entry.original_amount == null ? "" : String(entry.original_amount),
          exchangeRate:
            entry.exchange_rate == null ? "" : String(entry.exchange_rate),
          };
        })
      : emptyEntries(),
  };
}

function VoucherEntryWorkspace({ mode }: { mode: "create" | "edit" }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const voucherSourceSearch = searchParams.toString();
  const voucherSource = useMemo(
    () => parseVoucherSourceSearch(voucherSourceSearch),
    [voucherSourceSearch],
  );
  const routedNotice =
    (location.state as { voucherNotice?: string } | null)?.voucherNotice || null;
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId);
  const company = useCompanyStore((state) =>
    state.companies.find((item) => item.id === state.selectedCompanyId),
  );
  const fetchCompanies = useCompanyStore((state) => state.fetchCompanies);
  const periods = usePeriodStore((state) => state.periods);
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId);
  const userId = useAuthStore((state) => state.user?.id);
  const sessionKey = workspaceKey(workspaceScope(userId, selectedCompanyId, currentPeriodId), workspacePath(location.pathname, location.search));
  const loadedSessionRef = useRef<string | null>(null);
  const templateSessionRef = useRef({ key: sessionKey });
  if (templateSessionRef.current.key !== sessionKey) templateSessionRef.current = { key: sessionKey };
  const templateMountedRef = useRef(true);
  useEffect(() => { templateMountedRef.current = true; return () => { templateMountedRef.current = false; } }, []);
  const [dirty, setDirty] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showCalculator, setShowCalculator] = useState(false);
  const [calculatorExpression, setCalculatorExpression] = useState('');
  const templateSelectRef = useRef<HTMLSelectElement>(null);
  const fetchPeriods = usePeriodStore((state) => state.fetchPeriods);
  const voucherWords = usePeriodStore((state) => state.voucherWords);
  const fetchVoucherWords = usePeriodStore((state) => state.fetchVoucherWords);
  const storedAccounts = useAccountStore((state) => state.accounts);
  const accounts = useMemo(() => storedAccounts.filter(account => account.company_id === selectedCompanyId), [storedAccounts, selectedCompanyId]);
  const fetchAccounts = useAccountStore((state) => state.fetchAccounts);
  const storedAuxiliaryItems = useAuxiliaryStore((state) => state.items);
  const auxiliaryItems = useMemo(()=>storedAuxiliaryItems.filter(row=>row.company_id===selectedCompanyId),[storedAuxiliaryItems,selectedCompanyId]);
  const auxiliaryReadError = useAuxiliaryStore(state=>state.itemReadCompanyId===selectedCompanyId?state.itemReadError:null);
  const fetchAllAuxiliaryItems = useAuxiliaryStore(
    (state) => state.fetchAllItems,
  );
  const fetchAccountSetup = useAuxiliaryStore(
    (state) => state.fetchAccountSetup,
  );
  const storedCurrencies = useCurrencyStore((state) => state.currencies);
  const currencies = useMemo(() => storedCurrencies.filter(row => row.company_id === selectedCompanyId), [storedCurrencies, selectedCompanyId]);
  const currencyReadError = useCurrencyStore(state => state.ownerCompanyId === selectedCompanyId ? state.error : null);
  const fetchCurrencies = useCurrencyStore((state) => state.fetchCurrencies);
  const storedTemplateTypes = useTemplateStore(
    (state) => state.voucherTemplateTypes,
  );
  const storedTemplates = useTemplateStore((state) => state.voucherTemplates);
  const storedTemplateError = useTemplateStore((state) => state.error);
  const fetchTemplateWorkspace = useTemplateStore(
    (state) => state.fetchTemplateWorkspace,
  );
  const createVoucherTemplateType = useTemplateStore(
    (state) => state.createVoucherTemplateType,
  );
  const createVoucherTemplate = useTemplateStore(
    (state) => state.createVoucherTemplate,
  );
  const storedBusinessTags = useBusinessTagStore(
    (state) => state.businessTags,
  );
  const storedBusinessTagError = useBusinessTagStore(state => state.readCompanyId===selectedCompanyId?state.readError:null);
  const fetchBusinessTags = useBusinessTagStore(
    (state) => state.fetchBusinessTags,
  );
  const fetchVoucherTagIds = useBusinessTagStore(
    (state) => state.fetchVoucherTagIds,
  );
  const replaceVoucherTags = useBusinessTagStore(
    (state) => state.replaceVoucherTags,
  );
  const getVoucher = useVoucherStore((state) => state.getVoucher);
  const getNextVoucherNumber = useVoucherStore(
    (state) => state.getNextVoucherNumber,
  );
  const suggestSummaries = useVoucherStore((state) => state.suggestSummaries);
  const addVoucher = useVoucherStore((state) => state.addVoucher);
  const updateVoucher = useVoucherStore((state) => state.updateVoucher);
  const period = periods.find((item) => item.id === currentPeriodId);
  const periodLabel = period
    ? `${period.period_year}-${String(period.period_month).padStart(2, "0")}`
    : "未选择账期";
  const [loadedVoucher, setLoadedVoucher] = useState<Voucher | null>(null);
  const [sourceInvoice, setSourceInvoice] = useState<Invoice | null>(null);
  const [sourceAutomationJob, setSourceAutomationJob] =
    useState<AutomationJob | null>(null);
  const [sourceBankTransaction, setSourceBankTransaction] =
    useState<BankTransaction | null>(null);
  const [sourceBusinessRecord, setSourceBusinessRecord] =
    useState<BusinessVoucherSource | null>(null);
  const [draft, setDraft] = useState<VoucherDraft>(emptyDraft);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(routedNotice);
  const [summarySuggestions, setSummarySuggestions] = useState<string[]>([]);
  const [expandedEntries, setExpandedEntries] = useState<number[]>([]);
  const [previewTemplateTypes, setPreviewTemplateTypes] = useState<
    VoucherTemplateType[]
  >([]);
  const [previewTemplates, setPreviewTemplates] = useState<
    VoucherTemplateWithEntries[]
  >([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [showTemplateSave, setShowTemplateSave] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateTypeId, setTemplateTypeId] = useState("");
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [previewTemplateError, setPreviewTemplateError] = useState<string | null>(null);
  useEffect(() => { setSavingTemplate(false); setShowTemplateSave(false); setSelectedTemplateId(""); setTemplateTypeId(""); setPreviewTemplateError(null); }, [sessionKey]);
  const [previewBusinessTags, setPreviewBusinessTags] = useState<BusinessTag[]>(
    [],
  );
  const [previewBusinessTagError,setPreviewBusinessTagError]=useState<string|null>(null);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [auxiliarySetups, setAuxiliarySetups] = useState<
    Record<string, AccountAuxiliarySetup | null>
  >({});
  const [pendingAttachments, setPendingAttachments] = useState<File[]>([]);
  const [splitView, setSplitView] = useState(false);
  const [balanceSnapshot, setBalanceSnapshot] = useState<{ scope: string; rows: TrialBalanceResult["items"] } | null>(null);
  const balanceScope = JSON.stringify([userId, selectedCompanyId, currentPeriodId]);
  useEffect(() => {
    if (!currentPeriodId || !selectedCompanyId || period?.company_id !== selectedCompanyId) return;
    let current = true;
    void invoke<TrialBalanceResult>('get_trial_balance', { periodId: currentPeriodId }).then(result => {
      if (current) setBalanceSnapshot({ scope: balanceScope, rows: Array.isArray(result?.items) ? result.items : [] });
    }).catch(() => { if (current) setBalanceSnapshot(null); });
    return () => { current = false; };
  }, [balanceScope, selectedCompanyId, currentPeriodId, period?.company_id]);
  useEffect(() => setSplitView(false), [sessionKey]);
  const formRef = useRef<HTMLFormElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const templateTypes = (isTauri ? storedTemplateTypes : previewTemplateTypes).filter(row => row.company_id === selectedCompanyId);
  const templates = (isTauri ? storedTemplates : previewTemplates).filter(row => row.template.company_id === selectedCompanyId);
  const templateReadError = isTauri ? storedTemplateError : previewTemplateError;
  const businessTags = isTauri ? storedBusinessTags : previewBusinessTags;
  const businessTagReadError = isTauri ? storedBusinessTagError : previewBusinessTagError;
  useEffect(()=>setSaving(false),[sessionKey]);

  useEffect(() => {
    if (selectedCompanyId)
      void Promise.all([
        fetchCompanies(),
        fetchPeriods(selectedCompanyId),
        fetchVoucherWords(selectedCompanyId),
        fetchAccounts(selectedCompanyId),
        fetchAllAuxiliaryItems(selectedCompanyId),
        fetchCurrencies(selectedCompanyId),
        isTauri
          ? fetchTemplateWorkspace(selectedCompanyId)
          : Promise.resolve(),
        isTauri ? fetchBusinessTags(selectedCompanyId) : Promise.resolve(),
      ]);
    if (selectedCompanyId && !isTauri) {
      try {
      setPreviewTemplateTypes(
        loadBrowserPreviewVoucherTemplateTypes(selectedCompanyId),
      );
      setPreviewTemplates(
        loadBrowserPreviewVoucherTemplates(selectedCompanyId),
      );
      setPreviewTemplateError(null);
      } catch (error) {
        setPreviewTemplateTypes([]); setPreviewTemplates([]); setPreviewTemplateError(String(error));
      }
      try {
        setPreviewBusinessTags(loadBrowserPreviewBusinessTags(selectedCompanyId));
        setPreviewBusinessTagError(null);
      } catch(error) {
        setPreviewBusinessTags([]);
        setPreviewBusinessTagError(String(error));
      }
    }
  }, [
    fetchAccounts,
    fetchAllAuxiliaryItems,
    fetchCurrencies,
    fetchBusinessTags,
    fetchCompanies,
    fetchPeriods,
    fetchTemplateWorkspace,
    fetchVoucherWords,
    selectedCompanyId,
  ]);

  const load = useCallback(async () => {
    if (!selectedCompanyId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const cached = readWorkspaceDraft(sessionKey);
      if (cached) {
        if (cached.loadedVoucher?.currency_revaluation_batch_id) {
          navigate(`/vouchers/detail/${cached.loadedVoucher.id}`, { replace: true });
          return;
        }
        setDraft(cached.draft);
        setLoadedVoucher(cached.loadedVoucher);
        setSourceInvoice(cached.sourceInvoice);
        setSourceAutomationJob(cached.sourceAutomationJob);
        setSourceBankTransaction(cached.sourceBankTransaction);
        setSourceBusinessRecord(cached.sourceBusinessRecord);
        setSelectedTagIds(cached.selectedTagIds);
        setPendingAttachments(cached.pendingAttachments);
        setExpandedEntries(cached.expandedEntries);
        setDirty(cached.dirty);
        return;
      }
      setDirty(false);
      setDraft(emptyDraft());
      setLoadedVoucher(null);
      setSourceInvoice(null);
      setSourceAutomationJob(null);
      setSourceBankTransaction(null);
      setSourceBusinessRecord(null);
      setPendingAttachments([]);
      setSelectedTagIds([]);
      setExpandedEntries([]);
      if (mode === "edit") {
        setSourceInvoice(null);
        setSourceAutomationJob(null);
        setSourceBankTransaction(null);
        setSourceBusinessRecord(null);
        if (!id) throw new Error("缺少待编辑凭证标识");
        const voucher = await getVoucher(id, selectedCompanyId);
        if (!voucher) throw new Error("未找到该凭证，或该凭证不属于当前账套");
        if (voucher.currency_revaluation_batch_id) {
          navigate(`/vouchers/detail/${voucher.id}`, { replace: true });
          return;
        }
        if (voucher.status !== "draft")
          throw new Error(
            "只有草稿凭证可以编辑；已审核凭证请先在凭证列表执行反审核。",
          );
        setLoadedVoucher(voucher);
        setDraft(draftFromVoucher(voucher));
        setSelectedTagIds(
          isTauri
            ? await fetchVoucherTagIds(voucher.id, selectedCompanyId)
            : loadBrowserPreviewVoucherTagIds(voucher.id, selectedCompanyId),
        );
      } else if (currentPeriodId) {
        const voucherNumber = await getNextVoucherNumber(
          currentPeriodId,
          selectedCompanyId,
        );
        if (voucherSource?.kind === "invoice") {
          const result = await invoiceApi.get(
            voucherSource.id,
            selectedCompanyId,
          );
          if (!result.success)
            throw new Error(result.error || "读取来源发票失败");
          const invoice = result.data;
          if (!invoice) throw new Error("未找到来源发票，或发票不属于当前账套");
          if (!canCreateVoucherFromInvoice(invoice))
            throw new Error("只有已复核且尚未关联凭证的发票可以生成凭证草稿");
          if (invoice.periodId && invoice.periodId !== currentPeriodId)
            throw new Error("来源发票不属于当前账期，请切换账期后再生成凭证");
          if (
            !invoice.periodId &&
            period &&
            !invoice.invoiceDate.startsWith(
              `${period.period_year}-${String(period.period_month).padStart(2, "0")}`,
            )
          )
            throw new Error("来源发票日期不属于当前账期，请切换账期后再生成凭证");
          const prefill = buildInvoiceVoucherPrefill(invoice);
          setSourceInvoice(invoice);
          setSourceAutomationJob(null);
          setSourceBankTransaction(null);
          setSourceBusinessRecord(null);
          setDraft({
            ...emptyDraft(),
            voucherDate: invoice.invoiceType === 'input' && invoice.periodId === currentPeriodId && period
              && !prefill.voucherDate.startsWith(periodLabel)
              ? period.end_date : prefill.voucherDate,
            voucherNumber,
            summary: prefill.summary,
            referenceNumber: prefill.referenceNumber,
            voucherWordId: voucherWords[0]?.id || "",
            entries: prefill.entries.map(
              (entry: {
                direction: string;
                amount: string;
                summary: string;
                docNumber: string;
              }): EntryDraft => ({
                accountCode: "",
                accountName: "",
                direction: entry.direction === "credit" ? "credit" : "debit",
                amount: entry.amount,
                summary: entry.summary,
                auxiliaryType: "",
                auxiliaryId: "",
                docNumber: entry.docNumber,
                quantity: "",
                unitPrice: "",
                unit: "",
                currencyId: "",
                exchangeRate: "",
              }),
            ),
          });
        } else if (voucherSource?.kind === "ai_suggestion") {
          if (accounts.length === 0) return;
          const result = await automationApi.getAutomationJobs({
            companyId: selectedCompanyId,
            period: periodLabel,
          });
          if (!result.success)
            throw new Error(result.error || "读取 AI 凭证建议失败");
          const job = (result.data || []).find(
            (item) => item.id === voucherSource.id,
          );
          if (!job)
            throw new Error("未找到 AI 凭证建议，或建议不属于当前账套和账期");
          const prefill = buildAiVoucherSuggestionPrefill({
            job,
            accounts,
            periodLabel,
          });
          setSourceInvoice(null);
          setSourceAutomationJob(job);
          setSourceBankTransaction(null);
          setSourceBusinessRecord(null);
          setDraft({
            ...emptyDraft(),
            voucherDate: period?.end_date || emptyDraft().voucherDate,
            voucherNumber,
            summary: prefill.summary,
            referenceNumber: prefill.referenceNumber,
            voucherWordId: voucherWords[0]?.id || "",
            entries: prefill.entries.map(
              (entry: {
                accountCode: string;
                accountName: string;
                direction: string;
                amount: string;
                summary: string;
                docNumber: string;
              }): EntryDraft => ({
                accountCode: entry.accountCode,
                accountName: entry.accountName,
                direction: entry.direction === "credit" ? "credit" : "debit",
                amount: entry.amount,
                summary: entry.summary,
                auxiliaryType: "",
                auxiliaryId: "",
                docNumber: entry.docNumber,
                quantity: "",
                unitPrice: "",
                unit: "",
                currencyId: "",
                exchangeRate: "",
              }),
            ),
          });
        } else if (voucherSource?.kind === "bank_transaction") {
          const result = await bankTransactionApi.getBankTransactions({
            companyId: selectedCompanyId,
            period: periodLabel,
          });
          if (!result.success)
            throw new Error(result.error || "读取银行流水失败");
          const record = (result.data || []).find(
            (item) => item.id === voucherSource.id,
          );
          if (!record)
            throw new Error("未找到银行流水，或流水不属于当前账套和账期");
          const prefill = buildBankVoucherPrefill({
            record,
            accounts,
            companyAccounts: record.companyAccountId ? await companyAccountApi.getAll(selectedCompanyId) : [],
            periodLabel,
          });
          setSourceInvoice(null);
          setSourceAutomationJob(null);
          setSourceBankTransaction(record);
          setSourceBusinessRecord(null);
          setDraft({
            ...emptyDraft(),
            voucherDate: prefill.voucherDate,
            voucherNumber,
            summary: prefill.summary,
            referenceNumber: prefill.referenceNumber,
            voucherWordId: voucherWords[0]?.id || "",
            entries: prefill.entries.map(
              (entry: {
                accountCode: string;
                accountName: string;
                direction: string;
                amount: string;
                summary: string;
                docNumber: string;
              }): EntryDraft => ({
                accountCode: entry.accountCode,
                accountName: entry.accountName,
                direction: entry.direction === "credit" ? "credit" : "debit",
                amount: entry.amount,
                summary: entry.summary,
                auxiliaryType: "",
                auxiliaryId: "",
                docNumber: entry.docNumber,
                quantity: "",
                unitPrice: "",
                unit: "",
                currencyId: "",
                exchangeRate: "",
              }),
            ),
          });
        } else if (
          voucherSource?.kind === "document_record" ||
          voucherSource?.kind === "business_order" ||
          voucherSource?.kind === "account_transfer" ||
          voucherSource?.kind === "cost_carryover" ||
          voucherSource?.kind === "payroll_batch" ||
          voucherSource?.kind === "social_security_batch" ||
          voucherSource?.kind === "depreciation_batch"
        ) {
          const kind = voucherSource.kind as BusinessVoucherSourceKind;
          let record: BusinessVoucherSourceRecord | null = null;
          if (
            !isTauri &&
            kind !== "payroll_batch" &&
            kind !== "social_security_batch" &&
            kind !== "depreciation_batch"
          ) {
            record = loadBrowserBusinessVoucherSource(kind, voucherSource.id);
          } else if (kind === "document_record") {
            const result = await documentRecordApi.getDocumentRecords({
              companyId: selectedCompanyId,
              period: periodLabel,
            });
            if (!result.success)
              throw new Error(result.error || "读取来源单据失败");
            record =
              (result.data || []).find((item) => item.id === voucherSource.id) ||
              null;
          } else if (kind === "business_order") {
            const [purchase, sales] = await Promise.all([
              businessOrderApi.getBusinessOrders({
                companyId: selectedCompanyId,
                period: periodLabel,
                orderType: "purchase",
              }),
              businessOrderApi.getBusinessOrders({
                companyId: selectedCompanyId,
                period: periodLabel,
                orderType: "sales",
              }),
            ]);
            if (!purchase.success || !sales.success)
              throw new Error(
                purchase.error || sales.error || "读取采购销售订单失败",
              );
            record = [...(purchase.data || []), ...(sales.data || [])].find(
              (item) => item.id === voucherSource.id,
            ) || null;
          } else if (kind === "account_transfer") {
            const result = await accountTransferApi.getAccountTransfers({
              companyId: selectedCompanyId,
              period: periodLabel,
            });
            if (!result.success)
              throw new Error(result.error || "读取账户转账失败");
            record =
              (result.data || []).find((item) => item.id === voucherSource.id) ||
              null;
          } else if (kind === "cost_carryover") {
            const result = await costCarryoverApi.getCostCarryoverRecords({
              companyId: selectedCompanyId,
              period: periodLabel,
            });
            if (!result.success)
              throw new Error(result.error || "读取成本结转来源失败");
            record =
              (result.data || []).find((item) => item.id === voucherSource.id) ||
              null;
          } else if (kind === "payroll_batch") {
            const result = await payrollApi.getPayrollRecords({
              companyId: selectedCompanyId,
              period: periodLabel,
            });
            if (!result.success)
              throw new Error(result.error || "读取工资批次来源失败");
            const payrollRecords = result.data || [];
            const linkedRecord = payrollRecords.find((item) => item.voucherId);
            record = payrollRecords.length > 0 && voucherSource.id === periodLabel
              ? {
                  id: periodLabel,
                  companyId: selectedCompanyId,
                  period: periodLabel,
                  voucherDate: period?.end_date || `${periodLabel}-01`,
                  voucherId: linkedRecord?.voucherId || null,
                  voucherNumber: linkedRecord?.voucherNumber || null,
                  status: linkedRecord ? "已生成凭证" : "待确认",
                  records: payrollRecords,
                }
              : null;
          } else if (kind === "social_security_batch") {
            const result = await socialSecurityApi.getSocialSecurityRecords({
              companyId: selectedCompanyId,
              period: periodLabel,
            });
            if (!result.success)
              throw new Error(result.error || "读取社保公积金批次来源失败");
            const socialRecords = result.data || [];
            const linkedRecord = socialRecords.find((item) => item.voucherId);
            record = socialRecords.length > 0 && voucherSource.id === periodLabel
              ? {
                  id: periodLabel,
                  companyId: selectedCompanyId,
                  period: periodLabel,
                  voucherDate: period?.end_date || `${periodLabel}-01`,
                  voucherId: linkedRecord?.voucherId || null,
                  voucherNumber: linkedRecord?.voucherNumber || null,
                  status: linkedRecord ? "已生成凭证" : "待确认",
                  records: socialRecords,
                }
              : null;
          } else {
            const [lineResult, batchResult] = await Promise.all([
              fixedAssetApi.getDepreciationLines({
                companyId: selectedCompanyId,
                period: periodLabel,
              }),
              fixedAssetApi.getDepreciationBatch({
                companyId: selectedCompanyId,
                period: periodLabel,
              }),
            ]);
            if (!lineResult.success || !batchResult.success)
              throw new Error(
                lineResult.error ||
                  batchResult.error ||
                  "读取折旧批次来源失败",
              );
            const depreciationLines = lineResult.data || [];
            const batch = batchResult.data || null;
            record =
              batch &&
              depreciationLines.length > 0 &&
              voucherSource.id === `${selectedCompanyId}:${periodLabel}`
                ? {
                    id: voucherSource.id,
                    companyId: selectedCompanyId,
                    period: periodLabel,
                    voucherDate: period?.end_date || `${periodLabel}-01`,
                    voucherId: batch?.voucherId || null,
                    voucherNumber: batch?.voucherNumber || null,
                    status: batch.status,
                    records: depreciationLines,
                    batch,
                  }
                : null;
          }
          if (!record)
            throw new Error("未找到业务来源，或来源不属于当前账套和账期");
          const prefill = buildBusinessVoucherPrefill({
            kind,
            record,
            accounts,
            periodLabel,
            companyAccounts: kind === "account_transfer" ? await companyAccountApi.getAll(selectedCompanyId) : [],
          });
          setSourceInvoice(null);
          setSourceAutomationJob(null);
          setSourceBankTransaction(null);
          setSourceBusinessRecord({ kind, record });
          setDraft({
            ...emptyDraft(),
            voucherDate: prefill.voucherDate,
            voucherNumber,
            summary: prefill.summary,
            referenceNumber: prefill.referenceNumber,
            voucherWordId: voucherWords[0]?.id || "",
            entries: prefill.entries.map(
              (entry: {
                accountCode: string;
                accountName: string;
                direction: string;
                amount: string;
                summary: string;
                docNumber: string;
              }): EntryDraft => ({
                accountCode: entry.accountCode,
                accountName: entry.accountName,
                direction: entry.direction === "credit" ? "credit" : "debit",
                amount: entry.amount,
                summary: entry.summary,
                auxiliaryType: "",
                auxiliaryId: "",
                docNumber: entry.docNumber,
                quantity: "",
                unitPrice: "",
                unit: "",
                currencyId: "",
                exchangeRate: "",
              }),
            ),
          });
        } else {
          setSourceInvoice(null);
          setSourceAutomationJob(null);
          setSourceBankTransaction(null);
          setSourceBusinessRecord(null);
          setDraft((current) => ({
            ...current,
            voucherDate: period?.end_date || current.voucherDate,
            voucherNumber,
            voucherWordId: voucherWords[0]?.id || current.voucherWordId,
          }));
        }
        setSelectedTagIds([]);
      }
      setNotice(routedNotice);
    } catch (error) {
      setSourceInvoice(null);
      setSourceAutomationJob(null);
      setSourceBankTransaction(null);
      setSourceBusinessRecord(null);
      setNotice(`读取凭证录入数据失败：${String(error)}`);
    } finally {
      loadedSessionRef.current = sessionKey;
      setLoading(false);
    }
  }, [
    accounts,
    currentPeriodId,
    getNextVoucherNumber,
    getVoucher,
    fetchVoucherTagIds,
    id,
    mode,
    navigate,
    period?.end_date,
    periodLabel,
    routedNotice,
    selectedCompanyId,
    voucherSource?.id,
    voucherSource?.kind,
    voucherWords,
    sessionKey,
  ]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!loading && loadedSessionRef.current === sessionKey) saveWorkspaceDraft(sessionKey, {
      draft, loadedVoucher, sourceInvoice, sourceAutomationJob, sourceBankTransaction,
      sourceBusinessRecord, selectedTagIds, pendingAttachments, expandedEntries, dirty,
    }, dirty);
  }, [sessionKey, loading, draft, loadedVoucher, sourceInvoice, sourceAutomationJob, sourceBankTransaction, sourceBusinessRecord, selectedTagIds, pendingAttachments, expandedEntries, dirty]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const enabledAccounts = useMemo(
    () =>
      accounts.filter(
        (account) => account.is_enabled === 1 && account.is_detail === 1,
      ),
    [accounts],
  );
  const selectableVoucherTags = useMemo(
    () =>
      getSelectableVoucherTags(
        businessTags.filter((tag) => tag.company_id === selectedCompanyId),
        selectedTagIds,
      ),
    [businessTags, selectedCompanyId, selectedTagIds],
  );
  const totals = useMemo(() => {
    try { return { ...voucherEntryTotals(draft.entries), invalid: false }; }
    catch { return { debit: 0, credit: 0, difference: 0, balanced: false, invalid: true }; }
  }, [draft.entries]);
  const visibleEntries: EntryDraft[] = useMemo(() => padVoucherEntryRows(draft.entries), [draft.entries]);
  const accountBalances = useMemo(() => {
    const projected = new Map<string, { cents: number; changed: boolean; overdrawn: boolean }>();
    if (balanceSnapshot?.scope !== balanceScope) return projected;
    const changes = new Map<string, number>();
    const invalid = new Set<string>();
    const subjects = new Map(accounts.map(account => [account.code, account]));
    const cents = (value: number) => Math.sign(value) * Math.round(Math.abs(value) * 100);
    for (const entry of draft.entries) {
      if (!entry.accountCode || !entry.amount) continue;
      try {
        const amount = Number(evaluateVoucherAmount(entry.amount));
        if (!Number.isFinite(amount)) throw new Error('Invalid voucher amount');
        changes.set(entry.accountCode, (changes.get(entry.accountCode) || 0) + cents(amount) * (entry.direction === 'debit' ? 1 : -1));
      } catch { invalid.add(entry.accountCode); }
    }
    for (const row of balanceSnapshot.rows) {
      if (!Number.isFinite(row.closing_debit) || !Number.isFinite(row.closing_credit)) continue;
      const delta = invalid.has(row.account_code) ? 0 : changes.get(row.account_code) || 0;
      const net = cents(row.closing_debit) - cents(row.closing_credit) + delta;
      const subject = subjects.get(row.account_code);
      const asset = /^(1001|1002)/.test(row.account_code) || ((subject?.account_type ?? row.account_type) === 'asset' && subject?.normal_balance !== 'credit');
      projected.set(row.account_code, { cents: net, changed: delta !== 0, overdrawn: delta !== 0 && net < 0 && asset });
    }
    return projected;
  }, [accounts, balanceScope, balanceSnapshot, draft.entries]);
  const balanceHint = (code: string) => {
    const row = accountBalances.get(code);
    if (!row) return null;
    return <div className="break-words px-2 pb-1 text-[11px] leading-4 tabular-nums">
      <span className="text-slate-600 dark:text-slate-300">{row.changed ? '预计余额' : '余额'} {currency(Math.abs(row.cents) / 100)} ({row.cents === 0 ? '平' : row.cents > 0 ? '借' : '贷'})</span>
      {row.overdrawn && <span className="ml-1 text-amber-800 dark:text-amber-300">预计借方余额为负，请核对</span>}
    </div>;
  };
  const updateEntry = (index: number, patch: Partial<EntryDraft>) => {
    if (Object.entries(patch).every(([field, value]) => draft.entries[index]?.[field] === value)) return;
    setDirty(true);
    setDraft((current) => ({
      ...current,
      entries: padVoucherEntryRows(current.entries, Math.max(6, index + 1)).map((entry: EntryDraft, entryIndex: number) =>
        entryIndex === index ? (['currencyId', 'originalAmount', 'exchangeRate'].some(field => Object.prototype.hasOwnProperty.call(patch, field)) ? updateForeignCurrencyDraft(entry, patch) : { ...entry, ...patch }) : entry,
      ),
    }));
  };
  const negateRow = (index: number) => {
    const entry = visibleEntries[index];
    try { updateEntry(index, { amount: negateVoucherAmount(entry.amount), ...(entry.originalAmount ? { originalAmount: String(-Number(entry.originalAmount)) } : {}) }); }
    catch (error) { setNotice(String(error)); }
  };
  const stageAttachments = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (files.length === 0) return;
    const keys = new Set(pendingAttachments.map((file) => `${file.name}:${file.size}:${file.lastModified}`));
    const added = files.filter((file) => {
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    });
    const next = [...pendingAttachments, ...added];
    if (next.length > 20) { setNotice("每批最多暂存20份电子附件，现有暂存保持不变。"); return; }
    if (next.some((file) => !file.size) || next.reduce((sum, file) => sum + file.size, 0) > MAX_ATTACHMENT_BYTES) {
      setNotice("电子附件不能为空文件，每批合计不能超过100MiB；现有暂存保持不变。"); return;
    }
    setPendingAttachments(next);
    setNotice(added.length ? `已暂存 ${added.length} 个电子附件，保存凭证后归档并关联。` : "所选文件已暂存，没有重复添加。");
  };
  const applySelectedTemplate = async () => {
    const stamp = templateSessionRef.current;
    const active = () => templateMountedRef.current && templateSessionRef.current === stamp;
    try {
      if (!selectedCompanyId || !selectedTemplateId) throw new Error("请选择要调用的凭证模板。");
      const fresh = await readTemplateSettings(selectedCompanyId, 'templates', invoke, { preview: !isTauri, storage: window.localStorage });
      const selectedTemplate = fresh.templates.find(item => item.template.id === selectedTemplateId);
      if (!selectedTemplate) throw new Error("模板已删除或不属于当前账套，请刷新后重试。");
      const refs = await readTemplateReferences(selectedCompanyId, selectedTemplate.entries, invoke);
      templateSettingsInput({ name: selectedTemplate.template.name, typeId: selectedTemplate.template.type_id, entries: selectedTemplate.entries }, selectedCompanyId, fresh.types, refs);
      if (!active()) return;
      setDirty(true);
      setDraft(current => applyVoucherTemplateToDraft(current, selectedTemplate.entries));
      setExpandedEntries([]);
      setNotice(`已调用凭证模板“${selectedTemplate.template.name}”。`);
    } catch (error) { if (active()) setNotice(`调用凭证模板失败：${String(error)}`); }
  };
  const saveCurrentAsTemplate = async () => {
    if (!selectedCompanyId) return;
    const stamp = templateSessionRef.current;
    const active = () => templateMountedRef.current && templateSessionRef.current === stamp;
    const name = templateName.trim();
    if (!name) {
      setNotice("请填写模板名称。");
      return;
    }
    if (templates.some((item) => item.template.name === name)) {
      setNotice("当前账套已存在同名凭证模板。");
      return;
    }
    const entries = createVoucherTemplateEntries(
      draft.entries,
      draft.summary,
    );
    if (entries.length < 2) {
      setNotice("至少填写两条完整分录后才能保存模板。");
      return;
    }
    setSavingTemplate(true);
    try {
      const fresh = await readTemplateSettings(selectedCompanyId, 'templates', invoke, { preview: !isTauri, storage: window.localStorage });
      const refs = await readTemplateReferences(selectedCompanyId, entries, invoke);
      if (!active()) return;
      let typeId = templateTypeId || fresh.types[0]?.id || "";
      if (!typeId) {
        const type = isTauri
          ? await createVoucherTemplateType({
              companyId: selectedCompanyId,
              name: "常用模板",
              sortOrder: 1,
            })
          : createBrowserPreviewVoucherTemplateType(
              selectedCompanyId,
              "常用模板",
              1,
            );
        typeId = type.id;
        fresh.types.push(type);
        if (!active()) return;
        if (!isTauri) setPreviewTemplateTypes([type]);
        setTemplateTypeId(typeId);
      }
      templateSettingsInput({ name, typeId, entries }, selectedCompanyId, fresh.types, refs);
      const savedTemplate = isTauri
        ? await createVoucherTemplate({
            companyId: selectedCompanyId,
            typeId,
            name,
            entries,
          })
        : createBrowserPreviewVoucherTemplate({
            companyId: selectedCompanyId,
            typeId,
            name,
            entries,
          });
      if (!active()) return;
      if (!isTauri)
        setPreviewTemplates((current) => [...current, savedTemplate]);
      setSelectedTemplateId(savedTemplate.template.id);
      setShowTemplateSave(false);
      setTemplateName("");
      setNotice(`凭证模板“${name}”已保存。`);
    } catch (error) {
      if (active()) setNotice(`保存凭证模板失败：${String(error)}`);
    } finally {
      if (active()) setSavingTemplate(false);
    }
  };
  const loadAuxiliarySetup = useCallback(
    async (accountCode: string) => {
      if (!selectedCompanyId || !accountCode) return;
      const setup = await fetchAccountSetup(accountCode, selectedCompanyId);
      setAuxiliarySetups((current) => ({ ...current, [accountCode]: setup }));
    },
    [fetchAccountSetup, selectedCompanyId],
  );
  useEffect(() => {
    const missingCodes = [
      ...new Set(draft.entries.map((entry) => entry.accountCode).filter(Boolean)),
    ].filter(
      (accountCode) =>
        !Object.prototype.hasOwnProperty.call(auxiliarySetups, accountCode),
    );
    for (const accountCode of missingCodes) void loadAuxiliarySetup(accountCode);
  }, [auxiliarySetups, draft.entries, loadAuxiliarySetup]);
  const changeAccount = (index: number, accountCode: string) => {
    const account = enabledAccounts.find((item) => item.code === accountCode);
    updateEntry(index, {
      accountCode,
      accountName: account?.name || "",
      auxiliaryType: "",
      auxiliaryId: "",
      auxiliarySelections: {},
      quantity: "",
      unitPrice: "",
      unit: account?.default_unit || "",
    });
    if (accountCode && selectedCompanyId) {
      void loadAuxiliarySetup(accountCode);
      void suggestSummaries(accountCode, selectedCompanyId).then(
        (suggestions) => {
          setSummarySuggestions((current) =>
            [...new Set([...current, ...suggestions])].slice(0, 20),
          );
        },
      );
    }
  };
  const addEntry = () => {
    setDirty(true);
    setDraft((current) => ({
      ...current,
      entries: padVoucherEntryRows(current.entries, Math.max(6, current.entries.length) + 1),
    }));
  };
  const removeEntry = (index: number) => {
    setDirty(true);
    setDraft((current) =>
      current.entries.length <= 2
        ? current
        : {
            ...current,
            entries: padVoucherEntryRows(current.entries).filter(
              (_: EntryDraft, entryIndex: number) => entryIndex !== index,
            ),
          },
    );
  };
  const autoBalance = () => {
    const index = draft.entries.reduce((target, entry, row) => entry.accountCode && !entry.amount.trim() ? row : target, -1);
    if (index < 0) return setNotice('请选择一条空金额分录，或在金额栏按等号补平。');
    balanceRow(index, draft.entries[index].direction);
  };
  const balanceRow = (index: number, direction: EntryDraft['direction']) => {
    try { updateEntry(index, balanceVoucherEntry(draft.entries, index, direction)); }
    catch (error) { setNotice(`无法补平：${String(error)}`); }
  };
  const swapRow = (index: number) => updateEntry(index, { direction: visibleEntries[index].direction === 'debit' ? 'credit' : 'debit' });
  const changeSummary = (index: number, value: string) => updateEntry(index, {
    summary: ['//', '、、'].includes(value) ? draft.entries[0].summary || draft.summary
      : ['..', '。。'].includes(value) ? draft.entries[index - 1]?.summary || draft.summary : value,
  });
  const submit = (value: string) => {
    const button = formRef.current?.querySelector<HTMLButtonElement>(`button[value="${value}"]`);
    if (!loading && !saving && button && !button.disabled) formRef.current?.requestSubmit(button);
  };
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') { setShowShortcuts(false); setShowCalculator(false); return; }
      if (event.target instanceof HTMLElement && event.target.closest('[role="dialog"]')) return;
      if (((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') || event.key === 'F12') {
        event.preventDefault(); submit(event.shiftKey || event.key === 'F12' ? 'save-and-new' : 'save');
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'q') {
        event.preventDefault(); templateSelectRef.current?.focus();
      } else if (event.key === 'F10') {
        event.preventDefault(); navigate('/settings/account-codes?create=1');
      } else if (event.key === 'Escape') {
        setShowShortcuts(false); setShowCalculator(false);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  const advanceEntry = (event: React.KeyboardEvent<HTMLFormElement>) => {
    if (event.nativeEvent.isComposing || event.key !== 'Enter' || !(event.target instanceof HTMLElement)) return;
    if (!event.target.matches('[data-entry-field], .voucher-amount-input')) return;
    event.preventDefault();
    const fields = [...event.currentTarget.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-entry-field], .voucher-amount-input')].filter(field => field.getClientRects().length > 0);
    const next = fields[fields.indexOf(event.target as HTMLInputElement) + (event.shiftKey ? -1 : 1)];
    next?.focus();
  };
  const toggleEntryDetails = (index: number) =>
    setExpandedEntries((current) =>
      current.includes(index)
        ? current.filter((entryIndex) => entryIndex !== index)
        : [...current, index],
    );
  const updateQuantityDimension = (
    index: number,
    field: "quantity" | "unitPrice",
    value: string,
  ) =>
    setDraft((current) => ({
      ...current,
      entries: current.entries.map((entry, entryIndex) => {
        if (entryIndex !== index) return entry;
        const next = { ...entry, [field]: value };
        if (next.currencyId) return next;
        const quantity = Number(next.quantity);
        const unitPrice = Number(next.unitPrice);
        return quantity > 0 && unitPrice >= 0 && next.quantity && next.unitPrice
          ? { ...next, amount: String(Math.round(quantity * unitPrice * 100) / 100) }
          : next;
      }),
    }));
  const renderAdvancedEntryFields = (entry: EntryDraft, index: number) => {
    const account = enabledAccounts.find(
      (item) => item.code === entry.accountCode,
    );
    const categories = auxiliarySetups[entry.accountCode]?.categories || [];
    const auxiliarySelections =
      entry.auxiliarySelections ||
      hydrateAuxiliarySelections({
        auxiliary_type: entry.auxiliaryType,
        auxiliary_id: entry.auxiliaryId,
      });
    const updateAuxiliarySelection = (
      categoryId: string,
      auxiliaryItemId: string,
    ) => {
      const nextSelections = { ...auxiliarySelections };
      if (auxiliaryItemId) nextSelections[categoryId] = auxiliaryItemId;
      else delete nextSelections[categoryId];
      const firstAuxiliary = serializeAuxiliarySelections(nextSelections)[0];
      updateEntry(index, {
        auxiliarySelections: nextSelections,
        auxiliaryType: firstAuxiliary?.auxiliary_category_id || "",
        auxiliaryId: firstAuxiliary?.auxiliary_item_id || "",
      });
    };
    const nonBaseCurrencies = currencies.filter(
      (currencyItem) => currencyItem.is_base !== 1,
    );
    const inputClass =
      "mt-1 h-8 w-full min-w-0 border border-slate-300 bg-white px-2 text-xs text-slate-900 outline-none disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 dark:border-[#2e3a4a] dark:bg-[#0e131a] dark:text-slate-100 dark:disabled:bg-[#18202a] dark:disabled:text-neutral-500";

    return (
      <div className="grid min-w-0 gap-3 bg-slate-50/80 p-3 sm:grid-cols-2 xl:grid-cols-6 dark:bg-[#18202a]">
        <label className="text-xs text-slate-600 dark:text-slate-300">
          单据号
          <input
            value={entry.docNumber}
            onChange={(event) =>
              updateEntry(index, { docNumber: event.target.value })
            }
            placeholder="合同号、发票号或业务单号"
            className={inputClass}
          />
        </label>
        <label className="text-xs text-slate-600 dark:text-slate-300">
          数量
          <input
            type="number"
            min="0"
            step="0.0001"
            disabled={account?.has_quantity !== 1}
            value={entry.quantity}
            onChange={(event) =>
              updateQuantityDimension(index, "quantity", event.target.value)
            }
            placeholder={account?.has_quantity === 1 ? "0" : "科目未启用"}
            className={inputClass}
          />
        </label>
        <label className="text-xs text-slate-600 dark:text-slate-300">
          单价
          <input
            type="number"
            min="0"
            step="0.0001"
            disabled={account?.has_quantity !== 1}
            value={entry.unitPrice}
            onChange={(event) =>
              updateQuantityDimension(index, "unitPrice", event.target.value)
            }
            placeholder="0.00"
            className={inputClass}
          />
        </label>
        <label className="text-xs text-slate-600 dark:text-slate-300">
          单位
          <input
            disabled={account?.has_quantity !== 1}
            value={entry.unit}
            onChange={(event) => updateEntry(index, { unit: event.target.value })}
            placeholder={account?.default_unit || "单位"}
            className={inputClass}
          />
        </label>
        <label className="text-xs text-slate-600 dark:text-slate-300">
          币别
          <select
            aria-label={`第${index + 1}行币别`}
            value={entry.currencyId}
            onChange={(event) => {
              const currencyId = event.target.value;
              const selectedCurrency = currencies.find(
                (currencyItem) => currencyItem.id === currencyId,
              );
              updateEntry(index, {
                currencyId,
                exchangeRate: selectedCurrency
                  ? String(selectedCurrency.exchange_rate)
                  : "",
                originalAmount: "",
              });
            }}
            className={inputClass}
          >
            <option value="">本位币</option>
            {nonBaseCurrencies.map((currencyItem) => (
              <option key={currencyItem.id} value={currencyItem.id}>
                {currencyItem.code} · {currencyItem.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-600 dark:text-slate-300">
          原币金额
          <input
            aria-label={`第${index + 1}行原币金额`}
            type="number"
            step="0.000001"
            disabled={!entry.currencyId}
            value={entry.originalAmount ?? ""}
            onChange={(event) => updateEntry(index, { originalAmount: event.target.value })}
            className={inputClass}
          />
        </label>
        <label className="text-xs text-slate-600 dark:text-slate-300">
          汇率
          <input
            aria-label={`第${index + 1}行汇率`}
            type="number"
            min="0"
            step="0.00000001"
            disabled={!entry.currencyId}
            value={entry.exchangeRate}
            onChange={(event) =>
              updateEntry(index, { exchangeRate: event.target.value })
            }
            placeholder={entry.currencyId ? "1.000000" : "本位币"}
            className={inputClass}
          />
        </label>
        <div className="sm:col-span-2 xl:col-span-6">
          <p className="text-xs text-slate-600 dark:text-slate-300">辅助核算</p>
          {categories.length === 0 ? (
            <p className="mt-1 flex h-8 items-center border border-dashed border-slate-300 px-2 text-xs text-slate-400 dark:border-slate-700 dark:text-slate-500">
              当前科目未启用辅助核算
            </p>
          ) : (
            <div className="mt-1 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {categories.map((category) => {
                const categoryItems = auxiliaryItems.filter(
                  (item) =>
                    item.category_id === category.category_id &&
                    item.is_enabled === 1,
                );
                return (
                  <label
                    key={category.category_id}
                    className="text-xs text-slate-600 dark:text-slate-300"
                  >
                    {category.category_name}
                    {category.is_required === 1 ? "（必填）" : ""}
                    <select
                      value={auxiliarySelections[category.category_id] || ""}
                      onChange={(event) =>
                        updateAuxiliarySelection(
                          category.category_id,
                          event.target.value,
                        )
                      }
                      className={inputClass}
                    >
                      <option value="">选择{category.category_name}</option>
                      {categoryItems.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.code} · {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (businessTagReadError) return setNotice('标签读取失败，请重新读取实际标签后再保存凭证。');
    if (auxiliaryReadError) return setNotice('辅助资料读取失败，请重新读取实际项目后再保存凭证。');
    if (currencyReadError) return setNotice('币种资料读取失败，请恢复后重新读取再保存凭证。');
    const submitter = (event.nativeEvent as SubmitEvent)
      .submitter as HTMLButtonElement | null;
    const submitIntent = resolveVoucherSubmitIntent(submitter?.value);
    if (!selectedCompanyId || !currentPeriodId || !period)
      return setNotice("请先在顶部选择有效账套和账期。");
    const attachmentCount = Number(draft.attachmentCount || 0);
    let normalizedEntries: EntryDraft[];
    try { normalizedEntries = draft.entries.map(entry => ({ ...entry, amount: evaluateVoucherAmount(entry.amount) })); }
    catch (error) { return setNotice(`金额算式有误：${String(error)}`); }
    const entries = normalizedEntries
      .map((entry) => ({ ...entry, amount: Number(entry.amount) || 0 }))
      .filter((entry) => entry.amount !== 0);
    if (
      !draft.voucherDate ||
      !draft.voucherNumber.trim() ||
      !draft.voucherWordId ||
      !(draft.summary.trim() || entries[0]?.summary.trim()) ||
      !Number.isInteger(attachmentCount) ||
      attachmentCount < 0 ||
      entries.length < 2 ||
      entries.some((entry) => !entry.accountCode || !entry.accountName)
    )
      return setNotice(
        "请填写凭证日期、字号、摘要、凭证字、附件数和至少两条完整分录。",
      );
    const invalidQuantityEntry = entries.find(
      (entry) =>
        (entry.quantity.trim() || entry.unitPrice.trim() || entry.unit.trim()) &&
        (!(Number(entry.quantity) > 0) ||
          !(Number(entry.unitPrice) >= 0) ||
          !entry.unit.trim()),
    );
    if (invalidQuantityEntry)
      return setNotice("启用数量核算时，请完整填写大于零的数量、非负单价和单位。");
    try {
      entries.forEach((entry, index) => {
        if (entry.currencyId && !currencies.some(row => row.id === entry.currencyId && row.is_base === 0)) throw new Error(`第${index + 1}行：币种尚未读取完成、已失效或不属于当前账套`);
        try { validateForeignCurrencyEntry({ currency_id: entry.currencyId, original_amount: entry.originalAmount, exchange_rate: entry.exchangeRate, amount: entry.amount }); }
        catch (error) { throw new Error(`第${index + 1}行：${String(error)}`); }
      });
    } catch (error) { return setNotice(String(error)); }
    const pendingAuxiliarySetup = entries.find(
      (entry) =>
        !Object.prototype.hasOwnProperty.call(
          auxiliarySetups,
          entry.accountCode,
        ),
    );
    if (pendingAuxiliarySetup)
      return setNotice(
        `科目 ${pendingAuxiliarySetup.accountCode} 的辅助核算配置仍在读取，请稍后保存。`,
      );
    const missingRequiredAuxiliary = entries
      .map((entry) => ({
        entry,
        missing: getMissingRequiredAuxiliaryCategories(
          auxiliarySetups[entry.accountCode]?.categories || [],
          entry.auxiliarySelections ||
            hydrateAuxiliarySelections({
              auxiliary_type: entry.auxiliaryType,
              auxiliary_id: entry.auxiliaryId,
            }),
        ),
      }))
      .find((result) => result.missing.length > 0);
    if (missingRequiredAuxiliary)
      return setNotice(
        `科目 ${missingRequiredAuxiliary.entry.accountCode} 必须选择${missingRequiredAuxiliary.missing.map((category) => category.category_name).join("、")}辅助项目。`,
      );
    if (!totals.balanced)
      return setNotice(
        `借贷金额尚未平衡，当前差额为 ${currency(totals.difference)}。`,
      );
    setSaving(true);
    const saveScope = templateSessionRef.current;
    const activeSave = () => templateMountedRef.current && templateSessionRef.current === saveScope;
    let savedVoucher: Voucher | null = null;
    try {
      if (pendingAttachments.length) await prepareAttachmentFiles(pendingAttachments);
      if (mode === "edit") {
        if (!loadedVoucher) throw new Error("未加载可编辑的草稿凭证");
        savedVoucher = await updateVoucher(
          {
            id: loadedVoucher.id,
            voucher_date: draft.voucherDate,
            summary: draft.summary.trim() || entries[0].summary.trim(),
            reference_number: draft.referenceNumber.trim() || undefined,
            attachment_count: attachmentCount,
            version: loadedVoucher.version,
            entries: entries.map(voucherEntryPayload),
          },
          selectedCompanyId,
        );
      } else {
        savedVoucher = await addVoucher({
          company_id: selectedCompanyId,
          period_id: currentPeriodId,
          voucher_word_id: draft.voucherWordId,
          voucher_date: draft.voucherDate,
          voucher_number: draft.voucherNumber.trim(),
          summary: draft.summary.trim() || entries[0].summary.trim(),
          reference_number: draft.referenceNumber.trim() || undefined,
          attachment_count: attachmentCount,
          ai_suggestion_id: sourceAutomationJob?.id,
          bank_transaction_id: sourceBankTransaction?.id,
          business_source_kind: sourceBusinessRecord?.kind,
          business_source_id: sourceBusinessRecord?.record.id,
          entries: entries.map(voucherEntryPayload),
        });
      }
      if (isTauri) {
        await replaceVoucherTags(
          savedVoucher.id,
          selectedCompanyId,
          selectedTagIds,
        );
      } else {
        replaceBrowserPreviewVoucherTags(
          savedVoucher.id,
          selectedCompanyId,
          selectedTagIds,
        );
      }
      if (pendingAttachments.length > 0) {
        await registerAttachmentFiles({companyId:selectedCompanyId,period:periodLabel},pendingAttachments,'vouchers',{kind:'voucher',id:savedVoucher.id});
        if(activeSave())setPendingAttachments([]);
      }
      clearWorkspaceDraft(sessionKey);
      if(!activeSave())return;
      const completionDetails: string[] = [];
      if (pendingAttachments.length > 0)
        completionDetails.push(`关联 ${pendingAttachments.length} 个电子附件`);
      if (mode === "create" && sourceInvoice) {
        const matchResult = await invoiceApi.matchToVoucher(
          sourceInvoice.id,
          savedVoucher.id,
          selectedCompanyId,
        );
        if (!matchResult.success) {
          navigate(`/vouchers/edit/${savedVoucher.id}`, {
            replace: true,
            state: {
              voucherNotice: `凭证草稿已保存，但发票 ${sourceInvoice.invoiceNo} 关联失败：${matchResult.error || "未知错误"}。请在发票或凭证匹配页面补充关联。`,
            },
          });
          return;
        }
        completionDetails.push(`关联发票 ${sourceInvoice.invoiceNo}`);
      }
      if (mode === "create" && sourceAutomationJob) {
        completionDetails.push(
          `回写 AI 建议 ${sourceAutomationJob.suggestionNo || sourceAutomationJob.id}`,
        );
      }
      if (mode === "create" && sourceBankTransaction) {
        completionDetails.push(`关联银行流水 ${sourceBankTransaction.serialNo}`);
      }
      if (mode === "create" && sourceBusinessRecord) {
        completionDetails.push(
          `回写${businessSourcePresentation(sourceBusinessRecord).title}`,
        );
      }
      const completionNotice = completionDetails.length
        ? `，并${completionDetails.join("、")}。`
        : "。";
      const successNotice = mode === "edit"
        ? `凭证草稿已保存修改${completionNotice}`
        : `凭证草稿已保存，等待人工审核${completionNotice}`;
      setNotice(successNotice);
      setDirty(false);
      loadedSessionRef.current = null;
      clearWorkspaceDraft(sessionKey);
      if (submitIntent === "new") {
        if (mode === 'edit') {
          closeWorkspace(sessionKey);
          navigate('/vouchers/new');
          return;
        }
        const nextVoucherNumber = await getNextVoucherNumber(
          currentPeriodId,
          selectedCompanyId,
        );
        setDraft(createNextVoucherDraft(draft, nextVoucherNumber));
        setSourceInvoice(null);
        setSourceAutomationJob(null);
        setSourceBankTransaction(null);
        setSourceBusinessRecord(null);
        if (location.search) closeWorkspace(sessionKey);
        setSearchParams({}, { replace: true });
        setSelectedTagIds([]);
        setNotice(`凭证草稿已保存${completionNotice}已准备下一张凭证。`);
        loadedSessionRef.current = location.search ? null : sessionKey;
        return;
      }
      if (submitIntent === "close") {
        closeWorkspace(sessionKey);
        navigate("/vouchers");
        return;
      }
      if (mode === "create") {
        closeWorkspace(sessionKey);
        navigate(`/vouchers/edit/${savedVoucher.id}`, {
          replace: true,
          state: { voucherNotice: successNotice },
        });
        return;
      }
      setLoadedVoucher(savedVoucher);
      setDraft(draftFromVoucher(savedVoucher));
      loadedSessionRef.current = sessionKey;
    } catch (error) {
      if(savedVoucher){
        clearWorkspaceDraft(sessionKey);
        if(activeSave()){
          const partialNotice=`凭证草稿 ${savedVoucher.voucher_number} 已保存，但标签、附件或后续关联未全部完成：${String(error)}。请核对现有草稿，勿重复新增；未归档文件须重新选择。`;
          setDirty(false);setPendingAttachments([]);loadedSessionRef.current=null;
          if(mode==='create'){
            closeWorkspace(sessionKey);
            navigate(`/vouchers/edit/${savedVoucher.id}`,{replace:true,state:{voucherNotice:partialNotice}});
          }else{
            setLoadedVoucher(savedVoucher);setDraft(draftFromVoucher(savedVoucher));loadedSessionRef.current=sessionKey;setNotice(partialNotice);
          }
        }
      }else if(activeSave())setNotice(`保存凭证失败：${String(error)}`);
    } finally {
      if(activeSave())setSaving(false);
    }
  };

  const references: React.ComponentProps<typeof VoucherReferencePanel>["references"] = [];
  if (sourceInvoice) references.push({ title: '来源发票 ' + sourceInvoice.invoiceNo, fields: [
    ['开票日期', sourceInvoice.invoiceDate], ['销方', sourceInvoice.sellerName], ['销方税号', sourceInvoice.sellerTaxId],
    ['购方', sourceInvoice.buyerName], ['购方税号', sourceInvoice.buyerTaxId], ['价税合计', currency(sourceInvoice.totalAmount)],
  ] });
  if (sourceBankTransaction) references.push({ title: '银行流水 ' + sourceBankTransaction.serialNo, fields: [
    ['交易日期', sourceBankTransaction.transactionDate], ['往来方', sourceBankTransaction.counterparty],
    ['收入', currency(sourceBankTransaction.incomeAmount)], ['支出', currency(sourceBankTransaction.expenseAmount)],
  ] });
  if (sourceAutomationJob) references.push({ title: 'AI 凭证建议 ' + (sourceAutomationJob.suggestionNo || sourceAutomationJob.id), fields: [
    ['来源模块', sourceAutomationJob.sourceModule], ['建议依据', sourceAutomationJob.resultSummary],
    ['借方科目', sourceAutomationJob.debitSubject], ['贷方科目', sourceAutomationJob.creditSubject],
    ['建议金额', sourceAutomationJob.suggestionAmount === null ? null : currency(sourceAutomationJob.suggestionAmount)],
  ] });
  if (sourceBusinessRecord) {
    const source = businessSourcePresentation(sourceBusinessRecord);
    references.push({ title: source.title, fields: [['单据明细', source.detail], ['金额', currency(source.amount)]] });
  }
  const referenceCount = references.length + pendingAttachments.length + (loadedVoucher?.attachment_count || 0);
  const savedAttachments = loadedVoucher && <VoucherElectronicAttachments
    companyId={selectedCompanyId || ''}
    period={periodLabel}
    voucherId={loadedVoucher.id}
    copySources={location.state?.attachmentCopySources || []}
  />;

  return (
    <main className="min-w-0 text-slate-900 dark:text-slate-100">
      <section className={`voucher-sheet mx-auto min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-[#26303d] dark:bg-[#141b23] ${splitView ? 'max-w-[1540px]' : 'max-w-[1160px]'}`}>
        {/* Top Action Toolbar */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 dark:border-[#26303d] dark:bg-[#19212b]">
          <div className="flex flex-wrap items-center gap-2">
            <h1 title="本页不会自动审核、过账或修改已结账账期凭证。" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {mode === "edit" ? "编辑会计凭证草稿" : "新增会计凭证草稿"}
            </h1>
            <span className="hidden h-4 w-px bg-slate-200 dark:bg-[#344254] sm:inline-block" />
            <div className="flex min-w-0 items-center gap-1.5">
              <select
                ref={templateSelectRef}
                aria-label="凭证模板"
                value={selectedTemplateId}
                onChange={(event) => setSelectedTemplateId(event.target.value)}
                className="h-7 max-w-[180px] rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
              >
                <option value="">选择凭证模板</option>
                {templateTypes.map((templateType) => (
                  <optgroup key={templateType.id} label={templateType.name}>
                    {templates
                      .filter((item) => item.template.type_id === templateType.id)
                      .map((item) => (
                        <option key={item.template.id} value={item.template.id}>
                          {item.template.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
              <button
                type="button"
                disabled={!selectedTemplateId}
                onClick={applySelectedTemplate}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:border-[#145369] hover:text-[#145369] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:border-[#67c6df] dark:hover:text-[#67c6df]"
              >
                <BookTemplate className="h-3.5 w-3.5" />
                调用模板
              </button>
              <button
                type="button"
                onClick={() => {
                  setTemplateTypeId((current) => current || templateTypes[0]?.id || "");
                  setTemplateName((current) => current || draft.summary.trim());
                  setShowTemplateSave((current) => !current);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"
              >
                <Save className="h-3.5 w-3.5" />
                保存为模板
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" aria-pressed={splitView} aria-controls={splitView ? 'voucher-reference-panel' : undefined} onClick={() => setSplitView(value => !value)} className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium ${splitView ? 'border-[#b7d5df] bg-[#e9f3f6] text-[#145369] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#18202a]'}`}>
              <Paperclip aria-hidden className="h-3.5 w-3.5" />单据对照{referenceCount > 0 && <span aria-hidden className="tabular-nums">{referenceCount}</span>}
            </button>
            <button
              type="button"
              aria-label="金额计算器"
              title="金额计算器"
              onClick={() => { setShowCalculator(!showCalculator); setShowShortcuts(false); }}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-300 dark:hover:bg-[#1c2430]"
            >
              <Calculator className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="键盘快捷操作"
              title="键盘快捷操作"
              aria-expanded={showShortcuts}
              onClick={() => { setShowShortcuts(!showShortcuts); setShowCalculator(false); }}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-300 dark:hover:bg-[#1c2430]"
            >
              <Keyboard className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={async () => { if (!dirty || await confirmAction({ title: '放弃未保存修改', confirmLabel: '放弃修改', cancelLabel: '继续编辑', tone: 'danger', message: '重新读取将放弃当前未保存的修改，是否继续？' })) { clearWorkspaceDraft(sessionKey); void load(); } }}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新读取
            </button>
            <button
              type="button"
              onClick={() => navigate("/vouchers")}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回列表
            </button>
          </div>
        </header>

        {templateReadError && <p role="alert" className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">模板读取失败：{templateReadError}</p>}
        {showTemplateSave && (
          <div className="grid gap-2.5 border-b border-slate-200 bg-slate-50 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] sm:items-end dark:border-[#26303d] dark:bg-[#19212b]">
            <label className="min-w-0 text-xs text-slate-600 dark:text-slate-300">
              模板分类
              <select
                value={templateTypeId}
                onChange={(event) => setTemplateTypeId(event.target.value)}
                className="mt-1 h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 outline-none dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
              >
                {templateTypes.length === 0 && <option value="">保存时自动创建“常用模板”</option>}
                {templateTypes.map((templateType) => (
                  <option key={templateType.id} value={templateType.id}>{templateType.name}</option>
                ))}
              </select>
            </label>
            <label className="min-w-0 text-xs text-slate-600 dark:text-slate-300">
              模板名称
              <input
                value={templateName}
                onChange={(event) => setTemplateName(event.target.value)}
                placeholder="例如：支付服务费"
                className="mt-1 h-8 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
              />
            </label>
            <div className="flex gap-2">
              <button type="button" onClick={() => setShowTemplateSave(false)} className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-3 text-xs text-slate-700 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200">取消</button>
              <button type="button" disabled={savingTemplate} onClick={() => void saveCurrentAsTemplate()} className="inline-flex h-8 items-center rounded-md bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052] disabled:opacity-50 dark:bg-[#1e738e]">{savingTemplate ? "保存中" : "确认保存"}</button>
            </div>
          </div>
        )}

        {!splitView && mode === "create" && sourceInvoice && (
          <div className="flex flex-col gap-2 border-b border-sky-200 bg-[#e9f3f6]/70 px-4 py-2.5 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-[#132b36]/30 dark:text-sky-100 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-2">
              <CircleAlert className="h-4 w-4 shrink-0 text-[#145369] dark:text-[#67c6df]" />
              <span className="font-semibold">来源：{sourceInvoice.invoiceType === "output" ? "销项" : "进项"}发票 {sourceInvoice.invoiceNo}</span>
              <span className="text-sky-700 dark:text-[#67c6df]">
                {sourceInvoice.invoiceDate} · {sourceInvoice.invoiceType === "output" ? sourceInvoice.buyerName || "购方待补" : sourceInvoice.sellerName || "销方待补"} · {currency(sourceInvoice.totalAmount)}
              </span>
            </div>
            <span className="shrink-0 text-[11px] text-sky-700 dark:text-[#67c6df]">保存后关联发票，请核对科目后人工审核</span>
          </div>
        )}
        {!splitView && mode === "create" && sourceAutomationJob && (
          <div className="flex flex-col gap-2 border-b border-sky-200 bg-[#e9f3f6]/70 px-4 py-2.5 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-[#132b36]/30 dark:text-sky-100 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-2">
              <CircleAlert className="h-4 w-4 shrink-0 text-[#145369] dark:text-[#67c6df]" />
              <span className="font-semibold">来源：AI 凭证建议 {sourceAutomationJob.suggestionNo || sourceAutomationJob.id}</span>
              <span className="text-sky-700 dark:text-[#67c6df]">{sourceAutomationJob.sourceModule} · 建议金额 {currency(sourceAutomationJob.suggestionAmount || 0)}</span>
            </div>
            <span className="shrink-0 text-[11px] text-sky-700 dark:text-[#67c6df]">保存后回写建议关联，仍需人工审核</span>
          </div>
        )}
        {!splitView && mode === "create" && sourceBankTransaction && (
          <div className="flex flex-col gap-2 border-b border-sky-200 bg-[#e9f3f6]/70 px-4 py-2.5 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-[#132b36]/30 dark:text-sky-100 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-2">
              <CircleAlert className="h-4 w-4 shrink-0 text-[#145369] dark:text-[#67c6df]" />
              <span className="font-semibold">来源：银行流水 {sourceBankTransaction.serialNo}</span>
              <span className="text-sky-700 dark:text-[#67c6df]">{sourceBankTransaction.transactionDate} · {sourceBankTransaction.counterparty || "对方待补"} · {currency(sourceBankTransaction.incomeAmount || sourceBankTransaction.expenseAmount)}</span>
            </div>
            <span className="shrink-0 text-[11px] text-sky-700 dark:text-[#67c6df]">请补充对方科目，保存后关联流水</span>
          </div>
        )}
        {!splitView && mode === "create" && sourceBusinessRecord && (() => {
          const presentation = businessSourcePresentation(sourceBusinessRecord);
          return (
            <div className="flex flex-col gap-2 border-b border-sky-200 bg-[#e9f3f6]/70 px-4 py-2.5 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-[#132b36]/30 dark:text-sky-100 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-2">
                <CircleAlert className="h-4 w-4 shrink-0 text-[#145369] dark:text-[#67c6df]" />
                <span className="font-semibold">来源：{presentation.title}</span>
                <span className="text-sky-700 dark:text-[#67c6df]">{presentation.detail} · {currency(presentation.amount)}</span>
              </div>
              <span className="shrink-0 text-[11px] text-sky-700 dark:text-[#67c6df]">保存后回写来源关联</span>
            </div>
          );
        })()}

        <datalist id="voucher-summary-suggestions">
          {summarySuggestions.map((summary) => (
            <option key={summary} value={summary} />
          ))}
        </datalist>
        {businessTagReadError && <p role="alert" className="break-words border-b border-rose-200 px-4 py-2 text-xs text-rose-700 dark:border-rose-900 dark:text-rose-300">标签读取失败：{businessTagReadError}</p>}
        {auxiliaryReadError && <p role="alert" className="break-words border-b border-rose-200 px-4 py-2 text-xs text-rose-700 dark:border-rose-900 dark:text-rose-300">辅助资料读取失败：{auxiliaryReadError}</p>}
        {currencyReadError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 break-words border-b border-rose-200 px-4 py-2 text-xs text-rose-700 dark:border-rose-900 dark:text-rose-300">
            <span>币种资料读取失败：{currencyReadError}</span>
            <button type="button" aria-label="重新读取币种" title="重新读取币种" onClick={() => selectedCompanyId && void fetchCurrencies(selectedCompanyId)} className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-300 dark:border-[#344254]">
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {notice && (
          <div role="status" className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-700 dark:border-[#26303d] dark:bg-[#19212b] dark:text-slate-200">
            <span>{notice}</span>
            <button type="button" aria-label="关闭通知" title="关闭通知" onClick={() => setNotice(null)} className="shrink-0"><X className="h-3.5 w-3.5" /></button>
          </div>
        )}

        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">正在读取凭证录入范围...</div>
        ) : (
          <div className={splitView ? 'grid min-w-0 gap-3 p-3 xl:grid-cols-[360px_minmax(0,1fr)] xl:items-start' : 'min-w-0'}>
          {splitView && <VoucherReferencePanel references={references} pending={pendingAttachments} savedAttachments={savedAttachments} addAttachment={() => attachmentInputRef.current?.click()} disabled={saving} />}
          <form ref={formRef} className={splitView ? '@container min-w-0 rounded-lg border border-slate-200 dark:border-[#26303d]' : '@container min-w-0'} onSubmit={(event) => void save(event)} onChangeCapture={() => setDirty(true)} onKeyDown={advanceEntry}>
            <fieldset disabled={saving} className="contents" aria-label="会计凭证编辑内容">
              {/* Classic Chinese Voucher Paper Header */}
              <div className="px-5 pt-5 pb-3">
                <div className="mb-4 text-center">
                  <span className="inline-block border-b-2 border-double border-slate-700 px-4 pb-1 text-lg font-bold tracking-[0.35em] text-slate-900 dark:border-slate-300 dark:text-slate-100">
                    记账凭证
                  </span>
                </div>
                <div className="flex flex-wrap items-end justify-between gap-3 text-xs">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                      <span>凭证字</span>
                      <select
                        required
                        aria-label="凭证字"
                        value={draft.voucherWordId}
                        onChange={(event) => setDraft({ ...draft, voucherWordId: event.target.value })}
                        className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs font-medium text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                      >
                        <option value="">选择</option>
                        {voucherWords.map((word) => (
                          <option key={word.id} value={word.id}>{word.word_name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                      <span>凭证字号</span>
                      <input
                        required
                        aria-label="凭证字号"
                        value={draft.voucherNumber}
                        onChange={(event) => setDraft({ ...draft, voucherNumber: event.target.value })}
                        className="h-8 w-32 rounded-md border border-slate-300 bg-white px-2 text-xs font-mono font-medium tabular-nums text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                      />
                    </label>
                    <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                      <span>日期</span>
                      <input
                        required
                        aria-label="凭证日期"
                        type="date"
                        value={draft.voucherDate}
                        onChange={(event) => setDraft({ ...draft, voucherDate: event.target.value })}
                        className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs tabular-nums text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                      />
                    </label>
                  </div>

                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                      <span>附单据</span>
                      <input
                        required
                        aria-label="原始附件张数"
                        type="number"
                        min="0"
                        value={draft.attachmentCount}
                        onChange={(event) => setDraft({ ...draft, attachmentCount: event.target.value })}
                        className="h-8 w-16 rounded-md border border-slate-300 bg-white px-2 text-center text-xs tabular-nums text-slate-900 outline-none focus:border-[#145369] dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                      />
                      <span>张</span>
                    </label>
                    <div className="hidden items-center gap-1.5 md:flex">
                      <button
                        type="button"
                        onClick={autoBalance}
                        disabled={totals.balanced}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-[#b7d5df] bg-[#e9f3f6]/70 px-2.5 text-xs font-medium text-[#145369] hover:bg-[#e9f3f6] disabled:opacity-45 dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]"
                      >
                        <Calculator className="h-3 w-3" />
                        补平空行
                      </button>
                      <button
                        type="button"
                        onClick={addEntry}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200"
                      >
                        <Plus className="h-3 w-3" />
                        增行
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Desktop Voucher Grid */}
              <div className={`hidden px-5 pb-3 ${splitView ? '@[45rem]:block' : 'md:block'}`}>
                <VoucherSheetTable debit={totals.debit} credit={totals.credit}>
                  {visibleEntries.map((entry, index) => (
                    <Fragment key={index}>
                      <tr className="border-b border-slate-200 dark:border-[#26303d]">
                        <td className="border-r border-slate-300 text-center dark:border-[#344254]">
                          <button
                            type="button"
                            onClick={() => toggleEntryDetails(index)}
                            title="辅助核算、数量与外币"
                            aria-label={`分录 ${index + 1} 高级字段`}
                            className="flex h-12 w-full items-center justify-center gap-0.5 text-slate-500 hover:text-[#145369] dark:text-slate-400 dark:hover:text-[#67c6df]"
                          >
                            {expandedEntries.includes(index) ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                            {index + 1}
                          </button>
                        </td>
                        <td className="border-r border-slate-300 dark:border-[#344254]">
                          <input
                            data-entry-field
                            aria-label={`分录 ${index + 1} 摘要`}
                            list="voucher-summary-suggestions"
                            value={entry.summary}
                            onChange={(event) => changeSummary(index, event.target.value)}
                            placeholder={draft.summary || ''}
                            className="h-12 w-full min-w-0 bg-transparent px-2.5 text-sm outline-none focus:ring-2 focus:ring-inset focus:ring-[#145369] dark:focus:ring-[#67c6df]"
                          />
                        </td>
                        <td className="border-r border-slate-300 dark:border-[#344254]">
                          <VoucherAccountCombobox
                            label={`分录 ${index + 1} 会计科目`}
                            value={entry.accountCode}
                            accountName={entry.accountName}
                            options={enabledAccounts}
                            onChange={(code) => changeAccount(index, code)}
                          />
                          {balanceHint(entry.accountCode)}
                        </td>
                        {(['debit', 'credit'] as const).map((direction) => (
                          <td key={direction} className="p-0">
                            <VoucherAmountCell
                              label={`分录 ${index + 1} ${direction === 'debit' ? '借方' : '贷方'}金额`}
                              value={entry.direction === direction ? entry.amount : ''}
                              onChange={(amount) => {
                                if (amount || entry.direction === direction) updateEntry(index, { direction, amount });
                              }}
                              onBalance={() => balanceRow(index, direction)}
                              onSwap={() => swapRow(index)}
                              onNegate={() => {
                                if (entry.direction === direction) negateRow(index);
                              }}
                            />
                          </td>
                        ))}
                        <td>
                          <button
                            type="button"
                            aria-label={`删除分录 ${index + 1}`}
                            disabled={draft.entries.length <= 2}
                            onClick={() => removeEntry(index)}
                            title="删除分录"
                            className="flex h-8 w-full items-center justify-center text-rose-600 hover:text-rose-700 disabled:opacity-30 dark:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                      {expandedEntries.includes(index) && (
                        <tr>
                          <td colSpan={6}>{renderAdvancedEntryFields(entry, index)}</td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </VoucherSheetTable>
              </div>

              {/* Mobile Voucher Entries */}
              <div className={`space-y-3 p-3 ${splitView ? '@[45rem]:hidden' : 'md:hidden'}`}>
                {draft.entries.map((entry, index) => (
                  <article key={index} className="rounded-md border border-slate-200 p-3 dark:border-[#26303d]">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-semibold">分录 {index + 1}</p>
                      <button type="button" disabled={draft.entries.length <= 2} onClick={() => removeEntry(index)} className="text-xs text-rose-600 disabled:opacity-40 dark:text-rose-300">删除</button>
                    </div>
                    <div className="mt-2.5 grid gap-2.5">
                      <label className="text-xs text-slate-600 dark:text-slate-300">
                        会计科目
                        <VoucherAccountCombobox compact label={`分录 ${index + 1} 会计科目`} value={entry.accountCode} accountName={entry.accountName} options={enabledAccounts} onChange={(code) => changeAccount(index, code)} />
                        {balanceHint(entry.accountCode)}
                      </label>
                      <div className="grid grid-cols-2 gap-2.5">
                        <label className="text-xs text-slate-600 dark:text-slate-300">
                          方向
                          <select value={entry.direction} onChange={(event) => updateEntry(index, { direction: event.target.value as EntryDraft["direction"] })} className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 outline-none dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100">
                            <option value="debit">借方</option>
                            <option value="credit">贷方</option>
                          </select>
                        </label>
                        <label className="text-xs text-slate-600 dark:text-slate-300">
                          金额
                          <input
                            inputMode="decimal"
                            value={entry.amount}
                            onChange={(event) => updateEntry(index, { amount: event.target.value })}
                            onBlur={() => { try { updateEntry(index, { amount: evaluateVoucherAmount(entry.amount) }); } catch (error) { setNotice(String(error)); } }}
                            onKeyDown={(event) => {
                              if (event.nativeEvent.isComposing) return;
                              if (event.key === '~') { event.preventDefault(); negateRow(index); }
                              if (event.key === '=') { event.preventDefault(); balanceRow(index, entry.direction); }
                              if (event.key === ' ') { event.preventDefault(); swapRow(index); }
                            }}
                            className={`mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 outline-none dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100 ${Number(entry.amount) < 0 ? 'voucher-red-amount' : ''}`}
                          />
                        </label>
                      </div>
                      <label className="text-xs text-slate-600 dark:text-slate-300">
                        分录摘要
                        <input list="voucher-summary-suggestions" value={entry.summary} onChange={(event) => changeSummary(index, event.target.value)} className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 outline-none dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100" />
                      </label>
                      <div>
                        <button type="button" onClick={() => toggleEntryDetails(index)} className="inline-flex h-7 items-center gap-1 text-xs text-[#145369] dark:text-[#67c6df]">
                          {expandedEntries.includes(index) ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                          {expandedEntries.includes(index) ? "收起高级字段" : "单据、数量、外币与辅助核算"}
                        </button>
                        {expandedEntries.includes(index) && <div className="mt-2">{renderAdvancedEntryFields(entry, index)}</div>}
                      </div>
                    </div>
                  </article>
                ))}
              </div>

              {/* Balance Status + Compact Metadata Footer */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-5 py-2.5 text-xs dark:border-[#26303d]">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="text-slate-500 dark:text-slate-400">
                    借方 <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{currency(totals.debit)}</strong>
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    贷方 <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{currency(totals.credit)}</strong>
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    差额 <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{currency(totals.difference)}</strong>
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ${
                      totals.invalid
                        ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                        : totals.balanced
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                    }`}
                  >
                    {totals.invalid ? "金额算式有误" : totals.balanced ? "借贷平衡" : "待补平"}
                  </span>
                  <span className="sr-only">
                    金额大写：{totals.invalid ? "金额算式有误" : totals.balanced ? toChineseCurrencyUppercase(totals.debit) : "待借贷平衡后显示"}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  制单：{loadedVoucher ? loadedVoucher.created_by || "未记录" : "当前操作员"}
                </div>
              </div>

              <ul aria-label="录入快捷键" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-slate-200 px-5 py-2 text-[11px] text-slate-600 dark:border-[#26303d] dark:text-slate-300">
                {voucherKeys.map(([key, action]) => <li key={key} className="inline-flex items-center gap-1 whitespace-nowrap"><kbd className="rounded border border-slate-200 bg-slate-50 px-1 font-mono text-slate-800 dark:border-[#344254] dark:bg-[#18202a] dark:text-slate-100">{key}</kbd>{action}</li>)}
              </ul>

              {/* Secondary Collapsible Sections (Below the Sheet) */}
              <div className="divide-y divide-slate-200 border-t border-slate-200 bg-slate-50/50 dark:divide-[#26303d] dark:border-[#26303d] dark:bg-[#19212b]/40">
                <details className="px-5 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-slate-700 dark:text-slate-300">补充信息（来源参考号、总摘要与制单记录）</summary>
                  <div className="grid gap-3 py-3 sm:grid-cols-2">
                    <label className="min-w-0 text-xs text-slate-600 dark:text-slate-300">
                      来源参考号
                      <input
                        value={draft.referenceNumber}
                        onChange={(event) => setDraft({ ...draft, referenceNumber: event.target.value })}
                        placeholder="发票、流水或业务单据编号"
                        className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                      />
                    </label>
                    <label className="min-w-0 text-xs text-slate-600 dark:text-slate-300">
                      摘要
                      <input
                        list="voucher-summary-suggestions"
                        value={draft.summary}
                        onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
                        placeholder="概括本次经济业务"
                        className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 outline-none dark:border-[#344254] dark:bg-[#0e131a] dark:text-slate-100"
                      />
                    </label>
                  </div>
                  <dl className="grid gap-2 border-t border-slate-200/80 py-2.5 text-[11px] text-slate-500 dark:border-[#26303d] dark:text-slate-400 sm:grid-cols-2 lg:grid-cols-4">
                    <div><dt>制单人</dt><dd className="mt-0.5 text-slate-800 dark:text-slate-200">{loadedVoucher ? loadedVoucher.created_by || "未记录" : "当前操作员"}</dd></div>
                    <div><dt>制单时间</dt><dd className="mt-0.5 text-slate-800 dark:text-slate-200">{loadedVoucher ? formatAuditTime(loadedVoucher.created_at) : "保存凭证后生成"}</dd></div>
                    <div><dt>最后修改</dt><dd className="mt-0.5 text-slate-800 dark:text-slate-200">{loadedVoucher ? `${loadedVoucher.modified_by || "未记录"} · ${formatAuditTime(loadedVoucher.modified_at)}` : "保存凭证后生成"}</dd></div>
                    <div><dt>审核信息</dt><dd className="mt-0.5 text-slate-800 dark:text-slate-200">{loadedVoucher ? `${loadedVoucher.approved_by || "未审核"} · ${formatAuditTime(loadedVoucher.approved_at)}` : "未审核"}</dd></div>
                  </dl>
                </details>

                {!splitView && savedAttachments}

                <details className="px-5 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-slate-700 dark:text-slate-300">
                    待归档电子附件（{pendingAttachments.length}）
                  </summary>
                  <div className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                      <Paperclip className="h-3.5 w-3.5 text-[#145369] dark:text-[#67c6df]" />
                      <span>电子附件保存至本机附件库并关联当前凭证。</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => attachmentInputRef.current?.click()}
                      className="inline-flex h-7 self-start items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:border-[#145369] hover:text-[#145369] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 sm:self-auto"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      选择本机文件
                    </button>
                    <input
                      ref={attachmentInputRef}
                      type="file"
                      multiple
                      accept=".pdf,.ofd,.jpg,.jpeg,.png,.xls,.xlsx,.csv,.zip"
                      className="hidden"
                      onChange={stageAttachments}
                    />
                  </div>
                  {pendingAttachments.length > 0 && (
                    <div className="mt-2 grid gap-2 pb-2 sm:grid-cols-2 xl:grid-cols-3">
                      {pendingAttachments.map((file, index) => (
                        <div key={`${file.name}-${file.size}-${file.lastModified}`} className="flex min-w-0 items-start justify-between gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs dark:border-amber-900/60 dark:bg-amber-950/20">
                          <div className="min-w-0">
                            <p className="truncate font-medium" title={file.name}>{file.name}</p>
                            <p className="mt-0.5 text-amber-700 dark:text-amber-300">{formatLocalFileSize(file.size)} · 待保存</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setPendingAttachments((current) => current.filter((_, fileIndex) => fileIndex !== index))}
                            className="shrink-0 text-rose-600 hover:text-rose-700 dark:text-rose-300"
                            title="移除待保存附件"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </details>

                <details className="px-5 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-slate-700 dark:text-slate-300">
                    业务标签（已选 {selectedTagIds.length}）
                  </summary>
                  <div className="py-2">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                        <Tag className="h-3.5 w-3.5 text-[#145369] dark:text-[#67c6df]" />
                        业务标签（可选）
                      </span>
                      <button type="button" onClick={() => navigate("/settings/tags")} className="text-xs text-[#145369] hover:underline dark:text-[#67c6df]">
                        前往标签档案
                      </button>
                    </div>
                    {selectableVoucherTags.length > 0 ? (
                      <div className="mt-2 flex min-w-0 flex-wrap gap-1.5">
                        {selectableVoucherTags.map((tag) => {
                          const selected = selectedTagIds.includes(tag.id);
                          return (
                            <button
                              key={tag.id}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => {
                                setDirty(true);
                                setSelectedTagIds((current) => toggleVoucherTagId(current, tag.id));
                              }}
                              className={`inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-md border px-2.5 text-xs ${tagColorClassName(tag.color_name, selected)}`}
                            >
                              <span className="truncate">{tag.name}</span>
                              {tag.is_enabled !== 1 && <span className="shrink-0 opacity-70">已停用</span>}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">当前账套暂无可用的凭证标签。</p>
                    )}
                  </div>
                </details>
              </div>

              <footer className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-5 py-3 dark:border-[#26303d] dark:bg-[#141b23]">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {loadedVoucher
                    ? `最后修改：${loadedVoucher.modified_by || "未修改"} · 审核：${loadedVoucher.approved_by || "未审核"}`
                    : "草稿保存后可在凭证清单审核"}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => navigate("/vouchers")}
                    className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-3 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    value="save-and-new"
                    disabled={saving || !totals.balanced || Boolean(businessTagReadError || auxiliaryReadError || currencyReadError)}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-[#145369] bg-white px-3 text-xs font-medium text-[#145369] hover:bg-[#e9f3f6]/60 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#67c6df] dark:bg-[#141b23] dark:text-[#67c6df] dark:hover:bg-[#132b36]"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    保存并新增
                  </button>
                  <button
                    type="submit"
                    value="save-and-close"
                    disabled={saving || !totals.balanced || Boolean(businessTagReadError || auxiliaryReadError || currencyReadError)}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-200 dark:hover:bg-[#1c2430]"
                  >
                    <Save className="h-3.5 w-3.5" />
                    保存并关闭
                  </button>
                  <button
                    type="submit"
                    value="save"
                    disabled={saving || !totals.balanced || Boolean(businessTagReadError || auxiliaryReadError || currencyReadError)}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-[#145369] px-3.5 text-xs font-medium text-white hover:bg-[#0f4052] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#1e738e] dark:hover:bg-[#2487a6]"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? "保存中" : mode === "edit" ? "保存修改" : "保存草稿"}
                  </button>
                </div>
              </footer>
            </fieldset>
          </form>
          </div>
        )}
      </section>
      {(showShortcuts || showCalculator) && <>
        <div className="fixed inset-0 z-40" onClick={() => { setShowShortcuts(false); setShowCalculator(false); }} />
        <section role="dialog" aria-label={showShortcuts ? '键盘快捷操作' : '金额计算器'} className="animate-fade-in fixed right-5 top-28 z-50 max-h-[calc(100vh-9rem)] w-[min(360px,calc(100vw-2.5rem))] overflow-auto rounded-lg border border-slate-200 bg-white p-4 shadow-elevated dark:border-[#344254] dark:bg-[#1a232e]">
          <header className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">{showShortcuts ? '键盘快捷操作' : '金额计算器'}</h2><button type="button" aria-label="关闭工具" onClick={() => { setShowShortcuts(false); setShowCalculator(false); }} className="h-7 rounded px-2 text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-[#222c3a]">关闭</button></header>
          {showShortcuts ? <dl className="text-xs">{[
            ['跳至下一格', 'Tab / Enter'], ['返回上一格', 'Shift + Tab'], ['切换科目选项', '↑ / ↓'], ['新增科目', 'F10'], ['补平当前金额', '='], ['借贷方向对调', '空格'], ['金额取反（红字）', '~'], ['复制首行摘要', '// 或 、、'], ['复制上一行摘要', '.. 或 。。'], ['选择凭证模板', 'Ctrl + Q'], ['保存草稿', 'Ctrl / ⌘ + S'], ['保存并新增', 'Ctrl / ⌘ + Shift + S / F12'],
          ].map(([label, key]) => <div key={label} className="flex items-center justify-between gap-3 border-b border-slate-100 py-2 last:border-0 dark:border-[#26303d]"><dt>{label}</dt><dd className="text-right font-mono text-slate-600 dark:text-slate-300">{key}</dd></div>)}</dl>
          : <div><input autoFocus aria-label="计算算式" value={calculatorExpression} onChange={event => setCalculatorExpression(event.target.value)} className="h-9 w-full rounded-md border border-slate-300 bg-transparent px-3 font-mono text-sm dark:border-[#344254]" /><output className="mt-3 block break-all text-right font-mono text-lg tabular-nums">{(() => { try { return evaluateVoucherAmount(calculatorExpression) || '0.00'; } catch { return '算式未完成'; } })()}</output></div>}
        </section>
      </>}
    </main>
  );
}

export function VoucherCreateWorkspace() {
  return <ScopedVoucherEntryWorkspace mode="create" />;
}
export function VoucherEditWorkspace() {
  return <ScopedVoucherEntryWorkspace mode="edit" />;
}

function ScopedVoucherEntryWorkspace({ mode }: { mode: 'create' | 'edit' }) {
  const location = useLocation();
  const companyId = useCompanyStore(state => state.selectedCompanyId);
  const periodId = usePeriodStore(state => state.currentPeriodId);
  const userId = useAuthStore(state => state.user?.id);
  const key = workspaceKey(workspaceScope(userId, companyId, periodId), workspacePath(location.pathname, location.search));
  return <VoucherEntryWorkspace key={key} mode={mode} />;
}
