# 设计与开发协作工单（P3-A）

> **使用方式**：
> 1. **Antigravity（总设计）** 已填写 **Section 1**。
> 2. 请 **Codex（工程实现）** 严格按 Section 1 实施 `automation_jobs.failure_category` 失败三分类、AI 作业三层展示与 `DetailDrawer` 升级、守卫与测试扩展、实跑验收并生成 1440×900 浅/深色截图，完成后回填 **Section 2**（不自行 `git commit` / `git push`）。
> 3. 用户通知 **Antigravity** 审查代码、截图与证据后回填 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-14-p3a-ai-layered-execution-and-failure-category`
- **关联模块**：AI 作业与规则（`任务队列` / `识别结果` / `凭证建议`）+ `automation_jobs` 数据层
- **核心目标（一句话）**：落地 AI 工具调用三层展示（默认业务语言层 / 抽屉展开步骤摘要层 / 抽屉证据与原件层）与结构化 `failure_category` 失败三分类，将 `AiRecordWorkspace` 只读复核查看升级为共享 `DetailDrawer` 并提供清晰失败下一步动作。
- **Phase-3 已拍板架构基线（本单起共同遵守）**：
  1. L2/L3 审批卡**仅约束 AI / 智能体发起的动作**，不为人工日常点击记账/审核/结账叠双重审批弹窗。
  2. 日常本地 Excel / PDF 导出移出 L3（保持现有即点即导 + `export_jobs` 归档），仅未来对外发送/交付归 L3。
  3. L1 拒绝原因仅记入审批记录并生成待人工确认的规则建议，不自动改写生效中的 `matching_rules`。
- **明确不做（Out of Scope）**：
  - 本单（P3-A）**不**新建 `approval_records` 表、**不**改动凭证/结账/报税/导出既有业务流程、**不**修改 `RoleManager.tsx`。
  - 不新增或删除路由，不修改 `AppShell.tsx`、`DesktopShell.tsx`、`ModuleSubNav.tsx` 或 `navigationConfig.ts`。
  - 不将「新建任务 / 登记建议 / 识别服务设置 / 确认外发识别资料 / 确认人工复核 / AI规则与日志」等交互弹窗改为抽屉（保留 `DocumentDialog`）。
  - 不放宽任何 Playwright / Axe / bundle-size / design-system-guard 断言；不私自 `git commit` / `git push`。

### 1.2 路由、导航与信息架构归属
- **新增 / 修改路由**：无新增/删除路由；仅在既有路由页面内增强：
  - `/ai/jobs`（`AiJobQueueWorkspace` -> `AiRecordWorkspace view="queue"`）
  - `/ai/recognition`（`AiRecognitionWorkspace` -> `AiRecordWorkspace view="recognition"`）
  - `/ai/suggestions`（`AiVoucherSuggestionWorkspace` -> `AiRecordWorkspace view="suggestions"`）
- **导航归属**：
  - 所属模块组（`src/lib/navigationConfig.ts` -> `MODULE_SUB_NAV_GROUPS`）：`ai`（保持不变）
  - 是否加入 `ALL_SEARCHABLE_NAV_ITEMS`（`⌘K` 搜索）：`保持不变`
  - **侧栏约束**：严禁新增顶级侧栏平铺入口或调整导航分组。

### 1.3 后端增量、页面布局与组件复用方案

#### 1. SQLite 与 Rust 后端最小增量
- `src-tauri/src/db.rs`：
  - `automation_jobs` 建表语句与旧库幂等迁移（`ensure_column` / `ALTER TABLE automation_jobs ADD COLUMN failure_category TEXT`）新增可空列 `failure_category TEXT`。
  - `AutomationJob`、`CreateAutomationJobInput`、`UpdateAutomationJobStatusInput` 补充 `#[serde(default)] pub failure_category: Option<String>`。
