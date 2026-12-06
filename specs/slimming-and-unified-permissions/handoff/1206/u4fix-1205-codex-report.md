# PR #2623 · 第 113 批 U4 收尾核对

2026-12-05 · 任务键 `u4fix` · 本段核对人 Codex · 合并与集成验证负责人为 U 线统筹。工作树 `113-agy-u4-1205`，分支 `u/113-u4-display-1205`。

**Schedule 的「已停用」是显示缺陷。** 同一份安装和个人分区成员数据送入修复前后的生产代码，旧代码给出 `disabled`，当前代码给出 `enabled`。U4 涉及的 25 个包已逐包通过类型检查。全仓验收还差两项。Agent Host 写手需更新任务板的一条登记，统筹需重生上一轮的 API 快照。已复现的失败及交接位置见下文。

以下行号默认指当前工作树。核对起点为 `6831b7b54d`，第一轮为 `e4f8e85d91`，第二轮为 `15b7ef76b1`，第三轮修正在工作树中。中间的 `25becc4577` 是第一轮合同快照，合入的 `47085261e8` 属设置目录主线。

## Schedule 的根因与验证

- 新 Home 的个人空间由 `apps/local-host/src/personal-project-provisioner.ts:14` 建立。Schedule 在 `plugins/native/schedule/src/registration.ts:10` 声明默认启用，项目注册表按统一声明选出初始成员，见 `apps/local-host/src/plugin-registry.ts:247`。分区成员与停用标记分别由 `modules/projects/src/project-records-repository.ts:56`、`:69` 读取。
- Home 安装表保存 `installed`，分区运行状态由分区读取时叠加。写回安装表时只持久化安装事实，见 `apps/local-host/src/plugin-install-records.ts:62`、`:91`、`:99`。修复前，空项目范围只读 Home 行，普通分区插件直接沿用这行的状态。旧包头只在 `running` 时给出 `enabled`，提示词也用了同一条件。原始位置是 **`6831b7b54d` 的 `apps/local-host/src/scope-installations.ts:66`、`:111`，`apps/local-host/src/kit-actions.ts:97` 和 `apps/local-host/src/agent-definitions/kit-report.ts:98`**。前端收到 `disabled` 后显示「已停用」和「启用插件」，见 `apps/workbench/src/browser/kit/states.ts:46`、`apps/workbench/src/browser/kit/view.ts:70`。
- 当前全局包头和提示词读取同一个展示状态。计算时看个人成员、停用标记、已打开分区的状态和已有启动失败记录。休眠的普通插件继续保留实际安装状态，技能读取仍走原有生命周期检查。见 `apps/local-host/src/scope-installations.ts:132`、`:147`，`apps/local-host/src/kit-actions.ts:108`，`apps/local-host/src/agent-definitions/kit-report.ts:99`，`apps/local-host/src/agent-definitions/skill-catalog-host.ts:82`。
- 无端口对照使用真实 Schedule 清单与默认成员声明，以内存夹具提供安装行和分区目录，调用实际包头上报函数。只在内存中切回上述基线的范围读取和包头代码，断言得到「预期 `enabled`，实际 `disabled`」。当前代码通过，还验证了停用后包头为 `disabled`、移除后两份目录均无此包、恢复后再启用，持久记录始终为 `installed`。另经真实登记和提示词上报，3 条 Schedule 提示词随启用、停用、移除分别变为可用、不可用、消失，受保护任务板没有进入公开报告。真实 Host 的对应断言在 `tests/kit-catalog.test.ts:140`，其中 `:149` 同时核对原始安装状态。

## 三轮合并后的评审落实

