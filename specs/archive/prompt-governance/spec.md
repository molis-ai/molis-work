# 提示词与文案资产治理

> 归档（2026-12-31）：判定为**已实现**。第 127 批（`127-1`～`127-5`，`#3064`～`#3507`）均已合入 `main`，`horizontal/prompts` 独立包、英文单份正文与开发文档英文化已全部落地。剩余事项已移到统一待办清单：BL-b127-2-acceptance。

状态：127-1～127-5 均已合入主干（127-5 文档英文化收口见 `#3495`/`#3503`/`#3507`，逐项 PR 见[交付状态表](../../post-anticorruption-roadmap/reference/delivery-status.json)）；127-2 的[实测与本人验收](../../backlog/BL-b127-2-acceptance.md)单独记录，当前证据见[验证与交接](validation-127-2.md)。以下是排期与原始需求沿革（2026-11-30；2026-12-01 对齐[决定 76](../../post-anticorruption-roadmap/reference/decisions.md#decision-76)／[决定 77](../../post-anticorruption-roadmap/reference/decisions.md#decision-77)／[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78)与第 113 批任务板重构；2026-12-03 对齐[决定 79](../../post-anticorruption-roadmap/reference/decisions.md#decision-79)与审计裁定；2026-12-05 对齐[决定 84](../../post-anticorruption-roadmap/reference/decisions.md#decision-84)反返工切分；2026-12-14 对齐[决定 98](../../post-anticorruption-roadmap/reference/decisions.md#decision-98)窗口 B、C 换包顺序）。需求已经用户确认（2026-11-29，口径 G-1 ～ G-12；2026-12-01／2026-12-03／2026-12-05／2026-12-14 补充定案）。实施是路线书[第 127 批](../../post-anticorruption-roadmap/reference/batches/127.md)（[决定 74](../../post-anticorruption-roadmap/reference/decisions.md#decision-74) ＋ [决定 84](../../post-anticorruption-roadmap/reference/decisions.md#decision-84) ＋ [决定 98](../../post-anticorruption-roadmap/reference/decisions.md#decision-98)）：`113` 全部合入且 [`110`](../../post-anticorruption-roadmap/reference/batches/110.md) 合入后开 `127-1`（与 `111` 并行，避免 `prompt-overrides-replica.ts` 与 `character_drafts` 改两遍），`127-5` 排在 `111-3b` 之后收口全仓已落地手册英文终稿（6 份 Opt-In 合同文档由各自落点 PR 按决定 78 ④ 同刀补写）；`91B-0`、`104-1`、`123`、`126-2` 等 `127-1`，`62-1A`/`62-4B`/`115-2`/`116-3`/`117-2`/`118-2`/`119-2`/`124-3` 等 `127-2`，`62-0`、`115-2`/`119-3`/`119-5` 等 `127-3`（按决定 98，`91-2` 等 `62-0` 与 `127-3`），`104-2`/`126-3` 等 `127-4`，`114` 等本批全部；第五节的 P1～P9 对应 `127-1`～`127-5`。第四节的 8 条已先落盘进 `113-1`、相关规范、核心手册与批次文件。改合同、拆包、改门禁的部分，开工前仍按 `AGENTS.md` 红线先确认精确改动。

> [!IMPORTANT]
> **2026-12-01／2026-12-03 补充定案（[决定 76](../../post-anticorruption-roadmap/reference/decisions.md#decision-76)／[决定 77](../../post-anticorruption-roadmap/reference/decisions.md#decision-77)／[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78)／[决定 79](../../post-anticorruption-roadmap/reference/decisions.md#decision-79)）**：① 第 113 批任务板重构已将全部任务板规则收拢为 `agent-host` 唯一英文提示词，在本批正式登记进 `horizontal/prompts` 且定为 **`internal`**（[任务板方案 Q8](../taskboard-refactor/spec.md) 已拍板），**取消**原「从 `assistant-base`/`coding-base` 拆出 `board-wait` Skill」；决定 79 新增的父子默认 `board-wait(all, settled)` 攒批与三类早醒例外直接并入该**唯一 `internal` TaskBoard 提示词**，严禁重复写入各 `editable` 角色提示词；② `plugins/native/goals/src/work-prompt.ts`（`goals.work_prompt`）已按决定 77 在第 113 批整删，**取消**原转 Skill 条目；③ `Schedule` 按决定 76／78 收口为纯后台定时触发器，不再配人用日程 Character，且 `125-4` 将彻底删除 `schedule_conversation_turns` 与 `^IMPORTANT:`，因此本批（`127-2`）**不再重构或迁移即将退役的 `schedule/src/reply.ts` 及 `schedule-{base,reader,brief}` 角色提示词**；④ 将仓内分散的中文 `plugins/native/*/src/prompts.ts`、散落内联中文提示词、**`modules/projects/src/project-guidance.ts` 的 `projectGuidancePromptPrefix` 注入外壳词**，以及 **`packages/kernel/src/contextual.ts` 划选自动推荐（Context Bus / Jev）内嵌多语提示词**一并集中纳入 `horizontal/prompts`（英文单份，G-11）；**`modules/shelf/src/recipes.ts → Skill` 由 `127-3` 独占完成**（`119-5` 不碰旧 `recipes.ts`）；⑤ **严守用户保留体验与 `G-2` 纯洁边界**：保留 **`project-guidance`（「项目指导」）** 在项目设置中独立存在（不并入 `116` 记忆卡片，仅外壳词入 `horizontal/prompts`，单点注入归 `62-4B`、单行容错与去摩擦归 `118-2`），100% 保留划选文字停顿半秒自动调大模型推荐体验（模型路由切默认模型二级口归 `62-4B` + `119-2`），且**本批绝不越界修改 `modules/acceptance`（归 `121-2`）或 `modules/characters/src/roles.ts`（`CharacterMembers` 清理归 `91B-0`）**。

依据是同日的[文案资产盘点](inventory.md)（基线 `origin/main` `f85f3c47ac`），盘点里的每一项发现在附录 A 有去处；附录 B 把现有提示词逐条按四类归类。

第 113 批 X 线已移除能力包来源等级、技能目录的发布者撤销原因及其三语文案，并按[决定 70](../../post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 `AGENTS.md` 彻底取消运行期/安装期包签名校验（签名留待未来插件市场独立服务）。技能引用仍按现行合同冻结，收尾依赖见[技能包需求书](../skill-packs/spec.md)。

## 一、已确认的口径

| 编号 | 问题 | 用户决定（2026-11-29） | 落到实处 |
| --- | --- | --- | --- |
| G-1 | 架构方向 | 提示词升格为独立包 | 新建 `horizontal/prompts`（暂名）。推翻 `PACKAGE-BOUNDARIES.md`「不另建包的横向能力」里关于提示词的部分；技能目录仍留在 AgentDefinitions |
| G-2 | 包的范围 | 提示词 + 角色提示词 | 单次指令、Agent 提示词、平台固定文字、Character 的指令正文都进新包；Character 的身份、成员、默认选择、技能与工具清单留在 `modules/characters` |
| G-3 | 模型侧语言 | 统一英文 | 平台写给模型的所有文字（正文、固定说明、工具与动作的模型描述、材料声明、人设句、技能目录条目）都用英文，不随界面语言变 |
| G-4 | 提示词正文 | 只维护一份英文 | 每个提示词只剩一份英文正文；中文、日语都靠回复语言注入 |
| G-5 | 改写 | 一份覆盖所有语言 | 每个提示词只存一份改写；发给模型时再注入当前回复语言 |
| G-6 | 替代版本号 | 正文哈希 | 默认正文的哈希自动算出，替代 `@version prompt.*`、`tooling/versions.json` 和 `"designer/7"` 这类版本 |
| G-7 | 替用户把关 | 改温和提醒、照存 | 删掉正则拒存、字数退回、无引用不保存 |
| G-8 | 排期 | 113 之后、114 之前单开一批 | 113 先删存量；本批抽包、转英文、补登记；114 在新包上写五个角色。几条口径先写进 113-1 |
| G-9 | 系统技能正文 | 只留英文 | 原 `packages/system-skills` 的 37 个（`113-5` `D3-06` 并入 `plugins/content`）与 `plugins/content/design-accessibility` 的 5 个，共 42 个系统技能各留一份英文 `SKILL.md`；名称和简介在界面上走三语词包；用户自建的技能不管语言 |
| G-10 | 创作台怎么拿到开发规范 | 按 114 的设计，变成对应 Character 的技能 | 114 已规定每个成员由 Character 定义（提示词、技能、可用工具、模型）。开发 Skill 按成员拆成技能包，Character 用 `skills` 引用，按需读取；删掉 `skill.ts` 的章节硬挂载（见 3.11） |
| G-11 | 开发文档语言 | 改成英文 | `AGENTS.md`、`skills/` 三套开发 Skill、开发手册都改成英文单份，删掉半套 `.en.md`（范围见 3.12） |
| G-12 | 提示词和 Skill 的分工 | 按四类分，场景能力一律收口到 Skill | 系统提示词只管平台运转，以及个人助理和内置角色本身怎么工作；特定场景的方法与规范一律做成 Skill，装配给 Character，按需读取；能力内部由代码固定调用、输入输出有结构的单次调用仍是指令提示词（见 3.14） |
| G-13 | 标题类生成的语言 | 跟回复语言（2026-12-14） | 会话标题、列名、Issue 标题和较长的生成内容一样，按调用时注入的回复语言写，不跟输入语言；Issues 命名原有的「用描述所用语言」例外随 127-2b 删掉 |

G-9、G-10、G-11 合起来有一个好处：开发 Skill 只剩一份英文。人读它、外部编码 Agent 读它、创作台的成员也读它，是同一份文字，不再有「给人的规范」和「给模型的规范」两套漂移。

## 二、要解决的问题

| 问题 | 本方案的处理 | 章节 |
| --- | --- | --- |
| 1. 登记不全 | 所有进入模型的平台文字都在新包登记；门禁从「模型调用点」扩到「进入轮次的一切文字」；插件声明提示词只剩一种写法 | 3.7、3.10 |
| 2. 存量未删 | 交给 113 删，本批不重复；只补 113 没点名的项 | 3.9、四 |
| 3. 方案没对齐 | 合同、Skill、CLI 模板、样例同一个 PR 改；文档只写已落地的；113 重写的文档直接写英文终稿 | 3.9、3.12、四 |
| 4. 多语言 | 模型侧统一英文，全部调用注入回复语言；界面三语，把不走词典的出口收回来 | 3.3、3.8 |
| 5. 治理规则矛盾 | 四类合成三类，`internal` 一律不展示、不可改；24 份批次文件里决定 67 的旧护栏同步改 | 3.2、四 |
| 6. 平台点名插件 | 平台词包、提示词、巡检表改读 Manifest | 3.7、3.8 |
| 7. 重复 | 基础正文 + 片段组合；场景知识搬进 Skill 后只写一处；开发 Skill 与 `DESIGN.md` 去重 | 3.6、3.12、3.14 |
| 8. 替用户把关 | 改提醒照存，结构要求改用 SDK `structured`；平台对提示词的业务上限改成按模型窗口派生 | 3.5、3.10 |

## 三、终态设计

### 3.1 资产与归属一览

| 资产 | 给谁 | 事实主人 | 机制由谁提供 | 语言 |
| --- | --- | --- | --- | --- |
| 平台提示词（单次指令、Agent 提示词） | 模型 | 声明它的平台模块（正文文件在该模块的 `prompts/<id>.md`） | `horizontal/prompts` | 英文单份 |
| 平台固定文字（宿主插入的说明、材料声明、拒绝原因） | 模型 | 写它的包 | `horizontal/prompts`（`internal`） | 英文单份 |
| 插件提示词 | 模型 | 插件 | `horizontal/prompts` | 官方插件英文；第三方插件自定 |
| 内置角色的默认指令（114 五个成员与创作助理） | 模型 | 声明角色的一方 | `horizontal/prompts` | 英文单份 |
| 用户自建 Character 的指令 | 模型 | 用户（`user-owned`） | `horizontal/prompts` 存与解析；`modules/characters` 管身份、成员、技能与工具清单 | 用户自定 |
| 用户对提示词的改写 | 模型 | 用户 | `horizontal/prompts` | 用户自定，一份覆盖所有语言 |
| 系统技能与开发技能的正文 | 模型与人 | 技能包 | 技能目录（AgentDefinitions） | 英文单份 |
| 平台场景技能（项目资料用法、服务接入、技能写法、Shelf 方法等，见 3.14；后台命令与检查器归 Coding 的 `methods`；任务板规则已由 113 收口为唯一 `internal` 系统提示词，不拆 `board-wait` Skill） | 模型 | 平台模块自己登记（`host-methods.ts`），技能目录列为宿主自带内容 | 技能目录 | 英文单份 |
| 插件场景技能（Pages 写作方法、Todo 整理方法等） | 模型 | 插件（Manifest `methods`） | 技能目录 | 官方插件英文；第三方自定 |
| 用户自建技能 | 模型 | 用户 | 技能目录 | 用户自定 |
| `/命令`（`~/.molis/commands` 等处的 `.md`） | 模型 | 用户的磁盘文件 | 宿主只读读取（`S-prompt-commands`），不进新包 | 用户自定 |
| 界面文案 | 人 | 各主人的 `locales/<lang>.json` | SDK 与 Host 的词包链路 | zh / en / ja |
| 开发文档（`AGENTS.md`、开发手册、包 README） | 人与外部编码 Agent | 仓库 | — | 英文 |

### 3.2 `horizontal/prompts` 的职责与边界

| 方面 | 内容 |
| --- | --- |
| 登记目录 | 收集平台模块、插件、角色三种来源的声明。插件的声明经插件目录的公开端口读，不 deep import。每条记 `owner`（插件用 `plugin_uuid`，平台用 `system:<模块>`）、`id`、`class`、`reply_language`、`default_hash`，以及标题、用途的词条键 |
| 类别 | 决定 67 的四类合成三类：`editable`（设置页可见可改）、`internal`（原 `protected` 与 `platform-fixed`：不展示、不导出，写入一律拒绝，但必须登记）、`user-owned`（用户自建 Character 的指令）。这是对决定 67 ④ 的修订，要写进新决定 |
| 解析 | `resolve(id, ctx)` 返回双通道：system 是生效正文（改写或默认）加按 `reply_language` 生成的回复语言行，user 是 `fencedMaterials(data)`。支持 `compose(base, sections)` 和模板参数（运行时数值，如子任务默认轮数，由调用方传入，不写死在正文里）。104-1 的调用点迁移直接用它 |
| 改写 | 每个 id 一份改写，记下 `base_hash`；保存即生效，不做单人 CAS 拦截，一键恢复默认，保留最近修订用于撤销。「谁能修改」接 113-3 的 UnifiedPermissionService |
| 停用、卸载与同名 | 插件停用后（项目没打开、应用刚重启也一样），它的提示词仍在列表里，用户可以照常查看和改写，再次启用即生效。卸载后不再出现在列表里，用户的改写保留（和「卸载不清授权」同一口径），重装后恢复。按 `plugin_uuid` 区分同名插件。（用户 2026-12-12 定：停用不隐藏；原文写的是停用也隐藏） |
| 使用记录与观测 | 沿用 `prompt_uses` 的语义；新入口、新的模型上下文按 `AGENTS.md` 要求登记 `OBSERVATION_COVERAGE_PLAN` |
| 导入导出与同步 | 沿用 `molis.prompt-overrides` 格式，`base_version` 换成 `base_hash`；哈希不同照收，标「默认有更新」。导入预览不再设 30 分钟人工 TTL |
| 无旁路 | 去掉「没有 Home 目录就直接返回默认正文」的旁路（`instructions.ts:27-28,48`）；测试用一份测试登记 |
| 存储 | 一组 Home 级表，位置随 113-4 的 Home 存储收敛定；`CREATE TABLE IF NOT EXISTS`。开发前阶段零迁移，AgentDefinitions 库里旧的提示词表直接删 |
| 依赖方向 | 只依赖 `packages/contracts`、`packages/storage`。由 `apps/local-host` 装配并提供设置页 HTTP；`horizontal/agent-host` 从它取 `internal` 固定文字和回复语言行。它不依赖 agent-host，也不依赖任何插件 |
| 合同 | `packages/contracts/src/platform/model-prompts.ts` 和 `services/agent-definitions.ts`：去掉 `version`、`body_by_locale`、`SignedAgentReference.publisher_signature`；新增 `class`、`reply_language: "follow" \| "none"`；`body` 只留一份；删掉 `ModelPromptInput = string` 的过渡口；`title` / `purpose` / `used_by` 只存词条键，不存中文字面量。改后跑 `pnpm api:update`，写清对调用方的影响 |
| 设置页 | 按主人分组，只列 `editable`；标题、用途走三语词条，正文显示英文，旁边说明「正文为英文，回复语言跟随界面」；默认有更新时可对比、可恢复；不再显示插件版本和签名 |
| AgentDefinitions 留下什么 | Agent 与运行时角色的组装、技能目录（目录、开关、用量、草稿） |

### 3.3 语言规则

1. **模型侧一律英文。** 平台与官方插件写给模型的正文、固定说明、工具描述、材料声明、人设句、技能目录条目（技能名称与摘要）都用英文。英文描述里夹的中文例子一并改掉，比如 `prologue-action-gateway.ts:365`、`prologue-gateway-declared.ts:28`。
2. **动作的模型描述和界面标题分开。** 沿用 `ActionDefinition` 的 `action.description` 说明操作、条件和后果，官方提供者用英文。`provider_id` 与 `capability_id` 一起确定执行目标。`title`、`title_text`、`description_text` 和选项的显示标签用于界面，禁止把译名写回模型描述。按 2026-12-13 复查补充，公共动作合同的固定英文说明也覆盖仅本人和仅插件调用的动作，含工厂函数生成的说明与参数用途。界面从现有词条读取，保留公开合同要求的非空默认标题。动作能否派发仍由既有受众、权限与效果决定。后台任务也沿用启动时状态查询的 `action` 和原 `job_id`，相同编号不能混报。
3. **回复语言统一注入。** 用一份英文模板（「Reply in {language}.」一类），语言名从 `apps/workbench/resources/languages.json` 取，替代 `reply-language/{zh,en,ja}.md` 三份。所有 `reply_language: "follow"` 的调用都注入，包括 Agent 轮次和单次调用；放在动态区的最后，界面换语言只改最后一行，不破坏前面的缓存（守决定 67 的 Zone 拼装）。结构化抽取、目标语言已经指定的翻译配方标 `"none"`。
4. **人设用登记过的英文职责。** 角色名、分组与用途按界面词条显示。机器编号只做查找和授权，不能充当职责。
5. **界面照旧三语。** 提示词和技能的标题、用途、分组在界面上走三语词包。
6. **第三方插件不干涉。** 外部插件的提示词写什么语言由插件自己定，平台只在开发 Skill 里建议用英文。
7. **改 `AGENTS.md`。** 「界面文字」条款补一句：三语只管界面；模型侧的平台文字统一英文，回复语言由平台一处注入。

### 3.4 去版本：正文哈希

- 删掉 `@version prompt.*`（106 处）、`tooling/versions.json` 里 88 条 `prompt.*`、`designer/7` 式的字符串版本、生成插件按发行版推算的版本，以及技能 frontmatter 的 `version: 2`、内容包的 `version` / `publisher_id` 和伪签名 `SYSTEM_PACK_SIGNATURE`；大部分随 113 删，本批只补 113 没点名的。
- 启动时算 `default_hash = sha256(默认正文)`。改写记 `base_hash`，两者不同就在设置页显示「默认有更新」。
- Sessions 的建议缓存键改成生效正文的哈希（`sessions-ports.ts:426`），顺带修掉「改写后缓存不失效」。
- 正文里带版本后缀的工具或检查器名（如 `molis.file-present@1`、`{{connector_setup_checker}}` 换出的 `@1`）随 113 去掉 `@1` 后缀一起改。

### 3.5 不替用户把关

- 删掉 `prompt-sections.ts` 的正则格式锁和拒存。需要结构化输出的调用改用 SDK `structured` 声明 schema；用户改坏了只提醒，不拦。
- 项目上手的笔记超过 8000 字不再退回，照收，必要时提醒或分段。
- Cognia 没有引用的回答照常保存，只标注「未附出处」。
- 127-2 按 [127-1 合同](contract-127-1.md)核对同一安装的运行实例。项目乙换用新内容时，设置只列这一安装当前的声明。甲项目仍运行的内容可以继续解析其已登记的正文和同键改写，即使新内容删改了该键。乙不能借甲的声明调用。甲的最后一个实例停止后随即撤掉这份运行依据，项目重新开启时由宿主按实际启用的内容登记。旧实例的隐藏键不能保存、恢复或导入，任一有效声明将同键标为内部时仍执行内部限制。
- 127-2 补充（本人确认，收件箱与文稿）。保留「稍后继续」「恢复处理」和生成重试。原草稿与生成记录只在未改动系统预填时保存操作选择 `mode`（`compose`、`verify` 或 `synthesize`），`instructions` 留空。恢复按当前界面语言显示预填。用户编辑要求即保存本人原文，哪怕正好与预填相同，也不能靠比较文字识别来源。没有选择时仍拒绝空白要求。文稿提供方维护一份登记的英文正文，接收选择或用户要求与独立的来源材料。重试使用原快照，保留原有授权、来源复核和写前取消。文稿生成不代表核查已完成。
- 127-2 补充（本人确认，Form 同卡重试）。模型答完遇到临时保存失败，同一人在同一项目、同一张卡原样重试时只重试保存。原调用的 `validateResult()` 仍只在该调用有效。插件可在生成时向公共模型服务申请临时复核，重试时由宿主重新核对运行实例、操作人、项目、当前授权和原模型连接，把复核接回当前动作的写前检查。连接变化、撤权、取消或复核失效都不能提交旧回答，也不自动再付费。成功、换答案或卡失效就释放，不能存储或导出复核凭据。用真实插件动作和两处本地模型端点验证写入、调用次数、拒绝及恢复。
- Todo 整理师先解析生效的 `todo.organize.basic`，再组合 `todo.organize.organizer` 的生效追加段。任一段都可单独改写或恢复，空行和段落顺序不决定拼接位置。

### 3.6 去重：基础正文 + 片段

- `127-2` 统一了英文平台正文和角色侧重。[`62-1A`](../../post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-1) 按[决定 81](../../post-anticorruption-roadmap/reference/decisions.md#decision-81) 和[决定 83](../../post-anticorruption-roadmap/reference/decisions.md#decision-83) 切换为自然语言融合工作快照。按[决定 84 R-03](../../post-anticorruption-roadmap/reference/decisions.md#decision-84)，收尾核对 `ending-review` 留给 `62-4A` 退役。
- 平台基础正文与助理、Coding、插件创作台各 Manifest 选定的侧重均为 `reply_language: "none"`。按[决定 131](../../post-anticorruption-roadmap/reference/decisions.md#decision-131)，模型给较早的每一段各写一份摘要，写成后不重写；另写一页「现在的情况」，按用户最新纠正改写已失效的计划，每次整页替换。Prologue 保护原始要求与插话，优先复用本轮前缀，必要时使用临时会话。摘要和这一页都以不可信资料送回。
- Shelf 每次只装配一次 `shelf.preamble`。按一骏在 127-5 对账时确认的口径，合成的 `page`、`full` 共用 `shelf.combine` 的改写，翻译的 `en`、`zh`、`ja`、`ko` 共用 `shelf.translate` 的改写。两份改写分别保存与恢复。每次调用从材料的 `option` 读取所选篇幅或目标语言。翻译按所选语种输出。方法正文沿用 127-3 的 Skill。`shelf.shortcut` 也装配同一段 `shelf.preamble`，正文只说照本人写的快捷动作做（119-3）。
- 「项目资料用法」不再写在角色提示词里，做成一份平台 Skill（见 3.14），助理和 Coding 的 Character 都装配它。（原 `board-wait` 拆 Skill 条目已按[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78)取消：113 已将全部任务板与等待规则收拢为 `agent-host` 唯一英文提示词，在本批登记为 `internal`；[决定 79](../../post-anticorruption-roadmap/reference/decisions.md#decision-79) 新增的父子默认 `board-wait(all, settled)` 攒批与三类早醒规则同样并入该唯一 `internal` 提示词，不重复散落各角色。）
- ~~Schedule：reader 和 brief 共用的 IMPORTANT 段抽成公共段~~（已按[决定 76](../../post-anticorruption-roadmap/reference/decisions.md#decision-76)／[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78)取消：`Schedule` 收口为纯后台定时触发器，`125-4` 将整删 `schedule_conversation_turns`、`^IMPORTANT:` 与人用日程对话角色，本批不再为即将退役的 `schedule/src/reply.ts` 与 3 份角色提示词抽公共段或重迁）。
- Dataset、PPT 正文结尾「以下 JSON 是用户请求数据」和平台的材料声明重复，双通道上线后删掉。

### 3.7 补全登记

正文由对应模块或插件维护，公共登记、解析和组合机制放在 `horizontal/prompts`。宿主负责装配与调用，插件使用公开合同。以下路径包括迁移前的定位线索，现役声明和验法见[验证与交接](validation-127-2.md)。

- `horizontal/agent-host` 剩余写死的模型文字：`prologue-checkpoints.ts`、`prologue-messages.ts`、`prologue-child-setup.ts`、`prologue-run.ts`、`prologue-node-port.ts`、`prologue-review-documents.ts`、`character-import.ts`，以及 `prologue-action-tools.ts` 的工具描述模板、`run-images.ts` 的 `UNMARKED_IMAGES_NOTE`；**并将第 113 批任务板重构交付的唯一英文任务板提示词正式登记为 `internal`**（原 `prologue-taskboard.ts`、`prologue-plan-steps.ts`、`prologue-work-delegation.ts` 及其 ~25 处硬编码任务板规则句已随 `113`/`113.1` 彻底拆除／取代，其中 `prologue-taskboard.ts` 与 `prologue-plan-steps.ts` 于 `113.1` 正式清空）。
- **仓内分散中文插件提示词模块、内联中文提示词、`projectGuidancePromptPrefix` 与划选自动推荐词（[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78) ④⑤ ＋ [决定 84](../../post-anticorruption-roadmap/reference/decisions.md#decision-84) R-03/M-08）**：集中收编 `plugins/native/{coding,cognia,dataset,feed,form,issues,lingguang,pages,ppt,todo,workflows}/src/prompts.ts` 及 `workflows/src/model.ts:369-393`、**`assistant-continuations.ts:217`（登记为中性 `system:agent-host/continuation-resume`）**、**`modules/projects/src/project-guidance.ts` 的 `projectGuidancePromptPrefix` 外壳词**（`internal`），以及 **`packages/kernel/src/contextual.ts` 内嵌三语划选自动推荐（Context Bus / Jev）提示词**（保留自动推荐 UX，配合 `62-4B` + `119-2` 切用户默认模型）进 `horizontal/prompts`（英文单份，G-11）；`modules/shelf/src/recipes.ts` 由 **`127-3` 独占**拆除静态配方并转为平台 Skill；同步在 `127-2` 一次性冻结 Window B `SKILL.md` Frontmatter 键集供后续 [`130-1`](../../post-anticorruption-roadmap/reference/batches/130.md#batch-130-item-1) 复用（M-08）。**按决定 84（R-03）登记至 `tests/prompt-registration.test.ts` 临时豁免表（由对应拆旧/重写 PR 在删除时同步清出，本批不白改一遍）**：① 即将由 `125-4` 整删的 `plugins/native/schedule/src/reply.ts`（`^IMPORTANT:` / `schedule_conversation_turns`）；② 由 `62-4A` 退役的 `ending-review`；③ 即将由 `117-10` 替换的 `character-native-execution.ts:38-49`；④ 即将由 `115-2A` 整删的 `coding.history-summary`；⑤ 即将由 `118-2` 重写的 `onboarding.notes`/`onboarding.proposal`；⑥ 即将由 `119-3` 重写的 `shelf.shortcut`。
- `packages/contracts` 的 `UNTRUSTED_MATERIALS_NOTICE`；`apps/local-host/src/model-draft.ts` 的 `DRAFT_TASK_LINE`（它自己维护的三语分支同时删掉）；`agent-definitions.ts` 的 `MULTI_INSTALL_NOTE`、`EXECUTION_WORDS`、`SIDE_PROMPTS` 和 `purpose` 拼接；`installed-plugin-model.ts` 的空输入占位；`plugins/native/cognia/src/ai.ts:37`、`plugins/native/pages/src/ai-run.ts:23` 数据里内联的中文标签。
- 判断规则按职责核对现役文件。`modules/judgment-rules/src/provider.ts` 已存在，负责执行。默认声明在 `declared-rules.ts`，由宿主按声明者和规则键注册。本人创建的规则保持原文。技能试跑 `skills.trial` 和评判 `skills.trial-judge` 沿用现有登记。
- *（已按[决定 77](../../post-anticorruption-roadmap/reference/decisions.md#decision-77)删除：`plugins/native/goals/src/work-prompt.ts` 已随第 113 批对象终端退场，本批不再登记或转 Skill。）*
- **独立保留边界与 `G-2` 域隔离（[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78) ④⑤）**：`modules/projects` 下的 **`project-guidance`（「项目指导」）** 业务数据与独立项目设置入口保持独立存在（不并入 `116` 记忆卡片；单点注入归 `62-4B`，单行容错与去摩擦归 `118-2`），本批仅登记其 `projectGuidancePromptPrefix` 外壳词；划选自动推荐体验 100% 保留；**`modules/acceptance`（归 `121-2`）与 `modules/characters/src/roles.ts`（`CharacterMembers`，归 `91B-0`）不进本批**。
- 划选推荐的候选含义由各提供者写在 `fragment_offer_choices[].hint`，官方为英文。界面沿用 `title_text`、`hint_text` 两个显示引用，推荐记录只传最近操作的稳定键。本人选中文字保留在带来源的资料里。选中文字后应自动高亮可用动作，切界面只换展示，实际执行仍由人点选。
- Coding 插件 `skills.ts` 里 4 个方法的名称和摘要（进模型的技能目录）改英文，界面显示走词条。

同时要改：

- 核对 113 替换 `prologue-plan-steps.ts` 后是否仍有中文前缀逻辑判断残留，有则改为结构化枚举，备注只用来显示和给模型看。
- 人设句不再传 `role = name`，也不把机器 id 当职责传给子角色，改传登记过的英文职责（`prologue-run.ts:261-267`、`prologue-child-setup.ts:27`）。上游 SDK 的模板不改。
- 平台代码里的 `.join("、")` 拼接（模型文字里的部分随本条改，界面文字里的部分见 3.8）。
- 门禁：`tests/prompt-registration.test.ts` 去掉版本相关断言（`:111` 对 `versions.json`、`:208`、`:698`）、`WORDING_HISTORY`、对 `agent-workflow.ts` 的读取（`:662,732`）、按插件名的锁（`:684`）和 `adapters/plugin-builder.ts` 豁免（`:77`）；保留「模型调用必须用登记的 id」，覆盖面扩到进入轮次的全部文字（steer、textResource、childInstructions、拒绝原因）。

### 3.8 界面文案侧：不进包，统一规则与工具

**定稿（[决定 97](../../post-anticorruption-roadmap/reference/decisions.md#decision-97)，2026-12-12）**　界面文字不进 `horizontal/prompts`。127-4 不只改一批文案，而是把界面文字做成一套平台开发体系：规范与 Skill 写清规矩，开发包与模板提供正确写法，评审与检查在合并前拦住；内置插件、创作台插件和第三方插件用同一套。存量代码再按模块改到符合这套体系。三条原则贯穿全节：

1. **谁的话谁说**：平台写整句，插件名由插件自己提供，只用来显示；给人看的报错只来自词典，代码里的说明写英文，只给开发者、AI 和诊断。
2. **机器能确认，不靠猜**：完整编号、对照表、类型、编译器和语法树规则让对错一眼可判；删掉猜语言、猜引用的正则（[决定 89](../../post-anticorruption-roadmap/reference/decisions.md#decision-89)、[决定 90](../../post-anticorruption-roadmap/reference/decisions.md#decision-90)）。
3. **先清零再上锁**：每条新检查先把存量改完再开启，不设历史豁免、不锁数量。

#### 架构

```mermaid
flowchart TB
  subgraph 原文
    PD[平台词典<br/>工作台整句、common.*、workbench.native-*]
    PL[插件词典<br/>业务句、name_text、动作标题、报错句]
    LG[languages.json<br/>语言、默认、方向]
  end
  SDK[开发包 plugin-sdk/ui：唯一取词入口<br/>t / say · listArg / format.list / 日期 / 数字 · 宿主侧 pluginNameWords]
  PD --> SDK
  PL --> SDK
  LG --> SDK
  SDK --> WB[工作台页面：平台整句，空位填插件名]
  SDK --> PP[插件页面：自家词条与 common.*]
  SDK --> EX[宿主报错出口：编号 → 公共句 → 通用句]
  PD -->|构建时直接读| DS[桌面壳：build.rs 生成常量]
  G1[翻译检查（语法树）] -.合并前.-> WB
  G1 -.合并前.-> PP
  G2[开发包类型 / lint:ci] -.合并前.-> EX
  G3[Rust 编译器] -.合并前.-> DS
```

#### 平台开发体系：八道关

| 关卡 | 现在 | 本批补什么 | 归属 |
| --- | --- | --- | --- |
| 1 规范与技能 | 已写「不拼列表、不写二元分支」；[插件开发手册](../../../docs/platform/PLUGIN-DEVELOPMENT.md)把「宿主过滤异语言消息」写成了设计 | 规范手册新节「界面文字归属」；`AGENTS.md` 加一行；插件开发、设计两个 Skill 只链接 | 127-4a |
| 2 起步模板 | 插件 CLI `create` 已生成三语词包、`name_text`、`text_prefix` | CLI 模板加带编号的报错和 `listArg` / `format.list` 示例；创作台草稿骨架改用现行 `ui.locales` 合同 | CLI 归 127-4a，创作台归 [114](../../post-anticorruption-roadmap/reference/batches/114.md) |
| 3 开发包与合同 | `t`、`say`、`defineErrorCodes`（词条参数可选） | 见下表 | 127-4a；报错必填在 104-2 末 |
| 4 本地自测 | 隔离测试工具、`plugin dev` | 翻译检查拆成公共检查器，本地可跑 | 127-4c |
| 5 代码评审 | [molis-code-review](../../../skills/molis-code-review/SKILL.md) 查二元分支、写死地区、报错出口 | 加一条「界面文字归属」原则；评审只看机器查不了的三件事（见下） | 127-4a |
| 6 合并前检查 | 缺译、参数、归属已拦 | 未引用词条与拼编号报错；桌面词条交给 Rust 编译器；`lint:ci` 加「界面列表不硬拼」 | 127-4b、127-4c |
| 7 打包与安装 | `plugin pack` 查声明的词包格式 | 跑同一检查器：缺译、参数不一致拒绝，其余只提示（平台不干涉第三方） | 127-4c |
| 8 运行时出口 | 七步尝试，最后用正则猜原句语言 | 编号 → 公共句 → 通用句；原句只进诊断 | 127-4a 立规则，104-2 删猜测 |

#### 开发包与合同

| 能力 | 改成 | 合同影响 |
| --- | --- | --- |
| 列表格式化 | 开发包 `/ui` 新增列表参数 `listArg` 与 `format.list` / `format.list.text`，语言取自平台；工作台 [`i18n.ts`](../../../apps/workbench/src/i18n.ts) 的同名函数移入后删除；`common.list.separator` 与各插件的 `joiner` 词条删除 | 新增公开函数 |
| 报错的话 | 104-2 补完存量后，`defineErrorCodes` 抛错函数与 `ActionError` 的词条参数改为必填，没有专门的话就显式写 `common.error.<kind>`；代码里的说明约定写英文 | 收紧参数类型，1.0 前按零迁移一次改完全部调用方 |
| 去处声明 | `intake`/`attach` 加 `verb_text`（情境浮条的按钮字），与 `title_text` 同一写法；只给模型读的 `describe` 与 `examples` 不加翻译位，按 §3.3 改英文单份 | 新增可选字段 |
| 插件名 | 不加新能力：清单 `name_text`/`summary_text`、宿主 `pluginNameWords`、跨进程 `plugin_text` 三样已有；官方插件补齐三语 | 无 |
| 翻译检查 | [`scripts/gates/translations.mjs`](../../../scripts/gates/translations.mjs) 的核心拆成工具层公共检查器 | 工具层新包，不进运行时 |

#### 以后怎么调用

- **普通界面句子**：词条写进自己的词典（平台 `workbench.*`，插件用自家 `text_prefix`），三语同 PR 给齐；调用 `t(完整编号, 参数)`，用户原文、数量、插件名都作参数；列表用 `listArg` / `format.list`，日期数字用 `dateArg`/`numberArg`；平台句子里的插件名由宿主用 `pluginNameWords` 读，跨进程传 `plugin_text`。
- **报错**：`defineErrorCodes` 定义错误码，抛错时传英文说明和词条（`common.error.*` 优先）；业务代码不翻译、不 `catch` 后改写文字，出口统一转成人话。
- **桌面原生文字**：平台词典加 `workbench.native-*` 三语词条，代码用 `words::常量`；不再用就删词条，否则 macOS 构建失败。
- 三条硬要求：名字只用来显示，选目标、判权限只看 `plugin_uuid`；用户原文只作参数、不改不截（决定 91）；删引用就删词条，三语一起删。

#### 评审

评审只看机器查不了的：平台词典句子写死插件名（P2，插件同等地位）；用插件显示名做判断（P1）；104-2 完成前新增「原句直接给人看」或猜语言分支（P1，决定 90）。[批次执行手册](../../post-anticorruption-roadmap/reference/batch-runbook.md)第六节硬阻断线 ④ 加「平台词典句子写死插件名」，⑥ 加「删了引用不删词条」。第三方只提供一种语言、措辞风格、给模型的文字与导出正文都不卡。

#### 第三方插件、创作台与对外文档

| 事项 | 内置插件（仓库门禁） | 第三方（CLI 打包） | 创作台（沙箱构建） |
| --- | --- | --- | --- |
| 声明的语言缺译、参数不对 | 拦 | 拒绝打包 | 构建失败，AI 按报告修 |
| 未引用词条、拼编号 | 拦 | 提示 | 提示 |
| 报错不带编号 | 类型不过 | 类型不过 | 类型不过 |
| 只提供一种语言 | 官方插件须三语 | 允许 | 允许，默认只写当前语言 |

创作台（归 114）：草稿骨架现在写的是 `ui: { locales: ["en"] }`，改成 `{ default, available, text_prefix }` 并带 `name_text`；高级设置里给 AI 的开发规范加报错编号、`listArg` / `format.list`、原文只作参数三条；沙箱构建跑公共检查器。对外文档按 127-5 三层归类：`ui.locales` 声明、各处 `*_text`、报错必带编号、声明的语言不缺译属对外硬合同；完整编号、`listArg` / `format.list`、整句不拼接属软建议；平台句子不写插件名、未引用词条拦合并、桌面词条交编译器属仓内规范。

#### 127-4a · 平台句子、报错出口与格式化

- **平台句子里的插件名**：平台词典约 47 条句子写死了插件名。除「交给别处继续」以外，改成整句加 `{plugin}` 空位，名字按插件实际身份和当前语言读出；插件没装或已停用时说「当前没有能接手的插件」；说明和空状态里不点具体插件名，要举例就列当前项目实际装了的插件。顺带把入职「可以接收这些资料的插件」改用 `pluginNameWords`（现在 [`onboarding-takers.ts`](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/apps/local-host/src/onboarding-takers.ts) 用的是未翻译的 `manifest.name`）。
- **交给别处继续不在本项**：角色窗口「到 Coding 继续」写死了 Coding，点击时平台只广播、不指定接手方。这是平台能力，归 [117-2](../../post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-2)；本项不先改一遍。
- **报错出口**：[`ui-error-words.ts`](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/apps/local-host/src/ui-error-words.ts) 按「词条编号（只认公共句或被调用插件自己的词条，不信错误体自称的归属）→ 按错误码找 `common.error.*` → 通用句」给人看的话；代码里的说明只进诊断。猜语言的正则留到 104-2 末删。MCP 与命令行出口清除本机路径属安全底线，保留。[本地协作页](../../../modules/local-collab/public)不再直接显示服务器的 `error.message`，预览数据里写死的成员名改成词条。
- **句子、列表与语言**：半句拼接改整句（如 Todo「状态已改为」）；界面列表拼接（`.join("、")`、分隔词条）改用 `listArg` / `format.list`；技能连接器分类、资料来源、助理任务板里的「非中即英」分支按语言登记取词。场景小词包并回主包，工作台词包删 `format_version`。旧日程对话、旧记忆设置、旧审批界面和旧引导按[决定 84](../../post-anticorruption-roadmap/reference/decisions.md#decision-84)留给各自重写。
- **规范与工具同批**：上面「八道关」里归 127-4a 的规范、Skill、评审 Skill、执行手册与 CLI 模板与本项第一个小 PR 一起合入。

#### 127-4b · 桌面

[#2925](https://github.com/molis-ai/molis-work/pull/2925) 已把桌面壳文字迁入词典。本项做两件事：宿主启动前后实际查看三语的启动失败提示、原生菜单与选目录对话框，只补确认的问题；[`build.rs`](../../../apps/desktop/src-tauri/build.rs) 生成的 `words` 模块去掉整体 `#[allow(dead_code)]`（只在非 macOS 构建放行），未引用的桌面词条由 macOS CI 的 clippy 拦下，只在测试里用的词条删掉或改用真实词条。翻译检查因此不再判断 `workbench.native-*` 的引用，这些键交给编译器。

#### 127-4c · 词典检查

翻译检查已用 TypeScript 语法树读取调用、对照表和清单，但未引用词条只报数、不拦合并，且很多在用的词条因写法被误报：Risk、Work Brief 的取词函数自动补前缀，约 386 处调用的编号是拼出来的。先改写法：删掉补前缀的取词函数，调用处写完整编号；按状态选词改成对照表；清单与内容包里的声明由检查器按结构读取。按模块清零后，把未引用词条与拼编号放进 `health:check` 的问题列表。同时把检查器拆成公共工具，插件 CLI 与创作台沙箱接上。文案巡检 [`audit-ui-copy.mjs`](../../../scripts/audit-ui-copy.mjs) 继续按需运行，术语以 GLOSSARY 为准、插件专名从清单生成。本项排在界面稳定后，与 127-5、91B-4 协调，不阻塞 127-5。

#### 归其他批次

- **104-2**：按模块给约 1,300 处写死中文的抛错补词条编号与三语词条，说明改英文；最后删猜语言正则与「原句照样显示」，并把抛错的词条参数收紧为必填。
- **117-2**：通用「在 `<插件>` 中打开／继续」覆盖角色窗口与外部会话条；插件声明能接什么，能接的插件各一个按钮，名字由插件提供。
- **114**：创作台骨架、给 AI 的开发规范与沙箱检查。
- **127-5**：本节涉及的开发文档在 127-5 统一改成英文单份；127-4 照各文件当前语言写，不写两遍。

#### PRM-10 的验证与交接

- **4a**：隔离环境里改一个插件的名字，平台句子跟着变；停用它，句子改说没有可接手的插件；第三方没给译名时显示原名；带编号的报错在三种语言下都显示具体的话，没编号的显示公共句、诊断里有英文说明，插件冒用别人的词条不生效；中英日各走一遍，句序、列表、导出语言正确，带引号的用户原文完整；两条场景提示在对应状态出现。4a 第一个小 PR 合入即解除 104-2 的依赖。
- **4b**：宿主启动前后实际查看三语菜单、对话框与失败提示；故意加一条未引用的桌面词条，macOS 构建失败。
- **4c**：在[翻译检查用例](../../../tests/translation-check.test.ts)中分别故意新增未引用词条、拼编号调用、删一条译文、写错一个参数，各自失败，恢复后通过；`ui-text-*` 测试改验行为，不锁措辞、不用正则扫源码。
- 各项按独立功能与插件拆小 PR，桌面和检查分开交付；全站切换语言的整体体验由 126-3 本人验收。误删词条时用同一个变更恢复各语言词条与读取路径。
- **已核对（2026-12-12）**：T-76 逐项复查了 [BL-b16-language-hardcoding-residual](../../backlog/BL-b16-language-hardcoding-residual.md)：日期、选择器语言回退、Pages／Jelly／表单填写页的导出与打印 `lang`、PPTX 的 `lang` 已按当前语言；仍在的按归属移交——人看得到的中文报错归 104-2，给模型的中文材料归 127-2，存下来的字符串（记忆来源与原因、Schedule 操作标题、助理工作标题）要改合同存词条引用，另立后续。T-83：场景小词包只有两条，已并回主包（#3127）；`horizontal/blueprints` 的「草稿」指保存下来、预览后再采用的场景草稿，与文案无关，本项不改产品行为。

### 3.9 存量删除与方案对齐：交给 113，本批不重复做

- 113 负责删除：旧创作台的 8 个挂载章节、22 个提示词文件、8 条角色提示词、`choice-prompts.ts`、创作台旧词条、回放脚本与夹具、`tests/fixtures/replay-plugins/*/release/prompts.json`；签名、版本、草稿与发布双轨；Character 三层版本与恢复；技能的签名、版本与工坊 CAS；约 170 个旧词条和约 25 个旧错误码。
- 对齐规则：凡是改合同的 PR，同一个 PR 里改 Skill、CLI 模板（`tooling/plugin-cli/src/create.ts`、`sample-source.ts`）、`examples/plugin-sample`、22 份内置 Manifest 和相关手册；文档只写已经落地的代码，不提前写终态。

### 3.10 插件怎么声明提示词：只剩一种写法

现在有两条路：内置插件用 `readNativeMarkdown` 加 `PluginDefinition.instructions`；创作台生成的插件靠 AST 读源码里的 `export const prompts=[…]` 字面量（`installed-plugin-prompts.ts`），版本还按发行版推算。这违背「插件完全一致、零特殊逻辑」。

- 统一为：插件包里放 `prompts/<id>.md`（一份正文），Manifest 里一个 `prompts` 块声明 id、类别、`reply_language` 和标题词条键。官方、本机自造、创作台生成、第三方插件都一样，由插件运行时读取并交给新包登记。
- 删掉 `export const prompts` 的 AST 读取和按发行版推算版本；`model.generate` 只认已声明的 id，这条校验保留为构建期提醒。
- 平台对提示词正文定的字数上限（SDK 读正文 20,000 字、生成插件 8,000 字）属于业务上限，改成按所选模型的上下文窗口派生，只留防内存爆的物理上限。单次调用写死的 `maxOutputTokens`、超时（`host-complete-text.ts:218`、`installed-plugin-model.ts:26-27`、`model-draft.ts`）归 104-1 和 113-6 的动态派生，本批不重复。
- Shelf 已经按决定 66 归平台，它的提示词主人从 `SHELF_PLUGIN_ID` 改为 `system:shelf`。

### 3.11 创作台、角色与技能（接 114）

114 已经定了：创作台对用户只露一个创作助理，设计、前端、后端、QA、迁移五个成员是子代理，每个成员由一个平台 Character 定义，含提示词、技能、可用工具和模型；Advanced Settings 能按角色分别改。Character 与角色模板合同（`packages/contracts/src/modules/characters.ts`）有 `instructions`、`host_tools`、`action_tools` 和 `skills`；`skills` 与插件角色一样写成 `SkillRef`（`{ source, skill_id }`，2026-12-14 用户定统一），正好接得上。

- **规范按成员拆成技能。** 把 `skills/molis-plugin-dev`、`skills/molis-design-ui`、`skills/molis-prologue-ai` 重组成随系统自带的技能包（英文单份，见 3.12），每个成员的 Character 用 `skills` 引用自己那几份，需要时经技能目录按需读取。建议的对应关系（114-1 定稿）：

| 成员 | 引用的技能（来自现有章节） |
| --- | --- |
| 创作助理 | 总览与选路（`SKILL.md`）、Manifest 要素与 S01～S22（`elements.md`）、样例（`examples.md`）、技能与能力包（`skills-and-kits.md`） |
| 设计 | 体验标准（`generated-experience.md`）、跨表面串联与文案（design-ui `flows-and-plugins.md`）、动效与反馈（design-ui `motion-and-feedback.md`） |
| 前端 | 插件界面（`ui.md`）、界面文字与外观（`text-and-appearance.md`）、令牌与组件（design-ui `tokens-and-typography.md`、`components-and-mechanisms.md`、`catalog-and-prototypes.md`）、情境与放置（`contextual.md`、`placement.md`、`files.md`） |
| 后端 | 动作与能力（`capabilities.md`）、SDK 与存储（`authoring.md`）、分区与推送（`partitions.md`）、同步、状态机、搜索、集成、连续工作（`sync.md`、`state-machine.md`、`search.md`、`integrations.md`、`continuity.md`）、AI 能力（`generated-ai.md` 与 `molis-prologue-ai`） |
| QA | 沙箱自测与评审（由 design-ui `review-and-gates.md` 和 `generated-code.md` 的测试部分重写）；不写代码 |
| 迁移 | `supersedes` 可选迁移工具的用法。现在没有这一章，要新写 |

- **不再硬挂章节。** 旧 `apps/local-host/src/plugin-builder/skill.ts`（含 `CHAPTERS` 章节表、每组 20,000 字上限和内容哈希版本）已随 `113-5` 删除，本步复核零残留并同步改 `installer/home-contract.ts:15` 的必需文件清单、`installer/npm-package.ts:107` 的链接改写和 `.cursor/skills` 链接。`host.md`（内置插件接线）只给仓库维护者，不进任何成员的技能。
- **Advanced Settings 即可改的提示词。** 每个成员的默认指令和 Advanced Settings 的七组标准（`renderStudioStandardsPrompt` 的默认文字）都登记在新包里，类别 `editable`，英文单份；用户在设置里按角色看、按角色改。旧 `implement.md` 里的「防线前移」段和 `ui.md` 的质量线是现成素材。
- **组件板给 Agent 读的清单。** 生成插件可以自绘界面，平台只提醒用组件板；为此需要一份机器可读的组件清单，放进前端成员的技能资源里（盘点发现现在没有）。
- **本批与 114 的分工。** 本批提供新包、技能包的英文化与重组框架、Character 接口；114-1 写五个成员与创作助理的正文、定稿技能对应关系、新写迁移技能。

### 3.12 开发文档改英文

- **范围**：`AGENTS.md`（`CLAUDE.md` 仍只写 `@AGENTS.md`）；`skills/` 三套开发 Skill；`docs/platform/`、`docs/system/`、`docs/horizontal/`、`docs/cli-and-development.md`、`docs/prompts/`、`tooling/gates/README.md`、`scripts/gates/README.md`；各包 `README.md` 的「开发要求」；`.cursor/rules/*.mdc`；两份 `agents/openai.yaml`。
- **不在范围（待确认）**：`specs/` 与路线书（规划与历史记录）、`docs/product-operations/`（对外运营材料，面向中文市场）、`PRODUCT.md`、`docs/releases/`、根目录 `README.zh.md`。
- **做法**：一份英文，删掉现有半套 `.en.md`（如 `capabilities.en.md`、`ui.en.md`、`NETWORK.en.md`、`cli-and-development.en.md`），不再双语维护。
- **和 113 的关系**：113-1～113-8 本来就要终态重写三套 Skill 和二十多份手册；建议凡是 113 重写的文件，直接写成英文终稿，避免写两遍。113 没碰的文件在本批转。
- **顺带去重**：`DESIGN.md` 和 `molis-design-ui` 九章、`ui.md` 质量线和 design-ui 重复的部分，转写时合成一处。
- **顺带修正**：`packages/storage/README.md:28` 写的 `FULL synchronous` 改成 `NORMAL`；`capabilities.md:30-36` 旧委托一节、`host.md:84` 的平台业务大小上限删掉；全仓全部过渡头注在终稿里摘除。

### 3.13 安全底线对照

| 底线 | 本方案里要守住的点 |
| --- | --- |
| `C-05` 指令与数据分层 | `fencedMaterials` 与材料声明、会话间传信的封套说明、Character 导入前言都登记为 `internal`，改成英文后语义不变；记忆写入不向 `horizontal/memory/src/text.ts:87-98`（`INSTRUCTION_SHAPES`，已按决定 78 排入 `116-2` 整删）增补日文脆正则，改为验证中/英/日文不可信输入均严格走结构化来源分级＋模型永不自批（仅入 `candidate`）守 `C-05` |
| `C-02` 密钥隔离 | 提示词正文和改写里不放密钥；导出、同步沿用现有过滤 |
| `C-09` 取消后零写入 | 被取消的调用不再写入 `prompt_uses` 或其他业务数据。例外仅限 C-09 已列明的项目，沿用现有 `beforeEffect()` 规则 |
| `S-prompt-commands` | `/命令` 文件仍只读、不跟随链接，不进新包 |
| `S-protected-prompt-override` | 改名并入 `internal` 的规则：不展示、不导出，写入一律拒绝；安全测试改断言「不展示」 |
| `S-13`、`S-66` | 双通道上线时同步更新这两条的测试断言（104-1 已列） |

### 3.14 四类分工：场景能力收口到 Skill

**判断标准**：看「谁决定什么时候用它、它写的是什么」。

| 类 | 判断标准 | 形式 | 谁能改 | 怎么进模型 |
| --- | --- | --- | --- | --- |
| ① 系统运转 | 平台机制本身，用户不需要改 | `internal` 提示词 | 不展示、不可改 | 平台在固定位置拼进去 |
| ② 角色本身 | 这个角色是谁、职责、工作方式，以及必须遵守的硬规则 | 角色提示词（`editable`；用户自建的是 `user-owned`） | 用户可改 | 每轮的 base / role 层 |
| ③ 场景能力 | Agent 自己判断什么时候需要，内容是方法、规范、配方 | **Skill**，装配给 Character | 按技能目录的规则 | 技能目录列句柄，用到时按需读取 |
| ④ 能力内部的单次调用 | 代码在固定时机调用，输入输出有固定结构，没有 Agent 来挑 | 登记的指令提示词（`editable`） | 用户可改 | `resolve()` 双通道；需要方法时引用一份 Skill 正文 |

**四条规则**

1. **角色提示词只写身份、职责、工作方式和硬规则。** 场景知识一律搬出去做成 Skill。角色提示词因此变短、变稳定，缓存命中更好。
2. **硬规则不进 Skill。** 安全边界、不能做的事、确认方式、输出必须满足的结构，留在 ① 或 ②。Skill 要模型自己去读，读不读不保证。
3. **一份正文只写一处。** 同一种方法既要给 Agent 用、又要给代码按钮调一次（比如 Shelf 的总结、翻译），正文写成 Skill；④ 那条路的指令只写调用说明，并引用同一份 Skill 正文。引用由 `apps/local-host` 的装配层从技能目录取正文、交给 `resolve()`；`horizontal/prompts` 不反向依赖技能目录。
4. **装配走角色与 Character，官方与第三方一样。** 平台模块的场景方法由主人自己登记（`apps/local-host/src/agent-definitions/host-methods.ts`：个人助理的在 `apps/local-host/methods/`，Shelf 的在 `modules/shelf/methods/`），技能目录把它们列为宿主自带内容，平台代码不点名任何内容包；插件的场景技能用 Manifest 的 `methods` 声明。插件角色（`agent.roles[].skills`）和 Character（`skills`）都用 `SkillRef`（`{ source, skill_id }`）引用。个人助理、Coding 的角色、114 的创作台成员、用户自建 Character 都用同一种方式装配（2026-12-13 用户拍板，127-3 落地）。

**对现有提示词的影响**：附录 B 逐条归类。主要动作有三件：

- 从 `assistant-base` 和 `coding-base` 里搬出「项目资料用法」「服务接入」两段，做成平台 Skill，两个角色都装配。（原 `board-wait` 拆 Skill 已按[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78)取消，任务板与等待规则——含[决定 79](../../post-anticorruption-roadmap/reference/decisions.md#decision-79) 新增的父子默认 `board-wait(all, settled)` 攒批与三类早醒规则——统一收归 113 的唯一 `internal` 任务板提示词，绝不重复写入 `editable` 角色提示词。）
- 把 `coding-background`（纯后台命令与检查器用法，不重复任务板规则）整份改成 Skill。
- Shelf 21 条配方、Pages 写作助手、Todo 整理方法、提交说明规范、技能起草方法的正文写成 Skill，原来的按钮或单次调用引用它。

## 四、先写进 113-1 的几条（已于 2026-11-30 落盘，不等本批开工）

1. **已落地**：新增[决定 74](../../post-anticorruption-roadmap/reference/decisions.md#decision-74)，记录 G-1～G-12 以及「四类合三类」对决定 67 ④ 的修订；并明确 `113` 不引入过渡布尔字段 `internal?: true`，由 `127-1` 一次完成三类 `class` 与正文哈希合同切换。
2. **已落地**：`PACKAGE-BOUNDARIES.md`、`SSOT-MATRIX.md` 已标明提示词将于第 127 批升格为独立包 `horizontal/prompts`、技能目录不变；`SSOT-MATRIX.md` 中 `horizontal/plugin-studio` 的草稿归属与无发布版本口径已随 113/114 更新。
3. **已落地**：「受保护提示词只读可见」与 §5.9 第 3 条的冲突已按 §5.9 与决定 74 统一（`internal` / 原 `protected` 不在设置页展示、不导出，保留四路写入拒绝），同步更新 `PROLOGUE-AI.md`、`skills/molis-prologue-ai/SKILL.md`、`S-protected-prompt-override.md`；测试随 `113` U 线与 `127-1` 改。
4. **已落地**：决定 67 的旧护栏（如「补中英双语」「升 version」「进 `WORDING_HISTORY`」「`protected` 只读可见」「四类」）已在 `batch-runbook.md`、`development-workflow.md`、`docs/prompts/repository-systematic-review.md` 以及 24 份批次文件中的有效约束段按决定 74 更新（已合入批次的历史执行日志不篡改）。
5. **已落地**：`113.md` 与 `slimming-and-unified-permissions/spec.md` 已写明 `113-5` 删旧创作台时不迁移其 22 个提示词和 8 条角色提示词，`114` 直接在 `127` 新包上重写。
6. **已落地**：`113.md` 与 `slimming-and-unified-permissions/spec.md` 已写明凡 `113` 终态重写的 Skill 与开发手册直接写英文单份终稿（G-11）。
7. **已落地**：`AGENTS.md`、`.cursor/rules/plugin-dev-skill.mdc`、`skills/molis-design-ui/review-and-gates.md`、`skills/molis-prologue-ai/SKILL.md` 中「先跑 `studio:replay`」「改正文升版本 / 追写 `WORDING_HISTORY`」的旧要求已对齐 `113-2`/`113-5` 退役与决定 74 哈希口径。
8. **已落地并经 `113.1` 收口（[决定 87](../../post-anticorruption-roadmap/reference/decisions.md#decision-87)）**：`113`/`113.1` 已完成 3 份英文核心手册、3 套开发 Skill 与提示词文档终态改写，并清空全部现役文档的过渡头注、同步更新 `docs/platform/STORAGE-AND-EXCHANGE.md` 与 `README.zh.md` 去除旧升级链及库版本拒开口径；其余尚未英文化的中文开发手册与包 README 按决定 87 的 `G-11` 接力口径统一在 `127-5` 收口为英文单份。

## 五、本批的拆分与先后

| 步骤 | 内容 | 前置 |
| --- | --- | --- |
| P1 合同与包骨架 | 改 `model-prompts.ts`、`agent-definitions.ts` 合同（去版本、三类、单正文、`reply_language`、词条键）；建 `horizontal/prompts` 的登记、解析、哈希、`compose` 与模板参数 | 113 合入 |
| P2 搬迁 | AgentDefinitions 的提示词部分与 Character 指令正文搬进新包；设置页、导入导出、同步改接新包；删旧表 | P1 |
| P3 插件声明统一 | Manifest `prompts` 块与 `prompts/<id>.md`；删生成插件的 AST 读取；Shelf 改 `system:shelf` | P1 |
| P4 英文化 | 按现役登记和实际请求核对单份英文提示词、方法与系统技能。历史 84 对和 42 个技能用于对账。仅 `follow` 注入一次，`none` 不注入，职责用登记英文。目录按本轮工具结果预算分页，保持原顺序、完整说明与可用性。单项超限按需读，撤权后不可续读 | P2、P3 |
| P5 补登记 | 由主人维护正文，宿主按登记键装配与记账。3.7 现役调用按实际发送路径核验。按结构化事件分支，角色传登记职责。待退役项遵循决定 84 R-03 | P1 |
| P6 去重与不把关 | 依 3.5、3.6 复用正文并保留改写。压缩沿用共享快照协议，收尾核对留给 `62-4A` 退役 | P4 |
| P7 角色与技能框架 | 开发 Skill 重组成技能包（英文）；复核已于 `113-5` 删除的 `skill.ts` 硬挂载零残留；Character 接口就绪 | P4；与 114-1 衔接 |
| P7b 场景能力收口 | 按附录 B（对齐决定 76／77／78）把场景知识搬出角色提示词、做成 Skill，并给个人助理、Coding、Todo 的 Character 装配（Schedule 已收口为纯后台定时触发器，不再配人用日程角色）；④ 类指令改为引用 Skill 正文 | P4、P7 |
| P8 界面文案侧 | [§3.8](#38-界面文案侧不进包统一规则与工具)（决定 97）：127-4a 规范、开发包、模板与评审，平台句子与报错出口；4b 桌面；4c 词典检查与公共检查器 | 113-8 后 4a、4b 可与 P2～P7 并行；4c 在界面稳定后启用；报错存量与猜语言正则归 104-2，交给别处继续归 117-2，创作台归 114 |
| P9 开发文档英文化与收尾 | 3.12；`AGENTS.md`、PROLOGUE-AI、三套 Skill、PACKAGE-BOUNDARIES、SSOT、GLOSSARY、包 README 对账 | 各步同批改，最后对账 |

和其他批次的关系：

- **104-1**：调用点迁移和备用模型仍归 104。双通道组合和 `reply_language` 字段由本批提供，104-1 直接用，不再另定 `reply_language_policy`。顺序是 113 → 本批 → 104。
- **114**：五个成员与创作助理的正文、技能对应关系定稿、迁移技能在 114-1 写，登记到本批的新包，英文单份。
- **63-2 / 114-3**：评测准则的说明文字（`horizontal/evaluation/src/rules.ts`）只有中文、带 `evaluator_version`，归评测那一批改。
- **110、111、可选组件指引（[决定 84](../../post-anticorruption-roadmap/reference/decisions.md#decision-84) R-02/R-05）**：`127-1` 排在 `110` 之后（与 `111` 并行），避免 `prompt-overrides-replica.ts` 与 `character_drafts` 写两遍；`127-5` 排在 `111-3b` 之后，按当时已落地的组件和 UI 文档收口。

## 六、验收标准

| 编号 | 标准 |
| --- | --- |
| PRM-01 | 仓内发给模型的每一段平台文字，都能在新包目录里查到 owner、id 和类别；登记门禁没有新增豁免 |
| PRM-02 | 设置页只列 `editable`；`internal` 不在列表和导出里出现，保存、重置、导入、同步一律拒绝 |
| PRM-03 | 每个提示词只有一份正文；没有 `.en.md` / `.ja.md` 双份；合同里没有提示词 `version`，也没有 `@version prompt.*` |
| PRM-04 | 日语界面下，Agent 轮次和单次调用的请求里都有回复日语的那一行；结构化抽取和指定目标语言的翻译没有 |
| PRM-05 | 改写一次，zh、en、ja 三种界面都用这份改写，回复语言跟随各自界面 |
| PRM-06 | 默认正文变了以后，已改写的提示词显示「默认有更新」，可对比、可恢复；改写后 Sessions 的建议缓存失效 |
| PRM-07 | 提示词编辑、项目上手、Cognia 不再拒存或退回，只给提醒 |
| PRM-08 | 平台代码不再拿译文前缀做逻辑判断；人设句不再出现中文名或机器 id（评审核对，不写源码正则测试） |
| PRM-09 | 压缩共用基础正文并保留角色侧重。Shelf 公共前言只注入一次。合成两种篇幅共用一份改写，翻译四个目标语种共用另一份，两者互不覆盖。每次请求携带当次所选项。收尾核对由 62-4A 退役 |
| PRM-10 | 平台词典不写死插件名（交给别处继续除外，归 117-2），`apps/mcp`、`modules/local-collab/public` 与 SDK 的界面文案走词典，无新增二元语言分支；报错出口按编号 → 公共句 → 通用句；未引用的桌面词条由编译器拦，未引用词条与拼编号由翻译检查拦；按 §3.8 验收 |
| PRM-11 | `AGENTS.md`、开发 Skill、开发手册是英文单份，与代码同批改完，没有过渡头注 |
| PRM-12 | 官方、创作台生成和第三方插件用同一种方式声明提示词，设置页里看起来没有区别 |
| PRM-13 | 114 能把五个成员和创作助理登记成 Character：指令在新包里、技能引用技能包，设置页按角色可看可改（接口就绪；正文归 114） |
| PRM-14 | 插件停用后，它的提示词仍可查看和改写；卸载后不再列出；重装后用户的改写还在 |
| PRM-15 | 含中/英/日文注入载荷的不可信输入严守 `C-05` 结构化来源分级与模型永不自批（仅入 `candidate`，不凭脆正则拦截；不向待 `116-2` 整删的 `INSTRUCTION_SHAPES` 增补日文正则） |
| PRM-16 | 附录 B 里归为 ③ 的内容不再出现在任何角色提示词里，只在 Skill 里写一处；对应 Character 装配了它 |
| PRM-17 | 同一种方法给 Agent 用和给按钮调一次时，读的是同一份 Skill 正文 |
| PRM-18 | 硬规则（安全、禁止事项、确认方式、输出结构）仍在 ① 或 ② 里，搬 Skill 后行为不变 |

## 七、风险与待确认

- **中文用户在设置页看到英文正文**：G-4 已接受。缓解办法是标题、用途、分组照走三语，并说明「正文为英文，回复语言跟随界面」。
- **英文正文以谁为准**：现在中文是主写语言，有 6 份英文是压缩改写（`coding-base`、`coding-background`、`todo.organize.basic`、`todo.organize.organizer`、`todo-organizer`、`plugin-builder.designer`），`contextual.next` 中英还不一致。合并时以中文版为准重写英文，不直接沿用 `.en.md`。工作量约 84 份提示词加 42 个技能。
- **转英文时顺带对齐内容**：现有正文里有与决定 70 不一致的句子，比如「每条命令都要用户审查」（`coding-base`、`coding-builder`、`coding-coordinator`）、「由系统向用户展示准确参数并确认」（`assistant-base:12`）、「不保存为新版本」「草稿」（`skills.revise`）、「版本和生效规则」（`assistant-work:10`）。权限相关的句子要等 113-3 定下统一权限模型再写。
- **开发文档改英文工作量大**：三套 Skill 约 40 份、开发手册三十多份、97 份包 README。和 113 的终态重写合并做最省；`specs/` 与路线书是否也改，待确认。
- **场景能力搬进 Skill 后，模型可能不读**：靠规则 2 兜住（硬规则不搬）；搬之前对比一次搬前搬后的真实对话（在隔离 Home 里用 MiniMax 跑），确认方法类内容按需读取的效果不变差。
- **技能试跑**：`skills.trial` / `skills.trial-judge` 的去留看 113-5 对技能工坊的处理；保留就登记进新包。
- **包名**：`horizontal/prompts` 是暂名，待确认。
- **四类合三类**：属于对决定 67 的修订，已写进决定 74。
- **存储位置**：随 113-4 的 Home 存储收敛定。
- **与 110、111 的先后**：并行（2026-11-30 定）。
- **上游 SDK**：人设模板不改上游，只改 Molis 传的参数；Skill / Character 的 `version` 字段上游 `molis-prologue` 已在 `#162` 移除，随 `113-7` 换包进入 Work，本批无需再固定传 1 或另改上游。
- **动作合同已核准。** 依照 `packages/contracts/src/platform/actions.ts` 使用已有的语义、身份与显示字段，见第 3.3 节。

## 附录 A：盘点问题追溯表

盘点里的每一项发现在这里有去处，「来源」指[盘点](inventory.md)的章节。「去处」写本方案的章节，或者交给哪一批。

| 编号 | 盘点发现 | 来源 | 去处 |
| --- | --- | --- | --- |
| T-01 | 创作台挂载的 8 章与 8 条提示词属于旧 10 阶段流水线 | 一 §0.3 | 113-5 删；3.11 由角色技能接替 |
| T-02 | `skill.ts` 写死章节表、每组 20,000 字上限、内容哈希当版本、ja 回落中文 | 一 §2 | 3.11 |
| T-03 | Skill 写零签名无版本，合同、CLI 模板、样例仍强制 | 一 §0.2、§4 | 3.9 对齐规则 |
| T-04 | `studio:replay`、`content-versions` 被多处写成必跑 | 一 §0.5 | 四.7 |
| T-05 | 30 份文档带过渡头注，113-8 只算 21 份 | 一 §5.1 | 四.8、3.12 |
| T-06 | `capabilities.md` 旧委托、`host.md:84` 平台业务上限 | 一 §1.1 | 3.12 |
| T-07 | 系统技能 `version: 2`、包版本、发布者、伪签名、两处存放 | 一 §3 | 3.4、113-5 |
| T-08 | 系统技能无 ja 正文 | 一 §3 | G-9、P4 |
| T-09 | plugin-cli 命令与 README 仍有签名、版本 | 一 §4 | 113-5 ④；3.9 |
| T-10 | 组件板没有给 Agent 读的清单 | 一 §4 | 3.11 |
| T-11 | `.cursor/rules` 引用回放和不存在的文件；`agents/openai.yaml` 过时 | 一 §1.4 | 3.12、四.7 |
| T-12 | 包 README 仍写信任分级、Seatbelt、Character 版本、`FULL synchronous` | 一 §6 | 3.12 |
| T-13 | 评审提示词要求「补中英双语」「升 version」 | 一 §5.2、二A §5 | 四.4 |
| T-14 | 决定 67 旧护栏散在 24 份批次文件 | 本次核对 | 四.4 |
| T-15 | `DESIGN.md` 与 design-ui 九章、`ui.md` 质量线重复 | 一 §5.2 | 3.12 |
| T-16 | 24 处加载点写死 `["en"]`，日语回落中文 | 二A M1/M2 | G-4、P4 |
| T-17 | 单次调用不注入回复语言 | 二A M3 | 3.3 |
| T-18 | 登记合同要求 `version` | 二A M4 | 3.2 合同、3.4 |
| T-19 | 86～88 条 prompt 版本与 106 处 `@version` | 二A M5 | 3.4 |
| T-20 | 门禁测试的版本锁、`WORDING_HISTORY`、依赖待删文件 | 二A M6、二B §0 | 3.7 门禁 |
| T-21 | `protected` 零使用，口径与 §5.9 相反 | 二A M7 | 3.2 类别、四.3 |
| T-22 | `prompt-sections.ts` 正则拒存 | 二A M8 | 3.5 |
| T-23 | 设置页显示插件版本与签名 | 二A M9 | 3.2 设置页、113-6 |
| T-24 | 提示词正文 20,000 / 8,000 字平台上限 | 二A M10 | 3.10 |
| T-25 | `shelf.translate.en.md` 命名陷阱 | 二A M11 | P4（单份正文后不再有语言后缀） |
| T-26 | 材料声明只有中文 | 二A M12 | 3.7 |
| T-27 | 正文与决定 70 权限口径不一致（「每条都要审查」等） | 二A §1、§4 | 七 |
| T-28 | `contextual.next` 中英分歧；6 份英文是压缩改写 | 二A §6.5 | 七 |
| T-29 | compaction、ending-review、Shelf、Schedule、项目资料段重复 | 二A §6.3 | 3.6 |
| T-30 | Dataset、PPT 结尾重复声明「以下 JSON 是用户数据」 | 二A §4 | 3.6 |
| T-31 | 正文里写死运行时数值（子任务 20 轮） | 二A §4 | 3.2 模板参数 |
| T-32 | 正文首行被代码当标题用 | 二A §4 | 3.5 |
| T-33 | 检查器 id 带 `@1` | 二A §4 | 3.4 |
| T-34 | `skills.draft` 写死 `"coding"` | 二A §1 | 3.8 |
| T-35 | Sessions 拿版本当缓存键 | 二A §1、二B §1 | 3.4 |
| T-36 | onboarding 8000 字退回、Cognia 无引用不保存 | 二A §1、§4 | 3.5 |
| T-37 | 技能试跑与裁判的去留 | 二A §1 | 七 |
| T-38 | 开发用提示词（goal-prompt、派单提示词）散在 specs | 二A §5 | 不处理（开发用、一次性），派完归档 |
| T-39 | 改写不分语言 | 二B §0 | G-5（一份覆盖，按设计不分） |
| T-40 | 单人 CAS 拦保存 | 二B §0 | 3.2 改写 |
| T-41 | 导入预览 30 分钟人工 TTL | 二B §0 | 3.2 导入导出 |
| T-42 | 没有 Home 目录时绕过改写 | 二B §0 | 3.2 无旁路 |
| T-43 | `title` / `purpose` 写死中文，`.join("、")` | 二B §0、§1 | 3.2 合同、3.7 |
| T-44 | `SignedAgentReference.publisher_signature` | 二B §0 | 3.2 合同、113-5 |
| T-45 | 单通道拼接，双通道未落地 | 二B §0 | 3.2 解析、104-1 |
| T-46 | 生成插件提示词走 AST 字面量、按发行版推版本 | 二B §0 | 3.10 |
| T-47 | 角色名写死中文并进入人设句 | 二B §1、§3 | 3.3 第 4 条 |
| T-48 | agent-host 约 20 个文件未登记的中文模型文字 | 二B §2 | 3.7 |
| T-49 | 拿中文前缀做逻辑判断 | 二B §2 | 3.7 |
| T-50 | `model-draft.ts` 自己维护三语任务行 | 二B §2 | 3.7 |
| T-51 | Goals 发给外部 AI 的指令未登记 | 二B §2 | 3.7 |
| T-52 | 判断规则题面外壳文字 | 二B §2 | 3.7；双轨归 113-5 |
| T-53 | 记忆注入筛查不认日文（原 `INSTRUCTION_SHAPES`） | 二B §2 | 3.13（不增补脆正则，改验 `C-05` 结构化来源分级＋仅入 `candidate`，原 `INSTRUCTION_SHAPES` 交 `116-2` 整删） |
| T-54 | 评测准则说明只有中文、带版本 | 二B §2 | 五：交 63-2 / 114-3 |
| T-55 | 模型侧中英混用，英文描述里夹中文例子 | 二B §2 | 3.3 |
| T-56 | SDK 人设句「You are 中文名. 机器 id」 | 二B §3 | 3.7 |
| T-57 | SDK 合同要求 Skill / Character `version` | 二B §3 | 七 |
| T-58 | `vendor/prologue-sdk/README.md` 堆着历史段 | 二B §3 | 113-8 |
| T-59 | Character 三层版本、恢复、未走统一权限 | 二B §4 | 113-5；3.2 谁能修改 |
| T-60 | 内置角色模板来自旧创作台发行版，114 五个角色还没有 | 二B §4 | 3.11、114-1 |
| T-61 | 用户技能包签名、版本、CAS | 二B §4 | 113-5、113-6 |
| T-62 | `/命令` 的平台限额与中文标题 | 二B §4 | 3.1（不进新包）；限额是否保留待确认 |
| T-63 | Coding 方法的名称与摘要中文、带版本 | 二B §1 | 3.7、3.4 |
| T-64 | Shelf 提示词主人仍是插件 id | 二B §1 | 3.10 |
| T-65 | Todo organizer 拼接靠猜 | 二B §1 | 3.5 |
| T-66 | 平台词包里的签名、升级、信任、草稿类词条 | 三 A | 113-8 |
| T-67 | 平台词包点名插件 | 三 A | 3.8 |
| T-68 | 词包 `format_version` 必填 | 三 A | 3.8 |
| T-69 | 场景子包只有 2 键 | 三 A | 3.8 |
| T-70 | 二元语言分支与写死 `zh-CN` | 三 A | 3.8 |
| T-71 | 界面文字里的 `.join("、")` 147 处、SDK 校验消息纯中文 | 三 A | 3.8 |
| T-72 | Rust `tr(zh,en,ja)` 约 180 处 | 三 A | 3.8 |
| T-73 | 翻译门禁只报死键；Risk、Work Brief 比例异常 | 三 B | 3.8 |
| T-74 | `audit-ui-copy.mjs` 禁「子代理」「Characters」、写死插件专名 | 三 B | 3.8 |
| T-75 | `ui-text-*` 测试锁字面量 | 三 B | 3.8 |
| T-76 | `BL-b16-language-hardcoding-residual` 待办与现状漂移 | 三 B | 3.8（已核对） |
| T-77 | GLOSSARY 十余个旧词条 | 三 C | 四.8 |
| T-78 | `STATE-VOCABULARY.md` 的 `quarantined` 是否还在终态 | 三 C | 待确认，113-5 对账 |
| T-79 | 报错转译用正则猜英文句 | 三 D | 3.8 |
| T-80 | 约 25 个旧错误码 | 三 D | 113-8，三语词条同批删 |
| T-81 | `error-owners.json` 写死插件名 | 三 D | 113-2 删门禁 |
| T-82 | 设置帮助、上手引导文案点名插件 | 三 E | 3.8 |
| T-83 | 场景包机制在、内容空，blueprint 草稿概念 | 三 E | 3.8（已核对） |
| T-84 | `PRODUCT.md` 创作台段是旧说法 | 三 F | 114 落地后改 |
| T-85 | `README.zh.md` 无头注、写「版本不符即拒绝打开」 | 三 F | 四.8 |
| T-86 | `SSOT-MATRIX.md:278` | 三 F | 四.2 |
| T-87 | `docs/product-operations/*` 旧口径 | 三 F | 四.8；不在英文化范围 |
| T-88 | `docs/releases/POLICY.md` 升级策略一节 | 三 F | 113-2 |
| T-89 | `server/public` 纯中文、含样例人名 | 三 F | 3.8 |
| T-90 | Manifest 名称只有 7 个多语、能力描述是中文字面量 | 三 G | 3.8 |
| T-91 | 22 份 Manifest 仍带签名、版本、`consumes` | 三 A | 113-5；3.9 |
| T-92 | 内置角色 `BuiltinRole.version` | 三 G | 113-5 / 113-6 |

## 附录 B：现有提示词按四类归类

旧创作台的 22 个文件随 113-5 删除，不列；114 的成员按 3.11 处理。

| 现有提示词 | 位置 | 归类 | 处理 |
| --- | --- | --- | --- |
| `assistant-base` | `apps/local-host/prompts` | ② 角色（含 ③ 内容） | 保留身份、依据与信任、执行与纠正、撤销、表达；「项目资料用法」「服务接入」两段搬成平台 Skill（原 `board-wait` 及决定 79 父子默认 `board-wait(all)` 攒批统一收归 `agent-host` 唯一 `internal` 任务板提示词，不另拆 Skill、不写进角色提示词，[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78)／[决定 79](../../post-anticorruption-roadmap/reference/decisions.md#decision-79)） |
| `assistant-delegated`、`assistant-thread`（`assistant-main` 已于 2026-12-01 删，并进 `assistant-work`） | 同上 | ② 角色 | 保留 |
| `assistant-work` | 同上 | ② 角色 | 保留分工规则；「长期内容放哪里」的方法如果变长再拆成 Skill |
| `compaction-stretch`、`compaction-page`（[决定 131](../../post-anticorruption-roadmap/reference/decisions.md#decision-131) 把原来的 `compaction` 分成两份）、`assistant-compaction`、`coding-compaction`、`plugin-studio-compaction` | `horizontal/agent-host/prompts`、`apps/local-host/prompts`、`plugins/native/coding/prompts`、`horizontal/plugin-studio/prompts` | ① 系统运转 | `127-2` 统一英文正文，[`62-1A`](../../post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-1) 以平台快照要求（T1）配合 Manifest 声明的角色侧重（T2） |
| `assistant-ending-review`、`coding-ending-review` | 同上 | ① 系统运转（`62-4A` 后退役） | 保留现状，不合并、不精修。按[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78) ⑤，`62-4A` Goal `verifier` 落地后隐藏二次大模型裁判退役（仅留确定性伪造 ID 清洗） |
| `reply-language` | `apps/local-host/prompts/reply-language` | ① 系统运转 | 改成一份英文模板 |
| `contextual.next`、`contextual.surface` | `apps/local-host/prompts` | ④ 单次调用 | 保留为指令 |
| `contextual.draft` | 同上 | ④ 单次调用 | 保留为指令 |
| `knowledge.organize`、`knowledge.locate` | 同上 | ④ 单次调用 | 保留为指令 |
| `memory.extract`、`memory.tidy` | 同上 | ④ 单次调用 | 保留为指令 |
| `onboarding.notes`、`onboarding.proposal` | 同上 | ④ 单次调用 | 保留为指令 |
| `sessions.attribution.suggest` | 同上 | ④ 单次调用 | 保留为指令 |
| `skills.draft`、`skills.revise` | 同上 | ④ 单次调用 | 指令只写输入输出；「怎么写好一个技能」的方法写成 Skill（可并入现有 `meta-domain-pack-builder` 一类），两边引用 |
| `skills.trial`、`skills.trial-judge` | 同上 | ④ 单次调用 | 去留看 113-5；保留就登记 |
| `coding-base` | `plugins/native/coding/prompts` | ② 角色（含 ③ 内容） | 保留身份与硬规则；「项目资料用法」改为装配同一份平台 Skill |
| `coding-planner`、`coding-reader`、`coding-reviewer`、`coding-coordinator`、`coding-writers`、`coding-writer`、`coding-builder` | 同上 | ② 角色 | 保留；`coding-coordinator` 里写死的轮数改模板参数 |
| `coding-background` | 同上 | ③ 场景能力 | 整份改成 Skill「后台命令与检查器」（纯命令／检查器用法，不重复 113 唯一 `internal` 任务板提示词） |
| `coding.commit-draft` | 同上 | ④ 单次调用 | 指令只写输入输出；提交说明规范写成 Skill，引用 |
| `coding.history-summary` | 同上 | ④ 单次调用 | 保留为指令 |
| `coding.auto-skill-catalog` | 同上 | ① 系统运转 | 改为平台统一的技能目录说明，标题从登记取 |
| `cognia-evidence` | `plugins/native/cognia/prompts` | ② 角色 | 保留 |
| `cognia.answer` | 同上 | ④ 单次调用 | 保留为指令 |
| `dataset.name-column` | `plugins/native/dataset/prompts` | ④ 单次调用 | 保留为指令 |
| `feed.information-plan` | `plugins/native/feed/prompts` | ④ 单次调用 | 保留为指令 |
| `form.draft-questions` | `plugins/native/form/prompts` | ④ 单次调用 | 保留为指令；出题方法如需给助理用再拆 Skill |
| `issues.name` | `plugins/native/issues/prompts` | ④ 单次调用 | 保留为指令；示例里的 Goals 换中性名 |
| `lingguang.conversation` | `plugins/native/lingguang/prompts` | ④ 单次调用 | 保留为指令 |
| `pages.writing-assistant` | `plugins/native/pages/prompts` | ③ 场景能力 | 写作方法写成 Pages 声明的 Skill（`methods`），页面里的写作助手和个人助理都用它 |
| `pages.generate-from-materials` | 同上 | ④ 单次调用 | 保留为指令；可引用写作 Skill |
| `ppt.draft-outline` | `plugins/native/ppt/prompts` | ④ 单次调用 | 保留为指令 |
| ~~`schedule-base`、`schedule-reader`、`schedule-brief`~~（待 `125-4` 退役） | `plugins/native/schedule/prompts` | 待退役（不重迁） | 按[决定 76](../../post-anticorruption-roadmap/reference/decisions.md#decision-76)／[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78) `Schedule` 收口为纯后台定时触发器，`125-4` 将彻底删除 `schedule_conversation_turns` 与 `^IMPORTANT:`，本批不再为即将退役的 `schedule/src/reply.ts` 与 3 份角色提示词抽公共段或重迁，由 `125-4` 整删 |
| `todo-organizer` | `plugins/native/todo/prompts` | ② 角色 | 保留身份；整理方法改为装配 Todo 的整理 Skill |
| `todo.organize.basic`、`todo.organize.organizer` | 同上 | ④ 单次调用（含 ③ 内容） | 整理方法写成 Todo 声明的 Skill；两条指令只写输入输出和输出结构，引用该 Skill |
| `workflows.ai-handoff` | `plugins/native/workflows/prompts` | ④ 单次调用 | 保留为指令 |
| Shelf 21 条配方（`shelf.summarize.*`、`extract-structure.*`、`translate.*`、`redact.*`、`to-markdown.*`、`combine.*`）与 `modules/shelf/src/recipes.ts` | `modules/shelf/prompts`、`modules/shelf/src/recipes.ts` | ③ 场景能力 | 由 **`127-3` 独占**写成平台 Skill（按配方分组：总结、提取结构、翻译、脱敏、转 Markdown、合成稿）并拆除旧静态配方，Shelf 按钮那条路引用同一份正文；`119-5` 不碰旧 `recipes.ts`，只在其上建用户可改可扩 UI 与 `services.materials.extract` |
| `shelf.shortcut` | 同上 | ④ 单次调用 | 保留为指令 |
| ~~Goals 给外部 AI 的指令（`work-prompt.ts`）~~ | `plugins/native/goals/src` | 已随 113 删除 | **已按[决定 77](../../post-anticorruption-roadmap/reference/decisions.md#decision-77)在第 113 批整删**（对象终端退场，Goals 推进上下文改走 `S06` 对象上下文申报） |
| agent-host 唯一英文任务板提示词（113 PR-1/3，含决定 79 `board-wait(all)` 攒批与早醒规则）及剩余系统说明（回退、会话间封套、子任务范围、拒绝原因、Character 导入前言） | `horizontal/agent-host/src/adapters/*`、`character-import.ts` | ① 系统运转 | `internal`，英文（任务板提示词按[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78) 正式定为 `internal`，并承接[决定 79](../../post-anticorruption-roadmap/reference/decisions.md#decision-79) 父子默认 `board-wait(all)` 攒批与三类早醒例外） |
| 分散中文插件提示词模块、内联中文提示词、`projectGuidancePromptPrefix` 与划选自动推荐词 | `plugins/native/*/src/prompts.ts`、`workflows/src/model.ts`、`modules/projects/src/project-guidance.ts`、`packages/kernel/src/contextual.ts` 等（不含待 `125-4` 整删的 `schedule/src/reply.ts`；`shelf/src/recipes.ts` 归上方 `127-3` 转 Skill） | 按用途归 ①／④ | 集中收编进 `horizontal/prompts` 英文单份（[决定 74](../../post-anticorruption-roadmap/reference/decisions.md#decision-74) G-11、[决定 78](../../post-anticorruption-roadmap/reference/decisions.md#decision-78) ④⑤；`project-guidance` 业务仍独立留在项目设置，划选自动推荐体验 100% 保留并由 `62-4B`+`119-2` 切默认模型） |
| 材料声明、图片提醒、通用起草任务行、判断规则题面外壳 | `packages/contracts`、`run-images.ts`、`model-draft.ts`、`modules/judgment-rules` | ① 系统运转 | `internal`，英文 |
| 系统技能（planning-methods 37 个、design-accessibility 5 个） | `plugins/content`（`113-5` `D3-06` 合并原 `packages/system-skills` 后） | ③ 场景能力 | 已是 Skill，转英文单份 |
| 用户自建 Character 的指令 | `modules/characters` | ② 角色（`user-owned`） | 搬进新包存放，技能与工具清单留在 Character |
