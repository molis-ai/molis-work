# SRV-3 · 团队关键路径

[执行目录](../../spec.md#server-batch) · [服务端批总则](../server-batch.md#server-batch) · [上一批 SRV-2](srv-2.md) · [下一批 SRV-4](srv-4.md) · [执行规则](../execution-rules.md)

<a id="srv-3"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

在把多人协作铺开到所有插件之前，本批先挑最难、最核心的一条路径——**多人＋AI 同时编辑同一篇 `Pages` 文档**——分 **2 个严格串行的独立 PR（`SRV-3-A` → `SRV-3-B`）**真刀真枪打通并完成双真实账号实战验收：

1. **`SRV-3-A` · 平台通用实时协同通道、项目访问拦截与 `Pages` 人机共编实现（PR 1）**：把成员在线状态、光标选区、增量协同合并（[SRV-1](srv-1.md) 拍板的富文稿实时增量层）和 AI 基于所见版本写回做成 **`packages/contracts`／`plugin-sdk` 的平台通用协同能力**，`Pages` 作为第一个声明接入的插件（绝不在宿主写死 `Pages` 私有后门）；严守「只共享获准项目、永不外泄 `"personal"` 个人空间与私人设置」，中途撤权当场掐断在途写入与广播；**共享项目里跑 AI 严格只用发起人自己的模型与授权，历史与画面标明「AI（某人发起）」，队友看得到进展但绝不能盗用发起人模型密钥或远程控制其本机会话**。
2. **`SRV-3-B` · 两个真实独立账号双端联调、断网撤权压测与未覆盖对象清账（PR 2）**：用两个真实独立线上身份跑完 `Pages` 多人同改、人机交错修改、中途广播撤权、断网重连与应用重启收敛，如实列清尚未接入实时协同的其余插件对象（交接给 `SRV-4`／`SRV-6`）。需要你做的：在 `SRV-3-A` 看共同编辑、权限变化与恢复定样；在 `SRV-3-B` 提供两个真实测试账号环境。

## 交付与前置

- **阶段／类型**：服务端；产品线（团队协作核心路径）；底层与架构
- **需求来源**：[团队协作 §2.5、TCO-11～15][TEAM]
- **前置／待决**：由用户发令开工；按[决定 86](../decisions.md#decision-86)，**`SRV-3-A` 前置仅等 [`SRV-1`](srv-1.md)（`W0-S`）、[`SRV-2-A`](srv-2.md#srv-2-item-1)（Sync-Host 核心，不等 `SRV-2-B` 其余 4 插件；仅 `SRV-2-B` 的 `pages` 同步小 PR 先交接 `plugins/native/pages/src/sync*.ts`）**、[`111`](111.md) 与 [`REL-5`](rel-5.md)（M1 `1.0.0` 云同步与协同协议基线）；`SRV-3-B` 另需真实双独立身份与线上测试环境就绪。按[决定 66](../decisions.md#decision-66)、[决定 72](../decisions.md#decision-72) ① 与插件平等红线：团队协作仅作用于获准项目分区，`"personal"` 分区、`personSettings` 与个人空间未发布原件永不进入共享协议（R17、`S-personal-partition-reserved`；经发布＋引用登记的资产仅按资产 UUID 与权限只读取用）；协同接口对所有内置／外部插件一视同仁开放。
- **可并行项**：按[决定 86](../decisions.md#decision-86)，[`SRV-4`](srv-4.md)（零代码设计定稿，在 `SRV-1` 后已提前解锁，**不等 `SRV-3-B`**）、[`SRV-5-A`](srv-5.md#srv-5-item-1)（剩余约 15 插件各自独立小 PR，不碰 `plugins/native/pages/` 与 `server/src/im/*`）以及 [`SRV-8-B`](srv-8.md#srv-8-item-2)／[`SRV-8-C`](srv-8.md#srv-8-item-3) 均与本批**完全并行**；`SRV-3-A` 合入后立即解锁 [`SRV-6-A`](srv-6.md#srv-6-item-1)（不因 `SRV-3-B` 线上实测空等）
- **UI 要求**：在 `SRV-3-A` 先定样：多人在线／光标选区共同编辑、AI 发起人归属标识、中途撤权降级与断线恢复（复用共享组件，严守 `Pages` 私有样式预算与 `zh`/`en`/`ja` 中英日三语）
- **粒度**（2026-11-25 拍板 ＋ [决定 86](../decisions.md#decision-86)）：拆为 **2 个清晰顺序小 PR（`SRV-3-A` → `SRV-3-B`）**——`SRV-3-A` 叠在 Sync-Host 单主人链 `SRV-2-A` 之上（独占 `server/src/sync/*`、`modules/sync-replication/*`、`apps/local-host/src/*sync*.ts` 与 `plugins/native/pages/src/sync*.ts`）；`SRV-3-B` 仅产双真账号联调证据与缺口台账，绝不阻塞并行代码泳道。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：切片为 **`SRV-3-A`**（Mode C/L / T1+rust，叠栈于 `SRV-2-A` Sync-Host 单主人 Hub 链，合入即解锁 `SRV-6-A`）→ **`SRV-3-B`**（Mode C / 线上双真账号 QA 证据小 PR，零代码冲突且不挡 `SRV-4`/`SRV-5-A`/`SRV-6-A`）。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="srv-3-item-1"></a>`SRV-3-A` · 平台通用实时协同合同、项目三档拦截、在途撤权与 `Pages` 人机共编实现（PR 1） | 按 `SRV-1-2` 在 `packages/contracts`、`packages/plugin-sdk` 与同步／访问服务实现通用实时协同能力（在线参与者、光标／选区、增量合并、局部撤销只撤本人修改、无法自动合并时保留双方与来源），`Pages` 直接复用 `SRV-1-2`/`SRV-2-B` 统一 snapshot+delta 格式经公开声明首个接入（零宿主按插件名特判）；**[决定 84](../decisions.md#decision-84)（R-19）增量底座一次到位**：本步落地**最小共享项目成员增删 API ＋ 单套三档 `UnifiedPermissionService` ACL 内核 ＋ 单套在途撤权通道**，既让 `SRV-3-B` 双真账号验证零手写测试后门直接跑通，也让 `SRV-6-A`/`SRV-6-C` 在此之上增量补邀请界面、项目 IM 与本地副本清理而无需推倒重写；落实真实成员身份核验、未共享项目与 `"personal"` 分区硬拒绝（附安全拒绝测试）、在途撤权即时阻断回写与广播、短暂断网与重启持久恢复；**焊死共享项目 AI 归属边界**（AI 任务仅消费发起人自有模型与获准权限、按所见文档版本提交防覆盖新输入、历史与活卡明确标注「AI（发起人）」，严禁成员借共享项目盗用他人密钥或接管他人本机会话）；**承接 [`66`](66.md) 交接落地共享项目多人真人批准票数门**（经 `113-3` `UnifiedPermissionService` 与 `modules/acceptance` 核对独立真实成员票数，AI 永不计真人票数；单人项目维持默认 1 人）；协同线协议演进遵守 `REL-4-A` 轻量跨版兼容与极简 `C-12` 底线。界面从[整体设计](../../../../docs/design/whole-product/README.md)的 SRV-3 初版接着细化，不另起一版，确认后再写界面代码。 | 共用本批前置 |
| <a id="srv-3-item-2"></a>`SRV-3-B` · 双真实独立身份端到端协作验证与未覆盖对象清账（PR 2） | 使用两个真实独立线上账号与双客户端环境，端到端实测验证 `Pages` 多人同时输入合并、人与 AI 交错修改、实时广播撤权、断网重连与应用重启后两边持久结果完全一致，并逐一列清首版尚未接入实时共编的其余插件对象缺口清单移交 `SRV-4`／`SRV-6` | `SRV-3-A` 合入且双真实独立身份／线上环境具备 |

<a id="review-2026-11-25"></a>

## 11-25 路线优化拍板（[决定 66](../decisions.md#decision-66)、插件平等、`#2307`）

- **通用协同合同零特权 ＋ 共享项目 AI 发起人边界（2026-11-25 用户拍板）**：实时共编沉淀为 `contracts`/`plugin-sdk` 通用能力由 `Pages` 首个消费，严禁在宿主写死 `Pages` 分支；共享项目内 AI 执行严格绑定发起人自有模型／授权并明确标出「AI（某人发起）」，杜绝跨成员盗用密钥或远程控机。
- **拆为 `SRV-3-A`（工程实现）→ `SRV-3-B`（双真账号线上实测与缺口清账）串行 2 PR（2026-11-25 用户拍板）**。

<a id="goal-prompt"></a>

## Goal Prompt

把下面对应那一段复制给执行该 PR 的会话。

### `SRV-3-A`（PR 1：平台通用实时协同合同、访问拦截与 `Pages` 人机共编实现）

```text
你在 Molis Work 仓库里推进路线书第 SRV-3 批的 Sync-Host 单主人链小 PR `SRV-3-A`「平台通用实时协同合同、项目三档拦截、在途撤权与 Pages 人机共编实现」（叠栈于 SRV-2-A，不等待 SRV-2-B 其余非 pages 插件；合入后立即解锁 SRV-6-A 与 SRV-5-A 的 runtime-project-copy 小 PR）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-3.md 的 #srv-3-item-1 为准。

服务端批：我没明确说开工前只做只读核查和设计；严禁手改 horizontal/account；Rust 改动必过 native-checks.mjs rust，协同线协议演进遵守 REL-4-A 轻量跨版兼容与极简 C-12 底线。

原需求：specs/team-collaboration/spec.md（§2.5、TCO-11～15）

本 PR 交付：
1. `SRV-3-A` 团队关键协作实现（#srv-3-item-1）：先完成多人在线光标共编、AI 发起人标识、权限变化与恢复定样获我确认（zh/en/ja 三语，保 Pages 私有样式预算不涨）；在 contracts/plugin-sdk 落地通用实时协同能力并由 Pages 基于 SRV-1-2/SRV-2-B 统一 snapshot+delta 格式首个声明接入（严禁在宿主写死 Pages 分支）；按决定 84 R-19 一次落地最小共享项目成员增删 API ＋ 单套三档 UnifiedPermissionService ACL 内核 ＋ 单套在途撤权通道供 SRV-3-B 直接实测及 SRV-6 增量扩展；落实真实身份与项目三档拦截、严禁泄露 personal 分区与 personSettings（R17，附拒绝测试）、在途撤权即时阻断、断网重启恢复，以及共享项目 AI 严格使用发起人模型／授权、绑定所见版本防覆盖并标明「AI（发起人）」；同步承接 66 交接落地共享项目多人真人批准票数门（经 UnifiedPermissionService 与 modules/acceptance 核对独立真实成员票数，AI 永不计真人票数）。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `SRV-3-B`（PR 2：双真实独立身份端到端协作验证与未覆盖对象清账）

```text
你在 Molis Work 仓库里推进路线书第 SRV-3 批的线上验收小 PR `SRV-3-B`「双真实独立身份端到端协作验证与未覆盖对象清账」（纯证据与台账小 PR，不阻塞 SRV-4 / SRV-5-A / SRV-6-A 并行开发）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-3.md 的 #srv-3-item-2 为准。

原需求：specs/team-collaboration/spec.md（TCO-11～15）

本 PR 交付：
1. `SRV-3-B` 双身份真实协作验证（#srv-3-item-2）：用两个真实独立线上身份与双客户端实测 Pages 同改合并、人与 AI 交错修改、实时广播撤权、断网重连与重启收敛一致，明确列出其余尚未覆盖的插件对象缺口台账移交 SRV-4／SRV-6（严禁以单机合成替身冒充双真账号验收）。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[TEAM]: ../../../team-collaboration/spec.md
