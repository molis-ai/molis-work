# 现有插件怎么对照

挑最近的同类抄结构，不要混抄。

三件都叫「事件」，对照前先认路：判断场景（`action_scenes`）是首页/Inbox/Feed 的判断去向；插件 `events` 是 Plugin Runtime 启动的插件之间的总线（登记上有 `project_runtime` 或 `runtime` 的内置插件与已安装插件）；Integration 进来的是 Signal。

## Feed：外来消息的去向

人盯着一条 `feed_item`。详情上四条竞争处置：加入 Inbox、保存、升格 Goal、忽略。

Feed、Inbox 已由 Plugin Runtime 装配：页面请求写在各自 Manifest `routes`，页面 HTML 是外壳的舞台（`/api/stage/feed`、`/api/stage/inbox`）；宿主里给它们写过的旧代码不要抄。对照产品行为（动作、场景、不进池的规则、搜索）；新插件按 [host.md](host.md) 必改第 6、8 步。

- UI：plugin-stage 外壳里的文章列 + 阅读页：来源收在列顶的来源菜单，时间线 + 全部 / 未读 / 已保存，点卡片在右侧读。
- HTTP：Manifest `routes`，`/api/plugins/<plugin_uuid>/items/:item_id/:action`（`inbox|save|promote|archive|…`）；阅读页是外壳的舞台 `/api/stage/feed/items/<item_id>`。
- 动作：`feed.*` 与内容协议 `feed.content.*`；处置按钮由事项动作查询准备，旧 HTTP 只转发。
- 场景：`feed.capture`。`feed.open` 只映射「留在 Feed」，不是 footer 按钮。打开原文常驻。
- 不进池：标已读、恢复、来源设置、token、计划。
- MCP：动作经统一目录对外，不另包一层 MCP。
- Integration 是别的插件；Feed 只消费 Signal/Item。
- 搜索：`feed.search.entries` 只给摘要（`content: "summary"`）：标题、摘要、来源、标签；保留正文加密存放，不进索引。来源也是一种条目，打开到 Feed。

## Inbox：注意力引用

人盯着一条 `inbox_entry`。处置只有做完了 / 忽略。查看原消息是导航。

- 不读 Feed / Goals 表，标题由 Host 注入。
- 场景：`action_scenes` 中的 `inbox.next`，兑现 prepare/bind/consume/failed。显式调用和 Feed 自动事件共用绑定及执行，不再依赖旧的判断能力。
- 完成/忽略只改 Attention 状态，不删原对象。
- 搜索：`inbox.search.entries` 只列未处理的事项（仅摘要）；做完或忽略后不在列表里，就从索引里删掉。

## Pages / Forms / Dataset / PPT：本机创作

人盯着一份正在编的文档/表/问卷。工作台是编辑器，不是「新消息该去哪」。

- 分区独立库 `databases.partition`，按分区启用。plugin-stage 列表 + 编辑面 + `CLIENT_FACTORY_SCRIPT`。
- MCP：`list/get/create/update/…`，默认项目 scope，Host 注入 `project_id`。新工具默认关。
- `pages.promote` 走 MCP 和工作台按钮，进 Agent，不进 Feed/Inbox 事件池。
- 判断场景用 `action_scenes`（`inbox.next`），不再有 `function_scenes`。私人库用 `storage:private`。
- 搜索：每种对象一个读取器（`<plugin>.subject.read`）加一个 `<plugin>.search.entries`（`content: "context"`），正文从读取器来。照抄 `plugins/native/form/src/search.ts`；Dataset、PPT 同形，Pages 的读取器在 `pages` 自己的动作里。问卷的填写结果不进索引。见 [search.md](search.md)。

## 判断规则（系统能力，不是插件）

判断规则由 `modules/judgment-rules` 拥有，编辑器在「能力」（`apps/workbench/src/judgment-rules`）：写好保存即生效，试跑可选；TypeSafe 连接在「能力 → 服务连接」。不要把它当插件模板抄。

