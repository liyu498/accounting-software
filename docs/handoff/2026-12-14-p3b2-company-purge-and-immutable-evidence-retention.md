# 设计与开发协作工单（P3-B2）

> **使用方式**：
> 1. **Antigravity（总设计）** 已根据用户拍板的 **方案 A** 填写 **Section 1**。
> 2. 请 **Codex（工程实现）** 严格按 Section 1 执行不可变证据表解耦迁移与账套永久删除清理修复，确认全量 `cargo test` 与全部门禁 100% 通过后回填 **Section 2**（不自行 `git commit` / `git push`）。
> 3. 用户通知 **Antigravity** 审查并签收 Section 3 后，再由 Antigravity 将 P3-B 与 P3-B2 一并 commit 并推送至 GitHub。

---

## Section 1：产品与 UI 设计规格（由 Antigravity 填写）

### 1.1 任务背景与唯一目标
- **工单编号 / 日期**：`2026-12-14-p3b2-company-purge-and-immutable-evidence-retention`
- **关联模块**：`src-tauri/src/db.rs`、`src-tauri/src/commands/companies.rs`、`src-tauri/src/commands/approvals.rs`、`src-tauri/src/commands/automation.rs` 及对应 Rust 单元测试
- **核心目标（一句话）**：按用户拍板的「方案 A」将不可变证据表（`operation_audit_logs`、`approval_records`）与 `companies` / `accounting_periods` 生命周期解耦（移除表级外键约束并保留全部 6 个防删改触发器），修改 `permanently_delete_company_record` 跳过两张不可变证据表并追加删除留痕，彻底修复 P3-B 遗留的 3 项账套永久删除 `cargo test` 失败并拉绿全量测试。
- **明确不做（Out of Scope）**：
  - 严禁删除、弱化或绕过任何 `operation_audit_logs` / `approval_records` 防删改、防覆盖触发器；严禁关闭 `PRAGMA foreign_keys`。
  - 不新增或删除任何 Tauri command（命令总数保持 `358/358`）。
  - 不修改任何前端页面 UI、路由表、导航配置，也不修改原 3 个失败测试（`attachment_company_purge_*`、`managed_revaluation_company_purge_*`、`deleting_a_company_*`）的既有断言。
  - 不私自 `git commit` 或 `git push`。

### 1.2 路由、导航与信息架构归属
- **新增 / 修改路由**：无（纯后端 Schema 迁移与账套清除事务逻辑调整）。
- **导航归属**：保持不变。

### 1.3 技术实现方案（方案 A：证据表独立留存 + 业务数据彻底清除）

#### 1. 证据表去外键与旧库幂等重建迁移（`src-tauri/src/db.rs`）
- **建表 DDL 调整**：
  - `operation_audit_logs`：移除 `FOREIGN KEY (company_id) REFERENCES companies(id)`（保留原有 `company_id` 索引与全部列定义）。
  - `approval_records`：移除 `REFERENCES companies(id)` 与 `REFERENCES accounting_periods(id)`（保留原有全部 `NOT NULL`、`CHECK` 约束、索引与业务命令创建期存在性校验）。
- **旧库幂等表重建迁移**：
  - 在 `db.rs` 初始化迁移中，检查 `PRAGMA foreign_key_list(operation_audit_logs)` 与 `PRAGMA foreign_key_list(approval_records)`（若两张表都不存在外键则直接跳过，保持幂等零开销）。
  - 若任一张表仍存在外键约束，在同一迁移事务内安全重建为无外键新表：
    1. 临时显式 `DROP TRIGGER IF EXISTS` 该表已存在的不可变触发器（仅在迁移事务内用于替换外键表结构，迁移结尾必须立即重建）；
    2. 创建无外键约束的临时目标表（完整保留原有列类型、默认值与 `CHECK` 约束）；
    3. `INSERT INTO <new_table> (...) SELECT ... FROM <old_table>` 逐行无损复制全部历史数据（严格保留原始 `id`、`created_at`、`updated_at` 等字段值）；
    4. `DROP TABLE <old_table>` 并 `ALTER TABLE <new_table> RENAME TO <old_table>`；
    5. 立即重建全部索引（包括 `idx_approval_records_scope`、`idx_approval_records_fingerprint` 等）与全部 6 个不可变触发器（`trg_operation_audit_logs_no_delete/update/replace`、`trg_approval_records_no_delete/replace/single_decision`）；
    6. 事务提交前后校验 `PRAGMA foreign_key_list` 返回空且迁移前后行数一致。
  - 重复打开数据库必须完全幂等（第二次初始化不再重建、不改动既有历史行与触发器）。