- `src-tauri/src/commands/automation_records.rs` / `src-tauri/src/commands/automation.rs`：
  - 校验 `failure_category` 仅允许 `None` 或以下 3 个规范枚举之一，非法值显式返回错误拒绝：
    - `"recognition_failed"`（识别失败）
    - `"match_ambiguous"`（匹配不确定）
    - `"voucher_number_conflict"`（凭证号冲突）
  - 在 `run_ai_recognition_job` 识别失败落库路径自动写入 `Some("recognition_failed")`；在识别成功进入 `pending_review` 或人工复核进入 `completed` / `confirmed` 时自动清空为 `None`。
  - 人工复核标为 `failed`（需重查）时支持传入可选 `failure_category`（传入则校验写入，未传则保留已有或为 `None`）。
  - 严格保留 `equal(&actual, &expected)` 快照逐字段校验语义；**不新增 Tauri command**，保持 `verify:live-module-data` 354 项命令契约不变。

#### 2. 前端 API 与工作流校验对齐
- `src/lib/api/automation.ts`：
  - `AutomationJob` 接口补充 `failureCategory: string | null`，规范化函数映射 `failure_category ?? null`，创建/更新接口按需透传 `failure_category`。
  - 浏览器预览存储与降级分支同步保留并校验 `failure_category`。
- `src/lib/automationJob.js`：
  - 导出失败三分类常量及业务语言映射（如 `automationJobFailureCategoryLabel` 与下一步操作提示），既有状态/类型/风险/置信度函数保持兼容。
- `src/lib/aiOperationsWorkflow.js`：
  - `validateAiJobs` 校验 `failureCategory` 为 `null` 或合法三分类枚举之一。
  - `automationJobSnapshot` 补充 `['failureCategory', 'failure_category']` 对齐 Rust `expected_job` 逐字段比对。

#### 3. AI 作业三层展示与失败分类（`src/pages/operations/AiRecordWorkspace.tsx`）
```text
[ Header: <h1> 任务队列/识别结果/凭证建议 | OperationalExportActions / 刷新 / 规则与日志 / 服务设置 / 主按钮(#145369) ]
[ Filter Toolbar: 搜索AI记录 | 处理状态下拉 | 失败分类下拉 | 记录条数 ]
[ Layer 1 默认层（列表行 + 卡片）: 业务语言状态与进度 + failureCategory 语义徽章 + 失败下一步快捷按钮 + 查看/执行动作 ]
[ Layer 2 & 3（右侧滑出 DetailDrawer）:
    - 顶部汇总与失败分类说明（若有 failureCategory）
    - 展开层（Layer 2）：步骤输入摘要 / 来源模块与标识 / 风险与置信度 / 凭证建议借贷分录预览（VoucherSheetTable）
    - 证据层（Layer 3）：ai_provider_runs 执行记录 / 校验值 / 提取字段 / 折叠原始响应载荷 / 匹配已归档原件时可触发 AttachmentOriginalPreview
    - 底部 Footer：带入凭证草稿 / 确认建议 / 需重查 / 人工复核通过 ]
```
- **默认层（列表行 + 筛选 + 导出）**：
  - 保留 `/ai/jobs`、`/ai/recognition`、`/ai/suggestions` 既有路由、表头差异与操作按钮（兼容 `scripts/verify-ai-workspaces.mjs` 既有选择器，如 `查看任务` / `查看识别结果` / `查看建议` / `执行识别`）。
  - 列表行存在 `failureCategory` 时，展示清晰语义徽章与对应的下一步快捷动作：
    - `recognition_failed`（**识别失败**）：危险红语义徽章（`border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-300`）+ 下一步动作「重新识别」（桌面端可执行识别时触发 `run` 确认框；否则打开抽屉核查/手工补录）。
    - `match_ambiguous`（**匹配不确定**）：警示琥珀语义徽章（`border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-300`）+ 下一步动作「去匹配」（跳转 `/matching`）。
    - `voucher_number_conflict`（**凭证号冲突**）：品牌深青语义徽章（`border-[#b7d5df] bg-[#e9f3f6] text-[#145369] dark:border-[#265363] dark:bg-[#132b36] dark:text-[#67c6df]`）+ 下一步动作「去整理断号」（跳转 `/vouchers`）。
  - 筛选栏新增「失败分类」`<select aria-label="失败分类">`；Excel 导出追加「失败分类」列。
