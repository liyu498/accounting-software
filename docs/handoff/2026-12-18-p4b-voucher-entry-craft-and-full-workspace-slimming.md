# P4-B 工单：王牌「录凭证」专业精雕与全站台账去框去免责墙统一（专项 A · 第 2 步）

> Branch: `codex/release-1.0.0-readiness`  
> Base Commit: `898feb0`（含 P3-D `a102825` 与 P4-A `898feb0`，均已推送 GitHub）  
> Owner: Antigravity（设计总览与验收） -> Codex（代码实现与验证）

---

## Section 1：工程任务说明（Antigravity 下发）

### 1.1 目标与背景
P4-A 已完成全局壳层瘦身、导出 Split-Button 与 9 大高频门面页的去 AI 味重构。  
本工单 **P4-B** 作为专项 A 的第 2 步，集中攻克两件最提升日常体感与产品完成度的事：
1. **王牌高频页「录凭证」（`VoucherEntryWorkspace.tsx`）专业化精雕**：
   - 增加 **科目实时余额内联提示**（防借贷录反与现金/银行透支预警）；
   - 增加 **「单据对照」左右分屏视图**（左原始单据摘要与待归档/已关联附件预览，右记账凭证纸面分录）；
   - 升级 **底部单行按键帽快捷键栏**，去掉幽灵阴影并统一聚焦框色彩。
2. **全站其余台账页彻底“去 AI 味”拉齐 + `detect.mjs` 全库清零**：
   - 清理剩余 **20 个页面文件**的 `shadow-card`、**23 个页面**的顶部 4 格 KPI `<dl>` 大盒子、以及 **32 处**底部 `<details><summary>规则与日志</summary>` 免责墙；
   - 修复全库最后 **4 个文件**的 `gray-on-color` 警告，使 `impeccable/detect.mjs` 对整个 `src/pages` 与 `src/components` 扫描实现 **0 警告（`[]`）**。

---

### 1.2 绝对不可违背的工程契约（Hard Guardrails）
1. **保留全部既有凭证录入快捷键与测试定位**：
   - `scripts/verify-voucher-entry-interactions.mjs` 完整依赖 6 行默认分录、`分录 N 摘要`、`分录 N 会计科目`、`分录 N 借方/贷方金额`、`分录 N 高级字段`、快捷键（`Enter` / `=` / `Space` / `~` / `//` / `..` / `F10` / `Ctrl+S` / `F12`）、`键盘快捷操作` 与 `金额计算器` 浮窗、以及 `保存草稿`/`保存修改`/`保存并新增`/`保存并关闭`/`取消` 按钮——**严禁**破坏这些标签、快捷键或初始单栏展示态。
   - **「单据对照」默认收起（`splitView = false`）**，由工具栏开关按钮切换；避免改变既有 1920/1440/1024/390 全页截图和无障碍范围基准。
2. **禁止误改非“规则与日志”的功能性 `<details>`**：
   - 如 `VoucherWorkspace.tsx` 表格内的 `6 条分录` 展开、`VoucherRecycleWorkspace.tsx` 内原凭证分录展开、`Voucher電子附件`（`VoucherElectronicAttachments.tsx` 中的 `电子附件` `<details>`，被 `verify-voucher-entry-interactions.mjs:353` 点击），**严禁移除**这些功能性折叠行；只迁移各页底部的 `<details><summary>规则与日志</summary>...</details>` 免责与日志块。
