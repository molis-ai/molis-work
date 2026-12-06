# 第 113 批 P1 · agent-host 去人工时限 · 三轮合并交接

任务键 `p1ah3`，第三轮写手 Codex，统筹负责构建、快照、最终回归与提交。工作树为 `113-p1-agent-host-1205`，基准为前两轮提交 `9b77ef201f`，下文行号指第三轮交付稿。需求依据为统筹本轮裁定、APR-13、RAC-2920、C-08、C-09 和 S-50。

固定动作与网关现在都会放开已取消的读取。派出去的写入保留原回执，停止后呈现结果未知，迟到失败不会触发重发或未处理的 Promise rejection。实际打包的 Prologue SDK 已用 57 份文本开轮，发给模型传输夹具的正文、来源及重开后的记录均已核对。插件激活结束与授权撤销两条真实信号均已验证撤卡、释放文件夹、原写入零次。

## 三轮改动定位

以下 `adapters/` 均相对于 `horizontal/agent-host/src/`。

| 部位 | 最终行为与位置 |
| --- | --- |
| 人审与回答 | 原插件提案不再携带十分钟 `approvalTtlMs`，Work 的 `review-deadlines.ts` 已删除。登记、决定、消费仍核对原申请与执行方。见 `adapters/prologue-plugin-operations.ts:213`、`horizontal/agent-host/src/reviews.ts:337`、`horizontal/agent-host/src/review-decisions.ts:70`。SDK 自身明确结束的等待在 `adapters/prologue-approvals.ts:144` 关闭，历史回执在 `adapters/prologue-review-documents.ts:368` 与 `adapters/prologue-checkpoints.ts:284` 核对。`adapters/prologue-node-port.ts:92` 不再给输入配置一天 TTL，`adapters/prologue-question-port.ts:66` 仍检查原问题能否接受答案。 |
| 等待、停止与迟到结果 | 新增 `adapters/prologue-action-invocation.ts:15`。SDK 工具停止、调用信号及整轮信号均能立即结束等待。`prologue-action-invocation.ts:26` 在派出前核对信号，原 Promise 从开始就有成功及失败接收方。读返回 `CANCELLED`，已派出的写返回 `EFFECT_RECONCILE_REQUIRED` 并明确禁止重发。`adapters/prologue-action-gateway.ts:216`、`adapters/prologue-action-tools.ts:96` 共用这条路径。`adapters/prologue-review-effects.ts:40` 将固定动作也接到原 SDK 派发凭据。`adapters/prologue-action-reviews.ts:136` 只接受原调用成功或原调用方证明从未派发；其他迟到失败继续显示未知。 |
| 动作自己的执行时限 | `adapters/prologue-round-gateway.ts:53` 和同文件第 57 行传运行时配置。固定工具在 `adapters/prologue-action-tools.ts:115` 登记提供方时限。通用网关要到选中提供方才知道时限，由 `adapters/prologue-action-invocation.ts:29` 使用现有执行寿命助手兑现该声明。固定工具已有等长或更短的 SDK 登记时复用登记。停止路径单靠信号唤醒，未声明时间的动作没有平台墙钟截止；旧 60 秒及提前五秒的停止均已移除。 |
| 能力发现 | `adapters/prologue-action-gateway.ts:132` 对当前可见候选排序翻页，第 151、364、439 行生成、声明及返回游标。默认一页八项，可指定任意正安全整数 `page_size`；每一页按当前权限重读。 |
| SDK 材料条数与字节 | `adapters/prologue-node-port.ts:93` 的 `maxItemsPerBatch` 改为 `Number.MAX_SAFE_INTEGER`。`adapters/prologue-frozen.ts:125` 共用单份 32 MiB、整批 128 MiB 的配置，按 UTF-8 及来源头累计，维持来源和重复标识检查。`adapters/prologue-run.ts:163` 收齐原文、任务板摘要、看板信息和收件箱，`:183` 计算最后要挂载的文本，按原序发布；部分发布失败会回收本次已发布的引用。 |
| 助理材料装配 | `apps/local-host/src/assistant/assistant-round-materials.ts:45`、`:183`、`:264`、`:311` 保留用户选择的全部分块、方法目录、实际展示的句柄、撤销信息及签名角色，删除整轮 30 槽和两处截断。`apps/local-host/src/assistant/assistant-service.ts:290` 预检单份签名角色，`:298` 在派发返回且原授权仍成立后记录材料关系，`:308` 区分宿主证明未派发的容量拒绝与真正未确认的交接。前者保留草稿并释放该请求号。发送历史及已告知的撤销仍在 `apps/local-host/src/assistant/assistant-dispatch.ts:407`、`:408` 成功开轮后写入。 |
| 插件撤回 | `packages/plugin-runtime/src/activation-context.ts:35` 在原激活结束时发信号，`apps/local-host/src/permission-host.ts:117` 将原权限服务的撤权事件交给 `packages/plugin-runtime/src/action-scope.ts:153`。`apps/local-host/src/plugin-reviews-service.ts:126` 在每次提审时绑定这一代信号，`apps/local-host/src/plugin-callers.ts:68` 按原安装及现有权限复核。`horizontal/agent-host/src/reviews.ts:374` 同步把待审改为 `cancelled`，`:753` 释放监听与决定处理器。`adapters/prologue-plugin-operations.ts:220` 撤回原 SDK effect，持久化失败留给刷新或重启核对。已实派的操作仍沿原回执结算。 |
| 基础提示词 | `apps/local-host/prompts/assistant-base.md:19`、`apps/local-host/prompts/assistant-base.en.md:19` 同时要求修改前读取当前内容；保存提示内容已变时重读、在最新内容上修改，保留期间的改动。没有增加让模型传版本号的要求。 |
| HTTP、工作台与插件消费方 | `apps/local-host/src/agent-review-http.ts:76`、`:201`，`apps/local-host/src/assistant/assistant-review-words.ts:94`、`assistant-step-gate.ts:63`，`apps/workbench/src/agent-review-surface.ts:137`、`:260`、`:270` 和 `assistant-board-samples.ts:64` 改用真实申请时间与决定状态。Git 的结果与显示见 `plugins/native/git/src/types.ts:76`、`result.ts:15`、`schemas.ts:26`、`reviewed-actions.ts:165`、`browser/results.ts:15`、`say.ts:19`。Coding 见 `plugins/native/coding/src/git-actions.ts:82`、`browser/changeset.ts:184`、`results-document.ts:17`、`recovery.ts:80`。两插件与 Workbench 三语中的旧过期词条、助理整轮份数过多的词条已随旧状态删除。 |
| 手册与契约 | `horizontal/agent-host/README.md:115`、`:134`，`packages/plugin-runtime/README.md:34`，`docs/platform/PROLOGUE-AI.md:95`、`:109`、`:228`、`:328`，`skills/molis-prologue-ai/SKILL.md:52`，`docs/system/security-invariants/S-50.md:5`，`specs/agent-approval/spec.md:149`、`review-contract-design.md:88`，`docs/system/CONTRACT-CHANGES.md:699`。前两轮还同步了 `docs/horizontal/agent-host.md:37`、`docs/system/CALL-CHAINS.md:110`、`docs/system/security-invariants/S-54.md:5` 及审批、恢复、Coding 实操和旧审计中相关说明。 |

