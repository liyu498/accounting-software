# 工单：`2026-12-13-p2a-performance-and-bundle-optimization`

> 先阅读 [AGENTS.md](../../AGENTS.md)、[docs/design-system.md](../design-system.md) 与 [docs/release-performance.md](../release-performance.md)。执行本工单后请将改动与实测结果如实回填 **Section 2**。基线提交：`e894fe7`。

---

## Section 1：设计规格与工程边界（由 Antigravity 出单）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-13-p2a-performance-and-bundle-optimization`
- **关联模块**：发布级 Rust/SQLite 门禁（`src-tauri/src/release_*.rs`）+ 前端生产构建与拆包（`vite.config.ts`、`src/lib/api.ts`、`src/components/operations/AttachmentPdfCanvas.tsx`）
- **核心目标**：
  - **Part A（后端发布级容量、隔离、恢复与性能门禁实跑）**：在真实临时 SQLite 环境下依次跑通 4 项发布级 Rust 门禁及前端生产产物路由加载检查，核对各项实测耗时是否满足 `docs/release-performance.md` 发布预算；若发现真实性能退化或门禁失败，根治修复。
  - **Part B（前端构建大包按需拆包与首屏减负）**：针对当前 `npm run build` 产生的 >500 kB 大体积 JS chunk（`app-api` 约 593 kB、`AttachmentPdfCanvas` 约 560 kB），在不破坏现有契约测试与离线资源插件的前提下，完成领域分片与第三方 PDF 引擎按需拆离。
- **明确不做（Out of Scope）**：
  - 严禁调高 `vite.config.ts` 的 `build.chunkSizeWarningLimit` 来掩盖大包告警。
  - 严禁放宽 `src-tauri/src/release_performance.rs` 的时间预算或缩小测试凭证规模（10,000 张凭证 / 36 账期 / 4 客户并发）。
  - 不做 UI 样式改版、不改动任何路由数量或业务规则。
  - 暂不执行 `git commit` / `git push`（验收后再由用户确认）。

### 1.2 Part A：发布级门禁清单与记录要求

在真实本地环境按顺序执行以下 5 项发布门禁（**`verify:release-performance` 必须保持单线程顺序运行**）：

1. `npm run verify:release-acceptance`
2. `npm run verify:release-isolation`
3. `npm run verify:release-recovery`
4. `npm run verify:release-performance`（运行 `src-tauri/src/release_performance.rs` 中两项 `#[ignore]` 测试）
5. `npm run verify:production-routes`（验证 `dist/` 生产产物在全路由下的真实加载，确认无 chunk 加载失败、白屏或运行时异常）

**Section 2 必须如实对照 `docs/release-performance.md` 回填以下 5 项实测耗时**：
| 性能预算项 | 发布上限 | 实测耗时 | 是否达标 |
| :--- | ---: | :--- | :--- |
| 10,000 张凭证导入（20,000 条分录，覆盖 36 账期） | <= 60s | `<填写>` | `<是/否>` |
| 深页分页查询 | <= 5s | `<填写>` | `<是/否>` |
| 三张核心报表合计（试算平衡/资产负债/利润表） | <= 10s | `<填写>` | `<是/否>` |
| 10,000 张凭证 Excel 导出 | <= 30s | `<填写>` | `<是/否>` |
| 4 个客户账套并发分页查询 | <= 10s | `<填写>` | `<是/否>` |

### 1.3 Part B：前端按需拆包设计与约束

1. **契约守门先看齐（不可破坏 `tests/project-contracts.test.mjs:257-264`）**
   - `vite.config.ts` 必须继续包含 `manualChunks` 逻辑以及 `react-vendor`、`icons-vendor`、`app-api` 这三个具名分块标识符，不得删除或改名导致契约单测失败。
   - 必须保留 `vite.config.ts` 的 `localPdfResources()` 插件及 `pdfjs-dist` 本地资源映射路径（`pdfjs/cmaps`、`standard_fonts`、`wasm`、`iccs`），确保桌面端离线预览 PDF 不依赖外部 CDN。

