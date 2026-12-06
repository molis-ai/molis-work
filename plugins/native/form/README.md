# Forms 问卷入口

个人空间同步：`replica(context)` 通过共同引擎同步问卷、稳定题号、答卷和提交时题目快照、提交幂等 ID。以整份问卷为冲突单元；两端同时修改不自动合并答卷。待恢复发布会阻止同步覆盖，固定成果引用等待对应版本。仅显式启用的本机联调可用，单份聚合上限 512 KiB，超限报错不截断。回归：`tests/plugin-aggregate-replication.test.ts`。

本机问卷：建题、预览填写、看结果。数据在每个分区自己的 `libraries/<plugin_uuid>.db`，由宿主的按分区装配（`apps/local-host/src/partition-plugin-host.ts`）在每个启用它的分区（个人空间与项目）各起一个实例。

包名：`@molis-ai/molis-work-plugin-form`。

插件在 `src/actions.ts` 声明列表、读取、新建、编辑、删除、本地加题、AI 生成题目、标记已发布、停止收集、提交与导入答卷、读取与导出结果、导出填写页、存成成果等能力。插件经 Plugin Runtime 运行，每个项目一个实例（`src/plugin.ts` 的 `createFormPlugin`，宿主在 `apps/local-host/src/project-plugins.ts` 的监督器条目里启动它，问卷库是条目声明的 `form` 库）；页面走 Manifest 声明的路由（项目下的 `/api/plugins/<plugin_uuid>/forms…`，每条只把请求转成同名动作，带内容的路由读到 1 MB），MCP 只经授权的动作工具，项目、调用者及权限由 Host 注入。

页面的客户端是 `src/browser/` 下的 TypeScript：`tsconfig.browser.json` 做类型检查，构建时 esbuild 从 `src/browser/factory.ts` 打成 `dist/form-client.js`（banner/footer 包成工作台要的 `(host) => {…}` 工厂，`--minify`）；`src/client.ts` 的 `FORM_CLIENT_FACTORY_SCRIPT` 只读这个包。页面状态在一个 `FormPage` 对象里（`page.ts`），按钮是 `commands.ts` 里按顺序匹配的命令表；请求只经工作台的 `molisWorkRequest`（`request.ts`）。客户端宿主从公共 `UiPluginClientHost` 取实际使用的能力，插件路由由 `host.pluginRoute` 按 Manifest 身份与当前项目提供；请求的全局声明通过 Plugin SDK 的类型导入取得。

界面文字用 `form.*` 稳定键，在 Manifest 的 `ui.locales` 声明 [中文](locales/zh.json)和[英文](locales/en.json)词包，服务端和浏览器共用。 `tests/form-client-bundle.test.ts` 核对实际调用与词包。

“按题目加题”只做本地追加；“AI 生成题目”（`form.questions.draft`）显式使用系统文字模型和连接，另需 `model:invoke`：要求说得不够时先返回 `needs_input` 和几道选择题（宿主把它画成共享问卷卡），回答按问过的题检查后再拟题；回答后模型若再追问，照常显示，前面的回答一并带上；拟出的题能用的照收，不合规的（缺类型或选择题不到两个选项）按文本题保留、缺标题的用「问题 n」待补，整批不丢；问过的题只存在插件进程里（至多 32 组、一天）。缺模型禁用 AI，保留本地操作。模型等待期间问卷被编辑、删除，或调用取消、连接撤销时不追加过期结果。

“标记已发布”只保存本机状态和稳定 `share_id`，不产生外网填写链接。“存成 Artifact”保存问卷内容，不包含答卷；固定下来的版本归本机的人，固定它的行为者记在 `created_by`。问卷的固定引用与成果在同一事务提交。失败后可编辑问卷，再固定最新内容。问卷移走又移回后，下一次固定接着项目成果库里已有的最高版号。

只有收集中（`published`）的问卷接受提交和答卷文件导入：草稿和已停止收集（`closed`）的问卷只收本人的试填和本人导入的答卷文件，助理、MCP、流程、插件的提交与导入被拒绝，规则见下面的不变量。

