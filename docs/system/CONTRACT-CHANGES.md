# 合同变更流程

状态：现行（对齐 [`AGENTS.md`](../../AGENTS.md)、[决定 69](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-69)、[决定 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [决定 87](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-87)）。分两个阶段：现在在**阶段一，开发前阶段：不留兼容期、不写数据迁移、Clean v1 原地修改**；**阶段二，读取兼容与升级链**暂缓至 1.0.0 首次对外安装起启用。

> **阶段二的起点（用户 2026-10-08 / 10-29 / 11-26 / 11-28 拍板）：第一个装到开发机之外的 1.0.0 及以上正式版本。** 1.0.0 之前的所有版本均属开发前阶段，零存量外部用户、零旧 Home 保留、零数据迁移、零历史读时兼容、零开发金样。这一规则**统一适用于公开合同、动作、Manifest、成果格式以及全部持久化 SQLite 库与带版本文件**：一律原地修改现行 Clean v1 基线与全部仓内消费者（插件、Skill、Character 采用唯一 UUID 身份、无版本号；动作无 `@1` 后缀）；旧本机开发 Home 直接删除并干净重建。不再保留休眠期全量升级连续性/回滚引擎（Plan A），只守单 Home 独占写锁、`CREATE TABLE IF NOT EXISTS` 幂等建表与多端真并发冲突出口等最小 `C-12` 安全底线及跨设备云同步 Postel 宽容读兼容。
>
> 起点日期：**还没到，没有固定日期（不早于 1.0.0）。** 起点发生时，发那个版本的 PR 在这里写下版本号、日期和提交，第 3 节标为已结束，第 4 节与最小增量升级开始适用。第 5 节的前置要在那之前就位。

开发前阶段一的历史批次合同变更流水账已归档至 [`docs/archive/contract-changes-prerelease-log.md`](../archive/contract-changes-prerelease-log.md)。

## 1. 哪些算合同

这里的合同是别人（别的包、别的进程、外部插件、用户的数据）依赖的形状：

| 合同 | 在哪里 | 版本与演进方式 |
| --- | --- | --- |
| `packages/contracts` 的公开子路径 | `packages/contracts/package.json` 的 `exports` | 没有版本号；形状变化写进 PR「公开合同与 API 影响」一栏（第 3 节第 6 条）。新子路径不只导出无人使用的占位。公开 API 快照（原 `tooling/gates/api/`、`pnpm api:update`）已随 `113-2` 退役，评审时看 |
| `packages/plugin-sdk` 的出口 | `packages/plugin-sdk/src` | 同上 |
| 动作（能力）的身份、输入输出 schema | `packages/contracts/src/platform/actions.ts`；各插件 Manifest 的动作声明；规则见 `specs/action-architecture/spec.md` §3 | 以 `action_id` 与提供方（`provider_id` / `plugin_uuid`）识别，**无 `@1` 版本后缀**，无运行期 `output_schema` 拒收。变化写进 PR「公开合同与 API 影响」一栏 |
| 插件 Manifest 的格式与身份声明 | 类型在 `packages/contracts/src/platform/plugin-manifest.ts` 与 `platform/plugin-identity`，校验在 `packages/plugin-sdk/src/manifest.ts`；替换与自迁移见 `docs/platform/PLUGIN-DEVELOPMENT.md` | 插件、Skill、Character 均**没有版本号**与 `upgrade_compatibility`：按唯一 `plugin_uuid` 加内容摘要认，升级视作安装新 UUID 插件（确需承接旧数据时声明可选 `supersedes` 前代 UUID 并调用 `services.predecessor` 轻迁移）。Manifest 安全块（`databases`/`owner_files`/`permissions`/`local_access`）对未知键 fail-closed 硬拒；演进块（`agent`/`sync`/`refresh`/动作输入）宽容忽略未知键并在开发期给非阻断提醒 |
| MCP 工具名与参数 | `apps/mcp`；`docs/mcp.md` | 工具名即身份；手册随它改 |
| 跨设备同步表与副本协议 | `modules/sync-replication`、`server/src/sync/` | **Postel 宽容读 + additive-only**：同步表与列仅允许增量添加（新列必可空或带 `DEFAULT`），旧设备原样保留不认识的字段并在回传时完整带回；远端缺可选列保本机值（必填无默认值才转冲突）；严禁经同步传输密钥或凭据（`C-02`） |
| 对外合同 id | 现在没有（以后出现新的对外合同 id，就在这里登记） | 合同 id 自身 |
| Home 与分区里存的数据 | Home 4 块存储与 `<partition>/libraries/<plugin_uuid>.db`，清单见 `docs/system/HOME-DATA.md` | 经 `packages/storage/src/sqlite-baseline.ts` 的 `applySqliteBaseline` 按 Clean v1 幂等建表（`CREATE TABLE IF NOT EXISTS`，WAL + `synchronous=NORMAL`），守单 Home 独占写锁与多端真并发冲突出口（`C-12`），不按旧库版本升级引擎或开发金样拒开 |

## 2. 版本号的编号方案

产品只有一个版本，根包、桌面端与 Tauri 同版，工作区包保持私有 `0.0.0`；每次发布有说明、CHANGELOG 和检查单（见 [版本策略](../releases/POLICY.md)）。按决定 70，插件、Skill 与 Character 统一以唯一 UUID 识别身份、**彻底去除版本号**（无 `manifest.version`、无 Skill/Character 整数递增版号、无动作 `@1` 后缀）。

持久化库、带版本文件与成果格式在**开发前阶段**保持 Clean v1 原地修改，零 `upgrades` 升级段、零历史读时兼容；第 4 节的读取兼容与 1.0 起最小增量升级（`REL-4-C`）暂缓至 1.0.0 首次外部安装起启用。

## 3. 阶段一：现在，不留兼容期

1. **合同与存储读写一律只认现行 Clean v1 取值**（`AGENTS.md` 硬约束）。破坏性变更直接原地改合同与基线，不留旧版本解析、别名、兼容出口、读取时兜底历史取值，也不写数据迁移步骤或旧 Home 一次性补丁。开发前阶段禁止新增任何兼容读取或数据迁移逻辑。
2. **同一个 PR 改完所有消费者**：仓库里的调用方、Skill 与手册、测试。PR 描述列出消费者和改了什么。
3. **动作、Manifest、MCP 工具名和宿主 API 在阶段一原地修改。** 形状改动要在 PR 里说明对调用方的影响；Wave 0 冻结合同在并行波期间仅允许增量追加可选字段，不随意改名或删除。
4. **Home 库、分区库与配置文件保持 Clean v1 幂等建表，零升级段、零金样。** 改表结构一律直接原地更新基线（`CREATE TABLE IF NOT EXISTS`），不写 `n → n+1` 升级步骤、不维护开发金样；旧本机开发 Home 直接删除并干净重建。休眠期全量升级连续性/回滚引擎（Plan A）已彻底删除，只守单 Home 独占写锁、`CREATE TABLE IF NOT EXISTS` 与多端真并发冲突出口等最小 `C-12` 底线。
5. **跨设备同步遵循 Postel 宽容读与 additive-only（永久原则）**：同步集合表/列仅增量添加（新列可空或带 `DEFAULT`），旧端接收未知字段必须原样保留并在回传时带回，严禁经同步中转密钥或连接凭据（`C-02`）。
6. **外部已经在用的名字**（Runtime 用的 MCP 工具名）：改动是产品决定，先问用户，PR 里列新旧名，外部插件同步。
7. **评审守着**（`113-2` 起不再机器核对，决定 70；声明名一项除外，见下）：
   - 源码里不加兼容标记（`legacy`、`compat`、`@deprecated`、`backfill`），不写 `ALTER TABLE` 补列。其中以 `legacy`、`compat`、`backfill` 开头的声明名（变量、属性、私有成员，不分大小写）由 `pnpm lint:ci` 的 `no-compat-name` 规则机器挡住（决定 89，见 [`tooling/gates/README.md`](../../tooling/gates/README.md) 的 Static checks）；注释里的标记、`@deprecated` 与 `ALTER TABLE` 仍靠评审；
   - 有意改 `packages/contracts` 子路径、`packages/plugin-sdk`、动作契约或包的 `./contract` 的 PR，在「公开合同与 API 影响」一栏写明对插件与调用方的影响，仓库内调用方同 PR 改完；
   - 严禁向 `contracts` 塞过渡布尔/标志或用全局 `Map`/`WeakMap` 绕路拼装临时脚手架。
8. **非迁移类现行机制**见下节「当前保留机制」：它们仅记录不属于数据迁移/历史兼容的现行产品能力或第三方依赖路径，不是申请迁移或读时兼容的例外通道。
9. **破坏性变更记录**：影响开发机或安装器的破坏性合同变更（如 MCP 工具名变更），在 `docs/releases/CHANGELOG.md` 的 `[Unreleased]` 与 PR 描述中写明受影响的消费者。

### 当前保留机制

本节不再作为新增数据迁移或历史格式兼容读取的审批通道。开发前阶段全部具体数据迁移段、旧 Home 补丁、第三方签名包的 `upgrade_compatibility` 原地升级与休眠期升级引擎（Plan A）均已删除。下表仅列出不属于历史兼容或数据迁移的现行机制与第三方路径：

| 机制 | 目的与允许边界 | owner 与生命周期 |
| --- | --- | --- |
| 插件发行物留存 | 同一 UUID 内容不同由本人确认替换，确认前按存档发行物继续运行；插件没有版本号与升级声明，插件库只有一份 `CREATE TABLE IF NOT EXISTS` 幂等基线（决定 70） | Plugin Runtime 与 plugin SDK（见 [插件开发手册](../platform/PLUGIN-DEVELOPMENT.md)） |
| `supersedes` 可选轻量自迁移 | 新 UUID 插件主动声明 `supersedes: <旧 UUID>` 时，经安装确认单告知并授予只读 `services.predecessor`，旧库留作备份 | Plugin Runtime 与 Local Host |
| 跨设备同步 Postel 宽容读 | 同步副本容忍并原样保留未知扩展字段，支撑 1.0 后多端新旧版本安全共存（不含密钥，守 `C-02`） | `modules/sync-replication` 与 `server/src/sync/` |
| pdfjs 的 `legacy/build` 路径 | 第三方包给 Node 的构建入口名，不是本产品的旧格式读取分支 | 引用 pdfjs 的现行功能及该依赖 |
| 产品文案中的「回填」说明 | 面向用户的现行产品文案，不是数据迁移代码 | 各功能 owner |
| Clean v1 幂等建表与最小 `C-12` 护栏 | 单 Home 独占写锁 + `CREATE TABLE IF NOT EXISTS` 幂等建表 + 云端多端真并发冲突出口；派生搜索索引（`search/search.db`）按自身合同清空重建 | 各库 owner 与 [Home 数据表](HOME-DATA.md) |
| Goal 事件历史、成果的固定版本 | 现行历史记录和固定版本产品功能，不是历史兼容分支 | Goals 与成果事实 owner |
| Work Brief 固定版本里的来源名存成文字 | 固定版本是按当下语言定格的只读文档快照；工作简报本体及别的插件仍只存 `TextRef` 键与参数 | Work Brief 与成果库 |

### 阶段一合同改动记录（2026-12-09 起）

- **插件读取接口（129-1，2.5）。** 文档、最近邮件、网站和网页搜索的读取类型统一从 `@molis-ai/molis-work-contracts/platform/plugin-readers` 导入。网页搜索使用 `WebSearchReader` 与 `WebSearchReaderResult`，请求和返回值不变。删除宿主组装服务插件、替换提供方和读取连接文案的专用合同。构建读取包的 `./registration`，运行时按 Manifest 在隔离进程里调用插件。

- **目录引用与资料交接（BL-docs-code-divergence-1211 D8）**。移除 `modules/workspace-artifacts` 无生产者和调用方的 `WorkspaceRef`、独立目录引用类型标识、解析函数、作用域键与专用错误。现用目录来自 `ProjectDirectories`，文件快照和变更集的目录字段、路径校验保持不变。宿主写入 `files.collection.v1` 时用现有 `FilesCollection` 核对载荷，运行时格式不变。

更早的记录在第 8 节的归档里。开发前阶段原地改，不留兼容、不写迁移。

- **第 111 批（111-1）发布与引用。** `services/placement` 新增 `publishingActions`（发布、去向、撤回、引用列表与各版、打开、换版、另存）和对象种类 `push_reference`，Goal 等按引用编号关联，换版不断。`platform/push-publication` 的 `PushPublication`、`PushReference` 改为带 `AssetRef`，新增 `PushReferenceVersion`、`PushTarget`；`AssetSnapshot` 可带 `schema_version`、`media_type`、`size`。`UnifiedPermissionService` 新增 `assetPublishing`（只写、只收 `asset:read:<版本编号>`，以个人空间的去向记录为准）和能力 `space:push:<项目>`（助理代推的开关）。`services.fixedVersions.open`、`readJson` 还能读本插件发布到当前项目的版本。`ArtifactContinueInput` 可带 `request_id`，同一请求只新建一份。新增同步集合 `system.publishing/publications`，跟随「成果及固定版本」这一个选择。
- **第 111 批（111-3a）发布前查看、去向与续做。** `publishingActions` 增加 `placement.publish.preview`（每份相比最近一版改过没有、每个项目已有哪一版、会打开哪些插件）、`placement.publish.list`（发布过的全部原件）和 `placement.publish.resume`（只补做记下的那一版）。`placement.publish.targets` 的每一行多一个 `in_use`，说这个项目现在用的是不是它，读不到的项目为空。某个项目读不到时 `preview` 里它的 `references` 为空，主人比不出来时 `changed` 为空，都不影响其余的；`newest_in` 与 `projects` 只算真的送到、还在的项目。四者只给本人用。
- **第 111 批（111-3a）发布与引用界面。** 目录动作（`DirectoryListRow`）的行可选 `kind`，13 个内置插件里有对象行的已写上。插件目录项多一项 `publishes`，列出 `push.kinds` 的种类。个人空间里能发布或能移动的对象，`placement.describe` 的 `can.copy` 与 `can.use_in_project` 为否，首页卡片也不再给「用于项目」：改为发布。另存出来的对象在 `placement.describe` 里多一条 `copied_from`，指向它来自的引用。
- **第 111 批（111-3b）别的插件读取主人自存的版本。** `PluginArtifactClient` 新增 `content(引用)`：JSON 给值，其余给字节，`read` 答 `null` 时也答 `null`。主人自存的版本不再因为「记录里没有正文」被拒（删去 `content_kept_by_owner` 与词条 `workbench.artifacts.error.owner-kept`），端口与「交给插件」也能用它；其余条件不变：同一项目、声明消费、可用未归档、`artifact:read`。Coding 执行报告改存为会话（`coding_session`）的固定版本，`source_revision` 是这一轮；「保存执行报告」改为可并行等待（`scheduling: "concurrent"`）。报告不再带 `trace`，变更集仍可从同一轮找到。
- **第 111 批（111-3b）工作资产包第 2 版带上正文。** `modules/artifacts` 新增 `WorkAssetBundle`、`WorkAssetVersion`、`WorkAssetContent`、`WorkAssetLeftOut` 与常量 `WORK_ASSET_BUNDLE_FORMAT`（`molis-work-assets`）、`WORK_ASSET_BUNDLE_VERSION`（`2`）、`WORK_ASSET_VERSION_MAX_BYTES`（96 MiB）、`WORK_ASSET_BUNDLE_MAX_BYTES`（256 MiB）。每一版的 `content` 是三种之一：`json`（正文本身；导入文件超过 6 MB 的原件放在旁边的 `original.data_base64`）、`bytes`（不是 JSON 的正文，按 base64，类型是这一版的 `media_type`）、`unavailable`（没带正文，`reason` 是 `too_large`、`bundle_full` 或 `unavailable`）；摘要和大小照固定时的记下。还原只认第 2 版，先按摘要和大小核对每份正文，不符整包拒绝；正文在目标项目由成果库自存。成果库的 `artifacts.read` 多一个可选输入 `bytes_up_to`：不超过这个字节数时另给 `content_base64`（不是 JSON 的正文）与 `original_base64`（导入文件的原件），超过就不给正文、只答 `withheld_bytes`；上限是 96 MiB。它只给本人和 MCP 客户端，Agent 与工作流带上它就拒 `actions.forbidden`。删去不再使用的词条 `workbench.work-assets.error.external`（三种语言）。
- **第 111 批（111-3b）删掉插件写成果的旧接口，成果库的版本一律是引用。** 影响插件作者：`PluginArtifactClient` 去掉 `publish`、`head`、`readOwn`（只剩 `read`、`content`、`listConsumable`），删掉 `PluginArtifactWriter`（事务内的 `join` 写入）、`PluginArtifactPublishInput`，`platform/actions` 与 SDK 去掉 `ArtifactLineHead`、`artifactLineHeadOf`、`nextPinnedVersion`；插件 SDK 的成果动作少了 `head`、`publish` 两个（词条 `workbench.capability-library.sdk-artifacts--head.title`、`--publish.title` 一并删去，三种语言）。替代：固定成果用 `services.fixedVersions.fix`，自己的版本用它的 `list`、`latest`、`get`、`readJson` 读回，版本号由平台编；读自己产出的版本的正文（含已归档的、不在 `consumes` 里的）用 `services.artifacts.content(引用)`。`ArtifactLineReference` 只留给过程项的 `readOwn`。`RegisterArtifactVersionInput.content` 收窄为 `ReferencedArtifactContent`，`ArtifactVersionRecord.content_kind` 只是 `"reference"`；`artifact_versions` 加建表约束 `visibility = 'internal' OR content_kind = 'reference'`，登记内联的成果拒 `artifacts.artifact.content_invalid`（`common.error.invalid`）。成果库同步一条线总是正文作附件（`format: 2`），不带自存正文的行不同步，收到 `format: 1` 的成果线拒绝。示例插件、`molis-work plugin create` 的样板与探针插件改用 `services.fixedVersions`（样板的保存动作改为可并行等待）。端口上绑的成果、记录里同样没有正文：Diff 读输入时，过程项照旧读记录里的内容，成果经 `services.artifacts.content` 读正文。
- **第 111 批（111-1）分开发布声明与搬运动作。** Manifest 的 `push.kinds[]` 只写 `kind`、`pin_action`、`preview_action`、`continue_action` 与可选的 `local_refs`。SDK 要求 `artifacts.produces` 非空，核对本插件三个成果动作的角色和固定动作的对象种类。旧字段 `export_action`、`put_action`、`revision`、`children` 按未知字段拒绝，`file_handlers.export_action` 不变。删除重复的 `PushPublishableKind` 和独立的另存动作类型，另存复用「从这一版新建」。移动、复制的读出与放入改用 `PLACEMENT_EXPORT_*`、`PLACEMENT_PUT_*`（`molis.placement.export.{input,output}.v1`、`molis.placement.put.{input,output}.v1`）。用 `defineObjectExportAction`、`defineObjectPutAction` 的插件重新构建即可，手写声明要换掉旧类型。
- **固定资产的正文与读取（第 111 批底座）**：`platform/asset-ref` 新增 `AssetBlobInfo`（编号、摘要、大小、类型、本机有没有）与 `BlobHandle`（核对权限后给出的正文，只在一次调用里用，按流读出并核对摘要）。`platform/permissions` 新增能力 `asset:read:<资产 UUID>` 与请求字段 `assetPartition`：读别的分区的资产只认发布时记下的授权或本人勾选的互通，没说明资产在哪个分区就拒绝；`asset:read:` 列入平台保留前缀，插件 Manifest 不能声明。纯新增，现有调用不变。
- **`JsonSchema` 按 `type` 分支（BL-sandbox-schema-required）**：`platform/json` 的 `JsonSchema` 从「全部关键字可选」改为按 `type` 区分的联合类型，与 `plugin-sdk` 的 `assertJsonSchema` 一致。`object` 必须写 `properties` 与 `required`（没有必填项就写 `required: []`），`array` 必须写 `items`；每个类型只开放检查器认可的关键字。**没有选「缺省当空」**：仓内手写和 Studio 生成的对象 schema 本来都两项齐写；另外 `objectSchema` 把缺省的 `required` 当成全部必填，再加一条「缺省当空」就会出现方向相反的两种约定。调用方：手写 `JsonSchema` 的地方原本就合规，`matchValue` 去掉了非空断言。`TEXT_REF_SCHEMA` 与 `OWNED_TEXT_REF_SCHEMA` 改用 `satisfies JsonSchema`，保留字面类型，读它们的 `properties` 不用再判空。`InferActionInput` 遇到整个 `JsonSchema` 联合类型（参数而不是字面量）时得到 `unknown`，否则会沿着 `items` 与 `properties` 无限展开。
- **运行时能力矩阵新增 `session.message`（BL-371）**：`services/agent-host-runtime` 的 `AGENT_RUNTIME_CAPABILITIES` 加入 `session.message`，表示运行时能在自己的两个会话之间替人传信。Host 按适配器实际接上的 `messages.sendForPeople` 与 `messages.act` 报告：缺任何一个就报 `unsupported`，只收窄、不放宽。Coding 的委派在建会话之前先查这一项，查不到就回 `coding.runtime_unavailable`，不再先建会话、失败后再归档。
- **Goals 的 `./contract` 不再转发 SDK 的 `array`/`nullable`（BL-goals-contract-forwards）**：这两个名字只是把 `arraySchema`/`nullableSchema` 换成 Goals 的名字再发布。Goals 内部改为直接从 `@molis-ai/molis-work-plugin-sdk` 引入；仓外没有调用方。`object` 保留：它是 Goals 自己的包装（把 SDK 构造器放宽成 `ActionSchema`，好配 Goals 手写的类型），和 `text`、`identifier`、`enumeration` 同类。
- **`ContractDescriptor.schemaVersion` 删除（BL-contract-schema-version-readers）**：7 个 `contract.*` 描述符一并去掉这个字段；描述符只剩 `contractId`、`kind`、`maturity`、`ssot`。唯一真读它的是 Evaluation，用它当规则结果的 `rule_version`，现改读 `services/evaluation` 新增的 `EVALUATION_RULES_REVISION`（取值仍是 `1`）。公开 API 快照已在 `113-2` 退役，不需要重新生成。
- **合同描述符与 `platform/package` 子路径删除（BL-docs-code-divergence-1211 D9）**：`ContractDescriptor`、`ContractMaturity` 与 `services/*` 的 6 个描述符（blueprints、evaluation、im、memory、sessions、surface-composition）没有生产读取方，连同只剩它们的 `./platform/package` 子路径一并删除；包的成熟度只认 `docs/SSOT-MATRIX.md`。`modules/projects` 的 `modulesProjectsContract` 改为普通常量 `PROJECTS_CONTRACT_ID`（同步拿它当项目目录的主人 id，取值不变）。

### 存储版本变更登记

**开发前阶段已停用（决定 69 / 决定 70）。** 全部持久化 SQLite 库采用 Clean v1 幂等建表（`CREATE TABLE IF NOT EXISTS`），改结构直接原地修改基线，不再维护中央版本表或 `store-versions.mjs` 门禁。现行各库参考清单见 [CHECKLIST.md 第 3 节](../releases/CHECKLIST.md#3-各库版本表)。

### C-06 名单变更登记

`@molis-ai/molis-work-contracts/platform/local-process` 的名单（`startupCodeGroup`）是平台的判断，随 C-06 收紧而变，不是给插件的稳定承诺；每次改动在这里记一行（2026-12-06 以前的在[历史归档](../archive/contract-changes-prerelease-log.md)）。

| 日期 | 改动 | 对调用方 |
| --- | --- | --- |
| 2026-12-09 | 按 Yarn Berry 与 Bun 的官方文档补名单（BL-startup-names-yarn-bun）。`launch` 加 `YARN_PLUGINS`（启动时加载列出的插件）、`YARN_INJECT_ENVIRONMENT_FILES`（每个脚本都带上的 `.env`，能写 `NODE_OPTIONS`）、`BUN_OPTIONS`（每次启动前置的参数，含 `--preload`）、`BUN_BE_BUN`（让独立可执行文件变成 `bun` 命令行）、`BUN_RUNTIME_TRANSPILER_CACHE_PATH`（从那里加载转译后的模块）；`redirect` 加 `YARN_GLOBAL_FOLDER`、`YARN_CACHE_FOLDER`、`YARN_PNP_UNPLUGGED_FOLDER`、`BUN_INSTALL`、`BUN_INSTALL_CACHE_DIR`、`BUN_INSTALL_GLOBAL_DIR`、`BUN_INSTALL_BIN`。Bun 没有指定 bunfig 的变量（全局 bunfig 跟着已在名单上的 `XDG_CONFIG_HOME`、`HOME`）。函数与类型不变 | 只收紧：调用方（本机 MCP 声明、官方 stdio 驱动、终端调用方）给这些名字一律按名拒；继承来的 `launch` 组去掉、`redirect` 组照传。仓内没有调用方传这些名字 |

## 4. 阶段二：起点之后，读取兼容

> **状态：暂缓至 1.0.0 正式对外发布启用（开发前阶段不适用）。** 开发前阶段一律执行第 3 节（Clean v1 原地修改、零迁移、零读时兼容）。

起点之后，对第 1 节任何一项做破坏性变更（删字段、改字段含义、收窄取值、改名），按下面做。只加可选字段、放宽输入的变更不算破坏性，照常做。

1. **写变更说明**：`specs/<task>/spec.md` 或 PR 描述写清变了什么、为什么不能只加可选字段、影响谁。
2. **平滑演进**：跨设备同步保持 additive-only 与 Postel 未知字段原样保留；平台自有库自 1.0.0 起按 `REL-4-C` 最小顺序步骤演进（不恢复休眠重型升级引擎）；插件不设版本号，破坏性改版视作安装新 UUID 插件（确需承接旧数据时声明 `supersedes` 前代 UUID 并调用 `services.predecessor`）。
3. **读取兼容，写入严格**：读取时接受旧形状并映射成新形状；写入只产生新形状。
4. **消费者清单**：窗口开始时列全仓库内调用方、外部 MCP 消费者与已安装插件，标明迁移负责人、PR 与状态。
5. **删除条件**：每个窗口写明可检查的关闭条件；满足后单 PR 删除兼容代码、兼容测试和登记行。**提议（待 1.0 启用前由用户确认）：** 兼容代码旁放带窗口编号的标记并与第 6 节登记表对应。
6. **合同测试**：窗口里每段兼容配两个测试（旧形状读入映射、写入只产新形状），关窗口时一并删。
7. **PR 里写清楚**：公开 API 影响、消费者清单与删除条件，填进 `.github/pull_request_template.md`。

## 5. 起点之前要先有的东西

> **状态：暂缓至 1.0.0 正式对外发布前补齐（开发前阶段不触发存储迁移与开发金样）。**

- 公开 API 与动作合同变更说明：阶段一靠 PR「公开合同与 API 影响」一栏与评审把关。
- **提议（待 1.0 启用前确认，见第 4 节第 5 条）：** 兼容代码窗口编号标记。
- 版本策略落地：根包、桌面端与 Tauri 共用统一产品版本号，平台自有库按 `REL-4-C` 自 `1.0.0` 起算；插件持续保持唯一 UUID、无版本号。

## 6. 登记表

当前开着的兼容窗口：**没有**（阶段一不留兼容期）。起点之后，每个窗口一行：

| 窗口 | 合同 | 旧 → 新 | 消费者清单 | 删除条件 | 负责人 |
| --- | --- | --- | --- | --- | --- |
| （空） | | | | | |

## 7. 已决与还开着的

已决：起点不早于第一个装到开发机之外的 `1.0.0` 正式版；开发前阶段零存量用户、零旧 Home 保留、零数据迁移、零读时兼容、零开发金样，且彻底去除插件/Skill/Character 版本号与休眠期全量升级连续性引擎（Plan A），只守最小 `C-12` 底线（单 Home 独占写锁、`CREATE TABLE IF NOT EXISTS`、云同步多端冲突出口）及跨设备同步 Postel 宽容读。

还开着的：
- 1.0.0 对外发布那天把版本号、日期和提交写进本文顶部，把第 3 节标为已结束并启用第 4 节及 `REL-4-C` 平台库最小增量步骤。
- 第 4 节第 5 条与第 5 节里标了「提议」的两处，在 1.0.0 启用前经用户确认。

## 8. 历史归档记录

2026-10 ～ 2026-12 开发前阶段一的各批次合同变更流水账已完整归档至 [`docs/archive/contract-changes-prerelease-log.md`](../archive/contract-changes-prerelease-log.md)。
