# 财税工作台设计系统与开发规范（Design System）

本规范是本项目 UI/UX 的单一真实来源（Single Source of Truth）。所有新增页面、组件或改版必须遵循本文档，并与 [AGENTS.md](../AGENTS.md)、[PRODUCT.md](../PRODUCT.md) 保持一致。

---

## 一、核心设计理念与反模式禁区

产品视觉定位为**“克制专业的现代财税桌面工作台 + 真实中国会计纸质凭证质感”**。

| 维度 | 允许做法（遵循规范） | 严禁做法（AI 模板感 / 反模式） |
| :--- | :--- | :--- |
| **色彩气质** | 冷灰中性画布 + 深青 (`#145369`) 点缀 | 高饱和纯蓝 (`#1f65a7`/`#174f82`)、装饰性渐变、霓虹边框 |
| **首页与概览** | 高密度客户列表、实际账务/申报/缴款进度条 | 9 张空泛宣传卡、6 张无意义堆叠 KPI、伪造百分比 |
| **数据真实性** | 每个字段可追溯到底层模型或明确标注状态 | 无后端字段支撑的假列（如 `信用等级`、`主办会计`、`部门主管`） |
| **导航组织** | 左侧核心分组 ≤ 30 项 + 顶部 `ModuleSubNav` + `⌘K` | 把近百个路由平铺堆进侧栏或隐藏深层入口不可达 |
| **动作呈现** | 行内高频 1–2 个动作 + `RowActionMenu` 收纳 | 每行塞满五六个按钮导致窄屏挤压换行或溢出 |
| **暗色模式** | 蓝灰语义深色层级（`#0b0f14` → `#141b23` → `#18202a`） | 纯黑死灰背景（`#0d0d0d` / `#111111` / `#171717` / `neutral-900`） |
| **主题切换** | 即时切换生效，无颜色延迟残影 | 在切换主题的容器/页签上使用 `transition-colors` |

---

## 二、精确色彩与双主题令牌（定义于 `src/styles.css`）

### 2.1 浅色主题（Light）

- **品牌主色**：`#145369`（主按钮/选中字色）、悬停 `#0f4052`、浅衬底 `#e9f3f6`、浅边框 `#b7d5df`
- **背景层级**：
  - 应用主画布：`#f4f7fa`
  - 左侧导航栏：`#f1f5f9`
  - 卡片/表格主表面：`#ffffff`
  - 次表面/表头：`bg-slate-50`（或 `bg-slate-50/90`）
- **边框与文本**：
  - 细线边框：`border-slate-200`（`#e2e8f0`）
  - 控件边框：`border-slate-300`（`#cbd5e1`）
  - 主文本：`text-slate-900`
  - 次文本/静音文本：`text-slate-600`（**重要**：在 `#f1f5f9` 或 `#e9f3f6` 浅底上严禁用 `text-slate-500` 或 `opacity-75` 渲染小字，确保 WCAG AA ≥ 4.5:1）
- **语义状态**：
  - 成功/已通过：`bg-emerald-50 text-emerald-700 border-emerald-200`
  - 警示/待处理：`bg-amber-50 text-amber-800 border-amber-200`
  - 危险/异常/阻断：`bg-rose-50 text-rose-700 border-rose-200`

### 2.2 深色主题（Dark）

- **品牌与交互**：主按钮 `dark:bg-[#1a6780]`（悬停 `dark:hover:bg-[#1f7894]`）、高亮字色 `dark:text-[#67c6df]`、激活底 `dark:bg-[#132b36]`、激活边 `dark:border-[#265363]`
- **背景层级（禁止使用 `#0d0d0d` / `#111111` / `#171717` / `neutral-900`）**：
  - 应用主画布：`dark:bg-[#0b0f14]`
  - 左侧导航栏：`dark:bg-[#10151c]`
  - 卡片/表格主表面：`dark:bg-[#141b23]`
  - 次表面/表头：`dark:bg-[#18202a]` 或 `dark:bg-[#19212b]`
  - 悬浮/抬升菜单：`dark:bg-[#1a232e]` 或 `dark:bg-[#1e2936]`
  - 输入框底色：`dark:bg-[#0e131a]`
- **边框与文本**：
  - 卡片/表格边框：`dark:border-[#26303d]`
  - 控件/输入边框：`dark:border-[#2e3a4a]` 或 `dark:border-[#344254]`
  - 主文本：`dark:text-slate-100`
  - 次文本：`dark:text-slate-300` / `dark:text-slate-400`

---

## 三、排版、圆角与控件尺寸规范

- **字号体系**：
  - 页面主标题 `<h1>`：`text-base font-semibold`（工作台内页）或 `text-lg font-semibold`
  - 表单与表格正文：`text-xs`（高密度财务工作区标准）或 `text-sm`
  - 辅助元信息：`text-[11px]` 或 `text-xs`
