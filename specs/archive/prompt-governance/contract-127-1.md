# 127-1 范围校准与合同改动

状态：用户 2026-12-11 弹窗确认：合同改动照本文做；唯一正文直接用英文版（先补全明显压缩过的几份，并由平台统一加回复语言，做前后对话对比）。对照 `origin/main` `41cbbc1d8f` 的实码核对；需求见 [spec](spec.md)，批次条目见 [127-1](../../post-anticorruption-roadmap/reference/batches/127.md#batch-127-item-1)。

## 一、范围校准

### 任务书里已经完成、不再做的

| 任务书条目 | 现状 |
| --- | --- |
| 删生成插件从源码读 `export const prompts` 的做法 | 已无此代码 |
| 删 `publisher_signature` | 合同里已无此字段 |
| 删 `@version prompt.*` 与 `tooling/versions.json` 的提示词条目 | 已清零 |
| Shelf 提示词主人改归平台 | 已是 `system.shelf`；它同时是 Shelf 的系统身份，保持不变，不再改成 `system:shelf` |
| `internal` 不在设置页展示、不导出 | `protected` 已按此执行；本项只把它改名并入三类 |
| 一份改写覆盖所有语言 | 存储已按提示词一份；本项保持 |

### 仍要做的

1. 提示词数字版本仍贯穿合同、改写表、使用记录、运行记录、设置页和工具包页。
2. 中英双份正文仍有 75 对；`body_by_locale` 仍在合同里。日语界面取不到日文，落到默认的中文正文。
3. 官方插件有两种声明：Manifest `agent.prompts` 配 `agent_prompts`，以及代码里的 `instructions`。安装包只有第一种能用包内 `prompts/<id>.md`。
4. 单次调用只有起标题、自动化建议、起草三处加了回复语言；插件的单次调用都没有加。
5. 没有 Home 时仍直接用默认正文（`instructions.ts` 两处旁路），`ModelPromptInput` 仍允许裸字符串。
6. 标题与用途仍是中文字面量，靠 `display-words.ts` 按约定键名换成界面语言。
7. 提示词登记、改写、使用记录仍在 `apps/local-host` 的 Agent 定义里；Character 正文仍在 `character_records` 和 `character_members` 的 JSON 里。
8. 导入时默认已变的条目仍被拒绝；终态是照收并标「默认有更新」。

### 与 127-2 的衔接

英文正文一旦成为唯一正文，回复语言必须同时补上，否则中文用户会收到英文回答。所以「所有跟随界面语言的调用都加回复语言」随 `127-1` 落地，不留到 `127-2`。`127-2a` 仍负责以中文版为准逐份精修英文、系统技能英文化和 L4 片段。

## 二、合同改动

### `packages/contracts/src/platform/model-prompts.ts`

```ts
export type PromptClass = "editable" | "internal" | "user-owned";
export type PromptReplyLanguage = "follow" | "none";
export type PromptKind = "agent" | "instruction";

/** What an owner declares: a Plugin in its Manifest, a platform module beside its prompt file. */
export interface PromptDeclaration {
  readonly prompt_id: string;
  readonly kind: PromptKind;
  readonly class: PromptClass;
  readonly reply_language: PromptReplyLanguage;
  readonly title: TextRef;
  readonly purpose: TextRef;
  readonly used_by: readonly PromptPlaceText[];
  readonly layer?: AgentPromptLayer;
  readonly role_id?: string;
}

/** A declaration with its one body, as the prompt register holds it. */
export interface RegisteredPrompt extends PromptDeclaration {
  readonly owner_id: string;
  readonly body: string;
  /** sha256 of `body`, computed by the register, never declared. */
  readonly default_hash: string;
}

/** What one call sends: the body in force plus the reply-language line, and the call's fenced data. */
export interface ResolvedPrompt {
  readonly system: string;
  readonly user: string;
  readonly use: { readonly key: string; readonly hash: string; readonly user_revision: number | null };
}
```

删除：`InstructionPrompt.version`、提示词的 `body_by_locale`、`PromptOverridePolicy`／`override_policy`、`ModelPromptInput`、`modelPromptText`、`composeInstructedPrompt`。`LocalizedAgentBody` 只留给技能，随 `127-2a` 删。

### `packages/contracts/src/platform/plugin-agent.ts`、`plugin-manifest.ts`、`plugin.ts`

- Manifest 新增顶层 `prompts?: PromptDeclaration[]`；插件不能声明 `user-owned`。正文固定放 `prompts/<prompt_id>.md`。
- 删除 `agent.prompts`。角色、整理、收尾核对仍按 `prompt_id` 引用顶层声明。
- `PluginDefinition` 的 `agent_prompts`、`agent_prompt_names`、`instructions` 合成一个 `prompt_bodies`，由加载器从包里读出，插件代码不再自己拼。
- `AgentPromptText` 去掉 `version`、`override_policy`，加 `hash`。

### `packages/contracts/src/services/agent-definitions.ts` → `services/prompts.ts`

- `AgentPromptView`：`default_version` → `default_hash`，`user.base_version` → `user.base_hash`，`last_used.version` → `last_used.hash`，加 `class` 与 `reply_language`。
- `PromptOverridesFile.overrides[].base_version` → `base_hash`。文件格式号仍为 1，不读旧文件。
- 错误码 `prompt_override_protected` → `prompt_internal`；`overrides_row_not_applicable` 只在提示词已不存在时使用。

### 运行记录与报表

`agent-host-start.ts`、`agent-host-capabilities.ts`、`assistant.ts`、`kit-report.ts` 里提示词的 `version: number` 一律换成 `hash: string`。

### 对调用方的影响

- 插件：代码里的 `defineInstructionPrompt` 搬到 Manifest；调用改为 `model.complete({ prompt_id, data })`，主人由平台按调用方身份定，不能冒用别人的提示词。
- 旧 Home 的提示词改写、历史、使用记录直接删，不迁移。

## 三、三个 PR

| PR | 内容 |
| --- | --- |
| `1a` | 合同；`horizontal/prompts` 的登记、解析、哈希、`compose`、改写与使用记录；唯一英文正文与统一回复语言 |
| `1b` | Agent 定义里的提示词部分迁走并删旧表；Character 正文改由新包存取，与 Character 记录同一事务 |
| `1c` | 设置页、导入导出、同步接新包；插件统一改用 Manifest `prompts`；同步更新手册、Skill、CLI 模板与样例 |

## 四、安全边界

- `internal` 的保存、重置、导入、同步四条写入路径继续拒绝；`S-protected-prompt-override` 的用例随字段改名，拒绝断言不减。
- 插件只能解析本次调用的运行实例声明的提示词。草稿、模型服务和 Agent 都从宿主取得该声明。同一插件的不同安装或同时运行的新旧内容各用自己的默认正文，共用本人对同一提示词的改写。资料只走 `user` 通道并加不可信标记。
- 保存、导入预览与确认、双向同步共用 `horizontal/prompts` 的正文校验。空串或全空白无效，预览整份拒绝，无效正文不进改写、历史或发送队列。有效正文保留原样，不限长度。
- 插件停用后，它的提示词仍列出，也能改写；卸载后不列出、不能改写，改写留着，重装后恢复（用户 2026-12-12 定）。
- 只读措辞、命中缓存、派发前取消或被拒都不记使用。发送前最后一次授权通过才记，已发出即使模型失败也算一次，重试不重复记。团队模型调用等回答返回且成员仍有权接收才记。
- 没有登记就拒绝，不再有没有 Home 就放行的旁路；调用方带着声明不能代替登记。
- 「谁能修改」接统一权限服务（用户 2026-12-12：「在这个 PR 补上」）：提示词是 `EDITABLE_ASSET_KINDS` 的一种，能力名 `asset:edit:prompt:<owner_id>/<prompt_id>`，和技能、角色、判断规则、记忆同一条规则。默认只有本人能改；别的主体要本人对这一段单独放行，收回后立即失效；本人自己设的拒绝对设置页和导入同样有效。设置页保存、恢复默认、导入逐段核对，导入有一段不许改就整批不写。没有新增管理许可或助理例外。同步沿用本人对同步的授权。
