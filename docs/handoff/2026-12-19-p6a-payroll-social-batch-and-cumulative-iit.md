# P6-A 工单：薪资社保月度沿用批生成、社保扣除联动与累计预扣法个税本地测算（Phase-6 / 专项 C 首单）

- **状态**：待 Codex 执行
- **分支 / 基线**：`codex/release-1.0.0-readiness` @ `01009fc`
- **专项 C（Phase-6：月度高频业务批处理与代账机构经营闭环）规划**：
  - **`P6-A`（本单）**：薪资社保月度沿用批生成 + 社保个人扣除联动 + 中国居民综合所得累计预扣法个税本地测算
  - `P6-B`：存货成本批量结转与固定资产卡片 `.xlsx` / `.csv` 批量建卡
  - `P6-C`：单账套期末一站式结账流水线向导（折旧/薪资/成本/损益顺序编排与勾稽核验）
  - `P6-D`：代账机构服务合同批量生成月度应收账单、续费提醒与收费开票协同
- **硬约束**：
  - 严禁修改 `src-tauri/` 或新增/删除 Rust IPC 命令，保持 `360 / 360 / 360` 前端/注册/归属一致。
  - 严禁新增 npm 依赖或修改锁文件；严禁改动既有 `137` 路由表与 `25` 壳导航路径。
  - 严禁使用 `window.alert` / `window.confirm` / `window.prompt`。
  - 严禁出现 `shadow-card`、`transition-colors`、4 宫格 KPI 卡片堆砌、`<details>规则与日志</details>` 或其他 AI 模板装饰；`detect.mjs` 必须输出 `[]`。
  - 严守本地边界：严禁宣称已完成自然人电子税务局核验、申报扣款或银行发薪；个税试算必须明确标注为**基于本地已登记年内累计数据的预估测算**，最终申报以自然人电子税务局为准。
  - **完成后不要 `git commit` 或 `git push`**，在 Section 2 回填完整证据后交回 Antigravity 验收。

---

## Section 1：任务说明与实现要求（Antigravity 制定）

### Part A：纯工作流模块 `src/lib/personnelBatchWorkflow.js`（ESM `.js`，`decimal.js` `ROUND_HALF_UP` 整数分运算，零 DOM / Tauri 依赖）

1. **期次辅助函数**
   - `previousMonthLabel(period)`：严格校验 `YYYY-MM`（非 `0000`、`01..12`），返回上一自然月（如 `2026-01` → `2025-12`，`2026-11` → `2026-10`）。
   - `ytdPriorMonths(period)`：返回同一自然年内从 `YYYY-01` 至上月的有序月份数组；当月为 `01` 月时返回 `[]`。

2. **社保公积金月度批生成规划 `planSocialSecurityBatch({ companyId, period, employees, currentRecords, previousRecords, mode, defaults })`**
   - 仅纳入本账套 `employmentStatus === '在职'` 且未填 `entryDate` 或 `entryDate.slice(0, 7) <= period` 的人员；自动排除 `离职`、`停用` 及入职晚于当期的人员。
   - 若当期已存在 `voucherId` 或 `status === '已生成凭证'`，标记整批只读锁定，禁止生成任何写入 payload。
   - 当期已有记录的员工标记为 `已存在，跳过`（不覆写既有登记）。
   - 两种显式模式：
     - `copy_previous`（沿用上期缴费）：从上期 `previousRecords` 复制同员工 `city`、`contributionBase`、`companyAmount`、`personalAmount`、`fundAmount` 生成新增草拟行；上期无记录的新入职员工标记为 `上期无记录，跳过（可切换按费率初始化或单笔新增）`。
     - `rate_init`（按统一基数与显式费率初始化）：使用用户在弹窗中**显式输入**的 `city`、`contributionBase`、单位社保比例、个人社保比例、单位公积金比例（**严禁硬编码默认城市强制费率**，比例须由用户显式填写并确认），逐项按分 `ROUND_HALF_UP` 计算金额。

