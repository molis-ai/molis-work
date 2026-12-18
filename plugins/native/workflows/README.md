# Workflows（工作流程）

发布只包含流程定义。另存时生成新的站点编号，按目标项目的动作目录判断站点是否可用，不带运行历史，也不会启动流程。

把已有插件按顺序串成一件可以做完的事。插件仍各自工作；流程只决定顺序，以及上一步的结果怎样交给下一步。

- **一条流程**：若干插件排成的链。插件是站，两站之间是衔接。
- **衔接**：模板转换（按定好的规则转换，不问人）、AI（整理后送过去，整理结果留在记录里）、手动（人看完决定交不交、交什么）。没配好的衔接显示为未接上，不能走。
- **一次实例**：同一条流程可以走很多次，每次带自己的内容；实例保留当时的链、走到哪一步、每段交接留下的内容。

本包只负责流程与实例的数据、链的编辑规则、交接的纯计算、界面、Manifest 声明的路由与 Plugin Runtime 入口（`createWorkflowsPlugin`）。它由宿主的按分区装配（`apps/local-host/src/partition-plugin-host.ts`）在每个启用它的分区（个人空间与项目）各起一个实例，库在分区根的 `libraries/<plugin_uuid>.db`，表里不再有 `project_id` 列。内容站从系统动作目录发现并调用：插件通过 `defineWorkflowContentActions` 声明列表、读取、接收及可选空白创建，兑现对应处理器。Feed、Inbox、Pages、灵光各自拥有这些业务实现，Host 只组合存储、可信调用上下文与模型。

流程保存所选提供方和动作的引用。启动和交接时按 `provider_id` 与 `capability_id` 复查动作和权限。原动作无法使用时保留原引用、显示原因，不自动换成同名动作。流程自身的 `revision` 用于发现编辑冲突。`kind: "function"` 表示模板转换步骤的存储值，不代表系统判断规则。

内容站通过 `workflow_content` 声明协议和操作角色，每个动作都明确声明输入与输出，不根据 JSON 形状猜测内容用途。存量输入选择现在列出全部可交接内容，不再截断为前 60 条。动作步骤从授权目录发现，以字段映射接收上一步内容；步骤在记下尝试之前先经目录预检（`check`），输入不合格或调用者够不到的步骤既不执行也不留尝试。内容接收端用固定交接键重试；任意动作在发出前保存尝试，结果未确认时必须由用户明确选择重试，避免重复外部副作用。取消或撤权后不再保存完成/失败记账，保留此前的未确认尝试供恢复。

- Contract: `@molis-ai/molis-work-contracts/platform/plugin`
- Migration: `goal-reorg-f2`

## AI 交接

`workflows.ai-handoff` 在 Manifest 声明为可改写的 `follow` 提示词。默认正文只在 [prompts/workflows.ai-handoff.md](prompts/workflows.ai-handoff.md) 维护。中、英、日界面共用一份改写，宿主在调用时附上回复语言。

示例流程先把 Feed 内容直接交给 Inbox，再用 AI 整理成一页发给 Pages。未编辑的示例衔接只存 `preset: "one-page-brief"` 和空的 `instructions`。编辑器按当前界面语言展示默认示例，实际格式由调用时生效的提示词决定。交接记录只显示当时所选的预设名称，名称随界面语言切换。本人修改衔接要求后，记录显示提交的原文，切换语言也会保留。清空要求会暂停该段交接。固定版本和另存的流程保留这项选择。

`src/model.ts` 在 `data` 中用一行 JSON 传入两站的内容标识，以及本次交接的 `preset` 或本人填写的 `instructions`。上一站的标题、正文及可用的来源与链接放在 `materials` 中。运行时在用户消息中为材料单独加围栏，并用同一个调用编号记录材料声明和交接指令。模型只按交接要求整理材料。插件用 `workflow_handoff` 声明返回结构。已有固定交接时直接恢复交付，取消和撤权仍在派发及保存前拦截。

