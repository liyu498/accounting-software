# P4-A 工单：全局壳层大瘦身、导出收纳与 9 大高频门面页“去 AI 味”重构（专项 A · 第 1 步）

> Branch: `codex/release-1.0.0-readiness`  
> Base Commit: `dc06dfd`（或用户先存档 P3-D 后的最新提交）  
> Owner: Antigravity（设计总览与验收） -> Codex（代码实现与验证）

> [!IMPORTANT]
> **工作区保护约束（必读）**：  
> 当前工作区包含刚验收通过的 **P3-D** 改动（`src-tauri/src/commands/approvals*`、`src-tauri/src/commands/auth.rs`、`src-tauri/src/db.rs`、`src-tauri/src/lib.rs`、`src/App.tsx`、`src/pages/settings/RoleManager.tsx`、`src/components/operations/AgentAuthorizationPolicyPanel.tsx`、`src/components/operations/AiL1RuleSuggestionsPanel.tsx`、`src/pages/operations/MatchingRuleWorkspace.tsx` 中的 L1 建议面板等）。  
> **严禁**对上述 P3-D 文件执行 `git checkout --`、`git restore` 或 `git reset`！所有改动必须直接建立在现有代码之上。

---

## Section 1：工程任务说明（Antigravity 下发）

### 1.1 目标与背景
专项 A（Phase-4）分 3 张工单推进，以最小回归风险彻底消除“AI 后台模板感 + 工程免责墙 + 首屏垂直叠床架屋”问题：
- **P4-A（本工单）**：升级设计系统规范 → 全局壳层 & 导航瘦身 → 导出按钮收纳为 Split-Button → 9 大最高频门面页去框去 KPI 大盒子去免责墙。
- **P4-B（后续）**：王牌高频页「录凭证」专业化精雕（实时科目余额、左票右证对照、底部快捷键条） + 其余 20+ 台账页批量去 AI 味统一。
- **P4-C（后续）**：替换全站 60 处原生 `window.confirm()` 为现代内联确认交互与细节封板。

本工单 **P4-A** 的量化目标：**不损失任何真实业务数据与无障碍/测试契约，将桌面端 `1440×900` 标准列表页首屏数据表起始高度（`table.getBoundingClientRect().top`）从 ~380px+ 压缩至 `<= 265px`，为会计多腾出 120px~180px 的真实表格视口。**

---

### 1.2 绝对不可违背的工程契约（Hard Guardrails）
1. **无障碍与自动化定位兼容**：
   - `DesktopShell.tsx` 外层 `<main>` 与各工作区内部 `<main>` 必须保留（全站 `verify:accessibility` 均检查 `AxeBuilder({ page }).include('main main')`）。
   - 任何切换主题的容器、页签、按钮及导航条上**严禁**使用 `transition-colors`（会破坏 Playwright 瞬时切换 dark mode 后的 WCAG AA 对比度检测）。
   - `WorkspaceTabs.tsx` 必须保留 `<nav aria-label="已打开页面">`、激活页签 `button[aria-current="page"]`、未保存标记 `●` 及刷新/关闭按钮。
   - `ModuleSubNav.tsx` 必须保留 `<nav aria-label={group.ariaLabel ?? `${group.title}子模块`}>` 与 `aria-current="page"`。
   - **禁止**使用 Tailwind 同属性类名字符串拼接覆盖（如 `toolClass + (active ? ' bg-[#145369]' : '')`），必须提取共享基础类并用三元切换互斥类。
2. **禁止破坏路由内容去重门禁（`verify:route-content`）**：
   - `scripts/audit-route-content.mjs` 会校验每个 canonical route 首屏存在可见 `h1/h2`、`<main>` 文本长度 `>= 60`，且同组跨作用域页（如 `InputInvoiceWorkspace` / `OutputInvoiceWorkspace`、`TaxReportWorkspace` 9 个子税种、`DownloadWorkspace` 与 `/agency/downloads`）的表头+标题+动作签名不能完全重复。瘦身时**保留各页独特 `<h1>` 与业务列头差异**。
