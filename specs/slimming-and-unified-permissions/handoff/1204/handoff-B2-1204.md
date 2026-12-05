## 交接（B2，12-04）

**分支**：`claude/b2-run-undo`（运行页撤销 + Schedule 报错三语，草稿 PR，头见 PR）；头 41edb2b6f2，PR #2625；另 `claude/b2-drafts-group1` 头 16185fe70b（第 93 条第一组 formDraft 标 kept，草稿 PR #2626）。#2606 已合入 main（1b681fd986）。

**做完了（b2-run-undo）**
- 撤销：`packages/contracts/src/platform/action-undo.ts`（`declaredUndo`、`actionDotPathValue`），删 local-host `action-undo.ts` 与 `assistant-jobs.ts` 的 `pathValue`；Workflows 步骤记 `undo`、动作 `workflows.runs.undo-step@1`（写 `undone_at`）、运行页「撤销 / 已撤销」按钮与「后面的步骤不受影响」小字；README、skills continuity.md、api:update。
- 插件报错词（统筹 12-04 选 A，由拒变放）：`apps/local-host/src/ui-error-words.ts` 新增 `pluginRefusalWords` / `withPluginRefusalWords`，只接 `plugin-route-operations.ts`（JSON 拒绝）与 `plugin-route-stream.ts`（新增可选第 4 参 `words`，只管插件返回的拒绝行）。reader 只按调用上下文取（`runningPluginText(platform,{plugin_id,install_id})`），不从 body/details 读身份；只认本插件 Manifest `ui.locales.text_prefix` 下、当前语言包里有的键，缺词回落按 kind 的通用句、不显示别种语言；参数走 `actionErrorTextArgs` + `createTextReader`。`common.*` / `sharedRefusalWords` / native-plugin-http 不变。拒绝用例在 `tests/action-error-model.test.ts`（别的主人、`workbench.*`、未声明前缀、伪造身份）。无 S- 行涉及。skills text-and-appearance.md、local-host README 已写。
- Schedule：`src` 下人看得到的 `scheduleErrors.*` 带 `{ key: "schedule.error.*" }`（中文句留作回落），zh/en/ja 各补 35 个词；`runtime-wakeups.ts`、`operation-management.ts` 的「闹钟」改「提醒」。故意不带键（内部）：`tasks.ts:338`、`reminders.ts:94`、`service.ts:61-74`。

**已验证**：merge main 前 build + 定向两批全绿（action-error-model、workflows-action-steps、action-result、assistant-business-gateway、contextual-create、workflows-plugin、workflows-step-directory、workflows-store）。merge main（干净）+ 补 Schedule 键后只跑了翻译门禁（0 问题）与 JSON 校验。

**没验证**：merge main 后未 build、未跑任何定向；`tests/feed-inbox-schedule-error-model.test.ts` 新用例（Schedule 拒绝带自己前缀的键且三语都有）未跑；浏览器用例 `tests/workflows-action-steps.e2e.test.ts` 的四张图（中英×深浅，`MOLIS_WORK_SAVE_SCREENSHOTS=1`，出到 `.impeccable/qa/review/workflows-run-undo/`）未拍；`node scripts/audit-ui-copy.mjs`、`pnpm health:check`、`pnpm boundary:check` 未跑。b2-drafts-group1 基于旧 main，未合 main、未跑测试。

**下一步**：b2-run-undo 上 `pnpm build` → 跑上面定向 + feed-inbox-schedule-error-model + schedule-*（≤5 个一批）→ e2e 拍四张图交统筹 → health/boundary/audit-ui-copy → 去掉 PR 的 WIP、写 PR 正文（由拒变放的出口、无 S- 行、动作服务出口没接、请 C 线合审 contracts 改动）。`actions.ts:72,94,95` 动作说明里的「闹钟」（给模型看的）可顺手改「提醒」。之后：formDraft 清单（等 B1）、S 线库合审。

**要统筹/用户定**：无新增。动作服务出口（助理/MCP 调插件动作失败）是否同样接插件报错词留作后续，要接时同一函数、reader 取被调动作所属插件。
