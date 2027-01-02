# REL-4 · 合同过渡 U5 与副本演练 U6

[执行目录](../../spec.md#release-batch) · [发行批总则](../release-batch.md#release-batch) · [上一批 REL-3](rel-3.md) · [下一批 REL-5](rel-5.md) · [执行规则](../execution-rules.md)

<a id="rel-4"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

M1 一旦对外发出，后续发 `1.1`、`1.2` 新版时既不能引入沉重的休眠升级连续性／回滚日志引擎（已在 [`113`](113.md) 彻底拆除），也要确保老用户的流程宽容可读、数据库有秒级热备兜底可一键退回。本批在 M1 首发前按[决定 86](../decisions.md#decision-86) 拆为 4 个清晰单职责顺序小 PR（**`REL-4-B`** 紧接 `73-B` 在 `90` 前早启动；**`REL-4-A` → `REL-4-C`** 在 `90` Clean v1 封板后顺次落地；**`REL-4-D`** 最后叠在桌面主线）：

1. **`REL-4-A` · 宽容读取、云同步协议过渡与极简 `C-12` 守卫（post-`90` 小 PR）**：紧接第 [`90`](90.md) 批封板的 Clean v1 干净基线（不为 M1 之前的旧双实例、旧 Alchemist、`jelly-whisper` 写历史兼容；已彻底拆除重型休眠升级连续性引擎、插件 SemVer 升级机与 `tooling/versions.json` 版本门禁），落地轻量的 Postel 宽容读取与云同步协议兼容——工作流、角色、场景包（`Blueprint`）、`121-4A` 保存的智能操作面、Skill 和 MCP 里存着的引用宽容忽略新增可选字段、按 `plugin_uuid` 稳定解析，若引用了已移除动作则在用到时原处温和提醒重选；守住极简 `C-12` 底线（单 Home `BEGIN EXCLUSIVE` 写锁＋`CREATE TABLE IF NOT EXISTS` 幂等开库＋未来 `PRAGMA user_version` 高版本拒覆盖守卫）。
2. **`REL-4-B` · 轻量 SQLite 热备＋APFS `clonefile` 零拷贝快照与退回上一版衔接（pre-`90` 早启动小 PR，紧接 `73-B`）**：按[决定 70](../decisions.md#decision-70)（`D-57`）彻底摆脱已拆除的重型休眠 `rollback-journal` / `home-upgrade` 引擎，聚焦**轻量 SQLite 在线热备＋macOS APFS `clonefile` 零拷贝写时复制快照**——仅在应用更新或存在实际结构变动时**按需触发**，对全分区主库与全部有状态插件统一的独立分区库 `<partition>/libraries/<uuid>.db`（`WAL + NORMAL`，零内置／沙箱分叉）做秒级快照并用**单遍流式哈希**核对（明确跳过 GB 级不可变原始大附件、可重建总览／搜索索引和语言工具缓存），校验全绿才切换新程序，不过就稳留原版并支持**按失败项一键重试**；稳定运行 **7 天后自动清理旧快照**，配合 `D-40` B 全屏应用更新确认页与桌面二进制「回到上一版」形成轻量双保险。

2026-12-04 [决定 82](../decisions.md#decision-82) 再加两项，按 `REL-4-A`、`REL-4-B` 之后的顺序各一个 PR：

3. **`REL-4-C` · 平台自己的库以后要改结构时怎么改（PR 3，按[决定 88](../decisions.md#decision-88) REL-4 裁定自 `1.0.0` 起生效）**：[`113`](113.md) 删掉了版本号和重型升级引擎，发行批原来只写了「看不懂的新字段就忽略」和「更新前存一份、可退回」，没有一项负责在用户电脑上把平台自己的旧表改成新样子。这里补一个很小的东西：一份按顺序排好的改动步骤，新版本启动时从上次做到的那一步接着做，做之前先存一份，做坏了留在原版；再加一个协议版本标记，让将来的云同步知道对面是哪一版。**本机制及 `C-12` 的高 `PRAGMA user_version` 拒写守卫一律从 `1.0.0` 第一版基线起算，`1.0.0` 发布前严格零迁移、零版本拒开；插件自己的库不归这里管。**
4. **`REL-4-D` · 自动更新（原 `SRV-8-A`，PR 4）**：首发版本自己就能更新，修了问题能直接送到用户手上，不用让人手动下载安装包。后台下载新版，先存一份并校验，通过后温和提示「重启以完成更新（可延后）」；有助理或 Coding 任务在跑时不弹窗、不强行重启；出问题一键退回上一版。更新源地址和更新包签名密钥由你备齐。

## 交付与前置

- **阶段／类型**：发行；底层与架构（轻量数据安全与极简 `C-12` 防损坏）
- **需求来源**：[合同变更流程][CC]、[决定 70](../decisions.md#decision-70)（`D-57`、`C-12` 极简底线；重型休眠 `specs/archive/upgrade-continuity/` 升级与回滚日志引擎已随 `113-2`/`113-8` 退役）
- **前置／待决**：开工由用户定；`REL-4-A` 前置等 [`90`](90.md) Clean v1 封板核验（含 [`111`](111.md)、[`112`](112.md)、[`113`](113.md)）；`REL-4-B` 前置等 [`111`](111.md)（`listPartitions()` + `partitionRoot()`）、[`113`](113.md)（`113-4` 全插件独立分区库 `<partition>/libraries/<uuid>.db` WAL 与 `113-5`/`113-6` 拆除重型升级连续性引擎后的轻量 `D-57` APFS 快照与极简 `C-12` 锁）与 **[`73-B`](73.md#batch-73-item-3)（[决定 84](../decisions.md#decision-84) R-19：复用唯一快照原语 `apps/local-host/src/home-backup.ts`）**
- **可并行项**：`REL-4-B` 紧接 `73-B` 尽早启动（pre-`90`，叶子文件 `home-backup.ts`/`rollback.rs`/`permissions/rollback.toml` 可与 `REL-2-PREP`/`REL-3-A` 并行；凡涉及 `main.rs`/manifest 接线均归入[发行批总则](../release-batch.md#release-batch)唯一桌面主线顺序排队）；`REL-4-A` → `REL-4-C` 排在 [`90`](90.md) 与 `REL-4-B` 之后顺序推进；`REL-4-D` 排在唯一桌面主线最后（等 `REL-2-FINAL`、`REL-4-B`、`REL-4-C`、`125-3` 与 `REL-1-1`）
- **UI 要求**：复用：升级失败、失败项一键重试、原处重选提示与退回上一版沿 [runtime-and-recovery](../../../../docs/design/archive/runtime-and-recovery/README.md)（决定 70 豁免：原型仅作界面参考，不含已废 SemVer 与重型副本演练） 已定样（回退默认先另存一份，严守 `D-40` B 桌面更新确认页，同步支持 `zh`/`en`/`ja` 中英日三语）
- **粒度**（2026-11-25 ＋ [决定 82](../decisions.md#decision-82) ＋ [决定 86](../decisions.md#decision-86)）：4 个单职责小 PR 严守 Hub 单主人排队——① **`REL-4-B`**（Mode L，沿 `home-backup.ts` 单链 `62-1A → 73-B → REL-4-B → SRV-8-B` 紧接 `73-B` 早启动，独占 `home-backup.ts`/`rollback.rs`/`permissions/rollback.toml`）；② **`REL-4-A`** → ③ **`REL-4-C`**（Mode C，post-`90` 两个顺序小 PR，独占 `apps/local-host/src/{sqlite-version-notice,versioned-file-read,product-version}.ts`、平台库顺序步骤与唯一线协议整数版本、`CONTRACT-CHANGES.md`）；④ **`REL-4-D`**（Mode C，最后叠在桌面主线，独占 `apps/desktop/src-tauri/{Cargo.toml,tauri.conf.json}`、`adapters/tauri/src/main.rs` 更新器与 `notifications.channels` 接入）。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：切片为 **`REL-4-B`**（Mode L / T0→T1+rust，早启动紧接 `73-B`）、**`REL-4-A`** → **`REL-4-C`**（Mode C / T1，post-`90` 顺序小 PR）、**`REL-4-D`**（Mode C / T1+rust，最后叠栈于 `REL-2-FINAL` + `REL-4-C` + `125-3` + `REL-1-1`）；严守 `home-backup.ts` 单链与 `apps/desktop/` Rust 文件分权防 4 路碰撞。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="rel-4-item-1"></a>`REL-4-A` · 基于 Clean v1 起点的合同过渡 `U5` 与门禁切换（post-`90` 小 PR） | 以 [`111`](111.md)＋[`112`](112.md)＋[`113`](113.md)＋[`90`](90.md) 封板的 Clean v1 干净基线为起点（零旧双轨／旧 Alchemist／`jelly-whisper` 兼容包袱，**绝不恢复已删的重型休眠升级连续性引擎、插件 SemVer 升级机、`host_api_version`/`output_schema` 硬拒或 `tooling/versions.json` 版本锁**；同步延续 `113-8` `BLIND-08` 对 Desktop Rust 去除 `schema_version != 1` / `deny_unknown_fields` / 退役 Home 数据升级等待态，且插件迁移严格走 `S14` 可选 `supersedes` 工具包零强制版本升级链），落地轻量 Postel 宽容读取与引用解析：工作流步骤、Characters（按决定 70 无草稿／发布双态，永远只留最新版）、`118-4` 存成的一套与 `Blueprint` 场景包、`121-4A` 保存的智能操作面、Skill 与 MCP 保存引用按 `plugin_uuid` 稳定读取、宽容忽略新增字段，引用已移除动作时用时原处温和三语重选提示；核验极简 `C-12` 底线（`storage-owner.ts` `BEGIN EXCLUSIVE` 单 Home 写锁 + `CREATE TABLE IF NOT EXISTS` 幂等开库 + 自 `1.0.0` 起生效的高 `PRAGMA user_version` 拒覆盖保护，见[决定 88](../decisions.md#decision-88) REL-4 裁定）；**[决定 84](../decisions.md#decision-84)（M-10）**：线协议整数版本协商唯一归 [`REL-4-C`](#rel-4-item-3)，本步不另做第二套协议版本协商 | [`90`](90.md)、[`111`](111.md)、[`112`](112.md)、[`113`](113.md) |
| <a id="rel-4-item-2"></a>`REL-4-B` · 秒级库级副本升级演练 `U6` 与回退衔接（pre-`90` 早启动小 PR，紧接 `73-B`） | 按[决定 70](../decisions.md#decision-70)（`D-57`）与 **[决定 84](../decisions.md#decision-84)（R-19）**落地极简轻量化库级热备与副本校验（**绝不恢复已删的重型 `rollback-journal`/`home-upgrade`/`home-rollback` 引擎**，直接复用 [`73-B`](73.md#batch-73-item-3) 唯一快照原语 `apps/local-host/src/home-backup.ts`，零重造第二套备份器）：仅在桌面应用更新或实际结构变更时**按需触发**，经 `listPartitions()` + `partitionRoot()` 对齐 `113-4` 布局（`home.db`、个人空间 `<Home>/projects/personal/`［零旧 `personal-space/` 或 `due-registry.db`］、各项目分区主库及全部有状态插件统一的独立分区库 `<partition>/libraries/<uuid>.db`［`WAL + NORMAL`，零内置／外部双轨分叉］）与核心配置文件，在 macOS 优先用 **SQLite 在线热备（`.backup()`/`VACUUM INTO`）＋APFS `clonefile` 零拷贝写时复制**生成轻量快照副本并做**单遍流式哈希**与 `integrity_check` 核验：**显式跳过 `system.artifacts`／`system.shelf` 不可变大附件字节、可重建的 `overview_projections`／搜索索引及 `<Home>/tools/` 语言服务器缓存**，防磁盘占满与升级卡死；校验全过才在下次启动切换新程序（稳定运行 **7 天后自动清理旧快照**），单项校验失败则留守原版、记录脱敏诊断并提供**一键重试**，无缝衔接 `D-40` B 全屏应用更新确认页、桌面二进制「回到上一版」与极简 `C-12` 单 Home 写锁（过 `native-checks.mjs rust`，原 `26-6`） | [`73-B`](73.md#batch-73-item-3)（[决定 84](../decisions.md#decision-84) R-19）、[`111`](111.md)、[`112-2`](112.md#batch-112-item-2)、[`113`](113.md)（不等 `90`） |
| <a id="rel-4-item-3"></a>`REL-4-C` · 平台自有库的轻量结构变更步骤与协议版本标记（PR 3） | 按[决定 82](../decisions.md#decision-82) ③ 与[决定 88](../decisions.md#decision-88) REL-4 裁定补上「`1.0.0` 之后平台自有库要改结构」的执行路径（`1.0.0` 前一律零迁移、零 `user_version` 拒开），只管平台自有库（Home 级库与各分区平台主库，即不属于任何插件的表；插件库仍走 `S14` 可选 `supersedes`，本项不碰）：① 一份按序号排列的结构变更步骤清单，每步一个幂等函数，从 `1.0.0` Clean v1 起算（M1 之前的历史不补步骤），开库时在极简 `C-12` 单 Home `BEGIN EXCLUSIVE` 写锁内按 `PRAGMA user_version` 接着上次做到的那一步逐步执行，每步一个事务，执行前先经 `REL-4-B` 拍快照并校验，任一步失败整步回滚、留守原版并可一键重试；② 库的 `user_version` 高于本程序认识的最大步号时拒开、不覆盖（沿用 `REL-4-A` 守卫）；③ 唯一协议版本整数标记（应用与 Home、客户端与云同步服务共用，由本项统一收口、`REL-4-A` 不重复，[决定 84](../decisions.md#decision-84) M-10），供 [`SRV-1-3`](srv-1.md#srv-1-item-3) 做跨版本协商；④ 在 `docs/system/CONTRACT-CHANGES.md`「当前保留机制」登记本机制与规则（只许往后加步骤，已发出的步骤不改写）。附测试：高版本拒开、空清单对 Clean v1 库零改动、步骤中途失败整步回滚。**绝不恢复**已删的 `home-upgrade`／`rollback-journal` 引擎、插件 SemVer 升级机与 `tooling/versions.json` | [`90`](90.md)、[`113`](113.md)、`REL-4-A`、`REL-4-B` |
| <a id="rel-4-item-4"></a>`REL-4-D` · `arm64` 自动更新、后台秒级副本彩排与防打断回退（原 `SRV-8-A`，PR 4） | 按[决定 82](../decisions.md#decision-82) ② 提前进 M1：衔接 [`REL-2-FINAL`](rel-2.md#rel-2) `arm64` 签名公证、`REL-4-B` 按需轻量 SQLite 热备＋APFS `clonefile` 零拷贝快照校验、`REL-4-C` 结构变更步骤与 `D-40` B 全屏应用更新确认页，接入 Tauri `arm64` 更新器（过 `native-checks.mjs rust`，排在桌面主线最后独占 `Cargo.toml`/`tauri.conf.json`/`main.rs` 更新器接线）：后台下载并完成轻量快照核验后才提示可延后重启（**[决定 84](../decisions.md#decision-84) M-10**：温和更新提醒直接接入 [`125-3`](125.md#batch-125-item-3) 的 `notifications.channels` 通用通知渠道，不另造私有横幅），**运行中有活跃 Agent／Coding 任务时绝不抢焦点或强行打断**，支持桌面二进制一键回退上一版（不恢复已拆除的重型休眠升级连续性／回滚日志引擎）；更新包只认发行档签名公证产物；先定样：自动更新温和延后提示（`zh`/`en`/`ja` 三语）。首发前没有「上一版」可升，用发行档预发布包演练一次「旧包 → 新包 → 退回」，结果交 [`REL-5`](rel-5.md) 验收。更新源地址与更新包签名密钥属账号与凭据，由用户办理（随 [`REL-1-1`](rel-1.md#rel-1-item-1) 一并备齐），动之前先问。界面从[整体设计](../../../../docs/design/whole-product/README.md)的 REL-4 初版接着细化，不另起一版，确认后再写界面代码。 | [`REL-2-FINAL`](rel-2.md#rel-2)、`REL-4-B`、`REL-4-C`、[`125-3`](125.md#batch-125-item-3)、[`REL-1-1`](rel-1.md#rel-1-item-1) |

<a id="review-2026-11-25"></a>

## 11-25 路线优化拍板与 11-28 决定 70 校准（[决定 66](../decisions.md#decision-66)、[决定 70](../decisions.md#decision-70)、[`112`](112.md)、[`113`](113.md)、`#2307`）

- **拆除重型休眠升级连续性／回滚日志引擎，保留轻量 SQLite 热备＋APFS `clonefile`（`D-57`）与极简 `C-12` 锁（2026-11-28 决定 70 深化）**：改为按需触发＋SQLite 在线热备＋macOS APFS `clonefile` 零拷贝写时复制＋单遍流式哈希＋稳定 7 天自动清理旧快照＋一键重试，统一覆盖全分区主库与全部有状态插件独立分区库 `<partition>/libraries/<uuid>.db`（零内置／沙箱分叉），彻底规避重型升级日志机和整目录拷贝导致的 `ENOSPC` 与长时间阻塞。
- **时序清晰化（[决定 86](../decisions.md#decision-86) 校准）**：`REL-4-B` 紧接 `73-B` 在 `90` 前早启动（沿 `home-backup.ts` 单主人链）；`REL-4-A` → `REL-4-C` 在 `90` Clean v1 封板及 `REL-4-B` 后顺序落地；`REL-4-D` 排在唯一桌面主线最后（等 `REL-2-FINAL` + `REL-4-B/C` + `125-3` + `REL-1-1`）。

<a id="review-2026-12-04"></a>

## 12-04 后续批次审阅拍板（[决定 82](../decisions.md#decision-82)）

- **新增 `REL-4-C`**：用户定「发行批补一个小工具」——平台自有库的轻量按序执行步骤与协议版本标记，不恢复重型升级引擎。它是新增的迁移机制，实现时按 `AGENTS.md` 在 `docs/system/CONTRACT-CHANGES.md`「当前保留机制」登记。
- **新增 `REL-4-D`**：用户定「首发就带自动更新」——原 `SRV-8-A` 整项移入，排在 `REL-5` 之前；在线备份与崩溃上报仍留 [SRV-8](srv-8.md)。

<a id="goal-prompt"></a>

## Goal Prompt

把下面对应那一段复制给执行该 PR 的会话。

### `REL-4-A`（post-`90` 小 PR：基于 Clean v1 起点的轻量合同过渡与极简 `C-12` 守卫）

```text
你在 Molis Work 仓库里推进发行批 REL-4 的单职责小 PR `REL-4-A`「基于 Clean v1 起点的轻量合同过渡与极简 C-12 守卫」（排在 90 封板之后、REL-4-C 之前）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/rel-4.md 的 #rel-4-item-1 为准。

发行批：我没明确说开工前只做只读核查和设计；改门禁脚本前按红线先问我确认。

原需求：docs/system/CONTRACT-CHANGES.md；specs/slimming-and-unified-permissions/spec.md（D-57、C-12）

本 PR 交付：
1. `REL-4-A` 轻量合同过渡与极简 C-12 守卫（#rel-4-item-1）：以第 90 批核准的 Clean v1 干净基线为唯一起点（严禁恢复已在 113 拆除的重型休眠升级连续性引擎、插件 SemVer 升级机、host_api_version/output_schema 强校验或 tooling/versions.json 版本门禁），落地工作流、Characters、118-4 存成的一套与 Blueprint 场景包、121-4A 保存智能操作面、Skill 与 MCP 保存引用的 Postel 宽容读取（按 plugin_uuid 稳定解析、忽略未知新增字段、引用已删动作时原处三语温和重选提示），并核验极简 C-12 底线（单 Home BEGIN EXCLUSIVE 写锁 + CREATE TABLE IF NOT EXISTS 幂等开库 + 高 PRAGMA user_version 拒覆盖保护；线协议整数版本协商统一归 REL-4-C，本步不重复，决定 84）。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `REL-4-B`（pre-`90` 早启动小 PR：轻量 SQLite 热备＋APFS `clonefile` 快照与回退衔接）

```text
你在 Molis Work 仓库里推进发行批 REL-4 的早启动小 PR `REL-4-B`「轻量 SQLite 热备＋APFS clonefile 快照与回退衔接」（紧接 73-B 沿 home-backup.ts 单主人链推进，不等 90）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估（叶子 rollback.rs 与 home-backup.ts 独立推进，若需改 main.rs/manifest 按唯一桌面主线顺位排队）。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/rel-4.md 的 #rel-4-item-2 为准。

原需求：specs/slimming-and-unified-permissions/spec.md（D-57、C-12）

本 PR 交付：
1. `REL-4-B` 轻量 SQLite 热备＋APFS clonefile 快照与回退衔接（#rel-4-item-2）：按决定 70（D-57）与决定 84（R-19）直接复用 73-B 唯一快照原语 apps/local-host/src/home-backup.ts（零另造第二套备份器），彻底摆脱已拆除的重型 rollback-journal／home-upgrade 引擎，仅在应用更新或存在实际结构变动时按需触发，经 listPartitions() + partitionRoot() 对齐 113-4 布局（home.db、个人空间 <Home>/projects/personal/［零旧 personal-space/ 与 due-registry.db］、各项目分区主库与全部有状态插件统一的独立分区库 <partition>/libraries/<uuid>.db［WAL + NORMAL，零内置／外部双轨分叉］）与核心配置文件，在 macOS 优先用 SQLite 在线热备＋APFS clonefile 零拷贝创建轻量快照并做单遍流式哈希与 integrity_check 核验（显式跳过 system.artifacts/system.shelf 大附件字节、overview_projections/搜索索引与 <Home>/tools/ 缓存，防占满磁盘）；通过后才允许切换新程序且稳定 7 天自动清理旧快照，失败则留守原版并提供一键重试，无缝衔接 D-40 B 全屏应用更新确认页、桌面二进制「回到上一版」与极简 C-12 单 Home 写锁（过 native-checks.mjs rust，界面复用 archive/runtime-and-recovery 定样（决定 70 豁免：仅取界面语言）与 zh/en/ja 三语）。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `REL-4-C`（post-`90` 小 PR：平台自有库的轻量结构变更步骤与协议版本标记）

```text
你在 Molis Work 仓库里推进发行批 REL-4 的单职责小 PR `REL-4-C`「平台自有库的轻量结构变更步骤与协议版本标记」（等 90、REL-4-A、REL-4-B 合入）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/rel-4.md 的 #rel-4-item-3 为准。

发行批：我没明确说开工前只做只读核查和设计。这是新增的迁移机制：动手前先把方案写进 docs/system/CONTRACT-CHANGES.md「当前保留机制」的草稿给我确认；改门禁脚本前按红线先问我。

原需求：docs/system/CONTRACT-CHANGES.md；specs/slimming-and-unified-permissions/spec.md（D-57、C-12）；路线书决定 82 ③

本 PR 交付：
1. `REL-4-C`（#rel-4-item-3）：只管平台自有库（Home 级库与各分区平台主库；插件库仍走 S14 可选 supersedes，不碰）。一份按序号排列的结构变更步骤清单（每步一个幂等函数，从 1.0.0 Clean v1 起算，不补 M1 之前的历史），开库时在 C-12 单 Home BEGIN EXCLUSIVE 写锁内按 PRAGMA user_version 接着逐步执行，每步一个事务，执行前先经 REL-4-B 拍快照并校验，失败整步回滚、留守原版并可一键重试；user_version 高于本程序认识的最大步号时拒开不覆盖；一个协议版本标记（一个整数，供 SRV-1-3 跨版本协商）；登记规则「只许往后加步骤，已发出的步骤不改写」。测试：高版本拒开、空清单对 Clean v1 库零改动、步骤中途失败整步回滚。严禁恢复 home-upgrade／rollback-journal 引擎、插件 SemVer 升级机或 tooling/versions.json。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `REL-4-D`（桌面主线压轴小 PR：`arm64` 自动更新、后台秒级副本彩排与防打断回退，原 `SRV-8-A`）

```text
你在 Molis Work 仓库里推进发行批 REL-4 的单职责小 PR `REL-4-D`「arm64 自动更新、后台秒级副本彩排与防打断回退」（原 SRV-8-A，等 REL-2-FINAL、REL-4-B、REL-4-C、125-3 与 REL-1-1 合入，叠在唯一桌面主线最后）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/rel-4.md 的 #rel-4-item-4 为准。

发行批：我没明确说开工前只做只读核查和设计；更新源地址、更新包签名密钥、CI 发行工作流都是红线，动之前先问我；Rust 改动必过 native-checks.mjs rust。

原需求：specs/archive/repository-anti-corruption/c-end-readiness.md；specs/slimming-and-unified-permissions/spec.md（D-40 B、D-57、C-12）；路线书决定 82 ②

本 PR 交付：
1. `REL-4-D` 自动更新与回退（#rel-4-item-4）：先确认自动更新温和延后提示定样（zh/en/ja 三语，按决定 84 M-10 接入 125-3 notifications.channels 通用通知渠道）；衔接 REL-2-FINAL arm64 签名公证、REL-4-B 按需轻量 SQLite 热备＋APFS clonefile 零拷贝快照校验、REL-4-C 结构变更步骤与 D-40 B 全屏更新确认页接入 Tauri 更新器，后台下载并完成快照核验后才提示可延后重启，存在运行中 Agent／Coding 任务时绝不抢焦点或强行重启打断，支持桌面二进制一键回退上一版（不恢复已拆除的重型升级连续性／回滚日志引擎）；用发行档预发布包演练一次「旧包 → 新包 → 退回」，结果交 REL-5 验收。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[CC]: ../../../../docs/system/CONTRACT-CHANGES.md
[CEND]: ../../../archive/repository-anti-corruption/c-end-readiness.md
[P]: ../../../../docs/product-operations/产品优化建议.md
