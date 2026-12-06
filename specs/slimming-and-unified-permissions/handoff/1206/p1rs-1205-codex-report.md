# 第 113 批 P1 判断规则、SDK 宽容读与网页搜索

写手 Codex，任务键 `p1rs`。分支 `p1/113-p1-rules-sdk-1205`，基线为 `origin/main` 的 `a06098e73f`。修改留在指定工作树，构建、提交、推送及全量回归交统筹。

**本批部分完成。** Agent 未知字段已能通过读包，呈现声明已按实际所需字段校验，现有网页搜索动作已能忽略多余键。仍有四处影响实际使用，分别是插件删除的公共拦截、场景写入端必填修订号、开发工具未产生 Agent 字段提醒，以及工作台和事项线仍按精确版本找动作。

## 逐项改动

| 项目 | 工作树位置 | 实际结果 |
| --- | --- | --- |
| 删除判断规则 | `modules/judgment-rules/src/authoring-actions.ts:57`、`:110`、`:139` | 删除动作显式列入插件受众，继续要求 `functions:manage` 并复用对象管理许可。该基线的 `plugin = false` 是本地定义器的形参，控制受众数组。实际动作原先没有 `action.plugin: false` 属性。 |
| 配置判断规则 | `modules/judgment-rules/src/authoring-actions.ts:67`、`:69` | `functions.authoring.configure` 的 TypeScript 输入和 JSON Schema 均允许省略 `expected_revision`。显式字符串和 `null` 保持原有含义。 |
| 生效规则改成未完成 | `modules/judgment-rules/src/authoring-actions.ts:93`、`tests/functions-authoring-actions.test.ts:226`、`:235` | 保留现有 `functions.would_become_incomplete` 拒存及原断言。判断条件仍是原记录能求值、改动后不能求值。 |
| Agent 声明 | `packages/plugin-sdk/src/agent-declarations.ts:28`、`:83`、`:106` | 删除五处字段名单、`strayFields` 和专用拒收信息。继续检查已知角色、提示词层级、工具和父子角色的执行权限。读包保留作者原文，额外字段不会给登记项添正文或权限。 |
| 呈现声明 | `packages/plugin-sdk/src/presentation-declaration.ts:16`、`:30`、`:137`、`:207`、`:301`、`:317`、`:352`、`:376` | 删除 `sameJson` 及其规范化序列化依赖。给值动作接收 `subjects`、`fields`，返回 `items`。概况动作能接受空输入，返回 `summary`、`subjects`、`start`。核对这些顶层字段及类型，保留只读、无模型调用、无外发、无计费和归属等约束。 |
| 网页搜索 | `tests/web-search-default-source.test.ts:141`、`:151`、`:161` | 在已选 Tavily 账号的原用例中同时传另一账号的 `source_id` 和 `search_depth: "advanced"`，断言仍选原账号，发出的请求保留指定查询词、条数和驱动原有的 `"basic"`。 |
| 作者手册 | `skills/molis-plugin-dev/skills-and-kits.md:83`、`skills/molis-plugin-dev/host.md:151`、`skills/molis-plugin-dev/ui.md:201`、`:219` | 替换 Agent 未知键导致整包拒收的旧规定。区分 SDK 接受的写法与当前工作台、场景入口实际可用的写法。 |

宿主的 `apps/local-host/src/agent-definitions/agent-declarations.ts:39`、`:54` 处理已登记的正文语言和存储，没有第二份未知字段拒收。被删除的 SDK 诊断原为内联文字，未发现只供这些分支使用的三语词条。

## 由拒变放