2. **`app-api` 拆包方案（当前 ~593 kB -> 目标 < 500 kB）**
   - 按业务领域将 `src/lib/api.ts` 内部实现与类型定义适度拆分为领域子模块（例如 `src/lib/api/` 目录下的共享调用层、账套/凭证/账簿、发票/资金/往来、税务/AI/机构、系统/备份/导出等），并由原 `src/lib/api.ts` 做统一导出兼容（或配合 `vite.config.ts` `manualChunks` 按域分片），确保全仓已有 `from '.../lib/api'` 的业务页面无需大面积改路径。
   - 若将 `src/lib/api.ts` 拆为只做导出汇总或仅保留基础请求封装并保留 `app-api` 块，须同时确认：
     - 每个拆出的业务/API chunk 体积均显著低于 500 kB；
     - `npm run verify:source-reachability` 仍保持 `unreachable: 0`（无孤立死文件）。

3. **`AttachmentPdfCanvas` 与 `pdfjs-dist` 拆离方案（当前 ~560 kB）**
   - 将 `pdfjs-dist` 动态解析或通过 `manualChunks` 拆分为独立的按需加载 vendor chunk（例如 `pdfjs-vendor`），与 `AttachmentPdfCanvas.tsx` 业务组件解耦，确保非附件预览路由与首屏完全不加载 `pdfjs-dist`。
   - **诚实边界**：如果上游第三方库 `pdfjs-dist` 单体自身（包含不可分割的 PDF 核心解析器）在分离后仍超过 500 kB，**严禁**魔改第三方包源码或调高 `chunkSizeWarningLimit` 来“美化输出”；只需确保**所有应用自有业务/API chunk 及 `AttachmentPdfCanvas` 自身壳代码全部严格 < 500 kB**，并在 Section 2 中如实列出拆包前后全量主要 chunk 体积对比表（含第三方 `pdfjs` 实际体积说明）。

### 1.4 失败排查与修改红线

- 若 `verify:release-performance` 出现某一步骤接近或超出预算阈值，优先排查 `src-tauri/` SQLite 索引、批处理事务、N+1 查询或冗余序列化并根治；任何 Rust/SQLite 变更必须补跑 `cargo test` 全量单测。
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)：严禁影响界面颜色/暗色切换/导航预算；保持 `npm test` 全部守卫测试全绿。

### 1.5 Codex 必须执行的验收命令清单

1. `npm run build`（在 Section 2 附拆包前后 JS chunk 体积对比）
2. `npm test`（含 `tests/design-system-guard.test.mjs` 与 `tests/project-contracts.test.mjs`）
3. `npm run verify:modules && npm run verify:source-reachability`
4. `npm run verify:production-routes`
5. `npm run verify:attachment-native-ui && npm run verify:pdf-sanitization`（确保 PDF 渲染预览与安全净化在拆包后 100% 正常）
6. `npm run verify:release-acceptance && npm run verify:release-isolation && npm run verify:release-recovery && npm run verify:release-performance`
7. `cd src-tauri && cargo check && cargo test`（确认 Rust 普通单测同样全部通过）
8. 若改动触及路由分块或加载逻辑，加跑 `npm run verify:route-content && npm run verify:routes`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

### 2.1 实现边界与文件清单

- 基线与当前 HEAD 均为 `e894fe7`。未执行 `git commit` / `git push`；未修改 Rust、SQLite、性能预算、测试规模、路由表、导航、配色或会计规则。
- `src/lib/api.ts`：改为显式公共导出兼容层，保留全部 **109 个公共导出**。
- 新增 `src/lib/api/` 下 13 个领域模块：`shared.ts`、`auth.ts`、`companies.ts`、`accounting.ts`、`invoices.ts`、`agency.ts`、`automation.ts`、`files.ts`、`personnel.ts`、`banking.ts`、`documents.ts`、`assets.ts`、`inventory.ts`。实现按原声明机械迁移，模块内部直接导入依赖，不反向导入公共汇总层；3 个跨领域映射函数仅供内部模块使用，不扩张原公共导出。
- 新增 `src/lib/pdfEngine.ts`，修改 `src/components/operations/AttachmentPdfCanvas.tsx`：引擎与 worker 配置仅在预览 effect 中动态加载，处理加载期间卸载/切换原件的取消逻辑，保留全部 canvas-only 安全选项、本地资源路径与原 JSX。
- `vite.config.ts`：保留 `react-vendor`、`icons-vendor`、`app-api`；增加领域 API、桥接层、桥接静态依赖、地区数据和纯第三方 PDF 引擎分块。只把桥接层的实际静态依赖归入共享块，避免将原本懒加载的工作流提前拉入首屏。`localPdfResources()` 函数源码与基线逐字一致；未设置或提高 `chunkSizeWarningLimit`。
- `vite.config.ts` 另生成 `dist/bundle-report.json`，记录最终 chunk 的真实字节数、gzip、静态/动态依赖及模块来源。新增 `scripts/verify-bundle-size.mjs` 与 `package.json` 的 `verify:bundle-size`，对照磁盘产物校验所有应用自有块严格 `< 500,000 bytes`、PDF 引擎隔离、首屏静态依赖及离线资源。
- `scripts/verify-production-routes.mjs`、`scripts/verify-attachment-native-ui.mjs`：仅增加 PDF 引擎/worker 请求时机断言，保留原规模、业务、像素、权限、对比度和溢出断言。
- 新增 `tests/helpers/read-api-source.mjs`，沿公共汇总层的实际导出读取领域实现；19 个既有测试文件只调整 API 源码读取入口，**所有既有 assert 调用表达式与基线一致**，包括 `tests/project-contracts.test.mjs` 的 Vite 拆包契约。新增 `tests/api-bundle-boundaries.test.mjs`，保护公共导出完整性与 PDF 延迟加载/取消边界。
- 本工单仅回填 Section 2，Section 1 和 Section 3 不变。完整改动文件列表见验证目录内 `changed-files.json`。

