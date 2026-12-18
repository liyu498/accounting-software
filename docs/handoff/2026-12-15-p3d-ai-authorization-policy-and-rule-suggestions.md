# P3-D 工单：AI 动作授权策略与拒绝沉淀待确认规则（Phase-3 收官）

> Branch: `codex/release-1.0.0-readiness`  
> Base Commit: `dc06dfd` (P3-C已提交并推送 GitHub)  
> Owner: Antigravity（设计总览与验收） -> Codex（代码实现与验证）

---

## Section 1：工程任务说明（Antigravity 下发）

### 1.1 目标与背景
Phase-3 前三张工单已完成审批策略契约与账套保留规则（P3-A）、高危业务接口事务与凭证/结账审批闭环（P3-B）、以及 L2/L3 审批抽屉/二次确认弹窗与代理记账单户结账选中修复（P3-C）。  
本工单 **P3-D** 作为 Phase-3 收官工单，将 AI/智能体四级授权清单（L0/L1/L2/L3）落到设置页可管理界面，并把 L1「允许同类草稿自动执行」持久化策略与 L1「拒绝原因沉淀 -> 待人工确认 AI 规则建议」闭环打通：

1. **权限与安全页 (`/settings/roles`) 新增「AI 动作授权」子标签页**（支持 `?tab=agent-policies`），只读展示从单一权威清单（`agentActionPolicies`，17 个动作）分组的 L0/L1/L2/L3，仅允许对 **L1 动作** 开关「允许同类草稿自动执行」，L0 明确标示含 `export_local_report`（日常本地 Excel/PDF 导出自动执行并写审计，不弹窗），L2/L3 严格锁定不可关闭二次确认。
2. **SQLite 新增 `agent_l1_auto_allow_policies` 表 + 2 个 Tauri 命令 + 浏览器预览态存储同步**，总命令数由 `358` 增至 `360`，并同步扩展 `decide_approval_record`：当对 L1 记录勾选「允许同类草稿」审批通过时，在同一数据库事务中持久化对应 `(company_id, action_code)` 的自动放行开关。
3. **AI 规则配置页 (`/ai/rules`，仅 `MatchingRuleWorkspace` 的 `variant === 'training'` 作用域) 新增「AI 规则建议与 L1 自动放行」面板**：展示当前账套已开启的 L1 自动放行开关摘要（点击跳转 `/settings/roles?tab=agent-policies`），以及最近被拒绝的 L1 审批记录（`rule_suggestion_status = 'pending_review'` 且存在 `decision_reason`）；点击「据此起草 AI 规则」**仅预填并打开现有规则编辑弹窗（且强制 `isEnabled = false` 草稿状态）**，**绝不自动改写或自动启用线上生效的 `matching_rules`**。

---

### 1.2 绝对不可违背的约束（Hard Guardrails）
1. **L2 / L3 绝对不可降级关闭**：
   - 前端 UI 不得为任何 L2 或 L3 动作渲染开关（checkbox / switch / toggle），只能展示锁定说明（L2：每次必须审核；L3：每次需人工二次确认）。
   - 后端 `set_agent_l1_auto_allow_policy` **必须校验** `action_code` 在 `['suggest_voucher_draft', 'suggest_invoice_bank_matching']`（或 `policy.authorization_level == "L1"`），若传入 L0 / L2 / L3 动作必须直接返回错误，禁止写入 `agent_l1_auto_allow_policies`。
2. **仅约束 AI / 智能体动作（`initiator_kind = 'agent'`），不干扰人工常规操作**：
   - 人工点击导出、审核凭证、结账、反结账、归档仍走原有权限校验与直接执行路径；L0 包含 `export_local_report`（日常本地导出 Excel/PDF），不进入 L3 弹窗。
3. **拒绝理由绝不自动修改或自动启用 AI 规则**：
   - `AiL1RuleSuggestionsPanel` 点击「据此起草 AI 规则」时，只能调用 `MatchingRuleWorkspace` 现有的规则编辑草稿弹窗并预填关键词/摘要/备注（强制 `isEnabled: false`），必须由会计人工检查确认后点击保存才进入规则库。
4. **作用域精准隔离**：
   - `MatchingRuleWorkspace` 共被 5 个路由使用（`invoice` / `bill` / `cash` / `equity` / `training`）。P3-D 面板**只能**在 `variant === 'training'`（即 `/ai/rules` 的 `AiTrainingRulesWorkspace`）渲染，其余 4 个台账规则页保持零侵入，不得破坏其导出/表头/测试契约。
   - `RoleManager`（`/settings/roles`）原有 `roles`（角色权限矩阵）与 `users`（操作员与账套分配）两个 Tab 的文本、表单控件、密码显隐和既有测试契约（`tests/password-visibility.test.mjs`、`tests/project-contracts.test.mjs`、`tests/operational-pagination.test.mjs`）必须原样保留。
