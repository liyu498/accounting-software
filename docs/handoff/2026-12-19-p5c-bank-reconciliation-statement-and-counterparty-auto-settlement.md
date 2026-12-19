# 设计与开发协作工单：P5-C 1002 银企自动对账（余额调节表）与 1122/2202 往来单据自动核销

> **使用方式**：
> 1. **Antigravity（总设计）** 已填写 **Section 1**。
> 2. **Codex（工程实现）** 按规格实现，并回填 **Section 2**。
> 3. **Antigravity** 完成关口验收、目视检查截图，并填写 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-19-p5c-bank-reconciliation-statement-and-counterparty-auto-settlement`
- **所属阶段**：专项 B（Phase-5：真财税自动化与代账批处理闭环）**第三单（P5-C）**（注：后半段拆分为本单 `P5-C` 聚焦资金与往来核算闭环，收官单 `P5-D` 聚焦税务自动取数计税与代账机构四岗流水线协同看板）
- **前置基线**：`codex/release-1.0.0-readiness` @ `dc7aa72`（`P5-B` 匹配规则执行引擎与批量生成草稿凭证 / AI 建议闭环已验收并推送）
- **关联模块**：银行对账（`/bank/reconciliation`，`BankReconciliationWorkspace.tsx`）、应收核销（`/settlement/receivable`）与应付核销（`/settlement/payable`，共用 `SettlementWorkspace.tsx`）
- **核心目标（一句话）**：消除当前“银行对账需逐笔手填账面金额且无银行存款余额调节表”与“应收/应付核销仅能纯手工填字挂账”的断点，基于本地真实银行流水、已复核发票、凭证分录与 `1002` 科目余额，补齐 **`1002` 银企自动对账与银行存款余额调节表预检** 及 **按往来单位先进先出（FIFO）的应收/应付单据自动核销** 双闭环。
- **明确不做（Out of Scope）**：
  - 不新增、修改或删除任何 Rust / `src-tauri` Tauri IPC 命令（保持 `360 / 360 / 360` 契约零变化）；
  - 不引入新的 npm 依赖或发起任何外网/网银接口请求；
  - 不新增或改动路由与导航（保持 `137` 条路由、`107` 个专用业务模块、`25` 个核心侧栏入口不变）；
  - 不自动生成、审核或过账凭证；
  - 不在本单开发账表自动取数计税或代账机构多客户四岗流水线进度与派工看板（留待收官单 `P5-D`）。

### 1.2 入口位置、首屏零额外 IPC 铁律与浏览器预览对齐
- **首屏零额外 IPC 铁律（必须严格遵守）**：
  - `scripts/verify-reconciliation.mjs` 与 `scripts/verify-settlements.mjs` 在页面首次挂载时均采用严格白名单 IPC 拦截（出现未登记命令会直接抛出 `Unexpected ... IPC`）。
  - 因此 `BankReconciliationWorkspace.tsx` 与 `SettlementWorkspace.tsx` 在用户点击新弹窗按钮之前，**严禁触发任何新增的初始 IPC 请求**；所有跨表读取（企业账户、科目表、试算平衡表、分页凭证、发票、银行流水）仅在弹窗打开后按需加载。
- **新增按钮位置（零新增路由）**：
  1. `src/pages/operations/BankReconciliationWorkspace.tsx`（`/bank/reconciliation`）：顶部工具栏（`刷新` 按钮旁、`新建对账` 按钮左侧）新增次级按钮 **`银企自动对账`**（当 `!writable || saving` 时禁用），点击打开 `BankAutoReconciliationDialog`。
  2. `src/pages/operations/SettlementWorkspace.tsx`（同时覆盖 `/settlement/receivable` 与 `/settlement/payable`）：顶部工具栏（`刷新` 按钮旁、`新增核销` 按钮左侧）新增次级按钮 **`单据自动核销`**（当 `!writable || saving`——即非 `horizon === 'period'` 或账期非 `open` 时禁用），点击打开 `SettlementAutoMatchDialog`。
- **同步对齐 `src/lib/tauri.ts` 浏览器预览**：
  - 在 `browserInvoke` 中补齐 `get_bank_reconciliation_records`、`create_bank_reconciliation_record`、`update_bank_reconciliation_record` 以及 `get_settlement_records`、`create_settlement_record`、`update_settlement_record` 的本地持久化与校验逻辑：
    - 核销复用现有 `readBrowserSettlements` / `writeBrowserSettlement`（`src/lib/settlementRecordWorkflow.js`）；
    - 银行对账严格对齐 `src-tauri/src/commands/bank_reconciliation_records.rs` 校验：开放账期、非负有限分值金额与差额、来源流水归属/户名/流水号/金额一致性、以及 `status === '已完成'` 必须满足 `difference === 0 && match_status === '已匹配'`；
    - 确保浏览器预览与桌面端行为一致，且不改动桌面端隔离 mock 测试。

### 1.3 核心工作流引擎与弹窗交互规格

#### A. 银企自动对账与 `1002` 余额调节表引擎 `src/lib/bankAutoReconciliationWorkflow.js` + 弹窗 `src/components/operations/BankAutoReconciliationDialog.tsx`
- **弹窗壳层与按需取数**：
  - 复用 `<DocumentDialog width="max-w-5xl">`，严格遵循 `docs/design-system.md` 双主题令牌。
  - 打开后按需读取当前账套与开放账期的：`bank_transactions`、`bank_reconciliation_records`、`company_accounts`（仅保留 `status === '启用'`、`account_type === '银行账户'` 且通过 `accountMappingIssue` 校验绑定了唯一启用末级 `subject_code` 的银行账户）、`account_codes`、`get_trial_balance({ periodId })` 以及通过 `readAllVoucherPages` 读取的全部当期非删除、非冲销凭证。
  - 顶部提供目标银行账户选择 `<select>` 与显式复选框 **`账面口径包含待审核草稿凭证`**（默认勾选，并醒目标注“含草稿 N 张 / 仅已审核”，切换后实时重算）。
- **银行存款余额调节表预检面板（按选定银行账户 `companyAccountId`）**：
  - **`银行对账单期末余额`**：优先取该账户当期按 `transactionDate` / 创建顺序最新一笔 `balance !== null` 流水的余额；同时允许用户在弹窗输入框中手工填写或覆写期末对账单余额。**若流水均未提供 `balance` 且用户未手填，必须显示 `'未提供对账单余额'` 并将调节平衡结论标为 `'待补对账单余额'`**，严禁把 `null` 伪造为 `0.00`。
  - **`企业银行存款日记账期末余额`**：基于 `get_trial_balance` 中对应 `subject_code` 的余额（若用户切换为“仅已审核”，须基于该科目期初余额 + 所选范围已审核凭证分录精确到分计算，或与 `trial_balance` 交叉核验并明确标注当前口径，避免草稿/已审核混算）。
  - 用 `Decimal` 精确到分计算四类未达账项：
    1. `+ 企业已收、银行未收`（账面 `subject_code` 借方分录未匹配银行收入流水）
    2. `- 企业已付、银行未付`（账面 `subject_code` 贷方分录未匹配银行支出流水）
    3. `+ 银行已收、企业未收`（银行收入流水未匹配账面借方分录）
    4. `- 银行已付、企业未付`（银行支出流水未匹配账面贷方分录）
  - 展示调节恒等式：
    - `调节后银行存款余额 = 对账单余额 + 企业已收银行未收 - 企业已付银行未付`
    - `调节后企业账面余额 = 企业账面余额 + 银行已收企业未收 - 银行已付企业未付`
    - `调节后差额`（为 `0.00` 显示 `调节相符`，非零显示 `存在未明差额 ¥...`）
  - 提供 **`导出余额调节表`** 按钮（调用 `exportRowsToXlsx` 导出标准双栏/清单 `.xlsx`）。
- **逐笔确定性勾对与批量写入 `BankReconciliationRecord`**：
  - 匹配优先级：
    1. **显式凭证关联优先**：若 `bankTransaction.voucherId` 已指向当期有效凭证，汇总该凭证在对应 `subject_code` 同方向（收入对应借方、支出对应贷方）分录金额：分值相等 → `matchStatus: '已匹配'`、`status: '已完成'`、`bookAmount: bankAmount`、`voucherNo: voucher.voucher_number`；分值不等（或无该科目分录） → `matchStatus: '金额不符'`、`status: '异常'`、`bookAmount: actualSubjectAmount`。
    2. **未关联流水的唯一同额匹配**：在同一银行账户对应 `subject_code` 未被占用的同方向凭证分录中，查找分值金额完全相等的候选：若同日唯一命中（或全期唯一命中） → `matchStatus: '已匹配'`、`status: '已完成'`、`bookAmount: bankAmount`、`voucherNo: voucher.voucher_number`（备注标明 `自动同额匹配`）；若存在 **2 笔及以上同额候选** → 标记 `matchStatus: '待人工对账'`、`status: '待处理'`、`bookAmount: 0`（备注列出候选凭证号，严禁盲猜第一笔）。
    3. **未达账项登记**：仍未命中的银行流水 → `matchStatus: '未达账项'`、`status: '待处理'`、`bookAmount: 0`、`note: '银行已收企业未收' | '银行已付企业未付'`；同时提供复选框 **`同步将企业已记账但银行未达的分录写入对账清单`**（勾选后为未匹配的账面分录生成 `bankTransactionId: undefined`、`transactionNo: 'BOOK-' + voucherNumber + '-' + lineNum`、`bankAmount: 0`、`bookAmount: entryAmount`、`matchStatus: '未达账项'`、`status: '待处理'`、`note: '企业已收银行未收' | '企业已付银行未付'` 的记录，完全符合 `bank_reconciliation_records.rs` 校验规则）。
  - **幂等去重与更新**：与当期已有 `bank_reconciliation_records` 按 `bankTransactionId`（账面未达项按 `accountName + transactionNo`）比对：无记录则 `create`（生成唯一 `reconciliationNo`，对账日期取流水日期或期末日期，确保属于 `period`），已有未完成记录且状态/账面金额有进展则 `update`，完全一致则标记 `已存在跳过`。经 `confirmAction` 二次确认后逐条写入，每步校验作用域未漂移，并调用 `write_operation_audit_log` 留痕。

#### B. 往来单据自动核销引擎 `src/lib/counterpartyAutoSettlementWorkflow.js` + 弹窗 `src/components/operations/SettlementAutoMatchDialog.tsx`
- **弹窗壳层与按需取数**：
  - 复用 `<DocumentDialog width="max-w-5xl">`。按 `mode: 'receivable' | 'payable'` 按需读取：
    - 当期已复核/已关联发票（`receivable` 读 `output` 销项票，`payable` 读 `input` 进项票，仅纳入 `status` 为 `'verified'` 或 `'matched'` 的有效发票，排除 `pending` / `rejected` 并在摘要中提示待复核张数）；
    - 当期银行流水（`receivable` 取 `incomeAmount > 0` 收款流水，`payable` 取 `expenseAmount > 0` 付款流水）；
    - 全账套同类型 `getSettlementRecords({ companyId, settlementType: mode })`（不传 `period` 读取全部期间：用于识别跨期已登记过的 `invoiceNo` / 已消耗过的 `transactionNo`，同时严格遵守 `settlement_records.rs` **仅允许修改所属账期仍处于 `open` 状态记录** 的后端约束——对历史已结账期间仍未清的记录仅作只读提示 `'含历史已结账未清记录，不自动跨期改写'`，只对**当前开放账期 `period`** 执行 `create` 或 `update`）。
- **按规范化往来单位分组与先进先出（FIFO）精确分值核销**：
  - 往来单位名称经 `String(v ?? '').normalize('NFKC').trim()` 归一化分组（空往来方名称的流水或发票不参与自动配对，单独提示 `'缺少往来单位名称'`）。
  - 待核销目标池（同一往来单位内按日期升序、单号升序 FIFO）：
    1. 当前开放账期已存在且 `balanceAmount > 0` 的 `settlement_records`（可追加核销并 `updateSettlementRecord`）；
    2. 尚未在任何 `settlement_records` 中登记过 `invoiceNo` 的当期 `verified` / `matched` 发票（可 `createSettlementRecord`，`totalAmount` 取发票 `totalAmount`）。
  - 可用资金池：同一往来单位当期尚未被已有 `settlement_records.transactionNo` 占用的收/付款银行流水（按 `transactionDate ASC, serialNo ASC, id ASC` 排序）。
  - 用 `Decimal` 按分值逐笔顺序冲抵：每张目标单据的新增核销额不超过其剩余未清金额（严格保证 `0 <= settledAmount <= totalAmount`）；将参与冲抵的银行流水号拼接写入 `transactionNo`（保留原已有流水号），`settlementDate` 取最后冲抵流水日期或本期期末日期（确保属于当前 `period`），`settlementMethod` 设为 `'银企流水自动核销'`（零冲抵新挂账设为 `'发票自动挂账'`），`sourceDocument` 记明发票与流水来源摘要。
  - 提供显式复选框 **`同时登记尚无收付款匹配的已复核发票挂账（待核销）`**（默认勾选；取消勾选则仅写入本次有实际收付款冲抵的记录）。
  - 若某往来单位可用收/付款总额大于本期可核销目标总额（预收/预付或历史挂账回款），明确展示琥珀色提示 **`收/付款超出本期可核销单据 ¥...，超出部分未自动冲抵`**，绝不伪造负数余额或超额核销。
  - 单行 `<dl>` 预检摘要 + 可勾选预览表（支持筛选 `全部 / 本次可写入 / 异常与跳过`），点击确认后经 `confirmAction` 二次确认，逐条调用 `settlementRecordApi.createSettlementRecord` / `updateSettlementRecord`（每步校验作用域未漂移）并调用 `write_operation_audit_log` 留痕。

### 1.4 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- 严禁使用 `window.confirm` / `window.alert` / `window.prompt`（统一用 `confirmAction`）。
- 严禁引入 `shadow-card`、`transition-colors`、顶部 4 格 KPI 框、底部 `<details>规则与日志</details>` 或灰字彩底；金额列右对齐 `tabular-nums`；`detect.mjs --json src/pages src/components` 必须保持 `[]` 零警告。
- 保持 `360 / 360 / 360` Rust IPC 命令契约不变，且未点击新弹窗按钮前不触发任何额外初始后台 IPC 调用（确保 `verify-reconciliation.mjs` 与 `verify-settlements.mjs` 100% 原样通过）。

### 1.5 Codex 必须执行的验收命令与截图产出
- **新增单元测试**：`tests/bank-and-settlement-auto-match.test.mjs`（覆盖：`1002` 余额调节表四类未达账项与调节恒等式、`balance === null` 不伪造零余额、显式 `voucherId` 匹配与金额不符识别、同额唯一匹配与多候选防盲猜、对账幂等去重、往来单位 `NFKC` 归一化 FIFO 分值分摊、部分核销与多票连冲、超额收付款拦截、已结账历史核销单只读保护）。
- **新增 Playwright 端到端专项验收与截图脚本**：`scripts/verify-p5c-reconciliation-and-settlement.mjs`（在 `package.json` 注册 `"verify:auto-reconcile": "node scripts/verify-p5c-reconciliation-and-settlement.mjs"`），覆盖：
  1. `/bank/reconciliation` 打开 `银企自动对账` 弹窗，验证 `1002` 余额调节表四类未达账项、`balance === null` 提示、导出调节表 `.xlsx`、显式关联/同额匹配/多候选防盲猜/未达项写入与幂等去重；
  2. `/settlement/receivable` 打开 `单据自动核销` 弹窗，验证 `NFKC` 归一化 FIFO 多票连冲、部分核销、超额收款琥珀色提示与挂账开关；
  3. `/settlement/payable` 验证已结账历史未清记录只读保护及应付自动核销批量落库；
  4. `1440×900` 浅/深双主题 Axe WCAG AA 零违规、零横向溢出、零控制台报错与零外部请求。
- **截图产出**（保存在 `output/playwright/p5c-review/`，8 张 `1440×900` 浅/深色实机截图）：
  1. `bank-balance-adjustment-preview-light.png` / `bank-balance-adjustment-preview-dark.png`（银企自动对账弹窗：含 `1002` 存款余额调节表与四类未达账项预检）
  2. `bank-reconciliation-after-auto-match-light.png` / `bank-reconciliation-after-auto-match-dark.png`（批量写入后的 `/bank/reconciliation` 银行对账清单）
  3. `receivable-auto-settlement-preview-light.png` / `receivable-auto-settlement-preview-dark.png`（应收核销 FIFO 自动核销预检弹窗，含部分核销与超额收款提示）
  4. `payable-settlement-after-auto-match-light.png` / `payable-settlement-after-auto-match-dark.png`（应付核销批量落库后的 `/settlement/payable` 台账视图）
- **必跑验证命令**：
  - [ ] `npm run build`
  - [ ] `npm test`
  - [ ] `npm run verify:bundle-size`
  - [ ] `npm run verify:modules`
  - [ ] `npm run verify:source-reachability`
  - [ ] `npm run verify:live-module-data`
  - [ ] `npm run verify:auto-reconcile`（即 `node scripts/verify-p5c-reconciliation-and-settlement.mjs`）
  - [ ] `node scripts/verify-reconciliation.mjs`
  - [ ] `node scripts/verify-settlements.mjs`
  - [ ] `npm run verify:rule-batch`
  - [ ] `npm run verify:batch-import`
  - [ ] `npm run verify:route-content`
  - [ ] `npm run verify:routes`
  - [ ] `npm run verify:accessibility`
  - [ ] `npm run verify:production-routes`
  - [ ] `detect.mjs --json src/pages src/components`（输出 `[]` 零警告）
  - [ ] `git diff --check`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

- **修改 / 新增文件清单**：
  - 修改：`src/pages/operations/BankReconciliationWorkspace.tsx`、`src/pages/operations/SettlementWorkspace.tsx`、`src/lib/tauri.ts`、`src/lib/settlementRecordWorkflow.js`、`package.json`。
  - 新增工作流与预览：`src/lib/bankAutoReconciliationWorkflow.js`、`src/lib/counterpartyAutoSettlementWorkflow.js`、`src/lib/bankReconciliationPreview.js`。
  - 新增弹窗与批处理会话：`src/components/operations/BankAutoReconciliationDialog.tsx`、`src/components/operations/SettlementAutoMatchDialog.tsx`、`src/components/operations/autoMatchSession.ts`。
  - 新增自检：`tests/bank-and-settlement-auto-match.test.mjs`、`scripts/verify-p5c-reconciliation-and-settlement.mjs`。
- **核心实现说明（1002 余额调节表 / 确定性勾对与幂等写入 / 往来 FIFO 自动核销 / 预览对齐）**：
  - 两个工作区只在打开新弹窗后增加跨表读取；只读范围、已结账期间和原有手工流程保持原契约。未改 Rust、路由、导航、锁文件或旧验收脚本。
  - 按绑定的银行账户和末级科目取数。调节表用试算科目期初与所选凭证分录计算账面余额，对照试算期末，支持切换草稿口径、手填对账单余额和导出双栏 XLSX。缺失对账单余额保持空值；金额不符和歧义按未勾对列示，不视作已对账。
  - 显式关联优先，其次同日或全期唯一同额；重复候选和争用分录需人工核对。缺失登记新增，已有未完成记录仅在结果有进展时更新，已完成和重复登记不覆盖；可选同步登记账面未达分录。
  - 应收/应付仅使用本期已复核或已关联发票及同向银行流水。按 NFKC 往来单位和日期、单号执行 FIFO 核销，支持追加部分核销、一笔流水冲抵多票和可选挂账。同一往来单位的实际冲抵按组勾选，避免拆分共享流水；历史未清和超额部分只提示。
  - 二次确认后重读来源，快照变化即停止；逐行校验用户、账套、账期和页面作用域后写入，每笔成功写入追加操作审计。浏览器预览接入同一 API，复用核销存储并校验开放账期、来源流水、金额和已完成状态。不生成、审核或过账凭证。

**实跑验证命令与原始结果**

最终验收基线 `dc7aa72`，2026-12-19 13:33–13:39 UTC。以下 17 项均退出 0，验收前后源码快照一致。原始逐命令日志：`output/verification/2026-12-19-p5c/accepted/`；退出码、耗时和源码指纹见 [results.json](../../output/verification/2026-12-19-p5c/accepted/results.json)。

| 命令 | 实跑结果 |
| --- | --- |
| `npm run build` | 构建成功；仅保留既有 pdfjs vendor 大小告警。 |
| `npm test` | 723 通过，0 失败，含新增 7 项工作流与预览校验单测。 |
| `npm run verify:bundle-size` | 131 个应用 chunk；最大应用 chunk 323,452 B；pdfjs vendor 556,947 B，未急载，离线资源完整。 |
| `npm run verify:modules` | 137 路由、107 专用模块、25 个核心侧栏入口。 |
| `npm run verify:source-reachability` | 298/298 可达，0 不可达。 |
| `npm run verify:live-module-data` | 前端调用 / Rust 注册 / Rust 注解为 360 / 360 / 360，无遗漏。 |
| `npm run verify:auto-reconcile` | 8 截图；14 项 Axe 与溢出检查，0 违规、0 横向溢出、0 控制台错误、0 外部请求。每个主题对账写入 11 笔、应收 3 笔、应付 2 笔及 16 条审计事件；核验 XLSX、取消不写、来源漂移不写及重复预检。 |
| `node scripts/verify-reconciliation.mjs` | 原样通过，60 场景及 4 次 XLSX 下载。 |
| `node scripts/verify-settlements.mjs` | 原样通过，96 场景及 4 次 XLSX 下载，含浏览器预览。 |
| `npm run verify:rule-batch` | 通过，10 项审计检查。 |
| `npm run verify:batch-import` | 通过，17 项审计检查。 |
| `npm run verify:route-content` | 137 路由（120 正式路径、17 重定向），0 失败。 |
| `npm run verify:routes` | 137 路由 × 双主题 × 桌面/移动，548 场景，0 失败。 |
| `npm run verify:accessibility` | 137 路由 × 双主题，274 场景，0 失败、0 重试。 |
| `npm run verify:production-routes` | 生产包 c5b0c76595ca17ac，137 路由、1,096 场景，0 失败、0 外部请求、0 PDF 急载。 |
| `detect.mjs --json src/pages src/components` | 原始输出 `[]`。 |
| `git diff --check` | 退出码 0、无输出；另检查未追踪文件的行尾空白与 EOF 换行。 |

**截图与自检记录**

以下为本机 Chromium 的 8 张 1440×900 截图。两种主题的 390×844 弹窗也已通过无障碍和溢出检查；详见 [专项报告](../../output/playwright/p5c-review/report.json)。

- 银企自动对账：余额调节表和四类未达项：[浅色](../../output/playwright/p5c-review/bank-balance-adjustment-preview-light.png) / [深色](../../output/playwright/p5c-review/bank-balance-adjustment-preview-dark.png)。
- 银行对账：批量写入后的清单：[浅色](../../output/playwright/p5c-review/bank-reconciliation-after-auto-match-light.png) / [深色](../../output/playwright/p5c-review/bank-reconciliation-after-auto-match-dark.png)。
- 应收核销：FIFO、部分核销与超额收款提示：[浅色](../../output/playwright/p5c-review/receivable-auto-settlement-preview-light.png) / [深色](../../output/playwright/p5c-review/receivable-auto-settlement-preview-dark.png)。
- 应付核销：批量写入后的台账：[浅色](../../output/playwright/p5c-review/payable-settlement-after-auto-match-light.png) / [深色](../../output/playwright/p5c-review/payable-settlement-after-auto-match-dark.png)。

**遗留风险 / 待 Antigravity 确认事项**

- 沿用单笔 IPC，批量写入与审计不是整批原子事务。中途出错即停并提示已写入条数；已落库记录不会回滚。如有跨票共用流水的部分批次失败，已使用流水不会自动再次分配，余款需人工核对。
- 同额歧义、未绑定流水、历史未清和超额收付款仍需人工处理。截图和专项使用本地 Chromium、可丢弃预览数据与既有隔离 IPC 样本，不代表外部银行或生产账套联调。
- 保留既有离线 PDF vendor 体积告警；未调高阈值，应用 chunk 全部低于 500 kB。未暂存、提交或推送；Section 3 留待 Antigravity 验收。

---

## Section 3：Antigravity 验收签收区（由 Antigravity 审查后填写）

- [x] 核对 `bankAutoReconciliationWorkflow.js` 的 `1002` 四类未达账项、调节恒等式、`balance === null` 不伪造零余额、显式关联与多候选防盲猜及幂等去重单测通过（`tests/bank-and-settlement-auto-match.test.mjs` 7 项新单测全部通过）
- [x] 核对 `counterpartyAutoSettlementWorkflow.js` 的 `NFKC` 归一化 FIFO 分值分摊、部分核销、超额收付款提示与已结账历史核销单只读保护单测通过
- [x] 核对 `BankReconciliationWorkspace.tsx` 与 `SettlementWorkspace.tsx` 首屏零额外 IPC 请求（`verify-reconciliation.mjs` 60 场景与 `verify-settlements.mjs` 96 场景断言未改原样通过）
- [x] 核对 `src/lib/tauri.ts` 浏览器预览对齐桌面端 `bank_reconciliation_records` 与 `settlement_records` 持久化、跨账期/结账锁、余额及校验规则
- [x] 核对 `360 / 360 / 360` Rust IPC 契约不变、`137` 路由与 `298 / 298` 源码可达零变化、零原生弹窗、`detect.mjs` 输出 `[]` 零警告
- [x] 独立复跑 `npm test`（`723 pass / 0 fail / 0 skipped`）、`git diff --check`、`npm run build`（`2.89s`）、`npm run verify:bundle-size`（最大应用 chunk `assets/index-CkD5Zsf_.js` `323,452 B`）、`verify:modules`、`verify:source-reachability`、`verify:live-module-data`、`detect.mjs` 全部通过，并目视检查 `output/playwright/p5c-review/` 全部 8 张 `1440×900` 浅/深色截图无问题
- 验收结论：**通过（Accepted，2026-12-19）**