3. **保留所有 `verify-live-module-data.mjs` 边界文案静态断言 & `verify:route-content` 差异性**：
   - 迁移 `<details>规则与日志</details>` 至 `<WorkspaceRulesButton>`（或等价弹窗触发组件）时，**必须保留**各工作区原有的核心边界说明文本（例如 `不会自动审核、过账或修改已结账账期凭证`、`不自动生成或过账凭证`、`不会发送短信、邮件或外部消息` 等），以免破坏 `scripts/verify-live-module-data.mjs` 的源码契约校验；仅将其包裹容器从平铺主画布 `<details>` 挪入 `<WorkspaceRulesButton>` 弹窗内部。
   - 若某页面对规则弹窗内日志有实机断言（如 `scripts/verify-management-reports.mjs` 第 152 行点击 `规则与日志`），弹窗必须渲染在 `main` 容器内并同步将脚本中 `locator('summary').filter({ hasText: '规则与日志' })` 适配为 `getByRole('button', { name: '规则与日志', exact: true })`（绝不放宽其余任何数据/导出/口径断言）。
4. **科目实时余额不得触发隔离测试脚本 `Unexpected IPC` 报错**：
   - `verify-transfers.mjs`、`verify-business-orders.mjs`、`verify-ai-workspaces.mjs`、`verify-cost-carryovers.mjs`、`verify-auxiliary-settings.mjs`、`verify-contract-tags.mjs` 均会访问 `/vouchers/new`。其中若启用 `window.__TAURI_INTERNALS__` mock 且未注册 `get_trial_balance` 的脚本（如 `verify-transfers.mjs`、`verify-business-orders.mjs`、`verify-ai-workspaces.mjs`），在调用 `get_trial_balance` 时可能抛出 `Unexpected IPC`。
   - **要求**：（a）`VoucherEntryWorkspace` 读取科目余额使用非阻断后台读取（失败或无余额数据时优雅降级为不阻断制证、不弹红字阻断提交）；（b）同时在所有会进入 `/vouchers/new` 的 `verify-*.mjs` 的 `__TAURI_INTERNALS__` mock 中补齐合法空的 `get_trial_balance` 返回值（`{ items: [], total_opening_debit: 0, total_opening_credit: 0, total_period_debit: 0, total_period_credit: 0, total_cumulative_debit: 0, total_cumulative_credit: 0, total_closing_debit: 0, total_closing_credit: 0, is_balanced: true }`），确保 0 `Unexpected IPC`。
5. **纯前端专项（严禁改动 `src-tauri/`）**：
   - 不改任何 Rust 代码或权限矩阵，保持 **360/360/360**；继续严禁在主题敏感元素上添加 `transition-colors`。

---

### 1.3 详细改造清单（4 个 Part）

#### Part A：王牌页「录凭证」专业精雕
- **文件**：
  - `src/pages/operations/VoucherEntryWorkspace.tsx`
  - `src/components/operations/VoucherAccountCombobox.tsx`
  - `src/components/operations/VoucherSheetTable.tsx`（如需）
  - 视情况补全 mock 的验证脚本：`scripts/verify-ai-workspaces.mjs`、`scripts/verify-transfers.mjs`、`scripts/verify-business-orders.mjs`、`scripts/verify-cost-carryovers.mjs` 等
