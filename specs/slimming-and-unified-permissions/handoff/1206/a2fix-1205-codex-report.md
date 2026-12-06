# 113 A2 · PR #2645 合并与 CI 复核（负责人 Codex）

**已在独立本地检出合入 main `f2592551b1`，交付提交为 `1c9ab21ca6`。上次 CI 的 5 个红文件中，已修 1 处终端产品回归、更新 2 个普通回归测试，另 2 个涉及 S- 断言，留给统筹裁定。** 构建、API 快照、健康门禁和测试类型基线均通过。真实浏览器、监听端口及 GitHub 重跑仍待验证，当前不能宣称 CI 全绿。

## 5 个红文件

| 旧 CI | 根因与核验 | 处理与结果 |
| --- | --- | --- |
| 合同门禁 `artifact-host-writers`，日志 `145656108433.log:569`、`:583` | A2 取消角色发布，Characters 宿主已无 `registerVersion`，旧名单仍要求它是成果写入方。CI 列出的唯一差异是 `characters-host.ts`；修前本地同样 1/2。 | 在 `tests/artifact-host-writers.test.ts:13` 移除已退役的写入方，保留第 47 行“真实调用者与名单完全相等”的断言。 |
| 产品子集 3/6，`memory-unknown-facts`，日志 `145656108513.log:421` | A2-M2 要求记录真实执行者。对一条来源未知的旧记忆执行停用、启用、改正文，三次都有已知执行者。旧测试把第一条新历史当作最后一次正文编辑，修前本地实测版本 `2 !== 4`。生产写入见 `horizontal/memory/src/edits.ts:46`，依据见 `specs/slimming-and-unified-permissions/spec.md:485`。 | `tests/memory-unknown-facts.test.ts:60` 精确比对三次操作的版本、顺序和执行者。保留未知来源、初始历史为空、底层元数据与重开后一致性的断言。 |
| 安全组 3/8，`security-invariants-plugin-terminals.e2e`，日志 `145656108669.log:446`、`:495` | 两次在同一句“当前未在运行”超时。终端尝试重新连接已停止的任务时，服务明确返回 `attached:false, started:false`（`horizontal/runtime-host/src/adapters/terminal-pty.ts:174`）。A2 删除旧“发布并使用”提示时，把确定的空闲状态也改成了猜测式文案。 | 保留事件分支 `apps/workbench/src/browser/characters/terminal.ts:76`，改为显示“终端当前未在运行。可以开始新任务。”。三语改动在 `apps/workbench/resources/locales/zh.json:2363`、`en.json:2497`、`ja.json:2323`。保留 E2E 第 93 行的原断言及超时。 |
| 产品子集 3/6，`workflows-delegation`，日志 `145656108513.log:429` | S-irreversible-callers 用 `{draft}` 接收创建结果，再读 `draft.character_id`、`draft.revision` 与目录的 `draft_revision`。A2 的生产合同返回 `{character}`，保存即生效。这条正向准备会在实际拒绝断言之前失败。位置为 `tests/workflows-delegation.test.ts:260`、`:264`。 | **待裁定。** 建议改用保存结果的稳定 ID，读出目录和角色正文，先验证标题、状态与正文。保留工作流原拒绝码和原原因、未获授权 MCP 的 `mcp.action_revoked`，分别在拒绝后读回并严格比较完整快照。进程内真实 Host 已证实工作流拒绝后未写入，其余 MCP 端到端路径待实跑。 |
| 产品子集 5/6，`local-web-actions`，日志 `145656108516.log:375` | S-15 内的 RAC-338 正向对照假设 Characters 仍持有 `artifact:write`（`tests/local-web-actions.test.ts:398`）。角色退出成果发布后，真实 Host 发现结果里已没有这个授权。后面的跨提供方隔离断言仍有意义。 | **待裁定。** 建议用平台资料服务的 `materialsActions.capture` 与真实路由权限作正向对照，精确检查提供方、动作、`artifact:write` 和 `allowed_actions`。该路由本就需要 `workspace:read`（`apps/local-host/src/local-owner-permissions.ts:42`、`:89`）。保留另一个提供方两次 `actions.forbidden`、处理器调用 0 次，以及原 Todo 撤权断言。已在进程内真实 Host 验证这组条件。 |

