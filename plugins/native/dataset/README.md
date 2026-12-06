# Dataset 数据表入口

个人空间同步：`replica(context)` 同步表结构、单元格、保存版本与固定成果引用。以一份表及其历史为冲突单元；目标设备编辑版本独立递增，不采用源设备 CAS。待恢复发布不会被覆盖；超出当前 512 KiB 聚合上限会报错并保留原数据。当前仅显式启用的本机联调。回归：`tests/plugin-aggregate-replication.test.ts`。

本机表格：改列改行、粘贴与导出 CSV、保存快照及回滚、发布 Artifact。业务数据在每个分区自己的 `libraries/dataset.db`（由宿主的按分区装配（`apps/local-host/src/partition-plugin-host.ts`）在每个启用它的分区（个人空间与项目）各起一个实例），保留原表、快照和 Artifact 身份。

包名：`@molis-ai/molis-work-plugin-dataset`。

插件自身声明动作及输入输出合同，Host 注册同一组处理器。内部调用与原 HTTP 都通过动作服务执行，HTTP 只转换参数；MCP 客户端只经「能力 → 对外接入」授权的动作工具调用，目录由共同动作定义派生，客户端授权配置属于系统服务。

“按列名加列”是本地操作，不调用模型。“AI 拟列名加列”明确调用当前文字模型，只拟一个列名，不发送表内数据，额外要求 `model:invoke`。无可用模型时保留本地操作；模型失败或取消时不追加列；等待期间表被改动时，列名照样加到最新的表上（付费结果不丢）。

整表保存（`dataset.update`）仍携带读取版本：工作台串行保存并提交已读取版本，冲突保留本地输入，阻止继续发布或切表，用户可复制内容后明确重新读取（「保存时合并没见过的新增」落地后改掉）。其余命令落在表此刻的内容上，不带读到的版本号（多设备同时写的冲突归同步 C-12）。CSV 支持带逗号、转义引号、多行文本的字段；编辑多行单元格不会丢掉换行。文件导入从确认到提交占用编辑器，使用保存后的目标；期间不能切表，表被移走后未提交的读取作废，迟到结果不再打开编辑器。读取失败保留输入，可继续编辑或重新选择同一文件。

标题、列名、说明、快照备注、列数和行数都不设上限，不截断。一次请求只受 Manifest 路由的 `max_body_bytes` 约束（新建、保存整张表与 CSV 导入共用 8 MB，其余动作 1 MB；上限只在 `src/contract.ts` 写一份，Manifest 与页面都读它）。保存时每行、每格都带 id（每行多约 55 字节、每格多约 11 字节），落库后的表是 CSV 的约 1.2 倍（长格）到 5 倍（几个字的短格），所以不到 8 MB、短格多时 2～3 MB 的 CSV 导入后也可能存不回去：导入按落库后的保存请求体积对照同一个上限判断，存不下的当场拒绝（`dataset.too_large`），表保持原样；保存超限时 Host 整份拒绝（`actions.input_too_large`）。两种情况界面都说「这张表太大，现在存不下」并建议拆成几张表再导入，不会只存一部分。分块上传等平台的二进制原语。

固定成果在同一事务中保存当前表内容并更新表的固定引用。固定下来的版本归本机的人，固定它的行为者记在 `created_by`。失败后可编辑草稿，再固定最新内容。数据表移走又移回后，下一次固定接着项目成果库里已有的最高版号。表和本机快照在同一事务删除。

