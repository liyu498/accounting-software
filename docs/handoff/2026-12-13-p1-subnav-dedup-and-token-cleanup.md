# 工单：`2026-12-13-p1-subnav-dedup-and-token-cleanup`

> 先阅读 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。执行后把改动与实测结果如实回填 **Section 2**。基线提交：`d643183`。

---

## Section 1：设计规格（由 Antigravity 出单）

### 1.1 目标
- **Part A**：消除“顶部 `ModuleSubNav` + 页内重复 `<nav>`”的双层导航，释放垂直空间。
- **Part B**：清零残余次级蓝/中性色，并把守门测试加严。
- **不做**：不新增功能、不改业务逻辑/Rust、不动路由数量；不 `git commit` / `git push`。

### 1.2 Part A：子导航去重

**A1. 直接删除（与 `ModuleSubNav` 完全重复）**
| 文件 | 要删除的 `<nav>` |
| :--- | :--- |
| `src/pages/operations/LedgerReportWorkspace.tsx` | `aria-label="账簿"`（约第 126 行） |
| `src/pages/operations/FinancialStatementWorkspace.tsx` | `aria-label="财务报表"`（约第 1122 行） |
| `src/pages/operations/CounterpartyBookWorkspace.tsx` | `aria-label="往来报表"`（约第 131 行）；**保留**约第 154 行 `往来单位目录` |
| `src/pages/operations/OperatingAnalysisWorkspace.tsx` | `aria-label="经营分析"`（约第 85 行） |
| `src/components/operations/PersonnelWorkspaceParts.tsx` | `aria-label="人事业务"`（约第 19 行） |

> 前提：先核对这些路由确实都登记在 `src/lib/navigationConfig.ts` 的 `MODULE_SUB_NAV_GROUPS` 中（`ledgers`、`statements`、`operating-reports`、`payroll`）。若某路由未登记，先补登记再删页内导航，不得让页面失去切换入口。
> **保留不删**：`LedgerDetailWorkspace` 的 `科目目录`、`往来单位目录` 等目录型侧栏，以及同路由内用 state / `?view=` 切换的视图条（`InventoryOpeningWorkspace`、`PeriodManagementWorkspace`、`ClosingTasksWorkspace`、`CurrencyWorkspace`、`CurrencyValuationWorkspace` 等）。

**A2. 精简（去掉重复项，仅保留跨模块快捷链接）**
- `src/components/operations/DocumentWorkspaceParts.tsx`（`aria-label="原始资料"`）：去掉 `/documents`、`/receipts`、`/expenses/reimbursements`；保留 `/attachments`、`/tax/stamp`、`/bank`、`/bank/reconciliation`，做成紧凑次级行；若剩余不足以成行则并入页头次操作。
- `src/pages/operations/SettlementWorkspace.tsx`（`aria-label="核销关联业务"`）：去掉 `/settlement/receivable`、`/settlement/payable`、`/aging`；保留发票 / 流水 / 往来报表等跨模块链接。
- `src/pages/tax/TaxWorkspace.tsx`（`aria-label="申报关联页面"`）：去掉 `/tax/reports`、`/tax/calendar`、`/tax/receipts`；仅保留 `/settings/tax-adapters`（授权中心），移入页头次操作区。

**A3. 保证 Playwright 选择器与 ARIA 不被破坏**
- `SubNavGroup` 增加可选 `ariaLabel?: string`；`ModuleSubNav.tsx` 使用 `aria-label={group.ariaLabel ?? \`${group.title}子模块\`}`。
- 为 `statements` 配 `ariaLabel: '财务报表'`（`scripts/verify-accounting-layouts.mjs:174` 依赖），`documents` 配 `'原始资料'`（`scripts/verify-business-documents.mjs:219` 依赖），`ledgers` 配 `'账簿'`，`payroll` 配 `'人事业务'`。
- 删除 `ModuleSubNav.tsx` 链接上的 `transition-colors`。
- 若仍有脚本因导航被删而失败：只允许改成通过 `ModuleSubNav` 点击，**严禁**删减业务/对比度/溢出断言。

