# R/N 线交接（2026-12-06，交给 K 线）

统筹 12-06 让本线立刻收尾：改动都推到各自分支，不并公共分支。之后由核心线把它们并进 `batch/113-final`。

## 分支和最新提交（都已推到 origin）

| 分支 | 最新提交 | 内容 | 状态 |
| --- | --- | --- | --- |
| `n/113-5-knowledge-db`（#2684） | `ad0a7ac2de` | 删掉 `knowledge.db`：卡片、用量、读取记录三张表放进 `home.db` 的 home 块；卡片的全文索引放进可重建的 `search.db`；三方共用 `openSearchStoreDatabase` | 评审意见已改完（核对用同一快照，签名用卡片编号加正文哈希；残留数据下次打开时对出来清掉；inventory 文档已改）。全量测试 run 47647755671 有两条失败，见下文 |
| `n/113-5-feed-web-query`（#2697，草稿） | `faf3c17044` | Feed 的 web_query 改走本人设的默认网页搜索源（`runWebSearch`），再用公网「读取链接」读取器读正文；读几页由插件在 `read_pages` 里声明（Feed 填 3）；删掉 `createAnySearchRuntime`、`search-query-routes.ts`、`search-evidence-runtime.ts`，SEL 只剩 RSS | 安全评审的修复已提交，但**没构建、没测试**，见下文 |
| `r/113-sync-namespace` | `b5fd21d95e` | 同步命名空间（BLIND-11 的后半段） | 本地做完后今天才推上去，**还没开 PR**。PR 正文草稿在笔记 `r-blind11-namespace-1205.md`。原计划是等 #2656 合入后，merge `origin/main` 再开 PR |

## 没跑完、或者没跑的测试

1. **#2697 最后一个提交 `faf3c17044`**（去掉 10 条截断、补内网用例）：完整构建跑到一半就停了。**构建和下面这些测试都还没跑过这次改动**：
   - `tests/anysearch-single-owner.test.ts`（新增 C-04 内网/跳内网用例，夹具 `tests/fixtures/source-network.ts` 加了 `result` 选项）
   - `tests/web-search-default-source.test.ts`（新增 count 25 的断言：DeepSeek 照 25 要，Brave 按 20 要）
   - 改了合同（`WEB_SEARCH_MAX_RESULTS` 已删），所以还要跑 `pnpm health:check`、`pnpm boundary:check`，以及 `feed-runtime-plugin`、`security-invariants-plugin-source-pull`
   
   上一个提交 `26aa52dd2d`（重命名 `read_pages` 之后）已经全过：health:check 七道护栏、boundary 检查、9 个相关文件（feed-runtime-plugin 85/85、plugin-source-pull 15/15、anysearch 10/10、web-search-default-source 20/20 等）。
2. **#2684 全量 run 47647755671 的两条失败：**
   - 「Home 存储登记列出全部个人库……」：是删 knowledge.db 带来的预期变化，`ad0a7ac2de` 已经把 `knowledge` 从名单里删掉，本地 15/15 通过。
   - `tests/inbox-evaluate-reads.e2e.test.ts`（BFP-01，CDP 超时）：**和本 PR 有没有关系，还没定论。**
     - 另外 8 次失败的全量（其他分支）里都没有它。
     - 但它在 #2684 head 上本地也失败（`Runtime.evaluate` 30 秒超时，当时机器 4 个槽都满）。
     - 在合入基线 `db1dc1f421`（不含本 PR）上做的对照测试，跑到一半就停了，临时工作树已经删掉。
     - 卡片库在每个 Host 只打开一次（`knowledge-actions.ts:186`），我暂时没看出它和本 PR 的关系。下一步：在 `db1dc1f421` 上构建后跑这条测试；基线上也失败，就说明无关。
3. #2684 的完整测试，需要在评审修复之后重跑。

## 还没做的活

- **两张总览表合成一张**（只保留 `molis_overview_rows`，删掉 `plugin_overview_rows` 和 `table: "main"` 这条路径）：要等 S 线把 feed/goals/inbox/schedule 迁出 `molis-work.db`，再等 #2641、#2654 合入。见笔记 `n-113-5-search-dedup-survey-1206.md` 第 2 项。
- **namespace PR**：上表第三行。
- **#2684 的跟进项**（已写进 PR 正文）：`openSearchStoreDatabase` 判定损坏就删文件，不管同进程里别的连接还开着。要改成在 Host 唯一写锁内重建，`search.db` 就得只有一个连接主人。
- #2697 和 #2627 改了同几个文件（本地宿主 README、`index.ts`、`plugin-source-pull-service.ts`、三语词表），谁后合谁 merge。

## 已经定下的口径

- **Feed 网页查询**用本人设的默认搜索源。用户原话：「改用我选的默认搜索源（推荐）」。默认源用不了时，这次同步记为失败并说明原因，不会改用别的来源。
- **网页正文**用宿主的公网「读取链接」读取器读，守 C-04。读几页由插件声明，平台不写死（统筹裁定 A）。
- **请求字段叫 `read_pages`**，不叫 `pages`，因为「平台不点名插件」这道护栏会把字符串 `"pages"` 认成 pages 插件。
- **平台不截断搜索条数。** 搜索服务自己有上限的，由集成声明 `max_results`（Brave、Tavily 都是 20）。回执如实记录要了几条（`requested`）、回了几条（`returned`）。`web_search.query@1` 的 count 原来大于 10 会被拒，现在放行（由拒变放）。
- **`canonical_url` 记搜索结果的原始地址。** 它是 Feed 去重的身份，而读取器的公开合同只返回请求的地址。每一跳都按 C-04 核对过。这条已写进 PR 正文。
- 网页查询不建 SEL 检索记录；同一个 `operation_id` 重试会重新搜。
- **knowledge**：`search` 不读知识事实。卡片字的索引只是 home.db 的缓存，可以删掉重建；零迁移。
- **home_layouts 同步口径**（回给 A 线）：照 `surface_corrections` 的写法，走个人配置通道，只在同一账号的设备之间同步。团队空间目前开不出来（`TEAM_SPACE_NOT_AVAILABLE`），以后要「本人设备」范围，得改通道登记。

## 工作树

`.claude/worktrees/r-113-sync-blind-ba4e46`，当前在 `n/113-5-feed-web-query`，工作区干净。