- **数字排版**：所有金额、税额、数量、期间、单号列**必须**使用 `tabular-nums`（需要等宽编码时加 `font-mono`），金额列统一右对齐 `text-right`。
- **圆角体系**：
  - 面板、主工作区卡片、抽屉、弹窗：`rounded-lg`
  - 按钮、输入框、下拉框、分段开关、局部小徽章：`rounded-md` 或 `rounded`
- **控件高度与间距**：
  - 工具栏按钮与筛选输入统一 `h-8`（表单主输入框可用 `h-9`）；图标纯按钮使用 `h-8 w-8 shrink-0 px-0` 并必须提供 `title` 与 `aria-label`。
  - 单元格推荐 `px-2.5 py-2.5`（紧密台账可用 `py-2`），表头使用 `font-medium` 避免与数字主值争抢视觉焦点。

---

## 四、统一壳层与标准组件复用清单

Codex 在开发新页面或改造页面时，优先复用以下既有组件，不另造同类轮子：

| 类别 | 组件 / 模块 | 真实文件路径 | 使用约束与职责 |
| :--- | :--- | :--- | :--- |
| **统一桌面壳** | `DesktopShell` | `src/components/layout/DesktopShell.tsx` | 机构端与账套端共享外壳；内置顶栏、折叠侧栏、`SystemRestoreNotice`、`⌘K` 弹窗及外层 `<main>` |
| **账套外壳** | `AppShell` | `src/components/layout/AppShell.tsx` | 25 项核心导航 + 可折叠 `extendedBusinessItems`；禁止直接往此文件堆塞二级菜单 |
| **机构外壳** | `AgencyLayout` | `src/pages/agency/AgencyLayout.tsx` | 代理机构模块统一外框（共享 `DesktopShell`） |
| **模块二级导航** | `ModuleSubNav` | `src/components/layout/ModuleSubNav.tsx` | 同组子路由自动渲染顶部页签，配置集中在 `src/lib/navigationConfig.ts` |
| **多页签栏** | `WorkspaceTabs` | `src/components/layout/WorkspaceTabs.tsx` | 账套内页签切换与未保存状态提示；容器禁用 `transition-colors` |
| **快捷命令面板** | `CommandPalette` | `src/components/layout/CommandPalette.tsx` | `⌘K / Ctrl+K` 一键切换账套、账期、跳转任意注册路由 |
| **抽屉详情** | `DetailDrawer` | `src/components/ui/DetailDrawer.tsx` | 替代大块跳转详情，支持 `Esc` 关闭与焦点恢复 |
| **行操作收纳** | `RowActionMenu` | `src/components/ui/RowActionMenu.tsx` | 超过 2 个行级操作时用 `...` 菜单收纳低频操作，自动防视口溢出 |
| **弹窗框架** | `DocumentDialog` | `src/components/operations/DocumentDialog.tsx` | 单据编辑、详情查看、确认删除弹窗的统一承载框 |
| **导出与打印条** | `OperationalExportActions` | `src/components/operations/OperationalExportActions.tsx` | Excel/PDF/打印导出工具条（内建 `recordExportJob` 原件归档与权限边界） |
| **财务报表导出** | `AccountingReportExportActions` | `src/components/operations/AccountingReportExportActions.tsx` | 账簿与法定财务报表专用导出组件 |
| **分页控件** | `OperationalPagination` | `src/components/operations/OperationalPagination.tsx` | 统一列表分页与每页条数切换 |
| **纸质凭证网格** | `VoucherSheetTable` / `VoucherAmountCell` | `src/components/operations/VoucherSheetTable.tsx` / `VoucherAmountCell.tsx` | 记账凭证 13 位亿千百十万千百十元角分格线与键盘快捷录入 |
| **组合导出** | `ExportSplitButton` | `src/components/operations/ExportSplitButton.tsx` | 主按钮直出 Excel，下拉收纳 PDF 与打印 |
| **规则与日志** | `WorkspaceRulesButton` | `src/components/operations/WorkspaceRulesButton.tsx` | 在工具栏触发规则与日志弹窗 |
| **凭证单据对照** | `VoucherReferencePanel` | `src/components/operations/VoucherReferencePanel.tsx` | 只读展示制证来源、待归档附件和已保存附件入口 |
| **操作确认** | `confirmAction` / `ConfirmDialogHost` | `src/components/ui/ConfirmDialog.tsx` | 原生 Top Layer 确认；默认聚焦取消，Escape 只关闭本层，作用域切换作废 |

---

## 五、核心页面版式结构

- 有 1px 边框的主工作区不得叠加 `shadow-card`；阴影只用于菜单、抽屉和弹窗等浮层。
- 列表指标用单行内联 `<dl>` 或筛选标签计数，窄屏自然换行，不使用 4 格大数字 KPI 框。
- 工具栏用 `[ 导出Excel | ▾ ]` 组合按钮：Excel 一步下载，PDF 和打印收纳到支持键盘和 Escape 的菜单。
- 规则说明与日志通过工具栏按钮打开弹窗，不在主列表底部堆叠说明块。

