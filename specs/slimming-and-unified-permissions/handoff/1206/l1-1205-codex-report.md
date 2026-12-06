# 第 113 批 L1 执行交接（写手 Codex，统筹接手验收）

交接日期为 2026-12-05。工作树为 `/Users/yijun/code/molis-work/.claude/worktrees/113-l1-paging-1205`，分支为 `s/113-l1-paging-1205`。总览、到期登记和工作终端对象原文已按任务书改入工作树。提交、合并、完整构建、运行回归和评审归统筹。下文的文件行号都相对于这棵工作树。

需求沿用 `specs/slimming-and-unified-permissions/spec.md` 的 SLIM-20 和 §5.6、§5.8、§5.9，以及同笔记目录 `c-manifest-protocol-design-1205.md` 的 S03、S06、S08、§4 和 §7.9。§7.9 已记录 12-05 的「去掉限制」选择。

## 由拒变放

| 原行为 | 本次放开 | 对应回归 |
| --- | --- | --- |
| 同一安装、分区、种类的第 501 条总览写入会被拒，部分插件为此先逐出旧行 | 独立分区库和项目主库都接受后续合法行，早先的行及其提醒可以并存 | `tests/partition-platform-services.test.ts:291`、`tests/security-invariants-partition-isolation.test.ts:388`、`tests/coding-store.test.ts:144`、`tests/images-background-reports.test.ts:49` |
| 同一安装、分区的第 1,001 条插件到期登记会被拒，超过 1,000 条的总览提醒整组替换也会失败 | 逐条登记和整组对账均保留全部有效提醒。已投递时间仍去重，更改时间仍能重新登记 | `tests/partition-platform-services.test.ts:137` 同时登记 1,003 条插件提醒和 1,003 条总览提醒，按身份核对全部投递及重新对账 |
| 单来源原文超过 12,000 个 UTF-16 单元会被截断，宿主只收前四个非空来源，终端输入 Schema 也有相同限制 | 本人有权读取的每个来源都能提供完整非空正文，第五个及后续来源正常参与，继续执行既有脱敏和不可信数据分区 | `tests/security-invariants-subject-context.test.ts:86`、`tests/goals-terminal.test.ts:325` 从五个实际声明的插件读取来源，再提交给终端提示接口 |

## 总览

- 新接口接收 `{ kinds?, cursor?, page_size? }`，返回 `{ items, next_cursor, updating?, incomplete? }`。使用 C1 的 `PageRequest` / `Page<T>`，删除旧 `limit`、返回字段 `rows`、2,000 条读取上限及对应 Schema 条数限制。第一页接受空游标，只有 `next_cursor === null` 表示读完。见 `packages/contracts/src/platform/refresh.ts:60`、`packages/contracts/src/platform/plugin-overview.ts:188`、`packages/contracts/src/services/search.ts:323` 和 `apps/local-host/src/overview-actions.ts:34`。
- 分区 SDK 和主库宿主的写入口都移除了计数拒写。索引重建在一个只读事务中迭代该库所有声明种类的行。读页以排序时间、分区、行 ID、安装和种类共同定位。同一时刻可以有多个来源，删掉上一页末行后仍能继续。跨请求读取当前数据，期间修改某行的排序时间会改变它相对游标的位置。游标对调用方隐藏排序时间和身份，授权与字段在每页分别复核。调用方省略页大小时读 200 条，可以直接要求更大的一页。见 `packages/plugin-sdk/src/overview-rows.ts:34`、`apps/local-host/src/plugin-overview-service.ts:51`、`packages/storage/src/adapters/overview-index.ts:128`、同文件第 147、203 行、`horizontal/search/src/overview.ts:138`。共用 SQLite 分页实现是**新增文件** `packages/storage/src/sqlite-keyset-page.ts:6`，统筹提交时请一并纳入。
- 个人待办先展示一页，点「加载更多待办」读取下一页。后台任务与定时运行要算全量汇总，沿游标读到末页，也能越过字段或成员过滤后为空的中间页。原有 750 ms 的更新中重试保持原表达式。见 `apps/workbench/src/browser/personal-tasks.ts:50`、`apps/local-host/src/home-overview.ts:140`、同文件第 149、227、309 行，浏览器用例在 `tests/issue-global-navigation.e2e.test.ts:323`。
- 事件窗口归投影主人。Manifest 解析器接受可选的正整数字段 `overview_projection.event_window_days`，省略时平台没有日期边界。原来的平台常量只控制重复事件向前展开。Jelly 在自己 Manifest 里声明 90 天并用同一字段按当地日历展开重复事件，一次性事件独立保留，包括很久以前的事件。可由其他插件声明不同天数。见 `packages/contracts/src/platform/plugin-overview.ts:148`、`packages/plugin-sdk/src/partition-declarations.ts:43`、`packages/plugin-sdk/src/overview-rows.ts:57`、`plugins/native/jelly/src/manifest.ts:43`、`plugins/native/jelly/src/overview.ts:9` 和第 90 行。120 天、未声明及无效声明的例子在 `tests/partition-platform-services.test.ts`。
- 同步删除四个插件为迁就 500 行所做的逐出、漏写或补回逻辑。见 `plugins/native/todo/src/overview.ts:29`、`plugins/native/images/src/overview.ts:22`、`plugins/native/coding/src/store.ts:140`、`plugins/native/jelly/src/store.ts:72`。Jelly 的同步写入和本机写入均走相同投影，重复日程继续滚动。各插件仍按自己的业务定义决定哪些行已完成、归档或过期。总览标题、标签及到期键的字段格式继续使用现有合同。

