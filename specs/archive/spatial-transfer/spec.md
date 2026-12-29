> 归档（2026-12-24）：判定为**已实现**。`128-1`（#3351、#3358）、`128-2`（#3386）、`128-3`（#3412）都已合入 main；本文仍是现行的动效合同，`DESIGN.md` 与 `ui-transfer.ts` 引用它，改行为就改它。2026-12-28 已按委托完成 [STF-15 实测](../../../docs/qa/2026-12-27/eighth-pass.md)。

# 空间传递动效平台能力（Spatial Transfer · `molisCraft.transfer`）

状态：`128-1`（`#3351`、`#3358`）、`128-2`（`#3386`）、`128-3`（`#3412`）均已合入 `main`，`STF-15` 已按委托完成真页验收（2026-12-19 状态校准；方向定于 2026-12-03，需求口径与排期由用户在同日确认，见[决定 80](../../post-anticorruption-roadmap/reference/decisions.md#decision-80)）。实施排为路线书[第 128 批](../../post-anticorruption-roadmap/reference/batches/128.md)（共 3 个递进 PR：`128-1` → `128-2` → `128-3`）：`128-1` 在 [`91B-1`](../../post-anticorruption-roadmap/reference/batches/91b.md#batch-91b-item-1)（含 [`91B-0`](../../post-anticorruption-roadmap/reference/batches/91b.md#batch-91b-item-0)、[`113`](../../post-anticorruption-roadmap/reference/batches/113.md) 全部、[`111`](../../post-anticorruption-roadmap/reference/batches/111.md) 与 [`91`](../../post-anticorruption-roadmap/reference/batches/91.md)）合入后开工，先出合同、内核与 `/__ui/catalog` 可交互标本供用户亲自调完手感定样；`128-2` 落外壳锚点引擎、`srcdoc` `MessagePort` 安全快照桥接与全平台既有枢纽自动接管；`128-3` 在 `128-2` 与 [`62-1A`](../../post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-1) 合入后接通 AI 跨插件协作与端口联动 SSE `transfer_hint` 投影、同步文档与开发 Skill 并完成验收。改合同与新增页面资源须按 `AGENTS.md` 红线核对精确变更与预算。

---

## 一、已确认的口径（2026-12-03）

| 编号 | 事项 | 用户决定（2026-12-03） | 落到实处 |
| --- | --- | --- | --- |
| D-1 | 定位 | 做成平台能力，后续所有功能与插件均可平等接入 | 不只做单点动效，而是收口为标准平台能力：合同落 `packages/contracts/src/platform/ui-transfer.ts` + `dom-events.ts`，动效内核落 `packages/design-system`（`molisCraft.transfer`），跨 `srcdoc` iframe 桥接与逻辑锚点降级链落 `apps/workbench`（唯一 `spatial-transfer` 主人），经 `packages/plugin-sdk` 向所有官方、创作台与外部插件平权暴露 `host.transfer` 与零 JS 声明式 `data-mw-transfer-source` |
| D-2 | 视觉物理形态 | 原样卡片 / 缩略图再收拢成小胶囊（「整块被吸进去」的物理感） | 采用三阶段合成层编排：① 原位轻抬保留卡片/缩略图原样 → ② 抛物线飞行中平滑收拢为约 `32px` 高紧凑胶囊（保留图标/微缩图与短标题）→ ③ 尾段收束吸入终点，小图标/耳标轻弹接住（`--ease-spring`），展开列表/侧栏无缝接棒 `molisCraft.land` |
| D-3 | 超宽列表行起飞形态 | 按点击位置软夹紧成约 `280–300px` 卡片再收拢 | 避免宽屏下 `800–900px` 扁长条整体起飞显得笨重：超过 `300×180px` 的源元素按点击点/中心软夹紧为纸面卡片尺寸起飞，再自然收拢成胶囊 |
| D-4 | 后台新开标签（T-28） | 纳入默认空间传递动效 | `⌘/Ctrl`+点击或鼠标中键触发 `openBehind` 时，条目卡片收拢飞入顶栏新生成的标签耳标（溢出现有宽度时飞入 `全部标签 N`） |
| D-5 | AI 自动跨插件动作的克制度 | 仅在用户正看着该对话或产生明确写入/引用切换时播放 | 覆盖助理跨插件取用（Pull）、写入（Push，`molis:assistant-effect`）与可见分屏插件端口联动（`S16`）；同源同目标 `250ms` 内多次事件自动合并叠堆（带 `+N` 计数）；**纯后台静默定时任务不飞跃**，只更新目标锚点微亮，不干扰当前专注阅读 |
| D-6 | 排期方式 | 先出完整方案，单独建立一个批次放到合适位置实现 | 立项本 spec，在路线书新增独立批次[第 128 批](../../post-anticorruption-roadmap/reference/batches/128.md)（排在 `91B-0` + `91B-1` 之后，绝不打扰在途第 `113` 批，与 `91B-2/3`、`62`、`104`、`105` 并行，不阻塞 `114`～`126` 专项第 1 步定样；`128-1` 先出 `/__ui/catalog` 真样定手感） |

---

## 二、要解决的问题与现有动效的分工

现有 [craft-finish.ts](../../../packages/design-system/src/styles/craft-finish.ts) 与 [动效](../../../docs/design/DESIGN.md#motion) 已有 `molisCraft` 五大动作（`carry`、`land`、`turn`、`ask`、`celebrate`）和 `molisReflow`，但它们全部局限在**同一文档内或单点状态提示**，缺少跨越主工作区、二叉树分屏、`srcdoc` 插件 iframe、右侧栏、顶栏与底栏的空间因果连接。用户在把条目加入置物架、点对话产物去右侧栏阅览、跨插件搬运对象、中键后台开标签、或观察个人助理跨插件取用/写入数据时，只能靠一条短暂 Toast 去猜「东西去哪了 / 助理刚才动了哪里」。

`molisCraft.transfer` 补齐这一缺口，成为 `molisCraft` 的第 7 个标准原语：

| 原语 | 职责 | 边界 |
| --- | --- | --- |
| `molisCraft.carry` | 同文档视图替换（如列表进详情） | 替换当前视图继续用 `carry` |
| `molisCraft.land` | 新条目落入可见列表时一次雾蓝洗底 | 作为 `transfer` 落入展开列表后的承接后半拍 |
| `molisCraft.turn` / `ask` / `celebrate` | 翻页方向 / 轮到你琥珀环 / 完成时刻 | 新审批飞入「该你」卡叠落定后接一次 `ask` |
| **`molisCraft.transfer`** | **跨表面 / 跨插件 / 跨空间对象传递、收纳、引用与 AI 协作流转** | 纯展示原语，零业务副作用，绝不承载权限或状态写入 |

---

## 三、全量场景穷举矩阵（7 大类 · 31 个场景）

接入方式分三层：
- **平台自动**：外壳在既有公共通道统一拦截触发，**官方、创作台与第三方插件 0 行代码免费继承**。
- **SDK 显式**：插件或功能按需调用 `host.transfer` 或在源卡片标注 `data-mw-transfer-source`。
- **SSE 投影**：服务端、助理或插件间端口联动经外壳唯一复用 SSE（`B-09`）附带纯展示 `transfer_hint` 触发。

### A. 置物架（Shelf）双向收纳与回流

| 编号 | 场景 | 起点 | 终点（含自动降级） | 接入层 | 关联协议 / 入口 |
| :---: | --- | --- | --- | --- | --- |
| **T-01** | 任意插件条目 / 成果「加入置物架」 | 源条目卡片 / 按钮 | 右侧栏开在 Shelf → 列表顶部；否则 → 侧栏耳标 / 顶栏侧栏开关 | 平台自动 | `copy_out: true` / `system.shelf` |
| **T-02** | 主线事件卡完成态点击「放到 Shelf」 | 底栏信息列或对话中事件卡 | 同上（Shelf 列表顶部 → 侧栏耳标 → 侧栏开关） | 平台自动（稳态事件/语义锚点，不绑脆 DOM 选择器，决定 84） | `work-event-card.ts` `/api/mainline/receive` |
| **T-03** | ~~从 Shelf「发送到终端 / 发给助理」~~ | — | — | **已退役 / 移交**（[决定 84](../../post-anticorruption-roadmap/reference/decisions.md#decision-84) R-10：旧 TUI 发送已随 `113` 退役；发给助理走 T-18，发给统一终端由 [`117-10`](../../post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-10) T-31 承接） | — |
| **T-04** | 从 Shelf「存为项目资料 / 投递给插件」 | Shelf 列表卡片 | 右侧「项目资料」或目标插件分屏 → 顶栏页签 → 顶栏 `＋` | 平台自动 | `horizontal/placement` / Shelf 保存流 |
| **T-05** | 外部文件经桌面投放轮盘 / 拖放落入 Shelf | 释放点 / 轮盘位置 | Shelf 列表顶部 → 侧栏开关 | 归属 [`119-3`](../../post-anticorruption-roadmap/reference/batches/119.md#batch-119-item-3) / [`119-6`](../../post-anticorruption-roadmap/reference/batches/119.md#batch-119-item-6)（决定 84 R-10，`128-2` 不提前挂桩） | `molis:shelf-refresh` |

### B. 右侧栏阅览、停靠与反向回流（Side Panel）

| 编号 | 场景 | 起点 | 终点（含自动降级） | 接入层 | 关联协议 / 入口 |
| :---: | --- | --- | --- | --- | --- |
| **T-06** | 对话产物 / 附件 / 网页点击到**右侧栏阅览**，含在句尾来源预览中选择「打开原件」 | 对话流中产物卡 / 附件卡 / 链接 / 当前句的来源预览卡 | 右侧栏同步展开，卡片飞入内容顶区 / 标题区。句级引用定位到对应原文段落 | 平台自动 | `molis:side-open`（消费 [`91B-0`](../../post-anticorruption-roadmap/reference/batches/91b.md#batch-91b-item-0) 统一的右侧栏声明 `ui.views[slot="side"]`） |
| **T-07** | 对话中事件卡 / 后台任务**「停到侧边」** | 底栏信息列事件卡 | 对话栏收起同时，卡片收拢飞入右侧栏「对话」停靠区（`conversation`） | 平台自动（稳态事件/语义锚点，决定 84） | `work-event-card.ts` `[data-event-park]` |
| **T-08** | 浮层按需帮助点击**「在右栏继续看」** | 当前按需帮助浮卡 | 右侧栏 `help` 视图内容顶区 | 平台自动 | `on-demand-help` → `molis:side-open` |
| **T-09** | 侧栏「项目资料 / 讨论 IM / 浏览器」摘录回流主区或助理 | 侧栏选区 / 文件项 / IM 消息卡 | 左侧可见文档落点（`surface-landing`）或底部输入框材料条 | 平台自动 | `molis:assistant-open` / `molis:surface-landing` |

### C. 跨插件流转、转换、成果与跨空间发布（`S05` / `S07` / `S13` / `S17`）

| 编号 | 场景 | 起点 | 终点（含自动降级） | 接入层 | 关联协议 / 入口 |
| :---: | --- | --- | --- | --- | --- |
| **T-10** | 对象**转换 / 送去另一插件**（「转成…」「放到…」） | 源对象卡片 / 放置栏 | 目标插件可见分屏 → 顶栏对应页签 → 顶栏 `＋` | 平台自动 | `molis:placement-convert` / `molis:context-intake` |
| **T-11** | 对象**挂接关系**（「挂到…」某对象或文档光标处） | 源对象卡片 / 选区 | 目标对象可见分屏精确落点（`surface-landing`）→ 目标页签 | 平台自动 | `molis:placement-convert` (`attach_kind`) / `surface-landing` |
| **T-12** | 对象**移动 / 复制 / 跨分区发布与引用**（个人空间 ↔ 项目） | 移动、复制取源对象或放置栏。发布取[个人空间的「待发布」圆圈](../../product-experience-polish/spec.md#workbench-directory)的确认区 | 跨空间成功时落到[工作台空间切换入口](../../work-line/spec.md#workbench-entry-layout)（对齐[决定 72](../../post-anticorruption-roadmap/reference/decisions.md#decision-72)发布 + 引用） | 平台自动 | `molis:placement-request` / `S13` `push` |
| **T-13** | 工作对象**「存为成果」**固定入成果库 | 当前工作对象卡片 / 顶部动作条 | 成果库可见页签 / 右侧「项目资料」→ 顶栏 `＋` | 平台自动 | `S07` `artifacts.produces.pin` |
| **T-14** | 成果库某版本**绑定给下游插件输入口**或**基于成果新建** | 成果卡片 | 目标下游插件可见分屏 → 目标页签 → 顶栏 `＋` | 平台自动 | `artifacts.plugin_inputs.bind` / `intake` |
| **T-15** | 拖放文本 / 链接 / 文件 / 卡片到插件或快捷捕获入口 | 释放位置缩略卡 | 目标插件捕获区 / 顶栏对应页签 | 归属 [`119-4`](../../post-anticorruption-roadmap/reference/batches/119.md#batch-119-item-4)（决定 84 R-10，`128-2` 不提前挂桩） | `S05` `capture.drop_targets` |

### D. 主线、事项与分拣归类（`S04` / `S20`）

| 编号 | 场景 | 起点 | 终点（含自动降级） | 接入层 | 关联协议 / 入口 |
| :---: | --- | --- | --- | --- | --- |
| **T-16** | 任意对象**「放进事项」/ 转为新事项** | 源条目卡片 / 动作按钮 | 右侧栏开在「这件事的东西」(`item-contents`) → 列表顶部；否则 → 当前项目的事项入口 | 平台自动 | `molis-work:work-item-hold-open` |
| **T-17** | 首页 / Inbox / Feed **一键直收 / 判断分拣** | 列表条目卡片 | 目标插件页签 / 事项格 / 已收档位（配合 `molisToast` 一键撤销） | 平台自动 + SDK 显式 | `S20` `action_scenes` / `D-41` |

### E. 统一输入框、对话上下文与材料挂载（`S06`）

| 编号 | 场景 | 起点 | 终点（含自动降级） | 接入层 | 关联协议 / 入口 |
| :---: | --- | --- | --- | --- | --- |
| **T-18** | 任意表面选区或对象点击 **`✦ 助理`** | 选区包围盒 / 源卡片 | 底部正中**统一输入框材料条**（对话收起时直飞输入框胶囊） | 平台自动 | `molis:assistant-open` (`open: false`) |
| **T-19** | 资料选择器（`knowledge-picker`）或 `@` 提及确认带入 | 弹层中勾选卡片（多选自动叠堆合并） | 当前输入框材料条（统一底栏或 Coding 等独立输入框） | 平台自动 | `molis-work:knowledge-picked` |
| **T-20** | 对话产物卡被**「拿起」**并放入左侧文档 / 另一插件 | 对话流中产物卡片 | 左侧主工作区落点 / 目标插件页签 | 平台自动 | `assistant-work-objects.ts` `pickable` |
| **T-21** | 选用**角色**或勾选**技能（依据）**装配到当前对话 | 角色选择器 / 技能「依据」弹层卡片 | 输入框角色 / 技能胶囊位 | 平台自动 | `molis-work:task-role-picked` / `molis:skill-redo` |
| **T-22** | 对话中确认**「记住这条」**存入记忆 | 记忆建议卡 | 底栏左侧设置/记忆锚点（或已展开的记忆设置覆盖层） | 平台自动（稳态事件/语义锚点，决定 84） | `molis-work:memory-changed` |

### F. 个人助理、子代理与插件间自动协作（AI & 后台工作流 · `S04` / `S12` / `S15` / `S16`）

| 编号 | 场景 | 起点 | 终点（含自动降级） | 接入层 | 关联协议 / 入口 |
| :---: | --- | --- | --- | --- | --- |
| **T-23** | **助理跨插件取用（Pull）**：在用户正看着的对话中读取另一插件对象或资料 | 源插件可见分屏 → 顶栏页签 → 顶栏 `＋` | 当前对话栏 / 底部助理工作区 / 当前聚焦窗格 | **SSE 投影** | 复用单 SSE `transfer_hint`（守 D-5 克制规则） |
| **T-24** | **助理跨插件写入 / 产出（Push）**：在另一插件中新建或更新对象 | 底部助理对话框 / 发起插件窗格 | 目标插件可见分屏（接 `land`）→ 顶栏页签 → 顶栏 `＋` | **平台自动 + SSE 投影** | `molis:assistant-effect` / `transfer_hint` |
| **T-25** | **插件间端口联动流转**（分屏并排或页签间上游过程项流入下游） | 上游插件可见分屏 / 页签 | 下游插件可见分屏（接 `land`） / 页签 | **SSE 投影** | `S16` `ports` (`onUpstreamReady`) |
| **T-26** | **转入后台任务 / 委托子代理 / 计划上对话板** | 当前对话步 / 触发卡片 | 底栏输入框右上角**「在办」**计数胶囊（或任务浮窗 / 对话任务板） | 平台自动 + SSE 投影 | `S04` `background` / `molis:assistant-subtask-open` / `62-4A` `/plan→cells` |
| **T-27** | **新审批 / 新提问进入「该你决定」** | 产生请求的插件窗格 / 对话流 | 底栏右侧**「该你」卡叠**（落定后接一次琥珀 `molisCraft.ask`） | `128-3` 发 SSE `transfer_hint`，端到端验证归 [`121-2`](../../post-anticorruption-roadmap/reference/batches/121.md#batch-121-item-2)（决定 84 R-10） | `attention` / 统一审批流（消费 [`121-2`](../../post-anticorruption-roadmap/reference/batches/121.md#batch-121-item-2) 卡叠） |

### G. 工作台多视图、页签、终端与插件生态（`S11`）

| 编号 | 场景 | 起点 | 终点（含自动降级） | 接入层 | 关联协议 / 入口 |
| :---: | --- | --- | --- | --- | --- |
| **T-28** | **`⌘/Ctrl`+点击或中键后台新开标签（`openBehind`）** | 列表中被点击的条目行 / 卡片 | 顶栏页签条新生成的标签耳标（超宽折叠时飞入 `全部标签 N`） | 平台自动 | `host.openBehind`（用户 D-4 拍板默认纳入） |
| **T-29** | **在旁边分屏打开（`openBeside`）**（`character-run-open` 已随决定 84 R-10 退役） | 源条目卡片 | 新展开的相邻分屏纸页顶区 | 平台自动（`openBeside` 留在 `128-2`；旧角色直启事件已退役） | `host.openBeside` |
| **T-30** | **从市场 / 创作台安装或启用插件** | 市场卡片 / 安装单卡片 | 顶栏 `＋` 起始页（仅声明 `side` 视图的插件指向侧栏开关） | 平台自动 | `host.packageInstall` / `molis-work:plugins-changed` |
| **T-31** | ~~上下文带入个人助理工作终端~~ / **插件内自定义跨区收纳**（如看板跨列、插件内收藏夹） | 源对象卡片 / 选区 | 插件通过 `registerAnchor` 注册的自定义落点 | SDK 显式（`registerAnchor` 留在 `128-2`；终端部分不做，[决定 111](../../post-anticorruption-roadmap/reference/decisions.md#decision-111)） | `host.transfer` |

### 明确「不触发」的 4 条克制边界

1. **原地钻取与翻页**：列表点击原地打开详情、设置左轨切页、前进/后退继续使用 `molisCraft.carry` / `molisCraft.turn`。
2. **无画面起点的纯后台 / 远端静默推送**：定时任务在后台静默运行、远端同步冷拉取等没有用户当前焦点或画面起点的变化，只更新计数徽标或在可见列表触发 `molisCraft.land`，绝不凭空从屏幕外硬飞（守 D-5）。
3. **批量与高频风暴保护**：多选批量操作或 `250ms` 内同源同目标多次触发自动合并为单束叠影（最多 1 主卡 + 2 层叠影 + `.mw-num` `+N` 徽标）；全屏并发上限 **4 束**，超出退化为终点轻量承接。
4. **减动效与自动化环境**：`prefers-reduced-motion: reduce`、`html[data-craft-still]`、`navigator.webdriver === true` 下跳过全部飞行帧，直接结算落点状态，不增加任何等待延时。

---

## 四、视觉物理与跨 `srcdoc` iframe 安全快照规范

### 4.1 三阶段物理编排（纯合成层，遵守 Soft Workbench 令牌）

全程只驱动合成层属性（`transform`、`opacity`，必要时用独立合成层外框 `clip-path: inset(... round ...)`），严禁触发布局重排，严禁写死非令牌颜色或自定义 `cubic-bezier`：

| 阶段 | 占比与参考时长 | 物理与视觉表达 | 使用令牌 |
| --- | :---: | --- | --- |
| **① 原位轻抬（Lift & Detach）** | `0% → 16%`（约 `75ms`） | 在源位置生成纸面幽灵卡，保留原卡片圆角、缩略图、图标、标题与精简副信息。若源元素尺寸超过 `300×180px`（例如宽屏下的 `900px` 列表行），以点击点/中心为锚软夹紧至 `280–300px` 宽的卡片形态起飞（守 D-3）。幽灵卡微抬 `translateY(-4px) scale(1.025)`、浮影切 `--lift-3`；原卡片短暂轻微压暗呼吸（不修改业务 DOM）。 | `--paper`、`--edge-highlight`、`--lift-3`、`--ease-quint` |
| **② 弧线收拢（Arc & Morph-to-Pill）** | `16% → 82%`（约 `300ms`） | **抛物线轨迹**：分轴独立合成层位移（X 走 `--ease-quint`，Y 叠加按起点→终点象限自适应的 `24–64px` 轻拱抛物线）。<br>**原样→胶囊变形**：前中段内，卡片内容层淡出、精简胶囊层（微缩图或 `16px` 图标 + 单行截断短标题 + 可选来源冷色微标）无缝淡入，同时外框平滑收拢为约 `32px` 高、圆角 `var(--r-control)` 的紧凑胶囊；尾段顺势缩至 `scale(.38)` 朝终点口收束。 | `--dur-arrive`（`420ms` 主档，远距离上限对齐 `--dur-moment` `640ms`）、`--ease-quint` |
| **③ 吸入落定（Absorb & Settle）** | `82% → 100%`（约 `90ms`） | 胶囊在终点中心淡出（`scale(.2) opacity(0)`）。**终点差异化承接**：<br>• 紧凑图标 / 页签耳标 / 计数徽标（≤32px 档）：触发一次轻弹吸纳 `scale(1 → 1.07 → 1)`（走 `--ease-spring`）；<br>• 已展开列表 / 右侧栏 / 分屏窗格 / 输入框材料条：无缝接棒对新落入的真实节点调一次 `molisCraft.land(node)` 雾蓝洗底（进入「该你」卡叠则接一次琥珀 `molisCraft.ask`）。 | `--ease-spring`、`--dur-moment`（`land` / `ask`） |

### 4.2 跨 `srcdoc` iframe 安全快照机制（严守 `C-05` 与 `C-10`）

所有插件运行于不透明来源的 `sandbox="allow-scripts allow-forms"` `srcdoc` iframe 中。外层壳**严禁读取 iframe DOM，严禁接收任意原始 HTML / SVG 字符串或外部图片 URL**：

- **结构化快照对象 `UiTransferVisualSnapshot`**：
  - `rect: FrameBox`：iframe 内源元素的局部包围盒；外层桥接自动加上 `iframe.getBoundingClientRect()` 并裁剪至 iframe 可视区内，校验有限数值与边界，拒绝伪造越界坐标。
  - `clickPoint?: { x: number; y: number }`：用于长列表行软夹紧（D-3）时的局部锚定。
  - `radius?: number`：夹紧在 `6..16` px。
  - `layout: "card" | "row" | "media" | "chip" | "selection"`：指示外层幽灵卡的初始纸面排版骨架。
  - `title: string` / `subtitle?: string`：纯文本（外层一律走 `textContent`，截断交给 CSS）。
  - `icon?: PluginIconName` / `hue?: UiViewHue`：仅接受平台图标白名单名与冷却色相名，未知值安全回退默认图标与 `--ink-soft`。
  - `thumbnail?: ImageBitmap`（经 `MessagePort` Transferable 零拷贝传递）：iframe 内若检测到已加载完成的 `<img>` / `<canvas>` 缩略图，经 `createImageBitmap(source, { resizeWidth: 160 })` 转为受限尺寸光栅位图传递到外层 `<canvas>` 绘制；无图或解码失败静默回退到图标+骨架卡片，零额外网络请求、零 XSS 攻击面。
- **异步写入失败回退**：不播花哨倒飞，不假装成功，直接由既有 `molisToast` 交代失败原因并恢复源状态。

---

## 五、平台能力架构与公开合同

### 5.1 包职责与单向依赖

| 包 | 职责（唯一主人） | 变更范围 |
| --- | --- | --- |
| `packages/contracts` | 公开类型与事件登记 | 新增 `src/platform/ui-transfer.ts`；`src/platform/ui.ts` 在 `UiPluginClientHost` 挂 `readonly transfer: UiPageTransfer<Element>`；`src/platform/dom-events.ts` 登记 `PAGE_STATE_OWNERS["spatial-transfer"]` 与 `molis-work:transfer-animate`（`request`，on `document`）；跑 `pnpm api:update` |
| `packages/plugin-sdk` | 重导出供外部/创作台插件使用 | 重导出 `UiTransferAnchor`、`UiTransferVisualSnapshot`、`UiPageTransfer` 等公开类型与文档说明 |
| `packages/design-system` | 动效内核、样式令牌与组件板标本 | 扩展 `molisCraft.transfer`（挂入 `CRAFT_FINISH_CLIENT_SCRIPT` 或独立按需加载脚本，守首屏 `<10 KB` 预算）、新增 `captureTransferSnapshot` 助手与 `/__ui/catalog` 交互定样章节 |
| `apps/workbench` | 外壳唯一主人 `spatial-transfer`、锚点降级链与 `srcdoc` 桥接 | 新增顶层 `.mw-transfer-stage` 透明浮层、12 类逻辑锚点注册表与三断点降级链、250ms 叠堆合并与 ≤4 束并发控制器；接入 `plugin-frame` `MessagePort`（`transfer-animate` / `transfer-register-anchor`）；一次性接管既有平台枢纽与单复用 SSE `transfer_hint` |

### 5.2 12 类标准语义锚点与自动降级链

调用方（平台模块、助理、第三方插件）永远不写 DOM 选择器，只传语义锚点 `UiTransferAnchor`：

```ts
export type UiTransferAnchor =
  | { readonly kind: "shelf" }
  | { readonly kind: "side-panel"; readonly tab?: string; readonly plugin_key?: string }
  | { readonly kind: "plugin"; readonly plugin_id: string; readonly surface?: string; readonly anchor_id?: string }
  | { readonly kind: "assistant-composer" }
  | { readonly kind: "attention-stack" }
  | { readonly kind: "background-tasks" }
  | { readonly kind: "work-item" }
  | { readonly kind: "project-switcher" }
  | { readonly kind: "tab-strip"; readonly tab_id?: string; readonly surface?: string }
  | { readonly kind: "plugin-launcher" }
  | { readonly kind: "settings-entry"; readonly section?: string }
  | { readonly kind: "anchor"; readonly id: string };
```

**代表性自动降级链（适配 1440px 全宽 / 680px 二分屏 / 390px 窄屏）**：
- `{ kind: "plugin", plugin_id, anchor_id? }`：`registerAnchor` 精确落点 → 该插件可见分屏内容顶区（或 `surface-landing` 光标落点）→ 顶栏对应页签耳标（折叠时取 `全部标签 N`）→ 若为侧栏视图则取展开侧栏 / 侧栏开关 → 顶栏 `＋` 起始页（跨项目时取工作台当前的空间切换入口）。
- `{ kind: "shelf" }`：右侧栏展开且在 Shelf → Shelf 列表顶部；右侧栏展开在其他视图 → 侧栏耳标；右侧栏收起（或 390px 窄屏单列）→ 顶栏右端侧栏开关。
- `{ kind: "work-item" }`：右侧栏展开且在 `item-contents` → 列表顶部；否则 → 当前项目的事项入口。
- `{ kind: "assistant-composer" }`：当前焦点窗格绑定的收件人输入框材料条 → 底部正中统一输入框材料条 / 收起态输入框胶囊。

### 5.3 插件侧三层开放接入

1. **零代码自动继承**：走 `horizontal/placement`、`molis:side-open`、`molis:assistant-open`、`molis-work:work-item-hold-open`、`host.openBehind` / `openBeside`、`molis:context-intake`、`molis:assistant-effect` 等平台协议即自动获得动效。
2. **声明式零 JS 标记**：在卡片或列表行容器标 `data-mw-transfer-source`（可选 `data-mw-transfer-title` / `data-mw-transfer-thumb`），触发平台动作时自动向上定位整块卡片抓取原样几何与缩略图。
3. **显式 SDK API（`host.transfer`）**：
   - `host.transfer.send({ from, to, snapshot?, count?, coalesceKey?, tone? })`
   - `host.transfer.pull({ from, to, snapshot, count? })`
   - `host.transfer.registerAnchor(anchorId, element): () => void`（可选，向外壳暴露插件内部的精确子落点坐标）

---

## 六、产品检查与开工前检查

按[需求开发流程 §3、§4 与 §4.1](../../post-anticorruption-roadmap/reference/development-workflow.md#platform-capability-check)逐项核对：

### 6.1 产品检查要点
- **结果倒推**：覆盖用户主动收纳/搬运/阅览/多开与观察 AI 跨插件协助全部 31 场景；中途取消、失败或切走视图时立即终止/释放幽灵层，不阻塞用户连续点击与打字，不留孤儿节点。
- **不干涉与三问准入**：零运行期拦截、零强杀、零弹窗、零强制插件声明，100% Opt-In 纯视觉增强。
- **空态 / 失败 / 多语言 / 无障碍**：纯视觉层不新增业务译文依赖（仅 `/__ui/catalog` 标本标签与文档需三语/英文对齐）；幽灵舞台固定 `aria-hidden="true"` + `pointer-events: none`，绝不抢焦点或干扰屏幕阅读器；`prefers-reduced-motion: reduce` 下归零。

### 6.2 开工前 15 项检查

| # | 检查项 | 结论 |
| :---: | --- | --- |
| 1 | 事实主人 | 页面动效编排状态唯一主人为 `apps/workbench` 的 `spatial-transfer`（登记于 `dom-events.ts`）；不持有也不写入任何业务事实 |
| 2 | 插件一致与解耦 | 官方、创作台与外部插件共用同一 `srcdoc` `MessagePort`、同一 `host.transfer` API 与同一语义锚点解析；平台零硬编码具体插件名、零官方特权分支 |
| 3 | 能力注册 | 纯浏览器展示能力，不新增后端动作或 MCP 工具；AI 侧仅借外壳单复用 SSE 附带可选只读 `transfer_hint` |
| 4 | 合同 | 在 `128-1` 单独先行交付合同变更（`ui-transfer.ts`、`ui.ts`、`dom-events.ts`），同步更新 `packages/plugin-sdk` 与 `pnpm api:update` |
| 5 | 放在哪个包 | 合同归 `packages/contracts`，SDK 重导出归 `packages/plugin-sdk`，纯动效渲染归 `packages/design-system`，外壳编排与 `srcdoc` 桥接归 `apps/workbench`；不新建 `horizontal/` 包（无服务端状态或存储） |
| 6 | 表与存储 | 不涉及：纯前端瞬态展示能力，不建表、不写磁盘 |
| 7 | 兼容与迁移 | 不涉及：开发前阶段零历史兼容与迁移 |
| 8 | 安全边界与不干涉 | 严守 `C-05`（XSS：仅接收纯文本 + 白名单图标名 + 光栅 `ImageBitmap`，拒接任何原始 HTML/SVG/外链 URL）与 `C-10`（`srcdoc` 隔离：外层不读子 DOM，子帧不可越权探测其他插件 DOM 或伪造跨帧坐标，坐标按来源 iframe 可视框强裁剪）；过不干涉双问与三问准入 |
| 9 | 调用次数与刷新解耦 | 零额外 HTTP 请求、零定时轮询、零 `location.reload()`；服务端 AI 提示直接搭车 `113-6` 单条复用 SSE |
| 10 | 数据与重启一致 | 不涉及：纯瞬态动画，重启零残留 |
| 11 | 成果与过程项 | 不涉及：不改变成果库与过程项归属，仅消费其公开动作触发动效 |
| 12 | 页面、外壳与文字 | 仅挂一层顶层 `.mw-transfer-stage`；`dom-events.ts` 同步登记；客户端增量脚本控制在 `≤ 5 KB`（不突破 `10 KB` 红线与 `page-asset-budgets.json`）；色彩、圆角、时长、曲线 100% 走语义令牌 |
| 13 | 错误 | 不新增业务错误码；非法载荷静默忽略（开发态记轻量诊断警告，不炸页面） |
| 14 | 冲突面 | `128-1` 排在 `91B-1` 之后（避开 `91B-0` 工作台管道大改与 `91B-1` `packages/design-system` 共享令牌修改）；`128-2` 依赖 `91B-0` 的最终 `MessagePort` 与统一右侧栏声明；`128-3` 等 `62-1A` 的稳定工具流 |
| 15 | 全局最优 | 插件侧零代码自动覆盖 80%+ 既有场景、未来插件一行 API 或属性即可接入；平台侧复用到既有 `molisCraft` + `plugin-frame` + 单复用 SSE，不另造第二套动效框架或 IPC；助理侧通过 `transfer_hint` 在无手动点击时也能清晰投影来源与去向；后续 `114`/`117`/`119`～`122` 专项零返工直接复用 |

### 6.3 平台能力检查结论（§4.1）

**结论：在既有平台能力（`molisCraft` + `plugin-frame` + `dom-events.ts` + `UiPluginClientHost`）上扩展为正式公开平台能力**，不给任何单一插件开私路。

---

## 七、验收标准

验收编号前缀：`STF`（Spatial Transfer）。

| 编号 | 验收标准 |
| --- | --- |
| **STF-01** | **公开合同与 SDK 平权**：`packages/contracts/src/platform/ui-transfer.ts` 定义完整 `UiTransferAnchor`、`UiTransferVisualSnapshot`、`UiPageTransfer`，`dom-events.ts` 登记 `molis-work:transfer-animate` 与唯一主人 `spatial-transfer`，`packages/plugin-sdk` 完整重导出且 `pnpm api:update`、`pnpm boundary:check`、`pnpm health:check` 全绿；外壳代码中零硬编码具体插件名。 |
| **STF-02** | **三阶段卡片→胶囊物理编排**：`molisCraft.transfer` 实现原位微抬 → 抛物线飞行并从原样卡片/缩略图平滑收拢为约 `32px` 紧凑胶囊 → 终点吸入承接（≤32px 紧凑锚点 `--ease-spring` 微弹、展开列表/内容区接棒 `molisCraft.land`），全程仅动画合成层属性且 100% 使用 Soft Workbench 语义令牌（零硬编码 `#hex` 与私造 `cubic-bezier`）。 |
| **STF-03** | **超宽列表行软夹紧（D-3）**：源元素宽 > `300px` 或高 > `180px` 时，幽灵卡按点击点/中心软夹紧为 `280–300px` 宽纸面卡片后再收拢起飞，无全屏宽条僵硬横穿。 |
| **STF-04** | **组件板交互标本与用户定样 `[人工]`**：`/__ui/catalog` 新增「空间传递动效」交互章节，覆盖富卡片、带缩略图、超宽行软夹紧、多选叠堆、展开列表落点 vs 折叠小图标落点，在浅/深色与 4 套内置皮肤下可点实测，并经用户亲自试用拍板物理参数后进入 `128-2`。 |
| **STF-05** | **跨 `srcdoc` iframe 坐标换算与安全隔离（`C-05` / `C-10`）**：隔离 `srcdoc` 插件经 `host.transfer.send` / `pull` 发起传递时，外层准确叠加 iframe 视口偏移完成跨边界飞行；带图卡片通过受限光栅 `ImageBitmap` 无损呈现缩略图；对插件发出的恶意 HTML/SVG 字符串、未知外链 URL、非法 `NaN`/越出 iframe 边界的伪造坐标全部拒绝或强裁剪，零 DOM 注入与跨帧探测漏洞（附专项安全拒绝测试）。 |
| **STF-06** | **12 类逻辑锚点与三断点自动降级**：全部 12 类 `UiTransferAnchor` 在 `1440px` 全宽、`680px` 二分屏与 `390px` 窄屏下，均能依据目标展开/收起/分屏可见/页签折叠状态精准解析落点，无悬空飞向 `(0,0)` 或屏幕外死点。 |
| **STF-07** | **A 类（置物架）与 B 类（右侧栏）零代码自动接管**：覆盖 T-01～T-09（条目/事件卡入 Shelf、Shelf 反向发助理/终端/资料、对话产物右栏阅览、事件卡「停到侧边」、帮助「在右栏继续看」、侧栏摘录回流），官方与第三方插件无需手写动效代码即自动生效。T-06 复用[第 91 批的引用往返样例](../../post-anticorruption-roadmap/reference/batches/91.md#citation-round-trip)。预览、反查均留在正文，明确打开原件时仅飞入一次，关闭或返回后恢复原句阅读位置与引用焦点。按 STF-12 跳过飞行时结果相同。 |
| **STF-08** | **C 类（跨插件搬运）、D 类（主线事项）与 E 类（统一输入框）自动接管**：覆盖 T-10～T-22（`placement` 移动/复制/转换/挂接/跨分区发布、存为成果、绑定输入口、放进事项、`✦ 助理` 选区挂载、`knowledge-picker`、产物卡 `pickable`、角色/技能装配与记住记忆）。T-12 跟随当前可见的空间切换入口，不按旧坐标定位。打开目录、展开分组、勾选目标或预览都没有跨空间写入，不触发传递。按实际发布结果核对成功项，失败或取消不显示已送达。 |
| **STF-09** | **G 类（后台新开标签、分屏与安装，D-4）**：覆盖 T-28～T-31，含 `⌘/Ctrl`+点击或中键 `openBehind` 卡片收拢飞入顶栏新标签耳标（溢折叠时飞入 `全部标签 N`）、`openBeside`、市场安装飞入 `＋` 与 `host.transfer.registerAnchor` 自定义落点。 |
| **STF-10** | **F 类 AI 跨插件协作与克制规则（D-5）**：覆盖 T-23～T-27（助理跨插件 Pull/Push、分屏端口联动、转入「在办」、审批飞入「该你」卡叠接 `molisCraft.ask`）；验证仅在用户正看着该对话或产生明确写入/引用切换时飞行，纯后台静默定时任务只更新落点微亮、绝不乱飞干扰阅读。 |
| **STF-11** | **批量叠堆合并与并发上限**：多选批量操作或 `250ms` 内同源同目标高频事件自动合并为带叠影与 `+N` 徽标的单束飞行；全局同屏并发硬封顶 4 束，超额优雅降级为落点承接，连续快速操作零掉帧、零阻塞、零孤儿 DOM 节点。 |
| **STF-12** | **无障碍、减动效与自动化零干扰**：`prefers-reduced-motion: reduce`、`html[data-craft-still]`、`navigator.webdriver === true` 下跳过飞行帧并即刻结算；飞跃层永久 `aria-hidden="true"` + `pointer-events: none`，不抢焦点、不影响键盘与 E2E 几何测量。 |
| **STF-13** | **首屏体积与门禁守卫**：`pnpm page-assets:check`、`tests/soft-workbench-refinement.test.ts` 与 `tests/dom-events-contract.test.ts` 全部通过（已按[决定 84](../../post-anticorruption-roadmap/reference/decisions.md#decision-84) R-10 移除已退役的 `scripts/gates/first-screen.mjs` 引用）；新增客户端体积符合预算（不突破 `10 KB` 红线）。 |
| **STF-14** | **文档、Skill 与示例同步**：同步更新设计指南的[动效](../../../docs/design/DESIGN.md#motion)与[跨页面交互](../../../docs/design/DESIGN.md#surfaces)、[设计 Skill](../../../skills/molis-design-ui/SKILL.md)、[UI-PLATFORM.md](../../../docs/platform/UI-PLATFORM.md)、`skills/molis-plugin-dev/`、`examples/plugin-sample` 与 Plugin Studio `Advanced Settings` 软指引（若 `127-5` 已合入则按英文单份落盘）。 |
| **STF-15** | **全场景隔离真页实操验收 `[人工]`**：在隔离 `MOLIS_WORK_HOME` 下，覆盖浅/深色、中/英/日三语、`1440px`/`680px`/`390px` 三断点，实测置物架收纳、对话→右侧栏、跨插件搬运、中键后台开标签、第三方/创作台 `srcdoc` 插件调用 `host.transfer` 与助理跨插件协作主路径并由用户本人签认。 |

---

## 八、决策记录

- **2026-12-03**（用户拍板，记为[决定 80](../../post-anticorruption-roadmap/reference/decisions.md#decision-80)）：确立「空间传递动效（Spatial Transfer）」为全平台统一能力而非局部特效；定死三阶段「原样卡片/缩略图 → 软夹紧（`280–300px`）→ 收拢成小胶囊 → 吸入落点」物理方向；默认纳入后台新开标签（T-28）；确立 AI 跨插件飞行的克制触发规则（仅活跃对话/明确写入切换时飞，纯后台静默只微亮落点）；批准单独建立路线书[第 128 批](../../post-anticorruption-roadmap/reference/batches/128.md)（3 个递进 PR，排在 `91B-1` 之后，先出 `/__ui/catalog` 交互定样再接线全工作台与 AI 协作）。
- **2026-12-05**（用户拍板，记为[决定 84](../../post-anticorruption-roadmap/reference/decisions.md#decision-84) R-10）：为消除 `128-2/3` 提前绑定尚未落地/即将拆旧的表面：`T-03`（旧 TUI）与 `T-29` `character-run-open` 退役（保留 `openBeside`）；`T-05`/`T-15` 归属 `119-3/4/6`，`T-31` 统一终端落点归 `117-10`，`T-27` 审批卡验证归 `121-2`（消费 `128-3` `transfer_hint`）；`T-02`/`T-07`/`T-22` 改绑稳态事件与语义锚点；`STF-13` 删除已退役的 `scripts/gates/first-screen.mjs` 门禁引用。
- **2026-12-17**（用户定样，[128.md「128-1 定样」](../../post-anticorruption-roadmap/reference/batches/128.md#batch-128-1-specimen)）：在组件板试过后按推荐值定样：420ms（`--dur-arrive`，远距离加长不超过 `--dur-moment`）、弧度 20%、收成约 32px、落点弹性 1.07 倍。横向走 `--ease-quint`，纵向走抛物线；弹簧只用于不超过 32px 的件，稍大的控件只弹图标，页签等更大的落点洗底。
- **2026-12-18**（`128-2` 开工时按推荐定下，见[128.md「128-2 接线的做法」](../../post-anticorruption-roadmap/reference/batches/128.md#batch-128-2-wiring)）：成功那一刻才飞，慢的写入从按下时记下的位置起飞；不指定来源时用人最近一次按下的卡，插件框里由框自己记、外壳成功时再问，插件不写代码；右栏只在带着内容打开时飞；`plugin-launcher` 先落左下「插件」圆钮。
- **2026-12-18**（`128-3` 开工时按推荐定下，见[128.md「没人按下的飞行」](../../post-anticorruption-roadmap/reference/batches/128.md#batch-128-3-hints)）：助理的读写提示放在对话步骤上，端口流转在外壳同一条事件流上加一种只带插件编号、不重放的帧；读取一轮里每个插件只飞一次且对话要开着，写入每次都飞；端口流转两头都不在眼前时只亮落点；T-27 只定格式，由 121-2 发出并接上。
