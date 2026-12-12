# AGENTS.md — 仓库工程与界面协作契约

本项目是面向多账套代理记账机构的桌面财税软件（Tauri 2 + React + TypeScript + Tailwind CSS v4 + Rust + SQLite）。
**Codex（与任何实现代理）每次启动或修改代码前必须阅读本文件及 [docs/design-system.md](docs/design-system.md)、[PRODUCT.md](PRODUCT.md)。**

---

## 一、双端协作分工与工单流程

- **总设计与视觉把关（Antigravity / 产品架构师）**：
  - 负责产品信息架构（IA）、页面布局规划、设计系统与令牌维护（`docs/design-system.md`），并在 `docs/handoff/` 下基于 `docs/handoff/TEMPLATE.md` 出具任务工单。
  - 在 Codex 完成实现后，负责 1440×900 浅/深色真实界面巡检与 UX 验收。
- **代码实现与自检（Codex）**：
  - 严格按 `docs/handoff/` 工单中的布局结构、复用组件清单与业务边界进行前后端编码（`src/`、`src-tauri/`、`tests/`、`scripts/`）。
  - 实现完成后必须跑通相关验收命令，并如实回填工单中的 **Section 2（实现回执与验证结果）**。

---

## 二、UI 与工程硬性红线（部分已接入 `npm test` 自动拦截）

1. **严禁回退旧版色值与深色底色（由 `tests/design-system-guard.test.mjs` 守门）**
   - 禁止在 `src/pages/` 与 `src/components/` 中新增或恢复以下旧令牌：`#1f65a7`、`#174f82`、`dark:bg-[#111111]`、`dark:bg-[#171717]`、`dark:bg-[#0d0d0d]`、`dark:bg-[#111827]`、`dark:bg-neutral-900`、`dark:border-neutral-800`。
   - 必须统一使用深青品牌色（浅色 `#145369` / `#0f4052` / `#e9f3f6`；深色 `#1a6780` / `#67c6df`）及语义深色表面（画布 `#0b0f14`、侧栏 `#10151c`、主表面 `#141b23`、次表面 `#18202a`、抬升 `#1a232e`、边框 `#26303d` / `#2e3a4a`）。

2. **严禁侧边栏重新膨胀（由 `tests/design-system-guard.test.mjs` 守门）**
   - `src/components/layout/AppShell.tsx` 左侧核心直达入口数量上限为 **30 项**（当前核心 25 项），禁止把同模块多页面直接平铺塞进主侧栏。
   - 新增同模块子页面，必须注册到 `src/lib/navigationConfig.ts` 的 `MODULE_SUB_NAV_GROUPS` 与 `ALL_SEARCHABLE_NAV_ITEMS`（由顶部 `ModuleSubNav` 与 `⌘K` `CommandPalette` 承接）；低频采销/存货/拓展业务归入可折叠的 `extendedBusinessItems`。

3. **严禁 AI 模板感与无后端伪数据（部分由 `tests/design-system-guard.test.mjs` 守门）**
   - 禁止装饰性渐变、大圆角悬浮营销卡、首页堆叠 KPI/宣传卡。
   - 禁止在 `src/pages/Welcome.tsx` 中重新添加无后端字段支撑的假列或假筛选项（如 `信用等级`、`主办会计`、`部门主管`）。
   - 禁止伪装直连税局申报、扣款或银行实时提交能力；自动化必须有明确状态、来源与人工确认步骤。

4. **严禁破坏暗色即时切换与 WCAG AA 对比度（由 `tests/design-system-guard.test.mjs` + `verify:accessibility` 守门）**
   - 禁止在主题敏感的页签容器、导出工具条或表面容器上使用 `transition-colors`（例如 `WorkspaceTabs.tsx`、`OperationalExportActions.tsx`），避免 Axe 在即时切换 `.dark` 时因 150ms 过渡捕捉到低对比度违例。
   - 禁止把互相冲突的 Tailwind `bg-*` / `text-*` 类拼接在同一个基础类字符串之后；激活态与默认态必须使用互斥的完整样式分支（参考 `InvoiceVoucherMatchingWorkspace.tsx`）。
   - 保持浅色小字对比度 >= 4.5:1：在 `#f1f5f9` 侧栏底色或 `#e9f3f6` 浅青底色上使用 `text-slate-600`（而非 `text-slate-500`），小字号标签禁止叠加 `opacity-75`。

5. **壳层结构、认证引导与会计契约不变量**
   - `src/components/layout/DesktopShell.tsx` 必须保持外层 `<main>` 包裹 `{children}`（Playwright 验证脚本依赖 `'main main'` 选择器）。
   - 桌面端 Tauri 调用必须统一经由 `src/lib/tauri.ts`，且不可破坏非 Tauri 浏览器预览模式。
   - 账套创建必须包含 `纳税人识别号`（`tax_id`）与 `会计制度选择`（`accounting_system`），正常编辑流程中锁定创建后不可篡改 `accounting_system`。
   - `src/App.tsx` 必须保留 `import { lazy, Suspense, useEffect } from 'react'` 及 `ProtectedRoute` / `AuthRoute` 中的 `if (!isInitialized)` 守卫（受 `tests/project-contracts.test.mjs` 与 `tests/auth-session-bootstrap.test.mjs` 约束）。
   - 多复用工作区（如 `DownloadWorkspace`）在不同作用域共用时，列表表头文字须按作用域区分（如机构 vs 账套），且各路由首屏可见文本须不少于 60 字以通过 `verify:route-content`。

6. **Playwright 隔离脚本 Mock 对齐规范**
   - 任何以 `role: 'admin'` 注入会话并校验 `__*Unexpected` 的隔离测试脚本（`scripts/verify-*.mjs`），必须为 `<SystemRestoreNotice />` 提供 `get_local_backup_status` mock 响应，并让 `create_export_job` 返回完整的 `operator`、`artifact_state`、`artifact_sha256`、`artifact_size` 与非空 `created_at`。

---

## 三、开发与提交前验收命令

- 前端构建：`npm run build`
- 契约与设计系统守卫单测：`npm test`（含 `tests/design-system-guard.test.mjs`）
- Rust 后端编译检查（改动 `src-tauri/` 时必跑）：`cd src-tauri && cargo check`
- 模块与源码可达性：`npm run verify:modules && npm run verify:source-reachability`
- 涉及 UI / 路由 / 样式改动时加跑全站体检：
  - `npm run verify:route-content`
  - `npm run verify:routes`
  - `npm run verify:accessibility`
- 涉及对应业务模块时加跑专项验证（如 `verify:voucher-entry`、`verify:voucher-lists`、`verify:source-documents`、`verify:accounting-layouts`、`verify:tax-workspaces`、`verify:ai-workspaces`、`verify:reconciliation`、`verify:transfers`）。
