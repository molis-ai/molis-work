# 113 P1 完整测试红项 · p1fx4

负责人：Codex。工作树 `113-p1-all`，分支 `p1/113-p1-all-1205`，核对的 HEAD 为 `24dd082c11`。修改留在工作树，未提交、未推送。

**八个红项已逐项归因，七项有修复。** 待办、成果和 Git 撤回卡修产品。风险页、账号菜单和附带记录修测试。记忆工具同时有产品回归和过时的停止断言。侧栏浏览器按现有证据列为本 PR 之外的问题，仍需独立复现。

**验证到了宿主行为，六份浏览器 E2E 仍待统筹复跑。** 记忆从 10/15 到 15/15，附带记录从 3/4 到 4/4。无模型时，从待办和成果发起的两个工作都能从各自对象找回，草稿在、轮次为空、普通附件没有被记成已发送。构建、健康、包边界和测试类型门禁通过。[定向需求书](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/specs/113-p1-full-suite-fixes/spec.md>)

## 八项结果

### 1. 风险页 · 测试使用了另一套凭据

CI 的三个页面宽度均通过。第四例也已在真实页面连续创建了两条风险，随后才报 403。构造第三条风险时，测试拿浏览器 WebSession 签发的页面号，改从 Node 用控制凭据调用 `risk.create`。按本 PR 的页面绑定规则，这个调用方不能使用该页面号。[CI 现场](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767967337.log:658>) · [签发凭据和名额的回归测试](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/security-invariants-plugin-pages.test.ts:509>)

改由现有风险插件 iframe 的 `molisWorkRequest` 创建第三条风险。宿主桥补入本页身份，仍严格断言 HTTP 200，并核对迟到的列表和详情不能覆盖新数据。页面身份的两条定向测试通过，风险页 E2E 待复跑。[风险页测试](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/risk-page.e2e.test.ts:217>) · [真实页面请求桥](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/workbench/src/browser/plugin-frame/fetch.ts:128>)

### 2. 账号菜单 ASR-04 · 测试把 DOM 元素当成了文案

切换账号和登出的 CI 现场各只有一条提问，标题、正文和确认按钮均与预期一致。共享夹具在 `580f9779ee` 增加了第四个参数，即弹窗元素。旧测试把全部参数存成文案数组，元素经浏览器协议序列化成了额外的 `{}`。[切换账号现场](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767967019.log:632>) · [登出现场](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767967019.log:657>) · [夹具合同](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/fixtures/page-dialog-answers.ts:13>)

测试现在断言完整的三段文案、弹窗属于当前文档且已打开。取消与确认两次操作的对话次数、回执、继续编辑和发起账号请求的断言均保留。两种操作的 E2E 待复跑。[参数采集](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/personal-menu.e2e.test.ts:407>) · [取消断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/personal-menu.e2e.test.ts:453>) · [确认断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/personal-menu.e2e.test.ts:461>)

### 3. 待办交给助理 · 工作草稿失去交办来源

待办会把对象和说明交给助理，等用户自己按发送。测试 Home 没有模型，助理已经建好工作并保留原话。提交 `49393d62dc` 把关系写入整体移到运行时受理之后，待办对象只在交办材料上，导致相关工作查询为空，两个宽度都停在隐藏的工作栏。[CI 现场](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767966920.log:666>) · [待办验收 AC-T21](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/specs/archive/todo-plugin/spec.md:917>) · [页面断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/todo-assistant.e2e.test.ts:48>)

工作台在创建新工作时，通过可选的 `origin_material_id` 指向输入中仍保留的交办材料。宿主从该材料取对象，建立“工作从这里开始”的关系。普通附件和现有工作的补充仍要等发送受理才记录材料关系。模型收到的上下文沿用原有选择。执行构建后的交办和发送脚本，验证了同名附件只指向所交办的对象、移除后不再携带来源、继续已有工作不改来源。临时项目的真实发送、按对象查询和草稿读取也通过。浏览器里的显示及再次点击继续待复跑。[请求载荷验证](</private/tmp/molis-p1fx4.V0KLHD/composer-source.log>) · [交办材料](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/workbench/src/scripts/client/assistant-page-messages.ts:27>) · [发送请求](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/workbench/src/scripts/client/assistant-send.ts:116>) · [发送合同](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/packages/contracts/src/services/assistant.ts:539>) · [创建工作](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/assistant/assistant-service.ts:273>)