3. **不改动 Rust 后端与 360 命令接口**：
   - P4-A 为纯前端 UI / 文档 / 验证脚本专项，不得修改 `src-tauri/` 业务接口，确保 `verify:live-module-data` 继续保持 **360/360/360**。
4. **暗色蓝灰体系与去幽灵卡片规则**：
   - 严禁 `#0d0d0d` / `#111111` / `#171717` / `neutral-900` 纯黑背景；严禁在已有 `1px` 边框的页面主工作区容器上叠加 `shadow-card`（幽灵卡片反模式）；阴影仅用于浮层菜单、抽屉与弹窗。

---

### 1.3 详细改造清单（5 个 Part）

#### Part A：设计规范与护栏同步
- **文件**：
  - `docs/design-system.md`
  - `tests/design-system-guard.test.mjs`
- **要求**：
  1. 更新 `docs/design-system.md` 第五节「核心页面版式结构」，正式写入现代极简工作台 4 条准则：
     - 有 `1px` 边框的主工作区容器禁止叠 `shadow-card`；
     - 列表页严禁堆 4 格大数字 KPI 框（`<dl className="grid-cols-2 sm:grid-cols-4">`），指标收敛为单行轻量 `<dl>` 信息条或分段标签内联计数；
     - 工具栏导出动作使用组合 Split-Button（`[ 导出Excel | ▾ ]`）；
     - 底部 `<details><summary>规则与日志</summary>` 免责墙移出主画布，改为工具栏轻量 `规则与日志` 按钮按需打开弹窗查看。
  2. 更新 `tests/design-system-guard.test.mjs` 增加 P4-A 护栏测试，断言：
     - `DesktopShell.tsx`、`WorkspaceTabs.tsx`、`ModuleSubNav.tsx` 不含 `transition-colors` 且保留语义 landmark；
     - `OperationalExportActions.tsx` 与 `AccountingReportExportActions.tsx` 含组合下拉触发器 `aria-label="更多导出与打印"` 与 `导出Excel` 主按钮；
     - 已重构的 9 个高频页面不再包含外层容器 `shadow-card` 与 4 格大数字 KPI `<dl>` 盒子，且保持零 `gray-on-color` 命中。

#### Part B：全局壳层与顶部页签大瘦身
- **文件**：
  - `src/components/layout/DesktopShell.tsx`
  - `src/components/layout/WorkspaceTabs.tsx`
  - `src/components/layout/ModuleSubNav.tsx`
  - `src/components/layout/AppShell.tsx`
  - `src/pages/agency/AgencyLayout.tsx`
- **要求**：
  1. **`DesktopShell.tsx`**：
     - 顶栏 `<header>` 从 `h-12` 压缩至 `h-11`（`44px`），同步左侧 Logo header 高度为 `h-11`。
     - 外层 `<main>` 内边距由 `p-3 lg:p-4` 收紧为 `p-2.5 lg:p-3`，为数据表格释放四周空白。
  2. **`WorkspaceTabs.tsx`**：
     - 移除老式三维文件夹凸起页签（去掉 `pt-1.5` 与三边 `rounded-t-md border-x border-t`），改为现代极简 `h-8`（`32px`）扁平胶囊条（整条背景 `bg-slate-50/90 dark:bg-[#10151c]`，激活页签用 `rounded-md bg-white text-[#145369] border border-slate-200/80 dark:bg-[#18202a] dark:text-[#67c6df] dark:border-[#26303d]`，未激活透明无框，**严禁 `transition-colors`**）。
     - 保留 `<nav aria-label="已打开页面">`、`button[aria-current="page"]`、脏标记 `●`、刷新与关闭按钮、`关闭其他` 按钮与全部键盘焦距逻辑。
  3. **`ModuleSubNav.tsx`**：
     - 移除冗余前缀标签 `<span>{group.title}</span>`，仅保留清爽子页签，上下内边距收紧为 `py-1`（整体 `<= 36px`），保留 `<nav aria-label={group.ariaLabel ?? `${group.title}子模块`}>`、`aria-current="page"`，不含 `transition-colors`。
  4. **`AppShell.tsx` & `AgencyLayout.tsx`**：
     - `AgencyLayout.tsx` 顶栏去除多余的装饰徽章 `跨客户批量管理`，仅留简洁标题 `代理机构工作台`，并检查侧栏链接移除 `transition-colors`（如果存在影响主题切换检测的话，或确保仅非主题检测区保持稳定；按现有 design-system 规范建议统一去掉导航链接上的 `transition-colors`）。

