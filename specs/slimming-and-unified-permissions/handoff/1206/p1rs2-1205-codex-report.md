# 第 113 批 P1 判断规则、SDK 宽容读与网页搜索 · 两轮合并报告

写手 Codex，任务键 `p1rs2`。分支 `p1/113-p1-rules-sdk-1205`，基线 `a06098e73f`。本报告按工作树相对该基线的最终差异汇总。两轮源码改动均留在指定工作树，未提交。

**判断配置已打通到消费方的 SQLite 写入。** 调用者可省略修订号，顺序保存以后写为准。显式前提、撤权复核和读后发生并发写入时的冲突均已实测。**S-105 的校验、打包回调和 Studio 构建已有三语提醒。** 上轮失败的作者用例已通过。独立命令行的显示层仍有一处范围外接线，见末节。插件删除已撤回，呈现动作引用已恢复精确版本。正式构建、API 快照及完整宿主回归由统筹执行。

## 逐项改动与保留行为

| 项目 | 文件与行号 | 结果 |
| --- | --- | --- |
| 判断规则删除 | `modules/judgment-rules/src/authoring-actions.ts:57`、`packages/contracts/src/platform/actions.ts:497`、`tests/functions-version-contract.test.ts:51`、`tests/functions-authoring-actions.test.ts:113` | **已撤回插件删除。** 删除动作受众恢复为 `user,agent,workflow,mcp`，效果仍是 `destructive`。管理插件可保存，删除受 C-08 约束。上一轮新增的管理插件删除成功断言及其派生断言已移除。上述两个测试文件与基线逐字一致。是否开放插件真实删除留给用户裁定。 |
| 判断规则保存 | `modules/judgment-rules/src/authoring-actions.ts:93`、`tests/functions-authoring-actions.test.ts:222`、`tests/functions-authoring-actions.test.ts:231` | 12-05 裁定维持原行为。把已可求值的规则改成未完成时返回 `functions.would_become_incomplete`，原规则继续生效。 |
| 判断配置输入 | `modules/judgment-rules/src/authoring-actions.ts:67`、`packages/contracts/src/platform/action-scene-configuration.ts:5`、`packages/contracts/src/platform/action-scene-configuration.ts:25`、`packages/contracts/src/platform/actions.ts:635`、`apps/local-host/src/judgment-rules-actions.ts:141` | 外层判断动作、内层场景启用与停用动作、绑定选项都接受可选修订号。宿主通过 `bindActionHandler` 取公开输入类型，缺省时不向嵌套动作传这个键，显式 `null` 原样传递。 |
| 原子写入 | `packages/kernel/src/action-service.ts:560`、`packages/kernel/src/action-service.ts:604`、`tests/action-service.test.ts:492`、`tests/functions-scene-configuration.test.ts:108`、`skills/molis-plugin-dev/host.md:151` | 内核只比对调用者显式给的修订号。消费方总能收到本次读到的目标修订号并据此提交。保留启停时的 `before_write`、授权与提供方复核、停用前核对同一判断，以及原消费方的原子写入。Home、Inbox、Feed 的真实冲突出口分别在 `modules/judgment-rules/src/judgments.ts:34`、`plugins/native/inbox/src/scene-bindings.ts:33`、`plugins/native/feed/src/out-rules.ts:115`。 |
| Agent 宽容读 | `packages/plugin-sdk/src/agent-declarations.ts:28`、`packages/plugin-sdk/src/agent-declarations.ts:83`、`packages/plugin-sdk/src/agent-declarations.ts:106`、`packages/plugin-sdk/src/agent-declarations.ts:218`、`tests/security-invariants-sandbox-agent-bodies.test.ts:118` | 五处未知字段的运行期拒收及旧诊断已删除。作者原始清单仍可随包保存，额外字段不参与正文和授权。已知角色、提示词层、父子角色与工具的业务约束继续检查。`databases`、`owner_files` 的拒绝分别由 `packages/plugin-sdk/src/database-declarations.ts:23`、`packages/plugin-sdk/src/owner-files-declaration.ts:16` 执行。 |
| S-105 开发期提醒 | `packages/plugin-sdk/src/manifest-advisories.ts:10`、`packages/plugin-sdk/src/manifest-advisories.ts:29`、`packages/plugin-sdk/src/manifest-advisories.ts:60`、`apps/workbench/resources/locales/zh.json:6`、`apps/workbench/resources/locales/en.json:6`、`apps/workbench/resources/locales/ja.json:6` | 每个未知字段给出一条 `unknown-agent-field`，带 `manifest.json`、含数组下标的字段路径和 `common.plugin-manifest.unknown-agent-field` 文案引用。校验、打包回调和 Studio 已共用此函数，三处消费者无须修改。回调验收在 `tests/plugin-authoring.test.ts:33`，创作台的五处路径、持久化与本地化验收在 `tests/plugin-studio-build.test.ts:45`。 |
| S-105 文档 | `docs/system/security-invariants/S-105.md:5`、`docs/system/SECURITY-INVARIANTS.md:19`、`skills/molis-plugin-dev/skills-and-kits.md:83` | 已写入“用户 12-05：忽略，开发时提醒（总规范 §5.9 第 126 条）”及安全块继续拒绝。总索引在本基线没有 S-105 行，已按索引现有方式补单行入口，正式五列记录仍在独立文件。 |
| 呈现声明 | `packages/plugin-sdk/src/presentation-declaration.ts:16`、`packages/plugin-sdk/src/presentation-declaration.ts:134`、`packages/plugin-sdk/src/presentation-declaration.ts:151`、`packages/plugin-sdk/src/presentation-declaration.ts:166`、`tests/presentation-surface-contracts.test.ts:186`、`skills/molis-plugin-dev/ui.md:53`、`skills/molis-plugin-dev/ui.md:201`、`skills/molis-plugin-dev/ui.md:219` | 保留删除 `sameJson` 和规范化序列化依赖的改动。给值、概况读取按协议使用的顶层字段和类型校验。对象动作、事项部件、不可用时的下一步、概况和启动入口全部恢复原版本匹配。目录缺失与错误版本的负例已恢复，`tests/work-item-sources.test.ts` 与基线一致。统一去动作版本排在 X 线改完主键后的 W3，见 `specs/slimming-and-unified-permissions/contract-identity-design.md:411`。 |
| 网页搜索 | `tests/web-search-default-source.test.ts:151`、`tests/web-search-default-source.test.ts:161` | 保留上轮新增的回归。向已有动作传另一账号的 `source_id` 和 `search_depth: "advanced"`，验证它仍使用已选账号，发送原查询词、请求条数和驱动的 `"basic"`。基线的动作网关与实际搜索动作已忽略多余键，见 `packages/kernel/src/action-service.ts:69`、`apps/local-host/src/web-search-actions.ts:27`、`apps/local-host/src/connector-web-search.ts:102`。`horizontal/agent-host/src/tool-catalog.ts:97` 只登记原生工具的可用状态。 |

