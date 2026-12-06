# 第 113 批 Goals 事件配置保存修正

任务键 `goalscas`，写手 Codex，工作树 `/Users/yijun/code/molis-work/.claude/worktrees/113-pl-goals-1205`。下列行号均指这个工作树。改动叠加在上一轮未提交的刷新与分页工作上。

同机窗口持有过期配置版本时，有效编辑仍会保存。后提交的编辑在 SQLite 写事务中取得下一个实际版本，其他窗口随后就能读到。相同幂等键重试返回原事件。依据为根 `AGENTS.md` 的决定 70 及 `specs/slimming-and-unified-permissions/spec.md:17`、`specs/slimming-and-unified-permissions/spec.md:57`。

## 逐项改动

| 位置 | 改动 |
| --- | --- |
| `plugins/native/goals/src/module/event-facts-configure.ts:25`、`plugins/native/goals/src/module/event-facts-configure.ts:45` | 删除对调用方版本的比较，幂等摘要只取项目、Goal、类型和绑定。事务内读库分配下一版本，类型、绑定、事件和幂等回执一同提交。 |
| `plugins/native/goals/src/contract/goal-events.ts:115`、`plugins/native/goals/src/contract/goal-events.ts:222`、`plugins/native/goals/src/event-command-actions.ts:22` | 从模块输入、应用输入和公开动作 Schema 删除 `expected_version`，移除动作说明中的拒存承诺。动作沿用上一轮的刷新声明。 |
| `plugins/native/goals/src/http/events.ts:10`、`plugins/native/goals/src/http/events.ts:79` | HTTP 允许请求带上它读到的版本，字段名仅在现有入站许可列表中使用。路由只把幂等键、目标、类型和绑定交给动作，省略版本与携带旧值产生相同业务输入。这样也保留了此路由对其他未许可字段的原有拒绝。 |
| `plugins/native/goals/src/module/event-error-codes.ts:30`、`plugins/native/goals/src/module/event-error-codes.ts:89` | 移除 `goals.event_config.version_conflict` 的错误分类和导出映射。 |
| `plugins/native/goals/src/browser/event-forms.ts:92`、`plugins/native/goals/src/event-forms-type.ts:25`、`plugins/native/goals/src/event-forms-type.ts:42`、`plugins/native/goals/src/event-document-ui.ts:45`、`plugins/native/goals/src/event-document-ui.ts:91` | 新建与编辑记录类型的表单只提交编辑内容，去掉表单和正文上为这次比较准备的配置版本。 |
| `plugins/native/goals/src/browser/event-document.ts:329`、`plugins/native/goals/src/browser/event-document.ts:469`、`plugins/native/goals/src/demo-seed.ts:99`、`plugins/native/goals/src/demo-seed.ts:541` | 移除客户端对退役错误的识别和回填配置版本的动作。两处演示数据写入也使用无版本前提的输入。 |
| `plugins/native/goals/locales/zh.json:982`、`plugins/native/goals/locales/en.json:1078`、`plugins/native/goals/locales/ja.json:1062`、`plugins/native/goals/README.md:49` | 三语动作说明统一为登记类型与关联要求。插件手册写明同机提交顺序及多设备同步冲突的归属。 |

## 由拒变放

| 现有 owner 测试 | 旧断言 | 现在的断言与依据 |
| --- | --- | --- |
| `tests/goal-events.test.ts:396`（I3-01） | 同一 SQLite 文件的两个连接先后写入，第二个连接带版本 1，库已到 2。此前要求报 409、返回双方版本，库里只能有第一项。 | 两个连接都从版本 1 开始编辑，后一次保存得到版本 3。另一连接读回两项有效编辑，用同一业务请求重试取回原事件。两者共享同一个本地文件，适用决定 70 的单机保存规则。 |
| `tests/goals-command-actions.test.ts:47` | 经公开动作携带旧版本 0，用新幂等键提交与已存完全相同的类型和绑定，只匹配错误文案中的“版本”。 | 从版本 0 准备的编辑在第一次登记后仍能保存同一类型的新名称，并可从状态动作读回。另用新键再交完全相同的内容，精确断言原有 `goals.event_config.no_changes`。旧用例混合了版本不符与没有实际改动。 |
| `tests/goal-event-http.test.ts:1228`（W3-02-H-02） | 库为 0，请求的版本为 1，且 `types: []`。此前要求 HTTP 409、冲突详情及对应诊断记录。 | 先用无版本请求写入，再带先前读到的 0 提交有效编辑，HTTP 返回 200 且可以读回新名称。空改动单独断言 400。现有收尾版本冲突继续验证 409、详情和调用日志，强制日志写入失败继续验证 500 与完整回滚。见 `tests/goal-event-http.test.ts:131`、`tests/goal-event-http.test.ts:1240`、`tests/goal-event-http.test.ts:1253`。 |

## 保留的版本与 C-12