- **要求**：
  1. **去幽灵阴影 & 聚焦色对齐品牌色**：
     - `VoucherEntryWorkspace.tsx` 中 `.voucher-sheet` 与 `panelClassName()` 去掉 `shadow-card`。
     - `VoucherAccountCombobox.tsx` 第 81 行 `focus:ring-blue-500` 改为 `focus:ring-[#145369] dark:focus:ring-[#67c6df]`，并与分录行高对齐（桌面端无突兀落差，保持下拉浮层 `VoucherAccountCombobox` 可用性与键盘定位不变）。
  2. **科目实时余额内联显示**：
     - 基于 `usePeriodStore.getState().fetchTrialBalance(currentPeriodId)` 或 `invoke<TrialBalanceResult>('get_trial_balance', { periodId: currentPeriodId })` 读取当期科目余额表（依赖 `companyId`、`currentPeriodId`，隔离预览态下走已有 `buildBrowserPreviewTrialBalance`；读取异常时静默降级为无实时余额，不显示阻断告警、不影响保存草稿）。
     - 计算当前凭证草稿内对同科目的借贷净变动（本行及以上或整张草稿汇总），在桌面分录行内（`VoucherAccountCombobox` 单元格下方或紧凑附行）及移动端卡片内为**已选科目**展示紧凑单行余额提示：
       - 示例：`余额 ¥12,400.00 (借)`，若当前草稿已录该科目金额，动态显示变动方向或试算后预计方向（`draftDelta !== 0` 时展示试算平衡后预计余额）；
       - 对资产/库存现金/银行存款（`1001`、`1002` 或 `account_type === 'asset'` 正常借方余额科目）当试算后出现**预计贷方超支（负余额）**时，显示高对比度琥珀/玫瑰预警提示 `预计借方余额为负，请核对`。
  3. **「单据对照」分屏视图开关**：
     - 在工具栏（`金额计算器` / `键盘快捷操作` 左侧）新增轻量开关按钮 **`单据对照`**（`aria-pressed={splitView}`），如有来源单据或附件则附计数角标；
     - 开启 `splitView` 后：在宽屏 `xl:` 下主工作区扩展为左右分栏（`xl:grid xl:grid-cols-[360px_minmax(0,1fr)] xl:items-start xl:gap-3`，中窄屏上下堆叠，确保 1920 / 1440 / 1024 / 390 全断点零横向溢出）；左侧对照面板展示：
       - 来源原始凭证资料（`sourceInvoice` 销/购方税号与价税合计、`sourceBankTransaction` 对方/流水号/收支金额、`sourceAutomationJob` 建议依据、`sourceBusinessRecord` 单据详情）；
       - 待归档附件（`pendingAttachments` 图片使用 `URL.createObjectURL` 内联预览并在卸载/移除时 `revokeObjectURL`，PDF/OFD 展示文件名/大小及快速预览说明）与已保存凭证的 `VoucherElectronicAttachments` 入口；
       - 无来源且无附件时，展示简洁的空态指引与「添加对照附件」快捷按钮（触发原 `attachmentInputRef.current?.click()`）。
  4. **底部快捷键按键帽提示条**：
     - 优化底部状态条排版，用等宽圆角 `<kbd>` 按键帽简洁呈现高频快捷键：`Enter/Tab` 下一格、`=` 补平、`Space` 换向、`//` 复制摘要、`~` 红字、`⌘/Ctrl+S` 保存、`F12` 保存并新增（保持可读对照度，避免字数过长引起窄屏换行挤压）。

#### Part B：全站其余台账页彻底“去框・去 4 格 KPI 框・去免责墙”
- **全局扫除 `shadow-card`（`src/pages/` 零残留）**：
  - 移除剩余 **20 个页面**中主容器卡片的 `shadow-card`：`Welcome.tsx`、`LoginPage.tsx`（登录卡片按 `design-system` 为单卡，可改用干净 `border` 或保持极轻边框去除 `shadow-card`；其余业务页统一移除）、`AiRecordWorkspace.tsx`、`CounterpartyReportWorkspace.tsx`、`LedgerDetailWorkspace.tsx`、`VoucherEntryWorkspace.tsx`、`OperatingAnalysisWorkspace.tsx`、`LedgerReportWorkspace.tsx`、`InvoiceVoucherMatchingWorkspace.tsx`、`CounterpartyBookWorkspace.tsx`、`AccountTransferWorkspace.tsx`、`DeclarationCalendarWorkspace.tsx`、`AuxiliaryLedgerWorkspace.tsx`、`BankReconciliationWorkspace.tsx`、`AgingWorkspace.tsx`、`SystemHubWorkspace.tsx`、`FinancialStatementWorkspace.tsx`、`VoucherDetailWorkspace.tsx`、`AgencyAuthorizationWorkspace.tsx`、`AgencyClosingWorkspace.tsx`。
