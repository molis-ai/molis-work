Inbox 已完成统一刷新与分页适配。改动留在 `b/113-b2-r5-inbox` 工作树，未提交、合并或推送。**联调前有一处必须同步：Feed 舞台和信息计划仍读取 `inbox.list` 的旧 `entries` 字段。**

已通过 `git diff --check`，包括两个新增文件的空白检查。23 个改动文件均在授权范围内，19 个 TypeScript 文件通过语法解析，三份语言包通过 JSON 解析。Manifest 权限声明与基线逐字一致，个人空间规则未改。按要求未安装依赖、构建或运行测试，以下测试结果待评审方验证。

下文 `src/` 和 `locales/` 均相对 `plugins/native/inbox/`。

## 1. Manifest 刷新声明

| 位置 | 声明 | 理由 |
|---|---|---|
| Inbox 目录与舞台 `src/manifest.ts:88` | `revalidate_on_visible: true` | 回到 Inbox 时读取当前事项。在页面停留期间，本插件的写入按事项通知。 |
| 搜索源 `src/manifest.ts:51`、`src/content-actions.ts:15` | `revalidate_on_visible: true` | 搜索收录仍待处理的事项。处理、重开或修订事项都会影响索引。 |
| 首页 `src/manifest.ts:50`、`src/presentation.ts:64` | `revalidate_on_visible: true` | Inbox 向首页提供待处理摘要、事项状态和判断标记。 |
| 主线 `src/manifest.ts:52`、`src/work-events.ts:5` | `events_action: "inbox.events"`，`revalidate_on_visible: true` | 主线实际读取 Inbox 的待处理事件。 |

四个面均使用宿主手动刷新和本地重读，省略 `refresh.action`。未设轮询、焦点刷新或事件触发器。Inbox 的首页摘要已有展示合同，没有独立的跨项目 `overview_projection` 或徽标数据源。

## 2. 命令与提交后的失效通知

以下五个条件写命令均声明 `invalidates: []`，由知道提交结果的代码发送通知。事项使用 `{ kind: "inbox_entry", id: entry_key }`，其中 `entry_key` 含主人 UUID，可区分不同插件的同名事项。[动作声明](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-inbox/plugins/native/inbox/src/actions.ts:109) · [工作流声明](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-inbox/plugins/native/inbox/src/content-actions.ts:11)

| 动作 | 实际通知 | 何时发送 |
|---|---|---|
| `inbox.entry.status` | `self, search, home, mainline`，单个事项 | Attention 写入成功，且有效状态或修订确实变化。重复完成、写入回滚均不发。`src/plugin.ts:248` |
| `inbox.content.receive` | 同上，单个事项 | Feed 入箱后核对实际记录。新建、重开或修订变化才发。若入箱已提交、后续判断报错，重新检查授权和已保存状态后补发；重放及拒绝路径不发。`src/plugin.ts:205` |
| `inbox.judgment.write` | `self, home`，整面 | 绑定事务提交且配置变化后发送。规则可能影响所有事项，因此不限定单个事项。重复保存保留原修订及已有建议。`src/plugin.ts:134` |
| `inbox.judgment.evaluate` 及后台判断 | `self, home`，逐个事项 | 每条建议写入判断账后立即发送。批次中途取消时，前面已保存的建议仍能显示。`src/scene-runtime.ts:117`、`src/plugin.ts:151` |
| `inbox.pages.generate` | `self`，本次材料事项 | 新文稿保存后发送。若 Pages 已保存可重试的失败记录，核实后也发送。已完成请求重放、撤权或没有新记录的失败均不发。`src/pages.ts:70`、`src/plugin.ts:174` |

## 3. 分页合同与页面用法

三个普通列表统一接收 `{ cursor?, page_size? }`，返回 `{ items, next_cursor }`，默认每页 50 条，末页返回 `null`。[分页实现](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-inbox/plugins/native/inbox/src/pagination.ts:5) · [插件 README](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-inbox/plugins/native/inbox/README.md:28)

