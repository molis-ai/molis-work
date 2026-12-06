---
name: molis-prologue-ai
description: How to add or change an AI capability in Molis Work — anything that calls a model (text, structured output, images, TypeSafe judgments) or runs an Agent (tools, workspace, review) — through the Home's Prologue Runtime, and how to design what the model is given (prompts, methods/Skills, context, tool descriptions) and prove it works on real tasks. Use when a change touches model calls, prompts, Agent roles or runs, methods, the materials a model reads, tool descriptions, model settings or credentials, AI budgets or usage, review of Agent side effects, or code in horizontal/agent-host, or when AI behaviour falls short. Not needed for plugin work that never calls a model.
---

# Molis Work 里的 AI 能力怎么做

Agent-initiated document reads use public addresses. A paste authorizes the exact URL in the direct human import. A nested action or model tool reading that URL makes a fresh public-address request. If AnySearch reports a proxy configuration error, surface its localized remedy. Model calls use the SDK’s system proxy configuration and the machine’s resolver.

架构与示例在仓库手册 [`docs/platform/PROLOGUE-AI.md`](../../docs/platform/PROLOGUE-AI.md)（只在源码仓库里，不随安装包发布）：第一部分（第 1–11 节）是接入合同，第二部分（第 12–17 节）是 AI 行为设计与质量。本文是执行清单，单独也够用。插件本身怎么写仍按 [`molis-plugin-dev`](../molis-plugin-dev/SKILL.md)。

生成插件沙箱使用 [generated-ai.md](../molis-plugin-dev/generated-ai.md)：通过 `services.model` 进入同一 Home Runtime；创作台设计与代码阶段都直接挂载该章。不要给沙箱套 Native 的 `caller.beforeEffect()` 接口。

## 什么时候读

- 动作或页面要调模型、生成图片、做 TypeSafe 判断。
- 插件要跑 Agent（Manifest 的 `agent` 块、角色、提示词、宿主工具、动作工具）。
- 改模型设置、凭据解析、预算、用量、审查队列，或 `horizontal/agent-host` 的任何代码。
- 写或改提示词、角色、方法（Skill）、给模型的材料、工具描述，或 AI 的表现不如预期。

纯界面、纯存储、不碰模型的插件功能不用读。

## 先读

1. 手册第 1–3 节（分工与调用链）；要写提示词、方法、材料或工具时再读第 12–16 节。
2. `specs/action-architecture/spec.md` §3「基本合同」与 F1–F4（身份、副作用前检查、预算、交接）。
3. 你要仿照的现有实现：单次调用看灵光对话（`plugins/native/lingguang/src/actions.ts` + `plugins/native/lingguang/src/plugin.ts`）；Agent 看 Schedule（`plugins/native/schedule/src/roles.ts` + `plugins/native/schedule/src/runtime-wakeups.ts`），复杂的再看 Coding。

## 判断放在哪

| 这段逻辑是… | 放在 |
| --- | --- |
| 提示词正文、选哪些材料、结果怎么写回、失败保留什么 | 业务插件 / 模块 |
| 模型选择、凭据、身份、授权、调用记录 | Local Host |
| 推理、Agent 轮次、角色冻结、审查、预算、MCP、任务板 | `horizontal/agent-host` |
| 与业务无关、多个产品都需要、契约稳定 | 下沉 Prologue（先和 SDK 负责人确认，改 vendored 包按 `vendor/prologue-sdk/README.md`） |

A resume caller that only shows focus and suggestions can read the first page. Read successive `progress.next_cursor` values for an itemized handoff. Source context supports full reads and caller-selected character ranges. Apply model-window budgeting when a model call consumes the material. Native inference derives its text and stream-event envelopes from the output-token budget sent with that request.

## 交给 AI 的那部分怎样设计（context over control）

先把目标、事实、能力和反馈给够，让模型在授权范围内自己判断；只有真实的确定性约束才写成代码。细则、正反案例与源码索引在手册第 12–16 节，这里只列动手时对照的几条：

