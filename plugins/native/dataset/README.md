# Dataset 数据表入口

表目录与快照历史接受 `cursor` 和 `page_size`，返回 `items` 与 `next_cursor`。目录响应手动刷新与本插件的写入通知。快照只影响本表目录，表内容的变动也通知搜索。刷新保留正在编辑的单元格。工作台目录和搜索按表编号打开，即使目标还没加载到当前列表。换表前先保存手头的编辑，连续切换时以最后一次选择为准。自动恢复上次的表时仍可操作列表，点击或按键会取消恢复。

每个分区有自己的 `libraries/<plugin_uuid>.db`。表结构、单元格和回滚快照作为一组同步，目标设备独立维护编辑版本。项目复制时，快照里的表编号和分区跟着新表调整。表单来源绑定和操作回执留在本机。

包名：`@molis-ai/molis-work-plugin-dataset`。

插件自身声明动作及输入输出合同，Host 注册同一组处理器。内部调用与原 HTTP 都通过动作服务执行，HTTP 只转换参数；MCP 客户端只经「能力 → 对外接入」授权的动作工具调用，目录由共同动作定义派生，客户端授权配置属于系统服务。

“按列名加列”是本地操作，不调用模型。“AI 拟列名加列”明确调用当前文字模型，只拟一个列名，不发送表内数据，额外要求 `model:invoke`。无可用模型时保留本地操作；模型失败或取消时不追加列；等待期间表被改动时，列名照样加到最新的表上（付费结果不丢）。

列名指令由 Manifest 登记为 `dataset.name-column`。中英日界面共用一份可编辑的英文正文，宿主按本次界面语言添加回复语言。插件将本次命名要求原样放在 `data` 中，交给模型作为用户任务。请求不附带表名、已有列名或单元格，也不登记资料围栏声明。输入超出模型窗口时，由宿主提供完整请求供模型分段读取。模型按结构返回 `name`。空名称或不符合结构的回答不会变成列名。格式不符时，`dataset.invalid` 的 `details` 携带 `json_invalid: true` 和原答 `text`。页面保留命名要求，单独显示完整原答，方便复制或重试。

整表保存（`dataset.update`）携带读取版本 `read_version`、改过的列与行 `edited` 和单元格 `edited_cells`。工作台串行保存，保留同时写入的新行、新列和其他格子的改动，同一格以本次填写的值为准。保存失败时保留本地输入，阻止发布或切表，用户可复制内容后重新读取。其余命令落在表此刻的内容上，不带读到的版本号（多设备同时写的冲突归同步 C-12）。CSV 支持带逗号、转义引号、多行文本的字段；编辑多行单元格不会丢掉换行。文件导入从确认到提交占用编辑器，使用保存后的目标；期间不能切表，表被移走后未提交的读取作废，迟到结果不再打开编辑器。读取失败保留输入，可继续编辑或重新选择同一文件。

标题、列名、说明、快照备注、列数和行数都不设上限，不截断。一次请求只受 Manifest 路由的 `max_body_bytes` 约束（新建、保存整张表与 CSV 导入共用 8 MB，其余动作 1 MB；上限只在 `src/contract.ts` 写一份，Manifest 与页面都读它）。保存时每行、每格都带 id（每行多约 55 字节、每格多约 11 字节），落库后的表是 CSV 的约 1.2 倍（长格）到 5 倍（几个字的短格），所以不到 8 MB、短格多时 2～3 MB 的 CSV 导入后也可能存不回去：导入按落库后的保存请求体积对照同一个上限判断，存不下的当场拒绝（`dataset.too_large`），表保持原样；保存超限时 Host 整份拒绝（`actions.input_too_large`）。两种情况界面都说「这张表太大，现在存不下」并建议拆成几张表再导入，不会只存一部分。分块上传等平台的二进制原语。

## 固定版本与发布

`dataset.promote` 和 `dataset.artifacts.pin` 读取当前表，通过 `services.fixedVersions.fix` 保存。两者都返回 `artifact.version_uuid`，内容未变时沿用最新未撤回版本。`promote` 另给显示用的 `ordinal`。固定不改变原表的编辑版本和更新时间。目录从 `fixedVersions.latest` 读取 `fixed_ordinal`，成果库只登记引用。固定版本由平台的「成果及固定版本」单独同步，随原表移动。删除表和回滚快照后仍能打开已保留的固定版本。

