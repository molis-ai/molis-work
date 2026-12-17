# 共享视觉与控件原语

产品 UI 的色、字、图标、控件和外壳都从这里出。插件返回 HTML 字符串，不迁 React。视觉意图见 [DESIGN.md](../../docs/design/DESIGN.md)；这里只写怎么用、文件在哪、别另起一套。

包名：`@molis-ai/molis-work-design-system`。工作区内部包，页面由 Workbench 装配。

## 怎么用

字符串部件（按钮、输入、图标、状态环、目录、舞台外壳等）在 Plugin SDK 的 `/ui`，一份实现，插件和宿主都直接从那里导入，本包不转出（PG-055）；它们产出带 `mw-*` class 和 `data-slot` 的 HTML，样式、图标表、主题与 AI 交互部件在本包：

```ts
import { renderButton, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderIconSprite } from "@molis-ai/molis-work-design-system";

renderButton({ label: "保存", variant: "primary" });
icon("copy"); // 页面已注入 sprite 时也可以 <svg><use href="#icon-copy"></use></svg>
```

媒体预览缩放用 `window.molisMediaZoom(viewport, image, { onChange })`（`src/browser/media-zoom.ts`，VUX-32）：围绕实际看的位置缩放，平移有边界，`0` 回到适应；页面自己不再写第二套 pan/zoom。

