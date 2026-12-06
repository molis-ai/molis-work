# agyb1（第 113 批 B1 · PR #2622 收尾）开发报告

- **任务键**：`agyb1`
- **工作树**：`/Users/yijun/code/molis-work/.claude/worktrees/113-agy-b1-feed-1205`
- **分支**：`b1/113-b1-feed-row-1205`（从 #2622 头 `8ef18cf088` 切出，未 commit / 未 push）
- **基线核对**：PR #2622 正文「交接」「没做」写于旧头 `47c87906de`，但 `8ef18cf088` 已包含三笔 Feed 初步提交（`89c75c87bf`、`634c88d3f7`、`f74a254221`）以及合并 `origin/main` 带来的 `#2600`、`#2609`、`#2615`。逐行核查代码后：
  - **事项 2（#2609 skills 说法与 `BL-idle-draft-view-still-kept`）** 已由 `#2609`（`05a3dc8323`）随 `origin/main` 合入本分支并完整对齐、结清，无需二次修改（核对证据见第 2 节）。
  - **事项 1（Feed 规则行删除后提示、就地重选与 owner 测试）** 在 `8ef18cf088` 上存在 **4 处实际功能/样式/文案缺陷**，且 **缺少「真实删除判断规则 → 显示入口 → 点选重新挂上」的测试断言**，本次已全部补齐修复（改动见第 1 节）。

---

## 1. 逐项改动（文件:行）

### 1.1 Feed 页面、样式与客户端行为（仅 `plugins/native/feed/`）

1. **`plugins/native/feed/src/ui.ts:529-536`**
   - 将捕捉规则行说明中的「使用判断规则」拆进独立 `<span data-feed-rule-judgment-part>`，在所绑判断规则被删或失效时可隐藏，不再在「这个判断规则已删除，这条用途暂不运行」正上方自相矛盾地继续显示「已绑定判断能力」（对照 `113.md:323` 截图评审项）。
   - 用 `<div class="feed-capture-rule-status" data-feed-rule-status-wrap>` 包裹提示图标 `<span class="feed-capture-rule-status-icon" data-feed-rule-attention-icon aria-hidden="true" hidden>${p.icon("alert")}</span>` 与 `<small data-feed-rule-binding-status>`：正常状态保持安静灰字，`stuck` 时挂载设计系统 `mw-status mw-status--plain mw-status--attention` 并显示告警图标（图标与颜色成对表达，不靠纯色），同时保持 `[data-feed-rule-binding-status]` 文本节点纯净。

2. **`plugins/native/feed/src/browser/rule-authoring.ts:29-63, 89-104`**
   - **修复切入「捕捉规则」标签或刷新后状态卡死在「正在检查判断规则」的缺陷**：原先 `catalog(section)` 只绑在 `composer.dataset.hydrated` 上；而 `factory.ts` 刷新时会保留旧 `composer`、替换整块 `<section data-feed-out-rules>` 里的规则行。导致点击「改用这条」（`PATCH /out-rules/:id`）刷新后，或从「判断规则」页删完规则切回 Feed 后，规则行永远停在初始灰字「已启用，正在检查判断规则」、既不恢复「已启用」也不出现「重新选规则」。现将目录检查状态拆到新渲染节点 `section.dataset.catalogState`（并在 `catalog()` 内同时检查 `section.isConnected` 防旧请求写进脱离节点），`hydrate(force = false)` 在每次重绘后的新 `section` 或显式 `force` 时自动重新拉取 `/out-rules/judgments`。
   - **同步行内视觉与空态交互**：`stuck`（已启用且判断不可用）时同步切换 `[data-feed-rule-status-wrap]` 的 `mw-status / mw-status--plain / mw-status--attention`、`[data-feed-rule-attention-icon]` 显隐与 `[data-feed-rule-judgment-part]` 隐藏；没有可用替代规则时禁用「改用这条」按钮（保留 `dataset.saving` 防并发解禁），点「重新选规则」展开表单时若下拉被禁用则把焦点落到「取消」按钮而不是不可聚焦的禁用控件；保存成功后先收起行内表单再 `page.refresh()`，保证行刷新回到收起态与「已启用」。

