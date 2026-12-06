# UI Platform

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../../AGENTS.md)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：全员插件 UI 100% 统一为按需懒加载 `srcdoc` iframe（无限分屏仅挂可见 N 格，`A2`，废除 `pageClient`）。插件页面可按需预留框区，只有进入可见范围的框区才挂载。Tab/图标/深链/侧栏 100% 改由运行期动态目录与 `S01..S22` Opt-In Manifest 驱动，单一声明式项目首页（`D6-03`）与统一聊天底座（`D6-04`）接入单条 leader-elected 复用 SSE（`B-09`），组件板 `/__ui/catalog` 仅限开发态并从生产构建剥离（`BLIND-27`）。
> 本文中涉及旧 `plugin-styles` 硬拦、静态插件表的旧述仅为过渡期现役记录，将于 `113-2`～`113-8` 随代码同步更新。

## 1. 分工

- `apps/workbench`：产品 Shell、导航、页面装配和 Host Client。
- `packages/ui-host`：UI Contribution、Slot、Embed、隔离、权限桥接和生命周期。
- `packages/design-system`：token、基础组件、图标、可访问性、主题和视觉基线。
- Native/Integration Plugin UI：实际产品页面、Inspector、设置和嵌入内容。

Workbench 不直接访问 SQLite、Module implementation、Node-only API 或 Tauri command；用户操作转换为强类型 Capability 调用。

## 2. 控件原语