状态统一用 `renderStateRing({ state, label?, size?, progress? })` 或 `renderStatusMark({ state, label })`。`state-ring-states.ts` 的 43 个状态复用 21 套环刻样式，业务词义和本地化文案仍归调用方。`doing` 静止，`running` 等实际执行状态持续运动，`round-ended` 只表示一轮结束。部分完成和中断的 `progress` 只接真实完成比例；未知时省略。不传 `size` 时环跟随所在文字（`1em + 2px`，笔画随尺寸换算），与旁边的字等高；只有单独站着的环（规格板标本、空状态的大标记）才传 `size`，页面不再给某一行的环另定尺寸（见[状态与标签](../../docs/design/DESIGN.md#components)）。

客户端与插件公开脚本保留原文；宿主沿统一 HTTP 资源入口用 esbuild 压缩交付程序，状态文字与模板字符串内容不改变。

动态界面可把 `data-mw-state` 写在已有的状态文字容器上；共享增强会插入环刻，支持后续状态、真实比例和 `textContent` 更新。状态环尺寸由共享实现决定，显式尺寸用于独立标记与标本对照。图标旁已有文案时无需重复 `label`。`VISUAL_FOUNDATION_CLIENT_SCRIPT` 包含增强；不加载整个 foundation 的 Home 插件页面单独挂 `STATE_RING_CLIENT_SCRIPT`。样式随 `PRIMITIVE_STYLES`。减少动效、离屏、隐藏和卸载的生命周期由共享实现处理，插件不各自启动动画。

状态徽标 `InteractionBadge.state` 可传入精确的环刻状态，例如结果未知用 `verify`、失效用 `stale`；不传时只按已有 `tone` 使用通用表现。业务文案由调用方保留，颜色不作为成功或执行中的证据。

AI 交互部件（`renderInteractionQuestion`、`renderInteractionOperation`、`renderInteractionOptions`、`renderInteractionNextSteps`、`renderInteractionComposerTarget`）只做呈现：调用方把自己的记录（Agent 的等待问题、操作卡、插件的「需要补充」结果）转换成展示参数，读人的文字都由调用方给。页面要用它们时自己加载 `INTERACTION_STYLES`；它故意不在 `PRIMITIVE_STYLES` 里，因为那里每加 1 字节，冻结的页面资源里要付约 6 字节。产品采用时，在同一个改动里删掉被替换的旧渲染（跨插件 AI 交互需求书的 P2）。

共享控件的选择和组合见[设计指南](../../docs/design/DESIGN.md#components)。改动时在开发模式的 `/__ui/catalog` 对照实际部件，达标的共享变体和交互补到 [tooling/design-board](../../tooling/design-board/README.md)。产品专用排版留在所属页面。

组件板只是开发工具，不进产品（`BLIND-27`）：设计系统这一半的组件板代码已独立到开发专用工作区包 `tooling/design-board`（`@molis-ai/molis-work-design-board`，服务端标本、示例区块与 `tooling/design-board/src/browser/` 的示范程序），仅通过 `devDependencies` 给宿主、工作台与测试引用，不进入 `packages/design-system` 产物、Home 安装、桌面载荷或 npm 包；宿主只在开发者模式下按需加载它。板上的文件从 `@molis-ai/molis-work-design-system` 与 `@molis-ai/molis-work-design-system/browser` 取产品部件；产品代码不 import 组件板包，产品用的部件与样式也不放进组件板（例如外观卡在 `src/primitives/look-parts.ts`、条目行与输入框的组合样式在 `src/styles/patterns.ts`、技能包的样式在 `src/styles/skill-packs.ts`）。

页面仍注入 `THEME_BOOTSTRAP_SCRIPT`、基础样式、`TYPEFACE_STYLES` 和 `renderIconSprite()`。规格板等独立消费者使用完整的 `VISUAL_FOUNDATION_STYLES`（含 Coss / Primitive）；三张产品表在 [apps/workbench/src/page-assets.ts](../../apps/workbench/src/page-assets.ts) 使用不含这两层的 `VISUAL_FOUNDATION_PAGE_STYLES`，只在原来的页面 CSS 末尾覆盖位置装配一次 Coss / Primitive / Typeface，最后接 `CRAFT_FINISH_STYLES`（Soft Workbench 终层），让 `mw-*` 和终层盖住中间插入的产品规则。对照装配入口 [apps/workbench/src/renderer.ts](../../apps/workbench/src/renderer.ts)。

## 文件

公开入口：[src/index.ts](src/index.ts)。浏览器安全的叶子工具（浮层放置、跟随滚动）在 Plugin SDK 的 `/browser`（[floating 的源码](../plugin-sdk/src/browser.ts)），不在本包。生产只从包入口导入，不要深层 import 到 `src/`。

| 路径 | 用途 |
| --- | --- |
| [src/primitives/](src/primitives) | HTML helper：按钮、字段、浮层、导航、布局、目录、日历、Catalog |
| [src/styles/primitives.ts](src/styles/primitives.ts) | `mw-*` CSS |
| [resources/](resources) | token 的唯一来源。[ui-spec.json](resources/ui-spec.json) 声明角色、约束和组件元数据。[skins/](resources/skins) 定义内置皮肤的颜色、阴影、圆角与动效。[fonts/](resources/fonts) 定义字族、字重、字号、字距、行高与 `@font-face`。[registry.json](resources/registry.json) 登记发行路径和加载时机，字体还登记摘要与许可。 |
| [src/baseline.ts](src/baseline.ts) | 模块初始化读这 4 个文件，走 SDK `/ui` 的解析器，错了抛 `ui.baseline_invalid`（带文件和字段）；导出解析好的基线（`BASELINE_SKIN`、`BASELINE_FONT`、`BASELINE_SPEC`、`BASELINE_REGISTRY`）和写回 CSS 文字的 `baselineToken` 等。读文件，不进浏览器打包 |
| [src/palette.ts](src/palette.ts) | 把基线写回 CSS 文字：`renderShellTokens(theme)`（面、字色、状态、阴影、遮罩）、`renderShapeTokens()`（圆角、焦点、动效、图标尺寸）、`renderControlMetrics()`（控件高度，只在早层声明）；14 色相与插件表只留 `id`、`label`、`role` 给组件板，不存值 |
| [src/icons.ts](src/icons.ts) | 导航、动作、对象的 Lucide 库与 sprite；status-* 转到共享环刻 |
| [src/state-ring-client.ts](src/state-ring-client.ts) | 环刻的浏览器增强；静态呈现、状态映射与几何在 Plugin SDK 的 `/ui`（[state-ring.ts](../plugin-sdk/src/ui/state-ring.ts)） |
| [src/typeface.ts](src/typeface.ts)、[fonts/](fonts) | `FONT_STACK`（Inter Variable 优先，后续字体按语言与本机可用字体回退）、`MONO_FONT_STACK`、字重角色变量，都从 `resources/fonts/system-sans.json` 算出来；字体文件路径 `interVariableFontFilePath()`、`notoSansScFontFilePath()` 给 Local Host |
| [src/visual-foundation.ts](src/visual-foundation.ts) | 主题/密度/分层样式入口 |
| [src/styles/](src/styles) | 工作台、设置、标题栏等表面层 |
| [src/styles/craft-finish.ts](src/styles/craft-finish.ts) | Soft Workbench 终层（模块名沿用）：桌面与工作面、外壳控件、抬升/圆角/动效 token、提示气泡、`molisCraft` 的完成、落地、轮到你、前进返回与对象走过去。按 `BLIND-27` 已重新合为单文件，保留原先的完整样式级联顺序。配套的浏览器行为（`CRAFT_FINISH_CLIENT_SCRIPT`、`window.molisCraft`）在 [src/browser/craft-finish.ts](src/browser/craft-finish.ts)，构建时由 esbuild 打包为 `dist/craft-finish-client.js` |
| [src/primitives/workspace-frame.ts](src/primitives/workspace-frame.ts)、[src/styles/workspace-frame.ts](src/styles/workspace-frame.ts) | 工作台骨架的部件（决定 101）：文字目录、右边一列和里面的块、左下三个圆、输入框、右下六格。只有标记和样式，行为由工作台负责（`apps/workbench/src/browser/shell/`）。输入框是 [src/primitives/capsule.ts](src/primitives/capsule.ts) 与 [src/styles/capsule-composer.ts](src/styles/capsule-composer.ts)，产品、到达页和组件板同一份 |
| [src/styles/task-board.ts](src/styles/task-board.ts) | 对话任务板、会话标签、路径和过程页的样式（91-2T），渲染函数在 [Plugin SDK 的 `/ui`](../plugin-sdk/src/ui/task-board.ts)。插件页面在 Manifest 声明 `style_features: ["task-board"]` 才加载 |
| [src/styles/touch-targets.ts](src/styles/touch-targets.ts) | 助理对话与它打开的内容的触控尺寸，跟在 craft-finish 后面：手机宽度或 `pointer: coarse` 的窗口里是 44px 目标。底栏的圆和工具、输入框各在自己的样式里定触控尺寸 |
| [src/monogram.ts](src/monogram.ts) | 项目徽标：首字母 + 由项目 id 决定的色相 |
| [src/interaction.ts](src/interaction.ts)、[src/styles/interaction.ts](src/styles/interaction.ts) | AI 交互部件：问卷（混合字段、推荐理由、逐字段错误）、选项组、操作卡（作用对象与版本、参数预览、状态、结果）、输入框旁的下一步。只收展示参数（`Interaction*View`），用 `data-ix-*` 钩子接行为；样式 `INTERACTION_STYLES` 单独导出，不在共享页面样式表里 |
| [src/interaction-client.ts](src/interaction-client.ts) | 上面这些部件的浏览器端行为：`createInteractionClient(root, host)`（读写字段值、选项与对象切换、单选的箭头键与单一 Tab 停靠、步进器上下界、日历弹层、回车跳项与 ⌘/Ctrl+回车提交、中文输入法组合中不报变化、逐字段错误；对象引用题的搜索框：人停止打字 250 ms 后才调调用方给的 `host.references(source, query)`，只认最后一次的结果，结果是可用箭头键、回车、Esc 操作的列表，选中的对象成为可去掉的标签，多选到上限就停）。由三个不依赖 import 的函数组成，`INTERACTION_CLIENT_SCRIPT` 是它们拼成的脚本表达式，供不能 import 的插件客户端工厂内嵌；浏览器侧目前只能用这个字符串导出，不能从包根 import `createInteractionClient`，因为包根会带进只给 node 用的模块；不存任何值，值归调用方，写入从不夺走正在输入的字段 |
| [src/unsaved-inputs.ts](src/unsaved-inputs.ts) | 切语言前要不要问一次（总规范第 93 条）：`watchTypedInputs()` 记下人敲过字的框，`editedInputs(root)` 看有没有敲过、`value !== defaultValue`、不在 `[data-draft-kept]` 里的文本框，`declaredUnsaved(root)` 读 `unsaved` 声明。叶子文件，经子路径 `@molis-ai/molis-work-design-system/unsaved-inputs` 给工作台、插件框与 `/im` 页取同一份 |
| [tooling/design-board/src/catalog-examples.ts](../../tooling/design-board/src/catalog-examples.ts)、[tooling/design-board/src/interaction-example.ts](../../tooling/design-board/src/interaction-example.ts) | 组件板的示例区块（插件页面组合、AI 交互），位于开发专用包 `tooling/design-board` |
| [Plugin SDK 的 browser.ts](../plugin-sdk/src/browser.ts) | 浮层放在哪：`placeFloating`（上、下、旁，留边距；上下那一半是 `placeStacked`，页面程序带的是它）、`placeOverlay`（在给定舞台里放，不超过自己的 CSS 上限）、`pinAt`（窗格成了 fixed 参照盒时按差值校正）、`followScroll`、`scrollShouldFollow`。叶子文件：没有 import，不碰 Node；经子路径 `@molis-ai/molis-work-plugin-sdk/browser` 给页面包（Pages 编辑器）单独取用，设计系统的包根入口带 Node 模块，不能进浏览器包 |
| [src/context-toolbar.ts](src/context-toolbar.ts)、[src/context-tools.ts](src/context-tools.ts)、[src/floating-source.ts](src/floating-source.ts)、[tooling/design-board/src/context-toolbar-example.ts](../../tooling/design-board/src/context-toolbar-example.ts) | 情境浮条：页面程序（`CONTEXT_TOOLBAR_CLIENT_SCRIPT`，同一份放置函数以源码形式带进去）与样式（`CONTEXT_TOOLBAR_STYLES`，只用令牌，工作台把它放进自己的样式表，不进共享样式表）、插件发布的工具的清洗（`sanitizeContextTools`，有界封闭）、以及组件板的一节（位于 `tooling/design-board`，样式与示范程序内联在该节）。页面程序在发给浏览器前过 `compactScript`（[src/compact-script.ts](src/compact-script.ts)：去掉缩进、空行和整行注释，不并行、不改语句）：写源码的人照常缩进和写注释，页面不为它们付字节；含多行字符串或模板字面量的程序不要过它。三个页面事件 `molis:context-tools`、`molis:context-panel-open`、`molis:context-tool-invoke` 在事件登记表里归 `context-toolbar` |

## 硬规则

[通用设计指南](../../docs/design/DESIGN.md)维护视觉、交互和组件选择。这里说明共享实现的边界。

- 栈保持 HTML Slot。新控件用 `render*` / `mw-*`，随共用令牌适应所有内置皮肤。
- **token 只从基线文件来（`resources/`，经 `src/baseline.ts`）。** 组件规则里不写 hex，不在后面的层重新声明同名 token 换个数，不用 `!important` 或按插件覆盖去"压"前面的规则——改源头。四个高度由皮肤写：`--sheet-shadow` 是纸，`--lift-1` 是纸上的小件，`--lift-2` 是正在写和要决定的，`--lift-3` 是浮层；浅色里 `--page` 和 `--paper` 同色，分区只靠这四个高度和留白。后层绑的别名（`--desk`、`--lift-1/2/3`）留在结构样式里，规格标 `alias_of`，非基线皮肤写它会被拒。
- `--control-h` 在早层声明，密度与触控规则据此生效。用 `icon("name")` 或 `#icon-name` 引用图标。颜色、形状与焦点按[外观](../../docs/design/DESIGN.md#appearance)和[焦点与可访问性](../../docs/design/DESIGN.md#focus-and-accessibility)选择。
- **焦点组的局部更新（VUX-28、VUX-36）：** 向页面追加普通正文时，不能因变更的父节点是 `body` 就重新测量全页焦点组；这会把大段代码的布局成本带进无关的键盘维护。`roving-focus` 对子节点增删只标记父节点所属的组，新增子树和属性变化仍检查其中受影响的组；删除、重排、隐藏祖先、禁用与选择变化后仍保留一个有效 Tab 停靠点。本次只收紧已有 DOM 观察范围，不改代码着色、键盘语义或性能门槛。
- 动效语义见[设计指南](../../docs/design/DESIGN.md#motion)。`src/styles/motion.ts` 装配 `craft-rise`、`craft-fade-in`、`craft-drop` 和 `craft-rise-from-bar`。使用共享 `molisCraft` 的 `celebrate`、`land`、`ask`、`turn`、`carry` 表达完成、到达、等待用户、进退与对象转移。状态环由共享组件管理。
- **菜单关闭与流式成本（VUX-36、VUX-22）：** `styles/motion.ts` 拥有完整菜单生命周期样式与选择器，craft 层在原位置装配；`details` 菜单的入退场共用可中断的 opacity/transform 过渡（进入 250ms、退出 130ms；反向按进度缩短），入场中关闭也只能逐渐变淡。底栏导航保留朝触发点的方向。关闭立即禁止点击，并仅在 130ms 内保留内容盒；普通折叠、非 details 的 popover 和 Assistant 保留原路径。复用 #1042 的父菜单自定义属性与独立伪元素规则，继续按现有菜单子元素识别动态菜单，不再使用带 `:has()` 的 `::details-content` 选择器。短合同见 [visual-ui-experience](../../specs/visual-ui-experience/spec.md#bezier-timing)。
- **不画滚动条。** `HIDDEN_SCROLLBAR_STYLES`（`src/styles/scrollbars.ts`）在每一页把滚动条藏起来，滚动照常；强制颜色下系统滚动条回来。别处不写 `scrollbar-width`、`scrollbar-color`、`::-webkit-scrollbar`；不在共有样式表里的页面（IM、接续页等）自己带上这条。
- 选择组用 `renderChoice` / `mw-choice`。控件交互与原生语义见[设计指南](../../docs/design/DESIGN.md#components)。
- Shelf 阅读面通过 `--content-*` / `--da-*` 别名到同一套 token；`--mark-*` 五色只作文件类型小标签。
- 这里不拥有业务数据、路由或 Goal 状态。改共享样式要看真实页面、深浅色、紧凑密度和窄屏，编译通过不等于视觉通过。

## 本地开发

在**仓库根目录**执行。改源码后必须编进 `dist`，预览和测试读的是包导出，不是 `src/`。

```bash
./node_modules/.bin/tsc -p packages/design-system
node scripts/run-tests.mjs tests/primitives.test.ts tests/visual-foundation.test.ts tests/coss-control-language.test.ts
```

隔离预览（不要动用户 4180）：

```bash
node --import tsx apps/desktop/launchers/web/server.ts --port 4182 --home /tmp/molis-ui-catalog-isolated-home
```

然后打开 `http://127.0.0.1:4182/__ui/catalog`。这里使用专用临时 Home，换端口不会隔离真实 Home。

## 开发要求

浏览器页面从 `/navigation` 复用规格板的页签和分段控件。调用方给出选中状态、事件和标签 ID，控件负责生成标记与无障碍状态。

生成插件组件的 `requiredText` 在原生 invalid 事件中显示，不取消 required 或调用后端。读取失败替换旧内容为通用错误与真实重试按钮，保留表单草稿；`refresh(componentId?)` 可只刷新绑定读取的一个组件，读取快照观察不发请求。

- 负责：设计令牌、控件、图标、主题与无障碍基础。
- 不负责：产品页业务决定、插件状态、路由。
- 公开入口：`@molis-ai/molis-work-design-system`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/ui`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（页面部件 `/ui`、`/browser`、`/page-globals`，设计系统的样式与图标表依它的类名与图标名；基线文件走 `/ui` 的解析器）；第三方依赖见 `package.json`。方向：平台包只依赖 contracts/platform 与更低层平台包（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 令牌的值只在 `resources/` 的基线文件里，`palette.ts`、`typeface.ts`、`styles/foundation.ts`、`styles/craft-finish.ts` 的令牌声明处不写值（FSS-56，`tests/ui-baseline.test.ts`）；公开令牌名是 `tests/fixtures/baseline-token-names.json` 冻结的 194 个，加令牌同时改规格、基线皮肤和这份名单。基线坏了宿主起不来，这是构建缺陷，由这个测试在 CI 里挡住。
  - 随产品发行的文件在 `resources/registry.json` 有一行，`resources/`、`fonts/` 下没有行的文件失败（`fonts/README.md`、`registry.json` 自己除外）；换字体文件要同时改它的 `sha256`；`route` 和 `apps/local-host/src/web-assets.ts` 的字面量一致（FSS-58，`tests/ui-resources.test.ts`）。
  - 服务端 HTML 的文字和属性值使用本包 `escapeHtml`，先处理 `&`，并覆盖单双引号；受信 HTML 槽与 JSON 脚本编码由各自合同处理。
  - 生产从包名或公开的 `/unsaved-inputs` 导入，浮层工具从 `@molis-ai/molis-work-plugin-sdk/browser` 导入。改源码后编进 `dist`，预览和测试读的是包导出。浮层工具保持浏览器可用（`tests/design-system-floating.test.ts` 看住）。
  - 「呈现形态」用 SDK `renderPresentationForm` 画同一对象的名字片、行、卡片和速览。形态样式在 `src/styles/presentation.ts`，组件板按宽度把同一段速览装进浮层或底部单。主人颜色按规范插件 id 选现成语义色，只给插件色块和色带。组件板上的控件用于本页定位和速览。变更这条路径跑 `node scripts/run-tests.mjs tests/presentation-forms.test.ts`。
  - 控件、焦点与动效按[设计指南](../../docs/design/DESIGN.md#interaction)实现。`--motion-*` 是旧别名，新规则引用 `--dur-*` 与 `--ease-*`。
  - 进入工作台之前的页面用到的部件（`mw-wordmark`、`mw-caption`、`mw-steps`、`mw-progress-track`、`mw-bar-context`、`mw-bar-status`、`mw-file-kind/row/group`、`mw-brief`、按钮上的 `mw-btn__key`）在这里定义，规格板的「到达」一节各有标本；页面（`apps/workbench/src/arrival/`）只排版，不重画。打字与飞入动效是一段脚本（`ARRIVAL_MOTION_CLIENT_SCRIPT`），在减少动态效果与自动化下静止。
  - 接住「内容在别处变了」的四个标本（`/__ui/catalog` 的 `#alert-actions`、`#kept`、`#step-dot`、`#field-wash`，`tooling/design-board/src/catalog-keep-edits.ts`）：样式是 `KEEP_EDITS_STYLES`（`src/styles/keep-edits.ts`），在工作台与设置两张页面样式表里（N14 的规则编辑器与 Feed 规则页用它们），组件板不另留一份；字段变体的选择器把属性写两遍，比 `[data-craft-new]::after` 高一级，不靠在样式表里的先后；提示里的按钮只有 `mw-alert__actions` 这一种写法，页面不另写一份。字段到达光是 `data-craft-new="field"`，时长和曲线与列表行的到达光相同，只换半透明的底色。改了这几节加跑：`node scripts/run-tests.mjs tests/keep-edits-parts.test.ts`。
  - AI 交互部件只收展示参数，不认识 Run、回执或授权；读人的文字由调用方给。浏览器端行为（`interaction-client.ts`）只读写 DOM、不存值；它的函数各自不依赖 import，改它要保持这一点。`INTERACTION_STYLES` 只用令牌，不进共享页面样式表，直到产品真正采用。
  - 选外观的三个标本（`/__ui/catalog` 的 `#look-card`、`#look-proof`、`#look-fade`，部件在 `src/primitives/look-parts.ts` 与 `src/styles/look-parts.ts`，设置 › 界面与语言页画它们；板上的样本外观与淡入示范在 `tooling/design-board/src/catalog-appearance*.ts`、`tooling/design-board/src/browser/catalog-appearance.ts`）：渲染函数不进 SDK。一套外观的令牌只从基线文件来（`baseline.ts` 加 SDK 的 `resolveSkin`），源码里不写色值或数值；整页换外观要把令牌也写给 `html > body`（页面各层在 `body.settings-page` 等上又写了一遍）。换外观的淡入是 View Transition，时长 `--dur-move`、曲线 `--ease-quint`，`html[data-craft-still]`、系统要求减少动态效果、标签页在后台时直接换。改了这几节加跑：`node scripts/run-tests.mjs tests/appearance-parts.test.ts`。
  - 设计语言一章（`/__ui/catalog` 的 `#language`、`#pairing`、`#zones` 和 `#motion` 开头的动效语法，`tooling/design-board/src/catalog-language.ts`、`tooling/design-board/src/browser/catalog-language.ts`）：每一屏回答的三个问题、颜色的温度表、当前主题下字在面上的实测对比度、分区用哪一层面和哪一种动效。目录按章分组并带「找标本」输入框；新增一节时用 `chapter()` 放进所属的章。样式只在组件板（`LANGUAGE_BOARD_STYLES`）。
  - 工作记录的两个标本（`/__ui/catalog` 的 `#kind-mark`、`#category-bar`，`src/primitives/work-records.ts`、`tooling/design-board/src/catalog-work-records.ts`）：种类色标记用五种 `--mark-*` 色（`blue`、`plum`、`slate`、`ochre`、`clay`）配不同图标区分五类记录，省略 `hue` 时退回中性 `mw-mark`；分类条只把正值段画进 8px 轨道，图例保留全部分类名称与等宽数字。强制颜色下保持可见边框与填充，不靠颜色单独表达含义。改了这两节加跑：`node scripts/run-tests.mjs tests/work-records-board.test.ts`。
- 共用 select 增强器保留原字段显式的 `aria-required`；没有声明时才跟随原生 `required`，不改变原表单的提交校验。
- 运行前构建：`pnpm --filter @molis-ai/molis-work-design-system run build`；若改过源码或共享依赖，先在仓库根目录运行 `pnpm build`。
- 改动后必跑：`node scripts/run-tests.mjs tests/ui-baseline.test.ts tests/ui-resources.test.ts tests/style-has-scope.test.ts tests/coss-control-language.test.ts tests/visual-foundation.test.ts tests/design-system-giants.test.ts tests/arrival-components.test.ts tests/interaction-components.test.ts tests/design-system-floating.test.ts tests/context-toolbar.test.ts`
- 改了基线文件、`package.json` 的 `files` 或字体路径加跑（需要先 `pnpm build`，会真装一次到临时 Home）：`node scripts/run-tests.mjs tests/ui-baseline-release.test.ts`。只改结构、不改取值时，生成的 CSS 要一字不差（`page-assets` 只比长度，看不出色值错位），做法见 [a-section-contract.md](../../specs/font-and-skin-system/a-section-contract.md) 第 8.1 节。
- 改到外壳控件的尺寸时，用隔离测试浏览器加跑 `node scripts/run-tests.mjs tests/touch-targets.e2e.test.ts`，按[触控与桌面约定](../../docs/design/DESIGN.md#focus-and-accessibility)检查。
- 相关手册：[DESIGN.md](../../docs/design/DESIGN.md)、[specs/craft-finish/spec.md](../../specs/craft-finish/spec.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [DESIGN.md](../../docs/design/DESIGN.md)：统一设计指南，涵盖场景、控件选择、视觉与交互验证
- [Soft Workbench 迁移记录](../../specs/archive/soft-workbench-rollout/spec.md)与[清单](../../specs/archive/soft-workbench-rollout/inventory.md)
- [UI Platform](../../docs/platform/UI-PLATFORM.md)：Workbench / UI Host / Design System 分工
- [SSOT 索引](../../docs/SSOT-MATRIX.md)

当前行为以本包公开入口、组件板、调用方和对应测试为准。Coss 全表落地过程见 `specs/archive/coss-primitive-library/spec.md`，Soft Workbench 迁移见 `specs/archive/soft-workbench-rollout/`；那些是任务书，不是用法手册。

The context toolbar accepts all groups and tools the owner declares and preserves their labels. Responsive overflow moves tools into the menu.