- **展开层 + 证据层（`DetailDrawer` 升级）**：
  - 将 `viewing && !popup` 详情容器从 `DocumentDialog` 升级为 `DetailDrawer`（`widthClass="max-w-3xl"`，保留 `title`：`凭证建议复核单` / `识别结果复核单` / `任务来源记录`，`subtitle` 显示 `${company?.name || '未选择账套'} · ${period || '未选择账期'}`，`关闭窗口` 与 `Esc` 回焦不变）。
  - 抽屉主体保持**纯只读**（严禁出现 `<input>` / `<select>` / `<textarea>`，满足无输入只读断言），清晰划分为：
    1. **执行摘要与失败说明**（含 `failureCategory` 说明与对应建议）；
    2. **展开层**：步骤输入摘要、来源信息、风控与分录预览；
    3. **证据层**：`ai_provider_runs` 执行摘要、来源/响应校验值、提取字段表、可折叠 `<details>原始响应载荷</details>`；仅当从当前账套 `local_file_records`（严格校验 `company_id`）匹配到对应 `sourceId` 或 `sourceFile` 的真实原件记录时，才渲染「查看原件预览」按钮打开 `AttachmentOriginalPreview`（保持 `pdfjs-vendor` 懒加载；未关联已归档原件时诚实提示，绝不伪造文件字节）。
  - 在「确认人工复核（`review`）」`DocumentDialog` 且 `decision === 'failed'` 时，允许选择可选「失败分类」（默认不强选或保留原分类），其余编辑/创建/配置/外发弹窗全部保持 `DocumentDialog`。
  - 清理 `AiRecordWorkspace.tsx` 内残余 `border-neutral-500` / `divide-neutral-500` 为语义边框令牌 `border-slate-300 dark:border-[#344254]` / `divide-slate-200 dark:divide-[#26303d]`；严禁引入 `transition-colors` 或旧色值。

- **表头差异化与首屏可读文本确认**：三视图独立表头与上下文说明保持完整，兼容 `verify:route-content`。

### 1.4 业务边界与数据契约
- **Tauri / SQLite 涉及变更**：仅在 `automation_jobs` 增加可空列 `failure_category` 并扩展相关结构体与读写逻辑；不增删 command，不触碰核心账簿/凭证/报税/导出表结构。
- **浏览器预览兜底**：浏览器预览模式支持读写、校验与展示 `failure_category`；识别执行仍保持桌面端外发确认边界。
- **真实业务边界**：严格按 `company_id` + `period` 隔离，证据层仅展示真实存储的 `response_payload` 与 `local_file_records` 原件，不编造识别字段或原件字节；失败状态不越权创建凭证。

### 1.5 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- 禁止引入旧色值、禁止在主题切换容器/页签上使用 `transition-colors`、禁止调高 `chunkSizeWarningLimit`、禁止引入无后端假字段。
- 确保 `DetailDrawer` 保持懒加载后的包体积不超 500 kB（`pdfjs-vendor` 继续隔离在懒加载块中）。

### 1.6 Codex 必须执行的验收命令与视觉截图要求

#### 必须执行的验收命令
- [ ] `cd src-tauri && cargo check && cargo test`
- [ ] `npm run build`
- [ ] `npm test`（含扩展后的 `tests/ai-operations-workflow.test.mjs` 与 `tests/design-system-guard.test.mjs`）
- [ ] `npm run verify:bundle-size`
- [ ] `npm run verify:modules && npm run verify:source-reachability && npm run verify:live-module-data`
- [ ] `npm run verify:ai-workspaces`
- [ ] `npm run verify:route-content && npm run verify:routes && npm run verify:accessibility`
- [ ] `npm run verify:production-routes`

