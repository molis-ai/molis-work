# 第 113 批 Todo 插件刷新线交付报告

负责人为 Todo 执行写手。插件代码和配套用例已留在当前工作树，完成静态自查。集成验收归统筹。实际分支是 `b/113-pl-todo-1205`，HEAD 与本地 `origin/main` 均为 `f719856204`。任务说明里给的是 `a/113-a-1205`，本次沿用实际工作树。下文的 `src/`、`locales/` 和 `README.md` 相对于 `plugins/native/todo/`，其余路径相对于仓库根目录。

## 两处平台依赖

1. **总览第 501 条目前会拒写，会影响待办创建本身。** Todo 已取消满 500 行时挤掉旧行、全是提醒时悄悄跳过新行的处理，活动待办和总览行仍在同一事务。当前分支及只读 X1 的 SDK 仍按 `OVERVIEW_ROW_LIMIT` 拒绝写入新行。统筹合入 S 线取消限制后，用保留原有 500 个 ID 并新增一个提醒的用例验收。见 `src/overview.ts:29`、`packages/contracts/src/platform/plugin-overview.ts:25`、`packages/plugin-sdk/src/overview-rows.ts:42`、`tests/todo-actions.test.ts:557`。
2. **主线可以拿全事件，公共接口仍需一次返回整个窗口。** Todo 已取消 20 条截断，继续读完到点提醒，再补未重复的逾期、当日截止、跟进和计划事项。当前分支及 X1 的 `WorkEventWindow` 只有 `from/to/now`，`WorkEventCollection` 返回 `source/events`，主线直接消费 `result.events`。端到端主线分页需要平台同时调整合同和消费者。见 `src/work-events.ts:18`、`packages/contracts/src/platform/work-events.ts:15`、`packages/contracts/src/platform/work-events.ts:37`、`horizontal/mainline/src/index.ts:270`。

## 刷新声明与服务端动作

| Manifest 位置 | 声明及理由 |
| --- | --- |
| `ui.views[todo]`，`src/manifest.ts:80` | 可见时每 4 秒刷新，重新可见时立即读取。关联助理工作会在别处推进，旧详情在工作运行或刚交办时每 4 秒重查。统一协议给每个视图一个固定间隔，采用 4 秒以维持原来的进度可见性。代价是空闲可见的待办页也会收到刷新。 |
| `overview_projection`，`src/manifest.ts:39` | 重新可见时读取本分区的 `task` 投影。日常写入通过 `overview` 通知更新。 |
| `search.sources`，`src/manifest.ts:40`、`src/search.ts:18` | 声明既有 `todo.search.entries` 作为列表动作，重新可见时可重读本地索引来源。Manifest 和动作上的 `search_source` 共用一份声明。 |
| `mainline`，`src/manifest.ts:41` | 声明既有 `todo.events`。重新可见和可见期间每分钟重读，覆盖没有写操作也会自然到点的提醒和跨日变化。 |

这些面都只读本地数据，因此均省略 `refresh.action`。既有页面只要求恢复可见时重读，未额外声明焦点刷新。Todo 当前没有首页卡片和徽标供数，通知也不包含 `home` 或 `badges`。

| 命令 | `invalidates` 和通知依据 |
| --- | --- |
| `todo.items.create/update/status/archive`，`src/actions.ts:123` | 显式 `[]`。请求重放、相同字段、相同状态或归档值可能没有变化。实际写入后通知 `self`，新建或修订变化通知 `search`。原先或现在有活动总览行时通知 `overview`，涉及活动事项的日期、跟进日或未确认提醒时通知 `mainline`。 |
| `todo.items.delete`，`src/actions.ts:132` | 静态 `["self","search"]`。删除成功时两处必然失去该对象，宿主从返回的 ID 确定目标。插件根据删除前的状态补发 `overview`、`mainline`，并在确有已采用该事项的整理批次时带上批次。 |
| `todo.items.batch`、`todo.changes.revert`、`todo.items.link`，`src/actions.ts:134` | `[]`。事务完成后汇总实际改变的事项。无变化的批量操作或回滚不发通知。关联增减同时标出另一端，已采用事项被撤销时还会标出需要重开的批次。 |
| `todo.reminders.acknowledge`，`src/actions.ts:144`、`src/store.ts:53` | `[]`。首次确认影响待办页、活动总览行和提醒事件。确认不增加待办修订，因此不刷新搜索。重复确认不发通知。 |
| `todo.placement.put/remove`，`src/actions.ts:152`、`src/store.ts:155`、`src/organize.ts:219` | `[]`。放置对象可以是待办或整理批次。成功写入或移走才通知该分区，重放、重复移除不发通知。移动恢复同一 ID 时也会更新引用它的批次。 |
| `todo.organize.extract/apply/close`、`todo.onboarding.draft/keep`，`src/organize-actions.ts:59`、`src/onboarding-drafts.ts:28` | `[]`。新建、处理、收起整理结果只需刷新本插件的 `todo_batch`。采用时若实际写了待办，则同一事务也带上这些待办及其聚合面。已经完成的决定、重复收起或同请求重试不会再刷新。 |