- **先分清谁管什么**：理解与选择归模型（含同名插件与同名能力的上下文分辨——平台统一按插件 UUID 路由，并在发现或调用遇到同名时一并返回全部候选给 AI 判断）；做法归方法（Skill）；这一次的事实归材料；发生了什么归工具回执；身份、权限、幂等、取消、预算、恢复归代码（手册 12.1）。固定步骤只给出错代价高、又能事先写清的部分（12.3）。
- **每样东西放在它的层里**：产品约束放 base 层，角色目的放角色提示词，有界调用的要求放登记的指令，会变的事实放每一轮的材料，用户这一次的话不由插件代写；同一条规则只写一层（13.1）。机器要读的输出写清形状并由代码校验，给人看的回复不套固定标题和条数。
- **规则要有来由**：每句话给出一个事实或一个理由；说不出理由的「不要」，要么交给代码，要么删掉（13.1、15.6）。不为一次交付加关键词路由、固定子任务数、固定轮数判完成，也不在每次失败后追加一条禁令。
- **Task board usage is written once (batch 113 task-board refactor)**: when to report, what counts as done, when to hand work out, how to wait and why a sub-task's own account is not evidence live only in `horizontal/agent-host/prompts/taskboard.md` (English, owned by agent-host; registered as `system:agent-host/taskboard` with `override_policy: "protected"`, so it is not edited in settings; like every protected prompt it is left out of settings (batch 113 U line)). Every sub-task gets it, and so does every round that is bound to a plan, can dispatch, or is offered a tool `horizontal/agent-host/src/tool-catalog.ts` marks `board` (the four delegation tools included); a new board or delegation tool is marked there, not added to a second list. Do not repeat these rules in a role prompt, a plugin prompt or a Host-built plan note; write there only what is specific to that role. What a board tool does, takes and refuses belongs to the upstream tool description.
- **回复语言由平台给**：一轮用哪种语言回复，由宿主在一处给模型（`AgentStartAuthority.reply_language`）；提示词、Skill、方法和插件里不写「用中文回复」，也不按语言分支（手册 13.1）。有界单次调用按 `127-1` + `104-1` 登记的 `reply_language`（`"follow"` 给用户可读正文 vs `"none"` 给结构化 JSON/枚举抽取，严禁向结构化抽取器盲灌回复语言）（决定 74，手册 13.6）。
- **三类 Prompt 统一治理与内部提示词边界（决定 74 修订决定 67）**：送进模型的全部文本统一登记，不再留游离硬编码，第 `127-1` 批起在独立的提示词横向包（规划路径 horizontal/prompts，见 `specs/prompt-governance/spec.md`）归入 `editable`、`internal`（合并原 `protected` 与 `platform-fixed`）与 `user-owned` 三类，模型侧提示词与系统技能改为英文单份正文并以自动正文哈希取代版本号（删 `.en.md` 双语拷贝与 `WORDING_HISTORY`）。`AgentDefinitions.effective()`（仅豁免 `reply-language`）与 `resolveModelPrompt()` 拒绝未登记或裸字符串调用；停用或卸载插件保留用户改写。不面向用户的内部与安全门控提示词（现 `override_policy: "protected"`，`127-1` 并入 `class: "internal"`）**不在设置页展示、不导出**（按总规范 §5.9 第 3 条与决定 74 废止旧「设置页只读可见」），保存/重置/导入/同步一律以 `agent_definitions.prompt_override_protected` 拒绝覆盖（见 `S-protected-prompt-override`）。
- **双缓存域五层动态拼装、精简首轮提示词与模型侧工具稳定语言（决定 58、67、70）**：
  - **首轮提示词保持精简（4–8K 按需加载）**：静态基础/角色指令写精炼，长参考资料、技能正文与项目大纲按需加载，不把 25–33K 冗长模板盲灌进每一轮首帧；静态工具面（Zone 0，拆 6–8 个核心必带工具＋按场景扩展＋`pinnedToolNames`，确定性排序，**模型侧工具名/副作用标签/描述保持稳定语言不随 UI 切换变动**）与静态系统指令（Zone 1：`runtime:clock` 留 `developer` 层、`base`→`role`→Character→`project`→会话冻结常驻记忆→`reply_language`，断点 #1）禁止混入 UUID、毫秒时间戳、轮中易变状态或动态召回记忆；
  - 须保持 `trust: "instruction"` 守 `S-13` 的按轮条件宿主指令放入 Two-Zone `system` Dynamic 区（Zone 2，全双语、不打断点，绝不降级为 `data`）；半静态目录放 Zone 3，热态 `situation`/当前对象/动态召回记忆/永久锚定于 `userTask` 的 `start.attachments` 与即时纠正覆写层放 Zone 4；Anthropic 总断点 ≤4 且默认 `ephemeral`（禁默认 `ttl: "1h"`）。
  - **缓存默认开启且不锁跨厂商切换**：已验证模板与单次调用默认开启 `prompt_cache: "best-effort"`，同时跨协议/跨厂商切换模型按 `best-effort` 平滑降级，绝不因开启缓存而阻断切换；Coding 压缩改在约 75%–80% 窗口触发并保留检查点，废除 40%/60% 提前永久摘要锁。
  - **收尾核对与零多余模型税**：`ending_review` 仅在可写轮次回复中**显式声称完成了写入**且本轮零写工具调用时触发（普通问答 100% 零二次模型调用）；输出脱敏守卫只原地精准替换泄露 ID，绝不重跑整轮。
  - **Prologue 运行时宽松基线、长期授权与同名 AI 分辨（决定 70）**：不依赖写前强制全读整文件、假测试密钥正则硬拦、`.env.example` 永禁或误杀正常改测循环的过激熔断器；`probeModel` 连通性探测脱钩业务预算门、`cacheRead` 享折后计费、宽松默认阈值（`maxTurns: 20`、`leaseWaitMs: 500`）；思考参数与结构化输出按 `best-effort` 降级、压缩偶发失败不杀 Run、HTTP 400 透出闭集零泄密 `providerReason`；纯只读子代理走轻快路径、事后观测 Hook 默认异步非阻塞；直接工具路径免去无意义的「暂停→加密→唤醒」空转仪式。
  - **Approval and input waits.** Leave plugin approval and `ask-user` deadlines unset. Keep the original request open for the person's decision or answer. When an activation ends, withdraw all its pending reviews. Revoking a review grant withdraws only that plugin’s pending reviews of the matching kind and scope. Release the folder and check the original authority at dispatch and before each effect (C-09). Record grants from the person's actions through `UnifiedPermissionService`. Remembered rules and directory grants survive runs, restarts and reinstalls unless the person chooses a one-time grant or revokes it. Scheduled tasks, background jobs, workflows and Coding use the same permission service across time. Environment or inode changes do not revoke a grant.
  - **Text materials.** An object reader returns the full current text by default. For a paged read, retain the owner revision and pass its opaque continuation under the same caller. Page sizes count Unicode code points. The fixed-source identifier and version travel together through action registration, frozen views and the model adapter. Mount every selected text resource within the byte budgets and the model context window. Charge each resource at least 4 KiB against the batch budget for its file and record. Report size and shared-capacity refusals in the current UI language before recording the send.
  - **Capability discovery.** Call `find-capabilities` with the same query and the previous page's `next_cursor` as `cursor` until it returns `null`. Choose a `page_size` when needed. If a call omits `provider_id` and several providers match, the kernel returns `actions.provider_ambiguous` with all visible candidates' IDs, names and summaries in provider ID order. Use the context to select the exact provider. Official badges have no bearing on this order. Gateway and fixed tools honour the selected provider's declared deadline. On cancellation stop waiting for reads immediately. For interrupted writes, including delegation, memory, delivery and action suggestions, reconcile the result with the original owner (C-08). Never resubmit it automatically.
  - **Plugin and tool contracts.** Each plugin has a unique UUID. An upgrade installs a plugin with a new UUID. Plugins have no version numbers, runtime signatures or trust tiers. Accept evolving tool schemas without an `MCP_SHAPE_DRIFTED` error, a permanent tool tombstone, a fixed keyword list, or a mandatory `additionalProperties: false`. An output schema guides the model and does not veto a completed operation.
  - **Round materials.** Send catalogs, the current situation, dynamic materials and plugin roles in that order. Give each selected text resource its own identity and each listed Skill its round handle. Deliver every plugin role as a single complete resource. Prologue checks the mounted resources against the running instance's `resource.intake.maxItemsPerBatch`. Read the current object before editing it and follow the action's declared input schema.