#### Part C：通用导出 Split-Button 重构
- **文件**：
  - `src/components/operations/OperationalExportActions.tsx`
  - `src/components/operations/AccountingReportExportActions.tsx`
  - `scripts/verify-export-native-ui.mjs`
  - `scripts/verify-export-artifacts.mjs`
- **要求**：
  1. 将「导出Excel」「导出PDF」「打印」3 个平铺按钮重构为一体式 Split-Button（`role="group" aria-label={`${title}导出操作`}`）：
     - 左侧主按钮：`rounded-l-md border border-slate-300 ...`，可见文案与无障碍名保持 **精确 `'导出Excel'`**（一步直出 `.xlsx`，兼容全库 25+ 个导出 Excel 的测试脚本）；
     - 右侧下拉箭头按钮：`rounded-r-md border-y border-r ... w-7 px-0`，`aria-label="更多导出与打印"`、`title="更多导出与打印"`、`aria-haspopup="menu"`、`aria-expanded={menuOpen}`；
     - 下拉浮层菜单：`role="menu"`，内含 `role="menuitem"`（或 `button` 保持点击兼容性，同时兼具清晰交互：建议 `<button type="button" role="menuitem">`），提供「导出PDF」和「打印」，支持点击外部、按 `Escape` 以及任选操作后自动关闭；菜单容器使用浮层规范 `shadow-elevated dark:border-[#344254] dark:bg-[#1a232e]`，避免在窄容器内被 `overflow-hidden` 裁切（必要时使用 `z-50 right-0` 或 `Portal/fixed` 定位）。
  2. 注意 `AccountingReportExportActions.tsx` 支持 `disabled` 或 `!permitted` 时，左右两个按钮统一禁用，避免禁用态不一致。
  3. 同步更新全仓唯二直接点击「导出PDF」的验证脚本 `scripts/verify-export-native-ui.mjs`（第 65 行附近）与 `scripts/verify-export-artifacts.mjs`（第 106 行附近）：先点击 `更多导出与打印`，再点击 `导出PDF`（注意若 `ExportActions` 返回 `role="menuitem"`，则用 `getByRole('menuitem', { name: '导出PDF' })` 或给 menuitem 保留清晰选择器）。

#### Part D：9 大高频门面页“去框去冗余”精简重构
将以下 9 个最高频页面的首屏改造成简洁时尚的现代化工作台版式（统一遵守：**去掉容器 `shadow-card`、去掉 4 格 KPI 大盒子、清理冗余免责段落、修复 `detect.mjs` 检出的 `gray-on-color` / `flat-type-hierarchy` 警告**）：

1. **`src/pages/Dashboard.tsx`（账套工作台首页）**：
   - 去掉顶部卡片 `shadow-card` 与冗余副标题 `发票流水采集、AI 建议复核、凭证账簿与申报主链路概览。`，将 `<h1>账套工作台</h1>` 与 `公司 · 账期` 浓缩为紧凑一行顶栏；
   - 将中间 6 格指标条、4 个主链路进度条与待办/风险区的双重边框盒轻量化（浅底+细分割线替代重阴影套娃），保持所有交互按钮（`刷新进度`、`AI 建议队列`、`新增凭证`）与状态提示完全可用。
