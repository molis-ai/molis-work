# 113 P1 安全复审跟进（p1fx3） · 负责人 Codex

**四项均已完成。** 单个控制凭据用满名额后，本人浏览器仍能打开插件页或首页预览。构建、健康检查和测试类型检查全部通过。四个新增回归都在修复前复现了问题，在修复后通过。九个相关测试文件采用进程内传输逐个运行，133 个用例全部通过。当前沙箱禁止监听回环端口，真实 TCP 路径未在本轮验证。

工作树分支为 `p1/113-p1-all-1205`，起点和交付时的 HEAD 均为 `1dd247ecb2`。本轮改动保留在工作树，未提交、未推送。

## 四项复核

1. **页面名额按签发方计算。** 每个 WebSession 和每个控制凭据作用域各有两组名额。插件页与文案授权共用 256 个，生成首页与预览共用 128 个。同一凭据换连接仍计入同一份额度。用满的一方开页会收到原有的“过多”提示，其他凭据和浏览器会话仍可开页。关页、释放文案或取消预览即归还对应名额。直接在宿主进程内发起的调用共用宿主自己的名额。回归还验证了每次预览传入不同取消信号时仍受同一额度约束。[宿主说明](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/README.md:153) · [插件页面回归](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/security-invariants-plugin-pages.test.ts:509) · [生成首页回归](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/home-pages-service.test.ts:98)
2. **子任务停止后，及时撤回该轮待审卡。** 子轮停止完成后，先撤回该轮的卡，再检查父轮。回归在子轮返回停止结果时取消父轮，验证该卡变为 `cancelled`、同一会话另一轮的卡仍为 `pending`。另验父轮若在调用前已经取消，子轮保持原状态。[停止流程](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/assistant/assistant-delegation.ts:249) · [撤卡回归](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/assistant-delegation.test.ts:47)
3. **无效材料元数据返回结构化输入错误。** 超长标题、无效标识、来源、对象引用或读取版本复用 `ActionError` 的 `actions.input_invalid` 和 `invalid` 分类。通过宿主 HTTP 错误出口分别验证中、英、日响应，三种语言均得到 HTTP 400、相同错误码及对应语言的提示。[材料校验](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/packages/contracts/src/services/agent-host-start.ts:135) · [元数据回归](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/prologue-materials.test.ts:83) · [三语验证日志](/private/tmp/molis-p1fx3-check.rGUjKh/probe-words/result.log)
4. **C-09 断言说明改为“签发方控制凭据作用域被撤销”。** 原断言继续核对 `nativeBound.signal.aborted`。相邻断言仍验证单次连接关闭后页面可继续使用。本轮保留了既有 S- 断言的判定条件，也没有新增等待或闲置时限。[C-09 断言](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/security-invariants-plugin-pages.test.ts:595)

## 验证记录

环境为 Node 24.15.0、pnpm 11.9.0。以下命令均通过。

| 检查 | 结果 |
| --- | --- |
| `pnpm -s build` | 工作区构建通过。[构建日志](/private/tmp/molis-p1fx3-check.rGUjKh/build.log) |
| `pnpm -s health:check` | 对照 `origin/main` 的合并基点 `3b0f0a96` 通过，翻译问题和测试双加载均为 0。[健康检查日志](/private/tmp/molis-p1fx3-check.rGUjKh/health-final.log) |
| `pnpm -s typecheck:tests:check --base origin/main` | 794 个文件共 3495 条既有诊断，与收紧后的基线一致。[类型检查日志](/private/tmp/molis-p1fx3-check.rGUjKh/test-types-final.log) |
| `git diff --check` | 通过。 |

类型门禁要求把已减少的诊断登记下来。用起点 `1dd247ecb2` 的干净副本重新构建受影响包后，独立复现了同样的三处下降。按仓库命令将基线合计从 3500 收紧至 3495。其中 `agent-action-tools-prologue` 从 11 到 9，`agent-review-lifecycle` 从 4 到 3，`git-operation-review` 从 2 到 0。[起点复核日志](/private/tmp/molis-p1fx3-check.rGUjKh/head-test-types-isolated.log) · [基线记录](/Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tooling/gates/test-typecheck-baseline.json)

对下列九个文件分别执行了 `node scripts/run-tests.mjs <单个文件>`。标准运行器在加载测试文件前申请监听 `127.0.0.1`，九次均收到 `EPERM`。随后分别使用隔离 Home，在临时验证环境通过 Node 内存流连接 HTTP 客户端和服务端，保留原测试、HTTP 处理器及 WebSocket 协议处理。下表记录这一轮的结果，零失败、零跳过。真实 TCP 监听与连接仍需可开放回环端口的环境验证。[标准入口失败日志](/private/tmp/molis-p1fx3-check.rGUjKh/standard-security-invariants-plugin-pages.log)

| 测试文件 | 通过 |
| --- | ---: |
| `security-invariants-plugin-pages.test.ts` | [38/38](/private/tmp/molis-p1fx3-check.rGUjKh/memory-final-plugin/result.log) |
| `home-pages-service.test.ts` | [9/9](/private/tmp/molis-p1fx3-check.rGUjKh/memory-home-pages-service/result.log) |
| `assistant-delegation.test.ts` | [29/29](/private/tmp/molis-p1fx3-check.rGUjKh/memory-assistant-delegation/result.log) |
| `prologue-materials.test.ts` | [4/4](/private/tmp/molis-p1fx3-check.rGUjKh/memory-prologue-materials/result.log) |
| `security-invariants-surface-home-text.test.ts` | [2/2](/private/tmp/molis-p1fx3-check.rGUjKh/memory-security-invariants-surface-home-text/result.log) |
| `security-invariants-web-sessions.test.ts` | [11/11](/private/tmp/molis-p1fx3-check.rGUjKh/memory-final-web-sessions/result.log) |
| `assistant-answers.test.ts` | [7/7](/private/tmp/molis-p1fx3-check.rGUjKh/memory-assistant-answers/result.log) |
| `assistant-methods.test.ts` | [8/8](/private/tmp/molis-p1fx3-check.rGUjKh/memory-final-assistant-methods/result.log) |
| `action-error-model.test.ts` | [25/25](/private/tmp/molis-p1fx3-check.rGUjKh/memory-action-error-model/result.log) |
| **合计** | **133/133** |

在分支起点运行新增回归时，插件页与首页预览都拒绝了本应有名额的浏览器会话，停止的子轮留下了待审卡，无效材料返回了普通 `Error`。修复后的四条回归也单独在无需监听端口的路径通过。[插件页修复前](/private/tmp/molis-p1fx3-check.rGUjKh/before-final-plugin/result.log) · [首页修复前](/private/tmp/molis-p1fx3-check.rGUjKh/before-home-pages-service/result.log) · [撤卡修复前](/private/tmp/molis-p1fx3-check.rGUjKh/before-assistant-delegation/result.log) · [材料修复前](/private/tmp/molis-p1fx3-check.rGUjKh/before-prologue-materials/result.log)
