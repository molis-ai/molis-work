# N 线 113-5 ⑥：搜索与知识索引去冗余，现状核对（12-06，只读，等统筹确认再动手）

基线 `origin/main@ea48f96147`，工作树 `.claude/worktrees/n-113-5-search-dedup`（分支 `n/113-5-search-dedup`，未改动）。对照：总规范 `D2-04`（第 440 行）、`D5-05`（第 443 行）、`S02`/`S03`（第 652–653 行）、`SLIM-09`（第 1401 行）；手册 `docs/horizontal/search.md`、`docs/horizontal/knowledge.md`。

## 全仓只有两张 FTS5

`git grep "USING fts5"`（排除测试）只命中两处：
- `packages/storage/src/adapters/text-search-index.ts:271` 中的 `search_fts`，位于 `{home}/search/search.db`，可重建。
- `packages/storage/src/adapters/knowledge-cards.ts:22` 中的 `knowledge_cards_fts`，位于 `{home}/knowledge/knowledge.db`。

外部会话（`horizontal/sessions`）、记忆和工作目录都没有第三套全文索引。`knowledge.glob` 只是路径匹配器（`horizontal/knowledge/src/glob.ts`），不另建索引，也不另遍历目录。两边分词与查询计划已共用同一份实现：`knowledge-cards.ts:8` 引用 `normalizeSearchText`/`searchTokens`/`searchQueryPlan`/`relatedQueryPlan`，不重复。

## 去冗余表