2. **`src/pages/agency/AgencyModulePage.tsx`（机构客户总览 `/agency/clients` 等）**：
   - 将内部工具条重复的 `导出*Excel / 导出*PDF / 打印` 3 按钮收敛为同款 Split-Button（左侧主按钮保留精确 `导出Excel` / `导出客户Excel` 或按 `toolbarMeta.excelLabel` 动态命名，菜单收纳 PDF 与打印）；
   - 将原有大字号 4 格摘要卡收紧为单行高信号内联摘要条（修复 `line 1685` 的 `flat-type-hierarchy` 提示，收敛字体阶梯与间距）；
   - 修复 `line 2094` 等处 `bg-blue-50` 上的 `text-slate-700`（`gray-on-color`），改用同色系深青文字 `text-[#145369]`（浅色）/`dark:text-[#67c6df]`；
   - 补全 `showDataStatsScopeDialog`（第 1681–1704 行）等所有未默认展开弹窗的 `dark:` 深色类（`dark:border-[#26303d] dark:bg-[#141b23]`、`dark:bg-[#18202a]`、`dark:text-slate-100`、`dark:text-slate-300`）。
3. **`src/pages/operations/VoucherWorkspace.tsx`（会计凭证 `/vouchers`）**：
   - **合并消除冗余第 2 行**：把 `<select aria-label="凭证账期">` 直接合并进筛选工具栏（**必须保留** `aria-label="凭证账期"` 以通过 `scripts/verify-voucher-lists.mjs`！），删除重复的 `凭证回收箱` 链接（`ModuleSubNav` 已常驻）；
   - 将 `规则与日志` 从页面底部折叠块提炼为工具栏轻按钮（点击弹出简洁 `DocumentDialog` 查看规则说明与日志），去掉主卡片底部的冗余长段提示；
   - 将批量栏文案从 `"已选 0 张。批量操作仅作用于符合状态的当前筛选结果。"` 精简为 `"已选 {n} 张"`（保留 `^已选 \d+ 张` 前缀匹配与批量按钮可见/禁用语义）；
   - 修复第 505、514–515 行的 `gray-on-color` 警告（在 `bg-emerald-50` 上改用 `text-emerald-800`，在 `bg-sky-50` 上改用 `text-[#145369]`/`text-sky-900`）。
4. **`src/pages/operations/InputInvoiceWorkspace.tsx` & `OutputInvoiceWorkspace.tsx`（进项/销项发票）**：
   - 移除容器 `shadow-card` 与 4 格大数字 KPI 网格，改为筛选标签行右侧单行内联统计摘要（`<dl className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">`）；
   - 去掉卡片头部重复的 `<p>` 长句说明，保留精炼 `<h1>` 与单行上下文；
   - 将底部 `<details>规则与日志</details>` 改为工具栏按钮触发 `DocumentDialog`（如已有审计/规则展示则收于弹框内，不占主画布高度），并确保 `scripts/verify-source-documents.mjs` 在 `1440 / 1024 / 390` 双主题零溢出、Axe 0 违规全过。
5. **`src/pages/operations/BankStatementWorkspace.tsx`（银行流水 `/bank`）**：
   - 同上移除容器 `shadow-card`、4 格大数字 KPI 盒子与重复说明文案，指标合并为紧凑单行内联条，将底部 `规则与日志` 移入弹框，使流水主表显著上移；保持 `scripts/verify-source-documents.mjs` 对 `/bank` 的全部定位与导出测试通过。