3. **中国居民综合所得累计预扣法个税测算 `calculateCumulativeWithholdingIit({ ytdGrossCents, ytdSocialPersonalCents, ytdSpecialDeductionCents, ytdPaidTaxCents, taxableMonths })`**
   - 全部参数使用精确分值（非负整数/Decimal 分，`taxableMonths` 为 `1..12` 正整数）。
   - 基本减除费用 = `500000 × taxableMonths`（即 `5,000 元/月`）。
   - 累计应纳税所得额 = `max(0, ytdGrossCents - 500000 * taxableMonths - ytdSocialPersonalCents - ytdSpecialDeductionCents)`。
   - 严格采用中国现行 7 级综合所得年度累计预扣率表（以分为单位精确比较，消除浮点边界误差）：
     - `≤ 3,600,000`（`36,000 元`）：`3%`，速算扣除数 `0`
     - `(3,600,000, 14,400,000]`（`144,000 元`）：`10%`，速算扣除数 `252,000`（`2,520 元`）
     - `(14,400,000, 30,000,000]`（`300,000 元`）：`20%`，速算扣除数 `1,692,000`（`16,920 元`）
     - `(30,000,000, 42,000,000]`（`420,000 元`）：`25%`，速算扣除数 `3,192,000`（`31,920 元`）
     - `(42,000,000, 66,000,000]`（`660,000 元`）：`30%`，速算扣除数 `5,292,000`（`52,920 元`）
     - `(66,000,000, 96,000,000]`（`960,000 元`）：`35%`，速算扣除数 `8,592,000`（`85,920 元`）
     - `> 96,000,000`（`960,000 元`以上）：`45%`，速算扣除数 `18,192,000`（`181,920 元`）
   - 累计应预扣税额 = `max(0, roundHalfUp(累计应纳税所得额 * rate) - quickDeductionCents)`；
   - 本期应预扣税额 = `max(0, 累计应预扣税额 - ytdPaidTaxCents)`；
   - 返回完整测算明细（累计收入、累计减除费用、累计社保、累计专项附加扣除、累计应纳税所得额、适用税率、速算扣除数、累计应预扣税额、累计已预扣税额、本期应预扣税额）。

4. **薪酬月度批生成 + 社保联动 + 个税试算规划 `planPayrollBatch({ companyId, period, employees, currentRecords, previousRecords, ytdPriorRecords, currentSocialRecords, ytdSpecialDeductionsByPeriod, options })`**
   - 若当期已存在 `voucherId` 或 `status === '已生成凭证'`，整批禁止写入。
   - 支持两种模式：
     - `copy_previous`（沿用上期薪酬草拟缺失人员）：复制上期对应员工 `baseSalary`（`includePreviousBonus` 布尔开关默认 `false`，即默认奖金归零避免误发上月奖金）；已存在当期记录的员工标记 `已存在，跳过`。
     - `sync_existing`（联动更新本期已有未制证薪酬行）：针对本期已有未制证记录，按所选开关重算个人社保和/或累计预扣个税（绝不修改已关联凭证的行）。
   - 支持两个显式开关：
     - `syncSocialPersonal`：若当期社保表存在该员工记录，用其 `personalAmount` 同步覆盖 `socialPersonal`；无社保记录则保留原值并在行说明标注 `当期无社保记录，保留原值`。
     - `estimateCumulativeIit`（**默认关闭**，需用户显式勾选）：汇总本自然年内 `YYYY-01..上月` 已登记薪酬历史 + 当期草拟应发/个人社保 + 当期及本年有效专项附加扣除记录（按各月实际在有效期内的扣除额累计），调用 `calculateCumulativeWithholdingIit` 试算本期 `taxAmount`；`taxableMonths` 按本年内该员工已登记历史月数 + 1 计算，在预览行明确展示 `计税月数` 与 `累计测算明细` 并提示“新入职/跨单位累计以自然人电子税务局为准”。
   - 严格校验每行 `netSalary = gross - socialPersonal - taxAmount >= 0`；扣款超应发的行标记为异常阻断且禁用勾选（严禁静默截断或出现负数实发）。

---

### Part B：弹窗组件与工作台接线

1. **社保批量生成弹窗 `src/components/operations/SocialSecurityBatchDialog.tsx`**
   - 接入 `src/pages/operations/SocialSecurityWorkspace.tsx`，按钮文案严格命名为 **`批量生成社保`**。
   - 支持在 `沿用上期缴费` 与 `按统一基数与显式费率初始化` 之间切换；`rate_init` 模式下须显式填写城市、基数与单位/个人比例后才可预览生成。
   - 单行 `<dl>` 汇总（待写入、已存在跳过、上期缺失/排除、单位/个人合计），零 4 宫格 KPI。
   - 可勾选预览表格（兼顾桌面与 `390×844` 窄屏卡片），点击写入前弹出应用内 `confirmAction`，逐笔调用 `createSocialSecurityRecord`，中途失败即停并明确报告已写入条数与失败原因，写入审计日志（`批量生成社保缴费资料`）并刷新列表。

