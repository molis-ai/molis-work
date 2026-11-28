# @molis-ai/molis-work-plugin-git

Shows what is in the working tree and publishes each change as a comparable
change set.

This Plugin never runs `git`. The Host runs it; the parse of porcelain v1 is the
plugin SDK's `parsePorcelainStatus`, the same one the Host's workspace Git service
reads with, so renames, every conflict letter pair, and awkward paths are testable
without a repository — which is exactly where a hand-rolled split goes wrong.

Taking a Coding Run's changes into the workspace does not go through Git: a Run
in the main workspace writes each file only after a person reviews that write,
and a parallel writer's result comes back through Coding's integration review
(`review:git-integration`).


The folders come from the [current-project settings protocol](../../../docs/platform/PROJECT-SETTINGS.md): Git reads them through `projects.directories.get` (declared in `capabilities.consumes`), each folder an input (read-only) or the project's one output. The page keeps which folder it shows and names it; with none named, Git works in the output. Reads work in any of the project's folders, but a write (stage, commit and the other operations) is refused in a folder that is only an input (`projects.directory_input_only`), and the page offers to set that folder as the output. The default output directory is created the first time something is written or run in it: until then reads answer empty and stage and commit answer `workspace_git.not_a_repository`. The project keeps no browsing choice. Manage the folders in Project Settings → Inputs and output.

## 开发要求

- 负责：工作树变更与提交草稿。
- 不负责：运行 git、批准操作、渲染比较。
- 公开入口：`@molis-ai/molis-work-plugin-git`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（动作声明与路由绑定、`parsePorcelainStatus`、错误码、页面部件和 `messageOf`）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 插件从不运行 `git`；写操作经 Host 与审查。
  - 页面重新读取由插件自己调 `services.ui.invalidate()`，只在事件回调和宿主的操作回执监听里调；监听在 `stop` 一开始就清掉（BL-411）。
- 前端目录子树通过 Host 注入的 `mountPluginClient` 管理请求与监听；隐藏取消查询，重新进入读当前状态；已派出的写入不随切页重试。嵌入与独立页面共用此契约。
- 页面的客户端是 `src/browser/` 下的 TypeScript。`tsconfig.browser.json` 做类型检查，构建时 esbuild 从 `src/browser/factory.ts` 打包，由 banner/footer 包成 `(host, git) => { … return git }` 并压缩，再经 `scripts/client-module.mjs` 写成默认导出脚本字符串的 `dist/git-client-bundle.js`；`src/client.ts` import 它（不读文件：Git 不许引入 `node:fs`、`node:module`，Git、Coding、Diff 不许引入 `node:child_process`，第 109-2 批 `pnpm boundary:check` 的 `plugin-builtin-import`），页面使用工作台提供的 `t` 和 `format`。页面状态在一个 `GitPage` 对象里（`page.ts`），改动列表、结果历史、diff、源码控制块（分支、提交、推送、PR）和冲突编辑各是一个部件。请求只在 `request.ts` 经工作台的 `molisWorkRequest` 发。Git 自己的页面走 `host.pluginRoute`，Coding 的面板里（Coding 交来 `openResult`、`closeResult`）同样的事改问 Git 的页面动作，读 Diff 画好的比较也是页面动作。`mount.ts` 管 Git 在自己页面还是在 Coding 的面板里，评审列表用宿主的 `host.reviews`。`tests/git-client-bundle.test.ts`（RAC-167、RAC-168）钉住。Git 的包是它自己的 `/assets/molis-work-plugins/git.js`，Coding 的页面在挂载前把它装在自己旁边（登记的 `clientUses`）。
- 改动后必跑：`node scripts/run-tests.mjs tests/git-plugin.test.ts tests/git-porcelain.test.ts tests/git-operations.test.ts tests/git-operation-review.test.ts tests/git-worktrees.test.ts tests/git-writer-integration.test.ts tests/git-product-http.test.ts tests/git-client-bundle.test.ts tests/diff-git-english-sentences.test.ts tests/companion-client-lifecycle.e2e.test.ts`
- 相关手册：[skills/molis-plugin-dev/elements.md](../../../skills/molis-plugin-dev/elements.md)、[docs/horizontal/agent-host.md](../../../docs/horizontal/agent-host.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

Git 在 Manifest 订阅宿主事件 `host.review.settled@1`：Git 发起、人批准的操作（`review:git-index`、`review:git-operation`）执行完、结果定下后，宿主只发给 Git 这个安装（S-54）；Git 在 `onEvent` 里发布 v1 `operation-updated` 并刷新自身视图，Files 消费同一通知。Coding 发起的工作树与整合审查只发给 Coding，不经 Git；Git 另外订阅广播的 `host.workspace.changed@1`，本项目里任何插件发起、人批准的工作区操作执行完（不论结果）都重读页面，但不为它发 `operation-updated`（BL-379）。失败/未知不冒充成功，读取历史和恢复出来的审查不产生事件；宿主事件不落库、不重投，停着的安装就收不到。客户端可见时跟随 Host revision 重新读取状态，固定差异保持原版本。

Git 的借用客户端 `clientUses` 返回 `offerCommitDraft(workspaceId, message): Promise<"applied" | "suggested">`。它核对原目录仍存在并等待实际草稿保存；有手写说明时保留原文，把建议留给显式采用。Coding 不再约定 storage 键。编辑内容通过当前安装/项目的 `host.drafts` 保存，按目录及冲突完整相对路径区分，独立 Git 与 Coding 内嵌各使用自己的宿主命名空间。审查的 operation_id 与提交快照随草稿保存，成功清理只认 Host operation 的实际成功和同一内容，未知/拒绝/失败不丢编辑。输入直接交平台排序；不另设 debounce 或私写队列。

差异、冲突编辑、操作审查与历史共用主结果区，由 `browser/result-selection.ts` 的当前选择管理显示。目录刷新保留选择，迟到读取及回执归原选择。普通结果隐藏后返回目录，用户仍可重开固定差异或草稿。同一挂载短暂隐藏时保留已受理审查的位置，重新可见后由 Host 重新读取原审查。返回、换工作区或释放挂载会结束该选择。暂存准备区分 ready/waiting/review，未知回执显式重试沿用原 operation_id，已知审查的展示失败只重读。历史保存按原 workspace/reviewId 结算。真实 Git 与 Coding 入口验收见 `tests/git-edit-drafts.e2e.test.ts`（QEA-77/78）与 `tests/plugin-page-reviews.e2e.test.ts`（QEA-133）。
