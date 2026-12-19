# PPT 演示稿入口

演示稿、配色、幻灯片顺序、要点和讲者备注一起同步。个人空间或项目里即使还没有对应的固定版本，也能编辑和同步原稿。固定版本由平台单独同步，另存回执留在接收端。见 `tests/plugin-aggregate-replication.test.ts`。

本机演示稿：改主题色、加幻灯片、预览、导出 JSON 与 PowerPoint 文件。数据在每个分区自己的 `libraries/<plugin_uuid>.db`，由宿主的按分区装配（`apps/local-host/src/partition-plugin-host.ts`）在每个启用它的分区（个人空间与项目）各起一个实例。

包名：`@molis-ai/molis-work-plugin-ppt`。

插件在 `src/actions.ts` 声明列表、读取、新建、编辑、删除、JSON 导出、PPTX 导出、按文字或授权文档生成大纲、AI 整理大纲和存成成果等能力。项目 Host 经 Plugin Runtime 装配 `createPptPlugin`，数据库事务使用 Runtime 端口；Manifest 的 11 条 HTTP 路由经 SDK 转发同一动作客户端，MCP 只经授权的动作工具，可信项目、调用者和权限由 Host 注入。文档原文经宿主动作目录的内容读取动作取得，使用原调用者的权限；每个发布阶段在实际写入前重新核对取消与授权。

JSON 导出由动作服务读取已保存的演示稿，返回文件名、MIME 类型与完整 JSON；浏览器下载同一结果。`ppt.pptx` 导出 PowerPoint 文件（标题、要点、讲者备注与配色，不含图片与图表）。不生成 SVG。

编辑携带读取版本。保存时保留其他人新加的幻灯片。同一页两边都改了，两份内容都会留下。保存失败时保留当前输入，阻止发布、导出和离开。

## 固定版本与发布

`push.kinds` 声明 `presentation`。`ppt.promote` 和 `ppt.artifacts.pin` 都用 `services.fixedVersions.fix` 保存当前内容，返回 `artifact.version_uuid`。固定不改动原稿的编辑版本或时间。内容不变时复用最新未撤回的版本。`promote` 返回显示用的 `ordinal`。目录和单项刷新都从平台读取最新固定版号。演示稿移动时，固定版本随原稿移动，编号接续。固定版本属于本机用户，实际操作者记在 `created_by`。

`store.ts` 的 `fixedDeckContent` 只保留演示稿标题、说明、三种配色和按顺序排列的每页标题、要点及讲者备注。冲突时保留的两页都会发布，去掉原稿、幻灯片的编号和合并标记。预览、比较和另存按 UUID 从 `fixedVersions.readJson` 读取。预览给出 Markdown 大纲。另存时 `copyDeck` 重新分配幻灯片编号，新稿和请求回执一次提交。重试同一请求返回原有副本，保留后续编辑。撤回发布后，项目不能再打开或另存这一版，已存副本仍可编辑。

浏览器按需在隔离框加载 `dist/client.mjs`，生成列表、编辑区、色板和大纲弹窗。构建时 esbuild 从 `src/browser/factory.ts` 打包，`tsconfig.browser.json` 检查类型。请求经共同的 `molisWorkRequest`，路径来自 `host.pluginRoute`，浏览器代码里不写插件 id。

界面文字用 `ppt.*` 稳定键，在 Manifest 的 `ui.locales` 声明 [中文](locales/zh.json)、[英文](locales/en.json)和[日文](locales/ja.json)词包，服务端和浏览器共用。