别的插件消费判断，走 [host.md](host.md#接到统一判断场景)，不要复制旧编辑器或添加新的 Host 去向白名单。

## 灵光：岛

人盯着一条还没想清楚的想法。`slot: "island"`，不是插件切换列表里的一级入口。丢掉 / 复制内容是对象上的处置；今天没有判断场景，不要为它新开 `action_scenes`。按分区启用，和其他插件一样（第 107 批起没有「个人插件」标签）。搜索来源只列未丢弃的灵光。

## Schedule：到点叫醒

人盯着定时任务。`kind: "native"` 但有 `agent`。HTTP 是 Manifest `routes`，经 `/api/plugins/<plugin_uuid>/`。不要把 Coding 的 workspace-write 角色抄过来。

## Sessions / Shelf / Artifacts / Goals

- 旧 Sessions 插件已退役。当前外部 AI 会话接入由平台的 `horizontal/sessions` 服务负责，终端传输归宿主。第三方插件可参照本页的插件样例。
- Shelf：平台模块 `modules/shelf`，管理置物架文件与摘录。
- Artifacts：打开已保存成果和版本。
- Goals：树、画布、提案、决定。采用/退回是对象处置，同样先不要塞进 Feed/Inbox 池。
- 搜索：Artifacts 列每个成果的最新版本；Goals 的条目版本与读取器版本一致。Shelf 的材料照常对外；剪贴板历史原本只给本机的人，所以单独一个受众为 `["user"]` 的来源（`shelf.clipboard.search.entries`）——来源的受众不能比你原有的读取更宽。

要做就单独立场景、判断时机、已接线按钮。

## 最小端口消费者（测试夹具）

`tests/fixtures/snapshot-reader-plugin.ts`：`kind: "app"`，一个必选输入口、一个读取状态的动作，无界面、无存储、无事件、无输出口，也不声明搜索来源。它只给测试用（启动兑现、必选输入、默认连线、伴随插件推导），不进内置目录。消费绑定 Artifact 若比这还重，平台就过重了。新端口消费者从这里抄声明形状，完整插件看 `examples/plugin-sample`。输入口声明 `default_source` 时默认连线把它接到那个来源（夹具接平台资料服务 `system.materials` 的 `before` 快照）；新插件照抄时把 `default_source` 改成自己要读的来源，不写就不会自动接上。

## Diff / Git

- Diff：三组可选输入（两份快照 / Run 变更 / Git 变更），`input_groups`，没绑也能激活并说明自己。
- Git: working-tree changes. It reads the project's folders with `projects.directories.get` (when none is named, the default working directory) and writes only in read-write folders: a read-only one refuses with `projects.directory_read_only`, and the page offers 「改成可读写」 through `host.workspaces.setReadWrite`. `onEvent` reads again after Coding sends file-changed; the event id comes from the contract, never by importing the Coding package. Name `from_plugin_ids` when you copy an event subscription, no wildcards. Browsing, reading and pinning project files is not a plugin but the platform material service (`materials.*` actions).
- 两者都不声明搜索来源：文件与改动归工作区和 Git，快照已经是 Artifact，经 Artifacts 可搜。

## Coding：Runtime 托管的 app

`kind: "app"`。3 个 Artifact 输出口（changeset、report、diagram；`113-4` 起成果与过程项统一合表加 `visibility`），没有输入口（`ports.inputs` 为空；一轮要的材料来自项目资料，不靠口接线）；还有事件、`agent` 角色。`start()` 必须兑现 views。Goal 目录、约定、状态、进展与回执经统一动作目录调用（不 import Goals 的合同，实际提供方由动作目录按 `plugin_uuid` 解析）；**按决定 70（`113-3`/`113-5`）**：同分区已启用插件互调默认放行（`via: "scope_default"`），全面取消 `consumes` 二次白名单、取消基于内置身份的特权拒绝，也取消插件 `version` 与 `upgrade_compatibility`（所有插件走完全一致的唯一 `plugin_uuid`、单 `ExtensionHost` 与懒加载 `srcdoc` 渲染）。对外调用只走动作的 `audiences` 与统一权限层，不另声明。搜索来源 `coding.search.entries` 经 Opt-In Manifest 与游标分页兑现。

## GitHub / Gmail 等接入

Connector + Signal + 设置页。`whoami`、连接、断开不进 `feed.capture`。有 OAuth 的抄 Gmail/GitHub 的 secret 引用，不要把 token 写入私人存储。目录类连接器抄 catalog，不要新复制一份 GitHub。

## 新开去向的反例

Goals「采用 / 退回」、灵光「丢掉 / 复制内容」是对象上的处置，今天没有「到来时判断亮按钮」的场景和接线。先不要新开 `action_scenes`。

状态机入门可读仓库的[本地样例](../../examples/plugin-sample/README.md)。清单列出状态与家族，SDK 在发布动作内核对转换，状态来自主人保存的计数。命令创建的同款样例也由 `molis-work plugin validate` 检查。需要按旧状态提交的例子见[状态与转换](state-machine.md)。