| 旧行为 | 当前行为 | 依据及验收 |
| --- | --- | --- |
| 有管理许可的插件不在删除动作的显式受众里 | 动作声明已列入插件。公共分发仍提前返回 `actions.forbidden`，实际删除待统筹 | 12-05 判断规则第 1 项、决定 103。声明断言在 `tests/functions-version-contract.test.ts:50`，管理、停用、声明规则保护及删除后查库在 `tests/functions-authoring-actions.test.ts:113`。 |
| 省略 `expected_revision` 在外层判断动作即为无效输入 | 外层已接受。内层场景动作依旧拒绝，实际后写覆盖待统筹 | 12-05 判断规则第 1 项。`tests/functions-scene-configuration.test.ts:108` 在同一目标先启用再停用，每次读回实际绑定。 |
| **RAC-2637 / S-105** 原断言要求整包、内置解析和预览逐一点名拒绝 `agent.execution`、`agent.roles[0].grants`、`agent.prompts[0].body`、`agent.subagents.budget`、`agent.subagents.roles[0].sandbox` | 五处都允许扩展键。读包后只取得作者按已知合同提供的方法正文和权限。开发期提醒仍缺 | 12-05 明选“忽略，开发时提醒”。仅改这条旧拒收断言。新读包与预览对照在 `tests/security-invariants-sandbox-agent-bodies.test.ts:118`，新开发期验收在 `tests/plugin-authoring.test.ts:31`。 |
| 给值和概况动作的输入、输出 Schema 只要与平台 JSON 不同就拒绝，连说明、额外可选字段和必填项排列也会触发 | 实际读取所需的字段和类型满足即可。调用者无法提供的额外必填输入、缺失承诺输出及类型错误仍拒绝 | 12-05 第 3 项、SCS-09、SSC-18。`tests/presentation-surface-contracts.test.ts:187`。 |
| `objects[].actions[].ref`、事项部件引用必须有匹配的 `@version`。概况和启动入口必须同时匹配 ID 和版本，动作不可用时的下一步按完整串匹配 | SDK 接受裸能力 ID。只有一个所属动作时，过期版本也能按 ID 校验；目录校验也接受带非数字后缀的引用。多个同 ID 定义时按给出的版本消歧，避免挑错动作。已知外部缺失、错误归属、指向自己或缺少启动合同仍会报错 | 12-05 第 3 项，SSC-06、SCS-15、SSC-18、MLC-09。`tests/presentation-surface-contracts.test.ts:161`、`:238`、`:257`，`tests/work-item-sources.test.ts:28`。 |

网页搜索在该基线上已是宽容读。`horizontal/agent-host/src/tool-catalog.ts:97` 仅将原生 `web-search` 列入未提供的工具，没有输入处理器。实际动作 `connectors.web_search.query` 经 `packages/kernel/src/action-service.ts:69` 投影输入，`apps/local-host/src/web-search-actions.ts:27`、`:40` 只把 `query` 和 `count` 传给搜索服务。默认账号由 `apps/local-host/src/connector-web-search.ts:102` 从保存的设置选定。单独的 `apps/local-host/src/web-search-http.ts:32` 严查的是修改默认来源的设置请求。此次没有修改 Agent Host 源码或启用原生工具。

## 保留的冲突行为与待统筹事项

1. **插件删除。** `packages/contracts/src/platform/actions.ts:492`、`:497` 对显式列入受众的插件也禁止 `destructive`。`packages/kernel/src/action-metadata.ts:55` 先做这道检查，调用到不了 `apps/local-host/src/judgment-rules-actions.ts:19` 的统一管理许可。`modules/judgment-rules/src/store.ts:243` 实际执行 SQL DELETE；用原 key 重新创建会取得新 ID、清空上次试跑。保留真实效果分类。统筹需协调 C-08 单一确认链和“有管理许可的插件可删除”两者如何同时兑现。新增的管理插件验收在当前基线上会失败。
2. **省略修订号。** `apps/local-host/src/judgment-rules-actions.ts:142`、`:151` 转发到同一场景动作，`packages/contracts/src/platform/action-scene-configuration.ts:5`、`:26` 仍必填，故返回 `actions.input_invalid`。`packages/contracts/src/platform/actions.ts:637` 的选项类型仍必填，`packages/kernel/src/action-service.ts:559` 对缺省值也会比对。统筹需让原合同、宿主适配和内核保留“未传”的语义，保留 `before_write`、撤权和原提供方复核。**显式传错修订号**时仍返回 `actions.binding_changed`（“配置已变化，请刷新后再试”），原绑定不变。显式 `null` 表示预期尚未绑定。若校验通过后到提交前发生真并发，消费方原子写入仍可返回 `functions.conflict`、`inbox.revision_conflict` 或 `feed.revision_conflict`。原实现在 `modules/judgment-rules/src/judgments.ts:34`、`plugins/native/inbox/src/scene-bindings.ts:33`、`plugins/native/feed/src/out-rules.ts:115`。
3. **S-105 开发期提醒。** CLI 的校验、打包和创作台均经范围外的 `packages/plugin-sdk/src/manifest-advisories.ts:31` 收集提醒，三个消费者分别在 `tooling/plugin-cli/src/validate.ts:10`、`tooling/plugin-cli/src/package-files.ts:108`、`horizontal/plugin-studio/src/build.ts:371`。应在这条作者诊断链上汇总未知字段，并让提示能按语言呈现。原始签名材料仍由 `packages/plugin-sdk/src/package-manifest.ts:19` 保留。实际安全块继续在 `packages/plugin-sdk/src/database-declarations.ts:23` 和 `packages/plugin-sdk/src/owner-files-declaration.ts:16` 拒收。范围外的 `docs/system/security-invariants/S-105.md:5` 仍引用旧断言和五处整包拒收，需同步该句及用例名。
4. **呈现运行期。** `horizontal/surfaces/src/operations.ts:13`、`:79` 和 `horizontal/surfaces/src/ports.ts:102` 仍精确匹配版本化引用，裸 ID 可能在 SDK 验收通过后没有按钮或下一步。`horizontal/mainline/src/items.ts:55` 调用的 `packages/contracts/src/platform/work-items.ts:78` 仍要求版本后缀。`packages/contracts/src/platform/presentation-declaration.ts:99`、`:108` 和 `apps/local-host/src/surface-home-directory.ts:89`、`:95` 仍要求概况或启动入口的精确版本。事项部件自己的输入输出形状另由 `packages/contracts/src/platform/work-items.ts:85`、`:95` 整体比较。统筹需协调这些类型和解析入口，保留同名动作的归属与授权。
5. **公开 API。** `PresentationCatalog` 从接收 ID 和版本改为仅接收 ID，由 `packages/plugin-sdk/src/presentation.ts:13` 公开导出。判断规则动作的公开输入类型也变动。统筹统一构建后需跑 `pnpm api:update`、复核调用方及快照，通过 CI `full-suite` 跑 SDK 共享核心回归。

