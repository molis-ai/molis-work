# 第 113 批 U1 动态目录执行报告（写手 Codex）

**目录与页签的实现已落在工作树，U1 尚差隐藏分屏的逐出优先级。** 工作台已从同一份客户端目录取得插件图标，保留完整的声明文字、视图、伙伴与依赖说明。目录已传递每个视图的 `keep_alive`，实际逐出排序仍只看最近显示时间。回归用例已写入原有文件，受沙箱限制，运行器未进入用例。

工作树 `113-u1-1205`，分支 `u/113-u1-dir-1205`，基线 `2369816e196c`，Node `24.15.0`。改动以未提交 diff 交给统筹。履约依据为总规格 §5.6、§5.8、§5.9，U 线方案 U1，以及 C1 视图合同。以下行号相对本工作树。

## 实现与删除

| 文件与行 | 改动 |
| --- | --- |
| `apps/workbench/src/plugin-directory.ts:14`、`:22`、`:51`、`:76` | 清理文字时保留完整内容，逐项处理全部条目、视图、伙伴和依赖理由。保留标识规则、控制字符清理、输出转义、设计系统图标名校验。 |
| `apps/workbench/src/plugin-directory.ts:106`、`:127`、`:154` | 客户端目录每项带 `icon` 和 `keep_alive_views`。后者按声明顺序列出明确设置为 `true` 的视图 ID。首页取 `home`、市场取 `grid`、其余平台导航取自身声明的 `glyph`，与所有插件写入同一个 `data-plugin-directory`。 |
| `apps/workbench/src/plugin-catalog.ts:367`、`apps/workbench/src/index.ts:50` | 删除 `pluginTabGlyphs()` 的实现和公共导出，取消构建期页签图标表的来源。 |
| `apps/workbench/src/primitive-catalog.ts:62`、`:68` | 组件板用目录图标与对应名称配对。仅在设置中展示的“角色”示例保留其设置图标。 |
| `apps/workbench/src/scripts/client/tab-workspace.ts:34`、`:40`、`:63`、`:229`、`:238`、`:392`、`:736` | 删除 `PLUGIN_TAB_ICON` 和扫描已安装页面、借用其他插件图标的兜底。页签用 `iconOf(id)` 读取当前目录，打开、深链和菜单按目录识别插件。已有插件变更事件换入新目录后，图标查询随之更新。第 34 行另外四份表留待 U3。 |
| `apps/workbench/src/scripts/client/tab-workspace-strip.ts:17`、`apps/workbench/src/scripts/client/tab-workspace-plugins.ts:4` | 页签和右侧窗格用目录图标，取消从导航图标复制状态环的分支，避免覆盖舞台图标。设置页识别改用目录。U3 的失效中继未改。 |
| `apps/workbench/src/scripts/client/tab-workspace-menus.ts:174`、`:188`、`:267` | **唯一额外改动的源码文件。** “＋”的打开项、最近打开、所有页签原来调用已删除的图标函数，三处都改调 `iconOf`。 |
| `apps/workbench/src/plugin-frame.ts:26` | 删除外装舞台的 `data-installed-plugin-icon` 属性。外装页签走同一份目录。 |
| `skills/molis-plugin-dev/ui.md:62` | 把原来分散的图标说明和旧截字说明收进英文 “Icons and views”。写清打开视图的图标、保活偏好、完整名称和 CSS 溢出处理。 |

同步删除了只认旧长度、旧条数、旧图标表字面量或旧舞台属性的清单内断言。图标表存的是图标名，删除它没有产生需要统筹清理的三语词条。

## 打开插件时取哪个视图

`apps/workbench/src/plugin-directory.ts:139` 按 Manifest 声明顺序取第一个 `stage`。没有 `stage` 时取第一个 `navigator`。只读取这个选中视图的 `icon`。缺视图、缺图标或图标名未登记时用 `package`。例如 Goals 的导航仍显示 `target`，其舞台没有声明图标，页签因此显示 `package`（`plugins/native/goals/src/manifest.ts:110`、`:112`）。

基线已有 `apps/workbench/src/declared-stages.ts:16` 的 `stageOpeningView(manifest)`，参数是完整 `PluginManifest`。目录只持有投影过的 `ui.views`，因此本刀在视图数组上采用相同取法。统筹合 X1 时可让两处共用接受视图列表的选择函数。