| 动作 | 游标与消费方式 |
|---|---|
| `inbox.list` | 复用 Attention 原生游标，按主人 UUID、事项 ID 升序续读。最后一页刚好装满时，再探一条以确认结束。公开列表采用该稳定顺序，舞台仍按处理优先级显示。`src/plugin.ts:102`、`src/projection.ts:150` |
| `inbox.pages.results` | 按 `updated_at` 降序、`request_id` 升序。可用 `entry_keys` 筛选，HTTP 支持重复的 `entry_key`。文稿历史自动读到末页，局部刷新保留其他材料已显示的历史。`src/actions.ts:215`、`src/route-handlers.ts:35`、`src/browser/client.ts:67` |
| `inbox.judgment.recommendations` | 按 `created_at` 降序、`judgment_id` 升序。游标保存时间和 ID，上一页末条建议撤回后仍可续读。`src/actions.ts:222`、`src/pagination.ts:22` |
| `inbox.content.list`、`inbox.events` | 保留平台角色合同。工作流选择器要求完整候选数组，主线要求时间窗口输入和 `{ source, events }` 输出。两者在内部读完 Attention 各页。`src/content-actions.ts:49`、`src/work-events.ts:41`、`packages/contracts/src/platform/workflow-content.ts:140`、`packages/contracts/src/platform/work-events.ts:58` |
| `inbox.search.entries` | 保留搜索专用的 `{ cursor, limit }` 与 `{ entries, next_cursor }` 合同。`src/content-actions.ts:82`、`packages/contracts/src/platform/search-sources.ts:60` |

页面通过 `host.onRefresh` 接收通知。有 `subjects` 时只查询相关事项、详情和文稿结果，无目标时重读整面。异步读取返回后检查取消信号，再更新界面。未保存的文稿、材料勾选、滚动位置和分组展开状态均有保留处理。[页面刷新入口](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-inbox/plugins/native/inbox/src/browser/client.ts:121) · [局部更新](/Users/yijun/code/molis-work/.claude/worktrees/113-b2-r5-inbox/plugins/native/inbox/src/browser/refresh.ts:24)

## 4. 删除与清理

- 删除文稿历史的 `.slice(0, 12)`。事项详情和文稿窗口都可显示第 13 条及之后的记录。`src/browser/client.ts:67`
- 删除每次重新可见时由插件自行重读的逻辑。`whenVisible` 只保留首次装载及中断后的控件恢复，后续可见刷新由 Manifest 驱动。保留原有 `molis-work:select-item` 选择处理。`src/browser/client.ts:203`、`src/browser/client.ts:271`
- 删除页面写入成功后的无目标失效广播、路由层无条件 `changed()` 回调，以及两条只统计回调次数的旧断言。解绑测试改为重新 GET 并核对实际结果。`src/browser/client.ts:231`、`src/route-handlers.ts:24`、`tests/inbox-native-plugin.test.ts:334`
- 原 Inbox 没有 `view_changed: false`、`detail.invalidate` 分支或数据轮询计时器。本次没有退役错误码或词条。中、英、日各只更新三条动作分页说明。`locales/zh.json:131`、`locales/en.json:131`、`locales/ja.json:131`

## 5. 已改测试及其验证目标

以下断言已写入五个现有测试文件，**尚未执行**。

| 文件 | 新断言验证什么 |
|---|---|
| `tests/inbox-plugin.test.ts:150`、`:301`、`:362` | SQLite 强制回滚后状态仍为开放且零通知；实际改状态只发该事项的四个主题；重复完成、重复绑定、重复工作流入箱不多发；删除第 50 条锚点后，HTTP 仍返回余下 5 条，且末页无游标。 |
| `tests/inbox-native-plugin.test.ts:334`、`:423`、`:444` | 解绑后重读为空；局部请求只查去重后的指定事项，包含已删除事项时也不枚举整面；多条建议同一时刻写入且锚点消失时，后续 ID 无遗漏。 |
| `tests/inbox-action-scenes.test.ts:52` | 批量判断中途取消，只有已经提交的第一条发出 `self, home`；重试余项后，每个事项各有一次通知。 |
| `tests/inbox-prepared-pages.test.ts:189`、`:215`、`:224` | 来源、权限或提供方撤回时零通知；成功后重放只通知一次；失败记录和重试成功记录各在实际保存后通知对应材料。 |
| `tests/inbox-current.e2e.test.ts:196` | 真实事项读取返回后取消，界面保持旧值；正常送达只更新指定行，不整页读取。无关行保留原 DOM，折叠状态、草稿和勾选保留，53 条文稿历史完整可见。 |