- **方法（Skill）**：摘要说清适合什么，正文写做法、判断线索、资料、工具用法和什么算好；必须的过程写出理由；正文改了即时生效（无需强升无意义版本号）；方法不放大工具权限（13.2）。
- **上下文**：给来源、版本和状态；按需取用，不预载；省略了要说出来；压缩、交接和中途补充复用已有机制（13.3）。
- **工具**：描述写清用途、影响和常见失败；回执说真实状态和下一步，「成功」不只是收下请求；不可用要给原因和去处（13.4）。
- **照着基础实现写**：手册第 14 节列了经源码核对的参考和证据等级；需求里的设计（场景 Skill、工作简报、子代理交互）还没实现，不当成现成代码。
- **用真实任务证明**：用例证明机制，替身不证明 AI 理解了场景；改了提示词或方法，按手册 16.3 做前后对比并写清证据等级；表现不好先按 16.4 看它当时实际拿到了什么，再决定补上下文、改工具、调提示还是修运行时。

## 步骤

原图输入使用共享 `hostTextGeneration` 的 `images: [{ root_path, relative_path, label? }]`：路径须由可信 Host 从已授权材料解析，不能从模型或请求 JSON 直接授权。只有模型目录标了 `vision: false` 的模型拒绝带图；没标注的照发，并在说明里告诉模型看不到就直说、不要猜（[决定 51](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-51)③，`UNMARKED_IMAGES_NOTE`）；环境变量配置的模型（只给开发与测试）不推定视觉能力、不自动换模型。Agent Host 一轮只收图片引用（`image_materials` 的 `attachment: MaterialRef`，Work 不设张数与合计上限、同一张不能带两次），字节由调用方自己的对话附件读取器取回（平台对话附件服务，见 S-conversation-attachments），按实际字节识别 PNG/JPEG/GIF/WebP，单图 5 MiB（页面先自动压缩），并受 Work 给运行时配的单项上限与 Home 共用资源池约束（池子按整个 Home 算、512 MiB，回执与工具输出等也占，都在 `prologue-node-port.ts`；一轮自用的大段输出在轮末留 10 分钟后归还，删项目时它的对话连同子任务、回执、大段输出与审阅材料一并归还（从板上拿掉一段对话不删这些）；上游拒收时按单张大小给 `agent.image_over_runtime_size` 或 `agent.images_over_runtime_total`，原话在 `details.reason`；Host 的码到词表把两码各换成一句白话，任何出口都一样）；超限拒绝、不静默截断或替换为 OCR。成功/失败/取消撤销资源及 Host 暂存字节，关闭 owner 等清理；原 Action 的 signal/beforeEffect、模型快照和业务提交检查仍须保留。PDF/目录组织和领域结果由消费者负责，不把 SDK 已支持当成插件已迁移。

