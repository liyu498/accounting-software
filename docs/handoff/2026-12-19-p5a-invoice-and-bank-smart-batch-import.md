# 设计与开发协作工单：P5-A 销项/进项发票与银行流水智能列映射批量导入

> **使用方式**：
> 1. **Antigravity（总设计）** 已填写 **Section 1**。
> 2. **Codex（工程实现）** 按规格实现，并回填 **Section 2**。
> 3. **Antigravity** 完成关口验收、目视检查截图，并填写 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-19-p5a-invoice-and-bank-smart-batch-import`
- **所属阶段**：专项 B（Phase-5：真财税自动化与代账批处理闭环）**第一单（P5-A）**
- **前置基线**：`codex/release-1.0.0-readiness` @ `06733e0`（专项 A / Phase-4 全部三单已收官）
- **关联模块**：销项发票（`/invoices/output`）、进项发票（`/invoices/input`）、银行流水/账单（`/bank`、`/bills`）、导入历史（`/imports`）及来源凭证预填（`VoucherEntryWorkspace.tsx`）
- **核心目标（一句话）**：为销项发票、进项发票、银行流水/账单三大最高频采集入口补齐**本地 Excel（`.xlsx`）/ CSV 智能列映射批量导入、标准模板下载、行级预检去重与 `/imports` 导入历史留痕闭环**，解决代账会计面对税局数电票导出表与各家网银对账单只能逐条手录或依赖外部渠道配置的核心痛点。
- **明确不做（Out of Scope）**：
  - 不新增或删除任何 Rust Tauri IPC 命令（复用现有 `create_invoice`、`create_bank_transaction`、`create_local_file_record`、`update_local_file_record`、`write_operation_audit_log`，保持 `360 / 360 / 360` 命令契约零变化）；
  - 导入后的发票状态必须为 `pending`（销项“待复核”/进项“待认证”），导入后的银行流水状态必须为未关联凭证（“待匹配”），**严禁在导入时自动认证抵扣、自动生成凭证或自动过账**（批量规则匹配与一键生成凭证建议将在下一单 `P5-B` 专门实现）；
  - 不引入任何外网请求或新的第三方 npm 依赖（直接复用现有 `read-excel-file`、`write-excel-file`、`decimal.js` 与原生 `TextDecoder`）。

### 1.2 路由、导航与信息架构归属
- **新增 / 修改路由**：无（保持 `137` 条路由、`107` 个专用业务模块、`25` 个核心侧栏入口不变）。
- **导航归属**：不改动 `MODULE_SUB_NAV_GROUPS`、`ALL_SEARCHABLE_NAV_ITEMS` 或侧栏。
- **入口位置**：在以下三个现有工作区顶部工具栏（刷新按钮旁、主登记按钮左侧）新增次级操作按钮 **`批量导入`**（图标 `Upload` 或 `FileSpreadsheet`，`h-8 rounded-md border border-slate-300 ...`，当 `!writable`——即未选账套、未就绪或当前账期已结账时禁用；在 `BankStatementWorkspace` 中还需 `accountSources.ready && availableAccounts.length > 0`，若当前账套尚无已启用且映射合法的银行账户，禁用态或提示需清晰引导前往“设置 > 企业账户”）：
  1. `src/pages/operations/OutputInvoiceWorkspace.tsx`（`/invoices/output`）
  2. `src/pages/operations/InputInvoiceWorkspace.tsx`（`/invoices/input`）
  3. `src/pages/operations/BankStatementWorkspace.tsx`（同时覆盖 `/bank` 与 `/bills`）

### 1.3 核心工作流模块与弹窗交互规格

#### A. 新建纯逻辑解析与校验引擎 `src/lib/structuredBatchImportWorkflow.js`（配完整单测 `tests/structured-batch-import.test.mjs`）

1. **文件解码与表格提取（`.xlsx` + `.csv` 双格式健壮解析）**：
   - 文件大小校验复用 `assertLocalFileWithinLimit(file, MAX_STRUCTURED_IMPORT_FILE_BYTES, '导入文件')`（25 MB 上限，拒绝空文件；行数上限 `10,000` 行、列数上限 `128` 列，防止超大异常表卡死界面）。
   - `.xlsx`：使用 `read-excel-file/browser`（Node 单测可直接传入二维行数组或复用 `read-excel-file/node`）读取首个工作表，支持 Excel `Date` 对象与常见日期值规范化为 `YYYY-MM-DD`。
   - `.csv`：**严禁使用朴素 `line.split(',')`**！必须实现标准 RFC-4180 引号字段状态机解析（正确处理中国网银 CSV 常见的千分位带引号金额 `"12,345.67"`、引号转义 `""`、`\r\n` / `\n`），支持字节流优先按 `new TextDecoder('utf-8', { fatal: true })` 解码（自动剥离 UTF-8 BOM `\uFEFF`），若抛出编码错误则自动回退 `new TextDecoder('gb18030')` 解码，兼容工行/建行/招行/税局导出的 GBK/GB18030 中文 CSV。
   - **同步升级 `src/lib/localFileRegistry.ts`**：`parseCsvRows` / `parseLocalImportFile` 复用这套健壮 CSV 解码与解析逻辑，避免 `/imports` 预览中文 CSV 乱码或千分位错列。
   - **智能定位表头行**：扫描前 15 行非空行，跳过网银/税局导出表顶部常见的“账户明细查询 / 制表时间 / 账号：xxxx”等说明头，自动选取命中同义词字段数最多（且不少于 3 列有效文本）的一行作为表头行，并自动过滤底部以 `合计` / `本页小计` / `总计` / `制表说明` 开头的汇总尾行。

2. **发票导入字段同义词自动映射与多行明细聚合（`mode: 'output_invoice' | 'input_invoice'`）**：
   - 支持映射字段与常见表头同义词自动识别（用户可在弹窗 `<select>` 中手动调整任意列的映射或设为“未映射”）：
     - `invoiceNo`（必选）：`发票号码`、`数电票号码`、`数字化电子发票号码`、`票号`
     - `invoiceCode`（可选）：`发票代码`
     - `invoiceDate`（必选）：`开票日期`、`发票日期`、`日期`
     - `counterpartyName`（销项必选购方、进项建议销方）：销项优先匹配 `购买方名称` / `购方名称` / `客户名称` / `购买方`；进项优先匹配 `销售方名称` / `销方名称` / `供应商名称` / `开票方名称` / `销售方`
     - `counterpartyTaxId`（可选）：销项匹配 `购买方纳税人识别号` / `购方税号` / `购买方税号`；进项匹配 `销售方纳税人识别号` / `销方税号` / `销售方税号`
     - `amount`（必选，或由明细金额聚合）：`不含税金额`、`金额`、`合计金额`、`不含税收入`
     - `taxAmount`（可选，默认 `0`）：`税额`、`合计税额`、`销项税额`、`进项税额`
     - `taxRate`（可选，支持 `13`、`13%`、`0.13`、`免税` / `0%` 统一规范化为 `0..1` 小数）：`税率`、`征收率`、`税率/征收率`
     - `totalAmount`（可选核对列）：`价税合计`、`含税金额`（若映射了此列，用 `Decimal` 以分为单位校验 `amount + taxAmount === totalAmount`，不一致时给出行级错误提示）
     - 明细可选列：`itemName`（`货物或应税劳务名称`、`货物或应税劳务、服务名称`、`项目名称`、`商品名称`、`货物名称`）、`specification`（`规格型号`）、`unit`（`单位`）、`quantity`（`数量`）、`unitPrice`（`单价`）、`taxClassificationCode`（`税收分类编码`）、`remarks`（`备注`、`业务备注`）、`invoiceStatus`（`发票状态`——若值为 `作废` / `已作废` / `红冲全额作废` / `异常` 等非正常状态则标记阻断或明确提示，防止误导作废票为正常待复核票）。
   - **同票多行聚合与单行自动补明细**：
     - 按规范化主键 `(invoiceCode || '') + '::' + invoiceNo` 聚合连续或同表数据行：
       - 若映射了 `itemName` 且同一发票号存在多行明细：将各行作为 `lines[]`（每行校验 `itemName` 非空、`amount > 0`、`taxAmount >= 0`），发票表头 `amount` / `taxAmount` 以各明细行精确到分求和为准（若表内同时存在单张汇总列导致冲突，须明确校验并在不一致时报错，绝不静默凑数）；
       - 若未映射 `itemName`（常见税局汇总导出表）：每张发票自动生成 1 条与表头 `amount`、`taxAmount`、`taxRate` 完全一致的标准明细（`itemName` 取该行非空备注或默认 `'销项开票导入明细'` / `'进项发票导入明细'`），确保 100% 满足 Rust `create_invoice`（`src-tauri/src/commands/invoices.rs`）与 `validateInvoiceLines` 的表头明细一致契约。
   - **账期与重号校验**：
     - 销项发票（`output_invoice`）：`invoiceDate` 必须落在当前开放账期 `periodLabel`（`YYYY-MM`）内，否则标记行级阻断错误 `开票日期不属于当前账期 ${periodLabel}`。
     - 进项发票（`input_invoice`）：默认要求 `invoiceDate` 属于 `periodLabel`；同时在进项导入弹窗提供显式复选框 **`允许归入前期开具的跨月待认证进项票`**（默认不勾选；勾选后允许 `invoiceDate < periodStart` 的合法历史日期归入当前开放 `periodId`，但任何情况下均阻断晚于本期期末 `periodEnd` 的未来日期）。
     - **同步兼容 `src/pages/operations/VoucherEntryWorkspace.tsx`**：在来源发票预填处，当 `invoice.periodId === currentPeriodId` 且 `!prefill.voucherDate.startsWith(periodLabel)` 时，将草稿 `voucherDate` 默认落在 `period.end_date`（`VoucherReferencePanel` 仍如实展示原票面 `invoiceDate`），保证跨月进项票后续制证顺畅。
     - 重号检测：比对当前账套同类型已有发票集合（`(invoiceCode || '') + '::' + invoiceNo`）以及本次文件内部重复发票号；已存在于台账的标记为 `duplicate`（“台账已存在同号发票，自动跳过”），文件内两张独立汇总行重号但关键头信息矛盾的标记为 `error`（阻断或跳过并清晰提示）。

3. **银行流水导入字段映射与双模式金额解析（`mode: 'bank_transaction'`）**：
   - **必选前置控件**：弹窗顶部必须显式选择当前账套已启用且科目映射合法的目标银行账户（`companyAccountId` -> `availableAccounts`；若只有 1 个可用银行账户可默认选中）。
   - **支持两种主流网银金额列结构**（自动识别，也可由用户切换列映射）：
     1. **收支分列模式**：`incomeAmount`（`收入金额`、`贷方发生额`、`贷方金额`、`转入金额`、`收款金额`、`收入`） + `expenseAmount`（`支出金额`、`借方发生额`、`借方金额`、`转出金额`、`付款金额`、`支出`）；同一行严禁收支同时大于 0 或同时为 0。
     2. **单列金额 + 方向/正负模式**：当未同时映射到独立收支两列时，支持映射 `singleAmount`（`交易金额`、`发生额`、`金额`）+ 可选 `direction`（`借贷标志`、`收支方向`、`交易方向`、`收支标志`：识别 `贷`/`收`/`收入`/`转入`/`CR`/`credit` 为收入，`借`/`支`/`支出`/`转出`/`DR`/`debit` 为支出；若无方向列，则正数为收入、负数为支出取绝对值，0 报错）。
   - 其他字段同义词：`transactionDate`（必选：`交易日期`、`记账日期`、`交易时间`、`日期`，必须属于当前开放账期 `period`，否则标记阻断错误）、`serialNo`（`流水号`、`交易流水号`、`银行流水号`、`凭证号`）、`counterparty`（`对方户名`、`对方名称`、`交易对手`、`收(付)方名称`、`对方账号名称`）、`summary`（`摘要`、`交易摘要`、`用途`、`附言`、`备注`）、`balance`（可选：`账户余额`、`余额`、`本次余额`、`交易后余额`，空值保持 `undefined/null` 绝不伪造为 `0`，负数报错）。
   - **流水号缺失兜底与全账套唯一性校验**：
     - 若网银导出表不含流水号列，默认提示需映射流水号列，同时提供显式复选框 **`无银行流水号列时按文件校验值与行号生成确定性流水号`**（例如 `IMP-${period.replace('-', '')}-${checksum.slice(0, 6).toUpperCase()}-${String(rowNumber).padStart(4, '0')}`，确保同一文件重导可被幂等去重拦截）。
     - 重号检测：比对当前账期已有流水 `serialNo` 与文件内重复 `serialNo`（标记 `duplicate` 自动跳过）；同时由于 SQLite `bank_transactions` 表具有 `UNIQUE (company_id, serial_no)` 跨期唯一约束，批量提交时若某行因历史账期重号返回错误，必须捕获并记入该批次的 `failedCount` 与 `failureRows`（提示 `流水号在本账套历史期间已存在`），绝不导致未捕获崩溃。
     - **同步对齐 `src/lib/tauri.ts` 浏览器预览**：在 `create_bank_transaction` / `update_bank_transaction` 中补齐 `company_account_id` 字段持久化及同账套 `serial_no` 唯一性校验，确保桌面端与浏览器预览行为一致。

#### B. 新建共享批量导入弹窗 `src/components/operations/StructuredBatchImportDialog.tsx`
- 复用 `<DocumentDialog width="max-w-5xl">`，严格遵循 `docs/design-system.md` 双主题令牌（零 `shadow-card`、零 `transition-colors`、金额列右对齐 `tabular-nums`）。
- **顶部操作带**：
  - 文件选择按钮（隐藏 `<input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" />`，兼容 Tauri WebView、浏览器预览与 Playwright `setInputFiles`）+ 已选文件名/大小/编码徽章；
  - **`下载标准模板`** 按钮（调用 `exportRowsToXlsx` 即时生成对应模块的标准中文表头 `.xlsx` 示例模板：`销项发票导入模板.xlsx` / `进项发票导入模板.xlsx` / `银行流水导入模板.xlsx`）；
  - 银行流水模式下显示必选 **`目标银行账户`** `<select>`；进项发票模式下显示可选 **`允许归入前期开具的跨月待认证进项票`** 复选框；银行流水未映射流水号列时显示 **`无银行流水号列时按文件校验值与行号生成确定性流水号`** 复选框。