两个产品子集的原始日志只报文件和两次尝试，未给出子用例堆栈。上表分别写出本地实际复现和可从现行合同确定的冲突；能否排除同文件还有其他 HTTP 失败，须等实跑。合并结果汇总作业 `145676107149.log:77`、`:83`、`:85` 依次收到合同门禁、安全组、产品子集三个失败状态，没有第六个独立错误。[原 CI 运行](https://github.com/molis-ai/molis-work/actions/runs/47513774868)

## 合并与交付

- 起点为 [PR #2645](https://github.com/molis-ai/molis-work/pull/2645) 的头 `0f8c68a5f5`。首次合并 `0faa870b99` 得 `0bdb401a73`。CI 修复独立提交 `099de73016`，只动上表的三种语言文件和两个普通测试。
- 验证期间 main 合入插件 UUID 与草稿刷新改动。再次使用 merge 合入 `f2592551b1`，生成 `1c9ab21ca6`。角色直存、写入前后撤权检查与 main 的插件 UUID 模板查找均保留。接线见 `apps/local-host/src/characters-host.ts:25`、`apps/local-host/src/characters-http.ts:39`、`apps/workbench/src/browser/characters/client.ts:159`、`modules/characters/src/action-handlers.ts:163`、`:198`。测试夹具在 `tests/characters-roles-service.test.ts:163`、`:194` 去掉模板包版本。S-18 原调用者测试只解决导入冲突，逐行比对带断言的行与合并前完全一致。
- `tooling/gates/test-typecheck-baseline.json:3` 逐文件取两个父提交的较小值，某侧缺失按零处理。两轮合并均独立复核全部文件，没有 `total`。本轮从 3395、3447 两个父基线得到 3393。按合并驱动运行 `pnpm merge:regenerate`，最终重建 `tooling/gates/api/contracts/modules/characters.txt` 与 `tooling/gates/api/contracts/services/assistant.txt`。
- 原工作树的 Git 元数据受本机沙箱限制。实际 `git fetch origin main` 无法写 `FETCH_HEAD`，`git merge origin/main` 无法创建 `ORIG_HEAD.lock`。已在独立检出完成真实合并和提交，最终以原仓库验证 Git bundle。原工作树仍在 `0f8c68a5f5`，没有推送。

## 本批边界核对

- 角色修改由 `apps/local-host/src/characters-host.ts:44` 送入统一权限服务，写事务开始和提交前再次检查授权（`modules/characters/src/action-handlers.ts:198`）。记忆逐条检查 `asset:edit:memory:<id>` 并在写入时复核（`apps/local-host/src/memory/memory-host.ts:262`、`memory-effect.ts:83`）。两个受保护测试的旧前提都不能作为把成果写权限重新给角色的理由。
- **现存的非安全硬限额。** 记忆写入仍硬拒 400 字以上正文（`horizontal/memory/src/shapes.ts:12`、`horizontal/memory/src/edits.ts:35`、`packages/contracts/src/services/memory.ts:552`）。导入角色仍以固定 60,000 字符拒绝加载（`horizontal/agent-host/src/character-import.ts:22`）。两项在 main 已存在，后者未按实际模型预算派生，均与“只守 C-01..C-12”的批次目标有差距。
- **现存的权限分支。** 本机 Web 入口仍依靠逐提供方维护的权限表（`apps/local-host/src/local-owner-permissions.ts:89`、`:116`，`apps/local-host/src/local-web-actions.ts:45`）；角色可选能力目录仍声明 `artifact:read`（`modules/characters/src/actions.ts:43`），但处理器只读 Agent 动作目录（`modules/characters/src/agent-actions.ts:17`）。这些机制在 main 已存在，本次修红没有增加插件特判。健康门禁仍在整个平台计有 259 处插件名称命中。
- **角色版本清理还有文字残留。** `apps/local-host/src/assistant/assistant-http.ts:203`、`:284` 与 `horizontal/agent-host/src/character-import.ts:27` 的注释仍说“pinned/fixed version”。现行角色按稳定 ID 保存，运行使用启动时读到的内容。上述残留与五个红文件分开记录。

## 验证结果

所有结果均来自提交 `1c9ab21ca6`，Node 24.15.0、pnpm 11.9.0。核对交付时，GitHub 的 main 与原仓库的 `origin/main` 都指向 `f2592551b101a140372b48c59d0c3198511020c0`。

| 检查 | 结果 |
| --- | --- |
| `pnpm -s build` | 通过。Swift/Clang 模块缓存设在可写临时目录。打包工具报告 xterm 及其 fit 插件的默认导出警告，退出码为 0。 |
| `pnpm -s api:update` | 通过。合并再生成后，正式复跑写入 0 个、删除 0 个快照。 |
| `pnpm -s health:check` | 通过，对照 `f2592551`。翻译问题 0，测试双加载 0。7 份公开 API 快照相对 main 有变化，包括角色稳定引用与记忆执行者。 |
| `pnpm -s typecheck:tests:check --base origin/main` | 通过。当前已知诊断 3393 条，分布在 776 个文件，与逐文件基线一致。 |
| 不依赖监听端口的 14 个测试文件 | 逐文件完整运行，共 **146/146** 通过。见下表。 |
| 另外两个文件中可独立实跑的用例 | `characters-native-execution` 的真实准备工作、5 种命令参数及两处撤权恢复 4/4；`security-invariants-assistant-memory-management` 的 A2-M1 非本人操作与整批无写入 1/1。与上行合计 **151/151**。 |
| 针对冲突与旧 CI 的行为检查 | 真实 Host 中，工作流删除被拒并保留角色，资料提供方与另一宿主提供方的权限隔离如上表。临时终端视图用真实事件处理器和三种语言包核对了空闲、已启动、已连接、断线四种显示。角色模板写入使用真实 Characters 存储，验证 UUID 与角色 ID 关联、同一请求重放只有一份、提交前撤下模板不写入。终端挂载和模板提供方使用测试替身。 |

下表均为仓库 `tests/` 下完整的 `.test.ts` 文件。

| 文件 | 通过 | 文件 | 通过 |
| --- | ---: | --- | ---: |
| `artifact-host-writers` | 2 | `memory-unknown-facts` | 5 |
| `characters-roles-service` | 12 | `security-invariants-plugin-original-caller` | 16 |
| `character-template-adoption-contract` | 3 | `character-role-scope-contract` | 6 |
| `role-template-contract` | 6 | `role-template-sdk` | 9 |
| `characters-actions` | 1 | `memory-service` | 31 |
| `memory-upkeep` | 32 | `memory-classification-edit` | 13 |
| `security-invariants-character-role-scope` | 5 | `artifact-type-gate` | 5 |

**环境阻塞。** 用 `node scripts/run-tests.mjs` 对原 CI 的 5 个红文件逐个重跑，5 次均在 `scripts/ci-linux-probe/run.mjs:25` 初始化临时端口时返回 `listen EPERM 127.0.0.1`，尚未进入测试。上表可离线运行的文件使用同一源码与 Node 测试器，在机器重任务槽内按文件以 `node --import tsx --test --test-concurrency=1` 运行，每次独立 Home、文件密钥后端和临时目录。原生 PTY 用例自身也需要监听端口；本机未提供约定的隔离浏览器。请统筹在可监听端口的环境逐个复跑以下三个文件，其中两项 S- 先裁定正向前提。未更改断言强度、等待时长或隔离名单。

```sh
node scripts/run-tests.mjs tests/workflows-delegation.test.ts
node scripts/run-tests.mjs tests/local-web-actions.test.ts
node scripts/run-tests.mjs tests/security-invariants-plugin-terminals.e2e.test.ts
```

## 在原工作树接收提交

[本地 Git bundle](./a2fix-1205.bundle) 已由原仓库 `git bundle verify` 验证通过。另从相同起点建干净检出，实际执行下列 fast-forward，提交和整棵 Git 树与验证过的检出完全一致，工作区干净。最后在指定原工作树再次执行同一命令，沙箱仍拒绝打开 `FETCH_HEAD`；原分支保留在 `0f8c68a5f5`。统筹可在该工作树执行以下命令。

```sh
git pull --no-rebase --ff-only '/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/a2fix-1205.bundle' a/113-a2-roles-memory
```

目标提交 `1c9ab21ca6b035e139b05f99a1814c41d40f2b71`。这条命令只从本机 bundle 读取。