| 评审项 | 已落实的行为与位置 |
| --- | --- |
| 1. 提示词「在哪用」 | 登记只保存 `used_by: readonly PromptPlaceText[]`。每项为原文或词条引用，可以带参数及可读回退。注册、持久登记副本、设置和能力包均沿这份数据解析。规则在 `packages/contracts/src/platform/model-prompts.ts:7`、`:59`、`packages/contracts/src/services/agent-definitions.ts:88`，投影在 `apps/local-host/src/agent-definitions/agent-definitions.ts:182`、`:466`、`:548`，`display-words.ts:73`、`:122` 及同目录 `kit-report.ts:59`。置物架将配方词条作为整句模板参数，快捷动作也走同一路径，见 `modules/shelf/src/surface/prompts.ts:32`、`:51`。读者能看到例行配方和快捷动作的使用位置，失去绑定时还能看到作者的回退文字。 |
| 2. 文档和 Skill | `docs/platform/PROLOGUE-AI.md:142`、`:170`，`docs/platform/PLUGIN-DEVELOPMENT.md:96`、`:399`，`skills/molis-prologue-ai/SKILL.md:74`，`skills/molis-plugin-dev/generated-ai.md:22`、`generated-ai.en.md:22`、`text-and-appearance.md:252`、`skills-and-kits.md:80`。示例覆盖直接词条、原文、嵌套参数、回退文字及提供方所属词包。 |
| 3. 个人空间成员 | `apps/local-host/src/project-plugin-enablement.ts:50` 先统一标识，`:75` 负责唯一成员判断。现有目录会保存随应用登记的项目短键及其内嵌项，外部包会保存 UUID，两种记录都变成 UUID 再查同一份成员和停用集合。个人设置和全局能力包从同一份完整安装表取候选，覆盖按分区分库存储的插件，见 `apps/local-host/src/project-plugin-ports.ts:365`、`:377` 及 `apps/local-host/src/scope-installations.ts:72`、`:142`。成员判断不依赖插件名或发行来源。 |
| 4. 全局回归、项目隔离 | `tests/kit-catalog.test.ts:140` 同时查包头、提示词、两种分库存储插件和个人设置中的成员。移除、加回均有断言。`:182` 通过项目 B 的安装动作装入普通包，先证实 B 有包和条目，再断言 A 两者皆无，并证实从 B 安装的个人技能包在 A 仍可见。项目范围读取本项目安装，只有 Home 自有界面与个人技能包可从 Home 补入，见 `apps/local-host/src/scope-installations.ts:137`。 |
| 5. 插件译名与提供方 | `modules/artifacts/src/plugin-client.ts:51` 将清单的 `name_text` 绑定到自己的词包，交给 `title_args.plugin`。缺少译名时保留插件原名。普通插件提供方的入口是 `packages/plugin-runtime/src/action-provider.ts:26`。能力库和能力包共用 `apps/local-host/src/ui-text-provider.ts:152`、`:175` 的查词与参数解析，分别由 `web-capabilities.ts:92` 和 `kit-actions.ts:36` 调用。当前项目安装的词包优先，`title_args` 按可选字段读取，见 `ui-text-provider.ts:201`。`horizontal/kit/src/index.ts:64`、`:141` 把译名用于条目来源及报告失败时的提供方。 |
| 9 个定稿键、三语断言 | 中文逐项与任务书一致，英日逐项核对，见下表。能力库测试从语言资源取得期望文案，检查选中语言和中文泄漏，并对三种语言验证插件自己的名称参数。见 `tests/capabilities-page.test.ts:220`、`:231`。成果 SDK 的 owner 测试从真实动作目录取回提供方，检查它保留插件声明的显示名，见 `tests/plugin-artifact-client.test.ts:95`。 |

登记数据的其他调用点也已同步。系统指令从 `apps/local-host/src/agent-definitions/system-prompts.ts:14` 开始，插件登记从 `apps/local-host/src/plugin-instructions.ts:133` 进入，使用当前安装的词包。原生插件的 `src/prompts.ts` 覆盖 Coding、Cognia、Dataset、Feed、Form、Lingguang、Pages、PPT、Workflows。第三轮补了直接调用 `defineInstructionPrompt` 的 `plugins/native/issues/src/prompts.ts:9`、`plugins/native/todo/src/prompts.ts:26`、`:37`，复用已有三语键。修前 Issues 会在加载声明时因原始字符串报错。系统与插件现有带数字后缀的词条均可按完整键显式引用。全仓扫描未发现按数组下标生成键或 `used_by: []` 的占位；旧字段的三处快照残留见交接项。

系统提供方和上报动作已经使用可翻译的标题、说明与原文回退。代表性入口包括 `apps/local-host/src/kit-actions.ts:54`、`:77`，`apps/local-host/src/kit-mcp-reports.ts:53`，`apps/local-host/src/agent-definitions/prompt-overrides.ts:24`，`skill-catalog-actions.ts:8`，`modules/characters/src/actions.ts:79`，以及账户、外观、蓝图、评测、插件创作台、状态流程各自的提供方。具体登记位置附在报告末尾。