2. **薪酬批量生成与个税测算弹窗 `src/components/operations/PayrollBatchDialog.tsx`**
   - 接入 `src/pages/operations/PayrollWorkspace.tsx`，按钮文案严格命名为 **`批量生成与个税测算`**。
   - 支持切换 `沿用上期薪酬草拟缺失人员` / `联动更新本期未制证薪酬行`、`沿用上期奖金`（默认关）、`同步当期社保个人扣款`、`启用累计预扣法个税本地测算`（默认关）及「重新测算」。
   - 预览表清晰展示：人员、模式/状态、基本工资、奖金、个人社保、预扣个税（含适用税率与累计计税月数说明）、实发工资、异常/跳过原因。
   - 单行 `<dl>` 汇总（待写入、应发合计、社保扣款合计、个税测算合计、实发合计、异常/跳过数），零 4 宫格 KPI。
   - 点击写入前弹出应用内 `confirmAction`，逐笔调用 `create/updatePayrollRecord`，中途失败即停并明确报告已写入条数与失败原因，写入审计日志（`薪酬批生成与累计预扣个税测算`）并刷新列表。

3. **关键验证器红线（`scripts/verify-personnel.mjs` 务必逐条核对）**
   - **首屏零额外 IPC**：`verify-personnel.mjs` 挂载了严格隔离 Mock（`window.__personnelUnexpected`）。`/payroll` 与 `/social-security` 挂载时**绝对不得增加任何 IPC 调用**；读取上期记录、本年历史薪酬、当期社保、专项附加扣除的请求只能在用户点击打开弹窗后发起！
   - **保留既有按钮文案、表头与只读锁逻辑**：保留 `新增薪酬行`、`新增缴费资料`、`生成工资凭证`、`生成社保凭证`、`刷新`、`导出Excel`，确保结账期间（`personnel-october`）与凭证关联锁定（`batchLocked`）时新按钮同样自动禁用。

---

### Part C：浏览器预览一致性对齐 `src/lib/tauri.ts`

1. 移除 `EMPTY_RESULTS.get_special_deduction_records`，在 `browserInvoke` 补齐 `get_special_deduction_records`、`create_special_deduction_record`、`update_special_deduction_record` 持久化（存入 `accounting-preview-agency-data-v1`，按 `companyId` 和 `start_month <= period && (!end_month || end_month >= period)` 过滤，对齐桌面端字段与 `validateDeductions` 校验，确保 `PayrollBatchDialog` 个税测算在浏览器预览与桌面端表现一致）。
2. 将 `create_payroll_record` / `update_payroll_record` 中 `net_salary` 的计算改为复用 `payrollFigures` 整数分运算（消除浮点误差）。
3. 在 `create/update_payroll_record` 与 `create/update_social_security_record` 中补齐目标账期未结账校验（对齐桌面端闭账只读保护）。

---

### 测试、验证与截图要求

1. **新增单元测试 `tests/personnel-batch-and-iit.test.mjs`**：
   - `previousMonthLabel`（含跨年 `2026-01` → `2025-12`）与 `ytdPriorMonths`（1 月返回 `[]`）；
   - 社保 `copy_previous`（跳过已存在/停用/离职/未来入职/上期缺失）与 `rate_init` 整数分舍入、凭证锁定整批拦截；
   - 累计预扣法个税 7 级税率边界与跨档跳升、往期已预扣税额抵减、超额扣除归零不负、专项附加扣除按月累计；
   - 薪酬 `copy_previous`（默认奖金归零 vs 显式保留）、`sync_existing`、`syncSocialPersonal`（有社保覆盖/无社保保留原值）、`estimateCumulativeIit`、负实发阻断与已制证只读保护。
