# 工单：`2026-12-13-p0-verification-and-backend-baseline`

> **流转规则**：请先阅读 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。执行本工单后请将改动与实测结果如实回填至 **Section 2**。

---

## Section 1：工程基线收口与验证规范（由 Antigravity 出单）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-13-p0-verification-and-backend-baseline`
- **关联模块**：全仓库自动化专项验收脚本（`scripts/verify-*.mjs`）+ Rust/SQLite 后端基线（`src-tauri/`）
- **核心目标（一句话）**：拉齐仓库尚未覆盖到的隔离 Playwright 专项验收脚本的 Tauri IPC mock 契约并逐个跑绿，同时验证 Rust/SQLite 后端编译与单元测试通过，彻底收口改版后的工程基线。
- **明确不做（Out of Scope）**：
  - 不做新业务功能开发。
  - 不做页面大改版或双层子导航去重（留待 P1-A 工单）。
  - 不主动执行 `git commit` 或 `git push`（待验收完成后由用户决定提交粒度）。

### 1.2 涉及范围与精确脚本清单

此前已跑通的 15 项核心验收（`build`、`test`、`verify:modules`、`verify:source-reachability`、`verify:voucher-entry`、`verify:voucher-lists`、`verify:source-documents`、`verify:reconciliation`、`verify:transfers`、`verify:accounting-layouts`、`verify:tax-workspaces`、`verify:ai-workspaces`、`verify:route-content`、`verify:routes`、`verify:accessibility`）已对齐；以下 **30 个隔离专项脚本** 仍沿用旧版 `create_export_job` mock（缺少 `operator`/`artifact_*`/非空 `created_at`）及/或缺少 `admin` 会话下 `<SystemRestoreNotice />` 调用的 `get_local_backup_status` mock：

1. **基础档案、模板与规则（9 个）**
   - `npm run verify:account-settings`（`scripts/verify-account-settings.mjs`）
   - `npm run verify:archive-profiles`（`scripts/verify-archive-profiles.mjs`）
   - `npm run verify:auxiliary-settings`（`scripts/verify-auxiliary-settings.mjs`）
   - `npm run verify:bank-accounts`（`scripts/verify-bank-accounts.mjs`）
   - `npm run verify:company-profile`（`scripts/verify-company-profile.mjs`）
   - `npm run verify:contract-tags`（`scripts/verify-contract-tags.mjs`）
   - `npm run verify:matching-rules`（`scripts/verify-matching-rules.mjs`）
   - `npm run verify:template-settings`（`scripts/verify-template-settings.mjs`）
   - `npm run verify:report-formulas`（`scripts/verify-report-formulas.mjs`）

2. **往来账簿与经营报表（2 个）**
   - `npm run verify:counterparty-books`（`scripts/verify-counterparty-books.mjs`）
   - `npm run verify:management-reports`（`scripts/verify-management-reports.mjs`）

3. **业务单据、人事薪酬与核销（4 个）**
   - `npm run verify:business-documents`（`scripts/verify-business-documents.mjs`）
   - `npm run verify:business-orders`（`scripts/verify-business-orders.mjs`）
   - `npm run verify:personnel`（`scripts/verify-personnel.mjs`）
   - `npm run verify:settlements`（`scripts/verify-settlements.mjs`）

4. **固定资产、存货与成本结转（6 个）**
   - `npm run verify:fixed-assets`（`scripts/verify-fixed-assets.mjs`）
   - `npm run verify:inventory-master`（`scripts/verify-inventory-master.mjs`）
   - `npm run verify:inventory-opening`（`scripts/verify-inventory-opening.mjs`）
   - `npm run verify:inventory-movements`（`scripts/verify-inventory-movements.mjs`）
   - `npm run verify:inventory-stocktakes`（`scripts/verify-inventory-stocktakes.mjs`）
   - `npm run verify:cost-carryovers`（`scripts/verify-cost-carryovers.mjs`）

