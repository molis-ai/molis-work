# 服务端批详情

[执行目录](../spec.md) · [参考分类](../spec.md#reference)

<a id="server-batch"></a>

## 服务端批（SRV）

要服务端（账号、云上存储与转发、部署、运维和费用）的需求独立成这一批，排在 01～129 和 [131](batches/131.md) 总验收及 M1（[发行批](release-batch.md#release-batch) `REL-5` `1.0.0`）发出之后（用户 2026-11-03 定，2026-11-25 校准，2026-11-28 决定 70 同步）：个人云同步、团队协作首版、团队记忆和 M2（端到端加密在线备份、默认关闭可选崩溃上报；自动更新 2026-12-04 按[决定 82](decisions.md#decision-82)提前进发行批，现为 `REL-4-D`）。以后再有要服务端的需求，也加进这一批，片号接着往下编。

- **什么时候开工由你定**（[决策记录](decisions.md#section-7)第 24 项）：部署正式服务、开真实账号、承担费用都只能你办。开工前这一批不占写手和机器额度，01～128 不等它；各片的前置写在表里，在 M1（[发行批](release-batch.md#release-batch) `REL-5` `1.0.0`）发出之后启动。
- **合同在 M1 之后加**：Manifest 里的同步声明、同步与团队的动作和数据合同，都按[合同变更流程](../../../docs/system/CONTRACT-CHANGES.md)及 `REL-4-A` 的 `U5` 轻量过渡规则加、带 Postel 宽容读取兼容，协议接受上一版（`1.0.0`）客户端（按[决定 69](decisions.md#decision-69)/[决定 70](decisions.md#decision-70)已取消历史 `golden-homes/1.0.0` 金样与重型 `U1` 升级链，守极简 `C-12` 底线）；不为赶 M1 提前冻结（用户 2026-11-03 定）。合同照[轨道与冲突规则](tracks.md#section-5)规则 1 排队。
- **批内顺序与 [决定 86](decisions.md#decision-86) 小 PR 并发架构（`W0-S` 解耦 ＋ 消除假串行 ＋ 按单插件拆小 PR）**：每批开工前须先过[决定 86](decisions.md#decision-86) Step-0 批前拆解与模式评估，**严禁把 15～20 个插件扫进 1 个巨型 PR**。
  - **`W0-S`（[`SRV-1`](batches/srv-1.md)）**：`REL-5` 后首开，一次冻结 `Pages` 统一 `snapshot+delta`、关系表按行／字段因果同步与三档 ACL 公共契约（`packages/contracts/src/platform/{plugin-sync*,sync-transport}.ts`、`packages/plugin-sdk/src/sync-*.ts`）及 `docs/design/srv-1-sync/` 定样；合入后**立即解锁 `SRV-4`**（零代码设计定稿，不再等 `SRV-3-B`！）。
  - **独立 Day-1 并发轨（`REL-5` 后立刻可开）**：**`SRV-8-B`**（`home-backup.ts` 加密在线备份，叠在 `REL-4-B` 后）与 **`SRV-8-C`**（`host-log.ts` 可选崩溃上报，叠在 `REL-3-A` 后）彼此且与 `SRV-1`～`SRV-7` 100% 文件隔离，独立小 PR 并发推进（`SRV-8-A` 已移 `REL-4-D`）。
  - **同步核心单主人顺序链**：`SRV-2-A` → `SRV-3-A`（独占 `server/src/sync/*`、`apps/sync-worker/*`、`modules/sync-replication/*`、`apps/local-host/src/*sync*.ts` 及 `SRV-3-A` 的 `plugins/native/pages/src/sync*.ts`），各拆单职责小 PR 叠栈防撞。
  - **按单插件独立小 PR 并发（`SRV-2-B`、`SRV-5-A`、`SRV-6-B`）**：每 1 个插件 = 1 个独立小 PR（严格只改 `plugins/native/<p>/src/{replication,sync-binding}*.ts`），借 Merge Queue（`min=3, max=5`）批量快合；`SRV-5-A` 的**剩余约 15 插件单插件小 PR**只需 `SRV-2-A`（+ `122-3`/`REL-5`），与 **`SRV-3`** 及 **`SRV-6-A`** 100% 并发推进（不碰 `pages/` 与 `server/src/im/*`），而 **`apps/local-host/src/runtime-project-copy.ts`／云回收站小 PR 须叠在 `SRV-3-A` 之后**（因其引用 `plugin-sync-authority.ts`）；`SRV-6-A`（独占 `server/src/im/*`、`modules/local-collab/src/im/*`、`apps/local-host/src/cloud-im-*.ts`）在 `SRV-3-A` ACL 内核合入后即与 `SRV-5-A` 并发；**`SRV-7-A` → `SRV-7-B`**（独占 `server/src/team_memory/` + `horizontal/memory/`，在 `SRV-6-A` 后接入 `server/src/lib.rs` `mod team_memory;`）在 `SRV-6-A` + `SRV-4-2` 合入后即与 **`SRV-6-B`/`SRV-6-C`** 并发（`SRV-6-C` 不碰 `server/src/lib.rs` 且不改 `SRV-3-A` 撤权通道契约）；`SRV-3-B`/`SRV-5-B`/`SRV-6-C` 双真机／双账号线上验收仅产证据与台账，不阻塞无依赖的代码小 PR。
- **轨道**：服务一侧归 G 轨（[轨道与冲突规则](tracks.md#section-5)）；插件里的同步声明按规则 4 一起落；桌面一侧（更新器、崩溃上报的客户端）在 `apps/desktop/`，由 F 落（规则 7）。
- **决定 70 / 决定 87 协议与离线对齐（`SLIM-19`／`SLIM-20`）**：登录仍为必需、云同步为可选增值能力，已登录后过期/断网永不锁死本机 SQLite、只暂停同步（`BLIND-10`）；服务端同步协议采用 `{ plugin_uuid, collection_id }` 命名空间、Postel 忽略未知字段与可配服务端配额替代 `100_000_000` 硬顶（客户端 `100_000_000` 硬顶已于 `113.1` 彻底清零，`BLIND-11`／`S13`），IM 主题兼容可选 `plugin_uuid`（`BLIND-12`），讨论界面复用 `D6-04` 统一聊天底座；`server/src/continuity/` 已于 `113` 删除，`apps/server/` 本机启动器与 `server/` 云同步/团队讨论服务按 `BLIND-25` 保留在 66 个工作区包中。
- **`SRV-9` 不需要服务端**（2026-12-17 [决定 106](decisions.md#decision-106)）：原 `62-2`（项目模型限制、外网边界与局域网服务放行）后置到这里，`REL-5` 后由用户发令即可独立开工，与 `SRV-1`～`SRV-8` 互不等待，不碰服务账号与部署。
- **原编号**：原 23、49～51、74、79～81、87、88 整行移到这里，60、72、75 只移出同步、团队与 M2 那部分；[执行目录](../spec.md#execution-batches)留着编号写去处。

每行是一项交付；“共用本批前置”引用本批的前置说明。子项另列条件时只约束该子项；开发、接入、合入与最终验收按所写阶段分别判断。

各片的交付、前置与 Goal Prompt 在各自的文件里：[SRV-1](batches/srv-1.md)、[SRV-2](batches/srv-2.md)、[SRV-3](batches/srv-3.md)、[SRV-4](batches/srv-4.md)、[SRV-5](batches/srv-5.md)、[SRV-6](batches/srv-6.md)、[SRV-7](batches/srv-7.md)、[SRV-8](batches/srv-8.md)、[SRV-9](batches/srv-9.md)。
