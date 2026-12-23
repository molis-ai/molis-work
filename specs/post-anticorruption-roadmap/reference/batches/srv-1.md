# SRV-1 · 共同设计与对账

[执行目录](../../spec.md#server-batch) · [服务端批总则](../server-batch.md#server-batch) · [下一批 SRV-2](srv-2.md) · [执行规则](../execution-rules.md)

<a id="srv-1"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

M1（`1.0.0`，[REL-5](rel-5.md)）本机正式版发出之后（严守[决定 24](../decisions.md#decision-24)与[决定 70](../decisions.md#decision-70) `D-56`：`SRV-1`～`SRV-9` 严格排在个人主力打磨、[`113`](113.md) 与 `01～129`、[`132`](132.md) 收官之后），开工时间由你拍板，正式启动**个人多设备云同步**与**多人团队实时协作**。在真正部署线上服务和写大规模业务代码之前，本批作为 **`W0-S`（[决定 86](../decisions.md#decision-86)）**先把规矩一次定死（拆为 1 个 `<200` 行纯契约冻结 PR ＋ 1 个零代码对账与三语定样 PR，合入后立即同时解锁 `SRV-2-A` 与 `SRV-4`）：

1. **对清主干已有同步家底（`SRV-1-1`）**：核对主干已合入的个人同步底座（`#1877` + `#2223` + `#2231` + `#2260`）与 [`111`](111.md) 统一工作分区、[`112-2`](112.md#batch-112-item-2) 瘦身后 4 表 `Jelly`（日历＋极简笔记，零大块命令包与音视频）及 [`113-4`](113.md#batch-113-item-4)（全部有状态插件统一采用独立分区库 `<partition>/libraries/<uuid>.db` + `WAL + NORMAL` + 懒打开，零内置／沙箱分叉）完全对齐，并定清 `D-45` 服务端按套餐配额（配合 `113-6`/`113.1` 已彻底清除客户端 `100_000_000` 硬限）、事件驱动退避、正文秒同步＋大附件按需下载、新启用插件默认跟同步与可选独立口令端到端加密同步模型 Key 的公共口径。
2. **定死「按数据类型分层」的多人实时协作与访问协议（`SRV-1-2`）**：项目按「查看、编辑、管理」三档共享（权限判定统一经 `113-3` `UnifiedPermissionService`，**项目内的 Skill 与 Character 无版本号只留用最新版，其「谁能修改」权限直接映射到共享项目三档角色——默认仅创建者/管理员或显式授权成员可改、其他成员只读使用最新版防乱改**；严禁共享 `"personal"` 个人空间与私人连接凭据；按 `D-45` **共享项目默认仅启用项目技能**，不再默认暴露个人技能从而自然消除 V13 警告弹窗）；**`Pages` 等富文稿走成熟增量实时协同（支持多人在线光标、选区与 AI 基于所见版本写回，绝不搞「最后保存覆盖全文」），而待办、问题单、数据表行、日历日程等结构化业务表保持清晰的按行／按字段版本化因果同步（保留冲突双版本，绝不把 SQLite 关系表改写成不可直接查询的黑盒二进制团块）**。
3. **定清跨版本兼容（`SRV-1-3`）与团队记忆边界（`SRV-1-4`）**：遵守 `REL-4-A` 建立的轻量云同步协议兼容与 Postel 宽容读取规则，新服务必须接受上一版（`1.0.0`）客户端（不恢复已在 `113` 拆除的重型休眠升级连续性引擎）；定清团队记忆只采共享项目内获准来源，并按[决定 70](../decisions.md#decision-70)（`D-45`）赋予**发布者随时收回权**（收回后立即停止团队检索与使用，仅温和告知已看过的人无法物理抹除，彻底取消吓人的“永久不可撤回”二次弹窗），同步产出 `zh`/`en`/`ja` 三语同步／共享／冲突与实时协作定样切片。

## 交付与前置

- **阶段／类型**：服务端；产品线（同步、团队）；底层与架构共同设计
- **需求来源**：[个人同步][SYNC]、[同步基础][SYNCF]、[团队协作][TEAM]、[团队记忆][TMEM]、[主线第三片][MLN]、[BL-070][BL]、[决定 70](../decisions.md#decision-70)（`D-45`/`D-56`/`C-12`）
- **前置／待决**：由用户发令开工（严守[决定 24](../decisions.md#decision-24)与 `D-56`：排在个人主力打磨之后）；前置等 [`REL-5`](rel-5.md#rel-5)（M1 `1.0.0` 已发出并立下云同步协议基线）、`21` 的使用边界、[`111`](111.md)、[`112`](112.md) 与 [`113`](113.md)。**2026-11-25 用户已拍板定清分层协作协议大方向**（富文稿实时增量协同 CRDT ＋ 结构化关系表按行／字段版本化因果同步，零黑盒团块化）；同时清理原稿残留的已结项本机旧待决（决定 13 已作废，`60` Sessions 与 `47～83` 创作台均已在 M1 交付）。
- **可并行项**：[`SRV-8-B`](srv-8.md#srv-8-item-2)（加密在线备份）与 [`SRV-8-C`](srv-8.md#srv-8-item-3)（可选崩溃上报）可在 `REL-5` 后 Day-1 同步并行启动；本批合入后**立即同时解锁 [`SRV-2-A`](srv-2.md#srv-2-item-1) 与零代码设计批 [`SRV-4`](srv-4.md)**（不再等 `SRV-3-B`）
- **UI 要求**：先定样：同步（含决定 53 ⑧ 左下账户头像状态点与菜单行、按套餐配额与一键清理回收站／旧版入口）、共享三档权限、冲突双版本保留与多人实时共同编辑切片（同步覆盖 `zh`/`en`/`ja` 中英日三语）
- **粒度**（[决定 86](../decisions.md#decision-86) **`W0-S`** Wave-0 薄契约解耦）：拆为 **1 个 `<200` 行纯契约冻结 PR**（`packages/contracts/src/platform/{plugin-sync*,sync-transport}.ts`、`packages/plugin-sdk/src/sync-*.ts`，一次冻结 `Pages` 统一 `snapshot+delta` + 关系表按行／字段因果 + 三档 ACL 公共契约）＋ **1 个独立零代码定样与对账 PR**（`docs/design/srv-1-sync/` 与对账结论），为后续按单插件拆小 PR 的 `SRV-2-B`/`SRV-5-A`/`SRV-6-B` 铺平零碰撞轨道。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：定位为服务端阶段 **`W0-S`**（Mode P Wave-0）；切片为 `W0-S` 薄契约 PR（`<200L`，独占 `packages/contracts/src/platform/{plugin-sync*,sync-transport}.ts` + `packages/plugin-sdk/src/sync-*.ts`）∥ `SRV-1` 对账与 `docs/design/srv-1-sync/` 三语定样 PR（Mode S / Design，零业务代码）；合入后直接并行解锁 `SRV-2-A` 与 `SRV-4`。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="srv-1-item-1"></a>`SRV-1-1` · 主干个人同步实现与 UPP＋`112` 终态对账 | 对账 `main` 上已合入的个人同步底座（`#1877` + `#2223` + `#2231` + `#2260` + `44B` + [`110`](110.md)/[`111`](111.md)/[`112-2`](112.md#batch-112-item-2)/[`113-4`](113.md#batch-113-item-4)）：核清纯平台 `SyncSelection`（`owner_kind:"platform"`：`system.artifacts`、`system.shelf`、`system.characters`、`horizontal/plugin-studio`）与 **全部有状态插件统一独立分区库 `<partition>/libraries/<uuid>.db`（`WAL + NORMAL` + 懒打开，含 `112-2` 瘦身后 4 表 `Jelly` 与全量 20+ 插件，零内置／沙箱分叉）** 的同步范围；核实 `partition_plugins` 独立同步种类（V4）、`personSettings` `portable:true`（零密钥／裸路径出站 G5）、推送的发布版本按资产 UUID 上传下载与项目引用登记（[决定 72](../decisions.md#decision-72)）与休眠分区零唤醒拉取（`S-partition-wake-scope`）；对齐[决定 70](../decisions.md#decision-70)（`D-45`）：服务端按套餐配额（配合 `113-6`/`113.1` 已彻底清除客户端 `quota.ts:5` 及全仓 `100_000_000` 硬限）、一键清理回收站与旧版、事件驱动退避、正文秒同步＋大附件按需下载、新启用插件默认加入同步及可选独立口令端到端加密同步模型 Key | [`111`](111.md)、[`112-2`](112.md#batch-112-item-2)、[`113`](113.md)、[`REL-5`](rel-5.md) |
| <a id="srv-1-item-2"></a>`SRV-1-2` · 身份、三档访问与「富文稿协同＋关系表版本化」分层协作协议 | 定成员身份、项目「查看／编辑／管理」三档访问（权限判断统一收归 `113-3` `UnifiedPermissionService`，**同时承接 Skill 与 Character 无版本只用最新版后的「谁能修改」控制——默认项目所有者/管理员或显式授权成员可修改、其余成员只读使用最新版**，预留后续按插件／资产细化扩展点，不提前造复杂策略矩阵；严禁共享 `personal` 分区与私人凭据 R17；按[决定 70](../decisions.md#decision-70) `D-45` **共享项目默认仅启用项目技能**，不再默认暴露个人技能从而取消 V13 恐吓弹窗）、在途撤权即时阻断、离线重连与退出项目规则；**落定分层并发协议（[决定 84](../decisions.md#decision-84) R-19）**：① **一次冻结 `Pages` 统一快照＋增量（snapshot + delta）存储与线协议格式**，同时供 `SRV-2-B` 个人云同步与 `SRV-3-A` 多人实时协同共用（绝不让 `SRV-2-B` 先用旧全文快照、到 `SRV-3-A` 再改写）；② **一次冻结 `SRV-3` 与 `SRV-6` 增量分层边界**（`SRV-3-A` 落最小共享项目成员增删 API ＋ 单套三档 `UnifiedPermissionService` ACL 内核 ＋ 单套在途撤权通道，`SRV-6-A`/`SRV-6-C` 在此之上增量补邀请界面、项目讨论 IM 与被移出本机副本清理，零推倒重写）；`Pages` 等富文稿采用增量实时协同层（在线状态、光标／选区、AI 绑定所见版本写回防覆盖），`Todo`／`Dataset`／`Issues`／`Jelly` 等关系表保持按行／字段版本化因果同步与显式冲突保留，绝不破坏本机 SQLite 直接查询与索引能力。界面从[整体设计](../../../../docs/design/whole-product/README.md)的 SRV-2、SRV-3 初版接着细化，不另起一版，确认后再写界面代码。 | 共用本批前置 |
| <a id="srv-1-item-3"></a>`SRV-1-3` · 同步合同、Outbox 与 `1.0.0` 跨版本过渡兼容 | 定同步合同及持久化 Outbox（`BL-070`），遵守 `REL-4-A` Postel 宽容读取规则并直接对接 [`REL-4-C`](rel-4.md#rel-4-item-3) 冻结的唯一协议版本整数标记做跨版本协商（接受 `1.0.0` 客户端并守极简 `C-12` 冲突出口，不恢复已删的重型休眠升级连续性引擎，[决定 84](../decisions.md#decision-84) M-10），明确个人跨项目主线随后同步的边界 | 共用本批前置、[`REL-4-A`](rel-4.md#rel-4-item-1)、[`REL-4-C`](rel-4.md#rel-4-item-3)（[决定 84](../decisions.md#decision-84) M-10） |
| <a id="srv-1-item-4"></a>`SRV-1-4` · 团队记忆来源、发布者随时收回（`D-45`）与访问隔离边界 | 核清团队记忆仅采集共享项目内获准来源（严禁混入成员未发布的个人记忆与 `personal` 分区记忆 R15）；按[决定 70](../decisions.md#decision-70)（`D-45`）改为**发布者随时收回机制**（收回后立刻停止团队检索和使用，仅如实温和告知已看过的人无法物理抹除，彻底取消吓人的“永久不可撤回”二次确认弹窗），明确团队管理员维护边界，并完成本批全部三语交互定样切片 | 共用本批前置 |

<a id="review-2026-11-25"></a>

## 11-25 路线优化拍板（[决定 66](../decisions.md#decision-66)、[决定 70](../decisions.md#decision-70)、[`112-2`](112.md)、[`113`](113.md)、`#2307`）

- **定清「富文稿实时增量协同 ＋ 结构化关系表版本化因果同步」分层协议（2026-11-25 用户拍板）**：既满足 `Pages` 多人光标与人与 AI 实时共编不互盖，又保护 20 个插件 SQLite 关系表的本机查询与索引能力，杜绝一刀切黑盒二进制团块化。
- **清退已过时本机待决并对齐 M1 `1.0.0` 基线**：删除原 Goal Prompt 中已随 M1 交付的 Sessions／创作台旧待决，对齐 `112-2` 瘦身后 4 表 `Jelly`、`REL-4-A` 轻量云同步协议兼容及 `#2307` 三语定样。
- **2026-11-28 瘦身对齐（[决定 70](../decisions.md#decision-70) `D-45`/`D-56`/`BLIND-10..11`/`S13`）**：重申 `SRV` 严守[决定 24](../decisions.md#decision-24) 排在个人主力打磨之后；**严守 `BLIND-10` 已登录不锁本机红线**（登录仍为必需、云同步为可选增强，云令牌过期或断网仅暂停同步并温和提示、绝不触发 `leaveOldPage()` 锁死本机 SQLite）；对齐 `113-5` **`BLIND-11`/`S13`** 服务端 `server/src/sync/protocol.rs` 改造基线（命名空间统一为 `{ plugin_uuid, collection_id }` 并按 Postel 原则宽容忽略未知字段，零旧 5 键封闭签名/版本锁、零写热路径 `validate_schema` 触发器文本比对，3 处服务端 `100000000` 与 `524_288` 改服务端按套餐动态可配（客户端 `100_000_000` 硬限已于 `113.1` 彻底清零））；团队记忆发布改「**发布者随时收回**」取消永久锁死弹窗；共享项目默认仅启用项目技能取消 V13 恐吓弹窗；同步协议对齐按套餐服务端配额、事件驱动退避、正文秒同步＋大附件按需、新插件默认跟同步与可选独立口令端到端加密同步模型 Key；权限统一收口 `113-3` `UnifiedPermissionService`。

<a id="goal-prompt"></a>

## Goal Prompt

把下面整段复制给执行这一批的会话。

```text
你在 Molis Work 仓库里推进路线书第 SRV-1 批「共同设计与对账」（决定 86 W0-S Wave-0 解耦）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估：拆为 1 个 <200 行纯契约冻结 PR（packages/contracts/src/platform/{plugin-sync*,sync-transport}.ts + packages/plugin-sdk/src/sync-*.ts）＋ 1 个独立零代码对账与三语定样 PR（docs/design/srv-1-sync/），合入后立即并行解锁 SRV-2-A 与 SRV-4。交付、前置、可并行项和界面要求以本批文件 specs/post-anticorruption-roadmap/reference/batches/srv-1.md 为准；它和这段对不上时以它为准，并顺手改正这段。

服务端批：我没明确说开工之前，只做只读核查和设计（手册「服务端批」；按决定 24 与决定 70 D-56 严守 SRV 排在个人主力打磨之后），严禁私自部署线上服务或动真实账号。

原需求（行为与验收以它们为准）：specs/personal-cloud-sync/spec.md；specs/personal-cloud-sync/foundation.md；specs/personal-cloud-sync/plugin-replication.md；specs/team-collaboration/spec.md；specs/team-memory/spec.md；specs/work-mainline/spec.md；specs/BACKLOG.md

本批交付：
1. `SRV-1-1` 主干个人同步实现与 UPP＋112-2 瘦身后 4 表 Jelly＋113-4 全插件统一独立分区库 <partition>/libraries/<uuid>.db（WAL + NORMAL + 懒打开，零内置／沙箱分叉）终态对账，对齐决定 70 D-45（按套餐服务端配额［配合 113-6/113.1 已彻底清零客户端 100_000_000 硬限］、一键清回收站旧版、事件驱动退避、正文秒同步＋大附件按需、新插件默认跟同步、可选加密同步模型 Key）（#srv-1-item-1）
2. `SRV-1-2` 身份、项目三档访问（收归 113-3 UnifiedPermissionService，承接 Skill/Character 无版本只用最新版后的「谁能修改」权限映射［默认所有者/管理员或显式授权成员可改、其余只读用最新版］；严禁共享 personal 分区与私人凭据 R17；按 D-45 共享项目默认仅项目技能取消 V13 恐吓窗）及分层协作协议（按决定 84 R-19 一次冻结 Pages 统一 snapshot+delta 格式供 SRV-2-B 与 SRV-3-A 共用，并冻结 SRV-3 → SRV-6 增量分层边界；Pages 等富文稿走成熟实时增量协同带光标／AI 版本保护，待办／数据表／日历等关系表保持按行／字段版本化因果同步，严禁把 SQLite 表黑盒二进制化）（#srv-1-item-2）
3. `SRV-1-3` 同步合同、Outbox（BL-070）与直接对接 REL-4-C 唯一协议版本整数标记（决定 84 M-10）及 REL-4-A Postel 宽容读的 1.0.0 跨版兼容规则（不恢复重型休眠升级连续性引擎）（#srv-1-item-3）
4. `SRV-1-4` 团队记忆来源、按决定 70 D-45 改为发布者随时收回（收回即停检索使用，温和告知已看过的人无法物理抹除，取消“永久不可撤回”二次弹窗）与 R15 访问隔离设计，及同步／共享／冲突／实时共编三语（zh/en/ja）定样切片（同步状态置左下账户头像圆点与菜单行，决定 53 ⑧）（#srv-1-item-4）

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[BL]: ../../../BACKLOG.md
[MLN]: ../../../work-mainline/spec.md
[SYNC]: ../../../personal-cloud-sync/spec.md
[SYNCF]: ../../../personal-cloud-sync/foundation.md
[TEAM]: ../../../team-collaboration/spec.md
[TMEM]: ../../../team-memory/spec.md