### 定稿与词条完整性

前八项省略相同的键前缀 `workbench.`。原始词包从 `apps/workbench/resources/locales/zh.json:9459`、`en.json:10251`、`ja.json:9289` 开始。置物架两项在 `modules/shelf/locales/zh.json:307`、`en.json:331`、`ja.json:307`。用语对照 `docs/system/GLOSSARY.md:51`、`:91`、`:474`、`:487`，中文定稿无需调整。

| 键 | 中文 | English | 日本語 |
| --- | --- | --- | --- |
| `kit-report.plugins.title` | 插件的能力包条目 | AI kit entries for plugins | プラグインの AI キット項目 |
| `provider.surfaces` | 界面布局 | Interface layouts | 画面レイアウト |
| `provider.artifacts-plugin-sdk` | {plugin} · 成果 | {plugin} · Artifacts | {plugin} · 成果物 |
| `provider.state-machines` | 状态流程 | Status flows | ステータスフロー |
| `provider.evaluation` | 效果评测 | Outcome evaluation | 効果評価 |
| `provider.plugin-data` | 插件数据导出 | Plugin data export | プラグインデータのエクスポート |
| `provider.action-usages` | 能力使用情况 | Capability usage | 機能の利用状況 |
| `provider.plugin-consent` | 插件权限 | Plugin permissions | プラグインの権限 |
| `common.kit-report.description` | 列出这个范围里的技能、提示词、角色、工具或 MCP 条目；只读，不会连接外部服务或执行工具。 | List Skills, prompts, roles, tools, or MCP items in this scope; read-only, without connecting to external services or running tools. | この範囲にあるスキル・プロンプト・ロール・ツール・MCP 項目を一覧表示します。読み取り専用で、外部サービスへの接続やツールの実行は行いません。 |

对照 `6831b7b54d`，工作台新增 67 个键、置物架新增 2 个键。69 个键在三种语言中均非空、参数名一致、均由产品代码引用。生产代码新增行里显式引用的 103 个词条键在三语均存在。按配方名选择的既有词条另经真实登记逐条检查，21 条提示词在三种语言均得到了对应配方或快捷动作的完整显示文字。

## 公开合同变动

| 合同 | 调用方影响 |
| --- | --- |
| `InstructionPrompt.used_by`、`AgentPromptRegistration.used_by` | 从字符串数组改为只读 `PromptPlaceText[]`，去除中间方案的第二字段。新增 `PromptPlaceArg`、`PromptPlaceText`，允许普通参数和带 `kind: "ref"` 的文字参数。SDK 和 Agent 定义合同转出类型。调用者应以本地化键或 `{ literal }` 登记。见 `packages/contracts/src/platform/model-prompts.ts:7`、`:59`，`services/agent-definitions.ts:6`、`:88`，`packages/plugin-sdk/src/index.ts:127`。 |
| 设置与读视图 | `AgentPromptView.used_by` 仍给读者已解析的 `string[]`。工作台设置的 `AgentDisplayModel` 可带已解析的位置。见 `packages/contracts/src/services/agent-definitions.ts:160`、`apps/workbench/src/settings-view.ts:12`。 |
| `ActionProvider` | 已有 `title_text?: OwnedTextRef` 支持插件及系统提供方，新增可选 `title_args?: Readonly<Record<string, OwnedTextRef>>`。原先只给 `title` 的提供方仍能显示。见 `packages/contracts/src/platform/actions.ts:442`、`:456`。 |
| 能力包上报与查询 | `defineKitReportAction` 原有的可选 options 新增 `title_text` 和 `description_text`，提供统一说明键。`kit.catalog.list@1` 增加标题、说明的文字引用。`gatherKit` 接受可选的第四个参数解析提供方显示名。见 `packages/contracts/src/platform/kit-report.ts:270`、`packages/contracts/src/services/kit.ts:141`、`horizontal/kit/src/index.ts:60`。 |

动作 ID、动作版本、调用权限和存储结构均未改动。`kitEnabled` 仅在宿主内部传递，供包头与提示词展示。

## 由拒变放

**0 项。** 这三轮修正成员可见性、包头状态、名称和使用位置。能力包展示已启用时不会向休眠插件授予执行或技能正文读取权限。安全测试仅调整输入夹具以满足新登记格式；原有拒绝断言保留。

