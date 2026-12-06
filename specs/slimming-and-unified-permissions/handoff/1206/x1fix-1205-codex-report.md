# 113 X1 宿主刷新协议修复报告（负责人：主会话 Codex）

交付提交为 `4bd67dadd4d1ad9f925745f4cfc3b99dc30cd531`，包含 PR 原头 `fc59f8139b` 和已同 GitHub 核对的 `main` 提交 `f2592551b1`。构建、健康门禁和测试类型门禁通过。原来红的三个非浏览器文件已逐个通过。macOS 完整交互和三片视觉审计仍需真实隔离浏览器复验。本次没有推送或触发远端 CI。[PR #2646](https://github.com/molis-ai/molis-work/pull/2646)

**原工作树仍在 `fc59f8139b`，是干净的。** 沙箱拒绝写入其 Git 元数据 `ORIG_HEAD.lock` 和 `FETCH_HEAD`。合并、修复和验收在可写的独立检出完成。报告中的代码行对应交付提交。同目录的 [x1fix-1205.bundle](./x1fix-1205.bundle) 已在原工作树通过 `git bundle verify`，并已在另一份从原头建立的检出实测快进到上述提交。

## 原 CI 红灯逐条归因

| 原失败 | 归属与根因 | 处理与证据 |
| --- | --- | --- |
| Gates / contracts，`action-cross-entry` T1 | X1 有意改变刷新合同。旧断言把 Schedule 每次成功写入都等同于唤醒全项目搜索，所以第一次期望 1、实际 0。C1 的默认目标是 `self`。 | 用同一真实宿主观察当前 Schedule 安装和项目的失效。页面、MCP、底层端口拒绝、SDK 四处累计次数依次为 1、2、2、3，每次都须是 `self`，同时断言没有隐式搜索刷新。保留主人记录、调用 ID 和拒绝断言。整文件 8/8。见 `apps/local-host/src/plugin-refresh.ts:15`、`tests/action-cross-entry.test.ts:78`。 |
| Gates / contracts，`client-script-undeclared` | X1 产品缺陷。聚合页把流订阅函数序列化为内联脚本，默认参数仍引用模块外的 `pageSessionScope`，生成的页面程序没有这个名字。 | 订阅函数直接取当前会话的传输标识，主线调用方和组件样板都走规范地址。原未声明变量检查原样通过，整文件 5/5。见 `apps/workbench/src/browser/shell-event-stream.ts:9`、`apps/workbench/src/scripts/client/attention.ts:206`、`apps/workbench/src/browser/board/assistant-frame.ts:133`。 |
| Security invariants 3/8，IUI-02/03/10/21 | X1 有意改变刷新合同。PPT 编辑只失效自身，旧夹具却一直等搜索读同一份演示稿，最终耗尽原有 60 秒。 | 在原计数窗口通过真实的搜索引用入口读取该稿，核对主人标题，再走讨论发送、权限撤回和响应中断。保留背景读取、讨论读取次数及原生 `UND_ERR_SOCKET`、零响应字节断言。完整用例通过。见 `tests/security-invariants-im-discussion-surfaces.test.ts:134`。 |
| macOS 2/2，P1-1 / P0-5 第一次缺少交接按钮 | 已由 `main` 的 `14f4d44e70`（#2634）处理的夹具竞态。旧条件只证明选择器已画出项目，交接事件可以早于助理监听器。 | 合入版使用原有那一次就绪判断，确认助理已绑定目标项目后才发出事件。见 `tests/fixtures/signed-tool-review.ts:35`。 |
| 同一 macOS 用例第二次等不到「办完」计数 | 原日志停在另一个阶段。合入后按原夹具生成同一类 Feed 条目，通过带会话凭据的项目 attention 路由读取，得到了该条目所在的一条办完记录。浏览器里计数何时画出，现有证据不足以归因。 | SDK 声明及项目/MCP 同等待遇两项通过。浏览器完整用例保留原点击、计数和交付结果断言。合入 `main` 后用例名为 P1-1，旧终端断言的退役发生在失败步骤之后。见 `tests/plugin-sample-equal-standing.test.ts:409`、`apps/workbench/src/browser/work-bar.ts:235`。 |
| Visual audit 1/3/4，VUX-46..50 | 共用样式缺陷。三个失败文件的行高记录都是 `div.work-counts` 中的 `[32, 28, 28, 28]`。主线处于「核对中」时，首个按钮采用通用事件按钮的 32px，桌面计数行是 28px。原头和 `main` 都有这组尺寸。 | 让该行里的核对按钮取父行高度，随桌面的 28px 和触控布局的 44px 变化。视觉断言及阈值均保留，像素结果待复验。见 `apps/workbench/src/work-line-parts.ts:108`、`apps/workbench/src/styles/work-line.ts:97`。 |

## 宿主交付边界

- **对象和分区（C-10/C-11）。** 旧实现只校验分区。现在实时和重放都以接收者的权限，通过发出通知的安装自己的本地只读动作核实每个对象的 kind 和 id。混合帧只保留可读对象，全不可读、对象不存在、对象身份未能保留时，均不向连接发送该帧。宿主内部仍可使相应缓存失效。见 `apps/local-host/src/attention-http.ts:85`、`apps/local-host/src/shell-events.ts:118`、`tests/attention-route.test.ts:359`。
- **撤权和关闭（C-09）。** 等待对象读取时保持接收连接的请求上下文。写入前再次核对账号、会话、激活和分区，断连会取消读取并移除订阅。浏览器在离开页面或最后一个订阅关闭后停止分发。见 `apps/local-host/src/attention-http.ts:108`、`apps/workbench/src/browser/shell-event-stream.ts:110`、`tests/attention-route.test.ts:393`。
- **迟到结果和续传。** 原补推可与普通失效合并，另一会话也可能收到修订号。现在只给发起读取的会话，实时与重放共用同一检查。迟到帧总是携带由宿主确定的读取分区，Home 自身为 `null`。主线和首页各自核对该字段。见 `apps/local-host/src/shell-events.ts:79`、`apps/local-host/src/shell-events.ts:112`、`apps/local-host/src/mainline-actions.ts:65`、`apps/local-host/src/surface-actions.ts:95`、`tests/surface-composition.test.ts:332`。
- **唯一刷新流。** 工作台首页、主线和插件帧共用规范 `GET /api/events`。项目别名只做鉴权后重定向。同会话窗口使用 Web Locks 选主，分发频道与可枚举的锁、游标键分别命名，不同会话分开。新分发逻辑按 Manifest、安装和分区工作，没有引入插件名称分支或插件刷新定时器。见 `apps/local-host/src/web-request.ts:89`、`apps/local-host/src/web-sessions.ts:89`、`apps/workbench/src/browser/shell-event-stream.ts:9`、`tests/plugin-frame-browser-diagnostics.test.ts:1021`。

变更同步到了需求书 §5.7.1、宿主手册、刷新合同说明、安全不变量和插件 UI 手册。平台上限沿用当前数值，本刀仅处理对象身份丢失时的对外投递权限。没有调整既有安全断言、超时、阈值或隔离名单。新增并发用例以正在读取、撤权和关闭事件驱动。

## 合并与验证

先以 merge 合入当时的 `0faa870b99`，产生 `01c690044f`。唯一源码冲突 `apps/local-host/src/home-plugin-executor.ts` 同时保留了 main 的工作终端退役及 X1 的调用权限和刷新接线。验证期间 main 前进到 `f2592551b1`，再次 merge 产生 `fb17df0e0f`。两次都运行了 `pnpm merge:regenerate`，分别重生 4 份和 1 份快照。每次均对两父提交逐文件核对类型基线取较小值，无 `total`。修复检验本身的类型后，`tests/action-cross-entry.test.ts` 的基线另从 6 降至 5。

| 交付验证 | 结果 |
| --- | --- |
| Node 24.15.0，`pnpm -s build` | 通过 |
| `pnpm -s health:check` | 通过，对照 merge-base `f2592551` |
| `pnpm -s typecheck:tests:check --base origin/main` | 通过，787 个文件合计 3446 条既有诊断，与逐文件基线相符 |
| `git diff --check origin/main...HEAD` | 通过 |
| 脚本、前端逻辑、合同、切片 | `client-script-undeclared` 5/5、`plugin-frame-browser-diagnostics` 21/21、`plugin-refresh-contract` 9/9、`surface-composition` 10/10 |
| 动作、宿主路由、会话与主线 | `action-cross-entry` 8/8、`attention-route` 14/14、`security-invariants-im-discussion-surfaces` 1/1、`security-invariants-web-sessions` 11/11、`mainline-line-read` 6/6、`plugin-ui-invalidate` 9/9 |
| 第三方插件 | `plugin-sample-equal-standing` 的 PEQ-05 两项 2/2。P1-1 的 Feed 数据入口另作定向核验。 |

各测试文件独立运行，使用临时 Home 和仓库机器槽。涉及 HTTP 的本地补验保留 Node 原生 fetch、HTTP 解析、认证、应用处理器和 SQLite，只把 TCP 换成进程内双向流。仓库标准 runner 在准备阶段监听 `127.0.0.1` 即报 `EPERM`。本机也没有规定的隔离 Chrome。真实 TCP、浏览器导航、多窗口主从接替及最终截图仍由统筹复验，当前没有新的远端 CI 结论。

## 统筹接回原分支

以下两条已在从原头建立的独立检出上实际执行通过。请在指定工作树使用，快进后 HEAD 应为 `4bd67dadd4`。

```sh
git fetch --no-tags "/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/x1fix-1205.bundle" refs/heads/x/113-x1-refresh-host
git merge --ff-only FETCH_HEAD
```

真实浏览器复验重点为 `tests/plugin-sample-equal-standing.test.ts` 的 P1-1、`tests/visual-order.e2e.test.ts`、`tests/visual-order-details.e2e.test.ts`、`tests/visual-order-details-dark.e2e.test.ts`，以及 `tests/appearance-side-windows.e2e.test.ts` 的 X1-03。原始证据见同目录 `x1-logs/` 下的 CI 47514469949 与 Visual audit 47514469944 日志。
