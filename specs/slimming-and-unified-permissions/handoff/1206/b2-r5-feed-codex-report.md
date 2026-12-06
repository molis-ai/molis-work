Feed 的统一刷新和游标分页已实现，改动留在 `b/113-b2-r5-feed` 工作树。消息和材料支持「显示更多」，刷新会保留已展开的深度。页面命令、定时拉取和连接器回调共用事务提交后的失效通知。

**静态检查通过，运行验收待评审方执行。** `git diff --check` 通过，Feed 服务端和浏览器端 TypeScript 静态检查均为 0 条诊断。57 个变更文件均在 Feed 和 8 个已有 Feed 测试文件内。按要求没有安装、构建、运行测试或执行 Git 提交、合并、推送。第 6 节列出了两处宿主限制及仍使用旧合同的仓内消费点。

以下 `src/` 和 `locales/` 均相对于 [plugins/native/feed](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-feed/plugins/native/feed)。

## 1. Manifest 刷新声明

| 位置 | 声明 | 理由 |
|---|---|---|
| 消息页、来源设置页 `src/manifest.ts:109` | `revalidate_on_visible`，并监听 `HOST_CONNECTION_CHANGED_EVENT` | 两页共用 `directory` 视图。重新打开时需要看到后台拉取结果，账号连接变化也会影响来源设置。该事件已在 `src/manifest.ts:89` 订阅。 |
| 首页 `src/manifest.ts:53` | `revalidate_on_visible` | 首页展示来源故障和最近消息，重新可见时重读本地摘要。`src/presentation.ts:59` |
| 搜索 `src/manifest.ts:54` | `refresh: {}`，索引类型为 `feed_item`、`source` | 搜索响应手动刷新和写入后的 `search` 失效。索引直接读取本地数据。`src/content-actions.ts:18` |
| 总览 `src/manifest.ts:52` | `scheduled_run`，`revalidate_on_visible` | 即将拉取和错过拉取的摘要会随调度、用户决定和时间变化。`src/missed-pulls.ts:86` |
| 主线 `src/manifest.ts:55` | `feed.events`，`revalidate_on_visible` | 来源故障、消息、入箱和目标关联都会影响主线内容。`src/work-events.ts:9` |

这些面均省略 `refresh.action`。刷新读取现有本地事实，实际联网拉取继续由来源调度负责。Feed 没有新增轮询、焦点触发器或徽标声明。

## 2. 命令与精确失效

Feed 的命令统一声明 `invalidates: []`。事务内按主题收集实际变化的 `{kind, id}`，成功提交后再调用 `services.ui.invalidate`。同一事务中，只有对象集合相同的主题才共用一条通知。例如新增消息可以让来源计数刷新，而搜索只收到消息 ID。回滚、无变化和提交前拒绝都不发通知。若提交后才撤权，保留已提交的结果并停止通知。[src/refresh.ts:9](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-feed/plugins/native/feed/src/refresh.ts:9) · [src/runtime-writes.ts:48](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-feed/plugins/native/feed/src/runtime-writes.ts:48) · `src/runtime-actions.ts:74`

| 动作或写入入口 | 提交后何时发、发给谁 |
|---|---|
| `feed.sources.register / add_account / update / enabled / schedule / disconnect / delete` | 来源变化发 `self`。搜索字段或索引成员变化加 `search`，排期变化加 `overview`，来源故障影响主线时加 `mainline`，首页展示状态变化加 `home`。对象为来源 ID。`src/refresh.ts:40`、`src/store/sources.ts:204` |
| `feed.sources.sync / tick / wake`、定时拉取、连接器回调、监听器恢复 | 按实际落库的消息、来源、拉取记录分别通知。单纯更新拉取历史或检查点发来源 `self`，空唤醒不发。`src/plugin.ts:117`、`src/plugin.ts:245`、`src/store/listener.ts:126`、`src/store/listener.ts:202` |
| `feed.items.read / inbox / admit / disposition / restore / promote`、`feed.content.receive`、`feed.notifications.receive`、`feed.demo.seed` | 消息变化发消息 `self`，搜索修订或首页可见记录变化加 `search/home`。新增、正文或材料变化、入箱成员变化、目标关联和删除按影响加 `mainline`。来源计数变化另带来源 ID。`src/store/items/records.ts:130`、`src/store/items/ingest.ts:149`、`src/runtime-ports.ts:83` |
| `feed.rules.create / update / delete / evaluate / preview-judgment` | 规则保存和删除发规则及受影响来源的 `self`。规则更换来源时通知原、新两个来源。执行规则按实际产生的消息判断或入箱变化通知。单纯试跑判断没有 Feed 写入，不发通知。`src/out-rules.ts:74`、`src/out-rules.ts:143`、`src/application-capture.ts:94` |
| 错过拉取的登记、清理和 `feed.runs.decide` | 待处理记录实际增加、移除或首次决定时发来源 `overview`。重复登记和重复决定不发。`src/store/sources.ts:112`、`src/store/sources.ts:133`、`src/missed-pulls.ts:50` |