**等价性检查**：与基线比较全部 **208 个 API 声明主体**，除相对模块路径搬迁及内部映射函数导出修饰外逐字一致；原 PDF JSX、离线资源插件、Rust、App 路由、主题与壳层无修改。检查结果见 `api-equivalence.json`、`assertion-equivalence.json`、`invariant-checks.json`。

### 2.2 Part A 发布门禁与性能实测

改码前先构建基线，并依次实跑 acceptance → isolation → recovery → performance → production-routes，全部通过；改码后再次实跑全部门禁。两次性能测试均独立、单线程运行，保留原 `--ignored --nocapture --test-threads=1`、10,000 张凭证 / 20,000 条分录 / 36 账期 / 4 客户各 1,500 张凭证的规模。不存在超预算项，因此未对 Rust/SQLite 做额外优化或放宽任何门禁。

| 性能预算项 | 发布上限 | 基线实测 | 最终实测 | 最终达标 |
| :--- | ---: | ---: | ---: | :---: |
| 10,000 张凭证导入（20,000 条分录 / 36 账期） | 60s | 1.59s | 1.61s | 是 |
| 深页分页查询 | 5s | 29.72ms | 29.48ms | 是 |
| 试算平衡 / 资产负债 / 利润表合计 | 10s | 43.11ms | 42.10ms | 是 |
| 10,000 张凭证 Excel 导出 | 30s | 1.30s | 1.31s | 是 |
| 4 客户账套并发分页查询 | 10s | 49.22ms | 49.11ms | 是 |

以上是测试原始日志打印的耗时，不将毫秒级波动解释为后端性能提升。基线与最终日志分别为 `baseline-verify-release-performance.log` 和 `verify-release-performance.log`。

### 2.3 Part B 产物对比

以下均为最终磁盘产物的 **bytes / gzip bytes**，不是四舍五入后的 kB。基线还在独立临时源码目录用相同依赖重建，全部基线 JS/mjs 文件名及字节数与首次构建一致。完整前后资产列表、模块归属与静态依赖图见 `bundle-comparison.json`，所有主要块如下：

| chunk / 资产 | 拆包前 bytes / gzip | 拆包后 bytes / gzip |
| :--- | ---: | ---: |
| `app-api` 兼容汇总层 | 593,865 / 135,183 | 37 / 57 |
| `app-bridge` | 原混合块的一部分 | 78,478 / 21,639 |
| `app-workflows`（桥接静态依赖） | 原混合块的一部分 | 194,153 / 61,137 |
| `region-data` | 原混合块的一部分 | 256,220 / 41,394 |
| `AttachmentPdfCanvas` | 560,877 / 170,975（含引擎） | 4,376 / 2,040 |
| `pdfEngine` 加载适配层 | 原 PDF 块的一部分 | 168 / 138 |
| `pdfjs-vendor`（纯第三方） | 原 PDF 块的一部分 | 556,947 / 169,340 |
| `pdf.worker.min`（第三方 worker 资产） | 1,327,591 / 395,650 | 1,327,591 / 395,650 |
| 主入口 `index` | 307,742 / 78,828 | 310,963 / 79,218 |
| `react-vendor` | 234,128 / 74,800 | 234,128 / 74,800 |
| `icons-vendor` | 55,405 / 10,840 | 55,405 / 10,840 |
| `jspdf.es.min` | 384,404 / 124,295 | 384,688 / 124,413 |
| `html2canvas.esm` | 202,379 / 47,707 | 202,379 / 47,707 |
| `index.es`（第三方导出依赖） | 159,705 / 53,419 | 159,778 / 53,458 |
| `index-DU3LSd81`（第三方依赖） | 60,648 / 14,639 | 60,648 / 14,639 |
| `AgencyModulePage` | 149,693 / 37,320 | 149,974 / 37,433 |
| `CurrencyWorkspace` | 118,249 / 29,524 | 118,521 / 29,645 |
| `InitializationWorkspace` | 96,263 / 22,657 | 96,536 / 22,769 |
| `VoucherEntryWorkspace` | 71,472 / 18,873 | 71,964 / 19,056 |
| `VoucherWorkspace` | 55,242 / 15,361 | 55,512 / 15,477 |