1. **选用法**（手册第 2 节）：单次有界调用 → Host 端口；多轮带工具 → Agent 角色；专门编排 → 新适配器。不要为统一而套 Agent 循环。
2. **定义动作**：权限写 `model:invoke`；等模型的动作写 `scheduling: "concurrent"`；`effect` 必写且与真实效果一致（`read`、`local_write`、`exec`、`external_send`、`destructive` 之一；平台不按名字推断）。
3. **处理器**：读快照 → 把 `caller.signal` 传给模型 → 返回后 `await caller.beforeEffect()` → 按快照/版本提交；嵌套动作/场景用 `retainActionAuthority(caller, originReference, caller.beforeEffect)` 保留外层执行检查；空结果、超时、错误都不制造成功结果，输入保留。
4. **Host 装配**：第 44B 批删除旧 Alchemist 后全仓构建期插件例外已归零，内置与安装插件统一经 Plugin Runtime 注入 `services`（含 `services.model`，见下）。未配置时 `actions.connection_required`。插件不拿密钥、不依赖 `@prologue/sdk`。
   宿主自己运行的 Home 与项目 Runtime 插件（非沙箱、有 Home）共用这条模型/指令入口，不写第二层绑定：Manifest 声明 `model:invoke`（只列模型、问能不能用的声明只读的 `model:read`，它发不出请求），用 `context.services.model.complete(instructed(自己的指令, 数据), { selection?, system?, output?, timeout_ms?, max_output_tokens? })`。只在自己的、声明了 `model:invoke` 且 `scheduling: "concurrent"` 的动作处理器里能调，其余位置 `plugin.model_*` 拒绝；发出前、返回后宿主各问一次这次调用的 `beforeEffect()`，动作返回之后再调是 `actions.expired`；超时与最大输出 token 按所选模型的 `context_tokens` / `max_output_tokens` 动态派生（取消写死的 5K/12K `PLUGIN_MODEL_LIMITS` 硬上限，决定 70）；保存模型配置允许离线直存与无密钥本机 Ollama（不强制联网探活、不设 8 位密钥长度拦、不把 Key 死绑 `base_url.origin`）；指令是本插件自己的，没有目录条目时在 `PluginDefinition.instructions` 登记。写入前插件仍要自己 `await caller.beforeEffect()`，按读取时的版本提交。不向 Prologue 传调用编号。手册第 4 节有写法和错误码。
   宿主自己的代码需要执行引用、结构化结果、进度或用量时使用同一绑定的 `hostTextGeneration`（Host 侧函数，插件内不直接调；Runtime 插件用上一段的 `services.model.complete`，JSON 的业务校验留在插件），不要再组模型/凭据或轮询 Run。`structured` 显式指定 local/native 与可支持 schema，未知约束拒绝而不忽略；领域 parse 留在插件。仅需要 JSON 格式解码时 Host 使用 Agent Host 公开的 `decodePrologueJsonOutput`（SDK 所有），围栏容忍显式启用；插件消费 JSON 值并验证业务含义，不能各自复制 JSON/围栏解析。`onProgress` 只表示过程，不授权业务提交。完整用量保留 reported/estimated/unknown，未知不当零；未报实际模型不填请求模型。默认不自动纠正格式，允许额外调用必须有界且重新预算/授权。
   **给模型的结构化 schema 要不要封闭（第 113 批 W1-b）：** 平台的对象 schema 默认开放（不写 `additionalProperties: false`）。`structured` 用 `local` 模式时由宿主在本地校验，开放的对象照常可用，现有调用都是这一种。改用 `native` 模式时，OpenAI 兼容接口会带 `strict: true` 发出，供应商要求每个对象都封闭，所以那一处要自己把用到的对象写成封闭的，不能直接复用平台的开放 schema。
   `selection: { provider_id, model_id }` 指向 Home 已配置的模型，`availability(selection)` 查询同一个目标；不指定才用默认。明确选择不可用就拒绝，不换成别的供应商或环境模型。Runtime 在首次等待前复制选择，模型调用仍复用 Host 的配置/连接复核；不把地址或凭据给插件。

   Coding 的提交说明/接续摘要用 `CODING_INSTRUCTIONS` 登记，短草稿只传 `prompt` id 与独立 `material`（请求里没有 `instructions` 字段），Host 只从原 invocation 取插件身份并解析用户覆盖。调用走 `agent.draft-text`（宿主的动作，只给持有 `model:invoke` 的插件，经 `services.actions.invoke` 调；人、Agent、工作流、MCP 都够不到，PG-035）→ `model-draft.ts` → 共享 inference，无临时 Runtime/目录；Cognia 经 Home Runtime 的 `services.model` 复用同一个 Host 推理服务。模型目录使用 `configuredModelChoices` 的元数据检查，不能为发现而调用会解密的 health。Host Capability 的可选 signal 经 Plugin SDK 传到 invocation，只能取消自身调用；`beforeEffect` 仍需在派出与业务提交前复查，异步检查结束后也要检查取消和时限。
   - **提示词要登记，用户能看能改**：指令写在插件的 `src/prompts.ts`，用 `defineInstructionPrompt({ owner_id, prompt_id, version, title, purpose, used_by, body })` 声明，从包入口导出 `<插件>_INSTRUCTIONS`；其中 `used_by` 为 `PromptPlaceText[]`（每项写本插件词条 `{ key, args?, fallback? }` 或原文 `{ literal }`，按读者语言解析）；调用时传 `instructed(指令, 数据)`，端口类型写 `InstructedPrompt`／`ModelPromptInput`，不收裸字符串。指令只写要求，用户材料和本次参数放在数据里。
   - **判断服务（TypeSafe）写在代码里的固定题面同样登记**（不是“判断服务没有 Prompt”）。题面归谁，就走谁的那条路，两条都以 `tests/prompt-registration.test.ts` 为检查：
     - 插件自己的题面：在包里用 `defineInstructionPrompt` 声明，列进包导出的 `<插件>_INSTRUCTIONS`；插件把指令放进自己定义的 `instructions`，运行时登记；工作流经端口取有效正文，没有端口就用默认文字。
     - Host 自己的题面（不属于任何插件，如选区推荐的 `CONTEXTUAL_NEXT`、`CONTEXTUAL_SURFACE`）：在 `apps/local-host/src/agent-definitions/system-prompts.ts` 声明（默认文字放在调用它的包里），再加进 `apps/local-host/src/agent-definitions/builtin-instructions.ts` 的 `BUILTIN_INSTRUCTIONS`；owner 是新的 `system:<模块>` 时，还要在同一文件的 `SYSTEM_INSTRUCTION_SOURCES` 登记显示名，否则设置里它显示成一个名叫 `system:<模块>` 的插件。调用时经 `registeredInstructionBody` 取有效正文；缓存的判断结果用 `registeredInstructionRevision`（只读，不记使用）判断题面有没有被改过。
     - （决定 74 衔接：中央版本表与内容版本门禁已随 `113-2` GA［`#2392`］退役，`127-1` 以自动计算的默认正文哈希取代提示词 `version` 与 `WORDING_HISTORY`；仅在 `127-1` 落地前改现役受锁题面时，才按 `tests/prompt-registration.test.ts` 同步指纹。）没登记就直接调 `evaluateTypeSafe` 的 Host 文件仍会被登记测试拦下。
     - Host 自己的 AI 写法总表见 `docs/system/EXTENSION-POINTS.md` 第 3.4 节；登记后用户改了怎样在下一次判断生效，见手册 `docs/platform/PROLOGUE-AI.md`“判断服务（Jev）的固定题面也登记”一段。用户自己写的判断规则（Functions）题面是用户的数据，不在此列。
   - Host 适配器经 `resolveModelPrompt(home, prompt, 插件 id)` 取有效正文（用户在设置“提示词”里改过就用用户版，并记一次使用）；插件的 `*_INSTRUCTIONS` 放进自己定义的 `instructions`（`PluginDefinition.instructions`），插件运行时由 Host 登记，调用只能发送定义里带的指令（PG-051）。
   - 不经 Agent Host 的 Agent（如插件创作台）也一样：Prompt 登记在同一处，运行时经端口取有效正文，版本里写出 `+user.<修订号>`。
   - 生成插件先按可信调用上下文选择安装发布版或创作构建，再解析该版本已声明的 prompt；不能先查 Home 设置登记来选择默认正文。安装版应用现有用户覆盖，创作试运行验证构建正文。多项目登记按安装隔离，用户覆盖仍按 Home/owner/prompt 共享；卸载一个安装不能移除其他安装的登记。