- **紧凑列映射面板**：网格展示目标业务字段 → 当前识别到的源文件表头 `<select>`（必填项标 `*`，未映射必填项高亮提示），修改任意列映射后即时重算下方预检结果。
- **单行内联预检摘要条 + 预览表格**：
  - 单行 `<dl>` 展示：`解析总行`、`可导入（N 张/笔，合计金额 ¥...）`、`重复跳过（M）`、`错误阻断（K）`（严禁用 4 格大框 KPI）；
  - 支持切换筛选 `全部 / 仅看异常与重复 / 仅看可导入`，表格展示前 50 条解析明细及每行状态徽章（`可导入` / `重复跳过` / `错误原因`）。
- **确认写入与导入历史留痕闭环**：
  - 写入按钮规则：当 `可导入条数 > 0` 且 `错误阻断条数 === 0` 时可直接点击 **`确认导入 N 条`**；若既有可导入记录又有错误行，只有当用户显式勾选 **`跳过错误与重复行，仅导入校验通过的 N 条记录`** 时才允许点击导入，严禁默认静默丢弃错误行。
  - 点击导入后弹出 `await confirmAction(...)` 二次确认（明确说明写入当前账套开放账期本地待复核/待匹配台账，不自动认证、不自动生成凭证、不连接外部系统）。
  - 写入执行：
    1. 先调用 `recordLocalImportJob({ companyId, period: periodLabel, moduleName, operation: ..., file })` 在本地文件注册表（SQLite `local_file_records` / 浏览器预览）创建导入批次；
    2. 逐条调用 `invoiceApi.create(...)` 或 `bankTransactionApi.createBankTransaction(...)`（每步检查作用域未漂移），汇总真实成功数 `writtenCount`、失败数 `failedCount`（含预检跳过的错误行或写入期捕获的重号/校验失败行）与 `failureRows`；
    3. 调用 `updateLocalImportJobCommit(job.id, companyId, writtenCount, failedCount, failureRows)` 更新 `/imports` 导入历史状态为 `'已写入'`，并调用 `recordAuditLog(...)` 记录审计日志；
    4. 刷新当前业务工作区列表，关闭弹窗并在工作区顶部 `notice` 展示导入完成摘要（含可跳转 `/imports` 查看批次留痕的入口或清晰提示）。