## 发送前的容量检查

- 随仓 SDK 的 `dist/composition/core/config.js:217` 将资源 intake 覆盖值合入配置；`dist/resource/core/intake.js:64` 在吸入文件时按数值比较，普通文本开轮由 `dist/composition/core/start-agent-run.js:270` 传入同一个值，`dist/agent/core/agent-materials.js:82` 原先因此拒绝第 51 份。正安全整数覆盖值已由真实 SDK 验证。SDK 文件路径均相对于受控包解包根目录。
- **原有前置检查**。`packages/contracts/src/services/agent-host-start.ts:147` 检查既有的单段上下文合同，`apps/local-host/src/assistant/assistant-round-materials.ts:65` 检查不可拆的签名角色。普通长附件沿原有规则分块。图片字节经 `adapters/prologue-images.ts:21` 映射已有 `agent.image_over_runtime_size`、`agent.images_over_runtime_total`；`adapters/prologue-run-start.ts:156` 先接收图片，`:167` 才调用交接通知。图片的单份与共用容量已有三语提示。
- **本轮新增前置检查**。`adapters/prologue-run-start.ts:33` 在选模型及交接前检查实际提交的文本。加入宿主补充材料之后，再由 `adapters/prologue-run.ts:183` 核对所有挂载文本和来源头，早于同文件 `:835` 的 `recordAttempt`。原始 TCP 或模型调用不会因超字节的批次开始。文本超过单份、整批或暂存共用容量分别返回结构化错误，已有共用池提示被复用。只有能证明在原 SDK 派出前被拒的暂存错误才释放请求；误把未知派发当作失败会破坏 C-08。
- **三语**。`apps/local-host/src/ui-error-words.ts:140`、`:191`、`:525` 根据结构化码在 HTTP 边缘翻译，保留 413、错误码与必要详情。文案见 `apps/workbench/resources/locales/zh.json:9125`、`en.json:9912`、`ja.json:8955`，分别给出选择片段、分次发送或等共用容量释放的做法。签名角色空正文另有三语原因。`tests/action-error-model.test.ts:57` 检查三种错误在三个语言下的可执行提示。