状态环的 21 个家族由 contracts 的 UI 合同提供，SDK 消费同一份取值。页面读对象主人给的状态与家族。现行表见[平台词表](STATE-VOCABULARY.md#状态环家族)。

产品控件、色板、图标、字体的用法和文件表在 [`packages/design-system/README.md`](../../packages/design-system/README.md)。视觉规范是 [`DESIGN.md`](../../DESIGN.md) 的 Soft Workbench：雾蓝桌面上一张连续白色工作面，墨蓝主操作，雾蓝焦点与链接，字重 400/500/600，动效约 130/250/420ms。开发预览组件板是 `/__ui/catalog`（真实底栏标本在 `/__ui/catalog/bar`）。改共享控件、状态或微动效**要**对照这块板；达标标本**要**补进 Catalog。不准把系统下拉、系统色盘、系统确认框当产品控件。动效、图标色是切片内工作。过程说明见 [CLI 与开发](../cli-and-development.md#前端与控件板) 与 [ui-craft-floor](../../specs/ui-craft-floor/spec.md)。

合同是 HTML Slot：部件由 Plugin SDK 公开，插件从 `@molis-ai/molis-work-plugin-sdk/ui` 导入 `render*` / `icon`（宿主一侧同样直接取它，design-system 不转出），产出 `mw-*` + `data-slot`。不迁 React，不另起 class 填充。颜色、圆角、高度和时长只取共享 token（值只在 `packages/design-system/resources/` 的基线文件里，`palette.ts` 把它们写成 CSS），不写 hex、不用 `!important` 或按插件覆盖去压前面的层。壳层选中走 `--nav-*`；墨蓝 `--action` 只给主操作和选中的选项；雾蓝 `--accent`（`--blue*` / `--focus` 的实际值）给焦点、链接和进行中；插件没有身份色。

### 全局导航

项目首页是每人一份的块排法（第 113 批首页第一刀）：页面自己的块（开头几句、自你上次来、大纲、下一步）、每个插件一块（默认隐藏）、本人写的文字块。顶部「调整」里排顺序、隐藏或显示、换行或卡片、定先显示几条、加文字，改了立即生效，有撤销与「恢复默认」；排法存在项目库、每人一行，经 `surfaces.home-layout.*@1` 读写，只同步到本人自己的设备。

没有全局左侧栏。全局入口只有一处：窗口底部的常驻栏——左侧 Dock 菜单与 Dock（项目首页 + 用户选定常驻的插件），中间统一对话栏（Assistant 输入胶囊，前面是插件切换器，⌘K 搜索也从这里开），右侧 Shelf / 灵光、讨论和项目按钮。插件贡献的 `navigator` Slot id 不变，含义是「出现在插件切换器、可被放进 Dock 的入口」；`island` 是底栏右侧的个人常驻入口。插件自己的目录（`workbench.directory`）是工作面里的一列，不是第二套全局导航。

### 底栏与统一输入（页面全局）

统一输入程序（`/assets/molis-work-composer.js`，`window.molisComposer`）与底栏只在一个文档内交接，靠四个页面全局；它们由工作台自己的脚本设置和调用，不是给插件用的合同（框架页面经 `postMessage` 只拿自己那一个收件人的信息）：

- `molisBarReceivers`（`apps/workbench/src/browser/plugin-frame/composer-parent.ts`）：挂了 AI 输入框、又在可见窗格里登记成底栏收件人的框架页面集合；`front()` 给出焦点窗格里那一个（没有就是号助理的），`column()` 给出页面对话栏的位置，底栏据此把输入框放到它的宽度上。
- `molisBarReceiverChanged`（同文件）：收件人集合或前台页面变了时由框架桥叫一次，底栏据此换手（谁拥有输入框、要不要重挂）。
- `molisWorkBarPlace`（`apps/workbench/src/browser/work-line-layout.ts`）：让线重新量列宽并安放输入框；窗格焦点/尺寸、收件人的对话栏、窗口缩放变化时调用。
- 工作台启动、外壳画完之后由同一模块先排一次；原来的 `bar-column.ts`、`molisWorkBarColumn` 与 `data-bar-placing` 已随第 32 批删除，输入框在第一次排好前不再按旧列画出。

## 3. 嵌入

### 插件页面隔离与公共服务（SYS-15，迁移中）

已迁移的插件客户端在不透明来源的 `sandbox="allow-scripts allow-forms"` iframe 中运行；表单由页面 JavaScript 处理，CSP 的 `form-action 'none'` 拒绝原生表单导航，`connect-src 'none'` 拒绝直接网络连接。可信外壳持有控制令牌、页面授权和 MessageChannel，子页面不能读父 DOM、原生 IPC 或其他插件页面。页面授权绑定实际激活、安装、项目与 actor，生命周期由 Host 撤销。当前迁移范围及未完成页面见 [系统修复 spec](../../specs/archive/system-review-fixes/spec.md)。

客户端的 `host` 提供同一组受限服务（类型在 contracts 的 `platform/ui`，SDK 重导出）：`invokeAction(reference,input)` 调用自身或别家的动作，服务端使用实际定义、统一权限服务的判断与 audience；`messages.send/listen` 承接已登记的主区与侧栏上下文消息；`download`、`printDocument`、`loadMedia` 负责导出、无脚本打印与经授权读取的图片/PDF；`terminal.send/listen` 只连接本安装、本项目在服务端创建的终端，返回事件确认结果，不能提交启动命令。直接读父窗口、拼接控制头、任意 URL 代理与从页面传入可信身份都不属于公共服务。

`host.reviews.show` 在页面占位处显示宿主审查区；只回传尺寸和决定完成通知，正文、回执与决策入口留在宿主，批准经过真实宿主确认。

`host.returns`（`UiPageReturns`，[草稿与返回](../../specs/draft-and-return/spec.md)）让被缺模型挡住的页面去设置、配好再回来：`go({ kind: "model" }, carry)` 在原处打开模型设置并开一张回程，`arrived()` 给刷新、重建后的页面认领。页面只给需要和只含名字的 `carry`（草稿键、步骤、对象 id），来处由框架宿主（`apps/workbench/src/browser/plugin-frame/returns.ts`）按自己的授权与可信 DOM 写；回程只存在这个标签页的 `sessionStorage`，唯一写入方是外层文档的 `settings-return`（`apps/workbench/src/browser/settings-return.ts`），由它读回需要、在设置顶上画返回条、关覆盖层回到原处，并经 `molis-work:return-claim`／`return-settled` 把结果交给来处，只交一次。普通的设置链接、助理的「继续接入」、原处连接卡的「还不能一键连接」也开回程，前者只把人带回来、不交结果。规则见 `S-return-trip-source`、`S-return-trip-destination`、`S-return-trip-delivery`。

被插入内容的 Plugin 必须显式开放 Slot，声明接受的 Contribution Contract。贡献方声明自己提供的 view/command 与权限；UI Host 决定是否装载、放在哪里、何时销毁，并隔离错误和权限。

不允许：

- 直接传内部组件实例或 Store handle；
- 通过 Artifact 假装页面 RPC；
- Plugin 修改宿主导航/页面而没有 Slot Contract；
- 页面组合字段反写成新的中央事实。

### 页面里的事件与状态归属

工作台是一页：外壳、插件界面和几个 iframe。目标规则是：模块之间不传内部对象（上一节），页面内的状态变化用 DOM `CustomEvent` 宣布、请别的模块改状态也用它。这条通道的词汇登记在一份合同里：[`packages/contracts/src/platform/dom-events.ts`](../../packages/contracts/src/platform/dom-events.ts)（子路径 `@molis-ai/molis-work-contracts/platform/dom-events`）。登记只覆盖这一条通道，页面今天也不是处处守着这条规则；差距写在本节末的「现状与例外」里，不要把规则读成现状。

- **事件**（`DOM_EVENTS`，按名字排序）：名字、种类、主人、发在哪里、载荷、含义。种类只有两种：`announcement`（主人报告自己状态的变化或自己做的决定，主人发、别人听）和 `request`（别人请主人去改它的状态，主人听、别人发；一个界面把自己的情况报给持有共同状态的主人，也是 `request`，如 `molis:surface-focus`、`molis:assistant-surface-changed`）。发在哪里是 `window`、`document` 或某个元素（`bubbles` 说明它是否冒泡）；`window` 上的监听器听不到发在 `document` 上的、不冒泡的事件，两个模块对不上多半就是这一条。带 `cancelable` 的事件（登记里现在六个：请求 `molis:side-open`、`molis:context-panel-open`、`molis-work:open-settings-path`、`molis-work:open-settings-section`、`molis-work:settings-reread`，公告 `molis:assistant-context-action-chosen`）由接住它的一方调用 `preventDefault()`，发的一方读结果决定要不要另想办法。
- **页面状态的主人**（`PAGE_STATE_OWNERS`）：持有一块页面状态的客户端模块和它持有什么。工作台客户端由许多片段文件拼成一个程序，所以一个主人可以是几个文件。目标规则：一块状态一个主人，别的模块不去改它的内部变量，只发 request、听 announcement。主人这一侧要守住：announcement 从它的文件里发出、request 在它的文件里被听到；别的模块不绕过去。登记的范围是「别的模块要通过事件看到或请它改」的状态；模块内部的变量和存储键都不在其中（`state` 的描述里提到某个存储键，只是说明主人持有什么，那个键本身没有登记）。
- **前缀**（`DOM_EVENT_PREFIXES`）：平台自己的前缀现在有两种写法（`molis-work:`、`molis:`）。合成一种是后续单独的改动；在那之前，平台事件的名字必须落在列表里的某个前缀上。插件主人另用 `molis-<owner>-`，判定见 `dom-events.ts`：同一张 `PAGE_STATE_OWNERS` 表中，该主人的 `files` 全部属于同一个 `plugins/<组>/<目录>/` 包；跨插件与平台、或跨两个插件包的主人必须拆开登记。事件登记的 `owner` 须等于最长完整前缀中的 `<owner>`（`molis:shelf-notice` 的主人是 `shelf`）。平台主人不能用该通用前缀，平台表不再给某个插件开专用前缀（ac-artifacts A4，PG-096）；前缀和登记的主人要对得上。

加一个事件：在 `DOM_EVENTS` 里按名字顺序加一条，与发它的代码在同一个改动里；浏览器代码里把名字写成字符串字面量，不拼接、不放进变量（浏览器程序是模板字符串，不能 import 这份合同，评审时要能从源码直接读到名字）。在 PR 里说明新事件对插件和调用方意味着什么。

原先核对这份登记的门禁（`scripts/gates/dom-events.mjs` 与 `tests/dom-events-contract.test.ts`）已随 `113-2` 退役（决定 70），登记规则照旧，作者自查、评审时看：不创建没登记的 `CustomEvent`（或带页面前缀的 `Event`）；名字要能直接读出；不监听带页面前缀却没登记的名字（拼错的监听器永远听不到）；登记了的事件要有代码发或听，删了事件就删条目；主人持有它名下的事件；条目不重复、按名字排序。下面「现状与例外」里的死路与例外照旧记录，新发现的同样补进来。

#### 现状与例外

登记只覆盖 DOM `CustomEvent`。页面里还有下面这些通道，没有登记：

- 外壳与 iframe 之间的 `postMessage`（`type` 如 `workbench-surface-focus`、`molis:side-open`、`molis:im-visibility`）；
- `data-assistant-context` 属性：界面把自己的对象写在属性里，情境动作从那里读（属性值的形状是 `services/assistant` 合同里的 `AssistantSurfaceContext`）；
- 传给插件客户端脚本的 `host` 对象（`translate`、`mountPluginClient` 等宿主能力）；
- 存储键（`localStorage` 等）和浏览器自己的事件；
- 跨标签页的 `BroadcastChannel`：目前只有一条，名字 `molis-work:model-ready`，由模型设置脚本（`apps/workbench/src/scripts/settings-models.ts`）在第一个能用的模型出现时发，开始使用页（`apps/workbench/src/scripts/context-onboarding.ts`）收；它是同名页面事件 `molis-work:model-ready` 的跨标签延伸，说明记在那个事件的登记项里。

工作台客户端的片段文件共用一个函数作用域，片段之间可以直接读变量、直接调函数，绕过事件。把登记和代码对照后，已知没有守住「别的模块不碰主人的状态」的有两处（文件都在 `apps/workbench/src/scripts/client/`）。它们不是批准的例外，是待清的差距，清的时候把状态收进主人的文件、改成发 request 或听 announcement：

- `navigation-surfaces`（原 `navigation-feed`，07-1 改名）：选中的 Feed 任务 `selectedFeedTask` 声明在 `bootstrap.ts`，读它的有 `documents-state.ts`；`setFeedTask` 定义在 `navigation-surfaces.ts`，却被 `events-primary.ts`、`events-secondary.ts` 直接调用，`events-primary.ts` 还直接给 `selectedFeedTask` 赋值，`tab-workspace.ts` 拿到的也是这个函数。
- 选中记录 `selected` 声明在 `bootstrap.ts`，`documents-state.ts`、`editing-graph.ts` 直接读它，`immersive-navigation.ts` 经 `getSelected` 回调读它。

其余的主人没有逐一核对过：登记写的是谁应该持有，不是已经证明只有它碰。

下面一条登记为公告、却有主人以外的文件在发。它同样是待清的差距，不是批准的例外；清的时候改成经主人发，或者改登记的种类：

- `molis-work:select-item`（主人 `tab-workspace`）：`apps/workbench/src/judgment-rules/client-events.ts`（判断规则页，`client.ts` 的一部分）在自己的行被点击、或地址指定了某条规则时，给自己的界面根发它；`apps/workbench/src/scripts/client/deferred-plugin-client.ts` 在按需装载的界面装好之后，把先前被它截住的那一次补发出去。前者不是工作台在宣布「打开了某项」，后者是重放，都不是主人的决定。

（`molis:surface-focus` 登记为 `request`，不是公告：发它的是各个界面，听它的是主人 `context-actions`。主人自己在 `context-actions.ts` 里也发它，那是替只声明了对象、不自己上报焦点的界面，按人的文字选区代发。）

（情境浮条的三个事件，主人是 `context-toolbar`（设计系统的页面程序）：`molis:context-tools` 与 `molis:context-panel-open` 是 `request`，发的是拥有内容的插件，听的是浮条；`molis:context-tool-invoke` 是公告，浮条在插件发布工具的那个元素上发，插件自己执行。工作台已经采用它，Pages 是第一个真实的发送方；组件板的示范是另一个。`molis:context-panel-open` 带 `cancelable`：浮条接住了（有这个情境的浮条在）就 `preventDefault()`，没接住时插件自己把表单放在原处。）

## 4. 迁移

Goals 的结构提案（新建 Goal 与关系）与最近结果是 Goals Native Plugin 的正式 Contribution，Workbench 经 UiHost 挂载。`decision-groups.ts` / `decision-results.ts` 归 Goals Plugin（Workbench 里曾经把它们拼成独立「决定中心」页的 `decision-center.ts` 与 `/decisions` 页已随 2026-10-08 的死代码批删除；「最近处理结果」贡献仍在 Goals 注册，暂时没有挂载点）。客户端确认/退回归 `proposal-client.ts`，Workbench 保留跨 Feed/Goal 的刷新、receipt 和共享状态。提案 CSS 在原层叠位置与 media query 内插入，多语言文案按现行每主人 `locales/{zh,en,ja}.json` 词包提供（见第 5 节）。调用清单与 209 项验收见 `specs/molis-work-architecture-reorganization/dd2-caller-audit.md` 和 `dd2-validation.md`（当时的验收记录）。

旧 `src/web/render.ts` 已删除，职责归 Workbench Shell、Design System、UI Host 和 Native Plugin UI；各产品内容由各 Native Plugin 提供。GW5 的 Goals 页面、交互、route descriptor 和就近文案已完成工程验收；Workbench 仅装配，GW4 的写入口边界保持不变。Cutover 已将跨 Decision/Feed 的具名 UI 组合归 Workbench，Native Goals 持有对应 Contribution，旧 renderer caller 清零。

### AP3 当前实现

- `apps/workbench` 已拥有稳定 HTML 文档 Shell 和 `workbench.directory`、`workbench.main`、`workbench.overlay`、`workbench.settings`、`workbench.side` 五个命名 Slot；插件视图按 Manifest 的 `navigator`、`stage`、`settings`、`island`、`side` 声明位置。`settings-page` contribution 只能挂到 `workbench.settings`，由全局设置目录列出；插件工作台仍走 directory/main/overlay。
  - 设置分类只有一张表（`apps/workbench/src/settings-sections.ts`）：宿主分类有固定 order（10–90），插件设置页按 Manifest 里 `settings` view 的 `order` 插入，并跟随它前面那个宿主分类的分组；不写 order（默认 100）的进「插件」组。宿主不按插件名排位置。
  - 一个插件在插件切换列表里归哪一组、在目标材料里能新建什么、在项目首页给什么起点、设置页用什么图标，由它的声明决定（W5-06 第 2b 片，2026-10-23；第 44 批起新建与起点改读动作的创建入口）：`navigator`/`island` 视图的 `group`，`settings` 视图的 `icon`，动作上 `accepts: []` 的内容站空白入口与带 `start` 的创建入口，都可选。宿主只管组名与组的顺序（`immersive-shell.ts` 的 `RAIL_GROUP_LABELS`，顺序是合同的 `UI_VIEW_GROUPS`）；没写分组的在「更多」，没写图标的设置页用 `settings`，没有空白入口或起点的插件不出现在新建和首页起点里。工作台经 `plugin-catalog.ts` 的 `creatableKinds`、`homeStarts` 读，校验与拒绝在插件 SDK（`view-placement-declarations.ts`）。写法见 `skills/molis-plugin-dev/ui.md`。
  - 页面由项目里运行的插件渲染、又要作为设置页出现时，插件把工作台页面声明为 `stage` view（不进导航），在渲染出的根元素上标 `data-settings-page="<设置分类 id>"`，再另外声明一个 `settings` view；工作台的设置覆盖层会直接挂载这块已绑定的页面，独立设置页则由宿主转回带项目的工作台（`/projects/<id>/?settings=<id>`）。目前没有插件这样用：「角色」原来是这个例子，现在是宿主自己的一节设置（`settings-sections.ts` 的 `HOST_SECTIONS`，`order: 35`），页面由 `apps/workbench/src/characters/ui.ts` 渲染，根元素同样标 `data-settings-page="characters"`；Characters 不再是插件（CHR-1，2026-10-22）。
- `packages/ui-host` 在 mount 时校验 contribution、surface、目标 Slot 与 format；Plugin 不能向未声明或不兼容的 Slot 插入内容。
- Feed Native Plugin 已按 surface 显式声明可装载位置，Workbench 通过 UI Host mount，不直接调用 Plugin renderer。
- `packages/design-system` 已接管主题、密度、browser bootstrap 和分层视觉样式；旧 `src/web/visual-foundation.ts` 已删除。
- Workbench 浏览器 CSS/JS 按样式层和客户端职责拆分；旧的英文 compatibility catalog 与 `src/en.ts` 已随第 16 批三语/N 语种词包架构彻底移除，现行平台与各插件均由各自 `locales/<语言>.json` 词包提供文字（见第 5 节）。
- AP3 只迁 Shell/UI 平台职责，不替 AR3、EX4、WK3、AP4 或已接受的 GW5 搬产品页面。Cutover 已完成其余 owner 迁移，旧 `src/web/render.ts` 已 retired。

GW5 已提供全部 Goals contribution、专属客户端、集合/导航投影与 route descriptor，包括项目工作规则页面。Workbench 接管 full/refresh page、read/page/fragment 与 Planning 请求装配，共享刷新和跨 owner 状态仍在 Host。Module 保有事实和权限规则，Artifact/Companion/Decision HTML 由各自 owner 显式输入。175 项串行回归及边界/caller 对账见 `specs/molis-work-architecture-reorganization/gw5-validation.md`；不替代最终全产品 E2E。

### FD4 参考实现

- `packages/ui-host` 已有真实 Contribution registry 和 surface render，不再只是目录占位。
- `apps/workbench` 是 composition root，注册 `io.molis.work.native.feed.ui.v1`；它不读取 Feed Store。
- `plugins/native/feed` 声明 Feed 页面、Source 页面、overlays 和 detail Slot。Goal 决定仍由 Goals owner 生成，再通过 `detail_slot_html` 挂入 Feed 声明的详情位置。
- 旧 `src/web/feed-native-plugin-ui.ts` 已随根 `src/` 删除；Feed UI model 由 Feed 自己的 `plugins/native/feed/src/stage-ui.ts` 从 stage 读取结果建（`buildFeedStageUiModel` / `buildFeedReaderUiModel`），图标、i18n、安全链接和富文本仍由 Host primitives 提供。

Planning contribution 通过显式 renderPage 原语使用原设置页外框，不复制全局导航。根 HTTP host 经 Workbench 调用 Plugin 的页面 matcher，仍自己负责 GET/控制权限、项目解析、读取与响应。Plugin 不导入根 Web view 或 Store；方法组合由公开 Goals Module 产出。

### 原生客户端生命周期

UI Host 的 `UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT` 由 Workbench 或独立页面实例化，提供 `mountPluginClient(root)`。它拥有挂载去重、文档/祖先 hidden 变化、卸载取消与资源清理；不拥有插件状态。Images、Coding 及子面板、Git 伴随面板和独立 Diff、Host 审查视图、Builder 两套界面、Shelf 及结果面板已接入，Pages 与灵光在离开时收回空白项这一处也用它（`whenVisible` 与 `own`）。同源 iframe 还观察父页面的隐藏与移除。API、隐藏/卸载差异及异步响应检查见 [UI Host README](../../packages/ui-host/README.md#浏览器生命周期)。浏览器回归覆盖真实请求中止、SSE 断开重连、隐藏轮询停止及同一 DOM 重新挂载。

Visible tabs of a Home session elect one reader for `GET /api/events`. Each SSE ID contains the Host startup UUID and its sequence. A restarted Host or expired replay window sends `reset`. The project chooser and project pages resume from their rendered cursors. A follower checks its first live frame against the startup UUID in its document. The shell forwards matching notifications to registered `host.onRefresh` handlers and queues a hidden view’s work until it becomes visible. Git and Schedule keep pending changes while an edit or review is active. Fixed artifacts retain their selected version. The same stream carries the shell's own Home-wide state as `platform` frames that name only a topic (`appearance`, `sync`, `connections`); the appearance, the sync indicator and the connection card reread through their own authorized reads on that word, on `reset` and after a reconnect, and none of them polls or opens a stream of its own (B-09, B-12).

A running installation publishes changes with `services.ui.invalidate(target)`. Its UUID and partition come from the activation. Commands use their declared invalidations, with `self` as the default. The publisher can address a view or an aggregate directly. Empty subjects or metadata exceeding 16 KiB cause a whole-topic refresh in the same partition. For a bounded list, the Host sends verified objects together and sends a whole-topic hint if any object cannot be read. A page showing a deleted object can then reread through its grant. Each receiver checks its authority at delivery. A stopped activation cannot notify current pages.

### 浏览器请求

页面向宿主发请求只有一个助手：ui-host 的 `UI_REQUEST_CLIENT_SCRIPT`（`packages/ui-host/src/request-client.ts`），每页装一次，挂成 `globalThis.molisWorkRequest`；类型在合同 `@molis-ai/molis-work-contracts/platform/ui`（`UiRequest`）。插件客户端从 W5-04 起经宿主给的 `host.request` 用同一个，不再各写 `fetch` 包装。规则：

- **只发本页同源。** 地址先按页面的 origin 解析再检查，发出去的就是检查过的那一个；别的源、别的端口、协议相对地址、`data:` 和 `javascript:` 一律以 `ui_host.cross_origin` 拒绝，一次请求也不发（安全不变量 S-03 的浏览器一侧）。
- **头由助手定。** 变更带控制令牌、一次性键和 JSON 类型，读取什么都不带；调用方的 `headers` 盖不掉这三个。同一件事要重发时给同一个 `key`（宿主据此不重复执行），不给就每次新生成。每个请求都是 `cache: "no-store"`。
- **不自动重试。** 失败、没有回答都只发一次，要不要再试由人决定。
- **失败是带字段的 `Error`**（不是子类）：`message`、`code`（服务端的码；浏览器自己判定的以 `ui_host.` 开头）、`status`（没有回答是 0）、`callId`、`body`（原始回答）。错误体只认 `{ error, code?, call_id? }` 这一种形状。
- **没有回答时不显示浏览器英文原话。** 读取报 `ui_host.unreachable`「连不上 Molis Work 服务，请稍后重试」；写入报 `ui_host.outcome_unknown`「不知道这次操作有没有完成，请刷新后核对」，页面保留已填内容、不替人重发。已有自己重发设计的界面（助理输入框用同一 `request_id`、Goal 表单复用键）保持原样。
- **诊断编号只在查得到时出现。** 助手只读错误体里的 `call_id`，不读响应头；宿主只在这次调用在调用记录里留下了行时才往错误体写它，所以界面上出现的编号，在「设置 › 诊断」里一定查得到。管理类写入和入口的安全拒绝不进调用记录，没有编号。`show(目标, 错误, 兜底)` 把消息写进错误区域，有编号时加一个「诊断编号 xxxxxxxx」按钮（点一下复制完整编号）；`toast(...)` 是同样的错误吐司，带编号的停约 8 秒，指着或聚焦时不消失；吐司上换了新消息，旧按钮连同它的焦点就算没了，不等浏览器报「失去焦点」（有的浏览器引擎在聚焦的节点被删时不报）。
- **谁拥有什么。** 键、头、错误形状、编号按钮归助手；错误文案、放在页面哪里、要不要保留输入仍归各界面。
- **插件的页面代码不自己发请求。** `plugins/native/*/src` 里的 TypeScript 不调 `fetch`、`XMLHttpRequest`、`EventSource`、`sendBeacon`（代码里或送进页面的字符串里都不行），只用助手；只有插件创作台（平台能力，页面代码在 `horizontal/plugin-studio`）绕过。`tests/plugin-client-request.test.ts` 静态扫这些写法，绕过名单 `BYPASSED` 里的插件一旦不再自己发请求就必须从名单删掉；它不覆盖 `.js`、别名调用（`const f = fetch`）、`WebSocket` 和动态 `import()`，是所列写法的回归检查，不是网络路径的安全边界。

`molisWorkControlHeaders()` 留着，是同一助手只给头的入口，供还没迁的调用方使用（删除条件见 [UI Host README](../../packages/ui-host/README.md#浏览器请求)）。进度：W3-10-1a 把助手装到不进 `/assets/` 的内联页面（设置、项目设置、引导、新建项目旅程、选择页、侧栏独立页、创作台页）；W3-10-1b 让工作台主程序（`/assets/molis-work-workbench.js`）以助手开头，所以挂进工作台的页面（设置里的各页、侧栏）不用自带，并先迁了设置一组（模型、提示词、助理、记忆、诊断、常驻服务、项目与项目说明、Runtime 接入预览）、侧栏（含浏览器与文件）、设置目录、后台任务和插件通知；工作台的其余请求（导航、Feed、插件挂载、助理底栏、放置、搜索，W3-10-2～4）和插件客户端（W5-04）还在用各自的包装。挂进工作台的页面里的「诊断编号」按钮只有一个复制入口（`data-molis-call-id`，助手的点击处理），不再另挂 `data-copy-value`。

隔离视图另可调用 `host.confirm(message)`、`host.prompt(message, initial)` 和 `host.copyText(text)`：前两者是当前视图内可取消的异步组件对话框，后者只在真实用户操作后复制文字，不提供系统剪贴板读取。

页面手里有一个插件包、想请用户装到这里时，调用 `host.packageInstall(place, { bundle }, { signal })`：外壳在 `place` 所在位置画安装单（一屏：包名与版本、发布者、装到哪里、它要的全部权限（安装即授权，没有逐项开关）；不收密钥，密钥只在连接卡片里填，S-57），预览、用户的选择和每一次写入都在外壳与 Host 里完成，页面的脚本读不到也按不到。页面只拿到结果：`installed`（插件编号与版本）、`cancelled` 或 `failed`（拒绝的错误码）。Host 像对待设置里导入的包一样核对清单和资源；装什么、要什么权限只看包本身。合同在 `@molis-ai/molis-work-contracts/platform/ui` 的 `UiPackageInstallTarget` 与 `UiPackageInstallOutcome`，边界见 `docs/system/security-invariants/S-package-install-sheet.md`。插件创作台发布后的「安装」页签就是这样装的，没有自己的安装、升级或卸载界面；停用、启用、卸载在「设置」的「插件」里。模型设置更新的通知由外壳传给各视图，再由插件按自身权限重读状态。

页面终端有两样平台件，都在 `dist/web/pty-client.js`（`apps/workbench/src/terminal-client.ts`）：`molisTerminalRenderer` 画一个面板的屏幕（xterm、键盘、回放、主题、尺寸），`molisPageTerminal` 是页面拿到的通道。插件框架里的页面由框架经父页的受限通道给；工作台自己画的页面（Characters 的执行记录等）由 `terminal/page-terminal.ts` 的 `createPageTerminal` 在外壳自己的 `/pty` 通道上给出同一个 `UiPageTerminal`。页面只能 `attach` / `write` / `resize` / `kill` 后端已经建好的面板：通道在入口处拒绝别的命令（`spawn`、认证、缺 `panelId`、空命令），并按字段重建消息，页面不能起进程，也带不出额外字段；框架里已有 `molisPageTerminal` 时不覆盖（`tests/page-terminal.test.ts`）。终端客户端随各自的客户端包发，工作台的终端入口与 `terminal/` 不 import 任何插件包、不含插件 id；按对象开的工作终端这一层已按决定 77 删除，人用的工作终端入口以后在个人助理里（`117-10`）。

隔离页面的 `host.terminal.mount(element, { panelId, onEvent })` 按需加载平台已有终端资源。返回的视图提供 `focus()`、`fit()` 和 `dispose()`；卸载视图不停止已接受的进程，停止须显式发送 `kill`。共享滚动、流式文字与复制反馈在子页面中初始化；`navigator.clipboard.writeText` 也接到同一受限复制通道，宿主仍检查真实用户激活，不提供剪贴板读取。

服务端投影的页面使用 `host.view.readDocument(): Promise<string>` 获取自己当前贡献的 HTML。宿主固定读取页面来源，提取该贡献的惰性内容，并在读取前后验证页面授权；页面不能请求其他贡献或宿主整页。普通业务变更仍走自身声明的动作或路由。`readDocument({ input })` 可传当前贡献 Manifest 的 `stage_data.input` / `page_routes` 声明的字符串参数，供 owner 分页和筛选；未声明、重复、过长参数或身份覆盖均拒绝。对象读取可以同时传 `object` 和 `input`，对象身份固定取路径；前后仍复核同一个页面与运行 owner，取消或失效后不交回结果。

页面要在自己的布局里展示另一个已启用插件的对象，使用 `host.view.embed(element, { surface, itemId, title? })`，得到 `ready` 与 `dispose()`。它只提交对象身份和区域坐标；宿主在该区域显示同项目的独立页面，内容 DOM、页面凭据和任意地址均不交给调用插件。区域受父页边界裁切，隐藏随父页隐藏，移除占位元素或关闭父页即释放；创建时复核父页授权，目标交互继续由目标页自己的授权处理。

`host.workspaces.add(path)` 在宿主显示插件、项目与路径，真实确认后关联到当前项目（默认可读写）；`host.workspaces.setReadWrite(id)` 在宿主显示插件、项目与这个文件夹的名字（宿主自己读，不用页面给的），真实确认后把当前项目已有的这个文件夹改成可读写，用在「这个目录设为只读」（`projects.directory_read_only`）拒绝旁的「改成可读写」按钮上。宿主按确认框读到的目录版本提交（`setReadWrite` 与 `readInstructions` 都是）：人点确认前目录在别处改过，就以 409 和一句提示拒绝、什么都不改，页面再调一次即按最新目录重新问。页面看哪个目录是页面自己的状态，项目不再记浏览目录，没有 `select`（[shared-sources-and-surfaces](../../specs/shared-sources-and-surfaces/spec.md) §3）。页面须有 `workspace:read`，不能通过普通请求伪造确认、项目或通用设置权限；隐藏取消尚未完成的关联或设置。

页面收尾用 `host.view.onClosing({ reference, input })` 在页面活跃时登记，`null` 取消登记。宿主离开文档时以 keepalive 发送一次，先取消该页普通在途请求，再在同一激活、项目和权限下运行它自己声明的动作，最后撤销页面；消费别的插件动作不能登记为收尾。空白新建项使用原有带版本约束的撤销动作，任何待保存或非空输入都会取消登记。keepalive 仅保持浏览器传输，不延长撤权或项目删除后的写权限。

## 5. 界面文字、语言与外观

插件与平台界面的文案写作准则（假定用户无 AI 背景、五条校准标尺：温和友好、克制不聒噪、精准、中性、克制信息暴露，中/英/日三语规范与黑话转译表）及 SDK 写法统一见 [界面文字、语言与外观](../../skills/molis-plugin-dev/text-and-appearance.md)，术语以 [GLOSSARY](../system/GLOSSARY.md) 为准；[字体、皮肤与语言设计稿](../../specs/font-and-skin-system/a-section-contract.md)第 5、8 节说明合同。

**N 语种与文字归属生产者。** 工作台的语言目录由 [`languages.json`](../../apps/workbench/resources/languages.json) 驱动（并行支持简体中文 `zh`、英文 `en`、日语 `ja`，面向 N 语种扩展；严禁在壳层、组件或插件中写二元 `zh`/`en` 分支）。内置插件、开发插件与从包安装的插件各从自己的 `ui.locales` 和实际包文件取词；日期/数字格式化与文档语言统一经 SDK `format` / `dateArg` / `numberArg` / `dateTimeLocale()` 与 `htmlLang()`，不写死区域字符串或 `<html lang="zh-CN">`。SDK `t` 读当前作用域，`say` 读生产者的明确引用；存盘与异步通知一律使用 `OwnedTextRef`；宿主渲染时按准确的 Home、项目、激活或获准安装选择读表。失效或找不到键时显示规定的后备，不尝试同名的另一个安装。公共词与出口报错由平台投影为 `common.*` / `common.error.*`。

**页面、后台与报错各有统一边界。** 同源父文档按原页面证明一次批取所需的语言包（含按需加载的 `locales/scene/`）；Host 按实际获准挂载求交。沙箱 frame 不请求网络：由原始 srcdoc 一次握手领端口，在它的挂载生存期内收到必要词包和已有公共资源。后台工作开始时从自己的 Home 读取最近使用的语言；结束的页面不能给迟到的动作延续供语言。给模型的语言在轮次开始时经 `reply-language/<lang>.md`（含 `zh` / `en` / `ja`）冻结，本轮明确指定的语言优先。业务与模型错误在 Host HTTP/SSE/WS 及 Prologue 出口统一按请求语言转译为 `common.error.*` 温和文案，原始码与细节只进诊断日志与可复制的诊断编号（`call_id`）。

**切语言整页重新加载（总规范第 93 条）。** [`language-entry.ts`](../../apps/workbench/src/browser/language-entry.ts) 先经 `accountTransition().prepare()` 让各面与插件框存草稿（外壳在顶层 `document`、插件框在自己的 `document` 上发 `molis-work:draft-flush`，detail 为 `UiDraftFlushDetail`：输入框不等停手 500ms 立即写，并把写入交给 `waitUntil`；交上来的写入全部落定后才判断哪些字没保住，失败的由主人去掉 `data-draft-kept`、按没存下问；截止时间只在顶层页面的 `account-transition.ts` 一处设（10 秒，嵌套的框不设），交上来的写入或不回话的插件框到点都按没存下处理：切语言问一次、确定后照常切换，切换账号与退出登录也先问一次「有的字还没存好，离开当前账号后会丢」、取消就留在当前账号，之后再落定的结果忽略，挂起的 promise 拦不住外壳；插件框里的 `host.drafts` 在框回话之前一直开着（监听里发起的写、某次草稿调用落定后接着发起的写都会等它落定，回话之后的写一律拒绝；等计时器或另发请求之后才写的要交给 `waitUntil`；回话前逐键读回自己最后写的值，被别的视图改掉就按没保住处理，仍是启发式），`host.drafts` 写失败或 `compareAndSwap` 碰上别的视图的字时这次切换不进行、可重试：切换账号与退出登录提示「草稿保存未完成」，切语言提示「界面语言未能切换」）；有没存下的正文输入（本页里人敲过字、`value !== defaultValue` 的文本框，或 `unsaved` 声明；搜索框、只读框与带 `data-draft-kept` 的字段或其容器不算）时用 `workbench.language.reload-unsaved` 白话确认一次，取消就恢复页面、语言不变；然后写偏好、经 `BroadcastChannel("molis-work-ui-language")` 发 `{ tag }` 通知同源窗口（含 `/im` 页）；收到的窗口先比语言，没变只刷新偏好标记，变了按同一套「存草稿 → 有没存下的输入问一次 → 重新加载」走，地址不变，藏在后台的窗口等人回来再问。判断没存下的输入用 `@molis-ai/molis-work-design-system/unsaved-inputs`。组件板带 `lang` 参数重新加载，不写偏好。没有就地重译、没有 `molis-work:language-changed` 事件；正文输入接 `host.drafts` 才能在重新加载后恢复。**严禁在闭包中缓存译文或裸拼接半句 `t()`**。

**No other whole-page reload (batch 113, U line).** Switching language is the one reload the workbench makes on its own. Everything else that changed brings only its own part in line, in place:

- A settings page that changed something (a project renamed, a confirmed runtime or web-service change, a lifted update hold, a saved guidance entry, a demo project made) calls `molisWorkRereadSettings(node)` ([`settings-reread.ts`](../../apps/workbench/src/scripts/settings-reread.ts)). It raises the registered request `molis-work:settings-reread`; the settings area takes it and fetches and swaps that one page where it stands (same address, same scroll, no turn), then binds it through `molisWorkBindSettingsPage`, the single list of settings page binders. A document that is the settings page itself (a Home with no project yet) reads its `.settings-content` again from the same address. Project names around the settings (the top corner, the project menu, the project home title) follow from the page the server draws now, in place.
- The project chooser's 「重试」 reads the project list again; onboarding's 「重试」 reads the journey again; a side view whose frame failed opens the frame again; a Home plugin page turned on or off swaps its header and main area and remounts its view; a project plugin started again from its stage (`pluginMembership.restored`) becomes the stage the server draws now, in the same element, with its directory sections and settings rows.
- A document that only stands in for an address (the account entry while the account is not ready, the upgrade waiting page, a side tab that offers to enable its plugin first) and a window whose serving program changed (rolling back an update) open the address again with `location.replace(pathname + search)`: a navigation to the real document, not a refresh of this one.
- Still a reload, listed for review: a plugin page's `host.view.refreshShell()` (public contract, S-47 once-per-frame cooldown asserted by D0124), and the plugin membership's single way out when the page cannot be brought in line (the page owner's bootstrap appearing or leaving, a plugin that could not fill its pages, a result that differs from the server's). A page that could not be read no longer takes that way out: the switcher keeps the saved state and says why.

**字形与整页换外观：** 全部 4 套字体方案在 `:lang(ja)` 下优先指定系统日文字体栈（+0 字体字节）；整页换外观须同时写到 `html > body`（页面各层在 `body.settings-page` 等上重申了壳令牌，只给 `<html>` 写页面不会变，组件板标本 `#look-card` / `#look-proof` / `#look-fade` 同此做法，见 [定样记录](../design/archive/appearance-selection/README.md)）。

改了这几处加跑：`node scripts/run-tests.mjs tests/host-ui-text.test.ts tests/ui-resources.test.ts tests/ui-baseline.test.ts`；浏览器的（要本机 Chrome）`tests/workbench-language.e2e.test.ts`、`tests/language-switch-reload.e2e.test.ts`、`tests/board-locale-switch.e2e.test.ts`、`tests/board-appearance.e2e.test.ts`。
