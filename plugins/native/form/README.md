# Forms 问卷入口

个人空间同步以整份问卷为冲突单元，保留稳定题号、答卷和提交时的题目快照与请求编号。两端同时修改时，问卷的两份改动分开保留。固定版本由平台另存和同步。大内容走[同步协议的公共分片](../../../specs/personal-cloud-sync/plugin-replication.md)，元数据上限只约束 D1 记录。回归见 `tests/plugin-aggregate-replication.test.ts`。

本机问卷：建题、预览填写、看结果。数据在每个分区自己的 `libraries/<plugin_uuid>.db`，由宿主的按分区装配（`apps/local-host/src/partition-plugin-host.ts`）在每个启用它的分区（个人空间与项目）各起一个实例。

包名：`@molis-ai/molis-work-plugin-form`。

插件在 `src/actions.ts` 声明列表、读取、新建、编辑、删除、本地加题、AI 生成题目、开始收集、停止收集、提交与导入答卷、读取与导出结果、导出填写页、存成成果等能力。插件经 Plugin Runtime 运行，每个项目一个实例（`src/plugin.ts` 的 `createFormPlugin`，宿主在 `apps/local-host/src/project-plugins.ts` 的监督器条目里启动它，问卷库是条目声明的 `form` 库）；页面走 Manifest 声明的路由（项目下的 `/api/plugins/<plugin_uuid>/forms…`，每条只把请求转成同名动作，带内容的路由读到 1 MB），MCP 只经授权的动作工具，项目、调用者及权限由 Host 注入。

列表、编辑、预览、填写和结果由同一个隔离框中的 `dist/client.mjs` 绘制。esbuild 从 `src/browser/factory.ts` 打包，`tsconfig.browser.json` 检查类型。导出供离线填写的独立文件仍自带题目和答题控件。页面状态在一个 `FormPage` 对象里（`page.ts`），按钮是 `commands.ts` 里按顺序匹配的命令表；请求只经工作台的 `molisWorkRequest`（`request.ts`）。客户端宿主从公共 `UiPluginClientHost` 取实际使用的能力，插件路由由 `host.pluginRoute` 按 Manifest 身份与当前项目提供；请求的全局声明通过 Plugin SDK 的类型导入取得。

界面文字用 `form.*` 稳定键，在 Manifest 的 `ui.locales` 声明 [中文](locales/zh.json)、[英文](locales/en.json)和[日文](locales/ja.json)词包，服务端和浏览器共用。`tests/plugin-client-bundles.test.ts` 核对实际调用与词包。

问卷的两条模型入口从登记表读取指令。`form.draft-questions` 按宿主回复语言拟题。`PromptCall.data` 保留原始要求、本人所选的编号和手填补充，超出窗口时由宿主按需提供全文。模型之前生成的追问和选中项的标签是 `form-clarification` 资料，与回答按顺序对应，只用于理解选择。`form.receive-questions` 保持交接原文的语言，把工作流标题和正文作为 `form-handoff` 资料。两种资料都通过 `materials` 由运行时加围栏，长资料传来源和 `material_id`，同次调用的 `text_materials` 提供围栏内的全文。

同一操作人在同一项目并发交接同一份内容时，只有前一次没拿到回答，等待者才会发起模型请求。拿到回答后保存失败，Form 在本次插件运行期间保留原回答和复核句柄。相同交接重试时，先复核操作人、模型连接和写入资格，再只重试保存。保存成功后释放句柄，后续按 `request_id` 读取同一份问卷。

结构异常时，交接将原文放在草稿说明里，返回的 `form.invalid` 带有 `draft_id`。补上题目后可以继续交接。直接起草则把原文作为一道可编辑的文本题，同时返回 `raw_reply`。两条路径都保留 `json_invalid`，遇到截断还会标记 `truncated`。

