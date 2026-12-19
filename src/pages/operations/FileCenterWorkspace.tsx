import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileCheck2,
  FileClock,
  FileSearch,
  FileUp,
  Link2,
  Paperclip,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { OperationalExportActions } from "../../components/operations/OperationalExportActions";
import { OperationalPagination } from "../../components/operations/OperationalPagination";
import { ImportFailuresDialog } from "../../components/operations/ImportFailuresDialog";
import { cn } from "../../lib/utils";
import {
  loadBrowserPreviewOpenPeriod,
  previewPeriodLabel,
} from "../../lib/browserPreviewPeriod";
import {
  formatLocalFileSize,
  recordLocalImportJob,
  removeLocalImportJob,
  updateLocalImportJobValidation,
  useLocalImportJobs,
  type LocalFileStatus,
  type LocalImportJob,
} from "../../lib/localFileRegistry";
import {
  recordAuditLog,
  useAuditLogs,
  type ExportJob,
} from "../../lib/exportJobs";
import {DownloadWorkspace} from './DownloadWorkspace';
import {AttachmentWorkspace} from './AttachmentWorkspace';
import { paginateOperationalRows } from "../../lib/operationalPagination";
import { isTauri } from "../../lib/tauri";
import { useCompanyStore } from "../../stores/companyStore";
import { usePeriodStore } from "../../stores/periodStore";

type FileScope = { companyId: string; period: string };

const sourceModules = [
  "发票采集",
  "银行流水",
  "原始单据",
  "会计凭证",
  "税务申报",
  "其他资料",
];

function useFileScope() {
  const selectedCompanyId = useCompanyStore((state) => state.selectedCompanyId);
  const selectedCompany = useCompanyStore((state) =>
    state.companies.find((company) => company.id === state.selectedCompanyId),
  );
  const periods = usePeriodStore((state) => state.periods);
  const currentPeriodId = usePeriodStore((state) => state.currentPeriodId);
  const fetchPeriods = usePeriodStore((state) => state.fetchPeriods);
  const currentPeriod = periods.find((item) => item.id === currentPeriodId);
  const browserPeriod = isTauri
    ? undefined
    : loadBrowserPreviewOpenPeriod(selectedCompanyId);
  const companyId =
    selectedCompanyId || (isTauri ? "" : "browser-preview-company");
  const period =
    previewPeriodLabel(currentPeriod?.company_id === companyId ? currentPeriod : undefined) ||
    previewPeriodLabel(browserPeriod) ||
    "";

  useEffect(() => {
    if (isTauri && selectedCompanyId) void fetchPeriods(selectedCompanyId);
  }, [fetchPeriods, selectedCompanyId]);

  return {
    scope: {
      companyId: companyId || "未选择账套",
      period: period || "未选择账期",
    } satisfies FileScope,
    ready: Boolean(selectedCompanyId && selectedCompany && period),
    period,
    companyName: selectedCompany?.name,
    periodOpen: (currentPeriod?.company_id === companyId ? currentPeriod : browserPeriod)?.status === 'open',
  };
}

function statusClass(status: LocalFileStatus | ExportJob["status"]) {
  if (status === "已关联" || status === "已写入" || status === "已完成")
    return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-300";
  if (status === "已校验" || status === "待确认")
    return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300";
  return "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300";
}

function StatusPill({
  status,
}: {
  status: LocalFileStatus | ExportJob["status"];
}) {
  return (
    <span
      className={cn(
        "inline-flex border px-2 py-0.5 text-xs",
        statusClass(status),
      )}
    >
      {status}
    </span>
  );
}

function WorkspaceHeader({
  icon,
  title,
  description,
  period,
  actions,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  period: string;
  actions: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {icon}
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {title}
          </h1>
        </div>
        <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">
          {description}
        </p>
        <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
          当前范围：{period || "请先在顶部选择账套和账期"}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </header>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs leading-5 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
      {children}
    </div>
  );
}

function EmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="border border-dashed border-slate-300 px-4 py-12 text-center dark:border-slate-700">
      <FileSearch className="mx-auto h-5 w-5 text-slate-400" />
      <div className="mt-2 text-sm font-medium text-slate-700 dark:text-slate-200">
        {title}
      </div>
      <p className="mx-auto mt-1 max-w-xl text-xs leading-5 text-slate-500 dark:text-slate-400">
        {description}
      </p>
    </div>
  );
}

