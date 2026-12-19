# Inbox 注意力入口

把需要介入的 Attention 引用展示为 Inbox 列表与详情，并提供标记已处理 / 忽略。

包名：`@molis-ai/molis-work-plugin-inbox`。工作区内部包，是每个项目 Plugin Runtime 的一个插件（`createInboxPlugin()`，`src/registration.ts` 里 `registration` 声明的工厂；页面入口是同文件的 `workbench` 导出），不在宿主里手写装配。

## 一次典型调用

项目的 Plugin Runtime 注册本插件声明的动作和 `inbox.next` 消费场景。条目经 `services.attention` 读写，Feed 的事实（正文、能否重开、名字、加入 Inbox）与 Pages 的文稿经动作目录以调用者的身份取得。HTTP 路由将已认证调用转给同一动作客户端，列表、状态修改、文稿生成和显式判断共用注册处理器。`inbox.next` 场景的绑定存在 Inbox 自己声明的项目库表 `inbox_scene_bindings`（带修订号，冲突是 `inbox.revision_conflict`），不在 Functions 的库里；对象上下文和首页可用动作也由插件查询提供；首页的标记已处理/忽略调用原状态动作，不带修订号（本机以最后一次操作为准），不单独写 Attention。UI 继续接收 Attention 条目与关联对象的展示投影；插件不直接读取 Feed 或 Goals 表，也不依赖 Functions 插件实现。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/plugin.ts](src/plugin.ts) | `createInboxPlugin()`：把平台服务（Attention、项目库、场景、判断账、动作目录）接到动作与场景处理器上 |
| [src/ui.ts](src/ui.ts) | 页面与原文插槽声明 |
| [src/browser/workbench.ts](src/browser/workbench.ts) | 隔离框里的列表与详情（页面打开时的样子） |
| [src/browser/views.ts](src/browser/views.ts)、[select.ts](src/browser/select.ts)、[handle.ts](src/browser/handle.ts) | 视图与搜索、列表框的键盘与多选、处理与撤销 |
| [src/projection.ts](src/projection.ts) | Attention 记录到展示模型 |
| [src/routes.ts](src/routes.ts) | HTTP 处理器与请求、响应的类型（路由本身在 Manifest 的 `routes` 里声明） |
| [src/route-handlers.ts](src/route-handlers.ts) | HTTP 参数与动作客户端的薄适配 |
| [src/actions.ts](src/actions.ts) | 能力合同、对象上下文、具体动作准备及业务端口 |
| [src/scenes.ts](src/scenes.ts) | 判断场景、事件上下文准备和结果消费校验 |
| [src/scene-runtime.ts](src/scene-runtime.ts) | 下一步场景的判断：哪些判断规则可绑定、哪些建议仍成立、怎样记录；跑在 `services.scenes` 与 `services.judgments` 上，Feed 条目的正文由 `inbox.judgment.evaluate` 先读到、暂存给这一次运行的回调（PG-034） |

浏览器从 `host.view.initial` 取得 `inbox.stage.read` 的结果，在隔离框里绘制列表和详情。工作台目录由只读动作提供标题和 `entry_key`，与列表共用标题规则。点目录条目时页面按同一个键打开详情。完整刷新走 `host.view.readData()`，定向刷新只查询有变化的条目。[route-handlers.ts](src/route-handlers.ts) 把页面的 HTTP 请求转成本插件自己的动作，路由在 Manifest 的 `routes` 里声明，挂在 `/api/plugins/<plugin_uuid>/` 下。

### 分页与刷新

`inbox.list`、`inbox.pages.results` 和 `inbox.judgment.recommendations` 接收 `{ cursor?, page_size? }`，每页默认 50 条。取返回的 `items`，将 `next_cursor` 原样带入下一次请求，直到它为 `null`。事项按 Attention 主人 UUID、事项 ID 升序排列。文稿和建议分别按更新时间、判断时间倒序排列，同一时刻按请求 ID、判断 ID 升序续读。文稿支持 `entry_keys` 筛选，HTTP 的 `GET /pages` 支持重复的 `entry_key` 查询参数。

舞台按处理优先级显示全部事项，文稿历史自动读完各页。页面在浏览器里按状态（待处理、已处理、已忽略、全部）和搜索词显示或隐藏这些行，各状态按钮上的数和显示的行同一个范围（`views.ts`）。列表是一个可多选的列表框，键盘与 Todo 相同（`select.ts`）。行首的圆圈、详情页脚的「标记已处理」「忽略」立即写入，宿主提示里可以撤销；行离开不再属于的视图、邻行补位，详情换到同一视图里下一条待处理（`handle.ts`）。工作流选择器和主线分别使用平台的完整候选数组与事件窗口合同。目录、首页、搜索和主线在重新可见时读取本地内容。Inbox 收到带事项的刷新通知时只重读对应行、详情与文稿结果，整面刷新保留当前视图、搜索、阅读位置和文稿草稿。