“按题目加题”只做本地追加；“AI 生成题目”（`form.questions.draft`）显式使用系统文字模型和连接，另需 `model:invoke`：要求说得不够时先返回 `needs_input` 和几道选择题。宿主补齐题目和说明的展示数据，问卷在自己的浏览器框里用 SDK 的 `renderInteractionQuestion` 显示追问卡。回答按问过的题检查后再拟题；回答后模型若再追问，照常显示，前面的回答一并带上；模型按调用带的结构（`FORM_DRAFT_REPLY_SCHEMA`）交回结果，插件不解析自由文本；拟出的题能用的照收，选择题不到两个选项的按文本题保留、缺标题的用「问题 n」待补，整批不丢；答案不合结构时原文整段作为一道文本题保留待改；问过的题只在当前插件进程里保留，最长一天。临时保存失败后，本人在同一项目、同一张卡原样重试时，先通过 `result.retry.recheck()` 复核当前插件实例、操作人、项目和模型连接，再按当前权限把已经生成的题目追加一次。改选答案会放弃旧结果，重新生成。换操作人或修改原始要求无法沿用这张卡。保存、换答案、拒绝或卡过期后释放复核方法。若宿主因模型或连接变更拒绝提交（PG-047，`actions.configuration_changed`），保留卡片、本人输入和拒绝原因。重交这张卡不会写入题目，也不会再次调用模型。需要重新生成时，由本人显式发起。缺模型禁用 AI，保留本地操作。等待生成时可以继续编辑问卷。生成的题目会追加到最新问卷的末尾，保留你在这期间的修改。如果问卷已删除、调用已取消或连接授权已撤销，本次不会追加题目。

追问卡使用 Manifest 声明的 `interaction` 样式。默认标题、提交说明以及模型连接变化提示取页面语言包，已选答案在深色和浅色下都有勾选。模型写的理由、问题和选项仍保留原文。交接给其他动作的结果不附加页面词条。`tests/form-draft-binding.test.ts` 用本地端点核对连接变更与重复提交，`tests/form-actions.e2e.test.ts` 验证本人能看到拒绝提示、保留选择并主动重开。

“开始收集答卷”（`form.publish`）只改变本机收集状态，保留稳定的 `share_id`，不生成外网链接。

## 固定与跨分区发布

Manifest 的 `push.kinds` 声明 `form`。`form.promote` 和 `form.artifacts.pin` 通过 `services.fixedVersions.fix` 保存题目，返回 `artifact.version_uuid`。`promote` 另返回显示用的 `ordinal`。目录和单项读取从平台取得最新固定版号。固定不改变原问卷的编辑版本、更新时间和收集状态。只增减答卷或改变收集状态时，再次固定复用最新未撤回的一版。移动问卷连同答卷和固定版本，版号接续。

`formContent` 只保留标题、说明以及依次排列的题目和选项，排除来源、题号、选项编号、收集状态、分享标识和答卷。`readFixedForm` 核对一整份可读内容，供预览、比较和另存使用。另存从平台读取固定版本，`FormStore.copyDraft` 在一次事务里生成新问卷、题号和选项编号，保存请求回执。副本是空答卷的独立草稿。重试返回原副本，保留后续编辑。相同请求换用另一版本会报 `form.request_conflict`。

只有收集中（`published`）的问卷接受提交和答卷文件导入：草稿和已停止收集（`closed`）的问卷只收本人的试填和本人导入的答卷文件，助理、MCP、流程、插件的提交与导入被拒绝，规则见下面的不变量。

页面保存（`form.update`）携带读取版本。仅改标题或说明时省略题目。改题时按所见顺序提交，没改的题只传编号。保存时保留其他人新加的题目，同一道题两边都改过时保留两份。发布、停止收集和删除作用于当前问卷。答卷按提交那一刻的题目保存。新答卷在原数据行保留提交时的题目，旧答卷没有快照时明确说明并保留原题号和答案。同次提交使用稳定 `request_id`，响应丢失后重试不重复保存；同一个 `request_id` 带来的答案和已存答卷（按当时的题目快照）对不上时拒绝。

