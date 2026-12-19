# 提示词登记

平台里写给模型看的每一段文字都在这里登记、改写、取用和记用量：平台自带的、插件声明的、本人自己写的。一段提示词由主人（`owner_id`）和编号（`prompt_id`）认定，只有一份正文（平台与官方插件的用英文写），没有版本号，正文的 sha-256 就说明了用的是哪一份。

包名：`@molis-ai/molis-work-service-prompts`。工作区内部包，由 Host 在 `apps/local-host/src/agent-definitions` 装配。

## 一次典型调用

插件的动作处理器调 `services.model.complete({ prompt_id, data })`。Host 认出是哪个安装在调，把它正在运行的 Manifest 声明交给 `PromptRegister.prepare`：没有声明的编号直接拒绝；本人改过的用本人那份，没改过的用随包的正文；声明了 `reply_language: "follow"` 的，在最后补一句回复语言。得到的 `system` 作为系统提示词、`user`（就是 `data`）作为用户消息分开发给模型。真正发出去时记一次用量（哪份正文、本人的第几次改写、谁调的），重试不重复记。

草稿和模型服务都从宿主取得调用实例的声明。同一插件的不同安装或同时运行的新旧内容各用自己的默认正文，共用本人对这段提示词的改写。保存、导入和双向同步都用 `isPromptEditBody` 拒绝空串和全空白正文，有效正文原样保存。

Agent 的一轮走 `inForce`，角色由几段 `kind: "agent"` 的提示词按层组成，每段取当前有效的正文，冻结进这一轮的记录。仅仅读取、派发前取消或授权被拒不记使用，发出后即使模型失败也记一次。团队模型调用等回答返回且成员仍有权接收后才记。

## 从哪里读代码

| 文件 | 用途 |
| --- | --- |
| [src/register.ts](src/register.ts) | `PromptRegister`：登记、设置页读到的样子、保存与恢复默认、取有效正文、直接调用的两路文字、用量 |
| [src/project-guidance.ts](src/project-guidance.ts) | 项目指导的外壳 `PROJECT_GUIDANCE` 和唯一的渲染函数 `projectGuidancePrompt`：每轮的项目层和外部 MCP 的 `runtime_prompt_prefix` 都用它；条目本身是项目的 |
| [src/text.ts](src/text.ts) | 正文哈希、`composePrompt`（把几段整段拼起来）、`fillPrompt`（填程序算出来的值）、唯一的一句回复语言 |
| [src/own-texts.ts](src/own-texts.ts) | `openOwnPromptTexts`：本人自己写的正文（角色指令），由 Host 交给拥有那条记录的模块，和记录在同一个事务里读写 |
| [src/schema.ts](src/schema.ts) | `home/home.db` 里的表：`prompt_edits`、`prompt_edit_history`、`prompt_calls`、`prompt_own_texts` |
| [src/replication.ts](src/replication.ts) | 本人的改写在自己几台设备之间同步 |
| [src/portable.ts](src/portable.ts) | 一条改写的同步副本长什么样、能不能离开本机（带路径、像密钥或超过 384 KB 的只留在本机）；设置页与同步问的是同一处 |

合同在 `@molis-ai/molis-work-contracts/platform/model-prompts`（声明、调用与校验）和 `@molis-ai/molis-work-contracts/services/prompts`（设置页视图、改写文件与错误码）。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。

```bash
pnpm --filter @molis-ai/molis-work-service-prompts typecheck
pnpm --filter @molis-ai/molis-work-service-prompts build
```

## 开发要求

- 负责：登记、本人的改写与历史、取有效正文、系统提示词与数据分开、回复语言那一句、用量、改写同步、本人自写正文的存取。
- 不负责：正文写什么（各主人负责；项目指导的外壳是平台自己的，在本包）、标题与用途用哪种语言显示（Host 传入 `PromptWords`）、调哪个模型、发送与授权、技能正文（仍在 Agent 定义登记）、设置页界面。
- 公开入口：`@molis-ai/molis-work-service-prompts`（`src/index.ts`，经 `dist` 导出）。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`、`@molis-ai/molis-work-sync-journal`。方向：不依赖 Host、模块或插件（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 修改权：`save`、`reset`、`bringIn` 都要 `PromptEditor`，登记处对每一次写入问一次 `mayEdit(key)`，答「否」就以 `prompts.edit_not_allowed` 拒绝，什么都不写。答案由 Host 从统一权限服务取（`asset:edit:prompt:<key>`，默认只有本人）。同步写入不经过这里，用的是本人对这次同步的授权。
- 不变量：（安全不变量 [S-protected-prompt-override](../../docs/system/security-invariants/S-protected-prompt-override.md)）
  - 没有登记的一律拒绝，从不原样放行。
  - `internal` 的提示词不显示、不导出、不同步，任何改写都拒绝；库被直接改过也不生效。
  - 本人和材料的文字只进 `data`，从不拼进指令；`fillPrompt` 只填程序算出来的值。
  - 默认正文变了，本人的改写照旧生效，设置页标出“默认已更新”，由本人决定。
- 改动后必跑：`node scripts/run-tests.mjs tests/prompt-register.test.ts tests/prompt-registration.test.ts tests/security-invariants-protected-prompts.test.ts tests/agent-definitions.test.ts tests/reply-language.test.ts`
- 相关手册：[docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md) 第 4 节与第 13 节；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