export function AttachmentCenterWorkspace() {
  const { scope, ready, companyName, periodOpen } = useFileScope();
  return <AttachmentWorkspace scope={scope} enabled={ready} companyName={companyName} periodOpen={periodOpen} />;
}
function ImportRowActions({
  job,
  onValidate,
  onRemove,
  onFailures,
}: {
  job: LocalImportJob;
  onValidate: (job: LocalImportJob) => void;
  onRemove: (job: LocalImportJob) => void;
  onFailures: (job: LocalImportJob) => void;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {job.failureRows?.length > 0 && <button type="button" onClick={() => onFailures(job)} className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 px-2 text-xs text-slate-700 hover:bg-slate-50 dark:border-[#344254] dark:text-slate-200 dark:hover:bg-[#18202a]">
        <FileSearch aria-hidden="true" className="h-3.5 w-3.5" />失败详情
      </button>}
      <button
        type="button"
        disabled={job.status !== "待确认"}
        onClick={() => onValidate(job)}
        className="inline-flex h-7 items-center gap-1 border border-sky-300 px-2 text-xs text-sky-700 hover:bg-sky-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-sky-800 dark:text-[#67c6df] dark:hover:bg-sky-950/30"
      >
        <FileCheck2 className="h-3.5 w-3.5" />
        人工校验
      </button>
      <button
        type="button"
        onClick={() => onRemove(job)}
        className="inline-flex h-7 items-center gap-1 border border-rose-300 px-2 text-xs text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/30"
      >
        <Trash2 className="h-3.5 w-3.5" />
        移除批次
      </button>
    </div>
  );
}

export function ImportHistoryWorkspace() {
  const { scope, ready, period, companyName } = useFileScope();
  const jobs = useLocalImportJobs(scope);
  const uploadRef = useRef<HTMLInputElement>(null);
  const [moduleName, setModuleName] = useState("发票采集");
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState("全部状态");
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [failureJobId, setFailureJobId] = useState<string | null>(null);
  const failureJob = jobs.find(job => job.id === failureJobId && job.companyId === scope.companyId && job.period === scope.period);

  const filteredJobs = useMemo(() => {
    const normalized = keyword.trim().toLowerCase();
    return jobs.filter((job) => {
      const matchesStatus = status === "全部状态" || job.status === status;
      const haystack = [
        job.fileName,
        job.moduleName,
        job.operation,
        job.fileFormat,
        job.validationNote,
        ...job.columnPreview,
      ]
        .join(" ")
        .toLowerCase();
      return matchesStatus && (!normalized || haystack.includes(normalized));
    });
  }, [jobs, keyword, status]);
  const importPage = useMemo(
    () => paginateOperationalRows(filteredJobs, page, pageSize),
    [filteredJobs, page, pageSize],
  );
  const exportHeaders = [
    "导入文件",
    "格式",
    "大小",
    "目标模块",
    "操作",
    "预览行数",
    "表头字段",
    "校验结果",
    "写入行数",
    "失败行数",
    "登记人",
    "登记时间",
    "状态",
  ];
  const exportRows = useMemo(
    () =>
      filteredJobs.map((job) => [
        job.fileName,
        job.fileFormat,
        formatLocalFileSize(job.fileSize),
        job.moduleName,
        job.operation,
        job.rowCount === null ? "仅登记元数据" : `${job.rowCount} 行`,
        job.columnPreview.join("、") || "等待字段映射",
        job.validationNote,
        `${job.writtenRowCount || 0} 行`,
        `${job.failedRowCount || 0} 行`,
        job.operator,
        job.createdAt,
        job.status,
      ]),
    [filteredJobs],
  );

  const metrics = useMemo(
    () => ({
      pending: jobs.filter((job) => job.status === "待确认").length,
      verified: jobs.filter((job) => job.status === "已校验").length,
      written: jobs
        .filter((job) => job.status === "已写入")
        .reduce((sum, job) => sum + (job.writtenRowCount || 0), 0),
    }),
    [jobs],
  );

  const handleImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (files.length === 0) return;
    if (!ready) {
      setNotice("请先在顶部选择账套和账期，再登记导入批次。");
      return;
    }
    try {
      const created = await Promise.all(
        files.map((file) =>
          recordLocalImportJob({
            ...scope,
            moduleName,
            operation: "导入批次登记",
            file,
          }),
        ),
      );
      const completed = created.filter(Boolean).length;
      files.forEach((file) =>
        recordAuditLog({
          module: "导入历史",
          action: "登记导入批次",
          object: `${moduleName} - ${file.name}`,
          level: "中",
          result: "待审批",
          status: "待确认",
          attachment: file.name,
        }),
      );
      setNotice(
        `已登记 ${completed} 个本机导入批次并计算校验值。请先人工校验，再回到目标业务模块完成字段映射与写入。`,
      );
    } catch (error) {
      setNotice(`登记导入批次失败：${String(error)}`);
    }
  };

  const validateJob = async (job: LocalImportJob) => {
    try {
      const updated = await updateLocalImportJobValidation(job.id, scope.companyId);
      if (!updated) {
        setNotice("未找到该导入批次，无法完成校验。");
        return;
      }
      recordAuditLog({
        module: "导入历史",
        action: "人工校验导入批次",
        object: job.fileName,
        level: "中",
        attachment: job.fileName,
      });
      setNotice(
        "已记录人工表头与行数校验。此操作不会字段映射、写入账套或调用外部系统。",
      );
    } catch (error) {
      setNotice(`校验导入批次失败：${String(error)}`);
    }
  };

  const removeJob = async (job: LocalImportJob) => {
    try {
      if (!await removeLocalImportJob(job.id, scope.companyId)) {
        setNotice("未找到该导入批次，无法移除。");
        return;
      }
      recordAuditLog({
        module: "导入历史",
        action: "移除导入批次",
        object: job.fileName,
        level: "中",
        result: "待审批",
        status: "待确认",
        attachment: job.fileName,
      });
      setNotice("已移除本机导入批次登记，不会删除原始文件或已写入的业务数据。");
    } catch (error) {
      setNotice(`移除导入批次失败：${String(error)}`);
    }
  };

  return (
    <main className="min-h-full bg-slate-50 p-3 text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
      <section
        data-operational-export-root
        className="border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#141b23]"
      >
        <WorkspaceHeader
          icon={<FileUp className="h-4 w-4 text-[#145369] dark:text-sky-400" />}
          title="导入历史"
          description="集中登记导入文件、表头预览、人工校验和错误留痕；写入必须在对应业务模块明确完成。"
          period={period}
          actions={
            <>
              <OperationalExportActions sourceResource="settings"
                title="导入批次清单"
                companyName={companyName}
                periodLabel={period}
                exportHeaders={exportHeaders}
                exportRows={exportRows}
                onNotice={setNotice}
              />
              <button
                type="button"
                onClick={() => setNotice("导入批次已按当前账套与账期刷新。")}
                className="inline-flex h-8 items-center gap-1 border border-slate-300 px-3 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                刷新
              </button>
              <button
                type="button"
                onClick={() => uploadRef.current?.click()}
                className="inline-flex h-8 items-center gap-1 bg-[#145369] px-3 text-xs font-medium text-white hover:bg-[#0f4052]"
              >
                <Upload className="h-3.5 w-3.5" />
                登记导入批次
              </button>
            </>
          }
        />
        <input
          ref={uploadRef}
          onChange={(event) => void handleImport(event)}
          type="file"
          multiple
          className="hidden"
          accept=".xlsx,.csv,.pdf,.ofd"
        />
        {notice && <Notice>{notice}</Notice>}
        <dl className="flex flex-wrap gap-x-5 gap-y-1 border-b border-slate-200 px-3 py-2 text-xs dark:border-[#26303d]">
          <div className="flex gap-1"><dt>导入批次</dt><dd className="font-semibold tabular-nums">{jobs.length} 个</dd></div>
          <div className="flex gap-1"><dt>待人工校验</dt><dd className="font-semibold tabular-nums">{metrics.pending} 个</dd></div>
          <div className="flex gap-1"><dt>已校验</dt><dd className="font-semibold tabular-nums">{metrics.verified} 个</dd></div>
          <div className="flex gap-1"><dt>已写入行数</dt><dd className="font-semibold tabular-nums">{metrics.written} 行</dd></div>
        </dl>
        <div className="grid gap-2 border-b border-slate-200 p-3 dark:border-slate-800 lg:grid-cols-[minmax(0,1fr)_160px_150px]">
          <input
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              setPage(1);
            }}
            placeholder="搜索文件名、来源模块、表头字段"
            className="h-8 w-full border border-slate-300 bg-white px-3 text-xs outline-none focus:border-sky-500 dark:border-slate-700 dark:bg-[#0f0f0f]"
          />
          <select
            aria-label="导入来源模块"
            value={moduleName}
            onChange={(event) => setModuleName(event.target.value)}
            className="h-8 border border-slate-300 bg-white px-2 text-xs outline-none focus:border-sky-500 dark:border-slate-700 dark:bg-[#0f0f0f]"
          >
            {sourceModules.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
          <select
            aria-label="导入任务状态"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(1);
            }}
            className="h-8 border border-slate-300 bg-white px-2 text-xs outline-none focus:border-sky-500 dark:border-slate-700 dark:bg-[#0f0f0f]"
          >
            <option>全部状态</option>
            <option>待确认</option>
            <option>已校验</option>
            <option>已写入</option>
            <option>异常</option>
          </select>
        </div>
        <div className="hidden p-3 lg:block">
          {filteredJobs.length === 0 ? (
            <EmptyState
              title="当前范围没有导入批次"
              description="支持登记 CSV、XLSX、PDF 和 OFD 文件；可解析文件将显示表头和行数预览。"
            />
          ) : (
            <table className="w-full table-fixed text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 dark:bg-[#202020] dark:text-slate-300">
                <tr>
                  <th className="w-[23%] px-3 py-2 font-medium">导入文件</th>
                  <th className="w-[13%] px-3 py-2 font-medium">目标模块</th>
                  <th className="w-[18%] px-3 py-2 font-medium">预览</th>
                  <th className="w-[24%] px-3 py-2 font-medium">校验结果</th>
                  <th className="w-[10%] px-3 py-2 font-medium">状态</th>
                  <th className="w-[12%] px-3 py-2 text-right font-medium">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {importPage.rows.map((job) => (
                  <tr
                    key={job.id}
                    className="border-t border-slate-100 align-top dark:border-slate-800"
                  >
                    <td className="break-words px-3 py-3">
                      <div className="font-medium text-slate-800 dark:text-slate-100">
                        {job.fileName}
                      </div>
                      <div className="mt-1 text-slate-500 dark:text-slate-400">
                        {job.fileFormat} · {formatLocalFileSize(job.fileSize)} ·{" "}
                        {job.createdAt}
                      </div>
                    </td>
                    <td className="break-words px-3 py-3 text-slate-600 dark:text-slate-300">
                      {job.moduleName}
                    </td>
                    <td className="break-words px-3 py-3 text-slate-600 dark:text-slate-300">
                      <div>
                        {job.rowCount === null
                          ? "仅登记元数据"
                          : `${job.rowCount} 行`}
                      </div>
                      <div className="mt-1 text-slate-500 dark:text-slate-400">
                        {job.columnPreview.join("、") || "等待字段映射"}
                      </div>
                    </td>
                    <td className="break-words px-3 py-3 text-slate-600 dark:text-slate-300">
                      {job.validationNote}
                    </td>
                    <td className="px-3 py-3">
                      <StatusPill status={job.status} />
                    </td>
                    <td className="px-3 py-3">
                      <ImportRowActions
                        job={job}
                        onValidate={validateJob}
                        onRemove={removeJob}
                        onFailures={job => setFailureJobId(job.id)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="space-y-2 p-3 lg:hidden">
          {filteredJobs.length === 0 ? (
            <EmptyState
              title="当前范围没有导入批次"
              description="请先登记导入文件。"
            />
          ) : (
            importPage.rows.map((job) => (
              <article
                key={job.id}
                className="border border-slate-200 p-3 dark:border-slate-800"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="break-words text-sm font-medium">
                      {job.fileName}
                    </div>
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {job.moduleName} ·{" "}
                      {job.rowCount === null
                        ? "仅登记元数据"
                        : `${job.rowCount} 行`}
                    </div>
                  </div>
                  <StatusPill status={job.status} />
                </div>
                <div className="mt-2 break-words text-xs leading-5 text-slate-600 dark:text-slate-300">
                  {job.validationNote}
                </div>
                <div className="mt-3">
                  <ImportRowActions
                    job={job}
                    onValidate={validateJob}
                    onRemove={removeJob}
                    onFailures={job => setFailureJobId(job.id)}
                  />
                </div>
              </article>
            ))
          )}
        </div>
        <OperationalPagination
          page={importPage}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      </section>
      {failureJob && <ImportFailuresDialog key={failureJob.id} job={failureJob} onClose={() => setFailureJobId(null)} />}
    </main>
  );
}

export function DownloadCenterWorkspace() {
  return <DownloadWorkspace scopeKind="account" />;
}
