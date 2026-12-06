# 第 113 批 Jelly 插件刷新线交付报告

Jelly 写手已在指定工作树完成包内改动，等待统筹合入 X1 后验证。工作树实际分支为 `b/113-pl-jelly-1205`，基线 `f719856204`。下文 `src/`、`locales/`、`README.md` 均相对 `plugins/native/jelly/`，其他路径相对仓库根目录。

## 页面与聚合面

| 入口 | 策略及理由 | 位置 |
| --- | --- | --- |
| Jelly 导航视图 | `revalidate_on_visible: true`。页面重新可见时重读当前页签，手动刷新也读当前页签。日历和笔记都来自当前分区的本地库。 | `src/manifest.ts:58`，`src/browser/client.ts:287`、`:729` |
| 日程总览 | `revalidate_on_visible: true`。总览重新可见时读 Jelly 的 `event` 投影，能看到窗口推进或离开期间发生的修改。 | `src/manifest.ts:43`，`src/plugin.ts:24` |
| 全局搜索的 Jelly 来源 | `revalidate_on_visible: true`。将已有搜索动作和同一组日程、笔记对象种类登记到 `search.sources`，切回时按本地集合版本读索引。 | `src/manifest.ts:44`，`src/search.ts:9`、`:20`、`:36` |

以上三个入口都可直接读本地事实，因此省略 `refresh.action`。没有业务定时拉取或独立焦点刷新需求。Jelly 的 `navigator` 声明提供打开插件的入口，Manifest 中没有首页卡片供数、主线来源或徽标。

- `src/browser/types.ts:7`、`:44` 和 `src/browser/api.ts:43` 接入宿主 `onRefresh` 与公共 `Page<T>`。每次翻页前、读回后以及写入状态前检查请求是否仍有效。`src/browser/client.ts:733` 在卸载时注销处理器。
- `src/browser/client.ts:220`、`:243`、`:255`、`:272`、`:287`、`:357` 按 `topics`、对象种类及打开的笔记 ID 选择读取。日程或分类通知重读日历，笔记通知更新月历圆点、所选日右栏或笔记列表。阅读中的笔记只在自己的对象变化或整面刷新时重读。无 `target` 时重读当前面。中止后的响应和错误不会改界面。
- `src/browser/client.ts:175` 保留刷新时正在输入的快速添加文字、分类输入、焦点和列表滚动位置。编辑中的笔记保留草稿和当初读到的版本。`src/browser/events.ts:232`、`src/browser/views.ts:289`、`:324` 提供「显示更多随手记」，刷新后仍保留已经展开的列表深度。
- `locales/zh.json:10`、`locales/en.json:10`、`locales/ja.json:10` 更新三个列表动作的说明，各文件对应第 10、34、40 行。三语第 144 行新增翻页按钮文案。`README.md:34`、`:41`、`:49`、`:53` 说明分页、刷新和现有总览边界。

## 写入后的失效范围

下表均使用宿主提供的本分区及本插件身份。声明省略时沿用 12 月 5 日决定的成功命令默认 `self`。显式 `[]` 将发通知的决定交给执行该动作的处理器，避免一次写入触发两份通知。

| 动作或事件 | 接收面与理由 | 位置 |
| --- | --- | --- |
| `item.create`、`item.discard`、`item.update`、`item.delete`、`series.create`、`series.delete` | `self, overview, search`。日程会改变日历、未完成日程的总览行、搜索条目。宿主从动作结果或输入提取对象 ID。 | `src/actions.ts:52`、`:55`、`:57`、`:59`、`:61`、`:66`，`src/refresh.ts:9` |
| `note.save`、`note.delete` | `self, search`。笔记出现在 Jelly 的日历和笔记页，也参与搜索。 | `src/actions.ts:75`、`:78`，`src/refresh.ts:10` |
| `category.save` | 使用默认 `self`。分类的名称、颜色和顺序由 Jelly 日历消费。 | `src/actions.ts:69` |
| `series.update` | `invalidates: []`。提交后发 `self, overview, search`，普通修改带原系列 ID，「这次和以后」同时带截短的原系列和拆出的新系列 ID。 | `src/actions.ts:63`、`:150`、`:161` |
| `category.delete` | `invalidates: []`。只删空分类时发 `self`。确实有日程或系列被移到「未分类」时增加 `overview, search`，带实际受影响的分类及日程 ID。 | `src/actions.ts:72`、`:184`、`:199`，`src/refresh.ts:14` |
| `restore` | `invalidates: []`。按实际放回的行选择上面对应的面与对象。全部跳过时零通知。 | `src/actions.ts:80`、`:261`，`src/refresh.ts:14` |
| `content.receive` | `invalidates: []`。首次投递提交新笔记后发 `self, search` 并带笔记 ID。同一 `request_id` 重投返回原笔记。 | `src/content-actions.ts:12`、`:33`、`:45` |
| 滚动总览窗口 | 在同一事务中比较窗口推进前后的 `event` 行 ID，成员变化时提交后只发 `overview`。跨日所增减的是展开出的日程实例。 | `src/plugin.ts:24`、`:37`、`:67` |

