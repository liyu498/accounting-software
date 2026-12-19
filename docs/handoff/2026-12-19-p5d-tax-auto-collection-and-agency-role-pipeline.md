# P5-D 工单：账表自动取数计税预检与代账首页四岗流水线协同（Phase-5 / 专项 B 收官单）

- **状态**：待 Codex 执行
- **分支 / 基线**：`codex/release-1.0.0-readiness` @ `8a38c18`
- **前置工单**：
  - `P5-A`（`b61b93c`）：`.xlsx` / `.csv` 发票与银行流水智能列映射批量导入闭环
  - `P5-B`（`dc7aa72`）：本地发票批量审核 + 确定性 `MatchingRule` 批处理制证引擎
  - `P5-C`（`8a38c18`）：`1002` 银企自动对账（含银行存款余额调节表预检）与 `1122/2202` 往来 FIFO 自动核销
- **硬约束**：
  - 严禁修改 `src-tauri/` 或新增/删除 Rust IPC 命令，保持 `360 / 360 / 360` 前端/注册/归属一致。
  - 严禁新增 npm 依赖或修改锁文件；严禁改动既有 `137` 路由表与 `25` 壳导航路径。
  - 严禁使用 `window.alert` / `window.confirm` / `window.prompt`。
  - 严禁出现 `shadow-card`、`transition-colors`、4 宫格 KPI 卡片堆砌、`<details>规则与日志</details>` 或其他 AI 模板装饰；`detect.mjs` 必须输出 `[]`。
  - 严禁自动登录税局、抓取外部网页或真实外部申报提交；计税结果仅用于**本地取数预检与申报底稿草拟**，确认/提交/回执同步继续走既有人工闭环。
  - **完成后不要 `git commit` 或 `git push`**，在 Section 2 回填完整证据后交回 Antigravity 验收。

---

## Section 1：任务说明与实现要求（Antigravity 制定）

本单作为 **Phase-5（真财税自动化与代账批处理闭环）收官单**，打通“账表数据 → 计税底稿预检”与“多户代账四岗协同流水线”最后两公里，包含 **Part A（`/tax/workspace` 账表自动取数计税预检）** 与 **Part B（`/` 代账首页四岗流水线进度看板与一键直达/派工协同）**。

### Part A：`/tax/workspace` 账表自动取数与计税预检闭环

