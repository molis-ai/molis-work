# SRV-8 · M2

[执行目录](../../spec.md#server-batch) · [服务端批总则](../server-batch.md#server-batch) · [上一批 SRV-7](srv-7.md) · [下一批 SRV-9](srv-9.md) · [执行规则](../execution-rules.md)

<a id="srv-8"></a>

> 2026-12-04 [决定 82](../decisions.md#decision-82) ②：首发（M1 `1.0.0`）要带自动更新，`SRV-8-A` 提前进发行批，现为 [`REL-4-D`](rel-4.md#rel-4-item-4)；本批留 `SRV-8-B` ∥ `SRV-8-C` 两项。下面 `SRV-8-A` 的原文留作出处，交付、前置与 Goal Prompt 以 [rel-4.md](rel-4.md) 为准。

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

M2 剩余两项外部用户运维兜底服务彼此完全独立、各等各的云服务账号条件（原 `SRV-8-A` 自动更新已按[决定 82](../decisions.md#decision-82) ② 移入 [`REL-4-D`](rel-4.md#rel-4-item-4) 随 M1 交付），拆成 **2 个互不等待的独立并行 PR（`SRV-8-B` ∥ `SRV-8-C`）**，哪项条件备齐哪项就能单独上线：

1. **`SRV-8-A` · Apple Silicon（`arm64`）自动更新与不打扰回退（独立并行 PR 1）**：后台静默下载新版，先用 [`REL-4-B`](rel-4.md#rel-4-item-2) 做的按需轻量 SQLite 热备＋APFS `clonefile` 零拷贝快照校验，校验通过后配合 `D-40` B 更新确认流温和提示「重启以完成更新（可延后）」——**若当前有助理或 Coding 任务正在运行，绝不弹窗抢焦点或强行重启打断任务**；万一有问题随时一键退回上一版（不恢复已拆除的重型升级连续性／回滚日志引擎）。
2. **`SRV-8-B` · 本机端到端加密的定时在线云备份与防误盖恢复（独立并行 PR 2）**：和 [`73-B`](73.md#batch-73-item-3) 手动换机包分开验证——按[决定 70](../decisions.md#decision-70)（`D-57`）采用 **SQLite 在线热备（`VACUUM INTO`／WAL 增量快照），全程绝不暂停或阻塞用户正在进行的本机写入**，在**本机端到端加密后再做增量上传**（云存储桶只见密文，平台也读不到用户明文），完整覆盖全分区（含 `"personal"` 个人空间、各分区平台主库及全部有状态插件统一的独立分区库 `<partition>/libraries/<uuid>.db`［`WAL + NORMAL`，零内置／沙箱分叉］）、记忆（**含遗忘墓碑防复活**）与角色（`126-2` 自定义外观本期暂停，恢复后再加，[决定 117](../decisions.md#decision-117)），**显式排除密钥／令牌、本地目录路径、可重建的总览／搜索索引及大体积 `observation.db`／`evaluation.db` 流水账**；往非空本机恢复前自动先拍本地快照防误盖。
3. **`SRV-8-C` · 默认关闭、先预览脱敏样例的可选崩溃上报（独立并行 PR 3）**：承接 [`REL-3-A`](rel-3.md#rel-3-item-1)与[决定 70](../decisions.md#decision-70)（`D-58` ⑤）的崩溃重启后温和反馈条，接入可选云端上报通道——**默认严格关闭（opt-in）**，意外闪退重启后温和提示「查看脱敏摘要并反馈／仅本地保留／忽略」（零强制遥测），用户想打开或上报之前先透明展示真实脱敏字段样例（绝不含密钥、隐私路径与聊天／文档正文），随时可一键关闭。

## 交付与前置

- **阶段／类型**：服务端；产品线（发布与长线运维 M2）；底层与架构
- **需求来源**：[C 端就绪 M2][CEND]、[BL-115][BL]、[决定 70](../decisions.md#decision-70)（`D-40` B/`D-56`/`D-57`/`D-58` ⑤/`C-12`；`BL-812` 已在 [`REL-3-B`](rel-3.md#rel-3-item-2) 收口）
- **前置／待决**：由用户发令开工并提供对应云账号（严守[决定 24](../decisions.md#decision-24)与 `D-56` 排在个人主力打磨之后）；三项互不等待，各自只等自身前置与账号条件。按[决定 66](../decisions.md#decision-66)、[决定 70](../decisions.md#decision-70)、[`112`](112.md)、[`113`](113.md) 与 `REL-2`：聚焦 `arm64` 单架构，在线备份经 `listPartitions()` + `partitionRoot()` 热备覆盖全分区主库与全部有状态插件独立分区库 `<partition>/libraries/<uuid>.db`（`WAL + NORMAL`，零内置／沙箱分叉）与 `portable` `personSettings`。
- **可并行项**：按[决定 86](../decisions.md#decision-86)，**`SRV-8-B` 与 `SRV-8-C` 在 `REL-5` 后 Day-1 即刻同步解锁**，彼此且与 `SRV-1`～`SRV-7` **100% 文件隔离完全并行**（原 `SRV-8-A` 已移入 [`REL-4-D`](rel-4.md#rel-4-item-4)）
- **UI 要求**：先定样：端到端加密在线备份／恢复与可选崩溃上报预览开关及温和反馈条（覆盖 `zh`/`en`/`ja` 中英日三语，零二元语言分支；自动更新提示定样已随 `REL-4-D` 移入 `rel-4.md`）
- **粒度**（2026-11-25 ＋ [决定 82](../decisions.md#decision-82) ② ＋ [决定 86](../decisions.md#decision-86)）：现留 **2 个互不等待的独立并行小 PR（`SRV-8-B` ∥ `SRV-8-C`）**，哪项云账号条件就绪哪项直接上线。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：切片为 **`SRV-8-B`**（Mode L / T0→T1，沿 `home-backup.ts` 单主人链 `62-1A → 73-B → REL-4-B → SRV-8-B` 紧接 `REL-4-B`/`REL-5`，独占 `home-backup.ts` 云端上传端＋加密备份 Worker/桶＋备份设置 UI）∥ **`SRV-8-C`**（Mode S/L / T0→T1，承接 `REL-3-A` 的 `host-log.ts` 接缝，独占可选崩溃上报客户端＋脱敏透明预览 UI＋零外发拒绝测试）；两张小 PR 均为 post-`REL-5` Day-1 零依赖并发，与 `SRV-1`～`SRV-7` 零冲突。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="srv-8-item-1"></a>`SRV-8-A` · `arm64` 自动更新、后台秒级副本彩排与防打断回退（**→ [`REL-4-D`](rel-4.md#rel-4-item-4)**，[决定 82](../decisions.md#decision-82)） | 衔接 [`REL-2`](rel-2.md) `arm64` 签名公证、[`REL-4-B`](rel-4.md#rel-4-item-2) 按需轻量 SQLite 热备＋APFS `clonefile` 零拷贝快照校验、[`REL-5`](rel-5.md)（M1 `1.0.0`）与 `D-40` B 全屏应用更新确认页，接入 Tauri `arm64` 更新器（过 `native-checks.mjs rust`）：后台下载并完成轻量快照核验后才提示可延后重启，**运行中有活跃 Agent／Coding 任务时绝不抢焦点或强行打断**，支持桌面二进制一键回退上一版（不恢复已拆除的重型休眠升级连续性／回滚日志引擎） | `REL-2`、`REL-4-B`、`REL-5`；更新源服务账号具备 |
| <a id="srv-8-item-2"></a>`SRV-8-B` · 本机端到端加密增量定时在线备份与防误盖恢复（独立并行小 PR） | 按[决定 70](../decisions.md#decision-70)（`D-57`）与 **[决定 84](../decisions.md#decision-84)（R-19）**直接复用 [`73-B`](73.md#batch-73-item-3)／[`REL-4-B`](rel-4.md#rel-4-item-2) 唯一快照原语 `apps/local-host/src/home-backup.ts` 的 **SQLite 在线热备流（`VACUUM INTO`／WAL 增量快照，绝不暂停或阻塞用户本机写入，零另造第三套快照器）**；经 `listPartitions()` + `partitionRoot()` 对个人空间（`<Home>/projects/personal/`，已随 `113-4` `D1-02` 消除旧 `personal-space/` 异形目录）、各项目分区主库与全部有状态插件统一的独立分区库 `<partition>/libraries/<uuid>.db`（`WAL + NORMAL`，零内置／外部双轨分叉）、记忆（保留遗忘墓碑防复活）、角色与 `portable:true` 设置（`126-2` 自定义外观本期暂停，恢复后再加，[决定 117](../decisions.md#decision-117)）做**本机端到端加密＋增量去重定时上传**（云桶仅存密文；显式排除密钥／令牌、本地目录路径、可重建的 `overview_projections`／搜索索引，且默认排除大体积 `observation.db`／`evaluation.db`）；恢复进非空 Home 前自动先拍本地快照，并与 [`73-B`](73.md#batch-73-item-3) 离线整份导出分开独立验收。界面从[整体设计](../../../../docs/design/whole-product/README.md)的 SRV-8 初版接着细化，不另起一版，确认后再写界面代码。 | [`73-B`](73.md#batch-73-item-3)、[`REL-4-B`](rel-4.md#rel-4-item-2)（`home-backup.ts` 单主人链）、[`111`](111.md)、[`112-2`](112.md#batch-112-item-2)、[`113`](113.md)、[`REL-5`](rel-5.md)；云备份服务账号具备 |
| <a id="srv-8-item-3"></a>`SRV-8-C` · 默认关闭、开启前透明预览脱敏样例的可选崩溃上报（独立并行 PR 3） | 复用 [`REL-3-A`](rel-3.md#rel-3-item-1)（含衔接 `113-6` `BLIND-01` 的 `desktop-host.log`）提供的本机脱敏日志与崩溃摘要，按[决定 70](../decisions.md#decision-70)（`D-58` ⑤）承接意外闪退重启后的温和反馈条（「查看脱敏摘要并反馈／仅本地保留／忽略」），实现**默认严格关闭（opt-in）、绝不强迫**的可选联网上报：开启或单次上报前均透明展示真实将发送的脱敏字段样例（附密钥、令牌、隐私裸路径与用户原文零外发拒绝测试），支持随时一键停用。界面从[整体设计](../../../../docs/design/whole-product/README.md)的 SRV-8 初版接着细化，不另起一版，确认后再写界面代码。 | [`REL-3-A`](rel-3.md#rel-3-item-1)、[`REL-5`](rel-5.md)；崩溃收集服务账号具备 |

<a id="review-2026-11-25"></a>

## 11-25 路线优化拍板（[决定 66](../decisions.md#decision-66)、[决定 70](../decisions.md#decision-70)、[`112`](112.md)、[`113`](113.md)、`#2307`）

- **拆为 `SRV-8-A` ∥ `SRV-8-B` ∥ `SRV-8-C` 三个互不等待的独立并行 PR（2026-11-25 用户拍板）**：消除原 Goal Prompt「全批一个 PR」与正文「三项各等各的服务条件」的自相矛盾。
- **本机端到端加密瘦身云备份 ＋ 自动更新不打断运行中 AI 任务（2026-11-25 用户拍板）**：在线备份先在本机端到端加密再增量上云（含记忆遗忘墓碑，排除密钥、本地路径、可重建索引及大体积观测／评测库，非空恢复先拍快照）；自动更新严守运行中任务零强行打断。
- **2026-11-28 瘦身对齐（[决定 70](../decisions.md#decision-70) `D-56`/`D-57`/`D-58` ⑤）**：`SRV-8-B` 在线备份落地 SQLite 在线热备（`VACUUM INTO`/WAL 增量快照）绝不阻塞本机写入；`SRV-8-C` 衔接 `REL-3-A` 闪退重启后的温和一键脱敏反馈条（默认关闭、绝不强迫）。

<a id="goal-prompt"></a>

## Goal Prompt

把下面对应那一段复制给执行该 PR 的会话。

### `SRV-8-A`（已退役迁移 → [`REL-4-D`](rel-4.md#rel-4-item-4)）

> 已按[决定 82](../decisions.md#decision-82) ② 整项移入发行批 [`REL-4-D`](rel-4.md#rel-4-item-4)；本节不再保留可执行 Goal Prompt，执行时请直接复制 [rel-4.md](rel-4.md#goal-prompt) 中 `REL-4-D` 的 Goal Prompt。

### `SRV-8-B`（独立并行小 PR：本机端到端加密增量定时在线备份与防误盖恢复）

```text
你在 Molis Work 仓库里推进路线书第 SRV-8 批的独立并行小 PR `SRV-8-B`「本机端到端加密增量定时在线备份与防误盖恢复」（post-REL-5 Day-1 即可与 SRV-8-C 及 SRV-1..7 并行启动，沿 home-backup.ts 单主人链紧接 REL-4-B）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-8.md 的 #srv-8-item-2 为准。

原需求：specs/archive/repository-anti-corruption/c-end-readiness.md；specs/slimming-and-unified-permissions/spec.md（D-57）

本 PR 交付：
1. `SRV-8-B` 定时在线备份与恢复（#srv-8-item-2）：确认加密备份与恢复定样（zh/en/ja 三语）；按决定 70（D-57）与决定 84（R-19）直接复用 73-B 唯一快照原语 apps/local-host/src/home-backup.ts 的 SQLite 在线热备流（VACUUM INTO／WAL 增量快照，绝不阻塞本机写入，零另造第三套快照器），经 listPartitions() + partitionRoot() 对全分区主库与全部有状态插件统一的独立分区库 <partition>/libraries/<uuid>.db（WAL + NORMAL，零内置／沙箱分叉）、记忆（保留遗忘墓碑）、角色与 portable:true 设置（126-2 自定义外观本期暂停，恢复后再加，决定 117）做本机端到端加密＋增量去重上传（云端仅存密文；显式排除密钥、令牌、本机目录路径、overview_projections／搜索索引及大体积 observation.db／evaluation.db），恢复进非空 Home 前自动先拍本地快照，并与 73-B 整份离线导出独立分开验收。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `SRV-8-C`（独立并行小 PR：默认关闭、开启前透明预览脱敏样例的可选崩溃上报）

```text
你在 Molis Work 仓库里推进路线书第 SRV-8 批的独立并行小 PR `SRV-8-C`「默认关闭、开启前透明预览脱敏样例的可选崩溃上报」（post-REL-5 Day-1 即可与 SRV-8-B 及 SRV-1..7 并行启动，承接 REL-3-A host-log.ts 接缝）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-8.md 的 #srv-8-item-3 为准。

原需求：specs/archive/repository-anti-corruption/c-end-readiness.md；specs/BACKLOG.md（BL-115）

本 PR 交付：
1. `SRV-8-C` 可选崩溃上报（#srv-8-item-3）：确认开启前透明预览开关与温和反馈条定样（zh/en/ja 三语）；按决定 70（D-58 ⑤）复用 REL-3-A 的本机脱敏日志与崩溃摘要，承接闪退重启后温和一键脱敏反馈条（「查看脱敏摘要并反馈／仅本地保留／忽略」），实现默认严格关闭（opt-in）、零强制遥测的可选崩溃上报，开启或上报前均展示真实脱敏字段样例，附密钥、令牌、隐私裸路径与用户正文零外发拒绝测试，支持随时一键停用。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[BL]: ../../../BACKLOG.md
[CEND]: ../../../archive/repository-anti-corruption/c-end-readiness.md