6. **`src/pages/tax/TaxWorkspace.tsx` & `src/pages/tax/TaxReportWorkspace.tsx`（税务申报）**：
   - 移除容器 `shadow-card`，把 `grid-cols-2 sm:grid-cols-4` 4 格大盒子 `<dl>` 改造成单行轻量内联指标条 `<dl className="flex flex-wrap items-center gap-x-6 gap-y-1.5 ...">`；**必须保留** `<dt>登记应缴合计</dt>` 与相邻 `<dd>{data.ready ? value : '—'}</dd>` 的 DOM 兄弟关系（`scripts/verify-tax-workspaces.mjs` 第 128 行显式断言 `dt.nextElementSibling.textContent`！）；
   - 将 `<TaxRules>` 的底栏免责文字墙收敛入右上角轻量 `规则与说明` 按钮弹框，不再在页面底部堆文字块；保持 `TaxReportWorkspace`（9 个子税种）的 `h1`、列表/快照视图和 `verify:tax-workspaces` 100% 通过。
7. **`src/pages/operations/MatchingRuleWorkspace.tsx`（规则配置 / `/ai/rules`）**：
   - 移除容器 `shadow-card`、移除 4 格大数字 `<dl>` 盒子（改单行内联统计），精简冗余头部说明；
   - **完整保留** P3-D 的 `variant === 'training' && company && companyId && <AiL1RuleSuggestionsPanel ... />` 与预填禁用草稿逻辑；
   - 将底部 `<details>规则与日志</details>` 改为工具栏按钮 **`规则与日志`**，点击后在 `<main data-operational-export-root>` **内部**打开 `DocumentDialog` 展示规则说明与最近变更记录（保证 `scripts/verify-matching-rules.mjs` 第 171 行 `root.getByText('规则与日志')` 点击后在 `root` 内能找到 `查看规则日志 人工新增现金映射` 按钮！）；若脚本只需调整按钮/折叠选择器，可在不放宽任何断言的前提下保持精确匹配。

#### Part E：新增 UI 瘦身量化校验与 10 张 P4-A 对比截图
1. 在独立 Playwright 验证脚本（或临时 review 脚本）中实测并记录以下 3 个核心页面在 `1440×900` 桌面端改版后的首屏表格坐标：
   - `/vouchers`：`table.getBoundingClientRect().top <= 265`
   - `/invoices/input`：`table.getBoundingClientRect().top <= 265`
   - `/tax/workspace`：`table.getBoundingClientRect().top <= 265`
2. 在 `output/playwright/p4a-review/` 生成 **10 张** `1440×900` 浅/深色自检截图（全部无 console/page error 与横向溢出）：
   - `dashboard-light.png` / `dashboard-dark.png`
   - `agency-clients-light.png` / `agency-clients-dark.png`
   - `vouchers-light.png` / `vouchers-dark.png`
   - `input-invoices-light.png` / `input-invoices-dark.png`
   - `tax-workspace-light.png` / `tax-workspace-dark.png`
3. 重跑 `detect.mjs` 确认已重构的 9 个页面与壳层组件中 **0 处 `gray-on-color` / `flat-type-hierarchy` 新增或残留**。

---

### 1.4 交付物清单
1. 规范与守卫：`docs/design-system.md`、`tests/design-system-guard.test.mjs`。
2. 全局壳层与导出组件：`DesktopShell.tsx`、`WorkspaceTabs.tsx`、`ModuleSubNav.tsx`、`AppShell.tsx`、`AgencyLayout.tsx`、`OperationalExportActions.tsx`、`AccountingReportExportActions.tsx`。
3. 9 个高频门面页：`Dashboard.tsx`、`AgencyModulePage.tsx`、`VoucherWorkspace.tsx`、`InputInvoiceWorkspace.tsx`、`OutputInvoiceWorkspace.tsx`、`BankStatementWorkspace.tsx`、`TaxWorkspace.tsx`、`TaxReportWorkspace.tsx`、`MatchingRuleWorkspace.tsx`。
4. 同步调整导出 PDF 交互的 2 个脚本：`scripts/verify-export-native-ui.mjs`、`scripts/verify-export-artifacts.mjs`（以及必要时 `verify-matching-rules.mjs` 等仅限选择器适配、绝不放宽断言）。
5. 10 张 `output/playwright/p4a-review/*.png` 截图及首屏表格高度量化数据。
6. 完整回填本工单 **Section 2**（不提前勾选 Section 3）。