1. **纯工作流模块 `src/lib/taxAutoCollectionWorkflow.js`**（ESM `.js`，整数分运算，零 DOM / Tauri 依赖）
   - 统一导出纯函数，输入当前 `company`、`period`、本期及历史相关账表快照（`invoices`、`payrollRecords`、`socialSecurityRecords`、`documentRecords`、`trialBalance`、`balanceSheet`、`incomeStatement`、`vouchers`、`existingTasks`）以及用户显式选择的配置项（`surchargeRate`、`surchargeHalfReduction`、`smallScaleExemptionEnabled`、`citEffectiveRate`），输出各税种/申报表的预检候选行、汇总统计（单行 `<dl>` 所需字段）、风险明细和可写入的 `TaxDeclarationTask` payload。
   - **纳税人资格与各税种核算规则**（必须严格按 `company.tax_type` 区分一般纳税人 `general` 与小规模纳税人 `small`，禁止静默猜税政）：
     - **增值税（`增值税及附加` / `增值税纳税申报表`）**：
       - **一般纳税人（`general`）**：`taxableAmount` = 本期已核验（`verified` / `matched`）销项发票不含税金额合计；`outputTax` = 销项税额合计；`deductionAmount` = 本期已核验进项发票税额合计；`payableAmount = max(0, outputTax - inputTax)`。若 `inputTax > outputTax`，`payableAmount` 必须为 `0`（严禁负数应纳税额），并在 `sourceSnapshot` 明确记录 `期末留抵税额 ¥...`。
       - **小规模纳税人（`small`）**：`taxableAmount` = 本期已核验销项发票不含税金额合计；`deductionAmount = 0`（小规模不得抵扣进项）；默认 `payableAmount` = 销项税额合计。弹窗提供显式开关「小微免征增值税测算模拟」（**默认关闭**），仅在用户勾选时才模拟免税并记录免征依据说明。
     - **附加税费（`城市维护建设税及教育费附加申报表`）**：
       - 基于本期测算出的应纳增值税 `vatPayable` × 弹窗显式可选附加税率（`12%` 市区 `[7%+3%+2%]` / `10%` 县城 `[5%+3%+2%]` / `6%` 其他）。
       - 提供显式勾选框「小微/小规模减半征收（50%）」：`taxableAmount = vatPayable`，`deductionAmount = 减半减免额（勾选时）`，`payableAmount = 净应纳附加税费`。
     - **个人所得税（`扣缴个人所得税报告表`）**：
       - 来自本期 `payrollRecords`：`taxableAmount` = `baseSalary + bonus` 合计，`deductionAmount` = `socialPersonal` 合计，`payableAmount` = `taxAmount` 合计。
     - **社保费（`社会保险费申报表`）**：
       - 来自本期 `socialSecurityRecords`：`taxableAmount` = `contributionBase` 合计，`deductionAmount = 0`，`payableAmount` = `companyAmount + personalAmount` 合计；公积金 `fundAmount` 仅在 `sourceSnapshot` 单独列示，不混入社保应缴金额。
     - **印花税（`印花税纳税申报表`）**：
       - 来自本期 `documentRecords` 中 `stampTaxRate != null && stampTaxRate > 0` 的单据：`taxableAmount` = `amount` 合计，`deductionAmount = 0`，`payableAmount` = 逐笔按分四舍五入后汇总 `amount * stampTaxRate`。
     - **企业所得税（`企业所得税月(季)度预缴纳税申报表`）**：
       - `taxableAmount` = 本期营业收入，`deductionAmount` = 本期成本费用合计（亏损时如实展示利润为负且应纳税额为 `0`），`accountingProfit = revenue - costAndExpense`，`payableAmount = max(0, accountingProfit * citEffectiveRate)`。
       - 弹窗提供显式可选实际税负率（`5%` 小微常见优惠税负 / `25%` 标准税率），并在 `sourceSnapshot` 明确标注 `本地预估测算` 及利润取数来源（`利润表取数` vs `科目余额表损益估算`）。
     - **财务报表报送（`财务报表报送登记`，`view: finance`）**：
       - `taxableAmount = balanceSheet.total_assets`，`deductionAmount = 0`，`payableAmount = 0`（保持与 `taxWorkflow.js:72` 一致，不计入税款合计）。
       - 检核 `balanceSheet.is_balanced` 与 `trialBalance.is_balanced`；若任一不平衡，计入 `riskCount`。
   - **风险与锁定保护**：
     - 统计本期未审核（`pending` / `rejected`）发票、未过账/草稿（`draft`）凭证、资产负债表或试算表不平衡项并计入 `riskCount`：`riskCount > 0` → `validationStatus: 'review_required'`，`riskCount === 0` → `validationStatus: 'passed'`，`collectStatus: 'collected'`。
     - **只读锁定保护**：若 `(taxType, formName)` 已存在对应申报任务且 `!canEditTaxTask(existing)`（即 `confirmed` / `submitted` / `completed` / `archived`），必须标记该行为 `已确认/已提交锁定，跳过`（默认禁用勾选），严禁覆盖历史定稿或已提交数据。

2. **预览弹窗 `src/components/operations/TaxAutoCollectionDialog.tsx` 与入口接线 `src/pages/tax/TaxWorkspace.tsx`**
   - **关键验证器红线（务必逐条核对）**：
     1. **首屏零额外 IPC**：`scripts/verify-tax-workspaces.mjs` 在 `/tax/workspace` 首屏挂了严格隔离 Mock（`window.__taxUnexpected`）。所有跨模块读取（`get_invoices`、`get_payroll_records`、`get_social_security_records`、`get_document_records`、`get_trial_balance`、`get_balance_sheet`、`get_income_statement`、`query_vouchers`）**只能在用户点击打开 `TaxAutoCollectionDialog` 后触发**，挂载 `TaxWorkspace.tsx` 时不得增加任何 IPC 调用。
     2. **触发按钮文案必须是 `账表自动取数`**：严禁使用 `重新取数` 或 `刷新事项`（`scripts/verify-tax-workspaces.mjs:97` 会点击 `/^(刷新事项|重新取数)$/` 并断言 `upsert_tax_declaration_task` 调用次数为 `0`）。
     3. **保留全部 `verify-live-module-data.mjs` 必需代码片段**：`useTaxData()`、`automationApi.upsertTaxDeclarationTask(input)`、`<TaxTaskDocument task={viewing}`、`assertTaxSnapshotCurrent`、`automationApi.confirmTaxDeclarationTask`、`if(!external||!ack||!ready`、`automationApi.submitTaxDeclarationTask`、`automationApi.syncTaxDeclarationReceipt`。
   - 弹窗内包含：
     - 显式计税口径配置区（附加税率、减半征收、小规模免征模拟开关、企业所得税预估税率）及「按口径重算」实时刷新；
     - 单行 `<dl>` 汇总（待写入条数、税款合计测算、留抵/风险项、已锁定跳过数），严禁 4 宫格 KPI；
     - 可勾选预览表格（税种/表名、计税依据、扣除/减免、应纳/应缴测算、取数来源与风险说明、写入状态/锁定提示）；
     - 点击「写入所选申报草稿」后逐条调用既有 `automationApi.upsertTaxDeclarationTask(...)`，若中途失败立刻停下并明确报告已写入条数与失败原因；完成后写入一条操作审计日志（`账表自动取数计税预检`）并刷新列表。

