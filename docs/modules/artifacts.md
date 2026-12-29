# Artifacts

个人同步由本 Module 的公开 `createArtifactReplication` / `createProcessItemReplication` 复用固定版本引擎；两者共享固定版本表，各自按 `visibility` 取数，同步集合及技术日志分别维护。Host 创建目标项目之前调用公开纯校验函数，传输和回执仍归共同同步层。完整正文、来源和版本 digest 不在 Host 猜测改写，恢复过程项不启用或执行生产者；各生产者私有草稿及本机执行绑定不因此自动成为可携带数据。

**职责** 本模块管理成果库、过程项及其内容引用。两类记录共用 `artifacts` 和 `artifact_versions`，以 `visibility` 区分人要留存的成果（`library`）与插件交接的数据（`internal`），各自提供读取入口。

**拥有：** 每一版的 `version_uuid`、所在成果线与版号（`artifact_id`、`version`，只用于显示和分组）、Artifact Type、schema version、content/blob references、metadata、producer provenance、scope、可用性、生命周期和 supersession。

**公开面：** 按 `version_uuid` 查询/读取、列出 lineage 和类型；注册 Plugin 明确提供的新版本、标记内容不可用、归档精确版本、判断 consumer 是否兼容；发布 Artifact 生命周期事件。

**不负责：** 不依赖生产或消费它的 Plugin implementation；不把 producer identity 当消费依赖；不拥有跨对象关系、传输 ACK/Cursor 或 Plugin 私有草稿。

**特殊边界：** 成果库的界面与入口属于平台，在 `apps/workbench/src/artifacts/` 经 UiHost 挂载；Host 登记平台动作，Module 保存成果库的行，每一行都是指向正文的引用。界面只接收投影，不打开 Store。消费兼容性由 `artifact_type_id + schema_version` 判断，来源由 `producer_plugin_id` 和版本编号审计。插件自己存的固定版本（`molis_fixed_versions`）在这里只有索引行：列出时、或按编号找不到时从主人重建，正文始终从主人读，这些行不随成果库同步。本人导入的文件和从工作资产包还原的版本由成果库自己保存：正文是 `system.artifacts` 名下的资产，放在 Home 的 `blobs/`（`libraryBodyUuid`），超过 6 MB 的导入原件另存为一份资产（`libraryOriginalUuid`）；这些行随成果库同步，正文作附件。本 Module 不声明 Home 存储。

**版本规则：** 平台不再区分“可变/不可变 Artifact”，也不维护 canonical head。第几版由平台编：插件的版本由 `services.fixedVersions` 编，导入的版本由成果库编，还原的版本沿用资产包里的版号，插件不自己递增；同一成果线、同一版号的相同重放是幂等，不同 envelope 不能覆盖。身份只看 `version_uuid`，引用永远只用它，不写成果线加版号。

**内容规则：** 成果库的每一版都是引用（`content_kind: "reference"`），行里只有正文的编号、摘要和大小；正文是 JSON 或字节，由主人或成果库自己保存，平台不解释字段。只有过程项在行里存规范化的 JSON。没有安装兼容 consumer 时仍能保存、同步和重放，只是不能在本地解释。

SDK 的动作输入从 schema 推导。写入时，schema 校验过程项的外层字段，成果模块的 `registerVersion` 负责校验并规范化过程项的 inline payload 和 metadata；成果只登记引用，内联的成果拒 `artifacts.artifact.content_invalid`。插件记过程项用 `PluginProcessItemInput`，固定成果经 `services.fixedVersions.fix`。

**范围：** 每一版都只属于它的归属人，`scope` 只有 `personal` 一个取值。成果现在不能共享给团队的其他成员；从外面进来的数据（资产包、另一台设备的同步、动作输入）写着别的范围，一律拒绝，不会当成个人版本收下。以后真做团队共享时再加取值和授权。

**归属：** 版本的生产者（工作流、Agent、MCP 客户端、人）记在 `created_by`；归属 `owner_actor_id` 另给。一个人的 Home 装配 `homeOwner` 后，这个 Home 里的个人成果一律归这个人，不论谁生产，也不要求读它的行为者就是生产者；固定与导入端口传本机的人。已存的、归在行为者名下的身份读作这个人的，不迁移数据。

