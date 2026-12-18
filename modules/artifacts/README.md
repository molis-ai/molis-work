# 交付物身份与版本

保存两套固定版本：成果库（人要留存、引用的版本）与过程项（插件之间交接的数据），各自带身份、版本、内容引用、隐私范围与生产者信息，让它们能被精确引用和读取。

包名：`@molis-ai/molis-work-module-artifacts`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

ArtifactsModule（成果库）与 ProcessItemsModule（过程项）通过 query/commands 发布和读取；每一版有自己的 `version_uuid`，成果库以外一律用它引用；`artifact_id`（成果线）和 `version`（第几版）只用于显示和分组。成果库的每一版都是指向正文的引用：插件自己存的版本在这里只有索引行，从主人重建；本人导入的文件和从工作资产包还原的版本，正文由成果库自己放在 Home 的存放处。只有过程项在行里存规范化的 opaque JSON。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | ArtifactsModule、ProcessItemsModule |
| [src/service.ts](src/service.ts) | 身份与版本写入规则 |
| [src/content.ts](src/content.ts) | opaque 内容处理 |
| [src/repository.ts](src/repository.ts) | 记录与查询 |
| [src/replication.ts](src/replication.ts) | 个人空间内嵌固定版本的可移植协议、校验与原子恢复 |
| [src/replication-journal.ts](src/replication-journal.ts) | owner 选择业务表与稳定标识，Host 注入通用事务队列操作 |
| [src/library-bodies.ts](src/library-bodies.ts) | 成果库自存的正文和超过 6 MB 的导入原件：资产编号（`libraryBodyUuid`、`libraryOriginalUuid`）、资产该怎么登记，以及同一成果线的写入轮流来 |
| [src/owner-versions.ts](src/owner-versions.ts) | 主人自存版本的索引行：从主人的固定版本算出登记内容与成果线编号，从主人重建、不同步 |
| [src/sync-content.ts](src/sync-content.ts) | 成果库同步的编码：成果线带着成果库自存的正文和大原件作附件，读出时核对摘要和大小，收到时先存正文再写行 |

可对照现有调用方 [plugins/native/goals/src/plugin.ts](../../plugins/native/goals/src/plugin.ts) 阅读装配方式。

## 接入与边界

导入回执的 `text_available` 只由本次固定版本的正文推导。原件保存成功可以没有正文（音视频只保存原件，不转写正文）；消费者必须据此判断是否读到正文。失败后重试仍走同一导入、同正文版本复用（QEA-27/28）。