3. **浏览器预览一致性 `src/lib/tauri.ts`**
   - 将 `browserInvoke` 中的 `get_document_records` 改为读取 `readBrowserDocumentData(browserStorage()).documentRecords` 并按 `companyId`、`period` 过滤（与 `src/lib/useDocumentRecords.ts` 完全对齐），确保印花税取数在浏览器预览和桌面端表现一致。
   - 若浏览器预览 `get_income_statement` 返回空 `items`，在 `taxAutoCollectionWorkflow.js`（或 `tauri.ts`）基于 `trial_balance` / 已审核凭证透明估算本期损益，并在 `sourceSnapshot` 明确标记 `科目余额表损益估算`，严禁伪造固定假数据。

---

### Part B：代账机构首页 `Welcome.tsx`（`/`）四岗流水线进度看板与一键直达/派工协同

1. **纯工作流模块 `src/lib/agencyRolePipelineWorkflow.js`**（ESM `.js`，零 DOM / Tauri 依赖）
   - 基于既有 `AgencyCompanyProgress`（`src/lib/agencyCompanyProgress.js`）字段确定性归类每户正常账套的**当前主卡点岗位**及直达路由（首屏零新增 IPC）：
     1. `risk`（`风险阻断`）：`riskCount > 0` → 目标路由 `/risk-check`，动作文案 `直达风控`
     2. `collect`（`收票采集岗`）：`invoiceCount === 0 || invoicePendingCount > 0` → 目标路由 `/invoices/output`，动作文案 `直达收票`
     3. `bookkeep`（`记账制证岗`）：`voucherCount === 0` → 目标路由 `/vouchers`，动作文案 `直达制证`
     4. `review`（`审核结账岗`）：`approvedVoucherCount < voucherCount` → 目标路由 `/vouchers`，动作文案 `直达审核`
     5. `tax`（`计税申报岗`）：`taxTaskCount === 0 || declaredTaxTaskCount < taxTaskCount || paidTaxTaskCount < taxTaskCount` → 目标路由 `/tax/workspace`，动作文案 `直达报税`
     6. `done`（`本期已闭环`）：全部环节完成且 `taxTaskCount > 0 && declaredTaxTaskCount >= taxTaskCount && paidTaxTaskCount >= taxTaskCount` → 目标路由 `/dashboard`，动作文案 `查看总览`
   - 同时输出每户四岗阶段状态（`收票` / `制证` / `审核` / `报税` 各自的 `pending` / `active` / `done` / `blocked`）、筛选桶计数（`all`、`collect`、`bookkeep`、`review`、`tax`、`risk`、`done`），以及批量派工/催办载荷构建函数 `buildAgencyDispatchPayload(...)`。

2. **首页 `src/pages/Welcome.tsx` 改造（`accountView === 'progress'`）**
   - 在 `客户进度` 表格上方新增一条克制紧凑的**四岗流水线筛选条**（Segmented Pills，展示实时计数与 `tabular-nums`：`全部` / `1 收票采集` / `2 记账制证` / `3 审核结账` / `4 计税申报` / `风险阻断` / `本期已闭环`），严格遵循极简 1px 描边风格，严禁堆砌 KPI 卡片。
   - **保留既有表格 `<th>` 表头签名不变**（`客户账套` / `纳税人资格` / `账期` / `资料采集` / `账务进度` / `申报进度` / `缴款进度` / `风险` / `操作`），确保 `verify:route-content` 表头唯一性 100% 通过。
   - 在每户 `客户账套` 单元格副信息行（或 `资料采集` / 移动端卡片）紧凑展示当前四岗微状态点/当前岗位标签；扩展 `handleSelectCompany(companyId, targetPath = '/dashboard')`，确保选中账套、拉取账期并切换至该客户对应活跃账期后再跳转 `targetPath`；每行操作列与移动端卡片增加一键直达按钮（如 `直达收票` / `直达制证` / `直达报税` / `直达风控`），同时保留原有 `进入` 与行操作菜单。
   - 当勾选多户或点击行菜单「岗位催办/派工」时，支持打开 `src/components/operations/AgencyPipelineDispatchDialog.tsx`。