3. **`plugins/native/feed/src/browser/factory.ts:84, 100-109, 177`**
   - **修复点「捕捉规则」标签不拉取规则状态的缺陷（`:177`）**：点击 `button[data-feed-view="rules"]` 显示规则面板后立刻调用 `rules.hydrate(true)`，无需用户先去点下方「复用规则」才看到规则已删提示与「重新选规则」入口。
   - **支持外部失效通知原地刷新判断目录（`:84`）**：`page.refresh("notice")` 即使服务端 SSR HTML 未变（判断规则在别处被删，Feed 自身库行未变），只要规则面板可见也调用 `rules.hydrate(true)` 同步最新状态。
   - **后台刷新时保住已展开的重选表单（`:100-109`）**：重绘期间如某行 `[data-feed-out-rule-rechoose-form]` 正在展开，将其原节点迁入新行并保持重选按钮隐藏与 `data-attention`；同时在 `:109` 跳过 `[data-feed-out-rule-rechoose-form]` 内的 `<select>`，避免其他收起行的空选择值错写进已展开行。

4. **`plugins/native/feed/src/styles.ts:226, 229-233, 236, 239, 278-279`**
   - 为 `.feed-capture-rule-status`（含 `.mw-status--attention` 折行与 `14px` 图标光学对齐）补齐样式，全部仅使用语义变量（`var(--tone-attention, var(--amber))`、`var(--amber-soft)`、`var(--r-card)`、`var(--weight-control, 500)`）。
   - 修复 390px 窄屏溢出与触控热区：`.feed-capture-rule-actions` 与 `.feed-capture-rule-rechoose-actions` 加 `flex-wrap: wrap`；重选区顶部分隔线使用 `color-mix(in srgb, var(--tone-attention, var(--amber)) 20%, transparent)` 与琥珀底柔和衔接；`@container feed-workbench (max-width: 820px)` 下将 `.feed-capture-rule-rechoose` 的 `flex` 改为 `none; width: 100%`（避免纵向 flex 下 `flex-basis: 100%` 撑高），并给 `.feed-capture-rule-rechoose-actions .mw-btn` 同样施加 `min-height: 44px`。

5. **Feed 三语白话词条对齐（无新增二元语言分支，中/英/日三语各 516 键完全一致）**
   - `plugins/native/feed/locales/zh.json:41-42, 169, 199, 434`：清理残留的「判断能力」黑话为「判断规则」（`feed.ui.judgment-bound` → `使用判断规则`、`feed.ui.enabled-checking-judgment-capability` → `已启用，正在检查判断规则`、`feed.rule-authoring.original-judgment-capability-unavailable-*` → `原来的判断规则现在用不了，请重新选一条`、`feed.actions.rules-judgments.description` 中「判断能力」→「判断规则」）。
   - `plugins/native/feed/locales/en.json:41-42, 217, 247`：同步改为 `Uses a judgment rule`、`Enabled; checking the judgment rule`、`The original judgment rule isn’t available. Choose another one.`。
   - `plugins/native/feed/locales/ja.json:42, 239`：同步改为 `判定ルールを使用`、`元の判定ルールは利用できません。別のルールを選び直してください。`。
   - 说明：判断规则被删后的状态说明复用平台共用三语键 `common.scene-mismatch.judgment_deleted`（zh：`这个判断规则已删除，这条用途暂不运行` / en：`This judgment rule was deleted, so this use does not run.` / ja：`この判断ルールは削除されたため、この用途は実行されません`），行内重选文案复用本分支既有三语键（`feed.ui.rechoose-rule`、`feed.ui.rechoose-rule-label`、`feed.ui.choose-a-rule`、`feed.ui.use-this-rule`、`feed.ui.no-rule-to-rechoose`、`feed.rule-authoring.rule-rechosen`）。

### 1.2 Feed Owner 测试补全（均并入已有 owner 测试文件，未新开文件）

6. **`tests/feed-native-plugin.test.ts:30-34, 367-420`**
   - 扩展 `drawFeed` 支持可选 `locale`（默认 `"zh"`，不影响既有调用）。
   - 新增单测：在 `zh` / `en` / `ja` 三语下验证绑定了判断规则的捕捉规则行渲染了 `data-feed-rule-judgment-part`、状态容器与告警图标、隐藏的 `data-feed-out-rule-rechoose` 入口与就地重选表单及白话文案，而纯关键词规则行不渲染重选控件。