### 1.4 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- 严禁使用 `window.confirm` / `window.alert` / `window.prompt`（统一用 `confirmAction`）。
- 严禁引入 `shadow-card`（仅弹窗浮层本身的 `shadow-elevated` 允许）、`transition-colors`、顶部 4 格 KPI 框、底部 `<details>规则与日志</details>` 或灰字彩底；`detect.mjs --json src/pages src/components` 必须保持 `[]` 零警告。
- 保持 `360 / 360 / 360` Rust IPC 命令契约不变，且未打开导入弹窗时不触发任何额外后台 IPC 调用，确保 `scripts/verify-source-documents.mjs` 等既有隔离脚本 100% 原样通过。

### 1.5 Codex 必须执行的验收命令与截图产出
- **新增单元测试**：`tests/structured-batch-import.test.mjs`（覆盖：UTF-8/BOM/GB18030 CSV 解码、RFC-4180 引号千分位金额解析、前导说明行跳过与底部合计行过滤、进销项同义词映射、同票多行明细聚合与表头分值核对、无明细汇总票自动补单行、跨期阻断与进项跨月开关、银行收支分列与单列方向/正负双模式、表内与台账重号拦截）。
- **新增 Playwright 端到端专项验收与截图脚本**：`scripts/verify-p5a-batch-import.mjs`（在 `package.json` 注册 `"verify:batch-import": "node scripts/verify-p5a-batch-import.mjs"`），覆盖：
  1. 销项发票 `.xlsx` 多行商品明细聚合批量导入 + 模板下载 + 重号跳过；
  2. 进项发票 `.csv`（含千分位引号金额与中文表头）列映射微调、错误行拦截与勾选仅导入有效行；
  3. 银行流水 `.csv` 单列金额+借贷方向（及收支分列）选定银行账户批量导入 + 写入后在 `/imports`（导入历史）核对 `'已写入'` 状态、成功/失败行数留痕；
  4. 桌面端隔离 IPC 与浏览器预览双模式验证，以及 `1440×900` 浅/深双主题 Axe WCAG AA 零违规与零横向溢出。
