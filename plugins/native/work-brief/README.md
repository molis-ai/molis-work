# Work Brief

首页简报和主题简报均可发布。项目另存为新的主题，不覆盖首页，也不复制原来的动作、对象编号或授权。首页用统一的同步键处理多设备冲突。每份简报和每版正文各有独立的随机编号。固定标记按随正文同步的 `edition_id` 匹配版本服务里的 `source_revision`，两台设备写出的同号版本不会共用标记。

固定、发布和比较都按读取简报时的权限核对依据和待处理事项。平台只在可见内容与最新未撤回的固定版相同时复用它。权限收窄后再发布，读不到的依据只留缺口，相关待处理事项不再带出。旧版正文不变。

项目的简报：各来源此刻怎么样、几句话的现状（每句后面是它的依据）、要你处理什么、和上次比变了什么、下一步。装了 Work Brief 的项目，简报开头的几句话（连同每句的依据）经概况的 `lede` 交给平台首页，首页一处画完；它自己的页留着看各版本和修改。移除后首页照常，只是没有这几句话。每个分区（项目与个人空间）的简报在平台概况表里留一行 `brief`（标题与开头一句），个人空间的总览经 `overview.read` 读这些行，把各处的简报汇到一处（第 109 批起，取代原来的个人简报）。

包名：`@molis-ai/molis-work-plugin-work-brief`。工作区内部包，每个启用它的分区一个实例（`createWorkBriefPlugin()`，`src/registration.ts` 里 `registration` 声明的工厂；页面入口是同文件的 `workbench` 导出），库是分区库 `<分区>/libraries/<plugin_uuid>.db`（`databases.partition`），不在宿主里手写装配。需求见 [specs/work-brief/spec.md](../../../specs/work-brief/spec.md)，合同设计见 [contract-design.md](../../../specs/work-brief/contract-design.md)，版式见 [docs/design/archive/work-brief-core/](../../../docs/design/archive/work-brief-core/README.md)。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。

| 文件 | 用途 |
| --- | --- |
| [src/plugin.ts](src/plugin.ts) | 分区实例：把库、动作目录接到处理器上，并写概况表的 `brief` 行 |
| [src/actions.ts](src/actions.ts) | 动作合同（列出、读取、保存、刷新、修改、处理提案、固定、下一步） |
| [src/briefs.ts](src/briefs.ts) | 简报的保存、刷新、人工修改与提案合并 |
| [src/reading.ts](src/reading.ts) | 以调用者身份读各来源的概况和每条依据（`actions:delegate`） |
| [src/model.ts](src/model.ts) | 简报、版本、依据、下一步的形状，两版之间的比较 |
| [src/fix.ts](src/fix.ts) | 把一个版本固定成成果 |
| [src/next.ts](src/next.ts) | 下一步：按 SDK 的操作卡规则执行一次、放一放、交给助理 |
| [src/presentation.ts](src/presentation.ts) | 呈现声明与首页概况（开头几句话经 `lede` 交给首页） |
| [src/store.ts](src/store.ts)、[src/database.ts](src/database.ts) | 分区库 `work-brief` 的表与读写 |
| [src/ui.ts](src/ui.ts) | 声明工作台主视图和依据、待处理、变化、下一步这四处对象引用 |
| [src/browser/](src/browser/) | `factory.ts` 导出页面入口，`page.ts` 在隔离框的 `host.root` 上创建阅读区，`client.ts` 接动作，`brief.ts` 画各版本正文 |
| [src/styles.ts](src/styles.ts) | 页面布局，按窗格宽度（`@container plugin-stage`）排版。窄窗格里版本、刷新与帮助操作在页头按可用宽度换行。 |

## 开发要求