`src/plugin.ts:32` 接入 `services.ui`。`src/actions.ts:197`、`src/refresh.ts:12`、`src/store.ts:33` 在同一数据库事务内收集对象，提交后才调用 `services.ui.invalidate({ topics, subjects })`。普通写入在 `src/store-base.ts:115` 记录，删除在 `src/store-writes.ts:91` 记录。`src/store-base.ts:88` 反查受删除或恢复影响的已采用批次。浏览器所有业务写入都经这些动作，发起页按命令回执更新本页，跨页通知由写动作发出。

## 分页与页面行为

| 动作 | 新合同与使用位置 |
| --- | --- |
| `todo.items.list` | `PageRequest → Page<TodoListItem>`，额外返回视图计数、总数和当天日期。游标携带视图排序字段及 ID，上一页末项删除后仍可续读。页面搜索一次覆盖进行中和已关闭事项。总数及各视图计数仍扫描本分区轻量字段，关键词搜索还读可检索文本，完整待办只装载当页。见 `src/actions.ts:118`、`src/store-base.ts:29`、`src/views.ts:56`、`src/browser/list.ts:79`。 |
| `todo.items.get` | 单对象详情与反向关联仍一次返回，`history` 变为嵌套的 `Page<TodoChange>`，含历史总数。按修订、时间、行位置倒序续读，超过旧的 100 条仍能找到创建记录。见 `src/actions.ts:121`、`src/store-base.ts:64`、`src/store-base.ts:72`、`src/browser/detail.ts:184`。 |
| `todo.organize.list` | 返回 `Page<TodoBatch>`。先筛选待确认或全部批次，再按创建时间和批次 ID 续读。页面逐页汇总待确认候选，深链可定位后续页中的批次。见 `src/organize-actions.ts:69`、`src/organize.ts:62`、`src/browser/review.ts:27`。 |
| `todo.reminders.due` | 返回 `Page<{item, late}>`，按提醒的 UTC 时刻和事项 ID 续读。确认上一页末项后，余下提醒仍可获取。提醒区和主线均消费后续游标。见 `src/actions.ts:142`、`src/store.ts:41`、`src/browser/reminders.ts:59`、`src/work-events.ts:33`。 |

分页类型来自 `@molis-ai/molis-work-contracts/platform/refresh`。`src/pagination.ts:5` 提供动作 Schema、每次默认 50 条和读下一条判断末页的逻辑。`src/plugin.ts:50` 在 HTTP 路由上传递游标和每页数量。列表及历史提供「显示更多」，列表刷新保留已展开的深度。提醒、整理计数与关联选择器会沿 `next_cursor` 读完。见 `src/ui.ts:103`、`src/ui.ts:180`、`src/browser/commands.ts:25`、`src/browser/request.ts:25`、`src/browser/detail-pops.ts:181`。

`src/browser/events.ts:117` 订阅 `host.onRefresh`。有目标时只处理本视图或 `self` 的事项、批次，以及当前打开对象的关联。仅批次变化不会重读待办列表、提醒和无关详情。没有目标时重读当前页面。`src/browser/detail.ts:193` 保留脏编辑，干净详情在对象已删除或不可读时关闭。`src/browser/detail-panels.ts:137` 刷新关联助理工作。请求传递 `event.signal`，各读取出口在写回前核对中止状态、当前对象或读取序号。状态类型及初值见 `src/browser/types.ts:8`、`src/browser/page.ts:32`。