### 1.3 Part B：残余色值清零

**B1. 以下文件清除 `bg-blue-600`、`dark:bg-blue-600`、`bg-sky-600`、`#19568e`、`dark:bg-neutral-950`、`dark:border-neutral-600`，改用设计系统令牌（主按钮 `bg-[#145369] hover:bg-[#0f4052]`，深色 `dark:bg-[#1a6780]`，输入底 `dark:bg-[#0e131a]`，边框 `dark:border-[#2e3a4a]`）：**
- `src/pages/settings/RoleManager.tsx`
- `src/pages/operations/InitializationWorkspace.tsx`
- `src/pages/operations/CompanyInfoWorkspace.tsx`
- `src/pages/operations/ReportFormulaWorkspace.tsx`
- `src/pages/operations/ArchiveProfileWorkspace.tsx`
- `src/pages/operations/TemplateSettingsWorkspace.tsx`
- `src/pages/operations/VoucherEntryWorkspace.tsx`
- `src/components/operations/AttachmentPdfCanvas.tsx`
- `src/components/operations/VoucherAccountCombobox.tsx`
- `src/components/operations/AuxiliaryOpeningEditor.tsx`

**B2.** `AssetCategoryWorkspace.tsx`、`CurrencyWorkspace.tsx`、`CurrencyValuationWorkspace.tsx` 页内按钮/链接中的 `border-blue-600`、`text-blue-700`、`text-blue-800`、`dark:text-blue-300` 同步改为深青令牌（链接 `text-[#145369] dark:text-[#67c6df]`）。先用 `rg` 全量确认实际命中，勿只改清单。

**B3. 升级 `tests/design-system-guard.test.mjs`**
- `forbiddenTokens` 追加：`bg-blue-600`、`dark:bg-blue-600`、`bg-sky-600`、`#19568e`、`dark:bg-neutral-950`、`dark:border-neutral-600`。
- 新增断言：`ModuleSubNav.tsx` 不含 `transition-colors`；A1 的 5 处页内 `<nav>` 的 `aria-label` 不再出现在对应文件中。
- 被禁用的 token 若在 `AttachmentPdfCanvas.tsx` 等处属于 PDF 画布的刻意色，先在回执中说明再决定是否加白名单，不要静默豁免。

### 1.4 红线
遵守 AGENTS.md 全部红线：不回退旧色值；不让侧栏膨胀；不用 `transition-colors` 于主题敏感容器；激活/默认态用互斥完整类名；浅底小字用 `text-slate-600`。

### 1.5 验收命令
1. `npm run build && npm test && npm run verify:modules && npm run verify:source-reachability`
2. 关联专项：`verify:accounting-layouts`、`verify:counterparty-books`、`verify:management-reports`、`verify:personnel`、`verify:business-documents`、`verify:settlements`、`verify:tax-workspaces`、`verify:voucher-entry`、`verify:template-settings`、`verify:report-formulas`、`verify:archive-profiles`、`verify:company-profile`
3. 全站：`verify:route-content`、`verify:routes`、`verify:accessibility`

---

## Section 2：实现回执（由 Codex 回填）

- **完成状态 / 基线**：Part A / Part B 已实现并完成工程自检；基线及当前 HEAD 均为 `d643183947297efe9640ece7c73d82ae5544b48d`。未执行 `git commit` / `git push`，未修改 Rust、业务数据逻辑、路由表或认证引导契约。

### 修改文件