**当前实现：** 成果库（`visibility = 'library'`，人要留存、引用的固定版本）与过程项（`visibility = 'internal'`，插件之间交接的数据）合表存于 `artifacts` / `artifact_versions`（D2-01），共用同一套版本/owner/digest/scope 校验与 `visibility` 隔离；类型由 manifest 的 `artifacts.produces` 与 `process_items.produces` 声明，宿主拒绝未声明的写入（`S-81`）。成果类型与链接种类均按 `(plugin_uuid, id)` 归属隔离（`S-82`，用户 2026-12-08 拍板对齐决定 70），不同 UUID 插件可声明同名类型/链接种类而互不串扰；过程项类型同样可由多个插件共同声明，每一份记着平台写下的生产插件，接收方按类型取全部有权读取的，或按 `producer_plugin_id` 只取某一家。过程项不进成果库、侧栏文件和搜索。旧代码的字符串引用不会被猜测回填；其浏览、下载和明确转换归平台成果界面。

**文档导入** 由平台成果库保存 `io.molis.work.document` v1 的个人快照。在线来源由当前项目可用的连接提供。Local Host 在读取前和保存时核对账号及授权，本模块负责版本和原件。

## 从资料导入

打开右栏「资料」，点「导入资料」。本地文件可以多选、选择文件夹或拖入。导入在线文档时选择来源和有读取权限的账号，粘贴 HTTPS 文档链接。可用来源和账号取决于当前项目的连接。已有连接在「设置 › 外部连接」管理。点「导入」才开始保存。

本地文件逐个处理。「停止后续导入」会等当前文件处理完，把未开始的文件留待下次提交。重试保留失败项，跳过已完成的文件。未读完的路径需重新选择。收起在线导入窗口时，已经开始的请求会继续。

在成果库打开保存的版本，可查看来源、提取到的正文和导入说明，按版本下载原件或文本，或导出版本 JSON。找不到指定版本时可返回列表。把可用版本记为输入时，选择要关联的对象，再点「记为输入」。同一详情收起再打开时保留仍可用的选择。

| 来源 | 支持内容 | 连接要求 |
| --- | --- | --- |
| Notion | 单个页面的 Markdown 正文 | Notion 连接有读取权限，且页面已共享给该连接 |
| 飞书 / Lark | 新版 docx 文档、指向 docx 的知识库节点，纯文本正文 | 各自区域的自建应用 `app_id:app_secret`；文档读取及共享权限；知识库另需节点读取权限 |
| Google Docs | 单个 Google 文档，纯文本正文 | Google Drive 访问令牌，含 `drive.readonly` 或适用于该文件的 `drive.file` 权限 |
| 本地文件 | UTF-8 文本和 HTML 保存正文。PDF、Office 文档等保留原件并尝试提取文字。扫描件和图片的文字识别取决于设备能力。音视频仅保存原件 | 无需连接 |

在线同源文档内容变化时新增版本，旧版本和精确引用保留。相同快照复用当前可用版本。本地文件按文件名和内容标识，同名而内容不同的文件独立保存。HTML 提取正文，同时在版本数据中保留原 HTML。随版本保存的原件不超过 6 MB 时放在正文记录里，更大的原件另存为成果库的资产。

没有读到完整正文时，先看该版本的导入说明。保存了原件的文件可能只有文件名可供查找，文字识别结果应对照原件核实。空白文本文档、无效的文本编码和在线读取授权失败会显示导入错误。

在线导入只保存当次文档快照。不会递归导入整个空间、数据库、子页面或附件，也不会自动同步或回写。Google Docs、飞书和 Lark 的排版、图片、附件、评论及嵌入内容可能缺失。Notion 的附件链接可能到期。真实在线账号联调和本人验收仍待完成。

官方接口依据：[Notion 页面 Markdown](https://developers.notion.com/reference/retrieve-page-markdown)、[飞书获取文档纯文本](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/raw_content)、[Google Drive 文档导出](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export)。

包名：`@molis-ai/molis-work-module-artifacts`。工作区内部包，通过仓库构建和 Host 装配使用。