- **全局改造剩余 23 个页面的 4 格大数字 `<dl className="... grid-cols-4 ...">`**（仅限顶部 KPI 概览条，不误改弹窗内明细对比网格或 `VoucherEntryWorkspace` 底部折叠记录区）：
  - 将以下 23 个文件顶部 KPI 大框统一改为 P4-A 同款单行轻量内联指标条（`flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-slate-200 px-3 py-1.5 text-xs dark:border-[#26303d]`，保持 `<dt>` + `<dd>` 相邻）：
    - `InventoryOpeningWorkspace.tsx`、`AssetCategoryWorkspace.tsx`、`PeriodManagementWorkspace.tsx`、`InventoryStocktakeWorkspace.tsx`、`SettlementRuleWorkspace.tsx`、`AttachmentWorkspace.tsx`、`CurrencyRevaluationWorkspace.tsx`、`ClosingTasksWorkspace.tsx`、`RiskCheckWorkspace.tsx`、`BackupRestoreWorkspace.tsx`、`SettlementWorkspace.tsx`、`InventoryMovementWorkspace.tsx`、`AuditLogWorkspace.tsx`、`BusinessOrderWorkspace.tsx`、`CostCarryoverWorkspace.tsx`、`AccountTransferWorkspace.tsx`、`FixedAssetWorkspace.tsx`、`InventoryMasterWorkspace.tsx`、`ManagedRevaluationPanel.tsx`、`DownloadWorkspace.tsx`、`AgencyClosingWorkspace.tsx`、`AgencyAuthorizationWorkspace.tsx`、`DeclarationCalendarWorkspace.tsx`。
- **全面迁移剩余 32 处底部 `<details><summary>规则与日志</summary>` 免责墙至工具栏 `<WorkspaceRulesButton>`（保持规则正文文本原样在组件源码中可读）**：
  - 将清单中全部 33 个文件（`DocumentWorkspaceParts.tsx` 及所有剩余 `src/pages/operations/*.tsx`、`TaxTaskDocument.tsx` 如仍有残余）底部的 `<details>规则与日志</details>` 迁移至页面顶部工具栏 `WorkspaceRulesButton` 弹窗（或在共享页头组件内统一渲染）。
  - 注意若 `<WorkspaceRulesButton>` 渲染在页面 `<main>` 内部，点击后 `DocumentDialog` 也在 `main` 内部打开，即可直接通过 `scripts/verify-management-reports.mjs`、`scripts/verify-period-end.mjs` 等对日志/规则内容的定位测试；同步将 `scripts/verify-management-reports.mjs:152` 适配为点击 `规则与日志` 按钮。
  - **注意**：检查 `LedgerReportWorkspace.tsx` / `FinancialStatementWorkspace.tsx` / `CounterpartyBookWorkspace.tsx` / `OperatingAnalysisWorkspace.tsx` 等多路由共享页，确保重构后各路由的 `<h1>` + 表头 + 动作签名依然严格满足 `verify:route-content` 零重复失败！

#### Part C：全库清零 `impeccable/detect.mjs` 警告 + 守卫固化
- **文件**：
  - `src/pages/operations/CounterpartyReportWorkspace.tsx`（修复第 206 行 `bg-amber-50` 上的 `text-slate-*`）
  - `src/pages/operations/SystemHubWorkspace.tsx`（修复第 506 行 `bg-blue-50` -> 改用品牌深青衬底与同色系深青文字 `bg-[#e9f3f6] text-[#145369] dark:bg-[#132b36] dark:text-[#67c6df]`）
  - `src/pages/settings/RoleManager.tsx`（修复第 600、646、658、659 行的 `bg-amber-50 / bg-red-600 / bg-red-50` 与 `text-slate-*` 混用，统一改用高对比语义字色 `text-amber-800`、`text-white`、`text-rose-700` 与暗色对应类）
  - `src/components/operations/ApprovalRecordContent.tsx`（修复第 23 行 `bg-amber-50` 上的 `text-slate-*`）
  - `tests/design-system-guard.test.mjs`：升级全站护栏断言：
    1. 遍历 `src/pages/` 全部 `.tsx` 文件，断言 **0 处 `shadow-card`**、**0 处顶部 `grid-cols-4` `<dl>` 概览盒子**（允许凭证详情/弹窗内部 2/4 列表单详情，可通过明确标记或精确正则只拦截列表页顶部概览条）、**0 处底部 `<details><summary>规则与日志</summary>`**（`TaxTaskDocument` / `DocumentWorkspaceParts` 等一并纳入检查）；
    2. 全 `src/pages` + `src/components` 零 `gray-on-color` 命中。

