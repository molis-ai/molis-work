# Worker首次部署与旧基线 · 阅读底稿

# 同步 Worker 增量审查

固定提交 30d83bb6d8d9f54885dd7d20f3117787511968e1。生产 HTTP 和定时入口是 [apps/sync-worker/src/lib.rs:3–10](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/sync-worker/src/lib.rs#L3)，直接委派给 [server/src/lib.rs:11–26](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/server/src/lib.rs#L11) 的 fetch 和 `server/src/sync` 的 scheduled。构建工具生成 `dist/index.js` 与其 Rust WASM；CI 的 Full sync-worker job 从本次源码构建并在 `examples/personal-sync-tools` 装锁定版工具后执行 `npm test`，包含 `apps/sync-worker/test.mjs` 和本目录所有 `*.test.mjs`。在前批已核的 CI 和本机只读分析之外，本批没有触发 CI、线上操作或 Full。

## 生产配置示例会在首次部署时启用维护

实际生产配置和测试云配置均明确清空 cron，配合手册要求先完成云端 Auth、文本和附件验收，再专门开启每小时维护。发给另一套安装的 [apps/sync-worker/wrangler.production.example.jsonc:2,10](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/sync-worker/wrangler.production.example.jsonc#L2) 指示按模板填写资源，却已经配置每小时定时。采用者按模板完成正常配置后，首次部署即登记维护。现行生产文件为独立配置，不能由此断言线上已提前启动或删除过数据。位置见 [apps/sync-worker/wrangler.production.jsonc:13–14](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/sync-worker/wrangler.production.jsonc#L13)、[apps/sync-worker/wrangler.test.jsonc:19–20](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/sync-worker/wrangler.test.jsonc#L19) 和 README 第 38–49 行。建议示例使用空 cron 并在旁说明验收后再启用。验收可本地核对模板首次部署配置和正式配置都无触发器，明确启用后才出现 17 分的计划。
 
## 当前基线与旧库拒绝

对两份正式 SQL 做了独立核对。内存 SQLite A 直接执行 `server/migrations` 当前全部文件，B 经 [apps/sync-worker/testing.mjs:8–19](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/apps/sync-worker/testing.mjs#L8) 的真实 applyMigrations 初始化。两库的表、索引、触发器及其规范化 SQL 共 69 个条目逐项相同，含 6 张 IM 表；两个历史 fixture 确实是 v4、v5，与 Rust 使用的 v1 检查结果分别为 0。测试初始化器的正则仅处理列出的 SQL 形式，但本次实际迁移无漏跑证据。不能把未来可能出现的 SQL 写法当成现行故障。运行 `bash <AUDIT_DIR>/验证/Worker定向执行.sh` 即可复核，脚本与原日志为 `mwa-workerfinish-sql.mjs` 和 `mwa-workerfinish-sql.log`。这验证 SQL 结构，并未执行云端 D1。

## 新设备能找到未手动固定的历史

P3，接口手册少写了一种能恢复的情形。README 第 81 行把历史目录描述成只列已固定的资产键。实际目录取显式固定与仍在自动保留期内的旧版本的并集，过滤已彻底清除或已过回收期的头，按键分页，每页 20 个。正常替换旧稿后，即使从未点过固定，另一台设备也能在历史目录发现这条记录。server/src/sync/history.rs:72–85 给出目录查询，server/migrations/0001_sync.sql:134–161 给出替换及快速编辑的保留条件。retention.test.mjs:205–221 已有使用旧完整嵌套图的独立 Worker 断言，包括列出资产、完整字节仍被引用和还原。

本次用内存 SQLite 运行生产的 server/src/sync/insert_event.sql 和从 Rust 实际读取的历史目录查询。连续保存同一篇合成会议记录 30 次，剩首末两个写入正文，30 个回执均保留，显式固定数为 0，目录仍返回该笔记，最新修订 30、自动保留版本数 1。第 156–161 行确实会在写入事务中删除五分钟内的中间稿，反证“只安排未来回收”的猜测。建议把 README 第 81 行改为“列出有固定版本或仍在自动保留期内版本的资产”。验收可用未经手工固定的普通笔记，更新后在没有本地恢复日志的设备上按目录查找。复核命令为 `bash <AUDIT_DIR>/验证/Worker定向执行.sh <AUDIT_DIR>/验证/同步历史无置顶.mjs`，输出在 mwa-workerfinish-history.log。这是生产 SQL 的本机行为，并未经过 Worker HTTP 或真实设备。

## 运行、还原和断言的实际边界

| 比对 | 所读事实 | 能支持的结论 |
| --- | --- | --- |
| 生产与测试配置 | wrangler.production.jsonc:1–32 用生产 D1/R2、独立限流、保留面板变量，未写明部署时的 Auth 模式。测试云配置 wrangler.test.jsonc:3–38 绑定独立域名、D1/R2、签名读取、云模式和定额。两者都启用调用日志并关闭 tracing。 | 从 Git 可判定配置表达的选择，线上实际绑定值与是否部署仍未知。 |
| 工程集成入口 | testing.mjs:21–58 直接组装 Miniflare，D1/R2 都不持久化，Auth 回应是合成的、定时事件由测试主动触发，默认打开永久清理。原 test.mjs 另建本地模式。正式入口 src/lib.rs:3–10 把 HTTP 与 scheduled 分发给同树 server。 | 用例确实可以覆盖真实 Rust/WASM 与受控资源的数据操作。它们的配置与实际 Wrangler 发布配置分别装配。 |
| 同版本执行记录 | .github/workflows/full-suite.yml:263–302 及 examples/personal-sync-tools/package.json:3–9 指明锁定工具、WASM 构建、两个测试文件入口。定向 Full 省去该作业。已有《同提交CI作业.tsv》和 workflow 底稿记录该 SHA 的队列 Verify 成功、push 的 Verify 失败，未见同 SHA Full Worker 成功记录。README 第 109 行有明确日期的旧测试计数。 | 本批只在测试槽运行基线和历史两项 SQLite 验证。此树缺少 apps/sync-worker/dist/index_bg.wasm 与 examples 下安装好的 Miniflare，未新增 WASM 用例执行计数。 |
| 旧库与回滚 | history.test.mjs:117–124 动态读取两个旧版夹具，断言请求被拒绝、未调用 Auth 且版本与预置行仍在。当前 schema.rs:12–33 只读 v1 标志。README 第 133–140 行描述停写、排空已接纳请求、保存 D1 时点及匹配 R2 代际与校验、单独资源先恢复再切换。 | 旧库不更写有真实断言。只有数据库也恢复不了已经删除的 R2 文件。仓内本机夹具并未完成线上停写排空或配对备份恢复演练。 |
| 恢复后业务可见 | runtime.test.mjs:59–92 读第三个临时 Home，检查原附件、冲突恢复和删备份后当前头仍在；projects.test.mjs:119–149,186–201 检查业务事务中途拒绝的回收状态，以及高序子项清除后另一项目仍收到新编辑；attachments.test.mjs:193–220 检查丢上传回复后的实字节、上限内分轮恢复和目标业务原子性。 | 这些断言使用对端 owner、持久业务表、原始字节及后续同步。它们能检出单次命令返回成功但目标状态错误。部分测试用直接 SQL 造旧时间或双端编辑，所以这些准备步骤不能证明真实等待或经 UI 生效。 |
| 输入与接收副作用 | coding.test.mjs:62–80 检查 16 份会话的完整计划、未发送草稿、原会话历史及合成模型仅 2 次调用；sources.test.mjs:32–39 检查 600 次编辑后的描述、历史和目标暂停；shelf.test.mjs:44–58 通过 action 检查文件/子文件字节及回收恢复。 | 这些是现有断言的具体主张。本批没有运行这些测试，也没有用真实模型或用户资料。 |

登记 28 个 Git 跟踪文件，均在应审范围，目录下没有 LICENSE；21 个是本批从部分阅读补到全文，7 个沿用同提交已有全文底稿。两项本机验证各自临时 Home、无网络。没有改动产品文件。

增补勘误。process-items.test.mjs:48 检查目标项目没有 Coding，然而从字符串读 plugin_id 永远得到 undefined。已用同一桌面项目目录：从真正的 codingManifest.plugin_uuid 对应注册项取得其 project_plugin_id，公开入口先建项目、添加 Coding、移除 Coding，再读出 [schedule]、[coding,git,schedule]、[git,schedule]。原谓词三次都为 false，直接 includes(Manifest UUID) 也三次 false；按注册键检查或先将成员解析成 Manifest UUID 后比对，都依次为 false、true、false。原示例假设 artifacts 可以作为成员，已由 docs/SSOT-MATRIX.md:150、modules/artifacts/src/artifact-provider.ts:1–9 与当前出货目录反证，成果库是 system.artifacts 平台提供方。移除该成员检查，保留第 51、52、54、59 行独立断言。详见 mwa-rootcasesfinish.md 和 mwa-rootcasesfinish-membership.mjs/.log；只证明测试识别能力。

同前缀复验脚本与原始输出为 mwa-workerfinish-membership.mjs、mwa-workerfinish-membership.log。在测试槽用临时 Home 单独复跑，结果相同。projects.ts:344 的返回类型是 ProjectPluginId[]，project-service.ts:131–145 只接纳项目目录注册键并持久化。修后正例可逐元素用 builtinPluginByProjectKey(key)?.manifest.plugin_uuid 比较 codingManifest.plugin_uuid，验证真实添加后必定识别成员，再检查同步目标。

同一事实另有端到端根用例 [tests/shelf-project-knowledge-http.test.ts:18–22,50–56](https://github.com/molis-ai/molis-work/blob/30d83bb6d8d9f54885dd7d20f3117787511968e1/tests/shelf-project-knowledge-http.test.ts#L18)。两个临时项目的目录均预期添加 `artifacts` 时返回 `catalog.plugin_not_found`，仍可通过平台成果库保存并读取所选材料。此处为当前提交源码交叉核对。
