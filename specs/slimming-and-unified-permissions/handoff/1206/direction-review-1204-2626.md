# 方向审阅 · #2626（B2，`claude/b2-drafts-group1` @ `16185fe70b`）· 12-04（要点版）

**结论：方向对，但有必须改的（2 条）。** 平台代码一行没动，没有插件名单，也没有新增运行期拦截、确认、冷却、兼容或迁移。`data-draft-kept` 由字段的主人标、存失败就摘，沿用的是现行约定（`docs/platform/PLUGIN-DEVELOPMENT.md:94`、plugin-sdk page-drafts）。dataset 筛选框改 `type="search"` 也符合文档写法。

## 必须改的

1. **「停手 400ms 才存」的编辑区直接标了 kept，却没接 `draft-flush`**
   - 现在：`plugins/native/dataset/src/ui.ts:87,95`、`plugins/native/ppt/src/ui.ts:120`、`plugins/native/lingguang/src/ui.ts:109` 在模板里静态写 `data-draft-kept`，只在存失败时摘掉（dataset `browser/status.ts:29`、ppt `browser/status.ts:26`、lingguang `browser/editor.ts:69`）。三个插件里都没有 `molis-work:draft-flush` 监听（已 grep 核实）。
   - 为什么偏：§5.9 第 93 条「存不下来的输入先让本人确认，不得静默丢掉」；文档只允许「每次输入就已存下」的字段标 kept，防抖保存的字段要接 flush。现在敲完字 400ms 内切语言，平台以为已经存好，整页重载后最后几个字就丢了，而且不问。
   - 长期形状：页面监听 `draft-flush`，清掉定时器后立即保存，并把保存交给 `event.detail.waitUntil(...)`；kept 跟着保存状态走（「有未存改动」或「存失败」都摘）。三个插件的保存形状一样，应在 SDK（B1 的 formDraft / DraftStore 那一侧）给一个通用小件，别各抄一份。
2. **分支里混进了 Schedule 的产品改动**：提交 `ce5b876865`（「错过 7 天的一次性提醒标已跳过、可重新定时」）和一次 merge，涉及 `plugins/native/schedule/*`、三语各 9 条词条和 `tests/schedule-*`，标题和正文都没提。这是新的产品行为，不属于第 93 条，要么拆成自己的 PR，要么在正文写明并列由拒变放或行为变化。**待核实**它是不是另有 PR（分支名 `claude/b2-schedule-keep-skipped`）。

## 建议改的

- 第 93 条这一组没有新测试：「存失败摘 kept」「有未存改动不算 kept」「切语言前 flush」都该有用例，并进现有 owner 测试文件（参考 `tests/language-switch-reload.e2e.test.ts`），不另开小文件。
- dataset 同时用 `data-dataset-kept` 和 `data-draft-kept` 两个标记，靠 `paintStatus` 同步；**待核实**所有设置 `saveError` 的地方都会触发重画。

## 看不清、需要写手说明的

- 正文写「基于旧 main、未合 main、未跑测试」，入队前必须先合 main 并跑定向测试。
- 用 formDraft 的乙类（提示框、CSV 框、版本说明、对话输入框、schedule 新建表单）按交接要等 B1 合入后再做；正文要写清楚，别让人以为第一组已全部做完。

（本文件由 Sonnet 子代理初读、方向审阅抽查核实了第 1、2 条。）