### 4. 成果版本 · 建立工作的来源被误绑到模型受理

成果页已经明确给出了版本对象 `context.object`。模型缺失时，工作保存成草稿，但同一处写入时机变更丢掉了来源，CI 查到 0 项，预期为那 1 项工作的 `origin`。[CI 现场](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767967096.log:658>) · [成果页原断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/artifact-assistant-works.e2e.test.ts:50>)

宿主在建立新工作时记录来源，在运行时受理发送后才记录材料。无模型走项目 HTTP 已验证返回 `assistant.model_missing`，从原版本可找回同一草稿。另以真实 SDK 的材料暂存拒绝验证了单纯附件不会变成来源，重试受理后材料只记一次。成果页的展开、切语言和打开工作仍待浏览器复跑。[来源与材料的写入](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/assistant/assistant-relations.ts:32>) · [受理后的写入点](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/assistant/assistant-service.ts:303>) · [暂存拒绝回归](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/assistant-methods.test.ts:595>) · [调用链](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/docs/system/CALL-CHAINS.md:106>) · [API 快照](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tooling/gates/api/contracts/services/assistant.txt:700>)

### 5. 侧栏浏览器 · 本 PR 之外的画布尺寸问题，归属为推断

首次和重试都已加载标题为 `Denied grant` 的目标页。视口从 504×813 变到约 504×694，画布的 CSS 框已经跟随视口，位图却固定在 430×694。夹具要求位图宽高等于实际视口，于是停在打开侧栏的准备步骤，尚未执行本例的站点保存拒绝。两次的错误尺寸完全相同。[首次尺寸记录](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767967310.log:635>) · [重试尺寸记录](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767967310.log:690>) · [尺寸断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/fixtures/workbench-audit-browser.ts:67>) · [目标测试](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/workbench-browser-targets.e2e.test.ts:166>)

对照合并基线 `d715337b30`，负责变更截图尺寸、按位图绘制和等待画布的代码均无改动，测试文件在该 PR 中只移除了审查夹具的 `expires_at: null`。前一批已有针对变矮后截图尺寸的修复 `c927f6c0eb`。现有日志无法判定是截图生成还是传递阶段留下了旧帧。本次没有改动该链，需在可运行独立浏览器的基线上对照复现。[截图尺寸更新](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/browser/browser-page.ts:366>) · [位图绘制](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/workbench/src/side-panel-browser.ts:172>)

### 6. Git 撤回卡 QEA-22 · 新行为暴露了历史卡样式溢出

停用 Git 和仍在使用 Git 的 Coding 后，旧提案确实已撤回，审批入口也已消失。CI 首个失败是中文 1440 像素下的卡片边界。新行为由此显示折叠历史行，该行的 `summary` 有左右各 −8 像素的外边距，超出了被测行。[CI 现场](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767966855.log:641>) · [旧提案与边界断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/agent-review-availability.e2e.test.ts:46>)

移除了负外边距，保留内间距和展开点击区域。审查卡渲染 22/22 通过。中、英、日三语 × 三种宽度 × 明暗外观的实际布局，以及重新启用插件后审新提案，待浏览器复跑。[历史卡样式](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/workbench/src/agent-review-surface.ts:62>) · [布局断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/agent-review-availability.e2e.test.ts:69>) · [重新启用后的提案](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/agent-review-availability.e2e.test.ts:77>)

### 7. 记忆取消 · 三处信号回归，两处停止时序断言过时

修前复现与 CI 相同的五个失败。两次权限拒绝和一次无关来源撤回后，已结束的记忆调用仍订阅轮次信号。追踪到 `roundEnded` 的正常收尾中止了该信号，已经返回的调用于是被追记为已中止。[CI 现场](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767967155.log:678>) · [原信号组合](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/horizontal/agent-host/src/adapters/prologue-action-invocation.ts:22>) · [轮次收尾](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/horizontal/agent-host/src/adapters/prologue-run.ts:562>)

有限时长的记忆调用现在自行持有信号，执行期间接收真实停止或对应来源撤回，成功和失败返回时都解除订阅。另两处停止测试仍断言委托进入 `ending`，现在在原 Run 处理停止前观察它。实际写入还卡在所有者处时，原 Run 已返回带 `ended_at` 的 `reconcile-required`，委托随回执结束。随后放开所有者，确认该写入被拒，当前库和重开后的记忆、候选及变更记录均为零。[记忆调用生命周期](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/assistant/assistant-memory-tools.ts:35>) · [委托终结依据](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/apps/local-host/src/assistant/assistant-work-permissions.ts:93>) · [停止与回执断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/memory-review-remember-cancellation.test.ts:105>) · [所有者返回断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/memory-review-remember-cancellation.test.ts:154>)

