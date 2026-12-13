# 设计与开发协作工单（P2-B）

> **使用方式**：
> 1. **Antigravity（总设计）** 已填写 **Section 1**。
> 2. 请 **Codex（工程实现）** 严格按 Section 1 实施前端组件加固、高频宽表 `DetailDrawer` / `RowActionMenu` 深化落地、守卫与脚本对齐、实跑验收并生成 1440×900 浅/深色截图，完成后回填 **Section 2**（不自行 `git commit` / `git push`）。
> 3. 用户通知 **Antigravity** 审查代码、截图与证据后回填 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-13-p2b-wide-table-drawer-and-row-actions`
- **关联模块**：会计凭证 / 进销项发票 / 银行流水与账单 / 税务申报 / 代理机构多账套工作台 / UI 共享基础组件
- **核心目标（一句话）**：将已建立的设计系统组件 `DetailDrawer` 与 `RowActionMenu` 深化落地到 5 个最高频宽表工作区（会计凭证、进/销项发票、银行流水/账单、税务申报、代理机构批量工作台），同步加固两组件自身的无障碍与暗色主题行为及残留旧色清理，提升多账套连续核对效率，减少行操作按钮拥挤。
- **明确不做（Out of Scope）**：
  - 不修改 `src-tauri/` 后端 Rust 代码、SQLite 表结构或任何 Tauri command 签名。
  - 不新增或删除路由，不修改 `src/components/layout/AppShell.tsx`、`src/components/layout/DesktopShell.tsx`、`src/components/layout/ModuleSubNav.tsx` 或 `src/lib/navigationConfig.ts`。
  - 不将「表单编辑 / 确认提交 / 导入预览 / 显示列设置」类 `DocumentDialog` 改为抽屉（本工单仅迁移只读详情查看与新增凭证快速预览）。
  - 不触碰其余低频设置页或子台账；不放宽任何 Playwright / Axe / bundle-size / design-system-guard 断言；不私自 `git commit` 或 `git push`。

### 1.2 路由、导航与信息架构归属
- **新增 / 修改路由**：无新增/删除路由；全部改动在既有工作区与组件内完成：
  - `/vouchers`（`src/pages/operations/VoucherWorkspace.tsx`）
  - `/invoices/input`（`src/pages/operations/InputInvoiceWorkspace.tsx`、`src/components/operations/InvoiceLedgerTable.tsx`、`src/components/operations/InvoiceDocument.tsx`）
  - `/invoices/output`（`src/pages/operations/OutputInvoiceWorkspace.tsx`、`src/components/operations/InvoiceLedgerTable.tsx`、`src/components/operations/InvoiceDocument.tsx`）
  - `/bank`、`/bank/statements`、`/bank/bills` 等挂载 `BankStatementWorkspace` 的路由（`src/pages/operations/BankStatementWorkspace.tsx`、`src/components/operations/BankLedgerTable.tsx`）
  - `/tax/workspace` 等挂载 `TaxWorkspace` 的路由（`src/pages/tax/TaxWorkspace.tsx`）
  - `/agency/*`（`src/pages/agency/AgencyModulePage.tsx`）
- **导航归属**：
  - 所属模块组（`src/lib/navigationConfig.ts` -> `MODULE_SUB_NAV_GROUPS`）：保持不变
  - 是否加入 `ALL_SEARCHABLE_NAV_ITEMS`（`⌘K` 搜索）：`保持不变`
  - **侧栏约束**：严禁新增顶级侧栏平铺入口或调整导航分组。

### 1.3 页面布局与组件复用方案
```text
[ Header: <h1> 标题 + 上下文说明 | 刷新按钮 / OperationalExportActions / 唯一主按钮(#145369) ]
[ Summary Strip（可选，最多 4 项真实指标） ]
[ Filter Toolbar: 互斥分段筛选 + 条件选择 | 搜索框 ]
[ Data Surface: 宽表保留 1–2 个高频行动作 + RowActionMenu(...) 收纳低频/危险操作 ]
[ Read-only Inspection: 点击行编号或"查看" -> 右侧滑出 DetailDrawer（Esc 关闭 + 焦点恢复） ]
[ Footer: OperationalPagination + <details>规则与日志</details> ]
```

#### 具体改造清单与契约约束

1. **共享组件加固与设计系统守卫**
   - `src/components/ui/RowActionMenu.tsx`：
     - 移除触发按钮与菜单项上的 `transition-colors`（避免切换主题瞬间触发 Axe `color-contrast` 抖动）。
     - 按 `Escape` 关闭菜单时，将焦点恢复到 `triggerRef.current`（点击空白关闭不强抢无关焦点）。
     - 增加可选 `disabled?: boolean` 属性（默认 `false`）；当 `disabled` 为 `true` 或 `items.length === 0`（或全部 item 均禁用时按场景处理：空数组时建议不渲染或禁用触发器），禁用触发器且不打开菜单。
   - `src/components/ui/DetailDrawer.tsx`：
     - 副标题 `text-slate-500` 调整为 `text-slate-600`（保留 `dark:text-slate-400`），与 [docs/design-system.md](../design-system.md) WCAG AA 规范一致。
     - 严格保留 `role="dialog"`、`aria-modal={true}`、`aria-label={label}`、`Escape` 关闭与关闭后焦点恢复、`<button aria-label="关闭窗口" title="关闭窗口">`。
   - `tests/design-system-guard.test.mjs`：
     - 在防 `transition-colors` 守卫中纳入 `src/components/ui/RowActionMenu.tsx`、`src/pages/operations/InputInvoiceWorkspace.tsx`、`src/pages/operations/OutputInvoiceWorkspace.tsx`。
     - 清理相关文件中残留的 `dark:hover:bg-neutral-900/60` 与 `dark:divide-neutral-700` 后，在先确认全仓 `src/pages` 与 `src/components` 无其他误伤的前提下，将这两个旧中性色令牌纳入禁用守卫列表（若发现其他文件存在残留，仅做最小必要替换或先在工单范围外评估后再决定守卫粒度）。

2. **会计凭证工作台（`src/pages/operations/VoucherWorkspace.tsx`）**
   - **新增只读快速预览抽屉（`DetailDrawer`）**：
     - 将桌面端表格与窄屏卡片中的凭证字号渲染为可点击按钮（`aria-label={`预览凭证 ${voucher.voucher_number}`}`），保留无障碍名称并适配明/暗模式。
     - 点击后在右侧滑出 `DetailDrawer`（`title={`凭证预览 · ${voucher.voucher_number}`}`，`label="凭证快速预览"`，`widthClass="max-w-2xl"`），只读展示：凭证日期、审核状态、总摘要、来源参考号、业务标签、完整分录表（含科目编码/名称、摘要、借/贷方向及借方/贷方金额 + 受 `showOriginalCurrency` 控制的原币说明）、制单/审核人、附件数。
     - 抽屉底部提供「打开完整详情」（跳转 `/vouchers/detail/${voucher.id}`）与仅在草稿且可写时显示的「编辑草稿」（跳转 `/vouchers/edit/${voucher.id}`）；账套或账期切换时自动关闭抽屉。
   - **行操作收纳（`RowActionMenu`）**：
     - 保持外层容器 `role="group" aria-label={`${voucher.voucher_number}操作`}` 不变。
     - 行内保留最高频 2 项：**`查看`**（跳转 `/vouchers/detail/${voucher.id}`，兼容 `verify-voucher-lists.mjs` L78）+ 主状态动作（草稿态 **`审核`**、已审核态 **`反审核`**；调汇批次行保留 **`调汇台账`**）。
     - 将 **`复制`**、草稿态 **`删除`**（`tone: 'danger'`）、已审核态 **`红冲`**（`tone: 'danger'`）收纳进 `<RowActionMenu label={`${voucher.voucher_number} 更多操作`} items={...} />`。
   - **对应测试脚本同步（`scripts/verify-voucher-lists.mjs`）**：
     - 同步更新 `scripts/verify-voucher-lists.mjs` L125 / L128 的单行删除步骤：改为先点击 `记字第204号 更多操作` 触发按钮，再点击菜单项 `删除`（保持原有 dismiss / accept `window.confirm` 弹窗与回收箱验证逻辑不变）。
     - 补充验证点击凭证字号按钮打开 `凭证快速预览` 抽屉、确认只读详情内容后点击 `关闭窗口` 关闭抽屉。

3. **进项与销项发票台账（`InputInvoiceWorkspace.tsx`、`OutputInvoiceWorkspace.tsx`、`InvoiceLedgerTable.tsx`、`InvoiceDocument.tsx`）**
   - `src/components/operations/InvoiceDocument.tsx`：
     - 将只读详情外框由 `DocumentDialog` 切换为 `DetailDrawer`（`widthClass="max-w-3xl"`，保留 `title={invoice.invoiceType === 'input' ? '进项发票详情' : '销项发票详情'}`、`label` 及 `关闭窗口`），保持 `scripts/verify-source-documents.mjs` L135–150 全部断言（含只读无保存按钮、异常重试明细）完全兼容。
   - `src/pages/operations/InputInvoiceWorkspace.tsx`：
     - 行内保留高频 2 项：`pending` 态 **`认证复核`** / `verified` 态 **`新建凭证`** + `pending` 态 **`编辑`**（兼容 `scripts/verify-source-documents.mjs` L152 / L156 / L197）。
     - 将 **`税务记录`**、**`凭证匹配`** 以及 `pending` 态 **`删除进项发票`**（`tone: 'danger'`）收纳进 `<RowActionMenu label={`发票 ${invoice.invoiceNo} 更多操作`} items={...} />`。
     - 移除分段 Tab（`tabs.map`）上的 `transition-colors`。
   - `src/pages/operations/OutputInvoiceWorkspace.tsx`：
     - 行内保留高频 2 项：`pending` 态 **`完成复核`** / `verified` 态 **`新建凭证`** + `pending` 态 **`编辑`**（兼容 `scripts/verify-source-documents.mjs` L152 / L156 / L197）。
     - 将 `pending` 态 **`删除销项发票`**（`tone: 'danger'`）收纳进 `<RowActionMenu label={`发票 ${invoice.invoiceNo} 更多操作`} items={...} />`；当无收纳项（如非 `pending` 状态）时不渲染空菜单按钮。
     - 移除分段 Tab（`tabs.map`）上的 `transition-colors`。
   - 清理 `InvoiceLedgerTable.tsx` 与 `InvoiceDocument.tsx` 中残留的 `dark:hover:bg-neutral-900/60`、`dark:divide-neutral-700`、`text-sky-700`，替换为语义令牌 `dark:hover:bg-[#1d2633]`、`dark:divide-[#26303d]`、`text-[#145369]`。

4. **银行流水 / 账单一览台账（`BankStatementWorkspace.tsx`、`BankLedgerTable.tsx`）**
   - `BankTransactionDocument`（`src/components/operations/BankLedgerTable.tsx`）：
     - 将只读详情外框由 `DocumentDialog` 切换为 `DetailDrawer`（`widthClass="max-w-2xl"`，保留 `title="银行流水详情"`、`label="银行流水详情"` 与 `关闭窗口`），保持 `scripts/verify-source-documents.mjs` L173–178 兼容。
   - `src/pages/operations/BankStatementWorkspace.tsx`：
     - 行内保留高频 2 项（**`生成凭证` / `查看凭证`** + **`编辑`**，兼容 `scripts/verify-source-documents.mjs` L179 / L197），将低频跨页项 **`建立对账`** 收纳进 `<RowActionMenu label={`流水 ${record.serialNo} 更多操作`} items={...} />`。
     - 清理行按钮和 `BankLedgerTable.tsx` 中的旧蓝/中性暗色残留（`text-sky-700`、`border-sky-300`、`dark:hover:bg-neutral-900/60`、`dark:divide-neutral-700` 等），统一为 `#145369` / `#26303d` 语义令牌。

5. **税务申报工作台（`src/pages/tax/TaxWorkspace.tsx`）**
   - 将第 183 行只读 `申报事项详情` 外框由 `DocumentDialog` 切换为 `DetailDrawer`（`widthClass="max-w-2xl"`，保留 `title="申报事项详情"`、`label="申报事项详情"`、`关闭窗口` 及只读无 `<input>/<select>/<textarea>`、无保存按钮契约），完全兼容 `scripts/verify-tax-workspaces.mjs` L150–153 与 L219。
   - 行内 3 个紧凑图标动作（`查看申报事项` / `编辑申报事项` / `本地确认`）已被 `scripts/verify-tax-workspaces.mjs` 全部直接断言，本次保持不变，不强行折叠。

6. **代理机构多账套工作台（`src/pages/agency/AgencyModulePage.tsx`）**
   - 将原居中固定白框（无暗色适配）的 `detailRow` 详情弹窗替换为 `DetailDrawer`（`title={detailMeta.title}`，`subtitle={`${pageConfig.title} / ${rowObjectLabel(detailRow)}`}`，`widthClass="max-w-2xl"`），补齐内部区块在深色模式下的语义表面/边框/文字令牌（`dark:bg-[#141b23]`、`dark:bg-[#18202a]`、`dark:border-[#26303d]`、`dark:text-slate-100` 等），彻底消除深色模式白框；保持原有细节字段展示与 `batchTaskItems` 异步读取逻辑。
   - 行操作列（`操作`）：行内保留高频 2 项——**`查看`** + 当前场景主动作（`clients` 场景为 **`进入账套`**；`batchOps` 待处理为 **`执行预检`**、待审批为 **`通过预检`**、`prechecked` 为 **`执行任务`**；其他模块为 `{detailMeta.processLabel}`）；其余次级或风险操作（如 `clients` 的 `{detailMeta.processLabel}`、`batchOps` 待审批态的 **`驳回预检`**（`tone: 'danger'`））收纳进 `<RowActionMenu label={`${rowObjectLabel(row)} 更多操作`} items={...} />`（若无多余收纳项则不渲染空菜单）。

- **首屏可读文本确认**：5 个工作区首屏可读标题、上下文信息与表格列头保持清晰可读（不少于 60 字），不引入空泛文案或伪造指标。

### 1.4 业务边界与数据契约
- **Tauri / SQLite 涉及变更**：无（不触碰 `src-tauri/`）。
- **浏览器预览兜底**：保持既有 `src/lib/tauri.ts` 预览兜底与存储校验逻辑不变。
- **真实业务边界**：不新增无后端支撑字段；只读 `DetailDrawer` 内严禁出现误导性写操作或可编辑表单控件；行操作收纳进 `RowActionMenu` 后，原有 `disabled`、只读/已结账禁用与二次确认弹窗逻辑必须完全保留。

### 1.5 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- 禁止引入旧色值、`transition-colors` 主题容器滞后、Tailwind 冲突类名拼接、无后端假列；不调高 `chunkSizeWarningLimit`。
- 必须保留所有 `verify:route-content` 表头唯一性及 `main main` 语义嵌套。

### 1.6 Codex 必须执行的验收命令与视觉截图要求

#### 必须执行的验收命令
- [ ] `npm run build`
- [ ] `npm test`
- [ ] `npm run verify:bundle-size`
- [ ] `npm run verify:modules && npm run verify:source-reachability`
- [ ] `npm run verify:voucher-lists`
- [ ] `npm run verify:source-documents`
- [ ] `npm run verify:tax-workspaces`
- [ ] `npm run verify:reconciliation`
- [ ] `npm run verify:live-module-data`
- [ ] `npm run verify:route-content && npm run verify:routes && npm run verify:accessibility`
- [ ] `npm run verify:production-routes`

#### 视觉验收截图要求（供 Antigravity Section 3 核验）
请在 `output/playwright/p2b-review/` 生成 **1440×900 浅色 & 深色** 实机截图（共 12 张，确保抽屉与菜单可见且无截断/溢出/暗色白框）：
1. `vouchers-drawer-light.png` / `vouchers-drawer-dark.png`（凭证列表展开快速预览抽屉）
2. `vouchers-menu-light.png` / `vouchers-menu-dark.png`（凭证列表展开 `RowActionMenu`）
3. `input-invoice-drawer-light.png` / `input-invoice-drawer-dark.png`（进项发票详情抽屉）
4. `bank-drawer-light.png` / `bank-drawer-dark.png`（银行流水详情抽屉）
5. `tax-drawer-light.png` / `tax-drawer-dark.png`（税务申报详情抽屉）
6. `agency-drawer-light.png` / `agency-drawer-dark.png`（代理机构客户/任务详情抽屉）

---

## Section 2：工程实现与自检回执（由 Codex 回填）

### 2.1 实施范围与文件清单

- **状态**：P2-B 实现与工程自检完成，待 Section 3 设计验收。核对基线为 `28264e1`；未执行 `git commit` / `git push`。
- **共享组件（修改）**：`src/components/ui/DetailDrawer.tsx`、`src/components/ui/RowActionMenu.tsx`。
- **单据组件（修改）**：`src/components/operations/InvoiceDocument.tsx`、`src/components/operations/InvoiceLedgerTable.tsx`、`src/components/operations/BankLedgerTable.tsx`。
- **工作区（修改）**：`src/pages/operations/VoucherWorkspace.tsx`、`src/pages/operations/InputInvoiceWorkspace.tsx`、`src/pages/operations/OutputInvoiceWorkspace.tsx`、`src/pages/operations/BankStatementWorkspace.tsx`、`src/pages/tax/TaxWorkspace.tsx`、`src/pages/agency/AgencyModulePage.tsx`。
- **既有验证（修改）**：`scripts/verify-voucher-lists.mjs`、`scripts/verify-source-documents.mjs`、`scripts/verify-tax-workspaces.mjs`、`scripts/verify-reconciliation.mjs`、`scripts/verify-live-module-data.mjs`。
- **守卫与契约（修改）**：`tests/design-system-guard.test.mjs`、`tests/invoice-detail-integrity.test.mjs`。
- **命令登记（修改）**：`package.json`，新增 `verify:p2b-review` 与 `verify:live-module-data` 别名，保留原 `verify:live-data`。
- **新增**：`scripts/verify-p2b-review.mjs`、`tests/fixtures/p2b-review-data.mjs`、本工单（仅回填 Section 2）。合计 22 个修改/新增文件。
- **未触碰**：`src-tauri/`、路由及导航配置、`App.tsx`、`DesktopShell` / `AppShell` / `ModuleSubNav`、`src/lib/tauri.ts`、`src/styles.css`、`Welcome.tsx`。未迁移编辑、确认、导入预览或列设置弹窗；本轮不涉及 Rust/SQLite 变更，未重跑 cargo。

### 2.2 核心实现与兼容处理

- **DetailDrawer**：副标题使用 `text-slate-600`，保留对话框语义、关闭按钮名称、Esc 与焦点恢复。关闭回调通过 ref 读取，避免父组件重渲染时反复重置焦点；补齐 Tab 焦点循环与可键盘滚动的内容区域。标准抽屉 portal 到 body、层级高于顶栏；`includeDialogRole={false}` 保持原位置，兼容已有外层 dialog 承载的客户备忘录表单。滑入内容限制在视口内，保留位移动画但不淡入文本，修复即时溢出及对比度检查发现的问题，不增加检测延时。
- **RowActionMenu**：去除颜色过渡，新增 `disabled`；空项或全部禁用时不能打开。菜单 portal 到 body 并约束宽高与位置，避免宽表滚动容器裁切。支持首项聚焦、方向键、Home/End、Esc 关闭回焦；点击空白关闭不强抢焦点，点击菜单项先恢复触发器再进入原处理逻辑。Cmd/Ctrl+K 关闭菜单并让事件交给既有命令面板，键盘处理不截获其他焦点区域。使用既有 `--bg-elevated` 语义令牌，根治全局 `.dark .bg-white` 规则覆盖抬升色的问题；浅色为白色、深色为 `#1a232e`，未修改全局样式。
- **凭证**：桌面/窄屏凭证号均可打开只读快速预览，包含完整分录、原币开关、来源、标签、人员与附件数。账套/账期变更关闭预览；完整详情与可写草稿编辑仅跳转既有路由。保留查看、审核/反审核、调汇台账；复制、删除、红冲收纳到菜单，沿用原权限、已结账禁用与二次确认逻辑。
- **进销项发票、银行、税务**：只读详情改为共享抽屉，保留字段、异常重试与只读契约；按规格保留高频动作，收纳低频/危险动作；销项无次操作时不渲染空菜单。银行未知余额仍显示未提供，税务三个原行内图标动作不变，编辑/确认等弹窗仍使用原组件。
- **代理机构**：只读详情及逐账套结果采用语义深色表面，消除白框；客户与批量审批行按规格收纳操作，预检完成不重复显示通过预检。异步逐账套结果带请求序号，关闭、切页签或切账期后旧响应不能覆盖新详情。
- **验证同步**：凭证删除及进项税务记录改为先打开菜单，确认 dismiss/accept、回收箱、业务与导出断言不变。详情 Axe 覆盖从 `dialog[open]` 扩展为 `dialog[open], [role="dialog"][aria-modal="true"]`，同时覆盖旧弹窗与新抽屉，不减少检查标签或场景。发票删除的静态契约改为检查菜单描述、危险标识、禁用与原回调及无障碍名称，保留数据/审计断言。
- **live-module-data 旧守卫同步**：原脚本匹配不存在的旧文案；改为检查当前 `restartRequired` 回执及可见的待重启恢复提示，并新增入口调用 `backup_activation::open_database`、恢复先于 `Database::new` 的源码契约。仅读取后端源码，未改后端，也未删除恢复边界断言。

### 2.3 旧令牌守卫粒度决定

全仓扫描发现，工单范围外仍有 8 个文件、17 处 `dark:hover:bg-neutral-900/60` / `dark:divide-neutral-700`。遵守“不触碰其余低频设置页或子台账”的边界，本轮仅清零 P2-B 涉及文件；新增全仓精确存量守卫，按文件和出现次数 `deepEqual` 冻结以下清单，无本工单文件例外、不允许新文件或新增出现次数。原有全局旧色禁用守卫保持不变，不能将本轮结果表述为全仓旧令牌清零。

| 范围外文件 | 旧 hover 数 | 旧 divider 数 |
| :--- | ---: | ---: |
| `src/pages/operations/InitializationWorkspace.tsx` | 0 | 1 |
| `src/pages/operations/OperatingAnalysisWorkspace.tsx` | 0 | 2 |
| `src/components/operations/AccountingStatementTable.tsx` | 1 | 0 |
| `src/components/operations/AuxiliaryBalanceTable.tsx` | 1 | 1 |
| `src/components/operations/CounterpartyBalanceTable.tsx` | 1 | 1 |
| `src/components/operations/GeneralLedgerTable.tsx` | 0 | 1 |
| `src/components/operations/LedgerAnalysisTables.tsx` | 3 | 3 |
| `src/components/operations/LedgerEntryTable.tsx` | 1 | 1 |

后续清理上述存量应由独立工单指定，并同步收缩精确存量表。另将 RowActionMenu、进项、销项纳入无 `transition-colors` 守卫，新增只读抽屉及编辑弹窗保留契约。

### 2.4 最后一次改码后的实跑结果

最终轮证据目录：`output/verification/2026-12-13-p2b-wide-table-drawer-and-row-actions/final-v3/`。该目录 `results.jsonl` 记录以下 15 项全部退出码为 0；原始日志文件名为命令中冒号替换成连字符后加 `.log`。早期探索/重试结果不作为最终验收结论。

| 实跑命令 | 退出码 | 原始关键结果 |
| :--- | ---: | :--- |
| `npm run build` | 0 | TypeScript 与 Vite 构建通过；保留已知第三方 pdfjs 单体体积告警，见下文 |
| `npm test` | 0 | tests 677 / pass 677 / fail 0 / skipped 0 |
| `npm run verify:bundle-size` | 0 | applicationChunks 120；最大应用块 313,034 bytes；pdfVendor 556,947 bytes；canvas 4,376 bytes；eagerPdfEngine false；offlineResources true |
| `npm run verify:modules` | 0 | appRoutes 137；dedicatedBusinessRoutes 107；genericBusinessRoutes 0；shellNavPaths 25；lazyWorkspaceFiles 109 |
| `npm run verify:source-reachability` | 0 | sourceFiles 270 / reachableFiles 270 / unreachable 0 |
| `npm run verify:voucher-lists` | 0 | passed；vouchers 205；viewports 1440 / 1024 / 390；light / dark；runtimeErrors [] |
| `npm run verify:source-documents` | 0 | passed；scenes 60；downloadedXlsx 3 |
| `npm run verify:tax-workspaces` | 0 | passed；scenes 162；xlsxDownloads 5；refreshIsReadOnly true；realDatabaseWrites false |
| `npm run verify:reconciliation` | 0 | passed；scenes 60；downloadedXlsx 4 |
| `npm run verify:live-module-data` | 0 | routedWorkspaceFiles 63；dedicatedWorkspaceContracts 55；frontendInvokeCommands / registeredRustCommands / attributedRustCommands 均为 354；未注册、未调用及注解差异均为 0 |
| `npm run verify:route-content` | 0 | routes 137；canonicalRoutes 120；redirects 17；failures 0 |
| `npm run verify:routes` | 0 | routes 137；pages 548；desktop / mobile、light / dark；failures 0 |
| `npm run verify:accessibility` | 0 | routes 137；pages 274；light / dark；WCAG 2 A/AA + 2.1 A/AA；failures 0；contextRetries 0 |
| `npm run verify:production-routes` | 0 | buildHash `7e3cd239fdd877b6`；routes 137；scenes 1096；failures []；externalRequests 0；eagerPdfRequests []；sourceModuleInjection false；realDatabaseWrites false |
| `npm run verify:p2b-review`（新增） | 0 | 12 张 1440×900 截图、20 个浅/深色审计场景；errors [] / external []；commandPaletteCompatible true；existingMemoCompatible true |

生产路由覆盖全部实际路由 × 双主题 × 1440/390 宽度 × 直达/刷新，未使用路由过滤或跳过审计环境变量。应用自有块全部低于 500 kB，未改 `chunkSizeWarningLimit`；pdfjs 第三方块仍为 556,947 bytes，按既有预算如实保留告警，且未提前加载。

`source-state.json` 保存最终 21 个代码/脚本/测试/配置文件 SHA-256 与基线，完成验证后再次比对一致；`screenshots.json` 保存 12 张 PNG 的尺寸及 SHA-256。`git diff --check` 通过，Section 1 / Section 3 未改动。

### 2.5 1440×900 截图与数据来源

截图与交互审计报告：`output/playwright/p2b-review/report.json`。截图来自本机 Playwright 打开的实际生产构建及真实路由，不注入源码模块、不替换页面 HTML、不接触用户账套。使用独立浏览器上下文中的一次性、持久化浏览器预览夹具，界面明确标注“模拟数据”；这不是已安装 Tauri 客户端或真实 SQLite 数据的实测证明。

| 画面 | 浅色截图 | 深色截图 |
| :--- | :--- | :--- |
| 凭证快速预览 | `output/playwright/p2b-review/vouchers-drawer-light.png` | `output/playwright/p2b-review/vouchers-drawer-dark.png` |
| 凭证行菜单 | `output/playwright/p2b-review/vouchers-menu-light.png` | `output/playwright/p2b-review/vouchers-menu-dark.png` |
| 进项发票详情 | `output/playwright/p2b-review/input-invoice-drawer-light.png` | `output/playwright/p2b-review/input-invoice-drawer-dark.png` |
| 银行流水详情 | `output/playwright/p2b-review/bank-drawer-light.png` | `output/playwright/p2b-review/bank-drawer-dark.png` |
| 申报事项详情 | `output/playwright/p2b-review/tax-drawer-light.png` | `output/playwright/p2b-review/tax-drawer-dark.png` |
| 机构客户详情 | `output/playwright/p2b-review/agency-drawer-light.png` | `output/playwright/p2b-review/agency-drawer-dark.png` |

额外实际交互检查包含：凭证完整 6 条分录及原币信息、只读无编辑控件、Tab 循环、Esc/按钮关闭回焦、切账期自动关闭、1024/390 宽度抽屉、390×480 菜单防溢出、菜单方向键/Home/End、空白点击、已结账禁用、销项无空菜单、菜单与全局快捷跳转兼容，以及原有备忘录输入重渲染焦点兼容。20 个抽屉/菜单场景均执行 Axe 与溢出检查，未放宽对比度或尺寸断言。

### 2.6 待 Antigravity 重点验收

- 请重点检查双主题抽屉宽度、长详情滚动、窄屏行菜单定位、凭证预览底部两个跳转动作及危险操作辨识度；税务三图标仍按本工单要求保持行内。
- 范围外 17 处旧中性令牌只是冻结，没有清理；第三方 pdfjs 体积告警只是如实记录，没有屏蔽。
- 本轮未改后端，未代替桌面安装包/真实数据库验收，未宣称具备税局提交或银行扣款能力。Section 3 留待 Antigravity 填写。

---

## Section 3：设计总揽与视觉验收（由 Antigravity 填写）

- **验收结论**：`验收通过`（2026-12-13）
- **1440×900 浅色 / 深色实机截图核验**：`通过`（已逐张实看 `output/playwright/p2b-review/` 全部 12 张 1440×900 浅/深色截图）
- **核验要点 / 退回修改项**：
  - **视觉与交互核验**：
    - **会计凭证（`vouchers-drawer-*` / `vouchers-menu-*`）**：点击凭证字号滑出右侧 `DetailDrawer`，完整展示 6 条分录（含 USD 原币/汇率）、借贷合计与底部「打开完整详情」「编辑草稿」按钮；行操作列收口为「查看 + 审核 + `...` 菜单」，`RowActionMenu` 在深色模式下使用 `--bg-elevated`（`#1a232e`）无白底覆盖，危险项「删除」清晰可辨、无溢出裁切。
    - **进项发票 / 银行流水 / 税务申报（`input-invoice-drawer-*` / `bank-drawer-*` / `tax-drawer-*`）**：3 类只读详情均已平滑切换为右侧 `DetailDrawer`，双主题文字/表头/边框对比度清晰，字段密度合理，银行未知余额明确标注「未提供」，税务详情保持纯只读无写控件。
    - **代理机构工作台（`agency-drawer-*`）**：原深色模式居中白框问题已根治，抽屉采用语义深色 `#141b23` + 清晰细线分隔，左侧多客户表上下文保持可见。
  - **代码与守卫审计**：
    - `DetailDrawer.tsx` 与 `RowActionMenu.tsx` 补齐了 portal、Tab 循环、方向键/Home/End、`Esc` 回焦、`Cmd/Ctrl+K` 兼容与移除 `transition-colors`。
    - `tests/design-system-guard.test.mjs` 新增 2 项守卫（精确冻结范围外 8 文件 17 处旧中性 hover/divider 债务 + P2-B 抽屉/菜单/编辑弹窗边界守卫），原有守卫均未弱化。
    - 未触碰 `src-tauri/`、路由表、侧栏外壳与编辑/确认类 `DocumentDialog`，未私自 `git commit` / `git push`。
  - **独立复跑与全量证据核验**：
    - Antigravity 独立复跑 6 项核心门禁全部通过：`npm run build`（exit 0）、`npm test`（677/677）、`npm run verify:bundle-size`（120 个应用块 `< 500 kB`，最大 `313,034 bytes`，`eagerPdfEngine: false`，`offlineResources: true`）、`npm run verify:modules`（137 路由 / 107 专属工作区 / 25 核心导航）、`npm run verify:source-reachability`（270/270）、`npm run verify:live-module-data`（354 commands 0 差异）。
    - 核对 `output/verification/2026-12-13-p2b-wide-table-drawer-and-row-actions/final-v3/results.jsonl` 全部 15 条验收命令退出码均为 0（含 `verify:voucher-lists`、`verify:source-documents`、`verify:tax-workspaces`、`verify:reconciliation`、`verify:route-content`、`verify:routes` 548 页、`verify:accessibility` 274 页、`verify:production-routes` 1,096 场景及 `verify:p2b-review` 20 审计场景），`output/playwright/p2b-review/report.json` 无报错及外部请求。
  - **退回修改项**：无。
