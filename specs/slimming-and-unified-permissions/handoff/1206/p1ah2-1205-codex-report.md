# 第 113 批 P1 · agent-host 去人工时限 · 两轮合并交接

写手 Codex，任务键 `p1ah2`，2026-12-05。工作树 `/Users/yijun/code/molis-work/.claude/worktrees/113-p1-agent-host-1205`，分支 `p1/113-p1-agent-host-1205`，基线 `a06098e73f`。以下行号相对该工作树，已删除的文件采用基线行号。

**两轮写手范围已完成，改动保留在原工作树，待统筹构建和集成验证。** 助理现在按原顺序提交目录、当前情况、动态材料、用户材料和整份签名角色。Work 审批从发起到决定、恢复、HTTP、插件结果及页面均使用同一份原提案，时间流逝不改变 Work 回执。SDK 确有原等待已经关闭的情形，宿主仍核对执行方；页面显示申请时间与真实决定。构建、生成公开 API 快照、跑构建产物回归、提交和推送由统筹负责。

## 两轮改动定位

| 部位 | 行为和位置 |
| --- | --- |
| 审批与原执行方 | 插件操作停止传十分钟 `approvalTtlMs`（`horizontal/agent-host/src/adapters/prologue-plugin-operations.ts:57`、`:215`）。`horizontal/agent-host/src/reviews.ts:349`、`:432`、`:592`、`:617`、`:669`、`:736` 的登记、可决定性、决定及消费沿用原请求和执行方，删除整份 `horizontal/agent-host/src/review-deadlines.ts:1`。原权限、调用身份、提案版本、一次消费、取消和未知结果核对继续生效。 |
| 审批镜像、持久化和恢复 | `horizontal/agent-host/src/adapters/prologue-approvals.ts:144`、`prologue-review-documents.ts:164`、`:275`、`:368`、`:379`、`prologue-checkpoints.ts:178`、`:284`、`prologue-session-index.ts:60`、`prologue-node-kit.ts:155`（简写路径同目录）。SDK 原等待结束时停止交付。真实决定记录保留原申请时间，恢复读取也已去掉对截止字段的要求（`horizontal/agent-host/src/review-decisions.ts:70`）。 |
| 等用户回答 | `horizontal/agent-host/src/adapters/prologue-node-port.ts:93` 移除一天的输入等待时限。`prologue-question-port.ts:30`、`:75`、`:91` 与 `prologue-questions.ts:5` 核对原问题、等候者与当下写入权限；已被回答或原等待已关闭时不能再交答案。 |
| 动作时限与能力查找 | `horizontal/agent-host/src/adapters/prologue-round-gateway.ts:53`、`:57` 从运行时取时限，并尊重具体动作声明的较短时限。`prologue-action-gateway.ts:243` 删提前五秒中止，保留取消后核对已派出动作的路径；同文件 `:116`、`:389`、`:463` 按当前可见目录和稳定排序翻页。 |
| agent-host 文本挂载 | `horizontal/agent-host/src/adapters/prologue-frozen.ts:125` 移除 36 份整轮拒绝，继续逐份核对内容、标识与来源。`prologue-node-port.ts:95` 配置 SDK 的共用批量值；`prologue-run.ts:795` 逐份挂载。 |
| 助理提示词与材料 | 仓内两份同名基础提示词位于 `apps/local-host/prompts/assistant-base.md:19`、`apps/local-host/prompts/assistant-base.en.md:19`。已换成工单指定的中英文“编辑前先读当前内容”，仓内没有独立日文同名文件。`apps/local-host/src/assistant/assistant-service.ts:289` 在记录发送前仅单独检查签名角色；`assistant-round-materials.ts:52`、`:64` 按单份序列化头和完整正文检查，`:183`、`:232` 记录实际撤销及未结变更，`:264` 起为装入目录的行分配句柄，`:308` 起按序交出全部材料和目录控制。原 `roundRoom`、发送和装配的总数拒绝、两处截断、只为截断存在的“尚未告知”回退均已移除。成功启动后由原 `assistant-dispatch.ts:407` 记账。 |
| HTTP、助理和工作台 | `apps/local-host/src/agent-review-http.ts:76`、`:201`，`assistant/assistant-review-words.ts:94`、`assistant/assistant-step-gate.ts:63`，`apps/workbench/src/agent-review-surface.ts:137`、`:196`、`:260` 和 `assistant-board-samples.ts:64`，同步删除虚构的过期展示、筛选和请求字段。页面的时间来自 `agent-review-surface.ts:270` 的 `requested_at`。 |
| Git 与 Coding | `apps/local-host/src/plugin-reviews-service.ts:414` 按真实决定及执行回执生成插件结果。Git 的类型、解析、动作输出和展示收口于 `plugins/native/git/src/types.ts:76`、`:90`、`result.ts:15`、`schemas.ts:9`、`:26`、`reviewed-actions.ts:165`、`browser/results.ts:15` 和 `say.ts:19`。Coding 的结果、导出和恢复同步于 `plugins/native/coding/src/git-actions.ts:82`、`browser/changeset.ts:184`、`results-document.ts:17`、`recovery.ts:21`、`:80`。找不到原运行或已批准但缺回执仍会列缺口。 |
| 三语文案 | 删除 `workbench.brought-text.round-too-full` 和 `workbench.agent-review.expired`，见 `apps/workbench/resources/locales/zh.json:1007`、`:9471`，`en.json:1015`、`:10261`，`ja.json:997`、`:9301`。Git 同步删除 `git.outcome.expired`、`git.result.summary.expired`（`plugins/native/git/locales/{zh,en,ja}.json`，分别在 163/346、205/403、198/391 行附近）。Coding 删除 `coding.change.expired`（`plugins/native/coding/locales/{zh,en,ja}.json`，分别在 280、292、290 行附近）。 |
| 指南与验收语句 | `horizontal/agent-host/README.md:27`、`:112`、`:134`，`docs/horizontal/agent-host.md:37`，`docs/platform/PROLOGUE-AI.md:227`、`:470`、`:557`、`:574`、`:765`，`skills/molis-prologue-ai/SKILL.md:52`，`docs/system/CALL-CHAINS.md:110`、`docs/system/security-invariants/S-54.md:5`。审批生命周期和拒绝条件同步于 `specs/agent-approval/review-contract-design.md:36`、`:69`、`:77`、`:84`、`:88`，同目录 `delegation-contract-design.md:121`、`spec.md:149`、`:163`、`:208`、`:210`，以及 `specs/quality-experience-audit/spec.md:249`、`specs/prologue-adoption/diagnostic-records.md:66`、`:78`。旧版实操和现行行为的区分写在 `specs/coding-plugin/coding-trials.md:396`、`self-development-records.md:215`，并修正 `docs/backlog-removed.md:149`、`docs/reviews/implicit-state-machines-2026-11-08.md:100`、`:264` 的队列描述。 |