5. **Visual & Design System 护栏**：
   - 严格遵守 `docs/design-system.md` Tokens（深海青 `#145369`、深色画布 `#0b0f14`~`#18202a`、语义色 rose / amber / emerald、禁止主题容器使用 `transition-colors`）。
   - 新增文件若引入非豁免视觉类名或颜色，须符合 `tests/design-system-guard.test.mjs` 规则（不得放宽或删除已有检查）。

---

### 1.3 详细设计与改造范围

#### A. 数据库 Schema 与账套硬删除兼容
- **文件**：
  - `src-tauri/src/db.rs`
  - `src-tauri/src/commands/company.rs`（如需同步清理配置表）
- **要求**：
  1. 在 `src-tauri/src/db.rs` 初始化迁移中新增表：
     ```sql
     CREATE TABLE IF NOT EXISTS agent_l1_auto_allow_policies (
         company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
         action_code TEXT NOT NULL CHECK(action_code IN ('suggest_voucher_draft', 'suggest_invoice_bank_matching')),
         enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)),
         updated_by TEXT NOT NULL,
         updated_at TEXT NOT NULL DEFAULT (datetime('now')),
         PRIMARY KEY (company_id, action_code)
     );
     ```
  2. 注意区别于不可变证据表（`operation_audit_logs`、`approval_records` 无外键、硬删除账套时保留证据）：`agent_l1_auto_allow_policies` 属于可变的账套配置表，保留 `REFERENCES companies(id)`，若 `permanent_delete_company` 手动删表，需确保在删除 `companies` 前先清理 `agent_l1_auto_allow_policies`（或依赖一致策略），同时**不得破坏** `company_evidence_retention_tests.rs` 对 `approval_records` 与 `operation_audit_logs` 证据保留的断言。

#### B. Rust 后端命令与权限注册
- **文件**：
  - `src-tauri/src/commands/approvals.rs`
  - `src-tauri/src/commands/auth.rs`
  - `src-tauri/src/lib.rs`
- **要求**：
  1. 在 `approvals.rs` 定义结构体与输入类型：
     - `AgentL1AutoAllowPolicy { company_id: String, action_code: String, enabled: bool, updated_by: Option<String>, updated_at: Option<String> }`（`#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]`）
     - `SetAgentL1AutoAllowInput { company_id: String, action_code: String, enabled: bool }`
  2. 新增 Tauri 命令 `get_agent_l1_auto_allow_policies(company_id: String, auth_token: String, db: State<'_, Database>) -> Result<Vec<AgentL1AutoAllowPolicy>, String>`：
     - 校验 `company_id` 非空，校验账套存在且 `is_active = 1 AND is_deleted = 0`。
     - 权限校验：`authorized(&mut c, &auth_token, Some(&company_id), "settings", "view").await?`。
     - 基于单一权威 L1 列表（`policies().iter().filter(|p| p.authorization_level == "L1")`）左连接/合并 `agent_l1_auto_allow_policies` 已有行，始终返回完整的 2 条 L1 策略（未配置过时默认 `enabled: false, updated_by: None, updated_at: None`）。
  3. 新增 Tauri 命令 `set_agent_l1_auto_allow_policy(input: SetAgentL1AutoAllowInput, auth_token: String, db: State<'_, Database>) -> Result<AgentL1AutoAllowPolicy, String>`：
     - 校验 `input.action_code` 必须属于 L1（先查 `policy(&input.action_code)?`，若 `p.authorization_level != "L1"` 返回明确中文错误，如 `"仅 L1 动作支持配置同类草稿自动放行，L0/L2/L3 策略不可更改"`）。
     - 校验账套存在且启用且当前操作人有权访问该账套，权限要求 `authorized(&mut tx, &auth_token, Some(&input.company_id), "settings", "edit").await?`。
     - 在 `BEGIN IMMEDIATE` 事务中 `INSERT INTO agent_l1_auto_allow_policies (...) ON CONFLICT(company_id, action_code) DO UPDATE SET enabled=excluded.enabled, updated_by=excluded.updated_by, updated_at=datetime('now')`，并在**同一事务**写入 `operation_audit_logs`（`module_name = '智能体授权'`, `action = '更新 L1 自动放行策略'`, `object_ref = format!("{}:{}", input.company_id, input.action_code)`, `risk_level = 'medium'`, `result = 'success'`, `detail` 记录 `action_code` 与 `enabled`）。
  4. **事务同步 `decide_approval_record`**：
     - 当 L1 审批 `decision == "approved"` 且 `allow_similar_draft == true` 时，在同一 `BEGIN IMMEDIATE` 事务内顺带 `UPSERT` `agent_l1_auto_allow_policies` 将 `(company_id, action_code)` 设为 `enabled = 1`（`updated_by = actor`），确保「在审批抽屉勾选允许同类草稿」与「在权限页管理开关」状态完全一致；注意避免破坏现有 P3-A/B/C 的审批测试断言（比如审批本身的 `operation_audit_logs` 记录保持不变）。
  5. 在 `src-tauri/src/lib.rs` 的 `generate_handler!` 注册这两个命令，并在 `src-tauri/src/commands/auth.rs`（`PERMISSION_MATRIX` / 命令列表）登记：
     - `("get_agent_l1_auto_allow_policies", "settings", "view")`
     - `("set_agent_l1_auto_allow_policy", "settings", "edit")`
     使 `auth_tests` 与全量命令清单校验通过（注册命令总数：`358 -> 360`）。