领域 API 分块（下列实现原均混在旧 `app-api` 中，不将该旧块体积重复相加）：

| 领域块 | 最终 bytes / gzip bytes |
| :--- | ---: |
| `app-api-auth` | 37 / 57 |
| `app-api-companies` | 1,091 / 399 |
| `app-api-accounting` | 884 / 373 |
| `app-api-invoices` | 5,813 / 1,554 |
| `app-api-automation` | 15,194 / 3,035 |
| `app-api-agency` | 7,737 / 1,627 |
| `app-api-files` | 1,931 / 811 |
| `app-api-personnel` | 4,925 / 926 |
| `app-api-banking` | 6,548 / 1,175 |
| `app-api-documents` | 3,222 / 753 |
| `app-api-assets` | 3,574 / 825 |
| `app-api-inventory` | 15,654 / 2,671 |

`shared.ts` 仅提供类型，不产生运行时块；未使用的实现由 Rollup 正常 tree-shake。共有 **120 个包含应用源码的 chunk，最大为主入口 310,963 bytes，全部严格小于 500,000 bytes**。领域 API 最大 15,654 bytes。

首屏**静态 JS 依赖图**总量从 **1,191,140 / 299,651 bytes gzip** 降为 **1,161,848 / 296,075 bytes gzip**。这里不含 CSS、字体及运行时路由动态块，不冒充页面网络耗时指标，也不宣称 PDF 上游解析器本身体积缩小。

### 2.4 最后一次改码后的验收结果

全部命令退出码均为 **0**，原始 stdout/stderr、耗时和 JSON 报告位于：

`output/verification/2026-12-13-p2a-performance-and-bundle-optimization/`

| 实跑命令 | 原始结果摘要 |
| :--- | :--- |
| `npm run build` | 通过；Vite 4.81s，完整命令 11.348s；仅保留第三方 PDF 大块告警 |
| `npm test` | **675 passed / 0 failed**，含全部设计系统与工程契约守卫 |
| `npm run verify:modules` | 137 路由 / 107 专属业务工作区 / 0 通用业务路由 / 25 核心导航 |
| `npm run verify:source-reachability` | **270 / 270 reachable，unreachable: 0** |
| `npm run verify:bundle-size` | 120 个应用自有块全部达标，PDF 非首屏静态依赖，4 类离线资源齐全 |
| `npm run verify:production-routes` | **137 路由 × 2 主题 × 2 宽度 × 直达/刷新 = 1,096 场景，0 failures**；0 外部请求，0 提前 PDF 引擎/worker 请求；无源码模块注入，buildHash `d28c41a24757c1b8` |
| `npm run verify:attachment-native-ui` | **36 场景通过**；生产产物 + 真实 Rust / 私有 SQLite；实际 PDF 像素、原件 SHA-256、保存副本、防覆盖、角色/账套隔离、延迟关联回复、无财务写入均通过；打开预览前无引擎请求，打开后实际加载本地引擎与 worker；0 外部请求 / 0 page errors |
| `npm run verify:pdf-sanitization` | `PDF markup sanitization passed` |
| `npm run verify:release-acceptance` | **1 passed / 0 failed** |
| `npm run verify:release-isolation` | **1 passed / 0 failed** |
| `npm run verify:release-recovery` | **5 passed / 0 failed** |
| `npm run verify:release-performance` | **2 passed / 0 failed**；独立单线程，5 项预算全部达标 |
| `cd src-tauri && cargo check` | 通过，`Finished dev profile` |
| `cd src-tauri && cargo test` | **475 passed / 0 failed / 2 ignored**；被忽略的两项性能测试已由上一条单独跑通，main/doc tests 亦通过 |
| `npm run verify:route-content` | **137 路由 / 120 canonical / 17 redirect / 0 failures** |
| `npm run verify:routes` | **548 场景 / 0 failures**，浅深色与桌面/移动端 |
| `npm run verify:accessibility` | **274 场景 / 0 failures / 0 retries**，WCAG 2 A/AA、2.1 A/AA |