#### 2. 账套永久删除与 30 天清理保留不可变证据并留痕（`src-tauri/src/commands/companies.rs`）
- 保持 `permanent_delete_company(id, db)` 与 `cleanup_expired_companies(db)` 外部签名与现有业务清理范围不变。
- 在 `permanently_delete_company_record(id, pool)`（或按来源区分 `"manual_permanent_delete"` / `"expired_company_cleanup"` 的内部辅助函数）中：
  1. 执行删除前，先从 `companies` 查询目标账套的快照信息（`code`、`name`、`deleted_at`）；
  2. 在动态发现所有含 `company_id` 列的业务表并循环 `DELETE FROM "<table>" WHERE company_id = ?` 时，显式跳过不可变证据表白名单：`const IMMUTABLE_EVIDENCE_TABLES: [&str; 2] = ["operation_audit_logs", "approval_records"]`（绝不执行对其的 `DELETE`）；
  3. 照常清空该账套其余全部业务表数据（含 `accounting_periods`、`vouchers`、`attachment_originals`、`currency_*` 等）及 `companies` 主行（此时证据表已无外键引用，启用 `PRAGMA foreign_keys = ON` 也不会产生孤儿外键报错）；
  4. **在同一事务提交前**，向 `operation_audit_logs` 追加一条审计留痕记录：
     - `company_id = Some(id)`、`module_name = "账套管理"`、`action = "永久删除账套"`（或 30 天清理对应标注）、`object_ref = id`、`risk_level = "high"`、`result = "success"`；
     - `detail` JSON 记录被清除账套的 `company_code`、`company_name` 快照、`retained_evidence_tables: ["operation_audit_logs", "approval_records"]` 等可读信息；
     - 在此之前不要破坏既有的 `PRAGMA defer_foreign_keys` 或跨表清理隔离性（其他未删除账套的数据、审计与审批记录丝毫不被触碰）。

#### 3. 已注销账套历史证据查询兼容性与拒绝写入校验（`src-tauri/src/commands/automation.rs` / `approvals.rs`）
- 核查并确保 `get_operation_audit_logs`（已使用 `LEFT JOIN companies c ON c.id = l.company_id`）与 `get_approval_records` 在目标 `companies` 行已被物理删除后，仍可正常只读查询该账套保留的历史审计日志与审批记录（不报错、不丢失）。
- 确认 `create_approval_record` 与 `decide_approval_record` 对已被永久删除的账套仍严格拒绝（不可为已销毁账套新建或批准执行）。

#### 4. 新增与恢复测试覆盖
- 保持原有 3 个失败测试完整通过（不得改动其原有断言）：
  - `commands::attachment_originals_tests::attachment_company_purge_clears_only_its_content_links_and_metadata`
  - `commands::currency_revaluation_managed_tests::managed_revaluation_company_purge_clears_circular_links_without_touching_other_company`
  - `commands::currency_valuation_tests::deleting_a_company_removes_its_attribution_children_without_touching_other_companies`
- 新增 Rust 单元测试覆盖：
  1. 含旧外键约束与既有数据的旧库在升级后 `PRAGMA foreign_key_list` 为空、历史审计/审批行 100% 保留、6 个触发器全生效、二次重开幂等；
  2. 对同时拥有 `operation_audit_logs` 与 `approval_records` 的账套执行 `permanent_delete_company` 与 `cleanup_expired_companies`：业务表与 `companies` 行彻底清除，其他账套丝毫不影响，被删账套原审计与审批记录完整保留且追加一条「永久删除账套」留痕；随后尝试对该账套审计/审批记录执行 `DELETE`/`UPDATE` 仍被触发器拒绝，且可只读回查遗留审计/审批记录。

### 1.4 业务边界与数据契约
- **Tauri / SQLite 涉及变更**：移除两张不可变证据表外键并补充旧库安全迁移、更新 `permanently_delete_company_record` 跳过列表与审计追加；command 总数维持 `358` 不变。
- **浏览器预览兜底**：无新增预览命令变更。
- **真实业务边界**：账套彻底删除不再被误阻断，同时审计与审批证据在账套销毁后依然永久不可删改、可追溯只读查证。