#### C. 前端策略模型、API 客户端与浏览器预览同步
- **文件**：
  - `src/lib/approvalPolicy.ts`
  - `src/lib/api/approvals.ts`
  - `src/lib/api.ts`（确认 `approvalsApi` 导出无需改动或完整暴露）
  - `src/lib/approvalPreview.ts`
  - `src/lib/tauri.ts`
- **要求**：
  1. `src/lib/approvalPolicy.ts`：
     - 新增类型：
       ```ts
       export type L1AgentActionCode = 'suggest_voucher_draft' | 'suggest_invoice_bank_matching'
       export interface AgentL1AutoAllowPolicy {
         companyId: string
         actionCode: L1AgentActionCode
         enabled: boolean
         updatedBy: string | null
         updatedAt: string | null
       }
       export interface SetAgentL1AutoAllowInput {
         companyId: string
         actionCode: L1AgentActionCode
         enabled: boolean
       }
       ```
     - 新增转换与校验辅助：`mapAgentL1AutoAllowPolicy(raw)`、`isL1AgentActionCode(code)`、`L1_AGENT_ACTION_CODES`。
  2. `src/lib/api/approvals.ts`：
     - `approvalsApi` 新增：
       - `getL1AutoAllowPolicies: (companyId: string) => Promise<ApiResponse<AgentL1AutoAllowPolicy[]>>`
       - `setL1AutoAllowPolicy: (input: SetAgentL1AutoAllowInput) => Promise<ApiResponse<AgentL1AutoAllowPolicy>>`
       - 注意参数序列化与 Rust 侧一致（`{ companyId }`；`{ input: { company_id, action_code, enabled } }`）。
  3. `src/lib/approvalPreview.ts` & `src/lib/tauri.ts`：
     - 在 `approvalPreview` 中支持 `get_agent_l1_auto_allow_policies`（`settings:view`）与 `set_agent_l1_auto_allow_policy`（`settings:edit`，仅限 L1；在 `previewAuditDocument` 中维护 `agentL1Policies`，并同步在 `decide_approval_record` 审批通过且 `allow_similar_draft === true` 时更新 `agentL1Policies`）。
     - 在 `src/lib/tauri.ts` 的命令白名单中加入这两个命令，委托给 `approvalPreview`，保证纯浏览器预览 / Playwright E2E 脚本也能完整测试读写持久化与权限拦截。

#### D. 权限与安全页 (`/settings/roles`) 新增「AI 动作授权」Tab
- **文件**：
  - `src/pages/settings/RoleManager.tsx`
  - `src/components/operations/AgentAuthorizationPolicyPanel.tsx`（新建）
- **要求**：
  1. `RoleManager.tsx` 扩展 `activeTab`: `'roles' | 'users' | 'agent-policies'`，读取并响应 URL 查询参数 `?tab=agent-policies`（例如从 `/ai/rules` 跳转过来时直接定位到「AI 动作授权」Tab）。
  2. 新增第 3 个 Tab 按钮：`AI 动作授权`；切到该 Tab 时渲染 `<AgentAuthorizationPolicyPanel canEdit={hasPermission('settings', 'edit')} />`（使用既有权限判定模式）。
  3. `AgentAuthorizationPolicyPanel.tsx` 展示设计：
     - 若当前未选中活动账套，展示明确提示（引导先选择活动账套）；若当前有活动账套，展示当前账套名称与期间上下文。
     - 调用 `approvalsApi.getPolicies()` 与 `approvalsApi.getL1AutoAllowPolicies(companyId)` 加载 17 个官方动作与当前账套 L1 开关状态。
     - 按 `L0`、`L1`、`L2`、`L3` 分为 4 个清晰分层分组卡片：
       - **L0（自动执行 · 仅记录审计）**：只读展示全部 L0 动作，明确突出 `export_local_report`（日常本地导出 Excel/PDF 自动执行，不弹 L3 确认框），无开关。
       - **L1（先审核 · 可授权同类草稿）**：展示 2 个 L1 动作（`suggest_voucher_draft`、`suggest_invoice_bank_matching`），提供「允许同类草稿自动执行」受控开关（仅 `settings:edit` 权限可切换，切换后即时调用 `setL1AutoAllowPolicy` 并展示状态徽章及最近更新人/时间），并附带跳转到 `/ai/rules` 查看拒绝建议的入口链接。
       - **L2（每次必审 · 不可降级）**：只读展示全部 L2 动作，明确锁定标签「每次需审批确认」，**禁止出现任何开关或勾选框**。
       - **L3（高危二次确认 · 永久锁定）**：只读展示全部 L3 动作，明确锁定标签「不可关闭二次确认」，**禁止出现任何开关或勾选框**。
     - L1 开关切换成功/失败均有明确状态反馈（Toast / inline status，符合浅色与深色高对比度规范）。

