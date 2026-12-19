# @molis-ai/molis-work-plugin-diff

One comparison surface for three interchangeable kinds of input: two snapshots
captured in Files, a change set a Coding Run prepared, and a change already in
the Git working tree.

Open materials keeps the comparison in place and opens Files in the side
panel. Pin a version there to update the comparison.

The change-set process-item type (`diff.changeset.v1`) is defined around this
consumer rather than by any producer. Producers conform to what a comparison needs, which is what keeps one
surface able to render all of them instead of growing a branch per upstream.

Coding's fixed text-review records preserve both original sides and
use the same bounded text comparison as file snapshots. Repeated edits to one
path are addressed by their original change index. These are saved proposals
with execution receipts, not a claim about the current working tree; command
and external effects are outside this text-review coverage.

The production default binding delivers Coding's selected `changeset` output
to Diff without changing the user's selected input group. An exact change-set
reference can also be opened independently of the live input group. Coding's
embedded reader adds feedback anchors only after saving a fixed version; no
feedback action authorizes or applies an edit.

Diff's workbench file buttons carry the original change index, including
separate occurrences of the same path. The existing state action reads that
index from the fixed Coding input; refresh and hiding/reopening the surface
retain the selection, and late responses cannot replace a newer choice. The
file list remains available when the chosen file has no text rows. Coding's
embedded reader keeps its own selector rather than rendering duplicate buttons.

The `browse` and `comparison` views declare `refresh: { revalidate_on_visible: true }`: the page reads once when first shown,
and the Host's refresh notice (`host.onRefresh`) brings every later showing and every input that becomes ready or
unavailable (Diff invalidates both views from `onUpstreamReady` / `onUpstreamUnavailable`). Each reread keeps the chosen
file index; the view lifetime and the notice's signal stop a stale read before it touches the page.


## 开发要求

- 负责：对快照、准备好的变更与 Git 变更的统一比较界面。
- 不负责：产生变更集、读文件、应用变更。
- 公开入口：`@molis-ai/molis-work-plugin-diff`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 页面只登记 `UiPageContribution.descriptor` 和模块地址 `new URL("./client.mjs", import.meta.url)`。构建时 `tsconfig.browser.json` 检查页面类型，esbuild 将 [入口](src/browser/factory.ts) 打成 `dist/client.mjs`。浏览器在 `host.root` 上挂载工具栏、读取状态和比较区，用自己的 `host.pluginRoute` 请求 `/state`。界面词典覆盖 [中文](locales/zh.json)、[英文](locales/en.json)和[日文](locales/ja.json)。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（逐行比较 `compareTexts` 等从 SDK 取，Diff 不再转出它们；比较视图的模型与画法 `compareChange`、`renderDiff` 从 SDK 的 `/diff-view` 取，2026-10-23 从 Diff 搬过去，Diff 不再导出它们）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 三类输入按 `input_groups` 互换，只有选中的一组生效。
  - 三类输入都可读取过程项或成果库里明确选定的固定版本；读取仍遵守 Manifest 消费类型与当前授权，固定输入失效时不改读最新版本。回归见 [plugin-fixed-input-sdk.test.ts](../../../tests/plugin-fixed-input-sdk.test.ts)。
  - 比较的是固定版本（带执行回执），不是对当前工作树的断言；反馈锚点只在保存固定版本后添加。
  - `diff.state` 只返回 `{ view }`。页面和消费插件可从可选的 `view.display` 读取带所属插件的文字引用，用于提示、恢复建议和改名或权限变化。模型、工作流和 MCP 只拿原始比较事实。见 [比较数据与浏览器显示测试](../../../tests/companion-state-html.test.ts)。
  - 三类输入转换为通用的两份文本交给 SDK 比较。[浏览器绘制](src/browser/comparison.ts)用页面当前语言解析引用，再把比较结果和 [DIFF_LABELS](src/labels.ts) 交给 SDK 的 `renderDiff`。路径和文件内容按原值转义。见 [固定版本和刷新实测](../../../tests/diff-comparison.e2e.test.ts)。
- 改动后必跑：`node scripts/run-tests.mjs tests/diff-plugin.test.ts tests/workspace-plugin-graph.test.ts tests/companion-actions.test.ts tests/companion-state-html.test.ts tests/git-product-http.test.ts tests/coding-changeset-http.test.ts tests/coding-companion-inputs.test.ts tests/diff-patch.test.ts tests/diff-git-english-sentences.test.ts tests/plugin-sdk-subpaths.test.ts tests/coding-companion-http.test.ts tests/coding-companion-stages.test.ts tests/diff-comparison.e2e.test.ts tests/security-invariants-plugin-installations.test.ts`
- 相关手册：[skills/molis-plugin-dev/elements.md](../../../skills/molis-plugin-dev/elements.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