#### Part D：10 张对比截图（`output/playwright/p4b-review/`）与全站验收验证
1. 产出 **10 张** `1440×900` 浅/深色自检截图至 `output/playwright/p4b-review/`（确保 0 console error / 0 page error / 0 溢出）：
   - `voucher-entry-balance-light.png` / `voucher-entry-balance-dark.png`（`/vouchers/new` 选中科目后显示实时余额与底部按键帽栏）
   - `voucher-entry-split-light.png` / `voucher-entry-split-dark.png`（`/vouchers/new` 打开「单据对照」分屏面板展示来源单据/附件对照预览与右侧记账凭证）
   - `period-closing-light.png` / `period-closing-dark.png`（`/period-closing` 去框与单行摘要条版）
   - `financial-statement-light.png` / `financial-statement-dark.png`（`/reports/balance-sheet` 去框与 Split-Button 导出版）
   - `bank-reconciliation-light.png` / `bank-reconciliation-dark.png`（`/bank/reconciliation` 去框与规则收纳入弹框版）
2. 执行完整 Section 1.6 验证清单，重点确认 `detect.mjs --json src/pages src/components` 输出 **`[]`（全站 0 警告）**。

---

### 1.4 交付物清单
1. 王牌页精雕：`VoucherEntryWorkspace.tsx`、`VoucherAccountCombobox.tsx`、（视需要）`VoucherSheetTable.tsx` 及受影响测试脚本 mock 对齐。
2. 全站台账去 AI 味：Part B 列出的 20+13+32 个台账页与共享部件（`DocumentWorkspaceParts.tsx`、`TaxTaskDocument.tsx` 等）。
3. 零警告修复：`CounterpartyReportWorkspace.tsx`、`SystemHubWorkspace.tsx`、`RoleManager.tsx`、`ApprovalRecordContent.tsx` 与升级后的 `tests/design-system-guard.test.mjs`。
4. 验证与截图：`scripts/verify-management-reports.mjs`（仅限按钮适配）与 `output/playwright/p4b-review/` 10 张浅/深色截图（可新增 `scripts/verify-p4b-review.mjs` 固化验证）。
5. 完整回填本工单 **Section 2**（不提前勾选 Section 3）。

---

### 1.5 验收标准（Definition of Done）
- [ ] `VoucherEntryWorkspace` 已移除幽灵阴影，接入非阻断科目实时余额提示与可开关的「单据对照」左右分屏面板，保留全部快捷键与表单契约。
- [ ] 全库 `src/pages/` 已实现 **0 `shadow-card`**、**0 顶部 4 格 KPI `<dl>` 盒子**、**0 底部平铺 `<details>规则与日志</details>`**，功能性折叠块（`6 条分录` / `电子附件` / 回收箱详情）完好无损。
- [ ] `detect.mjs --json src/pages src/components` **全库返回 `[]`（0 警告）**。
- [ ] 以下 1.6 全部命令独立跑通且 zero skipped / zero failure；10 张截图全部生成并自检无文字截断/溢出/对比度缺陷。

---

### 1.6 验证命令清单（Codex 执行并逐项回填实测输出）
```bash
npm run build
npm test
npm run verify:bundle-size
npm run verify:modules
npm run verify:source-reachability
npm run verify:live-module-data
node scripts/verify-voucher-entry-interactions.mjs
node scripts/verify-voucher-lists.mjs
node scripts/verify-period-end.mjs
node scripts/verify-accounting-layouts.mjs
node scripts/verify-management-reports.mjs
npm run verify:ai-workspaces
node scripts/verify-transfers.mjs
node scripts/verify-business-orders.mjs
npm run verify:route-content
npm run verify:routes
npm run verify:accessibility
npm run verify:production-routes
node ~/.gemini/config/plugins/migrated-settings/skills/impeccable/scripts/detect.mjs --json src/pages src/components
```