## 到期登记

- 插件服务的 `list(page?)` 返回 `Page<PluginDueEntry>`。宿主先限制本次安装、分区和 `plugin` 来源，再读取一页。登记、取消、已有键改期仍用原有入口。见 `packages/contracts/src/platform/plugin-due.ts:20`、`apps/local-host/src/plugin-partition-services.ts:134`、`horizontal/scheduler/src/due-registry.ts:69` 和第 134 行。
- 总览提醒在同一个 SQLite 事务内处理撤回的提醒与已送达回执，非法输入仍回滚。当前登记、过期记录和待投递记录均分页，定时器固定本轮到期截止时刻，按页唤醒和结算。Jelly 检查自己的滚动提醒时也会续读。见 `horizontal/scheduler/src/due-registry.ts:91`、同文件第 146、158、276 行、`plugins/native/jelly/src/overview.ts:50`。JS 定时器夹紧、七天过期和失败重试各沿用原规则。

## 对象原文最后去了哪里

本人页面按正在展示的项目插件逐个调用其 `ui.subject_context` 只读动作，SDK 保留原有的去首尾空白和跳过空来源行为。工作台将来源交给对象工作终端，宿主组装提示时继续遮盖凭据并中和外部块标记。结果用于复制、填入 PTY 或用户主动发送。用户可以在 PTY 中使用外部 AI 命令行。整条路径没有调用 Molis 的 `horizontal/agent-host`，因此这里无需分配模型 token。真正的 Molis 模型运行继续由 `effectiveContextWindow` 结合所选模型窗口和会话预算计算。

- 收集及动作合同见 `apps/local-host/src/subject-context-http.ts:60`、`packages/plugin-sdk/src/subject-context.ts:47`、`packages/contracts/src/platform/plugin-manifest.ts:167`、`packages/contracts/src/platform/work-terminal.ts:119`。
- 装配和去向见 `apps/local-host/src/work-terminal-service.ts:355`、`packages/plugin-sdk/src/work-terminal.ts:58`、`apps/workbench/src/terminal/client-prompt.ts:43`、同文件第 79、89 行。模型预算在 `horizontal/agent-host/src/adapters/prologue-frozen.ts:13`、第 64 行。
- 另一个可观测边界属于共用本机 JSON 请求入口。浏览器把多份来源重发给终端提示接口时，整个请求体若超过 256,000 个 UTF-8 字节，现有服务明确返回 `actions.input_too_large`。它仍影响超大正文在这一步的交付，五来源回归的输入处在该传输边界内。本单授权变更的是 12,000 字与四来源限制，共用入口留给统筹判断。见 `apps/local-host/src/work-terminal-http.ts:53` 和 `apps/local-host/src/web-http.ts:358`。

## 错误码、词条和文档