5. **外币、期末与机构结账（9 个）**
   - `npm run verify:currency-settings`（`scripts/verify-currency-settings.mjs`）
   - `npm run verify:currency-openings`（`scripts/verify-currency-openings.mjs`）
   - `npm run verify:currency-valuation`（`scripts/verify-currency-valuation.mjs`）
   - `npm run verify:currency-attributions`（`scripts/verify-currency-attributions.mjs`）
   - `npm run verify:currency-revaluation`（`scripts/verify-currency-revaluation.mjs`）
   - `npm run verify:currency-revaluation-managed`（`scripts/verify-currency-revaluation-managed.mjs`）
   - `npm run verify:period-end`（`scripts/verify-period-end.mjs`）
   - `npm run verify:period-settings`（`scripts/verify-period-settings.mjs`）
   - `npm run verify:agency-closing`（`scripts/verify-agency-closing.mjs`）

> **补充防御**：`scripts/verify-accounting-layouts.mjs`、`scripts/verify-source-documents.mjs`、`scripts/verify-voucher-lists.mjs` 若未显式拦截 `get_local_backup_status`，也可顺手补齐该 read-only mock 以避免运行时静默失败。

### 1.3 标准 Mock 对齐规范

参照已通过验证的 `scripts/verify-tax-workspaces.mjs:86-87` 与 `scripts/verify-source-documents.mjs:58`（严格镜像 `src-tauri/src/commands/export_jobs.rs` 与 `src/lib/systemBackupWorkflow.js`）：

```js
if (command === 'get_local_backup_status') {
  return {
    scope: 'instance',
    currentSchemaVersion: 1,
    automaticIntervalHours: 24,
    automaticRetention: 7,
    unreadableVerifications: 0,
    verifications: [],
    pendingRestore: null,
    lastRestoreEvent: null,
  }
}

if (command === 'create_export_job') {
  return {
    ...args.input,
    id: 'export-id', // 保留原脚本期望的 id，以及 window.__closingExportJobs.unshift(job) 等既有钩子
    operator: '隔离验收员',
    artifact_state: args.input.artifact ? 'stored' : 'print',
    artifact_sha256: args.input.artifact?.sha256 ?? null,
    artifact_size: args.input.artifact ? atob(args.input.artifact.base64).length : null,
    created_at: '2026-11-30T00:00:00Z',
    expires_at: null,
  }
}
```

### 1.4 失败排查与修改红线

1. **严禁弱化或删除断言**：不可删除或放宽任何业务逻辑断言、WCAG AA `AxeBuilder` 对比度断言、`scrollWidth > innerWidth` 溢出断言，以及权限/范围隔离断言。
2. **导航选择器兼容**：若某个脚本因新版侧栏收拢（`AppShell.tsx` + `ModuleSubNav.tsx`）导致从其他模块直接点击 `a[href="..."]` 超时，参照 `scripts/verify-accounting-layouts.mjs` 的修法，在测试脚本内先点击对应的侧栏一级模块入口，再点击子模块页签；**严禁**为此把子页面重新平铺回左侧侧栏。
3. **真实 UI/对比度缺陷处理**：如果跑这 30 个脚本时暴露出某个具体工作区页面在亮/暗模式或窄屏下存在真实对比度违例、Tailwind 冲突类名覆盖、`transition-colors` 瞬态滞后或横向溢出：
   - 严格按 `AGENTS.md` 与 `docs/design-system.md` 在 `src/` 中根治修复；
   - 绝对不允许退回 `#1f65a7`、`dark:bg-[#111111]`、`dark:bg-neutral-900` 等旧色值。

### 1.5 Codex 必须执行的验收命令清单

1. 先构建：`npm run build`
2. 按组逐一执行上述全部 30 个 `npm run verify:*` 命令，确保全部 `exit code 0`（若中途修改了 `src/`，必须重新 `npm run build` 后复测）。
3. Rust / SQLite 后端基线验证：
   - `cd src-tauri && cargo check && cargo test`