7. **`tests/feed-capture-scenes.test.ts:10, 209-265`**
   - 新增非浏览器集成用例：创建两条真实 `system.functions` 判断规则，把 Feed 捕捉规则挂到第一条并删除它，验证 `feed.rules.judgments` 返回 `availability.available === false`、`code === "actions.judgment_deleted"`、`text_key === "common.scene-mismatch.judgment_deleted"` 且候选列表不含已删规则、包含替代规则；再经公开动作 `feed.rules.update` 改绑到替代规则，验证 `judgments` 恢复 `available === true` 且运行 `feed.capture` 场景实际走替代规则并写入判断记录。

8. **`tests/feed-capture.e2e.test.ts:11-12, 221, 237-311`**
   - 在既有窄屏停用提供方用例（`:221`）导航到 `usage.href` 后补充等待 `dataset.attention === 'true'`，确保 `unavailable-narrow.png` 截图稳定落在醒目提示态。
   - 新增真实浏览器端到端用例：创建并删除一条真实 `system.functions` 判断规则，打开 Feed → 选来源 → 直接点「捕捉规则」标签（不切「复用规则」模式），断言该行 `dataset.attention === 'true'`、`mw-status--attention` 类生效、告警图标可见、状态文案为「这个判断规则已删除，这条用途暂不运行」、`data-feed-rule-judgment-part` 隐藏、「重新选规则」按钮可见；点击「重新选规则」选择替代规则并点「改用这条」，断言页面刷新后该行自动回到 `dataset.attention === 'false'`、「已启用」、重选入口与表单收起、数据库内捕捉规则已指向替代规则且执行 `feed.rules.evaluate` 实际调用替代规则。

---

## 2. 事项 2 核查结论（#2609 skills 说法 & `BL-idle-draft-view-still-kept`）

经核对 `git log` 与 `git diff origin/main...HEAD`：

1. **PR #2609（`05a3dc8323`）已随 `origin/main` 合入本分支（`ecf1a9410d` → `8ef18cf088`）**。
2. **Skill 与平台手册说法已全部对齐 #2609**（与 `origin/main` 完全一致，全仓零旧说法「派发返回后草稿即关闭 / synchronously inside the listener」残留）：
   - `skills/molis-plugin-dev/ui.md:181`
   - `skills/molis-plugin-dev/ui.en.md:11`
   - `skills/molis-plugin-dev/text-and-appearance.md:234`
   - `docs/platform/PLUGIN-DEVELOPMENT.md:94`
   - `docs/platform/UI-PLATFORM.md:63`
3. **`specs/backlog/BL-idle-draft-view-still-kept.md` 已结清并删除**：
   - 文件已由 `#2609`（`05a3dc8323`）从 `specs/backlog/` 删除，并在 `docs/backlog-removed.md:12` 记明由 `#2609`（`apps/workbench/src/browser/plugin-frame/drafts.ts` 框内 flush 逐键读回与 `compareAndSwap` 失败上报）解决，证据指向 `tests/security-invariants-plugin-drafts.e2e.test.ts` 的 ASR-04 用例。
   - 本分支 `packages/plugin-sdk/src/page-drafts.ts:151-152, 167`（`STALE` 基线仍发必败 `compareAndSwap`）与 `#2609` 机制一致，无冲突。

---

## 3. 「由拒变放」清单

- **无**。本次仅改动 Feed 插件页面展示、客户端目录刷新与三语词条，未放宽任何权限、动作校验或运行期拒绝；改绑判断规则仍经公开动作 `feed.rules.update` 与 `judgments.validate`（兼容检查 + `inbox:write` 权限校验）。

---

## 4. 本地已跑检查 & 需统筹跑的测试与截图清单