删除了六个导出常量 `OVERVIEW_ROW_LIMIT`、`OVERVIEW_READ_LIMIT`、`OVERVIEW_EVENT_WINDOW_DAYS`、`DUE_ENTRY_LIMIT`、`UI_SUBJECT_CONTEXT_LIMIT`、`UI_SUBJECT_CONTEXT_PLUGINS`，以及两条仅解释旧总量上限的内联拒绝文案。旧拒写共用 `actions.input_invalid`，其他真实输入校验仍使用此码。这些上限没有专属错误码或中英日词条可删。个人待办新增 `workbench.personal-tasks.load-more` 的中、英、日文本。

开发说明在 `skills/molis-plugin-dev/elements.md:124`（另见 S06、S08）、`skills/molis-plugin-dev/partitions.md:96`、`skills/molis-plugin-dev/ui.md:82`、`docs/platform/LOCAL-HOST.md:34`、`docs/platform/PLUGIN-DEVELOPMENT.md:265`。相关包 README、设计与 Prologue Skill 及现行评审提示词已同步。平台层通过通用合同处理插件。

## 验证和需统筹事项

- Node 为 `v24.15.0`。`pnpm api:update` 成功，提交范围内有三份生成快照（contracts 的 `platform/plugin`、`services/search` 和 plugin-sdk 的 `index`），重复生成没有差异。`pnpm boundary:check` 通过，输出 `errors: []`。`git diff --check` 通过。
- 按各包自身的 `tsconfig.json` 跑 `tsc --noEmit`，contracts、plugin-sdk、storage、scheduler、search、Todo、Jelly、Images 和 Coding 九包全部通过。
- 宿主六处改动的补充源码类型检查只在未改动的 `modules/sync-replication/src/transport.ts:69` 报合并类型环境中的 `Buffer` / `RequestInit.body` 冲突。连同 owner 测试的扩大检查也定位了下列受保护用例与既有 fixture 诊断。该次检查覆盖的改动行无直接诊断。正式宿主构建仍需统筹环境。个人待办浏览器入口使用工作台的浏览器配置和 SDK 的正式全局类型声明，定向 `tsc --noEmit` 通过。
- 单文件测试入口在运行断言之前会创建回环探测端口（`scripts/run-tests.mjs:180`、`scripts/ci-linux-probe/run.mjs:26`）。分别排入的 `tests/security-invariants-subject-context.test.ts` 和 `tests/partition-platform-services.test.ts --test-name-pattern=SLIM-20` 都在此处得到 `listen EPERM 127.0.0.1`。运行期行为、端到端浏览器和真实 PTY 的验收仍由统筹执行。
- **需统筹处理八个带 `S-` 的既有用例。** 它们同在 `tests/security-invariants-partition-isolation.test.ts`，仍使用旧返回字段 `.rows`、数组形式的 `due.entries()` 或分区位置参数。类型检查已定位冲突。按工单保留了受保护用例的断言，生产合同没有引入兼容别名。

| 测试起始行 | 原断言所保护的行为 | 旧接口所在行 |
| --- | --- | --- |
| 321 | 本人、助理的分区和字段授权，读取中撤权 | 329、332、336、338、346 |
| 350 | 休眠项目同步与重建不唤醒插件 | 357、358、367、372 |
| 431 | 到期只唤醒所属安装和分区 | 443、456、463–465 |
| 661、749、798 | 成员目录不可读、成员移除、项目回收和恢复时的登记隔离 | 685、764、812 |
| 1331 | 受保护动作按授权读取，撤权立即生效 | 1351、1369 |
| 1384 | 符号链接跨分区时读不到行 | 1414 |

### 统筹的定向测试清单

使用 `export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH` 选定 Node。按仓库约定先完成构建，每次用 `node scripts/run-tests.mjs <一个文件>`。建议先跑这三组，再按统筹的完整回归流程收口。

| 验证内容 | 文件 |
| --- | --- |
| 两种总览写入口、2,005 条投影、相同排序时间、上一页末行删除、授权过滤后的空页、到期登记与投递、Manifest 窗口和回收隔离 | `tests/partition-platform-services.test.ts`、`tests/security-invariants-partition-isolation.test.ts`、`tests/scheduler.test.ts` |
| 插件保留业务行与提醒，后台汇总、定时运行、跨项目个人待办按钮和同步消费者 | `tests/todo-actions.test.ts`、`tests/coding-store.test.ts`、`tests/images-background-reports.test.ts`、`tests/jelly-actions.test.ts`、`tests/coding-background-tasks.test.ts`、`tests/home-background-completeness.test.ts`、`tests/runtime-overview.test.ts`、`tests/issue-global-navigation.e2e.test.ts`、`tests/call-budget.test.ts`、`tests/host-pages-error-model.test.ts`、`tests/personal-sync-creative.test.ts`、`tests/work-brief-plugin.test.ts` |
| 对象全文、五个真实插件来源、终端组装、外部数据标记与插件页面权限 | `tests/security-invariants-subject-context.test.ts`、`tests/goals-terminal.test.ts`、`tests/desktop-tui.test.ts`、`tests/security-invariants-plugin-pages.test.ts` |