5. **Agent 角色**（如需要）：Manifest `agent.roles[]` 的每个角色声明 `role_id`、`version`、`execution`（缺省 read-only）、`prompts`（按角色列出，读者角色不要拿到写者提示词）、`host_tools`，`agent.prompts` 声明提示词条目；提示词正文放在插件定义的 `agent_prompts`，Skill 正文放 `agent_skills`（给自己的 Agent）；给别的 Agent 的 Skill 声明在 Manifest `methods`、正文放 `PluginDefinition.methods`；插件运行时由 Host 的 `registerPluginAgentDefinitions` 登记，设置「Prompt 与 Character」里看得见（PG-051）；在 Prologue 上登记钩子一律 `forSession`。
   - For a personal or project Character, pass its stable selection to the Host. Resolve the current instructions and tools at every round start. Keep them for that round and recheck live ownership and membership before effects.
   - For a selected Character, the Host puts base and role instructions first and marks project, task and reply-language prompts with `position: "after_character"`. The adapter preserves order within each slot.
   - **材料附带已登记说明（`AgentTextMaterial.instruction_prompt_id`）**：Agent 轮次中若某份 `text_materials` 需要附带受「设置 › 提示词」用户覆盖与 `prompt_uses` 追踪的说明正文（如 `coding.auto-skill-catalog`），在 `AgentTextMaterial` 上填写平台通用的 `instruction_prompt_id`，由 `AgentHost.start()` 在调用插件的 `request.plugin_id` 命名空间内自动解析有效正文并记账，不在插件里硬编码提示词或绕过覆盖。
   - **角色版本跟着它实际拿到的工具走**（统筹 2026-10-19 裁定）：角色实际拿到的工具集变了就升这个角色的 `version`，经共用常量（现在是 `BUSINESS_HOST_TOOLS`）变的也算。改常量的同一个改动里，展开它的每个角色都升一版（现在是助理的 `assistant` 和 Todo 的 `organizer`），PR 里写出哪些角色多了或少了什么工具。例外：子代理角色（如 `assistant-delegated`）的版本与同名提示词绑定（`run-start.ts:456`），工具集变化由展开它的父角色升版本体现，子代理自身不单独升（统筹 2026-12-04 裁定）。冻结记录（`AgentRunView.frozen`）里有 `role_version` 也有 `host_tools`：版本不动、工具变了，按版本比前后两轮就以为角色没变，要逐项比工具列表才看得出来。
   - **补充输入处理（决定 70 裁撤冗余确认礼仪）**：中途补充消息直接汇入当前运行上下文由模型自然处理，运行时已没有单独的处理说明工具（`acknowledge-inputs` 随第 113 批换包删去）；事情做没做仍以真实工具回执与状态为准。
   - **`BUSINESS_HOST_TOOLS` 里有任务板的 `board-open`、`board-plan`、`board-revise` 与 `board-wait`**（前三个随第 113 批换包与任务板重构加入，`board-wait` 是 #661 加的）：展开常量的业务角色都能在本对话的任务板上领一格、加格、改格，并登记等外面的结果，等外面的结果只能用它的 App 登记的只读外部检查器（第 7 步「等外面的结果」和其后一段）；三个板工具做什么、拒绝什么写在上游工具说明里，用法只在 `horizontal/agent-host/prompts/taskboard.md` 一处。
   - **在插件里跑一个 Agent**（等它跑完再写）：Manifest 声明 `agent.roles` 与权限 `agent:run`；动作声明 `scheduling: "concurrent"`（或保留 job）；处理器里用 `context.services.agents.run`，只传角色、任务、标题、可选工作区 id 和至多十分钟的时限，返回最后一条 assistant 正文与会话/运行引用。原动作取消、停用、撤权、超时，或运行等人工交互（`awaiting-input`、`awaiting-review`）时，平台取消本次运行。例子 `plugins/native/schedule/src/runtime-wakeups.ts`，契约 `packages/contracts/src/platform/plugin-agents.ts`，手册第 4 节有细节。
6. **错误**：执行服务不可用用 `inferenceServiceUnavailableReason` 如实说明；派出前被宿主复核拒绝用 `isDispatchRefusal` 识别，说明「没有发出」而不是网络问题；供应商 HTTP 错误按状态给可操作提示；不要把 SDK 细节透给用户。
   - **页面上的「没有模型」状态**（只指原生插件的客户端脚本；生成插件没有 DOM，界面由宿主按合同渲染，不写这个）：显示过「没有模型」的页面在 `document` 上听 `molis-work:model-ready`（分栏窗格里的框架也收到），事件里重读一次是否有模型，不留着加载时的旧答案，否则页面和「模型已连接」的提示互相矛盾。去设置的链接是普通链接（`/settings/models`），平台照它所在的位置开回程、配好就带人回来，页面不为它单写返回逻辑；某一步被缺模型挡住、回来要接着做的，改用 `host.returns.go({ kind: "model" }, { draft_key, step })`，`arrived()` 接住重建后的结果，接着做之前用平台的「接着做」共用件（`renderResumePrompt`）问一句，合同见 `packages/contracts/src/platform/ui-returns.ts`，例子是 Coding 的 `plugins/native/coding/src/browser/main/returns.ts`；链接若放在模态 `<dialog>` 里，点击时先关掉对话框（设置盖在页面上，模态会压住它）。要在事件里重开对话框的页面，只有此刻自己真在屏幕上才开，要同时看有盒子和可见，写成 `root.getClientRects().length && getComputedStyle(root).visibility === 'visible'`（Jelly 的写法）：只看 `getClientRects().length` 不够，设置盖下面的页面是 `visibility: hidden`，盒子还在，`showModal()` 开在被藏起来的页面里会锁住整页（Jelly 的教训）。记着「去过设置」的标记，在第一次事件上就用掉（那一刻页面不在屏幕上也用掉），不留到以后：人没保存就走了、标记还留着，之后某次保存时页面恰好回到前台，对话框就在人没打算的时候弹出来。事件何时发、设置盖何时先关、怎样到框架和其他标签页，不在这里重复，见 `docs/platform/PROLOGUE-AI.md`「第一次配置」和 `packages/contracts/src/platform/dom-events.ts` 里 `molis-work:model-ready` 的登记条目。