前端的数据修改均经 Jelly 命令。跨页签投递交给宿主，页面没有需要另发 `host.invalidate` 的独立数据写入。

## 列表与游标

| 动作 | 行为和取舍 | 位置 |
| --- | --- | --- |
| `jelly.calendar.list` | 日期范围外加 `PageRequest`，返回 `Page<JellyOccurrence>`，第一页附完整分类。单次日程在 SQLite 按排序键取下一页，重复规则分批展开，再按同一键合并。游标含跨日与否、开始分钟、日期、创建时间和 ID。前几项相同时，ID 按 SQLite 的二进制顺序排序，确保重复日程与单次日程在页边界上的顺序一致。上一页末行已删除也能继续。日历读完当前范围。 | `src/actions.ts:37`、`:101`，`src/calendar.ts:76`，`src/store.ts:123`，`src/browser/client.ts:220` |
| `jelly.note.days` | 日期范围外加 `PageRequest`，返回 `Page<string>`。按日期去重、排序，从上一页末日继续。只有笔记读组能读，月视图读完当前范围。 | `src/actions.ts:43`、`:110`，`src/store.ts:160`，`src/browser/client.ts:357` |
| `jelly.note.list` | `day`、`query` 和 `PageRequest`，返回摘要 `items` 与 `next_cursor`。先筛选，再按 `updated_at DESC, id ASC` 翻页。列表按需续读，当天的速记栏只取最近一篇。 | `src/actions.ts:46`、`:114`，`src/store.ts:170`，`src/database.ts:20`，`src/browser/client.ts:243`、`:255` |
| `jelly.search.entries` | 沿用已公开的搜索分页合同 `{cursor, limit}` → `{entries, next_cursor, collection_revision}`。完整读三个表的轻量索引字段，按种类和 ID 定位本页，只取本页条目的正文或标题。不再按更新时间先截掉较旧记录。集合版本覆盖全部候选。 | `src/store.ts:185`，`src/search.ts:26`，`packages/contracts/src/platform/search-sources.ts:31`、`:47` |
| `jelly.content.list` | 库内用游标逐页取笔记，完整返回工作流可选项。对外仍为数组，受公共工作流合同与消费侧约束，见下节。 | `src/content-actions.ts:16` |

`src/action-schema.ts:4` 与 `src/pagination.ts:1` 共用 C1 的输入输出形状和类型。默认每页 100 条，多读一行判断有没有下一页，不是总条数上限。`src/database.ts:20`、`:21` 给按天和全库的笔记排序加索引。`item.get`、`note.get`、两项对象正文读取及 `content.read` 均按 ID 读一个对象。分类作为日历元数据在第一页完整给出。笔记摘要保留原有预览长度，全文可经 `note.get` 读取。日期区间、月格折叠与右栏最近一篇仍是原有产品语义，同日全部日程在右栏可见，同日多篇笔记在笔记列表可读。

## 清理

- 从 `src/browser/client.ts:729` 所在的刷新入口移除了 `molis:assistant-effect` 监听及 `jelly.` 前缀分派。Jelly 原先没有用于读数据的 `setInterval`、`whenVisible` 或 `watchRevision`。`src/browser/client.ts:311` 的延迟自动保存仍用于写草稿。按 ID 打开对象仍走 `molis-work:select-item`。
- 从 `src/actions.ts:46`、`src/store.ts:123`、`:170`、`:185` 对应路径移除了 `note.list.limit` 的 500 上限、笔记查询隐式 `LIMIT 500`、`everyEntry()` 中按最近更新时间取 2000 条单次和 500 条系列的查询，以及旧日历整表取系列的方法。旧列表字段 `notes`、`days` 已收敛到 `items`。
- `tests/jelly-client-bundle.test.ts:42` 移除了锁定旧助理事件字符串的断言。跨客户端变更的验证改为真实宿主命令。旧刷新机制没有独占的三语词条或轮询常量。

## 平台缺口与统筹接手项

