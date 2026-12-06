# 插件 UI

产品气质：Soft Workbench——雾蓝桌面上一张连续的白色工作面，墨蓝主操作，安静的层次。不要默认 Dashboard、表格、卡片墙、后台式布局。先找这个插件里「人盯着的那一块」，效率场景再保证信息密度。规范总表：仓库 `DESIGN.md`。

<!-- studio-quality-bar -->
## 质量线（所有插件）

所有插件（官方内置、插件创作台与外部安装）完全一致，共用同一条质量线与按需懒加载 `srcdoc` iframe 容器（无限分屏仅挂载当前可见 N 格）；生成插件由平台渲染器保证其中大部分，设计时仍要按它取舍。

- **只用 UI 目录里的组件**（组件板 `/__ui/catalog`，`mw-*`）。目录里没有的控件或交互不要自造；需要新组件先进目录。
- **三种状态都要有**：还没有内容（空态居中：图标、一句标题、下一步能做什么、一个主操作）、正在加载（骨架，不留白）、出错（说原因和下一步，输入保留）。
- **主操作一处**：一个画面只有一个墨蓝主按钮；次要操作是纸面细边按钮（`--paper` + `--line-strong`）；新建入口放在标题区或工具条右侧、或列表末尾；危险操作弱化，并在执行前用 `host.confirm({ title, body, confirmLabel, tone: "danger" })` 确认（左取消、右具体动词）。
- **文案**：遵循 [文字与外观](text-and-appearance.md#怎么写界面文案) 五条标尺（温和友好、克制不聒噪、精准、中性、克制信息暴露），假定用户无 AI 与编程基础：用「你」，去公文冷词与套话（「此/该/尚未/暂无/确定要…吗」）；按钮用精准动词（不用泛词「确定 / 去处理」）；空态写清「还没有什么 + 一句直白用法 + 下一步按钮」；报错用人话说明现状、交代已有内容仍在并给出口；不暴露原始错误码、裸字段名、架构词（「宿主 / 游标 / 落盘 / 提供方 / 调用者 / 能力板 / 替身 / 门禁 G1–G6 / 父子 Contract / 回执 / 快照」）或日常 AI 黑话（`Runtime / Agent / Prompt / 上下文 / Thread`）；中/日语引用用 `「…」`、路径用 ` › `，英文用美式 Sentence case 与自然缩略，日语用温和 `です・ます` 敬体；时间按语言格式（如「今天 14:30」），原值保留；取值用人话（「想读」而非 `unread`）。
- **按需帮助与执行前事实（`/__ui/catalog#on-demand-help`）**：背景说明默认收进 `「帮助」`（在 `manifest.ui.help` 声明，未声明时由宿主按真实能力推导），打开不挡输入、按 `Esc` 归还焦点；权限范围、外发内容、模型/生图计费与不可逆后果用 `.mw-facts`（`renderPreActionFacts`）常驻在操作按钮前，不藏进收起的帮助里，也不得用文案声称未具备的能力。
- **层次先靠字与对齐六律**：标题 600、条目与控件 500、正文 400（F1 Sans+中文三字重，中文 `letter-spacing: 0`）；遵守对齐六律（共享版心轴、22px 首行光学轴、`--text-start: 44px` 左齐分隔线、数值 `tabular-nums`、同心圆角、无刷新连续位移）。不给舞台再画外框、不嵌套白卡；分区需要收拢时用 `.mw-section-well` / `.mw-inset-group`，常态信息用图标与色彩表达，不堆状态赘字。
- **颜色只表达状态和选中**：选中是中性的浅底（`--nav-active`）或墨蓝；雾蓝只给焦点、链接、进行中；琥珀只留给「轮到你」；插件没有身份色，图标保持中性。业务界面不用渐变；柔和的冷暖光只属于新手引导。
- **阴影只给抬起的东西**：菜单、弹层、对话框、Toast 用浮层阴影且不再描边（深色模式卡片与纸页用 `1px` `--edge-highlight` 顶部高光立面）；普通内容不加阴影。
- **位置不重复**：工作台标签条已经写了插件名，舞台里不再放一行插件名大标题；独立打开（预览、试用页）时才显示。
- **浅色和深色都成立**：颜色一律用 token，不写死；在两种主题下各看一眼。
- **反馈可见且防闪**：按下有回弹，异步按钮用 `window.molisBusy`（`< 250ms` 静默不闪），自动保存用 `window.molisAutosave`，乐观开关用 `window.molisOptimisticToggle`，保存后新记录平滑补位（`window.molisListTransition` / `molisReflow`），成功提示短暂出现后淡出，失败提示留下直到下次成功。
- **Toast 只有一种**：用设计系统的 `.mw-toast`（服务端用 `renderToast`）；成功或失败设 `data-mw-state`（`done`、`failed`）带标记，失败加 `is-error` 会轻摇一次；撤销或下一步是 `.mw-toast__action`。插件只写它放在哪里（居中用 `inset-inline: 0` 加 `margin-inline: auto`，不用 `transform`），不写颜色、圆角和动效。
- **共有机制直接用，不自己写**（组件板「视觉机制」有样例，工作台与侧栏页面都带着）：哪里都不画滚动条，设计系统一条规则管全部页面，插件不写 `scrollbar-width`、`scrollbar-color`、`::-webkit-scrollbar`（`tests/scrollbars-hidden.test.ts` 拦）；放不下的横向条（标签、chip、视图切换）标 `data-overflow-fade`，只在真有更多的一侧淡出；复制按钮调 `window.molisCopy(button, 文本, { done: "已复制", failed: "复制失败" })`，剪贴板真的收下才显示「已复制」、宽度不跳（只有图标的按钮换成对勾或叉，文字由读屏读出），返回是否成功，失败时再告诉人怎么手动复制；可折叠的明细调用 SDK 的 `renderCollapsible({ summary, body })`，标题用纯文本，正文传已渲染的 HTML，按自然高度展开、途中反向接着走；会变的数字（计时、计数、序号）写成 `<span class="mw-num" data-num-ghost="取值范围里最宽的值">值</span>`，数字等宽，位数变化和字体切换都不推旁边的控件；会一直长的对话或日志用 `window.molisFollow(滚动容器)` 管滚动：到底就跟着，人往上滚、按键或选字就停，新内容来了调 `pin()`、「回到最新」调 `toLatest()`、跳到某张卡之前调 `release()`，切到另一段对话时放回记下的位置用 `restore(top)`、新对话用 `resume()`，客户端卸载时 `lifetime.own(() => follow.dispose())`；同一个容器只有一个主人，后来的调用者拿到的是同一个，它传的 `onChange` 不生效；页面自己的滚动不会被当成人的操作，不自己判断离底多少像素；很长的列表画完后调 `window.molisShowMore(列表, { key, label: "再显示 {n} 项", keep })`，先给前五项、其余收在一个按钮后面（只多一项就直接显示），`keep` 标出必须一直看得见的项（失败），人点开后同一个 `key` 重画也保持展开。
- **读屏播报用一个播报口**：复制结果、保存完成、按键改了尺寸这类要让读屏听到的结果，调 `window.molisAnnounce(文字, { urgent })`，不自己留隐藏的 live region。一句话说结果、要短，不描述画面；只有失败才设 `urgent`。短时间连说几句会合在一起读、只留最新几句；插件画面里由宿主页代读，且只在画面可见时读。
- **流式的代码块原地长**：边写边显示的回复用 `window.molisStreamText(容器, html, { reveal, grow })`；代码块交给 `grow`，用插件 SDK 的 `growCodeTokens`（`@molis-ai/molis-work-plugin-sdk/highlight`）从变了的那一行起着色（写的时候就是最后一行），块、复制按钮、已着色的片段和人打开的折叠都留着，复制取现在的原文；不要每次整块换掉、从头着色（1,000 行一次 19.5 ms，原地长 3.7 ms）。Diff 按块读：块里一行按首字符算，像文件头的行也是内容。
- **外来的文字用 SDK 显示和脱敏**：订阅、网页、模型回答这类不可信的文字，用 `@molis-ai/molis-work-plugin-sdk/rich-text` 的 `renderRichText` 显示成 Markdown 加白名单 HTML（结果一律清洗过，链接只留 http(s)），列表行和摘要用 `richPlainText`；这个子路径要的 `micromark`、`micromark-extension-gfm` 与 `sanitize-html` 由插件自己写进 `package.json`（范围与 SDK 的 `peerDependencies` 相同）；只装 `marked` 不够。把外来的文字交给模型或显示回屏幕之前，先过 SDK 根入口的 `redactSecrets` 遮住贴进来的密钥。不自己写第二套解析、清洗或着色。
- **窄屏可用**：可点目标约 44px，列表行在窄屏把操作换到下一行；工具条放不下时名称收成图标（名称仍是可访问名称）。
- **悬停才出现的操作，键盘和触控也拿得到**：行里平时藏起、指针停上去才出现的按钮，同一条规则也要写 `:focus-within`（焦点进到行里就出现），并在 `@media (hover: none)` 里一直显示；只有选中后才出现的（选中即点一下）可以不写。键盘停点之外的按钮（如标签上的关闭）在行上用 `aria-keyshortcuts` 写明等价的键。
- **不干涉原则与创作台软指引（决定 70）**：平台不干涉插件的使用过程、行为、决定与表现（只守 `C-01..C-12` 硬安全底线，不盲注全局 DOM/滚动条劫持脚本、不以审美/颜色/布局/文案拒装或拒渲），插件也不替用户做判断（不拒存未完成草稿、不叠冗余弹窗）。本节工艺标准在插件创作台（特化 Coding Agent）中以用户可配的 **Advanced Settings** 注入 Builder Prompt，并经隔离测试沙箱实时预览，绝不锁死用户试装或自定义外观。
- Declare the refresh policy on the participating view or aggregate. A view declaring refresh must register `host.onRefresh(handler)` at mount and own the returned unsubscribe function. Use push for data changes. Declare `interval_ms` only for changes that can occur without an event, such as a deadline passing. Send precise changes with `host.invalidate(target)`, page lists by cursor and stream large files through `BlobHandle`. For object-scoped notices, declare a local, side-effect-free subject reader for the object's kind. The Host checks that reader for each connection on live delivery and replay. The plugin controls its own timers and business limits. See [elements.md](elements.md#manifest-scenarios).
- **被截的名字找得回来**：名称、路径、摘要可以用省略号或限定行数截短，但要放在能按下或能移到的控件或行里，平台的提示会在指针停留、键盘聚焦和触控按住时给出全文；不给被截的文字另写 `title` 或自己的提示，错误、状态与操作的标签不截在没有控件包着的地方。

## 槽：人从哪进来

合同 `ui.views[].slot`：

| 槽 | 放哪 | 例子 |
| --- | --- | --- |
| `navigator` | 一级入口：出现在底栏的插件切换列表里，可以被人钉进 Dock（技术标识沿用 `navigator`） | Feed、Inbox、Pages、Goals、Coding |
| `stage` | 工作区里的工具面，不进插件切换列表 | Diff |
| `settings` | 全局设置目录 | Coding 偏好 |
| `island` | 个人常驻入口：底栏右侧，项目圆钮旁 | 灵光 |
| `side` | 侧栏里的一个标签：在工作旁边打开，与讨论、浏览器、文件并列（specs/archive/side-panel） | 需要边工作边看的小工具面 |

视图上还有几项可选的声明，宿主照着放，不另写名单（W5-06 第 2b 片，合同在 `packages/contracts/src/platform/ui.ts`）：

- `hue`（任何槽的视图都可以写，插件取它第一个写了 `hue` 的视图）：这个插件在标签条上那一组的颜色，取设计系统的颜色名之一（`gray`、`brown`、`orange`、`yellow`、`green`、`mint`、`cyan`、`blue`、`indigo`、`purple`、`pink`、`red`、`steel`、`slate`；清单在 `UI_VIEW_HUES`）。只有标签条的分组用它，其余各处插件都是同一个中性色；不写，宿主按插件 id 在备用色里挑一个，同一个插件总是同一个。随宿主发布的插件和运行时装进项目的插件**待遇一样**，宿主不留插件名单。
- Manifest 的 `name_text`、`summary_text`，视图的 `title_text`、动作 `composer_source` 的 `title_text`，以及创建入口的 `intake.title_text`、`intake.start.title_text`、`intake.start.hint_text`，都可引用自己的语言文件，例如 `{ "key": "notes.directory.name" }`。保留同字段的原文：缺词时显示它。导航与岛视图用自己的标题，只有舞台的入口用 Manifest 名；两个来源不互相补。目录短句写成一行，不接参数、复数或另一份后备文字；原样显示的品牌名可不写引用。旧 `name_en` 和 `title_en` 被拒。
- `group`（只用于 `navigator`、`island`）：插件切换列表里归哪一组，取 `advance`（推进）、`make`（写与做）、`personal`（个人）、`research`（研究）、`code`（编码）之一。组名和组的顺序归宿主；组内先是 `island` 视图，再按视图的 `order`；同 `order` 的依次按视图标题、插件名、视图 id 排，插件 UUID 只在这些都相同时兜底。要固定在某个位置，就写一个别人没用的 `order`。平台自带的页面和插件一起排：导航条里，平台页排在同 `order` 的插件之后；设置里，平台的设置页排在所有插件的设置页之后。不写就在「更多」里。
- 视图不再写 `creates`、`start`（写了 `parsePluginManifest` 拒绝）。「从目标新建…」与项目首页的起点都读动作上的创建入口（`specs/plugin-equal-standing/contract-design.md` §2.3、§2.4）：
  - 内容站 `defineWorkflowContentActions({ …, create: { title, title_text? } })` 的空白入口（`<站>.content.create`，`accepts: []`）就是目标「材料」里「新建」的一种；新建出来的默认标题是「未命名」加 `title`（如「未命名文档」）。
  - 创建入口带 `start: { title, hint, title_text?, hint_text?, icon?, open? }` 的，是项目首页当天没有事件时给的一个起点，放在这个插件的第一个 `navigator` 或 `island` 视图上；`icon` 不写就用视图的 `icon`；`open: { view_id, panel }` 写了就在本插件的舞台上打开那张表单，不写就直接调用这个动作。概况的 `presentation.overview.start` 只写 `{ capability_id, version }`，指向带 `start` 的动作。
  - 创作台与外部插件同为代码包，统一走标准 `PluginDefinition` 与 Manifest 动作创建入口。概况与启动入口都用 `capability_id` 和 `version` 两个字段匹配本插件的动作。

写错的（不认识的组、视图上写 `creates` 或 `start`、起点缺 `title` 或 `hint`、`open` 不是两项）`parsePluginManifest` 当场拒绝（`molis-work plugin validate` 同一套检查），每一种都有拒绝用例（`tests/view-placement-declarations.test.ts`）。工作台读这些声明的函数在 `apps/workbench/src/plugin-catalog.ts`。

这些声明对所有插件**完全一致、同样生效**（运行期与安装期零签名、零官方/第三方双标，最多仅在展示层带可选官方标签）：宿主每次读页面时，从运行中的 Manifest 现取 `ui.views` 的 `slot`、`group`、`icon`、`order`、`accepts_objects`，连同动作上的空白创建入口与起点，写进页面的插件目录（`plugin_directory`），外壳（插件切换列表、目标里的「新建」、项目首页的起点、按对象开标签）都读它。停用或卸载的插件下一次读页面就没有入口（但卸载与重装绝不清理 `UnifiedPermissionService` 中已授予的长期权限）。

**全员统一按需懒加载 `srcdoc` iframe 渲染（决定 70）**：官方内置插件（含迁入 `clientFactory` 后的 `goals`）、创作台生成插件与外部安装插件一律在统一的按需懒加载 `srcdoc` iframe 容器中渲染（彻底废止官方同源 vs 第三方双轨），**支持无限分屏且只挂载屏幕上当前可见的 N 个窗格**（后台/隐藏标签不预建 iframe，取消 30 分钟空闲 403 与 500ms 吞点）。 全局只有一处导航与对话入口：底部常驻栏（左侧 Dock 菜单与常驻插件，中间插件切换 + Assistant 输入，右侧 Shelf、灵光、侧栏按钮与项目）。侧栏在工作右边打开，放讨论、浏览器、文件和插件声明的 `side` 标签。插件不要再做全局侧栏、第二个对话入口或自己的顶栏导航；插件内部的目录、树、列表与详情可以分栏。

Workbench HTML Slot（贡献挂载，不是 views.slot）：`workbench.directory`、`workbench.main`、`workbench.overlay`、`workbench.settings`、`workbench.side`。不能往未声明 Slot 塞 HTML。舞台页照 Manifest 挂：打开舞台的那个视图（有 `stage` 视图就是它，否则是 `navigator` 入口）用 `contribution_id` 指向一个贡献，工作台把这个贡献的 `workbench` surface 挂到它声明的 `workbench.main`（`apps/workbench/src/declared-stages.ts`），model 是 `{ primitives: { escape, text } }`；没有这个 surface 就没有舞台，宿主和工作台里不另写按插件名的行。不要把内部组件实例或 Store handle 传过边界。详情里嵌别人的内容，对方必须显式开放 Slot。

### Icons and views

The plugin opens the first `stage` view in `ui.views`, or the first `navigator` view if there is no stage. The tab uses the opening view's `icon`, then the first `navigator` view's `icon`, then `package`, skipping missing or unknown names. The plugin switcher also uses the icon declared on each `navigator` view.

Choose icons for views and `start.icon` from the SDK’s `PLUGIN_ICON_NAMES`. At build time, `molis-work plugin validate` flags view icon names outside this set. A settings page uses its own view's icon and defaults to `settings`.

Set `keep_alive: true` on a view to request that its hidden pane be retained. The shell can still evict it when the frame budget fills. Save any state the view needs when it opens again.

The directory keeps full plugin names, summaries and view labels. It replaces control characters with spaces and escapes the text for display. CSS handles overflow where space is tight.

### 侧栏标签（`side`）

需要随当前文档变化的侧栏，在 view 上声明 `context_binding: "focused-object"`。复用工作台给出的对象上下文，不自行追踪全局选中项：经 `host.messages` 接收 `molis:side-context` 和递增的 `context_epoch`，启动时发 `molis:side-ready`，发回编辑器的请求携带所收 epoch。隔离页面使用宿主绑定的通道和当前对象，不读取父窗口；业务读写仍走对象所有者的动作授权。收起保持收起，选中的普通工具不因换文档被抢走。Pages 评论与备注使用这条协议，详情见 [统一规格](../../specs/archive/pages-assistant-surfaces/spec.md)。

- 声明：`ui.views` 里写 `{ view_id, slot: "side", title, contribution_id, icon }`；contribution 的 surface 目标是 `workbench.side`（格式 `declarative-html`）。插件在项目里启用才出现，停用或卸载就撤下，不留空标签。
- Host 在 `/projects/<id>/side/<project_plugin_id>/<view_id>` 用独立文档渲染它，侧栏用同源 iframe 装载：引用工作台同一份样式表（随页面缓存，插件在舞台上怎样显示，这里就怎样显示），并运行插件的 `clientFactory`（多一个 `side: true`）。contribution 收到的 model 只有位置：`{ project_id, route_prefix, view_id }`，数据仍经插件自己的动作与路由读取。
- 侧栏可以复用舞台外壳（`renderPluginStageShell`）。外壳默认 `hidden`，侧栏文档在挂载客户端前显示它。灵光等分区插件使用当前分区的实例。
- Home Runtime 插件的侧栏使用 `/plugins/<project_plugin_id>?side=<view_id>`，仅接受 Manifest 声明的 `side` 视图，并从正在运行的 contribution 渲染。首页和项目共用同一 Home 实例；首页侧栏只放 Home 工具。客户端同样收到 `side: true`，可决定初次进入时的内容，不决定侧栏位置。
- 位置、宽度、打开与收起归 Host：插件不能自己定位、不能改侧栏尺寸，也不能借侧栏拿到别的权限。要让侧栏切到自己的标签，页面发 `molis:side-open { tab: "plugin", view: "<project_plugin_id>/<view_id>" }`（同源 iframe 用 `postMessage` 同名消息）。
- 只想让侧栏的“文件”标签列出你的文件，不需要 `side` 视图：声明一个文件来源即可，见 [files.md](files.md)。
- 插件的工作要在侧栏浏览器里打开或操作某些网站，就在 `permissions` 里声明 `{ permission: "surface:browser", reason, origins: ["https://shop.example.com"] }`。`origins` 必须是完整来源，不带路径、查询串或片段，否则 Manifest 当场被拒；其他权限不能带 `origins`。声明会出现在插件市场的卡片上（「会在侧栏浏览器里使用：…」），`molis-work plugin validate` 的输出里也会列出 `browser_sites`。插件/AI 对网站的自动化交互经 `UnifiedPermissionService` 按站点 origin 原地一次同意即**默认长期有效**（含滚动/悬停/拖拽、忽略 `#hash` 与标题抖动，仅显式选「仅本次」或手动撤销 `C-09` 失效；上传本地文件或不可逆提交仍需确认）；**用户本人在侧栏浏览器里的自由浏览与下载属于行为即授权，绝不受站点白名单或配置异常阻断**。
- 门禁：`inspectManifest` 拒绝未知槽和未声明的 contribution；`tests/side-panel-platform.test.ts` 用一个未知插件只靠声明接入、停用后撤下。

`settings-page` 只能挂 `workbench.settings`。所有插件均可通过声明式 `settings_entries`（配合只读 `settings.read` 与写入 `settings.write`）接入全局设置：宿主经 `apps/local-host/src/web-catalog-settings.ts` 动态发现并渲染设置页，写入走 `/api/settings/plugin-entries/write`，内置与外部插件同等可用。若需要自定义设置页 HTML 贡献，可在 `settings` view 上写 `settings_data: { action: "<本 Manifest 里只读、面向 user 的查询>" }`；宿主用一条通用路调它，连同固定的平台上下文（`SettingsPageModel`：`context` 是项目、打开设置的项目、Agent 运行时，`data` 是动作的结果）交给你的 `render`，不为某个插件写分支。来源账号、Inbox 列表仍是插件内容，不进全局设置。 设置分类是一张表（`apps/workbench/src/settings-sections.ts`）：`settings` view 的 `order` 决定位置（宿主 10 界面与语言、20 模型、30 助理、35 角色、40 提示词、50 AI 与执行工具、60 能力、90 诊断；不写为 100，进「插件」组）。宿主的一节自己渲染成工作面时（角色，`apps/workbench/src/characters/ui.ts`；Characters 不是插件），根元素标 `data-settings-page="<id>"`，工作台设置覆盖层直接挂载它；页面里指向 `/settings/*` 的链接一律在覆盖层里打开，不离开外壳。

舞台业务事实只由声明的动作结果 `StagePageModel.data` 提供；`context` 只含平台位置与展示上下文，不再提供 `client_data` 转发其他插件事实。需要其他 owner 的内容时，由实际消费者通过公开读取合同取得，不能要求整页壳先读一遍再代传。

舞台要自己的数据时，在打开舞台的那个 view（有 `stage` view 就是它，否则是第一个 `navigator` view）上写 `stage_data: { action: "<本 Manifest 里只读、面向 user、只有一个版本的查询>" }`，规则与 `settings_data` 相同，写在别的 view 上或指向别人的动作，Manifest 当场被拒。宿主按页面上的这个人、只带这个动作自己声明的权限调用它（不带输入），结果放在 `StagePageModel.data` 里，连同 `route_prefix`、`shown_plugins` 和 `primitives`（`escape`、`text`、`icon`、`formatDate`）交给舞台的 `workbench` surface；插件不在、未启用或被拒时没有 `data`，按空的舞台画。页面整页画一次，`GET /api/stage/<project_plugin_id>` 原地重画一次，都走同一条路，宿主里没有按插件名的分支（T-133，Schedule 是第一个这样画的）。**目前这条路只对内置目录兑现**，已安装插件的舞台仍由运行中的实例按原来的通用模型画。

Declare `ui.subject_context: [{ subject_kind, action }]` to share text about another owner’s object with the person’s project page. The host invokes the declared user query with its own permissions and `{ <subject_kind>_id }`. Return `{ source_context }` or `null`. All authorized, visible providers can contribute their full nonblank text. The work-terminal prompt assembles the answers as redacted, untrusted data for the clipboard or PTY.

设置页要从地址里读别的参数时，在同一个 `settings` view 声明 `settings_address: { query: ["tab"], hash: ["#section"] }`：外壳把插件页交来的设置地址转交时，只保留声明的参数与片段加上每个设置页都有的默认 `project`/`desktop`，没声明的一律丢掉；参数名只许 `[A-Za-z0-9_-]{1,32}`、片段以 `#` 起头，各至多 8 个，`project`/`desktop`/`settings`/`settingsPath`/`embed` 是外壳自己的不能声明，写错在 Manifest 解析处就被拒（BL-543）。

设置页实际需要平台的 Agent 运行时列表时，在同一个 `settings` view 声明 `settings_runtimes: true`（例如 Coding）。不声明时宿主不查询，`context.runtimes` 是未请求的空集合；声明后查询失败会走原 HTTP 错误链，不会伪装成「没有运行时」。这个声明独立于 `settings_data`，值只许 `true`，其他槽不能使用。现有内置设置接线范围同上，未扩为已安装 Runtime 插件的动态设置支持。

主要入口按用户要做的事选布局。Goals 用树、画布和 Goal 文档，Feed 用文章列表与阅读页，判断规则编辑器在「能力」，Shelf 在右栏放材料。插件可参照用途相近的入口选用视图。

## 舞台（列表 + 详情）

一级入口用 Host 壳，不要自绘第二套外框：

```ts
import { icon, renderPluginStageShell } from "@molis-ai/molis-work-plugin-sdk/ui";

renderPluginStageShell({
  surface: "pages",
  label: "Pages",
  dataset: "pages",
  body: `... plugin-stage-list + plugin-stage-workspace ...`,
});
```

约定：

- `plugin-stage-shell` + `plugin-stage-list`（`mw-stage-list mw-stage-tree`）+ `plugin-stage-workspace`。
- 点插件条：`is-plugin-directory-empty`，不要 `data-directory-open` 第二栏（来源管理等隐藏 panel 除外）。
- 列表页由 Host 画成原型的页：居中 960px 一栏，页标题取自 `label`（Host 写进 `--stage-title`，插件不要自己再画标题），`plugin-stage-chrome` 里的动作排在标题右侧，其中第一个 `tree-create` 是本页唯一的墨蓝按钮。行至少 44px。分组用 `goal-collection-fold`：caret + 状态 mark（勾=安好，三角=要盯）+ 标题 + 计数。点分组头只开合，不自动打开第一行。
- `label` 引用自己的稳定键，由各主人语言文件提供当前语言（例如 `label: t.text("notes.stage.title")`）；旧写法「中文原文当键 + 插件英文表 + Host `L()`」已随第 16 批删除。
- 编辑器是单个表单时，放进全宽滚动容器里的居中一栏（参考 Forms 52rem、Dataset 72rem）；写作类（灵光）是写作页：文档标题 + 阅读字号正文。
- 宽屏点行：`data-expanded="true"`，列表收成 `--tree-width` 的浅色侧栏（`--surface-soft`），右边详情。窄屏只看正文，`plugin-stage-back` 回列表。
- 行：`mw-stage-entry directory-list-row`，不要 `mw-dir-row` 当主列表。
- 舞台根节点带 `data-<id>="workbench"`（如 `data-pages="workbench"`）。测试和客户端靠它认面。
- 详情底栏放下一步处置；打开原文 / 返回是导航，不是判断池里的动作。
- 不要自动选中第一条。

对照：`inbox/src/ui.ts`、`pages/src/ui.ts`、`form/src/ui.ts`（Feed 现在是专门的阅读布局，不再是列表 + 详情的样板）。合同：`specs/archive/plugin-stage-master-detail/spec.md`，版式以根 `DESIGN.md`「Plugin stage lists」为准。

## 浏览器客户端

统一输入的`submit`返回`ComposerOutcome`。失败由页面自己的可操作恢复区域完整解释时，可返回`{ state: "failed", message, feedback: "page" }`，输入框保留未受理草稿和材料，不再重复错误/通用重试；`unreadable`仍按提交索引标记原材料。没有完整恢复区域时用普通failed；未知结果用unknown，不以sent或空错误掩盖失败。Coding长期材料恢复卡是实际采用例。

打包的 TypeScript 客户端使用 `@molis-ai/molis-work-contracts/platform/ui` 的 `UiPluginClientHost`，用 `Pick` 只取需要的字段，不另写一套宿主接口；DOM 类型由浏览器消费者传入泛型。`molisWorkRequest` 的形状也来自该合同；全局声明由 Plugin SDK 公共入口提供，浏览器文件用 `import type {} from "@molis-ai/molis-work-plugin-sdk"` 纳入，页面不重复声明、不另建请求实现。用 `host.pluginRoute(relativePath)` 请求自己的路由，用 `host.route(platformPath)` 请求已获准的平台路径；`host.pluginId` 来自 Manifest，仅作展示，授权仍由宿主绑定。生命周期 `scope.fetch` 与 `assertCurrent` 保留取消及迟到回应拒绝。打包器作为包的直接开发依赖，与根目录同版。

构建与检查（样板 `plugins/native/form`）：浏览器代码在 `src/browser/*.ts`，入口 `factory.ts`；页面状态放在一个页面对象里，各部件是拿它当第一个参数的函数。包里的 `tsconfig.browser.json` 只含 `src/browser/**/*.ts`、`noEmit`、带 DOM 库；`package.json` 的 `build` 先 `tsc -p tsconfig.browser.json`，再用包内直接声明的 `esbuild`（命令直接写 `esbuild`，不写根目录二进制的相对路径）打成 `dist/<插件>-client.js`（`--bundle --format=iife --minify`，banner 与 footer 把它包成 `(host) => {…}`），`typecheck` 同样含这一步；`src/client.ts` 只读这份包。升级 esbuild 会改变压缩后的字节，页面资源预算照 `AGENTS.md` 的规则办，不能借工具升级绕过。页面每句话用自己的稳定键和 `ui.locales` 声明的语言文件，详见 [文字与外观](text-and-appearance.md)

Pages 族：交互在插件包的 `CLIENT_FACTORY_SCRIPT`（常是 `src/client.ts` 导出的工厂字符串），在包 `registration` 里声明 `workbench.clientFactory` / `settingsClient`，由 `plugin-workbench.ts` 自动派生并注入。

Feed / Inbox：随迁到 Plugin Runtime（FI-6）后，列表、详情、来源对话框在各自包里的 `plugins/native/feed/src/client.ts`、`plugins/native/inbox/src/client.ts`，由包 `registration` 声明；外壳的 `apps/workbench/src/scripts/client/navigation-surfaces.ts` 只管工作面切换（原 `navigation-feed.ts`，07-1 改名）。

要做：打开列表、点一行、主按钮、返回、空态、错误、搜索。只服务端渲 HTML、不写客户端，主路径点不动。

搜索：内容来自系统搜索，插件声明搜索来源即可（见 [search.md](search.md)）。打开到对象时，在视图上声明 `record_kinds`，页面用 `host.onOpenRecord` 接外壳的 `open-record`（有命中文字时用 SDK 的 `markRecordText` 标出，见 [elements.md](elements.md)）；自带插件旧的 `searchRow: { selector, idDataset }` 登记在各插件改完后删，新写的插件不要用；按标签打开（`molis-work:select-item`）的插件在打开舞台的视图上声明 `accepts_objects: true`。隔离页面若完整负责本次选择的读取、保存与打开，在处理器首次等待前同步 `event.preventDefault()` 接管；框架的可取消派发因此不再找行代点。只观察事件、仅处理其他分支时不接管；接管不是成功回执，也不表示撤销业务写入。没有完整处理器的行驱动页面继续按 `searchRow` 打开。工作台的对象标签名单（`apps/workbench/src/scripts/client/initialization.ts` 的 `itemTabs`）由宿主从运行中各插件 Manifest 写入页面的 `plugin_directory` 动态派生，内置与运行时安装的插件声明 `accepts_objects: true` 后均可按对象开标签（BL-388 已落地）。

确认用 `dialog.mw-dialog`，不要 `window.confirm` / `alert` / `prompt`。异步失败 `showNote`。

自动保存不得重挂正在编辑的 DOM、不得丢掉光标。`save()` 不要调用 `fillEditor`。增删改查成功后重新 GET 列表、保住滚动和当前选中（对照 `specs/archive/list-silent-refresh/spec.md`）。不要 `location.reload()`。

重编辑器（Pages 的 ProseMirror）打成浏览器 IIFE，不要塞进 factory 字符串。还要在 `apps/local-host/src/web-assets.ts` 挂 `/assets/…`，HTML 再 `<script src="…">`。

### 动作先问几个问题再接着做

不经 Agent 运行、自己调模型的动作，信息不够时不要猜，也不要自己画问卷：
- 动作返回 `{ status: "needs_input", interaction }`（合同 `InteractionRequest`，`@molis-ai/molis-work-contracts/services/agent-interaction`）：`interaction_id`、`why`（一句话，卡片标题）、`questions`（现在只用选择题）、`note`（回答后会发生什么，本插件的话，各语种译文写进本插件词典）。输出 schema 写成一个对象，MCP 工具才不会把结果包一层。
- 动作自己记住问过的题。人回答后，页面带着 `interaction: { interaction_id, values }` 再调一次动作；动作用 SDK 的 `questionAnswer` 读答案，用 `questionProblems` 对照问过的题检查。有问题就抛本插件的错误码，`details.problems` 放这些原因。
- 宿主对任何插件路由的回答都会做两件事：给 `needs_input` 加上共享问卷卡的 `interaction.html`；给 `details.problems` 加上逐字段的 `details.errors`。页面只要把 html 放进去，用 `host.interaction(card, { onSubmit })` 绑定，出错时调 `showErrors(details.errors)`。
- 样例：Form 的「AI 生成题目」（`plugins/native/form/src/drafting.ts`、`plugins/native/form/src/browser/draft.ts`）。

## 控件与视觉

对象的状态来自主人，页面用声明的家族投影同一状态，静态标签按[文字与外观](text-and-appearance.md)写。见[状态与转换](state-machine.md)。

从 `@molis-ai/molis-work-plugin-sdk/ui` 导入 `renderButton` / `renderChoice` / `icon` / 已有 `render*`（外部作者装的就是这个包；插件不 import 私有的 design-system，规则 `plugin-private-ui-dependency`，只有创作台例外）。浏览器端工具（`placeFloating`、`followScroll` 等）从 `/browser` 取，页面全局的类型（`window.molisReflow` 等）用 `import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals"`。class 用 `mw-btn`、`mw-input`、`mw-status`、`mw-choice`。标本与组合：`/__ui/catalog`（含底栏与浮层的真实样例）。

- 字体：系统无衬线 + 平台中文字体（`--font`），代码与终端用 `--font-mono`。字重用角色：`--weight-title` 600、`--weight-control` 500、`--weight-body` 400；不写 700，不用 `!important` 改字重。
- 面：桌面 `--page`，工作面 `--paper`，插件目录列与内层块 `--surface-soft`，局部分组洗色 `--rail`，分隔 `--line`。面板里的全幅画布用 `--canvas`（与工作面同色）。
- 动作与强调：主操作墨蓝 `--action`；选中用 `--nav-active` 或墨蓝；焦点、链接、进行中用雾蓝 `--accent`（历史名 `--blue` 同值）。不要自己另配蓝色、不要插件色铺底。
- 焦点：`--focus-stroke`（2px 雾蓝外描边）；输入框聚焦是加深的边和一圈淡雾蓝光晕，由 `mw-input` 提供。
- 状态色走 tone/status（文字 + 圆点或图标，不只靠颜色）。开发期优先用组件板 `mw-*` 控件替代系统下拉、系统色盘与裸 `<select>`（作为设计工艺前移指引而非运行期硬锁）；原生 `alert` / `confirm` / `prompt` 对话框一律禁止，改用 `dialog.mw-dialog` 或 `host.confirm`。
- 色用 token，组件规则里不要写死 hex。
- 尺寸：控件 32px（紧凑密度 28，窄屏/粗指针 44）；圆角 控件 8、行 10、卡片 12、工作面 14、对话框 16。
- 秩序（DESIGN「Order」）：状态环、圆点与字等高——`renderStateRing` 不传 `size` 就跟随所在文字（`1em + 2px`），不要在自己的行里给环定尺寸；图标与文字同号或大一级（12–15px 字旁 12–16px）。并排的按钮同一尺寸（变体不改变高度）、同一行、间距 8（紧凑组 4，只有图标按钮或工具条 2）；页头的动作在标题那一行。字号只用 11/12/13/15/17/20/24/30。圆角只用 4（比控件小的标记）、6（标签）、8（控件）、10（行）、12（卡片）、14、16 与胶囊或圆；套着圆角零件的框取零件的圆角加内距，两条曲线同心；紧凑密度和暗色不改圆角、不把状态词改画成描边胶囊。列表里就地增删、上移下移的条目用 `window.molisReflow(列表, 改动)`（类型 `Reflow` 从设计系统引用），改动要保留元素、不整体重画，否则所有条目都算新来的。空状态用 `mw-empty`：居中、标题 15px/600、动作用次按钮（页头已有墨蓝的新建，空状态不再放第二个）。
- 动效：`--dur-press` 130ms（按下与悬停）、`--dur-move` 250ms（状态移动）、`--dur-arrive` 420ms（到达），曲线 `--ease-quint`、`--ease-spring`。`mw-btn` 回弹、菜单从控件长出、对话框与侧边面板入场、列表到达都由 Host 提供，不要重写。自己的元素要入场时只用共有的关键帧名：到达 `craft-rise`、再显示 `craft-fade-in`、控件下方的菜单 `craft-drop`、上方的 `craft-rise-from-bar`；不写自己的 `@keyframes`（`tests/one-motion.test.ts` 会拦）。时长用 `--dur-*`，不用旧的 `--motion-*`。`prefers-reduced-motion` 与自动化下全部静止。
- 不引入 React/shadcn。HTML Slot：`mw-*` + `data-slot`。
- 插件样式放包内 `styles.ts`，经 Workbench pack 的 `stylesheet` 注入；只写本插件的布局，不重画共享控件。

媒体预览缩放用 `window.molisMediaZoom(viewport, image, { onChange })`（VUX-32），不要自己写 pan/zoom；缩放围绕实际看的位置、平移有边界。

终层（`packages/design-system/src/styles/craft-finish.ts`，最后加载）：

- 舞台已经在连续的白色工作面上。不要再给自己的舞台画外框、圆角卡片或整页阴影；需要分区用间距、字重和分隔线。
- 插件自己的「完成」和「新到达」可以调用 `molisCraft.celebrate(元素)` / `molisCraft.land(元素)`（只做呈现，减少动效时自动静止）；服务端渲染的新行也可以直接带 `data-craft-new`，是同一层淡去的底色。只在真实完成或真实到达时调用，首次渲染不要调用。另有三种说明变化的动效，同样只做呈现：条目开始等用户处理时先把状态换成「等你」，再调用一次 `molisCraft.ask(元素)`（一圈琥珀色的环散开一次）；内容前进或返回时调用 `molisCraft.turn(元素, 是否返回)`（从来的那一侧滑入）；同一个对象换了地方（列表里的标题变成详情的标题）用 `molisCraft.carry(原来的元素, 改页面的函数)`，并在函数里给新位置的元素加 `data-craft-carried`。哪种变化用哪种动效见组件板「动效标本」开头的动效语法。
- 位置由标签条最前的插件芯片说明，舞台不需要再放一行「插件名」大标题。

硬规则与用法：`packages/design-system/README.md`。

## 文案与 i18n

- 一句话一个稳定键，词包按主人和语言独立放（支持 `zh` / `en` / `ja` 及 N 语种扩展，禁写二元 `zh`/`en` 分支）；代码用 SDK 的 `t`、`say` 和 `format` / `dateTimeLocale` / `htmlLang`，参数含人名、链接和数字时写完整句，不裸拼接半句或写死中文顿号 `.join("、")`。HTML 用转义后的结果，DOM 文本和会转义的控件用 `.text`。文件和参数写法见 [文字与外观](text-and-appearance.md)。
- 切语言时平台先存草稿、再整页重新加载，插件不监听语言变化；正文类输入（提交前要写的正文、标题、名称、回复、规则文字）接 `host.drafts`，重新加载后取回，一律经 SDK `/page-drafts`：每页一个 `new DraftStore(host.drafts)`，提交才存的表单用 `formDraft(store, key, root)`（写法、基线与两个视图同键的规则见 `ui.en.md`「Unsubmitted text survives a reload」）；离开页面只在 `store.unsaved` 时问。草稿的界面文字读页面的 `globalThis.t`（每个插件框在客户端运行前都已装好）；平台外自己写的测试里没有它时显示键名，要看真词先 `Reflect.set(globalThis, "t", t)`（`t` 取自 `/ui`）。已由插件自己逐字存下的字段，在它或容器上写 `data-draft-kept`；停手一会儿才存的输入在 `document` 上听 `molis-work:draft-flush`，收到立即存，并把这次保存交给 `event.detail.waitUntil(...)`（SDK `/page-drafts` 的 `saveOnDraftFlush(document, save, signal)` 就做这件事）（截止时间只由顶层页面定，最多 10 秒，过时按没存下处理：切语言、切换账号与退出登录都先问一次，取消就不离开；自己不设计时器；插件框里的 `host.drafts` 在框回话前一直开着、回话后拒写，等计时器或另发请求之后才写的交给 `waitUntil`，写失败或 `compareAndSwap` 碰上别的视图的字时这次切换不进行、可重试：切换账号与退出登录提示「草稿保存未完成」，切语言提示「界面语言未能切换」）；存失败就去掉 `data-draft-kept`（统一输入框已自带）。查找、筛选这类瞬时输入框写 `type="search"`，`formDraft` 不存它，离开页面也不因它而问。禁止在闭包里缓存译文标签。
- 需要稍后显示的状态、通知存 `OwnedTextRef`（键和参数）；业务失败抛结构化 `ActionError` 由平台出口统一转译。用户内容保留原文。不要按译好的字找按钮或决定状态。
- 按钮说用户要做的事；空态说明下一步。

## 验收

改了可见 UI：用浏览器把「打开插件 → 点一行 → 主按钮 → 返回」走完。只截一张静态图不算验过。相关列表/详情共享状态的，两边都看一眼。空态、错误、窄屏返回一起做。

## 客户端挂载与异步资源

原生插件 factory 使用 Host 注入的 `mountPluginClient(root)`，返回 null 就退出，避免同一 DOM 重复绑定。用 scope 的 listen、timeout、frame、observe、own 管理资源；不要留下全局监听、SSE 或观察器。Workbench 和独立页面都由 UI Host 提供同一实现。

Use `host.onRefresh(async ({ signal, target }) => …)` to read progress under the current page authority. Check the signal after each asynchronous read before changing the display. Unmounting or revocation aborts the handler. Keep write attempts separate from display refresh so showing the view again preserves their receipts.

Git 的目录子树独立挂载，避免和 Coding 根节点争用同一个挂载。Host 审查组件接收调用方生命周期和当前可见性 signal，并以自己的容器管理监听与卸载；不要用审查容器因空数据而 hidden 来判断是否该读取，也不要让旧显示世代的决定回调操作重新进入的界面。普通刷新不使同一显示世代的在途决定失效，过期回执只可触发读取当前状态，不能重放命令。

When a refresh target omits `subjects`, reread the matching topic under the current page grant. The Host sends this hint if object IDs are absent, any named object cannot be read, or topics, revision and subjects together exceed 16 KiB. After a deletion this lets an open view discover that its object is gone.

The shell imports `createRefreshHandlers` from `@molis-ai/molis-work-plugin-sdk/refresh` to provide `host.onRefresh` to iframe clients and shell-rendered pages. A `view:<id>` target matches the exact view in the page grant, including when several views share a contribution. A captured embedded source in the same partition can include its objects’ `kind` and `id` in `target.subjects`. Read their contents under the page’s current permissions. The shell skips the originating page. While hidden or busy, the SDK merges pending topics and subjects and runs one follow-up. A whole-view request covers narrower requests. A replay gap refreshes visible registered handlers with `trigger: "invalidated"` and no target. A shell-rendered page client spans its navigator and its stage, so its refresh lives and shows with the whole page; the client decides which of its regions to reread, and keeps a change it could not apply yet (a hidden pane, an open menu or form, a failed read) to apply once when the person can see it again. Choose interval, focus or visibility refresh explicitly in the Manifest. Plugin-owned timers remain available.

## 对象的呈现

给插件已经拥有的对象写 `presentation.objects`。例如 `note` 已由本插件的对象读取动作声明，名字片显示标题，行还显示更新时间。把 `actions[].ref` 和事项部件的动作写成 `capability_id@version`，引用动作声明中的版本。`unavailable.next` 引用本对象声明的另一个完整动作引用。用 `input_from` 把动作输入键映射到呈现字段键。给值的读取动作接收 `subjects` 和 `fields`、返回 `items`，概况动作接收空对象、返回 `summary`、`subjects` 和 `start`。两者可声明额外的可选输入和输出字段。实际执行由位置层经动作网关与 `UnifiedPermissionService` 核当前授权。

```json
{
  "presentation": { "objects": [{
    "kind": "note",
    "fields": [{ "key": "title", "role": "title" }, { "key": "updated_at", "role": "updated_at" }],
    "forms": { "chip": { "fields": ["title"] }, "row": { "fields": ["title", "updated_at"] } }
  }] }
}
```

**原生插件。** 每个种类在同一插件、同一运行范围内各用一支对象读取动作和给值动作。给值动作可服务多个本插件的种类。两份定义登记到 Manifest 的 `actions`，运行时绑定处理器。SDK 根入口用 `defineSubjectContextAction(id, version, kind, title, permissions, scope)` 配 `bindActionHandler` 读对象正文与版本，用 `definePresentationValuesAction(id, version, [kind], title, permissions, scope)` 配 `bindPresentationValuesHandler` 读显示字段。权限按对象的真实读取要求声明。给值是只读、不外发、不调用模型且不计费的查询。 字段标签和概况说明用所属插件词表的 `TextRef`，公共词可引用 `common.`，用户正文保留原样。`status` 映射供显示，不产生「等你」条目。

给值处理器从调用上下文取当前调用方与项目并逐对象核权。按请求的 `subjects` 和 `fields` 返回 `items`，每件带 `subject`、`revision` 和 `state`，最多回答一次。读到当前值给 `ok`，只回请求过且有权读取的字段。对 `forbidden`、`deleted` 只给前三项。暂时读不到但有旧值时回 `stale` 和真实的 `read_at`。首次读取失败且没有旧值，预览可用 `unreadable` 显示。

**预览。** 用 SDK `/presentation` 的 `presentationFormFields` 选形态与字段，再用 `/ui` 的 `renderPresentationForm(object, form, values)` 画 `chip`、`row`、`card` 或 `peek`。`object.owner` 从可信目录或自己的 Manifest 取。第三参给 `locale`（`null` 用主人默认语言）、`ownerDisplay` 和本次读取结果 `read`。只有位置已经绑定的控件才传给 `actions` 或 `notices` 的下一步。控件 `key` 是这次渲染的局部句柄，由位置层绑定。

**创作台与外部插件包。** 全部插件同为代码包，统一使用标准 `PluginDefinition` 与 Manifest `presentation` 声明。提供方由唯一 UUID `provider_id` 标识。

挂载位置写在实际页面贡献的 `slots` 里，例如 `{ slot_id: "related", accepts: [], accepts_forms: ["chip", "row"] }`。把一个空元素留在页内，调用 `host.view.surfaceSlot(element, { slot_id: "related", subjects })`；`subjects` 最多 50 个 `{ kind, id }` 引用。返回的 `ready` 只报告能否预留，元素高度只随声明形态及宽度变化。工作台在隔离页之外读取、绘制并接收人的操作；对象值、数量和结果不回到插件。选择变化时先 `dispose()`，再挂新元素；同元素再次挂载也会释放旧位置，页面关闭时自动释放。此 API 与嵌入整张插件页的 `embed` 各管自己的用途。

用 SDK `/presentation` 的 `validatePresentationDeclaration(manifest)` 自查清单，用 `presentationValuesProblems(input, output)` 检查取值。打开组件板 `/__ui/catalog#presentation-forms` 对照四种形态，自查长标题、不可读状态、操作后果和速览的键盘路径。

### 工作台按需客户端

已有构建期登记的 `workbench.clientFactory` 通过同一目录投影为独立脚本，`clientAssets` 声明必须先准备的 UI 资源。首次打开后才挂载；factory 不能依赖工作台闭包内的私有变量，所需能力通过 Host 参数或原声明的页面全局提供。保持同一 surface 根和已打开实例，加载期间最新 select-item 意图在挂载后传递；资源失败只重试 UI 资源。保留原 mountPluginClient 可见性与取消合同，不从隐藏页面停止后台任务。涉及此路径时运行 `tests/workbench-deferred-clients.e2e.test.ts` 和 `tests/client-script-undeclared.test.ts`。

## Home preview pages

A presentation overview publishes its ordered subjects as `items` and a nullable `next_cursor`. Choose the preview’s content and default page size inside the plugin. The first page supplies the starts, outline and opening sentences. Use `bindPresentationOverviewHandler` for an in-memory preview, or implement the same action with a storage cursor. Keep full sentences, source references and progress counts through storage and rendering.
