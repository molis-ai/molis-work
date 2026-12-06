# 113 A · PR 2634 · macOS 两项失败修复报告

工作树 `113-a-1205`，分支 `a/113-a-1205`，基于 `97b189b817`。以下文件行号相对于本工作树。原作业日志为 `/private/tmp/claude-501/s/014332130738/scratchpad/codex/a-mac-1205.log`。

## BLIND-28 · 产品回归

安装已把签名包加入目标项目，包也声明了正确的 `documents` 动作。缺口出现在用户从 Home 保存、目标项目已关闭时。此时保存入口漏读了已安装包的 Manifest，只找到 Pages，于是走了单候选直接保存的分支。macOS 首跑和重跑都停在要求 `selection_required` 的断言（日志第 1034、1067 行）。

- 用例在项目内确认安装、另建仅启用 Pages 的项目，再关闭原项目。安装成功后宿主调用 `enableHere`，将包的 UUID 记为项目成员。夹具的动作在 `action.intake.accepts` 中声明 `documents`，与发现方读取的字段一致。见 `tests/automation-recommendations-studio.e2e.test.ts:49`、`:54`、`:58`，`apps/local-host/src/installed-plugin-host.ts:405`、`apps/local-host/src/project-plugin-ports.ts:123`、`apps/local-host/src/onboarding-takers.ts:44`。
- 关闭项目后，发现方转读 Home 安装记录。包的启动登记只给出定义与授权，没有 `releaseArtifact`，因此运行时不会为它写入发行归档。修复前的只读查询只查这个归档，调用方也没有提供随应用分发的 Manifest。见 `apps/local-host/src/onboarding-takers.ts:31`、`apps/local-host/src/installed-plugin-lifecycle.ts:223`、`packages/plugin-runtime/src/supervisor-releases.ts:20`。单候选和多候选的分支见 `apps/local-host/src/automation-recommendations.ts:89`。
- 修复位于 `apps/local-host/src/home-plugin-store.ts:168`。发行归档没有记录时，包安装从留存的包读取 Manifest，沿用包身份和安装记录摘要校验，整个查询不启动插件。这一修复位于共用的安装声明读取器，其他调用者读取同一安装时也可取得这份声明。项目成员、分区停用、文档接收声明以及显式目标复核继续走原有路径。见 `apps/local-host/src/plugin-package-store.ts:183`、`:199`，`apps/local-host/src/automation-project.ts:13`。新增跨平台回归 `tests/home-plugin-read-cost.test.ts:147`，用真实签名包和安装记录检查未启动项目时仍能发现其动作。原 BLIND-28 浏览器断言完整保留。

## P1-1 / P0-5 · 工具审查夹具的就绪判断

原夹具看到项目选择器的 `data-selected` 就发送一次 `molis:assistant-message`。该属性随首屏 HTML 到达，助理在页面末尾的脚本中才注册消息监听、装配操作按钮。事件先到就会丢失，随后点击按钮也无法补发。两次 CI 都报 `Missing [data-step-offer]`，发生在模型调用、审查卡和批准之前。日志第 920、940、975、995 行记录了失败位置，没有记录浏览器事件到达时刻。见 `apps/workbench/src/arrival/chooser.ts:117`、`apps/workbench/src/arrival/shell.ts:125`、`apps/workbench/src/scripts/client/assistant-page-messages.ts:68`、`apps/workbench/src/scripts/client/assistant-island.ts:589`。

`tests/fixtures/signed-tool-review.ts:35` 替换了原有的一次就绪判断，要求助理实例已建立，且客户端已将目标项目写入 `document.body.dataset.projectId`。这两件事发生在监听注册之后。该 PR 改了保存建议的对话框，项目选择器和助理监听这一段与合并基线一致。事件仍只发一次，仍要真实点击交接和批准，并检查原始卡片进入工作、工具提案进入待审队列、批准后工作完成。等待次数和超时均未增加。见 `apps/workbench/src/arrival/chooser.ts:143`、`apps/workbench/src/arrival/chooser-client.ts:68`、`tests/fixtures/signed-tool-review.ts:54`、`:73`、`tests/plugin-sample-equal-standing.test.ts:418`。

## 验证

- Node 24.15.0，独立临时 Home。在相同的双项目设置里，修复前项目 A 已有签名包成员、包声明可接收文档，候选却只有 Pages。修复后 A 有两个候选，B 只有 Pages。A 分区停用该包后得到一个，重新启用后恢复两个，返回的包名、接收动作和提供方 UUID 均与其 Manifest 一致。
- 通过内存动作客户端调用生产保存处理器，使用真实建议服务签发的保存令牌。A 返回 `selection_required` 和两个确切 UUID，B 显式指定该包返回 `actions.input_invalid`，两个分支均未调用文档写入动作。
- 用 Node 解析实际渲染的 Home 页面脚本，确认服务端初始选中状态先于消息监听、绑定项目标记只由客户端设置。在 Node 事件环境运行生产消息监听代码，用夹具同样的交接消息分别在注册前后发送，前者没有产生交接请求，后者触发一次待本人确认的交接。
- 非浏览器单测全部通过。`tests/home-plugin-read-cost.test.ts` 3/3，`tests/security-invariants-assistant-thread-offer.test.ts` 6/6，`tests/project-arrival-chooser.test.ts` 11/11。安装读取单测由 Node 在内存中载入改后的模块，其余依赖沿用现有构建。
- `pnpm --filter @molis-ai/molis-work-app-local-host exec tsc -p tsconfig.json --noEmit` 与 `git diff --check` 均通过。按仓库测试 TypeScript 配置检查两个改动过的测试文件，语法和类型诊断为 0。

## 统筹复验

在 PR 的 **Security invariants (macOS 2/2)** 作业复跑以下两个文件。本地沙箱没有测试浏览器，且不允许监听端口，浏览器点击、真实扩展进程写入和最终审查链仍以该作业为准。

1. `tests/automation-recommendations-studio.e2e.test.ts` 的 BLIND-28。核对选择前两个插件均无新增文档，跨项目指定包被拒，选择签名包后只在该包保存一次。
2. `tests/plugin-sample-equal-standing.test.ts:418` 调用的 P1-1 / P0-5。核对交接按钮可点、真实工作收到卡片、工具提案进入待审、本人批准后保存，并走完该用例的后续断言。