## 由拒变放 · 两轮完整清单

| 旧行为 | 现在 | 依据与对应测试 |
| --- | --- | --- |
| 1. 插件操作等十分钟后不能批准 | 模拟跨过两天，仍可批准原 SDK 操作，仅执行一次 | APR-13，`tests/prologue-git.test.ts:161` |
| 2. 无人打开审批页，定时器也会终结原待审，连拒绝都需重发 | 跨过两天仍待审，可以拒绝或取消，等待本身没有副作用 | BL-359 / APR-13，`tests/agent-review-lifecycle.test.ts:38`；终态释放见 `tests/fixtures/review-lifecycle-gc.mjs:39` |
| 3. 列表或决定入口按日期改变原回执 | 原请求继续可见；批准前不可消费，登记者按实际决定记账 | APR-13，`tests/agent-host.test.ts:373` |
| 4. 异步读执行方期间跨过截止点，已经发起的决定被丢弃 | 原执行方和权限仍有效时，按实际决定时间提交，仅可消费一次 | BL-360 / APR-13，`tests/agent-review-decisions.test.ts:96`；同文件 `:194` 核对跨年及返回对象没有截止字段 |
| 5. 撤权后继续等十分钟，拒绝原提案也会被挡 | 仍不能批准；原执行方能收拒绝时可拒绝，零业务副作用。SDK 已关闭的原等待显示已撤回 | `tests/git-operation-review.test.ts:45`、`tests/prologue-approval-bridge.test.ts:312` |
| 6. 原问题等待一天后不能回答 | 原 SDK 问题在 25 小时后仍可接收原答案；真实关闭、撤回和无权限仍不得交付 | APR-13，`tests/agent-question-types.test.ts:89` 与首轮真实 SDK 输入实操 |
| 7. 慢动作最多登记 60 秒，已派出写还可能提前五秒被宿主中止 | 测例网关取 180 秒，具体工具取它声明的 120 秒；已派出的调用在第 61 秒仍等待，运行时取消后才进入结果核对 | `tests/assistant-business-gateway.test.ts:1299`、`:1314` |
| 8. 能力查找只能取得前八项，第九个以后的同名提供方不可达 | 默认每页八项，可翻页或请求大页，可按返回身份调用第十一位 | `tests/assistant-business-gateway.test.ts:1420`；断言实际收到调用的 `provider_id` |
| 9. agent-host 收到第 37 份文本就拒绝整轮 | 37 份可到达 SDK，正文、顺序和固定版本来源保留 | RAC-2920，`tests/prologue-materials.test.ts:32` 与首轮实际 SDK 挂载 |
| 10. 助理为情况和签名角色预留槽位，用户材料占满就挤掉目录和句柄 | 32 份明确文本、方法目录、情况与一份完整签名角色同时装配；核对所有正文和原句柄映射 | M3 / S-skill-delegation，`tests/assistant-methods.test.ts:282` |
| 11. 方法目录排在后面的分块不送，相关句柄亦不发 | 450 个目录项均随轮提交；逐项核对名称、句柄顺序和用户材料，并核对同轮撤销通知 | P1 #4 A，`tests/assistant-methods.test.ts:486` |
| 12. 撤销记录只进前 29 块，其余不告诉模型；截断后整批回退为未告知 | 收齐并按顺序还原 1,100 条撤销记录。未结变更与已结变更都能送达，只有仍待处理的变更会在下一轮继续提示 | P1 #4 B，`tests/assistant-methods.test.ts:509` |
| 13. 较多附件会挤掉已撤销事项，影响下一轮是否继续提示 | 同轮收到 20 份附件完整正文（其中五份分块）及 300 条撤销记录；按实际送达记账 | P1 #4 C，`tests/assistant-methods.test.ts:532` |
| 14. 用户点的长方法可容纳 14 个，加入第 15 个会在发送前整轮拒绝 | 同一发送提交 16 个长方法，逐份拼回完整正文，实际轮次记录保留这 16 个选择 | P1 #4 E / U-LIM，`tests/assistant-methods.test.ts:558` |
| 15. Coding 恢复按 Work 的截止时间，把仍待处理的原提案列为“需重新提出” | 仍在等候的原提案按原标识返回，不制造缺口 | APR-13，`tests/coding-recovery.test.ts:57` |
| 16. 编辑前的助理提示强制要求传并发版本，冲突后重试 | 中英文均只要求先读当前内容；动作自己的授权和实际输入契约继续由动作执行 | 两份 `assistant-base*.md:19`，对应 `tests/prompt-registration.test.ts`；本轮用真实提示词读取器核对两种正文 |