### 1.5 视觉与代码红线检查点
- 遵守 [AGENTS.md](../../AGENTS.md)。
- 绝不能在任何路径中留下缺失触发器的窗口期，迁移重建失败必须全事务回滚，不丢历史数据。

### 1.6 Codex 必须执行的验收命令
- [ ] `cd src-tauri && cargo check`
- [ ] `cd src-tauri && cargo test`（必须全部通过，**0 failed**）
- [ ] `npm run build`
- [ ] `npm test`
- [ ] `npm run verify:bundle-size`
- [ ] `npm run verify:modules && npm run verify:source-reachability && npm run verify:live-module-data`
- [ ] `npm run verify:audit-log`

---

## Section 2：工程实现与自检回执（由 Codex 回填）

### 2.1 完成状态与改动范围

- **回填日期**：2026-12-14（Asia/Shanghai）。方案 A 已完成，Section 1.6 全部 9 项命令退出码均为 0；P3-B 原先的 3 项账套永久删除失败已全部修复，既有测试断言未改动。
- 当前 HEAD 仍为 `d9e2408a054529bbf271d144ac01d26b7c664d86`；保留此前 P3-B 的待提交内容，未执行 git commit / push 或暂存操作。没有修改本工单 Section 1 / Section 3，也没有覆盖 P3-B 回执中当时的失败记录。
- **本轮新增/修改文件**（相对于 P3-B 完成态）：

| 文件 | 本轮改动 |
| :--- | :--- |
| `src-tauri/src/db.rs` | 两张证据表的无外键 DDL、统一索引/触发器定义、事务级旧外键重建迁移与校验 |
| `src-tauri/src/commands/companies.rs` | 清理跳过证据表、删除前快照、同事务销毁留痕、手动/到期清理来源区分 |
| `src-tauri/src/commands.rs` | 仅登记新增的 Rust 测试模块，不增加 Tauri command |
| `src-tauri/src/db_evidence_retention_tests.rs`（新增） | 旧库升级、无损/幂等/触发器与索引恢复、迁移失败整事务回滚测试 |
| `src-tauri/src/commands/company_evidence_retention_tests.rs`（新增） | 两种清理路径的保留/隔离/只读/拒绝写入、审计失败回滚测试 |
| 本工单 Section 2 | 本次实现与实跑验收回执 |

- 未修改任何前端源码、路由、导航、脚本或前端测试；`approvals.rs` / `automation.rs` 也无需修改：现有只读查询和写入存在性检查已通过新增测试验证。原 3 个测试文件的完整 SHA-256 与 HEAD 一致，证据见 `final/scope.json`。

### 2.2 核心实现

**证据表解耦及无损迁移**

- `operation_audit_logs.company_id`、`approval_records.company_id/period_id` 不再声明外键；保留所有原列、类型、默认值、NOT NULL、CHECK 和主键约束。账套与期间标识是历史证据中的原始值，不改为 NULL，不转移到占位账套。
- 新建与重建共用一套列 DDL、3 个标准索引及全部 **6 个**原不可变触发器定义。检查 `pragma_foreign_key_list`，只重建仍带外键的证据表；两表均已解耦时不复制/替换表，专项测试验证其 schema_version 不变。
- 使用同一 `BEGIN IMMEDIATE` 事务完成建表、旧表对象读取、暂时移除该表保护触发器、显式逐列复制、换表及索引/触发器恢复。复制同时保留 rowid，避免同时间记录的历史排序变化；原 id、created_at、updated_at、空值、特殊文本及 JSON 均原样保留。
- 通过 `pragma_table_info` 比对旧/新列契约；不匹配则拒绝迁移，避免遗漏已有普通列。换表前执行行数和包含 rowid、全部列的双向 EXCEPT 比对，提交前再次检查行数、无外键及 6 个保护触发器存在性；提交后复核已重建表行数与无外键。保留原有自定义索引/触发器，并从标准定义恢复不可变触发器。
- 任一建表、复制、换表或恢复失败都显式回滚整个迁移事务。测试在第二张表创建替换表时制造冲突，确认第一张已重建表及两表全部历史、索引、触发器也恢复原状。没有关闭 `PRAGMA foreign_keys`，没有在迁移事务外移除任何保护。

**账套业务数据彻底清除，证据独立留存**