开发合同见 [Plugin 开发](../../../docs/platform/PLUGIN-DEVELOPMENT.md#对外-mcp)。对应验证为 `tests/dataset-actions.test.ts`、`tests/dataset-mcp.test.ts` 和 `tests/dataset-actions.e2e.test.ts`。这项迁移不代表全系统工作流、客户端授权或其他插件已完成迁移。

页面的客户端是 `src/browser/` 下的 TypeScript：`tsconfig.browser.json` 做类型检查，构建时 esbuild 从 `src/browser/factory.ts` 打成 `dist/dataset-client.js`（banner/footer 包成工作台要的 `(host) => {…}` 工厂），`src/client.ts` 只读这份包；请求经共同的 `molisWorkRequest`，路径来自 `host.pluginRoute`，浏览器代码里不写插件 id。

界面文字用 `dataset.*` 稳定键，在 Manifest 的 `ui.locales` 声明 [中文](locales/zh.json)和[英文](locales/en.json)词包，服务端和浏览器共用。

- Contract: `@molis-ai/molis-work-contracts/platform/plugin`
- Migration: `goal-reorg-f2`

## 刷新与分页

`dataset.list` 分页返回表格摘要，`dataset.versions` 分页返回指定表格的快照。两者均接受 `cursor`、`page_size`，返回 `items` 和 `next_cursor`。目录支持“显示更多”。表格内容改动会通知目录与本地搜索，保存快照只更新本插件。刷新当前表格时会保留未保存的单元格。

## 开发要求

- 负责：表格目录、编辑、CSV 与版本。
- 不负责：Goal 与 Artifact 事实、模型提供方、托管表格。
- 公开入口：`@molis-ai/molis-work-plugin-dataset`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；插件协议 `@molis-ai/molis-work-contracts/platform/plugin`，数据合同 `@molis-ai/molis-work-plugin-dataset/contract`（`src/contract.ts`）。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（`defineErrorCodes`，错误码都是 `dataset.<原因>`，状态由错误种类决定，Dataset 不自带状态表）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 数据按分区分库：一个实例只打开它所在分区的库，表里不再有 `project_id` 列。
  - 冲突保留本地输入，并阻止发布或切表。
  - 固定事务在更新根行、登记成果及最终提交时复查原调用授权（S-18）。提交前取消、撤权或提供方变化会回滚表引用、成果、事件及复制记录（`tests/creative-promote-authority.test.ts tests/dataset-client-bundle.test.ts tests/creative-tools-plugins.test.ts`）。
  - 项目被删除时平台删掉这个分区自己的整份库（`<分区根>/libraries/<库名>.db` 与它的日志），也就删掉了数据表与保存的版本，连同创建回执；确认框里的说法与顺序来自 Manifest 的 `databases.partition.deletion`（`src/database.ts`）。插件的代码不参与，库不存在时不创建，重复运行没有副作用（PG-024，第 107 批起）。
- 改动后必跑：`node scripts/run-tests.mjs tests/dataset-actions.test.ts tests/dataset-mcp.test.ts tests/creative-artifact-promote.test.ts tests/document-pin-after-move.test.ts tests/artifact-compare-moved.test.ts tests/project-deletion-owners.test.ts tests/document-plugins-error-model.test.ts tests/creative-promote-authority.test.ts`
- Owner 列名与跨 Form 转表改动加跑：`node scripts/run-tests.mjs tests/content-owner-regressions.test.ts tests/work-placement-plugins.e2e.test.ts`（后一份需要本机 Chrome）。
- 界面改动加跑（需要本机 Chrome）：`node scripts/run-tests.mjs tests/dataset-actions.e2e.test.ts tests/dataset-file-import.e2e.test.ts tests/model-ready-surfaces.e2e.test.ts`（页面在没有模型时显示「没有模型」，模型设置页宣布第一个模型（`molis-work:model-ready`）后它要重读；这个文件每个页面一条用例）。
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

公开 `openDatasetStore(home).copy(context)` 兑现完整保存图的 owner 复制端口，与 `replica()` 的个人同步准入分开。方向、账号/项目范围和最终授权由可信调用上下文固定；源本地读取不记录同步变化，目标新标识稳定重试，不覆盖已编辑副本。跨 owner 只声明具体依赖，只有已选择图中的内部引用由 owner 重映射；不执行源任务或沿正文猜 ID。整项目多选编排尚未完成。

同一集合目录也提供 `openDatasetCopyOwner`：源读取使用现有库的只读连接，缺文件返回未发现且不创建；错版、错误空间和链接拒绝。目标只向当前个人空间导入；关闭接口后旧句柄拒绝。项目复制预览不得用会初始化库的普通写连接代替它。