3. **派工/催办弹窗 `src/components/operations/AgencyPipelineDispatchDialog.tsx`**
   - 支持单户或批量勾选账套发起本地岗位协同派工/催办（选择目标岗位 `收票采集岗` / `记账制证岗` / `审核结账岗` / `计税申报岗`、责任人/接收人备注、截止日期、催办说明）。
   - 调用既有 `agencyApi.createCollaborationItem(...)`（若 `src/lib/tauri.ts` 浏览器预览尚未支持 `create_agency_collaboration_item` / `get_agency_collaboration_items` 持久化，一并补齐预览存储对齐桌面端字段与校验）。
   - 成功后给出页内反馈条并清空本次弹窗状态，记录审计日志；严禁任何原生弹窗。

---

### 测试、验证与截图要求

1. **新增单元测试 `tests/tax-auto-collection-and-agency-pipeline.test.mjs`**：
   - 一般纳税人销项/进项抵扣与 `进项 > 销项` 留抵场景（`payableAmount === 0` 且快照含留抵税额）；
   - 小规模纳税人默认不抵扣进项 + 显式免征模拟开关开启/关闭对照；
   - 附加税费 3 档税率与 50% 减半征收分值舍入；
   - 个税（工资表）、社保费（含公积金单独标注不混入）、印花税（文档税率筛选与分值舍入）、企业所得税（盈利/亏损与估算口径标注）、财报报送（`payableAmount === 0` 且不平衡计入风险）；
   - 未审核发票/草稿凭证风险计数、`validationStatus: 'review_required'`，以及 `confirmed`/`submitted` 既有任务只读锁定不覆盖；
   - 四岗流水线 6 类状态归类（`risk` 优先于其他阶段、`collect`、`bookkeep`、`review`、`tax`、`done`）、直达路由与批量派工载荷构建。
2. **新增 Playwright 专项脚本 `scripts/verify-p5d-tax-and-agency-pipeline.mjs`**（在 `package.json` 注册 `"verify:tax-pipeline"`）：
   - 覆盖 `/tax/workspace` 账表自动取数（预览、口径切换、留抵/风险/锁定展示、写入后列表更新）与 `/` 四岗流水线筛选、一键直达、派工弹窗提交；
   - 校验 `1440×900` 与 `390×844`、浅/深双主题下 Axe WCAG 2.1 AA 零严重/关键问题、零横向溢出、零控制台报错、首屏零意外 IPC；
   - 输出 **8 张 `1440×900` 截图** 到 `output/playwright/p5d-review/`：
     - `tax-auto-collection-preview-light.png` / `tax-auto-collection-preview-dark.png`
     - `tax-workspace-after-collection-light.png` / `tax-workspace-after-collection-dark.png`
     - `agency-role-pipeline-board-light.png` / `agency-role-pipeline-board-dark.png`
     - `agency-pipeline-dispatch-dialog-light.png` / `agency-pipeline-dispatch-dialog-dark.png`
3. **必跑验证清单**：
   - `npm test`
   - `npm run verify:tax-pipeline`
   - `node scripts/verify-tax-workspaces.mjs`
   - `npm run verify:auto-reconcile`
   - `npm run verify:rule-batch`
   - `npm run verify:batch-import`
   - `npm run build`
   - `npm run verify:bundle-size`
   - `npm run verify:modules`
   - `npm run verify:source-reachability`
   - `npm run verify:live-module-data`
   - `npm run verify:route-content`
   - `npm run verify:routes`
   - `npm run verify:accessibility`
   - `npm run verify:production-routes`
   - `node '/Users/liyu/.gemini/config/plugins/migrated-settings/skills/impeccable/scripts/detect.mjs' --json '/Users/liyu/Documents/Codex/accounting software/src/pages' '/Users/liyu/Documents/Codex/accounting software/src/components'`（期望 `[]`）
   - `git diff --check`