#### 视觉验收截图要求（供 Antigravity Section 3 核验）
请在 `output/playwright/p3a-review/` 生成 **1440×900 浅色 & 深色** 实机截图（共 6 张，确保三分类徽章/下一步动作及三层 `DetailDrawer` 清晰无遮挡/溢出）：
1. `ai-queue-failures-light.png` / `ai-queue-failures-dark.png`（任务队列中展示 3 类失败分类徽章与下一步动作按钮）
2. `ai-recognition-drawer-light.png` / `ai-recognition-drawer-dark.png`（识别结果 `DetailDrawer` 展开：含失败说明/摘要、展开步骤、证据字段与原件预览入口）
3. `ai-suggestion-drawer-light.png` / `ai-suggestion-drawer-dark.png`（凭证建议 `DetailDrawer` 展开：含建议分录预览与底部操作区）

---

## Section 2：工程实现与自检回执（由 Codex 回填）

### 2.1 修改清单与范围

实现基线：`998ce0d`，工作分支 `codex/release-1.0.0-readiness`。P3-A 实现及工程自检完成，待 Section 3 设计验收；未执行 `git commit` / `git push`。

| 修改文件 | 内容 |
| :--- | :--- |
| `src-tauri/src/db.rs` | 可空列、新旧库幂等增量及三个结构体的 serde 默认字段 |
| `src-tauri/src/commands/automation_records.rs` | 三分类严格校验、创建/复核持久化、成功清空与失败保留、完整快照回读 |
| `src-tauri/src/commands/automation.rs` | 查询投影、实际识别失败落库与成功清空、3 个新增 Rust 测试 |
| `src-tauri/src/commands/agency.rs` | 仅为共用 `AutomationJob` 的机构任务 SELECT 增补该列，避免 DTO 扩展后读取缺列；无机构业务逻辑变更 |
| `src/lib/api/automation.ts` | 原始/规范化接口字段、旧记录 null 兼容及创建/复核透传 |
| `src/lib/automationJob.js` | 失败常量、校验、业务语言与下一步动作映射，补齐既有 OCR/分类任务的业务名称 |
| `src/lib/aiOperationsWorkflow.js` | 任务/预览存储校验、完整快照映射、严格账套/账期原件匹配 |
| `src/lib/tauri.ts` | 仅同步浏览器预览的字段校验、持久化及复核状态机，不改变桌面命令签名 |
| `src/pages/operations/AiRecordWorkspace.tsx` | 三层只读抽屉、分类筛选/徽章/下一步动作、复核分类选择、原件入口与 AI Excel 新列 |
| `tests/ai-operations-workflow.test.mjs` | 分类枚举、快照变化、预览存储及原件账套/账期/缺失隔离测试 |
| `tests/design-system-guard.test.mjs` | 三层抽屉只读、保留确认弹窗、语义边框及无颜色过渡守卫 |
| `scripts/verify-ai-workspaces.mjs` | 保留原断言并扩展分类、浏览器 API、抽屉/原件隔离、截图验证 |
| 本工单 | 仅回填 Section 2 |

合计 12 个代码/测试/脚本文件，加本回执共 13 个文件。未新建 `approval_records` 或新增 Tauri command；未改动导航、侧栏、路由、认证壳层、`RoleManager.tsx`、共享 `DetailDrawer` / `RowActionMenu`、凭证/结账/报税/导出既有流程或 `matching_rules` 生效规则。

### 2.2 数据流与交互契约

