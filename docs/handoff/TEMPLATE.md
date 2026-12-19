# 设计与开发协作工单模板（Handoff Ticket）

> **使用方式**：
> 1. **Antigravity（总设计）** 复制本模板新建 `docs/handoff/<YYYY-MM-DD>-<feature-slug>.md`，填写 **Section 1**。
> 2. 用户将该工单路径发给 **Codex（工程实现）** 执行前后端开发，并回填 **Section 2**。
> 3. 用户通知 **Antigravity** 对实现结果与真实截图做关口验收，填写 **Section 3**。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`<YYYY-MM-DD>-<slug>`
- **关联模块**：`<如：税务申报 / 凭证处理 / 代理机构批量作业>`
- **核心目标（一句话）**：`<明确本次只解决哪件事>`
- **明确不做（Out of Scope）**：`<防止越界重构无关页面、数据模型或旧脚本>`

### 1.2 路由、导航与信息架构归属
- **新增 / 修改路由**：`<例如：/reports/xxx>`（必须在 `src/App.tsx` 懒加载注册）
- **导航归属**：
  - 所属模块组（`src/lib/navigationConfig.ts` -> `MODULE_SUB_NAV_GROUPS`）：`<groupId>`
  - 是否加入 `ALL_SEARCHABLE_NAV_ITEMS`（`⌘K` 搜索）：`是 / 否`
  - **侧栏约束**：严禁新增顶级侧栏平铺入口；若属采销/存货低频扩展业务，归入 `extendedBusinessItems`

### 1.3 页面布局与组件复用方案
```text
[ Header: <h1> 标题 + 上下文说明 | 刷新按钮 / OperationalExportActions / 唯一主按钮(#145369) ]
[ Summary Strip（可选，最多 4 项真实指标） ]
[ Filter Toolbar: 互斥分段筛选 + 条件选择 | 搜索框 ]
[ Data Surface: @container 表格 + 窄屏卡片 / DetailDrawer / RowActionMenu ]
[ Footer: OperationalPagination；规则与日志从顶部工具栏 WorkspaceRulesButton 打开 ]
```
- **复用的现有组件**：`<列出具体文件，如 DetailDrawer / DocumentDialog / LedgerAnalysisTables 等>`
- **表头差异化检查**：`<若复用现有组件，列明本路由独有的表头列名，确保通过 verify:route-content>`
- **首屏可读文本确认**：`<确保未选中/加载态时可见正文不少于 60 字>`

### 1.4 业务边界与数据契约
- **Tauri / SQLite 涉及变更**：`<无 / 需修改 src-tauri/src/commands/xxx.rs 与 db.rs>`
- **浏览器预览兜底**：`<必须经 src/lib/tauri.ts 降级或标明预览态边界>`
- **真实业务边界**：`<不允许伪装外部提交、保留来源快照与审计日志、保持 accounting_system 创建后锁定等>`

### 1.5 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md) 与 [docs/design-system.md](../design-system.md)。
- 禁止引入旧色值、`transition-colors` 主题容器滞后、Tailwind 冲突类名拼接、无后端假列。

### 1.6 Codex 必须执行的验收命令
- [ ] `npm run build`
- [ ] `npm test`
- [ ] `cd src-tauri && cargo check`（若涉及 Rust/数据库）
- [ ] `npm run verify:modules && npm run verify:source-reachability`
- [ ] 对应专项脚本：`npm run verify:<target>`
- [ ] 全站检查（涉及路由/界面改动时）：`npm run verify:route-content && npm run verify:routes && npm run verify:accessibility`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

- **修改 / 新增文件清单**：
  - `src/...`
  - `src-tauri/...`（如有）
  - `tests/...` / `scripts/...`（如有）
- **核心实现说明（数据流 / 状态边界 / Mock 对齐）**：
  - `<简洁记录实现了什么，有哪些前置假设>`
- **实跑验证命令与原始结果（不得臆测，必须为最后一次改码后实跑输出）**：
  - `npm run build`：`<结果>`
  - `npm test`：`<通过数 / 总数>`
  - 其他验证命令：`<逐条列明命令与结果>`
- **待 Antigravity 重点关注的风险 / 交互细节**：
  - `<如某列在 390px 下的折行取舍、新弹窗字段密度等>`

---

## Section 3：设计总揽与视觉验收（由 Antigravity 填写）

- **1440×900 浅色 / 深色实机截图核验**：`待验收 / 通过 / 需调整`
- **布局密度与功能逻辑结论**：`<是否符合 Section 1 规划、是否存在冗余或视觉违和>`
- **退回修改项（如有）**：
  - 1. `<具体位置与修改要求>`
