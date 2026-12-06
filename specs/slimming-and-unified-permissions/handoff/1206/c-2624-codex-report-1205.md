# 第 113 批 C 线 · #2624 执行报告（1205）

**合同判据已落在工作树。Git 写锁受沙箱限制，合并和两笔本地提交均未完成。** 分支 `codex-1205/c-2624` 的起点与交付时 HEAD 均为 `60ca2efef7ea45f1a88937d8ad84a13795c346c5`。本次新增提交 0，改动未暂存。执行合并命令时，`origin/main` 是指定目标 `9c29eb1388bd5e20bb369aff87efd3957894d5e6`。排队验证期间，共享引用前移到 `d860e21137`。两者与本分支的共同祖先都是 `c85f7a97a2`，三处冲突文件在这两个 main 提交之间没有差异。全程使用 Node `v24.15.0`，未访问 GitHub 或推送。

API 快照、health、boundary、secrets 均已通过。完整构建在 Swift 阶段受阻，23 个定向文件都没有进入用例执行。

## 合并与三处冲突

`git merge origin/main` 在写 `ORIG_HEAD` 时退出 128，尚未进入内容合并，索引中也没有冲突项。以下是对照两侧文件查明的逐处解法，均待统筹实际合入。

| 文件 | 两边应保留的内容 |
| --- | --- |
| `docs/system/CONTRACT-CHANGES.md` | 两边都在原第 485 行后追加。保留 C 线的拒绝文案归属和已存绑定拒绝码，保留 N 线的 C-06 子进程目录变量与供应商密钥隔离。main 对 `functions.rule.<key>` 的更名在另一处，也由 main 带入。 |
| `packages/plugin-runtime/src/action-provider.ts` | 保留 N 线 `called` 原对象作为 `scope.caller`，用 `pluginCallCaller(instance, called)` 得到处理器视图，将 `context.signal` 交给 scope 和 `pluginActionBeforeEffect`。在这次 `runInPluginAction` 外保留 C 线 `refusals.guard`，保留可用性过滤和传入场景的同一个 `refusals`。 |
| `packages/plugin-runtime/src/scene-provider.ts` | 保留 N 线只读回调用原信号、可写回调合上激活信号，范围仍持有原 `called`，将实际信号传给 `pluginSceneBeforeEffect`。在这次 `runInPluginScene` 外保留 C 线 `refusals.guard`，目标的两种可用性都经过 `refusals.availability`。 |

main 的服务、嵌套与委托调用继续沿用 #2619 的 `scope.signal` 传递。未执行依赖真实合并结果的 `pnpm merge:regenerate`。下述 API、构建和测试数据均来自原头上的工作树修改。

## 唯一判据

`packages/contracts/src/platform/actions.ts:586` 导出 `pluginMayNameTextKey(key: string, textPrefix?: string): boolean`。调用方传入宿主已确认的插件文案前缀时，可使用该前缀加点开头的键。省略前缀时，只接受 `isSharedRefusalTextKey` 中的完整键。共用集合仍由失败种类和场景不匹配码派生。

- 动作门从 Manifest 取前缀并创建门，见 `packages/plugin-runtime/src/action-provider.ts:31`。动作可用性、执行和共享给场景的门分别在同文件第 36、62、67 行。`packages/plugin-runtime/src/plugin-refusal-door.ts:25` 的 `mayName` 调合同函数，非字符串沿用原处理。
- 场景门捕获回调抛错并过滤目标可用性，见 `packages/plugin-runtime/src/scene-provider.ts:16`、第 35 行。共用门只处理键和它的参数。
- 路由回答体缺少可信前缀，`apps/local-host/src/ui-error-words.ts:505` 只传键。通用和原生路由分别从同文件第 436 行和 `apps/local-host/src/native-plugin-http.ts:100` 调它。#2625 可直接传入 `reader.textOwner.prefix`。
- 合同变更记录在 `docs/system/CONTRACT-CHANGES.md:493`。开发手册、插件 Skill 和 Runtime README 已同步。`pnpm api:update` 成功，重生 `contracts/platform/actions.txt` 与 `contracts/platform/plugin.txt` 两份快照。后者随 `packages/contracts/src/platform/plugin.ts:24` 的重新导出变化。生成器也补上了起点快照漏记的既有导出 `isSharedRefusalTextKey`。