- **A1 导航删除**：`LedgerReportWorkspace.tsx`、`FinancialStatementWorkspace.tsx`、`CounterpartyBookWorkspace.tsx`、`OperatingAnalysisWorkspace.tsx`、`PersonnelWorkspaceParts.tsx`。
- **A2 跨模块次操作**：`DocumentWorkspaceParts.tsx`、`SettlementWorkspace.tsx`、`TaxWorkspace.tsx`。
- **A3 导航契约**：`src/lib/navigationConfig.ts`、`src/components/layout/ModuleSubNav.tsx`。
- **B 全量实际命中清理（32 文件，不限于工单示例）**：
  - `src/components/operations/`：`AttachmentPdfCanvas.tsx`、`AttachmentRecordDetails.tsx`、`AuxiliaryOpeningEditor.tsx`、`VoucherAccountCombobox.tsx`。
  - `src/pages/settings/RoleManager.tsx`。
  - `src/pages/operations/`：`AccountCodeWorkspace.tsx`、`ArchiveProfileWorkspace.tsx`、`AssetCategoryWorkspace.tsx`、`AuxiliaryWorkspace.tsx`、`BusinessOrderWorkspace.tsx`、`BusinessTagWorkspace.tsx`、`CompanyAccountWorkspace.tsx`、`CompanyInfoWorkspace.tsx`、`ContractLedgerWorkspace.tsx`、`CurrencyAttributionWorkspace.tsx`、`CurrencyRevaluationWorkspace.tsx`、`CurrencyValuationWorkspace.tsx`、`CurrencyWorkspace.tsx`、`DocumentRegisterWorkspace.tsx`、`EmployeeWorkspace.tsx`、`FixedAssetWorkspace.tsx`、`ForeignOpeningWorkspace.tsx`、`InitializationWorkspace.tsx`、`InventoryMasterWorkspace.tsx`、`ManagedRevaluationPanel.tsx`、`MeasurementUnitWorkspace.tsx`、`PayrollWorkspace.tsx`、`ReportFormulaWorkspace.tsx`、`SocialSecurityWorkspace.tsx`、`SpecialDeductionWorkspace.tsx`、`TemplateSettingsWorkspace.tsx`、`VoucherEntryWorkspace.tsx`。
- **实际回归缺陷 / 守门**：`src/components/ui/Button.tsx`、`tests/design-system-guard.test.mjs`；两处报表空态说明仍在上述 A1 文件中。
- **测试导航兼容**：仅修改 `scripts/verify-attachment-native-ui.mjs` 的账套切换点击，保留异步关联期间的外部切换模拟。
- 精确路径列表见 [changed-files.txt](../../output/verification/2026-12-13-p1-subnav-dedup-and-token-cleanup/changed-files.txt)，共 45 个代码/测试文件，加本工单回执。

### Part A 实现与登记核对

在删除页内导航前逐组核对：A1 的 **25 个路由全部已登记**，无需新增或移动路由。A2 移除的 9 个同组入口也均已登记。新增守门同时验证这些 34 个路由可被 `getModuleSubNav` 正确解析，且位于 `ALL_SEARCHABLE_NAV_ITEMS` 中。

| 分组 | 删除前登记核对（均已存在） | 结果 |
| :--- | :--- | :--- |
| `ledgers` | `/reports/ledgers`、`/reports/trial-balance`、`/reports/account-summary`、`/reports/general-ledger`、`/reports/subsidiary-ledger`、`/reports/multi-column-ledger`、`/reports/auxiliary-balance`、`/reports/auxiliary-ledger` | 全部已登记 |
| `statements` | `/reports`、`/reports/balance-sheet`、`/reports/income-statement`、`/reports/income-quarter`、`/reports/cash-flow`、`/reports/cash-flow-quarter`、`/reports/equity-change` | 全部已登记 |
| `operating-reports` | `/reports/receivable-summary`、`/reports/receivable-detail`、`/reports/payable-summary`、`/reports/payable-detail`、`/reports/operating-status`、`/reports/operating-performance` | 全部已登记 |
| `payroll` | `/payroll`、`/employees`、`/social-security`、`/special-deductions` | 全部已登记 |