---

## Section 2：Codex 完工回填区（由 Codex 完成后填写）

**改动文件清单**

- 修改：`src/pages/tax/TaxWorkspace.tsx`、`src/pages/Welcome.tsx`、`src/lib/tauri.ts`、`package.json`。
- 新增工作流和界面：`src/lib/taxAutoCollectionWorkflow.js`、`src/lib/agencyRolePipelineWorkflow.js`、`src/components/operations/TaxAutoCollectionDialog.tsx`、`src/components/operations/AgencyPipelineDispatchDialog.tsx`。
- 新增验证：`tests/tax-auto-collection-and-agency-pipeline.test.mjs`、`scripts/verify-p5d-tax-and-agency-pipeline.mjs`。

**关键实现摘要**

- 税务工作台新增 `账表自动取数`。仅弹窗打开后读取当前账套账期的发票、工资、社保、单据、报表和全量分页凭证；首屏既有 IPC 与手工确认、提交、回执闭环不变。
- 七项候选按分计算。一般纳税人抵扣并显示留抵；小规模不抵扣，免征模拟默认关闭。附加税和企税税率须显式选择；工资预扣、社保公积金分列、印花税逐笔舍入、财报不计入应缴合计。利润表缺少有效取数时按科目本期净发生额估算并标明来源。
- 记录未核验发票、草稿凭证及报表不平衡风险；锁定事项不进入写入集合。确认后重读来源及目标，逐项写入草稿，中途失败即停，报告已写入条数；汇总操作审计后刷新。无自动税局操作。
- 首页复用 `AgencyCompanyProgress`，保持既有表头和导航，按优先级展示六类卡点、四岗微状态和筛选计数；直达前等待目标账套期间加载及切换。单户与批量派工以既有协同事项落库并记录审计，不向接收人发送通知。
- 浏览器预览按账套、账期读取既有单据存储，返回原 IPC 字段形状；协同事项沿用原预览存储，同步校验必填项及状态、创建默认值和列表筛选。不改 Rust、依赖、锁文件、路由、壳导航或旧专项脚本。

**命令与验证结果表**

基线 `8a38c18`；最终实跑 2026-12-19 14:39–14:45 UTC。下列 17 项均退出 0，验收前后源码指纹一致。原始日志位于 `output/verification/2026-12-19-p5d/accepted/`；命令、退出码、耗时和指纹见 [results.json](../../output/verification/2026-12-19-p5d/accepted/results.json)。

| 命令 | 实跑结果 |
| --- | --- |
| `npm test` | 731 项通过、0 失败，含 8 项新增测试。 |
| `npm run verify:tax-pipeline` | 8 张截图；16 个浅／深色、桌面／窄屏 Axe 与溢出场景，0 违规、0 溢出、0 控制台错误、0 外部请求；两种主题各写入 4 项草稿、保留 2 项锁定任务、派工 2 户；隔离 IPC 首屏 0 意外调用，模拟第二项失败后未继续写入。 |
| `node scripts/verify-tax-workspaces.mjs` | 原脚本未改，162 场景、5 次 XLSX 下载；`refreshIsReadOnly: true`。 |
| `npm run verify:auto-reconcile` | 通过，14 项 Axe 与溢出检查。 |
| `npm run verify:rule-batch` | 通过，10 项审计检查。 |
| `npm run verify:batch-import` | 通过，17 项审计检查。 |
| `npm run build` | 通过，仅保留既有 pdfjs vendor 体积告警。 |
| `npm run verify:bundle-size` | 130 个应用 chunk；最大应用 chunk 337,808 B，pdfjs vendor 556,947 B；不急载 PDF，离线资源完整。 |
| `npm run verify:modules` | 137 路由、107 专用模块、25 个核心壳导航。 |
| `npm run verify:source-reachability` | 302/302 个源文件可达，0 不可达。 |
| `npm run verify:live-module-data` | 360 / 360 / 360 IPC，0 遗漏；既有税务代码锚点通过。 |
| `npm run verify:route-content` | 137 路由，120 正式路径、17 重定向，0 失败。 |
| `npm run verify:routes` | 548 场景，0 失败。 |
| `npm run verify:accessibility` | 274 场景，0 失败、0 重试。 |
| `npm run verify:production-routes` | 生产包 `10121fa842b5c554`，1,096 场景，0 失败、0 外部请求、0 PDF 急载。 |
| `detect.mjs --json（工单所列绝对路径）` | 原始输出 `[]`。 |
| `git diff --check` | 退出码 0、无输出；另核对未追踪文件行尾空白和 EOF 换行。 |