4. 全局与守门回归验证（在最终所有修改完成后执行）：
   - `npm test`（含 `tests/design-system-guard.test.mjs`）
   - `npm run verify:modules && npm run verify:source-reachability`
   - **若本次触碰了 `src/` 下任意组件或样式文件**，还须加跑并确认 0 failures：
     - `npm run verify:route-content`
     - `npm run verify:routes`
     - `npm run verify:accessibility`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

- **状态 / 日期**：本工单 P0 工程基线验证完成，2026-12-13。以下仅记录本工单增量，保留仓库原有未提交改动；未执行 `git commit` / `git push`。
- **修改 / 新增文件清单**：
  - Section 1.2 列出的全部 30 个 `scripts/verify-*.mjs`（逐项清单见下表）。
  - 防御性补齐：`scripts/verify-accounting-layouts.mjs`、`scripts/verify-source-documents.mjs`、`scripts/verify-voucher-lists.mjs`。
  - UI 修复：`src/pages/operations/VoucherWorkspace.tsx`、`src/components/layout/DesktopShell.tsx`。
  - 回归守卫：`tests/design-system-guard.test.mjs`。
  - Rust 基线测试修复：`src-tauri/src/commands/auth.rs`。
  - 本工单 Section 2；原始日志与审计报告归集到 `output/verification/2026-12-13-p0-verification-and-backend-baseline/`（生成物，不纳入源码提交）。
- **核心实现说明**：
  - 30 个专项均补齐完整的 `get_local_backup_status` 响应及 `create_export_job` 的 `operator`、`artifact_state`、`artifact_sha256`、实际 base64 字节长度、非空 `created_at` 和 `expires_at`。保留原有导出 ID、机构结账记录钩子、真实 Rust 导出网关、故障注入及未知 IPC 拒绝逻辑。另直接核对 30 份备份状态与 60 份文件/打印导出回执契约。
  - 企业资料专项改走现有“机构总览 → 账套档案 → 行操作菜单 → 编辑企业档案”，并对齐“新增账套”按钮；往来账簿明确断言实际的“已归档 4 行会计报表原件，并发起下载。”提示，保留 XLSX 内容与同名单位隔离校验。
  - 固定资产、存货主数据/期初/盘点、成本结转、期末设置的浏览器预览夹具补齐真实科目契约所需字段；不放松生产数据校验、存储失败、回滚及账套隔离断言。
  - 四个原硬编码开发地址的外币/机构结账脚本增加可选 URL 环境变量，默认端口不变；本轮复跑复用本地隔离验收服务，生产预览仍使用构建产物。未使用跳过审计、禁用断言或放宽超时/溢出阈值的开关。
  - 修复实际 UI 缺陷：移除凭证页签 `transition-colors`，避免即时切换深色时的低对比度残影；账户菜单增加含当前用户名的无障碍名称、标题和展开状态，同时满足窄屏图标按钮命名及桌面可见标签匹配。增加设计守卫回归断言；未回退任何旧色值，未改变导航数量、认证引导或 `DesktopShell <main>` 契约。
  - Rust 权限覆盖测试的旧命令数量 352 与实际注册的 354 不符，改为精确断言 354，并增加备份状态读取/恢复取消两项命令注册、`settings` 资源、`view/edit` 动作和仅管理员权限断言；逐个注册命令的策略检查保留，无会计业务或数据库逻辑变更。

### 最终实跑结果

以下为最终代码修复后的实跑结果；全部专项均未启用跳过审计的环境开关。30 项专项共报告 **2528 个场景**。