使用独立测试浏览器和临时 Home，运行 `node --import tsx --test --test-concurrency=1 tests/workflows-ai.e2e.test.ts tests/workflows-plugin.test.ts tests/workflows-whole-character.test.ts tests/workflows-handoff-idempotency.test.ts`，验证真实按钮到本地模型请求、原文与来源、交接结果和恢复。

## 站点操作的触控入口

站点的移动、移除按钮在无悬停或粗指针设备上直接显示，不依赖触摸被浏览器转换为鼠标事件或把焦点交给站点。只有支持悬停的细指针设备才在未悬停、未聚焦时隐藏；键盘聚焦仍显示，实际拖拽期间仍隐藏。沿用站点现有工具栏和编辑动作，不新增手势识别、焦点处理或保存路径。

本次修复限于本包样式、本文和真实页面回归；现有 Goals / Workflows 浏览器夹具仅透传可选 Chrome 启动参数，用真实媒体状态覆盖无悬停的细指针，默认行为保持。验证宽屏与 390px 工具栏的完整命中区、触控移动后的持久顺序、横向触摸滚动不跳页，以及鼠标拖拽取消后的工具恢复。

触屏回归由原生 CDP `touchStart/move/end` 驱动浏览器手势识别，不在页面合成事件或写入滚动位置。横向指轨保持已观察的 95px、120px/s，点击保持 60ms；手势结束立即核对滚动、页面和焦点，再核对按钮动作的持久结果，不增加结束后的等待或重试。

## 开发要求

项目变更观察由 owner 解码稳定日志键，覆盖已删除记录、冻结上传与保留冲突，未启用上传也不能冒充无本机修改；`hasProjectChanges` 不读取或导出正文，不跨其他 owner 查询。