| # | 重复的索引/管线 | 证据（文件:行） | 收成什么样 | 和在途 PR 重叠 |
| --- | --- | --- | --- | --- |
| 1 | **第二套 FTS5 和第二个库文件**：知识卡片自己建一个 `knowledge.db`，里面有 `knowledge_cards_fts`。`knowledge.search` 一次要查两套索引：系统搜索的 `search_fts` 加卡片 FTS。`knowledge.list` 的「相关」也要合并两边：`index.related` 加 `cards.related`。卡片的目录本来就来自 search 索引（`knowledge-actions.ts:192-197`）。 | `packages/storage/src/adapters/knowledge-cards.ts:15,17-33,86-90,137-155`；`horizontal/knowledge/src/index.ts:153-180,413`；`apps/local-host/src/knowledge-actions.ts:186,213`；`apps/local-host/src/home-stores.ts:89`（单列一个 Home 存储） | **删 `knowledge.db` 文件**。卡片、每日用量、读取记录三张事实表进 `home.db`（用现成的 Home 块机制 `registerHomeTables({ block: "home", owner: "horizontal/knowledge" })`，参照 `horizontal/mainline/src/store.ts:13`）。卡片全文索引改进 `search.db`：同一个文件、同一条连接、同一套分词，可以从 `home.db` 的卡片重建。`knowledge.search` 和「相关」改成在 `search.db` 里一条 SQL 查完。**推荐做法**：`search.db` 里放一张由 knowledge 喂数据的卡片索引表，search 自己不去读卡片这类知识事实，主人边界不变。**不推荐**：把卡片文字塞进 `search_fts` 当第三列，那样 search 就得读 knowledge 的事实。零迁移：旧 `knowledge.db` 直接不再打开。 | **#2641**（L1 分页，草稿）改 `knowledge-actions.ts`、`knowledge-http.ts`、`docs/horizontal/knowledge.md`。改的是条数上限，不是存储；同一文件相邻改动，谁后合谁 merge。**S 线**（`D3-02` Home 收为 4 块）还没开 PR；本项只用现成的 `home` 块，不新增块。如果 S 线要把 `search.db` 也收成块，可以接着收。 |
| 2 | **两张总览表**：插件分区库里的 `molis_overview_rows` 和分区主库 `molis-work.db` 里的 `plugin_overview_rows`。宿主为主库插件另写了一套写入、删除和计数的路径，索引读取时按 `table: "main"` 分叉。另外还有 `table: "attention"` 这条第三种来源。 | `packages/contracts/src/platform/plugin-overview.ts:17,23,76-81`；`packages/contracts/src/services/search.ts:289-293`；`packages/storage/src/adapters/overview-index.ts:142,160`；`apps/local-host/src/plugin-overview-service.ts:15,55-87`；`apps/local-host/src/partition-platform-services.ts:123,137,221-224`；`apps/local-host/src/project-database-schema.ts:75`；`horizontal/search/src/overview.ts:104` | **只留 `molis_overview_rows` 一张。** 删 `OVERVIEW_MAIN_TABLE(_SQL)`、`table: "main"` 分支、`forgetMainOverviewRows` 和宿主代写主库的整条路径。`attention` 来源保留，它是平台模块「等你处理」的投影，不是第二张插件表。**前提**：主库里还剩 `feed`、`goals`、`inbox`、`schedule`（以及 `modules/attention-resumption`）这几个用户，要等 **S 线 `113-4` ①把 6 个遗留插件迁出 `molis-work.db`** 之后才能删，现在删会断首页总览。 | **#2641**（总览改游标分页：`overview-index.ts`、`plugin-overview-service.ts`、`partition-platform-services.ts`）、**#2654**（六插件刷新：`overview-index.ts`、`plugin-overview.ts`、`plugin-overview-service.ts`）、**#2681**（`project-database-schema.ts`）都碰到这些文件。**建议排在 S 线迁库和 #2641、#2654 之后，本轮不动。** |
| 3 | **第二条 AnySearch 网页搜索通路**：内置网页搜索已经走标准 `WebSearchDriver`（`D5-05` 前两刀 #2432、#2537）。但 Feed 的「网页查询」来源拉取（`web_query`）仍走 SEL 运行时里另起的一套 AnySearch 引擎和查询路由，不认本人设的默认搜索源。 | `apps/local-host/src/search-evidence-runtime.ts:14,45-51,64-68,86-101`（`createAnySearchRuntime`）；`apps/local-host/src/search-query-routes.ts`（88 行，只服务这条路）；`apps/local-host/src/source-pull-intent.ts:25,36-44`；标准通路在 `apps/local-host/src/connector-web-search.ts:95-107,190` | Feed 的 `web_query` 改走 `connector-web-search` 的同一个入口，也就是本人当前的默认搜索源和同一个 `WebSearchDriver`。删 `createAnySearchRuntime`、`search-query-routes.ts`、SEL 里的 AnySearch 分流（`providerId === "anysearch"` 的组合运行时）。SEL 只留 RSS 来源拉取。这正是总规范 `B-15`「Feed 读取默认搜索引擎（联动 `D5-05`）」。**产品语义变化**：Feed 网页查询改用本人选的默认搜索源，而不是固定 AnySearch。B-15 已写明这个方向；如果要把这一条算作改产品语义，请统筹判断要不要再问用户。 | `B-15` 在总规范里挂 `113-4`，按分线表属 **H 线**（`B-01..B-16`），**归属要统筹定**：N 做还是 H 做。**#2627**（X-3 外装包，WIP）改 `plugin-source-pull-service.ts`、`web-search-actions.ts`，属相邻文件。 |

## 不在本次范围（列出来供统筹分派）

- `memory.db` 9→≤3 张表（`D2-06`）也挂在 ⑥ 名下，但代码在 `horizontal/memory`，按分线表归 A 线；不是搜索或知识索引。
- 系统搜索里平台定的业务上限：正文 `32_000` 字后半段丢弃、`MAX_CANDIDATES = 400`（`S02`）。这是限额，不是冗余，和 L1 分页线（#2641）同类。
- `search.db` 自己的 `SCHEMA_VERSION` 不一致就整库重建（`text-search-index.ts:256-273`）。它是可重建缓存，不算版本拒收；是否随 113-8 去版本，由 Z 或 G 线判断。

## 建议的施工顺序

1. **先做第 1 项**：本轮只动 `packages/storage`（knowledge-cards、text-search-index）、`horizontal/knowledge`、`apps/local-host/src/{knowledge-actions,home-stores}.ts`，加上手册与 README。和 #2641 只是同文件相邻；谁后合谁 merge。
2. 第 3 项先请统筹定归属和是否算改语义，定了再做，可以单独一个 PR。
3. 第 2 项等 S 线迁库和 #2641、#2654 合入以后再做。
