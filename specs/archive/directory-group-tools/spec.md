# 统一目录里的组内操作

> 2026-12-27 归档。**已实现，已通过委托验收**。[#4183](https://github.com/molis-ai/molis-work/pull/4183)、[#4187](https://github.com/molis-ai/molis-work/pull/4187)、[#4188](https://github.com/molis-ai/molis-work/pull/4188) 已交付公共目录和首批两个插件。[#4233](https://github.com/molis-ai/molis-work/pull/4233) 和 [#4234](https://github.com/molis-ai/molis-work/pull/4234) 补齐公共状态与历史消息，Inbox 的搜索和失败恢复随本次归档复验。委托验收结果见 [BL-directory-group-tools-acceptance](../../../docs/qa/2026-12-27/eighth-pass.md)。

一骏已确认工作台整窗样例，首批为 Feed 和 Inbox。两者已通过目录查询提供标题，但 Feed 原来只列每来源五篇，Inbox 只列待办，目录里无法查找或换范围。Feed 在宽屏读正文时还会自画一列。

## 开工前检查

独立片，涉及横向能力和插件体验。按决定 86 的 Mode L 拆成三个顺序 PR，先提交工作台、Host、公开目录合同、SDK 和设计系统，再分别提交 Feed、Inbox 与各自测试。两插件共享同一查询合同，Inbox 的浏览器用例还要同时操作 Feed 验证组间隔离。由同一人集成，无需并行冻结独立的类型包。合入时重点复核工作台词典和 Inbox 浏览器测试的上游变更。

已确认的整窗样例沿用总目录的组、行和正文。控件、条件分发、键盘与输入状态归平台，业务条件和写入仍归插件。沿用现有只读查询、权限和导航入口，不增加存储、后台任务、部署依赖或授权分支。可按插件独立撤下控件，保留原有目录行和自建页面。无安全边界放宽或待拍板事项。

## 约定

- 仍由工作台决定哪些组在前。组名打开整页列表，行打开对象。宽屏阅读保留左侧总目录与右侧正文。目录默认开关、窄屏覆盖与分屏规则不变，收起目录仍能在整页列表完成原有工作。
- 在已有只读目录合同、SDK、Host 和文字目录上新增可选搜索、单选筛选组和新增入口。只向被查插件发送它自己的条件，按组保留输入和选择。清除或重试不改变正文。无结果、读失败和截断分别处理。中文输入中不刷新，过时响应不得覆盖新结果。
- 插件决定可用条件、默认值、匹配、排序和数据权限，提供自己的词条。新增只能导航到本插件界面或唤起本插件已有的自然语言新建入口，不在目录请求里写入。平台无内置插件分支。
- Feed 按来源分组，提供搜索、全部／未读／已保存、来源、时间与排序，新增打开添加来源。Inbox 提供搜索与待处理／已处理／已忽略／全部，新增使用原「说一句就建」。原完整页面仍承载来源管理、批量处理和详情动作。
- 按样例高亮目录里命中的名称。筛选未读时，打开即标为已读的那一篇仍保留阅读位置，未读计数减一。只有在本组原结果内打开、条件未变的对象才向其插件传回 ID。由插件在本次授权查询中决定是否仍返回该行，离开或换条件即失效。
- 不强制接入，不改变插件自建导航、列表和分栏的自由。不迁移其他插件，不动真实 Home。其他插件只盘点实际入口与用途。

## 合入后复查与整改

基于 `61970b5e8a` 复查 #4183、#4187、#4188。按三个独立改动交付。平台一起维护共享目录合同和渲染，Feed 可独立验证，Inbox 接入等平台合同。无需另拆类型包。按 T0 定向复验、T1 合入前检查，留意同期三语词典和 Inbox 浏览器用例的改动。

## 整改验收标准

2026-12-28 依照 [#4549](https://github.com/molis-ai/molis-work/pull/4549) 补验订阅正文时，直接写入的网页搜索消息把 `web_query` 显示成了标签。新消息和刷新已有消息时，网页搜索、工作流交付和其他应用转入的内部来源类型都不自动成为标签。保留明确传入的标签，包括与内部名称相同的文字，其他来源的默认标签保持原状。在写入处统一处理，不回写历史内容。用 `tests/feed-item-tags.test.ts`、`tests/feed-runtime-plugin.test.ts` 及目录内打开消息复核。

- **DGT-01** 平台允许只读结果声明部分可用。能读的行仍可打开，提示重试，不能把已读出的行数当成总数，也不能给出确定空态。重试成功后恢复计数。保持原来的纯列表返回方式。用首页简报等纯列表调用方核对现行标题、顺序和待处理标记。
- **DGT-02** 搜索刷新保留选区及方向，不抢回已移走的焦点。重选同值或重新聚焦搜索不释放正在阅读的结果。多项筛选摘要按当前语言显示。
- **DGT-03** Feed 移除来源时选择保留历史后，目录与整页都能从「其他」找回可读消息，支持搜索、已保存、未读、时间和截断。删除本地历史与归档的内容不再列出。
- **DGT-04** Inbox 目录与整页按相同可见字段查找标题、原因和来源，部分读取失败可恢复。跨状态搜索的浏览器测试同时验证现行操作文字、目标和结果。
- **DGT-05** 订阅和收件箱打开后，正文区直接展示当前插件的完整条目列表，可在本页搜索、切换范围、新增，条目较多时可继续加载。没有条目和筛选后无匹配各有提示。选择条目后正文原位显示详情，返回列表保留条件和位置。宽窗左侧可并排显示全局目录，页面内不再有夹在两者之间的窄目录或未选择提示。收起全局目录、分屏、手机和浮层也可完成查看和操作。
- **DGT-06** 左侧目录保留摘要和各组的工具。点条目直达详情，点组名或“还有 N 条”进入正文完整列表。进入列表时可带上该组的搜索和筛选，不把摘要的数量上限带入正文，也不把其他插件的筛选传进来。

2026-12-27 根据两张整窗截图和正文区截图校正。原来的订阅固定保留消息栏，未选中时正文一直提示选文。平台已有整页列表和详情切换、页头搜索与工具，收件箱已在用，抽取共同的完整目录页组合。两个插件各自维护列表读取、来源、状态和操作。只把从目录进入完整列表所需的条件交给当前插件，不更改目录默认开关、权限、数据或其他插件自建导航的能力。验证两种打开顺序、已读与撤销、来源设置、超过目录摘要的结果、窄屏和批量处理。

本文保留验收和插件盘点，接入合同见插件开发手册。用下方命令复测，另核对页面资源限额和 SDK 样例合同。

## 其他插件的目录盘点

以下保留首批只接入订阅和收件箱时的盘点。后续 20 个原生插件的接入范围、列表与编辑器的关系见[官方插件统一目录](../../official-plugin-directory/spec.md)。

2026-12-27 在 `98dcd7f180` 对照本地 20 个插件复查。Feed 和 Inbox 的目录查询均已声明搜索、筛选和新增，其他组只提供行或自行组织页面。正文完整列表由页面读取，不使用左侧目录的取样上限。

基于 `17135a705d`，沿 `plugins/native` 下 20 个插件的目录查询绑定和页面入口核查。19 个提供全局目录行，只有 Diff 没有绑定。是否保留自己的导航是独立选择。[官方连接器](../../../plugins/official-integrations/catalog/src/index.ts)提供设置面板，[内容包](../../../plugins/content/README.md)只提供声明，未发现它们自建主页面目录。下面只盘点首批之外的 18 个插件，未调整它们的页面。

| 类型 | 插件和入口 | 实际用途 |
| --- | --- | --- |
| 与 Feed 最接近 | [Jelly 的笔记](../../../plugins/native/jelly/src/browser/views.ts) | 宽屏左边可搜笔记，右边编辑。同一批笔记也有[全局目录行](../../../plugins/native/jelly/src/actions.ts)。日历的当天安排栏另有用途。 |
| 自建层级列表 | [Goals](../../../plugins/native/goals/src/page/composition.ts)、[Pages](../../../plugins/native/pages/src/browser/list.ts) | 目标树与列表、看板、画布切换，文档的文件夹展开收起和批量管理。进入单个对象后不常驻第二份列表。 |
| 对象内部导航 | [PPT](../../../plugins/native/ppt/src/browser/workbench.ts)、[Coding](../../../plugins/native/coding/src/page/page-content.ts) | 一份演示文稿内的幻灯片，一次开发任务内的结果与变更文件。全局目录列的是文稿或任务。 |
| 列表与详情 | Cognia、Dataset、Form、Git、Images、Issues、Lingguang、Todo、Workflows | 各自有列表、筛选或编辑操作。未发现与正文常驻并排、重复导航同一批对象的左栏。 |
| 专用工作面 | [Schedule](../../../plugins/native/schedule/src/browser/client.ts)、[Risk](../../../plugins/native/risk/src/browser/views.ts)、[Work Brief](../../../plugins/native/work-brief/src/browser/brief.ts) | 计划表行内展开、风险工作视图和简报版本选择。 |
| 无全局目录行 | [Diff](../../../plugins/native/diff/src/browser/page.ts) | 比较页面的本地内容，无独立全局目录查询。 |

## 验证

用独立 Home 和测试浏览器验证目录开关、搜索、筛选、清除、分组隔离、新增入口、点行阅读、宽窄屏与返回。按[插件开发文档](../../../docs/platform/PLUGIN-DEVELOPMENT.md#optional-controls-on-a-directory-group)检查只提供列表的插件和选择接入的插件。

```sh
pnpm build
node scripts/run-tests.mjs tests/feed-directory-list.test.ts tests/inbox-directory-list.test.ts tests/workbench-directory.test.ts tests/chrome-inner-scroll.test.ts
node scripts/run-tests.mjs tests/plugin-css-tokens.test.mjs tests/plugin-declarative-mounting.test.ts tests/ui-request-client.test.ts
node scripts/run-tests.mjs --test-name-pattern="Feed shows the full directory|Feed opens the complete filtered page|the directory and the page beside it stand|Global search opens the selected source|Directory tools|Feed finds saved history|Opening an unread result|Feed reads the directory|91B-2 Feed: the article|91B-2 Inbox:|the directory is closed until asked|a floating directory leaves just" tests/feed-source-menu-refresh.e2e.test.ts tests/inbox.e2e.test.ts tests/workbench-frame.e2e.test.ts
pnpm health:check && pnpm boundary:check && pnpm lint:ci && pnpm typecheck:tests
```

## 本地验证记录

- 基线 `17135a705d`。全仓构建后，补充未读保留逻辑并重建受影响的包和预装插件。健康、包边界、静态检查、测试类型检查通过。
- 在独立 Home 和测试浏览器验证左侧组内查找、筛选、跨来源打开、未读数更新、清除和两个新增面板。宽屏收起目录后 Feed 保留本地列表，窄屏选中条目后浮层关闭。新增验证到打开面板为止。
- Inbox 详情已有的处理结果依赖文稿服务。只装 Feed、Inbox 的验证项目里，该栏提示服务不可用。加上 Pages 后，原条目能打开，结果接口返回空列表且页面无报错。没有修改这项依赖或把请求失败当成空结果。
- 其他插件以源码盘点为主。未跑全量回归、未发布，未代替本人验收。

## 整改复验

使用临时 Home、内置插件和项目专用测试浏览器验证。三个改动共同基于 `1ff0a01246` 复查，后续同步见各 PR。

- [DGT-01](#整改验收标准)　[公共目录用例](../../../tests/workbench-directory.test.ts)覆盖普通列表、部分结果、截断、重试和恢复。另核对插件样例与公开 schema 的一致性。覆盖 17 个插件的目录用例。首页简报更新文案预期后单独复跑通过。
- [DGT-02](#整改验收标准)　工作台与 Feed 的六个浏览器场景通过。确认反向选区可直接替换，重选未读时计数和当前行各自正确，1440 宽屏和 390 窄屏保持原阅读方式。另核对中英日多条件列表和带标点的来源名。
- [DGT-03](#整改验收标准)　[Feed 的存储用例](https://github.com/molis-ai/molis-work/blob/c5f9962acce148d077f39f99955af7c2b703f09b/tests/feed-directory-list.test.ts)覆盖保留与删除、归档、搜索、已保存、未读和 61 条跨来源结果截断。[浏览器走查](https://github.com/molis-ai/molis-work/blob/c5f9962acce148d077f39f99955af7c2b703f09b/tests/feed-source-menu-refresh.e2e.test.ts#L652)验证移除来源后可从整页和目录找到同一条已保存的消息。
- [DGT-04](#整改验收标准)　[Inbox 目录](../../../tests/inbox-directory-list.test.ts)核对分页失败与恢复，四个状态均有用例。[Inbox 整页](../../../tests/inbox.e2e.test.ts)三项通过，包括两个入口按来源和加入原因筛选、打开已处理条目、操作和撤销。

以上为受影响路径的定向验证。平台及叠加 Inbox 的初轮 T1 因本机时长限制未跑完。Feed 初轮 T1 有两处范围外失败，角色输入框随主线同步后复验通过，另有 Todo 的公开常量清单（RAC-823）尚未对齐。各分支的健康、规格引用、包边界、静态、密钥和测试类型检查通过。独立复核覆盖 25 条不同路径。本人试用单独记录。