---

## Section 2：Codex 执行回填区

> Codex 完成开发与全部验证后，仅填写本节以下内容，保持 Section 1 与 Section 3 模板原样。

### 2.1 变更文件清单
- 新增：`src/components/operations/VoucherReferencePanel.tsx`、`scripts/verify-p4b-review.mjs`。
- 修改：
  - `scripts/`：`verify-ai-workspaces.mjs`、`verify-auxiliary-settings.mjs`、`verify-business-orders.mjs`、`verify-contract-tags.mjs`、`verify-cost-carryovers.mjs`、`verify-currency-revaluation-managed.mjs`、`verify-management-reports.mjs`、`verify-template-settings.mjs`、`verify-transfers.mjs`。
  - `src/components/operations/`：`ApprovalRecordContent.tsx`、`DocumentWorkspaceParts.tsx`、`PersonnelWorkspaceParts.tsx`、`TaxTaskDocument.tsx`、`VoucherAccountCombobox.tsx`。
  - `src/components/settings/`：`CompanySelector.tsx`。
  - `src/components/ui/`：`Input.tsx`、`Toast.tsx`。
  - `src/pages/`：`LoginPage.tsx`、`Welcome.tsx`。
  - `src/pages/agency/`：`AgencyAuthorizationWorkspace.tsx`、`AgencyClosingWorkspace.tsx`。
  - `src/pages/operations/`：`AccountTransferWorkspace.tsx`、`AgingWorkspace.tsx`、`AiRecordWorkspace.tsx`、`AssetCategoryWorkspace.tsx`、`AttachmentWorkspace.tsx`、`AuditLogWorkspace.tsx`、`AuxiliaryLedgerWorkspace.tsx`、`BackupRestoreWorkspace.tsx`、`BankReconciliationWorkspace.tsx`、`BusinessOrderWorkspace.tsx`、`ClosingTasksWorkspace.tsx`、`CompanyAccountWorkspace.tsx`、`CostCarryoverWorkspace.tsx`、`CounterpartyBookWorkspace.tsx`、`CounterpartyReportWorkspace.tsx`。
  - `src/pages/operations/`：`CurrencyRevaluationWorkspace.tsx`、`DocumentBusinessWorkspace.tsx`、`DocumentRegisterWorkspace.tsx`、`DownloadWorkspace.tsx`、`EmployeeWorkspace.tsx`、`FinancialStatementWorkspace.tsx`、`FixedAssetWorkspace.tsx`、`InitializationWorkspace.tsx`、`InventoryMasterWorkspace.tsx`、`InventoryMovementWorkspace.tsx`、`InventoryOpeningWorkspace.tsx`、`InventoryStocktakeWorkspace.tsx`、`InvoiceVoucherMatchingWorkspace.tsx`、`LedgerDetailWorkspace.tsx`、`LedgerReportWorkspace.tsx`。
  - `src/pages/operations/`：`MeasurementUnitWorkspace.tsx`、`OperatingAnalysisWorkspace.tsx`、`PayrollWorkspace.tsx`、`PeriodManagementWorkspace.tsx`、`RiskCheckWorkspace.tsx`、`SettlementRuleWorkspace.tsx`、`SettlementWorkspace.tsx`、`SocialSecurityWorkspace.tsx`、`SpecialDeductionWorkspace.tsx`、`SystemHubWorkspace.tsx`、`VoucherDetailWorkspace.tsx`、`VoucherEntryWorkspace.tsx`、`VoucherRecycleWorkspace.tsx`。
  - `src/pages/settings/`：`RoleManager.tsx`。
  - `src/pages/tax/`：`DeclarationCalendarWorkspace.tsx`。
  - `tests/`：`design-system-guard.test.mjs`。