7. **取消与恢复**：被取消/撤权/停用的调用不再写任何业务记录（处理器开始之前就被拒的，调用记录里只留一行「未执行」的诊断行，只记谁、什么动作、结果与错误码，不记内容）；长任务用持久记录 + `request_id` 幂等，重试不重复调模型。
   - **等待与接续**（会话的一步等回信、后台命令或别的会话那一步，`specs/prologue-adoption/spec.md` §4.6.10）：等待和接续归 SDK 的任务图，插件不存副本。合同在 `packages/contracts/src/services/agent-collaboration.ts`：读与控制是宿主登记的动作 `agent.collaboration.read`、`agent.collaboration.control`。等待结束、可以接着做时，宿主给拥有那个会话的安装发宿主事件 `host.agent.continuation.ready@1`（在 Manifest 的 `events.subscribes` 订阅，`onEvent` 里接）；激活时读一遍 `agent.collaboration.read` 补上停着时错过的。接续由插件起会话的下一轮来接（宿主按接续的请求键开跑，开跑前的复核照旧）；开跑被拒（撤权、取消、停用）时不留言、不动接续，留给之后的 activation。写法看 `plugins/native/coding/src/wake-loop.ts`。
   - **等外面的结果**（一步等作业跑完、结果文件写好）：角色的 `host_tools` 带 `board-wait`，提示词教模型登记 `{ kind: "external", checker, params }`。通用检查器是宿主提供的两个：`molis.action-query@1`（只读查询动作的状态，要在这一轮的 `action_tools` 里，`params.tool` 写模型看到的动作工具名）和 `molis.file-present@1`（授权目录里的相对路径与完成标记）。要判断好坏的条件不能这样等：判断是命令，会被拒；声明了 `model:invoke` 的查询也会被拒（每看一次就调一次模型）。规则见 `docs/system/SECURITY-INVARIANTS.md` S-27，提示词的写法看 `plugins/native/coding/src/roles.ts` 的 `coding-background`。

接入本人操作的等待使用 `molis.connector-setup@1`，参数仅 `{ authorization_id }`，来自本会话的 `connectors.setup.prepare`。Host 在登记与每次读取前后检查请求的原会话、用户、项目及当前助理查询权限；重启后只恢复这项窄读取，不恢复通用动作或文件授权。检查只证明请求和连接状态，等待满足后还须按最新任务调用真实业务能力。App-tools 业务角色使用同一个 SDK 持久等待，只允许其 App 登记的只读外部检查器；命令、信封、节点及待答问题条件不向此模式开放。无绑定、其他会话与已撤权检查均拒绝。真实 SDK 与本机协议替身已验证等待、最新请求、单次接续及重启，真实模型和服务账号的验收仍见 `specs/assistant-service-connections/spec.md` §11。
8. **文档**：新能力写进对应插件 spec；改了本清单涉及的契约，同一任务更新手册与本 Skill；改了手册第 14 节点名的代码，同一改动更新那一行。

装配 Node Runtime 时从创建起保留 `createPrologueNodeAdapter` 的初始化句柄；初始化拒绝后的资源清理仍经该句柄的 `close()` 显式重试，全部成功才归还存储所有权。调用合同和 Host 接法见 [Agent Host README](../../horizontal/agent-host/README.md)。

## 交互：问人、建议一步、引用对象