1. **总览第 501 行。** 本工作树及 X1 的 `packages/contracts/src/platform/plugin-overview.ts:25` 都将每种总览行限制为 500，`packages/plugin-sdk/src/overview-rows.ts:42` 会在写第 501 行时抛错。Jelly 在 `src/overview.ts:37` 选择近期日程，在 `src/store.ts:74`、`:84` 回填空位。只删 Jelly 的选择逻辑会使真实日程写事务失败。总览仍受此限制，日历与搜索读业务表。平台撤限时应同批清掉 Jelly 的淘汰、回填及对应旧约束测试。90 天滚动窗口来自同一合同第 27 行，是重复日程的展开区间。
2. **工作流内容对外分页。** `packages/contracts/src/platform/workflow-content.ts:57`、`:65` 固定 `{}` → `WorkflowStartItem[]`。`plugins/native/workflows/src/content-client.ts:122` 和 `plugins/native/ppt/src/plugin.ts:45` 都按数组消费。大库不再漏选项，但仍须一次把所有选项交给调用方。要按页传输需由公共合同和调用方一起改。
3. **同步接收后的实时推送。** `src/sync-binding.ts:6`、`:20`、`:24` 共用冷启动同步合同。`packages/contracts/src/platform/plugin.ts:189` 的 `PartitionSyncContext` 没有 UI 端口，`packages/contracts/src/platform/sync-transport.ts:54`、`:68` 的接收与冲突处理返回 `void`，owner 的 `apply` 也在同步事务内（`packages/contracts/src/platform/plugin-sync.ts:155`，`src/replication.ts:38`）。目前从手动或重新可见的读取能看到已提交数据；已打开页面能否因这种同步写入立即收到精准失效，仍需统筹核验宿主提交出口。
4. **库规模与用时。** 搜索每页仍计算全库轻量索引的集合版本，日历每页会重新检查命中该范围或带移动例外的系列。两者都保证旧记录有读取路径。大库端到端用时本线未实测。工作流接收仍沿用 Jelly 原有的单笔标题 500、正文 200000 的写入规则（`src/content-actions.ts:41`），这属于单笔交接规则，本次列表改造没有更改。
5. **共享测试有三处旧假设，均未动。** `tests/security-invariants-task-grants.test.ts:263` 和 `:269` 的 B112-13 需改为断言日历只返回 `categories/items/next_cursor`，笔记日期返回 `{items:[date], next_cursor:null}`，两条跨读组拒绝断言继续验证。`tests/owner-unavailable.e2e.test.ts:89` 的恢复场景需从 `result.items` 核对空库，继续核对原文件字节。`tests/late-list-responses.e2e.test.ts:416` 的 VUX-31 仍用旧助理事件触发，需换成真实外部日程命令或统一的视图刷新事件，保留旧响应晚到也不能覆盖新结果的断言。
6. **手册与快照。** `skills/molis-plugin-dev/ui.md:197` 仍介绍过渡期 `watchRevision`。统筹收口手册时可改为终态接口及省略声明默认 `self` 的语义。Jelly 的 API 快照 `tooling/gates/api/plugins/native/jelly/contract.txt:1` 只覆盖 `src/contract.ts`，本次没有改到其中的数据类型。

## 验证与待运行文件

已做静态自查。`git diff --check` 通过，三语 JSON 均可解析，翻页按钮和三项动作说明的键都有值。已核对 `packages/contracts/package.json:97` 的导出、`packages/contracts/src/platform/refresh.ts:41`、`:51`、`:60`、`:65` 的类型、`ui.ts:596` 的注册签名，以及 X1 的 `packages/plugin-sdk/src/ui/refresh.ts:36`、`apps/workbench/src/browser/plugin-frame/child.ts:121` 和 `apps/local-host/src/plugin-refresh.ts:28` 的实际接线。这里没有运行类型检查、构建、测试、API 生成或 `boundary:check`，也没有占用本机槽。运行结果及 S 编号用例状态均待统筹验证。

| 统筹合入 X1 后运行 | 重点 |
| --- | --- |
| `tests/jelly-actions.test.ts` | 第 135、150、176、206 行分别覆盖跨日与重复日程混排、游标行删除且筛选保留、大库旧条目可达、重投与撤销幂等及拆分双 ID 通知。第 319 行保留日历读组与笔记日期隔离。 |
| `tests/jelly-outside-changes.e2e.test.ts` | 第 17 行用实际宿主命令验证另一个插件和 Jelly 笔记均不会刷新日程列表，修改日程才重新读取。第 74 行覆盖第 101 篇笔记、已经展开的列表深度，以及动作返回后中止刷新仍保留原画面。 |
| `tests/jelly-calendar.test.ts`、`tests/jelly-mcp.test.ts`、`tests/jelly-replication.test.ts`、`tests/jelly-client-bundle.test.ts` | 排序与例外、MCP 分区权限及分页返回值（MCP 第 43 行）、同步投影和浏览器产物。 |
| `tests/jelly-actions.e2e.test.ts`、`tests/jelly-whole-character.e2e.test.ts` | 日历及笔记的实际编辑，以及保存后和重新打开后，200 字预览的末尾仍保留完整 emoji。 |
| `tests/lingguang-material.test.ts`、`tests/content-station-request-id.test.ts`、`tests/shelf-jelly-cognia-images-error-model.test.ts`、`tests/shipped-plugin-lifecycle.test.ts`、`tests/schedule-task-grants.test.ts`、`tests/plugin-refresh-contract.test.ts` | 工作流交接、收件幂等、错误模型、动作装配、读组及 C1 Manifest 合同。 |
| `tests/security-invariants-task-grants.test.ts`、`tests/owner-unavailable.e2e.test.ts`、`tests/late-list-responses.e2e.test.ts` | 统筹同步上述三处共享用例后验证权限、恢复和乱序响应。 |