页面通过 `host.onRefresh` 接收通知。给出对象时，消息页先读当前排序窗口的 ID，再读受影响的行、来源面板或已选正文。没有对象时重读当前展开深度。异步读取返回后检查取消信号，再更新界面。草稿、焦点、滚动、筛选和展开状态随刷新保留，`molis-work:select-item` 继续处理选择。[src/browser/refresh.ts:19](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-feed/plugins/native/feed/src/browser/refresh.ts:19) · `src/browser/factory.ts:89`、`src/browser/factory.ts:193`、`src/browser/stage.ts:205`

## 3. 分页

以下分页使用公共 `PageRequest` 和 `Page<T>`。Feed 默认每页 200 条，沿用原首屏大小，调用方可指定其他正整数。游标保存排序值，续读无需重新找到上一页末行。[src/pagination.ts:5](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-feed/plugins/native/feed/src/pagination.ts:5)

| 动作 | 新合同与游标 | 页面用法 |
|---|---|---|
| `feed.snapshot`、`feed.stage.read` | 消息页返回 `items/next_cursor`，舞台动作将其放在 `snapshot` 内。游标为当前排序值及 `item_id`，支持时间正反序、标题和来源排序。`src/query-actions.ts:61`、`src/query-actions.ts:73`、`src/store/items/page.ts:24` | 「显示更多」追加消息。刷新保留已加载深度和当前筛选。 |
| `feed.items.reader` | 单条正文在 `item`，材料页在 `materials.{items,next_cursor}`。按唯一 `material_id` 升序续读。`src/query-actions.ts:66`、`src/application-reads.ts:32` | 阅读器内独立追加材料，并保留已展开的材料正文。`src/browser/stage.ts:83` |
| `feed.rules.list`、`feed.rules.recommendations`、`feed.rules.judgments` | 分别按 `(created_at, rule_id)`、`item_id`、判断能力的提供方 ID＋能力 ID＋版本续读。判断目录同时返回 `usages`。`src/out-rules.ts:64`、`src/rule-actions.ts:90` | 规则编辑器使用的 HTTP 目录读完各页，继续返回完整规则和判断选项。`src/out-rule-route-handlers.ts:14` |
| 来源拉取历史 | 插件内部 `runPage` 按 `started_at` 降序、`run_id` 升序续读。`src/application.ts:73`、`src/store/listener.ts:150` | 来源设置读完全部历史，可查看第 9 次及更早的拉取。`src/application.ts:80`、`src/stage-ui.ts:134` |

`feed.search.entries` 继续使用搜索合同自带的游标。`feed.content.list` 由公共工作流合同定义为完整数组，Feed 侧继续读完全部候选。`src/content-actions.ts:19`、`packages/contracts/src/platform/workflow-content.ts:138`

## 4. 删除的旧逻辑

- 删除保存后下一帧整面重读、`whenVisible` 自行重读，以及来源表单两处无目标的 `host.invalidate()`。来源保存按 ID 更新，页面重新可见由 Manifest 接管。`src/browser/factory.ts:50`、`src/browser/factory.ts:210`、`src/browser/sources.ts:207`
- 删除 `view_changed: false`、消息和材料的数字偏移翻页，以及中英日「上一页／下一页」词条。三语「显示更多」已接入页面。`src/source-actions.ts:150`、`src/browser/stage.ts:162`、`locales/zh.json:258`、`locales/en.json:306`、`locales/ja.json:298`
- 删除每个来源只展示最近 8 次拉取的截断，以及总览中即将拉取 200 行、错过拉取 250 行的两个人工配额。`src/stage-ui.ts:134`、`src/store/listener.ts:155`、`src/missed-pulls.ts:86`
- 替换了只验证旧页码、翻页后仅剩最后 5 行、首次挂载必须重复读取的测试条件。规则编辑区属于 #2657，本次按约定保留其中三处原有的 `host.invalidate()`。`tests/feed-capture.e2e.test.ts:369`、`tests/feed-feedback.e2e.test.ts:42`、`src/browser/rule-authoring.ts:102`、`:107`、`:133`

## 5. 测试与验证状态

下列是已写入的回归断言，均未执行。本次没有新增测试文件、等待时长或 `sleep`。