验证与系统剩余范围见 [动作体系迁移记录](../../../specs/action-architecture/migration.md)。插件作者接入见 [Plugin 开发 · 对外 MCP](../../../docs/platform/PLUGIN-DEVELOPMENT.md#the-molis-work-mcp-server)。

- Contract: `@molis-ai/molis-work-contracts/platform/plugin`
- Migration: `goal-reorg-f2`

问卷目录 `form.list` 和答卷 `form.results` 接受 `cursor`、`page_size`，返回 `items`、`next_cursor`，默认每页 50 项。两处均可点「显示更多」。答卷首页的逐题统计涵盖全部答卷，CSV 导出也涵盖全部答卷。问卷修改刷新目录与搜索，提交或导入答卷仅刷新所属问卷，切回页面保留展开深度。

## 开发要求

- 负责：问卷目录、题目、预览填写与结果。
- 不负责：Goal 与 Artifact 事实、模型提供方、托管收集服务。
- 公开入口：`@molis-ai/molis-work-plugin-form`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；插件协议 `@molis-ai/molis-work-contracts/platform/plugin`，数据合同 `@molis-ai/molis-work-plugin-form/contract`（`src/contract.ts`）。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（`defineErrorCodes`，错误码都是 `form.<原因>`，状态由错误种类决定，Form 不自带状态表）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 标题、说明、题数、题目与每题回答都不设长度或条数上限；一次请求只受路由的请求体上限（`FORM_BODY_BYTES`）约束，超过时整次拒绝（`actions.input_too_large`，界面按通用的「太大」提示显示），不截断。两种页面的题名、必填状态和选项组都有可访问关联。
  - 缺模型时禁用 AI，保留本地操作。
  - 整页保存带读取版本，冲突保留输入；重新读取前确认丢弃。其余写入落在问卷此刻的内容上。
  - 新答卷保留提交时的题目快照；同次提交用稳定的 `request_id`，重试不重复保存。
  - 答卷来源由调用方的 audience 决定：只有本机界面（user）的填写页和试填可以用输入里的 `source` 自称 `fill` 或 `preview`；助理、MCP、流程、插件的答卷记为各自的来源，输入的 `source` 对它们无效。导入答卷文件（`form.answers.import`）没有 `source` 可自称：导入进来的答卷来源恒为 `file`（答卷出自对方的文件），不论谁导入；调用方的 audience 只决定问卷不在收集中时能不能导入。
  - 只有收集中（`published`）的问卷接受提交和答卷文件导入。草稿和已停止收集的问卷只收本人的两样东西：试填（本机界面的 `preview`），以及本人导入的答卷文件（页面在停止收集后仍提供导入）。填写页（`fill`）的提交，和助理、MCP、流程、插件来源的提交与导入，以 `form.closed`（HTTP 409）拒绝，不写任何答卷，重新开始收集后恢复；导入是整次调用被拒，在读任何一个文件之前，已导入过的文件也一样。判断是 `FormStore.submit` 与 `FormStore.importAnswers` 事务里的同一个 `assertTakesAnswers`，入口不各写一份；动作层把这个拒绝作为 `ActionError` 交出，MCP 客户端才读得到代码和原因（其他错误对 MCP 只显示为「能力执行失败」）。
  - 流程交来的标题和题目列表原样收下，不截取。
  - 固定和另存都由宿主复查原调用授权（S-18）。提交前取消、撤权或提供方变化时回滚固定记录或副本，失败不刷新（`tests/creative-promote-authority.test.ts`、`tests/form-fixed-versions.test.ts`）。
  - 项目被删除时平台删掉这个分区自己的整份库（`<分区根>/libraries/<plugin_uuid>.db` 与它的日志），也就删掉了问卷与收到的全部回答，连同复制回执；确认框里的说法与顺序来自 Manifest 的 `databases.partition.deletion`（`src/database.ts`）。插件的代码不参与，库不存在时不创建，重复运行没有副作用（PG-024，第 107 批起）。
- 改动后必跑：`node scripts/run-tests.mjs tests/form-actions.test.ts tests/form-fixed-versions.test.ts tests/form-fillpage-answer-length.test.ts tests/form-runtime-routes.test.ts tests/form-mcp.test.ts tests/plugin-client-bundles.test.ts tests/creative-tools-plugins.test.ts tests/document-pin-after-move.test.ts tests/artifact-compare-moved.test.ts tests/project-deletion-owners.test.ts tests/document-plugins-error-model.test.ts tests/creative-promote-authority.test.ts tests/security-invariants-plugin-installations.test.ts`
- 答卷边界、离线文件与 Form → Dataset 的定向回归：`node scripts/run-tests.mjs tests/content-owner-regressions.test.ts`（CSV 沿既有合同把回答中的换行显示为分号，源答卷保留换行）。
- 客户端（`src/browser/`）或它的打包改动加跑：`node scripts/run-tests.mjs tests/form-actions.e2e.test.ts tests/personal-plugins-review-fixes.test.ts`，再 `pnpm workspace:build` 后 `node scripts/gates/page-assets.mjs --base origin/main`（路由与页面载荷基线见 `tooling/gates/page-asset-budgets.json`）。
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
