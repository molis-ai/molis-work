# 113 P1 AI 运行时第四轮安全复审修正

**五项修正已落到工作树，四个改动包构建通过。安全回归有红灯，已按约定停止。** 独立临时 Home 下的补跑共有 66 项通过。最后运行的 S-18 文件前三项通过，最后一项尚未报告结果时 Node 进程因内部断言退出。原断言保留，整轮安全验收尚未通过。

基准与当前 HEAD 均为 `49393d62dc`，分支为 `p1/113-p1-agent-host-1205`。代码改动均在指定工作树，未提交、未推送。下列文件行号以本次工作树为准。

## 红灯停在哪里

`tests/security-invariants-plugin-callback-context.test.ts:205` 检查停用发起委托的插件时，下游仍在等待的调用能否立即收到停止信号。同文件的普通回调、停用插件、撤销授权三项已通过。随后 Node 24.15.0 在 `node::InternalCallbackScope::Close()` 报 `Assertion failed: (env_->execution_async_id()) == (0)`。测试器记录 3 通过、1 个文件级失败，没有输出最后一个 S-18 的业务断言结果。原因尚未确定。看到红灯后未再运行测试、调整代码或修改断言。[本次 S-18 原始日志](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-agent-host-1205/.pnpm-store/p1ah4-offline-security-invariants-plugin-callback-context.log)

S-50 的新增撤权用例通过，Git 整文件里的两个 S-50/C-09 用例也通过。完整的 `security-invariants-review-kinds` 未得到结果。另有一处静态核对值得统筹留意：`tests/security-invariants-review-kinds.test.ts:563` 对停用前的旧卡仍期望 `agent.review_not_permitted`，同文件 `:215` 对停用已撤回的卡期望 `agent.review_already_decided`。本轮未执行到前一个断言，也未修改这两处。

## 五项修正与用例

| 项 | 改了哪里 | 实测结果 |
| --- | --- | --- |
| 1．停止后的写工具 | `horizontal/agent-host/src/adapters/prologue-action-invocation.ts:25` 在调用写入方时记录原调用，`:63` 将已发出、尚无确切结果的写入报告为 `EFFECT_RECONCILE_REQUIRED`，并提示禁止重发。八个网关写工具的入口在 `horizontal/agent-host/src/adapters/prologue-action-gateway.ts:95`、`:103`、`:110`、`:459`、`:554`、`:582`、`:591`、`:593`。委托开始、追加和停止均带上原轮次信号。创建子任务前和派发前复核原轮次，见 `apps/local-host/src/assistant/assistant-delegation.ts:158`、`:179`、`:196`、`:317`。角色选定、逐项要求和建议卡落库也接到这项检查，见 `assistant-service.ts:132`、`assistant-delegated-delivery.ts:48`、`assistant-authority.ts:238` 和 `assistant-http.ts:191`（同目录）。 | 新增 `tests/assistant-business-gateway.test.ts:1367`，逐一让八个写入方保持未完成并停止本轮。每个都收到停止信号、只调用一次，返回“结果未知，禁止重发”。其中包含记住、忘记和提议记忆。新增 `tests/assistant-delegation.test.ts:48`，在任务板读取中途停止，释放读取后真实工作库创建子任务 0 次、Agent Host 派发 0 次、子任务列表为空。 |
| 2．正常完成后保留信号 | `horizontal/agent-host/src/adapters/prologue-action-invocation.ts:22` 让传给执行方的信号继续跟随本轮，`:37` 设置动作期限，`:49` 在完成时先解除到期回调再清理计时器。 | 新增 `tests/assistant-business-gateway.test.ts:1402`。动作成功后，推动测试时钟超过其 500 毫秒期限，执行方信号仍有效。随后真正停止本轮，原信号立即中止。原有动作到期用例也通过。 |
| 3．小材料的物理字节预算 | `horizontal/agent-host/src/adapters/prologue-frozen.ts:125` 在 32 MiB 单项、128 MiB 批次常量旁登记每份资源文件及记录最低计费 4 KiB，按实际 UTF-8 字节数和最低值中的较大者累计。`:135` 在逐份预检时核算。暂存入口 `horizontal/agent-host/src/adapters/prologue-run.ts:183` 本来就复用同一函数，任务板和收件箱追加的材料也计入。SDK 条数配置在 `prologue-node-port.ts:93`，本轮未加条数上限。 | 扩展 `tests/prologue-materials.test.ts:128`。32,769 份单字符材料触发已有的 `agent.material_batch_too_large`，未取凭据、未选模型、未派发，也没有留下运行记录。另用生产预检、暂存函数和仓内 SDK 处理 57 份正常文本，计 233,472 字节，57 份来源头和正文逐字读回一致。原有 57 份经过模型请求并重启恢复的端到端用例在 `:32`，本机监听限制阻止了该用例的整链验证。 |
| 4．按撤销的权限撤回卡片 | `apps/local-host/src/permission-host.ts:117` 转交实际撤权事件。`packages/plugin-runtime/src/action-scope.ts:142` 在原激活结束时撤回其全部待审卡，`:160`、`:174` 为待审卡匹配分区和具体权限。`apps/local-host/src/plugin-reviews-service.ts:128` 用本次激活的 `review:<kind>` 绑定卡片。批准和执行前仍核对原授权。 | 新增 `tests/security-invariants-review-kinds.test.ts:509`，经真实权限服务撤销无关读取权限、另一种审查权限、另一分区同名权限，目标卡均保持待审。撤销本分区的对应权限后卡片立即撤回，并拒绝批准。执行记录中只有先前批准的另一种操作，恰好一次。`tests/prologue-git.test.ts:182` 已接入同一权限范围，原停用与撤权断言通过。 |
| 5．材料错误在出口翻译 | `apps/local-host/src/assistant/assistant-round-materials.ts:64` 对空角色正文抛出带既有词条键的结构化错误，对超长正文复用 `packages/contracts/src/services/agent-host-start.ts:147` 的 `agent.material_too_large`。发送前检查和运行时使用同一份含来源头的长度规则。 | 扩展 `tests/assistant-methods.test.ts:301`。可容纳的最后一个字符通过，多一个字符返回 `too_large` 和 HTTP 413，空正文保留 `assistant.invalid` 和专属词条键。对同一个错误分别检查中、英、日三个出口提示，全部通过。 |

