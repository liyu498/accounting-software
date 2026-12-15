# 设计与开发协作工单（P3-C）

> **使用方式**：
> 1. **Antigravity（总设计）** 已填写 **Section 1**。
> 2. 请 **Codex（工程实现）** 严格按 Section 1 实施「分级智能体审批 UI（`ApprovalDrawer` / `L3ApprovalDialog`）、`/ai/jobs` 待审批队列接入及机构批量结账逐户勾选排除」，完成后回填 **Section 2**（不自行 `git commit` / `git push`）。
> 3. 用户通知 **Antigravity** 审查代码、1440×900 浅/深色截图与验收结果后回填 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-14-p3c-approval-drawer-l3-confirmation-and-agency-closing`
- **关联模块**：智能体审批交互组件（`ApprovalDrawer` / `L3ApprovalDialog`）、AI 任务队列（`AiRecordWorkspace`）、机构批量结账（`AgencyClosingWorkspace` + `agency_closing.rs` / `agency.rs`）
- **核心目标（一句话）**：落地分级智能体审批交互组件（L1/L2 右侧 `ApprovalDrawer`、L3 居中阻断 `L3ApprovalDialog`）并挂入 `/ai/jobs` 待审批面板，同时补齐机构批量结账「预检通过企业逐户勾选排除」前后端能力；全程零侵入现有人工日常点击操作、不叠双重审批、不新增顶级侧栏入口。
- **明确不做（Out of Scope）**：
  - **不拦截或修改**现有人工日常操作流程（人工点击凭证审核、报税本地确认/提交、单账套结账、本地 Excel/PDF 导出均保持原样，不叠审批卡）。
  - **不修改** `RoleManager.tsx` 与 `/ai/rules` 的策略配置界面（授权策略配置与 L1 规则建议管理留给 **P3-D**）。
  - **不新增或删除路由**，不修改 `AppShell.tsx`、`DesktopShell.tsx`、`ModuleSubNav.tsx` 或 `navigationConfig.ts`。
  - **不新增或删除 Tauri command**（注册命令总数保持 `358/358`）；不削弱 `operation_audit_logs` / `approval_records` 任何不可变触发器；不放宽任何 Playwright / Axe / bundle-size 断言；不私自 `git commit` / `git push`。

### 1.2 路由、导航与信息架构归属
- **新增 / 修改路由**：无新增或删除路由；仅在既有页面增强：
  - `/ai/jobs`（`src/pages/operations/AiRecordWorkspace.tsx`，仅 `view === 'queue'` 展示智能体待审批面板）
  - `/agency/batch-ops` 批量结账子页签（`src/pages/agency/AgencyClosingWorkspace.tsx`）
- **导航归属**：
  - `MODULE_SUB_NAV_GROUPS` 与 `ALL_SEARCHABLE_NAV_ITEMS`：保持不变。
  - **侧栏约束**：严禁新增顶级侧栏平铺入口。

### 1.3 页面布局与前后端技术方案

#### Part A：分级审批交互组件（新增共享组件）
1. **`src/components/operations/ApprovalDrawer.tsx`（L1 / L2 与已决策只读查看，复用 `DetailDrawer`，`widthClass="max-w-2xl"`）**：
   - **第一行上下文防串账标头**：醒目显示 **`${companyName || record.companyId} · ${record.period}`** 与授权级别徽章（L1 品牌深青 `bg-[#e9f3f6] text-[#145369]`；L2 警示琥珀 `bg-amber-50 text-amber-800`）。
   - **上下文一致性锁定**：接收 `currentCompanyId`、`currentPeriod`，若任一与待审批记录不一致，顶部渲染红色阻断警示并禁用批准动作，仅允许关闭或拒绝。
   - **审批卡片结构**：
     - 动作业务名（`policy.label`）与状态徽章；
     - 影响范围：`targetIds.length` 项 + 精简 `summary`（前后对比或关键数量/金额指标）；
     - 依据来源：`evidenceRefs` 结构化列表（如发票号/流水号/原件 ID）；
     - 不可逆性提示（L1 说明仅草稿可逆；L2 提示入账/结账影响并说明可否红冲/恢复/反结账）与不可变指纹 `snapshotFingerprint`；
     - **L1 专属选项**：仅当 `record.status === 'pending' && record.authorizationLevel === 'L1'` 时渲染可选复选框 `同类草稿始终允许`（`allowSimilarDraft`）；**L2 严禁渲染该复选框**；
     - **拒绝原因流**：提供拒绝操作时展开并强校验非空「拒绝原因」输入框；若为 L1 拒绝，显式提示「原因仅记入审批记录并生成待人工确认规则建议，不会自动改写生效中的匹配规则」。
   - **已决策记录只读模式**：当 `record.status !== 'pending'` 时，在抽屉内**纯只读渲染**（不含任何 `<input>` / `<select>` / `<textarea>`），展示决策结果、决策人（`decidedBy`）、决策时间（`decidedAt`）、拒绝原因（`decisionReason`）及 L1 `待确认规则建议`（`ruleSuggestionStatus === 'pending_review'`）徽章。
   - **调用契约**：严格走 `approvalsApi.decideRecord(...)` 透传 `expectedCompanyId`、`expectedPeriod`、`expectedSnapshotFingerprint`，提交期间禁用防重复触发。

2. **`src/components/operations/L3ApprovalDialog.tsx`（L3 对外/不可逆强审批专用，复用居中阻断 `DocumentDialog`，`width="max-w-2xl"`）**：
   - 顶部强警示条（危险红 `border-rose-200 bg-rose-50 text-rose-700` / 暗色语义玫瑰色）+ 第一行账套名 + 会计期间 + `L3 对外/不可逆强审批`。
   - 展示影响口径、依据来源、不可逆警告与绑定指纹 `snapshotFingerprint`；上下文不一致禁止批准。
   - 批准前**强制要求勾选二次确认复选框**（`secondConfirmation: true`）；**组件代码及渲染结果中严禁出现 `allowSimilarDraft`、`始终允许` 或类似放行选项**。
   - 拒绝必须填写非空原因；批准/拒绝均走 `approvalsApi.decideRecord(...)`。

#### Part B：AI 任务队列接入「智能体待审批」面板（`src/pages/operations/AiRecordWorkspace.tsx`）
- 仅在 `view === 'queue'`（`/ai/jobs`）中、位于工具栏下方且不干扰原 `AiRegister` 表格表头与导出契约的位置，渲染紧凑可收放/精简「智能体待审批」区域（含「待审批 / 已处理 / 全部」筛选与条数统计；无待审批记录时展示单行紧凑说明，避免挤占任务列表首屏）。
- 调用 `approvalsApi.getRecords({ companyId, period })`（随账套/账期切换自动刷新与取消过期响应）。
- 点击记录后：
  - `status === 'pending'` 且 `authorizationLevel` 为 `L1` / `L2` → 打开 `ApprovalDrawer`；
  - `status === 'pending'` 且 `authorizationLevel === 'L3'` → 打开 `L3ApprovalDialog`；
  - 已决策记录 → 打开 `ApprovalDrawer` 只读详情；
  - 决策成功后刷新审批列表，并在顶部状态提示确认结果。
- **测试隔离 Mock 对齐**：同步在 `scripts/verify-ai-workspaces.mjs`（以及其它命中 `/ai/jobs` 的既有 Playwright 测试环境）补全 `get_agent_action_policies`、`get_approval_records`、`decide_approval_record` 的 mock 路由，确保原有 96 场景零 `__aiUnexpected` 且全量通过。

#### Part C：机构批量结账逐户勾选排除（全栈）
1. **Rust 后端（`src-tauri/src/commands/agency.rs`、`src-tauri/src/commands/agency_closing.rs`）**：
   - `ReviewAgencyBatchTaskInput` 增加向后兼容的可选字段：`#[serde(default)] pub approved_company_ids: Option<Vec<String>>`。
   - `agency_closing::review` 当 `decision == "approved"` 时：
     - 若传入 `approved_company_ids`（`Some(ids)`）：
       - 严格校验 `ids` 非空、无重复元素，且每个 `company_id` 均存在于当前最新快照 `saved.report.companies` 中且 `can_close == true`（传入被阻断企业 `can_close == false` 或未知企业直接报错拒绝）；
       - 仅将 `ids` 内的 `can_close == true` 企业对应 `agency_batch_task_items` 保留为 `status = 'prechecked'`；将未勾选的 `can_close == true` 企业对应 `agency_batch_task_items` 原子更新为 `status = 'excluded'`、`result_summary = '审批时人工排除，本次不结账'`、`error_message = NULL`；
       - 若实际有企业被排除，更新任务 `result_summary` 明确体现纳入与排除户数；若全选（0 户被排除）或未传 `approved_company_ids`（`None`），保持既有摘要格式「`人工通过第X版财务预检，仅Y户纳入执行；尚未结账。`」以兼容原有契约；
       - `audit` 记录完整写入 `approved_company_ids` 与 `excluded_company_ids`。
     - `validate_results`、`execute_mode`（含 `resume` 续办）与 `verify_receipt` 同步适配 `status = 'excluded'`：
       - 执行前（`!resume`）只领取 `status = 'prechecked'` 且在 `approved` 范围内的企业，对 `excluded` 企业绝不调用 `close_period_from_precheck`、绝不覆盖或清空其 `'excluded'` 状态；
       - 进度与完成状态判定将 `'excluded'` 与 `'completed'` / `'blocked'` 一并视为已终结非待办项，确保部分排除的批量任务可正常完成并保持审计可查。
2. **前端与工作流（`src/pages/agency/AgencyClosingWorkspace.tsx`、`src/lib/agencyClosingWorkflow.js`）**：
   - 当 `actions.canApprove`（即 `awaiting_approval` 且具备审批权限/桌面环境）时：
     - 在每个 `can_close === true` 的企业卡片头部提供复选框（`aria-label={`纳入本批结账 ${c.company_name}`}`，默认全选所有可结账企业；`can_close === false` 的阻断企业明确显示不可勾选/不可纳入，不提供强制勾选入口）；
     - 至少勾选 1 户方可点击「审批通过」（0 户时按钮禁用并给出提示）；
     - 「审批财务预检」确认弹窗清晰列明每户去向（纳入结账 / 审批排除不结账 / 预检阻断跳过）；当全部 `can_close` 企业均被勾选（0 排除）时保持既有「`纳入X户，跳过Y户`」文案，兼容已有断言；
     - `outcomes` 增加 `excluded: '审批时已排除，本次不结账'`，`agencyClosingExportRows` 在 Excel 导出中如实输出 `excluded`。

- **表头差异化与首屏可读文本确认**：保留原有表头与上下文副标题，严格满足 `verify:route-content` 与无横向溢出要求。

### 1.4 业务边界与数据契约
- **Tauri / SQLite 涉及变更**：不新增/删除表结构或 Tauri command（358/358）；仅向 `ReviewAgencyBatchTaskInput` 追加向后兼容的 `approved_company_ids` 并在 `agency_closing.rs` 事务内安全支持 `'excluded'` 项状态机。
- **浏览器预览兜底**：`/ai/jobs` 审批面板复用 P3-B 已经建好的 `approvalPreview` / `tauri.ts` 预览降级能力；机构批量结账保持原生环境独占边界。
- **真实业务边界**：不自动改写 `matching_rules`；不绕过 `period_guard` 或 `snapshot_fingerprint` 绑定校验；逐户排除不改变被排除企业的会计期间开放状态。

### 1.5 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- 禁止在审批组件/按钮上引入 `transition-colors`、旧中性暗色令牌或未授权假字段。
- `tests/design-system-guard.test.mjs` 新增守卫覆盖 `ApprovalDrawer.tsx` 与 `L3ApprovalDialog.tsx`（含 L3 禁用 `allowSimilarDraft`/`始终允许` 守卫）。

### 1.6 Codex 必须执行的验收命令与视觉截图要求

#### 必须执行的验收命令
- [ ] `cd src-tauri && cargo check`
- [ ] `cd src-tauri && cargo test`（必须 **0 failed**）
- [ ] `npm run build`
- [ ] `npm test`
- [ ] `npm run verify:bundle-size`
- [ ] `npm run verify:modules && npm run verify:source-reachability && npm run verify:live-module-data`
- [ ] `npm run verify:ai-workspaces`
- [ ] `npm run verify:agency-closing`
- [ ] `npm run verify:route-content && npm run verify:routes && npm run verify:accessibility`
- [ ] `npm run verify:production-routes`

#### 视觉验收截图要求（供 Antigravity Section 3 核验）
请在 `output/playwright/p3c-review/` 生成 **1440×900 浅色 & 深色** 实机截图（共 8 张，确保抽屉/强弹窗/逐户勾选界面清晰无遮挡与暗色异常）：
1. `approval-l1-drawer-light.png` / `approval-l1-drawer-dark.png`（L1 审批抽屉：含账套+账期第一行、前后对比、`同类草稿始终允许` 选项与拒绝原因提示）
2. `approval-l2-drawer-light.png` / `approval-l2-drawer-dark.png`（L2 审批抽屉：含不可逆提示且无 `始终允许` 控件）
3. `approval-l3-dialog-light.png` / `approval-l3-dialog-dark.png`（L3 居中阻断强审批弹窗：红/琥珀警示 + 强制二次确认复选框 + 无始终允许）
4. `agency-closing-select-light.png` / `agency-closing-select-dark.png`（机构批量结账逐户勾选与部分排除确认态）

---

## Section 2：工程实现与自检回执（由 Codex 回填）

### 实现范围与文件清单

- **完成日期**：2026-12-15。基于 `e21658632138eb0720722db9f357fba402df961e`，未执行 `git commit` / `git push`。
- **新增共享实现**：`src/components/operations/ApprovalDrawer.tsx`、`L3ApprovalDialog.tsx`、`ApprovalRecordContent.tsx`、`useApprovalDecision.ts`、`AgentApprovalPanel.tsx`。
- **修改前端**：`src/pages/operations/AiRecordWorkspace.tsx`、`src/pages/agency/AgencyClosingWorkspace.tsx`、`src/pages/agency/AgencyModulePage.tsx`、`src/lib/agencyClosingWorkflow.js`。其中 `AgencyModulePage.tsx` 仅补齐通用逐账套结果的 `excluded` → `已排除` 状态映射，防止被误标为待处理。
- **修改后端**：`src-tauri/src/db.rs`（仅输入结构追加可选字段）、`src-tauri/src/commands/agency.rs`、`agency_closing.rs`、`agency_closing_tests.rs`。
- **测试与脚本**：修改 `tests/design-system-guard.test.mjs`、`tests/agency-closing-workflow.test.mjs`、`scripts/verify-ai-workspaces.mjs`、`scripts/verify-agency-closing.mjs`；新增 `tests/fixtures/approval-context-probe.tsx`（仅开发态专项测试使用，未登记生产路由）。
- **文档**：仅回填本工单 Section 2。Section 1 原文 SHA-256 保持 `6c372ccd1160c22339dfe1485721cece978c401903cd33fb52ce6d5f941fcb11`。

### 核心实现与边界

- L1/L2 使用 `DetailDrawer`（`max-w-2xl`），L3 使用居中 `DocumentDialog`（`max-w-2xl`）。共享内容展示真实动作名、账套/账期、影响范围、前后对比、依据、不可逆提示与指纹；未知摘要键以文本安全展示，包含原型属性名的记录也不会造成渲染异常。
- 上下文不一致禁用批准，但仍允许有权限者拒绝或关闭；拒绝强校验原因。已决策记录纯只读，无输入控件，并展示决策人、时间、原因及待确认规则建议。
- L1 才有 `同类草稿始终允许`；L2 无该控件；L3 源码与渲染均无永久放行选项，批准强制要求 `secondConfirmation: true`。该意愿仅保存到审批记录，不自动修改 `matching_rules`，不触发业务执行。
- 决策只调用既有 `approvalsApi.decideRecord`，透传原记录的账套、账期和指纹；权限校验、即时防重复锁、失败后待核对锁与账套/用户切换过期响应隔离均已覆盖。
- 智能体审批面板仅出现在 `view === 'queue'` 的 `/ai/jobs`，支持待审批/已处理/全部、收放、实际条数、成功提示和刷新。读取失败明确显示失败，不伪装为零记录；空队列默认仅占一行。
- 批量结账默认勾选全部可结账企业；阻断企业无勾选入口；零户禁止批准。确认弹窗逐户列明纳入、审批排除与预检阻断。后端事务拒绝空数组、重复、未知及阻断企业，完整审计纳入/排除 ID。
- `excluded` 的固定摘要及空错误受到校验；不可变审批日志的快照和 ID 集合约束执行、续办与回执，篡改任务项不能重新纳入被排除企业。排除项作为终结项计入进度，保持其账期开放且不修改财务来源；Excel 如实导出 `excluded`。全选或不传字段时保留原摘要与原行为，旧审批日志兼容全部预检通过企业。
- 新增 2 项 Rust 回归测试，覆盖非法选择回滚、部分审批/执行、篡改重纳入拒绝、续办排除、排除账期保持开放及审计副作用回滚；原 13 项结账测试保留。新增前端选择/终态/通用状态映射与设计系统守卫。
- 未修改角色管理、`/ai/rules`、导航、路由、壳层、认证注册、审批核心命令、不可变触发器及现有人工日常业务流程；命令仍为 **358/358**。

### 最后一次改码后的实跑验收

最终单线程顺序执行于 **2026-12-15 20:33:33 至 20:54:30（Asia/Shanghai）**。以下 14 项退出码均为 **0**，全部完成后校验 `sourceUnchanged: true`。此前中断轮次不作为本次通过依据。

原始日志目录：`output/verification/2026-12-15-p3c/final/`；`results.json` 保存逐项命令、耗时、源码/受保护文件哈希及 8 张截图的新鲜度、尺寸和 SHA-256。

| 命令 | 退出码 | 最终原始结果摘要 | 日志 |
| --- | --- | --- | --- |
| `cd src-tauri && cargo check` | 0 | 编译检查通过 | `cargo-check.log` |
| `cd src-tauri && cargo test` | 0 | **493 passed; 0 failed; 2 ignored** | `cargo-test.log` |
| `npm run build` | 0 | TypeScript 与 Vite 构建通过；`built in 5.24s` | `build.log` |
| `npm test` | 0 | **692 pass; 0 fail; 0 skipped** | `test.log` |
| `npm run verify:bundle-size` | 0 | 123 个应用块，最大 313806 B；PDF 引擎非预加载，离线资源正常 | `bundle-size.log` |
| `npm run verify:modules` | 0 | 137 路由、107 专属业务模块、25 核心侧栏入口 | `modules.log` |
| `npm run verify:source-reachability` | 0 | 278/278 可达，**0 unreachable** | `source-reachability.log` |
| `npm run verify:live-module-data` | 0 | 调用/注册/注解 **358/358/358**，无遗漏或多余命令 | `live-module-data.log` |
| `npm run verify:ai-workspaces` | 0 | **138 scenes、4 XLSX**；原有场景保留，0 非预期 IPC/运行错误/外部请求 | `ai-workspaces.log` |
| `npm run verify:agency-closing` | 0 | **128 scenes、3 XLSX**；原生生命周期夹具、部分排除/导出通过，0 运行错误/外部请求 | `agency-closing.log` |
| `npm run verify:route-content` | 0 | 137 路由（120 canonical / 17 redirects），**0 failures** | `route-content.log` |
| `npm run verify:routes` | 0 | 137 路由、桌面/移动及浅/深色 **548 pages，0 failures** | `routes.log` |
| `npm run verify:accessibility` | 0 | 137 路由浅/深色 **274 pages，0 failures，0 contextRetries**；WCAG 2/2.1 A/AA | `accessibility.log` |
| `npm run verify:production-routes` | 0 | 137 路由 **1096 scenes，0 failures、0 externalRequests**；无源码注入、无提前加载 PDF | `production-routes.log` |

- 2 项 `ignored` 是既有 `release_performance` 测试，原注解要求专用 `verify:release-performance` 运行；未将其记作通过，本工单没有修改或额外执行该发布性能门禁。
- 构建仍保留上游 `pdfjs-vendor` **556947 B** 的既有 >500 kB 警告；应用自有块均符合预算，未提高限制、放宽断言或改动 PDF 离线资源。
- 补充检查：`git diff --check` 通过；受保护文件与 HEAD 一致；未暂存、提交或推送。

### 1440×900 实机截图与数据来源

以下 **8 张**均在最终验收轮次重新生成、校验尺寸及新鲜度，并逐张查看：

- `output/playwright/p3c-review/approval-l1-drawer-light.png`
- `output/playwright/p3c-review/approval-l1-drawer-dark.png`
- `output/playwright/p3c-review/approval-l2-drawer-light.png`
- `output/playwright/p3c-review/approval-l2-drawer-dark.png`
- `output/playwright/p3c-review/approval-l3-dialog-light.png`
- `output/playwright/p3c-review/approval-l3-dialog-dark.png`
- `output/playwright/p3c-review/agency-closing-select-light.png`
- `output/playwright/p3c-review/agency-closing-select-dark.png`

截图来自实际 React 应用的 Chromium 界面与隔离 IPC 夹具；结账夹具由真实隔离 Rust/SQLite 生命周期测试生成。它们**不是安装版 Tauri 或用户真实账簿截图**。说明见同目录 `ai-report.json`、`agency-report.json`；生产路由另以构建产物独立验证（build hash `be2c28b362e8882c`，无源码注入）。未向用户真实数据库写入测试记录。

### 待设计验收关注

- 请核对 L1 拒绝原因与规则建议提示、L2 无永久放行控件、L3 强警示与二次确认，以及部分排除确认态的逐户去向。8 张浅/深色截图未见遮挡或异常亮底，专项 Axe 与溢出断言均通过。
- 审批通过不等于业务执行；L1 策略建议管理与生效流程仍属于 P3-D，本工单没有提前接入。
- 浏览器预览仍不能保存批量结账审批或正式结账；原生边界由专项测试保留，未为了截图开放生产写入。

---

## Section 3：设计总揽与视觉验收（由 Antigravity 填写）

- **验收结论**：`验收通过`（2026-12-15）
- **1440×900 浅色 / 深色实机截图核验**：`通过`（已逐张实看 `output/playwright/p3c-review/` 全部 8 张 1440×900 浅/深色截图）
- **核验要点 / 退回修改项**：
  - **视觉与交互核验**：
    - **L1 审批抽屉（`approval-l1-drawer-light/dark.png`）**：首行锁定展示 `账套 · 账期`，品牌青 `L1 可逆草稿 / 建议` 徽章、前后金额对比、依据来源、指纹、`同类草稿始终允许` 选项、必填拒绝原因框及「仅记入审批记录并生成待人工确认规则建议，不会自动改写生效中的匹配规则」说明完整清晰。
    - **L2 审批抽屉（`approval-l2-drawer-light/dark.png`）**：琥珀色 `L2 入账 / 结账影响` 徽章与不可逆提示清晰，无 `同类草稿始终允许` 控件，左侧 `/ai/jobs` 待审批队列保持可见。
    - **L3 居中强确认弹窗（`approval-l3-dialog-light/dark.png`）**：居中 `DocumentDialog` 配危险红强警示条、强制二次确认勾选框（勾选前「确认本次批准」置灰禁用），源码与界面均无 `始终允许` / `allowSimilarDraft`。
    - **机构批量结账逐户勾选（`agency-closing-select-light/dark.png`）**：可结账企业支持「纳入本批结账」复选框，确认弹窗逐户列明 `纳入本次结账范围` / `审批排除不结账` / `预检阻断跳过，不执行`，双主题对比度与布局干净无溢出。
  - **代码与契约审计**：
    - `L3ApprovalDialog.tsx`、`ApprovalDrawer.tsx`、`AgentApprovalPanel.tsx` 均无 `transition-colors`，严格透传 `expectedCompanyId` / `expectedPeriod` / `expectedSnapshotFingerprint` 并防串账锁定。
    - `tests/design-system-guard.test.mjs` 新增 P3-C 守卫；未触碰 `RoleManager.tsx`、`/ai/rules`、路由/侧栏/壳层、既有人工业务命令或不可变触发器，未私自 commit/push。
  - **独立复跑与全量证据核验**：
    - Antigravity 独立复跑通过：`cargo test --lib agency_closing_tests`（15/15，含 2 项新增部分排除与续办/防篡改回归测试）、`npm run build`（exit 0）、`npm test`（692/692）、`npm run verify:bundle-size`（123 应用块 `< 500 kB`，最大 `313,806 bytes`，`eagerPdfEngine: false`，`offlineResources: true`）、`npm run verify:modules`（137 路由 / 107 专属 / 25 侧栏）、`npm run verify:source-reachability`（278/278）、`npm run verify:live-module-data`（358/358 0 差异）。
    - 核对 `output/verification/2026-12-15-p3c/final/results.json` 全部 14 条命令退出码均为 0（`sourceUnchanged: true`，含全量 `cargo test` 493 passed / 0 failed / 2 ignored、`verify:ai-workspaces` 138 场景、`verify:agency-closing` 128 场景、`verify:routes` 548 页、`verify:accessibility` 274 页、`verify:production-routes` 1,096 场景）。
  - **退回修改项**：无。
