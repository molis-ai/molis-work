# BL-decision-90-91-final-sweep

分组：7. 平台与架构 / 用户输入与模型上下文

决定 90（词表只守安全底线与必要兜底，自家写出的文字不读回当状态）和决定 91（不改、不截用户输入）收尾时，对 `origin/main`（`a6f78f6c01`）全仓复查，查出还没覆盖的地方。

- 规则见 `docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` §6 / §7 与 `AGENTS.md`「Product Rules」。
- 已登记的不重复列：`BL-decision-91-remaining-input-caps`、`BL-coding-self-text-readback`，以及 vendored SDK 的说明截断。
- 编码插件与已合入主线的 #2832 和 #2967 交叉。同步后沿用主线的会话标题、模型起名与步骤编辑表单。本 PR 补齐任务、附件名和卡片回答的服务端全文交付。

## 接手记录（2026-12-10）

已对照 PR `d3978e4efd` 及主线 `c670b6bf19` 复核。按实际入口、存储、模型交付与重读四处验证原文，样例包含长标题、多行、代理对字符和末尾标记。步骤与命令按结构化结果验证，并用相同文案、不同实际状态做反例。继续保留权限、凭据、路径、外部服务自身限额与明确的调用方预算。

一骏已明确允许更新 Pages 旧安全回归的 100,000 单位拒绝条款；来源身份由外壳盖章、本人点击才启动、撤权停止仍须验证。一骏也已确认 @ / + 搜索词全文交给所选来源；来源仍只收到本次搜索、结果条数和页面明确交出的所属对象。#2832 已按合入后的实际调用链复核。知识整理、普通助理与评论各自有不同的模型入口，需验证超窗材料实际能按需读到文末才算完成。

### 复核结果与验收

- A 组 7 项均成立。工具失败从原始错误码与审批回执取原因，命令从同一进程回执取退出状态。历史记录缺少事实时显示未知。转交以实际转交轮次为准，网页单独传来源 URL。Goals 保留选区边界及其标点。定位回归见 `assistant-tool-words`、`assistant-executor`、`prologue-status-projection`、`coding-screen-polish`、`contextual-fragment-offers` 等测试。
- B 组按下面 18 个清单条目逐项核对，一个条目可列出多个入口。前端和后端共同去掉静默截取或固定字数。审批与步骤说明验证到回执，提示词改写验证到导入导出，网页选区、文本文件和 Pages 的未保存草稿验证到交接。引用标识、版本、请求体字节预算与第三方明确要求仍由其所有者检查。
- 超出单份模型上下文时，宿主为本轮固定一份原件，初始上下文携带可读范围与材料编号。普通助理可分别读取长请求和附件，评论助理只能读取本轮材料。知识整理读下一页前还会复核来源、卡片版本、排除、撤权和项目额度。三个入口都用本地受控模型配合真实 SDK 读取尾段，见 `assistant-business-gateway`、`assistant-thread-reply` 和 `knowledge-cards`。未调用外部模型。
- C 组含有效修复和已有正确行为。灵光与待办用完整首行作默认标题，同时保留完整正文或备注，原实现符合约定。SDK 折叠标记是第三方定界符。网页整页采样和浏览器选区的来源不同，只有整页采样保留有限预览及截取标记。问题卡允许粘贴并提交完整文本，题型和选项仍按声明校验。主线 #2994 已移除模型声明的文本回答字数上限。工作流双字段输出已有 124-3 重写归属，此处留待该项验收。
- 本机 `pnpm t1` 完成全库构建后，受影响测试选择器列出 927 个文件，预计 271 分钟，触发仓库的本机 30 分钟保护。验证按涉及模块运行定向回归，另行执行健康、包边界、lint 和提交密钥扫描。远端检查以本 PR 当前提交为准。

## 怎么做

- 按包拆小 PR，每处修完勾掉。确实要保留的，在代码旁注明依据（守哪条 `C-*`、哪个 `L5`，或哪个第三方来源），并在这里写明理由。
- **业务判断**：改成结构化字段（错误码、类别、作者字段、写入时就存的记录），或交给模型给结构化结果。
- **输入截断**：去掉业务上限，存的、发的都是全文；发给模型放不下时，作为按需读取的文字材料交过去。只在真的 `L5` 物理上限处明确拒收并说明原因。
- **显示**：用 CSS 省略，点开能看全文。

## A. 自家文字读回当状态，驱动业务（决定 90）

