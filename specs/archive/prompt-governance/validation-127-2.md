# 127-2 验证与交接

以[交付行](../../post-anticorruption-roadmap/reference/batches/127.md#batch-127-item-2)、[需求](spec.md)和[已落地合同](contract-127-1.md)为准。这里只记录实施边界与证据。

## 主线交付与验收

[实施 PR #3135](https://github.com/molis-ai/molis-work/pull/3135) 将 2a、2b 各插件和 2c 一起合入 [main 的 `7861789f2b`](https://github.com/molis-ai/molis-work/commit/7861789f2b0d58b82fb8edae397f64ac3dbbf5de)。主线文件树与受检提交 `d917ed2086` 相同。[PR CI](https://github.com/molis-ai/molis-work/actions/runs/49167550275)、[Full 的 14 个分片及 Sync Worker](https://github.com/molis-ai/molis-work/actions/runs/49167566663)和[合并队列](https://github.com/molis-ai/molis-work/actions/runs/49198342071)通过。Full 中 `coding-changeset-http` 首次超时，重试通过。两份真模型测试整份跳过。

本地补测中，macOS 的 `security-invariants-computer-gesture` 仍有一处回车事件换行比较失败。原生输入实现与该断言相对合入前的主线均未改动。真实电脑操控、模型自主选择策略的效果和一骏试用见[验收记录](../../backlog/BL-b127-2-acceptance.md)。

## 开工对账

- 复查点 `dc81bfbf43`（#3064），首轮同步到 `737275347d`，后续复查以 `e613075dfe`（#3179）为准。#3131 只合入认领文字。#3135 从认领草稿接续为实现 PR。按 2026-12-13 本次授权，分开开发和验证后合成一批送测，保留每个插件的证据。此例外只适用于本次交付。开放草稿不解除依赖。未动主检出、真实 Home、vendor、上游与 CI 配置。
- #3064 已有 `horizontal/prompts` 登记、正文指纹、改写与权限、Manifest 声明和语言策略。逐次核对实际消费，继续沿用同一套改写和登记。#2951 已承接第一个 Prompt 保存限制，项目上手长笔记已有 113 A2-b 的保留与重试路径。
- 平台按决定 86 走 Mode L。2a 管 Skill 文件到轮次、角色正文、工作策略和语言。2c 管余下模型文字、组合、用量与登记校验。#3111 与并行 127-4 的界面改动保留，平台不承担全站界面治理。#3119 的 Pages 和讨论修复照保留。
- 2b 按单插件分别开发、核验。111-1 已合入 #3062、#3075、#3092。91-0c 已合入 #3152。按上面的前置复核，Pages、Feed 与 Inbox 文稿入口已解除前置，仍逐个核验。91-4 未见已接手 Coding 剩余提示词的交付，归 2b(Coding)。2a 改到这些插件仅为统一方法合同和点名的正文。旧建插件设计师已退役，现役入口在 plugin-studio 的 builder 与 reviewer。Goals 只走划选步骤建议。
- 2a、2c 合入后，下游对本批核心的等待已解除。91-2、62-1A 的其他前置仍有效。没有用登记测试代替请求、行为或本人验收。

## 2a 交接

在最初的 2a 盘点中，`builtinRegistrations()` 给出 35 项，实际内置定义（含 Shelf）给出 56 项，按主人和 ID 合计 91 个键。21 个定义中有 14 个带 Prompt。数字是此次运行观察值，后续新增、退役会变化。按 127-1 之前的原文和决定复核了 Coding 的工具与恢复、Todo 的拆分与不确定项、建插件的交付合同及两种工作角色的职责。划选问句与 kernel 中重复的默认文字一起在 2c 处理。

- `plugins/content` 的规划包与设计包实际打出了 37 和 5 份英文文件，另有 4 份按需读的资料。`contentDraftFromFolder → skillFromFolder → parsePluginManifest → readPackagedSkills → SkillCatalog → agent round` 只保留一份原稿。模型目录读声明，界面读语言包。Coding 的四个方法及原生方法走同一英文正文约定。第三方与本人原稿不翻译。
- 原 70-10 移至后续 [130-1](../../post-anticorruption-roadmap/reference/batches/130.md#batch-130-item-1)，排期暂停。交接的[文件头表](../../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter)逐键对应 `packages/plugin-sdk/src/skill-frontmatter.ts`。62-0 仍负责上游窗口 B 的 YAML、内联与事件。公开 API 变更包括移除多语正文接口、`skills.catalog.list` 的 `view`、`agent.work_policies` 和正文展示函数。按[包边界规范](../../../docs/system/PACKAGE-BOUNDARIES.md)第 113 批已退役 API 快照。
- 两边从 `system:agent-host/work.*` 按独立键读取五段策略。每次角色组装使用生效版，子任务在自己的 Dynamic 尾部请求回复语言。等待规则只在 `system:agent-host/taskboard`。没有给任何角色增加 board-wait 权限，也没有改 SDK 唤醒调度。
- BL-1002 的保存与模型预算分开。保留 UTF-8、单文件与包体物理限制，撤权和空白拒绝仍生效。模型放不下的角色、方法与指导通过本会话 `read-role-prompt` 读原文，按实际观察预算分段。目录中自主挑选技能仍受 D-15 当轮预算约束，超额明确返回 `over_limit`，用户点名不扣这笔额度。

### 本地证据

在隔离 Home 中用 Node 24.15.0、pnpm 11.9.0 定向构建，再用 `node --import tsx --test tests/<文件>.test.ts`。下列结论仅覆盖相应路径。

- `system-skill-packs`、`design-accessibility-pack`、`security-invariants-bundled-packages`、`skill-pack-declarations` 对照实际目录、打包文件、三语展示与原稿，实读已装包的资源，拒绝译文副本、缺失和被修改文件。
- `security-invariants-skill-authoring` 及 ownership、`security-invariants-skill-import`、`skill-catalog-actions`、`skill-catalog-runtime`、`skill-workshop`、`plugin-methods-runtime` 覆盖作者与导入、安装和停用。长原稿读回包括 CRLF、占位符和最后一个字符。`context-onboarding` 的长笔记用例验证失败后暂存原文、重试及提案读到末句。
- `agent-definitions`、`characters-prologue`、`agent-host-skill-reads` 验证超长改写、项目指导、技能和组合指令在 SDK 请求和工具续轮中的末句。`agent-prompt-layers`、`prologue-static-prefix`、`prologue-subagent-conversation`、`assistant-methods` 验证组装、子任务和后续读取。
- `work-policies` 的真实 SDK 使用本地回环端点。两种角色共 26 次请求，覆盖三种语言、每段改写与恢复、工具一致及静态前缀。此项只证明发送内容。真模型行为、真实环境和一骏本人验收单列。

## 2c 从入口到请求

开发时先查维护正文的模块。用 `tests/prompt-registration.test.ts` 的来源检查对照 `builtinRegistrations()`、插件 Manifest、打包产物与隔离 Home 的 `inForce`。再在对应测试捕获实际发到回环端点的请求。一次模型调用里看见目录、工具、正文和引用的时间可能不同。

| 要查的事 | 从哪里追 | 复验入口（`tests/*.test.ts`） |
| --- | --- | --- |
| 助理和 Coding 组装 | 角色登记与 `composePrompt` → `AgentHost` → `prologue-run.ts`。指令在静态前缀，轮次事实单独交付。`follow` 在 Dynamic 尾部注入一次，`none` 不注入 | `agent-prompt-layers`、`reply-language`、`work-policies`、`prologue-compaction` |
| 续跑、拒绝、撤权、检查点 | `assistant-continuations.ts` 产生等待结果，`assistant-inputs.ts` 依事件来源选 `system:agent-host/continuation-resume`。宿主反馈由 `steerNotice` 关联原轮次。拒绝内置 SDK 操作且无附言时由原工具结束审批，避免给失效轮次重复发送 | `assistant-continuation-control`、`prologue-checkpoints`、`prologue-review-feedback`、`security-invariants-surface-round`、`side-panel-assistant-surface` |
| 动作目录与电脑操作 | 由提供者声明模型描述，宿主按提供者和动作编号给 SDK。初始目录仅合并提供者、动作后果和直接执行条件都相同的条目。同名发现保留作者的身份资料。观察与执行用 AX role 和真实名称 | `assistant-business-gateway`、`system-search-assistant`、`prologue-tool-declaration`、`computer-use-act-loop`、`computer-use-reliability` |
| 上手、项目指导、划选、建议 | `projectGuidancePromptPrefix` 只登记 `system:projects/project-guidance` 外壳，原文按项目单独管理。`packages/kernel/src/contextual.ts` 维护 `system:contextual` 下的选择规则，原文经资料通道。建议缓存使用生效正文 | `context-onboarding`、`project-guidance-characters`、`contextual-directory-isolation`、`contextual-interaction`、`sessions-workbench`、`sessions-service` |
| 插件单次调用 | 插件的 `prompts/<id>.md` 与 Manifest → `createPluginModelClient` → 宿主登记、组合和模型通道。可在 `src/prompts.ts` 写声明。用户任务放 `data`，证据放 `materials`。本地保存失败后如需复用原答，复核原调用并在新动作写前重新检查权限 | `generated-plugin-prompts`、`plugin-model-retry`、`prompt-register`、`shelf-ai-host` |
| 权限和计数 | `horizontal/prompts/src/register.ts` 按所有者、ID 和当前实例取正文。`horizontal/agent-host/src/model-dispatch.ts` 在发送边界记账。用 `PromptRegister.uses(key)` 对应 `prompt_calls` 的 `caller`、`call_id`、`hash`、`user_revision` 和时间，核对同一次逻辑调用的组合与实际读取，无需把原文写入日志 | `prompt-use-dispatch`、`agent-start-authority`、`security-invariants-protected-prompts`、`security-invariants-prompt-commands` |

- 选中文字时，工作台先用稳定键和原文请求 `contextual.next`，显示阶段按候选键取词。`tests/contextual-selection.e2e.test.ts` 在隔离浏览器从编辑器真实选中词语，经本地 SDK 回环到推荐高亮，检查改写三语共用、恢复和预览零写入。
- Shelf 通过 `modules/shelf/src/surface/ai.ts` 将共享前言、合成规则和所选篇幅分开。两个合成选项保留独立改写，翻译目标仍为英、中、日、韩。`shelf-ai-host` 逐项核对前言、篇幅与生效版本。原文引用、结构化提取、脱敏、格式转换和指定目标的翻译均按具体合同使用 `none`。有用户可读内容的结构化回答仍可使用 `follow`。
- 组装预算统一使用回复语言模板预留位置，最终请求再按实发文本校验窗口。`prologue-inference-native` 用接近边界的长正文核对三语是否一致选择按需读取。`prologue-subagent-conversation`、`coding-composer-materials` 验证子任务和补充原件。改写超过预算不丢字，若固定指令、最小读页与输出保留合计仍超窗，明确失败。
- 声明的默认判断保留原生 TypeSafe 的问题和选项。宿主用声明者与规则键给 `state` 标来源，在同次实际派发登记资料提示。个人自建规则按本人原文和原生输入调用。`tests/agent-definitions.test.ts` 和 `tests/typesafe-inference-port.test.ts` 同验两条路径。

### 核对口径

- 本地集成检出 `0b50dcbe09` 的清单含 45 个打包集成 Manifest、21 个运行定义（含 Shelf）。登记后逐键取回 319 段宿主正文、58 段插件声明正文和 2 段场景规则，共 379 个键，含 291 个内部键、88 个可改写键。14 个运行定义声明了 Prompt，另有 9 个原生方法。清单含 639 个动作，其中 428 个声明对 Agent 开放。数字只说明这一版实际装载范围，不能代替请求或权限测试。
- `tests/prompt-registration.test.ts` 把待迁调用、退役来源和低层适配点分开核对。2c 作为单独交付仍保留未叠加插件的逐调用记录。各插件移除本插件的记录，合在一起时只保留仍有旧调用的行。`src/prompts.ts`、插件名称或某个目录本身都不能作为豁免理由。
- 决定 84 R-03 仍覆盖助理与 Coding 的 `ending-review`（62-4A）、Schedule 旧角色和唤醒入口（125-4）、记忆旧匹配（116-2）、角色原生执行（117-10）、`coding.history-summary`（115-2A）、`onboarding.notes` 和 `onboarding.proposal`（118-2）、`shelf.shortcut`（119-3）。消失的资产不保留占位。当前压缩协议留给 62-1A 更换。Shelf 配方和场景方法转 Skill 归 127-3。
- `work-policies`、`assistant-business-gateway`、`coding-step-claims` 和 `prologue-work-waits` 分别覆盖真实发送、讨论后授权与纠偏、父子交接和等待。脚本预设模型下一步，能检查权限、轮次、反馈和实际副作用。真模型会不会独立作出相同选择、一骏本人体验是否认可，需要分别验收。

### 复查范围和局限

- 远端 [Full suite](https://github.com/molis-ai/molis-work/actions/runs/49137148787) 使用 `0b50dcbe09`。PR 的差异和检查按对应提交单独判断。该集成版本地 `pnpm t1` 完成构建，受影响测试预计 402 分钟，超过本地 30 分钟限制，未启动。另跑的健康、边界、静态检查与敏感信息扫描通过。没有在本地启动全套 T2。
- 在 `00fbe6573c`，包含上游知识卡片修复的 47 份定向测试共 753 项通过。之后修改了 Pages 的错误呈现和相关测试。在 `0b50dcbe09`，6 份定向测试的 87 项、Inbox 恢复、Workflows、PPT 和 Dataset 四份浏览器测试的 7 项通过。角色策略、权限、长输入等其余证据保留各自的受检版本，不能相加充当单次全量。
- 另用隔离 Home 的临时观察器，在正式记账之后读取登记键、正文版本和调用编号摘要。按各版通过的测试与交接版默认正文指纹核对，379 个键中 294 个采到样本，40 个采到改写。另 84 个工具分支和 `coding-ending-review` 没有本轮匹配样本。它们的声明、组合点和运行时记账仍可追溯。样本含隔离替身和本地 SDK 回环。没有用假调用补齐计数。
- 本人输入、材料和诊断字符不用于推断按钮选择。Inbox 的 `compose`、`verify` 和 Pages 的 `synthesize` 只用于未编辑的预填。输入过文字后保存原文，恢复时沿用该要求。真人使用、真实电脑控制和付费模型效果需另验。

### #3135 首轮远端回归后的复查

- [PR CI](https://github.com/molis-ai/molis-work/actions/runs/49137648015) 与 [Full](https://github.com/molis-ai/molis-work/actions/runs/49137148787) 首轮都失败。Full 的 14 个分片里 9 个报错，跨两次检查去重后共 17 份失败或超时。当前草稿的修正复验以新提交的日志为准，首轮结果保留。
- 从合同包所有公开入口装载了 291 个动作。`action-catalog-wording` 同时检查仅本人或插件能用的动作，并实际从三语宿主读取目录、解析能力库、比对 SDK 的注册与权限。`agent.delegations.prepare` 可供模型查看候选。保存、收窄、撤销、核对停止结果和调整权限方式仍限本人。场景只有草稿读取与保存给模型。`blueprints.packs.save` 是公开的个人场景包约定，当前场景服务尚未绑定，不能据声明认定它已执行。见 `blueprint-adoption-contract` 和 `blueprint-adoption-service`。
- 工具标题和说明分开核验。按提供者和动作精确取展示词条，切成英文或日文后仍能用中文操作名搜索。同一项目宿主在三种界面下给 SDK 的 612 个目录工具相同，个人空间为 142 个。建议工具仅在角色获准时另加，宿主的写后检查不向模型展示。显示用对象种类、原对象名称、界面反馈与本人自写内容不作批量替换。
- 网站访问被明确禁止时，驱动以 `actions.forbidden` 拒绝。宿主把登记的 `system:computer/surface.denied` 和 `EFFECT_NOT_AUTHORIZED` 交给模型，被禁页面不被读取。驱动结果未知和部分执行仍按各自的核对路径处理。`work-policies` 还核对拒绝说明确实随请求发出并计一次，驱动诊断没有进入模型。加入这条后本地复查共 380 个登记键，前文的 379 为首轮检出。
- 恢复、角色、压缩、图片和失败记账测试改用真实声明与材料结构。Coding 的 HTTP 测试从四份方法文件核对重启后的节选，夹具关闭本次扩展进程和数据库。PPT 的排序键留在内部，收件箱使用公共输入框自适应。`workbench-language`、`visual-compare`、`inbox-pages-recovery` 和 `ppt-outline` 在隔离测试浏览器合计 19 项通过。
- 修正后 `pnpm t1` 构建通过。受影响测试 1,458 份预计 403 分钟，在本地启动前由时长限制拒绝。健康、依赖边界、lint、敏感信息检查另跑通过。未在本地启动 Full，未改变验证规则。

### 外部工具和工作权限预览

- 外部客户端有独立的动作目录。`mcp-server.ts` 取得当前客户端的可见动作和授权，`assembleMcpCatalog` 再按提供者与动作过滤，`actionMcpToolDefinition` 编码模型可读的说明和参数。插件创作台的发送和控制可以出现在获准的外部客户端，普通助理自身无权发起这两项操作。删除草稿、修改标准和代答问题的限制保留。复验 `action-catalog-wording`、`mcp-action-catalog` 和 `security-invariants-plugin-studio-sandbox`。目录测试用内存中的逐项授权覆盖所有候选，也验证未授权清单不包含动作。
- `agent.delegations.prepare` 经宿主原有权限服务、当前执行会话和目标主人核对。`assistant-delegation-candidates.ts` 先生成同一份权限候选和摘要依据，再分别输出。助理收到动作说明、稳定的提供者身份、可选操作、对象原名和不可用原因。本人看到对应语言的标题、原因和通过检查的完整参数。候选只是预览。`action-catalog-wording` 用三语和同一份 Pages 文档、Todo 参数核验摘要一致、模型拿不到完整参数、权限与原文不变。`authorization-settings.e2e` 另验实际确认、收窄和撤销。
- `coding-work-executor` 在历史摘要前插入另一个会话，要求回环模型只能对当前请求实际提供的资料编号发起读取。其他会话即使也有同名工具也不能消耗读页请求。复验原始长文、围栏内材料和目标的末句，核对读取前后记账、未通过校验不计费与重启后原文。
- 配置动作还会从场景声明生成。`sceneConfigurationActions` 给动作使用稳定的场景 ID 和英文操作名，宿主在登记时绑定平台词条，`resolveActionLibraryWords` 从同一份插件声明和语言包读取配置动作及默认规则的名称和说明。首页、Feed 与收件箱现有的三个场景各生成三项。`action-catalog-wording` 从装载声明反查实际动作，避免遗漏整个启动失败的插件。`scene-only-mcp` 覆盖作者改场景名不改变动作说明和权限，`functions-scene-configuration` 验实际读写、停用和并发版本。能力库切换语言后可按动作 ID 搜索，原中文授权标题在英语和日语下仍可搜索。

- `1a4a24dd6f` 的 [CI](https://github.com/molis-ai/molis-work/actions/runs/49144896276) 通过。[Full 第 8 片](https://github.com/molis-ai/molis-work/actions/runs/49144888441/job/151179552976) 报 5 份超时，其他 13 片通过。搜索撤权、打包隔离、写前校验、工作流交接和连接恢复按文件复验。不得把复验结果回填为该次 Full 通过。

### 与 129-1 同步后的核对

- 合并主线后，完整能力目录一度超过 SDK 单次可见预算。`issue-assistant` 的请求只剩动作名，缺了创建说明。现在 `find-capabilities` 按本轮 `observationBytes` 形成完整 JSON 页，游标按原次序继续。单项超出时走本轮正文读取器，每次读取复核登记、实例、授权和内容。`action-catalog-wording` 核对所有页、单条超长末句、移除后拒绝续读和下一项。没有按关键词筛选、替换提供方或设置条数上限。
- 平台服务给工作流编辑器、模型调用方与其他身份的拒绝保留原结构。官方插件和 Shelf 在登记动作时按调用方转换模型连接提示，服务本身不添加通用显示键。`workflows-delegation`、`external-mcp-actions`、`git-host-actions`、`home-plugin-model-lifecycle`、`plugin-model-service` 和 `security-invariants-plugin-model-progress` 复核原拒绝与副作用。

- 主线 `521d2322d2` 将集成插件并入打包目录。`projectRuntimeDeclarations()` 读取实际清单，测试按包加载登记，按 UUID 找到唯一工厂，并核对定义、打包 Manifest 和正文。此次有 65 个项目插件，其中 20 个有工作台界面，另核验宿主直接装配的 Shelf。数量只作这次盘点记录。`builtin-plugin-agent-texts` 与 `prompt-registration` 包括没有界面的集成插件。
- `action-catalog-wording` 从隔离 Home 取项目与个人空间的授权视图，逐页执行 `find-capabilities`，分别在无额外授权和赋予目录声明权限时比较中英日完整结果。拒绝时核对来源、原因码和未给出输入结构。用户能看到翻译，作者提供的名称和业务数据保留原文。另用 `assistant-business-gateway` 验证第三方自写说明。Feed、Pages、Shelf 的简介以及表单、数据表、PPT、Cognia 的可用性回执也在这条链路内。
- `blueprints` 和 `agent.delegations` 的 15 项公开定义均有英文默认名称与含义。Agent 获准时可读取和保存场景草稿、准备工作权限候选。采用、撤销和最终授予仍由人操作。`blueprints.packs.save` 仍由[场景合同](../../scene-and-page-contract/spec.md)和 `blueprint-adoption-contract` 约定，未给它增加运行入口。
- `service-actions-post-review` 走真实 SDK 回环。需要复核的查询首次没有向服务发送数据，`tool.feedback.account-review` 随下一次模型请求记账。只有在同一账号、参数和复核仍有效时才发送。换参数时 `tool.feedback.account-read-first` 说明如何重新开始，不发送，已授权直读不记这两段。固定工具与可搜索工具使用同一段 `tool.change`。`service-actions` 另验账号提权、发送复核和不自动重放。
- 复核通过的账号查询也走本轮长结果读取。`service-actions-post-review` 对固定工具和通用目录分别查一次，读取 8 万字符以上结果的中段和末句。变更授权后，同一引用返回 `account_unavailable`，不再提供原文，不重发查询。写操作不复用这条读取路径。
- `home-mcp-actions` 与 `inbox-action-scenes` 从网页配置、MCP 和 Agent 实读嵌套的规则名、提供者、绑定位置和不可用原因。默认名称归场景主人，界面词条只替换未改写的默认内容。Feed 自写位置和第三方自写的中日文原名都保留。目标、原有权限与撤销结果不随文案变化。
- 首页当前建议由动作来源、选项编号、目标和完整输入核对。按钮名只用于展示。`4228827c14` 的 `home-mcp-actions` 曾在 MCP 推荐后从工作台读回空列表。修正后复验了同一条建议、撤权和陈旧结果。`contextual-dock-parity` 以两个事项、三种语言，捕获六次 TypeSafe 请求。`homeActions.evaluate` 准备原文与可选身份，`openFunctionsService` 用 `system:judgment-rules/home.dock` 和原有资料围栏，选项含义取已登记的 criteria。核对结果与逐次使用，操作仍等本人选择。`home-action-scenes`、`plugin-sample-equal-standing` 另验原提供方变化、内容更新、第三方选项和停用。
- 子任务的插件项目层正文随实际发送计入插件，宿主包装归 `system:projects/project-guidance`。可见但未调用的角色不记账。`prologue-subagent-conversation` 同时检查长文按需读取、工具续轮、失败、重试和拒绝。

### 助理记忆回执

- 逐项工具 `system.memory/memory.write` 通过 `RunMemoryBinding.client` 调用原服务，服务先核验完整回执，模型只收到结果和必要的身份、版本与范围。`memory-actions` 经实际工具编码验证候选编号匹配，人的原文、原因和确认入口仍在，未经本人确认没有正式记忆。
- 助理使用当前轮获准的专用工具。`assistant-memory-tools.ts` 交给记忆服务判定写入、重复、候选、停用、抹除和拒绝。`AgentMemoryTools.note` 传固定结果键。`prologue-action-gateway.ts` 只从 `system:agent-host/tool.feedback.memory-*` 选出这次的适用范围和结果说明，等 SDK 发出续轮再计入使用。正文和本人输入原样传递，界面诊断不进模型。服务的拒绝码和用户撤权仍有效。只读列表不会增加记忆使用记录。
- `assistant-memory` 用回环模型改动本人输入的一个数字，核对只能成为候选，给模型的回执指向本人审批。下一次原文直接保存，不再选中候选回执。`assistant-business-gateway` 核对停用与过期的区别、抹除成功但未记入变更记录的情况和拒绝，`prompt-registration` 检查宿主回调藏入未登记正文也会报错。记忆的旧匹配逻辑仍归 116-2。
- 外部 MCP 客户端在获准后只可调用 `memory.recall`。全部或部分范围关闭时，`reason` 返回已有的 `memory.off` 和范围标识，全部可读时为空。保存的来源说明属于历史数据，随原文保留。`memory-mcp` 通过实际 MCP 请求检查客户端、项目和个人开关，以及单独撤销动作的效果。

## 2b 按插件交接

每个插件先独立复查、提交，最后统一送测。下表在原有登记和工具权限上验消费端。除 Agent 角色及场景规则外，插件以 Manifest 和包内正文向宿主声明。宿主通过 `plugin-instructions.ts` 校验当前实例，按 UUID 与提示词键取生效改写。插件通过 `PluginModelClient.complete` 或已登记的 Agent 动作发送。模型接收的资料不决定执行权限。

| 插件 | 用户入口与效果 | 调用与复验（测试文件名省略 `.test.ts`） |
| --- | --- | --- |
| Coding | 会话角色和四个方法，自动目录标题来自显示词条。续跑、历史、手动纠偏、计划与补充保留原文和来源。提交及会话标题按结构化结果采用 | `roles.ts`、`material-labels.ts`、`drafts.ts`、宿主 `model-draft.ts`。复验 `coding-auto-skills`、`coding-skill-labels.e2e`、`coding-original-inputs`、`coding-commit-draft`、`coding-session-title` |
| Cognia | 提问与证据分别发送。没有可核验引用时仍保留回答并标识未附出处。未接文字模型时，用户能看到当前语言的设置入口，模型读到 `actions.connection_required`，整理和提问均不派发 | `ai.ts`、`plugin.ts`、`actions.ts`。复验 `cognia-ai`、`cognia-prologue`、`cognia-http`、`cognia-review.e2e` |
| Dataset | 在打开的表里命名一列。只交付命名要求，不附上表的内容。超长要求可读到末句 | `actions.ts`。复验 `dataset-column.e2e`、`dataset-actions` |
| Feed | 信息计划与收件箱准入各用自己的声明，保留询问结果和项目资料边界 | `information-plan.ts`、`scenes.ts`。复验 `feed-prompts`、`feed-inbox-pages-loop` |
| Form | 生成题目、回答追问，保存失败后重试同一份答案。公开的 `PluginModelRetry.recheck` 只复核原结果，原调用的 `validateResult` 仍不能跨动作使用。换人、换项目、换插件或换模型绑定均不能沿用旧结果 | `drafting.ts`、`actions.ts`、`content-actions.ts`。复验 `plugin-model-retry`、`form-draft-binding`、`form-draft-retry`、`form-actions.e2e` |
| Goals | 划选后提议目标步骤，确认前不落盘。没有恢复已退役的工作提示词 | `split-steps.ts`。复验 `goals-prompts` |
| Inbox | 先核查、整理成文稿和自写要求能区分。未编辑只记按钮选择，手动改过就保留原文，哪怕与某语言的预填相同。失败后打开不重新付费调用 | `src/browser/client.ts` 和 `scenes.ts`。复验 `inbox-prepared-pages`、`inbox-pages-recovery.e2e` |
| Issues | 草稿命名以原始描述和可用图片为据。编辑时的建议不直接保存，手动抢先保存不多写一条 | `naming.ts`。复验 `issue-naming` |
| Lingguang | 选中灵感、旧对话和新问题分别交付。取消后不留半轮 | `actions.ts`。复验 `lingguang-actions`、`host-configured-text` |
| Pages | 写作预览保留编辑语言。合成文档和收件箱材料走同一生成动作。失败后复看，内置原因跟随当前语言，外部诊断维持原文 | `ai-run.ts`、`fragment-offers.ts`、`generate.ts`、`store-generations.ts`。复验 `pages-prompts`、`pages-generation-lease`、`inbox-pages-recovery.e2e` |
| PPT | 用选择的文字或文档生成大纲并打开幻灯片。提供者重名时保留选中的读取来源 | `actions.ts`。复验 `ppt-outline.e2e`、`ppt-actions` |
| Todo | 普通整理只读 basic。整理师先读当前 basic，再加当前 organizer。本人选择的角色和日期阅读分别解析，候选由人审阅 | `organize-actions.ts`、`roles.ts`、`date-actions.ts`。复验 `todo-prompts`、`todo-organize`、`todo.e2e` |
| Workflows | 资料与本人交接要求分开，一次交接落一个结果，恢复复用已经保存的内容 | `model.ts`。复验 `workflows-ai.e2e`、`workflows-handoff-idempotency` |

其余原生插件 Diff、Git、Images、Jelly、Risk、Work Brief 没有独立的模型提示词声明。分别核对动作的英文说明、参数、身份和可见性，Risk 另有原生方法。Schedule 核对仍在使用的工具通道，旧角色与唤醒留给 125-4。打包集成走同一 Manifest 盘点。动作目录上的可用性仍由实际调用者、空间、审批和统一权限服务决定。可用 `action-catalog-wording`、`prologue-tool-declaration`、`kit-tools.e2e` 对照目录、请求和人看到的标题。

### 复查时的判断方法

1. 在隔离 Home 打开对应入口。设置里给一段可改写正文加独有的末句。用同一用户、三种界面语言和相同任务查看模型回环请求与可见结果，换实例再复核。重置后检查新请求、缓存和实际写入。内部规则只检查其声明、派发与拒绝，不能用改写接口试填。
2. 用 `PromptRegister.uses(key, PROMPT_USES_KEPT)` 取得保留窗口内的调用号和正文指纹。省略第二个参数只看最近一部分。用同一键定位记录，按 `call_id` 对照同次调用的其他指令。只查目录、预览、缓存命中、未发送就取消或拒绝都应没有新记录。真实网络请求已发出后失败仍有一笔。一个逻辑调用可有多个工具续轮，重试不能重记同一段。团队模型要复核成员仍有权接收。不要把原文、账号、路径或凭据写进日志。
3. 在隔离浏览器中切换深浅色、窄屏与桌面。用同一条资料分别试默认操作和手动编辑后恢复。先检查原文、按钮和未写入，再由明确操作触发后续生成。电脑操控使用模拟驱动复查同名不同角色、明确拒绝和部分成功。真实设备和真实模型效果另行确认。
