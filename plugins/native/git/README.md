# @molis-ai/molis-work-plugin-git

Shows what is in the working tree and publishes each change as a comparable
change set.

Since batch 109-2 (D6=B) Git owns the workspace Git service the Host used to keep: the repository read every caller shares
(`git.inspect@1`), staging and the other operations, and the parallel writers' worktrees and integration Coding asks for
(`git.writers.*@1`, plugin audience only). It never starts a process itself: every `git` and `gh` run goes through the platform's
restricted executor (`services.vcs`, Manifest `vcs` and `vcs:run`), and every write happens only inside the execution of a review a
person approved (`services.reviews.prepare`, kinds `git-index`, `git-operation`, `git-worktree`, `git-integration`). The parse of
porcelain v1 is Git's own `src/porcelain.ts`, so renames, every conflict letter pair, and awkward paths are testable without a
repository — which is exactly where a hand-rolled split goes wrong.

A folder that is not a repository (or where the executor does not run, such as `outputs/personal`) answers calmly "not a repository",
never an error.


The folders come from the [current-project settings protocol](../../../docs/platform/PROJECT-SETTINGS.md): Git reads them through `projects.directories.get` (declared in `capabilities.consumes`), each folder read-only or read-write, and exactly one of them the project's default working directory (always read-write). The page keeps which folder it shows and names it; with none named, Git works in the default working directory. Reads work in any of the project's folders, but a write (stage, commit, branch, push, pull request and the other operations) is refused in a read-only folder (`projects.directory_read_only`); beside the refusal the page offers 「改成可读写」, which asks the Host through `workspaces.setReadWrite(workspaceId)` and is confirmed in the Host's own dialog. The platform's `VcsDirectoryPort.workspace(...)` answers `{ path, writable }`. The project's default location (`outputs/<project_id>`) is created the first time something is written or run in it: until then reads answer empty and stage and commit answer `git.not_a_repository`. The project keeps no browsing choice. Manage the folders in Project Settings → Folders.

## 开发要求