## 动作和路由怎样读插件自己的句子

**插件的词包按激活实例登记。工作台错误出口查询的词包只含工作台自己的词。**

1. 激活时从插件得到语言包、核对它的 owner，再以 activation 登记，见 `apps/local-host/src/plugin-host-services.ts:239`、第 244 行。`packages/ui-host/src/text-sources.ts:30` 和第 36 行分别登记平台 reader 与插件 activation reader。第 40 行只存进激活表，第 43 行在停用时移除。
2. `apps/workbench/src/platform-languages.ts:10` 选择 owner 为 workbench 的资源，第 45–48 行从工作台自己的语言文件形成 `workbenchPlatformText`。`apps/local-host/src/ui-error-words.ts:486` 的 `workbenchHasKey` 只查其默认包，第 509 行的 `resolveActionErrorText` 先过这项检查，第 223 行的读取固定为工作台 owner。
   例如 `feed.rule-authoring.judgment-unavailable` 位于 `plugins/native/feed/locales/zh.json:44`，工作台中文词包中没有这个键。
3. 动作可把自己的键和参数带过插件门，但仅在插件包里的键在这个抛错出口返回 `null`。随后按原错误正文、错误种类与语言兜底，见 `apps/local-host/src/ui-error-words.ts:519`。当前 C 线的路由回答体同样没有插件 reader，只能翻译共用拒绝句。
4. 对照本地 Git 对象 `41edb2b6f2`（#2625）。该版本的 `apps/local-host/src/plugin-route-operations.ts:187` 用宿主派发的插件和安装身份取 `runningPluginText`，用于流和普通回答（第 194、209 行）。`apps/local-host/src/running-plugin-text.ts:20` 到第 29 行复核实例、返回激活 reader。该版本的 `apps/local-host/src/ui-error-words.ts:519` 到第 530 行从该 reader 对应语言包读插件键。B2 路由能翻译插件自己的键，当前动作出口仍会走原有兜底。本次没有合并读法。

## 沿用的内置集成分支

`apps/local-host/src/integration-registry.ts:250` 的 `sourceAccount` 给拉取方返回 `live` 和 `granted`。第 256 行的 `live` 要求驱动仍是登记的同一对象。内置驱动凭该登记视为在用，外装驱动另核当前分区实例。第 257 行内置驱动走自己的授权读取。基点 `c85f7a97a2` 的 `granted` 已按 `driver.builtin` 分支。#2624 原有增量把相同区别用于拉取中途停用复核，本次未改此文件。

登记来自 `apps/local-host/src/builtin-integrations.ts:56`，经 `apps/local-host/src/integration-registry.ts:343` 保存为 builtin。实际驱动包括 RSS、GitHub、Gmail 与 Catalog 各来源，见 `plugins/official-integrations/catalog/src/drivers.ts:69`。消费者 `apps/local-host/src/connector-source-pull.ts:106` 将授权检查交给来源账号请求，在第 120、125 行的失败和成功返回路径复核存活。

批次页将账号和 binding 的既有差异交给 N 线 N9，将后续 C7 驱动加载归 X 线，见 `specs/post-anticorruption-roadmap/reference/batches/113.md:285`、第 286 行。建议统筹把 `live` 这处分支随 X 线统一驱动加载收掉。

## 验证