- **SQLite 增量**：新库建表含 `failure_category TEXT`，旧库通过 `PRAGMA table_info` 确认后才执行 `ALTER TABLE`，错误不吞掉。旧行保留 null，不按状态猜测或回填历史分类。重复打开不重复加列、不重写已存分类。三个 DTO 均有 `#[serde(default)] Option<String>`，原快照逐字段 `equal` 校验不变，新字段纳入快照与审计前后值。
- **失败状态机**：创建和人工复核输入只接受 null/未提供或三个精确枚举，空串、大小写变体、未知值均拒绝。识别真实失败事务写 `recognition_failed`；识别成功进入 `pending_review` 清空。人工复核进入 `completed` / `confirmed` 清空；进入 `failed` 时提供则校验写入，未提供/null 则保留已有或维持 null。原账套、开放账期、实际响应、风险与凭证关联锁仍保留。
- **前端与预览**：API 将缺失原始列规范化为 `failureCategory: null`，工作流严格校验规范化分类，`jobPairs` 添加 `['failureCategory','failure_category']`。浏览器存储读取/保存均校验分类，保留未知元数据、其他业务区块、配额失败和原始快照冲突行为；实际外发仍只限桌面逐次确认。复核回执额外检查分类，异常进入既有不确定保存状态，不能重复提交。
- **默认层**：保留三视图原有表头与按钮名称，新增分类筛选及 Excel 最后一列；分类徽章使用指定三种语义色。重新识别仅在可写、桌面且协议可执行时打开原外发确认框，否则只读核查；匹配/断号动作只跳转既有页面，不自动改规则、编号或凭证。
- **展开层**：只读详情改为 `max-w-3xl` 共享抽屉，保留标题、账套/账期副标题、Esc/关闭回焦。按执行摘要与失败说明、展开层、证据层分区，来源/风险/置信度摘要及凭证分录直接呈现，完整原始定义按需展开。Footer 保留原有复核/草稿动作及禁用条件，三个视图抽屉均无 input/select/textarea。新建、服务设置、外发确认、人工复核及规则日志仍是 `DocumentDialog`，失败分类选择仅出现在需重查的确认表单内，不强制选择。
- **证据与原件**：只展示已存 `ai_provider_runs` 字段、摘要、校验值及可折叠原始响应，不以来源说明充当识别输出。复用既有 `attachmentRecords`，验证其底层 `local_file_records` 账套、账期、归档状态和来源权限后，才匹配 sourceId/来源文件；无归档原件诚实提示。预览复用 `AttachmentOriginalPreview` 的原字节、长度、类型、SHA-256 校验与权限边界，未伪造生产文件字节，PDF 引擎保持按需加载。原件原生弹窗打开期间抑制底层抽屉 Esc 关闭，关闭原件后仍可返回抽屉。
- **守卫与测试**：没有放宽业务、只读、Axe、溢出或预算断言。Axe 选择器扩展为原 native dialog 加 ARIA 抽屉并集；移动端滚动改为定位抽屉内容 region，分类徽章定位限定台账以排除隐藏的 select option。新增 Rust 测试覆盖非法枚举、三类创建、失败保留/替换、成功清空、分类快照冲突、失败执行记录/审计，以及旧库迁移与两次重开。迁移测试为既有四科目流程夹具补齐真实企业科目方案，解决无标准父科目造成的既有科目迁移外键失败；未改生产科目迁移，也未移除重开/数据保留断言。

### 2.3 最后一次改码后的实跑结果

最终原始证据：`output/verification/2026-12-14-p3a-ai-layered-execution-and-failure-category/final/`。`results.jsonl` 记录以下 13 次命令全部退出码为 0；每项日志名为命令冒号/空格替换成连字符后加 `.log`。早期诊断与失败重试不计入最终通过结果。