## 接入与边界

不依赖 Feed / Goals 插件实现。关联对象的名字与正文经 Feed 的公开动作取得（`feed.briefs.read`、`feed.items.content`、`feed.items.admission`、`feed.items.admit`）；Feed 没装时条目照常列出（名字缺），重开被拒并说明。详情里的 Inbox 事项由自身数据绘制，`inbox.origin` 挂载位只交出实际关联的原件引用。工作台用原主人的取值与动作绘制并处理该位置，插件不接收其值和结果。标记已处理 / 忽略只改 Attention 状态，不删除原 Feed Item、Goal 或来源。

详情里的“转为待办”只是带数据的按钮（`data-context-intake="todo"`，带事项的 id 与标题）：工作台按页面声明的对象种类，把这件事项交给 Todo 声明的「记成待办」创作入口（`todo.items.create` 的 intake），由 Todo 自己起草、新建并记下来源；Inbox 不认识 Todo 的输入。Todo 不可用时点击会得到拒绝提示。转为待办不改事项状态，处理事项也不会完成那件待办。

“判断下一步”依赖当前项目的真实场景绑定。`prepare` 从事项引用读取内容，`consume` 保存建议：判断期间事项或内容变了也照存（按模型读到的内容记依据），撤权或取消则不写；建议不会自动完成或忽略事项。兼容性来自注册能力的输入输出合同，其他插件的判断也可以绑定。关闭判断保留引用。`inbox.judgment.read` 返回共同目录中的判断与实际绑定摘要，网页不再根据静态系统函数列表猜测名称或可运行状态。`inbox.judgment.recommendations` 校验当前绑定、提供方、版本和权限，返回待处理事项的建议；停用或撤权会撤回当前建议，原历史保留；事项只换了修订号或状态不影响建议，原文变了的建议照常返回并带 `based_on_earlier_version`，页面注明「依据的是较早的内容」。新增记录在原历史的 `scene_provenance` 保存这些依据，旧记录缺少依据时仅用于历史查阅。

已认证舞台读取沿同一次 `inbox.stage.read` 取得 owner 自己保存绑定的元数据，摘要使用该 usage 的 `function_title`；普通配置候选仍来自原动作目录。读取不执行目标判断，也不让舞台执行未声明 query、command 或付费能力。快照在读取返回前核对当前授权与绑定，之后的变化由下次读取和实际判断重新校验。验证见 `tests/plugin-query-consumers.test.ts` 的 FULL17 与 `tests/inbox-automatic-scenes.test.ts`。

Feed 创建 Attention 时，通过注入的 `createInboxJudgmentTrigger`（宿主侧是 `plugins/native/inbox/src/judgment-trigger.ts`，它调 Inbox 自己的动作 `inbox.judgment.evaluate`）使用同一份绑定；调用者与触发上下文要有 `judgments:write`、`feed:read`。正式 Web 组合根已向 Feed HTTP、来源和连接器同步、定时调度、工作流交接传入该端口。未绑定、停用或失效时不启动自动判断；供应商失败与上下文超限保存为 needs_review，已入箱材料不因此被删除或误报入箱失败。

工作流交接透传原调用者，后续判断不会切换成后台身份。没有模型权限时仍可完成授权的入箱，但不启动判断。每次交接只排出自己创建的 Inbox 事件，不处理其他来源的待判断队列。显式判断及嵌套交接保留发起动作的精确授权，等待期间撤权后不保存结果；已经保存的材料/事项不伪装成回滚。

批量更新在逐条正文读取和场景判断之间让出事件循环；固定本地规则也不会将整批挤在微任务队列中，其他请求与取消得以执行。所有所选事项仍先校验再判断，每条写入仍核对当前权限、绑定和事项版本。中途取消保留此前已成功的记录，后续条目不写入，不另建后台任务或复制批次状态。

当前仍有迁移边界：旧 Functions 编辑器的场景选择、完整系统能力页面、其他直接创建 Attention 的业务方，以及中断后尚未执行的自动事件恢复待迁移。不能把本路径通过视为插件全量完成。

工作区依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。