搜索候选和外壳 attention 仍归 X1。当前源码、用例、手册、三语 UI 文案与生成快照均留在此工作树，待统筹提交。

## 第二轮：S- 用例改取数形状

`tests/security-invariants-partition-isolation.test.ts` 的八个用例都按每页一条取数，使原有的多分区数据覆盖续页。全量读取累积每页的 `items`，遇到空页也继续，直到 `next_cursor === null`。原先需要等索引刷新的地方仍在第一页调用 `refreshedOverview`。

1. `UPP-06 S-partition-isolation the overview gives the person what they can read, the assistant only granted partitions and fields, and every other caller nothing`：解构 `rows` 或直接取 `.rows` → 用原调用者和授权回调逐页取 `.items`，再核对本人可读分区、助理可读字段和撤权后的空结果，断言未变。
2. `UPP-34 S-partition-wake-scope a synchronized write into a dormant partition updates the overview without starting anything; a rebuild starts nothing either`：总览取 `.rows`、到期登记取 `due.entries().map(...)` → 初读、同步后重读和重建均收齐总览页，全局到期登记也收齐各页再取分区、来源和键，断言未变。
3. `UPP-32 S-partition-wake-scope batch 108 on the Host: a Todo reminder and an Images deadline that fall due wake only their own (plugin, partition); the rest stay asleep`：对 `due.entries(project_id)` 直接计数、筛选或映射 → 对 `due.entries({ partition_id, cursor, page_size: 1 })` 收齐各页后用原插件和到期时间条件核对 A、B、C，断言未变。
4. `UPP-21 S-partition-isolation a partition whose membership cannot be read starts no shipped plugin and stops or disables none; binding the catalog starts its members`：`due.entries().filter(...).map(...)` → 每次重新打开登记库，读遍所有分区的 `.items`，按原安装筛选并取分区，断言未变。
5. `UPP-21 S-partition-isolation a partition the bound catalog no longer lists is unknown: its running member keeps running, nothing is disabled or unwired, and a new group instance there enables no shipped plugin`：`due.entries().filter(...).map(...)` → 每次核对都重新读遍登记页，按原安装取分区，仍检查目录不再列出项目、组实例重启时登记均保留，断言未变。
6. `UPP-21 S-partition-isolation recycling a project, here or by a synced recycle, closes it first: its plugin instance stops, no request or due wake reopens it, its due entry waits and a restore brings it back`：`due.entries().filter(...).map(...).sort()` → 逐页读全登记，再按原安装筛选、取分区并排序，沿用本地回收、同步回收和恢复时的检查，断言未变。
7. `UPP-06 S-partition-isolation overview.read@1: the person reads every partition's waiting entries, the assistant only what the person granted in its settings, revoked at once; other callers are refused`：通知与待办分别取动作结果的 `.rows` → 每页用同一调用者和原 `kinds` 调用 `overview.read@1`，收齐 `.items` 后按原条件核对授权字段、实时撤权和不可访问的项目，断言未变。
8. `UPP-06 S-partition-isolation AP-01 mainOverviewLibrary, attentionOverviewLibrary, and overview index reject symlink escapes across partitions`：符号链接场景对 `readOverview(...).rows` 断言为空 → 收齐该读取的所有 `.items` 后仍与 `[]` 比较，原有拒绝和返回 `null` 的检查保留，断言未变。

### 验证