#### E. AI 规则页 (`/ai/rules`) L1 规则建议与拒绝沉淀草稿闭环
- **文件**：
  - `src/pages/operations/MatchingRuleWorkspace.tsx`
  - `src/components/operations/AiL1RuleSuggestionsPanel.tsx`（新建）
- **要求**：
  1. **仅当 `variant === 'training'` 时**，在 `MatchingRuleWorkspace.tsx` 主表格上方（或独立紧凑折叠/卡片区）渲染 `<AiL1RuleSuggestionsPanel />`。其余 4 个台账规则页不得渲染该面板。
  2. `AiL1RuleSuggestionsPanel.tsx` 功能与结构：
     - **L1 自动放行摘要条**：加载 `approvalsApi.getL1AutoAllowPolicies(companyId)`，显示当前账套已启用/未启用的 L1 自动放行动作数量与名称，并提供「前往 AI 动作授权配置」链接跳转 `/settings/roles?tab=agent-policies`。
     - **被拒绝的 L1 审批建议列表**：调用 `approvalsApi.getRecords({ companyId, status: 'rejected' })`，过滤 `authorizationLevel === 'L1'` 且 `ruleSuggestionStatus === 'pending_review'` 且存在非空 `decisionReason` 的记录。
     - 每条建议展示：动作名称（如「AI 生成记账凭证草稿」）、所属期间、拒绝人、拒绝时间、拒绝理由原文（`decisionReason`）、摘要信息（从 `summary` 提取可读摘要，如摘要关键词/对方户名）以及状态标签「待人工确认」。
     - 每条建议提供 **「据此起草 AI 规则」** 按钮：点击后调用传入 `MatchingRuleWorkspace` 的回调 `onDraftRuleFromRejection(record)`。
     - **无数据时展示清晰的空状态**（说明 L1 审批拒绝并填写原因后，将汇总至此供人工起草 AI 规则）。
  3. **`MatchingRuleWorkspace.tsx` 预填草稿弹窗逻辑**：
     - 复用意有的规则编辑器弹窗，但**绝不直接调用 save/persist**：仅打开编辑弹窗并预填草稿字段：
       - `ruleName`: `[L1拒绝建议] ${actionLabel} (${period})`（或截断至合法长度）
       - `keyword`: 从 `record.summary` 提炼（若含 `keyword`/`counterparty`/`summary`/`title` 等字段则取之，否则基于 `decisionReason` 提取或留待人工补充）
       - `description` / `notes`: 明确注明来源审批单 ID、拒绝原因原文 `decisionReason` 与人工复核提示
       - `isEnabled`: **强制 `false`**（并在弹窗内给出显著提示「来源于 L1 审批拒绝，默认以禁用草稿打开，请核对后人工启用」）
     - 同时兼容 `MatchingRuleWorkspace` 的规则数据加载，确保 `scripts/verify-ai-workspaces.mjs` 和 `scripts/verify-matching-rules.mjs` 中的 mock IPC（若页面新增了 `get_agent_l1_auto_allow_policies` / `get_approval_records` 调用）**无未处理的 invoke 错误或 console error**（需同步更新这两个验证脚本的 Tauri mock，或在无数据时优雅降级而不抛出未捕获 console error）。

#### F. 验证脚本、单元测试与截图审查
- **文件**：
  - `src-tauri/src/commands/approvals_tests.rs`
  - `src-tauri/src/commands/company_evidence_retention_tests.rs`（如需同步验证）
  - `tests/approval-levels.test.mjs`
  - `tests/design-system-guard.test.mjs`
  - `scripts/verify-ai-workspaces.mjs`
  - `scripts/verify-matching-rules.mjs`
