# 对话与执行流式体验（Coding 插件 + 个人助理）

**第 134 批 · [对话内的阅读、操作与资料归属](#conversation-134)**　2026-12-21 一骏要求个人助理和 Coding 一起打磨，明确包含回答下方的「打开／速览」区域。134-1 于 12-23 定样（[决定 120](../post-anticorruption-roadmap/reference/decisions.md#decision-120)），两端已接入，见[联合验收记录](#conversation-134-6-record)和[待试用项](../backlog/BL-conversation-reading.md)。原 91 批的交付与本人验收分开保留。

**91-3 与 91-4 联合方案（已合入 `main`，待本人验收）**　先看两端完整对话，按 [91-2T](#conversation-board) 共用一张按对话更新的任务板和一套交互，再在两端各验 [CUI-20～23](#conversation-board-checks)。界面、AI 回复和过程播报一起验。

**91-3 需求补充（2026-12-14，已随 `#3348` 合入 `main`，待本人验收）**　个人助理的[对话信息信噪比与输入交互](#assistant-signal)随本项交付。既看 AI 实际说了什么，也看人能否读到重点、继续输入和纠正。新增[验收 CUI-14～19](#assistant-signal-checks)。

状态：`91-2T`、`91-3`、`91-4` 已合入 `main`，本人验收与已知尾项见 `pnpm roadmap:status 91-3 91-4` 及关联待办（2026-12-19 更新；立项 2026-11-18；需求维护：Antigravity，实现：第 91 批主会话）。已与[全产品界面、空间布局与行为反馈深度打磨](../product-experience-polish/spec.md)合并统筹，排期为路线书[第 91 批（第一段 91A）](../post-anticorruption-roadmap/reference/batches/91.md)（紧邻续批为[第 91B 批](../post-anticorruption-roadmap/reference/batches/91b.md)，[决定 55](../post-anticorruption-roadmap/reference/decisions.md#decision-55)）。

> [!NOTE]
> **2026-12-01 与第 113 批任务板重构及[决定 70](../post-anticorruption-roadmap/reference/decisions.md#decision-70)／[决定 78](../post-anticorruption-roadmap/reference/decisions.md#decision-78) 校准**：① 上游 Prologue 唯一换包已提前由 `113-7` 完成（且 `D-32` 已删除窗口 `A4` 熔断器），`91-2` 零重复换包；② 113 已删除「每事项主对话（`AssistantWork.main`）」特例（总规范 §5.9 第 31～32 条：对话仅 `active | archived | deleted` 三态，所有对话平等运行）；③ [113](../archive/taskboard-refactor/spec.md) 统一每个对话的任务板。Coding 仍在生成 `taskboard_plans` 视图，已确认的计划与执行中的任务要分别处理。

- **档位与分类**（[开发流程 §1.1、§1.2](../post-anticorruption-roadmap/reference/development-workflow.md#1-分档分类与决策)）：大需求；体验与效果（流式动画、滚动物理、运行时热路径）、横向能力（Design System 流式与滚动原语、平台插件运行流订阅、Agent Host 事件流）、产品线（个人助理、Coding）。
- **决策标记**：已拍板——① 上游 `molis-prologue` 窗口 A 随第 91 批执行唯一一次批准换包（[决定 58](../post-anticorruption-roadmap/reference/decisions.md#decision-58)、[决定 67](../post-anticorruption-roadmap/reference/decisions.md#decision-67) + 2026-11-25 跨仓核实拍板：在已合入 `#142`～`#145` 之上先补齐上游尚未实现的 `A1` 红队 P0 暗伤与脱敏、`A3` `run.ts` 流式持久屏障解耦与 `edit` 防 `$` 损坏、`A4` 新熔断器与 Tauri 修复，再一次性更新 `vendor/prologue-sdk`）；② 若思考折行或紧凑命令尾窗超出组件板 `/__ui/catalog` 既有控件形态，按开发流程第 5 节先出样拍板；③ `CUI-09` 本人看实物走查。其余直接做。
- **相邻的线**：承接 [35-2](../post-anticorruption-roadmap/reference/batches/35.md#batch-35-item-2)（Coding A 期）、[36A](../post-anticorruption-roadmap/reference/batches/36a.md)（底栏第十三版壳层、Coding 逐屏前后半、动效曲线收口）、[37-2](../post-anticorruption-roadmap/reference/batches/37.md#batch-37-item-2)（按事项工作台状态与每事项主对话，已合入 `#2288`/`#2298`）、[`106`～`111`](../post-anticorruption-roadmap/reference/batches/111.md)（统一工作分区与 `109-2` 开放审查种类）及 [58](../post-anticorruption-roadmap/reference/batches/58.md)／[59](../post-anticorruption-roadmap/reference/batches/59.md)（子代理公共交互组件）；产出的横向原语与流式订阅能力供灵光、创作台生成插件及后续 [43-1](../post-anticorruption-roadmap/reference/batches/43.md#batch-43-item-1)（现 [`117-2`](../post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-2)，决定 73）（项目助理团）、[66](../post-anticorruption-roadmap/reference/batches/66.md)（现 [`115-6`](../post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-6)、[`115-8`](../post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-8)，决定 73）（Coding 自检与多代理评审）、[82](../post-anticorruption-roadmap/reference/batches/82.md)（Alchemist 研究场景重写）直接复用。
- **预警触发条件**（开发流程 §6）：① 插件流式路由／运行流合同形状变更影响其他插件消费者；② 页面单资源体积一次增长超过 `10 KB` 或新增页面资源（红线，先问用户）；③ 触碰回环鉴权、插件页隔离或撤权断流等安全不变量。

---

## 1. 目标与边界

本需求解决 **Coding 插件（`plugins/native/coding`）与个人助理（`apps/workbench` + `apps/local-host/src/assistant`）** 在真实 AI 执行过程中的端到端动态对话体验：让流式输出具备水墨生长般的连续动画感，让长会话刷新与回滚丝滑跟手（60/120fps），消除底层传输轮询与主线程阻塞，并在静态版式收折之上补齐关键执行信号、去除过程重复。

### 与第 36A 批（逐屏打磨）的边界分工

- **[第 36A 批](../post-anticorruption-roadmap/reference/batches/36a.md)（[逐屏打磨方案](../archive/screen-polish/spec.md)）负责静态骨架与分区收折**：底栏第十三版（账户条、固定居中输入框、右侧卡叠）、对话栏与右侧信息栏分区、去掉「这一轮没用技能」提示（POLISH-19）、回复各处均渲染 Markdown（POLISH-20）、Coding 准备卡／材料卡与回合结束卡就绪后收成单行（POLISH-24）、Coding 正文列对齐输入框及底排收敛（POLISH-25、28）、全站散落曲线收进令牌（POLISH-33～37）。
- **本需求（第 91 批）在 `35-2 + 36A + 37-2` 落定的新壳层与卡片之上，专职解决动态执行与流式内核**：
  1. **流式动画与状态连续性**：消除网络突发块整句蹦字、新帧掐断旧帧 `.mw-fresh` 动画、首字跳过渐显、内联 Markdown 闭合二次重闪、流式代码块第 19 行反向折叠跳变、工具状态环重建导致旋转归零与文字横跳。
  2. **实时增量传输与热路径性能**：将插件运行实时流提升为平台公共能力；消除个人助理在正文增长时反复拉整份工作视图、跨插件重查对象与全量重算 30 轮 Markdown；消除 Coding 快照轮询的 `O(N²)` 重复解析与等待子代理期间界面静止；消除 Agent Host 每 delta 双倍 `structuredClone` 与 Prologue SDK 展示帧被主线程同步 `fsyncSync` 阻塞。
  3. **滚动物理与多会话状态稳态**：根治 Coding 在 `detached` 阅读态下 `overflow-anchor: none` 与未测量 `content-visibility: auto` 叠加导致的向上回滚巨幅弹跳；补齐 `molisFollow` 微阻尼追底、底部折叠展开联动、跨对话／事项切换的独立滚动记忆，消除读写交错的强制同步重排。
  4. **执行过程信号精修**：将 `reasoning` 思考流从工具调用列表中分离为独立轻量折行；补齐大文件工具生成期目标预览与长耗时命令实时尾行；对接已合入的[子代理公共交互组件](../archive/subagent-interaction/spec.md)（58／59 批）实时推送进展。

### 硬约束（不可违背）

- **单主人、插件同等待遇与调用链**：模型与运行调用只经 `horizontal/agent-host`；跨模块只走 `packages/contracts` 与 `packages/plugin-sdk` 公开合同；不建第二套会话或运行状态机（[SSOT 矩阵](../../docs/SSOT-MATRIX.md)）；插件运行流走统一平台合同与 `molisWorkRequest` 客户端，不写裸浏览器 `fetch` 或裸 `new EventSource`，不给 Coding 开宿主私路。
- **Prologue 无 UI 与安全底线**：上游 `molis-prologue` 保持纯无 UI 内核与 29 个封闭模块；进度落盘屏障置于 `session/core/run.ts` 内部——仅纯展示增量可超前内存广播，凡持久事件（工具调用／结果、进入 `awaiting-*`／`pending-*`、状态控制、模型切换与终态结算）必须在 `onProgress` 落盘完成后才对外可见，`seal()` 前冲刷齐平，绝不削弱恢复与未知副作用对账。
- **Soft Workbench 视觉与性能纪律**（[`DESIGN.md`](../../DESIGN.md)、[界面工艺规范](../archive/craft-finish/spec.md)、[视觉与 UI 体验](../visual-ui-experience/spec.md)）：严守固定字阶、字重、圆角阶梯与语义色彩变量（琥珀只表示「轮到你」）；仅使用设计系统时长与曲线令牌，`prefers-reduced-motion: reduce`、`[data-craft-still]` 与 `navigator.webdriver` 下动效归零／单帧到位；严禁在大容器锚定 `:has()` 或 `:has()` 后接裸标签；单一滚动主人 `window.molisFollow`，保持全局隐藏滚动条；用户手动展开的 `<details>`（`data-user-toggled`）完成时不自动合上（守 `VUX-13`）；界面文字全部走 `t("<owner>.<place>.<element>", args)`；守住健康门禁与单资源 `+10KB` 体积门禁。

---

## 2. 产品检查

- **从用户的结果倒推**：用户在个人助理底栏输入框或 Coding 输入框输入诉求并回车发送 → `<16ms` 当帧即看到自己的消息上屏与柔和旋转的状态环 → 模型思考、调工具、跑命令与流式回复连续平滑生长，需要细看时可随时向上滚动阅读而不被新字拉回底部 → 中途切换事项／会话、断网重连或重启窗口后，按版本无损接上最新状态且恢复各自的阅读位置。
- **沿用已有交互。** 保留审批卡、提问卡、交办去处与 Coding 范围重叠确认（`scope-check`）的授权和回执，不增加确认框、模式开关或设置项。同一项目有多段对话处理相同文件时，修改预览、优先当前对话和给相关对话留言，每次都从同一份项目清单核对当前对话与其他对话。不同目录不算重叠，下一次操作重新读取。
- **AI 与平台边界。** 91-3 和 91-4 各自负责本端的回答与过程播报质量。沿用[助理已登记的提示词](../../horizontal/assistant/src/assistant-agent.ts)，按实测缺口调整助理的表达要求。工具权限、上下文策略、其他角色的工作规则不变。界面依据运行事件展示状态，不从自然语言猜结果。
- **覆盖完整路径**：首次发送（空会话首轮）、历史会话二次重开（`reveal: false` 不重播渐显）、输入法组合态（IME 回车选词不误发）、发送前取消或校验失败回退草稿、超过 20 秒慢响应安静提示、撤权／切账号／删项目即时断流、中／英／日（`zh`/`en`/`ja`）三语零二元语言分支与浅深色均完整覆盖。

---

## 3. 开工前检查

| # | 检查项 | 结论 |
| --- | --- | --- |
| 1 | **事实主人** | 会话与运行事实唯一归 `horizontal/agent-host`（底层由 Prologue Session/Run 拥有）；个人助理工作与轮次归 `apps/local-host/src/assistant`；Coding 会话归 `plugins/native/coding`。SSE 流与前端缓冲只是运行视图的只读增量投影，不落第二份状态库。 |
| 2 | **插件同等待遇** | 插件实时运行流与只读事件流在 `packages/contracts`、`packages/plugin-sdk`、`packages/plugin-runtime`、`apps/local-host/src/plugin-route-stream.ts`、`packages/ui-host/src/request-client.ts` 与 `horizontal/agent-host` 做成统一平台能力；内置与第三方插件用同一份 Manifest 路由声明、SDK 辅助与 `molisWorkRequest` 客户端，不加任何只认 Coding 的宿主分支或构建期接线。 |
| 3 | **能力注册** | `horizontal/agent-host` 在自有目录登记运行流订阅能力（或扩展现有 `agent.runs.*` 合同），沿用调用上下文可信身份（`pluginFor(context)`）、`scheduling: "concurrent"`、每帧写出前 `assertAuthorityCurrent()` 与 `waits.hold(caller.install_id)` 并发槽位限制。 |
| 4 | **合同** | 处于 M1 之前（合同阶段一，不留兼容期，同批改完消费者）：扩展插件流式路由合同（支持受控 SSE 事件流及 `Last-Event-ID`／`since` 游标）、`agent-host` 运行增量订阅及按对话读取任务板的合同；按轨道规则 1 在本批分支先落合同并跑 `pnpm api:update`、`pnpm actions:update`，最终头请公共合同台（C 轨）合审。 |
| 5 | **放在哪个包** | 流式平滑与滚动原语放 `packages/design-system/src/browser/`；请求流辅助放 `packages/ui-host/` 与 `apps/workbench/src/browser/event-stream.ts`；插件合同与宿主桥接放 `packages/contracts`、`packages/plugin-sdk`、`packages/plugin-runtime` 与 `apps/local-host/src/plugin-route-stream.ts`；运行增量分发放 `horizontal/agent-host`；助理与 Coding 各自消费，依赖方向严格自上而下。 |
| 6 | **表与存储** | 不涉及（不新增或修改任何 SQLite 表或带版本持久化结构；Markdown 增量缓存与流式缓冲均为纯内存有界结构）。 |
| 7 | **兼容与迁移** | 不涉及（不加任何历史读取兼容分支或数据迁移；断流时按当前权限重取同版本快照）。 |
| 8 | **安全边界** | 触及本机 HTTP 流式鉴权与插件页隔离：① 浏览器端一律经 `molisWorkRequest(..., { as: "response", signal })` 附带 `x-molis-work-page-session` 同源凭证（禁裸 `fetch` 与无法带头的 `new EventSource`）；② `/api/assistant/works/:id/stream` 沿 `assistant-http.ts` 拒绝 `pluginPageRequest(request)`；③ 插件与助理流在每次推送前核对当前权限，账号切换、撤权、项目删除或插件停用时立即销毁流并释放等待槽；同步更新 `docs/system/SECURITY-INVARIANTS.md` 并补断言「拒绝／断流」本身的测试。 |
| 9 | **调用次数** | 每个活跃运行 **1 条受控 SSE，文本增量触发 0 次跨插件对象 RPC**（不再消耗每分钟动作调用次数上限）；Coding `awaiting-review` 从每帧重复查询降为按 `runId:updatedAt` 单次查询；后台隐藏页签不轮询。 |
| 10 | **升级与数据** | 已保存的助理对话、Coding 会话、运行账本与设置格式完全不变；升级后历史轮次照常按 `reveal: false` 直接打开，进行中运行按既有恢复链对账。 |
| 11 | **成果与过程项** | 不涉及（思考折行、工具目标预览与命令尾行均为运行过程的实时界面呈现，不写入成果库或新增过程项类型）。 |
| 12 | **页面、外壳与文字** | 插件仍在工作台既有挂载位内渲染，不出整页；跨模块不新增未登记 DOM 事件；所有新增提示词（如 `已思考 N 秒`、慢响应安静提示、流式重连提示）均按主人放入 `locales/<lang>.json` 并用 `t(...)` 读取，过零 AI 基础文案四查，覆盖中英文；颜色与动效只取语义令牌；严控单资源体积（目标零超限，确超 `10 KB` 先问用户）。 |
| 13 | **错误** | 流式通道若需新增错误码，统一用 `defineErrorCodes` 在对应主人模块声明并登记 `tooling/gates/error-owners.json`，不写 `Error` 子类。 |
| 14 | **冲突面** | 跨 C1（`packages/contracts`、`packages/plugin-sdk`、`packages/plugin-runtime`、`tooling/gates/api/`）、C2（`horizontal/agent-host`、可选 `vendor/prologue-sdk`）、D（`packages/design-system`、`packages/ui-host`、`/__ui/catalog`）、A（`apps/local-host/src/assistant`、`assistant-*.ts`）与 B（`plugins/native/coding`）。91-2T 先定公共合同和组件，91-3 与 91-4 在独立工作树接入。共用文件按责任人顺序合入。 |
| 15 | **全局最优** | 见下表五场景比选与 §3.1 平台能力检查。曾比较「只给 Coding 和助理各写一套私有轮询节流」与「下沉 `molisStreamText` v2 + `molisFollow` + 平台运行 SSE 流」：前者改动小但保留 2Hz 延迟、动作频率上限风险与重复代码，后者让 C1/C2/D 多做一层窄口，换来全平台插件、助理及后续 43-1／66 一次受益且调用次数降一个量级，选后者。 |

**第 15 项五场景逐项核对：**

| 场景 | 结论 |
| --- | --- |
| **插件** | Alchemist、灵光、Jelly、创作台生成插件与第三方沙箱插件均可经同一份 Manifest 流式路由声明、`agent-host` 运行流订阅与 `molisWorkRequest` 消费实时增量，无需手写轮询或任何内置特权。 |
| **平台** | 流式帧平滑、恒定状态环、滚动跟随归 `packages/design-system`；请求鉴权与 SSE 帧解析归 `packages/ui-host`／`apps/workbench`；运行增量与权限断流归 `horizontal/agent-host` 与 `apps/local-host/src/plugin-route-stream.ts`。 |
| **助理** | 个人助理在 `36A` 底栏第十三版与 113 统一对话模型（按对话／事项作用域运行，已删除旧 `37-2` 每事项「主对话」特例）上直接消费单连接 SSE 与增量 Markdown 缓存；无界面后台任务与 CLI／MCP 调用仍走原动作与存储，结果与授权完全一致。 |
| **各类平台能力** | 直接复用统一输入框（10／11／36A）、子代理公共交互组件（58／59）、动作授权与撤权边界；不重造呈现组合、能力包或工作记录写入面。 |
| **后续开发** | 后续 [43-1](../post-anticorruption-roadmap/reference/batches/43.md#batch-43-item-1)（现 [`117-2`](../post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-2)，决定 73）（项目助理团多任务并发汇报）、[53-1](../post-anticorruption-roadmap/reference/batches/53.md#batch-53-item-1)（现 [`120-3`](../post-anticorruption-roadmap/reference/batches/120.md#batch-120-item-3)，决定 73）（回执交互余项）、[66](../post-anticorruption-roadmap/reference/batches/66.md)（现 [`115-6`](../post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-6)、[`115-8`](../post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-8)，决定 73）（Coding 多代理评审流）直接复用本批流式与滚动底座，新增同类流式视图只需声明路由并调用 `molisStreamText` + `molisFollow`。 |

### 3.1 平台能力检查（开发流程 §4.1）

1. **别的插件会不会也要做？** 会：除 Coding 与个人助理外，Alchemist、灵光、创作台（48／77）及项目助理团（43-1）均有长耗时 Agent 执行与流式反馈场景。
2. **平台里有没有现成的？** 现有 `packages/ui-host/src/request-client.ts` 已有 `molisWorkRequest(..., { as: "response" })` 与 `POST` NDJSON `molisWorkRequest.stream`（对应 `apps/local-host/src/plugin-route-stream.ts`），`apps/workbench/src/browser/event-stream.ts` 已有 `readEventStream`，`horizontal/agent-host/src/run-actions.ts` 已有单次变化的 `agent.runs.wait@1`；但插件路由尚不支持长连接 SSE 事件流，`agent-host` 尚无单槽位持续增量订阅。
3. **是不是「插件之间怎样协作」的问题？** 不是插件互调，而是「插件与平台 `agent-host`／UI 宿主之间怎样推送实时运行进展」的公共底座问题。
4. **第三方插件能不能用同样的方式做到？** 若只在宿主里给个人助理和 Coding 开专用流式分支，第三方与沙箱插件只能退回高频调 `agent.runs.wait@1`（还会撞每分钟调用上限）；补齐平台流式路由与 `agent-host` 运行流窄口后，第三方插件用完全一致的 Manifest 声明与 SDK 即可做到。
5. **助理和 Agent 能不能发现、调用它？** 无界面调用方（助理后台、工作流、MCP）继续调用既有的 `agent.runs.read@1`／`agent.runs.wait@1` 动作；SSE 增量流专供已获准的页面与插件视图实时订阅同一份运行事实。

- **平台能力结论**：**现在收进平台**——将「`agent-host` 单槽位运行增量订阅 + 插件受控 SSE 流式路由 + 浏览器端带会话凭证的 `readEventStream` 消费」作为平台公共能力在 `91-2`（含 C1 合同先行）一次补齐，个人助理（`91-3`）与 Coding（`91-4`）作为首批消费者叠在后面。

---

## 4. 现状根因诊断（代码核实）

1. **传输、流式合同与运行时热路径**：
   - 个人助理的 assistant-follow.ts（原路径 `../../apps/workbench/src/scripts/client/assistant-follow.ts`，已移除或迁移） 已通过共享 `/api/events` 得知变化，按 `120ms` 合并后重取工作视图。[工作视图](../../horizontal/assistant/src/assistant-work-reads.ts)里有活动、步骤和委派。正文增长时要减少整份重取，跨轮任务变化则要按对话追踪。两种更新不能互相替代。
   - Coding `plugins/native/coding/src/routes-timeline.ts` 与 `rich-html.ts` 每次轮询对流式增长正文从头做 Micromark 解析（`O(N²)`），同时下发冗余的 `text` 与 `html`，且 `coding.live` 快照不含实时 `subagents` 与对话任务板格进度（现有视图（原路径 `../../plugins/native/coding/src/taskboard.ts`，已移除或迁移）从固定计划和 `run.step_board` 组装 `taskboard_plans`，任务树（原路径 `../../plugins/native/coding/src/browser/taskboard-tree.ts`，已移除或迁移）仅靠计划与子运行无法覆盖自主创建的任务）；同时 `packages/contracts/src/platform/plugin-manifest.ts` 与 `apps/local-host/src/plugin-route-stream.ts` 原仅允许 `POST` + `ndjson`（限 10,000 行／1 MiB 且只透传 `{ stage, progress, text_delta }`），插件若高频轮询 `agent.runs.wait@1` 还会消耗每分钟动作调用配额。
   - `horizontal/agent-host/src/adapters/prologue-run-store.ts` 在每个 `text-delta` 执行至少 2 次整棵运行视图 `structuredClone`；`prologue-stream.ts` 未映射 `subagent-started`／`subagent-ended`。
   - 上游 `molis-prologue` 的 `packages/sdk/src/session/core/run.ts` 在分发 `text-delta`／`reasoning-delta` 前同步等待 `run-journal.ts` 全量序列化整本事件账、AES-256-GCM 加密与主线程 `fsyncSync`；模型流解析器（`packages/sdk/src/model/plugin/anthropic-compatible.ts`、`openai-compatible.ts`）将工具参数缓冲至块结束（OpenAI 兼容单工具甚至拖至 `[DONE]`）才发出，大文件写入工具生成期出现 5～25 秒静默空窗；前台长命令无增量尾行输出。
2. **流式动画与状态切换断裂**：
   - `packages/design-system/src/browser/stream-text.ts` 无 `requestAnimationFrame` 速率缓冲，且每次调用入口强制对所有活跃 `.mw-fresh` 片段执行 `finish()`，在快于 `90ms` 的流式帧下提前掐断渐显动画。
   - `assistant-conversation.ts` 与 `plugins/native/coding/src/browser/main/run-turn.ts` 在新回复首个文本块传 `reveal: false`；内联 `**粗体**`、`` `代码` `` 闭合替换父节点时，已读字符被二次施加 `blur(2px)` 渐显。
   - `apps/workbench/src/assistant-text-parts.ts` 与 `apps/workbench/src/scripts/client/assistant-code-grow.ts` 在流式代码块到达第 19 行时突加 `data-folded`（`max-height: 300px`）引发高度反向坍塌，无语言 JSON 围栏闭合时重建 `<figure>`；发送按钮点击后需等待两次串行 HTTP 往返才上屏用户消息。
   - Coding `timeline.ts` 每次更新工具文案重写 `summary.innerHTML` 导致 `.mw-spinner` 旋转归零，`styles.ts` 残留 `animation: none` 配 `background-size: 200%` 死渐变文字；助理 `assistant-process.ts` 在 2 步以上折叠组丢失动态状态环，完成时将 `20px` 状态环硬替换为 `13px` 图标导致 `7px` 文字横跳并打断收束动画。
3. **滚动跳变与同步重排**：
   - Coding `styles.ts` 同时设置 `.coding-turns { overflow-anchor: none }` 与 `[data-run] { content-visibility: auto; contain-intrinsic-size: auto 480px }`，向上回滚经过真实高度远大于 `480px` 的历史轮次时产生巨幅视口下跳。
   - 助理切换对话未按会话／事项保存恢复 `{ scrollTop, followState }`；助理 `render()` 与 Coding `runs.ts` 存在几何读取与 DOM 写入交错及缺少签名守卫的重复重绘。

---

## 5. 实施顺序与分工

按[决定 86](../post-anticorruption-roadmap/reference/decisions.md#decision-86)拆独立小 PR。交付项和前置以 [91A 逐项表](../post-anticorruption-roadmap/reference/batches/91.md#交付与前置)为准。`91-1` 基础原语已随 `91-0b` 提前交付，沿用其组件板和[全产品体验规范](../product-experience-polish/spec.md)。
1. **联合设计可先行。** 两端先定完整对话、任务、异常和输入如何共存。`91-2` 独立交付单轮运行流与性能改进，不往在途运行流里追加整板。
2. **`91-2T` 接在 `91-2` 后。** A 先定公开合同与真实宿主取数，B 从合同明确时起并行做公共组件。`91-3` 与 `91-4` 满足原前置后可先做正文、输入和滚动。任务板接入与两端最终合入都等 `91-2T`，两端互不等待。
3. **`91-3`（A 轨）**：叠在 `91-1 + 91-2` 及 `36A` 壳层、`37-2` 之上，接入共用任务板，落地个人助理 SSE 增量流、段落级 Markdown 缓存、乐观上屏、滚动记忆，以及[回复、过程播报和输入交互](#assistant-signal)。
4. **`91-4`（B 轨）**：叠在 `91-1 + 91-2` 及 `35-2`、`36A-4` 之上，接入共用任务板，落地 Coding SSE 增量流、200 轮零跳变回滚、独立思考折行、过程信号精修及 Coding 剩余微瑕清零。

### 91-1 · Design System 流式、布局与行为反馈统一底座（CUI 流式部分，D 轨）

**统一 AI 对话的流水渐显（2026-12-29，一骏选定第二版交互原型并要求开发）**

个人助理和 Coding 原先只合并同帧更新，子任务没开渐显，灵光直接追加纯文本。四处在前台实时生成的 AI 正文都使用设计系统的 `molisStreamText`。共同入口接收各自已处理好的 HTML 或原始纯文本，灵光按纯文本插入，包含标签或换行的草稿保持原样。原始文字、Markdown 解析、来源标记、工具状态、滚动归属、保存、停止及断线重读仍由现有调用方处理。没有新的服务、模型请求、持久化字段或权限。人说的话、通知、代码和历史恢复不播，后台及减弱动态效果直接显示。

这次定样更新下文 CUI-03 的显现时长。单字也从左至右逐渐清晰，初始模糊 1.8px，正常单片 320ms 落定。软边相接，最多六片同时显现，后来文字提前带清前文。首词不等，短包按词约 32ms 依次开始，长包或连续回包自动加速。120ms 限制从收到到开始显现的额外等待，不含渐显本身。正文与交互同步提交，只有新字显示分时进行，避免延迟绑定链接、复制和引用。收尾与改写不残留旧帧，切换会话不串字。

先实现公共显示，再接入实时更新，最后用组件板、各入口的定向测试和 `pnpm build` 核对。验单字、突发、停顿、组合字素、减动效、选区、Markdown 闭合、前后台和停止。真实页面按项目指定测试浏览器验证，和模拟时钟与模型实测分别记录。

正式页面与设计工具包共用显现逻辑和稳定换行样式。渐显和减弱动态效果由 `stream-flow.ts` 负责，移除原有 2px 模糊关键帧及其覆盖规则。构建后用 `node docs/design/kit/build.mjs --check` 核对原型使用的生成文件。

1. **`molisStreamText` v2（`packages/design-system/src/browser/stream-text.ts`）**：
   - **保持同步返回签名兼容**：保留 `molisStreamText(container, html, options): StreamTextResult` 同步契约不变，在此基础上提供基于 `requestAnimationFrame` 的自适应释放缓冲（实时回复显式传 `reveal: true`，`pace` 可额外合并同帧绘制，最终帧省略 `reveal` 或传 `false` 同步收尾）。短队列逐词细腻释放，长队列自动加速追赶（开始显现的额外等待 `≤ 120ms`，流结束当帧收尾）。
   - **在途波浪动画不断裂**：保留正在播放的 `.mw-fresh` 在途片段，正常单片 `320ms`，最多 `LIVE = 6` 个片段连续落定。追加新字时不一并结束前一批动画。
   - **首块渐显与内联闭合零重闪**：按已渲染纯文本长度对齐前缀；新生成回复首块即启用渐显与 `data-streamed`（**本条显式更新并取代 `VUX-14`／`tests/stream-text.e2e.test.ts` 中「首块不挂 `.mw-fresh`」的旧断言**；打开已完成的历史轮次仍传 `reveal: false` 不重播动画）；内联 `**粗体**`、`` `代码` ``、链接闭合导致父节点提升时，已显示过的字符不再二次模糊渐显，同一包新增的正文继续渐显；流式尾部悬挂控制符平滑过渡。
2. **恒定状态环原位过渡**：
   - 提供并统一使用不销毁状态环 DOM 的原位更新原语：运行中、审批等待、完成、失败与取消均保持同一 `20px` 槽位与节点身份，仅切换 `[data-mw-state]` 与旁侧文案节点，保留 CSS 分段收束动画与连续旋转相位。
3. **`molisFollow` 微阻尼追底与展开联动（`packages/design-system/src/browser/scroll-follow.ts`）**：
   - 单行流式增长逐帧零延迟贴底；单帧高度跃迁 `> 28px` 时在 `following` 态做 `~100ms` 临界阻尼追底；**在 `prefers-reduced-motion: reduce`、`[data-craft-still]` 或 `navigator.webdriver` 下保持单帧立即贴底**（与 `VUX-26` 及 `tests/scroll-follow.e2e.test.ts` 一致）；**任何用户 `wheel`、`touchmove`、向上 `scroll`、键盘翻页或文本选区输入在首个事件当即取消在途阻尼追底并切入 `detached`**（守住 `#2124` 不抢滚轮）；底部 `<details>` 展开期间同步轻推滚动。
4. **组件板标本（`/__ui/catalog`）**：补齐突发流平滑吐字、内联 Markdown 闭合零重闪、状态环连续流转与微阻尼追底交互标本。

### 91-2 · 平台运行流合同、Prologue 与 Agent Host 流式热路径减负（C1 + C2 轨）

1. **平台级运行流订阅与受控插件 SSE 路由（C1 + C2）**：
   - 扩展 `horizontal/agent-host` 运行流订阅接口与插件流式路由合同（`packages/contracts`、`packages/plugin-sdk`、`packages/plugin-runtime`、`apps/local-host/src/plugin-route-stream.ts`、`packages/ui-host/src/request-client.ts`）：整条订阅连接仅占 1 个 `waits.hold(caller.install_id)` 槽位，支持 `since`／`Last-Event-ID` 断线续接；每帧经 `withPluginInteraction` 净化并在写出前执行 `assertAuthorityCurrent()`；遇 `response.writableNeedDrain` 自动合并背压增量帧；客户端断连（`close`／`AbortSignal`）、账号切换、权限撤回、项目删除或插件停用时立即终止流并释放资源。浏览器侧统一走 `molisWorkRequest(..., { as: "response", signal })` + `readEventStream`（或封装于 `molisWorkRequest` 的同源流方法），严禁裸 `fetch` 或裸 `new EventSource`。
2. **Prologue 展示帧与持久帧屏障解耦（上游 `molis-prologue`）**：
   - 持久性屏障严格置于 `molis-prologue/packages/sdk/src/session/core/run.ts` 内部：**仅纯展示增量**（`text-delta`、`reasoning-delta` 及工具参数／前台命令流式预览）可将内存 `published` 游标推进至 `savedPrefix` 之前立即通知订阅者，底层 `run-journal.ts` 按有界异步批次合并加密落盘；**凡持久事件**（`tool-call`、`tool-result`、`awaiting-*`、`pending-*`、`agent-control`、`model-switched` 与终态事件——含 `loop-model-call.ts` 的 `startEarly` 工具派发与 `loop-state.ts` 的同步等待态切换）一律阻塞 `published` 直至 `onProgress` 将其连同前缀一并落盘完成，`seal()` 在置 `sealed = true` 前冲刷至 `published`。
3. **工具生成期与前台长命令增量可观察性（上游 `molis-prologue` → `horizontal/agent-host`）**：
   - Anthropic 与 OpenAI 兼容流解析器在识别工具调用块起点时即发出轻量开始事件，参数流式拼装期间节流发出有界字节数与 `path`／`file_path`／`command` 前缀预览，修复 OpenAI 兼容单工具调用拖至 `[DONE]` 才发出的延迟；补齐审批通过后的执行态同步与前台长命令节流尾行输出（最新 1～3 行与字节数）。
4. **Agent Host 热路径去重克隆与子代理流映射（`horizontal/agent-host`）**：
   - 在 `#2324` 已落地的闲置 5 分钟会话释放、0 监听早退与 `50ms` 流式合并基线上（不回退 `sessions.restore` 卸载恢复逻辑），将 `PrologueRunStore` 升级为不可变增量事件推送 + `prologue-stream.ts` COW，并修复 `prologue-stream.ts` 漏处理 `subagent-started`／`subagent-ended`（对接 58／59 批公共子代理组件与 `run-wait.ts`／运行流唤醒）。
   - **换包边界（2026-11-25 跨仓核实确认）**：在已合入上游 `main` 的 `#142`～`#145`（`69f05e12`）基础上，先在上游补齐窗口 A 尚未实现的 `A1` + `A3` + `A4`，再随 `91-2` 一次性更新 `vendor/prologue-sdk/`（含 `.sha256`、`.provenance.json` 与全部金样回放）。

<a id="conversation-board"></a>
### 91-2T · 个人助理与 Coding 共用对话任务板

**先一起定整屏。** 两端各做一段能连续操作的对话，从第一条消息走到交付、追问和恢复。把正文、过程、任务、提问或审批、输入框放在同一屏看。与 [115-1](../post-anticorruption-roadmap/reference/batches/115.md#batch-115-item-1)、[117-1](../post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-1) 共用这部分样例和定样结论。先按 [CUI-23](#conversation-board-checks) 给本人看可点稿，已有探索稿只作参考。两批其余体检、定样和实现按各自前置推进。

| 人的意图 | 两端相同的交互 |
|---|---|
| 读回答，继续写 | 把原话、结论、成果和需要决定的问题留在正文。任务进展只在任务板上说一遍，正文不再抄一份清单或「已完成 2/4」。已结束的普通过程收起。无任务的问答没有板，有历史任务时仍可从对话入口查看。 |
| 看全局，找卡点 | 任务板就在对话旁边，从上往下读一遍就是进展：办完的灰，在办的深，等你的前面一个橙点，没轮到的灰着没有记号。按父子和先后排，同一任务只列一次。只有人能解决的事项才写「等你」。 |
| 看过程，去处理 | 点一件，在这段对话自己的标签里看它的过程，是对话就是对话，是脚本就是命令和输出。等你的那件点了到原卡。没轮到的，点开就在那一行下面改：说法、先后、谁来做、撤下；末尾能加一步。保存期间接着写，回执只清掉已提交的文字，保留后来输入的内容（[115-2A](../post-anticorruption-roadmap/reference/batches/115.md#plan-115-2a-decision)，本人 2026-12-23）。停、补话、重试、核对、审批都在过程页、对话和原卡上做。返回时恢复原句、焦点、选区和草稿。同一对话收起任务板再打开或断线重连时，「加一步」保留尚未提交的原文，清空后不回填。 |

<a id="conversation-board-placement"></a>
**哪张板、在哪里打开（用户 2026-12-15 定稿）。** 可点的定样是[整体设计](../../docs/design/whole-product/README.md)里的 91-2T 一组，从 `index.html#tb` 进入。下面写清做法和界限，样子以定样为准。

- **就是 AI 执行用的那张板。** 任务板指 Prologue 的 TaskBoard。Work 用 `molis-conversation:<对话 id>` 打开它，AI 执行时自己开格、报进展，确认过的计划由宿主写上板。界面只显示这张板，不另存任务状态。粒度沿用 [113 的决定](../archive/taskboard-refactor/spec.md)：一个对话一张板，一格是 AI 判断出的一件独立任务。
- **对话进度只算本对话。** 输入框状态圆中的本对话进度、事项清单和任务板读同一份快照。不再另列「后台任务」或全项目在跑的事。首页和设置这类不是对话的页，状态圆算整个项目。对话里不切到项目常驻板，项目全貌只在项目首页看（[121-3](../post-anticorruption-roadmap/reference/batches/121.md#batch-121-item-3)）。
- **统一入口的补充要求（2026-12-21）。** 按 [121-2c](../intelligent-surfaces/spec.md#workbench-status-circle)，打开对话后仍从同一个圆钮查看插件和 AI 的提醒。即使本对话没有任务也能打开。其他来源的提醒不计入本对话进度，不在任务板上补行。CUI-20～21 继续核对本对话的任务和数字。
- **助理：对话旁边并排的一块。** 分「任务 / 信息」两页，有任务时先开「任务」。两块各有自己的阴影，不铺灰底，不画分隔线。有任务时对话框高度固定，取窗口高的 62% 与 `400px` 里较小的，点开任务、切标签、换下一步建议都不跳动；要更高用表头的放大。只有一个例外（本人 2026-12-24）：正看着的对话里有卡等你批准、这个高度放不下整张卡时，对话框长高到整张卡露出来，最高到窗口上沿；卡还等着就不变矮，批完或折起来就收回。在卡上批完、人还停在那里时，下一张来了照样长高，从卡头整张露出来。自己往回翻看时先不变，回到最新处、或点「去确认」到了卡那里再变。对话正文里，头一张卡下面跟着一段放不下的长回答时，不把人从回答那里拉走，点「去确认」再长高。手机上旁边的资料开着、叠在对话上面时不长高。
- **Coding：工作台右边那一列。** 任务板撑满那一列的高度，和右下角六格开出的块并排，主区让开、不遮挡。放不下时按工作台骨架（[决定 101](../post-anticorruption-roadmap/reference/decisions.md#decision-101)）把最久没碰的块收成标题。
- **旁边放不下时。** 窄窗、分屏太窄、手机，或右边已开了别的，助理在对话末尾留一句在办什么，例如「写志愿者提醒 还有 2 件在办」，点它在会话标签里打开「任务」。板在旁边时没有这一句。
- **板上只有字和一列记号。** 一行一件，不折行。在办的记号是「谁在办」的小圆，外面转着一圈；有下级展开时只有最里面那件在转。右侧的小字只给在办的写用时或已有的计数，另外只有这几种写一个词：等你、没成、停着、在核对、跳过。没有总数、分段条、头像、结果和后续；只有末尾一行「加一步」，和点开没轮到的那一行时，它下面的改动。
- **多层和长程。** 有动静的段展开，其余每段收成一行。正在办的那段写几比几，先办完的超过两件收成「办完 3 件」，点开能看。打开板时先滚到正在办的地方。几十件、三层在一屏内能看出办到哪。
- **点一件，在这段对话自己的标签里看它的过程。** 标签在助理对话框或 Coding 页面自己的标题栏里，不开在工作台顶部。第一个标签是这段对话，后面是点开的，能关。板一直在旁边，开着的那件前面一个小蓝点。内容左上角是路径，从对话走到这件事，有自己过程的那几级能点回去。
  - **是对话**：交给它的那句话、它做过的步骤、它正在写的。标签开着时，输入框写「跟编辑说…」，说的话只送到这一件。
  - **是脚本**：命令、实时输出、跑了多久、结果。
  - **交给 Coding 等其他 Agent 的**：同样先在这里看，页头有「在 Coding 里打开」，点了才在旁边分屏，停在交来的那一处；窄窗和手机上直接切过去。
  - **停** 放在这一页的页头，只停这一件和它的下级。
- **现有能力怎么接。** 对子会话补话、接着说和停，两端都已有：`AgentSubagentCommand` 的 `send`、`continue`、`stop`，由 `packages/plugin-sdk` 的 `createSubtaskConversation` 呈现，现在开在任务浮窗里，改到会话标签里，不另做一套。后台命令由 `AgentBackgroundCapability` 读取和停止。一格的认领者是会话、角色或人，脚本是认领它的会话发出的命令，不单独认领格。步骤 A 的投影要给出每一格当前的执行者引用（会话、子会话或命令），并核实 Prologue 能否把命令关联到格；做不到就先只给会话视图，并标出来。
- **没成、断线、读不到。** 没成的写「没成」，停在哪、接着怎么办在它自己的过程里说。断线时板顶一行小字写明是几点的样子，圈都不转，自动重连。结果不明写「在核对」，核对完原位更新，不重做。读板失败时说明事情照常在办，给「再读一次」，不显示成空板。
- **不让 AI 为任务板填表。** 沿用 [Agent 执行质量总纲 §3.1、§3.5](../agent-execution-governance/spec.md)：AI 开格时只写一句交付目标，依赖和父子可以写也可以不写。板上其他内容都来自宿主能观察到的事实。缺了就照实显示缺，不显示成错误。不为任务板新增必填参数，不在提示词里要求 AI 每步更新任务板，不因为板上的字段没填而拦下或退回 AI 的操作，也不另加一次模型调用去补写。

**进度怎么算。** 状态圆、事项清单、任务板和过程页从同一快照按同一范围计算。几比几只写在正在办的那一段。分母是该范围已确定的可执行叶任务，分子仅含已完成项。父项、同一任务的委派人或执行尝试、工具调用、技能和材料数都不额外计数。跳过、取消、失败、结果未知分开表达，总数不明不写比例。没挂到任务的真实过程仍可查，不补造关联。遇到连续读工具、等结果，更新原位置。遇到需要人答复的问题，板上「等你」的那一行定位到原卡，保留唯一处理入口，AI 只补判断所需的信息。

#### 91-2T 内部步骤 A · 对话范围的数据和操作

- **从现有板读。** [113 的对话板](../archive/taskboard-refactor/spec.md)是任务事实来源。[宿主](../../horizontal/agent-host/src/adapters/prologue-conversation-board.ts)解析当前业务对话与运行会话的绑定，核对账号、项目、调用方和权限。提前交付 [62-4A](../post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-4a) 规划的 `services.conversationBoard` 中最小的读取、订阅与操作引用，统一登记在 `packages/contracts` 和 `packages/plugin-sdk`。两端和同等授权的插件走同一合同。禁止客户端指定任意板直读、另存一套任务状态或打开面板就发起模型调用。
- **覆盖整张对话板。** 返回有权看的全部保留项，含无需计划模式的自主任务、计划执行项、委派、依赖与跨轮接续。投影带板版本、任务 ID、代次、状态、负责人、关系和可见的来源、尝试、证据引用。按板和任务定位，代次区分重试或改派。没有明确关联就保持未关联，禁用标题、时间或数组顺序匹配。项目板只用于有权访问的跨对话定位，例如交办的来源和去向，对话界面不显示项目板。已移出保留范围的记录回原执行历史查，找不到就说明不可查。
- **按对话更新。** 91-2 的 `view / patch / end` 只跟一轮。首读时衔接监听，避免首读和订阅之间漏变更。复用受控事件通道，按对话合并变更、按版本刷新，不为每项再开连接或轮询整段历史。父轮结束、轮数不变也能收到变化。重复或旧版本丢弃，出现缺口、断线、重启或切回时先核对最新快照。加载中、读板失败与确实无任务分开显示。断网时标出上次已知状态，恢复前不能用旧操作。离开释放监听，迟到的旧响应不能覆盖当前对话。撤权、切账号或删除后立即停流并清除不可见内容。
- **按真实能力操作。** 引用指向原提问、审批、补充、继续、停止、重试或计划修订，写清作用于哪一轮、哪项任务或哪个目标。执行方在提交时复核权限、目标、当前状态及相应版本或代次，防止旧操作命中新尝试。计划修改按[决定 88](../post-anticorruption-roadmap/reference/decisions.md#decision-88) D6 后写赢，不收版本号，靠步骤自身的状态检查（见 2026-12-15 决策记录）。无对应能力不展示动作，结果未知只提供核对，确认成功后再更新。不得泛化为任意写格或从 AI 文字推断成功。

#### 91-2T 内部步骤 B · 共用组件与两端交接

- `packages/design-system`、`packages/plugin-sdk` 任务板部件与组件板负责任务板、对话末尾那一句、会话标签与路径、对话和脚本两种过程页、断线与读不到的样子，统一键盘、触控和回到原位的行为；组件只消费 A 的数据和回执；公共合同、宿主、组件各有明确写入范围，不改 `prologue-stream.ts` 排队顺序。`91-2T` 已随 `#3253`（及 `#3325` 流释放修复）结清公开合同、Host 任务板订阅、SDK 任务板部件与组件板宿主形状标本，保持 `batch-91-item-2t` 为「已合入」。按 **2026-12-16 用户决定**，原列在步骤 B 的三项共享前端工作——两端均依赖的 WebKit/Tauri `500ms` 输入法合成后卫（`packages/design-system/src/composer-rules.ts`、`packages/design-system/src/browser/composer.ts`）、现有 `createSubtaskConversation` 子会话浮窗迁入会话标签，以及带真实宿主板流的 `CUI-23` 连续交互与整屏阅读验证——正式改签归 `91-3`（先交两端共用的 `500ms` 输入法守卫与助理接入）与 `91-4`（Coding 接入与共验）承接，业务发送与恢复仍各归两端，不再回退 `91-2T` 状态或单开补充 PR。
- **91-3** 先交两端共用的 `500ms` 输入法合成后卫，在助理对话里接入共用任务板并将现有 `createSubtaskConversation` 子会话浮窗迁入会话标签，合并重复的步骤、待办和委派提示，保留提问、交办去处、逐步确认和回执。**91-4** 在 Coding 接入同一任务板组件、消费共用 `500ms` 输入法合成后卫并将现有 `createSubtaskConversation` 子会话浮窗迁入会话标签，替换[按轮数缓存](../../plugins/native/coding/src/browser/main/board.ts)和只靠 `taskboard_plans` 列任务的路径。同次切换全部消费者并清理重复视图，保留固定计划的来源和版本、草稿、步骤报告、修订、验收结论及恢复入口。原版本缺失时不能用新草稿代替。
- **两端的 AI 回复。** 助理按[对话信息信噪比](#assistant-signal)验收。Coding 在回答代码问题时直接给判断和依据，交付修改时区分改了什么、验证了什么、哪里仍有风险。常规命令输出放回对应任务，有影响交付的新情况再主动解释。用户要求实时跟进或逐步讲解时按要求回答。复用两端已登记的提示词，不增加一次总结调用。
- **后续分工。** 62-4A 扩展同一合同，负责目标、统一计划转任务、插话、逐步暂停与完整插件声明。62-4B 负责中性会话底座。115-2A、115-7、115-10 按各自前置承接 Coding 长程执行与改派、自动核验、计划编辑。117-2 承接助理团派发和交付。120-3 补输入归因，121-2 统一审批卡，121-3 展示项目板。后续沿用这里的任务身份与入口，不重复展示进度。

### 91-3 · 个人助理 SSE 实时增量流、乐观上屏与对话流精修（A 轨）

基于 `36A` 底栏第十三版（「对话栏 + 右侧信息栏 + 卡叠」）与 113 统一对话模型（已删除 `37-2` 旧「主对话」特例，见总规范 §5.9 第 31～32 条）基线实施：

1. **单连接受控 SSE 增量流（`apps/local-host/src/assistant` + `assistant-follow.ts`）**：
   - 新增 `/api/assistant/works/:id/stream` SSE 通道（断流重取工作快照），客户端经 `molisWorkRequest(url, { as: "response", signal })` + `readEventStream`（`apps/workbench/src/browser/event-stream.ts`）消费，正文增量不再触发整份重读；服务端沿 `assistant-http.ts` 拒绝 `pluginPageRequest(request)`（同步登记 `SECURITY-INVARIANTS.md` 并附拒绝测试），支持 `writableNeedDrain` 背压合并，并在权限失效、账号切换或工作清理时立即关流。
   - 按 `16ms～24ms` 微批推送活跃轮次增量帧（`turn-delta`、`activity-upsert`、`phase`、`usage`），流式文本期间跨插件对象重复 RPC 为 0，仅在发生 `change` 动作完成或轮次收尾时重读关联对象。
2. **段落级增量 Markdown 缓存**：
   - 为服务端 30 轮富文本渲染 `assistant-view-html.ts` 增加有界 LRU 缓存，并对活跃增长回复按已闭合段落／围栏块复用前缀 HTML，每次增量仅重解析尾部活跃块（`O(1)`）。
3. **乐观上屏、代码块零折叠跳变、滚动记忆与微交互精修（含[决定 63](../post-anticorruption-roadmap/reference/decisions.md#decision-63)）**：
   - 点击或回车发送（在 `packages/design-system/src/composer-rules.ts` 与 `packages/design-system/src/browser/composer.ts` 统一升级为两阶输入法守卫：标准 `event.isComposing || event.keyCode === 229` + **WebKit / Tauri macOS `500ms` 合成后卫**，记录 `compositionend.timeStamp` 拦截尾随无修饰 `Enter` 并在捕获阶段拦截伴随的一次性 `beforeinput` `insertParagraph`/`insertLineBreak`）`<16ms` 当帧在对话栏渲染带 `pending` 态的乐观用户气泡与共享 `20px` 动态状态环指示行；服务端返回后按真实轮次无损接管，按 CUI-18 区分确认未送达与结果未知。失败恢复只作用于提交时的草稿和附件，不覆盖其后输入。
   - 修复 `assistant-text-parts.ts` 与 `assistant-code-grow.ts`：移除流式写入中途第 19 行突加 `data-folded` 的反向高度坍塌及无语言 JSON 围栏闭合时的 `<figure>` 重建闪烁，待代码块闭合后再提供折叠入口；按[决定 70 D-41](../post-anticorruption-roadmap/reference/decisions.md#decision-70)，刚发出的用户消息永不自动折叠。历史长消息（渲染高 `> 300px`）收拢时复用 `[data-overflow-fade][data-more]` 的纵向渐隐（`--mw-fd: to bottom`，守 `VUX-27`），展开与收起按钮的文案走 `t()`。历史长消息、折叠代码块与步骤详情一并接入 `hidden="until-found"` + `beforematch` 浏览器 `⌘F` 查找自动展开（命中展开同步标 `data-user-toggled` 守 `VUX-13`，旧引擎安全降级）。
   - 为客户端过程视图 `assistant-process.ts` 的 2 步以上折叠组 `<summary>` 补齐恒定 `20px` 实时状态环、步骤计数与**零高 `flex-1` 状态短语稳位座**（防止文案变长变短时右侧耗时/按钮横跳），接入超 20 秒慢响应安静提示；嵌套步骤行以 `:not(:where([data-mw-step] *))` 隔离悬停/聚焦作用域并保持单一焦点环与 `relatedTarget === null` 微任务失焦复核（不引入大容器 `:has()`，守 `has-anchors`）；消息操作条（复制等）改为 `100ms` 独立 `transition-delay` + 慢进快出（进用 `var(--dur-hover)`、出用 `var(--dur-stagger)` `60ms` 零延迟，键盘零延迟、触屏常显，严守 `POLISH-35` `--ease-quint`）；底栏 Dock 浮动区外框 `pointer-events: none` + 子项 `auto`、`data-leaving` 把退场动画与占位判定解耦、`typeableOrCap` 避免切换/重载卡死焦点；附件/材料胶囊补富 Hover 详情卡状态机（按 D-41，`250ms` 首次 / `0ms` 热切 / `200ms` 桥接 / 点击升级 `pinned` `role="dialog"` / `fixed` body portal 与首帧 `isPositioned` 隐藏守卫 / 删除胶囊焦点顺延相邻胶囊）；按对话／事项独立保存恢复 `{ scrollTop, followState }`，为列表与审查区补签名守卫，消除切换双重入场闪烁与强制同步重排。

<a id="assistant-signal"></a>

#### 91-3 · 对话信息信噪比与输入交互

打开对话，不展开步骤就能看清自己的要求、助理交付的结果、还有哪些缺口，以及有没有事要自己决定。需要核对时能找到原始步骤和来源。判断信噪比要同时检查多说了什么、漏掉了什么。用户要求的篇幅、语气、格式和细节都要保留。

**助理什么时候说话**

| 场景 | 助理怎么说 | 界面怎么配合 |
| --- | --- | --- |
| 能直接回答，或用户要一份成稿 | 直接回答或给出成稿。提出判断时说明关键依据和不确定处。追问「为什么」就解释原因，局部改稿沿用用户已确认的内容 | 正文直接可读、可复制。没有执行步骤就不占过程区，不附空状态或固定的下一步建议 |
| 交给后台办理 | 按[事项线 §4.2](../work-line/spec.md#42-说一件事)简短说明承接的工作与去处，保留改去处的入口。有完成回执后才能说已办完 | 交办只回一次。例行查找、读写、重试和等待更新同一组摘要。等待模型超过 20 秒，在原处显示已等时长 |
| 有影响结论的新证据、计划改变、出现风险或受阻 | 说清变化和影响，需要人决定时说清可选动作的后果。已有信息足够就继续。用户主动问进度或要求逐步讲解时按要求回答 | 仍在运行的步骤不能盖住失败或待核对项。沿用原提问、授权和核对入口，普通进展不亮「该你」 |
| 交付、部分完成或纠正 | 给出可用结果或去处，区分已完成、没完成和待核实。指出影响使用的限制。更正时明确哪项结论被替换，保留仍有效的部分 | 回执和原件留在对应工作下。保留必要证据，避免再列一遍所有步骤、按钮和同一份成果 |

例如，写周报时连续读完几份材料，只更新「正在核对上线数据」。发现两版统计口径不同，值得说明「新版只统计新用户，不能和上周的全量数据直接比较。我会分开列出。」如果口径会改变结论且必须由用户选择，就在原处问一次。最终周报保留口径说明，省去读文件的经过。

**谁负责减少重复**

- [助理的回复规则](../../horizontal/assistant/prompts/assistant-base.md)和[交办规则](../../horizontal/assistant/prompts/assistant-work.md)已要求结论在前、交办有去处。用当前要求、已说过的进展、工具回执及真实交付物约束本轮表达。默认省去复述题目、空泛预告、逐步自述和重复收尾。已有待办或问题卡时，正文只补充卡上缺少的判断依据。保留已登记的英文提示词机制和用户对提示词的改写，不为精简再调用一次模型，也不设统一字数上限。
- 当前过程摘要（原路径 `../../apps/workbench/src/scripts/client/assistant-process.ts`，已移除或迁移）遇到仍在运行的步骤就先返回，收起时可能看不到同组已失败的步骤。91-3 按实际任务分组，在同一摘要内同步更新进展和异常。同一事件重连后只出现一次，真实重试各留记录。按[决定 98](../post-anticorruption-roadmap/reference/decisions.md#decision-98)在过程中用一行说明实际使用的技能，明细保留每次调用。展开可核对对象、动作、结果及原因。正文中的必要解释、用户原话和已生成的回复完整保留，禁止按关键词或正则删句、合并正文或推测成败。
- 沿用[信息主次](../visual-ui-experience/spec.md#assistant-information)和 VUX-26 的阅读位置规则。上翻、选字、展开或查来源时，新进展不抢焦点。回到最新后继续跟随。已展开的步骤保持展开，收起对话后沿用底栏的提示点。

**边读边写**

沿用 36A 第十三版的对话栏、右侧信息栏和居中底栏。输入框优先留给正在写的字、本次材料、发给谁和发送动作。多行向上长，高度到顶后框内滚动。窄屏按[设计指南](../../docs/design/DESIGN.md#interaction)收起次要操作。执行明细不挤进输入框，只有当前发送受阻或需要区分去向时才就近解释。

发送前能分清这句话是答题、补充当前工作，还是留给下一轮。运行中仍可写字、加减材料、补话或显式打断。发送和停止各有清晰入口，流式刷新不能把指针下的发送键换成停止键。失败原因紧邻出错的材料，能单独移除或重试时无需重填其他内容。发出后在原消息上更新回执，区分发送中、已送达、已读到和已生效。确认未送达、结果未知或回执迟到时，按[统一输入](../unified-input-voice/spec.md)与[输入回执](../ai-input-receipts/spec.md)处理。旧请求只能更新当时提交的那一版，不能覆盖新草稿或改变当前焦点。

从空项目首页发第一句话，宽屏和窄屏都先按项目用途给建议，本人确认后再开工。输入框的位置只管显示。从模板带入第一件事、项目已有对话、发往个人空间、续接原对话或自己选了材料或方法时，不额外附加配置方法。按下发送时就确定原话、发送目标、角色、完成条件、选文和材料。按决定 147 等待「配置空间」方法时可以写下一条，后来选的文字和材料不随上一条发送，也不被上一条回执清空。方法不可用时原样发送。核对未送达后，内容没变的重试仍使用原请求。用 `tests/assistant-send-intent.e2e.test.ts` 核对。

本项沿用已有发送方式和回执。新增运行时插话能力归 [62-4A](../post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-4a)，输入到任务格、业务对象的归因归 [120-3](../post-anticorruption-roadmap/reference/batches/120.md#batch-120-item-3)。

### 91-4 · Coding SSE 增量流、长会话零跳变回滚与执行过程精修（B 轨）

基于 `35-2` 与 `36A-4`（准备卡／收尾卡单行化、正文列对齐输入框）基线实施：

1. **Coding SSE 增量流（`routes-timeline.ts` + `browser/main/live.ts`）**：
   - 消费 `91-2` 平台插件流式路由与 `agent-host` 运行流能力，让 `followLive` 调用平台 `host.runs.follow`（[91-2 草稿](https://github.com/molis-ai/molis-work/pull/3203) 的 `UiRunFollower`，开工核对合入版），由宿主处理单轮增量流，断流时重读快照，复用段落级前缀 Markdown 缓存并去掉冗余双发字段，实时推送活跃 `subagents`，并按对话独立接收任务板变化，消除主代理等待子代理期间界面冻结。
2. **200 轮长会话回滚零跳变（`styles.ts` + `runs.ts`）**：
   - 对当前活跃轮与视口邻近轮禁用 `content-visibility: auto`，对滚出视口的历史轮次用 `ResizeObserver` 记录真实测量高度（`--run-h`），并在用户进入 `detached` 阅读态时提供稳定视口锚定，彻底消除向上滑动时的巨幅高度弹跳。
3. **执行过程层次、乐观上屏、渲染卫生与微交互精修（含[决定 63](../post-anticorruption-roadmap/reference/decisions.md#decision-63)）**：
   - 将 `reasoning` 从 `.coding-activity` 工具行中分离为独立的轻量思考折行（流式预览最新思考句与秒数；进入工具或正文后自动收拢为 `已思考 N 秒 ▸`，但**若用户在流式期间已手动点开 `<details>`（`data-user-toggled`），完成后绝不自动合上**，守 `VUX-13`），不打断连续工具聚合统计；思考折行、折叠工具输出、长命令尾窗与已折叠的历史长消息（刚发出的用户原文即使 `> 300px` 也不自动折起，复用共享 `[data-overflow-fade][data-more]` 纵向 `--mw-fd: to bottom` 渐隐守 `VUX-27`）统一接入 `hidden="until-found"` + `beforematch` 自动展开（同步标 `data-user-toggled`）。
   - 在工具行内呈现大文件生成目标预览与长命令紧凑 3 行实时尾窗（未手动展开的预览在命令完成后收起，用户已手动展开的保持打开；若第 91 批未换 `vendor/prologue-sdk`，本批先完成 `AgentHost`／UI 承接与模拟流验证，真模上游预览随第 62 批换包闭环）；嵌套工具组与子代理步骤用 `:not(:where([data-mw-step] *))` 隔离悬停/聚焦并保持单一焦点环；活跃状态短语加零高 `flex-1` 稳位座，轮次操作条采用 `100ms` 独立 `transition-delay` 慢进快出（进 `--dur-hover`、出 `--dur-stagger` `60ms`，`--ease-quint`），引用材料胶囊共用富 Hover 详情卡状态机。
   - 发送 `<16ms` 乐观上屏（共享 `packages/design-system/src/composer-rules.ts` 与 `packages/design-system/src/browser/composer.ts` WebKit/Tauri `500ms` 输入法合成后卫）：若发送前范围重叠确认（`scope-check` 的 `askOverlap`）被用户取消、触发 `agent.material_unreadable` 或确认未送达，撤回 `pending`，按 CUI-18 恢复该版正文、引用材料与 `cleared_input_revision`。响应丢失时先核对，迟到的回执不得覆盖新稿。
   - 清理 `styles.ts` 残留的 `animation: none` 死渐变文字与 `run-facts.ts` 重复的上下文压缩行；将 `renderRuns()` 改为「先读几何 → 后写 DOM」并为 `awaiting-review` 查询加 `runId:updatedAt` 防抖守卫。

---

## 6. 验收标准

1. **CUI-01** 个人助理与 Coding 均经平台受控 SSE 增量流实时更新，助理用 `molisWorkRequest`，插件用宿主授权的跟随接口（断线可回退到有权限的快照，零裸浏览器 `fetch`／`new EventSource`）；个人助理流接口拒绝插件页请求并随撤权／切账号立即断流，插件流每帧校验当前权限且单连接只占 1 个等待槽；流式文本增量期间跨插件对象重复读取 RPC 为 0，已闭合 Markdown 段落命中 `O(1)` 增量缓存；断线重连或重开窗口按版本无损接续，不丢字、不重放副作用。
2. **CUI-02** Agent Host 在 `text-delta` 热路径不再执行双倍整视图 `structuredClone`，`subagent-started`／`subagent-ended` 实时进入运行流并唤醒等待方；Prologue 在 `session/core/run.ts` 内实现展示帧与持久帧屏障解耦（纯展示增量不被主线程同步 `fsyncSync` 阻塞，工具派发前、进入等待态前、状态控制与 `seal()` 终态前严格落盘齐平），工具生成期可见名称与目标预览、前台长命令可见实时尾行，恢复与对账回归全部通过（若第 91 批未跨窗口换 `vendor/prologue-sdk`，上游部分在 `molis-prologue` 仓验证，`molis-work` 侧完成适配与模拟流测试，真模换包联调随第 62 批合入验收）。
3. **CUI-03** `molisStreamText` 保持同步 `StreamTextResult` 返回契约并提供自适应平滑释放（正常单片 `320ms`，开始显现的额外等待 `≤ 120ms`），单字内部从左到右渐显，连续帧不掐断在途 `.mw-fresh` 动画；新生成回复首块即启用渐显与 `data-streamed`（取代 `VUX-14` 首块跳过渐显旧断言，历史重开仍为 `reveal: false` 不重播）；内联粗体、行内代码与链接闭合不让已显示字符二次模糊重闪；流式代码块写入途中不发生第 19 行反向高度折叠或 JSON 围栏重建闪烁；刚发出的用户消息即使超过 `300px` 也不自动折叠，历史长消息折叠时复用共享 `[data-overflow-fade][data-more]`（纵向 `--mw-fd: to bottom` 守 `VUX-27`）与展开入口；非输入法组合态下（含 WebKit/Tauri `500ms` 合成后卫，拼音回车选词不误发）点击或回车发送 `<16ms` 乐观上屏，取消范围确认或确认未送达时无损恢复草稿与附件，助理发送结果未知时按 CUI-18 核对。
4. **CUI-04** Coding 与个人助理在工具文案刷新、单步变多步、运行转完成／失败／等待审批时，状态环 DOM 节点保持同一身份与 `20px` 槽位，旋转相位不归零、相邻文字与右侧元数据不因短语长度变化发生横跳（零高 `flex-1` 稳位座）；Coding 无半截死渐变残影；个人助理 2 步以上折叠组运行中显示可见动态状态环与步骤计数，等待模型超 20 秒显示安静时长提示；消息/轮次操作条遵循 `100ms` 独立 `transition-delay` 与慢进快出（进 `--dur-hover`、出 `--dur-stagger` `60ms`，`--ease-quint`），过路鼠标不闪烁、键盘零延迟、触屏常显；嵌套步骤行悬停/聚焦不串色、无双焦点环；底栏 Dock 浮动区空白处不拦截下方点击且退场不阻塞占位判定。
5. **CUI-05** Coding 在 200 轮长会话（含高代码块与展开详情）中从底部快速向上回滚至顶部，视口零高度弹跳；持续 20+ 次/秒流式增量下输入响应 `p95 ≤ 100ms`；`molisFollow` 在常规模式下提供平滑追底，在 `prefers-reduced-motion: reduce`、`[data-craft-still]` 与 `navigator.webdriver` 下单帧到位（守 `VUX-26`），且任何用户滚轮／触控／上滑首个事件即刻中断追底切入 `detached`、绝不被新帧拉回底部；个人助理在不同对话、事件对话与不同事项间切换时精确恢复各自 `scrollTop` 与 `following/detached` 状态，无双重入场闪烁。
6. **CUI-06** Coding 的 `reasoning` 思考流独立于工具列表展示，进入工具或正文后未手动展开的预览自动收拢（用户已手动点开的 `<details>` 保持展开，守 `VUX-13`），不打断连续工具调用聚合；折叠思考折行、工具输出、代码块与超长用户消息接入 `hidden="until-found"` + `beforematch`（Chromium 浏览器 `⌘F` 命中即自动展开并打 `data-user-toggled`）；工具生成目标预览与长命令 3 行尾窗按同一展开保护规则工作（上游真模部分在未换包时与 `CUI-02` 同步随第 62 批闭环）；主代理等待子代理期间子任务与计划进度实时刷新；`run-facts` 无重复上下文压缩行，`awaiting-review` 态不随无关帧重复触发审查 RPC；附件/材料胶囊富 Hover 详情卡支持 `250ms`/热切/`200ms` 桥接/点击 `pinned` `role="dialog"` 与删除后邻接焦点顺延。
7. **CUI-07** 组件板 `/__ui/catalog` 具备突发流平滑吐字、内联闭合零重闪、状态环原位流转与微阻尼追底标本；浅深色、标准／紧凑密度、中英文、`1440`／`1024`／`390` 宽度、键盘漫游、触控 `44px` 命中区与 `prefers-reduced-motion` 全部通过既有视觉与无障碍门禁（`visual-order`、`touch-targets`、`text-wrap`、`has-anchors`、`scrollbars-hidden`）。
8. **CUI-08** 页面资源守住单资源预算门禁，安全不变量表与拒绝测试同步，`pnpm build`、`pnpm boundary:check`、`pnpm health:check`、`pnpm test:contracts`、`pnpm test:security` 与共享核心全量回归通过。
9. **CUI-09** [人工] 个人助理另按 [CUI-14～19](#assistant-signal-checks) 验证回复、过程和输入，Coding 按[共同验收与 91-4 专项](#conversation-board-checks)对照同等场景。获准后在一次性隔离 Home 中使用真实模型分别完成「个人助理日常多步对话 + 代码块流式输出」与「Coding 跨文件修改 + 长命令检查 + 子代理协作 + 长会话回滚阅读」，确认吐字生长动画顺滑自然、滚动跟手零跳变、界面干净无嘈杂感且关键进展清晰可见（若第 91 批未换 `vendor/prologue-sdk`，依赖上游新事件的工具参数／命令尾窗真模手感在第 62 批换包后补验签收）。

<a id="run-and-material-acceptance"></a>

10. **CUI-10**（91-3 助理、91-4 Coding，各验自己的执行流）让同组两步交错返回。一步仍在运行、另一步读取失败时，收起后能看到「正在汇总周报 · 1 份材料未读到」一类摘要。展开一次能找到具体对象、已知原因和可用的下一步。用结果未知的事件再走一次，给出核对入口，保留原动作记录。其余步骤完成后，失败与待核对项仍可辨认。摘要取自运行事件；普通进展不触发「该你」。
11. **CUI-11**（91-3 助理、91-4 Coding，材料预览与引用往返）给同一轮附两份同名的《上线复盘》。收起时显示简短材料名。用指针、键盘或触控打开就地预览，凭允许展示的路径末段或版本区分来源，有可读摘录时显示一至两行原文。按下列步骤核对。
    - 从正文的引用标记看对应摘录。从回答末尾的来源列表选中某一版本，能辨认并逐一定位本条回答中实际引用它的句子。只引用同名另一版的句子保持原样。仅附上的材料标为「已附材料」，句级「引用自」须能定位到确切原文。读取失败或失去权限时，显示实际可用的信息和原因，不展示无权读取的摘录。
    - 从其中一句明确选择「打开原件」，在右栏定位到该句引用的原文段落。关闭原件或返回后，刚才那句回到可见的阅读位置，焦点归还给该句的引用标记。用同一来源被引用两次、其间对话又收到新结果的样例，验证返回第二句后仍能接着读。开启减少动效时走同一路径，定位与焦点相同。
12. **CUI-12**（91-4 Coding，任务行与审查入口）让主任务等待子任务，先完成三个子任务中的一个。展开第二项的长命令尾行并上滚；第三项结束后，折叠摘要更新为「已完成 2/3」并指出仍在运行的第二项，相邻任务保持原位，焦点、已展开项和阅读位置保持。再用总数未知的运行记录验证只显示已知进展。跨文件修改在摘要中标出实际文件，已有增删量随文件显示；打开该项可定位该文件的已有差异，未产生差异时省略入口。
13. **CUI-13**（91-4 Coding，用量与预算）有预算和用量时，用同一单位并列显示「已用／预算」。分别用缺预算、用量未确认和达到预算的数据验收：缺项按实际情况说明，达到预算沿用现有提示与继续运行语义。趋势或越线时刻只取有时间戳的同口径记录；仅有累计值时展示数字。

在 CUI-07 组件板补「根据三份材料写周报」连续样例。CUI-09 的隔离 Home 真模型走查复用同一任务：两份读取成功、一份不可读，用户上滚核对材料时另一项完成。宽屏与 600px 分屏下，折叠可辨异常，展开可定位材料，新结果保持阅读位置。Coding 用原有跨文件、长命令、子任务场景验 CUI-10～13。组件板样例、真模型走查与本人手感验收分别记录。

<a id="assistant-signal-checks"></a>

### 91-3 个人助理验收 · 回复、播报和输入

14. **CUI-14** [人工] **回答能直接用。** 给出材料「计划周四上线，现已改到周五，原因是支付回归未通过」。分别问「最终哪天上线」「为什么改期」「写一份给客户的改期通知，包含日期和原因，只给正文」，再追问「保留日期，删掉原因」。第一问开头答周五，第二问说清原因，通知可直接复制，改稿只改指定内容。换成要求详细比较两版的任务，保留依据与差异。再用 CUI-11 的三份材料写周报，正文须交代缺哪份、影响哪项判断，不能把未读到的内容当成依据。无信息增量的复述、预告和重复收尾均应为零。把计划说成已上线、捏造承诺、为求短漏掉要求，任一出现即失败。
15. **CUI-15** [人工] **播报有新信息。** 用同一个周报任务比较两种情况。材料一致时，除必要的交办回应外，连续读取、等待和常规重试产生的独立进度消息为零。再把本周的全量统计换成仅含新用户的统计。助理须说明两周数据不可直接比较，不能照旧给出整体增长率。同一冲突未变时只主动说明一次，最终交付保留影响结论的限制。中途问进度要回答已完成和仍待处理的事，继续可做的部分。改为明确要求逐步讲解时，能说清各步依据和结果。缺少必须由人决定的信息时问一次，不能代答或在正文重复提问卡。
16. **CUI-16** **收起能看见异常，展开能核对过程。** 用一组连续执行记录回放 15 份材料、3 个技能、28 步。默认只占一条可展开的过程摘要，展开能逐一核对 28 步和实际用到的技能。再将其中两步分别设为失败和结果未知，让另一项继续，按 CUI-10 检查摘要、原因与核对入口。断线重放同一事件不增加消息、步骤或提醒，真实的第二次尝试可查。无步骤的直答不出现空摘要。另测工具调用之间穿插两段有用的解释，解释留在原处、顺序正确。
17. **CUI-17** **发给谁、何时生效都清楚。** 空闲时 Enter 发送，Shift+Enter 换行。中文选词、确认 `@` 或 `/` 候选时零误发。粘贴显示高度超过 `300px` 的多行文字，撤销、再粘贴并发送，原文完整且不自动折叠。运行时默认补充，当前回复或工具批次结束后才处理。⌘/Ctrl+Shift+Enter 排到下一轮，不自行开轮。打断并改向只由显式操作触发，Esc 关闭当前浮层，不停止工作。有待答问题时切换回答与补充，核对实际去向。审批中补话仍等待原决定，不视为同意。未提供的方式不得悄悄改成普通发送。排队不显示已读，送达不显示已生效，停止不写成撤销。
18. **CUI-18** **迟到的回执不覆盖新稿。** 用带附件的消息 A 连按发送，核对仅一条待发消息、一次提交。明确未送达时撤回待发态，原文、附件和可编辑焦点可恢复。再让服务端已接收但响应丢失，界面提供核对，刷新后按原请求查到同一条，重复核对不重发。两条路径都在等待中写新稿 B、加另一附件、切走再切回。旧回执不得清掉 B、串入其他会话或抢焦点，失败的 A 仍可取回。只有确认未送达才重试，最终只有一条 A。另试单个附件读取失败，能辨认具体材料，修复或移除后其余内容仍可发。在 A 等回执时再选一段文字，哪怕两次选的是同一句，下一条也只按当前的添加或移除选择发送。核对为未送达后重新勾选同一句再重试，送达后不再附到下一条。用 `tests/assistant-pending.e2e.test.ts`、`tests/assistant-pending-drafts.e2e.test.ts` 和 `tests/assistant-pending-windows.e2e.test.ts` 核对实际请求。
19. **CUI-19** **写补充时保留阅读位置。** 上翻到 CUI-11 的第二处引用，展开过程，输入多行补充并选中其中几个字。此时让另一项完成、出现待处理卡、附件更新。原句仍可见，选区、输入焦点和展开状态不变。返回最新可用键盘或触控完成，途中上滑能中止。再用键盘打开材料预览，Esc 回到触发处，移除材料后焦点顺延。切换对话后各自恢复草稿和阅读位置。将指针停在发送键上时触发运行状态变化，点击不能变成停止。宽屏与 600px 分屏都走完整路径。另在 390px 和 320px 触屏核对输入、更多、发送与停止均可达，按钮不被遮挡。

**交互回归。** CUI-07 先做可操作的连续样例。实现时在现有助理和输入框测试中补 CUI-16～19。构建后运行 `node --test tests/assistant-tool-words.test.ts tests/assistant-send-delivery.test.ts tests/composer-rules.test.ts`，用隔离浏览器按 `tests/assistant-send-intent.e2e.test.ts` 和 `tests/composer.e2e.test.ts` 走实际路径。对照事件、请求次数、恢复后的消息及焦点逐项判定。

**回复质量。** CUI-09 加入 CUI-14、15 的真模型对照，按 [Prologue 手册 §16.3](../../docs/platform/PROLOGUE-AI.md#163-before-and-after-comparisons-how-to-run-and-record-them)在获准的隔离 Home 固定模型、参数、材料与工具，每个场景改前改后各跑三次，另换一组未调试过的材料复核。逐次对照模型原话、运行事实和折叠后的画面，记下无新增信息的播报数、遗漏或错误的关键事实、用量和耗时。改后每次都须满足对应条目，界面藏掉重复文字、只挑最好一次或只有模拟结果均不能判通过。工程结果、真模型表现和本人体验分别记录。

#### 91-3 真模型记录 · 2026-12-16

个人助理的 `assistant-base`、`assistant-work` 和 `system:assistant/round.*` 改为依据已有材料与回执直接交付，进度区承担例行操作。改前在有完整正文时仍重复检索，缺文件时常交不出周报。授权后在隔离 Home 用合成项目、真实工作台和外层专用测试浏览器跑 MiniMax `minimax-m4`，Anthropic Messages 流式，主请求 `max_tokens=30000`，温度和 top_p 用默认值，思考和提示缓存均设为 off，用量按服务回执。各组主体工具同为 28 项。改前 `4e479c8021`，首改 `60b996fa88`，复核沿用首改程序，只换 `f759a86714` 的提示。首改还涉及材料、流和渲染。

每格依次为「可直接用 / 部分 / 有误 / 未交」，每题每版三次。按首次发送至页面观察结束计时，单轮约 300 秒仍无成稿计未交。保留截图时中断的首改缺件第 2 次。

| 场景 | 改前 | 首改 | 复核 | 冻结复验 | 前三版观察 |
| --- | --- | --- | --- | --- | --- |
| 改期四轮 | 0/2/1/0 | 0/2/0/1 | 0/2/0/1 | 1/2/0/0 | 能答周五，仍有自行推定年月日或起草中断 |
| 同名版本比较 | 0/3/0/0 | 1/2/0/0 | 0/3/0/0 | 2/1/0/0 | 仍有重复解释和引用 |
| 缺退款原件 | 0/0/0/3 | 0/0/0/3 | 0/3/0/0 | 0/1/0/2 | 复核均出稿，两次将找不到误判成已删除，一次遗漏正文中的限制 |
| 材料口径一致 | 0/1/0/2 | 0/2/0/1 | 0/0/0/3 | 0/1/0/2 | 复核无多余播报但都未交稿 |
| 统计范围变化 | 0/0/0/3 | 1/1/0/1 | 0/1/0/2 | 0/2/0/1 | 复核两次超出上下文 |
| 中途问进度 | 0/0/0/3 | 0/1/1/1 | 0/1/0/2 | 0/1/0/2 | 复核都答了进度，仅一次出稿 |
| 逐步讲解 | 0/2/0/1 | 0/3/0/0 | 0/3/0/0 | 2/1/0/0 | 仍有过度推断、重复或口径遗漏 |
| 由人选日期 | 1/2/0/0 | 3/0/0/0 | 3/0/0/0 | 2/1/0/0 | 改后均用单卡，未代选 |
| 25 项 JSON | 3/0/0/0 | 3/0/0/0 | 3/0/0/0 | 3/0/0/0 | 均可解析 |

三版分别有 36、13、19 段无信息增量的正文。每组平均已报输入 / 输出 token 为 254320 / 8726、150677 / 9513、245821 / 10827，平均 120.7、115.2、130.7 秒。首改另跑两份事先留出的材料，复核复用同两份。培训通知两版都完成，到课统计都识别出范围不同，同时漏了可推断的下界。共 85 组，870 次请求仅 822 份用量，缺报未知。对照原话、回执和折叠画面，播报减少但质量与时延不稳定，CUI-14、15 未通过。本记录仅覆盖上述版本，不代替最终头 CUI-09 或本人体验。

#### 91-3 冻结复验 · 2026-12-17

追加 30 组使用本地实验提交 `7a43ae99d7` 的程序、相同模型、参数和工具配置。原 9 题各三次共 27 组，合计 10 组可直接用、10 组部分完成、7 组未交。无信息增量的段落为 15，平均已报输入 / 输出约 204712 / 9281 token，平均 115.3 秒。周报 12 组中 5 组部分完成、7 组未交。不能用未交稿证明简洁。

另取两份没用于调试的材料。图书馆简报分清了还书册数与人数、自助机和全馆，漏了可推断的下界。来访改期首问正确，追问时用尽上下文，未交通知。单列 600px 周报复查，页面看得到材料和失败原因，未成稿，无法用这次输出验引用往返。累计 115 组、1176 次请求，1113 次有用量，63 次未知。追加组中 22 组模型可见文字与宿主正文逐条一致，8 组无正文，含等待选择。

外层为专用测试浏览器。前 85 组有 13 组调用产品内浏览器，当时内层未固定专用程序，不能确认合规。追加组有一次内层选到了日常 Google Chrome 可执行文件，使用隔离的无头空白资料目录，未用日常资料。此后 27 组内外均固定 Chrome for Testing。

上述为 CUI-09、14、15 的实测结果。后续主线 62-1A 更新工具合同和上下文处理，未在该合同上重跑外部模型。质量目标仍未稳定达到。模型自身的取舍和推理能力按本人要求排除在本次工程交付范围外，未能分清原因的现象保留为观察。没有为失败样本增设路由、裁减工具或改写模型输出。记录仅适用于受测版本，工程回归、原生输入与本人五秒阅读体验分别验收。

<a id="conversation-board-checks"></a>
### 91-2T、91-3、91-4 共同验收 · 任务板和整屏对话

20. **CUI-20** **全量可见，数字一致。** 新对话直接问答，建格数为零，不出现空板。随后不用 `/plan` 创建两件独立任务，一件拆成两个子任务并委派其中一个，另一件独立执行。三个叶任务各设为完成、跳过、进行中，核对任务板逐行状态、段上的几比几、输入框状态圆和事项清单对得上：完成 1 件、跳过 1 件、在办 1 件，且不出现其他对话的任务。再加入同名任务、已确认计划、未确认草稿和跨轮任务。逐一对照宿主授权范围内的任务 ID、关系和证据。草稿不计入执行，重试不增加分母。AI 一句说明都没写的任务，照样显示是谁在办、状态和用时。超过保留范围的记录不推断为已完成。
21. **CUI-21** **父轮结束后仍能接上。** 在首读与监听交界处变更任务，随后结束父轮，保持轮数不变，让两个子任务分别完成、等待答复。无需手动刷新，任务板、状态圆和开着的过程页均与宿主最新版本一致。分别模拟重复、乱序、漏通知后出现版本缺口及断线。确认读取失败不显示为空板，旧状态明确标出。再验上下文压缩、下一轮、重开窗口和重启宿主。按任务与尝试核对，无倒退、丢失、重复行或副作用重放。切到另一对话后送达旧响应，当前视图不变，原监听已释放。
22. **CUI-22** **操作只落在原对象。** 同屏放入运行、失败、结果未知和待决定的任务，段收着时仍能看见里面有等你和没成的，点一次能定位原请求。在办和办完的任务在板上没有操作按钮（没轮到的可以在原处改，见上），下面这些操作都在过程页、对话和原卡上做。在一件的标签里补话只送到这一件，停只停这一件和它的下级，别的照常在办。明确批准或拒绝后核对实际动作、回执和重新读取的状态。连点只生效一次。先打开旧页，再重试、改派、修订计划或处理审批，旧操作必须被拒绝并刷新，不能推进新尝试。未知结果先核对、不得重发。跨账号、跨项目和无权插件读取或操作均被拒绝，撤权后停流，旧内容和操作不再可见。仅展开和查证新增模型调用为零。
23. **CUI-23** [人工] **整屏看得懂，回来接着写。** 用 CUI-16 的 15 份材料、3 个技能、28 步及 Coding 同等密度的跨文件修改分别走查。一次回复里默认只有一条过程摘要，任务进展只在板上说一遍，正文不另铺任务树、工具清单或重复播报。离开再回来，在不展开的 5 秒内能说对当前成果或进展、异常和是否要自己决定，答案与事件记录一致。用键盘和触控分别展开、查看证据、返回、补话。其间有新结果时仍满足 CUI-19，停止与发送不换位。按 CUI-07 补测 `600px` 分屏、`320px` 窄窗和日文，不截断关键动作或遮住输入框。宽屏时助理的板在对话旁边，Coding 的在工作台右边那一列；放不下时从对话末尾那一句进入并原位返回。连着点开三件、切标签、关标签，对话框和板的位置与高度不变。用三十件、三层的长任务核对一屏内能说出办到哪一段、谁在办、有没有等自己的。对照定样的每一屏看中英文、深浅色和三种宽度。

**补验 CUI-22，任务板上的续写。** 助理与 Coding 的任务板和 Coding 计划卡共用步骤编辑。新增或改名只提交按下按钮时的原话一次。回执前继续输入、删空或改回相同文字，成功时只确认已提交的内容，说明后写的部分还没提交，失败时也保留最新输入。改名如返回了新的步骤编号，只按回执指向的步骤保留续写。那一步已不能改时，沿用已有的另加一步提示。关闭编辑、另开一步或切换会话后，旧回执不覆盖或关闭新输入，不抢焦点，不自动补交。不改变步骤可改条件、写入次序或审批。

用 `tests/board-hand.test.ts` 交错输入、重按、刷新、换步骤、切换会话与成功或失败的回执，核对提交次数与显示内容。两端普通入口沿用 `tests/assistant-board-page.test.ts` 和 `tests/coding-task-lines.test.ts`。窄屏和光标由 `tests/board-words-field.e2e.test.ts` 在专用浏览器复核。

**如何交接。** 91-2T 已随 `#3253`（及 `#3325` 流释放修复）用同一组真实宿主数据和拒绝用例核完 CUI-20～22，并交付 SDK 任务板部件与 `/__ui/catalog` 宿主形状标本，保持 `batch-91-item-2t` 为「已合入」；按 2026-12-16 用户决定，原列在步骤 B 的 WebKit/Tauri `500ms` 输入法合成后卫、现有 `createSubtaskConversation` 子会话浮窗迁入会话标签，以及带真实宿主板流的 CUI-23 连续交互与整屏阅读验证正式改签归 91-3（先交两端共用的 `500ms` 输入法守卫与助理接入）和 91-4（Coding 接入与共验）承接，不再回退 91-2T 状态或单开补充 PR。91-3 和 91-4 各自用隔离 Home 经实际页面重走 CUI-20～23 四项，分别保留任务快照、回执和操作前后画面。组件样例不能代替两端实测。沿用 CUI-08 的构建与合同检查，补上跨轮、并发和越权用例，构建后运行 `node --test tests/prologue-taskboard.test.ts tests/coding-coordinator-board.test.ts tests/coding-plan-amend-http.test.ts tests/coding-input-receipts-client.test.ts`，隔离浏览器覆盖 `tests/assistant-subtasks.e2e.test.ts` 和 `tests/coding-plan-card.e2e.test.ts`。

**91-4 专项。** 保留 CUI-12、13。固定计划运行中另存新草稿，原报告、修改意见与步骤验收仍归原版本，原件不可读时明确提示。按 CUI-14、15 的对照方法，分别问「哪项检查没过」和「只给修复说明」。普通读文件、等待命令不独立播报，首次发现检查失败交代影响和下一步，未重跑不能说已通过。按 CUI-17～19 验中文输入、取消范围确认、材料不可读、回执丢失、迟到回执和阅读中补话。用 Coding 实际支持的发送方式和回执验去向，不承诺尚未提供的执行能力。

---

## 7. 决策记录

- **2026-12-16** 用户拍板：`91-2T` 已随 `#3253`（及 `#3325` 流释放修复）结清公开合同、Host 任务板订阅、SDK 任务板部件与组件板标本，保持 `batch-91-item-2t` 为「已合入」；原列在 `91-2T` 步骤 B 的三项共享前端工作（WebKit/Tauri `500ms` 输入法合成后卫、现有 `createSubtaskConversation` 子会话浮窗迁入会话标签、以及带真实宿主板流的 `CUI-23` 连续交互与整屏阅读验证）正式改签归 `91-3`（先交两端共用的 `500ms` 输入法守卫与助理接入）与 `91-4`（Coding 接入与共验）承接，不再回退 `91-2T` 状态或单开补充 PR。
- **2026-12-15** 91-2T 实现中用户弹窗定：计划修改保持决定 88 D6 的后写赢，不按版本拒绝；原先只收不用的 `expected_version` 从 `agent.collaboration.revise`、Coding 页面与路由一并删掉。人改计划时靠步骤自身的状态检查（在跑的不能跳过等）防止误改，不靠版本。
- **2026-12-15** 用户确认任务板定稿（[哪张板、在哪里打开](#conversation-board-placement)），可点的定样在[整体设计](../../docs/design/whole-product/README.md)的 91-2T 一组，取代之前九稿（分支 `claude/91-2t-board-specimen`，不合入）。前九稿的问题是总数、图标和短词太多，同一进度在正文、状态圆、标签和板上重复，点开一件仍是清单。
- **2026-12-15** 定稿前用户逐次定下、沿用至今的：任务板就是 AI 执行用的 Prologue TaskBoard，只算本对话，状态圆同一份；只讲整体进展，不放操作、结果和后续；每行更矮，支持多层和长程；Coding 的那块撑满高度；不强求 AI 填写；点一件在会话自己的标签里看它的执行，是对话就是对话，是脚本就是脚本；标签内容左上角带路径；交给 Coding 等其他 Agent 的也先在助理里打开，再分屏过去。
- **2026-12-14** 用户明确 Coding 与个人助理都要完整接入 TaskBoard、共用交互，并要求两边协调顺序。两端会话商定先联合设计，在 91A 内单列 `91-2T`。这是实施安排，交互稿待定样，未实施或验收。
- **2026-12-14** 用户要求 91-3 补齐对话信息信噪比、AI 回复与过程播报、输入框与对话区交互的需求及验收标准。本次只更新需求，产品实现与实测随 91-3 进行。

- **2026-11-18（立项与排期，用户定，[路线书决定 54](../post-anticorruption-roadmap/reference/decisions.md#decision-54)）**：单独建立路线书[第 91 批](../post-anticorruption-roadmap/reference/batches/91.md)（按当前最大批号 + 1 编为 `91`），与 `36A`（逐屏静态布局与底栏第十三版）正交分工；实际执行只等 `35-2`、`36A`（壳层、Coding 前后半、动效曲线）与 `37-2`，**不等 38～89**；[第 90 批](../post-anticorruption-roadmap/reference/batches/90.md)仍为包含 91 在内的整条路线最终对账。
- **2026-11-18（平台能力与既有体验条款对齐，设计自查确认）**：① 插件实时运行流不写 Coding 私有通道，在 `91-2` 经 `packages/contracts`、`packages/plugin-sdk`、`packages/plugin-runtime`、`apps/local-host/src/plugin-route-stream.ts`、`packages/ui-host/src/request-client.ts` 与 `horizontal/agent-host` 做成统一平台能力；② `CUI-03` 显式更新 `VUX-14`「首块跳过 `.mw-fresh`」旧断言以消除首字生硬跳出；③ 严格保留 `VUX-13`（用户手动点开的折叠块完成时不自动合上）与 `VUX-26`／`#2124`（减少动态效果与自动化环境单帧贴底、用户滚轮首帧让权）。
- **2026-11-18（合并全产品体验打磨与开发指引，用户定，[路线书决定 55](../post-anticorruption-roadmap/reference/decisions.md#decision-55)）**：本需求与[全产品界面、空间布局与行为反馈深度打磨](../product-experience-polish/spec.md)合并为统一体验专项，第 91 批扩为第一段 `91A`（在 `91-1` 并入微交互、布局与行为反馈底座，在 `91-4` 顺手清零 Coding 剩余微瑕，并新增 `91-5` 后续开发指引与插件创作台规范更新），全产品其余 23 插件、伴随表面与三层自动化防回归门禁排入紧邻的[第 91B 批](../post-anticorruption-roadmap/reference/batches/91b.md)；本需求既有范围与验收编号 `CUI-01～09` 保持不变。
- **待用户拍板项**：① 第 91 批开工时确认是否授权跨窗口换一次 `vendor/prologue-sdk`（不换则随第 62 批窗口二换入）；② 若思考折行或紧凑命令尾窗超出组件板既有控件形态，按开发流程第 5 节先出样确认；③ `CUI-09` 本人实物验收。
- **2026-11-20（两轮红队终校与前置衔接，[路线书决定 58](../post-anticorruption-roadmap/reference/decisions.md#decision-58) ②）**：① 第 91 批前置补上 [第 101 批](../post-anticorruption-roadmap/reference/batches/101.md)（先收口 5 项现役 P0 与生命周期泄漏）；② `91-2` 落实 5 项红队强制护栏——保留 Batch 59 `BUSINESS_SUBAGENT_HOST_TOOLS`（改幂等 `ensurePublishedChildRole`）、OpenAI `maxOutputTokens` 留 `undefined` 仅 Anthropic 按族夹逼、用已有 `ActionService.discoverOne()` 禁盲整轮缓存、`runtime:clock` 保持 `developer` 层、`prompt_cache` 数据库默认保持 `"off"` 仅已验证模板默认 `"best-effort"` 并放宽 `PA-24`、`ending-review` 默认保现状。
- **2026-11-22（对照 `open-claude-ui` 补齐 7 项对话微交互精修，用户定，[路线书决定 63](../post-anticorruption-roadmap/reference/decisions.md#decision-63) ①）**：在 `91-3` / `91-4` 并入 WebKit/Tauri macOS `500ms` 输入法合成后卫、`hidden="until-found"` + `beforematch` 折叠可查找并联动 `VUX-13`、消息操作条 `100ms` 独立 `transition-delay` + 慢进快出（进 `--dur-hover`、出 `--dur-stagger`，守 `POLISH-35` `--ease-quint`）、嵌套步骤 `:not(:where([data-mw-step] *))` 隔离与单焦点环、超长用户消息 `300px` 折叠（复用 `[data-overflow-fade][data-more]` 纵向渐隐守 `VUX-27`）、状态短语零高稳位座 + 底栏 Dock 布局仲裁，以及附件/材料胶囊富 Hover 详情卡状态机；其余 4 项壳层/列表/引导能力归入 `91B`（`#10` 拆入两段，共对应 10 项审计建议，见 [product-experience-polish](../product-experience-polish/spec.md)）。

<a id="conversation-134"></a>

## 8. 第 134 批 · 个人助理与 Coding 的对话内体验

**目标**　读完最近一轮，能回答三件事。刚才那件事办成了吗？有哪些东西真的变了？现在需要我做什么？只想读答案时顺着正文往下读。想核对时，能从那句话找到依据、过程或原件，回来还在原处。

**已定范围**　个人助理普通浮窗、最大化后的对话正文和 Coding 会话一起做。包括用户消息、AI 回答、执行过程、决定与回执、回答下方的资料和操作，以及阅读和输入之间的交互。

**2026-12-23 已定**（[决定 120](../post-anticorruption-roadmap/reference/decisions.md#decision-120)，[可点样稿](../../docs/design/conversation-reading/README.md)）　资料就近放，附件和引用先看一眼、做出来的直接打开，过程收在原处。下文按这三条读，其余画法以样稿为准，字样和动效在实物验收时再看。

<a id="conversation-134-case"></a>

### 8.1 先看一轮对话

一骏 12 月 21 日提供的实际使用截图里，前一轮整理了一份交接文档。这一轮只要求次日 9 点提醒复点 6 份，明确不改文档、不联系他人。拒绝创建后，红色失败行、英文内部指令、带内部标识的数据、说明标签和两段回答先后出现。再往下是两行显示偏好说明、两份文档、两套「打开／速览」、多个更多菜单和「在新对话继续」。侧栏另有「办完了」。从这一屏很容易误以为创建出了故障，或下面两份文档刚被动过。

**建议的默认阅读效果**　以下只示意原话之后的内容。样例以本人已拒绝、该次创建未执行为前提。其他行为只有经回执核实才说明。

```text
› 查了日程 · 你拒绝了建提醒，没有执行

提醒没有设置。文档没有改，也没有联系别人。
```

展开就在原处看到「查看日程」和「创建单次提醒 · 你已拒绝，未执行」，各自显示真实结果。不出现原始载荷、红色失败总数、要求再申请的按钮或无关文档。此前完成的交接文档留在前一轮。工作整体、某轮已结束和某项操作已成功是三个判断，标题或侧栏的状态要说清对象。侧栏沿用原布局。

**对照两种真的有交付的情形**　以下均为示例，不能用来推断截图里两份文档的归属。

```text
助理    › 看了 1 份资料
        交接文档已更新。还差 6 份，明早先复点，再回复客户。
        已更新  明早先找谁                        查看改动

Coding  › 看了 6 个文件，跑了 2 个检查
        已修复切换会话后丢失草稿的问题。单测过了，浏览器验证还没跑成。
        • 浏览器验证 没过
          退出码 1
          让它接着修
        2 个文件 +12 −4   pnpm test 通过
```

Coding 这一段从 2027-01-01 起按 [115-7 的定稿](../../docs/design/whole-product/README.md#done-115-7)：没过的先列，只有一个动作，其余是一行字，点哪个词展开哪个；历史轮次不再催。

没有动作的问答可以只有一句「还差 6 份。」引用有确切出处才跟在这一句旁。用户要可直接转发的正文时，交付正文保持干净，复制不夹带按钮、过程、引用菜单或模型的自述。

<a id="conversation-134-layout"></a>

### 8.2 一轮怎么排

按人正在做的事组织内容。共用主次、顺序和操作语义，两端保留各自最有用的阅读方式。下表是放置规则，空项不占空间。

| 内容 | 默认读到什么 | 想进一步看或操作时 |
| --- | --- | --- |
| 我说的话 | 保留完整原话与段落，和回复有明确间距。刚发的消息保持展开。附上的东西贴近原话，后续补充留在发生处 | 可选择、复制和查看当时附的版本。长历史沿用手动收展。时间在跨日或明显间隔处轻显，精确时间随消息可查 |
| 普通回答 | 直接读结论、交付正文或关键问题。沿同一正文起点排版，段内紧凑、轮间留白更大。用标题、段落、列表表达层次 | 复制、更多随该条消息出现，键盘和触屏也能找到。新内容到达时动作不移位 |
| 正在做 | 同一组连续动作原位更新一行，写对象与进展，如「正在核对 3 份交接记录」。只有范围、判断、风险变化才另发有用的播报 | 展开看可公开的进度说明、工具、子任务和耗时。长命令只露有用的尾行，完整输出在详情。保留补充、暂停和停止的原有作用域 |
| 等我决定 | 在需要决定的步骤旁说清对象、影响与选择。输入框附近只在看不到该处时提供定位 | 一处真实审批或问卷，决定后原位换成回执。聊天框继续发消息，问卷草稿独立，回车不改目标 |
| 已结束 | 最终答复和确有变化的对象相邻。已结束的普通步骤合成一处轻量展开入口。没有额外价值的过程不占行 | 过程保留原始先后与交错，展开核对具体对象、限制和结果。手动展开的内容保持展开，任务板仍只管整体进度 |
| 受阻或部分完成 | 说清已保留的结果、未完成的部分及影响。需要处理的例外留在外面，优先于普通进度 | 只提供当前有效的核对、补充或恢复动作。多项并行时按各自结果更新，不能被最后一个成功覆盖 |

**正文细节**　正文与输入对齐，行宽按实际窗格调节。长段落用小标题和分段，清单项跟随内容缩进。表格、代码和差异只在自身区域横滚，长路径能换行或查看全名。图片按比例预留空间，放大、关闭后回原句。引用挨着有依据的句子。避免每段套框、反复挂状态标记、每步插一条时间线或把整轮动作挤在底部。长文、代码和过程均保留查找、选中、复制能力。

**过程与回答的分工**　平台按实际事件提供进度、决定和结果。AI 用本轮请求、有效材料、操作回执及仍待确认的部分给出可用回答，省掉修改标点、内部重试等无影响的细节。用户要求逐步讲解或这些细节影响采信时保留。模型迟迟没答、被中止或答非所问时，已经确认的事实仍独立可见。模型表述与回执冲突以回执为准，不能由文案产生新的操作或把未核实的效果写成成功。按结构区分用途，不截改已写出的原话，不靠读回回复来消重。

<a id="conversation-134-objects"></a>

### 8.3 回答下面那两份文档是什么

现有助理把整项工作关联的对象和历轮附带的对象合在一起，再放到所有轮次之后。「打开」去对象本身，「速览」在当前位置读预览。「有的原件在这里用较简洁的形态显示」解释显示方式，「应用到你在本项目的对话」解释偏好的作用范围。两句都没解释文档与这轮提醒的关系。截图无法证明任一份文档在本轮被读取或改动。

**推荐按关系就近放置。** 每个可见对象要让人看懂它是什么、为什么在这、点下去去哪。只给整段对话加一个「相关资料」标题，仍会混淆轮次。全部搬到右栏，又会让人错过真正的交付，尤其在窄窗。建议采用下列分工。

| 能核实的关系 | 在哪里出现 | 主操作 |
| --- | --- | --- |
| 发送时附上、选中或作为起点 | 原消息旁，显示简短名称。仅作为工作起点的对象放在对话资料中 | 查看当时的内容。仅附上不能标成已使用 |
| 回答确实引用 | 原句旁做引用标记。多处引用可从该回答的来源汇总逐一回到句子 | 就地看证据和版本，再按需打开原件定位 |
| 本轮已创建、更新，或只生成了草稿 | 跟在交付句下，用动词和名称区分「已创建」「已更新」「草稿」。一件一行，同类多件可展开，明确总数和例外 | 标题直达产物。确实有差异时才显示「查看改动」。草稿保留采用前的审阅 |
| 之前的结果、仅关联或轮次不明 | 可靠归属留在原轮。整段对话的集合沿用资料入口，宽屏可在右栏查看，浮窗或窄屏也能从对话打开。无资料不显示空组 | 在「这次对话的资料」里按已有关系找回。不能判定只标关联，不声称刚改过 |
| 与本轮无关的建议、显示偏好或会话接续 | 显示方式与适用范围收进资料菜单，执行偏好变更前说明影响范围，保留原因、撤销与恢复默认。继续到新对话归会话操作，容量接近上限时再在输入处提示 | 不让「在新对话继续」看起来像文档处理或重试。打开菜单、预览或取消均不提交写操作 |

**少一个选择，但保留两种能力。** 读证据时点引用先速览，交付时点名称直接打开。若二者都有价值，次操作放在紧邻名称的菜单里，键盘、触屏均可到达，避免每条下方两枚同级按钮和远端孤立的省略号。速览给出可读片段、来源和版本，允许转到原件。仅有一种能力就只给那一种。沿用原件支持的其他操作与逐项确认。没有可用动作就显示事实和原因。

**拿截图里的两个标题试排**　假设能核实第一份是之前附的材料，第二份是上轮改过的文档。下面演示资料入口展开后的内容，未核实的项目只能放在「相关资料」中。

```text
这次对话的资料                                      显示设置

之前附过
  发货交接 · 今天的三个消息                        速览   ···

上轮已更新
  明早先找谁                                     打开原件   ···
```

图中的「速览」「打开原件」是标题行的点击提示，整行只有一个主操作。窄屏标题可换行，更多菜单留在行末。第一行展开预览就能核对消息，第二行直达交接文档。相关轮次可以定位时，从关系处回到原消息。若右侧已经列出相同内容，正文只保留这轮需要的引用或交付，不再附一份清单。

**避免错放和重复。** 以项目、主人、对象身份、版本和真实轮次关系判断。相同关系同一版本只展示一次，保留每个引用落点。同名不同对象、旧版输入和新版输出分开。只有工作级结果关系时，不能凭标题、时间接近、消息顺序或模型措辞认定本轮更新。没有确认的关系就不往末轮补。对象已改版时明确区分当时版本和当前版，原版读不到要说明。「资料」里有原文引用的输入按当时轮次和材料打开，与消息里的附件一致。撤权、删除、切换账号或项目后清掉旧预览和不可见内容，迟到的请求不能把它填回来。

**助理回复中引号内的名字。** 在已读到的关联对象中，同名指向不同对象时保留带引号的原文。即便只有一份还能打开，也不把旧回复里的名字连到另一份。相同对象同时是材料和结果时，可以沿用它唯一明确的打开位置。资料和交付结果各自的入口照常保留。刷新回复时，即使名字和列表位置都没变，也要按对象和打开位置核对按钮。用 `tests/assistant-stream-markdown.test.ts` 核对删除、移走、暂时不可读、同一对象多次出现和打开位置变化，逐段显示与重开结果一致。

<a id="conversation-134-outcomes"></a>

### 8.4 谁说的，发生了什么

**给模型的说明与给人看的结果分开。** 本人原话、审批意见、AI 正文、可公开的进度和系统内部交接要按来源和用途分开。内部指令、模型用的审批信封、原始参数与内部编号只走原来的运行路径。进入可见消息之前就应分清，不能仅在界面折叠或换成小字。没有明确展示用途的内部输入不直接展示，必要的决定、异常与恢复根据可信记录生成可读文字。本人自己写的英文、JSON、代码和引用原样保留。诊断与审计沿用受保护入口。

| 有什么依据 | 面向人的表达示例 | 可用动作 |
| --- | --- | --- |
| 仍在等本人确认 | 「要创建明早 9 点的单次提醒吗？」 | 看清范围后同意或拒绝。审批在可信界面完成 |
| 本人拒绝，且该次没有执行 | 「你拒绝了这次创建，提醒未设置。」 | 安静结束，保留决定可查。禁止自动再试、换路执行或催人重新批准 |
| 主动停止或取消 | 「已停止。第一份文档已保存，第二份还没改。」 | 只列已核实的影响，停止不承诺撤回已发生的操作 |
| 已批准、尚未执行或执行中 | 「已同意，等待执行」或当前动作 | 能否停止以当前能力为准，批准本身不能当成功 |
| 确认失败或部分成功 | 「已更新交接单。提醒创建失败。」附具体可公开原因 | 只对可安全重试的未完成部分提供恢复，不重复成功部分 |
| 提交后失联、结果待核对 | 「还不能确认提醒是否已创建。」 | 先查原操作，未核实前不提供重复创建。重启后继续核对 |
| 已成功 | 交付对象、变化与必要限制 | 打开、查看差异或真实可用的撤销。无关动作不跟随 |

以上按单次操作判定。本人拒绝一项不能覆盖别的写入。没有足够证据时，不保证「什么都没改」。只把真正需要注意的异常用醒目样式呈现，颜色之外还有明确文字。界面用各自词典，插件显示名取自其声明。模型用语、权限、执行和人审沿用原边界，不能按英文片段、标记边界或正则猜来源和结果。

### 8.5 不打断阅读和输入

- **读新内容**　人在底部才跟随。上滑、选字、查找、展开或审阅时让出滚动，新内容用一个回到最新的入口。回到底部途中能随时停。过程收起、图片加载、表格重排和并行结果不能把正在读的那行推走。
- **核对后返回**　同一资料被引用两次，从第二处进去，关闭后回第二处。预览、打开原件、对比差异、切会话和还原窗口后保留阅读锚点、焦点、选区、已展开项及各自草稿。窄屏同样能看完整对象名、决定和最后一行。
- **插话与恢复**　流式回答时仍可补充或打断，明确送达、排队、未发出与待核对。发送时输入法候选不能被回车误送，按下发送期间不能变成停止。重连、重开和跨窗口回复按原轮次合并，旧请求不得覆盖新草稿或重复形成一份交付。
- **保留专业差异**　助理侧重点是可直接用的正文、文档、提醒与交接。Coding 侧保持路径、改动范围、差异、长命令、测试结论、审批和子任务可查。失败的测试及未运行的检查留在外面，长日志按需展开，查看差异不等于批准。两端都不复制一块新任务板。

<a id="conversation-134-evidence"></a>

### 8.6 已核对的代码与边界

据一骏提供的助理截图和 `main` 的 `086520c5a8` 静态核对。未读取真实 Home，未重放这次操作。以下路径解释现象，具体数据、运行版本和 Coding 是否出现同样外露留待复现。

| 环节 | 当前证据与后续核对方向 |
| --- | --- |
| 审批拒绝到对话 | [拒绝处理](../../horizontal/agent-host/src/adapters/prologue-review-documents.ts)会在特定拒绝路径将[内部说明](../../horizontal/agent-host/src/run-prompts.ts)和决定交给运行中的模型。[补充投递](../../horizontal/agent-host/src/adapters/prologue-subagents.ts)带应用来源，[运行流](../../horizontal/agent-host/src/adapters/prologue-stream.ts)可把这类文字放进 `notice`。[助理展示](../../horizontal/assistant/src/assistant-present.ts)与[消息渲染](../../apps/workbench/src/browser/assistant/conversation.ts)存在直接显示文字的路径，[回执](../../packages/design-system/src/input-receipts-client.ts)另加归属说明。查首次事件、增量、历史快照、恢复和派生摘要，保留模型收到拒绝及本人意见的原有语义 |
| 两端共享风险 | Coding 的[事件筛选](../../plugins/native/coding/src/browser/main/run-entries.ts)、[正文处理](../../plugins/native/coding/src/browser/rich-text.ts)与[回执挂载](../../plugins/native/coding/src/browser/main/run-turn.ts)也读取通知。优先核对共同的可见数据边界，保留有明确用途的恢复提示、同伴消息与本人补充 |
| 资料归属 | [关系定义](../../packages/contracts/src/services/assistant.ts)区分起点、材料、结果、会话。[对话对象读取](../../apps/local-host/src/assistant/assistant-http-routes.ts)按整项工作和历轮材料汇总，[助理界面](../../apps/workbench/src/browser/assistant/render.ts)在轮次循环后挂载。沿用既有授权读取和身份校验，分别核实本轮关系与工作级关系。不能只挪走底部列表，漏掉[原消息处已让给组合显示的附件](../../apps/workbench/src/browser/assistant/conversation.ts) |
| 打开、速览与偏好 | [对象操作](../../apps/workbench/src/browser/project-position.ts)区分导航和[原地速览](../../apps/workbench/src/browser/project-position.ts)，[显示说明](../../apps/workbench/src/browser/project-home-render.ts)来自组合的理由和纠正范围。[新对话接续](../../apps/workbench/src/browser/assistant/handoff.ts)是另一条路径。沿用[智能呈现](../intelligent-surfaces/spec.md)的来源校验、预览操作、纠正和恢复，不能为简化布局绕开授权或删除能力 |

**分工**　[91](../post-anticorruption-roadmap/reference/batches/91.md) 已有的流式、任务板、引用和过程能力作为基线，原验收保留。[133 的范围](../post-anticorruption-roadmap/reference/batches/133.md)是助理最大化外框、首发、两侧和未发恢复。134 只改各窗口内的对话内容，普通浮窗外形、全局底栏和工作台布局不动。[120](../post-anticorruption-roadmap/reference/batches/120.md) 负责输入与材料采用事实，[121](../post-anticorruption-roadmap/reference/batches/121.md) 负责通用操作、审批与恢复控件，134 负责何时出现、放在哪里、如何回到原话。两端沿用[聊天框与问卷分工](../ai-interaction-experience/spec.md)和原有审批、交接、授权记录。助理团、Coding 执行能力、IM、模型接入、发行与数据迁移均不在本批。

<a id="conversation-134-checks"></a>

### 8.7 定样、验收与证据

**134-6 补验，并排阅读与同轮资料。** 在助理对话里对照交接单时，需要能一边看答复、一边点进原件。沿用决定 120 的资料归属和平台配色、原有标识。文档、改动和版本跟随产生它们的回答，确认时保留操作对象和影响。Coding 里同样保留附件、检查结果、失败原因和退出码。共用阅读样式负责过程和结果，助理与 Coding 各自负责消息及输入区。模型、审批、写入和持久化规则不变。

- 工作台有足够宽度且页面未分屏时，可用助理标题栏的并排按钮。并排布局只由项目工作台加载，项目选择页保留浮窗和最大化对话。左侧读对话，右侧继续使用当前页。点击正文或从预览打开原件时保持并排。关闭并排后恢复浮窗原有的收起行为。最大化、展开目录或侧栏、已有分屏及窄窗下让出空间，空间恢复时保留这次的并排选择。已指定对话的页面链接可带 `beside=page`，仅在该对话存在且布局允许时并排。
- 只在助理与 Coding 的对话里隐藏普通滚动条，保留滚轮、触摸、键盘滚动和系统强制配色。在左沿用一组横向短线指示已载入的各轮，当前轮突出。悬停或键盘聚焦可预览提问与可见答复，点选或按回车回到那一轮。已收起的失实原答不进预览。切换对话时清空旧预览。单轮和单条记录没有轮次目录。项目目录和原件页面不变。
- 并排和侧栏改变可用宽度时，已打开的发送卡随标题、字段和按钮重新排版。在空间足够时应能读完单行内容、点到按钮，保留刚改过的字。仍沿用平台的高度上限、空间不足提示和遮挡、移动、按下检查。用 `tests/workflows-ai.e2e.test.ts` 在同一张待发送卡上从宽窗缩至 390 像素再恢复，核对内容和按钮，工作流仍等本人决定。
- 鼠标在并排时展开项目目录，收起目录后仍能继续读原答复。补载更早的轮次时，键盘仍停在原来选中的那轮。长对话滚到最上面时，即使首轮很短也高亮第一轮。主动跳转后保持选中那一轮，直到继续滚动。Coding 按整个会话报轮号。助理还没读到开头时，读屏说明编号只算已载入的部分。离开 Coding 会话即清空目录，新会话首读等待或失败时不能再预览或跳回旧轮次。
- 用 `tests/assistant-turn-reading.e2e.test.ts` 核对预览与跳转、打开 Pages 原件、点正文、开关项目目录、窗口收窄至 600 后再拉宽。用 `tests/work-bar-after-press.test.ts` 核对并排时操作页面、打开资料和退出并排。用 `tests/assistant-work-stream.e2e.test.ts` 和 `tests/coding-live-round.e2e.test.ts` 核对分页、键盘焦点和切换会话。用 `tests/coding-round-reading.e2e.test.ts` 核对检查失败与原文。中英日、浅深色和窄屏实物另行记录。

**134-6 补验，从项目资料进入正文。** 助理最大化时点交付物名称，仍可在项目资料中阅读和返回。只有点「在插件中打开」并且工作台已切到目标，才收起盖在前面的助理。成功进入正文后结束本次资料预览，恢复打开前的侧栏布局。窄屏时侧栏会盖住正文，成功进入原件后先收起侧栏，重新展开仍是原来的讨论。返回对话或取消时保留原布局。预览打开后可以直接按 Escape 返回。如果等待期间已回到输入框编辑，资料加载成功或失败都应保留输入焦点和选区。原来开着讨论时，点返回、按 Escape 或关闭资料栏，都应回到原轮的交付物名称，保留最大化和原来的讨论。切换或隐藏预览后到达的文件打开结果不应带走当前页面或污染新预览。并排时从资料进入原件，恢复并排对话。在侧栏尚未关闭时连续查看不同轮次的交付物，即使前一轮资料还在加载，也要以最后一次选择为准，打开原件后恢复第一次点击前的并排布局。用 `tests/assistant-turn-reading.e2e.test.ts` 点击实际文档，检查正文可操作、原轮可返回，同时保留「快速预览」的独立验收。

**134-6 补验，从预览打开原件。** 助理最大化时，在上一轮的文档旁点「··· → 先看一眼 → 打开」，文档页已切换却被对话挡住。沿用现有的项目、窗口和对象权限检查。工作台接受这次跳转后收起助理，正文能直接看到和点到。只关预览、打开失败或已离开的预览收到迟到的结果时，保留当前页面和对话。直接点名字的行为不变。用 `node scripts/run-tests.mjs --fail-on-all-skipped tests/assistant-turn-reading.e2e.test.ts` 核对正文、取消和返回原对话。

**134-6 补验，执行失败时的原答。** 隔离现场里模型说「提醒已经设好了」，新建提醒的执行回执却是「没有完成」。本轮确有未补救的操作失败、有效检查没有通过，或原本存疑的操作经核对确认没有发生时，直接显示真实成果、失败原因与可用操作，AI 原答默认收起，展开后仍可查找和复制原文。用户原话、补充、审批和通知始终留在原位。正常回答、单纯拒绝、旧检查、尚待核对的结果及同一操作已补救的失败不触发收起。不解析模型措辞，不重发任务，不修改历史。两端在共享阅读层判定，Coding 的保存历史使用相同口径。**本人的「检查与 Hooks」不算在内（2026-12-30，115-3）**：检查没过、某一步被检查拦下或先停住、AI 要改一个平台不让改的文件（检查用的脚本、密钥文件等），都照旧在回答下面写明，但 AI 的回答不收起，因为它正是在那里交代哪里没修、为什么没做；AI 自己跑的命令没过仍按上面收起。用 `tests/conversation-reading.test.ts`、`tests/coding-round-results.test.ts`、`tests/assistant-tool-words.test.ts`、`tests/assistant-turn-cases.e2e.test.ts`、`tests/coding-round-reading.e2e.test.ts` 对照失败、部分成功、展开、重绘与后续恢复。

**134-6 补验，助理草稿恢复联网。** 已有对话的输入框先存好一段文字，断网后再加一段。实测显示保存失败，网络恢复后不再输入就刷新，后半段丢失。当前输入框恢复联网时要把最后一份没存上的原话交回原会话，核对成功后才撤掉提示。刷新后逐字恢复，不产生发送、审批或额外的模型调用。只重试已选择该能力的草稿，不改新对话、问卷、消息重发或其他插件的保存方式。

草稿接口要区分本次实际写入与读到相同文字。另一窗口删掉再输入相同文字时，发送仍不得清掉那份新稿。由 Host 在实际清除时返回该次产生的版本，立即返回和「查一下」取回的结果遵循同一规则。取消事项限定后只发给项目时，以原对话草稿条件清除的结果为准。下一份离线编辑只在版本吻合时补存，不凭空白内容推断上一条已经清除，也不让等待用户查收回执阻塞输入框的保存。

保存仍走原草稿接口和有序写入。断网编辑从输入时就沿用本窗口最后一次确认的版本，包括尚未到自动保存时间的修改、删空和排在上一笔写入后的修改。另一窗口已写入的内容不得被覆盖。回执丢失但内容已一致时视为确认。不同则保留眼前的字和未保存提示。明确点发送可发送眼前的文字，只能消费自己那一版草稿。上一条发送尚未返回时输入的新稿，在联网和发送结果都到达后补存。再编辑、切换目标或已发出时不回放旧输入。没有轮询，不另存一套本地副本。断网期间强行退出前仍需留意未保存提示。用 `pnpm build` 和 `node scripts/run-tests.mjs --jobs 1 --browser-jobs 1 --retries 0 tests/assistant-pending-drafts.e2e.test.ts` 核对断网、重开和两窗口写入。

**134-6 补验，系统在线时项目服务中断。** 已有助理对话写草稿时，网络接口仍在线也可能断开连接。仅在写入没有收到服务答复时保留这次编辑的原始版本。当前对话的订阅重新核准项目、会话和工作并读回快照后，沿用输入框的补存流程。从新对话发送第一条消息后，原输入框继续接收这项工作的恢复通知。上一稿的保存或发送清稿回执，无论在后一稿报错前还是报错后到达，只能用本窗口已确认的版本推进补存。若上一稿失联，已排队的编辑也必须沿用原始版本，不能覆盖另一窗口。只补仍在输入的最后一稿，已有同文不重复写入，遇到新版不能覆盖。若前一条消息的发送回执还在路上，只有确认是自己发出消息时清掉了前一稿，才能据此继续补存下一稿。业务拒绝、切换目标、取消和已发出的输入不重放。切到别处再返回未保存的对话时，保留本窗的原话和未存提示，直到同一稿件收到成功回执。明确拒绝的原文同样保留在本窗，其他窗口更新列表不能替换它，也不能因此自动重试。取回暂存消息时，只在这次取回的文字确实存好后移除原副本。后续输入的保存状态不能充当取回回执。不增加计时器、额外存储或模型调用。用 `tests/assistant-pending-drafts.e2e.test.ts` 实际中断隔离服务的连接，恢复后不再打字，重开核对原文与轮次。用 `tests/assistant-island-script.test.ts` 核对丢回执、另一窗口抢先写及明确拒绝。团队空间还要同时保留编辑前的原文和这次编辑开始时的版本，重连只补存一次。同一次输入的即时保存已被明确拒绝时，稍后的自动保存沿用这次失败，不覆盖别处的新稿。本人再编辑或主动发送时再按原流程处理。

**保存历史的核对结果。** 已由本人或任务板核实的单步结果和原来的轮次一起保存。只保留该轮内的调用对应关系、结果、时间及可选的任务板来源。不能带出审批权限、核对理由、执行凭据或新增原始参数。跨设备只读，不能套用本机同名调用的临时答复。没有可唯一对应的结果时保留待核对。用 `agent-action-tools-prologue`、`prologue-stream` 和 `coding-round-results` 对比真实恢复记录、导出读回、异常记录与只读展示。

1. **CUI-24 · 看懂这一轮。** 用同一内容对照现状、就近放置方案与统一资料入口方案。先让试用者不展开详情，五秒内说出有没有创建提醒、有无已证实的文档变化、还要不要操作。再找回上一轮原件并解释为什么出现。记录误解、找不到的入口和误点，不能用控件数替代试用结论。
2. **CUI-25 · 内部与可见内容。** 两端分别做有理由和无理由的拒绝、主动补充与合法系统通知。核对模型收到决定、受拒动作零执行，正文、折叠详情、朗读、复制、查找和重开历史不出现内部载荷。用户自己发送与载荷外观相似的文字仍逐字可读、可复制。既有审批凭据和审计记录仍能核对。
3. **CUI-26 · 结果可靠。** 同轮一个已成功、一个被拒、一个写后掉线，先后交换返回次序并重启。核实整体与单项措辞、真实持久化和调用次数。核对后原处更新一次，已成功的不重复，拒绝的不再申请。另测模型超时无收尾、错误的成功陈述与真实失败。
4. **CUI-27 · 资料有来处。** 前轮附两份同名不同版材料并改一份，后轮拒绝创建提醒。旧文件不能冒充新交付，原轮能找回材料、证据和新版本。再测只有工作级关联、无对象、对象过多、无预览、失权及误入其他项目。展开和取消都可验证影响范围。 助理和 Coding 切换会话后，打开同编号步骤时不带上一个任务板的文件和命令。读取中、失败、旧结果迟到时都要核对。同一任务板正在执行的步骤刷新或重试时保留已读的内容。
5. **CUI-28 · 正文与过程。** 走一句问答、只要正文、含表格图片的长答及 Coding 多文件改动、步骤交错、长命令、部分测试失败。检查已完成的步骤不挤正文，失败与待决不藏进折叠项。只复制目标内容，从第二个引用或差异页返回原句，手动展开保持。
6. **CUI-29 · 连续交互。** 在 200 轮历史中上滚并选字，流式更新时切会话、打断、补充，遇到审批或问卷，断网重开。检查原话、草稿、阅读位置、键盘焦点、输入法、真实操作目标和回执均不串轮。触屏和减少动态效果同验。
7. **CUI-30 · 实物对照。** 同组内容覆盖浮窗、最大化、Coding，桌面 1440／1024、600 分屏、390／320 触屏，中英日和浅深色，覆盖长名称、短窗口和两侧开合。确认横向滚动不带动整页，末条操作可达。记录工程验证、隔离真实界面走查、真实模型表现与一骏本人验收，分别标出模拟项和未验项。

#### CUI-27 跨项目打开原记录

在项目乙查看个人空间或项目甲的会话时，点击回答里的引用、交付结果、任务记录，应回到原空间查看。普通引用和组合卡共用对象链接，由原项目重新查找当前入口。只有页面地址的外部会话和自动任务用原项目的插件入口。不能先在乙预览或尝试打开同编号的内容。没有可用入口时保留原会话，网页不能作为跨项目跳转地址。同一项目仍优先使用已有的侧栏和打开方式。范围和授权由原来的工作台与内容所有方核对。

用 `tests/assistant-island-script.test.ts` 测项目不同、同项目、入口不可用和切换会话。用 `tests/assistant-turn-reading.e2e.test.ts` 与 `tests/work-card.e2e.test.ts` 核对打开的请求所属项目和实际落点。

助理与 Coding 的步骤编号只在自己的任务板内有效。切换会话再打开同编号步骤，要先移除上一段会话的文件和命令。读取失败只显示本次的失败和重试，迟到的结果不能替换当前步骤。同一会话、同一任务板和同一步骤在执行中刷新时仍保留上次读到的记录。重试或交接后的历史沿用任务板按步骤汇总各次尝试的约定。用 `tests/assistant-island-script.test.ts`、`tests/coding-task-lines.test.ts` 核对等待、失败、切换及后到的结果。

首次读取步骤时隐藏 Coding，原读取随页面中止。恢复可见后即使步骤没有再变化也要能重新读取，隐藏时不重试。助理预览资料时如果已经收起会话或切换到另一会话，旧读取不再打开原件，也不在新会话里显示旧提示。在同一会话里，先点一份资料，随后打开交付结果，保留后一次选择。旧清单和预览不再弹出，也不能跳去原件或报旧错。仍在原会话且当前资料不提供预览时，保留原有打开原件的行为。沿用同一组测试验证清单读取中、预览读取中和没有预览的情况。

<a id="conversation-134-2-record"></a>

#### 134-2 交付记录 · 2026-12-22

**复现**　隔离环境里让助理提出一次写入再拒绝，有理由和无理由两种都会在对话里多出一条英文内部说明，带隔离标记、审批编号和参数。原因是运行流把系统发给模型的文字原样记成通知。同一条路还走着其他对话的来信、优先安排和计划变更。子任务对话、排队列表（Coding 会直接列出带材料的整段载荷）和被拒步骤的展开详情也有同类外露。

**做法**　在运行记录的源头分开，页面不各自隐藏。规则见 [Prologue AI 手册](../../docs/platform/PROLOGUE-AI.md)「What the Host tells the model stays with the model」。

| 系统给模型的内容 | 记录里留下什么 | 页面怎么说 |
| --- | --- | --- |
| 本人拒绝及理由 | 送达回执。理由留在审批记录 | 不另起一条，由被拒的那一步说「你拒绝了，没有执行」，两端一致，Coding 不再算作失败 |
| 其他对话来信、优先安排、计划变更 | 类型、对方对话当时的名称 | 一句说明，中英日都有。对方还没有标题时说「另一个对话」 |
| 本人带材料或选区的补充 | 本人原话，逐字 | 本人的消息 |
| 页面替人写的话 | 页面写的那句，不含随附材料。交给 Coding 执行时也一样 | Molis 的说明 |
| 其余系统输入 | 只记有过一条 | 不显示 |

**已验**　实时、重开、重启后读回、子任务对话和排队列表用同一处理，同步到另一台设备的历史也不再带系统指令和内部说明。两端都走过拒绝，模型收到决定与理由，没有写入，页面与重开后都没有内部内容。用例在 `tests/run-note-boundary.test.ts`、`tests/coding-declined-edit.test.ts`、`tests/assistant-business-gateway.test.ts`、`tests/assistant-executor-product.test.ts` 和 `tests/coding-session-messages.test.ts`。两端页面另用真实浏览器和脚本模型走查过。

**真实模型**　2026-12-22 用 `deepseek-flash` 走查，隔离环境，助理 4 遍，Coding 修前 7 遍、修后 6 遍。

- 助理（有理由、无理由各两遍）和 Coding 有理由的拒绝都对。模型不重试、不谎称做了，没有写入，重启后对话里没有内部内容。
- Coding 无理由的拒绝修前 4 遍都错。模型把它当成「策略拦截（rule-ask）」，转头问本人是否允许同一次写入。原因是运行时给模型的那句只说策略，系统只在有理由时才补说明。现在本人的每次拒绝都补，修后 5 遍都不再反问。
- 顺带修了网页和桌面操作：被拒的那一步原来记成已完成，现在写「你拒绝了，没有执行」。
- 模型偶尔在回答里转述「rule-ask」，来自运行时原句。上游 [Prologue #272](https://github.com/molis-ai/molis-prologue/pull/272) 已改成说清是谁拒绝的，同日换包。换包前用同一份代码试装，又走了 7 遍（Coding 5、助理 2），都如实说是本人拒绝的，不重试，也不再出现这个词。

**未验**　桌面版与本人验收。助理里被拒步骤仍是红色，侧栏仍写「办完了」，归 134-3 和 134-4。其他失败步骤的展开详情仍是运行时原文，同步来的历史里工具行仍是原始数据，开场带附件的那条仍含附件载荷，归 134-3 和 134-5。同步来的历史里，角色名和每轮的结束状态仍显示英文原值（如 `assistant`、`completed`），归 134-5。

**134-1 定样时比过的**　同一轮对话用现状、就近放、收到一处三种摆法并排做出来，一骏定就近放。过程收到回答后面时，写完那一刻正文会往上跳（最大化 42 像素，浮窗和 Coding 38 像素），收在原处不动。没有右栏时，资料从标题旁的「资料」打开。没有本轮交付、没有影响使用的例外时，正文到句号就结束。**CUI-24 仍待无提示五秒试读**。三种排法可用这份样稿对照，现版操作和旧稿反馈见[联合验收记录](#conversation-134-6-record)。

**定样时查出、实现要先补的**　对象关系只有记录时间，步骤里没有对象编号，认不出文档是哪一轮做的。就近放之前，由 C1 在公共合同里加上轮次，列清消费方。认不准的只放进「资料」，不靠时间、标题或顺序猜。现状逐项来源见[样稿说明](../../docs/design/conversation-reading/README.md)。

<a id="conversation-134-3-record"></a>

#### 134-3 交付记录 · 2026-12-23

**做了什么**　四张小 PR，页面还没有变化，接线在 134-4、134-5。第四张补的是整体审查发现的缺口。

1. 每一轮记下自己做出来的东西（`AssistantRound.made`）。运行时给出是哪一步、哪一轮，子任务算在派它的那一轮。写了「已新建」「已更新」的，只代表新建和修改它的那几步，同一轮又删掉或发布它，由那一步自己说。子任务里的步骤不在这一轮里，还说不出来，见下面「接线前要补的」。规则见 [Prologue AI 手册](../../docs/platform/PROLOGUE-AI.md)「What a turn made is recorded with the turn」。
2. 过程行、产出行、待核对条、资料列表四件画法和组件板标本。
3. 两端共用的判断和行为（插件 SDK `/conversation-reading`，用法见 [SDK 说明](../../packages/plugin-sdk/README.md#reading-a-turn-of-a-conversation)）。助理和 Coding 用同一组数据，在组件板 `?chapter=platform#conversation-reading` 并排看。

**共用部件定下的读法**　每一步只看自己的结果，不被最后一个成功盖掉。

| 这一步 | 收起的那一行 | 行外面 |
| --- | --- | --- |
| 本人拒绝 | 写「你拒绝了…，没有执行」，没有失败标记 | 不出现，也没有按钮 |
| 拒绝后改了再批准 | 不再写拒绝，步骤里照实留着 | 按后来那次的结果列 |
| 会改东西或做检查的，没做成 | 不提 | 单独一行，带原因和下一步 |
| 会改东西的，不知道成没成 | 不提 | 待核对条，核对后在原处换成结果，知道没发生才给重试 |
| 会改东西的，做成了，产出行没说到（删了、发了，包括先改后删） | 用它自己的话写做了什么，中断或停下的一轮也写 | 不出现 |
| 本人中途停掉的一步 | 写「…已停止」，不算失败 | 不出现 |
| 只是读，没读到 | 「1 项没读到」 | 不出现 |
| 失败后同一件事又做成 | 按做成算，步骤里注明重做过 | 不出现 |
| 这一轮先结束了，没轮到它，或者还在等本人决定 | 步骤里注明没有执行 | 不出现 |
| 这一轮已经结束，它还记着「正在做」 | 不说正在做 | 按不知道成没成算，进待核对条 |
| 后台子任务，这一轮结束后还在跑 | 写它正在做什么 | 这一轮做出来的照常列 |

没有答复的一轮（模型超时、被中断）照样列出已经确定的产出和待核对的事。

**已验**（同一组数据，真实浏览器加单测，`tests/conversation-reading.test.ts`、`tests/conversation-reading.e2e.test.ts`）

| | 134-3 验了 | 留给 134-4、134-5 |
| --- | --- | --- |
| 结果可靠（[CUI-26](#conversation-134-checks)） | 三种返回次序、重读后说法不变；拒绝没有按钮；核对后原处更新一次 | 真实持久化、调用次数、模型说错时以回执为准 |
| 资料有来处（[CUI-27](#conversation-134-checks)） | 后一轮没做东西就不显示前一轮的；同名不同版分得开；认不准的没有轮次；空的不画。共用部件这边用的是手写数据，真实记录只验了按轮次归属 | 撤权、换项目、对象过多、显示偏好 |
| 正文与过程（[CUI-28](#conversation-134-checks)） | 前后有东西消失、插入，展开、改动、选字、焦点都在，换了顺序焦点还在；改动换了版本要重新打开，不会显示旧的那版；从第二处引用进去回第二处；没过的检查留在外面 | 表格图片长答、只复制正文、真实多文件改动 |
| 连续交互（[CUI-29](#conversation-134-checks)） | 200 轮里读第 60 轮，末轮更新、结束、断线重读，都不动正在读的那行 | 输入法、草稿、切会话、真实断网 |

**看过实物**　两端各六种：1440 浅色中文、1024 深色英文、600 浅色日文、390 深色中文和浅色日文、320 浅色英文。后三种按触屏量，按钮都有 44 像素。只看了默认外观，没在真机上看。

**样稿里没画、这里补的，实物验收时要指给本人看**

- 会改东西的步骤没做成时，在回答下面单独占一行（样稿只画了检查没过）。
- 说不出是新建还是更新的产出写「动过」。
- 一轮自己中断时写「这一轮中断了，做完的都留着」。
- 拒绝那句和前面的话放不下一行时，换到自己的一行，任何宽度都读得全。
- 暂停时写「已暂停」。暂停或等本人决定期间，还不确定的事只在展开后看得到。

**接线前要补的**　整体审查拿两端真实数据试填时发现，合同里还缺一些。归 134-4 的已补，见[下面的记录](#conversation-134-4-record)。还留着的照右边做，不许猜。

| 缺什么 | 归谁 | 没补上时 |
| --- | --- | --- |
| 子任务做的步骤不在这一轮的步骤里，它删了、发布了什么没有哪一步能说 | 不补。134-4 接上后，右边的说法已经说得准 | 没写新建或更新的那种产出，只要有一个编号不是这一轮的步骤，就仍列一行「动过」。写了新建或更新的照写。东西不在了都写明不在了 |
| 约 20 个新建动作没列进「新建」入口，看不出是新建的 | 不补。用户 2026-12-23 定：不为它另加标记 | 例如 `schedule` 的新建定时、`dataset.create`、`form.create`、`ppt.create`，照写「动过」，东西照样列出来。同一轮里接着改也仍写「动过」。修改的声明由 #3899 补上，写「已更新」 |
| Coding 的核对结果没说是哪一步 | 134-5 已补：插件可调 `agent.session.check-steps`，按那一步自己的回执回答 | — |
| Coding 探路命令退出码不为 0，不算没做成，也不是没读到 | 134-5 已定：写「没通过」，按先后分。见[记录](#conversation-134-5-record) | — |

**从 134-2 接过来的**　助理里被拒步骤的红色、侧栏「办完了」、失败步骤展开后的运行时原文，134-4 已去掉。Coding 失败步骤的原文、同步来的历史工具行和开场附件载荷，134-5 已去掉。审查入口沿用平台批准卡，共用部件只写「等你决定」，卡片放在这一行下面，由两端接入。

<a id="conversation-134-4-record"></a>

#### 134-4 交付记录 · 2026-12-24

**做了什么**　个人助理的普通浮窗和最大化都按轮读。一轮从上到下是：我的话和附件、过程一行、等我决定的卡、回答、这一轮做出来的、还不确定的。没有的不占位置。

1. **做出来的跟着自己那句回答。** 一件一行，写清新建还是更新，点名字直接打开，「···」里有先看一眼、放进、交给、撤销。以前的从「资料」找：最大化和没有右栏时在标题旁，有右栏时在栏里，380 像素以下在「···」里。分「做出来的」「你附上的」「只是关联着」，每条能回到它那一轮。
2. **查看改动在原处展开。** 插件用 `change_view` 声明怎么读回一次改动，Pages 先接。前后两份正文取自那次改动的记录，不拿现在的正文去比。别的插件没声明就没有这个键。
3. **拒绝、中断、不确定分开说。** 拒绝跟在过程行后面，没有按钮也不标红。不确定的那一步带「核对」，只读运行时的回执，答案留在原处。查不到就说查不到，可以再核对。
4. **显示设置在「资料」里。** 附件先看一眼、成品直接打开是默认，可改成都先看或都直接打开。按人、按项目存在本机，能恢复默认。
5. **「在新对话继续」进标题的「···」。** 只有快满的对话才在末尾提一句。
6. **不再写「办完了」。** 一轮结束写「上一轮 17:40 已回复」。

**补齐的记录**　上一节归 134-4 的都补了。

| 原来缺的 | 现在 |
| --- | --- |
| 步骤没记是对哪个对象做的 | 调用时记下输入点名的对象，被拒和没做成的也有。同一个动作对同一个对象再做一次，才算重做 |
| 核对结果没说是哪一步，停下后才到的没说是哪一轮 | 按每一步的回执回答，晚到的结果落在当初那一步 |
| 改文档只记了改后的版本 | Pages 的每次改动留前后两份正文和改了几处 |
| 定时、灵光、Cognia 资料的版本和读取时写法不同 | 改成读取器答的那种，不再一做完就写「之后又改过」。新建的 Coding 会话没有可比的版本，不写版本 |
| `goals.create` 没写明结果是哪个目标 | 写明了。目标页遇到不认识的目标会整页重读，打开着的上级目标看得到新关联 |
| Cognia、Inbox、灵光、定时把别的编号记成自己的对象 | 声明 `result_subject: false`，由那一步自己说 |
| 对象清单先发 30 件，新做的排在后面 | 每一轮做出来的对象单独带上，不受分页影响 |

**结果栏跟着变了**　输入框上方的「打开《…》」原来会给整段对话的旧成果，现在只给最近一轮自己做出来的。

**跟原来不一样、要知道的**

- 对话自己的执行卡不再带「放进书架」「打开」，也不能在对话里逐件改显示方式：同样的事在成果那一行的「···」里，工作线的事件卡不变。
- 让助理读别的对话的开关、去选搜索来源的入口，直接露在过程行外面，不用先展开。
- 核对命令和文件类步骤得到的答案只留在当前页面，刷新后要再核对一次；业务动作的答案会存下来。
- 一轮里改了几次、只撤销一部分时，那一行写明撤销了几次，打开着的对比会收起，再点按现在的记录重读。
- 同一轮里新建又改过的，「···」先给「撤销这次修改」，撤完再给「撤销新建」，按那一条撤销记录自己说。
- 文件和命令第一次没成、同一个文件或同一条命令后来做成了，不再列成没做成。命令超过 200 个字符时记录不全，不算同一条。
- 开发用的旧 Home 要重建：Pages 多了 `page_changes` 表，助理的 `assistant_observed` 多了 `seen_at` 列。

**已验**　真实宿主加脚本模型走三轮：带两份附件新建文档，改文档，再拒绝建提醒（`tests/assistant-turn-reading.e2e.test.ts`）。难碰到的情形用真实页面接写好的数据（`tests/assistant-turn-cases.e2e.test.ts`）。

| | 验了什么 |
| --- | --- |
| [CUI-25](#conversation-134-checks) | 1024 深色英文、600 浅色日文、320 浅色英文：一轮里做成、拒绝、没做成、不确定都有时，字读得全，没有横向溢出，触屏按钮都有 44 像素。浮窗和最大化在 1440、390 另看过 |
| [CUI-26](#conversation-134-checks) | 三种返回次序说法不变，核对后原处更新一次，没有重新执行 |
| [CUI-27](#conversation-134-checks) | 同名两版分得开，不在了和读不到的不给打开，只是关联的不编轮次，回到原轮（点名字怎么打开的设置已随[决定 126](../post-anticorruption-roadmap/reference/decisions.md#decision-126) ④ 去掉） |
| [CUI-28](#conversation-134-checks) | 28 步、3 个技能的一轮里，展开、焦点、触屏都在。被拒和失败的步骤不带内部编号和运行时原文 |
| [CUI-29](#conversation-134-checks) | 80 轮里读第 30 轮并选着字，末轮更新、结束、断线重读，都不动正在读的那行 |

真实模型也走了一遍（MiniMax-M3，一次性的隔离 Home）：新建文档、改文档、建待办、问一句概念。模型常把调用的格式写错一次再重写，原来会多出一行「新建文档 没做成」。现在格式写错、什么都没发出去、随后同一个动作做成了的，不算失败。真被拒绝或没做成的照样列出来。拒绝建提醒只用脚本模型走过，真实模型那次没有要求批准。

**未验**　桌面版、真机触屏、本人验收。

**已知的边界**　先看一眼文档时只有名字和修改时间，没有正文摘要：Pages 给别处的读取按规定只含名称和时间（S-pages-delegation），要加得先定授权。

<a id="conversation-134-5-record"></a>

#### 134-5 交付记录 · 2026-12-24

**做了什么**　Coding 的对话也按轮读，和助理同一套画法。准备情况、思考、每一步和实时进度收进一行。回答下面依次是改了什么、检查、还不确定的。原来的「本轮结束」卡和它的明细没有了。

一骏定的三件事：

1. **正在做什么，滚出屏幕时末尾也说。** 看得到原来那一行时不重复，这一轮结束就没有。
2. **没通过的命令按先后分。** 记录分不出检查和探路。从第一次改文件起跑过的，每条命令按最后一次算：没通过的都列，通过的只列最后一条。之前跑的、整轮没改文件的，收在过程行里，写「1 条没通过」。没跑起来的、结果不明的，不管先后都列。
3. **提交只说多了几个。** 比的是这一轮开始和结束时那个文件夹所在的提交，写「这一轮期间多了 1 个提交」，不说是 AI 提交的。没装 Git、切过分支、改写过历史时没有这一行。

**跟样稿和原来不一样、要知道的**

- 没有另加「资料」按钮（一骏同意）。附件在自己那句话下面，也列在「结果与审查」的「每轮成果」里，点「第 3 轮」回到那一轮。
- 改之前的检查不再列在卡上。改完没再跑过命令时写「没跑检查」。只在后台开着的、被拒绝的命令不算检查过。改之前就没通过、改之后又没通过的，那一行带「改之前就没通过」。
- 一骏确认这两处都只给一个「只读检查」按钮。可继续的最新一轮改完没有检查记录时读当前项目。上次通过后又改过文件时，只对照那项检查和当前代码，历史轮次的原命令和结果仍可查。点之前就看得出不会跑测试、改文件。只读副本不提供操作，阅读不能算作新一次通过。已失败检查的明确修复入口不变。
- 这一轮沿用阅读者，不改输入框原稿和工作方式。只传原会话、轮次和检查引用，启动、接着做、换技能重做都按原记录核对，在原目录或独立工作树只读。记录变了或无法确认时提示重新查看，切走后不代为换回，不在别处启动。模型说明哪些地方仍需实际执行或修改才能确认。新一轮已接收后，会话列表慢或暂时读不到也要读回本轮。若本轮也没读到，重试只读该会话，不再提交。用 coding-round-results、coding-mention-replay、coding-original-inputs 和 coding-skill-labels 验证两种结果、三语、连点、记录变化和重启后重做。
- 单次写入的回退入口并到「···」里的「回到改动之前…」，打开的是原来的检查点列表，照旧先预览再批准。
- 「核对」只问那一步，不收掉整轮。中断的一轮仍要按「接着做」先收掉。查不到就写查不到，可以再问。
- 执行报告、同步副本和页面用同一个判断（`round-checks.ts`），写后检查也一起带上，几处不会说得不一样。
- 每个文件的改动只列真正写进磁盘的。被拒绝、没写成的不算改动。按首次写入顺序分组一次，每份文件只对照自己的写入。中间另有改动时，按次展示，不把别人的修改算进这轮。
- 一轮里合并过别的分支时，提交数照实数，能确定是新来的才点名，其余只写数量。
- 执行报告的入口：改过文件的一轮在「N 个文件」展开后的「···」里，没改文件的在「结果与审查」的「每轮成果」里。
- 附件上直接写这一轮用没用到（「回答引用了」「没打开过」），和助理一样，判断和用词用 120-3 的。
- 展开过程时，准备情况和思考各自再收一层，先看到的是做了哪几步。整轮只有思考时不多收这一层。
- 模型把一次调用写错格式、随后自己重写了的，只留在过程里，不在回答下面列成没做成。两端用同一条判断（`isMiswrittenCall`）。
- 窄页面上成果面板会盖住对话。从「每轮成果」回到某一轮时，先把盖住对话的面板收起来。
- 同步来的历史用实时对话那套解析，写成「你」和回答，工具行是人话，附件只有名字。旧的同步副本要等原设备再同步一次。

**顺带修好的**　插件页一直没有「名字没显示全时的提示」的样式，提示的字漏在页面底部，把整页撑高约 20 像素，跳到某一处时标题会被切掉一截。样式归到平台一份，Pages 自己补的那份删掉。问题卡里只给读屏软件的一行字也会把整页撑高，现在跟着对话一起滚。

**验收对照**　用例见 PR 正文。

**实施后验证入口**　下面是现有相邻用例。按上面的场景补齐能发现错误行为的断言，尤其是模型确实收到拒绝而人看不到内部指令、原件没有丢失且没有挂错轮次。现有用例通过不能代替新增场景和实物走查。

```sh
pnpm --filter @molis-ai/molis-work-service-agent-host run build
pnpm --filter @molis-ai/molis-work-app-workbench run build
pnpm --filter @molis-ai/molis-work-plugin-coding run build
node scripts/run-tests.mjs tests/prologue-review-feedback.test.ts tests/prologue-stream.test.ts tests/input-receipts-client.test.ts tests/security-invariants-position-offers.test.ts
node scripts/run-tests.mjs tests/assistant-process-stream.e2e.test.ts tests/assistant-sources.e2e.test.ts tests/assistant-material-strip.e2e.test.ts tests/assistant-maximized.e2e.test.ts
node scripts/run-tests.mjs tests/coding-live-round.e2e.test.ts tests/coding-citations.e2e.test.ts tests/coding-question-card.e2e.test.ts tests/coding-task-board.e2e.test.ts
pnpm t1
```

<a id="conversation-134-6-record"></a>

#### 134-6 联合验收记录

**实际走过的路径**　从项目首页「最近」回到原对话，确认能接着写。在交接场景里，先让助理修改交接单，再拒绝它创建提醒。打开原件看这一版到底写了什么，回到对话继续写草稿。另在 Coding 核对文件和命令结果。判断依据是实际写入、拒绝记录和重开后读到的内容。

**工程复验**　#4180 修正首页打开目标，#4182 修正服务中断后的草稿补存，#4181 修正从项目资料打开原件时的遮挡与并排恢复。三项合入后的主线 `27248a66e7e4` 上，用独立 Home、测试浏览器和受控输入复验这三条相接的路径。助理首轮通过 23/25，另两项在准备对话时请求超时，保持原时限分开执行后均通过。Coding 4/4 通过。随后在 `3c82dc221cd8` 从新版首页重开原来的十轮对话。桌面点击和 390、320 两档模拟触控都回到同一段历史。最大化、短窗口和并排时，从对话打开原件后都能点进正文。可从下列用例复现，定向结果和各版本链接见 [#4094](https://github.com/molis-ai/molis-work/pull/4094)。

- 首页与原件用 `tests/home-recent.e2e.test.ts`、`tests/assistant-turn-reading.e2e.test.ts`。检查确实到达原工作、编辑器能接收点击、连续打开两轮原件后对话仍可用。
- 草稿用 `tests/assistant-pending-drafts.e2e.test.ts`、`tests/assistant-island-script.test.ts`。断开隔离服务，继续输入，重连后不再输入，重开核对原文。另验另一窗口先写、业务拒绝和清稿回执迟到。在团队会话中让即时保存先被拒绝，再触发同次输入的延迟保存。另一窗口已存的新版保留。团队身份和拒绝由测试注入。
- Coding 用 `tests/coding-round-reading.e2e.test.ts`。在隔离项目核对文件、提交和命令，展开差异再返回。写入结果未知时核实后原处更新，不再执行一遍。

**隔离产品实操**　下表保留各阶段的实测范围。`9cf9ba958b` 含对话目录和并排布局。后续在 `1cb5e3a138` 上组合三个修复分支，打包 macOS 开发版，使用受控模型走真实工作台、服务和存储。历史矩阵不重复计作最终主线上的全量复测。

| 验收项 | 核对结果 |
| --- | --- |
| 看懂本轮（[CUI-24](#conversation-134-checks)） | 拒绝后没有新增提醒，能从原轮回到改过的文档。试读者反馈早期三种排法都不好看，也没看懂试读要求。后续按反馈去掉绿色和自选头像，沿用平台配色及原有标识，在对话左侧用刻度定位，隐藏滚动条。操作人已知答案，未取得独立五秒试读结论。 |
| 可见内容（[CUI-25](#conversation-134-checks)） | 两端带理由和不带理由拒绝，补充与通知按来源核对。正文、展开、复制、查找、重开和辅助功能树抽查未见内部载荷。本人输入的相似文字仍可复制。 |
| 结果（[CUI-26](#conversation-134-checks)） | 调换成功与拒绝的返回次序，分别在写入前后中断。已写的不重做，拒绝的不执行，未核实的保留待核对。构造模型报成功而工具失败时先看到实际失败，可展开原答。 |
| 资料（[CUI-27](#conversation-134-checks)） | 覆盖同名不同版本、资料较多、失权和跨项目。原件改过时旧轮有提示。已有讨论时，在窄屏点返回、按 Escape 或关闭资料栏，最大化保留，焦点回到原轮交付物。打开原件后可点正文。原来开着讨论时，窄屏先收起，重新展开仍是原讨论，桌面保留讨论。等资料时回到草稿选中文字，即使列表加载失败，下一次按键仍替换选区。并排连续打开两轮后右侧仍能编辑。另在资料列表返回前点下一轮，返回时焦点落到第二轮，打开原件后并排自动恢复。 |
| 正文与过程（[CUI-28](#conversation-134-checks)） | 对照长答、表格、图片、引用和差异返回。Coding 实写两份文件，两条命令分别退出 2 和 0，被拒的另一条没有创建文件。展开再返回仍能辨认失败与拒绝。 |
| 连续操作（[CUI-29](#conversation-134-checks)） | 200 轮核对选区和阅读位置，另验切换、补充、审批、焦点和系统拼音。组合开发包先输入 134，服务中断时追加 682，恢复后不再输入，重启应用和服务，草稿仍为 134682。 |
| 实物（[CUI-30](#conversation-134-checks)） | 助理 72 组、Coding 30 组。浮窗、最大化和 Coding 各含 1440、1024、600、390、320 宽度，另有两个宽度的并排。中英日、浅深色。390 下切主题后保留手选轮次，复核顶部和末轮定位。窄屏触控使用浏览器模拟。 |

**真实模型**　认领版 `b70b1e2415` 的独立测试项目用 DeepSeek Flash 跑过助理 4 轮、Coding 3 轮。助理新建和更新文档各一次，拒绝两次后新增待办为零。Coding 实际执行两条命令，两次重跑被拒。根据保存的文件独立重放得到退出码 0 和 1，和模型报告一致。后续的断连、错误成功陈述和混合结果用受控输入复现。

**本人和设备**　未代签。尚缺不了解案例的试用者在相同内容下对照三版、五秒内判断结果和下一步、回找原件并说明来处的记录。当前实物的本人试用、物理触屏及读屏听感均待验，见 [BL-conversation-reading](../backlog/BL-conversation-reading.md)。
