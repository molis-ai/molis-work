# 127-2 验证与交接

以[交付行](../post-anticorruption-roadmap/reference/batches/127.md#batch-127-item-2)、[需求](spec.md)和[已落地合同](contract-127-1.md)为准。这里只记录实施边界与证据。

## 开工对账

- 复查点 `dc81bfbf43`（#3064），首轮同步到 `737275347d`。#3131 只合入认领文字，#3135 为在途认领。两者都不作为产品交付或依赖解锁依据。未动主检出、真实 Home、vendor、上游、CI 和交付状态表。
- #3064 已有 `horizontal/prompts` 登记、正文指纹、改写与权限、Manifest 声明和语言策略。逐次核对实际消费，继续沿用同一套改写和登记。#2951 已承接第一个 Prompt 保存限制，项目上手长笔记已有 113 A2-b 的保留与重试路径。
- 平台按决定 86 走 Mode L。2a 管 Skill 文件到轮次、角色正文、工作策略和语言。2c 管余下模型文字、组合、用量与登记校验。#3111 与并行 127-4 的界面改动保留，平台不承担全站界面治理。#3119 的 Pages 和讨论修复照保留。
- 2b 按单插件分开。111-1 已合入 #3062、#3075、#3092。91-0c 在核对时只有 #2635 静态标本，Pages、Feed 等其合同与接线。91-4 未见已接手 Coding 剩余提示词的交付，归 2b(Coding)。2a 改到这些插件仅为统一方法合同和点名的正文。旧建插件设计师已退役，现役入口在 plugin-studio 的 builder 与 reviewer。Goals 只走划选步骤建议。
- 交接顺序按各批依赖表。只有 2a、2c 实际合入才解除对本批核心的等待。91-2、62-1A 的其他前置仍有效。没有用登记测试代替请求、行为或本人验收。

## 2a 交接

在这次 2a 检出中，`builtinRegistrations()` 给出 35 项，实际内置定义（含 Shelf）给出 56 项，按主人和 ID 合计 91 个键。21 个定义中有 14 个带 Prompt。数字是此次运行观察值，后续新增、退役会变化。按 127-1 之前的原文和决定复核了 Coding 的工具与恢复、Todo 的拆分与不确定项、建插件的交付合同及两种工作角色的职责。划选问句与 kernel 中重复的默认文字一起在 2c 处理。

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
