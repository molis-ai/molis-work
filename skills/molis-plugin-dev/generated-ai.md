# 生成插件：AI 经 Prologue

本章供创作台的设计和代码 Agent 直接挂载，是 molis-prologue-ai 在生成插件中的适用规则。完整 Native/Host 开发规则见相邻 Skill `molis-prologue-ai/SKILL.md`，平台给出 Runtime 和本轮语言。

## 设计时

- 讲清模型读哪些材料、产出什么、结果在哪里展示或保存、用户何时确认。AI 调用放在明确的 command 按钮里，不放在自动刷新的 query。
- Manifest 声明 `model:invoke`，调模型的动作写 `scheduling: "concurrent"`；不写新的模型供应商 HTTP、密钥设置或硬编码模型名。
- 没有模型、超时、空回答、无效结构、用户取消时保留输入和已有结果，提供明确状态与重试入口。不要拿占位内容冒充成功。
- 需要带工具的多轮 Agent、流式对话或图片时先核对目录是否有对应能力；`services.model.complete` 只承诺一次文字生成，不能用提示词假装提供缺少的平台功能。
- 生成插件不能「先问几个问题再接着做」：插件动作没有 Agent 的 `ask-user` 与 `suggest-action`，操作的结果原样交给部件，宿主不会把它画成问卷卡。调用前要人补的信息（对象、受众、数量、语气……）设计成提交部件里的字段，必填的标成必填；输入不够时动作以本插件声明的错误码失败，说清缺哪一项，部件保留人的输入，补上再提交。不要让模型在回答里反问，也不要返回 `needs_input` 一类等宿主接续的形状。下一步（例如「再生成一版」）做成明确的按钮，按了才调用。

## 实现时

给模型的要求不写在调用处，而是用 `defineInstructionPrompt` 声明、放进 `PluginDefinition.instructions`，调用时用 `instructed(要求, 数据)` 交给 `services.model.complete`。用户能在设置“提示词”里看到并修改这些要求，插件安装后按用户的版本运行：

```ts
import { ActionError, defineInstructionPrompt, instructed } from '@molis-ai/molis-work-plugin-sdk';

export const summaryPrompt = defineInstructionPrompt({
  owner_id: '<本插件 id>', prompt_id: 'summary', version: 1,
  used_by: [{ key: '<前缀>.prompt.summary.place', fallback: '笔记要点提炼' }], // 无词包时写 [{ literal: '笔记要点提炼' }]
  title: '要点提炼', purpose: '把一段笔记提炼成事后回看用的要点',
  body: '读这段笔记，提炼出事后回看时最需要的结论、决定和待办，沿用笔记里的说法，笔记没写到的不要补。只输出要点，每条一行。',
});

// 在声明了 model:invoke 且 scheduling: "concurrent" 的动作处理器里：
const { text } = await services.model.complete(instructed(summaryPrompt, originalText));
const summary = text.trim();
if (!summary) throw new ActionError('<本插件声明的错误码>', '没有生成正文，请重试');
await caller.beforeEffect();
```

- 要求写这一步为谁、做成什么样算好（什么算要点、什么不要），不要照抄上面这句，也不要随手规定条数和字数：长度由内容决定。条数或长度是产品约束时（例如卡片只放得下三条），在要求里说明原因，并在代码里检查返回结果，不合格就按失败处理，不靠要求里的一句话保证。
- 每条要求都在 `PluginDefinition.instructions` 里声明：`prompt_id`（小写字母、数字、连字符，插件内唯一）、`title`、`purpose`、`used_by`（`PromptPlaceText[]`：词条引用 `{ key, args?, fallback? }` 或原文 `{ literal }`，按读者语言解析）、`body`；只能把已声明的要求交给 `instructed`。
- 使用位置里含有可翻译的功能名时，整句写在语言包里，功能名作为 `{ name: "feature", kind: "ref", ref: { key: "<前缀>.feature.name" } }` 参数传入。外层词条的 `fallback` 写成可读的使用位置，插件词包不可用时仍能显示。
- 每次调用会变的内容（用户输入、已保存的记录）作为 `instructed` 的数据传入，不要拼进要求里；用户的文件、网页等材料用 contracts 的 `fencedMaterials` 围起来。
- 安装调用只使用当前安装版本声明的 id 和默认正文，再应用用户在 Home 中的修改；另一项目的新版本不能补全这里缺失的声明。创作台实时试运行使用当前构建的正文，不套用已安装版或用户覆盖，以便检查作者刚改的要求。不要在业务输入里传项目、安装或默认正文来选择执行版本。

`originalText` 来自当前动作已校验的输入；示例错误码换成本插件实际声明的值。先获得有效结果，`await caller.beforeEffect()` 之后再保存并返回。结构化输出要验证字段和含义，解析失败保留原文供恢复，不写伪造的默认成功数据。

调用链是 `services.model.complete` → Local Host → 同一 Home 的 Prologue Runtime → 模型。身份、授权、凭据、取消由宿主负责；等多久、回复多长由插件定（`timeout_ms`、`max_output_tokens`，D-30；不给就等到答完或被取消，回复长度按所选模型的窗口派生）。插件代码不直连模型供应商。

`complete()` 返回 `{ text }` 与推理回执，不能假定它已提供流式消息、结构化校验或运行记录目录。宿主在模型派出与结果返回前复核当前 Action/安装授权及取消，插件自身仍需验证领域结果再保存。

一次请求要重试时复用保存的请求身份；每次用时间或随机数生成新幂等键会造成重复副作用。若平台能力没有声明幂等支持，不声称重试不会重复收费。

## 验证时

自动检查与验收中的模型能力由替身代答，只能证明接线、结构、保存和错误分支；创作台实时试运行可调用已配置模型，使用构建自己的提示词。区分这两种路径，不能把替身结果当成真实模型质量验收。在隔离测试沙箱里覆盖声明的错误码及输入/已有结果保留。安装后再验证用户覆盖、主路径和失败恢复。


## 包内角色资料与方法

插件包（决定 70 零运行期签名与信任分级，统一按 `plugin_uuid` 识别）可声明无权限的角色资料与方法，格式见 [authoring.md](authoring.md#package-methods)。它们由宿主作为有来源的不可信 JSON 数据提供给消费者，不能借正文绕过 `C-05` 获得未授权能力，也不能把正文直接拼进 system/role prompt 或 inlineMethods。