- 负责：简报及其版本、每句话保存时的依据（对象、当时的版本号和标题）、人工修改、待处理的提案、下一步的处置、固定的版本、本分区简报在概况表里的 `brief` 行。
- 不负责：别的插件的内容和状态（只经它们公开的概况、读取器和动作读，页面上的对象交给平台挂载位）；定时（Schedule）；调用模型（本插件不调 AI，草稿由助理经 `work-brief.briefs.save` 交进来）。
- 公开入口：`@molis-ai/molis-work-plugin-work-brief`（`src/index.ts`，经 `dist` 导出）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`。不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 只读写自己的库；不查别的插件的表，不复制它们的状态。读不到的来源或依据标过期、缺口或未授权，不编造，也不当成「正常」或零。
  - 草稿照样保存，不因为它不完整而整份拒存（决定 70 不干涉原则）：没有依据也没标口述的句子标「未给依据」，保存时以调用者身份读不到的依据标「读不到」（不留当时的标题），保存时不可用的下一步动作标「下一步不可用」、不能直接执行；标记随这一版存下，在页面上逐句、逐步显示。
  - 刷新不调模型；和上一版没有不同就不存新版本。打开页面只读已存的内容，不刷新、不启动任务。
  - 人改过的句子不被新草稿直接覆盖：不一致时草稿作为提案等本人逐处选择。提案等待期间本人再改，提案的冲突表跟着重算。
  - 本人以外的调用者刷新，不把它读不到的来源和依据写成缺口；返回给任何调用者的都只是它看得到的部分。
  - 下一步的执行没有确认结果（被取消、撤权、进程停止）时读作「结果未确认」，由本人核对后清除，不自动重跑。
  - 没有 Goals 的项目里完整可用；不认任何插件自己的状态词，来源轮到谁只从本简报的内容和上一版的比较推出。
  - 写落在简报此刻的现行版上，调用方不带读到的版本号；等模型或读来源期间本人改过的句子在写入的同一事务里比对，不一致的草稿存成提案，不覆盖本人的写法（各版都留在版本列表里）。失败都是 `ActionError`，码是 `work_brief.<原因>`。
  - 界面文字走语言文件（`locales/`），文字里不许有 `<`、`>`、`&`、`"`、`'`。
- 改动后必跑：`node scripts/run-tests.mjs tests/work-brief-plugin.test.ts tests/security-invariants-plugin-installations.test.ts`。改页面时加跑 `tests/ui-text-locale-files.test.ts` 和 `tests/work-brief.e2e.test.ts`，后者使用 `MOLIS_WORK_TEST_CHROME` 指定的独立测试浏览器。
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 刷新与列表

构建时把浏览器代码和样式打进 `dist/client.mjs`。工作台打开简报时按需加载这个模块。页面在自己的 `srcdoc` 框中先显示加载提示，再用 `host.invokeAction` 读取正文。其他插件的对象由 `host.view.surfaceSlot` 交给工作台展示。简报换版或关闭时释放这些挂载位。

打开简报和切回可见时，页面读取已保存的版本，并按当前权限核对引用。宿主的 `onRefresh` 也走这条读路径。有对象范围的通知只影响相应简报，正在编辑的句子等编辑结束再更新。页面上的「刷新简报」会另外调用 `work-brief.briefs.refresh` 重读来源，有变化才保存新版。

主简报发布新版会更新本页、首页、搜索和个人总览。专题简报更新首页和搜索中的对应条目。等待或撤下提案只影响简报页。固定版本会通知页面和搜索更新，简报本身的修订号和修改时间保持不变。下一步的处置由宿主按命令返回的简报 ID 通知本插件。首页、总览和搜索的刷新均从本地分区取数。

每份简报都是独立对象：首页简报、主题简报和另存来的副本各有编号。目录、搜索和别处的链接按 `brief` 的编号把它开成单独的标签，页面经 `host.onOpenRecord` 与 `molis-work:select-item` 显示那一份，所以主视图声明 `accepts_objects`。页面一次只画一份简报，没有可点的列表行，因此不声明 `record_row` 或 `search_row`。

页面的提示（合并了提案、固定了版本、下一步的结果等）走工作台的 `host.showToast`，失败走 SDK 的失败提示，页面不自带提示框。版本菜单、依据浮层和改句子的编辑框用 Escape 或「取消」关掉后，焦点回到打开它的按钮。

`work-brief.briefs.list` 和 `work-brief.versions.list` 接受 `PageRequest`，返回 `Page<T>`。省略游标从第一页开始，将返回的 `next_cursor` 传入下一次请求，直到它为 `null`。简报列表以主简报为首，其余按更新时间倒序、同一时刻按 ID 排列。版本列表可指定 `brief_id`，按版本号倒序。正文经 `work-brief.briefs.get` 读取，版本菜单打开时再请求目录。

## 本地开发

```bash
pnpm --filter @molis-ai/molis-work-plugin-work-brief typecheck
```

```bash
pnpm --filter @molis-ai/molis-work-plugin-work-brief build
```

## Home opening text

The Home opening preserves every saved claim and its source plugins. Reading another owner’s Home overview follows its cursor before matching references. A citation’s title and the saved opening text retain their complete strings during replication.
