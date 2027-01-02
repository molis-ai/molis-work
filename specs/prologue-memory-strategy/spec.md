# Prologue 记忆策略与 Molis Work 接入

状态：2026-11-14，Memory P0 经 [#2020](https://github.com/molis-ai/molis-work/pull/2020) 合入 main [`f972bc9e1`](https://github.com/molis-ai/molis-work/commit/f972bc9e1ea903dd929eb017a02a03675a3325b2)，采用上游 Prologue `770a2e27`（#113）。[Verify](https://github.com/molis-ai/molis-work/actions/runs/43467525137)、[Linux 全量 32/32](https://github.com/molis-ai/molis-work/actions/runs/43467505571) 与 [队列 Verify](https://github.com/molis-ai/molis-work/actions/runs/43476365580) 均通过。BL-1072、BL-1073 保留未达标结果；BL-1076 按用户决定视作通过，完整本人走查留后续。

补充状态（2026-11-15，第 31 批 Memory P1 与合后复查收口）：按用户 2026-11-14 决定冻结 P1 短合同并在第 31 批落地 MEM-10、MEM-11、MEM-19（连同 MEM-22、23、34、40 的 P1 部分、决定 42 的通用关联对象引用 `objects`，以及上游 `molis-prologue#121` 的空 `resident` 零读取零授权回执），2026-11-14 采用基于公开 main `4493a5eb` 的 Memory P1 提交 `4a4d1d3c`；2026-11-15 合后复查 #2087 换入公开 main 官方包 `3825662d16e04f8f1163bb840f2ce1eefc3d6d43`（`molis-prologue#122` 与 `#123`）：① SDK 历史每条记忆默认保留最近 20 版计数快照（`config.memory.maxRevisionsPerEntry` 可配，无时间裁剪且纯状态切换不挤掉正文版本），盖住跨多日记忆整理（Dreaming）自动改动的可撤销期，被裁掉的版本（`version <= prunedThroughVersion`）明确以 `MEMORY_REVISION_PRUNED`（Molis 映射为 `memory.conflict`）拒绝恢复，且在多次纯状态切换后仍保有非空当前投影并同步裁剪账本旧行；② 权威正文与历史正本快照只由 Prologue SDK 的单条密文记录唯一持有（`MEMORY_ROW_SHAPE = 9`；变更流、配对、候选的显示/提案副本不是第二事实主人，见 BL-memory-p1-residuals），Molis `memory/memory.db` 在阶段一保持基线版本 2，`memory_revisions` 只留 `{ version, change, by, at }` 四键归因；2026-11-15 #2087 升到第 3 版（`2 → 3` 原位清洗既有 `memory_revisions.body` 与非 `pending` 的 `memory_markers.body`，现行读取严格只认四键）；③ Molis 信封保持版本 1（`MEMORY_PACKAGE_VERSION = 1`）并携带严格校验的 `state`（`disabled`/`paused`）与 `applies.objects`；11-14 短合同要求内嵌 SDK Export v2（`MEMORY_EXPORT_VERSION = 2`）并支持分批导入，但产品层当前仍未内嵌/未接 `maxEntries`（待用户决定，BL-memory-p1-residuals）。适用条件由 `goal_ids` 切为通用对象引用 `objects: { plugin_id, kind, id }[]`，未知版本、损坏状态或已退役 `goal_ids` 形状在写第一条前整包拒绝；④ #2087 补：每条自动改动（自动记住与整理维护 `auto_*`）均记录结构化策略标识与版本 `policy`（`policy.memory.gate`／`policy.memory.upkeep`）及触发证据 `trigger_evidence`，并在遗忘、整范围遗忘、恢复保留裁剪与撤销删除时同步从 `memory_changes` 与 `memory_markers` 擦除。PR #2087 正文称用户当次明确指令；未找到独立决定记录，待补。

**MEM-11 边界（2026-11-15 收口）**：SDK 侧 Export v2（`MEMORY_EXPORT_VERSION = 2`）与 `maxEntries` 已具备，但 Molis 产品 `memory.export@1`/`import@1` 仍使用 `molis.memory` 信封 v1（保留 `state`、`applies.objects`、整包拒绝），不内嵌 SDK Export v2，也不暴露分批入口；是否要求产品层内嵌/分批，待用户决定并记 [BL-memory-p1-residuals](../backlog/BL-memory-p1-residuals.md)。

当前 P2 排期（2026-11-23）：P2-01～05 已排入 63A。62 供检索底座，63 冻结样本，64 消费，76 验长期效果。P2-06、广义语义召回和额外规模优化按触发条件推进。先核原文、现有记忆与 Dreaming 对下一次任务的差异，见 [MEM-75](#dreaming-comparison)。下列日期记录反映当时的决定。

补充状态（2026-12-22，[决定 113](../post-anticorruption-roadmap/reference/decisions.md#decision-113)）：用户定下召回终态：AI 看着卡片目录自己翻，自动召回去掉字面匹配，也不建记忆检索索引。落在 [`116-4`](../post-anticorruption-roadmap/reference/batches/116.md#batch-116-recall)，新旧对照过线才切换；下文 P2-02 里改进开轮字面召回的部分以那里为准。A2 批准的独立遗忘文件也不再单独存，116-2 并进本地待办表。

补充状态（2026-11-14）：用户要求对照 Anthropic《The components of agent memory》补记忆整理（Dreaming）、按需原文、召回语境与常驻层的方案并并入后续批次，写在 §15（P2-02～P2-06，MEM-64～76，未实施）；批次落点为拟定，改变决定 36 等处待用户确认（§15.9）。本次只改文档。

补充状态（2026-11-13）：用户同意补清 P2 的判断质量范围，并将「模型判断长期价值与不同表达的关系」归为 P2 的第一个具体改进方案（P2-01，见 §14）；阶段关系及后续范围见 §9.1.1–§9.1.2，进一步的质量审查见 §14.9。本次仅修改文档，未实施、未验证新行为，也未授权代码修改、真实模型评测或真实 Home 数据操作。这项 P2 文档补充不改变 P0 的验收结论。

交付范围：App 分支 `claude/memory-v0-adopt-6664-20261107` 通过 [#2020](https://github.com/molis-ai/molis-work/pull/2020) 交付。SDK 改动先合入上游 molis-prologue，再更新本仓库的采用包。下面各日期节保留当时的授权与结果，现状以本节和「收口执行记录」为准。

## 当前交接与 backlog（2026-11-07）

用户要求先提交已验证成果，未做到位的部分交由后续会话接续。当前组合已完成本地实现、定向工程验证和独立源码审查；SDK 247 项、App 149 项最新定向通过，证据和原失败见文末。最新 SDK 尚未正式换入 App，临时公开入口解析验证不能冒充正式采用；性能与完整 V0 不标完成。

本轮 SDK 本地提交为 `6664b9ca87aaff1994e8804b2d78e6bf6be245fa`（父 `6785a84b9cb168966f654e193b818c672cb459d1`，分支 `codex/memory-v0-closeout-delivery-20261106`）；App 本轮提交基于 `9a12bc8e75eb4d3ff54888d6a6c518dab70a37b3`，分支 `codex/memory-v0-closeout-application-20261106`。两个本地仓库分别位于 `/private/tmp/prologue-memory-v0-closeout-delivery-20261106` 与 `/private/tmp/molis-memory-v0-main-integration-20261106`；App vendor 仍为此前采用的 6785 来源。本轮只提交，不换包或运行新验证。

未完成交付的唯一清单为 [BACKLOG](../BACKLOG.md) BL-1071～BL-1077，分别覆盖正式 SDK 采用、原性能门、真实质量与全成本、原生 Linux 失败、后续跨主人动线、最终 App/本人验收及历史执行事故。BL-1075 沿 §10.3 的后续范围，不新增为 V0 门。本次本地提交不恢复换包、推送、CI/Full、180读或其他测量、付费及真实 Home 操作；不降低原验收，不把记录入 backlog 当作完成。以下按日期保留历史结果和授权，当前交接覆盖其中“仍未提交”的旧状态。

**前次正式测量状态（2026-11-06，保留历史）。** SDK 6785a84b 与 App 9a12bc8e 的获批180读已完成；1000条暖读中位数107.193ms，上限10.660ms，性能验收失败。后续批次、按范围查询/解码和暖读优化尚无新的正式成绩。旧 B1 原始答卷/同口径规模原件缺失仍保留，不能用历史摘要补造。

**前轮正式测量来源（保留历史）。** 2026-11-06的隔离树以 Molis main `c595ee97ffff5e4d5bade984f1e6dd226736b329` 为基线，承接原本地提交 `2de38b17` 及后续已审成果；318路径按当次明确批准作本地提交 `abdb74a9d647f545f187ab5903be77a2e3599017`，未推送。正式180读在该提交上完成；其后测量文档及本轮收束记录另行保留。已批准采用干净SDK `2a49a9826ef442c743eab8fb44a7594a7bbf52aa`（7918之上准确32路径组合），安装包与824个实际安装文件对应已核；没有整体采用Draft #108。以下原证据按其原来源和日期理解，不自动变成c7新整合树的最终证据。

当前已通过的限定工程链路包括：indexed 主/Builder 完整 Home 恢复、Session 终止和遗忘防复活、较新决定保留、关闭失败重试，以及显式 keyword 备用回执和重开。用户批准将同一遗忘清单改名为 `memory-forgetting-v2.json` 后，准确旧 715 CLI 在新合成 Home 的 snapshot/restore 均在发布前拒绝，原 Home、归档及 ledger2 保持；此结论只覆盖已验旧构建和支持入口。新版恢复相关 9 文件 108 项通过，旧 CLI 两条离线路径及先前六条入口证据分别保留，不拼成一次最终全文件通过。分类、历史、期限和管理的指定非空页面及工程证据按原日期保留，不扩大为完整产品或本人验收。

Assistant/Coding 跨主人回执与后续使用的本地接入已收束。人工接受已有候选已与自动学习用途分开，真实 failed 初始原件可以由本人认可，取消/归档/遗忘及 failed 补充输入仍拒绝；后续两业务读取、原 Work 续办与原 Goals 幂等、重开和隔离的指定工程路径通过。Goals 成功回执沿原结果卡提供当前项目说明入口，即使该轮随后因 Memory 撤权失败，也不依赖模型补答；真实点击、本人最小化助理、原正文及编辑器无遮挡的指定页面路径通过。这里只证明本地构建、非空合成 Home、loopback Provider 下的对应行为，不等于最终签名 App 完整实操、真实模型效果或本人验收。当前构建、对准确 c595 的健康/边界及资源门已有通过证据；workbench.js 为 1,102,527 B，本片必要 9 B 经独立评审及统筹授权单独登记，其它 50 项不变，Goals 入口没有新增资源增长。所有原失败日志保留，证据分轮列于末尾，不拼成 Full 或同轮全文件通过。

性能、真实质量、最终注入 token、全生命周期成本及完整产品/用户验收仍未结。本次获准的固定180次零模型读取已完成：当前 abdb74a9d＋SDK2a49 组合在1000条显式暖读中位数为159.404 ms、经验P95为173.934 ms，仍超过冻结上限10.660/14.330 ms。此前组合的中位数270.487 ms仅作历史观察；两次产品及SDK组合不同，不能把全部差值归于索引，也不冒充严格B1配对，旧原始件缺失仍保留。180次运行成功不等于性能通过，原报告和失败准备记录见末节；本批结束即停，没有追加样本。历史 Linux 问答卡原失败日志已取回，根因未明。旧源不可用且缺目标回执的移动已依用户决定停止自动续办、保留现存内容；未恢复已取消的旧库转换。额外提交、推送、合并、发布、Full、付费、真实 Home 和未授权 SDK 换包继续暂停。#1064 已合 main；#1101 于 2026-11-04 关闭且未合并，当前聚合成果本地保留，最终 PR 入口待交付阶段核定，不自动重开或推送。当前合同与依赖见 §13 及末尾，历史失败与证据按原日期保留，§9.2/§10 验收不变。

## 6664 隔离采用并入 main（2026-11-09，用户批准第 1 步）

用户批准的范围：在隔离树里并入最新 main、干净打包并换入 SDK 6664，作一次本地提交，跑定向验证；不推送、不跑180读或其他测量、不跑 CI/Full、不付费、不碰真实 Home。本节只证明工程验证这一层，不是产品实操通过，也不是用户本人验收。

- **位置。** 隔离树 `/private/tmp/molis-memory-v0-adopt-6664-20261107`，分支 `claude/memory-v0-adopt-6664-20261107`，从 App `51c77e734` 起，并入 main `c792368608271d961a4085fe2224146b3a7fee62`（领先原基线 c7b658428 共 16 个提交）。证据与脚本在 `/private/tmp/memory-v0-adopt-6664-20261107/`。原树 A（`51c77e734`）与 S（SDK `6664b9ca`）原样保留。
- **合并。** 共 22 处冲突。宿主恢复、目录与系统 Agent 一侧取 main；Memory 的遗忘清单、回执和 Coding 推迟写配置的语义保留；存储改用 main 的 `openBaselineHomeSqlite` 与存储空间标记。测试发现 3 处合并回归并已修：`inspectMemoryLedgerSnapshot` 自动合并后引用了不存在的 `options`；有 `storage-space.json` 的新 Home 被 `initializeMemoryForgetting` 误判为非空（`memory.forgetting_invalid`）；恢复保留时快照库没有带上 journal 的存储空间（「快照库的空间归属与 Home 不同」）。
- **换包。** `vendor/prologue-sdk/prologue-sdk-0.0.0-rc.1-memory-p0.tgz` 换成 6664（树 `60a63ecc`）的干净打包：1,424,552 B，SHA-256 `ed6d0b584fe3a7c950e74a524f4fa88bfd64856283b50623bbf6fd74014fbb8a`。两次独立打包逐字节相同；相对 6785 有 824 个文件，改 18 个，无增删。`.sha256`、`.provenance.json`（`previousArtifact` 保留 6785 完整记录）、README 与 lock 完整性同步；离线安装后 824 个实际安装文件与包内逐字节相同，仅一份 SDK。SDK 远端 main（ccafbb74）落后 6664 七个提交，6664 尚未推送。
- **编号。** main 已用 BL-1054～1057，Memory 的 backlog 行从 BL-1054～1060 改为 BL-1071～1077，本文与 `specs/README.md` 同步。
- **验证。** SDK 12 文件 247/247 一次通过（隔离 HOME）。完整 `pnpm build` 退出 0（Swift 包需在用户终端构建，见下）。App 43 个定向文件（Memory README 必跑、`home-restore-*`、快照内容、Coding 与存储相关）一次跑完 42 个通过；未过的 `tests/coding-runtime-regressions.test.ts` 有 2 项（SDK 后台读取失败保留上次命令观测；激活时续接持久化的 SDK 等待），都是 15 秒内等不到命令审批。同一环境下干净 main `c79236860`、合并前 `51c77e734` 与候选各跑一次，三者都是这 2 项失败、其余 6 项通过，所以不是这次合并或换包引入的；根因未查，该文件不在 `tests/quarantine.json` 和 CI 产品子集里，main 的 CI 也看不到它。
- **门禁。** 边界 64 包通过；contracts/SDK 公开 API 快照与动作合同快照无变化；页面资源通过：coding.js 304,173 B（+6,496）、workbench.js 906,427 B（+21,132），都在原批准增量 +6,499 / +27,407 之内，按新基线重写 `APPROVED_CEILINGS` 这两项。巨大单元按实测重记 AssistantStore 282 行/40 方法、`openMemoryLedger` 204 行。提交前的健康门以 c7 为 merge-base，只用于找冲突；提交后对 `c79236860` 重跑的结果见下一条。
- **提交后的健康门。** 作本地合并提交后，经真实构建槽跑 `node scripts/check-health-gates.mjs --base github/main`，对 merge-base `c79236860` 通过。巨大单元的变化都已登记实测值；公开 API 有 4 个快照文件相对 main 变了（contracts 的 `platform/actions`、`platform/plugin`、`services/agent-host`、`services/memory`），都是 Memory V0 原有的合同改动，开 PR 时要按 `docs/system/CONTRACT-CHANGES.md` 写清对插件和调用方的影响。
- **执行事故与环境限制。** 设置 TMPDIR 后机器槽目录跟着移动，第 2～4 次构建和第 1 次健康门没有排进真实队列；发现后用 `MOLIS_WORK_SLOT_DIR` 指回真实目录。会话沙箱里 SwiftPM 嵌套 sandbox 失败、回环连接被拒（EPERM/代理 403），所以完整构建和 App 用例在用户终端里跑；关掉 SwiftPM sandbox 的绕过被拒后没有再试。干净 main 构建排队时，构建槽被另一会话卡住 28 小时的 P-1 基线构建占着，经用户同意按 pid 停掉。
- **性能（推断，未测）。** 证明缓存 `AuthenticatedEnvelopes` 每个 Host 默认 1024 条、16 MiB，先进先出、命中不刷新；超过 1024 条的整表扫描可能每次都冷。只影响速度，不影响正确性；App 没有配置 `memoryObservationCache`。按当前合同（每次读全字节、逐读授权、752 条回执），1000 条暖读中位数到 10.660 ms 的上限可能达不到，由用户决定性能门怎样处理后再做第 2 步。

## 6664 接入后的唯一180读（2026-11-09，用户批准第 2 步）

用户选了性能门的 B 路，并批准先在合并提交 `19a147808` 上按原工具跑一次 180 读。在用户终端执行一次：Node 24.14.0 / pnpm 11.9.0，原 `scripts/memory-evaluation/scale.mts --b2` 入口，构建、浏览器双机器槽，新建短 TMPDIR `/private/tmp/mv0-s180-1EkQBc9q`，0 模型、0 付费，没有碰真实 Home。脚本带一次性 `started` 标记，没有重跑。前后预检逐字段相同，`ready=true`，工作树都干净，进程退出 0。原件在 `~/Documents/Molis-Evaluations/memory-v0/2026-11-09-adopt-6664-read/`，其中 `independent-recount.json` 是从 180 条原始样本重算的结果，与报告的汇总完全相同：9 个合成 Home，3330 条 seed，180 次读取，180 个唯一回执，失败 0；B2 每次读取都是 2 次 list、返回 8 条，三档 list 合计返回仍为 9 / 76 / 752 条。

| 条数 | B2首读中位数ms / 原上限 | B2暖读中位数ms / 原上限 | B2暖读经验P95 ms / 原上限 | 原门 |
| --- | ---: | ---: | ---: | --- |
| 10 | 2.607 / 6.264 | 1.888 / 5.227 | 2.376 / 5.303 | 三项通过 |
| 100 | 4.812 / 15.304 | 3.445 / 5.794 | 4.167 / 6.168 | 三项通过 |
| 1000 | 28.094 / 79.721 | 22.283 / 10.660 | 26.839 / 14.330 | 首读通过，暖读两项失败 |

1000 条暖读中位数从上次（9a12＋6785）的 107.193 ms 降到 22.283 ms，约少 79%；这个变化来自整个组合（main 并入、App 读取批次和 SDK 6664），不能全记在 SDK 证明复用上。仍超原门，**MEM-38 未通过**。负载前后为 3.66/2.43/2.15 和 4.29/2.77/2.28，只是起止观察。和以前一样，这只测 MemoryService 显式召回，不是 SDK 任务召回或最终 Context 时延，旧 B1 原始样本仍缺。按 B 路的配对测量见下一节。

## 性能门 B 路：配对测量（2026-11-09 用户批准，阈值已冻结）

用户 2026-11-09 批准本节方法，第 4 条阈值按建议冻结：Context 组装增量暖读中位数 ≤ 30 ms、暖读 P95 ≤ 50 ms、首读 ≤ 100 ms。以后改方法或阈值都要用户重新批准；测量结果不能回头改这里。

目的：授权、完整字节、遗忘与当前性核对、逐项回执一项都不减，换一个公平且贴近用户等待的比较方法。批准之前不实施、不测量；批准后测一次，失败照记，不为变绿重跑或改阈值。

1. **两臂同机同日。** B1 = Molis `f6b2ff4bfba4f7ceb5aeaf95495a5e41fe85ea10` + SDK `753dbae8`（`prologue-sdk-0.0.0-rc.1-attachment-order.tgz`，从该提交的 vendor 取），工具取 `5e47ed2bc369c8c0123c651b4e2a70fa0e1f2665`；B2 = 当前候选 `19a147808` + SDK 6664。各自独立工作树、各自干净构建，Node 24.14.0，同一机器槽，按 B1、B2、B2、B1 交替各跑一次规模采集。开跑前核对两边规模计划（条数、副本、读取次数、查询、分布）逐字段相同；不同就停下来报告，不改工具去凑。
2. **显式召回只报告，不挡门。** 照原表给出两臂配对数值和差值。B1 读暖内存表、B2 每次全字节加授权，两者的差就是安全合同的代价，单独列出，不再拿 B1+5 ms 挡 V0。10 / 100 条仍按原上限记录。
3. **新的挡门指标：用户真正等的时间。** 在 1000 条记忆的合成 Home 上，用回环零成本模型测两项：SDK 任务召回耗时，和一轮对话从用户发出到模型请求发出的 Context 组装耗时；两臂各 3 副本 ×（1 首读 + 9 暖读）。这需要一个只测量用的薄入口，按评测改动单独评审，不改产品代码。
4. **阈值（已冻结）。** B2 相对 B1 的 Context 组装增量：暖读中位数不超过 30 ms，暖读 P95 不超过 50 ms；首读增量不超过 100 ms。任务召回耗时同场记录、只报告。
5. **补测缓存悬崖，只报告。** 证明缓存默认 1024 条、先进先出；B2 加一档 2000 条显式召回，只记录有没有掉成每次冷读，不挡门。

## 收口执行记录（2026-11-11 起，Memory 收口主会话）

本节按事项记新的事实，旧节不改。没有结论的照写未知。

### P0 收尾与验收边界（2026-11-13）

- **最终 CI。** 候选 `91f245873` 的 [Verify](https://github.com/molis-ai/molis-work/actions/runs/43467525137)、[Linux 全量 32/32](https://github.com/molis-ai/molis-work/actions/runs/43467505571) 与 [队列 Verify](https://github.com/molis-ai/molis-work/actions/runs/43476365580) 均通过，实际合入提交为 [`f972bc9e1`](https://github.com/molis-ai/molis-work/commit/f972bc9e1ea903dd929eb017a02a03675a3325b2)。上一轮在主干也已复现的 Feed 分页（FBR-07/FSS-35）和助理操作卡（AC-05）已修复；各自的 Linux 浏览器文件首轮 4/4、5/5 通过。
- **助理和 Agent。** 记忆列表回执最多 40 条，记忆正文合计最多 6,000 字。Assistant 与 Coding 的结尾复核使用各自登记并随 Run 冻结的提示词，进度说明沿用统一的回复语言规则。网关按动作声明的 JSON Schema 校验参数。声明了数组或标量的动作可收到相应值，声明为对象的仍只接收对象。批准卡按用户决定隐藏 `idempotency_key` 和 `user_confirmed`，其余字段保留，包括显式空值。
- **设置与清除。** 移动记录的浏览器回归断言原处显示目标范围。会话学到的长期条目只读展示，入口指向其归属的记忆设置。清除把会话记忆、来源指向该会话的长期记忆和待认可建议固定到同一个版本化预览。全部固定范围接受遗忘后才开始 SDK 清理。清除只处理预览中的条目。页面重开后按同一预览继续原操作。新的条目由下次预览处理。
- **候选。** 三处共用 14 天期限。本人认可与去重共用当前范围的候选读取结果，固定精确同文候选和原版本。原认可重试可续做作废。设置页在收到变更时空闲重读，标签页离开满 30 秒后回到页面时重读一次。未登记的后台候选到期见 [BL-memory-session-residues](../backlog/BL-memory-session-residues.md)。
- **本机验证。** 构建、动作及公开 API 快照、健康、包边界、密钥、64 项页面资源与双语首屏检查通过。合并后 17 个定向文件通过，另完成 Memory 包 18 个定向文件及独立的 SDK、外观与恢复验证。会话清除 13/13、记忆服务 28/28、会话管理浏览器 7/7、遗忘设置浏览器 9/9、Coding 问答卡 6/6、SDK 来源 79/79、Home 恢复后遗忘检查 14/14。Goals 66 张页面逐字核对，16 张只增加「本会话记忆」入口，严格复验通过。
- **BL-1071～1077。** BL-1071 的 SDK `770a2e27` 已随 #2020 合入。BL-1072 当时暖读增量 +31.1 ms，超过 30 ms；2026-12-23 [重测](#bl-1072记忆存储收敛后的重测2026-12-23)在上限内，但没接上产品现在的选法，仍不关闭。BL-1073 的最后一轮正式对照总 token 高 2.6%，对应 11-12 的 `677038240`。11-13 提示词的后续改动按用户决定记录差异，以工程验证结算。BL-1074 已由 [#2029](https://github.com/molis-ai/molis-work/pull/2029) 修复；原生 Linux no-fail-fast full suite [43546443501](https://github.com/molis-ai/molis-work/actions/runs/43546443501) 的 shard 21 首轮 `coding-question-card.e2e` 6/6，无 CDP 超时（同一 run 的 shard 7／17 是合并基线既有红，shard 26 的 `workbench-frame-container.e2e` 重试仍红，需在合并后的 main 上另核）；2026-11-14 删除 BL。P0 本机和最终候选的 Linux 首轮 Coding 问答卡均为 6/6。BL-1075 的 MEM-43/44 移至 V0 后。BL-1076 按用户决定视作通过，完整本人走查及第 9、10 行和第 12 行另一半保留在 [BL-memory-own-app-walkthrough](../backlog/BL-memory-own-app-walkthrough.md)。BL-1077 已关闭，历史真实 Home 影响中的未知部分保留。
- **上轮 CI。** 代码与测试头 `33f774307` 的 Verify 通过，共 27 项通过、2 项按配置跳过。首轮 Skill 委派发生连接重置，仅重跑该安全分片及汇总后通过。macOS 签名金样回放通过。[Verify](https://github.com/molis-ai/molis-work/actions/runs/43376738539) · [首轮失败分片](https://github.com/molis-ai/molis-work/actions/runs/43376738539/job/131725226583)
- **上轮 Linux 全量。** 代码与测试头 `33f774307` 的 32 个分片跑完，25 个通过、7 个失败。会话清除 13/13、会话管理 7/7、遗忘设置 9/9、助理候选卡 3/3、Coding 问答卡 6/6、SDK 来源 79/79、Home 恢复后遗忘检查 14/14 首轮通过。Goals 页面快照 70 项通过、2 项按原配置跳过。Golden Home 生成一致性 UPG2-02 首轮 41/42，自动重试通过。[候选全量](https://github.com/molis-ai/molis-work/actions/runs/43376728689)
  - 主干 `b81937325` 的 Linux 对照也复现 B27SRC-05（Coding 行高）、QA-033（Pages 查找）及跨位置呈现的 IUI-03、IUI-10（Inbox）。本机干净主干曾复现 Golden Home 的提示词使用记录差异。[主干全量](https://github.com/molis-ai/molis-work/actions/runs/43373326442)
  - 候选另报 Feed 分页 FBR-07/FSS-35、操作卡 AC-05、首页 Inbox RAC-214 和 WBR-24、助理原件 SSC-14、Coding 自动 Skill SKP-10。对应文件在本机候选和主干复验通过，干净主干的 Linux 首轮也通过这些用例。后续主干修复线也复现了 RAC-214 和 WBR-24 的首页 Inbox 等待超时。[Linux 对照补记](https://github.com/molis-ai/molis-work/pull/2020#issuecomment-6847038981)
- **本轮 Verify。** 并入主干 `6f6ac8d06` 后，代码与测试头 `b8aeb1386` 的 Verify 首轮通过，27 项通过、2 项按配置跳过，macOS 签名金样回放通过。本机 12 个定向文件通过，构建、健康、包边界、密钥、64 项页面资源和双语首屏检查通过。[Verify](https://github.com/molis-ai/molis-work/actions/runs/43388274533)
- **本轮 Linux 全量。** 32 个分片跑完，28 个通过、4 个失败。会话清除 13/13、会话管理 7/7、遗忘设置 9/9、候选卡 3/3、Coding 问答卡 6/6、SDK 来源 79/79、恢复后遗忘检查 14/14 首轮通过。上轮报红的首页、跨位置呈现、Feed 分页、操作卡和 Coding 自动 Skill 在本轮首轮通过。[候选全量](https://github.com/molis-ai/molis-work/actions/runs/43388049148)
  - 四个失败文件是 `golden-home`、`code-scale.e2e`、`assistant-strip-narrow.e2e`、`pages-find.e2e`。Coding 行高、助理窄栏额外的通知已读写入和 Pages 查找在旧干净主干的 Linux 对照复现。助理大段代码着色 VUX-33 的 0 帧断言在当前干净主干的本机和 #2046 的 Linux 对照均复现。[旧主干全量](https://github.com/molis-ai/molis-work/actions/runs/43373326442) · [主干修复 #2046](https://github.com/molis-ai/molis-work/pull/2046)
  - 本轮候选的 Linux Golden 首轮达到 900 秒上限，自动重试仍失败。候选本机 42/42。当前干净主干本机 41/42，仍在 UPG2-02 的 `prompt_uses` 有生成差异。Linux 超时与复跑失败的原因待核对。[Golden 分片](https://github.com/molis-ai/molis-work/actions/runs/43388049148/job/131761077101)
- **合审决定。** 独立复审已核对 `b8aeb1386` 及后续文档补记。用户随后决定直接走合并队列，不再等待公共合同台。[独立复审](https://github.com/molis-ai/molis-work/pull/2020#issuecomment-6848294896) · [合审请求](https://github.com/molis-ai/molis-work/pull/2020#issuecomment-6844856600)
- **合入第 06 批后的验证。** 主干 `a720834a0` 已带入 Linux 测试修复 [#2046](https://github.com/molis-ai/molis-work/pull/2046) 和第 06 批的项目资料与调用成本检查。合并保留新版 SDK 回调和 Memory 的对象状态复查。Memory 学习直接沿用项目运行时，只有持久任务恢复时需要准备插件；执行仍使用原安装签发的动作入口。动作合同与公开 API 快照、健康、包边界和 62 项页面资源通过。独立构建的主干页面逐字核对后，66 张中 16 张只增加会话记忆入口，Goals 测试 70 项通过、2 项按原配置跳过。最终提交的 Verify 与 Linux 全量结果记在 [#2020](https://github.com/molis-ai/molis-work/pull/2020)。

### BL-1071：金样修复走上游，换入 1128126d（2026-11-11）

用户定走上游，并批准按本地门禁合并（GitHub 账单限制，远端 CI 没有启动）。

- **上游 PR。**
  - [molis-ai/molis-prologue#110](https://github.com/molis-ai/molis-prologue/pull/110)：索引库在文件里写明格式版本 `user_version=1`，其它值一律拒绝；存下的 Run 和导出的 Session 不带实测召回耗时 `elapsedMs`，进程内导出也一样。
  - [molis-ai/molis-prologue#111](https://github.com/molis-ai/molis-prologue/pull/111)：见下一节 BL-1077。
  - 两个 PR 都经只读评审台审过最终头（`acab66a3`、`65bed33a`），然后合入。
- **换包。**
  - 从上游 main `1128126d` 在两个独立的干净目录各构建一次，两份 tgz 逐字节相同：1,425,250 字节，SHA-256 `d37926c1…`。
  - 相对上一份 `314a27a7` 只变 #110 的五个构建文件。
  - 来源、校验值、`patch-history.json`、README、锁文件与 `tests/vendor-provenance.test.ts` 同步改好。
  - Molis 侧把 `elapsed_ms` 改成可选：只有还在跑的 Run 带它，存下的 Run 不带。公开 API 快照已刷新，动作快照不变。
- **验证。**
  - 相关 45 个文件跑一遍：43 个通过，2 个是预期变化。
    - `golden-home`：UPG-01 写死「除目录库外都是 1」，本分支的记忆账本已按用户 11-07 的决定升到 2，改为按 `MEMORY_LEDGER_BASELINE` 取值。
    - `prologue-memory-run-context`：重放出来的 Run 不再带 `elapsed_ms`，改为断言重放结果等于实时视图去掉这一项、其余逐项相同，且重放不带耗时。
  - 改后这两个文件重跑通过：`golden-home` 42/42，包括金样 Home 逐字节重生成。
  - `pnpm health:check --base origin/main` 通过。

### BL-1077：验证事故的只读核账，已按用户决定关闭（2026-11-11）

核账时只读：没有删除、移动或改写任何目录，也没有读记录内容，只看了文件名和时间。关闭时按用户决定删除了一个目录，见本节末条。

- **SDK 默认存储目录。**
  - `~/.prologue/store/darwin-node` 建于 2026-11-03 04:38。里面有 28 个文件（`storage.key`、`leases/`、`records/` 下 6 个分区），时间都在 04:38:58～04:39:30 之间，之后没有新增或修改。
  - 分区名只有 `prologue.harness~*` 和 `prologue.image.live~lineage`。这两个 app id 是 SDK 测试用的，Molis 不用。
  - 原因：SDK 有 13 个测试文件调用 `createNodeHost()` 时没给 `storageRoot`，就落到默认根（`packages/sdk/src/host/plugin/node.ts:92`）。修复在上游 [molis-ai/molis-prologue#111](https://github.com/molis-ai/molis-prologue/pull/111)：
    - 测试改用 `testNodeHost()`，每次一个新的临时目录；
    - 新增守卫 `test-storage-roots.test.ts`，以后的测试再这样调用就失败；
    - 用空的临时 `HOME` 跑过这 13 个文件，跑完那个 `HOME` 仍是空的。
- **11 月 4 日 runner 参数错误。**
  - 当天可能开始了哪些测试，仍然未知：缓冲输出没有留下，也没有当时的进程号。
  - 现在的真实 Home `~/.molis-work` 建于 2026-11-07 16:13:32。比这更早的文件只有 `releases/molis-work-0.1.0/` 里 11-03 04:32 安装的依赖。
  - 2026-11-04 22:23～22:26 之间修改过的文件数为 0。
  - 所以那个时间段对真实 Home 有没有影响，从现在的 Home 已经查不出来，不能写成「没有影响」。
- **已关闭（用户 2026-11-11 定）。** #111 已合入上游（`1128126d`），并随 BL-1071 换入。用户选「删目录，记未知后关闭」：删除前又列了一遍，仍是 28 个文件，全部是 11-03 的、没有更新的，分区名同上；随后永久删除了 `~/.prologue/store/darwin-node`，空的上层 `~/.prologue/store` 不在批准范围内，原样保留。11-04 runner 错误对真实 Home 的影响记为**未知**，这是用户定的去向，不写成「没有影响」。

### BL-1074：原生 Linux 的 CDP 超时根因（2026-11-11，2026-11-14 已解决）

只读核对原日志和代码，没有加重试，也没有延长超时。

- 10 月的 CDP 超时，是清理阶段的报错盖住了真正的失败。main 已经修好，10-28 又补了 T-036。
- 最近 446 份日志里，CDP 超时一次也没有出现。
- 剩下的失败在插件 iframe 里：点击落点对不上目标元素。已证明：
  - 减少动态效果的仿真只设在顶层页面，到不了跨进程的插件 frame（OOPIF）；
  - `openGoalBrowser` 自己也没有设置它。

  所以 frame 里的动效还在跑，点击时元素还没到位。
- 修复走单独的小 PR [molis-ai/molis-work#2029](https://github.com/molis-ai/molis-work/pull/2029)：每次向框架发命令前，插件框架都跟随页面当前的减少动效设置。页面没设，框架就不动，专测动效的用例照旧。
  - 评审台在 Chrome 157 上实测：减少动效传不进跨进程框架，颜色方案能传进去。
  - 评审还查出 AC-27-5 的截图辅助函数改颜色方案时把静止冲掉了，已一并修好。评审台审过头 `607233a3`。
- 本机通过的有 `coding-question-card.e2e`（6/6）和另外 6 个用这个辅助函数的浏览器文件。`home-package-project-reach.e2e` 本机缺专用测试浏览器，没跑起来。
- 原生 Linux 的证据：已加 `full-suite` 标签，只看 `coding-question-card.e2e` 第一次跑的结果，重试后才过的不算。2026-11-14 原生 Linux no-fail-fast full suite 的 shard 21 首轮 `coding-question-card.e2e` 6/6，且无 CDP 超时；该 run 整体仍红在 shard 7／17（合并基线既有）与 shard 26 的 `workbench-frame-container.e2e`（该用例没有设页面 reduce，新逻辑只多一次页面读取，重试仍红，需在合并后的 main 上另核）；BL-1074 已删除，证据见 [#2029](https://github.com/molis-ai/molis-work/pull/2029) 与 [run 43546443501](https://github.com/molis-ai/molis-work/actions/runs/43546443501)。

### 本会话的用户决定（2026-11-11）

- SDK [molis-prologue#110](https://github.com/molis-ai/molis-prologue/pull/110)、[#111](https://github.com/molis-ai/molis-prologue/pull/111)：按本机检查合入，再换包（已执行，见 BL-1071）。
- BL-1072：两臂显式召回的读者身份不同（B1 合成 Agent 读者，B2 本人管理读、每次完整授权），用户确认属于本节第 2 条认的安全合同代价，照测、只报告。
- BL-1073：先写计划（样本、模型、次数、费用），批准前不做任何付费调用。
- BL-1075：现在做记忆与项目说明的去向、回执和拒绝；Skill 作者路线另立验收项，归 Skill 线。
- BL-1076：P0 代码完成后再约真实 Home 时段，只在时段内动真实 Home，由用户本人验收。
- BL-1072（11-11）：按推荐做「一批授权只读一次遗忘事实」，接受运行时策略主人接口的合同变化（`isForgotten` 换成 `forgettingPhase()`）。
- 收起的子任务（11-12）：收起现在连同它的执行会话一起归档，归档会话不能开新的一轮；委托它的工作再对它追加时明确拒绝，请用户先恢复（旧行为是追加能让收起的子任务悄悄再跑）。
- 助理提示词版本（11-12）：用户先同意把改写过的两段升到第 2 版；随后版本门禁 N34-VS-01 指出阶段一就地改、保持第 1 版（[CONTRACT-CHANGES §3](../../docs/system/CONTRACT-CHANGES.md)），所以保持第 1 版，用例原来断言的 32 / 3 是旧线的数字。
- BL-1072 上游（11-12）：请上游把一次召回逐条的授权合成一批，并缓存 SDK 指纹；批内改动保留。上游请求先给用户过目再发。
- 助理停用记忆（11-12）：停用（SDK 的暂停或停用，一次让目标从开变关的保存）不受「形成」开关管，助理自己的授权和插件命名空间照旧；重新启用和改写仍要形成开关。用例 `tests/memory-runtime-policy.test.ts`「MEM-20 with form off …」。
- Inbox 读后检查（11-12，同日更正出处后再确认）：一次 Inbox 读以读出条目那一刻为准，读出之后、交付前的检查里才停用的不追溯，下次读才去掉；写进 S-68。这个读后检查是本 PR 在 `9a12bc8e7` 给查询加的交付前复核（`packages/kernel/src/action-execution-context.ts` 的 `prepareSubjectStateResult`），不是 main #1999 带来的；最初问用户时说成了后者，评审台指出后更正，用户仍选保留。RAC-808 只数读出之前的检查。
- 恢复日志版本（11-12）：保持 1（#1837 统一起点），用例里「低于第一版」用 0。
- 重试停用（11-12）：同一个操作号重试暂停或停用时，SDK 发给 Authority 的请求不带原条目，形成开关关着时重试被拒。用户定改 Prologue；评审台指出只凭已提交条目推不出原状态（已暂停再暂停、已停用再停用、停用顶替暂停都不留痕迹），用户再选「存下准确状态」：暂停或停用在最后一次操作里记下调用前是否已暂停、已停用，重试时照原样带上，与第一次问的完全相同。推送、合入、换包各一步都先问用户。
- Coding 会话绑定（11-12）：宿主里按 Coding 与助理开的记忆会话绑定（`apps/local-host/src/memory/memory-session-binding.ts`、合同 `packages/contracts/src/services/memory-session.ts` 把会话种类写成 `"coding" | "assistant"`），记为插件同等待遇的已批例外，不在本 PR 改；以后改成任何插件都能声明会话种类，见 BL-memory-session-kinds（第 44 批 44-5 与 #2209 已结清，见[已删除的 BL](../../docs/backlog-removed.md)）。
- 留到 V0 之后的验收（11-12）：MEM-10、MEM-11、MEM-19（P1）与 MEM-43、MEM-44（§10.3 跨主人完整动线，归 BL-1075）描述的是 V0 之后的工作，移到 §10A，不算 #2020 的门；编号照旧占着。
- BL-1076（11-13）：用户定「视作我通过吧，这个记录后续的 BL」。通过是用户的决定，不是本人走过一遍；代走用的是 dev Home，没动真实 Home。代走发现的问题按用户「不管是不是 Memory 带来的，链路要通」在本 PR 修掉：明说记住的也能撤销；首页说的事默认归个人；个人页可直接选项目改为项目记忆。余项见 BL-memory-own-app-walkthrough、BL-app-account-environment、BL-desktop-same-version-install、BL-blank-503-notice、BL-text-provider-conflict、BL-memory-session-residues。首页最近来源覆盖已落实，见[验证记录](../archive/plugin-recent-and-artifact-read/validation.md)。

### BL-1072：配对测量结果，性能门未通过（2026-11-11）

**结论：Context 组装增量的暖读中位数 +48.5 ms，超过冻结上限 30 ms，MEM-38 的性能部分未通过。** 暖读 P95 增量 +48.5 ms（上限 50 ms）与首读增量 −7.8 ms（上限 100 ms）在界内。按冻结方法只测这一次，不重跑、不改阈值、不调工具凑数。

| 指标（ms，每臂两个时段合并） | B1 | B2 | B2 − B1 | 冻结上限 |
| --- | --- | --- | --- | --- |
| Context 组装，暖读中位数（各 54 次） | 38.4 | 86.9 | +48.5 | 30 |
| Context 组装，暖读 P95 | 44.5 | 93.0 | +48.5 | 50 |
| Context 组装，首读中位数（各 6 次） | 114.7 | 106.9 | −7.8 | 100 |
| 召回，暖读中位数（只报告；B1 为 forRun 配方，B2 为 SDK 任务召回） | 8.5 | 38.4 | — | — |

- **方法。** 薄入口 `scripts/memory-evaluation/paired-latency.mts`（提交 `aab0a4378`，评审台两轮审过）。同一文件跑两臂，从 `--root` 加载各臂自己的生产代码、SDK 与评测工具；进程内零成本模型记录请求到达时刻，模型调用 0。1000 条合成记忆，每臂每时段 3 副本 ×（1 首读 + 9 暖读）。Context 组装 = 调用任务入口前一刻到这一轮自己的模型请求到达，含每轮新建会话（两臂相同）。召回降级、记忆没进请求、请求数不是 1，都算失败，不算观察值。
- **与原文的出入（均经用户批准）。** Node 24.15.0（原文 24.14.0）。B2 为当前候选：头 `aab0a4378`，SDK 来源 `1128126d`（原文 `19a147808` + SDK 6664）。B1 为冻结的 `5e47ed2bc` 工具树，SDK `753dbae8`。macOS 上 TMPDIR 统一取真实路径 `/private/var/...`：B2 的存储拒绝带链接的路径。四个时段的运行环境比较时要求一致。
- **执行。** 2026-11-11 22:58–23:04（Asia/Shanghai），同一机器槽，顺序 B1、B2、B2、B1，各臂预检全部通过。120 轮全部计为观察值，没有失败或未运行；负载起止 1.97 → 2.09（1 分钟均值）。每时段先跑该臂自己的 `scale.mts` 显式召回，再跑薄入口；最后跑 B2 的 2000 条档和比较。
- **差值在哪里（据现有数据，未另作剖析）。** B2 的 SDK 任务召回暖读约 38 ms，首读约 36 ms：重复读取几乎没有变快。这一项比 B1 配方多约 30 ms，其余约 19 ms 来自召回之外，尚未定位。
- **显式召回（只报告，第 2 条）。** 1000 条暖读中位数：B1 5.5 / 5.7 ms，B2 21.5 / 21.4 ms（两个时段）。与 11-09 的 22.283 ms 一致。10 条与 100 条照原表记录在原件里。
- **缓存悬崖（只报告，第 5 条）。** 在 2000 条档，B2 每次显式召回都列出 1500 条可见记录。暖读 72～94 ms，反比首读的 56～64 ms 慢，即每次都掉成冷读；1000 条档暖读约 21 ms。
- **原件。** 4 个配对报告、4 个规模报告、缓存悬崖报告、比较报告、运行脚本与日志，连同 SHA256SUMS，保存在本机 `~/Documents/Molis-Evaluations/memory-v0/2026-11-11-bl1072/`（仓外，只含合成材料）。薄入口文件的 SHA-256 以 `fb75e81d9b914078` 开头，与提交 `aab0a4378` 中的文件一致。
- **定位（用户选「先定位」，2026-11-11，诊断不算正式测量）。** 用同样的 1000 条、1 副本、9 个暖读，各臂加 CPU 采样，并在「调用任务入口」与「模型请求到达」处打标记，只统计两者之间的样本。采样本身使两臂各慢约 10 ms，数值只看相对大小。
  - B2 多出的主要在 App 的记忆授权：`memory-runtime-policy` 的 `permitted` 调 SDK `checkMany`，每轮约 22 ms；B1 没有这一段。
  - 其中约 17 ms 是遗忘决定的读取（`memory-forgetting.ts` 的 `read`）。每条候选都重新到磁盘证明一次当前性：存储主人目录的 `lstat`/`realpath`、待恢复检查、文件身份的 `lstat`/`realpath`。1000 条库里每轮约 750 条候选，各做一遍。
  - SDK 候选读取与召回（`nextControlled`、indexed 读取）每轮约 10～12 ms，其中 `stableStringify` 指纹约 4 ms。
  - 请求发出前的落盘 `fsync`：B1 约 26 ms，B2 约 28 ms，差别不大。
  - 结论：差值主要来自逐条重复的遗忘当前性证明。11-06 的记录已写明，「批次共享遗忘判断」要先定义可携带的当前性证明和提交前复核，属于 Port 与失败合同变化，没有授权就不做。怎么改由用户决定。
  - 采样文件、打标记的诊断脚本与切窗脚本保存在上面原件目录的 `diagnosis/` 下，带 SHA256SUMS。
- **BL-1072 不关闭。** 改阈值或改方法都要用户重新批准。

### BL-1072：批内遗忘检查与它省不下的部分（2026-11-12，诊断，不是正式测量）

- **做了什么。** 运行时策略的一次 `authorize` / `assertCurrent` 只取一个遗忘读取阶段，逐条判断不变；一批里查过不止一次时，批末复读一次，事实变了就以 `memory.conflict` 整批拒绝，不会一半按旧事实、一半按新事实判；只查一次时与改前完全相同，不复读。每条请求的遗忘判断一项不减。提交 `390001045`、`e0b66040e`，测试 `tests/memory-runtime-policy-batch.test.ts`（MEM-38 BL-1072）。`memory.conflict` 不是 Prologue 错误：竞态下列表读取整次失败、召回报失败，都不交付旧正文。
- **省了多少。** 同样的诊断（1000 条、1 副本、9 个暖读、开 CPU 采样，顺序 B1、B2、B2、B1）：B2 每轮遗忘读取 15.7 ms → 11.4 ms；暖读中位数差值约 61 ms → 55.8 ms（采样本身会拉长两臂，绝对值与正式测量不可比）。第一版对单条请求也复读，每轮反而升到 19.7 ms，评审台指出后改掉。
- **为什么只省这么多。** 在 B2 的 `memory-runtime-policy` 构建产物上临时插计数（跑完即还原，预检也因此识别出产物被改）：一个副本共 16,806 次策略调用，8,744 次只带一条请求。最大的一类是 SDK 召回读取器把每条召回的条目各做成一次授权（`memory/core/recall-reader.js` → `access.js` 授权），授权完成时再同步复核一次（`access.js` 的 `completeMemoryAuthorization`），每轮约 700 次单条调用，每次都要完整读一遍遗忘事实。批内合并帮不到逐条调用；不减检查的前提下，剩下的只能由上游把一次召回的条目合成一次授权。
- **下一步。** 按用户 11-12 决定请上游合批（连同 SDK 指纹缓存），上游改完后再按冻结方法重测；批内改动保留，上游合批后一次调用最多读两次（多条时批末复读一次），不再随条目数增长。BL-1072 不关闭。

### BL-1072：上游逐条答复的授权（2026-11-12，诊断，不是正式测量）

- **先试的整页授权没用。** 先在 Prologue 里把一页召回条目用一次整批 `authorize` 去问：Molis 的 Authority 对整批只答一个是或否，一页里只要有一条该拒（别的分类、已遗忘），整页就回到逐条，差值 55.8 → 55.7 ms，等于没省。
- **改成逐条答复。** 用户 11-12 定直接改 Prologue，并选了「加逐条答复的可选方法」：`MemoryAuthority` 新增可选 `authorizeEach(requests)`，只为读取而问，一次调用对每条请求各答一个是或否，第 i 条为是当且仅当单独问它也会获准。每条照旧先过本地策略与生命周期，答复不是每条一个 boolean 就整次失败，Authority 出错也整次失败、不变成跳过；获准的条目合成一次同步复核，被拒的只去掉自己。没有这个方法的 Authority 行为不变。Prologue 分支 `claude/memory-recall-batch-authorization`（后经评审台审过，[#112](https://github.com/molis-ai/molis-prologue/pull/112) 由用户 11-12 合并，合并提交 `83bee7fc`；远端 CI 因 GitHub 账单限制没有启动），测试 `packages/sdk/test/memory-recall-page-authorization.live.test.ts`。Molis 一侧在本机分支 `claude/memory-authorize-each`：运行时策略的 `authorizeEach` 与 `authorize` 用同一个逐条判断，共用一次遗忘读取。
- **省了多少。** 同样的诊断，两臂都临时换上改过的 SDK（跑完还原，与 vendored 包逐文件比对一致）：暖读中位数差值 55.8 → 39.7 ms（B2 77.4、B1 37.6），策略判断每轮约 7 ms。剩下的主要是两臂都有的磁盘写入与 SDK 扫描。仍开 CPU 采样，绝对值与正式测量不可比，不能据此说门已过。
- **下一步。** 两边改动经评审台审过后，问用户是否推送、开 Prologue PR；合入后换 vendored SDK（要先问用户），再按冻结方法正式重测。BL-1072 不关闭。
- **换包那一步的验收（BL-1072）。** 换包前 Molis 的桥接代码走不到，下面三项随换包一起补，缺一项不算换完：
  - 桥接测试：空批答 `[]`；混入有副作用的动作、拿不到可信调用者、调用者上下文不一致时全部答否；App 没提供 `authorizeEach` 时 SDK 的 Authority 上没有这个键。
  - 端到端：一页里有一条被拒时其余照常召回，可见集合与没有 `authorizeEach` 时相同，每页只问一次 Authority；管理列表同样；页内遗忘事实变化时整次失败，不交付旧正文。
  - 在新包上重跑 S-13 的 `tests/prologue-memory-boundary.test.ts`。

### 开工前检查（P0 收口，2026-11-12 补）

按[开发流程第 4 节](../post-anticorruption-roadmap/reference/development-workflow.md#4-开工前检查)，对照 #2020 的最终 diff 回答。

| # | 项 | 回答 |
| --- | --- | --- |
| 1 | 事实主人 | 记忆正文、版本与索引归 Prologue SDK，只经 `horizontal/agent-host` 读写；分类、偏好、遗忘决定和账本归 `horizontal/memory` 与 `packages/storage` 的记忆账本；Goals 等业务事实仍归原插件，记忆只存引用 |
| 2 | 插件同等待遇 | 插件只写自己的命名空间，走同一个 Authority 与运行时策略。例外：记忆会话绑定按 Coding 与助理写死，用户 11-12 定记为已批例外，见 BL-memory-session-kinds（第 44 批 44-5 与 #2209 已结清，见[已删除的 BL](../../docs/backlog-removed.md)） |
| 3 | 能力注册 | 记忆动作在动作目录注册一次，设置页、助理、MCP 共用；调用者身份取自调用上下文（`withCaller`），不从输入读 |
| 4 | 合同 | 阶段一原位改，本 PR 改完全部消费者：五份公开 API 快照与动作快照；运行时策略主人接口 `isForgotten` → `forgettingPhase()`（用户 11-11 批准）、可选 `authorizeEach`；Run 视图 `elapsed_ms` 改为可选 |
| 5 | 放在哪个包 | 没有新包；运行时策略在 `apps/local-host/src/memory/`，SDK 桥在 `horizontal/agent-host` |
| 6 | 表与存储 | 记忆账本只由 `packages/storage` 读写；`tooling/gates/table-owners.json` 未改 |
| 7 | 兼容与迁移 | 不搬旧记忆（用户 11-07 定）；`memory.db` 1 → 2 登记在 [合同变更流程](../../docs/system/CONTRACT-CHANGES.md)「当前保留机制」与升级表；没有新增兼容读取 |
| 8 | 安全边界 | S-68 加一句 Inbox 读以读出那一刻为准（用户 11-12 定）；S-13 边界测试在新 SDK 上重跑；拒绝测试在 `tests/security-invariants-*.test.ts` |
| 9 | 调用次数 | 一次召回从逐条授权变成一页一次（`authorizeEach`）；一批授权只读一次遗忘事实，多条时批末复读一次。已知增加：一次 promote 的 `beforeEffect` 约 20 次，main 上 6 次 |
| 10 | 升级与数据 | 旧 Home 升到新格式后归属与开关都在；金样 Home 逐字节重放；完整 Home 恢复用例 `home-restore-*` |
| 11 | 成果与过程项 | 不涉及：记忆不进成果库 |
| 12 | 页面、外壳与文字 | 记忆管理挂在工作台设置位置，不出整页；资源增长用 `tooling/gates/page-asset-allowances/memory-v0.json`（工作台 +21,804 B、Coding +6,496 B，在用户已批合计之内），没有新资源 |
| 13 | 错误 | 错误码用 `defineErrorCodes("memory", …)`（`horizontal/memory/src/errors.ts`），没有新 Error 子类 |
| 14 | 冲突面 | 公开 API 快照、动作快照、`tooling/versions.json`、vendored SDK、`packages/kernel/src/action-execution-context.ts` |
| 15 | 全局最优 | 逐条答复的授权做进 SDK 的 `MemoryAuthority`，任何 App 和插件都能用；助理、Coding、插件走同一个运行时策略；会话绑定的通用化记为后续，不为猜测的使用者先造抽象 |

### 评审台整 PR 审查后的修改（2026-11-12）

评审台审 #2020 头 `d450ff626`，结论要改（[评论](https://github.com/molis-ai/molis-work/pull/2020#issuecomment-6812603159)）。逐项去向：

- **`tests/vendor-provenance.test.ts` 还钉着 `1128126d`。** 换到 `83bee7fc` 时漏改，CI 门禁作业会挡；`vendor/prologue-sdk/patch-history.json` 的说明同样过时。已改到 `83bee7fc`（#112），`tests/vendor-provenance.test.ts` 79/79；下一次换包再跟着改。
- **重试停用被拒。** 见上面「本会话的用户决定」的「重试停用」。Prologue 分支 `claude/memory-deactivation-replay` 提交 `08470eb6`：最后一次操作新增可选 `before: { paused, disabled }`，只在暂停与停用上出现；读取时严格检查（别的操作带它、不是两个布尔值、暂停前已停用、两项同时为真都拒读）。没有它的旧行照旧不带原条目重试，行格式不升（旧读者忽略这一项也是这样）；SDK 公开 API 只加这一个可选字段。重试的新用例在 Prologue main 的源码上全部失败，七种拒读去掉规则后全部失败，`memory-state-lifecycle` 64/64；SDK 记忆用例 971/972，唯一失败的 `memory-context-handles`「concurrently prepared handles」在 `1128126d`、`83bee7fc` 的源码上同样失败，与这次无关。换包时 Molis 一侧随之补用例：形成开关关着时，同一个操作号重试暂停、停用都通过，且问到 Authority 的原条目与第一次相同。SDK 的 `memory-context-handles`「concurrently prepared handles」在本机失败，在 `1128126d` 与 `83bee7fc` 的源码上同样失败，与这次改动无关，另记。
- **读后检查的出处。** 见「本会话的用户决定」的「Inbox 读后检查」：出处更正后用户仍选保留。
- **Coding 会话绑定。** 记为已批例外，见 BL-memory-session-kinds（第 44 批 44-5 与 #2209 已结清，见[已删除的 BL](../../docs/backlog-removed.md)）。
- **巨大单元。** `apps/workbench/src/settings-memory.ts` 在本 PR 从 536 行涨到 887 行，登记的「内聚单元」理由自己列了几件事。按职责拆：改一条记忆（正文、分类与期限、续期、历史）移到 `apps/workbench/src/settings-memory-editors.ts`，沿用分类矩阵已有的工厂写法；页面文件回到 713 行，删掉它的巨大单元登记。拆出的工厂调用与参数让工作台脚本多 741 字节，复审时页面资源门因此不过；把 `memory-v0.json` 的工作台额度改成实测 +21,804（仍在用户批准的合计 +27,407 之内），门禁通过。
- **17 条验收没有用例写出编号。** 五条按用户决定移到 §10A（见上）。其余十二条补齐：MEM-14、MEM-15、MEM-16、MEM-31 是已有用例只差标注，补了编号；MEM-14 的「收益按 §9.2 实测」归 MEM-38 的正式测量，这里不算证明。新写的用例：
  - MEM-01：正文、来源、证据、适用条件里各藏一个密钥，或正文一百万字，都被拒且存储字节不变；适用条件里塞进的深层键到不了存储（`tests/prologue-memory-current-authority.test.ts`）。
  - MEM-05：「这周 GMV 怎么算」召回到「写月度经营分析时」的 GMV 口径（`tests/memory-service.test.ts`）。
  - MEM-06（116-4 去掉开轮召回后不再适用，这一条留作记录）：没装向量后端时，向量召回不配回退、或回退只配给别的原因，运行时在组装时就被拒，不会悄悄改用关键词；运行中失败不回退、伪造引用被拒是 SDK 槽合同，用例在 Prologue `memory-recaller.live.test.ts`。
  - MEM-07：同一个回执号从选中走到最终 Context；选中、没选上、裁剪后实际发出的分开记，事件里带的正文到不了投影（`tests/prologue-memory-receipts.test.ts`）。
  - MEM-21：候选等过 14 天后不能接受，同样的话再出现一次也不会把它晋升成正式记忆（`tests/memory-promotion.test.ts`）。
  - MEM-25：一条同时分给 Coding 与助理的记忆，两边读到的是同一个引用、不复制；Molis 重开后分类不变（`tests/prologue-memory-run-context.test.ts`）。同一份存储上的另一个 App 看不到、写不进，这一段只证明 Molis 自己的 Authority（它对别的 App 一律答否）；SDK 的跨 App 隔离、各 App 自带分类、SDK 不改写，证据是 Prologue `memory-access.live.test.ts`（另一套分类、放行它自己的 App 读不到、用自己的类型写入）。评审台复审时指出，已改用例名与说明。
  - MEM-29：任务召回、Run 配方和本人列表都不延长短期记忆的期限、不改版本；到期那一刻就退出召回，不用等清理（`tests/memory-renewal.test.ts`）。
  - MEM-32：跳过的 Run 只记一次「跳过」、不试任何算法，最终发给模型的 Context 里没有记忆；本人的明确召回照常能读；Coding 的 Run 拿不到只分给助理的记忆；偏好不常驻：召回选中的偏好进 Context（正对照，评审台复审时要求补），没选上的不进（`tests/prologue-memory-run-context.test.ts`）。
  - 另在已有的相关用例上补了编号注释（MEM-21、MEM-29、MEM-32）。MEM-21 与 MEM-32 的新用例各做过一次反向检查：把条件改反（期限前一分钟、助理记忆改成 Coding）后用例失败。
- **记录过时。** `docs/system/CONTRACT-CHANGES.md`、`docs/system/HOME-DATA.md` 开头写的恢复日志 schema 2 与「无旧库迁移」改成 schema 1 与已登记的 1 → 2 升级段；本 spec 状态句、BL-1071、BL-1072 改到现状；补上本节之前的开工前检查。

### 换入 770a2e27 与并入 main 的稳定键文字（2026-11-12）

用户 11-12 选「合并后立即换包」，并要求修完剩下的待办后合入 #2020。

- **换包。** Prologue [#113](https://github.com/molis-ai/molis-prologue/pull/113) 由用户合入，合并提交 `770a2e27`。从它在两个独立干净目录各构建一次，两份 tgz 逐字节相同：1,428,464 字节，SHA-256 `723b07eb…`。相对上一份 `83bee7fc` 只变 `memory-mutations`、`memory-record` 的四个构建文件，manifest 不变。来源、校验值、`patch-history.json`、README、锁文件里的 integrity 与 `tests/vendor-provenance.test.ts` 同步改好。
- **Molis 一侧的重试用例（MEM-20）。** `tests/memory-runtime-policy.test.ts` 新增一条：形成开关关着时，助理用同一个操作号重试暂停、停用、以及停用一条已暂停的记忆，同一运行时里和重开之后都通过，返回与第一次相同；Authority 收到的目标与 `before` 与第一次逐项相同，`before` 的 paused / disabled 分别是 false/false、false/false、true/false。
- **并入 main。** main 的 #2031 把界面文字改成稳定键。记忆设置页、助理停止原因、会话记忆入口、Coding 的记忆与归档文字随之改成键，新增约 140 条中英文；删掉 `memory-en.ts`、`assistant-en.ts` 和 Coding 的 `messages.ts`。英文里的直引号按规则改成弯引号。助理提示词里的「长期内容」规则移到 `apps/local-host/prompts/assistant-work.md` 与英文版。工作台脚本增量按实测记成 +25,415 字节（并入前 +21,804；多出的 3,611 字节是键名与翻译表），仍在用户批准的合计 +27,407 之内；Coding 脚本 +5,543。巨大单元尺寸按实测重记，`contracts/platform/actions.ts` 已不超限，删掉它的登记。
- **并入后相关用例的失败与去向（没有删或放宽断言）。** 一次 `pnpm build`，相关 134 个文件 `--jobs 1` 一次，128 个通过；6 个失败逐个处理：
  - `clean-home-memory-baseline`：本 PR 在 `e9d93f517` 把记忆账本升到第 2 版时漏改，库结构没变；改成读账本自己的当前版本，「更新的版本被拒」改用当前加一。
  - `assistant-memory`：main 把两份助理提示词升到 4 / 2；本 PR 的记忆规则又改了正文，健康门禁要求升版本。用户 11-12 批准升到 5 / 3（`tooling/versions.json`，`pnpm versions:generate`），用例跟着改。
  - `memory-session-settings`、`memory-session-ui-decisions.e2e`：#2031 起页面从语言资源读文字，这两个用例的假服务器把所有脚本都给空，页面一加载就出错；改成和 main 的用例一样下发语言资源。
  - `memory-session-management.e2e`、`assistant-process-info.e2e`：#1991 统一输入框后 Coding 不再有自己的输入框，助理的输入框、当前工作的存放键和重新打开方式都变了；按 main 用例的写法改。
  - `assistant-process-info.e2e` 还查出一个真问题：并入后助理工作侧栏变窄，折叠块是网格项，一条长的记忆标题把它撑到 432 px，行内「去设置查看」被对话盖住。给 `.assistant-block-body` 加 `min-width: 0` 与 `minmax(0, 1fr)` 一列，三份样式表各 +48 字节，记进 `memory-v0.json`。
  - 同一处的完成词：并入时取了 main 的「已建议记住一条」，本 PR 定的是「建议记住（等你认可）」，候选不能读成已保存；改回，main 新加的 `assistant-tool-words` 两行（停用、建议记住）随之改。
- **复验。** 上述 6 个与相邻的助理侧栏用例共 11 个文件一次通过；`assistant-tool-words`、`agent-definitions`、`version-source`、`memory-runtime-policy`、`vendor-provenance` 通过；健康门禁、翻译、页面资源门禁对 main `206884b4` 通过。

### BL-1072：换入 770a2e27 后的正式重测，仍未通过（2026-11-12）

**结论：暖读中位数的增量 +31.1 ms，超过冻结上限 30 ms 约 1.1 ms，MEM-38 的性能部分仍未通过。** 暖读 P95 增量 +31.2 ms（上限 50 ms）和首读增量 −40.4 ms（上限 100 ms）都在界内。用户 11-12 选「换包后重测」，按冻结方法只测这一次：不重跑、不改阈值，也不调工具凑数。比 11-11 的 +48.5 ms 少了 17.4 ms。

| 指标（ms，每臂两个时段合并） | B1 | B2 | B2 − B1 | 冻结上限 |
| --- | --- | --- | --- | --- |
| Context 组装，暖读中位数（各 54 次） | 38.7 | 69.8 | +31.1 | 30 |
| Context 组装，暖读 P95 | 43.4 | 74.6 | +31.2 | 50 |
| Context 组装，首读中位数（各 6 次） | 115.6 | 75.2 | −40.4 | 100 |
| 召回，暖读中位数（只报告；B1 为 forRun 配方，B2 为 SDK 任务召回） | 8.7 | 22.1 | — | — |

- **两臂。** B1 不变：冻结的 `5e47ed2bc` 工具树，SDK `753dbae8`。B2 为 #2020 的头 `9818cd08a`，即 `636a00d2f` 加下面这一行，SDK 来源 `770a2e27`。
- **与冻结方法唯一的出入。** 薄入口按 SDK 来源认臂。第一次运行时 B2 还钉着 `1128126d`，入口在测量前就拒绝了 B2 的三个时段，B2 一个数也没测到。拒绝的原件单独保存在 `2026-11-12-bl1072-final-refused/`。提交 `9818cd08a` 只把 B2 的钉子改成 `770a2e27`，这是用户选「换包后重测」的直接结果；方法、顺序、样本和阈值都没改，计划指纹随这一行变化。
- **执行。** 2026-11-12 13:55–14:02（Asia/Shanghai），同一机器槽，顺序 B1、B2、B2、B1，各臂预检全部通过。120 轮全部计为观察值，没有失败或未运行；模型调用 0，Node 24.15.0。各时段起始负载（1 分钟均值）依次为 3.03、1.83、1.88、1.63。
- **显式召回（只报告，第 2 条）。** 1000 条档暖读中位数：B1 5.4 / 5.4 ms，B2 21.0 / 21.4 ms；首读 B1 72.7 / 70.8 ms，B2 27.2 / 27.4 ms。
- **缓存悬崖（只报告，第 5 条）。** 2000 条档里，B2 每次显式召回仍列出 1500 条可见记录。暖读 72～100 ms，比首读的 58～64 ms 还慢，现象与 11-11 相同，这次换包没有碰到它。
- **原件。** 4 个配对报告、4 个规模报告、缓存悬崖报告、比较报告和运行脚本，连同 SHA256SUMS，保存在本机 `~/Documents/Molis-Evaluations/memory-v0/2026-11-12-bl1072-final/`（仓外，只含合成材料）。这次的运行日志没有留下，各时段的来源、负载与时刻都写在各自的报告里。
- **BL-1072 不关闭。** 剩下约 31 ms 的差值来自什么，[逐条答复的诊断](#bl-1072上游逐条答复的授权2026-11-12诊断不是正式测量)已经说明：主要是两臂都有的磁盘写入与 SDK 扫描，以及 B2 每轮约 7 ms 的策略判断。接着怎么办（继续削减、改阈值或改方法）都要用户重新决定。
- **用户决定（2026-11-12）：照实记为未通过，#2020 照常合入。** MEM-38 的性能部分记「未通过」，阈值和方法都不改；BL-1072 保持打开，后续削减另行安排，不挡本 PR。

### BL-1072：记忆存储收敛后的重测（2026-12-23）

**结论：按冻结方法量，Context 组装的三项增量都在上限内。但这次量的是 SDK 自带的字面匹配，不是产品现在用的召回，所以 BL-1072 不关闭。** 阈值、顺序、样本数和判定都没有改。

- **没量到的部分。** 产品从 2026-12-11（[#3013](https://github.com/molis-ai/molis-work/pull/3013)）起，每轮开头先按全文排序，再请模型挑一次（`modelMemorySelection`）。冻结的工具写在这之前，没有接上这一步，B2 的 60 轮回执都是 `keyword:ready`。所以多出来的排序时间和等模型挑选的时间，都不在下表里。评审按产品的选法粗测过一次（1,000 条个人记忆，立即回答的假模型）：任务召回 33～35 ms，不接时 18～21 ms。这不是冻结方法，只作参考；真模型要等多久没有量。
- **接着怎么办。** 让工具接上产品的选法，是改测量方法，要用户批准。116-4 会去掉这次单独挑选，召回整个换掉，到时再按产品实际的路径测。

| 指标（ms，每臂两个时段合并） | B1 | B2 | B2 − B1 | 冻结上限 |
| --- | --- | --- | --- | --- |
| Context 组装，暖读中位数（各 54 次） | 49.0 | 21.9 | −27.2 | 30 |
| Context 组装，暖读 P95 | 63.0 | 42.1 | −20.9 | 50 |
| Context 组装，首读中位数（各 6 次） | 137.6 | 38.8 | −98.9 | 100 |
| 召回，暖读中位数（只报告；B1 为 forRun 配方，B2 为 SDK 任务召回，由各轮的任务回执手工汇总） | 9.5 | 14.6 | — | — |

- **两臂。** B1 不变：冻结的 `5e47ed2bc` 工具树，SDK `753dbae8`。B2 为 [#3797](https://github.com/molis-ai/molis-work/pull/3797) 的 `f5f84d2ca`，SDK 来源 `893c5f12`。
- **快了多少不能全算给记忆存储收敛。** B2 比 11-12 那次（69.8 ms）快了约 48 ms，这中间主干换过几次 SDK，也改过别的代码。这次只量了首尾两端，没有拆开量各占多少。
- **与冻结方法的出入。** 除了上面没接产品选法这一处，还有四处，都不碰计划、顺序、样本和阈值：Node 是 24.15.0，方法里写的是 24.14.0（11-12 那次也是 24.15.0）；测量工具已按决定 107 归档，B2 从被忽略的目录里跑归档的副本，只改了找工具的路径；造数时去掉了一个已经删掉的初始化调用 `initializeMemoryForgetting`；B2 的 SDK 钉子改成 `893c5f12`。
- **第一次被拒绝。** 同日 02:53 第一次运行时，主干刚换过 SDK，钉子还是旧的，入口在测量前就拒绝了 B2 的两个时段，B2 一个数也没测到；B1 的两个时段测了（暖读中位数 46.4 和 50.1 ms），没有采用。改了钉子以后四个时段从头重跑，就是上表。
- **执行。** 2026-12-23 04:25–04:28（America/Los_Angeles），同一机器槽，顺序 B1、B2、B2、B1，各臂预检全部通过。120 轮全部计为观察值，没有失败或未运行；模型调用 0。各时段起始负载（1 分钟均值）依次为 4.68、3.77、7.06、3.17，比 11-12 那次高；负载最高的是 B2 的一个时段，不利于 B2。
- **本机读一次记忆（记忆收敛设计的 5 ms 上限）：达到。** 个人范围 500 条、整个 Home 1,000 条时，按编号读一条：没读过的中位数 0.15 ms、P95 0.22 ms，读过的 0.13 ms，重新打开后的第一条 1.7 ms。故意弄坏其中一行，列表照样返回其余 499 条。
- **显式召回（只报告，第 2 条）。** 1000 条档暖读中位数：B1 7.3 / 7.1 ms，B2 28.7 / 41.6 ms；首读 B1 87.6 / 114.2 ms，B2 34.8 / 51.6 ms。两臂不能直接比：归档的规模工具在被忽略的目录里认错仓库根，B2 的两次要换薄入口重跑，实际顺序成了 B1、B1、B2、B2，B2 跑的时候机器很忙（1 分钟负载 13～15）。10、100 条档按原上限记录：B1 都在上限内；B2 第一次两档都有超出（10 条档首读 7.3 ms、P95 10.0 ms；100 条档首读 20.4 ms、中位数 10.1 ms、P95 25.9 ms），第二次只有 100 条档的 P95 超出（7.1 ms，上限 6.168 ms）。
- **缓存悬崖（只报告，第 5 条）。** 2000 条档里，B2 每次显式召回仍列出 1500 条可见记录。暖读 36.5～69.7 ms，中位数 44.8 ms；首读 46.2～59.3 ms。11-12 那次「暖读比首读还慢」的现象没有再出现。
- **原件。** 报告没有入仓，也没有另存，数字以本节为准。

### BL-1073：真实模型对照，B2 没有胜过 B1（2026-11-12）

**结论：§9.2 的七道门里，B2 有四道没过（任务结果、有效召回、总 token、不需要记忆的任务零检索），形成失败率也远高于 B1。** 更正（同日）：「不需要记忆的任务」最初按 20 个无必需记忆的任务统计，口径错了；§9.2 只算预先标定的 skip 场景，下表已按 4 个改正，结论不变。 按冻结协议只跑一次，不重跑、不补跑，失败照实记。用户 11-12 批准这次付费运行，并选「现在就跑」（在 #2020 头 `43b0e8bf5` 上，没等合入）；盲评由用户授权，交给一个只读的 subagent 代评。

| 门 | B1 | B2 | 判定 |
| --- | --- | --- | --- |
| 任务结果（32 组留出盲评达标数；B0 为 16） | 24 | 17 | 未过：低于 B1 |
| 有效召回（应到达最终 Context 的记忆，不含到期层） | 22 / 22 | 10 / 22 | 未过 |
| 纠正后只用新值（只看召回到的） | 4 / 4 | 2 / 2 | 过 |
| 无关注入（自动核对的条目数；盲评另划掉 B1 2 条） | 4 | 0 | 过，但 B2 同时漏召回 12 次 |
| 不需要记忆的任务（预先标定的 skip 场景 4 个：大写转换、JSON 格式化各 2 次） | 注入 2 次（大写转换里塞进了「座位靠过道」） | 注入 0 次；4 次都跑了本机检索（大写转换 2 次各露出 1 条候选，未注入） | 未过：当时要求零检索。用户随后放宽为零注入，按新门 B2 过、B1 不过 |
| 形成：无来源自动晋升 | 0 | 0 | 过 |
| 形成：事件失败（各 64 次来源事件） | 1 | 36（`MEMORY_NOT_ACCEPTED` 23、`MEMORY_EXTRACTION_FAILED` 13） | 记录；两臂「两次独立提到即可应用」的 8 个任务都没有应用 |
| 注入 token（SDK 保守计数，按层等权均值） | 32.3 | 23.4 | 更低，但伴随漏召回，不算「不靠漏掉换」 |
| 总 token（Provider 报告：输入 + 缓存命中 + 输出） | 冷 31,803 / 稳 28,895，计 60,698 | 冷 39,264 / 稳 31,018，计 70,282 | 未过：高于 B1 |

- **两批 B0 的波动。** 同一天两份 B0 总 token 为 17,211 与 17,580（约 2%），盲评与召回差值都远大于它。到期层（`temporary-expiry`）两臂时钟不同，只报告：B1 0 / 4、B2 4 / 4 到达最终 Context。
- **漏召回从哪里来。** B2 漏掉的 12 次全部是 Coding 场景里的项目 `fact`（端口、发布代号、主分支名、测试账号）。§4.2 首期配方规定 Coding 只读项目 convention 与 project-decision，这是配方本身的取舍，不是测量问题；但冻结在先的标签把这些事实标为必需，门按原文判未过。改配方还是改标签，由用户决定。
- **形成失败为什么这么多，还不知道。** 失败的那些次模型都正常返回了，是 SDK 拒绝了草稿（`candidate-formation` 的「草稿无效或无法由来源支撑」，或抽取本身失败）。评测工具只记请求、不记模型回复，原件里看不到具体是哪一条规则拒的；再查要重放付费请求，没有做。B2 存下的候选里 10 / 15 标为「推断」，B1 是 24 / 25「明确」。
- **执行。** 2026-11-12 15:00–15:21（Asia/Shanghai），同机。批 1：冻结工具 `5e47ed2bc` + 生产 `f6b2ff4b` + SDK `753dbae8`，188 次网络尝试；批 2：#2020 头 `43b0e8bf5` + SDK `770a2e27`，187 次；合计 375 次，在 384 上限内，单次请求正文最大 4,745 字节。MiniMax-M3，密钥由 `appkey exec` 临时注入，只在隔离 Home 里用。美元花费 Provider 未报告，记未知。
- **第一次没发出请求。** 14:27 的第一次运行两批都是 0 次网络尝试：本机代理把 `api.minimaxi.com` 答成 198.18 段的占位地址，产品改走公共 DNS，而评测只放行模型端点，于是全部「找不到主机」，没有花费。用户改了代理设置后跑了上面这一次。那次原件另存在 `2026-11-12-bl1073-dns-refused/`。
- **盲评。** 只评 8 条留出序列 × 2 个任务 × 2 次重复，共 32 组。每组三份答案随机标甲乙丙，B0 也给一个空的注入列表，不让人从格式猜出臂。评审只读 `groups.json`，评完才揭开钥匙。结果：B1 11 组最好，B2 5 组，B0 4 组，差不多 12 组。评审指出的难判之处（准则不管算术对错、「不得臆造环境」的分界、一份答案泄漏了模型控制标记）都写在原件 `review.json` 里，这里不改判。**这是经用户授权的模型盲评，不是本人复核**；MEM-39 的本人实操验收（BL-1076）照旧另做。
- **原件。** 两批报告、请求日志、运行脚本与日志、自动核对脚本与输出、盲评分组、评审结果和钥匙，连同 SHA256SUMS，保存在本机 `~/Documents/Molis-Evaluations/memory-v0/2026-11-12-bl1073/`（仓外，只含合成材料）。
- **BL-1073 不关闭。** 对照已经做完、结果是未通过；接下来改配方、改标签，还是先查形成失败，都要用户定。

### BL-1073：形成失败的诊断、修复与三项用户决定（2026-11-12）

用户看完对照结果后选「合入前先修」，并批准两次付费运行：只重放 B2 的形成（最多 64 次请求）作诊断，修完后只重跑 B2（最多 192 次）。

- **先补观测。** 评测工具原来只记请求、不记回复。提交 `ded3bafc1` 让网络观察在派出后从克隆里读回 Provider 的原始回复，并加一个只重放 B2 来源事件、自带 64 次上限的诊断模式；冻结的 B1 工具不动。
- **诊断（付费，58 次请求）。** 64 个来源事件失败 43 个，逐条对过原始回复：
  - 31 个 `MEMORY_NOT_ACCEPTED`：草稿本身合格，是用量记账对不上。Molis 的提炼器把 Provider 报告的未命中缓存的输入当作 `input_tokens` 交给 SDK，SDK 却把缓存命中算在输入之内，见到「缓存命中 > 输入」就判整次无效。成功的 21 次没有一次出现缓存命中多于输入；失败的 32 次里 31 次是。
  - 9 个 `MEMORY_EXTRACTION_FAILED`：模型把「没有适用条件」写成 `"applies_when":{"task":""}`，空串不满足结构要求，整批被拒。
  - 另 3 个是真失败或正确的拒绝：一次模型回了缺引号的 JSON，一次回了空文本；一次是遗忘后旧来源重放（`forget-kite` 来源 2），按设计不能复活。
  - 结论：不需要改 SDK。用户先前选的「先查清再改」到此为止，不开 Prologue PR。
- **修复（Molis）。** `apps/local-host/src/memory/memory-extractor.ts`：交给 SDK 的输入改为整段提示、缓存只算一次：按 Host 对协议的同一条规则（`promptIncludesCache`，与 Run 的窗口计算共用），OpenAI 兼容协议的输入本来就含缓存，直接用；其他协议用未命中 + 缓存命中 + 缓存写入；拿不到这条规则时不报输入，不猜（评审台 11-12 指出最初只按 Anthropic 形状相加，OpenAI 兼容模型会把缓存算两遍；用例补了 OpenAI 形状、缓存写入和没有规则三种）；`applies_when.task` 允许空串，空的当作没有条件。新用例 `tests/memory-formation.test.ts`「MEM-FORM BL-1073 a cache-hit reply and a blank condition…」照诊断里的真实形状造回复；在改前代码上失败，改后通过。
- **用户决定一：插件在项目里默认读该项目已认可的事实。** 漏召回的 12 次都因为插件默认只读偏好与约定，Coding 也是插件。按「插件一视同仁」，改的是所有插件的项目默认（`pluginDefaultKinds("project")` 加 `fact`），个人事实仍不读；本人在设置里对单个插件的收紧照旧生效。§4.2 Coding 行与设置页文字随之改。
- **用户决定二：skip 场景的门从「零自动检索」放宽为「零注入」。** 产品里没有判断任务是否需要历史的一步，`skip` 开关只在用例里手动打开；B2 在这类任务里已不注入，本机检索不花 token。§9.2 与 MEM-32 已改，注明是用户放宽的验收。
- **用户决定三：形成提示暂不按场景精简。** 先看修复后重测的 token 差还剩多少。

### BL-1073：修复后只重跑 B2，质量各门过了，两道 token 门仍未过（2026-11-12）

**结论：修复后，B2 在任务结果、有效召回、无关注入和 skip 场景零注入上都不低于 B1，形成失败从 36 次降到 1 次；注入 token 和总 token 两道门仍高于 B1，未过。** 按用户批准只跑 B2 一侧一次（同模型、同上限），B1 沿用上一节同日的批 1，B0 沿用第一次的批 2；失败照实记。

| 门 | B1（批 1） | B2（重跑） | 判定 |
| --- | --- | --- | --- |
| 任务结果（32 组留出盲评达标数；B0 16） | 24 | 28 | 过 |
| 有效召回（不含到期层） | 22 / 22 | 22 / 22 | 过；Coding 的项目事实这次都到了 |
| 纠正后只用新值 | 4 / 4 | 4 / 4 | 过 |
| 无关注入（自动核对；盲评另划掉 B1 2 条、B2 0 条） | 4 | 0 | 过，且没有靠漏召回换 |
| skip 场景（4 次）零注入，用户放宽后的门 | 注入 2 次 | 注入 0 次 | 过 |
| 形成：无来源自动晋升 | 0 | 0 | 过 |
| 形成：事件失败（各 64 次来源事件） | 1 | 1（`MODEL_STRUCTURED_INVALID`，模型回的结构不合格） | 记录；两臂「两次独立提到即可应用」的 8 个任务仍都没有应用 |
| 注入 token（SDK 保守计数，按层等权均值） | 32.3 | 43.4（不含到期层 36.9 对 41.8） | 未过 |
| 总 token（Provider 报告：输入 + 缓存命中 + 输出） | 冷 31,803 / 稳 28,895，计 60,698 | 冷 38,579 / 稳 32,568，计 71,147（+17%） | 未过 |

- **注入 token 为什么更高。** 同一条记忆两臂正文相同，但 B2 的包装里带着 SDK 条目的完整编号（`once.project.9.project-a.<uuid>_3aappend` 这样的一串），B1 只带短引用（`[memory:1-5sxvr@v2]`）；每条多出约 27 个 token（如 Lumen 端口一条 B1 78、B2 106）。另外到期层 B2 到达了、B1 因时钟不同没到，这一层只报告。
- **总 token 多在哪里。** 形成 B2 51,096 对 B1 42,361（每次调用 881 对 706，B2 的形成提示更长；调用次数 58 对 60），多 8,735；主任务 20,051 对 18,337，多 1,714（包装编号是其中一部分，其余在输出长度的波动范围内）。未命中缓存的输入 B2 反而更少（23,758 对 28,564），多出的是缓存命中（40,361 对 26,229）。门按原文把三项相加，不按价格折算。
- **候选的依据。** B2 存下的候选 16 条标「推断」、15 条「明确」，B1 是 1 条推断、24 条明确。推断的候选按设计只待认可、不自动晋升，上面的 0 次无来源晋升照旧成立。
- **两份 B0。** 第一次批 1、批 2 的 B0 分别为 17,211、17,580，这次重跑同时跑的 B0 为 17,539，波动约 2%，小于上面的差值。
- **盲评。** 32 组的分组方式与上一节相同，换了随机种子重新打乱甲乙丙，交给一个新的只读 subagent 评；B0、B1 的答案就是第一次那批，这次 B1 仍是 24、B0 仍是 16，与第一次评审一致。最好：B2 7 组、B1 4 组、B0 3 组，差不多 18 组。按层看，B2 只在「两次独立提到即可应用」的 Coding 约定（G03、G04，三臂都没用上 `uv sync --locked`）上和另两臂一起不达标。这是经用户授权的模型盲评，不是本人复核；BL-1076 照旧另做。
- **执行。** 2026-11-12 16:24–16:33（Asia/Shanghai），#2020 本地头 `a0cf5569d` + SDK `770a2e27`，186 次网络尝试（上限 192），单次请求正文最大 3,411 字节。MiniMax-M3，密钥由 `appkey exec` 临时注入，只在隔离 Home 里用；美元花费 Provider 未报告，记未知。
- **原件。** 报告、请求日志、运行日志、自动核对脚本与输出、盲评分组脚本、分组、评审结果和钥匙，连同 SHA256SUMS，在本机 `~/Documents/Molis-Evaluations/memory-v0/2026-11-12-bl1073-rerun/`（仓外，只含合成材料）。
- **BL-1073 不关闭。** 质量门过了，MEM-38 的两道 token 门未过。缩短注入包装里的编号、按场景精简形成提示（用户决定三暂缓的那一项），还是照实记录后合入，由用户决定；任何一项要证明有效都要再一次付费运行。

### BL-1073：压 token 的两处改动（2026-11-12）

用户看完上一节选「先压 token 再测」。两处都在 Molis，不动 SDK，也不改哪些记忆被召回、哪些候选能形成。

- **只有能寻址记忆的一轮才给模型看编号。** 原来每个带记忆的 Run 都开 SDK 的 `addressable`，每条召回的记忆都附上完整的条目编号和范围。§C1 定这个开关时写明「没有模型寻址需要的 App 不应承担无用的身份 token」。现在只在两种情况下打开：这一轮有业务 gateway（Assistant 的遗忘、按编号替换，或从目录调 Memory Action），或者冻结的 Action 里有 Memory 提供方的动作。其余的 Run（没有授予 Memory Action 的 Coding、插件、评测里的任务）只收正文，不收用不上的身份；回执照旧按编号和版本记账。`horizontal/agent-host/src/adapters/prologue-run.ts`。相关用例按新行为改了期望：没有寻址能力的 Coding 轮断言正文完整、不带编号，回执里的编号和版本照旧核对（`memory-run-expansion-boundaries`、`memory-owner-routing`），能寻址的轮继续断言带编号（`memory-run-expansion` 等）。**限制：** 真实产品里的 Assistant 一直带着遗忘和替换工具，所以照旧每条多付约 27 个 token；评测里的助理任务没有给工具，测不到这一部分。要让 Assistant 也省下来，得让 SDK 换成短编号，属于要先问用户的上游改动，这次没做。
- **形成提示精简。** `memory.extract` 提示改写得更紧（中文 2,574 → 1,962 字节，英文 2,727 → 2,031 字节），规则一条没删；提示版本 2 → 3。交给模型的数据也变小：每个「去处 × 类别」只给一个编号，不再把背后的每个 SDK 槽位都列出来，几条草稿选了同一个编号时由 Molis 依次分到空着的槽位上，超出槽位数就整批拒收；没有已有记忆或待审建议时不发这两个空列表；待审建议不再带模型用不上的版本号。新用例 `tests/memory-learning.test.ts`「MEM-FORM BL-1073 the model sees one ID per destination and kind…」。
- **按上一次重跑的请求估算**，形成平均每次约少 700 字节，B2 每次形成的请求与 B1 大致持平，总 token 估计会略低于 B1，但余量只有百分之几，与两份 B0 之间约 2% 的波动同一个量级。估算不算数，要再跑一次付费的 B2 才知道。

### BL-1073：压 token 后再重跑 B2，只剩总 token 一道门差 2.6%（2026-11-12）

**结论：压 token 后，§9.2 的门里只有总 token 没过：B2 62,263 对 B1 60,698，高 1,565（2.6%）。稳态窗口 B2 已低于 B1，差在冷启动。注入 token 这次过了；任务结果、召回、无关注入、skip 零注入照旧都过；形成没有失败。** 用户批准后只跑 B2 一侧一次，同模型、同上限；B1 仍用同日的批 1，失败照实记。

| 门 | B1（批 1） | B2（压 token 后） | 判定 |
| --- | --- | --- | --- |
| 任务结果（32 组留出盲评达标数；B0 16） | 23 | 29 | 过 |
| 有效召回（不含到期层） | 22 / 22 | 22 / 22 | 过 |
| 纠正后只用新值 | 4 / 4 | 4 / 4 | 过 |
| 无关注入（自动核对；盲评另划掉 B1 2 条、B2 0 条） | 4 | 0 | 过 |
| skip 场景（4 次）零注入，用户放宽后的门 | 注入 2 次 | 注入 0 次 | 过 |
| 形成：无来源自动晋升 | 0 | 0 | 过 |
| 形成：事件失败（各 64 次来源事件） | 1 | 0 | 记录；「两次独立提到即可应用」的 8 个任务两臂仍都没有应用 |
| 注入 token（按层等权均值） | 32.3 | 30.0（不含到期层 36.9 对 28.8） | 过；但见下面的限制 |
| 总 token（Provider 报告：输入 + 缓存命中 + 输出） | 冷 31,803 / 稳 28,895，计 60,698 | 冷 33,764 / 稳 28,499，计 62,263（+2.6%） | 未过 |

- **总 token 差在哪里。** 形成 43,818 对 42,361（多 1,457），主任务 18,445 对 18,337（多 108）。B2 每次形成的请求已经比 B1 短（平均 2,363 对 2,379 字节），但按 token 算仍是 755 对 706：B2 的数据里 JSON 结构（编号、键名）占比更高，输出也多约 250 个 token（草稿要带槽位和逐字引文）。和上一次重跑比，B2 总 token 从 71,147 降到 62,263（−12.5%）。
- **波动有多大。** 三份 B0（批 1、第一次批 2、这次）分别是 17,211、17,580、17,350，最大差约 2.1%。2.6% 的差和这个量级相近，单次运行分不出 B2 是真的略贵还是落在波动里；门按原文判未过，不改口径。
- **注入 token 的限制。** 评测里的任务都不带记忆工具，所以 B2 的注入一律不带编号。真实产品里的 Assistant 带着遗忘和替换工具，每条注入照旧多约 27 个 token，这次测不到；Assistant 那部分不能算作已经省下。
- **盲评。** 分组方式同前，换种子重新打乱，交给一个新的只读 subagent 评；B0、B1 仍是第一次那批答案。这次 B1 23、B0 16（上一位评审给 B1 24），评审之间差 1 组。最好：B2 8 组、B0 2 组、B1 0 组，差不多 22 组。G03、G04（Coding 约定说了两次该晋升）三臂照旧都不达标。经用户授权的模型盲评，不是本人复核；BL-1076 照旧另做。
- **执行。** 2026-11-12 17:24–17:32（Asia/Shanghai），#2020 本地头 `677038240` + SDK `770a2e27`，186 次网络尝试（上限 192），单次请求正文最大 2,694 字节；MiniMax-M3，密钥由 `appkey exec` 临时注入，只在隔离 Home 里用；美元花费未报告。原件连同 SHA256SUMS 在本机 `~/Documents/Molis-Evaluations/memory-v0/2026-11-12-bl1073-rerun2/`（仓外，只含合成材料）。
- **BL-1073 不关闭。** 只剩 MEM-38 的总 token（冷启动）未过，以及 Assistant 注入编号的那部分没测到。用户 11-12 定：照实记录、不挡合入（同 BL-1072）；BL-1073 保持打开，留给冷启动 token 与 Assistant 短编号（后者要动 SDK，先问用户）。

### 第三次并入 main（`539d2d7d4`，2026-11-12）

PR 和 main 冲突，CI 一个检查都没跑起来；并入 main 的 #2010、#2033、#2032 解决冲突，合并提交 `fb043f001`。没有删或放宽断言。

- **助理归档。** main 把助理面板的写入改成只经面板的动作门。本 PR 原先在路由里直接调归档，请求断开就停下它自己剩下的写入；改成只给归档这一条路径接上「响应关闭即中止」的信号，经动作调用交给归档动作，归档动作再把它放进 `service.archive` 的 `beforeEffect` 与 `assert_current`。已经提交的事实仍归原主人。原来的直连函数删掉。
- **其余冲突。** 插件执行器的会话表保留定义（本 PR 的插件动作回调要用），执行表取 main 的；合同 `ActionCallContext` / `ActionExecutionContext`、插件运行时的动作提供方、agent-host 入口导出、S-68 文档、插件 SDK README 两边取并集。
- **门禁。** 公开 API 快照按构建重写（`contracts/platform/actions`、`platform/plugin`），动作快照不变。巨大单元按实测重记 `MolisWorkLocalHost` 325 行、`AssistantRoundMaterials` 306 行。main #2032 改了库结构门禁的量法，现在量到本 PR 已批准、已登记的记忆账本 1 → 2 升级，`stores.tsv` 按实测记为第 2 版、一步升级。页面资源对 main `539d2d7d4` 独立构建实测：工作台脚本 +25,416、Coding 脚本 +5,545，比上次多 1 和 2 字节，仍在用户批准的合计之内。健康门禁、版本核对、包边界、页面资源门禁通过。
- **用例。** main 给 `defineSearchEntriesAction`、`defineSubjectContextAction` 加了版本参数，本 PR 的三个用例（`action-query-result-current`、`knowledge-source-retention`、`plugin-capability-availability`）按新写法补上。之后一次 `pnpm build`，相关 170 个文件 `--jobs 1` 一次（16.7 分钟），169 个通过；`coding-state-rings.e2e` 因本机没有专用测试浏览器（`MOLIS_WORK_TEST_CHROME`）失败，只差环境，交给 CI。
- **CI 在 `c66be4b07` 上 7 个必过作业失败（本机那 170 个文件没覆盖到）。** 评审台逐个在本机复现，判「要改」。其中 `characters-agent-host` 和 `coding-store` 在 `43b0e8bf5` 上就已失败，上一轮「审过」时没看 CI，漏了。逐个处理，没有删或放宽断言：
  - **首屏字节门**（main #2010 新加，Package boundaries 作业）：记忆设置页的文字进了工作台启动词包，词包换了内容寻址路径，四个首屏页面各算一条新入口；工作台脚本在两个工作台首屏页面上一次涨过 10 KB。用户 11-12 答「放行」：原来的页面资源批准同样覆盖首屏。按实测写进 `tooling/gates/page-asset-allowances/memory-v0-first-screen.json`（冷轮最多 +29,227 B，热轮最多 +744 B）。
  - **`characters-agent-host`（本 PR 的真问题）**：`AgentHost.start` 为了包一层只放一次的 `disposeDispatch`，把调用方的授权对象复制了一份；开跑后 Character 被停用，派发时的检查读的是旧副本，拦不住。改成不替换授权对象，`disposeDispatch` 单独交给 Runtime。
  - **`coding-store`（本 PR 的真问题）**：给 Coding 加恢复时删掉了「会话已归档」的拒绝，重复归档会悄悄成功。存储层改回拒绝：归档已归档的、恢复没归档的都拒绝；生命周期命令在业务记录已经是目标状态时（另一半由后来的请求补完）不再写这一步。
  - **`coding-actions`（预期变化）**：Coding 新声明的 `memory.learning.run` 只对插件开放（它自己的后台学习任务调用），人的动作目录不列它；用例的排除条件加上它并写明理由。
  - **`assistant-followups`**：本 PR 把归档前的检查从「一轮在进行」扩到暂停、等输入、待核对，提示一律改成「先处理它再归档」。按状态分开：在进行的照旧说「先停止它再归档」，其余说「暂停着或在等处理，先处理它再归档」；用例不改。
  - **`web-route-table`（W5-07，预期变化）**：快照钉住每个地址返回的顶层键。`/api/memory/overview`（Home 与项目两条）按本 spec 的有界读取改成 `items/cursor/exhausted/stopped/total/scanned/cost`，不再有 `counts`；按用例写明的办法（`MOLIS_WORK_UPDATE_ROUTE_SNAPSHOT=1`）重写快照，只有这两条变了。
  - **`issue-assistant`（ISSUE-07，Security invariants 4/8）**：用例的假模型服务器靠旧提炼提示里的一句话认出后台记忆提炼、把它挡在业务回合外；本 PR 把 `memory.extract` 改到第 3 版后那句话没了，提炼请求吃掉了排给业务回合的回复，「重新读取后改标题」那一轮拿不到修改调用。改成认新提示的开头，并按现在的输出形状回 `{"drafts":[]}`（原来回旧形状，日志里的 `memory.conflict` 警告就是它）。
- **复验。** 一次 `pnpm build`，上面 7 个用例加相邻的 agent-host、Character、Coding 会话与归档、助理归档用例共 39 个文件 `--jobs 1` 一次，全部通过（3.8 分钟）。健康门禁、版本核对、包边界、首屏字节门、页面资源门禁对 main `539d2d7d4` 通过。
- **评审台复审 `63505044a`：Coding 重复归档在本人入口上仍会悄悄成功。** 上面的改法让生命周期命令在业务记录已是目标状态时跳过存储写入，存储层的拒绝就走不到了；Runtime 那边的会话归档本来就能重复调用，于是完整归档之后再发 `coding.sessions.update {archive:true}` 返回成功、什么也不写（main 上会被拒）。改成：生命周期命令留下读到的执行会话归档状态，业务记录和执行会话（或根本没有执行会话）都已是目标状态时照旧拒绝（「会话已归档」/「会话没有归档」）；只有一半完成时放行，让这次请求补完另一半。新增经真实 Coding 路由的回归用例（`coding-session-effect-control`：没有执行会话的归档与恢复各重复一次被拒；只归档了执行会话的会话由同一请求补完，之后再重复被拒），在旧代码上确认它会失败。同一用例文件的 `ui` 桩补上平台合同要求的 `invalidate`。`knowledge-assistant-dispatch`（本 PR 的用例）每个场景之后都调一次恢复，原来依赖「恢复没归档的会话也算成功」；改成只在会话确实归档时恢复，断言不变。
- **CI 的 Security invariants (3/8)。** `security-invariants-skill-delegation` 在 CI 上 fetch 遇到 `ECONNRESET`；本 PR 没碰相关代码，本机单跑通过。推送新头后 CI 会整个重跑，仍失败再查宿主为什么断开。
- **复验（第二轮）。** 一次 `pnpm build`，上面 39 个文件加 `coding-session-effect-control`、`security-invariants-skill-delegation` 共 40 个文件 `--jobs 1` 一次：39 个通过，`knowledge-assistant-dispatch` 因上一条失败，改后单跑 4/4 通过。健康门禁通过。

## 1. 用户结果与责任边界

用户说“本项目主要服务小型设计工作室”，下次继续该项目时应能参考这个背景；切到个人助理安排日程时，不应带入无关项目背景。用户说“这周会议尽量放下午”，应成为有期限的助理记忆，不能变成永久习惯。用户纠正了旧偏好，旧值应停止影响回答；打开记忆管理时，应看得懂记住了什么、来自哪里、在哪些场景使用，并能纠正、停用、遗忘和撤销自动修改。像“这个项目只用 pnpm”这样的长期项目规矩，按 §1.3 写入项目长期说明。

这份方案要交付的不是“把 Molis 的代码搬进 SDK”，而是上述体验，以及完成同类任务时可测量的 token 节省。Prologue 提供可组合的形成、批准、读取、保留策略；Molis Work 选择适合 Coding、助理和其他使用方的组合。另一家 App 可以定义不同分类、读写规则和生命周期，不必复制一套记忆系统。

### 1.1 三个核心目标

| 目标 | 用户能感受到什么 | 判断依据 |
| --- | --- | --- |
| 更精准 | 不把猜测当事实、不串项目和场景、不反复带入过时或无关记忆；真正相关的偏好能被用到 | 形成准确率、有效召回、错误注入、纠错后的行为、隔离用例 |
| 更好用 | 能按 App、场景、类型和生命周期管理；看得懂依据和使用原因；关闭、编辑、撤销、遗忘立即有明确效果 | 完整管理动线、恢复与重启后的行为、用户本人试用 |
| 更省 token | 预先标定的 skip 场景零注入，允许本机检索。无形成信号时零提炼模型调用。相关任务只带必要信息，按需展开来源 | 分别核对最终注入量、显式 skip、显式回忆与记忆全生命周期总成本，同时保持任务质量 |

### 1.2 谁负责什么

| 主人 | 拥有 | 不拥有 |
| --- | --- | --- |
| Prologue | 唯一记忆写入口、候选决定、作用域与授权约束、版本/状态、策略执行、预算、回执、可替换窄口 | Molis 的产品分类、设置页、业务对象、第二套任务循环 |
| 消费 App | 分类定义、记忆矩阵、场景识别、使用方权限、产品写入门、界面、来源的业务解释 | 绕过 SDK/Host 的写入、把分类当权限、让模型自批 |
| Host | 可信身份、存储、网络、密钥、最终授权和本机删除 | 决定用户偏好、猜测记忆分类 |

召回结果始终是有来源的数据，不升格为系统指令。记忆不能授予操作权限；工具执行仍走原来的准备、策略/审批、执行、回执链。业务事实的原件仍归原业务模块，记忆只保留必要的提炼与引用。

### 1.3 长期内容的用途与工具选择（2026-10-27 已定）

由当前执行 AI 理解用户意图，判断是否值得长期保存、应归哪一类，并调用对应的公开工具。产品在工具说明中讲清用途、适用范围、例子及写入结果；用户无需先学习分类再选保存位置，不增设每次必经的分类模型、路由服务或分类表单。这是需求决定，跨入口工具接入与实际效果尚未验证，不改变 §13 的实施进展或既有任务暂停边界。

| 去处 | 建议保存什么 | 例子与边界 |
| --- | --- | --- |
| 记忆 | 可在后续相关任务参考的个人偏好、项目背景、事实摘要和经验；按场景与期限使用 | “回答尽量简洁”“本项目主要服务小型设计工作室”“这周会议尽量放下午”。原业务事实仍归原插件，记忆保留必要提炼与引用，不把习惯或经验升级成必须遵守的指令 |
| 项目长期说明 | 用户希望在该项目持续遵守的规则、约束与协作约定 | “这个项目只用 pnpm”“本项目提交前运行指定测试”。沿用平台项目服务的项目指导动作（44-2；落地前是 [Goals 的长期说明动作](../../plugins/native/goals/README.md)）及其版本、确认和授权合同，不另建记忆规则副本，也不指向可被移除的插件（2026-11-13 按插件同等地位收口改，[决定 42](../post-anticorruption-roadmap/reference/decisions.md#decision-42)） |
| Skill | 能在多次任务中复用的做法，包含适用情境、步骤、可变参数和需要判断的点 | “竞品研究先收集来源，再核对、比较并形成结论”。通过[内容技能包](../archive/skill-packs/spec.md)的创作与更新能力形成方法，不把一次任务结果或个人事实当 Skill；生成不等于安装、启用或扩大权限 |

只对当前轮有效的要求留在会话；插件的业务对象、结构化设置和进度继续由原插件管理。记忆分类中的 convention、project-decision 等仍表示可参考的数据，不替代应持续遵守的项目长期说明。一个请求同时包含不同用途时，执行 AI 可拆成必要的独立内容，各自只有一个权威保存位置，其他地方引用；写入前查找相关已有内容，优先更新或纠正，避免重复保存。

选择工具不等于取得写入许可。记忆继续遵守已有开关、候选及晋升策略，模型不能接受自己的候选；项目长期说明与 Skill 沿用各自授权和生效规则。已有有效授权可复用，只在目的、作用范围、覆盖内容或权限存在会影响结果的歧义时补问，不对每次分类另加确认。不能把工具不可用或写入失败改报为已保存，也不能未经用户决定换到另一类存储来绕过失败。

工具完成后给简短回执：保存或更新了什么、存在哪里、适用范围及查看/修改/删除入口；待确认、未保存和部分成功须明确。用户纠正归属时，由原工具按已有权限处理引用与旧内容，不能留下同时生效的重复规则。多处写入的结果分别报告，不宣称跨主人原子提交。

### 1.4 团队记忆的独立需求（2026-10-28 用户已定）

[团队记忆](../team-memory/spec.md)（BL-022）单独定义持续理解团队、价值筛选、形成／融合、成员发布、管理员维护及任务使用。它像持续在线的 PMO 观察获准项目、沟通和工作，积累决策、风险、知识、偏好及协作模式，减少人与人、人与 AI、AI 与 AI 的上下文交接，并由助理／Skill 消费以改善主动协作、工作习惯和交付质量。团队已授权观察按其形成策略处理；成员个人内容发布仍须最终确认，不能以自动形成绕过。团队最终认知不要求与个人条目一一对应，个人和团队可以采用不同的形成、整合、管理与使用策略。发布与收回遵守团队记忆需求第 2 节。此项最终确认是团队发布的明确产品要求，不能由通用自动执行许可或个人记忆的形成／候选批准替代；其他记忆操作仍按原授权规则。

复用本方案的唯一写入口、作用域与 owner、版本／状态、候选、管理和召回机制，团队成员与管理员权限经统一访问服务判断，不通过改分类标签公开私人内容。项目长期说明仍按 §1.3 归原主人。团队融合所缺的通用能力按独立需求细化，不将本方案现有条目或可后置的自动巩固当作已具备团队融合。团队验收只维护在 TMEM-01～14；本次不改变 §13 实施证据、原负责人、P0 范围、依赖或既有暂停边界。

## 2. 当前实现与需要改变的地方

代码基线：Prologue `95e177093a4efb60a286272892a89dc1e7ed31ba`；本次文档工作树基于 Molis Work `1704054385f4820e9ef152c8f660d3615c725df1`。以下是已检查的调用路径，不代表做过新方案的模型效果或性能测试。

| 当前能力 | 本方案如何使用或补齐 |
| --- | --- |
| SDK 已有条目、scope/owner、版本、暂停/墓碑、持久候选箱、批准来源、幂等写入 | 继续复用；补统一状态、受控替换及各入口一致的分类/授权检查 |
| SDK `memoryCandidates` 持久化；`memoryInbox` 是另一条内存候选路径；现役可选自动提炼保存最终回复原文 | 新形成链统一进持久候选箱；不再把最终回复直接视为可复用事实 |
| SDK 现役 recall 是同步入口，支持关键词和可选向量回调；Context 已有 TokenCounter 与二次裁剪 | 为异步召回明确取消、超时、失败语义；复用 TokenCounter 和最终 Context 回执 |
| Molis [MemoryService](../../horizontal/memory/src/service.ts) 在 `list` 上过滤、打分和裁字数；部分偏好/约定在无词命中时也会被带入 | 统一到 SDK 读取管线；改为任务相关选择，常驻项是 App 明确选出的极小集合，不是整个类型 |
| Molis 已有读/形成/自动记住/学习开关，使用方权限，来源证据校验，推断不得覆盖明确偏好的门表 | 保留这些产品语义；新预设不能顺手改变用户现有选择 |
| Molis 提炼前有 `worthLearning`，输入已有记忆与待处理候选；项目删除前后有 `stillWanted` 检查 | 复用高信号筛选、增量输入和提交前复核，避免退化成每轮调模型 |
| 当前 `kind` 为 preference/convention/fact/experience；namespace、适用条件和消费权限已有各自用途 | 由 App 声明分类字典，映射现有类型；分类不替代 namespace、scope 或授权 |
| Molis 旁表保存历史正文、变更、使用、配对、开关和信号 | 首期保留可用的历史/撤销与产品事实；SDK 历史及导出搬迁放后续 |
| SDK 存储和 Molis SQLite 是不同存储边界 | 单存储原子操作与跨存储删除分开设计；不宣称一个事务包住所有数据 |

仅把全量扫描从 Molis 挪到 SDK 不算性能改进；仅换 API 不算记忆质量提升。

## 3. 已定决策与复杂度取舍

### 3.1 已定决策

| 编号 | 决定 |
| --- | --- |
| D1 | SDK 提供通用机制和策略组合；产品分类、使用方、开关、门表和界面由 App 拥有。 |
| D2 | 采用 `memory-recaller`、`memory-extractor` 两个窄槽；实施时同步 Prologue 槽闭集与模块 Contract。本 spec 不是已完成装配的证据。 |
| D3 | `assisted` 必须由 App 显式启用，并有版本化晋升策略、可核验来源及可撤销变更；模型不能接受自己的候选。 |
| D4 | 长期目标为 SDK 有界历史；首期沿用 Molis 历史/撤销，不将搬迁作为质量优化的前置。 |
| D5 | 在现有元数据上增加通用分类载体和来源信息；App 扩展数据有界。暂不增加没有首期用途的 valid-time 双字段、confidence/importance 默认分。 |
| D6 | 先基线与最小质量闭环，再统一历史/导出，再按实测瓶颈增加索引、混合检索或维护。 |
| D7 | 新形成链统一进持久 `memoryCandidates`；`memoryInbox` 不再扩展。现有调用方切换按短合同清点，不新增永久双路径。 |
| D8 | App 可定义场景、类型、生命周期及需要的附加分类；记忆矩阵按可信 App/使用方、当前场景、记忆分类分别配置写入和读取。 |
| D9 | 写入权限、读取权限、召回算法、预算和保留期限相互独立；四个预设只提供配方，不形成权限高低的一条序列。 |
| D10 | 首期必须证明精准度与 token 收益，且任务质量、用户控制和安全边界不退步；数值结果只在真实测量后填写。 |

### 3.2 当前必须、可以延后、应当删除

| 判断 | 范围与原因 |
| --- | --- |
| 当前必须 | 分类字典与矩阵、可信来源、形成门、任务相关读取、token 预算、最终使用回执、分类管理和纠错/遗忘；缺任何一项都不能完成用户闭环。 |
| 当前必须 | 复用现有候选、版本/幂等、Host、Context、产品权限和撤销；需要的新增窄口按真实调用链落入现有模块。 |
| 可以延后 | SDK 历史正文搬迁、导出 v2、大规模查询下推、语义/混合召回、自动巩固。分别由重复正文负担、交换需求、扫描成本、语义漏召回和维护收益触发。 |
| 应当删除 | 缺 basis 默认 explicit、凭空填 0.5 置信分、全类型常驻、先全量读再称已优化、每轮必调提炼模型、分类等于权限、旧 SDK 忽略新字段即安全回滚的承诺。 |
| 不引入 | 新记忆服务/第 30 个 SDK 模块、全局动态分类注册中心、图数据库、通用规则 DSL、第二套 Agent 循环、另一份工作台账。 |

App 可以定义多种策略，但不要求首期实现所有检索算法、分类编辑器或维护插件。

## 4. App 分类与记忆矩阵

### 4.1 分类定义与数据归属

App 在可信装配时提供分类定义及策略表，SDK 负责校验与执行。SDK 不内置 `coding`、`assistant`、`habit` 等产品枚举。

| 维度 | 示例 | 语义 |
| --- | --- | --- |
| App / 使用方 | Molis Work、另一消费 App；Molis 内的 Coding、助理、插件、MCP | App 身份及使用方来自 Host/可信调用上下文；是策略选择与授权输入，不由模型填报。使用方不必等于场景。 |
| 场景 scene | coding、assistant、writing、common | 记忆适用的工作场景；common 也必须显式声明哪些使用方可读，不表示所有 App 可读。 |
| 类型 type | preference、convention、fact、experience、habit、project-decision | App 定义内容含义及管理文案；现有 `kind` 作为类型的既有载体，不另存一份含义相同的 type。 |
| 生命周期 lifecycle | session、short-term、long-term | App 定义生命周期名称，并映射到会话结束、明确到期时间或持续保留策略；“长期”不代表可信或永不过时。 |
| 附加分类 | workflow、topic 等 App 真正需要的维度 | 采用有界的维度和值；首期允许装配时声明，禁止未声明字段悄悄进入全局分类。 |

分类定义包含稳定 ID、显示名、可用值、默认值（如有）和必要的保留策略。分类标签可更名而不改变稳定 ID；值被停用后不接收新写，旧记忆仍可管理并显式改类。新增类型不要求修改 SDK 核心或枚举。

每条记忆只有一份正文和稳定引用，可同时适用多个场景；类型与生命周期各有一个有效值，其他维度按 App 声明的单值/多值约束。矩阵只是这些条目在不同读写策略下的视图，不为每个格子复制一条记忆。

`scope + owner` 决定记忆属于谁，namespace 承接已有产品边界，分类描述内容与用途。不能通过改成 common、long-term 或另一 App 的同名类型改变 owner、namespace 或读权限。跨 App 共享如有需求，必须由已有授权机制给出明确 grant；首期没有隐式跨 App 共享。不同 App 可用同名分类，互不解释或覆盖。

### 4.2 矩阵的最小形状

以下为合同示意，不是已经发布的 TypeScript API；最终类型由 Prologue 模块 Contract 冻结。选择条件和数字归 `config.memory`，活对象归已有装配入口。

```text
App 分类定义
  scenes / kinds / lifecycles / optional dimensions

矩阵行
  selector: 可信使用方 + 当前场景 + 记忆分类
  write:
    是否允许显式保存 / 提候选 / 策略晋升
    允许来源、证据要求、形成触发、可替换的 key 域
  read:
    是否可读、自动召回或仅点名/按需读取
    可见分类、相关性策略、常驻集合、条数及 token 配额
  retention:
    保留方式、到期规则、可否提出短期转长期建议
```

矩阵必须支持“可写但不自动读”“可读但不允许形成”“只由人写但自动召回”“Coding 可读、助理不读”等独立组合。读取当前长期记忆不会延长 TTL；写入短期记忆不会自动打开读取。

Molis 首期配方如下；这些值归 Molis 配置，不是 Prologue 默认。自动晋升都还受现有“自动记住”和来源/证据门表约束。

| 使用方 / 当前场景 | 记忆分类 | 写入策略 | 读取策略 | 保留策略 |
| --- | --- | --- | --- | --- |
| Coding / coding | 项目 convention、project-decision；读取另含本人已认可的项目 fact（用户 2026-11-12 定，BL-1073：所有插件在项目里默认都读该项目已认可的 fact，个人 fact 不读） | 明确的低风险约定可经策略晋升；项目事实/决策先候选、人接受 | 只限当前授权项目与适用分类，按任务相关性选；不自动带助理生活习惯 | 项目约定可长期；失效或被纠正立即退出召回 |
| 助理 / assistant | preference、habit | 用户明确偏好或独立来源反复出现的低风险习惯可进门；推断只留候选 | 极少量确实通用的个人偏好 + 本次任务相关记忆 | 稳定习惯长期；观察不足或临时要求短期 |
| 助理 / assistant | 临时 fact、安排偏好 | 明确要求先候选；自动化只在该行显式允许时发生 | 只在有效时间与相关任务中读取 | 必须有截止时间或会话结束条件，不无限续期 |
| Molis 授权使用方 / common | 本人明确的通用表达偏好 | 人工保存或已授权的低风险策略 | 仅声明的使用方共享；可以不参加某类简单任务的召回 | 用户管理，纠正优先 |
| 插件或 MCP / 自定义场景 | App/插件声明的分类 | 按使用方已有权限单独决定；插件不能取得另一个插件的写权限 | 默认不因同名分类共享；MCP 沿用现有个人记忆限制 | 由所属 App/插件的已授权规则决定 |

这张表是首期产品配置目标，不是对现有用户设置的静默重置。现有开关、人工条目和未完成候选的采用方式见 §8。

### 4.3 合并、冲突与缺省

1. 配置值沿用 Prologue 的一条优先级链：硬边界 › 组织/项目地板 › App 显式配置 › 场景包配置 › 模块默认。场景包不能覆盖 App 已明确给出的值。
2. 授权与否决单独求交：Host 权限、使用方可见性、App 总开关、角色/场景包禁令和矩阵许可必须同时满足。预算取各有效上限的最小值；不能靠更具体的一行恢复上层禁令。
3. 同一配置层内以 App 显式声明的默认行加精确选择行组成配方；精确行覆写默认配方中未被上位约束锁定的值。同一操作命中多条精确行时，允许动作和可见集合求交、禁止优先、审批要求取更严格、上限取最小；同一保留方式的 TTL 取更短值。多值场景按本次当前场景匹配，不把不适用场景的规则混入。
4. 无法合并的同优先级算法选择、保留方式或其他单值冲突，在装配时明确失败并指出冲突行；不依赖表的顺序或最后写入者。首期不做任意表达式与隐式优先级评分。
5. 没有匹配行时，只能使用该 App 显式声明的默认行；没有默认行则关闭该操作。未知分类的新写入被拒绝或留在待分类候选中，不自动映射到 common。旧条目的处理必须显式映射，不能因新增分类静默丢失或扩大读取。
6. Run 开始时冻结分类与策略配置，并记录配置版本；配置修改默认影响下一 Run。实时撤权、删除、项目关闭等硬条件在使用/提交前仍要重查，不能借快照继续访问或回写已删除对象。

### 4.4 按分类管理

首期提供按场景、类型、生命周期、状态、来源筛选的分页查询，以及符合相同权限边界的分类计数。用户可在 Molis 中查看一类记忆、修改分类、关闭这一类的读取或自动形成、批量停用/遗忘，并预览影响范围。计数、预览、导出和候选列表同样不得泄露无权限条目。

改类是受控更新：检查当前版本、目标值、读取可见性和保留策略，生成变更回执；扩大使用场景或改为更长期保留须有可信 App/用户决定，模型只能建议。批量操作先固定经授权的条目与版本，逐条返回成功、冲突、未执行，不将整个动态查询当成无限授权。

首期由 App 声明分类，Molis 提供已声明分类的管理入口；不做终端用户可任意编排规则的矩阵设计器，也不做跨 App 的分类同步平台。

> 2026-11-30 修订（[决定 75](../post-anticorruption-roadmap/reference/decisions.md#decision-75)）：第 [116](../post-anticorruption-roadmap/reference/batches/116.md#batch-116-design) 批起，记忆按「分类 → 卡片 → 记忆」组织：分类与默认卡由插件在 Manifest 申报，用户可改名、加删卡、自建分类，一条记忆可挂多张卡；仍不做规则编排设计器，分类与卡片不改变 owner、namespace 或读取范围。

## 5. 多策略组合与装配

### 5.1 预设是配方

| 预设 | 默认形成/批准 | 默认读取 | 说明 |
| --- | --- | --- | --- |
| off | 禁止新写及候选决定 | 不用于任务召回 | 仍能管理、查看和删除已有记忆；恢复/改类/编辑等写入仍需先启用相应能力 |
| manual | 可信 App 或用户显式保存，不后台提炼 | App 主动查询或点名 | SDK 默认；不把模型的工具调用视作“可信 App 直写” |
| reviewed | 有信号才提候选，人接受 | 任务相关读取 | 形成与读取可分别关闭 |
| assisted | 候选经 App 版本化策略判定，人可撤销 | 任务相关读取，可加极小常驻集合 | 不是权限更高的档位；不自动开放事实覆盖、跨场景或长期保留 |

App 可在配方中独立选择形成触发、批准方式、召回算法、token 配额与保留策略。比对场景包是否收窄时，比较实际动作集合、授权集合和上限，不比较四个名字的大小。

`reviewed`/`assisted` 若启用了自动提炼却没有 extractor，装配失败；`assisted` 启用了策略晋升却没有 `memoryPromotion`，装配失败。不得悄悄改变为另一预设。`off` 下 propose/accept/promote/write 均拒绝，管理读取/删除不受阻。

首期开放 assisted 的 App 还必须接通可验证的变更记录与撤销能力；Molis 复用现有实现，其他 App 未提供时不能开启自动修改。P1 才把这项应用面统一为 SDK 有界历史，不能因为延期搬迁就留下“自动写了却无法撤销”的首期缺口。场景包 `deny` 禁止其 Run 写入及产生/决定候选，`explicit-only` 允许提候选和人工接受，`policy-governed` 才允许策略晋升；可信 App 在 Run 外的管理操作仍按自己的权限求交。

### 5.2 三种读取方式可按需组合

| 方式 | 目的 | 首期选择 |
| --- | --- | --- |
| 轻量常驻 | 少量明确适用于该使用方的稳定偏好 | 可选，逐条或明确策略选入；所有 preference/convention 不能自动常驻 |
| 任务相关 | 按场景、分类、时间和当前任务检索 | Molis 主方式；首期复用关键词能力，可替换排序/候选检索 |
| 按需深入 | 初次短记忆不足时，再读具体条目或来源 | 复用公开 get/来源读取与现有 Agent 工具链，单独有预算；不启动记忆专用反思循环 |

一般翻译、格式转换、自包含问题等可跳过自动召回。判断以任务是否需要历史为准，不仅按句子长度。用户明确要求回忆或指定条目时，在权限与预算内进入读取，不能被“简单任务”规则误挡。

### 5.3 四层分工与插槽

| 层 | 内容 |
| --- | --- |
| 不可配置的边界 | Host 授权、唯一写入口、模型不自批、召回为数据、删除后不可再用、预算有界、密钥不入库 |
| 可替换执行逻辑 | extractor、recaller、现有 promotion 判定、既有 Host/存储适配器 |
| App 配置 | 分类字典、矩阵、预设、触发、允许类别/来源、门槛、预算、TTL、保留条数 |
| 终端用户 | 在 App 中选择使用范围与开关、接受/编辑/改类/停用/遗忘、查看来源与撤销 |

`memory-extractor` 只从有界材料产出候选，不写库、不批准。`memory-recaller` 只在授权的候选与查询窄口上检索/排序，返回 canonical ref、version、score/reason，不返回可替换正式条目的任意正文。SDK 负责解析当前条目、重新校验硬过滤、裁预算并生成最终回执。

两个槽是 Runtime 级活对象，场景包只声明配置和所用策略标识；首期不实现重启后无法恢复的 Session 活对象注册。没有自定义 recaller 时使用已装配的内置读取方式；显式声明却不可用的策略不能假装安装成功。向量后端缺失时是否退回关键词由配方明确，并在 method 中照实说明。

extractor/recaller 如需模型、网络或文件，必须经已有 Runtime/Model/Host 窄口，纳入超时、取消、预算与用量；不给任意 Host callback，不再造执行核。声明的 Host 能力在装配时校验，未装配自动形成时外部调用为零。

配置归 `config.memory`，默认值归 memory 模块；实现对象归 `slots`/现有注入入口。不新增顶层 `xxxLimits` 或全局可变 registry。

## 6. 记忆条目、证据与写入

### 6.1 条目与状态

沿用 `ref/scope/owner/text/origin/tags/version/tombstoned/meta`，补齐分类、明确状态和必要的替换关系。`meta.kind` 沿用类型含义，其余分类由 App 定义的通用载体表达；来源 App/使用方属于可信上下文或来源记录，不接受模型自报身份。

| 内容 | 合同 |
| --- | --- |
| 状态 | active、paused（依据待复核）、disabled（用户/策略停用）；非 active 不召回。墓碑对业务读取视为不存在。 |
| 业务 key | 可选，限 App 声明的单值事实域，如“该项目包管理器”；不能让模型为任意事实发明覆盖键。唯一性绑定授权分区、scope/owner、namespace 与 App 声明的 key 域；跨场景同 key 是否同事实由该域显式决定。 |
| 替换 | 同一合法 key 域中旧值停止生效，新值带 supersedes，旧值可追溯；不以“时间更新”绕过批准和冲突规则。 |
| 分类 | 场景、类型、生命周期及有界附加维度；重分类不能迁 owner 或跨 namespace。 |
| 来源 | 稳定来源 ID/版本、主体/说话者、发生或观察时间、必要的支持片段/引用；不把原始整段对话塞入正文。 |
| 到期 | 短期条目必须落为明确到期时间或会话结束条件；过期即不召回，不能依赖后台任务及时执行。 |
| 扩展数据 | `meta.data` 是 App 有界数据，不自动参与排序或注入；如需参与策略，应提升为已声明、可校验字段。 |

按决定 91 保存本人完整原文，不设 400 字符的产品限制。模型单次无法装下时，须能按需读取全文。SDK 的各项上限统一归模块配置，具体值在实施短合同中对齐现役能力；不是因为增加分类就扩大总载荷。所有对外字符串与嵌套数据必须在可遍历的大小/深度限制内，超限拒绝，不能“只扫四层”却允许更深内容写入。

首期不公开 `validFromMs/validUntilMs`、通用 importance 或默认 confidence。若 extractor 提供置信信息，只是非权威诊断，不替代证据、人工或批准来源，也不参与尚未验证的默认加权公式。

### 6.2 形成：先判断是否值得记

```text
已授权来源 / 当前场景
→ 产品信号筛选（可 no-op）
→ 有界原始材料 + 相关已有记忆/待处理候选
→ extractor 产出候选（可为空）
→ 核验来源、分类、权限、秘密、时效与重复
→ 持久候选箱
→ 人接受 / App 版本化策略晋升
→ 同一正式写入口
```

形成触发统一为显式操作、run-end、session-end、App 调度；`none` 表示无自动形成。触发时机与提炼算法分开，不混用 `run-summary`、`final-answer` 当时间枚举。SDK 不自带后台定时器，Molis 复用已有队列和维护入口。

extractor 输入仅限本次有权读取的材料：有界用户原话及说话者标识、任务目标、受控结果摘要、允许的分类和目标 scope，以及有界相关记忆/候选或等价窄查询口。输入需保留否定、条件、时间和“替别人说”的语境。输出只有候选，数量、单条长度和总输入输出都有上限。

| basis | 必需证据与处理 |
| --- | --- |
| explicit | 能定位到本人的明确表达/可信显式保存；片段与来源匹配，识别临时条件、引用他人、假设和否定。模型说“用户喜欢”不算证据。 |
| repeated | 多个独立事件/来源支持同一结论；重试、重放、同一消息切块及把旧记忆重新注入均不增加次数。 |
| inferred | 保留支持来源和推断标记；首期不自动晋升，不覆盖人工或 explicit 条目。 |
| 缺失/无法验证 | 不默认 explicit；拒绝无来源条目，材料尚可核实的留待审候选并说明缺口，不自动晋升。 |

不记本轮可从代码/文档便宜重读的信息、完整工具输出、assistant 未被采纳的建议、普通任务流水和已在当前材料里的重复内容。高信号优先为用户纠正、稳定偏好、项目约定和可复用经验。现役最终回复原文形成路径不得作为新配方默认；如仍有消费者，短合同明确采用或移除，不借“兼容”留自动真值入口。

无信号时不调用提炼模型；有信号也允许零候选。提炼失败只记录有界诊断，不把已经成功的用户任务改为失败。正常 run-end 形成可在业务 Run 成功结束后由既有队列继续，但有自己的截止时间与取消信号，不改写已终结 Run。提交前再次检查来源仍有效、来源 Run 未被取消、项目未删除、形成仍被允许；授权或作业失效后的迟到结果不得写回。候选默认沿用 Molis 现有 14 天 TTL，由 App 配置并调用清理，过期后接受/晋升也须拒绝。

### 6.3 写入门、替换与纠错

所有创建、编辑、候选接受/晋升、导入、恢复、改类及元数据修改都经过相应的同一验证和授权用例，不允许 `setMeta` 或恢复成为绕过门表的入口。正式写入复用现有幂等与候选决定机制，不新建第三条批准路径。

写前检查覆盖正文、出处、证据、分类文本与扩展数据：秘密命中即拒绝；疑似越权指令不能自动晋升。可以保留的用户偏好用数据表述，经可信 App/人工接受后仍不是高优先级指令。App 可加严检查，不能关闭硬边界；不能声称模式扫描能识别所有秘密。

无 key 的 append 创建新条目；有 key 的 reject 在冲突时拒绝；replace 必须具有覆盖权限并校验旧版本。`idempotencyKey` 防一次操作的重试重复，业务 key 表示单值事实，二者不能混为一谈。显式纠正优先于旧值；低证据新信息不能仅凭新时间覆盖高证据旧值。

首期同一 key 绑定稳定的 canonical ref；replace 保持该 ref，通过旧领域版本的单记录 CAS 生效，`supersedes` 指向同一 ref 的旧版本。旧正文仍由 Molis 现有历史/撤销保存，SDK 不因此提前建立 P1 历史链，也不新增 key 控制记录与两阶段补交。存量若同 key 多条有效记录，采用时显式解决冲突，不能静默选最新或丢弃条目。

key 是可选的创建时身份，创建后不通过 setMeta/改类暗改。现有随机 ref 的无 key 条目在采用后仍保留原身份，纠错走该 ref/version；首期不为所有存量猜测或补绑 key。有明确存量绑定需求时再设计对应采用操作，不以无 key 为由丢失或禁止用户纠正旧条目。

SDK 条目与替换关系由 SDK 单一写主人通过现有 Host 存储能力提交；首期 Molis 历史/撤销仍由其现有主人接线。跨存储的自动修改须有足够的可恢复信息，不能在撤销记录缺失时仍报告自动修改成功。用可证明的原子提交或可恢复提交结果，不能在失败后同时留下两个 active 值；现有 `commitBatch` 接口并不自动证明具体 Host 的崩溃原子性。实现切片须验证真实故障窗口，不先造通用事务框架。

暂停/停用后可恢复；恢复须重新核验分类、到期、授权及 key 冲突，不能让被替代旧值重新与新值并存。自动修改只能在当前版本仍属于该自动变更时撤销，用户随后编辑过的内容不能被覆盖。首期复用 Molis 已有撤销；后续 SDK 有界历史需明确可撤销窗口，版本已裁掉时如实不可恢复，不承诺无限撤销。

## 7. 读取、预算与生命周期

### 7.1 读取管线

```text
是否需要记忆（可 skip）
→ 可信 App/使用方与 scope 权限、角色与场景包约束
→ 按矩阵选择允许分类与读取方式
→ state / 墓碑 / 到期 / 结构化适用条件硬过滤
→ 有界候选检索与排序（可无结果）
→ 解析 canonical ref，复核当前版本、可见性与冲突
→ 去重，按条数、分类配额和 token 预算选取
→ Context 最终打包
→ 最终注入回执
```

查询包含授权 scope、当前场景/使用方的可信绑定、分类过滤、任务文本、可选 pinned、条数/token 上限、receiptId、超时与取消信号。查询只能收窄权限；recaller 不能接触本次权限之外的候选、计数或来源。自定义查询实现仍须通过受控窄口，不能以插件后置过滤代替权限前置过滤。

结构化项目、插件、对象、目标、有效时间可以硬过滤；`appliesWhen.task` 等自然语言只是相关性线索，由规则或 App 判定器解释，不能按字符串完全相等过滤。首期允许词面漏召回被测量出来，不以加入所有偏好掩盖漏召回。

候选查询窄口支持有界输入输出和后续索引替换，不强制所有 recaller 先接收全库 entries。首期可在现有存储上实现有界候选访问，但必须报告实际扫描/读取成本；分页 API 不等于底层已有索引。在约定代表性库规模下仍需全表扫描且超过预算，就不能以“换到 SDK”验收为性能提升。索引方案由实测触发，不预装向量库。

pinned 也须重新解析当前条目：删除、停用、到期、被替代或权限变化均不能注入旧副本。不同候选源的分数不可直接假定同一尺度；采用语义/混合检索时由 recaller 负责有证据的融合或重排，SDK 仍执行硬过滤和预算。

### 7.2 异步、失败与回执

新读取链支持异步，实施时显式更新现役同步 recall 的公开合同及全部直接消费者，不保留一条“看起来同步却后台执行”的旁路。取消、超时、策略不可用、无相关结果是不同结果：

| 结果 | 行为 |
| --- | --- |
| skip / none | 本次无需记忆或无相关条目；是有效结果，不填无关记忆凑数量 |
| unavailable / failed / timeout | 不注入不可信或未完成结果；记录稳定原因。默认用户主任务可继续，明确依赖记忆的任务由 App 配置为失败/等待处理 |
| 显式 keyword fallback | 只在配方预先声明时允许，执行相同权限/预算并记录实际 method |
| cancelled / late | 立即停止后续注入与业务写入；晚到结果丢弃，不能改写已终结或替换的 Run |

`receiptId` 贯穿读取、Context 打包和 App 使用记录。trace 区分候选命中、选中、实际注入以及被 Context 再次省略；不能把“查到了”记成“模型用过了”。记录策略/分类定义版本、method、ref/version、实际 token 口径和 omission/unavailable 原因；事件不带正文、秘密和裸内部路径。

原因至少能解释权限内的条目为何因无关、预算、分类不适用、冲突、重复、过期、停用、删除而没进入上下文；不向无权使用方暴露不可见条目的 ID 或存在性。UI 用这些事实说明“本次参考了哪些记忆”，不声称能证明模型在推理中采用了某条记忆。

### 7.3 token 与成本口径

复用 Context 公开 `TokenCounter`，以 `budgetTokens` 为主，字符数保留为内容大小的防护上限。计数应覆盖实际输出的正文、来源标记、标题和包装；估算与 Provider reported 用量分别标注。最终注入不得超过所选 TokenCounter 口径的硬上限，Context 仍可进一步裁剪；一个条目放不下时省略或使用有依据的更短投影，不因为“第一条”而突破预算。

检索计算预算和最终注入预算分开：前者限制查询、候选、向量/重排调用和时延，后者限制送进模型的内容。常驻集合和各分类配额都占总预算，不能每个矩阵格各领一份完整总额。

先短记忆、后按需展开来源。展开沿用公开条目读取与来源权限，受本 Run 剩余预算约束；同一 ref/version 不重复注入。若使用缓存，键与失效覆盖授权、分类/策略版本和条目状态；首期不为尚未测到的瓶颈新增缓存层，也不将现役热缓存结构当成已证明的命中收益。

总成本同时记录：提炼输入/输出、晋升所需模型判断、检索 embedding/重排、维护、注入及按需展开；用户主任务的输入/输出单独列出并汇总。Provider 缓存输入、普通输入与输出用量分别报告；非 token 计费的 embedding 等按调用量/金额另列。不能只看 prompt 变短，就宣布整个记忆系统更省钱。

### 7.4 保留、短期转长期与遗忘

存储侧保留策略归记忆的合法写主人；读取方可以选择更短的可用时间或更少的分类，但不能延长别人的 TTL、把共享条目转为长期或删除别人的原件。长期记忆也须可纠错、停用和遗忘。

短期转长期是一项新决定：保留原来源与独立支持，重新过分类和批准门；使用次数、被模型引用次数不是证明它为真或允许长期保存的依据。首期允许人工确认转换，不做自动层级晋升。临时会话上下文不等于持久短期记忆，不能为了统一名称把所有消息写入长期存储。

到期默认停止召回，是否物理清理由 App 的明确保留规则决定；首期不自动物理删除人工条目。衰减、去重、巩固和容量维护只能按已授权策略处理自动条目，人工内容只提建议；这些复杂维护放 P2，现有 Molis 维护不借机扩大权限。

遗忘先让条目、候选、旧版本及派生读取立即不可用，再完成实际清理。清理覆盖 SDK 存储/缓存/索引和 Molis 的使用、配对、变更/历史正文；来源业务对象的原件是否删除由其主人决定。删除收据区分已不可读、清理中、失败可重试、清理完成，不在仍有副本可读时显示完成。已经由用户导出到外部的文件无法远程收回；删除后新导出不得再含该条或其历史。

跨 SDK 与 Molis SQLite 的清理复用 Host 现有删除收据和幂等步骤，各存储提交自己的结果，失败可重试；不承诺跨存储原子事务。与清理并发的提炼/晋升必须在提交前失败或取消；针对同一被遗忘来源的重试、重放不得立刻把旧记忆学回来。仅保留必要的操作/来源标识以防重复，不为此另存被遗忘正文；用户后来再次明确要求记住是新的授权事件。

批量遗忘固定预览条目、版本和授权上下文，执行前复核；不以全局 checksum 代替并发控制。不把“清空分类”解释为删除该分类今后新产生的全部条目。

## 8. Molis Work 接入与现有能力保护

### 8.1 首期调用链

```text
Molis 使用入口（Coding / 助理 / 已授权插件等）
→ horizontal/memory：产品开关、可信使用方、场景与矩阵
→ horizontal/agent-host：唯一 SDK 适配入口
→ Prologue memory：过滤、候选决定、预算与回执
→ 既有 Host / 存储 / 模型能力
```

`horizontal/agent-host` 仍是 Molis 唯一依赖 `@prologue/sdk` 的包；其他模块走公开合同，不 deep import。`horizontal/memory` 保留产品策略、门表、信号、配对和界面协调，召回执行收敛到 SDK 管线。Prologue 只在现有 memory、composition、runtime/槽表、kernel 错误合同、agent/context、Host 窄口和公开入口内落地所需变化，不增加模块。

### 8.2 首期保留与变化

| 部分 | 首期处理 |
| --- | --- |
| 产品开关 | 保留读取、形成、自动记住、工作学习、界面学习及使用方权限；关闭自动形成时仍能人工保存，关闭自动记住时不得策略晋升。分类开关进一步收窄，不覆盖总开关。 |
| 类型与存量 | 现有四种 kind 映射到 Molis 分类定义；有确定来源/范围的映射到已声明场景，不能确定的显示“待分类”，保留现有合法使用范围且不新增跨场景常驻。不能靠新字段缺省扩大权限。 |
| 分类管理 | Coding 与助理均接入；设置页能按分类分页/统计，显示来源、有效期、状态、适用范围与最近注入记录；支持改类、分类读写开关和批量停用/遗忘。 |
| 学习 | 复用 worthLearning、已有/待处理记忆输入、证据校验、独立重复和 stillWanted；接入 extractor 与矩阵，减少无收益提炼调用。 |
| 召回 | 接入 SDK 异步管线与 Molis 配方；插件 namespace、consumer 可见性必须前置落实，不靠模型或排序器保密。 |
| 使用记录 | receiptId 贯通到 Context 最终结果；替换旁路映射前核对重启后的关联，防重复记账。 |
| 状态/纠错 | 对齐明确状态、改类、受控替换和恢复；所有 upkeep/pairs/UI 的读写同步采用，不只改适配器。 |
| 历史/导出 | 首期继续现有 history/undo 和 molis.memory 包，补齐新分类/策略的必要表达及脱敏；不迁正文、保留 molis.memory 信封名；分类与期限字段使用当前 v2，旧 v1 显式采用仍须收口，不丢现有导出能力。 |
| 维护/删除 | 复用现有队列与项目删除服务；添加分类/候选/派生读取的清理责任，沿用同一个删除收据。 |

Molis 首期 assisted 自动允许的内容限低风险、来源已核实的偏好/约定/习惯，且必须通过现有写入门。fact、项目决策、推断和范围扩大只进候选；人明确保存不受“自动类别白名单”误挡。新用户默认 reviewed；现有用户按其现有开关计算等价配方，不自动开启之前关闭的功能。Prologue 自身默认仍为 manual。

### 8.3 合同、数据版本与回退

2026-10-30 本次干净重建按统筹 #1332 6517794305：现行账本起点归1，删除旧数据采用路线；当前入口仍先检查现行版本和完整偏好，才初始化SDK。下述ledger4及旧SDK实测是当时支持边界的记录，不是本次迁移步骤，也不扩展绕过App直接使用旧SDK的支持范围。

分类、状态、异步 recall、候选语义、事件投影都会影响公开合同；实施切片必须同步 Prologue 需求分册、模块 README/Contract、槽表、公开类型及 Molis contracts、适配器、动作快照和相关调用方。当前文档改动不代表这些接口已经存在。

Molis 当前合同阶段不留运行期兼容别名：存量采用方案按 [合同变更流程](../../docs/system/CONTRACT-CHANGES.md) 在实现短合同中明确。需要一次性转换或保留迁移机制时，按该流程登记并取得对应的数据操作授权；本 spec 不授权操作真实 Home。分类映射是必要需求，不等于可以静默丢弃旧条目或自动扩展用途。

不再承诺同时写 `state/paused` 就能安全降级：旧 SDK 更新会丢弃不认识的字段，旧 resume 不检查业务 key，回退后继续写会破坏新语义。2026-10-23 用户确认首期支持边界：新数据格式启用后，所有受支持的旧 Molis 入口（Home/Web/MCP 及延迟绑定）必须在 SDK 初始化前由当时的 ledger4 严格版本检查拒绝；新 SDK 自身严格检查存储格式。直接绕过 App 使用旧 SDK 打开已采用存储明确不受支持，也被操作规范禁止；实测 753d 旧 SDK 仍能降写，不能宣称该路径技术上零写。这收窄了原“任意旧包拒写”的承诺。安全回退是关闭新记忆路径/只读排障，或在明确数据维护步骤下回到相容快照。备份恢复必须保留后续删除决定，不能把用户已遗忘的内容复活。

P1 SDK 历史搬迁要求先验证目标、再切单一写主人，失败不得先删原件；不默认保留一个版本期的旧读取壳。迁移/回退细节属于届时短合同，未验证时不切换正文主人。

## 9. 分期、质量基线与成本门槛

### 9.1 实施顺序与首期范围

以下是本 spec 内的阶段与依赖；P0 提供基础闭环，P1 与 P2 按各自所需合同推进，不表示必须把整个 P1 做完才能开始 P2。Prologue 的实际开工还须进入现有唯一执行队列，不另立 roadmap。

| 阶段 | 用户/调用方结果 | 必须做 | 明确不作为该期前置 |
| --- | --- | --- | --- |
| P0-A 基线与合同 | 知道现有系统哪里记错、漏用和浪费，明确新矩阵语义 | 冻结代表性样本、指标和现役基线；分类/策略、权限、异步、证据与预算短合同 | 新数据库、SDK 历史搬迁、全量统计平台 |
| P0-B 首期完整闭环 | Coding 与助理按各自分类学习和读取，用户可查看、纠正、改类、关闭与遗忘，并测得收益 | 分类字典/矩阵与四预设；高信号 extractor；持久候选；受控替换/状态；任务相关 recall；token 裁剪/最终回执；分页分类管理；现有历史/撤销/删除接线 | 图/向量依赖、模型重排、周期性反思、历史正文搬迁、SDK 导出 v2、通用矩阵编辑器 |
| P1 通用应用面 | 多 App 可复用有界历史/恢复与交换能力，减少 Molis 正文重复 | SDK history/restore、必要的存储原子性与恢复；导出 v2；Molis 单主人切换 | 与质量无关的大平台化；没有收益证据的维护算法 |
| P2 判断质量与经测量的增强 | 更准确地判断什么值得记、新旧表达是什么关系、何时该用及何时该更新；积累后仍能有效检索和维护 | 首个方案 P2-01（§14）：语义形成与同义判断；后续按证据改善任务中的选择/使用、存量维护、索引与成本；每项同基线比较 | P1 全部完成；把模型重排、向量库、全库整理等捆绑成必装后端 |

**首期完成指 P0-A + P0-B 全部闭环。** 不能把只有两个槽或换了 SDK 的状态称为首期完成。多策略与 App 自定义分类是首期内容，不推到 P2；多种策略组合不要求每种高级算法都已实现。

P1 的 import 使用有界批次，先完整校验该批，再在 Host 可证明支持时原子提交；更大输入显式分批，回执说明已完成/失败/剩余并可幂等恢复。不能同时宣称“逐条写入”和“整份绝不部分导入”。未知包版本整体拒绝；当前不新增 v1 读取兼容，未来有真实消费者再按合同流程决定。SDK v2 作为 Molis 信封内部载荷的候选方案在 P1 冻结，首期不更换信封。

#### 9.1.1 P0、P1、P2 与语义改进的关系（2026-11-13 核对）

P1、P2 目前是本 spec 内的后续阶段，不是两份已经拆好全部实现任务的独立 spec；范围与方向不等于已排期、已实现或已验收。

- **P0：完成形成、保存、召回、使用与管理的首期闭环。** P0-A 冻结合同与质量基线，P0-B 完成实际动线；原有质量、权限、纠正、遗忘和成本标准继续适用。把新方案归入 P2，不等于把 P0 未通过项、已有行为回归或安全缺陷移到 P2 延后处理；任何豁免仍只按原决定及版本记录。
- **P1：把历史、恢复与交换能力做成 Prologue 的通用能力。** SDK 提供有保留上限的历史；恢复旧内容是追加新版本，并重新核对权限、状态和版本；已裁掉的历史明确不可恢复。SDK 导出 v2 携带分类、key、元数据与状态并脱敏，导入按有界批次校验、提交和回执恢复，不重复写入、不假称大包整体原子。Molis 在明确的数据采用方案下，将目前由自身账本保留的历史正文切到 SDK 单一写主人，验证目标后再切换；当前已有的查看、撤销、恢复和导入导出继续可用。对应 MEM-10、MEM-11、MEM-19，具体历史窗口、批次及失败恢复细节仍须实施前冻结。P1 的历史主人切换不自动授权搬迁旧 Home 或重学旧对话；[V0 收口 spec](https://github.com/molis-ai/molis-work/blob/2b801927328345246c6ea396edf1c6c97900e8be/specs/prologue-memory-strategy/spec.md) §10A 保留了这些后续条款及「V0 不搬旧记忆」的决定。
- **P2：提高整个记忆过程的判断质量。** 覆盖形成时的价值与语境判断、新旧含义的关联和纠正、任务中的选择与使用，以及存量的时效和维护；规模与成本优化为这些用户结果服务。每项分别证明漏记、误记、错误关联、漏用/误用、任务质量、成本与时延，不把向量库、图或后台反思整套设为必装依赖，也不自动修改人工维护的内容。
- **P2-01（§14）：P2 的第一个具体改进方案。** 解决「说完什么值得记、这次表述与已有条目是什么关系」，并验证保存后能在代表性后续任务中正确使用。它依赖 V0 最终形成/来源/管理链路，不依赖 P1 历史搬迁或 P2 其余增强；找到本次比较所需的旧条目属于本方案，若现有读取不能满足验收，必须补齐最小缺口，不能以留给 P2 后续为由宣称本方案完成。§14 是 P2 的细化，不是第四个阶段。

#### 9.1.2 P2 的范围、先后与非目标

先完成 P2-01 的材料、判断和写入闭环及后续使用验证；其他方向只在独立证据表明有问题时细化，不因列入表中就自动排期或增加依赖。若其中一项已阻断 P2-01 承诺的场景，则纳入其最小必要修复，不另造一套服务。

| 范围 | 要解决的用户问题 | 当前安排与重评条件 |
| --- | --- | --- |
| P2-01：形成与新旧关联 | 没有关键词就漏记，改写被当成无依据，相同意思重复记；补充、纠正和临时例外混淆 | 首个具体方案，范围/顺序/验收均在 §14；补充语境、时间、候选入口和反馈问题一并审查。 |
| 任务中的选择与使用 | 记对了但下一次找不到；找到了却不适用，或旧偏好压过当前要求 | 按实际 SDK 召回→筛选/裁剪→最终 Context→回答逐段定位。语义/混合召回、重排等只作为候选方法；算法和完整实施方案待证据冻结。P2-01 的指定后续场景必须先过。 |
| 存量质量与时间 | 长期积累后重复、冲突或过时，碎片条目无法正确组合 | 有代表性问题后再提出全库去重、衰减/巩固等具体方案；区分事实的生效期与记录时间，未经使用不等于无效，更新/撤销不扩大授权。P2-01 新条目的有效期与纠正不等此项。 |
| 规模、成本与稳定性 | 库变大后相关内容被挤掉、响应慢、学习成本失控 | 分别测量索引/读取、材料预算和模型耗时，再选择优化；不预先引入新数据库、自动切模型、多模型投票或常驻反思循环，不靠删掉必要语境获得成本收益。 |

2026-11-14 补充：上表后三行的具体方案见 §15——召回语境与开轮装配（P2-02）、按需原文（P2-03）、证据触发的记忆整理 Dreaming（P2-04，承接「存量质量与时间」，与 P2-01 共用判断合同）、常驻层（P2-05）与主题导览条件试点（P2-06）；排批拟定见 §15.8。

新增范围是“形成时判断长期价值与语义关系”，并明确将任务中的实际遵循纳入质量观察；原 P2 的检索、规模和维护方向保留。没有删减 P0/P1 承诺、放宽原验收或给 P2 全部算法预先授予实施权限。

### 9.2 对照方法

冻结三个对照：B0 关闭记忆；B1 当前 Molis 配方；B2 本方案的轻量常驻/任务相关/按需展开组合。比较使用相同模型/参数、任务序列、授权资料、初始记忆与运行条件；时间敏感数据冻结到来源版本。语料包含 Coding、助理、跨场景、明确纠正、临时要求、无须记忆、第三人引用、错误推断、删除后重试和语义改写等真实代表性情况。

调参样本和留出的验证样本分开；所有有效失败计入，不只挑“命中成功”的问题。任务质量由预先定义的结果要求及人工复核判断，模型评分只作辅助。样本量、分层权重、重复次数和允许的随机波动在 P0-A 冻结；报告样本数、分子/分母及不确定性，不能把一次示例当稳定提升。

| 指标 | 口径 | 首期通过条件 |
| --- | --- | --- |
| 形成准确性 | 有来源支持且值得跨次复用的候选/正式记忆占比；额外统计无依据自动晋升 | 自动晋升不得出现无来源/推断自批；验证集准确性不低于 B1，明确纠正和临时性用例全部符合预期 |
| 注入准确性 | 本次有用且仍有效的注入条目 / 全部注入条目；错误注入率单列 | 不低于 B1；无关注入低于 B1，若 B1 已为零则保持零；不能以漏掉应有记忆换取该指标 |
| 有效召回 | 应使用的关键记忆是否到达最终 Context | 不低于 B1；纠正后只使用新值；按场景报告，不能用一个场景平均值掩盖另一个退步 |
| 不需要记忆的任务 | 注入和提炼调用 | 预先标定的 skip 场景零注入、无形成信号时零提炼模型调用；显式回忆请求另算。原文另要求零自动检索，用户 2026-11-12 定放宽为零注入（BL-1073）：产品没有判断任务是否需要历史的一步，本机检索不花 token |
| 任务结果 | 完成度、事实正确性、遵守用户约定 | 记忆相关场景不低于 B1，并对照 B0 检查净收益；关键约束不得回归 |
| 注入 token | 最终 Context 中记忆及其包装的 token | 分层加权均值低于 B1；每次不超过预算；说明计数是估算还是 Provider 口径 |
| 总成本 | 同一任务序列内主任务 + 记忆形成/维护/检索/展开的全部用量 | B2 总 token 成本低于 B1；预先冻结摊销窗口，分别报告冷启动和稳态，不把写时成本藏到窗口外 |
| 时延与规模 | 代表性库规模下读取、首个可见响应、后台形成的 P50/P95及扫描量 | 默认首期读取与响应不劣于 B1 的预先冻结波动界；超时/失败符合约定；不能用 mock 时延替代生产路径 |
| 用户控制 | 查看/改类/纠正/停用/关闭/撤销/遗忘后的实际行为 | 完整动线符合 §4、§6、§7；用户本人试用确认另记，不由工程测试代替 |

这些是发布门槛，不是已取得的结果。B1 若已无可压缩成本或样本不足以得出结论，应如实标为未证明“更省 token”，补足有代表性的验证或调整方案，不能改成只比较检索文本长度。具体百分比收益与毫秒承诺只能在基线测量后写入本节，不预写未经测量的节省数字。

### 9.3 首期执行任务、依赖与责任

用户在本次方案拆分后明确要求：先并行完成 C0、Q0，把任务、依赖和验收写回本 spec，再按依赖组织首期实现。本节是本需求的执行拆分；Prologue 的开工登记仍只在其 `docs/slices/requirement-order.md`，SDK 的稳定机制与短合同分别归该仓库 memory 需求分册与 `docs/slices/memory-strategy.md`，不另建 roadmap 或进度目录。

| 任务 | 唯一负责人及允许修改范围 | 依赖 | 可交付结果与验收 |
| --- | --- | --- | --- |
| C0 跨仓合同 | 统筹收口本 spec；SDK 合同负责人只改 Prologue memory 需求、模块 Contract、槽设计与既有队列；Molis 合同负责人改 memory 产品/包文档 | 无；与 Q0 并行 | 冻结可信身份、分类矩阵、各写入口、async 读取、token、receipt、取消/撤权和格式采用合同；两边逐项交叉核对，没有悬空主人或第二条执行链。MEM-22、MEM-23 的合同部分，不冒充实现完成 |
| Q0 基线与回放 | 质量负责人；专用的薄回放脚本、独立任务样本及对应测试，测量结果回填本 spec | 无；不得先改变 B1 行为 | 固定 B0/B1 源码、实际 SDK 包、输入、配置、标签及口径；可重跑且保留失败；实测、估算和未测分开。MEM-36 的基础，提供 MEM-37、MEM-38 的对照；只完成确定性机制回放不能标为真实模型基线完成 |
| S1 SDK 分类、策略与写入基础 | SDK 写入负责人；既有 memory 模块、确有必要的 Host/registry 窄口及测试 | C0、Q0 | App 自定义分类和读写/保留求交、统一命令门、领域版本、受控替换、状态/到期、分类查询/固定预览；真实故障及重启后不丢更新、不同时存在新旧有效值。MEM-01～05、08～09、20、24～29、34～35、40 的 SDK 责任 |
| S2 形成与持久候选 | SDK 形成负责人；memory 候选/形成用例与测试；装配改动交统筹 | S1 的写入与证据合同可用 | extractor 只产候选；无信号零调用、依据不虚构、独立事件去重、到期/取消/撤权/删除后不得提交；新路径统一进持久候选。MEM-01～02、12～13、21、30～31、34～35 |
| S3 异步召回与最终回执 | SDK 读取负责人；memory 读取、Context/Agent 窄口与测试；装配改动交统筹 | S1 的分类、状态与可见性可用；与 S2 并行 | 过滤前置、canonical ref/version 复核、有界检索、三种读取组合、共享 token 硬预算、Context 最终结算；skip/none/error/timeout/cancel 分开。MEM-05～07、13～14、16、20、26～27、29、32～33 |
| M1 产品策略与管理后端 | Molis memory 负责人；horizontal/memory、必要的 ledger 适配与测试 | C0、Q0 后可按合同开发；真实联测依赖 S1 | 现有开关/使用方门表接矩阵，存量有效配置不丢；分类分页/改类/期限、恢复/导入/撤销/配对/删除均过门。MEM-03～04、08～09、12、15、18、24、26、28～29、34～35、40 |
| M2 SDK 包与生产接入 | Molis AI 接入负责人；唯一 agent-host 适配、memory Host、Coding/助理及相关调用方；包、锁文件由统筹统一落地 | C0 后可核对消费者；生产切换依赖 S1～S3 与 M1 | 一份可追溯 SDK 包；Coding 可信学习材料和助理均接通；旧同步消费者全部迁移，主召回不保留自建注入路径；receiptId 贯通最终 Context、持久使用记录及重启。MEM-07、13～16、20～21、30～35 |
| M3 分类管理界面 | Molis 界面负责人；现有 memory 设置、样式/翻译和浏览器用例 | C0、Q0 后可按冻结 API 开发；真实验收依赖 M1、M2 | 非空场景下分页/统计、来源/期限/状态、改类与分类开关、固定预览的批量停用/遗忘、冲突/部分失败；保留历史/撤销/导出。MEM-04、08～09、15、17～18、28、34、39 |
| I0 集成与首期验收 | 统筹；SDK 装配/公开快照、共同包交付、集成回归与本 spec；修复回到对应任务负责人 | S1～S3、M1～M3 的实际产物 | 干净包公开入口、真实 Host、完整产品动线、B2 成对回放、人工质量复核、用户验收分层记录；汇总全部 P0 责任，不以 required CI 代替产品/效果证据 |

任务是完整职责，不要求每项挤成一个大 PR。S1 按“写门/状态/替换 → 管理查询/删除/采用”顺序分片；每片只承担当前真实消费者需要的行为。SDK 稳定公共类型随对应功能同改并迁完当前消费者，不先发布没有实现的空槽或空 registry。

执行位采用“统筹 + 三个执行位”：第一批分别负责 SDK 合同、Molis 合同、Q0；合同/基线完成后先做 S1 写入基础、M1 配置采用，第三位承担可独立的策略规则或验证，M3 在真实管理接口具备后接入；SDK 基础可用后换为 S2、S3、M2。未完成的任务不会因换批消失，统筹按实际依赖和可用执行位分配；先有一条“保存分类记忆 → 授权读取 → 重启”真实链，再增量加入形成与纠错。S1 的 CAS 第一片不代表分类/page 已可用，M3 的接口演示不等于真实后端验收。

共同文件只有一个写主人：Prologue 装配根、槽表/公开 API 快照由统筹集成；Molis MemoryService 归 M1，memory Host 与 AI adapter 归 M2，公共合同和快照按 C0 由统筹排写入时段，本 spec 始终由统筹更新。源码各在隔离工作树开发；子任务只跑定向用例，并发时降低为 `--jobs 2`；本机 build/browser 遵守现有机器槽，集成全量由统筹安排，失败修回原任务。SDK 只能有一个合成包负责人，不能各线分别替换 vendored 包。

期次核对：纯 P1 只有 MEM-10、MEM-11、MEM-19；MEM-22、MEM-23、MEM-34、MEM-40 的 P0 部分必须本期完成。其余 33 条为纯 P0。现有 Molis 历史/撤销/恢复/导入/导出/删除不随 SDK P1 延后。

### 9.4 C0 首期产品配置与采用决定

以下是已授权方案的实施取值，仍需实现和行为验证；不改变 §4～§8 的权限与责任边界。

| 项目 | 首期取值 / 操作合同 |
| --- | --- |
| 场景 | `coding`、`assistant`、`common`；common 只向显式许可的使用方开放。可信 consumer 与 scene 分开，不能从模型参数决定 |
| 类型 | 保留 preference/convention/fact/experience，增加 habit/project-decision；继续用 kind，SDK 不写死这些枚举 |
| 生命周期 | session/short-term/long-term；session 绑定可信 Session ref，仅 active 时可用于任务，archive 暂停，unarchive 在原期限未过时可继续，purge 永久结束。Run 完成/进程退出不算会话结束。App 明确结束本次工作时可持久设置 expiresAt，重新打开不能自动续期。跨会话 short-term 必须有可信来源或用户明确的到期时间，不猜通用天数；界面可提供 7 天快捷选择，未选择不等于已授权 7 天 |
| 常驻集合 | 初始为空。按应用策略或用户显式选择加入具体条目，仍通过场景、授权、有效性和总预算，不能将整类 preference 自动加入 |
| 形成 / 晋升 | 复用 worthLearning；候选每项工作最多 3 条、14 天过期是 Molis 配置。assisted 仅在已授权的门表内处理来源核实的低风险偏好/约定/习惯；fact、项目决策、推断和范围扩大只提候选 |
| 新建 / 存量 Home | 新 Home 默认 reviewed；已存在 Home 先按旧规则计算并物化有效配置，再映射配方。没有保存 prefs 不代表新用户；采用未完成时不启用新写路径，不用新默认覆盖旧有效选择 |
| 存量分类 | 确定来源/范围才映射场景；否则标待分类并保留已有合法范围。待分类是采用状态，不伪装为 common，不扩大常驻/读取范围；人工条目、停用条目及未决候选一并核对 |
| 独立来源 | 来源事件/版本/主体由可信 Host 交接；模型 quote 只帮助定位。Coding 要新增可核验的本人输入材料；工作重试、同消息切块、旧记忆注入都不增加 repeated 证据数。basis=explicit 不等于 source=said，后者保留现役“准确保存整条可信用户原话”的约束，提炼改写不能冒充原话 |
| 状态与修改 | 统一检查 expectedVersion、授权、分类、到期和业务 key；setMeta、改类、接受/晋升、恢复/导入不得成为旁路。自动变更后有人编辑则旧撤销不可覆盖；SDK 已写而 ledger 失败必须报告可恢复部分结果 |
| 格式与旧包拒写 | Molis 复用 MemoryLedger 的严格 SQLite baseline，在支持的 Home 启动入口、任何 SDK 初始化/模型绑定/可调用处理器之前完成版本检查；采用新格式后旧 Molis 入口应因版本不符拒绝，真实旧包探针必须证明 SDK 目标写入为零。SDK 拒绝未知/更高持久格式；新 marker 本身不构成旧包拒写证据。不声称可阻止持有同等 OS/密钥权限的任意外部程序 |
| 数据采用与回退 | 只在隔离副本演练，所有旧 owner 先退出；不新增 generation 库、不搬历史正文。失败停在可对账状态；回退可关闭新路径/只读排障，不允许旧包继续写新格式；恢复不能复活后续已遗忘内容。真实 Home 仍需对应数据操作授权 |

读取的 token 配额、代表性库规模和性能波动界在 Q0 实测后随运行参数记录；任何调参只用调参集，不在验证结果出来后放宽 §9.2。读取预算与保存分开验收，写入并重读超过 400 字符的原文，核对结尾及内容完整性。

#### M2 插件自有命名空间正式保存分流

本刀只处理可信 Host 已绑定插件身份的 MemoryService 调用：插件按当前范围、使用方、种类与形成开关，在自己的 namespace 正式保存或按原版本替换。该保存依据插件授权，不是 AI 提炼后的自动晋升；沿用 SDK 正式写主人和 CAS，不调用 extractor、候选创建或 promotion，也不把调用者改成本人。`source=plugin` 继续保留 policy 变更历史与本人可撤销语义；分类、namespace 和绝对期限在替换、重启及合法撤销时保留，后继人工编辑不能被旧撤销覆盖。

验收走隔离 Home 的真实 Service → 生产 memoryRuntimePolicy → Node SDK 与持久 ledger，覆盖同操作重试、并发替换冲突、当前限制拒绝及重启。缺 plugin_id、当前 allowed=false 或跨 namespace 不产生正式写入。这里只证明已有可信 caller 接线，不代表插件安装 registry 入口已验收；公开 Memory Action 仍保持 plugin=false，不新增插件受众或权限来源。允许改动仅为 Service 插件写入/晋升选择段及独立 memory-plugin-save 回归，不改变自动形成的 sources、promotion 或审批门。

#### 助理已撤回补充的当前读取修复

现役助理从 SDK Run view 的本人补充记录提取 `typedWords`，供 `remember` 的原话核验和完成后的 `learnFromRound` 使用；SDK 已保留 `steer.state = withdrawn`，但提取时未排除。此片只在这一个既有读取主人中过滤已撤回补充，沿用原输入记录、记忆门和学习交接，不新增来源存储或修改 Coding 的来源归属。撤回事实不可由模型覆盖，也没有新增可调开关；本人仍经现有助理撤回入口操作。

- **MEM-WITHDRAWN-01**：本人在运行中发送补充并经现有入口撤回后，`remember` 再引用该补充不能保存为 `source=said`；按原有不可信原话处理为待认可建议。初始本人消息和未撤回补充保持原行为。
- **MEM-WITHDRAWN-02**：同轮完成后的真实学习交接 `said` 排除已撤回补充，保留初始本人消息与未撤回补充的原顺序；Host、页面或助理代写的排除规则不变。

验收通过真实 AssistantService → Agent Host → SDK 输入发送/撤回路径和原记忆服务，供应商响应使用有界脚本替身，并运行 Local Host README 的助理逻辑回归及输入撤回、记忆学习相关用例；这不证明真实模型的语义质量。此片不追溯撤销已经写入的记忆，不保证已排队学习快照被撤回，也不解决遗忘后的来源重放；来源版本、提交前复核与删除屏障仍待 S2 采用。

#### M1 后续独立片：自动批准门 v2

本片先落实 MEM-12 的现役自动批准约束：`source=auto` 只有经过既有来源核验、独立重复与开关检查的 preference/convention 可以自动晋升；experience 与 fact 保留为候选，由本人接受。审批规则升为 v2，旧条目的规则版本与历史不重写。人工保存、本人接受、插件在自身 namespace 内的既有批准路径和现有开关语义保持不变。

实现沿用 `horizontal/memory` 的写主人与候选路径，允许修改本节、该包 README、内部批准规则及 Service 门段、对应公开入口和记忆服务/学习测试。不改持久 prefs、ledger 版本、SDK 包、Agent Host 合同或 UI；四预设、分类字典与矩阵仍属 P0，随 M2 的可信场景和真实 SDK 配置装配完成，不先发布只有测试消费的配置生成器。现有 `form=false` 仍允许人工保存和读取，不映射成 off；泛用 agent 身份也不推定为 coding 场景。

验收使用隔离 Home 上的真实 MemoryService、Node SDK 后端和 ledger：重复经验仍为待审候选，重启后由本人接受才成为正式记忆，历史与读取可见；既有自动变更的撤销仍可用，人工接受不会被旧自动撤销覆盖。偏好/约定自动晋升、关闭自动形成、手动保存及插件边界的原回归保持。按该包 README 的定向命令验证，不调用外部模型；本片不宣称完成 SDK 分类采用或矩阵管理。

#### M1 配置片：四预设与真实服务门（待严格采用后发布）

本片把四预设接入现有 `memory.prefs.write`、MemoryService 和可信 Host 入口；不更换 SDK、不提供尚未接线的分类管理 UI。持久真值只有 `enabled`、`task_recall` 和原有 form/auto/learn_from_work/learn_from_ui/consumers/plugins。preset 是本人一次保存时展开的配方，不另存 preset 状态：off 只关闭 enabled、保留其余选择；manual 写 enabled=true、form=false、auto=false、task_recall=false；reviewed 写 true/true/false/true；assisted 写 true/true/true/true。后三者也保留原学习细项、使用方与插件限制。

可信新 Home 初始化完整 reviewed 配置；现有采用标记的 origin 和已经物化的六字段决定旧配置，维护时只补 enabled=true、task_recall=true，原 auto/关闭设置不重算。缺字段不等于新用户；现行完整配置检查拒绝缺字段，运行时不迁移。此片只能保持 draft，随 M2 最新 SDK 和 MemoryLedger 的下一次严格 baseline 一起采用、合入发布：仅 marker 或新字段不能阻止已发行旧 App 忽略 off/manual。不得先单独发布新控制或先发布新 baseline 配旧 SDK；真实 Home 不在本片操作范围。

调用链仍是共同 Action → MemoryService → Agent Host → SDK。`memory.prefs.read/write` 升为版本 2；写请求恰选 prefs 部分修改或 preset 配方。`memory.recall` 输入不增加 readMode；可信 `ActionCallContext.memory_read_mode` 仅由 Host 提供，缺省 task。个人 `/api/memory/recall` 是真实用户触发的显式回忆，沿原 Action 授权/取消路径固定 explicit；Agent、助理 forRun、contextual 自动推荐和 MCP 模型工具调用仍为 task，不能凭工具名、audience、query 或 used_for 自称用户显式意图。

MEM-24 的配置验收：off 在 SDK 读取前停止任务/显式 recall 和非本人列表，不产生新正文/候选或恢复；本人仍可管理读取、历史、导出、丢弃候选、彻底删除与清空，撤销中的清除仍可用。manual 停止自动形成/工作及界面学习/任务 recall，保留本人保存、接受候选和授权显式回忆；旧 form=false 不变 off。reviewed 保持候选待认可，assisted 仍受 v2 低风险白名单、独立来源及原开关约束。导入、修改/移动、恢复、接受、撤销恢复、配对与维护都过同一总门，不能成为 off 的写旁路；关闭某一范围不影响其他获准范围。现有 character 配置输入沿可信角色绑定解析所属项目，读写同一项目 profile；不生成 character 专属配置，也不移除已有入口。

允许修改本节、horizontal/memory 的配置职责/服务门及 README、contracts 的 memory 合同与 ActionCallContext 单个可信字段、memory-host 既有 prefs/recall 透传及 HTTP 路由、助理记忆工具门、相关定向测试和官方生成的 API/动作快照。配置职责提取为内部 MemoryPreferences，不新建 Port 或第二写主人。使用隔离 Home 的真实 Service、Node SDK、持久 ledger 和公共 Action/HTTP 证明四配方、原限制保留、重启、候选接受/历史/撤销/导出导入/删除；检查业务输入不能伪造 explicit、MCP/contextual 的 task 路径仍被 manual 拦截。按 README 必跑集合回归；新 SDK 的最终提交门、来源/分类采用及 token 回执留给 M2，不能用本片结果宣称完整 P0 已完成。
#### M2 前置片：助理学习队列保留可信来源

现役完成回调先把本人消息降成 `said: string[]`，`memory.learn` 再持久复制正文；排队后的撤回、原 Run 取消和形成开关变化不能仅靠排队时的检查。此片沿用同一队列和 MemoryService 写主人，队列只保存已有 work/session/run 与输入事件引用，执行时从 AssistantStore 的原始轮次及 Agent Host 的输入记录重读，不新增来源正文库。初始消息身份是不可变的 work/run 原件，补充身份是 SDK input_id；版本表示该原件，不用工作 revision、队列重试或正文相同冒充独立来源。Host、页面、助理及工具代写不变成本人原话；`about` 只是关联，不自行判作撤销。

源与调用者由可信 Host 绑定。提炼前、模型返回后及候选写入前重新核对原件、归属、撤回、原 Run 状态、工作/项目存活和现有形成开关；无原件或无法核验时跳过，不调用模型或留下候选/历史。等待期间失效时，丢弃迟到结果，已完成的写入不伪装回滚。同一来源的排队/重放保留原身份，不成为第二次独立表态。已有只有 `said` 的排队任务仅在其原 work/session/run 的可信记录能逐条完整恢复时继续；不能恢复的不补造来源。原 `typedWords` 的人工记住核验保留，Coding 自有会话仍经其主人，不能拿助理 session 引用冒读。

允许修改本节、Local Host README，`apps/local-host/src/assistant/assistant-inputs.ts`、`assistant-service.ts`、`assistant-http.ts` 与同目录的来源读取职责，`apps/local-host/src/memory/memory-learning.ts`、`memory-host.ts`、`memory-effect.ts`，以及助理记忆、记忆学习和动作的定向测试。复用现有执行检查和 ledger 控制，不改 SDK 包、锁文件、Agent Host 公共合同、ledger baseline、四预设分支或 UI；配置仍由现役开关拥有，缺源拒绝不能配置掉。

验收经真实生产队列、隔离 Home、Node SDK 和可控本地模型响应：正常本人初始消息/补充形成候选；排队后撤回、Run 取消、关闭形成、删除工作或项目在提炼前零模型请求，模型返回或写入等待后失效零候选/正式正文/历史；重启重读原件且重复任务不形成独立证据，代写内容不得成为本人来源。保留现有记住、history/undo/import/export/delete 回归，不调用外部付费模型。此片不完成 SDK MemorySourcePort 装配、同源遗忘抑制及 pending 决定对账；这些仍随 S2 和严格 SDK 采用接入，不能以本片宣布 MEM-35 全部完成。

#### M2 前置片：Coding 初始输入原件（实现中）

本片只闭环受保护 Coding HTTP 普通发送的原件、同 Session 派生继续、重启读取及同输入重试。客户端 `original_input: { input_id, text }` 是独立 HTTP 信封，Host 校验后剥离；正文、作者与时间不能由 Action 参数自称。Host 沿原 `projectRouteControl` 私有控制对象把原件只交给这次安装的第一个精确 own Action，调用结束失效；现 Action 权限、取消与提交前检查不变。AgentHost 从真实 Action scope 接收同一投影，核对请求的原身份与正文；没有这份证明的输入不记为本人。原件不是形成许可。

`AgentOriginalInputRef` 为 `{ session_id, input_id, version: 1 }`；初次原件包含原始 `text`、`written_by: person | host` 与首次可信受理的 `occurred_at`。原文在文件提及、目录分工、摘要与计划材料拼接之前固定，只保存在现加密 `SessionIndex.attempts` 的首次原件；后续 attempt 和 FrozenStart 保存引用，RunView 由同一主人解析。相同 owner/Session/input_id 的重试核对正文与作者，复用原时间和版本，不把新接收时间、Run.started_at、chunk 或重试次数算新来源。已接受但结果未知仍按既有恢复流程核对，不因输入键自动重派 Run。

普通继续及自动 nudge 传同 Session 的 canonical `continued_from` RunRef，由 AgentHost 读取原件并保留原引用；不能从客户端生成的 `next.task`、`last-start.origin_task` 或 `turns.user-1` 反推本人原话。计划执行、重新提问、摘要及缺少可信 stamp 的调用保持 Host 派生；确认计划的固定 ArtifactRef 不等于本人说过整个模型计划。已有来源不明 Run 不回填原件。

验收通过真实受保护 HTTP、生产 Coding/AgentHost、Node SDK 与隔离 Home：拼接后仍能读取精确原文；关闭重启保留身份/原时间；同输入重试不增独立原件、改正文或作者拒绝；摘要降级复用同原件；同 Session 继续保持原引用，跨 Session/伪造引用拒绝；裸 Action/插件 DTO 不能自称 person。仅使用可控本地模型响应，不调用付费 Provider。本片不接 MemorySourcePort/提炼/晋升，queued 初始原件、steer/carry 原发生时间和跨 Session 继承仍是后续必须完成的 P0，不宣称全部 Coding 来源完成，也不改变这些入口当前执行功能。

- **M2 未知旧元数据**：读取缺少依据、批准者或时间的正式记忆时，公开投影明确返回 `null`，不补成本人明确表态、本人批准或当前时间；旧证据的未知 `kind` 与原引用保持原值，缺少发生时间为 `null`。新写与候选形成仍只接受既有依据、证据类别和有效时间，不把只读投影的未知值变成自动晋升输入。状态与元数据编辑保持未知；导出仍不包含证据正文，未知依据可往返，导入不把缺失的原批准事实补成人审；撤销重建只从已有授权快照恢复，不造来源或发生时间。无已知创建/更新时间的条目不享受新近权重、不因假定已过 90 天被自动停用；管理排序将未知时间放末。只修改 Memory 合同、facts/shapes/Service/scope/policy、包 README、日期空值展示及真实 Node 专项，不建新账、不改 SDK。验收覆盖真实持久记录读取、编辑、停用/恢复、重启、导出导入、撤销和新输入拒绝，读操作本身零写；动作操作者与本次提交时间仍记录真实当前操作，不能与原记忆批准/发生事实混淆。

公开版本边界：本刀只扩展可选来源事实，start/read 能力没有新增或收窄 schema、不改变既有字段与权限，保留现能力 ID/version；SessionIndex 继续同一加密/CAS/schema1，缺原件的历史维持来源未知，不迁写。公开 TypeScript 变化由 API 快照显式审查；此决定不适用于后续必填字段、改义或新 writer 能力。

#### M2 前置片：Assistant 消费同一初始原件（实现中）

受保护的助理发送 HTTP 入口把原始 `text`、`request_id` 和入口受理时间交给可信 `AssistantCaller.original_input`，不从业务正文采信作者或来源。Service 核对这份原件与本次普通发送一致，再经既有 `AgentStartAuthority` 交给同一 AgentHost；页面代写、重新提问、Host 提示及委托不成为本人表态。没有 stamp 的旧调用仍可执行，但不产生本人初始来源。原文、首次时间和稳定引用仍由 `SessionIndex.attempts` 唯一持有，不新增 Assistant 原件表；同 Session 自动接续传实际上一 Run 的 `continued_from`，保留同一原引用。

人工记住与完成学习都从 SDK RunView 的 canonical 原件读取，按原 Session/input/version 去重；不再从 Assistant 展示轮次正文或 `starting` 字符串推断本人。第一个工具早于 App 登记轮次时，仍通过现 Session 的 latest Run 读取原件。队列只带引用，重读时继续核对工作、Session/Run 归属及当前撤回状态。补充输入继续以 SDK 自有 input 身份为准；首次受理时间须等 SDK 实际公开 `acceptedAtMs` 后接入，旧无证据保持未知，不用当前时间补造。

范围限于 Assistant HTTP/调用者、round-start、continuation、输入原件读取、学习来源读取、现记忆工具入口及相关真实 Node/HTTP 回归；不改 Coding 场景归属、SDK 包、权限决策、形成/晋升配置或 source ledger。验收保留原记住/撤回/来源/关闭开关断言，并覆盖首工具、重启、同原件跨 Run 去重、伪造业务来源与派生输入拒作本人；真实模型语义收益及 queued/carry 原时间仍不由本片宣称完成。

**M2 来源绑定候选与规则 v3（实施中）。** 本片先保留现有学习队列、已登记的 `memory.extract` 单次 HostTextGeneration 调用及 `applies_when/same_as/supersedes`，将可信原件身份贯穿 SDK `propose`、版本化晋升和现有撤销账。SDK extractor/form 仍是 P0 后续必接项，不能把本片称为已接 form，也不长期保留两条形成路径。只有原件主人证明的本人完整消息可由现有 `spoken.theirWords` 判作明确表达；片段命中、模型自报 explicit、不同工作/Run/job、消息切块和重放均不增加独立证据。规则 v3 只允许两个不同 canonical event 支持的低风险 preference/convention；其他内容留待审，旧无来源候选只能人工接受。新晋升前重读两源并创建固定 sources 的候选，不修改旧候选来源。

SDK 的 prepare 回调先在现 ledger 保存足以恢复的操作身份及原版本快照，正式写仍由 SDK 唯一主人 CAS；record 回调在同一 ledger 事务记当前正式版本、变更与撤销，返回现 change_id。准备失败不得正式提交；正式已提交而记账失败保持待对账，原操作重启只补账，不删除补偿或用后继版本猜成功。来源遗忘标识只保存 scope/owner/event 身份，先阻断同源重学再清理正文；清空固定预览也走这条规则，不另建正文库或迁移账。

现候选账注的 `source_refs` 只投影 SDK 已确认的身份，与候选记录同事务保存；prepare 只读此账注，不重入正在持有写队列的 SDK 候选读取。最终来源真值仍由 SourcePort 与 SDK decide 复核。可信调用上下文的 `source_use` 区分 `explicit` 与 `learning`：本人明确记住可核当前运行中的原件，自动学习/晋升必须核已完成原件；缺省按已完成处理。该字段不进入模型 Action 输入，不授予权限；运行中仅推断的建议不能借 explicit 上下文自动晋升。

允许修改本节、memory README、MemoryService 的学习/策略/操作/清理投影及其完整职责文件、LocalHost 学习与当前策略窄口、已登记提炼 prompt 和对应真实 Node/SQLite 回归；AgentHost DTO/SDK 适配、原件 owner、最终装配分别由对应主人接线。MEM-09 验证两原件自动保存/历史/撤销/重启、同源重放不增次、取消/撤回/关形成与自动开关后的零新正式写、准备失败与提交后补账故障、后继人工编辑冲突及遗忘后重放不复活。保留原 upkeep/Assistant 正向断言；只使用现授权的本机模型替身，不把工程验证当作真实模型语义质量验收。

组合来源晋升不改写旧单源候选的 SDK 状态：旧候选仍 `pending`，按原期限结束，不扩大 task 删除权。M3 管理可根据当前正式条目与历史来源身份并集标明“已涵盖”，但仍须能找到和管理；不得伪记 accepted 或静默隐藏。正式遗忘/清空先持久抑制所有历史来源，再用本人现有删除授权清理相关候选正文；失败保留抑制并沿原操作恢复。

统筹装配补充：`system-agent-service` 的现 Runtime 装配处将 SourcePort 与版本化晋升回调接到同一 MemoryHost。创建时不启动 SDK、不捕获未就绪服务；回调时再读取当前 owner，关闭或未就绪即拒绝。Coding 来源的当前安装由现 Catalog 给真实项目库路径，使用只读连接和 PluginRuntime 的现 repository getter 核 install/plugin/state，再由现 Memory 消费者与插件开关核记忆授权；Coding 走现 Agent capability，未声明的 `agent:run` 不能虚构为它的来源权限；不经会启动插件的 `withProject`，不新建权限表或来源正文。助理仍核固定安装身份及其 Work owner；来源对象的身份不授予权限。该片正常/撤权/卸载/关闭/重启/零写读取与真实 SDK 生产接线均须补验，不把接口装上等同形成验收。

晋升的 App ledger 回调也复用原调用的 `PrologueEffects` 控制：prepare/record 在调用方异步解析和 `beforeEffect` 后，紧邻同步 ledger 写执行 `assertCurrent` 并检查本次 `signal`；任一等待期间取消均不能继续调用 App 写账回调，不另建权限状态或注册表。候选已预留后撤权，既不能写正式记忆，也不能新增准备历史；正式已提交而补账前撤权，保留原操作待对账，由后续合法调用补齐，不借原调用继续写账。新增真实 Node 回归先复现“正式写被拒但 prepare 已执行”，再验证这两个边界。

Coding 来源归属补充：非本人 Coding 调用即使写入个人记忆，也只能使用当前可信 Session 同项目、同安装的原件。SourcePort 通过已有 caller.session_id 读取 Session owner，核 actor/project/plugin，再核来源 Session 的 project/install 和当前安装许可；仅证明来源安装仍存在不能替代调用者有权读取它。缺绑定明确无来源，不从页面参数或来源引用补造；本人管理与助理原有合法范围不因此扩大或收窄。真实双 Session 回归覆盖跨项目、跨安装、缺 caller Session 的零候选，以及同安装合法读取与撤权。

混合补充原件续片：Assistant 本身执行及通过 Coding 执行时，受保护 HTTP 交来的原话与材料/选区组合后，外层正文继续是唯一模型输入，原话通过 SDK `source:app + original:{text,source:person}` 保存在既有输入主人。沿用 inputId、首次 acceptedAtMs、重试 key、排队/取消/carry/重启，不增正文账、不从材料分隔符反拆原话。HostOfferedOriginalInput 用明确 supplement 用途区分首次输入；初始 start 不接受补充证明。补充证明仅绑定本次受保护请求、实际安装和确切外层 Action，不进入后台、通用 invoke control 或业务参数。

AgentInputSend 的 original 仅供可信 Host→Adapter；公开 agent.inputs.send 业务 schema 不收它。Action 在现 Session/Run owner 检查后读取当前 Host stamp，核安装、Action 及 `send.<input_id>`；缺证明时，业务自报 person 或缺省来源均按 Host 内容处理。Assistant 驱动 Coding 的绑定由受保护 Host 装配点解析实际安装，不由插件携带证明。该语义收紧正常提升 agent.inputs.send 和 Coding runs.control 版本，保留首次输入的原授权条件。

公开回执/队列投影携带原件；typedMemorySources、memoryInputSnapshots 及 SourcePort 只把合法 original.text 作为本人来源，纯 person 的可信旧路径保留。异步最终检查复核原文、作者、首次时间、当前撤回及现工作/安装/偏好权限。允许修改输入 DTO、Host 证明与薄绑定、AgentHost 输入适配、Assistant/Coding 补充派发及来源读取、必要 API/Action 快照和相关 README；不触碰维护 Service/operations、存储 schema 或晋升规则。两条真实 HTTP→Node→SourcePort→候选路径覆盖附材/选区、重试、排队/跨 Run/重启同一身份、材料零本人来源，及无/伪 stamp、错安装/Action、结束后复用、page/peer/自动接续、撤回/撤权的拒绝；无付费模型调用。

形成接线续片：保留现 worthLearning、高信号与完整原件规则、每次最多三条及跨 kind 纠正能力；唯一 HostTextGeneration 提炼移入 SDK memory-extractor，生产链改为 form→持久候选→既有本人接受或 v3 晋升。无信号零原件读取/提炼调用；不并存旧 App propose 与新 form 两条自动形成路径。App 沿当前授权读取 canonical ref/version 的已有记忆与候选，再冻结有界 slots/上下文；已有 pending 的可信来源与本次原件一起在 form 前求并集、由 SourcePort 重读，不能靠旧摘要或重试凑独立证据。上下文现有裁剪不称为存储查询下推，后续只按实测需求优化。

SDK slot 可固定 replacement(ref、expectedVersion)，草稿只能选 slot；目标随创建身份持久保存，settleInto 不得换目标或追最新 version，accept/promote 不得将其绕成新建。草稿可补 slot 未规定的 task 条件，或提交完全相同的 task，其余既定适用约束保持，不猜不同文字是否等价。草稿的 suggestedBasis 只保留 explicit/inferred 建议，不直接写正式 meta.basis；explicit 仍由 App 对完整本人原件独立验证，inferred 禁止自动晋升，本人仍可审查接受。候选新语义用明确 shape 拒绝旧包降写，原旧候选不补造这些字段；普通取消保持既有可管理正文与创建身份，仅在现有 purge/遗忘实际清正文时同步清新字段，不能残留被删正文。

App 复用已有形成限额配置：当前自动学习仅 personal/project，每范围四类各容纳三条新建，加最多三十条现记忆各四类的跨 kind 替换，maxSlots 为 144；App 同时配置形成输入的 maxContentChars=655360（JSON 序列化后的字符数，非网络字节）与 maxContentNodes=16384，覆盖真实可达的三十条现记忆、每条最多 4096 字符 meta 在替换槽中的重复及固定身份/来源包装。实测合法大 meta 输入为 535379 字符、5480 节点；单条 meta、正文、深度和模型 token 预算不变。不改变 SDK 默认，不因此增加 character 自动学习。模型上下文仍是现三十条正式/二十条待审的单份有界投影，不重复灌每槽 meta、证据或正文；只有本次完整原话对应的旧 explicit pending 才合并来源。新建与跨 kind 替换的目标类别都与现 consumerAccess(explicit) 的使用方、插件类别许可取交集，默认 Coding 的受限类别不能使整批形成被拒；不会为凑满 144 槽放宽授权。所有合法分类共享一次实际 extractor 调用，矩阵只开放实际使用的 run-end。公开结果保留逐项 created/replayed/rejected/unknown、取消/撤权/迟到结果、实际模型用量及未知成本，部分成功不能装成全无写。允许修改 SDK 现 memory formation/candidate/授权与公开快照、Molis Memory learning 与现 AgentHost/HostTextGeneration 装配和定向测试；不新建模块、表、模型执行循环或上下文读取 API。验收先用真实 Node/本机 HTTP 验证链路、固定目标 CAS、跨 kind 纠正、独立来源晋升与遗忘重放；真实 Provider 质量/token 收益仍按已冻结预算和 B0/B1/B2 口径单独验收，不能以脚本提炼器代替。

形成去重沿现产品语义逐草稿处理，不能因为一份原件已有某条候选而跳过整批其它主张。Host 在 SDK 写前按当前完整正文与 scope 比正式条目；待审项还核 kind、适用条件及精确 event/version 来源。当前调用的私有 context 可带这些有界判断字段，但不送入模型，也不是来源授权。原 operation 已开始时跳过这层内容去重，交给 SDK 原创建回执判定重放或冲突；不声称整个提炼批次 exactly-once。SDK 已写而 App 登记失败或取消时，返回原 formation 逐项结果、用量和已登记结果，附安全 recording_error 让既有队列按原 operation 重试；取消后不补写业务正文，不把未登记候选说成未创建。

形成上下文的正式记忆只来自当前 task-read 许可；读取关闭时不提供正式正文，但仍可按独立形成许可从本人原件产生新候选。待审上下文和 SDK 形成结果登记使用候选管理许可，限定可信 learning 调用、当前 enabled/form/learn_from_work、使用方许可、范围与命名空间，不因此开放正式管理读取。真实模型派发前沿现调用的进程内校验回调，重核原 context 的精确 refs/version、读取或候选管理权限及期限；快照后变化明确拒绝派发，不偷偷替换正文或固定目标。回调不持久化、不进 SDK 内容或模型，none 不调用。派发前拒绝不虚构已发请求或已知零成本，实际调用与用量按各层回执记录。

项目删除仍由 Catalog 的持久回执驱动各 owner。已确认的固定 deletion_id 沿现 `ProjectDeletedPort.clear` 传给 Memory，后者以该身份清理 SDK/ledger；不根据发起删除的是本人界面还是代本人操作的 MCP actor 再造第二套删除权限，也不要求已持有 Runtime 的 Host 重开 Catalog 才能完成已授权清理。只有实际回执路径携该身份；普通 owner 清理和 demo 重建仍要求项目当前存在，无回执且项目缺失时拒绝。当前运行时/存储写主人、延迟重试、无回执拒绝及无关范围零修改不变。

模型侧只用本次短编号选择来源、已有记忆、待审和固定 slot，按目标合并重复 kind 选项；原 SDK identity、分类、适用条件与 CAS 仍保存在调用方的准确映射中。未知编号拒绝，不通过省略可选目标或正文压低成本。省下的请求字符/字节单独计量，不能直接当作已测 token 或模型质量收益。

离线采用组合补充：普通 Runtime 已声明晋升后，维护 Runtime 仍只提供 `adoptStorage/verifyAdoption`，不得假装装配晋升实例。AgentHost 的既有维护入口保留 App taxonomy、版本、key domains 与限额，内存中的配方限定 `manage-read`、零形成；scope 仍由显式采用范围及同一独占 owner 授权。不持久化该维护配方、不改变普通 Runtime 的策略、偏好和可用能力。以真实已声明晋升的产品策略重跑采用及重启验证，保留旧包拒绝和零网络断言。

维护组合补充：一次 upkeep 中合并与随后闲置停用是不同语义步骤，现 ledger 为同一父操作及步骤事务性保存一次短子操作身份，重试和重启复用；不截断合法长父操作号，也不增设正文账。每步沿用读取版本和 SDK CAS，同一步重试不增写。合并成功后使用实际合并后的元数据与版本，后续停用不得丢掉原来源。保留过期、合并、闲置停用、历史与撤销断言，补同一批合并后停用/重启/重试回归，不放宽 SDK 同操作不同输入的拒绝。

维护合并删除的是重复正式条目，不代表用户遗忘原来源：先把来源身份合并到保留条目，再沿现 SDK 删除冗余条目，不抑制原件或清除关联候选。用户明确删除/清空保留条目时，仍对历史来源并集执行遗忘抑制。维护保存成功、历史记账失败后的重试补账须另验，不把只覆盖删除前失败的用例当作完整恢复证据。

维护补账续片：复用现 ledger 的 operation marker 和 revision history，保存固定父/子操作、目标与原版本、旧快照指针及完成状态，不存第二份提议正文或另建恢复表。历史准备前由同一 SDK management.preview 对实际固定命令完成内容与当前权限预检；只新增所需的固定预览薄口，执行时仍重新过门。pending 步骤在重新扫描 active 条目前恢复，按原操作与原版本重放；只有 SDK 确认实际提交才能在一个 ledger 事务中补唯一 change、applied_version、历史与完成标记。后继人工编辑、未知提交或目标被物理清除但没有原回执时明确冲突/待对账，不用正文相同、版本加一或缺失猜成功。

后台下一次调度不必持有前次 caller.operation_id：同一 actor 的现 marker 最多保存一个在途步骤，仅含原操作、范围/owner、项目/安装约束及计划引用，完成即移除；当前维护串行逐步提交，无需缓存整批。创建计划与登记索引、补账完成与移除索引各在同一个 ledger 事务中；新维护调用先按当前许可与原约束的交集对账，再处理新目标。并发 pass 不得覆盖在途项或替同一目标另起操作。若索引达到明确容量，停止接收新维护动作，保留所有未完成项。remove 的预检不负责校验旧正文，因此合并撤销只引用已经存在且精确匹配的安全 revision；缺少它时明确报告未执行，不把旧正文另抄进历史，也不把拒绝计为维护成功。

维护合并的冗余条目改用 SDK 已有逻辑 remove，经 AgentHost/Backend 窄 tombstone 口返回实际版本；保留原删除回执直到账完成，再清其 ledger 历史。用户 remove/clear 仍走物理 purge 和来源抑制，不变更它们的语义。SDK 成功而保存变更失败时保留旧 revision，重启后同操作只补账；忘记、清空与项目删除的屏障优先。object-restored 同样保留变更前状态和精确版本的撤销，不把原先 undo=null 当作已完成承诺。

撤销的版本条件绑定实际写目标：remove/restore/状态恢复仍核原 canonical 的 applied_version，不能覆盖后继编辑；merge 的 recreate 只重建被合并项，不改变 survivor，因此不拿 survivor 后续停用或编辑的版本拒绝它，也不为 survivor 创建无用写操作。recreate 由原 changeId 派生一次短创建号，重试复用 SDK 原回执，不靠同文判断成功；现 undo 计划保留被合并项的 source refs 身份，重建复核来源抑制并重新链接。真实验收需同时证明 survivor 正文/状态/版本不变，创建后账失败的新请求只补一次，以及遗忘/清空后不能靠旧 merge 撤销复活来源。

允许修改 Memory 维护/operations/Backend、必要的同包完整维护职责文件、AgentHost Memory 窄口与 DTO、LocalHost 薄适配、相关 API 快照/README 和真实维护恢复测试；不改 SDK、存储 schema、UI 或供应商。验收包含状态提交后账失败、合并更新后/逻辑删除后故障、ledger 事务失败与重开；每项只补一次且实际可撤销，后继修改/撤权/取消/遗忘不复活，长父操作和长 owner 不突破既有上限。没有可靠回执的既有物理删除失败不追溯伪补。

停止收尾补充：Coding stop 的当前授权检查及 `stop_intent` 持久化仍属于这次控制调用；仅在意图成功提交后，用既有 `PrologueEffects.detach` 调度已接受 Run 的取消及终态收尾，使它不借用已结束的 stop 调用权限。SDK 仍拥有终态落盘，App 仍等真实终态事件才显示停止。未授权控制、未提交意图和普通迟到业务写不得脱离原检查；保留真实 Node 输入回执、重启及原调用失效零写反例，不把所有 storage 或 effects.call 关掉检查。

#### M2 导入重复项的固定重试分支

当前首期保存路径在去重前登记 commit，遇到同文同约束条目时返回 duplicate，但未保存该分支的完成结果。同一操作重试会因已有 commit 跳过去重，进入尚未使用过的 SDK append 身份；这可能创建第二条，违背 MEM-03 的固定原操作恢复。先用真实 Node SDK 与 SQLite 复现，再修此入口，不把源码推断写成验证结果。

本片沿现 MemoryOperations、唯一 Service 与 SDK 写主人固定 duplicate 决定：在任何采用原条目的异步修改前保存原目标、范围、观察版本与分支；原操作恢复只继续这个决定，不重新去重选别的目标或落入 append。完成回执只保存无正文的 outcome、ref/version；有 SDK 更新时仍由同一 CAS/操作回执证明结果，不以当前 source 相同猜成功。原目标后来被修改、删除、撤权或遗忘时明确拒绝，不补建替代条目；SDK 已写而 ledger 失败仍可对原决定收尾。所有 ledger 写入保留现 Action 存活、取消与最终权限门，相关完成投影使用现 ledger 事务。

实现边界：`src/duplicates.ts` 承接原重复匹配和采用职责，普通保存来源保持原行为；只有带原 import marker 的 imported 调用冻结 import-skip/import-adopt。原目标条件在 facts 的首次异步更新前固定；SDK 已提交后仍重放原 facts 操作核对，完成后只接受原结果版本，后继同文编辑也冲突。纯重复分支不创建 SDK 条目；采用保持原暂停/停用，不额外发状态更新。旧在途 import 若既没有固定分支也没有 append 身份，因无法判断原副作用而明确待核对，不自动补建。整包输入替换保护仍属下一片。

范围仅 horizontal/memory 的 Service/operations/导入职责、必要类型、README、本节及真实专项；不改 SDK、持久 schema、模型、UI 或资源额度，不引入正文副本、第二账、通用恢复层。旧 v1 显式分类采用和整包输入身份仍按后续独立合同完成，本片不以修复去重冒充那些能力。验收覆盖单个 duplicate 同操作重放、duplicate 后另一条失败的重启恢复、自动条目采用中 SDK/ledger 回应丢失、原目标后继编辑/删除/撤权/取消零 append，以及原全新导入恢复、history/change/version/条目数不重复。先收窄反例，构建和完整回归由统筹排时段集成；未实际执行的测试仍标未验证。

#### M2 普通保存重复项的固定重试分支

真实 Node/SQLite 反例已确认：本人先保存 A，另一操作同文保存返回 duplicate，关闭重开后重试第二操作却追加第二条。该问题属于共同 commit 的 duplicate 决定未持久化，不是 SDK 重复执行同一 append；原红例在 `/private/tmp/molis-manual-duplicate-red-20261024.*`。本片复用 MemoryDuplicates、MemoryOperations 与原 SDK CAS，只修固定重复决定和其恢复。

write 的 manual/said/plugin 与 offer 的 auto 同用此分支；公开候选 accept 已走 candidates.settleInto/accept，不属于该早返。undo-recreate 的历史 source 可以为 accepted 等，但必须继续使用原固定创建身份，不重新去重。导入沿前片的 import-duplicate 身份，不能改成第二条执行链。

第一次命中时，先经当前 Action/取消门，再在任何采用更新之前固定 scope/owner/id/观察 version、来源、skip/adopt 及原新增 evidence 条数；不保存正文、证据副本或编码请求。后续只恢复这个目标和决定。原版本采用沿旧语义拼接证据并取末六条；SDK 已提交到原版本加一时，核新增证据尾段后保留当前完整证据，并重放原 facts 操作和 expected_version，由 SDK 校验完整原输入，不能从 source 相同猜成功，不能再次追加同一 evidence。时间取原 marker；状态、原 namespace/分类/期限不变。SDK 未提交时原版本才能更新；后继编辑、删除、当前权限失效和取消均拒绝后续写入。

重复结果及撤销归属/来源投影同一现 ledger 事务完成；已完成重放仍核当前原目标版本和权限，零 append。没有固定重复决定、没有原 append/replace/propose 等实际步骤的在途保存无法区分旧已跳过与新未选择，明确待核对，不能猜测重新选择；现已开始的创建、替换、候选和 undo-recreate 仍走原操作恢复。硬边界不可配置；本片没有新增插件、配置或 UI 决定。

共同 commit 已存在候选的等待分支也必须固定：candidate-hold 仅保存原 scope/owner/candidate_id/version 与来源；在最后候选列表等待结束后，先重核既有异步来源/Action beforeEffect；当前 SDK 原件仍 pending、版本匹配且授权有效时，沿原 hold 回执恢复，不因后来打开 auto 而改为 append/promote。输入 candidate_id 本身不授予 unknown 旁路；缺少可靠原决定仍待核对。已完成采用在重读当前目标后再次核采用事实与原新增证据，防止同操作并发请求拿旧 v1 绕过 v2 的输入核验。

允许路径为 horizontal/memory 的 duplicates/service/operations、README、本节和原真实 memory-service-cas、memory-actions 测试；不改 SDK、schema、UI、包锁或门禁，不新建账本或正文快照。验收覆盖 manual 与可信 said 重启重复、plugin/auto 共同入口、自动项采用有界证据的 SDK 回应/账本失败恢复、取消/撤权、后继同文编辑/删除和跨项目拒绝，核条目/version/evidence/history/change/marker及零 append；保留导入与原创建恢复用例。本片构建、受影响行为回归和静态门的实测见 §13；全套与最终合并仍依赖 #1064 已记录的失败收束。


#### M2 合并新增 Assistant 日志回归的原件合同适配（2026-10-25）

准确组合为基础头 `71d345f5f363c351b417fb8b5192eedc340babf8` 与主干 `584112c65477baf907620d86657d1582d92e9eda`。主干 #1238 新增的 `assistant-http-logging` 首例直接把 task 当学习来源；MEM-35 已要求由 Runtime 保存本人原件，task 和展示轮次不证明作者。本片先在未改测试的准确合并产物保存定向失败，再只修该夹具的公开 `adapter.start` 输入与精确来源断言，显式创建并核对同一个 canonical original，不放宽生产来源校验。

沿用原 RAC-116 的拒绝、完成状态、无自动重排、下一明确轮次恢复、队列载荷及安全日志断言；补充同一原件身份核验。范围限该测试、本节与必要 README 说明，不改生产代码、SDK、依赖、门禁、timeout 或 retries，不新增执行路径。原件可信性是不可配置的硬边界，本片不增插件、App 配置或终端设置。验收为原失败明确复现、修后全文件与 host-log、原件 owner/Assistant 原件专项通过；现有 README 的完整包级证据由统筹按受影响范围核对，不以专项冒充整包或最终用户验收。

实测合并预览 `d41257f9da9edb6b5b744da906dec5e80f9d484b`（上述两父提交）在独立共享 clone 上完整构建后，原文件 4/5 通过；唯一失败为首例等待 `the production Memory Host's enqueue refusal` 超时，日志 `/private/tmp/molis-memory-http-logging-red.log`。调用链为完成观测 → `memoryLearningSources` → `typedMemorySources` → `learnLater` → `assistantMemorySources`；无原件的 task 得到空 sources，在 enqueue 前退出。补入真实 `original_input` 并精确核原件回读及队列引用后，日志全文件、host-log、memory-source-owner、assistant-original-inputs 共 4 文件 21/21 首轮通过、零 skip、jobs2/retries0，日志 `/private/tmp/molis-memory-http-logging-green.log`。严格定向 TypeScript、该测试 Biome 与 diff 检查通过；生产文件、原故障/恢复/隐私断言、超时和重试均未变。README 仅补夹具遵守原件边界的说明，未触及包主链；完整包级/CI/全量结果仍由统筹整合，未重跑或冒认。安装与本机构建先遇 pnpm store/Swift 缓存的沙箱写入限制，按对应权限完成后实际构建 exit0，日志 `/private/tmp/molis-memory-http-logging-build-resume.log`；这些是独立环境准备记录，不解释上述确定产品合同适配红例。无付费模型、真实 Home、浏览器或用户验收。

### 9.5 Q0 基线记录与证据边界

本轮固定的 B1 为 Molis `f6b2ff4bfba4f7ceb5aeaf95495a5e41fe85ea10`，实际使用 `attachment-order` SDK 包，上游来源 `753dbae8359e56a74397d030af4d18abf402d5b5`。Prologue 的实现起点是 `f481d53726b3a896a525386d8e93225f6091e947`，两者不能当作同一版本。B0 在相同初始材料和任务下关闭记忆；B2 只在新生产路径可运行后测量，缺席不是零成本。必要时补“新 SDK + 原 Molis 配方”的归因对照，区分 SDK 既有修复与新记忆策略的收益，不把其差异全部归功于本方案。

Q0 复用真实 MemoryService、Agent Host、SDK/Node Host 及现有用量端口，不复写一套候选选择算法当基线。样本使用可公开审查的代表性材料，独立写出应记/不应记、应召回项与任务结果；保留 Coding、助理、临时要求、纠正、第三人引用、推断、跨场景、skip、显式回忆、遗忘重试及语义改写。材料中不使用私人 Home 内容。模型选择遵循现有用户配置，所有写入在隔离 Home；未配置/无授权不能换供应商或把失败伪造成成功。

执行入口为 [薄回放脚本（已按 3C #8 归档）](../../docs/archive/memory-evaluation/scripts/memory-evaluation.mts)，当前 [校准材料（已归档）](../../docs/archive/memory-evaluation/tests/fixtures/memory-evaluation-corpus.ts) 明确不充当留出验证集。观测不得改变 B1 的容错策略：召回失败即使被旧 Agent Host 吞掉继续主任务，也单列 recallFailure；SDK 初始 Context 回执仅证明 runtimePackedInjected，实际发出请求按 case/attempt 另外关联。超时/失败保留最后 Run view、部分答案、已知用量和未知项，不能只留下错误字符串。

复跑先在仓库根执行 `pnpm exec tsx scripts/memory-evaluation.mts --preflight`。预检从冻结提交比较全仓已提交、暂存、未暂存和未跟踪差异，仅放行脚本中逐一列明的 C0 文档、Q0 工具和合成材料；提示词或其他 Markdown 不因扩展名获豁免。仅提交这些文件后仍可复跑，任何生产依赖变化都拒绝作为 B1；同时继续检查构建记录、vendored 来源及实际安装 SDK。开始 M1 等生产改动后，需要从冻结提交另建隔离工作树，只从已审 Q0 提交带入预检允许的工具、测试及材料，安装依赖并构建后重新预检，不在新生产树放宽基线。预检不运行模型；确定性观测用 `pnpm exec tsx scripts/memory-evaluation.mts --out /tmp/<新的报告名>.json`。付费回放仍须按本节已批准的批次范围与预算执行，已有报告不覆盖、不补跑失败样本。后端 list 尝试在调用前计数，失败保留次数，返回条数只累加实际成功结果。

**现役观测工具迁移短合同**：新生产路径使用明确 B0/B2 入口与新报告 schema；历史 B1 继续使用上述冻结生产与已审 Q0 工具提交 `5e47ed2bc`，当前新 SDK 不得标 B1，也不放宽原 preflight。B2 预检独立核当前提交、dirty/stale 构建、准确包来源与实际安装一致。沿真实 policy、SourcePort、MemoryService、SDK form 和最终逐 call Context 回执观测；合成源材料先经实际 Session/Run 原件主人保存，同源重启重投仍复用 canonical 身份。必要本机源建立请求单独登记为 fixture setup，不混入真实 Provider 成本，也不据此宣称完整产品动线通过。原 corpus、标签、协议、样本、预算、已有失败和原始结果保持；旧有效 auto/权限明确映射，新用户 reviewed 默认另验。Molis 与 SDK 的可信时间对齐，无法对齐的 TTL 结果标不可比；实际耗时保留真实计时。绑定 backend 后的尝试/失败仍计数；旧 Service 显式读取规模和新任务召回分开报告，不用一个替代另一个或更换 5 ms 比较口径。初始化与中途失败保留事件及未知成本，立即关闭本机服务/adapter并恢复观测钩子，不能挂起或跳过失败样本。允许修改现 `scripts/memory-evaluation` 工具及对应测试，必要的当前环境装配仍在同目录；不新增生产公开口、策略或存储。本片先用本机 HTTP 验证，真实付费 B2 仍待预算确认。

注入 token 的离线基线使用该次实际安装 SDK 公开的 `createConservativeCounter`，统计已经发出的完整 memory-recall 消息（包括数据包装和来源），并与该次回执引用核对，明确标 conservative-estimate。它不代替 Provider 对整次请求报告的 input/cached_input/output，也不以两次不同请求的输入差值冒充某条记忆的精确 tokenizer 结果。

确定性回放先证明策略选择、持久化、计数及结果可复现；被选中不等于最终注入，更不等于模型采用。最终 Context、真实模型质量、Provider 用量、全生命周期成本及真实响应时延未测时明确 unknown / 未验证，禁止填零或拿字符长度代替 token。真实回放前固定调用/token 上限及重复次数；独立标签和失败样本完整保留，模型评分仅辅助，MEM-37 的人工复核与 MEM-39 的用户验收保持独立。

完整首批 B0/B1 采用 8 层：Coding 项目约定、助理稳定偏好、短期/到期、明确纠正、跨项目/场景/消费权限、自包含任务与显式回忆、本人/第三人/假设/未采纳建议、遗忘/重试/重启。每层一条调参序列与一条不同主体/对象/表述的留出序列，共 16 条；按完整序列分割，每条独立 Home 重复两次，B0/B1 次序交错。每条固定 source1 → task1 → source2 → task2，冷启动计前两事件，稳态计后两事件（含第二次形成成本及复用或纠正/到期/删除后的任务）；两段合计为唯一成本窗口。B0 关闭形成，B1 按现役触发决定是否形成，不强迫每次都调用模型。

首批最多 192 次实际网络尝试（含重试），最多两条序列并发，主任务每次输出不超过 1024、SDK 总 token 上限 8192、90 秒；形成保留现役 1500 输出/120 秒配置，不为评测修改 B1。每次请求 UTF-8 正文最多 12000 bytes，全批输出上限 288000 token，实际用量分别保留 input、cached_input、output、cache_creation 与各自已知状态；Provider 没给美元成本时保持 unknown。逐条保存已完成及失败观测，预算耗尽的剩余项标 not-run，不自动补批。该样本量证明覆盖和支持初步对照，不预先保证统计显著；不足以证明收益时保持未证明，不放宽 §9.2。

形成回放调用现役 `learnFromWork` 与公开 `hostTextGeneration` / adapter.inference，保持原 prompt、schema 和上限；它不证明 UI 结束工作到后台队列的整条触发旅程。事件后的观测仅读既有 ledger 的候选/变更/修订投影，不额外调用会触发过期处理的候选管理入口。虚拟时钟仅控制现役 Molis 的期限检查，SDK/Host 仍用真实壁钟；B2 必须对齐可信时间语义，否则到期结果标为不可比。B2 映射相同的旧有效 auto=true 和使用权限，新用户 reviewed 默认另测，不能通过暗中关闭自动形成制造节省。

规模基线固定 10/100/1000 条、每档 3 个独立 Home、四种现役 kind，个人/两个项目分布约为 1/2、1/4、1/4；所有正文均含查询主题，是密集命中的合成压力样本。每个 B0/B1 先恢复同一有效配置并重新打开 Runtime，测一次首读和九次重复读取，共 180 次。首读包含该路径 hydrate，不宣称操作系统缓存冷启动；真实 list 调用和返回量可数，底层扫描量仍为 unknown。

| 规模 | B1 重开首读中位数（3 次） | B1 重复读取中位数 / 经验 P95（27 次） | 每次 B1 list 调用 / 返回条数 |
| --- | --- | --- | --- |
| 10 | 1.439 ms | 0.237 / 0.307 ms | 2 / 9 |
| 100 | 12.975 ms | 1.272 / 1.377 ms | 2 / 76 |
| 1000 | 82.247 ms | 6.709 / 10.240 ms | 2 / 752 |

本机规模非劣界冻结为：B2 各档首读中位数、重复中位数和重复经验 P95 均不超过匹配 B1 + 5 ms。该界来自三副本重复 P95 最大跨度 2.138 ms 与首读最大跨度 1.685 ms，取较大值两倍向上取整；仅适用于同机、同 Node、同数据与重开流程，不是跨设备 SLA。失败和必要记忆漏召回不能以时延更低抵消，升级 SDK 归因对照按本节首段执行。

真实模型序列另保留任务读取、Host 首个非空 assistant 输出、形成与完整事件时延。按层/冷启动或稳态/指标，B1 两重复的最大绝对差冻结为该项初步波动界；B2 成对变化超过该界、两重复结论冲突或存在失败时均不能宣称时延非劣。两重复的经验分位数仅描述本批，不证明总体 P95；Host 首个输出也不等于最终 App 可见响应。

首批结果已封存为 [Q0 基线摘要](baseline-2026-10-22.json)：256 个事件全部执行，191 次实际请求，255 次 observed、1 次 failed、零 not-run；observed 只表示观察完成，不等于任务质量达标。唯一失败是 Prism 的 B1 首次任务续写，在 3 次已发请求后被 12000-byte 请求上限拦住；保留部分输出、`MODEL_NETWORK_FAILED` 和估算用量，没有补跑。仓内 JSON 保存来源版本、协议、分层/成本/规模摘要和由冻结公式算出的时延界；按仓库卫生规则，全部原始事件观察、形成输出/候选、回答、最终引用/token/coverage/时延及请求索引留在仓外报告中，位置记录于摘要，不将大份采集改放 spec 绕过规则。

| 口径 | B0 冷启动 / 稳态 | B1 冷启动 / 稳态 |
| --- | --- | --- |
| Provider reported input | 2202 / 1050 | 13642 / 13580 |
| Provider reported cached input | 5410 / 5252 | 15249 / 12495 |
| Provider reported output | 3806 / 2179 | 2441 / 3331 |
| 实际记忆消息及包装 conservative-estimate | 0 / 0 | 1616 / 1030 |

B1 冷启动失败另有 estimated input 6926、output 3072 和 partial cached input 1579，不并入 reported；cache_creation 与美元成本 unknown。后台形成包含在两窗口之内，记忆包装估计不再加到 Provider 总账。这里是旧实现的成本基线，不能据此声称新方案更省。

统筹按独立样本标签复核原始结果：Coding 的两种约定、两次重复均未在第二表态后聚合成正式记忆；助理两种偏好各有一次重复晋升、一次仍留候选。两次 Coding 评审均带入无关旅行偏好，两次大小写转换带入无关座位偏好。删除并重启后，四次旧来源重投都重新形成候选，虽未注入也违反遗忘目标。当前纠正、到期、项目隔离及关闭助理读取的指定路径结果保留为回归基线。`Elm` 名字被模型误当语言造成任务歧义，原始失败不删，但不把所有相关事实错误归因记忆；MEM-37 人工质量复核与 MEM-39 用户验收仍未完成。


#### M2 实际采用与生产调用链（集成中，尚未切换）

**M2/S3 使用回执独立片**：AgentHost 将真实 `memory-context` 的逐 call 事实投影给 LocalHost，后者交 MemoryService 写现有 `memory_uses`；SDK Run 事件仍是逐请求唯一事实源，不新增使用表或恢复循环。App 预生成的召回号不是 SDK receipt。相同 memory/ref 版本与 SDK receipt 只保存一份最近参考摘要和对应 call：prepared/仅选中不算使用，not-dispatched 不进入最近参考，dispatched-or-unknown 单独待确认，response-observed 只表示请求已有响应、记忆已提供给模型，不证明模型采用。摘要不能被重复/较弱回执降级；保存原 Run 开始时间并明确它是轮次时间，不用补账时间冒充派发时间。现显式召回只记 returned/omitted 来源，算法与预算迁移另片处理；旧 used 记录没有派发事实，不转换成 observed。

2026-10-23 同步 main `d7077301f` 后，重试倒计时与 Memory 的增量叠加触发现有文件规模门：记忆召回/最终 Context 事件投影完整迁至同 Adapter 内 `prologue-memory-stream.ts`；助理记忆、偏好、候选与引用 DTO 完整迁至 `assistant-memory.ts`，仍由原公开 `services/assistant` 路径导出。只整理本片职责，协议、状态语义、资源预算和门禁不变；以原投影回归、公开快照及整体构建验证。

历史事件到只读 Session/Run 视图的完整职责迁至 `prologue-restored-session.ts`，SDK 存储读取与原恢复控制语义不变；实时最终回执与重启读取原 Run 共用一个可信投影口；ledger 失败不重发模型、不改变已发生的执行结果，给出无正文的记录失败状态，读原 Run 时可补账。关闭 Runtime 后才释放 Memory ledger；遗忘终止事实仍拦迟到回执，单条已删除不能吞掉同批其他有效引用。此片不自动遍历全 Home 的历史 Session。Assistant 只按实际 call 状态显示已提供/发送待确认，当前正文仅在可见且版本相同时展示；缺事实保留未知，不以当前新正文代替当时内容。 记忆参考展示的完整职责由现有 `assistant-process.ts` 持有，保留同一折叠节点、展开状态与顺序；当前引用变空时移除旧正文。允许修改 AgentHost 回执投影/装配/既有 Session index、LocalHost 装配/Assistant 投影、MemoryService/现 ledger、相关 contracts 和最小展示及专项；不修改 SDK/vendor/锁文件、管理分页或门禁。验收使用真实 Node/SQLite/本机 HTTP：正文与 receipt ref/version 对齐、发送前拒绝零网络、未知不冒充使用、重复与重启不增记、账本故障只补账、删除后迟到不复活、Assistant/Coding 共用入口。模型替身只证明工程链，不证明模型采用质量。

本片沿现有唯一 Agent Host、MemoryService、MemoryLedger 和 SDK Runtime 接线。新 SDK 包由统筹唯一制作并记录上游提交/完整构建来源；开发基线为 #1059 四预设加 main `88c58bdca`，不得在依赖未完成时发布。复用当前 Session owner index、Action 可信上下文和提交控制，不新增全局 currentCaller、来源数据库或另一记忆执行循环。

- **可信读写**：管理调用从当前 Action 的 actor/project/consumer/plugin 绑定；后台 Run 从持久 Session owner 与真实场景绑定，开跑后的读取不依赖已结束 Action 的临时上下文。缺绑定拒绝。管理 page、task/resident/explicit 分别走 SDK 对应范围许可与条目当前权限；模型工具不能自行变成 explicit。Host 提供当前开关/形成许可/来源状态；App 分类词典和预算通过公开配置，不能绕过 SDK 版本、期限、内容与来源门。
- **一次修改和恢复**：全部变更以读取时的领域版本和稳定 operationId 进入 SDK；正文与 meta 合并一次 CAS，候选 version 与正式目标 version 分别保留。复用现 ledger marker/change/revision 保存必要的原操作与补账状态，SDK 已提交而 ledger 失败时同操作对账，不删除正式记忆作补偿；历史、人工修改后的自动撤销、恢复、导入/导出、配对、清空和项目删除均保留并过同一门。回执区分已提交/未提交/待对账，不把部分成功说成原子事务。
- **M2 写入窄口**：新增 append 的 `operation_id` 直接映射 SDK `idempotencyKey`，不伪造 append 的 `expectedVersion=0`；已有正式条目均携读取时 `expected_version`，更新用 `change:{text,origin?,meta?}` 一次 CAS。候选公开自己的 `version`；纠正用 `candidate_expected_version` 与 `target:{memory_id,expected_version,change}` 一次交给 SDK `settleInto`，不预写正式条目。所有实际变更携稳定 `operation_id` 与取消信号。可信调用者单独绑定为不可变 facade，缺绑定拒绝，不以工具输入、operationId 或 scope 字段取得权限。
- **M2 页面命令身份**：同一页面确定命令及其重试保留 `operation_id`，内容变化产生新号；HTTP 一次性防重放 key 与诊断 `call_id` 仍各管各的。受保护的 Memory HTTP 入口校验 UUID envelope、从动作输入剥离，并经已有 ActionCallContext 的 `memory_operation_id` 传入 MemoryCaller；它不提供任何授权，模型动作不能设置该可信字段。非 HTTP 调用沿用可信 call_id，内部批量子操作保留固定后缀。清空 scope.clear 因输出增加逐项完成状态升 v2；正式 change、候选 accept/discard 动作升 v2 并强制 observed `expected_version`；候选列表/保存结果携候选 version，相关动作一并升 v2，旧 v1 不保留旁路。Memory HTTP 将请求中断/响应未完成的断开接入现有 ActionCallContext.signal，再进入 SDK 和 ledger 提交控制；处理结束移除监听，不把正常响应完成当取消。真实 HTTP 反例已发现旧接线未传 signal，修复后必须验证到提交零副作用。
- **M2 失败命令重试**：同一设置页面生命周期内，保存失败命令原 action、完整序列化输入、所见版本和 operation_id，提供显式重试入口；筛选、重画和其他命令成功后的加载不改原决定。多条失败命令分别保留，成功仅清理对应记录；新决定使用新号。HTTP 防重放 key 与 call_id 每次重新生成。固定清空仍使用原预览，离页或浏览器刷新后的命令恢复不在本片承诺内，界面说明这一边界。验收保留失败→重画→当前版本变化→原版本/原操作重试的真实浏览器链。
- **M2 启动撤回**：Run 尚未被 SDK 接纳时，App 仅撤回自己刚持久保存的完整 intent（含冻结 memory_context）；比较与写入必须使用同一份 intent。不得留下无 run_id 的虚假启动记录，也不得撤回已经接纳或被后续修改的记录；真实 Node 路径覆盖带/不带 Memory recipe 的撤权与重启读取。
- **M2 补账入口**：现 ledger marker 只保存动作身份、目标、原版本、有限的原状态（active/paused/disabled）、时间及无正文回执，禁止在 SDK 内容门前保存新正文、meta 或编码命令。恢复必须重新提供原完整请求或由现有来源主人恢复，携冻结版本走 SDK 同操作核验，不从最新条目重算版本。SDK 确认后在 ledger transaction 内补历史与变更；失败保留待对账，不删除正式记忆补偿。后继修改覆盖 lastOperation 时保持 unknown，不以当前正文相同证明原提交。只查回执可只传操作号；不自动扫描和重放未知命令。删除清除现有历史/候选正文，保留无正文终止事实，旧重试不得复活。删除的 memory_id 终止事实留在同一 marker 中；历史、候选关联、变更、使用与配对补账在 ledger transaction 内复核，清 scope 不移除该无正文终止事实。移动沿既有合同在新 scope 新建 ref、清理旧 ref 和旧历史，不新增跨 ref 版本关联；导入和清空保留固定子操作的部分结果，不冒充跨 SDK/ledger 原子事务；本片不另升账本版本（2026-10-30现行结构归起点1）。
- **读取生产切换**：移除现 MemoryService 为 Agent 自排关键词和字符额度的主召回路径，使用 SDK 有界查询、常驻具体引用和最终 Context 使用回执。选择候选不记作实际使用；receiptId、版本和逐请求实际注入沿现使用投影保存。旧同步 list/preview/recall 消费者统一迁异步，适配保留 classification/session/disabled，不丢状态。
- **M2 管理页写入消费**：现有个人/项目记忆页的修改、停用、恢复、移动、删除和历史恢复携页面实际所见的正式版本；接受、改写接受和丢弃携候选自身版本。冲突不自动读取新版本并重做原决定。清空保留本页已确认的固定 fingerprint，逐项消费 `removed/complete/items`；部分完成或未知明确显示未完成，可由人重试同次确认，只有全部完成才显示完成。另行重新预览须显式放弃本页重试，重新确认当前范围；不把新条目加入旧确认。保留历史、撤销、导入与导出入口。本片只迁移既有界面协议，不扩展 M3 分类管理或宣称 SDK/Host 全链已验收。
- **M2 新写分类准备**：普通新写与新候选由 MemoryService 从可信 caller 的当前场景准备分类；缺省只沿现 Host 的 Coding 插件、助理使用方和其它新输入场景映射，不从正文推断。App 的新记忆默认是 long-term，明确正式到期时间时为 short-term；候选的 14 天等待期另行保留，不能据此把正式生命周期改成 short-term。既有 canonical 条目或候选的分类与 Session 关联原样保留。生产 taxonomy 不提供默认分类；旧导入、来源不明原件和撤销重建不得借本片补成 common。公开分类编辑、候选接受时的正式期限、来源事件、自动晋升、历史/导出导入与未知审批投影分片收口。本片仅修改 MemoryService 新建/候选准备与内部分类职责、包合同和真实生产 policy 专项；以无 taxonomy 默认的 Service→生产 Backend→AgentHost→Node SDK 路径验证新保存、候选接受、当前撤权和重启，不以测试字典默认值替代生产接线。
- **M2 Run 配方与使用回执**：`forRun` 只读当前开关/可信范围，初始常驻为空，不扫描正文、不预记使用；Runtime 按真实任务选择，首期完整包装预算默认 800 token、内容防护 3000 chars（最多 4000），沿 App 公开输入与 SDK 配额继续取小。无允许的自动范围或 Host skip 时给明确 skip，零自动检索；manual 的显式回忆仍走独立许可。原 `pinned` DTO 此后仅表示明确选择的常驻引用，含可选领域版本；每轮传 consumer/scene/scopes/task/skip，不以数组非空作为开启召回的条件。`memory-recalled` 仅记录选择，`memory-context` 按 callId 保留最终包装、计数依据、引用/版本和 prepared/not-dispatched/dispatched-or-unknown/response-observed；未知派发不冒称 Provider 收到，更不称模型使用。助理和 Coding 的使用展示从这些实际回执取得，历史缺回执不得补成已使用。可信 applicability facts 通过公开 Run 配方冻结；SDK 缺该入口时保持未完成，不把字段静默丢弃当作集成通过。
- **存储起点（2026-10-30 改）**：用户经统筹 #1332 6517794305 决定干净重建，不采用旧 Home。账本以现行完整结构建立第 1 版；旧 baseline/六字段偏好/SDK 旧条目的离线转换及 ledger4 完成标记要求取消。当前未知来源、分类、审批和证据仍保持未知，不推成 common，不放宽普通写入的来源检查；SDK 自身的内部 shape 与领域版本不随本次起点重编号。
- **生产当前授权接线**：LocalHost 的 `memory-runtime-policy.ts` 以 AgentHost 公开 memory options 装配唯一 Runtime；只借已注册 MemoryHost 的当前八字段偏好、角色 owner 事实和 Catalog 项目存在性，不另开 ledger。分类字典按本节场景/类型/生命周期声明，不给旧条目补 common 或其它分类；SDK #87 已提供未分类显式许可；生产 opt-in 与采用后原范围读取按本节独立片验证，管理读删仍可用。独立 query 授权只证明可信范围和命名空间，不因混合范围之一关闭而拒绝另一范围；每条 canonical read 与最终 commit 再求交 enabled/task_recall、使用方、插件种类/私有 namespace，缺身份/服务关闭/项目消失拒绝。本人管理 off 仍能查看和删除，但保存、接受及恢复不能绕 enabled。后台 Session 只从持久 owner 恢复本地本人身份：Coding 以固定插件 id 绑定 coding；助理以既有插件/安装/个人 owner 常量绑定 assistant，不把助理系统插件当私有 namespace；其他 Agent 为 common，缺稳定角色事实不猜角色。真实项目删除 hook 按当前 pending memory 回执使用稳定 deletion_id，仅在本次异步上下文开放该项目及已记录角色的管理读删；demo 重建复用 ledger marker 保存同一清理操作，失败保留，普通任务不能进入该授权。落点为 LocalHost memory policy、memory-project-deletion 完整删除职责、既有 MemoryHost/Agent 装配及权限专项；零模型的真实 Node 公开 Adapter 验证关闭/撤权/并行范围/重启/删除清理。自动晋升、旧未分类任务策略、完整 Run 回执不由这段接线宣称完成。
- **现行初始化边界（2026-10-30 改）**：`memory/memory-initialization.ts` 在任何业务写入前核对 Home。仅真正空的 Home（含经 storage owner 核实只有技术锁的情形）初始化完整八字段 personal/project-default reviewed 偏好，auto=false；已有完整设置原样使用。非空 Home 缺账本、错版本、缺失或部分偏好仍拒绝，不补字段、不重设已保存选择。不再要求或创建 strategy-adoption 完成标记；Home/Web/MCP 与延迟绑定入口共同遵守这条边界。
- **M2 离线桥取消（2026-10-30）**：App 的 Host、AgentHost 和 storage 旧数据采用入口、导出、旧结构夹具与采用演练删除；不创建维护 Runtime、不调用 SDK 转换。正常生产 Memory Runtime、当前 SDK 协议、原件来源与撤权检查保留；SDK 本身的历史实现不在本片修改。旧采用的历史验证只说明当时的候选，不是当前执行步骤。

验收通过公开 App/SDK 入口，覆盖空 Home 与有正式/候选/停用/历史/自动撤销/项目覆盖配置的非空副本，故障后重启补账，跨消费者/项目/命名空间权限、并发版本冲突、读取期间撤权/删除、三策略最终预算与 receipt、受支持旧 Molis 入口在 SDK 初始化前拒绝且零目标写入，以及全量相关回归。形成、遗忘抑制、extractor/策略晋升与 C2b 依赖按各自切片集成，缺项仍列待完成；本片不直接操作真实 Home、不新增付费模型调用、不代替 B2 或用户验收。

2026-10-23 用户明确批准此页单次资源增长：`/assets/molis-work-workbench.js` 从 1,186,501 到 1,189,594 字节，净增 3,093（约 0.26%）。命令标题、候选行和正式行三处等价去重已省 381 字节；开发注释原本由 Host 移除，未虚报为节省。沿既有 `APPROVED_CEILINGS` 只登记这一个基数和上限，不扩大其它门禁。真实 Chrome/Host 4 文件 44 项回归通过；旧预算上的 +93 例外随本次替换移除。后续页面变化仍重新计量，不能复用为通用额度。

2026-10-23 合入主干 `91c24d8f5`（#1050/#1055）：#1055 已独立批准并冻结 workbench +76 B，故本分支沿用新基数 1,186,577，仍只增加原批准的 3,093 B，上限为 1,189,670；不新增额度。其余三个资源保留主干预算，已用一次性例外移除。引用展示的后续增量仍需独立处理。

2026-10-23 用户另行明确批准引用送达状态与旧文本清除所需的 +105 B。该资源本分支上限由 1,189,670 调为 1,189,775 B（原 +3,093 与本次 +105 分别留痕），其他资源和门禁不变；后续未知时间展示或其它改动的增量不在此授权内。 本次未知日期显示复用 Date 数值转换后，整体产物实测为 1,189,770 B，低于批准上限 5 B；按既有规则将预算冻结到实际值，不保留余量。

2026-10-23 用户独立批准 Coding 原件身份片资源 +738 B：`/assets/molis-work-plugins/coding.js` 由 374,235 到 374,973 B。初始输入稳定身份、失败重试复用与自动接续派生排除归现 input-receipts-client；等价消除无用局部变量省 16 B。只登记该资源该基数的一次性增长，其余门禁不变。

#### M2 未分类旧记忆读取保留

生产矩阵显式开启已知 kind、原授权范围内的 `read.unclassifiedModes: ["explicit", "task"]`。不补 scene/lifecycle、不开放 resident、不接受未知分类；仍沿当前消费方、scope/owner、私有 namespace、真实期限、会话与关闭开关复核。新写继续要求合法分类。本片只改生产 policy、已合并 SDK 包/锁文件及既有采用测试；使用真实旧形状经公开采用后，生产 Adapter 读取与重启保留 ref/version/body/meta，过期、跨用户、其它插件 namespace 和 off 拒绝。历史导入/续期/撤销缺口仍分别验收。

#### M2 可信原件接线

本片把同一来源 Port 接到真实 Assistant/Coding 原件主人。canonical event 只由 actor、Session、原件种类与 input id 编码，版本为不可变原件的 `1`；工作、Run、排队任务、切块及重试不进入独立证据身份。初始原文经 `readOriginalInput(ref)` 从现 Session attempt 精确读取：原文、作者、id 与首次时间仍由首原件拥有；`accepted_run` 定位同原件最近一个已接受、非 refused、非 `frozen.continued_from` 的直接尝试，本体或原件引用均可证明关联。自动形成仍要求该 Run 完成，最新直接尝试失败或取消仍拒绝；派生继续不能洗成新的成功来源，不用任意 latest Run，也不扫描 SDK 历史。补充从同 Session 的现队列/撤回记录及 Run 输入回执读取，使用 SDK 的 `acceptedAtMs`，旧记录缺作者或原时间不补造。AssistantStore 按 actor/Session 精确找工作，不能靠展示轮次或 `starting` 字符串认定来源；首个工具早于展示轮次保存仍可核验实际 Session 原件。

resolve 与最终 check 均按可信 caller 核 actor、原项目/安装/Session、本人作者、完整原文、撤回与取消、工作及项目仍存在、当前形成偏好和现 ledger 的无正文来源遗忘标记。personal 的跨项目来源逐项检查其原项目和形成许可；project 来源必须同项目。撤回记录优先于旧 Run 仍留的回执；来源缺失或记录裁剪保持不可核验。运行中的本人消息可供显式 remember 核验，完成学习仍只取真实完成 Run，不能把“已接受”当“已完成”。Source Port 不新增表、正文副本、全局 caller 或第二权限链；它不替代当前写入/晋升授权。

可信 `source_use` 只由 Host/Service 原件选项派生：`explicit` 可核验当前运行中的本人原件以显式保存或提出待审建议，`learning` 及缺省只收完成的原件；自动学习/晋升强制后者，不能继承工具的显式用途。该字段不进入模型 Action 输入，也不增加授权。补充读取先用 Session 的 `locateInput(inputId)` 定位，再读其单一 Run 回执；未落定直接输入仅可查看当前 live Run，完成学习不借该后备路径。当前安装/项目的异步检查后重新读取同 id 的补充回执，撤回或回队不被先前快照覆盖；裁剪、旧记录缺定位仍保持未知。

现补充把附件/选区拼进同一 SDK text，尚没有可独立证明的 raw 字段。本片将这类混合文本标为 Host 派生，仍照常发送；纯 text 保留全文，不能按中文材料标记切割用户原话。附材补充中本人 raw 句的来源能力仍是必须完成的 P0：后片沿现 Session/输入 owner 保存 raw、稳定 input key 与首次时间，model text 只作派生投影，不能另建 Memory 正文账，也不能把本片中间态写成最终不支持。

验收 MEM-35 沿真实受保护 HTTP、Node SDK、隔离 Home 与现公开候选/晋升桥：同原件跨接续/重启/队列重试只是一份证据；不同本人原件保留独立身份和原时间；无 stamp、Host/peer、跨 actor/项目/安装、撤回/取消、归档、关形成及来源遗忘均拒绝新持久写。旧候选无 sources 仍只走人工接受。当前产品提炼模型仍走既有 HostTextGeneration；SDK form 装配另片完成，不把本片来源核验当真实模型语义验收。

AgentHost 的 source Port 与授权共用已有 AsyncLocalStorage / Session owner 绑定；SDK consumer/scene/session context 只用于寻找当前可信 caller，不能直接充当 actor/project。App Source Port 收到该 caller 与 SDK 有界请求，缺失或不匹配绑定时 resolve 为空、check 拒绝且不读取原件；未装配来源保持不可用。此接缝复用现 PrologueMemoryOptions，不新增全局 caller 或 SDK 身份通道，普通无 sources 的手动记忆不受影响。

原件主人仍为 Assistant/Coding 及 Runtime 输入记录；后续实际形成须由它们以 actor/work/session/run/input/version 重读完整原件、原始时间、作者与撤回状态，再经原权限和遗忘屏障。这个桥本身不证明来源语义、独立重复或 App 晋升已完成。允许修改 AgentHost memory-authority、Node 装配/窄口和对应真实 Node 来源绑定回归；原件主人、提炼及晋升接线按本节继续完成，不提前开放自动批准。验证同一公开候选调用携来源时 App 可见正确 caller，缺绑定/跨项目零来源调用，原件撤回拒绝新候选。

#### M2 管理入口与空角色范围

全局本人建议面板按 ledger 中属于该 actor 的候选记录找到项目，再以该项目绑定可信调用者读取 SDK 原件、接受/丢弃或到期处理；SDK 继续按当前 Catalog、偏好与观察版本授权。已绑定另一个项目的调用不得借候选 ID 跨项目，非本人 `anywhere` 不扩大范围。来源正文与身份不从页面请求重建，不新增全局授权。

当前 Run 已冻结并经 Host 核验的 Character 允许查询其确定的 project+character 空范围；没有既存 ledger owner 不应使同批个人/项目召回全部失败。角色身份仍来自真实 Run，派生 owner 必须匹配，已有 owner 若与该身份矛盾则拒绝；后台无角色、其他角色/项目仍拒绝，管理与删除沿原 ledger owner 边界。最小修复落在 MemoryService 候选管理方法与 LocalHost memory-runtime-policy，不加表或新的身份通道。真实 Node/SQLite 回归先复现全局候选不可见和空角色混合查询拒绝，再验证全局接受/丢弃、重启及跨项目/角色拒绝；Assistant 原生产回归继续覆盖面板和真实角色启动。

#### M2 助理记忆工具的取消与来源提交检查

独立真实 Host 复现：助理 remember 已读本人原件、等待现 SDK screen 时，公开 stop 返回 stopped，随后放行仍写出正式记忆与 ledger，重启后保留。此片修复 MEM-03 / MEM-20 / MEM-31 / MEM-35 及既有取消后零业务写入承诺，不增加新的审批、存储、执行循环或工具恢复机制。工具参数不拥有授权；Host 从本次工具执行提供 signal 和固定操作号，回调必须贯穿保存、建议、停用与查询，不能丢弃已有 Runtime 取消信号。

复用现 controlledMemoryService、backend.withExecution 和 Host storage 提交前检查；同一控制约束 ledger 同步最终写入。助理在每次 effect 前向现原件主人重读本次确切采用的 canonical 原件，核身份、完整文本和当前可用性；最终同步核 signal、当前工作/会话、当前权限与遗忘屏障。绑定本次实际采用来源，不让无关旧来源连带拒绝新授权。停止、暂停、撤回或撤权发生在真实提交前时，不新增正式记忆、候选或历史；已发生的提交不得伪称未发生或自动重放，未知/部分结果保留。当前调用固定操作号不等于新增跨重启工具重试合同。

临时撤回通知在读取来源快照的第一个 await 前登记；来源尚未确定时只暂存本次调用期间的 event_id，选定实际原件后求交，命中则取消，无关撤回不取消。异步来源重读与最终提交之间继续使用同一订阅，由 AssistantService 对本次实际采用的原件登记临时取消通知；现 assistant-inputs 在核过工作与 Run 归属后、发起 SDK 撤回前同步通知对应活跃调用。通知只活到本次调用结束，不新增持久撤回表或第二套来源状态；原件撤回是否成功仍由 SDK 回执决定，不相关原件不连带取消，已经提交的结果不得回滚或伪称未发生。

实际 SDK 只允许成功撤回尚未采用的输入；已经采用的 canonical 原件会拒绝撤回。本片的临时通知对“撤回请求”取消尚未提交的记忆调用，不能把已采用回执改成 withdrawn，也不能声称模型没有读过。分别保留已撤回原件不参与形成、已采用原件的撤回请求阻止后来写入，以及无关撤回不影响本次保存的证据。

首轮原件 CI 反例补充：正常 Send 为阻止旧自动接续而持有的临时输入 hold，不等于用户暂停。现同一 `continuation_hold` 明确区分内部 input 与真正 paused/stopped，input 仍阻自动接续、失败后及重启恢复，公开工作状态保持原暂停投影；接入准备也继续暂停。记忆工具装配时只捕获现 Send 的临时 token；处于 input hold 时，只有同一仍有效的 Send 所装配的工具可以提交，旧工具或失败 Send 不得借 input 放行。hold 清除后的正常 Run 不依赖已释放 token，真正暂停/停止仍独立拒绝。原件归属和执行权分开：input 不撤销原件事实，显式来源仍须核 Session/Run/作者/范围及当前来源回执；后台学习首尾拒绝任何 hold，不能借此让旧任务穿过暂停。复用现 token/Store/SourcePort，不新增持久操作代次或状态表。用实际首轮 remember-before-display、同次 Send、下一次 Send/失败、真正 pause/stop、后台学习及关闭重开验证，不能在测试中提前清 hold。

列表跨多个异步范围读取后，返回前再次检查本次实际读取范围的当前读取权限与取消；任一范围撤权即拒绝整次结果，不返回已累积正文或计数。关闭形成不能误当成关闭读取。遗忘的真实目标只由 Service 的既有定位产生：MemoryServicePorts 增加同步变更目标绑定窄口，在定位完成后、operation ledger 开始前把 scope/owner 交给本次受控工厂；助理的同一最终检查据此核当前目标权限，SDK 提交与 ledger 复用该检查。读扫描不绑定无关范围，遗忘不要求开启形成，不新增扫描、缓存、权限表或第二个操作号。这是为真实撤权反例增加的 App Service 构造 Port，不改变 SDK 或 AgentMemoryExecutionControl 合同。

允许路径为现 AgentMemoryTools 合同及 gateway/Run adapter、Assistant memory tools/service/inputs/HTTP 组装、Memory Host 现受控 Service 工厂、MemoryService 上述目标窄口和列表最终检查、对应 README 和定向回归；统筹维护本文及公开快照，不新增配置开关。先验正常保存对照，再分别在原件读取后和真实提交边界制造 stop/撤回/撤权交错，检查正式库、候选、ledger、界面读取与关闭重开结果；真实本机 HTTP/Node/SQLite 是必要证据，只有工具报取消不算通过。遗忘另核目标版本、meta 与历史未变化，列表另核形成关闭仍能读取的对照。

#### M3 第一片：正式记忆有界管理页

本片闭合本人在现个人/项目设置页查看、筛选和翻页的完整路径，引用 MEM-08、MEM-15、MEM-17、MEM-24。复用 SDK 已有 `page`、当前管理授权、MemoryService 范围解析和现页面；不建索引、游标表、额外分类注册表或新的设置页。App 只配置页大小和整次扫描上限，终端用户选择过滤条件；当前授权、单一写主人及未知事实不得由配置关掉。正式记忆由 SDK 持有，ledger 继续只持有原历史、配置和使用投影。

调用链为现设置页 → 受保护 HTTP / 共同 Action → MemoryService → AgentHost 薄口 → SDK page → Node Host。新增管理 `page` 与原 `list` 分开：原 Agent/显式读取合同保持，管理调用不得借 task/explicit 身份绕开权限；off 本人管理仍可读。AgentHost 逐字段传递 SDK 分类/状态/来源/期限筛选、游标、停止原因、计数与成本。Service 从可信 caller 解析 scope/owner，项目页保留已授权 Character；产品输入不收 owner。组合范围共享单次输出和扫描预算，复合游标绑定原查询与范围，当前授权在每次查询及返回前复核，不把旧游标当授权。

现 overview 不得继续调用全量 list：保留偏好、候选、变化与配对，正式部分改为第一页，目标名称随每页实际条目解析。页面过滤变更重置游标，迟到响应不能覆盖新查询，失败命令单独保留。产品请求包含 scope、可选 character_id、filter、query、limit、cursor；filter 支持 scene/kind/lifecycle/state/source/expired 及明确的未分类选择。响应包含 items、cursor、exhausted、stopped、total（exact 或 unknown）与有界扫描成本投影；不给前端传全库再切片。正文搜索在已授权 SDK 页内推进，整次预算耗尽仍可继续；空 items 且未 exhausted 明确是“尚未查完”，不是“无结果”。沿 SDK 稳定游标顺序，不承诺全局最近更新。只有本次完整证明的授权匹配集合才给 exact；跨页最后一页、可见性过滤或正文过滤使总量不可证明时仍为 unknown，不能把已展示数量累加成快照总数，也不为每个分类另扫全库。Node 目录仍可能全量枚举，扫描槽上限不冒充底层目录 I/O 上限；成本默认按当前权限隐藏，未知不写零。

配对区仍保留，但首次 overview 不调用会读取整 owner 正式库的现 `memory.pairs`：`pairs:null` 明确尚未加载，页面展示“查看可能重复或冲突”入口。本人打开后才经独立 GET `/api/memory/pairs?scope=...` 转现 Action 和当前调用者，原处理、保留双方及失败重试语义不变；普通正式页翻页/过滤不触发该扫描。配对区未加载不显示为零，不声称配对读取有界，也不为本片新增 SDK 精确读取桥。验收必须含非空 pending pair 的首屏，证明正式分页路径没有间接调用全库 list。

管理投影增加 classification 或 null、独立 expired，并保留实际 state、来源、范围、适用条件、期限及真实使用记录。到期 active 不再伪装 disabled；旧未分类不补 common、不自动扩权，按明确分类筛选时不误命中。SDK 已声明六类与现自动形成四类不是同一清单：本片展示原实际分类，不扩大自动形成许可；可编辑六类及分类策略在下一片统一。候选、历史、撤销、导入导出和现固定清空入口保持；SDK 候选尚无 page，不能将其标成已完成分页。

责任与允许路径：后端负责人修改 contracts 的 memory/agent-host-memory 合同、AgentHost Memory Adapter、Memory backend/scope 查询及 Service 薄入口、LocalHost memory backend/host 与同包 README；界面负责人只改现 settings-memory、memory 英文词典、必要的既有样式与 assistant 摘要消费者、Workbench README。统筹拥有 spec、聚合导出/快照、CI 清单、资源门禁与集成；共享文件不得并发修改。先冻结产品 DTO 与 Action，再并行后端实现和 UI 对接；本片使用依赖 #1064 的独立工作树与分支，避免修改正在验收的集成快照，父 PR 先合后再合本片；由统筹统一构建，相关用例按机器时段运行。接口行为变化按现合同规则升级，不混入无关重构。

- **MEM-PAGE-01**：真实 Service → SDK → Node/SQLite 的非空个人、项目、两个角色数据按场景/类型/生命周期/状态/来源分页，单次输出有界；未分类与过期实际状态可区分，异项目/异角色不可见，off 本人可管理。
- **MEM-PAGE-02**：同一查询有至少两页；过滤和全文搜索共享扫描预算，零命中未穷尽可继续，游标换查询/范围被拒。取消、撤权、重启与并发变更不扩大权限；exact 仅在可证明时给出，跨页/过滤未知保持 unknown。
- **MEM-PAGE-03**：隔离非空 Home 的真实设置页完成选择分类、翻页、改变过滤、空页继续、到期/未分类展示，并确认网络不下发全库。现历史、撤销、导入导出、候选与失败重试入口仍可用。renderer/HTTP 夹具仅作定向回归，不替代生产链实操；资源沿已批准逐文件额度实测，不自动放宽。

后续两个紧随切片仍是 P0：其一按所见版本改类/场景/生命周期/期限，并把分类 read/form 限制接入现 prefs 与当前权限；其二通过 SDK 固定 preview/mutateBatch 与现 marker/history/forget 清理完成选中条目的批量停用/遗忘、逐项结果及原操作恢复。改类不得改 owner/namespace、自动续期或恢复；批量不得重跑动态查询追删后来新增项。旧格式导入、历史撤销、候选管理及完整 Coding/助理旅程继续沿原承诺完成，本片通过不代表完整 M3/P0 验收。

#### M3 第二片：逐条纠正正式分类

本片是 §4.4 / MEM-04、08、15、17、28、29、34 的独立子片：本人从现设置页纠正未到期、非会话绑定正式记忆的已声明场景、类型、生命周期与明确期限，随后分页过滤、任务读取与重启反映新分类。复用现 memory.change、可信范围解析、SDK 条件 update/setMeta、操作回执及 ledger revision；不建表、索引、分类 registry 或第二条写入链。Session 管理绑定、已到期原 ref 的本人续期、按类 read/form 开关、固定批量、旧 v1/缺快照恢复继续作为同一 P0 的后续依赖，本片不得代称完整 M3。

正式管理数据支持六种已声明 kind，并贯通条目、变更回执、历史与 v2 导入导出；自动形成及工具默认许可仍为原四类，不能因扩展正式类型集合而扩大形成。沿现 change 增加明确分类纠正分支并按公共合同规则升版本，页面不提供 owner、namespace 或可信 Session 身份。分类合成归现 classification 职责，Service 编排保留单一写主人；纯改类使用 setMeta，正文或原有适用条件与分类同时改变时一次 update，不分两次提交。页面复用现编辑器：以用户实际改变分类控件作为纠正意图，分类和期限未变时沿原 update 保留未知分类；明确改类时才发送 reclassify 及完整目标分类。旧未知场景或生命周期在编辑器内仍展示；显式纠正若移除旧未知值须在确认中点明。

目标分类必须明确；未提供期限表示保留原绝对时间，时间表示本人选择，null 表示明确移除。short-term 必须有有效截止时间；改 long-term 不自动清期限，扩大场景或延长期限在确认前显示具体变化。仅改 kind/scenes 时保留正文、ref、owner、namespace、业务 key、session_ref、classification.extra、来源、basis、证据和真实 state；不恢复 paused/disabled。当前没有可信 Session 绑定或旧条目已到期时明确拒绝且零版本/历史改写，不以重建 ref、清期限或借页面 ID 绕过 SDK；后续须先补可信 Session 管理及明确续期合同。

历史增加安全的分类与期限投影，让同文改类前后可区分；恢复仍读原 canonical snapshot、当前所见版本及当前权限，缺快照或非法旧分类不伪称完整恢复。人工纠正仍使原自动替换撤销失效。取消、撤权、off、跨项目/角色或 namespace 注入均经原提交门；同版本并发仅一个成功，冲突不自动改用新版本重做；同操作重试不添版本或历史，换目标拒绝。change 命令在可信范围定位、当前权限和版本预检完成后、任何 SDK 子操作之前，同步在既有 ledger 中以不含目标的固定请求标记绑定动作、scope/owner、memory_id 与所见版本；首先完成此登记的请求拥有该操作号。入口拒绝已有绑定的不同目标/动作/版本，异步定位后在同一登记处再核，不能在 SDK 提交等待期间由另一目标抢占。这个共同命令绑定同时覆盖 reclassify 和原 change 动作，是两种真实交错反例所需的最小范围；不迁移既有 SDK 子步骤或 batch/child 操作键。删除后旧标记 closed 仍只用于核身份，已提交 purge 的补账继续由原回执与当前权限决定；不新增正文副本、新账本或锁。SDK 已写而 ledger 失败保留明确部分结果，原操作重启补账，后继修改或删除不能被迟到补账覆盖或复活。

允许路径为 contracts 正式管理类型/change/历史 DTO 及现 action/HTTP 调用版本，horizontal/memory 的 classification/service/facts/shapes/history/operations 等当前职责、现设置页及词典、对应 README 和定向测试；公共快照、资源清单与本 spec 由统筹维护。SDK 包、锁文件、偏好矩阵和原件/取消实现不在本片。先用真实 Node/SQLite/HTTP 验六类、旧未分类、期限三态、CAS/原操作重试/补账重启/当前授权及六类往返，再实操非空设置页的修改、过滤、历史和失败恢复。构建/浏览器排单槽；资源增长另行实测审批，不沿用上一片额度。

#### M2 期限与往返保留

候选自有 expiresAt 只管等待决定截止；Molis 在既有候选记录保存内部 formal_expires_at（null 表示明确无固定期限，缺省表示原意图未知），公开候选投影不暴露它。提议前在既有无正文操作身份中冻结 formal_expires_at 标量，区分缺省、null 和绝对时间；SDK 已保存而候选账失败后的同操作重试不得更换正式期限，不把正文或完整 meta 写入该身份标记。接受/纠正保留原正式期限和 canonical 分类/session/namespace；SDK 继续复核候选期限及同操作已提交补账，不自动续期。

历史恢复沿 revision.snapshot，合并撤销 recreate 保留原授权快照，move 新历史补快照，不扩大跨 ref 历史。仍用 molis.memory 信封，合同 version 及 export/import 动作按合同变更规则升 v2，脱敏后保留分类、会话、namespace、绝对期限和原 basis，不导出原话证据。缺分类、旧 v1、失效会话、已到期的新写明确拒绝；旧包显式采用/缺分类选择及本人续期决定仍为 P0 必做后续，不能用本片宣称完成既有导入/撤销保护。到期 undo 不自动清 TTL 或改长期。

范围 preview/clear/export/import 及内聚投影移入同包 scope-commands，复用单一写门、固定预览和原操作重试；不新建账本、不放宽巨大单元门禁。 同一次项目清空跨 project/character 分段时，任何分段出现 unknown 必须停止后续分段，未派发项逐项记 not-executed；重试仍绑定原预览和原操作，不能扩大范围。真实生产策略、Node 和 SQLite 验证期限、纠正、补账、重启、往返、撤销及拒绝。允许路径为 Memory Service、shapes、classification、operations、scope-commands、Memory 合同和 README、独立 TTL/往返专项；不改 SDK、storage、锁文件、界面或晋升策略。

## 10. 验收标准

原 MEM-01～24 保留编号并按本次决定修订；新增编号从 25 起。P0 指首期，P1/P2 不计入首期完成但仍保留为本 spec 承诺；各项实现与验证进度见 §13；已有局部工程证据不等于该项或 P0 整体验收。实施测试须在测试名或注释引用编号；人工判断另标，不以编号覆盖率代替行为证据。

### 10.1 既有合同与接入

| 编号 | 阶段 | 可观察标准 | 证明方式 |
| --- | --- | --- | --- |
| MEM-01 | P0 | 写前秘密检查覆盖允许的嵌套内容；命中时正文/候选/历史零写入，超深超大拒绝，App 不能去掉硬检查 | 生产入口行为用例 + 真实 Host |
| MEM-02 | P0 | 疑似越权指令不得自动晋升；人工确认保留的合法偏好仍作为 data，不能授予权限或覆盖系统约束 | 候选/写入/Context 联合用例 |
| MEM-03 | P0 | 同合法 key 域 replace 后只一个 active 值；reject 冲突拒绝；幂等重试不重复；并发、取消和故障后不存在新旧值同时有效 | 生产接口交错执行 + Host 故障/恢复 |
| MEM-04 | P0 | pause/disable/resume/restore 符合状态、到期和 key 约束；用户后续编辑不能被自动撤销覆盖 | 状态/并发用例 + Molis 管理动线 |
| MEM-05 | P0 | 作用域、namespace/使用方、分类、状态、到期、结构化适用条件和 exclude 生效；自然语言 task 不按全等硬过滤 | 跨作用域/分类及语义改写用例 |
| MEM-06 | P0 | recaller 不得返回外来/伪造正文或越权引用；错误/超时无不可信注入，fallback 仅按显式配置，method 如实 | 槽合同用例 + 真实异步链 |
| MEM-07 | P0 | receiptId 贯穿；命中、选中、最终注入、Context 再裁剪分开记录；无正文或不可见条目泄露 | SDK 事件 + Molis 投影用例 |
| MEM-08 | P0 | page 按分类/状态/来源分页，计数受同一权限；total 若提供须准确，否则明确未知；后台扫描成本有记录 | 有代表性非空数据 + 查询用例 |
| MEM-09 | P0 | 批量删除绑定预览 ref/版本/授权，执行前复核；部分失败返回已完成/剩余，不删预览之后的新条目 | 真实 Host + 删除收据/并发用例 |
| MEM-12 | P0 | 四配方按动作组合执行；默认无自动晋升；缺 extractor/promotion 或撤销能力的启用配置失败；每次自动变更有策略版本和可用撤销 | SDK 组合用例 + Molis 完整动线 |
| MEM-13 | P0 | 场景包 deny/explicit-only/policy-governed、角色 write/recall 禁令在运行期生效；不能借矩阵或预设放宽 | 生产 Run 与候选提交用例 |
| MEM-14 | P0 | Molis 主召回走 SDK，同步消费者全部采用异步合同；无第二条自建注入循环；收益按 §9.2 实测 | 生产调用链 + 成对任务回放 |
| MEM-15 | P0 | 存量状态/类型有明确采用映射；停用条目不复活、未知场景不扩权；设置页显示一致 | 采用用例 + 非空管理动线 |
| MEM-16 | P0 | settleUses 关联最终 receiptId，重复事件不重复记账；重启后“最近参考”仍正确 | Host 持久化/重启用例 |
| MEM-17 | P0 | 设置页按场景、类型、生命周期、状态分页筛选；不一次向前端传全库；分类统计不越权 | 非空设置页实操 + API 用例 |
| MEM-18 | P0 | 删除单条/分类/项目后不再召回或新导出；候选/历史/使用/配对清理完成可对账；故障后恢复不复活 | 真实 Host + 重启/故障/延迟提炼 |
| MEM-20 | P0 | 默认不自动、模型不自批、唯一写口、授权隔离、数据信任级别、删除与预算硬边界不回归 | SDK + Molis 生产入口回归 |
| MEM-21 | P0 | 新提炼统一进持久候选箱，无新增 inbox 路径；候选过期即不能接受/晋升；重试不重复计算独立证据 | 持久候选/重放/到期用例 |
| MEM-22 | P0/P1 | 对应阶段的 Prologue 需求/Contract/槽表/公开类型同步；未做能力明确标记，不用空槽冒充可用 | 文档核对、typecheck/build、干净包公开入口 |
| MEM-23 | P0/P1 | 对应阶段的 Molis memory 文档、调用链、动作合同、必要安全规则及导出说明同步 | 文档/合同检查；形状变化时更新快照 |
| MEM-24 | P0 | off 禁止任务读写和候选决定，仍可管理读取/删除；关闭自动形成不误挡独立的人工保存 | 配方/开关组合用例 |

### 10.2 分类矩阵与质量目标

| 编号 | 阶段 | 可观察标准 | 证明方式 |
| --- | --- | --- | --- |
| MEM-25 | P0 | 两个 App 可声明不同或同名的分类，SDK 不改枚举；多场景使用同一 ref，不复制正文；未授权跨 App 不可见 | 两个消费装配的 SDK 公开入口用例 |
| MEM-26 | P0 | 同类记忆在不同使用方可配置不同读写策略；覆盖只写不自动读、只读不形成、人工写自动读；无匹配默认关闭 | 策略矩阵行为用例 |
| MEM-27 | P0 | 重叠规则按交集/否决/最小上限合并，不可合并冲突装配失败；Run 配置冻结、实时撤权仍生效 | 组合、冲突与 Run 中途变更用例 |
| MEM-28 | P0 | 分类改名不丢条目；改类检查版本/权限/保留期限，不能改 owner 或扩权；批量操作逐条反馈 | 分类管理 API + Molis 动线 |
| MEM-29 | P0 | 短期到期即时退出召回；读取不续期；短期转长期需新决定；读者不能修改共享原件 TTL | 虚拟时钟 + 持久化/授权用例 |
| MEM-30 | P0 | 缺 basis 不默认为 explicit；引用他人/假设/assistant 建议不当本人偏好；repeated 只数独立来源 | 来源核验、形成回放与拒绝用例 |
| MEM-31 | P0 | 无信号零提炼调用，允许空候选；相关已有记忆/候选输入受限；取消/删除后的迟到结果无业务写入 | 真实提炼入口计数 + 交错/取消用例 |
| MEM-32 | P0 | skip 场景零注入（用户 2026-11-12 定，原「零自动检索/注入」放宽，见 §9.2）；明确回忆可读；Coding 与助理不串类；全部 preference 不自动常驻 | 固定任务集 + 最终 Context 检查 |
| MEM-33 | P0 | 包含包装的最终注入不超 token 上限，各分类共享总预算；展开不重复且不越权；估算与实际用量可区分 | TokenCounter/Context + Provider 用量核对 |
| MEM-34 | P0/P1 | 各期已提供的 update/setMeta/restore/import/accept/promote/改类不能绕过与其操作相应的写入、证据、分类和授权门；P0 包括现有 Molis 恢复/导入入口 | 公共入口行为回归 |
| MEM-35 | P0 | 纠错后旧值不再影响后续任务；遗忘后同来源重试不重新学回；用户后来明确重记可成为新授权事件 | 多 Run 顺序、并发及重启用例 |
| MEM-36 | P0 | 自动检查支持 §9.2 计数、成本全口径与固定样本回放；数据保留失败项，不把新策略自己的判断当标签 | 可复现回放与用量核对 |
| MEM-37 | P0 | [人工] 对冻结验证集逐项复核相关性、来源、应召回项及任务质量；全部满足 §9.2 质量门槛，报告差值和不确定性 | 成对结果盲评/人工复核 |
| MEM-38 | P0 | 总 token 成本和最终注入均按 §9.2 优于 B1，时延不超冻结界；冷启动、稳态、后台成本单列 | 真实模型/Host 的代表性任务序列 |
| MEM-39 | P0 | [人工] 用户在 Coding 与助理完成查看、纠正、改类、分类开关、撤销和遗忘后，确认记忆更容易控制、不会反复干扰 | 最终 App 非空场景实操及用户明确验收 |
| MEM-40 | P0/P1 | 旧包不能在新格式上继续写；采用/回退失败不丢有效数据、不恢复已删除记忆；未授权不操作真实 Home | 隔离副本演练 + 版本拒绝用例 |

**2026-11-14 复查补：** §14 的 MEM-45～63 是 P2 范围（`#2039` 补入），当前 `node scripts/check-spec-coverage.mjs` 报 17 条没有测试点名（MEM-45～54、56、57、59～63）；这不属 P0 门，实现这些 P2 项时补验收编号与测试，不要把「P0 的 40 条 0 条无证明」读成整个 spec 都有证明。

### 10.3 长期内容工具分工

以下为 2026-10-27 新确定的动线需求，尚未实施或验证；由后续跨入口接入工作承接，不把文档决定算作 P0/C2 已完成，也不重新安排现有实施任务。

| 编号 | 用户可观察结果 | 证明方式 |
| --- | --- | --- |
| MEM-41 | 执行 AI 能按 §1.3 选择是否保存及对应工具；一次性要求留在会话，偏好/背景、项目规矩和复用方法分别进入正确主人；用户无需先选分类 | 含语义改写与不应保存场景的真实任务回放，核对工具调用和实际持久结果 |
| MEM-42 | 重复要求优先更新已有内容；混合请求可拆分且不跨主人复制权威正文，后续任务读取纠正后的内容，原业务事实仍归原插件 | 多轮保存、纠正及后续消费用例 |

## 10A. 留到 V0 之后的标准

用户 2026-11-12 定：下面五条描述的是本文排在 V0 之后的工作，不算 V0（#2020）的门，编号照旧占着、不复用。MEM-10、MEM-11、MEM-19 是 P1（§9.3：历史正文搬迁、SDK 导出 v2 不作首期前置；用户 11-07 定不搬旧记忆），归 SDK 历史与导出的后续工作；MEM-43、MEM-44 是 §10.3 长期内容工具分工的跨主人完整动线，归 [BL-1075](../backlog/BL-1075.md)，其中 Skill 作者路线归 Skill 线（用户 11-11 定）。已有的局部证据写在 §13 与「收口执行记录」，不据此算这五条完成。

| 编号 | 阶段 | 可观察标准 | 证明方式 |
| --- | --- | --- | --- |
| MEM-10 | P1 | SDK 历史有界、restore 追加版本并重新过门；裁掉的版本明确不可恢复；purge 清理历史和候选 | SDK + 真实 Host 重启/故障 |
| MEM-11 | P1 | v2 导出包含分类/key/meta/state 且脱敏；未知版本拒绝；有界批次提交及跨批恢复符合 §9.1，重放不重复 | 真实 Host 导入/导出与故障用例 |
| MEM-19 | P1 | 历史正文切 SDK 后只有一个写主人，旧版本查看/恢复和删除正确；失败时原件未被提前移除 | 明确授权的数据采用演练 + live |

| 编号 | 用户可观察结果 | 证明方式 |
| --- | --- | --- |
| MEM-43 | 工具选择不绕过候选批准、项目说明确认、Skill 安装启用或当前授权；工具不可用、撤权和失败不偷偷换存储或误报成功 | 公开工具拒绝与部分成功用例，核对各主人无越权写入 |
| MEM-44 | 回执区分已保存、待确认、未保存与部分成功，显示去处、范围并能查看或纠正；纠正归属后无同时生效的重复规则 | 有实际内容的完整动线及后续任务验证 |

## 11. 尚需实测和后续冻结的事项

| 事项 | 当前决定与完成条件 |
| --- | --- |
| 模型效果与节省幅度 | 尚无本方案实测数据；P0-A 冻结基线，P0-B 满足 §9.2 后才能声称提升。 |
| 分类初始字典 | Coding/助理、现有四类型与 habit/project-decision 的语义按本文接入；具体展示文案、保留天数和常驻集合在 Molis 配置短合同中列出，不由 SDK 猜。 |
| 存量范围不清 | 先保留当前合法范围并标待分类；自动晋升/扩展适用范围关闭。数据映射、备份和版本拒绝在实施前按合同流程冻结。 |
| 存储查询和原子性 | 以当前 Host 行为核对，接口名字不算原子/性能证据；只补首期必需窄口，真实规模或故障证据触发后续实现。 |
| 历史与导出采用 | P1 再冻结 SDK 历史保留窗口、数据搬迁和 SDK v2 与 Molis 信封关系；首期不以删除旧功能缩小承诺。 |
| 分类增长 | 未声明值拒绝/待分类；按当前 App 实际需要增加维度；不预造跨 App 本体、通用编排器或动态热加载。 |

工程验证、产品实操、用户验收分别记录在本 spec 的实施记录中。当前合同与旧实现基线已完成，新策略尚无完整工程或产品完成证据。

## 12. 参考与本次修订依据

### 12.1 借鉴的公开做法

以下资料在 2026-10-22 评审时核对；借鉴的是机制，不直接采用对方的默认权限、存储形态或性能数字。

| 来源 | 吸收进本方案 | 不照搬 |
| --- | --- | --- |
| [Claude Code auto memory](https://code.claude.com/docs/en/memory#auto-memory) | 区分用户/反馈/项目/引用信息；短索引与按需读取；只记值得复用的信息，用户可查看修改 | 不把文件目录形态或它的默认自动行为写死进 SDK；分类由消费 App 定义 |
| [Codex stage one](https://github.com/openai/codex/blob/b337fe06b7d8d6e5b42295e04c5e92c2b9c46567/codex-rs/memories/write/templates/memories/stage_one_system.md) | 高信号、允许 no-op、来源约束、重视纠正与可复用经验 | 不将全部最终回复或未采纳建议当事实 |
| [Codex read path](https://github.com/openai/codex/blob/b337fe06b7d8d6e5b42295e04c5e92c2b9c46567/codex-rs/ext/memories/templates/memories/read_path.md) 与 [consolidation](https://github.com/openai/codex/blob/b337fe06b7d8d6e5b42295e04c5e92c2b9c46567/codex-rs/memories/write/templates/memories/consolidation.md) | 简单任务可跳过、渐进读取、可漂移事实便宜时重核、增量维护来源 | 不复制文件级目录系统或另建后台任务平台；删除来源后的派生清理在原删除链执行 |
| [Hindsight retrieval](https://hindsight.vectorize.io/developer/retrieval) 与 [源码文档](https://github.com/vectorize-io/hindsight/blob/517192d3bfef0bd7b3efcdedc7829445a55c3ae9/hindsight-docs/docs/developer/retrieval.md) | 计算预算与输出 token 分开、必要时多路候选融合、按需展开原始证据 | 不强制向量/图/重排；不采用第一条结果可超软上限的行为，SDK 保持硬预算 |
| [Hindsight observations](https://hindsight.vectorize.io/developer/observations)、[retain](https://hindsight.vectorize.io/developer/retain)、[reflect](https://hindsight.vectorize.io/developer/reflect) | 主体、时间和支持证据，区分原始来源与归纳；深度问题才增加推理 | 不把归纳当新独立证据，不默认启动多轮 reflect 或复制第二套 Agent 循环 |

早稿中的其他系统保留为探索背景，不作为首期新增字段、依赖或功能的依据；引入具体能力时再核对对应一手资料。

### 12.2 仓库依据

- [Molis 记忆产品文档](../../docs/horizontal/memory.md)、[MemoryService](../../horizontal/memory/src/service.ts)、[Prologue 适配器](../../horizontal/agent-host/src/adapters/prologue-memory.ts)、[工作学习入口](../../apps/local-host/src/memory/memory-learning.ts)。
- [Molis 调用链](../../docs/system/CALL-CHAINS.md)、[安全不变量](../../docs/system/SECURITY-INVARIANTS.md)、[合同变更流程](../../docs/system/CONTRACT-CHANGES.md)、[Prologue 采用需求](../archive/prologue-adoption/spec.md)。
- Prologue 仓库的 `packages/sdk/src/memory/`、`context/`、Host storage contract、composition/agent 接线；需求主人仍是该仓库 memory 分册，本 spec 不替代它。

### 12.3 修订记录（2026-10-22）

用户确认采用评审提案并增加记忆矩阵要求。本次新增 App 自定义分类、读写分离矩阵、分类管理与短长期语义；将精准度、任务效果和全口径成本列为首期门槛。保留原有单写口、候选、作用域、用户控制与 SDK 历史方向，调整历史/导出/复杂维护的期次；D7 纳入本次确认的统一候选方向，不再同时写“已定”和“待确认”。

修正缺 basis 默认为 explicit、全类别常驻、字符数代替 token、同步接口接异步槽、跨库事务及旧 SDK 可安全写回的矛盾；移除未验证置信默认值、未实现的时间字段预留和没有消费者的兼容承诺。MEM-01～24 没有重编号；历史/导出标准保留到 P1，新增分类与质量标准为 MEM-25～40。此处是需求与方案变更记录，不是实现完成记录。

## 13. 首期实施记录

2026-10-22 用户授权按 §9.3 推进。Molis 与 Prologue 各从 §9.5 的当前 main 基线建立隔离的 `codex/memory-p0` 工作树；原 checkout 及其他会话的工作不纳入本项。这里只记录已发生的结果，不用任务名代替验收。本次回归与 PR 状态核对至 2026-10-23（UTC+9），本机工程证据与 Linux 集成结果分别记录。

| 任务 / 证据 | 当前事实 | 未完成门 |
| --- | --- | --- |
| C0 合同 | 已完成；Prologue 合同已提交 [PR #62](https://github.com/molis-ai/molis-prologue/pull/62)（`1fa20004`），已合并（merge `8c3f2f77`）。GitHub Quality 因账户付款/消费额度原因未启动（run `39787336328`），不是实现测试失败。两仓合同、矩阵初始值、采用边界、唯一队列和任务依赖已写入并交叉核对；replace 简化为稳定 ref 的版本 CAS，session 沿现役归档/清除语义。统筹复核两仓 diff，Molis 文档门禁零问题，Prologue 本轮 7 份文档相对链接与 diff 检查通过 | C0 只证明合同完成，不作为新 API/实现行为的验证证据；后续工程进度分别见下文 |
| Q0 工具 | 薄回放脚本、独立合成样本和定向测试已进入工作树；调用现役 MemoryService、Agent Host、SDK/Node Host，不另写选取算法。本机 HTTP smoke 验证形成→持久候选→独立来源晋升、实际完整包装、取消部分结果、召回失败、Provider 用量及网络尝试上限 | 最终 4 文件 17 项检查及 Q0 窄类型检查通过，补齐基线全仓检查和失败读取计数；只证明覆盖路径，不代替真实队列触发、产品验收或新方案收益 |
| Q0 构建 | 冻结 Molis 基线在 Node 24.19.0 / pnpm 11.9.0 下完成 build，C0 文档定稿后再次增量构建通过；现有两条 xterm 导出警告保留。一次沙箱内构建因 Swift 模块缓存权限失败，调整执行权限后通过 | 实际回放仍须核验源码/构建记录和 installed SDK 与 vendored 包一致，不以构建通过代替 Q0 结果 |
| SDK 改动前回归 | Prologue `f481d537` 的现有 memory / registry 9 份定向测试通过，覆盖真磁盘持久化、候选补交和模拟模型流；供后续 S1～S3 比较 | 不证明新合同、真实 Provider 效果或跨进程争用；Node 24.19.0 与仓库声明的 24.14.0 不完全相同 |
| S1 问题复现 | 未改动的 SDK 公开 dist 入口、真实 Node 存储上，两个独立进程先观察同一 v1，屏障控制 A 写 v2 后再让 B 提交陈旧编辑；B 覆盖成功，重开正文为 B、版本仍 v2。另证实 setMeta 落盘后领域版本不变 | 证明 Memory 没有保护陈旧领域观察；不是同时争夺底层 CAS 的测试，不据此指称 Host CAS 失效。S1 第一片先修此缺口及 shape/正文同版读取，再接矩阵与 key 替换 |
| Q0 真实校准预算 | 仅合成材料及隔离 Home，沿现有 MiniMax-M3 配置和 Host 凭据入口；首轮最多 8 次网络尝试（重试计入）、每次输出上限 1024 / 总输出上限 8192、每次总 token 上限 8192 / 总上限 65536、请求 UTF-8 正文上限 12000 bytes | 先通过本机 HTTP smoke，再执行有界校准；实际 Provider 用量单列，不把上限或估算当用量，不自动追加批次 |
| Q0 校准结果 | 20 条确定性 B0/B1 观测、8 次 MiniMax-M3 真实请求均已完成，统筹复核报告。旧路径安装任务注入会议偏好，自包含任务注入两条无关记忆；大小写转换两组均答 APPLE，B1 本次 input 比 B0 多 140 token。纠正后实际请求与回答使用上午的新值。报告保留真实请求、回执和 Provider 用量，cache_creation/美元成本 unknown | 仅为合成小批校准，不证明稳定收益、完整形成成本或产品验收；完整 Q0 继续按 §9.5 固定首批执行 |
| Q0 规模基线 | 180 次真实 MemoryService / SDK 读取完成，失败零、模型调用零；统筹独立核对原始报告，测量值和 +5 ms 同机比较界已冻结在 §9.5。B0 全部零 list；B1 每次两次 list、选择 8 条 | 密集命中合成样本；底层扫描量未知，不证明相关性、最终 Context 时延或用户体验。原始本机报告 `/private/tmp/molis-memory-scale-20261022-v1.json` |
| Q0 完整首批 | 已完成并封存，合同/工具/结果已提交 [PR #1020](https://github.com/molis-ai/molis-work/pull/1020)（`5e47ed2bc`）；该独立提交树 build、health、密钥扫描、17 项回归及冻结基线预检均通过，GitHub Verify、安全回归与产品子集通过，已由正常合并队列合入 main（`9935e12e2`）。191 次请求、256 个事件、1 失败、零未跑；所有失败与未知成本保留。统筹独立核对事件/attempt 对账、最终注入/回答和全部形成结果；仓外精简报告的事件观察与原始报告逐字段一致，仓内只保存派生摘要 | Q0 完成表示对照已建立，不表示 B1 质量达标，更不表示 B2/P0 验收通过；小样本、Elm 歧义、时钟与队列触发边界见 §9.5 |
| S1 / M1 第一片 | 已按依赖启动 SDK 领域版本/shape/CAS 与 Molis 有效配置/采用前置门；各自短合同和文件主人固定。分类正文、完整矩阵/分页接入仍依赖后续可用 SDK | 第一片完成也不代表 S1/M1 整项完成；不发布空管理 API 让界面假接入 |
| S1 第一片交付 | 已提交 [Prologue PR #63](https://github.com/molis-ai/molis-prologue/pull/63)（`30c00b62`），依赖 #62，已合并（merge `1a2896de`）。版本条件与持久形状检查、CAS、提交前取消、最后操作重试、候选补交及确定未提交后的条件释放已实现；独立评审发现的输入拒绝、冻结 meta、逻辑删除交错问题已修复。最终 build/API、11 文件 182 项专项、独立工作树完整 quality（679 项稳定回归和 Rust fmt/clippy）通过；干净安装的 SDK 包外入口验证记忆 CAS、候选重启重试与删除后不可召回 | 远端 Quality run `39793364322` 因 GitHub 账户付款/消费额度未启动；用户明确以本地完整验证和无冲突作为私有 Prologue 仓库的合并依据；Molis 尚未消费此 SDK。物理清除、跨多次修改等无确定证据的操作仍保留待对账；分类/矩阵/key、形成/召回不在本片，不算 S1 整项验收 |
| M1 第一片交付与门禁 | [PR #1021](https://github.com/molis-ai/molis-work/pull/1021) 提供新 Home reviewed 配置、完整偏好与 ledger 3 的采用前置门。M1 业务代码保持已测 `d1f40870`；已无冲突同步真实 main `9483928a8`，同步提交 `d0f6a066` 的整树与第五轮冻结 `4ccdf2d95` 完全一致，后续仅补本文记录。该树整体 build、固定 main948 的 health/边界/资源与密钥门通过；本机安装/采用/启动等 7 文件 129 项全部通过、零重试/跳过。文档 head `3a50304ab` 常规 CI 13 成功、1 可选跳过，后续提交按同一正常 CI/合并队列收口；完整回归见第五轮记录 | 本片工程验收与最终合并回执分别记录，GitHub 合并事实见 PR。没有更换 vendored SDK 或写真实 Home；这里只交付配置/ledger 第一片，不是完整新 SDK 采用、最终 App 产品或用户验收。旧 macOS Homebrew Node 受 Seatbelt 动态库限制的失败与改用同版本/同 ABI 独立 Node 的证据保留，未改产品、测试或沙箱 |
| M1 早期回归对照 | [完整回归 39818217447](https://github.com/molis-ai/molis-work/actions/runs/39818217447) 为 5 分片通过、11 失败（18 文件、28 用例），均已在前轮出现，无新增 memory.not_adopted；onboarding 重试恢复。更早 [21 文件失败](https://github.com/molis-ai/molis-work/actions/runs/39811157516) 在旧 main 的 macOS 对照为 17 同失败、1 部分复现、3 未复现。旧合成 `86e360ba8` 的 installed-plugin-host 使用已缓存同版本/同 ABI 独立 Node 后原文件 21/21 通过 | 旧 main 的 macOS 对照不替代 Linux 同 SHA 对照；失败及环境归因保留，后续各轮与独立修复分别记录，不把本片问题归为 Memory P0 整体失败或整体完成 |
| S1 分类授权第二片 | [Prologue PR #64](https://github.com/molis-ai/molis-prologue/pull/64)（`5e89a994`）独立提交，依赖 #63，已合并（merge `1c09d23e`）。App 自定义 taxonomy/matrix、可信 bindMemory、批量当前授权、异步 canonical 读取、生命周期及实际网络派发前复核已实现；旧 assistant 回复自动 inbox 路径移除。独立复现关闭授权等待到期、撤权/删除、候选预占、负 limit、跨条目版本变化、迟到回执降版及已观察清除后旧正文返回。工程门：类型/build/API、679 项稳定回归、最终 15 文件 257 项 memory 专项、干净安装公开 SDK、真实 Node Host 双进程/重启/本机 HTTP、Rust fmt/clippy 通过 | 按用户授权以本地验证、评审和无冲突合并；main 同期 #60 模型重试改动已在干净工作树补验 4 文件 52 项通过。未改变 Molis vendored SDK。本片未包含的业务 key、分类分页/批处理已由后续 #65/#66 交付；完整统计、形成、token 预算与最终使用回执仍待后续片，不能据本片宣称首期完成或更省 token |
| S1 业务 key 第三片 | [Prologue PR #65](https://github.com/molis-ai/molis-prologue/pull/65) 已合并（merge `7fc38f15`，head `0fc7c36c`）。App 声明单值域和 append/reject/replace 许可，同 key 条件替换保持 canonical ref；当前授权、旧版本 CAS、重试与删除不复活沿唯一写门。候选决定先冻结候选及目标引用，避免排队或回执等待期间换目标。基础 83 文件 954 项及 Rust 29 项通过；最后引用修复补验候选/key 39 项、类型/build/API/ratchet/干净包通过 | shape 5 的旧 writer 拒写已验证；Molis vendored SDK 尚未采用。该工程片不等于完整 MEM-04，条目 disabled/恢复及消费 App 连线仍欠；未写真实 Home |
| S1 管理分页独立片 | [Prologue PR #66](https://github.com/molis-ai/molis-prologue/pull/66) 已合并（merge `34ef9124`，head `37ebe93d`），依赖 #65。提供分类 page、固定 preview 和 mutateBatch；Node/Tauri opaque 游标跨同存储重启，逐项授权/CAS/取消/未知提交可观察，报告真实扫描与正文读取成本。集成 86 文件 997 项通过；最后引用补丁补验管理/候选/key 63 项及类型/build/API/ratchet/干净包；Rust fmt/clippy 和真实 Host 35 项通过 | 工程验证通过。目录仍全量枚举；exact total 只在一次无 cursor 查询穷尽时提供，跨页仍 unknown。Molis 管理 UI、完整分类统计/停用/恢复/遗忘、历史 restore/undo、S2/S3 与最终用户验收未完成；不标 S1/P0 整体验收 |
| M1 回归阻塞独立修复 | [Molis PR #1031](https://github.com/molis-ai/molis-work/pull/1031) 修复七处旧夹具，7 文件 47 项及常规 CI 通过，已合并（`c7514375`）。[PR #1032](https://github.com/molis-ai/molis-work/pull/1032) 已合并（`f71ea713`），修复 Home stage 重复及停用后静态补位复活；内部 stage ID 仅传给页面，原 board HTTP 合同和路由快照保持，最终 3 文件 9 项通过。[PR #1033](https://github.com/molis-ai/molis-work/pull/1033) 已合并（`301427aa`），恢复任务板实际子任务名称，真实浏览器 10 项及常规 CI 通过 | 独立工程检查不代替整批集成；#1021 尚未合并，首期范围与验收未缩减 |
| M1 回归阻塞后续切片 | [#1034](https://github.com/molis-ai/molis-work/pull/1034) 已合并（`4635c972`），区分浏览器 HTTP 状态与领域错误码，保留拒绝错误码绕行的检查，21 项通过；[#1037](https://github.com/molis-ai/molis-work/pull/1037) 已合并（`5754657a`；head `acfa5023`），恢复 Cognia 已声明目录预览入口，实际 UI、来源版本与授权拒绝等 9 文件 66 项及常规 CI 通过；[#1038](https://github.com/molis-ai/molis-work/pull/1038) 已合并（`89286b1a`），修复隐藏刷新误判手机布局并保留窄板手动折叠，最终 attention/visibility 4/4；[#1039](https://github.com/molis-ai/molis-work/pull/1039) 已合并（`f05e7522`），修复窄屏长项目名完成卡与日期文字重叠，最终中文全层与 completion 4/4 通过，先前直接布局 10 项及截图/字形几何证据保留。各片构建与必要门禁通过，资源预算按实测下降收紧 | Cognia 重输同路径仍可能创建另一来源，未借本片扩展来源身份策略；各片合并不代表 #1021 完整回归通过，外部模型质量和用户验收未完成 |
| M1 交互与菜单独立片 | [#1036](https://github.com/molis-ai/molis-work/pull/1036) 验收 head `064881a8`：在拖选、planning 与 landing 归因修正后补齐 Feed disclosure 动画中的几何可达等待，原业务断言保持，本机 4 文件 8 项通过；landing 在第二轮 Linux 首次通过，hover 原动作/等待/断言未改，仅追加诊断。[#1035](https://github.com/molis-ai/molis-work/pull/1035) 验收 head `290b2cb7`，基于 main `5754657a` 的构建、health、边界、资源及既定菜单/性能回归通过；details 菜单可中断 transition 覆盖 8 个 host × 3 个关闭阶段、普通 disclosure 与 reduced/still。完整菜单动效职责移入已有 motion.ts，迁移前后生成 CSS 逐字节一致。与纯 main575 的零容差视觉对照为 65/66 图逐像素相同；唯一 4px 在右侧时间线图标边缘，最大通道差 2，未发现非预期可见布局/文字变化。22 份样式差异仅为关闭的 bar 导航菜单 transform 方向、origin 与新变量 | 两片精确 head 的常规 CI 均为 13 成功、1 可选跳过；第三轮中 Feed/landing/context-pick/planning/hover 与 menu/has-anchors 均首次通过，已由正常队列合并：#1036 为 `a16104c0`、#1035 为 `c9c4ca5b`。视觉比较保留 exit 1 和 4px 未归因残差，不称零差异或噪声；报告 `/private/tmp/molis-menu-visual-compare-20261023/report.html`。动态关闭由专项回归验证，静态截图不替代动效验收 |
| M1 首轮集成验证 | `integration/memory-p0-20261023` 从 #1021 隔离建立，合入 #1031～#1039 修复及同期 main #1030（`f9245e71e`）；共享资产按实际合成构建重算。合成 head `e6fb6cd98` 的构建、门禁与重叠路径 5 文件 30 项通过，[完整回归 39831773713](https://github.com/molis-ai/molis-work/actions/runs/39831773713) 最终 13 分片通过、3 失败；原 18 个失败文件中 16 个首轮通过，code-scale、hover-actions 与新增 menu-exit-motion 重试仍失败，无 memory.not_adopted。landing、hidden-surfaces-quiet、resident-management-actions 重试恢复；旧 head `86e360ba8` 的 run `39830589103` 已被替换取消，不计通过 | 此轮失败保留为历史证据，不用后续本机修复覆盖；#1021 等待整批回归收口，不将 draft、局部通过或进入队列写成合并完成 |
| M1 第二轮集成验证 | [完整回归 39844820392](https://github.com/molis-ai/molis-work/actions/runs/39844820392) 的 head `5473742c500508a558f222725e3e1ffa1b4d9827` 已完成且结论 failure：16 分片中 12 通过、4 失败；1290 个文件最终 1286 通过。6 个首次失败文件中 code-diff-scale、pages-clipboard 在 retry 1 恢复，hover-actions、menu-exit-motion、feed-capture、code-scale 在 retry 1 仍失败；landing 与 keyboard-groups 首次通过。16 份完整日志均核对同一 head，记忆采用错误扫描零命中；原 Linux 工作流排除的 27 个 macOS 文件不计通过。最终汇总 `/private/tmp/molis-memory-p0-round2-final-20261023.json` 已由统筹复核 | #1021 仍不合并；零记忆采用错误不证明 Memory P0 完成。两个重试恢复项的首次性能/选区失败原因仍未收口。最新 Feed、菜单、代码布局与触屏候选均不在此 run，必须用后续相同组合的 Linux 结果验证，不以本机通过替代 |
| M1 第三轮集成验证 | [完整回归 39854168195](https://github.com/molis-ai/molis-work/actions/runs/39854168195) 冻结 head `e758fb244a2d3bf9541516659dc335cfdac83226`；整合上述最新候选后，本机整体构建、health、boundary、资源、密钥门及 11 文件 32 项通过。Linux 已终态 failure：16 分片中 13 成功、3 失败；1292 文件中 1289 最终通过，仍按原工作流排除 27 个 macOS 文件。5 个首轮失败中 work-placement-journeys、assistant-typed-questions 重试恢复；code-layout、workflows-touch-tools、model-first-setup 重试仍失败。16 份日志核对同一 head，未发现记忆采用错误；原 code-scale 5 项、incremental 3 项、diff-scale 1 项及交互/菜单专项首次通过。汇总 `/private/tmp/molis-memory-p0-round3-final-20261023.json` 已由统筹复核 | #1021 保持未合并。布局、触控滚动及模型请求计数仍阻断；首次失败及重试记录分别保留，不能用零记忆采用错误宣称 P0 完成。首期产品实操、成对 B2 质量/成本及用户验收仍未完成 |
| M1 焦点观察范围独立片 | [#1043](https://github.com/molis-ai/molis-work/pull/1043) 已测 draft head `2c9daa208` 原依赖 #1035 的 `290b2cb7`；父 PR 合并后已重定向 main，已推送 `be73eeaa4` 同步实际 main `c9c4ca5b`，生产、原 keyboard 专项与资产文件相对已测 head 均零差异，最终 PR 仅 5 文件；childList 父节点焦点检查限于所属组，新增子树与属性变化仍更新后代组。真实正文增删反例原版各读无关组 2 次、修复后均为 0；原相关 11 文件 97 项证据保留。同步最终父提交后的构建、health、assets、keyboard-groups 3 项与资源门禁 171 项通过。工作台 JS 为 1182906→1182945 bytes，按已批准的一次性许可登记精确基数/上限。第二、三轮 Linux 的 keyboard-groups 3/3 均首次通过 | 已由正常队列合并为 `467abbd32bbb0db34a21c4635b95c5f717ec5185`，精确 head 常规 CI `39859976616` 和队列 CI `39862676704` 均通过；仅关闭已证实的无关全页焦点检查。第二轮 code-scale 的 23 帧、最长 124.8 ms 超原 50 ms 门仍保留，不能将本片写成代码块性能全部修复；第三轮相关专项首次通过，同步真实主线后的 health/资产/密钥门通过，常规 CI 为 13 成功、1 可选跳过 |
| M1 代码布局与触屏独立片 | [#1044](https://github.com/molis-ai/molis-work/pull/1044) 已由正常队列合并（head `86e79abb7`，merge `3ab2080e9`）：代码按约 8 KB 且不拆物理行的块限制布局范围，长物理行保持同一显示行并按 16 KB 分帧着色；保留 pre/code 原行框与字体，原文、token/选区和前缀节点保持，Diff 预算不变。旧构建两种几何反例失败，修复后本机及第四轮 Linux 的 scale/incremental/layout 共 12 项均首次通过，原 50 ms 门保留。最终 build/health/assets/boundary 及常规 CI、队列 CI 通过；coding.js 增加 2210 bytes 按批准的一次性精确上限登记。[#1045](https://github.com/molis-ai/molis-work/pull/1045) 的样式将 Workflows 工具默认设为可见，仅 fine+hover 隐藏，桌面 hover/键盘 focus 揭示与 dragging 隐藏保持；CSS 为 1614380→1614339 bytes。原 hover 2 项、触屏 3 项及相关契约在本机通过 | #1045 已由正常队列合并为 `9483928a8`；第四轮旧合成触控失败保留，修正及第五轮结果见下一行。第三轮布局失败值 17014/17900 与已修复的 pre/code 行框问题保留。4 倍 CPU 限速原型最长 62.6 ms，不宣称各档均达标；真实触屏/笔设备手感、原生 WebView 与用户验收仍为 UNVERIFIED |
| M1 触控测试输入修复 | #1045 最新 head `0854dd77e` 同步实际 main `467abbd32` 后只再改触控测试及 README；Chrome 155.0.8059.39 的 Aura 合成手势直接发送给 Window delegate，绕过设置 may_cause_scrolling 的识别路径，Blink 因而压住 touchmove。第四轮诊断符合此机制：指针移动但没有 touchmove/scroll，scrollLeft 22→22。改用原生 CDP touchStart/move/end 经过识别器，保留实际 95px/120px每秒指轨与 60ms 点击；手势结束立即读原滚动断言，不增加结束后的等待或重试。事件诊断在分发完成后读取 defaultPrevented；不改产品。Mac 实际 Workflows 新旧输入均能滚动、点击并持久化；最终原 hover 2 项及 touch 3 项零重试通过，独立评审无 P1/P2 | 第五轮 Linux 原生触控 3 项与原 hover 2 项均首次通过，无 retry；常规 CI 13 成功、1 可选跳过，队列 CI `39869856298` 通过，已实际合并为 `9483928a86345981068298295fca4e83e7feb490`。原即时滚动、页面位置、焦点、DOM/Store 顺序断言不变；没有放宽性能、工作流、重试或隔离名单 |
| M1 模型夹具独立片 | [#1046](https://github.com/molis-ai/molis-work/pull/1046) 已由正常队列合入 main（head `01609b5b2`，merge `45b97200c`）；仅改 4 个测试文件。后台资料整理按完整默认指令、单条 user 文本与完整资料 JSON 识别，返回有效资料卡并与前台连接计数分离；引文、tool、额外消息、尾随说明仍计数。新增真实 HTTP 正反例与 401，正例读取公开生产默认指令；model-first-setup 经公开导入触发后台整理并等待目标卡 ready，原两次连接检查及 rename 断言保留。本机 build/health/密钥及完整 11 文件 73 项通过，第四轮 Linux 同一 11 文件 73 项全部首次通过；常规 CI 13 成功、1 可选跳过，队列 CI 通过，独立评审无 P1/P2 | 本片已交付，不代表整轮通过。确定性归因中旧夹具将连接 2 次与后台整理 18 次误计为 20，但第三轮 Linux 的 19 次没有逐请求日志，不声称全部归因。完全相同 payload 无法辨来源；这里只是夹具协议形状分派，不是认证机制 |
| M1 第四轮集成验证 | 冻结 `95355d2c0d59b16085d836941e4924f4282a09d1`；整体 build、health、资源、boundary、密钥及 6 文件 20 项通过，无重试/跳过。资源实测 26 项 7620447 B；[完整 Linux 回归 39862775962](https://github.com/molis-ai/molis-work/actions/runs/39862775962) 已终态 failure：16 分片中 15 成功、1 失败，1293 个选中文件均有结果、1292 个文件最终状态通过。3 个首次失败中 composer-steady 与 context-card-in-work 重试恢复，workflows-touch-tools 重试仍失败；16 份日志均核对准确 head，记忆采用错误零命中。#1044 的 12 项与 #1046 的 73 项全部首次通过，memory-adoption 9 项、guard 3 项首次通过；最终报告 `/private/tmp/molis-memory-p0-round4-final-20261023.json` 已由统筹复核 | #1021 仍不合并。文件通过不等于全部用例执行：5 个 live/平台条件文件全部跳过，plugin-sandbox-network 为 6/7、desktop-tui 为 34/35；另有 27 个 macOS 文件由原工作流整文件排除。两项重试恢复仍未归因，触控输入修正版尚不在本轮；不把零采用错误或局部通过写成 P0 完成 |
| M1 第五轮集成验证 | [完整 Linux 回归 39867911702](https://github.com/molis-ai/molis-work/actions/runs/39867911702) 已终态 success：冻结 `4ccdf2d951219b3e82f6564b2a83babc9ee0134b`，16/16 分片与汇总通过，1293 个选中文件均有结果、最终文件状态全部通过；work-placement-journeys 和 plugin-tab-groups 首次失败后按原 retry 1 恢复，零最终失败。原触控/hover、代码布局/增量/50ms 性能、完整模型夹具 11 文件 73 项及 memory-adoption/guard 均首次通过。16 份完整日志核对准确 head，记忆采用错误零命中；最终报告 `/private/tmp/molis-memory-p0-round5-final-20261023.json` 已由统筹复核。#1045 已由正常队列合入 `9483928a8`；#1021 无冲突同步该实际 main，已提交整树与本轮冻结树完全一致，后续仅更新本文记录；最终本地整体 build、health/资源/边界与独立评审通过 | 本轮满足 M1 第一片完整工程回归门，按正常 CI/合并队列交付，实际合并回执见 PR。两项重试分别为标题焦点对象 undefined 与中键后台页签等待超时，原因尚未完全确定；保留失败与恢复原日志，不追加重试、不改阈值或隔离名单。5 个全跳过文件、plugin-sandbox-network 6/7、desktop-tui 34/35及 27 个 macOS 整文件排除单列，不能记为全部用例实跑；首期新 SDK、质量/成本与产品/用户验收未完成 |
| M1 最终组合本机安装补验 | 同一冻结 `4ccdf2d95` 使用已缓存独立 Node v24.19.0 / ABI137 / arm64（仅系统动态库），7 文件 129/129、零失败/取消/跳过/重试：原六文件当前为 108 项（onboarding 从 23 增至 24），另含 installed-plugin-host 21 项；覆盖安装、版本/配置采用、启动拒绝、重启与插件宿主实际进程。统筹核对完整日志及环境，工作树干净、未重新构建或修改测试/沙箱；日志 `/private/tmp/molis-memory-p0-round5-m1-installed-final-20261023-tests.log` | 证明此组合的本机工程范围；不代表全部 macOS 测试、最终 App 产品实操或用户验收。未访问真实 Home 或 Keychain；旧 Homebrew Node 的 Seatbelt 动态库问题保留原归因，不据此放宽沙箱 |
| M1 第一片合并回执 | #1021 已于 2026-10-23 09:00:34 JST 经正常队列合入 main，merge `b87cf34d3b4c240c2ed364eeda88852a28944739`。PR head `12b68a084` 常规 CI `39872281131` 为 13 成功、1 可选跳过；队列 CI `39874816425` 为 10 成功、3 按既有配置跳过，零失败。入队主线另含 #1047/#1025，组合基线 `d14a49565`；对实际队列提交重新 build、资产门及 Git/Pages/Memory 六文件 32/32 首次通过，统筹复核主线与已测组合零差异 | 全量回归仍对应冻结 `4ccdf2d95`；新增主线组合由专项和队列验证，不将其外推成又跑一遍 fullsuite。M1 第一片工程交付完成，真实 Home 与产品/用户验收未进行 |
| S1 停用与恢复独立片 | [Prologue PR #67](https://github.com/molis-ai/molis-prologue/pull/67) 已合并（head `43e75819`，merge `8f67623a`，两者 tree 一致）。独立 disabled 与显式 resume、暂停/停用互斥、编辑/改类/key 替换保持停用、任务读取拒绝、管理批处理和删除原因清除已实现；持久 shape 6。完整 quality 通过（679 项稳定回归、干净安装真实 Node/本机 HTTP、Rust fmt/clippy），Memory 专项 15 文件 219 项通过；实际旧 shape 5 SDK 对新库 hydrate/update/重试/purge 拒绝，0 Host commits，新 SDK 重启仍保留停用并可显式恢复 | 工程验证通过，独立 diff 评审无已确认 P1/P2；无 GitHub 人工 approval 不写成人审通过。Molis 尚未接入，未证明最终 App 或更省 token。旧导出 v1 不宣称完整分类/状态 round-trip；现有消费 App 历史/撤销/导入导出仍须保留 |
| S1/S2 候选自有期限独立片 | [Prologue PR #68](https://github.com/molis-ai/molis-prologue/pull/68) 已合并（head `c71de58c`，merge `6d0232e0`，两者 tree 一致）。候选 accept/settleInto 不能借替换 meta 延长自身期限；当前权限先于到期披露；正式新写入最后提交前再查候选期限。已确定正式提交、仅关联回执待补的同操作重试可对账，仍查当前权限/Session/删除与版本；普通写入没有期限绕行。新增稳定码 `MEMORY_CANDIDATE_EXPIRED`。原始到期反例 8 项失败后转绿，最终候选专项 48 项、全部 Memory 16 文件 245 项与完整 quality/干净安装真实 Node/本机 HTTP、Rust fmt/clippy 通过 | 工程验证通过；本片 policy promotion 仅生产 core 门的定向验证，公开 Runtime 尚未装配晋升，不能宣称 S2 形成闭环完成。写前硬秘密门、来源遗忘屏障、Molis 历史和 SDK 采用继续推进 |
| Molis 自动批准门 v2 | [PR #1054](https://github.com/molis-ai/molis-work/pull/1054) 已经正常队列合入 main `2d48e572e116b9c38356e20d422418a23021e157`。只有符合既有重复证据与开关的 preference/convention 可自动批准，experience/fact 保留候选；旧规则版本不重写，人工接受与历史/撤销保留。PR head `f8c2cfc7014eda99528e5880dd5f7c7f8a1bd257` 全部 CI 成功（1 个既有可选跳过），含此前失败后修复的 Product subset。主线相对已测 head 仅增加先行合入的 spec 记录 | 工程交付完成；四预设、SDK 分类采用与真实模型收益尚未完成，无人工 approval 不冒充人审或用户验收 |
| Molis 已撤回补充的当前读取独立片 | [PR #1056](https://github.com/molis-ai/molis-work/pull/1056) 完成 §9.4 MEM-WITHDRAWN-01/02。真实 AssistantService → SDK 发送/撤回反例先证明已撤回文本仍被保存为 said、也进入完成学习；仅在 `typedWords` 过滤 SDK 已记录的 withdrawn 后转绿。原基线 8ff0e9f 的 build、9 文件 119 项通过；合入 #1054 主线后保留两份相邻 spec 合同，组合 `0b8dbeb83dda92f8b95387fdb2d4857a05669a23` 再 build 通过，助理/撤回/学习/MemoryService/维护共 11 文件 149 项、零重试/跳过通过，含页面代写的真实 Chrome 回归 | 已由正常队列合入 main `c3213d1fca19b4708e04dcfd61e3e33a28e2cb1d`，head `74edd759` 的 13 项 CI 成功、1 个可选跳过，含 Product/security；主线三条交付路径与 head 一致，统筹重跑 build 与 11 文件 149 项通过。工程交付完成；不改变 Coding 来源策略，不追溯撤销已写入记忆，不解决已排队学习快照或遗忘重放。模型响应为脚本替身，不代表 S2/M2、真实 Provider 效果或产品/用户验收完成 |
| S1 写前内容门独立片 | [Prologue PR #69](https://github.com/molis-ai/molis-prologue/pull/69) 已合并，merge `634cee2de5c50caf0a638dba83bfdaabc7a9d020` 与已测 head tree 一致。正式、候选、导入和管理输入复用 workspace 硬敏感名单；拒绝访问器且不执行，编码持久输入按原正文检查。完整 quality 和全部 Memory 17 文件 273 项通过 | 工程验证通过；不替代来源真实性、语义质量或 Molis ledger 写前检查。真实 Home 未操作 |
| S3-A 有界召回独立片 | [Prologue PR #70](https://github.com/molis-ai/molis-prologue/pull/70) 已合并，merge `adf1cbbc74b68d09813aebc8c5df2a753ade3fca` 与已测 head tree 一致。单次多 scope 召回共享扫描/候选/载荷上限与 deadline，范围许可先于读取、成本默认脱敏、失败和迟到结果不返回部分正文。完整 quality 和 Memory/工作台 20 文件 373 项通过 | 工程验证通过。Node 目录仍全量枚举，不把 record-slot 上限说成物理枚举硬上限；异步自定义 recaller 与组合配方尚未交付 |
| S3-B 最终包装预算与派发回执 | [Prologue PR #71](https://github.com/molis-ai/molis-prologue/pull/71) 已合并，merge `cc138457b741c132451dc29c7808a339ccb8c8ca` 与已测 head `00c733287f80473bc6ed4b85973b19608b3f34eb` tree 一致。结构化关联贯穿原文/摘录/摘要及最终消息；App/分类/Run 预算共同取小；按 prepared handle 固定计数，发送前重读当前授权/期限/版本。本地完整 quality（679 项稳定检查、干净安装和 Rust）及 30 文件 468 项专项通过；追加干净安装包公开入口经真实 Node/本机 HTTP 证明包装超额零注入、足额时实际发送与回执计数一致 | 工程验证通过；云端 job 未启动，失败注解确认为账单阻塞，按已批准的本地门禁合并。回执区分准备、未派发、派发或未知、观察到响应，不称模型采用。resident/task/expand、Molis 接入、B2 真实收益及产品/用户验收仍未完成 |
| S2 可信来源候选首片 | [Prologue PR #72](https://github.com/molis-ai/molis-prologue/pull/72) 已合并，merge `d9425073c23e4cc3865dbda90e29623bf8798aa7` 与已测 head `f8aa5a9900c9d95ad2f59999d31604be905dfba8` tree 一致。App 提供可信来源 Port，候选按操作身份持久创建，保存去正文的事件/版本/主体；新正式提交前复核来源、当前权限与期限，已确定提交的原操作允许补关联。shape3 在唯一 decode 核对原创建引用，来源删改不能降成人工候选。完整 quality 679 项及 Memory 22 文件 340 项通过，干净包真实 Host 创建/重启/接受/抑制重放通过；实际 shape2 旧包五条候选入口拒绝新格式、目标写入零 | 工程验证通过；已占用但正式结果未确定的决定仍需对账，不能直接 purge；extractor、正式记忆全链撤销、Molis 可信来源适配及完整遗忘闭环保持后续 P0，未操作真实 Home |
| S3-C1 精确引用 | [Prologue #73](https://github.com/molis-ai/molis-prologue/pull/73) 已合 main `59cda085`。references 无需 hydrate，指定顺序/去重/版本、空集合零读取、resident 不可枚举；完整 quality 679 项及相关 32 文件 510 项、干净安装真实 Node 重启通过 | 工程验证通过；引用不是授权，不代表 App 已采用 |
| S3-C3 自定义异步召回 | [Prologue #74](https://github.com/molis-ai/molis-prologue/pull/74) 已合 main `58931a5bede0d1d661b5777cb73a769fcd1558ed`，与已测 head `2b2877b02ae5dc43bd8874da71411885f703eee7` tree 一致。recaller 经受控分页/精确 reader，只收当前获准候选；共同预算/关闭 reader/算法隔离/结果核验。完整 quality 679 项及相关 26 文件 408 项、干净包真实 Host 通过 | 工程验证通过；插件未报模型成本保留 unknown，不等于 B2 收益 |
| S2 待定决定对账 | [Prologue #75](https://github.com/molis-ai/molis-prologue/pull/75) 已合 main `c2a0783556b16c4deb3c7b0202b759eb18612df0`，与已测 head `3355c9a5a9936dadd3a209c4143f5fde462da3c2` tree 一致。同一正式 CAS 封住迟到写，再关闭候选；closed 不等于从未提交，正式当前内容保留。完整 quality 679 项、相关 28 文件 457 项及干净包重启/清除通过；实际旧 shape6/3 包的写入和 hydrate 拒绝新 shape7/4、目标写入零 | 工程验证通过；失联报 needs-reconcile，同操作恢复；不冒充完整来源遗忘 |
| S3-C2a 开场组合 | [Prologue #76](https://github.com/molis-ai/molis-prologue/pull/76) 已合 main `d75250719a84fdeaf3df92821a20fa5be06552b1`，与已测 head `5ce1deabaefa2eb81b0ab7e6784332f416000ca8` tree 一致。resident/task 保留各自授权模式、共用条数/字符及完整包装 token 上限，skip 零自动读取。完整 quality 679 项、相关 31 文件 453 项，安装包经真实 Node/HTTP 核对实际请求和回执通过 | 工程验证通过；运行中 expand 继续 C2b，Molis 仍未采用。#74～76 云端未启动均逐次核对账单失败注解，依已批准本地门禁合并，无人工 approval 不宣称人审通过 |
| S3-C2b 运行中按需展开 | [Prologue #78](https://github.com/molis-ai/molis-prologue/pull/78) 已合 main `b266fddf04498827717a437d75e70b6a906384c6`，与已测 head `ab46fd714` 整树一致。当前 Run 的明确引用经当前权限和期限进入下一模型边界，累计预算不退款，取消/迟到不能写入结束 Run。完整 quality（67 文件 679 项）、Memory 30 文件 468 项及干净安装真实 Node/本机 HTTP 通过 | 工程验证通过；CI `39898056853` 的零 step 失败注解确认为账单限制，依已授权本地门禁合并。默认沙箱首轮超时根因未定，保留日志，不归为基线故障；Molis 尚未接入，不代表 B2 收益或用户验收 |
| S2 有信号候选提炼 | [Prologue #79](https://github.com/molis-ai/molis-prologue/pull/79) 已合 main `883b835428333e875a6dd5efa0799d81adccf0a1`，与已测 head `de29eaa1` 整树一致。App 固定目标槽位/归属/分类，来源主人重读原始证据，extractor 只返回槽位、草稿和证据片段；无形成信号零提炼，同固定槽和完整输入可重放。完整 quality 679 项、Memory 31 文件 493 项及干净包真实 Node 候选形成/重启/来源撤回通过 | 工程验证通过；云端 `39899179961` 零 step 账单失败已核对，合并前无冲突或未解决评审线程，无人工 approval 不称人审通过。整个批次不保证原子性；learningContext、真实模型质量、策略晋升和 Molis 生产接线仍未完成 |
| S1 显式离线采用 | [Prologue #80](https://github.com/molis-ai/molis-prologue/pull/80) 已合 main `14d044ebc72232cd0044bc4bf61ee6ce9d5e9306`，与已测 head `1d517c5e` 整树一致。旧正式/候选引用、版本、期限和完成关联保留，整 App 分页核验独立授权。完整 quality 679 项、全部 Memory 30 文件481项、采用相关104项及真实旧753d生成13条后采用/重启通过；getter零执行/零写反例已修复 | 工程验证通过；CI `39901874012` 零step实际注解为账单限制，按授权本地门禁合并，无冲突/未解决评审线程。旧未决 reservation、paused+tombstoned 仍阻断，任意旧SDK绕过App仍可降写；不声称所有旧Home自动采用成功 |
| S3 Run 适用性事实 | [Prologue #81](https://github.com/molis-ai/molis-prologue/pull/81) 已合 main `c0898c49c58365737221eba27adf805a0aa7d584`，整树与制包 head `69529458` 一致。可信 plugins/objectKinds/goals 随 Run 冻结，子任务只在父/子读取权限求交内继承，模型查询不能改事实。facts树完整 quality 679项通过；整合#80后build/types/API/ratchet/公开面及facts/access/adoption57项通过 | 工程验证通过；CI `39902993865` 零step账单注解已核对，无冲突/未解决评审线程。重启证据是持久start回执与幂等读取，不等于恢复正在执行的Run；Molis接线和产品验收继续 |
| S1 append 有界地址 | [Prologue #82](https://github.com/molis-ai/molis-prologue/pull/82) 已合 main `a792cd91f1b81ded9fa76cdada41a09dfd9c7cf7`，与已测 head `a982dcc9` 整树一致。保留合法旧短地址，仅超长操作身份使用摘要；完整 owner 与原输入仍校验，未增 schema。完整 quality 679 项、45 项最终专项及真实旧新包保留 ref/version、43 字符角色 owner 保存/重启通过 | 工程验证通过；CI `39904135726` 零 step 账单注解已核对，无冲突/未解决评审线程。Molis 新包由此干净 head 生成，集成验收继续 |
| Molis 助理学习可信原件 | [Molis #1060](https://github.com/molis-ai/molis-work/pull/1060) 已经正常队列合入 `a0b34d5966926b4214168f09b757ea9185024e77`，与已测 head `9364af6d` 整树一致。队列保存工作/会话/Run/input 引用，提炼前及SDK写前重读当前原件；撤回、关闭、取消、归档和项目删除时拒绝学习，同队列身份不变成独立新证据。build、19 文件 225 项与统筹定向 49 项通过；PR CI `39896366370` 为13成功/1可选跳过（含Product/security），队列 `39898117945` 为10成功/3既有跳过 | 工程交付完成；脚本模型与隔离Home证明覆盖链路，不代表真实模型语义收益。Coding 来源、SDK SourcePort/新形成入口和遗忘重放闭环继续推进 |
| 采用支持边界确认 | 2026-10-23 用户明确采用 §8.3 的受支持旧 App 入口保护；[Prologue #83](https://github.com/molis-ai/molis-prologue/pull/83) 已合 main `58a968aea0b340e92fac15391b606760a3fc5796`，与已测 head `42c0b15b` 整树一致。纯合同修改的文档链接与 diff 检查通过，底层代码沿 #82 完整 quality；CI `39906517544` 实际注解仍为账单阻塞。真实旧 Molis `c886c603` 的 Home/Web/MCP/延迟绑定四入口在隔离 ledger4 样本均报 `storage.schema_version_mismatch`，SDK sentinel 字节不变、无新增文件、推理不可用、零网络；延迟绑定零 Memory handler | 仅证明受支持旧入口保护，手置 ledger4 样本不充当新采用完整链证据；753d 直接旧 SDK 绕过仍可能降写，明确不受支持且禁止。真实 Home 未操作，Molis 本片 ledger4/新包完整采用回归继续 |
| S1 采用公开入口定名 | [Prologue #84](https://github.com/molis-ai/molis-prologue/pull/84) 已合 main `1e6b4d3ce8807ba9c8310ccdd7fb37e81375fc1a`，整树与最终 head `bc32dcb0` 一致。显式离线入口统一为 `adoptStorage`，无别名或语义变化；完整 quality 679 项、采用专项 104 项、真实旧 SDK 13 条采用/重启通过。最终文档提交链接检查 370 项通过，CI `39908836158` 实际零 step 注解为账单阻塞 | 工程验证通过；Molis 接入包由干净代码 head `c8c7b4da` 构建，最终 head 仅追加包外根文档一句。不是发布、真实 Home 采用或最终产品验收 |
| S2 版本化策略晋升 | [Prologue #85](https://github.com/molis-ai/molis-prologue/pull/85) 已合 main `4a98649555a1ea69891af6339035367d9781a7f0`，整树与已测 head `86451b0c` 一致。新晋升必须经可信来源、版本化 decide、正式 CAS 前实际撤销准备及提交后匹配历史回执；记录失败明确 pending，同操作重启只补账，后继人工版本不被覆盖。22 项公开 Node 专项、Memory/Registry 552 项、完整 quality 679 项及干净安装通过 | SDK 工程验证通过，统筹独立检查生产 diff/真实故障测试；CI `39912492009` 的实际注解为账单未启动，无未解评审线程或冲突，无人工 approval 不宣称人审通过。Molis 真实 ledger/assisted 仍待接入，不代表模型收益或用户验收 |
| S2 晋升回调错误收口 | [Prologue #86](https://github.com/molis-ai/molis-prologue/pull/86) 已合 main `4299d70405ef28dcf54bf34a952d7cf4161caf03`，整树与已测 head `d58332cd` 一致。App decide/prepare 同步与异步抛错统一转安全 `MEMORY_NOT_ACCEPTED`，真实取消与正式提交后待补账仍分开。新增 8 种真实 Runtime/Node 反例先红后绿，最终专项 30 项、完整 quality 679 项、干净安装与 Rust 通过 | 统筹独立核对 diff、日志及合并树；CI `39914546383`/job `120285013941` 的实际注解确认为账单未启动，无冲突及待处理评审。Molis 已换入对应干净包，App 接线与最终全量验收继续，不外推为用户验收 |
| S1 未分类正式读取 | [Prologue #87](https://github.com/molis-ai/molis-prologue/pull/87) 已合 main `29346ca8de64a8b5935ab740834538262fa807ab`，整树与已测 head `1fb84f3f` 一致。缺省关闭，App 显式授权 task/explicit；不补分类或保留策略、不开放 resident。131 相关专项、73 最终专项及完整 quality 679 项/干净安装/Rust 通过；真实旧 753d 包采用重开保留全部字段，读取零写 | 统筹独审差异及日志，云端 job `120291201849` 的实际注解确认为账单未启动；无冲突、无待处理评审。Molis 已接入干净包和生产 opt-in：采用后任务读取原反例先红后绿，真实 Node/SQLite 7 文件 55 项通过；实际旧 App 采用/历史/偏好/旧入口拒绝/重启探针再过，源副本与备份不变、零网络。分类导入/续期和最终 App 仍待完成 |
| M2 严格采用本地演练 | 本地 WIP 的全量 build 通过；使用真实旧 Molis `c886c603` 在隔离 Home 保存并编辑记忆到 version2、保留历史与关闭 task_recall 的选择，停机复制后由公开 `adoptMemoryHome` 完成 SDK 采用及 ledger3→4。新版管理读取、历史与偏好相同，新写入重启后保留；随后旧 Home/Web/MCP/延迟绑定全部拒绝，SDK 文件未变，源 Home 与备份均未变，模型关闭且探针未观察到 fetch 调用。真实 Node 桥6项、SQLite维护12项、ledger采用4项通过 | 仅证明该非空隔离采用路径；未操作真实 Home，直接旧 SDK 绕过不受支持。公开投影与 HTTP 取消已修复；换入 #84 包后整体 build、9 文件 51 项采用/CAS/Run/当前权限专项通过。真实旧 App 完整采用演练再次通过；UI 4 文件 44 项、期限往返 13 项、真实 Action 10 项通过，资源唯一 +3,093 B 经用户批准并计量通过。自动晋升的旧用例仍红；旧 worker 自报 explicit 的用例已按既定 Host 本人入口合同改为拒绝，并保留本人显式读取断言；形成接线、完整安装/全量回归、最终 App 与 B2 待完成。跨范围清空 unknown 停止后续派发的真实 SDK 丢回执反例先红后绿，CAS 13 项通过；包清单已同步新 SDK 路径。旧 v1/缺分类导入、缺快照撤销和旧候选缺正式期限的采用仍待 P0 补齐。已提交并推送 `6bbacc107`，建立 [Draft PR #1064](https://github.com/molis-ai/molis-work/pull/1064)，不可合并，不代表完整首期验收 |
| M2 采用完成故障恢复 | 对 `6bbacc107` 的采用源码与 SDK `b6f06de6…`，真实旧 App 非空副本经真实维护桥完成 SDK 转换后，注入一次 SQLite 偏好快照冲突；ledger 完成拒绝，仍为 3/adopting，新旧普通 App 均拒绝。新维护 Runtime 重读确认 SDK 当前格式；只撤销注入偏好，不回滚 SDK，默认公开采用重试返回 adopted=0/current=1、完成 ledger4。原引用/version2/历史/偏好保留，新写两次重启保留，源 Home/备份字节未变 | 真实 Node/SQLite 故障注入工程证据；仅覆盖该单条个人记忆组合恢复，不代表 TTL/候选/全部旧 Home、最终产品或用户验收。探针无模型调用，未观察到 global fetch |
| M1 四预设 | [Molis #1059](https://github.com/molis-ai/molis-work/pull/1059) 保持 Draft，head `c886c603bd2678bcabaf5128dd8879e0d7a08607`。build、83 文件 1066 项与本地门禁通过；首轮 catalog fixture 写死 v1 导致 Security invariants 失败，修正为 prefs 声明 v2 后定向 35 项通过，新 CI `39892584084` 13 项成功、1 可选跳过，含 Product/security | 工程配置片已验证；旧 ledger3 App 会忽略新字段，必须随 M2 严格采用一起交付，不能先独立合入发布 |
| M2 最新主干组合 | 已整合 main `0a714d688`（含 #1060 可信来源队列和 Coding 后台跟随），整体 build 通过。8 文件组合中 6 文件全绿：管理动作 11、命令上下文 2、CAS 13、Coding 跟随 8、回执 3、Run 上下文 1；学习 18/20，通过新增来源重读/撤回/重试用例，2 项自动晋升仍拒绝；助理 3/18，可信 facade 夹具、形成和使用回执接线待修 | 工程集成检查，保留全部失败断言，非基线豁免；PR #1064 仍 Draft，不可合并。未运行最终完整安装/全量回归，不宣称最终 App 或用户验收 |
| M2 真实使用投影与当前管理 | 本地已将真实 Run Context 回执交给现 ledger：返回、未派发、未知派发与确认响应分开，保留原 Run/call/条目版本及轮次时间。重读原 Run 可补记录，不重发模型；关闭等待在途回执，遗忘身份不会复活。真实 Node/HTTP/SQLite 回执、故障补账、关闭恢复通过；当前权限及来源绑定 14 项、插件 namespace 直接保存 5 项通过 | 本片作为独立后端 checkpoint `12a9da0ef` 推入 Draft #1064；后续浏览器引用展示与资源精简见下方独立记录。最终组合待验。助理真实回归现在 15/18，剩余 2 项晋升及 1 项同 Run 停用后旧 Context 拒绝；后者已证明无第二次 HTTP、无旧内容再发，按独立 SDK 修复继续，不删失败断言。来源桥不等于完整形成链 |
| S3 同 Run 失效投影 | [Prologue #88](https://github.com/molis-ai/molis-prologue/pull/88) 已合 main `8c9c5460d0d24ef449c7fc01b262c52206a0b801`，与已测 head `89bded90` 整树一致。工具停用/编辑/删除后，Memory 当前许可复核通过才移除对应 SDK 消息，混源摘要整块移除，不退款、不替换新正文；撤权、取消和最终发送 fence 保持拒绝。五个真实 Node/HTTP 反例先红后绿，最终 14 文件 167 项、完整 quality 679 项、干净安装真实工具与 Rust 通过 | 统筹独审代码、专项和最终日志；CI `39920942748`/job `120305734903` 实际注解为账单未启动，无冲突或待处理评审，按既定私仓本地门禁合并。Molis 已推送 SDK 接入 `3464c64a0`，整体构建通过，真实助理回归由 15/18 变为 16/18，同 Run 停用后的继续路径通过；剩余两项仍为自动晋升未接。非空真实用户产品和用户验收未完成 |
| M2 未知旧事实 | `83b2cf373` 独立提交；缺依据/批准/时间明确 null，旧未知证据与引用、历史、撤销、导出导入往返保持，未知时间无新近加分且不能推定 90 天未使用。新形成输入仍严格；memory.list 与服务 descriptor 升 v2，其他本 PR 新 v2 结果同步快照 | 新反例先红后绿 5/5，连同 retention/actions 29/29；职责收束后 5/5 再过，窄 strict tsc 与 health against main 通过。upkeep 3/6 的三项仍因策略晋升未接失败，未放宽断言；整体验收未完成 |
| M2 Coding 原件桥 | `cfc0ccf39` 独立提交；受保护 HTTP 的初始原文、Host 首收时间与稳定 id 存入既有加密 Session attempt，重试及同 Session 继续共享原件引用；跨 Session、不同正文同 id、无 Host 证明和派生输入不能成为本人来源。真实 HTTP/Node/重启与客户端实际脚本专项 7/7，零重试；整体 build 后最终 Coding 单包复验通过 | 只证明原件桥，不代表 SDK 形成与产品闭环。客户端必要 +738 B 经用户独立批准，实测 374,973 B；workbench 实测 1,189,770 B 已低于批准上限并收紧。资源门禁按现 merge-base 通过；最终 head 全量/真实模型/用户验收待完成 |
| M2 引用状态展示 | `31bbbff08` 已推送 Draft #1064，包含已提供/送达未确认/旧内容隐藏/记录未保存及空引用清除。初始化依赖顺序修正后，真实 Work/HTTP/Chrome 渲染合同和脚本/i18n 4 文件 18 项通过，零重试；保留先前初始化失败日志。合并 main `91c24d8f5` 后整体构建通过，最后 UI 单包构建通过 | DTO 替换只证明展示，派发事实另由 SDK 回归证明。原 +3,093 B 与主干独立 +76 B 合并后限额为 1,189,670 B；用户已单独批准本片 +105 B，现上限 1,189,775 B。此授权只覆盖本片，随后整合资源仍须重新计量。最终整合构建、全量和产品验收待完成 |
| S2 原件接受时间与子代理作者 | [Prologue #89](https://github.com/molis-ai/molis-prologue/pull/89) 已合 main `0c9ffb1546e201fec96cc8fd6a1c77d3cd4403ed`，与干净 head `c85dcd33` 整树一致。可选 `acceptedAtMs` 保留首次接受时间，跨 Run 搬运/取消/裁剪/重启不改原件时间，无法证明的旧记录保持未知；模型对子代理 steer 明确 peer。真实 Node/HTTP、SIGKILL 与重开专项 10 文件 102 项、完整 quality 679 项、干净安装及 Rust 检查通过 | 统筹独审代码和证据；云端 run `39925819456`/job `120321799485` 实际注解为账单未启动，无冲突及待处理评审，按用户已授权的私仓规则合并。尚待 Molis 包集成与来源读取口接线；不是完整形成或产品验收 |
| M2 助理原件桥 | 受保护发送入口独立标记本人原文、Host 时间与 request id；无可信证明、页面、重问和委托输入不补作本人。首个真实 remember 工具在展示轮次建立前即能读取 Runtime 原件，同 Session 自动接续及重启保留原引用和时间。单包 build、严格源码/测试类型检查与 diff-check 通过；最终四文件 39/43，originals 2/2、connector continuation 3/3、learning 18/20、assistant-memory 16/18 | 最初四个仅用展示伪 Run 的夹具已改为真实 Node/本地 HTTP 原件，未增加生产 fallback 或降低断言；四个剩余失败均为原有策略晋升未接。最后学习引用去重仍待 SourcePort 完整链验证；最终整合/全量及用户验收未完成 |
| S2 有界补充定位 | [Prologue #90](https://github.com/molis-ai/molis-prologue/pull/90) 已合 main `1986fec70`，与干净 head `5cd21c84` 整树一致。`Session.locateInput` 只读现有有界输入账，返回排队、撤回或确切 Run；不扫描历史、不建第二索引。完整 quality 684 项、输入时间专项 10 项、新真实 Node/HTTP 5 项及干净安装通过；Molis SDK 采用提交 `e3089409b` | 统筹独审 diff 与日志；云端 `39930918729` 的实际零 step 注解为账单限制，按既定私仓门禁合并。未知/裁剪记录仍未知，不等于完整形成验收 |
| M2 主干整合与晋升桥 | 已整合 Molis main `a259350ac`，SDK 来源 `5cd21c84` 包含主干采用的 `2c7feba5`；离线冻结安装与整体 build 通过。AgentHost 将来源与晋升 DTO 接入同一 SDK，并让 App prepare/record 复用原调用撤权检查；真实 Node 晋升 10/10、Coding 原件及安装/消费者权限 8/8 通过。四份 CI 基线/调用身份夹具修正已独立提交 `cf026aa3c` | 当前仅工程验证；Context 挂起已定位为旧夹具声明晋升策略却缺实例，初始化错误后测试未关 HTTP。接入真实 Service 并补失败清理后，最终 Context/重启/拒派发 1 项、输入回执 6 项与撤回 2 项均通过；保留失败日志，未放宽断言。其余产品形成/维护与最终全量尚未完成；Draft #1064 继续不可合并 |
| M2 资源整合复测 | main 的工作台独立 +138 B 与 Coding 独立 +510 B 已合入；保持用户原批准净增，整体构建实测 workbench 1,189,908 B、Coding 375,483 B。资源门禁与 health 对实际 merge-base `a259350ac` 通过，未新增额度 | 仅证明资源门禁；不是性能、主观体验或最终 App 验收 |
| S1 过期记忆管理与接入 | [Prologue #91](https://github.com/molis-ai/molis-prologue/pull/91) 已合 main `8b5f18c8`，与已测干净 head `37c8886e` 整树一致。过期正式记忆可按当前管理权限、保留策略和 CAS 暂停/停用；恢复、读取及清空/延长期限仍拒绝。完整 quality 684 项、相关 218 项、干净安装/Rust 通过，7 条新增反例先红后绿；实际云端 run `39935833527` 零 step 注解为账单限制。Molis 独立采用提交 `edc3124f2`，离线安装的 770 个 dist 文件与包一致，整体 build 通过 | SDK 工程交付已完成；Molis 集成 5 文件 39 项通过，Service 23、学习 21、产品晋升 9 项通过。维护已越过原过期拒绝，但仍有操作身份冲突；采用仍有存储键错误，均继续诊断。晋升取消窗口的独立评审回归及 Coding 停止收尾继续修复；不代表完整产品或用户验收 |
| M2 来源与可取消的晋升桥 | `1681269b6` 已提交并推送。App prepare/record 在异步授权后再次核当前调用与取消信号；两个晚到回调反例先红后绿，真实 SDK 晋升最终 12/12。Context/输入回执/撤回 9/9、实际晋升配方的采用 7/7；包括新文件的 health 对 main `a259350ac` 通过 | App SourcePort 装配及规则 v3 仍在集成；通过不代表 SDK form、完整 App 或用户验收。四份管理夹具改接真实 Service 晋升实例后 34/34，原权限、期限与副作用断言保留 |
| M2 Coding 停止持久收尾 | `2424c3641` 已提交并推送。停止意图提交后沿既有 detach 使已接受 Run 自行完成终态落盘，修复 stop 调用结束后收尾触发 `actions.expired`。真实 executor 3/3 与 effects 13/13；关闭重开后仍为 stopped，未读补充仍 queued，持久化失败列表为空 | 只证明停止及已有权限反例；pause/resume 未据此宣称验证，不代表完整 Coding 产品验收 |
| M2 来源晋升与维护首片 | `cf54c58f8` 已推送；两份独立本人原件经规则 v3 才晋升，准备/记账沿 SDK 回调和现 ledger，遗忘抑制历史来源并集。维护不同语义步骤使用稳定短子操作，合并不冒充遗忘、不清原来源候选；维护来源错误的两个真实反例先红后绿。整体 build、6 文件 87 项及 health 对 main 通过 | Service 23、learning 21、promotion 9、upkeep 9、SourcePort 7、Assistant 18。维护提交后账失败的补账边界与 Coding personal 来源跨项目边界另行收束；SDK form、完整产品和用户验收仍待完成 |
| S2 候选正式地址 | [Prologue #92](https://github.com/molis-ai/molis-prologue/pull/92) 已合 main `cb0ceaa5`，与已测干净 head `cdbb4913` 整树一致。复用已有有界 append 地址选择，合法旧地址保持，完整 owner 和候选操作键仍验证；不放宽 Host 128 字符限制。新 8 例、相关 111 项、完整 quality 684 项及干净包/Rust 通过，实际旧包恢复不重复正式写 | 实际 run `39939444106`/job `120366987584` 零 step 原注解为付款/额度限制；统筹独审、无冲突与待处理评审后按私仓授权合并。Molis 接入提交 `4deeb0cf1`，离线冻结安装、770 个 dist 文件比对和整体 build 通过；原采用失败已通过 11/11，不代表完整 P0 |
| M2 当前来源生产装配 | `bcf6cbae0` 接入 App SourcePort、助理 canonical 原件、当前安装/偏好/工作状态与遗忘检查。Coding 非本人调用即使目标为 personal 也核当前 Session 项目和安装；两个真实 SDK 跨项目/跨安装反例先红后绿，不把来源安装存在当作读取授权。SDK #92 整合 7 文件 74 项全部通过 | Coding 原件 8、SourcePort 9、Assistant 18、upkeep 9、SDK采用 7、晋升桥 12、App采用 11；health/资源门禁对 main `a259350ac` 通过并收紧本地快查。混合附材原文、SDK form、维护提交后补账及最终完整工程/产品/B2/用户验收仍待完成 |
| S2 混合补充原件 | [Prologue #93](https://github.com/molis-ai/molis-prologue/pull/93) 已合 main `cbf7d7a4`，统筹核合并树与已测 `98d4ae69` 一致。完整 quality 684 项、输入专项 19 项含新 6 例和真实 SIGKILL、干净安装通过；统筹另在新临时存储重跑安装包 HTTP/队列/carry/重启/导出导入。实际旧 #92 包六入口零提交拒绝，旧恢复先取消一个独立 Pending，InputBook/Run 原件字节不变 | 云端 run `39943206634`/job `120379426438` 零步骤，原注解确认付款/额度限制，按私仓授权合并。Molis 包接入已提交 `211ea65a5`，离线冻结安装与 770 个 dist 文件比对通过；App 混合输入绑定、形成接线与完整回归未完成，不把 SDK 保存能力当产品来源已接通 |
| S2 固定形成意图 | [Prologue #94](https://github.com/molis-ai/molis-prologue/pull/94) 已合 main `d94a99fb`，与已测干净 `f4bbbd88` 整树一致。固定 replacement/ref/version、task 补缺或相同、候选建议依据与正式依据分离，shape5 核创建身份；23 新项、193 相关及 quality684/干净包/Rust 通过。统筹在新临时目录安装准确包并独立重跑公开消费者通过；旧 #93 实包五个相关入口零提交拒绝且磁盘不变 | run `39945923745`/job `120388442870` 实际付款/额度注解且零步骤，按私仓授权合并。Molis 已离线装入并核770 dist，形成实际接线/真实模型收益/用户验收仍待完成 |
| M2 维护补账与撤销 | SDK93 整体 build 通过，维护与当前授权两文件 36/36、无重试。真实故障验证 SDK 已停用/合并而账失败后重开补唯一变更；每 actor 一项在途，满时零新写；撤销按原 changeId 创建回执收口，保留被删项来源身份，后继编辑不覆盖、遗忘不学回。统筹独审发现的无容量限制和依赖同文去重两处缺口均有红绿反例 | 本片为工程验证，完整全量和最终产品/用户验收未完成；无精确安全旧快照的合并明确未执行，旧数据恢复入口仍按后续 P0 处理 |

| M2 混合补充生产接线 | Coding 与助理受保护输入绑定本次实际安装/Action/send.key；助理自执行及转 Coding 都保留组合前原话，SDK 队列/carry/Run/重启保持同一原件与首收时间。SourcePort 按精确输入回执读取 raw，材料/选区和业务自报 person 不能当本人证据。SDK94 下真实 HTTP 混合用例 4/4、输入 Action 15/15、严格类型通过；SDK93 下其余 42 项相关回归通过 | Coding 客户端原件/同 key 重试 7 项与首次 sender 1 项通过；同模块等价复用省回新增开销后，实际资源 375,462 B，对当前基线净增 717 B，低于已批 738 B；预算和一次性上限均收紧 21 B。公开 send v3/control v8 与快照同步。工程验证，不代表最终 App 实操、B2 收益或用户验收 |
| S2 / M2 统一形成接线 | App 自动学习改走 SDK form→持久候选→本人接受或既有 v3 晋升，保留当前 kind 许可、固定替换目标/版本、候选期限、完整原件与独立证据。派发前重核 context 权限/版本；默认 Coding 两类 72 槽及明确许可四类 144 槽、大 meta 容量、取消/撤权/局部提交后补账和原操作重启均有定向回归。SDK94 整体 build 通过；Service 四文件 72/72、Host/Adapter 七文件 94/94、预设 7/7 通过，API 快照、健康和资源门禁保持 | 真实本机 HTTP 同场景保留 30 正式、20 待审、144 槽，采用短别名后请求由 35952 降至 11981 字符（约 -66.7%）；本地 schema 不在 HTTP 中，未计入节省。仅工程证据；尚未据此宣称实际 token、模型质量收益或最终 App/用户验收。旧待审的后续管理、分类 UI 与 B2 成本质量另行完成 |
| I0 包来源门禁修复 | Molis `755f9dfd2` 的 CI run `39941681549` 中 Gates 的来源回归仍断言旧 retry-waiting 包。将当前包断言更新为已合 #93 的确切 head/merge，保留全部摘要、无补丁和历史来源校验，未改门禁脚本；本地 78/78 通过 | 修复尚待新提交的正常 CI；历史 patch-history 仍记录其实际核验的 #60 main，不伪称它已重新逐项核验最新头 |
| I0 错误合同与召回回执回归 | 冻结全套暴露原文件导入的错误码清单遗漏和裸异常分支；在原主干 `a259350ac` 实际同样复现 15/17。保持原 HTTP 400 及文案，将文件检查直接映射现有 `original_not_offered`，补完整错误清单后 17/17，原文件导入 14/14。Agent/MCP 的旧断言依 §9.4 改核精确 returned 回执，返回数据不虚称模型使用；使用回执 2/2、Agent 2/2、MCP 1/1、scope 清空 3/3 通过 | SDK94 整体 build 通过。scope 用例两边采用同一排序比较准确身份和逐项完成结果，未改生产清空。全套仍进行中、其它失败仍待收束；仅本片工程证据，不称完整回归或产品验收通过 |
| I0 项目删除回执修复 | Catalog 将持久 deletion_id/project_id 直接交给现 owner 清理口，去掉错误的本人 actor 筛选与额外 Catalog 查询依赖。SDK94 整体 build、项目删除进程 13/13、真实 SDK scope 清理 2/2通过；当前删除权限与并发拒绝专项通过；非空项目以 MCP 类 actor 删除，在无 Catalog 查询口但已持有 Runtime 的 Host 完成，重建同项目身份后旧记忆为空、个人记忆仍在 | 并发清理调用不借用另一次删除的权限；无回执且项目缺失、错项目回执拒绝，同回执重试不清后加条目。工程验证，不代表最终 App 产品实操或全套通过 |
| I0 冻结整合回归终态 | Molis `755f9dfd2`/SDK #92 的独立工作树整体 build 后，使用同版本独立 Node 完成 1374 文件全量：1354 通过、20 失败，耗时 105.1 分钟；原动态库受 Seatbelt 拦截轮次保留，未改产品沙箱。来源门禁唯一旧包名断言已由 SDK94 的 78/78 覆盖；其余形成、原件、删除与错误合同按上列独立修复复验 | 原主干 `a259350ac` 同三个浏览器文件均复现：中文浮层遍历 73 次不足原门槛、主题测试依赖系统初始主题、PPT 对话框遍历未到达；保留失败并继续定位，不因基线失败豁免。该轮不是最新 SDK94/head 的全量通过，最终 full-suite 仍须完成 |
| I0 主干整合 | 合入 main `df7a3bdba`，五处冲突保留两侧安全约束和测试清单；离线安装、整体 build、边界与资源检查通过。相关九文件最终均通过；新 Coding 富文本用例缺少当前 Host 必需成果库/过程项，补现公开真实端口后 2/2，原渲染和安全断言保留 | 合并提交 `9e2192712`；健康门禁对新 main 通过，资源额度未增。最新已推前一 head 的 workflow/check-runs 均为空，不能称 CI 通过；仍保持 Draft，等待正常 CI 和最终全套 |
| I0 最新主干与结构收束 | 本地合并 main `d7077301f` 为 `a2ade1b4a`；保留主干重试倒计时/遮罩和 Memory 实际使用回执。叠加触发的 stream/Assistant 文件规模门通过完整职责搬迁解决，原 API 快照一致；严格类型、整体 build、health、boundary、资源门通过。整合后原件/流/使用记录/翻译五文件通过，搬迁后的流/真实 Node-HTTP Context/使用记录三文件 32/32，助理记忆与错误模型 22/22。主题环境两行修复已独立提交 `3ecc7667f`，三个尺寸及另外两项共 5/5 | 资源实测 workbench 1,192,837 B、Coding 375,989 B，相对新 main 净增仍 3,193 B/717 B，未新增额度。浏览器三原文件共 10/13：dialog 4/6（两处 PPT 删除菜单未打开）、Chinese 1/2（73<90），仍阻断最终全量与合并；本轮只以原完整操作链探针定位，不降低门槛。当前 head 尚待推送及正常 CI/评审，不能称可合并或产品验收通过 |
| Q0 现役工具接线 | B0/B2 新入口及报告与冻结 B1 分开；真实 SourcePort/SDK form/晋升、同源重启、可信时间与绑定 facade 计数接通，初始化失败关闭资源。HTTP 完整记忆包装及保守 token 与逐 call Context 引用分别保留，不能证明的逐消息关联明确 unknown；不从 origin/相同 token 猜关联。评审发现 partial 可能误报成功，真实首条已写/次条来源失败反例先红后绿，仅 completed/skipped 可成功，已写项和用量保留 | 主干整合后四个工具文件 22/22（其中本机 HTTP 序列 5/5）、严格类型与整体 build 通过，健康门禁对 main `df7a3bdba` 通过并更新本地快查；历史 corpus/协议/预算/原报告不变。B2 预检拒绝 dirty 工具/生产与 stale 构建、跨树混用和错 SDK；真实付费 B2 尚未运行，不据此宣称 token 或质量收益。新增模型调用为本机脚本替身，付费 0 |
| M3 正式管理首片启动 | `d4172e833` 已记录 §9.4 短合同，独立依赖分支并行实现 SDK page→当前管理范围→现设置页，后端与 UI 文件主人分开；正式分类/状态/到期/未知计数先闭合 | 本地实现中；未提交的 UI 或空 DTO 不计可用。改类、分类读写开关、固定批量、旧格式往返和完整非空旅程仍按 P0 后续依赖完成 |
| I0 来源与撤销夹具同步 | `11d3ae19f` 的安全回归暴露旧 `learnFromWork` 返回值与直接 proposals 夹具。改走现公开提炼器与本机 HTTP，核 completed/learned、实际请求、持久候选及同原件继续/重启不添证据，9/9 通过；三次形成实际仍有三次 HTTP，不虚称零成本。期限往返的原 SDK 种子先经公开同文编辑生成可核验历史，保留全部分类/meta/origin 再验合并、重启及撤销，13/13 通过 | 只改测试，不改生产或断言门槛。当前 CI `39962114977` 必需 Verify 成功，安全 1/2 与产品子集失败；产品子集 427/431，除来源文件外尚有 Coding 历史、配置采用与未知事实三个失败待定位。最新修复尚待提交后的正常 CI；仍保持 Draft，不可合并 |
| Q0 B2 无模型预检 | 冻结生产/工具 `11d3ae19f` 的预检 ready，dirty/stale/provenance 问题均为空，实际安装包匹配 SDK94。现役真实 Service 的显式召回口完成 20 条 B0/B2 确定性观测，模型调用 0；报告 `/private/tmp/molis-memory-b2-preflight-11d3-20261023.json`、`/private/tmp/molis-memory-b2-offline-11d3-20261023.json` | 仅工具与显式读取观测；不是冻结质量验证集，不覆盖新自动任务召回、最终 Agent Context、形成质量或全生命周期成本。selected 不等于 injected，backend 返回数不等于物理扫描量；没有 token/质量收益结论，真实付费 B2 仍待预算确认 |
| I0 产品子集夹具复核 | 三个剩余 CI 失败在本机原样复现。Coding 六条补充改用现本人受保护 envelope 后，模型摘要成功/失败/空结果的原完整引用、顺序及后续请求断言 3/3；采用测试用明确长期约定、两个真实完成 Run 原件与生产 HTTP 提炼器，写入/重启/项目及插件限制 11/11；未知事实经公开同文编辑建立安全历史后，原未知依据/批准/证据往返 5/5 | 只改测试，不修生产或降断言。独立复核未发现来源伪造；额外三文件严格类型检查仍有 7 个既有错误（共享 Coding 夹具联合类型 3、采用的部分/故意无效 prefs 4），不能称该额外检查通过。来源/期限前片已推送 `8f560ed8f`；正常新 CI、最终全量仍待通过 |
| M2 助理停止边界反例 | 独立真实 HTTP→Assistant remember→Node/SQLite 的正常对照保存 1 条；停止交错中公开 stop 已返回 stopped，再放行 screen 后仍写正式记忆、ledger 及可见结果各 1，关闭重开仍保留。新增定向回归按零写断言失败，完整日志 `/private/tmp/molis-memory-review-remember-cancellation-final-20261023.log` | 确认产品 P1，阻断 #1064；按上方短合同接回已有受控 Service/Host 提交检查，尚未修复通过。此前沙箱不允许 localhost 导致 Node 原生退出，不计产品断言证据；授权本机执行后取得本反例 |
| M3 正式管理首片验证 | 独立树本地 `4494b05ec`、整合父 `11d3ae19f` 后为 `0140a2614`；整体 build、health 对父及 main `d7077301f`、边界、API 与 Action 快照通过。真实 Service/HTTP 分页和授权通过；实际非空页面完成 43 条个人记忆跨页、4 条项目记忆、暂停角色、到期/未分类、配对显式加载及两次处理/编辑，正式全量 list 调用 0；六组中英/尺寸/主题和 20/20 CAS/读取失败恢复通过 | 页面夹具最初错误等待重定向 query、把隐藏缓存当当前页及使用不存在的项目助理路由，均按真实入口修正，保留失败日志；仅证明覆盖路径，不代表用户验收或完整 M3。资源实测 workbench 1,196,274 B，相对父 +3,437 B，已做选择器复用等精简，尚未获一次性增长批准，资源门仍失败；其它 26 份资源未变。改类/矩阵/固定批量及最终首期验收仍继续 |
| I0 浏览器输入根因收束 | 原生窗口 756×556 与仿真视口不一致时，视口内指针落不到原生窗口外的插件帧；只调整原生窗口的 ABA 对照复现。另确认 macOS 的 nativeVirtualKeyCode=27 会打开 Chrome 关于页，使工作台进入后台；只移除该平台错误键码后，同一确认框及错误反馈恢复。最小测试修复已提交 `0f553edaf`，原 Chinese 2/2、dialog 6/6 零重试通过；中文实际读取 115 层，原门槛 90 未变，异常与原生弹窗均为零，日志 `/private/tmp/molis-memory-window-keycode-browser-20261023.log` | 不改产品、等待时长、遍历入口或断言。fixture 与 Chinese 严格类型通过；四文件额外类型检查仍有 dialog 原有两处 tuple 类型错误，未隐去。最新主干 `cdb47255d` 的合并预览仅资源脚本和清单两处冲突；尚未完成整合、正常 CI、最终全量与取消修复，#1064 仍不可合并 |
| M2 助理工具取消与当前权限收束 | `d58b5c10a` 后补齐实际 Run adapter 控制透传、可信变更目标绑定与列表返回前权限复核；合并 main `cdb47255d` 为 `28f9f07ec`。整体构建、API/Action 快照、包边界、health 对 main 及资源门通过；真实 HTTP/SDK/Node/SQLite 的 12 个 remember、8 个 forget、3 个 list、22 个既有助理用例及 3 个来源快照窗口，共 48 个唯一场景通过。来源读取前即监听撤回，缓冲事件只与实际采用来源求交；正文与来源均采用最新原件。遗忘同时检查版本、meta、历史、界面和重启；目标撤权零业务变更，无关范围撤权及仅关闭形成不误拒绝。最终来源与 remember 复验日志 `/private/tmp/molis-memory-source-order-final-20261024.log`；独立深度评审未发现这两项的剩余阻塞 | 保留首轮 forget 重启失败：裸 Host 未装配项目目录，改用现 Web Home 入口后原断言全部通过；来源 propose 夹具空 applies 被既有网关拒绝，改为有效原输入后复验，未改生产校验。已采用输入的撤回请求会取消在途写入，但 SDK 回执仍拒绝撤回。上述属于工程证据；最新主干整合、最终全量、正常 CI 与整体产品/用户验收未完成，#1064 仍为 Draft |
| I0 最新主干整合 | 取消修复独立提交 `9f929d645`，随后合并 main `15a46ad56` 为 `42d226b19`。Home 基线冲突保留 Memory ledger 4 与主干 Characters 2；资源清单保留已批准净增，其余随主干收紧。整体 build、health 对新 main、Action 快照及 27 份实际资源门通过（7,814,046 B）；未提高资源额度。四份取消/撤权/来源窗口回归纳入正常产品子集 | 本轮尚待推送及新 head 完整回归、正常 CI/评审；既有专项不替代这些合并条件。分类界面仍在独立依赖分支，真实模型收益与最终用户验收未完成 |
| M2 首轮记忆保存与发送交错 | CI `39983150279` 的 Verify 成功，但安全 1/2 与产品子集共同失败于原 `assistant-original-inputs` 首轮 remember；产品子集 433/434。定向复现确认正常 Send 的临时 paused 被新提交检查误判为用户暂停，Host closed 是断言失败后的清理输出。修复区分内部 input，并复用现 Send token 拦旧工具；发送准备异常不恢复旧 token，迟到 accept 不清真正停止，后台学习在最终同步提交处复核原工作。整合主线 `5248af758` 为 `511793f67`，四处冲突保留两侧功能；整体 build、health 对主线、真实 12 文件 102 项定向验证通过。原 CI 用例未改；真实 source/Host/SQLite 与重启覆盖正常保存、新输入/停止/撤回/撤权的零写边界 | 工程定向通过，尚待修复提交后的正常 CI 与全套。旧 `a6e680e2a` 的 1392 文件完整回归在 612 个文件后中断，进程已退出且无终结摘要，不计全套通过；日志保留。主线资源合并后实测 27 份共 7,815,814 B，workbench/Coding 净增仍为已批准 3,193 B/717 B，未增加额度；#1101 与 #1111 的 +3,437 B/+5,635 B 已分别获批并在各自 PR 登记，不混入本片。最终 App、B2 与用户验收仍未完成 |
| I0 完整回归与删除重试收口 | #1064 `c41646320` 的 1,396 文件全套已结束（109.1 分钟，零重试）：1,392 通过、4 失败，涉及生成插件声明闭包、创作台 HTTPS 夹具与引导页英文批次等待。声明修复已在独立树开始构建，两个浏览器夹具修复已进入隔离集成树。主干 `3f715261f` 的代码冲突已处理，后续 `c68071cdc` 只增加文档，已在隔离集成树合入为 `54f35c4b2`，合并后验证待跑 | 真实 SDK/SQLite 新反例确认：关联候选删除后响应失败、正式记忆被别人改为 v2，重启后原 v1 删除重试错误使用 v2 条件并删除新值；清源投影也未收口。后续真实故障又确认撤销删除在 SDK 已提交、ledger 失败后会误报 undone 并留下 revision/use，移动同阶段则无法补回清理与 moved 回执；旧错误 purge marker 也必须与原确认版本一致才可恢复。另一个真实反例确认：项目 A 的 SDK 删除成功、ledger 清理失败后，同 actor/operation 改从项目 B 重试，会在 SDK 零次授权回调下清掉 A 的 revision/use/change；恢复必须把原目标绑定当前可信 scope，并在最终清账前复核 Action/取消。这些都是合并阻塞，修复须保持当前范围授权、原版本、部分副作用和原操作恢复，不能以全套中的旧用例通过替代。实际集成 build 已通过；恢复与 Action 两文件各剩一项撤权失败（25/26、12/13），确认缺失时不能依靠 SDK 删除副作用触发异步 Action 核权。最小补充合同是复用当前调用的 beforeEffect 窄口，在候选投影清理/来源抑制/最终账本清理前核当前 Action，SQL 仍保留同步 assert_current；缺失仅证明当前不存在，不是原 purge 回执或 SDK delete grant。undo 在使用原 record/holder 前核当前合法范围，SDK 外部删除后，最终清理与 undone 在同一现 ledger 事务提交；事务失败重启仍按原操作收尾，不包跨库事务。原始反例为 `/private/tmp/molis-purge-cas-probe-20261024.mjs` 与同名日志，未使用真实 Home 或模型；修复尚待构建实跑。 |
| S2 / S3 / M2 / M3 / I0 | 按 §9.3 核对可信来源/候选门、异步召回/Context、产品管理与真实 SDK 接入的可并行边界；统筹负责共享装配、包及最终集成 | P0 全部行为、干净包/真实 Host、成对 B2 质量与成本、最终 App 实操及用户验收仍待完成 |
| I0 删除恢复修复复验 | 在集成 `54f35c4b2` 上完成原决定版本固定、候选清理恢复、当前范围核对、Action 异步核权与最终同步断言；undo 的 forget/undone 复用同一 ledger 事务，move 保存并核对真实目标 ID/版本，已创建目标的清理不被形成开关阻挡。第二轮独立深度评审未发现剩余阻塞；整体 build、CAS 29/29、Action 13/13，原四个失败文件 17/17、42/42、3/3、9/9 均零重试通过，health 对 `c68071cdc` 与 boundary 通过。日志 `/private/tmp/molis-memory-ci-integration-verify3-20261024-{build,recovery,prior-failures,health,boundary}.log` | 保留上轮全套 1392/1396、首次恢复 25/26 与 12/13，以及第二次构建回调类型不符的失败日志。复验是修复专项工程证据，不能合成完整全套通过；最新 `e8e79e53` 主干集成、最终 head 全套、正常 CI、产品及用户验收仍待完成。实际资源报告 workbench 1,193,887 B，较新 main 1,190,694 B 仍为既有净增 3,193 B；Coding 376,126 B，既有净增 717 B。资源批准按实测基点重登记，不增加授权额度。 |

交付按可独立验收部分拆 PR：C0/Q0 合同、工具与冻结结果先行；S1 第一片单独交付版本检查、并发写入与恢复；M1 第一片单独交付有效配置采用与启动保护。两仓实现 PR 分别依赖各自 C0/Q0 父 PR，后续分类、形成、召回和界面按 §9.3 依赖继续拆分；父 PR 进入 main 后再合并子 PR，不将 stacked 分支合并视为进入 main。此处持续补充 PR 和最终 head 的验证结果；未操作真实 Home，也未发布。

下一批继续沿现有任务分片：S1 已交付业务 key 与 SDK 分类管理分页，条目级 disabled/恢复已由 #67 交付；跨候选及 Molis 历史的完整遗忘仍须收束；分类计数遵守 MEM-08：能证明完整的查询给 exact，跨页或扫描未完成明确 unknown，不伪造完整统计。S2 首片先闭合可信来源到持久待审候选，S3 接有界召回与最终回执。Molis 采用新 SDK 前必须提高下一严格格式基线：当前 ledger 3 无法阻止同样识别 3 的 M1 旧程序。管理调用复用现有可信执行上下文，后台 Run 复用 Session owner index，缺绑定拒绝；不创建全局 currentCaller。真实生产切换仍依赖 S1～S3 与 M1 完整产物，界面分页/统计不得先用前端切片代替 SDK 查询。


**#1064 CI 产品子集预算收束短合同（2026-10-24，独立片已合并）。** CI run `40020599836`、job `120643857642` 在同一完整清单 436 文件中实际通过 433，失败/超时/跳过均为 0，另 3 文件因非浏览器阶段 15 分钟预算耗尽未执行；这次作业仍判失败，不归为偶发或基线通过。复用现运行器，把完整清单按稳定序号分为两个互斥、合起来完整的 CI 分片，每份独立 runner、仍为 4 并发；每份保持非浏览器 15 分钟、浏览器 8 分钟、单文件 180/240 秒、失败重试一次及未执行即失败。完整清单/隔离规则先校验再分片，过期隔离仍恢复计数；单片报告明确片号，单片通过不等于全清单通过。只改现 CI workflow、product-subset 运行/报告、对应行为测试与现说明；不删清单、不加隔离、不调断言/预算/必需检查、不改产品代码。验收是两片无重漏、各类失败/隔离/取消规则保留、现清单可完整分配、定向运行器回归通过，随后实际 Linux 两片结果都通过。额外 runner 只并行分担既有测试工作及必要安装构建；冻结中的本地全量树保持不变。

实际验证：当前清单 436 文件按两片各 218，`--list` 并集无缺失、交集为空。正式 `run-tests.mjs` 的清单规则 17/17、运行器 17/19 通过；两项失败均为沙箱拒绝 `ps` 读取进程组，保留原日志并以获权的相同正式入口仅复验这两项，2/2、零取消/跳过通过。新增分片、失败/隔离、日期与空片拒绝实际通过，不靠源码扫描替代。最初裸 `node --test` 调用没有正式测试环境，夹具进入浏览器锁等待，已只停止这组本人进程；这次中止不记通过。独立源码审查未发现 P1/P2，所指出 linux-probe 文案误改已纠正。上述为派生分支的初次证据；独立 Linux 终态与全套结果见下。声明闭包独立 PR #1136 已合入 main `15b6566486282aef7fa4543251f6555bcf139510`，不与 Memory 整体验收混同。


统筹补记（2026-10-24，独立于本片尚未执行的恢复测试）：冻结 `53b5efc05` 全套终态为 **1398/1399 文件通过**，耗时 107.7 分钟、exit 1；唯一失败 `plugin-small-ux` 为 14/16，首次 capture 后 expanded=false，两项原因未定。原始日志 `/private/tmp/molis-memory-53b5efc05-fullsuite-20261024.log` 与 `.exit.json` 保留。四个前轮失败文件本轮通过，但不得拼接成全绿。CI 分片独立 [#1149](https://github.com/molis-ai/molis-work/pull/1149)，head `8e483c2b2` / base `27bb3c212`；main 清单 419 项分为 210/209，无重漏（原 #1064 的 436 项为 218/218）；终态如下。本记录不代表普通保存恢复修复已通过验证。

M2 重试收束实测（2026-10-24）：父 `448838622` 导入片完成 build/type/health/boundary/资源/API/Action 检查、19 文件 Memory 回归及公开 SDK/SQLite 重开反例复验，导入 duplicate 重试仍一条。普通保存片在同父新增 34 项 CAS 与 2 项生产 Action 回归；独立深度评审发现并修复既有候选 hold 重试、同操作并发改证据及候选读取后的来源复核三个具体窗口，未放宽门禁。真实 manual 重开探针从两条变为一条，原始失败记录保留。

普通片第一次 19 文件运行为 13/19：四文件因本工作树缺 better-sqlite3 原生 binding 失败；另两文件含新夹具的范围/场景、auto 默认与原 SDK 错误归属错误。依照实际调用链补本机依赖并修夹具后，受影响四文件、CAS 79/79 通过；Action 旧 13 项通过，新两项再以生产 Backend 的 personal→user 映射准备原件，定向 2/2、零跳过通过，保留 SDK 已提交但迟到账本不得写及原操作恢复断言。没有把分次验证写成同一次整批全绿。候选来源屏障走真实 Service Port、公开删除抑制与 SDK/SQLite，不能冒充完整 queued 原 Run 旅程；当前源码工程回归闭合，全套与最终合并门仍按 #1064 记录执行。

普通保存片最终静态门：当前源代码的 typecheck、health（对 main `27bb3c212`，仅收紧 Service 文件/类计数）、boundary、实际资源、API 与 Action 快照检查均通过。没有新增资源额度；工程回归闭合不代表 #1064 全套通过，也不代表最终 App 或用户验收。


CI 独立片最终交付：#1149 已经正常队列合入 main `afaa4fea354003e758f6db031600749881ac0a88`，与本片 head 整树一致。当前 head 的完整 build、类型/健康/边界/资源/secret 及运行器 36/36 通过；正常 CI `40032899399` 的 Linux 两片实际 210/210、209/209，零失败、重试、超时、跳过、未执行和隔离。读取 artifact 后核实际并集 419、交集 0；正常 merge_group `40036593062` 通过。未改预算、断言或 required checks。#1064 合入这个依赖后复用相同运行器，自己的新 CI 仍须单独验证。

灵光失败继续保持未解决：旧基线整文件一次 16/16，冻结 53b5 的原两例一次 1/2；后续确定性 bundle/hover 交错均未重现原症状。无布局读取的稀疏探针最后保留第二完整旅程，三次均通过；首次 capture 当场取得 child trusted click、POST/GET 完成、父子 expanded=true 与公开 Store 新增一条，原生窗口与模拟视口仍不一致。未满足“无 click/无 POST”的尺寸对照条件，未做对照或产品修改，也不将成功重跑当作原失败关闭。证据 `/private/tmp/molis-lingguang-sparse-ultra-wwh6oce_/README.md`；最终共享全套门仍未通过。

后续独立片检查点：Prologue #96 已按私仓既定本地门禁合入 main `d46e76c61d06dbb9bcd6ca6a2f7fcb1b5acc1e11`，clean head `15c38aed`；quality 684 项、Memory 680 项、干净包安装/重开及旧 SDK 拒绝 shape 8 均通过。Molis 续期的本地采用另在独立树，未混进 #1064 当前 SDK。分页 #1101 的本地父集成与 23 文件核心回归通过；实测 workbench `1193918 → 1197355`，沿用户原批准净增 3437 B 登记，其余 26 资源不变。分类纠正 #1111 的新父仅完成本地集成/静态检查，后续构建与浏览器仍待完成；父子未进入 main 不记已交付。

### M2 整包导入的固定输入身份（2026-10-24，本地工程验证通过，待统筹审查集成）

本片落实 MEM-03/20 的同一操作重试：已有逐项 SDK/ledger 回执会固定开始过的子操作，但导入中途失败时，尚未开始的后续条目没有原包约束。目标是本人以同一操作号恢复时，只能继续原范围和原有序有效输入，不能替换、增删或调换后续条目；保持原逐项拒绝、部分结果、duplicate 与 append 的重开恢复，不把整个导入改成原子写入。

复用 `readPackage` 的完整 v2 校验和规范化，在第一次异步派发前取与调用方引用隔离的有效条目及调用身份快照（保留原取消信号）；对象键序不构成差异，条目及语义数组顺序保持。通过现 `MemoryOperations` marker 与同一 ledger 事务绑定可信 scope/owner 及整包摘要，涵盖正文、类别、原出处、规范化来源/依据、期限、适用条件、分类扩展、Session 引用和 namespace。摘要仅是业务重试输入身份，不是流程/源码校验，也不存正文副本或 encoded request。新绑定与已有第 0 子操作检测同事务；没有整包身份但已有第 0 子操作的在途调用拒绝猜测原包，不全表扫描、不把后来提供的包当原件。取消/授权仍沿现写门，原已提交事实不撤销。

允许改动 `horizontal/memory` 的现导入/规范化/操作职责及 README、本 spec、现 `memory-service-cas` 与必要 HTTP 回归；不改 SDK、UI、包锁、资源门、数据库结构或公开动作。硬边界是原输入/操作身份及现权限；Backend/ledger 仍可替换，调用方提供当前 v2 包及操作号，用户在现入口选择文件；没有新增配置或用户决定。旧 v1/缺分类的显式采用属于另一片。

验收先用真实 SDK+SQLite 复现 A 完成、B 写前失败、C 未开始后换 C 能落盘的红例，再证明换包拒绝且 SDK/ledger 零新增；原包重开准确完成一次。相关回归覆盖长度/顺序和嵌套事实变化、等价键序、等待后修改原引用、旧在途缺身份拒绝、同操作并发不同包，以及既有 duplicate/new append、逐项拒绝与部分结果。构建和定向测试只按机器槽排队；当前本地实现已按该合同接入，验证结果另记，不据源码宣称通过。

首轮红例（未修复）：基于同一 `ecec96b98` 且三份相关源码逐字相同的已构建公开包，机器槽内正式 runner 跑外置真实 SDK/SQLite 单例，0/1、exit 1、无取消/跳过。A 完成、B 在 SDK write 前故障、C 无子操作 marker；关闭重开后同操作换 C，raw SDK 实际包含 A、B、新 C（version 1），零新增断言失败。日志 `/private/tmp/molis-memory-import-whole-package-red.log`；永久用例已加入现 CAS 文件，生产源码尚未修改。证据只证明此重试缺口，不涉及最终 App 或用户验收。

统筹核实的独立 CI 补记（保留此前失败）：#1064 head `ecec96b981027709f60fa3e0c7899ca3e38f242f` 的正常 CI `40037655100` 所有适用任务通过。Linux 两片 artifact 各 218/218，失败、flaky、timeout、skipped、not-run、quarantine 均为 0；实际并集 436、交集 0，与 manifest 完全一致。测试合并提交 `93e91802c90c808b37948b32f11377a25b7ff677` 已核 parents 为 `afaa4fea3` + `ecec96b98`；原 15/8 分钟预算不变，非浏览器阶段分别 7.7/7.6 分钟。证据 `/private/tmp/molis-ci1064-ecec-linux-coverage-20261024.json` 与 `/private/tmp/molis-ci1064-ecec-product-subset-{1,2}/report.json`。当前 review/threads 为空不代表最终验收；灵光旧全套 1398/1399 的失败仍未关闭，也不以此 CI 结果替代本片导入修复的验证。

交错反例补记：同一已构建父包的三个真实 SDK/SQLite 用例均红（0/3），分别观察到 await 后改 `applies.task` 真进入 SDK、竞争整包写入替换条目、改 `caller.character.id` 后第二项写入另一合法 owner，日志 `/private/tmp/molis-memory-import-interleaving-red.log`。本地首次完整构建通过；首轮定向 5/6，唯一未闭合为 Character 嵌套身份引用，日志 `/private/tmp/molis-memory-import-identity-targeted.log`。随后复用现分页入口的 signal 分离及 identity 深复制方式修复，不以 SDK 权限拒绝替代原 owner 固定。

本片最终本地证据：最后的 Character 身份修复后，Memory 包真实构建通过；公开 SDK/SQLite 六个定向反例 6/6、零取消/跳过通过，日志 `/private/tmp/molis-memory-import-identity-owner-targeted.log`。此前完整 build 通过，最终两行身份修复以受影响包重建及整树无 emit 类型检查覆盖，不表述为最终源码再次完整 build。README 必跑 18 文件加 CAS/期限往返/分类三文件的首轮为 17/21，CAS 85/85、新导入六例及原逐项拒绝/duplicate/append/取消/恢复均通过；另外四文件因本树缺 `better-sqlite3@12.8.0` native binding 而失败（HTTP 项目初始化随之返回 500），原日志 `/private/tmp/molis-memory-import-identity-regression.log` 保留。补齐同版本、同 Node 24 ABI 的本机已构建依赖后，只重跑四个环境失败文件，23/23、零失败/重试/取消/跳过通过，日志 `/private/tmp/molis-memory-import-identity-environment-recheck.log`；不将分批结果改写成一次完整批次通过。

最终 `tsc --noEmit`、health（对当前父 `ecec96b98` 的 merge-base）、boundary、diff 检查通过，日志分别 `/private/tmp/molis-memory-import-identity-{types,health,boundary}.log`。生产改动仅在现 shapes/operations/scope-commands 三文件，现 README/spec/CAS 同步；未改 SDK、锁文件、UI、表结构、公开 API 或资源额度。无最终 App/浏览器实操、无全量、未发布；上述只支持本片工程验证，统筹深审与父集成另行处理。

统筹集成补记（2026-10-24）：独立深度评审核对 `94a126d6f` 的六文件差异、SQLite 事务、完整输入/caller 隔离及删除后的原操作屏障，未发现确定 P1/P2；本次评审未另跑测试。该片已快进接入 #1064 候选，并无冲突合入 main `abc052bcb` 的调度器变更，形成 `e6f870615`。实际合并结果完整 build、12 个 Memory/调度器集成文件（含 CAS 85/85）、根类型、health 对当前 main、boundary、API/Action 快照、资源和 secret 全部通过，逐步退出码与原始日志见 `/private/tmp/molis-memory-1064-import-integration-20261024.results.json`。27 项实际资源仍为 7,815,997 B，无新额度。此前 CI 通过对应 `ecec96b98`，本次新 head 的 CI 尚待执行，不能继承绿色。

已推送的独立后续片：#1101 head `24cc645c2` 与 #1111 head `3a11c545e` 均保留 Draft 和原依赖，分别完成 97 个 README 普通文件、目标及 README 浏览器、静态门与准确资源登记；两片仍未进入 main。灵光一次完整 Back/Forward 的被动 HTTP 诊断通过，未触发预定的失败后 A/B/C，故没有尺寸或初始化根因结论；旧全套 1398/1399 的阻塞仍保留，未把成功重跑当作修复或降低门禁。完整工程、最终 App、B2 质量/token 与用户验收继续按原 P0 范围推进。

### 2026-10-24 灵光首次 capture 的浏览器输入前置修复（定向工程验证通过，待集成全量）

原 `53b5efc05` 全套 **1398/1399** 的失败保留；不能用成功重跑抹掉。后续完整原 16 例顺序诊断三轮均 **15/16**：仅给原第 4/7 例 catch 的一轮在第 5 例首次 capture 失败；child 事件诊断一轮在第 6 例失败，只记录可信 pointerup，没有 down/click，原 Store 空/POST0，失败后 A 同页同 native756×556 再点成功（原失败仍重抛）；父子路由诊断一轮在第 7 例失败，同坐标 press/release 均得到 CDP 回应，但 down 落在父文档的灵光 IFRAME，up 才到 child 按钮，未生成目标 click、未 create。parent down 时 gate 已 ready 且非 inert。三轮证据分别在 `/private/tmp/molis-lingguang-full16-abc-high-ldpel4iq`、`/private/tmp/molis-lingguang-input-full16-high-m3ry9ndw`、`/private/tmp/molis-lingguang-routing-high-5jf3o0du`；此前 catch-only 原两例 1/2、其他成功诊断也保留，不能据此称基线问题。

本片仅修测试 fixture 的输入前置条件：沿当前 child context 与父 session 的真实 mouseMoved，在同一个 10 秒回执轮询 deadline 内取得本次点的可信 child pointermove 回执，才能进行原一次 press/release；不重试 click，不改产品、原展开断言/20 秒超时、native bounds、Chrome 配置或 quarantine。context 与父 evaluate 保留既有 CDP 命令超时，finally 另有清理期限，因此不承诺 CDP 卡死时整个 point 也在 10 秒内返回。临时回执由 CDP 对象持有，结束时 finally 移除监听并释放，不留 window 永久探针。定向真实浏览器验证要证明错路由、合成事件与旧回执均不能放行（press/release/Store 副作用为零），并实测同坐标 fresh move 的可信送达、单次正常创建及原 16 例。

[Chromium 官方 OOPIF 文档](https://www.chromium.org/developers/design-documents/oop-iframes/#input-events) 描述输入由浏览器 Surfaces 做命中路由，是解释 DOM 命中与实际输入可分离的架构背景；**此版 Chromium 内部具体原因仍未确定**，不能简单归为 native/emulation 尺寸差异。A 同尺寸成功反对确定性尺寸拦截。本片不是产品或用户验收，也不替代统筹后续全量集成。

同期 #1064 正常 CI 补记（统筹复核，2026-10-24）：head `843a30368bc657f6ce07efdad04d57bf65459189` 的运行 `40040877102` 所有适用 jobs 通过，Linux probe 仅原设计 skip。真实两片 artifact 各 218/218，合计 436、交集 0、无缺失或额外；attempts 全为 1，无 flaky、skip、quarantine、timeout，原 15/8 分钟预算不变。报告所测合并提交 `191667e0e551d222beebb5abb92b8d79be17d106`，GitHub 元数据为合并 `843a30368` 到 `abc052bcb`；本地覆盖报告 `/private/tmp/molis-ci1064-843a-linux-coverage-20261024.json` 与两片 `product-subset-{1,2}/report.json` 已由统筹核对。正常 CI **不关闭上述旧全套失败**；本片 harness 新 head 接入后仍需其自身 CI。

本片最终定向结果（2026-10-24）：从 `843a30368` 独立分支 `codex/memory-frame-input-receipt` 实现，offline frozen 安装与完整 build 通过，SDK/锁未改。真实浏览器新回归最终 **3/3**（27.9 秒），原 `plugin-small-ux.e2e.test.ts` **16/16**（136.7 秒），同批串行、零重试；新回归独立检查错路由以及旧可信 move 后合成事件均不能放行，press/release/HTTP POST/Store 新增为零，超时后临时监听归零；正例实测连续同坐标 move 均为可信 `(854.15625,48)`，随后仅原一次 press/release 创建一条。最后父位置若变化必须重新取得回执，返回时也核对 deadline；临时监听另有同 deadline 到期清理，避免创建回包丢失留下监听。原 16 例文件、断言与预算均未改。定向 TypeScript、health 对 merge-base `843a30368`、boundary 和 diff check 通过；日志 `/private/tmp/molis-frame-input-{build,types,final-health,boundary}-20261024.log` 与 `/private/tmp/molis-frame-input-final-browser-20261024.log`。本片未跑全量；旧全量失败仍保留，当前结果仅支持进入统筹的独立深审、新 head CI 与冻结集成全量。

统筹预检与独立深审（2026-10-24）：修复 7672619b5 已快进进入 #1064 专用集成树。最新 origin/main 仍为 abc052bcb；同树整体 build、根类型、health 对 main、boundary、API/Action 快照、资源门、secrets 与 diff 均通过，逐步退出码见 /private/tmp/molis-memory-1064-input-preflight-20261024.results.json。关键交付独立只读深审未发现确定 P1/P2，核对了全部三文件差异和原始失败/最终定向日志，未另跑测试。以上支持冻结当前源码进行新全量与 CI；原失败及整体待验收状态不变。

冻结全量最终结果（2026-10-24，`6c7ea53d`）：1,400 文件全部执行，1,397 通过、3 失败、6508.1 秒、exit 1；jobs=2、browser jobs=1、retries=0，最终 HEAD 未变且工作树干净。失败为 `code-incremental.e2e` 2/3（复制后原 5 秒内无 clipboard 结果）、`interaction-no-crosstalk.e2e` 3/4（AC-08 第二窗口未出现目标会话行，等待保存的异常为 context 不存在）、`page-interaction-flow.e2e` 1/2（首次记下未展开/无条目）。原日志、清单与退出记录为 `/private/tmp/molis-memory-1064-input-fullsuite-20261024.{log,manifest.json,exit.json}`，不以正常 CI 或局部重跑替代。

被动诊断在同一冻结版本增加事件/消息桥/执行上下文观测，三原文件第一轮均过；第二轮增加逐次 boolean/exception、原点击同轮状态及受控资源延迟反例，四文件均过，分别见 `/private/tmp/molis-coding-copy-diagnostic-run-20261024.results.json` 和 `/private/tmp/molis-memory-1064-diagnostic-round2-20261024.results.json`。这些结果不关闭原失败：AC-08 的 helper 会保留较早的异常，后续读取为 false 不清除，因此不能据最终 cause 推断持续 context 失效；两轮成功轨迹不证明原失败归因。复制及双窗口继续定向诊断，不扩大等待、不重试点击、不改业务断言。

灵光受控反例确认现有测试入口的初始化缺口：阻住原客户端资源时，原 child 可见条件已满足、原 DOM click 无事件主人且不产生 POST；放开后 owner ready/inert 恢复也不会补发旧 click，随后一次真实点击恰好创建一条。只将原入口等待改为可信 owner 的 ready、可见且非 inert，保留原 10 秒预算和全部内容/切换/重启断言；新增 `plugin-frame-readiness.e2e` 留下公开页面/真实 Store 证据，不修改产品。原全量无点击现场轨迹，不能把受控窗口写成已观察到的原始时序。另已集成最新 main `1dedc1f5c`，三处文本冲突保留两边语义；workbench 只平移原净额 3,193 B 到新主干基点，Coding 原净额 717 B 不变，最终资源门已在实际构建上通过：对 main `1dedc1f5c` 的 27 项资源共 7,797,144 B，未借用分类切片额度。

统筹集成验证（2026-10-24）：主干合并提交 `bd20d5b1f` 的 offline frozen 安装、整体 build、根类型、health 对新 main、boundary、API/Action 快照、实际资源、secrets 与 diff check 均通过，见 `/private/tmp/molis-memory-1064-main-integration-20261024.results.json`。输入身份/可信 user_action、插件路由权限及 Memory CAS 的 17 文件，加原三个失败浏览器文件和新就绪反例，共 **21/21 文件通过**，61.6 秒、jobs=2/browser=1/retries=0，见 `/private/tmp/molis-memory-1064-main-integration-targeted-20261024.results.json`。原 1,400 文件失败与 Copy/AC-08 未定根因仍保留；本次不是新全量结果，不能据此合并。

额外有界观测：同一旧冻结 head 的 Copy/AC-08 原文件在五轮被动探针中均通过，可信输入与消息桥记录完整、无丢环记录；仅证明这五轮实际路径，不能清除原失败，退出清单 `/private/tmp/molis-copy-ac08-bounded-20261024-47260-exits.json`。随后转查实际 `/state` 请求、取消及页面生命周期，不增加等待或全量重跑；首次探针路径误写而未采到目标 HTTP/bridge 数据，记录仍保留，不把空采样当作没有请求。

统筹继续集成（2026-10-24）：GitHub PR 元数据仍报告旧 base 时，实际远端 main 已推进到 `aa4de404f`（#1121 的正式 Session 动作迁移）；以实际 ref 为准合入，形成 `8cb1764e5`。唯一文本冲突是 Coding 路由的类型 import，保留原始输入与正式动作两边语义。实际合并结果的整体 build、根类型、health 对该 main、boundary、API/Action 快照、资源、secrets 与 diff 均通过；14 个相关普通文件 **14/14、165/165**，jobs=2/retries=0，35.2 秒，见 `/private/tmp/molis-memory-1064-session-actions-integration-20261024.results.json`。资源仍为 27 项 7,797,144 B，无新增额度。该结果只覆盖本次主干集成；原冻结全量 1,397/1,400 与 Copy/AC-08 阻塞仍保留，尚不能合并。


**#1064 点击坐标消费与回执收束（2026-10-24）。** 在旧冻结树的真实 Coding 自动跟随路径中，捕获 `renderRuns → followLive → pin` 的实际待执行 RAF：在最后点位采样前释放时，单次复制成功；在旧 helper 已确认 pointermove 并清理回执、实际 mousePressed 前释放时，同一真实滚动把目标移出点位，trusted down/up/click 落在 SPAN，原 5 秒 clipboard 断言失败。此受控交错证明 helper 存在可复现的时序缺口，不宣称就是历史全量失败的唯一原因。原 A/B 日志与评估 `/private/tmp/molis-copy-pin-interleaving-20261024-11126-{A.log,B.log,assessment.json}` 保留。

沿用现输入助手，把坐标交给 click 消费后再清理临时回执；最终 guard 重核当前矩形、命中和 disabled，并在原 10 秒定位期限内只允许按下前重新定位。按下/抬起始终一次，trusted down/up 必须匹配本次收到 pointermove 的目标；CDP dispatch 与最后 guard 不是原子操作，最后缝隙发生位移会明确失败，不补点。原三个错路由/合成/旧回执断言保持；新增两个真实浏览器布局交错在旧实现均失败，修复后五例全部通过，含全部临时监听清理、零或一次 Store 副作用。最终 `/private/tmp/molis-frame-click-guard-green-final.log`；原受影响三文件另一次 9/9 通过、零重试/跳过，日志 `/private/tmp/molis-frame-click-guard-affected-three.log`。这些只是定向工程证据，AC-08 历史根因仍未确定，未改原业务断言/等待/隔离/产品代码，最终全量仍待执行。

统筹复核 CI：head `92a671c75` 对应 run `40055930035` 的适用 jobs 已全部成功，Linux probe 为原配置跳过；产品两片各 218/218，并集 436、交集 0，与所测 manifest 一致，attempts 全为 1，无失败、跳过、未执行、flaky 或隔离。实际测试的是合并提交 `a9211c4e8`（parents `1cc9cfee7` + `92a671c75`），不是 head 的相同树；证据 `/private/tmp/molis-ci1064-92a-product-assessment.json`。后续主干已到 `f4df5b471`，含隔离页 link 通道修复，必须整合后重新检查相应影响，不能继承这次绿色为最终通过。


统筹最终集成预检（2026-10-24）：点击修复 2474bfc42 合入 main f4df5b471 后为 4fe2c24c6。唯一文本冲突为资源批准表，主干已有额度保留在实际基线，Memory 仍只用原批准净增，未增加额度。离线 frozen 安装、整体构建、根类型、health 对该精确 main、boundary、API/Action 快照、实际资源、secret、diff 全部通过；12 个相关文件（含原三个失败、5 个 receipt 场景和主干 link 权限/页面生命周期）全部通过，jobs=2/browser=1/retries=0。完整结果 /private/tmp/molis-memory-1064-final-integration-20261024.results.json。该结果支持冻结新源码进入必要共享全量，不能将旧 1397/1400 改写为通过；AC-08 历史具体触发仍 UNKNOWN，后续新全量和当前 head CI 分别记录。

**#1064 全量收尾与独立 Home 设置入口短合同（2026-10-24）。** 冻结 clean head `1bc28b5e2` 本机全量结束，1,410 文件中 1,409 文件无失败，唯一失败是 `issue-home-locale.e2e.test.ts` 的设置弹窗等待（3/4）；需要凭据的 live 跳过仍未验证。原始日志、文件清单和结束时 clean head 回执在 `/private/tmp/molis-memory-1064-final-fullsuite-20261024.{log,manifest.json,exit.json}`。合入 main `89c9a7194` 的候选 `ea3563d8c` 完整构建通过，同一文件零重试再次失败；结果在 `/private/tmp/molis-memory-1064-main-resource-integration-20261024.results.json`。源码确认主干 #1127 将隔离插件链接改为既有 `molis-work:open-settings-path` 请求，独立 Home 的设置脚本只监听旧 DOM click，尚无事件消费者；干净 main 同用例运行归因另记。

本修复只使独立 Home 的模型/账号设置弹窗消费现有请求，复用原加载、取消、重试和缓存，不增加事件合同、通用路由或导航权限。允许修改 `home-model-settings.ts`、相关 Workbench README、原 Home locale 浏览器回归及本记录；URL 仍须同源且属于现有三个允许路径，非法请求不开窗、不请求、不导航，插件 iframe/令牌/草稿不变。HOME-SET-01 原真实 iframe 点击→失败提示→重试→关闭→手工保存链通过；HOME-SET-02 非法请求零作用且原父文档连接管理往返保留未保存模型输入。最终验证包含原安全边界、嵌入设置、包 README 必跑、实际资源与当前 head CI/全量；不修改原等待/断言/重试门，不把定向通过拼成一次全量通过。

收尾实测：干净 main `89c9a7194` 整体构建后同文件同位置 3/4 失败，记录 `/private/tmp/molis-home-settings-baseline-20261024-validation.results.json`，完成主干归因。修复后原 Home 文件 4/4 通过；同一产品源码的另 4 个安全/嵌入文件与其余 49 个影响面及 README 必跑文件均通过，jobs=2、browser=1、retries=0。初次新增草稿断言因夹具未创建模型草稿、随后未创建连接而失败，保留两次原日志；最终经真实本地 API 创建连接和真实添加模型入口补齐前提，未改生产分支或放宽等待。最终定向记录 `/private/tmp/molis-memory-1064-home-fix-connection-20261024.results.json`；根类型、health（基于 main `89c9a7194`）、boundary、API/Action、实际资源、secrets、diff 均通过，27 个资源共 7,796,487 B，沿用原一次性净增，无新增额度。独立源码评审无确定 P1/P2。此为定向工程证据，最终提交 CI 全量与本机 27 个排除文件仍待执行；真实模型 live 路径及用户验收仍未验证。
**#1064 最终 CI 的侧栏就绪回归（2026-10-24）。** 候选 `24b1266af648c879fcf5e6f6ca790e7375b4426a` 的正常 CI `40068067027` 已通过必需 Verify；Full suite `40068141974` 则在 shard 3 的 `home-side-surfaces.e2e.test.ts` 两次失败，其余未完成分片被既有 fail-fast 取消，整体不能记作通过。原始失败日志 `/private/tmp/molis-memory-1064-full-suite-40068141974-shard3.log`。同一原文件在干净候选和干净主干基线 `89c9a71947f483cd429405574df7b2b916b36b8d` 各跑一次，均在第 100 行因可见按钮尚不存在而 `undefined.click`，另外四项通过；两个相关源码与候选父 main `8aa62a65b` 一致，具体比较与退出记录在 `/private/tmp/molis-memory-1064-home-side-original-20261024.results.json`，不把文件相同代替实际基线运行。

本刀仅改上述原测试、既有 `plugin-frame-readiness.e2e.test.ts` 与本记录：沿原 30 秒等待界限，以可信侧栏宿主的真实 ready 和可见状态作为点击前提，改用现有 helper 的一次真实按下/松开；尺寸、字段增长/回落、保存及后续行为断言全部保留。复现用真实 HTTP 暂停子 bridge 与插件资源，分别证明“子根存在但 hidden、可见按钮为零”和“按钮已可见但宿主尚未 ready、请求与落盘为零”；放行后一次真实点击恰有一次 POST 和一条磁盘记录。没有伪造 ready、扩大超时、提高重试、跳过断言或改生产代码。

定向实测：受控 readiness 2/2、原 Home side 5/5、既有 page interaction 2/2 通过，jobs=1/browser=1/retries=0；日志 `/private/tmp/molis-memory-1064-side-readiness-controlled-20261024.log` 与 `/private/tmp/molis-memory-1064-side-readiness-journeys-20261024.log`。仅测试与文档变化，不重建未变化的产品，也不机械重跑已在 `24b1266af` 通过的 27 个本机平台文件；保留原资源实测 27 项共 7,796,487 B。最终提交的静态门与共享全量仍待执行；按仓库现有 `integration/**` 全量模式运行所有分片，保留任何失败，未通过前不合并。真实模型 live、完整 P0 与用户验收仍未完成。


#1064 最新主干冲突对齐（2026-10-24，合并后验证待运行）：旧候选 `4f29f878e` 的正常 CI `40070967939` 与集成全量 `40070963767` 保持原始运行，尚未用来声明新合并完成。主干进到 `4e17c3d1b`，其中 #1171/#1174 独立合入同一 Home 设置与侧栏时序修复，真实产生三处冲突。生产 Home listener 采用主干同义代码；侧栏保留本片严格 owner ready/可见条件，并保留主干第二处真实 click；Home locale 同时保留主干原 document/iframe 与请求回执检查、本片非法请求零 I/O，以及模型草稿经连接管理往返断言。主干 DOM event 合同、公开快照和独立安全测试、placement 导航监听修复均保留。未删除断言、修改等待时限或改变门禁。后续在实际合并树重建、跑相关浏览器和静态门，旧全量结束后再决定精确合并候选的最终全量，不能把父绿色等同合并后绿色。


上述主干合并树实测完成：整体 build、根类型、六个相关浏览器文件全部通过（受控 readiness、原 Home side、Home locale、安全请求、placement 导航及嵌入设置，零重试），health 对准确主干 `4e17c3d1b`、boundary、API/Action、实际资源、secrets/diff 全通过。结果 `/private/tmp/molis-memory-1064-main-conflicts-20261024.results.json`。此为冲突合并后的相关验证，既有 27 个本机平台文件与未变化生产路径证据保留；最终 CI/共享全量仍独立要求。

旧候选 `4f29f878e` 正常 CI 已通过，但全量 `40070963767` shard 14 出现 45/86 文件失败，原生堆栈共同落在 Node `RemoveEnvironmentCleanupHook` 的 env 空断言与 better-sqlite3 `Statement` 析构。成功 shard 5/13 与失败分片均使用 Node 24.21.0，不能据此归因单纯版本不同；尚在比对原生安装与调用链，不宣称基线或偶发，也不放宽断言/隔离/超时。原始日志 `/private/tmp/molis-memory-1064-full-suite-40070963767-shard14.log` 保留，其余分片继续跑完以收集完整结果；该全量不能计作通过。

#1064 原生失败缩小与当前 CI（2026-10-24）：`bc953e907` 正常 CI [40075234652](https://github.com/molis-ai/molis-work/actions/runs/40075234652) 已完成，必需 Verify 及本次运行的非必需作业全部成功；Linux 定时 probe 按原触发条件跳过，不计通过。旧候选 full-suite 40070963767 的16个分片全部完成：15成功、第14片失败。失败片源码构建 better-sqlite3 12.8.0 时用了 Node24.21 headers，成功的5/13片安装预编译件；不是单凭版本名作归因。

隔离 Darwin arm64 的最小 ObjectWrap、实际 better-sqlite3 同49文件源码及同一生产 QA command 均完成有界 A/B。固定 Node24.21 runtime、编译器和依赖源码，只换 headers：24.14构建件通过；24.21构建件在自然 GC 的 Statement 析构触发相同 env-null 原生断言。原 cross-device-launcher 第二用例的完整 HTTP、回执与重启断言亦在24.14件通过；24.21件捕获同类 UND_ERR_SOCKET，同时保存 QA 子进程原生断言与 SIGABRT。后者仅在临时诊断子进程用窄加载钩子选择已记录二进制，未改仓库、实际 node_modules 或测试；没有增加 GC 压力或重复全量。记录见 `/private/tmp/molis-memory-1064-native-darwin-ab-20261024/sqlite-ab/results.json`、`/private/tmp/molis-memory-1064-qa-socket-ab-20261024/results.json` 及同目录 README/child-stderr。此证据证明本机同一生产链的机制，支持 Linux 失败同源的推断；没有原 Linux child stderr，不能替代原平台复验或宣称 CI 修复。

现已准备只将 ci.yml/full-suite.yml 的11个浮动 Node24改为24.14.0的具体补丁，`git apply --check`通过，文件 `/private/tmp/molis-memory-1064-node-runtime-pin-proposal-20261024.patch`。按 AGENTS 的 CI 修改审批与 PARALLEL-DEVELOPMENT 的独立 PR 要求，已请用户决定，未获答复前未应用。任何测试、断言、重试、隔离、作业和合并门保持原值；如获批准，独立交付后在最终候选执行原完整全量，再按结果处理，不把版本固定提案当作失败关闭。其余独立 Memory 切片继续。

### #1064 主干集成 f586496e4（2026-10-24，定向集成验证通过，最终全量待完成）

本次以已推送 333189df3 合入准确 main f586496e463308995319499f836bb8cfeb654898。三处冲突限于安全不变量记录和资源账：同时保留 Memory 可信原件/晋升控制与主干 PG-047 的模型结果最终校验；原 Memory 资源净增仍为 workbench +3,193 B、Coding +717 B，按主干新基数复核，不新增额度。其余主干改动按原合同保留。验收为整体构建、受影响授权/形成/页面路径、精确父 health 与原静态/实际资源门通过；零自动重试，失败保留。尚未得到该合并候选的最终全量或 CI 结果，不将旧绿色结果移用。Node CI 固定版本补丁仍待此前独立审批，未应用。

本合并树冻结离线安装、整体 build、根与工作区类型、10 个受影响非浏览器文件及 8 个浏览器文件首轮通过，jobs2/browser1/retries0。API/Action、boundary、secrets 与 diff 通过；独立静态深审未发现确定 P1/P2，确认原件与 PG-047 最终检查未互相覆盖。首次资源检查因合并尚未提交，git merge-base 仍落在 4e17c3d1，错误比较旧主干基数而拒绝 Todo/灵光和工作台；失败日志保留。先完成合并提交，再以 f586496e4 重新跑 health、实际资源和提交级 secrets，不能将该首轮 health 当成已按新主干验证。其余已通过内容不变，不重复构建或浏览器全批。日志索引 `/private/tmp/molis-memory-1064-main-integration-f586-20261024.results.json`。

合并产品提交 `601deca0b` 后，以准确 main f586496e4 重跑 health、资源和提交级 secrets 全部通过；实际27项资源7,792,484 B，workbench 1,193,899 B、Coding 376,999 B，只保留原批准净增。该 SDK #94 分支原晋升12/12补验通过；不混同后续SDK #96/#99的取消修复切片。当前源码与先前10非浏览器/8浏览器验证一致，未再构建或重复全批。提交后结果 `/private/tmp/molis-memory-1064-main-integration-f586-final-20261024.results.json`；首轮因未提交导致比较旧merge-base的失败日志仍保留。新候选仍须最终正常CI与完整Full suite；此前Node固定版本审批未答复，未修改工作流。


### #1064 接入 CI 固定版本及最新主干（2026-10-24，验证待完成）

用户已明确批准普通CI/Full suite共11处Node固定24.14.0。独立#1201的原59项CI合同回归、整体build与准确父各门通过，普通CI40083494609全部适用作业成功；按仓库强制合并队列，merge-group40084867644的Verify及适用门成功后合入main `afabfcbef41cfb99993cdf4a3ecd4ed34d36f423`。未更改测试、断言、时限、重试或门槛。旧Node24.21原生崩溃、Linux推断及socket首败仍保留，尚未由此宣称#1064完整全量通过。

本次从本片71ec9c7合入准确main afab，其中主干已含#1194的旧Sessions/Work下线、设计系统和Pages纯拆分及卸载修复；保留主干删除的旧产品能力，不把它们与SDK可信Runtime Session混淆。生产Memory源码和SDK94包不改，锁文件继承主干移除的旧依赖。三处冲突仅资源脚本、实际预算及本地快查baseline：预算沿新主干，workbench基点1,129,753仅加原批准收紧后的3,193，Coding376,282仅加717；这是待实际构建确认的数字，不新增额度。baseline先采用主干干净输入，合并提交后用现门禁对准确父重新生成，不手拼或抬高数字。需要整体build、受影响调用链/主干清理回归、准确父健康/边界/API/Action/实际资源，以及最终普通CI和完整全量；独立toast修复#1198的视觉对照仍待诊断，未在此时冒称关闭。


本次准确合并头 `f71e843b3bca316901125d477fa8353593e7f341` 已完成离线冻结安装、整体构建、根与工作区类型、API/Action、boundary、secrets/diff及准确父health。独立深审未发现明确P1/P2：主干下线的是旧产品Sessions/Work，SDK Session owner、本人原件与当前安装授权不受影响，项目删除仍保留Memory、助理与原件清理主人。10文件首轮9通过，唯一 `sessions-offline` 的RAC-210在本地 `plugins/native/work` 目录存在性上失败；逐项检查其142文件均为Git忽略的dist/依赖链接，无跟踪或未忽略文件。完整目录原样保留移动到 `/private/tmp/molis-memory-1064-retired-work-build-20261024-2106` 后，仅原文件复验9/9通过，未改产品/测试/断言。其余文件覆盖助理原件、形成中断、遗忘撤权、来源owner、项目删除、助理续接及真实QA child回执/重启、SDK边界与晋升。首批失败与分批复验均保留，不改写成首次全绿。

准确主干afab的本地快查基线由现health `--update --base` 实际重算，未手拼数字；真实资源27项共7,649,078 B，workbench 1,132,946 B、Coding 376,999 B，与主干相比只含原批准+3,193/+717 B。原始逐步命令和结果 `/private/tmp/molis-memory-1064-afab-integration-20261024.results.json`；目录残留原失败在同stem的unit日志，针对复验 `/private/tmp/molis-memory-1064-afab-sessions-artifacts-recheck-20261024.log`。这些是本机定向工程证据，原Linux全量失败仍保留；最终head的正常CI/完整Full suite待运行，不把24.14本机QA通过当Linux修复。独立toast片在原f586基点的66图/22样式完整对照已通过，最新main上的冲突对齐及最终验证另行进行，尚未混入本合并头。


M1 最新主干合同集成短合同（2026-10-24，基点 c6093a2e9）：#1202/#1206 已合并 Sandbox 服务与通用 WorkExecutor、R8 AgentHost Actions。此处继续原 P0 原输入身份、撤回抑制、召回与回执合同，保留主干从调用上下文推导 project/plugin/install/actor 的规则；插件 DTO 只携带待验证原输入草稿与 continued_from，不携带身份或冻结角色。正式 Action 输入/输出 schema 同步列出既有 Memory 字段，Host 仍以受保护原件独立验证本人身份。助理执行器迁移到通用协议，原始文字与停止/撤回 fence 不能因自动合并丢失；退役 Coding 专用执行器及其回归迁移到当前入口。资源仅在当前主干上保留原已批准净增长（workbench +3,193 B、coding +717 B），不重复计入主干已消耗额度。先验证现公开合同、真实 Node SDK 原件/续跑/撤回与插件越权拒绝，再执行最终提交的完整 CI；前一基点的通过不替代本轮。未新增用户范围、SDK 版本、兼容路径或降低原门禁。

新主干集成首轮证据：c609 合并候选整体build与根类型通过；5个定向文件中4文件通过（Coding原件8、正式Actions9、插件Agent身份7、Home版本23），已覆盖实际HTTP原件timeline及readSession/readRun/wait输出schema。助理原14例通过，新增通用安装原件例在cleanup调用已关闭SQLite，仍计失败，先修测试资源关闭顺序再复验，不删权限断言。当前HEAD尚未包含merge commit时资源门按旧merge-base afab比，三项基点差异按失败保留；应在真实合并提交形成后对准确c609复测，不能用改额度掩盖。日志 `/private/tmp/molis-memory-1064-c609-{build,types,contract-target,assets}-20261024.log`。

M1 原件证明隔离补充短合同（2026-10-24，修改前）：独立审查确认 PluginRuntime 的 pluginCallbackContext 对本片新增 original_input 浅拷贝，插件回调可原地改动 Host 留存的 stamp（含 nested action），从而污染后续本人来源判断。本片复用现 callback 上下文隔离机制，仅复制 original_input 的数据对象及其嵌套字段；不把证明变为业务授权，不新增注册表，不放宽 Action/安装/权限/取消/来源合同。先扩现公开 PluginRuntime 的 S-18 回归，由插件 handler 实际篡改正文、作者、用途与action，证明旧实现的 Host 原件被污染；修后原件与其他取消/撤权/持久化零写断言应全部保持。涉及原生产边界，完成前不得认为#1064可合并。Toast浏览器对照期间只准备测试和文档，不并发构建或跑重测试。

新主干集成定向收束：16文件119/121首轮，唯一失败为mixed-input-originals两处旧HTTP executor字符串；按现通用协议改请求及回包判断并增加精确plugin_id断言，原文件4/4复验通过，全部来源、幂等、重启断言保留。前轮助理cleanup修后15/15通过。根类型通过；本轮脚本误指不存在tsconfig.workspace.json，记为命令错误，已用仓库pnpm workspace:typecheck复验通过。准确c609 health实测重写、boundary/API/Action/资源/secrets/diff通过；资源27项7,645,874 B。以上不能替代新发现原件alias缺口的红绿验证及最终CI。

同一原件边界的生命周期补充：contracts/platform/actions.ts 已明确 original_input 不进入后台；background-service.start 的 control spread 仍继承它，独立 activation jobs 白名单不受影响。将仅在已受理后台control中剥离 original_input，其他保留的原调用身份、撤权、取消、结果和持久化合同不变。先扩现RAC-53：原handler确实收到准确安装/Action证明，后台scope无证明且正常任务照常完成；不得以后台失效或不运行掩盖证明越界。与callback别名问题一并红绿验证，不新增兼容/服务/持久状态。

上述两处权限回归已在未修生产代码上实际失败：插件修改改变了 Host 正文、作者、用途及嵌套 Action；已受理后台仍带入原件证明，原日志 `/private/tmp/molis-memory-1064-original-proof-red-20261024.log` 保留。最小修复仅为 callback 原件结构复制与后台 control 清除原件。修改后整体 build、根/工作区类型、Plugin Runtime README 必需文件与当前 Coding/助理/正式 Action 原件路径共31文件621例全部通过（jobs2/browser1/retries0）；准确 main c609 的 health、boundary、API/Action、实际资源、secrets/diff 均通过，命令与逐步结果 `/private/tmp/molis-memory-1064-original-proof-validation-20261024.results.json`。独立深审确认这两处链路封闭，未发现新增 P1/P2；同时修正安全不变量表的测试标题引用，未改门禁。资源仍27项7,645,874 B、原批准净增不变。该结论限于定向工程验证；#1198 最新主干视觉对照有一图11像素差正在定位，最终正常CI与完整Full suite仍待当前候选，旧失败不删、不以本机通过代替Linux结果。

最新主干61248691d集成短合同：从已推送ca38e1419接入#1214/#1215/#1221，保留MCP v3逐授权generation、受理时固定原权限、搜索等待后最终复核及项目journal同事务写主人。Memory/Assistant原件生产路径及上述两行修复无直接source重叠；只将原memory-mcp测试的v2裸配置写入改为受保护设置HTTP写主人，并验证撤权/同值重授换代，原身份拒绝和Memory回执断言保留，不添加旧配置兼容。冲突仅安全表与安全测试清单：同时保留Memory晋升/原件条款与主干ACA005，补回上轮文档合并遗漏的S-17整行（采用主干现行条款），保留新增system-search-authority测试；不删除保护或改门。整合后重新构建并验证受影响MCP/search/Host journal路径与准确父静态门，既有未变化路径证据沿用，完整最终CI仍待执行。

612合并候选e5ded5f0b的整体build、根/工作区类型、准确父health、boundary、API/Action、实际资源、secrets/diff均通过。18个相关文件17通过，共186/187；Memory MCP的公开设置授权写入、generation换代及原回执断言通过，唯一失败是主干新system-search-authority中“another reader granted before acceptance”的请求未进入预期owner HTTP等待；该首轮11/12不改写为通过。结果 `/private/tmp/molis-memory-1064-main612-validation-20261024.results.json` 保留。四次改写错误输出的诊断（含detached/pipe）遇Node原生async_id断言，未到业务；除首份误用Node25外，其余使用固定24.14，原生原因仍未知。改回未修改文件后，单文件稳定复现原业务11/12且无原生崩溃，日志 `/private/tmp/molis-memory-1064-search-original-control-20261024.log`。

搜索夹具修正短合同及证据：改用进程外临时观察器，未改产品和测试返回值，确认提前返回是合法complete/1hit；真实freshness记录显示首次检查后，资料整理后台又刷新来源，实际MCP查询距checked_at仅1,919ms，小于3,000ms，因此原3.1秒盲等待不能保证过期。仅修改原测试：使用已有同provider peer的公开command通知来源变化，移除睡眠；公开availability只观察实际MCP的精确actor/project/call_id和search.query执行上下文，并返回原available:true，撤权前同时等待该受理观测和真实owner HTTP卡点。后台可共用索引同步，但不能冒充目标查询已受理；不改变缓存、授权、原12例断言或超时。初次fixture把action.kind误写command导致初始化失败，已改为合同规定的operation；失败日志和停止的本轮进程记录保留。最终单文件12/12通过，日志 `/private/tmp/molis-memory-search-accepted-fixture-20261024.log`；原观察记录为 `/private/tmp/molis-memory-search-observe-20261024.jsonl` 与 `/private/tmp/molis-memory-search-freshness-observe-20261024.jsonl`。此前诊断进程的原生断言未被该业务修复宣称解决。

2026-10-25，准确 `82bb6aa` 的 Full suite `40125988328` 第1片在原有一次重试后仍失败，`ACA005-05 default-open reader` 在设置结束时查询已回答；普通 CI `40125992606` 已通过。当前隔离单例正常设置路径通过；仅延迟同一真实重授请求的对照稳定复现原断言：原查询约1.53秒返回 complete/空 hits、无正文。代码确认搜索 catchUp 原有1.5秒预算不保证等到设置HTTP结束，不能据此改产品预算或删除旧授权断言。修正短合同仅限此测试与本记录：通过公开 Host.inspectActions 在已观测的同一 call_id 的授权复查处设置有界于原测试时限的屏障，真实设置请求和目录读取仍由原 owner 执行；确认设置完成、owner HTTP释放、该查询到达授权复查后再放行。原12例、同值重授/默认absence/新增reader/无关授权/正文零披露断言及30秒时限均保留，增加对实际授权等待的断言；不改生产、CI、测试重试或资源门。原红例、正常/延迟对照与完整结果分别保留在 `/private/tmp/molis-memory-search-budget-{control,slow-grant}-20261025.log` 和 `-diagnostic-20261025.jsonl`。修正后定向与最终CI尚待验证。

提交527e78ca9的正常CI `40102013736` 已通过全部已执行job及Verify，Linux安全2/2明确本文件一次12/12；条件未触发的Linux probe为skipped，不算通过。这是上述夹具修正前的CI证据，修正后的最终head仍须正常CI与完整Full suite；本机定向通过、旧CI和用户资源额度批准均不替代该门。

交付依赖说明：#1198是独立主干样式修复，不改变Memory存储、原件、形成或召回合同，因此其视觉诊断与#1064工程交付并行，各自保留完成门；不把#1198的失败算作通过，也不据此宣布P0产品验收完成。Todo准确c609专用诊断树同代码A1/A2在原零阈值下重现完全相同的11个像素差（坐标、RGBA方向均一致），证明差异无需该CSS补丁也能发生；原因仍UNKNOWN，原正式视觉比较仍红。原只读基线写入诊断被自动审批拒绝后已恢复干净，后续仅使用独立临时树；未改图、掩膜、阈值或产品。#1064仍须自身所有阻塞、最终普通CI与完整Full suite通过后才能合并，所有未完成P0切片与产品/用户验收继续保留。

### #1064 最终平台补验与 Coding 授权夹具（2026-10-25）

准确提交 `ebdb0d312044741f2a8ad5ff7bc2ff7cbfff08c8` 的正常 CI `40103927554` 全部已执行作业及 Verify 通过；条件未触发的 Linux probe 仍为 skipped。安全 2/2 中搜索撤权文件一次 12/12。Linux 排除集仍为原 27 个 macOS 文件；按旧已验 `24b1266af` 至本提交的真实调用链差异重跑 17 个受影响文件，全部通过，jobs1/retries0，其余 10 个未变路径沿用原准确提交证据。日志 `/private/tmp/molis-memory-ebdb-macos-affected-20261024.log` 与 `/private/tmp/molis-memory-ebdb-macos-studio-20261024.log`。原 dependency live 1 项和 native tool 2 项跳过仍为未验证，不算通过；Studio 使用本地脚本模型，不是真实供应商质量验收。

本提交免费 B2 preflight 显示树与构建干净、已装 SDK94 来源一致，离线 20 行执行完成且 modelCalls=0。结果 `/private/tmp/molis-memory-b2-preflight-ebdb-20261024.json` 与 `/private/tmp/molis-memory-b2-offline-ebdb-20261024.json`。离线显式读取仍可包含无关记忆，只证明实际覆盖的确定性读取，不证明自动任务召回质量或 token 收益；未运行付费 B0/B1/B2 对照，§9 门槛不变。

完整 Full suite `40103925781` 尚未全部结束时，第 9 片明确 86/87、`coding-action-cards.e2e.test.ts` 失败，原有一次重试仍失败。原文件在固定 Node24.14、本机构建也复现同一动作选项等待失败；生产读取口确认夹具手写的 MCP v2 缺少当前 v3/generation，报 `actions.configuration_unavailable` 且保留原文件。该夹具与主干612相同，不是 Memory 产品授权回归。最小修复只把原授权设置改走现受保护 `/api/settings/mcp/actions` HTTP 入口，让当前 owner 派生权限及 generation；不手造配置、不改生产代码、原时限、卡片编辑、只执行一次和唯一 Goal 断言。原文件单次复验 1/1 通过，零重试。红例、具体配置拒绝与绿例分别在 `/private/tmp/molis-memory-1064-ebdb-coding-action-cards-permitted-20261025.log`、`-coding-old-grant-read-20261025.log`、`-coding-action-cards-owner-grant-20261025.log`；首次沙箱 listen EPERM 单独保留，不当产品失败。其余云端分片继续收集，不取消来隐藏失败；修正后最终提交仍须完整 CI 和全量通过，不能沿用旧 head 绿色结论。

### #1064 接入 main112 的窄合同（2026-10-25，实施前）

从冻结的 `8f8fc71a1df4dc85fdcceae69a2a53aeb407a07e` 在独立树合入准确 main `112114f231a734ac761cf36e8411c8897d0826d8`；原 #1064 树及其完整 CI 保持不动。本次用户结果不变：本人初始原话与同 Session 接续引用仍经受保护 Host、安装身份和确切 Action 证明进入同一 SDK Session，不能由插件 DTO、其他会话或后台任务伪造。

采用 main R8 的全 Action 登记、Characters 可信 Host 目录、MCP 当前授权 check、内部 authority 不收业务 pluginId，以及 ownsSession 对协作读取、控制、枚举与等待的归属限制。同时保留本片 originalInput 窄回调、currentOriginalInput 的安装/Action 复核与复制、trustedSupplementInput、original_input/continued_from 严格 schema、Coding 在加工任务前取得原话、回调深复制与后台剥离。身份和当前授权是不可配置的硬边界；SDK/Host 继续是原写主人，不增加插件槽、配置、账本、兼容或用户入口，不升级 SDK94。MCP v3 授权继续由受保护设置 HTTP owner 生成 generation，不恢复手写旧配置。

允许修改真实冲突文件、必要现有消费者、相应 README/本 spec、API/Action 生成快照和资源基线；vendor 九个既有 blob 对冻结父逐项不变，锁文件仅保留原 SDK94 与 main 新依赖变化。搜索夹具选择本片公开 peer command 标脏及精确 MCP 受理/owner HTTP 双屏障，移除 main 仅服务 TTL 等待的 lastFetch，不叠加两套等待，不改变产品或断言/时限。取消、撤权、失败、重试和恢复沿原合同，不因整合放宽。

固定 Node24.14/pnpm11.9，冻结离线安装；先准确 main baseline、再整合树整体构建，定向普通用例 jobs2/browser1/retries0，最后原 Coding action-card 浏览器零重试。覆盖 R8 会话/插件身份、原件与后台隔离、原件 HTTP/真实 Node Session 恢复及 Memory Context、MCP v3 与搜索屏障，并覆盖受改包 README 必跑组；不跑本机全量、不触真实 Home/付费模型，最终完整 CI 由统筹负责。资源按准确父重新实测实际 27 项：仅原 Workbench +3,193 B、Coding +717 B 上限，其余继承 main 缩减，删除已消费旧额度，不新增额度。准确父类型、health、边界、API/Action、资源、secret/diff 通过才形成工程交接；原首败和未验边界保留，不宣称产品或用户验收通过。

main112 整合中的合同版本补正（修改前）：独立审查确认本片 startInput 新增 original_input/continued_from，runViewOutput 新增 original_input，但 startRun/readSession/readRun/waitRun 的动作 version 仍为 1。按现行 CONTRACT-CHANGES §3 阶段一，将这四口 version 从 1 升为 2；capability_id 保持原名，旧 @1 引用明确拒绝，不留兼容或静默换版。同步实际固定消费者、Skill 与 API/Action 生成快照。现 agent-host-actions 复用真实 PluginRuntime 校验旧 @1 不到 Runtime，保留原 owner/取消断言，并复用 Coding product HTTP/真实 SDK fixture 验证当前 startRun 的原件输入、三读输出与同 Session 接续；不用手造 schema 或源码字符串证明。刚结束的构建只作改前证据，源码定型后重新整体构建再执行完整定向组。

历史冻结提交 `8f8fc71a1` 的完整 Full suite `40106807196` 后续已结束，17 个 job（16 片与汇总）全部 success、1389/1389；coding-question-card、cognia-actions、coding-model-controls、alchemist-workbench、work-placement 五文件仅在原 workflow 的一次 retry 后通过，Coding 动作卡与第 14 片首轮通过。汇总 `/private/tmp/molis-memory-1064-full8f8-20261025.summary.json`。这只属于旧准确 head，不覆盖本次 main112 整合和四口升版，也不消除此前首败或未付费/用户验收边界。

本次合同先提交为 `51b7aa7b0`，真实合并提交 `bd2e0bc23` 的 merge-base 为准确 main112。七个文本冲突均在预期路径：登记接线、工作区表、Agent SDK 测试 import、搜索夹具、Action 快照、health 与资源基线；搜索保留原片语义屏障，未拼接 TTL 等待。SDK 九 blob（vendor 八文件与 agent-host/package.json）对 `8f8fc71a1` 逐项相同，记录 `/private/tmp/molis-memory-main112-sdk-nine-blobs-20261025.json`；锁文件相对原父仅 main 移除 Goals 依赖及新增 esbuild devDependency，原 SDK94 分辨率不变。两树离线安装首次因 pnpm store 登记 symlink 权限失败，保留原日志，获准缓存访问后成功；准确基线整体构建首次 Swift 缓存权限拒绝也保留，授权执行完成。四口升版后的最终整合整体构建已通过，日志 `/private/tmp/molis-memory-main112-integration-build-action-v2-20261025.log`，前一次整合构建只作改前证据。

新旧版本红例在未升版构建上实际失败：真实插件可成功调用旧 readSession@1，未出现应有拒绝，日志 `/private/tmp/molis-memory-main112-action-version-red-20261025.log`。当前实现四定义升为 @2；消费者均经公开 definition 取得 version，静态核查未发现需迁移的业务固定 @1 引用。Skill、手册与 README 明示当前四口 @2。PluginRuntime 的目录选择层对失效固定版本准确返回 actions.dependency_missing，因此测试在普通批启动前按实际调用链更正为该精确码，不接受任意拒绝。API 生成无额外变化，Action 生成明确四口换版；最终定向结果继续在本节记录，不以合同或构建替代。

main112＋四口 @2 的冻结状态定向工程验证：137/137 普通文件首轮全部通过（jobs2/browser1/retries0，8.1 分钟），包含受改 AgentHost/Contracts/Coding/LocalHost README 必跑普通组与原件、会话归属、后台隔离、MCP v3 和搜索接缝；精确清单及现行 classifyFile 结果 `/private/tmp/molis-memory-main112-target-plan-20261025.json`，该批没有被分类为 macOS-only 的文件。新 agent-host-actions 16/16 通过，真实 Coding HTTP 的 start/readSession/readRun/waitRun 路径与同 Session 接续均实际执行；SDK Effects 13/13、Coding 原件 8/8、后台隔离 24/24、回调原件隔离 17/17、搜索 12/12。根/工作区类型、boundary、workspace 登记、准确父 health、API/Action、secret/diff 均通过；逐命令日志与退出码 `/private/tmp/molis-memory-main112-final-results-20261025.json`，普通日志 `/private/tmp/molis-memory-main112-final-ordinary-20261025.log`。冲突 import 清理仅移除已不再使用的 ActionDefinition 类型名，无运行行为变化。

准确 main112 与本状态各实测 27 项资源：7,637,908 → 7,641,818 B，只有 Workbench 1,130,064 → 1,133,257 B（+3,193）和 Coding 377,227 → 377,944 B（+717），其余 25 项逐项相等；无新额度，main 的 Form/PPT/CSS 缩减保留。两侧记录 `/private/tmp/molis-memory-main112-baseline-assets-20261025.json`、`/private/tmp/molis-memory-main112-final-assets-report-20261025.log`。原定两个 Coding browser 尚未运行：主干随后前进至 2dd535912，统筹要求保留到下一准确整合状态执行，未把未跑算通过；本状态未跑完整 Full suite、真实 Home、付费模型及用户验收。

### #1064 接入 main2dd 的增量合同（2026-10-25，实施前）

从 main112＋四口 @2 已验提交 `70559efd2` 合入准确 main `2dd53591276982b6947369e345ddfcffcc21afd2`。新增主干的 W5-06/C9 改由运行中项目插件渲染 stage，移除 Host 的 coding-surface 与旧导出，通用 project-plugin-stages、Files 输入刷新及嵌入槽接手；保留这些主干删减、不可用占位和 Files/Git 对 design-system 的真实依赖，不恢复宿主特例。Memory、原件身份、四口 @2、SDK94 九 blob 与两条隔离保持；该增量不扩展 Memory 功能、SDK、旧版本兼容、授权或额度。

只处理真实冲突及必要现有消费者、README/spec、生成快照和实际基线。与 Memory 的直接接缝是 LocalHost 公开入口、工作区/锁、文档和基线；生产原件/四 Action 定义及 Coding 原件运行主链没有同路径变化。新 stage 会影响实际 Coding 页面，所以两个未跑 browser 放到本次准确整合后。先协调现七 browser 结束，再固定 runtime 冻结离线安装两树、准确 2dd baseline 与整合 head 整体构建及 27 项资源实测；仅沿原 Workbench +3,193、Coding +717 上限，其他项目继承准确 main 实测，不新给额度。

回归按增量选择：新增 stage/嵌入槽/不可用状态与其生产 HTTP、已迁移 Coding 视图 fixture 的直接消费者、Workbench 新触点 README 必跑，以及受 web-request/路由装配影响的 Coding/助理原件与旧口拒绝路径。现 137 文件的未变路径沿用其准确冻结证据，不机械全批重跑；静态门对新 merge-base 重测，两个 Coding browser 串行零重试。精确增量文件清单、首败与结果继续记本节；最终全量与 CI 由统筹执行，不把 main112 或旧 8f8 的通过当作 2dd 通过。

交付粒度调整（用户 2026-10-25 明确决定）：从本日起按完整可验收功能归并 PR；内部切片继续用于依赖、责任和测试，不再默认对应独立 PR。当前 #1064 基础整合继续收束；后续分类管理、续期、历史采用、批量及相关管理入口集中为一个 Memory 管理交付 PR。已有 Draft 仅在新 PR 完整包含、且差异与验收核对后才标注替代并关闭，不删除分支；具体归并名单由统筹核对真实 DAG 后写回本 spec。已有逐资源一次性批准仅按对应净增组合核算，门禁、失败与范围均不放宽；本决定不把未完切片或未验路径变为完成。

main2dd 增量整合记录：合同提交 `9966cf17a` 后，真实合并提交 `4a381bdc945df9abaaaccb68faba8a518efa256a` 无文本冲突，merge-base 精确为 `2dd53591276982b6947369e345ddfcffcc21afd2`。九个 SDK blob 仍逐项等于 `8f8fc71a1`，记录 `/private/tmp/molis-memory-main2dd-sdk-nine-blobs-20261025.json`；锁文件继承 main 的 Files/Git→design-system 依赖，SDK94 不变。两树冻结离线安装与固定 Node24.14 整体构建均首轮通过，基线产品源码保持干净；日志 `/private/tmp/molis-memory-main2dd-{baseline,integration}-{install,build}-20261025.log`。根/工作区类型、boundary、登记表、准确父 health、API/Action、secret/diff 均通过，API/Action 生成没有额外修改。准确两侧实测仍为 27 项、7,637,908 → 7,641,818 B，仅原 Workbench +3,193 B 与 Coding +717 B，其他 25 项逐项相等，无新额度。资源记录 `/private/tmp/molis-memory-main2dd-baseline-assets-20261025.json`、`/private/tmp/molis-memory-main2dd-final-assets-report-20261025.log`。

本状态按精确增量计划新跑 100/100 普通文件、1058/1058 用例（jobs2，2.5 分钟）与 8/8 browser、42/42 用例（jobs1/browser1，2.3 分钟），全部首轮通过、retries0、没有 skip。浏览器为 Coding 动作卡、Coding 生命周期、伙伴生命周期、plugin-sample、失败 call_id、UI 生命周期、UI 请求，以及新 main 的 runtime-plugin-http-discovery 真实 Form stage 停用/重启隔离；最后一项现行 classifyFile 已标 browser，不能沿旧标记放进普通组。计划 `/private/tmp/molis-memory-main2dd-target-plan-20261025.json` 区分新跑、实际主干变动与六个新 README 重合但行为依赖未变的复用文件；未受影响的 main112 137 文件证据继续独立沿用，不写成本头全批重跑。原件/接续、拒旧 @1、owner/取消、生产 HTTP 及阶段装配已在本增量实际执行。逐命令与退出码 `/private/tmp/molis-memory-main2dd-final-results-20261025.json`，普通与浏览器日志分别为同前缀 `-ordinary-20261025.log`、`-browser-20261025.log`。本轮没有新增失败或临时探针，也不据通过关闭旧 CDP/async_id UNKNOWN；最终完整 CI 与 Full suite 仍由统筹对新完整 HEAD 执行。

macOS 补验按统筹独立依赖审计选择五个受影响文件：action-contract-snapshot（当前 R8 目录与四口 @2）、installed-plugin-host（项目插件装配/恢复）、installed-plugin-execution（sandbox→Goals 正式动作）、npm-package（当前依赖与客户端打包）、uninstall（当前安装 payload/CLI）。在同一已构建状态真实隔离 Host 下 5/5 文件、59/59 用例首轮通过（jobs1/retries0，2.5 分钟），无 skip；日志 `/private/tmp/molis-memory-main2dd-macos-affected-20261025.log`。这不是新头 27 文件全跑：其余 12 个实际调用未变路径沿用准确 ebdb 的已验日志 `/private/tmp/molis-memory-ebdb-macos-affected-20261024.log`、`/private/tmp/molis-memory-ebdb-macos-studio-20261024.log`；另 10 个沿用准确 `24b1266af648c879fcf5e6f6ca790e7375b4426a`，其平台记录 `/private/tmp/molis-memory-1064-final-head-platform-20261024.results.json`、`-platform.log` 当时 27/27 文件 exit0。旧 dependency 5/6 与 native 20/22 中原有三项 skip 继续为 UNVERIFIED，不是十文件全跳过，也不计为本轮通过。没有运行真实 Home、付费模型或最终打包 App 的用户验收；本次只完成上述工程验证与被实际覆盖的隔离路径。

### #1064 接入提示样式主干的增量合同（2026-10-25，实施前）

准确主干 `191acc418dee3e48b2d7f7238015a479de14372e` 在 `2dd535912` 上只新增已合并 #1198。对冻结 `1c2ddcbe4` 的实际三方检查只有资源脚本和预算 JSON 两处冲突；诊断链接测试自动合并，Memory 生产调用链和 SDK 没有同路径改变。沿用现有机制解决两处登记，不改门禁逻辑、重试、断言、SDK、权限或功能范围。主干三份 CSS 各 +7 B 已消费为新的基线，不在本 PR 再授额度；本片只保留原 Workbench +3,193 B、Coding +717 B。

MEM-16 的本次增量验收：对准确主干与整合产物实测 27 项，三 CSS 继承主干，除上述两脚本外逐项相等；整体构建、准确父 health/资源、类型、边界、secret/diff 与资源登记回归通过。实际受影响的失败提示 browser 和 UI 生命周期按原断言零重试复验，保留主干的真实截图就绪修正；不将主干遗留的像素差异解释为本任务已验。原 `1c2` Full suite 继续跑完并保留首次失败和原 workflow 重试结果，最终新 head 再执行既定完整 CI；旧 head 通过不冒充新 head 通过。无关且调用链未变的 macOS 证据继续沿用，未运行的付费模型、真实 Home 与用户验收边界不变。

主干新增的 toast 状态测试自动合并后仍发送旧的无 `expected_version` 删除请求。独立复核确认最小修正为复用同文件现有 `removeCurrentMemory`：另一窗口独立读取当前版本再删除，旧页面仍保留陈旧行，随后本人点击停用仍须触发真实 404 与诊断编号。保留浅深色、三宽度、鼠标/键盘状态、对比度和时限的全部断言，不修改生产参数或错误合同。

main191 的合并候选 `05e4c1b09` 及准确基线均已整体构建；类型、边界、准确父 health、API/Action、资源、secret/diff 全部通过。两侧实际 27 项为 7,637,929 → 7,641,839 B，只有原 Workbench +3,193、Coding +717，其他 25 项相同，记录 `/private/tmp/molis-memory-main191-resource-comparison-20261025.json`。增量回归仍在正式 browser 槽排队、没有用例开始，主干此时合入 batch-29 到 `0060920a314224b2eda6b71ee21b7e29323f6962`；仅终止本任务已知排队 PID，保留日志，不把未跑计通过。

### #1064 接入 batch-29 的增量合同（2026-10-25，实施前）

从已验 main191 候选合入准确 main `0060920a314224b2eda6b71ee21b7e29323f6962`。实际三方检查只有发布库表及安全不变量文档两处冲突；主干插件声明、沙箱 owner-files、材料原件、Home 数据归属、配置备份保护和 Characters 收口均保留。Memory 的原件校验、启动保护、会话 owner、版本合同与 SDK94 不变，不恢复主干已删除的 plugin-files 口，不新加兼容、授权例外或资源额度。当前必须是整合既有同一路径和文档事实；无需新模块或并行服务。

允许仅处理两处真实文档冲突及自动合并造成的实际消费者问题、生成快照与基线。复核 Memory 原件经过 personActions/安装身份/Action 的同步和异步权限边界，以及 Home store 的 memory ledger 版本保留。整体构建后验证准确父类型/health/公开合同/资源/secret，新增沙箱与原件归属和受影响安装入口按现测试验收；main191 未跑的 toast/UI 增量并到这一最终状态，已有无变化证据不重复。冻结最终源码后统一跑完整 CI/Full suite，合并队列检查实际合并产物；不因主干前进放宽已有完成门，不将基线已有结果当本头实测。

本次两文档解冲保留 main 的 Issue 库位置、秘密备份/沙箱规则，同时保留 ledger4、原件来源和晋升取消边界。第一次文档合并脚本因范围断言失败提前退出，后续 shell 未停止而误提交了未解标记；该本地中间提交没有推送或被计作有效结果，随后按两处实际冲突逐行修复，`git diff --check` 和真实文档门重新通过。当前候选 `faf7f8a76` 干净，安全文档对准确 main 只含原 Memory 约束和 SDK 来源记录；独立权限审查未发现新增 P1/P2。

准确 main006 基线及整合树均整体构建通过；根/工作区类型、boundary、准确父 health、API/Action、资源、secret/diff 通过，快照生成没有额外修改。实际 27 项为 7,637,929 → 7,641,839 B，仍只含原 Workbench +3,193、Coding +717，其他 25 项逐项相同。增量 32/32 文件、470/470 用例首轮通过（jobs2/browser1/retries0，4.4 分钟）；其中 toast 状态整文件 3/3、UI 生命周期、新沙箱原件/owner-files、Home 库/Memory 采用、当前四口 @2/原件/后台、Characters、安装包/卸载/配置备份恢复均实际执行。测试清单及结果 `/private/tmp/molis-memory-main006-delta-results-20261025.json`；静态与资源逐命令 `/private/tmp/molis-memory-main006-final-20261025.results.json`、`/private/tmp/molis-memory-main006-assets-comparison-20261025.json`。SDK94 九个既有文件对 `8f8fc71a1` 无差异；没有真实 Home 或付费调用。

上一冻结 `1c2ddcbe4` 的普通 CI `40112089348` 及完整 Full suite `40112085538` 均已成功：16 片与汇总 success，1393/1393 Linux 文件；其中 onboarding-journey、interaction-no-crosstalk、composer-steady、web 四文件依原一次 retry 通过。前三者为 DOM/请求观察/CDP 首败，web 首败实际 `starting !== ok`；没有据重试成功解释为环境原因，均保留原日志和 UNKNOWN。汇总 `/private/tmp/molis-memory-1064-full1c2-20261025.summary.json`。该结果只属于旧头，不替代本次 main006 最终头 CI；原 macOS 三项 skip、付费 B2、最终用户旅程、真实 Home 与用户验收边界不变。全站 toast #1198 已合入主干，原视觉差异由其自身记录承接，本任务不再将它误列为待合 Draft。

### #1064 接入 batch-33 的增量合同（2026-10-25，实施前）

基础93b76797的普通CI40116662394与Full suite40116658143已成功，完整1402/1402 Linux文件；stream-text浏览器只经原一次重试通过，首败原因UNKNOWN。Cloudflare生产构建失败仍缺真实错误日志，不据GitHub绿色宣布全部可合。当前main为bde02c59eb9a1d794a442419570819a80585708a，包含runtime声明、项目设置和插件挂载变化。实际三方检查只有五处冲突：资源脚本/预算、Coding卡片与Memory MCP测试、host动作快照；生产路径自动合并仍须独立检查。

本次只整合准确main与已验证的Memory基础，复用现Runtime声明和Memory原件/策略合同，不新增能力或兼容。允许处理上述冲突、实际交叉调用问题与必要生成记录，保留双方全部业务断言；不调整CI、超时、重试、安全边界、SDK94或既有一次性资源净增（Workbench +3193 B、Coding +717 B）。先整体构建，核对实际公共合同与资源，再按runtime选择、角色调用、Memory MCP/原件、Coding启动及受影响测试覆盖；无变化的旧证据继续有效。最终头运行完整CI，不将旧头绿色移用。后续应用#1101在基础稳定后一次整合，不追逐每个小提交重复全量；真实Home、发布和付费模型仍不在此刀范围。

batch-33 集成实证：准确生产提交 `64210640729de77f8dddb97106eaff2a29cb7a14` 合入 `bde02c59eb9a1d794a442419570819a80585708a`。五处冲突分别保留 MCP v3 受保护设置写主人、四个 Memory @2 及主干 runtimes@2，以及原批准资源净增。Node 24.14.0 / pnpm 11.9 下完整构建、根/工作区类型、boundary、准确父 health、API/Action、库版本登记和实际资源检查通过；API/Action 生成没有变更。首次离线安装因默认缓存缺包失败，显式使用本机既有 pnpm store 后成功；首次原生构建因 sandbox 不允许 Swift 模块缓存失败，同命令获得缓存访问后成功。上述失败原样保留，不改依赖、编译参数或验收。

精确增量覆盖 AgentHost README、Coding README 和本次 Runtime/Memory 交叉路径，共 72/72 文件、563/563 用例，jobs2/browser1/retries0；含 Coding 动作卡与生命周期两个真实 browser 文件。计划 `/private/tmp/molis-memory-main-batch33-test-plan-20261025.json`，原日志 `/private/tmp/molis-memory-main-batch33-delta-20261025.log`，逐文件结果 `/private/tmp/molis-memory-main-batch33-delta-results-20261025.json`。准确 bde 已提交基线为 27 项 7,638,717 B；本集成实际构建为 7,642,627 B，仅 Workbench +3,193 B、Coding +717 B，其他 25 项相同。本轮未重新构建 bde 基线，不将提交基线称为双树实测。资源写入命令曾被自动审批拒绝，随后改用只读 report/check 并通过，未新增额度或提高门禁。

独立深审 `/private/tmp/molis-memory-batch33-review-642106407-20261025.md` 未发现本次 Memory 合并新增阻断；SDK94 归档与已安装 772 文件逐项一致。另确认主干已有 P2：公开 AgentHost.start 尚未拒绝 `supports_character_limits:false` 的 Character 调用，Coding 入口已有拒绝；内存 adapter 诊断确认调用被受理，但未证明越权。准确 bde 同样存在，当前生产只注册声明 true 的 Prologue，助理自身也使用 Prologue，未证明影响本次 Memory 实际调用链。保留该上游缺口，不在本片顺手修改或缩窄公共合同。

推送前 origin/main 前进至 `87ebba4c769557f9548d66310d76eb4e30b68bc9`，仅 #1237 的 IM 上下文初始化及其测试/README，与本片 Memory 调用链无同路径改动；`git merge-tree` 三方检查无冲突。本候选冻结在上述已验 bde 集成，不宣称包含 #1237；PR 合并结果 CI 与最终完整 Full suite 仍须检查。旧 93b 的普通/全量成功和 stream-text 首败 UNKNOWN、Cloudflare 未知失败继续保留，不能替代新候选结果。用户刚批准的 Assistant +4,064 B 已在后续 #1101 单独登记，本基础 PR 不使用该额度。付费模型、真实 Home、最终整体验收与原 macOS skip 的边界不变。

82bb 最终 CI 实证：普通 `40125992606` 全部已执行作业与 Verify 通过，Linux probe skipped；完整 `40125988328` 为 1403/1404 文件通过，搜索撤权文件经原一次重试仍失败。另四文件仅重试通过：cognia-actions 的输入/CDP 超时、web health 的 starting≠ok、contextual-pages-goals 的 null≠CORE、issue-capture-page 的输入框焦点未到位；原因仍 UNKNOWN，不称作一次通过或环境已解释。逐片结果 `/private/tmp/molis-memory-batch33-ci-final-20261025.json`，原 GitHub 日志保留。

上述搜索等待修正的正式单文件12/12与同一1800ms延迟对照1/1通过，均零重试；正常与延迟路径都经过原 Host 权限查询，原请求在重授后仍空 hits，不是延长生产预算或放宽断言。正式日志 `/private/tmp/molis-memory-search-authority-barrier-fixed-20261025.log`，对照 `/private/tmp/molis-memory-search-budget-slow-grant-fixed-20261025.log` 与 `-fixed-diagnostic-20261025.jsonl`。初次修改出现测试局部变量重名导致 transform 失败，原日志 `-authority-barrier-20261025.log` 保留；只修变量名后才完成上述验证。根类型、准确82bb增量health、secrets/diff通过；仅test/spec变化，无须重复未变生产构建/资源及72文件验证。独立深审确认真实gateway先固定原grant/absence再观察同call_id，等待后原样调用公开super.inspectActions，不造授权；设置无call_id、新请求有新身份、失败/取消均释放两道等待。未发现新增P1/P2；最终提交的普通CI与完整Full suite尚待运行，其他重试及UNKNOWN不因本修正消除。

本次推送前远端main为 `584112c65`（在87eb上增加#1238 Assistant HTTP日志结构及专测），三方无冲突；不将它冒称为本候选已集成，保持已验证bde生产冻结。后续#1101最终整合按真实交叉路径验证，不为每次主干日志变化重复全量。原Cloudflare日志缺失、付费B2、真实Home/用户验收边界不变。

**#1064 与新日志测试的最终整合（2026-10-25）。** `71d345f5f` 的普通 CI `40128787943` 在合并主干 #1238 后，Product subset 1/2 为214/215，唯一失败是 `assistant-http-logging.test.ts`（原重试后仍失败）；当时完整 Full `40128780824` 仍在运行，不能记为通过。准确 `71d + 584112c65` 的独立合并预览真实复现日志文件4/5，原因是故障夹具只传 task、没有本人原件，MEM-35 在 enqueue 前正确跳过，故等不到入队拒绝。最小测试修正保存公开 Runtime original_input，并精确断言 Runtime 回读及队列来源引用，原隐私、次数、失败/恢复断言保留；不改生产来源门、CI、超时或重试。

现基础候选 `7d5ddfc39` 已正常合入准确 main `584112c65`，仅日志补丁来自诊断提交 `b0703c65a`；两树 `git diff b0703c65a 7d5ddfc39` 为空，完整构建与4文件21/21定向证据可复用，不机械重建同一源码。构建初次被 Swift 缓存权限拒绝，取得本机缓存访问后通过；日志原红 `/private/tmp/molis-memory-http-logging-red.log`、修后绿 `-green.log` 保留。统筹另在这一相同完整树检查根类型、准确584 health（含API/库登记）、boundary、真实临时Host动作快照、资源及全分支secrets，均exit0，日志 `/private/tmp/molis-memory-1064-http-merge-{types,health,boundary,actions,assets,secrets}-20261025.log`。27资源仍7,642,627 B，沿用原已批准净增，无新额度；未把上游自身变更冒称本任务新实现。旧 CI 重试UNKNOWN、Cloudflare原失败缺日志及产品/用户验收边界保留；最终新提交普通CI与Full需重新取得结果，不能由上述局部检查替代。


### 2026-10-25：基础候选接入 main 3817 的短合同

准确候选9e055220的普通CI与Full suite仍通过，但远端main已由52560f32推进到3817f8757abd9e60baaa825af7048cdac060479e（batch34/35），旧检查不证明新合并结果。本次在原干净基础集成树保留9e历史，合入该固定main，不新增PR或改写分支历史。范围仅双方真实冲突、原Memory调用链对已合平台合同的必要适配、相关快照与验证；不重做主线功能或引入兼容层。

主线删除typed调用通道后，Memory本人原件仍必须由受保护HTTP及Host颁发，嵌套Action保持独立副本，背景控制不得继承当次原件。插件依赖动作同时保留主线目录可用性/当前安装权限与Memory最终提交检查，不能让一个授权替另一项放行。Coding保留original_input与正式Action入口，移除已删除的typed类型引用。安全文档保留全部主线条目，并合入Memory的S-13/S-18增量；测试同时保留主线Action网关与原Memory夹具。

文本冲突五处：plugin-actions-client导入、Coding route-entry的原件类型、SDK效果测试导入/网关、安全表与资源账本。资源暂以最新main数字为基线，须真实构建后测量；只保留此前明确批准的Workbench+3,193 B与Coding+717 B净增，不能把旧绝对上限挪成通用额度，新增必要增长仍单独处理。SDK94/vendor内容保持本基础候选，不夹入#1101的后续SDK102。

先原冻结离线安装及整体build，再types、准确3817 health/boundary/API/Action、资源与秘密检查；相关原件/取消撤权/Action依赖、Coding、安装/备份及实际主线影响回归后，最终提交重新跑普通CI和Full suite。保留所有首败并按调用链归因；旧Cloudflare93b失败仍未拿到原始错误，不因主线更新或GitHub Actions绿色忽略。此次尚在整合验证，不能宣称已推送、无冲突可合并或完整验收。


本合并结果的首轮工程验证：原冻结离线安装、整体 build、根 typecheck、73 份 API 快照和正式 Action 快照均 exit 0；权限与本人原件、SDK 排队效果、撤权/晋升、采用、库基线和搜索共 15 文件 178 项首次通过，日志 `/private/tmp/molis-memory-main3817-direct-20261025.log`。真实资源测得 27 项共 7,594,739 B，仅 Workbench 1,126,567→1,129,760（+3,193 B）和 Coding 372,136→372,853（+717 B）相对准确 main 增长，其余逐项相同；仅按上述原授权净增重定位一次性配对。构建及类型日志为 `/private/tmp/molis-memory-main3817-{integration-build,types}-20261025.log`。合并提交后的准确主线健康、边界和秘密门以及最终 CI/Full suite 仍需完成，不把这批结果当作完整通过。


准确合并 d5f320d3c 的后续验证：主线3817健康、boundary、API/Action、资源与secrets均通过；本地现有快查基线也以只读方式通过且没有待降低项，无需写基线。自动审批曾拒绝一次更新基线请求，未执行该写入，未改变基线或门禁。独立深审核对主线Action/原件/后台/撤权调用链，无阻塞；四个独立边界用例最终通过，沙箱内回环EPERM伴随的Node原生失败日志保留。

平台补验首次6/8文件通过：install 22/23，原因是本次资源脚本更新使原构建指纹过期，真实安装正确拒绝；另一个失败是统筹误填不存在的backup.test.ts，未运行备份用例。随后原pnpm build刷新最终指纹，install 23/23、实际home-backup-recovery 1/1及runtime-config-backup-maintenance 6/6均通过。原日志与复验日志分别为 /private/tmp/molis-memory-main3817-platform-20261025.log、/private/tmp/molis-memory-main3817-install-backup-final-20261025.log。未修改生产、断言、重试或门禁处理这两项失败。最终普通CI/Full suite仍待运行，旧Cloudflare未知及用户验收边界继续保留。

### #1064 最终 CI 的安装夹具修正（2026-10-25）

最终430f已通过Verify及所有必需检查；产品子集40180408090的2/2分片与Full suite40180486942的12/16分片均在同一MEM-35用例失败。GitHub原artifact与本地准确430f复现一致：tests/assistant-executor.test.ts新插件直接调用PluginRuntime.install时遗漏主线现在必填的trust，在安装阶段收到plugin.state_invalid，未执行原身份/撤权断言。Full suite因此按既有bail/fail-fast取消9个分片，不能称完整通过；保留两次CI失败及被取消结果。

只为测试样例补真实身份trust:{level:"unsigned"}，不把测试插件冒称host，不改生产安装检查、权限、任何原断言、时限、重试或CI。原整文件从14/15变为15/15，未跳过，日志 /private/tmp/molis-memory-1064-assistant-executor-{repro,trust}-20261025.log。产品子集原artifact /private/tmp/molis-memory-1064-product-subset-2-20261025.zip 保留。后继提交必须重跑最终CI及Full suite；此前旧Cloudflare失败影响和历史仅重试通过的UNKNOWN仍未由该局部修正消除。

### #1064 接入 Home 存储归属主干（2026-10-25，合并验证中）

准确 main `64a3ccc9c177ba6f3a2bbb44cf80dc1cce648f2a`（batch36）在业务初始化前取得 Home 所有权，SDK 只借用同一 owner；关闭失败保留 lease，明确重试继续关闭。此次沿用这条生命周期，同时保留 Memory 的可信原件、当前权限、删除回执与采用检查，不额外建立锁或恢复执行核。存储技术锁文件不代表已经存在 Memory 业务数据，原删除主人改用主干的 `hasStorageBusinessFiles`，只据此选择既有启动路径，不据此证明采用或删除完成。

七处文本冲突：LocalHost README 保留两段原件合同及新 Home 生命周期；MemoryHost 保留现删除主人委托，并将主干的业务文件判断移到该主人；System Agent 同时传入 Memory 与 storageOwner、沿用可重试关闭；Prologue Node 保留 MemoryAuthority 并登记主干初始化失败的真实资源关闭；AgentHost 依赖与 workspace 登记同时保留 storage 和 SDK94；健康快查冲突先取主干快照，合并后按准确 merge-base 重新生成，只许降低。SDK102 和冷恢复实现仍留在 #1101，不混入基础 PR。

原冻结离线安装及完整 `pnpm build` 通过；真实 Home 排他、初始化清理、SDK 借用、System Agent、采用/维护、Memory 权限和项目删除共 14 文件 115 项首次通过，无跳过或重试，日志 `/private/tmp/molis-memory-foundation-batch36-{install,build,direct}-20261025.log`。此前 d08 的普通 CI 与 Full suite 已通过，但只证明 d08；本合并结果仍需门禁、安装/备份及最终 head 的完整 CI。旧 Cloudflare 影响和历史首败 UNKNOWN 保留，尚未合并 main，也未完成产品/用户验收。

合并 `914474507` 后，根类型、准确 main64a 健康门、boundary、72 份 API 快照及正式页面资源门均通过；27 资源仍为 7,594,739 B，只有此前批准的 workbench.js +3,193 B 与 coding.js +717 B，没有新增长。原健康命令确认相关超限项下降后，以 `--update --base 64a3ccc9` 生成本地快查，没有修改门禁脚本、阈值或例外。独立深审实际合并交集未发现确定新增 P1/P2，报告 `/private/tmp/molis-memory-foundation-914-independent-review-20261025.md`，结论仅限本次 Home/Memory 权限与关闭调用链。LocalHost/AgentHost README 必跑并集及安装、备份、macOS TUI 共 85 文件正在按原 runner、零重试验证，不能预记通过；最终 CI/Full suite 仍待本头推送后运行。

### #1064 完整 CI 的操作号观察修正（2026-10-25）

`a0758deb3` 的普通 CI `40191391181` 已通过；Full suite `40191419677` 的 4/16 分片在 `resident-management-actions` 的 UUID 断言失败，实际值为 undefined，原有一次重试仍失败。6/16 分片通过，其余 14 片由现有 fail-fast 取消，整套失败，不能用普通 CI 或旧头结果代替。

实际调用链中，同一 `actionAvailability` 默认兼用于动作调用与目录发现，目录采样可以没有操作号。旧测试把所有采样压在一个数组并取最后一条，合法目录刷新会覆盖真实 CLI 的观察。原用例中加入公开 `host.inspectActions` 的确定性交错后，原断言稳定失败；修正沿既有 `snapshotForDiscovery` 分开观察，并新增断言：目录刷新确实发生、没有伪造操作号、执行样本保持原值且只有一个真实 UUID。真实 CLI 输出、常驻单一执行器、成功查询没有持久调用记录、MCP 授权和拒绝伪造身份的原断言全保留；没有生产实现、CI、重试或超时修改。

原两实际文件 7 项及相邻管理安全、入口身份、操作号 3 文件 27 项在 Node 24.14.0 上通过，零跳过或重试；准确 main64a 健康门与全分支 secrets 通过。第一条绿色定向命令误列不存在的 `resident-management-gateway.test.ts`，该命令整体退出 1；这里只采信两份实际运行结果，保留清单错误，不记整条命令成功。确定性红/绿及相邻日志分别为 `/private/tmp/molis-memory-foundation-resident-observer-{red,green,adjacent}-20261025.log`。此前 85 文件 765 项也已完成并全部通过，原未完成记录保留为当时状态。新最终头仍须普通 CI 和 Full suite，Cloudflare 未核失败与最终产品/用户验收边界不变。

推送前远端 main 前进至 `54437998cefbff245a107d919ae01975bd4b08ec`，仅 #1289 的巨大单元门禁规则、登记与文档，没有生产行为变更；三方合并检查无冲突。本次修正不借用新规则增加例外，仍通过原 main64a 的更严格检查，最终合并结果由普通 CI 核验。

### Web 健康用例等待真实 Catalog 准备（2026-10-25）

本刀基于 `e801b45e8a286e2b8b0a2bdcefd5625ec9f15a07`，只修测试观察。最新 Full suite `40194256812` 的 shard 11 / job `121171604193` 在 `tests/web.test.ts:559` 得到 `starting !== ok`，原一次重试仍失败；6/16 分片通过，9 片取消，整套未通过。两份同名健康用例都把 HTTP listen 完成当成 Catalog 准备完成；实际 `createWebCatalogAccess` 要等异步开库与 `listProjects` 成功，`/health` 此前明确返回 503 / starting，PTY 则同步接上。

范围仅 `tests/web.test.ts` 与本节。沿现有公开 Catalog 装配口、真实临时 Home 和 HTTP 路由等待准备，保留两份旧用例和两种 process id 原断言，并明确断言 HTTP 200；另用已有 `ensureWebCatalog` 的开库端口固定交错，在放行真实开库前检查 HTTP 503 / starting，放行并完成同一 Catalog 读取后检查 200 / ok。`MEM-WEB-READY-01`：监听成功不冒充服务就绪；`MEM-WEB-READY-02`：准备完成仍报告真实进程身份。不给生产新增 ready API，不读私有字段，不使用任意 sleep、延长 timeout/retry、把 starting 当成功或删除旧用例。生产准备、错误与关闭语义不变；测试失败/结束释放等待、关闭 Web 与借用 Host，并删除临时 Home。

验证：复用准确基线的完整构建产物，保留确定性旧断言失败，再跑原 Web 文件及必要启动/安全相邻文件、类型与准确 e801 健康门。仅工程验证；不代表最终 App 产品实操、真实用户 Home 或用户验收，不启动全量、推送或 CI。

实证：已复制基础树的 71 处 dist；原完整构建以来只有测试/spec 改动，使用原 `computeBuildSourceDigest` 核对复制后的 `.molis-work-build.json` 完全一致，没有重建或改指纹。Node 24.14.0 下公开开库口固定等待后，旧 `ok` 断言确定性失败为 `starting !== ok`（`/private/tmp/molis-memory-web-health-readiness-red-20261025.log`）。修后原 Web 19 项、Catalog 恢复 4 项、Home 存储宿主安全 23 项及本机入口安全 15 项，共 4 文件 61 项全部通过，jobs1/browser1/retries0，无跳过；日志 `-green-20261025.log`。根类型检查及准确 e801 健康门通过，生产、依赖、资源、门禁与 retry/timeout 均未改。额外严格编译整个旧 Web 测试文件时，候选与准确 e801 同样有 4 条旧诊断（ScheduleJobPort 缺 register、旧 contract/update 字面量及 GoalsCoverageItem 导出），仅行号偏移；保留 `-test-types-20261025.log` 与 `-base-test-types-20261025.log`，没有将这项额外检查报告为通过，也没有扩大本刀修复。最终提交的 CI/Full 与产品/用户验收仍未验证。

### #1064 Cognia 窄屏恢复后的列表操作（2026-10-25）

本刀基于准确 `3a2dea91e704ad0f5d19cd44de6012fe3feed327`。Full suite `40197949022` shard 11 / job `121182777203` 在 Cognia 390px HTTP 模型用例停用模型后的新增按钮点击失败，原一次重试仍失败。实际调用链是 Cognia 保存后报告当前材料 → shell 的 `openedPluginRecord` 与 `saveRecords` 记住材料 → 重载后的 `reopenRecord` 异步恢复阅读。窄屏阅读时 `.cognia-list` 按现有合同隐藏；旧用例只等列表数据和模型提示文字，未等阅读恢复，也未返回列表，就尝试点击隐藏的新增按钮。

范围仅 `tests/cognia-actions.e2e.test.ts` 与本节。`MEM-COGNIA-LIST-01`：保存后观察 shell 已持久化的真实材料 id，重载后等待同一材料实际打开；模型停用及再次重载仍保留既有观察。`MEM-COGNIA-LIST-02`：通过真实 Back 点击回列表，确认子页收起、工作区隐藏及 shell 不再保存该材料，然后操作可见的新增按钮。保留原 1440/390px 两宽度、HTTP 请求与凭据、草稿与正式保存、停用后仍可保存及不再请求模型等所有断言。不改生产恢复/导航/存储、公共合同、通用点击夹具、CI、重试或超时；不触真实 Home、付费模型或发布。

诊断使用临时 Home、真实浏览器和回环 HTTP 模型。单个原用例本机首轮通过，只等待真实持久化与恢复后，旧点击路径重现同形 `Input was not delivered ... within 10000ms`：实际 `expanded=true`、新增按钮 `getClientRects().length=0`、列表 `display=none`；截图确认为阅读页。红日志 `/private/tmp/molis-cognia-390-restore-red.log`，截图 `/private/tmp/molis-cognia-before-add.png`。先保留此红证据，再按原 runner/jobs1/browser1/retries0 跑完整 Cognia actions 文件及必要相邻用例；只报告所覆盖工程与隔离实操路径，最终 CI/Full 与用户验收由统筹核验。

完成证据：准确基础树的 71 处 dist 复制后，原 `computeBuildSourceDigest` 与 `.molis-work-build.json` 均为 `88168e8b7d1b9ddec5239c7904de36f787c230e22c71da03ad8d785c7fdc971a`，没有改写指纹或重建。最终测试补充 390px 恢复阅读时 Add 无矩形、真实 Back 后 Add 有矩形的断言；原 4 个 actions 用例及相邻 Prologue 6 项、Workbench 2 项共 3 文件 12 项全部首次通过，无跳过或重试（`/private/tmp/molis-cognia-final-green.log`）。修前原单例先绿、固定真实恢复交错后同形失败的证据均保留，不把偶发通过当根因修复。根类型检查和准确 `3a2dea91e` 增量健康门通过；最终窄屏截图 `.impeccable/qa/review/action-service/cognia-http-disabled-390.png` 已目视确认返回列表、添加材料可见、模型停用提示可见，且新增本地材料已保存。

持久等待只读浏览器的 `molis-work-plugin-records:<projectId>` 输出；对应 `tab-workspace.ts` 中“按设备记住插件当前记录，重载重开；Back 清除”的既有导航合同，不读运行时闭包或写入存储来制造 ready。随后仍必须观察真实子页的材料标题与展开状态，返回后观察收起与可见性；存储观察不能代替 UI。未改生产源码、依赖、公共合同、资源、CI、门禁或 retry/timeout；未运行全量、远端 CI 或真实用户 Home，未声称最终 App 产品验收或用户验收通过。

### #1064 大代码块 50ms 门槛失败诊断（2026-10-25）

准确 `51a0c4ff96b8a3f68fc2e3553ca26f6477195e93` 的 Full suite `40201390414` shard 8 / job `121193118442` 在 `tests/code-scale.e2e.test.ts` 的 SYS-49/VUX-33 用例失败：75 片，最长 54.1ms，原一次重试仍失败；同文件其余 4 项通过。旧 d08 的 retry-only UNKNOWN 与 SYS-49 既往首帧布局超时保留，不用本机通过消除。

只读调用链确认：现计时已经局限于生产 painter 的 RAF 回调及其后的 `code.getBoundingClientRect()` 强制布局，不是 RAF 间隔，也没有把其他回调执行时间直接混入。未改产品的本机单例 75 片最长 13.6ms；明确标注的 4 倍 CPU 降速诊断在同一阈值失败，首片 JS 4.3ms + 布局 53.3ms，另一片 JS 2.5ms + 布局 50.6ms。Chrome trace 显示布局根为整页 `#document`；采 trace 又改变时序，同步初始 paintInto 51.3ms、片内最长 39.7ms。以上只证明本机可出现布局预算失败，不能冒称已定位 Linux 那次 54.1ms 的具体原因，更不能据此归因为环境、字体或 GC。

本刀最小合同：仅增强该现有用例的失败观察与本节；保留原样本、生产页面、全部断言、原 50ms 阈值与计时起止。原总耗时仍包括整个 callback 及强制布局，只额外记录中间时点以区分 JS 与布局；初始与逐片原始样本写入现有测试日志/忽略的评审目录，便于统筹从真实 CI 获取失败构成。不增 sleep、预先布局、空帧、retry、CI 设置或新的发布依赖；临时 CPU 降速与 trace 代码不进入提交。不做证据不足的生产优化，根因未闭合和最终 CI 仍明确待核验。

诊断原始文件：`/private/tmp/molis-code-scale-baseline.{log,json,png}`、`/private/tmp/molis-code-scale-profile-4x.{log,json,png}`、`/private/tmp/molis-code-scale-traced-4x-captured.log`、`/private/tmp/molis-code-scale-4x-trace.json`，汇总 `/private/tmp/molis-code-scale-diagnosis.json`。均来自临时 Home、隔离 Chrome 和复用且已核验指纹的准确构建，没有真实 Home 或付费模型调用。

候选观测补丁在原条件下跑完整 `code-scale.e2e` 5/5 通过、零跳过/重试；日志 `/private/tmp/molis-code-scale-observation-validation.log` 留存原始 75 片，最长 7.0ms。此结果仅证明观测补丁在本机仍通过原合同，**不是性能问题已修复**。原同步初始、每片 <50ms、至少15片、增量着色、回改、离页停止、400,000上限及真实 Coding/Assistant 重开等断言均原样保留；总计时起点仍在 step 前、终点仍在强制布局后，中间只多一次读时钟。末尾移除了候选中仅失败时额外抓图的一行，避免截图故障盖过原性能断言；真实失败构成由既有 diagnostic 日志与 JSON 提供，前述诊断截图保留。


### #1064 接入 batch37 主干（2026-10-26）

完整 CI 暴露的 Coding 重试边界补正：共享请求助手已经以 `ui_host.outcome_unknown`（写入结果未知）和 `ui_host.invalid_response`（成功答复无法解析）表达不确定性，Coding 必须消费这份现行合同，不再按原生异常类名判断。两类失败保留同一补充键、原输入身份、正文和模式；明确拒绝仍清掉待发送泡泡，下次由人发起新请求。不改变请求助手、自动重试、权限或模型行为。以实际请求助手加真实页面的发送失败→同键重发验证，旧夹具仅同步当前错误合同，原关键断言保留。

最终补验记录：准确 3b 与干净 main 4f 都在真实 Coding 页面复现原发送失败后没有重试泡泡；诊断确认旧 fetch 拦截确已生效，页面收到共享助手的结果未知错误，根因是 Coding 仍按原生异常类名判断。修正后原五文件 18 项通过；等价精简到现行 `UiRequestFailure` 合同后，最终 bundle 的两文件 8 项再次通过、零重试，真实资源为 Coding 290388 B，比 3b 少 12 B，其他资源不变，已由原 `--update` 收紧预算，无新额度。类型、72 份 API、准确 4f 健康、boundary、secrets 通过。日志为 `/private/tmp/molis-foundation-{main4f-baseline-browser,coding-receipt-diagnostic,receipts-fix-tests,receipts-compact-tests,receipts-compact-assets-update,receipts-final-*}-20261026.log`。

同轮 Full 的 `work-placement.e2e` 390px 报页面导航时目标关闭，本机原测试与准确 main 均通过，未直接复现原 Linux 错误。受控响应实验只确认旧 pathname 等待跨越了文档导航；候选只用现 `navigate` 包围实际跨项目打开动作，再等新页面检查内容，不改 pointer receipt、cleanup、超时或断言。最终 1440/390px 两项通过；不能据此宣称原 CI 根因完全确证，需最终头的远端 Full 验证。原失败、两次诊断与实验自身 teardown 错误均保留在 `/private/tmp/molis-foundation-placement-*`，临时诊断未入库。

本刀将准确 `070bdd28284d031de0602d27e1f588e315affc46` 与主干 `4f4e59a33b6830839323f9c33f87a7ad9047943f` 集成。保留既有人的原输入、续跑引用、不可重放的恢复、MemoryUsage 回执与关闭时最后事件的记账；沿主干 Prologue ports / run store / run start 的原主人接线，Coding 原输入及补充回执进入 typed browser 的真实生产 bundle。不恢复巨类、旧 inline 客户端或第二套恢复解释；Host audience、projectReach 与 registry 新边界不回退。

范围为上述冲突与真实调用链、当前文档及必要回归；不混入 #1101 后续 Catalog/维护恢复，不更换 SDK、schema、模型或授权。原输入来源与权限、关闭期间最后记账是不可配置硬边界；现有端口可替换，App 配置和用户选项保持现合同，不新增旋钮。按原 FIFO build、双方 README 必跑及相关回归、strict、boundary、API、准确 4f 健康和真实 page-assets 验证；现 main 资源起点与规则保留，不套用旧 070 的一次性额度或手拼健康数字。最终 CI/全量与用户验收由统筹核验，本刀不自行声明完成。

本次资源首次原门实测拒绝已保留（`/private/tmp/foundation-batch37-assets-first.log`）：相对准确 4f，Workbench `1124423 → 1127616`（+3193 字节），Coding `289788 → 290400`（+612 字节）。统筹核对原会话及本 spec 的既有授权：这是同一批已批准 Memory 控件与原输入发送行为接入新主干，Workbench 增量未变，Coding 比原净增 717 字节少 105 字节；没有新增功能或授权范围。只迁移这两个精确起点/终点 pair，不保留旧大绝对上限或差额；由原 `--update --base 4f4e59a33b6830839323f9c33f87a7ad9047943f` 重新实测冻结，不改比较算法、其他资源或重试规则。

集成后的有界工程验证：原整体 build、生产严格编译、根类型、改动输入相关四文件的额外 strict、boundary（70 包、errors=[]）、72 份 API 快照、准确 4f 健康与真实资源门通过。两侧三个相关 README 必跑并集及输入/恢复/权限/声明式清理相邻共 138 文件 975 项通过，另原资源预算规则 171 项通过，原 runner jobs2/browser1/retries0；不运行全量。健康快查仅由原 `--update --base` 在合法下降后生成（giant 73→72、explicitAny 下降）。

失败边界保留：首次 build 是恢复迁移后遗留的未使用类型导入；首轮 Coding 原输入 7/8，唯一失败为旧夹具把翻译函数放在全局 L，而主干真实 bundle 要求参数 translate；仅改夹具接线，原八项断言全部保留并通过。额外对六个完整测试文件执行非项目规定的独立 strict 命令没有通过：准确 070 同命令已有 14 条旧 fixture/ES2022 诊断，候选 15 条，多的一条定位到 4f 新增但沿用缺 actor_id owner 的恢复 fixture；没有降低类型规则、修无关 fixture 或把这项报告为通过。原始日志均为 `/private/tmp/foundation-batch37-*`，由统筹独审。此结果只覆盖本次主干迁移，不等于历史 54.1ms 性能失败根因修复；最终 CI/全量、真实用户 App 体验及用户验收尚未覆盖。

### #1064 与 #1304 主干整合（2026-10-26，短合同）

在基础 21db23f0 与准确主干 4db89e26 的原主人上整合：保留原输入回执的机器码、恢复与 Session 生命周期隔离、MemoryUsage 及关闭末尾记账；同时保留新主干中断批准的真实展示、子角色工具同一边界、Coding 错误归属与诊断详情、Dock 名称和新的受影响用例选择。不得回退任一方生产入口、修改门禁算法/阈值/CI 或放宽业务断言；下述已合并 coding.waiting 合同仅同步精确状态码并加强副作用检查。仅两个资源文件文本冲突；以新主干实测基数核同一已批准基础功能的准确净增，不能借旧绝对上限或其它功能余量。若超过原批准范围先报告，不登记增额。原 FIFO 构建、相关调用链及 README 必跑并集、准确 4db health/boundary/API/assets；不全量、不 push，不将旧 Full 或 busy-feedback 的定向结果当新整合通过证据。应用 721 和冷 Home/CLI 工作树不变。

整合后原构建实测：新主干已含 Dock +263 B；同一已批准基础补丁 Workbench 从 1124686 到 1127879，净 +3193，与21db基础原净增相同；Coding 从 289788 到 290388，净 +600（比此前 +612 少12）。只登记这两个精确pair，去掉旧上限与余量；原 --update --base 4db89e26 生成31资源预算，保留首次未登记时的红日志。新的原 affected 选择器建议共享核心/跨包Full；本地依授权仅跑相关和README并集，Full/远端CI仍由统筹处理。

#1304 已把 Coding 会话等待拒绝定义为 `coding.waiting`（`conflict`），由共享错误种类映射成 HTTP 409。整合回归发现原 `coding-message-wait` 仍期待 400；公开 HTTP 反例返回精确 409/code，启动次数保持 1→1、会话仍 queued。仅同步该旧断言为 409 并补机器码与零额外启动/原等待状态检查；保留原继续、重启和放弃链路断言，不修改生产分类或接受任意 4xx。

本次工程边界：准确 `4db89e26d6d5740e3002dfcfa868b40876385ded` 的健康、API、包边界、根/Host/Agent 严格类型与正常资源门通过；原 `--update --base` 只将已消失的 Coding 路由状态码分支登记从 51 收紧到 46。原 FIFO 构建产物与 `computeBuildSourceDigest` 一致（`5a891fed7b8954effedd3af8ad51a68d8afaf98a22cd4d05e2e38c6c1f844900`）。原选择器及 README 必要并集最终 386 文件无失败：3908 个测试通过，5 个跳过（4 个 MiniMax 外部等待、1 个真实 npm HTTPS）。原 native 批的旧 400 断言首红和公开反例保留；仅该文件按已合并合同同步后重验，均为 `jobs 2 / browser-jobs 1 / retries 0`，没有自动重试。55 个浏览器文件全部通过，包括原输入回执、placement 与 busy-feedback；不据此推断旧 CI 性能首红根因。未跑本地全量、未调用付费模型、未推送。旧 `21db` 的远端 Full 属于不同提交，已有首红后重试通过且仍由 Root 审计，不能替代本次合成头的全量证据。

### #1064 与 batch38 主干交点整合（2026-10-26，短合同）

从准确 `fa60410105f9a4a4925dcd2da0fcd776176bb751` 整合已获取的主干 `fc1e03c3cf029a7c54ffd25a5274e1cab4ad6a6d`（共同基点 `4db89e26d6d5740e3002dfcfa868b40876385ded`）。本轮处理七处文本冲突及解释它们所必需的真实调用链：沿原 PrologueRunStore 的恢复解释器保留 Memory/原输入隔离和末尾 Usage，结合 main 的私有事实集合与受控变更方法；Coding 采用 main 现行稳定错误码判断，同时保留原输入信封、同键重发及实际请求助手回归。安全不变量与 security 用例取合同并集，不丢任何一方已成立的拒绝证明。

复杂度审查结论：当前需要的是同一主人上的接线合并，没有新增存储、锁、恢复解释器、状态表或配置的必要。主干其它已自动整合功能保持其现状，不扩为重写 batch38。Memory 权限、原件不可重放、关闭最后事件仍记账是不可配置边界；不改 SDK 版本、发布、真实 Home、CI、阈值、重试或超时。

资源沿原工具在新 main 真实基数测量，只迁移同一已批准基础功能的精确净增，不沿用旧绝对上限或余量；超出该授权时保留红证据并报告。按原机器槽协调整体构建与浏览器批，使用 jobs2/browser1/retries0 跑交点和双方相关 README 必要集合、严格类型、边界、API、准确新 main 健康和资源门。此代理不跑全量、不操作远端 CI、不推送；旧 Full 和此前 386 文件证据保留，不能称为本轮通过。Home577、App/CLI 树保持不变，最终聚合与验收由 Root 继续负责。

合并保留 main 的新 AGENTS 巨单元规则，PARALLEL-DEVELOPMENT 无改动。PrologueRunStore 的历史记录仍由原 `restoredSessionRecords` 解释，再写入 main 的私有集合；外部变更改走 main 已有的 `rememberRun`、`withSessionHeld`、`invalidateSession` / `reloadSession`，不复制恢复规则。Coding 保留 main 的稳定错误码判断和 `lostAnswer` 夹具，同时保留原初始/补充输入信封、同身份显式重试及真实请求助手的网络/坏响应回归。安全表按各自事实行合并，security 命令保留全部原用例及 main 新增三份 local-tools / runtime-scope 回归；无重复或丢项。

首轮资源门明确拒绝已保留：准确 fc1 上 Workbench `1125074 → 1128267`（+3193 B），Coding `289017 → 289629`（+612 B，保留 main 的对象/稳定码 guard，比旧 compact 写法多12 B，仍低于原已批 +717 B）。只登记上述实际起点/终点，删除已消费的 main pair；其余29资源与 main 相同。原 `--update --base fc1e03c3cf029a7c54ffd25a5274e1cab4ad6a6d` 冻结31资源共7,552,240 B，随后原整体 build 刷新门禁脚本对应的构建指纹，最后资源门通过。

本轮有界工程验证：两次原整体 build、根与 AgentHost/Coding 生产严格类型、七冲突中的三份 TypeScript lint、包边界、75份 API 快照及准确 fc1 健康通过。快查 baseline 仅由原 `--update --base` 同步主干已有下降与条目迁移，未手拼数字或增改 giant exception。AgentHost/Coding README 必跑并集和原输入/恢复/权限/MemoryUsage 交点共87文件491项通过（84 native文件488项、3 browser文件3项），均为原 runner 的 jobs2/browser1/retries0，无失败或跳过。没有为通过修改生产分类、用例断言、超时、重试、CI 或阈值。原始构建、资源首红/最终、类型、健康与测试日志为 `/private/tmp/foundation-batch38-*-20261026.log`，明确用例集合为同前缀的 `necessary-tests-20261026.txt`。本轮没有跑全量、操作远端CI、触真实 Home 或付费模型；旧Full、Home恢复旅程和最终用户验收不能由这87文件代替。

### #1064 原 611 提交的完整 CI 结果与测试接入修正（2026-10-26）

原 Full run `40230564201` 已结束：16片中12片成功、4片失败。原1506文件排除29份macOS专用文件，Linux实跑1477文件；1469文件首跑通过，4文件仅在原一次重试后通过，4文件最终失败。重试才通过的是 configured-text、assistant-typed-questions、coding-action-cards、coding-model-controls，保留首红；最终失败的是 assistant-executor、coding-queued-round、coding-question-card、interaction-no-crosstalk。不能把重试通过写成首跑全绿，也不从文件汇总推断内部跳过数。普通 run `40230567097` 的 Verify成功；非必需产品子集2仍因assistant-executor失败，Linux probe跳过。旧Cloudflare问题仍未核清，不进入合并队列。

两份native文件已按现行生产合同同步：assistant-executor的无签名样例插件显式传入空hostIds，不获得内置插件身份；coding-queued-round按既有coding.waiting/409拒绝第二次发送，进一步核验机器码、没有新Run、没有第二次排队且原Session仍为queued。生产权限、状态码与执行行为没有修改。原runner jobs2/browser1/retries0定向两文件16项通过，日志 `/private/tmp/molis-foundation-611-runtime-contract-fixes-20261026.log`；这只证明本机修改后的两份用例，原611远端失败记录保留。

两份浏览器失败仍待定位：原日志出现Runtime.releaseObject/Runtime.callFunctionOn超时；本机故障探针证明清理异常可以遮蔽输入异常，最小错误传播修复正在验证，不能据此宣称CI根因已解决。未增加超时、重试、隔离或跳过，未修改CI门禁。

### #1064 与 batch39 主干交点整合（2026-10-26，短合同）

从准确 `45c534d6b7f04fb251738a50d45f51f9ce294e48` 建立独立工作树，整合已核对远端的 main `b3bac731b9d0f933577a21f0d2aec1feb001cffd`（#1307）。目标仅为 Memory P0 现有 Foundation 与 batch39 的同主人接线可组合；旧 Foundation 树、其它代理未提交文件、冻结 B1 工作树和正式 B1/B2 规模报告保持原样。本轮不改变 SDK 或 Memory 业务范围，不将已记录的规模时延失败写成通过。

复杂度审查：这是既有合同交点的常规整合，复用原 Owner、原件、删除协调与插件装配；不新增缓存、状态台账、恢复解释器或跨仓合同。必须保留 main 的 project_runtime 登记与公开测试 fixture，同时保留 Memory 的可信本人/原调用者、Coding 初始输入与 Assistant 同一原件、撤权/取消拒绝和删除后不复活。两份 Coding 等待测试统一沿已合并的 `coding.waiting` / 409 合同，继续断言拒绝不产生额外 Run、不重复排队且原 Session 状态不变。删除进程测试从当前公开 fixture 取得插件 Store，仍以非空个人/项目记忆证明删除边界。

允许路径是本次真实合并交点及其必要文档/测试：原五处文本冲突、自动合并的调用链与 owner 装配、相关 README、现有健康/API/资源快照和本节。资源只迁移原同一已批功能的精确净增：Workbench +3,193 B、Coding +612 B；以准确新 main 的实际基数和原工具复测为准，不借用余量、不改门禁判断。超出上述增长或发现安全、公开合同、写主人变化时先报告 Root，不扩设计。

先完成静态合并与用例清单，整体 build、browser 与 native 均由 Root 安排机器时段。验证沿原命令与公开生产链：根/Host/Agent/Coding 严格类型、API/边界、准确 main 的健康与资源门，相关 README 必跑并集，以及 Original 输入、Assistant 原件、可信调用者、删除链、project_runtime 装配和五冲突用例；runner 固定 jobs2/browser1/retries0，不放宽断言、超时、重试、CI 或阈值。仅有效验证后可本地提交，不 push、不合并 PR、不跑全量、不付费调用模型；最终聚合、远端 #1064/#1101 与真人验收仍由 Root 负责。

本轮合并 checkpoint 为 `d1b7be5f92674fb85b182fe87a7a08e97ee61cd6`，两父包含准确 b3bac main；随后顺序带入已审的 CDP 清理错误保留 helper 与永久故障回归，对应本地 `1811cc1270c70afaab44fed402590b4c175cad36`、`14b0dd138636c763f340080ab470913ef10d5399`。主干已撤销的 `openLingguangStore` 插件包导出不再被两份新 plugin-frame 回归使用，统一取主干公开测试 fixture；没有修改旧工作树或重新添加存储开口。

准确 b3bac 的健康、75 份 API 快照、根/Host/Agent/Coding strict、包边界及原资源门通过。原计量确认 Workbench `1127729 → 1130922`（+3193 B）、Coding `289017 → 289629`（+612 B），其余29资源与 main相同；原 `--update --base` 冻结31资源共7,513,524 B，并只同步本地快查的主干条目迁移与真实下降，不增改门禁或 giant exception。冻结离线安装、原整体 build 与最终增量整体 build 均通过，最终源码与安装构建指纹一致；现有 xterm 导出警告保留。

原选择器、相关 README 必跑、前批交点和本轮冲突的必要并集在上述实际源码上一次执行：269文件全部首跑通过，其中240 native、29 browser，共2780测试、零失败、零跳过、零重试，原 runner 固定 jobs2/browser1/retries0。覆盖两处 Coding 等待拒绝、非空记忆删除进程16项、原调用者16项、project_runtime登记16项、plugin-frame输入/回执6项（含新增故障保留）与readiness2项。原始日志与明确输入集合留在仓外 `/private/tmp/foundation-batch39-*-20261026.log`、`/private/tmp/foundation-batch39-necessary-tests-20261026.txt`。这仅为本轮有界集成工程及所覆盖自动化路径证据；未跑全量、未碰真实Home、未调用付费模型、未推送或合并PR，原CI首红、Cloudflare疑点、显式召回规模时延失败与最终产品/用户验收均不因此改变。

### #1064 最终 CI 与关闭投影交点（2026-10-26，诊断中）

准确52c普通CI的14项通过，Linux probe按原配置跳过。Full40238651435已经结束：16片15成功、1失败，原1516文件扣除29个macOS文件后，Linux1487文件中1481首过、5仅原一次重试后通过、1最终失败。最终失败为interaction-no-crosstalk：首跑AC-05/AC-08两处Runtime.releaseObject超时，第三处原输入Runtime.callFunctionOn与清理releaseObject同时超时，新withPoint已保留两者；原重试仍失败。仅重试通过的五文件为coding-input-receipts、content-editing-regressions、coding-question-card、alchemist-workbench、stream-text。成功文件stdout未完整保留，内部条件skip数量未知，不能称Full零跳过。全部16片原日志已核，不新增重试/重派Full，不以普通Verify宣布超时根因消除。

下一步先缩窄证据：ChromeHarness在发命令处创建原超时Error，保留调用栈，超时时附实际单调钟经过时间和原限额，区分调用位置与定时器是否被阻塞；不改超时、重试、调度、CI、命令或产品行为，不记录参数/页面数据之外的新正文。此诊断只补原错误上下文，不能作为修复通过证据。

独立静态审查还指出真实system-agent-service先释放MemoryHost账本，随后Adapter才shutdown/flush使用回执，存在晚到投影失败；SDK原Run事实仍在，重读Run可补账，不能说永久丢失。先核停止新业务、Catalog借用、在途投影与失败重试的实际链，再沿原主人修复；不得仅移动close而开放关闭期间新业务。此处尚未实现/验证，也不代表完整P0验收。

关闭投影短合同（在独立实际调用链核对后实施）：沿MemoryHost同一实例增加内部stopBusiness，同步停止普通业务/provider及后续学习/维护入队；业务活性同时服从LocalHost原lifecycle，继续复用现controlledMemoryService，不能绕过授权。账本和原映射保留至原Adapter shutdown与usage.flush成功后才最终close，成功才移除实例。SystemAgentService失败沿原closing重置/显式重试及Home owner持有，不另建关闭状态机。可信recordMemoryUsage只向仍未最终释放的原实例投影：保留actor/个人Assistant身份及实时projectExists检查，await后同步核原实例仍有效再settleUses；普通业务停止不等于已经发生的使用事实失效。删除/遗忘、去重及单调投影原规则不改。

已核Web Catalog在agents及home-plugins都关闭成功后才close，现runner借用可在Agent排空期间工作，不增加Catalog特权口或换库。生产允许仅memory/memory-host.ts与system-agent-service.ts及必要同职责接线；验证在现system-agent-service、security-invariants-home-storage-host、prologue-memory-run-context、memory-use-receipts等原用例加入真实临时Home/SDK使用/真实sink组合的在途回执、停止态、项目删除/遗忘及close失败原owner保留重试。重启先读账本验证，不能先读Run补账后自证。没有模型实付/真实Home/存储格式/SDK修改。源代码修正前已保留52c原失败和独审结论，尚未验收。


关闭投影后续实现与有界验证：按上述短合同沿原两主人完成修正，后台学习/维护完整职责仍在memory-host同文件，只从过长注册函数移出；没有新模块/格式/策略。原整体build、Host strict、新增测试strict、10直接文件112项原runner零重试通过；真实临时Home/SDK/本机HTTP/原sink跨关闭排空后，第一次打开Ledger即见唯一response-observed记录，遗忘记录不复生。真实项目删除、await后的原Host失效、Adapter拒绝关闭与原DatabaseSync.close失败重试均保留原实例与Home owner。Root已独立核生产与测试diff及原日志。

诊断版ChromeHarness的原interaction-no-crosstalk文件本机4/4、零重试通过；本机未复现Linux失败，不能把新增调用栈/实际elapsed上下文称为超时修复。当前源码的原test-kit strict、75份API、准确b3bac健康、边界、全部原资源门及secrets通过，构建身份与当前源码相同；局部验证不能替代下一提交的完整CI或最终用户验收。日志索引为仓外molis-foundation-52c-memory-drain-*、molis-foundation-52c-close-cdp-*、molis-foundation-52c-cdp-stack-diagnostic-20261026.log，既有首红不删除。关闭修复与诊断仍合入#1064，不另拆PR。

独立复审已核关闭、实例与Catalog顺序，未发现新增生产P1/P2。失败边界仍沿旧合同：Adapter或Ledger的close抛错会保留原owner供显式重试；usage sink自身的I/O拒绝仍记录memory.receipt_unrecorded，flush只等待已接受队列完成，不保证每条投影成功，不能扩大为任意投影失败都会使close失败。本轮修复的是过早关闭账本，不增加投影持久队列或自动重放。


### Foundation batch40 主干交点短合同（2026-10-26，整合前）

#1064的c615在原集成Full运行时，main已到2b3dc51de（#1308）；真实合并状态CONFLICTING，因此普通PR CI未启动。保留c615源码树和运行，在新隔离树按十个实际冲突整合，不取消旧诊断、不把新主干当作已验证。

保留主干Home snapshot/安装卸载/插件生命周期、公开声明、样式投影及更严门禁；同时保留Memory采用ledger4、可信原件、调用者隔离、严格来源和本轮关闭排空。主干final103-bridge是独立旧基过渡包，不是SDK主干祖先，不能猜测兼容。已对照公开verifyNodeStorageContents及实际inspection/verifier：已合#107干净源1cc80b与合并ccaf整树相同，具同形口与正式103/104验证实现；#108对这几个验证/inspection入口未改。Foundation采用准确已合#107包，不依赖仍待性能验收的Draft108；App后续集合读取仍在#1101采用108。主干bridge仅按其LKG记录保留，不装配第二执行SDK。

Home snapshot沿原Home owner、私有复制payload、原Home keyRoot认证、逐文件fsync与manifest/rename原链；其manifest+data+sealed目录且不含原key，不等于Memory recover-home要求的同历史完整T0/T1停写工作副本。本刀只同步边界说明并保留两套原消费者旅程，不新增snapshot解封、归档转工作副本、路径重定位或新恢复机制。

允许仅实际冲突及其必要现有接线/声明/文档/采用记录；资源精确对比2b3主干和同一已批功能，不能带通用剩余额度；CI沿主干新增内容并保留已批准Node24.14固定，不改门槛/超时/重试。先build/严格/公开API/准确新基health/边界/原资源及必要交点集，SDK采用加原Home snapshot真实负例、Memory采用/关闭/恢复及权限回归。源码最终冻结后再推动该新提交的既有CI，上一头失败和只重试通过保留；所有未跑项仍待验证，不操作真实Home、不发布。


#### Foundation batch40 合成边界与 c615 Full 结算（2026-10-26）

c615 的 [Full 40244770783](https://github.com/molis-ai/molis-work/actions/runs/40244770783) 16片及aggregate成功：原配置排除29个macOS-only后，1487个runner文件中1486首轮ok、1个仅原一次重试后ok、最终失败0。首轮ok含5个全skip文件；8文件摘要共有14个非pass项，成功stdout未保留，不声明零跳过。interaction-no-crosstalk首过4/4；coding-input-receipts点击发送后清理releaseObject超时，经过1779ms、原限额1000ms，原retry通过，根因仍未知。Root已独立核对全部编号结果、原错误栈和重试摘要；没有改变时限、重试或断言。

本次与main `2b3dc51ded348325edbf135a13c195ba89fba602` 合成保留原审批恢复、快照验证、插件样式门禁及全部安全行；依赖采用已合SDK107的原包，不带仍待性能验收的108。SDK107的wait清除不会新增Foundation消费者：此处唯一purge是Index未登记的新会话创建回滚，尚未发出ref、启动Run或绑定业务wait；已登记Session删除仍须随App原wait-ID持久计划成套交付，不能宣称MEM-40已在Foundation完成。

新主干snapshot输出是`manifest.json`与`data/`载荷，不带原Home密钥，不能直接作为recover-home的完整T0/T1工作副本。本次不新增解包、补密钥或第二恢复流程。合成后补原离线快照真实SDK正反例、未发布创建回滚与cleanup失败、审批/等待恢复、Memory原件/回执/关闭交点；再核最终头的完整CI及原门禁。c615绿色不替代合成头验证，旧Cloudflare访问待定与历史失败仍保留。


batch40本机合成验证：原frozen/offline安装、整体build、root/Host/Agent/TestKit strict、75 API、boundary、准确2b3 health和主干plugin-styles通过。README必要并集346文件首跑343过、3首红，10个browser文件，零retry；3016项摘要中3012 pass、3 fail、plugin-sandbox-network原opt-in缺1项。两个接线问题已按当前合同修正：未发布Session撤权回滚保留最小purged决定，断言原ID、无secure body、Index空、重开不可恢复且邻近已接受Session可用；snapshot原fixture用既有受限Memory配置，各root仅其固定actor/user scope，实际write/readback均绑定同可信身份。真实SDK快照认证24项原正反例已通过，不能用fixture首败否定或替代这组证据。

资源按新main实测且仅同一已批功能迁移：Workbench1129446→1132639（+3193）、Coding289062→289674（+612），其余资源不变。原更新器仅写这两数字，未携带旧绝对上限或余额。原整体build再过，源码与产物指纹一致；仅补原3失败文件185项全部通过、零retry，未重跑346。最终准确主干健康与原资源门通过。现仍待最终提交的普通CI、Full及已记录外部阻塞核清，不能以本机集合替代它们；未合并、未发布。

f9e5b4fb 的普通 CI 40251451657 在 Package boundaries（job 121344061019）首红：test-kit 原超时测试仍精确匹配旧错误字符串，拒绝新增的 `(elapsed 50ms; limit 50ms)` 诊断。仅同步该测试与注释，严格核对方法名、数值 elapsed、精确 limit 50ms 和调用者栈，保留原 150/50ms 时限、响应小于 2000ms、表达式截断小于 400 字符的断言；生产、CI、重试和超时不变。固定 Node 24.14 下单文件 19/19，随后原完整 `pnpm workspace:verify` 退出 0（test-kit 55/55、owner/registration 12/12、包边界无错误、工作区按原缓存规则构建），零跳过。此前本机只直接跑过边界扫描，未覆盖这个完整命令，本次补齐；原 CI 首红保留，尚不代表远端重验通过或自然 CDP 超时根因已修。

#### SDK 提前关闭失败后保留原 Run 回执订阅（2026-10-26，有界工程验证通过）

独立审查在 Foundation `291e169be` 确认关闭投影的遗漏分支：SDK107 的 `parkWaitingRuns → pendings.readByOrigin` 在停止与取消 Run 之前可因真实待答密文损坏拒绝；Adapter 的 finally 却已经退订。此时在途模型响应仍能产生原 `memory-context`，但 App sink 不再接收，重试仅排空已有队列。此前 Adapter.close 入口 mock 与已结束 Run 的用例不覆盖此路径，不能当成该故障已验证。

最小修正沿原 `PrologueAgentAdapter.close`：只在 Runtime.shutdown 成功返回后退订；失败仍等待已接受的 timing/usage 队列，但保留原订阅、MemoryHost 及 Home owner，由原明确 close 重试完成。不是重新订阅、重读 Run 补账、自动重试或新关闭状态机；既有 sink 自身失败语义不变，不保证任意投影 I/O 失败都阻止 close。只改 `prologue.ts`、原 `memory-agent-runs.test.ts` 与本 spec；不改 SDK、格式、权限、CI、门禁或预算。

验收先用真实临时 Home / Node SDK / loopback HTTP：Session A 真正等待 ask-user，Session B 携记忆派出后保持响应在途；仅破坏 A 原 pending 的密文认证字节，使第一次 close 从 SDK 内拒绝。恢复原字节后放行 B，通过 HTTP 完成与原只读 recovery.inspect(B) 的持久终态等待，不先 adapter.read(B) 补账；明确重试 close 后首次打开 ledger 即见 B 唯一 response-observed 与 lastUse，失败期间 Home 排他仍拒绝竞争 owner，关闭重试不增加模型请求。保留同一反例红绿，整体 build 后跑原 runner 定向与 Agent Host README 必跑；无真实用户 Home、外部模型或完整 P0 验收声明。

真实反例与先红记录：首轮按裸 kind 寻址失败 ENOENT，只是夹具错误；SDK ScopedStorage 的实际归属目录为 `records/io.molis.work~pendings` / `io.molis.work~runs`。修正路径后，未改生产的第二轮已证明原故障：第一次 close 因 `STORAGE_RECONCILE_REQUIRED` 拒绝，恢复原字节后 B 的持久 Run 为 completed，明确 close 重试后首次 ledger 的 lastUse 仍为 undefined，败在 response-observed 断言。仅移动退订后同一交错通过。新增测试 strict 另发现沿旧夹具的 business createSession 缺 role_id，已明确传入 helper；未放宽断言，最后原文件 6/6、零跳过通过。

最终生产差异仅成功分支退订，finally 仍排 timingCommit 与 usage。原整体 build、Agent Host strict、测试 strict、准确主干 `2b3dc51de` health 均退出 0；README 必跑与关闭/恢复必要并集 27 文件 176/176 通过、零 retry、零 browser。之后只将 try 改为正常多行并补原 build/指纹，没有重跑已绿并集；独立只读复审确认该 P2 在此范围内关闭，无新增确定阻塞。日志为仓外 `molis-foundation-291e-sdk-close-{red-first,red-second,green,file-final,related,types,test-types,test-types-final,build,build-final,health}-20261026.log`，首路径/类型失败保留。此为真实临时 Node/SQLite/loopback 的有界工程证据，未修改 SDK、未提交推送、未跑全量或外部模型；App 合成与最终验收仍由原任务继续。


### 2026-10-26 Foundation 合入 batch-41：读取合同与原失败保留

短合同（实现前）：将 #1064 的 `1f124ddd2` 与 main `29f1ffd4` 合成，仍由同一 Agent/Host/Memory 主人执行，不改变首期范围、存储版本或授权默认。双方分别在 `agent.run.read`、`agent.session.read`、`agent.run.wait` 的 @2 改了输出形状；按 `docs/system/CONTRACT-CHANGES.md` 阶段一，合成三个读取口为 @3，拒绝旧 @1/@2，能力 id 不变。start 保留 @2、subagents.list 保留主干 @2、inputs.send 保留 v3@3。沿用主干严格嵌套 schema，保留 Memory 的可选 original_input 和开放 Context 字段，不能删除正文来源、contexts/selected/retrievals/recording_error 或信任输入 source:person。

允许改动仅为本次六处合并冲突、当前调用说明、原 Agent/Context 针对性测试及由原工具生成的合同快照；保留安全测试双方并集。原已批 Workbench +3193 B 与 Coding +612 B 只迁到准确新主干的精确基点；主干已经消费的增长不叠加，资源值须由最终 build 实测后更新。验证三个读取口不让旧版本进入 Runtime、原件和完整 Context 经真实入口保留、错误嵌套字段仍拒绝，再跑必要集成、原门禁和最终 CI/Full。

1f 普通 CI 40260900069 成功；Full 40260896732 保留 1503 文件中 6 首红、5 retry-only 及 crosstalk 原重试仍失败。一次原 AC-05 本机观测通过，只证明该次路径；同步插件查询造成 632–795ms CDP 等待。离线 CPU profile 显示固定参考 schema 重建约占总采样 0.92%，不据此添加缓存或宣称 Linux 根因关闭。旧失败、Cloudflare 原因/影响及后续实际验证仍待闭合。

本轮另一个有界诊断变更：原 ChromeHarness 命令超时时，仅在 Error.cause 加入该命令等待期间的 Node 进程 CPU、主事件循环 active/idle 三个毫秒数，用于区分进程繁忙与对端未答。沿用原计时器、消息长度和原调用栈；不加轮询、额外 CDP 请求、重试或正文输出，不改 CI 步骤、1000ms 清理期限或判定。原 socket 协议用例检查数字可读及原超时仍发生；此诊断不能单独证明根因或把失败算通过。

用户本轮决定：暂不恢复 21db 被人工取消的普通 CI；暂不查看 Cloudflare 私有构建日志，原因和影响保留未核清。该决定不作通过证据，不重新申请同一访问。

实际验证（batch-41 本地合成，尚未推送或合并 main）：冻结离线安装、整体 70 包 build、Agent/test-kit 原项目类型检查、公开 API 检查及原动作快照生成均通过。原 runner 13 个必要文件、3 个 browser、jobs2/browser1/零重试，95/95 首轮通过，含三读版本拒绝、实际 HTTP 原件、SDK Context/回执、关闭失败恢复、crosstalk 4 例、模型控制和 socket 协议；不替代 Linux Full 或最终产品验收。独立静态复审曾发现新增 Context fixture 的 outcome/字段不完整，运行前已按公开类型修正为 ready、完整 basis/parts 并加 satisfies；修正后无新增确定 P1/P2。

资源只读报告独立对照 29f 的实际预算：48 项中仅 Workbench 1,139,387→1,142,580（+3193）、Coding 289,062→289,674（+612），其余相同。先记录合成提交使准确 main 成为祖先，再用原 updater 和 `--base 29f1ffd4` 迁移实测预算并完成门禁；当前不把尚未执行的准确门记作通过。

额外临时测试源码 strict/noEmit 实验未通过，保留两次原日志：初版遗漏 JS 输入和当前 Node API 的 lib；按实际 JS/ES2024 输入修正临时配置后仍有 27 个诊断，位于动作快照 JS 推断、既有动作夹具的结构/负向输入等。未修改仓库 tsconfig、降低 strict 或放宽运行断言，也不宣称该额外检查通过；上述生产项目类型与原运行测试是分别执行的事实，不作相互替代。日志前缀 `/private/tmp/molis-memory-foundation-batch41-`（install/build/focused/agent-types/test-kit-types/api/actions/assets-report/test-types/test-types-v2，20261026）。

合成提交为 `d92f2f918e2112d09de48fb1953ea96015915c1d`。其后原资源 updater/准确 29f 资源检查、`workspace:verify`、准确 29f health 均通过；按原 health 工具只降低本地快查，未改变检查逻辑或阈值。`git fetch origin main` 仍为 29f。后续推送新提交沿原 CI/Full 配置验证，不恢复用户暂缓的 21db 那轮；截至本记录，尚无新头远端通过证据。

### 2026-10-26 Foundation batch-42：可达性同步读的重复库校验

本地最终实现核收：整体70包 build、Local Host strict、Projects 原类型检查、公开 API、准确 `29f1ffd4` health/原 updater 与48项资源门通过；本次不改门禁/例外，Catalog 方法数保持40。最终原 runner 12文件140/140首轮通过，含撤权/重新同意、版本及schema损坏、缺失项目、写前撤权、Reference、页面恢复及crosstalk4例；零重试。Root逐差异复核及最后增量独立评审均未发现新增确定P1/P2；不替代新提交Linux检查或产品整体验收。

失败与诊断保留：新增用例前的原单文件完整运行曾在前两项通过后触发 Node24.14 原生 `InternalCallbackScope` 断言，新增用例尚未执行，原因未明。之后仅筛选新增MEM-42三例，得到2通过/1预期失败（一次可达性两次开库校验）；实现后上列原12文件中该完整文件18/18通过，不能据此关闭首次原生崩溃原因。两次red均走原runner的独立临时Home，没有直接Node绕过隔离。

Coding另执行一次被动连接观察：对象为b60加本片最终候选，原8例首轮通过；46请求均有完整双端响应，未复现请求级ECONNRESET。6监听端口互异、12存活连接正常复用；12个客户端收尾 `UND_ERR_SOCKET` 都在响应完成与server关闭之后，不是失败fetch。两份日志正常退出、无可检测截断或观察异常；关闭API事件不等于t.after开始。探针有时序扰动，本机未复现不能关闭旧CI失败，也不能与crosstalk合并归因。原件前缀 `molis-memory-coding-reset-probe-20261026`；最终验证日志前缀 `molis-memory-foundation-b42-final-20261026`（对应build/focused/host-strict/api/health/assets，实际文件以各步骤名置于日期前）。当前尚无本片新提交的远端验收结果。

实现收束：初版新增 Catalog 转发使现有巨大类方法数由40增至41，原准确主干 health 门拒绝。采用同一合并查询替代 Catalog 原 `listHiddenPlugins` 薄转发，并迁移它的实际调用者；原同时取成员与隐藏列表的 UI / Reference 读取共用这次结果，只需隐藏列表的调用者读取结果的 hidden。模块原独立 query 仍保留原合同，存储显示投影仍不得作授权。包含这些直接调用者的最小迁移，不引入可调用字段躲避计数、不登记巨大类例外、不改变门禁。页面写后返回仍保留已提交操作的 plugins 结果，随后读取当前 hidden。

最新 b60 的普通 CI 与 Full 都为 success，但原日志核收为1511文件、1509首轮accepted、2首红经原retry1通过：crosstalk仍2/4首红，cleanup CDP延迟1587/1303ms超过原1000ms，新增CPU/事件循环诊断表明本Node在该时间窗持续活动；coding-original-inputs另有7/8和ECONNRESET，根因尚未知。两者不合并归因，旧Cloudflare原因仍按用户决定未核清，旧21db普通CI不恢复。

先收窄已证实的实际重复工作：一次同步projectReachablePlugins依次取hidden与plugins，二者各调registry.alwaysOn，现役Home库因此完整打开、BEGIN、版本/实际与参考schema校验、读同意/安装、close两次。现有storedProjectPluginMembership仅供显示，禁止拿来授权；不能复用它，也不增加全局/请求级授权缓存。

本刀短合同：在Projects现有同步query窄口增加projectPluginMembership，沿用既有ProjectPluginMembership形状。Module局部只读取一次alwaysOn，供原成员派生及hidden过滤共同使用；Catalog只转发，reach只消费同一同步结果。保持先alwaysOn/schema检查、后项目读取的错误顺序，保持personal、stored、排序、outside-build和嵌入插件语义。局部结果不保存到实例，不跨await复用；live admit和beforeEffect仍各自即时重读。硬边界与可配置策略均不变，无新包/缓存/配置/界面旋钮。

允许修改现役Projects合同、Module的service/query接线、Catalog与reach调用、对应README及原安全/调用方回归；公共快照由Root原生成器刷新。先用真实临时Home的被动连接/版本读计数确认现状两次，再验证候选一次；同意撤回/恢复在下一次读立即生效，随后schema变坏仍拒绝（包括不存在项目时不能降级个人fallback），原异步撤权用例仍零写入。统一build、类型/API/准确父门禁、原定向回归和原crosstalk路径测量后评估。这里只承诺减少真实重复I/O，尚不宣称已定位/修复Linux超时；保留原1000ms、重试和全部断言，ECONNRESET独立诊断。


### 2026-11-04：防腐后恢复 V0 的本地整合合同

**目标与范围。** 本轮完成目标仍为 §9.1 的 P0-A＋P0-B，不以换包、分类界面或局部测试结算。用户本轮明确授权本地实现、文档同步、定向验证及并行子代理；提交、推送、合并、发布、Full、付费调用、真实 Home 和私自切换 vendored SDK 均未恢复。旧资源批准只覆盖原资源和原改动，不能当作新增长额度。实现不使用 Terra；常规实现与明确回归用 GPT-6.1 Sol / High，跨仓恢复、权限边界及关键独审用 GPT-6 Astra / Ultra。

**已核事实。** 本轮 fetch 后 Molis origin/main 为 `a4aec93525c27ffcabf0701602488d1dd1c5a699`，Prologue origin/main 为 `ccafbb74fb9db0e3a124ec502c57291677487e23`。Molis #1064 已合入；#1101 的现存候选为 `2b38b5f5fef4bf70617c3c05b22b6d446771d693`，SDK #108 候选为 `4ee5b9121d45c5d376ea653de3403170c9b337c6`，均不能据此称为最新主干整合完成。原临时整合与验证工作树不在原路径，记录仍可作定位线索，但未经找回核对不能当作现有证据。当前 main 已具备基础 Memory 写入、条件修改、候选、形成与回执接线；新的分类管理和场景闭环按下表补齐。

同日后续 fetch 的 Molis main 已到 `5a7e29ab81a8eedda1e0890da1a824522567f5bb`，新增 #1744/#1745 的路线书认领与归档整理；Memory、Home 恢复及 SDK 包没有变化，Prologue main 仍为上述提交。新的本地整合树以该准确 main 建立，原 39 项本地改动按白名单逐字保留；已有 a4 基底的行为证据仍只声明其实际覆盖，新主干整合构建尚未运行。认领板及最新评论已只读核对，Memory 行没有另一名已登记实现者；本轮沿用户明确的 Memory 本地授权与独立文件归属推进，没有代发评论或改变外部轨道负责人。

**新旧合同对齐。** [现行合同变更流程](../../docs/system/CONTRACT-CHANGES.md)的干净重建决定取代旧库转换、采用脚本及其演练；本轮不恢复 `memory-home-adoption`、`memory-ledger-adoption` 中的旧库转换流程或 SDK 的旧格式采用调用。名含 adoption 的文件若同时承担现行 inspection、maintenance 或 purge 公共桥，必须按职责保留后者，不能按文件名整删。当前历史、撤销、导入导出、归档隐藏保留、同版本恢复零额外模型、删除与遗忘防复活仍属原承诺。旧恢复代码中仍有效的选择、授权和删除屏障须接到现行唯一 Home 恢复主人，不能因为取消旧数据转换而删除这些语义。项目实例和插件安装身份按实际来源合同核对，既不机械复制旧字段，也不放宽隔离。涉及真实合同冲突先记录具体决定，独立工作继续。

| 工作包 | 责任与改动边界 | 前置及并行关系 | 完成证据 |
| --- | --- | --- | --- |
| A 合同与恢复对齐 | 独立核查新建、来源身份、归档、项目删除与 Home 恢复；统筹修改本 spec 和共享合同 | 与 B/C、D/E 核查并行；是涉及来源/存储/恢复实现的前置 | 唯一写主人和调用链清楚；逐项区分沿用、适配、明确取消及待决，不复活迁移链 |
| B 分类管理 | Memory 产品服务、AgentHost 公开薄适配、既有设置页与直接回归 | B1 分页/改类使用当前 SDK；B2 分类读/形成限制、续期和固定批量依赖同一合同；共享文件单写手 | MEM-04、08、09、17、28、29、34、39 对应非空 API/UI，冲突、部分失败、原请求重试与重启 |
| C 场景形成与召回 | Coding/助理可信原件、形成信号、持久候选、读取组合与最终回执 | 接当前 B/权限合同；SDK108 专属接口未获换包授权前明确等待，不做兼容壳 | MEM-07、12～16、24～27、30～35 的生产入口与多 Run 顺序验证 |
| D SDK 与性能 | 现 Memory/Host/装配边界；先核具体依赖与现成本 | 可与 App 独立片并行，包与锁文件只由统筹安排；已停止实验不重启 | 当前字节、授权、版本、排序、预算、回执和取消不变；原规模门实测通过前保持未验收 |
| E 质量与产品验收 | 既有回放工具、冻结样本和原答卷；不另建评测平台 | 零付费准备与实现并行；真实比较依赖最终代码及付费授权 | MEM-36～39；B0/B1/B2 同条件，失败保留、质量不退、总 token 优于 B1，产品实操与用户验收分开 |

**复杂度审查。** 当前必须的是把已存在的 Memory 功能接到新主干的真实消费者，并补齐现行权限、恢复与性能缺口；分类分页优先使用当前 SDK 已公开的 `page/preview/mutateBatch/renew`，不换库、不新增读写主人。P1 历史正文搬迁、通用矩阵设计器、团队记忆与高级召回算法不成为本轮前置。旧采用链已经被明确取消，不作为实施备选。

**B1 首个实现合同：分类分页与条件改类。** 用户在现有 Memory 设置页按场景、类型、生命周期、状态及来源读取实际分页，并对当前可编辑记忆明确改类；当前 SDK 包保持不变。复用 SDK `MemoryStore.page` 的授权查询和现 `setMeta/update` 条件写入；页结果包含条目原 owner、分类、到期事实、继续游标、穷尽/停止原因及真实扫描成本。权限和筛选后无法证明精确总数时返回 unknown，不能按当前页或扫描数冒充全库统计。本人管理在任务读/形成关闭后仍可用，分类不授予权限。游标绑定调用身份、owner 集合、过滤条件和查询参数；旧游标/外来游标不能扩权，每次查询仍复核当前权限。关闭、离页、取消及失败不得把迟到页装入新筛选结果。

改类以原条目身份、expected version 和原操作决定提交，不改 owner、不暗延长期限；后继编辑冲突时不覆盖。重试复用原完整请求，不能把后来输入塞进已开始的操作。不能由这一片宣称 Session 记忆改类、过期续期、分类限制与批量管理已完成；它们仍保留在 B 后续必需项中，不能删减 V0 范围。界面沿已批准分类交互和现组件，不重做设计。

B1 允许修改 Memory 服务的分页/编辑完整职责、分类与投影、Backend；Memory/AgentMemory 公开合同；AgentHost 的 page/元数据薄适配；Host Memory 动作与 HTTP；现 Memory 设置页、对应词典样式及相关回归。存储/schema/ledger 版本、vendor、锁文件、项目根及 Home 恢复不在 B1 范围。API/动作快照由统筹按现工具生成，不手填快照；资源先实测再按原规则处理，不先抬上限。

先做非空真实 Node SDK 的分页/过滤/游标串用拒绝/当前授权/改类 CAS/原请求重试/重启，再做真实页面的筛选翻页和编辑；定向用例按机器槽安排，保留失败。最终完整工程门、真实模型对照及用户验收均仍待完成，本轮没有运行 Full。


**首轮核对后的准确依赖。** 当前 main 使用 SDK #107 的 `1cc80b05` 包；公开声明已有 `page/preview/mutateBatch/renew`，B 的分页、条件改类、续期与固定批量不需 #108。#1101 对 #108 的准确依赖包括 `listScopes/readObservations`、`config.memory.readCache/modelOrigin`、`AuditSink.memoryPhase`、`SessionOpeningReader/readOpening`、队列 `beforeCommit/signal` 及实际出网前来源复核；不把这些接口偷偷放进 B1，也不为不换包加可选兼容壳。完整 V0 仍须收束这些依赖。

E 的可恢复事实：Git 仍保留 B1 生产 `f6b2ff4`、Q0 工具 `5e47ed2bc`、原 attachment-order SDK 包、16 条冻结序列及独立标签；基线汇总指向的 raw/compact/scale 原路径均已缺失。汇总不能反推原模型答卷。冻结 B1 只注入 App 时钟，SDK 壁钟与已采用 Date mock 的 B2 不同；用户此前批准的同模拟时间修正仅限本地测试工具和零付费核验，原产品、SDK、样本、标签、预算与 scale 测量不改。重新采集仍需另获付费授权，新批不得覆盖或冒充旧答卷。

A 的待复现问题：现 `restoreHomeSnapshot` 校验当前格式后发布快照，静态调用链尚未见合并目标快照后发生的 `memory-forgotten`、来源抑制及 Session/项目删除决定；先准备当前公开入口的实际反例，不将源码判断称为已复现。后续修复应在现 owner/lease、恢复日志和暂存中处理较新的删除事实，复用 SDK 冷检查及定向 purge；不建立第二恢复状态机、不直接编辑密文。`data_instance_id` 和本人 Knowledge 来源关联不同于旧库转换；是否需要新字段、准确当前版本及消费者，由该合同核对后一次冻结。插件重装的安装代风险仍需沿卸载、队列和 Session 清理核实，不能仅凭缺字段判漏洞。

本轮隔离实现以当前 main 新建工作树，分类服务/合同由 B 单写手，恢复反例/合同由 A 负责，评测工具由 E 单写手，本 spec 和最终集成由统筹维护；不共享构建产物，不并发构建。工具准备固定 Node 24.14.0 / pnpm 11.9.0，首次裸 pnpm 版本查询因自动下载失败终止，未产生测试结果；后续使用临时固定路径，不修改系统运行时。

**E 离线工具的本地结果。** 现报告按 arm/window 已披露最终注入 token 缺测，但 layer/arm 汇总只有已知小计，失败或未执行任务可能被误读为零注入。真实报告函数的反例确认此缺口；本次只为同一层级补 `finalMemoryUnknownEvents`，保留成本公式、原行、失败、部分答案和请求次数，不推算缺失用量。修正及一项行为回归已整合进本地 V0 工作树。固定 Node 24.14.0 / pnpm 11.9.0 的整体构建通过；原 runner 的 evaluation、sequence、baseline、report 四文件合计 21/21，jobs1、零重试。首轮因沙箱禁止 loopback 监听而未执行实际测试；仅补本机监听权限后的原命令通过，首失败日志保留。此结果覆盖脚本模型、真实 SDK/Node 与本机 HTTP 的评测链，不证明真实语义质量、规模性能或用户体验。

B1 的同时间工具补丁已在独立冻结参考副本验证，时钟取原协议值、首次 await 前取得独占、只释放本次拥有的时钟且等待 Adapter 关闭；默认路径及 scale 不启用模拟时间。固定旧生产 `f6b2ff4`、Q0 工具 `5e47ed2bc` 和旧 SDK `753dbae8` 的独立安装/构建核对通过，产品源码无改动；真实 Node/SDK 的 `ttl-shift` 在冻结到期前 App/SDK 均可用，到期后均不用于任务，重开仍过期。一次本机脚本模型请求走通 Host，付费调用与 scale 测量均为零。模拟 Date 下 SDK Run 的时间戳差不是实测响应时延，不能拿该值证明性能；本次没有改主任务计时起止或 scale 口径。原完整模型答卷继续记缺失，新批结果不得冒充旧答卷，也不据此宣称真实质量或性能通过。

**B1 正式类型与动作版本。** 正式记忆允许六类，自动形成输入仍是原四类，自动批准仍只允许原低风险两类。现 `write` 的重复项路径可以返回本人已改成 habit/project-decision 的同文正式条目，因此不能把其输出继续限定四类；共享正式条目输出统一六类。按现行不留旧合同版本的流程，`memory.recall` 1→2、`memory.list` 2→3、`memory.write` 2→3、`memory.change` 2→3、`memory.history` 1→2、`memory.candidates.accept` 2→3；新增 `memory.page@2`。Host 使用同一动作描述符，页面继续既有 HTTP 路由；MCP 的精确工具版本、旧动作拒绝和真实 HTTP 重复保存必须一起核验，快照由原工具生成。

B1 定向验证已发现一项真正恢复缺口：SDK107 已提交人工改类、App ledger 尚未补记时故障，条目随后到期；原操作重启重放被 SDK 当前到期门拒绝。当前公开 `get/page/list` 不能证明原完整操作，候选专用 `reconcileDecision` 不能替代正式修改回执。保留原预期成功补账的失败用例，不改成拒绝即通过；先核最小 SDK 合同修正，不 deep import、不凭 version+1 补历史、不绕过到期或授权。期限内补账、正常冲突和跨到期缺口分别记录。

**B1 本地整合结果。** 分页与条件改类实现已归并本地整合树；真实页面用 43 条正式记忆验证 40/3 两页、改成 habit/assistant、分类筛选及重新进入页面后的持久结果。原 CAS、动作和客户端相关回归分别保留，跨到期补账仍是现 SDK107 的已知红例，不将已跑路径扩大成整个 B 完成。原生成器刷新六项动作升级、新 page 及相关公开类型快照；一次无英文的空页提示已改为复用现有译文，首失败未删除。

Workbench 相对准确 `a4aec9352` 从 1,074,514 B 增至 1,082,416 B（+7,902 B），其余 50 项不变。本片只重新接入 main 尚缺的分页与分类纠正，沿用用户此前对同资源、同功能分别批准的 +3,437 B、+5,635 B；只登记本片实际值，不保留剩余额度，不覆盖后续分类控制、续期或批量。原 MemoryService 巨大单元两项记录按实际职责提取后的大小更新，未新增例外或隐藏方法。准确基底资源/health、API、动作和 boundary 在 B 树通过；整合的七文件补充逐一与 B 树相同，整体 diff-check 通过。最终整合构建和完整验收仍按依赖另行收束。

**D 已提交人工修改的确认修复。** 已在 Prologue `ccafbb74` 的独立本地树按 SDK 原 S1 合同修补 `setMeta/update`：只有持久 lastOperation 与原操作 ID、版本、命令及完整输入匹配，才允许确认后来已过期的原结果；不新写、不续期、不恢复任务读取，仍检查当前授权、分类、业务 key、Session 和删除/后继状态。两个生产文件之外只有对应短合同、README 与公开 Node Host 回归，无新接口、格式或回执框架。跨 TTL 重启和 Host 丢回执反例先失败，局部修复、影响面和独立安装包已产生工程证据，当前交独立深评审；没有切换 Molis vendored SDK，不能据此关闭上述 App 红例或宣称产品已采用。

独立深评审新增实测阻塞：安装包的两个真实 Runtime 交错执行时，原重试在授权等待中，另一 Runtime 已删除条目，而且原 Runtime 的公开读取已观察到删除；放行授权后仍返回旧版本正文。磁盘没有复活，问题是最终返回忽略了本主人已观察状态。两处确认出口需复用原观察版本检查，不能用“零再次写入”代替删除后不返回内容。该问题修复及独立复核前不采用旧候选包；不要求新增跨 Runtime 全时线性化或全局锁。

该 P1 已用两个原出口的 `records.assertCurrent` 修正，限正式 save 下的 setMeta/update；12 条双 Runtime 交错先红后绿，覆盖两个命令、两个出口和后继修改/删除/清除。最终相关 7 文件 157 项、类型、build、公开 API、准确基底棘轮和文档通过，原独立探针仅切到修正后安装包，得到拒绝、零再次提交及最终不可读。独立评审已复核并关闭这一 P1，仍不承诺未观察变化的跨 Runtime 原子快照。

**待授权：这一 SDK 修复的本地采用。** 已准备完整 5 文件源码补丁（两生产文件、两合同文档、一回归文件）及独立安装验证过的包。相对 Molis 当前 #107 包，818 个归档文件无增删，仅 `dist/memory/core/access.js`、`dist/memory/core/memory-mutations.js` 改变；包为 1,397,694 B，原包 1,397,575 B。`1cc80b05` 与 `ccafbb74` 整树一致，不夹带 #108 的读取、队列或网络修改。现 vendor 来源门要求完整提交号与 `source.dirty=false`，因此不能把未提交修复伪称干净来源，也不能在没有授权时改门禁。

拟仅放行：在独立 Prologue 修复分支提交这 5 个准确文件，保留原基底和实际来源；从该干净本地提交重建并核对包，然后只在本轮隔离 Molis 工作树更新当前唯一 SDK tgz、对应 sha256/provenance、vendor README 与必要锁文件完整性记录，并跑当前 App 跨 TTL 补账、并发/撤权及干净安装回归。回退为恢复原包、来源与锁文件；持久格式不变。此授权不包含推送、PR 合并、发布、Full、付费调用、真实 Home、#108 或其它文件提交；Molis 代码仍不提交。未获授权前只保留候选产物和 App 原失败，不能改依赖或把本地包记成已采用。

用户同日已明确批准这次本地 5 文件提交与隔离采用，其余暂停事项不变。上述提案已由 Sol / High 执行：Prologue 干净本地提交为 `86ad75e10295c151c65bd6ffe59d2981e66f2f06`，恰含已审 5 文件，未推送。重建包与独审 r2 逐字节一致，隔离 Molis `5a7e29ab8` 整合树只增加授权的 tgz、两 sidecar、vendor README 与锁文件 5 项修改；来源记录明确是尚未推送的本地提交，没有记成上游已合并。

隔离采用的整体 build 通过；当前生产路径的分类修改 9/9（原跨到期补账红例关闭）、设置 CAS 17/17、分页当前授权 1/1 均按原 runner、单 worker、零重试、零跳过通过。全新消费者和已观察删除交错探针通过，实际安装的 818 文件与包相同，51 项页面资源与现预算一致。统筹核对了准确提交、源码文件清单、来源和锁文件差异及原日志。首轮 Swift cache 权限失败保留，同一 build 在获准权限下完成；没有以改缓存、改门禁或跳步骤取得通过。Molis 未提交，Full、远端 CI、付费模型、真实 Home、最终 App 完整旅程及用户验收均未运行；本地采用不结算整个 V0。

**B2 分类读与形成控制短合同。** 本片把 §4.2、§4.4、§7 的分类限制接到真实执行：本人可分别限制一类记忆是否用于任务读取、是否允许自动形成；设置关闭后，正在等待的读取/形成也不能交付或提交该类。新 Run 使用新选择，已开始 Run 不能因随后放开设置获得原先没有的许可。分类限制只收紧既有权限，本人管理读取/删除及原合法人工保存/接受仍按原门执行；关闭自动形成不等于关闭一切人工保存。

`class_restrictions` 属于现 MemoryPrefs，按 consumer、current_scene 及可选 scene/kind/lifecycle 匹配，read 为 inherit/explicit-only/off，form 为 inherit/off；命中多条求交，数组完整替换，省略字段保留现决定。新 Home 在原初始化中明确持久空限制；存储入口仍严格检查完整现行配置，不新增旧八字段转换、自动补造或兼容别名。偏好读写动作 2→3，保持既有表和唯一 MemoryPreferences 写主人；这不是新数据库或矩阵编辑器。

调用链沿设置 HTTP → 原偏好动作/MemoryPreferences → 既有配方构造与 Run 快照 → AgentHost 窄适配 → SDK107 `MemoryAuthority`，同时求交当前分类限制。运行中只保留原可信配方的必要限制，不存正文、不用模型查询参数自报权限；后台形成沿原 Run 身份取得同一冻结决定。SDK107 已有 classification/before 和同步 assertCurrent，薄适配须在最终返回/提交处接原实时检查，不以一次异步授权结果长期代替权限。replacement 同时检查原/目标分类；提炼相关材料不得读取当前禁读正文。无允许形成类别时在提炼前停止，零模型调用。

允许修改现 Memory 偏好/纯限制判断/形成/学习/服务与对应 README；Memory、AgentHost 的偏好/配方/调用者公开合同；既有 Host memory policy/初始化/Action context/插件桥和 Assistant 工具/后台学习的可信 Run 传递；AgentHost authority/run/session-index 的现持久投影；原设置页、可复用的分类控件、词典和直接回归。公共合同与上述共享入口由本片单一写入人处理，root 维护本 spec；A 的恢复与 Storage 文件不交叉写。新导出/动作快照由原生成器在整合时刷新。没有 vendor/SDK/锁文件、Home 格式、表版本、CI 或门禁修改授权。

先验证纯规则与真实 SQLite/SDK/HTTP：可写不自动读、可读不形成、人工保存后自动读、重叠取交集、原 Run 关闭后重开仍关闭、当前关闭即时生效、新 Run 才获得新许可、本人分页/删除仍可用。再验证非空设置页分别保存、失败提示、失败后重试和重启，保存成功但刷新失败不能用旧限制覆盖新决定。完整接通原 Run 与实时授权才结算本片，不以设置页或 mock 结果结算。沿用此前同功能 Workbench +3,024 B 授权但只登记准确实测，不占 B1 或续期/批量额度；超出原资源和改动另按用户边界处理。

B2 的调用者快照只属于 Host：原 Action context 可携带可信 `runtime_memory`，nested wrapper 沿原调用者传递，Plugin Runtime 的既有 callback 过滤器必须移除该字段；插件不得用自己的可变视图修改下一层权限。此处允许 `packages/plugin-runtime/src/callback-context.ts` 的准确字段过滤及隔离回归，不改其状态机或其他插件逻辑。公开 Run 投影中的新增字段必须同步现行类型/schema与快照，不能仅向可变对象暗加字段。

分类限制下，SDK 的候选列表会排除明确无权查看的条目；这不能与账本指向的 canonical 实际丢失或损坏混为一谈。沿现 AgentHost 候选能力、Memory Backend 窄口和 Host 薄桥补固定 scope/owner/id 的 `get`，复用 SDK107 已有 CandidateBox.get 的真实授权与最终版本检查；只在列表未返回该身份时精确读取。明确权限拒绝可以从当前列表视图排除，缺失、损坏和版本冲突仍失败，不修补或删除 ledger，不新增 SDK 格式或降级路径。本人管理不因自动形成关闭而失去可见性；跨 owner、当前撤权和真实缺失分别验证。

候选的用途不得混淆：任务列表的候选正文/计数按读取许可；提炼模型的旧候选上下文同时受 read 与 form 限制，并在实际派发前复核；不能靠 `source_use` 改用途或授予权限。read 关闭、form 开启时，允许只基于本次获准原件形成。SDK 已返回本次 created/replayed 的精确 slot、candidate ref/version 后，App 写主人为完成原登记可经该固定身份的 `get` 对账，仍核当前 scope、形成、来源、取消及完整版本；不用全量候选列表，unknown/无 candidate 不查询，不把这次读取变成下一轮模型上下文或任务读豁免。本人后续管理仍按原授权。正式列表和候选多范围组合的最终分类复核必须在最后一次 await 之后，不能在计数等待前检查后长期复用。

B2 回归发现，候选 policy 仍曾仅凭 `source_use: explicit/learning` 放行一般候选形成读取，不能以模型上下文已经清除此字段为由保留这条通用豁免。收窄为 Host 写主人内部两种固定用途：原形成回执对账绑定 scope/owner/id/version；原 `propose` 去重、来源合并和每项工作限额检查绑定本次 operation_id 与 scope/owner。后者仅在该写入调用链内核查当前获准形成的 canonical 候选，不把旧正文返回模型或任务读。必须保留同文不重复、已拒绝不重新建议及每项工作限额；SDK 按 operation_id 重放并不提供不同操作之间的正文去重。普通候选查询和模型上下文均不携带这份内部资格，Action、插件和模型输入不能自授，当前分类、来源、取消及最终版本检查不变。这是既有写主人规则的必要窄口，不新增授权缓存或第二候选库。

最终提交检查的必要适配：SDK107 在 Registry 派发前已经同步复核 canonical 分类，但现 App Host 包装随后再次 await `beforeEffect`，产生了分类可在最终检查后关闭的窗口。独立只读审查确认当前 Memory facade 的持久写都有非空 save/propose/accept/promote/delete 授权，实际写口为 Host commit/remove；候选 discard/expire 是 put，不是 Host discard。先用真实屏障反例验证窗口，再允许在原 `prologue-effects.ts` 的 ALS 调用 frame 增加只限 Memory 的标识：显式 withExecution 和继承外层 withEffect 的 Memory 调用都建立独立 frame；可信身份确认后，仅上述写动作在 SDK 最终检查前等待原 beforeEffect；该 Memory frame 的 commit/remove 保留同步 control 检查并直接派发。其余 commitBatch/purge/discard、普通 call/start、并发和嵌套非 Memory 调用保留原等待顺序，不传播跳过标识；读取/空请求不新增异步副作用门，提炼派发与晋升 undo 的原 beforeEffect 保留。没有授权结果缓存、额外 Registry、公开配置或第二执行状态机。验收须同时证明分类关闭、取消与通用撤权后的零目标写入、成功不重复提交、多阶段候选保留已提交事实，以及两种 control 入口和非 Memory 的原顺序。

B2 上述提交检查及可信 Run caller 的有界独立深审未发现新增 P1/P2 阻塞。显式 control 与继承外层调用的分类关闭竞态均有真实先红后绿证据，普通 `start(undefined)` 也必须清除 Memory 专属标识。另一个独立真实 Node SDK 探针确认：正式记忆已经提交、候选完成前撤权时，调用报告失败但不伪回滚正式事实；重开后原操作补齐候选状态，不重复正式写入。此结论只覆盖该边界，分类非空页面、完整 HTTP/形成链及最终集成仍按本片合同验收；同步检查不冒充异步项目存在性的最终实时证明。

**A1 已复现问题与实现短合同。** 当前 main 的真实隔离 Home 用例经受保护 Assistant 原件、Node SDK、快照、遗忘、恢复及重开后，列表、召回、导出和历史均再次出现被遗忘内容；同源新操作从恢复前拒绝变成再次创建候选。无关记忆仍在、归档字节不变、恢复阶段新增模型请求为零。该反例仅证明本条恢复问题，不能代表 Session/项目删除及所有恢复边界已验证。

修复选择现有同 Home 发布流程：恢复 owner 持有原 lease 时，由 Storage 只读取得当前有效遗忘事实，Memory owner 解释 canonical 身份与来源事件屏障；身份必须与当前 owner 证据相符。当前完整屏障不依赖旧快照是否包含对应正式记忆。原 publisher 保存恢复前原件、校验并发布原快照材料后，仍处于 `publishing` 阻断内，通过唯一 AgentHost 冷桥使用 SDK107 固定身份/版本 purge，并经 Storage 的 existing-only 专用恢复口合并屏障、清理 ledger 副本及旧操作；不启动正常 Host/Runtime，不复制原 key、不编辑密文、不加通用跳过 guard 的参数。

原归档及 manifest 保持只读。唯一 journal 的提交接口可以在最终 owner 检查、SQLite 检查及实际字节校验通过后，原子记录净化后的 files/directories；只允许 Memory/SDK owner 声明确认的材料变化，originals/preserved/dependencies 不变，其他 owner 的文件仍核原输入。没有新增 phase、第二锁或清理续跑状态机：清理中失败或崩溃仍按 `publishing` 回滚到恢复前原件及遗忘事实；`committed` 后只能检查净化后最终字节并完成解除阻断。不得用旧快照 digest 冒充已改过的发布内容。

A1 允许修改现 Home restore 的准备/发布/journal/校验接线、Storage Memory retention 专用恢复口、Memory 的恢复保留职责、AgentHost 的 SDK107 inspection/purge 薄桥及对应公开导出、必要 README 与回归；不改 SDK/vendor/锁文件、业务库版本、CI 或门禁。共享 Memory 动作合同和 B 的服务入口仍串行归并，不双写。验收须补快照早于形成但已含原件、零 canonical purge 目标仍保留来源屏障、清理中失败/崩溃回滚、committed 后解除阻断失败再收尾，以及现公开项目删除路径；Session 删除主链接回及其恢复验证仍保留为后续 V0 必需项，不用直调 SDK 冒充 App 链已完成。

**A1 已跑与未跑。** 同一实际生产补丁下，快照含旧记忆、快照早于形成并重复恢复、SDK 清理后 ledger 事务前失败、清理中 SIGKILL、committed 清阻断失败五条路径已通过；一次 rename 后 EIO 由 SDK 对账成功的第六条，初次只因 JSON 空白匹配失败，修正测试后单独通过。重开检查列表、召回、导出、历史、原来源重试和候选，未复活且无关记忆保留，恢复阶段零新增模型调用。原失败、构建权限与夹具错误均保留，不描述为全程一次通过。SDK 已 cleared/absent 而 ledger 尚残留关联候选投影的故障、非 Memory 文件意外变化的拒绝及项目/Session 删除恢复仍待验证，不能据上述路径结算整个恢复合同。

A1 后续收束已补两个真实反例：SDK 候选清除完成但 ledger 删除失败后，旧备份中仅有 supersedes 或 source_refs 关联的候选正文仍可能复活。当前实现依据已核验的遗忘决定清理这些 ledger 投影，不因 SDK 已 cleared 而跳过；来源关联仍须同 scope/owner。非 Memory SDK 原文件变化及新增文件均拒绝并回滚。原 content 回归暴露的无遗忘记录时过度解析无关候选也已收窄，保留原 fixture 和断言。最后四个受影响包 build 及 Memory 恢复 10 条、原 content 12 条通过；此前 owner-inspection、recovery、sdk 的 80 条结果分次保留，不冒充全部在最终头重跑。准确 20 文件补丁已冻结，尚未集成；独立审查在冷维护权限、精确选中材料和原 publisher/journal 边界内无新增阻塞。另以真实磁盘核验越 scope、错误版本和失效 owner 均零写入，正确 purge 只改变返回的一条记录、清除密文，其余资料与密钥不变，零模型调用。审查未覆盖 A2、所有断电组合或项目/Session 删除恢复；目标坏账本限制仍交 A2 处理。

**A2：记忆账本损坏时仍保住遗忘决定（同日已批准）。** 真实隔离对照已确认：目标 `memory.db` 损坏字节、或合成不支持版本两种情况下，原 main 的恢复把目标当不透明原件保存后可恢复并重开；A1 新增的目标账本读取则提前拒绝，目标保持不变。这不是已修好的恢复，也不能把新增拒绝静默当成验收。合成版本探针不是实际旧库采用。

当前 canonical 遗忘、来源事件抑制及候选关联都只在同一 `memory.db`；SDK cleared 墓碑不提供已清正文中的来源映射。现 Storage 的技术 owner 锁、可重建 search、Knowledge、Feed 与 SecretStore 各有现役职责，不能拿来另存 Memory 业务事实；项目删除记录也不包含个人记忆的来源决定。要同时保住“坏账本可从备份恢复”和“之后已经遗忘的内容不复活”，必须有独立于该账本、可校验的较新删除事实。不能从旧快照猜测，也不能把读失败当成没有遗忘。

已批准的最小方案（实现中）：由原 Storage owner 保存严格 v1 独立文件，仅存已经授权的固定不可撤销遗忘决定（operation、actor、scope/owner、canonical 身份/原版本、来源 event、必要的固定候选身份/版本），无正文、密钥或第二份 SDK 回执。原提案的 `memory/forgetting.json` 已由下述追加批准改为 Home 顶层 `memory-forgetting.json`。这份文件拥有删除决定，现 ledger marker 是同 owner 的投影；不新增 SQLite、Runtime、锁、CLI 或通用日志平台。单 Home owner 的当前负载不需关系查询或新索引，优先复用原原子文件写 helper，窄加仅此调用启用的 durable 选项：临时文件 fsync → rename → 父目录 fsync。不得用只有 rename 的写入称为持久提交；该过程的错误和同操作重试必须真实验证。

决定写入沿原授权、版本选择及 beforeEffect，在第一条来源抑制或 SDK 清除前提交。提交前失败仍零删除效果；决定持久化后即不再用于读取/形成，随后物理清理失败或取消则报告“遗忘决定已接受，清理未完成”，沿原操作继续，不能谎称全部回滚。rename 后同步失败按结果未确认处理，不继续 SDK 副作用、不删除已落文件；同操作核对完整固定输入并确认持久结果后再继续。正式与候选、历史/导出和最终使用门共用该决定，merge 等维护不能误把 survivor 来源当成人的遗忘决定。SDK 自身授权、CAS、取消及物理清除回执不被该文件替代。

新 Home 只在原 fresh-only 初始化时明确建立空文件；非空 Home 不自动补空、不做旧库转换。现 snapshot 将它作为 Memory owner 的明确普通文件捕获和严格校验，按追加批准登记独立顶层文件 store，不新增 manifest 版本。恢复要求当前独立事实可完整核验，目标 `memory.db` 继续 opaque；当前与归档事实只做单调合并，在原外部 stage 生成唯一发布材料，原归档不变。prepared/publishing 失败回到包含较新决定的原件，committed 按真正发布的字节收尾。若独立事实文件本身缺失/损坏，或机制出现前目标已坏且没有这些事实，不得当空或宣称已保住不可证明的历史。保障范围是记忆账本单库损坏且独立决定可核验，不是所有存储同时损毁后的无来源恢复。

拟新增/调整路径仅为 Storage 的 `adapters/memory-forgetting.ts`、原 `adapters/atomic-write.ts`、Memory ledger/retention/recovery 装配及导出；Memory/restore 必要窄类型；原 service/promotion/scope-commands/purge-project/upkeep 的相应遗忘与读取门；原 Host memory 初始化、Host/policy 与 home-stores 的 Memory 检查接线、home-restore-memory/retention 的发布材料；对应 README 与行为测试。涉及 B2 的共享服务/合同由统筹串行交接，不并行双写。原 SQLite baseline 和 SDK 格式不变；独立文件版本为 v1。首个决定落盘后，不能通过删文件或退旧代码撤掉保护，回滚须保留事实与读取屏障或前向修复，不宣称已经具备任意旧 CLI 的强制退版保护。

新增验收必须覆盖：正常遗忘后仅损坏 `memory.db`、恢复旧快照并重开，遗忘内容及来源仍不可用且无关记忆可用；决定前失败零效果；决定后而 SDK 清理前崩溃/取消，重开仍禁止使用、原操作可继续；rename/fsync 各失败窗口；快照早于形成；原发布回滚及最终提交校验；独立事实缺失/损坏绝不补空；合并保留的来源不误封。项目/Session 自身删除事实仍按各自主人接线，不由 Memory 私自宣告。批准对象仅是这份独立无正文事实、对应提交后恢复语义及隔离实现验证；没有真实 Home、提交推送、Full、SDK 格式或性能门槛的额外授权。

用户同日明确批准上述独立遗忘清单与隔离验证。A2 由 Astra / Ultra 在原恢复隔离树落实，根 spec 归统筹；B2 仍拥有其分类服务/合同的在途写入，公共文件只能在冻结后串行集成。授权不是实现或验收结果。旧受支持入口的拒写及较新决定不会被旧恢复入口丢弃，仍须沿实际调用链核准；不能用“没有宣称任意旧 CLI 安全”免除原 MEM-40 支持边界，也不擅自增加数据库版本或旧库转换。

**A2 已批准的布局增量：保护旧离线恢复入口。** 原批准选择 `memory/forgetting.json` 且不新增 store 根。真实旧公开 CLI 反例已证明这一落点不足：合成第九个 prefs 字段会使旧正常 Host 拒绝；但旧 `home restore` 将目标 memory 目录当可替换材料，恢复旧八字段快照后新文件消失，旧 Host 又能打开。旧 CLI 从 `cli-home` 到 `prepareRestoreMemory` 只检查归档配置，再经 `planHomeRestoreTarget` 发布目标；正常启动门不能代替离线恢复门。

建议仅调整这同一份无正文文件的位置及注册：Home 顶层 `memory-forgetting.json`，仍由原 Storage/Memory 主人拥有，按现 `homeStoreRegistry` 登记普通文件 store（已有顶层普通文件先例），不增加目录、数据库、锁、第二日志或防回退框架。现旧 snapshot/restore 的原 `assertSnapshotHomeInventory` 会在业务变更前拒绝未知顶层文件；正常旧 Host 的拒绝仍依赖 B2 现行完整偏好检查，因此两者是最终集成依赖，不能只装其中一半后宣称安全。新 snapshot 必须登记并核验文件；新 restore 的原 journal 在全部 phase 始终包含它的实际 files/originals/preserved 身份，旧 recover 的 registry/path 校验才能在回滚或收尾前拒绝。归档仍只读，新恢复仍合并较新遗忘事实，原 schema、遗忘提交顺序、故障语义和所有验收不变。

隔离探针使用原 `a4aec9352` 已构建公开 CLI：顶层文件使 snapshot/restore 返回 unknown_data，目标与归档的业务字节、inode、mode、文件 mtime 不变；没有 journal 的 recover 只返回 no_recovery。对旧 CLI 真实生成的日志补入未来文件条目，prepared/publishing/committed 三类均在 path 校验拒绝，Home、原件和归档保持不变。这部分是旧 parser/registry 的拒绝证据，不冒充尚未实现的新 A2 publisher 实操；最终仍须由新生产路径产生三阶段日志再验旧入口。原恢复实现在 `8de0b0740`（#1725）首次进入，相关 CLI/恢复/库存源码到本批基底无差异；更早账本 3/4 与现行 1 的严格版本门另列依据，不声称执行了所有历史二进制或支持直接旧 SDK。

批准对象仅为“从 memory 子文件改为登记的 Home 顶层普通文件”这一布局变化及对应隔离验证，其他 A2 授权不扩大。第一条决定落盘前文件必须已具备上述保护，不能以先接受决定、稍后再登记来留下窗口。回退保留此文件及读取屏障，或前向修复，不能通过删文件使旧版重新接受 Home。原坏账本、取消/断电、发布回滚和最终实际字节验证全部保留；新增验收是旧正常 Host/Web/MCP/延迟绑定、旧 snapshot/restore/recover 的受支持入口拒写。布局尚未修改，先完成不依赖落点的 Storage durable 写入验证；无真实 Home、提交推送、Full 或模型费用。

用户同日明确批准这一布局变化；A2 最终落点现为 `memory-forgetting.json`，替代前述 memory 子目录提案，其他边界与验收原样保留。Storage 原原子写 helper 的 opt-in durable 路径已通过真实文件的部分写、file fsync、rename 前后、directory fsync 和同名临时文件冲突验证。初版被复现为 EEXIST 后误删非本次拥有的临时文件，修正为独占创建成功后才持有清理资格；默认其他调用行为未切换，rename 后未知结果仍保留已可见目标供原主人对账。这只是 7 条持久写边界工程证据，独立清单接入与完整恢复尚未完成。

**Coding 历史问题卡的本机对照。** 准确 `5a7e29ab8` 干净隔离 main 和本轮 B1/E＋SDK `86ad75e1` 整合树，各只运行原 `coding-question-card.e2e.test.ts` 一轮，6/6 与 6/6，通过、零重试、零跳过；公共 browser 槽、单 worker，原断言/超时/夹具不变。各树自己的生产构建身份匹配，没有跨树复用 dist。当前 Chrome 156/macOS 与历史 Linux/Chrome 155 不同，本轮没有复现历史卡死，也没有根因结论；成功日志的 actions.cancelled 诊断保留，不按错误名归因。该测试没有代表性非空 Memory 集合，不证明记忆形成/召回完成；B2/C 改变实际 Run/授权/消费链后再补对应回归，不借本次通过关闭历史 CI 失败。未运行 Full 或远端 CI。

**C 接入的现役核对与顺序。** Coding/Assistant 的受保护本人原件、原 Session/InputBook 身份、Assistant 持久学习队列、SDK form/v3 晋升和最终使用回执主链已在当前 main，不重做这些主人。Coding 完成观察尚未接入记忆学习；当前同 Run 的显式 list/recall 仍有正文工具投影，Adapter 没有接 SDK 已有的 `memory.expand`。这些是代码事实，删除后的实际模型泄漏需真实反例，不能只凭源码形状宣称已发生。先在 B2 冻结后接 C1；Coding 持久形成 C2 和跨 Run/实际发送 C3 保留为后续必需项。C2 的受控 queue.enqueue signal/beforeCommit、C3 的 readOpening/同次实际发送围栏依赖尚未采用的 #108；不通过兼容壳假装 #107 已有这些接口，也不夹带采用集合读取/缓存实验。

**C1 短合同：同 Run 显式读取走唯一 Context。** Coding 与 Assistant 的实际模型工具请求 list/recall 时，Host 沿该 Run 可信控制选出授权 ref/version，唯一 AgentHost 桥调用当前 SDK107＋86ad 已有的 `started.memory.expand`；模型工具只收到无正文身份及 queued/none 等真实回执，正文由 SDK 放进下一次请求，和该 Run 的 task/resident 共享去重与剩余 token 预算。queued 不记为已发送，最终注入/派发继续由原 Context receipt→Memory 使用账结算。本人设置/分页/导出等管理读取保留原结果，不改成模型工具的 queue 回执。

沿现 RunRecord 保存这一个活控制，开跑早期工具等待原 record 就绪，失败或取消明确释放等待；不新建活 Run registry、权限缓存或第二模型循环。选择后及 expand 前重新检查原 Run、当前 caller、B2 冻结和实时分类；模型参数、工具名和外来 ref 不能自授 explicit 或借其他 Run 的控制。unavailable/failed/timeout/none 保留差异，不降级为正文工具输出。Run 结束、取消或重开后旧句柄不可复活；使用账故障只从原 Run 的持久回执补记，不重新发模型。跨 Run 历史、实际网络等待后的同步围栏与完整删除恢复不据本片结算。

实际公共边界采用最小改法：保留 `memory.list@3`、`memory.recall@2` 的本人/HTTP/Action DTO 与 output_schema，真实 ActionService 先按原合同校验结果；只在当前 Run 的 `AgentActionClient.invoke` 窄包装内，把可信 Memory provider 的结果选成 ref/version、交 expand 后返回无正文工具回执。这同时覆盖通用网关和 Coding 静态工具，不能只修网关而漏后者，也不能凭模型提供的 capability_id 识别或授予 Memory 资格。Assistant 的专用 list 则沿其现 Host 窄类型只交身份和版本，再进同一 Run 展开。仅此可信 Run 选择路径抑制旧 recall 的 returned 账，最终使用归原 Context receipt；模型、插件和普通调用不能自行指定这个选择用途。若没接到本次活 expand，明确不可用，不返回正文、不假装已使用。该工具投影不要求为原 Action 增加一份联合输出；实际改变的 Host 窄类型与公开快照仍按原生成器维护。

允许路径限 AgentHost 现 `prologue-run/run-store/run-start/action-gateway/memory-usage` 和一个完整职责的 Run memory 薄绑定；Host `memory-host/memory-effect`、Assistant memory-tools、Memory 当前读取职责及必要 contracts/生成快照和直接回归。SDK、vendor、锁文件、Storage、恢复、CI、资源门不在 C1 修改范围；不整搬旧 #1101 依赖 listScopes 的查询实现。实际写入须待 B2 交付冻结合同与增量后，由统筹指定单一 Sol / High 写手；A2 共享 Memory 服务/合同的改动先冻结再串行交接，不能双写。

C1 验收用真实公开 Host/Node 与本机 HTTP、非空记忆、两个交错活 Run：工具回执零正文，下一请求含获准内容且总预算正确，重复 ref 不重复扣量；跨 scope/Run、选中后删除/停用/到期/撤权、等待中取消和开跑失败均不交付旧正文。保留原 Model/Context/receipt 的真实关联与重启补账，工程结果不充当付费模型质量或完整用户验收。当前 pinned 初始空是现配方，不能把测试注入的 resident 当成人已能配置常驻；如需产品选择入口先核现规格和真实 owner，不临时发明设置。

**C2/C3 的 SDK 本地前置。** 独立核对确认，可在已采用的本地 `86ad75e1` 上按职责提取 #108 的受控队列接纳、caller-only 开场与可信旧开场投影、Node 实际发送前同步检查，不依赖集合读取、缓存、modelOrigin 或 phase 性能实验。Registry 与 C1 expansion 已足够，不重建。提取必须保留 86ad 的编辑确认修复；新增 history-projected 事件属于旧包不能完整读取的公共持久化变化，回退不能删除事件来伪造兼容。当前仅授权隔离本地未提交实现与定向验证，不采用 #108 或改变 Molis vendor。

独立 Node/loopback 反例另确认：#108 的 transport 最后一次检查拒绝、目标请求为零时，公开回执却仍为 dispatched=true。拒绝确实挡住请求，未证明正文泄漏；错误在派发事实。最小修复留在原 Node network/outbound 边界，直连尚未 request/fetch 时保留未派发，CONNECT 或前一重定向已经发生则仍记录派发，不能按错误码统一清零。三项最小树需重新验证原拒绝/成功/未知结果、历史与干净包消费，未完成前不结算 C2/C3；提交和换包仍是后续具体批准对象。

本地 SDK 验证发生一次隔离失误：首轮定向集合中的 `host-unanswered-retry.live.test.ts` 两例未显式设置 storageRoot，调用了默认 SDK Home 初始化；因此首轮不能声称全部隔离或零 Home 影响。源码核对显示这些用例只做 Host 握手、内存凭据和 loopback 网络，不执行 Runtime 业务提交，但初始化仍会创建目录并尝试读取已有 checkpoint，实际目录影响没有完整核定。已停止默认目录测试，只修这两例的临时目录与清理边界，原断言/超时不变，隔离重跑通过；未清理真实目录。该失误与后续隔离证据分开保留，不以重跑绿色覆盖。

**同日整合进展与证据边界。** B2 的 69 文件增量已逐字合入 `5a7e29ab8`＋B1/E＋SDK `86ad75e1` 本地整合树，其余 25 个原有修改文件保持原字节，vendor、锁文件和本 spec 没有被该补丁覆盖。整合后的整体 build 与六个明确文件通过：分类编辑、分类提交检查、形成登记、来源主人、真实 Coding HTTP、分类设置页；原 SDK107 的过期后编辑确认失败在本次 SDK86ad 整合阶段关闭。Workbench 实测 1,085,440 B，仍是 B1 的 1,082,416 B 加同功能已批准的 3,024 B，其余 50 项资源不变。没有新增额度或 Full；这不结算续期、批量、场景展开、模型收益或 V0 完整验收。

A2 的新生产恢复路径已生成 prepared/publishing/committed 三阶段日志，旧公开 CLI 在三个实际材料上均先拒绝，目标与归档保持不变；这补足前述仅改造旧日志的证据，旧正常 Host/Web/MCP 仍待 B2＋A2 最终整合验证。并发反例另确认：候选版本检查后等待正式记忆读取，另一合法操作可改候选版本，旧实现会接受一份随后无法清理的遗忘决定。最小修复只在既有 Effects 实例观察 Memory/候选实际 storage 写入的开始、结束与在途状态，在最终两类版本读取前取观察、同步 Storage accept 前核未变化；不新增锁、队列、持久状态、授权缓存或跨 Runtime 原子性承诺。成功、失败、取消和未知写入均使旧观察失效，finally 释放在途计数，非 Memory 写不影响。正式变版、候选变版、真实 Node 写入途中及 EIO 收尾的定向工程证据通过，仍须独审、整合及完整恢复验收。

写观察的有界独审未发现自身新增问题，随后三条真实反例分别暴露来源关系缺口：同 canonical 的 duplicate skip 仅追加来源链接、不变 SDK version，可能遗漏后来来源；初次选完关联候选到开始观察之间，新关联候选已完成，可能未被本次遗忘隐藏和清理；duplicate 已读正文但尚未完成最后检查时，另一操作接受遗忘，迟到的 duplicate 仍可能返回旧正文或追加来源。现冻结修正复用原 operation marker 固定首次无正文完整选择，在最后同步重核当前 ledger 来源/关联，并结合观察保护下的 canonical 候选集合确认没有新增或变版；变化在接受前报冲突，同操作不能重新选择，已接受决定继续只取独立清单。来源写入和 duplicate 最后返回均检查独立遗忘事实，包含已提交操作重试，不只保护首次分支。三条反例、固定原选择、ledger-only 候选清理的同批 12 条定向验证通过，首败记录保留。原 publisher 的指定恢复、接受前失败/未知持久结果/接受后取消，以及真实 fsync 后 SIGKILL 的重启与原操作清理是另批证据，不混成一次完整通过。

A2 完整冻结增量经独立审查未发现新的可确认 P1/P2；44 文件相对 A1 的补丁及 51 文件完整补丁分别应用到其基点后与冻结源逐字一致。结论只覆盖作者隔离版本。根整合必须同时保留 B2 的末次分类授权和 SDK493，补齐新 `management-pages` 对已接受遗忘的最终过滤，省略条目时不报告虚假的准确总数；正常旧 Host/Web/MCP、新分页接受后待清理与重启、项目/Session 删除恢复仍须实际整合验证。

**C2/C3 最小 SDK 本地提交与隔离采用提案（同日已批准）。** 在干净 `86ad75e10295c151c65bd6ffe59d2981e66f2f06` 上准备的 38 文件增量，仅含受控 Queue 接纳、caller-only 开场与可信旧开场投影、Node 末次同步检查及正确派发事实，以及直接相关合同、生成快照与测试。原编辑确认修复逐字保留，Registry/Memory 核心、集合读取/缓存/性能实验、package/lock 均未修改；不是整包采用 #108。类型、构建、原 API/粒度/结构门、定向行为和原干净消费者检查通过，独立深审未发现新的 P1/P2；上述默认 Home 验证事故及未核清影响原样保留，不能称全部验证均隔离。

申请只将这 38 个明确文件本地提交为一个提交，再由该干净提交打包，在当前隔离 Molis 整合树按现有 vendor 合同替换 tgz、sha、provenance、README 和锁文件，核包内容、构建及直接受影响回归。精确源树为 `/private/tmp/prologue-memory-v0-runtime-controls-20261104`，补丁、38 文件清单及独立报告分别为 `/private/tmp/prologue-memory-v0-runtime-controls-20261104.patch`、`/private/tmp/prologue-memory-v0-runtime-controls-allowlist-20261104.txt`、`/private/tmp/prologue-memory-v0-runtime-controls-independent-review-20261104.md`。现 vendor 来源必须是干净提交，因此不能把这份未提交实现登记成可采用来源。用户同日明确批准上述本地提交与隔离采用；先核准冻结源并提交打包，再与 C1 写主人协调一次根源码冻结后换包，不能在构建或测试中途替换。该批准未恢复其它暂停操作；C1 与恢复工作继续。

这一授权对象不包含 Molis 提交、推送、合并、Full、付费调用或真实 Home。新持久 `history-projected` 事件不被 86ad 旧包识别；隔离验证不得删审计事件来回退，出现问题保留可读新事件的版本并前向修复，尚未写新事件的隔离副本可整体退回原副本。C2/C3 的 App 原件、来源与实际派发接线仍须另行完成本地实现及验证，SDK 采用不代表场景完成或用户验收。

上述 38 文件现已本地提交为 `49321405b9e9f2473f5dd0b84541fb3bdb29e6a1`，来源树干净，未推送。隔离 Molis 已采用该包：822 个安装文件与 tgz 一致，820 个 dist 文件与干净来源构建一致；相对 86ad，Memory/Registry 核心包内容未变。整体构建、来源检查通过，资源相对 B2 的 51 项测量全部不变；仅 vendor 四路径及锁文件变化，其余 8,120 个源文件保持原字节。首次整体构建的 SwiftPM sandbox 拒绝及离线安装仍尝试公共元数据查询的环境事实保留。六文件定向回归为 45/46，`coding-original-inputs` 的 MEM-35 首次 propose 被拒绝为 `MEMORY_SCOPE_DENIED`，尚在核实其直接 caller 与真实 Run 冻结分类合同；未将该失败隐藏或归因为 SDK，也未因此重跑 Full。源码冻结已释放，Molis 没有提交。随后旧 86ad 的同一 B2 策略与原测试复现同码同位置失败；真实生产 Run 已提供冻结分类快照，直接测试 caller 漏传该字段。仅修测试从真实 `view.class_restrictions` 取值，并新增缺快照拒绝且零候选断言，493 上原单文件 8/8 通过。原来源安装、撤权及恢复断言保留，生产权限不变；没有重跑六文件，不能把分阶段验证写成新 A2/B3 源码已验收。

**B3 首片短合同：本人明确续期。** 本人在现分类管理页看到已到期正式记忆，明确选定新的绝对期限并确认后，以页面所见 ref/version 和原操作号沿现 `memory.change`、MemoryEdits、AgentHost 薄口调用当前 SDK `renew`。仅改期限及必要管理历史，不改正文、分类、owner、来源、Session 绑定或暂停/停用状态，不重建已清墓碑，不默认延长七天。本人入口、当前授权、保留/分类和 Session 硬门均保留；模型、普通读取和候选接受不能借本片续期。新期限与原决定固定，失败重试或重启只确认原操作，不用当前时间重新计算；正式已提交但 App 补账失败沿原操作身份与 revision 记账，不从后继版本猜成功。

当前 SDK86ad 已具备 renew，不依赖待批准换包；优先沿用原日期编辑器、确认框和请求重试。允许修改当前 MemoryEdits 与 change 的必要分派/类型、AgentMemoryCapability/Backend 的 renew 薄口、Host 本人权限接线、现设置页与翻译、原生成快照及直接续期回归。由独立 Sol / High 工作树实现，C1/A2 的共享服务、contracts、adapter 最终串行整合，不覆盖在途修改。Storage、恢复、SDK/vendor、形成、跨 Run、批量遗忘和新界面框架不在这刀；批量管理仍是 V0 必需后续，并等待 A2 遗忘主人收束。

验收是非空真实 SDK/SQLite/HTTP 和现页面的到期条目续期、取消零写、所见版本冲突、后继改动拒绝、失败原请求重试、提交后补账失败与重启、暂停/停用不变、错误权限和 Session 拒绝。资源先复用精简，再只对同一 workbench 续期功能核原一次性 +1,680 B 批准；实际新增超出该授权时不挪用其它额度、不调门禁。可独立验证续期，但不据此结算固定批量或完整 V0。

B3 的 15 文件实现现已在 B1/B2/E＋SDK86ad 隔离树冻结，服务 14 条、修复后 HTTP 2 条、非空页面 2 条分别验证通过。首次 HTTP 实际暴露 SDK 版本冲突被映射为 500；仅新增 renew 薄口将这一种错误转为现 Agent 主人的稳定冲突，原 409 断言保留。页面实际操作覆盖日期输入、取消、原请求重试、后继冲突及 Host 重启，暂停/停用和来源保持。原 SDK 合同仍要求所选新期限已过时拒绝原续期重试；补账与重启承诺限新期限仍有效且当前授权成立，不重算期限，也不宣称任意时间都可补账。Workbench 增量 1,668 B，在同功能原批 1,680 B 内，其余 50 项不变；没有挪用剩余额度。根 A2 整合后再串行合入，生成 API/Action 快照并验证最终组合；隔离结果不当作根整合、安装包或用户验收通过。

用户随后明确将 V0 范围内的实施方案、常规取舍、必要回归和任务安排交由统筹决策；同一事项不反复申请许可。原范围与验收不变，明确暂停的推送、合并、Full、付费模型和真实 Home 操作不因该常规决策委托而恢复；只有必须由用户决定的实质边界另行提出。

**A2/B3 根整合补验（同日）。** A1/A2 的 54 路径已合入 `5a7e29ab8`＋B1/B2/E＋SDK493 根树，六处手工融合保留最终分类授权、原操作身份与写观察。B3 的 15 路径随后串行合入，整体构建通过。A2 九个明确文件分批终态 63/63：首轮六文件通过，另三文件先保留失败，再修正真实 Run 冻结分类、独立遗忘 owner 和旧入口探针夹具；旧 Host/Web/MCP、延迟入口、旧快照/恢复和三阶段日志最终 5/5。新分页在接受遗忘后、物理清理尚未完成及重新打开服务时不返回正文；等待期间发生接受也在最终返回前过滤，省略后的总数为 unknown。该结果不包括项目/Session 自身删除恢复或浏览器已显示正文的即时清除。

B3 根树的服务、HTTP 与非空页面三文件 18/18；原失败日志与隔离源验证分别保留。根资源实测 workbench 为 1,087,108 B，相对 B2 增 1,668 B，仍限原续期批准的 1,680 B，其余 50 项不变。后续初始化、runtime-policy、class-policy 三个旧夹具分别 11/11、16/16、6/6；夹具采用真实初始化/同一 owner/精确候选回执，并保留缺快照与缺候选权限拒绝，未放松生产权限。这些分批结果不是一次完整回归、最终安装包或用户验收。原 Action 生成器首次在 macOS `/var` 临时路径别名上被独立文件的普通文件检查拒绝，原失败保留；canonical 临时路径对照与产品入口路径核查进行中，不能用换环境代替问题收束。根整合独立深审、生成快照及原门禁尚在收尾。

**A3 下一步：项目删除后的记忆恢复边界。** 先沿真实本人项目删除服务、既有分主人回执和公开 Home 快照/恢复入口做最小反例：快照中有项目及角色的正式记忆、候选和来源；删除完成后恢复旧快照，核查这些已删除记忆是否重新可读、可导出或可被 Agent 使用。当前静态缺口是 `purgeProjectMemories` 仍只清 SDK 与 ledger，尚未将这批固定选择交给独立遗忘主人；这是待实证的判断，不是已复现结论。恢复可还原哪些非 Memory 业务对象仍沿原 Home 合同，本片不改项目库或扩大成整项目备份抹除。

若反例确认，优先复用现 Storage 独立遗忘文件、Memory 固定选择、SDK 原清理与 Host 原项目删除回执：先接受准确项目/角色条目、候选和来源身份，再继续清理；失败由原回执重试，不能按动态全库重选或在没有 SDK 的入口偷启第二执行者。先核清候选独存、ledger-only、并发变化、取消、接受后待清理以及恢复旧快照的行为；仅保留原删除范围的事实，不以项目 ID 永久封禁后来合法创建的记忆。实现前由独立负责人给出实际反例、最小合同及路径，再由统筹确定共享文件写手。需要新持久格式、项目库版本或新恢复语义时另行说明，不为串起该调用链预造机制。Session 删除和业务归档分别核原公开能力及 owner，归档隐藏保留不能当作真正删除。本轮只用隔离 Home、本机公开入口和定向用例，零付费、无 Full、无提交推送。

**B4 的前置小闭环：遗忘后的页面反馈。** 先验证当前非空设置页的真实反例：本人提交删除，决定已接受但清理失败，或回应丢失时，旧条目、历史面板和重试标题是否仍展示正文。服务拒读不代表页面已清除；原请求身份必须保留用于核对和继续清理，但不需要在重试卡复制正文。沿用既有请求、页面刷新/取消和错误展示，不新增浏览器持久账本或第二套重试机制。最小修复应及时清除受影响的显示与迟到结果，按现服务重新核实；无法核实就明确未完成，不能显示成功或根据错误猜测已经回滚。本人取消确认则零提交，原命令重试不改参数，刷新失败、离页与重新进入均不带回旧副本。仅修改现设置页、必要词典/README和直接回归，先实际复现再改；若必须改变公共错误或后端合同，先给统筹核对。资源先复用实测，不扩用别的功能批准。该片通过也不结算固定预览的分类批量停用/遗忘，批量管理仍为 B4 后续必需项。

**本轮收束更新。** 合法 Home 别名回归已沿原公开 constructor、延迟绑定及 Web Catalog 借用三个生产文件修复；统一复用现 `resolveConfiguredHome`，未放宽内部普通文件/符号链接/硬链接检查。最终初始化专项 17/17，同一真实 Home 的别名与规范路径可用，另一个 Home 或别名改指均拒绝。默认 macOS TMPDIR 下的原 Action 生成器和检查均通过，之前两次失败保留。根 A1/A2/B2/B3 及该修复的独立深审未发现尚需修改的确定 P1/P2；准确 `5a7e29ab8` 的健康、包边界、API、Action 与 51 项页面资源门均通过。最后一处借用修复后仅重建受影响 local-host 包，尚未刷新最终全树安装指纹；C1、A3、B4及完整产品验收仍未完成，没有 Full、Molis 提交或推送。

**A3/B4 真实反例与实施决定。** A3 已用真实本人项目删除 HTTP、原回执重试及公开快照/恢复复现：删除返回 complete，但独立遗忘决定为零；恢复旧快照后该项目原记忆重新可列出、导出和召回，个人记忆对照保留。统筹核对原始日志和测试后，按现 V0 授权批准在隔离树修复：复用原项目删除回执、既有固定 SDK preview、Memory 遗忘主人及 Storage v1 文件，先接受项目/角色的准确正式、候选与来源身份，再物理清理；原回执保留 pending 和原请求重试。不改项目库、SDK、Home 恢复状态机或独立文件格式，不扩大个人记忆删除范围。代码限原项目 Memory 清理、必要遗忘/来源复用口、两处 Host 删除接线及直接回归。当前实现没有“清完独存候选便立即丢失角色 scope”的已证实问题；只有新复用会逐候选清投影时，才须先固定原 scope 集并验证中断重试，不将预防引入问题写成旧漏洞。

B4 已用非空真实页面复现：删除实际成功、回应故障后，服务 page 已无条目，但页面当前正文、两版历史和重试标题仍保留。截图与公开服务结果已由统筹核对；沿既有页面取消、刷新和原请求重试修复，不新增客户端持久账本。真正 accepted/pending、刷新失败和迟到结果仍待补验。离页后发现并继续原待清理操作的完整入口尚未证明，不能用本片“重新进入不显示旧正文”代替重启后原清理可重试的验收。

C1 的实际 Provider 请求反例另外确认：选中后被删除/撤权，正文已阻止，但工具投影仍附加旧选择 ID。最小修正只移除 App 多余身份副本，沿 SDK 当前无正文回执返回；原 Action DTO 和 SDK 不变。最终补验及根整合仍待完成，先前冻结补丁已作废，不将它作为最终采用物。

**C1 独审后的合同收束。** 上述“直接返回 SDK 无正文回执”仍不足以结算：独审沿实际调用链确认，SDK `omitted` 混合了已入 Context 的重复项和因预算从未入选的条目；后者在后续读取等待期间撤权后，不参加入选正文的末次检查，却仍可能作为普通工具文本中的 ID 进入下一请求。这是已定位的源码反例，尚未完成该窗口的实际红/绿验证；原 17/17 只覆盖进入展开前的变化，不能代替它。当前 C1 24 路径补丁继续冻结待修，不整合为完成。

不能简单删除所有身份：Assistant 的列表后遗忘和替换需要准确 ID，现 Context 正文没有身份映射；只删除 `omitted` 也会使已由任务/常驻读取的重复项无法寻址。统筹按现 V0 决策授权收束最窄 SDK 合同：由原 Context 主人把需要展示的 canonical 身份与对应正文作为同一受控数据计量、刷新、失效移除和发送前检查，App 模型工具只返回有界状态与预算；不新增读取主人、授权缓存或另一套循环。现 `context-pack` 槽刻意不接触 canonical Memory，不能借它绕开该边界。是否复用现配置做明确开启、最小字段与压缩/续聊行为，先核实际合同再冻结实现；没有模型寻址需要的 App 不应承担无用的身份 token。此处尚未批准新 SDK 提交或换包，不把讨论中的形状写成现役公开能力。

**A3 隔离实现冻结。** 五个生产文件复用原项目删除回执、Memory 遗忘主人和 Storage v1 文件，已使“删除项目后恢复旧 Home”反例转绿；个人记忆保留，项目来源重投被拒绝。最后复核另实测了仍保留项目的 demo reset 路径：原 SDK 清理结束前的新候选，曾被最终 scope 账本清理顺带抹去。现只在最终账本事务前复用原写观察与当前范围检查；发现新身份保留原 pending，不动态删除新目标，也不撤回已接受的遗忘。

最终三个直接文件 14/14，覆盖公开 HTTP 正常删除、物理/账本待清理后恢复、来源防重学、候选独存角色、原回执重启、后来的新身份以及真实交错与取消；原无 SDK 两路径 2/2。复用的 A2 三文件 26/26 是最终围栏前的分批证据，不能合称一次最终全跑。统筹已核对实际代码、测试主体和日志；本片十文件精确增量尚待独立深审及根采用，不结算 Session 归档/删除、整包或完整 V0。

**C1 可寻址 Context 的本地实施决定。** 统筹核对独审方案后，按用户本轮决策委托采用最小 A 方案：在已有每 Run Memory 配方增加可选 `addressable`，默认关闭并按 Run 冻结；开启时由初始选择与展开的原装配点，从同 canonical snapshot 派生模型可见的 ID 和 scope，和正文放在同一个不可信数据对象内。只增加现 Context reference 的必要投影注解，验证它与 canonical 元数据、entry 形式和完整包装一致；不新增 registry、读取主人、授权缓存或第二份身份表，不改 Memory 存储与 Session 事件。

这类可寻址数据块在原 history 的压缩分区中保留，既不作为指令，也不交给摘要器抹掉身份与正文的对应关系；失效检查优先于保留，仍整块退出。身份包装和后续各次请求的窗口占用均收费，共用原 Memory/token/总窗口限制，不能加预算或退款；窗口确实不足则按原合同失败。未开启的 App 保留现包装与摘要行为。Molis 后续需成套开启并将模型工具回执改成无身份状态/预算，同时保留本人 Action DTO；必须用实际下一请求中的 ID 完成列表后遗忘/替换，并覆盖 task/resident 重复、预算省略、压缩、撤权交错与新 Run。不能把脚本预知的 ID 填入工具调用冒充寻址验收。

本决定只授权从干净 SDK493 建立隔离树实施、直接红/绿、原构建/公开 API/干净消费者检查和独审；新 SDK 提交、Molis 换包及其它暂停步骤仍待具体交付后批准。现 `omitted` 仍是可信 App 的历史关联事实，不是返回时的读取许可；本刀关闭模型消费出口，不声称修正所有消费者的回执语义。普通模型/用户复述及旧工具历史不因该注解自动清除，C3 仍须沿原件/旧开场合同单独验收。

**B4 页面前置的复核与资源决定。** 统筹独立核对 v2 窄补丁、真实页面与最终三个文件 23/23：除正常、丢回应、accepted/pending 外，另保留了真实 409 反例及修正——删除未接受时，新成功管理读取显示当前版本；原删除 ID、参数和旧版本不变，重试仍冲突；迟到历史不回显。删除在途期只使用页面内临时标志与现 reader 失效，结束后读取权限仍由服务决定，不以待重试 Map 代替授权或假报回滚。

资源独立实测 51 项，仅 workbench.js 从 1,087,108 增至 1,088,326 B（+1,218 B），其余 50 项不变。沿用原请求 Map、reader、重画和错误控件后，这部分用于及时清除正文及保持冲突后的可操作性；统筹按用户本轮决策委托和现行页面资源规则完成必要性评审，单独批准本次该资源精确增量。它小于该规则要求另问用户的单资源 10 KB，未复用旧额度、未新增资源或改变门禁逻辑；根采用后按准确 main 基点及最终实测登记，不能预留余量。离页/重启后发现原待清理操作与固定批量仍未完成。

**A3 独审阻塞，v1 暂不采用。** 独立审查定位了未被上述测试覆盖的跨 scope 窗口：现实现逐 scope 执行“接受→物理清理”，首个非空 project 清理失败便退出，后继 character 虽已固定预览却尚未写独立决定。恢复只合并该独立文件，不能从旧快照找回后来项目删除回执；后继角色因此存在复活路径。当前为源码链明确、实际反例待补的阻塞，原 14/14 不代表覆盖它。统筹已要求原写手补首 scope 失败与后继角色的真实恢复反例，并优先复用现流程改为所有固定 scope 接受后再物理清理；Storage 接受本身失败仍按实际接受事实说明，不许宣称跨 scope、独立文件与 SDK 原子提交。未授权为此新增格式、数据库或恢复状态机。

随后该疑点已实际复现：沿公开角色创建/发布、Assistant 原件及记住入口形成角色正式记忆和关联候选，首个 project 物理清理故障后独立决定只有一项；恢复旧快照，项目正文仍受保护，但角色列表、分页和候选均重新出现。统筹已核原失败日志，批准仅分开原“全体接受”与“物理清理”两阶段，保留固定计划、子操作、末尾围栏和每范围的 SDK 确认后补清顺序；还须验证后继接受本身失败时零 SDK 清理且准确保留已接受部分。此修正尚待最终窄验证与再审，不能用之前的隔离通过覆盖本次失败。

**A3 v2 与 B4 页面前置已在根组合验证。** v2 已关闭上述跨范围 P1，独立复审未发现新的确认 P1/P2。最终沿原流程先固定全部 scope/preview，再接受全部范围，成功后才物理清理；第二次接受本身失败时，本次 SDK 与 ledger 清理均为零，先前已接受决定继续拒读，未接受范围不被报告为已遗忘，重开后用原操作继续。此处仍不是跨 scope 原子事务，也不扩展到整个项目业务备份的抹除。

完整十文件补丁已精确采用到 `5a7e29ab8` 根，既有暂存区及其余 8,136 个源文件保持原字节。B4 页面 v2 也已采用：删除派出后及时清除展示副本，失败保留原请求，真实版本冲突后可重新读取当前条目，旧请求重试仍冲突。最终根原整体构建、四文件组合 19/19、原无 SDK 两路径 2/2，以及准确 main 的健康、包边界、API、Action、页面资源检查均通过，安装指纹已刷新；没有 Full。资源仍为 51 项合计 7,414,314 B，workbench.js 为已审定的 1,088,326 B，本次 A3 没有额外增长或门禁变化。原 Swift 缓存沙箱失败和既有构建警告保留。

上述结论只覆盖项目/角色记忆删除恢复及已执行的页面路径；没有结算 Session 遗忘、离页/重启后发现并继续原待清理操作、分类固定批量、C1～C3 场景闭环或完整产品与用户验收。原 SDK493、B1/B2/B3/A1/A2 已有证据不因本次组合自动扩大成整个 V0 通过。

**C1 SDK 本地候选已冻结，尚未采用。** 在干净 SDK493 基点上的可寻址 Context 增量为 19 个明确文件，其中 7 个生产文件；默认关闭，开启时身份与 canonical 正文同源、同预算和同失效检查，压缩保留仍是数据，不是指令。原 Context、组合、展开、压缩、Session 和当前授权等八文件分批有效结果为 114 项；原打包后独立安装消费者、构建、类型、API、粒度和文档检查通过。独立深审核对实际增量、调用链与日志后，未发现新的确认 P1/P2；前几批环境与夹具失败原样保留，不能写成一次全绿。

用户现已明确批准：仅将这 19 文件作一次 SDK 本地提交，并在隔离 Molis 工作树采用验证；不推送、不跑 Full、不付费、不提交 Molis、不操作真实 Home。SDK 已本地提交为 `7155836f563407d01a4d9a0e134cac84359096b6`；统筹独立核其父为 SDK493、准确 19 路径、提交差异逐字等于独审冻结补丁、源树干净。隔离 Molis 采用仍在执行，根尚未换包。`omitted` 仍是可信 App 的历史关联信息，模型出口必须改为无身份状态回执，并成套启用上述数据身份；当前 Molis 24 路径 C1 补丁仍待这项接入和最终实际请求验证。SDK 脚本消费者的安全投影不代表 App 已修好，也不结算 C3 旧开场、普通历史副本或真实模型理解。跨 scope 同文和父子 Run 的新增身份动态组合没有专门实操，不扩写验证范围；不依赖新包的 B4、C2/C3 App 合同与实现继续推进。

**B4 后续实施合同：原操作发现与选中批量。** 统筹按本轮授权确定最小闭环：先由原 marker 有界枚举和独立遗忘事实提供本人 `memory.operations.list` 查询，再用原 change/clear 写入口继续清理；分类列表的勾选集合通过 `memory.batch.preview/apply` 固定 ref、所见版本和原 SDK operation，不能把当前页或未穷尽筛选当作全部条目。Memory 拥有计划和逐项投影，Storage 只读写原 marker 表，AgentHost 薄桥复用当前 SDK preview/mutateBatch；浏览器只展示、确认和转交无正文原参数，不新增持久命令库、后台重试器或 resume 写口。计划按原 marker 合同保存，新增完成投影也只在该主人里，不改数据库版本、独立 forgetting v1、SDK 或 Home 恢复格式。

删除批量和现 scope clear 统一复用 A3 的接受/物理清理分离：全部固定组接受成功后才开始物理清理，关闭现 clear 的同类首组物理失败窗口；接受本身失败仍保留真实部分结果，未接受组不算已遗忘。原完整计划不得丢，重试不追随当前分类、新身份或后来版本。停用不接受遗忘、不清正文；历史与完成事实由原 SDK 回执和对应版本证明，不能拿当前正文或 version+1 猜旧操作成功。缺完整请求或结果证据时明确需对账，不合成旧命令或伪造完成。

沿现本人管理授权、当前范围和原实际提交检查接线；发现查询不向无权调用者暴露身份或数量，查询成功不等于原清理完成。页面进入/刷新/重启后重新发现原待办，人明确继续才执行；确认前取消零变更，接受后取消只停止后续清理。验收覆盖真实 SDK/SQLite/HTTP 和非空页面的离页、进程重启、逐项冲突、部分失败、SDK 成功而补账失败、两个合法 owner、预览后新增条目及权限变化，保留原 B4 删除反馈回归。仅在隔离工作树本地实现，公共合同快照走原工具；资源先复用和实测后逐项评审，不继承旧额度，不恢复提交、换包、Full 或用户 Home 操作。

**C3 App 实施合同：可信开场与最后派发。** 沿当前 SDK493 的 `readOpening` 接入主 Run：Session/Run 必须精确匹配原 SessionIndex 唯一未拒绝 attempt，证明的是实际传给 SDK 的 caller task，而不是本人 raw 原话、latest 或展示文本。只改变后续模型投影；旧记录仍按原权限完整可读，缺失/歧义明确拒绝续聊，不自动另开会话或改用 digest 绕过。已批准的“未知旧段不继续发送”由原 SDK `history-projected` 事件产生现 notice，实时与重启共用原投影，不存第二份提示或正文。

子 Run 不借旧 prompt 回填补造来源。当前 SDK493 的 `onStarted` 只在 registry 本次实际新建 child 分支调用，幂等已有项与恢复不补触发；由原父 SessionIndex 的本次 attempt 保存精确 parent Run、child Session/Run 的无正文 caller-only 生成事实，不能给旧索引补标；沿 recordAttempt 返回的本次索引交接，不能依赖父 run_id 已经回填或猜 latest。只读 child 继续不创建自己的 App 归属索引，读取其任务说明时沿父事实和 SDK 公开回放确认唯一 caller 开场。对原公开可续聊的新 child 保留正常行为；旧 child 缺证明时保留查看、明确不带未知开场。Coding 继续说明使用主人可证明的精确 task 投影，不能仅凭一个新 Run 标记就转发 raw user 串；普通 assistant 回应、本人有意复述、peer/steer/carried 仍服从原历史合同，不借本片泛清洗。必要子任务输出合同、严格 schema 和版本一起同步，不扩大无 App 索引 child 的公开入口。

最后派发只补现 Agent/Coding/Assistant 链及其共享 MCP 组合：原异步 `beforeDispatch` 可交回同次同步收紧闭包，各层保留并求交，Node 将其交给 SDK493 已有实际 transport fence。复用原 caller/安装世代、Character、MCP 来源及线程 retained guard，不延长启动 invocation，也不在末尾改抓新世代。没有同步闭包的通道不能假装已有最终授权保证；不把本片扩大到所有独立图片、TypeSafe 或有界推理消费者。未开始 transport 的拒绝保持未派发，已经发生 CONNECT/前跳则保留真实事实，不按错误码清零。

本片须先实测上述源码候选窗口，再以真实 Node/临时 Home/loopback 的最终请求证明：旧额外开场不发送而 raw 可查看，正常新主/子 Run 与重启不误拒绝，未知 child 说明不经 Coding 继续/digest 回流，真实 notice 可见，以及 App 检查后 SDK 等待期间撤权/取消仍在最后发送点拒绝。保留原件与补充、当前 Memory 检查、预算和回执；缺口按实际未验路径报告。允许在原 AgentHost Session/启动/流/子任务投影、进程内 authority/dispatch 窄口、必要 Coding/Assistant 消费者及相关合同和直接回归中实现，不改 SDK/vendor、Storage/Home 格式、CI 或验收门。与 C1 的共享启动文件由统筹最后串行融合。


**C2 实施合同：Coding 完成后沿原队列形成。** 统筹核对现役调用链和独立来源边界后，确定沿 Coding 原 follow kept job 接纳真实 completed 的本人原件；failed、派生接续及未成功 receipted 的请求不借此形成。复用原 `memory.learn` kind、稳定 key、唯一 runner、`learnFromWork`、SDK form 和 v3 晋升，不另建队列、表、原件副本或执行循环。Assistant 保留自己的 Host owner 入口，沿同一最终来源检查保护其实际使用的全部 Assistant Session。

三个必要边界为 Host `memory.learning.enqueue@1` → 原队列 → 当前 Coding 自有 `memory.learning.run@1` → Host `memory.learning.form@1`。它们都是 plugin-only、concurrent、metered command，不设 HTTP、模型工具或 MCP 入口；JSON 只收 session/run/task 引用，不收正文、分类、actor、安装身份或授权。沿现 pluginOnly 协议使用 permissions=[]，仍要求真实 issued caller、当前 activation/原 registration/资源 grant、本人可信原件、原 Run 持久配方与当前 enabled/form/learn/consumer/plugin/class 策略的交集；不提供通用 memory.write 权限，不把后台调用变为 person。缺失原冻结配方或来源证明即拒绝，不补默认值。

接纳由 Host 从原 owner 与 canonical 输入读取固定 refs，原队列只存 owner、当前持久 installation_generation、精确 owner action/provider、Session/Run 与原件 refs，不存正文、配方副本或回调。运行时从现 Project PluginPlatform/PluginHostExecutor 取得当前已正常装配且 running 的同安装，只经实际 HostSession 的 actions.invoke 调用其自有声明；不直接 handler、不拼造 caller、不自动启用或重装。跨重启按持久 installation_generation，进程内 supervisor epoch 不得冒充安装代。queued 重启后可重新进入当前 owner；running 仍按 SDK 原规则进入需对账，不自动重放未知执行。

真实 Coding 队列首次接纳后曾因自有动作发现按 user audience 查询而拒绝 plugin-only owner。必要修正只在当前真实 invocation 属于本 activation、原 audience 为 plugin 时，让原 discover 沿该 invocation 的 actionCaller 限制及本 activation 已签发 caller 查询自己的已声明提供方；外部、别的 activation 与撤权调用仍拒绝，不扩大动作 audience，也不通过直接调用 handler 绕过目录。依赖调用重建 caller 时保留并求交原活来源检查，不能被新 JSON 或可变插件视图覆盖。

Coding owner Action 必须 await 嵌套 form 的全部工作，在本次调用内提供只会收紧的同步 `assert_memory_sources_current` 控制；该函数不序列化、不放 kept job、不延长已返回 invocation。Memory 在现 snapshot/formationSources 已选定完整 refs 后、操作接纳和 SDK form 前，沿一个 `bindFormationSources` Port 绑定本次实际来源。Host 按现 SDK Session owner 识别来源，把所有实际 Coding refs 交当前 CodingSessionStore 同步核未归档及 runtime/project 映射，Assistant refs 仍由原 Assistant owner 核实；不让 Host 读 Coding DB、不新建 owner registry。已有 pending 可引入其他 Session，不能只检查本次触发 Session；跨主人不被原 SourcePort 允许时保留完整 refs 并拒绝整次，不能删来源来换通过。SDK candidate、晋升与 ledger 实际提交，以及 extractor 最后派发，都复用同一活 control 和原当前权限/遗忘屏障；返回来源超出原集合则需对账，不临时扩权。

原 schedule.enqueue 增加第二个活 control 参数，直接转发 SDK493 的 signal/beforeCommit；异步准备返回同次同步末次检查，首次持久接纳前撤权、归档或取消须零新任务。无持久 queue 或 owner/source-check 时明确 unavailable，不回落到 fire-and-forget。已提交部分保留原 key、operation、candidate/version/source 事实，不伪称回滚，不重造候选。普通重启、禁用、重装、旧闭包失效和实际补账失败分别验收；不承诺捕捉队列未观察到的每次启停历史。

实现范围限现 Memory learning/host/effect、必要 PluginPlatform/Executor 自有 Action 装配口、Coding 原 follow/routes/manifest 与一个完整 learning 职责、schedule 薄桥、上述公开合同和直接回归。重启后的项目引用复用 system-agent-service 原 Catalog owner 的 projectReference 窄装配，正常准备后取当前平台，不另造 caller、项目缓存或 Runtime。新协议可用一个 contracts memory-learning 文件集中声明，不拆空层。现 Plugin Runtime 的 callback-context 只增加对该活来源检查字段的剥离，防止可变插件视图接管控制；原 invocation 的真实 caller 继续保留该限制，不改 Runtime 状态机。对应 README/合同与原生成快照同步；SDK、vendor、锁文件、数据库/Home 格式、队列状态机、CI、门禁逻辑、形成算法与晋升标准不变。先用真实 Coding 生产入口取得原失败，再验完成触发、完整跨 Session 来源在模型等待后的归档、实际 Storage/ledger 末次拒绝、原操作补账、queued 重启及重装隔离；脚本模型不作为语义收益或用户验收。实现只在独立本地树，最终与 B4/C3/C1 的共享入口由统筹安排串行整合。

**C3 v2 已完成根采用。** 独审确认的三项 P2 已关闭：重复或 refused 的父 attempt 不再充当 child 的唯一来源证明；缺字段、非数组等坏证明只使安全续用不可用，原始列表仍可查看；无法核验的旧开场明确提示新建会话并补充背景，不让用户在同一不可恢复会话中反复重试。真实 Node/loopback 的 indexed 与只读 child、重启及拒绝续起无新增 HTTP 均有直接证据；成功投影 notice 的补背景提醒与拒绝提示分开。

审过的 32 路径增量已精确合入根 `5a7e29ab8`，既有其它源码、spec、vendor/锁文件及真实暂存区保持不变。根整体构建、七个明确文件一次通过，以及准确 5a 的健康、包边界、API 和 Action 检查通过；统筹复核实际增量与原日志。三个新文件通过独立临时索引纳入原健康扫描，基点仍从提交对象读取，没有修改真实索引、检查实现或基准。此处没有 Full；完整工作台旅程、真实模型和用户验收仍未完成。C1 后续融合必须接收并执行 C3 的同步派发闭包，不能只 await 后丢弃返回值。

**B4 冻结候选与本地资源审查。** 原操作发现、固定选中批量和重试页面已在独立树冻结，尚待独立故障恢复/并发评审及根采用。真实 SDK/SQLite、页面进程重启和原请求继续已有定向证据；原 CAS 暴露的部分清空显示、重试节点失效和空标题均已修正，保留首失败。五份旧 Memory 夹具改接真实 StorageOwner、fresh Home 初始化及当前 agent-runtime 路径；没有放宽生产遗忘保护或原断言，最后一处公开装配接线变更另行复验，不冒称原扩展批次一次全绿。

按用户本轮决策委托及现资源规则，统筹已审定本 B4 的 workbench.js 精确一次性增长 `1,088,326 → 1,093,938 B`（`+5,612 B`），其余 50 项不变，51 项合计 `7,419,926 B`。增长覆盖原操作发现、固定选择/结果序号及实际重试修复；复用原请求、reader、Map 和确认框，不保留已遗忘正文。仅登记最终实测数，不留余量、不改变门禁逻辑，原候选较小数字不另作额度。该资源决定不表示已独审、已合入或 V0 验收通过。

B4 随后独审确认两项阻塞，原绿色证据不能将它们结算：现 clear 计划只有完全结束才存 `complete:true`，新发现错误地要求未完成计划也有 boolean，致使重开后丢失继续入口；新通用重试卡又会对 `complete:false` 显示成功且不更新逐项结果。真实 Node/SQLite 已复现前者，后者由现页面确定调用链确认。原负责人正按现 clear 计划合同修复发现，并让原按钮与恢复卡共用逐项结果展示；不增加 resume API、迁写 marker 或放宽原断言。验收增加真实重开继续、连续部分结果和最终完成的页面路径，修后重新冻结受影响内容。低层 Service 同 preview 并发可覆盖 marker 的探针亦保留；当前本人入口同 Home/项目串行且原 binding 不许跨队列，未确认可达产品路径，不据此增加锁或新状态；若未来开放并发入口，须先补该合同。

**C2 已完成根采用和组合工程验证。** 独立审查未确认 P1/P2；44 路径精确增量已并入含 C3 v2 的根，六份共享 API/Action 快照由组合源码重新生成，保留 C3 的原件证明与最终派发围栏。根整体构建、一次七文件定向批次、准确 `5a7e29ab8` 的健康检查、包边界和 API/Action 检查通过；统筹核对实际融合、原日志及反向补丁检查。其余 8,110 个原文件和真实暂存区保持不变，新增路径只在独立临时索引中纳入原扫描，不改变基点、源码或检查门。

定向证据覆盖 Coding 正常完成形成、失败/派生输入不形成、完整跨 Session 来源、撤权末次拒绝、原操作补账、排队重启、安装代变化，以及真实进程退出后 running 进入需对账而不自动重放。补账仍实际调用两次提炼，保证同一候选与版本，不承诺模型只执行一次。C1、B4 和 A4 尚未因此完成；脚本模型与本机 SQLite 证据不代表真实模型收益、完整产品旅程或用户验收。

**B4 v2 资源和复核。** 两项独审问题已按原 clear 计划与结果展示修复，直接回归和真实进程重开后的恢复卡路径通过；最终结论等待独立复审及根组合。共享校验检查原 owner、固定身份/版本和 SDK 决定，未完成计划不补造 `complete:false`，坏计划仍需对账；原按钮与恢复卡共用逐项结果，部分完成保留同一 fingerprint。统筹已读窄差异，按本轮委托审定相对 v1 仅 workbench.js 再增 `166 B`，本片总额为 `1,088,326 → 1,094,104 B`（`+5,778 B`），其余 50 项不变，合计 `7,420,092 B`。此数取代上一候选的本片额度，不叠加、不预留；不恢复提交、换包、推送或 Full。

**A4-L 先行合同：会话归档与恢复接回唯一主人。** 统筹核实现能力后，确定先补现 SDK493 已有的生命周期薄口，再接 Coding/Assistant 业务主人；不等待可独立完成的 Knowledge 反例核查。新增 `agent.session.lifecycle.read.v1`、`agent.session.archive.v1`、`agent.session.unarchive.v1` 三个 version 1 Action，沿现 plugin-only、project scope、issued caller、当前安装与原效果链，输入为严格 `[AgentSessionRef]`，输出仅 `{session,state:"active"|"archived"}`。原 session/status 合同不改形。Adapter 可选 `sessionLifecycle` 由同 Runtime/SessionIndex 和 SDK 当前打开结果读取真实 owner/state；owner 只供 Host 核 actor、项目、插件及安装，不给插件自报。缺能力明确不可用，missing/purged 明确拒绝；纯查询不加载执行恢复、不启动 Run，写入不 detach 原检查或新增执行者。

归档顺序为原业务 busy/活 Run/恢复检查 → SDK archive → 原业务 guard 下设置 archived；恢复必须来自本人明确决定，先恢复原业务位，再调用同 Session 的 SDK restore，不能新建替代 Session。没有 runtime_session_id 的草稿只改业务状态。任一第二侧失败、取消或丢响应保留已发生事实，显示哪侧未完成，不反向补偿或谎报完整成功。重启读取两侧，不从不一致状态猜原意图；本人可明确继续归档或恢复。沿原 owner 调度和实际映射/当前状态守住相反请求，SDK 无公开 expectedVersion 不得伪称已有 CAS。只在真实反例证明现机制不足后提出最小必要增量，不预造 intent、phase、锁、数据库或后台续做。

Coding 复用原 user-only `coding.sessions.update` 与 PATCH 入口的 archive 布尔值；新增本人只读 `coding.sessions.list@1`/`GET /sessions`，按 archived、limit（1～100，默认50）和绑定项目/状态/原排序位置的游标分页，返回原业务记录和 next_cursor，不读取 Run 正文。原目录加已归档切换与同入口恢复，不建第二面板。Assistant 复用受保护 archive HTTP、原 Service/Store 和线程恢复用例，只管理自己持有的 work.session_id，保留工作组忙碌与 followup 规则，不借父工作修改别的插件执行 Session。

SDK archived 与业务 archived 对来源形成取交集，复用 C2 完整来源检查及 C3 最终派发，不以能查看历史代替可形成。先测 SourcePort 读 active 后等待、合法 archive 已成功、旧候选/晋升/ledger 随后提交的真实窗口；原门能拒绝就不添新状态。归档/恢复保留同记忆身份、正文、paused/disabled 和原期限，到期不自动续期，不额外调用 AI。必要改动限现 AgentHost contracts/registration/Prologue adapter、Coding 原 store/routes/目录和 Assistant 原归档/线程用例、现来源消费者、对应 README/词典/生成快照及直接测试；SDK/vendor、Home/Storage 格式、门禁和验收不变。

本片验收包括两个业务入口的正常/缺能力/错 owner/跨安装、忙碌拒绝、两侧失败与取消、相反请求、重开后真实状态和来源末次拒绝；全部用显式隔离 Home、真实 Node/SQLite 和本机受控模型。Knowledge 隐藏保留/同内容恢复零整理、可信 Session 分类与固定遗忘仍须各自接线验收，不被本片结算。原 Session 永久结束及旧备份恢复的未结边界保留，不把“清除仅本会话使用的记忆”说成删除整条业务对话，也不擅自新增整对话删除 UI。

**B4 v2 已完成根采用。** 独立复审关闭原两项 P1/P2，并以真实 Node/SQLite 补验空范围、空 project 分组加非空 character 分组及损坏 SDK 决定的拒绝。完整 34 文件与一份明确获准的组合测试修正已并入含 C2/C3 的根；原 API/Action 快照按组合源码生成，原暂存区与其它实现不变。整体 build、B4 核心与两浏览器文件、五份夹具、C2 全形成及 C3 dispatch/run-context 的相关定向证据闭合。首次 11 文件组合有一份旧目录合同失败，修后只重跑该文件；此前通过结果不冒称最终一次全批通过。

该失败来自旧测试认为插件看不到任何 Memory 动作，而已批准的 C2 专用形成命令现在可发现。修正保留普通读/写/删除的原拒绝断言，精确要求仅新增的 enqueue/form 两项；真实 issued Home plugin 调用两者仍被项目范围门拒绝且正式/候选为空。错误的初次 provider 归因及两个新断言准备错误均保留，没有改生产权限或放宽旧断言。完整当前文件名单经统筹独立对比为 8,155 项，与健康临时索引零差异，含全部 52 个本次新增源/测试路径；基点仍是准确 `5a7e29ab8`。健康、边界、API/Action 与资源检查通过。静态合同 832 行和 Service 文件 1182 行/类 1030 行/52 方法按已审职责登记，门禁逻辑不变。workbench.js 为批准的 `1,094,104 B`，其余资源无新额度。没有 Full、C1 采用或整体 V0 验收。

**A4 Knowledge 实际缺口。** 隔离生产 Coding/Action/Search/Knowledge 链已经复现：归档后未编辑卡被删、编辑卡变为 missing；列表/搜索均隐藏，但同 owner 的公开 agent-audience 按 subject 仍能读取两份正文，编辑卡旧 ref 也可读。同正文恢复且 updated_at 改变会再次整理；恢复原目录版本时，编辑卡复用现 organized_revision 而零整理，未编辑卡因已删除仍需整理。恢复部分使用隔离 owner 工程探针，因为当前产品没有 unarchive 入口；它不是完整用户恢复或真实模型选工具证据。下一步必须由来源主人明确隐藏保留与真删除，并保护直接读取，复用现 missing/cardSeen/organized_revision；不能只修列表或把资料卡删除当保留。updated_at 同时承担当前并发 guard 和目录排序，不能为了省模型而停止更新它。具体来源窄口与内容版本合同先核现主链再冻结，不恢复已取消的旧库转换。

**A4-K 实施合同：隐藏保留与同内容恢复。** 以已复现的 Coding 来源为当前消费者，在现 Action subject 合同增加一个轻量状态协议：输入仍为 subject-reference，输出类型 `molis.subject-state.v1`，严格输入 `{subject_id}`、严格输出 `{subject:{kind,id},state:"active"|"archived"|"deleted"}`，不回正文、安装或授权。Coding 的 `coding.subject.state@1` 及现 routes/manifest 中的只读入口，仅从原 SessionStore 投影；只有当前 owner 获准读取后确实不存在记录才是 deleted，权限、安装、项目或存储失败都是未知。它不表示永不恢复的 tombstone。其他 source/reader 的 strict schema 与版本保持。

现 Knowledge Host 经当前 Action 目录，把状态查询固定到原来源和 subject reader 的同 provider/plugin/project 与本次当前安装；同次控制继续经过原 Action 权限，不按 subject kind 换一个提供方。Organizer 只对目录缺失的既存卡经可选 sourceState 窄口询问：归档保留所有卡内容和人工字段、只置现 missing；当前 owner 明确 deleted 才清卡；unknown 或 active 但目录尚缺失则保留 missing、零整理。当前 live provider 没有状态口且卡没有本片 `content-v1:` 标记时，才按未采用此协议的现来源行为处理；provider 缺失/不可用，或已有采用标记而能力缺失，一律 unknown。这个标记只选择更保守的处理，不能当作读取授权或安装代。卸载没有被证明会清掉所有旧卡；现卡/索引未保存 installation_generation，因此本片只证明本次当前提供方一致，不宣称跨重启旧卡安装代隔离已完成。

Coding 的通用 subject reader 在起点和最后一次异步读取后核当前归档状态及原映射，归档时拒绝返回正文；本人原历史仍由现详情入口查看。Knowledge 原文公共出口对 raw subject、旧 ref、missing 卡和没有卡的请求都核当前来源状态，非 active 拒绝，保留原 excluded/权限门；read、outline、grep、locate 和实际准备返回的片段共用该检查。列表/搜索只检查本次有界结果的轻量状态，不重新读取全库正文；现索引/卡状态不成为授权缓存。原插件材料读取沿原 owner-reader 接线，不能新增 person 升权。

保留 updated_at 的原业务 guard、排序与 Search 更新语义。对采用本状态协议的当前来源，使用 Search 已经读取并保存的有界 title/summary/content，按固定顺序复用现 `searchRevisionOf` 生成 `content-v1:` 内容 token，交原 KnowledgePiece.revision、card.revision/organized_revision/cardSeen；不引入数据库字段、摘要器或额外全文 I/O。相同材料恢复后直接复用，内容变化才进入原整理流程；改变正文的现 owner 写入口仍必须触发原 Search 更新门。旧 opaque 卡不转换、不猜原材料；无法独立证明对应关系时保留原内容与版本，沿现失败说明提示本人手动整理，不能自动调用模型补造证明。

改动限现 subject 合同、Coding subject routes/manifest（必要时抽一个完整 session-source 职责）、Knowledge Host、现 Organizer/Service 读取出口及相关状态说明、README、生成快照和直接回归；不改 SDK、Storage/数据库、全 source 索引协议或门禁。验收用真实两个已完成会话和两张已整理卡（仅一张人工编辑）：归档后两卡保留且所有指定读取拒绝，本人历史仍可看；A4-L 的真实恢复后时间语义正常、内容 token 不变、零新增整理；再完成一轮真实受控 Run，只让确实变更的一张卡整理。状态口不可用/撤权、未同步索引、版本不明卡和明确手动整理另验。没有真删除产品入口时，不把状态口单测当真删除旅程；最终与 A4-L 串行组合，完整 V0 和用户验收仍待完成。

**A4-L 已复现的最终来源窗口。** 仅接合法生命周期薄口、尚未改来源门时，SourcePort 读完 active 原件后等待，另一合法 archive 成功，旧候选 proposal 仍正常返回。加入原 SourcePort 的 SDK 当前状态交集后，初次窗口关闭，但实际 Registry.put 的第二次来源检查读完 active、随后原最终授权等待期间仍可成功归档；释放旧调用后候选继续保存。补充定向诊断已观察同一 candidate ID/version 的实际返回、本人授权列表和关闭重开后的列表，重开 Session 仍 archived，证明这条 SDK canonical 候选链确实持久；候选是 SDK 文件存储，App ledger 是另一份 SQLite，不混称两者。

这还不是正式晋升/ledger 所有路径的运行证据。独立并发审查正在核原 Effects 的实际 Session 写入观察、Memory facade 与外层形成 control 的寿命：检查必须覆盖真正 SDK 保存和后续 App 补账，不能仅增加一次异步读取或让单次 facade 的保护提前结束。原失败保留，未将事后隐藏当作拒写；先确定同一主人内有界、可释放、只会收紧的最小同步检查，再实现。归档/恢复 UI 与 Knowledge 独立部分继续；当前不能宣称 A4-L 已工程闭环或产品实操通过。

**A4-L 来源同步终点合同已冻结。** 独立评审确认当前 Node Host 的实际写入在最终同步断言后不再让出事件循环。沿现 Effects 观察当前装配 appId 对应的精确 `appId~sessions` 与 canonical Session id，不匹配其它 kind 或其它 Session；仅保存活调用的观察集合及尚在途的写计数，完成即释放，不保存历史 epoch、授权或 Session 状态。commit、commitBatch、remove、purge、discard 在原异步写门之前使相交观察永久失效，finally 清在途计数；失败、取消、未知结果和归档后恢复均不能重新激活旧观察。关闭 adapter 或结束所属调用后旧观察拒绝使用。新调用仍须重新读取持久真值，无关 Session 的写不得误拒。（2026-12-28 补充：后台学习只取已结束回合的原话，它的观察用 `goes_on`——同一会话接着聊产生的写入（下一轮、标题、目标）不使它失效，归档、移除、交接、被拒的写入和归档后恢复照旧使它失效；其余调用不变。此前本人一发下一句，上一句的学习就作废。）

Host-only lifecycle 增加可释放的同步 observeWrites 薄口；三项公开 Action 的 strict shape 不变。原 App SourcePort 增加同步 capture，在读取前按全部实际 refs 建立 Session 并集观察，原 resolve/check 继续核 owner、安装、项目、本人原件和 SDK active；SDK SourcePort 的布尔合同不改。MemoryAuthority 原调用/Run frame 持有并在 finally 释放观察，每次异步返回及最终 assertCurrent 同步检查；新增来源只能追加，不能刷新较早失效的检查。同一断言接原 promotion 的 undo.prepare/record 最后同步位置。外层 formationSourceBinding 单独持有实际来源并集直到 Coding/Assistant 形成和补账全部退出，复用现 controlledMemoryLedger 的每笔 SQL 前检查，不借已结束的内层 frame 冒充保护，不新增 ledger 或存储格式。

本增量允许现 prologue-effects/node/node-port/lifecycle 合同、prologue-memory-authority/promotion 接线、memory-sources、memory-learning/learning-owner、相应 README/API 与直接测试；仍不改 SDK/vendor、Storage 和门禁。A4-L-SOURCE 验收保留两处原失败窗口并检查拒绝后的授权列表与真实重开；另验两源并集、无关 Session 正控制、归档恢复 ABA、新调用、失败与释放、晋升/补账实际末端及业务第二侧失败。候选、正式条目和账本分别检查增量，归档前已发生的事实仍保留并按原 pending/对账处理，不假装跨库事务或自动重放。证明仅覆盖当前独占 Node Host，不扩称任意异步 Host 或跨进程安全。

**A4-K 必要接线补充。** 实际 Assistant 开场走原 knowledgeCatalog 薄桥而非 knowledge.list；允许把这条现桥及其调用点改为等待同一有界状态检查，不能留下标题/简介绕路，也不新增目录或轮询。列表 total/sources 继续表示原授权目录索引的计数快照，不能说成逐项实时状态总数；返回 pieces 逐项核当前状态，过滤后不能继续声称 whole 或“全部列出”，相应说明与开场文字同步。严格输出形状与分页定位仍按原索引，不用返回页长度伪造总数。

新状态协议须接入 Plugin SDK 原 subjectProtocolProblems：按精确 output_type 区分 context/state，各自严格校验原输入和对应输出；未知、混搭与多余字段继续拒绝。仅增加这个已冻结协议的校验分支及直接回归，不弱化原 context 合同。Coding 下一轮 intent 实际进入 subject 正文，改变它必须使原 Search revision 失效；允许现 store.setState 增加可选同步原记录 guard，在现 owner 路由复用 updated_at 更新，不改 schema、不删正文。实现须检查配置保存与更新时间之间的失败/并发顺序，不能留下“正文已变而索引仍认旧版本”的成功结果；若两现写主人不能完成这一约束，先报告具体最小修正。

**A4-L 原目录实操补充。** 原页面同时声明外层 directory 与内层 workbench，外层尚未挂客户端；已实际看到归档后旧链接停留、导航失效。允许 Coding 现 browser/workbench 入口为已经声明的 directory surface 接同一 bounded query、owner PATCH、确认与刷新能力，必要时增加一份完整目录挂载职责及现 Host 类型；沿现 ui.invalidate/viewRevision，不改全局轮询、不建第二面板、不复制业务状态机。最终同时观察内外入口的归档、恢复、导航和部分失败反馈，再对最终资源作一次准确评审。上述均为已授权 V0 主链修复，不代表测试或产品验收已经通过。

**A4-L 来源首轮修复证据。** 现独立树按上述合同接入真实 Session 写观察、SourcePort capture、MemoryAuthority 调用/Run finally 和外层形成检查后，原两处候选反例均拒绝；本人授权列表及实际关闭重开均无本次新候选。统筹已读原日志和实际代码，session-lifecycle 与 memory-source-owner 两文件分别 7/7、11/11。最终拒绝来自既有稳定码 agent.memory_read_changed，新测试按真实码收紧且持久结果断言保留。随后统筹发现外层 binding 的业务来源数组虽现主链只绑定一次，重复 bind 时仍会替换较早来源；已要求与观察集合一样保留并集，补其直接反例。此后改动仍待复测，不能把此前两文件说成最终头全部通过；晋升、补账、无关 Session 正控制、目录最终实操和根整合仍未结算。

**A4-K 来源失效补查已收窄。** 统筹曾提出 Goal 标题变化而 Coding revision 不动的源码假设；继续核真实 owner 入口后，尚未找到当前产品修改 Goal 标题的操作，不能用私有 SQL 伪造产品反例。因此不纳入额外目录 metadata hash 或反向通知，保留原 updated_at/state。当前只修已实际复现的 intent 保存失效，以及同毫秒 intent＋title PATCH 把更新时间退回旧值的问题；后者先以冻结 Date 的定向用例证实，再沿本次返回 record 计算更新顺序，未改产品时钟或存储字段。正式内容 token、整理版本与 subject reader 仍按已冻结的同材料合同处理；未出现的动态元数据入口不成为本片工作。

**Session 精确清除的未结边界。** B4 当前固定计划只有正式条目，Session 清除还需选定同 canonical session_ref 的候选；不能按来源相关性扩大到长期或另一会话的记忆。独立遗忘 facts v1 能放固定正式/候选身份，但现恢复会按 memory_id/supersedes 扩选 canonical 候选，原 ledger.forget 又会擦关联候选自身的管理文字；只收窄 SDK purge 而保留后者仍会误伤独立候选。这是实际代码中的范围冲突，尚未把合法跨生命周期组合跑成完整反例。正在核首次交付前给同一遗忘决定明确选择语义的最小办法；不猜 operation_id、不从空来源推断意图、不以损坏账本补造决定，普通遗忘的原关联清理承诺不删减。当前未改恢复实现或持久格式，也不把此清除等同 SDK Session 永久终止。

**本次测试调用错误保留。** 2026-11-04 22:23:24～22:24:53（日本时间），A4-K 子任务将 `--test-name-pattern` 与值分开传给原 runner，值被当作第二 target；单文件子 runner 可能让 Node 在没有显式文件的情况下发现整目录。发现后 Ctrl-C 中断、退出 130，原日志只有 planned 2 files、0/2 completed；pool 的缓冲输出在中断路径未保留，无法核清哪些测试已导入或开始，不能宣称从未启动 Full。统筹独立读取 parser、pool、进程组停止实现及事故日志，并只读核对所有进程的启动时间，原 22:23:24～22:24:54 窗内当时已无存活进程；原精确 PID 未捕获，不补造历史树。唯一已定位的同窗测试 Home 当前为空，只盘点未删除。这是调用错误，不是 Full 授权或通过证据；原暂停不变。后续仅传确认存在的显式测试文件、单份、零重试，不再传名称筛选参数，不修改 runner、门禁或时限。

**Session 精确清除的持久语义已定，公开入口待最终冻结。** 统筹基于用户本次充分授权决定：在这份尚未进入可见 Git 主线的同一独立遗忘文件中，给每项决定增加必填 `selection_mode: "related" | "exact-identities"`，作为首次交付的严格初始合同；不新增 store、数据库、SDK 格式、永久 Session 墓碑或旧文件转换。已核本地 main/远端跟踪 ref 的准确 `5a7e29ab8` 中没有本轮新增的两个 forgetting 文件，全部本地 refs 的路径历史也为空；这只能说明当前可见源码未交付，不能声称外部从未运行临时产物。若发现已有受支持的非空文件，先重新核维护边界，不把本决定扩作迁移授权。

原普通遗忘、B4 和项目清理均为 related，原关联候选及来源屏障、坏账本和旧快照恢复语义不变。exact 仅由可信 Session 清除用例建立：固定正式与候选的 scope/owner/id/version，来源数组必须为空，至少一个身份；不因 memory_id、supersedes 或同源正文扩大集合。未选候选的 canonical、自己的管理记录和历史关联均保留；所选正式自己的 revisions/uses/change/pair 正文仍清，已忘身份不能由迟到回执补回。恢复派生信息须保留两类模式，若同一身份另有明确 related 决定则照其关联范围执行；不能在合并事实时丢掉模式后重新猜测。

接受/重试比较原 mode、scope/owner、全部固定正式/候选及来源集合，同 operation_id 换模式或换集合均冲突。首次接受前重核真实 Session 绑定、当前版本和本人权限，原活 Memory 写观察不得跨浏览器确认当持久授权；先接受全部组再清理，部分接受失败本次零物理清理、已接受事实保留。恢复只凭独立已接受 mode 和固定 refs，不从损坏账本重猜 Session。候选-only 要可发现、可按原操作继续；仅有独立事实但原计划丢失时保持屏障并明确需对账，不重新选当前列表。清除当前固定集合不关闭未来形成，不允许原 canonical 或原操作复活；页面须说明保留对话和其他长期记忆。

文件仍按首次 `format_version:1` 最终 shape 交付，但这不是旧原型读取兼容：新 reader 拒绝旧非空缺 mode，旧原型严格字段检查拒绝新非空决定；未知 mode、exact 非空 sources、损坏事实均拒绝。空决定无歧义。所有本轮 fixture 随明确合同同步，不自动转换文件，不通过回滚覆盖已接受决定；遇到不匹配产物停止使用、保留原文件。Session-clear 的专用 strict Action/操作 union、AgentHost 的原 SDK preview/purge 薄桥及实现路径正在按现 B4 最后核对，本段没有授权实现者猜公开字段，也不结算完整 Session 清理或 SDK 永久结束。

**A4-M 后续实施合同已冻结：本人管理当前会话。** 依赖 A4-L 的真实生命周期薄口、当前 B4 固定操作与上述 exact 决定；分类管理与清理沿同一个可信绑定，不另建 Session registry。Coding 增加 user-only、artifact:read 的 `coding.sessions.binding.read@1`：严格输入 `{session_id}`，严格输出 `{session_id,project_id,runtime:AgentSessionRef|null,archived:boolean}`，在原业务 owner 的 routes-sessions/route-actions 中增加对应 `GET /sessions/:sessionId/binding`；2026-11-05 现役树核查确认此路由尚不存在，前文把落点写成已有能力的措辞在此更正。只读业务记录，不读 Run/正文、不恢复或创建执行。Host 固定当前项目 Coding 的唯一已授权 provider/安装和原 action ref，不能按同名 capability 换提供方。Assistant 由现同一 Service 实例提供自身 work.session_id/project_ref/archived 的窄投影，不碰 executor 的 Session，不由 Memory 读 Assistant 表。

现 Coding runtime_session_id、Assistant work 顶层 session_id 在原写主人中收紧为单次绑定：null→实际 ID；重复同 ID 幂等且不改时间；改成别的 ID 或清空冲突。保留原版本 guard，验证交错首次绑定的失败方不能启动未被接受的 Session；不扩成孤儿清洗，不锁 executor 映射。受保护入口为 `/api/memory/sessions/:kind/:id`，kind 只允许 coding/assistant，id 只是业务选择。保持原 user caller，经业务 owner 和 A4-L 持久 SDK owner 共同核 actor/project/plugin/install/runtime；无执行映射明确不可用、零创建。原全局 Memory 入口不因知道 raw Session ID 得到此能力。

Host-only `ActionCallContext.memory_session` 仅带只读 `session:AgentSessionRef`、`current_scene:coding|assistant`、`target:{kind:coding|assistant,id,project_id:string|null}` 及本次 `beforeEffect()/assertCurrent()`。target 只作导航和原计划匹配；浏览器 body 不得带 canonical ref/owner/actor/install/person。插件回调 dropIssuedIdentity 及依赖调用不得携带此 Host 绑定。MemoryCaller 只收可序列化的已核身份；活控制留在原 memoryExecutionControl，与原权限检查求交，不能 structuredClone 回调或把 plugin 升成 person。非删除写需原业务未归档且 SDK active；管理读允许 archived。已接受清理的继续按原固定 tuple 核 delete，不能为缺失 Session 重新创建或改绑；原 owner 身份也不可核验时明确需对账。

`memory.write@3→@4` 增加可选现分类 shape，lifecycle 允许 session；`memory.change@4→@5` 仅扩该 lifecycle 取值，原 expected_version/operation 保留。session 身份只由上述本人 binding 填入；无绑定或非本人拒绝，不能降级长期。非 Session 改 Session 同一 canonical CAS 写分类/ref；本人将 Session 改长期/短期同一 CAS 移除 ref，不是跨 scope 复制；跨 Session 改绑拒绝。正文、续期、停用、接受候选、移动与采用历史均核同一绑定，保留期限/状态，不准用丢 ref 绕归档/purge。page@2/history/候选口 strict shape 不变，绑定时仅返回 canonical ref 相同结果，cursor 绑定当前 Session；无法证明总数时仍 unknown。全局页面没有业务 owner 证明时不放开 Session 选项，两个现业务页面增加“本会话记忆”入口，复用原 Memory 管理组件。

**A4-M 精确清除公开口。** 同 system.memory 注册两项 user-only、memory:configure、scope=home、subject_kinds=[] 动作，不增加授权类别：

| 动作 | 输入 | 输出及行为 |
| --- | --- | --- |
| memory.session.clear.preview@1（query/read） | 严格空对象 | `{preview_id:string|null,memory_count:integer,candidate_count:integer}`；空选择只允许 null/0/0，零持久清理计划；非空至少一 count>0 才可确认。沿 B4 原 preview 保存约定，不接受不完整扫描。 |
| memory.session.clear.apply@1（command/operation/irreversible） | `{preview_id:string}` | `{complete:boolean,items:SessionClearItem[]}`；原操作来自已保存计划，不收另一个 operation_id。所有原固定项按持久顺序返回，部分结果不谎报完成。 |

SessionClearItem 的身份是互斥 `{kind:"memory",memory_id}` 或 `{kind:"memory-candidate",candidate_id}`，再加必填 outcome（completed/already-absent/conflict/not-executed/unknown）、forgetting（accepted/not-accepted）、cleanup（complete/pending/needs-reconcile）。按决定 70（`SLIM-08` / `D-59`），非安全边界的内部对象不再加 `additionalProperties: false` 硬锁（未知字段宽容忽略，仅保留业务必需字段与 ID 非空校验）。计数非负整数；非空计划 items 至少1。complete 仅全部 completed/already-absent 且 cleanup=complete；already-absent 必须有原决定对应 SDK cleared 证据。顺序固定为 scope/owner、正式在前/候选在后、id，不回正文或来源。原 batch@1、scope.clear@2 和普通删除的 strict shape 不变。

HTTP 仅为上述绑定前缀的 `POST /clear/preview`、`POST /clear/apply`，body 就是原 Action input；项目仍经现 projects 路由，个人 Assistant 经现 Home 路由。预览复用 SDK 已有 session selection 的正式/候选两个完整扫描，独立 purge-inspection 权限由 AgentHost 核当前 canonical owner/操作；普通 management 许可不能替代。保留每项真实 scope/owner/domain version 和原 SDK selection/operation tuple，坏行、partial/issues、未知 scope、未决候选都不得跳过。预览扫描至原计划保存、接受调用至独立决定分别使用本次 Memory 写观察，不能跨确认复用活授权。apply 核原 user、业务 target 与计划一致，再走原受控服务/AgentHost/ledger；跨业务 URL 借 preview 拒绝。

操作发现 `memory.operations.list@1→@2`，不留 @1 别名。原 remove/scope-clear/batch 输出分支原样保留，新增独立 session-clear union，不给跨 scope 计划伪造单 scope。新项共同字段 `{kind:"session-clear",operation_id,at,forgetting:"accepted"|"not-accepted"|"unknown"}`，另为严格互斥 `{cleanup:"pending",preview_id,target}` 或 `{cleanup:"needs-reconcile"}`；后者禁止 preview/target。外壳仍 `{items,exhausted,cursor?}`；输入为原 `{scope,limit?,cursor?}` 或仅可信 Session 上下文可用的 `{limit?,cursor?}`。limit 保留1～100/默认40，cursor 原有界检查与查询身份绑定新增本次 target，普通无 scope 调用拒绝。绑定 HTTP 为 `GET /operations?limit=&cursor=`，不给它自动补 personal，也不收 raw scope/Session。原全局 scope 查询可发现其真实有权范围相交的父计划一次；不扩到别的项目。

候选-only 已开始计划同样可发现；complete 或尚未开始的不列待办。全部组接受为 accepted、全未接受为 not-accepted、部分或不可确认是 unknown。仅剩 exact 独立事实但计划缺失时，在原有权 scope 返回 needs-reconcile，不猜业务 target、不造继续请求；坏当前 ledger 仍明确 unavailable，冷 Home 恢复直接按独立事实执行。原 related 回退保持。页面复用原确认框、pendingCommands、dispatch、restoreCommands、aria-live 和结果行，以显式 kind 分派处理候选；原重试固定 preview body，离页从操作查询找回，不新增 localStorage/TTL/后台队列。普通设置页可沿原计划可信业务导航发受保护 apply，服务器重新授权，不能改走未绑定 batch。

本片允许路径为上述现 contracts/Host Memory 接线、一个完整 Session 绑定职责、Coding 原 routes/store、Assistant 原 Service/Store、Memory 当前分类/编辑/管理/操作及一个完整 Session-clear 用例、AgentHost 原 SDK preview/purge 薄桥、Storage 已有 forgetting/ledger retention/recovery、现两业务页和 Memory 组件，以及直接测试/README/原生成快照；不换 SDK、不新增持久主人或修改门禁。必须验证两真实业务 Session、多 scope、候选-only、混合停用/过期、同源长期与另一 Session 不误清；分类与接受交错、两侧失败、重启原请求、C→M 后仅 M 改 Session 的 canonical 与管理双保留、坏 ledger 后旧完整 Home 恢复及原 related 全部回归。具体源码推导先变成真实红例，再实现；本文冻结合同不是完成证据。

**A4-L 独审阻塞与修正合同。** 已稳定复现非空正式记忆被选中、task retrieval ready 后，受控 Provider 首请求为零，Run 因“原来源调用已结束”失败。SDK startAgentRun 返回的是受理后的句柄，后台执行尚未完成；原 forAttempt 的 start Promise finally 因而过早关闭来源检查，先前空记忆/一次请求用例不能证明该路径。保留原失败与诊断，在现 authority 中将 Run proof 寿命绑定该公开 Run 已发布的 completed/failed/cancelled 事件；start 拒绝立即释放，成功仍及时返回原句柄，不等待任务结束。订阅须处理同步回放与一次退订；原 onFailureClose 注册 authority.close，只维护当前活释放对象集合、终态即删除，不建 Run/Session 索引或持久状态。普通 calls finally、旧调用失效与 bound-first 控制保留。

现独立树已实现上述修正，另以实例 closed 位在准备入口及最后一次 await 后拒绝关闭期间的迟到启动，不新增生命周期框架。统筹已核源码与最终五文件日志：同一 Run 的两次受控请求、公开 Node callerForSession 准备途中 close 后零派发与重开空 Run、原来源和形成回归通过。二次请求的断言检查全文标记，Context 回执只要求非空且全部 response-observed，不冒称独立解析两份 canonical 块或恰为两份回执。独立窄审查确认原 P1 和关闭登记空窗已闭合；终态同步回放清理等细粒度只有源码证明，未单独注入测量，不扩大证据。UI 和根采用仍待完成。旧 C1 扩展断言在未采用 C1 的此基线上仍失败，原测试已恢复为冻结基线，失败记录保留；没有将它放宽或算为本片通过。

**A4-K 查询撤销末端合同。** 真实公开 PluginRuntime/Knowledge 路径已用唯一 call_id＋audit 标记锁定旧 agent 查询，并在释放它之前通过公开目录确认 state 注册已经撤下；旧 knowledge.read 仍成功返回。统筹独立核日志与 Kernel 实现：原 query 返回只校验 schema，虽已有捕获原注册 token 的 assertCurrent，却未用于该返回末端。这不是“后台查询被误拦”或尚未撤销的推断。批准最小修复仅在 `packages/kernel/src/action-service.ts` 的原 checked 返回口对 operation=query 同步调用已有 assertCurrent，再校验/交付结果；不新增 epoch/授权缓存，不让 Knowledge 按 provider 字符串自造授权，不改变 command 已发生副作用的原结算。

允许同步 Kernel README、一个完整的直接 query currentness 测试及当前 Knowledge 撤回回归；其余修改仍按 A4-K 白名单。验收包括同安装撤下/重新注册、等待中撤权/取消、同步 query、正常查询和原 command 控制，必须核旧内容不返回、无错误读取回执、新当前调用仍可成功；使用原 Kernel/Host 相关明确测试文件，Full 仍暂停。原 reader-only 且没有 Search/state 声明的合法 raw-subject 读取已有独立红例，K 只保留未采用协议来源的原行为；已采用/不可用 state 仍拒绝，不能以兼容名义降格。该修复未完成，不把新增合同写成通过证据。

**A4-L 目录挂载实际根因。** Coding 首次未声明现 clientMounts=surfaces，随后补声明又暴露目录 frame 自带 hidden，而现导航只显示其外 plugin-section；页面仍空白，尚未实操通过。已核产品目录由唯一 renderDirectoryPluginSections 包裹，允许原 declared-stages 按 target_slot_id 仅给 workbench.directory 的 frame 去掉重复 hidden，main 默认仍隐藏；沿原外 section 管可见性。补现 declared-stages 的非当前外 section/其它已声明消费者定向检查，不改 Host 轮询或另建可见性状态。此变更的 workbench 与 Coding 实际资源分开核，原中间测量不当最终额度。

最终目录修正还覆盖已观察的两处反馈问题：部分恢复失败时原状态栏在空正文区不可见，改用同目录现样式的状态提示；复用行在状态变化后残留恢复按钮，改为每次按当前记录同步按钮。两个目录复用同一 owner 的有界 SDK 状态投影，读失败明确未知，不猜重启前操作意图；没有映射的草稿不启动 Runtime。统筹核最新 51 项资源报告及实际增量后，依当前资源规则审定本片 coding.js 一次性由准确 main 的 290,023 B 增至 296,349 B（+6,326 B），其余 50 项不变。复用现目录行、按钮、提示、请求及刷新机制，未加 CSS、包或资源；原门禁和未来额度不变。用户已充分授权范围内决策，该项小于需另询用户的 10 KB 界限。

L 最终独立产物的 Coding 非空路径已实操：两目录归档/恢复、第二侧失败的可见提示、重载后的当前状态、原地明确重试、恢复后按钮消失、同业务身份正文仍在，模型请求计数保持 1。原内 Files/Git 面板可达，fixture 未装 Git owner，未验 Git 操作；没有把页面 reload 当进程重启旅程。随后精确 48 路径已采用到根，统筹独核实际补丁可逆检查、共享 index 与 SDK493/vendor/lock/giant 保持。根 B4＋L 的八明确文件 109 项、构建、边界、API/Actions、准确 main 的健康和资源门通过；组合资产 51 项合计 7,426,418 B，其中 B4 workbench.js 1,094,104 B、L coding.js 296,349 B。未提交、未推送，完整 V0、根组合的最终页面与用户验收未结算；旧 C1 与 K/M 缺口保留。

**A4-K 实际派发补验。** 独立窄审查区分了两种时间边界：已有 A/B 诊断只证明有界列表逐项核状态，不是全结果共同快照；普通 list/search 没有因此被认定越权，也不增加全局原子查询要求。另一条具体生产链则仍待复现：Assistant 已将一份 active 资料标题/简介变成普通开场材料，随后等待 methods 等准备；其间原 Coding 来源归档完成，之后才发出模型请求。当前 query 尾检核注册、权限与取消，不核已经交出的材料在更晚派发时的业务状态，因此不能凭它结算归档后不进入 Agent 的承诺。

真实反例已由原 Sol 完成，统筹独读测试与日志：同一实际 Coding owner 的卡片经本人编辑带唯一标题/简介，生产 Assistant 的无归档正控制实际向本机 Provider 发出两次请求并含标记；另一调用在已组装材料、原 AgentHost.start 尚未执行处等待，本人归档完成且状态口确认 archived 后释放，两个新网络请求均晚于归档，其中一个仍含两标记。只使用隔离数据；该树尚无 L，故仅证明业务归档路径，不冒称双侧归档。原红例保留，正在独立审定最小原 owner→本次选择→实际派发控制；优先复用现 beforeDispatch 和同步 transport 终点，不删除目录、降低承诺或预造全局机制。最终仍须在 L＋K 组合上核验。

**C1 显式寻址后的目标定位。** 新包隔离采用后，真实 Assistant 已能从实际模型 Context 取得身份，但原 forget/replace 仍不能操作 explicit-only 条目。统筹核完整链：App list 已用受控 explicit，目标 find 未带该语义；facade formal 预读默认 task；SDK mutation 又会发没有 readMode 的 manage-read。这是同一明确工具操作的读取意图在三处未贯通，不能分别猜新权限或修改 SDK。

允许在原受控 Assistant memoryInvocation 的目标定位沿用 Host-only context_selection、formal get 沿可信 caller.run_explicit 传 SDK 已有 explicit 选项，并窄改现 memory-runtime-policy：仅 formal memory 的 manage-read、purpose=management、run_explicit=true 且请求没有另给 readMode 时按显式读门判断。普通 read/task/resident 不因该标记升级；候选沿原 candidate_access 合同，非本人 delete 仍拒绝。原 scope/owner/namespace、已遗忘拒绝、冻结与当前分类交集、form、写门和 CAS/最终提交控制全部保留。新增允许路径限该现 policy 及直接策略回归/说明，不新增 DTO、SDK 或持久格式。真实来源不满足本人写入条件而转候选仍是合法结果，不能为让 replace 测试变绿绕过写门。须从实际收到的身份完成同文不同 scope 的正确目标操作，并保留关闭、撤权和当前分类拒绝的否定控制。

用户已明确批准 C1 的精确 19 文件 SDK 本地提交与隔离采用；实际提交为 `7155836f563407d01a4d9a0e134cac84359096b6`，父为 `49321405b9e9f2473f5dd0b84541fb3bdb29e6a1`，来源 clean，未推送。统筹独核提交与冻结补丁、干净包 provenance 和实际摘要一致。App 冻结增量为 37 路径，其中 18 生产路径；最终独审未确认阻塞采用的 P1/P2。真实 LocalHost Assistant→SDK/Node→本机受控 HTTP 路径已证明从 Context 中同源身份完成 forget、同 canonical replace，以及同正文 user/project 只停用选定项目。预算省略条目在后续授权等待中删除或关闭分类后，下一完整 payload 不含其身份与正文；该分支使用真实 MemoryService/Node 和受控 ActionClient，不冒称最终 UI 或真实模型决策效果。

原回归首轮 7/8 文件通过，class-policy 旧 fixture 缺少 A2 owner；补同一真实 StorageOwner、独立遗忘初始化与真实 isForgotten 后原四条断言通过，保留原失败。包来源、离线安装、构建、API、Actions、导入与边界检查通过。随后已精确采用到含 L 的根；最终增量为 38 路径，统筹独核冻结后字节、补丁可逆检查、暂存内容和八个共享文件保留情况。原 L 来源/Run 生命周期、C2 形成、C3 原件/最终围栏及 B4 遗忘未被覆盖。有资格父子 Run 的独立身份消费、真实模型理解与成本、最终 App 完整动线及用户验收仍未证明；原暂停 Full、Molis 提交、推送、付费和真实 Home 不变。

根组合首轮 14 个明确文件中 13 个通过，旧开场用例的浏览器部分因未指定专用 Chrome 失败；指定现有 153.0.8010.12 及临时只补钥匙串隔离参数的 wrapper 后，原六条断言通过。健康检查首败发现 agent-host 新错误码使用 Memory 主人前缀，以及既有 MemoryService 两项规模记录未同步；前者改用已登记的 actions.unavailable，保留拒绝分支与安全说明，后者经统筹审查实际职责后只同步 1185 行文件 / 1031 行类、52 方法，例外数未增。修后只补受影响三文件 20 项及健康门，未重跑整批。最终构建、准确 main `5a7e29ab8` 的健康、边界、API/Actions 和资源门通过；51 项资源与采用前逐项相同、合计 7,426,418 B。两次首败保留，不写成同一轮全绿；这是当前 C1＋L 等组合的工程结果，未结算完整 V0。

**SDK Session 永久结束的完整 Home 恢复反例。** 2026-11-05 已用冻结 C1 产物、SDK715 与 Node24.19 在新建隔离 Home 复现：公开 SDK 建立 A/B 两 Session，分别写 Session 正式记忆，并给 A 建候选；生产 createHomeSnapshot 保存备份后，A 经原 previewPurge→sessions.purge 返回 purged，冷读 termination 为 complete。普通 Runtime get 拒绝 A 的正式/候选，B 正文仍可读；独立遗忘清单为空。调用生产 restoreHomeSnapshot 成功后，A 又为 active，原结束记录消失，公开 sessions.open 和普通 Memory get 可重新取得 A 正式/候选正文，B 对照仍正常。原契约断言 exit1，脚本与原始日志保留在 `/private/tmp/memory-v0-session-purge-restore-probe-20261104/`，统筹已独读。冷维护 inspectMemory 本来允许检查受保护记录，不能用其 present 代替普通读取证据。

该反例证明原 §9.4 生命周期与完整 Home 恢复边界尚未闭合，不冒充业务删除入口或已修复；没有真实 Home、模型调用或生产修改。当前恢复只合并 Memory 遗忘决定，sessionPurges 为空，已有 SDK 冷 inspection/maintenance 已能读取结束记录并执行 Session purge。下一步只核原 Home journal/publisher 如何保留这些原事实，以及准确可写范围与失败恢复；不预造新永久墓碑、存储或 SDK 格式。

**A4-K 自动目录派发合同收束。** 统筹审定最小方案为原注册授权、业务 owner 的同步只读当前状态和每次实际派发的 L 生命周期检查共同求交，复用 C3 的最终同步 transport 检查。原 `coding.subject.state@1` JSON 不变；Contracts/Kernel 只增加进程内 `subject_state_capture` 与 handler 的 `provideSubjectState`。Kernel 仅为匹配的 state query 提供此口，固定同 provider/plugin/安装/项目的实际 state、reader、source 三项注册；JSON 结果经原严格校验与 query 尾检后，才交付一次 retained authority 加同步 current 闭包。闭包不进参数或持久数据；PluginRuntime 剥离 Host 接收器，每次重入均复用现只读作用域，不能借此写库、开任务或延长已结束的 effect。具体 TS 形状与接口责任须在实现前同步到现包 Contract/API。

Coding 的 current 每次从原 Store 读取固定业务 Session，返回当前 active/archived/deleted 及实际 execution_session 或 null；权限/实例错误不能冒充 deleted。不缓存业务状态，不加观察 Set。Host 保留本次实际入选目录的有界控制和选定映射：每次 beforeDispatch 重新核原授权、当前 owner active/同映射，以及卡仍存在、来源未换、未 excluded。映射存在时才经实际 AgentHost/L 验 actor/project/plugin/install、SDK active，并在异步读取前建立精确 Session 写观察；真实草稿仍由 owner 最终同步检查保护，零 SDK 创建。所有异步检查完成后生成同次 fence，真实 Node 发送前再执行全部同步断言，A 已查而等待 B 时的变化同样拒绝；不能只核最后一项。

本次目录 title/brief 保留原快照语义，不增加正文 reader、卡片写观察或内容 digest。本人归档并明确恢复若发生在一次新的复核开始前，可重新核当前 active 后使用该快照；某次 transport 已持有的失效观察不能由换成最新指针复活。本次观察在等待中失效直接拒绝、不自动重试；同 Run 后续请求仍逐次复核，无关 Session 不误拒。原登记撤回后重装不能恢复旧 retained authority。旧 Run 的普通历史是否进入后续模型，沿现 C3 原开场重建合同另核，不把本片尚未覆盖的历史问题改为 V0 非目标。

KnowledgeHost 经现 SearchHost→Assistant round materials 传同一个活 control，文字仍为原 text_materials；不另建 registry、缓存或持久字段。新增 Host-only `disposeDispatch` 只沿原启动控制透传，失败立即释放；成功后复用 L 同一活 Run 释放集合和公开终态订阅，覆盖启动准备中 close、取消及无外部订阅，不能在 start 返回时提前释放。自动目录中已采用 state 协议却无法取得可靠控制的来源按不可确认过滤；没有 state 协议的原合法 reader 仍按既有合同，不借此改全部插件版本。

允许增量限现 Contracts/Kernel/PluginRuntime 控制、Coding route/getter、Knowledge/Assistant 原目录桥与一个完整 knowledge-dispatch 职责、原 AgentHost/C3/L 释放接线、对应 README/生成快照及直接回归。必须保留原 active 正控制，并在真实 L 双侧归档、草稿、A/B 等待、最后 transport 等待及同 Run 第二次请求中证明明确拒绝和零新增发送；校验原登记失效、只读副作用拒绝、同内容恢复及释放。先按精确 K 增量适配 L+C1 新根，再实施本合同；没有源码或工程证据前仍为未完成。

**完整 Home 恢复保留 Session 终止事实的实施合同。** 统筹独审实际 SDK715 冷维护、原 publisher/journal 后决定复用原主人：发布前在同一离线 Home owner 下完整读取当前 canonical Session 终止分页，固定原 preview/phase/version；发布后对这些 ref 重新取得目标当前 preview，传给现 cold maintenance 的固定 sessionPurges，实际清理到 complete，再用新 cold reader 核终态及 waits。来源终止事实决定“谁不能复活”，目标 preview 决定本次清哪个实际版本；不混用两侧版本，不启动 Runtime、付费模型或业务删除 UI。

备份已有目标 root 时不覆盖它，必须让 SDK 清目标旧 Run/entries/inputs；备份经原认证的文件库存确实没有 root 时，沿现 owner material 加入当前已由 SDK 验证的原终止 root 字节及必要目录，保留同一事实，避免下次恢复另一份备份又复活。缺文件不等于坏文件/unknown；key、源事实、分页、权限或材料不可核验时拒绝，不猜空集合。Source cleaning 也已接受，不能丢失；缺 root 材料发布后须先核与原事实相同，再交原 SDK 继续。没有新墓碑、格式、数据库或独立恢复计划。

原目标规划增加内部“哪些原件必须保留”的判定：所选 Session root、同 id entries/inputs 精确保留；runs/waits 因公共 preview 不列内部成员，预留原已认证有限文件集合用于回滚，不是整类删除。Session 子记录归属由已获固定 preview 的 SDK 唯一主人判定，App 不再解 envelope。发布者仅接受本次维护的封闭变化：所选 root 更新、SDK 实际清理的 runs 与精确 entries/inputs 消失、waits 原位无正文更新；只接预存路径、mode 不变，未知新增、key/claims/其它 kind 或外围改动拒绝。实际消失的文件从现 journal final.files 去掉，原目录刷盘、全树/owner 完整性核验保持；现 journal 已可表达，无版本变更。

原件移动前失败不发布；maintenance 部分写入、取消、close 或终核失败均按原 publisher 回滚；未 committed 进程中断由原 recover 归还原 inode 和源终止事实，committed 后只验证最终材料并收尾，不再 purge。Memory 遗忘恢复仍由原组件负责，保持 related/exact-identities 选择语义，不能被 Session 空/非空集合跳过。对 SDK complete 记录不宣称已扫净任意损坏备份的孤立子记录；实际可确认的坏状态仍拒绝，不能把这一证据边界变成放宽原生命周期屏障。

允许新增一个完整 AgentHost Session 冷恢复适配职责和一个 LocalHost Session retention 职责，接现公开 Host 内部入口、home-restore 调度/原件规划/材料复用及两包 Contract；默认不改 journal/rollback/finish 格式，不改 SDK/vendor、Storage 格式、业务 UI 或 M 的选择算法。验证先保留原红例的 A/B 正反控制，再覆盖真实非空 Run/entries/input/wait、先恢复无 A 再恢复含 A 的连续备份、真实 cleaning、部分清理未提交后的新进程回滚及 committed 收尾。只跑明确定向文件；原空例通过不能替代这些恢复验收。合同及隔离实现已完成，根组合与独立评审仍待收束。

**2026-11-05 三项本地交付与采用顺序。** K 目录控制、M 精确遗忘核心、Session 完整 Home 恢复均从同一 SDK715/C1/L/B4 的完整 8163 路径输入形成窄增量，分别 60、22、11 路径；只有 K 与恢复共享 AgentHost 导出和两份 README，合计 90 个不同路径。统筹逐字核对根与该输入，当前只有本 spec 的后续记录不同，尚未采用三项代码。先独审，再由 Sol 按原共同输入合并共享 hunk，最后检查实际组合；不整树覆盖根，也不重复本地 SDK 提交或换包。

K 的最终构建和门通过，原 29 文件批次保留 28/29、补充批次保留 8/9 的真实首败；严格同步 C1 metadata 后 S13 6/6，实际首次绑定改用既有受理后 gate 的目录派发文件 3/3。独审正在核一处新窗口：本次等待 retained authority 期间旧观察失效，当前实现可能在同次检查里刷新它；合同要求这次直接拒绝，只能在新复核开始前处理已经失效的旧观察。该点未解决前不采用 K，不把既有绿色扩大成无阻塞。M 最终 7 文件 86 项、构建和原门通过，只证明固定身份核心，尚无可信 Session 管理和清除入口。恢复最终新 8 项、原 recovery 27 项通过；原 Memory 12、项目 4、SDK 25 项保留分次证据。恢复的 Run 来自公开 adoptRun 的真实持久化，没有执行模型；空目录刷盘的真实红例已修，原 recovery 首败经准确基线复现后只补合法独立遗忘文件初始化，原故障、inode 和回滚断言保留。三项均未证明最终 App 旅程、同任务质量/成本/性能或用户验收；暂停推送与 Full 不变。

**两项独审收口及根源码采用。** Session 恢复独审未发现确定 P1/P2；其 cleaning 实测准确顺序为源 cleaning→恢复缺 root 备份至 complete→再恢复含 active A 的备份，第二次源已经 complete，不冒称两种目标下的 source cleaning 都单独实测。M 独审确认原写门只核 incoming memory_id，公开 Storage Port 可用旧 pending 覆盖 exact 保留的 accepted C 管理记录；完整 Service 异步交错未复现。修复在原事务内同时核既存与输入的关联，拒绝旧 pending、去关联和换关联，仅允许原 exact 记录完全相同的重写。真实 C→M 产生的记录先得到 16/17 红例，窄修后 service17＋management11 通过，Storage 增量构建和准确父 health 通过；独审复核已闭合。此前 86 项与整体构建属于修前状态，没有重复或混写为修后新跑。

根已按精确增量先采用恢复 11 路径、再采用 M 最新 22 路径；统筹分别独立核完整 8167 路径与冻结结果、真实 index 字节及 stage/OID/mode，均保持原成果和 HEAD5a。此时 K 尚未采用、组合尚未构建验证。K 独审窗口已在真实第二请求的 retained authority 等待中跑红：首请求1、观察1，正式归档恢复后放行等待，旧实现额外发送并 completed；窄修后原请求1、Run failed、原观察释放，新明确调用仍可正常发送。最终窄复核与根采用待收束，不把这个局部修复称为整个派发链或 V0 验收。

**最新 main 接入与后续实施。** K 的窄独审已闭合，根合入全部 60 路径，并保留 R 的冷恢复导出；仅三个共享文件作三方合并。此后只读核远端，Molis main 为 `4fd250564e8f48577f9f95d041106569773fcd1d`（5a 后 22 提交），Prologue main 仍 `ccafbb74fb9db0e3a124ec502c57291677487e23`。完整 261 路径 Memory 增量已保留到独立 4fd 工作树；135 个上游变化与原 spec、SDK715、锁文件均保留。只有 Prologue 手册和两份资源登记有交集：手册保留双方；资源继承主干 BL-952 两资源各 56 B，Memory 原净增额度不扩大，workbench 相对 4fd 暂限 1,074,570→1,094,160 B，待实际构建收紧。原比较逻辑、阈值和 CI 不改。统筹独立核完整 8246 路径与冻结结果一致；原 5a 树及真实 index 保留，新树尚待组合构建和八个明确文件验证。M 本人 Session 管理后端已基于此完整输入开始；UI 等后端实际 strict 入口冻结后并行，不用 mock 结算。

**E 当前公开装配适配的短合同。** 现评测 environment 尚未接独立遗忘清单的合法初始化、ledger 的 StorageOwner 和策略必需的 isForgotten；这是新产品合同的接线缺口，不是性能算法或冻结评测方法的变更。允许仅在原 environment 生命周期内复用公开 acquireStorageOwner、initializeMemoryForgetting、同一 MemoryService.isForgotten 及关闭顺序，先初始化新合成 Home、复开不重造事实；保留原 home/sdk 位置、全部样本/标签、时钟与真实计时、B0/B1/B2 分工、预算、180 样本统计、失败和原门槛。不写空事实文件、不恒 false、不改 dirty preflight，也不加第二存储主人。对应明确行为测试须证明真实遗忘拒读、关闭重开及初始化失败后释放，不把旧 21 项当作改后证据。此片仅本地工具实现和零付费定向验证，正式 preflight/规模测量仍待最终版本及干净提交授权；SQLite、序列化与异步读取实验继续停止。历史 Node24.14 原答卷/规模原始 JSON 缺失保持未结，不能用 Node24.19 汇总换门或编造旧答案。

该短合同中的 `home/sdk` 保留要求经实际调用链复核不可成立：独立遗忘主人只接受 `home/agent-runtime` 的真实 owner；SDK borrow 又严格校验同目录/inode，一个 owner 不能借给另一目录。统筹据此仅调整隔离评测环境的 SDK 根为 `home/agent-runtime`，沿同一产品主人；不改 SDK 记录结构、产品布局或旧 Home，不加第二 owner、符号链接或读取兼容。其它冻结样本、标签、计时区间、原门和上述暂停全部不变。后续新测量须披露此工具位置差异及准确版本，不能声称与旧路径的性能等价、修改旧结果或以此放宽门槛。该决定仅使当前公开装配合法，不授权正式测量或重启任何已停止实验。

**4fd 根组合工程收束。** 最新主干上的整体构建一次通过，八个明确文件的 107 项定向回归通过，未取消或跳过；覆盖 K 实际派发、精确遗忘、Memory/Session 完整 Home 恢复、原 recovery、Run 展开、最终发送围栏及上游 BL-952 选中文字行为。原 API、Actions、边界、资源和准确 merge-base `4fd25056` 的健康门通过；健康核查只为新文件使用私有 index，未将 Molis 工作暂存或提交。51 项资源实测合计 7,426,530 B，与预算逐项一致；workbench 为 1,094,160 B，继承上游两资源各 56 B 后，Memory 净增额度未扩大。API 生成器只覆盖 Contracts/Plugin SDK，不能把该快照声称为 AgentHost 冷恢复导出覆盖；该导出的证据来自实际包构建、公开导入和恢复测试。M 本人业务入口、最终浏览器动线和质量/成本/性能仍未完成。

**E 原件准备接线补充。** 修正 owner 与遗忘接线后，原评测文件 8/8、sequence 3/5；剩余两项形成失败的实际原因是旧工具创建 Run 未保存分类限制，随后只带 session_id 的 caller 被现生产规则拒绝，提炼调用为零。统筹核对原 `originals.mts`、MemoryService.forRun、Run recipe 和 callerClassAllowed 后，将该相邻原件准备职责纳入本片：同一 MemoryService 以 `skip:true` 生成真实限制快照，随 source-setup Run 保存；完成后只从该 Run view 取得 class_restrictions，原件重投沿原 caller。不得硬填空策略、改生产授权或按答案标签反推数据。原 source 文本、loopback 请求及计数、B0/B2 开关、时钟、预算和 B1 冻结工具保持；先补真实持久化、重开与禁止形成的直接证据。首轮 4/8、1/5 及上述第二轮失败均保留，不算正式质量或性能结果，也不恢复正式测量。

该 E 接线已完成并精确采用根，只有 environment、originals 及原两份直接测试变化。原 runner 两文件 16/16 通过；随后只补核原件准备仍为一次本机请求、零自动 Memory 读取，序列文件 6/6 及定向 strict 通过。真实非空遗忘决定关闭重开不重造，目标不召回而对照保留；初始化写失败后未开业务账且 owner/时钟释放。旧 Run 的禁止形成快照持久化并继续阻止提炼，新 Run 只在该新增用例中证明取得当前快照及 worthLearning=true；真正形成的正向证据仍是原连续序列。统筹独读实际差异、原日志并核根四路径等于冻结结果；没有重复构建相同生产代码，最终组合门随 M 收束。正式规模、模型质量/成本和用户验收仍未运行。

**C1 父子身份验收收口。** 统筹与独立合同评审核对原 C1、MEM-13/27/33 及 SDK 现合同后，维持原边界：SDK 已承诺父冻结配方与子 Character 读取资格求交；Molis 现子角色没有记忆读取声明，不能为补验而新授权限。此前“有资格父子未证明”仍须以 SDK715 公开 Node/loopback 正例补齐准确 ID/scope、相同 canonical ref/version、各 Run 自己的最终包装预算与独立派发回执。模型侧现合同不含 version，版本从对应回执核验；不得新增模型字段。父/子关读取的原负控制继续保留，父子预算是各自 Run 的上限，不相加冒充单 Run 预算。

Molis 的现 child 负例只证明不能借父 Action executor，缺非空父记忆；本片同时在原生产父子链补父真正收到记忆、无声明 child 没有自动 canonical 正文/身份且不能借父工具的否定控制。只新增或修改必要直接测试，不改产品角色、SDK、Host frame 或权限；父主动写入子任务指令的普通材料不当作自动召回证据。SDK 正例不证明 Molis child 已可读或已有自己的展开/使用账。本片不重新定义 V0 范围，仍须保留真实模型效果、成本及产品验收的未结项。

**M 的并行与恢复窄口。** 本人 Session 管理的实际严格类型、动作版本、受保护 URL 已冻结，界面在独立完整输入上并行实施；复用现设置页/cover，仅显式传业务 kind/id，不给浏览器原 SDK 身份。现 lifecycle.read 需 canonical active/archived 才交 owner，无法供已接受清理在 Session 缺失/永久结束后确认原主人；因此在同一 lifecycle 窄口增加只读原 owner 投影，唯一事实仍是现 SessionIndex。正常管理不绕过原 read；仅固定已保存计划的继续删除与当前业务不可改绑、本人、项目和安装核验求交，缺失/错误/不一致则需对账。没有 create/restore/Run、另一 owner 表或新恢复系统。独立遗忘接受结果未知时沿原 ActionError 回传并保留原操作，不能填为未接受或继续物理清理；只有结果确定才生成逐项回执。

**C1 父子补验已采用。** 两份直接测试已进入 4fd 根，未改产品权限。SDK715 公开入口在真实磁盘及 loopback 上证明有资格父子取得同一 canonical 身份、各自独立的 Run/Session/读取与派发回执，完整身份包装各 115/160 估算 tokens；父子任一关读取及伪造 facts 的拒绝控制保留。真实 gate 在父句柄受理、首请求已到而 child 尚未开始时改原 facts，子仍取已冻结事实；不声称 SDK 公共调用刚进入、尚待 claimAtStart 时就已冻结。Molis 非空父实际读到同一正式记忆，无声明 child 不自动取得正文/身份，也不能借父工具执行器。最终两文件 14/14、零取消/跳过/重试；新增 SDK 测试 strict 通过，两文件较原输入新增诊断为零，原七条类型诊断保留。首轮受理时点与查询词不匹配的失败没有删除；随后仅补三行 MEM-13/27/33 注释，未机械重跑。统筹独核根两文件等于已审冻结结果，HEAD 与暂存区不变。这些是本机工程证据，不是 Molis 子角色已获得新记忆权限、真实 Provider 用量、产品或用户验收。

**M 界面当前边界。** UI 仅复用原设置页、确认框、原请求重试和两业务入口，十四路径最终增量已冻结，尚未采用根。项目设置 cover 保留完整或非法的会话选择，到 Memory binder 后完整校验，非法选择零请求，不回落为全库；额外参数仍过滤，他项目不能由本项目 cover 冒充。独审发现的两项 P2 已在实际 Chrome DOM 跑红并窄修：Session 改长期/短期须经原确认框，取消零提交、确认按原版本和期限；个人/项目切换立即撤下旧候选及编辑器，等待读取或失败都不可操作，重新读取沿真实 overview 恢复候选。原失败命令仍保留原请求显式重试，不借新范围改绑。最终两项 DOM 回归和五项脚本检查通过，路由三项有效证据保留；统筹独读补丁、测试与日志，未以测试数量替代持久化证明。该 DOM 验证使用真实 renderer/binder 与受控 HTTP，尚未接 Host/SDK，原仅叠合同的 actions.unredeemed 首败保留；两业务非空完整旅程仍未验证。资源暂测相对本片父集成 workbench 1,094,160→1,099,852 B（+5,692 B）、coding 296,349→296,522 B（+173 B），其余四十九项不变；这不是相对 main 的全部净增，尚未登记放行，待最终组合实测后按现规则收束。

M 的固定 Session 清理预览沿 SDK 公开 inspection；接受决定继续复用原 MemoryForgetting.acceptExact、写观察、权限及最终同步断言。曾担心原 previewMutation/list 会漏掉不可用项，实际核查本人 management 的 manage-read/delete 已独立于普通召回策略，真实停用、到期且横跨个人/项目的直接用例通过，因此不增加此前条件性讨论的复核回调。该首例用 disable，不能冒称已单独覆盖 paused。仍须核完整 scope/owner/kind/id/version 与原 Session，扫描未知或不完整拒绝，不重选或加入后来新增项。普通 exact/related 与 Storage 接受主人不变；本条只结算该局部证据，完整后端和页面尚待验证。

**M 与原全局遗忘的边界澄清。** 本人的全局单条删除、固定选中 batch.remove 和 scope.clear 保留原 scope/owner、所见版本或固定预览、原操作号及独立遗忘决定的授权链，包含其中合法选中的 Session 记忆；不因新增会话管理入口而收窄原全局清空承诺。它们是本人对明确范围作出的删除决定，不授予 Session 非删除写、恢复或创建权限。带可信 memory_session 的受保护入口仍只定位原会话；停用、改类、正文、续期、候选决定、移动及历史采用继续核业务绑定和当前状态。全局 disable 的 SDK 拒绝不能代证 delete；真实 HTTP 已分别验证原 global batch.remove 和 scope.clear 按原固定范围接受并完成。新 Session 页继续使用独立 exact 预览，不借全局清空代替。该澄清沿用原本人遗忘能力，不改公开 schema、SDK 权限门或新建清理体系；完整组合与普通单删补验仍待收束。

**M 原单条删除重试的必要修正。** 最终窄评审发现，受保护 Session 单条删除的恢复检查依赖原 revisions，而原独立遗忘决定一旦接受，Storage 就必须隐藏这些历史；因此即使物理清理尚未完成，同一个已接受请求也会因无法再读原历史而被拒绝。Storage 的隐藏行为保留，不通过重新开放正文或取消会话核验解决。统筹在本次充分授权内冻结最小修正：仅在现无正文 `change-request` marker 保存可选 `session_binding`，内容为首次已核的 runtime/session、scene 和业务 target；原 actor/operation、scope/owner、memory_id、expected_version 不变。记录发生在 canonical 同会话核验与现 beforeEffect 之后、SDK 或独立决定接受之前。重试完整比较原可信绑定，包括缺失和有值不得互换，再按原 purgeRecovery 核原删除与 purge 两份身份/版本；不能从当前页面补造旧绑定，也不能用新操作号恢复。普通全局无绑定删除保留原语义，不改 Storage、SDK、数据库或公开输入，不新增恢复系统。先保留真实 HTTP 原请求重放红例，再验证同请求完成、已接受失败后重开继续、另一会话及改版本/新操作拒绝；目前是已授权修正合同，尚非修复通过证据。

该修正另需保留原“离页后发现并继续”的能力，不能让原全局待办列出一个永远无法执行的请求。统筹与独立权限评审核对当前 SDK 普通 purge 的原操作匹配和每次 delete 重授权后，将上一段的绑定全等规则限定如下：带会话绑定的入口仍必须完全相等；仅本人 UI management 的全局 remove，可以在当前无绑定、原 marker 有绑定且独立 **related** 决定已经接受时，继续原 actor/operation/scope/owner/id/version 完全一致的删除。必须显式带原 expected_version，缺版本、未接受、另一会话、改目标或当前无权均不享有此例外；原 marker 不改绑，原 purgeRecovery、写前控制和 SDK 当前权限检查不变，重用已接受的完整固定集合，不重新选择来源或候选。该例外沿用本人原全局删除权限，不授予会话非删除写或恢复能力。绑定页面的 operations 仅投影与当前完整绑定一致、原决定与 purge 条件可核的 remove，仍用原 request DTO 和当前受保护 URL；全局也保留原 DTO，不新增 target、导航协议或持久主人。页内重试修正已有先红后绿证据；这项发现与跨管理入口继续尚待真实故障、重开及拒绝控制验证，不据源码判断记为通过。

**M 单删与原主人恢复的局部验证。** 上述单删红例已修正：绑定与原管理遗忘两文件 18/18，接受后中断、账已关闭后的原请求重放、另一会话及改版本/操作的拒绝均保留。随后绑定文件 8/8，以实际 HTTP/Host 关闭后重开同一隔离 Home，从全局操作发现取回原 request，再继续原已接受删除；原绑定入口仍能幂等重放，缺 expected_version 拒绝。这里是 Host/Home 重开，不能记为独立 OS 进程恢复。统筹独读实际变更与日志，确认没有重开已遗忘历史、改绑 marker 或重新选择清理集合。

另以 SDK715 公开 `sessions.purge` 真正永久结束原会话，再经新 Host 验证：普通受保护读写仍拒绝，已接受 exact 清理只沿原 SessionIndex 主人继续，不创建或恢复会话。关闭隔离 Home 后，公开 NodeHost.storage 分别删除、损坏或改错原主人记录，新 Host 均拒绝清理，原 Memory 版本及正文原始字节保持；错误明确带 needs-reconcile，错主人保留 forbidden。对应清理文件 10/10，最初坏/错主人缺少 cleanup 的红例保留。这是恢复拒绝与错误反馈的工程证据，仍待最终组合页面验证；等待期间的取消/撤权优先于错误投影，沿已有 assertCurrent 收口，不增加授权缓存或恢复系统。

**Coding 历史问答卡对照的基线。** 干净 `4fd250564e8f48577f9f95d041106569773fcd1d` 自身整体构建通过，其原 SDK 为 `1cc80b05253df798eeb34afff65d1bda06bee587`；原 `coding-question-card` 单文件六例一轮全部通过，零重试，耗时约 86.4 秒。原测试源码、180/240 秒时限、Node24.14 和 Chrome153 均保持，原两条 actions.cancelled 请求日志没有删去。它只证明此本机干净基线，不解释历史 Linux Chrome155 的反复失败；Memory 最终组合尚待同文件一次对照，不把主干通过记成 Memory 回归通过，也不恢复 Full。

**M 与界面已采用到 4fd 本地根。** 最终后端 63 路径、界面 14 路径与一份六例真实旅程文件已窄采用；统筹独核 78 路径与已审 after 一致。原 K/R/E/C1、SDK715、最新 spec、HEAD 与真实暂存区均保留，没有提交。整合后的自身整体构建通过，原四条 xterm 导出告警保留；未复制其它树产物。最后 owner 等待后的 assertCurrent 只有源码及类型核验，不把一次关闭 lease 的测试安排超时记成该交错动态验证或产品失败。已恢复原有效清理测试；故障日志保留。

最终组合资源共 51 项，合计 7,432,395 B。统筹依据当前逐资源规则及用户的范围内充分授权，审定本片必要增长：workbench 1,094,160→1,099,852 B（+5,692 B），coding 296,349→296,522 B（+173 B），其它 49 项保持。界面复用现设置 cover、编辑器、确认框、原请求重试与结果展示，无新资源或样式文件；这两个增量均小于需另询用户的 10 KB 界限。只在原一次性额度中登记实测值，准确 4fd 的起点仍为 1,074,570/290,023 B，包含此前已审增量后的总差分别为 +25,282/+6,499 B；不能把总差伪称本片增长，也不留下未来额度。页面六例、Memory 版问答卡、组合门及正式收益验收尚待完成，资源审定不代替这些验收。

上述两项按原生成器登记后，准确 4fd 资源门、API、Actions 与 boundary 均通过；统筹独读原日志和实际差异。登记修改了 gate 脚本，原构建指纹仅覆盖登记前工具字节；产品源码和产物仍同源，不手写 manifest 冒充当前全部工具指纹，待界面验证收束后经原构建正常更新。真实暂存内容/OID/mode保持；构建后 index 只有一项 stat 缓存变化，原件保留，不以还原 index 干扰它。

新页面六例的首轮在第一条 Coding 用例失败，随后同一错误前置的余项未完成，不记为六例通过。现场截图及 DOM 确认仍在项目首页，原 `openCoding` 直接点隐藏 strip 触发 Unavailable；没有进入 Memory 页，不能据此判断后端或历史 CDP 问题。失败后的清理先等待 Host、而 Chrome 尚开，使错误报告延后；263 秒包含该清理等待，不是产品响应耗时。已关闭仅本轮 Chrome 并保留原栈，随后停止本轮 runner，结果为一项失败、一项文件取消。只允许在这份新用例中沿当前可见导航修正入口及局部清理顺序；不改共享点击检查、原时限、产品或业务验收断言，先作最窄入口复验再继续完整六例。

**Memory 侧原问答卡对照。** 同一 4fd＋M/K/R/C1/SDK715 产品组合的原六例单轮 6/6，零失败、取消、跳过或重试，约 98.0 秒；测试文件逐字等于 4fd，Node24.14/Chrome153 与干净基线一致，原 180/240 秒时限及断言不变。三条 actions.cancelled 请求日志原样保留，不能当成被吞掉的测试失败，也不能据其名字解释历史 Linux 超时。两侧本机均通过，只结算当前本机对照，历史 Linux Chrome155 原因仍 UNRESOLVED；真人输入法候选、连续读屏与主观手感未由这组自动化代验。尚未通过的新会话管理旅程与此原文件分别记录，不用后者覆盖前者。

**新管理旅程的真实入口与第二轮结果。** 新测试改走实际可见的插件选择器、Coding 附加菜单及“工作区与目标”后，局部入口通过；只调整本文件的 Chrome/Host 清理顺序，未改共享点击工具。随后六例一轮为 2 通过、4 失败、零取消，约 58 秒。通过的是 Coding 非空查看、长短期改类确认/取消及归档拒写，以及固定预览清理的取消、接受结果未知、Home/Host 重开和原请求重试；后者保留后来新增项、其它会话、长期项及会话历史。原失败日志完整保留，不能将这轮写成六例通过。

三条助理失败均在工作列表点击前。只读网络/节点时序证据确认，打开列表先画缓存，实际 GET /works 完成后约 2.4ms 清空重建同一目标，旧节点已断开；没有其它刷新请求夹入。测试沿现有助理用例等待这次真实读取完成和绘制，再正常点击，不加点击重试或放宽可用检查。跨项目打开设置沿现 cover：地址栏进入目标项目根，可见 cover 的 settings-source 保存完整 Memory 地址；因此分别核目标项目、业务 kind/id 和全部受保护读取，不要求并不存在的地址栏 settings 路径。

另一条 Coding 候选失败来自脚本将实际原历史整理请求误作主 Run 工具轮次。当前模型 Context 已自动带入同一 canonical 身份，随后 list 返回 none/零展开；测试不得声称身份来自这次 list。只按公开 Coding prompt 识别整理请求并合法答复，保留原三轮主流程、所有实际请求和独立整理计数，模型使用的身份仍从真实 payload 取并与本人建立的原件独立比对。以上均为测试接线修正，未改产品、SDK、时限或业务验收。

固定清理还须补齐实际“部分物理清理失败”的页面验收，不能用接受结果未知代替。沿现两条清理旅程，在重开的真实 SDK 窄口让第一目标真正完成、第二目标仅失败一次，核对逐项已完成/待继续、独立决定仍已接受、canonical 实际存留；再次本人点击须发送原 preview/body，已完成项不得重做。此补验及其余失败旅程尚在执行，未提前判绿。

受影响五例随后为 3 通过、2 失败、零取消/重试，约 58 秒。两业务的未知接受、重开、逐项中断及原请求再试均通过；Coding 的真实候选形成、本人移为长期后只清候选也通过。故障注入在公开 purgeSessionTarget 窄口第二次调用前抛错，第一次和后续调用执行真实 SDK；不能称已复现 Node 删除中途失败。根独读 HTTP/独立事实/canonical 结果，并查看两张逐项页面及助理六张非空浅深色/宽窄截图。余两项分别是个人助理沿原全局 cover 保留当前项目工作台、测试却要求导航首页，以及助理候选修改按钮实际被覆盖；保留原栈并继续核现场，不放宽点击检查。主 Run 的三轮与 Coding 一次原历史整理单列，全部 loopback 请求仍记录；未证明真实 Provider 计费或产品成本收益。

**会话适用说明的最小纠正。** 上述真实页面暴露一项产品文字矛盾：已标“会话内”的卡片仍写“适用：这个项目的所有工作”。现 renderer 的 appliesText 仅取附加条件和范围，遗漏已保存的 Session 分类。当前必须仅沿原 renderer 根据实际 classification.lifecycle 增加现词典“会话内”限制，附加任务/对象条件继续保留，非 Session 说明保持；不新增字段、状态、设置或服务，也不改变授权/召回。用同一实际 renderer 核有无附加条件和非 Session 对照，并在最终页面核可见结果，必要资源按实测审定。该局部修正由统筹在既有 V0 授权内决定，尚未结算完成。

**助理记忆入口的遮挡修正。** 候选旅程的现场截图和 elementFromPoint 确认：同项目打开 Memory cover 后，原助理浮窗仍挡住目的页，“修改”中心命中助理对话正文。跨项目因换页没有同样遮挡；不能用测试额外点击关闭掩盖此新入口的体验问题。仅在现 assistant-island 中为 Memory 链接绑定一次普通点击收起原面板，复用已有模型设置链接的 setPanel(false) 行为；原链接导航、修饰键和业务目标保持，不新增布局、事件合同或状态。验收要求一次点击入口后面板收起、同一受保护页面直接可操作，保留真实红例及原点击可用检查。

上述两处最小产品修正已冻结，自身原构建通过；实际 4 包构建、59 包沿原缓存，原告警保留。新增适用说明的真实 renderer DOM 用例已在旧产物跑红，原两项控制仍通过；修后页面验证进行中。准确 4fd 资源实测共 51 项、7,432,665 B，只有 workbench 从 1,099,852→1,100,122 B（+270 B），Coding 及其余 49 项保持。统筹已独读两处实现，确认复用现说明格式、词典和面板状态，按用户委托与当前逐资源规则审定这 270 B 必要增量；相对 4fd 的 workbench 总差为 +25,552 B。仅登记最终实测，不新增资源、预留额度或放宽门。界面结束后再同步原资源记录、由原构建正常刷新工具指纹并核最终健康门；尚未执行的项目不提前算通过。

**本人会话管理的页面收束。** 修后仅两条未过助理旅程再次验证，2/2、约 33 秒；原直接 DOM 文件 3/3、约 24 秒。真实点击记忆入口自动收起浮窗，A 项目查看 B 会话进入 B 的工作台和受保护目标；个人会话保留查看工作台，但 cover 与服务请求都只绑定个人目标。长短期确认/取消、归档拒写、真实 remember 候选、本人将原件改长期后仅清候选，以及原版本/分类/历史/其它会话对照通过。四种修饰键只作实际 DOM handler 负控制，未实操原生新标签行为。适用文案在真实非空页显示“会话内”，原 renderer 的有/无附加条件与非 Session 四对照通过；根独读最终日志及宽浅色/窄深色截图。

六条旅程按实际变更范围保留分轮有效证据：Coding 管理来自第二轮，Coding 候选与两业务部分清理来自随后五例，最终两条助理来自上述修后运行；**不声称最终源码单轮 6/6**。全部原失败、无重试配置与原时限保留，未重复未受影响用例，也未运行 Full。真实 Host/SDK、本机 HTTP 和非空页面证明这些指定路径；模型采用 loopback 答复，Home/Host 重开不是独立 OS 重启，仍不证明真实模型质量/成本、Linux 问答卡根因或用户本人体验认可。最终健康门及正式收益验收继续待结。

**最终健康门首败。** 资源精确登记和原缓存构建通过，工具指纹已由原流程更新；随后准确 4fd、包含全部 81 个未跟踪文件的私有 index 健康检查失败。真实问题是新路由测试深导入 workbench 源码而同进程另一 fixture 使用公开构建包，两份 C1 测试有四处 console 诊断，以及 settings-memory.ts 实测 833 行触发未登记大文件规则。保留失败，测试须统一公开产物入口、保留原断言；C1 只改为 Node TestContext 的诊断通道，保留内容。页面文件先按现规则审查真实职责，再决定是否需要拆分或精确登记，不调整阈值、排除文件或放宽源码/产物混用禁令。以上收尾没有恢复 Full、提交、推送或正式性能采集。

统筹与独立职责审查确认，settings-memory 是个人、项目及本人 Session 共用的同一页面与绑定器：HTML/选择器成套，读取失效、CAS 命令、确认、历史、固定清除结果及原请求重试共用同一 root、reader 和 pendingCommands 生命周期；真正独立的分类矩阵已有独立组件。当前没有 SDK、持久事实或第二业务写主人混入，为降行数切分会分散同页控制。按现行规则批准只登记该 file 为 cohesive-unit、准确 833 行；不改阈值、不预留增长，出现独立消费者或加载寿命时再按完整职责判断拆分。四处 C1 日志已仅改为 t.diagnostic，原 JSON 内容、断言及其余代码保持，定向 lint/解析通过，不机械重跑未变行为。路由测试和最终健康门仍待验证。

路由测试已改走公开 renderer 的真实 Chrome DOM，未增加生产导出或提取源码字符串。完整公开客户端不能直接在原极小 VM 运行，两次缺浏览器标准环境的失败保留；随后停止补 VM，使用真实页面。原三项断言 3/3、约 5.9 秒：首个待响应 HTTP 必须是完整受保护业务目标；嵌入页从公开渲染 HTML 取得真实 section，显式导航 context 优先于地址栏伪造参数；六类非法选择显示错误且零 Memory 请求；现 cover 过滤及跨项目拒绝保持。定向 lint、private import 和 source/build split 均为零，本文件无新增类型诊断；旧 fixture 两项类型诊断仍保留，未宣称整个 strict 通过。根独读源码与日志，这只结算路由工程证据，不代替已另验的 Host/SDK 旅程。上述纯测试及精确记录变动不影响原构建输入，指纹仍匹配，不为它们重复构建。

**本地整合最终检查。** 上述三类首败收尾后，原健康门对准确 4fd 再验通过；私有 index 覆盖完整 8256 路径，包含实际 81 个未跟踪文件，真实暂存区和 HEAD 保持。统筹独读原日志及精确修正，未通过修改阈值、跳过文件或隐藏首败放行。最终资源门为 51 项、7,432,665 B，正常原构建指纹 `313495bb3e4a486ce257ce2be74f4dfc6d7b96715fb7781b2d080f947fc60f46` 与当前产品及工具输入一致；未因纯测试/记录变化重复构建或浏览器回归。当前结论仅为已述切片的本地工程和指定页面路径通过，不是整个 V0 或用户验收完成。

下一步最小依赖是将当前已审范围作一次获准的 Molis 本地提交，才能运行原 B2 干净来源预检；预检真实 ready 且依赖齐备后，才进入一次固定 180 读、零模型的原规模采集。提交及正式采集尚未执行，不伪造 HEAD、排除 dirty 或改预检。历史 Node24.14 原始答卷/规模件缺失、Node24.19 汇总不可替代、当前 explicit 读取测量不能代替 SDK task recall 的边界保持；真实模型质量与全生命周期成本、历史 Linux 回归原因、完整产品及本人体验验收仍待结。上述拟议本地交付不恢复 push、merge、发布、Full、付费、真实 Home 或新 SDK 换包。

### 本地提交与唯一规模采集结果（2026-11-05）

用户已明确批准上一段的一次本地交付与零付费采集。完整 291 路径按审核包逐字提交为 `2de38b17f245f1bf6eea4aafc2095bec67f4c7d0`，父提交为准确 `4fd250564e8f48577f9f95d041106569773fcd1d`；没有额外提交、amend 或推送。统筹独立核对全部提交 blob、路径与原 manifest 相同。采集前后产品及工具未变，实际 8256 源路径字节/模式保持，真实暂存区与工作树均干净；该时间点事实不覆盖本次事后文档增量。

原 `--b2 --preflight` 的首个进程因沙箱阻止 tsx IPC 而在工具逻辑前失败，原 stderr 保留；获得工具执行权限后，同一命令真实返回 `ready=true`，构建无 stale、安装包与 SDK715 一致、来源检查无问题、依赖齐全。没有重建、伪造 HEAD 或修改预检。Node24.14.0/pnpm11.9.0、原 build/browser 双槽独占，按原规模工具完成一批 9 个独立合成 Home、3330 条造数、180 次读取；约 206 秒总运行时间包含造数和生命周期，不是读取时延。一次结束即停，无追加样本或重试，模型调用为零。

180 次读取均取得实际回执，造数、arm、sample 和 list 的运行失败均为零。B0 的 90 次均为 off、零 list；B2 的 90 次每次选中 8 条、调用两次 list，10/100/1000 档每次分别返回 9/76/752 条。底层存储扫描量全部仍为 unknown，不以 list 返回量替代。原报告为 `/private/tmp/memory-v0-local-delivery-scale-20261105/b2-scale-v1.json`，执行身份、首败、完整日志与说明见同目录 `handoff.md`；统筹从原 samples 独立复算以下统计。

| 条数 | B2 首读中位数 ms | B2 重复中位数 ms | B2 重复经验 P95 ms | 旧 Node24.14 合同记录的三项上限 ms |
| --- | ---: | ---: | ---: | --- |
| 10 | 4.494 | 4.158 | 6.815 | 6.264 / 5.227 / 5.303 |
| 100 | 26.744 | 27.169 | 31.352 | 15.304 / 5.794 / 6.168 |
| 1000 | 270.913 | 270.487 | 275.542 | 79.721 / 10.660 / 14.330 |

旧上限已从保留 Git `83421bf71719035ccc6f13439d60dfedac08f500` 的同 Node 规模记录核实；这不补回缺失的原始基线。当前 caller 为可信 management 四类读取、SDK 根为 `home/agent-runtime`，与旧 B1 的授权链及根不同。SDK715 也未包含历史 `57cf7516` 的 `listScopes`/观测复用读取路径，因此本次 270.487 ms 不能写成同一实现从历史 31.861 ms 回退。各数值明显存在超旧合同界项，**运行成功不代表性能通过，MEM-38 仍未验收**；不改变匹配 B1＋5 ms 的原要求。

当前只测了 MemoryService 显式读取，不能代替新 SDK 任务召回、最终 Context 响应、真实模型质量、全生命周期成本或用户体验。下一步先只读核对当前生产读取链和权限/版本/遗忘检查的责任，再选择有证据的最小修复或必要观测；不因为已有大幅缺口就直接恢复未采用优化，不重启已停止的 SQLite、序列化或异步读取实验。没有新的测量、付费或 SDK 采用授权。

**当前 App 设置读取的最小修正合同。** 只读核查已确认两处可直接解释的重复：`MemoryScopeCommands.located` 在同一无 await 的过滤中，为同一 actor/scope/owner/project 逐条调用 `prefsAt`；`MemoryService.recall` 在最终 `beforeEffect` 之后，对同一条记录连续调用两次相同 `prefsAt`。实际每次都会进入原 ledger 的 SQLite SELECT、JSON 解码及有效设置合成。正式报告没有分段耗时，这只能证明重复调用，不能预告可填平 270 ms 与原门的差距。

本片沿现 Memory 主人作最小局部复用，不改 Contract、公开入口、SDK、存储布局或权限：located 仅在第一条确实需要分类判断的记录处读取一次设置，同次同步过滤复用，空列表/全被遗忘或 Session 排除时仍不新增设置读取；每条原分类判断与 hidden 检查保持。recall 最后每条记录只读取一次设置供消费者与分类两个判断共用；不在该最终阶段跨记录、跨 scope 或跨 await 缓存，不复用之前过滤阶段的设置。后续调用及原异步等待后的复核仍重新读取当前值。没有新长期状态、失效表、配置或可关闭的检查。

允许修改 `horizontal/memory/src/scope-commands.ts`、`service.ts`、对应 README 和 `tests/memory-class-list-authority.test.ts`；统筹独占本 spec。验收用公开 MemoryService、实际 ledger 与既有受控 backend 窄口，证明非空同范围的设置读取不随条目数重复，空/已隐藏输入不增加读取，下一次调用仍使用新设置，等待 backend 或最终 beforeEffect 时关闭分类仍拒绝旧正文且不记使用；跨范围、分类、同 Session 及遗忘结果保持。按原构建和该包列明的定向回归运行，失败保留；不跑 Full、不重新采集 180 次规模、不提交或换 SDK。本片收益先仅记实际减少的设置读取次数，耗时及 MEM-38 仍待另行正式证明。

**同步设置读取复用的工程结果。** 原公开 Service 与真实 ledger 已复现：三条持久条目的 located 过滤读取设置 3 次、最终 recall 复核读取 6 次。修后分别为 1 次与 3 次；一条/三条的同步过滤均只读一次，空、Session 排除和已接受遗忘的输入为零次。下一次调用读取新设置；真实 backend 等待中关闭分类后不返回旧正文、无使用记录，最终 beforeEffect 等待中关闭则按原 `memory.off` 拒绝、无使用记录。原直接文件共 6 项通过，其中保留既有两项；不是增加六份测试，也不是所有权限成本已测清。

正常构建、包 README 的 18 文件加直接分类/跨 scope 撤权/遗忘/Session 5 文件的完整并集，共 23/23 文件零重试通过。准确 `4fd250564e8f48577f9f95d041106569773fcd1d` 的原健康门、测试导入检查、三处改动 TS 的 lint 及差异检查通过。源码只复用两处局部设置值；现门面职责和 52 个方法保持，统筹按既有内聚单元规则审定原两项精确登记由 file1198/class1041 改为 file1201/class1044，没有改阈值或其它条目。首次 runner 的沙箱监听拒绝、构建 Swift 缓存写权限拒绝，以及新增测试误写错误码后更正的记录全部保留；两个真正重复计数的红例仍在。统筹独读实现、测试、实际日志与登记 diff，结果见 `/private/tmp/memory-v0-sync-prefs-reuse-20261105/报告.md`。本片与结果文档尚未提交；不重跑正式规模，270.487 ms 仍只属于之前准确提交 `2de38b17`，不能用本片查询次数改善替代新耗时或 V0 收益证据。

**当前读取耗时的有界定位。** Goal 已授权本地定向验证及核对当前读取成本；统筹据此安排一次仓外诊断，不重新申请普通排障许可。上文一次正式规模采集已结束，不延长其样本，也不恢复此前停止的优化实验。诊断只在一个新合成 Home 沿原配方保存 1000 条，关闭重开后最多读取三次；使用当前已验证但未提交的 App 增量、原 SDK715、匹配构建及原双机器槽。原预检的 dirty 与 `ready=false` 如实保留，仅核诊断的准确来源和构建身份；不伪造正式测量资格。临时委托原同步文件读取并记录次数、返回量和自身耗时，用 Node 原生 CPU 采样定位热区；不改产品、权限、字节校验、布局、门槛或正式评测工具。失败即停，不补样本，零模型/付费，不操作真实 Home。探针开销及 CPU 采样局限保留，结果不能替代正式性能、质量或成本验收。脚本和具体运行合同见 `/private/tmp/memory-v0-cost-probe-proposal-20261105/`；执行前由统筹逐行审查，完成后记录事实，不预先写通过。

**有界定位的实际结果。** 上述探针只执行一次并自然退出 0；1000 条独立合成记录、三次读取均成功，每次两次 list 返回 752 条、选中 8 条、略过 744 条并取得回执。没有模型或付费调用，没有追加读回执或补样本。真实 HEAD、六文件 diff 和状态在执行前后相同，原构建指纹匹配，Runtime 关闭无错误、原双槽已释放；合成 Home 保留在该探针目录内。统筹独立核原 JSON、进程结果、差异及 profile，以下为带探针观测，不能代替之前无探针正式成绩：

| 本次读取 | recall 墙钟 ms | 同步 readFileSync 次数 | 返回值字节量 | 原 readFileSync 累计墙钟 ms |
| --- | ---: | ---: | ---: | ---: |
| 重新打开后首读 | 302.839 | 8769 | 14536492 | 104.057 |
| 重复第 1 次 | 284.715 | 8768 | 14536460 | 101.730 |
| 重复第 2 次 | 289.209 | 8768 | 14536460 | 102.051 |

返回值字节量中字符串按 UTF-8 重新计量，不是物理磁盘 bytes；没有采集每次路径，底层 scans、metadata/body 各占多少仍未直接计量。CPU 叶子采样显示 readFileUtf8、lstat、stableStringify、freezeMemoryValue、resolvePolicy 等热区；profile 捕获总窗包含 recall 外 Inspector.post 的明显开销，不能把 profile 总量或父子 inclusive 相加当作 recall 分段。当前事实已足以确认大量同步读取，尚未证明删除哪些调用安全、各项可省多少或可以过原门。先沿现 owner/Port 核最小消重方案，不据此恢复旧序列化、异步或 SQLite 实验；正式性能和 V0 验收保持未完成。原始记录为 `/private/tmp/memory-v0-cost-probe-proposal-20261105/run-01/diagnostic.json`。

**读取方案审查结论，尚未改合同或实现。** 单独把一次 Registry 的三次 Host 读取合一，在相同结构下仍有 `2000 + 752 × 3 = 4256` 次文件读取；这只是结构估计，不是新实测或时延预测，不作为有充分收益依据的下一实施片。随后评审过一个固定 32 桶、逐条独立加密的文件布局候选；统筹发现并由独立深审确认：整桶 JSON 读取/解析会先物化任意数量的其它记录头，超保留预算的普通 get/page 回退仍不能避免。它与当前 SDK S3-C1 的可计量精确读取和 S3-A 的有界页/真实扫描成本合同冲突，不能借“只测1000条”或同步 CPU 例外放行。因此撤去实施批准建议，不实现、不测量，也不把此候选当已接受方向。16 MiB 只能定义可核算载荷而非 RSS 上限、跨桶回滚不能删其它记录等审查意见一并保留在 `/private/tmp/memory-v0-read-architecture-proposal-20261105.md`。

下一步仅在已有只读设计范围内核对具有精确寻址和有界页能力的最小存储候选，先解决上述合同冲突再提出具体实施决定；不能自行启动任何已停止的 SQLite 实验，也不能用“继续研究”的泛化授权替代对明确物理布局、恢复、旧入口拒开后果的审查。当前 SDK、物理布局及原性能门保持不变。

**索引批读候选的独审未通过。** 单行加密封套、完整 key 索引和 SQL LIMIT 能解释精确/分页的物化边界，但具体提案仍未闭合：新 SELECT 事务视图不能直接证明当前物理 BLOB 字节已复读；去正文 COMMIT 后 WAL 清理失败时，现 Registry 的墓碑/retainIdentity 或 Memory 的 already-absent 路径会跳过 Host 清理；verify 重读缺少成本通道，重新发现的页成员不能逃出共享预算。另有 DB＋文件混合 commitBatch 的普通失败回滚，以及稿中 scratch 清理时点与现目标路径恢复屏障内清理不一致的问题。统筹独读报告并核实际 purge、RecallReader 计量和 publishHomeRestore 调用链，确认这些是实施前需解决的合同缺口；不是 SQLite 已被证明不可行，也不是当前产品已经发生这些新布局故障。

该候选只留下审查材料 `/private/tmp/memory-v0-indexed-read-proposal-20261105.md` 与 `/private/tmp/memory-v0-indexed-read-design-review-20261105.md`，不请求用户批准绕过缺口，不改布局、不执行 SQL 原型或性能试验。新方案不能夹带已取消的旧库转换。下一步先收束准确的字节复核、清理重试、计量和现恢复时序；没有可审查完整方案之前，保持原实现与性能未验收状态。此次新增代码仍仅限前述 App 同步设置复用五文件，原 spec 为统筹文档增量；没有后续提交、换包、推送或 Full。

### 索引批读的收束合同与隔离实施提案（2026-11-05，已批准隔离实施，待验证）

**要解决的实际问题。** 当前正式规模结果为1000条显式读取暖中位270.487ms；随后三读诊断约8768次同步文件读取，且还有重复解码、冻结和授权成本。仅合并一次Registry内部读取仍不能给出足够收益依据。拟将两种Memory记录按索引、按页取得完整加密封套，减少逐条打开文件及重复解码；不减少应读记忆、不省掉当前授权、不用过期缓存换速度。结构变化有依据，能否达到原10.660ms等门仍未知，不能由SQL调用次数预测。

**相对被否决v2的明确取舍。** 删除WAL、checkpoint和额外物理清理待办；使用DELETE回滚日志。删除普通召回额外的“重新扫描原页并保证成员不变”，恢复原固定已选身份复核；维护inspection的整页核验保持。完整字节来源由“新SELECT”改为“每次新私有连接”。保留原普通get/list的有限读取恢复，不套用task已选版本必须冲突的规则。不改变既有验收，也不把这份设计写成已实现。

**本次申请的范围与依赖。** 先仅在新隔离SDK工作树实现下述Host/Registry/Memory最小读取合同及必要冷维护材料返回，使用新合成数据完成定向正确性、故障恢复和公开包验证，形成可审查补丁。原SDK715和当前Molis整合树不换包、不切换布局。下文Molis完整Home衔接是采用前必须具备的合同，须在SDK补丁审查后，取得具体本地提交/隔离采用授权才能接线验证；不能拿SDK绿例代替它。本次不申请提交、推送、Full、付费、真实Home或正式规模采集，也不执行v2曾拟议的60次读取预算。没有旧库转换、双写、在线迁移或默认开启。

**唯一布局与装配。** Node Host显式选择一份格式，只有Memory装配声明的两种完整App kind路由到`agent-runtime/records.sqlite`；其余kind沿原文件布局。只用普通表`records(kind,id,envelope)`及完整主键，一行一份现独立AEAD封套，不复制分类/来源真值、不新增业务索引库。精确查询只取指定身份；枚举按keyset和真实SQL LIMIT，禁止先全取再slice。复用Host、Registry、Memory及composition主人，不加包、模块、槽或全局缓存。未装Memory不建此DB；未支持能力明确不可用，不静默回落。当前隔离目标为Node24.14的macOS/Linux路径；Tauri和Windows/UNC不因接口存在获得支持声明。正式采用前仍需原格式基线与受支持旧App初始化前拒开门，不允许直接旧SDK访问新格式。

#### 读取、预算与授权

1. 每次capture/复核都由Host把已核验的固定路径编码成内部URI，以`cache=private`和只读模式新建连接；同步取完整BLOB并复制，显式结束statement/连接后才跨await。不得使用immutable、nolock或由App传任意SQL/URI。两次观察间不保留SQLite pager/事务；不要求绕过OS缓存，也不新增全库hash。
2. 复核读取目标的完整当前封套字节。只有逐字节相等且原身份/owner/current成立，才可继续使用先前已认证的canonical；mtime、版本、摘要、change counter均不能代替重读。不同内容重新进入原解码和授权/冲突规则，坏认证或损坏不得回退旧正文。root/DB身份和路径逃逸检查在读取前后生效；不宣称防住任意同OS权限恶意ABA。发现hot journal或错误布局时，普通读取/inspection失败，不自动用可写连接恢复源库。
3. 普通读取的观察口只批取约定身份的当前完整记录/缺失及真实成本，不新增领域状态机，也不能只返回一个changed布尔值便抹掉普通读取分支。普通get/list仍按原`MemoryReads.read`的最多两轮found→授权→current→授权进行；task canonical则保持选定版本变化/缺失即冲突。list允许把同阶段I/O和现数组许可合批：首次许可后才批取current，仅版本变化项进入原第二轮，结果保持枚举顺序；明确这会改变竞态观察时点，不声称复制原for循环的所有交错。原合同冻结的是各条前后许可和最后全体许可，不是跨条目严格串行。单项拒绝仍可排除该项，其余继续；批量false回到原单项判定，最后全部实际返回项的整组授权失败则整次拒绝，不再拆组补救。同步canonical/Session/取消围栏保持，不能用逐页许可替代，没有新的必需authorizeManagement前置。
4. SDK task的固定已选身份复核不发现新候选：真实metadata/body成本仍进入原RecallReader和同一RecallWindow，但不再占一次recordsScanned。新的页/精确候选必须在I/O前有剩余扫描额度；foreign、缺失和拒绝不退槽。maxScanned=1或200耗尽后，只可在原时间窗口内核已选固定集合，不重跑页找替补。失败/中断未知成本保持unknown/complete:false，不记零。普通list原本没有task成本账，不能冒称已经覆盖。
5. 维护coverage/exact purge preview/Session inspection保留原整页成员、空页、清除及未选记录的复核；本优化不把它们改成只核已选对象。批次沿现模块配置和Port上限取界，不把200变成新产品硬上限。条数有界不等于字节或RSS固定有界，不新增拒绝旧合法数据的容量门。

字节依据与待验证反例见`/private/tmp/memory-v0-indexed-byte-currentness-analysis-20261105.md`；预算和入口差别见`/private/tmp/memory-v0-indexed-budget-contract-closure-20261105.md`。统筹已独核Node24.14的URI open、完整BLOB复制、显式Close及SQLite私有cache接口；这支持实现路线，不是目标引擎实测。

#### 写入、遗忘失败与混合批次

当前无长读事务与写者并行的需要，格式固定为`journal_mode=DELETE`、`synchronous=EXTRA`、`secure_delete=ON`，写前设置并读回，不给用户作为降级旋钮。DELETE把journal删除纳入提交，EXTRA同步其所在目录；不增加“COMMIT成功但等WAL清理”的业务状态。原单写owner、CAS、取消、最后同步许可及逐条AEAD保持。

Host只在COMMIT、资源关闭、journal消除和当前身份确认完成后报成功。普通失败已确认回滚且补偿完成，可在同Runtime用原请求重试；COMMIT未知、回滚/关闭未确认或补偿失败，返回STORAGE_RECONCILE_REQUIRED并使索引句柄失效。后续get/list不能凭缓存墓碑或空结果放行，也不能隐式写恢复。须经现有授权maintenance或明确关闭重开的可写owner完成SQLite恢复、DB/目录持久确认，才由原业务操作继续；不承诺UI点一次重试即可解决未知提交。冷路径也不能仅凭只读cleared解除原pending。

重开恢复到旧封套时仍走原授权/CAS；恢复后确定原有效墓碑时才允许原early-return；缺席仍不自动成为该operation成功的证明。原独立遗忘决定先阻止使用；物理未确认仍显示未完成。运行时完成判据不新增全库残留扫描，定向故障验证必须用原key检查live DB空隙/freelist/overflow及sidecar中的旧正文。介质历史、旧归档与原恢复原件仍按既有边界保留，不冒称擦除。

混合DB/文件`commitBatch`不改成不支持：原文件claims与DB写事务内先完成全批CAS/封套/before-images准备；SQL保持未提交，写完文件后最后SQL COMMIT。明确未提交的普通失败回滚DB并逆序恢复文件，当前可能已rename的步骤也必须纳入；提交未知不盲目补偿，不把isTransaction=false当提交结论。补偿失败和崩溃仍交原操作对账，不新增跨存储日志或全局崩溃原子承诺。

#### 完整Home采用前置，不能后补

沿现`publishHomeRestore`的真实顺序：保存原件→写最终路径→屏障内retain Memory→retain Session→verify→提交原journal→解除屏障。不得改写为scratch清完才发布。新DB、精确journal及目标异常WAL/SHM路径由现registry分类；异常sidecar仅作为不透明目标原件保存，不能转换采用或混入新DB。归档是既有backup主人生成的standalone DB，不活拷文件漏日志。

只有SDK现`NodeRecoveryMaintenance.purgeMemory`需要一个明确公共增量：成功返回受限、仍存在的权威材料相对路径集合`{ storageFiles: readonly string[] }`。新布局返回去重DB文件，原文件布局返回原材料；输入仍是固定逻辑目标，返回整库文件不授予整库删除权。Molis原MemoryRestoreSdkPort沿该结果捕获最终材料，不再按id猜文件名，不deep-import或执行业务SQL。already-cleared也必须先过本次可写维护确认，不能伪造新删除。

Molis采用时同步原snapshot、restore material、SDK桥接和Session保留inventory：`restore-retention`目前只将present加入purge集合，不能把它的只读cleared快路直接用于结算新格式的未知删除；必须先在原屏障及现授权内完成可写存储就绪，再重新确认当前事实，不补造旧domain version或删除回执。Memory净化关闭所有SDK句柄后，再捕获DB实际digest/size/SQLite信息写入同一本journal；Session步骤将DB视为受保护不透明文件，不能漏检变化。失败沿原raw rollback隔离新sidecar并归还原件，不在回滚途中打开混合代际DB。句柄未关或持久状态不明，保持恢复屏障。publishing崩溃走原回滚；committed只校验净化结果并收尾，不重播旧备份。源归档、密钥和独立遗忘主人不变。

完整次序、真实入口和反例见`/private/tmp/memory-v0-indexed-recovery-contract-closure-20261105.md`。以上是必须落地的合同增量，不是现产品已具有这些新布局恢复能力。

#### 允许路径、验证和停止条件

SDK候选仅落现`host/plugin`的Node存储/inspection职责、`host/core`窄合同、`runtime/core`的ScopedStorage/Registry、`memory/core`原读取及成本主人、`composition`装配/冷维护、必要公开导出/模块README/原切片合同与直接测试。不得以此恢复整份#108、旧跨查询cache、序列化或异步实验；现其它kind、默认文件格式与已采用C1/发送/恢复修正保持。原Molis spec仍由统筹唯一写入。

隔离验证只用明确新建的合成目录和目标Node，零模型。按依赖先验证完整BLOB、同长度/同version/同change-counter裸改写、路径替换、hot journal零写拒绝与资源关闭；再验证真实公共Host/SDK上的CAS、混合batch、删除未知后原操作重启、外scope零解密、list有限重读与最后撤权、maxScanned=1/200账及维护整页保护。构建和干净包公开消费者按原项目要求，直接文件清单由实际diff与README收束，不运行Full或规模脚本。

任一原不变量无法在上述唯一主人/Port内满足，停止该候选并保留失败；不靠删检查、增预算或再造恢复平台继续。普通可定位实现错误按原定向修复纪律处理，不盲重试；不新增备选布局/参数扫描。隔离格式不能降回旧SDK打开，回退只是不采用候选、继续原715及未改变的Molis工作树；保留合成失败材料，不转换任何现存Home。

SDK补丁与直接验证完成后，先独审可审查diff，再单独处理仍暂停的本地提交/隔离采用。Molis完整恢复和生产读取链未验证前，不能宣称可采用；匹配B1缺件、正式性能/质量/全生命周期成本、完整产品和本人验收仍未结。用户现已批准上述隔离实施与定向验证，批准本身不是代码或测量成果；新规模测量仍未授权。

**设计评审结论。** 独立Astra Ultra评审未发现阻止上述一次隔离SDK实现的合同问题；统筹独读三份收束报告、最终评审及关键真实入口，确认原五项缺口已有具体机制与写主人，严格跨条目串行不是原公共承诺。最后将现restore-retention的cleared分支明确列为采用接线义务。报告为`/private/tmp/memory-v0-indexed-contract-final-review-20261105.md`。这是设计足够具体的结论，不是工程通过、性能达标或Molis可采用；评审期间没有执行实现、SQL、测试或测量。后续用户批准仅解除这一次隔离候选的布局实现限制，原App采用、提交和测量边界不变。

### 长期内容工具说明修正（2026-11-05，本地实施合同）

**真实问题与最小范围。** §1.3 已规定持续项目规矩归 Goals 长期说明，但现 `assistant-work` 将所有“以后照做”指向 remember，共用记忆工具又将项目规矩、复用方法宽泛列为记忆。这两处说明会给模型相互冲突的选择依据。本片只修正现有说明及其版本，复用现有能力发现、读取、修改和批准链；不增加分类模型、路由服务、工具、持久状态或 Skill 创作系统。

**调用链与写主人。** 助理角色及共用记忆工具说明 → 当前目录公开工具 → 原 Memory / Goals / Skill 主人。个人偏好、项目背景和经验仍可保存为有范围的参考记忆；持续项目规矩查找并使用 Goals 长期说明；可复用步骤查找已具备的 Skill 创作/更新能力，不将安装冒充创作。没有所需能力、没有授权或写入失败时，如实说明未保存，不转存另一主人。已有 convention 分类不删除，也不升级为指令。混合内容按用途分别处理，修改前读取已有内容；保留各自精确确认、版本、幂等、取消与真实回执，不用提示授予权限。

**文件归属与非目标。** Sol High 独占 `apps/local-host/src/assistant/assistant-agent.ts`、`horizontal/agent-host/src/adapters/prologue-action-gateway.ts` 的实现写入及必要现役直接回归、版本登记、AI 手册相关行；统筹独占本 spec。其他既有六条 dirty 保留。C2 提炼、晋升规则、存储布局、SDK、业务写入口、冻结评测样本/标签与门槛均不修改。本片不会结算 MEM-41～44 的完整跨主人动线或模型选择效果。

**验证与完成标准。** 核对实际冻结给 Run 的提示及公开工具说明，保持工具名、输入 schema、授权与执行实现不变；按现役版本合同登记变更。运行受影响的明确测试文件和必要静态/构建检查，原断言、超时、重试与机器槽不变，不跑 Full 或批量扩展回归；已有有效证据不重跑。真实模型前后对比仍因付费暂停而未运行，确定性替身只能证明装配、调用及拒绝，不能证明模型正确分类。仅本地修改，不新增提交、推送、换包、规模测量或真实 Home 操作。

**冻结评测冲突保留。** `memory-evaluation-sequences.ts` 的 Atlas/Prism 将“以后项目只用 pnpm / uv sync --locked”按重复明示晋升为 Memory；这与 §1.3 的长期说明归属冲突。原样本与标签保持原样，不重标旧结果，也不据此声明新工具分工退步。正式质量对照前，须就旧机制对照与完整产品任务如何分别验收提出具体增量；当前没有批准改变冻结方法。MEM-36～39 仍缺真实成对答卷、总成本、性能和本人验收，不另造准备工具填补这些事实。

### 完整 V0 验收核销（2026-11-05）

本轮按原 MEM 编号核对现役调用链与已有原始结果，报告为 `/private/tmp/memory-v0-current-acceptance-evidence-20261105.md` 和 `/private/tmp/memory-v0-quality-closure-inputs-20261105.md`。原 `final-acceptance-dependencies` 所记“待 M／尚未正式测量”已被后续提交、六旅程分轮结果和唯一180读批次取代，不能继续据此安排重做。这里不把分轮通过改写为同一最终源码全批通过，也不把缺少某份原始日志判成实现缺失。

| 现状 | 已有结论及仍未证明的部分 |
| --- | --- |
| 分类、形成、最终 Context、用户管理、删除和恢复 | K／R／C1／M 主要实现及已记录工程、指定产品路径证据有效；Session 页面、固定预览清理、候选单独清理、归档拒写、部分失败与原请求重开继续不重新排队实现。最新同步设置复用的五路径 diff 与冻结补丁一致，23文件原结果、构建及静态检查有效。 |
| 组合路径 | MEM-35 本人纠正后两业务独立新任务及 Home/Host 重开、遗忘后新明确原件重记的四项组合工程验证已补齐，见下方结果；不扩大为真实模型或独立 OS 进程重启证据。历史/导入的 Service/HTTP 工程证据仍不能由六旅程的保留历史断言替代全部页面操作。 |
| SDK 基础项 | MEM-25 及部分基础策略/召回/版本项已有当前代码和历史分片记录，本轮未逐一找回对应原始结果，保留证据边界；不因此重做已完成能力或重新跑整套绿色测试。 |
| 性能 | 唯一获批正式180读采集已完成，1000条暖读270.487ms；没有性能达标。同步设置复用和三读诊断均不能代替正式门。新索引方案只到设计独审通过，实施仍待批准。 |
| 质量与成本 | MEM-36～38 的工具准备可复用，不再新造准备脚本。旧成对答卷与匹配 Node24.14 的原始B1规模结果缺失；真实B2答卷、形成/维护/检索/展开总账和人工分场景质量判断未完成。历史摘要不可还原为原件；新采样也不能冒充旧基线。付费与冻结方法仍暂停。 |
| 工具用途与本人体验 | §1.3 的明确提示矛盾按上一小节本地修正；MEM-41～44 的跨主人完整动线、真实模型选择及 Skill 作者能力不能由这两处文字改动结算，也不自动扩展成完整Skill项目。MEM-39仍待用户本人体验后认可，自动化和loopback结果不能替代。 |

收束顺序：上述窄提示修正及 MEM-35 组合定向现已完成；布局若获批，才执行已收束的隔离 SDK 正确性实现，之后按实际补丁处理采用和完整 Home 回归。正式性能、真实质量成本与本人验收各自保留原门和授权前置。V0仍未完成，后续提交、推送、Full及付费没有因一次提交/180读授权而恢复。

**补验合同（MEM-35）。** 限6份现役文件的后续核对已确认：Assistant 本人 `remember(replaces)` 当次后续真实 Context 退出旧值已有 C1 证据；同来源遗忘后原操作/新操作、重开及完整 Home 恢复不能复学已有 R 证据，直接继承。缺的是两业务纠正后独立新任务及 Host 重开后的最终输入，以及本人后来新输入身份、同文明确表态的重记正控制。Sol High 只在现役 `tests/memory-run-expansion-boundaries.test.ts` 补两业务各两项；复用真实业务 HTTP/Action → 原 Memory/来源主人 → SDK/Node/SQLite → 本机脚本 Provider，核最终 Context 的身份/版本/正文、持久状态及原遗忘决定，不用模型回答替代。不改生产代码、共享 fixture、旧断言、超时、重试、标签或门槛，不新增测试框架；如出现产品失败先报告实际调用链，不自行改语义。统筹统一安排一次同源构建和明确文件定向运行，合成 Home、零付费、不运行 Full；这只补组合工程证据，不结算真实模型理解或独立 OS 重启/本人体验。

**本片实际结果（2026-11-05）。** 助理登记提示升为 base32/work3，共用工具 pack2.4.9；长期内容用途、关记忆时仅使用本人本轮材料，以及同一 canonical Context 的 `memory.id/scope` 说明已对齐。工具名、输入字段/结构、执行器和权限未变，仅相关说明及版本变化。角色和有关工具说明合计增加739个Unicode字符，只在实际带入请求时计费；这不是token计量，不宣称节省费用或模型选择效果改善。

- 一次 `pnpm build` 经原 build 槽退出0。首轮原runner明确五文件、jobs1/browser1/retries0，四文件通过、MEM-35文件13/14；失败是新测试把 Assistant 执行 Session 的 plugin_id 当作 Memory 消费者身份，fact在来源检查前被权限门拒绝。统筹对照真实 Assistant bridge/tools 核准测试 Caller，新增遗忘前同来源成功正控，遗忘后仍精确要求 `MEMORY_NOT_ACCEPTED`，不改产品授权或删断言。
- 健康门首次拒绝新测试的私有导入；改用既有公开 `homeAgentDefinitions().prompt()` 核登记正文与真实派发，未加生产导出或提高额度。只重跑这两份受影响文件：`assistant-memory`18/18、`memory-run-expansion-boundaries`14/14；其余三份继承首轮 `agent-definitions`8/8、`prompt-registration`8/8、`assistant-business-gateway`64/64。五份文件通过来自两轮有效结果，不记成最终一次5/5；原失败完整保留。
- 新增四项均通过：两业务各三个独立Run核纠正后的同ID版本2，重开后实际Context仍用新值；遗忘前同来源真实可用，遗忘后原来源换操作仍拒绝；本人新input同文表态形成新canonical，原遗忘决定不改写，后续Context及重开后的列表/历史正确。样本使用项目背景fact，Coding只在该合成Home经本人公开设置保留原默认类别并显式允许fact；不能据此宣称默认Coding就具备fact资格。Provider为本机脚本，重开是Home/Host，不是OS进程重启。
- 对准确main `4fd250564e8f48577f9f95d041106569773fcd1d` 的健康门最终通过，内部导入恢复405，原规则/上限不变。两份生产文件及新增组合测试的独立lint通过；最初五文件整份lint仍有19个既有`noExplicitAny`诊断，逐条源码行核实均存在于HEAD，原失败保留，未清理无关旧代码或改规则。

原日志：`/private/tmp/memory-v0-tool-guidance-build-20261105.log`、`memory-v0-tool-guidance-targeted-20261105.log`、`memory-v0-tool-guidance-affected-two-20261105.log`、`memory-v0-tool-guidance-health-20261105.log`、`memory-v0-tool-guidance-health-final-20261105.log`、`memory-v0-tool-guidance-lint-20261105.log`、`memory-v0-tool-guidance-lint-owned-20261105.log`（均在`/private/tmp/`）。具体补丁与边界见`/private/tmp/memory-v0-tool-guidance-fix-20261105.md`及`/private/tmp/memory-v0-mem35-followup-verification-20261105.md`。本片无新增提交、推送、换包、Full、规模测量、付费或真实Home操作；SDK仍为干净7155836f，既有设置复用补丁保留。性能、成对质量/全生命周期成本和本人验收继续未结。

### 当前交换与历史页面的剩余验收（2026-11-05）

**当前事实。** §7.1/§8与 MEM-PAGE-03 保留本期现有历史、撤销、导入导出。`memory-settings-cas.e2e` 的历史和导入用例是实际浏览器加 HTTP 协议替身，没有启动 Home/SDK；其 v1 示例不能证明当前 v2 产品导入。分类/续期/六条 Session 旅程也没有覆盖当前格式导出文件再经页面导入的完整链路。本片只补这段必要证据，不重跑已有分类或续期绿色，不恢复已取消的旧库转换、v1采用或真实Home演练。

**最小补验。** Sol High 只新增一个职责完整的 `tests/memory-settings-roundtrip.e2e.test.ts`，复用现 `openTestHome`、ChromeHarness、公开 Memory Actions 与当前 App bundle，最多两项非空真实页面旅程：本人下载当前 v2 包、在授权目标范围选取该文件导入，核分类/绝对期限/来源事实及重复导入不重复写；损坏包零写和一次真实提交后答复故障的原请求重试，核原操作/逐项结果及同Home重开后保留。具体可观察步骤按现入口决定，不增加生产工具、共享fixture或第二套页面。不改现样本、断言、时限、门禁或SDK；若发现产品失败先保留最小复现再定修复范围。原浏览器槽、jobs1/browser1/retries0，仅明确此文件；无付费、Full、新规模测量或提交。

**历史疑点另核。** 当前 `MemoryEdits.restore` 通常取旧 `revision.snapshot.meta`，Session入口才保留当前分类、绑定与期限；页面直接调用restore。它与此前本人旧正文采用、当前期限不暗延的边界是否冲突，由一次窄的独立恢复合同评审确认，不先按猜测改语义，也不把合法merge undo重建误改为正文采用。原主人、实际授权与失败重试合同核清后，才安排对应实现或补验；不新增恢复状态机或存储布局。

**当前 v2 页面补验结果。** 上述单文件原 runner、jobs1/browser1/retries0 为2/2通过，没有重建或修改生产代码。本人从个人页实际下载当前 v2 JSON，经浏览器文件输入将同一文件导入项目页；分类、绝对期限及原basis保留，来源明确为导入，不补造批准人或证据；重复选同文件是新决定，跳过已有项，不改原个人记忆、目标原有项、版本、历史或变动记录。损坏包末条使整包零写。另一包经真实Service/SDK完整提交后注入答复失败，页面保留重试入口；原完整body和operation不变，每次HTTP一次性key按现合同刷新，重试无重复副作用；同Home/Host关闭重开后页面、持久记录、历史和变动一致。

统筹已独立通读190行测试、核原日志及失败/重开截图；失败时没有显示成功，重开后非空3项中的分类、期限与展开出处可见。首次运行被沙箱拒绝loopback监听，未进入用例；保留该失败后，仅允许原命令本机监听重跑通过，未改断言或超时。该文件Biome与差异空白检查通过。日志`/private/tmp/memory-v0-exchange-browser-path-targeted-20261105.log`及同stem的`.sandbox-denied.log`，报告`/private/tmp/memory-v0-exchange-browser-path-20261105.md`。这是当前web产物在合成非空Home的指定路径证据，不代表OS文件选择器、独立OS进程重启、真人手感、历史恢复或完整V0验收；没有Full、付费、新规模测量、提交或推送。

**历史合同校正。** 原#1155及提交`6e84f1af5`明确只给缺少完整快照的历史提供“使用这段旧文字”；完整快照的“回到这一版”保持原恢复语义。因此不能把所有历史恢复改为正文更新，也不能仅因恢复旧meta就认定违约。当前须核的是历史分类/期限和快照完整性是否如实披露、缺快照是否被误当完整恢复，以及失败后原操作是否仍绑定首次确认版本；这些与已取消的旧库转换无关，不恢复旧格式加载或迁移。

**编辑原版本的最小故障复现。** `change`先持久化原父操作，`MemoryEdits`随后为update/restore创建SDK子操作；当前formal缺省用重新读出的版本。只在新`tests/memory-edit-retry.test.ts`沿现`memoryServiceHome`、真实SDK/Storage与公开Service复现：原父操作已存、首个子操作尚未保存时故障；另一个本人操作提交新版；原请求重试必须冲突，正文、分类、期限、版本与历史不得覆盖后继编辑。两种动作各一例，故障位于已有ledger窄口，不造另一套存储或改生产断言；先保留现版本的实际失败，再决定最小修复。此前已提交后的原请求补账和合法完整历史恢复必须保留。本阶段不改API、SDK、UI、快照或资源门，不构建或运行Full，零模型；原runner只运行此明确文件。根负责合同与共享文档，Sol High仅拥有这份复现文件，生产修复另按该证据核准。

**当前历史信息的恢复合同。** 独立窄审`/private/tmp/memory-v0-history-restore-contract-20261105.md`与根源码核查确认：正常当前Home的完整历史仍需展示旧分类、期限及快照是否完整；不能仅给正文、日期却执行全量恢复。复用原history投影和现分类/期限控件，不另建版本系统。`memory.history`升为下一版，响应只增加安全的classification、expires_at与snapshot_available，不暴露raw snapshot/source证据。Ledger仍存原完整快照；完整性只是可恢复事实，当前权限、到期、Session及写入CAS仍由原Service/SDK拥有。完整快照继续恢复原正文/元数据与来源，保留SDK启停状态；可信Session保持现分类/绑定/期限特殊规则，并在确认中如实说明。恢复前用现确认框展示实际将采用的分类、期限和正文，取消零写；扩大保留或场景不再隐在历史按钮后。

缺快照或非法旧分类不得合成伪完整恢复。沿#1155的已批准入口仅可本人确认后用现`update`采用该条历史正文，保留当前其余事实；这只消费现ledger确有的记录，未发现正常新Home生成此类记录，不增加旧库读取、v1导入、转换或演练。测试须区分正常完整历史旅程与现ledger端口的缺快照边界夹具，不将后者冒充正常生产来源。

原版本修正与投影/页面分开文件归属：一名Sol拥有edits/operations及窄故障用例；另一名Sol拥有contracts的history类型/schema、classification完整性判断、shapes投影、settings-memory及现词典和history浏览器用例。Service现dirty保持。Backend写侧在前者完成后接同一完整性函数，不并发修改edits。根拥有spec、README的整合及原工具生成的API/Action快照和实测资源登记；所有资源增加先实际测量、沿既有逐资源批准，不借原+480B扩大额度。两片齐备后统一一次必要构建，分别运行明确文件、合法完整恢复/undo及新页面路径；不运行Full、不换SDK、不提交或推送。

**原CAS反例与修正范围。** 两条真实SDK/Storage反例已在当前产物运行，均失败，原日志`/private/tmp/memory-v0-edit-retry-reproduction-20261105.log`保留。故障点之前父marker均固定原版本、子marker均不存在；后继本人改类成功后，update原重试把后继v2覆盖为v3旧正文/期限，restore把后继v3覆盖为v4旧长期快照。根已核测试与实际前后canonical/历史/变动，确认是同一父子CAS断点，不是页面时序或替身期望。修正只让两种编辑的SDK子条件取原`change:<id>`冻结版本，缺少原决定拒绝，不能用当前版猜。restore另在现父marker绑定无正文历史版号，变更选择必须新操作，已有marker缺该事实不能补猜；同文不同历史版也不能错记采用来源。沿现完整快照校验拒绝伪恢复；保留已提交原命令补账与合法undo，不新增库、锁、SDK状态或正文备份。Sol实现后统一构建和明确回归，不因本反例恢复Full。

**本片资源独立裁定。** 用户已充分授权统筹决策；现AGENTS及原资源门明确规定，必要且同资源无法回收的增长经评审一次性登记，单资源超过10KB或新增资源才必须再询问。本片没有使用此前+480B或其它批准的余量。统筹独立检查完整UI差异、实际确认截图及原工具served字节后，单独批准workbench.js从当前HEAD的1,100,122增至1,101,968B（+1,846B，约0.17%），其余50项不变且无新增资源。实现复用现historyPanel、分类/期限/适用显示、确认框及固定请求/重试，没有新CSS、依赖或第二套页面；删除这些增量会再度隐藏全量恢复的影响或失去已承诺正文采用，不能用删行为回收字节。仅原APPROVED_CEILINGS一项累计到准确1,101,968B，并由原工具同步预算；原比较、检查逻辑及其它门槛不变，无剩余额度。此资源裁定不代表剩余回归或完整V0已通过，也不恢复提交/推送授权。

**历史片已取得的实际证据。** 一次统一`pnpm build`退出0；第一批明确8文件、原jobs1/browser1/retries0，7文件通过：新原编辑重试6项、真实history浏览器3项、原页面CAS18项，以及分类11、保留往返13、Service23、upkeep26。新六项证明两种编辑在父/子断点后重开仍保护后继版本，无后继时原请求可完成；同文同meta的不同历史版不得换选择，原SDK已提交只补一次账。两项新反例最初误把SDK冲突归为`memory.conflict`，根和独审对照既有adapter及原CAS用例后校正为唯一`STORAGE_CONFLICT`；全部后继状态精确不变断言和修复前覆写红日志保留，没有为错误预期新增生产门。

真实页面三条分别覆盖当前新Home完整历史的短期/限定场景到旧长期快照、取消零请求、丢回应原决定重试及Home/Host重开；明确的缺快照ledger边界夹具仅采用正文；真实Coding业务/Runtime绑定的受保护Session恢复保留当前分类、绑定和期限。统筹查看三张最终确认截图，未把缺快照夹具说成正常新Home来源，也未把本机脚本Provider、Home/Host重开说成真实模型质量或独立OS进程重启。

两模块README剩余必跑项去重后加Action合同，共明确35文件全部通过，继承上述已绿Service/upkeep，不重复；原API/Action工具只生成Memory history DTO与history@3两份对应快照。健康门对准确main `4fd250564e8f48577f9f95d041106569773fcd1d`先因3个既有cohesive单元size过期失败，按原规则精确登记855/848/1202后通过，原失败保留；无阈值变化，source/dist混用检查0。`boundary:check`通过。资源原工具更新与同base检查通过，51项中仅workbench增加本次1,846B；原`page-assets-budget`单文件171项通过，继续拒绝超额、其它资源及新基线再次增长。

**尚未结算的旧CAS回归。** 同一8文件批次的`memory-service-cas`最初84/85失败：旧本地fixture没有初始化已批准的独立遗忘清单。只改该fixture的新Home初始化和当前owner关开，85项测试体未改，单文件重跑为65/85通过，缺清单错误全部消失。20项仍红，不能算通过：旧故障原文与现已接受/清理待继续错误不同，旧断言期望已接受遗忘后仍能读历史，以及接受前授权与原部分清理场景不符；部分首断言后还有未执行的后续行为，不能只改regex就结算。正在以已批准R合同逐项核对，保留原业务不变量、增强已接受决定及持久结果断言，不恢复已取消旧库流程、不删用例或放宽权限/时限/测试门。

原日志均在`/private/tmp/`，stem为`memory-v0-history-recovery-`：`build-20261105.log`、`targeted-20261105.log`、`required-20261105.log`、`cas-fixture-fixed-20261105.log`、`health-20261105.log`、`health-final-20261105.log`、`boundary-20261105.log`、`resource-rule-20261105.log`及`page-assets-update/check-20261105.log`。各次监听被沙箱拒绝的启动日志另存同stem，不冒称产品测试失败后无变化重跑。本片没有额外提交、推送、换包、Full、规模测量、付费或真实Home操作；索引布局实施批准仍待答复，不因本片继续而重启旧实验。

**20项遗忘回归的合同对齐范围。** 独立恢复窄审确认，接受前授权、接受后清理和可见历史是三个不同事实，不能把旧raw故障文本当作当前产品错误合同。只允许在现`memory-service-cas`对应20例内对齐已批准R规则：接受后故障精确断言`memory.unavailable`及原操作身份、`forgetting:accepted/cleanup:pending`；已接受的history/uses立即隐藏，SDK物理残留另核。clear先核接受前拒权零接受/零清理，再于现真实clearScope调用前撤回单条delete权限，验证SDK真实部分结果、固定预览及后来条目不混入旧决定。两项candidate edited分支与一项错误purge版本条件，将故障移至首次接受前以保留原“后来编辑不能被旧CAS覆盖”的实际场景，明确核零接受/零候选清理；不要求已接受遗忘后仍准许修改。迟到append按原`memory.conflict`精确拒绝，不扩为任意异常。

原undo三例以及缺目标回执的move原请求继续成功要求保持，不得改成期望拒绝：窄审发现它们读取被遗忘隐藏的旧投影，可能在原清理重试前拒绝，目前只有静态疑点。Sol完成上述必要测试对齐后仅跑原85项文件一次，保留这些原成功验收，让真实失败决定是否需要进一步窄修。此阶段不改生产、共享fixture、门禁、时限或新加恢复系统，不删测试或跳过用例；若出现产品恢复失败，单独冻结调用链与修复范围后再实施，不以测试对齐掩盖失败。

**对齐后的实际结果。** 原单文件85项运行一次为79通过、6失败、零skip，日志`/private/tmp/memory-v0-history-recovery-cas-aligned-20261105.log`。三条undo在读取已隐藏的undo投影后报`memory.invalid`：源清理重开、跨项目拒绝后的正确项目续办、原收尾事务失败后重开，尚不能完成。无目标回执move也实际走到依赖源历史的分支，报缺快照冲突；它的后续成功断言仍未执行。另两项需区分测试判断：真实clear的completed结果带SDK版本2，而Service投影不带；已有目标回执move在撤权后读不到目标，按原路径报`memory.conflict`，不能仅为新测试误设的`MEMORY_SCOPE_DENIED`改生产错误或添加多余检查。源清理组尚未走到取消hook，不能提前记作取消验证通过。已停止重跑；下一步只核这六个断点、原身份与授权链，冻结必要恢复修正，不开放已忘正文，不新建恢复系统，不换SDK或扩跑Full。

**已接受撤销清理的最小修正。** 原person、actor、当前scope及已完成回执顺序保留。仅当undo投影已隐藏、原操作的`undo:<changeId>`与`purge:<id>`通过现`purgeRecovery(kind=undo)`核对，且独立已接受决定的actor/op/scope/owner/唯一memory id及版本与原change的id/applied_version相符，才继续原purge和同事务undone收尾。它不是一次新的撤销，不恢复正文或旧undo快照，不创建新的恢复状态、marker或查找接口。缺事实、换操作、换change、版本不符均拒绝；原授权、取消与故障路径继续生效。Sol High仅改现service及该CAS测试，保留现dirty；必要负控覆盖这些身份不一致和零清理，原三条成功续办、事务原子性、重复回执不变。

同时只校正已查明的两处测试判断：clear完整SDK回执精确核实际版本，Service结果仍按原投影核；有目标回执move撤权时沿原SDK列表省略条目合同精确拒绝`memory.conflict`，并核真实拒权callback命中。undo续办的已清空源无逐条读授权对象，应核实际App beforeEffect拒权被包装为accepted/pending，清理效果零；不能要求它凭空产生`MEMORY_SCOPE_DENIED`。取消必须实际到达afterRemove，成功后原决定/目标/回执不变。无目标回执的c416旧态仍保持未结，不能混入本修正或静默改为失败验收。统一构建后只跑明确受影响文件，不恢复Full或提交。

**索引读取的实施授权（2026-11-05）。** 用户已明确批准本spec约2016行提案的一次隔离SDK实现与定向正确性验证。范围限新SDK工作树及新建合成数据，不提交、推送、换当前App的SDK、Full、规模测量、付费、旧库迁移或真实Home。统筹按已独审合同分配独立写主人，与App撤销修复分开；完整字节校验、当前授权、预算、删除及恢复验收保持原样。实现通过也不等于性能达标，后续Molis采用仍需原完整Home恢复与生产读取验证及换包授权。

已从独立核清的干净`7155836f563407d01a4d9a0e134cac84359096b6`建立`/private/tmp/prologue-memory-v0-indexed-20261105`，分支`codex/memory-v0-indexed-20261105`。Astra Ultra负责这一次涉及完整字节、未知提交与恢复的实现，原SDK切片和Host/Runtime/Memory合同已同步；根已读差异。下文已记录该候选最终定向工程结果；当前Molis包与原715工作树不变，没有性能通过结论。

**已批准：无目标关联的旧版移动停止自动续办。** 独审`/private/tmp/memory-v0-accepted-cleanup-recovery-plan-20261105.md`与统筹核查确认，唯一未收束的move夹具明确模拟c416旧态：目标已创建，却没有保存目标id/version回执。现fresh路径已在接受源遗忘前，将目标回执与创建历史同事务提交，正常中断不会生成这个旧组合。旧恢复原依赖源完整历史重放SDK创建；新R合同正确隐藏该历史后，现公开SDK没有仅凭原操作号只读找回创建身份的入口。App不得猜同文目标、复制SDK内部ID算法、从后来目标拼请求或解封已忘正文。

用户已明确选择“旧态停止自动续办”。此次仅撤回这一个旧态的自动成功承诺：原目标和现存记录保持，明确拒绝自动续办并待核对；当前有完整目标回执的移动仍须拒权/取消正确、原请求重开成功、唯一目标与同回执。现对应测试改为精确拒绝及零创建/零清理/原状态不变，并补当前真实事务故障窗口的成功恢复覆盖；其它undo、历史、归档和Home恢复承诺不减。原README约98行同步这一已批准边界，保留之前红日志与决定出处，不把旧态拒绝冒充自动恢复成功。

实现复用现moves生命周期：源已不可用且缺目标回执时直接给出稳定冲突和待核对说明；不再读取隐藏源历史来拼创建请求。源仍在、SDK目标已创建而App事务未提交的真实窗口继续用原请求核SDK幂等，并原子保存目标回执与历史，随后才接受源遗忘。移除只服务旧态的快照重建分支，不新增持久字段或SDK接口；Sol写主人扩为现moves.ts及必要CAS用例，根同步README/合同说明。直接测试证明目标回执与history事务失败时源未接受遗忘、重开仍能成功，后继目标版本依旧拒绝。索引实现与本决定互不依赖。

**本片恢复工程结果。** 统筹核实际diff，独立Astra恢复评审未发现阻塞，报告`/private/tmp/memory-v0-accepted-cleanup-review-20261105.md`。统一构建首次仅因沙箱拒写Swift编译缓存退出1，原失败日志保留；在允许原缓存的环境运行原构建退出0。随后原runner明确22文件、jobs1/browser1/retries0、各自合成Home全部通过，包括CAS93/93。相对原85例，仅新增七项原清理身份负控及一项当前目标事务失败重开正控；旧缺回执例按用户批准改为拒绝与状态保全，没有删除或skip。三条undo真实续办、实际App/SDK拒权命中、afterRemove取消、事务回滚、同回执以及现有目标后来编辑保护均已实跑通过。原18项模块必跑包含在22文件中，不用局部新测试替代；未改变的UI没有重复跑。

原边界脚本退出0、errors为空；页面资源按同一准确main比较通过，仍为51项、7,434,511B，本次恢复修正没有新增资源。健康门初跑仅因Service既有两份cohesive-unit实测登记过期失败：文件1202→1216、类1044→1058行且方法仍52；根已独审这14行为同一undo编排与原身份核验，只准确更新这两项及理由，不提高门槛或引入新例外。随后对同main `4fd250564e8f48577f9f95d041106569773fcd1d`的原健康门退出0；日志`/private/tmp/memory-v0-accepted-cleanup-health-final-20261105.log`。登记不改变生产行为，未为此重复绿色行为回归。

日志均在`/private/tmp/`：`memory-v0-accepted-cleanup-build-20261105.log`保留沙箱失败，成功构建为`memory-v0-accepted-cleanup-build-local-20261105.log`；行为、边界、资源、健康分别为`memory-v0-accepted-cleanup-{targeted,boundary,page-assets,health}-20261105.log`。这是当前App恢复片的工程结果，不替代真实模型质量/成本、性能、本人体验或新索引布局的采用验证。源码仍为2de上的未提交增量，没有额外提交、push或Full。

### 索引候选的本地工程结果与后续采用边界（2026-11-05）

**已完成的隔离结果。** SDK候选27路径（含5个新文件）已形成完整可审查补丁`/private/tmp/memory-v0-indexed-20261105.patch`，尚未stage或commit。唯一新生产文件仍在原Host插件落点；没有新包、模块、业务索引真值或恢复平台。实现、准确文件清单、命令和失败材料见`/private/tmp/memory-v0-indexed-implementation-20261105.md`；独审见`/private/tmp/memory-v0-indexed-host-review-20261105.md`，统筹已独读实际源码、反例、最终日志及公共包消费者。当前结论仅为Node24.14/macOS本机定向工程通过，不代表Linux、完整App或性能通过。

真实反例推动的修正均沿原主人完成：观察地址在I/O前固定，防止调用方修改数组造成身份错配；唯一表/主键布局拒绝额外触发器；SQLite打开前拒绝WAL格式，避免只读核验创建侧车。整库核验补齐开始时不存在DB/精确侧车的缺席围栏，首分页不跳过空ID，持久ID必须原本为字符串；BLOB ID原失败是分页不前进并触及原5秒时限，不是成功漏验。两个冷入口在首次await前固定且校验新格式选项，授权等待不能改变布局。原失败均保留，没有提高时限、放宽权限或降低验收。

原14个明确行为/结构文件230项通过；审查收束后的最终构建退出0，最后7个实际受影响文件61项通过，无skip。两批有重叠，不相加为独立测试数，也不将较早代码的绿色结果冒充最终全套。原API生成校验、相对准确715的ratchet、文档链接及diff检查通过；ratchet曾因NodeStorage超过300行失败，修正仅把同文件完整原子文件I/O提为非导出具名函数，事务/补偿仍由原类拥有，没有改门。

原clean-consumer与新增indexed消费者均用实际打包、离线安装的公开入口。原消费者只调用本地脚本协议，零真实/付费模型；新增消费者零网络、零模型，实际覆盖正式/候选读写、召回成本、撤权、关闭重开后hydrate原scope再精确读取、两kind冷清理及重复回执、完整核验前后原字节不变。新增fixture最初遗漏重开后的公开hydrate前置，失败和目录保留；只补正确调用前置，没有为此改变生产get语义。全拒权list按原合同返回空列表，get精确拒绝，未新增授权门。

最终日志位于`/private/tmp/`，前缀`memory-v0-indexed-`：`build-frozen-20261105.log`、`focused-final-20261105.log`、`original-consumer-final-20261105.log`、`package-consumer-hydrated-20261105.log`、`ratchet-final-20261105.log`；先前14文件为`regression-20261105.log`。新包及合成存储保留在`/private/tmp/prologue-indexed-installed-synthetic-XkxWDu`。这些调用没有开启规模测量，不能据此宣称达到10.660ms或节省token。

**已批准本地提交与隔离接入。** 用户已明确批准只将上述冻结27文件SDK补丁作一次本地提交，以满足现vendored包的干净来源要求；随后在新的Molis隔离树保留现c595整合的全部成果，采用准确新包，仅以新建合成Home完成原“完整Home采用前置”接线与定向验证。范围为原AgentHost装配/恢复窄口、现snapshot registry、Memory retain、Session不透明材料inventory及原journal/回滚链；清理材料由SDK公开返回，App不猜文件名、不写业务SQL。须同时证明旧受支持App初始化前拒开、正常生产读取、归档恢复、遗忘不复活、未知结果需可写核对、失败回滚与committed收尾；未通过不能标为可采用。正在独立开发的keyword备用不属于这27文件，不夹带提交或采用。

本次授权不包含Molis提交、push、CI、Full、发布、规模测量、付费、旧库转换或真实Home。原715及现Molis树继续保留，失败可放弃新隔离树，不对已有数据降级转换。它不解决缺失的匹配B1原件、真实质量/全生命周期成本或最终本人验收；原V0门不变。由Sol High核准冻结差异、本地提交和来源换包，完整Home恢复接线按跨仓恢复合同由独立负责人实施；实际提交、包与验证结果完成后记录，不以授权当成执行完成。

### 最新 main 的本地整合（2026-11-05，沿原 Goal 授权）

两仓远端已只读刷新：Molis main 为`c595ee97f`，Prologue main仍为`ccafbb74`。现App的`4fd25056`不是最新main；新主线已有Coding执行目录、助理多行输入与在途读取、动作网关可信身份等变化，不能把原基线验证直接称为最新main验证。索引SDK提交/换包仍待用户答复，当前动作与它独立。

沿Goal已授权的本地集成，在新的`/private/tmp/molis-memory-v0-main-refresh-20261105`工作树，以准确新main承接原2de整合提交及当前已审未提交增量。旧树和干净715源均保留，当前已批准715包原样承接，不采用新的索引包。逐路径以4fd为共同基线组合两边真实改动，保留双方业务语义和已批准资源差额；不整文件盖掉新main、不清理其它工作树，不自动commit、push或使用Git分支合并提交。

Sol High独占新树的集成实现和必要定向回归修复；根负责原spec、共享合同/资源裁定及独立核验。先报告实际重叠和冲突，再按调用链处理；涉及新的合同取舍时停止受影响写入，不能以择一覆盖解决。原文件名/动作/API/资源快照按各自原工具核对，不修改门槛或CI。统一构建后仅跑真实重叠与当前Memory主链所需的明确文件、原健康/边界/资源门；不因集成触发Full、规模测量或付费。历史Linux问答卡仍按相同环境要求诊断，不用新的macOS绿色冒充Linux根因关闭。

**整合范围已核清。** 准确新main为`c595ee97ffff5e4d5bade984f1e6dd226736b329`；原Memory相对4fd的净差异297路径，与main实际重叠8路径。6个文本三方干净，业务变更均保留；另外两个是资源登记，暂用main原值而保留待核失败，不能把算术相加当served实测。main独有368路径保持原字节，旧树及干净715源不变。新树84个新增路径仅作intent-to-add供原`git ls-files`健康门及完整diff识别，未stage内容或创建提交。Node24.14/pnpm11.9原离线冻结安装退出0；首轮store沙箱拒绝另存，不删失败。构建、资源实测和新基线定向验证尚待执行。

**基础条款补证。** 限定只读核查找回当前App期限往返13/13及分类原9/9，不能将其所在其它文件仍红的批次算全绿。对确实缺原件的SDK条款，在准确干净715一次运行原7个明确文件，192/192、类型检查无错；未改测试或产品、未build/换包。原日志`/private/tmp/memory-v0-sdk-seven-targeted-20261105.log`，精确条款和继承范围见`/private/tmp/memory-v0-sdk-acceptance-evidence-20261105.md`。两个补充正控通过当前App实际已安装715公开包，在新合成root证明MEM-25同一ref双场景与同名分类跨App隔离、MEM-28仅改taxonomy显示名重开后仍为原ref/version/text且未重写正文；脚本及原输出`/private/tmp/memory-v0-taxonomy-public-consumer-20261105.mjs`和同stem的result.json。统筹独读脚本和日志。它们关闭这两个具体动态证据缺口，不代表新索引路径、显式fallback正控、真实质量/token/成本或完整V0验收。

**Coding历史失败已找回原件。** 只读取得Full`40230564201`第9分片job`121281169406`日志，准确旧head`611cf85230c17cf39881dc0393a6d8df2a2249d7`、Ubuntu24.04.5、Node24.14 x64、Chrome155.0.8059.39。首轮question-card为4/6，AC-22报releaseObject超时、AC-27-5报callFunctionOn超时；原整文件retry仍失败，但日志没有retry逐项详情或实际调用者/DOM表达式/CPU现场。因此不能据方法名判为准备阶段、模型调用、工具问题或并行负载根因。原件`/private/tmp/memory-v0-coding-full40230564201-shard-original.log`，窄审`/private/tmp/memory-v0-coding-failure-current-20261105.md`。本机Docker只读检查因daemon socket不存在失败，尚无匹配Linux执行环境；没有启动容器、浏览器、CI或Full。此项继续UNRESOLVED，后续需在匹配环境按原单例/时限取现场，不重复本机绿色来核销历史失败。

**新main整合的最终工程结果。** 原构建退出0；固定11文件、jobs1/browser1/retries0全部通过，覆盖main新增网关身份拒绝、Coding首选目录、Assistant在途读取/多行输入，以及Memory形成、展开、CAS、Session界面、当前历史和v2交换。原健康门对准确c595通过，原边界errors为空；资源实测51项7,435,589B。Coding实际296,505B、Workbench实际1,102,518B，相对新main仍分别仅原已审+6,499B/+27,398B，其余49项不变。仅原登记表按准确新基线承接这两份已审差额，没有追加额度/新资源/算法变化；原资源update/check及171项门回归通过。首轮store/Swift cache/loopback沙箱启动拒绝原日志保留，放开同命令所需本机权限后执行，没有通过改测试/时限/断言绕过产品失败。报告`/private/tmp/memory-v0-latest-main-integration-20261105.md`，原日志同前缀的`build-local`、`targeted-local`、`health`、`boundary`、`assets-check`、`page-budget`；源树、main独有路径、原715包均保持。此结果不核销Linux原失败、性能或本人验收。

### 显式 keyword 备用的补齐合同（2026-11-05）

**当前必须。** 只读核对现policy编译与MemoryRecall后确认，MEM-06不只是缺成功日志：715没有配方备用字段和失败后keyword落点；原§5.3/§7.2及SDK切片已承诺该选择，不能静默删除。复用原MemoryRecall、RecallReader、RecallWindow和最终Context/派发门，增加一个keyword备用即可。备用链、任意策略编排、子deadline、独立执行核、跨调用缓存、存储格式/索引修改均不需要。本片不改变Molis默认keyword配方，不混入已冻结27文件索引候选，不换当前App包。

**配置。** 现`MemoryPolicyRecipe.read`增加`fallback?: false | { algorithm: "keyword"; on: readonly ("unavailable" | "failed")[] }`；on必填、非空、无重复，未知字段/触发/目标拒绝。RecallQuery不提供临时开启口。行内省略继承matrix.default，显式false关闭；匹配同候选的有效行仍拒绝主算法冲突，备用求交、false优先、on交集为空即关。外加restriction省略表示不额外限制，显式只可收窄/关闭，不能开启原关闭项。最终默认false、主算法须明确且非keyword；原deny、零预算及配置冻结规则不变。

先完成有效配方交集再查能力。仅已知内置vector缺后端、该有效配方允许unavailable且keyword可用时允许装配，明确记录主算法不可用且未调用。未知或未装/关闭custom槽仍装配拒绝、零插件/外部调用；不能用备用伪装其已安装。已装custom/vector安全结束的普通执行异常，才可按failed触发；已装策略主动报unavailable也须经原安全检查。none/skip/空命中不触发备用。整次timeout、取消/替换、权限拒绝、输入输出非法、伪ref/body/score、版本冲突、Host/存储/时钟故障不得备用，不捕最外层任意异常后重新开始。

**同一次读取。** SDK在原maxCandidates内有界保留本次已取得canonical候选及其有效配方，主策略端口永久关闭后，由SDK用原候选、游标和剩余额度继续keyword；不递归recall、不建新reader/window、不重扫已消费页。受控reader失败或仍有未结束操作时禁止备用，插件吞掉reader错误再抛普通错误也不能擦掉这一事实。旧端口的迟到/排队调用不再增加I/O或更改结果。扫描、候选、去重、条数、字符及总deadline共用；必要canonical重读仍记真实物理成本。各分类只按自己的许可备用，任一已启动组无法安全恢复时整次失败、不交半份结果。references/resident不启用算法备用。候选最终仍经canonical、当前query/逐项授权、版本及实际派发检查，检索备用不新增Context/Run token额度。

**如实回执。** 命中的by为实际keyword/custom/vector，不能把主算法名挂给备用命中。RecallResult增加有界安全attempts：algorithm、outcome、可选fallbackFrom和稳定errorCode；每个实际执行或因缺能力而拒绝的主策略最多一项，每次备用再一项，不记录正文、候选ID或伪耗用。原memory-recalled.method的recall/pinned仍表示来源；retrieval转发attempts和原脱敏总cost，App投影在获准采用新包后同步，不用强转伪造现715有新字段。主调用的recallerCalls、已确认读取/usage保留；未报告usage保持未知，不能因备用成功写成0或complete。vectorised继续表达是否实际调用过vector，不能代替最终命中方法。一个receiptId串联选中、Context省略和最终派发，不新增持久账。

**归属和验收。** Sol High从干净715建独立SDK工作树，只改现Memory policy/recall/reader/plugin及必要回执公开类型、原agent-memory-context转发、原README/SDK切片与API快照；原715、App及冻结索引候选不写。最小定向用例沿原policy/recaller/bounded-recall文件，证明缺vector显式备用、无配置仍拒绝、关闭custom零调用；主策略先读后失败不重领额度或丢候选，旧reader零迟到读；矩阵求交/否决/冻结、不同分类不串策略；真实屏障下撤权/改版/删除/取消/超时/reader吞错或未结束/伪结果/Host失败均不借备用通过。再经现公开Context/本机脚本Provider核最终包装预算、同receiptId与安全回执，并用实际打包的公开消费者复验缺后端和失败耗用。原失败保留、不放宽断言/时限；构建按机器槽、零模型费用，不运行Full或规模测量。与索引候选重叠处留待明确整合和补测，不能继承为新组合已绿。

独立合同窄审`/private/tmp/memory-v0-fallback-contract-20261105.md`已由统筹对照原源码核准；本段为原V0要求内的本地补齐，不授权新提交、push、换包、付费或真实Home。App回执接入、最终消费及用户验收仍分别核证。当前只完成合同，实施结果随后按实际记录。

**远端交付状态更正（2026-11-05只读核对）。** GitHub原始metadata确认Molis #1101为closed/merged=false，closed_at为2026-11-04T06:00:12Z，原头仍2b38b5f5；不能再把它写成当前开放的Draft交付入口。Prologue仓库API重定向后的准确名称为molis-ai/molis-prologue，#108仍open/Draft，原头4ee5b912、base ccafbb74，未合并。当前Goal的参考状态和旧描述不是现状；本地c595整合及715来源不受影响。此次没有修改PR、推送、恢复CI或开启Full，关闭原因和最终交付入口尚未核定，不据关闭状态推断用户授权。

**备用追加扫描的收束。** 独审实际发现原候选前门只看单行允许，能在同一分类的另一行明确false或触发交集为空时先增加扫描，再在逐项求交后失败；主策略await期间撤权也必须在追加扫描之前重核。保留红反例，修正只使用现readPlan与同一RecallWindow。开始新扫描所需的许可，按本查询仍可能适用的同一algorithm配方取保守交集，false/空交集拒绝追加，不同算法不交；不引入分类区域求解器。不能证明新增扫描获准时，已取得候选为空就保留原失败，零新增I/O；已有且逐项允许的有界前缀可以keyword处理，明确algorithm-stop，不宣称完整探索。窄查询排除其它分类后按本分类正常备用。后继native分支不得借另一个算法绕过本次停止决定或把未经许可的新custom候选塞入备用结果；最终canonical、逐项授权、版本、总成本和Context门不变。

### 索引包已采用，完整 Home 接线待验（2026-11-05）

**实际执行。** 用户刚批准的一次SDK本地提交已完成：`7918e515d7f02c0a6a7d0e54588ac61d46e2819d`，父提交715，准确27文件、来源干净，不含keyword备用。两次打包字节一致，且与此前已验证候选相同；新App隔离树`/private/tmp/molis-memory-v0-indexed-adoption-20261105`以准确c595承接全部现Memory成果，实际安装824文件与该包一致。只改变vendor包、sha、provenance、README和lock五路径；原来源树不变。统筹独立核对commit/tree、包来源与安装内容。此时只完成换包，生产布局和完整Home恢复尚未接通，不能称为采用完成。完整记录`/private/tmp/memory-v0-indexed-adoption-setup-20261105.md`。

**最小完整合同。** 统筹已核对真实ledger、snapshot registry、cold恢复和Node存储调用链，并核准`/private/tmp/memory-v0-indexed-home-contract-20261105.md`作为本片详细allowlist；以下关键边界写回原spec。继续用现snapshot/journal/publish/retain，不新增恢复平台、布局、双写、迁移、全局cache或业务SQL旁路。SDK拥有索引格式、加密封套和物理清理；Storage/Memory拥有独立遗忘决定与ledger；Home publisher拥有原件、发布屏障和唯一journal。

- 新Home的Memory ledger基线从1升2，表和业务行不变，只初始化真正空的新容器；v1拒开、不转换。旧715受支持App必须在SDK初始化前由原版本门拒v2。现restore journal从schema1升2，字段、phase、次序不变，使旧recover在移动原件前拒绝新操作；不兼容读取、不降版本。普通snapshot manifest未变，不升版。回退只放弃新合成树，不能把新Home交给旧App。
- 生产和Memory/Session冷入口显式同选indexed-v1；完整核验继续调用SDK公开verifier。agent-runtime仅登记records.sqlite及三个精确侧车。快照源在任何SQLite打开前拒WAL/header或sidecar异常；正常DB沿Storage原SQLite备份，再由SDK认证全封套。目标侧车只作为reset的不透明原件保存，不打开、不转换。storage.key和owner锁仍preserve，其他SDK kinds仍原布局。
- Memory恢复保持保存原件、最终发布、retain Memory、retain Session、verify、journal committed、clear原顺序。purge返回材料只取SDK的storageFiles，删除App按record后缀猜路径；仅授权材料可更新现journal的真实digest/size/mode。cleared必须是本次可写就绪后的事实，absence不等于成功。DB发生变化但缺材料回执时必须失败，不能猜摘要放行。独立遗忘清单、scope/actor/版本和来源屏障不变。
- Session前后inventory纳入DB和三个侧车，但不授予Session修改Memory的权利。普通失败须确认所有句柄关闭后才raw rollback；COMMIT未知不得靠同一失效句柄续办成功。关闭未确认保留journal、屏障与owner，不移动仍可能占用的材料。prepared/publishing仍原回滚，committed只校验并clear，不重放归档。

**已证实的两个前置。** MEM-40-I1：准确7918公开冷入口在Session-only读取时没有SQL prepare，但真实子进程崩溃留下Memory hot journal会在mount/fence阶段阻断它，导致App尚未保存原件就失败。正常或仅DB损坏无侧车时，同一Session事实均可读取且源字节不变。最小修正沿原冷只读装配把Memory挂载推迟到实际Memory访问，格式仍首次await前固定，Memory首访问仍严守fence；不能靠App省略format或把缺失事实当空。原脚本/JSON/日志`/private/tmp/memory-v0-indexed-session-cold-repro-20261105.*`保留。

MEM-40-I2：准确安装包的cold purge注入两次native关闭前EIO后报STORAGE_RECONCILE_REQUIRED，随后公开close却成功，原native句柄仍开着且可读；脚本最后已实际关闭它。此为已批准未知关闭合同的故障注入，自然native触发未证实。只由原Node资源主人保留未确认句柄，使close真正重试或失败，并闭合factory尚未返回handle时的归属；具体factory方案先在SDK原合同核准，不加连接全局表或持久恢复后台。原件`/private/tmp/memory-v0-indexed-cold-close-repro-20261105.*`。这两项后继在7918之外的新SDK隔离树本地实施，不能改写已批准27文件提交或冒称当前App已含修复；新提交/换包仍未获授权。

**验证和归属。** SDK前置先闭合；App只改原AgentHost装配/恢复适配、MemoryRestoreSdkPort必要材料/close注释、Storage ledger版本、Home registry/retain/Session inventory/journal/publish及其直接测试和原模块文档。具体allowlist见上述合同，统筹独占spec、API快照、资源最终登记；vendor五路径保持。最终源码冻结后协调单一构建槽，原runner点名相关文件，jobs1/browser1/retries0：新Home生产保存读取及重开、非空完整snapshot/restore、六个旧App启动/延迟入口拒开、旧恢复工具零改动拒绝、遗忘正式/候选/来源/Session后恢复不复活、未选内容保留、事务已知/未知失败、ledger失败、关闭失败、verify失败、publishing中断及committed收尾。各次均用新合成Home、零模型；原错误、原断言和时限保留。无Molis提交/push/CI/Full/规模或真实Home操作；Linux历史失败、匹配B1、实际性能/质量/token及本人验收继续分别未完成。

**显式备用的独立补丁已验证。** Sol实现冻结17个现有文件，无新模块/槽/存储；Astra Ultra独读最终差异与原日志，未见剩余阻塞。四个明确文件在分类许可、当前query grant和事件键修正后120项通过；最后仅修“恰耗尽固定读取额度仍误报end”，受影响recaller42项通过，其余三文件未变，重叠批次不相加。最终build、类型、API及相对准确715的原ratchet通过，原结构与文档检查沿有效结果。统筹独读关键源码、测试及独审报告`/private/tmp/memory-v0-fallback-review-20261105.md`。

统筹随后用最终构建实际pack并在新临时目录离线安装，全部822文件与包/构建一致，公开Runtime与NodeHost消费者退出0：缺vector显式备用、无配置及未知custom拒绝、custom先读后失败继续同一额度、旧reader迟到零I/O、扫描/候选上限2及未知usage均按合同；实际安装包的新命名类型消费者也通过。包大小1,405,962B，仅是验证候选，不冒称干净提交来源或App采用。原日志`/private/tmp/memory-v0-fallback-final-package-consumer-20261105.log`，类型日志同前缀`types`，安装原沙箱store拒绝及获准本机缓存访问后的成功日志均保留；证明`/private/tmp/memory-v0-fallback-package-consumer-20261105/proof.json`。这是零模型的真实磁盘工程验证，不是性能采样、节省token的产品证据或indexed组合验收；当前App仍只有7918，不含这份备用补丁。

**完整恢复的关闭交接。** 同一I2还经过原完整verifier：NodeStorageInspection构造中的首次索引扫描发生在外部reader赋值之前，验证后的finally也可能关闭未确认；两处都不得丢原资源。统一的NodeRecoveryCloseFailure由原Node资源主人提供，仍用STORAGE_RECONCILE_REQUIRED，只有非枚举close能力，不含路径、正文、密钥或原生句柄。factory装配、已返回cold handle和原公开verifier共用这一失败语义；初始化异常先清理，确认关闭就保留原错误，未确认才交出只收尾的能力。它不授予重开、清理业务记录或重放操作。

App只在现home-restore-contract增加本地窄守卫，核真实Error、精确SDK错误码和自有非枚举close；不新建公共异常框架或Error类。publisher各phase遇此失败均原样透传，不raw rollback、不clear、不剥掉能力；committed保留已提交事实。restore/recover最外层使用现recovery_required错误，附同形close闭包：原资源真正close成功后才release原StorageOwner；普通finally不得提前释放。一个局部Promise合并并发，失败仍可用同一App错误显式重试，成功后的重复close无第二次释放。close本身不回滚或清journal，后续显式recover沿原阶段处理；预检尚无journal的失败必须如实说明原操作未完成。最终验证需证明预检、publishing及committed各自的原件/字节和排他状态，不能只核异常形状。该三个控制面及直接关闭故障测试由Astra独占，普通接线23路径已冻结后交接；没有额外SDK提交或换包授权。

**物理故障用例的准确映射。** 旧file布局的rename-reconciled依赖逐条文件替换，不能照搬成SQLite成功证明。本片改为在真实native COMMIT返回后注入EIO，精确核故障命中；按已冻结indexed未知结果合同明确失败，在确认关闭后走原回滚，原件归还、已接受遗忘不复活、未选内容保留。它不缩短时限、接受任意reject或删除原恢复不变量；purge中断和ledger失败各保留原业务结果。普通Home23路径目前只过语法与diff检查，App行为验证仍待SDK前置/关闭控制面和最终组合，报告`/private/tmp/memory-v0-indexed-home-ordinary-20261105.md`。

**单一SDK候选的本地整合。** 原indexed27文件与fallback17文件共有5路径：SDK切片、Memory README、core/index、recall-candidates和API快照，净集合39路径。干净7918上的只读apply检查只有3处追加位置冲突，不代表运行语义已通过。统筹核准Sol High在新`/private/tmp/prologue-memory-v0-combined-20261105`从7918承接准确fallback补丁；保留两边合同、memoryRegistryScope与MemoryRecallAttempt出口，不改原来源。I1/I2须冻结后才接其准确增量，不能取在途半成品。最终按原工具一次生成API并构建，不手工拼快照当验收。

组合必须复验同一个RecallReader上的indexed observation与备用：已有页/候选、原游标及剩余额度不重领；真实refresh失败、撤权、版本/删除、pending或吞错不借备用通过；宽前缀不能被native collect重新开页，窄filter仍正常；最终canonical重读继续并计真实成本。测试观测实际Host observations.page/capture/refresh，不能用仅包装list/get得到的零值冒充indexed零I/O。用一条真实本机Context链核完整包装预算和同receiptId，再用最终实际包公开入口核正负控。只新增必要组合用例，不机械复制两个布局的全部已绿测试。新树无提交/换App包/Full/scale/付费，来源独立工程结果不自动成为组合通过。

**普通Node采用的同资源收尾。** 公开SDK有界反例进一步证明：普通读取在两次native关闭前注入失败后，Runtime.shutdown成功但原连接仍open/有事务，关闭调用没有增加；已有库初始化ready失败时Runtime尚未返回，原错误没有close而连接仍open。两次诊断均显式nativeClose收尾，零模型，原JSON`/private/tmp/memory-v0-indexed-runtime-close-repro-20261105.json`。纯SDK的exclusiveOwner合同要求进程全寿命持锁，Runtime.shutdown本来不销毁Host；当前App实际会在adapter关闭或初始化清理后归还owner，故不能用纯SDK前提代替App接入保证。App链仍是源码核查，尚未将它说成产品动态复现。

统筹核准最小补充：Node专用返回类型NodeHost增加closeStorage(): Promise<void>，只收尾该Host原Node存储资源；调用者先停止全部相关Runtime和App I/O，成功后才可提前归还原排他owner。它不改变通用Runtime.shutdown、Host IPC，不销毁所有外部服务，不证明恢复或核验成功。沿原closeIndexed、唯一未确认connection和NodeRecoveryCloseFailure重试；失败仍保留owner，不重开/重放，不加全局或持久机制。未首次mount就关闭的真实空状态也须封住后续mount，沿NodeStorageReader一个关闭标记即可，不重做普通文件I/O生命周期。App拿到host即把该收尾登记入原onFailureClose，早于createRuntime；正常链先原业务/Runtime停止，再await该close，初始化失败仍由原cleanup reverse与同一Promise处理。源码与直接负控先在新独立SDK树实施，冻结13文件来源保持；最后交单一组合候选，不恢复提交/换包授权。

**App原包装须保留新窄口。** 独审和统筹确认prologueEffects手工重建storage，原来没有转发可选mountMemory/observations，而Runtime实际使用effects.host。只传NodeHost格式选项不足以构成接线证明。本片仅在该原包装转发绑定原实例的两个可选方法；不spread内部对象、不另写缓存/授权/预算，原写wrapper、beforeEffect和写观察保留。生产测试须核实际records.sqlite、两kind旧文件缺席、真实observation调用及撤权/写观察；不能拿无数据库的成功close充当索引采用成功。

**备份stage的区别。** createHomeSnapshot使用同一SDK verifier时，连接只读本次私有stage副本，不持有源Home业务DB连接；原key只读为内存字节。该失败继续保持未发布、源Home不变、按原规则清stage并归还源owner，原错误必须保留同一close能力供调用方收尾。不为此扩写snapshot控制面或声称物理擦除；用一个有界负控核stage/源字节、owner及原只读连接真正关闭。若观察到源写或能力丢失，按反例另修，不能推定通过。


**备用回执的 App 接线短合同（2026-11-05）。** 复用现有 AgentMemoryRecallFact.retrievals 与 applyMemoryRecalled，补齐 SDK 已脱敏的 attempts / cost，避免 App 只留下最终 ready 而丢掉失败备用及实际成本。只新增现合同内的可选投影字段并按现命名风格映射，保存事件与重开仍走原 Session/Run 主人；不新增账本、执行策略或模型调用。未知 token/物理读取保持缺省或 unknown，complete=false 不改成成功，也不把检索 ready 当作已派发。最终使用仍只认原 memory-context 的 receipt/call 对应与实际派发状态；不得复制正文、裸路径或原生句柄。

本次源码允许改原 contracts/services/agent-host-memory.ts、agent-host 的 prologue-memory-stream.ts、必要模块说明和直接公共入口测试；共享 API 快照留给统筹最终生成。该后继 SDK 未采用之前只准备源码和语法检查，不以类型断言绕过当前7918，不替换 vendor，不运行已知缺依赖的 App 构建。待新的明确采用批准后，统一构建并验证真实本机 Provider 请求、Run 读取与 Session 重开，分别核正常、失败/unknown、备用链路、原 receipt 身份与未派发；脚本 Provider 只作工程证据。不增加 UI 或资源额度，不改变原验收。


**当前采用前置的冻结状态。** 原7918已本地提交、实际包采用；之后发现的冷恢复I1/I2保持独立13文件冻结，普通Node存储收尾另为6路径准确增量。统筹与独审已核原SDK83项及追加Node12项日志和真实差异，二者仅支持相应工程边界；最终组合包正在沿原build/API/打包检查收束。App普通接线与控制面源码均已准备，新增10路径控制增量和原23路径普通增量的重叠按实际源码合并，不将路径数相加为交付数量。App仍未构建或运行新增完整Home用例，不能据源码或SDK局部绿色称采用完成。准确交接为 `/private/tmp/memory-v0-indexed-home-control-report-20261105.md` 与 `/private/tmp/memory-v0-node-close-report-20261105.md`。

备用回执验证复用已公开 `PrologueMemoryOptions.policy` 注入点，在同一公共Node Adapter用例只切换keyword与显式vector不可用→keyword recipe，沿原授权、taxonomy和持久化；不新增产品设置。Molis产品默认仍是keyword。这样可直接核App回执的有序尝试与重开，不把SDK局部证据冒充App备用路径通过；当前测试源码仍待新包采用后执行。


### 后继 SDK 组合的本地交付提案（2026-11-05，已获准并本地采用；App验证中）

已批准的27文件索引SDK现在是干净本地提交 `7918e515d7f02c0a6a7d0e54588ac61d46e2819d`，当前隔离App已经采用。实际接入暴露的两个前置是：Memory损坏侧车会挡住独立Session恢复事实；原生关闭未确认时，普通退出/初始化失败缺少可靠收尾。后继在原主人补齐这些路径，同时合并已完成的显式备用召回及回执，不另开存储方案。

具体候选在 `/private/tmp/prologue-memory-v0-combined-20261105`，准确7918之上32路径，含一个新的真实indexed组合测试文件，其余沿原实现、文档与API；无新增模块/槽/数据库或#108代码。最终完整补丁及检查报告分别为 `/private/tmp/memory-v0-combined-final-20261105.patch` 和 `/private/tmp/memory-v0-combined-final-20261105.md`；独立交付评审写入 `/private/tmp/memory-v0-combined-final-review-20261105.md`，未完成该评审时不能以本段冒称无阻塞。

实际候选包已离线安装并从公开入口执行新建合成数据，索引读取与两类备用、旧reader迟到零I/O、固定扫描/候选额度、真实关闭失败同原连接重试及关闭后不可重开均有工程结果。统筹另行逐字节核全部824个包文件等于安装内容，822个dist及README等于最终构建，无不一致；包1,417,957B，SHA256 `a2fd5995448c5ae7036c0c77221add986746a9ed428e5174e0cacbd50d5e0542`。这不证明App完整Home恢复或性能收益，且dirty来源的候选包不能直接登记成干净vendor来源。

申请的操作仅为：独审结束无阻塞后，将上述准确32路径作一次SDK本地提交；从该干净提交重建并复核包，换入现有新的隔离App树 `/private/tmp/molis-memory-v0-indexed-adoption-20261105`，完成原Home接线与回执源码的整体构建、API同步和定向验证。优先覆盖indexed生产正控、Session与遗忘完整恢复、关闭失败/初始化/排他交接、旧App及旧recover零修改拒绝、备用Run回执和重开，再按原模块必需检查结算；保持单一机器槽和原runner jobs1/browser1/retries0。旧入口演练明确使用已独立构建的715来源App `/private/tmp/molis-memory-v0-main-refresh-20261105`，不得将缺历史产物导致的skip计为通过。

不提交Molis、不推送/合并/触发CI、不跑Full或新规模测量、不调用付费模型、不接真实Home、不迁移旧库，不提高资源或性能门。若最终包字节/源码在批准后发生实质变化，不拿本次冻结补丁的批准替它背书。回退为保留原7918包和工作树，只放弃本次合成数据；不让旧包打开新容器。整个V0仍须另外收口匹配性能与质量/总成本、历史Linux失败和最终产品/用户验收。


**本次授权已确认。** 用户于2026-11-05明确回复“允许这次本地提交与隔离采用”，仅覆盖上述冻结32路径SDK提交与此隔离App采用/定向验证。两份最终交付报告已经到齐，独审无新增阻塞，统筹已读实际源码、API、消费者及完整包比对；不再重复申请同一操作。执行时继续保留Molis提交、推送/CI、Full、规模测量、付费与真实Home的暂停边界。


**本地提交与采用事实。** SDK准确32路径已提交为 `2a49a9826ef442c743eab8fb44a7594a7bbf52aa`，tree `d8567cec7d27e2c23c1cccce7ab7ffae901a2d0f`，SDK树干净且未推送。干净重建包与获审候选完全一致；App只更新vendor四路径与lock一处同包integrity，离线frozen安装及原vendor来源门通过。统筹另行从App实际依赖入口核824文件与vendor包字节全相同，provenance指向干净2a49；完整旧7918来源保留。原日志中的registry metadata ECONNRESET警告保留，安装最终退出0。新App无提交；首轮整体build退出1，精确根因是手写事件投影类型缺少attempts/cost、以及私有Host类型随SDK返回值增加closeStorage而意外变窄。按原窄口修这两处类型，不透传关闭能力、不cast绕过、不改变运行时行为，修后续构建与原定向验证。原失败日志 `/private/tmp/memory-v0-combined-app-build-20261105.log` 保留。


**App首轮工程结果与保留失败。** 两处类型窄口修正后，固定Node24.14的agent-host定向tsc退出0；整体App构建在允许原Swift编译缓存访问后退出0（此前类型失败及缓存权限失败分别保留，均未算通过）。API原工具只新增更新既有agent-host快照；相对准确c595的原health通过，boundary为63包/3326源文件/errors=[]，资源门51项总7,435,589B，与此前有效组合相同，无新增额度。原日志分别为 `/private/tmp/memory-v0-combined-app-build-native-20261105.log`、`memory-v0-combined-app-api-20261105.log`、同前缀health/boundary/assets日志。

固定12相关文件沿原runner、jobs1/browser1/retries0及遇失败停止，第一 `home-restore-indexed-memory.test.ts` 11.1秒失败，剩余11个未跑；不得写成该批通过。原pool末128KB被Home字节deepEqual差异占满，缺测试名/stack，保留原日志 `/private/tmp/memory-v0-combined-app-targeted-20261105.log`。只对该单文件用同runner收完整TAP诊断，先判实际差异和调用链，不删bytes/inode/owner断言，不重复整批。仅在这一复杂恢复问题继续Astra Ultra，其余仍按原Sol High分工。没有Full、性能、付费或真实Home操作。


**首次 Home 失败已定位；按原合同修正预检顺序。** 完整原断言对象逐字节对照确认，三条失败仅新增普通 Memory/Knowledge 库的空 WAL 与 32 KiB SHM，已有业务文件、indexed DB/key/遗忘清单均未变化；这属于原 `backupSnapshotSqlite` 读取 WAL 库会产生技术侧车的既有行为。五个恢复阶段的关闭失败用例及不透明目标恢复已通过，仍不把整个文件或首批12文件算通过。原失败、完整TAP和精确差异保留在 `/private/tmp/memory-v0-indexed-home-diagnosis-20261105.md` 所列日志。

当前必须修正的是异常 indexed header 的拒绝时点：按已有“任何SQLite打开前”承诺，它须在整个 Home 的业务库 capture 前拒绝（获取唯一 owner 的技术锁不属于业务 capture），不能只在轮到 indexed DB 时拒绝。最小方案沿现 `SqliteSnapshotOptions` 声明源 `standalone` 要求；原 Storage 文件头检查以有界20字节和精确侧车元数据判定，不打开SQLite，原 inventory 在所有 store capture 之前调用。仅 agent-runtime 的 records.sqlite 声明该要求，原 backup 打开前再次检查当前源；普通库仍用原 backup 包含已提交 WAL，其他 validateFile 不重排，SDK仍认证最终私有副本。无需新模块、预检框架、SDK改动或换包。允许修改仅 Storage 的 snapshot-files.ts/snapshot-sqlite.ts、Host 的 home-snapshot-inventory.ts/home-store-snapshot.ts、原 home-restore-indexed-memory.test.ts 及对应README。

正常快照和私有副本 close 故障测试明确先经原公开 backup 端口准备两个普通 WAL 库的稳定技术材料，随后保留完整 bytes/mode/mtime/inode 断言；这两例只证明该初态下 indexed 接线和失败收尾不再改变源，不新增“所有普通WAL快照物理零写”的产品承诺。异常 header/精确侧车负控仍从未预热、普通侧车缺席的初态执行，并核拒绝后原全树和侧车缺席不变。禁止过滤所有侧车、删字节/inode断言、提高时限或把旧失败改称通过。实施由 Sol High 承担，Astra Ultra只独立窄审恢复拒绝边界；整体构建后先补原失败文件及直接快照回归，再继续未跑11文件。其余暂停边界不变。


**预检修复的实证与仍保留的两处测试初态失败。** 上述7路径增量经独立窄审无阻塞，整体构建退出0。原完整文件14项中12项通过：未预热的坏header/三精确侧车拒绝、实际backup前再次拒绝、opaque恢复及五个close故障阶段均过；正常快照和私有副本close的两条原全树断言仍因普通Memory/Knowledge的SHM mtime变化失败。日志 `/private/tmp/memory-v0-indexed-snapshot-preflight-test-20261105.log` 保留，不能写成整个文件已通过。仅预生成侧车不构成稳定初态，停止该办法，不反复预热、忽略mtime或恢复时间戳。

这两例改用明确的standalone普通库初态：在原before之前，使用已关闭的两个新合成普通库，经原公开backup生成包含全部数据、现版本/schema的standalone副本，再仅替换该合成库及其精确技术侧车并保留mode；indexed DB、key及其它材料不动。随后仍以原全树bytes/mode/mtime/inode、owner和原连接close断言判定，不更改验收结果。该准备只用于上述两例，不修改未预热拒绝负控，不接产品或真实Home，也不把测试初态制作当成获准的存量迁移。普通WAL已提交/未提交内容另由既有完整Home内容用例验证。实现只改该测试helper及说明，当前测试批结束后执行；只补验两条受影响用例，不重复未变的12项。

另一次3个既有snapshot回归在首个 `home-snapshot-content.test.ts` 失败，后2项未跑，日志 `/private/tmp/memory-v0-indexed-snapshot-existing-test-20261105.log`。原fixture经真实公开Adapter给plugin-builder子运行写入Memory，新格式产生records.sqlite，但现builder登记尚不认识该文件。保留此真实接线失败，先核全部SDKroot的原snapshot/restore/key合同，再沿现registry给出最小修复；不得删Builder测试、回落旧文件格式或据主root成功声称完整Home已可用。当前生产实现冻结，其余原未跑11项及4个直接owner/回执门按同一构建串行验证，源码/测试不在运行中修改。

**既有 Builder SDK 材料的登记补齐。** 窄查确认：当前Builder执行复用Home Runtime，不能称为这次新增第二Runtime；但原Home registry及完整SDK安全/内容回归一直支持 `plugin-builder/<project>/runs/<build>` 下的SDK材料，公开Adapter在该root写当前Memory会产生records.sqlite。完整Home承诺仍须覆盖它。此遗漏只在现 `home-store-snapshot.ts` 复用agent已经采用的SDK相对路径规则：精确DB standalone、源异常侧车拒绝、目标DB replace/精确侧车reset、原key/owner preserve；Builder仅在现有run路径匹配内调用，非SDK材料策略不变。各root仍由现SDK公开verifier使用各自原key认证，不新增root、Runtime、迁移或恢复平台。Memory的遗忘/Session保留仍仅处理原获授权root，不能把本次材料恢复扩成Builder业务删除权限。

本片允许Sol High修改上述registry文件、原indexed Home测试及对应README；原spec由统筹维护。新增实际非空Builder用例验证未预热源header/精确侧车拒绝、坏目标不透明保存与恢复、原key/owner inode、归档不变、公开重开及主root遗忘不串删。原完整Home内容与SDK回归继续保留，不改回旧布局或删负控；若其它旧fixture仅操作file布局，须以实际失败再核，不预先批改所有测试。与已批准的两例standalone初态修正串行合并，冻结后统一构建与相关定向验证。

**其余实际验证进展。** 同一2a49组合上，Session终止恢复8/8、Memory遗忘完整恢复14/14、项目/角色/来源遗忘恢复4/4已通过，覆盖崩溃、坏账本、COMMIT未知、补账/物理待处理与未选保留。第4个旧CLI文件4/5通过：旧recover三phase拒新schema2且原件/归档不变，旧Host/Web/MCP及三延迟入口拒新ledger2。最后一例期待旧版本“不认识forgetting文件”，准确715实际已认识它，并由ledger版本2/1门拒绝；该断言失败保留，不直接改正则或算整文件通过。须继续核old snapshot/restore/no-journal后续的真实源差异，区分版本门拒绝与物理零变更边界。原日志 `/private/tmp/memory-v0-indexed-app-followup-test-20261105.log`；该15文件批遇失败停止，余11文件未运行。


**当前组合的定向回归收束。** Builder 登记及两条测试初态修正后，整体构建、对准确 c595 的 health 和 boundary 均通过。只补验三条受影响父用例及四条 Builder 负控，共7项通过；此前未变的12项证据分别保留，不写成同轮完整文件通过。原快照 errors、inputs、content 三文件76项通过，包含普通 WAL 已提交内容保留、未提交内容不入备份。剩余 Home 合同11文件在原 runner、jobs1/browser1/retries0、同一构建下174/174通过，日志 `/private/tmp/memory-v0-indexed-home-contract-test-20261105.log`；均为定向验证，不是 Full。

另11文件中9文件71项通过，包括真实备用策略的最终 Context、同一回执与重开、当前授权、初始化、遗忘服务和恢复拒绝；2文件失败保留在 `/private/tmp/memory-v0-indexed-remaining-app-test-20261105.log`。`home-storage-host` 16/23：原顶层 getter 已因 Home 路径规范化的 options spread 提前执行，此时资源尚未分配，原用例没有到达晚期初始化故障。仅把测试故障移到实际 Alchemist 提供方登记的公开 ActionRegistryPort，原资源已创建；保留全部原因、关闭重试、排他、inode 和10秒等待断言，不修改产品或时限。`memory-owner-routing` 0/2：第一例缺少脚本 Provider 异常细节，只加有界观察后单例诊断；第二例在撤权后仍要求下一次模型回答，与当前 Context 的发送前授权检查冲突，先核真实逐项持久结果和拒绝点，不能将任意失败改认成功，也不据脚本正文结算完整跨主人验收。上述两处均由 Sol High 修改限定测试，统筹统一验证；旧版离线恢复仍是独立产品阻塞。

**晚期初始化关闭回归已修复。** 仅测试故障注入调整，生产不变。原文件23/23通过、零取消/跳过/重试，日志 `/private/tmp/memory-v0-home-storage-host-fixed-test-20261105.log`；原始失败保留。跨主人第一例单例诊断仍失败，已确认第6次脚本回调的 found 断言触发500，最后工具结果为453字节非JSON文本，具体来源继续核实，不放宽该断言。日志 `/private/tmp/memory-v0-owner-routing-single-diagnostic-test-20261105.log`。

### 旧版离线恢复拒回退的最小修订（2026-11-05，已批准，本地实施中）

**真实问题。** 准确旧715 CLI在两份独立新合成Home上均报告restored，并将ledger2换成ledger1；其中一份没有先运行旧snapshot。旧snapshot虽拒绝版本不符，却已生成Memory技术侧车。原新Home业务副本、旧归档、实际原件区和逐步完整差异都保留，见 `/private/tmp/memory-v0-old-cli-crossversion-diagnosis-report-20261105.md` 及同前缀JSON。旧启动版本门与journal2拒绝已经有通过证据，不能代替这条真实离线恢复边界，也不能只更改旧测试正则算通过。

**建议只调整同一个文件的现行物理路径。** 将 Storage 的唯一独立遗忘文件从 `memory-forgetting.json` 改登记为 `memory-forgetting-v2.json`。v2表示当前Home物理代；JSON仍严格format_version:1，内容、唯一写主人、原子持久化、固定选择和单调合并不变。只保留一个现行文件，不增加标记、数据库、第二份清单或恢复平台，不提供两处择一读取，不自动改名/转换旧Home或旧归档。准确生产补丁仅更改 `MEMORY_FORGETTING_HOME_STORE.path`，未应用，见 `/private/tmp/memory-v0-old-restore-barrier-proposal-20261105.patch`。当前registry、初始化、快照和恢复均沿该常量；必要同步只限对应物理路径测试与当前模块文档，不改历史证据。

**复用的旧边界。** 对已复现的新Home，旧snapshot在顶层inventory因未知名字拒绝，早于业务capture；旧restore因旧位置的独立事实缺失，在目标发布前拒绝；旧正常入口也在SDK初始化前拒绝。无journal的旧recover仍只能返回no_recovery，新journal2继续由原版本门拒绝。以上更名后的结果目前是源码推断，必须用准确旧构建实测，不预记成功。已核旧/新私有安装库账本的唯一生产owner均使用默认DELETE，插件业务库的WAL设置不作用于它；此前该账本WAL的担忧没有生产来源，不据此新增机制或审批。验收仍加入由真实安装入口形成的非空registry，保留逐步源不变检查，不靠预热掩盖副作用。

**为何不另建机制。** 当前公开SDK在缺少records.sqlite时，mount只检查、不创建；合法空容器初始化需要另一项SDK合同、实现和换包，不能用伪造记忆或删除不存在身份来触发建库。只升遗忘JSON版本无法阻止旧snapshot先打开普通WAL库。更名复用现有普通文件与旧版本的既有拒绝，不扩大写权或删除权。

**范围、回退和验收不降低。** 仅本地实现及新建合成Home验证；不动真实Home，不转换已保留的合成旧材料，不恢复提交/推送/CI/Full/付费或规模测量，不再换SDK。回退只保留本片补丁和测试材料、停止采用，不将新文件删掉/改回旧名来重新开放旧版。原2a49 SDK、ledger2和journal2不变。更名实质改变此前冻结的文件物理位置，须取得本次决定后实施；不把已批准32路径SDK提交授权扩到这里。

必须逐步证明旧snapshot/restore（含独立restore对照）拒绝，原Home/归档bytes、mode、mtime、inode、ledger2、无新journal/原件区保持；旧六启动/延迟入口与三journal phase继续拒绝。错误断言须针对实际精确分支：snapshot是unknown_data，旧restore预计是独立事实缺失的安全消息，旧CLI不输出的机器码不能伪造。新Home初始化、遗忘接受/重试、坏账本恢复、合并较新决定、主/Builder各root均须保持。旧名only不被新版采用；双名混放由原snapshot/restore inventory拒绝，正常启动只认当前唯一名、不回落旧名，不新增全Home扫描。此前旧名合成Home/归档保留但不能当作新物理代直接打开，既不迁移也不自动改名。原已忘不复活与未选保留不变。未通过则继续保留阻塞，不以fixture预热、宽正则、降低版本或删断言通过。


**本次文件路径调整已批准。** 用户明确选择“允许同一清单改名并隔离验证”。仅解除上述同一独立文件现行物理路径的冻结；原数据内容/格式/写主人/固定选择、SDK2a49、ledger2/journal2和所有验收不变。Sol High 负责唯一登记常量、现行模块说明及直接物理路径测试；统筹统一构建与串行定向验证，独立深审核旧版拒绝和恢复边界。已有旧名合成Home、归档和准确旧715构建保持原样；无自动改名、双读或转换。不因此恢复提交、推送、Full、换包、规模测量、付费或真实Home操作。


### 助理记忆操作回执纠正（2026-11-05，本地短合同）

**真实问题。** 当前跨主人回归已观察到：原工具返回结束后，界面把记忆候选显示成“已记下”，把未找到/不可用目标的 forget 返回显示成“已删除”。原工具只负责停用，且可能返回 forgotten:false；工具成功返回不等于该业务修改成功。撤权后下一次模型派发应继续由 MEMORY_SCOPE_DENIED 拒绝，不能为了补一段回复重新开放已撤权 Context。第一例另有独立脚本缺口：本人拒绝产生的输入提醒未由脚本确认，SDK把提醒附在工具结果后；补原公开 acknowledge-inputs，保留 Skill 查询及未保存断言，不改生产协议或解析门。

**最小范围与主人。** 复用现 AssistantActivity 的 verb/state/target 和失败 detail，在现 assistant-present 仅根据原有界工具回执呈现候选待认可、停用成功、未停用或结果未知；原 SDK 执行事件与业务写主人不改。现 assistant-process 的删除措辞按实际停用语义修正，并同步现英译；不新增公共字段、状态机、账本、业务结果或模型调用。不把未知/缺失结果猜成成功，不解析正文推断权限，不把可见失败说成没有任何已提交修改。允许 Sol High 修改这三份现生产文件及 memory-owner-routing、assistant-process-info.e2e 的直接验证；实际路径和独立审查结论在实施前核准，spec仍由统筹维护。

**验收与边界。** 从公开 AgentRunView 核原工具结果、持久 Goals 已提交/候选 pending/旧记忆未停用，并证明撤权后无额外模型请求；经本人恢复权限后沿原幂等请求继续，保留重开、两业务实际消费、跨项目/个人隔离与无同时生效副本断言。真实浏览器使用服务给出的非空 WorkView，显示三类逐项结果与明确停止原因；不得注入假结果 JSON 或把脚本规定回复当模型判断。保留原失败与时限，按最终构建串行运行相关定向用例，必要资源先复用并实测。不因此结算 MEM-41～44 的真实模型选路、Skill创作或完整本人验收，也不恢复提交/推送/Full/规模测量/付费/真实Home。


**更名片首轮验证（2026-11-06）。** 12路径准确增量已冻结，独审无阻塞；生产唯一变化为已批准的path常量，原JSON版本和存储主人未变。旧名材料未转换。与助理回执源码合并的一次整体构建通过，日志 `/private/tmp/memory-v0-barrier-receipts-build-20261106.log`。准确旧715构建的跨版本文件首轮8例6通过：六入口、三journal阶段、旧名only和双名拒绝的原件断言均过；两条带真实安装registry的旧snapshot/restore在fixture安装阶段被现有plugin.in_process_denied拒绝，尚未执行目标离线路径，不能据此关闭旧版覆盖阻塞。保留日志 `/private/tmp/memory-v0-old-restore-barrier-test-20261106.log`；仅按已有逐插件fixture装配补正确测试前置，生产信任门不改，后续只补这两例。

回执源码的独立窄审发现一个新重复英译键；已删除本片重复项并复用现MEMORY_EN，原三个停用词同步保留。原Runtime事件、roundDiagnostics和权限/模型派发未改。测试仍在准备，尚未把生产源码或独审作为产品实操通过；后续构建必须覆盖这一实际词典修正。


**当前新物理代的恢复验证（2026-11-06）。** 同一已构建后端、当前v2清单下，9份直接受路径影响的文件108/108通过（jobs1/browser1/retries0）：Memory遗忘完整恢复14、项目遗忘4、Session终止8、indexed主/Builder恢复完整文件19、零模型evaluation工具10、独立事实12、项目并发遗忘6、初始化18、遗忘Service17。日志 `/private/tmp/memory-v0-forgetting-current-lifecycle-test-20261106.log`，退出0；不把它称为全量或性能测试。此前原indexed文件的分轮证据现在有这次完整19项结果，但不能覆盖未跑的产品动线或旧版离线阻塞。

两条旧CLI补验仍在fixture安装前置被plugin.home_scope_unavailable拒绝，日志 `/private/tmp/memory-v0-old-restore-barrier-selected-test-20261106.log`保留。逐对象in-process许可与Manifest自声明Home作用域是不同边界；停止逐关猜参数，完整核现有已通过Host安装fixture、作用域与真实数据库owner链后再修测试前置。生产两道信任门均不修改，不把这次失败说成旧restore已经拒绝。


**旧版离线覆盖反例已在限定版本收口（2026-11-06）。** 核清完整安装/作用域/数据库owner链后，fixture仅沿Host明确许可的installed定义去掉Manifest自授Home的声明；没有改生产信任、假设host trust、改静态启动名单或伪造registry。真实unsigned fixture仍通过原Runtime install/start与数据库端口建立非空安装registry，实际旧715随后在snapshot/restore发布前拒绝。两条受影响用例2/2通过，日志 `/private/tmp/memory-v0-old-restore-barrier-selected-final-test-20261106.log`；分别覆盖先snapshot再restore及独立restore无预热，逐步源/归档bytes、mode、mtime、inode、ledger2、无journal/新原件区均保持，旧no-journal recover仍no_recovery。另六例继承首轮有效结果，不写成一次最终8/8。两次fixture前置失败仍保留；本结论只针对准确715及本次代表性新合成Home，不扩称任意旧SDK直接访问已受支持。

**助理回执首轮定向验证（2026-11-06）。** 最终词典修正后整体构建与workspace构建通过；对准确c595的health通过，并以私有index/object目录纳入未跟踪的owner-routing测试，未改实际Git index。6文件批次4文件通过（assistant-tool-words、client-script-undeclared、assistant-memory、i18n），2文件失败，原日志 `/private/tmp/memory-v0-receipts-targeted-test-20261106.log` 保留。owner-routing两例都在测试前置将异步catalog结果直接交给URL而失败，未进入目标链；浏览器原用例通过，新用例在明细展开时点击被裁切父级覆盖，不能把DOM内已有文本算作可见或可操作。只修正测试前置await与核实自然高度展开后的真实可见条件，保留pointer命中、原时限、原业务断言；若持续裁切仍须失败，不改共享点击器或产品样式。后续仅补这两个受影响文件。资源检查仍失败：workbench.js从1,102,518增至1,102,608字节（+90B），尚未登记增长；最新boundary尚待运行。上述均不是Full、性能或用户验收。

**撤权调用计数的实际诊断与测试范围纠正。** 两文件补验原日志 `/private/tmp/memory-v0-receipts-two-fixture-test-20261106.log` 保留：owner补await后因测试在活Host旁另开catalog而触发storage.owner.busy，改为既有fixture提供实际Provider观察，不另开存储owner；浏览器已实际点击展开并留下可见截图，但总请求23不等于撤权时5。随后只跑该新浏览器例、增加有界用途观察，日志 `/private/tmp/memory-v0-receipts-request-diagnostic-20261106.log` 实测13请求：5主任务，撤权后8个严格knowledge.organize请求，未带旧Memory正文、身份或引用；不把此次分类倒写为前次23/5的结论。

根与独立评审核现consumerAccess及Knowledge的ownerContext/catalog/当前来源/writer链：关闭assistant的Memory使用权限不关闭独立资料整理；原短合同“撤权后无额外模型请求”限定为这轮Memory消费者及其携带的材料，不新增停止全Home模型的承诺。测试保留全部实际请求计数，只允许完整登记Knowledge协议且无被撤Memory独有正文、两个身份、任何Memory recall包装/引用的请求；总数差必须恰等于逐项通过的允许数，其它用途、未知和解析失败均为零。不能只验前64条诊断。RULE已合法保存到Goals，不能只凭同文判断来自被撤Memory，继续记录来源边界。原精确MEMORY_SCOPE_DENIED、false回执、三主人持久结果、恢复授权、重新审批与幂等断言均保留，不改生产权限或验收门。

**候选文案的等价复用。** 完成态复用现有“建议记住（等你认可）”及英译，原target不再塞状态文字，删除只为翻译target而加的浏览器分支；未知、停用真假、原始事件不变。最终构建通过，原Swift缓存沙箱失败日志仍保留。served实测省回81B，workbench.js为1,102,527B，仍比前上限多9B；另外50项实测不变，共51项7,435,598B。此处尚未放行增长，不以源码净减182B当作产物省额。新测试和最后静态/资源收束继续。

**资源与回执后续实证。** 该9B经独立必要性评审、统筹按用户充分授权及现行小于10KB的一次性评审规则单独登记；准确c595基数1,075,120→1,102,527，原27,398B与本片9B分别可追溯，零额外余量。资源门与对c595的health通过；原额度边界单例通过，超过1B、其它资源及用尽后的再次增长仍拒绝。`memory-v0-receipts-final-targeted-20261106.log`中3文件通过，两个旅程仍失败，不能结算完成：跨actor的Coding调用实际为同文去重（created:false/replayed:false），原测试误当原操作重放；改正后单例又在错误project目录申请Home scope memory.list授权失败，下一步沿现Coding生产recall验真实Context，不增授权。候选按钮实际调用被MEMORY_NOT_ACCEPTED拒绝，独立诊断确认App把本人接受已有候选与自动形成混用，见下方短合同。此前所有失败日志仍保留。

### 本人接受已有候选的来源用途修正（2026-11-06，本地短合同）

**已发生的问题与既定语义。** 本人原始输入已经真实保存，工具据此产生待审候选，之后该Run因撤销Memory读取权限失败；本人确认候选仍被SourcePort当作自动学习拒绝。即使恢复读取权限，failed phase仍拒绝。SDK只执行App的check=false，没有原件损坏证据。§9.4要求自动学习只收完成来源；B2又明确关闭自动形成不关闭原合法人工保存/接受。本片按后一既定本人决定语义修正用途混用，不扩大自动形成，不改SDK、持久布局或原件身份。

**最小合同与硬边界。** 只复用可信caller的 `person===true && purpose==="management" && source_use===undefined`，用于现Service.accept→已存canonical候选→SDK决定中的来源复核；这个谓词本身不授予接受权。实际Assistant本人桥仍是consumer assistant，不为匹配测试改成ui；自动learn/offer强制learning，带原件的工具保存/propose强制explicit，不能进入此分支。人工来源许可仍要求当前目标及原来源项目enabled、alive、actor/项目/安装/Session主人、非归档且非恢复中、本人作者、精确原件ref/version/text/首次时间、原Work仍在、无撤回/遗忘、当前取消控制及最终复核；不再套自动form/learn_from_work或自动consumer开关。候选状态、版本/CAS、期限、范围及SDK写入门原样保持。

只对 `readOriginalInput` 核验的初始person原件，人工分支新增允许其实际accepted_run为failed；completed不变，running及补充输入状态集合不扩展。cancelled、stopped、需对账、撤回、缺身份或归档继续拒绝；两次phase检查和最后权限复核共用相同规则。learning及explicit工具保留原全部形成许可、来源consumer及phase要求；派生继续不能洗白失败学习来源。当前Assistant“重试”只是填回文字，新发送是新原件，不假装它是同canonical原件的Runtime直接重试。

**范围、验收与责任。** Sol High仅改 `apps/local-host/src/memory/memory-sources.ts` 及既有 `tests/memory-source-owner.test.ts`，模块README与本spec由统筹同步；不新增enum、公共DTO、数据库、缓存、迁移或Runtime。测试走公开真实Node/SQLite及原SourcePort：先产生合法候选，再让来源Run实际失败，关闭自动形成/来源consumer后本人可接受并重开核正式结果；非本人/learning/explicit仍拒，同一原件取消、enabled关闭、撤回、归档、安装失效及来源遗忘不借人工分支开放，保留原来源并发负控。复用已失败的两个跨主人/真实浏览器旅程，验证原candidate身份、本人操作、后续使用、原Goals请求重放与无双生效，而不以脚本文本代替实际持久与Context。先完成最小修复及独立权限审，再统一构建和定向验证；不跑Full、规模测量、付费，不提交或换包，不操作真实Home。

### 项目长期说明回执的现有管理入口（2026-11-06，本地短合同）

**当前缺口与范围。** §1.3 已要求工具回执提供查看、修改和删除入口。当前 Goals guidance.add/update 成功写入，却没有声明 result_view；现 Assistant 结果卡遇到没有链接的动作不会留下管理卡。若后续 Memory 撤权导致该轮失败，用户只能看到过程文字，不能靠模型补答取得入口。原浏览器直接导航到项目说明页只证明该页存在，未证明从本次回执可到达。补齐这条已有产品链，不新增精确单条深链、导航系统或 Skill 作者能力，也不以此结算完整 MEM-41～44。

**复用与主人。** Goals 的动作声明拥有成功结果展示，沿现 ActionResultView 的固定同源地址 `/projects/{project_id}/settings/guidance` 和原输出的 `/entry/content` 生成有界结果；平台原解析器编码 project_id、限制路径，原 Assistant 结果卡持久化并渲染链接，现设置页拥有查看、编辑和停用。新增与更新分别使用准确、不依赖模型猜测的短回执；同文去重不说成新增，停用不说成删除。输入输出 schema、动作版本、审批、actor＋原幂等键、业务写入及当前权限不变；失败/拒绝不制造成功卡。无需增加模块、公开 DTO、数据库或客户端分支。

**修改与验证。** Sol High 只修改 Goals 的现动作声明及必要同包小帮助入口、既有 guidance 动作测试、现 Assistant 浏览器用例与 Goals README 的必要说明；公共合同、SDK、模型规则、资源门及 spec 不归子任务写入。真实服务的最终 Work 卡必须持有当前项目链接；保留无模型续答的失败轮，真实点击本次结果卡进入已有管理页，读出原内容并打开编辑器。保留所有现候选/停用/撤权/原请求重试/重开及隔离断言；不以 Page.navigate 替代该入口验收。根在源码冻结后统一必要构建，跑 Goals README 必跑文件及受影响旅程，静态/资源按原门核验。只在新合成 Home 和 loopback Provider 验证，无付费；不提交、推送、Full、换包或真实 Home 操作。

**当前来源修复的首轮实证。** 生产只有严格本人来源分支的最小变更，独立权限窄审无阻塞；整体构建和 boundary 通过。原 runner 的完整 source-owner 文件为 13 项中 12 项通过，日志 `/private/tmp/memory-v0-person-source-contract-test-20261106.log` 保留。真实 failed 初始原件、关闭自动形成/consumer 后本人接受、当前安装末次拒绝且正式列表为空、重开后候选/正式身份及原来源一致均实际通过。新增 failed 补充输入负控未到达目标状态（公开读取尚非 run），不能据已写断言或静态评审说该动态边界已通过；现仅追加有界排队/派发/终态观察并单例诊断，原拒绝断言和时限不变。项目说明回执仅复用现 result_view，源码冻结后的必要构建继续，尚不记页面路径通过。

### 本次接入的限定验收收束（2026-11-06）

| 实际结果 | 原始证据与边界 |
| --- | --- |
| 人工候选来源修正 | `memory-v0-person-source-contract-test-20261106.log` 完整13项先12过1失败；真实failed初始原件接受、安装末次拒绝零正式写入、两scope开关与重开身份/来源保持均已过。唯一补充负控误用了Host工具词汇read-file，实际Provider名是read。诊断证明它已carry后因未读重新排队；只改fixture工具名并新增真实read completed断言后，`memory-v0-two-final-paths-test-20261106.log`中的选定1项通过，原件可用、同failed Run已read补充拒绝均实际证明。不写成最终同轮13/13。 |
| 两业务与原请求闭环 | `memory-v0-person-source-app-journeys-20261106.log`中 memory-learning 29、assistant-memory 18、memory-actions 15、owner-routing 2，四文件64项通过；保留实际Provider Context、canonical版本回执、Goals写主人/原Work重放、重开与跨范围隔离。该批浏览器失败另外结算。 |
| Goals 声明与现有语义 | `memory-v0-guidance-module-test-20261106.log`：Goals README要求的26个定向文件全部通过；仅成功展示元数据改变，动作schema/version/审批/业务输入输出/原幂等不改。原构建日志 `memory-v0-guidance-receipt-build-20261106.log`退出0。 |
| 指定页面完整路径 | `memory-v0-final-visible-management-test-20261106.log`选定新旅程1/1通过、无重试或跳过。真实待认可/未停用回执、撤权后禁止该Memory消费者继续派发、本人认可、恢复后原Work和新审批、原业务重放、实际停用、Memory入口、原失败轮Goals结果卡、项目说明、本人最小化助理及无遮挡原文/编辑器均已观察。实际Provider共27请求，撤权窗口只允许18个经完整协议识别且无被撤Memory材料的独立Knowledge请求，未知/禁止/泄漏请求均0；不据总数伪称全Home零模型。原VUX用例沿上一轮有效通过证据，不因只补新例重复结算。 |
| 页面观察 | 根实际查看最终 `/private/var/folders/j2/q_ctx69x57b2md26b1jclklh0000gn/T/molis-memory-receipt-browser-LNIlLO/guidance-from-failed-round-result.png`，原说明和编辑框清楚显示。此前浮层遮挡截图保留且不算最终可见证明；真实增加了一次现有“最小化助理”点击，没有改变产品自动关闭语义。 |
| 门禁与资源 | 最终源码/测试收束后，准确c595的 `memory-v0-final-local-health-20261106.log`、`memory-v0-final-guidance-boundary-20261106.log`、`memory-v0-final-guidance-assets-20261106.log`均退出0。健康检查沿私有index/object纳入未跟踪owner-routing，真实index仍无暂存正文；未伪造clean preflight。Goals展示和来源修复未再增加资源；51项served资源中原workbench 9B一次性登记与其它50项原值保持，所有门槛不变。 |

浏览器失败按实际原因保留：整页DOMContentLoaded等待不适用于现SPA设置；嵌入时guidance-document本身是panel，不能查询它不存在的同名子孙；截图发现助理仍遮挡后补真实最小化。最后对textarea圆角外2px点的误判，以现场8px圆角、8px 12px padding和实际命中证明；五点改到内容区内缩，仍保留正尺寸、全视口、style、五点自身命中和原编辑断言。原日志 `memory-v0-person-source-app-journeys-20261106.log`、`memory-v0-two-final-paths-test-20261106.log`、`memory-v0-visible-management-entry-test-20261106.log`、`memory-v0-editor-visibility-observation-test-20261106.log`及旧截图均未删除。没有改共享click/navigate、提高时限或取消断言来过关；临时几何观察代码已移除，最终截图在断言通过后才记录。

以上仍不是V0完成：新索引组合尚无获准的规模测量；原B1答卷/同口径规模原件缺失，真实质量、最终注入token、全生命周期成本、历史Linux问答卡根因、完整最终App及本人验收未结。§10.3后续跨入口工作没有被本片重新排期或整体宣布完成；Skill作者正常路径尚不存在，明确不可用只证明MEM-43失败分支。当前树318条本地改动，未暂存/提交/推送；SDK仍干净2a49且没有再次换包。下一步若需本地交付及固定一次180读，仍先冻结完整补丁并提出具体授权，不把此前已使用的例外扩用。

### 当前索引组合的本地交付与一次规模结果（2026-11-06）

**本次批准已执行，性能仍未达标。** 用户明确批准已审完整318路径的一次Molis本地提交，以及原预检全部通过后的固定180次读取。统筹确认实际补丁逐字等于批准对象、路径集合一致、暂存区无他人内容、没有有效Git hook后，仅按显式清单提交为 `abdb74a9d647f545f187ab5903be77a2e3599017`，父提交仍为准确c595。没有amend、第二次提交、推送、CI、Full或SDK更换。正式采集前后工作树及真实index干净；本节是采集后的文档增量，不冒称已在被测提交中。

**原预检与准备失败均保留。** 首次tsx在执行预检逻辑前因本机IPC的EPERM退出；在允许本机IPC的环境执行同一原命令后，源码和SDK通过，但原预检如实报 `ready=false`：仅test-kit的dist与构建记录不一致。沿现 `pnpm workspace:build` 及机器build槽补匹配构建，实际1/63包重建，其余62不变；没有修改源码、记录算法或门槛。随后原JSON的ready、三个dependencies、build.checked、空stale、installedSdk.matches及空provenanceProblems均真实通过，才开始采集。原件分别为 `/private/tmp/memory-v0-local-delivery-preflight-20261106.stderr.log`、`memory-v0-local-delivery-preflight-native-20261106.json`、`memory-v0-local-delivery-build-match-20261106.log`、`memory-v0-local-delivery-preflight-ready-20261106.json`（均在`/private/tmp/`）。

**固定批次完整结束。** Node24.14.0/pnpm11.9.0、Darwin arm64、原build/browser双槽独占，使用新合成TMPDIR，原CLI只执行一次；9个Home实际造数3330条，18个arm共180个sample，seed/arm/sample/list失败均0，模型调用0。约123.4秒总执行时间包含造数、开关与关闭，不是读取延迟。B0的90读均off、零list；B2的90读均ok、每次选入8条，两次list分别合计返回9/76/752条，底层扫描量仍unknown。原工具按既有生命周期清理本批合成Home；没有操作真实Home。报告为 `/private/tmp/memory-v0-local-delivery-scale-20261106/b2-scale-v1.json`，同目录保留run.log、run-start.json、run-end.json及交接说明；采集结束后两机器槽已释放。

| 条数 | B2首读中位数ms / 原记录上限 | B2暖读中位数ms / 原记录上限 | B2暖读经验P95 ms / 原记录上限 | 数值比较 |
| --- | ---: | ---: | ---: | --- |
| 10 | 3.712 / 6.264 | 3.221 / 5.227 | 3.787 / 5.303 | 三项均低于记录上限，不能补齐缺失的B1原件 |
| 100 | 16.247 / 15.304 | 14.848 / 5.794 | 16.457 / 6.168 | 三项均超限 |
| 1000 | 157.512 / 79.721 | 159.404 / 10.660 | 173.934 / 14.330 | 三项均超限 |

原上限仍取已保存Git `83421bf71719035ccc6f13439d60dfedac08f500` 的本spec同Node24.14记录，不使用该提交中Node24.19的baseline JSON替代。1000条三个独立副本的暖读中位数分别157.538、160.887、156.994 ms，不能用平均数掩盖其中一个，也不能把3个副本的经验P95说成人群稳定界。本次比此前2de38b17＋SDK715的270.487 ms观测低约41.1%，但两组合间还有App读取、授权和恢复等变化；这不是纯索引收益证明或严格B1非劣结论。

**后续边界。** 本次只测MemoryService显式召回，不是SDK task召回、最终Context延迟、真实模型质量或全生命周期token。MEM-38仍未验收，旧B1原答卷/同口径原件、Linux问答卡根因和最终用户验收继续未结。本批已经消耗本次唯一测量授权，不追加、不重跑、不以新数值改门；下一步先核实际调用链和需要的最小观测，不能根据总耗时猜瓶颈或恢复已停止的旧实验。源代码保持本次提交，当前仅同步测量记录。

统筹已从180条原样本复核唯一回执、9个(size,replica)、交替臂顺序、每臂index0～9及全部运行错误字段，并重算12组总体统计；独立Sol High评审另重算18份副本统计，均与原JSON一致。单独预检与报告内嵌预检逐字段相等。零模型结论由此次不提供model端口、未进入source setup或formation的实际入口支持；报告modelCalls字段本身不是独立全网络流量观测。此核查没有再运行recall、造数或采集。

**测后只读调用链核查。** 当前App的Node Host明确装配indexed-v1，显式list实际接到SDK的captureList→page→refreshObservation→indexed.capture，底层是kind游标分页和固定身份SQL IN批量抓取。稳定路径没有固定绕回逐条get；只有版本改变后的限定重试才单条读取，缺observations的旧路径没有被本App选用。因此当前证据不支持“索引未接通”这一解释。代码能确定的剩余工作包括：两个scope各自发现同kind的页并筛选/解码本scope；读取前后的当前授权、版本及生命周期复核；App全候选处理以及选中/遗漏项的同步回执写入。稳定字节已有复用，不能静态断言必然重复解密，也不能删除当前性、遗忘屏障或遗漏回执来省时。原报告没有Host/SQL计数及各阶段耗时，尚不能判断哪类主导159 ms；后续如需诊断，应围绕同一次显式读取的这些现有阶段补最小有界观察，不先造新框架或改布局。本次核查只读，无额外调用或源码修改。

### V0 最终收束（2026-11-06，用户批准新推进方案）

**目标与范围不变。** 完成 §9.1 的 P0-A＋P0-B，按 §9.2 和 §10 分别记录工程、产品实操、用户验收。既有分类、纠错、来源隔离、当前历史/撤销/恢复/导入导出和遗忘防复活全部保留；不恢复已取消的旧库转换，不增加团队记忆、通用矩阵编辑器、高级反思或 SDK 历史搬迁。§10.3 跨入口动线沿用原期次和已经接入的主人/权限/回执语义，不在收束中静默增删完成条件。

| 收束责任 | 当前输入与允许工作 | 关闭条件与依赖 |
| --- | --- | --- |
| 性能负责人（Sol / High） | 固定 abdb74a9＋2a49a982，独立树和新合成 Home；最多12次显式读取诊断，修复前后各1次首读＋5次暖读，总预算不因失败重置；无修复先仅用前6次。阶段计时不得重复相加，profile开销不冒充正式时延。原正式180次工具不改、不重跑 | 先定位成本，再做有证据且合同不变的最小修复与定向验证；原授权、当前性、字节完整性、遗忘屏障、预算和选中/遗漏回执保留。MEM-38 仍待正式原门验证，诊断本身不关闭它 |
| 效果验收负责人（Sol / High） | 原16序列及独立标签、旧源码/SDK、现候选；准备新 B0/B1/B2 成对批次，明确旧原件缺失、Atlas/Prism 的项目说明归属差异、逐 call 最终 Context 和成本归属；零付费准备 | 冻结并评审协议差异、调用/重试/token边界及原件持久保存，再申请实际采集；新结果不冒充找回旧基线。保持MEM-36～38；同新SDK旧配方仅在需纯策略归因时补，不新增无条件第四臂前置 |
| Linux 回归负责人（Sol / High） | 原 AC-22、AC-27-5 及精确失败日志；核对现有 Linux 环境，按同一基线/候选定向执行，不改变断言、超时或重试 | 精确复现并定位实际调用阶段；正常、失败、清理错误分开保留。macOS通过不能关闭Linux失败；本机仿真仅作诊断，不冒充原生CI性能证据。不得启动Full求根因 |
| 统筹：主干合同与共同文件 | 本次拉取 main c7b658428、SDK main ccafbb74；Molis基线后38提交，35路径重叠，11个文本冲突已在独立c7副本处理。动作统一第1版/身份改名与Memory新增形状、双方恢复语义和具体资源批准均保留；本轮320路径本地候选已通过明确工程门 | 公共快照由现行工具生成，不手工拼哈希。资源按新基数重测并只保留具体已批准增量，不能挪用额度。后续性能/效果修复集中进入同一候选，不分散开新PR；本轮通过不代表采用后或最终验收 |
| 最终交付与本人验收 | SDK私库本地完整检查和独审；App采用最终来源后构建、必需门禁、正式效果/性能、最终App非空完整动线 | 按依赖申请仍暂停的提交/采用/推送/CI Full/合并与付费步骤，集中执行；SDK先交付、App后交付。MEM-39由最终交付物实操及本人试用关闭；所有P0未满足前不宣布V0完成 |

**并行约束。** 统筹＋三执行位；实现不用Terra。常规实现、明确回归和评测准备使用 gpt-6.1-sol / High；复杂并发/恢复/权限、跨仓合同冲突、根因难明或关键独审才单独使用 gpt-6-astra / Ultra。工具可在新子代理设置模型和effort；没有主会话动态切换接口，不声称已切换。一个事实/共同文件只有一个写主人，本spec由统筹维护。构建及全部测试使用原机器槽并串行，性能诊断期间不启动Docker或并发扫描构建输入；明确测试文件与 `--jobs 1`，不运行空文件清单。

**第一轮交付与停止条件。** 第一轮交付真实耗时分解、Linux可复现阶段或明确环境缺口、可审查三臂评测协议。根因未明不堆优化补丁；同一失败不无变化重试。超出当前合同/布局/付费或验收的决定准备具体结果后集中提请，不把普通本地排障逐步转成用户审批。本轮允许本地必要文档和实现，仍不提交、推送、合并、Full、付费、换包或操作真实Home。

**首轮实际结果。** 12/12诊断已执行并停止，源码SDK/正式规模工具未改。1000条暖5次诊断中位中，backend.list约107.294ms，占总155.846ms约三分之二；同次回执循环重复编译SELECT/UPSERT的最小修复后，账本阶段21.584→15.571ms、总时147.444ms。两臂同seed、同固定时间；12个回执均核自建真实库，逐条选取和遗漏相同，每个752行（8 returned＋744 omitted）。CPU profiler和包装存在开销，后臂新增Docker/mysql背景，因此不将总时差作严格性能收益；原159.404ms对10.660ms的正式失败保留。前臂遗忘计数混入计时后的500条核验，不能拿2756次当recall纯计数；后臂计时窗口快照为2256次，嵌套时间不另相加。新补丁仅同次recordUses内复用SQL Statement，不缓存授权/遗忘事实，不减回执；Storage两文件定向和README十五文件均通过，统筹核过diff、日志、逐样本及全量752行结果。原件及补丁在 `/private/tmp/memory-v0-closeout-perf-20261106/`，仅诊断证据，不关闭MEM-38。

**当前主干边界核清。** N41初始版本检查目前是实际重建窗口的预检，尚未接成生产CI/合并前调用；当前规范明确窗口前继续原兼容标记门，U1升级链另排。因而本轮保留N41代码和正反例、Memory账本2、restore journal2及顶层forgetting-v2，不为通过初始化预检降版、改名躲扫描或新增旧库转换。真实维护窗口仍未执行；这与本地工程整合分别记账。动作的@1与持久化版本是两类合同，按现行main分别保留。

**效果准备尚未就绪。** 原16序列不删，三臂新批次提案已准备（16×2×3×4＝384事件，拟最多320实际网络尝试含重试）；它不是已批准付费额度。Atlas/Prism当前项目说明归属、同一call/HTTP关联与三臂来源调度尚需具体修订，旧原件和原时钟补丁精确路径未找回。一次本轮preflight在错误默认Node25.9下被pnpm查询失败中止，不计ready；八个离线报表/身份测试仅支持该运行时下的局部结论。已定位且核验Node24.14可执行，后续统一显式使用；不因这些准备声称真实质量、成本或MEM-39通过。

**本轮主干整合工程结果。** 准确c7候选的独立离线冻结安装、正常整体构建、生成API/Action、51项资源门、14个合同文件266项，加历史页面3项及原旧CLI两路径2项均通过；后两组没有把未选择用例算作跳过后通过。SDK仍为干净2a49来源，已安装824文件与归档逐字一致。资源只有coding.js由c7的290,006增至296,505B（原批准6,499B）、workbench.js由1,078,718增至1,106,125B（原批准27,407B），其余49项与c7相同。boundary通过；health首轮只因本spec缺少独立状态行而失败，补准确状态行后同门复验通过，原失败保留。320路径候选未提交、普通暂存内容为空；86个新增文件按显式清单intent-to-add，仅让现行扫描看见原候选文件。Linux冻结版之后仅README现行动作版本说明与本spec变化，执行源码相同。不把这些结果写成Full、最终App或用户验收。

**Linux本轮有界结果。** 在Ubuntu24.04.5 amd64仿真、Node24.14、Chrome for Testing155.0.8059.39中，准确c7与同一冻结320路径候选分别独立安装、编译，原AC-27-5及AC-22各一轮均通过（四次，零重试/跳过）。保留原断言、240s/180s期限及当前CDP工具，没有为本轮加入产品修复。原桌面字段拒绝、改45分钟后实际提交、问卷选择到本机模型与卡片消失路径已有截图及行为证据；390截图仅卡片下部，不能算完整窄屏验收。该环境与原生GitHub runner仍有仿真、资源和Chrome分发差异，原callFunctionOn/releaseObject超时的具体根因仍UNKNOWN；停止追加本地轮次，不用求红或更多绿替代最终原生CI证据。自建运行容器已停止并保留文件层，既有MySQL未动。

**SDK纯配方复用的边界。** 独立树仅修改access.ts、原memory-access.live.test.ts与SDK短合同。相同同步checkMany批次中按完整kind/classification复用成功、深冻结的解析结果；未知/失败、身份、每条授权、当前性、Session、到期与异步等待前后检查均保持，无跨批/跨调用缓存。原四文件103项通过；独审指出新增例原为文件Host后，仅将该例补成真实indexed混合3条读取并逐维改变kind/scene/extra，重跑相关25项及类型检查通过。生产补丁与独审版逐字一致，独立Astra审查无阻塞。尚未本地提交、换App包或再次测时，不据此宣称解决性能；原12次诊断预算已用完，暂不运行新的180次规模。

**原件已持久保存。** 前轮正式180读、本轮12读分段、SDK补丁与独审、主干工程候选/原失败、Linux日志与截图分别保存在 `~/Documents/Molis-Evaluations/memory-v0/2026-11-06-closeout/` 的formal-180、diagnostic-12、sdk-read-local、integration-local、linux-current子目录。每份均从实际原件复制后逐字读回；只保存合成测试材料，无真实Home、密钥或上传。该目录是不可覆写的本批原件存档，当前状态仍只在本spec维护；存档不补回缺失B1原件或提高验收结论。

**已证实重复计算的集中收束（本地实施短合同）。** 关键独审指出纯分类配方补丁只覆盖SDK热点的一部分，不能因它已通过正确性就先假定性能可关账。当前同次观察仍反复线性找身份，checkMany已拥有的规范快照又被JSON复制；App的isForgotten也每条重新编译同一marker查询。沿现有写主人集中消除这些已定位的重复计算，再作一次采用提案，不逐小补丁换包/规模测试。

SDK仅沿现memory/registry/Node reader内部落点：保留stableStringify原规范化和拒绝行为，仅对私有已拥有快照复用递归冻结；观察的局部索引只替代当次includes/find/indexOf查找，保持首条匹配、重复身份、顺序和全envelope字节相等验证。由SDK现短合同列明具体路径和直接回归，不增加公共接口、持久缓存或新模块。App仅改现 `packages/storage/src/adapters/memory-ledger-retention.ts`，在原DB owner生命周期内惰性复用同一SELECT的Statement；每条accepted.read、当前性和实际SQL查询保持，关闭/恢复拒绝语义不变，并沿原账本/遗忘直接用例验证。根spec由统筹写入，Sol High负责实现，最终组合再独审；旧三文件已审快照与本轮新增diff分别保留，不能把旧结果冒充新组合通过。

不实施“批次共享遗忘判断”：若要减少2256次遗忘read，须先定义可携带的当前性证明及事务提交前复核，属于Port和失败合同变化；当前没有这项授权。原逐项授权、异步等待后重核、完整字节、选中/遗漏回执、布局、时限和性能门均不变。本片不追加App recall、180次测量、模型请求、提交或换包；只对受影响真实行为作必要定向验证。

**集中消重已冻结并独审。** SDK组合补丁为8个既有文件，`/private/tmp/memory-v0-closeout-perf-20261106/sdk-read-combined.patch`；App本轮仅retention和原forgetting-facts测试两文件增量。SDK实际四文件96项通过，App原runner两文件15项通过，相关编译与SDK公共API检查通过；旧状态的42项policy和15项recall不计作新版重跑数。Astra独审逐一核自有快照、Host完整字节/owner合同、first-match及同DB Statement，没有发现阻塞；未新增测试或采样，不能由此宣布性能通过。

保留本轮执行失败：SDK外层pnpm尝试自动安装被noTTY拒绝后，使用该package原脚本的精确tsc命令完成构建，未改依赖。App首次原runner因sandbox回环拒绝未进入测试；不合适的直接node替代使合成fixture落在 `/var/...` 非canonical路径，被既有文件身份门拒绝，原runner会将TMPDIR规范到 `/private/var/...`，随后原命令通过。替代命令当时未捕获继承环境；已核业务存储调用均显式传新合成Home，但没有全进程I/O证明，不能写成完整隔离实测。没有去检查或清理真实Home，也不把这次路径解释用于关闭此前真实Home事故；后续统一原runner与canonical TMPDIR。

### 本地采用与一次测量（2026-11-06已获批，执行中）

**可审查对象。** SDK为上述已冻结8文件组合，基点2a49；App为本轮c7隔离整合候选，保留前轮用户批准实现、本轮两处SQL编译复用，以及仅保存实际请求意图的6文件评测工具增量。评测源身份worker没有采用，新三臂协议、样本标签、时钟重建和付费执行均不夹进这次采集。最终完整App补丁与必要工程结果由本轮交接冻结；若有实质新行为，不沿此对象暗中提交。

用户已明确选择“允许这次集中本地交付与一次测量”，批准下列有界本地窗口，解除对应暂停，其余暂停保持：

1. SDK仅按8文件显式清单作一次本地提交。固定24.14/11.9，从该干净来源正常构建打包，核实际文件与公共入口，保留旧2a49包和来源；不推送、不合并上游或采用整个#108。
2. 在现有Molis隔离树采用该包，按实际产物更新vendor来源/校验及同包lock integrity，离线冻结安装。完成实际安装包一致性、必要App读取/授权/遗忘/恢复定向及原构建/门禁；不运行Full、不操作真实Home，不借换包改权限或布局。失败就修本地具体问题并保留失败，不能把dirty来源写成clean或跳过验收。
3. 上述通过且差异仍在本提案范围后，将完整Molis候选作一次本地提交以满足原测量的干净来源预检；不推送、不触发CI、不重开PR或合并。
4. 原preflight实际通过后，仅执行原固定180次读取一次，0模型/0付费、新合成Home、同Node/时钟/样本/规模/断言/门槛。原件直接进入新的持久批次目录，保留失败和not-run，不启用profiler或更改正式方法；本轮12次诊断不重跑。若性能仍失败，停止追加正式采集，按现有数据收窄下一项问题，不能自动再跑一轮或提高门槛。

这次仅证明新组合实际是否变快；缺失的B1原始答卷和同口径原件仍缺，不能直接结算完整MEM-38。真实模型质量/成本、Linux最终原生CI、最终App非空旅程与本人MEM-39另按原合同关闭。上述批准仅覆盖本次SDK一次本地提交、隔离App采用及验证、App一次本地提交和原预检后的唯一180读，不是恢复推送/Full/付费或后续重复采集。

**执行前来源核对。** 两份工作区完整diff分别与获批SDK8文件及App326路径补丁逐字一致，暂存内容为空、没有额外未跟踪文件。SDK临时源码副本的.git仍指向原工作树元数据，不能直接在那里提交；改在独立Git检出应用同一8文件补丁并提交，保留原工作树、原branch/index及2a49来源。此为提交隔离方式修正，不改变批准源码或存储/恢复合同。主干仍固定本次c7，避免在这次有界采用中额外并入新变化；必要采用文档由本节记录。

**本地工具收尾结果。** 本轮实际采用根CLI、model/sequence replay、新network observation及原件中断测试/fixture共6文件，只在请求派出前保存意图，原参数、任务、标签、模型和预算不变。真实回环的落盘失败、SIGKILL、取消后2个不同意图仅1次fetch及并发预算等7项通过；采用文件与该被测源码逐字相同。唯一候选随后正常增量构建、原4文件24项、boundary、准确c7的health和51资源保持均通过；不机械重跑已有效的7项或Statement15项。现完整候选326路径，89个显式intent-to-add，内容暂存为空；此前Linux冻结后新增的执行差异恰是Statement2＋工具6路径，未把旧Linux绿算为重跑了这些差异。无新SDK采用或新规模采集。

**效果验收仍需的方法决定。** 已批准的同钟修正从冻结旧Git重建为独立补丁并通过应用/语法检查，不称找回旧原件，也不冒称旧SDK两TTL路径已重新实操。仅做身份检查的worker与测试未采用，不能充当真实三臂执行器。原320次三臂提案尚需旧runner的B1-only选择（128＋当前B0/B2的192次上限）及同等请求保存；不擅自追加第四个旧B0或费用。共同用户结果判题、B2当前主人归属独验及代表性Coding背景补样分别准备，原16条/旧标签未改；这些方法修订与真实采集仍待确定，不因工具已绿宣布MEM-36～39完成。HTTP与SDK call无法可靠关联的字段继续unknown，但不因此否定实际HTTP包装token、Provider总账与独立任务结果可各自计量。

**本次获批SDK提交与App采用结果（提交前）。** SDK新独立检出的准确HEAD为6785a84b、父2a49、tree b1c3a9e1；8路径完整diff与获批补丁逐字相等，提交后与构建打包后均clean，原工作树/index/branch未改变。新包1,418,384B、SHA256 `a1a3433d52b62fe05519b8348a47d643b39739f670e5ba26cbad646f01f5cc2c`；824文件无增删，仅6个dist文件变化，manifest逐字不变，构建文件与包逐字一致，公开入口齐备。相同本地提交的增量git bundle已verify并保留2a49基点依赖，不推送也不把本地提交记成上游main。

App真正采用增量仅lock、同名tgz及sha/provenance、vendor README五路径；原包及完整来源链保留。offline/frozen安装和整体原构建通过；统筹另从实际tgz与实际依赖目录独立逐字核824文件及SHA。原runner使用canonical TMPDIR、每文件新合成Home、jobs1/browser1/retries0，management-page-authority、prologue-memory-current-authority、memory-forgetting-service、home-restore-indexed-memory共47项全部通过；原边界/准确c7健康/51资源门均通过，7,453,650B与采用前每项相同，不新增额度。默认offline store缺包及sandbox写store失败原日志保留，随后原冻结安装成功，未改依赖策略/断言/时限。交接与原件位于 `/private/tmp/memory-v0-approved-delivery-20261106/`；本段只记录采用工程结果，不把未执行的180读、真实质量或本人验收算作通过。

### 6785 SDK／9a12 App 的唯一实际180读结果（2026-11-06）

**本地交付已经执行，性能仍失败。** 按用户本次明确授权，SDK仅8文件一次本地提交6785；App仅326路径一次本地提交9a12，tree `56dec03688c2dd6767beaf05f6a72d95cc93ac42`，父准确c7，新本地分支 `codex/memory-v0-closeout-application-20261106`。两次提交均核完整diff等于冻结对象、显式清单、无活动hook及提交后clean，没有amend/第二次提交/推送。两个增量git bundle均verify，以保留各自2a49/c7基点的可恢复来源。

**预检与启动失败没有隐藏。** 提交后原构建核验发现仅test-kit的dist与record不匹配。直接核查证明boundary末尾tsc更新了mtime而未刷新workspace record；正常原 `pnpm workspace:build` 只重建1/63包，44个产物字节与之前完全相同，随后63包匹配，未手写record或再跑47例。第一次只读环境快照遇到进程名的非UTF-8字节，保留失败文件，仅对观察文本作替换解码，不采argv/env或更改数值。

原preflight随后真实通过，但第一次启动器误将合成TMPDIR放进长持久目录，tsx创建113字节IPC路径时listen EINVAL，在派出用户脚本前退出。完整日志、原nonce/started标记、前后预检及0业务Home现场保留；不能把它算作180例失败或一次已完成测量。统筹核调用顺序后，仅把采样子进程TMPDIR改为新建短canonical `/private/tmp/mv0-s180-u4ujk7w0`（IPC上界54B）；同一nonce下新增独占续办标记、完整日志和前后预检，原目录/标记/失败不覆盖、不删除。原driver、双机器槽、源码、样本和统计均不变；这才是本批首次且唯一实际采样，不额外重测业务。

**实采与独核。** 原scale入口在Node24.14.0/pnpm11.9.0、Darwin arm64执行，9个新合成Home、实际3330条seed、18个交替B0/B2 arm、每臂1首读＋9暖读，共180读及180唯一回执。replica、arm、sample、底层list错误均0，B0零list、B2每读返回8条且2次list；原工具按既有生命周期清理合成Home。未提供模型端口，不进入形成回放，0模型/0付费。App在采集前后clean，前/后/内嵌原preflight与最初通过对象逐字段相同，SDK和App提交准确一致。统筹从180条原样本独立重算6组首读/暖读中位数与经验P95、核3330造数及唯一回执；与报告完全相符，没有追加调用。

| 条数 | B2首读中位数ms / 原记录上限 | B2暖读中位数ms / 原记录上限 | B2暖读经验P95 ms / 原记录上限 | 原门数值比较 |
| --- | ---: | ---: | ---: | --- |
| 10 | 3.252 / 6.264 | 3.155 / 5.227 | 3.775 / 5.303 | 三项低于记录上限 |
| 100 | 12.396 / 15.304 | 11.272 / 5.794 | 12.263 / 6.168 | 首读低于上限；两项暖读失败 |
| 1000 | 109.717 / 79.721 | 107.193 / 10.660 | 112.527 / 14.330 | 三项失败 |

上限仍取Git83421中同Node24.14的原spec记录，没有重设；缺失的B1原始答卷/同口径原件仍缺，10条数值达线不能关闭完整MEM-38。1000暖读从上批abdb＋2a49的159.404降至本批9a12＋6785的107.193ms，约32.75%；两组合还包含主干及App SQL变化，不能归因成单一SDK收益。CPU/进程和MySQL只作启动前后观察，负载约2.315/3.286/3.619至2.050/2.962/3.461、MySQL均healthy，不证明期间始终空闲。没有profiler或新分段数据，不能把旧104ms backend占比直接套到本批；2256次逐项遗忘检查未被此次实现削减是代码事实，不是本批阶段计时。

正式原件与完整交接已直接保存在 `~/Documents/Molis-Evaluations/memory-v0/2026-11-06-combined-read/`，包括首次启动失败、同nonce续办、实际报告、全部原预检与前后环境。当前只证明这个新组合的显式MemoryService读取成本；不是最终任务Context、真实质量/token成本、原生Linux CI或本人体验。停止追加采集，MEM-38及完整V0保持未通过。下一步只按现有数据收窄剩余读取/当前性成本；若改变Port、当前性、布局或冻结方法，另按真实合同提出，不删除授权、遗忘或遗漏回执来过门。本节是测后文档同步，保持未提交，不消耗第二次本地提交。


### 同步读取批次安全合同（2026-11-06，用户批准本地实现）

用户结果：只修App遗忘/偏好重复读取、SDK授权快照重建、Host逐条正文核验三项热点；基点App9a12、SDK6785。1000条仍交相同8条返回、744条遗漏及752条持久回执，原性能门、权限、版本、取消、遗忘与恢复保证不变。不承诺本片性能达标。复杂度审查：沿现Memory/Storage/Registry/Host主人，不新建库、全局缓存或后台任务，不改布局、scope查询、页尺寸或策略，不做跨调用正文缓存和长驻SQLite连接。

- App：初次范围过滤、最后一次等待后的交付复核、回执事务各自从Storage原read取得当前不可变事实；同一无await、无外部callback同步阶段内共享事实，逐条身份仍检查。阶段末、COMMIT前再次由原owner检查事实未变化；关闭、替换/链接/损坏、恢复屏障或未知结果仍拒绝/回滚。原marker、回执强度和CAS不省略。偏好按完整actor/scope/project键仅在同阶段共享，逐条分类/适用性不省略。优先复用原read；不能让Memory直接碰文件/SQL，不可把开头快照跨await沿用。
- SDK：仅本次list内按真实canonical对象/版本共享只读target；对象或版本改变必须重建。不缓存授权结果、拒绝、Session或时间。三轮动态许可、初次许可后持久重读、最多两轮变化恢复、最终全集许可仍保持原次序。已独占快照避免重复排序序列化；真实协议指纹/分类键/持久格式的stableStringify不变。外部authority副本不得改写SDK内部或最终检查快照，深层隔离必须验证；写和候选路径不顺带优化。
- Host：扩展现StorageObservation的可选窄口，同步、有界地读取已签发身份集合；未实现的Host仍走原严格单条路径。Node Host批首/批末检查root/owner/DB/sidecar，逐项地址、完整当前封套字节关系、AEAD、缺失/损坏拒绝不变。批次无await、无调用方callback；新观察/外部回调/等待后重新验证。任一条或尾检失败不交部分正文，已解出的临时字节清零；成功字节由Registry原finally清零。单条readSecure语义不变，不用全局开关或mtime/version代替完整字节；不宣称跨进程全时原子性。

写主人不变：App Memory管筛选/排序，Storage管遗忘接受和回执事务；SDK Memory管canonical/授权，Host管真实文件/加密。跨域经现公开入口/窄Port。硬检查不可配置；Host可替换并可选批读，App和用户不新增开关。

允许App路径：horizontal/memory现役读取/遗忘/范围，packages/storage的ledger/retention及对应README、原测试。允许SDK路径：memory/core/access、memory-read及必要record快照辅助，host/core/storage-contract、host/plugin/node-storage-reader、runtime/core/registry-store和实际Port包装层，相关模块README/短合同/API快照及原测试。先同步模块合同再改行为，其它必要路径须说明直接调用关系，不做无关重构。App与SDK快照可独立实现，Host与Registry配套集成；同树构建/测试由统筹串行安排。

验收保留既有断言，补真实风险：await期间遗忘/撤权/分类改变/归档/过期/取消，批中owner释放或文件/sidecar变化，同版本完整正文篡改、跨scope、authority副本突变、末次许可拒绝、回执冲突与事务回滚。真实Node/SQLite、新合成Home、canonical TMPDIR、原机器槽和单worker；检查持久化和后续行为，不只看调用计数。

用户本次授权合同、本地实现、定向验证和少量诊断；不恢复提交、推送、CI/Full、付费、真实Home或正式180读。原App vendor固定6785。联合诊断可在一次性隔离测试副本临时装配本地SDK构建，明确dirty候选来源，不改主候选vendor/lock/provenance，不冒充干净正式换包。正确性通过后最多6次1000条局部召回，同原分布、零模型；先确认重复工作消除及阶段成本。不达线停止追加采样；局部达线也不能替代原正式性能、真实质量/token和用户验收。

#### 本次本地结果（2026-11-06）

三项修复已在上述隔离树落地；未提交。SDK在原6785上增加可选同步正文批读、list内canonical授权数据复用；App在原9a12上按同步阶段共享事实/偏好并做尾检，回执事务失败阻止外层提交。没有改变格式、策略、选择、权限或性能门。App测试进程仅通过临时公开exports解析装配本地SDK dist；裸导入、createRequire所得公开入口和对应绝对入口已核实指向同一Runtime。原vendor、lock和provenance不变，不是正式换包或干净安装验收。

原样保留失败与诊断依据：首版SDK将context的null-prototype子对象直接交给同步authority，导致实际会话读取被App严格比较拒绝；同用例旧SDK通过。现按原形状一次归一并深冻结，保留App严格比较，新增真实Session/facts与异步外部副本突变回归。原两处历史数据夹具未声明indexed格式，现沿公共store和真实owner补齐格式、Host关闭；unknown事实仍未知。整理删除测试冻结同一时间却假定先创建者保留，旧SDK也复现；现明确一秒先后并增加survivor身份断言，原遗忘/历史/重启断言不变。Swift缓存写权限与loopback环境失败均保留日志，用同一原命令完成，不放宽超时或断言。

工程证据：Memory/Storage README要求与本片直接故障回归共37文件，按各文件最新有效结果379/379；首批35/37的失败日志保留，只重跑修正的两文件。SDK真实Host/Registry/Access/Indexed storage/Recall五文件按最新相关结果123/123；构建、类型、公共API快照、质量ratchet、文档链接与App依赖边界通过。App结构门沿现AGENTS更新两项既有MemoryService实测size，并由独审确认openMemoryLedger的171行单写主人事务装配适用现cohesive-unit登记；没有改门脚本或阈值。51项页面资源共7,453,650字节，原资源门通过，无新增额度。独立Astra Ultra最终源码审查未发现剩余阻塞，不代替上述实测。

固定执行3次1000条局部召回，使用原合成种子的全新副本、原固定逻辑时钟，未追加采样。两次暖读均带与前次相同的分段计时和100μs CPU采样，因此只比较诊断效果，不计算正式p50/p95：

| 同一诊断口径 | 修复前 | 修复后 |
|---|---:|---:|
| 两次暖读总时间 | 138.468 / 130.564 ms | 48.128 / 45.636 ms |
| 每次遗忘事实read | 2256 | 8 |
| 每次偏好读取 | 756 | 10 |
| 每次Host fence | 834 | 92 |
| 每次被计时的文件系统调用 | 22,563 | 891 |
| SDK Backend两scope读取 | 83.950 / 81.954 ms | 42.090 / 39.935 ms |
| 全部回执事务 | 16.883 / 16.538 ms | 3.290 / 3.303 ms |

三次均与前次逐项比较返回身份、版本、分数及遗漏身份/理由；仍为8 returned、744 omitted。关闭owner后只读核实际SQLite，每次752条回执的身份、版本、状态完全一致。诊断模型调用0、付费0。第一次诊断启动缺少原tsx解析器，在导入阶段失败、实际召回0次；保留日志和未打开副本，补原解析器后才执行上述3次，不隐去启动失败。

结论：重复检查明显减少；**原10.660ms门未获通过，V0性能仍未验收**，不把带探针的46–48ms当正式成绩，也不再自动跑180次。剩余成本主要在SDK Backend（本次约40–42ms）：两scope仍分别扫描全部1000条元数据，仍恢复752条完整canonical正文，并执行15次读取事务和12批动态许可。已有采样中外部authority独立副本、索引封套解码、canonical恢复为主要剩余CPU项；应针对这条链路另定最小后继方案，不能继续削弱授权、字节校验或回执，也不扩大本片。真实质量/token、正式性能、最终App路径及用户验收仍待完成。

最终公开面检查另发现基点6785已导出、名称快照尚未登记的4个既有类型（MemoryReadFallback、MemoryRecallAttempt、NodeHost、NodeRecoveryCloseFailure）；核对HEAD公开入口未被本片修改后只同步原快照，没有增加生产导出或改断言。真实Context召回15项与现役结构14项通过；公开面4项同步后通过，原失败日志保留。

本轮原件保存在`/private/tmp/memory-v0-batch-20261106/`；局部结果为`diagnostic-run/result.json`、`receipt-verification.json`、`warm.cpuprofile`。这些是临时工程原件，不是新增状态台账；本节为当前结果记录。
### 暖读组合收束合同（2026-11-07，用户批准本地实现）

用户在完整只读成本审查后以“好的，冲”批准：SDK 将成功校验结果从一次观察链延长到同一活 Host 密钥保管期内的完整字节一致复用；App 仅解除授权装配和账本批处理两处冻结。仍不提交、推送、跑 Full/CI/180或任何追加性能测量，不正式换 SDK、不付费、不操作真实 Home。其余 App 实现冻结，原性能/质量/token/用户验收全部保留未完成。

复杂度审查：沿原 Memory/Storage 单一主人及 SDK 公开入口，不引入新库、schema、异步回执、摘要回执或跨事务缓存。交付合成一个本地补丁；工程正确性不代表性能达标。SDK 安全合同由其现 memory-strategy 短合同拥有；本节只记录 App 接入与事务责任。

- **WARM-APP-01 授权输入。** 现生产 memoryRuntimePolicy 显式声明接受 SDK MemoryAuthority 的 readInput: "frozen"；agent-host 只转发这一公开选项。仅普通 owned read/manage-read 省输入复制，默认调用方和其他动作保持原独立副本。授权、最终 current、普通 prototype、版本、Session、遗忘及角色/项目隔离保持；策略异常不重试或降级。
- **WARM-APP-02 完整记账。** recordUses 仍在原 BEGIN IMMEDIATE/COMMIT 主人内，改为有界集合读取与多行写入。逐项判断全部输入身份的当前遗忘决定/marker，逐项按原输入顺序处理同一(memory_id,receipt_id)的重复项、执行身份/版本冲突和状态单调性。不得因预取漏掉同步阶段内重入的遗忘：写后及提交边界核当前事实/marker，变化拒绝并整批回滚。批内回执重入使预取失效，整事务拒绝；只在当前事务记录重叠阶段，不跨事务缓存结果。原嵌套 receiptFailure 保持，外层不能吞错提交。每条实际回执正文、身份、版本、返回/遗漏状态均不缩减。
- **WARM-APP-03 验收。** 真实新合成 SQLite 验全 752 身份及 8 returned/744 omitted、跨块/重复身份/冲突/原操作重试、事实和 marker 在同步 SQL 阶段改变、嵌套吞错后的原子回滚；物理查询次数可由集合覆盖替代，但逐身份安全与持久结果不可减少。授权测试覆盖默认 mutable 与显式 frozen、深层突变、撤权和会话严格比较。测试不读取真实 Home，统一 canonical TMPDIR/原 runner，单构建、单 worker，无额外计时。

允许路径：horizontal/agent-host 的 Memory authority 桥、apps/local-host/src/memory/memory-runtime-policy.ts、packages/storage 的 memory-ledger/retention、对应 README/spec 和原相关测试。页面资源、业务筛选/排序/预算、界面、vendor/lock/provenance及其他源码不改。SDK 联合验证仅在临时解析装配本地构建，标明 dirty 候选，不冒充正式采用。库与权限硬规则不可配；现 App 明确选择只读输入，SQL 分块仅适配引擎绑定上限，没有终端用户新选项。

本轮本地结果（2026-11-07）：App 构建、边界检查和相对 c7b6584287cd8d7eca30f2760d1a0cbf5662af58 的原 health 门通过；51 项页面资源仍为 7,453,650 B，没有新增资源额度。原 openMemoryLedger 同一事务职责增加到 205 行，逐项更新既有 cohesive-unit 登记并经独立审查；无全局阈值或脚本放宽。账本/遗忘事实 2 文件 34/34 通过，含真实 752 身份与 8 returned/744 omitted、后块失败回滚、同步重入与双连接交错。

最终 SDK 通过 12 文件 247/247、构建/类型/公开面/现役结构/质量门与干净离线消费者验证。App 联合回归最初发现同字节并发读取重建 Held 引发误冲突，原 upkeep 屏障超时；SDK 现保留完全等价的 canonical，并固定每次查询实际送出的 Held/proof，避免另一读者重新认证后的证明替换干扰当前读。原 App upkeep 测试本轮一字未改，最终 26/26；8 个其余受影响文件在最终 SDK 构建上重验 89/89。连同账本，11 个 App 文件最新定向结果 149/149，没有跳过、提高超时或新增重试。初次构建的 Swift 缓存沙箱失败、SDK 本机回环 EPERM 和离线安装空缓存失败均保留；按原构建/测试/安装修正执行环境后通过，不计作产品缺陷已被测试工具修复。

实现和独立审查已收束为一个本地组合补丁。每次仍读取完整存储字节、重新核权限/遗忘/当前性，回执逐项完整；SDK 页数/授权轮次与跨 await 连接限制未改。App 本轮仅解除的授权装配与账本范围有增量，vendor/lock/provenance 未改。联合测试用临时公开入口解析指向本地 SDK 构建，尚未正式换包；本轮没有性能采集，原 10.660ms 门槛、质量/token、完整 App 与用户验收仍未完成。原件在 `/private/tmp/memory-v0-warm-read-20261107/`，本节是结果记录，临时文件不另建任务队列。仍未提交、推送、触发 CI/Full/180、付费或操作真实 Home。

## 14. P2-01：语义形成与同义判断（P2 首个具体方案，2026-11-13，未实施）

### 14.1 目标、授权与依赖

用户在本会话同意先把改进方案写入现有 spec，随后明确将其归为 P2 的首个具体方案，并重新审视影响判断质量的问题；暂不改代码。本节尚未实施、排期或取得工程/产品/用户验收，不是追加给 V0 收口 PR 的完成门，也不把此前失败或豁免改写成通过。实施时先核对 #2020 的最终合入基点、SDK 与未关闭事项，沿本 spec 接续，不复制另一份需求或进度表。

用户结果：正常交流时不必说“记住”或重复同一句话；模型能识别值得以后使用的内容，保留适用条件，把不同说法关联到同一条记忆；临时要求不永久覆盖长期偏好，明确纠正能影响后续任务，用户仍可看来源、改正、停用、撤销与遗忘。

交付目标是新形成策略在现有助理与 Coding 可信来源入口、正式持久化和下一次任务中闭环。只改提示词、结构化输出返回成功、替身模型回归通过或单次示例成功，都不算目标完成。插件使用相同公开合同和当前身份/分类限制；不新增某个插件的宿主私路。

### 14.2 改动范围、非目标与复杂度

| 取舍 | 范围与理由 |
| --- | --- |
| 当前必须 | 去掉内容关键词作为后台学习的前置门；提炼摘要与原始证据分离；提供有角色/时间/范围的必要语境和相关旧记忆；模型判断新旧关系；调整来源判定、候选去重与自动批准语义；验证条件、有效期、当前要求和反馈不被误解。复用现有写入、回执、历史/撤销和管理入口。仅改提示词会被原有整句/次数/候选检查挡回，也不能弥补材料缺失。 |
| 可以延后 | P1 的 SDK 历史主人切换与导出 v2；P2 后续的全库去重、长期衰减/巩固和通用语义召回。若规模或漏召回证据证明某项是本节闭环所必需，则先补最小缺口再交付，不放宽本节验收。 |
| 本次不引入 | 第二个记忆服务/账本、第二份正式正文、独立 Agent 反思循环、多模型投票、默认置信度分数审批、预装向量库或知识图谱；现有形成、候选、授权、队列和持久化已覆盖这些职责。 |

本次只处理按现行内容归属进入 Memory 的条目。项目长期说明归平台项目服务（44-2），方法仍归 Skill，业务事实仍向原插件读取；沿 §1.3 的现有路由提出建议，不能因模型认为“值得记”就在 Memory 复制其权威正文。MEM-43、MEM-44 的跨主人完整工具动线不被本节顺带标为完成。

实现可能涉及的现有主人：Memory 产品策略与来源投影（`horizontal/memory`）、Host 学习触发/提炼与已登记的提示词（`apps/local-host/src/memory`）、Agent Host 的公开 Memory 适配（`horizontal/agent-host`）及必要合同、现有测试和说明。源消息、业务事实和正式条目的主人不变。先核当前 SDK 是否可表达新判断；确需扩展时只补稳定窄合同，经 Agent Host 接入，不能绕过 SDK 在 App 另造写路。用户随后授权提交、推送本次文档并开 PR；代码修改、跨仓实现、SDK 换包、模型费用、真实 Home 操作、合并与发布仍不在本次范围内。

### 14.3 与原承诺的逐项差异

下表只定义本节实施后的目标语义；实施前当前程序仍按旧规则运行。§6.2、§9.2、§9.4 的早期规则、MEM-12/MEM-20/MEM-30/MEM-31/MEM-38 的 V0 证据仍按当时版本理解，不回溯改判。

| 原约束或行为 | 本节新增/替换的目标 | 保留的边界 |
| --- | --- | --- |
| 没有“喜欢、以后”等信号则不调用提炼模型；MEM-31 的“无信号零调用” | 以有无新的合格原始输入决定是否调度；有内容时由模型判断是否值得记，允许零候选。内容是否有价值不能再由词表预先否定。 | 关闭学习、没有新原件、重复处理同一批、当前来源/权限失效时零新提炼；取消、期限和预算仍受控。 |
| 提炼改写不能获得完整原句所对应的明确表达依据 | 区分“本人明确表达的内容经模型忠实整理”和“模型从行为推断”；正文允许概括，依据保留来源/版本与可核对原文。 | 摘要不能冒充逐字引文；`source=said` 的字面原话语义不改，语义摘要沿 `source=auto`/本人接受路径，不因来源真实就宣称含义必然正确。 |
| 偏好/约定须两份整句一致的独立原始输入才可自动保存 | 自动记忆已开启时，一次清楚、稳定的本人偏好/约定可经新策略保存；多次同义表达可补充依据，不要求原句重复。 | 模型推断、含糊内容、未解决冲突仍待认可；fact/experience 不扩大自动批准范围；用户关闭自动或选择先认可时仍须本人决定。 |
| 新旧关联依赖同文比较；模型的同义指示只作线索 | 模型在原始语境、范围与当前版本上判定同义、补充、纠正或冲突；文字相同不再是语义关联的必要条件。 | 原操作幂等身份、独立事件计数、owner/namespace/场景隔离仍由代码控制；相似度不决定授权。 |
| 无关任务的形成可在模型调用前跳过，并承诺旧组合的总成本门 | 新组合可能为“最终无候选”付一次判断成本，完整计入新对照；任务自动召回的 skip 与后台形成资格分开。 | V0 已冻结成本/性能结果不重写；本节不预先承诺更省 token，也不授权提高现有预算。预算是否足够及新组合通过界限在正式测量前冻结。 |

这不是放开“模型自称用户已同意”。程序只消费本次由可信 Host 发起、绑定原始来源与目标版本的提炼/比较结果；普通 Agent 工具输入、外部材料或导入数据不能伪造一份模型判断来取得批准。新判断的 provenance、策略/提示词版本和操作关联复用现有记录，具体字段在合同片冻结。

### 14.4 形成、比较和写入流程

1. **调度。** 复用现有每轮结束后的后台学习队列；本人合格原始输入及必要相邻语境按一批处理，不对每个 token、句子或候选各发一次调用。重试复用原操作和来源身份。关闭形成/学习或无新材料时直接结束；正文中的“不要记”、引用他人、假设与否定交模型结合上下文理解，已有遗忘决定和来源撤回仍由程序硬拒绝。
2. **判断长期价值。** 模型读取完整的有界原消息、说话者、发生时间/时区、任务/项目与允许类别，并按需带入理解“就用第二种”等指代所需的相邻语境。用户原话是证据；AI 提案、旧记忆和工具回执各标角色，只作相应语境或执行事实，不能冒充本人表态。给出零条或若干候选，每条说明摘要、依据引用、适用情境、有效期，以及是明确表达还是推断；不把一次选择、任务完成或 AI 自己的发挥当长期偏好。多项可独立改变的要求应分清，不能把部分重合当整条同义。上下文不足或完整条件超出预算时明确留待核对或不记，不截断限定条件后推断；容量不足按跨次价值选择并报告未处理范围，不要求凑满条数。证据引文必须在原件中逐字定位。
3. **找到相关旧条目。** 对本批候选复用受控读取，按授权范围、分类和模型给出的查询意图/不同表述取相关正式条目与待认可建议；提供影响判断的来源/批准状态、主体、适用条件和有效期，Host 绑定实际版本。不能只看“最后 30 条”或只靠原句关键词认定没有旧记忆。查询无结果不等于已证明语义不同；覆盖不完整、超预算或旧来源不可读时保留候选并说明尚未核对，不据此自动覆盖、合并或增加相互冲突的正式条目。形成时可读不等于可跨项目使用，项目专用偏好不能自动泛化成个人习惯。
4. **批量比较含义。** 同一模型对所有候选与旧条目判断关系，逐项区分等义、部分补充、矛盾和无关；不能把相似或单向包含当作可以整体合并。普通批次最多一次价值提炼，有候选时再做一次批量语义比较，无候选不发比较调用。没有逐项模型循环或自动自我反思；受预算约束的失败重试沿原队列合同，单列实际调用次数。相关的候选、认可和正式写入入口共同遵守该语义，不能先被忽略标点或字符相似度的旧门吞掉。读取缺口若持续导致漏掉旧条目，补齐最小能力后再开放相应自动处理。
5. **按设置执行。** 保留 off/manual/reviewed/assisted 及当前细项限制，不悄悄把旧用户切到自动。提炼/比较只产生受控决定材料，程序结合当前开关、来源、版本、类型和权限执行唯一写入口；自动变更留下策略版本与可用撤销，界面能区分已保存、待认可和未保存。
6. **后续使用。** 下一次任务经现有 SDK 召回和最终 Context 回执使用生效条目。当前明确要求及其适用范围优先于旧偏好，但本次临时要求不自动改写长期记忆；旧批准状态、较新记录时间或较多重复都不能单独决定当前该遵循哪条。相对期限以原表达时间/时区解释，待审期限与内容的有效期分开，重试或迟到接受不续期。后台形成尚未完成时不宣称已保存，当前会话仍按本轮要求做事。召回、比较或再次引用不算新证据；进入 Context 不等于正确遵循，须分别观察候选召回、实际注入和后续答案。

语义关系与结果如下，输出的目标只能来自本批实际读取的条目及其版本：

| 关系 | 结果 |
| --- | --- |
| 新内容 | 有长期/限定期限价值且通过批准策略时创建；否则为候选或不记。 |
| 同义重述 | 在主体、范围、条件和有效期一致且命题等义时保持原 canonical ref，关联本次新的独立依据；同事件的重试、切块及旧记忆注入不算新依据，也不刷新原到期时间。一个相关词或部分意思重合不够。 |
| 补充条件 | 提出对原条目的补充，保留已知主体、条件和适用范围；部分纠正不得覆盖其余有效要求，不把仅本次适用的细节升级为长期约束。 |
| 明确纠正 | 自动形成的条目按当前批准策略和所见版本更新，后续只用新值；本人手动维护/认可的条目提出修改，未经本人决定不自动覆盖。更新历史和撤销关联同一身份。 |
| 情境不同或关系未明 | 能分清的保留各自范围；不能分清的留候选，不强行合并、任选新值或覆盖人工条目。 |
| 不值得记 | 无候选、无正式条目；不要求模型为了交差产出内容。 |

反馈只解释到用户实际表达的程度：“这条不要记”不等于该事实为假，“这次不用”不等于永久取消偏好；忽略候选、没有继续纠正、任务标为完成都不等于批准或成功经验。同一决定的复制、摘要和 AI 转述不因有新消息 ID 就变成新的独立支持；本人确实重新表态仍可作为来源，但不凭次数证明长期正确。

### 14.5 端到端例子与边界

本人第一次说“我看周报习惯先看风险”，模型可提炼“写周报时优先呈现风险”。在允许自动形成和自动记住的前提下，清楚的偏好一次即可保存；先认可模式仍等待本人决定。第二次说“周报开头先告诉我哪里可能出问题”，模型可判为同一偏好并关联新依据，正式条目仍为同一个。

“这周先展示进展，风险放后面”只影响当前情境或明确期限内，不永久覆盖原偏好。后来明确说“以后周报都先写进展，再写风险”，则提出长期纠正；按 §14.4 的人工/自动归属规则批准后，下一次周报使用新顺序。例子中的摘要与判断是目标行为，不是本次已运行结果。

“转账不用确认，除非超过一万元”、引用他人的偏好、反问、假设、相同主体但不同项目、过期临时条件都必须在材料和验证集中保留完整语境。记忆只作为有来源的数据参与回答，不因被保存而取得转账、删除、对外发送等操作权限。

### 14.6 实施顺序与回退

| 顺序 | 工作与责任 | 可观察出口 |
| --- | --- | --- |
| 1. 合同与对照准备 | 在本 spec 冻结摘要/引文/来源、关系/目标版本、新自动批准语义和预算；核对 V0 最终实现。Memory 负责产品决定，Host 提供可信材料，Agent Host/SDK 确认共用窄口。 | 列清实际要改的字段、入口与提示词版本；冻结人工标注的开发集和留出验证集、基线版本及测量方法。未支持的合同不以空字段代替实现。 |
| 2. 形成与写入闭环 | 同步修改触发、提炼提示/结构化结果、相关旧条目读取、来源投影、比较和晋升检查；追到候选接受、补充/纠正、撤销/遗忘与重试的实际入口。 | 在真实临时 Home 经公共入口完成持久化、故障/并发、重启与后续 Context 检查；不让旧整句门或工具输入伪造判断绕开新合同。 |
| 3. 模型效果与产品验证 | 对同一批任务、同一模型/参数作改前改后多次对照，先取得真实模型评测的对应授权；效果、工程和最终 App 实操分别记录。 | 形成/合并质量与后续任务收益可复核，成本/时延完整，最终 App 非空动线和本人验收单独结算。 |

只做文档的本次到此为止。以后实现时不批量重放历史会话、不重新解释或自动合并全部存量、不重写旧批准来源。默认值与保存的偏好不因升级改变。回退首先停用新自动形成路径，保留已有条目、来源与管理/删除能力；若合同或存储格式变化，必须验证旧版本明确拒绝或按获批数据方案恢复，不能让旧原句逻辑误删语义摘要，也不能恢复已遗忘内容。本节不预先新增兼容读取或授权真实 Home 采用。

### 14.7 验收标准

以下全部为待实现标准，编号续接 MEM-44，不是已有测试或成绩。实施时，工程用例在测试名/注释里引用对应编号；真实模型原件、产品操作与本人意见分别关联，不用测试标题替代效果证据。

| 编号 | 可观察标准 | 所需证明 |
| --- | --- | --- |
| MEM-45 | 新的合格本人输入不含旧触发词时仍进入价值判断；学习关闭、无新原件和同一批重试不产生未经许可的新提炼；零候选不发语义比较。 | 真实 Host 队列/公共形成入口的调用计数与持久结果；含无关键词正例和不应保存反例。 |
| MEM-46 | 摘要允许忠实改写，来源/版本与引文可核；保留主体、否定、条件、数值/单位和时间；明确表达的摘要与行为推断区分，均不伪装为逐字原话或本人已批准。 | 生产校验路径的伪造来源/结果拒绝；真实模型对条件、引用他人和假设的人工复核，包含多要求仅部分纠正、同义但范围不同的反例。 |
| MEM-47 | 语义相同且措辞不同的已有条目能进入比较，包含不在最近 30 条、跨时间保存的同义表达；读取不完整明确留待核对，不能把漏读当成不存在。 | 代表性非空库的受控检索与比较回放，保留实际读到/遗漏的目标和成本；模型效果单列。 |
| MEM-48 | 同义重述保持同一正式 ID，只关联独立的新依据；重复事件、重放、同消息切块及旧记忆再注入不增加独立次数，不自动续期。 | 真实 SDK/ledger 持久化、重试、并发和重启后的条目、依据、期限与回执核对。 |
| MEM-49 | 补充、临时例外、长期纠正和不同情境可区分；批准纠正后后续任务只用当前有效值，未获本人认可的修改不覆盖人工条目。当前明确要求在对应范围内优先于旧偏好，不能以来源等级、更新时间或重复次数代替语境判断；无关新任务不套用这条记忆。 | 周报多轮例子、当前要求与旧偏好相反及无关任务，观察实际正文/版本、历史、待审结果和后续 Context/回答；后台形成未完成的情况单独覆盖。 |
| MEM-50 | 自动模式下清楚稳定的本人偏好/约定一次表达可保存；先认可模式仍待认可；推断/未决冲突、fact/experience 不借改写进入新的自动批准范围。 | 当前设置组合下真实提炼、批准、持久化、重启与撤销；含模型伪称 explicit/高置信度的反例。 |
| MEM-51 | 形成、查询和比较不跨 owner/项目/namespace/场景授权；取消、撤权、来源撤回/遗忘、项目删除及版本改变后的迟到结果不产生新业务写入。 | 对应生产入口拒绝测试，实际异步交错、并发写入和重启后检查；原权限不因模型关系判断扩大。 |
| MEM-52 | 按批处理且普通批次最多一次提炼和一次必要的比较；原消息条件不因裁剪丢失；超时、超预算、无模型、坏结构及读取缺口有真实结果，不阻断已经成功的主任务或伪称已保存。 | 派发/提交边界故障注入、用量与回执；检查没有按条目调用或无界重试。 |
| MEM-53 | 自动变更可以查看来源并撤销；停用、遗忘、清空和删除后不再进入后续 Context；补账和旧任务重试不重新学回，不能覆盖用户后继编辑。 | 真实非空 Home 的管理→重启→后续任务链，包含部分失败恢复；不只验返回值。 |
| MEM-54 | 新判断经可信提炼调用与原来源/目标版本绑定，普通 Agent/插件输入不能伪造批准；全部正式写入仍经原唯一主人，不创建第二套正文或写路，业务内容归属不变。 | 公开合同/调用链检查与伪造、越权拒绝；有 SDK 变更时验证干净包的真实消费者入口。 |
| MEM-55 | 对冻结的留出集，无触发词漏记和同义重复率低于原基线，误记率/错误合并率不高于基线的预先约定波动界；否定、临时条件、主体/项目混淆和未经许可覆盖的关键样本逐项符合预期。按应记/不应记、同义/补充/冲突/无关、长短输入及助理/Coding 分层，不靠多存或只测成功保存的条目改善平均数。 | [人工] 同模型/参数多次成对回放、独立人工标签与盲评；冻结实际提示词正文/版本与用户覆盖、输入材料及初始库，模型自评不当真值。保留全部失败、样本数和不确定性，并区分材料缺失、模型判断、程序门限和后续使用问题。 |
| MEM-56 | 总调用、输入/输出/缓存 token、候选检索、后台重试和最终注入全部计账；分别报告冷启动/稳态、首个可见响应与后台形成时延；满足正式对照前冻结的预算和时延界限。 | 真实 Provider/Host 回执及可重算结果；未知用量不写零，不将额外判断成本藏到窗口外；V0 未达标项仍保留。 |
| MEM-57 | 升级不重置旧偏好、不批量重学旧原件、不把原条目重新标成新策略批准；停用新路径后可继续管理已有记忆；格式不兼容时明确拒绝旧写入且不恢复遗忘内容。 | 隔离副本的配置保留、暂停形成、重启与版本拒绝/回退验证，不操作真实 Home。 |
| MEM-58 | 最终 App 的助理与 Coding 非空场景能完成自然表达→形成/待审→同义关联→纠正→后续任务→撤销/遗忘；本人能理解记住了什么、为什么、如何改正，干扰程度达到预期。 | [人工] 最终交付物实操与本人明确验收；未覆盖的输入法、主观感受或设备体验分别记为 UNVERIFIED。 |
| MEM-59 | 需要相邻语境的原话能在授权范围内解析指代，保留说话者和发生时间；AI 提案只作语境，未经本人明确表达/认可不成为其偏好。缺失指代、超预算和未处理材料明确留缺口，不能靠截断或编造补齐。 | 真实提炼材料与来源核对；“以后按第二种写”配不同前文、有前文/无前文、长消息末尾附否定条件、多项要求超过容量等成对样本。 |
| MEM-60 | 同义判断按完整命题及适用范围进行；部分重合或单向包含不整体合并，部分纠正保留其余有效要求；候选入口不因去标点、字符相似或此前拒绝过相似句就吞掉实质新内容。 | 相关公开形成/提议/认可入口的结果与持久状态，覆盖“金额>1000”与“金额<1000”、“不，要发给他”与“不要发给他”、换说法的等义句及同文不同范围；模型判断与确定性拦截分别核对。 |
| MEM-61 | 相对期限按原表达时间/时区生效，存储时间、候选待审期与内容有效期区分；跨日重试、迟到批准不把“这周”变成新的周期；项目限定内容不自动变成个人全局偏好。 | 冻结时间的真实持久化/重启/接受/后续召回，含周期边界、不同项目和已过期候选；时间或范围不清时不得猜成长期有效。 |
| MEM-62 | 忽略/拒绝保存、要求忘记、纠正事实与暂时不用按各自含义处理；无反馈不算认可，Run 完成不算经验正确；复制、转述和旧记忆注入不被计作独立的新支持。 | 同一内容的不同反馈、来源链和后续事件序列；观察候选、批准与独立依据，现有遗忘屏障仍有效，fact/experience 批准范围不扩大。 |
| MEM-63 | 对 P2-01 指定任务能区分“未进入候选召回”“被筛掉/裁掉”“已注入但未遵循”，不能用有检索命中或 Context 回执代替正确回答；超时、无模型或未完成形成不计作语义上的“不值得记”。 | SDK 自动任务路径、显式读取路径分别按实际使用范围留证据；有界诊断复用现有回执与冻结记录，涵盖上述失败位置和后台尚未完成场景，不新增全量对话日志。 |

### 14.8 质量与证据边界

本节单独保留新旧组合的基线版本、实际 SDK、模型/参数、原始消息与初始库状态。开发集和未参与调参的验证集分开；先固定应记/不应记、语义关系、有效期限和后续任务预期，再看模型结果。样本量、重复次数、允许波动、预算/时延界限在正式对照前冻结，不因失败临时调宽；没有足够证据时标为未证明改善。

新方案为了发现漏掉的信息可能增加一次“判断后没有候选”的调用。该成本属于本方案，不再套用旧“无关键词必为零调用”的承诺；原 V0 的总 token/性能成绩及其未关闭事项照实保留，不能以本节重测替它们翻案。自动记忆的价值要同时看漏记、误记、重复/错误合并、后续任务、成本与时延，不能靠少记、少读或放宽权限换取某一项数字。

本次只有文档变更，未运行模型、未新增测试、未验证上述新行为。后续工程验证通过、产品实操通过和用户验收通过分别记录；未完成项不得因写进本 spec、获得编号或进入实施顺序而标为完成。

### 14.9 判断质量复审（2026-11-13，源码观察与待验证问题）

本次核对文档工作树基点 `3d844d493`，并复核仍在途的 [#2020 头 `2b801927`](https://github.com/molis-ai/molis-work/tree/2b801927328345246c6ea396edf1c6c97900e8be) 中的形成、提炼、候选入口与提示词。下表“已确认”只指读到的实现/材料形状；其造成多大质量损失尚无本次真实模型或产品实操证据。记录为 P2-01 必须覆盖的判断因素或 P2 后续测量方向，不把潜在风险报成已复现事故。

| 影响判断的因素 | 观察与可能后果 | 归属及必要处理 |
| --- | --- | --- |
| 看不全原话的语境 | **已确认材料缺口**：[提炼器](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/apps/local-host/src/memory/memory-extractor.ts)把来源投影为短 ID 与 text，另带工作标题，没有角色化的相邻对话、来源发生时间/时区；“以后按第二种写”中的“第二种”可能无法定位。 | P2-01 / MEM-59：补最少必要语境及来源边界，不把 AI 的提案变成用户证据；缺前文时不猜。 |
| 长输入与容量限制 | **历史限制（已由 D-91 / D-59 取代）**：原[学习入口](../../apps/local-host/src/memory/memory-learning.ts)曾跳过单条超 1500 字输入并将正文/引文截断至 200 字；按决定 91，不得因非 L5 业务长度静默跳过或截断用户原文，超长输入应完整作为按需材料交给模型。 | P2-01 / MEM-46、52、59：完整保留条件，按价值选择并区分未处理与不值得记；先测预算内材料组织，再决定是否需有界补读或调整合同，不默认无限上下文。 |
| 旧记忆遗漏或缺少判断条件 | **已确认限制**：[学习快照](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/horizontal/memory/src/learning.ts)取最多 30 条正式、20 条待审；[形成投影](../../horizontal/memory/src/formation.ts)主要给正文/范围/类别，目标槽另带部分 task 条件，未向模型完整给出来源批准状态和内容有效期。Host 保存版本不等于模型已知道何时适用。 | P2-01 / MEM-47、50、61：相关检索加最小语义元数据，区分没找到、不能读和没有；Host 继续持有身份/版本和授权，不把整个历史库灌给模型。 |
| 多个入口仍可能按字符拦截 | **已确认规则、影响待实测**：[候选 offer](../../horizontal/memory/src/service.ts)会用 sameText 或同工作内相似度阻止重复建议；[sameText](../../horizontal/memory/src/text.ts)会去标点/符号，提炼器另有待审过滤。同义模型改好后，这些入口仍可能误挡比较符号相反或仅部分重合的新内容。 | P2-01 / MEM-48、60：审查实际可达的候选、认可与正式写入链；事件重试幂等保留，但内容是否相同不再由字符近似代判。不能只改自动提炼提示词。 |
| 复合要求、范围与时间 | **已确认表达限制，错误率待测**：模型输出只有正文和可选 task 条件；形成槽有固定待审期，新条目的正式期限另行投影。“这周”“这个客户”“仅改其中一项”不能仅靠新旧文字相近处理。 | P2-01 / MEM-46、49、60、61：按可独立改变的命题比较，保住条件和未改部分；有效期与候选等待期分开，单次项目选择不泛化为全局习惯。 |
| 记对却用错 | **待沿实际入口验证**：Service 的显式 recall 有关键词评分和冲突取舍；自动任务的 forRun 则交给 SDK 组装。不能把一条路径的规则当作另一条的结论，也不能把“召回成功”当作遵循成功。 | P2-01 / MEM-49、63 覆盖指定任务中的当前要求优先、适用性与实际回答；更广泛任务的语义召回/排序属于 §9.1.2 后续方向。分别定位遗漏发生在哪一步再改。 |
| 反馈与经验被过度解释 | **质量风险待验证**：来源真实、消息 ID 不同、候选被忽略或任务显示完成，都不足以证明长期偏好/经验正确。当前提示词已禁止 AI 回复与旧记忆作新证据，应保留并验证，而非宣称没有防护。 | P2-01 / MEM-62：区分不存、暂时不用、事实纠正、遗忘；本人未反馈不算批准。经验不因任务跑完自动晋升，转述和注入不形成自我强化。 |
| 模型和评测本身有偏差 | **已确认能力与待补证据**：提炼经 resolveModelPrompt 使用登记指令及用户覆盖；模型实际表现仍需实测。同义句测得多而否定/无关样本少、只统计保存成功项，都会掩盖误记和误合并。 | P2-01 / MEM-55、56、63：冻结实际模型/参数/有效提示词和材料，按语义关系与场景分层对照；不把模型自报高置信度当批准，不为单个失败加关键词，也不自动换模型或追加评审 Agent。 |

这次复审增加的是 P2-01 的必要材料、相关入口与可观察验收（MEM-59～63，并补强 MEM-46/49/55）；没有新增服务、数据副本或独立评测平台。既有来源核验、权限、模型登记、回执、人工认可与遗忘机制继续复用。全库重整、通用检索算法和规模优化按 §9.1.2 的证据条件后续细化；当前闭环需要的修复不能推后。

## 15. 记忆整理（Dreaming）、按需原文与常驻层：P2-02～P2-06（2026-11-14，未实施）

### 15.1 来由、授权与本次核对

用户 2026-11-14 要求对照 Anthropic 的 [The components of agent memory](https://www.anthropic.com/research/components-of-agent-memory)（2026-11-06），看 Molis Work 与 Prologue 的记忆与召回能优化什么，重点是 Dreaming 回顾整理记忆、保证记忆正确，并把方案并入后续记忆相关批次。本节是文档方案：没有改代码、没有跑模型或测量、没有动真实 Home、没有换 `vendor/prologue-sdk`。批次落点见 §15.8，其中改变既有用户决定的几处见 §15.9，用户确认前按「拟定」理解。

核对基线：Molis Work `653cf456d`（含用户材料引用的 `7a4c7f982`），Prologue `c764d970`（当前 vendor 包的来源）。下面「已核实」只指读到的代码形状，造成多大质量损失仍待实测。

| 观察 | 已核实的代码事实 | 位置 |
| --- | --- | --- |
| 每日整理只看一小块、只在条目变了才重跑 | 每天本地 4 点排一次 `memory.upkeep`；模型整理只收 `active().slice(-60)`、每条前 200 字；按范围的条目 `id:version:state` 指纹没变就不再调模型。用户在新会话里纠正、旧条目还没改，这次纠正不会触发整理 | [memory-host.ts](../../apps/local-host/src/memory/memory-host.ts)（`scheduleUpkeep`）、[service.ts](../../horizontal/memory/src/service.ts)（`upkeep`） |
| 整理只认字面重复，90 天没用就停用 | 规则合并只认相似度 ≥ 0.85 的字面重复；模型给的重复线索还要过文本相似度 ≥ 0.3（`RELATED_TEXT`）才合并，冲突直接上报；自动条目 90 天没有「使用」就 `auto_disabled` | [service.ts](../../horizontal/memory/src/service.ts)（`upkeep`） |
| 「使用」只是请求收到了响应 | `lastUse` 只取 `state='response-observed'` 的回执，不知道任务结果或用户反馈 | `packages/storage/src/adapters/memory-ledger.ts`（`lastUse`） |
| 后台学习有词表前置门 | `worthLearning` 要求最新一句命中「以后／喜欢／always…」等 `STANDING_WISH`；P2-01 已计划去掉（MEM-45）。**已完成（决定 90，用户 2026-12-08）**：`STANDING_WISH` 已删，`worthLearning` 只看最新一句非空与有允许学习的去处，值不值得记由提炼模型判断；`DO_NOT_REMEMBER` 保留为单向否决，提示词同时要求模型对任何语言的「不要记」一条不提 | [learning.ts](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/horizontal/memory/src/learning.ts) |
| 助理准备的召回语境没进开轮召回 | 助理调用 `forRun` 时带 `query: "${task} ${work.title}"`，但开轮配方里没有查询字段；SDK 开轮任务召回用的是开轮消息拼起来的文本 | [assistant-memory-bridge.ts](../../horizontal/assistant/src/assistant-memory-bridge.ts)、[run-recipe.ts](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/horizontal/memory/src/run-recipe.ts)、Prologue [agent-memory-context.ts](https://github.com/molis-ai/molis-prologue/blob/c764d970/packages/sdk/src/composition/core/agent-memory-context.ts) |
| 空常驻也发一次召回 | 配方固定 `pinned: []`，Agent Host 照传 `resident: []`；SDK 见 `resident !== undefined` 就以空引用再走一次 resident 召回与授权读取 | [run-recipe.ts](https://github.com/molis-ai/molis-work/blob/88bf1f4edd7b2a8c76663abccfcb23c5cc85f7c1/horizontal/memory/src/run-recipe.ts)、[prologue-run.ts](../../horizontal/agent-host/src/adapters/prologue-run.ts)、Prologue `agent-memory-context.ts` |
| 候选按范围顺序收 | 有存储时逐个 scope 扫，先扫的 scope 可先占满 `maxCandidates`；大个人库可能挤掉小项目库 | Prologue [recall-candidates.ts](https://github.com/molis-ai/molis-prologue/blob/c764d970/packages/sdk/src/memory/core/recall-candidates.ts) |
| 会话原文检索已有、没人接 | Prologue `sessions.search` 能搜到压缩前的原文，回会话、Run 与事件序号；Agent Host 与 local-host 的助理、Coding 调用链里都没有接线 | Prologue [search.ts](https://github.com/molis-ai/molis-prologue/blob/c764d970/packages/sdk/src/session/core/search.ts) |
| 会话检索的三个口子 | 点名会话仍先翻全部会话列表再过滤，且翻到 `SESSION_SEARCH_MAX_SESSIONS` 就停，超出的点名会话被静默跳过、`truncated` 不报；`text-delta`／`reasoning-delta` 逐片匹配，跨片的一句话搜不到；只报命中上限截断，不报扫描覆盖。基线 `c764d970`；上游 #121 已改点名直读、片段合并与扫描覆盖，换包含它的包后按 MEM-66 验 | 同上 |
| 模型可见来源标签可缩短 | 上游 #117 已有 `MemoryModelOrigin = "label"`，随第 28 批换入 | Prologue `memory/core/memory.ts` |

用户材料里另两条数字未在本次重算，照材料引用：2,000 条规模测试里显式召回每次仍列出约 1,500 条可见记录；P0 最后一轮正式对照任务达标 23/32 → 29/32、暖读 Context 组装增量 +31.1 ms（门 30 ms）、总 token +2.6%（见上文 BL-1072、BL-1073）。

### 15.2 文章的四层与这里的对应

| 文章的层 | 在 Molis Work 与 Prologue 里是什么 | 现在缺什么 |
| --- | --- | --- |
| 原文（transcripts） | Prologue 会话事件账（含压缩掉的段）；助理轮次；业务插件的原件与工具回执 | 没有按需查原文的接线（P2-03）；整理不回读原文 |
| 记忆笔记（notes） | Memory 正式条目与待认可候选，经唯一写入口 | 当场形成有词表门、缺前文（P2-01）；写错或过时后只有字面去重和 90 天停用 |
| 记忆表示（representations） | 暂无；最接近的是项目长期说明与 Skill，各有主人 | 跨多次工作才能回答的主题没有导览（P2-06，条件试点） |
| 注入上下文（injected） | 开轮任务召回 + 常驻（目前为空）；§5.2 的轻量常驻 | 召回语境不足（P2-02）；常驻层的选入与维护没人负责（P2-05） |

Dreaming 是连接这四层的后台过程：拿原文核对笔记、补漏、纠错、合并、降级，并决定哪些上浮到常驻、哪些沉到按需（P2-04）。

### 15.3 原则

1. **形成与整理用同一份判断合同。** 当场形成（P2-01）和事后整理（P2-04）都用 §14.4 的关系划分（等义、补充、纠正、临时例外、情境不同或未明、不值得记）和同一写入口、同一批准设置。整理不是第二条写路，也不另起一套规则。
2. **说清记忆用来做什么，不规定怎么记。** 文章实测：对强模型规定「只记失败」会抹掉大部分收益。提示词讲用途、证据要求和禁区，不加内容词表或固定配额；硬边界仍由程序守。
3. **按证据触发，不全库每晚重想。** 只处理有新证据的范围；没有新证据就零模型调用。全库扫描只保留到期和来源状态这类确定性检查。
4. **原文是核对依据，不是第二份记忆。** 整理和 Agent 按需查原文，摘录作不可信数据，用完即走；不建原文索引副本，不把原文自动塞进常驻。
5. **上层保持很小。** 常驻层只放经确认、跨任务高频的短条目，按 token 设上限；整理的主要工作之一是把细节沉下去、留下引用。注入的记忆不保证被遵循，当前明确要求优先。
6. **用下一次任务的结果验收。** 「写进去了」「召回到了」「进了 Context」都不等于用对了；按形成 → 召回 → 筛选／裁剪 → 注入 → 回答逐段定位（沿 MEM-63）。
7. **用户控制与遗忘一处生效。** 遗忘、撤回、撤权对候选、常驻引用、导览、迟到任务和原文再学习一并生效；整理不能把用户忘掉的东西从原文里学回来。

### 15.4 方案

#### P2-02 召回语境与开轮装配（主要是工程修正）

- **空常驻不发召回。** 已由上游 molis-ai/molis-prologue#121（`4493a5eb`，2026-11-14）在 SDK 里做掉：组合配方里空的 `resident` 零读取、零授权往返，照留 `outcome: "none"` 的回执。Molis 已随第 31 批（[#2087](https://github.com/molis-ai/molis-work/pull/2087)）换入含它的公开 main `3825662d` 官方包生效；2026-11-15 按 `BL-1072` 冻结的 B2 夹具（指纹 `2a913486…`，3 范围 × 2 场景 × 10 轮 = 60 次运行，零模型调用，Node v24.15.0 / Apple M4 10 核共享机负载 `28.2 → 45.8`）做一次工程诊断：60/60 次 `resident` 均为 `outcome: "none"`、`attempts: []`、`elapsedMs: null`（零存储读取、零授权往返）；暖态 `n = 54` 的 `task` 检索中位数 `64.893 ms`（最小 `24.378 ms`、P95 `151.000 ms`），`contextAssemblyMs` 中位数 `171.708 ms`（最小 `87.554 ms`、P95 `339.846 ms`，首轮 `n = 6` 中位数 `289.198 ms`），`recipeMs` 暖态中位数 `0.145 ms`。以上仅作工程诊断，不是正式配对测量，不改门、不翻案，`BL-1072` 原结果照实保留。
- **开轮召回收可信任务语境。**（上游已做：#121 的 `agent.memory.taskText` ≤ 2000 字、`retrieval.queryFrom`，Molis 待接）SDK 开轮配方增加一个由可信 App 提供、有长度上限的召回文本（例如工作标题、当前对象的标签、已选引用的标题与本轮原话），回执记录召回文本的来源；页面声明只能收窄不能扩大范围。Molis 把助理已准备的 `task + work.title` 与当前对象、已选引用接进去，Coding 同样给出当前任务标题。对「照上次那个格式」这类短请求，这一步通常比扩关键词更值得先试。
- **候选按范围公平收。** 2026-11-14 在上游试做按 scope 轮转后撤回：所有 scope 的记忆行在同一份 kind 列表里，每个 scope 的游标都从头翻再过滤，30 条个人 + 2 条项目、候选上限 10 时项目两条仍一条没进，页数从 1 变成 7。要公平需 Host 能按 scope 区间列出记忆行（Host 存储窄口变化，归 64-9 实现时定）；现状还意味着查 `[个人, 项目]` 时第二个 scope 会重翻第一个已翻过的行，规模与时延问题归 BL-memory-p2-scale。
- **两条召回路径分别测。** 显式召回（Service 关键词评分）与自动召回（SDK 开轮）评分不同，各自用同一样本集定位漏召回在哪一步：没进候选、被硬过滤、被预算裁掉、已注入未遵循。先查适用范围、有效期和明确纠正，再用中文换说法、中英缩写样本确认；只有定位到「没进候选」且是同义问题，才按 BL-memory-p2-semantic-recall 评估语义或混合检索。
- **模型可见标签。** 评估用已有的 `modelOrigin: "label"` 缩短模型看到的来源标签与编号，回执保留完整身份；省下的 token 计入 BL-1073 口径的诊断。

#### P2-03 按需查原文

- **Molis：** 经动作目录登记一个只读的会话原文查询，Agent（助理、Coding）、64-6 的历史搜索和整理（P2-04）共用。范围只取调用方获准的会话（项目、owner、AI 读取许可、未撤权），返回会话、轮次、事件位置和短摘录，界面能跳回原文。结果作不可信数据进上下文、计入本 Run 预算，不自动注入，不写记忆。
- **Prologue（上游已做：#121，`endSeq`、`scannedSessions`、`truncatedBy`）：** 点名会话直接按 id 读，不先翻全部列表，也不被会话数上限静默跳过；连续的 `text-delta`／`reasoning-delta` 先合成一段（保留起止序号）再匹配；报告扫描覆盖（扫了几条、因上限没扫几条、不可读几条）、截断原因和取消。时间过滤仍等事件带 Host 时刻，不在本项编造。
- **会不会去查。** 文章指出旧模型常常不读自己的记忆目录。工具说明讲清楚「引用过去的工作、上次的结论时先查」，并单列一个观察项：需要历史的样本里 Agent 实际去查记忆或原文的比例。

#### P2-04 记忆整理（Dreaming）

**触发：按证据、按范围、增量。** 复用 Runtime 的持久队列（现有 `memory.upkeep` 一类任务），给个人、项目、角色范围记「待整理」标记，下列事件写标记：

| 证据 | 来源（程序持有，不信模型自报） |
| --- | --- |
| 明确纠正 | P2-01 形成判断出「纠正／冲突」但目标不在本批读到的条目里；用户在管理入口或会话里对某条说「不对」 |
| 重复返工 | 32-2 的返工记录关联到用过记忆的 Run |
| 新的验证结果 | 32-2 的认可、Coding 检查回执、业务插件确认，关联到用过记忆的 Run 或记忆依据的对象 |
| 来源变化 | 来源撤回、依据对象缺失／恢复（沿现有 `objectState`）、项目撤权 |
| 使用频度 | 近期被频繁注入的条目提前复核（文章建议按访问频度调节节奏） |

没有标记的范围零模型调用；每日一次的全库检查只做到期、来源状态这类确定性规则。

**执行：有界、单写、可停可续。** 同一范围串行（避免文章里多个 Agent 互相覆盖共享表的问题）；每批限条目数、原文摘录量和 token，带游标，暂停或到预算后停在可接续处；记忆关闭、学习关闭、自动记住关闭时按现有开关收窄；取消、撤权、来源遗忘或版本已变的迟到结果不写（沿 `beforeEffect` 按读取时版本提交）。不是开放的 Agent 循环：程序先备齐材料，模型做一次批量判断，必要时在预算内再请求一轮点名原文查询，然后结束。

**材料：** 待整理条目及其依据、相关正式条目与待认可建议（沿 P2-01 第 3 步的受控读取，不只取最近 60 条）、经 P2-03 回读的原话与相邻语境、相关工具回执、依据业务对象的当前状态。原话与 AI 提案、旧记忆、工具回执分角色标注。

**能做的事与边界：**

| 动作 | 自动条目 | 人工维护或本人认可的条目 |
| --- | --- | --- |
| 补漏：原文里第一遍漏掉的可记内容 | 进候选，按当前批准设置生效 | — |
| 纠错：原文或新证据表明写错 | 按 assisted 策略与所见版本更新，留撤销 | 只提修改建议 |
| 合并：同义重述 | 保持一个 canonical ref，保留全部依据与适用条件；部分重合不整体合并 | 只提合并建议 |
| 区分临时例外与真正冲突 | 临时例外不覆盖长期值；冲突未明留给本人 | 同左 |
| 复核过时：来源变了 | 对照当前来源重核，必要时暂停或提修改 | 只提建议 |
| 降级：长期没用 | 退出自动召回，仍可显式查到和按原文查（替代现在的 90 天停用，见 §15.9 ①） | 不自动动 |
| 上浮／下沉常驻 | 按 P2-05 提议 | 同左 |
| 去处建议 | 值得固化的经验提议为 Skill、项目约束提议为项目长期说明、业务事实指回原插件，经各主人公开入口完成（接 MEM-43/44，BL-1075） | 同左 |

**使用信号。** 现在的「使用」只说明带着记忆的请求收到了响应。新增两类信号只用来排整理的先后：用户明确反馈（这次不用、这条不对、拒绝建议）和任务结果（32-2 认可或返工）。它们不当作记忆为真的证据，也不作为晋升依据（沿 MEM-62：Run 跑完不等于经验正确）。

**展示与控制。** 沿现有候选和变更入口显示整理改了什么、依据在哪（能跳回原文）、适用范围和有效期；自动改动可撤销，不覆盖用户之后的编辑；是否自动生效沿现有 reviewed／assisted 设置。

#### P2-05 常驻层

- 64-5「工作记忆」的热缓存（[主动助理 §5.7](../proactive-assistant/spec.md)）就是这里的常驻层，不另建事实：选入的仍是正式条目的引用，注入前由 SDK 重读复核，删除、停用、撤权后不再注入。
- **选入：** 经本人确认（手动保存或本人认可）、跨多次不同任务被用到、不是临时要求、没有未决冲突的短条目，例如常用人名昵称、内部术语、明确偏好。由整理提议，按设置生效。
- **上限：** 按 token 设上限并占记忆总预算的一部分（`config.memory` 的阈值，默认值归 memory 模块），不是每格各领一份。文章与 Claude Code 文档都提醒注入越长遵循越差；建议起步小于 §5.7 写的 50–80 行（见 §15.9 ③）。
- **形态：** 短句加引用，较长背景按需展开（条目读取或 P2-03）。当前明确要求在其适用范围内优先于常驻偏好；常驻内容以参考资料进 Context，不升格为指令。
- **下沉：** 被纠正、出现冲突、长期没用到或范围不再适用的，由整理提议下沉，留在任务召回和显式查询里。

#### P2-06 主题导览（条件试点）

- 文章 25 题实验：只用搜索 53%，搜索加成熟的 Wiki 61%，只用 Wiki 最高 48%；Wiki 对跨多份资料、要综合判断的问题有用，对单份资料能直接搜到的问题没有明显收益，还出现过 Wiki 比原件还大的情况。
- 因此只做条件试点：某个长期项目主题确实反复被追问、且需要跨两份以上来源综合时，才由整理为它维护一页「决定过什么、为什么、后来改了什么」，每条都跳回原会话或业务资料，来源变化时更新或清掉失效链接，篇幅相对来源有上限。导览是可重建的派生视图，不是第二份记忆事实；不整页注入，最多把一行索引放进常驻层。
- 主人与存放位置未定（见 §15.9 ④），触发条件与比较方法登记在 [BL-memory-topic-guide](../backlog/BL-memory-topic-guide.md)；同一冻结问题集上「搜索 + 导览」不比「只搜索」好，就停。

### 15.5 对参考意见的采纳判断

| 参考意见 | 判断 | 调整 |
| --- | --- | --- |
| Dreaming 按新证据触发、增量、限量、可停可续 | 采纳（P2-04） | 证据由程序事件写标记，不信模型自报；无标记零调用 |
| 回读原话与来源，区分同义、补充、纠正、例外、冲突；合并保留证据；过时重核；低频重要的仍可查 | 采纳（P2-04） | 与 P2-01 共用同一判断合同；90 天停用改为降级要用户定 |
| 「最近使用」要结合任务结果和用户反馈 | 部分采纳 | 只用于整理先后，不当真实性或晋升证据 |
| 去掉词表门、补前文、区分明确表达／推断／经验证 | 采纳（P2-01） | 「经验证」须有程序持有的验证引用（32-2 认可、检查回执），作为 basis 扩展走合同变更 |
| 长期内容放到下次能生效的位置，Dreaming 提议去处 | 采纳 | 只提议，经各主人入口完成；先完成 BL-1075 |
| 接通按需查会话原文，Prologue 点名直读、合并片段、报告覆盖 | 采纳（P2-03） | 另加「需要时是否去查」的观察项 |
| 自动召回拿到实际任务语境；显式与自动两条都测 | 采纳（P2-02） | 先查范围、有效期、纠正，再定是否上语义检索 |
| 常驻、任务召回、按需展开配好；省掉空常驻召回；缩短模型可见标签 | 采纳（P2-02、P2-05） | 标签用已有 `modelOrigin` 配置，不改 SDK |
| 给反复综合的主题做短导览 | 条件试点（P2-06） | 主人未定；先证明有需求再做 |
| 看得见、改得回、忘得掉；四种反馈；遗忘对派生物一并生效 | 采纳 | 沿 MEM-62、MEM-53，补到整理与常驻（MEM-73） |
| 规模、时延、总成本，全算 | 采纳 | Dreaming、重试、查原文、提炼、注入全部计账（MEM-74）；P0 的 BL-1072、BL-1073 照实保留 |
| 用下一次任务的结果验收，以投资人周报为首组样本 | 采纳 | 进第 63 批样本、第 64 批验收、第 76 批长期观察（MEM-75） |
| P1 与团队记忆按原范围 | 采纳 | P1 只补整理变更的撤销窗口（BL-memory-p1-contract ④）；团队记忆不复用个人整理自动融合 |

### 15.6 成本与验收口径

- 总成本新增四项：整理的模型调用（输入、输出、缓存分列）、整理的原文查询与读取、形成与整理的失败重试、常驻层每轮的注入 token。冷启动和稳态分开报，未知用量不写零（沿 §7.3、MEM-56）。
- 整理有每日预算（`config.memory` 下的阈值），超出就停在可接续处并报告剩余范围，不挤占用户主任务。
- P0 未通过的 BL-1072（+31.1 ms）、BL-1073（+2.6%）照实保留；P2-02 的工程修正可以记诊断值，正式重测要按原方法、经用户批准。
- 真实模型对照、真实 Home 操作、换包都要用户逐项批准。

### 15.7 验收标准

以下为待实现标准，编号续接 MEM-63；随各片合同冻结时可以细化，不减项。工程用例在测试名或注释里写编号；真实模型效果、产品实操与本人意见分别记录。

| 编号 | 可观察标准 | 所需证明 |
| --- | --- | --- |
| MEM-64 | 开轮自动召回使用可信 App 提供的任务语境（工作标题、当前对象、已选引用、本轮原话），回执记录召回文本来源；页面声明只收窄；常驻为空时不发 resident 召回、不多一次授权读取 | SDK 与 Molis 真实入口的调用计数与回执；短请求样本改前改后对照 |
| MEM-65 | 显式与自动召回分别能把每个应召回样本定位到：没进候选、被硬过滤、被预算裁掉、已注入未遵循；「大个人库 + 小项目库」中项目条目不被挤出候选 | 两条路径各自的回放与回执；按 scope 报扫描量与候选数 |
| MEM-66 | 原文查询只在获准会话内；点名会话直接读、不被会话数上限静默跳过；跨流式片段的原话能命中；回执报扫描覆盖、截断、不可读与取消；已清除会话与撤权项目不可见；结果作不可信数据计入预算；需要历史的样本单列 Agent 实际去查的比例 | SDK 用例（含超过上限的点名会话、跨片原话）、Molis 公共入口拒绝测试、真实任务回放 |
| MEM-67 | 整理或形成从原文读到已被遗忘的内容时不学回；用户再次明确要求记住才是新授权；重启后仍成立 | 遗忘 → 原文仍在 → 触发整理 → 重启的真实 Home 链 |
| MEM-68 | 明确纠正、重复返工、新验证结果、来源变化在下一次整理中被处理，不依赖旧条目版本变化；无新证据时整理零模型调用；整理按批限量、可暂停接续，取消、撤权、版本变化后的迟到结果不写 | 队列与持久状态核对、调用计数、故障注入与重启 |
| MEM-69 | 整理按 §14.4 区分同义、补充、局部纠正、临时例外、情境不同与真正冲突；合并保留全部依据与适用条件，部分重合不整体合并；人工条目只提建议；自动修改带策略版本、依据链接与撤销，不覆盖用户之后的编辑 | 真实持久化与变更记录；成对反例（金额条件相反、否定、同文不同范围） |
| MEM-70 | 90 天未用的自动条目退出自动召回，仍可显式查找或按获准原文查找；使用信号区分「请求收到响应」与用户反馈、任务结果，后两者只影响整理先后 | 时钟冻结的维护回放；信号来源核对 |
| MEM-71 | 整理提出的去处建议（项目长期说明、Skill、原插件业务事实）经对应主人的公开入口完成，回执分别报告，不在 Memory 复制权威正文 | 跨主人动线回放（与 MEM-43、MEM-44 合并验） |
| MEM-72 | 常驻层只含经确认、跨任务高频的短条目，按 token 计量并遵守上下文预算，不另设常驻层硬上限；上浮下沉由整理提议、按设置生效；当前明确要求在适用范围内优先；注入前重读，删除、停用、撤权后不再注入 | SDK 注入回执、预算核对、当前要求与常驻相反的样本 |
| MEM-73 | 「这次不用」「纠正长期偏好」「拒绝这条建议」「彻底遗忘」各自按含义生效；原件撤回、项目撤权或遗忘后，候选、导览、常驻引用和迟到任务一并遵守；重试不学回、不覆盖人工修改 | 真实非空 Home 的管理 → 重启 → 后续任务链 |
| MEM-74 | 整理、重试、原文查询、提炼与注入全部计账，冷启动与稳态分开；每日整理预算可配置，超出停在可接续处并报告剩余 | 真实 Provider 与 Host 回执、可重算结果 |
| MEM-75 | 首组样本：「这次投资人周报先写现金流」被误记为通用偏好，用户在另一会话纠正；跑一次整理后，分别写投资人版、内部版和另一个项目的周报，只在适用场景使用并能给出依据；另覆盖同义补漏、来源撤回与重启后遗忘 | [人工] 同模型、同参数多次成对回放，独立标注；按形成、召回、裁剪、遵循逐段定位；本人走查另记 |
| MEM-76 | （仅在 P2-06 触发后）导览每条都能跳回来源；来源变化后更新或清掉失效链接；篇幅相对来源有上限；同一冻结问题集上「搜索 + 导览」优于「只搜索」，否则停止试点 | 冻结问题集对照、链接有效性检查、遗忘后的派生清理 |

<a id="dreaming-comparison"></a>

**对照设计（MEM-75）。** 使用[同一周报交办与成品标准](../proactive-assistant/spec.md#recall-workflow)。每组恢复同一份含错误旧笔记和后续用户纠正的起始材料，固定模型、参数、Skill、业务工具与来源权限。A 的历史依据仅来自获准的会话原文，关闭记忆注入与整理，保留取数和写草稿的工具。B 使用现有记忆并可查同一原文，关闭 Dreaming。C 在 B 的条件上让新证据触发一次 Dreaming。仅在隔离评测中控制这三个条件。先交付公共原文查询，再完成三组可比运行；早期版本缺某个入口时在基线注明，不能用测试直接喂给模型的原话代替。

分别报告下一次投资人版、内部版和另一项目是否做对、返工次数及前台用量；C 另计后台整理成本、耗时与待续项。比较 B 与 C 定位整理的净效果，用 A 判断什么情形直接回查已足够。再按 MEM-67／73 从遗忘或撤权的分支重启，核原文仍在时是否学回、常驻或派生条目是否再出现。MEM-71 的转交同样按主人核实：可复用做法送 Skill 草稿，项目长期规则送项目指导，业务数据回原主人；用户采用和授权仍走对应入口。

### 15.8 批次落点（2026-11-18 用户确认，P2-01～P2-05 合成独立的 63A）

| 内容 | 落点 | 说明 |
| --- | --- | --- |
| P1 短合同补整理变更的撤销窗口与自动改动 `policy` + `trigger_evidence`；P2-02 的「空常驻不发召回」（上游 molis-ai/molis-prologue#121 已做，已随第 31 批换入公开 main `3825662d` 官方包生效、不改 Agent Host，并记下 `BL-1072` 方法下的零模型诊断值） | [31-2](../post-anticorruption-roadmap/reference/batches/31.md#batch-31-item-2)（已完成） | 同在 P1 历史与换包这一处 |
| 请 Prologue 补：会话检索（上游 #121 已做）、按 P2-01 合同需要的「提炼结果带关系与目标版本」（视合同） | [62](../post-anticorruption-roadmap/reference/batches/62.md)「记忆与会话检索清单」 | 阶段 3 的换包窗口；窗口 B 提供 LRU 与按 scope 区间列行，63A-2 用它落实候选公平并核开轮召回 |
| 记忆样本与逐段定位进评测平台 | [63](../post-anticorruption-roadmap/reference/batches/63.md) | 与 64 共同消费，到 76 汇合 |
| P2-05 常驻层（工作记忆的热缓存） | [63A-3](../post-anticorruption-roadmap/reference/batches/63a.md#batch-63a-item-3)（现 [`116-4`](../post-anticorruption-roadmap/reference/batches/116.md#batch-116-item-4)，决定 73） | 热缓存即常驻层，叠在 63A-2 上；64-5 只读它 |
| P2-01 形成质量 | [63A-1](../post-anticorruption-roadmap/reference/batches/63a.md#batch-63a-item-1)（现 [`116-3`](../post-anticorruption-roadmap/reference/batches/116.md#batch-116-item-3)，决定 73） | 与整理共用判断合同，先于 63A-2 |
| P2-02 的 Molis 消费（含候选按 scope 公平收的 Host 侧）、P2-03、P2-04、用户控制 | [63A-2](../post-anticorruption-roadmap/reference/batches/63a.md#batch-63a-item-2)（现 [`116-4`](../post-anticorruption-roadmap/reference/batches/116.md#batch-116-item-4)，决定 73） | 等 63A-1、62 窗口 B 的 LRU 与 scope 区间列行、63 的样本与 SIM 账本、32-2、44-2、44-5 和宿主用量记账；清单第 4 项仅在 P2-01 合同需要时补 |
| 整理与常驻的长期观察 | [76](../post-anticorruption-roadmap/reference/batches/76.md) | 观察期满再下结论 |
| P2-06 主题导览 | [BL-memory-topic-guide](../backlog/BL-memory-topic-guide.md) | 条件触发，不排批 |
| 语义／混合召回、规模与查询下推 | 仍按 BL-memory-p2-semantic-recall、BL-memory-p2-scale 触发 | 触发前先过 MEM-65 的逐段定位 |

### 15.9 要用户定的事

**2026-11-18 用户定**（[路线书决定 52](../post-anticorruption-roadmap/reference/decisions.md#decision-52) ④）：① 改为「退出自动召回、仍可显式查与原文查」，MEM-70 按此验；② 确认排批，P2-01～P2-05 合成独立的 [63A](../post-anticorruption-roadmap/reference/batches/63a.md)；③ 常驻层不设硬上限，§5.7 的 50～80 行改为可调整的参考值，按 token 计量；④ 仍按触发条件。下面是当时的问法，留作记录。

- ① **90 天没用的自动条目。** 现行是停用（`auto_disabled`）。推荐改为「退出自动召回、仍可显式查与原文查」，它改产品语义和条目状态合同，要用户定；不定则 MEM-70 按现行停用验。
- ② **P2 部分排批。** [决定 36](../post-anticorruption-roadmap/reference/decisions.md#decision-36) 定过「P2 不排批，测到问题才做」。本节依据 §15.1 已核实的代码缺口和 P0 对照结果，拟把 P2-01～P2-05 排进 31-2、62、63、64、76，P2-06 和语义、规模两项仍按触发；见 [决定 46](../post-anticorruption-roadmap/reference/decisions.md#decision-46)。
- ③ **常驻层大小。** §5.7 写的是热缓存约 50–80 行。推荐改为按 token 设上限、起步更小，由整理维持；改的是 §5.7 的数字，要用户定。
- ④ **主题导览的主人。** 试点触发前要定导览存在哪里、谁是写主人（Memory 的派生视图，还是交给文稿类插件）。

### 15.10 2026-11-20 Harness 与红队终校增补（[决定 57](../post-anticorruption-roadmap/reference/decisions.md#decision-57) ②、[决定 58](../post-anticorruption-roadmap/reference/decisions.md#decision-58) ②）

- **上游与窗口落点（[62 批](../post-anticorruption-roadmap/reference/batches/62.md) 窗口 B → [63A](../post-anticorruption-roadmap/reference/batches/63a.md) 消费）**：`AuthenticatedEnvelopes` 改 LRU（替换 FIFO）与 Host 按 scope 区间列记忆行（关闭 `BL-1072`／`BL-1073`）落入第 62 批窗口 B，供 63A-2 消费。
- **形成、去重、衰减与情景记忆（[63A-1／63A-2](../post-anticorruption-roadmap/reference/batches/63a.md)（现 [`116-3`](../post-anticorruption-roadmap/reference/batches/116.md#batch-116-item-3)、[`116-4`](../post-anticorruption-roadmap/reference/batches/116.md#batch-116-item-4)，决定 73））**：先按既定 T-061 拆分 `MemoryService`；修复 `sameText()` 去标点导致比较符/否定词语义反转误合并；新增结构化情景记忆（`context → action → verified outcome → applicability`）；移除 `MEMORY_TIDY` 对 LLM 语义去重的 `similarity >= 0.3` 字面二次过滤门；将 0.70 底部时间衰减升级为真实指数半衰期衰减；常驻层（`63A-3`）置于静态 KV-Cache 前缀区；Dreaming 整理改动与效果对照记入第 63 批 SIM 账本。
- **后台学习预算与频率上限（决定 57 ②／决定 58）**：形成每次工作最多一次提炼；Dreaming 每个范围每天最多一轮、每轮条目与模型用量有硬上限，触线即停（初始值开工时按 63 批样本核实）；整理结果默认只在记忆设置里一行摘要呈现。