`artifacts.import.file/external` 的 `warnings` 为绑定了 Workbench 词包的 `OwnedTextRef[]`，页面在显示时翻译。导入的固定成果写 `IMPORTED_DOCUMENT_SCHEMA_VERSION`（1），正文里的警告只存键与参数。开发前阶段没有旧格式要兼容。验收见 [QEA-79/80](../../specs/quality-experience-audit/spec.md#第三十四批导入警告按显示语言呈现固定版本保留原文qf-15)。

平台不解释 Plugin 自定义 payload，也不凭旧字符串虚构 Artifact。个人范围是默认路径，Team 共享需要授权；缺少兼容消费者时仍可作为 opaque 数据读取。

个人同步按身份打包全部固定版本：过程项带着内容，成果库只带自存正文的版本（引用），正文作附件。`createArtifactReplication` 与 `createProcessItemReplication` 复用同一个私有版本引擎，按 `visibility`（`'library'` / `'internal'`）读写合一的 `artifacts` / `artifact_versions` 表（D2-01）；过程项不因同步进入成果库。`validateArtifactReplication` / `validateProcessItemReplication` 为可信 Host 在创建目标项目之前校验完整内容，校验本身不写库。两集合各自选择、各有日志和游标，不使用生产者名单猜测覆盖。

成果的 `createArtifactSyncContent` 把成果库自存的正文和超过 6 MB 的导入原件作为这条同步事件的附件（私有 R2 引用），一条成果线总是这样传，没有自存正文的行不传；过程项经共同 JSON/R2 codec 携带完整正文，最终均交回本 owner 事务恢复。同版本正文、来源身份和历史时间不能覆盖，归档/不可用变更经过 owner 命令并记录事件。外部内容引用和设备 file/blob 链接仍拒绝；完整聚合最多 100000000 字节，网络元信息仍受 512 KiB 限制。恢复不安装或启动生产者，不为固定计划补审批。数据库收发游标与队列仍归通用同步层；本 Module 不发网络请求，也不解释插件私有草稿。

由 Local Host 装配数据库与协作端口；跨 Module 协作使用公开 Contract，不从另一 Module 深层导入实现。完整依赖见 [package.json](package.json)。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-module-artifacts typecheck
pnpm --filter @molis-ai/molis-work-module-artifacts build
```

已有行为示例与回归：[artifacts-module.test.ts](../../tests/artifacts-module.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/artifacts-module.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

## 开发要求

- 负责：成果库与过程项的身份、版本、类型、内容引用、范围与来源。
- 不负责：插件实现、跨对象关系、传输回执、插件私有草稿。
- 公开入口：`@molis-ai/molis-work-module-artifacts`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/modules/artifacts`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（只取 `whole-units` 的整字截，与其它层同一份规则）。方向：只依赖 contracts/modules、contracts/services、kernel 与公开 SDK；不导入另一个 Module 的实现或 Store（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - Repository 只由包内装配；成果与过程项的 Module、service/query/commands 不提供 `repository` 成员，调用方通过业务服务发布和读取固定版本。
  - 错误由本包声明并抛出共同 `ActionError`，Host 不注入错误工厂；现行码、消息、详情与响应分类随 owner 保持。
  - 同一成果线、同一版号的相同重放幂等，不同内容不能覆盖；不维护 canonical head。
  - 成果库的版本一律是引用（第 111-3b 批）：主人自存的版本，或成果库自存的正文；`artifact_versions` 的建表约束只许过程项（`visibility = 'internal'`）在行里存内容，登记时内联的成果拒 `artifacts.artifact.content_invalid`。
  - 没有兼容消费者时仍能保存、同步和重放。
  - 版本的生产者（`actor_id`，记为 `created_by`）与归属（`owner_actor_id`，缺省为生产者）分开。装配时给了 `homeOwner` 的 Home 里，个人成果一律归这个人：已存的、归在某个行为者名下的身份读作这个人的，不迁移；给个人成果写别的 owner 报 `artifacts.artifact.owner_invalid`。`team_project` 与过程项不适用。
  - 只有用户在插件里明确共享，或 Team 插件已获授权，才能注册 `team_project` 版本。
  - 事件日志（`events` 表）是 storage 的：事件追加和读游标都经装配时传入的 `appendEvent`、`eventCursor`（宿主传 storage 的日志函数），包内不写 `events` 的 SQL，`pnpm health:check` 的 `table-owners` 门禁守着。
  - 写入一个成果或过程项版本后，本进程里看同一个库文件的观察者会被告知（`committed.ts` 的 `onVersionStoreWrite`，W4-09）；写在别人开的事务里时，等那个事务结束（提交或回滚）再告知，观察者自己读日志判断有没有新东西。别的进程写的不告知，由观察者的低频兜底读到。
  - 一个项目库只有一份成果服务：`projectVersionStores(options)` 按项目库缓存一对 `ArtifactsModule` 与 `ProcessItemsModule`，Host 里要成果服务的地方（项目 Runtime、已装插件的宿主、Feed）都取它，事件追加、`homeOwner`、已声明类型的检查只接一次，先到的调用方的端口为准，后来的只补它没给的。源码里 `new ArtifactsModule(` 只在这个工厂和恢复用的 `restoreVersionStores`（单独一对，不进共享缓存，其 `declared` 检查是唯一允许收下本项目没装的产出者的，S-81）里出现（`tests/project-version-stores.test.ts`）。
  - 插件读自己产出的成果（`content` 对自己产出的版本）与过程项同一条身份口径（`plugin-operations.ts` 的 `ownsRecord`）：记录的 `producer_plugin_id` 与 `producer_binding_signature` 必须同时等于调用方 Manifest 的插件 UUID（平台给每个版本盖的绑定就是生产者的 UUID，决定 70），绑定不是这个 UUID 的记录读不到，拒 `artifacts.plugin_denied`；成果库的类型名称同样只向绑定是生产者 UUID 的版本借（`apps/local-host/src/artifact-display-words.ts`）；过程项的个人版本另比 owner（记录它的行为人），成果的个人版本归 Home 的人，不比记录者。身份取自调用上下文，不取输入。
- 改动后必跑：`node scripts/run-tests.mjs tests/artifacts-module.test.ts tests/artifacts-actions.test.ts tests/plugin-artifact-client.test.ts tests/personal-artifact-owner.test.ts tests/plugin-platform-composition.test.ts tests/security-invariants-process-items-sync.test.ts`
- 相关手册：[docs/modules/artifacts.md](../../docs/modules/artifacts.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/modules/artifacts.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。

“被谁引用”按声明链接种类（Manifest `artifacts.links`）的插件分组，输入、产出及提议均由声明方的 `link_subjects` 动作以当前调用者身份给出名称和打开位置；答不出名称时只显示对象id，未识别的其他引用仍计数。平台成果界面消费这个模型，事实与权限仍由各自owner管理。
