# SRV-6 · 团队完整产品

[执行目录](../../spec.md#server-batch) · [服务端批总则](../server-batch.md#server-batch) · [上一批 SRV-5](srv-5.md) · [下一批 SRV-7](srv-7.md) · [执行规则](../execution-rules.md)

<a id="srv-6"></a>

**交付进度**　交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见[收尾规则](../batch-runbook.md#delivery-status)），不手改[交付状态表](../delivery-status.json)，合入 `main` 后自动同步三个视图。

## 给人讲清楚

这一批承接原第 `79`～`81` 三大批，按[决定 86](../decisions.md#decision-86) 解耦并发与按单插件拆小 PR：先合 **`SRV-6-A`**（只要 `SRV-3-A` ACL 内核合入即可与 **`SRV-5-A`** 并行开干，合入后即与 `SRV-4-2` 共同解锁 **`SRV-7-A/B`**），再将 **`SRV-6-B` 拆成 20 个插件各自独立的小 PR 并行经 Merge Queue 快合**（严禁 20 插件巨型 PR），最后由 **`SRV-6-C`** 收口撤权本地清理与双真成员验收：

1. **`SRV-6-A` · 团队身份、项目共享邀请、三档统一访问与项目讨论 IM（PR 1，原 `79`）**：选定项目邀请与移出成员，按「查看、编辑、管理」三档经 `113-3` `UnifiedPermissionService` 统一把关（覆盖列表、搜索、引用、AI 取材、**Skill 与 Character「谁能修改」修改权控制［只留用最新版，默认仅所有者/管理员或显式授权成员可改］**与同步），跑通项目讨论 IM；严守**「个人空间、其他项目、私人账号凭据、外部 AI 会话与个人空间未发布原件一丝不漏」**（已发布给该项目的资产按[决定 72](../decisions.md#decision-72) ① 仅按资产 UUID 与权限只读取用），并按[决定 70](../decisions.md#decision-70)（`D-45`）**共享项目默认只启用项目技能**（不默认暴露成员个人全局技能，自然取消吓人的 V13 警告弹窗）。
2. **`SRV-6-B` · 全量 20 个平等插件分层协同、在线光标与人机任务接续（PR 2，原 `80`）**：按 `SRV-1-2`／`SRV-4-1` 定好的分层规则，把 `Pages` 富文稿实时增量共编（在线成员、光标选区）和其余 19 个平等 UPP 分区插件（含 `112-2` 瘦身后 4 表 `Jelly`、待办、数据表、`PPT` 等）的按行／字段版本化协同、人与 AI 交错修改（守 `SRV-3` 发起人自有模型／授权边界）及任务交接全部接通。
3. **`SRV-6-C` · 在途撤权、自动清退被移出项目本地副本（保住本人离线草稿）与两名真实成员完整项目验收（PR 3，原 `81`）**：成员退出或被移出后服务端立即切断读写，客户端联网收到撤权后**自动清理该共享项目在本机的分区库副本及搜索／总览索引**（若该成员恰有断网期间自己刚敲的未提交增量，单独另存到其个人 `system.shelf` 置物架防丢字，如实不承诺抹除此前已导出到桌面外的文件）；最后由两名真实成员从头到尾合作完成一个真实项目。

**IM 衔接**　[132-6](132.md#batch-132-item-6) 已纳入 1.0 前本地验收。SRV-6-A 核对现有 Rust 服务与云端适配，接成员身份、可见范围、按接收者授权的引用与活卡。SRV-6-C 用两个真实成员复验授权变化、断线、重连、撤权和本人离线草稿。见[交接范围](../../../archive/project-discussion/spec.md#handoff)。

<a id="srv-6-im-waiting"></a>**没发出去的消息**　[用户 12-21 决定](../decisions.md#policy-audit-1221)：没发出去的消息在讨论里显示「待发送」，联网后自动发出，发出前可撤回修改或删除。宿主已备好两个地址：`GET …/api/cloud-im/rooms/:id/waiting` 列出还没到达的消息；`POST …/waiting/:client/withdraw` 取回一条，已经发出的会如实告知。被服务端拒绝的消息带原话和原因留着，不再重发。SRV-6-A 接讨论页面时用它们，页面上不再写「发送失败」。宿主自己不知道网络何时恢复，页面联网后要刷新一次讨论，排队的消息才会发出。

<a id="srv-6-group-chat"></a>**群聊用这一套后台**　[本人 12-25 决定](../decisions.md#decision-126)：1.0 的群聊用云端讨论，放在右栏现有的那一处；没登录或没有团队时，右边仍是本机的讨论。助理要读群聊，由项目负责人准一次、随时能收回，收回后立即读不到（经 `UnifiedPermissionService`，不另设名单）。12-25 按代码核过，`SRV-6-A` 接页面时要补的是：

- 右栏的讨论只连本机（`side-tools/discussion/room.ts`）。云端那几条路（`…/api/cloud-im/*`）已经能读写消息、开话题、分享、查找和发出排队的消息，还没有页面在用。团队空间现在不画讨论入口，接通后再画。
- 云端回答里的成员和未读固定为空（`cloud-im-http.ts` 的 `members`、`unread`），右栏的头像、未读和通知都要靠它们。
- 本机有、云端没有的四样：改和删自己的话（删了能撤）、结论和它的依据、从别处带来的摘录、一句话放进事项（`discussion.message.read` 只读本机）。先在服务端补齐，再切过去，免得进了团队反而少功能。
- 助理现在没有读讨论的动作，提示词也不提。加一个要授权的读取动作，受众只给助理，范围是这个项目的群。
- 接通以后，本机自建群、它的邀请链接和独立聊天页（`modules/local-collab/src/im` 的 `invite`、`http.ts` 的 `/im`）整条删掉；`S-61` 的用例跟着删，动之前先报本人。

## 交付与前置

- **阶段／类型**：服务端；产品线（团队完整产品）；底层与架构
- **需求来源**：[团队协作 §2～2.5、TCO-01～15][TEAM]、[身份与访问方案][IDENT]、[决定 70](../decisions.md#decision-70)（`D-45`/`D-56`）
- **前置／待决**：由用户发令开工（严守[决定 24](../decisions.md#decision-24)与 `D-56` 排在个人主力打磨之后）；按[决定 86](../decisions.md#decision-86) 按段解耦前置——**`SRV-6-A`** 仅等 [`SRV-3-A`](srv-3.md#srv-3-item-1)（ACL 内核）、[`111`](111.md)、[`113`](113.md) 与 [`REL-5`](rel-5.md)（**不等 `SRV-5-A` 全部合完即可与 `SRV-5-A` 并行启动**！）；**`SRV-6-B`** 各单插件小 PR 等 `SRV-6-A` + [`SRV-4-1`](srv-4.md#srv-4-item-1) + 该插件在 `SRV-2-B`/`SRV-5-A` 中的同步小 PR 合入（每完成一个插件即可立刻解锁该插件的协作小 PR！）；**`SRV-6-C`** 等 `SRV-6-B` 与 [`117`](117.md)/[`121`](121.md)/[`122`](122.md) 共享消费能力及双真成员环境就绪
- **可并行项**：**`SRV-6-A`**（独占 `server/src/im/*`、`modules/local-collab/src/im/*`、`apps/local-host/src/cloud-im-*.ts`）与 **`SRV-5-A`** 并发推进；`SRV-6-A` ＋ `SRV-4-2` 合入后，**[`SRV-7-A/B`](srv-7.md) 立即与 `SRV-6-B`/`SRV-6-C` 并行推进**（目录 100% 隔离）
- **UI 要求**：复用 `SRV-1`、`SRV-3`、`SRV-4` 已定样，补齐共享／邀请／讨论与撤权离线草稿转存差异定样（覆盖 `zh`/`en`/`ja` 中英日三语，跑 `113-2` 精简真护栏＋新增界面按需懒加载＋`91B-4` 轻量静态样式）；发现恢复缺口先修再验
- **粒度**（[决定 86](../decisions.md#decision-86) 彻底替代旧「合为 1 个高内聚 PR」切法）：① **`SRV-6-A`**（Mode L，独立小 PR：团队邀请/ACL UI + 项目 IM，独占 `server/src/im/*`、`modules/local-collab/src/im/*`、`apps/local-host/src/cloud-im-*.ts`）；② **`SRV-6-B`**（Mode P，**按单个插件拆 19～20 张独立小 PR 并行经 Merge Queue 快合**——每 1 个插件 = 1 个独立小 PR，严格只改 `plugins/native/<p>/src/` 协同绑定，**严禁跨 20 个插件打大 PR**）；③ **`SRV-6-C`**（Mode C，撤权本地清理／Shelf 离线草稿转存与双真实成员验收 PR）。
- **Decision 86 预评估摘要**（[决定 86](../decisions.md#decision-86)）：切片为 **`SRV-6-A`**（Mode L / T1+rust，独占 `server/src/im/*` + `cloud-im-*.ts`，与 `SRV-5-A` 并发且合入后立即解锁 `SRV-7`）→ **`SRV-6-B`** 拆为**按单插件独立的 ~20 张小 PR**（Mode P / T0→T1，目录 100% 隔离，Merge Queue 3–5 批合，与 `SRV-7-A/B` 并发）→ **`SRV-6-C`**（Mode C / T1+双真账号验收；**严禁触碰 `server/src/lib.rs` 且保持 `SRV-3-A` 撤权通道契约不可变**，以保障 `SRV-7-A` 在 `server/src/lib.rs` 挂载 `mod team_memory;` 零冲突并行）。**开工前仍须基于当时 `origin/main` 实查执行 Step-0 批前拆解与模式评估。**
- <a id="package-notes-srv-6"></a>**代码放哪（2026-12-23 分包检查）**：云端讨论（`cloud-im-client.ts`、`cloud-im-http.ts`）还没有页面在用，先不动。`SRV-6-A` 开工前核查时看一次：要不要和本机讨论归到同一个主人；`cloud-im-http.ts` 里的未读和成员（`unread`、`members`）现在固定为空，接页面时要核对。
- <a id="srv-6-browser-drafts"></a>**被移出团队时，浏览器里没发出的回复（2026-12-23 分包复查）**：宿主里待发的聊天、页面草稿和团队记忆会先存进「随手放」。写在输入框里、还没点发送的回复存在浏览器里，按「本人＋团队空间」分开放。没问过本人，所以不删；人已经进不去那个空间，所以也读不到，重新被邀请后才会再出现。`SRV-6-C` 做离线草稿转存时一起定。

| 交付项 | 做什么、产出什么 | 该项前置 |
| --- | --- | --- |
| <a id="srv-6-item-1"></a>`SRV-6-A` · 团队身份、项目共享邀请、三档统一访问拦截与项目讨论 IM（PR 1，原 `79`） | **[决定 84](../decisions.md#decision-84)（R-19）增量扩展**：直接站在 [`SRV-3-A`](srv-3.md#srv-3-item-1) 已落地的最小共享项目成员 API 与单套三档 `UnifiedPermissionService` ACL 内核之上增量补齐（零推倒重写）：项目显式共享、完整成员邀请／退出／移除界面、三档统一资源访问全入口覆齐（列表、搜索、引用预览、简报、AI 取材、**Skill 与 Character 无版本最新版下的「谁能修改」权限控制［默认所有者/管理员或显式授权成员可改，其余成员只读用最新版］**、直接调用与同步，不为单个插件另造成员表）及项目讨论 IM（卡片按接收者权限过滤、`@` 插件／助理活卡）；**焊死共享隔离红线与 `111-1` 跨成员发布资产交接**（[决定 66](../decisions.md#decision-66) R9/R17、[决定 70](../decisions.md#decision-70) `D-45`、[决定 72](../decisions.md#decision-72) ①、`S-personal-partition-reserved`、`S-person-settings-private`：严禁共享 `"personal"` 个人空间、`personSettings`、私人连接凭据、`115-6`/`115-12`（原 `60`）外部会话与个人空间未发布原件，项目内引用仅存不透明 `lineage_id` 与资产 UUID 绝不泄露发布人个人空间原件明文标题／id；**承接 [`111-1`](111.md#batch-111-item-1) ③ 交接**：发布人按资产 UUID 上传固定版本至产物仓、共享项目获准成员按 UUID 只读下载并经 `UnifiedPermissionService` 校验跨成员权限，发布人撤回发布或成员被移出项目时立即收回跨成员 UUID 读权并清理本机缓存副本；**共享项目默认只启用项目技能**，不再默认暴露个人技能，彻底取消吓人的 V13 警告弹窗）。界面从[整体设计](../../../../docs/design/whole-product/README.md)的 SRV-3 初版接着细化，不另起一版，确认后再写界面代码。 | 共用本批前置 |
| <a id="srv-6-item-2"></a>`SRV-6-B` · 全量 20 个平等插件分层协同、在线光标与人机任务接续（按单插件拆独立小 PR 并行，原 `80`） | **按[决定 86](../decisions.md#decision-86) 按单个插件拆成独立小 PR 并行经 Merge Queue 快合（严禁把 20 个插件扫进 1 个大 PR）**：每 1 个插件 = 1 张独立小 PR（严格只改 `plugins/native/<p>/src/` 协同绑定），将 `SRV-3` 验证过的协同底座与 `SRV-4-1` 定稿扩展至全部 **20 个平等 UPP 分区插件（含 `112-2` 瘦身后 4 表 `Jelly`）**：`Pages` 富文稿实时增量共编（成员在线状态、光标／选区、局部本人撤销）＋其余关系表插件按行／字段版本化因果同步与显式冲突保留；打通人与 AI 交错修改（AI 绑定发起人模型／授权与所见版本防覆盖、标明「AI（发起人）」）及跨成员任务与结果接续 | `SRV-6-A`、[`SRV-4-1`](srv-4.md#srv-4-item-1) 及该插件对应 `SRV-2-B`/`SRV-5-A` 同步小 PR |
| <a id="srv-6-item-3"></a>`SRV-6-C` · 在途撤权、本地副本清理（保本人离线草稿）、跨端恢复与双真实成员完整项目验收（PR 3，原 `81`） | **[决定 84](../decisions.md#decision-84)（R-19）增量扩展 ＋ [决定 86](../decisions.md#decision-86) 零碰撞守卫**：复用 [`SRV-3-A`](srv-3.md#srv-3-item-1) 单套在途撤权通道（**严禁触碰 `server/src/lib.rs` 且保持 `SRV-3-A` 撤权通道契约不可变**，保障并行 `SRV-7-A` 挂载 `mod team_memory;` 零冲突；零重建第二套撤权广播），补齐客户端离线／重连收敛、AI 旧快照保护与跨客户端持久结果；**焊死退出／被移出后的本机清理与防丢字规则**（联网收到撤权后自动卸载清理该共享项目本机分区库副本与搜索／总览投影；若成员有断网期间本人新输入的未提交增量，单独另存至本人 `system.shelf` 置物架，如实不伪称远程抹除已导出外部文件）；最终由两名真实成员在正式环境合作走完一个真实项目全流程 | `SRV-6-B` 合入且两名真实成员／正式环境具备 |

<a id="review-2026-11-25"></a>

## 11-25 路线优化拍板（[决定 66](../decisions.md#decision-66)、[`112-2`](112.md)、`#2307`）

- **拆为 `SRV-6-A` → `SRV-6-B` → `SRV-6-C` 串行 3 PR（2026-11-25 用户拍板）**：还原原 `79`/`80`/`81` 清晰分层，防止三批体量堆成一个巨型 PR。
- **结清撤权后本机离线副本清理与本人未发草稿保护边界（2026-11-25 用户拍板，同步写入 `team-collaboration/spec.md`）**：被移出或退出项目后客户端联网自动清退该共享项目本机分区库与索引，同时将本人断网期间刚敲的未提交增量安全转存至个人 `system.shelf` 防丢字。
- **2026-11-28 瘦身对齐（[决定 70](../decisions.md#decision-70) `D-45`/`D-56`/`BLIND-12`/`BLIND-25`／[`113`](113.md)）**：共享项目默认仅启用项目技能、不默认暴露个人技能，自然消除 V13 恐吓弹窗；三档访问判定统一接入 `113-3` `UnifiedPermissionService`；项目讨论 IM 全面复用 `113-5`/`113-6` `BLIND-12`（`server/src/im/subjects.ts` 兼容 `plugin_uuid`、`server/src/http.ts` 2 MiB 与三语错误码）及 `113-8` `BLIND-25` 合并后的 `D6-04` 统一聊天底座（独立 `packages/im-ui/` 与 Goals 耦合 `server/src/continuity/` 已退役）。

<a id="goal-prompt"></a>

## Goal Prompt

把下面对应那一段复制给执行该 PR 的会话。

### `SRV-6-A`（PR 1：团队身份、项目共享邀请、三档统一访问与项目讨论 IM）

```text
先核对 132-6 的本机交接与已有云端路径，只在此补多人身份、权限与讨论交互。
你在 Molis Work 仓库里推进路线书第 SRV-6 批的单职责小 PR `SRV-6-A`「团队身份、项目共享邀请、三档统一访问拦截与项目讨论 IM」（SRV-3-A ACL 内核合入后即可与 SRV-5-A 并行启动；合入后立即解锁 SRV-7-A/B）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估（独占 server/src/im/*、modules/local-collab/src/im/*、apps/local-host/src/cloud-im-*.ts 与邀请/ACL UI，绝不顺手改多插件目录）。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-6.md 的 #srv-6-item-1 为准。

服务端批：我没明确说开工前只做只读核查和设计（严守决定 24 与决定 70 D-56 排在个人主力打磨之后）；严禁手改 horizontal/account；协同线协议演进遵守 REL-4-A 轻量跨版兼容与极简 C-12 底线。

原需求：specs/team-collaboration/spec.md（§2～2.3、TCO-01～10）；docs/modules/identity-team-access.md

本 PR 交付：
1. `SRV-6-A` 团队身份、项目共享与讨论 IM（#srv-6-item-1）：确认共享、邀请、三档权限与讨论界面定样（zh/en/ja 三语；按决定 70 D-45 共享项目默认仅启用项目技能，不再弹吓人的 V13 个人技能警告窗）；实现项目邀请／退出／移除、查看／编辑／管理三档全入口统一访问拦截（收归 113-3 UnifiedPermissionService，含 Skill 与 Character 无版本最新版下的「谁能修改」权限控制［默认所有者/管理员或显式授权成员可改］，附未共享项目、personal 分区、personSettings、私人凭据、外部会话与个人空间未发布原件零泄露安全拒绝测试［决定 72 ① 发布 + 引用，项目引用不露原件明文标题/id］，并承接 111-1 ③ 落地跨成员发布资产按 UUID 权限校验与撤回/撤权缓存清理，R9/R17）及项目讨论 IM。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `SRV-6-B`（按单插件拆 ~20 张独立小 PR 并行，严禁跨 20 插件大 PR）

```text
你在 Molis Work 仓库里推进路线书第 SRV-6 批 `SRV-6-B`「全量 20 个平等插件分层协同、在线光标与人机任务接续」（与 SRV-7-A/B 并行）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估，严格按决定 86 按单个插件拆成独立小 PR 并行经 Merge Queue 快合（每 1 个插件 = 1 张小 PR，严格只改 plugins/native/<p>/src/ 协同绑定，严禁把 20 个插件扫进 1 个大 PR）。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-6.md 的 #srv-6-item-2 为准。

原需求：specs/team-collaboration/spec.md（§2.5、TCO-11～15）

本组单插件小 PR 交付：
1. `SRV-6-B` 单插件内容协同与工作接续（#srv-6-item-2）：按 SRV-1-2／SRV-4-1 将分层协同接入目标插件（Pages 富文稿实时增量共编带在线光标选区 ＋ 其余 19 个含 112-2 瘦身后 4 表 Jelly 的关系表插件按行／字段版本化因果同步与冲突保留），打通人与 AI 交错修改（守发起人自有模型／授权与所见版本防覆盖）与任务接续，跑 113-2 精简真护栏＋新增界面按需懒加载＋91B-4 轻量静态样式与 zh/en/ja 三语。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

### `SRV-6-C`（PR 3：在途撤权、本地副本清理［保本人离线草稿］与双真实成员完整项目验收）

```text
对照 132-6 的本机交接，用双真实成员验证讨论撤权、重连和草稿恢复，单人证据不能代替。
你在 Molis Work 仓库里推进路线书第 SRV-6 批的收口小 PR `SRV-6-C`「在途撤权、本地副本清理（保本人离线草稿）、跨端恢复与双真实成员完整项目验收」（与 SRV-7-A/B 并行；严禁触碰 server/src/lib.rs 且保持 SRV-3-A 撤权通道契约不可变）。照 specs/post-anticorruption-roadmap/reference/batch-runbook.md 推进，开工前先过决定 86 Step-0 批前拆解与模式评估。交付、前置和边界以 specs/post-anticorruption-roadmap/reference/batches/srv-6.md 的 #srv-6-item-3 为准。

原需求：specs/team-collaboration/spec.md（§2.2、§2.5、TCO-01～15）

本 PR 交付：
1. `SRV-6-C` 撤权清理恢复与双真成员验收（#srv-6-item-3）：落实在途撤权即时阻断、离线重连收敛、退出或被移出后客户端联网自动清退该共享项目本机分区库与索引（若有本人断网期间刚敲的未发增量，单独另存至个人 system.shelf 防丢字，zh/en/ja 三语提示），并由两名真实成员在正式环境合作跑完一个真实项目全程留证。

交付进度只登记一次。交付 PR 正文末尾写 `<!-- delivery ... -->` 回执块（规则见 batch-runbook.md#delivery-status），不手改 specs/post-anticorruption-roadmap/reference/delivery-status.json，合入 main 后自动结算并区分 partial 与 done。只读或已移交的项不填。
```

[IDENT]: ../../../../docs/modules/identity-team-access.md
[TEAM]: ../../../team-collaboration/spec.md
