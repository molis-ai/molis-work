# 已定与待决事项

[执行目录](../spec.md) · [参考分类](../spec.md#reference)

<a id="section-7"></a>
<a id="principles"></a>

## 长期开发原则索引

下面每一行是从各条决定里沉淀下来的长期原则，只做导航，不另立规则：口径以「出处」里的决定为准，写法与核对办法以「现行规范」为准。新决定改动其中一条时，同 PR 更新这一行。

| 原则 | 出处 | 现行规范 |
| --- | --- | --- |
| 词表与自然语言正则只守 `C-01..C-12`、兜底第三方纯文字或做单向否决；意图、内容与匹配交给模型给结构化输出，自家写出的文字不再读回当状态（常见中英日明确日期时间语法属于结构化格式解析，不在此列，见[决定 146](#decision-146) ④） | [决定 90](#decision-90)、[决定 146](#decision-146) ④ | [代码质量与防腐规范](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md) §6 |
| 不改、不截人敲进来的文字；太长就整段作为按需材料交给模型，只在 `L5` 物理上限处说明原因后拒绝 | [决定 91](#decision-91) | 同上 §7 |
| 界面文字谁的话谁说：平台写整句，插件名由插件提供且只用来显示；给人看的报错只来自词典，代码里的说明写英文只进诊断；取词写完整编号或对照表，删引用同删词条 | [决定 97](#decision-97) | [代码质量与防腐规范](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-ui-text-ownership-decision-97) §9 |
| 只有一种插件：删 Manifest `kind`，声明即开口子，无启动期声明用到才启动，全仓只认 `plugin_uuid`；服务归平台、账号归用户、插件只声明（卸载不删账号，有账号在用保留服务） | [决定 95](#decision-95) | [代码质量与防腐规范](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md) §2(d)、§8 R1；[插件平台手册](../../../docs/platform/PLUGIN-PLATFORM.md)（服务/账号解耦见 [129-1](batches/129.md)） |
| 获授联网权限的插件进程唯一经宿主转发口联网守 `C-04`，沙箱层面断直连 | [决定 94](#decision-94) | [安全不变量 `S-plugin-network-forwarder`](../../../docs/system/security-invariants/S-plugin-network-forwarder.md) |
| 外装插件与自带插件同权（含安装期钉死 OAuth/远端 MCP、崩溃重开、停用一致应答）；Manifest 顶层未知字段按名拒绝；授权确认卡分页与完整展开；每轮易变内容走动态尾部不进缓存前缀 | [决定 92](#decision-92) | [代码质量与防腐规范](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md) §8；[AI 手册](../../../docs/platform/PROLOGUE-AI.md) §13.1 |
| 动作输入只在 `input_schema` 写一份，处理器与存储推导类型，不写 `input as X`，不绕过动作服务直调处理器 | [决定 96](#decision-96) | [包的开发要求](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md)；[插件作者指南](../../../skills/molis-plugin-dev/authoring.md#one-schema-per-action-input) |
| 先把主路径做好、尽量少加兜底：按「去掉这层兜底用户具体会损失什么」判断，保留必要保障并区分合法空结果与请求失败 | 现行规范（PR #3146） | [代码质量与防腐规范](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#when-a-fallback-is-needed)；[AGENTS.md](../../../AGENTS.md) |
| 平台不干涉：不审查、不截断、不强杀健康插件，不替用户做主；运行期只强制 `C-01..C-12` 与统一权限服务 | [决定 70](#decision-70) | [批次执行手册](batch-runbook.md)第六节 ④ |
| 新增运行期拦截、确认、拒存或前置条件，先过「三问准入」 | [决定 70](#decision-70) | 批次执行手册第六节 ② |
| 平台不设业务数量、字数与墙钟上限；保护性常量只限 `C-*` / `L5-*` 并登记依据 | [决定 88](#decision-88)（D8、A7） | 代码质量与防腐规范 §4 |
| 本机保存不被挡：后写胜出，可合并则三方合并，否则两版都留并可撤销 | [决定 88](#decision-88)（D6） | 同上 §2(c)、§3 |
| 取消、撤权、停用后零业务写入，只有封闭例外 | [决定 88](#decision-88)（A2） | [安全不变量](../../../docs/system/SECURITY-INVARIANTS.md) |
| 权限、审批与跨时间授权只走统一权限服务，默认长期授权（停用或从项目移除保留权限，从电脑彻底卸载清空该插件权限；待后续实现 PR 落码） | [决定 70](#decision-70)、[决定 146](#decision-146) ⑦ | 批次执行手册第六节 ③ |
| 平台对插件一视同仁：不写具体插件名、不开私有钩子 | [决定 70](#decision-70) | [门禁说明](../../../tooling/gates/README.md) Health 3 |
| 插件、Skill、Character 不设版本号，以唯一 UUID 识别 | [决定 70](#decision-70) | [合同变更流程](../../../docs/system/CONTRACT-CHANGES.md) §2 |
| 登录仍为必需；已登录后断网或登录过期不锁本机数据 | [决定 70](#decision-70) | — |
| AI 表现不足先补目标、事实与工具回执，不靠脆正则或叠加禁令（Context Over Control）；重复调用与连续失败不自动中止，把事实交给模型并提醒本人；AI 想停、又连着 3 次没进展，就停下说明 | [决定 78](#decision-78)（P2）、[决定 70](#decision-70)、[决定 118](#decision-118) ⑨ | [AI 手册](../../../docs/platform/PROLOGUE-AI.md) §12；代码质量与防腐规范 §2(e) |
| 发给模型的文字统一登记，模型侧只写英文、回复语言由宿主按用户当前输入语言注入（无自然语言输入时回落界面语言；待后续实现 PR 落码） | [决定 67](#decision-67)、[决定 74](#decision-74)、[决定 146](#decision-146) ③ | AI 手册 §13 |
| 本人意图分清目标与手段：先探查再选手段，冲突时说出异议、定了就照做 | [决定 83](#decision-83) | AI 手册 §12.5 |
| 1.0 之前零迁移、零兼容、零开发金样：原地改合同与基线，同一 PR 改完全部消费者 | [决定 69](#decision-69) | 合同变更流程 §3；[AGENTS.md](../../../AGENTS.md) |
| 按单插件或单独立功能拆小 PR，开工前先做 Step 0 评估；并行泳道不越界改枢纽文件 | [决定 85](#decision-85)、[决定 86](#decision-86) | [并行开发](../../../docs/system/PARALLEL-DEVELOPMENT.md) §1–§4 |
| 测试分 T0 / T1 / T2 三档，本机不跑全量；跳过不等于通过 | [决定 85](#decision-85)、[决定 87](#decision-87) | 并行开发 §3、§5；AGENTS.md |
| 门禁只加绝对的类型或语法树检查（零基线、零计数、零豁免），不加扫源码文字或计数类门禁 | [决定 89](#decision-89) | 门禁说明；代码质量与防腐规范 §5 |
| 界面与体验（视觉、动线、文案）由本人看实物验收，委托验证不记作本人认可 | [决定 12](#decision-12) | — |


## 待决定或继续细化

按最早影响的批次排列，保留原编号。这些要你定：按[开发流程第 6 节](development-workflow.md#6-预警与讨论)，要用户回答的不因到时没回改由别人代定；只暂停依赖必要答案的部分，已定项和已有授权直接使用。方案细化沿原需求的决定范围，不因列在这里新增一次审批。

| 原编号 | 还缺什么 | 最早影响与继续工作的边界 |
| --- | --- | --- |
| <a id="decision-11"></a>11 | 团队剩余细粒度权限演进（已结清部分：Sessions [60](batches/60.md)、创作台组装与 Alchemist [77](batches/77.md)／[78](batches/78.md)／[82](batches/82.md)／[83](batches/83.md)、分层实时协作协议 [SRV-1](batches/srv-1.md)、团队撤权本地副本清理 [SRV-6](batches/srv-6.md) 与团队记忆本机有界提炼／分歧保留／三层优先级 [SRV-4](batches/srv-4.md)／[SRV-7](batches/srv-7.md) 均已于 11-25 拍板，见[决定 68](#decision-68)） | 仅后续超出首版项目三档的按插件／逐资产细粒度权限留待 M2 后演进，不阻塞个人路径与团队首版 |
| <a id="decision-23"></a>23 | Folio 实际字体及分发依据（语种已由 `#2307` 升级为 `zh`/`en`/`ja` 中英日三语全系统并行支持且零新增日文字体字节；F1 `Inter Variable + Noto Sans SC` OFL 分发核对在 [REL-2](batches/rel-2.md#rel-2-item-3)） | 语种切换已改为先存草稿后整页重载，外观与字体仍无刷新热切；发行物与字体分发依据在[发行批 REL-2](batches/rel-2.md#rel-2-item-3)核对 |
| <a id="decision-18"></a>18 | **已于 2026-11-25 由[决定 68](#decision-68)拍板结清**：原问 M1 门槛；结清为快审服务进 M1、长周期审核并行不卡发包。原文见[归档](decisions-archive.md#decision-18) | [REL-1](batches/rel-1.md)、[REL-2](batches/rel-2.md)、[REL-5](batches/rel-5.md) |
| <a id="decision-9"></a>9 | Skill／Context／MCP／Tool 四份策略的其余细则尚未整体逐条复核（核心运行口径已由决定 70／74／78／81／100／118／131 陆续拍板） | [41](batches/41.md)／[62](batches/62.md) 只等对应未定细则；已定的选择、恢复、权限与动态上下文直接使用，见下表 |
| <a id="decision-16"></a>16 | **已于 2026-11-28 由[决定 70](#decision-70)覆写关闭**：原经决定 68 收紧为 `BL-128` 注册期硬拒；改为 `plugin validate` 构建期非阻断警告。原文见[归档](decisions-archive.md#decision-16) | [113-1](batches/113.md#batch-113-item-1)、[113-5](batches/113.md#batch-113-item-5)、[62-2/3](batches/62.md#batch-62-item-2) |
| <a id="decision-24"></a>24 | 服务端批什么时候开工 | [SRV-1～9](server-batch.md#server-batch)；排在 [REL-5](batches/rel-5.md)（M1 `1.0.0`）发出之后，部署、真实账号及费用由用户办理，01～127 不等它 |

原需求另有局部待决：H4 对外用词在 10；审查台账 N12／N14 的主人与合同、N47 的 Runtime 主人裁定，按对应批次保留（BL-880 的门禁改动用户 2026-11-04 确认接受，见 [07 核账](batches/07.md#batch-07-audit)）。02 核账时已定的 A4、N3、N16 和 BL-937 见下表。批次详情和[审查台账](../../../docs/reviews/adversarial-review-2026-11-01.md)维护具体条件，不因本表未单独编号就视为已批准。

## 已定结论与出处

这里只摘要产品决定；实现和验收状态回到原需求与批次证据，不以“已定”表示“已完成”。部分已定事项保留同一编号，与上表剩余问题对应。

| 原编号／日期 | 已定结论 | 依据与原需求 |
| --- | --- | --- |
| <a id="policy-a4"></a>A4 · 11-03 | 官网采用简明许可说明，区分个人或企业内部使用与须事先书面授权的对外分发、对外商业使用，并链接许可证。正式发布和双域验收按用户决定留到产品完整开发后。 | [产品建议 A4](../../../docs/product-operations/产品优化建议.md)、[官网口径与待办整理](batches/02.md#batch-02-item-5) |
| <a id="policy-n3"></a>N3 · 11-03 | 安全表已有的 CI／本地证据列必须为每个测试文件注明对应测试名，缺引用时 CI 失败。 | [审查台账 N3](../../../docs/reviews/adversarial-review-2026-11-01.md)、[第 27 批](batches/27.md#batch-27-item-5) |
| <a id="policy-n16"></a>N16 · 11-03 | 随公共截断函数接入，只检查源码中直接 `slice` 后加省略号的写法；既有数量只减不增。 | [审查台账 N16](../../../docs/reviews/adversarial-review-2026-11-01.md)、[第 06 批](batches/06.md#batch-06-item-2) |
| <a id="policy-bl-937"></a>BL-937 · 11-03 | 重建时直接删除旧助理轮次。新库从空库开始，不迁入旧轮次，不补写 `written_by`。由 BL-928 的维护窗口执行。 | [维护待办](../../BACKLOG.md)、[第 02 批重建清理](batches/02.md#batch-02-item-3) |
| <a id="policy-bl-943"></a>BL-943 · 11-04 | 打开多个 Goal 窗格时，宿主可合并重复的插件目录读取。每次数据库操作仍检查当前权限，每次写入前仍检查撤权。 | [第 06 批宿主调用整治](batches/06.md#batch-06-item-3)、[待办](../../BACKLOG.md) |
| <a id="policy-t071"></a>T-071 · 11-04 | 本人取消一个已经不存在的助理定时，或删除一个已经不存在的规则，仍成功返回当前列表。重复点击或重试不影响其余项目。助理在工作中取消定时，仍须核对它属于这项工作。 | [第 02 批遗留事项](batches/02.md#batch-02-item-1)、[助理规则和定时](../../archive/system-assistant/implementation.md) |
| <a id="policy-t057"></a>T-057 · 11-04 | 工作入口已经存在、库里却缺少指向项目的有效关联时，仍以 `work.context.project_relation_missing` 拒绝，归为内部数据错误（HTTP 500）。调用方无需修改输入；读取不会猜测或补建关联。 | [工作入口绑定](../../../docs/modules/private-work-context.md)、[第 02 批遗留事项](batches/02.md#batch-02-item-1) |
| <a id="policy-n22-scope"></a>N22 · 11-06 | 一次迁完：全部动作处理器迁到从 schema 推导的输入类型，补约束，删重复检查，约 120 个文件、28 个包或目录，按包分片。合同台提醒会卡第 06 批之后的实现，用户接受 | [第 05 批用户定的](batches/05.md#batch-05-user-decisions)、[审查台账 N22](../../../docs/reviews/adversarial-review-2026-11-01.md) |
| <a id="policy-node-pin"></a>C3 · 11-06 | 换 `node:sqlite` 前把 Node 升到 24.15.x 并锁定：换完后 SQLite 版本跟着 Node 走，而插件语句检查钉着 3.51.3。开发机不再用 Homebrew 的 Node 跑服务；分两步的决定不变 | [第 05 批用户定的](batches/05.md#batch-05-user-decisions)、[审查台账 C3](../../../docs/reviews/adversarial-review-2026-11-01.md) |
| <a id="policy-u1-rebuild"></a>U1 · 11-06 | **已由[决定 69](#decision-69)取代**（2026-11-26）：原定升级链写进保留机制，`golden-replay` 与改建库升版本检查全开。原文见[归档](decisions-archive.md#policy-u1-rebuild) | [第 05 批用户定的](batches/05.md#batch-05-user-decisions)、[升级后持续可用](../../archive/upgrade-continuity/spec.md)、[决定 69](#decision-69) |
| <a id="policy-upgrade-parity"></a>U1 · 11-06 | （**2026-11-28 已由[决定 70](#decision-70) 取代插件升级段与休眠升级引擎部分**：彻底取消插件版本号体系、`upgrades[]` 升级段校验与休眠 Home/SQLite 升级连续性引擎，改为唯一 `plugin_uuid` 身份＋升级视作新插件＋可选轻量迁移工具包，全仓仅留 ~250L 最小 `C-12` 护栏；N22 输入推导与禁 `better-sqlite3` 规则延续）原定：升级段的跑法和范围检查对所有插件同一份，内置也过检查；只有「装上的插件暂时不能写」一个差别，U4 时打开。N22 迁完后加门禁：处理器的输入参数上不许写 `as`。换完驱动后 `project-sqlite-driver` 改严，旧驱动只许 Alchemist 用 | [第 05 批用户定的](batches/05.md#batch-05-user-decisions)、[升级后持续可用](../../archive/upgrade-continuity/spec.md)、[决定 70](#decision-70) |
| <a id="policy-public-contract-proof"></a>N22 · 11-06 | 公开合同定义留手写接口，由 `inputSchemaFor` 证明和 schema 同形，不全部推导。第 05 批 C-1、N22-06 在 02 收尾前放行。实量规模约 130 个文件、31 片（含 N14）加门禁片 | [第 05 批用户定的](batches/05.md#batch-05-user-decisions)、[N22 设计](../../archive/action-input-contracts/spec.md) |
| <a id="policy-output-directory"></a>05② · 11-07 | 默认输出目录：Home 快照不带，永久删除时非空才问一句（MCP、CLI 留着）。另一台设备上的本机文件引用加「指定文件夹」，不只是说清楚。还剩的静默读接受并写明；目录实现片早于首次外部安装 | [第 05 批用户定的](batches/05.md#batch-05-user-decisions)、[公共资料与目录](../../shared-sources-and-surfaces/spec.md) |
| <a id="decision-1"></a>1 · 10-27 | 多输入目录、一个固定且可改输出目录，输入输出可相同；默认联动，临时查看不改执行位置；共用资料源，迁完消费者后退役 Files | [资料与目录](../../product-flow-governance/workspace-and-materials-design.md)，BL-023 |
| <a id="decision-2"></a>2 · 10-27 | 一份平台输入组件，公共合同／SDK 扩展；原定 Enter 换行、Esc 不直接停止（**发送键位已由[决定 53](#decision-53) ②改为回车发送、`Shift+Enter` 换行；键盘打断已于 2026-12-30 由[决定 146](#decision-146) ⑤修订为双击 `Esc` 与 `⌘.`/`Ctrl+.` 停止 AI**）；原回执与领域主人保留 | [统一输入](../../unified-input-voice/spec.md)，H2，[决定 53](#decision-53)，[决定 146](#decision-146) |
| <a id="decision-3"></a>3 · 10-27 | AI 判断长期保存与去处：记忆存偏好／背景／经验，项目说明存规矩，Skill 存复用做法；沿原主人、授权和可纠正回执 | [用途合同](../../prologue-memory-strategy/spec.md)，E3；Memory 暂停已于 11-11 撤回（[决定 36](#decision-36)） |
| <a id="decision-4"></a>4 · 10-27 | 风险独立记录，Goal 按需引用且不机械同步状态；项目总览、按需复查、结果入简报，通知沿有效设置 | [风险需求](../../archive/risk-plugin/spec.md)、[Work Brief](../../work-brief/spec.md) |
| <a id="decision-5"></a>5 · 10-27 | Apple 使用现有个人开发者账号；正式 OAuth 应用优先由现有中国公司管理，逐服务核资格，例外单独处理 | [服务接入 §8.1](../../assistant-service-connections/spec.md#81-常用服务的直接连接体验2026-10-27)，BL-021 |
| <a id="decision-6"></a>6 · 10-27 | 标签／标签组、分屏、右栏和底栏共用导航与恢复；右栏是窗格布局，底栏负责进入／召回，“＋”原地出列表菜单 | [产品治理 §4.6](../../product-flow-governance/spec.md#46-分屏标签右栏与底栏统一2026-10-27-用户已定)，H3 |
| <a id="decision-7"></a>7 · 10-27 | 可选 Work Brief 承接综合首页，未安装保留基础首页；公开来源、呈现和挂载共用；Feed 原始更新不直接计作工作 | [Work Brief](../../work-brief/spec.md)，BL-098 |
| <a id="decision-8"></a>8 · 10-27 | 回看范围、报告周期／时刻由引导与设置共用；记录默认本地长期保留，可定期／手动清理但不删业务内容和已存简报；显示占用，提醒线不自动删除，到期清理照常 | [采集 §2.6](../../observation-collection/spec.md#26-覆盖保留与性能)、[主动助理](../../proactive-assistant/spec.md)、[Onboarding](../../onboarding-coverage/spec.md) |
| 9 · 已定部分 · 10-27 | Skill 启用后默认自动查找选用、点名优先、可仅手动，未启用不参与；部分失败保留已完成，独立获准工作继续。上下文由 AI 动态取材／压缩／重读且可纠正。工具从统一目录按任务发现，发现不扩权。MCP／服务共用三档权限；有效授权持续复用，短暂断线自动接续，未知写入先核对 | [Skill](../../prologue-strategies/skill.md)、[Context](../../prologue-strategies/context.md)、[MCP](../../prologue-strategies/mcp.md)、[Tool](../../prologue-strategies/tool.md)、[服务接入](../../assistant-service-connections/spec.md)；其余仍见上表 |
| <a id="decision-10"></a>10 · 10-28 | Coding Q1～Q8 全部收口：公开查询默认允许且可关闭，公共搜索与统一来源；受限命令沿执行目录，长期放行须明确同意，可选低风险 AI 审批；获准开发可下载公开依赖；Hooks 首次／变更确认且可停用；记忆复用原方案，工具按需隔离获取；页面选 Character、取消多模型对比，语音共用本地输入；GitHub 复用账号与任务授权；本阶段不做 VS Code 扩展／Tab 补全／行内编辑，ACP 未排期 | [Coding CNW／CEX／CHK／CLS／CGH](../../coding-plugin/next-requirements.md)、[目录 WMD-11～12](../../product-flow-governance/workspace-and-materials-design.md)、[服务 ASC-54～55](../../assistant-service-connections/spec.md)；已有许可不等长期规则保存，失败／重启恢复按原验收 |
| 11 · 已定部分 · 10-28 | Sessions 覆盖国内外主流工具的导入、持续跟进、控制三类；获准后自动发现，唯一目录关系自动归项目，否则建议并确认；看历史不启动执行，运行中交接需明确停止或并行选择，逐入口保留缺口。创作台完整升级含场景组装与 Alchemist。团队按项目明确共享，首版查看／编辑／管理三档，实时共同编辑、成员光标和人与 AI 修改保护；团队记忆独立，个人发布最终确认且说明不可撤回，管理员维护 | [Sessions](../../sessions-rebuild/spec.md)、[创作台 §7](../../plugin-builder-upgrade/spec.md)、[团队 TCO-11～15](../../team-collaboration/spec.md)、[团队记忆](../../team-memory/spec.md)；未共享个人空间／项目／外部会话不得自动公开 |
| 14 · 已定部分 · 11-03 | CGS 作为自媒体创作场景与 Alchemist 同在 82；七项 Skill 改内容技能包 | [CGS 原需求](https://github.com/molis-ai/molis-work/blob/codex/cgs-formal-integration-20261013/specs/cgs-formal-integration/spec.md)；插件本体仍待上表决定 |
| <a id="decision-15"></a>15 · 10-26／10-30 | R-B1～8 不做，原名记 R-C；R-B9 源码已改，存量随真实 Home 清空重建、不迁移，真实操作另等用户“开始” | [术语表](../../../docs/system/GLOSSARY.md) |
| <a id="decision-20"></a>20 · 11-03 | 字体皮肤语言 C 段保持一次整体切换，不逐插件切换、不加双格式过渡；前移到 16，B 段验完即切，新格式消费者随后合入 | [字体实施方案](../../font-and-skin-system/implementation-plan.md)、[16](batches/16.md)；窗口内冻结 E 的界面文字和样式 |
| <a id="decision-22"></a>22 · 11-03／11-04 | **已由[决定 26](#decision-26)、[决定 34](#decision-34)、[决定 44](#decision-44)、[决定 85](#decision-85) 与 [决定 86](#decision-86) 取代**：原定每轨一个写手、统筹归本机 Claude 会话与按轨道跨批做到底。原文见[归档](decisions-archive.md#decision-22) | [轨道与冲突规则](tracks.md#section-5)、[认领板 #1743](https://github.com/molis-ai/molis-work/issues/1743) |
| <a id="decision-17"></a>17 · 11-04 | **已由[决定 26](#decision-26)取代**（2026-11-05）：原定不拆写手，C1～C3 仍由 C 轨会话一个写手担任。原文见[归档](decisions-archive.md#decision-17) | [轨道与冲突规则](tracks.md#section-5-1) |
| <a id="decision-21"></a>21 · 11-04 | 允许提前启动：不碰真实 Home 的核账、定样与实现照常往下做。02 的版本归一与重建、依赖它的 U0 生效与 05 的 U1 实现，等真实 Home 维护窗口；窗口在 02 其余项合入、重建步骤写清后，由统筹提前一天和用户约，当天在用户在场时按清单执行 | [02](batches/02.md)、[05](batches/05.md) |
| <a id="decision-12"></a>12 · 11-04 | 验收分开办：界面与体验类（视觉、动线、文案）由用户本人看实物；纯行为与工程类委托统筹在隔离 Home 实走并留证据，用户可抽查。委托验证不记作「本人认可」；已有的委托与接受保留 | [01 试用单](acceptance-01.md)、[开发流程第 9 节](development-workflow.md#9-验证) |
| 23 · 已定部分 | 中英文完整覆盖；首批语种已定：只做中文和英文（[需求书 §12](../../font-and-skin-system/spec.md#12-决策记录)，2026-11-04）；额外语种未指定不算完成；资源与真实 Home 操作各沿原批准边界。下载量按真实打开算总字节，只许变少，不设绝对上限，第 16 批前单开门禁 PR；语言目录工作台一份、插件按需，第 16 批带实测按类一次批准（2026-11-07，用户定） | [字体实施方案 §12.2](../../font-and-skin-system/implementation-plan.md) |
| 24 · 已定部分 · 11-03 | 同步、团队、团队记忆、M2 移到 01～90 之后的服务端批；01～90 不等它，后续服务端需求继续并入该批；同步合同在 M1 后按兼容流程增加 | [服务端批](server-batch.md#server-batch) |
| <a id="decision-25"></a>25 · 11-04／11-05 | Goals 要求的满足与完成批准（PWA-144）：执行者自述不能单独满足要求，每条要求都要可信用户认可，一次决定可认可多条；凭可查证据自动通过见决定 35（用户 2026-11-04 定）。「两件事分开」（用户 2026-11-05 定）：认可某条要求只说明这条要求满足了；项目规定完成要人批准的，还要用户在当前这一轮单独批准完成（`authorize_action complete` 一类的决定），点完成的人自己不算，上一轮的批准不算，要求的认可不再放行项目审批规则。「收回后要重新认可」（用户 2026-11-05 定）：可信认可之后出现反证或「不确定」的报告，这份认可即作废，执行者再报满足只回到「待你认可」，要用户重新认可；要人决定的要求同一规则；用户不认可的要求单列原因 `requirement_rejected` | [proactive-assistant PWA-144](../../proactive-assistant/spec.md)；PR #1820 |
| <a id="decision-26"></a>26 · 11-05 | **已由[决定 34](#decision-34)、[决定 44](#decision-44)、[决定 85](#decision-85) 与 [决定 86](#decision-86) 取代**：原定每批独立安排、开子会话派写手子代理与轨道文件独占规则。原文见[归档](decisions-archive.md#decision-26) | [轨道与冲突规则](tracks.md#section-5)、各批 Goal Prompt 第十节；PR #1833 |
| <a id="decision-27"></a>27 · 11-07 | **已随[决定 85](#decision-85) 与 [决定 86](#decision-86) 并行研发流程结清并归档**：原定早期批次开发追加要求、收尾检查与「本批没合完不开下一批」等阶段性纪律。原文见[归档](decisions-archive.md#decision-27) | [开发流程第 4、8、10.1、11.1 节](development-workflow.md) |
| <a id="decision-28"></a>28 · 11-07 | **已由[决定 31](#decision-31)、[决定 85](#decision-85) 与 [决定 86](#decision-86) 取代**：原定批内分组提速与同批小任务合并成大 PR 的阶段性条件。原文见[归档](decisions-archive.md#decision-28) | [开发流程第 8.4 节](development-workflow.md#batch-grouping)、[轨道规则 1](tracks.md#section-5)、[并行开发](../../../docs/system/PARALLEL-DEVELOPMENT.md)第 1～4 节 |
| <a id="decision-29"></a>29 · 11-08 | **已结清并归档**：N22 动作输入推导余片拆至第 56 批第 3 项（后续由[决定 96](#decision-96) 重排）的阶段性拆分决定，相关批次已完成。原文见[归档](decisions-archive.md#decision-29) | [N22 设计稿](../../archive/action-input-contracts/spec.md) §9、[56](batches/56.md#batch-56-item-3)、[05](batches/05.md#batch-05-item-4) |
| <a id="decision-30"></a>30 · 11-08 | 侧栏浏览器的站点决定文件（`browser/sites.json`）读不了，或版本比程序新时，维持现在的做法：当作没有拦过任何网站，助理照常可以用侧栏浏览器。保存仍然报错，原文件不动（#1958）。代价：文件坏的这段时间，用户拦过的网站助理也能打开；这时新设的拦截只在这次运行里生效。「电脑操作设置」读不了时关掉总开关，两处方向相反，是有意不统一的（**2026-11-20 已由[决定 58](#decision-58) 与 [101-1](batches/101.md#batch-101-item-1) 修订为 fail-closed：原文件照 `S-upgrade-too-new-untouched` 原样不动且拒绝保存，内存改为关闭助理使用侧栏浏览器并阻断全部网站，不再静默放行用户已拦截站点**） | 原 BL-browser-site-decisions-unreadable（已删）、[发布检查单第 3 节](../../../docs/releases/CHECKLIST.md#3-各库版本表)、[101-1](batches/101.md#batch-101-item-1) |
| <a id="decision-31"></a>31 · 11-07 | **已由[决定 85](#decision-85) 与 [决定 86](#decision-86) 推翻取代**：原定「一批一个 PR、开发途中不同步 main、不限文件数与包数」的阶段性研发模式，现行改为按单插件／单独立功能拆独立小 PR。原文见[归档](decisions-archive.md#decision-31) | [开发流程第 8.4 节](development-workflow.md#batch-grouping)、[轨道规则 1](tracks.md#section-5)、[并行开发](../../../docs/system/PARALLEL-DEVELOPMENT.md)第 1、4、7 节、各批 Goal Prompt 第四、五、八、十节 |
| <a id="decision-32"></a>32 · 11-08 | 状态与状态机平台能力作为独立需求并入既有批次：合同与词表进 26（26-7，与 U5 同一份 M1 前合同形状；21 类家族用 `platform/ui-state-rings.ts`（由 `platform/ui.ts` 转出）取值）、门禁与文档进 27（27-6，两个新检查先只报告，见决定 33）、登记与只读进 47（47-2）、安装预演展示进 48（48-5，D 轨）；迁移进统一待办；第三方最终强制随市场开放进暂缓项 | [状态与状态机平台能力](../../state-machine-platform/spec.md) §13、[决定 31](#decision-31) |
| <a id="decision-33"></a>33 · 11-08 | 状态机能力的两个新检查（词表检查、声明检查）用户批「先只报告、不挡合并」，后续挡合并另议；`AGENTS.md` 与开发流程文字仍先给用户看。第 47 批登记片若排不下，按用户同日定：拆成独立片放到 47 之后，不并进 48 | [状态与状态机平台能力](../../state-machine-platform/spec.md) §6.3、27-6、47-2 |
| <a id="decision-34"></a>34 · 11-11 | **已由[决定 85](#decision-85) 推翻取代**：原定「每批一个主会话串行做完、不开子会话、不派写手子代理」的阶段性约束，现行允许互不重叠子目录并行派写手子代理。原文见[归档](decisions-archive.md#decision-34) | [轨道与冲突规则](tracks.md#section-5)规则 6、各批 Goal Prompt 第十节、[开发流程第 8.4 节](development-workflow.md#batch-grouping)、[第 11.1 节](development-workflow.md#batch-closing-check) |
| <a id="decision-35"></a>35 · 11-11 | Goals 逐项依据合同（第 24-3 批，用户三项决定）：① 除平台命令核验外，也认另一个 AI 会话的复查；② 新版本的报告只让它涉及的那条要求的认可失效，其余要求不受影响（按要求分别失效）；③ 平台命令核验认「出处和先后」，不比对内容指纹：交付的版本记着它出自哪个会话的哪一轮，命令由平台在同一轮里运行、正常结束，之后没有再写文件。同日另定：记忆（Memory P0）余项移出第 24 批、单独成批，以 Memory V0 草稿 PR #2020 为基线。实现时的三处偏离（主会话判断，随 PR 说明）：证据引用只留「成果版本」「命令回执」两种，去掉「文件改动」；agent-host 新增一个只读动作 `agent.evidence.check@1`（只答调用方自己会话的轮次，只给事实），取代设计稿里的「agent-host 不改」；Goals 项目库 1→2 的新列不带 CHECK（平台的升级段检查不放行带 CHECK 的加列），取值由 Goals 写入时保证 | [proactive-assistant PWA-144](../../proactive-assistant/spec.md)；[第 24 批](batches/24.md)；安全不变量 S-goal-evidence-tier、S-agent-evidence-own-session |
| <a id="decision-36"></a>36 · 11-11 | Memory 三段的去向（用户看过 P1／P2 的 review 后定「融合到后面批次」，并确认了草稿）：P0 收口单独成批，以草稿 PR #2020 为基线；P1（MEM-10、11、19 及 MEM-22、23、34、40 的 P1 部分）并入第 31 批「SDK 窗口一」，作为新交付项，前置是 P0 已合入、开工前的短合同已冻结（历史保留窗口、正文搬迁步骤、SDK v2 与 Molis 信封的关系），短合同由 P0 收口那一批在收尾时产出；P2 不排批，五项各登记一条待办并写明触发条件，测到问题才做，都先等 P0 的质量与成本对照；第 64 批的工作记忆只等 P0，不等 P1、P2。路线书里「恢复授权前不启动」的说法相应改掉。换包、搬迁记忆正文、动真实 Home 仍逐项要用户批；给 P2 补验收编号等 #2020 合入后改 Memory spec（11-14 拟由[决定 46](#decision-46)部分改写：P2-01～P2-05 排进 31-2、62、63、64、76，待用户确认） | [需求表 Memory 去向](requirements.md#memory-paused)；[31 批](batches/31.md#batch-31-item-2)；[63 批](batches/64.md)；BL-memory-p1-contract、BL-memory-p2-* |
| <a id="decision-37"></a>37 · 11-11 | 第 27 批接续时用户定四项：① 27-6「状态词汇门禁与文档」移到第 26 批作 26-8，跟在 26-7 词表合同之后做（26-7 在 main 上未实现、无人认领；本批不提前开合同，否掉了把 26-7 提进 27）；② BL-911 推进提示带 Feed 原文：只在本人受信页面按当前 Goal 分别精确查询后拼出，不放宽 S-08／S-43 的受众规则（否掉保持现状与放宽受众）；③ 门禁方案四组全批：1a 安全表代码列绝对检查并发现浏览器用例证据（BL-914／569）、1b `EXTENSION-POINTS.md` 进文档引用门禁（N10）、2 十二个插件 `./contract` 进 API 快照（BL-901）、3 先补 RAC-438 递归扫描、宿主入口宽度先只报告（R4）；R7 的新计数门禁（B8／G5、D3／E2／G4、E1）不做，记待办；④ `AGENTS.md` 本批只改与代码不符的事实（空 catch 数字、Rust 检查范围），整篇精简稿重写后另给用户看，同意再换 | [第 27 批](batches/27.md)、[26-8](batches/26.md#batch-26-item-8)、[门禁方案](../../visual-ui-experience/work-items/batch27-gate-proposal/spec.md) |
| <a id="decision-38"></a>38 · 11-12 | 事项线并入既有批次、不另起批次（用户定四项）：事项切换器、后台任务分两种、插件图标与标签合到顶部、第一片并进 32-3 后续片并进既有批次；① 的位置与 ③ 底部的样子 2026-11-17 已改，见决定 53。[详情](#decision-38-detail) | [32](batches/32.md#deviation-32-2026-11-12)、[需求映射](requirements.md#section-3-9) |
| <a id="decision-39"></a>39 · 11-11 | 按 11-11 记录，用户同意把 `AGENTS.md` 换成第 27 批精简稿（36 KB → 9 KB；审计补回升级段例外后 9,207 字节；事实更正见对照表）。 | [第 27 批](batches/27.md)、[AGENTS 精简对照](../../visual-ui-experience/work-items/batch27-agents-trim/draft.md) |
| <a id="decision-40"></a>40 · 11-12 | 按 11-12 记录，用户批准第 27 批修首屏门禁：基点与候选两份构建各在自己的子进程里量（`measureFirstScreenApart`，FSS-BG-05），量法与阈值不变。 | [第 27 批](batches/27.md)、[首屏门禁](../../../scripts/gates/first-screen.mjs) |
| <a id="decision-41"></a>41 · 11-12 | 按 11-12 记录，用户选「搜索按需载入」：项目列表的个人内容搜索程序改为 `/assets/molis-work-chooser-search.js`（13,907 字节，新资源），只在第一次按「搜索个人内容」时取；同时批准本批各首屏页面的小幅增长与工作台语言包换内容地址。 | [第 27 批](batches/27.md)、页面资源许可（历史 `tooling/gates/page-asset-allowances/batch-27.json`，已于第 100 批退役） |
| <a id="decision-42"></a>42 · 11-13 | 插件同等地位收口（[需求书](../../archive/plugin-equal-standing/spec.md) 第 6 节，用户定 D1～D10 与 D6b）：Goals 当普通插件——新项目不默认装、可移除；项目指导、可信决定、要求、证据、认可与返工、Goal 终端回平台；规划方法变技能；删桌面胶囊（以后重做）、CLI 的 Goals 命令与 `goal-advance` Skill；白名单只留 Shelf、成果库、Sessions、创作台、Alchemist、Characters。排期（D10）：独立一批插在原第 44 批之前，按维护规则不另起补充编号，原 44～89 顺延为 45～90（认领板同步）；片 3（可信决定）并进 39-2，片 4（规划方法）并进 41-2；第 47 批之前合入，最晚第 57 批（M1）之前。统筹按依赖顺手定的两处（按推荐直接定）：32-2 直接建平台的要求认可能力（片 9 的平台一半，因为 32 排在 44 前），第 44 批只做 Goals 改为消费；35 不新增对 Goals 项目指引的读取，平台项目指导等 44-2 | [第 44 批](batches/44.md)、[39-2](batches/39.md#batch-39-item-2)、[41-2](batches/41.md#batch-41-item-2)、[32](batches/32.md)、[35](batches/35.md) |
| <a id="decision-43"></a>43 · 11-13 | 按插件同等地位复查后续批次（[需求书](../../archive/plugin-equal-standing/spec.md) 第 9a.3 节、第 12 节，用户定）：①删桌面胶囊时连同第 25 批放在里面的「运行」一节（菜单栏运行状态、退出前确认、错过红点）一起删，胶囊重做时一起补，RES-12 暂时失效；②「插件声明可承接上手材料」以最小形式在 12-2 先落，Coding 第一个声明，44 再迁 Todo、Pages；③Coding 的命令行入口由插件在 Manifest 声明命令、CLI 按已装插件生成子命令，84-1 先落，平台 CLI 不写 Coding；④审查合同稿由 32-2 开工前先写进授权需求书，39-1 沿用并补全，32-2 的认可入口先用平台已有的决定请求通道。复查其余改动（通用对象引用、要求认可读 32-2、决定读 39-2、各处「没装 Goals 也完整」）按决定 42 直接改 | [44](batches/44.md)、[12](batches/12.md)、[25](batches/25.md)、[32](batches/32.md)、[39](batches/39.md)、[52](batches/52.md)、[84](batches/84.md)、[dependencies](dependencies.md#section-4-1113-goals) |
| <a id="decision-43-review-order"></a>43 补充 · 11-14 | 用户确认第 39 批先写要求、证据、决定请求的共用形状，交第 39 批同一只读评审代理合审；32-2 沿用，仍拥有要求、证据关联、认可、返工及复核的业务事实。现有决定路径继续服务 32-2，39-2 通用入口就绪后承接；44-1 消费通用入口，44-3 承接 Goals 的要求与认可。 | [授权需求](../../archive/agent-approval/spec.md)、[32-2](batches/32.md#batch-32-item-2)、[39](batches/39.md)、[44](batches/44.md) |
| <a id="decision-44"></a>44 · 11-14 | **已由[决定 85](#decision-85) 与 [决定 86](#decision-86) 取代**：原定早期批次去统筹、批次分支每天同步 main 与每批 PR 跑全量「不比 main 多红」的规则，现行改为三档精准测试与泳道小 PR。原文见[归档](decisions-archive.md#decision-44) | [批次执行手册](batch-runbook.md)、[开发流程第 8.4 节](development-workflow.md#batch-grouping)、[并行开发第 3 节](../../../docs/system/PARALLEL-DEVELOPMENT.md#3-merging) |
| <a id="decision-45"></a>45 · 11-14 | 发行拆成独立批（用户定）：只为对外发行才要的事拆出 01～90，成为发行批 REL-1～REL-5，开工时间由用户定、01～90 不等它；26 只留 U4、26-7、26-8 并加 26-9 发行配置收拢，57 改为开发版上的个人工作完整路径。[详情](#decision-45-detail) | [发行批总则](release-batch.md)、[26](batches/26.md#batch-26-item-9)、[57](batches/57.md) |
| <a id="decision-46"></a>46 · 11-14 | Memory P2 部分排批（11-14 拟定，2026-11-18 用户确认）：决定 36 的「P2 不排批」改为部分排批，落点按[决定 52](#decision-52) ④ 改为独立的 [63A 记忆 P2 批](batches/63a.md)；P2-06 主题导览、语义召回、规模仍按触发条件。[详情](#decision-46-detail) | [Memory spec §15](../../prologue-memory-strategy/spec.md)；[31-2](batches/31.md#batch-31-item-2)、[62](batches/62.md)、[63](batches/63.md)、[64](batches/64.md)、[76](batches/76.md)；[需求表 Memory 去向](requirements.md#memory-paused)；BL-memory-p2-*、BL-memory-topic-guide |
| <a id="decision-47"></a>47 · 11-14 | 按 11-14 记录，用户对第 29 批「设置 › 工作记录」选推荐方案放行：页面程序与本页样式作为单独按需资源 `/assets/molis-work-work-records.js`（仅打开「设置 › 工作记录」时加载，共用样式表零增长），同时批准工作台启动词包更新内容寻址入口及各首屏页面的对应小幅增长。 | [第 29 批](batches/29.md)、页面资源许可（历史 `tooling/gates/page-asset-allowances/batch-29.json`，已于第 100 批退役） |
| <a id="decision-48"></a>48 · 11-14 | 第 32 批改方向（用户定八项）：线是事件登记的平台能力，任务在事件背后，结果回到助理；③ 面板的样子与 ⑥ 入口的位置后来由决定 52、53 改。[详情](#decision-48-detail) | [32](batches/32.md#deviation-32-2026-11-14)、[事项线](../../work-line/spec.md)、[主动助理](../../proactive-assistant/spec.md)、[Prologue 采用](../../archive/prologue-adoption/spec.md)、[依赖图](dependencies.md) |
| <a id="decision-49"></a>49 · 11-16 | 第 58 批子代理交互定样（用户先纠正位置，随后明确答复「按这版继续实现」）：保留第 32 批主助理对话和底部主输入，从任务卡在同一个右侧浮窗内切到子任务消息与输入，返回仍在浮窗内；主子输入复用同一个公共输入组件、分别绑定原对象和草稿。否掉独立子代理主页面、主窗标签/聚焦切换以及让底部主输入跟随子任务的前三版表达。确认的是第四版样稿 `9af2092b10` 和产品实施方向，不代替最终产品本人验收 | [58](batches/58.md)、[原需求 §11](../../archive/subagent-interaction/spec.md#11-第-58-批开工与定样2026-11-16)、[定样说明](../../../docs/design/archive/subagent-interaction-58/README.md) |
| <a id="decision-50"></a>50 · 11-17 | 第 59 批复用 58 的浮窗，Coding 选 B：卡片显示「打开对话」，原成果面板显示「打开此子任务对话」。用户授权可信子输入、原请求查询与去重、父子归属与回报的最小上游窗口，以及 43-1 的最小业务 SDK 派发；看过原目录接续阻塞后回复「继续」。另批准助理首次打开共用脚本最多 100,000 B，Coding 原脚本相对基线净增最多 36,000 B。用户另批准首屏中英文词包的新内容地址及四类页面逐页实测上限，按复测值登记。 | 首屏许可（历史 `tooling/gates/page-asset-allowances/batch-59-first-screen.json`，已于第 100 批退役）、[59](batches/59.md)、[定样](../../../docs/design/archive/subagent-entry-59/README.md)、[原需求 §12](../../archive/subagent-interaction/spec.md#12-第-59-批真实接线开工2026-11-16) |
| <a id="decision-51"></a>51 · 11-17 | 第 35 批 Coding A 期三项（用户定）：①项目自带的工具（`node_modules/.bin` 里的 prettier、eslint 之类）经 `npx`／`pnpm exec` 这类裸名包一层跑，照常过命令审查卡，宿主不在 SDK 命令路径之外起进程；②工具**下载**整块移到第 65 批（联网规则）之后，本批只做找本机已有的工具、写后诊断与审查前格式化，CLS-02 不在本批验收，第 65 批开工时接上；③模型设置里没标注能不能看图的模型，带图一律放行并告诉模型看不到就直说、不要猜，只有明确标了「不能看图」的才拒绝（原文与图都保留），Agent 起跑与单次补全两处同一口径。另：对话附件按平台能力审计 §6 存进平台材料服务（重启后仍在，见 [S-conversation-attachments](../../../docs/system/security-invariants/S-conversation-attachments.md)），即 35 批文件「要先定的」第 6 条 | [第 35 批](batches/35.md#batch-35-item-2)、[Coding 下一阶段](../../coding-plugin/next-requirements.md) |
| <a id="decision-13"></a>13 · 11-18 | 原问「个人同步按收尾后形状重接、整支变基，还是先停」：**作废**。#1877 已于 2026-11-06 合入 main（`35f808286d`），`personal` 分支已不在远端，同步客户端与 `apps/sync-worker` 都在 main；SRV-1 改为对账 main 上已采用的实现，SRV-2 由新建改为补齐与部署（[决定 52](#decision-52) ⑧） | [SRV-1](batches/srv-1.md)、[SRV-2](batches/srv-2.md) |
| <a id="decision-14"></a>14 · 11-18 | CGS 插件本体**放下**，只留七项 Skill 改成的内容技能包（用户定）。技能包化只依赖已合入的 08、41、42，从 82 拆成可提前做的独立项；场景旅程仍在 82。未合入的分支 `codex/cgs-formal-integration-20261013`（CGS 0.26.10）不再作为起点，删不删由用户办 | [82](batches/82.md) |
| <a id="decision-19"></a>19 · 11-18 | 原问「是否先交不带 AI 生成首页的基础场景闭环」：**不拆**（用户定）。45 的完整闭环包含生成首页，等 37-1 和 [36A](batches/36a.md) 的新首页定稿后一起交；生成页面采用后是「项目的第一页」的正文（[决定 52](#decision-52) ③） | [45](batches/45.md)、[37](batches/37.md) |
| <a id="decision-52"></a>52 · 11-18 | 未开工批次复查（用户逐项定 ①～⑧）：逐屏打磨独立成批 36A；40-2、56-2 缩范围；首页是「项目的第一页」；记忆 P2 拆成 63A；场景包采用服务由 38 建、场景组装复用场景包；GitHub 评论处理归 67、PR 多代理评审等归 66；决定 13、14、19 随之定。[详情](#decision-52-detail) | [36A](batches/36a.md)、[63A](batches/63a.md)、[依赖图 11-18](dependencies.md#deps-2026-11-18)、[逐屏打磨方案 #2103](https://github.com/molis-ai/molis-work/pull/2103)、[#2120](https://github.com/molis-ai/molis-work/pull/2120)、[Memory spec §15.9](../../prologue-memory-strategy/spec.md) |
| <a id="decision-53"></a>53 · 11-17／11-18 | 底栏第十三版与 36A 的拆法（用户 2026-11-17 定；2026-11-18 定在途几项单独合入）：事项切换器移到窗口左上角，底部改为账户条、输入框、卡叠三块，36A 拆成几个 PR。[详情](#decision-53-detail) | [36A](batches/36a.md#deviation-36a-2026-11-18)、[逐屏打磨方案](../../archive/screen-polish/spec.md)、[原型](../../../docs/design/screen-polish/README.md)、[主线 §9](../../work-mainline/spec.md)、[事项线 §16](../../work-line/spec.md)、[统一输入 §10.5](../../unified-input-voice/spec.md)、[37](batches/37.md)、[53](batches/53.md)、[56](batches/56.md)、[64](batches/64.md) |
| <a id="decision-54"></a>54 · 11-18 | 新增[第 91 批](batches/91.md)「对话与执行流式丝滑化」，在 36A 落定基线上专职解决执行过程中的动态体验，实际前置仅为 `35-2`、`36A` 与 `37-2`，**不等 38～89**（用户定；同日已由[决定 55](#decision-55) 升级为紧邻双段 `91（91A）+ 91B`）。[详情](#decision-54-detail) | [91](batches/91.md)、[91B](batches/91b.md)、[决定 55](#decision-55)、[对话与执行流式体验](../../conversation-execution-ui/spec.md)、[依赖图 11-18](dependencies.md#deps-2026-11-18)、[90](batches/90.md)、[62](batches/62.md) |
| <a id="decision-55"></a>55 · 11-18 | 将全产品界面、空间布局与行为反馈深度打磨及后续开发指引收口（[product-experience-polish](../../product-experience-polish/spec.md)，验收 UXP-01～14）合并进第 91 批，升级为紧邻双段 **[91（91A）](batches/91.md) + [91B](batches/91b.md)**，两段均**不等 38～89**（用户 2026-11-18 逐项确认）。[详情](#decision-55-detail) | [91](batches/91.md)、[91B](batches/91b.md)、[全产品体验打磨](../../product-experience-polish/spec.md)、[对话与执行流式体验](../../conversation-execution-ui/spec.md)、[依赖图 11-18](dependencies.md#deps-2026-11-18)、[90](batches/90.md) |
| <a id="decision-56"></a>56 · 11-18 | 用户确认 22 条独立 Backlog 的正式排期。7 条并入 36A-5、47-1、48-1、53-1、56-1 与 73-3，另 15 条续编为 92～99。首轮可并行启动 73-3 的知识卡恢复切片、95 的 Feed 与错过任务、93 的页面与连接清理。 | [执行目录](../spec.md#execution-batches) · [归属明细](backlog-dispatch-2026-11-18/README.md) · [第一轮 Prompt](backlog-dispatch-2026-11-18/first-round.md) |
| <a id="decision-57"></a>57 · 11-20 | **已结清并归档**：2026-11-20 路线书 PR 0.1 阶段性清理、局部拆批与过时写法整改决定（其中 55／64／70 拆 PR 已由[决定 86](#decision-86) 一般化，其余条款已并入对应批次与[决定 58](#decision-58)）。原文见[归档](decisions-archive.md#decision-57) | [依赖变更](dependencies.md#deps-2026-11-20)、各批「与底栏第十三版的衔接」段、[墓碑表](../../../docs/backlog-removed.md) |
| <a id="decision-58"></a>58 · 11-20 | 双仓代码体检、11-19 Harness & RSI 全景优化补录、两轮红队终校与横向精准修复正式入列，完全并入路线书正式队列：不砍任何既有批次，按最大号追加横向正式批次 `100`～`105`（用户拍板方案 3）。[详情](#decision-58-detail) | [100](batches/100.md)、[101](batches/101.md)、[102](batches/102.md)、[103](batches/103.md)、[104](batches/104.md)、[105](batches/105.md)、[91](batches/91.md)、[91B](batches/91b.md)、[62](batches/62.md)、[63](batches/63.md)、[63A](batches/63a.md)、[64](batches/64.md)、[65](batches/65.md)、[66](batches/66.md)、[67](batches/67.md)、[68](batches/68.md)、[75](batches/75.md)、[76](batches/76.md)、[83](batches/83.md)、[86](batches/86.md)、[89](batches/89.md)、[90](batches/90.md)、[依赖图 11-19](dependencies.md#deps-2026-11-19)、[依赖图 11-20（决定 58）](dependencies.md#deps-2026-11-20-harness)、[轨道对照](tracks.md#section-5-2)、[Coding Harness §11](../../coding-harness-optimization/spec.md#11-决策记录)、[观测采集 §9](../../observation-collection/spec.md#9-决策记录)、[Context 策略](../../prologue-strategies/context.md)、[Tool 策略](../../prologue-strategies/tool.md)、[Skill 策略](../../prologue-strategies/skill.md)、[MCP 策略](../../prologue-strategies/mcp.md) |
| <a id="decision-59"></a>59 · 11-19／11-20 | 第 44 批「插件同等地位收口」合并 #2163 发布前 v1 清理后采纳选项 A 干净 v1 基线，11-20 批准确立四项整改口径 A1～A4（**其中金样覆盖与 `same-version-exceptions.json` 登记规则已于 2026-11-26 由[决定 69](#decision-69) 取代并移除**）。[详情](#decision-59-detail) | [插件同等地位收口](../../archive/plugin-equal-standing/spec.md)、[44](batches/44.md)、[CONTRACT-CHANGES](../../../docs/system/CONTRACT-CHANGES.md)、[决定 69](#decision-69) |
| <a id="decision-60"></a>60 · 11-21 | 全系统视觉、4 套官方皮肤（默认 A · 净透云光）、Sans+中文字体、设置页统一、组件板重构、存量设计稿收口、长效开发 Skill 与第 91 批合流定案（用户 2026-11-21 逐项确认）。[详情](#decision-60-detail) | [91](batches/91.md)、[91B](batches/91b.md)、[设计与前端工程 Skill](../../../skills/molis-design-ui/SKILL.md)、[DESIGN](../../../docs/design/DESIGN.md)、[设计参考索引](../../../docs/design/README.md) |
| <a id="decision-61"></a>61 · 11-22 | 36A 第 6 项「首页：项目的第一页」落地时用户定五项：① **进展段通用化**：首页的「目标」段改成任何插件都能在概况里申报的一棵带完成数的树（呈现合同加可选字段，不升版本），装了 Goals 才显示「目标」，平台首页不认识任何一个插件；盖过样稿「Goals 每个项目都带」。② **新项目首页三个入口**（带入资料、开始一件工作、添加插件），盖过 11-17 PEQ-07 的「一个入口」。③ **动效门禁只管曲线**：设计系统基线以外 `cubic-bezier` 字面量绝对零（POLISH-33），毫秒数不设门禁。④ **Work Brief 直接做乙、跳过甲**：它把开头几句话连同依据编号、标记和版本条当数据交给首页（概况再加一个可选字段），首页一处画完，它自己的页留着看版本和修改；盖过 11-16「先甲后乙」与 11-14「简报占满首页、右上角切回」。⑤ **插件申报的「开始」入口搬到 ＋ 起始页**各自那一行，首页不再显示，三条浏览器用例跟着搬。 | [逐屏打磨第八之二节](../../archive/screen-polish/spec.md)、[36A](batches/36a.md)、[Work Brief §1.1／§7](../../work-brief/spec.md)、[插件同等地位 PEQ-07](../../archive/plugin-equal-standing/spec.md)、[CONTRACT-CHANGES §8](../../../docs/system/CONTRACT-CHANGES.md) |
| <a id="decision-62"></a>62 · 11-22 | 36A 收口时用户再定四项：① **申报了首页概况的旧签名包重新打包**，平台不为旧申报写兼容；「合同在原版本上加可选项时旧包怎么办」的通用规则另记 [BL-contract-optional-field-old-packages](../../../docs/backlog-removed.md)。② **回弹曲线只给小东西**（POLISH-35）：宽或高超过 32px 的按钮、选项卡片、分段滑块、托盘键改用不冲过头的曲线，小图标键、勾选、开关照旧；`DESIGN.md` 同步，浏览器用例守住。③ **`overview.lead` 删掉**：36A 收尾后单开一个小 PR，从合同里删这项申报和首页承接它的代码（BL-home-lead-capability，已删并关闭，见 `docs/backlog-removed.md`）。④ **Coding「下一轮带上的」小标签在输入框上方一行**，不在底排（底排最多四个控件），盖过 11-10 统一输入 O3 的「脚条上」；随 36A-4b 改条文并补用例。 | [36A](batches/36a.md) |
| <a id="decision-63"></a>63 · 11-22 | 对照 `open-claude-ui`（Claude Desktop v2/v4/v5）与 Molis Work 现役实现后，用户拍板将 10 项尚未涵盖且符合 Molis 边界的高价值 UI/UX 设计（其中 `#10` 拆入两段，共 7+4 子项）纳入第 91 批双段并写入 `skills/molis-design-ui/`。[详情](#decision-63-detail) | [91](batches/91.md)、[91B](batches/91b.md)、[对话与执行流式体验](../../conversation-execution-ui/spec.md)、[全产品体验打磨](../../product-experience-polish/spec.md)、[动效与反馈规范](../../../docs/design/DESIGN.md#motion) |
| <a id="decision-64"></a>64 · 11-22 | **12-12 部分替代**。`91-0c` 以可选组件和开发指引收口。保留插件目录贡献和页面自主布局，目录由 `91B-1` 承接，空间、发布和项目引用与 `111-3a` 联合交付。详见[调整与历史](#decision-64-detail) | [91](batches/91.md#batch-91-item-0c)、[91B](batches/91b.md)、[全产品体验打磨 §2.3](../../product-experience-polish/spec.md)、[插件标签组](../../archive/plugin-tab-groups/spec.md)、[插件同等地位](../../archive/plugin-equal-standing/spec.md) |
| <a id="decision-65"></a>65 · 11-22 | 将 [BL-b44-shared-styles-plugin-names](../../../docs/backlog-removed.md)（共享样式表剥离具体插件类名）正式编入第 91／91B 批，按四段切片落地（用户 2026-11-22 指令，验收新增 **UXP-19**）；去插件名与门禁已随 [#2258](https://github.com/molis-ai/molis-work/pull/2258) 结清，`44B`／91／91B 只承接容器/布局升级、G1 门禁协同与预算复核。[详情](#decision-65-detail) | [91](batches/91.md#batch-91-item-0c)、[91B](batches/91b.md)、[依赖与切片](dependencies.md#deps-2026-11-22-list-detail-shared-styles)、[全产品体验打磨 §2.4](../../product-experience-polish/spec.md)、[已删除的 BL](../../../docs/backlog-removed.md) |
| <a id="decision-66"></a>66 · 11-22 | **特殊逻辑平民化（`44B`）+ 统一工作分区（`106`～`111`）终审合并拍板与全下游路线书优化**（其中 V7 复位白名单与批 111 真实 Home 弹窗流程已于 2026-11-26 由[决定 69](#decision-69) 取代）。[详情](#decision-66-detail) | [44B](batches/44b.md)、[106](batches/106.md)～[111](batches/111.md)、[特殊逻辑平民化](../../archive/plugin-specials-demotion/spec.md)、[合并实施总纲](../../archive/plugin-specials-demotion/implementation-plan.md)、[统一工作分区](../../unified-partition-plugins/spec.md) |
| <a id="decision-67"></a>67 · 11-23 | **双仓 Prompt 统一治理、双缓存域五层动态拼装与 KV-Cache 五项定案**（用户逐项拍板五项决策；其中 ③ 回复语言注入口径已于 2026-12-30 由[决定 146](#decision-146) ③细化为默认跟随用户当前输入语言）。[详情](#decision-67-detail) | [AI 手册](../../../docs/platform/PROLOGUE-AI.md)、[批次执行手册](batch-runbook.md)、[系统整理 §8](../../../docs/prompts/repository-systematic-review.md)、[安全不变量 S-protected-prompt-override](../../../docs/system/security-invariants/S-protected-prompt-override.md)、[44B](batches/44b.md)、[48](batches/48.md)、[62](batches/62.md)、[63](batches/63.md)、[63A](batches/63a.md)、[65](batches/65.md)、[66](batches/66.md)、[68](batches/68.md)、[71](batches/71.md)、[82](batches/82.md)、[84](batches/84.md)、[85](batches/85.md)、[86](batches/86.md)、[91](batches/91.md)、[104](batches/104.md)、[109](batches/109.md) |
| <a id="decision-68"></a>68 · 11-25 | **全量剩余未合入批次（`43`～`112`、`REL-1`～`5`、`SRV-1`～`8` 共 48 批）逐批需求与实施方案终审优化定案**（用户逐批拍板；部分条款已于 2026-11-28 由[决定 70](#decision-70)修订或覆写关闭，其中 ① `112-2` Jelly 随手记归属已于 2026-12-30 由[决定 146](#decision-146) ⑧修订为统一归灵光）。[详情](#decision-68-detail) | [执行目录](../spec.md#execution-batches)、[112](batches/112.md)、[依赖图 11-25](dependencies.md#deps-2026-11-25-full-optimization)、[发行批总则](release-batch.md)、[服务端批总则](server-batch.md) |
| <a id="decision-69"></a>69 · 11-26 | **开发前阶段零迁移、零兼容、零开发金样（方案 A）**（用户 2026-11-26 明确拍板，**正式取代 [policy-u1-rebuild](#policy-u1-rebuild)（11-06）、[决定 59](#decision-59) 中的金样与同版例外规则，以及 [决定 66](#decision-66) 中的 V7 复位白名单、金样维护与批 111 真实 Home 弹窗流程**）。[详情](#decision-69-detail) | [`AGENTS.md`](../../../AGENTS.md)、[合同变更流程](../../../docs/system/CONTRACT-CHANGES.md)、[发布检查单](../../../docs/releases/CHECKLIST.md)、[发版规则](../../../docs/releases/POLICY.md)、[Home 数据](../../../docs/system/HOME-DATA.md)、[升级后持续可用](../../archive/upgrade-continuity/spec.md)、[108](batches/108.md)～[111](batches/111.md) |
| <a id="decision-70"></a>70 · 11-28 | **双仓全量体验瘦身、不干涉原则、平台-插件彻底解耦（2026-11-29 硬性要求）、域内跨能力默认放行、插件彻底大一统、Plugin Studio 重塑为特化 Coding Agent、默认长期统一权限服务层、去版本/Schema 校验、去 41 项 P0 多余分类与 Zero Dead Code 总拍板（新增第 [113](batches/113.md) 批，排在 `109` 之后、`110` 之前）**（2026-11-29 用户补充裁决修订部分条款；2026-12-30 [决定 146](#decision-146) ⑦修订 ⑤ 中「卸载重装不清理」为「停用／从项目移除保留权限，从电脑彻底卸载清空该插件权限」；[决定 150](#decision-150) 修订 ④ 的「插件升级 = 新插件」：本人改自己做的除外）。[详情](#decision-70-detail) | [总规范](../../slimming-and-unified-permissions/spec.md)、[113](batches/113.md)、[依赖图 11-28](dependencies.md#deps-2026-11-28-slimming)、[轨道表](tracks.md#section-5-2)、[墓碑表](../../../docs/backlog-removed.md) |
| <a id="decision-71"></a>71 · 11-29 | **创作台合成一个专项（第 [114](batches/114.md) 批）**（用户 2026-11-29 逐项拍板）：定合批范围、开工前置（已由[决定 86](#decision-86) ③ 与[决定 87](#decision-87)修订）、形态、归属与修改（④ 的「从已装插件修改才起新插件」已由[决定 150](#decision-150) 改）、能力边界与其他事项。[详情](#decision-71-detail) | [114](batches/114.md)、[依赖图 11-29](dependencies.md#deps-2026-11-29-studio-special) |
| <a id="decision-72"></a>72 · 11-30 | **后续批次系统复查六项**（用户 2026-11-30 逐项拍板，修订[决定 70](#decision-70) `D-12` 与[决定 66](#decision-66)统一分区规格 §7.2～7.3）：推送改为「发布 + 引用」、上游换包维持三次、114 前置维持原定、105 先重划范围、评测统一格式并合并录题、文字口径校准。[详情](#decision-72-detail) | 2026-11-30 后续批次复查（对照 main `f8b64cc5ee` 与认领板 #1743）与用户弹窗答复 |
| <a id="decision-73"></a>73 · 11-30 | **产品功能按模块合成专项（第 115～126 批）**（用户 2026-11-30 拍板，沿用[决定 71](#decision-71)创作台专项的做法）：底座批照原排，产品功能按模块收成 12 条专项，每条一个主会话从头做到尾；阶段验收照留，并顺手归位几项。[详情](#decision-73-detail) | 2026-11-30 后续批次按模块重整（对照 main `f8b64cc5ee` 与认领板 #1743）与用户弹窗答复 |
| <a id="decision-74"></a>74 · 11-30 | **提示词与文案资产治理单开第 [127](batches/127.md) 批**（用户 2026-11-29 逐项拍板 12 条口径，2026-11-30 定批次位置；2026-12-30 [决定 146](#decision-146) ③细化 ②⑤ 的回复语言注入为默认跟随用户当前输入语言，无自然语言输入时回落界面语言）：提示词升格为独立包、模型侧统一英文单份、去版本、不替用户把关、修订[决定 67](#decision-67) ④ 的分类，并定四类分工与排期。[详情](#decision-74-detail) | [提示词与文案资产治理](../../archive/prompt-governance/spec.md)、[文案资产盘点](../../archive/prompt-governance/inventory.md)、[127](batches/127.md)、[依赖图 11-30](dependencies.md#deps-2026-11-30-prompt-governance) |
| <a id="decision-75"></a>75 · 11-30 | **记忆按「分类 → 卡片 → 记忆」组织、记情境与底层规律（第 [116](batches/116.md) 批记忆专项）**（用户 2026-11-30 讨论中逐项定）：定结构、逐层召回、保留期、记情境、挖底层规律与参考 Claude 记忆设计；其中待定项已由[决定 76](#decision-76) ③ 结清。[详情](#decision-75-detail) | 2026-11-30 用户与记忆专项讨论 |
| <a id="decision-76"></a>76 · 12-01 | **第 115～127 批全专项产品逻辑、生命周期与跨批架构逐批终审拍板**（用户 2026-12-01 逐批确认，修订[决定 68](#decision-68)、[决定 72](#decision-72)、[决定 73](#decision-73)与[决定 74](#decision-74)中对应条款）。[详情](#decision-76-detail) | [62](batches/62.md)、[115](batches/115.md)～[127](batches/127.md)、[依赖图 12-01](dependencies.md#deps-2026-12-01-module-walkthrough)、`molis-prologue/docs/slices/harness-optimization-plan.md` |
| <a id="decision-77"></a>77 · 12-01 | **人用的工作终端入口收进个人助理；Goals 不再用终端；插件用终端的能力保留、共用同一套底层**（修订[决定 70](#decision-70)总规范 §5.7 的 `S18` 与插件同等地位 `PEQ-17`；助理终端「带入上下文」和置物架对话终端两处由[决定 111](#decision-111) 改掉）。[详情](#decision-77-detail) | [总规范 §5.7 `S18`、§5.9 第 19 条](../../slimming-and-unified-permissions/spec.md)、[113](batches/113.md)、[117](batches/117.md#batch-117-item-10) |
| <a id="decision-78"></a>78 · 12-01 | **113 后 Goal 模式 × TaskBoard 正交架构、全仓后续批次校准与双仓通用化收口总拍板**（用户 2026-12-01 逐项拍板，修订[决定 76](#decision-76)中 `62-4` 与 113 重叠范围及 11-29 临时搁置条款）。[详情](#decision-78-detail) | [62](batches/62.md)、[63](batches/63.md)、[65](batches/65.md)、[91B](batches/91b.md)、[114](batches/114.md)～[127](batches/127.md)、[依赖图 12-01（决定 77/78）](dependencies.md#deps-2026-12-01-decision-77-78)、`molis-prologue/docs/slices/harness-optimization-plan.md` |
| <a id="decision-79"></a>79 · 12-03 | **Agent 执行质量、防走歪与流程控制总纲拍板（五项口径，挂入既有批次、不新增独立批次）**（用户 2026-12-03 逐项确认；同日另含 113 后全路线交叉审计 5 项用户拍板）。[详情](#decision-79-detail) | [Agent 执行质量总纲](../../agent-execution-governance/spec.md)、[127](batches/127.md)、[62](batches/62.md)、[115](batches/115.md)、[116](batches/116.md)、[117](batches/117.md)、`molis-prologue/docs/slices/harness-optimization-plan.md` |
| <a id="decision-80"></a>80 · 12-03 | **空间传递动效平台能力（Spatial Transfer）立项与新增第 128 批**（用户 2026-12-03 确认）：把跨区域/跨插件/AI 协作的「飞入收纳」动效沉淀为全平台平权能力，单开第 [128](batches/128.md) 批，分 3 个递进 PR 实施。[详情](#decision-80-detail) | [空间传递动效 spec](../../archive/spatial-transfer/spec.md)、[128](batches/128.md)、[90](batches/90.md)、[依赖图 12-03](dependencies.md#deps-2026-12-03-spatial-transfer) |
| <a id="decision-81"></a>81 · 12-04 | **短期工作记忆上下文压缩体系优化（不新增批次，挂入既有 `127-2` / `62-0` / `62-1A` / `62-4B` / `116-4` / `115-13..14` / `117-2` 与上游 Prologue 窗口 B3）**。[详情](#decision-81-detail)。③ 第 1 条、① 和 ② 的部分内容已由[决定 131](#decision-131) 改 | [Agent 执行质量总纲](../../agent-execution-governance/spec.md)、[Context 策略](../../prologue-strategies/context.md)、[62](batches/62.md)、[127](batches/127.md)、[116](batches/116.md)、[115](batches/115.md)、[117](batches/117.md)、`molis-prologue/docs/slices/harness-optimization-plan.md` |
| <a id="decision-82"></a>82 · 12-04 | **后续批次计划审阅（`110`～`128`、REL、SRV）四项用户拍板与写法校正（不新增批次）**（用户 2026-12-04 定）：114 维持全部前置合入后开工（已由[决定 86](#decision-86) ③ 与[决定 87](#decision-87) 修订）、M1 首发带自动更新、发布后平台自有库改结构有路可走、去掉五处用不上的等待。[详情](#decision-82-detail) | [依赖图 12-04](dependencies.md#deps-2026-12-04-roadmap-review)、[114](batches/114.md)、[REL-4](batches/rel-4.md)、[REL-5](batches/rel-5.md)、[SRV-8](batches/srv-8.md)、[125](batches/125.md)、[121](batches/121.md)、[119](batches/119.md)、[123](batches/123.md)、[76](batches/76.md)、[62](batches/62.md) |
| <a id="decision-83"></a>83 · 12-05 | **真实意图拆解、先探究后选手段与真诚版三明治异议沟通（不新增批次、零 SDK 改动，挂入既有 `127-2` / `62-1A` / `116-3..4` / `115-13` / `117-2` / `117-9`）** [详情](#decision-83-detail) | [Agent 执行质量总纲](../../agent-execution-governance/spec.md)、[127](batches/127.md)、[62](batches/62.md)、[116](batches/116.md)、[115](batches/115.md)、[117](batches/117.md) |
| <a id="decision-84"></a>84 · 12-05 | **后 113 批次保守拆小与「先建旧路再重修」全量防返工拍板（零触碰第 `113` 批、不新增批次、零松门禁、全图严格无环）** [详情](#decision-84-detail) | [依赖图 12-05（决定 84）](dependencies.md#deps-2026-12-05-rework-slicing)、[执行规则](execution-rules.md)、[110](batches/110.md)、[111](batches/111.md)、[127](batches/127.md)、[91](batches/91.md)、[91B](batches/91b.md)、[104](batches/104.md)、[105](batches/105.md)、[128](batches/128.md)、[62](batches/62.md)、[63](batches/63.md)、[65](batches/65.md)、[70](batches/70.md)、[56](batches/56.md)、[73](batches/73.md)、[75](batches/75.md)、[57](batches/57.md)、[76](batches/76.md)、[90](batches/90.md)、[114](batches/114.md)～[126](batches/126.md)、[REL-1](batches/rel-1.md)～[REL-5](batches/rel-5.md)、[SRV-1](batches/srv-1.md)～[SRV-8](batches/srv-8.md) |
| <a id="decision-85"></a>85 · 12-06 | **高效率并行研发模式、Wave 0 合同冻结、三档精准测试、CI/合并队列提速与防串崩彻底治理（零触碰第 `113` 批；盖过[决定 34](#decision-34) 禁写手子代理、[决定 44](#decision-44) 日常 PR 强跑全量；PR 粒度与实码泳道划分同日由[决定 86](#decision-86)精化）**（用户 2026-12-06 拍板） [详情](#decision-85-detail) | [批次/泳道执行手册](batch-runbook.md)、[执行规则](execution-rules.md)、[依赖图 12-06（决定 85）](dependencies.md#deps-2026-12-06-decision-85-parallel)、[轨道与冲突规则](tracks.md)、[并行开发指引](../../../docs/system/PARALLEL-DEVELOPMENT.md) |
| <a id="decision-86"></a>86 · 12-06 | **按单插件/单独立功能独立小 PR 并行、彻底禁止大规模大 PR、三组薄型 Wave-0 解耦与「每批开工前强制拆解与模式评估」（零触碰第 `113` 批；精化[决定 85](#decision-85) 第②条 PR 粒度与实码泳道边界）** [详情](#decision-86-detail) | [依赖图 12-06（决定 86）](dependencies.md#deps-2026-12-06-decision-86-small-prs)、[批次/泳道执行手册](batch-runbook.md)、[执行规则](execution-rules.md)、[需求开发流程](development-workflow.md)、[轨道与冲突规则](tracks.md)、[并行开发指引](../../../docs/system/PARALLEL-DEVELOPMENT.md) |
| <a id="decision-87"></a>87 · 12-08 | **第 `113.1` 批全量审校整改七项用户拍板（`A1`、`A2`、`A3`、`A4-1`、`A4-2`、`A5-1`、`A5-2`）及两项治理口径收口** [详情](#decision-87-detail) | [113](batches/113.md)、[总规范](../../slimming-and-unified-permissions/spec.md)、[110](batches/110.md)、[111](batches/111.md)、[114](batches/114.md)、[127](batches/127.md)、[依赖图](dependencies.md)、[决定 74](#decision-74)、[决定 86](#decision-86) |
| <a id="decision-88"></a>88 · 12-08 | **第 `113` 批收尾独立审查 19 项逐条裁定 + 执行期 13 项补充裁定（`1b A1/A2`、`S-82`、`A1`～`A11`），开第 `113.3` 收口批**（用户 2026-12-08 逐条裁定；审查基线 `d9774e6295`）。全文见[总规范 §5.9 口径二十八](../../slimming-and-unified-permissions/spec.md#ruling-28)与[补充裁定](../../slimming-and-unified-permissions/spec.md#ruling-28-supplement)。 [详情](#decision-88-detail) | [总规范 §5.9](../../slimming-and-unified-permissions/spec.md#ruling-28)、[113](batches/113.md)、[110](batches/110.md)、[111](batches/111.md)、[117](batches/117.md)、[REL-4](batches/rel-4.md)、[决定 87](#decision-87) |
| <a id="decision-89"></a>89 · 12-08 | **开发文档可执行化：新增绝对的类型与语法树检查不算推翻[决定 70](#decision-70)，`pnpm lint:ci` 挡 CI，新增 `pnpm t1`**（用户 2026-12-08 逐项定，`specs/agent-text-audit`） [详情](#decision-89-detail) | [方案说明](../../archive/agent-text-audit/README.md)、[门禁说明](../../../tooling/gates/README.md#static-checks-biome)、[决定 70](#decision-70)、[决定 85](#decision-85) |
| <a id="decision-90"></a>90 · 12-08 | **词表只守安全底线与必要兜底，不做业务与使用流程的判断依据**（用户 2026-12-08 会话中拍板，先看过全仓词表清单与逐处去向；**2026-12-30 [决定 146](#decision-146) ④修订 ①④ 的待办日期识别：常见中英日明确日期时间语法在本地 0 毫秒即时识别，属于结构化格式解析而非禁用词表，复杂口语停顿后再交模型补认**）：① 模型能判断的意图、内容与匹配交给模型（记忆该不该学、回复是否声称做了没做的事、Skill 适不适合项目、复杂日期说法），模型给结构化结果，确定性计算仍归代码；② 宿主或插件自己写出的文字不得再被正则读回当状态：步骤决定、停止原因、续轮标记等一律存结构化字段（步骤回报 `decision`、运行视图 `stop_category`）；③ 词表只留守 `C-01..C-12` 的拦截（禁看应用名单；桌面操控不可逆判定已由[决定 88](#decision-88) D9 改为 AI 风险判断）、第三方不给结构化码时的兜底分类（上游报错文本、RSS 反爬页）与只会更保守的单向否决（「别记」）；④ 用户接受由此多出的模型调用（记忆每轮多一次后台提炼），待办快速录入原定停顿约一秒后由模型出日期标签（已按决定 146 ④ 改为本地即时识别明确日期 + 复杂口语模型补认）。整改按插件 / 功能各一小 PR：记忆、待办日期、自动化推荐、资料整理失败码与附件标题、助理主机、编码插件。 | [`AGENTS.md`](../../../AGENTS.md)「Product Rules」、[防腐规范 §6](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#6-word-list-logic-only-for-safety-floors-and-necessary-fallbacks-decision-90)、[决定 146](#decision-146) |
| <a id="decision-91"></a>91 · 12-09 | **不改、不截用户输入**（用户 2026-12-09：「不要修改用户输入，为什么会出现修改用户输入或者截断的逻辑？彻查全仓库，这类都要去掉」，随后逐项选定）：① 人敲进来的文字存的、发的、当原话显示的都原样，不截、不剥前缀、不删符号、不压空白、不改大小写，只允许去掉首尾看不见的空白；② 太长时全文保存，发给模型放不下就作为材料让模型按需读，只有 `L5` 物理上限才拒绝并说明；③ 列表与预览可以显示得短，但点开能看全文，标成「你说」「原话」的必须是全文；④ 自动标题由 AI 另起、可改，原话不动；⑤ 只为 `C-01..C-12` 改发出去的副本（密钥占位、数据转义），原文照存。全仓约 160 处按模块拆小 PR 清理。 | [`AGENTS.md`](../../../AGENTS.md)「Product Rules」、[防腐规范 §7](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#7-never-alter-or-truncate-what-the-person-typed-decision-91) |
| <a id="decision-92"></a>92 · 12-11 | **文档与代码对账：插件一视同仁四项与 SDK 每轮尾部**（用户 2026-12-10、12-11 弹窗逐项选定）：① 外装连接器插件也可以自带 OAuth 与远程 MCP 授权流程，钉住本人确认的安装、方法、源站与回调，凭据只进钥匙串、不交给插件代码（12-10，解开 S21 与 S-101 的冲突）；② 插件启动崩溃后，不分自带还是外装，都在下次打开项目时再试一次（卸载或隔离的仍不自动起）；停用后被调用一律回「已停用」，不再按来源变成「找不到这个能力」；③ 插件说明书（Manifest）最外层有不认识的字段，打包与安装时直接拒绝并说出是哪个字段；④ Agent 授权确认卡去掉 24 个选项、16 个对象、50 个编号与 12,000 字「不可用」等上限，改为分页，长参数折叠可展开；⑤ 同意改内置 Prologue SDK，加每轮动态尾部入口，把回复语言、步骤进度、界面占用说明与回退记录移出缓存的固定前缀（单独 vendor 补丁 PR）。其余约 45 处背离由现行规则直接定，逐条见待办。 | [BL-docs-code-divergence-1211](https://github.com/molis-ai/molis-work/blob/dc81bfbf434b105064f4d887a1d720c1a7ba608b/specs/backlog/BL-docs-code-divergence-1211.md)、[防腐规范 §8](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#8-hardcoded-and-inflexible-logic-whoever-has-the-say-decides)、[决定 70](#decision-70) |
| <a id="decision-93"></a>93 · 12-10 | **三件大迁移单开第 129 批，排在 `110` 之后实施（只放这三件；编在决定 92 之后）**（用户 2026-12-10 在第 `113` 批全仓评审后的弹窗里定：「只放这三件大迁移」）：不是新范围，补完 `113` 没做完的[总规范](../../slimming-and-unified-permissions/spec.md) A1（废 `D-67`）、A2（废 `D-66`）与 `C-02`；① 内置连接器驱动迁进扩展进程（`ExtensionHost`），驱动只拿限定用途的凭据句柄，删除 `host-drivers.cjs` 与加载器（`129-1`）；② 内置插件页面改在浏览器隔离框里渲染，与已安装插件一致，删除 Local Host 侧静态渲染（`129-2`）；③ MCP 客户端凭据从 Home 明文文件移入密钥库，安装器回滚与快照恢复一起改（`129-3`）。三项在 `110` 合入后实施、互不等待，建议先 `129-3`、再 `129-1`，`129-2` 可与 `129-1` 并行，按[决定 86](#decision-86)拆独立小 PR；不加其他需求，不挡其他批次，第 `90` 批对账扩为 `01～129`。 | [129](batches/129.md)、[依赖图 12-10](dependencies.md#deps-2026-12-10-batch-129)、[90](batches/90.md) |
| <a id="decision-94"></a>94 · 12-11 | **授了联网权限的插件改走宿主转发口，守住 `C-04`；排进第 129 批（`129-4`）**（用户 2026-12-11 弹窗选定）：第 `113` 批全仓评审 area-4 P0-1 查出：插件装时同意了 `local:network` 后在扩展进程里自己开连接，不经宿主的 `C-04` 检查，云元数据（`169.254.169.254`、`fd00:ec2::254`、`metadata.google.internal`）、内网和回环都连得上；macOS Seatbelt 的 `remote ip` 只认 `*` 或 `localhost` 加端口，系统沙箱表达不了 `C-04`，Linux 授权档直接用本机网络。① **宿主转发口必走**：授了联网的插件进程不再有直接联网的路，唯一出口是通向宿主转发口的私有通道；转发口复用共享地址表（`packages/contracts/src/platform/public-address.ts`）和主机名检查，受保护的地址写法或 DNS 结果一律拒绝，再连到核过的确切地址（挡 DNS 重绑定与 IPv4 映射 IPv6）；② 走代理的 HTTP/HTTPS 照常能用，裸 TCP、UDP、QUIC 暂不支持，以后另有决定才开；③ 2026-11-29「外部插件用本机网络、安装时问一次」（总规范 §3.4）不变，授权照旧，只在它上面守住 `C-04` 的元数据与内网底线；④ 验收要 macOS 与 Linux 各一条授权插件回归：连得上受控的公网端点，受保护地址一次连接都收不到；⑤ 排在第 `129` 批（`110` 之后），不进 `113.3`，与 `129-1`～`129-3` 互不等待，按[决定 86](#decision-86)拆独立小 PR；合入前登记为已知缺口。 | [129](batches/129.md#batch-129-item-4)、[依赖图 12-11](dependencies.md#deps-2026-12-11-batch-129-4)、[安全不变量 `S-extension-host-isolation`](../../../docs/system/security-invariants/S-extension-host-isolation.md)、[决定 93](#decision-93) |
| <a id="decision-95"></a>95 · 12-12 | **只有一种插件；扩大第 129 批，去掉插件种类与内置特例（改 `129-1`，加 `129-5`、`129-6`）**（用户 2026-12-12 在会话里定：「我要的是不区分什么集成插件，github，gmail就是普通插件」「我可以接受扩大129批规模，我要求事情正确，此外查一下有没有其他地方要纳入这种改造的」）：① 删掉 Manifest 的 `kind`；`connection_services`、`integrations`、`actions`、`permissions` 都是任何插件可选的声明，声明了平台就开对应的口子；② 只有内置打包产物能提供的能力一律改成 Manifest 声明，内置与外装同一份合同；③ `129-5` 删内置插件的短名，只认 UUID（总规范 §5.9 第 33 条在 `113` 没做完的部分）；④ `129-6` 内置插件改成随应用预装的标准插件包，删登记表和「是不是内置」的分支；⑤ 平台自己的部分与服务、`S-75` 的 UUID 保护、平台申请的 MCP 客户端身份、外来包的安装确认不变；⑥ 服务归平台、账号归用户，插件只声明自带服务和需要的账号，别的插件、AI、工作流经用户同意都能用同一个账号，卸载插件不删账号（D-11）；⑦ 45 个服务插件补齐动作声明（D-12）；⑧ 插件开发手册、各类规范和无用旧代码一起修订、清理（D-13）；⑨ 用户同日同意三项：预装插件可声明所有项目可用（改 `S-80`）、卸载过的预装插件更新后不装回、按 129 的清单改检查与构建脚本且只收紧。⑩ 弹窗选定：卸载带来服务的插件时，还有账号在用就保留服务；45 个服务插件先照动作清单做，以后按外部服务真实提供的能力补齐（`BL-service-plugin-actions-coverage`）。取代决定 93「只放这三件」的范围。 | [129](batches/129.md#batch-129-audit)、[依赖图 12-12](dependencies.md#deps-2026-12-12-batch-129-one-kind) |
| <a id="policy-h9"></a>H9 · 12-12 | **取消 `70-1` 本机规则脱敏**。用户 2026-12-12 明确「删掉这个需求吧，70-1不做了」。撤销该项排期及下游依赖。既有 `C-02` 密钥与凭据保护、会话导出和诊断的隐私要求保留。 | [第 70 批](batches/70.md)、[产品建议 H9](../../../docs/product-operations/产品优化建议.md) |
| <a id="decision-96"></a>96 · 12-12 | **阶段性排期已结清并归档**：第 56-3 批一次性按存量重排与集成分支例外已完成，原文见[归档](decisions-archive.md#decision-96)；其确立的「动作输入只在 `input_schema` 写一份、推导类型、不绕过动作服务直调处理器」长期规范仍有效。 | [执行方案](../../archive/action-input-contracts/spec.md#plan-56-3)、[第 56 批](batches/56.md)、[决定 86](#decision-86)、[决定 88](#decision-88) |
| <a id="decision-97"></a>97 · 12-12 | **界面文字归属与平台开发体系：谁的话谁说，规矩同时进规范、开发包、模板、评审与检查（127-4 定稿；改 `127-4`、`104-2`、`117-2`、`114`）**（用户 2026-12-12 在 PR #3095 方案讨论中八项全部按推荐定）：① **报错先补编号、后删猜测**：`127-4a` 只立出口规则（有词条编号用编号 → 没有就按错误码找 `common.error.*` → 再没有用通用句；代码里写的说明改英文，只给开发者、AI 与诊断，永不直接给人看），猜语言正则暂留；`104-2` 按模块给约 1,300 处写死中文的抛错补词条编号与三语词条，最后一步删 `ENGLISH_PROSE_WORD` 等猜语言分支与「原句照样显示」；② 记本决定，`AGENTS.md`「Product Rules」加一行「界面文字归属」，条文只写在代码质量与防腐规范新节，其余手册与开发 Skill 只链接；③ [批次执行手册](batch-runbook.md)第六节硬阻断线 ④ 加「平台词典句子写死插件名」，⑥ 加「删了引用不删词条」；④ `104-2` 末把 `defineErrorCodes` 抛错函数与 `ActionError` 的词条参数收紧为必填（没有专门的话显式写 `common.error.<kind>`），由类型守住，第三方同样生效，1.0 前一次改完全部调用方；⑤ 拼出来的取词编号与未引用词条一样在仓库翻译检查里报错，存量清零后开启；⑥ `lint:ci` 加「界面列表不硬拼」语法规则，存量清零后开启；开发包 `/ui` 新增 `formatList` 作为唯一列表格式化；⑦ 翻译检查拆成公共检查器，仓库门禁、插件 CLI 的 `dev`/`pack` 与创作台沙箱构建共用；对第三方只拒缺译与参数不一致，未引用与拼编号只提示；⑧ 「交给别处继续」（角色窗口「到 Coding 继续」、外部会话条「交接给 Coding 或个人助理」）是平台能力，不在 `127-4`，归 `117-2` 通用「在 `<插件>` 中打开／继续」（按钮做法已由[决定 129](#decision-129) 改成 @ 和助理转交）：插件声明能接什么，能接的插件各有一个按钮，名字由插件提供。同时定：去处声明（`intake`/`attach`）加 `verb_text`（`127-4a`；示例只给起草模型读、界面从不显示，不加 `examples_text`，按 §3.3 走英文单份，用户 12-12 在 #3111 评审时定）；桌面生成词表去掉整体 `#[allow(dead_code)]`，未引用的桌面词条由 Rust 编译器拦（`127-4b`）；创作台草稿骨架改用现行 `ui.locales` 合同并带 `name_text`，给 AI 的开发规范加报错编号、`formatList`、原文只作参数三条，沙箱构建跑公共检查器（`114`）。 | [提示词与文案资产治理 §3.8](../../archive/prompt-governance/spec.md#38-界面文案侧不进包统一规则与工具)、[127](batches/127.md#batch-127-item-4)、[104](batches/104.md#batch-104-item-2)、[117](batches/117.md#batch-117-item-2)、[114](batches/114.md)、[决定 89](#decision-89)、[决定 90](#decision-90) |
| <a id="policy-industry-planning"></a>BL-056 · 12-13 | **行业规划技能单独后排，本期暂停。** 2026-12-13 用户将 `70-10` 移出本期。后续扩充行业方法时，一并补现有技能的工具使用指引、复用已有插件、验证缺少工具时的行为，专用插件缺口另列。排期承接为 `130-1`。本期 `89-C` 和 `126-3` 仍验在册技能，第 90 批只对账本期交付。此前决定中涉及 `70-10` 的开工顺序按本条更新。 | [原项](batches/70.md#batch-70-item-10) · [后续交付](batches/130.md#batch-130-item-1) |
| <a id="decision-98"></a>98 · 12-14 | **Prologue 窗口 B 与窗口 C 一次换包，排在 `91-2` 之前（`62-0`、`65-0` 的换包合成一次；改 `91-2`、`62-0`、`65-0`，并给 `62-2/3`、`91-3`、`62-4A`、`124-2`、`115-2` 补接线）**（用户 2026-12-14 弹窗逐项定）：① 上游 [#249](https://github.com/molis-ai/molis-prologue/pull/249) 把窗口 B 和窗口 C 一起合入，[#250](https://github.com/molis-ai/molis-prologue/pull/250) 又补一轮审查修复；先换包、再做 `91-2`，免得运行流、子代理事件、输出上限和记忆检索文字在 agent-host 上改两遍；② 换到官方 main `0fa3f798ba`（用户确认具名提交），`62-0` 与 `65-0` 的换包合成一次，两项其余的 Work 侧接线照旧；③ 换包只做三件事：新包能跑、现有功能不退步、上游改接口逼出来的适配；上游不再导出场景包工具，所以 [决定 84](#decision-84) `R-12`（Work 直接产出动态工具、写后检查接 `resolveCheck`、删 `prologue-after-write.ts`）提前到换包里；④ 命令进系统沙箱后默认不联网，换包时先按 `65-0` 定好的常用研发包源放行（兼容本机 VPN 与 Fake-IP 代理），联网开关、命令规则界面与工作区外命令审批仍归 `115-2`；⑤ 上游新功能里原来没人接的分别补进现有项：OpenAI Responses 协议 → `62-2/3`（12-17 改归 [`SRV-9`](batches/srv-9.md#srv-9-item-1)，[决定 106](#decision-106)）；技能使用事件 `skill-invoked` → `91-3`；会话树父指针 `parentRunId` → `62-4A`；MCP 登录自动续期与凭据列表 → `124-2`；工作区外命令逐条审批与无沙箱知情确认 → `115-2`。 | [62](batches/62.md#batch-62-item-0)、[65](batches/65.md#batch-65-item-0)、[91](batches/91.md#batch-91-item-2)、[依赖图 12-14](dependencies.md#deps-2026-12-14-prologue-swap)、[Prologue 来源](../../../vendor/prologue-sdk/README.md) |
| <a id="decision-99"></a>99 · 12-14 | **换包前先在上游修 macOS 系统沙箱，并重新换到修好的提交；Work 拿固定格式回答一律走交卷工具；模型价目表挪到 75-A；上游补运行中替换记忆配置（改 `62-0`、`62-2/3`、`75-A`）**（用户 2026-12-14 弹窗逐项定）：① 新包的 macOS 沙箱挡住 Coding 常用命令（`~/.nvm` 里的 npm 起不来、git 读不到用户配置、走 HTTPS 的工具读不到系统 SSL 配置、写不了临时文件），先在上游修（[molis-prologue#251](https://github.com/molis-ai/molis-prologue/pull/251)），合入后经你确认具名提交再换包；② 工具目录由 Work 声明：上游加「工具目录」选项、默认空，Work 只填命令 PATH 里各 `bin` 的上一级，从不含主目录本身，密钥文件照旧优先拦，cargo 的凭据也拦；③ git 用户配置（`~/.gitconfig`、`~/.config/git` 的 config/ignore/attributes）与系统 SSL 配置和证书放进默认只读，凭据、私钥、`.netrc` 照旧拦；④ 每条命令一个自己的可写临时目录（设好 `TMPDIR`，用完即删，对所有接入方一样），另加「可写缓存目录」选项、默认空，由 Work 声明 npm、pnpm、pip、cargo、go 等常用包缓存；⑤ 固定格式回答（挑选记忆、标题、压缩、结束复核等）不按协议声明走原生格式：能带工具的一律强制交卷工具，不能带工具的把格式写进提示、回来再核对；按模型标明支持原生格式归 `62-2/3`（12-17 改归 [`SRV-9`](batches/srv-9.md#srv-9-item-1)，[决定 106](#decision-106)；同类做法：pi 一律用工具，LiteLLM 与 Vercel AI SDK 只对确认支持的模型用原生；实测 MiniMax 收下原生格式参数却照样回普通文字）；⑥ 原放 `62-0` 的「Work 唯一 `resolveModelPrice` 注入 SDK `priceEstimator`」挪到 `75-A`：换包时 Work 还没有任何价目表，不接时照旧只认服务商上报的费用、不退步；价格来源（本人在模型设置里填，或随版本带一份常见模型价格）在 `75-A` 定样，仍全仓一份（[决定 84](#decision-84) `M-05` 不变）；⑦ 运行中新装插件的记忆场景要能立刻写记忆：新包在创建 Runtime 时把配置取成数据快照，Work 原来靠 getter 每次重读分类的做法失效，上游补 `Runtime.replaceMemoryConfig`（[molis-prologue#254](https://github.com/molis-ai/molis-prologue/pull/254)），按创建时同样的规则校验、整体替换记忆这一层，之后的视图与新开的 Run 用新配置、已开跑的保留；Work 的记忆策略改成纯数据，插件装上、启动或卸下时把新策略交给 SDK。⑧ 命令沙箱的读取范围对齐业界（Codex、Claude Code、Gemini 的默认档都是全盘可读、写只限工作区、密钥靠黑名单）：上游改为命令可读整个磁盘（含主目录），写仍只限工作区、临时目录与声明的缓存，硬保护清单补上 `~/.aws`、gcloud、azure、gnupg、vault、terraform 凭据；Work 的「PATH 工具链目录」规则随之删除。已落地：上游 [molis-prologue#255](https://github.com/molis-ai/molis-prologue/pull/255)，Work 换包到 `409884d584` 时一并删去该规则、只留包缓存声明；Linux 上按文件名识别的敏感文件只在工作区、临时目录与可写缓存里遮住，与 Claude Code、Codex 在 Linux 上一致。[`115-2`](batches/115.md#batch-115-item-2) 不再含这一项。 | [62](batches/62.md#batch-62-item-0)、[62-2/3](batches/62.md#batch-62-item-2)、[75-A](batches/75.md#batch-75-item-1)、[Prologue 来源](../../../vendor/prologue-sdk/README.md) |
| <a id="decision-100"></a>100 · 12-14 | **91-2 首轮瘦身按 Context over Control 做：目录按需读、读取不设页长、工具输出放宽，不写死常用工具（改 `91-2`）**（用户 2026-12-14 弹窗与对话逐项定）：① 能力目录、方法与可委派角色只给带标题的指针，模型需要时用 `read-round-text` 读；知识目录带本人资料的标题与简介，仍作本轮材料内联，不经工具读进对话历史（来源归档后不随历史再发，A4-K）；② 读本轮原文、子任务报告与浏览器观察的 2048 字符页长是 12-10 #2951 随手定的，去掉，不传长度读到末尾；本人续跑的子任务结束时报告整份交给父任务；③ 工具输出按同类最普遍做法（Claude Code、OpenCode、Gemini CLI、Roo Code 都是「上下文放预览、全文另存按需读」，没有一家完全不设）放宽到上下文预览 2000 行，字节上限保持 64 KiB（用户「适当放开到 3-5 万字符或 2000 行」：64 KiB 已容得下 5 万个 ASCII 字符，再低反而收紧本人长回答的整份送达；起初误放到 128 KiB，大工具结果把开场材料挤出模型窗口，完整测试查出后改回），超出部分照旧全文存资源；④ 不写死「常用工具」清单、不加门槛，工具定义延后沿用 128（不加硬编码与工程控制）；⑤ MiniMax 7 个助理任务实测：完成 6/7 与改前相同（两边各挂 1 个，都是模型不带查询词翻能力页），调用 86 对 81；首轮 12.8 万字符降到 6.8 万、首次调用约 2.5 万 token 降到 1.2–1.6 万。4–8K 未达到，剩下的是 SDK 闭集工具定义约 4.2 万字符与规则约 2 万字符，不再由 Work 加控制。 | [91-2](batches/91.md#batch-91-item-2) |
| <a id="decision-101"></a>101 · 12-14 | **工作台骨架定样：上面管页面、下面放随手要用的，左边一份文字目录，右边一块块并排，分区只靠光影（改 [36A 定稿的入口位置](../../work-line/spec.md#workbench-entry-layout)、[体验规格 §2.3](../../product-experience-polish/spec.md#workbench-directory)、`91B-1`、`111-3a`）**（用户 2026-12-14 看可点原型逐轮定，最后说「定下来」）：① 上面只管页面怎么摆：页签、「＋」，右上角只留分屏；② 下面左边三个圆是你、项目、插件，中间输入框，右边六格是置物架、灵光、资料、浏览器、电脑、讨论；③ 选插件从左下第三个圆进，在用的全列，打字就找，没加的当场加；④ 左边一个窗口只有一份目录，默认收起，点左上角打开，每个空间各记各的；样子是一列安静的文字：最上面是首页、待办、日历，下面按插件分组且全部展开，每组最多五条，点组名把这个插件的列表铺到正文；不再是「从布局打开、最多展开一组、点组只展开」；放不下时点开，浮在虚化的正文上；⑤ 右边能同时开几块，按打开先后从上往下排，主区让开、不许遮挡；放不下时最久没碰的收成一条标题；⑥ 分区只用留白和分层阴影，不画线，浅色也不换底色；深色用明度高低。原型与取舍见[整体设计](../../../docs/design/whole-product/README.md)。外壳由 `91B-1` 落地并同步 `DESIGN.md` 与组件板，`91B-0a` 的侧栏合同不要写死一次只开一个，发布和引用由 `111-3a` 接在右边那一列（已由[决定 105](#decision-105) 改）。原型里其余各批的细节仍由各批开工时确认。 |
| <a id="decision-102"></a>102 · 12-15 | **默认皮肤改成「极净原生」（`pure-studio@1`）（改[决定 60](#decision-60) ①的默认）**（用户 2026-12-15 看真实工作台的对照图后定：「换成极净原生」）：整体设计（[决定 101](#decision-101)）就是按它画的，主按钮是近黑的墨色，蓝色只用在选中、链接和进度。它同时成为基线皮肤，要写全每个令牌；「净透云光」「温润纸案」「Folio」只写和它不同的，解析出来的值和之前一致，仍可在设置里选。已经选过皮肤的 Home 保持自己的选择。 |
| <a id="decision-103"></a>103 · 12-15 | **第 `116` 批记忆专项补强：分场景模式归纳、持续维护更新与三段闭环（不新增批次、不破 `SLIM-17`）**（用户 2026-12-15 审查现行系统与角色提示词后拍板补进计划）：① **五类模式与归宿分流**：扩展记忆可总结与持续维护更新的五类协作模式——**表达习惯、思维模式、行为模式、高频微习惯／经典操作（如固定会话命名格式、段落喜欢缩进、常用排版/前缀改法）**直接归 Memory（带明确适用场景 `applies_when`，不强求写成四段式 Skill），**方法论**初期记 Memory（`experience`/`convention`）、成熟定型为可重复多步流程时再提议升格为 Skill（项目硬规范仍归 Project Guidance）；② **分场景不写死插件名**：全局系统提示词（`memory.extract.md`、`assistant-work.md`、`suggest-memory` 等）只写通用的五类模式识别、**对照既有记忆优先替换/演化更新（`replaces`）而非只增不删**与归宿分流；各场景该重点观察什么，落在插件 Manifest 申报的默认分类/主题档案卡「给 AI 的说明」里（官方、第三方与用户自建同权），无对话记忆写入工具的专业角色（如 Coding）保持专注主任务、经轮后提取与 Dreaming 静默归纳维护；③ **升级 `learn_from_ui` 多次手工改写对比归纳**：在现行仅计动作次数的 `signal()` 基础上，提供平台通用接口采集脱敏的重复手工改写前后样本（守 `C-02`、`C-09`、无痕零采集），单次编辑绝不误触发，跨多次不同场合达到阈值后由 Dreaming 对比归纳具体命名/排版/操作习惯并提待确认或替换旧条；④ **单次小生成按场景消费格式记忆**：提供平台通用只读格式/命名偏好注入口，供自动起名（首批 `assistant.work-title`、`coding.session-title`，并向所有插件开放声明接入）等单次后台生成按当前场景卡片读取极短相关偏好（严格作为不可信参考数据注入、受权限与无痕边界约束），实现「观察 → 归纳更新 → 下次生效」完整闭环；沿用决定 79（`AEG-10` 反填表）与决定 83（单次临时要求与临时放宽授权不入长期记忆）。 | [116](batches/116.md#batch-116-design)、[决定 75](#decision-75)、[决定 76](#decision-76)、[决定 79](#decision-79)、[决定 83](#decision-83) |
| <a id="decision-104"></a>104 · 12-16 | **目录只列眼前页面所属插件的内容，底栏与正文之间只留一条渐隐边，待处理和通知收进两个圆（细化[决定 101](#decision-101) ②④⑥，用于 [`91B-1`](batches/91b.md#batch-91b-item-1)）**（用户 2026-12-16 开工时定）：① （从事项页去插件里做时，那条线临时占用目录的位置，见[决定 124](#decision-124)）目录一般只展示打开着的页面所属插件的内容，分屏时几个插件统一列在同一份里，不再把所有插件全部展开；原来目录为空的插件补上声明。声明是一个只读动作，返回分组和条目，由平台统一画，替掉原来「插件自己画 HTML」的 `workbench.directory` 槽位；② 正文那张纸挨着底部栏的一边没有硬边，底色同一套，只在底栏上方很窄的一条里淡掉，不占正文高度；上下分屏时上面那张仍是完整的一张；③ 原来右下角的「等你」卡片和输入框里的三个计数，收进输入框最左边的状态圆，有事等本人时变橙，点开是那张卡或清单；通知收进「你」的圆，有新通知时带蓝点。 | [91B](batches/91b.md)、[整体设计](../../../docs/design/whole-product/README.md)、[体验规格 §2.3](../../product-experience-polish/spec.md#workbench-directory)、[插件开发手册](../../../docs/platform/PLUGIN-DEVELOPMENT.md#workbench-directory) |
| <a id="decision-105"></a>105 · 12-17 | **在目录里挑，在输入框那一行发（改[体验规格 §2.3](../../product-experience-polish/spec.md#workbench-directory)里「右栏发布、引用」和「目录只负责导航」，用于 [`111-3a`](batches/111.md#batch-111-item-3a)）**（用户 2026-12-17 看可点原型后分两次提出，同日确认原型）：① 个人空间的目录里每一行、正文页头都能把东西放进「待发布」，像购物车；② 放进了东西，输入框那一行左边才多出一个「待发布」圆圈，带份数，没选不出现；③ 点圆圈弹出窗口，选项目、发布、看结果都在里面完成，一次发的几份统一发给同一批项目，要分开就分两次发；④ 放进去的是原件，点发布时才固定版本；没发的一直留着，发出去的移走，没送到的只补那一件、那一版；⑤ 项目里的引用是目录里单独一组「来自个人空间」，正文只读，换版和另存在正文那一页；⑥ 右边那一列和右下角六格不放发布与引用。⑦ 发过的和撤回从原件页头点开。随原型一起确认的还有：随手记是一行输入、后面选存到哪，插件市场八类叫写作、计划、数据、图片、知识、开发、资讯、自动化。 | [111](batches/111.md#batch-111-item-3a)、[整体设计](../../../docs/design/whole-product/README.md#space-publish)、[体验规格 §2.3](../../product-experience-polish/spec.md#workbench-directory)、[发布与引用](../../unified-partition-plugins/publish-and-reference.md) |
| <a id="decision-106"></a>106 · 12-17 | **`62-2` 后置到服务端批，编为 `SRV-9`；`62-3` 留在原位；Coding 断网开关由 `115-2` 自己做（改 `62`、`115-2`，以及 `98` ⑤、`99` ⑤ 里归 `62-2/3` 的两项）**（用户 2026-12-17 对话定：「62-2后置，后续和服务器批次一起做」，看过对后续批次的影响后答「按方案改」）：① 原 `62-2` 整项移到 [`SRV-9`](batches/srv-9.md#srv-9-item-1)，排在 `1.0.0` 之后：按项目限定模型与外网、放行本人自配的局域网 Ollama／MCP／OAuth、外部内容进来后只收紧不可逆外发，以及模型设置里的 OpenAI Responses 协议和原生结构化输出标记。它不需要服务端，`REL-5` 后由用户发令即可独立开工。② 原来和它写在同一条交付项里的 `62-3`（智能组合统一候选目录）留在第 62 批照常做，[`121-3`](batches/121.md#batch-121-item-3) 只等它。两项必须拆开：`121-3` → `76` → `1.0.0` 不能再等一件 `1.0.0` 之后才做的事。③ [`115-2`](batches/115.md#command-policy) 不等 `SRV-9`，自己做项目级和单次任务级的断网开关，只管开和关；限定能连哪些网站、能用哪些模型留给 `SRV-9`，届时叠在同一个开关上。④ [`115`](batches/115.md)、[`124`](batches/124.md) 的共同前置去掉 `62-2/3`，它们的内容用不到。⑤ `1.0.0` 因此不带：项目级的模型与网站限定、局域网里另一台机器上的模型与 MCP 服务（本机回环的照常可用）、外部内容进来后收紧不可逆外发的那层保护、上面两项模型设置。 | [SRV-9](batches/srv-9.md)、[62](batches/62.md#batch-62-item-2)、[115-2](batches/115.md#command-policy)、[依赖图 12-17](dependencies.md#deps-2026-12-17-62-2-srv-9) |
| <a id="decision-107"></a>107 · 12-19 | **严格模式 A 全仓总审 57 项待拍板取舍全部定案（含 6 项【非默认项】红线）**（用户 2026-12-19 逐项弹窗确认）：锁定全仓总审处置口径，包括 **6 项【非默认项】**——① 状态环 12 族维持 60fps 全开现状（`#11`）；② 在[决定 70](#decision-70)正式登记 `evaluation.db` 为 Home 第 5 库显式豁免并删 `batches/63.md:129` 暂挂建议（`#21`）；③ Coding 删除 MCP 服务器一律弹二次确认框（`#30`）；④ 不拦截只读 `git show/diff/cat-file` 历史路径参数（`#6`）；⑤ 保留 `services.evidence.hold()` 在 `scope === undefined` 下放行并修正注释（`#7`）；⑥ 宿主 3 项边缘细节维持现状（`#9`）。其余 51 项按推荐口径拍板（删助理回复单项 `… → 存成一道题` 改评测页反向拉取、`P0-31` 双保险、`P0-32` 宿主注入 `projectId`、包体瘦身+无特权共享 Markdown、`D-59` 业务硬顶与墙钟松绑、18 服务 Token 只读解锁、测试门禁与规格归档收口等）。[详情](#decision-107-detail) | [63](batches/63.md#batch-63-item-2)、[决定 70](#decision-70)、[local-host README](../../../apps/local-host/README.md) |
| <a id="policy-sessions-workbench"></a>BL-177 · 12-20 | **外部会话页面改版与工作台内整理同批交付。** 2026-12-20 一骏确认高保真，单开 [131-1](batches/131.md#batch-131-item-1)。复用一份全局目录，在工作台查找、阅读、归类，选本项目会话核对并保存整理稿。控制与运行中交接仍归 [115-6](batches/115.md#batch-115-item-6)，持续跟进归 [115-12](batches/115.md#batch-115-item-12)。交接预演不在本次定样内。 | [六个场景](../../../docs/design/external-sessions/README.md) · [需求与验收](../../sessions-rebuild/spec.md#sessions-workbench) · [原交接项](../../../docs/qa/2026-12-26/backlog-acceptance.md) |
| <a id="decision-109"></a>109 · 12-20 | **插件可以读到“本人正在做什么”，默认全开，本人可以关（2026-12-30 [决定 146](#decision-146) ⑥修订 ②：不再免声明默认全开，并入[决定 127](#decision-127)，须在 Manifest 声明并由外装插件在安装时一次同意，预装默认已同意；设置开关与工作记录审计保留）。** 一骏确认：① 上下文不另建一张表，作为能力目录里的一栏（`system.context`），12 项各占一条：本轮说的话、之前的对话、附的文件、带进来的资料、点名的技能、正在看的页面、选中的文字、打开的内容和光标位置、正在办的事、角色、工作文件夹、计划和验收要求；模型、回复语言和时区直接给。② 开发者不用声明，安装时不弹同意，安装卡片说明一句（已由决定 146 ⑥ 修订）。③ 设置里可以对所有插件一次关掉，也可以只关一个插件或它的某一项。④ 用已有的工作记录记下哪个插件、什么时候、读了哪一项，不记内容。⑤ 身份凭证永远不给；记忆、账号、文件夹、终端、联网仍按原来的授权。再开放一项由用户定。**这放宽了“别的插件读不到对话里附件”的旧规则**：现在能读到 AI 这一轮拿到的文字，原文件和它的引用仍只归原主。 | [S-plugin-context](../../../docs/system/security-invariants/S-plugin-context.md) · [作者手册](../../../docs/platform/PLUGIN-DEVELOPMENT.md#plugin-context) · [`62-4B-2c`](batches/62.md#batch-62-4b-2-scope) · [决定 146](#decision-146) |
| <a id="decision-108"></a>108 · 12-20 | **IM 独立编为[第 132 批](batches/132.md)，先于团队协作，纳入 1.0 前的本地体验验收。** 一骏确认本期在[第 90 批](batches/90.md)核对本地讨论。本次仅整理[需求书](../../archive/project-discussion/spec.md)和[路线](dependencies.md#deps-2026-12-20-im)，不启动设计或开发。具体交互、候选功能和本人验收另记。 | [阶段 4](stages-and-acceptance.md)、[移交团队](../../team-collaboration/spec.md) |
| <a id="policy-assistant-maximized"></a>助理最大化 · 12-21 | **只改助理放大后的界面，普通浮窗保持不变。** 一骏确认[可操作原型](../../../docs/design/assistant-maximized/README.md)的最大化部分。本次只登记[需求与验收](../../work-line/spec.md#assistant-maximized)，实施与本人实物验收另行安排。排期见 [133-1](batches/133.md#batch-133-item-1)。 |
| <a id="policy-conversation-reading"></a>对话内体验 · 12-21 | **一骏要求单列[第 134 批](batches/134.md)，统一打磨个人助理和 Coding 对话内体验。** 范围包括回答下方看不出用途的「打开／速览」。先梳理[需求和优化方案](../../conversation-execution-ui/spec.md#conversation-134)，暂不开发。具体布局与操作 12-23 定样，见[决定 120](#decision-120)。 |
| <a id="policy-audit-1221"></a>全仓审查修复 · 12-21 | **修复中的取舍，一骏逐项弹窗确认。** ① 云讨论发不出去的消息显示「待发送」，联网后自动发，发出前可撤回或删除。宿主已做到；现在没有页面接云讨论（第 113 批删了唯一的一个），「待发送」的界面随 [SRV-6-A](batches/srv-6.md#srv-6-im-waiting) 做。② 换登录凭据由宿主做完并存好，关页面只结束它自己的等待；退出、切换账号和撤权照旧立即中止。③ 删掉的收纳架文件不在本机留底，同步记录里不再存原件（改 S-139 的离线撤销），尚未同步的文件删后不可找回；删掉的图片在本机留 30 天，到期自动清掉。④ 已存的页签和分屏忽略多余字段，缺必需结构才重建（取代 11-05「读不懂就丢弃重建」）。⑤ 遮盖密钥时，`Basic`、`Bearer` 后面的普通单词不遮；带数字、符号或大小写混排的照旧遮，其余规则不变。⑥ HubSpot 来源可以发 POST，用它的搜索接口取最新客户。⑦ 首页自定义网页块并进 [`121-3`](batches/121.md#batch-121-item-3) 补齐。⑧ `115`、`117` 的模型摸底改用现有评测跑当前主线作对照，删除专用冻结题和判定代码（改[决定 107](#decision-107) `#24`）。⑨ Manifest 的 `capabilities`、`requires` 保留，写进作者手册。⑩ 删除 `outputs.retain`。⑪ 桌面打开插件页文件用宿主登记、单次领取的做法，不改 S-14、S-47 断言。⑫ 助理回复里的对象编号不遮，只遮系统自己发出的标识。 | [审查报告](https://claude.ai/artifact/WQrQHYdY3BcQgqYVB6USFZ) |
| <a id="decision-110"></a>110 · 12-21 | **工作台外壳改版：整个窗口一片底，只有右侧栏是浮卡，分屏只用一小截短线（改[决定 101](#decision-101) ⑥、[决定 104](#decision-104) ②；[#3628](https://github.com/molis-ai/molis-work/pull/3628) 的目录与正文同色保留，并扩大到整个窗口）**（用户 2026-12-21 看真实工作台提出「底部渐变不统一、左边少了边界、块和块之间不好看」，之后陆续说清：目录不要灰底，要「无限延展」、整个都是统一底，不要像做表格；看过七种画法后定「还是用线，只有右侧栏是浮卡，分割线要很短」「就按这版改」）：① 底、目录、页签、正文和底栏在同一片底上，深浅色都一样：没有外框、圆角、影子，也没有第二种底色。② 分屏靠留白分开（20px），中段只有一截 56px 的短线，指过去变粗，它就是调大小的把手；上下分屏同样是一截横线。③ 每一页的页签从自己那页正文的左边开始，当前页签是一块浅底，只有正在用的那一页有。④ 只有右侧栏的每一块是浮卡：从窗口顶上开始、停在底栏上方，四角完整，1px 细线加浅影，深色里比底亮一级；分屏键让到它左边；内容在卡的下沿淡掉。⑤ 页面和目录的内容在底栏上方 40px（手机 12px）里淡掉，位置和浓淡处处一样，上下分屏时上面那页也在短线上方这样淡掉；插件页不自己铺整页的底，钉在页面底部的按钮离下沿留 36px。⑥ 分屏又开着右侧栏、每栏不到 400px 时，目录自己让开，仍能浮出来看。⑦ 页面里少画线：一屏里只有要本人定的那件事套着边；找东西、随手记用浅底；设置和清单只留行间的线；首页第一次进来那一问不套框，一个主按钮，旁边两个用文字。别处带字的按钮和要填的表单字段照旧有边。试过并放弃的：每块都有细线、正文比底亮一级（目录成了灰底）、目录并进正文、分屏一条长线（像表格）、正在用的那页浮起来。 | [对比页](../../../docs/design/whole-product/shell.html)、[整体设计](../../../docs/design/whole-product/README.md#shell-cards)、[设计规范](../../../docs/design/DESIGN.md#workbench-frame) |
| <a id="decision-111"></a>111 · 12-22 | **个人助理里的终端就是一个普通终端：本人从对话里唤起，助理读得到里面的内容、接着办，不带入上下文（改[决定 77](#decision-77) ②、⑥ 第三点和 ⑦「置物架的对话终端也收进助理」）**（一骏看过两版原型后提出「不做上下文代入，只做一件事，在对话这里留一个终端入口，用户可以唤起，然后可以让助理或者平台知道当前终端是什么内容，能接着继续做事即可」，样子要「极简模式」，2026-12-22 定这版）：① 分工：助理自己跑的命令是对话里的任务，要点头的走确认卡，终端只给本人用。② 打开就是空白的普通终端，不挑工具，也没有「带过去」。置物架的对话终端不做，想用 Claude Code、Codex 就在里面自己运行。③ 一条对话一个终端，开在对话旁边那一栏，和「任务」「信息」并排；放不下时和对话在同一块里切换，也能放到分屏，都是同一个。只有终端本身，没有底色、边框和说明，关闭在页签上，还有东西在跑时先问一句。④ 助理只读，不往里打字。本人在对话里说话时它才读最近的内容，不一直盯着，也不因为输出自己动起来；读了哪几行写在回话上，能点开看。密钥先遮掉再给模型，终端里的文字只当外部材料，不算本人的指示。默认能看，在「信息」里能关；关掉后问起来，助理直说看不到。⑤ 只有本人能做的一步（输密码、登录、要管理员权限），助理在对话里给出命令，本人点「贴到终端」才放到提示符后面，回车由本人按。⑥ 不变的：仅限本人的受保护入口、目录范围（`D-10`）、与插件终端共用一套底层、助理和 AI 不直接接插件开的终端。④⑤ 的细则写在原型里，随这版一起确认。 | [117-10](batches/117.md#batch-117-item-10)、[定样](../../../docs/design/whole-product/README.md#terminal-117) |
| <a id="decision-112"></a>112 · 12-22 | **工作流升级成「任何插件的东西和能力都能串」，中间可以放 AI 和判断；判断用哪个模型由本人选（改[决定 84](#decision-84)、[决定 86](#decision-86) 里 `123-4` 排在 `124-3b` 之后的分法，补[决定 70](#decision-70) `D-36`；2026-12-30 [决定 146](#decision-146) ②修订 ②⑥ 的外发与删除一刀切：默认保守不变，允许本人为单条工作流的固定目标一次性勾选授权自动外发、改步或改目标即作废，删除类允许按「可撤销／回收站，或执行前停下确认」受控纳入）**（一骏看过方案后提出「是不是应该对工作流进行一下升级？理论上支持任何一个插件的item+能力，串联另一个插件的item+能力，也能串联AI执行，中间加判断？」，判断这边是「不拘泥于typesafe，还有很多快速模型，也可以，这里应该要支持不同模型的适配」，2026-12-22 看过原型后「定这版」）：① 每一步是「对哪件东西，做什么」：插件能力（查、建、改、往外发）、交给 AI、判断、等本人看，四种都是普通步骤。插件把能力开放给工作流就能用，不点名插件。后面的步骤能用前面任何一步的结果。② 本人点一次开始，自己往下走，只在往外发、轮到本人看、出了问题时停。往外发每次都先给本人看，点头才发，没有「以后都允许」；断在半路不自己重发，先核对。删除类不放（此两句已由决定 146 ② 修订）。③ 分两段做：第一段是 `124-3b`，把 `123-4` 的查询步骤和结果映射并进来一起做；第二段新立 `124-8`，做定时开始、内容一变就开始、按判断结果分路、对查到的每一条各做一遍。④ 在对话里让助理跑时，工作流本身在这个对话的任务板上，能展开看每一步（一骏：「工作流本身在，可以展开看」）；在工作流页面自己点开始的没有对话，进度在那一页。⑤ 判断的模型在「资料与连接」那句话里选，接好的文字模型都行，TypeSafe 只是其中一个；不选用默认模型，选的那个停用了也回到默认模型并写明。规则里不再写死型号。问「成立的可能性」的规则，用普通模型时只说成立或不成立，换成能算概率的模型才写百分比。⑥ 同意改两条安全规则：`S-89` 随旧场景机制退役换说法，仍是插件只能用自己声明的判断、碰不到别的插件的；`S-irreversible-callers` 只放开工作流里本人当场点头的那一次对外发送，其余照旧拒绝，删除照旧不行（后续按决定 146 ② 在实现 PR 同步更新）。⑦ 步骤的存法会换，现在存着的工作流重新搭，不做转换（[决定 69](#decision-69)）。⑧ 2026-12-23 补：定时和内容变化默认都不开，由本人逐个工作流打开，随时能关，助理不替本人打开；分路和逐条做是步骤的走法，手动开始的也能用（一骏问「允许用户自己选的是吧？不是默认都开的对吧」，看过整理出的这几条后说「补」）。 | [124-3](batches/124.md#batch-124-item-3)、[124-8](batches/124.md#batch-124-item-8)、[123-4](batches/123.md#batch-123-item-4)、[定样](../../../docs/design/whole-product/README.md#flow-124)、[决定 146](#decision-146) |
| <a id="decision-113"></a>113 · 12-22 | **记忆召回改成 AI 看着目录自己翻，自动召回去掉字面匹配；本地表放宽到 4 张，去掉单独的遗忘文件（改[决定 76](#decision-76) ③ 的「`home.db` ≤3 张轻表」，和记忆策略里 A2 批准的独立 `memory-forgetting.json`；落实[决定 75](#decision-75) ② 的逐层召回）**（用户看过现状后提出「我觉得可以完全去掉字符匹配这个逻辑」，看过终态后定「按终态改草案」；存储的两件看过理由和建议后定「都按建议定」；对照评审标准查出几处过于复杂后，定「按清单简化」）：① 每次对话只带卡片目录和本人确认过的规律，AI 觉得相关就打开卡片，要核对再看原话；字面查找只留给主动搜索；不建记忆检索索引，历史对话检索照旧按文字搜。② 在 `116-4` 切换，同一批题新旧各跑一遍，漏得更多就不切换；`116-2` 只先放宽「一次只看 100 条」的上限，免得个人记忆挤掉项目记忆。更细的门槛和数值是方案里的做法，不是本条决定。③ 本地 4 张表是记事、待办、卡片和开关（`116-2` 里卡片的位置先是角色归属表），都不存记忆正文；第 4 张只放开关，硬塞进别的表更难懂。④ 遗忘的决定并进待办表。当初单独存一份，是为了恢复旧备份后忘掉的内容不复活；恢复已改为一律以备份为准（[总规范 §5.9](../../slimming-and-unified-permissions/spec.md) 第 18 条），这个理由不再成立。忘掉后不从原对话再学回来、重启后也一样，这条不变。⑤ 简化：卡片顶上用归纳出来的规律代替另写的摘要，每条都能单独改（改[决定 75](#decision-75)、116-1 定稿原型里那段摘要）；范围只存一处，「到处」也写明；关掉互通，这一轮停止读记忆，下一轮按新设置来；没办完的事下次启动和每天整理时接着做，不另做重试；`116-3` 删掉旧的分类开关，插件默认仍读不到本人的个人背景；`116-2` 不做 [决定 84](#decision-84) 的 `M-04`。 | [116](batches/116.md)、[记忆方案](../../memory-redesign/spec.md) |
| <a id="decision-114"></a>114 · 12-22 | **`W0-P` 不单独排批，也不再一次冻结：每份公共合同由先用到的那一步在自己的第一张 PR 里先合，后用的直接用（改[决定 86](#decision-86) ② 的 `W0-P`，其余不变）**（一骏问「那W0-P如何安排开工呢？是对应批次去做就好？」，看过逐项归属后定「开文档 PR」）：① 归属：通知渠道与角标归 `125-3a`；角色星形派发 `character-star-dispatch.ts` 归 `114-1`，`117-2` 直接用；回执槽位 `ReceiptPresenter` 归 `120-3`，`115-7` 直接用（2026-12-24 一骏定：不另做这一层，`120-3` 扩展现有的共用回执 `host.receipts`，`115-7` 直接用它）；记忆分类与默认卡申报、`AssistantDrawerSlot` 归 `116-3`，`115-5` 直接用（`AssistantDrawerSlot` 已由[决定 122](#decision-122) 改为直接用现有右侧栏，不另做）；动作卡声明 `ActionCardDeclaration` 归 `121-2`，`115-7` 直接用；`watchChanges` 与 `promote_target` 归 `124-6`；归档保护 `archive-safety.ts` 归 `114-5a`，`73-B` 直接用（2027-01-02 [决定 165](#decision-165) 改为只归 `73-B`，`114-5a` 用不到）。材料提取已随 [#3661](https://github.com/molis-ai/molis-work/pull/3661) 合入。② 两步共用的一份，若后一步先开工，就由它先合，另一步照用，不另造一份；先合的 PR 写明另一步要用到什么。③ 先合合同，再接实现；合入后照[轨道规则 1](tracks.md#section-5)只追加可选字段。④ 拆词典和提示词按包登记不属于哪一步，另开小 PR，挑合并少的时候做（[BL-w0p-locales-and-prompts-split](../../backlog/BL-w0p-locales-and-prompts-split.md)），`126-2` 不等它。⑤ 各步「该项前置」不再写 `W0-P`，其余前置不变。 | [依赖表](dependencies.md#deps-2026-12-06-decision-86-small-prs)、[114](batches/114.md)、[116](batches/116.md)、[120](batches/120.md)、[121](batches/121.md)、[124](batches/124.md)、[125](batches/125.md) |
| <a id="decision-115"></a>115 · 12-22 | **`123-5` 生成内容出处与反查暂停，本期不做（规矩同 [`130-1`](#policy-industry-planning)；改[决定 76](#decision-76) ⑨、[决定 84](#decision-84) R-18、[决定 86](#decision-86) 里 `123-5` 的排期）**（一骏看过方案、样稿和不做的后果后定：「这个批次暂停不做吧，和130-1一样hold，修改一下后续批次的影响」）：① 编号仍是 `123-5`，前置都已合入也不自动开工；不计入第 [90](batches/90.md) 批对账和发行前置。② [`124-6`](batches/124.md#batch-124-item-6) 不再等它：Cognia 用自己的引用版本列重看清单，`goals/`、`feed/` 两张照旧；跨插件查「这份资料还被哪些内容用过」随 `123-5` 恢复再做，期间不另建一套引用索引。③ [`114-7A`](batches/114.md#batch-114-item-7) 不再等它：Alchemist 在自己的研究报告里写明来源链接，平台的统一出处恢复后再接。④ [`123-6`](batches/123.md#batch-123-item-6) 不验 AI 标记和出处栏，导出文件里没有评论、块备注、块标识和站内地址仍要验。⑤ 已知代价（定之前向用户说明过）：出处只能在写入当时记，暂停期间 AI 写的内容没有标记，恢复后也补不了；「材料生成文稿」末尾的材料附录照旧。⑥ 恢复时从[现成方案和样稿](../../content-origins/spec.md)接着做，方案里待定的三处到时再定。 | [123](batches/123.md#batch-123-5)、[124](batches/124.md)、[114](batches/114.md)、[90](batches/90.md)、[暂缓事项](deferred.md#later-industry-planning) |
| <a id="decision-116"></a>116 · 12-23 | **`115-9` 的 PR 全程在 Git 一页里做完；每次写到 GitHub 都由本人批准（改 [Coding D2](../../coding-plugin/next-requirements.md) 和 CGH-01 的「不逐次确认」；2026-12-30 [决定 146](#decision-146) ①修订 ④⑦：本人在 Git 页亲手点推送、评论、建 PR 直接发，仅合并 PR 与强推等高危留确认，AI 与后台发起仍逐次审批；补支持 GitHub Enterprise）**（用户看过第一版样稿要求「减少屏幕切换吧，同屏能完成操作」；看过第二版、评审后的改动和 A～G 七项推荐后定「都按推荐定」）：① PR 在 Git 首页原处展开，修复、批准、回复、评审和合并都不换页，照[样稿](../../../docs/design/git-pull-requests/README.md)做。② 可以在这里直接合并 PR，走批准卡。③ 提交签名只做 SSH 密钥，本人已有的 Git 签名设置照旧可用；不做由 GitHub 代签。④ 建 PR 改用平台里连接的 GitHub 账号，删掉 `gh`；没连账号的人，和仓库在 GitHub Enterprise 上的人，不能在这里建 PR（GitHub Enterprise 限制已由决定 146 ① 修订为补支持）。⑤ 提交和推送合成一张卡，批一次。⑥ 放在页面原处的批准卡，点「批准」后不再弹第二次确认，别处的卡不变；这一次确认现在由安全断言 `S-47` 的测试守着，动手前要先有同等的防护，并把要改的断言列给用户看。⑦ 推送、评论、建 PR、合并每次都要本人批准（本人亲手点击的推送、评论、建 PR 已由决定 146 ① 放开直接发）。⑧ 在 GitHub 上留话就去修：默认关；修好以后默认停下等批准，本人可以改成直接推到那个 PR 的分支，这是 ⑦ 唯一的例外。先定清后台任务凭什么代表本人，定不下来就不做，不放宽安全规则。已定（用户 2026-12-23 在弹窗里选「自己开工」）：打开开关就算同意它开工；只认本人账号发的、没被改过的留话，只在本人自己的 PR 上；AI 只改这台电脑上的文件，平时该问的照样问；提交和推送仍等本人批准；关掉开关就全部停下。 | [方案](../../git-pull-requests/spec.md)、[115](batches/115.md#batch-115-item-9)、[决定 146](#decision-146) |
| <a id="decision-117"></a>117 · 12-23 | **`126-2` 自定义外观暂停，本期不做（规矩同 [`130-1`](#policy-industry-planning) 和 [`123-5`](#decision-115)；改[决定 73](#decision-73) ③、[决定 76](#decision-76) ⑫ 里 `126-2` 的排期）**（用户看过方案、评审结果和不做的后果后定：「把这次的方案和讨论开PR传上去，本批次和130-1一样hold，不block后续批次，调整一下依赖」）：① 编号仍是 `126-2`，前置都已合入也不自动开工；不计入第 [90](batches/90.md) 批对账和发行前置。`126-1` 已确认的原型照旧有效。② [`73-B`](batches/73.md#batch-73-item-3) 不再等它：整份导出照常带上选了哪套外观，用户自己做的外观等恢复后再加进导出。[`SRV-8-B`](batches/srv-8.md#srv-8-item-2) 同样处理。③ [`76`](batches/76.md) 不再等它。④ [`126-3`](batches/126.md#batch-126-item-3) 改等 `126-1`，只验四套内置外观；「助理做皮肤」的评测题随 `126-2` 恢复再录。⑤ 中日文标题字距、「少一点动效」开关、固定样子的「恢复默认」和组件板三个切换也一起暂停。⑥ 已知代价（定之前向用户说明过）：用户只有四套内置外观，不能改颜色，助理也做不了新风格；新界面会继续写死圆角和边框，恢复得越晚要改的越多。⑦ 恢复时从[现成方案](../../custom-appearance/spec.md)接着做，`73-B`、`SRV-8-B`、`76`、`126-3` 少做的那部分由 `126-2` 自己补验；做完整风格还是只做 `126-1` 的原范围，到时再定。 | [126](batches/126.md#batch-126-2)、[73](batches/73.md)、[76](batches/76.md)、[srv-8](batches/srv-8.md)、[90](batches/90.md)、[暂缓事项](deferred.md#later-industry-planning) |
| <a id="decision-118"></a>118 · 12-23 | **所有 AI 办长活走同一条链路，平台资源通用，以后的插件用同一套接入（改[决定 76](#decision-76)、[决定 78](#decision-78) 的 Goal 长跑切换和自动 `Clean Handoff`，[决定 79](#decision-79) 的 `AEG-05`、`AEG-11` 里「改到步骤范围之外」的提示推后）**（用户在 115-2A 方案讨论中逐条定，最后七件答「都按建议定」）：① 循环只在 Prologue，平台只备料和把关；流程要简单，不为每种特殊情况加逻辑。② 本人指定了角色，它就是主 agent；派给谁、做什么由主 agent 决定（助理的对话里已由[决定 129](#decision-129) 改成始终由助理负责）。③ 能力包装上、开着，里面的角色、技能、能力和 MCP 每个 AI 都能用；技能装上就自动用，本人可以关；Coding 也有右栏浏览器和桌面，要本人给权限。④ 以后需要 AI 的、自带角色或能力包的插件，只声明、不写循环，能在声明里调；Coding 和助理用同一套，不开私口子。⑤ 不换会话：放不下时同一轮里丢掉旧内容接着做，本人的话和任务板留着；Coding 和助理都用到 90% 才压缩；「整理上下文」点了就整理。⑥ 插件的 AI 碰到要问的操作，从直接拒绝改成问本人（放宽 `S-15`）。⑦ 助理的 AI 能自己把活派给 Coding 这类能接活的插件，第一次问一下，可选「以后都行」（放宽 `S-51`、`S-62`）。⑧ 不做「标准／Goal 长跑」切换；Coding 的「协作」并进「执行」。⑨ 反复跑同一条命令、每次结果一样，不算进展；没进展 3 次就停。⑩ 本人能直接改任务板上没开始的步骤。⑪ 换上新的那个 PR 里就删旧代码和旧流程，分包和放置要合理。⑫ 改到步骤范围之外的文件，这次不标。2A-1 改 Prologue，本人同日答「合入后开工」，已同意；以后各步要再改 Prologue 或加自动检查，动手前仍要再问。 | [方案](batches/115.md#plan-115-2a)、[62](batches/62.md#batch-62-4b-1-scope)、[117](batches/117.md#batch-117-item-2)、[114](batches/114.md#batch-114-item-1) |
| <a id="decision-119"></a>119 · 12-23 | **自己开始的工作流：本人打开就是授权；平台加「东西变了就叫醒」；默认只做没做过的（落实[决定 112](#decision-112) ③、⑧；2026-12-30 [决定 146](#decision-146) ②修订 ①④ 的外发与删除一刀切）**（一骏看过方案里的三件事和推荐后说「都按推荐定」）：① 本人点「打开」就是授权，只管打开时列给本人看的那些事：可以读、改本机内容、用模型，也可以用本人连好的账号去读；往外发每次照旧等本人点头，删除不行（已由决定 146 ② 修订为支持单条工作流固定目标受控自动外发与受控删除）；关上就全部收回。② 平台加一项公开能力「这件东西变了就叫醒我」，接在到点叫醒上，任何插件都能用；插件保存时写清改的是哪一件，没写清的先不能选来盯。③ 逐条做默认只做没做过的，打开时已有的不做，只做以后新来的，两处都能当场改成「也做」；以后每次打开、每次改查询范围，重新报条数再让本人选；插件没写明每一条靠什么认的，没有这个选项，页面直说每次都会全做。④ 同意改三条安全条款：`S-43` 只放开「本人打开过的工作流」这一种调用；`S-irreversible-callers` 补一句，本人点头只批那一封，后面的步骤仍用工作流自己的授权；`S-partition-wake-scope` 放开自己跑的工作流叫醒步骤要用的插件，只限同一项目里已启用的；同日再补一句：被叫醒的插件要用到的来源、默认网页搜索、网站或文档的读取，也可以把提供它的那一个插件叫起来，限制相同（一骏答「同意加上」）。三条都配拒绝用例。⑤ 同日看过可点原型后定样子和六处细节（一骏答「都按这样定」）：本人第一次手动开始，也先问已有的做不做，默认不做；没有新来的那次在逐条那步结束，后面不跑；本人只换时间照旧开着，多勾一种开始方式要再点一次；停住后把多出来的去掉，直接恢复开着，不再出卡；再打开时，上次没做完的默认接着做，已有的默认不做；本人自己点开始的那次，关开关不停，要停点「停下」。⑥ 同日整批评审后再定：自己跑的工作流可以读这个项目里别的插件的内容，**只放开读**，改和往外发不变；确认卡上单列一行「这个项目里你能看到的内容，只读」，本人点了「打开」才算；为此改 `S-43` 和 `S-unattended-work` 两条（一骏答「同意，只放开读」）。⑦ 12-24 再定：Pages 和灵光的列、读（连同取文档里的图片）、收下、新建直接用自己的内容库，放行哪一个就做得成哪一个，不再另要自己的「文档列表」「导入」「记下灵光」这些动作；对工作流、助理和外部工具一样，和数据表、信息流等插件一致。原来只放行「交给文档」、没放行「导入」会被拒，这条放松了；没放行的别的动作和缺的权限照旧拒绝（先问收下和新建，一骏答「同意放松」；再问列出和读取，连同文档里的图片，答「同意，一起放松」）。 | [124-8 定稿与范围](batches/124.md#batch-124-8-scope)、[124-6](batches/124.md#batch-124-item-6)、[决定 146](#decision-146) |
| <a id="decision-120"></a>120 · 12-23 | **一轮对话怎么读：资料就近放，附件和引用先看一眼、做出来的直接打开，过程收在原处（`134-1` 定样，落实[对话内体验](#policy-conversation-reading)）**（给出可点样稿和三件事的推荐后，一骏说「都按推荐定」）：① 附件跟着我说的那句话，做出来的跟着那句回答；这一轮没动东西，下面就什么都不放；以前的在标题旁或右栏的「资料」里找。没选「全部收到最后一轮下面的一行」：正文更干净，但看成果每次多点一下，还要自己分清是哪一轮的。② 点附件和引用先看一眼，要看原件从速览里打开；点做出来的直接打开，文档和待办想先看一眼在同一行的「···」里。没选「都先看一眼」和「都直接打开」。③ 过程正在做时在一行里换字，写完同一行变成可展开的灰字。没选「收到回答后面」：写完时正文会往上跳。助理浮窗、助理最大化和 Coding 用同一套。样稿里其余画法（拒绝不标成失败、Coding「本轮结束」那张卡拆成改动和检查、「在新对话继续」收进标题的「···」、不再写「办完了」）没有逐条问，随样稿实现，实物验收时一起看。CUI-24 的五秒试读没做、留到 134-6，也没有单独问过。 | [134-1、134-3～6](batches/134.md)、[样稿](../../../docs/design/conversation-reading/README.md) |
| <a id="decision-121"></a>121 · 12-23 | **通知是平台的一项能力，单独成包；插件登记种类、说一声、了结，档位只由本人定（落实 `125-3a`）**（本人先确认「把通知收口成平台能力」，问过是不是独立的包，看过方案后让「继续」并要求一直做到完成；下面第 ④ 件里删安全条款单独问过，一骏答「同意删掉」，其余四件照方案的建议做，做之前说明过，本人没有另提意见）：① 样稿没画的五种（待办到点提醒、图片没生成完、连接或插件要处理、插件读了本机文件夹、相关的新东西）加上。② 连接登录失效这类默认只亮蓝点，不带数字，本人可以调高。③ 插件在自己图标上放数字先不做，等第一个要用的插件。④ 插件的通知直接进本人的通知，不再进收件箱；`S-15` 里讲接收方的两条跟着删，发送方的拒绝一条不少，另立 `S-notification-source`：插件只能用自己登记的种类，来源和档位由平台写。⑤ 安静规则只是不弹，列表和数字照记。 | [125-3a 方案与交付记录](batches/125.md#plan-125-3a)、[`horizontal/notifications`](../../../horizontal/notifications/README.md) |
| <a id="decision-122"></a>122 · 12-24 | **`116-3` 开工前定的：记忆尽量不来问，翻不翻由 AI 自己定，拆成六个小 PR（改[决定 75](#decision-75)、[决定 76](#decision-76) 里卡片的四项设置，[决定 103](#decision-103) 采集改写样本的时间，[决定 114](#decision-114) ① 的 `AssistantDrawerSlot`）**（用户看过方案逐条选了「按建议」或写了评论；对照评审标准查出的 11 处改动答「全部接受」；看过改好的原型后答「定这版」）：① AI 推断的事实也直接记，标「AI 推断」，不来问；只从本人说过的话里推断。原来的建议是等本人点头。② 卡片和分类不做「怎么想起来」这项设置，剩三项：给 AI 的说明、新放进来的默认哪里能用、AI 能不能自己加。翻哪张由 AI 用工具看目录自己定：改造现有的 `list-memories`，不另加工具；开轮自动带上的先留着，`116-4` 对照过线再去掉。③ 新记的只在当时的空间能用，回话下面点「到处都用」才放开；插件给卡片写的默认范围只当建议。④ 忘掉后 1 分钟内能反悔，在原地留一行；点下去就记下决定，中途退出照样忘掉。「全部忘掉」和「抹掉几个字」立刻生效，不能反悔。⑤ 自动生效的门槛从「同一整句在两条消息里说过」换成「每条附一句本人发过的原话，由代码逐字核对」；本人直接粘贴在消息正文里的字，系统分不出是不是本人的话，照实写明。⑥ 「谁能用」搬进统一权限服务，和「谁会翻」放在一处。⑦ 对话旁用现有的右侧栏，不另做 `AssistantDrawerSlot`。⑧ 采集改写样本、忘掉时连带处理规律，挪到 `116-4` 和归纳一起做。⑨ 删项目时，只给它用的记忆一起删，还勾了别的项目的只去掉这一个；卸载插件后分类和记忆都留下；只给某个角色用的另写一行，不进三选一；无痕里说「记住」不记并说明；待认可的建议仍放 14 天；导出带分类和卡片，不分批。⑩ 本人自用的旧 Home 里的旧记忆不保留：`116-3` 全部合入后、升级前删掉，项目和对话不动；真删之前列出要删的，再请本人确认。 | [方案 §5](../../memory-redesign/spec.md#step-116-3)、[116](batches/116.md#batch-116-item-3)、[原型](../../../docs/design/whole-product/README.md#memory-116-3) |
| <a id="decision-123"></a>123 · 12-24 | **`124-6` 不新建 `watchChanges` 和 `promote_target`；一样东西转成另一样，只走平台现有的转换（改[决定 78](#decision-78)、[决定 114](#decision-114) 里 `124-6` 的写法，其余不变）**（一骏看过方案里的三件事和推荐后说「都按推荐」）：① 两项合同都不建：「哪些结论要重看」用知识库自己记的引用版本就答得出，「变了就叫醒」已由[决定 119](#decision-119) 的盯住登记提供；「能接收什么」已有内容站的接收和「挂到…」关系的 `create`，再加一块声明就是同一件事写两遍。② 「转为目标」和灵光一样：留在原处，出一张带「打开」的卡；目标用条目的标题，不再带固定套话。③ 「重新核对」的结果，本人采用后成为原结论的下一版，旧版留着。做的时候改了一处：方案写过删掉目标插件里只认信息流的那一行，没有删，因为项目主页的卡片也能按「转为目标」，删了本人自己转的就变成「待确认」；现在每个入口都由信息流的同一个动作调一次 `goals.attach.create`，[S-99](../../../docs/system/security-invariants/S-99.md) 只留这一行。 | [124-6 定稿与范围](batches/124.md#batch-124-6-scope) |
| <a id="decision-124"></a>124 · 12-24 | **事项页默认是一条「顺着做」的线，助理用它记人的工作（落实 [`122-2`](batches/122.md#batch-122-item-2)，改[决定 104](#decision-104) ①）**（一骏看过几轮可点样稿后说「ok，继续吧」，方案审过后说「按建议开工」；① ② 两条在弹窗里单独选过）：① 助理受托办一件事项时，它在那段对话里**新建**的对象自动放进事项，能拿出去；只是改过的不放。② 去插件里做的时候，那条线临时占用左侧目录的位置，本人的目录开合习惯不变，写字时眼前这件不变淡。③ TaskBoard 记 AI 自己的步骤，这条线记人的工作：接到真要办的事，助理先归进对应的事项，没有就建一件并告诉本人，能撤销；随口一问不建。④ 助理可以提出「先放一放」，每次都要本人点头（改 `S-notification-source`）。⑤ 先后只看事实，读不到的关系不写；「定下以后会带动什么」第一版只说谁会接着干，事和事之间的关系归 [`122-3`](batches/122.md#batch-122-item-3)。⑥ 项目常驻板不另开列表：停下来但还有步骤没做完的对话留在线上，闲聊不上线。⑦ 讨论里的一条消息能放进事项，也能从事项点回原话。 | [122](batches/122.md)、[主线 §4.2、§6](../../work-mainline/spec.md)、[S-notification-source](../../../docs/system/security-invariants/S-notification-source.md)、[工作台骨架](../../../docs/design/DESIGN.md#workbench-frame) |
| <a id="decision-125"></a>125 · 12-25 | **`121-2` 不新建 `ActionCardDeclaration`，插件用现有的三种写法；「在办」圆钮改成一层平铺（改[决定 78](#decision-78)、[决定 84](#decision-84)、[决定 114](#decision-114) ① 里 `ActionCardDeclaration` 的写法，其余不变；落实[圆钮的方向](../../intelligent-surfaces/spec.md#workbench-status-circle)）**（一骏在弹窗里两件都选了推荐：「不新建，用现有的」「定这版」）：① 对象怎么显示、带什么按钮写在 `presentation`；要本人批准的走 `reviews.kinds`；AI 当场提的走 `AgentActionOffer`。原计划要换掉的「插件直接交一段网页代码」早已没有，`services.interaction` 返回的是数据，保留。没选新建：同一件事要写两遍，还得一直保持说法一致。原来写明直接用它的 `115-7` 改用上面三种。② 圆钮点开是一层平铺，每件一行字，只展开眼前一件，答完自动换下一件；四种内容各有样子，批准看清后果、别人的话看原话、在做的看成果、助理的建议看依据。没选「还是一叠卡往后翻」。③ 有人 @ 本人算「等你」；助理的建议放「接下来」，不计数。④ 对话打开、放大或没有任务时，圆都在；先写这段对话办到哪，再说别处的。 | [121](batches/121.md#batch-121-2-step0)、[样稿](../../../docs/design/whole-product/README.md#circle-121)、[能力目录](114-plugin-platform-capabilities.md#status-circle-capability) |
| <a id="decision-126"></a>126 · 12-24 | **全仓审查后的整改口径：讨论只留右边一处，设置按用途分组，外部工具不再替本人批准**（看过报告和可点原型后逐条弹窗定的）：① 1.0 就有群聊，讨论只放右边，底部那份删掉；群聊用云端那套后台，没登录或没有团队时右边仍是本机的讨论，助理要读群聊由项目负责人准一次、随时能收回（12-25）。② Coding 新对话默认直接改，六种任务方式换成一个「只看不改」，「并行写入」和手动委派去掉（改[决定 118](#decision-118)里留着手动入口的部分）；随 `134-5` 合入后做。③ 本人在 Git 页点的「暂存」「提交到本机」直接做、能撤回；推送、建 PR、合并和 AI 发起的照旧问（2026-12-30 [决定 146](#decision-146) ①修订：本人在 Git 页亲手点推送、评论、建 PR 直接发，仅合并 PR 与强推等高危留确认，AI 与后台发起仍逐次审批）。④ 12-24 照原型压缩设置目录。**12-28 一骏改定**，取消「开发与诊断」，[七项按用途在全局设置直接打开](../../archive/settings-directory/spec.md)，不再限定 11 行。每个插件只留一个上下文开关，不再有「点名字时」三选一和不起作用的「报告安排」。「定时」页照原型改成「自动」：项目里会自己跑的事都列在这一页，谁的都能停，也能一起停到第二天早上 8 点。⑤ 中文界面用插件的中文名，Coding、Git、Cognia、Jelly 不改。⑥ 一次派出几份子任务，默认等齐再接着做，有提问或失败提前叫醒（作废 11-14「回来一份处理一份」）。⑦ 外部 AI 工具仍能读本人已连的账号，开关旁写清楚；接新服务、停用连接、删项目维持现状；管理接法只能看，批准验收和目标决定只在工作台做。⑧ `main` 的完整测试变红时持续修，不停下功能开发。⑨ Gmail、Google 日历的一键登录 1.0 之前做，现在不排。⑩ 给第三方插件准备的工具栏按钮和「能打开这种文件」登记留着（[决定 87](#decision-87)），代建定时任务的 `schedules.add` 删除（12-25）。 | [讨论](../../archive/project-discussion/spec.md)、[134](batches/134.md)、[115](batches/115.md)、[125](batches/125.md)、[S-mcp-client-credentials](../../../docs/system/security-invariants/S-mcp-client-credentials.md)、[S-plugin-context](../../../docs/system/security-invariants/S-plugin-context.md)、[决定 146](#decision-146) |
| <a id="decision-127"></a>127 · 12-27 | **插件之间默认互通；碰到本人自己的文件、对话和 AI 额度，要在 Manifest 声明，安装时一次同意。** 一骏看过各处权限的盘点后定：① 读项目文件夹里的文件（`workspace:read`）、读归到项目的外部 AI 会话原文（`sessions:history`）、让 AI 干活（`agent:run`）、用模型（`model:invoke`）、读带进来的原件（`materials:original`），没声明就用不了；后三项落实 12-05 的 Q1「写明就能用」。换一条路也一样：插件自己的 AI 轮次、插件请助理代办、插件页面触发的调用，都按这个插件声明了什么。② 读整个项目的工作记录同一条规则（`work-records:read`），没声明的只读回自己上报的；关掉「正在做什么」时这一项也停。③ 不加新机制：用现有的 Manifest 权限、安装单和统一权限服务，不恢复逐项开关（S-94 不变）。④ 不变的：同一项目里插件互相读写内容照旧默认放行（[决定 70](#decision-70)），调用别的插件带 AI 的动作也算在内；「正在做什么」照旧默认开、可以关（[决定 109](#decision-109)；**2026-12-30 [决定 146](#decision-146) ⑥修订：并入本条，须在 Manifest 声明并由外装插件在安装时一次同意**）；本人或本人的 AI 经插件转手的调用仍按本人的权限（S-43）。**改了总规范 §3.4 第 1 条**：没声明的插件不能再经平台读项目文件夹。**12-28 补**（一骏看过跨插件、跨时间、跨场景的盘点后答「都按建议改」）：⑤ 助理替插件办事时，要读本人连接的账号（`connections:use`）或订阅内容（`feed:read`），也看那个插件声明了没有；定时补上这两项。⑥ AI 的调用里留下的后台任务，之后读资料仍按「不让 AI 读」算。⑦ 订阅（`feed:read`）不再单独一套：和用账号、跑命令一样，每个经手的插件都要声明；本人在工作台亲手点的（读、改、删都算）、插件只是转手的，不再要求它也声明，收回过的和关掉的插件照旧拒绝（改[决定 87](#decision-87) `A2` 这一点）。 | [S-15](../../../docs/system/security-invariants/S-15.md)、[S-observation-records](../../../docs/system/security-invariants/S-observation-records.md) ⑭、[作者手册](../../../docs/platform/PLUGIN-DEVELOPMENT.md)、[决定 146](#decision-146) |
| <a id="decision-128"></a>128 · 12-27 | **`122-3` 的关联只有五种，按「本人接下来能做什么」分；原因不分类，由平台从操作记录里找，或由助理读了内容写（落实 [`122-3`](batches/122.md#batch-122-item-3)，细化[决定 76](#decision-76)、[决定 78](#decision-78)、[决定 124](#decision-124) ⑤）**（一骏看过几轮方案后说「方案定了，先做样稿给我看」；看样稿时问「找关联会有哪几种关联？可枚举吗」，看过五种的分法后说「方案样稿都改」）：① 五种是先后、抢同一样、受影响、该放一起、只是有关，按钮由它决定。原因列不完，不做成类型，只写一句话加依据；页面只认「原因＋依据＋按钮」，没见过的原因不用改页面。归不进前四种的都算「只是有关」，不提醒。② 动作四个：找、提、定、解除。找由代码对照操作记录算，不花模型；对照的办法可以增减，本人看到的始终是这五种。比原来的 122-3 多做两步：把「谁、对哪样东西、做了什么、什么时候」补进记录，再建这组动作。③ 要读了内容才知道的交给助理，它提的必须选一种关联，写明原因和依据。助理在办事时顺手看，或本人按「让助理看看」时看；每天自动找一遍留给 `117-7`。④ 个人空间里，本人和个人助理能**只读**已勾选的项目的事项，取消勾选立刻失效；工作记录不放开，插件、工作流程和外部工具照旧读不到。`S-mainline-own-line` 的这个例外随个人空间那个 PR 一起改。⑤ 整页同时只写一条，不计入「等你」，不弹通知（指还没定的关联；定过先后、轮到后一件时，圆钮和窗口里各提示一次），不替本人切换手上的事；本人自己挑的先做永远优先，挑过以后又定了先后的，以后定的为准。⑥ 这组动作先不开放给插件（`S-plugin-context`）。⑦ 项目里的事项页 2026-12-28 定稿（一骏：「定下来，照着写」）：两件事用发丝线连到一句话，点开两个名字走到前面，全部不出事项自己的内容栏；文案写清对象和结果。个人空间和助理提的部分（含圆钮、对话和项目之间）2026-12-28 也已定稿。⑧ 项目和项目之间（一骏 2026-12-29：「同意，接着写。只限已加入的项目，按下「检查」才读，只读不改」）：放宽 `S-mainline-own-line`，本人在个人空间按下检查时，已加入项目里没办完的事项可以读给模型；不按不读，不改那些项目，移出的立刻停。⑨ 总在一起（一骏 2026-12-29 同意）：用工作台已有的「打开了哪样东西、停留多久」来找两样常一起用的东西，不新增记录，不读内容，结果只给本人看，助理、工作流程、外部工具和插件都不给，关掉「主动助理使用」就停。往常跟着改的条件收紧为 5 次里 4 次、至少 3 天、排除碰巧，先只在点开事项后显示。 | [122](batches/122.md#batch-122-3-plan)、[样稿](../../../docs/design/whole-product/README.md#links-122-3) |
| <a id="decision-129"></a>129 · 12-27 | **助理的对话始终由助理负责，@ 谁就由助理转交给谁（改[决定 118](#decision-118) ② 在助理对话里的用法、[决定 97](#decision-97) ⑧ 的按钮做法、`115-6` 交接后的落点和 `117-1` 样稿的「一直办到完」开关；要改 `S-agent-handout`）**（一骏看了 21 屏的 `117-2` 初稿后说「流程过于复杂，用户用不明白」，提出由助理转交、任务板注明谁负责；看过对照和代价后答「按简化版改，两条规则一起改」，看过 7 屏样稿后答「定下来」）：① 在助理的对话里 @ 角色或 @ 能接活的插件是同一件事，名单里每个只占一行（只看还是动手改，看本人这句话怎么说）：助理先读这句话，再转交；对方有事在原处问本人，办完由助理核对，再告诉本人。没有「从这句起由某个角色负责」，也没有换回助理。Coding 等插件自己的对话不变，仍按决定 118 ②。② 任务板上转交出去的步骤写明由谁负责，没写的就是助理自己办。③ 不做整件交出、收回和对话换执行方；顶层对话的 `executor`、`/handover`、「交由 {插件} 继续」按钮和页面广播都删。角色页和外部会话的交接，改成打开一段已经填好 @ 的助理对话。外部会话只换交给插件或助理以后的落点：「停止并交接」「并行交接」、逐条回看原话、交接记录和重试、交给外部工具，都照 [115-6](batches/115.md#batch-115-item-6-sample) 不变。④ 一个项目里第一次交给某个插件时，用现成的卡问一次，不管是本人 @ 的还是助理自己派的；选「始终允许」以后，这个项目里不再问，设置里能收回；对方有几个文件夹可选时，照旧请本人选一次文件夹。先定过「点选就算同意、不弹卡」，独立审阅指出那要新记一套「同意给了哪句话、哪件活、什么时候作废」，本人当天改成这样；`S-agent-handover` 因此不放宽。⑤ 转交时附上本人的原话，一字不改（决定 91）。对方正在做时，本人亲口的纠正由助理马上转过去，补进正在做的这一轮；助理自己不能中途插话。点开任务板上那一步时，输入框是直接对那一步说话。本人要求的修改不占助理自己追加的次数上限。中途转话和不占次数这两条要改 `S-agent-handout`。⑥ 完成条件是「信息」里的一行，可以不写，没有开关。`S-62`、`S-51`、`S-13` 和 `S-sessions-control-person` 里以「整段对话归插件」为前提的说法和用例跟着改，拒绝的情形不减。安全条款的旧文、新文和用例，第一个 PR 开工前一次列给本人看，同意才改（2026-12-27 列了 8 条，本人同意按表改；真正放宽的只有 `S-agent-handout` 的两条）。⑦ 对话用的角色只能看时，助理也能转交，但只能交给别的插件里同样只看不改的做法，第一次照样问；能动手的做法、自己空间里的角色、没写交给谁的都不行，追加、回答和停止也只对只看的做法有效，这一轮自己的小帮手照旧（本人 2026-12-27 定：「可以交给 Coding 只读处理」，放宽 `S-character-role-scope`）。⑧ 交接来的外部会话，授权卡上只写标题，旁边有「看全文」：本人点开时，本机再按这次交接的记录读内容，卡上和助理这边都不留（本人 2026-12-29 弹窗选定；`S-agent-handover` 要求卡上写全，这是唯一的例外）。⑨ 「自动」里的任务到点时，助理自己仍然只看，但可以把要改动的部分交给本人为这个任务选好的那一个插件，做完由助理只读核对（本人 2026-12-29 看过方案后弹窗选定，放宽三处：到点那一轮能派活；只能看的一轮在这里能派出能动手的活；同意可以在设任务时先给）。同意沿用这个项目里的「始终允许」，不为每个任务单独问；没有「始终允许」时，设任务的当时请本人决定，不同意就照旧到点只看。上一次派出去的没做完，这一次排队等它，它停着等本人时也一样。没选插件的任务不变。选哪个插件只能由本人或本人的助理定，记在助理这边，别的插件、外部工具和工作流都不能替本人选（要改 `S-agent-handover`、`S-character-role-scope`）。 | [117](batches/117.md#batch-117-item-2)、[样稿](../../../docs/design/whole-product/README.md#team-117)、[S-agent-handout](../../../docs/system/security-invariants/S-agent-handout.md)、[115-2A 方案](batches/115.md#plan-115-2a-main) |
| <a id="decision-130"></a>130 · 12-27 | **记忆在对话里只留一行小提示，点了才在原处展开；记忆页改成一栏；夜里整理默认不设次数上限（改[决定 76](#decision-76) 的 5% 用量上限、[决定 122](#decision-122) ⑦ 的右侧栏）**（一骏退回三版样稿，原话「为什么要分栏」「用到的就一个小提示，点击可以展开」「就类似工具那样的」「不要喧宾夺主」；看过补全的整套样稿后答「可以吧，先这样」）：① 看了记忆、自己记下一条、搜了以前的对话，都和工具调用一样是一行小字，默认收着，点了才在原处展开；助理和 Coding 相同。② 记忆页、整理记录、以前的对话都是一栏，点哪条就在哪条下面展开；分类从左侧列表改成上面一排；对话右侧栏里的「记忆」一块去掉。一条记忆可以有几段：列表里最多露开头两行，点开看全文，不另写摘要。③ 每晚整理调用模型默认不设上限，设置里能定「每晚最多调用模型几次」；调用了几次写在整理记录里。样稿见[整体设计](../../../docs/design/whole-product/README.md#memory-116-4)，实现方案见 [step-116-4](../../memory-redesign/step-116-4.md)。 |
| <a id="decision-131"></a>131 · 12-28 | **旧对话按事情分段压缩（改[决定 81](#decision-81-detail) 的 ①、②、③ 第 1 条）**（一骏 2026-12-27 提出「压缩的过程要有分段式的，这样每一段都可以被压缩而不损失太多上下文」，看过五条做法后答「按这五条写，附上决定 81 的改法」；2026-12-28 看过现状成绩后答「按第五节改决定 81，再让 Prologue 存档记下每份摘要的位置和来源」；同日看过新旧对比，先后定下 ②、④ 现在的写法，测完第三次后答「算过」）：① 一段从本人提出一件事到那一轮做完；太短的合并，太长的在步骤做完处切。② 每段摘要只写本段，写成后不随后面的压缩重写，并带上回到原文的入口，一轮一个短编号。上一次请求里还有这一段的全文，就接着那次请求写，截到这一段为止，按缓存价读；没有了，才单独从账上本段的原文写。接着写的看得到它前面的内容，所以收回早先一份资料，它后面这样写的几段一起重写。③ 另留一页「现在的情况」，每次整页重写。说法冲突时先听本人后来的话，再听这一页，最后看各段。④ 各段合计超过上限时，只把最早的一步步缩短，不问模型，也不再读原文：先收成标题、入口和写这一段时就写在最前面的几行；这样短说的占到上限的一半，最早的再收成一行；还不够，才去掉那一行的要点，再把最早的两行收成一行。不拿摘要再压摘要。⑤ 没写成的段留原文。⑥ 所有 AI 用同一套，写在 Prologue 里，插件不用改。⑦ 先比再上：用同一批长对话比新旧做法，下面八条都过才换上。(1) 早先细节的答对率至少高 15 个百分点；(2) 照推翻过的旧方案做的次数为 0；(3) 做过的事重复做的次数为 0；(4) 整段对话的花费最多多 15%；(5) 压一次最多等现在的 2 倍；(6) 压完以后第二次请求按缓存价算的比例不低于现在；(7) 超长对话压 8 次以上，问只剩一行的事，每遍 10 题至少 8 题翻对原文并答对，没翻就编的为 0；(8) 各段摘要和标题行合计一直不超过窗口的 10%。第 1 条没过就不换；其余没过，先调数字或给 AI 的说明再测一次，还不过也不换。⑧ 2026-12-28 的结果：第三次测，早先细节从 66% 到 97%，花费多 1%，压一次等 4.8 秒（原来 7.0 秒）。严格照线，(6) 是 97.4% 对 98.0%，(7) 是 10 遍里 8 遍达标，其余六条都过。一骏看过这两条的原因后答「算过」，同日同意换包，随 [#4577](https://github.com/molis-ai/molis-work/pull/4577) 换上，整份替换的旧做法一起删掉。 | [方案和成绩](https://claude.ai/artifact/SEuj1gkTB6YrC134hTJt9j)、[Context 策略](../../prologue-strategies/context.md)、[Agent 执行质量总纲](../../agent-execution-governance/spec.md) |
| <a id="decision-132"></a>132 · 12-27 | **首页是一张能自由摆的版，插件把数字、一组数、图片和自己画的内容声明一次，平台来画（落实 [`121-3`](batches/121.md#batch-121-item-3)，把[决定 73](#decision-73) 排在 [`121-4A`](batches/121.md#batch-121-item-4a) 的声明格式提前）**（一骏看过可点样稿和两轮审阅后说「定这版，开工」；此前明确要「高自由度」，图片、手绘、助理画的「都要有」）：① 插件的各种样子提前到 121-3 做，先接报名表和图片两个；121-4A 把同一份声明用到简报、对话和别的插件页面，不再另定格式。插件只说自己给的是哪种数据，画成什么样由平台列、本人挑。② 助理画的那块可以带改数据的按钮，每次先由平台弹确认，只认本人真的点击；没选「第一版只能看」。③ 首页去掉「下一步」一栏，同一件事不在「最近」「下一步」「收件箱」各出现一次。④ 在对话里让助理排首页，直接改好、给撤销；在首页上说的，先在原处看样子，点了才生效。 | [121](batches/121.md)、[智能呈现 §8.1](../../intelligent-surfaces/spec.md#home-customization)、[整体设计 121-3](../../../docs/design/whole-product/README.md#home-121)、[插件开发手册](../../../docs/platform/PLUGIN-DEVELOPMENT.md) |
| <a id="decision-133"></a>133 · 12-28 | **记忆对 AI 是参考资料，不是命令：卡片目录和以后「每次都参考」的记忆放资料区（改[决定 79](#decision-79) 的 `D79-4`）**（一骏在弹窗里选了推荐的「当参考资料」）：原来写的是把常驻记忆目录冻结在 `Static system`，和安全规定 `S-13`（记忆只能当资料）相反。现在目录走开场材料，和任务板焦点（12-18）一样：没变不重发，`S-13` 不放宽。代价：标了「每次都参考」的，AI 每次都读到，但偶尔可能不照做。`D79-4` 的其余部分不变。 | [`116-4`](batches/116.md#batch-116-item-4)、[记忆方案](../../memory-redesign/spec.md) |
| <a id="decision-135"></a>135 · 12-26 | **`115-3` 定稿：Hooks 归 Coding，检查对着一批改动跑，仓库里的命令看过并开启才认（细化[决定 76](#decision-76)、[决定 78](#decision-78) 里 Hooks 的写法，其余不变）**（一骏看过 14 屏可点原型后说「定这版」；③④⑤ 三条在弹窗里都选了推荐）：① 设置放在 设置 › Coding，清单由平台画、只有本人能存；空间配置 › 目录里的「写后检查」搬过来，原来那处删掉。② 五类时机都做：动手前、改完后、某一步没做成、对话开始或结束、出错停下；不做 `Stop` 和 `UserPromptSubmit`。提过「只留前两类、界面上不叫 Hooks」，一骏选了保持原样。③ 改 Prologue 并换包，补两处：一批改动之后一起检查、能跑多条；指定的路径 AI 的工具和命令都只能读。动 `vendor/` 前先报提交号。④ `S-42` 多认一种来源：仓库 `.molis/hooks.json` 里的命令，本人看过全文并开启后才能跑，命令一变就失效；AI 和插件仍不能替本人开。自动放行用现有的「记住这条命令」，不另开一条路。条款和用例随实现的 PR 一起改。⑤ 不接创作台：它写的是自己的草稿，不在项目文件夹里，也有自己的构建和验收 | [115-3 定稿与范围](batches/115.md#batch-115-3-scope)、[原型](../../../docs/design/whole-product/README.md#hooks-115-3) |
| <a id="decision-136"></a>136 · 12-29 | **助理能搜你以前和它的对话；没有自己 AI 的插件，起名时能看你的「命名习惯」卡**（一骏：「搜以前的对话和起名看习惯，都按方案建议来」）。① 搜以前的对话：只限助理；在哪个项目就搜哪个项目的（同日定范围「项目里的都能搜」：和助理的、和 Coding 等插件 AI 的，还有允许 AI 读的外部工具会话），个人空间看互通开关；无痕时说的、你忘掉的那句原话不给。代价：搜到的片段会发给当时用的模型服务；忘掉一条后，在别处说过的同一件事仍可能被搜到。② 起名看习惯：只看提示词声明的那一张卡，只给偏好和约定，安装时写明，随时能关。代价：这些插件的起名请求会带上那张卡里的几条。 | [`116-4`](batches/116.md#batch-116-item-4)、[方案 §9](../../memory-redesign/step-116-4.md#decide) |
| <a id="decision-137"></a>137 · 12-29 | **定时简报做在简报插件里：在简报页设，一个空间能设几条，每期单独一份，到点那一轮只能读、只交一次稿（改[决定 118](#decision-118) 一组 `117-1` 样稿里的定时简报四屏和设置里那一行；落实 [`117-4`](batches/117.md#batch-117-item-4)，细化[决定 88](#decision-88) D14；`S-task-grant-subjects` 补适用范围）**（一骏在弹窗里六件都选了推荐，看过可点原型后答「定下来」）：① 没人看着的那一轮照旧只读，只开「交稿」一个口：把结果交给叫醒它的那个插件，每期一次，用的是平台 2026-12-10 已有的那套；收回权限、停用、停下或取消勾选项目以后到的稿子不收，那一轮的回答也不给插件。② 每期单独一份，主简报不动；首页只露最新一期，本人改过的句子不挡下一期。③ 开关和时间在简报页设，「自动」页列出来、能停，设置里不另加一页。④ 选项只有什么时候、三句话或一页、一行可空的「特别想看什么」；去掉语音稿、放在哪、挑哪几件事和没装的插件。⑤ 能读的私人内容和「自动」一样是五样，打开前列出来，随时能收回，收回的下一期写明没读。⑥ 一个空间能设几条，各接各的上一期；「自动」页新建时不再拿简报举例。**12-30 整体复审后补两件（弹窗）**：⑦ 五样私人内容在简报页上各有一个开关：关掉就不读，写好的那期写明没读，正在写的一期停下、不保存；关掉任何一样后，工作记录只看做过什么、不看原文（原文里可能有关掉的内容）；只管简报读什么，插件权限仍是「装就是同意」（`S-94`），不恢复逐项开关。原来写的「在权限里收回」那里没有这几项，取消。⑧ 别的插件能设节奏、能让它写，但那几期只读对方也获准的内容，一律不带本人的记忆（后半句 12-31 补；`U-01`、`C-11`）；写好的和主简报一样，别的插件照旧能引用。 | [方案](https://claude.ai/artifact/Ln27TEmTyFpqUC9dv1PePN)、[整体设计 117-4](../../../docs/design/whole-product/README.md#brief-117)、[简报插件](../../../plugins/native/work-brief/README.md) |
| <a id="decision-138"></a>138 · 12-30 | **`115-4` 定稿：一个对话一个浏览器页面，电脑一起排队，Coding 改完界面自己打开页面看（改[决定 73](#decision-73) 归来的 `67-1B`、`115-4` 里「和助理共用一个浏览器、单队列」的写法）**（一骏问「允许多开浏览器吗？每个会话可以独占一个不？」，看过 12 屏可点原型、重画过一次后说「定这版」）：① 一个对话一个页面，本人和这个对话的 AI 共用，别的对话进不来；仍是同一个浏览器，登录共用。`S-surface-browser-round` 从「项目里谁先看谁占」改成「只有这个对话的轮次能用」。本人自己的页面 AI 只能看。② 电脑只有一个，所有对话先到先用；有人在等、用着的 60 秒没碰就让给下一个，模型在想、有操作等批准都算在用（改 `S-surface-computer-round`；没给权限、本人接手、禁区和急停不变）。③ 本人动手 AI 就停，交还后先重看一眼、自己接着做；停止、撤权、关联网、本人说话都马上结束等待。④ Coding 打开和点击 `localhost` 不逐次问，条件是文件夹可读写、联网开着、项目不是「谨慎」；上传照旧问。代价：AI 写的本机页面能连任何网站，多一条不经批准往外发内容的路。⑤ 电脑 1280、手机 390 两种宽度都看，要改 Prologue 并换包。⑥ 这次不做 AI 替本人下载文件（原 `67-1B` 的受控下载）。 | [115-4 定稿与范围](batches/115.md#batch-115-4-scope)、[原型](../../../docs/design/whole-product/README.md#verify-115-4) |
| <a id="decision-139"></a>139 · 12-29 | **没做完的一轮不学；压缩前不抢先记（改[决定 81](#decision-81)、[决定 83](#decision-83)）；一句话夜里能再用一次，合成一件事的经验；插件的 AI 能读、记本项目的经验**（一骏：「4: 我觉得不执行就不学，以完成某个任务之后的提取为准 5: 不做 9: 能 10: 能」）。① 你按了停止或失败的那一轮，说的话不提取，和现在一样，`S-memory-own-words` 不为它改。② 长对话压缩前不接 `beforeCompaction`：压缩只影响下一次发给模型的内容，原话一直在，每轮做完照样提取；决定 81、83 里交给 `116-4` 的这一条取消，没用的选项删掉。③ 夜里把几轮才办成的一件事合成一条经验：先出题，过线才上，条件和条款原文见方案 §6.2。代价：有新话的对话每晚多一次模型调用，可能把话串错。④ 插件的 AI（Coding 也是）默认能读、也记这个项目的经验，别的项目和个人空间的仍读不到，`S-memory-spaces` 改半句。代价：项目里每个带 AI 的插件都读得到，内容会发给它用的模型服务；卡片能单独关，「未归类」里的关不掉。 | [`116-4`](batches/116.md#batch-116-item-4)、[方案 §9](../../memory-redesign/step-116-4.md#decide) |
| <a id="decision-140"></a>140 · 12-30 | **`115-12` 定稿：外部会话的新进展只在一处读、不用模型；按项目开一次跟进；AI 能把活派给 Codex 和 Claude Code，第一次要问（落实 [`115-12`](batches/115.md#batch-115-item-12)；改 `115-6` 里「板上的那一格就是唯一记录」）**（一骏看过方案与审阅修改后答「定下来」，四件事都按推荐；看过 23 屏可点原型后答「定这版」）：① 跟进按项目开一次，以后新开的会话自动算进来，单条可以排除；「跟进」和「让这个项目的 AI 也能用」是两个开关，各管各的，关掉当场停。② AI 派活给外部工具，每个项目里每个工具第一次问本人，可以勾「以后不再问」，随时能收回，和派给别的插件同一套许可。③ 有新进展时，只有 Coding 自己登记了在等才叫醒它，每次等待只叫醒一次；从 Molis 发出去的话不算新进展。④ 这次新接 Qwen Code、OpenCode、Copilot CLI、Qoder CLI 国际版和 CodeBuddy Code，其余写明缺口；装任何一个之前逐个问本人。分三个 PR：跟进、派活、补工具。派活要改的 `S-*` 随那个 PR 单列给本人看。 | [定稿与范围](batches/115.md#batch-115-12-scope)、[方案](https://claude.ai/artifact/1HcPM5NiU3U4fCZupWuDFN)、[整体设计 115-12](../../../docs/design/whole-product/README.md#follow-115-12) |
| <a id="decision-141"></a>141 · 12-30 | **主动帮手只在圆钮的「建议」一栏说话；助理拿全部能力目录自己看；每日用量默认不设上限（改 `64` 批 2026-11-25 拍板的「每日主动后台模型调用独立预算硬上限」、[项目自动化建议 §7](../../archive/automation-recommender/spec.md) 2026-11-18 的「在助理对话里说」和 `121-2`、`122-3` 圆钮里「事项关联」的位置；落实 [`117-5`](batches/117.md#batch-117-item-5)，`S-task-report-read-only` 补适用范围）**（一骏先在弹窗里选了四件，用量那件自己写的是「不设限，可设置」；看原型时提出「在等你里，加一个建议栏，这样有统一入口和心智」「其他地方不要了，就在这里出现」「在对话框上面做一些动效，做到让用户知道是主动提醒的」「不是逐个查插件可读，而是助理本身就拥有所有能力目录」「不光是内容的，还有对工具的使用」；看过 26 屏原型后答「定这版」）：① 当天第一次打开一个项目后看一遍，隔 4 小时以上又有变化再看一遍；没打开的不看，漏掉的不补。没人看着的那一轮照旧只读、不外连，只开「交建议」一个口，交进助理自己的清单。② 建议只在圆钮那一层单独一栏，不计数、圆不变橙、不发通知；新的来了在输入框上方说一声就收回，每条一次。③ 每天最多说 3 件，能改；用量默认不设上限，本人能自己设。④ 看什么由助理自己从能力目录里挑，结合长期记忆和工作记录；类别来自写明「可以主动用」的技能，不写死在平台里，随包给九份。⑤ 「项目建议」那张卡和「事项关联」并进同一栏，各自的数据、确认、撤销和开关不变；事项页照旧画自己的关联。⑥ 通知的安静时段里照样看，只是不出声；停用只看「停到今天结束」、项目暂停和总开关。代价：每看一遍都用本人的模型，读到的内容会发给它。 | [方案](https://claude.ai/artifact/ReUx3Z2p2yviCzowXKptkR)、[定样 117-5](../../../docs/design/whole-product/README.md#helper-117) |
| <a id="decision-142"></a>142 · 12-30 | **还要接着办的对话自己留在事项页，助理不再为它另建事项（改[决定 124](#decision-124) ③、⑥；落实 [`122-4`](batches/122.md#batch-122-item-4)）**（122-4 用真实模型走下来，助理常常办完就忘了归进事项；一骏问有没有更优雅的解法，看过做法后说「开始做」）：① 给对话起名字的那次调用顺带答一句「后面还办不办」，存在对话上，不多花一次调用。② 答「办」的对话，回完话也不算办完，留在事项页「暂停中」，过多久都在；点「继续处理」回到那段对话，点「标为完成」收起，收错了从「之前发生的」里放回。③ 助理自己不再新建事项：已有的照样归进去，本人开口要才建一件；两段对话要改同一样东西而这段不在事项里时，也先问本人要不要建。本人说办完了，由助理记下，能撤销。④ 随口一问、改一句话、翻译这类，和没接模型、没判断出来的一样，照旧收进已完成。⑤ 不发通知，不算进「等你处理」；已经在某件事项里的对话不另占一行。⑥ 助理能读「暂停中」的对话名字，好回答「我还有什么没办完」；只有名字，没有内容，开过无痕的不给，按「搜以前的对话」同一套规则（一骏选「给它看」，改 `S-49`）。 | [主线 §4.2](../../work-mainline/spec.md)、[合同 §2](../../work-mainline/contract-design.md)、[S-49](../../../docs/system/security-invariants/S-49.md)、[评测](../../../docs/horizontal/evaluation.md) |
| <a id="decision-143"></a>143 · 12-30 | **AI 的权限只有三种答案：始终允许、每次都问、不允许；同类的删除或发送合成一张卡（替换[主动助理 §7.1](../../proactive-assistant/spec.md) 的三种方式，改[统一权限规范 §5.9](../../slimming-and-unified-permissions/spec.md) 第 67 条和 [105-1 的 12-15 决定](batches/105.md#decisions-1215) ①）**（一骏：「我想要对用户最少打扰，只保证不出权限问题」「我觉得就是应该always allow，deny 或者每次都问」；②③ 在提问里分别答「能选」「合成一张」）。① 每一类操作有默认答案，不设也能用；改一整类只改默认，单项设过的以单项为准。默认：读取、能撤回的改动、沙箱里的命令和可读写文件夹始终允许；第一次用新的文件夹、账号、网站、应用或外部工具，以及对外发送、找不回的删除，每次都问；密钥和越界路径不允许，不能改。原来的「只读协助／改动前确认／授权内自动执行」和「工作权限」弹窗去掉，代价是没有只在一项工作里有效的设置。② 对外发送和找不回的删除也能选「始终允许」，默认仍每次都问；要放宽 `S-agent-undo`、`S-irreversible-callers`，随实现一起改。没有人在场的工作流不变，仍不能自己发送或删除；「自动」任务派出去的活见 ⑤。③ 同类的删除或发送合成一张卡，逐项列清，能去掉其中几项；不同类的各自一张。④ 底层把一条授权写成五项：谁、做什么、对哪个对象、管多久、答案。没补好撤回的操作继续问，不提前放行。⑤ 「自动」任务派出去的活，推送和开 PR 在设任务时一次授权（一骏同日看过做法后答「一次授权」）：授权卡写明会推到哪个仓库、会不会开 PR，选「始终允许」后到点不再问；到点碰到没授权的事不停下等，跳过这一步、做完其余的，结果里写明哪一步没做、怎么授权；找不回的删除不包含在内。落法（一骏同日看过清单后答「就这样定」）：授权落在 `git.prepare-remote-operation` 的推送、`github.pull.create` 和这一个仓库上，平时在 Coding 里用这两个操作推同一仓库也不再问；命令行直接跑 `git push` 仍按 `S-22` 每次问；强制推送、合并 PR、删除远端内容不包含在内，照旧问。不分是不是主分支：能推就不问，能不能推由远端的分支权限管（一骏：「这个看分支权限，能推就不用问，如果分支权限设置了，那本身也推不上去」）；被远端拒绝就在结果里写明。安全条款的改动见 [S-push-standing](../../../docs/system/security-invariants/S-push-standing.md)。 ⑥ 助理也照这条来：在可读写文件夹里改文件不再逐笔问，本人开着的检查直接跑，替换 12-23 的「助理写文件逐笔批准、检查每次先问」（一骏 12-31 看过「7 次变 0 次、不再逐个过目」后答「两处都修」）；说明文件（`AGENTS.md` 等）仍先问，检查照样能拦，回答下面能看到改了什么。插件交给助理的活不在内：本人到那段对话里发话开始新一轮之前仍逐笔问（实现时按 `S-agent-works` 保留）。条款见 [S-assistant-round-folder](../../../docs/system/security-invariants/S-assistant-round-folder.md)。 | 分六步：[规则表](../../../horizontal/permissions/src/permission-rules.ts)（答案不变）→ 收回散在外面的判断 → 补撤回和「最近删除」→ 改确认卡 → 去掉「工作权限」→ 统一授权清单；⑤ 在六步之后做：推送和开 PR 按仓库存答案，设任务时一张卡问清，到点不等人 |
| <a id="decision-144"></a>144 · 12-30 | **插件或平台拒绝时，内置 AI 读到和人一样的那句话（补[决定 97](#decision-97) ①）**（一骏看过失败处理审查后，对「内置 AI 改为读到和人一样的拒绝说明吗」答「改成一样」）。① 内置 AI 收到错误码、类别，加上人和 MCP 客户端读的同一句词典话；从 `127-2` 起它只收到前两样，不知道错在哪。② 只有类别通用句的拒绝不加那句，AI 已经有类别，「请稍后重试」只会让它重复。③ 开发者看的 message 仍不给 AI；插件借用平台句子照旧不生效。代价：插件句子里带的标题等内容会进模型上下文，和外部 MCP 客户端今天看到的一样。 | [代码质量与防腐规范 §9](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-ui-text-ownership-decision-97)、[agent-host 说明](../../../horizontal/agent-host/README.md) |
| <a id="decision-145"></a>145 · 12-30 | **夜里归纳直接对所有卡片做，不先试用；没有合适的卡就直接新建（改[决定 75](#decision-75) 的「新建卡由用户建或 AI 建议、用户点头」）；归纳出来的规律直接生效**（一骏：「第七问按建议」「dreaming不应该是总结然后分发到卡里或者新建卡吗？为什么要分段？」「我说了要这个功能，和分批打开有什么关系」）。① 夜里做的就是：从你几次说过的话里总结，放进合适的卡；哪张都不合适就新建一张。新建的卡写在「整理记录」里，能撤。对话里当场记的照旧：新建卡仍先问你。② 归纳的规律没有你的原话也直接生效，靠至少 3 条依据、「AI 归纳」标签和一键忘掉兜住；从你改名里学到的仍先问你。③ 「先开两张卡试两周、过了达标线再全开」是方案自己加的，删掉，第 8 问作废。合入前照样用题库比过：归纳了反而更差就先改好。④ 第三段不再拆成五个 PR，一条分支做完，一个 PR。 | [`116-4`](batches/116.md#batch-116-item-4)、[方案 §7](../../memory-redesign/step-116-4.md#stage-3) |
| <a id="decision-146"></a>146 · 12-30 | **历史决定体验复盘 14 项逐条拍板（8 项调整 + 6 项确认维持现状）与历史流程决定归档**（一骏基于现行功能与日常使用流畅度逐项弹窗裁定）：① Git 页本人亲手点推送、评论、建 PR 直接发（仅合并 PR 与强推等高危留确认），AI／后台发起仍逐次审批，并补支持 GitHub Enterprise（改[决定 116](#decision-116) ④⑦、[决定 126](#decision-126) ③）；② 工作流默认保守不变，允许本人为单条工作流的固定目标一次性授权自动外发（改步或改目标即作废），删除类允许按「可撤销／回收站，或执行前停下确认」受控纳入（改[决定 112](#decision-112) ②⑥、[决定 119](#decision-119)）；③ AI 回复语言默认跟随用户当前输入语言，无自然语言输入时回落界面语言（改[决定 67](#decision-67) ③、[决定 74](#decision-74) ②⑤）；④ 待办快速录入常见中英日明确日期时间在本地 0 毫秒即时识别，归为结构化格式解析而非禁用词表，复杂口语停顿后再交模型补认（改[决定 90](#decision-90) ①④）；⑤ 助理与 Coding 统一支持「双击 `Esc`」与「`⌘.`/`Ctrl+.`」停止 AI（改[决定 2](#decision-2)）；⑥ 插件读取「本人正在做什么」12 项上下文并入[决定 127](#decision-127)，须在 Manifest 声明并由外装插件在安装时一次同意（改[决定 109](#decision-109) ②、[决定 127](#decision-127) ④）；⑦ 插件停用或从项目移除保留权限，从电脑彻底卸载清空该插件权限（改[决定 70](#decision-70) ⑤）；⑧ `Jelly` 专注纯日历日程、随手记统一归灵光，`Issues`／`Risk` 退到插件市场二线分组降噪（改[决定 68](#decision-68) ①）；⑨ 确认 6 项维持现状（其中「修改已装插件」一条同日晚已由[决定 150](#decision-150) 改）；⑩ 归档 10 条过期流程排期决定。本轮只落文档，代码与对应 `S-*` 安全条款在后续各自小 PR 中同步落地并在动条款前展示新旧条文请本人确认。[详情](#decision-146-detail) | [`AGENTS.md`](../../../AGENTS.md)、[代码质量与防腐规范](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md)、[`PRODUCT.md`](../../../PRODUCT.md)、[决定归档](decisions-archive.md) |
| <a id="decision-147"></a>147 · 12-30 | **空项目从输入框开始；配置空间不再是专用对话**（一骏逐页看体验时对项目空首页说「现在太丑陋了」，在对比页选了「C＋模板」；对「为什么整理要走单独的发送」答「让常规会话带上对应的工具包就好了」，范围选「连新建项目一起改」）。① 项目首页什么都没有、也没说过话时，底栏的输入框站到页面中间，项目名在它上方，下面一行是带入资料和预设模板的名字；没有实心按钮、分割线和小标题。说出第一句后输入框回到底栏。分屏、窄窗、对话开着时输入框留在底栏。② 空项目里说的第一句带上方法「配置空间」；助理拟出的配置在这段对话末尾成一张卡，逐项可勾，本人点了才采用，采用即放行第一件事（弹窗选「助理面板里直接配」）。③ 取消专用的整理对话、`assistant-arrange` 角色和 `agent_session` 标记：整理工具是助理每段普通对话都带的，整理哪个空间由主机按对话判断，别的调用方用不了。新建项目页的那段对话是个人空间的普通对话，建完项目后留在个人空间（弹窗选「留在个人空间」）。④ 它因此和个人空间别的对话一样，有个人空间的工具、记忆和默认文件夹，但拿不到为新项目带入的文件夹；`S-assistant-round-folder` 的文字照此改（一骏答「可以，改约定文字」）。⑤ 从项目列表进空项目的承接这次一起做（弹窗选「这次一起做」）。 | [118](batches/118.md)、[DESIGN.md「Workbench frame」](../../../docs/design/DESIGN.md#workbench-frame)、[S-assistant-round-folder](../../../docs/system/security-invariants/S-assistant-round-folder.md) |
| <a id="decision-148"></a>148 · 12-30 | **`115-5` 这次不做命令行，只做分叉、旁问和导出（改[决定 43](#decision-43) ③ 与[决定 76](#decision-76) 里「插件声明命令、终端里让 Coding 开工」的排期，做法本身不删）**（一骏看到命令行要定的三件事时三题都答「没懂什么场景」；讲清场景、说明「自动」页已能到点派活后，答「先不做」）：① 插件在 Manifest 声明命令行子命令、`molis-work coding run`、终端与脚本里怎么批准，都移到待办 [`BL-plugin-command-line`](../../backlog/BL-plugin-command-line.md)，有真实需要再做，不挡任何一步；`115-15` 验收时不走命令行。② 记忆申报（`116-3`）和共用 `/` 命令已随别的批次做完，`115-5` 只核对。③ 旁问沿用 `62-4A` 的 `agent.conversation.ask`，改用这段对话的模型，并能读它的项目文件（改情境总纲 §8.5 的「不带工具」）；不复用主对话缓存（改 `84-A` ④），过长的对话由模型按需翻看。一骏看过这两处后回「开始写后端」。④ 分叉、导出的范围照旧，三样都只做页面入口，方案见[方案文档](https://claude.ai/artifact/AkiFkhHUQ9d2NpounRxdaN)。 | [`115-5`](batches/115.md#batch-115-item-5)、[`84-A`](batches/84.md#batch-84-item-1)、[待办](../../backlog/BL-plugin-command-line.md) |
| <a id="decision-149"></a>149 · 12-30 | **夜里总结出来的都直接加，加了在对话里告诉你；夜里可以自己新建卡片（改[决定 145](#decision-145) ②，也改[决定 103](#decision-103) 里改名习惯先问再记的那一条）**（一骏：「我觉得限制太多了，总结出来的理论上都可以加，只要让用户知道加了就好了」「因为用户可以去记忆里管理的，所以不用这么多限制」「能建」）。① 归纳规律不再要求至少 3 条依据、来自 2 件以上的事，两条以上就行；有期限的、只用于某类东西的也能当依据，规律里写明就好。值不值得总结由模型判断。② 从你改名里学到的不再先问，直接记下，两个以上改成同一种样子就算。③ 夜里新增的，在你下一次对话的第一条回答下面说一声，收着的一行，点开能撤销、能在所有空间使用，只说一次；「整理记录」照旧。④ 留下的只有这些：标明是 AI 总结的；依据停用或忘掉，规律跟着；你关了「自动记忆」就不加；读起来像给 AI 下指令的不加。⑤ `S-memory-own-words`、`S-memory-spaces` 照这个写。 | [`116-4`](batches/116.md#batch-116-item-4)、[方案 §7](../../memory-redesign/step-116-4.md#stage-3) |
| <a id="decision-150"></a>150 · 12-30 | **改自己做的插件，一直是同一个，不再做成新的一份；几台电脑之间同步数据的插件例外（改[决定 71](#decision-71) ④、[决定 146](#decision-146) ⑨ 里「修改已装插件」一条、[决定 70](#decision-70) ④ 的「插件升级 = 新插件」，收窄[总规范 §5.9 第 105 条](../../slimming-and-unified-permissions/spec.md)的「改得不兼容就必须发成新插件」）**（一骏看过 [`114-4`](batches/114.md#batch-114-item-4) 的细化方案和两种做法的对照后答「按推荐定」「同步数据的插件例外」）：① 从装着的插件点「改一改」，编号、数据、权限、账号和各处引用都是原来那一个；旧数据接不上、草稿删了，也是。草稿删了就照装着的包重写源码。② 数据的样子要变时，旧表一个字不改，旁边建新表，每条旧的只抄一次、抄过就登记；算不出来的记成「没写」，不丢下整条。③ 换之前，在每个空间的数据副本上试一遍；有没抄过来的、起不来的、重启以后条数会变的，就不能换。一个项目没过，所有项目都先不换；起不来不自动换回，本人随时能换回原来那版。④ 例外：声明了几台电脑之间同步数据的插件，只能往上加，不能这样改样子；要大改就另做一个新的，旧的能导出。2026-12-04 那条「同一身份下只许加内容，改得不兼容就必须发成新插件」（[总规范 §5.9 第 105 条](../../slimming-and-unified-permissions/spec.md)）只管这一类。⑤ 别处发来的插件不变：同一个编号的新内容照现行规则替换，用新编号升级的走 `supersedes`；想新旧一起用，就另做一个新的，不带旧数据。⑥ 副本里 AI 看不到内容，只知道条数、第几条和错在哪一种，要给它看由本人按；换上不再走「试用」；收回过的权限仍然关着。代价：新旧不能同时开；有一个项目没抄全会拖住别的；换上以后某个项目才出错，只能一起换回，或等修好。 | [`114-4` 方案](../../plugin-builder-upgrade/design-114-4.md)、[114](batches/114.md)、[整体设计](../../../docs/design/whole-product/README.md#studio-114-4) |
| <a id="decision-151"></a>151 · 12-30 | **新对话自己进它所属的已有事项（补[决定 142](#decision-142) ③）**（122-4 量出助理读到了那件事项、写完却忘了归；一骏看过图和例子后说「照这样做」）：① 给对话起名字的那次调用同时看到本项目没办完的事项名字，答属于哪一件或「都不是」，不多花一次调用。② 平台直接放进去，在对话里那句话下面写「已放进事项『某某』」，旁边能撤销；撤销后助理不再放回去。③ 只放进已有的，绝不自动新建；拿不准、只是沾边的不放，对话照旧自己留在「暂停中」，归错比不归更糟。④ 无痕对话、个人空间里的对话不参与，事项名字也不给；设为不给 AI 看的事项不给。⑤ 后来才看出属于哪一件的，仍由助理归。 | [主线 §4.2](../../work-mainline/spec.md)、[合同 §2](../../work-mainline/contract-design.md)、[S-49](../../../docs/system/security-invariants/S-49.md)、[助理](../../../docs/horizontal/assistant.md) |
| <a id="decision-152"></a>152 · 12-31 | **「工作方式」卡上的记忆每轮自动带上，不等 AI 自己翻；哪张卡这样由你定（改[决定 113](#decision-113) 里每轮只带卡片目录的那一条，和[决定 76](#decision-76) 里常驻要先待确认的那一条，只限打开了这个开关的卡）**（一骏：「自动带上」「这个卡万一用户删了呢？这里不会要写死代码吧？」）。① 每张卡多一个开关「每次都参考」。只有平台自带的「工作方式」一开始就开着，别的都关着；任何一张都能开、能关，AI 开不了。② 代码里只认开关，不认是哪张卡：卡删了就不再带，上面的记忆照旧能翻到。③ 带的是这张卡上你和 AI 记的全部，AI 自动记的也不用先点头；关给谁的卡，谁就拿不到；只用于某类东西的，用得上时才带；互相矛盾还没定下来的、要先查再用的，留给 AI 自己翻，它看得到那张卡没带全。放不下时先带你标了「每次都参考」的，再带这段对话翻过的，最后是卡上的。④ 起因是 116-4 的对比：相关记忆已经记下的约 33 遍里，翻开看的 23 遍答对 16 遍，没翻的 10 遍全错。 | [116](batches/116.md)、[116-4 方案 §5.3](../../memory-redesign/step-116-4.md) |
| <a id="decision-153"></a>153 · 12-31 | **交代过的事，等的东西到了就接着办；说别的话不撤等待；变化都走统一的消息机制（落实 [`120-4`](batches/120.md#batch-120-4-plan)，改[决定 84](#decision-84) R-18 里「`120-4` 直接用 `117-5` 的共享门控」那一条）**（一骏看过方案和四条安全条款的新旧文字，答「都按建议定」「都按新文字改」）。① 等待里你说别的，等待留着；你改了或取消了那件事才撤，由 AI 用明确的动作撤，不靠猜词。归档和停止先撤掉全部等待。② 等的可以是文件、别的插件的动作或交付结果、目标、外部消息；重启后接着等，权限重新核对，范围不比当初那一轮宽。③ 别的电脑同步过来的改动也算到了；工作流仍只认本机的。④ 暂停「主动帮手」不停交代过的事，也不占它每天的次数和建议数；「全部暂停」停下等东西的，交出去的活照样回来、照样接着办。⑤ 变化一律走平台统一的消息机制，CI 状态也算。外部先接五组：GitHub、Gmail 与 Outlook、Google 日历、Slack、飞书（含 Lark），别的先不接。⑥ 等待不设 30 天期限。 | [120](batches/120.md#batch-120-4-plan)、[117](batches/117.md) |
| <a id="decision-154"></a>154 · 12-31 | **AI 收工前，平台把没落实的列给它一次，由它判断；不一直退回到通过（定 [`115-7`](batches/115.md#batch-115-item-7)，改原定义里的「自动修到测试全绿」和 Coding 自己的 `coding.verify_goal`）**（一骏看过[方案](https://claude.ai/artifact/UVbksUNdGMxTWVAVWjp3ze)和审阅后答「按推荐开工」）：① 列三样：你设的检查没过、没跑成或过期；改完以后什么都没跑；跑过的命令最近一次没成功。平台只报事实，认不出哪条命令是测试，也不靠关键词猜。② 同一条只说一次，修了还是没过就照实写进结果，由你决定要不要接着修。③ 从你上一句话算起，自己接着做的几轮和同一个文件夹里的子任务算在一起；在等你、等别人时不说，你拒绝过的命令不再催。④ 所有 AI 走同一段，插件不用声明，权限和安全条款不变。⑤ 每一步的真实记录和验收都在对话里的步骤记录标签页，去掉「步骤回报与验收」窗口（2027-01-01 用户看过样稿后改：「就按这版做」「去掉那个窗口，改在步骤记录标签页里验收」，原来定的是补进那个窗口）；每一步、每个子任务、每一轮三处认可照旧分开。 | [115-7 定稿与范围](batches/115.md#batch-115-7-scope) |
| <a id="decision-155"></a>155 · 12-31 | **插件的操作默认向助理开放；只给本人用才是要写明的例外**（一骏：「默认应该是开放的」）。① 插件清单里的操作没写 `audiences`，就是本人和助理都能用；要等本人拍板的操作（`requires_trusted_decision`）仍只归本人。② 开放不等于不问：助理用不用得了、先不先问，照旧由操作的 `effect` 和本人的「始终允许／每次都问／不允许」（[决定 143](#decision-143)）决定。③ 创作台做插件时按这条做，页面上能做的都放在操作后面；有操作没给助理用，或页面背后一个能用的操作都没有，构建会提醒。④ 工作流和外部工具（MCP）仍按清单写明的来。别的插件沿用原有规则：向助理开放的操作，它们也能请求调用（删除、外发的和写了 `plugin: false` 的除外），同样要过本人的授权。起因：[`114-3b`](batches/114.md#batch-114-item-3) 首次评测八题里有四题，插件做好了，助理却用不了它的主要功能。 | [插件开发手册](../../../skills/molis-plugin-dev/authoring.md)、[术语表](../../../docs/system/GLOSSARY.md)、[114](batches/114.md) |
| <a id="decision-157"></a>157 · 12-31 | **第一次打开先互相认识：给助理取名，之后各处都叫这个名字（改[决定 76](#decision-76) 的引导「保持 7 步」；改助理规格 `PWA-96`、`PWA-97`）**（一骏：「我还是希望先让助理认识比较好，比如可以给助理取名，之后就不叫助理了，就叫这个名字」「我希望有一个仪式感的页面，有一定的动画效果，符合我们整体气质」；看过七幕原型后答「很棒，基于这个出个方案吧」，看过方案后答「都按推荐，开工」）。① 指本人这位助理的句子一次全换成它的名字；泛指「AI 助理」和「内置助理」的不换；没起名时仍叫「助理」。② 没接模型时，自我介绍先原样记成一条，接上后再拆，拆完在对话里说一声、能撤销。③ 别人看到的仍是「某某的助理」。④ 引导从 7 步变成 8 步；称呼和自我介绍直接记住，不再列成候选等确认，能改能忘；不做每日、每周更新；[设计规范的动效一节](../../../docs/design/DESIGN.md#motion)给这一段留特例。⑤ 文字检查加一条：指本人这位助理的新句子必须留名字的位置（`{assistant}`）。⑥ 名字、样子、说话的样子和称呼存成一份固定格式的设置，不进记忆，自动记忆也不另记一份；只有本人能改，助理只在本人当面说时用专门的工具（`assistant.names.change`）替着改，在它的问题卡片上点选名字也算本人说的（一骏 2027-01-01：「点选算数」）；每一轮都把当时的内容动态放进给它的 Prompt（一骏：「助理信息也要作为标准化存储的，用工具来改，而不是靠记忆」「这些信息应该是要动态注入到Prompt里去」）。 | [`117-6`](batches/117.md#batch-117-item-6)、[七幕原型](../../../docs/design/whole-product/README.md#know-117)、[助理规格](../../proactive-assistant/spec.md) |
| <a id="decision-156"></a>156 · 01-01 | **在问题卡片里自己写的回答，和在输入框里说的一样学进记忆**（一骏：「要学」）。① 算的是本人写的字：文字题的回答，和选项旁边自己填的那一句。点选的选项、日期、数字、选中的对象不算，那是提问的一方写的。② 问题本身不给负责记的模型看，回答要自己说得通才会记下。③ 记下了照样在对话里说一声，能撤；无痕、密钥、忘掉这些规矩和输入框里的话一样。④ 助理的卡片和插件的卡片都算；插件的要由它的页面说明这是本人写的，平台核对过才算，插件代码自己替人回答的不算。子任务问的，和在助理页面上替插件的对话回答的，先不算。安全条款不用改。 |
| <a id="decision-158"></a>158 · 01-01 | **谁记下的都能用；「别记错了」不算「别记」；公开题 LoCoMo 开始商用前可以用**（公开题一项已由[决定 164](#decision-164) 撤掉）（一骏对前两处答「都可以」；对第三处说「LoCoMo可以使用，我们现在还没有商用」）。① 记忆能不能用，只看适用范围、种类、卡片和「谁能用」，不看当初是哪个 AI 记的：助理在项目里记下的，Coding、别的插件、本人连接的外部工具和起名也能用，反过来一样。本人关给谁的，谁就拿不到；个人的记忆，外部工具仍要本人自己打开。代价是这些内容会发给它们各自用的模型服务。归给某个插件的记忆仍只给它自己。② 「别记错了」「别记混了」这类要求记准的，和英文的「I don't remember where…」，不再让那一轮什么都不学；「别记」「不要记这个」「不要记成……」照旧不记。③ LoCoMo（CC BY-NC 4.0）只许非商用，开始商用前撤掉，见 `BL-locomo-non-commercial`。 | [`116-5`](batches/116.md#batch-116-item-5)、[`S-memory-spaces`](../../../docs/system/security-invariants/S-memory-spaces.md) |
| <a id="decision-159"></a>159 · 01-01 | **AI 改完代码，先由另一个 AI 审一遍再交给本人；找到的先让它自己改一次；深度评审合成一种（定 [`115-8`](batches/115.md#batch-115-item-8)，改[决定 79](#decision-79) `AEG-08` 的做法）**（一骏看过[方案](https://claude.ai/artifact/6K5WXqY8hXJK1cNjJMcw1f)和样稿后答「都按推荐做，三件事和样稿就此定下」）：① 默认每件活都审，没改文件不审，结果里有开关；第 1 步量出多花的时间和用量后，再看默认要不要调。② 找到的先告诉做的 AI，它改一次、再核对一次，剩下的才给本人看；不同意就写明原因，不一直改下去。③ 原来的多路、专科、安全、对抗四种合成「再仔细查」：本人选几个角度，一个角度一个子任务，最后由一个逐条反驳。最重的对抗验证不做，安全问题不另生成补丁文件。④ 评审的 AI 单独看，不给它做的人的思路，能跑检查命令，要本人批准的不跑；不用共享前缀的只读分支，因为那样跑不了命令。⑤ 平台能力，插件写一行声明就有。 | [115-8 定稿与范围](batches/115.md#batch-115-8-scope) |
| <a id="decision-160"></a>160 · 01-01 | **创作台里，成员的技术问题由创作助理自己拿主意，不来问本人**（一骏在「让助理定／都来问我」里答「让助理定」）。① 成员提问分两种：问信息的先由创作助理回答，可以用自己的话；指明问本人的仍只有本人能答。② 助理的回答记成助理答的，不算本人说的，也不能当作批准。③ 只有答案会改变本人得到什么、怎么用时才去问本人；助理定了什么，在本人会注意到的地方最后说明。④ 只给创作台放开，别的插件的助理仍只能引用原文回答。⑤ 草稿还没有需求清单时，创作助理在自己接着做的轮次里也能存第一份；已有的清单仍只能在本人发消息开始的那一轮里改（一骏：「可以，就这样改」）。⑥ 已有的清单里写了插件没有的操作名时，创作助理可以在任何一轮只把名字改对，要求的内容、标准、检查方式和顺序一个字都不能动。⑦ 同一条要求自本人上次发消息或作答以来有 3 次检查没通过，小队就停下来交给本人，说清卡在哪；它仍算未完成，本人再发消息或作答后重新计数。在这里验证不了、要本人看的不算没通过。⑧ QA 可以用鼠标拖动（划一段文字、移动控件），拖动和滚动都能作为通过的依据（⑥～⑧，一骏：「一起改」）。[`114-3`](batches/114.md#batch-114-item-3) 重跑八题时，「合租水电费分摊」就是因为助理连答十来次都被拒，停在那里没人接着做。 | [S-agent-handout](../../../docs/system/security-invariants/S-agent-handout.md)、[S-studio-sandbox-contained](../../../docs/system/security-invariants/S-studio-sandbox-contained.md)、[S-studio-qa-browser](../../../docs/system/security-invariants/S-studio-qa-browser.md)、[114](batches/114.md) |
| <a id="decision-161"></a>161 · 01-01 | **项目开着时有变化就去看；点过的建议跟到底；没打开的项目照旧不看（改[决定 141](#decision-141) ① 的「隔 4 小时以上又有变化再看一遍」，② 的建议多一种答复；落实 [`117-7`](batches/117.md#batch-117-item-7)）**（一骏看过方案后说「按推荐，开工」）。① 当天第一次打开项目照旧看一遍；之后项目开着时，变化停下 10 分钟，先做一次很短的判断，值得才完整看一遍，两遍至少隔 1 小时。不再限一天两遍。当天说满本人设的件数就不再看，用量上限、暂停、项目排除和安静时段照旧；只由助理自己改出来的变化不算。② 没打开的项目不看、不唤醒，也不定时巡查；跨项目的事由个人空间那一遍顾到，只读勾选项目的概况。③ 点「暂不需要」以后，原处那行字旁边除了撤销多一个「明天再说」；卡片仍是三个按钮。到了那天先重读依据，还成立才再出现。④ 点过「开始处理」的建议，后来办完、在等还是停了，从那段对话读出来，下一遍和本人的日报、周报都用得到；没点的不算成果。别的插件设的节奏读不到（[决定 137](#decision-137) ⑧）。⑤ `64-1` 原文里有四样这次不做：从真人讨论里听出没明说的诉求（要先定助理能不能读别人说的话，另立一项先问本人）、跨来源搜索的专门规划、「前门」选技能、点依据直接跳到那一句。代价：整天开着的项目看得比原来多，每看一遍都用本人的模型。 | [方案](https://claude.ai/artifact/Kyjj3pL9v7nFdS5vwQVfU9)、[117-7 范围](batches/117.md#batch-117-7-scope) |
| <a id="decision-162"></a>162 · 01-02 | **把助理拼好的卡存成单独一页，改和智能 UI 一起做；「参考它做一个」不做；`114-4` 只剩导出和自己做的插件装回（改[决定 71](#decision-71) 并进 `114-4` 的 `68-4` 和那时定的「参考旧实现」，以及 `114-4` 方案的 ⑥、⑦）**（一骏问清「操作面」是什么、和智能 UI 与项目首页的关系后说「操作面和智能 UI 批次一起做吧，这里不做了，调整批次顺序，其他按你计划推进」；此前说「参考做一个感觉没必要」）：① 操作面就是助理在对话里拼的那张卡，「添加到首页」已由 [`121-3`](batches/121.md#batch-121-item-3) 做好。剩下的存成单独一页、交给简报或创作台、导出成一个文件给别人用，归 [`121-4A`](batches/121.md#batch-121-item-4a)，由 `121-5` 验收；生成的插件带呈现声明归 `121-4`。`114-5a` 的分享和 `114-8` 的验收不再含它，否则 `114-8` 要等 `121-4A`，而 `121-4` 又在等 `114-8`。② 别人做的、应用自带的插件不提供「参考它做一个」。样例里的「让 AI 改」不受影响，改完算哪一个仍在 `114-5` 开工前请本人定（同日[决定 165](#decision-165) 已定：点开样例得到的就是本人自己的一份）。按当天说给一骏的计划：③ 官方插件的文件坏了，照现在的提示重装应用，不另做修复；从文件装的照旧重新选那个文件。④ 导出对官方插件和自己做的插件一样。顺序：`114-4` → `114-5`、`114-6` → `114-7` → `114-8` → `121-4` → `121-4A` → `121-5`。代价：在 `121-4A` 之前，卡只能留在对话里和首页上。 | [114](batches/114.md)、[121](batches/121.md)、[`114-4` 方案](../../plugin-builder-upgrade/design-114-4.md)、[智能呈现 §8.3](../../intelligent-surfaces/spec.md#shared-intelligent-ui) |
| <a id="decision-164"></a>164 · 01-02 | **插件里凡是用到 AI 的地方，本人说的话都由平台学进记忆；反复改 AI 写的排版也学成习惯；撤掉 LoCoMo 题库（补[决定 103](#decision-103) ③、[决定 149](#decision-149)，改[决定 158](#decision-158) 的公开题一项）**（一骏逐条回复 116-5 留下的几件事：自动学习只看助理和 Coding 的对话，答「要扩，而且一旦插件使用AI能力，就需要接入」；改排版还不会学，答「要做」；LoCoMo 开始商用前要撤，答「这次做完撤掉」；问能不能给安全条款补两句，答「可以加」）：① **插件的 AI 对话**：一轮说完由平台学，夜里再看整段对话，和助理一样；插件不用声明也不用写代码，原来 Coding 自己提交学习的那一套删掉。② **单次的 AI 功能**（让 AI 起草问卷、按一句话定时间）：插件在 Manifest 里给每条直接调用的指令写明 `person_words`，写「有」的每次调用都要指出哪几句是本人写的，没写明的包过不了检查。平台只认本人在插件页面里刚按了、刚打了字才发出的那次请求，而且是里面原样的整句；页面自己发的、AI、外部工具、定时和别的插件传来的不算，插件自己说是也不算。话只留到学完，或留到等本人点头的那条建议有了结果。这种记忆没有自己的对话，在本人下一次对话的第一条回答下面说一声，能撤。③ **改排版**：AI 写的那些行，本人改了分段、列表、标点、加粗这类写法而字一个没变，就记下改动前后的那几段；两样以上的东西改法相同，夜里归纳成一条，标明是 AI 总结的，下次对话说一声，能撤。改了字、数字、日期、符号的不记，代码里的改动不记。只留得清是 AI 写的行：AI 新建的整份（按材料生成的文稿也算，附在后面的材料原文不算），或插件说得清改动前后的那次修改；同一份里本人自己写的不留，AI 只在本人的段落里改了几个字的也不算 AI 写的。这些行要留着才能比，存在这台电脑上，最多 90 天，夜里只有改动的那几段发给模型；无痕里写的、本人不让 AI 看的不留，关掉开关或清空记忆就清掉，没有模型也照样到期清。用现有的「从使用习惯中学习」开关。④ **LoCoMo**：题目、界面文字和许可说明都撤掉，成绩留在方案里；仓库的历史版本里仍有那 12 道题。代价：①② 每次多问一次模型，几个字的不问；③ 每晚每个项目最多多问一次；4 万字以上的长文不比；本人刚改完不到 20 秒、AI 又接着写了同一份的，那次改法不记；AI 改了已有的内容、插件又说不清改了哪几行的，不算 AI 写的。没做：平台替本人填好的卡片里改过的字、插件后台自己写的内容，分不清是谁写的，不学；收件箱里写给 AI 的成文要求要经另一个插件转手，也不学；在编辑器里点头收下的 AI 改写，存的时候算本人的，也就会当成本人的改法。 | [116](batches/116.md)、[116-5 验收](../../memory-redesign/spec.md)、[插件开发手册](../../../docs/platform/PLUGIN-DEVELOPMENT.md#person-words)、[S-memory-own-words](../../../docs/system/security-invariants/S-memory-own-words.md) |
| <a id="decision-165"></a>165 · 01-02 | **点开样例，得到的就是本人自己的一份；压缩包的安全检查改由 `73-B` 做（答了[决定 150](#decision-150)、[决定 162](#decision-162) 留下的「样例改完算哪一个」，改[决定 114](#decision-114) ① 里 `archive-safety.ts` 的归属）**（一骏问清样例是什么、和随应用自带的插件差在哪，看过按最新代码重核的 [`114-5`](batches/114.md#batch-114-5-plan) 方案后说「按推荐改」）：① 应用里只放样例的源码。点开一个样例，就用它建一份本人的草稿，插件编号是新的，不用连模型。装上以后它就是本人做的插件：「改一改」一直是同一个，数据留在原处，先在副本上试、换回、导出都照决定 150。代价：以后应用里修了样例的错，已经装上的那份不跟着更新。没选的两种：随应用自带、改的时候另起一个新插件，要另做一套搬数据，首页卡片和工作流还指着旧的那个；随应用自带、原地改成本人的，`S-75` 不许自带插件的编号运行别的内容，得放宽安全条款。② 插件包是一个 JSON 文件，路径和大小已有检查，`114-5a` 用不到压缩包检查；`archive-safety.ts` 由真正要读压缩包的 `73-B` 自己做。③ 分享仍只做导出成文件和导入预览，补上现在缺的：自己做的插件能导出，并写明作者；保存的场景和单条工作流能导出；两个导入入口都认得这几种文件。收到的插件只能用，不能让 AI 改（决定 162 ② 已定不提供「参考它做一个」）。④ 两个样例换掉用不了的依赖：「反例与反驳清单」用灵光或 Pages，随手记已归灵光（[决定 146](#decision-146) ⑧）；「在等别人的跟进表」用插件自己的到期提醒，插件已不能替本人建定时任务（[决定 126](#decision-126) ⑩）。⑤ 顺序：分享插件 → 分享场景和工作流 → 样例入口和第一个样例「例会签到与缺席跟进」→ 其余 13 个，每个单独一个 PR。样例等 `114-4` 整批审查查出的问题修完再做，分享不用等。 | [114](batches/114.md#batch-114-5-plan)、[73](batches/73.md#batch-73-item-3)、[创作台升级 §3.3](../../plugin-builder-upgrade/spec.md) |
| <a id="decision-166"></a>166 · 01-02 | **`114-6` 缩成「助理摆一套时缺插件，去创作台补一个，再回来接着摆」；场景试跑不做（改[决定 71](#decision-71) 并进 `114-6` 的 `77-1`、`77-2`、`78-1`，和 2026-12-26 定的「场景的试跑仍照 `114-6` 只展示会做什么」）**（一骏问「114-4 对方案有些修改，后续批次应该有调整，你看 114-6 还需要做吗」，看过逐条对照、问清试跑是什么后说「试跑不做，按缩小的范围改路线书」）：① 原定的大半已经有了：助理拟摆法、预览、采用、撤销在 [`118-2`](batches/118.md#batch-118-item-2)，存成一套、换个空间再用在 [`118-4`](batches/118.md#batch-118-item-4)，步骤先后、传数据、等本人点头由工作流承担（[`124-3`](batches/124.md#batch-124-item-3)、[`124-8`](batches/124.md#batch-124-item-8)）。② 只做三处：摆法预览里缺什么的那一条，能点一下带着这次的需要进创作台；新插件装好后回到原来的对话，接着预览和采用；创作台发现现成的够用时直说，并带本人过去，不硬写一个插件。③ 不做：场景试跑；助理晚到的改动逐条挑；在创作台里另存一份场景草稿。往外发的步骤本来就每次等本人点头，采用一套和改工作流都能撤销。④ `114-7` 的 CGS 用现有的场景包和技能包做，不再等 `114-6`；Alchemist 不做整套试跑，它自己的小插件照常在创作台做。`114-8` 改验「助理拼一套，缺的去创作台补，回来用起来」。代价：真用之前看不到整套走完的样子和大概花费；工作流各步写进表格、待办的内容是真的写进去，要改得去那里改。 | [114](batches/114.md#batch-114-item-6)、[118](batches/118.md#batch-118-item-2)、[创作台升级 §3.2](../../plugin-builder-upgrade/spec.md) |
| <a id="decision-167"></a>167 · 01-02 | **创作台写代码前，先逐条走通每条要求怎么实现；要用的插件和平台能力装进测试空间**（一骏看完八题参考成绩后问「是不是缺需求澄清和操作说明……写代码前，出一个具体的方案，然后确保链路都是通顺的」，又提出要用的插件应装进测试空间模拟真实环境、计划要结合 Molis Work 的具体能力、直接补内部开发指南给小队用；看过[方案](https://claude.ai/artifact/6TST66yx5QdwoCxLGDpAwy)后说「按建议开工」）。① 需求清单里每条要求写明：在哪操作、用插件自己的哪个操作、用到平台和别的插件的什么、存在哪、要先有什么；分给几个人写时再写明哪些文件归谁，语言文件也算。② 平台核对两次，只查能确定的事实：存清单时看要用的能力在不在、测试空间里能不能验、做法和检查方式配不配得上；每次编译后看做出来的和清单对不对得上。做法好不好不由平台判断。③ 清单不另外给本人审，只在页面上标出哪几条要本人确认。④ 小队可以随时改做法，改了的那条重新检查，没过的次数不清零；要求、看到什么、怎么验和顺序仍只有本人发话才能改（改[决定 160](#decision-160) ⑥ 的「只能改操作名」）。⑤ 应用自带、个人空间没启用的插件，小队查得到，也能在测试空间里用；新插件离不开它时，安装前照旧先提示。⑥ 草稿要用的平台自己的能力，由测试空间里那个临时的平台来做，碰不到本人的空间；只有事项和文档这两类，它们的数据全在那个临时空间里，其余的（要账号、联网、读这台电脑或别的工具的会话等）仍然没有。⑦ 可有可无的插件，装了和没装都要测。⑧ 预览里去别的插件的某一条时，说出会打开的是哪一条，不在预览里画出那个插件的页面。⑨ 开发指南只有 `skills/molis-plugin-dev` 一份，内部开发和小队共用。⑩ QA 在页面上填字、选日期也能作为通过的依据，填进去的字本身不算（一骏：「一起改」）；以前只认点击、按键、拖动和滚动，「填日期就筛选」这类结果很难记成通过。 | [S-studio-sandbox-contained](../../../docs/system/security-invariants/S-studio-sandbox-contained.md)、[插件开发指南](../../../skills/molis-plugin-dev/SKILL.md)、[114](batches/114.md) |

---

---

## 决定详情

表格里放不下的条目在这里展开，锚点为 `<条目锚点>-detail`。

### <a id="decision-38-detail"></a>决定 38 · 11-12

> 对应总表：[决定 38](#decision-38)

事项线并入既有批次（用户看过可点的方向原型后定四项，[需求书](../../work-line/spec.md) §12）：

- ① 事项切换器从标题栏最前改到底部线的线头（改主线 §4.1、MLN-02；列表内容不变；**位置 2026-11-17 改到窗口左上角那一格，见[决定 53](#decision-53) ①**）；
- ② 后台任务分两种，和当前事项有关的是线上的节点，其余不硬归节点，线右端放全部后台任务的列表；输入后助理先即时回应，再判断放到哪个节点，平台提供安放的提示词与工具（取代主动助理 §12.8 的任务条方案 A，助理面板并进节点卡）；
- ③ 插件图标与标签合到顶部一条，底部整条给线（**底部的样子 2026-11-17 改为账户条、输入框、卡叠三块，见[决定 53](#decision-53) ②**；改第 07 批分区的底栏部分，`DESIGN.md` 的文字随实现改、改前给用户看）；
- ④ 第一片并进第 32 批作 32-3，后续片并进 36-2、37-2、53-2／53-3、57、63，不另起批次；否掉了「单独新开一批」「先只合需求书」。
- 附带：活卡、决定请求、验收卡三种形态从 53 提前到 32，主线服务包从 36 提前到 32 建（先不带存储），32-3 另等 15。

### <a id="decision-45-detail"></a>决定 45 · 11-14

> 对应总表：[决定 45](#decision-45)

发行拆成独立批（用户定）：

- 现在只有开发人员在用，**只为对外发行才要的事拆出 01～90，成为[发行批](release-batch.md#release-batch) REL-1～REL-5**，和服务端批一样开工时间由用户定、01～90 不等它。
- 移走的：26-1 签名公证与安装、26-2 正式 OAuth、26-3 原生组件预置与自检、26-4 本机日志与诊断包、26-5 的合同过渡 U5、26-6 副本演练 U6；57 的第二台 Mac 安装、C-5A 日志与诊断、安装版上的升级演练与记录合同兼容起点（M1 改为 REL-5）；71-2 的字体随包分发核对；45-2／52-3 官方包的正式发布者签名。
- 留下的：26 只留挡功能的 U4、26-7、26-8，另加 **26-9 发行配置收拢**（签名身份、公证、应用身份、随包运行时、账号与连接服务地址、发布者密钥收进一份分档配置，开发档等于今天的行为），以后发行只填值、走步骤，不改代码；57 改为开发版上的个人工作完整路径。
- 依赖改接：54 不再等原生组件预置；75 与 REL-3 谁先用到 BL-812 日志端口谁定；45-2 的 GitHub 连接开发阶段用测试应用；44 的「最晚」截止改为 M1（REL-5）之前，57 仍等 44 全部合入（不装 Goals 的走查要用）；56 第 3 项维持决定 29，在 57 开工前全部合入，不因拆出 M1 放松；REL-4 的 U5 等 26-7（`state_machines` 进 M1 前的同一份合同形状）；SRV-1、SRV-8 改等 REL-4／REL-5。
- 决定 18（M1 门槛）随 M1 去 REL-5。

### <a id="decision-46-detail"></a>决定 46 · 11-14

> 对应总表：[决定 46](#decision-46)

Memory P2 部分排批（11-14 拟定；**2026-11-18 用户确认**，落点按[决定 52](#decision-52) ④ 改为独立的 [63A 记忆 P2 批](batches/63a.md)，§15.9 ①③ 也已定，见决定 52）：

- 起因：用户 2026-11-14 要求对照 Anthropic《The components of agent memory》，看 Molis Work 与 Prologue 的记忆与召回能优化什么，重点是 Dreaming 回顾整理、保证记忆正确，并结合后续记忆批次更新批次方案。
- 新证据（[Memory spec §15.1](../../prologue-memory-strategy/spec.md) 逐条核过代码）：
  - 每日整理只看最近 60 条、每条前 200 字，条目没变就不重跑，新会话里的纠正触发不了；
  - 后台学习有词表门；
  - 助理准备的召回语境没进开轮召回；
  - 空常驻也发一次召回；
  - 会话原文检索已有却没接线，且点名会话会被上限静默跳过、跨流式片段搜不到（上游 #121 已改点名直读、片段合并与扫描覆盖，换包含它的包后生效）。
- 据此把决定 36 的「P2 不排批」改为部分排批，本会话拟定落点：
  - P2-01 进 64-8；
  - P2-02 的 Molis 一半、P2-03、P2-04（整理）与用户控制进 64-9；
  - 常驻层（P2-05）并进 64-5；
  - 记忆与会话检索清单进 62（第 1、3 项已由上游 [molis-prologue#121](https://github.com/molis-ai/molis-prologue/pull/121) 做掉，第 2 项撤回后的 Host 侧归 64-9，第 4 项视 P2-01 合同）；
  - 「空常驻不发召回」随包含 #121 的换包生效、不再改 Agent Host，31-2 在 P1 短合同里答整理变更的撤销窗口；
  - 63 建记忆样本，76 长期观察。
- P2-06 主题导览、语义召回、规模仍按触发条件。
- 要用户定的四项在 §15.9：① 90 天没用的自动条目改为降级还是维持停用；② 本条的排批；③ 常驻层是否小于主动助理 §5.7 的 50–80 行；④ 主题导览的主人。
- 换包、真实模型对照、真实 Home 操作仍逐项批。

### <a id="decision-48-detail"></a>决定 48 · 11-14

> 对应总表：[决定 48](#decision-48)

第 32 批改方向：线是事件登记的平台能力，任务在事件背后，结果回到助理（用户看过第 32 批的写法后说明并定八项，[事项线需求书](../../work-line/spec.md) §12、[主动助理](../../proactive-assistant/spec.md) §7.5.4）：

- ① 三个词——线头切换的叫事项，线上的一项叫事件，背后的执行叫任务；
- ② 助理交办里值得跟的（有产出物、说了要跟、和线上事件相关）才登记成事件，随口的只在面板；
- ③ 后台任务面板在输入框上方常驻（**样子 2026-11-17 改为信息栏里的「在办」清单，见[决定 53](#decision-53) ③**）；
- ④ 任务的结果回到派出它的助理，由它在原交办范围内自己推进，超范围、花钱、对外、改已认可内容先问，自动接续有次数与预算上限；
- ⑤ Character 和助理同一套，能直接对它说话，本批就做；
- ⑥ 只留面板：去掉线右端的后台任务按钮和右侧「后台任务」页（改决定 38 ② 与第 07 批的侧边分页；**入口位置 2026-11-16 由逐屏打磨改为收起时在线尾、对话框开着时在对话框头部，见[决定 52](#decision-52) ①；2026-11-17 再改为入口就是「在办」的图标，见[决定 53](#decision-53) ③**，右侧「后台任务」页仍不要）；
- ⑦ 授权修改 Prologue 代码，改动随第 32 批换一次包（补「后台派出办完叫醒父」「子任务要输入回到父」「重启后的接法」「一个会话同时一轮」，Molis 一侧接启动接续的回调、去掉两处轮询）；
- ⑧ 第 32 批仍是一批一个 PR。
- 附带：事件登记合同从事项线第二、三片提前到 32，53-2 改为多接几家登记方；直接对 Character 说话的入口早于 58、59；新增 WLN-37～40、PWA-155～159，原有验收一条不减。
- 同日再定四项：没有对话来源的任务回到所在范围的助理、只汇报不推进；事件登记在首页事项读取上扩并改名；登记由插件在 Manifest 声明，第一片五家（助理、Coding、待办、Feed、Inbox）都上线；定样按当前力度做。
- 否掉了：交办一律上线或一律不上线、面板放右侧或线右端、只汇报等用户说继续、Character 只作后台执行者、单开换包 PR、拆成两个 PR。

### <a id="decision-52-detail"></a>决定 52 · 11-18

> 对应总表：[决定 52](#decision-52)

未开工批次复查（用户要求对照 main `eaa6b47492` 与在途 PR #2101、#2103、#2110、#2118、#2120、#2123 复查 37～90 与服务端批，逐项定）：

- ① **逐屏打磨独立成批 [36A](batches/36a.md)，排在 37 前**（[#2103](https://github.com/molis-ai/molis-work/pull/2103) 的顶部「纸上的页签」、底栏第四版、对话框、Coding、设置页、动效与首页「项目的第一页」；**底栏已由第十三版取代，36A 的拆法也改了，见[决定 53](#decision-53)**）；37、52、53、57、69 以它为定样依据；#2103 §十第 7 项「单立还是并进体验升级方案」由此定为单立。后台任务入口按 #2103（收起时在线尾、对话框开着时在对话框头部，POLISH-21），改决定 48 ⑥ 的位置部分。
- ② #2120 合入后 40-2 只留按需帮助入口与权限、费用提示（VUX-54～57、59），56-2 缩为新入口的术语与硬编码复核、用 `scripts/audit-ui-copy.mjs` 验收并排在 36A 之后；各批写的「40 的文案规则」改指 #2120 的写法规范（`skills/molis-plugin-dev/text-and-appearance.md`「怎么写界面文案」与 `docs/system/GLOSSARY.md`）。
- ③ 首页是「项目的第一页」：已采用的生成页面是它的正文、Work Brief 写成的开头在上；不可用时退回默认第一页；删掉细栏「看基础首页」。切到某个事项时首页是否跟着换，在 36A 的首页定样里定（**2026-11-17 已定：跟着换，见[决定 53](#decision-53) ①**）。决定 19 不拆（见上）。
- ④ 确认决定 46，记忆 P2（原 64-8、64-9 与 64-5 的常驻层）拆成独立的 [63A](batches/63a.md)（排在 63 之后、64 之前：要用 63 的记忆样本，64-6 的历史搜索复用它的原文查询），前置加 44-5 与 BL-b42-followups ①；90 天没用的自动条目改为「退出自动召回、仍可显式查与按原文查」（Memory spec §15.9 ①）；常驻层不设硬上限，主动助理 §5.7 的 50～80 行改为可调整的参考值（§15.9 ③）；§15.9 ④ 主题导览的主人仍按触发条件。
- ⑤ 场景包采用服务（`horizontal/blueprints` 的采用、记录、续做、撤销）由 38 建，45 接签名包与三方升级；沙箱签名包的设置采用继续按 11-08 后置，38 里标「不可采用」。
- ⑥ 场景组装复用场景包，不另起「场景方案」格式；72 并入 [77](batches/77.md) 的第一个子分支，Alchemist 与 CGS 两条旅程只在 82 定样一次，73-2 改称场景包导入导出。
- ⑦ GitHub 评论处理与浏览器余项归 67，从 84-1 删去；PR 多代理评审、置信分、评论产线化与对抗验证（CQA-01～04、06、07、11）归 66。
- ⑧ 决定 13、14 见上。
- 同时按代码更正前提失效、范围已做与前置错写的各处（各批次文件「11-18 复查」一节）。
- 否掉了：打磨拆进各批、并进体验升级方案或放在路线书外；40-2 整项删除；生成页面挂成页签；场景组装保留独立的 72；评论处理归 84。
- 11 月 18 日复核后，一骏确认关闭四处已迁字段的旧格式写入，并将仓库内调用方迁到带所见版本的设置入口：助理每日预算（2026-12-10 一骏撤销该功能，改为只统计用量）、Shelf 设备偏好、工作记录期限和提醒线、Jelly 普通模型选择。暂停记录、登记工具和模型连接仍走原入口。

### <a id="decision-53-detail"></a>决定 53 · 11-17／11-18

> 对应总表：[决定 53](#decision-53)

- 底栏第十三版与 36A 的拆法（用户 2026-11-17 看过可点原型 `docs/design/screen-polish/helm.html` 后答「可以，定了」，随后对[逐屏打磨方案](../../archive/screen-polish/spec.md)第九节「四、定了的」20 条答「按建议走」；2026-11-18 定在途几项单独合入）：
- ① **事项切换器在窗口左上角「项目 › 事项」那一格**，点开向下展开，左边是项目、右边是事项；换了事项，页签、主区、侧边、对话、卡叠和件数整页都换（改决定 38 ①「切换器在底部线的线头」；列表内容仍照主线 §9 第 3 条，「不选事项」就是「项目主页」那一行；也回答了决定 52 ③ 留下的「切到某个事项时首页是否跟着换」：跟着换，项目主页是不选事项时的那一页）。
- ② **底部不再是一条线，是账户条、输入框、卡叠三块**：输入框固定在窗口正中、宽度按窗口档位固定、回车发送；办完、在办、接下来三张清单和等你的卡叠取代线的两翼；对话向上展开成对话栏（和输入框同宽）加信息栏（在卡叠上方）（改决定 38 ③「底部整条给线」的样子，插件图标仍不回底部，入口是 ＋ 起始页和账户条的「插件」键；改统一输入 UIV-19 的对齐与 §4 的键位）。
- ③ **决定 48 里讲样子的部分随之改**：③「后台任务面板在输入框上方常驻」、⑥ 与决定 52 ① 的「入口收起时在线尾、对话框开着时在对话框头部」改为入口就是「在办」的图标、不另设面板——在办的任务缩在所属事件下面，列在信息栏的「在办」清单里，不属于事件的在清单末尾单独一组、不计入三个数；等你的进卡叠。决定 48 的三个词、登记、安放、结果回流、Character 同一套（①②④⑤⑦⑧）不变；事件登记、线读取、任务总表、主线服务的合同一处不改。
- ④ **决定 49、50 不动**：子任务不是事件，点它不换对话栏、不开页；和它说话仍在右侧浮窗里、自带输入框，浮窗落在信息栏的位置。四层分清：事项是容器，事件由插件和助理登记，任务是事件背后的执行，子任务是任务交给子代理的一步；对话不是事件，没有事项或事件的话进主对话，不占页签、不占清单的行、不计数。
- ⑤ **每件事项有自己的主对话**，不选事项时还是项目的那一件（改助理的工作合同，开工时走合同流程）。
- ⑥ **36A 拆成几个 PR**（36A 原按一批一个 PR 写，[决定 31](#decision-31)、需求开发流程第 8.4 节；怎么分属批次主会话自己定，偏离记在 36A 的批次文件里）：用户 2026-11-18 对在途的 P0（[#2110](https://github.com/molis-ai/molis-work/pull/2110)）、设置页（[#2127](https://github.com/molis-ai/molis-work/pull/2127)）、顶部方案 C 三项说「都继续推进一下吧，做完合PR」，随后让主会话统筹；主会话据此排成三项各自单独合入，设置页没铺的页另开一个 PR；Coding 不依赖壳层的六处由主会话 2026-11-18 提成一张任务卡、用户当天启动，也单独合入。36A 余下的是**壳层**（顶部第十三版的三处、底栏、对话框，一个 PR、一个主会话，子分支按读取整理、顶部、底栏、对话框、收尾先后叠）、首页、Coding 后半（对话栏对齐输入框、输入框底排）与动效。壳层合入后紧跟 37-2，最好同一个写手。
- ⑦ **顶部没有留用插件**（用户 2026-11-18 确认）：顶部不再有留用插件的图形和「留用」这个动作，固定的只有 ⌂，壳层里它并进左上角那一格；打开插件走 ＋ 起始页，账户条的「插件」键随壳层。这改掉方案 C 第 3 条「留用插件并进钉住的页签」（用户 11-15 定）；任意页签可以钉住的现有功能不动。
- ⑧ 其余各条（同步指示在账户条头像上；没有自己页面的事件由平台按组合呈现画一页；提醒里要人处理的进卡叠、系统类的在账户条的通知键；卡上直接出主人声明的动作随 53-2；不在项目里的那一页这一轮不动等）照方案第九节「四、定了的」。`DESIGN.md`「The titlebar strip and the work line」一节的改法在方案第九节「五」，随壳层的 PR 改，改前给用户看。否掉了：切换器留在线头；一条线加右端三站（第十二版）；状态图标放在输入框上方单独一条；点子任务换掉对话栏；输入框跟前台页面的对话栏对齐

### <a id="decision-54-detail"></a>决定 54 · 11-18

> 对应总表：[决定 54](#decision-54)

- 新增[第 91 批](batches/91.md)「对话与执行流式丝滑化」（用户定：建独立新批，批次号取当前最大号 + 1 编为 `91`，同步更新需求映射与依赖图；**同日已由[决定 55](#decision-55) 合并全产品界面／空间布局／行为反馈深度打磨及开发指引，升级为紧邻双段 `91（91A）+ 91B`**）：
- ① **职责与 36A 正交切分**——36A 管静态版式、底栏第十三版壳层与卡片收折，91 在其落定基线上专职解决执行过程中的动态体验（`molisStreamText` v2 自适应平滑吐字与连续波浪渐显、恒定 `20px` 状态环原位流转、`molisFollow` 微阻尼追底、平台受控运行 SSE 流与个人助理／Coding 单连接增量推送、段落级增量 Markdown 缓存、Coding 200 轮历史回滚零跳变、独立思考折行与工具／命令实时信号，以及 Agent Host／Prologue 热路径减负）。
- ② **编号与执行时机分离**——批号编为 91，但实际前置仅为 `35-2`、`36A`（壳层、Coding 前后半、动效曲线）与 `37-2`，**不等 38～89**，前置合入即可整批推进；[第 90 批](batches/90.md)保持为整条路线（含 91）最终交付对账。
- ③ **换包边界**——开工时由用户确认是否随 91 顺带更新 `vendor/prologue-sdk`（过全部金样回放）；若不跨窗口换包，上游 `molis-prologue` 改动先独立合入主线，包随[第 62 批](batches/62.md)窗口二换入

### <a id="decision-55-detail"></a>决定 55 · 11-18

> 对应总表：[决定 55](#decision-55)

- 将全产品界面、空间布局与行为反馈深度打磨及后续开发指引收口（[product-experience-polish](../../product-experience-polish/spec.md)，验收 UXP-01～14）合并进第 91 批，升级为紧邻双段 **[91（91A）](batches/91.md) + [91B](batches/91b.md)**（用户 2026-11-18 逐项确认）：
- ① **双段切分与并行粒度**——
  - `91（91A）` 一个 PR 先落平台体验与流式统一底座（`91-1` 合并原流式原语 + 微交互脚本补载 + `mw-*` 按压触感下沉 + `window.molisBusy` + 统一宿主 Toast + 五态自动保存 + 统一日期增强器 + `.tab-pane-body` 窗格级 `@container` 三档断点与四档版心 + 生成插件渲染器与 `host.confirm` 危险态）、平台 SSE 与 Agent Host／Prologue 热路径（`91-2`）、个人助理 SSE 精修（`91-3`）、Coding SSE／回滚与剩余微瑕（`91-4`），以及**全部后续开发指引与插件创作台 Skill 同步更新（`91-5`，跑通 `pnpm studio:replay` 与隔离 `smoke`，让并行推进的 38～89 批立即可按新规范开工）**；
  - 紧邻的 `91B` 收口全产品余下表面（`91B-1` 入口／账号／市场／侧栏／IM／Artifacts／Sessions、`91B-2` 工作主干 9 插件 + 4 官方集成、`91B-3` 创作数据 5 + 收集知识 5 + 研发工具与创作台，物理目录正交，参考 36A 可拆 3 个并行 PR 或合 1 个 PR）并由 `91B-4` 收官焊死门禁。
  - 两段均**不等 38～89**，[90](batches/90.md) 最终对账同时覆盖 `91` 与 `91B`。
- ② **范围去重与裁剪**——显式剔除已定随 [44-7](batches/44.md#batch-44-item-7) 删除的桌面菜单栏胶囊；不重做已归 [36A](batches/36a.md)（第十三版壳层、首页双栏、设置页 P5 二段、Coding 骨架）与 [56-1／56-2](batches/56.md)（提醒通知／插件通知恢复页与 16 后新入口复核）的内容。
- ③ **三层防回归门禁纳入验收**——经开工前清单复核后，在 `91B-4` 同步收紧静态精细度门禁（全量插件 CSS + `IM_STYLES` + 禁插件视口布局 `@media`）、视觉秩序门禁（补 11 表面与 `600px` 分屏窄窗格零溢出断言）及行为反馈门禁（`busy-feedback` 补 12 表面、`save-failure` 扩覆盖 Todo／Jelly／设置实时开关）

### <a id="decision-58-detail"></a>决定 58 · 11-20

> 对应总表：[决定 58](#decision-58)

- 双仓代码体检、11-19 Harness & RSI 全景优化补录、两轮红队终校与横向精准修复正式入列（承接[决定 57](#decision-57) 并补齐其注记缺失的 11-19 Harness & RSI 六项定案，用户拍板方案 3：完全并入路线书正式队列）：
- ① **不砍任何既有批次、不做大规模拆迁精简**——保留路线书全部既有批次（`36A`、`37`–`99`、`91/91B`、`SRV-1..8`、`REL-1..5`）与 `24` 内置插件／`srcdoc` 隔离／既有分库边界／核心 CI 作业，撤回插件砍到 6 个、核心退 `srcdoc`、40→4 合库、Memory 搬出 Prologue、748 文件搬家与 28→6 设置页重做。
- ② **100% 保留全部 11-19 AI Harness & RSI 工程优化并落地红队强制护栏**：
  - Prologue P0 止血包随 `91A`（或之前小窗口）提前换包（KV-Cache 失效指纹去 `scope.history.length` 与 Anthropic 多断点、`edit` 防 `$` 损坏及唯一性、流式 `session/core/run.ts` 落盘解耦、OpenAI `include_usage`、熔断与钩子/凭据技能修复）；
  - Molis `91` 保留 Batch 59 `BUSINESS_SUBAGENT_HOST_TOOLS`（改幂等 `ensurePublishedChildRole`）、OpenAI `maxOutputTokens` 留 `undefined` 仅 Anthropic 按族夹逼、用已有 `ActionService.discoverOne()` 禁盲整轮缓存、`runtime:clock` 保持 `developer` 层、`prompt_cache` DB 留 `"off"` 仅已验证模板默认 `"best-effort"` 并放宽 `PA-24`、`ending-review` 默认保现状；
  - `62` 落地 `openai-responses` + DeepSeek `reasoning_content`、工具面静态化（保留 `act__` 守 `S-28`、过 MiniMax G1–G4 再撤 `parameterBranches`、Anthropic 按需 `defer_loading`）、先修 `invokeAll` 漏传回调/信号且初期仅 `safe-read` 并行、先落 `compaction-checkpoint` 再退 `history-digest.ts` + Clean Handoff + 保留 `attachments.forget()`（守 `S-conversation-attachments`）、`AuthenticatedEnvelopes` LRU + Host Scope 区间列行落窗口 B/`62` 供 `63A` 消费；
  - `63` 增 Piece 0 修齐埋点断链并落 Trace Bundle + SIM 账本（`improvement_experiments`，沿用 `use: "evaluation"` 守 `S-74`）与三层 RRSI 门禁；
  - `65` 双平台同步交付 macOS Seatbelt + Linux Bubblewrap/seccomp + 本地出站域控代理；
  - `86` 升级为首个 Meta-Harness + RRSI + SIM 标杆批、`89` 升级为三段式 Skill 评测。
- ③ **按最大号追加 6 个横向正式批次 `100`～`105`（不等 `38～89`，`90` 仍为最终对账）**：
  - [100](batches/100.md) 路线书终校、决定 58 落盘与反效果门禁精准松绑（`100-2` 改 `limits.json` 防上帝类上限 + 清退全部存量巨型例外 + TS AST 单行多语句门禁、按路由/首屏总载荷预算 `page-asset-budgets.json` 替换全部存量 allowance JSON、移除慢速 `state-vocabulary.mjs` 保留安全声明、合并 4 个碎门禁 CI Job、`tests/` TS 错误增量清零棘轮，实量见对应配置文件）；
  - [101](batches/101.md) 现役 P0 真 Bug（含提前从 `91B` 抢修 5 个真 P0 与修订[决定 30](#decision-30) 的 `browser/sites.json` fail-closed）、零误报死文件清理与生命周期泄漏止血；
  - [102](batches/102.md) 去 Layer 1 分屏双套 iframe、`<80 KB` 插件基础 CSS 与沙箱批量监控/Tauri 桌面壳硬化；
  - [103](batches/103.md) `project_wakeup_index` 消 30s 惊群、热点库长连接复用、仅只读 Query 并发与 Host/MCP/Sessions 热路径提速；
  - [104](batches/104.md) 15+ 非 Agent 单次 AI 纳管与面向非技术用户统一报错翻译；
  - [105](batches/105.md) 4 层防链式 RCE 免批、分类跨重启续接、波次审批与子代理/Mainline 缓存及约定可编辑。

### <a id="decision-59-detail"></a>决定 59 · 11-19／11-20

> 对应总表：[决定 59](#decision-59)

- 第 44 批「插件同等地位收口」合并 #2163 发布前 v1 清理后采纳选项 A 干净 v1 基线，并在 11-20 合后独立复核后批准确立四项整改口径（A1～A4；**其中金样覆盖与 `same-version-exceptions.json` 登记规则已于 2026-11-26 由[决定 69](#decision-69) 取代并移除**）：
- ① **A1（门禁收紧独立提交）**：收紧 `plugin-styles.mjs`（去除 `measured.goals = 110` 硬编码特例，Goals 共享回流归零）、`platform-plugin-imports.mjs`（纳入 `server` 根、相对路径与动态 import 拦截）、`initial-versions.mjs`（原金样覆盖项随决定 69 移除）以及 `tests/goals-contract-ownership.test.ts` 的 PEQ-04 合同字面量回归守卫，单独提交；
- ② **A2（认可层双层校验）**：`modules/acceptance` 的 `replica.ts` 同步入口与 `schema.ts` SQLite `CHECK` 约束同时收紧；
- ③ **A3（全量清零与按需 CSS 拆分）**：一次修复全部 P0/P1/P2（含第三方沙箱对等补齐、工作台共享样式外置至按需插件包 `inbox.css`/`feed.css`/`goals.css` 净减共享 CSS 141 KB，配套独立页面资源许可 `44-audit-fixes.json`）；
- ④ **A4（§4.5 两项待核定案）**：`workspace-artifacts.ts` 的 `CODING_*`/`GIT_*` 事件泛化为平台中性 `WORKSPACE_EXECUTION_*`/`WORKSPACE_VCS_*` 常量并删除旧字面量，`assistant-board-*.ts` 清除插件专用分支与绑定样例。
- **PEQ-11** 仍待一骏本人实物验收。

### <a id="decision-60-detail"></a>决定 60 · 11-21

> 对应总表：[决定 60](#decision-60)

- 全系统视觉、4 套官方皮肤、Sans+中文字体、设置页统一、组件板重构、存量设计稿收口、长效开发 Skill 与第 91 批合流定案（用户 2026-11-21 逐项确认）：
- ① **4 套官方皮肤（默认 A，2026-12-15 由[决定 102](#decision-102)改为默认 B）**：保留 `soft-workbench@1` 默认 ID 并升级为 **A · 净透云光**（纯白纸面 + 深海墨青主按钮 + 纸面细边输入/次按钮 + 6px 状态标 + 暗色 `on-accent` 合规对比度），同时新增 **B · 极净原生（`pure-studio@1`）** 与 **C · 温润纸案（`warm-atelier@1`）**，并补全 **`folio@1`** 缺失令牌；
- ② **F1 Sans + 中文三字重字体**：`Inter Variable`（拉丁数字置顶，开 `cv02/cv03/cv04/cv11` + `tnum`）+ **思源黑体 / Noto Sans SC 真 400 / 500 / 600** 常用字分片（用户批准新增字体静态资源并在预算内登记），消除中文 `-0.011em` 负字距挤压、开启 `text-autospace: normal` 并打通 `--type-code-*`；
- ③ **与第 91 批合流四段推进（零重复、零阻塞）**：
  - 先落 **`91-0a`**（新建仓库第三大工程 Skill `skills/molis-design-ui/` + `.cursor/skills` + `.cursor/rules/design-ui-skill.mdc` + `AGENTS.md` + 统一规范文档 + 收口唯一 `docs/design/kit/` 并归档 50 份存量设计稿），
  - 紧接 **`91-0b`**（不等 `36A-3`/`37-2`/Prologue 窗口 A，先行交付 4 套皮肤/F1 字体/材质修复 + 合并原 `91-1` 共享底座 + 修第 40 批 `on-demand-help.ts` `--dock-h`/`--surface` + `/__ui/catalog` 93 节重构 + 设置页 30 页终极收口 + `91-5` 实装校准，并同步接进 `102-1` `<80KB` 插件基础 CSS），
  - 再衔接 **`91A` 流式内核段**（聚焦 `91-2/3/4` 平台 SSE + Prologue 窗口 A + 助理/Coding SSE）
  - 与 **`91B` 全表面收口与 5 层门禁焊死**（补入账户条/创作台桌面跳转/外部会话跳走/验收速览静默失败等 6 处串联缺陷，并加「零未定义 CSS 变量」「独立壳完整性与原生控件零新增」至 5 层门禁）；
- ④ **设置页 30 页统一 P5 与 Skill 生效范围**：左轨 `228px` 增「全局 / 本项目」作用域切换段与侧栏快捷过滤框，导航统 `32px`，废除旧 30px/50px 样式与 `settings-switch`/36px 私有输入/`84px` 红绿灯错位；`skills/molis-design-ui/` 同时入仓并在本机 `~/.gemini/config/skills/` 挂软链；
- ⑤ **历史收口口径**：账户条左下角「插件」键改为直达插件市场；归档 `docs/design/soft-workbench` 与 `molis-work-onboarding` 前删除其 3 份历史 `.impeccable/design.json` 侧车文件以符合 `impeccable` 门禁。

### <a id="decision-63-detail"></a>决定 63 · 11-22

> 对应总表：[决定 63](#decision-63)

- 对照 `open-claude-ui`（Claude Desktop v2/v4/v5）与 Molis Work 现役实现后，用户拍板将 10 项尚未涵盖且符合 Molis 边界的高价值 UI/UX 设计（其中 `#10` 拆入两段，共 7+4 子项）纳入第 91 批双段并写入 `skills/molis-design-ui/`：
- ① **并入 `91A`（`91-3` / `91-4`，7 子项）**：
  - WebKit / Tauri macOS `500ms` 输入法合成后卫（`compositionend` + 一次性捕获 `beforeinput`，下沉 `packages/design-system/src/composer-rules.ts` 与 `packages/design-system/src/browser/composer.ts` 全平台共享）；
  - 折叠思考链/工具步骤/折叠代码与长消息支持 `hidden="until-found"` + `beforematch` 浏览器 `⌘F` 自动展开并联动标 `data-user-toggled`（守 `VUX-13`，旧引擎安全降级）；
  - 消息操作条「`100ms` 意图延迟 + 慢进快出」非对称揭示（进用 `var(--dur-hover)` + 独立 `transition-delay: 100ms`，出用 `var(--dur-stagger)` `60ms` 零延迟，严守 `POLISH-35` `--ease-quint`，键盘零延迟、触屏常显）；
  - 嵌套步骤行 `:not(:where([data-mw-step] *))` 悬停/聚焦隔离（零大容器 `:has()` 守 `has-anchors`）+ 单一焦点环与微任务失焦复核；
  - 超长用户消息 `300px` 折叠（复用共享 `[data-overflow-fade][data-more]` 纵向 `--mw-fd: to bottom` 渐隐，守 `VUX-27` 禁另写独立 `mask-image: linear-gradient(...)`）；
  - 状态短语零高 `flex: 1` 稳位座与底栏 Dock 布局仲裁（外框 `pointer-events: none` + 子项 `auto`、`data-leaving` 占位脱钩、`typeableOrCap` 焦点闸门）；
  - 附件/材料胶囊富 Hover 详情卡状态机（`600ms` 首次 / `0ms` 热切 / `200ms` 桥接 / 点击升级 `pinned` `role="dialog"` / `fixed` body portal 与首帧隐藏守卫 / 删除焦点顺延相邻胶囊）。
- ② **并入 `91B`（`91B-1`～`91B-3`，4 子项）**：
  - 桌面端窗口失焦两级令牌降饱和（`[data-window-active="false"]`，柔化 `--accent` / 顶冠 / 主按钮、浮层局部 `inherit` 让位，**刻意保留 `--amber`「轮到你」审批信号**）；
  - 暗淡/归档行 `[data-dimmed]` 令牌重定向（整行退隐但行内按钮/链接保持主色可读，淘汰整行 `opacity: .5`，由 `91B-1` 下沉共享 CSS 供 `91B-2`/`91B-3` 消费）；
  - 纯 CSS 滚动驱动粘性接缝线（`@property` + `animation-name` / `animation-timeline: scroll()` 长写法，不写简写 `linear` 守时长曲线门禁，无支持引擎安全退化为 `0`）；
  - 非紧急提示/首次引导单槽 NUX 队列（`priority` + `showAfterOthersDismiss` + 对话页仅在底部视口才出现）。
- ③ **明确不照搬**：陶土色/暖纸底/衬线 AI 声部、`>32px` 按钮与卡片弹簧挤压（违 `POLISH-35`）、循环文字扫光（违 `only loading indicators loop` 门禁）、Framer Motion 22 组弹簧与 56 套关键帧、1,080 令牌全谱、商业促销槽，以及在第 91 批顺带做语音 AudioWorklet 或侧边浏览器 Fiber 元素点选器。

### <a id="decision-64-detail"></a>决定 64 · 11-22

> 对应总表：[决定 64](#decision-64)

**2026-12-12 用户确认调整。** 依[体验规格 §2.3](../../product-experience-polish/spec.md#workbench-directory)，保留 `workbench.directory`，不添加 `stage_layout`。取消强制页面形态、统一返回键、三样板迁移和仅为这些工作设置的串行等待，包括后续决定 66、70、84、86 中对应的旧布局条件。`91-0c` 已有组件与设计标本继续可用。共用外壳归 `91B-1` 和 `111-3a`，原有安全、插件平权、共享样式、对象标签、键盘与逐插件验收仍有效。依赖按调整后的逐项表与[跨批说明](dependencies.md#deps-2026-11-22-list-detail-shared-styles)执行。

**以下为 11-22 的决策原文，布局与排期冲突处按上段执行。**

- 解决全产品带条目列表插件在全局左栏（`workbench.directory`）与主体自绘（`DIRECT_WORK_SURFACE_IDS`）间分裂及由此引发的顶部标签页／标签组语义割裂，在第 91 批新增零阻塞前置底座段 **`91-0c`**（不等 `37-2`，仅依赖已合入的 `91-0b` 与 `36A`），并由 `91-4`（Coding）与 `91B-1`～`91B-3` 全表面一次迁入、`91B-4` 焊死防回归门禁（验收新增 `UXP-15`～`UXP-18`）：
- ① **统一列表位置与零外壳插件名分支**：
  - 全部插件列表收归各自窗格（`workbench.main`/`workbench.side`）内的平台标准舞台容器 **`.mw-stage-list-detail`（`[data-stage-list-detail]`，显式避让设置页既有 `.mw-list-detail`）**（`renderListDetailStage` + `attachListDetailStage`，基础样式纳入 `<80 KB` 插件基础 CSS）；
  - 全局左轨改中性 `[data-shell-cover-nav]` 仅服务设置覆盖层，退役全部插件侧 `workbench.directory` 声明（清 `14` 处纯空桩、`feed`/`goals` 空 `directory`、修 `git` 死空左栏双目录 Bug、撤 `feed` `sources` 别名并收回 Feed 舞台内、清平台 `artifacts` 多余声明），整体删除 `DIRECT_WORK_SURFACE_IDS` 与 `OWN_DIRECTORY_SURFACES` 及 `7` 处外壳插件名分支（推进收口 `BL-shell-goals-leftovers` 中外壳导航相关项：④ `#goal-tree-pane`、⑤ `data-immersive-goal-tools` 及样式、① `placement.ts:493-500`，其余项留该 Backlog 续跟），内置／生成／第三方插件走 100% 同一路径。
- ② **Manifest 声明式双档布局（`ui.views[].stage_layout`）与分屏／窄屏自适应**：
  - 默认 `detail_mode: "focus"`（承接 `36A-3` 一件事一页与 `todo-detail` 定稿，覆盖 `Pages`/`灵光`/`Todo`/`Forms`/`Dataset`/`PPT`/`Cognia`/`Alchemist`/`Images`/`Issues`/`Risk`/`Workflows`/`Schedule`/`Goals`/`Jelly`/`Artifacts`，母页舒展档 `≥960px` 提供轻量「展开列表」切换键）；
  - 高频分拣与连续流声明 `detail_mode: "split"`（覆盖 `Feed`/`Inbox`/`Coding`/`Git`/`Sessions` 及宽侧栏 `Shelf`［按决定 66 收归纯平台 `modules/shelf` 后归 `91B-1`］，舒展档并排 `240/280px` `--surface-soft` 可拖拽 `220–340px` 且支持桌面一键 `⌘\` 折叠，彻底解除桌面不可折叠锁）；
  - 全容器查询 `@container plugin-stage`（`≥960 / 680–959 / <680px`），窄窗格自动转 `L0 → L1 → L2` 逐层推进与四路返回归一（`‹ 返回`/`Esc`/顶栏后退/点已激活组头标签）并原样恢复滚动位、筛选词与焦点行。
- ③ **顶部标签组与三类点击／多选统一规则**：
  - **独立 `kind: "item"` 条目标签一律纯净单页默认隐藏主列表轨**（杜绝分屏双份左栏）；
  - 补齐其余 `11` 个列表插件/视图的 `accepts_objects: true` 与 `recordRow`、修补 `Coding`（`91-4`）/`Workflows`/`Risk`（`91B-2`）漏报 `recordRow`（门禁核验 `recordRow ?? searchRow` 对齐 `PTG-06`）、移除单文档 `Work Brief` 误标、补通沙箱 iframe `record-gone` 404 回传（结清 `BL-record-gone-from-framed-plugins`）与分屏关组 6 秒撤销；
  - 母页普通点击原地开、外部与 `item` 内点开组内去重标签；
  - 非多选列表 `⌘/Ctrl`+点击与全部列表鼠标中键均 `openBehind` 后台组内新开；
  - 多选列表统一标 `aria-multiselectable="true"`（`Pages`/`灵光`/`Todo`/`Cognia`/`Jelly` 日历列表/`Shelf`/知识库），`⌘/Ctrl`+点击归多选不开标签、中键照开，并升级 `roving-focus.ts` 与 `.mw-selection-bar` 落地 APG 键盘多选及 `Pages` `treegrid`（结清 `BL-340` 与 `BL-plugin-open-record-own-lists`）。

### <a id="decision-65-detail"></a>决定 65 · 11-22

> 对应总表：[决定 65](#decision-65)

- 将 [BL-b44-shared-styles-plugin-names](../../../docs/backlog-removed.md)（共享样式表剥离具体插件类名；**注：共享样式去插件名与 `findSharedStylePluginSelectors` 门禁已随第 44 批复核 [#2258](https://github.com/molis-ai/molis-work/pull/2258) 提前结清并删条，`44B`／第 91／91B 批只需承接容器/布局升级、G1 门禁协同与预算复核**）正式编入第 91／91B 批（用户 2026-11-22 指令，验收新增 **UXP-19**）：全量扫描 `apps/workbench/src/styles/`（`9` 模块）与 `packages/design-system/src/styles/`（`13` 模块）共 **`22` 个平台共享样式模块、`250+` 行**具体插件类名与数据属性（显式保留非插件通用 HTML 表单类 `.form-actions`/`.form-error`/`.form-disclosure`，严禁把 `.form-disclosure` 搬进 `form` 插件），按四段切片落地（插件目录严格正交、4 个共享样式模块按合入顺序 rebase 协调）——
- ① **片 1（`91-0c`）**：共用写法更名为平台中性 `mw-*` 与通用数据属性（`.goal-collection-*`→`.mw-collection-*`、共用 `.goal-status`→`.mw-status`、`[data-feed-search]`→`[data-mw-inline-search]`、`craft-finish.ts` 动效钩子泛化、`plugin-stage.ts` 7 处 `[data-*-delete]`/`[data-feed-stage-shell]`/`[data-work-surface="jelly"]`/`[data-lingguang-save-status]`/`.form-tabs` 与 `immersive-navigation.ts` `.immersive-goal-tools` 清零、`coding-companions.ts` `.git-*` 迁回 `git` 按需表）；
- ② **片 2（`91-4`）**：`.coding-start-mark`/`.coding-checkpoints`/`.coding-material` 迁回 `plugins/native/coding/src/styles.ts`；
- ③ **片 3（`91B-1`～`91B-3`）**：`91B-1` 改 `capabilities.ts` `.functions-*`→`.capabilities-*`、`arrival-components.ts` `.mw-goal-track*`→`.mw-progress-track*`、`desktop-titlebar.ts` `.personal-new-goal` 中性化（并按决定 66 在 Shelf 收归纯平台 `modules/shelf` 后清理 `.shelf-*`）；`91B-2` 迁出 Goals 剩余 `.goal-*`/`.desktop-goal-directory`/`.navigator-goal*`/`.placement-goal-*`/`.frame-goal-actions`/`.is-editing-goal`（含 `directory-ledger.ts` 48 行、`foundation.ts` 12 行、`placement.ts` 9 行）与 Inbox `.inbox-*`（含 `detail-reading.ts` 21 行）至各自按需样式表；`91B-3` 迁出 Form 插件 `.form-export-panel`，核验其余创作/知识插件零残留；
- ④ **片 4（`91B-4`，等 `91B-1`～`3` 与 `91-4` 全合）**：实测首屏共享 CSS 字节净降幅并按只收紧原则更新 `page-asset-budgets.json`，将覆盖 `apps/workbench/src/styles/` 与 `packages/design-system/src/styles/` 全量 `.ts` 模块的「零具体插件类名与数据属性」绝对防回流门禁接入 `scripts/gates/plugin-styles.mjs`（`pnpm plugin-styles:check`）与 `tests/plugin-styles.test.ts`，结清删除 `BL-b44-shared-styles-plugin-names.md`。

### <a id="decision-66-detail"></a>决定 66 · 11-22

> 对应总表：[决定 66](#decision-66)

- **特殊逻辑平民化（`44B`；两轮复核余项于 2026-11-24 开 [44C](batches/44c.md)）+ 统一工作分区（`106`～`111`）终审合并拍板与全下游路线书优化**（与 `#2259` 确立规格的[决定 64](#decision-64)／[决定 65](#decision-65) 衔接校准；`91-0c` 代码实现 PR 仍待在 `91-4` 与 `91B` 之前合入）：
- ① **必须特殊的就是纯平台，插件形态特例归零**：
  - 将 Shelf 剥离插件壳收归纯平台模块 `modules/shelf`（`system.shelf`，`kind:"system"`，`/api/platform/shelf`，`HostSurfaceRegistration` 右栏常驻），覆写原 D1/U9，全仓 **`always_on = 0`、`dual_instance = 0`、普通插件 `HomePluginHost = 0`、`PLUGIN_MODULE_IMPORT_ALLOWLIST = 0`**（44B 清了 Shelf 与常开部分；Feed、Work Brief 的 `dual_instance`／`HomePluginHost` 随 106～109），桌面端 Rust 仅切平台路由、免重写 ~3,150 行 M5 原生伴侣协议；
  - 将 `system.artifacts`、`system.characters`（`/api/platform/characters`）、`system.assistant`、`system.computer`、`system.sessions` 与 `horizontal/plugin-studio` 收齐为纯平台部件；
  - `44B-0` 全局保留 `io.molis.work.` 前缀（`S-reserved-host-prefix`）并修两处第三方前缀正则；
  - 官方集成收成声明式连接器驱动、`youtube` 并入 `rss`、`planning-methods` 迁入 `packages/system-skills/`，驱动清单经 `INTEGRATION_DRIVERS` 与 `builtin-drivers.ts` 收口（`integration-registry.ts` 保留现状，见 [44B 实施记录](batches/44b.md#batch-44b-rest-record)），清零宿主 20 CLI 与厂商硬编码及 `#2231` `platform-sync-catalog.ts` Inbox 劫持。
- ② **彻底 Clean v1（U13 + V5；V7 复位白名单与批 111 真实 Home 弹窗流程已于 2026-11-26 由[决定 69](#decision-69) 取代并全面清理）**：`44B` 直接删除旧 `plugins/native/alchemist`、6 个宿主文件、`home-stores.ts` 与 `better-sqlite3` 豁免（第 82 批从零按纯 UPP 场景插件重写）；D5 存储/事件改中性名直接 Clean v1 拍平（不写过渡升级段，仅冻结 macOS 钥匙串服务名）；无旧结构兼容读取，开发期旧 `~/.molis-work` 按决定 69 随时可直接删掉干净重建。
- ③ **统一工作分区（U1～U13、V1～V15、R1～R22；V9～V15 为 11-23 补充，见[统一工作分区 §14.3](../../unified-partition-plugins/spec.md)）**：
  - 废除个人/项目插件分类，`personal` 搬到 `<Home>/personal-space/`、独立库放 `<分区根>/libraries/<库名>.db`、删插件业务表 `project_id`，全仓收敛为 **20 个完全平等的内置分区插件**（`text-stats` 已于 `#2243` 删除）；
  - 个人空间保留右栏「讨论 / IM」（R21），自写 Skill 保持个人全局 + 项目分区双层（R22），2026-12-11 用户弹窗改定：个人空间也有自己的一层，技能设置与记忆、角色同为「全局 + 本空间」两层；
  - `horizontal/person-settings` 复用 `#2231` `personalConfigReplica`；
  - `overview_projection` 为插件维护的平台定格式总览表（11-23 V11，零 SQL、平台只读）+ 同步 `dirty` 懒刷新、到期提醒从中取，`95-3` 7 天漏跑过期归到期登记；
  - Workspace Git + `projects.workspace.writers.*` 于 `109` 迁入 `plugins/native/git`（D6=B，`S-git-plugin-command-scope`，保留 `#2244` `install_id` 隔离，Coding 声明 Git 为随启用依赖、可单独移除并先提示（11-23 V9/V10），Diff 无 Git 优雅降级）；
  - 星型单向版本化推送采用不预记三步 + `S-push-ledger-repair`（V2）、确定性 `push_id`、>256 KiB Blob Handle 分片、CAS 对副本与全部 `push_superseded` 持有保护、被覆盖版全留本机 + 只同步最近 1 版（U6/V3）、分区启用清单独立同步（V4）、按场景初始化 `partitions.plugins.set@1`（V6）、全部有业务对象插件一次完成 `push` 声明（U8）。
- ④ **宏观排期与门禁批准**：与 `#2259` 确立规格的 `91-0c`（代码实现 PR 待在 `91-4`/`91B` 之前合入）衔接；按 V1 先加后迁再删串行推进 `44B → 106(A) → 107(B1) → 108(B2) → 109(B3) → 110(B4) → 111(C)`，**全部排在 `91-2..4`、`91B`、`105`、`45`～`90`、`REL-4`、`SRV` 之前**，第 `90` 批仍作最终对账；退役条件项 `BL-925`；批准新增/收严 **G1～G5** 五道防回流门禁。

### <a id="decision-67-detail"></a>决定 67 · 11-23

> 对应总表：[决定 67](#decision-67)

- **双仓 Prompt 统一治理、双缓存域五层动态拼装与 KV-Cache 五项定案**（严守[决定 66](#decision-66)串行主干与[决定 58](#decision-58)既有红线，用户逐项拍板五项决策）：
- ① **上游 `molis-prologue` 窗口 A/B 补入 4 项新发现 SDK 缓存修复（已随 [molis-ai/molis-prologue#142](https://github.com/molis-ai/molis-prologue/pull/142) / [#143](https://github.com/molis-ai/molis-prologue/pull/143) / [#144](https://github.com/molis-ai/molis-prologue/pull/144) 合入上游 `main` 提交 `9859b93fa4254137ee8be9ae66bfdbe7b733c343`，Molis Work 侧 M5 `vendor/prologue-sdk/` 换包直接采用该 `main` 最终提交，严格排在 `44B` + `106→111` 之后在 [`91-2`](batches/91.md#batch-91-item-2) 一次完成换包；下游 [`104-1`](batches/104.md#batch-104-item-1) 与 [`62-1`](batches/62.md#batch-62-item-1) 直接消费已 vendored 的 Two-Zone / `Cache-Safe Fork` / LRU 原语，不重复同一换包，仅当窗口 B 新增 `openai-responses`/`apply_patch`/`invokeAll` 等更新上游提交时才在 `62-1` 做增量换包）**：
  - 窗口 A（`A2`）修复 `start.attachments` 首轮错挂到尾部数据块及第 2 轮起跳动到 Anthropic `tool_result`/OpenAI steer `user` 消息的缺陷，永久锚定在原始 `user` 任务消息；
  - 窗口 B（`B1`–`B4`）将子代理 `heldStepNote` 移出静态 `system`（入 Dynamic `system` 或子代理首条 `user` 消息）、静态化 `acknowledge-inputs` JSON Schema（不随 `hasTodos()` 轮中变更 `tools[]`）、并让 `microCompactObservations` 在微压缩旧工具观察时同步过期清理旧 `imageRef`。
- ② **批准门禁与流程总控收紧（`AGENTS.md` 红线）**：
  - 扩展 `tests/prompt-registration.test.ts` 扫描 `modules/*/src` 与 `horizontal/*/src`、将文件级正则旁路替换为逐调用点 AST 校验并补齐 `hostTextForCommit`/`resolvePrologueInference`/`createPrologueNodeAdapter`/`session.startRun`/`runtime.startAgentRun`/`generateImages`/`testConfiguredModel` 监控；
  - 修复 `scripts/gates/content-versions.mjs` 补扫 `horizontal/*/prompts/*.md`、`modules/*/prompts/*.md` 与 `packages/system-skills/*/skills/*/SKILL*.md`；
  - 关闭 `AgentDefinitions.effective()`（保留已登记的 `reply-language` 平台固定例外）与 `resolveModelPrompt()` 的未登记/裸字符串静默放行；
  - 零 DDL 修复 `agent-declarations.ts` 保留停用插件 `body_by_locale`；
  - 同步将四类 Prompt 治理（`editable`/`protected`/`platform-fixed`/`user-owned`）与双缓存域五层动态拼装（Zone 0–4）写入 `PROLOGUE-AI.md`、`skills/molis-prologue-ai/SKILL.md`、`repository-systematic-review.md §8`、`development-workflow.md §3/§4.1` 与 `batch-runbook.md`（**严守现有 7 行评审表，不增第 8 行**，挂入 §七对应条目与 §八条件验证）及 16 份后续批次护栏。
- ③ **批准 `104-1` 有界单次调用统一双通道迁移**：将单次模型调用收敛为 `system`（`[可选 system 指令, 主指令, 按显式 reply_language_policy 决定的回复语言]`，严禁向结构化 JSON 抽取器盲灌回复语言）+ `user`（`fencedMaterials(data)` + 空数据安全非空占位），有 Schema 的 JSON 调用优先升 SDK `structured`，按需启用 `prompt_cache: "best-effort"`，并同步更新 `S-13`/`S-66` 安全测试断言与 `pnpm api:update`。
- ④ **确立零 DDL `override_policy: "editable" | "protected"`**：在 `InstructionPrompt`/`AgentPromptRegistration`/`AgentPromptView` 声明 `override_policy`（无 SQLite DDL 变更），用于 `65-2` AI 低风险命令自动放行等直接授予副作用放行权的安全门控提示词；设置页只读透明可见，`AgentDefinitions.save`/`reset`、导入导出（`prompt-overrides.ts`）与个人同步副本（`prompt-overrides-replica.ts`）一律以 `agent_definitions.prompt_override_protected` 拒绝覆盖，读/生效路径同步防御磁盘篡改行，登记安全不变量 `S-protected-prompt-override`（原金样写入夹具已随[决定 69](#decision-69) 移除）。
- ⑤ **锁定 `71-2`（`FSS-40`）模型侧工具描述语言稳定**：给模型看的工具名、副作用标签与描述保持稳定语言，不随 UI 语言切换动态改写（保护 `toolsFingerprint` 与 KV-Cache），仅界面展示层本地化；同时按既定排期在 `44B`/`106–111`/`91-2`/`62-1`/`63`/`63A`/`48`/`68`/`66`/`82`/`84`/`85`/`86` 落实对应护栏与去重归属。

### <a id="decision-68-detail"></a>决定 68 · 11-25

> 对应总表：[决定 68](#decision-68)

- **全量剩余未合入批次（`43`～`112`、`REL-1`～`5`、`SRV-1`～`8` 共 48 批）逐批需求与实施方案终审优化定案**（用户逐批拍板）：
- ① **专项新增第 [112](batches/112.md) 批（Jelly 大瘦身与退役 `jelly-whisper`）**：
  - `112-1` 彻底删除 `jelly-whisper` 音视频转写及 626 MB WhisperKit 模型下载链（结清 `BL-122`/`BL-398`），原生图文工具更名 `molis-material` 并补 `ja-JP` 日文 OCR；
  - `112-2` 将 `Jelly` 彻底瘦身为 4 张规范关系表（`jelly_categories`/`jelly_items`/`jelly_series`/`jelly_notes`：日历日程＋纯文本／Markdown 极简随手记，砍除私有 AI 计划拆解、独立模型台、进展页与 `JellyCommand` 大团块，联动移除 `89-B` 中 `Jelly` AI 回执）；
  - [`54`](batches/54.md) 语音输入改走系统原生听写＋可选云端 `/v1/audio/transcriptions` 轻量双通道（零大包下载、零音频落盘），[`70-3`](batches/70.md) YouTube 只取纯文本字幕轨禁下音视频。
- ② **UPP 主干、Clean v1 封板与 `#2307` 三语贯通**：新建空白分区默认仅启用 `Schedule`（[`108`](batches/108.md)；2026-11-28 已由[决定 70](#decision-70)修订：直建项目默认常用预设且可自定义或空白），场景包与助理配置经本人确认调 `partitions.plugins.set@1` 一次配齐；阶段 1～4 全程保持数据库 Clean v1 拍平 `version: 1` 直至第 [`90`](batches/90.md) 批封板后再发 [`REL-5`](batches/rel-5.md)（M1 `1.0.0`），全线对齐 `zh`/`en`/`ja` 中英日三语零二元语言分支（守决定 67 ⑤ 模型工具说明单语稳定）。
- ③ **评测可视化后台、主动克制与安全护栏拍板**：
  - 在 [`63-2`](batches/63.md#batch-63-item-2) 新建按需懒加载图形化**「`设置 › 评测`」管理后台**（与 `pnpm eval:run` 共用 `system.evaluation` 与 SIM 账本，收口 `67-2`/`76`/`83-A`/`86`/`89-C`/`SRV-7-B` 并与 [`75-A`](batches/75.md) 本机诚实用量面板双向对账，同时保留 `replay.mts` 380 条语料离线门禁［2026-11-28 已由[决定 70](#decision-70)修订：旧 380 条锁死 `studio-replay` 已随 `113-5`/`113-8` 退役，改用 Isolated Test Sandbox 冒烟测试］）；
  - 结清[决定 16](#decision-16)（`BL-128` 注册期直接拒绝自相矛盾跨动作引用；2026-11-28 已由[决定 70](#decision-70)覆写关闭，前移为构建期非阻断警告）；
  - [`65`](batches/65.md) AI 低风险自动审批默认关闭、`.molis/hooks.json` 与脚本双 SHA-256 锁定且入 AI 禁改名单；
  - [`66`](batches/66.md) 一次结清质量保证 spec 全部 7 项待决（三档按需质量模式）；
  - [`67-1A`](batches/67.md) PR 评论默认仅本人账号或界面点「去修复」才触发执行；
  - [`56`](batches/56.md)/[`64`](batches/64.md)/[`SRV-7`](batches/srv-7.md) 严守克制通知（常规完成与建议仅留底栏／虚线行／管理页，零系统弹窗轰炸），[`63A`](batches/63a.md) Dreaming 仅自动改 `auto` 条目。
- ④ **创作台组装、极简 Coding 操作与实验清零纪律**：
  - [`77`](batches/77.md)/[`78`](batches/78.md)/[`82`](batches/82.md)/[`83`](batches/83.md) 确立零第三种包格式（纯组合产 `Blueprint`，缺领域表才补最小纯 UPP 插件走 `host.packageInstall`，晚到 AI 冲突转按部件挑选卡，`82-A` Alchemist 薄领域表且创作台可重开编辑，`82-B` CGS 纯 `Blueprint`+7 技能包禁自动外发）；
  - [`84`](batches/84.md)/[`85`](batches/85.md) 按「简化用户操作」做一键无弹窗分叉、随口旁问一键转主对话、CLI 自动识别 TTY 原地按键确认／非 TTY 快速退出，以及现代化前四步只读一气呵成进 `84-B` 单页一次拍板；
  - [`76`](batches/76.md) 单 PR 闭环＋跨周观察两步走；
  - [`86`](batches/86.md) 败者实验代码合入前彻底清零；
  - [`89-C`](batches/89.md) 弱效 Skill 内外有别绝不自动删停用户自建技能。
- ⑤ **M1（`1.0.0`）发行与服务端批（`SRV-1～8`）定案**：
  - 结清[决定 18](#decision-18) 快慢分流、`.p8` API 公证、细粒度 GitHub App 与 Apple Silicon `arm64` 单架构（[`REL-1`](batches/rel-1.md)/[`REL-2`](batches/rel-2.md)）；
  - 结清 `BL-812` 在 `contracts` 设可选默认 no-op `DiagnosticLogger`（[`REL-3-B`](batches/rel-3.md#rel-3-item-2)）；
  - [`REL-4-B`](batches/rel-4.md#rel-4-item-2) `U6` 秒级彩排仅拷 SQLite 库与清单跳过 GB 级大附件；
  - [`SRV-1`～`8`](server-batch.md#server-batch) 定死「富文稿实时增量协同＋关系表按行／字段版本化同步」分层协议、记忆遗忘墓碑跨端同步与大日志库留本机、共享项目 AI 只用发起人模型授权、撤权清本机副本并保本人未发离线草稿进 `system.shelf`、团队记忆云端零大模型密钥＋矛盾并列保留分歧＋三层优先级，以及 `SRV-8` 本机端到端加密云备份与自动更新不打断运行中任务。

### <a id="decision-69-detail"></a>决定 69 · 11-26

> 对应总表：[决定 69](#decision-69)

- **开发前阶段零迁移、零兼容、零开发金样（方案 A）**（用户 2026-11-26 明确拍板，**正式取代 [policy-u1-rebuild](#policy-u1-rebuild)（11-06）、[决定 59](#decision-59) 中的金样与同版例外规则，以及 [决定 66](#decision-66) 中的 V7 复位白名单、金样维护与批 111 真实 Home 弹窗流程**）：
- ① **阶段口径**：Molis Work 仍处于开发前／对外发布前阶段——**零现有用户数据、零旧 Home 保留义务、零数据迁移、零历史格式兼容读取、零开发期金样 Home**；本机旧开发 Home（`~/.molis-work`）与测试数据需要时直接删掉干净重建，不再为此写迁移脚本、一次性修补或向用户发问「要不要迁旧 Home」。
- ② **方案 A（通用引擎休眠，具体迁移与开发期门禁清零）**：
  - 通用 U1/U3/U4 升级引擎源码休眠保留在仓内，留待 1.0.0 对外发布前再启用；
  - 删除全部具体历史迁移段与兼容读取（`memory.db` 1→2、`interface/state.json` 1→2、第 107/108 批一次性成员补写、第 108 批 `removedHomeStores()`、文档成果 v1 兼容、Goals 旧字段兼容、D1 同步库合并回单文件 v1 基线等），`memory-forgetting-v2.json` 改回 `memory-forgetting.json`；
  - 全面移除开发期迁移门禁、金样夹具与 CI 作业（`store-versions`、`store-schemas`、`store-schema-snapshot`、`golden-homes`、`upgrade-steps`、`stores.tsv`、`same-version-exceptions.json`、`v1-reset-exceptions.json`、`golden-coverage.json`、`tests/fixtures/golden-homes/`、`tests/fixtures/home-store-schemas/`、`golden-replay` CI 与 `pnpm schemas:update`）。
- ③ **现行门禁收紧**：
  - `scripts/gates/initial-versions.mjs` 严格锁定所有持久化库、带版本文件、动作、Manifest 与成果格式版本均为 `1` 且零 `upgrades` 升级段；
  - `scripts/gates/schema-patches.mjs` 取消 `upgrades` 豁免，无条件拦截源码中的 `ALTER TABLE` 与 `ensureSqliteColumn(`。
  - 所有规则、文档、Skill 与后续批次（`108`～`111` 等）同步对齐，不再出现任何迁移或金样要求。

### <a id="decision-70-detail"></a>决定 70 · 11-28

> 对应总表：[决定 70](#decision-70)

- **双仓全量体验瘦身、不干涉原则、平台-插件彻底解耦（2026-11-29 硬性要求）、域内跨能力默认放行、插件彻底大一统、Plugin Studio 重塑为特化 Coding Agent、默认长期统一权限服务层、去版本/Schema 校验、去 41 项 P0 多余分类与 Zero Dead Code 总拍板（新增第 [113](batches/113.md) 批，排在 `109` 之后、`110` 之前）**（经 Pass 1 102 项拍板＋二轮深扫＋插件大一统/去版本 UUID/权限持久与跨时间/双仓不必要分类＋不干涉与创作台/域内跨能力授权＋2026-11-29 平台-插件彻底解耦全仓审计合流，在严守[决定 69](#decision-69) Clean v1 零迁移零金样前提下，修订[policy-upgrade-parity](#policy-upgrade-parity)、[决定 1](#decision-1)、[决定 16](#decision-16)、[决定 25](#decision-25)、[决定 30](#decision-30)、[决定 32](#decision-32)、[决定 35](#decision-35)、[决定 52](#decision-52)、[决定 58](#decision-58)、[决定 60](#decision-60)、[决定 63](#decision-63)、[决定 66](#decision-66)、[决定 67](#decision-67)、[决定 68](#decision-68)中过度设限与双轨条款）：
- ① **只守 12 条 Bucket C 硬安全底线（`C-01` ～ `C-12`）、确立【不干涉原则 / 不越俎代庖】与防线左移**：
  - 运行期只强制守住 `C-01` ～ `C-12` 与 `UnifiedPermissionService`——**平台不干涉插件的使用过程、行为、决定与表现，插件与平台模块不替用户做判断**（系统清零 `A-01..70`（含 `A-30` 后台状态查询 `cost === 'none'` 吊销停插件与 200ms 轮询器）/ `BP-01..364` / `BM-01..1346` 高危越权干涉，含 `BM-1166` 桌面轮次改判失败、`BM-1117` 丢弃单次 OAuth Refresh Token、`BM-227`/`252` Work 侧隐藏 A4 熔断、`BM-857`/`858` 吞第三方深链与暗改 DOM、`BM-720` 90 天存不了、`BM-526` 灰掉非 Anthropic Thinking 等）；
  - 修订 **`C-10`** 为「统一插件单扩展进程隔离、`srcdoc` 前端隔离与分区库边界」（删去全部签名/吊销与冗余二次白名单，明确同分区已启用插件与平台服务互调默认放行 `via: "scope_default"`）；
  - 明确 **`C-11`** 子代理/工作流/定时默认完整继承父权不静默清零；
  - 精简 **`C-12`** 为 ~250L 最小护栏（单 Home 写锁 + `CREATE TABLE IF NOT EXISTS` + 同步多端冲突出口）；
  - `113-8` 重点补强 **`C-07`** 真实 PID/钥匙串/急停与新 `C-10` 回归；
  - 工程质量全面前移双仓 `AGENTS.md`、三大 Skill、创作台可配 **Advanced Settings** 提示词与隔离沙箱自测，永久确立**运行期限制三问准入门槛**。
- ② **平台-插件彻底解耦与 22 场景统一 Opt-In Manifest 能力协议（2026-11-29 硬性架构要求，`SLIM-20`）**：
  - 平台在全部 **22 类**跨插件聚合与协作场景（`S01..S22`：首页聚合与刷新、全局搜索 `⌘K`、跨项目总览、主线与后台任务、快捷新建/拖放/命令面板、引用上下文/`@`提及、成果与文件导入导出、定时到期提醒、通知与未读徽标、设置面板、分屏/标签/深链/自定义图标/顶栏动作、助理发现与同名消歧、推送与同步、可选 `supersedes` 迁移、事件与精准失效、端口连线、放置搬运、工作终端、引导蓝图、判断验收、外部集成/本机工具、帮助/状态机/观测）中，**仅定义统一协议与基础设施原语（统一 `refresh` 动作/事件与精准作用域 `invalidate(target)`、游标分页 `{ cursor, page_size }`、二进制流式与 `BlobHandle` 旁路、外壳唯一 leader-elected 复用 SSE、Bucket C `C-01..C-12` 及 14 项真物理/DoS 安全底线 `L5-01..L5-14`）**；
  - 全部业务能力、自动刷新策略（`manual|event|interval|push`）与业务大小/条数/长度/载荷/速率限额主权 100% 归插件通过严格 Opt-In Manifest 自主声明与控制（清零 `RF-01..RF-57`/`GAP-1..GAP-8` 刷新轮询耦合、**241 项**平台越权业务限额 `L1..L4` 及 **`C1..C11`** 平台硬编码插件名/11 个 1-of-20 编译期私有注册钩子/SSR 静态白名单/51 EN + 28 ZH 语言包点名插件），严禁平台代码再硬编码具体插件名、私有接线钩子、固定轮询或静默业务截断，插件开发规范与 Plugin Studio `Advanced Settings` 同步适配。
- ③ **插件彻底大一统（1 套逻辑、0 特殊分叉、仅展示层可选 `official` 标签）＋ Plugin Studio 重塑为特化 Coding Agent**（覆写 12-18：`official` 标签已删，AI 与界面不再区分官方插件，见 [129.md「用户已定」](batches/129.md#batch-129-design)）：
  - 100% 删除运行期/安装期签名、Ed25519、发布者公钥、信任分级与吊销体系（签名属未来插件市场独立服务，删 16 整文件 + 47 文件剥离 + 2 表 + 10 错误码 + 5 动作 + 4 CLI + 99 三语词条 + 11 `S-*.md` + 24 专测）；
  - **撤销原 `D-65` 并入 `molis-work.db`**，改为全员有状态插件统一独立分库 `<partition>/libraries/<plugin_uuid>.db` + `WAL + NORMAL` + 懒打开连接池，将最后 6 个遗留插件（`goals`/`feed`/`coding`/`schedule`/`risk`/`inbox`）迁出 `molis-work.db`，彻底删除 `databases.project`/`databases.home` 与双套宿主，仅留唯一 `PartitionPluginHost`（2026-12-19 [决定 107](#decision-107) 正式登记 `evaluation.db` 为 Home 第 5 库显式豁免，不再受「Home 至多四库」限制）；
  - **统一单扩展进程（A1，VS Code `ExtensionHost` 模式）**，废止双轨执行与原 `D-67` 内置同进程特例，整删 `packages/plugin-sandbox` macOS-only Seatbelt 与 4,232L 重复 `installed-*` 宿主；
  - **统一按需懒加载 `srcdoc` iframe（A2，废止原 `D-66` 双轨）**，将 `goals` 迁入 `clientFactory`，无限分屏仅挂可见 N 格，创作台/外部插件共享同一前端渲染能力；
  - **彻底拆除 129 文件 14,496L + 4.14MB 刚性 Studio 审讯机/11 组件 JSON 树/380 份锁死回放引擎（`STUDIO-01..STUDIO-24`）**，重塑 Plugin Studio 为三大支柱（~1.5–2K LOC）：复用 Prologue 循环直写标准 `PluginDefinition` TS/HTML/CSS 的特化 Coding Agent ＋ 透明可开关/可编辑的 **`PluginStudioAdvancedSettings`**（含 `platformIntegration` 引导 `S01..S22` Manifest/刷新/分页流式适配）注入 Builder System Prompt（纯软指引绝不硬拒）＋ 临时分库/`ExtensionHost`/实时 `srcdoc` 预览的 **Isolated Test Sandbox**（一键安装始终可用）。
- ④ **取消插件/Skill/Character 版本号与冗余 Schema 校验 ＋ 唯一 UUID 身份 ＋ 同名交 AI 判断 ＋ 按修改权限防乱改 ＋ 可选轻量迁移工具**：
  - 删除 8 个插件升级文件 + 22 个休眠 Home/SQLite 升级连续性文件 + 重型 `home-restore` 日志引擎（精简为 ~350L 热备/APFS 克隆）+ `tooling/versions.json`/5 版本脚本/2,270 处 `/* @version */` + 运行时 `output_schema`/938 处 `additionalProperties: false`/`@1` 后缀 + 50 份版本测试 + 24 份 `upgrade-continuity`/`S-upgrade-*` 文档；
  - **彻底去除 Skill 与 Character（角色）的版本概念，永远只留用最新版**（拆除 `modules/characters/` 多版本发布/历史版/回退/双版本号、Skill 递增整数版号链及 Prologue `skill/`/`character/` `id@version` 强制版号，防乱改统一交由 `UnifiedPermissionService` 配置「谁能修改」——默认仅本人或显式授权主体可改，未授权插件/模型只读不可擅改）；
  - 插件 6 套标识坍缩为唯一 `plugin_uuid`、允许插件同名，`CapabilityRegistry` 含 `plugin_uuid`、清 14 处 `found !== "one"` 硬失败、`find-capabilities` 取消 8 条截断完整返回 `{ plugin_uuid, name, official, summary, capabilities }` 交 AI 判断（覆写 12-18：返回里不再有 `official`，见 [129.md「用户已定」](batches/129.md#batch-129-design)）；
  - 插件升级 = 新插件，仅当新插件主动声明 `supersedes: <旧 uuid>` 时提供轻量可选迁移工具包（受控只读旧分库 + 可选一键继承旧权限），旧库留作备份（12-30 [决定 150](#decision-150)：本人改自己做的插件除外，一直是同一个）。
- ⑤ **默认长期授权 ＋ 域内跨能力默认放行（`via: "scope_default"`）＋ 跨空间极简（个人空间特例）＋ 卸载重装不清理 ＋ 行为即授权 ＋ 跨时间收口 `UnifiedPermissionService` ＋ 目录两层模型**：
  - 所有授权按稳定 `(scope, subjectKey, capability)`（插件键 `plugin:<plugin_uuid>`）持久化存储，寿命仅二元——**默认 `permanent`（跨重启/升级/切分支/工作树变动/卸载与清数据卸载后重装均绝不清理，仅手动撤销失效）** 与显式 **`once`（仅本次）**；
  - **新增 Layer 3 域内跨能力默认放行（`via: "scope_default"`）**——同分区已启用插件之间以及调用工具/场景/技能/连接器/已连 MCP/平台服务一律默认放行，子代理/工作流/定时任务完整继承父级权限，清零双仓 78 项多余跨能力拦截（Work `XC-W01..W50` + Prologue `XC-P01..P28`，含删除 `effect-policy/core/rules.ts` 禁通配放行硬拒与修 `tauri.ts:525` `beforeDispatch` 首轮崩溃），仅对 Bucket C `C-02..C-09`/`C-11` 与 `D-13` B 设门；
  - **跨空间使用场景极简化**：普通项目空间默认互相隔离、不跨空间使用（不建复杂多对多跨项目授权矩阵，用户亲手发起的推送/搬运与 `⌘K` 本人直达不受限）；
  - **个人空间是唯一特殊空间**，默认仍不跨空间，直接在**个人空间的「空间配置」**下提供显式「允许跨空间使用」开关 ＋ 允许使用的空间多选清单（统一落入 `UnifiedPermissionService` 长期持久化，手动关开关/取消勾选即时撤权守 `C-09`，取代原深藏于助理设置页的逐项目 × 逐字段 `assistant.overview_grants` 复杂矩阵，已勾选空间的摘要与正文长期可读、不再按次询问）；
  - 彻底删除 `D-21` `TTL 24h`、`duration: "once"|"session"|"project"|"always"`、10 处卸载清权、15 处人工 TTL 与 14 处环境/哈希/inode 自动作废；
  - 10 类自然行为落实 **Action-as-Grant** 消 18 处弹窗；
  - 11 个跨时间业务模块清除私有权限表/快照/TTL 仅走薄三口（`check`/`recordGrant`/`onRevoked` 守 `C-09`）；
  - 落地目录极简两层模型；
  - 严禁外部私建平行 `*-authority.ts`。
- ⑥ **包/调用链/代码边界/调用关系绝对清晰零特例 ＋ 双仓 41 项高价值 P0 不必要区分全整合 ＋ 终检 28 项全端补盲（`BLIND-01` ～ `BLIND-28`）＋ 全量文档与三套 Skill 随代码重写闭环 ＋ 严守 5 项保留边界**：
  - 整合 29 项 Work P0 与 12 项 Prologue P0（`PS-01..16`）并入 `113-2` ～ `113-7`；
  - 硬性要求改造完成后**包边界、单向依赖、五大主调用链（权限/插件/模型/动作与内部网关/刷新与推送）与跨模块调用关系绝对清晰、零环零绕路、尽量清零历史边界豁免白名单**；
  - 同步纳入全端终检补盲 `BLIND-01` ～ `BLIND-28`（登录仍为必需、已登录后离线或令牌过期绝不锁死本机 SQLite、`focus` 鉴权节流；贯通 Desktop login shell / `prologue-node.ts` / Prologue `node-outbound.ts` 企业代理与自签 CA、补齐 Ollama/LM Studio/Gemini 模板与修空 Key `replaceAll` 乱码、OpenAI `max_completion_tokens`/Anthropic `budget_tokens`/0 字节断流重试；补齐 Desktop 落盘轮转日志/WebView 缩放与窗口几何记忆/单实例锁/`mailto:`/Dock 全屏/原生选择器与 Rust 3→1 HTTP 栈；在严格保留 `D-40` B 多步向导下修通模型页去强探活与无 Key 本地模型、`draftWords` 脱离 `grantText`、瘦身 `plugin-cli` 4 命令与外部 MCP `workspace_default`/自动解析、修复 macOS WKWebView 空 MIME 附件与 `⌘K` 跨项目/`srcdoc` `MessagePort` 高亮；对齐 `113-5` Rust `server/src/sync/protocol.rs`/`server/src/im/subjects.ts`/`signed-role-installations.ts` 的 `plugin_uuid` 兼容；下线 Goals 耦合 LAN Continuity/`apps/server` 与独立 `packages/im-ui`，生产启动解耦 `horizontal/evaluation`，开发态 `/__ui/catalog` 剥离出生产包，合并单消费者微包）；
  - 硬性要求 `113-2` ～ `113-8` 随代码同步完成全仓文档、平台/系统/横向/模块手册、包 `README.md`、AI 评审提示词（`docs/prompts/`）、中英文入口文档及三套 Skill（`skills/molis-plugin-dev/` 32 份、`skills/molis-design-ui/` 9 份、`skills/molis-prologue-ai/SKILL.md`）与上游 Prologue 文档/模块 README 的终态全文重写并摘除全部过渡头注；
  - 100% 严守 5 项用户保留边界（`D-12` 保留 `111` 原案且因全插件独立分库走统一 3 库链、`D-13` B 个人空间默认盲+空间配置跨空间开关勾选允许空间、`D-40` B 保留首跑向导与桌面二进制全屏更新确认页本体、`D-54` 不打断在途 `109`、`D-62` `113-7` 唯一 Prologue 换包，及保留 `.github/workflows/roadmap-board-sync.yml`）；
  - 排期 `109 → 113 → 110 → 111 → 91/104/105 → 43..90 → REL → SRV`，`113-1` 零等待先行并关停 5 条废弃 BL 入墓碑，`113-8` 关门清零全部死码（含旧 Studio 4.14MB 回放夹具、7 项新识别死文件与 `C1..C11` 私有钩子）、包/调用链/边界零特例终审、文档/Skill 终态总验、482→45 黄金 E2E 与 `C-07`/新 `C-10`/`L5-01..14` 回归解锁 `110-1`（验收 `SLIM-01` ～ `SLIM-20`）。

**2026-11-29 用户补充裁决（修订本决定对应条款，细则见总规范）**：
- ① 登录仍为必需，撤回 `BLIND-09` 免登录方案，保留已登录后断网或登录过期不锁本机数据（`BLIND-10`）；（2026-12-24 本人看过具体场景后重申「先登录」：没有人登录时只有登录页，这台电脑的本地空间也要登录后才能打开；[#3811](https://github.com/molis-ai/molis-work/pull/3811) 曾放开，已收回。）
- ② `D-13` 修订为在个人空间「空间配置」勾选即长期授权、双向生效、不再按次询问；
- ③ 外部插件直接使用本机文件或网络须在 Manifest 声明并在安装时征得一次同意，`official` 与官方 UUID 只认自带清单（覆写 12-18：`official` 已删，官方 UUID 仍只认发行版的预装清单，见 [129.md「用户已定」](batches/129.md#batch-129-design)），外来包撞上已装插件身份时问一次替换；
- ④ 施工上先合 `113-3A` 合同与身份先行，先后见总规范 §7.1；
- ⑤ 判断规则与 Skill、Character 一样去掉草稿/发布双轨，保存即生效、只留最新版，修改权同走「谁能修改」；
- ⑥ 代码复查补漏 `SUP-01` ～ `SUP-11` 并入对应子项（总规范 §5.8）；
- ⑦ 同一个目录可被多个项目同时关联（含共用输出目录），本人亲手做的跨项目引用按行为即授权、不做严格限制；电脑操作截图保持 30 天自动清理；
- ⑧ 第 113 批按分线分波并行推进，不按一项一个 PR、不限单写手（本批对决定 28、31、34 的例外，细则见 [113「并行执行方案」](batches/113.md#batch-113-parallel)）；
- ⑨ 每个资产一个唯一 UUID、别处只存引用与当时信息，取消跨库同提交，全员 `WAL` 不留例外；项目库不存产物，多人共享时发布的人按 UUID 上传、其他人按 UUID 下载；
- ⑩ 验收证据不分档（`D-35` 取档位整个去掉）；
- ⑪ 不面向用户的内部提示词不在设置里展示，其余提示词全开放改写；
- ⑫ 创作台在波 2 删旧做法，接受到波 3 之前装不上、跑不了的空窗；
- ⑬ `id_ecdsa`、`id_dsa`、`.netrc`、`.git-credentials` 补进 AI 读不到的名单；
- ⑭ 重复调用与连续失败不自动中止，只把事实交给模型自己判断并提醒用户；断线自动重试有次数上限；
- ⑮ 繁琐型门禁整堆拆除（含页面资源与首屏字节改为按需工具），沾安全的四道分别处理，六项暂留到 `113-8`；
- ⑯ 删门禁连带删自测被自动安全检查拦下时不绕过，由门禁线在自己的会话里请用户确认；
- ⑰ 对象移到别的项目时，已固定的版本跟着走；
- ⑱ 不可逆的界面操作批准并记住后在该站点长期有效，不收紧；
- ⑲ 抓网页、网页搜索、语音转写算读、不弹审批；
- ⑳ 为后续「创作台专项」留位的五条前瞻要求（可挂角色定义的子代理、设置给角色留位置、沙箱可并发且预览有地址、草稿归个人、保留动效），本批只留位置。

### <a id="decision-71-detail"></a>决定 71 · 11-29

> 对应总表：[决定 71](#decision-71)

**创作台合成一个专项（第 [114](batches/114.md) 批）**（用户 2026-11-29 逐项拍板，讨论记在 claude.ai 文档「创作台：功能、生命周期与动线梳理」）：

- ① **合批**：[48](batches/48.md)、[68](batches/68.md)、[73-A](batches/73.md#batch-73-item-1)、[77](batches/77.md)、[78](batches/78.md)、[82](batches/82.md)、[83-A](batches/83.md#batch-83-item-1)（含 `83-B` 的两条创作路径）与 [91B-1](batches/91b.md#batch-91b-item-1)
  - 创作台表面并入 114；`73-B`、`83-B` 全站智能呈现与三语文案、`91B-1` 其余表面留在原批；
  - 一批 8 步按序各开一个 PR（底座 → 新界面与写新插件主链 → 安装预演与评测集 → 改已装插件 → 14 个样例与分享 → 场景组装 → Alchemist ∥ CGS → 整项验收）。
- ② **开工**：等 `113`、`111`、`91`（`91-0c`、`91A`）、`91B-1`～`3`、`104-1`、`62`、`63-2`、`64-2`、`70-7` 全部合入后再开工，中间不停（**2026-12-06／12-08 已由[决定 86](#decision-86) ③ 与[决定 87](#decision-87)修订**：`114-1` 在真实底座前置 `113 + 91B-0 + 127-1 + 62-4A + 62-4B-1` 合入后即可提前开工（原列的 `W0-P` 按[决定 114](#decision-114)不再是前置）；`114-1` 以 `127-1` 骨架起步，`127-3` 拆出的成员技能包合入后接入、`114-8` 收官前与 `127` 全量对齐）。
- ③ **形态**：
  - 入口是一个单纯的对话框、引导式对话问清需求，默认先出 2～3 个方案，阶段条只报位置不锁顺序，预览即试用，代码默认不显示；
  - 创作台是 Coding Agent 的一种模式，不依赖 Coding 插件；
  - 对用户只露一个创作助理，设计／前端／后端／QA／迁移为平台角色定义的子代理，收在 Advanced Settings；
  - 写插件与搭场景同一入口同一对话。
- ④ **归属与修改**：
  - 草稿和插件归个人（产权属个人），项目只使用已发布的插件；
  - 同一份草稿反复试装覆盖同一插件；~~从已装插件修改才起新插件；安装新插件时问一次是否停用旧插件~~（12-30 [决定 150](#decision-150)：从已装插件修改也是同一个，没有旧插件要停用）；
  - ~~迁移由迁移成员写好并在沙箱用旧数据副本跑过，失败则不装新插件~~（同上改：旧数据怎么抄由迁移成员写好，在副本上跑过，失败则不换）；
  - 任何插件都可只读包文件拿来参考；
  - 场景直接改、采用即覆盖。
- ⑤ **能力边界**：生成的插件可自绘界面（平台只提醒用组件板，`skills/molis-plugin-dev/ui.md` 随改），可有后台任务、联网与读本机文件（安装时逐项同意）；QA 先用本机浏览器，没有再征得同意下载。
- ⑥ **其他**：现有创作台动效保留并打磨、跟真实进度走；14 个样例在创作台首页与插件市场两处都放；分享只做导出文件与导入预览（市场与签名以后）；评测只在「设置 › 评测」。
- ⑦ 113 K 线把 Agent 循环留成能挂子代理、Advanced Settings 能按角色分、沙箱可并发、草稿放个人层、删旧 DSL 时保留 `as-*` 动效清单。

### <a id="decision-72-detail"></a>决定 72 · 11-30

> 对应总表：[决定 72](#decision-72)

**后续批次系统复查六项**（用户 2026-11-30 逐项拍板，修订[决定 70](#decision-70) `D-12` 与[决定 66](#decision-66)统一分区规格 §7.2～7.3）：

- ① **推送改为「发布 + 引用」**：
  - 个人空间把一版固定成带资产 UUID 的已发布版本（主人一个库、一次提交），项目只登记引用（主人 `plugin_uuid` + 资产 UUID + 当时的标题、类型、时间、修订号），使用时按 UUID 只读取用；
  - 项目成员要改就「在项目里另存一份」，成为项目自己的对象；
  - 原件发布新版后项目里提示「有新版」、点一下原地换版（不断项目里的关联），旧版引用照常能打开；
  - 原规格已有的「撤回」保留，撤回后项目里只剩当时的元信息；
  - 由此不再做三库同卷原子提交与 `packages/storage` 跨库事务升级、私有回执、不预记三步与 `S-push-ledger-repair`、`push_superseded` 与再推覆盖／冲突弹窗，与[总规范 §5.9](../../slimming-and-unified-permissions/spec.md) 第 1 条「资产唯一 UUID、只存引用、无跨文件同提交、全员 WAL」一致；起因是 SQLite 在 WAL 下跨库提交不保证几个库一起成败。细则见 [111](batches/111.md)。
- ② **上游换包维持三次**（`113-7`、`62-0`、`65-0`），不合并。
- ③ **[114](batches/114.md) 的前置维持[决定 71](#decision-71)原定**，全部合入后再开工、中间不停。
- ④ **[105](batches/105.md) 在 `113-3` 合入后先重划范围**：保留防命令注入护栏、审批列表局部刷新、子代理终态缓存、主线增量校验、「AI 记下的约定」就地改与预览写按钮禁用，删掉已被统一权限服务覆盖的部分。
- ⑤ **评测统一格式、合并录题**：
  - [63-2](batches/63.md#batch-63-item-2) 定统一的评测样本格式与录入方式，各批只按它录；
  - [67-2](batches/67.md#batch-67-item-2) 改为一次「评测集录入」，同时收 Coding 八类真任务与当时已有的全目录技能评测题（原 [89-C](batches/89.md#batch-89-item-3) 的录题部分），CGS 技能的评测题随 [114-8](batches/114.md#batch-114-item-8) 录；
  - 89-C 只留跑完后的弱效技能分级治理。
- ⑥ **文字口径**：第 [90](batches/90.md) 批、[发行批](release-batch.md)与[服务端批](server-batch.md)的范围改为 01～114；[113](batches/113.md) 门禁线的两个分支改称 GA／GB，与[决定 66](#decision-66)的防回流门禁 G1～G5 区分；[54](batches/54.md)、[70](batches/70.md) 按决定 70 校准。

### <a id="decision-73-detail"></a>决定 73 · 11-30

> 对应总表：[决定 73](#decision-73)

**产品功能按模块合成专项（第 115～126 批）**（用户 2026-11-30 拍板，沿用[决定 71](#decision-71)创作台专项的做法）：

- ① **底座不动、功能成线**：
  - 平台底座批（`109`→`113`→`110`→`111`、`91`、`91B`、`104`、`105`、`62-0`／`62-1A`／`62-2/3`、`63`、`65-0`、`56-3`）照原排；
  - 原来一批里混着几个主人、几件不相干事的产品功能（如 43 的助理团与 Dataset），按模块收成 12 条专项：[115 Coding ](batches/115.md)、[116 记忆](batches/116.md)、[117 个人助理](batches/117.md)、[118 引导与场景包](batches/118.md)、[119 情境与 Shelf ](batches/119.md)、[120 输入与回执](batches/120.md)、[121 智能呈现](batches/121.md)、[122 主线](batches/122.md)、[123 文稿与数据](batches/123.md)、[124 资料与外部连接](batches/124.md)、[125 日程待办与提醒](batches/125.md)、[126 外观与语言](batches/126.md)；原项到专项各步的对照见[依赖图 11-30](dependencies.md#deps-2026-11-30-module-lines)；
  - 原批保留编号、原文与锚点，只写去处；每项「做什么」仍以原批那一行为准，排期、顺序与前置以专项文件为准，原批的 Goal Prompt 不再使用。
- ② **每条专项的做法**：
  - 一个主会话从头做到尾，每步一个 PR、前一步合入再开下一步，跨专项只等写明的那一步；
  - 第一步先做本模块体检与定样（现状、债、体验，删掉已被别处做掉或重叠的部分，出整套高保真原型给用户定，随第二步合入）；
  - 末步整项验收，按 `63-2` 的统一格式录本模块评测题并跑出基线。
- ③ **阶段验收照留**：[57](batches/57.md)、[76](batches/76.md) 都保留，前置改为各专项里属于该阶段的那几步；76 只等 `126-2`（外观自定义），不等 `126-3`，免得与 `121-4`（原 `83-B`，等 76）成环（`126-2` 自 2026-12-23 起暂停，76 不再等它，[决定 117](#decision-117)）。
- ④ **顺手归位**：
  - `86-B` 并入 [114](batches/114.md) 作第 9 步 `114-9`；
  - `62-1B` 从底座 62 移进 124 专项第 2 步；
  - `56-2` 三语总复核不再单列，各专项边做边清三语，全站最后一次并进 `126-3`（原 `71-2`）；
  - `105` ③「AI 记下的约定」当场改随记忆专项 `116-3` 做。
- ⑤ 第 [90](batches/90.md) 批、[发行批](release-batch.md)与[服务端批](server-batch.md)的范围随之改为 01～126。

### <a id="decision-74-detail"></a>决定 74 · 11-30

> 对应总表：[决定 74](#decision-74)

**提示词与文案资产治理单开第 [127](batches/127.md) 批**（用户 2026-11-29 逐项拍板 12 条口径，2026-11-30 定批次位置；需求见[提示词与文案资产治理](../../archive/prompt-governance/spec.md)，依据是同日的[文案资产盘点](../../archive/prompt-governance/inventory.md)）：

- ① **新包**：提示词与角色提示词升格为独立包 `horizontal/prompts`（暂名），技能目录仍留在 AgentDefinitions；推翻 `PACKAGE-BOUNDARIES.md`「不另建包的横向能力」里关于提示词的部分。
- ② **模型侧统一英文、一份正文**：平台与官方插件写给模型的文字只留一份英文，中文、日语都靠调用时注入回复语言；用户改写一份覆盖所有语言；系统技能正文只留英文。
- ③ **去版本**：正文哈希替代提示词版本号。
- ④ **不替用户把关**：正则拒存、字数退回、无引用不保存一律改温和提醒，照存。
- ⑤ **修订[决定 67](#decision-67) ④**：四类合成三类——`editable`、`internal`（原 `protected` 与 `platform-fixed`：不展示、不导出、写入一律拒绝，但必须登记）、`user-owned`；`104-1` 的 `reply_language_policy` 改用本批的 `reply_language`（`"follow"` / `"none"`）。
- ⑥ **四类分工**：系统提示词只管平台运转与个人助理、内置角色本身怎么工作；场景方法一律做成 Skill，装配给 Character，按需读取；能力内部的单次调用仍是指令，可引用 Skill 正文；硬规则不进 Skill。
- ⑦ **创作台与开发文档**：开发规范按 114 拆成各成员 Character 的技能；`AGENTS.md`、三套开发 Skill、开发手册改英文单份。
- ⑧ **排期**：
  - `113` 全部合入后开工，与 `110`、`111` 并行（2026-12-03 审校补充：`127-5` 排在 `111-3` 后，只收口已落地手册与反填表软指引；**2026-12-08 [决定 87](#decision-87) 明确 G-11 交割边界**：`113` 已完成 3 份英文单份终稿手册 `PARALLEL-DEVELOPMENT.md`/`agent-host.md`/`PROLOGUE-AI.md` + 全部 3 套英文 Skill + 评审提示词，其余开发手册统一在 `127-5` 一次性转英文单份终稿）；
  - 5 项各一个 PR；
  - `104-1`、`123`、`126-2` 等 `127-1`（`115`～`122`、`124`、`125` 经 `104` 间接等 `127-1`），`62-1A`/`62-4B`/`115-2`/`116-3`/`117-2`/`118-2`/`119-2`/`124-3`/`70-10` 等 `127-2`，`115-2`/`119-5` 等 `127-3`（`127-3` 独占 `recipes.ts → Skill`），`126-3` 等 `127-4`；
  - `114` 开工门禁已由[决定 86](#decision-86) ③ 与[决定 87](#decision-87) 修订为 `114-1` 等 `127-1` 起步、就绪后消费 `127-3` 技能并在 `114-8` 收官前对齐 `127` 全量。

### <a id="decision-75-detail"></a>决定 75 · 11-30

> 对应总表：[决定 75](#decision-75)

**记忆按「分类 → 卡片 → 记忆」组织、记情境与底层规律（第 [116](batches/116.md) 批记忆专项）**（用户 2026-11-30 讨论中逐项定，细则见 [116「记忆怎么组织」](batches/116.md#batch-116-design)）：

- ① **结构**：
  - 每个插件或场景（Coding、会话、任务等）一个记忆分类，分类下多张卡片（一个主题一张，可有多张默认卡）；
  - 分类与默认卡由插件在 Manifest 申报，官方、个人、第三方同一套写法，装好后用户可改名、加删卡、自建分类；
  - 卡片装同一主题的多条记忆，一条可挂多张卡、正文只存一份；
  - AI 按卡片说明自动归卡，新建卡由用户建或 AI 建议、用户点头。
  - 修订[记忆策略 spec](../../prologue-memory-strategy/spec.md) §4.4「首期不做终端用户自定义分类」。
- ② **召回逐层展开**：卡片目录（每次都带、有预算）→ 卡片摘要 → 逐条与原话；常驻层放卡片目录与经用户确认的规律。
- ③ **保留期**：每条带本次会话／短期／长期，短期到期自动退出，短期例外不覆盖长期偏好。
- ④ **记情境不只记结论**：每条带当时情境、原因、出路与适用条件；权限、额度、可用性等会变的状态不当事实记，用前向主人现查；一次失败不升格为长期规律；不靠禁令或正则兜底。
- ⑤ **挖底层规律**：原话 → 情景 → 规律三层，规律由空闲整理跨多条情景归纳，写明为什么与怎么用、挂依据、标适用范围，按 AI 记的处理（可否掉、升常驻或扩范围需用户点头），只提炼与协作有关的习惯与想法。
- ⑥ **参考 Claude 的记忆设计**：一句说明为判断相关而写、目录硬预算、纠正与认可都记、先查重再写、能从主人读到的不记、相对时间转绝对日期、召回标为背景、外来内容不直接成为记忆、压缩前先形成、无痕对话、摘要可改、记忆互相引用。
- ⑦ **待定**：卡片名单与范围（本人通用、个人空间、项目）怎么搭，由 `116-1` 体检给方案、随原型由用户定（2026-12-01 已由[决定 76](#decision-76) ③ 结清：唯一真值＋范围单/多选，废除跨项目复制）。

### <a id="decision-76-detail"></a>决定 76 · 12-01

> 对应总表：[决定 76](#decision-76)

**第 115～127 批全专项产品逻辑、生命周期与跨批架构逐批终审拍板**（用户 2026-12-01 逐批确认，衔接[决定 75](#decision-75)并修订[决定 68](#decision-68)、[决定 72](#decision-72)、[决定 73](#decision-73)与[决定 74](#decision-74)中对应条款）：

- ① **两处平台级前置底座收敛**：(a) 上游 `molis-prologue` 窗口 B3（消费 App [`62-0`](batches/62.md#batch-62-item-0)，零新增换包窗口）增补通用 **Goal 长跑原语**——`SessionObjective` 扩展 `kind: "verifier"` 验收回调且 `Clean Handoff` 跨新局自动携带活跃 `SessionObjective`，供 Coding（115）、创作台（114）、个人助理（117）共用（废除以 `MAX_STOP_HOLDS = 2` 的 `session-stop` Hook 硬撑多轮闭环的做法）；(b) 从原 `120` 批前置抽出通用运行时底座，在底座批 [62](batches/62.md) 增设 **[`62-4`](batches/62.md#batch-62-item-4)**（紧接 `62-1A`、与 `62-2/3` 并行，天然排在 `114`/`115`/`117` 及全部产品专项之前）：在技术层面全平台接入 **Prologue Runtime TaskBoard**（个人助理、Coding、创作台及未来增量插件平等原生接入，每个可派发任务无论单/多代理或 Plan/Goal 均先进 Runtime TaskBoard 并先给即时反馈再后台推进），同步消费 `62-0` 的 **3+1 运行中插话**（`补充`／`打断改向`／`/btw 只问不改` + 轻量 `排到本轮后`）与 Goal 模式底座。
- ② **[115](batches/115.md) Coding**：保留 `#2421` `Context Over Control` 与 `115-2A` 长程任务／多 Agent TaskBoard 协作，并在之上交付一等公民「标准／Goal 长跑」切换（自动 `Clean Handoff`，仅硬门禁/停滞停泊通知）；旧 `coding.plan.v1` 合并入**交互式规划页（`115-10`）**（去斐波那契估点/繁琐修订，确认即交 `115-2A` TaskBoard 按切片进 Goal；现代化 `115-11` 复用只读发现 Skill＋规划页＋切片 Goal）；**彻底删除原 `65-2` AI 低风险代批**（只靠 OS 沙箱＋两档目录信任＋长期记住规则）；Hooks 砍除逐次脚本 SHA-256 哈希硬拦（守首次/配置变更 diff 确认＋禁 AI 改 `.molis/hooks.json` 与脚本＋OS 沙箱）；主路径 ≤4 轻量控件，完整 PR/CI/签名归 **`plugins/native/git`**（支持手动点「去修复」及授权仓本人 GitHub 评论指令且严格只读 base 配置），外部会话控制归**平台统一会话条**，右栏浏览器与桌面操控**人永远最高优先**且 Coding 与助理共享单 FIFO 排队条；写后轻量语法/类型检查与写后 Hooks 串行合并报错当轮自修，Fork 零弹窗秒开，`/btw` 纯只读临时问，CLI 自动识别 TTY/非 TTY；**两波定样＋16 步重排**（高频低依赖先落）；**评测（`115-13`/`115-14`）去重重自写大题库并解耦他批技能题**，改为**公开基准（Terminal-Bench／SWE-bench Verified 精选子集）+ 5～6 条 Molis 独有黄金 E2E**；新面板懒加载、100% `mw-*` 零增 `styles.ts`、边做边清死代码。
- ③ **[116](batches/116.md) 记忆**：衔接[决定 75](#decision-75)三层结构（自定义大分类 → 主题档案卡 → 原子条目；底层保持 Prologue 单表 `MemoryRecord`，`home.db` ≤3 张轻表［已由[决定 113](#decision-113)放宽到本地 4 张］），结清其第 ⑦ 条待定：**彻底废除「跨项目复制记忆」**，每条记忆唯一真值、范围按全局／仅个人／指定项目（单/多选）配置，跨空间对齐 D-13 双向个人空间开关，每类/卡 4 项可配（存用说明、默认范围、召回方式 Zone 1/Zone 4/点名、允许 AI 自动追加）；会话内短期记忆归 Prologue Session/Context 不进记忆页；默认**最省心自动记**（AI 偏好/习惯/经验经可信策略直接生效，随时一键改/忘，仍严守底线 #5 不可动人工项；仅改人工项/升 Zone 1 常驻/升全局进待确认）；重做「设置 › 记忆」＋只读对话窄侧栏共用同一滑出抽屉［已由[决定 130](#decision-130) 改］；Dreaming 空闲静默（≤5% 预算［已由[决定 130](#decision-130) 改］、零弹窗、日报轻提）；合并 Molis 会话与外部会话成统一「历史对话检索」；`116-2` 拆 `service.ts` 顺手清旧死代码；`116-5` 改用**公开长记忆基准（LongMemEval／LoCoMo 精选子集）+ 5 条黄金场景**（覆盖决定 75 全部行为验收项）。
- ④ **[117](batches/117.md) 个人助理**：同步支持轻量 **Goal 长跑**（尤其助理团协作）；概念收拢为 3 个大白话模块（认识你／定时简报／主动帮手），**彻底删除「观察试用（Shadow Trial）」**；多日错过合并为 1 份覆盖离线期的最新简报；主助理自动派发＋随时 `@角色`；保留原 9 步结构（2026-12-01 已由[决定 77](#decision-77)增补 [`117-10`](batches/117.md#batch-117-item-10) 工作终端扩为 10 步），旧债清扫与 6～8 条黄金 E2E 验收分清。
- ⑤ **[118](batches/118.md) 引导与场景包**：确立「30 秒快进轨＋随时跳过直达工作台」（≤2 句补问、示例数据可选不强塞），保持原 7 步结构。
- ⑥ **[119](batches/119.md) 情境与 Shelf**：清除过时「材料篮」旧称（统一用纯平台 **Shelf**），厘清常驻暂存 **Shelf** vs 可选插件 **Inbox**；工具栏拆分「让 AI 记住（→ 116）」vs 建待办/放收件箱/存 Shelf，「问一句」复用 `/btw`；macOS 保留全局快捷键、系统服务/快捷指令/App Intents 与边缘投放轮盘，**砍掉自定义触控板手势**。
- ⑦ **[120](batches/120.md) 输入与回执 & [121](batches/121.md) 智能呈现**：120 批的 Runtime TaskBoard＋即时反馈＋3+1 插话底座前移至 `62-4`；单/多选器、推荐下一步按钮、轻量动作卡等交互控件移交 **121 批**统一治理；120 聚焦双通道离线语音（`120-2`）、对话输入对象关联回执（`120-3`）、材料触发推进（`120-4`）及其余场景与增量插件平等收口（`120-5`，不给简单短任务硬套重型聊天回执）；121 聚焦对话内嵌临时聚合工作卡、分区首页按需「智能整理」（默认确定性极速，显式触发才调 LLM）与全产品右下角待处理决策卡叠，动态下一步推荐按钮位置留 `121-1` 全宽＋600px 分屏原型拍板。
- ⑧ **[122](batches/122.md) 主线**：保留完整主线定位（左上角 `项目 › 事项` 工作现场切换、「整理主线」视图、轻事项↔插件对象双向互转、消费 `overview_projection` 的个人跨项目主线总览），并**升级助理智能**为主动发现跨主线/跨事项/跨项目的依赖、阻塞、冲突与共享材料关联并提建议（绝不擅自切换）。
- ⑨ **[123](batches/123.md) 文稿与数据**：Dataset → PPT 图表采用「草稿态一键刷新最新数据＋定稿/导出冻结快照」；AI 出处与可编辑标记（`123-5`）轻标强溯源，用户编辑后视觉标退场、导出 `.docx`/PPT 100% 干净零残留，详页按 `plugin_uuid`＋资产 UUID 可查（`123-5` 自 2026-12-22 按[决定 115](#decision-115)暂停）。
- ⑩ **[124](batches/124.md) 资料与外部连接**：`124-2` 真实联调优先聚焦高频核心连接器（GitHub、Gmail、Google Calendar/Drive、RSS/YouTube 字幕、三家网页搜索）＋通用 MCP，其余按四级通用路径不卡路线；`124-6` 材料变更重看先在 Cognia 落地并暴露平台通用查询口供 Pages/Briefs 复用。
- ⑪ **[125](batches/125.md) 日程待办与提醒**：**`Schedule` 收口为纯后台定时触发器**，人用日历/日程全归 **`Jelly`**、待办/催办全归 **`Todo`**（共用平台重复规则与到期简表）；**全平台通知升级为通用 Opt-In Manifest + 平台能力（`notifications.channels`）**，各插件与平台能力自注册通知渠道与推荐默认档位（强触达／温和知会／纯静默／关闭），用户在「设置 › 通知」自由勾选，平台不替用户做判断（同步扩展 Manifest、开发手册与创作台指引）。
- ⑫ **[126](batches/126.md) 外观与语言**（外观自定义 `126-2` 本期暂停，[决定 117](#decision-117)）：**精简掉本地字体导入**，聚焦内置皮肤＋结构化 JSON 配色编辑/导入导出＋助理做皮肤＋纯数学无阻塞可读性温和提示＋中日文 `0` 字距＋一键救回默认；界面语言纯全局个人偏好（中/英/日无刷新），模型层固定英文单语；`126-3` 以全站黄金 E2E＋视觉/缺键清零验收为主，仅给「助理做皮肤」留 2～3 条轻用例。
- ⑬ **[127](batches/127.md) 提示词与文案治理**：正式定名 **`horizontal/prompts`**；沿用[决定 74](#decision-74)全部 12 条口径；`127-4` 将未引用界面词条升级为 CI 报错；`127-3` 同步对齐上述 115–126 架构调整（去 Schedule 日程角色、独占 `recipes.ts → Skill` 迁出）并在搬迁前保留一次本机默认模型轻量对照；`127-5` 排在 `111-3` 之后只收口已落地 `113`/`111` 手册的英文终稿与决定 79 反填表软指引，6 份 Opt-In 合同（`notifications.channels`、`conversation_board`/Goal、统一 `side` 槽、`ActionCardDeclaration`、`promote_target`/`watchChanges`、`materials.extract`）的开发文档与 Skill 按[决定 78](#decision-78) ④ 由各自落点 PR（`125-3`/`62-4A`/`91B-0`/`121-2`/`124-6`/`119-5`）同刀追加，绝不在 `127-5` 提前写未落地接口。

### <a id="decision-77-detail"></a>决定 77 · 12-01

> 对应总表：[决定 77](#decision-77)

**人用的工作终端入口收进个人助理；Goals 不再用终端；插件用终端的能力保留、共用同一套底层**（用户 2026-12-01 提出并定三条，修订[决定 70](#decision-70)总规范 §5.7 的 `S18` 与[插件同等地位](../../archive/plugin-equal-standing/spec.md) `PEQ-17` 的「插件申报对象终端」）：

- ① **现状**：终端进程早已归平台（`horizontal/runtime-host`）。上面有两层：
  - 「对象终端」（`system.work-terminal`，插件只申报对象类型和一段推进说明，Goals 是唯一使用者，并在自己页面里嵌了一块终端区）；
  - 「插件自己开终端」的通用能力（`services.terminals`，权限 `terminal:run`，目前只有置物架的「对话终端」在用：点一下在终端里打开本机装的外部 AI 工具，围绕置物架里的资料聊）。
- ② **人用的工作终端入口在个人助理里**（用户选「只在个人助理里」）：~~打开时把当前操作、所在页面或当前事项的上下文一次带进去~~（2026-12-22 [决定 111](#decision-111) 改为不带入，助理读终端里的内容接着办）；「对象终端」这一层取消，原计划向全部插件开放的 Manifest `work_terminals` 不做。
- ③ **Goals 的终端界面与逻辑在第 [113](batches/113.md) 批删掉，接受空窗**（用户选定）：随 Goals 改成统一页面隔离一起删、不搬过去。从删掉到助理终端做好之间，没有围绕对象开工作终端的入口。
- ④ **助理终端排进第 [117](batches/117.md) 批**（[`117-10`](batches/117.md#batch-117-item-10)），界面先出原型给用户定。
- ⑤ **插件用终端的能力要有，且由插件控制**（用户原话：「能力要有，但是要复用底层同一套基础设施，插件调用终端的能力后续不直接被个人助理使用，而是个人助理或者AI通过插件的接口来使用，这个是插件控制的」）：保留 `services.terminals`（`terminal:run`），对全部插件同等开放；它与助理终端共用同一套底层终端基础设施，不另起一套；个人助理和 AI 不直接接插件开的终端，要用就调这个插件自己的动作。
- ⑥ **按原则定的落法**（统筹定，非用户原话，可改）：
  - 对象终端这一层（`work-terminal-service`、合同与 SDK 的 `work-terminal`、`defineWorkTerminalPromptAction`）在 Goals 放手后没有使用者，同批删净，只留共用的底层与工作台终端零件；
  - 角色页里角色运行输出下面的那块终端只接到宿主已在跑的进程上，能向它输入、调整大小、停止，不能开新进程，不算工作终端入口，不动；
  - 插件要让助理终端知道自己某个对象的上下文，用和助理同一套「对象上下文」申报（总规范 `S06` 的 `context_providers.subject_context`），平台不点名任何插件；Goals 那段推进说明改由这条路提供。（[决定 111](#decision-111) 起助理终端不带入上下文，这条申报只供助理本身使用。）
- ⑦ **同日补两条用户决定**：
  - **外部插件要用终端，安装时问一次**——能跑命令就等于能读写本机文件、能联网，所以和总规范 §3.4「它会用到本机文件／网络」放在同一句话里说明「它会在你电脑上运行命令」，同意后一直有效，可在「权限与放行」页撤回，之后插件开终端不再弹窗；随应用自带的插件视为已同意。
  - **置物架的对话终端也收进助理**——置物架里这个终端入口在第 113 批删掉，以后在助理终端里带上置物架资料的上下文、启动外部 AI 工具来做同样的事（`117-10`），之间空窗用户已知。（2026-12-22 [决定 111](#decision-111)：不再做。）删掉后暂时没有插件在用 `terminal:run`，能力照留。
- ⑧ **按原则补的落法**（统筹定，非用户原话，可改）：
  - `terminal:run` 的判定主体是插件自己（不是原调用方），按「执行命令」一类判；助理或 AI 经插件动作间接跑终端时，平台仍按执行命令判、走项目信任档位，不看插件给动作标的效应，原调用方是助理或 AI 不因此变宽。
  - 助理终端「仅限本人」做成入口限制（只有本人的受保护入口到得了，配拒绝测试），不做成可以授予的权限。
  - 插件终端与助理终端一样守目录范围：只读目录只能开只读终端（`D-10`）。

### <a id="decision-78-detail"></a>决定 78 · 12-01

> 对应总表：[决定 78](#decision-78)

**113 后 Goal 模式 × TaskBoard 正交架构、全仓后续批次校准与双仓通用化收口总拍板**（用户 2026-12-01 审阅 113 任务板重构定稿、Goal×TaskBoard 架构稿与双仓通用化深扫后逐项拍板，并经零冲突审校锁定 PR 拆分与唯一主人，修订[决定 76](#decision-76)中 `62-4` 与 113 重叠范围及 11-29 临时搁置条款）：

- ① **绝不打扰第 113 批（硬排期约束）**：一切新增优化、Goal×TaskBoard 深化与双仓通用化改造**一律排在第 113 批合入之后**，绝不向在途 113 或上游 T1–T6 塞新工作，也不拖慢 113 换包。全线遵循 **9 条架构优化原则（`P1–P9`）**：
  - `P1` 粒度无关原语向上、产品用法向下（三层正交）；
  - `P2` Context Over Control（规则进提示词与左移，零无意义运行期硬拦）；
  - `P3` 零特例与全平台平权；
  - `P4` 单一真值、单一写主人与单一执行笼；
  - `P5` 只在硬安全底线（Prologue 5 条、Work `C-01..C-12`、`L5-01..L5-14`）fail-closed，其余宽容自愈；
  - `P6` 默认长期授权、行为即授权与同域默认放行；
  - `P7` UUID 唯一身份、去版本与权限替代版本锁；
  - `P8` 刷新策略、业务限额与数据流主权归插件与消费 App；
  - `P9` 发布前零死代码、窄合同与活文档。
- ② **113 后 TaskBoard 归属与 6 项定案**：
  - (a) 113 缓建的**项目常驻板（`molis-project:<id>`）界面不另建第三张列表**，直接融入**项目首页（[`121-3`](batches/121.md#batch-121-item-3)）**实时区块与**主线工作线（[`122-2`](batches/122.md#batch-122-item-2)）**，并喂给 [`122-3`](batches/122.md#batch-122-item-3) 做跨对话文件重叠、依赖与等待链冲突检测（与 §5.9 第 31 条「闲聊不上事项线」一致）；
  - (b) 共享的 **`/plan → 对话任务板格（+ 可选 Goal）`** 中性原子写入原语落入 **[`62-4A`](batches/62.md#batch-62-item-4a)**，供 [`114`](batches/114.md) 创作台、[`115-10`](batches/115.md#batch-115-item-10) 规划页与 [`115-11`](batches/115.md#batch-115-item-11) 现代化共同消费；
  - (c) 外部 Coding 会话跟进（[`115-6`](batches/115.md#batch-115-item-6)）以 `report({ app: true })` 记为 **Coding 对话板上的格**，自动经宿主汇总到项目常驻板；
  - (d) 113 唯一的英文任务板提示词在 [`127`](batches/127.md) 登记为 **`internal`**（Q8 定稿；取消原 `board-wait` 拆 Skill 与已删 `goals.work_prompt` 改 Skill）；
  - (e) 子代理嵌套采用**可配置默认值 `SubagentLimits.maxDepth: 1`**（基于 Prologue 已有的可配置 `SubagentLimits.maxDepth` 做中枢协调默认策略，可按角色／插件配置覆盖，**绝非 SDK 或平台硬编码禁令**；默认配置下 `114-1` QA 返修走创作助理中枢、`115-8` 对抗验证由父 Coding 编排同级子代理）；
  - (f) 113 PR-3 产出的任务板离线回放评测集（`TB-06`）纳入 [`63-2`](batches/63.md#batch-63-item-2)「设置 › 评测」。
- ③ **Goal 模式 × TaskBoard 正交底座与 `62-4A` ∥ `62-4B` 拆分（`62-0` + `62-4A`/`62-4B` + `114`/`115`/`117`/`120`）**：
  - 保持上游 `TaskBoard`、`SessionObjective` 与 `Clean Handoff` 严格三路正交（`session/core/objective.ts` 100% 不感知任务板、零消费端业务词入 SDK）；
  - `62-0` 交付可序列化 `{ kind: "verifier", verifierId, params }` 条件与 `createRuntime({ objectiveVerifiers })`（只读 `{ session, run, evidence, board?, boundNode?, params, signal }`，由 `params` 携带可选 `scopeNodeId`/`objectiveTag`/`sinceVersion` 避免非终态长存对话板上的无关／停泊／外部格误阻 Goal 收口），SDK 原生前置短路 `park`（`park > stalled > continue > met`）、多信号 `progressed`、`AbortSignal` 透传且取消零写状态（守 `C-09`）、`next-boundary`/`interrupt` 插话清零 `stalledTurns`；
  - 交付单一幂等入口 `runtime.handoffSession({ from, boards?, idempotencyKey })`（`boards` 可选——省略则纯会话零任务板开销服务 1～3 级薄消费者，传入则经内部 `RunBoard.transferSession` **仅移交归属 `from` 的未完成格**绝不劫持他会话或外部格；扩展静止规则纳入 T5 `boards.unstartedResumes()` 与活跃 `continuation`；通过 `sessionSuccessor`/`handoffChain` 贯通 `subagent-input.ts`/`subagent-continuation.ts`/`waitSources.related`/`sameLineage` 支撑跨交接续跑交接前已完成子代理；交接格代次 `generation += 1`、Work 在 `S2` 启动前更新板归属映射以守 T4 `boardAccess`、封存 `S1`）；
  - `control.steer` 严格保持 **2 态轮内插话（`next-boundary | interrupt`）**，`after-run` 经既有持久 `session.queueInput()` 承载并随 `handoffSession` 顺延至 Goal 落定（明确区分轮内角色 `hand-off` 与跨会话 `Clean Handoff`）；
  - 用户手动停止保持 `SessionObjective` 静默 `"open"`（不自动重启或交接、保留板格），删除会话经 `agent.conversation.end@1` 取消整条 `S1..Sk` 等待并清理整链与 `boards.remove`；
  - **在 `62-0` 正式退役零消费者遗留 `orchestration/core/goal.ts`（`runtime.goals`）与内存易失 `HeartbeatRegistry`（`runtime.heartbeats`，可选周期并入持久 `LocalQueue`）**（覆写 11-29 临时搁置），并按真实代码校准窗口 B（移除已随 `113-7` 落地的 `ToolInvoker.invokeAll`/`runtimeProbeModel` 与 `code-mode` AST 扩展；补回尚未落地的 `read-resource`/`grep-resource`、`pinnedToolNames` 与 80% 资源自动 GC 入 `62-0`；`after-write-check` 改为同步/awaited 类型解析器 `resolveCheck(ctx)`［非异步 `tool-after`，保 `shell: false` 与相对 `cwd`］；`62-0` 仅清 `official.ts` 死字段、完整 `P1-1` `ScenarioPack→DynamicTool` 预设合流一次落在 `65-0`；顺补宽容 `ask-user` 解析与 `board-plan`/`board-revise` 默认 `onFailure: "block-for-human"`；上游按单刀短合同顺序切片合入后做一次换包）。
  - 原 `62-4` 拆为互不阻塞的 **[`62-4A`](batches/62.md#batch-62-item-4a) ∥ [`62-4B`](batches/62.md#batch-62-item-4b)**（均排在 `62-1A` 后、与 `62-2/3` 并行，去掉与 113 重复的基础接线与「每轮自动上板」旧口径；在 `118`/`119`/`121`/`124`/`125` 仅挂消费步、绝不阻塞各专项第 1 步定样）：
    - `62-4A` 交付 Goal×TaskBoard 通用底座（含 `scopeNodeId`/`objectiveTag` 归属核对）、3+1 插话与即时反馈、共享 `/plan→cells`、通用中性 `step_pause_mode`、Opt-In `conversation_board`/Goal Manifest+SDK、唯一共享 `/` `prompt-commands` 提供方，并退役 `ending-review.ts` 隐藏二次大模型裁判（保留确定性伪造 ID 清洗）；
    - `62-4B` 交付中性 Agent 会话底座（提取 Coding 会话/压缩/续接/材料层与统一 `agent-continuation-starts`）、结构化 `AgentReviewRow`（仅由 `121-2` 消费）、`agent-host` 二级结构化函数口（同服 `judgment-rules` 与默认模型自动划选 Context Bus / Jev）、类型化 `reason_code`/`activity_kind` 与单点 `agent-host` `project-guidance` 注入。
- ④ **双仓 113 后分窗通用化序列、4 处冲突唯一主人与 5 项 Opt-In 合同（严守全部安全护栏）**：按 **`91B-0 → 91B-1`** → **`62-0`/`62-1A`/`62-4A`∥`62-4B`** → **`65-0`+`116`** → **`115`–`127`** 推进（彻底消除 `91B-1`↔`62-4` DAG 环与巨型 PR 过载）：
  - (a) **[`91B-0`](batches/91b.md#batch-91b-item-0)**（管道与 `C-10` 隔离：修 `srcdoc` `client-lifecycle.ts` 与 `side-view-document.ts` `window.top.document` `C-10` 越界、清退 `?workbenchPane=` 与双 `rAF` 持续定位，守 `C-02`/`C-08`、4→1 非插件表面、**唯一统一 `SidePanelContribution` / `ui.views[slot="side"]` 合同**、复核从 `127` 迁入的 `roles.ts` 遗留、分段 ES 包迁出 `String.raw`）→ **[`91B-1`](batches/91b.md#batch-91b-item-1)**（外壳/入口/账号/市场/侧栏/IM/4 纯平台表面视觉打磨与决定 63 令牌；彻底移出 5→1 审批与 3→1 恢复卡）；
    - **2026-12-15 UTC 用户修订，仅限 [91B-0](batches/91b.md#details-91b-0)**　原计划改用宿主弹层。安装单、连接卡等保留在页面原处，由宿主绘制和确认。页面变化时按需更新位置，静止时不持续测量，原有防误点保护保持有效。交付拆分见[决定 86](#decision-86)。
  - (b) **`62-0`/`62-1A`/`62-4A`∥`62-4B`**（上游 8 门面 + `Session` 窄口化［退役 `runtime.goals` 后，保 `delivery.flush` 与干净注入］、懒 `reviewRef`［保策略前 `secrets.findInAddedLines`，`62-1A` 注明 `allow` 写不假设必有 `reviewRef`］、保 `screenInbound` 查不可信 `project-instructions`；Work 拆除 3 等级 `workspace`/`business` 会话壁垒）；
  - (c) **`65-0`+`116`**（**`65-0` 退役已随 `113-7` `HOST_PROTOCOL_MAJOR = 3` 落地的 `C3` Tauri `"hook"` 通道与 `OutputWindow`**，留 `stderrCursor` 在 `P1-5`；一次完成完整 `P1-1` `ScenarioPack→DynamicTool` 预设合流；`P1-2` `WaitRegistry` `{ kind: "session" }` 严格限定为纯等待观测 + `"settled"` 事件［不造第二套 `ContinuationDriver`，子代理仍绑 `board-step`］；同步 `P0-2` `memory/` 通用 `tags` 瘦身［保 WAL 失效解码 LRU 与单一边界 `HARD_SECRET_PATTERNS` 守 `C-02`］、`P0-3 pt2` 按行存储、`P1-3`、`P1-5` 持久 MCP OAuth `refresh_token`［`destroy` 原子清除］、`P2-1` `TYPESAFE_SYSTEMONE` 迁适配器槽、`P2-3 pt2`；配合 `116` 压平 `horizontal/memory` 14 管理器）；
  - (d) **`115`–`127`**（`63-2` 分离 `evaluation_holds` 出生产 `observation.db`；`117-10` 独占 3→1 PTY 宿主合流并清退 `character-native-execution.ts`；`121-2` 独占 5→1 `AgentReviewCard` / 3→1 `ReconcileRecoveryPanel` / 声明式 `ActionCardDeclaration`［取代裸 HTML `services.interaction`］及从 `127` 迁入的 `modules/acceptance` `weigh()`/`state.ts` 清理；`122` 统一 `AttentionStore`、修 `mainline` `TOKEN` 断 UUID、化简 `blueprints/adopt`；`124` `workflows` 仅只读或幂等动作免未知写核对、严守 `C-08`；`125` 统一调度与通知渠道；`127` 严守 `G-2` 纯洁聚焦提示词/技能/文案/文档，集中 11+ 插件分散中文 `prompts.ts`、`projectGuidancePromptPrefix` 与划选推荐词入 `horizontal/prompts`）。
  - **4 处碰撞唯一主人定案**：5→1 审批/3→1 恢复/`ActionCardDeclaration`+`acceptance` 归 **`121-2`**；统一侧栏槽与 `roles.ts` 遗留复核 归 **`91B-0`**；共享 `/` `prompt-commands` 归 **`62-4A`**；3→1 PTY 合流归 **`117-10`**。
  - **5 项 Opt-In Manifest/SDK 合同明确归属**（合同＋SDK＋样例＋开发 Skill 同 PR 交付）：`conversation_board`/Goal → **`62-4A`**；统一 `side` 槽 → **`91B-0`**；`ActionCardDeclaration` → **`121-2`**；`S05` `promote_target` + `services.materials.watchChanges` → **`124-6`**；`services.materials.extract` → **`119-5`**。
- ⑤ **5 项用户明确拍板的产品取舍（100% 保留用户体验、底层机制全面通用化去孤岛，不得反向改动）**：
  - (1) **保留**助理「每步先问我」（`ask_each_step`）完整开关体验，底层提升为 `62-4A` 中性 `step_pause_mode` + 统一 `AgentReviewRow`（淘汰助理私有 `assistant-step-gate.ts` 孤岛，全插件平等可用）；
  - (2) **简化** Coding `goal-context-changed` 硬阻断为静默刷新上下文＋顶部非阻塞轻提示；
  - (3) **保留**划选文字停顿半秒自动在后台调大模型推荐的 Context Bus（Jev）完整体验，底层改走 `62-4B` `agent-host` 二级函数口直接消费用户已配默认模型（不再因缺 `TYPESAFE_API_KEY` 报错，TypeSafe 退为可选适配器，词条入 `127-2` `horizontal/prompts`，去掉 `basis: "jev"|"replay"` 厂商耦合）；
  - (4) **`62-4A` Goal `verifier` 落地后退役 `ending-review.ts` 隐藏二次大模型裁判**（保留确定性伪造 ID 清洗护栏）；
  - (5) **保留 `project-guidance`（「项目指导」）在项目设置中独立存在**（不并入 `116` 记忆卡片），底层在 `62-4B` 收口单点 `agent-host` 注入、在 `118-2` 修单行 `source_refs_json` 容错与去残余摩擦、在 `127-1`/`127-2` 登记 `projectGuidancePromptPrefix`；
  - 同时在退役助理有损 `executor: "plugin"` `/handover` 后提供通用 **「在 `<插件>` 中打开／继续」** 动作（基于跨对话 `board-plan(from)` + `EntityRef`）。

### <a id="decision-79-detail"></a>决定 79 · 12-03

> 对应总表：[决定 79](#decision-79)

**Agent 执行质量、防走歪与流程控制总纲拍板（五项口径，挂入既有批次、不新增独立批次）**（用户 2026-12-03 逐项确认，总纲见[Agent 执行质量总纲](../../agent-execution-governance/spec.md)，验收 `AEG-01`～`AEG-14`）：

- ① **落盘与排期（`D79-1`）**：在 `molis-work/specs/` 建立独立总纲 spec，增量项精准挂入既有 `127` / `62` / `115` / `116` / `117` 与上游 Prologue 窗口 B（`62-0`），不新开独立批次或独立物理包，绝不另建与 `62-4B`/`127` 平行的重型框架；
- ② **L0 宏观骨架来源（`D79-2`）**：直接复用代码项目 `AGENTS.md` 与项目设置里的独立「项目指导（`project-guidance`）」（经 `62-4B` 单点注入），不新建架构摘要文件、不并入 `116` 记忆卡片，避免双写漂移；
- ③ **`116` 记忆反填表校准（`D79-3`）**：保留[决定 75](#decision-75)/[76](#decision-76) 的三层卡片与「原话 → 情景 → 规律」分层，但情景与规律正文统一用自然精炼表达（有真实来龙去脉与前提边界时自然揉入 `Why`，纯个人偏好或无依据时严禁强拆必填 JSON 槽或硬编原因）；
- ④ **四条 L3 非阻断软提醒与 KV-Cache 守卫（`D79-4`）**：
  - `62-4B` 中性底座首批一次性开启全部 4 条可开关宿主轻提醒（改动越界、复接 SDK 无进展抬头、宏观 5 信号、活账本膨胀），但**全部以对话尾部增量事实消息注入**（绝不改 `Dynamic system` 打穿多轮前缀缓存，只提醒抬头、绝不硬杀）；
  - **KV-Cache 分区校准**：`116 Zone 1` 常驻记忆目录原定冻结在 `Static system`，已由[决定 133](#decision-133) 改为放资料区；`reply_language` 固定放 `Dynamic system` 尾部（防切换界面语言击穿静态缓存）；
- ⑤ **多子任务短窗合流下沉窗口 B（`D79-5`）**：`113` 统一对话板保留活跃主轮 `1500ms` 合并防抖，空闲父会话被多个独立子任务/外部等待几乎同时触发续跑时的可配置短窗合流（`config.orchestration.continuationCoalesceMs`）连同 `NodeAttempt` 只读客观回执引用摘要直接作为 Prologue 窗口 B（`62-0`）极薄原语增量落地；
- ⑥ **总原则与低成本演进**：严守反填表与宿主客观事实自动挂接（5 秒纠偏视图寄生于现有 TaskBoard 格/回执/统一审批卡，守 `115` 主路径 `≤4` 控件与 `styles.ts` 零增长）、说人话与决策杠杆、过程账本黑板/日记/草稿三类分离、`115-8` 微观反例猎手＋信号触发宏观防腐双镜头（复用 `Cache-Safe Fork`），以及「三处声明式挂口＋30 秒 4 象限分诊＋`horizontal/evaluation` 翻车即样本＋`115-14` 随模型换代消融瘦身」演进闭环；
- ⑦ **同日 113 后全路线交叉审计 5 项用户拍板（`A1`–`A5`）**：
  - (`A1`) `modules/shelf/src/recipes.ts → Skill` 归 [`127-3`](batches/127.md#batch-127-item-3) 独占（[`119-5`](batches/119.md#batch-119-item-5) 不碰旧 `recipes.ts`，专责可编辑扩展 UI 与 `services.materials.extract`）；
  - (`A2`) `AttentionStore` 与 `notifications.channels` 显式串行 [`125-3`](batches/125.md#batch-125-item-3) → [`122-2`](batches/122.md#batch-122-item-2) → [`121-2`](batches/121.md#batch-121-item-2)；
  - (`A3`) 保留 `115-7`/`115-8`/`115-9` 编号（`115-7` 交付验证回执与评审插槽、`115-8` 交付本机 1 路反例＋宏观评审、远端 GitHub PR 评论挂入 `115-9`）；
  - (`A4`) 新项目默认常用预设统一为 **`Pages + Todo + Jelly`**（对齐决定 76 ⑪ `Schedule` 收口纯触发器、文稿插件实名 `Pages`、人用日历归 `Jelly`）；
  - (`A5`) `116` 会话期临时上下文留在 Prologue Session（不进记忆页），记忆正文不设 7–30 天默认自动硬删（默认按 14 天归档 / 90 天降权，仅明确标短期的例外到期退出）。

### <a id="decision-80-detail"></a>决定 80 · 12-03

> 对应总表：[决定 80](#decision-80)

**空间传递动效平台能力（Spatial Transfer）立项与新增第 128 批**：用户 2026-12-03 确认将跨区域/跨插件/AI 协作的「飞入收纳（加入购物车式）」动效沉淀为全平台统一能力并单开批次实施（[需求 spec](../../archive/spatial-transfer/spec.md)，7 大类 31 个场景 `T-01`～`T-31`，验收 `STF-01`～`STF-15`）：

- ① **全平台平权能力（`D-1`）**：
  - 合同落 `packages/contracts/src/platform/ui-transfer.ts`（12 类语义锚点 `UiTransferAnchor`、结构化安全快照 `UiTransferVisualSnapshot`、`UiPageTransfer`）与 `dom-events.ts`（`molis-work:transfer-animate` 唯一主人 `spatial-transfer`）；
  - 动效内核扩展为 `packages/design-system` 的 `molisCraft.transfer`；
  - 外壳唯一主人与 `srcdoc` `MessagePort` 安全快照桥接落 `apps/workbench`（严守 `C-05`/`C-10` 仅收纯文本、白名单图标名与受限尺寸光栅 `ImageBitmap`，拒接任何 HTML/SVG/外链 URL）；
  - 经 `packages/plugin-sdk` 向官方、创作台与第三方插件平权开放 `host.transfer` 与零 JS `data-mw-transfer-source`，外壳零硬编码具体插件名。
- ② **视觉物理偏好（`D-2`/`D-3`）**：三阶段纯合成层编排——
  - 源卡片/缩略图原样微抬（超宽列表行 `>300×180px` 按点击位置软夹紧为 `280–300px` 宽纸面卡片）
  - → 抛物线飞行并平滑收拢成约 `32px` 高紧凑胶囊
  - → 终点吸入承接（≤32px 锚点 `--ease-spring` 微弹，展开列表/侧栏接棒 `molisCraft.land`，审批入「该你」卡叠接一次琥珀 `ask`）。
- ③ **场景边界（`D-4`/`D-5`）**：
  - 默认纳入 `⌘/Ctrl`+点击或中键后台新开标签（`openBehind`）；
  - AI 跨插件取用/写入与端口联动（`T-23`～`T-27`）仅在「用户正看着该对话」或「产生明确写入/引用切换」时播放并做 `250ms` 叠堆合并（带 `+N`，全屏上限 4 束）；
  - 纯后台静默定时任务只更新落点微亮。
- ④ **排期与分片（`D-6`）**：新增独立[第 128 批](batches/128.md)（3 个递进 PR，为「一批一个 PR」的明确例外）：
  - `128-1`（合同 + 内核 + `/__ui/catalog` 交互定样关口）排在 [`91B-1`](batches/91b.md#batch-91b-item-1)（含 `91B-0`/`113`/`111`/`91`）之后，绝不打扰在途第 `113` 批，可与 `91B-2/3`、`62`、`104`、`105` 并行；
  - `128-2`（外壳锚点引擎 + `srcdoc` 桥接 + 全平台既有枢纽零代码自动接管）在用户定样后合入；
  - `128-3`（单复用 SSE `transfer_hint` + 文档/Skill 同步 + 全量验收）另等 [`62-1A`](batches/62.md#batch-62-item-1)；
  - 不阻塞 `114`～`126` 专项第 1 步定样，`90` 对账扩为 `01～128`。

### <a id="decision-81-detail"></a>决定 81 · 12-04

> 对应总表：[决定 81](#decision-81)

**短期工作记忆上下文压缩体系优化（不新增批次，挂入既有 `127-2` / `62-0` / `62-1A` / `62-4B` / `116-4` / `115-13..14` / `117-2` 与上游 Prologue 窗口 B3）**：确立上下文压缩与长期记忆（`116`）清晰分工——长期记忆管跨任务规律与用户偏好，上下文压缩专注**当前任务接下来怎么接着干**的短期工作记忆（重事实、重因果、重边界、重未闭环，完整流水账留给 Host/Observation/Git）：

- ① **T0–T3 四层留存与反填表**：
  - `T0` 由代码硬保（主任务与附件、Steer、Host 客观改动与命令回执/阻塞审批/活跃任务板、动态留尾）；
  - `T1` 由模型用自然语言提炼（按[决定 131](#decision-131) 分两处写：目标和限制、有效决定、没做完的、下一步写进「现在的情况」；事实、当时的原因、失败的路、文件和编号写进各段），共 7 类核心要素（生效边界与负向约束、已定事实与外部动作真值、关键决定＋原因、死路与排错根因、精确锚点指针、未闭环与未验证风险、当前焦点与下一步；`How to apply` 不做必填栏，仅在事实＋原因不足以指导后续操作时顺手揉入决定与死路）；
  - `T2` 按任务形态（编码/调研/写作设计/多插件协作）微调侧重不换骨架；
  - `T3` 折叠或丢弃（作废草案、大段可重读原文、无新信息试错）。
- ② **组织结构（分类黑板为主＋3 处局部时序＋3 隐形裁剪维度）**：
  - 不做僵硬「时间×7 类」二维表；单线任务扁平、多线任务外层按 TaskBoard 活跃事项聚块（已完格折 1 行）；
  - 块内以分类黑板为主骨架，仅在 3 处内嵌轻量时序（顶部 2–5 行按时间序的阶段进展弧、防回退时写 1 句覆盖演进、事实新鲜度与排错因果序）；
  - 靠生命周期剪刀（生效全留 / 落定折 1 行 / 作废就地覆写擦除 / 阻塞钉入未闭环）、确定性分流（实锤进事实、猜测与未知进未闭环）与留存寿命分流（压缩前 Pre-Compaction Flush 抽跨任务候选送 `116`，[决定 139](#decision-139) 取消）保证多次压缩不膨胀。按[决定 131](#decision-131)，就地覆写只用于「现在的情况」；各段靠合计上限控制，最早的先收成几行，再放不下就收成一行。
- ③ **4 项底层工程改造与零断裂时序**：
  - 上游 `62-0`（窗口 B3）废除 `compaction-history.ts` 永久 `retained: true` 不可改写棘轮改新快照原子替换旧快照（[决定 131](#decision-131) 改为：「现在的情况」每次整份替换旧的；较早的内容按事情分段，每段一份摘要，写成后不随后面的压缩重写）、用窗口占比 token 预算（默认 15%–20%）＋完整工具回合边界取代硬编码 `KEEP_RECENT_MESSAGES = 6`（留尾前先微压缩尾部超大只读输出并守 `rereadable: false`）、新增复用父 Run 热 KV-Cache 前缀的 Cache-Safe 同前缀压缩路径（冷 `ephemeral` 压缩器退为兜底，严守 `source: "cross-session"` 不可信数据级与 nonce 防注入守底线 #5；按[决定 131](#decision-131)，「现在的情况」和段摘要都先走这条路，上一次请求里缺了要写的内容才走冷路径，两种都守这一条）并提供 `beforeCompaction` 预沉淀钩子；
  - `127-2` 先将 `assistant-compaction`/`coding-compaction` 收口进 `horizontal/prompts` 单一英文基础正文＋角色侧重（暂与现役坐标压缩器兼容防单测断裂）；
  - `62-1A` 原子替换 `prologue-compaction.ts`（Clean v1 删除 JSON 行号坐标摘录旧码，接入 T0 锚点＋Cache-Safe 同前缀融合快照＋`compaction-checkpoint`＋`beforeCompaction` 挂口）并同步切换平台压缩提示词为决定 81 自然语言工作快照协议；
  - `62-4B` 在中性会话底座统一承载供 Coding/助理/插件共用；
  - `116-4` 接通 `beforeCompaction` 预沉淀进长期记忆（[决定 139](#decision-139) 取消：压缩不删原话，每轮做完照样提取）；
  - `115-13`/`115-14` 补多轮压缩回归样本及 Cache-Safe 压缩 vs Clean Handoff 效率对照；
  - 同步更新 `specs/prologue-strategies/context.md` 与 `specs/agent-execution-governance/spec.md`（新增 `AEG-15`/`AEG-16`）。

### <a id="decision-82-detail"></a>决定 82 · 12-04

> 对应总表：[决定 82](#decision-82)

**后续批次计划审阅（`110`～`128`、REL、SRV）四项用户拍板与写法校正（不新增批次）**：2026-12-04 对未开工批次逐批核对核心问题、前置与跨批矛盾（依赖图无环），用户定四条：

- ① **创作台 [`114`](batches/114.md) 维持「全部前置合入后开工、专项中间不停」**——知悉 [`121-3`](batches/121.md#batch-121-item-3) 现另等 `121-2`、`117-6`、`122-3`（连带 `116-4`、`117-2`～`117-6`、`120-3`、`122-2`、`125-3`），114 排在这些步之后；不改成按步等、不拆 `114`（原 `121-3`）（**2026-12-06／12-08 已由[决定 86](#decision-86) ③ 与[决定 87](#decision-87) 修订**：改由真实底座前置 `113 + 91B-0 + 127-1 + 62-4A + 62-4B-1` 即可提前开工 `114-1`（原列的 `W0-P` 按[决定 114](#decision-114)不再是前置），不再等待 `121-3`/`123-5`/`127` 全量，仅 `114-1` 接骨架、`127-3` 合入后接成员技能、`114-8` 收官前对齐全量）；
- ② **M1 首发带自动更新**：原 `SRV-8-A` 提前进发行批作 [`REL-4-D`](batches/rel-4.md#rel-4-item-4)，排在 [`REL-5`](batches/rel-5.md) 之前，更新源地址与更新包签名密钥由用户备齐；端到端加密在线备份 `SRV-8-B` 与可选崩溃上报 `SRV-8-C` 仍留服务端批；
- ③ **发布后平台自有库改结构有路可走**：发行批加 [`REL-4-C`](batches/rel-4.md#rel-4-item-3)——平台自有库的轻量「按顺序执行改动」步骤与一个协议版本标记，自 `1.0.0` Clean v1 起算，不恢复 `113` 删除的重型升级连续性引擎、插件 SemVer 升级机与 `tooling/versions.json`，插件库仍走 `S14` 可选 `supersedes`；实现时在 `docs/system/CONTRACT-CHANGES.md`「当前保留机制」登记；
- ④ **去掉五处用不上的等待**：`125-3` 不等 `125-2`、`121-2` 不等 `123-2`、`119-5` 不等 `124-2`、`123-4` 改等 `123-2`（[`57`](batches/57.md) 因此不再连带等阶段 3 的 `123-3`）、[`76`](batches/76.md) 不等它不核验的 `115-4`／`115-7`／`115-8`／`115-9`；决定 79 `A2` 链 `125-3 → 122-2 → 121-2` 顺序不变。

**同一改动里按既有决定校正的写法（非用户原话，可改）**：

- 113 Goal Prompt「支持局域网 HTTP」改回总规范 §5.9 第 20 条「本批不放开」；
- `AgentReviewRow` 类型合同随 `62-1A` 先落、`62-4A`∥`62-4B` 共用；
- `56-1` 的提醒口径与角标协议以 `125-3` 为准；
- `63A` 与 `116` 冲突处以 `116` 为准；
- 「唯一一次换包」只指窗口 A（`113-7`），`62-0`、`65-0` 各另有一次经用户确认的增量换包；
- 第 90 批范围统一 `01～128`；
- 推进顺序改写为 `… → 115–126`（`127` 先于 `62-1A`）；
- 默认预设统一 `Pages + Todo + Jelly`；
- 场景包去「签名」字样。

要动归属或交付范围才能改的顺序隐患不代为决定，登记在[依赖图 12-04「遗留」](dependencies.md#deps-2026-12-04-open)，由各批主会话开工体检时结清。

### <a id="decision-83-detail"></a>决定 83 · 12-05

> 对应总表：[决定 83](#decision-83)

- ① **交互意图四要素拆解与先探究后选手段（并入 `127-2` 既有「非强制起步对齐」英文片段）**：
  - 收到混合表达（如「太慢了，有什么加速办法吗，可以放开测试槽位，提高并发」以及 XY 止痛方案、兜底退路、发散讨论、红线混建议 5 类高频场景）时，AI 在内部先拆清 **真实目标/痛点、硬约束、授权余地（可用预算≠必做项，且口头授权余地绝不绕过 `UnifiedPermissionService`）、候选手段（≠死命令）**；
  - 遇优化/排错/试探语气先做只读诊断找根因，若有更优或不必消耗高代价授权的办法主动对比提出；
  - **反向护栏（对齐决定 70「不替用户做判断」）**：用户明确拍板选定手段且不触硬安全底线时直接照办不啰嗦当杠精，严禁输出四栏固定表单。
- ② **真诚克制版三明治异议沟通（并入 `127-2` 既有「说人话与决策杠杆」英文片段）**：
  - 对用户指令不认可或非完全同意时，用 3–4 句自然人话做到「先具体承接真实目标或合理出发点（禁虚假阿谀）→ 直说分歧、实测事实与具体代价（不和稀泥）→ 给更优替代或折中方案并把拍板权与反转杠杆交回给人」，严禁贴三段标签；
  - **明确适用边界（消除与 `assistant-base`/`coding-base`「先给结论」冲突）**：常规结果汇报与问答仍「先给结论与依据」，急迫破坏风险或触及 `C-01..C-12`/五条硬安全底线时优先亮出拦阻警告（且安全底线只给合规替代、绝不让步）。
- ③ **压缩、长期记忆与评测联动**：
  - `62-1A` 压缩快照 `T1` 显式区分「终极目标/硬约束 vs 仍有效的对话授权余地（仅作上下文参考，守底线 #5 绝不提权系统权限）vs 当前选用手段」；
  - `116-3`/`116-4` 长期记忆提炼拦截单次任务的临时放宽授权与一次性手段，不将其误沉淀为永久习惯；
  - `115-13`/`117-9` 在 `AEG` 黄金回归集纳入 4 类行为回放样本（只验行为结果、不卡措辞）。

### <a id="decision-84-detail"></a>决定 84 · 12-05

> 对应总表：[决定 84](#decision-84)

- 2026-12-05 对第 `113` 批之后的全部批次（`110`～`128`、`56-3`、`57`、`62`、`63`、`65-0`、`70`、`73-B`、`75-A`、`76`、`89-C`、`90`、`91`、`91B`、`104`、`105`、`REL-1`～`5`、`SRV-1`～`8`）对照实码做拆小审查与两轮防返工复查，用户明确「**不高速换轮胎**」并选定**保守方案（方案 B）＋全部 29 项真返工根治**（19 高 + 10 中）：
- ① **六条原判断 100% 维持不变**：
  - 零触碰在途 `113`；
  - 维持 `114`（决定 82 ①）全部前置合入后开工（**2026-12-06／12-08 已由[决定 86](#decision-86) ③ 与[决定 87](#decision-87) 修订**：`114-1` 改由真实底座前置 `113 + 91B-0 + 127-1 + 62-4A + 62-4B-1` 即可提前开工（原列的 `W0-P` 按[决定 114](#decision-114)不再是前置），不再干等 `121-3`/`123-5`/`127` 全部）；
  - 维持 `62-0`（窗口 B）与 `65-0`（窗口 C）各自一次完整换包不拆半；
  - 维持 `56-3` 在 `57` 前零 cast 封口、`119-6` 等 `57`、`76` 等 `115-13`、`127-5` 英文文档整段在 `114` 收官前落完且各专项保持完整。
- ② **批内串行 PR 拆小（不改既有交付项编号与跨批门禁）**：
  - 允许对巨型单 PR（`110`、`111-2`、`127-1/2/4/5`、`91A`、`91B-0/2/3`、`104`、`105`、`62-1A`/`4A`/`4B`、`63-2`、`114-5`、`115-5/7`、`117-2`、`121-2`、`123-3`、`124-2/3`、`125-3`、`SRV-5-A`/`6-B`）在批内拆成 2～4 个职责清晰的小型串行 PR 逐个评审合入；
  - 将 [`76`](batches/76.md) 与 [`126-3`](batches/126.md#batch-126-item-3) 统一到 [`57`](batches/57.md)/[`90`](batches/90.md) 纪律——发现的缺陷按主人拆独立小修复 PR 先合，总验收 PR 本身只交洁净报告与收尾。
- ③ **12 条局部无环依赖边校正与职责归位（一次性结清[12-04 遗留表](dependencies.md#deps-2026-12-04-open)除 `113` 内部外的全部后 113 项）**：
  - (1) `110 → 127-1 → 91B-0`、`127-3 → 91-2`、`91-0c → 127-5`、`127-4 → 104-2`；
  - (2) `62-1A → 63-1`（不再宣称与 `62` 并行，且不接已退役 `endedOnPromise`）；
  - (3) 两条单边翻转构成无环菱形：`125-3 → 125-4 → 117-4`（`52-1` 日/周/月规则并入 `125-4` 一次交付 5 种重复与调度收敛）与 `125-3 → 122-2 → 121-2 → 117-2`（`121-2` 独占统一卡叠/`AgentReviewCard`/`work-acceptance` 迁右栏/拆 `surfaces` `caller.home_page` 旁路并承接 `T-27`）；
  - (4) `127-3, 62-4A → 119-3`（后端 `DropAgent` 拆除前移至 `119-3`）、`blueprints/adopt.ts` 重写移归主人 `118-2`、`Coding` 后端迁 `62-4B`＋删 `history-digest.ts`＋`goal-context.ts` 改造从 `115-7` 前移至 `115-2A`；
  - (5) `115-6 → 117-7`（`horizontal/sessions` 9→3 归 `115-6`）、`117-5` 独占唯一 `ProactiveBudgetGate`/`ProactiveEventDebouncer` 供 `117-7`/`120-4` 共用、`123-3 → 123-5`（补回断链并由 `123-5` 落双向资产引用图供 `124-6` 消费；`123-5` 自 2026-12-22 按[决定 115](#decision-115)暂停，`124-6` 不再等它）、`119-5 → 124-5`（`BlobHandle` 提取口）；
  - (6) 补齐 `62-4B → 116-4`、`120-2 → REL-2`（同步补 `REL-1-1`/`REL-2`/`REL-3-A`/`REL-5` 语音 helper 签名与权限）、`113-6 → REL-3-A`、`73-B → REL-4-B`（全仓唯一复用 `apps/local-host/src/home-backup.ts`）、`REL-4-C → SRV-1-3`；
  - (7) `56-3` 改两波迁移（Wave 1 低变动包 → Stage 2 原生 `InferActionInput` → Wave 2 + `N22-G`，删除已退役 `actions.tsv` 与运行期收紧 schema 要求）；
  - (8) 早批对即将删改模块做最小止血不精修（`127-2` 豁免 5 处待删提示词并删幻觉条目、`127-4`/`91B-2..3`/`104-1..2`/`105-1`/`110`/`111-2`/`128-2..3`/`62-0`/`62-1A` 止血与边界对齐，以及 `SRV-3`/`SRV-6` 增量分层绝不重造）。

### <a id="decision-85-detail"></a>决定 85 · 12-06

> 对应总表：[决定 85](#decision-85)

- **背景**：对本机 11-28 ～ 12-06（8 天）全部 370 份会话日志（`52,575` 去重轮次、`12.92B` 原始 Token、`121.8h` 工具挂钟耗时）取证实锤 **68.1% Token 成本与 80.0% 挂钟耗时烧在非开发空转**（`8,098` 次测试与 `27.1h` `machine-slot` 排队、8 天 `100` 个碎 PR 与 `24,430` 次 git 同步/查询、`2,593` 次跨会话传话与 24 轮统筹口径、`2,985` 次 `gh` 查 CI 与 `6.5h` `sleep`、`merge_group` 强跑全套分片），用户 2026-12-06 全项拍板五支柱改造：
- ① **Wave 0 合同冻结＋全宽并发 DAG**。
- ② **枢纽文件写锁与栈式分支**（原「收拢为 ~45～60 个大泳道 PR」条款同日由[决定 86](#decision-86) 精化为「按单插件／单独立功能拆清晰独立小 PR 并行，禁大规模跨插件/跨功能大 PR」）。
- ③ **三档分层测试（T0/T1/T2）＋CI 合并队列精准化（用户批准 CI/脚本红线改动）**：
  - **T0（编码期 2～10s，免全局 `machine-slot`）**只跑单包 build/`tsc --noEmit` + 单文件 `node --test`；
  - **T1（提 PR 定稿前仅跑 1 次，2～3min）**跑 1 次精准增量受影响测试 + 1 次 `pnpm health:check`；
  - **T2（`full-suite` 彻底从日常 PR 摘除）**仅在夜间 `main`、阶段关口（`57`/`76`/`90`）与底层引擎换包（`packages/storage`/`packages/kernel`/`@prologue/sdk`）运行；
  - 修改 `.github/workflows/ci.yml` 让 `merge_group` 与 PR 一样尊重 `test-selection` 精准分片与跳过（`account-login` 仅改认证/登录时跑，选择器异常或改核心安全文件仍 fail-closed 回落全套），配合 GitHub Merge Queue 批合并（`min=3, max=5`）；
  - 收紧 `scripts/affected-tests/rules.mjs`（摘除单插件 `registration.ts` 与 `packageSpan ≥ 3` 无脑拉全量）并放宽 `scripts/machine-slot.mjs`（默认并发槽按核数提至 2～3，轻量单测免抢全局槽）。
- ④ **根治「改 A 崩 B」与测试资产瘦身**：
  - 紧接 `113-8` 将 `tests/ci-product-subset.txt` 从 442 压至 ≤80 高信号核心契约＋黄金 E2E；
  - 在 `packages/test-kit` 提供默认零内置插件的**内存假宿主隔离夹具**（`createIsolatedPluginHarness`），新插件/模块单测强制物理隔离、严禁跨插件断言；
  - 脆性白盒测试当场删改（严禁触碰 `C-01..C-12` 与公开合同断言，须在 PR 说明列理由）。
- ⑤ **极简自治研发模式（去仪式）**：
  - 以 ≤50 行泳道任务单取代百 KB 统筹日志；
  - 允许对互不重叠子目录派并行写手子代理；
  - 废除每步手工刷 `#1743` 认领板双记账；
  - 严禁 `sleep` + `gh pr checks` 循环轮询；
  - 定稿 PR 单轮聚焦评审，只卡 `C-01..C-12`、枢纽/合同边界、功能闭环三项硬标准；
  - 增设 `pnpm dev:efficiency` 三节点自检。

### <a id="decision-86-detail"></a>决定 86 · 12-06

> 对应总表：[决定 86](#decision-86)

- **背景**：PR `#2708` 合入 Merge Queue 批合并（`min=3, max=5`）＋`merge_group` `test-selection` 精准分片后，独立小 PR 合并成本与爆炸半径均已极低；经对 `origin/main`（`e9b78216aa`）全部后 113 批次（底座 `110`～`128`/`62`/`63`/`65`/`70`/`56-3`/`73-B`/`75-A`/`89-C`、专项 `114`～`126`、关口 `57`/`76`/`90`、`REL-1`～`5`、`SRV-1`～`8`）逐文件实码防撞复审，用户 2026-12-06 拍板并追加四项常设硬规：
- ① **鼓励单插件／单独立功能小 PR 并行，彻底禁止大规模大 PR**：
  - **1 个插件 = 1 个清晰独立小 PR**、**1 个独立功能 = 1 个清晰独立小 PR**（交由 Merge Queue 3～5 个攒批合并、精准只跑命中分片）；
  - **严禁**一个 PR 横扫 15～20 个插件、严禁将跨 5 包结构重构混进运行期功能 PR、严禁把 Rust + TS + CI 门禁打包成一个大 PR；
  - 共享耦合枢纽（`horizontal/plugin-studio/`、`plugins/native/coding/`、`apps/local-host/src/assistant/*`、`packages/ui-host`＋`mainline`＋`attention`、`apps/desktop/src-tauri` 清单接线、`apps/local-host/src/home-backup.ts`）仍拆成职责单一的聚焦小 PR，但严格收进单一主人泳道按顺序/栈式推进，彻底根除假并行撞车；
  - 除 `main` 红与 `C-01..C-12` 安全缺陷外仍禁无意义的 `follow-up`/快修碎尾巴 PR。
- ② **三组极薄 Wave-0 解耦 PR（每 PR `<200` 行，零业务逻辑）**：
  - `W0-F`（`113-8` 后：`W0-A` 底座合同含 20L `DiagnosticLogger` ＋ `W0-B` UI/Slot/传递令牌并将 `[data-dimmed]` 提前至 `91B-0`）；
  - `W0-P`（2026-12-22 [决定 114](#decision-114) 改为由先用到的那一步逐份先合，不再单独排批、不再一次冻结；原文：阶段 4 `114`～`126` 前：`P0-A` 一次冻结 `116-3`/`119-5`/`121-2b`/`124-6`/`125-3` 5 份专项合同＋`AssistantDrawerSlot`/`ReceiptPresenter` 槽位；`P0-B` 拆 `apps/workbench/resources/locales/{en,zh,ja}.json` 为分域/分插件词典＋按包自注册提示词与豁免表＋抽 `horizontal/agent-host/src/character-star-dispatch.ts` 解耦 `114-1` 与 `117-2`＋落共用 `archive-safety.ts`）；
  - `W0-S`（`REL-5` 后 `SRV-1` 一次冻结同步与三档 ACL 合同）。
- ③ **实码重划规范拆解与纠偏假并行**：
  - 19 个内置插件基础升级（`111-2`+`104-1b`+`127-2b`+`91B-2/3`）拆为 **19 个按插件独立小 PR**（某插件先合入即立刻解锁该插件的阶段 4 专项）；
  - `110-3`／`70-10` 独立小 PR 先跑；
  - `127-2a`/`127-2c`（不含 19 插件的 `127-2b`）合并即解锁 `127-3`、`91-2`、`62-1A`、`70-10`；
  - `plugins/native/coding/src/prompts.ts` 与 `coding` 4 条 CSS 归 `91-4` 独占（不进 `127-2b`/`91B-2..3`）；
  - `91B-0` 保留 `0a/0b/0c` 三个工作范围。**2026-12-15 UTC 用户修订**　原拟三张栈式 PR，现按[两张 PR](batches/91b.md#details-91b-0)交付。`91B-0a` 独立先合，`91B-0b` 与 `91B-0c` 合为一张，统一评审和一次远端 Full。插件仍在 `0a` 合入后按各自前置接入。
  - `127-4` 拆 `127-4a`（TS 报错词，解锁 `104-2`）／`127-4b`（Desktop Rust `tr()`）／`127-4c`（波尾死词条门禁）；
  - `form` 3 条 CSS 归 `form` 小 PR、`91B-4` 收纯静态门禁与黄金 E2E；
  - `91-2 → 104-1a → 104-2` 单线小 PR；
  - `62-4A → 62-4B-1`（运行期功能 ①–⑥，消除 `62-4A ∥ 62-4B` 假并行）→ `62-4B-2`（Mode C 安静结构重构 ⑦–⑩，排在 `62-4B-1` 与 `63-1` 后、阶段 4 `local-host` 泳道前）；
  - `63-1 → (63-2 ∥ 75-A) → 89-C`；
  - `56-3` 严守两波（2026-12-12 由[决定 96](#decision-96) 改名单、放宽合组）；
  - `73-B` 与 `home-backup.ts` 单链（`62-1A → 73-B → REL-4-B → SRV-8-B`）；
  - 桌面原生统一单链 **`LANE-DESKTOP`**（独占 `apps/desktop/adapters/tauri/src/main.rs` 与 `src-tauri/` 接线：`127-4b → 65-0 → 120-2 → 125-3b → 119-6 → REL-2/3-A/4-B/4-D`）；
  - 纠正 `114`（`114-1` 自真实前置起跑，`114-1→2→4→6` 串行小 PR 独占 `plugin-studio/`，拆出 `114-3a` 安装预演 UI［∥ `114-2`］与 `114-3b` 评测、`114-5a` `archive-safety.ts` 进 `W0-P`（[决定 114](#decision-114) 改为 `114-5a` 自己先合，[决定 165](#decision-165) 再改归 `73-B`）、`114-5b/5c/7B` 按样例/内容包独立小 PR）；
  - 纠正 `115`（`65-0` 仅挂 `115-2` 不入共同前置；拆出 `115-9` 独立 `git/` 插件与 `115-6 → 117-10 → 115-12` `sessions/`+PTY 主线，`coding/` 核心顺序聚焦小 PR 消除假 Track A∥B 撞车）；
  - 纠正 `117`（拆出 `117-3`/`117-10`）；
  - 纠正 `118`（`118-2` 底座后 `118-3`/`118-4`/`118-5` 并行，其中 `118-3`/`118-5` 按单蓝图拆）；
  - 纠正 `119`（Contextual / Shelf `119-3→5`［消费 `W0-P` `services.materials.extract`］ / macOS App Intents `119-6` 三路）；
  - 纠正 `120`（语音 `120-2` / 回执 `120-3→4` + `120-5` 按插件）；
  - 纠正 `121`/`122` 外壳卡叠单线（`125-3a → 122-2 → 121-2a/2b/2c → 121-3+122-3/4` + `121-4` 按插件）；
  - 纠正 `123` 按单插件（`123-2`［`dataset/`→`form/` 两张栈式单插件小 PR］∥ `123-3a`［`ppt/`］∥ `123-3b`［`pages/`］，`123-4`［`124-3b`+`123-2` 后］+ `123-5`［`123-3`/`123-4`/`125-2` 后先索引再按插件；自 2026-12-22 按[决定 115](#decision-115)暂停］）；
  - 纠正 `124`（拆出 `124-4`/`124-2(非 feed)`+`124-5`/`124-3b`，`feed/` 单线 `125-4 → 124-3a → 124-2(feed) → 124-6(feed)`，`124-6` 按单插件拆 `cognia/` ∥ `goals/` + `feed/` 并消费 `W0-P` 冻结契约，[决定 114](#decision-114) 改为 `124-6` 自己先合）；
  - 纠正 `125`（拆出 `125-2` `todo/` ∥ `125-3a` 通知宿主/UI/既有平台能力渠道 ∥ `125-3b` macOS 通知 + 其余已存在内置插件按单插件独立小 PR 注册渠道；`125-4` 破除与 `125-3` 自环并在调度单链内栈式拆 3 张小 PR［`horizontal/scheduler/` 5 类重复 → `jelly/`+`schedule/` → `feed/source-scheduler`+`assistant-followups`］→ `schedule`/`feed` 通知切换小 PR → `125-5`）；
  - 纠正 `126-2` 独立外观线（自 2026-12-23 起暂停，[决定 117](#decision-117)）；
  - 关口 `57`/`76`/`90` 实行非阻断三步法（`gate/<N>-verify` → 并行 `fix/<N>-<pkg>` 小 PR → 1 个 `gate/<N>-closeout`）；
  - `REL-2` 拆 `REL-2-PREP`/`REL-2-FINAL`，`REL-3-A` 提前、`REL-3-B` 零碎 `catch` 随童子军/阶段后收口；
  - `SRV-4` 紧接 `SRV-1` 解锁，`SRV-8-B`/`8-C` `REL-5` 后首日并行，`SRV-2-B`/`5-A`/`6-B` 按单插件独立小 PR 并行（`SRV-5-A` 中 `runtime-project-copy.ts` 排 `SRV-3-A` 后栈式推进、其余按单插件备份适配器并行，`SRV-7` 与 `SRV-6-B/C` 并行）。
- ④ **【每批开工前强制拆解与模式评估（Step 0）】**：今后**每一个批次**在切任何工作树、写任何代码前，必须基于当时 `origin/main` 实码执行四步评估并落字确认：
  1. **拆小检查**（能否继续按单插件/单独立功能拆独立小 PR，严禁打大杂烩大 PR）；
  2. **文件防撞检查**（实查目录、Hub 文件与在途 PR，分清 100% 物理并行 vs 同 Hub 单线排队）；
  3. **Wave-0 解耦检查**（开工前是否需先合 `<200` 行薄型契约/Hub 拆抽屉 PR）；
  4. **模式与验证定级**（为每张小卡选定 `Mode S / L / P / C` 与 `T0 / T1 / T2`）。

### <a id="decision-87-detail"></a>决定 87 · 12-08

> 对应总表：[决定 87](#decision-87)

- **背景**：针对 `113` 批合入后（基线 `47fec4739b`）独立只读审计暴露的偏差、统筹自裁放宽项与路线书互冲，用户 2026-12-08 逐项拍板：
- ① **`A1`（整改边界与分波）**：第 `113.1` 批在 `batch/113.1-fixes` 完整关闭 Wave 0–3 全部阻断与高危问题（含恢复 `114` 槽位 #5 的 7 个 `as-*` `@keyframes`、清零 25 处客户端 `100_000_000` 同步硬顶、拆清 `assistant-authority.ts` 与 `prologue-taskboard.ts`、拆除 `modules/acceptance` 三档证据分档与 `S-acceptance-evidence-tier.md` 等）；Wave 4 低优先级与下游产品演进项保持归属 [`110`](batches/110.md)／[`111`](batches/111.md)／[`114`](batches/114.md)／[`127`](batches/127.md)，不向 `113.1` 塞入下游特性。
- ② **`A2`（回退高危无原话放宽 `U-01` 与 `U-03`）**：正式回退 `slimming/spec.md §5.9` 口径（二十二）`U-01`（同分区插件**不得**凭 `scope_default` 静默读取经本人已连接外部私有账号拉回的 Feed 条目，必须显式声明 Feed 读取许可）与口径（二十四）`U-03`（禁止非人类插件创建新的外部付费生图服务配置，恢复用户原话 #108 的完整边界）。
- ③ **`A3`（`S01..S22` 统一 Opt-In Manifest 协议最终定案）**：
  - 在 `113.1` 补齐并实现此前缺失的 **3 个 Manifest 块**——`file_handlers`（文件扩展名/MIME 预览与导入导出注册）、`ui.icon`（含按 `C-05` 清洗的包内 SVG 图标）与 `ui.views[].toolbar_actions`（标题栏动作声明）；
  - 正式确认其余 **7 项**场景由既有平权合同与角色完全覆盖、不再造重复块——`capture`（除桌面拖放转盘留后续外，由 `intake`/`attach` 角色承担）、`context_providers`（`subject_context`/`composer_source` 角色）、`scheduling`（`background.wakeups` + `services.due` + `onDue`）、`settings`（`settings_entries` + `slot: "settings"` 视图 + `person_settings`）、`acceptance`（`acceptance:report/read` 许可）、`home.widgets`（`presentation.overview` + `home.refresh`）、`ui.assets`（包内静态资产由宿主托管）；
  - 同步将 `s22-manifest-protocol-design.md` 定稿内容并入[总规范 §5.7.4](../../slimming-and-unified-permissions/spec.md#574-全场景统一-opt-in-manifest--标准插件接口总表s01s2214-核心--8-源码发现场景)并删除该临时设计稿。
- ④ **`A4-1`（追认 14 分片 + 62 核心 E2E，修订 `L5-15` 删除 2 万/天硬顶）**：
  - 正式追认 **14 分片 CI（`.github/workflows/full-suite.yml`）与 62 条核心 E2E**（彻底结清 12-06 口径二十五 #16/#17 与 12-07 口径二十六的冲突，统一全仓文档口径取代旧「45 条黄金 E2E / 30 分片」）；
  - 删除观测写入 **`20,000` 条/天**硬上限，**`L5-15` 仅保留 64 MiB 磁盘限额与 90 天滚动清理**（全仓 `L5` 物理/DoS 安全底线最终确认为 **16 项 `L5-01..L5-16`**，健康检查 `pnpm health:check` 最终确认为 **8 项真护栏**；**2026-12-08 已由[决定 88](#decision-88) ⑬ 修订**：`110`/`111`/`56`/`91B-4` 计划的门禁恢复，护栏条数随之增加）。
- ⑤ **`A4-2`（解除 `#125 Q4` 暂缓）**：Linux 安全分片正式启用 Chrome 硬前置检查（preflight）与 `--fail-on-all-skipped`，不再允许安全 E2E 因缺少浏览器静默全跳过。
- ⑥ **`A5-1`（个人空间放开外部代码包 + 移除 `SKILL_LIMITS` 业务计数顶）**：按 `#74` 对个人空间放开外部代码包安装（安装跨全部项目可见时提示明确警示）；移除 `SKILL_LIMITS`（128 条技能 / 20 领域 / 50 引用等）任意业务条数上限，全仓仅保留显式标注 `[L5]` 的真技术/DoS 护栏。
- ⑦ **`A5-2`（统一 `projects/personal/` 物理目录 + 双仓 `AGENTS.md` 瘦身）**：在 `113.1` 正式完成 `personal-space/` → `projects/personal/` 改名（消除 F-21 悬置），并将 `molis-work/AGENTS.md` 与 `molis-prologue/AGENTS.md` 双双精简至 `≤ 14.5 KB`。
- ⑧ **两项路线治理交割口径明文收口**：
  - (a) **决定 74（G-11）英文单份手册交割边界**：`113` 已完成 3 份英文单份终稿手册（`PARALLEL-DEVELOPMENT.md`、`agent-host.md`、`PROLOGUE-AI.md`）+ 全部 3 套英文开发 Skill + 评审提示词，其余开发手册统一随 [`127-5`](batches/127.md#batch-127-item-5) 一次性转英文单份终稿；
  - (b) **`114` 开工门禁与 `127-1` / `127-3` 接缝统一**：正式标注[决定 71](#decision-71)、[决定 82](#decision-82)与[决定 84](#decision-84)中 `114` 旧门禁已由[决定 86](#decision-86) ③ 修订——`114-1` 仅等真实底座前置（`113` + `91B-0` + `127-1` + `62-4A` + `62-4B-1`）即可开工（原列的 `W0-P` 按[决定 114](#decision-114)不再是前置），按 `127-1` `horizontal/prompts` 骨架先行开发、`127-3` 拆出成员技能后平滑接入并在 `114-8` 收官前对齐 `127` 全量。

### <a id="decision-88-detail"></a>决定 88 · 12-08

> 对应总表：[决定 88](#decision-88) · 原文：[总规范 §5.9 口径二十八](../../slimming-and-unified-permissions/spec.md#ruling-28) / [补充裁定](../../slimming-and-unified-permissions/spec.md#ruling-28-supplement)

- **收尾独立审查 19 项逐条裁定（D1–D18 + REL-4）**：
  - ① 撤销新建只认一次性创建凭据（D1）；
  - ② MCP 删项目（D2）、③ 外部工具开关全关时的免权限动作（D3）、④ 个人空间未勾选对 AI 例外只拦插件（D4），三项维持现状；
  - ⑤ 关联仓库里的真实 `.env` 与私钥对 AI 一律拒（`C-03` 不变，D5）；
  - ⑥ 本机保存后写胜出，仅「授予权限」与「验收决定」核版本，同步改写 `S-117`（D6）；
  - ⑦ `home.db` 不比对结构（D7）；
  - ⑧ 平台写死的墙钟时限全部改为只等取消（D8）；
  - ⑨ 桌面操控由 AI 判断风险、拿不准或有风险再弹窗，去除词表逻辑（D9）；
  - ⑩ 删除 `refreshShell` 整页重载（D10）；
  - ⑪ 同 UUID 换包平台不校验 `databases.partition` 表结构（D11）；
  - ⑫ 剪贴板大文件只存引用，敏感文件照收但标记为敏感、AI 与插件不可读（D12）；
  - ⑬ `110`/`111` G1–G5、`56` `N22-G`、`91B-4` 静态 CSS/`confirm()` 门禁恢复，**修订[决定 87](#decision-87) `A4-1` 的「health 只留 8 项」**（D13）；
  - ⑭ 错过的定时任务不补跑，`117` 批改不补（D14）；
  - ⑮ `REL-4` 库改动机制从 `1.0.0` 起生效（维持[决定 82](#decision-82) ③）；
  - ⑯ 单参数断言门禁 `F-TEST-03`、`server/` `cargo test --lib`、`security-invariants-*` 不再自动重试三项 CI 改动全部同意（D15）；
  - ⑰ 桌面回退删除不越界，只同步文档（D16）；
  - ⑱ 隐藏标签页去掉 `KEPT_PANE_FRAMES` 上限（D17）；
  - ⑲ `D-61` 按原话执行（D18）。
- **执行期补充裁定（`1b A1/A2`、`S-82`）**：Linux `ExtensionHost` 沙箱退化（`sandbox=null`）严格 fail-closed，Linux CI 安装 `bwrap`/开启 userns（覆盖 12-06 `#19`），允许 `bwrap+files` 但须在挂载层遮蔽敏感路径；批准将 `S-82` 改写为按 `(plugin_uuid, id)` 隔离（移除跨 UUID bare-name `definition_conflict` 拒绝）。
- **执行期补充裁定（`A1`–`A5`）**：
  - `A1`（`DOC-10`）`1.0.0` 前零存量直接拒绝退役 Manifest 字段（`version`/`consumes`/`signature`）及 `permissions` 块未知键；
  - `A2`（`DOC-07`）`S-52` 与 `S-account-refresh` 一律收紧为严格 `C-09` 零写（不增第 4 条例外）；
  - `A3` `113.3` 删除 Skill 遗留 `version?`，提示词必填 `version` 移交 `127-1`；
  - `A4` 撤回 `SLIM-15` `adapters/` ≥40% 机械行数指标；
  - `A5` 将 `custom_page` 生产挂载接线落地到 `project-home.ts`。
- **执行期补充裁定（`A6`–`A11`）**：
  - `A6`（`perm-07`）定时任务到期复核执行者权限、已入队通知照常投递，维持现状并写入规范；
  - `A7`（`data-16`/`ai-15`）按 D8 删除或下放非 `L5` 业务上限并在 `CODE-QUALITY-AND-ANTICORRUPTION.md` 建唯一「平台常量 ↔ C/L5 依据」表；
  - `A8`（`DOC-23`）改写 `PRODUCT.md:148` 为中央账号登录 + 宿主注入可信 `ActionCallContext` 身份；
  - `A9` 追认按 `local_access` 分档运行至多 4 个 `ExtensionHost` 进程并同步 `C-10` 与 `ARCHITECTURE.md`（2026-12-31 用户同意补一句：[决定 150](#decision-150) 的副本在的时候另多开一个，单独给副本用，最后一份没了就结束）；
  - `A10` 批准加固 `security-invariants.mjs`（AST 提取测试标题 + 代码列符号存在核验），死导出一次性清理不加阻断门禁；
  - `A11` 退役并关闭历史认领板 `#1743`。
- **执行期补充裁定（用户 2026-12-09）**：
  - ① **`C-09` 第 4 条封闭例外 `S-subtask-stop-record`**：本人亲手停止被委派的子任务时，只在主工作上记一笔「已停止」状态（不写任何业务内容），让主工作继续并在下一轮获知；撤权、停用插件仍严格零写入，其余新增例外仍须用户拍板；第四条例外登记在 `docs/system/SECURITY-INVARIANTS.md` 与 `docs/system/security-invariants/S-subtask-stop-record.md`（AGENTS.md 已随 #2840 精简，不再逐条列例外）。
  - ② `P1-13`（创作台与命令行统一打包、新草稿可直接运行、沙盒真装真跑）不进 `113.3`，移交 [`114`](batches/114.md)。
  - ③ `host-08 / 2c-5` 收窄 `PluginRegistration` 时 3 个门禁脚本只改读法、不放松检查，AGENTS.md 内置插件装配一句同步为 `registration` + `workbench`。

### <a id="decision-89-detail"></a>决定 89 · 12-08

> 对应总表：[决定 89](#decision-89) · 方案说明：[`specs/agent-text-audit/README.md`](../../archive/agent-text-audit/README.md)

- **绝对类型与语法树检查准入**：决定 70 撤掉的规则可以换成类型或语法树检查回来，前提是绝对（零基线、零计数、零逐文件豁免），且合乎「三不写」（读语法树、类型或 Manifest，不对源码或文档做正则计数）。
- **`pnpm lint:ci` 与 `pnpm t1`**：`pnpm lint:ci`（`tooling/gates/lint/ci/biome.jsonc`）挡 CI，只装本方案新加的绝对 Grit 规则，每条先清零存量再开启（首批 `no-window-dialog` 与 `no-compat-name`）；根 `biome.jsonc` 的旧规则仍只作编辑器与 `pnpm lint` 提醒；新增 `pnpm t1` 串起 T1 五步加 `lint:ci`。
- **红线与归档边界**：红线文字留在 `AGENTS.md`，Claude Code 钩子只作补充；归档目录（`docs/archive/`、`specs/archive/`）不动。

### <a id="decision-107-detail"></a>决定 107 · 12-19

> 对应总表：[决定 107](#decision-107) · 来源：2026-12-19 严格模式 A 全仓端到端总审（基线 `350be47f7`）57 / 57 待拍板项用户本人逐项弹窗裁定。其中标 **【非默认项】** 的 6 项为用户明确否决保守默认项后的最终裁定，后续实现与评审必须严守、不得私自回改。

- **产品动线与视觉**：
  - `#10` 删除每条助理回复下的单选项 `…` 菜单（日常仅留「复制」）；改为在 `/settings/evaluation`「我的题」新增「从历史对话导入」反向拉取。
  - `#11` **【非默认项】** 维持现状：状态环 12 族全开 60fps 动画不变。
  - `#12` / `#32` 视觉全面收敛极简无色基调：项目首字母图标统一主题色（删已失效 10 色哈希），并随决定 102 退场插件清单 `hue` 字段。
  - `#22` 角色对话派出的后台子任务统一归项目/分区工作线，仅将发起 `Character` 记作来源标签。
  - `#25` / `#47` 新手方案统称「随装起步方案（Starter Blueprints）」（零 `official`）；外部服务插件与内容技能的**自身词典**允许自然提兄弟插件名（平台层仍严格零硬编码）。
  - `#30` **【非默认项】** Coding 删除 MCP 服务器不论是否绑密钥，一律弹出二次确认框。
  - `#42` 灵光（Lingguang）顶栏 4 个固定转换按钮迁移至平台通用 `placement` 目标发现入口。
  - `#48` `planning-methods` 仅保留 7 个通用工作法（及高频通用域）为 `auto`，将暂停中 `130-1` 的 8 行业 + 6 叠加方法改为 `manual` 降噪。
- **安全红线与权限边界**：
  - `#20` `[P0-31]` 直接按 P0 双保险修：`cognia`/`dataset`/`todo` 三插件补齐 `validateResult()`，且平台写事务底层同步加自动复核。
  - `#23` `S-onboarding-secret-hold` 彻底删除 `raw` 原样外发选项，仅留 `strip` 与 `exclude`（100% 统一 `C-03`/`D5`）。
  - `#3` `commitModelProvider` / `store.retarget` 补齐 `expected_updated_at` CAS，与外部连接器改密钥网址保持同一标准。
  - `#6` **【非默认项】** 保持现状：不拦截只读 `git show/diff/cat-file` 历史参数（仅守死磁盘工作区与暂存区）。
  - `#7` **【非默认项】** 保留 `services.evidence.hold()` 在 `scope === undefined` 下的现行放行行为，修正代码注释使其与行为一致。
  - `#26` 注册期硬拒 `kind: "command"` + `effect: "read"` 矛盾组合，真只读动作一律改声明为 `query`。
  - `#27` 抽无状态纯 HTML sanitizer 至中立公共基础包，供工作台 Artifact 预览与插件共同复用（`BL-381`）。
  - `#36` 立刻补 1 条隔离自动化测试验证宿主全局搜索对 `U-01` 私密账号 Feed 的过滤（已过则留门禁，漏滤则按 P0 修）。
  - `#54` Shelf `admitFolder` 遇含 `../` 越界路径直接 fail-closed 拒收，并同步修正 `shelf-settings.test.ts:150-155`。
- **过度防御松绑与 AI / 数据契约**：
  - `#1` / `#15` Account 客户端与云端团队 DTO 统一改为「宽容忽略普通新字段 + 显式黑名单死拦敏感凭据键（`accessToken`/`apiKey` 等）」。
  - `#5` `team-memory` 本地与云端同步彻底删掉 15 词前缀、JSON 拒收与正则，改靠禁挂个人记忆引用 + 本人确认发布守边界。
  - `#21` **【非默认项】** 在[决定 70](#decision-70)正式为 `evaluation.db` 登记第 5 库显式豁免，删除 `batches/63.md:129`「不加第五库」暂挂建议。
  - `#31` / `#44` 彻底松绑：去掉 RSS 60 秒墙钟强杀（改靠 `AbortSignal`）；Coding/Pages/Feed 11 处非 L5 业务硬顶全部改分页/分批/按需挂载。
  - `#33` 区分对待：`outputs.select` 改 LWW 放开；`agent.saveMcp` 因涉外部连接端点保留 `expected_version` CAS。
  - `#41` 去掉日程 `operations.ts:250` 2000 字结果硬截断与待办 AI 输出硬切（完整保留或引用展开），其余合理单批参数补 `// R8` 注释。
  - `#43` 粘贴 Token `unknownScopes` 放行规则同步扩到只读动作，并统一给 7 个倒挂服务补 `"token"` 读权限（解锁 18 服务死锁）。
  - `#53` Shelf `catalog.json` 坏记录单条隔离跳过不拖垮设置页；`project-arrival` 取消 240 字静默截断并更新测试。
  - `#56` Form AI 草稿取消单选项单选题静默降级，原样保留选项文本交用户决定。
- **跨端同步、接口与包体**：
  - `#2` / `#16` 趁 1.0 前一刀切：删除 0 调用且恒返空的 `services.installations.projects()`；统一 MCP `context_bind`/`context_unbind` `binding_scope` 枚举命名。
  - `#4` 保留 `catalog.db` 防旧版本程序误写新库的版本号底线，修正 `apps/local-host/README.md:98` 表述。
  - `#9` **【非默认项】** 三项宿主边缘细节维持现状不动（`space-sync-http` 409、带图回退未标 `vision`、`sqlite-version-notice` 中文）。
  - `#17` 工作台三项收口：直指 `/settings/runtimes` 删旧内置表；安装卡支持按需展开 AI 提示词全文；去掉 `750ms` 轮询全走 SSE（缺键回退 `common.error.unavailable`）。
  - `#34` 包体瘦身双管齐下：先挤内部水分（Pages 13 语言高亮按需加载、Goals 补去重/清测试包、Feed 删禁用脚注、主包合并重复 IIFE），并把 Markdown 渲染下沉成预装/外装同等可用的无特权共享能力。
  - `#35` 核查并清掉残留探测点后，趁 1.0 前彻底删除永远返回 `gone` 的空壳动作 `feed.runs.decide`。
  - `#37` 修复 `[P0-32]` 采用平台根治方案：由宿主 `scopeRuntimeReplica.locate` 统一从外层分区作用域注入 `projectId`。
  - `#38` `definePublishedKind` 复用同 `request_id` 传异版本统一改为报 409 冲突（对齐 `dataset`/`form`）。
  - `#39` 1.0 前单开小专项把 7 个原生插件（`s4-3b`）一次性接入跨端前向兼容 `readReceived`。
  - `#50` 趁 1.0 前把 `diff.changeset.v1` / `coding.changeset.v1` 改为中性协议名（如 `workspace.changeset.v1`），彻底清零代码侧 `platform-plugin-names.json` 白名单。
- **多语言、连接指引与插件 DX**：
  - `#13` `manifest.ui.help` 解析器改为宽容忽略未知扩展键（与同目录 `file-reader.ts` 对齐）。
  - `#14` `packages/plugin-sdk` 声明/解析器校验提示升级为英文开发 `message` + 标准错误码三语词典渲染。
  - `#40` 清理或英文化 `todo/src/action-schema.ts` JSON Schema 中文 `title` 字段。
  - `#45` 将 `github`/`gmail`/`notion`/`feishu` 4 组有用提醒并入 `oauth.note`/`cli.note`，彻底删掉冗余 `guide.{oauth,cli}-note` 通道及 24 组（72 条）过期死词条。
  - `#46` 接通透传 `gmail.mail.no-body` 原因键至界面，向用户明示纯附件/无正文邮件导入原因。
- **测试、AI 门槛、门禁与归档**：
  - `#19` 系统性 `F-TEST-03` 弱拒绝原因码（~200 处）维持 1 条系统性 P1（先修静态守卫再分批补齐精确错误码，不阻塞 35 项 P0 止血）。
  - `#24` 将 `SKL-17`（0/10）与 `91-3`（37%）失败样本冻进 `horizontal/evaluation` 题库，设为 `115`/`117` 开工前硬门槛并先拿 `HEAD` 真模型重跑摸底。（12-21 [改用现有评测题](#policy-audit-1221)，专用冻结题与判定代码删除。）
  - `#49` `createIsolatedPluginHarness` 一步到位默认开启权限/受众/参数严格校验，并同步补修 36 个测试。
  - `#51` 先扫全仓现有 `en-US` 调用修复界面误写，再收严 `no-hardcoded-locale-format` 连带拦截 `en-US`（放行 `en-CA`，极少数机器日志加豁免注释）。
  - `#52` / `#55` 清零测试类型报错后将 `pnpm typecheck:tests` 接进每次 PR 的 `ci.yml` 与 `t1:steps`；`openGoalBrowser` 在 `CI=true` 及安全 E2E 下缺 Chrome 强制失败。
  - `#57` 先清 11 条 `stale-reference` + 28 条 `duplicate-id`，再对其开启 `check-spec-coverage.mjs` 分级 CI 阻断；576 条 `uncovered` 保持增量报告。
  - `#8` / `#18` / `#28` / `#29` 归档退役 `scripts/memory-evaluation/` 旧脚手架；立刻修正 `design-system/README.md` 至 `<20 KB`（旧业务类名随 `91B-3` 退场）；温和清理 `docs/design/kit/`（删 683 KB 废 `settings.css` + 给 `build.mjs` 加 `--check`，归档 `runtime-and-recovery/`，`batch-review-105-1b/` 待核收后归档）；`UIV-20` 与零散尾项转正入账（`120`/`91B-3`/`REL-1`/`BACKLOG`）后立刻归档 3+ 旧目录。

### <a id="decision-146-detail"></a>决定 146 · 12-30

> 对应总表：[决定 146](#decision-146) · 来源：2026-12-30 历史决定全景复盘（基于现行主线实现与日常使用顺畅度，一骏逐条弹窗裁定 14 项产品／体验／架构议题 + 实施步骤）。

- **8 项批准调整（先落文档，再按功能拆独立小 PR 逐项实现；涉及调整 `S-*` 安全条款的 PR 动手前须逐条展示旧文、新文与对应拒绝用例，经本人确认后再改）**：
  - ① **Git 页本人操作松绑与公司私有 GitHub（改[决定 116](#decision-116) ④⑦、[决定 126](#decision-126) ③）**：本人在 Git 页亲手点击推送、评论、建 PR 直接发出，不再二次弹批准卡；仅合并 PR 与强推（force push）等高危动作保留确认。AI、工作流、后台任务或外部工具发起的一切远端写操作照旧每次弹审批卡。同时补支持公司私有 GitHub（GitHub Enterprise）账号与仓库操作。
  - ② **工作流受控自动化（改[决定 112](#decision-112) ②⑥、[决定 119](#decision-119) ①④）**：默认保守行为不变（新建或未勾选放行的工作流外发仍每次停下等本人点头）；允许本人在单条工作流里针对**固定的发送目标**一次性勾选授权自动外发——一旦修改工作流步骤或发送目标，自动放行立即作废并退回逐次确认，途中失联不自动重发。删除类动作不再全盘一刀切禁止，改为允许按「可撤销／进回收站，或执行前停下等本人确认」受控放进工作流。后续实现 PR 同步按程序更新 `S-irreversible-callers` 与 `S-43`。
  - ③ **AI 回复语言默认跟随用户输入（改[决定 67](#decision-67) ③、[决定 74](#decision-74) ②⑤）**：对标记 `follow` 的模型调用，宿主默认跟随用户**当前这一句输入**的语言回复；若用户只贴代码、报错、图片或材料而无自然语言表述，则回落到软件界面语言；用户明确指定某语言时永远听用户的。模型侧指令、工具说明与系统技能正文仍保持英文单份不变。
  - ④ **待办快速录入本地 0 毫秒日期识别（改[决定 90](#decision-90) ①④）**：常见中／英／日明确日期时间表达（如「明天下午 3 点」「下周五」「tomorrow 9am」「来週月曜」等）在本地 0 毫秒即时识别为日期标签——不改用户原话（守决定 91）、支持一键点「×」取消、拿不准时不乱填；复杂口语在停顿后再交给大模型补认。同步校准决定 90 与防腐规范 §6：明确的标准日期／时间语法解析属于结构化格式解析（与 ISO 日期、路径、状态码同类），不属于禁用的业务词表。
  - ⑤ **统一键盘停止 AI 手感（改[决定 2](#decision-2)）**：个人助理对话与 Coding 统一支持「双击 `Esc` 停 AI」+「`⌘.`（macOS）／`Ctrl+.` 一键停」：有输入法选词、弹窗、下拉菜单等浮层时 `Esc` 优先处理它们；AI 正在运行且无弹层时，按第一下 `Esc` 轻提示「再按一次停止」、1.5 秒内按第二下立即停止当前这一轮（且不收起助理对话窗）；AI 未运行时助理窗按 `Esc` 照旧收起。
  - ⑥ **插件读取「本人正在做什么」（12 项上下文）并入决定 127（改[决定 109](#decision-109) ②、[决定 127](#decision-127) ④）**：不再免声明默认全开；插件要读 `system.context` 必须在 Manifest 中声明，外装插件在安装时与其他权限一起经本人一次同意（自带预装插件默认已同意不弹窗）；设置里的总开关／按插件开关以及工作记录审计照旧保留。后续实现 PR 同步按程序更新 `S-plugin-context`。
  - ⑦ **插件彻底卸载清空权限（改[决定 70](#decision-70) ⑤）**：插件停用或从某个项目移除时照旧保留长期权限（免得暂时关掉又重装授权）；但当本人把插件**从电脑彻底卸载**时，清空该插件的全部权限记录，以后重装时重新确认。
  - ⑧ **插件定位减负（改[决定 68](#decision-68) ① `112-2` 笔记归属）**：`Jelly` 专注纯日历日程，随手记统一归「灵光（Lingguang）」消除功能撞车（2027-01-01 已实现：一骏定随手记不再关联日期，日历右侧只留当天日程和快速添加，灵光不加日期字段；`S-jelly-discard-token` 的新旧条文经本人确认后改为只管日程）；`Issues` 与 `Risk` 退到插件市场二线分组降噪（保留代码不删）。
- **⑨ 6 项经复盘明确维持现状（后续不再反复重提）**：
  - **必须先登录云账号**：作为商业化前提，未登录时只有登录页，本机空间也须登录后打开；已登录后断网或登录过期照旧不锁本机数据（延续[决定 70](#decision-70) 11-29 ①）。
  - **长对话默认 90% 触发分段压缩**：[决定 131](#decision-131) 已上线分段压缩，默认 90% 触发不动，用户可随时点「整理上下文」或在模型设置自调比例。
  - **修改已装插件维持[决定 71](#decision-71) ④**：同一草稿反复打磨原地覆盖；从已装插件点修改一律起新插件（新 UUID）并走数据搬运，换上时一键停用收起旧插件；绝不引入插件版本号。**同日晚已由[决定 150](#decision-150) 改**：从已装插件改也一直是同一个插件；不引入版本号这句不变。
  - **普通项目间保持完全隔离、仅个人空间可跨项目**：保持极简星型结构不串台；强关联代码放同一项目多目录，共享文档走个人空间发布引用。
  - **三项性能／稳定性维持现状暂不动**：状态环 12 族 60fps 全开动画（[决定 107](#decision-107) `#11`）、隐藏插件 iframe 不设上限（[决定 88](#decision-88) D17）、插件 SQL 现行执行模式（`S-59`）。
  - **信息流两项维持 12-24 现状**：YouTube 订阅只留标题与简介（不抓字幕）、邮件附件只存原件问到才读（不提前抽文字索引）。
- **⑩ 文档治理收口**：同 PR 将 10 条已过期／被取代的早期流程与排期决定（`22`、`26`、`27`、`28`、`29`、`31`、`34`、`44`、`57`、`96`）归档至 [decisions-archive.md](decisions-archive.md)（在本文保留单行锚点桩守住全景图与历史引用），并同步修正 `AGENTS.md`、[代码质量与防腐规范](../../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md)、[`PRODUCT.md`](../../../PRODUCT.md) 与本表中的过时描述。