- 负责：工作树变更与提交草稿；仓库读取（`git.inspect@1`）、暂存与提交等经人审查的操作、并行写入者的独立工作树与成果整合（`git.writers.*@1`）；操作记录存在自己的私有存储。
- 不负责：自己起进程（只经平台 `services.vcs`）、批准操作（平台审查队列）、渲染比较（Diff）。
- 公开入口：`@molis-ai/molis-work-plugin-git`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/plugin`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（动作声明与路由绑定、错误码、页面部件和 `messageOf`）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 插件不自己起进程：`git`、`gh` 只经平台受限执行服务（S-git-plugin-command-scope）；写入只在人批准的审查执行里，经 `publishIndex`、`writeReviewedFiles`、`allocate`。
  - 来源会话与轮次由平台核对，Git 不读别人的会话：平台答 `vcs.source_foreign`、`vcs.source_missing`、`vcs.source_unsettled`，Git 换成自己的 `git.writer.session_foreign`、`git.writer.source_missing`、`git.writer.unsettled`（`writerSourceRefusal`），句子在 Git 的语言文件里。
  - 审查卡片与答复的句子只存键（`gitText`）；当下说的句子用 `gitSays`，没有语言时答键本身，由页面按键画。平台的审查列表用发起这次审查的那份安装正在运行的语言文件画 Git 的卡片（`agent-review-http.ts` 的 `pluginWords`）。
  - 109-2 接过来的七项动作的输入 schema 写成字面量，处理器的输入类型由 `InferActionInput` 读出，不再手写。
  - 页面重新读取由插件自己调 `services.ui.invalidate()`，只在事件回调和宿主的操作回执监听里调；监听在 `stop` 一开始就清掉（BL-411）。
- 前端目录子树通过 Host 注入的 `mountPluginClient` 管理请求与监听；隐藏取消查询，重新进入读当前状态；已派出的写入不随切页重试。嵌入与独立页面共用此契约。
- 页面的客户端是 `src/browser/` 下的 TypeScript。`tsconfig.browser.json` 做类型检查，构建时 esbuild 从 `src/browser/factory.ts` 打包，由 banner/footer 包成 `(host, git) => { … return git }` 并压缩，再经 `scripts/client-module.mjs` 写成默认导出脚本字符串的 `dist/git-client-bundle.js`；`src/client.ts` import 它（不读文件：Git 不许引入 `node:fs`、`node:module`，Git、Coding、Diff 不许引入 `node:child_process`，第 109-2 批 `pnpm boundary:check` 的 `plugin-builtin-import`），页面使用工作台提供的 `t` 和 `format`。页面状态在一个 `GitPage` 对象里（`page.ts`），改动列表、结果历史、diff、源码控制块（分支、提交、推送、PR）和冲突编辑各是一个部件。请求只在 `request.ts` 经工作台的 `molisWorkRequest` 发。Git 自己的页面走 `host.pluginRoute`，Coding 的面板里（Coding 交来 `openResult`、`closeResult`）同样的事改问 Git 的页面动作，读 Diff 画好的比较也是页面动作。`mount.ts` 管 Git 在自己页面还是在 Coding 的面板里，评审列表用宿主的 `host.reviews`。`tests/git-client-bundle.test.ts`（RAC-167、RAC-168）钉住。Git 的包是它自己的 `/assets/molis-work-plugins/git.js`，Coding 的页面在挂载前把它装在自己旁边（登记的 `clientUses`）。
- 改动后必跑：`node scripts/run-tests.mjs tests/git-plugin.test.ts tests/git-porcelain.test.ts tests/git-host-actions.test.ts tests/workspace-git-read.test.ts tests/workspace-git-index.test.ts tests/git-operations.test.ts tests/git-operation-review.test.ts tests/git-worktrees.test.ts tests/git-writer-integration.test.ts tests/git-product-http.test.ts tests/git-client-bundle.test.ts tests/diff-git-english-sentences.test.ts tests/companion-client-lifecycle.e2e.test.ts tests/writer-integration-host.test.ts tests/security-invariants-review-kinds.test.ts tests/default-output-first-use.test.ts`
- 相关手册：[skills/molis-plugin-dev/elements.md](../../../skills/molis-plugin-dev/elements.md)、[docs/horizontal/agent-host.md](../../../docs/horizontal/agent-host.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

Git 在 Manifest 订阅宿主事件 `host.review.settled@1`：Git 发起、人批准的操作（`review:git-index`、`review:git-operation`）执行完、结果定下后，宿主只发给 Git 这个安装（S-54）；Git 在 `onEvent` 里发布 v1 `operation-updated` 并刷新自身视图，Files 消费同一通知。工作树与整合审查（`git-worktree`、`git-integration`）也由 Git 发起，Coding 经 `git.writers.*` 动作请 Git 办，整合结果经 `git.writers.integration.results@1` 读；Git 另外订阅广播的 `host.workspace.changed@1`，本项目里任何插件发起、人批准的工作区操作执行完（不论结果）都重读页面，但不为它发 `operation-updated`（BL-379）。失败/未知不冒充成功，读取历史和恢复出来的审查不产生事件；宿主事件不落库、不重投，停着的安装就收不到。变化通知经过宿主的统一刷新通道：事件处理对本插件唯一的 `changes` 视图发默认失效（Git 没有目录的主体读取，点名目录也会被宿主当整页处理，所以不点名），页面经 `host.onRefresh` 重读正在显示的目录，正在交互（读差异、准备审查）时等交互结束再读。页面（含 Coding 里借用的面板）每次重新可见都自己重读一次，所以 `changes` 视图不另声明 `refresh`。打开的差异始终使用捕获时的固定版本。

`git.state` 的文件列表、`git.operations` 和 `git.results` 接受 `cursor`、`page_size`，返回 `items`、`next_cursor` 和目录身份，末页的 `next_cursor` 为 `null`；游标是最后一行的稳定排序键，不是行号。Git 状态另附各组文件总数（`view.counts`），同一路径在暂存区和工作树各有一个位置。操作与归档历史按请求时间和审查 ID 倒序，分别可按 `operation_id`、`review_id` 查找单条记录。页面刷新时至少重读已展示的行数。

Git 的借用客户端 `clientUses` 返回 `offerCommitDraft(workspaceId, message): Promise<"applied" | "suggested">`。它核对原目录仍存在并等待实际草稿保存；有手写说明时保留原文，把建议留给显式采用。Coding 不再约定 storage 键。编辑内容通过当前安装/项目的 `host.drafts` 保存，按目录及冲突完整相对路径区分，独立 Git 与 Coding 内嵌各使用自己的宿主命名空间。审查的 operation_id 与提交快照随草稿保存，成功清理只认 Host operation 的实际成功和同一内容，未知/拒绝/失败不丢编辑。输入直接交平台排序；不另设 debounce 或私写队列。

差异、冲突编辑、操作审查与历史共用主结果区，由 `browser/result-selection.ts` 的当前选择管理显示。目录刷新保留选择，迟到读取及回执归原选择。普通结果隐藏后返回目录，用户仍可重开固定差异或草稿。同一挂载短暂隐藏时保留已受理审查的位置，重新可见后由 Host 重新读取原审查。返回、换工作区或释放挂载会结束该选择。暂存准备区分 ready/waiting/review，未知回执显式重试沿用原 operation_id，已知审查的展示失败只重读。历史保存按原 workspace/reviewId 结算。真实 Git 与 Coding 入口验收见 `tests/git-edit-drafts.e2e.test.ts`（QEA-77/78）与 `tests/plugin-page-reviews.e2e.test.ts`（QEA-133）。