| 实跑命令 | 退出码 | 原始关键结果 |
| :--- | ---: | :--- |
| `cd src-tauri && cargo check` | 0 | Finished dev profile，无编译错误 |
| `cd src-tauri && cargo test` | 0 | lib：478 passed / 0 failed / 2 ignored；main 与 doc-tests 均 0 failed |
| `npm run build` | 0 | TypeScript 与 Vite 构建通过；保留既有第三方 pdfjs 体积告警 |
| `npm test` | 0 | tests 679 / pass 679 / fail 0 / skipped 0 / todo 0 |
| `npm run verify:bundle-size` | 0 | applicationChunks 121；最大应用块 313,122 bytes；pdfVendor 556,947 bytes；canvas 4,376 bytes；eagerPdfEngine false；offlineResources true |
| `npm run verify:modules` | 0 | appRoutes 137；dedicatedBusinessRoutes 107；genericBusinessRoutes 0；shellNavPaths 25；lazyWorkspaceFiles 109 |
| `npm run verify:source-reachability` | 0 | sourceFiles 270 / reachableFiles 270 / unreachable 0 |
| `npm run verify:live-module-data` | 0 | frontendInvokeCommands / registeredRustCommands / attributedRustCommands 均 354；未注册、未调用和注解差异均为 0 |
| `npm run verify:ai-workspaces` | 0 | passed；scenes 96；xlsxDownloads 4；storedRecognitionFields / sourceAndLateResponseIsolation / signedSuggestionPrefill / agencyOriginalScopeHandoff 均 true；realDatabaseWrites false；externalRequests 0 |
| `npm run verify:route-content` | 0 | routes 137；canonicalRoutes 120；redirects 17；failures 0 |
| `npm run verify:routes` | 0 | routes 137；pages 548；desktop/mobile、light/dark；failures 0 |
| `npm run verify:accessibility` | 0 | routes 137；pages 274；WCAG 2 A/AA + 2.1 A/AA；failures 0；contextRetries 0 |
| `npm run verify:production-routes` | 0 | buildHash `be07852167a834b7`；routes 137；scenes 1096；failures []；externalRequests 0；eagerPdfRequests []；sourceModuleInjection false；realDatabaseWrites false |

Rust 默认忽略的两项均为既有 `release_performance` 大规模性能测试（日志标明通过 `verify:release-performance` 单独执行），本工单未要求该门禁，本轮没有执行，不将其计为通过。所有应用自有 chunk 仍低于 500 kB；556,947 bytes 的第三方 pdfjs 单体告警未屏蔽，未调整构建预算。

`source-state.json` 保存最后代码状态的 12 个文件 SHA-256 与基线，验证完成后再次核对一致；`screenshots.json` 保存 6 张 PNG 尺寸与 SHA-256；`summary.json` 汇总最终结果。Section 1 / Section 3 内容未改动，`git diff --check` 通过。

### 2.4 1440×900 截图与来源

| 场景 | 浅色截图 | 深色截图 |
| :--- | :--- | :--- |
| 任务队列三分类与下一步动作 | `output/playwright/p3a-review/ai-queue-failures-light.png` | `output/playwright/p3a-review/ai-queue-failures-dark.png` |
| 识别结果三层抽屉与原件入口 | `output/playwright/p3a-review/ai-recognition-drawer-light.png` | `output/playwright/p3a-review/ai-recognition-drawer-dark.png` |
| 凭证建议抽屉、分录与 Footer | `output/playwright/p3a-review/ai-suggestion-drawer-light.png` | `output/playwright/p3a-review/ai-suggestion-drawer-dark.png` |

报告：`output/playwright/p3a-review/report.json`。全部 PNG 头部尺寸校验为 1440×900，六张均做实际图像检查；截图前即时执行对应浅/深色 Axe 与页面/内容溢出断言，无检测延时或断言放宽。

截图由本机 Playwright 打开的实际 React 应用生成，沿用既有 AI 专项的源码注入隔离壳与 native IPC 夹具，账套明确标记“模拟数据”；不是已安装 Tauri 客户端或生产 SQLite 账套截图。执行记录与原件来自明确的测试夹具，原件使用真实 PNG 测试字节并经预览校验；未访问用户生产文件或外部识别服务。生产构建另有上述 1,096 场景的无源码注入全路由验证，不能将隔离截图混称为生产数据截图。

除原 96 个审计场景外，扩展验证了分类筛选、Excel 新列、需重查分类提交、识别成功清空分类、三分类浏览器 API 保存/保留与非法值拒绝、原件预览及 Esc 返回、跨账套原件拒绝、六个截图场景的即时 Axe/溢出，以及全部六张图片尺寸。原有来源切换、迟到响应、保存失败、配额失败、已结账禁用、人工确认、负数草稿带入与不自动创建凭证断言保留。

### 2.5 待 Antigravity 重点验收