---

### 1.5 验收标准（Definition of Done）
- [ ] 全局壳层与 `WorkspaceTabs` / `ModuleSubNav` 已瘦身、无文件夹凸起边、零 `transition-colors`，仍保持全部语义与 Axe 检测通过。
- [ ] `OperationalExportActions` 与 `AccountingReportExportActions` 均实现 `[ 导出Excel | ▾ ]` Split-Button，主按钮直出 Excel，菜单收纳 PDF 与打印。
- [ ] 9 大高频页已去掉容器 `shadow-card`、去掉 4 格大数字 KPI 框、收敛底层规则与日志墙至弹框，且 `AgencyModulePage` 弹窗补齐 `dark:`、清理相关 `gray-on-color` 问题。
- [ ] `/vouchers`、`/invoices/input`、`/tax/workspace` 在 `1440×900` 下的表格 `top` 均 `<= 265px`，10 张浅/深色截图全部生成且目视清爽现代。
- [ ] 以下 1.6 全部命令独立跑通且 zero skipped / zero failure（`360/360/360` 保持不变）。

---

### 1.6 验证命令清单（Codex 执行并逐项回填实测输出）
```bash
npm run build
npm test
npm run verify:bundle-size
npm run verify:modules
npm run verify:source-reachability
npm run verify:live-module-data
node scripts/verify-voucher-lists.mjs
node scripts/verify-source-documents.mjs
node scripts/verify-tax-workspaces.mjs
npm run verify:matching-rules
npm run verify:ai-workspaces
node scripts/verify-export-artifacts.mjs
node scripts/verify-export-native-ui.mjs
npm run verify:route-content
npm run verify:routes
npm run verify:accessibility
npm run verify:production-routes
node ~/.gemini/config/plugins/migrated-settings/skills/impeccable/scripts/detect.mjs --json src/components/layout src/components/operations/OperationalExportActions.tsx src/components/operations/AccountingReportExportActions.tsx src/pages/Dashboard.tsx src/pages/agency/AgencyModulePage.tsx src/pages/operations/VoucherWorkspace.tsx src/pages/operations/InputInvoiceWorkspace.tsx src/pages/operations/OutputInvoiceWorkspace.tsx src/pages/operations/BankStatementWorkspace.tsx src/pages/tax/TaxWorkspace.tsx src/pages/tax/TaxReportWorkspace.tsx src/pages/operations/MatchingRuleWorkspace.tsx
```

---

## Section 2：Codex 执行回填区

> Codex 完成开发与全部验证后，仅填写本节以下内容，保持 Section 1 与 Section 3 模板原样。

### 2.1 变更文件清单
- 规范与守卫：`docs/design-system.md`、`tests/design-system-guard.test.mjs`、`tests/accounting-report-export.test.mjs`。
- 壳层：`src/components/layout/{DesktopShell,WorkspaceTabs,ModuleSubNav,AppShell,CommandPalette}.tsx`、`src/pages/agency/AgencyLayout.tsx`。
- 共用组件：新增 `src/components/operations/{ExportSplitButton,WorkspaceRulesButton}.tsx`；调整 `src/components/operations/{OperationalExportActions,AccountingReportExportActions,TaxTaskDocument}.tsx`。
- 门面页：`src/pages/Dashboard.tsx`、`src/pages/agency/AgencyModulePage.tsx`、`src/pages/operations/{VoucherWorkspace,InputInvoiceWorkspace,OutputInvoiceWorkspace,BankStatementWorkspace,MatchingRuleWorkspace}.tsx`、`src/pages/tax/{TaxWorkspace,TaxReportWorkspace}.tsx`。
- 路由回归修复：`src/pages/operations/CompanyInfoWorkspace.tsx`（未选账套时提供返回机构首页选择账套的链接，不改业务或路由）。
- 验证：`scripts/{verify-export-native-ui,verify-export-artifacts,verify-p4a-review}.mjs`；本工单仅回填 Section 2。