- `config.version` 仍由 Goals 分配。工作报告保存事实发生时的版本，同步接收会核对该版本及其配置事件。已发布记录类型的 `type_version` 也用于解释历史报告。见 `plugins/native/goals/src/module/event-facts-report.ts:90`、`plugins/native/goals/src/module/replication-validation.ts:35`、`tests/goal-events.test.ts:695`。修改已发布类型的内容使用新的类型版本。
- 真正的多设备冲突经 `plugins/native/goals/src/sync-binding.ts:9` 注册的 `project_goals` 集合进入共享副本服务。收到与本地写入冲突的远端记录时，服务保存双方内容，列出冲突并允许显式解决。见 `packages/storage/src/replica.ts:244`、`tests/personal-goals-sync.test.ts:107`、`tests/personal-goals-sync.test.ts:110`。本次没有改动这条写入或解决路径。
- 更改目标约定、显式收尾仍使用各自动作的 `expected_config_version` 与 `expected_agreement_version`。它们引用具体承诺，属于这次事件配置保存以外的合同。见 `plugins/native/goals/src/module/event-state-agreement.ts:56`、`plugins/native/goals/src/module/event-state.ts:306`。

## 已验证

- Node `v24.15.0`，两个独立连接运行生产 `GoalsModule`、Goals 的 SQLite 表结构和真实日志存储。连接 B 先读 0，A 写入 1，B 带 0 更新同一类型得到 2。读回名称、事件所记版本、同键同内容重放及同键换内容拒绝均通过。直接调用正式 HTTP 路由绑定，带 0 再写得到 3，关闭连接并重开后仍读到最后一次修改。空编辑得到 `goals.event_config.no_changes`。这项验证没有启动网络宿主。
- `tests/goals-routes.test.ts` 的四项 PG094-09 路由单元用例通过。将包导出解析到当前工作树的源文件后，Goals 服务端与浏览器端两个 `tsc --noEmit` 均通过。三语 JSON、改动 TypeScript 的语法及 `git diff --check` 通过。
- 常规包命令 `pnpm --filter @molis-ai/molis-work-plugin-goals exec tsc -p tsconfig.json --noEmit` 未通过。对照开始时的工作树内容，本次修正前后各有 50 条诊断，逐项的文件、错误码和消息一致。这份工作树缺少本地包的构建声明，常规解析报告 `platform/refresh` 缺失、动作类型不含 `invalidates` 等错误。标准测试脚本准备隔离环境时尝试绑定回环端口，沙箱返回 `EPERM`。直接加载完整 `tests/goal-events.test.ts` 时，宿主的依赖图还需要 Coding 构建生成的 `native-markdown.js`，用例未开始执行。完整构建与宿主回归留给统筹。

## 需统筹跑的测试文件

先跑上表三份 `tests/goal-events.test.ts`、`tests/goals-command-actions.test.ts`、`tests/goal-event-http.test.ts`。随后跑 `tests/personal-goals-sync.test.ts`、`tests/personal-goals-sync-refusal.test.ts` 复核 C-12，跑 `tests/goals-routes.test.ts`、`tests/goals-document-ui.test.ts` 和 `tests/goals-page-golden.test.ts` 复核页面与路由。金样差异需核对正文和表单删除的 `data-config-version` 等属性。

以下也是直接受影响的现有测试文件。行号标记改用无版本配置请求的位置，原有业务或授权断言继续适用。

| 覆盖 | 文件与行号 |
| --- | --- |
| 事件状态、决定、历史 | `tests/goal-events-state.test.ts:62`、`tests/goals-decision-actions.test.ts:149`、`tests/goal-event-document-history.test.ts:89`、`tests/goals-event-acknowledge.test.ts:185` |
| 动作、身份、生命周期 | `tests/goals-actions.test.ts:335`、`tests/goal-management-identity.test.ts:33`、`tests/goal-pin-authority.test.ts:30`、`tests/goals-lifecycle-actions.test.ts:18` |
| Web、MCP、库与进展 | `tests/goals-web-actions.test.ts:103`、`tests/goals-mcp-actions.test.ts:130`、`tests/mcp-goal-events.test.ts:80`、`tests/mcp-goal-events-state.test.ts:65`、`tests/goals-project-database.test.ts:167`、`tests/goal-work-event-momentum.test.ts:22` |
| 页面操作 | `tests/goal-event-document.e2e.test.ts:266`、`tests/goal-event-review.e2e.test.ts:22`、`tests/goal-canvas-workspace.e2e.test.ts:18` |
| 现有个人同步夹具 | `tests/fixtures/personal-goals-sync.ts:130`。由上述两份个人同步测试覆盖。 |

## 存疑与范围外交接

- 共享手册 `docs/mcp.md:94`、`docs/mcp.en.md:90` 仍把退役错误码列作示例，`docs/modules/goals.md:25` 仍写配置冲突会在写入前拒绝。`specs/action-architecture/migration-verification.md:268` 还有历史批次的旧验证描述。请统筹同批更新现行手册，并区分历史记录。
- API 快照 `tooling/gates/api/plugins/native/goals/contract.txt:69`、`tooling/gates/api/plugins/native/goals/contract.txt:81` 仍有两处旧输入合同，需在本批构建后由统筹重生。跨线调用样例 `tests/command-entry-chain.test.ts:46` 和 `tests/fixtures/locale-request-host.ts:34` 仍传旧字段，交由对应 owner 移除并复验。后一个夹具的测试入口是 `tests/canonical-json-consumers.test.ts:36`。
- 完整的 HTTP 通路、公开 ActionService、浏览器和多设备同步待统筹执行。没有改动 CI、门禁或隔离名单。本次只修改工作树和本报告，提交与推送归统筹。
