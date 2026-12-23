# SRV-7 · 团队记忆

[执行目录](../../spec.md#server-batch) · [服务端批总则](../server-batch.md#server-batch) · [上一批 SRV-6](srv-6.md) · [下一批 SRV-8](srv-8.md) · [执行规则](../execution-rules.md)

<a id="srv-7"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

这一批承接原第 `87`、`88` 两批，按 [SRV-4](srv-4.md) 拍板的规则分 **2 个严格串行的独立 PR（`SRV-7-A` → `SRV-7-B`）**把**团队记忆（减少队友之间、人与 AI 之间反复交待背景和踩重复坑）**完整做出来：

1. **`SRV-7-A` · 共享项目获准来源采集、本机有界提炼与多人分歧保留融合（PR 1，原 `87`）**：只从获准的共享项目里筛选值得长期复用的决定、风险与协作教训（严格隔离成员私人记忆与 `"personal"` 个人空间）；按 `SRV-4-2` 规矩在获准成员／管理员本机按每日硬预算有界提炼（云端零大模型 API 密钥），多人说法矛盾时**如实并列保留分歧和适用条件**（绝不让 AI 伪造共识），来源一旦撤权立即切断后续读取。
2. **`SRV-7-B` · 成员发布与随时收回、懒加载管理页、三类交接消费与「`设置 › 评测`」效果验收（PR 2，原 `88`）**：按[决定 70](../decisions.md#decision-70)（`D-45`）赋予成员**随时收回已发布团队记忆**的权利——收回后立即停止团队检索与使用（仅如实温和告知已看过的人无法物理抹除，彻底取消吓人的「发布后永久不可撤回」二次确认弹窗）；团队管理员维护认知与裁定分歧；助理与 Coding 在人—人、人—AI、AI—AI 三种交接场景下按三层优先级取用（动态召回走 [`116`](116.md)［原 `63A`］Zone 4 不打碎缓存）；日常积累的新候选与分歧**安静收在团队记忆管理页与项目简报里（绝不弹系统通知横幅或 Dock 角标烦人）**，效果对比统一接入 **`63-2` 图形化「`设置 › 评测`」管理后台**（日常评测沿 `D-64` 默认 `n = 1` 快评）。

## 交付与前置

- **阶段／类型**：服务端；产品线（团队记忆）；横向能力
- **需求来源**：[团队记忆 TMEM-01～06][TMEM]、[观测采集][OCL]、[Memory][MEM]、[主动助理][PAST]、[决定 70](../decisions.md#decision-70)（`D-45`/`D-56`/`D-64`）
- **前置／待决**：由用户发令开工（严守[决定 24](../decisions.md#decision-24)与 `D-56` 排在个人主力打磨之后）；按[决定 86](../decisions.md#decision-86) **消除假串行，前置仅等 [`SRV-6-A`](srv-6.md#srv-6-item-1)（共享项目身份与三档 ACL）＋ [`SRV-4-2`](srv-4.md#srv-4-item-2)（冻结策略）**，以及 `29`、[`63-2`](63.md#batch-63-item-2)（图形化「`设置 › 评测`」与 SIM 账本）、[`116`](116.md)（原 `63A`：三层卡片结构、唯一真值＋多选项目归属［[决定 76](../decisions.md#decision-76) ③］、自然语言反填表［[决定 79](../decisions.md#decision-79) `AEG-10`］与 Zone 4 动态召回）、[`117`](117.md)（原 `64` 主动助理消费）、[`111`](111.md)、[`113`](113.md) 与 [`REL-5`](rel-5.md)——**不再等待 `SRV-6-B`/`SRV-6-C` 全部 20 插件协同完工**
- **可并行项**：按[决定 86](../decisions.md#decision-86)，与 **[`SRV-6-B`](srv-6.md#srv-6-item-2)／[`SRV-6-C`](srv-6.md#srv-6-item-3)**（20 插件协同与撤权验收）及 [`SRV-8`](srv-8.md) **100% 文件隔离并发推进**（本批独占 `server/src/team_memory/`、`horizontal/memory/` 团队范围与懒加载管理页，不碰 `plugins/native/*` 与 `server/src/sync/*`）
- **UI 要求**：复用 `SRV-4-2` 已定样，补齐落地细节差异；团队记忆管理页按需懒加载并跑 `113-2` 精简真护栏，同步覆盖 `zh`/`en`/`ja` 中英日三语；新候选与分歧严禁触发系统通知横幅或 Dock 角标
- **粒度**（2026-11-25 拍板 ＋ [决定 86](../decisions.md#decision-86)）：按原 `87`/`88` 天然两层拆为 **2 个清晰顺序小 PR（`SRV-7-A` → `SRV-7-B`）**（`SRV-7-A` 采集/提炼/融合底座，`SRV-7-B` 发布随时收回/懒加载管理页/消费/评测，均与 `SRV-6-B/C` 并行）。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：切片为 **`SRV-7-A`** → **`SRV-7-B`**（均 Mode L / T0→T1+rust，独占 `server/src/team_memory/` + `horizontal/memory/` + 懒加载管理 UI & `63-2` 评测适配；`SRV-7-A` 在 `SRV-6-A` 后于 `server/src/lib.rs` 挂载 `mod team_memory;`，因 `SRV-6-C` 锁定不碰 `server/src/lib.rs` 且 `SRV-3-A` 撤权通道契约不可变，本批在 `SRV-6-A` + `SRV-4-2` 合入后即可与 `SRV-6-B/C` 零冲突并行）。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="srv-7-item-1"></a>`SRV-7-A` · 共享项目获准来源采集、本机有界形成、分歧保留融合与撤权阻断（PR 1，原 `87`） | 复用 [`116`](116.md)（原 `63A`）底层能力（不另建第二套记忆运行时，权限判定经 `113-3` `UnifiedPermissionService`，记忆正文沿[决定 79](../decisions.md#decision-79) `AEG-10` 采用自然精炼表达禁填表）实现必要合同、共享项目获准来源采集、价值筛选、获准成员／管理员本机按新证据与每日硬预算上限提炼（云端严禁索取或存储大模型密钥、不照搬个人静默自动合并）、多人矛盾并列保留分歧与条件及来源追溯（`TMEM-05`）；**焊死访问隔离与撤权边界**（[决定 66](../decisions.md#decision-66) R15、[决定 76](../decisions.md#decision-76) ③、`S-person-settings-private`：严禁采集成员未发布个人记忆、`"personal"` 分区记忆，以及成员个人多选项目范围中虽包含该共享项目但未经显式发布的唯一真值个人记忆，来源撤权后立即阻断观察记忆的后续召回与在途输出） | 共用本批前置 |
| <a id="srv-7-item-2"></a>`SRV-7-B` · 成员发布与随时收回（`D-45`）、懒加载三语管理页、三类交接消费与「`设置 › 评测`」效果验证（PR 2，原 `88`） | 按[决定 70](../decisions.md#decision-70)（`D-45`）落地成员发布与**发布者随时收回**能力——收回后立即停止团队检索与使用（仅温和告知已看过的人无法物理抹除，彻底取消吓人的“永久不可撤回”二次确认弹窗；接收、融合、使用、收回状态清晰分离，失败／重试不重复发布，`TMEM-01～04`）、按需懒加载三语团队记忆管理员维护页（新候选与分歧安静收在管理页与项目简报内，零系统通知横幅／角标打扰）；打通助理与 Coding 在人—人、人—AI、AI—AI 三类交接下按 `SRV-4-2` 三层优先级取用（动态召回走 [`116`](116.md)［原 `63A`］Zone 4 不污染 `Static system` 前缀，`TMEM-06`），并将减少重复背景解释与返工的真实任务对照记入 **`63-2` 图形化「`设置 › 评测`」后台**与 SIM 账本（日常对照沿 `D-64` 默认 `n = 1`） | `SRV-7-A` |

<a id="review-2026-11-25"></a>

## 11-25 路线优化拍板（[决定 58](../decisions.md#decision-58)、[决定 66](../decisions.md#decision-66)、[决定 67](../decisions.md#decision-67)、[决定 70](../decisions.md#decision-70)、[`113`](113.md)、`#2307`）

- **补齐对 `116`（原 `63A`）／`63-2` 前置并拆为 `SRV-7-A` → `SRV-7-B` 串行 2 PR（2026-11-25 用户拍板，2026-12-03 同步 `116` 与决定 76 ③／决定 79 `AEG-10`）**：复用 `116` 唯一真值＋多选项目归属隔离、自然语言反填表与 Zone 4 边界，效果评测统一进 `63-2`「`设置 › 评测`」后台。
- **日常积累安静克制、零通知轰炸（2026-11-25 用户拍板）**：每日每项目提炼设硬预算上限，新候选与分歧仅安静呈现在项目简报与团队记忆管理页，绝不弹系统横幅或亮 Dock 角标。
- **2026-11-28 瘦身对齐（[决定 70](../decisions.md#decision-70) `D-45`/`D-56`/`D-64`）**：成员发布的团队记忆改为**发布者随时可收回**（收回即停检索使用，温和告知已看过的人无法物理抹除），彻底取消吓人的“永久不可撤回”二次弹窗；权限判定收归 `113-3` `UnifiedPermissionService`，日常评测裁判默认 `n = 1`。

<a id="goal-prompt"></a>

## Goal Prompt

把下面对应那一段复制给执行该 PR 的会话。

### `SRV-7-A`（PR 1：共享项目获准来源采集、本机有界形成、分歧保留融合与撤权阻断）

```text
你在 Molis Work 仓库里推进路线书第 SRV-7 批的单职责小 PR `SRV-7-A`「共享项目获准来源采集、本机有界形成、分歧保留融合与撤权阻断」（SRV-6-A + SRV-4-2 合入后即解锁，与 SRV-6-B/C 并行；在 server/src/lib.rs 挂载 mod team_memory; 并独占 server/src/team_memory/ 与 horizontal/memory/ 团队范围）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-7.md 的 #srv-7-item-1 为准。

服务端批：我没明确说开工前只做只读核查和设计（严守决定 24 与决定 70 D-56 排在个人主力打磨之后）；协同线协议演进遵守 REL-4-A 轻量跨版兼容与极简 C-12 底线。

原需求：specs/team-memory/spec.md（§3、TMEM-03、TMEM-05）；specs/prologue-memory-strategy/spec.md

本 PR 交付：
1. `SRV-7-A` 团队记忆采集、形成与融合（#srv-7-item-1）：复用 116（原 63A）底层能力（不建第二套记忆运行时，权限判定经 113-3 UnifiedPermissionService，正文按决定 79 AEG-10 自然精炼表达禁填表），实现共享项目获准来源采集、在获准成员／管理员本机按新证据与每日硬预算上限提炼（云端严禁索取或存储大模型密钥，不照搬个人静默自动合并）、多人矛盾并列保留分歧与条件及来源核对（严禁 AI 伪造共识）；严守 R15 与决定 76 ③ 隔离成员未发布个人记忆、personal 分区及含该共享项目的未发布个人多选记忆（附拒绝测试），来源撤权后立即阻断后续召回与在途输出。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `SRV-7-B`（PR 2：成员发布与随时收回、懒加载管理页、三类交接消费与「`设置 › 评测`」效果验证）

```text
你在 Molis Work 仓库里推进路线书第 SRV-7 批的单职责小 PR `SRV-7-B`「成员发布与随时收回、懒加载三语管理页、三类交接消费与『设置 › 评测』效果验证」（叠在 SRV-7-A 后，与 SRV-6-B/C 并行）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-7.md 的 #srv-7-item-2 为准。

原需求：specs/team-memory/spec.md（§2、§3.4、TMEM-01～06）；specs/proactive-assistant/spec.md

本 PR 交付：
1. `SRV-7-B` 团队记忆发布、管理与效果（#srv-7-item-2）：按决定 70 D-45 实现成员发布与发布者随时收回能力（收回后立即停止团队检索与使用，温和告知已看过的人无法物理抹除，彻底取消吓人的“永久不可撤回”二次弹窗；接收／融合／使用／收回状态清晰分开，TMEM-01～04）、按需懒加载 zh/en/ja 三语管理员维护页（跑 113-2 精简真护栏，新候选与分歧安静收在管理页与项目简报内、严禁触发系统通知横幅或 Dock 角标）；打通助理与 Coding 三类交接消费（当轮明确要求 ＞ 共享公共产物团队约定 ＞ 面向本人汇报个人偏好，动态召回走 116［原 63A］Zone 4 不破 Static system 缓存前缀），并将真实任务背景减负与返工对照结果记入 63-2 图形化「设置 › 评测」后台与 SIM 账本（日常对照沿 D-64 默认 n=1）。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[MEM]: ../../../prologue-memory-strategy/spec.md
[OCL]: ../../../observation-collection/spec.md
[PAST]: ../../../proactive-assistant/spec.md
[TMEM]: ../../../team-memory/spec.md