页面整页保存（`form.update`）仍携带读取版本，冲突保留输入、重新读取前确认丢弃（「保存时合并没见过的新增」落地后改掉）。发布、停止收集、删除和 AI 加题落在问卷此刻的内容上，不比对读取时的版本（多设备同时改由同步的冲突出口处理，C-12）；AI 加的题追加到最新题目后面。答卷按提交那一刻的题目保存。新答卷在原数据行保留提交时的题目，旧答卷没有快照时明确说明并保留原题号和答案。同次提交使用稳定 `request_id`，响应丢失后重试不重复保存；同一个 `request_id` 带来的答案和已存答卷（按当时的题目快照）对不上时拒绝。

验证与系统剩余范围见 [动作体系迁移记录](../../../specs/action-architecture/migration.md)。插件作者接入见 [Plugin 开发 · 对外 MCP](../../../docs/platform/PLUGIN-DEVELOPMENT.md#对外-mcp)。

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
  - 固定事务在更新根行、登记成果及最终提交时复查原调用授权（S-18）。提交前取消、撤权或提供方变化会回滚问卷引用、成果、事件及复制记录（`tests/creative-promote-authority.test.ts`）。
  - 项目被删除时平台删掉这个分区自己的整份库（`<分区根>/libraries/<plugin_uuid>.db` 与它的日志），也就删掉了问卷与收到的全部回答，连同复制回执；确认框里的说法与顺序来自 Manifest 的 `databases.partition.deletion`（`src/database.ts`）。插件的代码不参与，库不存在时不创建，重复运行没有副作用（PG-024，第 107 批起）。
- 改动后必跑：`node scripts/run-tests.mjs tests/form-actions.test.ts tests/form-fillpage-answer-length.test.ts tests/form-runtime-routes.test.ts tests/form-mcp.test.ts tests/form-client-bundle.test.ts tests/creative-tools-plugins.test.ts tests/document-pin-after-move.test.ts tests/artifact-compare-moved.test.ts tests/project-deletion-owners.test.ts tests/document-plugins-error-model.test.ts tests/creative-promote-authority.test.ts`
- 答卷边界、离线文件与 Form → Dataset 的定向回归：`node scripts/run-tests.mjs tests/content-owner-regressions.test.ts tests/content-portable-regressions.e2e.test.ts tests/work-placement-plugins.e2e.test.ts`（浏览器文件需要本机 Chrome；CSV 沿既有合同把回答中的换行显示为分号，源答卷保留换行）。
- 客户端（`src/browser/`）或它的打包改动加跑：`node scripts/run-tests.mjs tests/form-actions.e2e.test.ts tests/form-answer-length.e2e.test.ts tests/personal-plugins-review-fixes.test.ts`，再 `pnpm workspace:build` 后 `node scripts/gates/page-assets.mjs --base origin/main`（打包大小冻结在 `tooling/gates/page-assets.json`）。
- 界面改动加跑（需要本机 Chrome）：`node scripts/run-tests.mjs tests/model-ready-surfaces.e2e.test.ts`（页面在没有模型时显示「没有模型」，模型设置页宣布第一个模型（`molis-work:model-ready`）后仅重新查询对应动作的可用性并更新按钮；这个文件每个页面一条用例）。
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

公开 `openFormStore(home).copy(context)` 兑现完整保存图的 owner 复制端口，与 `replica()` 的个人同步准入分开。方向、账号/项目范围和最终授权由可信调用上下文固定；源本地读取不记录同步变化，目标新标识稳定重试，不覆盖已编辑副本。跨 owner 只声明具体依赖，只有已选择图中的内部引用由 owner 重映射；不执行源任务或沿正文猜 ID。整项目多选编排尚未完成。

同一集合目录也提供 `openFormCopyOwner`：源读取使用现有库的只读连接，缺文件返回未发现且不创建；错版、错误空间和链接拒绝。目标只向当前个人空间导入；关闭接口后旧句柄拒绝。项目复制预览不得用会初始化库的普通写连接代替它。