- 在仓库共用机器槽内用 Node 24.15.0、TypeScript 5.9.3 运行 `tsc --noEmit --pretty false`。临时配置继承 `tooling/types/tsconfig.tests.json`，将工作区包的公开导出指向本树源码。同一配置下，第一轮文件副本有 50 条诊断，当前测试文件为 **0 条**。[检查配置](/var/folders/9l/7rcf4m9j1v34yvy6jf3jpdsc0000gn/T/l1-s-tests-kv3k1875/compare.json) · [编译器输出](/var/folders/9l/7rcf4m9j1v34yvy6jf3jpdsc0000gn/T/l1-s-tests-kv3k1875/compare.log)
- 对照编译整体退出码为 2。除第一轮副本外，另有 13 条其他文件的诊断与改前逐条一致。四个测试夹具共 12 条，与仓库基线计数相符（`test-home.ts` 4 条、`home-runtime.ts` 3 条、`plugin-actions.ts` 3 条、`plugin-owner-files.ts` 2 条）。另 1 条是 `modules/sync-replication/src/transport.ts:69` 的 `Buffer` 与 `RequestInit.body` 类型冲突。
- 对比改前与改后的测试语法树，全文件的用例名和顺序一致。八个用例的 80 处断言调用保留了原断言种类、期望值和消息，`throws` 与 `rejects` 的被测调用及拒绝条件也一致。`git diff --check` 通过。单文件运行入口会在 `scripts/ci-linux-probe/run.mjs:26` 调用 `listen`，本轮按端口限制未运行用例。

## 第三轮：复跑红用例

第三轮修改了五个用例文件和共用夹具 `tests/fixtures/overview-rows.ts`。正式类型门禁和进程内验证已通过，五个完整测试文件待统筹本机复跑。下文的“改前”行号以本轮起点 `79ff2e2d73` 为准。

1. **B2R-02，Home 关注挂住。** 改前 `tests/home-background-completeness.test.ts:47` 在真实索引返回值上调用 `rows.some()`。索引自 `horizontal/search/src/overview.ts:152` 返回 `{ items, next_cursor }`。后台任务在 `apps/local-host/src/home-overview.ts:149` 遍历各页，第 227 行在交付时重读。抛错的是用例安装的索引拦截器。失败后，`apps/local-host/src/attention-http.ts:58` 捕获异常，第 71 行照常返回 HTTP 200 和 `background_tasks: null`。改前用例第 54 行只等“提供方已进入、两条投影已读到”，后一个信号永远不来，第 56 行的 `finally` 就无法释放第 51 行扣住的提供方。宿主关闭要等在途操作归还项目（`apps/local-host/src/local-host.ts:400`、`apps/local-host/src/local-host-project-line.ts:354`），于是先出现用例超时，随后出现 `host.close_timeout`。

   现在夹具每页读一条，在同一次索引读取的各页中检查 `page.items`，把完整页交还生产代码。用例同时观察 HTTP 请求和原有信号，提前收到局部结果会立即报错，HTTP 拒绝则直接传播原错，两条路径都会执行释放。原有检查仍要求只去掉 A 的插件任务，保留 B 的插件任务和 A、B 的系统任务。见 `tests/fixtures/overview-rows.ts:24`、第 42 行和 `tests/home-background-completeness.test.ts:44`、第 49 行。同文件第 121 行的撤权场景也使用这个失败出口。