## 由拒变放的完整清单

| 项 | 原来 | 现在 | 依据和验收 |
| --- | --- | --- | --- |
| 1 | 插件提案满十分钟不能批准 | 同一份 SDK 提案跨两天仍可批准，实际只执行一次 | APR-13，`tests/prologue-git.test.ts:162` |
| 2 | 没人打开审批页，定时器也会终结待审 | 原执行方活着就能继续等待、拒绝或取消 | BL-359 / APR-13，`tests/agent-review-lifecycle.test.ts:38`、`tests/fixtures/review-lifecycle-gc.mjs:39` |
| 3 | 列表或决定入口按截止日期改写申请 | 原申请继续可读，只有取得原批准才可消费 | APR-13，`tests/agent-host.test.ts:373` |
| 4 | 等待读取执行方期间跨过截止点，已发起的决定会被丢弃 | 原权限和执行方有效时按实际决定时间提交，仍只消费一次 | BL-360，`tests/agent-review-decisions.test.ts:96`、`:194` |
| 5 | 撤权后再等十分钟，连关闭原提案的拒绝也会被挡 | 仍有原等待可接受拒绝时可以拒绝。已通知停用或撤权的插件直接撤回待审 | S-50，`tests/git-operation-review.test.ts:45`、`tests/prologue-approval-bridge.test.ts:312`、`tests/prologue-git.test.ts:177` |
| 6 | 等人回答超过一天便不能交答案 | 同一个仍开放的问题在 25 小时后可答，真实关闭、已答和无权限仍拒绝 | APR-13，`tests/agent-question-types.test.ts:89` |
| 7 | 工具被夹到 60 秒，写入还可能在第 55 秒被宿主提前中止 | 61 秒后仍可继续等待。声明 120 秒的提供方保留自己的 120 秒；未声明者一直等到完成或停止 | `tests/assistant-business-gateway.test.ts:1300`、`:1315`、`:1366`；固定工具声明见 `tests/agent-action-tools-prologue.test.ts:308` |
| 8 | 能力查找只给前八项，同名后排提供方不可达 | 可以按游标或自行指定页大小，最后一页找到的提供方可按其精确身份调用 | S12 D-09，`tests/assistant-business-gateway.test.ts:1467` |
| 9 | Work 从第 37 份文本开始整轮拒绝 | Work 不按份数拒收，普通文本和固定来源都原样进入挂载序列 | RAC-2920，`tests/prologue-materials.test.ts:32` |
| 10 | 为情况、角色预留的槽会挤掉材料、目录或句柄 | 32 份自带正文、情况、方法目录、完整签名角色及原句柄可同轮存在 | M3 / S-skill-delegation，`tests/assistant-methods.test.ts:285` |
| 11 | 排在后面的目录分块和句柄被截掉 | 450 个目录项都随轮装配，句柄指回原方法，用户正文和撤销信息可同时出现 | P1 #4 A，`tests/assistant-methods.test.ts:487` |
| 12 | 撤销记录只进前 29 块，截断还会令整批退回未告知 | 1,100 条记录可按顺序拼回，下一轮仅继续提示仍未处理的变化 | P1 #4 B，`tests/assistant-methods.test.ts:510` |
| 13 | 附件较多会挤掉已撤销事项及告知记账 | 20 份附件（含五份长文）与 300 条撤销同轮装配，成功后记账 | P1 #4 C，`tests/assistant-methods.test.ts:533` |
| 14 | 第 15 个长方法会让整轮发送失败 | 16 个长方法完整进入材料与本轮记录 | P1 #4 E / U-LIM，`tests/assistant-methods.test.ts:559` |
| 15 | Coding 恢复按 Work 截止时间把仍待处理的旧提案列为需重新提出 | 原请求继续用原标识返回，确有丢失或未确认执行才留下缺口 | APR-13，`tests/coding-recovery.test.ts:57` |
| 16 | 编辑提示强制模型传并发版本才能保存 | 编辑前先读，保存报告变化才重读最新内容再改。参数由具体动作决定 | 两份 `apps/local-host/prompts/assistant-base*.md:19` |
| 17 | 即使通过 Work，第 51 份挂载文本仍被 SDK 整轮拒绝 | 真 SDK 以同一轮承载 57 份原文，传输夹具检查每份正文和来源，重开仍能读回 | RAC-2920，`tests/prologue-materials.test.ts:32` |
| 18 | 原插件仍挂着一张已无批准资格的卡片，同目录新请求长期被挡 | 原激活结束或收到撤权通知后可立即为同一目录提交新提案。旧卡不能批准，原写入零次 | S-50 / C-09，`tests/prologue-git.test.ts:177` |