| 分组 | 验收命令 | 最后结果 | 脚本报告场景数 |
| :--- | :--- | :--- | ---: |
| 基础档案、模板与规则 | `npm run verify:account-settings` | PASS / exit 0 | 60 |
| 基础档案、模板与规则 | `npm run verify:archive-profiles` | PASS / exit 0 | 120 |
| 基础档案、模板与规则 | `npm run verify:auxiliary-settings` | PASS / exit 0 | 84 |
| 基础档案、模板与规则 | `npm run verify:bank-accounts` | PASS / exit 0 | 42 |
| 基础档案、模板与规则 | `npm run verify:company-profile` | PASS / exit 0 | 78 |
| 基础档案、模板与规则 | `npm run verify:contract-tags` | PASS / exit 0 | 102 |
| 基础档案、模板与规则 | `npm run verify:matching-rules` | PASS / exit 0 | 96 |
| 基础档案、模板与规则 | `npm run verify:template-settings` | PASS / exit 0 | 42 |
| 基础档案、模板与规则 | `npm run verify:report-formulas` | PASS / exit 0 | 72 |
| 往来账簿与经营报表 | `npm run verify:counterparty-books` | PASS / exit 0 | 42 |
| 往来账簿与经营报表 | `npm run verify:management-reports` | PASS / exit 0 | 48 |
| 业务单据、人事薪酬与核销 | `npm run verify:business-documents` | PASS / exit 0 | 90 |
| 业务单据、人事薪酬与核销 | `npm run verify:business-orders` | PASS / exit 0 | 96 |
| 业务单据、人事薪酬与核销 | `npm run verify:personnel` | PASS / exit 0 | 108 |
| 业务单据、人事薪酬与核销 | `npm run verify:settlements` | PASS / exit 0 | 96 |
| 固定资产、存货与成本结转 | `npm run verify:fixed-assets` | PASS / exit 0 | 84 |
| 固定资产、存货与成本结转 | `npm run verify:inventory-master` | PASS / exit 0 | 90 |
| 固定资产、存货与成本结转 | `npm run verify:inventory-opening` | PASS / exit 0 | 60 |
| 固定资产、存货与成本结转 | `npm run verify:inventory-movements` | PASS / exit 0 | 84 |
| 固定资产、存货与成本结转 | `npm run verify:inventory-stocktakes` | PASS / exit 0 | 102 |
| 固定资产、存货与成本结转 | `npm run verify:cost-carryovers` | PASS / exit 0 | 84 |
| 外币、期末与机构结账 | `npm run verify:currency-settings` | PASS / exit 0 | 48 |
| 外币、期末与机构结账 | `npm run verify:currency-openings` | PASS / exit 0 | 54 |
| 外币、期末与机构结账 | `npm run verify:currency-valuation` | PASS / exit 0 | 70 |
| 外币、期末与机构结账 | `npm run verify:currency-attributions` | PASS / exit 0 | 82 |
| 外币、期末与机构结账 | `npm run verify:currency-revaluation` | PASS / exit 0 | 86 |
| 外币、期末与机构结账 | `npm run verify:currency-revaluation-managed` | PASS / exit 0 | 110 |
| 外币、期末与机构结账 | `npm run verify:period-end` | PASS / exit 0 | 168 |
| 外币、期末与机构结账 | `npm run verify:period-settings` | PASS / exit 0 | 120 |
| 外币、期末与机构结账 | `npm run verify:agency-closing` | PASS / exit 0 | 110 |

