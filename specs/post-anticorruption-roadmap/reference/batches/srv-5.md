# SRV-5 · 个人同步完整交付

[执行目录](../../spec.md#server-batch) · [服务端批总则](../server-batch.md#server-batch) · [上一批 SRV-4](srv-4.md) · [下一批 SRV-6](srv-6.md) · [执行规则](../execution-rules.md)

<a id="srv-5"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

[SRV-2](srv-2.md) 先把核心传输与首批插件跑通后，本批按[决定 86](../decisions.md#decision-86) **彻底告别跨 15～20 插件的大 PR**：把 **`SRV-5-A` 拆成「每 1 个剩余插件 1 个独立小 PR ＋ 整项目复制/云回收站 1 个小 PR ＋ 外部公开 SDK 插件同步验证 1 个小 PR」**并行经 Merge Queue 快合（与 **`SRV-3`** 及 **`SRV-6-A`** 并发推进，不碰 `pages/` 与 `server/src/im/*`），随后由 **`SRV-5-B`** 完成正式云环境演练与双真机验收：

1. **`SRV-5-A` · 剩余约 15 个平等 UPP 插件（单插件小 PR 并行）＋ 外部公开 SDK 插件同步 ＋ 整项目复制／云回收站（叠在 `SRV-3-A` 后）**：把 `SRV-2-B` 核心插件与 `SRV-3-A` `pages/` 之外的剩余约 15 个平等 UPP 插件（含 `Dataset`、`PPT`、`Images`、`Cognia`、`Feed`、灵光、`Coding` 会话只读历史、创作台生成插件与仅装公开 SDK 的外部插件，统一走单 `ExtensionHost` 与独立分区库 `<partition>/libraries/<uuid>.db`）按 **1 插件 1 小 PR 并行**与个人跨项目主线全部接齐，按[决定 70](../decisions.md#decision-70)（`D-45`）做到**新启用插件默认加入同步、服务端按套餐配额（配合 `113-6`/`113.1` 已彻底清零客户端 `100_000_000` 硬限）、事件驱动＋空闲退避、正文即时同步＋大附件按需下载、一键清理回收站与旧版本，以及默认关闭的可选独立口令端到端加密同步模型密钥**；**整项目一键复制与误删进云回收站恢复**（`apps/local-host/src/runtime-project-copy.ts` 引用 `./plugin-sync-authority.js`，按[决定 86](../decisions.md#decision-86) 叠在 `SRV-3-A` 后作为独立小 PR 零碰撞落地；`"personal"` 个人空间受保护永不可删）；严守**本地优先零阻断**——云端配额满或开启「只读止损」维护时，本机新建与编辑 100% 照常顺滑进行（仅在左下账户菜单温和提示暂缓上传）；换到第二台电脑打开含代码文件夹的项目时，已同步内容立即可看，并一键温和引导关联这台电脑上的本地目录（绝不报错闪退，拉取同步也绝不自动唤醒跑命令）。
2. **`SRV-5-B` · 正式云服务配额告警／配对备份只读止损演练与两台真实 Apple Silicon Mac 跨版本验收（PR 2）**：在正式线上环境验证按套餐动态空间限额、告警、D1+R2 成对一致备份恢复演练与只读止损开关，并用**两台真实 Apple Silicon（`arm64`）Mac**（覆盖 `1.0.0` 与新版跨版本客户端）实测换机无缝接着干、大附件按需拉取与损坏断点重传及冲突历史保留。需要你做的：在 `SRV-5-A` 确认同步异常与项目回收站差异定样；在 `SRV-5-B` 准备两台真实 Mac 与正式云账号环境。

## 交付与前置

- **阶段／类型**：服务端；产品线（个人同步收官）；底层与架构
- **需求来源**：[个人同步][SYNC]、[插件复制][SYNCP]、[主线第三片][MLN]、[决定 70](../decisions.md#decision-70)（`D-45`/`D-56`/`C-12`）
- **前置／待决**：由用户发令开工（严守[决定 24](../decisions.md#decision-24)与 `D-56` 排在个人主力打磨之后）；前置等 [`SRV-2-A`](srv-2.md#srv-2-item-1)（与 `SRV-2-B` 对应基础）、[`122-3`](122.md#batch-122-item-3)（原 `64-3`，跨项目主线视图）、[`111`](111.md)、[`112-2`](112.md#batch-112-item-2)、[`113`](113.md) 与 [`REL-5`](rel-5.md)（`1.0.0` 跨版本基准）——**不依赖 `SRV-3` 或 `SRV-4`**；`SRV-5-B` 另需两台真实 `arm64` Mac 与正式云环境具备
- **可并行项**：按[决定 86](../decisions.md#decision-86)，**`SRV-5-A` 的剩余约 15 插件单插件小 PR 与 [`SRV-3`](srv-3.md)、[`SRV-4`](srv-4.md)、[`SRV-6-A`](srv-6.md#srv-6-item-1) 及 [`SRV-8-B`](srv-8.md#srv-8-item-2)／[`SRV-8-C`](srv-8.md#srv-8-item-3) 100% 并行**（严格不碰 `plugins/native/pages/` 与 `server/src/im/*`）；仅 **`apps/local-host/src/runtime-project-copy.ts`／云回收站小 PR 须排在 [`SRV-3-A`](srv-3.md#srv-3-item-1) 之后**（避免与 Sync-Host Hub 中的 `plugin-sync-authority.ts` 冲突）
- **UI 要求**：复用 `SRV-1`、`SRV-2`（决定 53 ⑧ 左下账户条同步入口）；同步配额满／只读止损非阻断提示、一键清理回收站与旧版、可选端到端加密同步模型 Key 开关、换电脑绑定本地目录引导与项目复制／回收站差异在 `SRV-5-A` 对应功能小 PR 先定样，同步覆盖 `zh`/`en`/`ja` 中英日三语
- **粒度**（[决定 86](../decisions.md#decision-86) 彻底替代旧「合为 1 个高内聚 PR」切法）：① **`SRV-5-A` 按单插件＋独立功能拆成多张独立小 PR 并行经 Merge Queue 合入**——剩余约 15 个插件（不碰 `SRV-2-B` 已覆盖核心插件与 `SRV-3-A` 独占的 `pages/`）**每 1 个插件 = 1 个独立小 PR**（Mode P，严格只改 `plugins/native/<p>/src/{replication,sync-binding}*.ts`；严禁把 15～20 个插件扫进 1 个巨型 PR）＋ 1 个独立小 PR 负责整项目复制／云回收站／接管自 `SRV-2-B` 的一键清理回收站旧版与换机绑目录引导（**叠在 `SRV-3-A` 后**，独占 `apps/local-host/src/runtime-project-copy.ts` 与回收站 UI）＋ 1 个独立小 PR 负责公开 SDK 外部插件同步验证与个人主线同步；② **`SRV-5-B`**（Mode C，线上运维演练与双真机验收小 PR）。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：切片为约 15 张**单插件独立小 PR**（Mode P / T0→T1，目录 100% 隔离、Merge Queue 3–5 批量合入，与 `SRV-3`/`SRV-4`/`SRV-6-A` 完全并发，不碰 `pages/` 与 `server/src/im/*`）∥ 1 张外部公开 SDK 插件验证与个人主线同步小 PR（Mode S / T1）＋ 1 张**叠在 `SRV-3-A` 后的**项目复制／云回收站／换机引导小 PR（Mode L / T1，因 `runtime-project-copy.ts` 依赖 `plugin-sync-authority.ts`）→ 1 张 `SRV-5-B` 双真机／运维验收 PR（Mode C）。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="srv-5-item-1"></a><a id="srv-5-item-2"></a><a id="srv-5-item-4"></a>`SRV-5-A` · 剩余约 15 个平等 UPP 插件（不碰 `pages/`，1 插件 1 小 PR 并行）＋ 公开 SDK 外部插件同步 ＋ 整项目复制／云回收站（叠在 `SRV-3-A` 后，合原第 1、2、4 项代码） | **按[决定 86](../decisions.md#decision-86) 按单插件与独立功能拆成独立小 PR 并行经 Merge Queue 快合（彻底禁止跨 15～20 插件大 PR）**：① **剩余约 15 个平等 UPP 分区插件接入（每 1 个插件 1 张独立小 PR，严格只改 `plugins/native/<p>/src/{replication,sync-binding}*.ts`，不碰 `SRV-2-B` 已完成核心插件与 `SRV-3-A` 独占的 `plugins/native/pages/`）＋ 公开 SDK 外部插件与个人主线独立小 PR**：与 `SRV-2-B` 合流后完成全部 **20+ 平等 UPP 分区插件（均统一采用独立分区库 `<partition>/libraries/<uuid>.db` + `WAL + NORMAL` + 懒打开，零内置／外部双轨分叉）**、纯平台 `system.*` 集合（继续保持 `observation.db`/`evaluation.db` 留本机、记忆遗忘墓碑跨端同步）与个人主线同步声明，逐项列清覆盖与边界（含 `"personal"` 与项目分区、`partition_plugins` V4、推送的发布版本与引用登记（决定 72）、接收不自动启动插件且不自动跑命令）；按[决定 70](../decisions.md#decision-70)（`D-45`）全量贯彻**新启用插件默认加入同步**、**事件驱动＋空闲退避**、**正文即时同步＋大附件按需下载**、**服务端按套餐动态配额**（配对 `113-6`/`113.1` 已彻底清零客户端 `100_000_000` 硬限）及**默认关闭的独立口令端到端加密同步模型密钥可选项**（守 `C-02`）；用仅依赖公开 `contracts`/`plugin-sdk` 的独立外部插件按 100% 同一套统一流程（唯一 `plugin_uuid`、独立分区库、单 `ExtensionHost`、零运行期签名）验证安装、同步、停用与重新发现；② **整项目复制、云回收站与无阻断体验（独立小 PR，须叠在 [`SRV-3-A`](srv-3.md#srv-3-item-1) 后防与 `plugin-sync-authority.ts` 碰撞，独占 `apps/local-host/src/runtime-project-copy.ts` 与回收站 UI，含承接原 `SRV-2-B` 的一键清理回收站，[决定 84](../decisions.md#decision-84) M-10）**：实现整项目复制（按[决定 72](../decisions.md#decision-72) ① 与 [`111-1`](111.md#batch-111-item-1) ⑥，整项目复制照常带上项目内已登记的资产引用，无旧 `push_upstream` 静态账本）、项目删除回收站恢复与**一键清理回收站及旧版本释放空间**（`"personal"` 保留分区受 `S-personal-partition-reserved` 保护禁入回收站）、大对象损坏／丢回执断点恢复与冲突双方历史保留；**焊死本地优先零阻断与跨机目录引导**（云配额满或只读止损时本机读写 100% 畅通、仅左下菜单温和提示；第二台 Mac 缺本地工作目录时平滑展示已同步记录并提供一键关联本机目录入口）。界面从[整体设计](../../../../docs/design/whole-product/README.md)的 SRV-2 初版接着细化，不另起一版，确认后再写界面代码。 | 约 15 插件与公开 SDK 小 PR：共用本批前置（不依赖 `SRV-3`）；整项目复制／云回收站小 PR：另等 [`SRV-3-A`](srv-3.md#srv-3-item-1) |
| <a id="srv-5-item-3"></a><a id="srv-5-item-5"></a>`SRV-5-B` · 正式云环境限额告警／配对备份只读止损演练与双真实 Apple Silicon Mac 跨版本工作接续验收（PR 2，合原第 3、4、5 项实测） | ① **双真实 `arm64` Mac 跨版本与故障验收**：在两台真实 Apple Silicon Mac 上验证跨版本客户端（含 `1.0.0` ↔ 当前版）、个人主线顺序、换电脑关联目录接着工作、正文秒同步与大附件按需下载／损坏重传及离线冲突双历史恢复；② **正式线上运维兜底演练**：在正式环境验证真实按套餐动态存储限额与负载、超额／异常告警与一键清理回收站旧版、D1 与 R2 成对一致性数据备份、紧急「只读止损」开关（核实本机干活零阻断）及完整恢复演练，正式环境实测证据与本机模拟证据严格分开记账 | `SRV-5-A` 合入且两台真实 `arm64` Mac／正式云环境具备 |

<a id="review-2026-11-25"></a>

## 11-25 路线优化拍板（[决定 66](../decisions.md#decision-66)、[决定 70](../decisions.md#decision-70)、[`112-2`](112.md)、[`113`](113.md)、`#2307`）

- **拆为 `SRV-5-A`（全量插件＋回收站＋无阻断恢复代码）→ `SRV-5-B`（线上备份止损演练＋两台真实 `arm64` Mac 跨版本验收）串行 2 PR（2026-11-25 用户拍板）**。
- **焊死「本地优先零阻断 ＋ 换电脑温和引导绑目录」（2026-11-25 用户拍板）**：云空间满或服务端只读止损绝不锁死本机编辑；换第二台 Mac 打开代码／资料目录项目时立即可读已同步内容并一键绑本机文件夹，拉取绝不自动执行命令。
- **2026-11-28 瘦身对齐（[决定 70](../decisions.md#decision-70) `D-45`/`D-56`/`BLIND-10..11`/`S13`）**：**严守 `BLIND-10` 已登录永不锁本机**（登录仍为必需，令牌过期/断网/配额满/只读止损均绝不锁死本机 SQLite）；直接衔接 `113-5` **`BLIND-11`/`S13`** 服务端 `{ plugin_uuid, collection_id }` 宽容协议、动态套餐配额（配对已于 `113.1` 彻底清零的客户端 `100_000_000` 硬限与服务端 3 处 `100000000` 硬编码）及全员统一外部插件同步（统一单 `ExtensionHost` + `<partition>/libraries/<plugin_uuid>.db`，零旧「沙箱插件」双轨）；贯彻一键清理回收站与旧版本、事件驱动＋空闲退避、正文即时同步＋大附件按需下载、新插件默认加入同步与可选独立口令端到端加密同步模型 Key（严守 `C-02`）。

<a id="goal-prompt"></a>

## Goal Prompt

把下面对应那一段复制给执行该 PR 的会话。

### `SRV-5-A`（按单插件＋独立功能拆小 PR 并行，严禁 15～20 插件大 PR）

```text
你在 Molis Work 仓库里推进路线书第 SRV-5 批 `SRV-5-A`「剩余约 15 个平等 UPP 插件（不碰 pages/，1 插件 1 小 PR 并行）＋ 公开 SDK 外部插件同步 ＋ 整项目复制／云回收站（叠在 SRV-3-A 后）」。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估，严格按决定 86 拆成独立小 PR 并行经 Merge Queue 快合：① 剩余约 15 个插件（不含 SRV-2-B 核心插件与 SRV-3-A 独占的 pages/）每 1 个插件 1 个独立小 PR（严格只改 plugins/native/<p>/src/{replication,sync-binding}*.ts，与 SRV-3、SRV-4、SRV-6-A 100% 并行）；② 1 个独立小 PR 做公开 SDK 外部插件同步验证与个人主线同步；③ 1 个独立小 PR 做整项目复制／云回收站／一键清理旧版与换机绑目录引导（叠在 SRV-3-A 之后，因 runtime-project-copy.ts 引用 plugin-sync-authority.ts）。严禁把 15～20 个插件扫进 1 个大 PR。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-5.md 的 #srv-5-item-1 为准。

服务端批：我没明确说开工前只做只读核查和设计（严守决定 24 与决定 70 D-56 排在个人主力打磨之后）；Rust 改动必过 native-checks.mjs rust，同步线协议演进遵守 REL-4-A 轻量跨版兼容与极简 C-12 底线。

原需求：specs/personal-cloud-sync/spec.md；specs/personal-cloud-sync/plugin-replication.md；specs/work-mainline/spec.md

本组小 PR 交付：
1. `SRV-5-A` 个人同步收口（#srv-5-item-1）：先确认异常／配额提示、一键清理回收站旧版、可选端到端加密同步模型 Key 开关、换机绑目录引导与项目复制／回收站差异定样（zh/en/ja 三语）；补齐剩余约 15 个平等 UPP 分区插件（统一采用独立分区库 <partition>/libraries/<uuid>.db WAL + NORMAL + 懒打开，零内置／外部双轨分叉）、个人主线及仅装公开 SDK 的外部插件统一同步，按决定 70 D-45 贯彻新启用插件默认加入同步、事件驱动＋空闲退避、正文即时同步＋大附件按需下载、服务端按套餐配额（配对 113-6/113.1 已彻底清零客户端 100_000_000 硬限）与可选独立口令加密同步模型 Key（严守 C-02）；在叠于 SRV-3-A 后的小 PR 实现整项目复制（按决定 72 ① 与 111-1 ⑥ 照常带上已登记资产引用，无旧 push_upstream 静态账本）、回收站与恢复＋一键清理旧版（保护 personal 分区禁删）、损坏断点恢复与冲突双历史；焊死云配额满或只读止损时本机读写 100% 零阻断（仅左下菜单温和提示）及换电脑一键绑定本地目录引导（拉取绝不自动启动插件或跑命令）。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `SRV-5-B`（正式云环境配额告警／配对备份只读止损演练与双真实 Mac 跨版本验收）

```text
你在 Molis Work 仓库里推进路线书第 SRV-5 批的线上验收小 PR `SRV-5-B`「正式云环境限额告警／配对备份只读止损演练与双真实 Apple Silicon Mac 跨版本工作接续验收」（纯证据与运维演练小 PR，不阻塞并行代码泳道）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-5.md 的 #srv-5-item-3 为准。

原需求：specs/personal-cloud-sync/spec.md

本 PR 交付：
1. `SRV-5-B` 线上运维演练与双真机收官验收（#srv-5-item-3）：在两台真实 Apple Silicon（arm64）Mac 上完成 1.0.0 与当前跨版本客户端同步、主线顺序、换机关联目录接续、大附件损坏恢复与冲突历史验收；在正式云环境完成真实限额负载、告警、D1+R2 配对一致备份恢复演练与只读止损（核实本机读写零阻断），线上真实证据与本机模拟严格分列。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[MLN]: ../../../work-mainline/spec.md
[SYNC]: ../../../personal-cloud-sync/spec.md
[SYNCP]: ../../../personal-cloud-sync/plugin-replication.md