**安全用例随合同调整的地方。** `tests/security-invariants-host-events.test.ts:552`（X6-12 / S-54）原来把一件从未执行的事造为已过期；现在它持续待审。原来的三类负例仍分别断言未经消费不能结算、没有执行不会发事件（拒绝、撤回、尚待决定）。S-50 的指定子进程用例与 `tests/fixtures/review-caller-gc.mjs` 保留原样。

## 公开 API 与调用方影响

- `AgentReviewRequest` 整删 `expires_at`；`AgentReviewStatus` 仅有 `pending | approved | rejected | cancelled`；`AgentHostErrorCode` 删 `agent.review_expired`。分别见 `packages/contracts/src/services/agent-host-reviews.ts:159`、`:149`、`agent-host.ts:215`。HTTP 和动作输出从同一请求取值，合同 `agent-host-capabilities.ts:173` 的 `required` 与 `properties` 已一致。消费方通过原请求的决定选项判断当前可操作性。
- `AssistantPendingReview` 同步整删 `expires_at`（`packages/contracts/src/services/assistant-review.ts:24`）。受影响的助理卡片、工作台审查面和示例均已改用该形状。
- `PluginReviewOutcome`（`packages/contracts/src/platform/plugin-reviews.ts:149`）及 `CodingFileChange.review.decision` 与 `parseCodingChangeSet`（`packages/contracts/src/modules/workspace-artifacts.ts:524`、`:563`）删 `expired`。Git 操作及其结果输出、归档解析，Coding 集成返回与恢复缺口类型跟随变更。原提案被撤回对应 `cancelled`，已批准的执行仍区分成功、失败和未知。宿主结算事件的触发条件仍是消费原批准并取得执行回执，合同说明在 `packages/contracts/src/platform/plugin-events.ts:54`。
- 模型工具 `find-capabilities` 新增可选 `cursor`、`page_size`，返回新增 `next_cursor: string | null`，既有 `capabilities`、`shown`、`found` 保留。游标跟随原查询，每页重新核可见性，末页返回 `null`。本次没有合同升版、历史格式读法或数据迁移。
- **SDK 真实期限的例外。** 仓内 Prologue 包的 `package/dist/effect-policy/core/chain.js:55`、`:402` 只传显式有限 TTL，`package/dist/effect-policy/core/pending-state.js:152`、`:174` 的原等待可带 `expiresAtMs` 并进入 `expired`。桥接在 `horizontal/agent-host/src/adapters/prologue-review-documents.ts:164` 将其换算到 SDK 的墙钟，在 `prologue-approvals.ts:144` 发布前复核。执行端的 `canAnswer` 仍判断原等待。Work 自己的操作没有配置审批 TTL；现有审查面只显示申请时间，没有需要公开截止日期的呈现，因此公开请求和回执已整删旧字段及状态。项目验收通用的 `platform/reviews.ts:143` 属另一份 owner 合同；Web 会话、委托、消息及记忆的有效期各有其来源。
- 本次合同变化已登记于 `docs/system/CONTRACT-CHANGES.md:699`。
- **API 快照交统筹生成。** 当前源码精确搜索旧错误码，仅命中受保护的旧快照 `tooling/gates/api/contracts/services/agent-host.txt:574`。同批至少还会更新 `services/assistant.txt`、`platform/plugin-reviews.txt`、`modules/workspace-artifacts.txt`。请在构建后运行 `pnpm api:update` 并核对生成的全部差异。