- **新增 / 更新测试要求**：
  1. **Rust 单测（`approvals_tests.rs`）**：
     - 合法读写 `get_agent_l1_auto_allow_policies`（初始默认为 false）与 `set_agent_l1_auto_allow_policy`（写入 true / false 并写入 `operation_audit_logs`）。
     - **安全负例**：向 `set_agent_l1_auto_allow_policy` 传入 L0（如 `export_local_report`）、L2（如 `audit_vouchers`）、L3（如 `close_period`）均必须失败且数据库无新增行。
     - **权限负例**：无 `settings:edit` 权限（如 `accountant` 若无该权限）或跨账套访问时必须被拒绝；仅查看权限 `settings:view` 不能修改。
     - **事务一致性**：在 `decide_approval_record` 对 L1 记录勾选 `allow_similar_draft: true` 审批通过后，`get_agent_l1_auto_allow_policies` 自动变为 `enabled: true`。
     - `auth_tests` 与命令数量/权限矩阵断言全部通过。
  2. **JS 单测（`tests/approval-levels.test.mjs`）**：
     - 测试 `approvalPreview` 对 `get_agent_l1_auto_allow_policies` 与 `set_agent_l1_auto_allow_policy` 的读写、L0/L2/L3 拒绝、以及 `decide_approval_record` `allow_similar_draft=true` 联动生效。
     - 测试 `AiL1RuleSuggestionsPanel` 草稿预填纯函数/规则构建逻辑（若有提取 helper），确保输出 `isEnabled === false` 且保留原拒绝理由。
  3. **Playwright 浏览器截图与主题验证**：
     - 产出 6 张高分辨率截图至 `output/playwright/p3d-review/`（需先确保无未处理 console error / page error）：
       1. `roles-agent-policies-light.png`（`/settings/roles?tab=agent-policies` 浅色）
       2. `roles-agent-policies-dark.png`（`/settings/roles?tab=agent-policies` 深色）
       3. `ai-rules-suggestions-light.png`（`/ai/rules` 浅色，包含 L1 自动放行摘要与至少 1 条带拒绝原因的 L1 拒绝建议）
       4. `ai-rules-suggestions-dark.png`（`/ai/rules` 深色，同上）
       5. `ai-rules-prefill-dialog-light.png`（点击「据此起草 AI 规则」后打开的预填弹窗，浅色，清晰可见 `isEnabled=false` 与原拒绝原因）
       6. `ai-rules-prefill-dialog-dark.png`（同上，深色）

---

### 1.4 交付物清单
1. 后端迁移、权限与命令：`src-tauri/src/db.rs`、`src-tauri/src/commands/approvals.rs`、`src-tauri/src/commands/auth.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/commands/company.rs`（如需）。
2. 前端策略/API/预览态：`src/lib/approvalPolicy.ts`、`src/lib/api/approvals.ts`、`src/lib/approvalPreview.ts`、`src/lib/tauri.ts`。
3. 页面与组件：`src/pages/settings/RoleManager.tsx`、`src/components/operations/AgentAuthorizationPolicyPanel.tsx`、`src/pages/operations/MatchingRuleWorkspace.tsx`、`src/components/operations/AiL1RuleSuggestionsPanel.tsx`。
4. 测试与验证更新：`src-tauri/src/commands/approvals_tests.rs`、`tests/approval-levels.test.mjs`、`tests/design-system-guard.test.mjs`、`scripts/verify-ai-workspaces.mjs`、`scripts/verify-matching-rules.mjs`。
5. 6 张视觉验证截图：`output/playwright/p3d-review/*.png`。
6. 完整回填本工单 **Section 2**（不提前勾选 Section 3）。

---

### 1.5 验收标准（Definition of Done）
- [ ] `agent_l1_auto_allow_policies` 表已创建，`get_agent_l1_auto_allow_policies` 与 `set_agent_l1_auto_allow_policy` 注册且权限矩阵对齐（命令总数 360）。
- [ ] 对非 L1 动作（L0/L2/L3）调用 `set_agent_l1_auto_allow_policy` 在 Rust 与 browser preview 均被强制拒绝。
- [ ] `RoleManager` 支持 `?tab=agent-policies` 与「AI 动作授权」Tab，L0/L1/L2/L3 分层渲染完整，仅 L1 有开关，L0 明确标示 `export_local_report`，L2/L3 绝对无开关且已有 `roles`/`users` 契约不受影响。
- [ ] `MatchingRuleWorkspace` 仅在 `variant === 'training'` 渲染 L1 自动放行摘要与拒绝沉淀建议；「据此起草 AI 规则」只预填草稿弹窗（`isEnabled = false`），不自动保存、不自动改写或启用线上规则。
- [ ] 以下 1.6 全部命令独立跑通且 zero skipped / zero failure；6 张截图全部生成并自检无文字截断/溢出/对比度缺陷。

---

### 1.6 验证命令清单（Codex 执行并逐项回填实测输出）
```bash
cd src-tauri && cargo check && cargo test --lib approvals_tests
cd src-tauri && cargo test --lib auth_tests
cd src-tauri && cargo test --lib company_evidence_retention_tests
npm run build
npm test
npm run verify:bundle-size
npm run verify:modules
npm run verify:source-reachability
npm run verify:live-module-data
npm run verify:ai-workspaces
npm run verify:matching-rules
npm run verify:route-content
npm run verify:routes
npm run verify:accessibility
npm run verify:production-routes
```

