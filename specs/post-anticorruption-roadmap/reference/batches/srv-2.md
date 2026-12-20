# SRV-2 · 个人同步核心

[执行目录](../../spec.md#server-batch) · [服务端批总则](../server-batch.md#server-batch) · [上一批 SRV-1](srv-1.md) · [下一批 SRV-3](srv-3.md) · [执行规则](../execution-rules.md)

<a id="srv-2"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

主干里已有一套本机联调过的个人同步底座（`#1877`）。本批不推倒重写，而是按 [SRV-1](srv-1.md)（`W0-S`）冻结的契约与[决定 86](../decisions.md#decision-86) 推进：**先合 `SRV-2-A` 同步核心小 PR，再将 `SRV-2-B` 按平台集合与单个核心插件拆成互不重叠的独立小 PR 并行经 Merge Queue 合入**（严禁把多个插件扫进 1 个大 PR）：

1. **`SRV-2-A` · Rust/WASM 传输核心、防丢 Outbox、大附件断点续传与冲突双留底座（PR 1）**：补齐持久化发送队列（Outbox）、超过 256 KB 的大文件分块传输、丢回执或重启后接着传、离线撞车保留冲突双版本不互相吞；按[决定 70](../decisions.md#decision-70)（`D-45`）实行**服务端按套餐配额**（配合 `113-6`/`113.1` 已彻底清除客户端 `100_000_000` 硬限）、**事件驱动＋空闲退避**取代机械 15s 轮询、**正文即时秒同步＋大附件按需下载**；且**只要附件还没传完，界面绝不虚报「已全部同步」**。
2. **`SRV-2-B` · 首批纯平台集合＋核心 UPP 分区插件同步接入、左下头像三语状态与真实云端字节验收（PR 2）**：把成果库（`system.artifacts`）、置物架（`system.shelf`）以及待办、`Pages`（**直接消费 [`SRV-1-2`](srv-1.md#srv-1-item-2) 冻结的统一 snapshot+delta 格式，供 `SRV-3-A` 无缝复用，[决定 84](../decisions.md#decision-84) R-19**）、`Schedule`、`112-2` 瘦身后的 4 表 `Jelly`（日历＋极简笔记）、按需开启的 `Goals` 等接入线上云服务，按 `D-45` 让**新启用插件默认加入同步**（注：云端回收站及「一键清理回收站与旧版本」随云回收站本尊统一归 [`SRV-5-A`](srv-5.md#srv-5-item-1)，本步不提前空造，[决定 84](../decisions.md#decision-84) M-10），并严控上云边界——**明文密钥／令牌／本机目录路径／外部 AI 会话绝不上云（仅提供默认关闭、独立口令本机端到端加密同步模型密钥的可选项，严守 `C-02` 云端零明文），大体积工作记录库（`observation.db`）与评测库（`evaluation.db`）默认留本机不烧云配额，且记忆同步连同「遗忘墓碑」一起同步防止旧电脑反向复活已删记忆**。需要你做的：办正式部署与云账号；确认左下角账户头像同步状态圆点与菜单行的差异定样。

## 交付与前置

- **阶段／类型**：服务端；产品线（个人同步）；底层与架构
- **需求来源**：[个人同步][SYNC]、[同步基础][SYNCF]、[插件复制][SYNCP]、[决定 70](../decisions.md#decision-70)（`D-45`/`D-56`/`C-12`）
- **前置／待决**：由用户发令开工并提供云部署与账号条件（严守[决定 24](../decisions.md#decision-24)与 `D-56` 排在个人主力打磨之后）；前置等 [`SRV-1`](srv-1.md)、[`111`](111.md)、[`112-2`](112.md#batch-112-item-2)、[`113`](113.md)（`113-4` 全插件统一独立分区库 `<partition>/libraries/<uuid>.db` WAL 与 `113-6`/`113.1` 彻底清零客户端 `100_000_000` 硬限）与 [`REL-5`](rel-5.md)（M1 `1.0.0` 云同步协议基线）；涉及 `horizontal/account` 中央账号合同严守 `AGENTS.md` 红线（仅经 Auth 仓库同步脚本生成，不在 Work 侧私改）
- **可并行项**：[`SRV-4`](srv-4.md) 零代码设计、[`SRV-8-B`](srv-8.md#srv-8-item-2)／[`SRV-8-C`](srv-8.md#srv-8-item-3)；`SRV-2-A` 合入后即可并发开 `SRV-2-B` 各单插件小 PR、[`SRV-3-A`](srv-3.md#srv-3-item-1)（独占 `pages/` 协同与 Sync-Host 叠栈）及 [`SRV-5-A`](srv-5.md#srv-5-item-1)（其余约 15 插件单插件小 PR）
- **UI 要求**：复用 `SRV-1`；左下账户条头像状态圆点与菜单同步行（[决定 53](../decisions.md#decision-53) ⑧，不再占顶栏最右）及异常差异先定样，同步支持 `zh`/`en`/`ja` 中英日三语（零二元语言分支）
- **粒度**（[决定 86](../decisions.md#decision-86)）：① **`SRV-2-A`**（Mode C / L，单主人 Sync-Host 轨道小 PR，独占 `server/src/sync/*`、`apps/sync-worker/*`、`modules/sync-replication/*`、`apps/local-host/src/*sync*.ts`）；② **`SRV-2-B`**（Mode P，**按单插件与独立功能拆小 PR 并行**——1 个纯平台集合＋左下头像三语同步 UI 小 PR ＋ 核心 5 插件 `todo`/`pages`/`schedule`/`jelly`/可选 `goals` **每个插件 1 个独立小 PR**，严格只改 `plugins/native/<p>/src/{replication,sync-binding}*.ts`，借 Merge Queue 3–5 批量合入；严禁跨多插件大 PR）。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：`SRV-2-A`（Mode C/L / T1+rust，Sync-Host 单主人 Hub 链首站，后续 `SRV-3-A` 叠栈于此）→ `SRV-2-B` 拆为「纯平台集合＋左下同步状态 UI」1 小 PR ∥ 5 个核心插件各自 1 个独立小 PR（Mode P / T0→T1，目录完全隔离；注意 `pages` 同步小 PR 完成后再把 `plugins/native/pages/src/sync*.ts` 交接给 `SRV-3-A`）。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="srv-2-item-1"></a><a id="srv-2-item-2"></a>`SRV-2-A` · Rust/WASM 同步传输核心、Outbox、大附件分片断点续传与冲突双留底座（PR 1，合原第 1、2 项） | 在 `server/src/sync`、`apps/sync-worker`（过 `native-checks.mjs rust`）与 `modules/sync-replication` 补齐独立服务、账号衔接（守 `horizontal/account` 同步生成红线）、持久化 Outbox／回执与在途撤权；按[决定 70](../decisions.md#decision-70)（`D-45`）落定**服务端按套餐动态配额**（与 `113-6`/`113.1` 已彻底清零客户端 `100_000_000` 硬限配对）、**事件驱动＋空闲退避**取代 15s 机械轮询，以及**正文即时同步＋`>256 KiB` 大附件 R2 分片按需下载／断点续传**；离线冲突双版本完整保留，并强制「附件字节未全部就绪时绝不显示全部已同步」；同步线协议变更遵守 `REL-4-A` 轻量跨版兼容与极简 `C-12` 防损坏底线 | 共用本批前置 |
| <a id="srv-2-item-3"></a>`SRV-2-B` · 首批纯平台集合＋核心 UPP 分区插件接入、隐私／配额边界与真实云端字节往返验收（PR 2） | 接入首批纯平台集合（`system.artifacts`、`system.shelf`、`system.characters` 等 `owner_kind:"platform"`）与核心 UPP 分区插件（覆盖 `"personal"` 个人空间与项目分区：`Todo`、`Pages`［**[决定 84](../decisions.md#decision-84) R-19**：直接按 `SRV-1-2` 统一 snapshot+delta 格式落盘与同步，零二次改格式］、`Schedule`、`112-2` 瘦身后 4 表 `Jelly`、可选 `Goals` 等）；验证 `partition_plugins` 启用清单独立同步（V4，`S-sync-enablement-own-choice`）、按[决定 70](../decisions.md#decision-70)（`D-45`）实现**新启用插件默认加入同步**、以及默认关闭的**独立口令端到端加密同步模型密钥可选项**（严守 `C-02` 云端永不见明文密钥；**[决定 84](../decisions.md#decision-84) M-10**：「一键清理回收站与旧版本」移交云回收站本尊 [`SRV-5-A`](srv-5.md#srv-5-item-1) 一步交付）；验证 `personSettings` `portable:true`、两台设备离线并发推送时引用按（资产 UUID 所属原件，目标分区）确定、只算一份，产物按资产 UUID 上传下载（[决定 72](../decisions.md#decision-72)）、拉取写入休眠分区零唤醒只标 `dirty = 1`（`S-partition-wake-scope`）；**焊死不上云禁区与墓碑规则**（明文密钥／令牌／本机目录路径／`60` 外部会话绝不出站 G5，`observation.db` 与 `evaluation.db` 默认纯本机不进云同步，记忆遗忘墓碑同步传播防旧端反向复活）；落地左下账户头像三语同步状态并在真实线上服务完成成果库文件字节往返验收。界面从[整体设计](../../../../docs/design/whole-product/README.md)的 SRV-2 初版接着细化，不另起一版，确认后再写界面代码。 | `SRV-2-A` 合入且线上服务／账号就绪 |

<a id="review-2026-11-25"></a>

## 11-20 衔接与 11-25 路线优化拍板（[决定 53](../decisions.md#decision-53) ⑧、[决定 66](../decisions.md#decision-66)、[决定 70](../decisions.md#decision-70)、[`112-2`](112.md)、[`113`](113.md)、`#2307`）

- **拆为 `SRV-2-A`（Rust/WASM 传输＋大附件续传＋冲突双留）→ `SRV-2-B`（核心平台与 UPP 插件接入＋真实云端字节验收）串行 2 PR（2026-11-25 用户拍板）**：避免 Rust Worker 与多业务包改动互相牵扯。
- **严控上云范围 ＋ 记忆遗忘墓碑跨端同步（2026-11-25 用户拍板）**：明确 `observation.db`／`evaluation.db` 留本机不耗云存储额度，记忆遗忘墓碑跨设备同步防止旧电脑把已忘内容重新推回。
- **2026-11-28 瘦身对齐（[决定 70](../decisions.md#decision-70) `D-45`/`D-56`/`BLIND-10..11`/`S13`）**：**严守 `BLIND-10` 已登录不锁本机**（登录仍为必需，云同步令牌过期或断网仅暂停同步并温和提示、绝不锁死本机 SQLite 且 `focus` 鉴权节流 ≥60s）；直接衔接 `113-5` **`BLIND-11`/`S13`** Rust `server/src/sync/protocol.rs` 命名空间 `{ plugin_uuid, collection_id }`（Postel 宽容读未知字段、零写热路径 `validate_schema` 触发器文本比对，替换服务端 3 处 `100000000` 与 `524_288` 为按套餐动态配额并配对客户端于 `113.1` 彻底清零的 `100_000_000` 硬限）；事件驱动＋空闲退避替代 15s 机械轮询、正文即时同步＋大附件按需下载、新启用插件默认加入同步、一键清理回收站与旧版本，以及默认关闭的独立口令端到端加密同步模型 Key 可选项（严守 `C-02`）。
- 同步状态按决定 53 ⑧ 固定在账户条头像圆点＋账户菜单状态行，覆盖 `zh`/`en`/`ja` 三语。

<a id="goal-prompt"></a>

## Goal Prompt

把下面对应那一段复制给执行该 PR 的会话。

### `SRV-2-A`（PR 1：Rust/WASM 同步传输核心、Outbox、大附件断点续传与冲突双留底座）

```text
你在 Molis Work 仓库里推进路线书第 SRV-2 批的 Sync-Host 核心小 PR `SRV-2-A`「Rust/WASM 同步传输核心、Outbox、大附件分片断点续传与冲突双留底座」（Sync-Host 单主人链首站，后续 SRV-3-A 叠栈于此；合入即解锁 SRV-2-B 与 SRV-5-A 单插件小 PR）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估（按单职责小 PR 交付，严禁把多插件接入混入传输底座 PR）。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-2.md 的 #srv-2-item-1 为准。

服务端批：我没明确说开工前只做只读核查和设计（严守决定 24 与决定 70 D-56 排在个人主力打磨之后）；严禁在 Work 侧手改 horizontal/account（须经 Auth 同步脚本）；Rust/WASM 必过 native-checks.mjs rust，同步线协议演进遵守 REL-4-A 轻量跨版兼容与极简 C-12 底线。

原需求：specs/personal-cloud-sync/spec.md；specs/personal-cloud-sync/foundation.md

本 PR 交付：
1. `SRV-2-A` 同步传输、Outbox 与大附件冲突底座（#srv-2-item-1）：补齐独立服务、Outbox／回执、在途撤权、按决定 70 D-45 落地服务端按套餐配额（配合 113-6/113.1 已彻底清零客户端 100_000_000 硬限）、事件驱动＋空闲退避（取代 15s 机械轮询）、正文即时同步＋>256 KiB 大附件 R2 分片按需下载／断点续传与离线冲突双版本保留，焊死「附件未全部传完不得显示全部已同步」。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `SRV-2-B`（按单插件与平台集合拆独立小 PR 并行，不再扫成一个大 PR）

```text
你在 Molis Work 仓库里推进路线书第 SRV-2 批 `SRV-2-B`「首批纯平台集合＋核心 UPP 分区插件接入、隐私／配额边界与真实云端字节往返验收」。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估，严格按决定 86 拆成互不重叠的独立小 PR 并行经 Merge Queue 合入：① 1 个纯平台集合（system.artifacts/shelf/characters）＋左下账户条三语同步状态 UI 与线上字节往返验收小 PR；② Todo、Pages、Schedule、Jelly（112-2 瘦身 4 表）、可选 Goals 各 1 个单插件独立小 PR（严格只改 plugins/native/<p>/src/{replication,sync-binding}*.ts；严禁跨插件扫进 1 个大 PR）。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-2.md 的 #srv-2-item-3 为准。

原需求：specs/personal-cloud-sync/spec.md；specs/personal-cloud-sync/plugin-replication.md

本组小 PR 交付：
1. `SRV-2-B` 首批核心集合接入与线上字节验收（#srv-2-item-3）：先确认左下账户条头像状态点与菜单同步行差异定样（决定 53 ⑧，zh/en/ja 三语）；接入 system.artifacts、system.shelf、system.characters 及 Todo、Pages（按决定 84 R-19 直接采用 SRV-1-2 统一 snapshot+delta 格式供 SRV-3-A 复用）、Schedule、112-2 瘦身后 4 表 Jelly、可选 Goals 等分区集合，按决定 70 D-45 落实新启用插件默认加入同步及默认关闭的独立口令端到端加密同步模型密钥可选项（严守 C-02 云端零明文；一键清理回收站与旧版本按决定 84 M-10 移交 SRV-5-A 随云回收站交付）；验 partition_plugins V4、personSettings portable:true、推送引用按原件与目标分区确定只算一份、产物按资产 UUID 上传下载（决定 72） 与休眠分区零唤醒拉取；严守明文密钥／令牌／本地目录／外部会话零出站（G5）、observation.db 与 evaluation.db 默认留本机不同步、记忆遗忘墓碑跨端同步防旧端复活，并在真实部署服务上完成成果库附件完整字节往返验收。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[SYNC]: ../../../personal-cloud-sync/spec.md
[SYNCF]: ../../../personal-cloud-sync/foundation.md
[SYNCP]: ../../../personal-cloud-sync/plugin-replication.md