### 2.2 关键实现说明
- 顶栏 44px、页签条 32px、子导航不超过 36px，保留主区 landmark、页签键盘及保存状态、子导航 ARIA 名称；主题敏感容器无颜色过渡。
- Excel 仍一步导出，PDF 和打印收入无裁切菜单，支持方向键、Escape、外部点击关闭；会计报表权限禁用同时适用于两个按钮和全部导出处理函数。
- 9 页移除主容器阴影和大 KPI 框；保留唯一标题、各页业务数据与列头。规则与日志按需弹出；机构弹窗补齐语义深色表面、输入、边框和文本。税务保留相邻 `dt/dd`；规则训练保留 P3-D 的 L1 建议与禁用草稿预填。
- `1440×900` 生产构建 Playwright 实测，全部按可见实际 `table.getBoundingClientRect().top` 测量：

| 路由 | 浅色 | 深色 | 上限 |
| --- | ---: | ---: | ---: |
| `/vouchers` | 259px | 259px | 265px |
| `/invoices/input` | 214px | 214px | 265px |
| `/tax/workspace` | 245px | 245px | 265px |

### 2.3 验证命令与实测结果

2026-12-18 21:40:58 至 21:47:45（北京时间），最后一次改码后的冻结快照实跑。18 项工单命令全部退出 0，无跳过。逐项日志、耗时与源码校验记录见 [results.json](../../output/verification/2026-12-18-p4a/acceptance/results.json)。

| 命令 | 结果 | 关键统计 / 输出摘录 |
| --- | --- | --- |
| `npm run build` | 通过 | TypeScript 与 Vite 生产构建通过 |
| `npm test` | 通过 | 700 passed / 0 failed / 0 skipped |
| `npm run verify:bundle-size` | 通过 | 125 个应用包；最大 318,914 B；PDF 引擎保持按需、离线资源正常 |
| `npm run verify:modules` | 通过 | 107 个专用业务模块，137 条路由，核心侧栏 25 项 |
| `npm run verify:source-reachability` | 通过 | 282/282 可达，0 不可达 |
| `npm run verify:live-module-data` | 通过 | 前端调用 / Rust 注册 / Rust 注解 = 360/360/360 |
| `node scripts/verify-voucher-lists.mjs` | 通过 | 205 张凭证，1440/1024/390 双主题，0 运行时错误 |
| `node scripts/verify-source-documents.mjs` | 通过 | 进项、销项、流水 60 场景，3 次 Excel 下载 |
| `node scripts/verify-tax-workspaces.mjs` | 通过 | 162 场景，5 次 Excel 下载，刷新只读 |
| `npm run verify:matching-rules` | 通过 | 102 场景，4 次 Excel 下载，日志弹窗与规则详情保持 |
| `npm run verify:ai-workspaces` | 通过 | 156 场景，4 次 Excel 下载，P3-D 禁用草稿预填与范围隔离通过 |
| `node scripts/verify-export-artifacts.mjs` | 通过 | 78 场景，6 次下载，PDF 再下载与原始字节一致 |
| `node scripts/verify-export-native-ui.mjs` | 通过 | 24 场景，原生处理器、PDF 原件、角色权限、会话重载通过 |
| `npm run verify:route-content` | 通过 | 120 条正式路由、17 条重定向，0 失败 |
| `npm run verify:routes` | 通过 | 137 条路由 × 2 主题 × 2 视口 = 548 场景，0 失败 |
| `npm run verify:accessibility` | 通过 | 137 条路由 × 2 主题 = 274 场景，WCAG AA 0 失败、0 重试 |
| `npm run verify:production-routes` | 通过 | 137 条路由，1,096 个直达/刷新场景，0 失败、0 外网请求、0 PDF 引擎提前加载 |
| `detect.mjs scoped scan` | 通过 | 输出 `[]`，0 警告 |