**带 `S-` 编号的用例。** `tests/inbox-action-scenes.test.ts:263` 的 `S-inbox-entry-key` 只调整了建议读取辅助函数取 `.items` 的位置，伪造键拒绝等原断言保留。`tests/inbox-current.e2e.test.ts:20` 的 `S-75 ⑥` 用例未动。范围外的 `S-attention-handling` 和 `S-inbox-entry-key` 仍有旧字段读取，按静态核对会与新合同冲突，位置见下节。

## 6. 保留的上限、平台缺口与跨包消费点

**保留的上限。** 首页摘要的 5 个事项来自平台 `PRESENTATION_LIMITS.overview_subjects`。搜索每页最多 500 条来自搜索合同，600 字符是单条摘要长度。Feed 简介每次读 200 个 ID，会继续读完后续批次。手动判断的“前 20 条”、生成材料数、标题 80 字符、要求 4000 字符、请求 ID 长度和判断文本 8000 字符均属于单次动作输入或模型预算。`src/presentation.ts:82`、`packages/contracts/src/platform/presentation.ts:16`、`packages/contracts/src/platform/search-sources.ts:13`、`src/content-actions.ts:89`、`src/plugin.ts:162`、`src/browser/client.ts:224`、`src/actions.ts:15`、`src/actions.ts:138`、`src/scenes.ts:12`

**平台缺口。** Attention 已提供稳定游标。缺的是其他插件直接写 Attention 后，已打开的 Inbox 可订阅的通用事件。宿主现有 `attention` 帧没有接入插件视图的 `onRefresh`，Feed 也未发布对应事件。此类外部变化目前在手动刷新或页面重新可见时追上。另有两处底层读取仍是全量：Pages 的生成记录和判断账的 `latest(sceneId)`。Inbox 已对外分页，数据量大时每页仍有全量读取成本。`apps/local-host/src/project-host.ts:329`、`apps/workbench/src/browser/plugin-frame/view.ts:178`、`packages/contracts/src/platform/plugin-events.ts:42`、`plugins/native/feed/src/manifest.ts:84`、`plugins/native/pages/src/store-generations.ts:30`、`packages/contracts/src/platform/plugin-judgments.ts:29`

**范围外仍需同步的位置。**

| 消费方 | 具体影响 |
|---|---|
| Feed 生产代码 | `plugins/native/feed/src/plugin.ts:203` 仍直接取 `.entries`。同一读取函数供舞台和信息计划使用，需累计各页 `.items` 直到 `next_cursor === null`。两个接线点在 `:215`、`:218`。 |
| 跨包动作与 MCP 测试 | 旧 `.entries`、`.results` 或 `.judgments` 读取位于 `tests/feed-item-actions.test.ts:75`、`tests/feed-runtime-plugin.test.ts:1920`、`tests/home-mcp-actions.test.ts:168`、`:213`、`tests/optional-areas-call-log.test.ts:159`、`:167`、`tests/pages-cross-module.test.ts:54`、`:87`。 |
| 受保护的安全用例 | `tests/security-invariants-attention-inbox.test.ts:204`、`:670` 和 `tests/pages-cross-module.test.ts:82` 后的读取仍依赖旧字段。联调时需更新取数方式，保留原安全断言。 |
| HTTP、桌面与端到端夹具 | `tests/fixtures/web-route-table.snapshot.json:786` 仍期待 `entries`；`tests/fixtures/inbox-http.ts:15` 仍传已删除的 `changed()`。旧响应读取还见 `tests/desktop-tui.test.ts:1396`、`tests/project-user-journey.e2e.test.ts:112`、`tests/long-content-viewport.e2e.test.ts:65`、`tests/live-product-integration.e2e.test.ts:29`。 |