- 五处重复页内 `<nav>` 已删除；保留 `科目目录`、`往来单位目录` 以及外币、期末、存货等同路由视图切换；不删除 `WorkspaceTabs` 的“已打开页面”页签。
- 单据的附件/印花税/银行流水/对账快捷入口保留原有场景条件，移入页头上下文次操作，避免为一两个链接单占一行；核销页仅保留发票、流水、往来报表的紧凑跨模块行；申报页仅将授权中心移入页头次操作。
- `SubNavGroup.ariaLabel?: string` 已补齐，`ModuleSubNav` 优先使用 `group.ariaLabel`，未配置时使用分组标题加“子模块”的默认名称；`statements/documents/ledgers/payroll` 分别保留“财务报表/原始资料/账簿/人事业务”选择器。
- 移除 `ModuleSubNav` 的 `transition-colors`，次级小字改用 `text-slate-600 dark:text-slate-400`。
- 去重后全站审计发现 `/reports` 与 `/reports/operating-performance` 的无账套页面可见文本均降至 58 字；补齐“未选择取数范围、不显示余额/指标”的实际空态说明。未恢复重复导航、添加假指标或降低 60 字断言。

### Part B 实现与白名单决定

- 工单 B1 六类禁用项以及 B2 的 `border-blue-600 / text-blue-700 / text-blue-800 / dark:text-blue-300` 在 `src/pages`、`src/components` 全量扫描均为 **0 命中**（包含清单外实际命中文件）。主动作、输入、边框、链接及悬停态改为设计系统令牌。
- 模板、报表公式、档案和主体资料的按钮拆出结构类与互斥的普通/主动作样式；外币视图条使用互斥的完整激活/默认样式，不把品牌色追加在含默认颜色的基础类之后。
- **白名单：不新增，空列表。** `AttachmentPdfCanvas` 命中的是 PDF 外围滚动容器，改为 `dark:bg-[#18202a]`；原 PDF 字节、画布绘制和原件颜色不变，不需要画布豁免。追加原生附件专项实际验证 PDF 蓝色像素、SHA-256、保存副本、权限和账套隔离。
- 业务标签“蓝色”色样的 `bg-blue-500` 是用户登记的数据色样，不属于本单禁用 token，保留其含义；未为其添加守门白名单。语义成功/警告/危险状态色保留。
- 守门追加 B1 六项及 B2 四项；新增 A1 五处导航删除、路由/搜索入口登记、四个 ARIA 名称和 `ModuleSubNav` 禁用颜色过渡的检查。
- 企业资料专项暴露共享 `Button` 在保存失败弹窗中因 `transition-colors` 产生瞬态低对比度，已移除该过渡并加入回归守门。
- 唯一修改的既有专项脚本仅更新账套导航点击：相对于 `d643183`，**49 个业务/权限/对比度/溢出等断言调用逐项文本完全一致**，含 Axe 调用；详见 [断言完整性证据](../../output/verification/2026-12-13-p1-subnav-dedup-and-token-cleanup/navigation-assertion-integrity.json)。未使用跳过审计、延迟取样或放宽阈值的开关。

### 最终实跑验收

