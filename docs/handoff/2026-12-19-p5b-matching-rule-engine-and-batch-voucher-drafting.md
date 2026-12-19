# 设计与开发协作工单：P5-B 匹配规则执行引擎与批量生成草稿凭证 / AI 建议闭环

> **使用方式**：
> 1. **Antigravity（总设计）** 已填写 **Section 1**。
> 2. **Codex（工程实现）** 按规格实现，并回填 **Section 2**。
> 3. **Antigravity** 完成关口验收、目视检查截图，并填写 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-19-p5b-matching-rule-engine-and-batch-voucher-drafting`
- **所属阶段**：专项 B（Phase-5：真财税自动化与代账批处理闭环）**第二单（P5-B）**
- **前置基线**：`codex/release-1.0.0-readiness` @ `b61b93c`（`P5-A` 销项/进项发票与银行流水智能列映射批量导入已验收并推送）
- **关联模块**：销项发票（`/invoices/output`）、进项发票（`/invoices/input`）、银行流水/账单（`/bank`、`/bills`）、AI 凭证建议（`/ai/suggestions`）、匹配规则（`/settings/invoice-rules`、`/settings/bill-rules`）与审批记录（`/approvals`）
- **核心目标（一句话）**：把 `P5-A` 导入的“待复核发票”与“待匹配银行流水”以及现有的“匹配规则（`MatchingRule`）”与 `P3-D` 的 `L1` 同类草稿自动放行策略真正串起来，实现**发票批量本地复核、确定性规则执行引擎、批量生成草稿凭证（`status: 'draft'`）与推送 AI 凭证建议 / 批量建议转草稿**完整闭环。
- **明确不做（Out of Scope）**：
  - 不新增、修改或删除任何 Rust Tauri IPC 命令（复用现有命令，保持 `360 / 360 / 360` 契约零变化）；
  - 不引入新的 npm 依赖或外网请求；
  - 所有自动/批量生成的凭证**必须为 `draft`（草稿）状态**，严禁自动审核（approve）、自动过账（post）或伪造外部税局认证/查验结果；
  - 不在本单开发一键计税、银企余额调节表（`1002`）、往来核销（`1122/2202`）或 4 角色代账流水线派工（属于下一单 `P5-C`）。

### 1.2 路由、导航与入口位置（零新增路由）
- **新增 / 修改路由**：无（保持 `137` 条路由、`107` 个专用业务模块、`25` 个核心侧栏入口不变）。
- **导航归属**：不改动 `MODULE_SUB_NAV_GROUPS`、`ALL_SEARCHABLE_NAV_ITEMS` 或侧栏。
- **入口位置与现有页面改动**：
  1. `src/pages/operations/OutputInvoiceWorkspace.tsx`（`/invoices/output`）：
     - 为未关联凭证的待复核（`pending`）行提供复选框与表头全选，选中后在顶部工具栏（或表格上方紧凑批量条）显示 **`批量复核（N）`** 按钮，经 `confirmAction` 二次确认后逐条调用 `reviewOutput` 完成本地复核；
     - 在顶部工具栏新增次级操作按钮 **`规则制证`**（当 `!writable` 时禁用），基于当前已复核（`verified`）且未关联凭证（`!voucherId`）的销项发票（支持勾选子集，未勾选则作用于当前页/已加载符合条件记录）打开 `RuleBatchVoucherDialog`。
  2. `src/pages/operations/InputInvoiceWorkspace.tsx`（`/invoices/input`）：
     - 为未关联凭证的待认证/待复核（`pending`）行提供复选框与表头全选，选中后显示 **`批量复核（N）`** 按钮，经 `confirmAction` 二次确认后逐条调用 `createTaxEvent`（事件类型 `certification_review_passed`）完成**本地人工复核登记**（文案明确标注“仅本地复核，非外部税局联网认证”）；
     - 新增次级操作按钮 **`规则制证`**（作用于已复核 `verified && !voucherId` 的进项发票），打开 `RuleBatchVoucherDialog`。
  3. `src/pages/operations/BankStatementWorkspace.tsx`（同时覆盖 `/bank` 与 `/bills`）：
     - 为未关联凭证的银行流水提供复选框与 **`规则制证`** 按钮（当 `!writable` 时禁用），打开 `RuleBatchVoucherDialog`。
  4. `src/pages/operations/AiRecordWorkspace.tsx`（**仅限 `view === 'suggestions'` 视图**）：
     - 为 `confirmed && !generatedVoucherId` 且账期一致、非高风险的建议行提供复选框与 **`批量生成凭证草稿（N）`** 按钮，经 `confirmAction` 二次确认后复用 `buildAiVoucherSuggestionPrefill`（`src/lib/aiVoucherSuggestionWorkflow.js`）与 `create_voucher`（**必须传 `ai_suggestion_id` 实现原子回填关联**）逐条生成 `draft` 凭证并汇总成功/失败明细；
     - **严禁破坏既有关卡**：不得在 `<DetailDrawer>` 内添加 `<input>` / `<select>` / `<textarea>`（受 `tests/design-system-guard.test.mjs` 守卫），且完整保留 `verify-live-module-data.mjs` 的全部 8 处片段契约。

### 1.3 核心工作流引擎与弹窗交互规格

#### A. 新建纯逻辑规则匹配与分录构造引擎 `src/lib/matchingRuleExecutionWorkflow.js`（配单测 `tests/matching-rule-execution.test.mjs`）

1. **规则加载与确定性排序**：
   - 仅采用当前账套已启用规则（`is_enabled === 1`），沿用 `validateMatchingRules` 排序：**`priority DESC, name ASC (zh-CN), id ASC`**；
   - 发票场景先按 `rule_scope === 'invoice'` 评估，未命中时再回退评估 `rule_scope === 'ai_training'`；
   - 银行流水场景先按 `rule_scope === 'bill'` 评估，未命中时再回退评估 `rule_scope === 'ai_training'`。

2. **确定性条件解析语法（`condition_text` + `summary_keyword`）**：
   - 所有文本比较前统一执行 `String(v).normalize('NFKC').trim().toLowerCase()`；
   - `;` 或 `；` 表示 **AND**（全部子句必须命中）；子句内 `|` 或 `/` 表示 **OR**（任一分支命中）；
   - 支持显式字段前缀匹配（去除常见全半角冒号与成对中文引号 `“”`）：
     - `方向：` / `类型：`（银行支持 `收入`/`收款`/`贷`/`转入`/`inflow`、`支出`/`付款`/`借`/`转出`/`outflow`；发票支持 `销项`/`output`、`进项`/`input`）；
     - `对方：` / `对方包含：` / `购方：` / `销方：`（匹配往来方名称）；
     - `商品：` / `项目：`（匹配发票明细 `itemName` 拼接文本）；
     - `摘要：` / `摘要包含：` / `备注：`（匹配摘要或备注）；
     - `税率：`（支持 `13%` / `0.13` / `免税` 等数值归一化比对）；
   - 不带前缀的纯关键字在可检索聚合文本（对方 + 摘要/备注 + 票种/方向 + 明细商品名）中做子串包含匹配；
   - 若规则自带非空 `summary_keyword`，须与 `condition_text` 形成 **AND** 关系；
   - 禁止 `eval` / `new RegExp(用户输入)`，防止注入与回溯卡死。

3. **命中与冲突判定**：
   - 在最高命中的优先级（同一 `rule_scope` + 同一 `priority`）内，若多条启用规则指向**不同的** `target_account_code` 或 `voucher_template_id`（视为规则歧义），标记该记录状态为 **`ambiguous`**（失败分类 `match_ambiguous`，提示冲突规则名称，严禁静默挑第一条）；
   - 若无任何启用规则命中，标记为 **`unmatched`**（支持在弹窗内人工改选目标科目或转入 AI 建议待确认）；
   - 命中单一目标时，若规则关联了 `voucher_template_id` 且无直接 `target_account_code`，从当前账套 `voucherTemplates` 中解析非资金/非默认结算对方科目；若规则目标科目缺失、已停用或非末级（校验基准：`selectableAccountSubjects(accounts, companyId)`），标记为 **`invalid_account`**。

4. **精确分录构造（`Decimal` 分值配平，禁止硬编码缺失科目）**：
   - **银行流水（`mode: 'bank_transaction'`）**：
     - 结算科目取 `companyAccountId` 映射的 `subject_code`（校验必须为启用末级）；对方科目取命中规则（或用户弹窗内微调）的 `targetAccountCode`；不可与结算科目相同；
     - 收入（`income`）：借 银行科目 / 贷 对方科目；支出（`expense`）：借 对方科目 / 贷 银行科目；
     - 凭证日期取 `transactionDate`（必须在当前开放账期内）。
   - **销项发票（`mode: 'output_invoice'`）**：
     - 借：结算/应收科目（`totalAmount`）；
     - 贷：收入科目（规则目标科目，金额 `amount`）；
     - 贷：销项税额科目（`taxAmount > 0` 时生成）；
     - 发票金额必须满足 `amount + taxAmount === totalAmount`（精确到分）。
   - **进项发票（`mode: 'input_invoice'`）**：
     - 借：成本/费用/存货科目（规则目标科目，金额 `amount`）；
     - 借：进项税额科目（`taxAmount > 0` 时生成）；
     - 贷：结算/应付科目（`totalAmount`）；
     - 若属跨月进项票（`!invoiceDate.startsWith(periodLabel)`），生成凭证的 `voucherDate` 默认落至当前开放账期的 **`period.end_date`**（保留票据关联快照中的真实开票日期）。
   - **默认结算与税额科目智能推荐**：从 `selectableAccountSubjects` 按科目编码前缀/名称关键字智能推荐 `1122`（应收账款）、`2202`（应付账款）、`2221`（销项/进项税额）真实末级科目，若未匹配到则留空并要求用户在弹窗内通过 `VoucherAccountCombobox` 选择（**严禁硬编码不存在的科目编码**）。

5. **必填辅助核算守卫**：
   - 基于 `accountAuxiliarySetups`（`get_account_auxiliary_setup`）与 `auxiliaryItems`（`get_all_auxiliary_items`）检查每条生成分录的目标科目：
     - 若科目开启了必填辅助核算维度，按往来方名称/编码做唯一精确匹配；
     - 唯一命中则自动绑定对应辅助核算项；**0 命中或多命中**一律标记为 **`needs_auxiliary`**，阻断批量直写并提供跳转到 `/vouchers/new?source=...` 手工补齐辅助核算的清晰指引，避免批量写入残缺凭证。

#### B. 新建共享批量制证弹窗 `src/components/operations/RuleBatchVoucherDialog.tsx`
- 复用 `<DocumentDialog width="max-w-5xl">`，严格遵循 `docs/design-system.md` 双主题令牌。
- **顶部配置条**：
  - 凭证字 `<select>`（复用 `get_voucher_words`，优先默认 `记`）；
  - 发票模式下提供默认 **结算科目** 与 **税额科目** `VoucherAccountCombobox`（切换后实时重算下方所有预览分录与校验状态）；
  - 显示当前账套对应作用域启用规则数量，并提供快捷链接前往 `/settings/invoice-rules` 或 `/settings/bill-rules`；
  - 展示 `P3-D` 的 **`suggest_voucher_draft` L1 同类草稿自动放行策略徽章**（调用 `approvalsApi.getL1AutoAllowPolicies(companyId)` 读取真实状态：开启显示“L1 自动放行已开启”，关闭显示“L1 需人工审批”）。
- **单行 `<dl>` 预检摘要条 + 可勾选预览表格**：
  - 摘要展示：`待处理总数`、`可生成草稿（N 张，合计 ¥...）`、`歧义/未命中（M）`、`缺辅助/异常（K）`（严禁用 4 格大框 KPI）；
  - 默认勾选全部 `status === 'ready'` 记录；支持筛选 `全部 / 可生成草稿 / 需人工处理`；每行支持查看命中规则名、借贷预览（金额右对齐 `tabular-nums`）、状态徽章，以及 `needs_auxiliary` 行的一键跳转手工录单链接。
- **双路径执行按钮**：
  1. **主按钮 `生成草稿凭证（N 张）`**：
     - 经 `await confirmAction(...)` 二次确认（明确说明生成 `draft` 草稿凭证、不自动审核/过账、自动关联原发票/银行流水）；
     - 逐条调用 `create_voucher`（银行模式传 `bank_transaction_id`，自动生成凭证号由后端负责；每步校验作用域未漂移）；发票模式在凭证创建成功后调用 `match_invoice_to_voucher` 建立关联（若关联失败须如实记入失败明细并提示凭证已生成但待手工挂接，绝不静默吞错）；
     - 写入 `write_operation_audit_log` 汇总批次结果，刷新当前工作区列表并给出包含跳转 `/vouchers` 提示的 `notice`。
  2. **次按钮 `推送至 AI 凭证建议（M 条）`**：
     - 适用于可构造标准两行借贷分录的待处理候选（如银行流水或不含税单行发票），或标记为 `ambiguous` 歧义的失败记录；
     - 执行前读取 `approvalsApi.getL1AutoAllowPolicies(companyId)`：
       - 若 `suggest_voucher_draft` 为 **`enabled === true`**：创建 `status: 'confirmed'` 的 `voucher_suggestion` 建议记录；
       - 若为 **`enabled === false`**：创建 `status: 'waiting_confirmation'` 的 `voucher_suggestion` 记录，并调用 `approvalsApi.createRecord` 创建 `actionCode: 'suggest_voucher_draft'` 待审批记录（`summary` 中必须包含 `keyword`、`title`、`count`，对齐 `l1RejectionKeyword` 契约，保证 `P3-D` 拒绝后起草规则闭环可用）；
     - 对 `ambiguous` 歧义行，支持以 `status: 'failed'`、`failureCategory: 'match_ambiguous'` 登记至 `/ai/failures` 失败清单，方便后续人工补录规则。

### 1.4 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- 严禁使用 `window.confirm` / `window.alert` / `window.prompt`（统一用 `confirmAction`）。
- 严禁引入 `shadow-card`、`transition-colors`、顶部 4 格 KPI 框、底部 `<details>规则与日志</details>` 或灰字彩底；`detect.mjs --json src/pages src/components` 必须保持 `[]` 零警告。
- 保持 `360 / 360 / 360` Rust IPC 命令契约不变，且未打开弹窗时不触发额外初始后台 IPC 请求（确保现有隔离验证脚本零回归）。
- 所有涉及 `AiRecordWorkspace.tsx` 的修改必须保持 `<DetailDrawer>` 只读契约（零 `<input|select|textarea>`）。

### 1.5 Codex 必须执行的验收命令与截图产出
- **新增单元测试**：`tests/matching-rule-execution.test.mjs`（覆盖：优先级与同级排序、AND/OR 与字段前缀解析、中文全半角/引号归一化、`summary_keyword` 组合、同优先级冲突判 `ambiguous`、无规则判 `unmatched`、`ai_training` 回退、停用/非末级科目拦截、银企/销项/进项 `Decimal` 分值配平、跨月进项默认期末日期、必填辅助核算唯一匹配与多/零命中判 `needs_auxiliary`）。
- **新增 Playwright 端到端专项验收与截图脚本**：`scripts/verify-p5b-rule-voucher-batch.mjs`（在 `package.json` 注册 `"verify:rule-batch": "node scripts/verify-p5b-rule-voucher-batch.mjs"`），覆盖：
  1. 销项/进项发票批量本地复核 → `规则制证` 预览 → 批量生成 `draft` 凭证并验证原发票关联及 `/vouchers` 草稿落库；
  2. 银行流水 `规则制证` 同优先级规则歧义拦截（`ambiguous`）→ 推送 AI 凭证建议（同时验证 `L1` 开启直出 `confirmed` 与关闭进待审批 `waiting_confirmation` + `approvals` 留痕两种分支）；
  3. `/ai/suggestions` 勾选已确认建议 → `批量生成凭证草稿`（验证传 `ai_suggestion_id` 关联回填）；
  4. `1440×900` 浅/深双主题 Axe WCAG AA 零违规、零横向溢出、零控制台报错与零外部请求。
- **截图产出**（保存在 `output/playwright/p5b-review/`，8 张 `1440×900` 浅/深色实机截图）：
  1. `invoice-rule-batch-preview-light.png` / `invoice-rule-batch-preview-dark.png`（发票规则制证弹窗与分录配平预检）
  2. `bank-rule-batch-ambiguous-light.png` / `bank-rule-batch-ambiguous-dark.png`（银行流水规则歧义拦截与推送 AI 建议按钮）
  3. `ai-suggestions-batch-draft-light.png` / `ai-suggestions-batch-draft-dark.png`（`/ai/suggestions` 多选建议批量生成凭证草稿视图）
  4. `voucher-list-after-rule-batch-light.png` / `voucher-list-after-rule-batch-dark.png`（批量制证完成后 `/vouchers` 草稿列表结果）
- **必跑验证命令**：
  - [ ] `npm run build`
  - [ ] `npm test`
  - [ ] `npm run verify:bundle-size`
  - [ ] `npm run verify:modules`
  - [ ] `npm run verify:source-reachability`
  - [ ] `npm run verify:live-module-data`
  - [ ] `npm run verify:rule-batch`（即 `node scripts/verify-p5b-rule-voucher-batch.mjs`）
  - [ ] `npm run verify:batch-import`
  - [ ] `node scripts/verify-source-documents.mjs`
  - [ ] `node scripts/verify-matching-rules.mjs`
  - [ ] `npm run verify:ai-workspaces`
  - [ ] `node scripts/verify-voucher-lists.mjs`
  - [ ] `npm run verify:route-content`
  - [ ] `npm run verify:routes`
  - [ ] `npm run verify:accessibility`
  - [ ] `npm run verify:production-routes`
  - [ ] `detect.mjs --json src/pages src/components`（输出 `[]` 零警告）
  - [ ] `git diff --check`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

- **修改 / 新增文件清单**：
  - 新增规则与批次逻辑：`src/lib/{matchingRuleExecutionWorkflow.js,ruleBatchVoucher.ts,ruleBatchEvidence.js}`；新增 `src/components/operations/{LedgerRuleBatch,RuleBatchVoucherDialog}.tsx`。
  - 修改台账与工作区：`src/components/operations/{InvoiceLedgerTable,BankLedgerTable}.tsx`、`src/pages/operations/{OutputInvoiceWorkspace,InputInvoiceWorkspace,BankStatementWorkspace,AiRecordWorkspace}.tsx`。AI 页面只新增建议视图批量行为，不在抽屉内加表单。
  - 修改 `src/lib/{api/automation.ts,automationJob.js,tauri.ts}` 接线现有 IPC 和浏览器预览；新增 `tests/matching-rule-execution.test.mjs`、`scripts/verify-p5b-rule-voucher-batch.mjs`，在 `package.json` 注册 `verify:rule-batch`。未改 Rust、依赖、锁文件、路由、导航或既有业务断言。
- **核心实现说明（规则解析引擎 / 分录配平与辅助核算守卫 / 批量制证与 L1 策略接线）**：
  - 本期期内仅对所选未关联的待复核发票执行本地复核；进项事件为 `certification_review_passed`，明确不代表外部税局认证。批次执行前重新读取来源与账期，规则弹窗另复查规则、科目、凭证字和辅助核算。
  - 执行引擎按 NFKC、字段前缀、AND／OR 与摘要条件确定性匹配。按业务规则后训练规则、优先级和名称排序；同优先级多目标阻断。金额以 Decimal 核对分值，期内科目及唯一辅助项目核验通过才允许按预检分录写草稿；跨月进项使用本期期末且不改原票面日。无匹配可手选目标，缺辅助可跳转手工录单。
  - 规则直制传原流水 ID 实现原子关联；发票在草稿保存后调用现有关联命令，失败须显示草稿号、提示手工挂接并留下结果。已确认 AI 建议批量转草稿传 `ai_suggestion_id`，规则银行来源一并原子关联、规则发票来源继续用现有关联。凭证号由现有命令分配，回执只接受 `draft`。无自动审核、过账或外部请求。
  - 原生命令不接受直接创建 `confirmed`／`failed` 初始状态。L1 开启时先登记待确认建议，再凭真实策略和源快照调用现有状态流转至已确认；关闭时保存待确认建议及绑定内容指纹的审批（摘要含 `keyword`、`title`、`count`），审批批准后才能通过现有建议确认。歧义先登记规则匹配任务，再转为 `failed / match_ambiguous`。基线路由无独立 `/ai/failures`、`/approvals`，沿用 `/ai/jobs` 的失败分类和待审批面板，不新增路由。
- **实跑验证命令与原始结果（不得臆测，必须为最后一次改码后实跑输出）**：
  - `npm run build`：通过。 `npm test`：716 通过，0 失败，0 跳过，含新增 6 项。
  - `npm run verify:bundle-size`：通过，最大应用块 323,192 B；离线 PDF 资源齐全且引擎非首屏。 `npm run verify:modules`：137 路由／107 专用模块／25 核心入口。 `npm run verify:source-reachability`：292/292 可达。 `npm run verify:live-module-data`：360/360/360，0 契约差异。
  - `npm run verify:rule-batch`：通过；每种主题 6 张草稿、3 张发票关联、3 笔银行关联、2 条 AI 回填；未批准建议被阻断、歧义失败可查。10 个 Axe／溢出场景，零页面错误和外部请求。
  - `npm run verify:batch-import`：通过。 `node scripts/verify-source-documents.mjs`：60 个场景通过。 `node scripts/verify-matching-rules.mjs`：102 个场景通过。 `npm run verify:ai-workspaces`：156 个场景通过。 `node scripts/verify-voucher-lists.mjs`：通过。
  - `npm run verify:route-content`：137 条路由、0 失败。 `npm run verify:routes`：548 个场景、0 失败。 `npm run verify:accessibility`：274 个场景、0 失败。
  - `npm run verify:production-routes`：137 条路由、1,096 个直达和刷新场景，0 失败、0 外部请求、0 提前加载 PDF 引擎，构建指纹 `ba0cbaa428b00763`。[生产路由报告](../../output/verification/2026-12-19-p5b/final/production-routes.json)。
  - `detect.mjs --json src/pages src/components`：`[]`；`git diff --check`：通过，无输出。最后一次改码后 18 项均退出 0，646 个验收快照文件指纹一致。[逐项退出码和日志](../../output/verification/2026-12-19-p5b/final/results.json)。
- **截图与自检记录**：
  - 本地 Playwright Chromium 真实渲染；1440×900 浅／深各 4 张，并验证 390px 银行弹窗。[截图与交互报告](../../output/playwright/p5b-review/report.json)。
  - 发票分录预检：[浅色](../../output/playwright/p5b-review/invoice-rule-batch-preview-light.png) / [深色](../../output/playwright/p5b-review/invoice-rule-batch-preview-dark.png)。
  - 银行规则歧义：[浅色](../../output/playwright/p5b-review/bank-rule-batch-ambiguous-light.png) / [深色](../../output/playwright/p5b-review/bank-rule-batch-ambiguous-dark.png)。
  - AI 建议勾选制证：[浅色](../../output/playwright/p5b-review/ai-suggestions-batch-draft-light.png) / [深色](../../output/playwright/p5b-review/ai-suggestions-batch-draft-dark.png)。
  - 草稿台账回读：[浅色](../../output/playwright/p5b-review/voucher-list-after-rule-batch-light.png) / [深色](../../output/playwright/p5b-review/voucher-list-after-rule-batch-dark.png)。
- **遗留风险 / 待 Antigravity 确认事项**：
  - 批次逐条提交。发票关联、审批登记与其前置写入仍是两个既有 IPC；中途退出或第二步失败不会撤销已保存的草稿或待确认建议。请按回执核对，不重复制证。L1 快照授权由客户端接线，未新增服务端审批闸口。
  - 新专项使用隔离浏览器预览；未用真实生产账套或安装包做写入测试。原有 PDF 按需第三方块（556,947 B）告警仍在，应用体积门禁未放宽。

---

## Section 3：Antigravity 验收签收区（由 Antigravity 审查后填写）

- [x] 核对 `matchingRuleExecutionWorkflow.js` 确定性规则语法、优先级排序、同级歧义拦截、`ai_training` 回退及辅助核算守卫单测通过（`NFKC` 归一化、字段前缀、引号保护 AND/OR、`summary_keyword`、同级多目标判 `ambiguous` / `match_ambiguous`、唯一启用同账套辅助核算绑定；`tests/matching-rule-execution.test.mjs` 新增 6 项，`npm test` 716/716 通过）
- [x] 核对发票批量本地复核与银行/发票规则制证弹窗生成的凭证全部为 `draft` 草稿、精确到分且正确关联原单据（进项登记 `certification_review_passed` 并明确提示非外部税局联网认证；跨月进项默认落 `period.end_date` 且保留原票面日期；银行传 `bank_transaction_id` 原子关联，发票经 `matchToVoucher` 关联并具备失败提示保护）
- [x] 核对 `RuleBatchVoucherDialog` 推送 AI 凭证建议完整接线 `P3-D` 的 `L1` 同类草稿自动放行策略与拒绝转规则摘要字段（`keyword`/`title`/`count`）（开启流转至 `confirmed`；关闭保留 `waiting_confirmation` 并登记含内容指纹的待审批单，且在 `automation.ts` 增加未批准前禁止确认的客户端守卫；歧义流转至 `rule_matching` `failed / match_ambiguous`）
- [x] 核对 `/ai/suggestions` 批量生成凭证草稿传入 `ai_suggestion_id` 且保留 `<DetailDrawer>` 只读契约与 `verify-live-module-data.mjs` 全部片段契约（仅在 `view === 'suggestions'` 增加多选与 `批量生成凭证草稿`，规则来源同步关联原银行流水/发票，`<DetailDrawer>` 零表单控件）
- [x] 核对 `360 / 360 / 360` Rust IPC 契约不变、零原生弹窗、`detect.mjs` 输出 `[]` 零警告
- [x] 独立复跑构建、单测、专项脚本与目视检查 `output/playwright/p5b-review/` 8 张浅/深色截图无问题（`npm run build` 2.89s、`npm test` 716/716、`verify:bundle-size` 128 块最大 `323,192 B`、`verify:modules` 137/107/25、`verify:source-reachability` 292/292、`verify:live-module-data` 360/360/360、`git diff --check` 无输出；8 张截图排版紧凑、对比度清晰、6 张凭证均为 `待审核` 草稿）
- 验收结论：**通过（Accepted，2026-12-19）**