停止读取、迟到错误被接住是本轮修复的挂起与宿主可靠性缺陷。物理容量拒绝改为可理解的三语原因，仍然拒绝本次发送。

## 本轮新增的收紧

- 通用网关按本次选中提供方的 `execution.timeout_ms` 停止等待。没有给不同名额、同名提供方或全部动作设置统一期限。读到期返回工具超时，已派出的写到期保留结果未知。
- 插件的停用、卸载和撤权通知会移除旧卡的两个决定入口。只有仍待审的卡片会撤回；一次批准、已消费原批准的执行结果与未知结果核对继续按原路径处理。
- SDK 对文本引用原本逐份读、仅按份数做整轮检查。现在连同宿主补入的内容一起执行已有 intake 的 128 MiB 整批字节预算，防止大批次在记录发送后才失败。32 MiB 单份配置与 512 MiB 共用内存配置沿用原值。已有的 20,000 UTF-16 单段数据合同、签名角色须在一段中完整交付以及模型窗口分别由各自的入口检查。未添加新的业务条数、等待期限或版本条件。
- 材料关系在派发成功并复核原调用之后才写，已证实未派发的容量错误不产生材料关系、已发送轮次或长期占用的请求号。

## 公开 API 与快照

- `packages/contracts/src/services/agent-host-reviews.ts:149`、`:159` 和 `agent-host-capabilities.ts:173` 去除 `expired` 与 `expires_at`。`AgentReviewStatus` 为 `pending | approved | rejected | cancelled`，`AgentHostErrorCode` 删除 `agent.review_expired`。`packages/contracts/src/services/assistant-review.ts:24` 同步去除 `AssistantPendingReview.expires_at`。界面依原回执的 `decisions` 渲染可用操作。
- `packages/contracts/src/platform/plugin-reviews.ts:149` 和 `packages/contracts/src/modules/workspace-artifacts.ts:524`、`:563` 同步删除插件审查结果、Coding 变更集的 `expired`。消费原批准和取得执行回执仍是结算事件的前提，见 `packages/contracts/src/platform/plugin-events.ts:54`。SDK 确实结束的原等待仍由桥接换成撤回。`find-capabilities` 增加可选 `cursor`、`page_size` 及返回 `next_cursor`；原 `capabilities`、`shown`、`found` 保留。
- `packages/contracts/src/services/agent-host.ts:209` 增加 `agent.material_too_large`、`agent.material_batch_too_large`、`agent.material_capacity_full`。现行单段校验改抛含结构化代码的 `ActionError`。`packages/plugin-runtime/src/public-api.ts:30` 公开已有的 `pluginCallSignal`。Host 导出的 `ReviewAuthority.signal` 可选，`AgentReviewQueue.request` 可选接收原执行方的撤回回调，`cancel` 的说明允许 `null`，通用已撤回标签已有三语。插件作者的 `services.reviews` 方法和动作输入形状均沿用原合同。
- 变化已补入 `docs/system/CONTRACT-CHANGES.md:699`。快照留给统筹在构建后运行 `pnpm api:update` 生成并逐项核对，尤其是 contracts 的 agent-host、assistant、plugin-reviews、workspace-artifacts，以及 agent-host 类和 plugin-runtime 的新增导出。没有插件版本或数据迁移。