2. **UPP-30，运行面板返回 500。** 改前 `tests/runtime-overview.test.ts:315` 对计划运行索引页调用了同一个 `rows.some()`。该拦截器在两次普通可读性检查之后装入，触发的是移除插件时正在进行的第三次请求。产品入口 `apps/local-host/src/runtime-overview-http.ts:32` 将计划运行交给 `homeScheduledRuns`，后者在 `apps/local-host/src/home-overview.ts:309` 逐页汇总，`apps/local-host/src/runtime-overview.ts:136` 在其他提供方返回后复核。现用与 Home 关注相同的分页观察和失败释放方式，继续要求 HTTP 200、A 被隐藏、B 可见。见 `tests/runtime-overview.test.ts:301`、第 313、319 行。
3. **UPP-31，全 Home 卸载。** `tests/partition-platform-services.test.ts:362` 在卸载前检查首次刷新，旧期望仍写 `rows: []`。现完整比较 `items: []`、`next_cursor: null`、`updating: true` 和原来的三个刷新分区。第 378 行起继续检查个人分区、项目 A、项目 B 的到期登记、总览和证据持有，以及该安装的个人设置。
4. **UPP-15，Jelly 的 90 天窗口。** `plugins/native/jelly/src/overview.ts:9` 声明 90 天，`plugins/native/jelly/src/manifest.ts:43` 引用该声明，重复日程在 `plugins/native/jelly/src/overview.ts:90` 用它展开。SDK 在 `packages/plugin-sdk/src/partition-declarations.ts:47` 校验显式天数，在 `packages/plugin-sdk/src/overview-rows.ts:58` 对省略的天数返回无截止日期。`tests/jelly-actions.test.ts:38` 的 Manifest 期望已补上 `event_window_days: 90`。
5. **三份测试的六个类型错误。** 改前 `tests/home-background-completeness.test.ts:47`、`tests/runtime-overview.test.ts:315` 各有一次对分页对象调用 `.some()` 的 TS2339，回调的 `row` 随之触发 TS7006。改前 `tests/security-invariants-personal-partition.test.ts:325` 对 `DueRegistry.entries()` 的 `Page<DueEntryRecord>` 调用 `.map()`，对应同样两条诊断。现在个人分区用例从第 326 行开始按游标读完所有分区的登记，再在第 332 行用原顺序和原期望 `[[PERSONAL_SPACE_PROJECT_ID, "r"]]` 比较，任何多出的登记仍会导致失败。[改前逐行诊断](/private/tmp/claude-501/s/014332130738/scratchpad/codex/l1-round3.ttPPSX/before-types.log)

### 验证结果

- Node `v24.15.0` 下运行 `node scripts/machine-slot.mjs run health --label l1-round3-test-types -- node scripts/gates/test-typecheck.mjs --base origin/main`，退出码 0。三份点名文件均从 2 条降至 0 条，全仓 3,505 条既有诊断与基线逐文件相符。`git diff --check` 通过。[类型门禁输出](/private/tmp/claude-501/s/014332130738/scratchpad/codex/l1-round3.ttPPSX/typecheck.log)
- 临时 SQLite 库中的后台任务和计划运行都实际读了两页，每页一条。后台任务先读到 A、B，随后在测试中撤去 A 的插件成员资格并调用真实的 `pluginDisabled` 清理其投影，交付时只剩 B。运行面板在汇总和交付时分别读完两页，撤回 A 的可读性后只见 B，缓存的计划运行在清理 A 的安装投影后也只返回 B。另在个人分区、A、B 各写入总览和到期登记，调用全 Home 卸载使用的 `forgetInstallationPlatformRecords` 后，两处均返回无续页的空结果。
- 把旧 `.some()` 注入真实索引读口，在进程内重现 `attention part_failed` 和运行面板读取的 `TypeError`。直接调用关注处理器确认它返回 200、该部分为 `null`、其他部分照常可读。两种提前结束都能退出测试等待。已持有的项目操作释放后，`LocalHost.close()` 完成，状态为 `closed`。同次验证实测 Jelly 的 Manifest 解析出 90 天，去掉字段再解析则没有该字段，计算窗口返回 `null`。[进程内验证输出](/private/tmp/claude-501/s/014332130738/scratchpad/codex/l1-round3.ttPPSX/verified.log)
- 用 TypeScript 语法树对照改前和改后的个人分区安全文件。8 个用例顺序一致，4 个名称含 `S-` 的用例正文逐字一致。全文件 64 处断言的方法、期望及消息全部一致，唯一变化的实参是恢复后登记的取数表达式。

### 沙箱边界与统筹复跑

本轮没有新增被沙箱拒绝的命令。第一轮已记录单文件测试入口的 `listen EPERM 127.0.0.1`。该入口在 `scripts/run-tests.mjs:180` 调用 `scripts/ci-linux-probe/run.mjs:26` 监听回环端口，先于任何用例断言。本轮的运行证据来自既有构建产物、真实临时库和进程内调用。完整 HTTP、实际移除插件的请求、快照恢复和测试进程自然退出交给统筹本机验证。

已核对以下五个文件都在 L1 工作树中。请逐文件运行，前两项同时核对测试进程自行退出及关闭日志。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
node scripts/run-tests.mjs tests/home-background-completeness.test.ts
node scripts/run-tests.mjs tests/runtime-overview.test.ts
node scripts/run-tests.mjs tests/partition-platform-services.test.ts
node scripts/run-tests.mjs tests/jelly-actions.test.ts
node scripts/run-tests.mjs tests/security-invariants-personal-partition.test.ts
```