AI 要人补信息、确认一步或挑一个对象时，用下面四条共用的路（`specs/ai-interaction-experience`）。不在回复正文里列选项让人照着打字，不自己画卡，也不另存一份等待状态：等待归 Runtime，卡归宿主，规则在插件 SDK。面向用户的卡面文字（`why`、`note`、操作卡标题及工具失败说明）遵循 [文字与外观](../molis-plugin-dev/text-and-appearance.md#怎么写界面文案)：假定用户无 AI 背景，一句话用人话说清要决定什么与回答后的影响，不暴露内部字段名、错误枚举或「宿主 / 投影 / 回执 / 上下文 / Runtime」等机制词。

- **Agent 中途问人（问卷）**：角色的 `host_tools` 带 `ask-user`。模型能用的题型是 `hostQuestionTypes()`（选择、文字、数字、日期、日期时间、对象引用，即每个画问题的界面都画得出的那几种），一张卡可以混着问。Run 停在 `awaiting_input`；宿主用 `agentQuestionHtml`（`apps/local-host/src/agent-question-card.ts`）把每个等待中的问题画成同一张卡，作为 `html` 放进助理与 Coding 的视图。页面插入它，由共享客户端读回字段，插件 SDK 的 `questionAnswer` 把字段变成回答，经 Run 的控制动作交回（Coding 是 `coding.runs.control`，版本以动作目录里的为准）。Runtime 按它保存的题逐题检查：有一题不合格就整份退回 `agent.answer_invalid`，`problems` 经 `questionErrors` 变成各字段旁的一行（带界限与单位），问题保持打开，模型什么都没听到；改对再交，原 Run 接着做。
- **对象引用**：一类对象能被问到，要它先能被搜到：插件为这个种类写对象读取器，并在条目列出动作（`defineSearchEntriesAction`）里列出这个种类和给人看的名字，写法见 [`molis-plugin-dev` 的 search.md](../molis-plugin-dev/search.md)。两样都在同一个 Manifest 里，这个种类就是能问的。宿主由此算出 `hostReferenceKinds()`，经 Prologue 的 `askUserReferenceKinds` 交给模型；模型问清单外的种类，给人看之前就被退回。卡上不列候选，人打字时才按这一题的种类调 `search.references`。交给 Run 之前，宿主以会话主人的身份向对象的主人重读每个选中的对象，用主人此刻的标题，页面写的标题不用；读不到的那一题退回 `reference-unavailable`（安全不变量 S-26）。现在只算内置插件的种类（BL-152）。
- **建议一步（操作卡）**：一轮有冻结的 `action_tools` 时，角色的 `host_tools` 带 `suggest-action`，模型就多一个只能点名这一轮动作的建议工具。建议原样记进 `AgentRunView.offers`，什么都不执行。落成卡、执行、失效的规则在插件 SDK（`draftActionCard`、`runActionCard`、`sweepActionCard`），卡由调用方按 Run 的主人存（助理在 `apps/local-host/src/assistant/assistant-offers.ts`，Coding 在 `plugins/native/coding/src/action-cards.ts`），执行只经 `agent.offers.run`（S-29）。人不点就不执行；对象改了版、时刻过了或动作不再提供，卡就失效而不是照旧执行。
- **不跑 Agent 的动作先问（单次接续）**：动作发现信息不够时，返回 `{ status: "needs_input", interaction }`（contracts 的 `InteractionRequestResult`）而不是猜一个结果，并自己留着问过的题。宿主在 Runtime 插件的路由上把它画成同一张卡（`apps/local-host/src/plugin-interaction-answer.ts`），人答完，页面带着回答再调一次。插件用 SDK 的 `questionSetFlaw` 检查要问的题、`questionProblems` 检查回答，这和 Runtime 是同一套规则（`tests/question-rules-consistency.test.ts`）；退回时把问题放进错误的 `details.problems`，宿主补上各字段那一行。现在只问选择题。

三个例子各有用例，照着写：

| 例子 | 走的路 | 用例 |
| --- | --- | --- |
| 助理「帮我约一个下周的复盘会」：一张卡问开会时间、时长（分钟）和关联的 Goal；时长填 240 只在那一题报「不能超过 120 分钟」，改对后原 Run 接着做 | 问卷 + 对象引用 | `tests/interaction-examples.test.ts`；浏览器里的同一条路：`tests/assistant-typed-questions.e2e.test.ts` |
| 助理建议「改到周五」：对话里的卡，点了才执行，对象变了就失效 | 操作卡 | `tests/action-cards.test.ts`、`tests/agent-host-offers.test.ts`。输入框旁的同排按钮归情境线，还没做 |
| Form「AI 生成题目」缺受众与题量：先问几道选择题，答完接着生成 | 单次接续 | `plugins/native/form/src/drafting.ts`，用例 `tests/form-draft-questions.test.ts`、`tests/plugin-interaction-answer.test.ts` |

改了这四条中的任何一条，跑 `node scripts/run-tests.mjs tests/interaction-examples.test.ts tests/agent-question-types.test.ts tests/agent-reference-questions.test.ts tests/action-cards.test.ts tests/form-draft-questions.test.ts tests/security-invariants-object-references.test.ts`。

Host 解析 MCP 账号时可交出可信的同步 `assertCurrent`（接入 `UnifiedPermissionService` 的手动撤权监听 `C-09`），不序列化进 SDK 配置。Agent 库让同一闭包覆盖凭据桥的等待、连接/刷新、工具调用后续配置和工作区读取、调用者等待、实际 SDK 网络派发及结果交付；用户手动撤权或移除来源后，失效前已发出的外部请求不回滚，但晚到正文不交付且不通知 succeeded（而兼容升级、增可选参数或重启绝不静默作废已授予的长期 MCP 权限）。回归：`tests/connector-mcp.test.ts` 的「RAC2885 Agent source withdrawal after validate」「RAC2885 Agent source withdrawal during an actual in-flight tool」。

## 验证与验收

- `node scripts/run-tests.mjs tests/action-model-scheduling.test.ts`（等模型的动作必须并发，例外要写理由）。
- `node scripts/run-tests.mjs tests/plugin-model-service.test.ts`（Runtime 插件的 `services.model`：只在声明过的并发动作里、动作返回后被拒、取消与停用时不交结果、走宿主自己的文字模型路径）。
- `node scripts/run-tests.mjs tests/prompt-registration.test.ts`（定义的指令必须已登记、插件端口不收裸字符串；对 `apps/local-host/src`、`modules/*/src`、`horizontal/*/src`、`plugins/native/*/src` 实行逐调用点 TS AST 门禁，覆盖低层推理入口与 `services.model.complete` 等模型调用，仅 `LOW_LEVEL_MODEL_CALL_ALLOWLIST` 中的底层传输与连通性探针豁免）。
- 仿 `tests/action-before-effect.test.ts` 覆盖「等模型时撤权 / 停用 / 取消」不写入且可恢复。
- 模型替身放在生产接缝：`new MolisWorkLocalHost({ homeDirectory, completeText })` 或 `bindPrologueInference(home, client)`；不要 mock 全局 `fetch`。
- 改了 `horizontal/agent-host`：跑 `tests/agent-*.test.ts` 与 `tests/prologue-*.test.ts`；动到真实 SDK 路径时用本机替身模型服务跑一次（见 `tests/agent-budget-prologue.test.ts`）。
- 改了插件的 Agent 角色或 `services.agents.run` 的用法：跑该插件自己的 Agent 用例；平台回归用 `tests/security-invariants-plugin-agents.test.ts`。
- 真实模型实测用用户配置的 MiniMax（anthropic-messages）；图片、TypeSafe 需要各自服务，做不到就写「未验证」。
- 改了提示词或方法：先征得用户同意，在隔离 Home 里对同一批真实任务改前改后各跑几次，按手册 16.3 的格式记进 spec 或 PR；旧创作台 `studio:replay` 已随 `113-5` 波 2 删旧 DSL 退役，改由 Isolated Test Sandbox 冒烟测试接替。
- 界面有变：浏览器里把主路径点一遍（加载、成功、失败、取消、未配置模型）。
- 交付时分清：源码审查、替身、真实 SDK、真实模型、产品实操、用户验收。

执行结果驱动通知时，从 Agent Host 的 Run 投影或 Prologue Effect/dispatch 回执读取真实结果；批准不等于执行成功，reconcile-required/unknown 也不是成功。Coding/Git 的刷新通知不重试模型或副作用，SDK 重启恢复历史回执时不重新发布“新执行”。订阅使用当前插件 activation 的独立身份，等待后复查，停止时释放。


Shelf（第 44B 批起收归纯平台部件 `system.shelf`）的自动 recipe 是共享 Prologue 消费者：固定指令登记在 `modules/shelf/src/surface/prompts.ts`，模型选择与人工终端 engine 分离。调模型的 Action 声明 `model:invoke` 和 metered；本机提取是另一个不要模型、成本 none 的 Action，两条路不合成一个能走两边的入口（Shelf 的 `shelf.jobs.generate` 与 `shelf.jobs.extract` 就这样分，它们的权限、成本和调用链以 `docs/platform/PROLOGUE-AI.md` §11 为准，这里不复述）。保留完整执行回执的 reported/estimated/unknown，JSON 解码读取 SDK 的 ok/value，领域约束再校验。材料部分覆盖进入最终结果说明；最终业务提交仍复查原调用、材料 hash 和可信 Host 返回的模型配置校验，不让最后一次 await 留出失效结果写入窗口。

评论内显式召唤个人助理时，复用宿主的原线程回复服务和同一个 Prologue，不新建第二个执行引擎。插件拥有消息与锚点，并声明用户专属的线程上下文查询与回复命令；宿主冻结该轮目标、材料和受限角色，最终回复从可信调用上下文交给所有者。普通评论不启动模型。模型完成而投递失败时只重投递；停止、撤权或原注册实例变化后拒绝迟到写入。后台使用 dispatcher 在原处理器存活时保留的授权检查，不保存已经结束的 beforeEffect。重启后的投递由新的显式请求恢复，不自动再调模型。实现入口为 `apps/local-host/src/assistant/assistant-threads.ts`，协议与验证边界见 [统一规格](../../specs/archive/pages-assistant-surfaces/spec.md)。

评论入口明确带入未保存正文时，使用 `AssistantThreadDraft` 随该轮发起请求交给 owner 校验版本；只存入该轮材料并标出草稿，不替用户保存正文。默认仍等待保存，未持久化的新锚点必须先保存。

### 补充输入的作者边界

`agent.inputs.send` / `coding.runs.control` 的业务输入不收 `original`，自报 `source: person` 不授予本人身份。本人 HTTP 发送由 Host 以 `use: supplement` 证明绑定当前安装、动作与 `send.<input_id>`；附材料或选区只改变外层模型 text，raw 原话沿同一 SDK 输入记录保存，不能拆标记推断。无证明的 Action 输入按 Host 处理；初始原件证明与补充证明不能互换。

普通文字材料只带 `material_id/title/text`；只有实际固定引用才带完整 `source_artifact_id/source_version`。前者 data 头用 `{title, material_id}`，后者保留 `{title, artifact_id, version}`；正文逐字保留，头与正文合计至多 20,000 UTF-16 units，非法或半份来源派发前拒绝。冻结记录只保留实际提供的来源，不用 Work、Session、Question 或实时 Page 标识占位。

初始原件与接续通过正式 `agent.run.start@1` 输入；`agent.session.read@1`、`agent.run.read@1`、`agent.run.wait@1` 保留 canonical 原件，读取三口包含原 Run 分类快照。字段只表达草稿与来源引用，不能带 project/plugin/install/actor 或冻结角色。Host 校验原件证明，`readRun`、`readSession.latest_run` 与 `waitRun.view` 保留 canonical 原件（第 113 批起同步去除多余的动作版本后缀锁、运行期 `output_schema` 与 `additionalProperties: false` 硬锁，保留可信身份与原件证明底线）。助理通用执行方的补充经所选插件唯一 UUID 对应的 `run.control` Action 转交证明，不把协议角色本身当作本人授权。

续聊时 caller task 与本人原话是两件事。AgentHost 沿 SDK493 `readOpening` 核同 Session/Run 的唯一启动事实；raw 历史照读，缺失/歧义明确拒绝，不换 digest 或新 Session 绕过。子任务模型材料只用 `continuation_task` 的 available 精确正文，raw `task` 只查看；history-projected 通过现 Run notice 告知遗漏。进程内 beforeDispatch 可返回同次同步收紧闭包，组合时必须保留原 caller/Character/父 guard/MCP 来源，交给 Node 的最后 transport fence；不能把 await 回调完成当作以后等待仍获授权，也不能用启动 invocation 代替背景权限。

Standalone plugin questionnaires honor the owner’s declared maximum text length or reference count. The native Prologue runner applies the constraints of its own questionnaire interface. For context actions, read every selected fragment and retain the person’s full original text in the local draft. Model input screening and origin checks apply at the model boundary.

Explicitly selected skills have no shared count ceiling. Resolve all unique selections under the round’s authority. The separate automatic-selection rule applies to choices made by the model.

When looking up explicit memories, consume `list-memories` as a page of complete entries. Pass `next_cursor` back as `cursor` if more entries are needed.

Delegation passes the complete list of requirements to the work. Delivery reports include every check and evidence reference. The Host supplies the delegated object and verifies the exact delivered version.

A plugin owns its per-request material and output budgets. Direct text inference forwards the full prompt and system message to the selected model. Use its context window for output sizing and preserve the complete response.