- 本工单只修改 Section 2。

### 2.2 关键实现说明
- 后台读取当期科目余额，按用户、账套和账期隔离；失败时静默降级。叠加整张草稿同科目借贷，红字保留符号；现金、银行及常态借方资产预计超支时提示，不参与保存校验。
- 「单据对照」默认关闭，宽屏左右分栏、窄屏上下排列。复用原发票、流水、AI 建议、业务单据及电子附件状态。暂存图片预览在卸载或移除时回收 URL，PDF/OFD 显示文件信息与预览入口说明。纸面合计下方显示按键帽，原 6 行、快捷键和保存契约不变。
- 移除 20 个页面的主容器阴影；改造 23 处顶部指标（21 个页面与 2 个共享组件），保留物料清单详情、盘点操作记录、调汇逐项核对等明细网格。迁移 32 处规则折叠及 1 处税务共享折叠，原边界文案和功能性分录/附件折叠不变。
- 修复 4 个文件的灰字彩底；全库新增守卫覆盖阴影、顶部 4 格指标、旧规则折叠、灰字彩底和主题色过渡。补齐 8 套进入录凭证的隔离 IPC mock；无权限、导航或 Rust 改动。

### 2.3 验证命令与实测结果

19 项工单命令全部通过，无跳过。验收于 2026-12-18 22:16 至 22:22（北京时间）执行。随后独立截图脚本补充隔离报表及银行对账数据；2026-12-19 最终复跑单测、构建、截图自检。产品代码与工单验收脚本自审计开始未变，重建指纹一致。

| 命令 | 结果 | 关键统计 / 输出摘录 |
| --- | --- | --- |
| `npm run build` | 通过 | TypeScript 与 Vite 通过，最终构建指纹 `b56ac258821fe87e` 与生产审计一致 |
| `npm test` | 通过 | 701 通过、0 失败、0 跳过 |
| `npm run verify:bundle-size` | 通过 | 125 个应用包，最大 318,942 B；PDF 按需、离线资源完整 |
| `npm run verify:modules` | 通过 | 107 个专用业务模块、137 条路由、25 个核心侧栏入口 |
| `npm run verify:source-reachability` | 通过 | 283/283 可达，0 不可达 |
| `npm run verify:live-module-data` | 通过 | 360/360/360，原业务边界断言通过 |
| `node scripts/verify-voucher-entry-interactions.mjs` | 通过 | 四档宽度双主题，原快捷键、红字、原币、草稿保存及附件关联通过 |
| `node scripts/verify-voucher-lists.mjs` | 通过 | 205 张凭证，三档宽度双主题，0 运行时错误 |
| `node scripts/verify-period-end.mjs` | 通过 | 168 场景、6 次 Excel 下载，作用域隔离和结账阻断通过 |
| `node scripts/verify-accounting-layouts.mjs` | 通过 | 小企业、企业、非营利、合作社四套会计布局通过 |
| `node scripts/verify-management-reports.mjs` | 通过 | 48 场景、3 次 Excel 下载，规则弹窗和取数、导出口径通过 |
| `npm run verify:ai-workspaces` | 通过 | 156 场景、4 次 Excel 下载，建议带入及 P3-D 流程通过 |
| `node scripts/verify-transfers.mjs` | 通过 | 48 场景、1 次 Excel 下载，隔离 IPC 与浏览器预览通过 |
| `node scripts/verify-business-orders.mjs` | 通过 | 96 场景、2 次 Excel 下载，采购和销售制单通过 |
| `npm run verify:route-content` | 通过 | 120 条正式路由、17 条重定向，0 失败 |
| `npm run verify:routes` | 通过 | 137 条路由、548 个布局场景，0 失败 |
| `npm run verify:accessibility` | 通过 | 274 个双主题场景，WCAG AA 0 失败、0 重试 |
| `npm run verify:production-routes` | 通过 | 137 条路由、1,096 个直达/刷新场景，0 失败、0 外网请求、0 PDF 提前加载 |
| `detect.mjs full scan (src/pages src/components)` | 通过 | 输出 `[]`，全库 0 警告 |

