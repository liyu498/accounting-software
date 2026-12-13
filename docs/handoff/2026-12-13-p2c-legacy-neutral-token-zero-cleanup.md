# 设计与开发协作工单（P2-C）

> **使用方式**：
> 1. **Antigravity（总设计）** 已填写 **Section 1**。
> 2. 请 **Codex（工程实现）** 严格按 Section 1 清零 8 个非核心台账文件中的 17 处残留旧中性令牌并升级守卫，完成轻量化验收后回填 **Section 2**（不自行 `git commit` / `git push`）。
> 3. 用户通知 **Antigravity** 审查代码与验收结果后回填 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-13-p2c-legacy-neutral-token-zero-cleanup`
- **关联模块**：账簿报表 / 财务报表 / 往来报表 / 经营分析 / 期初余额台账组件与设计系统守卫
- **核心目标（一句话）**：清零 P2-B 冻结清单中 8 个非核心台账文件的 17 处 `dark:hover:bg-neutral-900/60` 与 `dark:divide-neutral-700`，并将两个旧中性令牌从豁免债务表移除、升级为全局零豁免禁用守卫。
- **明确不做（Out of Scope）**：
  - 不修改任何业务逻辑、布局结构、路由、导航、DOM 语义、`DetailDrawer` / `RowActionMenu` 或 `src-tauri/` 后端代码。
  - 不顺带改动无关样式（如其他无关颜色或排版）、不引入新组件或重构表格组件结构。
  - 不放宽任何测试或无障碍断言；不私自 `git commit` 或 `git push`。

### 1.2 路由、导航与信息架构归属
- **新增 / 修改路由**：无新增、删除或修改任何路由。
- **导航归属**：
  - 所属模块组（`src/lib/navigationConfig.ts` -> `MODULE_SUB_NAV_GROUPS`）：保持不变
  - 是否加入 `ALL_SEARCHABLE_NAV_ITEMS`（`⌘K` 搜索）：`保持不变`
  - **侧栏约束**：严禁新增顶级侧栏平铺入口或调整导航分组。

### 1.3 页面布局与精确清理方案

#### 1. 统一令牌替换规则（仅处理指定两个旧中性令牌）
- `dark:hover:bg-neutral-900/60` → `dark:hover:bg-[#1d2633]`
- `dark:divide-neutral-700` → `dark:divide-[#26303d]`

#### 2. 精确清理文件与数量清单（8 个文件，共 17 处）

| 序号 | 文件路径 | `dark:hover:bg-neutral-900/60` | `dark:divide-neutral-700` | 已知参考行号 |
| ---: | :--- | ---: | ---: | :--- |
| 1 | `src/pages/operations/InitializationWorkspace.tsx` | 0 | 1 | L631 |
| 2 | `src/pages/operations/OperatingAnalysisWorkspace.tsx` | 0 | 2 | L100 / L113 等两处移动端分组容器 |
| 3 | `src/components/operations/AccountingStatementTable.tsx` | 1 | 0 | L43 |
| 4 | `src/components/operations/AuxiliaryBalanceTable.tsx` | 1 | 1 | L15 / L21 |
| 5 | `src/components/operations/CounterpartyBalanceTable.tsx` | 1 | 1 | L14 / L20 |
| 6 | `src/components/operations/GeneralLedgerTable.tsx` | 0 | 1 | L22 |
| 7 | `src/components/operations/LedgerAnalysisTables.tsx` | 3 | 3 | L32 / L42 / L58 / L61 / L71 / L80 |
| 8 | `src/components/operations/LedgerEntryTable.tsx` | 1 | 1 | L19 / L24 |

> **合计**：`hover` 7 处 + `divide` 10 处 = **17 处**。

#### 3. 守卫升级（`tests/design-system-guard.test.mjs`）
- 移除 `existingDebt` 冻结债务豁免表。
- 将 `dark:hover:bg-neutral-900/60` 与 `dark:divide-neutral-700` 直接合入全局 `forbiddenTokens` 零豁免禁用列表（或保留独立断言严格校验全仓 `src/pages` 与 `src/components` 出现次数均为 0）。

- **表头差异化与首屏可读文本确认**：不改动任何表头、文案或结构，既有契约保持原样。

### 1.4 业务边界与数据契约
- **Tauri / SQLite 涉及变更**：无（不触碰 `src-tauri/`）。
- **浏览器预览兜底**：保持既有行为不变。
- **真实业务边界**：纯深色语义类名替换与静态测试守卫升级，不触及数据读写或导出逻辑。

### 1.5 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- 禁止使用 `neutral-*` 深色背景/分割线残留，禁止误改无关颜色或类名拼接，不修改任何无关文件。

### 1.6 Codex 必须执行的轻量化验收命令
- [ ] `npm run build`
- [ ] `npm test`
- [ ] `npm run verify:bundle-size`
- [ ] `npm run verify:modules && npm run verify:source-reachability`
- [ ] `npm run verify:accounting-layouts`
- [ ] `npm run verify:counterparty-books`
- [ ] `npm run verify:management-reports`
- [ ] `npm run verify:accessibility`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

### 2.1 修改清单与替换核对

实施基线为 `5b27536`。以下 8 个台账文件仅替换指定两个类名，共 7 处 hover、10 处 divide；逐文件与基线执行精确字符串替换后的全文比较一致，业务逻辑、DOM 结构、文案及其他样式均未改动。

| 修改文件 | hover 替换数 | divide 替换数 |
| :--- | ---: | ---: |
| `src/pages/operations/InitializationWorkspace.tsx` | 0 | 1 |
| `src/pages/operations/OperatingAnalysisWorkspace.tsx` | 0 | 2 |
| `src/components/operations/AccountingStatementTable.tsx` | 1 | 0 |
| `src/components/operations/AuxiliaryBalanceTable.tsx` | 1 | 1 |
| `src/components/operations/CounterpartyBalanceTable.tsx` | 1 | 1 |
| `src/components/operations/GeneralLedgerTable.tsx` | 0 | 1 |
| `src/components/operations/LedgerAnalysisTables.tsx` | 3 | 3 |
| `src/components/operations/LedgerEntryTable.tsx` | 1 | 1 |
| **合计** | **7** | **10** |

另修改 `tests/design-system-guard.test.mjs`：删除 `existingDebt` 表及其存量比对测试，将两个旧令牌直接合入既有全局 `forbiddenTokens` 列表，对 `src/pages`、`src/components` 的所有 TSX 文件实行零豁免检查，不放宽原有断言。本工单仅回填 Section 2，Section 1 / Section 3 保持不变。共 9 个代码/测试文件，加本回执共 10 个文件；未新增业务、组件或验证脚本。

精确替换规则：
- `dark:hover:bg-neutral-900/60` → `dark:hover:bg-[#1d2633]`
- `dark:divide-neutral-700` → `dark:divide-[#26303d]`

再次扫描全仓 `src/pages`、`src/components`，以上两个精确旧令牌残留均为 0；零残留结论仅针对本工单指定的两个令牌，其他既有颜色类名未顺带修改。未改动路由、导航、共享抽屉/行菜单、全局样式、`src-tauri/` 或其他无关文件，未执行 `git commit` / `git push`。

### 2.2 最后一次改码后的实跑结果

以下全部在最终代码修改后实跑，工单 Section 1.6 的 8 组验收项均通过；按 AGENTS.md 另补跑全站路由内容和布局审计。原始日志及报告位于 `output/verification/2026-12-13-p2c-legacy-neutral-token-zero-cleanup/`，`results.jsonl` 记录全部 11 次命令的退出码和耗时；每项日志名为命令中冒号替换成连字符后加 `.log`。

| 实跑命令 | 退出码 | 原始关键结果 |
| :--- | ---: | :--- |
| `npm run build` | 0 | TypeScript 与 Vite 构建通过；仅保留既有第三方 pdfjs 体积告警 |
| `npm test` | 0 | tests 676 / pass 676 / fail 0 / skipped 0 / todo 0 |
| `npm run verify:bundle-size` | 0 | applicationChunks 120；最大应用块 313,034 bytes；pdfVendor 556,947 bytes；canvas 4,376 bytes；eagerPdfEngine false；offlineResources true |
| `npm run verify:modules` | 0 | appRoutes 137；dedicatedBusinessRoutes 107；genericBusinessRoutes 0；shellNavPaths 25；lazyWorkspaceFiles 109 |
| `npm run verify:source-reachability` | 0 | sourceFiles 270 / reachableFiles 270 / unreachable 0 |
| `npm run verify:accounting-layouts` | 0 | small_enterprise / enterprise / non_profit / cooperative 四种会计制度均 passed |
| `npm run verify:counterparty-books` | 0 | passed；scenes 42；downloadedXlsx 2；runtimeErrors []；保留 journal-backed book 与 current-period settlement documents 两类数据源检查 |
| `npm run verify:management-reports` | 0 | passed；scenes 48；downloadedXlsx 3；errors [] |
| `npm run verify:accessibility` | 0 | routes 137；pages 274；light / dark；WCAG 2 A/AA + 2.1 A/AA；failures 0；contextRetries 0 |
| `npm run verify:route-content`（补充） | 0 | routes 137；canonicalRoutes 120；redirects 17；failures 0 |
| `npm run verify:routes`（补充） | 0 | routes 137；pages 548；desktop / mobile、light / dark；failures 0 |

单测由 677 项变为 676 项，是因为旧的债务豁免比对测试已删除、其两个令牌改由更严格的全局零豁免测试覆盖；没有删除或放宽业务、对比度、溢出或预算断言，也未修改专项脚本。未调整 chunk 预算或构建配置，所有应用块仍低于 500 kB；556,947 bytes 的第三方 pdfjs 单体告警与此前一致，不属于本轮新增回归。

`token-cleanup.json` 保存 8 文件 / 17 处精确替换、全仓零残留及零豁免核对结果；`baseline.json` 保存代码指纹与回执边界，验证完成后再次核对 9 个代码/测试文件指纹一致。`summary.json` 汇总最终结果。`git diff --check` 通过。

### 2.3 待 Antigravity 关注事项

无新增业务或交互风险。本轮只调整暗色行悬停底色及移动端分割线，不改变浅色、数据读写、权限、导出、布局或导航。后端未改动，本轮未执行 cargo；Section 3 留待 Antigravity 验收。

---

## Section 3：设计总揽与视觉验收（由 Antigravity 填写）

- **验收结论**：`验收通过`（2026-12-13）
- **核验要点 / 退回修改项**：
  - **diff 与零残留核验**：仅修改工单指定的 8 个台账文件与 `tests/design-system-guard.test.mjs`，精确完成 7 处 `dark:hover:bg-neutral-900/60` → `dark:hover:bg-[#1d2633]` 与 10 处 `dark:divide-neutral-700` → `dark:divide-[#26303d]` 替换；独立全仓检索 `src/pages` 与 `src/components` 确认 0 残留；`existingDebt` 豁免表已彻底移除，两项令牌升级合入全局 `forbiddenTokens` 零豁免守卫（共 20 项）。
  - **独立复跑与证据核验**：
    - Antigravity 独立复跑 5 项门禁全部通过：`npm run build`（exit 0）、`npm test`（676/676）、`npm run verify:bundle-size`（120 个应用块 `< 500 kB`，最大 `313,034 bytes`，`eagerPdfEngine: false`，`offlineResources: true`）、`npm run verify:modules`（137 路由 / 107 专属工作区 / 25 核心导航）、`npm run verify:source-reachability`（270/270）。
    - 核对 `output/verification/2026-12-13-p2c-legacy-neutral-token-zero-cleanup/results.jsonl` 全部 11 条命令退出码均为 0（含 `verify:accounting-layouts`、`verify:counterparty-books`、`verify:management-reports`、`verify:accessibility` 274 页及补充的 `verify:route-content`、`verify:routes` 548 页）。
    - 未改动业务逻辑、布局、路由或 `src-tauri/`，未私自 `git commit` / `git push`。
  - **退回修改项**：无。