## 两轮合并后的完整「由拒变放」清单

| 旧行为 | 本轮结束时的行为 | 裁定与验证 |
| --- | --- | --- |
| 省略 `expected_revision` 在判断配置和场景启停动作的输入校验处被拒。直接带选项绑定也会把缺省值与当前修订号比对 | 三个动作和内核绑定选项均可省略。每次以当前目标开始保存，顺序调用可覆盖先前配置 | 统筹 12-05 第 2 项、D-16。管理动作连续启停、显式过期与写入期间竞争分别由场景配置和 ActionService 的 owner 用例覆盖。 |
| `agent.execution` 等未知顶层字段使整个清单被拒 | 读包、预览采用已知的 Agent 配置，开发期报告该字段的路径 | S-105 / RAC-2637，用户 12-05、总规范 §5.9 第 126 条。 |
| `agent.roles[0].grants` 等未知角色字段使整个清单被拒 | 忽略该字段，角色不会因此获得权限，给作者一条提醒 | 同一 S-105 裁定，CLI 校验与打包回调各返回一条准确路径。 |
| `agent.prompts[0].body` 等未知提示词字段使整个清单被拒 | 额外字段不能提供提示词正文，开发期提示位置 | 同一 S-105 裁定。 |
| `agent.subagents.budget` 等未知子 Agent 块字段使整个清单被拒 | 只读取合同中的子 Agent 配置，开发期提示位置 | 同一 S-105 裁定。 |
| `agent.subagents.roles[0].sandbox` 等未知子角色字段使整个清单被拒 | 忽略额外字段，原父子角色与工具约束继续生效，开发期提示位置 | 同一 S-105 裁定。上述五处共用读包与预览用例、Studio 构建用例。 |
| 给值动作的输入或输出 Schema 与平台 JSON 有差异就拒绝，包括说明、额外可选字段与必填字段次序 | 只要调用者能传 `subjects`、`fields`，且输出承诺 `items` 数组，就允许上述差异。额外必填输入、缺失输出、所需字段类型错误仍拒绝 | 12-05 第 3 项、SCS-09。 |
| 概况动作因同样的 Schema 全量比对被拒 | 可接受空对象输入且输出承诺 `summary`、`subjects`、`start` 的相应类型，即可附加说明和字段。只读、无模型调用、无外发和无计费约束继续生效 | 12-05 第 3 项、SSC-18。 |