已有公共协议另有用途。`todo.search.entries` 已按搜索合同返回 `entries/next_cursor/collection_revision`，公用 binder 仍从完整候选集计算集合修订。`todo.composer.pick` 的 `limit` 指调用方请求的建议数。`todo.organize.get` 和两个对象读取器按一个 ID 读取，`todo.onboarding.get` 按显式传入的 ID 集合读取，放置导出携带单一对象及其完整历史。上述动作保留原合同。单次输入的字符数、候选数及写入约束也保留。见 `src/search.ts:64`、`src/search.ts:77`、`src/organize-actions.ts:71`、`src/onboarding-drafts.ts:32`、`src/store.ts:144`。

## 清理和静态核对

- 去掉页面自建的每分钟提醒定时器、详情的 4 秒重查、交办后的 1.5 秒延迟读取及 60 秒观察窗口，去掉旧可见性、助理写入和放置事件的刷新监听。搜索输入防抖、编辑保存及消息消失的计时仍服务原交互。删除旧助理专属提示的三语键和 `tests/todo-plugin.test.ts` 对旧事件字符串的断言。
- 去掉整理列表的 `LIMIT 50`、历史的 `LIMIT 100`、主线的 `MAX_EVENTS` 和 Todo 自行淘汰或跳过总览行的分支。`README.md:9` 已同步。中英日分别在 `locales/zh.json:6`、`locales/en.json:6`、`locales/ja.json:6` 补翻页文字，在三份文件第 101 行替换外部改动提示。全局手册由统筹在批次中同步，需说明新版结果形状及 `invalidates: []` 与条件通知的配合。
- Node `v24.15.0` 下只做静态阅读。33 个变更的 TypeScript 文件通过语法解析，三语 JSON 可解析，翻页参数 `shown/total` 对齐。核对了 C1 类型的公开导出、SDK 请求方法、X1 `packages/plugin-sdk/src/ui/refresh.ts` 及 `apps/workbench/src/browser/plugin-frame/child.ts:121` 的真实接线。`git diff --check` 通过。现有 API 快照只针对 `contract.ts`，其源文件本次无改动，未运行 `pnpm api:update`。
- 类型检查、构建、单测和浏览器测试均留给统筹。上手测试沿用的两个 `apps/local-host/dist/context-onboarding-*.js` 需要统筹构建，源文件存在。没有本轮运行结果可用于宣称用例已通过。

## 统筹验证文件

| 文件 | 核对的行为 |
| --- | --- |
| `tests/todo-actions.test.ts:61` | 提交后 topics/subjects、无变化、失败回滚、反向关联和分区隔离。第 98、115、425、480、557 行分别覆盖游标锚点删除、历史越过 100 条、确认后续页、主线超过 20 条及跨提醒页、总览超过 500 行。 |
| `tests/todo-organize.test.ts:658` | 撤销使已关闭的批次重新可见并发出批次目标，同一时间的 50 份记录之后还能读到更早的批次。 |
| `tests/todo.e2e.test.ts:158` | 真实页面翻待办及历史，从助理动作写入后看到已打开详情更新，仍保留已展开的列表和历史面板。 |
| `tests/todo-plugin.test.ts:198`、`tests/context-onboarding-todo.test.ts:70`、`tests/todo-replication.test.ts:60` | HTTP 路由、上手采用与重试、同步后的历史顺序及撤销继续使用新返回形状。 |

包 README 现有的其他定向回归也由统筹按批次运行，文件均在 `tests/`。刷新直接相关的有 `todo-draft-recovery.e2e.test.ts`、`todo-placement.e2e.test.ts`、`todo-assistant.e2e.test.ts`、`context-onboarding-todo.e2e.test.ts`、`assistant-reminders.test.ts`、`translation-check.test.ts`。其余清单是 `contextual-todo.e2e.test.ts`、`contextual-create.test.ts`、`project-deletion-owners.test.ts`、`action-error-model.test.ts`、`action-error-edges.test.ts`、`todo-from-inbox.e2e.test.ts`、`todo-agent-declaration.test.ts`、`web-route-table.test.ts`。见 `README.md:44`。
