import { confirmAction } from '../../components/ui/ConfirmDialog'
import { WorkspaceRulesButton } from '../../components/operations/WorkspaceRulesButton'
import { ArchiveRestore, ArrowLeft, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { OperationalExportActions } from "../../components/operations/OperationalExportActions";
import { OperationalPagination } from "../../components/operations/OperationalPagination";
import { paginateOperationalRows } from "../../lib/operationalPagination";
import { isTauri } from "../../lib/tauri";
import { useCompanyStore } from "../../stores/companyStore";
import { usePeriodStore } from "../../stores/periodStore";
import { useVoucherStore, type Voucher } from "../../stores/voucherStore";

function money(value: number) {
  return new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}
function daysSince(value: string | null) {
  const timestamp = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(timestamp) ? Math.max(0, Math.floor((Date.now() - timestamp) / 86400000)) : null;
}
function statusLabel(status: string) {
  return status === "draft" ? "待审核" : status === "approved" ? "已审核" : status === "reversed" ? "已红冲" : status || "未记录";
}
function deletedAt(value: string | null) {
  return value ? value.replace("T", " ").slice(0, 16) : "未记录";
}

export function VoucherRecycleWorkspace() {
  const navigate = useNavigate();
  const selectedCompanyId = useCompanyStore(state => state.selectedCompanyId);
  const selectedCompany = useCompanyStore(state => state.companies.find(company => company.id === state.selectedCompanyId));
  const companyId = selectedCompanyId || (isTauri ? null : "browser-preview-company");
  const periods = usePeriodStore(state => state.periods);
  const getDeletedVouchers = useVoucherStore(state => state.getDeletedVouchers);
  const restoreVoucher = useVoucherStore(state => state.restoreVoucher);
  const [deletedVouchers, setDeletedVouchers] = useState<Voucher[]>([]);
  const [loadedCompany, setLoadedCompany] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");
  const [scope, setScope] = useState<"all" | "recent" | "attachments" | "older">("all");
  const [periodFilter, setPeriodFilter] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const companyRef = useRef(companyId);
  companyRef.current = companyId;
  const requestRef = useRef(0);
  const actionRef = useRef(0);
  const ready = Boolean(companyId && loadedCompany === companyId && !loading && !readError);
  const vouchers = useMemo(() => ready ? deletedVouchers : [], [ready, deletedVouchers]);

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    const active = () => companyRef.current === companyId && requestRef.current === request;
    setDeletedVouchers([]);
    setLoadedCompany(null);
    setReadError(null);
    setLoading(true);
    try {
      if (!companyId) return;
      const rows = await getDeletedVouchers(companyId);
      if (active()) setDeletedVouchers(rows);
    } catch (error) {
      if (active()) setReadError("凭证回收箱读取失败：" + String(error));
    } finally {
      if (active()) { setLoading(false); setLoadedCompany(companyId); }
    }
  }, [companyId, getDeletedVouchers]);
  useEffect(() => {
    setRestoringId(null); setNotice(null); setPeriodFilter(""); setPage(1);
    actionRef.current += 1;
    void refresh();
  }, [refresh]);
  useEffect(() => () => { requestRef.current += 1; actionRef.current += 1; }, []);

  const filteredVouchers = useMemo(() => vouchers.filter(voucher => {
    const term = keyword.trim().toLowerCase();
    const age = daysSince(voucher.deleted_at);
    const searchable = [voucher.voucher_number, voucher.summary, voucher.voucher_date, statusLabel(voucher.status), ...voucher.entries.flatMap(entry => [entry.account_code, entry.account_name, entry.summary])].join(" ").toLowerCase();
    return (!term || searchable.includes(term))
      && (!periodFilter || voucher.period_id === periodFilter)
      && (scope === "all" || (scope === "recent" && age !== null && age <= 7) || (scope === "older" && age !== null && age > 30) || (scope === "attachments" && voucher.attachment_count > 0));
  }), [keyword, periodFilter, scope, vouchers]);
  const recyclePage = useMemo(() => paginateOperationalRows(filteredVouchers, page, pageSize), [filteredVouchers, page, pageSize]);
  const exportHeaders = ["凭证号", "凭证日期", "摘要", "分录数", "借方金额", "贷方金额", "附件数", "原状态", "删除时间"];
  const exportRows = filteredVouchers.map(voucher => [voucher.voucher_number, voucher.voucher_date, voucher.summary || "", voucher.entries.length, voucher.total_debit, voucher.total_credit, voucher.attachment_count, statusLabel(voucher.status), deletedAt(voucher.deleted_at)]);
  const periodChoices = Array.from(new Map(vouchers.map(voucher => [voucher.period_id, voucher.voucher_date.slice(0, 7)])).entries()).sort((a, b) => b[1].localeCompare(a[1]));

  const restore = async (voucher: Voucher) => {
    if (!companyId || !ready || restoringId !== null) return;
    if (!await confirmAction("确认恢复凭证 " + voucher.voucher_number + " 到原账期 " + voucher.voucher_date.slice(0, 7) + " 吗？原分录与凭证号保持不变。")) return;
    const request = ++actionRef.current;
    const active = () => companyRef.current === companyId && actionRef.current === request;
    setRestoringId(voucher.id);
    try {
      await restoreVoucher(voucher.id, companyId);
      if (!active()) return;
      await refresh();
      if (active()) setNotice("凭证 " + voucher.voucher_number + " 已恢复到原账期，请在会计凭证中复核。");
    } catch (error) {
      if (active()) setNotice("恢复凭证失败：" + String(error));
    } finally {
      if (active()) setRestoringId(null);
    }
  };
  const restoreButton = (voucher: Voucher) => {
    const originalPeriod = periods.find(period => period.company_id === companyId && period.id === voucher.period_id);
    const locked = isTauri && originalPeriod?.status !== "open";
    return <button type="button" aria-label={restoringId === voucher.id ? "正在恢复" : "恢复凭证"} disabled={!ready || restoringId !== null || locked} onClick={() => void restore(voucher)} title={locked ? "原账期已结账或状态未读取，不能恢复" : "恢复到原账期"} className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-300 px-2.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#2e3a4a]"><ArchiveRestore className="h-3.5 w-3.5" /><span className="lg:hidden xl:inline">{restoringId === voucher.id ? "正在恢复" : "恢复凭证"}</span></button>;
  };
  const entries = (voucher: Voucher) => <details className="mt-1 text-xs"><summary className="cursor-pointer text-slate-600 dark:text-slate-300">{voucher.entries.length} 条原始分录</summary><ol className="mt-2 space-y-1">{voucher.entries.map(entry => <li key={entry.id} className="break-words"><span className="font-mono">{entry.account_code}</span> {entry.account_name} · {entry.direction === "debit" ? "借" : "贷"} <span className={entry.amount < 0 ? "text-red-700 dark:text-red-300" : ""}>{money(entry.amount)}</span><p>{entry.summary}</p></li>)}</ol></details>;

  return <main className="min-h-full min-w-0 bg-white text-slate-900 dark:bg-[#141b23] dark:text-slate-100">
    <section data-operational-export-root className="min-w-0 bg-white dark:bg-[#141b23]">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-[#26303d]">
        <h1 className="flex items-center gap-2 text-base font-semibold"><ArchiveRestore className="h-4 w-4" />凭证回收箱</h1>
        <div className="flex flex-wrap gap-2">
          <WorkspaceRulesButton><div className="max-w-prose space-y-2 py-2 leading-5 text-slate-600 dark:text-slate-300"><p>恢复操作只会取消软删除标记并恢复到原有凭证状态，不会审核、反审核、重编号或自动修改分录。</p><p>恢复受原账期状态及恢复权限约束。本页不提供永久删除。</p></div></WorkspaceRulesButton>
          <OperationalExportActions sourceResource="vouchers" title="凭证回收箱清单" companyName={selectedCompany?.name} exportHeaders={exportHeaders} exportRows={exportRows} onNotice={setNotice} disabled={!ready || restoringId !== null} />
          <button type="button" disabled={loading || restoringId !== null} onClick={() => void refresh()} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium disabled:opacity-50 dark:border-[#2e3a4a]"><RefreshCw className="h-3.5 w-3.5" />刷新</button>
          <button type="button" onClick={() => navigate("/vouchers")} className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-2.5 text-xs font-medium dark:border-[#2e3a4a]"><ArrowLeft className="h-3.5 w-3.5" />会计凭证</button>
        </div>
      </header>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-slate-200 px-4 py-2 text-xs dark:border-[#26303d]">
        <span className="min-w-0 break-words">{selectedCompany?.name || "未选择账套"} · 全部账期</span>
        {ready && <span>回收凭证 {vouchers.length} 张</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 text-xs dark:border-[#26303d]">
        <div className="flex flex-wrap" role="group" aria-label="回收范围">{([["all", "全部"], ["recent", "近 7 天"], ["attachments", "含附件"], ["older", "超过 30 天"]] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={scope === id} onClick={() => { setScope(id); setPage(1); }} className={"h-8 border-b-2 px-3 font-medium " + (scope === id ? "border-[#145369] text-[#145369] dark:border-[#67c6df] dark:text-[#67c6df]" : "border-transparent text-slate-600 dark:text-slate-300")}>{label}</button>)}</div>
        <select aria-label="原凭证账期" value={periodFilter} onChange={event => { setPeriodFilter(event.target.value); setPage(1); }} className="h-8 max-w-full rounded-md border border-slate-300 bg-transparent px-2 dark:border-[#2e3a4a]"><option value="">全部账期</option>{periodChoices.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-slate-300 px-2.5 dark:border-[#2e3a4a]"><Search className="h-3.5 w-3.5 shrink-0" /><input type="search" aria-label="搜索回收凭证" value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1); }} placeholder="凭证号 / 摘要 / 科目" className="min-w-0 flex-1 bg-transparent outline-none" /></label>
      </div>
      {notice && <p role="status" className="border-b border-slate-200 px-3 py-2 text-xs dark:border-[#26303d]">{notice}</p>}
      {!companyId ? <p className="p-6 text-center text-sm">请选择账套后查看凭证回收箱。</p> : loading || loadedCompany !== companyId ? <p className="p-6 text-center text-sm">正在读取已删除凭证...</p> : readError ? <p role="alert" className="p-6 text-sm text-red-700 dark:text-red-300">{readError}</p> : <>
        <div className="hidden lg:block"><table className="w-full table-fixed text-left text-xs" aria-label="凭证回收箱清单">
          <thead className="bg-slate-50 text-slate-600 dark:bg-[#18202a] dark:text-slate-300"><tr>{["凭证号", "原账期 / 日期", "摘要及分录", "借方金额", "贷方金额", "原状态", "删除时间", "操作"].map((label, index) => <th key={label} className={"px-2 py-2 font-medium " + ([3, 4, 7].includes(index) ? "text-right" : "")} style={{ width: [12, 11, 22, 11, 11, 8, 14, 11][index] + "%" }}>{label}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#26303d]">{recyclePage.rows.map(voucher => <tr key={voucher.id} className="align-top">
            <td className="break-words px-2 py-2 font-mono">{voucher.voucher_number}</td><td className="break-words px-2 py-2">{voucher.voucher_date}<p className="mt-1 text-slate-500 dark:text-slate-400">附件 {voucher.attachment_count} 张</p></td>
            <td className="break-words px-2 py-2">{voucher.summary || "未填写摘要"}{entries(voucher)}</td>
            <td className={"break-all px-2 py-2 text-right tabular-nums " + (voucher.total_debit < 0 ? "text-red-700 dark:text-red-300" : "")}>{money(voucher.total_debit)}</td>
            <td className={"break-all px-2 py-2 text-right tabular-nums " + (voucher.total_credit < 0 ? "text-red-700 dark:text-red-300" : "")}>{money(voucher.total_credit)}</td>
            <td className="px-2 py-2">{statusLabel(voucher.status)}</td><td className="break-words px-2 py-2">{deletedAt(voucher.deleted_at)}<p className="mt-1 text-slate-500 dark:text-slate-400">{daysSince(voucher.deleted_at) === null ? "时长未知" : daysSince(voucher.deleted_at) + " 天前"}</p></td>
            <td className="px-2 py-2 text-right">{restoreButton(voucher)}</td>
          </tr>)}</tbody>
        </table></div>
        <div className="divide-y divide-slate-200 lg:hidden dark:divide-[#26303d]">{recyclePage.rows.map(voucher => <article key={voucher.id} className="min-w-0 space-y-2 p-3 text-xs"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-mono text-sm">{voucher.voucher_number}</h2><span>{statusLabel(voucher.status)}</span></div><p>{voucher.voucher_date} · 附件 {voucher.attachment_count} 张</p><p className="break-words">{voucher.summary}</p>{entries(voucher)}<div className="grid grid-cols-2 gap-3"><p>借方金额<span className={"mt-1 block tabular-nums " + (voucher.total_debit < 0 ? "text-red-700 dark:text-red-300" : "")}>{money(voucher.total_debit)}</span></p><p>贷方金额<span className={"mt-1 block tabular-nums " + (voucher.total_credit < 0 ? "text-red-700 dark:text-red-300" : "")}>{money(voucher.total_credit)}</span></p></div><p className="break-words text-slate-500 dark:text-slate-400">删除时间：{deletedAt(voucher.deleted_at)}</p>{restoreButton(voucher)}</article>)}</div>
        {filteredVouchers.length === 0 && <p className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">当前筛选没有已删除凭证。</p>}
        <OperationalPagination page={recyclePage} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1); }} />
      </>}
    </section>
  </main>;
}
