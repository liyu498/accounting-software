# 设计与开发协作工单：P4-C 自定义确认弹窗与专项 A（Phase-4）UI 收官

> **使用方式**：
> 1. **Antigravity（总设计）** 已填写 **Section 1**。
> 2. **Codex（工程实现）** 按规格实现，并回填 **Section 2**。
> 3. **Antigravity** 完成关口验收、目视检查截图，并填写 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-19-p4c-custom-confirm-dialogs-and-ui-closeout`
- **所属阶段**：专项 A（Phase-4：UI 简洁时尚化 & 去 AI 味大瘦身）**收官工单**
- **前置基线**：`codex/release-1.0.0-readiness` @ `584afca`（已完成 P4-A 壳层瘦身/门面去卡片化、P4-B 录凭证实时余额与单据对照分屏及全库 `detect.mjs` 零警告）
- **关联模块**：全站通用交互反馈（`ConfirmDialog`、`Toast`、`App.tsx` 加载画布）、40 个业务工作区及 27 个 Playwright 专项验收脚本
- **核心目标（一句话）**：彻底消灭全库 **40 个文件共 60 处**原生 `window.confirm(...)` 浏览器弹窗，统一替换为遵循桌面设计系统与浏览器 Top Layer 层叠规范的无障碍自定义确认框（`ConfirmDialogHost` + `confirmAction`），同步完成 `Toast.tsx` 深色主题、`App.tsx` 最后一处旧画布色与设计文档收口并建立永久守卫，全面结束专项 A。
- **明确不做（Out of Scope）**：
  - 不改动 `src-tauri/` Rust 后端、SQLite schema 或 360 项 IPC 契约；
  - 不改动 `L3ApprovalDialog`、`ApprovalDrawer`、`AccountCodeWorkspace`、`TaxWorkspace`、`TaxReportWorkspace` 中已有的带复选框专项 `<DocumentDialog>` 业务确认框；
  - 不改动 `WorkspaceTabs.tsx` 现有的未保存页签弹窗契约（`aria-label="关闭未保存页面"` / `"刷新未保存页面"`）；
  - 不提前开展专项 B（Excel/CSV 智能映射批量导入与自动规则引擎）。

### 1.2 路由、导航与信息架构归属
- **新增 / 修改路由**：无（保持 `137` 条路由、`107` 个专用业务模块、`25` 个核心侧栏入口不变）。
- **导航归属**：不涉及 `MODULE_SUB_NAV_GROUPS`、`ALL_SEARCHABLE_NAV_ITEMS` 或侧栏改动。
- **可达性约束**：新增共享组件 `src/components/ui/ConfirmDialog.tsx` 由 `src/App.tsx` 及各业务页引用，确保 `verify:source-reachability` 保持 0 不可达（`284/284`）。

### 1.3 核心组件与交互规格

#### A. 新建共享确认弹窗 `src/components/ui/ConfirmDialog.tsx`（挂载于 `src/App.tsx`）
- **Top Layer 关键架构约束（必读避坑）**：
  - 全库 60 处 `window.confirm` 中有 20+ 处发生在**已通过 `dialog.showModal()` 打开的 `<DocumentDialog>` 编辑弹窗内部**（例如点击「取消」或按 `Escape` 时询问“放弃尚未保存的修改？”）。
  - 若使用普通 `<div className="fixed inset-0 z-50">` 渲染确认框，会被浏览器 Top Layer 中的 `<dialog>` 遮挡且无法聚焦/点击。
  - 因此 `ConfirmDialogHost` **必须渲染原生 `<dialog ref={ref} role="alertdialog" aria-modal="true" ...>` 并调用 `dialog.showModal()` 打开**，使其在浏览器 Top Layer 栈中自动置于 `<DocumentDialog>` 之上。
- **导出 API 设计**：
  - `confirmAction(input: string | ConfirmDialogOptions): Promise<boolean>`：命令式异步确认函数。
  - `<ConfirmDialogHost />`：在 `src/App.tsx` 的 `<ToastProvider>` 内挂载一次，通过 `useSyncExternalStore` 或模块级订阅驱动；若同一时刻已有未决确认请求，新请求安全排队或拒绝重入，避免并发状态错乱与 Promise 悬挂。
  - `ConfirmDialogOptions`：
    - `title?: string`：默认按语境给出简洁中文标题（如 `'操作确认'`、`'放弃未保存修改'`、`'删除确认'`、`'红冲确认'`、`'作废确认'`）。
    - `message: string`：完整保留原 `window.confirm` 中的全部业务提示文本，严禁删减金额差异、账期、单号等关键证据字样（例如 `verify-reconciliation.mjs` 断言的 `金额差异为 0.01 元`）。
    - `confirmLabel?: string`：默认 `'确认'`；放弃编辑类推荐 `'放弃修改'`；删除/作废/红冲类推荐 `'确认删除'` / `'确认作废'` / `'确认红冲'`。
    - `cancelLabel?: string`：默认 `'取消'`；放弃编辑类推荐 `'继续编辑'`。
    - `tone?: 'default' | 'danger'`：
      - `'danger'`（删除、批量删除、作废、红冲、放弃未保存修改）：`bg-rose-600 hover:bg-rose-700 text-white`
      - `'default'`（锁定、发布、核验、同步、关联、恢复、断号整理）：`bg-[#145369] hover:bg-[#0f4052] dark:bg-[#1a6780] dark:hover:bg-[#1f7894] text-white`
- **无障碍、键盘与作用域安全**：
  - 使用 `<dialog role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descId}>`，避免与现有 Playwright 脚本中的 `page.getByRole('dialog')`（匹配 `<DocumentDialog>`）产生多元素歧义冲突，同时让 `page.getByRole('alertdialog')` 唯一命中当前确认框。
  - 取消按钮与确认按钮分别附带稳定属性 `data-confirm-action="cancel"` 与 `data-confirm-action="confirm"`，便于测试稳定定位。
  - 打开时默认聚焦**取消按钮**（防误触高风险确认）；支持 `Tab / Shift+Tab` 在两颗按钮间环绕焦点；监听 `<dialog>` 的 `onCancel`（`Escape`）执行 `event.preventDefault()` 后以 `false` 结算关闭，确保**不会**连带关闭底层 `<DocumentDialog>`；关闭后恢复触发前焦点。
  - **跨账套/跨账期自动清理**：监听 `(userId, selectedCompanyId, currentPeriodId)` 作用域变化；一旦作用域切换，立即以 `false` 结算并关闭未决确认框（并清空排队项），严禁旧账套确认框残留到新账套。
- **视觉令牌**：
  - 紧凑桌面弹窗 `max-w-md`、`rounded-lg border border-slate-200 bg-white p-5 text-slate-900 shadow-elevated backdrop:bg-slate-950/45 backdrop:backdrop-blur-[1px] dark:border-[#344254] dark:bg-[#141b23] dark:text-slate-100`。
  - 严禁在 `ConfirmDialog.tsx` 中使用 `transition-colors`。

#### B. 全量替换 40 个文件共 60 处 `window.confirm(...)`
必须全部替换为 `await confirmAction(...)`（不得遗漏任何一处）：

| 文件 | 处数 |
| :--- | ---: |
| `src/pages/operations/CurrencyValuationWorkspace.tsx` | 2 |
| `src/pages/operations/InventoryOpeningWorkspace.tsx` | 2 |
| `src/pages/operations/BankStatementWorkspace.tsx` | 3 |
| `src/pages/operations/AssetCategoryWorkspace.tsx` | 2 |
| `src/pages/operations/InitializationWorkspace.tsx` | 2 |
| `src/pages/operations/ForeignOpeningWorkspace.tsx` | 1 |
| `src/pages/operations/OutputInvoiceWorkspace.tsx` | 2 |
| `src/pages/operations/VoucherWorkspace.tsx` | 4 |
| `src/pages/operations/CurrencyWorkspace.tsx` | 1 |
| `src/pages/operations/InventoryStocktakeWorkspace.tsx` | 1 |
| `src/pages/operations/BankReconciliationWorkspace.tsx` | 1 |
| `src/pages/operations/VoucherDetailWorkspace.tsx` | 2 |
| `src/pages/operations/AdapterAuthorizationWorkspace.tsx` | 2 |
| `src/pages/tax/TaxWorkspace.tsx` | 1 |
| `src/pages/operations/CompanyInfoWorkspace.tsx` | 1 |
| `src/pages/operations/AccountTransferWorkspace.tsx` | 1 |
| `src/pages/operations/InventoryMovementWorkspace.tsx` | 2 |
| `src/pages/operations/CostCarryoverWorkspace.tsx` | 1 |
| `src/pages/operations/CompanyAccountWorkspace.tsx` | 2 |
| `src/pages/operations/FixedAssetWorkspace.tsx` | 2 |
| `src/pages/operations/BusinessOrderWorkspace.tsx` | 1 |
| `src/pages/operations/ForeignOpeningDimensionsWorkspace.tsx` | 2 |
| `src/pages/operations/InvoiceVoucherMatchingWorkspace.tsx` | 1 |
| `src/pages/operations/AuxiliaryWorkspace.tsx` | 1 |
| `src/pages/operations/VoucherRecycleWorkspace.tsx` | 1 |
| `src/pages/operations/VoucherEntryWorkspace.tsx` | 1 |
| `src/pages/operations/CurrencyAttributionWorkspace.tsx` | 2 |
| `src/pages/operations/AccountCodeWorkspace.tsx` | 1 |
| `src/pages/operations/ArchiveProfileWorkspace.tsx` | 1 |
| `src/pages/operations/SettlementWorkspace.tsx` | 1 |
| `src/pages/operations/ContractLedgerWorkspace.tsx` | 1 |
| `src/pages/operations/InputInvoiceWorkspace.tsx` | 4 |
| `src/pages/operations/BusinessTagWorkspace.tsx` | 1 |
| `src/pages/agency/AgencyModulePage.tsx` | 1 |
| `src/pages/operations/MatchingRuleWorkspace.tsx` | 1 |
| `src/pages/operations/FinancialStatementWorkspace.tsx` | 1 |
| `src/components/operations/InventoryMasterParts.tsx` | 1 |
| `src/components/operations/VoucherImportDialog.tsx` | 1 |
| `src/components/operations/DocumentWorkspaceParts.tsx` | 1 |
| `src/components/operations/PersonnelWorkspaceParts.tsx` | 1 |
| **合计** | **60** |

- **异步改造约束**：
  - 将原同步 `close = () => { if (!saving && (unchanged || window.confirm(...))) onClose() }` 改为 `close = async () => { if (!saving && (unchanged || await confirmAction(...))) onClose() }`（调用点使用 `() => void close()` 或匹配 `<DocumentDialog onClose={() => void close()}>`）。
  - 在 `await confirmAction(...)` 返回后，二次校验组件仍处于可操作状态 / 当前账套与账期作用域未漂移（对页面级写操作保留原有的 `captureScope` / `currentScope` 校验）。
  - `InitializationWorkspace.tsx` 中 `finalize` 在用户取消确认时，必须保留原有 `throw new DOMException("已取消确认。", "AbortError")` 契约。

#### C. 全局深色主题与设计文档收口
- **`src/App.tsx`**：
  - 将 `<Suspense fallback={<div className="min-h-screen bg-slate-50 dark:bg-[#0d0d0d]" role="status">...}>` 中的 `bg-slate-50 dark:bg-[#0d0d0d]` 修正为设计系统标准画布色 `bg-[#f4f7fa] dark:bg-[#0b0f14]`。
  - 挂载 `<ConfirmDialogHost />`（位于 `<ToastProvider>` 内，且位于 `<BrowserRouter>` 或外层均可——注意若其内部监听作用域仅依赖 Zustand stores `useAuthStore` / `useCompanyStore` / `usePeriodStore`，无需依赖路由上下文）。
  - **严禁破坏** `tests/auth-session-bootstrap.test.mjs` 与 `tests/project-contracts.test.mjs` 对 `src/App.tsx` 的 `import { lazy, Suspense, useEffect } from 'react'` 及至少两处 `if (!isInitialized)` 的静态正则契约。
- **`src/components/ui/Toast.tsx`**：
  - 补齐完整浅/深双主题令牌（深色表面与边框遵循蓝灰语义层级，例如 `dark:bg-[#141b23]` + 语义边框；主文本 `text-slate-800 dark:text-slate-100`；关闭按钮 `text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white`）。
  - 将 `info` 类型的 `text-blue-500` / `bg-blue-50 border-blue-200` 替换为品牌深青语义（浅底 `bg-[#e9f3f6] border-[#b7d5df]` + 图标 `text-[#145369]`；深底 `dark:bg-[#132b36] dark:border-[#265363]` + 图标 `dark:text-[#67c6df]`）。
  - 确保浅/深模式下 Axe 对比度 ≥ 4.5:1，且严禁 `transition-colors`。
- **设计规范与模板同步**：
  - `docs/design-system.md`「四、统一壳层与标准组件复用清单」补充登记：`ExportSplitButton`、`WorkspaceRulesButton`、`VoucherReferencePanel`、`ConfirmDialog`（`confirmAction` / `ConfirmDialogHost`）。
  - `docs/handoff/TEMPLATE.md` 第 31 行陈旧的 `<details>规则与日志</details>` 示例更新为顶部工具栏 `WorkspaceRulesButton`。

#### D. 永久设计系统守卫与 27 个 Playwright 验收脚本同步
- **`tests/design-system-guard.test.mjs`**：
  1. 将禁用旧色值扫描范围扩展至包含 `src/App.tsx`；
  2. 新增全库扫描断言：`src/` 下所有 `.ts` / `.tsx` / `.js` 文件严禁出现 `window.confirm`、`window.alert`、`window.prompt`；
  3. 断言 `src/components/ui/ConfirmDialog.tsx` 包含 `<dialog`、`role="alertdialog"`、`showModal` 且不含 `transition-colors`。
- **同步更新全部 27 个监听原生 `page.on('dialog')` / `page.once('dialog')` 的 Playwright 验收脚本**，改为操作 `page.getByRole('alertdialog')` 与 `[data-confirm-action="cancel" | "confirm"]`（不得删减任何业务断言或取消路径断言；特别保留 `verify-reconciliation.mjs` 对提示文本 `金额差异为 0.01 元` 的校验）：
  - `scripts/verify-account-settings.mjs`
  - `scripts/verify-accounting-layouts.mjs`
  - `scripts/verify-archive-profiles.mjs`
  - `scripts/verify-auxiliary-settings.mjs`
  - `scripts/verify-business-documents.mjs`
  - `scripts/verify-business-orders.mjs`
  - `scripts/verify-company-profile.mjs`
  - `scripts/verify-contract-tags.mjs`
  - `scripts/verify-cost-carryovers.mjs`
  - `scripts/verify-currency-attributions.mjs`
  - `scripts/verify-currency-openings.mjs`
  - `scripts/verify-currency-settings.mjs`
  - `scripts/verify-currency-valuation.mjs`
  - `scripts/verify-fixed-assets.mjs`
  - `scripts/verify-inventory-master.mjs`
  - `scripts/verify-inventory-movements.mjs`
  - `scripts/verify-inventory-opening.mjs`
  - `scripts/verify-inventory-stocktakes.mjs`
  - `scripts/verify-matching-rules.mjs`
  - `scripts/verify-period-end.mjs`
  - `scripts/verify-personnel.mjs`
  - `scripts/verify-reconciliation.mjs`
  - `scripts/verify-settlements.mjs`
  - `scripts/verify-source-documents.mjs`
  - `scripts/verify-tax-workspaces.mjs`
  - `scripts/verify-transfers.mjs`
  - `scripts/verify-voucher-lists.mjs`

### 1.4 业务边界与数据契约
- **Tauri / SQLite 涉及变更**：无（保持 `360 / 360 / 360` 前端调用 / Rust 注册 / 注解完全一致）。
- **浏览器预览兜底**：`ConfirmDialogHost` 纯前端运行，桌面端与浏览器预览模式行为一致。
- **真实业务边界**：所有取消确认路径必须严格中止后续写操作或保留未保存编辑态；确认框切换账套/账期自动作废。

### 1.5 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- 禁止引入旧色值（含 `dark:bg-[#0d0d0d]` 与 `bg-blue-50` / `text-blue-500`）、`transition-colors`、Tailwind 冲突类名拼接。
- 保留 `'main main'` 语义嵌套与 `src/App.tsx` 静态契约。
- 严禁在 `src/` 残留任何 `window.confirm` / `window.alert` / `window.prompt`。

### 1.6 Codex 必须执行的验收命令与截图产出
- **截图自检**：在 `output/playwright/p4c-review/` 输出 8 张 `1440×900` 浅/深色实机截图（无横向溢出、无 Axe 违规、无控制台或页面错误）：
  1. `voucher-delete-confirm-light.png` / `voucher-delete-confirm-dark.png`（高风险删除确认框，展示 `danger` 玫瑰红主按钮与完整留痕提示）
  2. `stacked-discard-confirm-light.png` / `stacked-discard-confirm-dark.png`（在已打开的 `<DocumentDialog>` 编辑弹窗之上叠加打开“放弃未保存修改”确认框，验证浏览器 Top Layer 层叠与遮罩正常）
  3. `matching-confirm-light.png` / `matching-confirm-dark.png`（常规业务确认框，如票凭关联差异提示或期初锁定确认，展示 `#145369` 品牌主按钮）
  4. `toast-feedback-light.png` / `toast-feedback-dark.png`（浅/深双主题下符合设计令牌与对比度的 Toast 提示）
- **必跑验证命令**：
  - [ ] `npm run build`
  - [ ] `npm test`
  - [ ] `npm run verify:bundle-size`
  - [ ] `npm run verify:modules`
  - [ ] `npm run verify:source-reachability`
  - [ ] `npm run verify:live-module-data`
  - [ ] 受影响的 Playwright 专项脚本（`verify-voucher-lists.mjs`、`verify-account-settings.mjs`、`verify-fixed-assets.mjs`、`verify-reconciliation.mjs`、`verify-accounting-layouts.mjs`、`verify-inventory-opening.mjs`、`verify-company-profile.mjs`、`verify-transfers.mjs` 等；建议全部 27 个改造脚本均实跑并通过）
  - [ ] `npm run verify:route-content`
  - [ ] `npm run verify:routes`
  - [ ] `npm run verify:accessibility`
  - [ ] `npm run verify:production-routes`
  - [ ] `detect.mjs --json src/pages src/components`（输出 `[]` 零警告）
  - [ ] `git diff --check`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

- **修改 / 新增文件清单**：
  - 新增 `src/components/ui/ConfirmDialog.tsx`；修改 `src/App.tsx`、`src/components/ui/Toast.tsx`。
  - Section 1.3 B 表中 40 个业务文件全部修改：`src/pages/operations/` 下表列 34 个工作区、`src/pages/agency/AgencyModulePage.tsx`、`src/pages/tax/TaxWorkspace.tsx`，以及 `src/components/operations/{DocumentWorkspaceParts,InventoryMasterParts,PersonnelWorkspaceParts,VoucherImportDialog}.tsx`。
  - Section 1.3 D 列出的 27 个 `scripts/verify-*.mjs` 全部修改；新增 `scripts/confirm-dialog.mjs` 和 `scripts/verify-p4c-review.mjs`。
  - 修改 `tests/design-system-guard.test.mjs`、`tests/project-contracts.test.mjs`、`docs/design-system.md`、`docs/handoff/TEMPLATE.md`，以及本工单 Section 2。未修改 Rust、数据库、路由或导航。
- **核心实现说明（Top Layer 确认框 / 异步作用域防护 / 脚本改造方式）**：
  - 40 个文件共 60 处原生确认调用全部迁移为 `await confirmAction(...)`。确认框通过 `showModal()` 进入浏览器 Top Layer，默认聚焦取消；Tab 环绕两颗按钮，Escape 仅关闭当前确认，关闭后尽可能恢复原焦点，拒绝并发请求。
  - 用户、账套、账期或路由变更即作废未决确认。批准前检查原触发控件及所属弹窗是否仍可操作，保留业务原有的作用域校验和初始化取消的 `AbortError`。保留已有专项业务弹窗和 WorkspaceTabs 的未保存页签契约。
  - 验收脚本改用 `alertdialog` 和 `data-confirm-action` 操作确认或取消，保留零写入和 `金额差异为 0.01 元` 等业务断言；无更改的表单仍直接关闭且不出现确认框。凭证删除提示补充了实际桌面审计留痕说明。
  - App 加载画布与 Toast 使用浅/深主题令牌；设计守卫覆盖 App 旧色值、全库原生弹窗禁用以及共享确认框契约，保留认证引导静态契约。
- **实跑验证命令与原始结果（不得臆测，必须为最后一次改码后实跑输出）**：
  - `npm run build`：通过。 `npm test`：702 通过，0 失败，0 跳过。
  - `npm run verify:bundle-size`：通过；最大应用块 322,916 B，PDF 引擎非首屏，离线资源验证通过。
  - `npm run verify:modules`：通过；137 条路由、107 个专用业务模块、25 个核心侧栏入口。 `npm run verify:source-reachability`：284/284 可达，0 不可达。 `npm run verify:live-module-data`：360/360/360，0 契约差异。
  - `npm run verify:route-content`：137 条，0 失败。 `npm run verify:routes`：548 个场景，0 失败。 `npm run verify:accessibility`：274 个浅/深场景，0 失败。
  - `npm run verify:production-routes`：补跑通过，退出 0；同一构建（`72a59b54723e1841`）的 137 条路由、1,096 个直达或刷新场景，0 失败、0 外部请求、0 提前加载 PDF 引擎。[生产路由报告](../../output/verification/2026-12-19-p4c/acceptance/production-routes.json)。
  - `detect.mjs --json src/pages src/components`：`[]`。 `git diff --check`：通过，无输出。
  - 通过 `node scripts/verify-<name>.mjs` 逐项实跑以下 27 项，全部退出 0：[逐项命令、退出码和日志索引](../../output/verification/2026-12-19-p4c/acceptance/results.json)。中断后核对验收快照的 634 个文件，源码及基线提交一致。
    - `account-settings`、`accounting-layouts`、`archive-profiles`、`auxiliary-settings`、`business-documents`、`business-orders`、`company-profile`、`contract-tags`、`cost-carryovers`
    - `currency-attributions`、`currency-openings`、`currency-settings`、`currency-valuation`、`fixed-assets`、`inventory-master`、`inventory-movements`、`inventory-opening`、`inventory-stocktakes`
    - `matching-rules`、`period-end`、`personnel`、`reconciliation`、`settlements`、`source-documents`、`tax-workspaces`、`transfers`、`voucher-lists`
- **截图与自检记录**：
  - `node scripts/verify-p4c-review.mjs`：通过；Playwright Chromium 本地页面实渲染，1440×900 浅/深各 4 张。8 个桌面场景和 2 个窄屏补测场景无横向溢出、Axe 违规、控制台或页面错误。[自检报告](../../output/playwright/p4c-review/report.json)。
  - 凭证删除及审计提示：[浅色](../../output/playwright/p4c-review/voucher-delete-confirm-light.png) / [深色](../../output/playwright/p4c-review/voucher-delete-confirm-dark.png)。
  - 编辑弹窗上的放弃确认：[浅色](../../output/playwright/p4c-review/stacked-discard-confirm-light.png) / [深色](../../output/playwright/p4c-review/stacked-discard-confirm-dark.png)。
  - 票凭关联差异确认：[浅色](../../output/playwright/p4c-review/matching-confirm-light.png) / [深色](../../output/playwright/p4c-review/matching-confirm-dark.png)。
  - Toast 反馈：[浅色](../../output/playwright/p4c-review/toast-feedback-light.png) / [深色](../../output/playwright/p4c-review/toast-feedback-dark.png)。
- **遗留风险 / 待 Antigravity 确认事项**：
  - 构建仍如实报告按需第三方 `pdfjs-vendor` 的 500 kB 告警（556,947 B）；本单未放宽阈值，体积门禁通过。
  - 截图验证使用隔离浏览器数据；不等同于安装包在系统 WebView 的实机验收。Section 3 留给 Antigravity 签收。

---

## Section 3：Antigravity 验收签收区（由 Antigravity 审查后填写）

- [x] 核对全库 `src/` 零 `window.confirm` / `window.alert` / `window.prompt`，并已由 `tests/design-system-guard.test.mjs` 永久守卫（40 个业务文件共 60 处原生确认全部迁移为 `await confirmAction(...)`）
- [x] 核对 `ConfirmDialogHost` 使用原生 `<dialog role="alertdialog">` + `showModal()` 实现 Top Layer 叠加、焦点管理、Escape 不透传与跨账套/账期自动作废（同时校验触发控件与父级 `<dialog>` 仍处于连接/打开状态）
- [x] 核对 `App.tsx` 旧画布色、`Toast.tsx` 深色主题、`docs/design-system.md` 与 `docs/handoff/TEMPLATE.md` 均已收口（`Toast` 四态双主题对比度达标，`info` 统一采用品牌深青语义）
- [x] 核对 27 个 Playwright 专项脚本均已同步改用 `alertdialog` 且无业务断言削弱（27 项专项脚本全部退出 0，完整保留取消零写入及 `0.01 元` 差异文本等业务断言）
- [x] 独立复跑构建、单测、守卫、可达性、IPC 契约与 `detect.mjs` 零警告全部通过（`npm test` 702/702、`npm run build`、`verify:bundle-size` 125 chunks 最大 322,916 B、`verify:modules` 107/137/25、`verify:source-reachability` 284/284、`verify:live-module-data` 360/360/360、`detect.mjs` 输出 `[]`）
- [x] 目视检查 `output/playwright/p4c-review/` 8 张浅/深色截图无排版、层叠与对比度问题（删除确认、`<DocumentDialog>` 之上 Top Layer 叠加放弃确认、票凭关联确认、四态双主题 Toast 均清晰克制）
- 验收结论：**通过（Accepted，2026-12-19；专项 A / Phase-4 全面收官）**
