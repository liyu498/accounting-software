# 设计与开发协作工单（P3-B）

> **使用方式**：
> 1. **Antigravity（总设计）** 已填写 **Section 1**。
> 2. 请 **Codex（工程实现）** 严格按 Section 1 实施「智能体动作四级授权核心底座（精简快照 `approval_records` 表 + 单源静态定级 + 4 个审批/策略命令 + TS 策略类型层与 API 模块）与 SQLite 审计日志防删改保护」，完成后回填 **Section 2**（不自行 `git commit` / `git push`）。
> 3. 用户通知 **Antigravity** 审查代码与验收结果后回填 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-14-p3b-approval-core-and-immutable-audit`
- **关联模块**：Rust 审批核心模块（`src-tauri`）、SQLite Schema 与审计触发器、前端策略类型与 API 层
- **核心目标（一句话）**：构建「智能体动作四级授权与审批核心底座」（单源动作定级表、精简快照 `approval_records` 表、4 个只读/决策命令、编译期与运行时禁用 L3 始终允许的 TS 类型/API 层），并落地 SQLite 级 `operation_audit_logs` 与 `approval_records` 只追加/防篡改保护，为 P3-C 审批弹窗/抽屉落地与 P3-D 授权策略页奠定零侵入底座。
- **已锁定的 Phase-3 架构规则（必须严格遵守）**：
  1. L2/L3 审批仅约束 `initiator_kind = 'agent'` 的智能体/自动化发起动作，**不得**拦截或改动任何现有人工日常点击操作（凭证审核、报税确认、本地导出、结账等）及其现有命令流程。
  2. 日常本地 Excel / PDF 导出归入 **L0**（自动执行 + 既有关联导出日志），仅「对外交付发送（`deliver_external_report`）」归入 L3。
  3. L1 拒绝原因仅写入 `approval_records` 并标记 `rule_suggestion_status = 'pending_review'`，禁止自动改写生效中的 `matching_rules`。
- **明确不做（Out of Scope）**：
  - 本单（P3-B）**不修改**任何现有前端页面 UI（`VoucherWorkspace`、`TaxWorkspace`、`AgencyClosingWorkspace`、`RoleManager`、`AiRecordWorkspace`、`AuditLogWorkspace` 等交互改造分别归 P3-C 与 P3-D）。
  - **不在**现有 `approve_voucher`、`submit_tax_declaration_task`、`close_period`、`create_export_job` 等既有业务命令中插入新的拦截闸口（闸口集成与 UI 承载留给 P3-C）。
  - **不修改**路由表、`App.tsx`、侧栏导航、`DesktopShell`、`AppShell`、`ModuleSubNav`；不私自 `git commit` / `git push`。

### 1.2 路由、导航与信息架构归属
- **新增 / 修改路由**：无（纯底座数据契约、后端命令与共享 `src/lib/` 模块）。
- **导航归属**：
  - 所属模块组（`src/lib/navigationConfig.ts` -> `MODULE_SUB_NAV_GROUPS`）：保持不变
  - 是否加入 `ALL_SEARCHABLE_NAV_ITEMS`（`⌘K` 搜索）：`保持不变`
  - **侧栏约束**：严禁改动任何导航或外壳组件。

### 1.3 核心技术方案与前后端契约

#### 1. SQLite Schema 与全角色防篡改保护（`src-tauri/src/db.rs`）
- **新建 `approval_records` 表（精简快照，禁止冗余全量业务明细）**：
  - 核心字段：
    - `id TEXT PRIMARY KEY`
    - `company_id TEXT NOT NULL`（`FOREIGN KEY (company_id) REFERENCES companies(id)`）
    - `period TEXT NOT NULL`（严格 `YYYY-MM`）
    - `period_id TEXT NOT NULL`（对应 `accounting_periods(id)`，创建时按 `(company_id, period)` 严检一致）
    - `action_code TEXT NOT NULL`（受控动作枚举编码）
    - `authorization_level TEXT NOT NULL`（`'L0' | 'L1' | 'L2' | 'L3'`，**由后端按 `action_code` 强制派生**）
    - `initiator_kind TEXT NOT NULL`（本底座强制 `'agent'`）
    - `status TEXT NOT NULL DEFAULT 'pending'`（`'pending' | 'approved' | 'rejected' | 'expired'`）
    - `target_ids_json TEXT NOT NULL DEFAULT '[]'`（受影响对象 ID 数组 JSON，不存储整表分录/报表明细）
    - `summary_json TEXT NOT NULL DEFAULT '{}'`（精简前后对比/张数/合计金额摘要 JSON）
    - `evidence_refs_json TEXT NOT NULL DEFAULT '[]'`（依据引用数组，如发票号+ID、流水号+ID、原件 ID）
    - `snapshot_fingerprint TEXT NOT NULL`（执行前数据源 SHA-256 指纹或受控非空指纹）
    - `allow_similar_draft INTEGER NOT NULL DEFAULT 0`（仅 L1 批准时可为 `1`，L0/L2/L3 强制为 `0`）
    - `decision_reason TEXT`（拒绝必填非空原因）
    - `rule_suggestion_status TEXT`（L1 拒绝时设为 `'pending_review'`，其余为 `NULL`）
    - `created_by TEXT NOT NULL`
    - `decided_by TEXT`
    - `decided_at TEXT`
    - `created_at TEXT NOT NULL DEFAULT (datetime('now'))`
    - `updated_at TEXT NOT NULL DEFAULT (datetime('now'))`
  - 索引：
    - `idx_approval_records_scope ON approval_records(company_id, period, status)`
    - `idx_approval_records_fingerprint ON approval_records(company_id, action_code, snapshot_fingerprint)`
- **`operation_audit_logs` 只追加/防删改触发器**：
  - 幂等创建 `CREATE TRIGGER IF NOT EXISTS trg_operation_audit_logs_no_delete BEFORE DELETE ON operation_audit_logs BEGIN SELECT RAISE(ABORT, '操作审计日志禁止删除'); END;`
  - 幂等创建 `CREATE TRIGGER IF NOT EXISTS trg_operation_audit_logs_no_update BEFORE UPDATE ON operation_audit_logs BEGIN SELECT RAISE(ABORT, '操作审计日志禁止修改'); END;`
  - 同步调整 `src-tauri/src/commands/audit_log_tests.rs` 第 56 行：原测试使用 `UPDATE operation_audit_logs SET created_at='legacy-unverified-time'` 构造旧时间夹具，改为直接 `INSERT` 构造 `legacy-unverified-time` 记录行，并新增断言验证 `DELETE` 与 `UPDATE` `operation_audit_logs` 均被触发器阻断。
- **`approval_records` 只追加与单次不可变决策触发器**：
  - `CREATE TRIGGER IF NOT EXISTS trg_approval_records_no_delete BEFORE DELETE ON approval_records BEGIN SELECT RAISE(ABORT, '审批记录禁止删除'); END;`
  - `CREATE TRIGGER IF NOT EXISTS trg_approval_records_single_decision BEFORE UPDATE ON approval_records`：仅允许 `OLD.status = 'pending'` 变更为 `'approved' | 'rejected' | 'expired'`；严格冻结 `id`、`company_id`、`period`、`period_id`、`action_code`、`authorization_level`、`initiator_kind`、`target_ids_json`、`summary_json`、`evidence_refs_json`、`snapshot_fingerprint`、`created_by`、`created_at` 任一字段不可修改；已决策（`OLD.status != 'pending'`）记录禁止一切二次更新。

#### 2. 四级授权动作定级表与审批命令（`src-tauri/src/commands/approvals.rs` + `lib.rs` + `auth.rs`）
- **单源静态动作定级表（Rust 权威定级）**：
  - **L0（只读与本地日常导出，自动执行，不可设为审批或 always-allow）**：
    - `query_invoices`（查发票）
    - `query_bank_transactions`（查银行流水）
    - `query_ledgers_and_reports`（查账簿与报表）
    - `export_local_report`（本地 Excel/PDF 导出；**确认移出 L3**）
  - **L1（可逆草稿/建议，待复核，支持 `allow_similar_draft`）**：
    - `suggest_voucher_draft`（生成凭证建议草稿）
    - `suggest_invoice_bank_matching`（生成发票-流水匹配建议）
  - **L2（入账/冲销/恢复/结账，强制每次审批，禁止 `allow_similar_draft`，仅允许同账套同期间批量）**：
    - `approve_voucher`（凭证审核/过账语义）
    - `reverse_approve_voucher`（凭证反审核）
    - `reverse_voucher`（红字冲销）
    - `restore_voucher`（回收站恢复）
    - `close_period`（单账套期末结账）
    - `reopen_period`（单账套反结账）
    - `agency_batch_close_period`（机构批量结账）
  - **L3（对外/不可逆强审批，强制二次确认，类型层与后端双层彻底无 `always_allow` 分支）**：
    - `submit_tax_declaration`（报税正式对外提交）
    - `permanent_delete_voucher`（永久删除凭证）
    - `delete_company_vouchers`（整账套删除凭证）
    - `deliver_external_report`（对外发送交付报表——远期策略占位，本单不实现伪造外发）
- **新增并注册 4 个 Tauri 命令（同步修改 `src-tauri/src/lib.rs` `generate_handler!`，注册总数 `354 -> 358`）**：
  1. `get_agent_action_policies`：返回完整 L0–L3 定级元数据列表。
  2. `get_approval_records`：按 `company_id`（必填）+ 可选 `period` / `status` / `action_code` 查询审批记录，按账套访问边界隔离。
  3. `create_approval_record`：创建待审批记录（强制校验活跃未删除 `company_id`、`accounting_periods` 中存在且匹配 `YYYY-MM` 的 `period_id`、由后端强制计算 `authorization_level` 与 `initiator_kind = 'agent'`、`allow_similar_draft = 0`、非空 `snapshot_fingerprint` 与合法 JSON 载荷；L0 动作禁止创建待审批记录；并校验创建者对目标业务资源的写/操作权限及账套作用域）。
  4. `decide_approval_record`：
     - 权限与上下文：`authenticated_actor(pool, &auth_token)` 推导 `decided_by`；严格校验 `company_ids` 访问权限与目标业务资源 `approve`（或高危 `delete`）权限；
     - 强制携带 `expected_company_id`、`expected_period`、`expected_snapshot_fingerprint`，任一与库内原记录不一致立刻报错拒绝（防串账套、串期间或快照过期批准）；
     - 状态校验：仅 `pending` 记录可决策为 `approved` / `rejected`；
     - 四级约束：**当 `authorization_level != "L1"` 时，若传入 `allow_similar_draft == true`（尤其是 L3/L2），后端直接拒绝并报错**；
     - 拒绝留痕：`decision == "rejected"` 必须提供非空 `decision_reason`；若为 L1 拒绝，写入 `rule_suggestion_status = "pending_review"` 且**绝对不修改 `matching_rules`**；
     - 审计联写：同一数据库事务内写入 `operation_audit_logs`（`object_ref = approval_record.id`，`result = 'success'`，包含 `action_code`、`authorization_level`、`snapshot_fingerprint`、`decision_reason`）。
- **权限映射对齐（`src-tauri/src/commands/auth.rs`）**：
  - 在 `command_permission` 中显式映射上述 4 个新命令（`get_agent_action_policies` / `get_approval_records` -> `settings:view`；`create_approval_record` -> `vouchers:create` 且在命令内部按 `action_code` 复核对应资源权限；`decide_approval_record` -> `vouchers:approve` 且在命令内部按 `action_code` 复核对应资源审批/删除权限）。
  - 更新 `auth.rs` 单测中 `commands.len()` 期望值（由 `354` 更新为 `358`）并新增 4 命令策略断言。

#### 3. 前端类型层与 API 模块（`src/lib/approvalPolicy.ts`、`src/lib/api/approvals.ts`、`src/lib/api.ts`、`src/lib/tauri.ts`）
- `src/lib/approvalPolicy.ts`：
  - 定义 `ApprovalLevel = 'L0' | 'L1' | 'L2' | 'L3'`、`AgentActionCode`、`AgentActionPolicy`、`ApprovalRecord` 与受判别联合类型约束的 `DecideApprovalInput`——通过 TS discriminated union 保证当 `authorizationLevel === 'L3'` 或 `'L2'` 时**类型层面不存在 `allowSimilarDraft: true` 分支**（例如 `allowSimilarDraft?: false`），L1 批准方允许 `allowSimilarDraft?: boolean`。
  - 导出运行时校验与一致性比对纯函数（定级查询、快照与上下文比对 `assertApprovalContextMatches`、本地导出非 L3 判定、拒绝原因校验），供后续 P3-C/P3-D 复用。
- `src/lib/api/approvals.ts` 与 `src/lib/api.ts`：
  - 导出 `approvalsApi`（`getPolicies`、`getRecords`、`createRecord`、`decideRecord`）并统一通过 `src/lib/api.ts` re-export。
  - 确保上述 4 个 `invoke` 命令被 `src/lib/api/approvals.ts` 正常调用；在 `scripts/verify-live-module-data.mjs` 中核对这 4 个新命令自动纳入 `frontendInvokeCommands` 与 `registeredRustCommands`（358/358 双向 0 差异）且保持 `verify:source-reachability` 100% 可达（请确保 `src/lib/approvalPolicy.ts` 与 `src/lib/api/approvals.ts` 在 `src/` 静态可达图内，避免出现 `unreachable` 文件）。
- `src/lib/tauri.ts`：
  - 在浏览器预览分支补充上述 4 个命令的一致兜底实现，保证相同四级拒绝、L3 无 `allowSimilarDraft`、单次决策不可变及上下文不一致阻断语义。

### 1.4 业务边界与数据契约
- **Tauri / SQLite 涉及变更**：新增 `approval_records` 表、审计与审批防删改触发器、4 个审批策略与记录命令；不改既有业务命令入参与执行链路。
- **浏览器预览兜底**：经 `src/lib/tauri.ts` 提供独立作用域与防伪造一致行为；不读写生产用户库。
- **真实业务边界**：本单仅建审批内核与审计保护，P3-C 上线前不影响现有所有页面（包括报税、凭证、结账、导出）的人工点击行为。

### 1.5 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- **特别提醒 `verify:source-reachability`**：新创建的 `src/lib/approvalPolicy.ts` 与 `src/lib/api/approvals.ts` 必须被 `src/lib/api.ts`（已被 `src/main.tsx` 导入链覆盖）静态导出/引用，否则 `verify:source-reachability` 会报告 `unreachable`；同时 `dist/bundle-report.json` 中新增 `app-api-approvals` 块须严格 `< 500,000 bytes`。
- 严禁修改既有 Playwright 测试通过的页面 DOM 或 `chunkSizeWarningLimit`。

### 1.6 Codex 必须执行的验收命令
- [ ] `cd src-tauri && cargo check`
- [ ] `cd src-tauri && cargo test`
- [ ] `npm run build`
- [ ] `npm test`（含新增 `tests/approval-levels.test.mjs` 与既有全套测试）
- [ ] `npm run verify:bundle-size`
- [ ] `npm run verify:modules && npm run verify:source-reachability && npm run verify:live-module-data`
- [ ] `npm run verify:audit-log`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

### 2.1 状态与范围

- **回填日期**：2026-12-14（Asia/Shanghai）。基线 `d9e2408a054529bbf271d144ac01d26b7c664d86`，未执行 commit / push。
- **结论：审批底座已实现，但验收未全绿。** Section 1.6 的 9 项命令均已实跑，8 项通过；`cargo test` 有 3 项账套永久删除兼容失败。用户已明确选择「本单保持范围，记录删除流程冲突，后续专单处理」。不能将该决定表述为测试通过。
- 未改动任何 `src/pages/`、`src/components/`、`App.tsx`、导航、路由或既有凭证/结账/报税/导出命令；未改动 `companies.rs` 或三个失败测试，没有绕过触发器、删除测试或放宽断言。

### 2.2 修改 / 新增文件

| 类别 | 文件 |
| :--- | :--- |
| Rust 审批实现与测试（新增） | `src-tauri/src/commands/approvals.rs`、`src-tauri/src/commands/approvals_tests.rs` |
| Schema / 注册 / 权限 / 审计夹具 | `src-tauri/src/db.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/commands.rs`、`src-tauri/src/commands/auth.rs`、`src-tauri/src/commands/audit_log_tests.rs` |
| 单源动作数据与类型 / 预览 / API（新增） | `src/lib/agentActionPolicies.json`、`src/lib/approvalPolicy.ts`、`src/lib/approvalPreview.ts`、`src/lib/api/approvals.ts` |
| API 门面与浏览器调用桥 | `src/lib/api.ts`、`src/lib/tauri.ts` |
| 测试与包体守门 | `tests/approval-levels.test.mjs`（新增）、`tests/api-bundle-boundaries.test.mjs`、`scripts/verify-bundle-size.mjs` |
| 审计脚本定位修复 | `scripts/verify-audit-log.mjs`：仅两处账套按钮选择器从旧 `A/B | …` 对齐当前 `A/B · …`；业务、AA、溢出、导出及隔离断言均保留 |
| 本回执 | 本工单 Section 2；Section 1 / Section 3 未改动 |

### 2.3 核心实现

- **Schema 与不可变保护**：幂等创建精简 `approval_records` 表、两个索引、状态/JSON/期间/拒绝原因/同类草稿标记约束；强制 agent 发起及单次决策。审计表禁止 DELETE / UPDATE，审批表禁止 DELETE，UPDATE 仅允许 pending 到 approved / rejected / expired 且冻结全部 13 个快照字段。另各加一个 BEFORE INSERT 同 ID 防覆盖触发器，封堵 `INSERT OR REPLACE` 绕过单纯删除保护的路径，共 6 个触发器。旧库升级及二次打开测试验证原审计时间、审批记录与触发器均保留。
- **单源定级**：17 个动作仅维护于 `agentActionPolicies.json`；Rust `include_str!` 与 TypeScript raw import 共享，不维护两套等级映射。L0/L1/L2/L3 分别 4/2/7/4 项；本地导出维持 L0 且不能创建审批，对外发送只保留 L3 策略占位，不产生外发行为。
- **权限与事务**：注册 4 命令并显式映射 settings:view / vouchers:create / vouchers:approve；命令内再检查当前会话、数据库实际角色权限、非管理员账套分配及动作资源权限，创建与决策都复核同账套同期间对象。级别和 agent 身份由后端派生，操作人由 `authenticated_actor` 推导。预期账套、期间、指纹必须与不可变记录完全一致。决策及成功审计使用同一 `BEGIN IMMEDIATE` 事务；包含提交前回读/权限复核、审计失败回滚与并发仅一次成功测试。
- **四级约束**：L2/L3 在类型和运行时均禁止同类草稿放行；L3 批准须 `second_confirmation=true`，不存在 `always_allow` 分支。L1 拒绝保留必填原因并标记 pending_review；测试中现行 matching_rules 条件、动作与启用状态保持原样。全部 13 个非 L0 动作的审批测试确认并未实际审核/删除凭证、关闭期间或提交申报。
- **前端与预览**：门面导出 approvalsApi，四个 invoke 与后端对齐；提供精简载荷校验、定级核对、上下文比对、拒绝原因校验及受判别联合约束的决策类型。预览通过相同策略校验，审批与审计在同一预览文档内一次写入并回读，写入或权限复核失败时恢复原文档。共享预览加载器仅增加 approvalRecords 原样保留，避免普通业务保存丢失审批历史，损坏内容不会被悄悄重置为空。
- **守门**：增加实际 TypeScript 编译负例、前端运行时/存储故障测试、Rust 触发器/角色权限/跨账套期间/并发/旧库迁移测试。包体守门新增 app-api-approvals 存在且严格小于 500,000 bytes 的断言；没有放宽现有门禁。

### 2.4 最后一次改码后的实跑结果

最终重跑时间：**2026-12-14 20:55:05 至 21:01:43（Asia/Shanghai）**。原始日志、执行状态和源码 SHA-256 清单位于 `output/verification/2026-12-14-p3b-approval-core-and-immutable-audit/final/`；`results.json` 的 `sourceUnchanged=true`，确认整轮执行期间实现/测试/脚本源码未变化。首轮失败记录另保留于同级 `attempt-1/`。

| 命令 | 退出码 | 原始结果 / 关键摘要 | 日志 |
| :--- | ---: | :--- | :--- |
| `cd src-tauri && cargo check` | 0 | `Finished dev profile` | `cargo-check.log` |
| `cd src-tauri && cargo test` | **101** | **483 passed; 3 failed; 2 ignored**；新审批专项 8 项与审计读取/防篡改单测均通过；2 项原有 release-performance 测试按默认声明 ignored，本单未运行专门性能门禁 | `cargo-test.log` |
| `npm run build` | 0 | TypeScript 与 Vite 构建通过 | `build.log` |
| `npm test` | 0 | **688 tests; 688 pass; 0 fail; 0 skipped**，包含新增 9 项审批前端测试 | `test.log` |
| `npm run verify:bundle-size` | 0 | 自有块 123 个，最大 313,806 bytes；app-api-approvals **9,530 bytes**，按需 approvalPreview 4,561 bytes，均严格小于 500,000 bytes | `bundle-size.log` / `dist/bundle-report.json` |
| `npm run verify:modules` | 0 | 107 业务路由均为专用实现；主侧栏 25；总路由 137 | `modules.log` |
| `npm run verify:source-reachability` | 0 | **273 sourceFiles / 273 reachableFiles / 0 unreachable** | `source-reachability.log` |
| `npm run verify:live-module-data` | 0 | **358 frontendInvokeCommands / 358 registeredRustCommands / 358 attributedRustCommands**；双向调用差异及注册/属性差异全部 0 | `live-module-data.log` |
| `npm run verify:audit-log` | 0 | **42 scenes / 225 history / 1 xlsxDownloads**；真实 native handlers、只读详情、脱敏导出、跨账套隔离、失败不伪装空结果均通过；externalRequests=0 | `audit-log.log` |

- **额外浏览器 API 实测**：隔离 Chromium context 经真实 `src/lib/api.ts -> tauri.ts -> approvalPreview` 调用 4 命令，验证 17 动作、普通合同保存后审批历史保留、L0 拒绝创建、L1 批准、L3 二次确认及禁止放行、单次决策、指纹不符拒绝、账套分配/权限撤销/登出拒绝；3 条审批与 5 条审批审计一致保存，运行时错误 0。记录：`final/browser-preview.json`；复跑脚本为同级上层 `browser-preview.mjs`（仅输出目录验证产物，不参与业务源码）。
- **边界核验**：`final/boundaries.json` 中页面/组件/路由和既有凭证/期间/申报/导出命令改动列表为空；审批核心无 matching_rules 写入。`git diff --check` 通过。Section 1 SHA-256 保持 `3d999104cf3cf19d28e992237b3131d827b698ed0ded824a1a49e0ce08dac4d5`。
- **既有构建告警保留**：上游独立 pdfjs-vendor 为 556,947 bytes，仍有超过 500 kB 的第三方块提示；所有应用自有块均满足原预算，未改 chunkSizeWarningLimit、PDF 懒加载或离线资源。
- 本单不涉及 UI / 路由 / 表格样式变更，未额外跑 route-content / routes / accessibility；必跑的审计专项自身仍执行全部 AA、溢出与暗色大面积亮底检查。

### 2.5 已确认阻塞与 P3-C / P3-D 集成边界

**须后续专单解决的真实冲突（用户已确认保持本单范围）**：

`companies.rs::permanently_delete_company_record` 动态发现所有 company_id 表并删除全部行，再删除 companies 主记录。现在它试图删除 operation_audit_logs（或存在记录时的 approval_records）会被必需的触发器拒绝；该账套的删除事务不能提交。`cleanup_expired_companies` 复用同一函数，30 天到期彻底清理同样受影响。即使仅跳过两个证据表，company_id / period_id 外键保留问题仍须设计明确，不能通过去掉触发器或关闭约束处理。

最终 `cargo test` 的 3 个失败均为 `(code: 1811) 操作审计日志禁止删除`：

1. `commands::attachment_originals_tests::attachment_company_purge_clears_only_its_content_links_and_metadata`
2. `commands::currency_revaluation_managed_tests::managed_revaluation_company_purge_clears_circular_links_without_touching_other_company`
3. `commands::currency_valuation_tests::deleting_a_company_removes_its_attribution_children_without_touching_other_companies`

后续应先由 Antigravity / 产品确定「账套永久删除与不可变证据保留」的产品及引用策略，再专单修复清理流程与相应验收。本单没有把失败测试改为期待失败，也没有更改任何人工业务命令。

**后续集成注意**：

- P3-B 决策只保存审批结果，不等于实际业务执行许可已被消费；当前 expected fingerprint 对比的是不可变审批快照。P3-C 执行前仍须从真实业务源重建指纹、核对状态与范围，并实现适用于智能体的执行契约，不得仅凭 approved 字段直接执行或拦截现有人工操作。
- 浏览器是开发预览，不读写生产 SQLite；非管理员预览会话若没有明确 companyIds 分配则保守拒绝，不把“当前选中账套”视为授权。该属性目前不由预览登录服务权威下发，后续需服务契约配套。
- SQLite 触发器保护适用于通过数据库正常 DML 访问的全部角色，不声称抵抗拥有本机数据库文件/DDL 控制权的用户；浏览器本地存储亦不具备对开发者工具直接篡改的防御能力。

---

## Section 3：设计总揽与工程验收（由 Antigravity 填写）

- **验收结论**：`验收通过（经 P3-B2 闭环解决 3 项账套永久删除触发器冲突，全量 cargo test 491/491 通过）`（2026-12-14）
- **核验要点 / 退回修改项**：
  - **底座实现核验（通过）**：
    - `src/lib/agentActionPolicies.json` 作为前后端单源动作定级表（Rust `include_str!` + TS raw import），完整覆盖 17 项动作（L0=4 含本地日常导出、L1=2、L2=7、L3=4），零双端漂移风险。
    - `src-tauri/src/db.rs` 新增精简快照表 `approval_records` 与 6 个 SQLite 触发器（含 `BEFORE INSERT` 防 `INSERT OR REPLACE` 覆盖、审计禁删改、审批禁删与单次决策冻结 13 个快照字段）。
    - `src-tauri/src/commands/approvals.rs` 与 `auth.rs` 注册并显式映射 4 个新命令（总数 `354 -> 358`），强制后端派生等级与 `initiator_kind='agent'`，L2/L3 禁用 `allow_similar_draft`、L3 强二次确认、L1 拒绝标 `pending_review` 不改 `matching_rules`；未触碰任何前端页面 UI 或既有人工业务命令，未私自 commit/push。
  - **独立复跑核验**：
    - Antigravity 独立复跑通过：`cargo test --lib approvals`（8/8）、`cargo test --lib audit_log`（1/1）、`npm run build`（exit 0）、`npm test`（688/688，含 TS 编译负例与运行时测试）、`npm run verify:bundle-size`（123 应用块 `< 500 kB`，`app-api-approvals` `9,530 bytes`）、`npm run verify:modules`（137 路由 / 107 专属 / 25 侧栏）、`npm run verify:source-reachability`（273/273）、`npm run verify:live-module-data`（358/358 0 差异）；Codex `verify:audit-log`（42 场景）退出码 0。
  - **真实阻塞与后续专单**：
    - `cd src-tauri && cargo test` 退出码 101（483 passed / **3 failed** / 2 ignored），3 项失败均源于 `companies.rs::permanently_delete_company_record` 动态删除全部含 `company_id` 的表时撞上新建的 `trg_operation_audit_logs_no_delete` 触发器（且两张证据表存在 `FOREIGN KEY (company_id) REFERENCES companies(id)`）。
    - 不建议在 `cargo test` 红灯状态下直接 `git commit`；需先由用户拍板「账套永久删除与不可变证据保留策略」（推荐方案 A：证据表与 `companies` 解耦去外键 + 账套永久删除跳过证据表并留痕），开专单 **P3-B2** 拉绿全量 `cargo test` 后再合并提交存档。