## 放开限制

| 旧限制 | 现在的行为与依据 |
| --- | --- |
| `MAX_ENTRIES = 200` | 遍历所有插件目录条目。依据 AGENTS「严禁静默截断插件数据」。 |
| `MAX_VIEWS = 32` | 处理每个插件的全部视图。依据 AGENTS「严禁静默截断插件数据」。 |
| `MAX_COMPANIONS = 32` | 全部有效伙伴去重后保留，依赖子集基于完整伙伴集合计算。依据 AGENTS「严禁静默截断插件数据」。 |
| 依赖理由映射另有一处 `.slice(0, MAX_COMPANIONS)` | 每条有效理由都保留。该处与前三处合计四处数量截断。依据 AGENTS「严禁静默截断插件数据」。 |
| 插件名、视图标题、起点标题 80 字，摘要 120 字 | 删除长度参数，保留清理过的全文。依据 AGENTS「严禁静默截断插件数据（视觉溢出仅归 CSS）」。 |
| 创建入口标题和标签 40 字，起点提示和依赖理由 200 字 | 删除字符切片，CSS 控制占用空间。依据 AGENTS「严禁静默截断插件数据（视觉溢出仅归 CSS）」。 |

`plugin-directory.ts:10` 的 `KEY` 仍校验写进属性和选择器的标识。正文里的 C0 控制字符和 DEL 替换为空格，首尾空白清除。这里涉及的是工作台插件目录。本机文件夹读取器 `apps/local-host/src/plugin-directory-read.ts:6` 的 1,000 条规则留在原处。

## 验证结果

| 检查 | 实际结果 |
| --- | --- |
| `git diff --check` | 通过。工作树中共 9 个工作台源码、1 份 Skill 手册、8 个既有测试文件有改动。 |
| API 快照检查、`pnpm api:update` | 通过。检查 129 份快照、5,964 项声明，更新命令实际写入 0、删除 0。当前快照清单未收录该 workbench 根导出。 |
| `pnpm --filter @molis-ai/molis-work-app-workbench exec tsc -p tsconfig.json --noEmit` | 未通过。当前工作树缺 workbench、contracts、ui-host 的 `dist`，标准解析报告缺导出与旧类型差异，例如 `plugin_uuid`。按任务约束未执行构建。 |
| 源码类型对照（TypeScript 内存解析，禁用输出） | 对 17 个变动 TS 文件按当前源码解析公开包入口，对照同一配置下的 HEAD。9 个工作台源码文件均无诊断。测试诊断由 13 条降至 10 条，新增 0 条。余下 2 条在 immersive e2e（既有 `runs`），8 条在 market catalog（既有 `L`）。 |
| `node scripts/run-tests.mjs tests/plugin-catalog-registry.test.ts` | 运行器在 `scripts/ci-linux-probe/run.mjs:26` 申请回环端口时返回 `listen EPERM 127.0.0.1`。没有用例开始执行，也没有获得任何 `S-` 用例的运行结果。 |

## 统筹构建后需要运行的测试

| 文件与行 | 覆盖行为 |
| --- | --- |
| `tests/plugin-directory.test.ts:134`、`:149`、`:159`、`:266` | 检查全部 201 个插件的实际导航条目，以及第 201 个插件的全部 33 个视图（1 个导航、32 个侧栏）。还检查含 emoji 的长文字、控制字符、完整伙伴和依赖说明，以及原有标识与转义约束。 |
| `tests/home-plugin-stage-pages.test.ts:51` | 外装包按 Manifest 投影，验证舞台和导航图标不同时的选择、缺失和未知图标、只有侧视图的情况、逐视图保活偏好。 |
| `tests/immersive-workbench.e2e.test.ts:14` | 使用现有隔离浏览器与安装 fixture，通过预览、确认安装、深链打开包，检查可见页签 SVG 为舞台的 `book`；导航声明的是 `status-done`。需在支持该安装 fixture 的 macOS 环境执行。 |
| `tests/plugin-catalog-registry.test.ts:78` | 核对四个平台面的图标，以及多个舞台按声明顺序选择，导航仍显示自身图标。 |
| `tests/plugin-hue-declaration.test.ts:44`、`:109` | 核对目录颜色、组件板把插件名称和正确图标配对。 |
| `tests/plugin-market-catalog.test.ts:77` | 从实际目录检查 Feed、Inbox 页签图标。 |
| `tests/characters-appearance.test.ts:41` | 设置页“角色”保留设置图标，插件目录里没有同名导航项。 |
| `tests/soft-workbench-refinement.test.ts:24` | 检查随应用提供的视图图标、AI 保留图标，以及未声明图标时共用 `package` 的行为。 |