- [x] `apps/local-host/src/assistant/assistant-present.ts:210,214,218,220,221`：按 summary / output 文字的正则定步骤状态（unknown / declined / interrupted / unavailable）。正则匹配的是宿主自己写的「已对助理关闭」（`assistant-round-actions.ts:168,254,295`）、`AWAITING_APPROVAL_ENDED`（`prologue-stream.ts:269`）、"not offered here any more"（`prologue-action-gateway.ts:174`），以及 `/reject|declin|拒绝/i`。
- [x] `apps/local-host/src/assistant/assistant-work-reads.ts:100`：`turn.text.startsWith(HANDOVER_MARK)`，认的是宿主写的转交句（`assistant-service-shared.ts:150`）。
- [x] `apps/local-host/src/assistant/assistant-attachments.ts:277`：`/^来源：\s*(https?…)/`，从工作台自己写的首行读回网址。这一行只有中文版有，英日文会静默失效。
- [x] `apps/local-host/src/installer/package-release-files.ts:78`：拿同文件里自己抛出的报错文字定错误码。
- [x] `horizontal/agent-host/src/adapters/prologue-plan-progress.ts:122`、`prologue-node-parts.ts:146`、`prologue.ts:78`：宿主先往活动输出写 `exit N` / `exit timed-out` / `exit cancelled`（`prologue-node-parts.ts:152`、`prologue.ts:82`），再用正则读回来定命令结局。编码插件的 `timeline.ts` `commandEnd` 也是这样读的。
- [x] `horizontal/agent-host/src/code-intelligence/write-check.ts:245-246`：`causeOf()` 按本模块和代码智能写出的原因文字归类。
- [x] `plugins/native/goals/src/fragment-offers.ts:24-27`：`planSteps` 按标点把本人的选区拆成步骤，还删列表符和句末标点（同时违反决定 91）。

- [x] 合入后复查（main `68887166b8`）补出一处：`horizontal/agent-host/src/adapters/prologue-stream.ts` 的 `HOST_CODE` 从 `HOST_RESPONSE_INVALID: <code>: …` / `EFFECT_NOT_AUTHORIZED: Hook … blocked …: <code>: …` 里读回宿主自己写的错误码（#2973 引入）。改为宿主拒绝时按 SDK 调用编号把错误码存进 `tool_refusal_codes`，读取运行时由 `applyToolFailures` 放回步骤，不再读文字。

## B. 截断或限制本人输入（决定 91）

- [x] `apps/local-host/src/contextual/draft-references.ts:12,14`：页面草稿 text `maxLength: 4000`。
- [x] `apps/local-host/src/agent-review-http.ts:113,138`、`src/assistant/assistant-http.ts:357`、`src/assistant/assistant-line-actions.ts:47`：本人批准和拒绝时写的说明限 2000 字。
- [x] `apps/local-host/src/assistant/assistant-rule-actions.ts:38`（label 200，schema 自称「用户的原话」）、`:55`（text 4000）、`:58`（label 120）。
- [x] `apps/local-host/src/agent-definitions/prompt-overrides.ts:18,35`：标题 200；正文 `AGENT_PROMPT_MAX_CHARS`，没登记在 §4 / L5。
- [x] `apps/local-host/src/agent-definitions/prompt-overrides.ts:60`：导出时写 `view.title.slice(0,200)`。
- [x] `apps/workbench/src/scripts/client/brought-text.ts:9-10`（`assistant-page-messages.ts:23,73`、`assistant-attachments.ts:117-122` 调用）：页面带来的文字和 composer 附的文本文件，在客户端先截到 `material_text_chars`（60,000）、标题标「只含开头」再发送。服务端说的「整段交过去」被客户端先截掉了，是这份清单里最大的缺口。标题还会用 `whole(…,200/80)` 截。
- [x] `apps/workbench/src/browser/plugin-frame/composer-source-picker.ts:107`（`query.slice(0, MAX_TEXT)`）和 `packages/contracts/src/platform/composer.ts:46`（query `maxLength` 200）：本人在 @ / + 里搜的词。
- [x] `packages/contracts/src/services/agent-collaboration.ts:225-258`：本人插入的步骤（`mine: true`）标题 `WORDS(120)`、完成条件 `WORDS(300)`；note `WORDS(500)`；reason 300；note 400。这是 `BL-decision-91-remaining-input-caps` ④ 的合同侧，要一起处理。
- [x] `packages/contracts/src/services/mainline.ts:358`、`project-approvals.ts:53`：本人决定的说明 note 限 2000 字。
- [x] `packages/contracts/src/services/memory.ts:609`：本人选来擦除的 passage 限 400 字。
- [x] `packages/design-system/src/interaction.ts:172`：问题卡「其他」输入框 `maxlength: 500`，会悄悄截掉粘贴的内容。
- [x] `modules/local-collab/public/client.js:13`：`maxlength` 4000 / 2000 / 100；`continuity.html:5`：名称 40、设备名 60。
- [x] `plugins/native/inbox/src/ui.ts:119-120`（`maxlength` 80 / 4000）、`src/actions.ts:149`（title 80，instructions 4000）。
- [x] `plugins/native/jelly/src/browser/views.ts:260,369,386,404,412`（`maxlength` 500 / 500 / 20000 / 100 / 100）、`src/action-schema.ts:14`（title 500）、`src/actions.ts:27`（`nameText` 100）。
- [x] `plugins/native/todo/src/ui.ts:161`（who 80）、`src/actions.ts:40`（who 80）、`:121`（query 200）、`src/organize-actions.ts:65`（title 120；request 500，schema 标为「用户这次的要求」）。
- [x] `plugins/native/pages/src/actions.ts:162-163`：文件夹标题 `maxLength: 40`。
- [x] `plugins/native/pages/src/comment-actions.ts:59-61`：页面正文（含本人未保存的草稿）和评论线程，按 `CONTEXT_PART_UNITS` 截后交给助理，超过 `HOST_CONTEXT_UNITS` 就拒收。
- [x] `plugins/native/coding/src/route-actions.ts:73`（会话标题 200）、`:151`（task 100,000）、`:157`（name 300）；`src/run-inputs.ts:26`（回答「其他」500）、`:29`（回答值 2000）。已与 #2832 的代码核对，仍在的合同和处理函数已修。