## 验证证据与存疑

| 执行条件 | 结果 |
| --- | --- |
| 本轮，不起宿主，Node 24.15.0、pnpm 11.9.0、锁定离线依赖，工作区包从本检出源码解析，Prologue 使用随仓 SDK | 八个完整文件共 **96/96**：`agent-host`、`agent-review-standing`、`agent-review-provenance`、`agent-review-decisions`、`git-operation-review`、`prologue-approval-bridge`、`prologue-approval-attachment`、`prologue-checkpoints`。覆盖实际动作合同输出及恢复。另跑生命周期的五个进程内用例和跨两天的真实插件批准，共 **6/6**。 |
| 本轮独立装配检查，真实材料装配、句柄解析、签名检查、提示词读取、恢复投影、工作台渲染；目录文字和输入记录使用临时夹具 | **5/5**。逐项还原 450 个目录行及精确引用、32 份自带正文、1,100 项撤销、16 份分块方法；核对签名角色边界、两份提示词正文和撤回后的页面按钮。该检查覆盖装配及投影，整文件发送和落账仍列下方。 |
| 本轮静态检查 | contracts 原包 `tsc -p tsconfig.json --noEmit`、agent-host 变更源码及 Coding/Git 两个浏览器消费者的 `tsc --noEmit` 通过。对 82 个本批新增或修改的 TS 源码及测试文件逐一检查改动行，最终诊断为零；调整类型收窄后的 Git owner 文件单独复跑 2/2。跨包宿主源码合并检查在本批未改的 `modules/sync-replication/src/transport.ts:69` 报 TS2769（混合类型环境中的 `Buffer` 与 `fetch` 的 `BodyInit`），留给正常工作区构建核实。 |
| 首轮实测（与本轮可能重叠，不累加） | 四个完整 owner 文件 52 项通过，另一组 42 项通过，余一个 S-50 子进程未执行到断言。另有真实 SDK 的跨两天插件批准、25 小时后回答、六个执行方失效安全用例、三个网关定向用例。SDK 文本批量配置 50 时，实测 37/50 份可挂载、51 份被 SDK 拒绝；恢复 SDK 默认 30 时，31 份被拒。SDK 按最终挂载总数判断，可能含运行时附加上下文。 |
| 需要构建产物的项目验证 | 直接载入 `tests/assistant-methods.test.ts` 时，顶层导入缺少 `plugins/native/git/src/git-client-bundle.js`，未执行到断言。统筹构建后复跑整文件，重点看 A/B/C/E 的真实发送及持久化。上一轮 `tests/agent-review-lifecycle.test.ts:122` 指定的 S-50 子进程加载缺失生成的 `native-markdown.js`；本轮遵嘱不重跑、不改该用例或其夹具。它在 `tests/fixtures/review-caller-gc.mjs:86` 的已关闭队列探针仍传一个多余的 JS 字段，原断言核对的是拒绝新请求。 |
| 其余范围 | 发送入口的手选附件数、超长附件/输入规则（U-LIM 的 D/F）和单份签名材料边界与这次删除的整轮 30 槽分别适用。受控 vendor 的旧换包记录 `vendor/prologue-sdk/README.md:300` 描述当时的 Work 30 份限制，现行手册已更新。未改 vendor、CI 或门禁。 |