1. **标准业务台账 / 报表四段式结构**：
   - **Header**：左侧 `<h1>` + 上下文副标题（账套/账期/说明，保证首屏文本充足且语义清晰），右侧操作区按「图标刷新 → `OperationalExportActions` → 次操作 → 唯一主动作按钮 (`bg-[#145369]`)」排列。
   - **Summary Strip（可选）**：只展示有数据依据的核心指标，标签与等宽数字同行。
   - **Filter Toolbar**：左侧互斥态分段按钮 / 下拉筛选，右侧搜索框。
   - **Data Surface**：宽屏 `@container` 表格（列宽固定/防横向溢出）+ 窄屏记录视图 + `OperationalPagination`。低频规则与日志从工具栏按需查看。
2. **纸质记账凭证（录入与详情）**：
   - 保持白色/深蓝灰凭证纸面、`记账凭证` 双下划线居中抬头、凭证字号与附单据数同行紧凑排布。
   - 来源单号、总摘要、制单/修改/审核时间戳、业务标签等低频扩展项收纳于底部折叠 `<details>`；仅在 `sr-only` 中额外保留金额大写兜底文本以满足契约测试。
3. **多作用域复用工作区**（如 `DownloadWorkspace`、`SettlementWorkspace`）：
   - 共用组件挂在不同路由（如 `/agency/downloads` 与 `/downloads`）时，表格列头文字必须体现作用域差异，防止触发 `audit-route-content` 的 `duplicate-business-table` 校验。

---

## 六、工程避雷手册（已踩过的真实坑点）

1. **禁用主题容器上的 `transition-colors`**
   - 原因：Playwright 无障碍脚本会即时切换 `document.documentElement.classList.toggle('dark')` 后立刻调用 Axe 检测；`transition-colors` 150ms 过渡会让按钮/页签在检测瞬间停留在接近白色的中间态，导致 `color-contrast` 失败。
2. **严禁 Tailwind 同属性类名拼接覆盖**
   - 错误写法：`className={toolClass + (active ? ' bg-[#145369] text-white' : '')}`（当 `toolClass` 本身含 `bg-white text-slate-700` 时，Tailwind v4 CSS 顺序会导致颜色相互覆盖失效，亮/暗模式出现极低对比度）。
   - 正确写法：提取共享结构类 `toolBaseClass`，再通过三元表达式切换互斥的 `activeToolClass` 与 `inactiveToolClass`。
3. **保留 `'main main'` 语义嵌套**
   - 22 个专项验收脚本均执行 `AxeBuilder({ page }).include('main main')`。因此 `DesktopShell.tsx` 外层必须保留 `<main>`，且工作区内容页保持内部 `<main>`，不可随意将外壳 `<main>` 改回 `<div>`。
4. **保持 `src/App.tsx` 的认证引导与静态正则契约**
   - `tests/project-contracts.test.mjs` 与 `tests/auth-session-bootstrap.test.mjs` 会静态正则匹配 `import { lazy, Suspense, useEffect } from 'react'` 及至少 2 处 `if (!isInitialized)`。若需兼容隔离 Playwright 的 pre-auth 注入，在 `if (!isInitialized)` 代码块内部再判断 `if (!(isAuthenticated && user)) return <SessionLoading />`，并在 `App` 组件用独立 `useRef` 防止 StrictMode 双重 `checkAuth()` 覆盖状态。
5. **注意 WCAG AA 临界文本色**
   - `#62748e`（`text-slate-500`）在 `#f1f5f9` 背景上对比度仅 `4.34:1`；小字叠加 `opacity-75` 在 `#e9f3f6` 上仅 `4.14:1`——均低于 4.5:1。此类浅底场景一律用 `text-slate-600` 并去除多余透明度。
6. **新增/维护 `scripts/verify-*.mjs` 的隔离 Mock**
   - 当测试账户使用 `role: 'admin'` 时，壳层中的 `<SystemRestoreNotice />` 会自动调用 `get_local_backup_status`，请在该脚本 mock 中返回合法初始状态对象，避免被 `__*Unexpected` 捕获；同时 `create_export_job` 必须返回含 `operator`、`artifact_state`、`artifact_sha256`、`artifact_size` 及非空 `created_at` 的完整结构以通过 `src/lib/exportJobs.ts` 校验。

---

## 七、Codex 每次改完 UI/功能后的提交前自检

1. 检查新增/修改文件是否全部落在需求作用域内，`src-tauri/` 变更是否已跑 `cargo check`。
2. 确认无任何旧色值或禁止项残留，运行 `npm test && npm run build`。
3. 如涉及路由、表格或样式变化，运行 `npm run verify:modules && npm run verify:route-content && npm run verify:routes && npm run verify:accessibility` 并确认 0 failures。
4. 在对应 `docs/handoff/` 工单的 Section 2 如实填写改动文件与实测结果。