---

## Section 2：Codex 执行回填区

> Codex 完成开发与全部验证后，仅填写本节以下内容，保持 Section 1 与 Section 3 模板原样。

### 2.1 变更文件清单
- 新增文件：
  - `src/components/operations/AgentAuthorizationPolicyPanel.tsx`
  - `src/components/operations/AiL1RuleSuggestionsPanel.tsx`
- 修改文件：
  - `src-tauri/src/db.rs`
  - `src-tauri/src/commands/approvals.rs`
  - `src-tauri/src/commands/approvals_tests.rs`
  - `src-tauri/src/commands/auth.rs`
  - `src-tauri/src/commands/company_evidence_retention_tests.rs`
  - `src-tauri/src/lib.rs`
  - `src/lib/approvalPolicy.ts`
  - `src/lib/api/approvals.ts`
  - `src/lib/approvalPreview.ts`
  - `src/lib/tauri.ts`
  - `src/pages/settings/RoleManager.tsx`
  - `src/pages/operations/MatchingRuleWorkspace.tsx`
  - `src/App.tsx`：仅为既有 `/settings/roles` 别名跳转保留查询参数与 hash，修复 `?tab=agent-policies` 被原跳转丢弃；未增删路由或改变认证守卫。
  - `tests/approval-levels.test.mjs`
  - `tests/design-system-guard.test.mjs`
  - `scripts/verify-ai-workspaces.mjs`
  - `scripts/verify-matching-rules.mjs`
  - 本工单：仅回填 Section 2。

基线仍为 `dc06dfd21ed0f69fd2ddbc959233305cc87a42a7`，未暂存、提交或推送。`src/lib/api.ts` 已经重导出完整 `approvalsApi`，无需改动。实际硬删除实现在 `commands/companies.rs`，其动态发现并清理可变 `company_id` 表的逻辑已覆盖新增表，因此无需修改该文件。

### 2.2 关键实现说明
- SQLite 与 Rust 命令（命令数、权限校验、事务联动、非 L1 拦截说明）：
  - 初始化迁移以 `CREATE TABLE IF NOT EXISTS` 幂等创建 `agent_l1_auto_allow_policies`，保留账套外键与 `ON DELETE CASCADE`，动作编码和布尔值受 CHECK 约束。读取按单一权威动作表合并，始终返回完整两项，未配置时为 false 且无更新人/时间。
  - 两个新命令分别要求 `settings:view` / `settings:edit`、活动且未删除的账套及实际账套访问授权；非 L1 动作在 Rust、前端 API 与浏览器预览均拒绝。注册、权限矩阵与调用数量均为 **360/360/360**。
  - 策略设置以 `BEGIN IMMEDIATE` 同事务 UPSERT 与追加中风险审计，提交前回读并重新校验权限和活动账套。L1 批准勾选 `allow_similar_draft` 时同事务持久化策略；原审批审计结构和条数保持不变，失败或审计后篡改均回滚审批与策略。
  - 勾选同类草稿授权属于配置修改，同样要求 `settings:edit`，防止通过审批接口绕过配置权限；不勾选时不增加此要求。未修改现有人工凭证、结账、申报或导出命令，也未接入自动执行业务的调度器。
  - 浏览器预览在 `previewAuditDocument.agentL1Policies` 持久化，沿用会话/账套权限校验，并以单次文档写入同步审批、策略和审计；配额、回读或权限变化时恢复原文档。普通预览保存保留该命名空间，不把损坏配置伪装成空列表。
  - 新增 3 项 Rust 测试覆盖完整默认值/持久化、所有非 L1 拒绝、权限与跨账套负例、审计失败回滚及审批联动。证据保留夹具增加实际配置行，原有清理与证据不可变断言未放宽；手动销毁、到期清理及失败回滚 3 项全部通过。