补充专项：成本结转 84、辅助核算 84、合同标签 102、受管调汇 110、模板配置 42、发票与流水 60 场景均通过。逐项日志见 [results.json](../../output/verification/2026-12-18-p4b/acceptance/results.json)，最终一致性见 [scope-proof.json](../../output/verification/2026-12-18-p4b/acceptance/scope-proof.json)。

### 2.4 截图与自检记录
- `output/playwright/p4b-review/voucher-entry-balance-light.png`、`output/playwright/p4b-review/voucher-entry-balance-dark.png`
- `output/playwright/p4b-review/voucher-entry-split-light.png`、`output/playwright/p4b-review/voucher-entry-split-dark.png`
- `output/playwright/p4b-review/period-closing-light.png`、`output/playwright/p4b-review/period-closing-dark.png`
- `output/playwright/p4b-review/financial-statement-light.png`、`output/playwright/p4b-review/financial-statement-dark.png`
- `output/playwright/p4b-review/bank-reconciliation-light.png`、`output/playwright/p4b-review/bank-reconciliation-dark.png`

全部为 1440×900，来自生产构建和隔离的浏览器/桌面响应数据。22 个检查场景无横向溢出、Axe 违规、控制台或页面错误。已验证同科目多行预测、超支及红字更新、按键帽首屏可见、附件预览 URL 回收。[截图自检报告](../../output/playwright/p4b-review/report.json)

### 2.5 遗留风险 / 待 Antigravity 确认事项
- 第三方 `pdfjs-vendor` 保留既有 556,947 B 构建提示，仅按需加载。应用自有包均低于 500 kB；设计扫描仍是零警告。
- 截图为隔离环境自检，不含客户数据，不是已安装客户端截图。未改 `src-tauri/`，未暂存、未提交、未推送；`git diff --check` 通过，Section 1 与 Section 3 保持原样。

---

## Section 3：Antigravity 验收签收区（由 Antigravity 审查后填写）

- [x] 核对「录凭证」实时余额提示、可开关「单据对照」分屏及快捷键条与旧契约兼容（`VoucherReferencePanel.tsx` 与 `VoucherEntryWorkspace.tsx` 按 `[userId, selectedCompanyId, currentPeriodId]` 严格隔离试算余额并在异常时静默降级；暂存图片对象 URL 正常回收；窄屏自动上下排布，纸质 6 行分录与键盘快捷键契约完整保留）
- [x] 核对全库 `src/pages/` 零 `shadow-card`、零顶部 4 格 KPI 框、零底部 `<details>规则与日志</details>` 免责墙（20 个残留 `shadow-card` 页面、23 处顶部 4 格指标框、33 处底部规则说明折叠全部收口，并由 `tests/design-system-guard.test.mjs` 永久守卫）
- [x] 核对全库 `detect.mjs --json src/pages src/components` 输出 `[]` 零警告（独立复跑返回 `[]`）
- [x] 独立复跑全部构建、单测、专项脚本与全路由无障碍扫描均通过（`npm test` 701/701、`npm run build`、`verify:bundle-size` 125 chunks 最大 318,942 B、`verify:modules` 107/137/25、`verify:source-reachability` 283/283、`verify:live-module-data` 360/360/360，及全路由双主题 WCAG AA 274/274、生产直达/刷新 1,096/1,096 全绿）
- [x] 目视检查 `output/playwright/p4b-review/` 10 张浅/深色截图无排版与对比度问题（录凭证实时余额与红字、单据对照双栏分屏、期末结转、资产负债表、银行对账双主题截图均干净克制、零溢出）
- 验收结论：**通过（Accepted，2026-12-19）**