## 公开 API 与动作输入

| 导出或入口 | 对调用方的影响 |
| --- | --- |
| `@molis-ai/molis-work-module-judgment-rules` 的 `functionContextActions.configure`（`modules/judgment-rules/src/index.ts:17`） | 公开动作 `functions.authoring.configure@1` 的 TypeScript 输入变为 `expected_revision?: string \| null`，JSON Schema 的 `required` 同步移除该键。 |
| contracts 的 `SceneConfigurationInput`、`sceneConfigurationActions(scene)` | 从 `@molis-ai/molis-work-contracts/platform/actions` 导出，`/platform/plugin` 也转出。返回的 `.enable` 和 `.disable` 使用同一可选字段，即 `scenes.enable:<scene_id>`、`scenes.disable:<scene_id>` 两个动作的 TS 输入和 JSON Schema 都变更。SDK 根入口转出 `sceneConfigurationActions`。 |
| contracts 的 `ActionSceneConfigureOptions` | `expected_revision` 改为可选，影响 `ActionSceneClient.bind`、`ActionSceneHandlerBinding.bind`、`PluginSceneClient.bind` 与内核 `ActionService.bind` 的选项类型。SDK 根入口也转出此类型。调用者可沿用旧写法。显式字符串不符、或显式 `null` 遇到已有修订号，均返回 `actions.binding_changed`。消费方在原子写入处收到本次读取值。Feed 的已有抓取规则即使尚未关联判断，也有自己的修订号。 |
| `@molis-ai/molis-work-plugin-sdk` 的 `ManifestAdvisory`、`manifestAdvisories` | `ManifestAdvisory["code"]` 联合类型新增 `"unknown-agent-field"`。已有函数参数与返回容器沿用原签名，穷举提醒代码的调用者需处理新值。CLI 的 `validatePluginManifestFile`、`packPluginProject` 的回调，以及 Studio 的 `buildDraft` / `StudioBuildResult.warnings` 均可收到此值。 |
| 清单和呈现检查 | `parsePluginManifest`、`parsePluginPackageManifest`、使用同一解析器的 `definePlugin`，以及 SDK `/presentation` 的 `isPresentationValuesReader`、`isPresentationOverviewReader`、`validatePresentationDeclaration` 有接收行为变化，函数签名沿用原定义。`PresentationCatalog(capabilityId, version)` 与 `presentationCatalog` 恢复基线签名和语义。 |

统筹统一构建后运行 `pnpm api:update` 并复核快照，重点是 contracts 的 `platform/actions`、`platform/plugin` 与 SDK 根入口。由共享核心 CI 的 `full-suite` 做全量回归。

## 写手验证

使用 Node 24.15.0、pnpm 11.9.0。临时目录依据工作树锁文件离线安装依赖，源码映射与本机 machine-slot 串行运行，未启动常驻宿主或监听端口。

| 检查 | 实际结果 |
| --- | --- |
| 完整测试文件 | `tests/action-service.test.ts` 41、`tests/presentation-surface-contracts.test.ts` 26、`tests/work-item-sources.test.ts` 4、`tests/surface-home-contracts.test.ts` 9、`tests/plugin-refresh-contract.test.ts` 9、`tests/functions-version-contract.test.ts` 9、`tests/action-plugin-audience.test.ts` 2，全部通过。 |
| 定向用例 | `tests/plugin-authoring.test.ts` 的 S-105、SLIM-20 两项通过，包括准确路径和三语实际渲染。`tests/plugin-studio-build.test.ts` 中的 Studio 构建动作通过，验证五处路径，构建成功，持久化文案键、按调用语言返回文本，清单原样留存。上述完整文件及定向用例本轮共 **103 项通过**。 |
| 隔离配置链 | 从实际 `functions.authoring.configure` 调入宿主管理适配器、自动登记的场景启停动作、`ActionService` 和判断服务的 SQLite 绑定表。显式 `null` 首写成功，再次执行返回 `actions.binding_changed`；缺省修订号的先停后启均成功；过期字符串被拒，匹配字符串可写。校验期间向同一行插入另一次修改，外层得到 `functions.conflict` 且保留竞争写入；撤权后读回原记录。使用测试场景，未调用的内置插件目录、界面文案和模型连接依赖用遇调用即失败的替身隔离。正式 Home、Inbox、Feed 的宿主装配另跑。 |
| S-105 与终端 | 另经实际 `readCodePackage` 对比干净包和带五个扩展键的包，正文清单和权限一致；`databases.foreign`、`owner_files.foreign` 均被拒。通过 `runPluginCli` 分别执行 `validate` 与 `pack`，两个命令返回 0，实际 stdout 与 stderr 均无 Agent 提醒。 |
| 类型与差异 | contracts、kernel、plugin-sdk、judgment-rules 四包源码 `tsc --noEmit` 通过，`git diff --check` 通过。单独纳入宿主管理适配器时，源码映射的无输出检查遇到 `modules/sync-replication/src/transport.ts:69` 的 `Buffer` / `BodyInit` 类型错误（TS2769）。同样的临时配置对干净基线复现同一错误，需看统筹的正式分包构建结果。S-105 记录的五列、代码路径与新测试标题已核对。 |

