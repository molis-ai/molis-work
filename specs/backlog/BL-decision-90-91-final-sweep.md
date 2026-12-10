# BL-decision-90-91-final-sweep

分组：7. 平台与架构 / 用户输入与模型上下文

决定 90（词表只守安全底线与必要兜底，自家写出的文字不读回当状态）和决定 91（不改、不截用户输入）收尾时，对 `origin/main`（`a6f78f6c01`）全仓复查，查出还没覆盖的地方。

- 规则见 `docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` §6 / §7 与 `AGENTS.md`「Product Rules」。
- 已登记的不重复列：`BL-decision-91-remaining-input-caps`、`BL-coding-self-text-readback`，以及 vendored SDK 的说明截断。
- 编码插件的输入上限与 `maxlength` 由 #2832 处理。

## 怎么做

- 按包拆小 PR，每处修完勾掉。确实要保留的，在代码旁注明依据（守哪条 `C-*`、哪个 `L5`，或哪个第三方来源），并在这里写明理由。
- **业务判断**：改成结构化字段（错误码、类别、作者字段、写入时就存的记录），或交给模型给结构化结果。
- **输入截断**：去掉业务上限，存的、发的都是全文；发给模型放不下时，作为按需读取的文字材料交过去。只在真的 `L5` 物理上限处明确拒收并说明原因。
- **显示**：用 CSS 省略，点开能看全文。

## A. 自家文字读回当状态，驱动业务（决定 90）

- [ ] `apps/local-host/src/assistant/assistant-present.ts:210,214,218,220,221`：按 summary / output 文字的正则定步骤状态（unknown / declined / interrupted / unavailable）。正则匹配的是宿主自己写的「已对助理关闭」（`assistant-round-actions.ts:168,254,295`）、`AWAITING_APPROVAL_ENDED`（`prologue-stream.ts:269`）、"not offered here any more"（`prologue-action-gateway.ts:174`），以及 `/reject|declin|拒绝/i`。
- [ ] `apps/local-host/src/assistant/assistant-work-reads.ts:100`：`turn.text.startsWith(HANDOVER_MARK)`，认的是宿主写的转交句（`assistant-service-shared.ts:150`）。
- [ ] `apps/local-host/src/assistant/assistant-attachments.ts:277`：`/^来源：\s*(https?…)/`，从工作台自己写的首行读回网址。这一行只有中文版有，英日文会静默失效。
- [ ] `apps/local-host/src/installer/package-release-files.ts:78`：拿同文件里自己抛出的报错文字定错误码。
- [ ] `horizontal/agent-host/src/adapters/prologue-plan-progress.ts:122`、`prologue-node-parts.ts:146`、`prologue.ts:78`：宿主先往活动输出写 `exit N` / `exit timed-out` / `exit cancelled`（`prologue-node-parts.ts:152`、`prologue.ts:82`），再用正则读回来定命令结局。编码插件的 `timeline.ts` `commandEnd` 也是这样读的。
- [ ] `horizontal/agent-host/src/code-intelligence/write-check.ts:245-246`：`causeOf()` 按本模块和代码智能写出的原因文字归类。
- [ ] `plugins/native/goals/src/fragment-offers.ts:24-27`：`planSteps` 按标点把本人的选区拆成步骤，还删列表符和句末标点（同时违反决定 91）。

## B. 截断或限制本人输入（决定 91）