**截图路径清单**

`output/playwright/p5d-review/` 内 8 张 1440×900 实机截图。附加 390×844 自动化场景未占用截图名，检测结果见 [专项报告](../../output/playwright/p5d-review/report.json)。

- 税务账表取数预检：[浅色](../../output/playwright/p5d-review/tax-auto-collection-preview-light.png) / [深色](../../output/playwright/p5d-review/tax-auto-collection-preview-dark.png)。
- 写入草稿后的税务工作台：[浅色](../../output/playwright/p5d-review/tax-workspace-after-collection-light.png) / [深色](../../output/playwright/p5d-review/tax-workspace-after-collection-dark.png)。
- 机构首页四岗看板：[浅色](../../output/playwright/p5d-review/agency-role-pipeline-board-light.png) / [深色](../../output/playwright/p5d-review/agency-role-pipeline-board-dark.png)。
- 批量催办／派工弹窗：[浅色](../../output/playwright/p5d-review/agency-pipeline-dispatch-dialog-light.png) / [深色](../../output/playwright/p5d-review/agency-pipeline-dispatch-dialog-dark.png)。

**遗留风险 / 待 Antigravity 确认事项**

- 计税仅为本地预估与草拟；税负率、减免和外部申报资格需人工确认。试算表估算按已识别末级损益科目的本期净发生额，不替代法定利润表或申报数据。
- 沿用单笔 IPC，批量写入不是整批事务；失败前已写入的条目不会回滚。派工的截止日期和说明随事项标题存储，不创建外发通知或独立截止日期任务。
- 截图使用本机 Chromium，专项包含本地预览数据与隔离 IPC，不代表生产账套或外部渠道联调。既有离线 PDF vendor 体积告警仍在；未修改阈值。
- 未暂存、提交或推送。Section 1 与 Section 3 原样保留，等待 Antigravity 签收。

---

## Section 3：Antigravity 验收签收区（由 Antigravity 审查后填写）

- [x] 核对 `taxAutoCollectionWorkflow.js` 一般/小规模增值税、留抵不负、附加税 3 档税率与 50% 减半、个税、社保（公积金单列）、印花税、企税估算（利润表/科目余额表双来源）、财报报送平衡校验及锁定任务只读保护单测全部通过（`tests/tax-auto-collection-and-agency-pipeline.test.mjs` 8 项新单测全过）
- [x] 核对 `TaxWorkspace.tsx` 触发按钮为 `账表自动取数`、首屏零额外 IPC（`verify-tax-workspaces.mjs` 162 场景、`5` 次 XLSX 下载、`refreshIsReadOnly: true` 原样通过）、全部 8 处 `verify-live-module-data.mjs` 锚点保留
- [x] 核对 `agencyRolePipelineWorkflow.js` 与 `Welcome.tsx` 四岗流水线 6 类归类与筛选条、保留既有 `<th>` 表头签名、一键直达对应账套活跃账期及岗位工作台、`AgencyPipelineDispatchDialog.tsx` 单户/批量本地协同派工与审计闭环通过实机验证
- [x] 核对 `src/lib/tauri.ts` 浏览器预览 `get_document_records` 与协同事项 CRUD/筛选已对齐桌面端数据结构与校验规则
- [x] 核对 `360 / 360 / 360` Rust IPC 契约不变、`137` 路由与 `302 / 302` 源码可达不变、零原生弹窗、`detect.mjs` 输出 `[]` 零警告
- [x] 独立复跑 `npm test`（`731 pass / 0 fail / 0 skipped`）、`npm run verify:tax-pipeline`（8 张截图、16 项 Axe/溢出检查 0 违规）、`node scripts/verify-tax-workspaces.mjs`（162 场景通过）、`git diff --check`、`npm run build`（`2.91s`）、`npm run verify:bundle-size`（最大应用 chunk `assets/index-DgY_cgfo.js` `337,808 B`）、`verify:modules`、`verify:source-reachability`、`verify:live-module-data`、`detect.mjs` 全部通过，并目视检查 `output/playwright/p5d-review/` 全部 8 张 `1440×900` 浅/深色截图无问题
- 验收结论：**通过（Accepted，2026-12-19）**