| 已有测试文件 | 断言覆盖 |
|---|---|
| `tests/feed-runtime-ports.test.ts:210` | 核对真实事务提交后的主题和对象 ID。分别覆盖重复接收、再次标已读、回滚、提交前拒绝、重复决定和提交后取消。 |
| `tests/feed-runtime-plugin.test.ts:1957`、`:2019` | 407 条消息按 200＋200＋7 读完，也可一次请求 407 条。删除消息或同时间拉取记录的页尾后仍能续读。205 条即将拉取和 255 条错过拉取均能进入总览。 |
| `tests/feed-native-plugin.test.ts:735` | 精确读取消息时不加载无关来源、拉取历史和目录。删除材料页尾后，下一页仍按顺序返回剩余材料。 |
| `tests/feed-out-rules.test.ts:417` | 创建时间相同的规则按 ID 排序，删除上一页末条后继续返回其余规则。 |
| `tests/feed-capture.e2e.test.ts:367`、`:405`、`:448` | 205 条消息和材料追加后，刷新仍保留首尾、选中正文、筛选和展开状态。其他消息的定向通知只请求排序索引和对应消息行。 |
| `tests/feed-capture-scenes.test.ts:75`、`:157`、`:253` | 从新 `items` 字段验证规则启停、原判断选择和替换后的选择。 |
| `tests/feed-feedback.e2e.test.ts:42`、`tests/feed-source-menu-refresh.e2e.test.ts:44`、`tests/feed-capture.e2e.test.ts:35` | 首次挂载以页面或指定来源可用为就绪条件。保留后续对真实刷新次数、菜单焦点、错误恢复和草稿的断言。 |

**S 编号用例。** 静态比对显示，改动文件内 4 个带 `S-` 编号的测试块原样保留。S-89 仍通过真实 HTTP 目录验证判断提供方变更后的拒绝行为。`tests/feed-capture-scenes.test.ts:162`

## 6. 保留的上限、宿主缺口与跨包消费点

**保留的上限。** 历史读取的三处 `LIMIT 200`、删除批次及材料读取批次都会循环到末尾。Context Ledger 每批最多查询 200 个键。信息计划中的消息、来源、Inbox 各 20 条是模型上下文预算。来源卡片最近 3 个标题和规则试览 5 条是明确的摘要或样本。`src/store/history-reads.ts:51`、`:100`、`:116`，`src/application-reads.ts:40`，`src/store/items/dispositions.ts:153`，`src/store/items/goal-links.ts:23`，`src/information-plan.ts:77`，`src/query-actions.ts:136`，`src/rule-actions.ts:45`

**总览容量。** `feed.runs.overview` 的即将拉取 20 条、错过拉取 50 条来自公共动作合同。跨项目总览另有宿主实际执行的每类 500 行上限。Feed 现在让未来和错过的拉取共用这 500 行，优先展示距当前时间最近的记录。`packages/contracts/src/platform/scheduled-runs.ts:57`、`packages/contracts/src/platform/plugin-overview.ts:25`、`apps/local-host/src/plugin-overview-service.ts:58`、`src/missed-pulls.ts:97`

**需要宿主补足的两处能力。**

1. 跨设备同步提交目前只发 `self`，没有对象 ID。Feed 同步回调也没有可靠的“已提交且确有变化”信号。远端写入后，搜索、首页、主线和总览仍可能等到下一次刷新才更新。`apps/local-host/src/runtime-sync-registration.ts:71`、`src/sync-binding.ts:161`
2. 外壳在带参数的局部读取前后都会重读原页面，并把局部返回值设为最新的可信连接槽文档。消息行更新后，仍显示在页面上的账号槽可能暂时无法选择账号。这是从宿主代码确认的风险，浏览器实操待验。`apps/workbench/src/browser/plugin-frame/view.ts:130`、`:163`，`apps/workbench/src/browser/plugin-frame/connection-slot.ts:78`

**仍使用旧合同的仓内消费点。** 检索未发现其他生产包直接解构已移除的字段。以下共享测试、夹具和 API 快照按范围留给评审方同步。

| 位置 | 需要同步的内容 |
|---|---|
| `tests/plugin-query-consumers.test.ts:51`、`:74`、`:254`；`tests/workbench-renderer-fixture.ts:31`、`:51` | 舞台旧 `snapshot.feed_items`、数字偏移，以及阅读器材料夹具。 |
| `tests/home-mcp-actions.test.ts:103`、`:188` | MCP 动作结果仍读取 `.rules` 或 `.recommendations`，现为 `.items`。 |
| `tests/personal-feed-sync.test.ts:396`；`tests/context-ledger.test.ts:212`、`:226` | 前者读取旧 `item.materials`。后者仍断言最多返回 200 条，并用数字偏移读取材料。 |
| `tooling/gates/api/plugins/native/feed/contract.txt:109` | 公开 API 快照仍记录材料读取的旧 `offset` 签名。 |