### 4.1 本工作树已跑（未跑 `pnpm build`、未起宿主/浏览器、未 commit/push）
- `pnpm install --frozen-lockfile --offline`：通过（4.8s，仅在本工作树建立忽略的 `node_modules`，锁文件未动）
- `node scripts/gates/translations.mjs --missing`：**通过**（`20587 stable words, 222 locale files, 0 translation problems`）
- `node scripts/audit-ui-copy.mjs`：**通过**（Feed 零问题；其余 4 条为仓库既有非 Feed 项）
- `pnpm exec biome lint`（全部 7 个改动的 `.ts` 文件）：**通过**（0 error / 0 warning）
- Feed 客户端 `esbuild` + `scripts/client-literals.mjs --factory` 干跑打包到 `/tmp` 并清理：**通过**（`BUNDLE_OK`，46.6kb）
- `tsc --noEmit` 排查改动文件（因本工作树按规矩未跑 `pnpm build`，工作区 `dist/` 尚未生成，故出现跨包 `TS2307` / `TS2304`）：已逐项核对 `plugins/native/feed/src/{ui,styles,browser/rule-authoring,browser/factory}.ts` 及三份修改测试文件，**本次改动行零自身类型/语法错误**。

### 4.2 需统筹在取槽构建后执行的测试清单
1. **构建**：`pnpm build`（或先构建上游包与 `@molis-ai/molis-work-plugin-feed` 及 `apps/workbench`）
2. **Feed 与样式/文案门禁**：
   - `pnpm health:check`
   - `pnpm boundary:check`
   - `node scripts/gates/translations.mjs --missing`
   - `node scripts/audit-ui-copy.mjs`
   - `node scripts/run-tests.mjs tests/soft-workbench-refinement.test.ts tests/ui-baseline.test.ts tests/ui-resources.test.ts`
3. **Feed Owner 非浏览器测试**：
   - `node scripts/run-tests.mjs tests/feed-native-plugin.test.ts tests/feed-capture-scenes.test.ts tests/feed-out-rules.test.ts tests/feed-inbox-scene-runtime.test.ts tests/feed-contract.test.ts`
4. **Feed 浏览器 E2E 测试（含本次新增「删规则 → 醒目提示 → 点选重挂」真页回归）**：
   - `node scripts/run-tests.mjs tests/feed-capture.e2e.test.ts`
   - 建议同时复跑：`tests/feed-feedback.e2e.test.ts`、`tests/feed-source-menu-refresh.e2e.test.ts`、`tests/product-interaction.e2e.test.ts`
5. **需截图目视复核的页面（隔离 Home，浅色 + 深色，zh / en / ja，1440px 桌面 + 390px 窄屏）**：
   - **Feed › 某来源 › 捕捉规则面板**（`/projects/<id>/?openPlugin=feed&feedRule=<rule_id>` 或从 Feed 选来源点「捕捉规则」标签）：
     1. 绑定判断规则被删后的默认态（琥珀柔底卡片、告警图标 + `mw-status--attention` 提示文案、上一行隐藏「使用判断规则」、「重新选规则」按钮，390px 下按钮换行不横向溢出）；
     2. 点击「重新选规则」后的就地展开态（下拉选替代规则、「取消」与「改用这条」按钮；以及无可用替代规则时的空提示与禁用按钮态）；
     3. 点击「改用这条」保存刷新后的恢复态（琥珀底消退、状态回到「已启用」、重选入口收起、Toast 提示出现）。

---

## 5. 存疑与需要统筹/用户定的问题

1. **PR #2622 正文与交接段同步**：PR #2622 正文「交接」「没做」仍停留在 `47c87906de`，建议统筹在提交合并本次改动后一并更新 PR 正文，将「Feed 规则行重选」「#2609 skills 说法与 `BL-idle-draft-view-still-kept` 结清」从「没做」移入「做完」，并核对 `113.md:323` 的登记项状态。
2. **「改用这条」主按钮与下方「保存并启用」同屏并存**：本分支既有提交 `634c88d3f7` 将行内展开表单的「改用这条」定为 `mw-btn--primary`（墨蓝实底），当行内重选表单展开时，页面下方 `.feed-rule-composer` 的「保存并启用」同样是 `mw-btn--primary`。本次未推翻 `634c88d3f7` 的决定，请统筹在看截图时确认是否按现样保留（行内展开即当前决策焦点），或改回 `mw-btn--secondary`。