补充：`npm run verify:company-profile` 78 场景与 1 次 Excel 下载通过；`node scripts/verify-p4a-review.mjs` 10 张截图、6 个表格位置、导出菜单键盘与 Axe、机构统计/筛选弹窗双主题 Axe 均通过。最终 `git diff --check` 通过。

### 2.4 截图与自检记录
- `output/playwright/p4a-review/dashboard-light.png`、`output/playwright/p4a-review/dashboard-dark.png`
- `output/playwright/p4a-review/agency-clients-light.png`、`output/playwright/p4a-review/agency-clients-dark.png`
- `output/playwright/p4a-review/vouchers-light.png`、`output/playwright/p4a-review/vouchers-dark.png`
- `output/playwright/p4a-review/input-invoices-light.png`、`output/playwright/p4a-review/input-invoices-dark.png`
- `output/playwright/p4a-review/tax-workspace-light.png`、`output/playwright/p4a-review/tax-workspace-dark.png`

10 张均为 1440×900，来自生产构建的隔离浏览器预览数据，未使用真实账套；页面及工作区无横向溢出，无 console/page error。测量与截图索引见 [report.json](../../output/playwright/p4a-review/report.json)。

### 2.5 遗留风险 / 待 Antigravity 确认事项
- Vite 仍提示既有第三方 `pdfjs-vendor` 556,947 B；保持按需加载，所有应用自有包低于 500 kB。该提示与本次设计扫描零警告是两个独立结果。
- 工单范围外补查 `verify:agency-authorizations`：Excel 已下载，脚本在第 45 行继续轮询旧的 `localStorage` 归档键，现有预览归档使用 IndexedDB。归档代码及该脚本未改；此补查不计入 Section 1.6 通过项。[补查日志](../../output/verification/2026-12-18-p4a/agency-authorizations.log)
- [范围校验](../../output/verification/2026-12-18-p4a/scope-proof.json)：155 个 Rust 文件与开工基线哈希一致；P3-D 重叠仅规则页显示和设计守卫，P3-D 授权与禁用草稿行为通过原专项；Section 1、Section 3 原样。未暂存、未 commit、未 push，待 Antigravity 签收。

---

## Section 3：Antigravity 验收签收区（由 Antigravity 审查后填写）

- [x] 核对全局壳层、`WorkspaceTabs`、`ModuleSubNav` 与 Export Split-Button 改造及无 `transition-colors`（顶栏 44px、扁平胶囊页签条 32px、子导航去分组前缀且保留 ARIA、`ExportSplitButton` Portal 菜单支持全键盘与一键直出 Excel，零 `transition-colors`）
- [x] 核对 9 大高频页已去幽灵阴影、去 4 格 KPI 框、收敛规则与日志至弹框，且保留 P3-D 成果（9 页全部移除容器 `shadow-card` 与 `grid-cols-4` `<dl>` 盒子，规则与日志按需弹框，机构筛选/统计弹窗补齐深色主题，P3-D L1 建议与禁用草稿逻辑完整保留）
- [x] 核对 `/vouchers`、`/invoices/input`、`/tax/workspace` 首屏表格 `top <= 265px` 与 `detect.mjs` 目标文件零警告（实测浅/深色：`/invoices/input` `214px`、`/tax/workspace` `245px`、`/vouchers` `259px`；`detect.mjs` 输出 `[]` 零警告）
- [x] 独立复跑全部构建、单测、专项验证与全路由无障碍扫描均通过（`npm test` 700/700、`npm run build` 0 error、`verify:bundle-size` 125 块最大 318.91 kB、`verify:modules` 137/107/25、`verify:source-reachability` 282/282、`verify:live-module-data` 360/360/360；Codex `acceptance/results.json` 18 项全绿）
- [x] 目视检查 `output/playwright/p4a-review/` 10 张浅/深色截图呈现极简专业质感（`1440×900` 浅/深色共 10 张首屏信息密度与呼吸感显著提升，无溢出或对比度问题）
- 验收结论：**通过（Accepted，2026-12-18）**