另完成 `git diff --check`，无空白错误。`results.jsonl` 记录最后一次改码后全部 17 条命令的退出码、耗时及日志路径；`baseline-results.jsonl` 保留改码前的门禁顺序与结果。没有放宽业务、对比度、溢出断言、预算或缩小测试规模。

### 2.5 残留告警与验收边界

- **明确保留** Vite 对 `pdfjs-vendor` **556,947 bytes** 的 >500 kB 告警：它仅含上游 `pdfjs-dist` 解析器及其 worker URL 模块，没有任何应用源码；另有 **1,327,591 bytes** 的第三方 worker 资产。未修改第三方源码、未调高阈值、未移除离线字体/CMap/WASM/ICC 或安全处理来压缩数字。
- 排查并修复过显式人工分组造成的循环初始化/白屏；最终采用默认依赖归组及桥接静态依赖分组，最终构建无循环 chunk 告警，全量生产路由没有运行时异常。
- 原生附件联调使用真实 Rust/SQLite 临时网关及生产前端，不等于已安装桌面包的协议实测（原始结果 `installedProtocol: false`）。签名、安装包及真实桌面协议验收不在本工单范围。
- 本轮未改视觉布局，Section 3 保留由 Antigravity 验收；可重点复核实际 PDF 打开/关闭、主题切换及原件切换的既有体验。当前无失败的工程验收项。

---

## Section 3：设计总揽与工程验收（由 Antigravity 填写）

- **验收结论**：`验收通过`（2026-12-13）
- **核验要点 / 退回修改项**：
  - **后端性能基线（已核验原文日志）**：`verify:release-performance` 2/2 通过，5 项指标全部大幅优于 `docs/release-performance.md` 预算（导入 `1.61s <= 60s`、深分页 `29.48ms <= 5s`、三大报表 `42.10ms <= 10s`、1 万凭证导出 `1.31s <= 30s`、4 账套并发分页 `49.11ms <= 10s`）；无需改动 Rust/SQLite 业务或数据库层。
  - **前端包体与懒加载（已独立复跑验证）**：
    - `src/lib/api.ts` 已拆为 13 个领域模块并保留全部 109 个公共导出兼容；原 `app-api`（593,865 bytes）拆解为入口兼容层 + 领域子块（单块最大 15,654 bytes）+ `app-bridge` / `app-workflows` / `region-data`。
    - `src/lib/pdfEngine.ts` + `AttachmentPdfCanvas.tsx` 真正实现 PDF 引擎按需动态加载与卸载取消保护，`AttachmentPdfCanvas` 降至 `4,376 bytes`；`pdfjs-vendor`（`556,947 bytes`）隔离为唯一纯第三方懒加载大块，非首屏静态依赖且保留 4 类离线资源与 canvas-only 安全参数。
    - 核查 `vite.config.ts` 未设置 `chunkSizeWarningLimit`，保留 `manualChunks`、`react-vendor`、`icons-vendor`、`app-api` 及 `localPdfResources()` 契约。
  - **独立复跑与全量证据核验**：
    - Antigravity 独立复跑通过：`npm run build`（exit 0）、`npm run verify:bundle-size`（120 个应用块均 `< 500 kB`，最大 `assets/index-Bj8Yww8f.js` `310,963 bytes`，`eagerPdfEngine: false`，`offlineResources: true`）、`npm test`（675/675）、`npm run verify:modules`（137 路由 / 107 专属工作区 / 25 核心导航）、`npm run verify:source-reachability`（270/270）。
    - 核对 `output/verification/2026-12-13-p2a-performance-and-bundle-optimization/results.jsonl` 全部 17 条验证命令退出码均为 0（含 `verify:production-routes` 1,096 场景、`verify:attachment-native-ui` 36 场景、`verify:accessibility` 274 场景、`cargo test` 475 passed / 2 ignored）。
    - 未越权修改 UI 布局、设计系统或 Rust 代码，未私自 `git commit` / `git push`。
  - **退回修改项**：无。
