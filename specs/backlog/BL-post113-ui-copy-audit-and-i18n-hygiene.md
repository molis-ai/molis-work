# BL-post113-ui-copy-audit-and-i18n-hygiene

分组：9. 平台小项与工程流程 / 翻译与界面用词

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-post113-ui-copy-audit-and-i18n-hygiene | 清零 `node scripts/audit-ui-copy.mjs --strict` 现网 10 项告警（6 条规则）、统一 `en.json` 中残留的 `round`→`turn` 英文措辞（10 处对话轮次文案），并排查清理 `scripts/gates/translations.mjs` 报出的 2,957 个静态未引用词条键；在**第 113 批收口完成后集中优化波**统一收口并评估接入 CI | 2026-12-06 仓库健康审计（`origin/main` `e9b78216aa` 复测）；`scripts/audit-ui-copy.mjs`、`scripts/gates/translations.mjs` | 已知缺口 | `audit-ui-copy.mjs --strict` 当前仅按需执行、未接 CI；大面积词条修辞与未引用键清理涉及多包语言资源与动态键核对，留待第 113 批收口后集中优化波统一处理 | 第 113 批收口完成后（将 `audit-ui-copy --strict` 接入 CI 属于门禁变更，改动门禁/CI 需先经用户确认） | 中 | D／工作台语言与文案维护人（执行会话待分配） |

## 现网基线与优化要点（`origin/main` `e9b78216aa`）

- **`node scripts/audit-ui-copy.mjs --strict` 实测（exit 1，共 10 项 / 6 条规则）**：
  1. `src.hardcoded-html-lang-zh`（1）：`modules/local-collab/public/continuity.html:2` 写死 `<html lang="zh-CN">`。
  2. `src.bare-to-locale-string`（1）：`modules/local-collab/public/client.js:12` 写死 `toLocaleTimeString('zh-CN', ...)`。
  3. `zh.arch-jargon`（3）：`apps/workbench/resources/locales/zh.json`（`common.plugin-refresh.unsubscribed-trigger` 外露 `events.subscribes`／`HOST_EVENT_TYPES`）、`plugins/native/images/locales/zh.json`（`images.cap.connections-list.description`、`images.cap.jobs-list.description` 外露「游标分页」／「游标」）。
  4. `zh.beginner-jargon`（1）：`apps/workbench/resources/locales/zh.json`（`common.plugin-manifest.unknown-agent-field` 外露「Agent」）。
  5. `zh.bureaucratic-tone`（3）：`apps/workbench/resources/locales/zh.json`（`workbench.account.no-operations-recorded`、`workbench.settings-memory.resume-unfinished`）、`plugins/native/lingguang/locales/zh.json`（`lingguang.cap.list.description`）。
  6. `en.title-case-cta`（1）：`apps/workbench/resources/locales/en.json`（`workbench.native-tray.open-logs`: `"Open Log Folder"` 改 Sentence case）。
- **英文 `round` → `turn` 用词核查**：`apps/workbench/resources/locales/en.json` 值中仍含 11 处 `round`/`rounds`（扣除 1 处面试轮次标本 `workbench.navigation-specimens.second-interview-round-notes`，余 10 处为会话／任务轮次文案，如 `workbench.authorization.session-end`、`workbench.context-onboarding.round-n`、`workbench.kit.tool-description.{board-read,board-report,list-mcp-resources,read-mcp-resource}`、`workbench.subtask-conversation.{round-ended,phase.completed}`、`workbench.settings-work-records.cause-image-refs`、`workbench.agent-review.bad-remember`）。
- **未引用词条键清理（`translations.mjs` `scanTree()` 实测）**：全仓 222 个语言包共 20,523 个键，静态未引用键（`dead`）**2,957** 个（另存在 384 处动态键拼接调用，删前须逐前缀交叉核对）。主要集中前缀：`workbench.*`（1,673）、`common.*`（287）、`coding.*`（202）、`work-brief.*`（131）、`risk.*`（130）、`planning-methods.*`（113）、`shelf.*`（106）、`goals.*`（40）。
- **关联已有条目（不重复建设）**：共用词典键归属已随 [#2952](https://github.com/molis-ai/molis-work/pull/2952) 核销；其余硬编码日期／导出 `lang` 残余见 [BL-b16-language-hardcoding-residual](BL-b16-language-hardcoding-residual.md)。
- **CI 接入评估**：上述 10 项清零后，评估是否将 `node scripts/audit-ui-copy.mjs --strict` 纳入 `.github/workflows/ci.yml`（**改动门禁/CI 需先经用户确认**）。