## 本轮实际验证

| 验证 | 结果与覆盖 |
| --- | --- |
| 真实 SDK 与定向工具、材料场景 | **13/13**。其中包含 `tests/prologue-materials.test.ts:32` 的 57 份材料完整开轮、逐份传递与来源回读，`:113` 的 128 MiB 整批拒绝且没有派出记录，`tests/assistant-business-gateway.test.ts:1340` 的两条路径读写各一次及 `:1366` 的两个不同动作时限，`tests/agent-action-tools-prologue.test.ts:263` 的真实固定写入停止、迟到失败与持久原回执。另用独立夹具实际驱动真 SDK，在读取提供方仍未返回时等到本轮结束。三种材料错误在中、英、日的 HTTP 413 和继续办法也已核对。 |
| 插件审批 | **3/3**。在真 SDK 和生产激活信号上分别触发停用与授权撤回，均撤回原卡、实际写入零次、同目录能重新提出。另验原批准可跨两天一次消费。见 `tests/prologue-git.test.ts:162`、`:177`。卸载和停用共用的生命周期见上表，完整宿主入口列在下方复跑清单中。 |
| 审批、一次消费与恢复 | **72/72**。跑完整的 `agent-review-decisions`、`git-operation-review`、`agent-review-provenance`、`prologue-approval-bridge`、`prologue-approval-attachment`、`prologue-checkpoints` 六个测试文件。 |
| 静态验证 | contracts 的锁定 TypeScript `--noEmit` 通过，agent-host 与 plugin-runtime 从本工作树源码解析的合并类型检查通过。九份 Workbench、Git 和 Coding 三语 JSON 可解析，`git diff --check` 通过。 |

环境为 Node 24.15.0、pnpm 11.9.0 和锁文件离线依赖。工作区包按源码解析，真正执行的 Prologue 来自随仓 SDK。需要模型响应的本地用例在进程内收发测试 HTTP 数据，未绑定端口。13 项中有从 owner 文件抽出的定向用例、临时独立读取夹具及三语翻译入口检查。仓库保留的 owner 用例仍走正常入口。前两轮已有的 96/96 等结果及其夹具范围见同目录 `p1ah2-1205-codex-report.md`，不计入本轮数字。

## 统筹构建后复跑

本轮直接覆盖的七个 owner 文件如下。固定动作请保留完整的真实读取取消与写入迟到失败两例，材料请保留真实 HTTP 夹具，助理发送请核对同一请求号可在明确拒绝后由用户重试。`tests/agent-review-availability.e2e.test.ts:13` 同步 QEA-22 的真实 Git 页面验收，涵盖插件停用前后的区别、三语撤回标签、旧卡无法再操作、同一文件可重新提案并由用户拒绝，继续核对 Git 内容、暂存区和响应式展示。

```text
tests/assistant-business-gateway.test.ts
tests/agent-action-tools-prologue.test.ts
tests/prologue-materials.test.ts
tests/prologue-git.test.ts
tests/assistant-methods.test.ts
tests/action-error-model.test.ts
tests/agent-review-availability.e2e.test.ts
```

其余三轮受影响面及集成清单如下，包括 S-50、S-54、Host 投递、图片容量、插件卸载和浏览器展示。两组合计 60 个不同文件，由统筹在正常构建产物上按仓库机器槽与 CI 规则运行。