- **截图产出**（保存在 `output/playwright/p5a-review/`，8 张 `1440×900` 浅/深色实机截图）：
  1. `output-invoice-import-preview-light.png` / `output-invoice-import-preview-dark.png`（销项发票智能列映射与多行聚合预检弹窗）
  2. `input-invoice-import-errors-light.png` / `input-invoice-import-errors-dark.png`（进项发票行级错误/重号拦截筛选视图）
  3. `bank-statement-import-preview-light.png` / `bank-statement-import-preview-dark.png`（银行流水目标账户选择与收支识别预检弹窗）
  4. `import-history-closed-loop-light.png` / `import-history-closed-loop-dark.png`（导入完成后 `/imports` 导入历史页面展示 `'已写入'` 批次与成功/失败行数留痕）
- **必跑验证命令**：
  - [ ] `npm run build`
  - [ ] `npm test`
  - [ ] `npm run verify:bundle-size`
  - [ ] `npm run verify:modules`
  - [ ] `npm run verify:source-reachability`
  - [ ] `npm run verify:live-module-data`
  - [ ] `npm run verify:batch-import`（即 `node scripts/verify-p5a-batch-import.mjs`）
  - [ ] `node scripts/verify-source-documents.mjs`
  - [ ] `node scripts/verify-reconciliation.mjs`
  - [ ] `node scripts/verify-voucher-entry-interactions.mjs`
  - [ ] `npm run verify:route-content`
  - [ ] `npm run verify:routes`
  - [ ] `npm run verify:accessibility`
  - [ ] `npm run verify:production-routes`
  - [ ] `detect.mjs --json src/pages src/components`（输出 `[]` 零警告）
  - [ ] `git diff --check`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