2. **新增 Playwright 专项脚本 `scripts/verify-p6a-personnel-batch-and-iit.mjs`**（在 `package.json` 注册 `"verify:personnel-batch"`）：
   - 端到端覆盖 `/social-security` 批量生成（沿用上期 + 显式费率初始化）与 `/payroll` 批量生成 + 社保扣除联动 + 累计预扣法个税测算（含专项附加扣除与跨月累计），校验 `1440×900` 与 `390×844`、浅/深双主题下 Axe WCAG 2.1 AA 零违规、零横向溢出、零控制台错误、零外部请求；
   - 隔离原生 IPC 验证首屏零额外调用、模拟第二条写入失败后即停并准确报告已写入 1 条；
   - 输出 **8 张 `1440×900` 截图** 到 `output/playwright/p6a-review/`：
     - `social-batch-preview-light.png` / `social-batch-preview-dark.png`
     - `social-workspace-after-batch-light.png` / `social-workspace-after-batch-dark.png`
     - `payroll-batch-iit-preview-light.png` / `payroll-batch-iit-preview-dark.png`
     - `payroll-workspace-after-batch-light.png` / `payroll-workspace-after-batch-dark.png`
3. **必跑验证清单**：
   - `npm test`
   - `npm run verify:personnel-batch`
   - `npm run verify:personnel`
   - `npm run verify:tax-pipeline`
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

- 修改：`src/pages/operations/PayrollWorkspace.tsx`、`src/pages/operations/SocialSecurityWorkspace.tsx`、`src/lib/tauri.ts`、`package.json`。
- 新增工作流和界面：`src/lib/personnelBatchWorkflow.js`、`src/components/operations/PersonnelBatchDialogParts.tsx`、`src/components/operations/SocialSecurityBatchDialog.tsx`、`src/components/operations/PayrollBatchDialog.tsx`。
- 新增验证：`tests/personnel-batch-and-iit.test.mjs`、`scripts/verify-p6a-personnel-batch-and-iit.mjs`。

**关键实现摘要**

- 社保公积金可沿用同员工上期记录，或显式输入城市、基数和三项百分比后生成。按分逐项舍入，只写入所选的缺失人员，不覆盖本期记录；非在职、未入职或缺上期记录按原因分列。
- 薪酬可沿用上期基本工资或联动更新本期已有未制证行。奖金默认不沿用，个人社保按当期登记选配，缺记录保留原值；累计预扣默认关闭。启用后按本年已登记收入、已扣税、个人社保及有效月份的专项附加扣除按分测算，展示计税月数、税率及九项累计明细，负实发不显示为可写金额且禁止写入。
- 只在打开弹窗后读取历史及跨工作区资料；保存前重读并核对来源及作用域，经二次确认后逐笔写入。闭账或批次已制证时禁用；中途失败即停，报告写入数并登记审计。原人员专项、按钮、表头及首屏 IPC 保持原契约。
- 浏览器预览专项扣除按账套和有效月过滤，新增与编辑共用 `validateDeductions`，保留已有存储；新建及更新薪酬／社保校验闭账及整批凭证锁，薪酬实发复用 `payrollFigures`。

**命令与验证结果表**

基线 `01009fc`；最终实跑 2026-12-19 15:35–15:41 UTC。下列 18 项均退出 0，验收前后源码指纹一致。原始日志位于 `output/verification/2026-12-19-p6a/accepted/`；命令、退出码、耗时和指纹见 [results.json](../../output/verification/2026-12-19-p6a/accepted/results.json)。

| 命令 | 实跑结果 |
| --- | --- |
| `npm test` | 739 项通过、0 失败，含 8 项新增工作流测试。 |
| `npm run verify:personnel-batch` | 8 张截图；16 个宽窄屏双主题场景中，Axe 违规、横向溢出、控制台错误、外部请求均为 0。验证按有效月累计专项扣除、闭账四种写入拒绝和凭证锁；隔离 IPC 首屏无新增请求，第二条失败时只落库 1 条。 |
| `npm run verify:personnel` | 原脚本通过：108 场景，4 次 XLSX 下载。 |
| `npm run verify:tax-pipeline` | 通过，16 个检查场景。 |
| `npm run verify:auto-reconcile` | 通过，14 个检查场景。 |
| `npm run verify:rule-batch` | 通过，10 个检查场景。 |
| `npm run verify:batch-import` | 通过，17 个检查场景。 |
| `npm run build` | 通过，仅保留既有 PDF vendor 体积告警。 |
| `npm run verify:bundle-size` | 131 个应用 chunk，最大 337,869 B；pdfjs vendor 556,947 B，不急载，离线资源完整。 |
| `npm run verify:modules` | 137 条路由，107 个专用模块，25 个核心壳导航。 |
| `npm run verify:source-reachability` | 306/306 个源文件可达，0 不可达。 |
| `npm run verify:live-module-data` | 前端调用／Rust 注册／Rust 注解为 360 / 360 / 360，无遗漏。 |
| `npm run verify:route-content` | 137 条路由（120 正式路径、17 重定向），0 失败。 |
| `npm run verify:routes` | 548 场景，0 失败。 |
| `npm run verify:accessibility` | 274 场景，0 失败、0 重试。 |
| `npm run verify:production-routes` | 生产包 `3f0a76333752bede`，1,096 场景，0 失败、0 外部请求、0 PDF 急载。 |
| `detect.mjs --json（工单所列绝对路径）` | 原始输出 `[]`。 |
| `git diff --check` | 退出码 0、无输出；另核查未追踪文件的行尾空白与 EOF 换行。 |