## 统筹构建后复跑的文件

先按仓库约定构建，更新公开 API 快照，然后经 `node scripts/run-tests.mjs <文件…>` 分组运行。以下清单合并首轮清单、本轮改动的 owner 文件及相关提示词、撤销、知识目录和消费方回归。浏览器用例使用仓库独立测试浏览器。文件名中的 e2e 表示构建后页面路径。两个 GC 夹具由所属测试自动拉起。


**主链及安全回归（25 个文件）**

```text
tests/assistant-methods.test.ts
tests/prompt-registration.test.ts
tests/prologue-materials.test.ts
tests/assistant-business-gateway.test.ts
tests/assistant-undo.test.ts
tests/assistant-knowledge-switch.test.ts
tests/agent-host.test.ts
tests/agent-pending-questions.test.ts
tests/agent-question-types.test.ts
tests/agent-action-tools-prologue.test.ts
tests/agent-review-lifecycle.test.ts
tests/agent-review-decisions.test.ts
tests/agent-review-provenance.test.ts
tests/agent-review-standing.test.ts
tests/git-operation-review.test.ts
tests/prologue-git.test.ts
tests/prologue-approval-bridge.test.ts
tests/prologue-approval-attachment.test.ts
tests/prologue-checkpoints.test.ts
tests/security-invariants-surface-round.test.ts
tests/security-invariants-host-events.test.ts
tests/agent-review-http.test.ts
tests/agent-review-surface.test.ts
tests/coding-recovery.test.ts
tests/git-plugin.test.ts
```

**直接消费方、夹具改动与页面回归（29 个文件）**

```text
tests/action-error-model.test.ts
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
```

除以上用例正文的行为变更外，迁移的测试请求对象逐一删除旧字段，原有权限与执行结果断言保留。本轮临时安装的离线依赖与验证目录已清理。源码、测试和文档已通过 `git diff --check`，Workbench、Git、Coding 九份中英日词条文件可解析。