`push.kinds` 声明 `dataset`。固定内容含标题、说明和按顺序排列的 `{ columns, rows }`。列保存名称与类型，每行按列顺序保存原始字符串，重名列可以区分。表和行列的编号、编辑标记、回滚快照与来源绑定都不发布。读写边界分别是 `store.ts` 的 `fixedDatasetContent` 和 `saveFixed`。

预览、比较、另存通过 `fixedVersions.readJson` 按 UUID 读取。预览返回 CSV，比较只看表的内容。另存为项目自己的表时，按位置生成表内短列号，行由新表重新编号。这样每格重复携带的列号不会把保存请求撑大。新表和请求回执在一次事务内写入。重试同一请求会返回已建的表，保留后续编辑。相同请求改用另一版会被拒绝。放置服务记录来源并管理跨分区授权与撤回。

开发合同见 [Plugin 开发](../../../docs/platform/PLUGIN-DEVELOPMENT.md#the-molis-work-mcp-server)。对应验证为 `tests/dataset-actions.test.ts` 和 `tests/dataset-mcp.test.ts`。这项迁移不代表全系统工作流、客户端授权或其他插件已完成迁移。

数据表列表、编辑器、CSV 导入和版本历史都由浏览器在隔离框内绘制。构建时 esbuild 把 `src/browser/factory.ts` 打包为 `dist/client.mjs`，由 `tsconfig.browser.json` 检查类型。请求经共同的 `molisWorkRequest`，路径来自 `host.pluginRoute`，浏览器代码里不写插件 id。

界面文字用 `dataset.*` 稳定键，在 Manifest 的 `ui.locales` 声明 [中文](locales/zh.json)、[英文](locales/en.json)和[日文](locales/ja.json)词包，服务端和浏览器共用。

- Contract: `@molis-ai/molis-work-contracts/platform/plugin`
- Migration: `goal-reorg-f2`

## 开发要求

- 负责：表格目录、编辑、CSV 与版本。
- 不负责：Goal 与 Artifact 事实、模型提供方、托管表格。
- 公开入口：`@molis-ai/molis-work-plugin-dataset`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；插件协议 `@molis-ai/molis-work-contracts/platform/plugin`，数据合同 `@molis-ai/molis-work-plugin-dataset/contract`（`src/contract.ts`）。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（`defineErrorCodes`，错误码都是 `dataset.<原因>`，状态由错误种类决定，Dataset 不自带状态表）。方向：只依赖合同、SDK 与声明过的 Module/Service/UI 包；不导入另一个插件的实现（[包边界规则](../../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 数据按分区分库：一个实例只打开它所在分区的库，表里不再有 `project_id` 列。
  - 冲突保留本地输入，并阻止发布或切表。
  - 固定和另存都由平台在写入前复核原调用权限。取消、撤权或提供方变化会阻止提交。见 `tests/creative-promote-authority.test.ts` 和 `tests/dataset-fixed-versions.test.ts`。
  - 项目被删除时平台删掉这个分区自己的整份库（`<分区根>/libraries/<plugin_uuid>.db` 与它的日志），也就删掉了数据表与保存的版本，连同创建回执；确认框里的说法与顺序来自 Manifest 的 `databases.partition.deletion`（`src/database.ts`）。插件的代码不参与，库不存在时不创建，重复运行没有副作用（PG-024，第 107 批起）。
- 改动后必跑：`node scripts/run-tests.mjs tests/dataset-actions.test.ts tests/dataset-column.e2e.test.ts tests/dataset-fixed-versions.test.ts tests/dataset-mcp.test.ts tests/creative-artifact-promote.test.ts tests/document-pin-after-move.test.ts tests/artifact-compare-moved.test.ts tests/project-deletion-owners.test.ts tests/document-plugins-error-model.test.ts tests/creative-promote-authority.test.ts tests/security-invariants-plugin-installations.test.ts`
- Owner 列名与跨 Form 转表改动加跑：`node scripts/run-tests.mjs tests/content-owner-regressions.test.ts`。
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