## 逐文件测试

以下 11 个文件均使用 Node 24.15.0，逐文件执行 `node scripts/run-tests.mjs tests/<文件>.test.ts`。标准入口在 `scripts/ci-linux-probe/run.mjs:26` 申请隔离端口时均收到 `listen EPERM 127.0.0.1`，均以退出码 1 结束，未启动用例。

离线补跑沿用机器槽、独立临时 Home、文件凭据后端和仓库使用的 `node --import tsx --test --test-concurrency=1`。下表明确标出整文件与按名称选取的用例。所有补跑也是一次一个文件。

| 测试文件（均位于 `tests/`） | 离线补跑范围和结果 |
| --- | --- |
| `prologue-approval-bridge.test.ts` | 整文件 22/22 通过。 |
| `assistant-business-gateway.test.ts` | 写工具停止、读工具停止、声明时限等定向 9/9 通过。 |
| `prologue-materials.test.ts` | 字节预算用例 1/1 通过，同时覆盖大 UTF-8 批次和极小材料批次。57 份暂存读回另行实测。 |
| `agent-action-tools-prologue.test.ts` | 动作期限声明、工具包登记定向 2/2 通过。其余模型回环用例未验证。 |
| `assistant-delegation.test.ts` | 本轮停止后零创建、零派发定向 1/1 通过。 |
| `assistant-delegation-handback.test.ts` | 标准入口受阻，未补跑需要模型回环的交回流程。 |
| `assistant-delegation-acceptance.test.ts` | 标准入口受阻，未补跑需要模型回环的委托交付流程。 |
| `assistant-methods.test.ts` | 角色材料边界及三语出口定向 1/1 通过。 |
| `security-invariants-review-kinds.test.ts` | 本轮撤权范围用例 1/1 通过。后续整文件补跑在前一文件出现红灯后停止。 |
| `prologue-git.test.ts` | 整文件 26/26 通过，含停用、撤权后释放原目录且不执行的两个 S-50/C-09 用例。 |
| `security-invariants-plugin-callback-context.test.ts` | 整文件启动，3 项通过、1 个文件级失败。最后一个 S-18 未返回结果。 |

首次单独运行新委托用例时，测试夹具的应用版本被 SDK 拒绝。单独运行角色材料用例时，夹具缺少宿主文字上下文。已修正版本并显式初始化上下文，两项均重跑通过。没有放宽或删除断言，没有增加等待时长，也没有使用隔离名单。

## 构建与交付状态

- `contracts`、`plugin-runtime`、`service-agent-host`、`app-local-host` 四包都已通过各自的 `pnpm --filter <包> run build`。本机 Swift 模块缓存放在工作树内，原生帮助程序使用本地临时签名。依赖按锁文件离线安装。
- `pnpm api:update` 生成并核对 4 份合同快照。本轮增加委托和建议卡可选的停止信号，同时生成了前三轮交接中列出的审查过期字段和错误码清理差异。对应合同在 `packages/contracts/src/services/agent-host-start.ts:451`、`:512`。同步更新了 Agent Host、Plugin Runtime 的说明、Prologue 手册及 Skill、审批规格和 S-50 说明。
- 六个改动测试文件的 TypeScript 检查报出 34 条诊断，各文件数量与仓库既有类型基线逐一相符，新增用例行没有诊断。未调整基线。`git diff --check` 通过。
