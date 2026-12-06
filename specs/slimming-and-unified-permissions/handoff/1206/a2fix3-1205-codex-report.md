# 第 113 批 A2 · PR #2645 第三轮全量回归复核（负责人 Codex）

**交付提交 `e2d98f137cd557c6a8a63d2dc74848c663867f5f`。构建、health、测试类型门禁通过。七个报告文件中，五个已处理，一个侧栏用例在原 CI 重试通过，一个产品回归仍阻塞合并。** [PR #2645](https://github.com/molis-ai/molis-work/pull/2645) · [原全量运行](https://github.com/molis-ai/molis-work/actions/runs/47566314457) · [可直接粘贴的 PR 正文](./a2fix3-1205-pr-body.md)

## 七个文件

| 文件（均在 `tests/`） | 定性 | 处理与证据 |
| --- | --- | --- |
| `memory-renewal.test.ts` | **产品回归，未修复** | A2 在 `594fd0d633` 为续期加了撤销收据，并在启用、停用两例中加入撤销断言。真实 SDK 中，启用条目续期到 v2、停用条目续期到 v3。重启后原始记录和重放结果均正确。第 44 行撤销才报 `MEMORY_SCOPE_DENIED`。本轮保留整个文件，本机 12/14。 |
| `memory-renewal-http.test.ts` | **有意改动** | A2-M2 要求从可信上下文记录实际执行者，停用现在也写一条历史。旧测试预期两条，现逐项核对创建、停用、续期三个版本的执行者和期限。未经授权请求、外部身份字段、跨项目、旧操作冲突的原断言保留。已用进程内真实路由验证重复请求、改日期及换动作的 409、后续编辑后的旧请求 409、重启读回。整文件待 HTTP 环境。 |
| `memory-settings-renewal.e2e.test.ts` | **有意改动** | 两例原本都在第 86 行把取消后的历史数写为 1，当时已经发生创建和停用。现核对这两条原始记录、唯一一次续期及可选的后续编辑，并核对重放前后整段历史。保留取消零请求、原请求重送、界面显示冲突、停用状态及重启后 SDK 原值的断言。项目 Host 中两条数据路径均已跑通，浏览器待复跑。 |
| `memory-presets.test.ts` | **有意改动，含一处 A2 用例接错查询** | 关闭记忆前后严格比较完整历史，逐版检查“本人创建、本人编辑、助理停用”。关闭后的各条拒绝和零写入断言保留。A2 撤掉公开清空预览时用 `list(scope: "project")` 代替预览计数，但普通列表只列明确指定的范围。现以本人身份读 `character` 范围，核对重启前写入的准确 ID，再用原断言校验项目清空回执。6 个离线用例通过，含原 CI 两个失败用例。另 1 个用例需要 HTTP。 |
| `action-effect-inventory.test.ts` | **有意改动** | A2 的两条一步删除命令接替旧 apply 入口，项目成员状态动作也可以移出成员。同步已审定的 `destructive` 夹具和设计稿。测试文件、全集相等和五类效果断言原样保留。进程内真实目录验证通过；整文件的建项夹具需要监听端口。 |
| `action-catalog-wording.test.ts` | **产品回归，已修** | `characters.state@1` 说明改为“选择你有权编辑的角色原件，再选择启用、停用或删除。” 中文缺省说明和中、英、日三个语言包共用同一语义，动作声明通过 `description_text` 接入现有目录翻译。原测试 1/1 通过，并用实际目录解析器读回三种语言。 |
| `side-pane-workspace.e2e.test.ts` | **与本 PR 无关** | **不是本 PR 引起的**。A2 相对分叉点没有改侧栏、图标展开与滚动代码、公共样式或本测试。角色页样式只删除 `.roles-drawer__notices`、`.roles-ver*` 等局部规则。原 A2 分片第一次报位移 1px、滚动 0，重试同一提交整文件 9/9 通过。main 最近一次实际执行到该文件的定时全量也为 9/9，见下。 |

设计原文为“历史和变动记录从可信调用上下文记录实际执行者”以及“记忆（去两步 `preview→apply` 与 7 下拉矩阵）”。前者对应停用历史的精确变化，后者对应已删除的公开预览和两个 apply 动作。普通 `list` 的范围、项目清空包含角色条目的合同，以及本人选择的记忆期限继续有效。七份文件中没有整份测试仅为已删除能力而存在。[A2-M1、A2-M2 与决定 70 / D-16](https://github.com/molis-ai/molis-work/blob/3fe5701139c5a330efe03c556ba026ac13898b0d/specs/slimming-and-unified-permissions/spec.md#L484-L489) · [本人明确续期的原合同](https://github.com/molis-ai/molis-work/blob/3fe5701139c5a330efe03c556ba026ac13898b0d/specs/prologue-memory-strategy/spec.md#L2088-L2094)

## MEM-15 阻塞位置

Work 在 `edits.ts` 把原版本写进续期的撤销收据。重开后本人调用撤销，正式存储应保留同一个 ID、同一原始状态，只把到期时间恢复为旧值。实际运行中，启用和停用两例重复请求都成功，只有撤销被拒。拒绝之后，读取 SDK 原记录和管理历史与撤销前完全相同。[Work 续期收据](https://github.com/molis-ai/molis-work/blob/3fe5701139c5a330efe03c556ba026ac13898b0d/horizontal/memory/src/edits.ts#L91-L112) · [MEM-15 原断言](https://github.com/molis-ai/molis-work/blob/3fe5701139c5a330efe03c556ba026ac13898b0d/tests/memory-renewal.test.ts#L33-L49)

锁定的 Prologue `16d157178c` 用 `restore` 取回旧快照，然后按这次写入的目标期限核权。目标期限在过去，新提交返回 `MEMORY_SCOPE_DENIED`。上游 main `2b6a3b69b` 的这段实现与锁定提交一致。Work 的编辑授权通过也无法让 SDK 提交这个状态。需要正式存储主人支持凭原续期操作撤回期限，并保留同条目、所见版本、当前授权与取消检查。换包按仓库约定需经用户确认并指定已合入的上游 main 提交。本轮没有替换 vendor 或改变测试预期。[SDK 恢复与提交检查](https://github.com/molis-ai/molis-prologue/blob/16d157178c312e2604506bbea6e2b3b1a5689de6/packages/sdk/src/memory/core/memory-mutations.ts#L217-L247) · [SDK 期限规则](https://github.com/molis-ai/molis-prologue/blob/16d157178c312e2604506bbea6e2b3b1a5689de6/packages/sdk/src/memory/core/access.ts#L304-L321) · [受控 vendor 约定](https://github.com/molis-ai/molis-work/blob/3fe5701139c5a330efe03c556ba026ac13898b0d/AGENTS.md#L75)

## 效果清单与安全断言

| `destructive` 清单变化 | 原因 |
| --- | --- |
| 加入 `characters.members.state` | A2 的角色权限收口把它从 `local_write` 改为 `destructive`，因为同一动作可以把成员移出项目。`characters.state` 是原件的独立动作，已在清单中。 |
| `memory.batch.apply` → `memory.batch.change` | 一步命令可以永久删除所选条目。 |
| `memory.session.clear.apply` → `memory.session.clear` | 一步命令可以清除会话记忆。 |

实际目录与随包清单合计 1,216 个不同的动作 ID。逐个核对声明，并逐项比较 4 个 `exec`、16 个 `external_send`、34 个 `destructive` 和 8 个单独审定的 `local_write`。后者是专门钉住的子集。A2 的 `characters.content.read`、`characters.source.file` 为 `read`，新建、保存角色为 `local_write`，本机启动角色为 `exec`。本轮没有改动作的运行时分类。[A2 已有角色分类](https://github.com/molis-ai/molis-work/commit/55ab93b84a) · [原分片清单差异](https://github.com/molis-ai/molis-work/actions/runs/47566314457/job/145819929840)

**本轮 S- 断言变化为零，运行时“由拒变放”条目为零。** 没有删改身份注入、非本人、撤权、关闭写入、跨项目或旧重试冲突的拒绝断言。没有加等待、重试或隔离名单。PR 上一轮已审定的 S-15 / RAC-338、S-irreversible-callers 正向准备改动见上一轮报告。[上一轮 S- 报告](./a2fix2-1205-codex-report.md)

## QEA-10 对照

A2 原运行的 38/60 分片明确列为 `flaky, failed and then passed on a retry`，第一遍 8/9，第二遍 9/9。main 自身的定时全量 `47448286120` 在提交 `532eb73575` 上记录此文件 9/9。准确合并基线 `fb771a6545` 的 push 验证复用了合并队列结果，未找到该 SHA 单独执行此文件的记录。从定时全量到这个 main，`side-panel.ts` 唯一改动是对象工作终端退役时收窄快捷键选择器，锚定与滚动逻辑没有改。这些证据支持本 PR 不修侧栏，并保留其全部像素断言。[A2 联合日志](https://github.com/molis-ai/molis-work/actions/runs/47566314457/job/145819929811) · [main 定时全量分片](https://github.com/molis-ai/molis-work/actions/runs/47448286120/job/145445088267) · [准确 main 的 CI](https://github.com/molis-ai/molis-work/actions/runs/47566632734)

## 构建与复跑

使用 Node 24.15.0、pnpm 11.9.0，离线安装锁定依赖。按文件在本机重任务槽中运行 Node 测试器，每次使用独立临时 Home 和文件密钥后端。

| 检查 | 结果 |
| --- | --- |
| `pnpm build` | 通过。打包器有两条既有的 xterm 默认导出警告。 |
| `pnpm health:check` | 对照 `fb771a65` 通过，翻译问题 0、测试双加载 0。 |
| `pnpm typecheck:tests:check --base origin/main` | 通过，775 个文件的 3,390 条已知诊断与逐文件基线一致。 |
| `pnpm merge:regenerate`；`pnpm api:update` | 合并后无待重生成路径。最终 API 生成写入 0、删除 0。 |
| 单文件离线用例 | `action-catalog-wording` 1/1、`memory-presets` 可离线的 6/6、`memory-unknown-facts` 5/5、`characters-actions` 1/1、`security-invariants-character-role-scope` 5/5。完整 `memory-renewal` 12/14，两个失败见上。 |
| 进程内补充实测 | 个人记忆走真实 JSON 路由、Action Service、SDK 与 SQLite，覆盖重复请求、冲突及重启。项目中分别跑了有后续编辑和无后续编辑两条重试路径，严格比较重启后的完整历史及 SDK 原始状态。另经实际 Host 目录核对动作全集与三语说明。这些检查没有使用 TCP 或浏览器。 |

统筹在可监听回环端口、可启动独立测试浏览器的环境逐个运行以下文件。前两项和预设中的一个用例走 HTTP，后两项使用浏览器。QEA-10 用于跟踪已知偶发。待 SDK 支持撤回期限后，再单独复跑 `tests/memory-renewal.test.ts`。

```sh
node scripts/run-tests.mjs tests/memory-renewal-http.test.ts
node scripts/run-tests.mjs tests/action-effect-inventory.test.ts
node scripts/run-tests.mjs tests/memory-presets.test.ts
node scripts/run-tests.mjs tests/memory-settings-renewal.e2e.test.ts
node scripts/run-tests.mjs tests/side-pane-workspace.e2e.test.ts
```

## Git 交付

原工作树从干净的 `3fe5701139` 开始。`git fetch origin main` 被拒写 `FETCH_HEAD`，原处 merge 被拒写 `ORIG_HEAD.lock`。独立检出直连 GitHub 时 DNS 受限，通过 GitHub 连接核对远端 main 与本地已抓取引用的完整 SHA 一致，随后取该引用完成真实 merge。合并提交 `7719965c6f` 两个父提交依次为 `3fe5701139`、`fb771a6545`。合并无冲突，测试类型表逐文件等于两个父表的较小值（父表总数 3,393、3,444，结果 3,390）。修复提交 `e2d98f137c`。两个提交都带指定的 Co-Authored-By 末行。

[Git bundle](./a2fix3-1205.bundle) 已由原仓库执行 `git bundle verify`。另在干净检出从 `3fe5701139` 实际执行下面的 pull，收到的提交和整棵树与实测检出一致。原工作树仍在 `3fe5701139`，没有推送。统筹在指定工作树接收即可。

```sh
cd /Users/yijun/code/molis-work/.claude/worktrees/113-a2-1205
git pull --ff-only --no-rebase '/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/a2fix3-1205.bundle' a/113-a2-roles-memory
```