- [ ] `apps/local-host/src/contextual/draft-references.ts:12,14`：页面草稿 text `maxLength: 4000`。
- [ ] `apps/local-host/src/agent-review-http.ts:113,138`、`src/assistant/assistant-http.ts:357`、`src/assistant/assistant-line-actions.ts:47`：本人批准和拒绝时写的说明限 2000 字。
- [ ] `apps/local-host/src/assistant/assistant-rule-actions.ts:38`（label 200，schema 自称「用户的原话」）、`:55`（text 4000）、`:58`（label 120）。
- [ ] `apps/local-host/src/agent-definitions/prompt-overrides.ts:18,35`：标题 200；正文 `AGENT_PROMPT_MAX_CHARS`，没登记在 §4 / L5。
- [ ] `apps/local-host/src/agent-definitions/prompt-overrides.ts:60`：导出时写 `view.title.slice(0,200)`。
- [ ] `apps/workbench/src/scripts/client/brought-text.ts:9-10`（`assistant-page-messages.ts:23,73`、`assistant-attachments.ts:117-122` 调用）：页面带来的文字和 composer 附的文本文件，在客户端先截到 `material_text_chars`（60,000）、标题标「只含开头」再发送。服务端说的「整段交过去」被客户端先截掉了，是这份清单里最大的缺口。标题还会用 `whole(…,200/80)` 截。
- [ ] `apps/workbench/src/browser/plugin-frame/composer-source-picker.ts:107`（`query.slice(0, MAX_TEXT)`）和 `packages/contracts/src/platform/composer.ts:46`（query `maxLength` 200）：本人在 @ / + 里搜的词。
- [ ] `packages/contracts/src/services/agent-collaboration.ts:225-258`：本人插入的步骤（`mine: true`）标题 `WORDS(120)`、完成条件 `WORDS(300)`；note `WORDS(500)`；reason 300；note 400。这是 `BL-decision-91-remaining-input-caps` ④ 的合同侧，要一起处理。
- [ ] `packages/contracts/src/services/mainline.ts:358`、`project-approvals.ts:53`：本人决定的说明 note 限 2000 字。
- [ ] `packages/contracts/src/services/memory.ts:609`：本人选来擦除的 passage 限 400 字。
- [ ] `packages/design-system/src/interaction.ts:172`：问题卡「其他」输入框 `maxlength: 500`，会悄悄截掉粘贴的内容。
- [ ] `modules/local-collab/public/client.js:13`：`maxlength` 4000 / 2000 / 100；`continuity.html:5`：名称 40、设备名 60。
- [ ] `plugins/native/inbox/src/ui.ts:119-120`（`maxlength` 80 / 4000）、`src/actions.ts:149`（title 80，instructions 4000）。
- [ ] `plugins/native/jelly/src/browser/views.ts:260,369,386,404,412`（`maxlength` 500 / 500 / 20000 / 100 / 100）、`src/action-schema.ts:14`（title 500）、`src/actions.ts:27`（`nameText` 100）。
- [ ] `plugins/native/todo/src/ui.ts:161`（who 80）、`src/actions.ts:40`（who 80）、`:121`（query 200）、`src/organize-actions.ts:65`（title 120；request 500，schema 标为「用户这次的要求」）。
- [ ] `plugins/native/pages/src/actions.ts:162-163`：文件夹标题 `maxLength: 40`。
- [ ] `plugins/native/pages/src/comment-actions.ts:59-61`：页面正文（含本人未保存的草稿）和评论线程，按 `CONTEXT_PART_UNITS` 截后交给助理，超过 `HOST_CONTEXT_UNITS` 就拒收。
- [ ] `plugins/native/coding/src/route-actions.ts:73`（会话标题 200）、`:151`（task 100,000）、`:157`（name 300）；`src/run-inputs.ts:26`（回答「其他」500）、`:29`（回答值 2000）。合入 #2832 后复核，还在的就处理。

## C. 边界情况（补注释、改 CSS 显示，或写明保留理由）

- [ ] 第三方文字兜底缺决定 90 注释：
  - `apps/local-host/src/material-source-providers.ts:110`
  - `src/computer/computer-windows.ts:8`
  - `src/connectors/cli.ts:200`
  - `src/context-onboarding-documents.ts:221`
  - `src/installer/web-service-process.ts:52,67`
  - `src/model-provider-setup.ts:155`：注释写「只看 code」，实际读了文字
  - `horizontal/agent-host/src/adapters/prologue-confirmed-plan.ts:210-211`
  - `prologue-inference.ts:224-225`
  - `packages/plugin-runtime/src/repository.ts:62`
  - `plugins/native/git/src/porcelain.ts:158,161`
  - `git/src/vcs.ts:62`
  - `plugins/native/coding/src/wake-loop.ts:114`