- 核对三个失败徽章与下一步动作、抽屉摘要/证据层滚动、完整原始字段折叠、负数分录网格及固定 Footer。长识别字段和原始载荷在内容区纵向滚动，不横向撑开抽屉。
- 原件缺失、删除、账套/账期不符时不显示可用预览入口；原件读取错误不得自动生成替代文件。截图为隔离数据，已安装桌面端与真实识别服务验收仍是单独环节。
- 未引入 AI 审批表或额外人工日常审批，未修改生效规则、核心过账/结账/报税/导出流程；Section 3 留待 Antigravity 填写。

---

## Section 3：设计总揽与视觉验收（由 Antigravity 填写）

- **验收结论**：`验收通过`（2026-12-14）
- **1440×900 浅色 / 深色实机截图核验**：`通过`（已逐张实看 `output/playwright/p3a-review/` 全部 6 张 1440×900 浅/深色截图）
- **核验要点 / 退回修改项**：
  - **视觉与三层结构核验**：
    - **任务队列失败三分类（`ai-queue-failures-light/dark.png`）**：顶部新增「失败分类」下拉筛选；3 类失败语义徽章（`识别失败` 红、`匹配不确定` 琥珀、`凭证号冲突` 品牌青）与下一步快捷动作（`重新识别` / `去匹配` / `去整理断号`）双主题对比度清晰、无横向溢出。非阻断优化备注：后续微调时可将失败分类徽章移入「执行状态」列，进一步压低「操作」列行高。
    - **识别结果三层抽屉（`ai-recognition-drawer-light/dark.png`）**：右侧 `DetailDrawer` 层次清晰（执行摘要与失败说明 → 展开层步骤输入与来源 → 证据层执行记录、校验值、提取字段与「查看原件预览 · source.png」），无输入控件、保持纯只读。
    - **凭证建议抽屉（`ai-suggestion-drawer-light/dark.png`）**：完整呈现负数红字纸质凭证网格（`-¥0.29`）、失败提示、`证据层` 诚实提示（未关联识别执行不以来源说明冒充）及底部固定 `#145369`「确认建议」操作区。
  - **后端与安全边界审计**：
    - `src-tauri/src/db.rs` 通过 `PRAGMA table_info` 幂等迁移 `automation_jobs.failure_category`，3 个 DTO 补齐 `#[serde(default)]`。
    - `src-tauri/src/commands/automation_records.rs` 严格校验 3 个合法枚举并纳入 `equal(&actual, &expected)` 快照校验；识别失败自动落 `recognition_failed`，识别成功/复核通过自动清空；未新增 Tauri command（354 命令契约 0 差异）。
    - `tests/design-system-guard.test.mjs` 新增 P3-A 只读三层抽屉、保留 `DocumentDialog` 确认弹窗、无 `transition-colors`/`border-neutral-500`/`divide-neutral-500` 及原件账套/账期隔离守卫。
    - 未提前引入 `approval_records`、未触碰人工记账/结账/报税/导出既有链路、未私自 `git commit` / `git push`。
  - **独立复跑与全量证据核验**：
    - Antigravity 独立复跑通过：`cargo test --lib automation`（21/21，含 3 项新增 P3-A 迁移与分类状态机测试）、`npm run build`（exit 0）、`npm test`（679/679）、`npm run verify:bundle-size`（121 应用块均 `< 500 kB`，最大 `313,122 bytes`，`eagerPdfEngine: false`，`offlineResources: true`）、`npm run verify:modules`（137 路由 / 107 专属工作区 / 25 核心导航）、`npm run verify:source-reachability`（270/270）、`npm run verify:live-module-data`（354 commands 0 差异）。
    - 核对 `output/verification/2026-12-14-p3a-ai-layered-execution-and-failure-category/final/results.jsonl` 全部 13 条命令退出码均为 0（含全量 `cargo test` 478 passed / 2 ignored、`verify:ai-workspaces` 96 场景、`verify:routes` 548 页、`verify:accessibility` 274 页、`verify:production-routes` 1,096 场景）。
  - **退回修改项**：无。