- 权限页「AI 动作授权」与 `/ai/rules` L1 建议草稿闭环说明：
  - 权限页支持三个 Tab 与 URL 参数同步；仅 AI Tab 加载新策略，保留原角色/成员表单、分页、密码显隐及权限契约。没有 `users:view`、但具有 `settings:view` 的会话仍能直接查看 AI 策略，不能编辑开关。
  - 四组展示来自权威表的 17 个动作（L0/L1/L2/L3 为 4/2/7/4）。仅两项 L1 渲染受控开关，提供状态徽章、真实更新人/时间及成功/失败反馈；L0 强调本地导出，L2/L3 仅显示锁定说明，无开关或勾选框。未选活动账套时明确提示，不伪造数据。
  - 拒绝建议面板严格限定 `variant === 'training'`；读取当前账套策略摘要和所有期间的被拒绝 L1 `pending_review` 记录，展示原期间、决策人/时间、原因与关键词，账套/用户变化时隔离旧响应。
  - 起草通过纯函数构造草稿，强制初始 `isEnabled=false`，只打开原编辑弹窗；无关键词时保留空白供人工补充。既有模型没有独立备注列，审批 ID、拒绝原文和复核说明预填至 `actionText`，弹窗另醒目展示只读来源提醒；测试验证起草不写规则，仅显式点击保存才保存禁用规则。未自动修改 `matching_rules` 或消耗/改写不可变审批记录。
  - 两个既有浏览器专项保留全部原业务、对比度和溢出断言，新增分级开关、审批授权联动、只读权限、保存失败回读、三 Tab 切换、训练专属空态及禁用草稿覆盖。隔离浏览器显式授权 localhost 的 `local-network-access`，解决 Chromium 对 Vite HMR 的连接拒绝；mock 抛出的已处理失败逐次登记，其他 console error / page error 仍作为失败，不屏蔽未知错误。

### 2.3 验证命令与实测结果

最终顺序验收于 **2026-12-15 21:44:35 至 21:59:13（Asia/Shanghai）** 执行；以下结果全部来自最后一次改码后的实跑。所列 16 个子命令退出码均为 0，并补跑真实认证命名空间。源码冻结校验为 `sourceUnchanged: true`，`git diff --check` 通过。

原始日志与 JSON 报告目录：`output/verification/2026-12-15-p3d/final/`；`results.json` 记录逐项命令、退出码、耗时、源码哈希及截图尺寸/新鲜度/SHA-256。

| 命令 | 结果 | 关键统计 / 输出摘录 |
| --- | --- | --- |
| `cd src-tauri && cargo check && cargo test --lib approvals_tests` | 通过，均退出 0 | 编译检查通过；**11 passed / 0 failed / 0 ignored**；`cargo-check.log`、`approvals-tests.log` |
| `cd src-tauri && cargo test --lib auth_tests` | 退出 0，但为空匹配，不能算认证通过 | 原过滤器匹配 **0 tests、498 filtered out**；已补跑下行；`auth-tests.log` |
| 补充：`cd src-tauri && cargo test --lib commands::auth::tests` | 通过，退出 0 | 真实认证/命令矩阵测试 **10 passed / 0 failed / 0 ignored**；`auth-tests-actual.log` |
| `cd src-tauri && cargo test --lib company_evidence_retention_tests` | 通过，退出 0 | **3 passed / 0 failed / 0 ignored**；配置清理、证据保留及回滚均通过；`evidence-retention-tests.log` |
| `npm run build` | 通过，退出 0 | TypeScript/Vite 构建成功；既有第三方 PDF 块告警见下；`build.log` |
| `npm test` | 通过，退出 0 | **697 pass / 0 fail / 0 skipped**；`test.log` |
| `npm run verify:bundle-size` | 通过，退出 0 | 123 个应用块，最大 **319868 B**，PDF 按需加载、离线资源正常；`bundle-size.log` |
| `npm run verify:modules` | 通过，退出 0 | 137 路由、107 专属业务模块、25 核心侧栏入口；`modules.log` |
| `npm run verify:source-reachability` | 通过，退出 0 | **280/280 reachable，0 unreachable**；`source-reachability.log` |
| `npm run verify:live-module-data` | 通过，退出 0 | 前端调用/Rust 注册/注解 **360/360/360**，无遗漏或多余命令；`live-module-data.log` |
| `npm run verify:ai-workspaces` | 通过，退出 0 | **156 scenes、4 XLSX**，0 非预期 IPC、未处理错误或外部请求；`ai-workspaces.log` |
| `npm run verify:matching-rules` | 通过，退出 0 | **102 scenes、4 XLSX**，原业务场景与训练专属面板断言通过；`matching-rules.log` |
| `npm run verify:route-content` | 通过，退出 0 | 137 路由（120 canonical / 17 redirects），**0 failures**；`route-content.log` |
| `npm run verify:routes` | 通过，退出 0 | 137 路由，桌面/移动及浅/深色 **548 pages、0 failures**；`routes.log` |
| `npm run verify:accessibility` | 通过，退出 0 | 137 路由浅/深色 **274 pages、0 failures、0 contextRetries**，WCAG 2/2.1 A/AA；`accessibility.log` |
| `npm run verify:production-routes` | 通过，退出 0 | **1096 scenes、0 failures、0 externalRequests**，无源码注入或提前加载 PDF；build hash `86219329154e1ddb`；`production-routes.log` |

