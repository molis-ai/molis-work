# Jelly

发布随手记、单次或重复日程。另存保留重复规则与例外日期，归入未分类，不启用个人提醒。

Jelly 是日历和随手记，在个人空间或哪个项目里启用，就在那里有自己的一份（第 108 批起按分区）。只做两件事：

- **日历**：按月、周或清单看。日程分单次和每周重复两种，可以归到分类里。
- **随手记**：纯文本或 Markdown，可以挂在某一天，也可以不挂。

第 112 批（2026-11-25 拍板）把 Jelly 缩成这两件事，下面这些都删掉了，不再回来：

- 私有 AI 拆解：要让 AI 排日程，由个人助理调用下面的公开动作来做。
- Jelly 自己的模型选择台和偏好文件。
- 进展页。
- 块级富文本、关联。
- 整库 JSON 导入导出、预览令牌和全库历史快照。

收想法、读文件与网页都在灵光（`specs/archive/post-merge-review/spec.md` PMR-22）。每个分区的数据存在 `<分区根>/libraries/<plugin_uuid>.db`（`databases.partition` 是 `JELLY_DATABASE`），不访问也不覆盖原 Jelly App 的数据。

数据合同：`@molis-ai/molis-work-plugin-jelly/contract`（`src/contract.ts`）。插件协议：`@molis-ai/molis-work-contracts/platform/plugin`。

## 存储

每个分区一个库（`database.jelly_database` 版本 1，Clean v1，没有旧结构的兼容分支），里面有四张业务表和平台的总览表。每一行都带自己的 `revision`：

| 表 | 内容 |
| --- | --- |
| `jelly_categories` | 分类：名字、颜色、排序。「未分类」只能改颜色。 |
| `jelly_items` | 单次日程或事项：起止日期、可选的起止分钟数、时区、备注、完成时间。 |
| `jelly_series` | 每周重复的系列：星期几、截止日，以及每一天的例外（改过或删掉）和完成记录。 |
| `jelly_notes` | 随手记：标题、正文（纯文本或 Markdown）、可选的日期。 |

- 每次写入只在一个事务里改它要改的那几行，落在它们此刻的内容上；同一条语句仍按刚读到的 `revision` 条件写，防止同一时刻的两次写互相覆盖。
- 改日程和写随手记互不锁表。
- 同步按行进行（`src/replication.ts`），键是 `["jelly", 种类, id]`。
- 总览（`src/overview.ts`）从未完成的单次日程和滚动窗口内的重复日程生成 `event` 行，带上已设置的提醒。日程写入及同步接收都在同一事务内更新这些行。Jelly 在 Manifest 声明向前展开 90 天的重复日程，按系列所在时区续展；单次日程不设条数上限。日历页从日程原表读取，可以翻到总览窗口以外。

## 动作

核心和搜索共 20 项动作，输入类型都由 schema 推导（`InferActionInput`），处理器不写 `input as`：

- **核心 17 项**（`src/actions.ts`），名字都以 `jelly.` 开头：
  - `calendar.list` 分页读区间内的日程，第一页附上分类。`item.get` 读一条日程。随手记读组的 `note.days` 分页列出有笔记的日期，`note.list` 分页列出笔记摘要，可按日期和文字筛选，`note.get` 读正文。
  - 日程：`item.create`、`item.update`、`item.delete`、`series.create`、`series.update`、`series.delete`
  - 分类：`category.save`、`category.delete`
  - 随手记：`note.save`、`note.delete`
  - 撤销：`restore`、`item.discard`（撤销新建）
- **其余 3 项**：搜索提供的 `jelly.search.entries`，以及两项对象读取 `jelly.item.subject.read`、`jelly.note.subject.read`。
- **内容站点**：`jelly.content.*`（`src/content-actions.ts`）接收别处交来的纯文本或 Markdown 笔记，例如灵光的「转成 Jelly 笔记」。

`calendar.list`、`note.days` 和 `note.list` 接受 `cursor` 和 `page_size`。首请求可省略两者，每页默认 100 条。调用方保留原筛选条件，把返回的 `next_cursor` 传给下一次请求，从 `items` 取本页内容，直到 `next_cursor` 为 `null`。日历和月历圆点会读完当前日期范围；随手记列表可点「显示更多随手记」，日历右栏只取所选日期最近编辑的一篇。搜索索引沿用公共搜索合同的 `limit`、`entries` 和 `collection_revision`，工作流内容站点按公共合同分页返回可选笔记。

## 刷新

Jelly 的日历、随手记和编辑面板由隔离框按需加载的 `client.mjs` 绘制。页面、搜索来源和日程总览在切回可见时重读本地数据。页面通过 `host.onRefresh` 接收通知。日程变化更新当前日历以及 Jelly 的搜索和总览；笔记变化更新当前可见的笔记列表、阅读中的正文或日历上的笔记，并通知搜索。编辑中的正文继续使用打开时读到的版本合并保存。

删除分类、拆分系列和撤销会按本次实际改到的对象发通知。工作流重试交接同一篇笔记、撤销时所有行都被跳过时，页面保持原状。午夜推进重复日程窗口后，只在总览条目发生变化时通知总览。

写入规则：

