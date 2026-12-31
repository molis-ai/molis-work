# 插件同等地位收口：Goals 减负与去特权（Plugin Equal Standing）

> 归档（2026-12-30）：判定为**已实现**。第 44 批（`#2155`）及合后整改（`#2187`/`#2192`/`#2209`/`#2219`/`#2258`）已合入 `main`，并经后续 `44B`、`106`～`111`、`113` 批完成全员插件平等化收口（按 2026-12-30 用户决定 8 归档）。剩余事项已移到统一待办清单：BL-shell-goals-leftovers。

状态：合后整改另有 [#2187](https://github.com/molis-ai/molis-work/pull/2187)、[#2192](https://github.com/molis-ai/molis-work/pull/2192)；原转入 Backlog 的五项已全部结清并删除（`BL-b44-coding-scene-enum`、`BL-b44-feed-home-dir-and-styles`、`BL-b44-information-plan-to-feed` 由 [#2209](https://github.com/molis-ai/molis-work/pull/2209) 结清；`BL-b44-shell-goals-state` 由 [#2219](https://github.com/molis-ai/molis-work/pull/2219) 结清；`BL-b44-shared-styles-plugin-names` 于 2026-11-22 结清并加永久门禁）；外壳剩余四处记 `BL-shell-goals-leftovers`；PEQ-11 仍待一骏本人实物验收（2026-11-22 独立复核更新）。此前：第 44 批实现已随 PR [#2155](https://github.com/molis-ai/molis-work/pull/2155)（`b819fbbf61`）合入 main，并于 2026-11-20 独立复核后完成全部 P0/P1/P2 整改（见[第 44 批合后独立复核记录](../../post-anticorruption-roadmap/reference/batches/44.md#收尾检查)）；**PEQ-11 仍待一骏本人实物验收**。用户 2026-11-13 已就第 6 节 D1～D10 与 D6b 全部拍板（D9 取代 D4）；排期定为独立一批（D10）：即路线书[第 44 批](../../post-anticorruption-roadmap/reference/batches/44.md)，原 44～89 已顺延为 45～90；片 3 并进第 39 批（#2105 已完成），片 4 并进第 41 批（#2078 已完成）；2026-11-19 随 #2163 按用户批准的选项 A 拍平进干净 v1 基线，2026-11-20 按用户批准的 A1～A4 完成合后复核整改。本文盘点取自 main `6f6ac8d060`，行号以该提交为准；9a.5 节的补充取自 main `dbcf562a67`。

需求维护：Claude（本会话）；实现：待分配。类型：底层与架构（主）、横向能力、产品线（Goals、Feed、Coding、Inbox、Todo、Pages、灵光、Images）。决策标记：**直接做**（D1～D10、D6b 已定，见第 6 节）。


> [!IMPORTANT]
> **2026-11-22 架构校准（[决定 66](../../post-anticorruption-roadmap/reference/decisions.md#decision-66)：[特殊逻辑平民化](../../plugin-specials-demotion/spec.md) + [统一工作分区](../../unified-partition-plugins/spec.md)）**：本规范是第 44 批（及在途复核清扫 `#2258`）的收口基线；全仓剩余特殊插件与平台特例已由后续[特殊逻辑平民化](../../plugin-specials-demotion/spec.md)（[`44B`](../../post-anticorruption-roadmap/reference/batches/44b.md)）与[统一工作分区](../../unified-partition-plugins/spec.md)（[`106`～`111`](../../post-anticorruption-roadmap/reference/batches/106.md)）按[决定 66](../../post-anticorruption-roadmap/reference/decisions.md#decision-66)进一步彻底清零：Shelf 剥离插件外衣收归纯平台 `modules/shelf`（`always_on = 0`、`dual_instance = 0`）、旧 Alchemist 彻底删除、`text-stats` 已于 `#2243` 退役、`planning-methods` 迁入 `packages/system-skills/`，全仓收敛为 20 个完全平等的统一分区插件。

> [!NOTE]
> **2026-11-28 终极平权收口（[决定 70](../../post-anticorruption-roadmap/reference/decisions.md#decision-70)与[总规范](../../slimming-and-unified-permissions/spec.md) `SLIM-20`）**：[第 113 批](../../post-anticorruption-roadmap/reference/batches/113.md)进一步清除最后 11 处 1-of-20 私有注册钩子与平台硬编码插件名（`C1..C11`，含将 `goals` 迁入统一 `srcdoc` iframe 删 `pageClient`、清零 `databases.project`/签名分级/语言包点名插件与静态 Tab/图标表），全员插件 100% 统一为唯一 `plugin_uuid`、独立分区库、单扩展进程 `ExtensionHost`、按需懒加载 `srcdoc` iframe 与 `S01..S22` Opt-In Manifest 平等协议。

## 白话说明

**这件事做什么。** 让 Goals 回到和 Todo、Pages 一样的普通插件；顺带把其他插件在平台里被点名、被特殊照顾的地方一起清掉。只有之前明确定为平台部件的几样（第 3 节）保留特殊地位。

**解决什么问题。** 2026-10-18 已经定过「插件不分官方还是个人，待遇一样」和「Goals 是普通插件」，但一个月后 Goals 反而更重了：宿主、工作台、合同、设计系统、MCP、CLI、桌面壳里有 2197 处提到 goal（218 个文件）；Goals 自己约 3 万行、80 个动作，都是全仓第一。原因主要是 Goals 收进了很多本不属于 Goal 的平台级事实（项目指导、可信用户决定、规划方法、验收依据），平台合同也把 Goal 当成了一等概念。后果是：拔不掉 Goals；第三方插件做不出 Goals 能做的事；后面每批需求顺手往 Goals 里加，越滚越大。其他插件（Feed、Coding、Inbox、Todo、Pages 等）也有一些同类的私路。

**做完能看到什么。** 用户：新项目不再默认带 Goals，要用时和别的插件一样添加、也能移除；没有 Goals 的项目里，项目指导、决定记录、Agent 运行、MCP 连接照常工作。桌面胶囊整个删掉，以后重做；CLI 里的 Goals 命令也删掉。开发者：平台代码与合同里不再出现某个插件的名字或业务词；任何插件（含第三方）都能用同一套声明拿到今天只有 Goals、Feed 等才有的位置。

**为什么排在这里。** 第三方插件安装、统一状态词表（[状态机平台能力](../../state-machine-platform/spec.md)）、智能呈现与主线这些在排的批次，都会把今天的「Goals 特例」固化进新合同；合同还没对外开放（[合同变更流程](../../../docs/system/CONTRACT-CHANGES.md)：首个外部安装之前不留兼容期），现在改代价最小。

**需要你做什么。** D1～D10 与 D6b 已在 2026-11-13 定下。

## 1. 现状

### 1.1 数字

| 项 | 数 | 对照 |
| --- | --- | --- |
| Goals 源码 | 约 30,200 行（`plugins/native/goals/src`） | Coding 22,100、Pages 17,000、Feed 11,800 |
| Goals 动作 | 80 个（`tooling/gates/actions/actions.tsv`） | Alchemist 61、Jelly 53、Feed 53 |
| 平台代码里提到 goal | 2197 处 / 218 个文件（宿主、工作台、合同、kernel、设计系统、horizontal、MCP、CLI、桌面壳） | Feed 约 860 处（多是样式），其余插件都在 250 以内 |
| 宿主直接 import Goals 包 | 8 个文件 | Inbox 3、Pages 1、Shelf 1（演示数据），其余插件 0（生成的登记表不算） |
| 宿主直接调 Goals 动作 | 13 个文件、27 个不同动作 | 其余插件只有个别 |

### 1.2 已经做掉的（不再列）

10-18 起防腐线已改掉：Goals 迁到 Runtime 装配（`registration.ts` 的 `project_runtime` + `runtime`）；Goals 不再只信内置调用者（PG-006）；项目库身份不再是 Goals 的看板（PG-021，`managed-project-database.ts:8`）；页面请求前不再对账 Goals 决定（PG-033）；工作台手写舞台已由声明替代（PG-060）。防腐线已归档（[repository-anti-corruption](../repository-anti-corruption/spec.md)），剩下的项没有人接，本需求接手。

## 2. 目标与判断标准

### 2.1 判断标准（逐条可测，见第 10 节）

1. **拔掉测试。** 一个项目移除 Goals（或任一普通插件）后：项目能打开、Agent 与助理能运行、MCP 能连接、设置页能打开、项目简介能显示（桌面胶囊已按 D6 整体删除）；只少了这个插件自己的内容。
2. **平台不认识插件。** 宿主、工作台外壳、合同、kernel、设计系统、horizontal、MCP、CLI、桌面壳里，不 import 任何插件包（生成的登记表、第 3 节的保留项除外），不写任何插件的 id、业务词（goal、feed、inbox…）或它的动作 id。
3. **同一条路。** 今天某插件独有的位置（常开、双实例、受保护的决定入口、胶囊、CLI 命令、情境焦点、放置关联、设置节、首屏默认面），要么删掉，要么做成任何插件都能声明的平台能力，第三方按安装信任同样可用。
4. **Goals 只管 Goal。** Goals 的事实收窄到：Goal、Goal 之间的关系、Goal 的工作状态与历史。要求、证据、认可与返工由平台能力保存，Goals 引用（D9）；其他事实各归其主（第 5.1 节）。

### 2.2 不做

- 不重写 Goals 的产品功能（Goal 树、画布、看板、事件文档照旧），只搬走不属于它的东西、去掉平台对它的点名。
- 不动第 3 节保留的平台部件。
- 不改真实 Home 的数据；涉及存量的按[合同变更流程](../../../docs/system/CONTRACT-CHANGES.md)与升级链走，动真实 Home 先弹窗问。
- 不一次删光所有测试里的 goal 字样；测试随实现改。

## 3. 保留特殊地位的平台部件（白名单）

只有下面这些是用户此前明确定过的，保留；名单之外的任何插件都按普通插件处理。

| 部件 | 保留什么 | 出处 |
| --- | --- | --- |
| Shelf | 常开（`always_on`）、右栏第一格 | `docs/system/GLOSSARY.md`「常开插件」；S-34 |
| 成果库（Artifacts） | 平台事实，不算插件 | 防腐 spec §1 2026-10-18「四个构建期例外」 |
| Sessions | 平台事实（已清理，BL-177 重做） | 同上 |
| 插件创作台 | 平台能力，不是插件（`horizontal/plugin-studio`）：不进插件目录、设置、市场与项目成员；外壳按平台「宿主界面」名单（`apps/local-host/src/host-surfaces.ts`、`apps/workbench/src/host-surfaces.ts`）把它画进自己的框架。只有它产出的才是插件，走同一套机制 | 同上，2026-10-21 改；第 47 批 47-1 C（用户 2026-11-22 定）；BL-377 |
| Alchemist | 构建期接线例外，删除重做 | `AGENTS.md`（2026-10-21）、BL-377 |
| Characters | Module（`modules/characters`） | 防腐 spec §1 2026-10-18 |

注意：成果库已于 PG-077（#1633）回归平台 `kind: "system"` 并删除 `plugins/native/artifacts` 旧包（见 `docs/SSOT-MATRIX.md`）。名单是否完整由 D8 确认。

## 4. 盘点

### 4.1 Goals 收进的非 Goal 事实（最主要的原因）

| # | 事实 | 现在在哪 | 谁依赖它 |
| --- | --- | --- | --- |
| G1 | **项目指导**：每次 Agent Run、助理回合的项目层提示词 | Goals 的 guidance 动作；宿主 `goal-callers.ts` 的 `readProjectGuidance` 经 `goals.guidance.read` 读 | `agent-host-composition.ts:388`、`assistant/assistant-authority.ts:167`、`mcp-context-tools.ts:15`；项目没有 Goals 就没有项目指导 |
| G2 | **可信用户决定、项目审批规则、策略绑定**（原 Governance Module，S9-3 并入） | `plugins/native/goals/src/governance/`、`contract/governance-collaboration.ts` | MCP 的管理入口只有平台通用的 `review_request`，只读请求（`initialize` 在第 44B 批删除；`review_decide` 在 2026-12-24 删除，决定只在工作台作出）；旧的 Goals 专用 `event_decide`／`goal_tree_decide` 已在第 39 批删除。设置页 rules 节；页面视图的 `policy_bindings` 读取平台规则投影（第 39 批后不再有 Goals 私有表） |
| G3 | **规划方法库**：37 个方法、个人副本、项目>个人>内置的取用顺序 | `plugins/native/goals/methods/`；Goals 的 Home 半实例 `home-plugin.ts`（`dual_instance`） | 设置页 planning 节、规划页（`web-planning.ts`）。**第 41 批已删**（2026-11-14）：方法是随系统自带的技能包，Goals 不读、不存、不采用，Home 半实例与规划页都没有了 |
| G4 | **逐项依据与验收**：要求的认可、完成批准、证据档位 | Goals（第 24-3 批、[决定 25、35](../../post-anticorruption-roadmap/reference/decisions.md)） | 第 66-3 批「Goals 依据三档与同一验收卡」、第 27-4 批 Goals 余项还要继续加；第 32-2 批助理后台任务的逐项认可原本也要用它 |
| G5 | **工作终端与推进提示**：按 Goal 开、列、关工作终端，生成「推进这个 Goal」的提示 | Goals 的 `terminal-actions.ts`、路由 `/goals/:goalId/terminals`（`plugins/native/goals/src/manifest.ts:54-56`、`http/terminals.ts`）；工作台 `apps/workbench/src/terminal/client-prompt.ts` | 平台的启动终端服务（S-103）已在，但「对一个对象开工作终端」只有 Goals 能做 |

### 4.2 平台合同把 Goal 当一等概念

| # | 位置 | 现状 |
| --- | --- | --- |
| C1 | `packages/contracts/src/services/placement.ts:34`；`horizontal/placement/src/index.ts:48,118-122` | 放置关联类型写死 `goal`（`placement.goal_in`），放置服务按 `goal` 路径解析并以 Goals 的文案报错 |
| C2 | `packages/contracts/src/platform/action-subjects.ts:14,69` | 每个动作的主体上下文带 `goal_ids` |
| C3 | `packages/contracts/src/services/memory.ts:53,215,600` | 记忆适用范围有 `goal_ids`、`situation.goal_id` |
| C4 | `packages/kernel/src/contextual.ts:52,214` | 情境提示写死【当前目标】，选项可声明 `requires: goal` |
| C5 | `packages/contracts/src/platform/dom-events.ts:118,242-254` | 外壳持有 `goal-selection` 状态，监听 `goal-changed`、`goal-document-loaded`、`goal-panel-presence` |
| C6 | `packages/contracts/src/modules/context-ledger.ts:25` | 账本的 `module` 枚举写死 `"goals"`、`"feed"` |
| C7 | `apps/mcp/src/resume-view.ts` | MCP 项目连接工具里内置「Goals 接续摘要」 |
| C9 | `packages/contracts/src/platform/reviews.ts:13,31`；`horizontal/agent-host/src/review-decisions.ts:57`、`horizontal/mainline/src/index.ts:48`、`horizontal/project-approvals/src/coverage.ts:34` | 审查引用的 owner 类型写死 `goal-acceptance`（#2069、第 39 批加入），三个平台服务按它判断；全仓没有产生方。**已删**（2026-11-17 合后复查，见 9a.5） |

### 4.3 宿主、工作台、端点按名字给 Goals 开的私路

| # | 位置 | 现状 |
| --- | --- | --- |
| H1 | `apps/local-host/src/web-goals-read.ts`、`web-view.ts`、`web-request.ts:30,189-311`、`web-planning.ts`、`capsule.ts`、`goal-callers.ts` | 直接 import Goals 包；页面视图类型叫 `GoalsWebView`，含 `BoardSnapshot`；Goal 页、片段、设置、规划、胶囊各有专用路由 |
| H2 | `project-arrival-http.ts:119`、`web-onboarding.ts:99`、`local-plugin-development.ts:60`、`continuity-admin.ts:17`、`demo-seed.ts` | 宿主替 Goals 取数或写数（`BL-project-arrival-goals-direct-read`） |
| H3 | `apps/workbench/src/project-settings-pages.ts:47-98` | 设置页 guidance、rules、planning 三节归 Goals，按 `project_plugin_id === "goals"` 找主人 |
| H4 | `apps/workbench/src/scripts/client/bootstrap.ts:69`、`initialization.ts`、`editing-graph.ts`、`refresh-decisions.ts`、`navigation-surfaces.ts:19-41`、`shell-page-renderer.ts:158` | 外壳启动脚本默认面是 `"goals"`，有 `goalData` 分支，内联 Goals 的页面客户端 |
| H5 | `apps/workbench/src/styles/goal-canvas.ts`、`packages/design-system/src/styles/momentum.ts` | Goals 的画布与动量样式放在工作台和设计系统里 |
| H6 | `apps/cli/src/command-dispatch.ts:4-37` | CLI 写死 7 个 Goals 动作 |
| H7 | `apps/desktop/src/capsule-shell.ts`、`apps/local-host/src/capsule.ts:2-19` | 桌面胶囊就是 Goals 的快照 |
| H8 | `plugins/native/goals/src/manifest.ts:79` | `always_on: true`，工作台里不能移除 |
| H9 | `apps/workbench/src/page-plugin-visibility.ts:5` | 无项目选择时默认显示 `["goals", "inbox", "feed"]` |

### 4.4 叙事与命名

| # | 位置 | 现状 |
| --- | --- | --- |
| N1 | `PRODUCT.md`「Goals Plugin」一章、`AGENTS.md` 首段、`docs/SSOT-MATRIX.md:179` | 把 Goals 写成「每个项目都带、不能移除」，Goal 树与拆解规则写成产品承诺 |
| N2 | `skills/goal-advance/` | 平台唯一的统一 Skill 以 Goals 命名，正文以建 Goal、记工作为主线 |
| N3 | 路线书批次 24-3、27-4、66-3 | 持续把新能力挂在 Goals 上（「不另建任务中心或验收事实库」） |

### 4.5 其他插件的同类情况

| 插件 | 位置 | 现状 |
| --- | --- | --- |
| Feed | `apps/workbench/src/tab-workspace-ops.ts:11`、`scripts/client/navigation-surfaces.ts:80-153`、`immersive-navigation.ts:32-36`、`tab-workspace-plugins.ts:145`、`documents-state.ts:145`、`search-rows.ts:14`、`settings-connectors.ts:66` | 外壳导航写死 `sources`→`feed` 的别名和 Feed 专用分支；搜索、连接器设置点名 Feed |
| Feed | `packages/design-system/src/styles/source-feed.ts`、`directory-ledger.ts:396-397`、`apps/workbench/src/styles/immersive-directory.ts` | Feed 的样式放在平台（违反 2026-10-25 PG-070「插件样式随插件包」） |
| Feed、Goals、Shelf | 各自 `registration.ts` 的 `dual_instance: true` | 双实例今天只许宿主装配的插件用（2026-10-20 U2 选 A「先只给宿主装配的」），第三方没有 |
| Coding | `horizontal/memory/src/classification.ts:8`、`service.ts:322`、`apps/local-host/src/memory/memory-sources.ts:13` | 记忆按 `plugin_id === "io.molis.work.coding"` 推断场景 |
| Coding | `packages/contracts/src/services/skills.ts:117,297`；`horizontal/agent-host/src/index.ts:346,353` | 技能使用记录的调用方枚举写死 `"coding"` |
| Coding | `apps/workbench/src/artifacts/handoff-client.ts:8-22` | 成果「交给」按钮写死 Coding 为执行方 |
| Inbox | `apps/local-host/src/web-request.ts:42`、`native-content-permissions.ts:1`、`apps/workbench/src/page-view.ts:18` | 宿主 import Inbox 包；页面视图带 `inbox_judgment` |
| Inbox | `packages/contracts/src/modules/attention-resumption.ts:139` | Inbox 的错误码定义在合同包里 |
| Todo、Pages | `apps/local-host/src/context-onboarding-service.ts:356-395` | 项目上手服务写死 Todo、Pages 的 id，直接调 `todo.organize.extract` |
| Todo | `apps/local-host/src/personal-plugin-sync.ts:36` | 个人同步写死 `todo` 键 |
| Pages、灵光 | `apps/local-host/src/web-assets.ts:156-187`、`native-content-permissions.ts:4-13` | 宿主写死 Pages 编辑器资源路由；内容权限点名 Pages、灵光 |
| Images、灵光 | `apps/local-host/src/home-stores.ts:80-82`、`material-home.ts:20` | Home 库快照策略按库名分支；材料模型目录建在 `lingguang/models` |

两项原「待核」已于 2026-11-20 独立复核整改（A4 授权）定案并落地：① `packages/contracts/src/modules/workspace-artifacts.ts` 的 `io.molis.work.coding.*` / `io.molis.work.git.*` 事件名属于平台级工作区执行与版本控制事实，而非插件私有事件，已泛化为平台中性常量 `WORKSPACE_EXECUTION_COMPLETED_EVENT`（`molis.workspace.execution.completed`）与 `WORKSPACE_VCS_CHANGE_SET_PUBLISHED_EVENT`（`molis.workspace.vcs.change-set.published`），删除旧插件名事件字面量并在 `tests/goals-contract-ownership.test.ts` 中加入回归门禁禁止回流；② `apps/workbench/src/assistant-board-*.ts`（工作台外壳与组件板样例）清除了对特定内置插件名的硬编码分支与绑定样例，改为通用的插件声明与中性样例数据，保持外壳与插件解耦。

## 5. 方案

### 5.1 事实各归其主（对应 G1～G4，用户 2026-11-13 按 D2～D5 定）

| 事实 | 去处（已定） | 理由 |
| --- | --- | --- |
| 项目指导 | 平台的项目服务（`modules/projects` 或 horizontal 新包），设置页「项目指导」由平台画 | 每个 Run 都要，与 Goal 无关；不能因为移除一个插件就没了 |
| 可信用户决定、审批规则 | 平台的决定服务：任何插件声明「这个动作要可信用户决定」，平台给受保护的决定入口（含 MCP），记录归平台 | 授权与可信来源本是平台的事（PG-029）；今天只有 Goals 能用 |
| 规划方法 | 变成技能（第 41 批已做：随系统自带的技能包）；Goals 不消费——用户 2026-11-14 定「和 Goals 没有关系」，助理用技能拆解后要不要写进 Goals 走 Goals 的普通动作 | 方法是给 Agent 的长内容，正属技能；Goals 随之不再需要 Home 半实例 |
| 要求、证据、认可、完成批准、返工复核（D9，取代 D4） | 平台能力：任何对象（Goal、助理后台任务、待办……）都能挂一组要求，平台保存「要求→产物版本→证据→用户认可→返工复核」，依据档位（自报／机器核过／人验收）也由平台给；证据核验（`agent.evidence.check@1`、命令回执、成果版本）本就在平台；Goals 和第 32-2 批都只是消费方 | 一项事实一个主人；助理后台任务在没有 Goals 的项目里也要逐项认可 |
| 工作终端与推进提示（D9） | 平台终端服务：任何插件声明「这类对象可以开工作终端」及其提示的取法，平台按对象开、列、关；Goals 删掉自己的终端动作和路由 | 终端执行本是平台能力，今天只有 Goals 能按对象用 |

### 5.2 合同去插件化（C1～C8）

- 放置关联（C1）：关联类型由主人插件在 Manifest 声明（`placement_relation` 已有雏形），平台只认声明，不写死 `goal`。
- 主体上下文与记忆（C2、C3）：`goal_ids` 换成通用的关联对象引用（插件、类型、id），Goal 只是其中一种。
- 情境（C4）：情境焦点由当前插件声明「焦点对象」及其显示名，kernel 不写【当前目标】。
- DOM 事件（C5）：外壳只听通用的「记录选中」「记录文档已载入」事件（已有 `recordRow` 声明可扩展）；`goal-*` 事件如仍需要，只在 Goals 内部用。
- 账本 `module` 枚举（C6）：改为插件 id 或声明的来源。
- MCP 接续摘要（C7）：改成任何插件可声明的「接续摘要」贡献，项目连接工具汇总已装插件的贡献。
- 等你（C8，2026-11-13 复查补）：`packages/contracts/src/modules/attention-resumption.ts` 的类型与原因写死 `goal_decision`，`horizontal/surfaces/src/objects.ts` 按它排序；改为按呈现声明的状态映射（要你决定／要你验收／失败）排，决定类条目来自 39-2 的通用决定入口。
- 审查 owner（C9，2026-11-17 复查补）：`goal-acceptance` 没有产生方，已直接删除；第 39 批起的审查与决定引用只认 `agent-review` 与 `trusted-decision`。
- 前移的两处（用户 2026-11-13 定）：记忆 `applies` 的通用对象引用（C3 的记忆部分）随 31-2 先落；「插件声明可承接上手材料」以最小形式随 12-2 先落（Coding 第一个声明），片 1 与片 7 只做其余消费者与 Todo、Pages 迁移。

### 5.3 宿主与工作台去私路（H1～H9）

- Goal 页、片段、设置、规划、胶囊：走 Runtime 的页面与路由声明（同其他插件），宿主删 `web-goals-read.ts`、`web-planning.ts` 和 `GoalsWebView` 里的 Goals 字段。
- 宿主替 Goals 取数写数（H2）：项目简介、上手、演示数据各自改走公开动作目录（不钉死提供方）或声明式贡献。
- 设置节（H3）：插件声明自己的设置节，外壳按声明排；Goals 只留属于 Goal 的设置。
- 外壳启动（H4）：默认面取用户上次所在或首个已装插件，不写 `"goals"`；Goals 客户端只经登记的 `pageClient` 装载（[页面客户端生命周期](../page-client-lifecycle/spec.md)）。
- 样式（H5）：随 Goals 包下发（按 PG-070 的按需 css）。
- CLI（H6，D6b 已定）：写死的 7 个 Goals 动作及对应命令一并删掉（`apps/cli/src/command-dispatch.ts` 的 `GOALS` 与各分支、`protocol.ts` 的相应条目、宿主交给 CLI 的 Goals 动作端口、CLI README 与文档里的这些命令），不改成通用命令、不留旧名。删前核清谁在调（脚本、测试、文档）。
- 胶囊（H7，D6 已定）：整个删掉——桌面壳的胶囊窗口（`apps/desktop/src/capsule-shell.ts` 及 Tauri 一侧的接线）、宿主的胶囊路由与 `capsule.ts`、Goals 的 `createGoalsCapsuleProjection` 与 `capsule-menu.ts`；删的同一个改动里登记一条重做待办，不留兼容。
- 常开与默认安装（H8，D1 已定）：Goals 删 `always_on`，新项目也不默认装；常开只剩 Shelf。建项目、项目到达页、空项目引导里凡是假定「项目里一定有 Goals」的地方一并改。
- 默认显示名单（H9）：去掉，按登记表或首个已装插件。

### 5.4 其他插件（4.5 节）

同一原则：外壳的导航别名与分支改由插件声明；样式随插件包；双实例开放给所有插件（第三方按安装信任与沙箱）；记忆场景、技能调用方用通用分类（由调用上下文给，不从插件 id 推）；「交给」的执行方从声明了「可接收」的插件里列；Inbox 的错误码回 Inbox 包；上手服务改为「插件声明可承接上手材料」，平台按声明调，不写死 Todo、Pages；Home 库快照策略与材料目录由声明给出。

### 5.5 叙事与命名（N1～N3）

- `PRODUCT.md` 的 Goals 一章降为插件说明，产品定义只讲插件基座；`AGENTS.md`、`SSOT-MATRIX.md`、`GLOSSARY.md` 去掉「每个项目都带、不能移除」（D1）。
- 统一 Skill（D7 已定）：删掉 `skills/goal-advance/` 及其分发逻辑（安装时拷进外部 Runtime 的步骤、安装类测试里的比对、文档里的接入说明），不改名、不留替代 Skill；外部 Runtime 经 MCP 连接后，靠动作工具自己的描述发现能力。删之前核清谁在用（`docs/installation.md`、`docs/runtime.md`、`docs/cli-and-development.md`、`docs/platform/PLUGIN-DEVELOPMENT.md`、`scripts/check-package-boundaries.mjs` 等），一并改。
- 路线书里往 Goals 加东西的批次项（24-3 余项、27-4 Goals 部分、66-3）先按本需求复核方向（D4）。

## 6. 要用户拍板

| # | 事项 | 方案（推荐在前） | 卡住哪一步 |
| --- | --- | --- | --- |
| D1 | Goals 还常开吗 | A 新项目默认装上、和别的插件一样能移除（推荐）；B 保持常开；C 新项目不默认装 | H8、N1、PEQ-01 |
| D2 | 项目指导归谁 | A 平台项目服务（推荐）；B 单独一个插件；C 留在 Goals | G1、片 2 |
| D3 | 可信用户决定、审批规则归谁 | A 平台决定服务，所有插件可声明（推荐）；B 留在 Goals，只把 MCP 入口做成通用 | G2、片 3 |
| D4 | 要求认可与验收依据 | A 留在 Goals 作为 Goal 的事实，平台和别的插件不依赖（推荐）；B 抽成平台通用的「要求—证据—认可」能力；C 先暂停 66-3 等再定 | G4、路线书 66-3 |
| D5 | 规划方法 | A 变成技能进能力包，Goals 去掉 Home 半实例（推荐）；B 留在 Goals | G3、`BL-goals-methods-as-skills` |
| D6 | 胶囊与 CLI | A 都做成插件可声明的贡献/通用命令（推荐）；B 胶囊只显示平台内容、CLI 只留通用命令 | H6、H7 |
| D7 | 统一 Skill `goal-advance` 改名 | A 改成中性名（如 `molis-work`），不留旧名（推荐）；B 保留名字只改正文 | N2；外部 Runtime 已装的 Skill 要重装 |
| D8 | 第 3 节白名单是否完整 | A 就这些（推荐）；B 另有要保留的 | 第 3 节 |

**拍板结果（2026-11-13，弹窗）：**

| # | 用户选择 |
| --- | --- |
| D1 | C：新项目不默认装 Goals（同时去掉常开） |
| D2 | A：项目指导归平台项目服务 |
| D3 | A：可信用户决定、审批规则归平台决定服务 |
| D4 | ~~A：要求认可与验收依据留在 Goals，平台和别的插件不依赖~~ 已被 D9 取代 |
| D5 | A：规划方法变成技能进能力包，Goals 去掉 Home 半实例 |
| D6 | 用户另给：桌面胶囊（工具栏里的内容）全部删掉，以后重做 |
| D6b | CLI 写死的 7 个 Goals 命令一并删掉 |
| D7 | 用户另给：删除 `goal-advance` 这部分逻辑，不再要 |
| D8 | A：第 3 节白名单完整 |
| D9 | 用户另给（取代 D4）：原来的 Goal 比较重，借此轻量化——要求、证据、认可、返工抽成平台能力，连同之前的终端执行一起解耦 |
| D10 | A：独立一批，插在原第 44 批之前（现为第 44 批，原 44～89 顺延一号）；可信决定那片并进第 39 批，规划方法那片并进第 41 批；第 47 批之前合完 |

影响排期的已同步到路线书[决策记录](../../post-anticorruption-roadmap/reference/decisions.md#decision-42)。

## 7. 产品检查

- **从用户结果倒推。** 用户新建项目→项目里没有 Goals，首屏是平台自己的空项目引导或首个已装插件→要用 Goal 时像加别的插件一样添加→不用时可以移除，项目指导、决定记录、助理与 Coding 照常用。中断后再进：停在上次的面。存量项目里已有的 Goals 照旧装着，只是变成可移除。
- **每一步站得住。** 本需求不加新的确认步骤；移除 Goals 时提示「Goal 数据会保留，重新添加后恢复」（按普通插件的移除规则，不另造）。
- **已有授权接着用。** Goals 改为可移除不改变既有项目的授权；已有的可信决定记录随主人搬家后可读。
- **AI 的部分。** 项目指导、决定入口、接续摘要搬到平台后，Agent 发现与调用路径不变，只是不再经 Goals；不为模型能力打补丁。
- **别漏掉的路径。** 没有任何插件的新项目、只有 Goals 被移除的项目、第三方插件声明同类贡献、中英文界面、窄屏。

## 8. 开工前检查

| # | 回答 |
| --- | --- |
| 1 事实主人 | 第 5.1 节逐项给出；搬家后每项只有一个主人，`docs/SSOT-MATRIX.md` 同步改 |
| 2 插件同等待遇 | 本需求的目的；不新增构建期接线，删宿主私路 |
| 3 能力注册 | 决定入口、接续摘要、设置节、上手承接都做成声明 + 动作目录，一份供页面、Agent、MCP（桌面胶囊已按 D6 删除） |
| 4 合同 | 改：placement、action-subjects、memory、contextual、dom-events、context-ledger、skills、Goals 公开 contract、MCP 受保护决定入口（D3）、Manifest 新声明；删：胶囊的宿主路由与原生桥（D6）、CLI 的 Goals 命令（D6b）、`goal-advance` Skill（D7）。首个外部安装之前，按阶段一不留兼容期，一个 PR 改完消费者；先单独开合同片（片 1） |
| 5 放在哪个包 | 新平台服务放 `horizontal/` 新包或 `modules/projects`，不进宿主 |
| 6 表与存储 | 项目指导、决定记录搬家涉及表的主人变更：升版本、写升级段、补金样（[升级链设计](../upgrade-continuity/upgrade-chain-design.md)）；真实 Home 不动，开工前弹窗问 |
| 7 兼容与迁移 | 存量数据要搬（决定记录、项目指导；个人规划方法不搬，用户 2026-11-14 定直接删）：这是迁移逻辑，开工前按 `AGENTS.md` 写进 `docs/system/CONTRACT-CHANGES.md`「当前保留机制」并经用户确认 |
| 8 安全边界 | 碰：MCP 受保护决定入口（可信来源）、动作网关的可信身份；改动同步 `docs/system/SECURITY-INVARIANTS.md` 与拒绝测试 |
| 9 调用次数 | 每页请求不再额外读 Goals；接续摘要按已装插件汇总，限定一次批量读 |
| 10 升级与数据 | 现有项目的 Goal、决定、指导、方法在升级后都在、能接着用；有金样回放证明 |
| 11 成果与过程项 | 不涉及：不新增成果类型 |
| 12 页面、外壳与文字 | 插件样式随包；新文字按主人起键；外壳不再拿插件文案；页面资源工作台应变小，Goals 包相应变大，写明字节 |
| 13 错误 | 新错误码用 `defineErrorCodes`；Inbox 错误码回 Inbox 包 |
| 14 冲突面 | 枢纽文件：`web-request.ts`、`page-view.ts`、`dom-events.ts`、`action-subjects.ts`、`placement.ts`、`memory.ts`、`bootstrap.ts`；动前查在途 PR（#2009、#2020、#2047 等） |
| 15 全局最优 | 插件：第三方能拿到同样的位置；平台：决定、指导、接续回平台；助理：发现与调用不依赖 Goals；各类平台能力：与智能呈现（第 15 批）、技能包、状态机平台能力对齐，不另造；后续开发：再加一个同类插件不用改平台。代价：Goals、宿主、工作台一次性改动较大，由片 1～6 分摊 |

## 9. 分片（一批一个 PR，批内子分支）

1. **合同片**：C1～C6 与 Goals 公开 contract 收窄、新声明（设置节、接续摘要、上手承接、决定入口），一次改完消费者。
2. **项目指导回平台**（D2）。
3. **决定服务回平台**（D3），MCP 管理入口改通用。
4. **规划方法进技能**（D5），删 Goals Home 半实例。——第 41 批已做完。
5. **宿主与工作台去私路**：H1～H9（H6、H7 除外）、Goals 样式随包、去常开且新项目不默认装（D1）。
6. **删除**：桌面胶囊（D6）、CLI 的 Goals 命令（D6b）与 `goal-advance` Skill（D7），胶囊登记重做待办；可以最先做，不依赖别的片。
7. **其他插件**：4.5 节各项。
8. **叙事与命名**：PRODUCT、AGENTS、SSOT、GLOSSARY；路线书相关批次改写。
9. **要求与认可回平台**（D9）：平台的要求—证据—认可—返工能力（与第 39 批的同一审查合同对齐）由第 32-2 批建（排在 44 之前）；本片把 Goals 现有的要求、认可、依据档位搬过去并改为消费；第 66-3 批在它之上做。
10. **终端执行解耦**（D9）：平台终端服务支持「按对象开工作终端」的声明；Goals 删终端动作、路由，工作台终端不写 Goal。

片 2、9、10 互不依赖，都依赖片 1；片 3 并进第 39 批（合同随 39 的审查合同先落，片 1 消费它）；片 4 并进第 41 批，不依赖片 1；片 9 依赖第 32-2 批的平台能力；片 5 依赖 2、3、9、10；片 6 独立；片 7 只依赖片 1。编排见[路线书第 44 批](../../post-anticorruption-roadmap/reference/batches/44.md)。

## 9a. 对照路线书的复查（2026-11-13）

依据：认领板 #1743 当天的状态；main `6f6ac8d060`；对照基点 `8de0b07406`（#1725，2026-11-03，路线书起点）。已合入：01～05、07～11、13～16、18、20～22、24、25、27；在做：06（#2009）、12、17、19、26、31（#2047）、33、36、37、39；其余待认领，23/49～51/74/79～81/87/88 在服务端批。

### 9a.1 已合入批次留下的、要一并改的代码

路线书起点以来，工作台里的 goal 字样从 2014 降到 1554（第 07、15、16 批把首页的 Goals 焦点、Feed 投影等退了出去，方向对）；但宿主 470→510、合同 82→90、modules 42→57、MCP 66→73，新加的特例主要是下面这些，归入第 9 节对应的片：

| 来自 | 位置 | 新增的特例 | 改法（归片） |
| --- | --- | --- | --- |
| 个人同步（#1877，第 23 批前置） | `apps/local-host/src/personal-sync.ts`（`hasGoal`，按 `project_plugin_id === "goals"` 和 `project_goals` 集合找 Goals）、`personal-artifact-sync.ts`（引用主人只认 `'goals' \| 'artifacts'`）、`plugin-sync-sections.ts` 的平台分段 `goal-context`、`project-goal-content.ts`（宿主里的「Goal 主人编解码」）、`modules/context-ledger/src/replication.ts` 的 `goalContextReplicationDefinition` | 同步层认得 Goals 和「Goal 资料」 | 引用核对按插件声明的同步集合走；`goal-context` 分段改成通用的「关联边」分段，随 C1 一起改（片 1、片 7） |
| 工作资产与接续（第 02、25 批） | `apps/local-host/src/work-assets.ts` | 资产包格式有固定的 `goals` 字段 | 改成各插件声明的段；格式升版本、写升级段（片 7） |
| 第 27-4 批 BL-911 | `apps/workbench/src/terminal/client-prompt.ts` | 工作台终端里写「推进这个 Goal」的提示 | 关联原文的取法已按 Manifest 声明（好的部分保留）；提示的取法改成任何插件可声明，外壳不写 Goal（片 10） |
| 第 09 批 | 能力包与技能目录 | 规划方法没进技能，Goals 仍留 Home 半实例 | 片 4（D5） |
| 第 15 批 | `specs/intelligent-surfaces/spec.md` 列的「平台给的通用操作」里有「挂到 Goal」；`horizontal/placement` 的 `goal` 关联 | 平台通用操作点名一个插件 | 改成「挂到…」，候选取声明了可挂接关系的插件对象（片 1，C1） |
| 第 15 批 | Goals 呈现声明 | 已按声明接入，宿主不识别 Goals 名字 | 不用改；是其余片的样板 |

### 9a.2 在做的批次

| 批次 | 关系 | 调整 |
| --- | --- | --- |
| 39 授权、人审与统一管理页 | 与 D3「平台决定服务」是同一件事：显式人审、谁批准的、统一管理页，加上 39 已写的「智能呈现决定请求与验收卡使用的同一审查合同」 | 片 3 并进 39：可信用户决定的记录、受保护的决定入口（含 MCP 的 `event_decide`、`goal_tree_decide` 改通用）由 39 的审查合同承担；Goals 改为消费方。39 开工前检查第 1、2 项照此回答 |
| 06 宿主调用整治（#2009） | 第 3 项写着「Goals 终端、到达页靠隐含单目录取法」 | 不改 06；片 5 去掉宿主替 Goals 取数时一并按 06 的结论显式传目录 |
| 17 风险插件 | 「按 Goals 原合同提出顾虑并引用」 | 风险插件在没有 Goals 的项目里完整可用（RISK-01 已如此）；关联 Goal 走通用对象引用；提顾虑是 Goals 装着时才出现的可选动作，经动作目录发现，不钉死提供方 |
| 12、33 Coding | Coding 的提示用 Goals 的 `runtime_prompt_prefix`（`specs/coding-plugin/spec.md` 写 Goal 标题读取与 `runtime_prompt_prefix` 的两处），会话关联 Goal 标题经 `goals.list@1` | 项目指导改读平台（片 2 之后）；Goal 标题读取保留，但 Goals 不在时目录照常显示（已有「读不到保持」的规则） |
| 19 Work Brief | 不依赖 Goals | 不用改 |
| 36、37 主线第一片 | 已按「插件声明事项来源」设计，Goals 只是来源之一 | 不用改；37-2 的「Goals／Coding 来源」照声明接入 |
| 26 安装准备 | 安装要分发 `goal-advance` Skill | 片 6 删 Skill 后，26 的安装与签名清单去掉这一项 |

### 9a.3 待开工批次的方案调整

| 批次 | 现在的写法 | 调整 |
| --- | --- | --- |
| 32-2 逐项产物、认可、返工与复核 | 照 PWA-144：用 Goals 的要求认可机制（第 24-3 批落在 Goals 里） | D9 已定：32-2 本身就建这份平台能力（片 9 的平台一半：要求—产物—认可—返工—复核，不经 Goals），第 44 批的片 9 只做 Goals 改为消费、搬存量。PWA-144 里「Goals 的现行做法」改写为平台能力的规则 |
| 66-3 Goals 依据三档与同一验收卡 | 在 Goals 里落三档 | D9：三档落在片 9 的平台能力里，Goals 只显示；交付项改名「依据三档与同一验收卡」，前置加片 9 |
| 35 Coding A 期 | 「项目约定来自 Goal 项目指引」 | 35 不新增对 Goals 项目指引的读取；项目约定先用 Coding 自己的说明文件，平台项目指导在第 44 批片 2 落地后再接（不挡 35） |
| 41 Skill 选用 | `BL-goals-methods-as-skills` 原说去处在这批 | 片 4 放在 41 之前或并进 41；方法变成技能后按 41 的选用规则选 |
| 70-10 规划方法扩行业 | 「既有规划插件」 | 改成在规划技能包里扩行业；前置改为片 4 |
| 45 首次／项目场景闭环、04 的引导设计 | 引导里会建 Goal（`web-onboarding.ts:99`） | D1：新项目不带 Goals；引导的「第一件工作」不默认建 Goal，只有用户选了 Goals 或场景包声明了 Goals 才装上并建；前置加片 5 |
| 53-1、64-6、89-2 回执 | 回执有「Goal 层」，89-2 写「Goal 回执里剩下的各个场景」 | Goal 层是 Goals 装着时才有的一层；没有 Goals 时回执完整可用；89-2 改名为「回执阶段 6 的各场景」，Goal 场景只是其中之一 |
| 53-2、64-2 智能呈现后续片 | 通用操作含「挂到 Goal」 | 按 9a.1 改 |
| 26-7、47-2 状态机 | 平台状态词表 | 平台词表里不放 Goals 的业务状态；Goals 像别的插件一样在 Manifest 申报 |
| 47、48 正式插件交付、新插件创建 | 第三方插件能用的声明 | 片 7 的新声明（设置节、接续摘要、上手承接、双实例开放）要在 47 之前合入，第三方第一次就拿到同一套 |
| 49、74 个人同步（服务端批） | 「核心插件（Goals、待办、文稿、成果库）的声明」 | Goals 不再算核心插件，只是声明了同步集合的普通插件；宿主同步代码按 9a.1 改 |
| 57 M1 交付 | 第一个装到开发机之外的版本 | **硬性截止**：按 `docs/system/CONTRACT-CHANGES.md`，从这一版起改合同要留读取兼容；本需求的合同片（片 1～4）必须在 57 之前合入，否则每一处都要加兼容 |
| 73 导入导出 | 整份 Home 与资产包 | 资产包不带固定的 `goals` 段（9a.1） |
| 84 Coding C／D 期的 CLI／MCP | Coding 自己的 CLI | 与 D6b 删平台 CLI 的 Goals 命令不冲突 |

已写进批次文件（2026-11-13）：32-2、35、45、47 的前置，66-3 改名并加前置 44，70-10 前置改为 41-2。同日按用户要求把其余几行也逐批复查、提前改好（不再等开工时核）：12、17、19、26、28、31-2、32-2、33、36-2、37-2、39、44、45、46、47-2、48-4、52、53、56、57、63、64、66、68、69、70、71、73、75、76、83、84、85、89、90、SRV-1、SRV-2、SRV-5 的批次文件，以及它们的来源需求书；改法与依据见路线书[依赖一节的 11-13 Goals 复查](../../post-anticorruption-roadmap/reference/dependencies.md#section-4-1113-goals)。

### 9a.4 依赖关系与位置（D10 已定）

- 位置：[第 44 批](../../post-anticorruption-roadmap/reference/batches/44.md)「插件同等地位收口」（片 1、2、5～10）；片 3 在 [39-2](../../post-anticorruption-roadmap/reference/batches/39.md#batch-39-item-2)、片 4 在 [41-2](../../post-anticorruption-roadmap/reference/batches/41.md#batch-41-item-2)。第 47 批之前合完；最晚第 57 批（M1）之前。
- 片 1（合同）→ 片 2、7、9、10 → 片 5 → 片 8；片 6 独立。片 3 的合同部分（受保护的决定入口、可信决定记录）随 39 的审查合同先落，第 44 批的片 1 只消费它；片 4 不依赖片 1，随 41 做。
- 必须早于：66-3（片 9）；45（片 5）；47（片 7 与合同）。排在 44 之前、原本要用这些片的：32-2 直接建平台的要求—认可能力（片 9 的平台一半前移到 32-2）；35 不新增对 Goals 项目指引的读取，平台项目指导等片 2；39、41 分别带上片 3、片 4。
- 并进：片 3 并进第 39 批；片 4 并进第 41 批。
- 编号已顺延（2026-11-13）：按 `maintenance.md` 不另起补充编号，原 44～89 改为 45～90，路线书、各需求书、代码注释与认领板 #1743 同步改；在途 PR 若引用 44～89，合入前按新号改。
- 不受影响、照常推进：12、19、26（除 Skill 一项）、31、33、36、37 等在做的批次。

### 9a.5 合后复查补（2026-11-17）

依据：main `dbcf562a67`，对照 2026-11-11 复审的基点 `2630160877`。第 4 节与 9a.1 的盘点之后，第 31、39 批与 Memory V0 收口（#2027）又在平台里加了下面这些按名字认插件的地方；平台代码里点名插件 id 的字面量净增 7 处，其中 C9 已在本次删掉，其余归入第 44 批对应的片：

| 来自 | 位置 | 新增的特例 | 改法（归片） |
| --- | --- | --- | --- |
| #2069、第 39 批 | C9（见 4.2） | 平台审查合同的 owner 类型写死 `goal-acceptance`，没有产生方 | 已删：类型与 schema 只剩 `agent-review`，三个服务的判断同步收窄；没有存量（无产生方），不需要升级段 |
| 第 31 批（Memory P1） | `apps/local-host/src/assistant/assistant-memory-bridge.ts:112`、`apps/local-host/src/contextual/contextual-http.ts:85` | 记忆 `applies` 已是通用对象引用，但使用方见到 `kind === "goal"` 或情境里的 `focus.goal` 就填 `io.molis.work.goals` | 关联对象的插件与类型由调用上下文或声明给（C3、C4 的其余消费者，片 1） |
| 第 31 批（Memory P1） | `apps/local-host/src/memory/memory-host.ts:389`、`apps/workbench/src/settings-memory.ts:218-219` | 记忆管理页只给 Goals 的对象取标题，其余对象另列 | 按对象的主人插件逐个取名字（同 `artifacts.links` 的 link_subjects 做法），不认 Goals（片 1） |
| Memory V0 收口（#2027） | `apps/local-host/src/memory/memory-learning.ts:109`、`apps/local-host/src/memory/memory-session-binding.ts:55,64` | 记忆的「形成来源会话」只认助理和 Coding，Coding 按 `io.molis.work.coding` 钉死提供方 | 并入 4.5 Coding 记忆一行：来源会话由声明了会话绑定读取的插件提供，按角色发现（片 7） |
| 第 39 批 | `apps/local-host/src/automation-project.ts:11`（`registeredPagesCreate`，`automation-recommendations.ts:53` 调用） | 自动化建议保存报告时按项目键找 `"pages"`、钉死 `pages.create@1` | 改用 44-1 收成的「能接收什么」声明，候选取声明了可接收文稿的插件（片 1 做声明、片 7 迁 Pages） |
| 第 39 批 | `apps/local-host/src/project-approval-sync-links.ts:17,23`、`project-approval-upgrade.ts:17,25`、`platform-upgrade-stores.ts:124` | 宿主按 `builtinPluginByProjectKey("goals")` 认 Goals 库 | 不改：这是已登记的可信决定交接转换段（`docs/system/CONTRACT-CHANGES.md`「当前保留机制」第 39-2 批移交），按那里的删除条件连段删 |

## 10. 验收标准

1. **PEQ-01** 一个项目移除 Goals 后：项目能打开，Agent Run、助理回合、MCP 连接、项目设置、项目简介都正常；项目指导仍生效。
2. **PEQ-02** 移除后重新添加 Goals，原有 Goal、关系、历史、要求认可都在。
3. **PEQ-03** 平台目录（`apps/local-host`、`apps/workbench` 外壳、`apps/mcp`、`apps/cli`、`apps/desktop`、`packages/contracts`、`packages/kernel`、`packages/design-system`、`horizontal/*`）不 import 任何插件包（生成的登记表与第 3 节白名单除外），由门禁检查（与现有 `boundary:check` 合并）。
4. **PEQ-04** 合同里没有 `goal_ids`、`goal` 关联类型、【当前目标】、`goal-*` 外壳事件、`"goals"`/`"feed"` 枚举值、`"coding"` 调用方枚举（2026-11-21 #2209 已一并清理 `packages/contracts/src/services/skills.ts` 与 `memory-scene.ts` 中的 `"coding"`，改由插件在 Manifest `memory_scene` 申报）、`goal-acceptance` 审查 owner 类型，以及已退役的 `io.molis.work.coding.*`/`io.molis.work.git.*`、`molis.goal.promote.*` 事件与协议字面量（由 `tests/goals-contract-ownership.test.ts` 自动守住）。
5. **PEQ-05** 一个示例第三方插件（`examples/plugin-sample/`）能声明设置节、接续摘要、需要可信决定的动作，并在工作台与 MCP 里生效。
6. **PEQ-06** 双实例对签名第三方插件开放，授权与沙箱规则与内置相同。
7. **PEQ-07** 工作台首屏不再默认 Goals：无历史时进平台的「项目首页」（空项目按三问画：项目名、一句「还没有内容」、三个开始的地方：带入资料、开始一件工作、添加插件；用户 2026-11-17 定「一个入口」，2026-11-22 改为三个入口，见[逐屏打磨第八之二节](../screen-polish/spec.md)与 POLISH-81），有历史时回到上次的面。首页的进展段只画插件在概况里申报的树，装了 Goals 才有「目标」这一段（POLISH-78）。
8. **PEQ-08** Goals 的样式、Feed 的样式不在工作台与设计系统里；页面资源检查通过且工作台资源不变大。
9. **PEQ-09** 项目上手、个人同步、Home 库快照、材料目录都按声明工作，不写死 Todo、Pages、Images、灵光。
10. **PEQ-10** 升级金样：带 Goal、决定记录、项目指导的旧 Home 升级后都能读、能继续用（个人规划方法不在内：第 41 批按用户决定删除，金样回放核对旧库文件已不在）。（2026-11-19 变更：随 #2163 发布前 v1 清理按用户批准的选项 A 拍平进干净 v1 基线，删除发布前中间开发迁移段与旧开发金样，保留通用升级引擎，在干净 v1 基线上重新生成唯一 `0.1.0` 金样并由 `golden-home check`、`replay-golden-homes --all` 核验所有新旧数据主人可读写；`projects/*/molis-work.db` 与 `projects/*/molis-work.db#io.molis.work.goals` 的同版 v1 变更登记于 `tooling/gates/schemas/same-version-exceptions.json`。）
11. **PEQ-11** [人工] 用户在真实界面里添加、移除、再添加 Goals，走一遍日常动线。
12. **PEQ-12** 新建项目里没有 Goals；Goals 的 Manifest 不声明 `always_on`，常开插件只有 Shelf。
13. **PEQ-13** 仓库里没有桌面胶囊的窗口、宿主路由与 Goals 胶囊投影；重做待办已登记。
14. **PEQ-14** 仓库里没有 `skills/goal-advance/`，安装流程不再向外部 Runtime 分发它，文档里没有指向它的说明。
15. **PEQ-15** CLI 没有任何写死的插件动作或命令；文档里没有指向已删 Goals 命令的说明。
16. **PEQ-16** 在没有 Goals 的项目里，助理后台任务能逐项看产物、逐项认可或退回、返工后只复核受影响项；同一能力用在 Goal 上时结果一致，事实只存一份。
17. **PEQ-17**（2026-12-01 按[决定 77](../../post-anticorruption-roadmap/reference/decisions.md#decision-77) 改写：不再有「插件申报对象终端」）一个示例插件申报 `terminal:run` 并在安装时获得同意后，能用平台的终端服务开、列、关自己的终端；没获得同意的同一个插件被拒；Goals 与置物架包里没有终端动作与路由；助理终端不带入插件对象的上下文（[决定 111](../../post-anticorruption-roadmap/reference/decisions.md#decision-111)）。

## 11. 预警

本需求同时属于「底层逻辑调整」与「改产品语义」（第 6 节预警情形）：改合同、存储归属、安全边界与「Goals 不能移除」的产品承诺。预警卡由负责实现的会话起草，开工前发；D1～D8 由用户回答。

## 12. 决策记录

| 日期 | 事项 | 选项 | 用户选择 | 影响 |
| --- | --- | --- | --- | --- |
| 2026-11-13 | 发起 | — | 用户：把 Goals 当普通插件；其他插件也不该有这种地位，除非是之前特殊声明的平台插件（如 Shelf） | 本需求的范围 |
| 2026-11-13 | D1 Goals 常开吗（弹窗） | 默认装、可移除（推荐）；保持常开；新项目不默认装 | 新项目不默认装 | 删 `always_on`，建项目不装 Goals；PEQ-12 |
| 2026-11-13 | D2 项目指导归谁（弹窗） | 平台项目服务（推荐）；单独插件；留 Goals | 平台项目服务 | 片 2 |
| 2026-11-13 | D3 可信决定、审批规则归谁（弹窗） | 平台决定服务（推荐）；留 Goals、只通用 MCP 入口 | 平台决定服务 | 片 3 |
| 2026-11-13 | D4 要求认可与验收依据（弹窗） | 留 Goals、别人不依赖（推荐）；抽成平台能力；暂停 65-3 | 留 Goals、别人不依赖 | 65-3 照做，但不新增平台或别的插件对 Goals 的依赖 |
| 2026-11-13 | D5 规划方法（弹窗） | 变成技能进能力包（推荐）；留 Goals | 变成技能进能力包 | 片 4；`BL-goals-methods-as-skills` 移出「待你决定」 |
| 2026-11-13 | D6 胶囊与 CLI（弹窗） | 都做成可声明（推荐）；只留平台内容 | 用户另给：胶囊（工具栏里的内容）全部删掉，后续重做；CLI 未单独回答 | 片 6 删胶囊；CLI 记为 D6b 待确认 |
| 2026-11-13 | D7 `goal-advance` Skill（弹窗） | 改中性名（推荐）；名字不变只改正文 | 用户另给：删除这部分逻辑，不用了 | 片 6 删 Skill 及分发；PEQ-14 |
| 2026-11-13 | D8 白名单完整吗（弹窗） | 就这些（推荐）；还有要保留的 | 完整 | 第 3 节 |
| 2026-11-13 | D6b CLI 的 Goals 命令（下一步框） | 改成通用命令；一并删掉 | 一并删掉 | 片 6；PEQ-15 |
| 2026-11-13 | D9 第 32-2 批的逐项认可（弹窗，带新证据重问 D4） | 抽成平台能力（推荐）；只在绑了 Goal 时逐项认可；32-2 另做一套 | 用户另给：原来的 Goal 比较重，借此轻量化，这些能力抽成平台能力，包括之前的终端执行，解耦一下 | 取代 D4；新增片 9、10；PEQ-16、17 |
| 2026-11-13 | D10 怎么排进路线书（弹窗） | 独立一批插在 44 前（推荐）；拆散并进各批 | 独立一批插在 44 前 | 第 9a.4 节 |
| 2026-11-13 | 复查：删胶囊时第 25 批放在里面的「运行」一节怎么办（弹窗） | 只删 Goals 部分（推荐）；整个删、运行信息搬到托盘菜单与设置；全删、等胶囊重做再补 | 全删，等胶囊重做再补 | 片 6 连同运行面板、退出确认、错过红点一起删；RES-12 暂时失效；52-1 不依赖它 |
| 2026-11-13 | 复查：12-2「采用后接 Coding」怎么接（弹窗） | 声明提前到 12-2（推荐）；先写死登记例外；推迟到 44 之后 | 声明提前到 12-2 | 「可承接上手材料」声明最小形式随 12-2 先落，片 1／片 7 只迁 Todo、Pages |
| 2026-11-13 | 复查：Coding 的命令行入口放哪（弹窗） | 插件声明命令（推荐）；只给通用调用动作入口；平台 CLI 留 coding run 作例外 | 插件声明命令 | 84-1 先落「插件在 Manifest 声明命令、CLI 按已装插件生成子命令」，CLI 不写 Coding |
| 2026-11-13 | 复查：审查合同稿谁先写（弹窗） | 32-2 先写共用合同稿（推荐）；拆一个设计小片提前 | 32-2 先写 | 32-2 开工前把审查合同写进授权需求书，39-1 沿用并补全 |
| 2026-11-17 | 第 44 批定样：新项目首屏（弹窗，[定样](../../../docs/design/archive/project-without-goals/README.md)） | A 一个入口（推荐）；B 加起步组合；C 落到首个插件 | A 一个入口 | PEQ-07 改为无历史时进「项目首页」；片 5 |
| 2026-11-22 | 36A 第 6 项：新项目首页几个入口（弹窗） | 照样稿三个入口；维持一个入口 | 照样稿三个入口 | PEQ-07 改为三个入口（带入资料、开始一件工作、添加插件）；POLISH-81 |
| 2026-11-22 | 36A 第 6 项：首页「目标」段（弹窗） | 进展段通用化（推荐）；只在装了 Goals 时由平台画目标 | 进展段通用化 | 任何插件可在概况里申报一棵带完成数的树，平台首页不认识 Goals；POLISH-78 |
| 2026-11-17 | 第 44 批定样：移除与加回（弹窗） | A 就地再点一次（推荐）；B 确认气泡 | A 就地再点一次 | 沿用通用的再点一次，文案按插件通用写；移除后格子标「数据已保留」、提示可撤销；片 5、PEQ-02、PEQ-11 |
| 2026-11-17 | 存量搬迁（弹窗，[CONTRACT-CHANGES「第 44 批存量搬迁」](../../../docs/system/CONTRACT-CHANGES.md)） | 指导 A；要求认可 B1 全搬（推荐）／B2 只搬定义／B3 不搬；goal-advance 收据 C | 指导 A；要求认可 B1；收据 C | 片 2、片 9、第 7 项按草案实现；B1 的同步前提开工时定 |
| 2026-11-17 | 门禁（弹窗） | PEQ-03「平台目录不 import 插件包」新门禁；已改的 CLI 边界与管理接线两处门禁脚本 | 都同意 | 片 5 加门禁；两处脚本改动随本批 PR |
| 2026-11-14 | 审查合同交付顺序（弹窗） | 39 先起草，或继续等 32-2 | 39 先起草并由同一只读代理合审 | 32-2 仍拥有要求与认可，44 消费对应平台能力，见[决定 43 补充](../../post-anticorruption-roadmap/reference/decisions.md#decision-43-review-order) |
| 2026-11-14 | 第 41 批：方法与 Goals 的关系、个人存量方法（对话与弹窗） | 搬成技能；留只读；直接删 | 方法是独立技能、和 Goals 没有关系；旧的个人方法库直接删、相关代码清掉 | 片 4 按此做完：Goals 无方法库、无 Home 半实例；项目库 Goals 的表 3→4 |
| 2026-11-18 | 第 44 批第 3 项要求与认可（弹窗，[合同设计稿 §10.9](contract-design.md)） | 十一问，各有推荐 | 全选推荐 | 认可记录进项目库；平台加复查档；改结果说明不联动；平台采用之后的反驳让认可失效；执行方直接调平台；完成后只提示不重开；不看交付物；不一致拒绝升级；Goals 升级专用入口作「迁移例外」（D8 白名单本身不变，另开一栏）；只在要求或交付分叉时冲突；同步来的认可要凭据 |
| 2026-11-19 | 合并 main #2163 发布前 v1 清理后的迁移口径 | 选项 A：随 #2163 一并拍平进干净 v1 基线；选项 B：保留 6→7 迁移段与 dev.8 | 选项 A | 指导、要求认可、Inbox 开放约束、Goals 私有表与同步集合、放置边、上手旅程、接入收据均拍平为干净 v1，零迁移段；PEQ-03 迁移例外清零；登记 `same-version-exceptions.json` 并重生成 `0.1.0` 金样 |
| 2026-11-20 | 第 44 批合后独立复核整改（A1～A4） | A1 三处门禁收紧单独提交；A2 认可层 `replica.ts` + SQLite `CHECK` 双层校验并登记同版例外；A3 全量修复全部 P0/P1/P2（含按需插件 CSS 拆分许可）；A4 定案 §4.5 两项待核 | 全批（A1～A4） | 修复全部 P0/P1/P2，门禁收紧独立提交，插件共享样式净减 141 KB，`0.1.0` 金样补齐 `acceptance` 写入与 `codex.json` 收据，PEQ-11 仍待本人验收 |