- **修改 / 新增文件清单**：
  - 新增 `src/lib/structuredBatchImportWorkflow.js`、`src/components/operations/StructuredBatchImportDialog.tsx`、`src/components/operations/ImportFailuresDialog.tsx`。
  - 修改 `src/lib/localFileRegistry.ts`、`src/lib/tauri.ts`；修改 `src/pages/operations/{OutputInvoice,InputInvoice,BankStatement,VoucherEntry,FileCenter}Workspace.tsx`。
  - 新增 `tests/structured-batch-import.test.mjs`、`scripts/verify-p5a-batch-import.mjs`；在 `package.json` 注册 `verify:batch-import`。未改依赖、锁文件、Rust、路由或导航。
- **核心实现说明（解析编码 / 智能列映射 / 聚合与去重 / 留痕闭环）**：
  - 本地首工作表读取和 RFC‑4180 CSV 状态机复用到文件登记预览；UTF‑8（含 BOM）优先，解码失败回退 GB18030。文件、行数、列数限额和前导表头识别均有测试；剔除末尾汇总行而不掐掉中间业务行。
  - 发票使用同义词映射、同代码号码分组、Decimal 分位核对、汇总单行补明细及账套同类型去重；进项跨月是显式选项，保留真实票面日期，后续凭证草稿默认使用所属账期期末。
  - 银行仅接收已启用且科目映射有效的目标账户，识别收支分列与单列方向／符号；未提供的余额保持空，基于文件 SHA‑256 与行号的流水号兜底默认关闭。本期和文件内重号跳过；跨期唯一冲突记为该行失败。浏览器新建、编辑入口持久化账户 ID，并按账套校验流水号唯一性。
  - 预检、明确勾选跳错和二次确认之后才登记批次并逐条写入；切换账期不继续发送下一笔，原会话可记录原批次已完成结果。已写入状态、成功／失败／跳过计数和失败原行号可在 `/imports` 查看，另留批次审计。发票和流水维持待复核／待认证或待匹配，不自动认证、制证、过账或连接外部渠道。