## 统筹要跑的测试文件

统一构建后用 `node scripts/run-tests.mjs <文件…>`。浏览器和宿主用例由统筹在具备相应权限的环境运行。

| 范围 | 文件 |
| --- | --- |
| 判断删除、留存、拒存和修订 | `tests/functions-authoring-actions.test.ts`、`tests/functions-version-contract.test.ts`、`tests/functions-scene-configuration.test.ts`、`tests/action-service.test.ts`、`tests/functions-draft-retention.test.ts`、`tests/function-scene-authoring.e2e.test.ts`。模块 README 另外要求 `tests/functions-system-capability.test.ts`、`tests/project-deletion-owners.test.ts`、`tests/functions-plugin.test.ts`、`tests/functions-choice-validation.test.ts` |
| S-105 与安全块 | `tests/security-invariants-sandbox-agent-bodies.test.ts`、`tests/plugin-authoring.test.ts`、`tests/security-invariants-plugin-project-database.test.ts`、`tests/security-invariants-plugin-owner-files.test.ts`。提醒接线后加跑 `tests/plugin-studio-build.test.ts` |
| 呈现与事项线 | `tests/presentation-surface-contracts.test.ts`、`tests/work-item-sources.test.ts`、`tests/surface-home-contracts.test.ts`、`tests/security-invariants-surface-installation.test.ts` |
| 网页搜索与原生工具目录 | `tests/web-search-default-source.test.ts`、`tests/agent-host-tool-catalog.test.ts` |

统一构建后的共享 SDK 必跑文件清单见 `packages/plugin-sdk/README.md:298`。上表列出本项直接受影响的 owner 用例。

## 写手实测

使用 Node 24.15.0、pnpm 11.9.0。在临时目录按本工作树锁文件离线安装依赖，直接加载本次 TypeScript 源码，经 machine-slot 串行验证。没有启动宿主、绑定端口、使用真实 Home 或运行 `pnpm build`。

| 验证 | 结果 |
| --- | --- |
| SDK 和判断规则源码的 TypeScript 无输出检查，`git diff --check` | 均通过。类型检查使用临时源码映射，正式工作区构建由统筹执行。 |
| `tests/presentation-surface-contracts.test.ts`、`tests/work-item-sources.test.ts`、`tests/functions-version-contract.test.ts`、`tests/surface-home-contracts.test.ts` | 四个完整文件分别通过 26、4、9、9 个用例。 |
| `tests/action-service.test.ts:423` 的现有场景用例 | 通过。真实 SQLite 场景覆盖显式修订、冲突、权限和提供方身份。以上合计 49 个仓内用例通过。 |
| 五项临时行为验证 | ① 实际读包接受五处 Agent 扩展键，方法正文和权限保持一致，安全块未知字段仍拒。② 外层配置 Schema 接受省略，内层真实 Schema 因缺少修订号拒绝。③ 已列为受众且持管理权限的插件经真实 ActionService 得到 `actions.forbidden`，删除处理器未执行。④ 真实搜索动作和网关只向替身搜索服务传入 `query`、`count`，缺少查询词仍拒。⑤ 实际规则动作拒绝把可求值规则改成未完成，SQLite 读回原记录。 |
| `tests/plugin-authoring.test.ts:31` 新的 S-105 作者用例 | **失败，保留断言。** 真实 CLI 的校验与打包都成功，校验回传空提醒数组，预期为一条指向清单的提醒。这是范围外诊断接线的具体缺口。 |
| 完整安装预览、搜索默认账号及宿主场景用例 | 安装预览测试在加载未构建的 Git 客户端和设计系统资源时中止，未执行安全断言。真实搜索供应商请求、整份安装预览及宿主配置场景留给统筹统一构建后复测。 |