- 删除类动作返回删掉的行，撤销用 `jelly.restore` 把它们放回；分类删除会将日程移到「未分类」。这些日程与只删除部分日期的系列，撤销时须与删除操作留下的行逐项相符；之后另改或另删的行列在 `skipped` 里，其余照样放回。页面的撤销按钮在宿主的 `host.showToast` 里（页面在框里时，框替它把按下传回来）。
- 重复系列的改动按范围分三种：只改这一次（`onlyThis`）、改这次和以后（`thisAndFuture`，旧系列在前一天截止，另起一个新系列）、改全部（`all`）。
  - 挪日期按这一次现在的位置量（单独挪过的也算），整个系列挪同样的天数，星期跟着转；`weekdays` 只有和原来不同才算改了规则。
  - 单独改过的日子和完成记录跟着挪，只去掉不再落在系列上的。
- 随手记 `note.save` 与分类 `category.save` 保存时合并（路线书第 75 项）：改已有的带上读到的 `read_revision` 与当时的文字（`read_title`、`read_body`、`read_name`）。读过之后别处也改了，正文按行合并（SDK `mergeLines`）：只一边改的段落取那一边，两边都改的同一段留本人的、紧跟着放另一处的那几行并记在 `body_marks`（每次写只留仍在正文里的，`liveMarks`）；标题或分类名两边改得不同时留本人的，另一处的放在 `other_title` / `other_name`，本人下次改时清掉。不带 `read_body` 以两边共有的行为准，别处删掉的行可能回来。不带 `read_revision` 是有意整段替换，照写不合并；页面的保存总带 `read_revision`。带了 `read_revision` 而这一条已删掉报 `jelly.not_found`（不会把别处删掉的重新建出来），页面保留草稿并请人载入最新的。
- 日程与重复日程的修改只写改到的字段（页面只发这次改过的），删除也不带版本，落在这一行此刻的内容上（多端同时改由同步冲突出口 C-12 处理）；删除与分类搬动可用 `jelly.restore` 撤销。
- 新建日程的撤销是 `jelly.item.discard`（决定 88 / 口径二十八 D1，C-08）：`jelly.item.create` 在 `jelly_item_creations` 账本写入并返回一次性 `creation_token`，撤销必须携带该凭据且只在新建后没改过时一步删除并销毁凭据；改过、凭据无效或已使用就不删并说明。

## 开发要求

重复日程的 `event_window_days` 和发生项展开共用本插件的一份声明。未完成的单次日程在业务事务里独立写入总览。

- 负责：每个分区的日历和随手记，以及它们在总览表里的摘要行；作为内容站点接收交来的笔记。
- 不负责：原 Jelly App 的数据、项目 Goal 事实、模型调用、第二个运行时。
- 公开入口：`@molis-ai/molis-work-plugin-jelly`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）。
- 依赖：只依赖 `@molis-ai/molis-work-contracts` 和 `@molis-ai/molis-work-plugin-sdk`，不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 启动不需要 `context.services.model`。Manifest 不申请 `model:*` 权限，也没有 HTTP 路由和设置入口。
  - 随手记与分类的保存不按读到的版本拒绝，按上一条合并；日程的按字段修改与各类删除也不按读到的版本拒绝；只有条件写在同一事务里失手（另一进程刚写过，C-12）时报 `jelly.conflict`。撤销 `jelly.restore` 只动未被另改的行，`jelly.item.discard` 还必须携带当次新建的一次性 `creation_token`（`jelly_item_creations`）。
  - 失败统一用 `jellyErrors` 的 `jelly.<原因>`，只有 `invalid`、`conflict`、`not_found`、`corrupt` 四种。
  - 按分区运行（`src/registration.ts` 的 `registration` 工厂（`create`、`package_name`、`factory_export`），页面入口是同文件的 `workbench` 导出）：每个启用 Jelly 的分区一个实例、一个库，彼此不读；动作都是项目范围，分区由调用上下文给。
  - 写入口是上面那 12 个命令动作，加上内容站点的 `jelly.content.receive` 和同步的按行写入，每一次都在一个事务里完成，日程的总览行随同一个事务。
- 页面（`src/browser/`）分两个页签：
  - 「日历」：月、周、清单三种看法；右侧是选中那天的日程、一行快速添加和当天的随手记。
  - 「随手记」：列表加编辑器，有字的笔记打开时先显示阅读模式。
  - 页面只经 `host.invokeAction` 调用上面的动作，不直接请求。
  - 按 id 打开（`molis-work:select-item`）时：对象已经不在，就在页面上说出来（`[data-jelly-notice]`），并发 `molis-work:item-unreadable`；没有权限读的，用平台的话说，不说成「不在了」；`quiet` 的重开不出声。
- 界面文字用 `jelly.*` 键，`locales/{zh,en,ja}.json` 三种语言齐全，并在 Manifest 的 `ui.locales` 声明。
- 运行前构建：`pnpm --filter @molis-ai/molis-work-plugin-jelly run build`。改过共享依赖的，先在仓库根目录运行 `pnpm build`。
- 改动后必跑：`node scripts/run-tests.mjs tests/jelly-calendar.test.ts tests/jelly-actions.test.ts tests/jelly-mcp.test.ts tests/jelly-replication.test.ts tests/plugin-client-bundles.test.ts tests/lingguang-material.test.ts tests/shelf-jelly-cognia-images-error-model.test.ts tests/security-invariants-plugin-installations.test.ts`
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

项目回收检查：项目里的日程和随手记在该项目的分区库里，随项目删除；个人空间里的不受影响。同步适配器对任何项目都回答「没有未结算的内容」。

The workflow station reads notes in update order with the note ID as tie breaker. Its cursor remains usable after the previous page’s last note is deleted.