## 缺口与存疑

1. **U1 待实现的验收项是隐藏分屏逐出。** `apps/workbench/src/scripts/client/tab-workspace.ts:370` 定义预算 4，真正的消费者是写入清单外的 `apps/workbench/src/scripts/client/pane-clones.ts:151`。该文件第 174 行按最近显示时间排序，第 175 行取超出预算的隐藏副本逐出。统筹需在此按实际视图的 `keep_alive` 分组，同组内保留最近使用顺序。`tab-workspace-panes.ts:329` 允许未显式选视图时记录空值，默认打开应认到相应舞台；同插件只有某个侧视图声明保活时，不能把全部视图都标为保活。验收可让较久未看的保活视图与较新的普通视图一起超过预算，核对前者保留、普通视图被逐出，再检查全是保活视图时预算仍为 4。
2. **两个清单外的旧断言需由统筹更新并运行。** `tests/home-plugin-stage-navigation.test.ts:108`、`:109` 直接查已删除的舞台图标属性。`tests/plugin-artifact-schemas.test.ts:18` 要求空插件目录只含 artifacts、sessions 且逐字段等于旧形状。这两处与现实现有明确冲突，由静态核对发现。
3. **宿主仍传入旧图标参数。** `apps/local-host/src/installed-plugin-http.ts:76` 仍计算舞台图标。`apps/local-host/src/workbench-renderer.ts:26`、`:32` 仍记述和传递 `icon`。工作台 `plugin-frame.ts:23` 的可选入参类型暂能接收该字段，渲染已不读取它。统筹清理宿主调用时可一并删除这个类型字段。
4. **工作台全文展示与上游 Manifest 校验作用于不同入口。** `packages/plugin-sdk/src/manifest.ts:169`、`:174` 仍会拒绝超过 120 字的 Manifest 原文 `summary`。本刀保证目录收到的摘要和译文完整通过；新包原文能否超过 120 字要由 SDK 所属线处理。

## 第二轮

三项改动已落在工作树，尚未提交。隐藏分屏现在优先保留实际视图声明了 `keep_alive` 的副本。全工作台合计最多保留 4 个隐藏副本。两栏源码验证已通过，构建和真实宿主、浏览器回归待统筹运行。

### 改动位置

| 文件与行 | 本轮改动 |
| --- | --- |
| `apps/workbench/src/plugin-directory.ts:111`、`:141`、`:145` | 客户端目录携带默认打开视图的 ID `opening_view`。它和页签图标取自同一个视图，按声明顺序先取第一个 `stage`，缺少舞台时取第一个 `navigator`。只有侧视图时省略此字段。 |
| `apps/workbench/src/scripts/client/tab-workspace-panes.ts:329`、`:335`，`apps/workbench/src/scripts/client/pane-clones.ts:151`、`:159`、`:194` | 副本显示时记住所属插件、显式视图或当时的默认视图，以及本次使用的先后顺序。超过预算时按当前目录核对该视图 ID，先逐出普通副本，同组内最久未用的先出。两次切换即使落在同一毫秒也能排序。已关闭页签的副本仍立即释放。 |
| `apps/workbench/src/scripts/client/tab-workspace.ts` 原第 370 行，现归 `apps/workbench/src/scripts/client/pane-clones.ts:152` | 将唯一的预算常量移到逐出逻辑旁，值为 4。原来用于排序的 DOM 属性 `data-shown-at` 也已移除。 |
| `apps/local-host/src/installed-plugin-http.ts:76`、`apps/local-host/src/workbench-renderer.ts:26`、`:29`、`:31`、`apps/workbench/src/plugin-frame.ts:23` | 删除宿主挑选舞台图标的计算、传参、旧说明及两层参数类型中的 `icon`。舞台仍绑定原安装身份和页面地址，页签图标由客户端目录提供。 |
| `tests/tab-workspace-view.test.ts:44`、`:73`、`:81` | 回归并入已有的分屏视图测试。用实际目录投影和客户端程序中的逐出逻辑，核对默认舞台、导航回落、显式侧视图、同插件的普通视图、再次访问的顺序，以及五个隐藏副本全声明保活时具体留下的四个副本。 |
| `tests/plugin-directory.test.ts:120`、`:122`、`:288`、`:291`、`:405` | 同步第一轮目录断言，检查实际默认视图 ID 和可选字段类型。原有文字转义、控制字符及目录字段限制继续受测。 |
| `tests/home-plugin-stage-navigation.test.ts:72`、`:99`、`:104` | `RAC-2620` 从页面里的客户端目录按舞台 ID 读取图标，分别验证安装包声明的 `book` 和未声明时的 `package`。删除查询旧舞台属性的代码。 |
| `tests/plugin-artifact-schemas.test.ts:18`、`:23` | `RAC-2340` 验证无项目插件时，页签目录只含首页、市场和平台导航中的项。分别检查它们的图标，以及成果和会话原有的对象接收标记、色相。 |