验证与系统剩余范围见 [动作体系迁移记录](../../../specs/action-architecture/migration.md)。插件作者接入见 [Plugin 开发 · 对外 MCP](../../../docs/platform/PLUGIN-DEVELOPMENT.md#the-molis-work-mcp-server)。

- Contract: `@molis-ai/molis-work-contracts/platform/plugin`
- Migration: `goal-reorg-f2`

演示稿目录 `ppt.list` 和大纲文档选择器 `ppt.outline_pages` 接受 `cursor`、`page_size`，返回 `items`、`next_cursor`，默认每页 50 项。目录可点「显示更多」，大纲选择器沿游标读完。目录与搜索按所属演示稿刷新，切回页面会重读已展开的范围。

选择文档时，`ppt.outline_pages` 返回的 `id` 和 `page_source` 一起标识来源。调用 `ppt.outline` 或 `ppt.outline_ai` 时传入 `page_id` 和原样的 `page_source`（读取动作的 `provider_id` 与 `capability_id`）。页面始终携带这两个字段。已选来源失效时必须重新选择，不能改读同编号文档。直接调用动作只传 `page_id` 时，当前调用者必须恰好有一个可列举并读取的内容站，多站须指定来源。

## 开发要求

- 负责：幻灯片目录、大纲、预览与 JSON／PPTX 导出。
- 不负责：Goal 与成果库事实、SVG 生成、富排版（图片、图表、母版）。
- 公开入口：`@molis-ai/molis-work-plugin-ppt`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；插件协议 `@molis-ai/molis-work-contracts/platform/plugin`，数据合同 `@molis-ai/molis-work-plugin-ppt/contract`（`src/contract.ts`）。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（`defineErrorCodes`，错误码都是 `ppt.<原因>`，状态由错误种类决定，PPT 不自带状态表）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - `ppt.draft-outline` 是粘贴文字和读取文档共用的可编辑英文指令，宿主按当前界面语言指定回复语言。插件将来源类型和正文交到 `materials`。运行时在用户消息中为它们单独加围栏，并用同一个调用编号记录材料声明和大纲指令。选用文档时沿用 Markdown 大纲的标题规则，正文没有一级标题开头时把文档标题放在最前。默认的 12 页、每页 2–5 个要点、每个要点 40 字是写作要求，收到合规的结构化答案后不会按这些数字截断。
  - `ppt.outline_ai` 从宿主校验过的 `value` 读取演示稿标题，以及每页的标题、要点和讲者备注。收到 `json_invalid` 时，以 `ppt.invalid` 拒绝，保留已有幻灯片。原答仅通过错误的 `details.text` 交给调用方，弹窗在本地化提示下按原格式显示纯文本，不把正文写进错误消息或日志。本地粘贴、Pages 和内容站导入仍按 Markdown 分页。
  - 演示稿标题、说明与每页标题、要点条数、要点长度、讲者备注不设人为长度或条数上限，也不在存储、`slidesFromMarkdown` 或个人同步校验里静默截断（决定 70 / C14）；仅 `.pptx` 导出文件名在 `src/pptx.ts` 按 80 个完整 Unicode 字符裁剪以保 POSIX 文件名安全。
  - 大纲可带调用者读到的版本（`read_version`，可选；不带时以调用开始时的版本为准）；等待所选来源返回文档或等待模型期间保留原调用的授权，返回后经共享动作控制复查执行资格。演示稿在读取之后被改过时，「替换」改为追加到现有页之后，两边都保留，不整体覆盖。只有标题、正文与备注都空的唯一初始页可被自动填充，只有标题的页按已有内容保留。
  - 大纲弹窗的一次请求只采用它开始时的演示稿、编辑版本与输入；关闭/Escape 中止该请求，迟到回包不能清空后来的输入或关掉重开的弹窗。
  - 冲突保留当前输入，并阻止发布、导出和离开。
  - 固定版本和另存都在写入前复查原调用权限。提交前取消、撤权或提供方变化都会阻止写入。见 `tests/creative-promote-authority.test.ts`、`tests/ppt-fixed-versions.test.ts`。
  - 项目被删除时平台删掉这个分区自己的整份库（`<分区根>/libraries/<plugin_uuid>.db` 与它的日志），也就删掉了演示稿，连同复制回执；确认框里的说法与顺序来自 Manifest 的 `databases.partition.deletion`（`src/database.ts`）。插件的代码不参与，库不存在时不创建，重复运行没有副作用（PG-024，第 107 批起）。
- 改动后必跑：`node scripts/run-tests.mjs tests/ppt-actions.test.ts tests/ppt-outline.e2e.test.ts tests/ppt-fixed-versions.test.ts tests/ppt-mcp.test.ts tests/plugin-client-bundles.test.ts tests/creative-tools-plugins.test.ts tests/creative-artifact-promote.test.ts tests/document-pin-after-move.test.ts tests/artifact-compare-moved.test.ts tests/project-deletion-owners.test.ts tests/document-plugins-error-model.test.ts tests/security-invariants-plugin-installations.test.ts`
- 大纲等待、标题页与弹窗定向回归：`node scripts/run-tests.mjs tests/content-owner-regressions.test.ts`（provider 停用由目录注册的 disposer 模拟，不代替真实 Host Catalog 停用）。
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

项目复制由平台按 `src/replication.ts` 的 `presentation` 声明处理。单份演示稿的放置、移动和复制使用 `placement` 动作。复制时给每页分配新的编号。重试复制请求不会覆盖已经编辑过的副本。