| 命令 | 当前工作树实测结果 |
| --- | --- |
| `pnpm api:update` | 通过。两个公开入口均生成了新导出。 |
| `pnpm build` | 退出 1。contracts、kernel、plugin-runtime 编译完成，local-host 的 TypeScript 及 esbuild 产物已生成。失败在其后的 Swift 原生构建。 |
| `pnpm health:check` | 通过。基线 `c85f7a97`，API 变动提示为上述两份快照。 |
| `pnpm boundary:check` | 通过。71 个包，4,352 个源文件，错误 0。 |
| `pnpm secrets:check` | 通过。从共同祖先 `c85f7a97a2` 到现有 HEAD 扫描了 15,687 行已提交内容。新改动还在工作区，提交后需要再扫。 |
| `git diff --check` | 通过。已确认 10 个修改文件均未暂存，本次没有生成 `MERGE_HEAD`。 |

**23 个测试命令逐文件经过机器槽。每个都在用例启动前退出，没有产生通过数或失败断言。** 表内“—”均表示没有运行计数。单文件入口在 `scripts/run-tests.mjs:86` 取槽，第 159 行准备隔离环境，第 161 行才启动测试进程。`scripts/ci-linux-probe/run.mjs:26` 为本次隔离 Home 探测回环端口，23 份日志的原始错误均为 `Error: listen EPERM: operation not permitted 127.0.0.1`。没有使用真实 Home、更改运行器、修改断言、增加等待或调整隔离名单。

交接和 `60ca2efef7` 的提交说明仅记了第 3 步的文件总数。按约用 `node scripts/affected-tests.mjs --list packages/kernel/src/action-service.ts apps/local-host/src/local-host-scenes.ts tests/action-service.test.ts tests/feed-capture-scenes.test.ts tests/inbox-action-scenes.test.ts` 定位直接相关文件，再按场景执行、绑定、Feed/Inbox 和插件权限的调用链补足 15 个。此处列的是本次实际名单，与上一任名单逐项相同尚无凭据。#2619 项运行的是当前头上的相应文件。

| 范围 | 实际命令 | 通过数 |
| --- | --- | --- |
| 拒绝模型与扩展宿主 | `node scripts/run-tests.mjs tests/action-error-model.test.ts` | — |
| 拒绝模型与扩展宿主 | `node scripts/run-tests.mjs tests/security-invariants-extension-host.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/action-service.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/feed-capture-scenes.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/inbox-action-scenes.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/home-action-scenes.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/feed-inbox-scene-runtime.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/home-judgment-plugin-caller.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/inbox-scene-bindings.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/inbox-automatic-scenes.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/functions-scene-configuration.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/scene-default-rule-lifecycle.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/mcp-scene-effect-authority.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/security-invariants-plugin-scene-client.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/security-invariants-plugin-scenes.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/security-invariants-plugin-scene-writes.test.ts` | — |
| 场景与已存绑定 | `node scripts/run-tests.mjs tests/security-invariants-plugin-judgments.test.ts` | — |
| 冲突文件回归 | `node scripts/run-tests.mjs tests/plugin-runtime-integration.test.ts` | — |
| 冲突文件回归 | `node scripts/run-tests.mjs tests/plugin-events.test.ts` | — |
| #2619 相关 | `node scripts/run-tests.mjs tests/security-invariants-plugin-callback-context.test.ts` | — |
| #2619 相关 | `node scripts/run-tests.mjs tests/mcp-goal-events-state.test.ts` | — |
| #2619 相关 | `node scripts/run-tests.mjs tests/security-invariants-plugin-owner-files-lifecycle.test.ts` | — |
| #2619 相关 | `node scripts/run-tests.mjs tests/security-invariants-plugin-action-delegation.test.ts` | — |

原始输出逐命令保存在工作树内，未进入 Git。[验证日志目录](</Users/yijun/code/molis-work/.claude/worktrees/113-c-2624/.impeccable/qa/review/113-notes/c-2624-verification>)

## 受阻命令与原始报错

以下命令均在本工作树、Node 24.15 的 PATH 下执行。测试文件对应的完整命令见上表。