### 本轮验证

| 检查 | 结果 |
| --- | --- |
| Node 24.15.0 内存分屏验证 | 直接执行生产 `TAB_WORKSPACE_CLONES_PART`，用两栏 DOM 替身和样例目录观察实际移除的节点。混合偏好、全保活时按最近使用留四个、可见副本和原始页面继续挂载、已关闭页签立即释放，以及目录声明变更后按原先显示的视图核对，均通过。 |
| 源码类型对照 | 以工作区源码解析包入口，对照 HEAD 检查两轮改动的 13 个生产 TS 文件和 11 个测试文件。生产文件 0 条诊断，测试从 15 条降到 12 条，新增 0 条。其中导航测试 1 条、成果测试 1 条、immersive 测试 2 条、市场测试 8 条。 |
| 快照和差异 | `node scripts/gates/api-snapshot.mjs` 通过，129 份快照、5,964 项声明一致。`git diff --check` 通过。 |
| 正式测试入口 | `node scripts/run-tests.mjs tests/tab-workspace-view.test.ts` 在 `scripts/ci-linux-probe/run.mjs:26` 准备回环端口时收到 `listen EPERM 127.0.0.1`。用例执行数为 0，本轮未运行构建。 |

### 统筹构建后运行的 11 个测试文件

前八个是第一轮清单，后三个是本轮涉及的既有测试文件。导航和 immersive 中的安装场景请在支持安装夹具的 macOS 环境使用隔离测试浏览器运行。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
node scripts/run-tests.mjs \
  tests/plugin-directory.test.ts \
  tests/home-plugin-stage-pages.test.ts \
  tests/immersive-workbench.e2e.test.ts \
  tests/plugin-catalog-registry.test.ts \
  tests/plugin-hue-declaration.test.ts \
  tests/plugin-market-catalog.test.ts \
  tests/characters-appearance.test.ts \
  tests/soft-workbench-refinement.test.ts \
  tests/tab-workspace-view.test.ts \
  tests/home-plugin-stage-navigation.test.ts \
  tests/plugin-artifact-schemas.test.ts
```

### 缺口与交接

- **安全用例 `S-15` 已停在现状。** `tests/home-plugin-stage-navigation.test.ts:195`、`:196` 属于另一个用例 `RAC-2626`。源码类型检查发现既有 `TS2769`，因为 `discover()` 的静态返回类型同时允许数组和 Promise，而 `assert.rejects` 此处要求 Promise。已逐字核对整个用例与 HEAD 一致，包括必须拒绝并返回 `host.plugin_caller_invalid` 的断言。真实运行结果待统筹复核。
- 统筹仍需构建并运行上述 11 个文件，确认真实分屏和安装链路。工作台实现以未提交 diff 交付。
- `packages/plugin-sdk/src/manifest.ts:169`、`:174` 的 120 字摘要上限归另线处理。本轮 `packages/` 无改动。