- 负责：把已有插件按顺序串起来的项目流程与类型化交接。
- 不负责：插件的内容存储、模型提供方、Feed/Inbox/Pages 的内部实现。
- 公开入口：`@molis-ai/molis-work-plugin-workflows`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入；`createWorkflowsPlugin` 是 Runtime 入口）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 站点、动作步骤与判断规则都经 `context.services.actions.directory`（Manifest 权限 `actions:delegate`）到达，以启动这次调用的人、MCP 客户端或 Agent 本人的身份：目录沿用调用者的 `allowed_actions` 与 `validate_authority`，只把受众改成 `workflow`。插件本身持有 `storage:private`、`workflows:read`、`workflows:write`、`actions:delegate`、`feed:read`（按决定 87 A2 / U-01，经委托读取来自外部私有账号的 Feed 站须显式声明）与 `model:invoke`，其余站点和步骤要的权限归调用者，不归插件。删除类与对外发送动作（`destructive`、`external_send`）在「执行前先问」接上 `workflow` 受众（P3b）之前不能做成步骤：`steps.actions` 不列出它们，已存流程在开始时、或这一步之前任一次继续就停下，说明原因并请本人把这一步去掉、需要时自己动手，不运行、不留尝试（S-irreversible-callers）。Coding 接的外部 MCP 工具清单不带服务自己的标注、一律按删除类算，所以这段时间也不能做成步骤；对话里让助理用不受影响。
- 动作步骤的撤销只看那个动作自己的 `undo` 声明：走完一步时用 contracts 的 `declaredUndo` 从输出里算出撤销输入，并用同一个目录 `find` 找得到撤销命令才记进这一步的 `undo`（受众够不着、主人没装就不记，页面也不出按钮）。运行页的「撤销」走 `workflows.runs.undo-step`（本人、助理与 MCP 都能调，智能体可以撤销人跑过的步骤）：重做 `find` 与 `check`，先在这一步记下 `undo_sent_at` 再调主人的撤销命令，返回后 `beforeEffect()` 再把它换成 `undone_at`。发出后主人报任何错（包括它自己的拒绝）都不收回 `undo_sent_at`：主人可能已经写过再报下游错误，或扩展进程没应答，错误码证明不了什么都没发生，所以只在旁边记下出了什么错（`undo_error`，与动作步骤的 `attempt_error` 同一原则）。`undo_error` 存的是键和参数（`OwnedTextRef`），不存主人的原话：主人用了共享的 `common.*` 键就存那个键和参数，否则存这类错误的共享句 `common.error.<kind>`，没有类别的错误（扩展进程没应答、宿主内部错误）只存 `workflows.result.undo-owner-unknown`；页面按当前语言显示，溢出交给 CSS。插件页面只拿得到自己的词和共享词，所以别的插件自己前缀下的键不存；发出前的 `find` / `check` 拒绝不留标记。同一步同时来的第二次撤销拿第一次的结果、不再调主人；留下的 `undo_sent_at` 表示结果没确认，页面请本人先到原处看一眼（有 `undo_error` 时连同那句话），普通再点得到 `workflows.error.undo-unconfirmed`，只有带 `retry` 的「再撤一次」才重发。撤销标记不挪动运行进度：正在跑的下一步写回时若只差别的步骤的撤销标记，在最新记录上照常写回（`saveInstance`）。对象之后改过、已经撤过由主人自己拒绝，Workflows 不读对象、不对账。后面已跑的步骤不跟着撤。只有撤销命令此刻可用、且不是撤不回的效应，走完一步时才记下 `undo`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（`defineErrorCodes`，错误码都是 `workflows.<原因>`，状态由错误种类决定，Workflows 不自带状态表）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 被取消、撤权的调用不再写任何业务记录：写入前 `await beforeEffect()`，嵌套调用带着原调用的 `signal`、`beforeEffect` 与最终授权检查；人、MCP 客户端、Agent 各自够不到的步骤既不执行，也不在实例上留下「尝试」。
  - 流程只决定顺序与交接，插件各自工作；没配好的衔接显示为未接上，不能走。
  - 实例保留当时的链、进度与每段交接的内容；判断规则拦下一次运行时，原因与判断结果记在被拦下的那一步，重新读取时仍在。拦下本身不再写任何东西（C-09）；之后只有本人在运行页按「重试这一站」（`workflows.instances.retry`，`POST /workflows/instances/:id/retry`，受众仅本人）才让它回到进行中：先以本次调用的授权把运行改回 `active`、去掉那一步的拦下记录，再走与「交给下一站」同一条续跑路径（同一判断规则以调用者自己的权限重新判断，「结束」照样能取消）。本人点的「结束」与派出后结果未确认的停下不给重试。
  - 实例每次写入都让并发凭证（`updated_at`）变大，不会停在原值或倒退；带旧凭证的继续调用被拒绝。
  - 编辑保存固定所属流程和每次内容快照；排队请求只推进该流程的版本，切换流程或返回目录不会改写后来对象。标题与交接字段的去抖在离开时归原流程提交；动画后的编辑只操作仍在看的原流程。
  - 标题与站点编排分别按本次提交的字段合并。另一窗口已保存时可以撤回本次修改，恢复它先前保存的字段。运行推进和动作尝试继续检查当前进度。
  - 编辑器标题旁的保存状态走平台的五态（`window.molisAutosave`）：平时什么都不显示，改了还没发出时「还没保存」，发出超过 250ms 才显示「正在保存…」，存好闪一下「已保存」再淡掉，失败常驻红字并带重试。一次「保存」指把等着的改动发出并等此前排队的写入都有回音；这条流程留着错误就算失败。提示（拿掉、撤销、交给下一站）走宿主的 `host.showToast`，撤销用它的 `undo`；本人交接让一次运行走完时在运行状态上 `molisCraft.celebrate`。
  - 保存失败保留该流程的最新编辑并暂停它后续的排队写入；本标签页重新打开或重载后仍可查看并明确重试。开始实例先等该次编辑保存完成，失败草稿不能拿旧链开始。失败与重读不会跳回原流程，其他流程继续可用。
  - 交接预览、继续及失败后的读回只更新发起时的导航与实例；切步骤或离开后，旧回执不改后来页面，不清理后来请求的等待状态，也不宣称取消已提交的业务。B可以在A等待时独立操作。
  - 已准备的交接从原`pending.output`只读展示并继续，人工修改不在恢复时被源正文替换；动作结果未知仍必须本人明确再次执行。未受理的人工草稿在失败读回后保留，提交期间不再编辑或假装撤回。实际返回的当前步骤与交接记录决定界面进度和成功提示，被判断拦下不显示交接成功。
  - AI 整理出的内容回来后不丢（决定 70）：这一步仍在等交接时，它就是这一步固定的交接，期间运行别处有变（标题、撤销标记等）也照样写在当前这一次上；另一次调用已先固定了交接、或运行已往后走时，它不再交过去，记在这一步的 `kept_handoffs` 里，运行页在交接记录下方显示供人查看。这一记与撤销标记一样不推进运行，同时进行的交接照常写下去。取消、撤权或运行被结束时仍什么都不写（C-09），运行已不在时无处可写。
  - 已准备的交接不再次要求生成模型或判断规则可用，恢复中的进度为实际交接/执行；站点可用性和目标动作的当前授权仍照原合同核对。交接幂等与恢复回归见 `tests/workflows-handoff-idempotency.test.ts` 与 `tests/workflows-handoff-ownership.e2e.test.ts`，尚未生成的新实例仍需要模型。
  - 搜索和对象标签的打开请求按同一流程 ID 读取正文、标题与助理上下文；首次加载先读目录，最新打开意图优先于旧的页面记忆，无 ID 的请求返回目录。列表行就是 `ui.record_row`（`button[data-wf-open]`，标签名取 `data-frame-asset-title`）：⌘/Ctrl 点击或中键在后台标签打开这条流程。
  - 所选提供方或动作不可用时，保留已保存的引用并报告原因，不自动改用同名动作。
  - 只有目录在交给提供方之前拒绝的调用才算没执行；其他错误按可能已执行处理。
  - 每次交接（成功、被判断拦下、站点已发出却失败）由插件以自己的安装身份报进工作记录（`io.molis.work.native.workflows.step`，`src/observation.ts`；Manifest 消费 `observation.report`，这是插件唯一自己调用、不经 `directory` 的动作）：与这次 `continue` 同一调用号，交接正文只给 `<实例>:<步>` 的引用不复制；上报在业务写完之后、出错吞掉，不决定交接成败。
  - 项目被删除时平台删掉这个分区自己的整份库（`<分区根>/libraries/<plugin_uuid>.db` 与它的日志），也就删掉了流程（含已隐藏的）与它们的运行实例；确认框里的说法与顺序来自 Manifest 的 `databases.partition.deletion`（`src/database.ts`）。插件的代码不参与，库不存在时不创建，重复运行没有副作用（PG-024，第 107 批起）。