认证过滤器是工单命令与实际模块名不一致，未通过改名测试或放宽断言处理；实际模块 `commands::auth::tests` 的 10 项测试全部执行。以上 Rust 结果为指定专项及补充认证专项，不冒充 Rust 全量测试结果。

构建保留上游 `pdfjs-vendor` **556947 B** 的既有 >500 kB 警告；所有应用自有块均符合预算，没有调高阈值或改动离线 PDF 资源。

### 2.4 截图与自检记录
- `output/playwright/p3d-review/roles-agent-policies-light.png`: 已生成并查看，1440×900。
- `output/playwright/p3d-review/roles-agent-policies-dark.png`: 已生成并查看，1440×900。
- `output/playwright/p3d-review/ai-rules-suggestions-light.png`: 已生成并查看，1440×900。
- `output/playwright/p3d-review/ai-rules-suggestions-dark.png`: 已生成并查看，1440×900。
- `output/playwright/p3d-review/ai-rules-prefill-dialog-light.png`: 已生成并查看，1440×900。
- `output/playwright/p3d-review/ai-rules-prefill-dialog-dark.png`: 已生成并查看，1440×900。

六张均在最终验收轮次重新生成，`results.json` 的 `fresh` 全为 true。截图及对应界面通过 Axe AA 与页面/内容溢出断言，未见遮挡、截断或异常亮底；禁用草稿与原拒绝原因清晰可见。来源为实际 React/Chromium 界面和隔离 IPC 测试夹具，**不是安装版 Tauri 或用户真实账簿截图**；原生事务由上述独立 Rust/SQLite 测试验证，未向用户真实数据库写入夹具。截图数据来源和行为断言另见 `output/playwright/p3d-review/report.json`。

### 2.5 遗留风险 / 待 Antigravity 确认事项
- 本工单无已知阻塞，待 Antigravity 核对四级分组密度、L1 开关元信息、拒绝建议摘要与禁用草稿提醒的六张浅/深色截图；Section 3 未提前签收。
- `auth_tests` 空匹配已以实际命名空间补跑并如实记录；建议后续总设计维护工单命令时使用 `commands::auth::tests`。
- 备注使用既有 `actionText` 承载，没有私自新增规则表字段；起草只建立待编辑内容，仍须人工选择/核对处理目标并保存。审批记录的 `pending_review` 原证据不会被起草动作改写。
- L1 开关持久化是授权策略管理，不代表新增了自动执行业务的调度器；人工操作路径、L2 必审及 L3 二次确认保持原样。
- Section 1 SHA-256：`dc3caf9b86d5283965f82ac9d4d4f6a76892ad52abe8a750dc3d9aa58ebf1f21`；Section 3 SHA-256：`42fed8a2a4b738c5ee48688862c7f9b2129eee91343fda1d2f74750f0d978dbf`，回填前后应一致。

---

## Section 3：Antigravity 验收签收区（由 Antigravity 审查后填写）

- [x] 核对 `agent_l1_auto_allow_policies` 表、命令数量（360）、权限矩阵与非 L1 拒绝逻辑（SQLite CHECK 约束 + Rust `l1_policy` + 前端 API + 预览态三重拦截非 L1；`decide_approval_record` 勾选 `allow_similar_draft` 同事务校验 `settings:edit` 并同步策略；硬删除账套正确清理可变策略且保留不可变审批/审计证据）
- [x] 核对 `/settings/roles?tab=agent-policies` 四层展示与 L2/L3 无开关约束（`App.tsx` 别名跳转已保留 query/hash；L0/L1/L2/L3 对应 4/2/7/4 共 17 项单一权威动作；L0 明确标示 `export_local_report` 本地导出不弹 L3；仅 L1 渲染受控开关，L2/L3 严格无开关；原有 `roles`/`users` 契约零回归）
- [x] 核对 `/ai/rules` 仅在 `variant === 'training'` 展示 L1 建议，点击起草仅预填 `isEnabled=false` 草稿弹窗（`onDraftRuleFromRejection` 仅打开草稿弹窗并强制禁用态，无自动写库或启用行为）
- [x] 独立复跑 Rust/Node 单测与关键 `verify:*` 脚本均通过（`approvals_tests` 11/11、`commands::auth::tests` 10/10、`company_evidence_retention_tests` 3/3、`npm test` 697/697、`npm run build` 0 error、`verify:bundle-size` 123 块且最大应用块 319.87 kB、`verify:modules` 137/107/25、`verify:source-reachability` 280/280、`verify:live-module-data` 360/360/360；Codex `results.json` 16 项含路由/无障碍/生产路由全绿）
- [x] 目视检查 `output/playwright/p3d-review/` 6 张浅/深色截图无排版与对比度问题（`1440×900` 浅/深色双主题层级清晰、无溢出截断、禁用草稿提示醒目）
- 验收结论：**通过（Accepted，Phase-3 全线收官，2026-12-18）**