- `npm run build`：PASS / exit 0；TypeScript 和 Vite 构建通过。
- `npm test`：PASS / exit 0；**671 passed / 671 total，0 failed，0 skipped**。
- `cd src-tauri && cargo check && cargo test`：PASS / exit 0；`cargo check` 通过，Rust 单测 **475 passed，0 failed，2 ignored / 477 total**；main/doc tests 均 0 failed。
- `npm run verify:modules`：PASS / exit 0；137 条应用路由、107 个专用业务模块、0 通用占位业务模块、25 个账套核心侧栏入口。
- `npm run verify:source-reachability`：PASS / exit 0；256 / 256 源文件可达，0 不可达文件。
- `npm run verify:route-content`：PASS / exit 0；137 routes、120 canonical routes、17 redirects、0 failures。
- `npm run verify:routes`：PASS / exit 0；137 routes × 2 viewports × 2 themes = **548 pages，0 failures**，无页面横向溢出、空白页、运行时错误或深色大面积亮底。
- `npm run verify:accessibility`：PASS / exit 0；137 routes × 2 themes = **274 pages，0 failures，0 context retries**；原 WCAG 2 A/AA、2.1 A/AA 规则保留。
- 防御性补齐的三项亦实跑通过：`verify:voucher-lists`（205 张凭证，1440/1024/390，浅深色）、`verify:accounting-layouts`（小企业、企业、民非、合作社四种制度全部通过）、`verify:source-documents`（60 场景，3 份实际 XLSX 下载）。
- `git diff --check`：PASS / exit 0。

**原始证据**：[汇总与逐项退出码](../../output/verification/2026-12-13-p0-verification-and-backend-baseline/results.json)，同目录 `verify-*.log`、`build.log`、`npm-test.log`、`cargo-check.log`、`cargo-test.log`、模块/可达性日志及三份 `route-*-audit.json` 保留完整最终输出。工作区的 `tmp/route-*-audit.json` 也保留本轮全站报告。

- **待 Antigravity 重点关注的风险 / 残留问题**：
  - 未发现本工单范围内未解决的 P0 失败项；Section 3 的 1440×900 浅深色人工视觉/UX 验收仍由 Antigravity 完成。
  - Rust 两项 `release_performance` 大数据性能测试是既有显式 ignored 测试，本轮按工单执行普通 `cargo test`，不将其计为已通过；可由后续性能专项单独执行。
  - Vite 仍有部分产物超过 500 kB 的既有非阻断告警；未为消除告警而调高阈值或进行工单外的拆包重构。
  - 不包含安装包重打、签名、公证、GitHub Actions 或对外税局/银行端到端验收；不以本工单工程基线代替这些交付验收。

---

## Section 3：设计总揽与视觉验收（由 Antigravity 填写）

- **回归与基线结论**：`验收通过（2026-12-13）`
- **核验要点**：
  - 独立复跑验证：`npm test`（**671 passed / 671 total，0 failed**）、`npm run verify:modules`（137 路由 / 107 业务模块 / 25 核心侧栏）、`npm run verify:source-reachability`（256/256 可达）。
  - 代码与红线审查：已核查 `DesktopShell.tsx` 账户菜单无障碍命名、`VoucherWorkspace.tsx` 移除页签 `transition-colors`、`tests/design-system-guard.test.mjs` 新增 2 项自动化守卫以及 `src-tauri/src/commands/auth.rs` 对齐 354 命令数与备份命令权限断言，均严格遵守 `AGENTS.md` 与 `docs/design-system.md`，未放宽任何业务或无障碍断言。
  - 原始产物核查：已核对 `output/verification/2026-12-13-p0-verification-and-backend-baseline/results.json`，30 项专项 + 6 项全站/防御脚本均 `code: 0`，Rust 单测 `475 passed / 0 failed / 2 ignored`，生成日志所在 `output/` 目录已在 `.gitignore` 中正确忽略。
- **待跟进项（转后续工单）**：
  - 1. **P1-A（双层子导航去重）**：消除账簿/报表/人事/单据/核销页面的顶部 `ModuleSubNav` 与页内旧 `<nav>` 重复占位。
  - 2. **P1-B（残余次级色清零与守卫加严）**：清理最后 10 个文件残留的 `bg-blue-600` / `bg-sky-600` / `#19568e` / `dark:bg-neutral-950` / `dark:border-neutral-600` 并纳入 `tests/design-system-guard.test.mjs`。
  - 3. **P2（宽表交互升级与桌面真机闭环）**：将 `DetailDrawer` / `RowActionMenu` 推广至高频宽表，开展 Tauri 桌面端真实 SQLite 全链路联调及 `release_performance` 性能测试。