```text
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH

git merge origin/main
fatal: update_ref failed for ref 'ORIG_HEAD': cannot lock ref 'ORIG_HEAD': Unable to create '/Users/yijun/code/molis-work/.git/worktrees/113-c-2624/ORIG_HEAD.lock': Operation not permitted

git add -- apps/local-host/src/ui-error-words.ts docs/platform/PLUGIN-DEVELOPMENT.md docs/system/CONTRACT-CHANGES.md packages/contracts/src/platform/actions.ts packages/plugin-runtime/README.md packages/plugin-runtime/src/plugin-refusal-door.ts skills/molis-plugin-dev/text-and-appearance.md tests/action-error-model.test.ts tooling/gates/api/contracts/platform/actions.txt tooling/gates/api/contracts/platform/plugin.txt && git commit -m '统一插件动作、场景与路由拒绝文案键的合同判据'
fatal: Unable to create '/Users/yijun/code/molis-work/.git/worktrees/113-c-2624/index.lock': Operation not permitted

pnpm build
apps/local-host build: <unknown>:0: error: unable to open output file '/Users/yijun/.cache/clang/ModuleCache/2S232HFN52QDJ/SwiftShims-3DMJL40ENYFGZ.pcm': 'Operation not permitted'
apps/local-host build: /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk/usr/lib/swift/Swift.swiftmodule/arm64e-apple-macos.swiftinterface:5:8: error: could not build Objective-C module 'SwiftShims'
apps/local-host build: /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk/usr/lib/swift/Swift.swiftmodule/arm64e-apple-macos.swiftinterface:1:1: error: failed to build module 'Swift'; this SDK is not supported by the compiler (the SDK is built with 'Apple Swift version 6.3.2 effective-5.10 (swiftlang-6.3.2.1.2 clang-2100.0.123.2)', while this compiler is 'Apple Swift version 6.3.3 effective-5.10 (swiftlang-6.3.3.1.3 clang-2100.1.1.101)'). Please select a toolchain which matches the SDK.

node scripts/run-tests.mjs tests/action-error-model.test.ts
Error: listen EPERM: operation not permitted 127.0.0.1
```

Git 两个命令均退出 128，暂存失败后 `git commit` 没有启动。构建退出 1。日志同时记录了缓存写入被拒和 Swift SDK／编译器版本提示。保留默认缓存与原测试入口。

## 拒绝行为与 S 编号用例

本段没有由拒变放，也没有改动带 `S-` 编号的用例或既有断言。新增一条普通 IUI-22 合同用例（`tests/action-error-model.test.ts:244`），覆盖可信前缀、相似前缀、缺失前缀，以及两种删除提示的归属。`common.error.judgment-deleted` 仍归宿主，`common.scene-mismatch.judgment_deleted` 仍是共用场景提示。插件转抛宿主专有键时继续沿用原兜底。

原 PR 已有的安全用例改动需与本段区分。`60ca2efef7` 已把 BRC-05 S-89 已存绑定的第三处拒绝码从 `actions.scene_incompatible` 改成 `actions.binding_invalid`，仍拒绝，保留原 `text_key`。`9d7c7d91a7` 已给 S-95 RAC-2463 的停用与卸载两条路径补拒绝码，还给 S-95 的换包预览补上旧来源仍收到原 Bearer 的断言。

## 统筹接手

- 在可写本工作树 Git 元数据的环境先保全当前未暂存差异，再按指定 SHA 完成 main 合并，单列合并提交和判据提交，再在合并结果上重生快照、构建和验证。#2619 新增的三条 C-09 S-18（停用、撤权、嵌套委托）在 `9c29eb1388:tests/security-invariants-plugin-callback-context.test.ts:162`、第 179、205 行。当前 HEAD 尚无这三条。
- B2 可直接接此公开函数。待统筹决定的是动作错误出口从哪里取得报错插件的可信激活实例、由哪一线把插件自有词包的读取统一起来。集成内置分支按既有 N9／C7 驱动加载安排收口。完整测试、评审和远端交付仍由统筹负责。