- **实跑验证命令与原始结果（不得臆测，必须为最后一次改码后实跑输出）**：
  - `npm run build`：通过。 `npm test`：710 通过，0 失败，0 跳过；含本单新增 8 项。
  - `npm run verify:bundle-size`：通过；最大应用块 322,997 B，PDF 引擎非首屏，离线资源检查通过。
  - `npm run verify:modules`：137 路由／107 专用模块／25 核心入口。 `npm run verify:source-reachability`：287/287 可达，0 不可达。 `npm run verify:live-module-data`：360/360/360，0 IPC 差异。
  - `npm run verify:batch-import`：浏览器浅、深及桌面隔离 IPC 场景通过，17 个 Axe／溢出场景，8 张截图；验证取消、模板下载、查重、账期切换、人工复核后跨月来源预填及批次失败详情。
  - `node scripts/verify-source-documents.mjs`、`node scripts/verify-reconciliation.mjs`、`node scripts/verify-voucher-entry-interactions.mjs`：全部通过，既有断言未修改。
  - `npm run verify:route-content`：137 条路由，0 失败。 `npm run verify:routes`：548 个宽窄屏浅深色场景，0 失败。 `npm run verify:accessibility`：274 个场景，0 失败。
  - `npm run verify:production-routes`：通过；137 条路由、1,096 个直达或刷新场景，0 失败，0 外部请求，0 提前加载 PDF 引擎，构建指纹 `87f8408b826f7610`。[生产路由报告](../../output/verification/2026-12-19-p5a/final/production-routes.json)。
  - `detect.mjs --json src/pages src/components`：`[]`；`git diff --check`：通过，无输出。最终 16 项均退出 0；本轮 639 个源码、测试及构建配置文件指纹未变。[逐项命令、退出码及日志](../../output/verification/2026-12-19-p5a/final/results.json)。