```text
tests/prompt-registration.test.ts
tests/assistant-undo.test.ts
tests/assistant-knowledge-switch.test.ts
tests/agent-host.test.ts
tests/agent-pending-questions.test.ts
tests/agent-question-types.test.ts
tests/agent-review-lifecycle.test.ts
tests/agent-review-decisions.test.ts
tests/agent-review-provenance.test.ts
tests/agent-review-standing.test.ts
tests/git-operation-review.test.ts
tests/prologue-approval-bridge.test.ts
tests/prologue-approval-attachment.test.ts
tests/prologue-checkpoints.test.ts
tests/security-invariants-surface-round.test.ts
tests/security-invariants-host-events.test.ts
tests/security-invariants-review-kinds.test.ts
tests/agent-review-http.test.ts
tests/agent-review-surface.test.ts
tests/coding-recovery.test.ts
tests/git-plugin.test.ts
tests/agent-host-composition.test.ts
tests/agent-host-wiring.test.ts
tests/agent-review-presenters.e2e.test.ts
tests/agent-review-sidebars.e2e.test.ts
tests/agent-view-schema.test.ts
tests/assistant-answers.test.ts
tests/assistant-delegation.test.ts
tests/assistant-interaction-html.test.ts
tests/assistant-line.test.ts
tests/authorization-settings.e2e.test.ts
tests/coding-artifacts.test.ts
tests/coding-background-tasks.test.ts
tests/coding-changeset-http.test.ts
tests/coding-diagnose-timeline.e2e.test.ts
tests/coding-history-summary-http.test.ts
tests/coding-results-document.test.ts
tests/coding-review-card.test.ts
tests/companion-client-lifecycle.e2e.test.ts
tests/computer-use-gaps.test.ts
tests/git-edit-review-history.e2e.test.ts
tests/git-edit-staging-reviews.e2e.test.ts
tests/mainline-background-tasks.test.ts
tests/prologue-recovery.test.ts
tests/prologue-writer-authority.test.ts
tests/security-invariants-assistant-html.test.ts
tests/subtask-reviews.e2e.test.ts
tests/work-line-event-tab.e2e.test.ts
tests/workbench-browser-targets.e2e.test.ts
tests/prologue-images.test.ts
tests/coding-images-http.test.ts
tests/plugin-runtime-integration.test.ts
tests/assistant-send-delivery.test.ts
```

## 存疑与未验证项

- 新增的整份助理发送回归在 `tests/assistant-methods.test.ts:575`，覆盖拒绝后无已发送关系、草稿仍在、原请求号显式重试成功。在当前检出直接从源码载入该套件时缺少 Coding 的 `native-markdown.js`；临时从原文提供这项资源后，Git 的 `git-client-bundle.js` 也需要构建。该发送入口测试主体未执行。现有材料适配层的超量开轮前拒绝和三语边缘提示已独立通过。
- 单独把完整 local-host 解析为源码时，`modules/sync-replication/src/transport.ts:69` 在 Fetch 的 `BodyInit` 与 `Buffer` 间报 TS2769。另一次按改动 owner 测试及其依赖的严格源码类型核对有 39 条诊断，无一落在本轮变更行。完整包构建和正常配置下的类型结果以统筹运行记录为准。
- **S-50 两组旧状态断言与本轮裁定冲突。** `tests/security-invariants-review-kinds.test.ts:191` 的 `:213`、`:215`、`:216`、`:217`、`:223`、`:225`，以及 `:537` 的 `:549`、`:551`，要求原安装停用后仍返回 `agent.review_not_permitted`、卡片继续待审且可手动拒绝。按本轮第 4 项，原卡立即 `cancelled`，以后再决定会返回 `agent.review_already_decided`。这个文件没有修改；上述冲突来自逐行核对，尚未在完整宿主运行。请统筹保留“不能批准、不能继承、零执行”断言，并裁定旧待审状态和错误码预期。新 owner 回归已实际验证撤回后两种决定皆不可用、原操作写入为零。其他没有撤权信号但仍有拒绝处理器的等待继续走原判断，见 `tests/agent-review-http.test.ts:412`。
- 本轮未运行带端口或浏览器的端到端套件，以及需要构建产物的完整 S-50/S-54 集成用例。前次只读安全评审已确认一次消费、撤权后不能批准、重启先核对与 S-54，相关断言保留。模型上下文窗口由所选模型负责；本轮 57 份回归验证随仓 SDK 和完整投递数据，未调用外部付费模型。
- 工作树保留未提交改动。统筹收件时需一并加入新增的 `horizontal/agent-host/src/adapters/prologue-action-invocation.ts`，随后构建并生成公开 API 快照。