## 验证记录

- **25/25 个包通过类型检查。** Node `24.15.0`、pnpm `11.9.0`。每个包使用 `pnpm --filter <包名> exec tsc -p tsconfig.json --noEmit`，包括 `packages/{contracts,plugin-sdk,plugin-runtime}`，`modules/{shelf,artifacts,characters}`，`horizontal/{account,appearance,blueprints,evaluation,kit,plugin-studio}`，`apps/{local-host,workbench}`，`plugins/native/{coding,cognia,dataset,feed,form,issues,lingguang,pages,ppt,todo,workflows}`。
- 初查时，包导出读取的 `packages/contracts/dist` 类型声明仍是第一轮形状，实际出现了 `title_args`、`used_by` 和只读数组的多组报错。除修正宿主按合同取值外，在临时目录以 `tsc --emitDeclarationOnly` 生成当前 contracts 声明，只将有差异的三个声明及对应映射更新到本工作树已忽略的 `dist`。这一步没有生成 JavaScript。随后逐包检查。统筹从干净构建产物复验即可。
- **无端口行为验证。** `tests/capability-pack-contract.test.ts` 7/7 通过。置物架通过内存 SQLite 的真实登记、读模型和设置投影，逐项检查 21 × 3 个位置，持久声明缺少读者绑定时的回退也通过。成果客户端真实注册一个提供方，分别以键、原文、缺少 `name_text` 三种输入检查中英日译名，全部通过。以待办清单的同一名称键实测，结果依次为「待办 · 成果」「Todo · Artifacts」「ToDo · 成果物」。Schedule 包头的前后对照、3 条提示词和停用/移除/加回结果见第一节。
- **已复现的一条失败。** `tests/generated-plugin-prompts.test.ts` 1/2 通过。诊断用例在 `:34` 因任务板旧登记失败，具体调用点为 `apps/local-host/src/agent-definitions/agent-definitions.ts:341`、`apps/local-host/src/agent-definitions/display-words.ts:82`。这是可重复的运行时错误，单独检查 Agent Host 得到相同根因的 3 个类型错误。未放宽断言或加入隔离。
- 本轮行为验证用当前 TypeScript 源码在内存加载，避免使用第一轮的旧 JS。完整 owner 文件依赖 Host/桌面构建产物，单独加载 `tests/agent-definitions.test.ts` 的根入口会因缺少 `apps/local-host/dist/browser/surface-capture.js` 停止。已单独执行上述生产路径；真实页面、跨项目 HTTP 安装和浏览器截图仍待统筹。三轮合并差异和第三轮工作区差异均通过 `git diff --check`。

## 存疑与统筹的合并、回归清单

1. **Agent Host 写手。** `horizontal/agent-host/src/taskboard-prompt.ts:16` 仍把 Coding、个人助理、子任务写成三个字符串。只读 `tsc --noEmit` 报三个 `TS2322`（列 13、23、31）。请在该目录将三项显式绑定到已有 `workbench.agent-agent-host-prompt.taskboard.used-by-1`、`-2`、`-3`，各带原文回退。词条从 `apps/workbench/resources/locales/zh.json:1082`、`en.json:1090`、`ja.json:1072` 开始。合入后复验该包和生成式提示词诊断。
2. **统筹更新 API 快照。** 刷新当前公共声明后按仓库流程运行 `pnpm api:update`。上一轮快照仍在 `tooling/gates/api/contracts/platform/model-prompts.txt:17`、`tooling/gates/api/contracts/services/agent-definitions.txt:57`、`:82` 含旧字段。三处是全仓跟踪文件中仅剩的同名字段。本轮遵守门禁目录禁改约定。更新后以 `git grep -n used_by_text` 复核零命中。
3. 按批次约定构建，再用 `node scripts/run-tests.mjs <文件>` 跑下列 owner 回归。S- 用例保留原断言，失败交相应事实主人核查。