- 打开站点内容时，先核对实例原先保存的提供者和当前目录里的提供者。插件页面用目录给出的插件 UUID，平台页面用已登记的站点名。界面名称随语言切换，不用它来定位页面。提供者换了、授权撤销或站点不可用时保留原引用，停止嵌入。
- 页面怎样得知变化：只听宿主的刷新通知（`host.onRefresh`，`src/browser/refresh.ts`），不轮询、不整页重载；Manifest 的 `directory` 视图不声明 `refresh`，隐藏时收到的通知等它再显示时读一次。命令成功由宿主按动作声明通知：流程的新建、修改、删除写 `invalidates: ["self", "search"]`（搜索收录流程），开始、继续、结束、撤销一步用默认的 `["self"]`，并以 `result_subject` 指向这次运行所属的流程（`instance.workflow_id`，Workflows 只声明 `workflow` 这一种对象）；查询与预览不通知。一次 `continue` 或撤销在写下交接、尝试、错误或撤销标记之后失败时，命令不会通知，插件在同一授权检查之后自己调 `services.ui.invalidate({ topics: ["self"], subjects: [{ kind: "workflow", id }] })`；调用已被结束或撤权时什么也不通知（C-09）。页面收到通知后重读列表；通知没点名对象、或点名了当前流程（运行所属的流程）时，再重读打开的流程或运行；只点名别的种类（运行里嵌入的站点页面）时不动。有未保存或保存中的改动、交接进行中、手动交接草稿、对话框、浮层或拖动时先记下，结束后再读；重读不会退回比当前更旧的运行，正看着当前一步时跟到新的当前一步。发起命令的页面收不到自己那次的通知，撤销失败后由页面自己重读这次运行。
- 列表分页：`workflows.list`（`GET /workflows?cursor=&page_size=`）与 `workflows.instances.list`（`GET /workflows/:id/instances`，另给 `total`）返回 `{ items, next_cursor }`；游标是最后一行的排序键（流程按 `updated_at, workflow_id` 倒序，运行按 `created_at, instance_id` 倒序），默认每页 50 条；`workflows.get` 只读流程本身。页面还有下一页时显示「显示更多」（`workflows.page.load-more`），重读时至少读回已显示的条数。起点内容（`workflows.stations.items`、`GET /workflows/stations/:plugin/items`）、可放进流程的动作（`workflows.steps.actions`、`GET /workflows/steps/actions`）与判断规则（`workflows.judgments.list`、`GET /workflows/judgments`）同样按 `cursor` / `page_size` 游标分页返回 `{ items, next_cursor }`（默认每页 50 条），选择器沿游标读取可见的全部候选。
- 工作台按需在隔离框载入 `dist/client.mjs`，列表、流程编辑和运行详情共用这个页面。浏览器入口在 `src/browser/factory.ts`，由 `tsconfig.browser.json` 检查类型。页面状态在一个 `WorkflowsPage` 对象里（`page.ts`），各部分是拿它当第一个参数的函数：`nav.ts`（列表、流程、运行之间的切换与记住，分页读取）、`refresh.ts`（刷新通知）、`flow.ts` 与 `list.ts`（画链）、`save.ts`（保存队列、撤销、拖动与删除）、`popover.ts`、`link.ts`、`step.ts`（浮层里的交接设置与动作步骤）、`run.ts` 与 `handoff.ts`（运行视图与交接）、`dialog.ts`、`click.ts`、`pop-events.ts`、`root-events.ts`、`drag.ts`（事件）；请求只经工作台的 `molisWorkRequest`（`request.ts`，路径在 `/workflows` 之后，路由由 `host.pluginRoute` 按 Manifest 身份与当前项目给出）。
- 界面文字用 `workflows.*` 稳定键，在 Manifest 的 `ui.locales` 声明 [中文](locales/zh.json)、[英文](locales/en.json)和[日文](locales/ja.json)词包，服务端和浏览器共用。动作的英文 `description` 向模型说明用途和限制，界面使用 `title_text` 和 `description_text`。结果摘要、外部拒绝原因和用户填写的内容按原值显示。改动后跑 `tests/plugin-client-bundles.test.ts`。
- 改动后必跑：`node scripts/run-tests.mjs tests/workflows-plugin.test.ts tests/workflows-action-steps.test.ts tests/workflows-handoff-idempotency.test.ts tests/workflows-step-directory.test.ts tests/workflow-content-actions.test.ts tests/workflow-station-kinds.test.ts tests/plugin-client-bundles.test.ts tests/workflows-judgment-link.test.ts tests/workflows-stop-and-token.test.ts tests/workflows-stop-effects.test.ts tests/workflows-delegation.test.ts tests/workflows-project-deletion.test.ts tests/workflows-store.test.ts tests/project-deletion-owners.test.ts tests/document-plugins-error-model.test.ts tests/builtin-plugin-assembly-gate.test.ts tests/observation-workflow-steps.test.ts tests/security-invariants-plugin-installations.test.ts`
- 交接与运行导航改动加跑（需要本机 Chrome）：`node scripts/run-tests.mjs tests/workflows-handoff-ownership.e2e.test.ts`（QEA-60～63：真实跨实例交错、Pages/Shelf实际写入后丢回执、未受理草稿与固定提交恢复、明确动作重试、判断拦下及三宽两主题）。
- 相关手册：[skills/molis-plugin-dev/host.md](../../../skills/molis-plugin-dev/host.md)、[specs/action-architecture/spec.md](../../../specs/action-architecture/spec.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

The starting-item picker reads every page exposed by the selected content station, using the same action caller for each request.