| 命令 | 最后结果 |
| :--- | :--- |
| `npm run build` | PASS / exit 0，TypeScript + Vite 构建通过 |
| `npm test` | PASS / exit 0，673 / 673 passed，0 failed，0 skipped |
| `npm run verify:modules` | PASS / exit 0，137 路由、107 专用模块、25 核心侧栏入口，数量与基线一致 |
| `npm run verify:source-reachability` | PASS / exit 0，256 / 256 可达，0 不可达 |
| `npm run verify:accounting-layouts` | PASS / exit 0 |
| `npm run verify:counterparty-books` | PASS / exit 0 |
| `npm run verify:management-reports` | PASS / exit 0 |
| `npm run verify:personnel` | PASS / exit 0 |
| `npm run verify:business-documents` | PASS / exit 0 |
| `npm run verify:settlements` | PASS / exit 0 |
| `npm run verify:tax-workspaces` | PASS / exit 0 |
| `npm run verify:voucher-entry` | PASS / exit 0 |
| `npm run verify:template-settings` | PASS / exit 0 |
| `npm run verify:report-formulas` | PASS / exit 0 |
| `npm run verify:archive-profiles` | PASS / exit 0 |
| `npm run verify:company-profile` | PASS / exit 0 |
| `npm run verify:route-content` | PASS / exit 0，137 routes，120 canonical routes，17 redirects，0 failures |
| `npm run verify:routes` | PASS / exit 0，548 个浅深色桌面/移动页面，0 failures，无横向溢出或大面积亮底 |
| `npm run verify:accessibility` | PASS / exit 0，274 个浅深色页面，0 failures，0 context retries |
| `git diff --check` | PASS / exit 0 |

追加专项也均为最终代码后实跑：`verify:currency-settings`（48 场景）、`verify:currency-valuation`（70 场景）、`verify:fixed-assets`（84 场景）、`verify:attachment-native-ui`（36 场景、实际原生处理器与隔离 SQLite、PDF 画布及原件校验通过）。无 Rust 变更，本单不新增后端代码或后端验收范围。

**原始输出**：[逐项退出码汇总](../../output/verification/2026-12-13-p1-subnav-dedup-and-token-cleanup/results.json)；同目录保留 `verify-*.log`、构建/单测/模块/源码可达性日志、三份路由审计 JSON、`token-audit.json`。以上是最后一次代码修复后的完整复跑结果，不引用修复前失败结果作为通过证据。

### 风险与视觉复核

- 未发现本单未解决的验收失败项；未更改路由数量、业务逻辑、Rust、认证引导或 `DesktopShell <main>` 契约。
- 已补拍并自检 1440×900 报表总览无账套场景：[浅色](../../output/playwright/p1-subnav-reports-light-1440x900.png)、[深色](../../output/playwright/p1-subnav-reports-dark-1440x900.png)。关联专项另保留四种会计制度的实际夹具截图。
- 请 Antigravity 在 Section 3 重点复核：去重后的页头高度、单据/核销/申报跨模块入口位置、外币视图选中态、档案/权限主按钮及原件预览容器。Section 3 保持待验收，不以自动化通过代替设计验收。
- Vite 的既有 >500 kB 产物告警仍存在；未调整阈值，未进行工单外拆包重构。

---

## Section 3：视觉验收（由 Antigravity 填写）

- **1440×900 浅/深色截图抽检**：`验收通过（2026-12-13）`
- **核验要点**：
  - 独立复跑验证：`npm test`（**673 / 673 passed，0 failed，0 skipped**）、`npm run verify:modules`（137 路由 / 107 专用业务模块 / 25 核心侧栏入口）、`npm run verify:source-reachability`（256 / 256 源文件可达）。
  - 产物与红线检查：核对 [results.json](../../output/verification/2026-12-13-p1-subnav-dedup-and-token-cleanup/results.json)，16 项关联/追加专项与 3 项全站审计（`verify:route-content`、`verify:accessibility`、`verify:routes`）全部 `code: 0`，守门白名单为空，未改动 `src-tauri/`，未执行提交/推送。
  - 实机截图人工审阅（16 张 1440×900 浅/深色：报表总览、科目余额表、税务申报工作台、单据登记、应收核销、币种与汇率、机构角色与权限）：
    - 账簿与财务报表顶部仅保留单层 `ModuleSubNav`，双层导航已完全消除，空态说明克制清晰；
    - 税务申报「授权中心」与单据「附件中心 / 印花税登记」位置紧凑合理，核销页仅保留跨模块快捷入口；
    - 外币视图激活态与 `RoleManager` 主按钮、暗色表头全面对齐深青 `#145369` / `#67c6df` 与语义深色表面，零旧蓝残留。
- **退回修改项**：`无`。