- `permanent_delete_company(id, db)` 与 `cleanup_expired_companies(db)` 的外部签名保持不变；内部共用清理函数，记录 `manual_permanent_delete` / `expired_company_cleanup` 来源。
- 删除前在同一写事务读取 code、name、deleted_at。动态发现表后显式跳过 `IMMUTABLE_EVIDENCE_TABLES = ["operation_audit_logs", "approval_records"]`；其他间接/直接业务清理及 companies 主行删除仍执行，保留既有 `PRAGMA defer_foreign_keys = ON` 处理循环依赖，未关闭外键检查。
- 在提交前追加一条 `账套管理 / 永久删除账套` 成功审计：原 company_id 与 object_ref、high 风险、公司 code/name/deleted_at 快照、可信来源与证据保留表名。日志写入失败会使业务清理一并回滚，不能出现业务已删却没有销毁留痕的成功结果。重复销毁已不存在的账套不伪造第二条成功事件。
- 测试逐表确认目标账套业务及 companies 主行全部清空，其他活跃账套与未到期账套所有作用域数据未变；原审计与审批记录内容、rowid 均保留，只新增一条销毁留痕，`PRAGMA foreign_key_check` 无违例。

**只读历史与写入边界**

- 管理员携带已销毁 company_id 仍能调用 `get_operation_audit_logs` 与 `get_approval_records` 读取完整历史；前者现有 LEFT JOIN 在 companies 行缺失时返回 company_name=None，原 company_id 和原始时间仍保留，销毁事件 detail 可追溯原企业名称与编码。没有扩大非管理员跨账套读取权限。
- `create_approval_record` 与 `decide_approval_record` 的活跃账套/期间存在性检查保持原样；销毁后新建、批准、拒绝审批均被阻断，不改写保留中的原审批状态。去外键只解耦证据生命周期，不绕过业务命令的有效性校验。

### 2.3 最后一次改码后的实跑结果

最终完整重跑时间为 **2026-12-14 22:14:02 至 22:20:46（Asia/Shanghai）**。全部原始输出位于 `output/verification/2026-12-14-p3b2-company-purge-and-immutable-evidence-retention/final/`；`results.json` 记录每项命令、退出码、耗时和源码 SHA-256，`sourceUnchanged=true`。

| 命令 | 退出码 | 实跑关键结果 | 原始日志 |
| :--- | ---: | :--- | :--- |
| `cd src-tauri && cargo check` | 0 | 编译检查通过 | `cargo-check.log` |
| `cd src-tauri && cargo test` | 0 | **491 passed / 0 failed / 2 ignored**；含新增 5 项保留/迁移测试，原 3 项清理测试全部 ok，main 与 doc-tests 亦为 0 failed | `cargo-test.log` |
| `npm run build` | 0 | TypeScript / Vite 构建通过 | `build.log` |
| `npm test` | 0 | **688 tests / 688 pass / 0 fail / 0 skipped** | `test.log` |
| `npm run verify:bundle-size` | 0 | 123 自有块；最大 313,806 bytes；所有应用自有块严格小于 500,000 bytes；PDF 引擎按需加载与离线资源通过 | `bundle-size.log` |
| `npm run verify:modules` | 0 | 107 专用业务路由、137 总路由、主侧栏 25，保持不变 | `modules.log` |
| `npm run verify:source-reachability` | 0 | **273 sourceFiles / 273 reachableFiles / 0 unreachable** | `source-reachability.log` |
| `npm run verify:live-module-data` | 0 | **358 前端调用 / 358 注册命令 / 358 命令属性**；双向调用及注册属性差异全部 0 | `live-module-data.log` |
| `npm run verify:audit-log` | 0 | **42 scenes / 225 history / 1 XLSX**；真实原生命令、只读详情、脱敏导出、跨账套隔离、读取失败边界通过；externalRequests=0 | `audit-log.log` |

- Rust 中 2 项 ignored 是原有、需要专门单线程命令运行的 release-performance 测试，本单未改变它们的声明，也未将其记为通过；本单必跑 `cargo test` 已满足 **0 failed**。
- 新增 5 项 Rust 测试覆盖：审计表/审批表分别或共同含旧外键的升级、原始数据与 rowid 保留、标准及自定义索引/触发器恢复、重复打开不变、合法首次决策与二次更新阻断、迁移中途失败回滚、两种销毁路径保留证据并拒绝新审批、未到期/其他账套隔离及销毁审计失败回滚。
- 最终 `cargo test` 原样通过的 3 个原阻塞项：
  1. `commands::attachment_originals_tests::attachment_company_purge_clears_only_its_content_links_and_metadata`
  2. `commands::currency_revaluation_managed_tests::managed_revaluation_company_purge_clears_circular_links_without_touching_other_company`
  3. `commands::currency_valuation_tests::deleting_a_company_removes_its_attribution_children_without_touching_other_companies`