- [ ] 守安全的词表缺「词表：守 C-xx」注释：`packages/storage/src/personal-config-replica.ts:7-8`。
- [ ] `apps/local-host/src/context-onboarding-documents.ts:33`：`PLACEHOLDER_VALUE_RE`（example / changeme / dummy / todo / none …）让值跳过密钥检测，是放宽安全检查的词表，要复核是否守得住 `C-02`。
- [ ] `apps/local-host/src/action-call-log.ts:68`：`message.split("：")[0]` 切自家报错文字，为了隐私不记字段名，要补守 `C-*` 的注释，或改成结构化字段。
- [ ] SDK 整理标签剥离缺决定 90 标注：`apps/local-host/src/assistant/assistant-present.ts:38`（`RUNTIME_LABELS`）、`plugins/native/coding/src/rich-html.ts:13`（`COMPACTION_LABELS`）。
- [ ] `plugins/native/coding/src/browser/main/run-folds.ts:69`：认 SDK 固定头 "Untrusted context data."，已注明是兜底，复核即可。
- [ ] 检索与查询上限：
  - `apps/local-host/src/assistant/assistant-memory-bridge.ts:111`（2000）
  - `src/contextual/contextual-http.ts:87`（300）
  - `src/web-search-actions.ts:32`
  - `packages/contracts/src/services/memory.ts:501,574,575,584`
  - `sessions.ts:537,547,589`
  - `agent-inputs.ts:183`（100,000）
- [ ] JS 里截后显示（应改成 CSS 省略、点开看全文）：
  - `apps/local-host/src/assistant/assistant-outcome.ts:41`
  - `apps/workbench/src/discussion-unified.ts:562,567,584`
  - `src/project-guidance-settings.ts:44`
  - `src/judgment-rules/client-events.ts:265`
  - `src/browser/plugin-frame/open-record.ts:60`
  - `packages/design-system/src/input-receipts-client.ts:103`
- [ ] 截后存或发的派生标题（应由 AI 另起，或整段保留）：
  - `apps/local-host/src/assistant/assistant-executor.ts:121`
  - `src/context-onboarding-service.ts:539`
  - `apps/workbench/src/browser/work-event-card.ts:87`
  - `horizontal/agent-host/src/adapters/prologue-node-port.ts:182`
  - `prologue-review-documents.ts:143`
  - `horizontal/knowledge/src/text.ts:13`
  - `horizontal/memory/src/service.ts:883,1359`
  - `src/shapes.ts:27`
  - `modules/shelf/src/clipboard.ts:32`
  - `plugins/native/lingguang/src/actions.ts:92`
  - `src/store.ts:391`
  - `plugins/native/todo/src/actions.ts:182`
  - `plugins/native/workflows/src/model.ts:453`：从模型回答里剥「标题：」前缀，已排入 124-3 重写
- [ ] 其他上限：
  - `apps/local-host/src/connectors/actions.ts:292`、`src/connectors/cli.ts:376,444`（`display_name` 100）
  - `modules/shelf/src/contract.ts:95`（title 200）、`surface/actions.ts:68`（folder 500）
  - `plugins/native/goals/src/contract/goal-entry-actions.ts:100,165`
  - `plugins/native/git/src/schemas.ts:16`（PR 正文 20,000）
  - `apps/workbench/src/side-panel-browser.ts:380`（第三方网页正文截到 60,000）
  - `packages/design-system/src/interaction.ts:174-175`（问题卡 `max_length`）
  - `horizontal/knowledge/src/organize.ts:175,178`（资料正文截后交给模型，应作为按需材料）
- [ ] 脚手架示例：`tooling/plugin-cli/src/sample-source.ts:191`（样例 title `maxLength: 200` 会被照抄）。
- [ ] `tooling/roadmap-panorama/template.html:382`：用正则改写路线图自家文字。

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-decision-90-91-final-sweep | 见上：A 组 7 处、B 组 23 处必改，C 组 46 处待复核 | 2026-12-10 决定 90/91 收尾全仓复查 | 整改 | 本轮各线已合入，复查新发现，用户决定另开 PR 由其他 Agent 接手修复 | 无 | 高（A、B）/ 中（C） | 接手本 PR 的 Agent |