- **截图与自检记录**：
  - Playwright Chromium 真实渲染，1440×900，浅／深各 4 张；另测 390px 滚动区。无 Axe 违规、横向溢出、页面错误或外部请求。[实测报告](../../output/playwright/p5a-review/report.json)。
  - 销项发票聚合：[浅色](../../output/playwright/p5a-review/output-invoice-import-preview-light.png) / [深色](../../output/playwright/p5a-review/output-invoice-import-preview-dark.png)。
  - 进项发票异常和重号：[浅色](../../output/playwright/p5a-review/input-invoice-import-errors-light.png) / [深色](../../output/playwright/p5a-review/input-invoice-import-errors-dark.png)。
  - 银行账户和收支预检：[浅色](../../output/playwright/p5a-review/bank-statement-import-preview-light.png) / [深色](../../output/playwright/p5a-review/bank-statement-import-preview-dark.png)。
  - 导入历史写入留痕：[浅色](../../output/playwright/p5a-review/import-history-closed-loop-light.png) / [深色](../../output/playwright/p5a-review/import-history-closed-loop-dark.png)。
- **遗留风险 / 待 Antigravity 确认事项**：
  - 批次逐条提交，不跨记录回滚；若退出应用或会话失效，已在途或已提交的记录可能保留，而批次结果可能未完成登记。现有发票命令没有数据库级重号唯一约束，弹窗预检和写入前复查不能替代跨客户端的原子查重。
  - 桌面验证使用 IPC 隔离 mock，未使用生产账套或安装包。Vite 仍报告已存在的 PDF 第三方按需块告警（556,947 B）；没有放宽应用块门禁。

---

## Section 3：Antigravity 验收签收区（由 Antigravity 审查后填写）

- [x] 核对 `.xlsx` / `.csv`（含 UTF-8/BOM/GB18030 与 RFC-4180 引号千分位金额）解析及表头/合计行过滤单测通过（`tests/structured-batch-import.test.mjs` 新增 8 项单测，`npm test` 710/710 通过，含 25 MB / 10,000 行 / 128 列上限与 Excel 长号精度保护）
- [x] 核对销项/进项多行聚合、明细与表头分值一致、重号跳过、跨期阻断及进项跨月开关与后续制证预填兼容（`VoucherEntryWorkspace.tsx` 跨月进项草稿 `voucherDate` 默认落至 `period.end_date`）
- [x] 核对银行流水目标账户必选、收支分列与单列方向/正负双模式、缺失流水号确定性兜底与跨期唯一约束异常捕获（`tauri.ts` 浏览器预览同步持久化 `company_account_id` 并按账套校验 `serial_no` 唯一性）
- [x] 核对写入后 `/imports` 导入历史 `'已写入'` 状态、成功/失败行数及审计日志闭环（含 `ImportFailuresDialog.tsx` 失败原行号明细回溯）
- [x] 核对 `360 / 360 / 360` Rust IPC 契约不变、零原生弹窗、`detect.mjs` 输出 `[]` 零警告
- [x] 独立复跑构建、单测、专项脚本与目视检查 `output/playwright/p5a-review/` 8 张浅/深色截图无问题（`npm run build` 2.98s、`npm test` 710/710、`verify:bundle-size` 126 块最大 `322,997 B`、`verify:modules` 107/137/25、`verify:source-reachability` 287/287、`verify:live-module-data` 360/360/360、`git diff --check` 无输出）
- 验收结论：**通过（Accepted，2026-12-19）**
