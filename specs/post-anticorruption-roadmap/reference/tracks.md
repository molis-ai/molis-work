# 轨道、分工与冲突规则（`01`～`134`）

[执行目录](../spec.md) · [参考分类](../spec.md#reference)

<a id="section-5"></a>

## 冲突面与轨道

轨道只划定独占的目录与枢纽写锁：一条并行泳道独占自己的目录，枢纽文件只在专门的合同/底座 PR 改动，并行插件/业务小 PR 严禁顺手改枢纽；互不碰同一批文件的独立插件与独立功能拆成**清晰独立小 PR** 全宽并发（彻底禁止跨插件/跨功能大规模大 PR），共享耦合枢纽则在同一条单主人泳道上按职责拆聚焦小 PR 顺序/栈式推进（`pnpm worktree:new <b> --from lane/<a>`），绝不干等合并。按[决定 85](decisions.md#decision-85)与[决定 86](decisions.md#decision-86)（2026-12-06，盖过[决定 34](decisions.md#decision-34) 禁写手子代理与手工双刷 `#1743` 认领板），**每个批次开工前必须先执行 Step 0 实码拆解与模式评估**（拆小检查 → 文件防撞检查 → Wave-0 解耦检查 → `Mode S/L/P/C` 与 `T0/T1/T2` 定级），允许对互不重叠子目录/插件派并发写手子代理并各自输出独立清晰小 PR（借 Merge Queue `min=3, max=5` ＋ `test-selection` 批合并）；进展以开放/合入的 PR 与自动全景图为准（[泳道并行研发手册](batch-runbook.md)）。会话分角色治理：写手会话短平快、PR 完毕即关；多泳道 Mode P 波次如设统筹会话，保持常驻极薄（只留摘要与 `#seq` 引用、不贴大文件或长日志、波次边界 `/compact`）。下表最后一列只写边界与评审归属，不指定由哪个会话来写。历史热点与旧人员建议见[历史记录](baseline-and-history.md#track-history)。

| 轨道 | 这条轨道独占的文件 | 主要的活 | 有效归属与协作 |
| --- | --- | --- | --- |
| A 助理与输入 | `apps/workbench/src/scripts/client/assistant-*.ts`（`assistant-island.ts` 已拆成 24 个）、`apps/local-host/src/assistant/`、`packages/contracts/src/services/assistant.ts`、共用输入组件（新建的 `packages/design-system/src/composer*.ts`、`packages/plugin-sdk/src/ui/composer.ts`；D 已有文件里的导出行由 D 评审，统筹 2026-11-04 批）、助理的词典 | 统一输入框、个人助理的引导接点、回执余项、每日简报、主动助理 | 借用本轨文件按规则 7 由本轨落 |
| B Coding | `plugins/native/coding/`、Git、Diff 及 Files 退役涉及的现有消费者 | harness、下一阶段、质量保证、代码现代化 | 独立片交接需明确记录 |
| C1 合同与 SDK | `packages/contracts/src/platform/`、`packages/plugin-sdk/`（UI 子路径除外）、`packages/plugin-runtime/`、`packages/kernel/`（`ActionService` 与目录、分发；列在 `scripts/package-owners.mjs` 的共享核心，`docs/system/PACKAGE-BOUNDARIES.md` 列「深」）、`packages/storage/`（SQLite、Filesystem、Blob 适配与升级链；适配层在 `packages/storage/src/adapters/`，见 `PACKAGE-BOUNDARIES.md`）。两包按[第 05 批主会话裁定第 3 条](batches/05.md#batch-05-rulings)归本轨，之前表里没写 | 公共资料/目录、技能包、场景/角色/页面、授权及人审的合同，以及服务端批里的同步合同；Runtime 与统一扩展进程协议；对抗式审查的 SDK 收拢；合同评审 | 公共合同台（C 轨）负责合同的跨批合审；批 02 由 Codex 收尾（[决定 26](decisions.md#decision-26)） |
| C2 AI 运行时 | `horizontal/agent-host/`、`horizontal/memory/`、`vendor/prologue-sdk/` | Prologue 采用与换包窗口、记忆、Skill/Context/MCP/Tool 四份策略、子代理的 Prologue 一半 | Memory 原负责人保留；暂停已于 11-11 撤回（决定 36） |
| C3 平台新服务 | 每项服务一个新的 `horizontal/<服务>/` 包（用户 11-01 定新的平台服务不进宿主，宿主只做装配）及纯平台模块 `modules/shelf/`（`packages/system-skills/` 已随 `113-5` `D3-06` 并入 `plugins/content`；原 `horizontal/evidence` 与 `horizontal/person-settings` 已于 `113` 收口并入 `packages/storage` 与 `apps/local-host`） | 观测和采集、评测、Sessions 历史与控制、智能呈现组合服务、主线、场景与生成页面的运行时、Attention、纯平台 `system.shelf`（`44B` 起归本轨与 D 协作）、`horizontal/plugin-studio` | 每个服务包是独立的独占文件，不同的包可以同时写 |
| D 外观与语言 | `packages/design-system/`、`apps/workbench/src/i18n/`、ui-host、`packages/contracts/src/ui/` 与 `ui.ts`、`packages/plugin-sdk/src/ui.ts`（字体皮肤语言 A 段落在这里）、`DESIGN.md`、平台设置页 | 工作台标签/分屏/导航、公共资料呈现、VUX 收尾、字体皮肤语言、生成页面承载与交互预览、「授权与放行」一页（产品建议 H1） | D 轨合审组件板新增；负责公共视觉与 UI 文件 |
| E 插件 | Coding 一族以外的 `plugins/native/<插件>/`、新插件包 | 体验债、风险、工作简报本体、创作台的插件侧实现、场景所需插件配置与结果落点、情境 W4～W6、插件小功能 | 插件实现与定样按已有分工 |
| F 场景引导与发布 | `apps/desktop/`、安装器、`docs/releases/`、引导页与引导路由 | 首次/项目/任务引导完整路径、设置映射、首日旅程；运行条件、签名与升级、正式 OAuth | 账号、证书、真实 Home 按原用户边界 |
| G 服务端 | 同步 Worker（`apps/sync-worker/`）、云端服务（`server/`）与团队协作服务（新的 `horizontal/` 包，见 C3 一行的用户决定）；各插件 Manifest 里的同步声明按规则 4 一起落；M2 的桌面一侧在 `apps/desktop/`，由 F 落（规则 7） | [服务端批](server-batch.md#server-batch)：同步合同、Worker、各插件接入、两台真电脑验收，团队协作与团队记忆，M2 的服务一侧；01～128 期间不开工 | 用户定开工，C 轨评合同，F 写桌面部分 |

本文里的“C 轨”“1·C”指 C1～C3 合起来。C1～C3 各有独占的文件，按文件判断冲突：同一批文件、同一份快照同一时间一个会话在改，不同的可以同时写（[决定 26](decisions.md#decision-26)取代决定 17 的「C 轨一个写手」）。

规则（**第 `113` 批之后以[决定 85](decisions.md#decision-85)、[决定 86](decisions.md#decision-86)与[批次与泳道执行手册](batch-runbook.md)为准**：每批开工前强制执行 Step 0 实码拆解与模式评估；按单个插件/单个独立功能拆清晰独立小 PR 并行，彻底禁止跨插件/跨功能大规模大 PR；`pnpm api:update` / `actions:update` 快照与 `#1743` 手工认领均已退役；Wave 0 用 `<200` 行极薄合同/解耦 PR［`W0-F` / `W0-P` / `W0-S`］冻结跨模块轮廓，波中仅追加可选字段；枢纽文件仅在专门合同/底座 PR 修改；日常 PR 走 T0/T1 不挂 `full-suite`，同 Hub 顺序小 PR 走栈式分支）：

1. **Wave 0 极薄合同与防撞拆抽屉先行（规则 1 按决定 85/86 更新）。** 要改跨模块 Manifest、SDK、`packages/contracts` 或被多路共踩的聚合热点（如 `locales/`、`agent-definitions/builtin-*`、`tests/prompt-registration.test.ts`）时，先以极薄 Wave 0 PR（`<200` 行纯类型/接口或拆抽屉，经认真评审，不再维护已随 `113-2` 退役的 `api:update`/`actions:update` 快照）冻结最小稳定轮廓（`W0-F` / `W0-P` / `W0-S`），立刻解锁下游全部单插件/单功能独立小 PR 并行；波中仅通过向后兼容的可选新增字段演进，不随意改名或删除已冻结字段。日常小 PR 走 T1 与精准 CI 分片（不挂 `full-suite`）。
2. **换包窗口。** 每个阶段最多换一次 Prologue 包，放在阶段中段。这一阶段要上游补的东西提前列进窗口清单一起提，窗口外不换包。阶段 1 不换包：记忆 P0 沿原暂停与负责人边界，恢复授权后只做不需上游的部分；要上游的仍进窗口一，排期不等于解除暂停。阶段 2 的窗口一装子代理、P5 协作；记忆 SDK 余项仅在原暂停解除后纳入，并补项目助理团、主对话与后台任务所必需且当前 SDK 尚缺的能力，已有合同直接复用；阶段 3 的窗口二装 Skill、Context、MCP、Tool 四份策略要的上游能力。
3. **切换窗口。** 字体皮肤语言的 C 段（全部插件的文字与样式一次切换）占一个窗口，在 16：B 段验完即切（用户 2026-11-03 定）。窗口里 E 轨不改插件的界面文字和样式，只做逻辑；新插件在窗口之前继续用现行写法（内置插件不写 `ui.locales`，决定 20、用户 2026-11-07 定），窗口里和存量一起转。窗口只管这些共享文件的合入时段，独立服务逻辑按实际依赖和所在轨道的批次推进。同步已移到 M1 之后的服务端批，不与这个窗口相交。
4. **枢纽文件写锁与单主人泳道（规则 4 按决定 85/86 更新）。** 聚合枢纽文件（`packages/contracts/*`、`packages/plugin-sdk/*`、宿主与外壳装配热文件、`scripts/generate-plugin-registry.mjs` 产物、`.github/workflows/*`、`tests/ci-product-subset.txt`、`pnpm-lock.yaml` 等，见[并行开发第 2 节](../../../docs/system/PARALLEL-DEVELOPMENT.md)）仅在专门的合同或底座 PR 改动，并行插件/业务小 PR 严禁顺手修改；共享耦合枢纽域（`horizontal/plugin-studio/`、`plugins/native/coding/`、`apps/local-host/src/assistant/*`、`packages/ui-host`+`mainline`+`attention`、`apps/desktop/src-tauri` 清单接线、`apps/local-host/src/home-backup.ts`）由单一主人泳道以职责单一小 PR 顺序/栈式推进，确保合并队列零冲突互踢。
5. **新插件与已有插件均按单插件独立小 PR 推进（决定 86）。** 跨 19/20 插件的基础升级（`111-2`+`104-1b`+`127-2b`+`91B-2/3`）及服务端同步/协同（`SRV-2-B`/`5-A`/`6-B`）一律按 **1 插件 = 1 清晰独立小 PR** 并行推进，严禁一个 PR 横扫全部插件；某个插件基础小 PR 一合入，即立刻解锁该插件的阶段 4 专项。
6. **单插件/单功能小 PR 并行 ＋ 并发写手子代理（决定 85/86 盖过决定 34）。** 独立插件与互不重叠的独立功能拆成各自清晰独立的小 PR 并行开发、经 Merge Queue 批合并；共享耦合枢纽域仍拆职责单一小 PR，但留在同一条单主人泳道上用 `pnpm worktree:new <b> --from lane/<a>` 栈式顺序推进，绝不并发互踩，也不再把全批揉成一个巨型大 PR。
7. **借文件由主人落。** 别的泳道需要改某条轨道独占的枢纽文件时，由该文件的主人在专门的合同/底座 PR（或 Wave 0 PR）先落（开放 PR 为唯一冲突依据，无需在 `#1743` 认领），需求方直接切栈式分支叠在后面。

<a id="section-5-1"></a>

### C 轨职责与写入边界

C1 管合同与公开 API（含三组极薄 Wave-0 解耦 PR：`W0-F`［`W0-A`/`W0-B`］、`W0-P`［`P0-A`/`P0-B`，按[决定 114](decisions.md#decision-114)随先用到的那一步先合］、`W0-S`［`SRV-1`］），C2 管 AI 运行时与换包，C3 管独立平台服务；实际顺序只维护在[执行目录](../spec.md#execution-batches)所链接的批次详情。设计与只读核查可以并行；实现按[决定 85](decisions.md#decision-85)／[决定 86](decisions.md#decision-86)在独占目录内按单插件／单独立功能拆清晰小 PR 并行推进（允许对互不重叠插件/子目录派并行写手子代理），同一份枢纽文件同一时间只在一个合同/底座 PR 中修改。

创作台、Sessions、团队仍是各自完整交付项，未分配的保持待分配；C/D/E/G 是所需的协作职责，不取代原任务负责人。服务端批开工后，合同同样按本文件规则 1 排队。

<a id="section-5-2"></a>

### 批次与轨道对照

认领前查这里：一项占哪条轨道，决定它要不要等别人。下面三张表现覆盖 `01`～`134`（含 `36A`／`44B`／`44C`／`63A`／`91B`、SRV-1～SRV-9、REL-1～REL-5，共 **137 个登记批**：整批单轨 62 批 + 整批不占用 11 批 + 逐项明细 64 批／195 项；其中 43～89 已并入 `114`～`126` 专项的旧项保留原行按专项读，不含已迁入服务端批的 10 个留号批与已并入 `114` 的留号批 72/48/68/77/78/82；2026-11-28 决定 70 节点为 120 活跃批／297 交付项），含暂缓的 130 和单独排期的 131、133、134，132 计入本期，与[执行目录](../spec.md#execution-batches)逐行对齐：2026-11-04 初始确认 87 批、203 个交付项；2026-11-08 随状态机能力并入 26-7／27-6／47-2／48-5；2026-11-11 25 提前纳入 `25-3`（现共 3 项）；2026-11-12 随事项线加 32-3，第 32 批不再整批在 A 轨；2026-11-13 随插件同等地位收口新增第 44 批（原 44～89 顺延为 45～90，上面的批次号已按新号写）并加 39-2、41-2；2026-11-14 发行拆成发行批（[决定 45](decisions.md#decision-45)）：26 保留 4 项（`26-5`、`26-7`、`26-8`、`26-9`，移走 26-1～26-4、26-6），加 REL-1～REL-5 共 11 项；2026-11-18 复查（[决定 52](decisions.md#decision-52)）：加 36A（7 项）与 63A（3 项，原 64-8、64-9 移入并加常驻层），72 并入 77 只留去处不再计入活跃批；同日新增 91（4 项，对话与执行流式丝滑化，[决定 54](decisions.md#decision-54)）、补记已合入的 41-3（#2086 已在 41.md 补行），并随后合并全产品界面／布局／行为反馈打磨与开发指引（[决定 55](decisions.md#decision-55)）：91（91A）扩为 5 项并新增 91B（4 项）；同日续编 92～99 共增 8 批、15 个交付项；2026-11-20 按[决定 58](decisions.md#decision-58) 追加 `100`～`105` 共 6 批、12 个交付项；2026-11-21 逐行复核校准为 110 个活跃批、274 个交付项（同步在执行目录补回 `25-3` 并移除本表残留的 72 行）；2026-11-22 随[决定 60](decisions.md#decision-60)／[决定 64](decisions.md#decision-64)／[决定 65](decisions.md#decision-65)（`#2221`/`#2222`/`#2259`）计入 `91-0a`／`91-0b`／`91-0c` 并随[决定 66](decisions.md#decision-66) 新增 `44B`、`106`～`111` 与 `48-6`（+7 批、+21 项，合计 117 活跃批、297 交付项）；2026-11-24 随 `44B` 收尾 `#2311` 新增 `44C`（+1 批、+3 项，合计 118 活跃批、300 交付项）；2026-11-25 按[决定 68](decisions.md#decision-68) 新增第 `112` 批（+1 批、+2 项）并逐批合并收敛拆 PR 交付行（净调 -11 项，实核总计 119 活跃批、289 交付项）；2026-11-28 按[决定 70](decisions.md#decision-70) 新增第 `113` 批（+1 批、+8 项，`113-1`～`113-8`，实核总计 **120 个活跃批、297 个交付项**）。2026-12-04 按[决定 82](decisions.md#decision-82)：`REL-4` 加 `REL-4-3`（+1 项），`SRV-8-1` 移为 `REL-4-4`（移动不增项）。2026-12-17 按[决定 106](decisions.md#decision-106)：原 `62-2` 从第 62 批移出，成为 `SRV-9-1`（+1 批、+1 项）。[全景图](https://molis-ai.github.io/molis-work/)按它算「可领」。执行目录增删或改名交付行时，同一个改动里改这里。

2026-11-29 按[决定 71](decisions.md#decision-71)：48、68、77、78、82 整批与 `73-A`、`83-A` 并入新增的 [114](batches/114.md)（原 8 项，2026-11-30 [决定 73](decisions.md#decision-73) ④ 并入 `86-B` 后共 9 项，整批在 E 轨），下面各表已改；上面的总数是改动前的，活跃批少 4 个（并入 5 个、新增 1 个）。

2026-11-30 按[决定 73](decisions.md#decision-73)：产品功能按模块收成 115～126 专项，每条专项整批占一条轨道：[115](batches/115.md) Coding 专项在 B 轨（Coding）；[116](batches/116.md) 记忆专项在 C 轨（AI 运行时）；[117](batches/117.md) 个人助理专项在 A 轨（助理与输入）；[118](batches/118.md) 引导与场景包专项在 F 轨（场景引导）；[119](batches/119.md) 情境与 Shelf 专项在 A 轨（助理与输入）；[120](batches/120.md) 输入与回执专项在 A 轨（助理与输入）；[121](batches/121.md) 智能呈现专项在 C 轨（平台新服务）；[122](batches/122.md) 主线专项在 C 轨（平台新服务）；[123](batches/123.md) 文稿与数据专项在 E 轨（插件）；[124](batches/124.md) 资料与外部连接专项在 E 轨（插件）；[125](batches/125.md) 日程待办与提醒专项在 E 轨（插件）；[126](batches/126.md) 外观与语言专项在 D 轨（外观与工作台）；已补入下方「整批在一条轨道」表。移走的各项（如 `43-1`、`53-x`、`64-x`）随专项占这条轨道，原批在下面各表里的行按专项读；`86-B` 随 114 在 E 轨。

2026-11-30 按[决定 74](decisions.md#decision-74)：新增 [127](batches/127.md) 提示词与文案资产治理，逐项分轨：`127-1` 在 C1（2026-12-05 [决定 84](decisions.md#decision-84) 调整为等 `110` 合入后开工，仍与 `111` 并行，避免 `modules/characters` 撞车）；`127-2`、`127-3` 在 C2；`127-4` 在 D；`127-5` 不归轨道（同 `113-1`）；已补入下方「逐项看」明细表末尾。决定 84 对后 113 巨型交付项允许批内拆小型串行 PR，不新增或改名既有交付项锚点与轨道归属。

2026-12-01 按[决定 76](decisions.md#decision-76)、[决定 77](decisions.md#decision-77)、[决定 78](decisions.md#decision-78)：原 `62-4` 拆为并行 [`62-4A`](batches/62.md#batch-62-item-4a)（Goal×TaskBoard 通用底座、3+1 插话、共享 `/plan→cells`、中性 `step_pause_mode`、Opt-In 对话板/清理接入、唯一共享 `/` `prompt-commands` 与退役 `ending-review`）∥ [`62-4B`](batches/62.md#batch-62-item-4b)（中性会话底座、`AgentReviewRow`、`agent-host` 二级函数口与单点 `project-guidance` 注入），随 [62](batches/62.md) 归 C 轨（主责 C2，与 `62-3` 并行）；[91B](batches/91b.md) 拆出前置 [`91B-0`](batches/91b.md#batch-91b-item-0)（D 轨，协作 C1/C3：工作台管道与 `C-10` 隔离、统一侧栏槽与从 `127` 移出的 `roles.ts` 遗留复核）→ [`91B-1`](batches/91b.md#batch-91b-item-1)（视觉打磨；5→1 审批卡、3→1 恢复卡、`ActionCardDeclaration` 与 `acceptance` 清理归 [`121-2`](batches/121.md#batch-121-item-2) 独占）；`115-2A` 随 [115](batches/115.md) 归 B 轨；新增 [`117-10`](batches/117.md#batch-117-item-10)（个人助理里的终端与唯一 3→1 PTY 宿主合流，仅限本人；[决定 111](decisions.md#decision-111)）随 [117](batches/117.md) 归 A 轨（协作 C3/D）。所有新增优化与双仓通用化均排在 113 合入之后，零打扰 113。2026-12-03 按[决定 79](decisions.md#decision-79)（`AEG-01`～`AEG-14`）：不新增独立批次，Agent 执行质量与防走歪增量及交叉审计拍板（`A1`–`A5`）全部挂入既有 `62-0`/`62-4A`/`62-4B`、`127-2`/`127-3`/`127-5`、`115`/`116`/`117` 原轨道。

2026-11-18 的 92～99 共新增 15 个交付项，逐项轨道接在下方明细表末尾。原有 7 条并入 6 个现有交付项，沿用 BL 上的维护人；73-3 的知识卡和权限夹具分文件执行。[排期与执行依赖](dependencies.md#deps-backlog-92-99)

2026-11-20 按[决定 58](decisions.md#decision-58) 新增 `100`～`105` 共 6 批、12 个交付项（均不等 `38～89`），逐项轨道接在下方明细表末尾，见[11-20 依赖表](dependencies.md#deps-2026-11-20-harness)。

2026-11-22～11-28 按[决定 64](decisions.md#decision-64)／[决定 65](decisions.md#decision-65)／[决定 66](decisions.md#decision-66)／[决定 68](decisions.md#decision-68)／[决定 70](decisions.md#decision-70) 增设 `91-0c`、`44B`、`44C`、`106`～`113` 与 `48-6`，并按子 PR 校准阶段 2～4、`REL-1`～`5` 与 `SRV-1`～`8`（实核总计 **120 个活跃批、297 个交付项**），逐项轨道接在下方明细表末尾，见[11-22 决定 66 依赖表](dependencies.md#deps-2026-11-22-demotion-upp)、[11-25 全路线优化依赖表](dependencies.md#deps-2026-11-25-full-optimization)与[11-28 决定 70 瘦身依赖表](dependencies.md#deps-2026-11-28-slimming)。

2026-12-10 按[决定 93](decisions.md#decision-93)：新增 [129](batches/129.md) 三件大迁移，逐项分轨：`129-1`（内置插件的外部服务驱动进扩展进程）在 C1，`129-2`（内置插件页面进浏览器隔离框）在 D，`129-3`（MCP 客户端凭据进密钥库）在 C1、改 `home-backup.ts` 时进 F 协作的单写主人链；已补入下方「逐项看」明细表末尾。

2026-12-11 按[决定 94](decisions.md#decision-94)：[129](batches/129.md) 加 `129-4`（插件联网走宿主转发口、守住 `C-04`），在 C1（扩展进程启动档位与宿主网络出口）；已补入下方「逐项看」明细表末尾。

2026-12-12 按[决定 95](decisions.md#decision-95)：[129](batches/129.md) 加 `129-5`（插件只认 UUID）与 `129-6`（内置插件也是标准插件包），都在 C1，协作 D；`129-1` 扩大为连插件种类一起删。已补入下方「逐项看」明细表末尾。

怎样算占用：

- **只有写实现的项占用。** 定样、只读核查、验收、文档治理不占，依据是[执行规则](execution-rules.md)的可并行项。
- **只有主轨道占用，协作轨道不占。** 协作部分要改别的轨道独占的枢纽文件时，按上面的规则 7 由主人先落合同/底座 PR，需求方切栈式分支推进。
- **碰同一批独占文件的实现项在单一主人泳道上以聚焦小 PR 顺序或栈式推进。** 互不碰同一批文件的独立插件与独立功能全部拆成清晰独立小 PR 全宽并发（彻底禁止跨插件/跨功能大规模大 PR）；C1～C3 按各自的独占目录判断（[决定 26](decisions.md#decision-26) / [决定 85](decisions.md#decision-85) / [决定 86](decisions.md#decision-86)）。
- **「不归轨道」的项没有主轨道。** 开工前先做 Step 0 实码拆解与模式评估，按 Mode S/L/P/C 划定独占写目录与单插件/单功能小 PR 边界；落在枢纽文件的改动走专门合同/底座 PR（规则 4）。

**整批在一条轨道：**

| 轨道 | 批次 | 其中不占用的项 |
| --- | --- | --- |
| A 助理与输入 | [09](batches/09.md)、[10](batches/10.md)、[11](batches/11.md)、[52](batches/52.md)、[54](batches/54.md)、[58](batches/58.md)、[59](batches/59.md)、[117](batches/117.md)、[119](batches/119.md)、[120](batches/120.md) | — |
| B Coding | [65](batches/65.md)、[67](batches/67.md)、[84](batches/84.md)、[85](batches/85.md)、[86](batches/86.md)、[115](batches/115.md) | — |
| C1 合同与 SDK | [05](batches/05.md)、[08](batches/08.md)、[20](batches/20.md)、[47](batches/47.md) | — |
| C2 AI 运行时 | [31](batches/31.md)、[41](batches/41.md)、[116](batches/116.md) | — |
| C3 平台新服务 | [28](batches/28.md)、[29](batches/29.md)、[30](batches/30.md)、[34](batches/34.md)、[60](batches/60.md)、[63](batches/63.md)、[121](batches/121.md)、[122](batches/122.md) | — |
| C（同批细分不同或未细分） | [22](batches/22.md)、[24](batches/24.md)、[36](batches/36.md)、[39](batches/39.md)、[42](batches/42.md)、[61](batches/61.md)、[62](batches/62.md) | [24-1](batches/24.md#batch-24-item-1)、[24-3](batches/24.md#batch-24-item-3)、[61-3](batches/61.md#batch-61-item-3) |
| D 外观与语言 | [07](batches/07.md)、[13](batches/13.md)、[14](batches/14.md)、[16](batches/16.md)、[40](batches/40.md)、[71](batches/71.md)、[126](batches/126.md) | — |
| E 插件 | [17](batches/17.md)、[18](batches/18.md)、[19](batches/19.md)、[38](batches/38.md)、[55](batches/55.md)、[69](batches/69.md)、[70](batches/70.md)、[114](batches/114.md)、[123](batches/123.md)、[124](batches/124.md)、[125](batches/125.md) | [55-3](batches/55.md#batch-55-item-3)、[55-8](batches/55.md#batch-55-item-8) |
| F 场景引导与发布 | [45](batches/45.md)、[75](batches/75.md)、[118](batches/118.md)、[REL-1](batches/rel-1.md)、[REL-2](batches/rel-2.md)、[REL-5](batches/rel-5.md) | [REL-1](batches/rel-1.md)（`REL-1-1`～`1-4` 外部资格与凭据，只核查和办理；`REL-1-5` 对外 SDK 净身拆分由 C1 协作，不阻塞 M1 发包） |

**整批都不占用：**

| 批次 | 负责轨道 |
| --- | --- |
| [01](batches/01.md) | 不属于任何轨道 |
| [03](batches/03.md) | D、A |
| [04](batches/04.md) | F |
| [21](batches/21.md) | C3 |
| [57](batches/57.md) | F |
| [76](batches/76.md) | C3 |
| [83](batches/83.md) | 不属于任何轨道 |
| [90](batches/90.md) | 不属于任何轨道 |
| [130](batches/130.md) | E |
| [SRV-1](batches/srv-1.md) | G、C1、C |
| [SRV-4](batches/srv-4.md) | G、C |

**逐项看（批内不止一条轨道，或含不归轨道的项）：**

| 交付项 | 名称 | 主轨道 | 占用 | 协作 |
| --- | --- | --- | --- | --- |
| [02-1](batches/02.md#batch-02-item-1) | 遗留事项、主人与唯一待办 | 不属于任何轨道 | 否 | — |
| [02-2](batches/02.md#batch-02-item-2) | 共享核心、SQLite 驱动与合同复位 | C1 | 是 | A、B、C2、E |
| [02-3](batches/02.md#batch-02-item-3) | 版本归一与重建清理 | 不归轨道 | 否 | — |
| [02-4](batches/02.md#batch-02-item-4) | 升级起点与合同规则 U0 | C1 | 否 | — |
| [02-5](batches/02.md#batch-02-item-5) | 对外许可口径与 BACKLOG 整理 | 不属于任何轨道 | 否 | — |
| [06-1](batches/06.md#batch-06-item-1) | 公共资料与 Files 退役 | C1、B、D | 是 | E |
| [06-2](batches/06.md#batch-06-item-2) | 文档记录协议与 SDK 共用实现 | C1 | 是 | A、B、E |
| [06-3](batches/06.md#batch-06-item-3) | 宿主调用整治与缓存核查 | 不归轨道 | 否 | — |
| [06-4](batches/06.md#batch-06-item-4) | 各包调用成本补齐 | C1 | 是 | E |
| [12-1](batches/12.md#batch-12-item-1) | Coding 执行、委派与可见状态 | B | 是 | A |
| [12-2](batches/12.md#batch-12-item-2) | 材料进入项目与 Coding 接续 | F | 是 | B |
| [15-1](batches/15.md#batch-15-item-1) | 确定组合平台服务 | C3 | 是 | — |
| [15-2](batches/15.md#batch-15-item-2) | 公共来源、呈现组件与首批入口 | D | 是 | A、B、C1、C3、E |
| [15-3](batches/15.md#batch-15-item-3) | 基础首页与 Feed 归属 | D | 是 | C1、E |
| [25-1](batches/25.md#batch-25-item-1) | 常驻、休眠与单 Home 执行恢复 | F | 是 | C2 |
| [25-2](batches/25.md#batch-25-item-2) | 按主人隔离升级失败 U3 | C1 | 是 | D |
| [25-3](batches/25.md#batch-25-item-3) | 回到上一版（U6 的回退，从 26-6 提前） | F | 是 | — |
| [26-5](batches/26.md#batch-26-item-5) | 插件升级 U4 | C1 | 是 | A、E |
| [26-7](batches/26.md#batch-26-item-7) | 状态与状态机合同与词表 | C1 | 是 | D |
| [26-8](batches/26.md#batch-26-item-8) | 状态词汇门禁与文档（原 27-6） | 不归轨道 | 否 | C1、D、E |
| [26-9](batches/26.md#batch-26-item-9) | 发行配置收拢 | F | 是 | C1 |
| [27-1](batches/27.md#batch-27-item-1) | 基础交互体验债 | E | 是 | A、D |
| [27-2](batches/27.md#batch-27-item-2) | 代码／Diff 及性能余项 | D | 是 | B |
| [27-3](batches/27.md#batch-27-item-3) | 首批文案与帮助 | D | 是 | A、B、E |
| [27-4](batches/27.md#batch-27-item-4) | Runtime、Goals 与沙箱余项 | C1 | 是 | E |
| [27-5](batches/27.md#batch-27-item-5) | 宿主出口、文档门禁与各包清理 | 不归轨道 | 否 | — |
| [32-1](batches/32.md#batch-32-item-1) | 主对话持续接单与后台任务控制 | A | 是 | — |
| [32-2](batches/32.md#batch-32-item-2) | 逐项产物、认可、返工与复核 | A | 是 | C1 |
| [32-3](batches/32.md#batch-32-item-3) | 事项线第一片：外壳、线、事件登记、事件卡与后台任务面板 | D | 是 | A、C1、C3 |
| [33-1](batches/33.md#batch-33-item-1) | Coding 任务与环境恢复 | B | 是 | — |
| [33-2](batches/33.md#batch-33-item-2) | 材料、大清单与重启接续 | F | 是 | — |
| [35-1](batches/35.md#batch-35-item-1) | 引导接入已有 Sessions | F | 是 | C3 |
| [35-2](batches/35.md#batch-35-item-2) | Coding A 期 | B | 是 | — |
| [36A-1](batches/36a.md#batch-36a-item-1) | 顶部栏：纸上的页签 | D | 是 | — |
| [36A-2](batches/36a.md#batch-36a-item-2) | 底栏：第十三版 | D | 是 | A |
| [36A-3](batches/36a.md#batch-36a-item-3) | 助理对话框、事件卡与收起态 | D | 是 | A |
| [36A-4](batches/36a.md#batch-36a-item-4) | Coding 逐屏 | B | 是 | D |
| [36A-5](batches/36a.md#batch-36a-item-5) | 设置页：一种写法 | D | 是 | — |
| [36A-6](batches/36a.md#batch-36a-item-6) | 首页：项目的第一页 | D | 是 | C3、E |
| [36A-7](batches/36a.md#batch-36a-item-7) | 动效落地与曲线收口 | D | 是 | — |
| [37-1](batches/37.md#batch-37-item-1) | 生成页面运行、采用与恢复 | C3 | 是 | C1、D、E、F |
| [37-2](batches/37.md#batch-37-item-2) | 事项切换与工作台状态 | D | 是 | B、E |
| [43-1](batches/43.md#batch-43-item-1) | 项目助理团执行与交付 | A | 是 | C2 |
| [43-2](batches/43.md#batch-43-item-2) | Dataset 汇总、追加与规模性能 | E | 是 | — |
| [44-1](batches/44.md#batch-44-item-1) | 合同去插件化 | C1 | 是 | C3、D、E |
| [44-2](batches/44.md#batch-44-item-2) | 项目指导回平台 | C3 | 是 | B、C2、E |
| [44-3](batches/44.md#batch-44-item-3) | 要求与认可：Goals 改为消费平台能力 | E | 是 | C |
| [44-4](batches/44.md#batch-44-item-4) | 终端执行解耦 | C3 | 是 | B、D、E |
| [44-5](batches/44.md#batch-44-item-5) | 其他插件去点名 | E | 是 | C1、G |
| [44-6](batches/44.md#batch-44-item-6) | 宿主与工作台去私路、Goals 可移除 | 不归轨道 | 是 | C1、D、E、F |
| [44-7](batches/44.md#batch-44-item-7) | 删除桌面胶囊、CLI 的 Goals 命令与 `goal-advance` | F | 是 | C2、E |
| [44-8](batches/44.md#batch-44-item-8) | 叙事与命名 | 不属于任何轨道 | 否 | — |
| [46-1](batches/46.md#batch-46-item-1) | 情境 W4 创建与准备声明 | E | 是 | C1、F |
| [46-2](batches/46.md#batch-46-item-2) | 通用任务引导与场景复用 | F | 是 | A、E |
| [53-1](batches/53.md#batch-53-item-1) | 回执与交互余项 | A | 是 | B、C2、E |
| [53-2](batches/53.md#batch-53-item-2) | 智能呈现第二片 | D | 是 | A、C1、C3、E |
| [53-3](batches/53.md#batch-53-item-3) | 主线第二片 | A | 是 | D、E |
| [56-1](batches/56.md#batch-56-item-1) | Attention 唤醒、角标与系统通知 | F | 是 | C3 |
| [56-2](batches/56.md#batch-56-item-2) | 切换后新入口文字与翻译复核 | D | 否 | — |
| [56-3](batches/56.md#batch-56-item-3) | N22 全量迁移与收口 | 不属于任何轨道 | 否 | A、B、C1、E |
| [63A-0](batches/63a.md#batch-63a-item-0) | 拆分 106KB `MemoryService` 巨类纯结构重构 | C2 | 是 | D |
| [63A-1](batches/63a.md#batch-63a-item-1) | 记忆形成质量与情景记忆（P2-01） | C2 | 是 | A、B |
| [63A-2](batches/63a.md#batch-63a-item-2) | Dreaming 空闲整理、按需查会话原话与静态常驻层（P2-02～05） | C2 | 是 | A、B、C1、C3 |
| [64-4/5](batches/64.md#batch-64-item-4) | 五套初始主动场景 Skill 与访谈初始化底座 | A | 是 | C2、E |
| [64-1/6/7](batches/64.md#batch-64-item-1) | 主动发现／周期报告、材料触发／历史回查与安静准备（决定 76 已删观察试用） | A | 是 | C2、C3、F |
| [64-2](batches/64.md#batch-64-item-2) | 智能组合第三片 | C3 | 是 | A、C2、E |
| [64-3](batches/64.md#batch-64-item-3) | 主线建议与消费 `108` `overview_projection` 的跨项目个人主线视图 | A | 是 | C3 |
| [66-1](batches/66.md#batch-66-item-1) | 写后报错当轮即时自修、有界迭代与简明检查结果（不分档）写回同一验收卡 | B | 是 | C1、C2 |
| [66-2](batches/66.md#batch-66-item-2) | 默认 1 路综合 AI 评审（共享缓存前缀深度复查／安全专科／对抗验证按需手动开启） | B | 是 | C2 |
| [73-B](batches/73.md#batch-73-item-3) | 整份 Home 换机导出导入 U7 与生成插件业务数据回读（`73-3 + 73-4`） | F | 是 | C1、E |
| [89-A](batches/89.md#batch-89-item-1) | 情境 W7 按需懒加载与总纲去硬编码收口 | E | 是 | A、B、C1、D |
| [89-B](batches/89.md#batch-89-item-2) | 回执阶段 6 各场景透明可查收口 | E | 是 | F |
| [89-C](batches/89.md#batch-89-item-3) | 全目录 Skill 评测结果与弱效分级治理（已与 `115-13` 解耦，决定 76/86） | A | 是 | C3 |
| [91-0a](batches/91.md#batch-91-item-0a) | 设计开发 Skill（`skills/molis-design-ui/`）、规范统一与 59→9 存量设计库收口 | D | 否 | — |
| [91-0b](batches/91.md#batch-91-item-0b) | 4 套皮肤/F1 字体/材质升级 + 原 `91-1` 共享底座 + 组件板 93 节 + 设置页 30 页收口 | D | 是 | C1、E |
| [91-0c](batches/91.md#batch-91-item-0c) | 可选列表组件与接入指引，目录转 91B-1，发布引用转 111-3a | D | 是 | C1、E |
| [91-1](batches/91.md#batch-91-item-1) | Design System 流式、布局与行为反馈统一底座（随 `91-0b` 提前交付） | D | 是 | C1 |
| [91-2](batches/91.md#batch-91-item-2) | 平台运行流合同、Prologue 与 Agent Host 热路径减负 | C2 | 是 | C1、D |
| [91-2T](batches/91.md#batch-91-item-2t) | 共用对话任务板，按对话读取、订阅和更新，共用任务板与过程页 | C2 | 是 | C1、D、A、B |
| [91-3](batches/91.md#batch-91-item-3) | 个人助理流式回答、任务板、过程播报与输入交互 | A | 是 | D |
| [91-4](batches/91.md#batch-91-item-4) | Coding 流式过程、任务板、长会话回看与输入交互 | B | 是 | C1、D |
| [91-5](batches/91.md#batch-91-item-5) | 后续开发指引与插件创作台规范同步更新（拆入 `91-0a` 先行落地 + `91-0b` 实装校准） | D | 是 | E |
| [91B-0](batches/91b.md#batch-91b-item-0) | U-1 先合 0a 的隔离框、实例与侧栏合同，再用一张 PR 交付 0b+0c 的分屏、嵌入、原处卡片定位、平台挂载与模块化 | D | 是 | C1、C3 |
| [91B-1](batches/91b.md#batch-91b-item-1) | 全局目录、入口、账号、市场、侧栏四视图、IM、4 个纯平台表面（Artifacts、Characters、Sessions、Shelf）视觉打磨与决定 63 令牌（创作台表面并入 114-2；5→1 审批与 3→1 恢复卡归 121-2） | D | 是 | C3、F |
| [91B-2](batches/91b.md#batch-91b-item-2) | 工作主干 9 插件 + 3 个统一连接器驱动全面打磨 | E | 是 | D |
| [91B-3](batches/91b.md#batch-91b-item-3) | 创作数据 5 + 收集知识 3 + 研发工具（Git/Diff）全面打磨 | E | 是 | B、D |
| [91B-4](batches/91b.md#batch-91b-item-4) | 全站轻动效收口与轻量确定性底线防回归守卫（`form`/`coding` CSS 已前移至各自小 PR，波尾纯静态门禁与黄金 E2E，决定 86） | 不归轨道 | 否 | B、D、E |
| [92-1](batches/92.md#batch-92-item-1) | 把图片下载的漏测命令补进手册 | E | 否 | — |
| [92-2](batches/92.md#batch-92-item-2) | 把「打开数据库会不会创建文件」写准确 | 不归轨道 | 否 | 存储包 |
| [92-3](batches/92.md#batch-92-item-3) | 让 Goals 测试即使报错也关干净 | E | 否 | Goals 测试 |
| [93-1](batches/93.md#batch-93-item-1) | 确认页面关掉时，两个正在做的请求各收到自己的取消原因 | 不归轨道 | 否 | 宿主插件页面生命周期 |
| [93-2](batches/93.md#batch-93-item-2) | 关掉侧栏浏览器后，清掉还没挂好的监听 | A | 是 | 宿主与安全 |
| [94-1](batches/94.md#batch-94-item-1) | 重新安装同版本开发 App 后，用上刚编出来的版本 | F | 是 | 桌面与发版 |
| [95-1](batches/95.md#batch-95-item-1) | 把 Feed 连数据库的旧函数名改准确 | E | 是 | Feed、同步调用方 |
| [95-2](batches/95.md#batch-95-item-2) | 资讯更新点过「现在做」，睡醒后直接做 | E | 是 | Feed |
| [95-3](batches/95.md#batch-95-item-3) | 错过的任务统一留七天，到期一次说清跳过了几件 | A | 是 | E（Feed、Schedule）、C1 |
| [96-1](batches/96.md#batch-96-item-1) | 编辑一项定时任务时，只查这一项 | C | 是 | E（Schedule） |
| [96-2](batches/96.md#batch-96-item-2) | 定时任务失败时，开着的详情立刻显示原因 | E | 是 | Schedule |
| [97-1](batches/97.md#batch-97-item-1) | 助理只汇报结果时，别占用继续干活的次数 | A | 是 | 助理存储 |
| [97-2](batches/97.md#batch-97-item-2) | 同一项目同时办完几件事，助理合起来报一次 | A | 是 | 助理汇报 |
| [98-1](batches/98.md#batch-98-item-1) | 让两家插件都能提供同一种材料，还能按来源挑 | C1 | 是 | 成果与过程项模块 |
| [99-1](batches/99.md#batch-99-item-1) | 在 Coding 的本轮变更里列出确实删掉的文件 | B | 是 | Coding |
| [100-1](batches/100.md#batch-100-item-1) | 路线书勘误、决定 57/58 落盘与 `100`～`105` 正式入列 | 不属于任何轨道 | 否 | — |
| [100-2](batches/100.md#batch-100-item-2) | 反效果门禁精准松绑与 CI 碎作业合并 | 不归轨道 | 否 | 门禁与 CI |
| [101-1](batches/101.md#batch-101-item-1) | 现役 P0 功能故障、英文模式断链与安全异常修复 | D | 是 | A、C1、E |
| [101-2](batches/101.md#batch-101-item-2) | 零误报死文件清理与热路径/生命周期泄漏止血 | C2 | 是 | A、C1、F |
| [102-1](batches/102.md#batch-102-item-1) | 工作台去 Layer 1 双套 iframe、拆插件基础 CSS 与清理前端热路径 | D | 是 | C1 |
| [102-2](batches/102.md#batch-102-item-2) | 沙箱批量 RSS/CPU 监控与 Tauri 桌面壳/端口/CLI 维护硬化 | F | 是 | C1 |
| [103-1](batches/103.md#batch-103-item-1) | 休眠项目唤醒索引、热点库长连接复用与 `ProjectLine` 纯读并发 | C1 | 是 | C3、F |
| [103-2](batches/103.md#batch-103-item-2) | Host/MCP/Sessions 热路径去全量扫描、异步化与高收益冗余清理 | C1 | 是 | C3、D |
| [104-1](batches/104.md#batch-104-item-1) | 单次 AI 调用与本人授权的备用模型（`104-1a` 统一选择、执行与逐次回执，`104-1b` 按实际调用逐插件核验） | C2 | 是 | E |
| [104-2](batches/104.md#batch-104-item-2) | 面向非技术用户的全站结构化三语报错转译与无损安全重试 | A | 是 | B、C2、D |
| [105-1](batches/105.md#batch-105-item-1) | 工作区命令授权与沙箱核验、重启续接和批量审批逐项结算 | C2 | 是 | A、B、C1、D |
| [105-2](batches/105.md#batch-105-item-2) | 单引擎子代理终态缓存核验（113 PR-4 已合二为一）、Mainline 增量校验与日常高频交互润色 | A | 是 | C2、C3、D |
| [44B-0](batches/44b.md#batch-44b-item-0) | P0 安全补洞：全局保留 `io.molis.work.` 前缀与修第三方前缀正则 | C1 | 是 | — |
| [44B-1](batches/44b.md#batch-44b-item-1) | 合同、SDK、纯平台身份与 Clean v1 存储改名（D5+U13） | C1 | 是 | C3、E |
| [44B-2](batches/44b.md#batch-44b-item-2) | Shelf 收归纯平台 `modules/shelf`、彻底删除旧 Alchemist、官方集成驱动化与宿主清零 | C3 | 是 | C1、C2、D、E、F |
| [44C-1](batches/44c.md#batch-44c-item-1) | 统一提供方身份与平台登记 | C1 | 是 | C3、D、F |
| [44C-2](batches/44c.md#batch-44c-item-2) | 集成驱动收尾与厂商分支清零 | C1 | 是 | D、E |
| [44C-3](batches/44c.md#batch-44c-item-3) | 签名样例、G1 终点与验证欠账 | C1 | 是 | C3、D、F |
| [106-1](batches/106.md#batch-106-item-1) | 分区根 `partitionRoot()`、保留分区守卫与 `listPartitions()` 全量归类 | C1 | 是 | C3、F |
| [106-2](batches/106.md#batch-106-item-2) | Home 单张安装表、`partition_plugins`、`partitions.plugins.set` 与新每分区装配 | C1 | 是 | C3、E |
| [106-3](batches/106.md#batch-106-item-3) | 新平台基础设施：`person-settings`、`evidence`、到期登记、声明式 `overview_projection` 与 Manifest 新字段 | C3 | 是 | C1、G |
| [107-1](batches/107.md#batch-107-item-1) | 6 个独立库插件迁 `databases.partition` 并删业务表 `project_id` | E | 是 | C1 |
| [107-2](batches/107.md#batch-107-item-2) | 当波删除 `databases.home.partition` 复用器（`project_rows`、`artifact_join` 归 109-3） | C1 | 是 | E |
| [108-1](batches/108.md#batch-108-item-1) | Todo、Jelly、Cognia、Images、Issues 迁分区作用域与 `databases.partition` | E | 是 | C1、C3 |
| [108-2](batches/108.md#batch-108-item-2) | 个人空间总览上线（承接原 `64-3` 跨项目个人视图）与门禁 G4 | C3 | 是 | A、D、E |
| [108-3](batches/108.md#batch-108-item-3) | 当波删除 `personal:true` 与 `hidden`（`scope:"home"`、`projects:reach`、`outsideBuild` 链归 109-3；原开发金样已按决定 69 退役） | C1 | 是 | D、E |
| [109-1](batches/109.md#batch-109-item-1) | 主库插件删 `project_id` 列与 Feed/Work Brief 摘除 Home 半 | E | 是 | B、C3 |
| [109-2](batches/109.md#batch-109-item-2) | Workspace Git 与 `projects.workspace.writers.*` 迁入 `plugins/native/git`（D6=B）+ 开放审查种类 | B | 是 | C1、C2 |
| [109-3](batches/109.md#batch-109-item-3) | 第三方沙箱包开放 `databases.partition` + 彻底删除双实例与旧平行装配 | C1 | 是 | E |
| [110-1](batches/110.md#batch-110-item-1) | 放置、搜索、记忆与角色去 `project_id: null` 业务双轨 | C3 | 是 | C2、E |
| [110-2](batches/110.md#batch-110-item-2) | 同步收敛（Clean v1）、分区启用清单独立同步（V4）与零唤醒发现 | G | 是 | C1、C3 |
| [110-3](batches/110.md#batch-110-item-3) | MCP 个人空间显式绑定守卫（独立并行小 PR，决定 86） | C1 | 是 | — |
| [111-1](batches/111.md#batch-111-item-1) | 发布与引用式推送引擎（决定 72） | C3 | 是 | C1、G |
| [111-2](batches/111.md#batch-111-item-2) | 复用 Pages，另 13 个业务插件接通 `push` 声明（U8）与沙箱支持，6 个插件不声明 | E | 是 | C1 |
| [111-3](batches/111.md#batch-111-item-3) | 工作台空间、「待发布」和项目引用、G1～G5 全量焊死、清退临时白名单与文档收尾 | D | 是 | C1、C3、E、F |
| [112-1](batches/112.md#batch-112-item-1) | 彻底删除 `jelly-whisper` 与 626 MB 模型链、更名 `molis-material` 补日文 OCR | F | 是 | C1、E |
| [112-2](batches/112.md#batch-112-item-2) | Jelly 瘦身为 4 张关系表（日历＋极简随手记）并清退私有 AI | E | 是 | C1、D |
| [SRV-2-A](batches/srv-2.md#srv-2-item-1) | Rust/WASM 同步传输核心、Outbox、大附件续传与冲突双留底座（单主人 Sync-Host 链首棒） | G | 是 | C1 |
| [SRV-2-B](batches/srv-2.md#srv-2-item-3) | 首批纯平台集合＋5 核心 UPP 插件按单插件独立小 PR 同步接入与云端字节验收（决定 86） | G | 是 | D、E |
| [SRV-3-A](batches/srv-3.md#srv-3-item-1) | 平台通用实时协同合同、访问拦截与 `Pages` 人机共编实现（叠 `SRV-2-A`） | G | 是 | C、D、E |
| [SRV-3-B](batches/srv-3.md#srv-3-item-2) | 双真实独立身份协作验证与未覆盖对象清账 | C | 否 | D、E、G |
| [SRV-5-A](batches/srv-5.md#srv-5-item-1) | 剩余约 15 个 UPP 插件按单插件独立小 PR 同步收口（不碰 `pages/`）＋公开 SDK 验证＋整项目复制/回收站（叠 `SRV-3-A` 后，决定 86） | G | 是 | D、E |
| [SRV-5-B](batches/srv-5.md#srv-5-item-3) | 正式云服务配额／备份止损演练与两台真实 `arm64` Mac 跨版本验收 | G | 否 | F |
| [SRV-6-A](batches/srv-6.md#srv-6-item-1) | 团队身份、项目共享邀请、三档统一访问与项目讨论 IM（独占 `server/src/im/*`，紧接 `SRV-3-A`） | G | 是 | C1、D |
| [SRV-6-B](batches/srv-6.md#srv-6-item-2) | 全量 20 插件按单插件独立小 PR 分层协同、在线光标与人机任务接续（决定 86） | G | 是 | A、B、D、E |
| [SRV-6-C](batches/srv-6.md#srv-6-item-3) | 在途撤权、本机副本清理（保本人离线草稿）与双真实成员完整项目验收 | G | 是 | C1、D、E |
| [SRV-7-A](batches/srv-7.md#srv-7-item-1) | 共享项目获准来源采集、本机有界提炼、分歧保留融合与撤权阻断（与 `SRV-6-B/C` 并行） | C2 | 是 | G |
| [SRV-7-B](batches/srv-7.md#srv-7-item-2) | 成员可随时收回团队记忆发布（对齐决定 70 `D-45`）、懒加载管理页、三类交接与评测验收 | C2 | 是 | A、B、D、G |
| [SRV-8-B](batches/srv-8.md#srv-8-item-2) | 本机端到端加密增量定时在线备份与恢复（`REL-5` 后 Day-1 并行，`home-backup.ts` 单链末棒） | G | 是 | D、F |
| [SRV-8-C](batches/srv-8.md#srv-8-item-3) | 默认关闭、开启前透明预览的可选崩溃上报（`REL-5` 后 Day-1 并行） | G | 是 | F |
| [SRV-9-1](batches/srv-9.md#srv-9-item-1) | 项目模型限制、外网边界、局域网服务放行与模型设置两项（原 `62-2`，`REL-5` 后独立开工） | C2 | 是 | C1、D |
| [REL-3-A](batches/rel-3.md#rel-3-item-1) | 本机脱敏日志轮转、Node／Rust 崩溃恢复与透明预览诊断包（`113-6` 后可提前启动） | F | 是 | C1 |
| [REL-3-B](batches/rel-3.md#rel-3-item-2) | 消费 `W0-A` `DiagnosticLogger` 窄口补记关键 `catch`（`BL-812`，Boy Scout／post-`76` 安静窗口） | C1 | 是 | A、B、C2、C3 |
| [REL-4-A](batches/rel-4.md#rel-4-item-1) | 基于 Clean v1 起点的合同过渡 U5 与门禁切换（post-`90`） | C1 | 是 | A、E |
| [REL-4-B](batches/rel-4.md#rel-4-item-2) | 秒级库级副本演练 U6 与回退衔接（`home-backup.ts` 单链紧接 `73-B` 早启动） | F | 是 | — |
| [REL-4-C](batches/rel-4.md#rel-4-item-3) | 平台自有库的轻量结构变更步骤与协议版本标记（post-`90` 紧接 `REL-4-A`+`REL-4-B`） | C1 | 是 | F |
| [REL-4-D](batches/rel-4.md#rel-4-item-4) | `arm64` 自动更新、后台秒级副本彩排与防打断回退（原 SRV-8-A，桌面原生链末棒） | F | 是 | C1 |
| [113-1](batches/113.md#batch-113-item-1) | 路线书、需求图、双仓开发规范与 Skill 防线前移同步 | 不归轨道 | 否 | 全员 |
| [113-2](batches/113.md#batch-113-item-2) | 形式主义门禁、版本/Schema 校验脚本与冗余 CI 前置解绑 | C1 | 是 | F |
| [113-3](batches/113.md#batch-113-item-3) | 统一长期权限服务层、行为即授权、跨时间收口与目录两层模型 | C1 | 是 | A、B、C2、C3、D |
| [113-4](batches/113.md#batch-113-item-4) | 全插件统一独立分库 WAL、Home 69→4 存储收敛、热路径提速与懒加载 | C3 | 是 | C1、D、E、F |
| [113-5](batches/113.md#batch-113-item-5) | 插件彻底大一统（零签名/UUID/无版本/单扩展进程/统一懒加载 srcdoc）与去冗余切分 | C1 | 是 | C3、D、E |
| [113-6](batches/113.md#batch-113-item-6) | 全栈业务流、聊天/首页/设置/模型大一统、12 类自有资产与工作台桌面松绑 | A | 是 | B、C2、C3、D、E、F |
| [113-7](batches/113.md#batch-113-item-7) | 上游 Molis Prologue 全量松绑、去分类/去版本/长授权与唯一一次换包 | C2 | 是 | B |
| [113-8](batches/113.md#batch-113-item-8) | 全仓 Zero Dead Code 终极清零、升级引擎/签名死码退场、测试革命与 C-07 补强（已合入 + `113.1` 决定 87 收口） | 不归轨道 | 否 | 全轨按包收官 |
| [127-1](batches/127.md#batch-127-item-1) | 提示词与文案资产治理：合同与新包 `horizontal/prompts` | C1 | 是 | C2、D、E |
| [127-2](batches/127.md#batch-127-item-2) | 提示词与文案资产治理：英文化、补登记与去重 | C2 | 是 | C1、E |
| [127-3](batches/127.md#batch-127-item-3) | 提示词与文案资产治理：角色、技能与场景能力收口 | C2 | 是 | A、B、E |
| [127-4](batches/127.md#batch-127-item-4) | 提示词与文案资产治理：界面文案侧 | D | 是 | C1、E、F |
| [127-5](batches/127.md#batch-127-item-5) | 提示词与文案资产治理：开发文档英文化与对账 | 不归轨道 | 否 | 全员 |
| [128-1](batches/128.md#batch-128-item-1) | 空间传递动效平台能力：合同、`molisCraft.transfer` 内核与 `/__ui/catalog` 交互定样 | C1 | 是 | D |
| [128-2](batches/128.md#batch-128-item-2) | 空间传递动效平台能力：外壳锚点引擎、`srcdoc` 安全快照桥接与既有枢纽自动接管 | D | 是 | C1、E |
| [128-3](batches/128.md#batch-128-item-3) | 空间传递动效平台能力：AI 跨插件协作与端口 SSE `transfer_hint`、文档与 Skill 同步及验收 | D | 是 | A、C2、E |
| [129-1](batches/129.md#batch-129-item-1) | 三件大迁移：内置插件的外部服务读取迁进扩展进程 | C1 | 是 | C3、E |
| [129-2](batches/129.md#batch-129-item-2) | 三件大迁移：内置插件页面改在浏览器隔离框里渲染 | D | 是 | C1、E |
| [129-3](batches/129.md#batch-129-item-3) | 三件大迁移：MCP 客户端凭据移入密钥库，安装器回滚与快照恢复一起改 | C1 | 是 | F |
| [129-4](batches/129.md#batch-129-item-4) | 插件联网底线：授了联网权限的插件改走宿主转发口，守住 `C-04` | C1 | 是 | — |
| [129-5](batches/129.md#batch-129-item-5) | 只有一种插件：插件只认 UUID，删掉内置插件的短名 | C1 | 是 | D、E |
| [129-6](batches/129.md#batch-129-item-6) | 只有一种插件：内置插件也是标准插件包，删掉内置专用的登记与装配 | C1 | 是 | D |
| [131-1](batches/131.md#batch-131-item-1) | 外部会话页面改版与工作台内整理 | C3 | 是 | D、F |
| [132-1](batches/132.md#batch-132-item-1) | IM · 现状核对与交互定样 | D | 否 | A、C1、G |
| [132-2](batches/132.md#batch-132-item-2) | IM · 双入口、阅读与未读 | D | 是 | A、G |
| [132-3](batches/132.md#batch-132-item-3) | IM · 输入、草稿与可靠发送 | D | 是 | A、C1、G |
| [132-4](batches/132.md#batch-132-item-4) | IM · 话题、查找与来源定位 | D | 是 | A、C3、G |
| [132-5](batches/132.md#batch-132-item-5) | IM · 可追溯的结论与按需整理 | D | 是 | A、C2、G |
| [132-6](batches/132.md#batch-132-item-6) | IM · 本地联验与团队交接 | D | 否 | A、C3、E、G |
| [133-1](batches/133.md#batch-133-item-1) | 助理最大化对话界面，普通浮窗不变 | A | 是 | D |
| [134-1](batches/134.md#batch-134-item-1) | 两端现状核对与联合定样 | D | 否 | A、B、C2 |
| [134-2](batches/134.md#batch-134-item-2) | 内部说明与可见记录分离 | C2 | 是 | C1、A、B |
| [134-3](batches/134.md#batch-134-item-3) | 两端共用的正文、过程与结果呈现 | D | 是 | C1、C2、A、B |
| [134-4](batches/134.md#batch-134-item-4) | 助理的回答与资料归属 | A | 是 | C3、D |
| [134-5](batches/134.md#batch-134-item-5) | Coding 的回答、改动与检查 | B | 是 | C2、D |
| [134-6](batches/134.md#batch-134-item-6) | 两端连续操作与实物验收 | D | 否 | A、B、C2 |
