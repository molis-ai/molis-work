# 系统搜索

在当前项目与个人范围里（本人按 ⌘K 时还有全部打开着的项目）搜索已接入插件的真实内容：经共同动作目录发现各插件声明的搜索来源，按各自版本维护可重建的本地索引，并只把调用者当前能读取的来源交给调用者。它不读取任何插件的私有库，也不另建权限。

包名：`@molis-ai/molis-work-service-search`。工作区内部包，通过仓库构建和 Host 装配使用。

## 一次典型调用

用户在工作台搜“预算”：Host 的 `search.query` 系统动作把调用者上下文交给 `SearchService.query`。服务用调用者自己的权限发现目录里的搜索来源（`molis.search.entries.v1`），对标记过变化或超过新鲜期的来源，以本机用户身份做增量同步（先比集合版本，再比每个条目的版本，只读变化的正文），在时间预算内查询索引，返回对象引用、摘要、命中位置与各来源状态。点击结果时 `search.open` 用原插件的对象读取器重新核对。

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/index.ts](src/index.ts) | `SearchService` 保留实例状态、生命周期与授权查询；同文件函数负责索引同步、正文读取、来源与状态投影 |
| [src/text-index-store.ts](src/text-index-store.ts) | 系统搜索的本地全文索引（写入、查询、重建） |
| [src/overview-index.ts](src/overview-index.ts) | 总览索引（`overview_libraries`、`overview_rows`） |
| [src/sel-storage.ts](src/sel-storage.ts) | SEL 的密封记录、AEAD 与密钥存储 |
| [src/references.ts](src/references.ts) | 可引用的对象：`findReferenceCandidates`（`search.references` 动作，按种类在调用者的项目里找、每个都向对象主人重读）与 `confirmReferences`（宿主在带引用的回答交给运行之前逐个再读，安全不变量 S-26）。上下文条的落点取候选也走这一对 |

合同在 `@molis-ai/molis-work-contracts/services/search`（消费合同与索引端口）和 `@molis-ai/molis-work-contracts/platform/actions`（插件实现的搜索来源协议）。索引持久化由本包的 `openTextSearchIndex`（[src/text-index-store.ts](src/text-index-store.ts)）实现，切分与开库用 `@molis-ai/molis-work-storage` 的公共部分，Host 装配在 [apps/local-host/src/search-actions.ts](../../apps/local-host/src/search-actions.ts)。

## 接入与边界

插件只声明搜索来源动作与对象读取器即可接入，Host 与本服务都不改。索引是派生缓存：可删除重建，不作为任何业务事实。

工作区依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`；外部依赖 `@adeptify/search-evidence-layer`（SEL 持久化，[src/sel-storage.ts](src/sel-storage.ts)）。

`SearchService.indexedCatalog` 为可信消费者提供同项目索引目录快照：同一 source/reader 规则过滤当前可用且同步成功的来源，缺 reader 时不交正文；返回的同步原授权检查须跨消费者的异步等待保留。提供方变化后旧快照拒绝，不由重新登记恢复；`unsettled()` 列出主人现在登记、但索引里还没有完整一遍的来源（Home 恢复或重建后的空索引、首遍未完、同步失败），目录里缺它们的条目不说明主人删了什么；知识目录仍归 Knowledge。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-service-search typecheck
pnpm --filter @molis-ai/molis-work-service-search build
```

## 开发要求

总览每页分别复核分区与字段授权。即使本页的候选行全部被过滤，调用方仍可用非空游标继续翻页。

- A collection revision permits reuse until a search invalidation from that provider and partition. An unversioned source or one that has not opted into search invalidation is listed again on the next read. Elapsed wall time does not make a versioned source stale.