文稿生成通过插件的 `pages.ts` 解析 Inbox 材料，再调用 Pages 注册动作；Host 只注入同作用域动作客户端与材料读取端口。`required_actions` 固定所需 Pages 能力的版本和提供方，目录自动反映下游权限、模型配置及文档存储状态。移除 Inbox 自己重复判断模型配置的逻辑。原请求、材料快照与文稿结果仍由 Pages 保存，失败可恢复，成功重试保留后续手工修改；生成不会自动完成 Inbox 事项。生成在调用模型前和保存前只核对调用授权与材料来源仍可用；材料期间被改照常保存，快照记着读到的版本。

### 首页整理与文稿恢复

首页整理、Inbox「整理成文稿」「先核查」共用生成角色。本人没有改动处理要求时，只在原草稿和生成记录里保存 `mode`，`instructions` 为空。预填按当前界面语言显示。编辑后立即去掉 `mode`，即使写回与预填一样的文字也以本人原文为准。

「稍后继续」沿用同一会话的草稿。生成失败后点「恢复处理」取回原请求标识、材料选择和处理要求。直接重试使用原材料快照，换语言不重建请求。改要求、标题或材料另起请求。提供方维护固定写作规则，收件箱不把按钮译文当成指令。原事项不会因生成而自动完成。

## 本地开发

个人同步的 `attention` 集合由 Attention owner 的公开声明实现，保留事项引用、处置与固定历史，不复制 Feed/Goal 内容或调用判断；新集合需用户明确勾选。关联对象暂不可读时保留原记录和已有不可用提示，不自动获取或执行。

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-plugin-inbox typecheck
pnpm --filter @molis-ai/molis-work-plugin-inbox build
```

已有行为示例与回归：[inbox-native-plugin.test.ts](../../../tests/inbox-native-plugin.test.ts)、[inbox-plugin.test.ts](../../../tests/inbox-plugin.test.ts)；页面的视图、搜索、键盘与处理见 [inbox.e2e.test.ts](../../../tests/inbox.e2e.test.ts)（`node scripts/run-tests.mjs tests/inbox.e2e.test.ts`）。完成上述构建后运行：

```bash
node --import tsx --test tests/inbox-native-plugin.test.ts tests/inbox-plugin.test.ts tests/inbox-action-scenes.test.ts tests/inbox-automatic-scenes.test.ts
```

## 开发要求

- 负责：需要介入的事项列表、详情与处置（标记已处理、忽略）。
- 不负责：Feed 与 Goal 的事实和 Store、其他插件的实现。
- 公开入口：`@molis-ai/molis-work-plugin-inbox`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。同步内容经 Runtime 的公共分区服务处理。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 不直接读 Feed 或 Goals 表，不依赖 Feed、Goals、Functions 插件的实现。
  - 失败都是 `ActionError`：码是 `inbox.<原因>`（`inboxErrors`，声明在本插件 `src/errors.ts`）；状态只由 kind 推出，本插件没有错误类和状态表。
  - 建议不会自动完成或忽略事项；停用、撤权或原文变化撤回当前建议，历史保留。
  - 场景判断（哪些建议仍成立、绑定哪条规则）在本包的 `createInboxSceneRuntime`；宿主没有 Inbox 的场景文件（`tests/feed-inbox-scene-runtime.test.ts` 钉住）。没有 `inbox.judgment.evaluate` 启动的场景回调，对指向 Feed 条目的事项不判断（`actions.subject_unavailable`）。
  - 工作流交接透传原调用者；等待期间撤权后不保存结果。
  - 文稿由 Pages 保存，生成不自动完成 Inbox 事项；相关对象不可读时保留记录与提示，不伪造正文。
- 改动后必跑：`node scripts/run-tests.mjs tests/inbox-plugin.test.ts tests/inbox-action-scenes.test.ts tests/inbox-automatic-scenes.test.ts tests/inbox-prepared-pages.test.ts tests/inbox-native-plugin.test.ts tests/feed-inbox-scene-runtime.test.ts tests/feed-inbox-schedule-error-model.test.ts tests/security-invariants-plugin-installations.test.ts`
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)、[specs/archive/feed-inbox-pages-loop/spec.md](../../../specs/archive/feed-inbox-pages-loop/spec.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [架构与当前实现索引](../../../docs/SSOT-MATRIX.md)
- [Inbox / Feed 拆插件需求](../../../specs/archive/inbox-feed-plugin-split/spec.md)


项目首页按本项目 Inbox 的原记录挑选五条可读待处理事项。只借 Feed 和 Goals 的公开读取权限显示原件标题及来源，等待后核对事项的 revision、状态和关联原件；有原判断记录时才显示建议。打开回到 Inbox 的实际条目，处理仍走原 contextual 准备、确认及状态动作。

`inbox.events` 保留给仍消费事项窗口的调用方，继续从原注意力记录提供事项。完成或忽略后撤回，正文和目标关联仍走共同对象查询。
