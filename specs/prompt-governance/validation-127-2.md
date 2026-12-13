# 127-2 验证与交接

以[交付行](../post-anticorruption-roadmap/reference/batches/127.md#batch-127-item-2)、[需求](spec.md)和[已落地合同](contract-127-1.md)为准。这里只记录实施边界与证据。

## 开工对账

- 复查点 `dc81bfbf43`（#3064），首轮同步到 `737275347d`。#3131 只合入认领文字，#3135 为在途认领。两者都不作为产品交付或依赖解锁依据。未动主检出、真实 Home、vendor、上游、CI 和交付状态表。
- #3064 已有 `horizontal/prompts` 登记、正文指纹、改写与权限、Manifest 声明和语言策略。逐次核对实际消费，继续沿用同一套改写和登记。#2951 已承接第一个 Prompt 保存限制，项目上手长笔记已有 113 A2-b 的保留与重试路径。
- 平台按决定 86 走 Mode L。2a 管 Skill 文件到轮次、角色正文、工作策略和语言。2c 管余下模型文字、组合、用量与登记校验。#3111 与并行 127-4 的界面改动保留，平台不承担全站界面治理。#3119 的 Pages 和讨论修复照保留。
- 2b 按单插件分开。111-1 已合入 #3062、#3075、#3092。91-0c 已合入 #3152。按 #3166 复核，Pages、Feed 与 Inbox 文稿入口已解除前置，仍逐个核验。91-4 未见已接手 Coding 剩余提示词的交付，归 2b(Coding)。2a 改到这些插件仅为统一方法合同和点名的正文。旧建插件设计师已退役，现役入口在 plugin-studio 的 builder 与 reviewer。Goals 只走划选步骤建议。
- 交接顺序按各批依赖表。只有 2a、2c 实际合入才解除对本批核心的等待。91-2、62-1A 的其他前置仍有效。没有用登记测试代替请求、行为或本人验收。

## 2a 交接

在最初的 2a 盘点中，`builtinRegistrations()` 给出 35 项，实际内置定义（含 Shelf）给出 56 项，按主人和 ID 合计 91 个键。21 个定义中有 14 个带 Prompt。数字是此次运行观察值，后续新增、退役会变化。按 127-1 之前的原文和决定复核了 Coding 的工具与恢复、Todo 的拆分与不确定项、建插件的交付合同及两种工作角色的职责。划选问句与 kernel 中重复的默认文字一起在 2c 处理。

- `plugins/content` 的规划包与设计包实际打出了 37 和 5 份英文文件，另有 4 份按需读的资料。`contentDraftFromFolder → skillFromFolder → parsePluginManifest → readPackagedSkills → SkillCatalog → agent round` 只保留一份原稿。模型目录读声明，界面读语言包。Coding 的四个方法及原生方法走同一英文正文约定。第三方与本人原稿不翻译。
- 原 70-10 移至后续 [130-1](../post-anticorruption-roadmap/reference/batches/130.md#batch-130-item-1)，排期暂停。交接的[文件头表](../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter)逐键对应 `packages/plugin-sdk/src/skill-frontmatter.ts`。62-0 仍负责上游窗口 B 的 YAML、内联与事件。公开 API 变更包括移除多语正文接口、`skills.catalog.list` 的 `view`、`agent.work_policies` 和正文展示函数。按[包边界规范](../../docs/system/PACKAGE-BOUNDARIES.md)第 113 批已退役 API 快照。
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
- 声明的默认判断保留原生 TypeSafe 的问题和选项。宿主用声明者与规则键给 `state` 标来源，在同次实际派发登记资料提示。个人自建规则按本人原文和原生输入调用。`tests/agent-definitions.test.ts` 和 `tests/typesafe-inference-port.test.ts` 同验两条路径。

### 核对口径

- 本地集成检出 `6a54e3b05e` 的清单含 45 个打包集成 Manifest、21 个运行定义（含 Shelf）。登记后逐键取回 280 段宿主正文、58 段插件声明正文和 2 段场景规则，共 340 个键。14 个运行定义声明了 Prompt，另有 9 个原生方法。清单含 639 个动作，其中 428 个声明对 Agent 开放。数字只说明这一版实际装载范围，不能代替请求或权限测试。
- `tests/prompt-registration.test.ts` 把待迁调用、退役来源和低层适配点分开核对。2c 作为单独交付仍保留未叠加插件的逐调用记录。各插件移除本插件的记录，合在一起时只保留仍有旧调用的行。`src/prompts.ts`、插件名称或某个目录本身都不能作为豁免理由。
- 决定 84 R-03 仍覆盖助理与 Coding 的 `ending-review`（62-4A）、Schedule 旧角色和唤醒入口（125-4）、记忆旧匹配（116-2）、角色原生执行（117-10）、`coding.history-summary`（115-2A）、`onboarding.notes` 和 `onboarding.proposal`（118-2）、`shelf.shortcut`（119-3）。消失的资产不保留占位。当前压缩协议留给 62-1A 更换。Shelf 配方和场景方法转 Skill 归 127-3。
- `work-policies`、`assistant-business-gateway`、`coding-step-claims` 和 `prologue-work-waits` 分别覆盖真实发送、讨论后授权与纠偏、父子交接和等待。脚本预设模型下一步，能检查权限、轮次、反馈和实际副作用。真模型会不会独立作出相同选择、一骏本人体验是否认可，需要分别验收。