**截图路径清单**

`output/playwright/p6a-review/` 内共 8 张 1440×900 浅／深色本机截图；同时在 390×844 视口完成自动化检查。详见 [专项报告](../../output/playwright/p6a-review/report.json)。

- 社保月度沿用预览：[浅色](../../output/playwright/p6a-review/social-batch-preview-light.png) / [深色](../../output/playwright/p6a-review/social-batch-preview-dark.png)。
- 社保写入后台账：[浅色](../../output/playwright/p6a-review/social-workspace-after-batch-light.png) / [深色](../../output/playwright/p6a-review/social-workspace-after-batch-dark.png)。
- 薪酬与累计预扣明细预览：[浅色](../../output/playwright/p6a-review/payroll-batch-iit-preview-light.png) / [深色](../../output/playwright/p6a-review/payroll-batch-iit-preview-dark.png)。
- 薪酬写入后台账：[浅色](../../output/playwright/p6a-review/payroll-workspace-after-batch-light.png) / [深色](../../output/playwright/p6a-review/payroll-workspace-after-batch-dark.png)。

**遗留风险 / 待 Antigravity 确认事项**

- 个税仅为本地预估，计税月数以本年有本地薪酬登记的历史月数加本期计算。新入职、跨单位或历史缺项须人工复核，以自然人电子税务局为准。不自动制证、申报、扣款或发薪。
- 沿用既有单笔 IPC，批次不是整批原子事务，失败前成功写入的资料不会自动回滚。截图与专项使用本机 Chromium、可丢弃预览数据和隔离 IPC，未写入生产账套。
- 既有懒加载 PDF vendor 告警仍在，未调整阈值。未改 Rust、依赖、锁文件、路由或壳导航；未暂存、提交或推送。Section 1、Section 3 保持原样，等待 Antigravity 签收。

---

## Section 3：Antigravity 验收签收区（由 Antigravity 审查后填写）

- [x] 核对 `personnelBatchWorkflow.js` 期次辅助（含跨年 `2026-01` → `2025-12`）、社保批生成（沿用/显式费率）、7 级累计预扣法个税测算（精确分值边界）、薪酬联动、负实发阻断及锁定保护单测全部通过（`tests/personnel-batch-and-iit.test.mjs` 8 项新单测全过）
- [x] 核对 `SocialSecurityWorkspace.tsx`（`批量生成社保`）与 `PayrollWorkspace.tsx`（`批量生成与个税测算`）首屏零额外 IPC（`verify-personnel.mjs` 108 场景、4 次 XLSX 下载原样通过）、闭账与凭证锁定禁用一致
- [x] 核对 `src/lib/tauri.ts` 浏览器预览已补齐专项附加扣除持久化（含有效月份区间过滤与 `validateDeductions`）、薪酬 `net_salary` 复用 `payrollFigures` 整数分运算及结账期间/凭证锁只读保护
- [x] 核对 `360 / 360 / 360` Rust IPC 契约不变、`137` 路由与 `306 / 306` 源码可达零遗漏、零原生弹窗、`detect.mjs` 输出 `[]` 零警告
- [x] 独立复跑 `npm test`（`739 pass / 0 fail / 0 skipped`）、`npm run verify:personnel-batch`（8 张截图、16 项 Axe/溢出检查 0 违规）、`git diff --check`、`npm run build`（`2.93s`，2435 模块）、`npm run verify:bundle-size`（最大应用 chunk `assets/index-Cl5Owr6b.js` `337,869 B`）、`verify:modules`、`verify:source-reachability`、`verify:live-module-data`、`detect.mjs` 全部通过，并目视检查 `output/playwright/p6a-review/` 全部 8 张 `1440×900` 浅/深色截图（社保批生成、薪酬与 9 项累计预扣明细展开及写入后台账）无问题
- 验收结论：**通过（Accepted，2026-12-19）**
