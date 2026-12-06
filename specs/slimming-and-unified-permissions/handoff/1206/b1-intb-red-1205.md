# B1（#2622）对 INT-b 红项的复现与处理 · 12-05

在 `b1-work`（已合最新 origin/main 8ea6c7aa66）上逐个文件单跑。12 个红文件**全部能在 #2622 + main 上复现**，没有一项来自 #2627 或框区分支。

## 已修（断言没动，除非下面写明）

| 文件 | 原因 | 怎么修 |
| --- | --- | --- |
| home-library-declaration PLIB-11 | 分区库名单多了 coding | 有意改的：名单加 `coding`，注释写明 113 B1 |
| coding-subject-source A4-K | **真回归**：Coding 的「下一轮方式」放在私有存储（分区主库），会话在 Coding 自己的库，两处不再同一事务，失败时方式不回滚 | Coding 把下一轮方式搬进自己分区库的 `coding_next_configuration` 表，改方式与 updated_at 重新同一事务提交；表不进同步、无外键。测试的故障注入从私有存储改到 Coding 的库事务 |
| project-plugin-startup | 测试拿 Coding 代表项目组实例，Coding 已不在组里 | 组实例改用 Diff；「Agent 服务晚接、同一实例接着答」那段原断言搬到 coding-plugin-activation，在 Coding 自己的实例上检查 |
| home-background-completeness B2R-02 | 夹具按主库插件写 Coding 概览行 | 改经 Coding 自己的分区库写 |
| Sync Worker S-116 PCSYNC-15/22/23（S- 用例） | 夹具按项目库开 Coding 的会话 | 只改夹具：改开 Coding 在两个 Home 各自分区里的库；断言没动。本地没法跑（要 Rust/WASM），等 CI |
| coding-memory-learning MEM-V0-C2 | 崩溃夹具在项目组平台上拦截，Coding 的调用走它自己的实例 | 夹具改拦 Coding 自己实例的平台 |
| coding-companion-stages RAC-433/435/436/437/449/2682 | 测试项目不在 Home 里，走无 Home 路径，Coding 起不来 | 夹具给项目一个 Home（产品里每个项目都在 Home 里）；替换贡献的辅助函数同时装饰组平台和 Coding 自己的实例 |
| shelf-coding-results-platform W5-01-CODING-14 | 没启用 Coding 的项目，拒绝码从 `actions.dependency_missing` 变成 `actions.plugin_disabled` | 有意改的：Coding 现在对每个分区都登记，没启用时和其他自带插件一样答 `plugin_disabled`（W3-02-C 已定的码）。仍然拒绝，只是码变了 |

## 还红、需要统筹定的（产品行为上的缺口，不是夹具）

1. **Coding → Diff 的默认端口连线断了**（workspace-plugin-graph）。端口连线只在同一个平台实例里做（`bindDeclaredDefaults` 只认本平台在跑的来源）。Diff 的 `changeset` 输入默认读 Coding 的输出，Coding 搬进自己的实例后，产品里这条默认连线不再接上。要么平台把端口连线做成跨同分区实例（类似本 PR 的 `PartitionEvents`），要么接受暂时断开。
2. **Coding 安装崩溃或版本旧时的恢复**（plugin-route-operations、plugin-compatible-recovery-http）。原来在项目组里，崩溃的安装仍在组里，页面写「当前状态 crashed 不能直接启动」并可按「重试」恢复。现在分区实例启动直接失败（`plugin.state_invalid`），没有可重启的实例。按分区装配的插件都缺这条恢复路。
3. **Coding 的搜索动作从 MCP 上消失**（plugin-remove-reach PSD-01：`未知 MCP 方法 …coding.search.entries__v1`）。本人调用能通，MCP 目录里没有。原因还没查清。
4. **自带插件跟随构建版本**（plugin-upgrades 3 条）。测试拿 Coding 当例子，走无 Home 路径，Coding 不启动，所以旧安装没有升上来。要么换一个仍在组里的插件当例子，要么让测试带 Home、检查分区实例也跟随构建版本。后一种更接近产品。

## 无 Home 路径（`openHomelessPartition`）

注释写的是「测试用的独立库」，产品里每个项目都在 Home 里。删掉要改大约 47 处不带 Home 的测试宿主，加上 6 个直接调 `ensureProjectPlugins` 的测试文件，所以这次没删。这次只给 companion-stages 的夹具补了 Home。建议另开一项把这条路连同夹具一起删掉。