## 统筹构建后需跑的测试文件（两轮合并）

下列是本项定向清单，可分组交给 `node scripts/run-tests.mjs <文件…>`。其中包含已在源码环境通过的测试，以便统筹验证实际构建产物。

| 范围 | 文件 |
| --- | --- |
| 判断规则管理权限、删除与拒存 | `tests/functions-authoring-actions.test.ts`、`tests/functions-version-contract.test.ts`、`tests/functions-draft-retention.test.ts`、`tests/functions-system-capability.test.ts`、`tests/project-deletion-owners.test.ts`、`tests/functions-plugin.test.ts`、`tests/functions-choice-validation.test.ts`、`tests/action-plugin-audience.test.ts` |
| 场景配置、授权与原子写入 | `tests/functions-scene-configuration.test.ts`、`tests/action-service.test.ts`、`tests/action-before-effect.test.ts`、`tests/home-action-scenes.test.ts`、`tests/action-input-types.test.ts`、`tests/function-scene-authoring.e2e.test.ts` |
| S-105、开发提醒、安全块 | `tests/security-invariants-sandbox-agent-bodies.test.ts`、`tests/plugin-authoring.test.ts`、`tests/plugin-studio-build.test.ts`、`tests/plugin-refresh-contract.test.ts`、`tests/ui-text-locale-files.test.ts`、`tests/security-invariants-plugin-project-database.test.ts`、`tests/security-invariants-plugin-owner-files.test.ts` |
| 呈现、版本匹配与 SDK 出口 | `tests/presentation-surface-contracts.test.ts`、`tests/work-item-sources.test.ts`、`tests/surface-home-contracts.test.ts`、`tests/security-invariants-surface-installation.test.ts`、`tests/presentation-forms.test.ts`、`tests/plugin-sdk-exports.test.ts` |
| 网页搜索与原生工具目录 | `tests/web-search-default-source.test.ts`、`tests/agent-host-tool-catalog.test.ts` |

共享核心全量的包内要求见 `packages/plugin-sdk/README.md:298`、`packages/contracts/README.md:127`、`packages/kernel/README.md:98`；模块与宿主清单在 `modules/judgment-rules/README.md:42`、`apps/local-host/README.md:255`。

## 存疑与交接

1. **命令行的提醒显示。** 三个已授权消费者都已验证使用公共提醒入口。CLI 库在 `tooling/plugin-cli/src/validate.ts:23` 和 `tooling/plugin-cli/src/package-files.ts:108` 向其调用方回报提醒，Studio 在 `horizontal/plugin-studio/src/build.ts:371` 放入构建警告。普通终端命令在范围外的 `tooling/plugin-cli/src/cli.ts:116`、`tooling/plugin-cli/src/cli.ts:136` 调用这两个函数时没传回调，所以作者在终端看不到提醒。终端若也要展示，接线位置是这两个命令出口。
2. **两处文档需统筹对齐。** 范围外的 `packages/plugin-sdk/README.md:132`、`packages/plugin-sdk/README.md:134` 仍把调用者修订号写成必填，`packages/plugin-sdk/README.md:9` 对公共提醒只介绍了刷新。总规范当前检出的 §5.9 到第 109 条（`specs/slimming-and-unified-permissions/spec.md:889`），S-105 两份文档按本轮提供的第 126 条记载依据，合并时需对齐总规范版本。
3. **留给正式构建的验收。** 真实三场景宿主配置、完整安装预览、安全 owner 文件、浏览器及默认搜索账号的整条回归尚待运行。上一轮完整安装预览在载入未构建的 Git 客户端与设计系统资源时中止，本轮读包验证不能替代预览。对插件开放真实删除的产品裁定，以及 W3 统一移除动作版本，均各自保留原归属。