- 负责：搜索来源发现、索引首次构建与增量比对、删除清理、失败与重启恢复、查询排序去重与聚合、按调用者权限过滤、打开前核对。
- 不负责：插件的存储与业务规则、对象正文的解释、权限的授予、可信身份的来源、会话与助理交互。
- 公开入口：`@molis-ai/molis-work-service-search`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/services/search`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`（总览行与插件写入用同一份 `checkOverviewRow` 再核）、`@molis-ai/molis-work-storage`（SQLite 连接与 `search/search.db` 的公共切分）。方向：只依赖合同、SDK 与存储底座；不决定业务状态（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 只经动作目录调用插件声明的动作，不读取插件私有库；来源由协议声明发现，不维护名单。唯一例外是总览索引（`src/overview.ts`，统一工作分区 §6.1，第 106 批）：它以只读连接（`SQLITE_OPEN_READONLY`）读插件在分区库里申报的总览表 `molis_overview_rows`，不起插件也不起分区的监督器；分区与安装由平台从读的位置盖章，插件写不了；插件写总览表时，宿主在它的事务提交前把那个库标为待读、提交后读一遍；同步写入或恢复同样只标待读；打开总览时只读待读的库，没读完的分区显示「还在读」。什么时候标、什么时候读归存储的 `derivedIndex`（`packages/storage`，113 第 20 项 S2），本包的 `OverviewService` 只管标记、陈旧判断、读一个库与清掉一个安装，不另设调度。
  - 总览谁能读是平台的规则（`overview-readers`）：本机本人读他现在能读的分区；个人助理只读本人授给它的分区与摘要字段，且与它此刻能读的取交集；项目 Agent、MCP、工作流、插件和委托调用一律拒。读前、交付前各问一次，交付只留两次都允许的分区与字段（`tests/security-invariants-partition-isolation.test.ts`）。总览表提醒列的时间交给到期登记表（`horizontal/scheduler`）。
  - 查询结果与摘要只来自调用者当前可用的来源；正文由读取器提供的种类还要求调用者能用该读取器。 等待索引之后、披露正文与定位信息之前，异步复核并同步尾检本次原 source/reader 授权；重新授权或新 reader 不救活旧请求（ACA005），个人空间仍核其原 owner 的 scope。
  - 范围 `everywhere`（BLIND-21）只给本人直接操作（`audience: "user"` 且 `isDirectHuman`），其余调用者 `actions.forbidden`，别的项目的结果也只对本人打开（C-11，`tests/security-invariants-search-cross-project.test.ts`）。其他项目只取 Host 的 `projects()` 里此刻打开着的，各自用 `indexer(projectId)` 给的本人访问去读、用那个项目自己的读取器核对（与个人空间同一条路 `reach`）；没打开的只在结果的 `projects` 里列名（`searched: false`），不为查询打开分区。
  - 建索引用 Host 提供的本机用户上下文，结果不随提问者变化；被停用的插件不在索引里留内容。
  - 一次同步失败不删除已有条目；删除只在完整列出之后发生。
  - 打开时对象读取器报错（已加密锁定、只有文件引用、暂时不可读，或插件自己抛的普通错误）只说明“现在读不到”：再问来源自己的完整列出，列出里仍有就返回 `unavailable` 并保留索引条目，没有才返回 `missing` 并移出索引。读取器报错的错误码与措辞都不作判断依据。本次调用已取消则直接拒绝，不再查存在性或删除索引；个人空间换到对象所在项目时也保留原调用的取消。
  - 请求取消只结束本次等待及私有读取。由 Search owner 持有、按来源合并的索引同步继续完成并可被下一次查询复用，不随某个 HTTP 请求断开而中止。HTTP 入口由 Host 绑定请求信号，正常响应完成不取消调用。
  - 索引可以整个删掉重建，重建后结果与删前一致。
  - 可引用的候选与提交前的复核用同一次读取：调用者的权限、对象主人的读取器（`resolveActionSubject`），索引里的条目、页面或模型给的标题都不算数；只给调用者自己项目里的与 Home 范围的对象。
- 改动后必跑：`node scripts/run-tests.mjs tests/system-search.test.ts tests/search-references.test.ts tests/security-invariants-object-references.test.ts tests/security-invariants-partition-isolation.test.ts`
- 相关手册：[docs/horizontal/search.md](../../docs/horizontal/search.md)、[specs/archive/system-search/spec.md](../../specs/archive/system-search/spec.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。

## Index coverage

The index stores complete authorized titles, summaries and bodies. It follows a range only while its subject and revision still match. Search ranks all matching, readable candidates before applying the caller’s result window. The catalog records whether an owner supplied partial content.

Overview refresh stages keyset batches from the owner’s read-only snapshot. Readers switch to the complete generation when it is ready. Full-text continuation seeks the relevance, date, title and document ID position in SQLite.