## C. 边界情况（补注释、改 CSS 显示，或写明保留理由）

- [x] 第三方文字兜底缺决定 90 注释：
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
- [x] 守安全的词表缺「词表：守 C-xx」注释：`packages/storage/src/personal-config-replica.ts:7-8`。
- [x] `apps/local-host/src/context-onboarding-documents.ts:33`：`PLACEHOLDER_VALUE_RE`（example / changeme / dummy / todo / none …）让值跳过密钥检测，是放宽安全检查的词表，要复核是否守得住 `C-02`。
- [x] `apps/local-host/src/action-call-log.ts:68`：`message.split("：")[0]` 切自家报错文字，为了隐私不记字段名，要补守 `C-*` 的注释，或改成结构化字段。
- [x] SDK 整理标签剥离缺决定 90 标注：`apps/local-host/src/assistant/assistant-present.ts:38`（`RUNTIME_LABELS`）、`plugins/native/coding/src/rich-html.ts:13`（`COMPACTION_LABELS`）。
- [x] `plugins/native/coding/src/browser/main/run-folds.ts:69`：认 SDK 固定头 "Untrusted context data."，已注明是兜底，复核即可。
- [x] 检索与查询上限：
  - `apps/local-host/src/assistant/assistant-memory-bridge.ts:111`（2000）
  - `src/contextual/contextual-http.ts:87`（300）
  - `src/web-search-actions.ts:32`
  - `packages/contracts/src/services/memory.ts:501,574,575,584`
  - `sessions.ts:537,547,589`
  - `agent-inputs.ts:183`（100,000）
- [x] JS 里截后显示（应改成 CSS 省略、点开看全文）：
  - `apps/local-host/src/assistant/assistant-outcome.ts:41`
  - `apps/workbench/src/discussion-unified.ts:562,567,584`
  - `src/project-guidance-settings.ts:44`
  - `src/judgment-rules/client-events.ts:265`
  - `src/browser/plugin-frame/open-record.ts:60`
  - `packages/design-system/src/input-receipts-client.ts:103`
- [x] 截后存或发的派生标题（应由 AI 另起，或整段保留）：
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
  - [x] `plugins/native/workflows/src/model.ts:453`：从模型回答里剥「标题：」前缀，已由硬编码整改 #3013 改成结构化结果
- [x] 其他上限：
  - `apps/local-host/src/connectors/actions.ts:292`、`src/connectors/cli.ts:376,444`（`display_name` 100）
  - `modules/shelf/src/contract.ts:95`（title 200）、`surface/actions.ts:68`（folder 500）
  - `plugins/native/goals/src/contract/goal-entry-actions.ts:100,165`
  - `plugins/native/git/src/schemas.ts:16`（PR 正文 20,000）
  - `apps/workbench/src/side-panel-browser.ts:380`（第三方网页正文截到 60,000）
  - `packages/design-system/src/interaction.ts:174-175`（问题卡 `max_length`）
  - `horizontal/knowledge/src/organize.ts:175,178`（资料正文截后交给模型，应作为按需材料）
- [x] 脚手架示例：`tooling/plugin-cli/src/sample-source.ts:191`（样例 title `maxLength: 200` 会被照抄）。
- [x] `tooling/roadmap-panorama/template.html:382`：用正则改写路线图自家文字。

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-decision-90-91-final-sweep | 见上：A 组 7 处、B 组 23 处必改，C 组 46 处待复核 | 2026-12-10 决定 90/91 收尾全仓复查 | 整改 | 接手分支已逐项核对，保留项与 124-3 见上，待原草稿 PR 审阅 | 无 | 高（A、B）/ 中（C） | Codex |