- `final/scope.json` 记录原三个测试文件与 HEAD 完全相同；相对 P3-B 完成态，除上述 3 个 Rust 实现/模块文件外无既有源码变化，只新增 2 个 Rust 测试文件。Section 1 SHA-256 为 `4569ee1ea95d4ce3c22bbbd90fb6687f97b4b39df2d558a267b8d265f528911d`。
- `git diff --check` 通过。本单不涉及 UI / 路由 / 样式，未额外运行 route-content / routes / accessibility；必跑审计专项中的 AA、宽窄屏溢出及暗色亮底断言仍全部执行。
- 既有第三方 `pdfjs-vendor` 556,947 bytes 的构建警告保留；没有调整包体预算、chunkSizeWarningLimit 或任何断言。

### 2.4 待 Antigravity 关注的架构细节

- **无剩余验收阻塞。** P3-B 的 3 个清理冲突已由本单修复；此前回执保留当时事实，本回执记录修复后的最终结果，待 Antigravity 一并验收 P3-B / P3-B2。
- 两个既有销毁命令签名未提供操作人/会话令牌，故新增销毁留痕的 operator 保持 NULL，不伪造“管理员”或具体姓名；detail 记录可信清理来源。若后续需要精确到人归责，应另行规划授权调用上下文，不能从不可信客户端正文或全局活动用户猜测。
- 账套销毁会按既有规则清除 user_companies 等业务访问关系，未给非管理员额外历史访问权；有权管理员仍可按原 company_id 只读查证。历史审批可保留 pending 状态，但不能为不存在的账套决策或执行。
- 本单仅对证据表生命周期去外键；其他业务表外键与约束保持启用。移除证据外键不代表允许生成幽灵账套审批，也不实现任何新审批 UI 或智能体执行闸口。

---

## Section 3：设计总揽与工程验收（由 Antigravity 填写）

- **验收结论**：`验收通过`（2026-12-14，P3-B 与 P3-B2 一并收口通过）
- **核验要点 / 退回修改项**：
  - **方案 A 架构与代码审计**：
    - `src-tauri/src/db.rs` 已移除 `operation_audit_logs` 与 `approval_records` 对 `companies` / `accounting_periods` 的外键约束，并以单 `BEGIN IMMEDIATE` 事务实现旧库无损幂等重建（保留 `rowid` 与全列、双向 `EXCEPT` 校验、重建 3 索引与全部 6 个不可变触发器、失败整事务回滚），未关闭 `PRAGMA foreign_keys`。
    - `src-tauri/src/commands/companies.rs` 保持两个既有销毁命令签名不变，`purge_company_record` 显式跳过 `IMMUTABLE_EVIDENCE_TABLES`、清除其余业务数据与 `companies` 主行后同事务追加「永久删除账套」留痕（诚实留空 `operator` 不伪造姓名，`detail` 记录可信来源与账套快照），审计失败整体回滚。
    - 原 3 个账套清理测试文件未改动，未新增 Tauri command（358/358）。
  - **独立复跑与全量证据核验**：
    - Antigravity 独立复跑通过：原 3 项失败测试（`attachment_company_purge`、`managed_revaluation_company_purge`、`deleting_a_company_removes_its_attribution`）全部 ok、新增 5 项 `evidence_retention_tests`（5/5）、`approvals_tests`（8/8）、`audit_log_tests`（1/1）、`npm run build`（exit 0）、`npm test`（688/688）、`npm run verify:bundle-size`（123 应用块 `< 500 kB`，最大 `313,806 bytes`，`eagerPdfEngine: false`，`offlineResources: true`）、`npm run verify:modules`（137 路由 / 107 专属 / 25 侧栏）、`npm run verify:source-reachability`（273/273）、`npm run verify:live-module-data`（358/358 0 差异）。
    - 核对 `output/verification/2026-12-14-p3b2-company-purge-and-immutable-evidence-retention/final/results.json` 全部 9 项命令退出码均为 0（`sourceUnchanged: true`，含全量 `cargo test` 491 passed / 0 failed / 2 ignored 与 `verify:audit-log` 42 场景）。
  - **退回修改项**：无。