进程内运行完整文件 **15/15**。网关文件 **90/90**，包含已经发出的写入返回结果未知，以及已返回的数据流继续响应真实停止。[记忆测试结果](</private/tmp/molis-p1fx4.V0KLHD/final-memory-review-remember-cancellation.log>) · [网关结果](</private/tmp/molis-p1fx4.V0KLHD/after-assistant-business-gateway.log>)

### 8. 附带记录 RAC-1111 · 旧夹具从未成功发送

旧夹具的 `noRounds` 总会失败，测试又把发送异常当作返回值交给 `assert.ok`。材料关系移到受理后写入以后，这条路径根本不会尝试写材料关系，因此故障注入和预期的告警都没有发生。[CI 现场](</Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f/p1d-logs/145767966811.log:679>) · [RAC-1111 原要求](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/specs/archive/repository-anti-corruption/spec.md:566>)

测试改用有模型夹具的真实 Home、受保护的发送入口和真实 Run，仅在写入指定材料的关系时注入故障。现在严格验证 `started`、返回的 Run 与落库轮次一致、恰好一条带原错误码的告警，以及日志不含私人文字。命令关系和提示词使用的原断言一并通过。修前 **3/4**，修后 **4/4**。[夹具与断言](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-all/tests/host-log-listeners.test.ts:106>) · [测试结果](</private/tmp/molis-p1fx4.V0KLHD/final-host-log-listeners.log>)

## 验证边界与复跑范围

- 使用 Node 24.15.0、pnpm 11.9.0。八个原文件逐一运行了 `node scripts/run-tests.mjs <file>`。测试启动器为隔离 Home 申请回环端口时，八次均返回 `listen EPERM 127.0.0.1`。视觉比对的截图入口同样无法启动。环境也缺少项目指定的独立测试 Chrome，未启动个人 Chrome。[八次退出码](</private/tmp/molis-p1fx4.V0KLHD/standard-summary.txt>) · [启动错误](</private/tmp/molis-p1fx4.V0KLHD/standard-risk-page.e2e.log>) · [截图入口](</private/tmp/molis-p1fx4.V0KLHD/standard-visual-capture.log>)
- 本机替代验证仅将回环 HTTP 传输接到进程内流。请求仍经 Host 路由，运行时、SQLite、取消控制和故障注入均走被测代码。模型回复由原测试夹具提供。除记忆和日志外，材料与重试 8/8、工作连续性 6/6、审查渲染 22/22、工作台脚本变量 5/5、页面签发归属 2/2，另有无模型项目草稿读回 1/1。[材料与重试](</private/tmp/molis-p1fx4.V0KLHD/confirmed-assistant-methods.log>) · [工作连续性](</private/tmp/molis-p1fx4.V0KLHD/after-assistant-work-continuity.log>) · [审查渲染](</private/tmp/molis-p1fx4.V0KLHD/final-agent-review-surface.log>) · [工作台脚本](</private/tmp/molis-p1fx4.V0KLHD/final-client-script-undeclared.log>) · [页面签发归属](</private/tmp/molis-p1fx4.V0KLHD/final-security-invariants-plugin-pages.log>) · [无模型读回](</private/tmp/molis-p1fx4.V0KLHD/retained-drafts.log>)
- `pnpm build`、`pnpm health:check`、`pnpm boundary:check`、`pnpm typecheck:tests:check`、`git diff --check` 通过。类型门禁实测 3483，与仓库基线相等。此次只更新了含新可选字段的 API 快照。[构建](</private/tmp/molis-p1fx4.V0KLHD/build-verified.log>) · [健康门禁](</private/tmp/molis-p1fx4.V0KLHD/health-verified.log>) · [包边界](</private/tmp/molis-p1fx4.V0KLHD/gate-boundary-check.log>) · [测试类型门禁](</private/tmp/molis-p1fx4.V0KLHD/gate-final-types.log>)
- **统筹复跑第 1 至 6 项的原浏览器测试。** 第 5 项另对照合并基线。本次没有放宽或删除业务断言，没有新增轮询、超时等待或隔离项，S- 断言未改动。完整套件的最终状态待测试机结果。