| 核对范围 | 需跑的测试文件（均在 `tests/` 下） |
| --- | --- |
| 包头、项目边界、权限和技能生命周期 | `kit-catalog.test.ts`、`project-plugin-membership-http.test.ts`、`security-invariants-kit-catalog.test.ts`、`skill-catalog-runtime.test.ts`、`security-invariants-skill-catalog.test.ts` |
| 目录、翻译与合同 | `capabilities-page.test.ts`、`capability-pack-contract.test.ts`、`agent-definitions.test.ts`、`plugin-artifact-client.test.ts` |
| 提示词登记与调用方 | `generated-plugin-prompts.test.ts`、`plugin-model-service.test.ts`、`coding-input-ports.test.ts`、`home-plugin-model-generate.test.ts`。共享夹具在 `tests/fixtures/home-runtime.ts:108` |
| 安全回归 | `security-invariants-injection.test.ts`、`security-invariants-plugin-model-held-results.test.ts`、`security-invariants-protected-prompts.test.ts`、`security-invariants-sandbox-model.test.ts` |

**截图和人工复核。** 在新测试 Home 打开 `/settings/kit` 的全局范围，记录默认 Schedule 的状态、主要操作和提示词可用性。在同页进入置物架的总结与快捷动作提示词，切换三语核对「在哪用」。在 `/settings/library?action=agent-definitions.kit.report&version=1` 及 `/settings/library?action=kit.catalog.list&version=1` 核对动作、提供方和说明。项目 A/B 的反向对照可用 `/settings/kit?project=<项目 ID>`。本次无截图或本人验收结论。

<details>
<summary>系统提供方逐文件登记位置</summary>

每行目录均从仓库根算起。括号内为词条 `workbench.provider.` 后面的部分。

- `apps/local-host/src/`　`acceptance-actions.ts:90`（acceptance）、`action-usage-actions.ts:56`（action-usages）、`agent-definitions/kit-report.ts:114`（agent-definitions）、`agent-definitions/skill-catalog-actions.ts:15`（skills）、`agent-review-http.ts:163`（agent-reviews）、`artifact-actions.ts:51`（artifacts）、`assistant/assistant-delegation-actions.ts:135`（agent-delegations）、`assistant/assistant-http.ts:445`（assistant-panel）、`assistant/assistant-rule-actions.ts:120`（assistant）、`assistant/assistant-settings-actions.ts:55`（assistant-settings）、`authorization-management.ts:205`（authorizations）、`automation-adoption.ts:205`（automation-adoption）、`automation-recommendations.ts:80`（automation-adoption）、`characters-host.ts:46`（characters）、`connector-account-actions.ts:108`（connectors）、`context-onboarding-actions.ts:81`（onboarding）、`home-actions.ts:241`（home）、`installed-plugin-consent-actions.ts:98`（plugin-consent）、`judgment-rules-actions.ts:112, 190`（judgment-rules,judgment-rules）、`kit-actions.ts:32, 72`（kit,agent-tools）、`kit-mcp-reports.ts:72, 128`（agent-mcp,mcp-access）、`knowledge-actions.ts:299`（knowledge）、`local-host.ts:88`（host）、`mainline-actions.ts:72`（mainline）、`memory/memory-host.ts:299`（memory）、`observation-host.ts:218`（observation）、`overview-actions.ts:32`（overview）、`placement-actions.ts:135`（placement）、`plugin-data-export.ts:493`（plugin-data）、`plugin-trust-actions.ts:59`（plugin-install）、`project-capabilities.ts:94`（host）、`project-guidance-actions.ts:29`（project-guidance）、`project-review-entry.ts:112`（project-approvals）、`project-runtime-setting-actions.ts:82`（project-runtime）、`project-workspace-actions.ts:27`（project-workspaces）、`search-actions.ts:105`（search）、`sessions-actions.ts:74`（sessions）、`surface-actions.ts:122`（surfaces）、`system-materials-actions.ts:359`（materials）、`task-grant-actions.ts:381`（task-grants）、`work-terminal-service.ts:391`（work-terminal）。
- `horizontal/account/src/`　`actions.ts:37`（account）。
- `horizontal/appearance/src/`　`index.ts:50`（appearance）。
- `horizontal/blueprints/src/`　`index.ts:85`（blueprints）。
- `horizontal/evaluation/src/`　`service.ts:360`（evaluation）。
- `horizontal/plugin-studio/src/`　`actions.ts:87`（plugin-studio）。
- `modules/artifacts/src/`　`plugin-client.ts:58`（artifacts-plugin-sdk）。
- `packages/plugin-runtime/src/`　`state-machine-registry.ts:112`（state-machines）。

</details>
