# 全仓体验瘦身、插件大一统、统一长期权限服务层与防线前移总规范

状态：主干已按批次 113 实施收口（**2026-12 校准**：A1 与 A9 已定案——`ExtensionHost` 按 `local_access` 分为最多 4 个进程并配合 `129-4` 转发口与 Linux `bwrap`；现行安全口径以 `docs/system/security-invariants/` 与 `docs/system/HOME-DATA.md` 为准。以下保留 2026-11-29 总规范修订历史：登录仍为必需并撤回 `BLIND-09`；跨空间勾选即长期且双向生效；外部插件直接用本机文件/网络在安装时问一次；判断规则去草稿/发布双轨、保存即生效；合同与身份先行见 §7.1。同日复查删去本次修订自带的多余确认与流程（致崩自动停用、预设切片、设计评审前置等）；外来包撞上已装插件身份时问一次替换（用户裁决）；补入 §5.8 代码复查补漏清单 `SUP-01` ～ `SUP-11`；同一目录可被多个项目共用、本人亲手做的跨项目引用不做严格限制（用户裁决）。此前：2026-11-28 决定 70 批准并经大一统终审修订，2026-11-29 补入平台-插件彻底解耦与全场景 Manifest 统一协议、跨空间极简化与个人空间特例规则及全量文档/Skill 随代码重写闭环，随第 113 批实施）

本规范是 Molis Work 与上游 Molis Prologue 双仓全量瘦身、插件彻底大一统、平台-插件彻底解耦（统一协议 ＋ 插件 Manifest 按需自主提供，刷新与业务限额主权归插件）、默认长期统一权限服务层收口、双仓 41 项高价值 P0 不必要区分清零、开发规范防线前移、Zero Dead Code 清零与测试/门禁/CI 提速的持久化单一事实来源，由路线书[决定 70](../post-anticorruption-roadmap/reference/decisions.md#decision-70)确立，并通过[第 113 批](../post-anticorruption-roadmap/reference/batches/113.md)（`113-1` ～ `113-8`）分步实施。上游 `molis-prologue` 的逐模块施工明细（含 163 项松绑与 12 项 P0 去分类）由上游仓库 `docs/slices/slimming-batch-113.md` 承接。

---

## 一、产品总纲、核心铁律、保留边界与 12 条硬安全底线

### 1.1 四大产品原则与十一条核心铁律

**四大终极目标**：① **更好用、更易用**；② **限制更少（只守 12 条真安全底线，坚持不干涉原则与平台-插件彻底解耦）**；③ **插件、权限与平台架构彻底大一统**；④ **运行与 CI 全面提速**。

| # | 铁律名称 | 刚性执行标准 |
| :---: | :--- | :--- |
| **1** | **只守 12 条真安全底线（Bucket C `C-01` ～ `C-12`）** | 运行期硬拦截、`403`/`409` 阻断、`SIGKILL` 强杀、前置弹窗与只读锁**只能服务于 Bucket C 12 条硬安全底线或防真实不可逆外部损毁**；其余无意义运行期限制、机械强杀、单机 CAS、必填理由、人工冷却/TTL、审美/格式拒存与冗长确认流一律彻底拆除或大幅放宽。 |
| **2** | **不干涉原则（Non-Interference Principle · 不越俎代庖）** | ① **平台不干涉插件的使用过程、行为、决定与表现**：在 Bucket C `C-01..C-12` 与 `UnifiedPermissionService` 之外，严禁在运行期或加载期对插件实施“自以为是”的审查、改写、截断、强杀或拒载（如自动注入全局 DOM/焦点劫持脚本、审美/配色/文案/三语全等硬拒、禁 `query` 发 GraphQL `POST`/调模型/写缓存、封杀标准 SQLite `VIEW`/`TRIGGER`/FTS5/CTE/BLOB、64MB 堆/1,000 行/3s 事务/16KB 事件微限额强杀、付费 AI 后因元信息微动弃果、或内置与外部插件不平权分叉）；② **插件与平台模块不替用户做判断**：忠实执行用户明确意图，不拒存草稿、不阻断主动编辑/归档/删除/恢复/重开终态记录、不强迫填写理由或走冗余确认、不以单人 CAS 阻塞保存、不静默删改截断内容或隐藏用户入口；③ **质量标准只走「软指引 ＋ 用户可配（Advanced Settings）＋ 沙箱自测」**，绝不演化为静默运行期硬拦截。 |
| **3** | **防线左移（Shift-Left · L1 / L2 / L3 分层）** | **L1（真安全底线 `C-01..C-12`）** 运行期绝对硬强制；**L2（工程质量与规范）**——代码质量、SQL 索引与分页、长耗时 `AbortSignal` 协作取消、外观语义令牌、自愿状态机整洁性、跨动作引用、单测与多语覆盖——全部前移至双仓 `AGENTS.md`、`docs/system/DEVELOPMENT-REQUIREMENTS.md`、`skills/molis-plugin-dev/`、`skills/molis-design-ui/`、`skills/molis-prologue-ai/`、Plugin Studio **Advanced Settings** 提示词注入与隔离沙箱自测，绝不转嫁为终端用户运行期强杀或拒存；**L3（用户体验与自由度）**——日常工作流默认宽松顺滑放开＋即时生效＋一键撤销 / 温和事后提醒。 |
| **4** | **运行期限制三问准入门槛** | 任何 PR 只要想在运行期新增一条拦截报错、强杀超时、确认弹窗、只读锁、冷却死区或拒存/拒装规则，作者与评审必须书面通过三问，**任一不成立即驳回**：① 是否直接守住 `C-01..C-12` 真安全底线之一，或防范真实不可逆外部损毁？② 能否前移到开发规范、插件/设计 Skill、创作台 Advanced Settings 提示词指引或构建期非阻断告警？③ 能否改为「默认宽松放开＋即时生效＋一键撤销/温和提醒」，或经 `UnifiedPermissionService` 原地长期记住？ |
| **5** | **默认长期授权 ＋ 域内跨能力默认有权 ＋ 跨空间极简 ＋ 行为即授权 ＋ 目录两层模型** | ① 本机经操作系统授权的目录默认可访问（仅守 `C-03`），项目内每目录只设轻量化「只读 / 可读写」两档开关；② 全栈 **22 套**碎片权限与 Prologue **12 处**权限门收口为唯一 `UnifiedPermissionService`；③ 一切授权按稳定 `(scope, subjectKey, capability)`（插件键 `plugin:<plugin_uuid>`）持久化存储，寿命仅二元——**默认 `permanent`（长期有效：跨重启、升级、切分支、工作树变动、卸载与清数据卸载后再重装均绝不清理，仅用户手动撤销失效）** 与显式 **`once`（仅本次）**，清零 10 处卸载清权、15 处人工 TTL 与 14 处环境/哈希/inode 自动作废；④ **作用域内跨能力默认放行（`via: "scope_default"`）**：只要调用方与目标插件/工具/场景/技能/连接器/已连 MCP 同属同一已启用分区或继承自合法父作用域，只读与本地写一律按调用方既有权限直接放行（彻底消除 4 层跨插件门、25+ 微权限、自用围栏与子代理静默清零，仅对 Bucket C `C-02..C-09`/`C-11` 及 `D-13` B 设门）；⑤ **跨空间极简化与个人空间特例**：普通项目空间默认互相隔离、不跨空间使用（不再建复杂多对多跨项目细粒度授权矩阵，人类本人亲手发起的手动推送/搬运与 `⌘K` 全局直达不受影响）；**个人空间是唯一特殊空间**，默认不跨进其他项目空间；用户直接在**个人空间的「空间配置」**中打开显式「允许跨空间使用」开关并勾选允许使用的空间列表（含可选涵盖全部个人项目），**勾选即长期授权且双向生效**（个人助理/个人总览/个人工作流可读被勾选空间的摘要与正文，被勾选空间内也可使用个人空间的技能、角色、记忆与已连服务，不再按次询问），统一落入 `UnifiedPermissionService` 持久化（手动关开关/取消勾选即时触发 `onRevoked` 守 `C-09`），取代原深藏于助理设置页的逐项目 × 逐字段 `assistant.overview_grants` 复杂矩阵；⑥ 收口 10 类 **行为即授权（`origin: "action_as_grant"`）** 消除 18 处多余弹窗；⑦ 11 个跨时间业务模块清除私有权限表/快照/TTL，仅经薄三口（`check` / `recordGrant` / `onRevoked`）接入，对业务逻辑最小干扰。严禁在外部私建平行 `*-authority.ts` / `*-policy.ts` / `*-grants.ts`。 |
| **6** | **平台-插件彻底解耦与统一 Manifest 能力协议（硬性要求）** | ① **平台只定义统一协议与基础设施原语**：平台仅提供统一协作协议与无业务偏见的底层原语——统一 `refresh` 动作/事件与精准作用域 `invalidate(target)`、游标分页 `{ cursor, page_size }`、二进制流式与 `BlobHandle` 旁路、外壳唯一复用 SSE、事件总线，以及 Bucket C `C-01..C-12` 与 16 条物理/DoS 安全底线（`L5-01..L5-16`）；② **全部业务能力、自动刷新策略与业务限额主权 100% 归插件**：在全部 **22 类**平台聚合与协作场景（`S01..S22`，详见 §5.7）中，是否参与、何时/如何自动刷新（`manual` / `event` / `interval` / `push`）、点击刷新做什么，以及所有业务条数/行数/字数/载荷/速率/分页边界，均由插件通过严格**按需自愿（Opt-In）的统一 Manifest 声明 ＋ 标准插件接口**自主提供与控制（未声明即零参与、零唤醒、零副作用），平台严禁强加固定轮询、全页 `location.reload()`、全局失效广播风暴或静默截断（清零 `RF-01..RF-57` / `GAP-1..GAP-8` 与 `L1..L4` 中的平台业务硬限）；③ **平台代码零硬编码插件名与私有接线钩子**：严禁在平台代码（`apps/`、`packages/`、`horizontal/`、`modules/`、`server/`）中硬编码具体插件名/动作名/语言包插件名、新增仅服务少数内置插件的编译期私有注册钩子（如 `pageClient`、`clientUses`、`personalTaskCaptureRoute`、`home_dock_default`、`surfaceAliases`、`clientAssetSpecifiers`、`settingsClient`、`PLUGIN_OFFERS`、`INTEGRATION_DRIVERS`），或以 SSR 静态白名单排除第三方与创作台插件（清零 `C1..C11`）；④ **双向适配**：平台每新增跨插件协作场景，必须先定义对全部插件平等开放的 Opt-In Manifest 块与标准接口（同步更新 `skills/molis-plugin-dev/` 与 Plugin Studio `Advanced Settings`），插件开发与创作台按需适配。 |
| **7** | **插件彻底大一统（1 套逻辑、0 特殊分叉、仅展示层可选 `official` 标签）＋ 创作台特化 Coding Agent** | ① **100% 删除运行期/安装期签名、Ed25519、发布者公钥、信任分级与吊销体系**（签名属未来插件市场独立服务；运行时 0 处按官方/签名写分叉，仅展示层允许可选 `official?: true` 标签）；② **全员独立分库（撤销原 `D-65` 并表！）**：全部有状态插件统一使用 `<partition>/libraries/<plugin_uuid>.db` + `WAL + NORMAL` + 懒打开连接池，将剩余 6 个遗留插件（`goals`/`feed`/`coding`/`schedule`/`risk`/`inbox`）迁出 `molis-work.db`，彻底删除 `databases.project`/`databases.home` 与双套宿主，仅留唯一 `PartitionPluginHost`；③ **统一单扩展进程（A1，VS Code `ExtensionHost` 模式）**：废止双轨执行与原 `D-67` 内置同进程特例，所有插件跑在同 **1 个**独立扩展进程（密钥/DB/权限全留 `local-host` 守 `C-02`、~50MB 固定开销、全平台一致），删 `packages/plugin-sandbox` macOS-only Seatbelt 与 4,232L 重复 `installed-*` 宿主；④ **统一按需懒加载 `srcdoc` iframe（A2，废止原 `D-66` 双轨！）**：将 `goals` 迁入 `clientFactory`，全员统一 `srcdoc` iframe，支持无限分屏仅挂载当前可见 N 格（后台隐藏不预建），创作台/外部插件共享同一完整前端渲染能力；⑤ **Plugin Studio 彻底重塑为「特殊形态的 Coding Agent」**：废除 129 文件 14,496L + 4.14MB 封闭 JSON-DSL 审讯机与 11 组件树，改为「复用 Prologue 循环直写标准 `PluginDefinition` TS/HTML/CSS ＋ 用户可配 **Advanced Settings** 注入 Prompt ＋ **Isolated Test Sandbox** 实时预览与随时一键安装」。 |
| **8** | **零插件/Skill/Character 版本与冗余 Schema 校验 ＋ 唯一 UUID ＋ 同名交 AI ＋ 按修改权限防乱改** | ① 取消插件版本号体系（SemVer/升降级/回滚状态机、`upgrades[]`、`sameJson`），删 8 个插件升级文件 + 22 个休眠 Home/SQLite 升级连续性文件 + 重型 `home-restore` 日志引擎（精简为 ~350L 热备/APFS 克隆）+ `tooling/versions.json`/5 版本脚本/2,270 处 `/* @version */` + 运行时 `output_schema`/938 处 `additionalProperties: false`/`@1` 后缀，仅留 ~250L 最小 `C-12` 护栏（保留 `D-40` B 桌面二进制更新确认页）；② **同步彻底去除 Skill 与 Character（角色）的版本概念，永远只留用最新版**：删除 Work `modules/characters/` 的多版本发布/历史版本列表/回退/Artifact 定版/「本项目第 N 版 · 原件第 M 版」双版本号、Work `skill-authoring`/`skill-import` 的 Skill 递增整数版链，以及 Prologue `skill/`、`character/` 的 `version: number` / `id@version` 强制版号与草稿/发布双态锁；Skill 与 Character 保存即最新版生效，**防乱改统一交由 `UnifiedPermissionService` 设置「谁能修改（edit_authority）」控制**（默认仅用户本人或经用户显式授权的特定主体［如共享项目管理员或明确授权的助理］可修改，未授权插件/模型一律只读不可擅改，模型建议仍须本人一步采纳）；**判断规则同理（2026-11-29 用户裁决）**：取消草稿/发布双轨与不可变已发布版本，保存即生效、只留最新版，试跑是随时可用的可选工具而不是生效前置，修改权同走「谁能修改」；③ 插件 6 套标识坍缩为唯一 **`plugin_uuid`**，允许插件同名；同名插件与同名动作**绝不报错截断**，修掉 `CapabilityRegistry` 漏 `provider_id` 与 14 处 `found !== "one"`，`find-capabilities` 完整返回 `{ plugin_uuid, name, official, summary, capabilities }` 交 AI 结合上下文判断；④ **插件升级 = 新插件**（本人改自己做的除外，[决定 150](../post-anticorruption-roadmap/reference/decisions.md#decision-150)）：普通插件零版本、零迁移代码；仅当新插件（新 UUID）主动声明 `supersedes: <旧 uuid>` 时，平台提供轻量可选数据迁移工具包（受控只读旧插件分库/文件 + 可选一键继承旧权限），由新插件自行一次性导入，旧库不动留作天然备份。 |
| **9** | **包、调用链、代码边界与调用关系绝对清晰、尽量零特例（含 41 项 P0 去多余分类）** | 严禁为同一职责叠设平行分类、多套存储、重复注册表或空壳包装层；改造完成后**所有包的职责边界、单向依赖关系、五大核心主调用链（权限唯一链 / 插件唯一链 / 模型唯一链 / 动作与内部网关唯一链 / 刷新与推送唯一链）与跨模块窄口调用关系必须绝对清晰、零环零绕层、尽量不留历史例外与白名单豁免**。本批同步整合双仓 **41 项高价值 P0 不必要区分**（29 项 Work + 12 项 Prologue，及协同 P1），一次性消除 Home 69 存储碎片、双套首页/MCP/FTS5、5 套聊天管线、7+ 层设置、`?desktop=1`、Artifact/ProcessItem 同构双分、6 套 CAS、7 套引用、160 条动态哈希动作与 Prologue 6 套策略网格/双表记忆等结构债，并在 `113-8` 关门总验清零遗留边界特例白名单、逐包逐链刷新 `ARCHITECTURE.md` / `PACKAGE-BOUNDARIES.md` / `CALL-CHAINS.md` / `SSOT-MATRIX.md`。 |
| **10** | **裁撤即零死代码 + 测试准入三不写（Zero Dead Code）** | 凡拆除或松绑的限制、签名、版本升级引擎、刚性 Studio 审讯机、多余分类与冗余流程，**严禁保留关闭开关、注释块、`if (false)` 或空转胶水**；同一批次/PR 内连根删净对应业务死代码、废弃适配胶水、废弃错误码、孤儿三语词条、伪安全/签名/升级 `S-*.md`、形式主义门禁与锁限旧测试。测试与门禁执行「三不写」：① 不写源码/文档/注释正则、机械行数/语句数计数或一次性收口清单测试/门禁；② 不写整句中文文案与整段 HTML/CSS 字符串硬锁；③ 不写 1–2 用例碎片微文件、不把非 Bucket C 业务摩擦塞进 `S-*`/`test:security`，核心 `.e2e.test.ts` 必文件级 `before()` 复用单个 Chrome 且零 `≥500ms` 硬 `sleep`。 |
| **11** | **精准排期：`109` 之后立刻执行第 `113` 批** | 严守 `D-54` 绝不打断在途 `109-2`/`109-3`；在 **`109` 完成后、`110` 开工前**插入第 `113` 批（`109 → 113 → 110 → 111 → 91/104/105 → 43..90 → REL → SRV`）。其中 `113-1`（纯文档/决定 70/规范与 Skill 前移/需求图同步）零等待立即先行，与 `109` 零代码冲突；`113-2` 先行解绑形式主义门禁后再推进业务瘦身。 |

### 1.2 严守的 5 项用户保留边界与工作流留用裁决（100% 忠实执行）

| 拍板 | 严守边界（不得越权改动） | 协同落法与防偏硬裁决 |
| :---: | :--- | :--- |
| **`D-12`** | **保留第 `111` 批（UPP 星型版本化 Push）与 `69`/`70` 批核心规格原案**（2026-11-30 [决定 72](../post-anticorruption-roadmap/reference/decisions.md#decision-72) ① 修订：推送改为「发布 + 引用」，三库原子提交、私有回执与补账取消，以 [111](../post-anticorruption-roadmap/reference/batches/111.md) 为准）。 | `111-1`/`111-2` 推送改为发布 + 引用（[决定 72](../post-anticorruption-roadmap/reference/decisions.md#decision-72) ①：个人空间固定一版带资产 UUID，项目只存引用、按 UUID 只读取用；确定性引用 ID、>256 KiB `BlobHandle`、全业务插件声明保留；不预记三步、`push_superseded`、CAS 对旧版的持有保护取消）；**因撤销原 `D-65` 并表、全部有状态插件在 `113-4` 统一为独立分库 `<partition>/libraries/<plugin_uuid>.db`**，`110-2` 零唤醒发现与 `111-1` 发布 + 引用式推送对全部插件走完全相同的 1 条代码路径（无跨库同提交，消除内置 / 第三方双轨分裂）。 |
| **`D-13`（2026-11-29 修订）** | **普通项目空间默认不跨空间；个人空间（含个人助理）默认看不见各项目**；直接在**个人空间的「空间配置」**下提供显式「允许跨空间使用」开关 ＋ 允许使用的空间多选清单（含可选全选/涵盖新建个人项目，取代原深藏于助理设置的逐项目 × 逐字段 `assistant.overview_grants` 矩阵）。**勾选即长期授权、双向生效、不再按次询问**（2026-11-29 用户裁决，取代原 B 方案「读正文按次弹窗」）。 | 默认盲不变；勾选某空间后：① 个人助理、个人总览与个人工作流可读该空间的摘要与正文；② 在该空间内可使用个人空间的技能、角色、记忆与已连服务。开关与清单统一落入 `UnifiedPermissionService`（默认 `permanent`，手动关开关/取消勾选即时触发 `onRevoked` 守 `C-09`）；同步拆除隐蔽缺陷 `AST-29`（切换跨空间勾选或总览范围时抹空整段历史对话），确保开关仅约束后续读取、不毁历史。文中其余处的「`D-13` B」均指本修订版。 |
| **`D-40` (B)** | **严格保留首次启动多步引导向导与桌面端二进制应用全屏更新确认页本体**；仅改三项：**新建项目就地秒建 ＋ 空闲按 `⌘Q` 直接退出不弹窗 ＋ 补回轻量菜单栏托盘状态速览**。 | **显式废止/驳回二轮工作台审查 `WB-19` 中「更新改顶部轻条」子句！** 任何实施 PR 不得删除或降级桌面端二进制全屏更新确认页与首跑多步向导本体（删除升级引擎时**仅删**数据库维护页 `upgrade-opening.ts` 与 `home-rollback.ts`）；仅落地 `WB-19` 中的就地秒建项目（去建项强勾 `user_confirmed`）、去掉 `OwnedIdle` 空闲 `⌘Q` `NSAlert`、修复首页待办 `openItem: () => {}` 空函数与删除 160ms 人为延迟。 |
| **`D-54`** | **绝不打断在途 `109-2` / `109-3`**；合入后再进入代码瘦身。 | `113-1` 仅触文档、路线书、规范、Skill 与 Studio 提示词，与 `109` 零文件重叠；`113-2` ～ `113-8` 严格排在 `109-1` ～ `109-3` 全部合入之后，并在 `113-3` 顺接复核 `109-2` 迁入 `plugins/native/git/` 后的 Git 并发写锁与 `git_head_sha`。 |
| **`D-62`（协同 `91`）** | **`D-62`（真 SSE/缓存/Coding 压缩）与第 `91` 批及 Prologue 无重复协同**；`D-55` M1 解绑慢审 OAuth；`D-56` `SRV-1..8` 排在个人主力打磨后（决定 24）。 | **`113-7`** 完成上游 `molis-prologue` 唯一一次 `vendor/prologue-sdk/` 换包（吃进 `#142..#146`、窗口 A1/A3、12 项 P0 去分类与长期权限能力、删除 A4 过激熔断器）；**`113-6`** 修通 `AH-25` 跨协议切模型并默认启用已验证模板 `prompt_cache: "best-effort"`；**`91-2..4`** 零重复换包，专攻 60 FPS SSE、首轮 Prompt 4–8K 与废 Coding 40%/60% 永久摘要锁（`91-4` 仅调本地触发阈值至 75%–80% 并去永久摘要锁；上游持久化 `compaction-checkpoint` 随窗口 B `62-0` 落地并由 `62-1A` 接线与退役 `coding/history-digest.ts`）。 |
| **保留 `roadmap-board-sync.yml`** | **明确保留 `.github/workflows/roadmap-board-sync.yml`** 维系 Issue `#1743` 与在线需求图同步。 | 显式覆盖测试/门禁二轮审查原删除建议；Molis Work 保留 4 份工作流（`ci.yml`、`full-suite.yml`、`release-macos.yml`、`roadmap-board-sync.yml`），仅在 `113-2` 删除 `visual-audit.yml`。 |

### 1.3 零妥协的 12 条硬安全底线（Bucket C 标准编号 `C-01` ～ `C-12`）

以下 12 条构成双仓不可配掉、不可插件绕过的硬安全笼子，在全部瘦身与大一统改造中 **100% 保持原力**（全仓统一采用此规范编号 `C-01` ～ `C-12`）：

| 编号 | 硬安全底线 | 必须守住的刚性语义（与解除的误伤界限） |
| :---: | :--- | :--- |
| **`C-01`** | **回环监听、Origin/CSRF 与点击劫持防护** | `127.0.0.1` 绑定、Host/Origin 校验、CSRF 防护、IPC 首次 HMAC 鉴权防恶意网页远程接管（仅删本机 30 分钟强制 403、8 小时强断流与 500ms 吞点死区）。 |
| **`C-02`** | **密钥与凭据全程隔离** | API Key / OAuth Token / 原生凭据永不进 JS 域、插件扩展进程内存、模型上下文、前端、日志、记忆与未加密云同步；取消即清飞行中 `useTokens`；剪贴板跳过密码管理器；统一 CAS 支持 `sealed: true` AEAD。 |
| **`C-03`** | **路径穿越与真敏感目录红线** | `realpath`/`O_NOFOLLOW` 硬拦 `../` 与软链逃逸；硬保 `~/.ssh`、真私钥（非 `.pub`）、真实 `.env`（非 `.env.example`）、`.git` 对象库与系统关键目录（`rm -rf /`）；外链禁 `javascript:`/`data:`/`vbscript:`（放行 `mailto:`/`vscode://`/`obsidian://`/`slack://`）。 |
| **`C-04`** | **AI 与插件 SSRF 防护** | 硬拦云元数据 `169.254.169.254` 与未授权内网探测，跨 Host 重定向剥 `Authorization`/`Cookie`（区分发起者：放行用户亲手粘贴的内网/本地 URL 与用户自配局域网 Ollama/MCP；其中「用户自配局域网 Ollama/MCP」用户 2026-12-01 定本批不放开，见 §5.9 第 20 条）。 |
| **`C-05`** | **指令与不可信数据分层、防注入与防 XSS** | 模型永不自批入库、永不从输入读 `actor_id`（统一宿主签发 `CallPrincipal` + 唯一 `isDirectHuman()`）；HTML 渲染统一走服务端 `renderRichText` / `escapeHtml` 取代荒谬的标点/正文正则封杀。 |
| **`C-06`** | **命令执行 `shell: false`、防 PATH 劫持与注入环境净化** | 禁用 shell 拼接，硬拦 `LD_*`/`DYLD_*`/`NODE_OPTIONS`/`*_SECRET` 与 `.`/相对 `PATH`（停止误杀 `CLAUDE*`/`CODEX_*`/`PNPM_*`/`NODE_EXTRA_CA_CERTS`/`RUST_LOG` 等正常研发变量）；统一 `resolveLocalExecutable()` 与单一 MCP `stdio` 启动器集中收口。 |
| **`C-07`** | **桌面操控密码框/钥匙串/系统授权/真实 PID 自身窗硬隔离（`113-8` 重点补强）** | 拆除标题含 `"Molis Work"` 子串罢工、1.5s 罚站、10 分钟离开停机与 Terminal/IDE 永锁，升级为**按真实 OS PID 识别 Molis 自身确认窗 ＋ 密码管理器/钥匙串/支付银行/系统鉴权硬隔离 ＋ 一键急停即时中断**。 |
| **`C-08`** | **真正不可逆外部写副作用单链防静默重放** | 公开外发、支付、删远端数据、远端 `git push --force`/AI 代发 PR 必过副作用单链；以显式必填 `EffectClass` 取代正则猜不可逆；仅当确实存在回执丢失的外部**写**副作用才进对账（纯只读/确定性 pre-commit 失败绝不锁仓）。 |
| **`C-09`** | **取消 / 手动撤权 / 停用后零业务写入与迟到结果隔离** | `AbortSignal`、`beforeEffect()` 与用户手动撤权/停用触发的 `onRevoked` 同步失效事件即时阻断后续业务写盘；迟到流帧与旧句柄绝不改写已终结或被替换的 Run（放宽权限、升级、重启、卸载重装绝不中断或抹权）。 |
| **`C-10`** | **统一插件按本机授权分档的扩展进程隔离、`srcdoc` 前端隔离与分区库边界** | **彻底删除签名/Ed25519/发布者公钥/信任分级/吊销体系及官方特例**；所有插件（官方、创作台与外部）按本机文件与网络的有效授权分档，同一 Home 每档共用一个独立 `ExtensionHost`，最多四档（决定 88 A9）（密钥/DB/权限全留在 `local-host` 守 `C-02`）与统一按需懒加载 `srcdoc` iframe 前端隔离，独立分库 `<partition>/libraries/<plugin_uuid>.db` 互不越库，一律禁 npm lifecycle `scripts`、防 `../` 逃逸（`C-03`），且用户手动停用/撤权立即断权停写（`C-09`）。**同分区已启用插件之间及调用工具/场景/技能/平台服务默认放行（`via: "scope_default"`），彻底取消 `capabilities.consumes` 与微权限二次白名单（`artifacts.consumes` 与 `process_items.consumes` 保留用于成果/过程项类型消费声明与端口输入），仅对 Bucket C 安全底线设门。** |
| **`C-11`** | **权限求交只收窄不扩权地板与跨账号/跨空间隔离** | `Global ∩ Project ∩ Session` 与 `父 Run ∩ 子代理` 只禁止越权扩权、禁止跨账号与未授权跨空间（保留 `StorageSpace` 跨账号物理目录隔离、切号清缓存、Home CAS 分区防探测隔离与 `person-settings` 隐私隔离）；**普通项目空间默认互相隔离不跨空间，仅个人空间可在其「空间配置」中显式打开跨空间开关并勾选允许使用的同账号/本机空间**（统一经 `UnifiedPermissionService` 持久化与 `C-09` 即时撤权）；**子代理、后台任务、定时与工作流默认完整继承父级与当前分区已启用能力集（绝不静默清零父权、网络、技能或 MCP，也不强制二次白名单）**。 |
| **`C-12`** | **最小并发与防损坏护栏（~250L）** | 彻底删除 22 份休眠升级连续性引擎与 8 份插件升级文件，仅保留 ~250L 最小底线：① 单 Home `BEGIN EXCLUSIVE` 写入独占锁（`storage-owner.ts`）；② 简单幂等 `CREATE TABLE IF NOT EXISTS` 开库（含未来 `PRAGMA user_version > CURRENT` 拒写保护）；③ 云同步多端真并发冲突「覆盖/载入最新/另存副本」出口（删单机伪 CAS 锁与页签冻结）。 |

---

## 二、目录极简两层模型、默认长期授权、行为即授权与统一轻量权限服务层

### 2.1 本机目录极简两层模型（决定 70 / `D-10` 深化）

1. **第一层（OS 授权即默认可读）**：只要用户通过操作系统授予 Molis Work 访问某个本机目录，该行为本身即记为 `origin: "action_as_grant"`、`lifespan: "permanent"` 的长期授权——目录默认可直接读取与检索（仅受 `C-03` `~/.ssh`/真私钥/真实 `.env`/`../` 越界红线约束）；自动静默刷新过期 macOS security-scoped bookmark，默认可读项目 `AGENTS.md`（去除二次 `instructions_trusted` 与 Prologue 默认 `trusted: false`），支持给目录设默认绑定项目。
2. **第二层（项目内每目录独立「只读 / 可读写」两档开关）**：
   - 彻底废除「全项目只能有唯一 1 个输出目录、其余全是只读输入（`projects.directory_input_only`）」「每项目 4 个目录硬顶」「`SourceKind` 3 分类与 `bound_by` 魔术前缀（`D1-06`）」「目录 `device+inode` 变动静默撤权」与「跨子代理重复目录授权仪式」；
   - 目录授权按**规范路径 / 稳定 `dir_id`** 长期持久化（重克隆、Time Machine 恢复、目录替换同路径绝不静默删权）；
   - 项目内每个关联目录各自独立配置一个轻量开关：**「只读」**或**「可读写」**；支持只读挂他项目输出、原目录存在时直接改指向、在只读目录打开只读终端、软链接界面明确展示真实路径（`realpath`）；
   - **同一个目录可以被多个项目同时关联（2026-11-29 用户裁决）**：包括多个项目把输出指向同一个目录、一个项目关联另一个项目的输出目录；各项目各自独立设「只读 / 可读写」，平台不做「一个目录只属于一个项目」的限制（拆除 `modules/projects/src/workspace.ts` 的「这是另一个项目的默认输出目录，不能关联到这个项目」拒绝与同类 `directory_duplicate` 分支），真并发写入仍由 `C-12` 兜底；
   - 同步彻底删除 `apps/workbench/src/browser/project-directory-chooser.ts`、`apps/workbench/src/terminal/client-guard.ts`（含伴生死样式 `apps/workbench/src/styles/settings-task-grants.ts`）与伪安全不变量 `S-directory-output-only`。

### 2.2 统一轻量权限服务层总体架构、`22 → 1` 收口与脆弱失权清零

```mermaid
flowchart TD
  Callers["全部执行入口 & 11 个跨时间业务模块\nUI 直操作 / 助理 / Coding / 子代理 / Git / 终端 / MCP / 插件 / 定时 / 工作流 / 浏览器 / Computer Use"]
  UPS["UnifiedPermissionService\n唯一裁决入口 · 稳定键 (scope, subjectKey, capability) 持久单表 + 内存事件失效缓存"]
  L0["Layer 0 · Bucket C 硬安全地板 (C-01..C-12)\n永不可配 / 永不可绕过 -> 命中直接 deny"]
  L1["Layer 1 · 本机目录极简两层模型\nOS 授权默认永久可读 + 项目级每目录 只读 / 可读写"]
  L2["Layer 2 · 持久长期授权、行为即授权与域内默认放行\n显式 deny -> 持久 allow (permanent · 卸载重装/重启/切分支保留) -> 域内跨能力默认放行 (scope_default) -> 仅 C-08 外部/破坏写弹窗"]
  PRO["Prologue 唯一薄适配器\n4 级 effect-policy Port (零 TTL · 持久化规则 · 支持域内默认放行) + 单一 memory.authorize(req)"]
  OUT1["allow (直接放行 · 零弹窗)"]
  OUT2["prompt (主按钮: 允许[长期有效] · 次按钮: 仅允许本次)"]
  OUT3["deny (明确 floorId · 零静默失败)"]
  UI["设置 › 权限与放行 (唯一管理页)\n热生效 · 放宽不杀在途 · 手动撤权即时停写 (C-09)"]

  Callers --> UPS
  UPS --> L0
  L0 -- "通过地板" --> L1
  L0 -- "触发安全红线" --> OUT3
  L1 --> L2
  L2 --> OUT1
  L2 --> OUT2
  L2 --> OUT3
  UPS <--> PRO
  UI <--> UPS
```

> **`109-2` / `109-3` 合入后的最新路径说明（严格对齐 `D-54`）**：`109-2` 已/将把 `apps/local-host/src/workspace-git*.ts` 迁入 `plugins/native/git/` 并消除硬编码 `prologue-git.ts`；`109-3` 已/将删除 `home-package-admission.ts`、`scripts/gates/dual-instance.mjs`、`S-48`/`S-74` 与 `project_reach`/`projects:reach`。以下收口与清理均基于 `109` 合入后的树状路径执行。

| 收口层级 | 被彻底取代/吸收的原全栈 22 套碎片体系 | 新策略规则与同步删除的死模块 |
| --- | --- | --- |
| **Layer 0：硬安全地板** | ① Desktop 5 份路径锁 Capability + 双跑 HMAC；② `computer-policy`/`app-tiers`/1.5s 罚站/10m 离开停机；③ `plugin-page-authority`/`home-page-authority` 30m 403 + 8h 断流 | Capability 合并为 1 份 `default.json` 放开多受管窗；Computer Use 只守 `C-07`；删 30m/8h TTL 仅守 `C-01`。 |
| **Layer 1：目录两层模型** | ④ 项目目录分裂模型（唯一输出/只读输入/`tool_brought`/inode/4 槽/`SourceKind`）；⑤ 工作终端仅限本人与 `readOnlyGuard` | OS 授权默认永久可读 + 项目内每目录「只读 / 可读写」开关；按规范路径稳定持久，删除 `inode` 自动撤权；整删 `project-directory-chooser.ts`、`terminal/client-guard.ts` 与 `S-directory-output-only`。 |
| **Layer 2A：项目信任、主体与 Git/命令** | ⑥ Runtime 静态 `untrusted`/`ask` 表；⑦ Agent 工作委托账本 9 文件；⑧ 审阅队列、`ReviewPermissionRules` 内存规则与精确 `argv` 记住键；⑨ 项目审批单向棘轮、10m 草稿与双审查信封（`D4-03`）；⑩ 本地 Git 与检查点独立审批（10m TTL、`worktree_status_sha`） | **唯一 `CallPrincipal` + `isDirectHuman()`（`D4-01`）与单一必填 `EffectClass`（`D4-02`）**；项目两档信任（谨慎 vs 高效工作区，允许默认长期有效）；**人类 UI 点本地可逆 Git/文件/终端/回退行为即授权直行**；AI 远端/破坏操作彻底取消 10m/24h TTL（主按钮长期有效、次按钮仅本次）；整删 `delegations*.ts`、`prologue-work-delegation.ts`、`prologue-exact-permission.ts`、`review-permission-rules.ts`、`review-deadlines.ts`、`prologue-git-recovery.ts`、`project-review-commands.ts` 与 5 份死权限/委托合同。 |
| **Layer 2B：助理/任务/内部网关** | ⑪ 助理 `undo` 强绑确认；⑫ 助理工作权限 4 文件（默认 `lifetime="work"`）与 `#changes` 围栏；⑬ 多账号终身单选锁；⑭ 6 重 `WeakSet` 入口门；⑮ 授权管理 6 主人拼盘；⑯ 后台任务 `task-grants`；⑰ 自动化采纳与首页 `WeakMap` 门；另含 6 条平行 `/api/internal/*` 网关（`D3-04`） | 助理/子代理/定时任务统一进 `UnifiedPermissionService`；创建定时任务/工作流即自动授项目内最小读权（删文件 vs 业务互斥与默认清零只读权）；纯只读子代理免批继承父权；6 条内部回环网关合一为 `/api/internal/action-service`；单条原子 `PATCH` 消全局冲突哈希；整删 `plugin-consent-settings-entry.ts`、`task-grant-*.ts`、`assistant-work-permission-http.ts`、`automation-adoption-authority.ts`、`mcp-background-authority.ts`。 |
| **Layer 2C：插件/MCP/浏览器/记忆/会话** | ⑱ MCP 精确权限数（减权反吊销！）/可选字段/`version` 吊销 + 后台 3 遍扫盘；⑲ 插件安装/同意账本/`plugin-installation-cleanup.ts` 9 处卸载清权 + `installation_generation` 随机主键；⑳ 浏览器 `sites.json` fail-closed、漏 `scroll`/`drag`/`hover`、`#hash` 作废、桌面应用限 `app-this-round`；㉑ 记忆 7 下拉矩阵与 251L `prologue-memory-authority.ts`；㉒ 外部会话双闸门与全量覆写撤权 | **插件授权以稳定 `plugin:<plugin_uuid>` 持久化，卸载（含清数据卸载）、停用与重装绝不清理**；删除全部签名与同意账本；MCP 按 `(scope, server_id, tool_name)` 持久记住，可选参数/减权不吊销，按服务信任 `readOnlyHint`；浏览器站点允许含 `scroll`/`drag`/`hover` 且忽略 `#hash`；桌面应用批准默认永久有效（仍守 `C-07`）；外部会话单开关；记忆去 7 下拉矩阵，**严守 `D-13` B**。 |
| **Prologue 12 门 → 1 持久 Port** | Prologue 内部 12 处碎片权限门 + `RememberedRules.learned[]` 纯内存重启清零 + `releaseRun` 销毁规则 + `DEFAULT_APPROVAL_TTL_MS = 10m` 判拒 + `rules.ts` 提权排在 `standing-approval` 前 + Node/Tauri `roots`/`network`/`sandbox` 纯内存重置 + `PluginInstaller` 卸载调 `revokeEverywhere` | Prologue 收口为 **4 级持久化 `effect-policy` 评估 Port**（硬地板 → 显式拒绝 → 持久化已批/记住允许［覆盖姿态与提权］ → 轻量姿态默认）、审批默认永不过期（`Infinity`）、取消 `releaseRun` 毁长期规则、Node/Tauri 稳定 `rootId` 重启无感恢复、`PluginInstaller.disable/uninstall` 仅撤运行时注册绝不清权限账本；Molis Work 用 **1 个薄适配器**接入 `UnifiedPermissionService`。 |

**必须连根清零的 4 类系统性失权缺陷（双仓全清账）**：
1. **10 处卸载/重装自动清权**（9 处 Work 独立存储：`install-rules.ts` 丢弃 `uninstalled` grants、`installed-plugin-lifecycle.ts` 删 `APPROVED_KEY`、`plugin-installation-cleanup.ts` + `consent-ledger.ts` + `plugin-directory-service.ts` + `material-original-files.ts` + `connector-plugin-requests.ts` + `skill-settings.ts` + `task-grants.ts`；1 处 Prologue `plugin/core/install.ts` `revokeEverywhere`）。
2. **15 处人工 TTL / 自动过期计时器**（10 处 Work：`prologue-git.ts` 10m、`review-deadlines.ts` 主动过期、`prologue-approvals.ts` 墙钟拒答、`delegations.ts` `expires_at`、`computer-act.ts` 10s、`computer-desk.ts` 10m、`plugin-page-authority.ts` 30m、`home-page-authority.ts` 30m、`plugin-install-service.ts` 15m、`prompt-overrides.ts` 30m；5 处 Prologue：`DEFAULT_APPROVAL_TTL_MS` 10m 判拒、`askUser` 10m、`leavePlan` 10m、`ui-control` 10s、`closeDispatch` 60s 拒收口）。
3. **14 处环境 / 哈希 / Inode / 版本自动作废**（10 处 Work：`plugin-directory-service.ts` `dev+ino`、`holdCommandWorkspace` `dev+ino+birthtimeNs`、`prologue-mcp.ts` `configuration_version`/`shapeFingerprint`、`mcp-action-grants.ts` `version`/`permissions.length`/`generation`、`workspace-git*` `HEAD`/分支/索引变化、`prologue-exact-permission.ts` 精确参数全等、`prologue-surfaces.ts` `#hash`/标题微动、`assistant-action-policies.ts` `#changes` 围栏、`plugin-project-reach-consent.ts` 扩展能力拒旧、`connector-authorization-commit.ts` `commit_held`；4 处 Prologue：`modes.ts` `planFingerprint`、`chain.ts` 重启取消已批 Effect、`node-checkpoints.ts` `inode`、`rules.ts` `narrowestMatch` 精确参数锁）。
4. **9 处纯内存授权与 7 处 `once`-默认 UI/API 合同**（`ReviewPermissionRules`、`allowedThisRound`、`RememberedRules.learned[]`/`boundToRun`、`AgentRunGrants`、Node/Tauri `roots`/`network`/`sandbox`；以及审卡主按钮默认 `approve-once`、HTTP `remember` 不支持 `"permanent"`、助理默认 `lifetime="work"`、`rules.ts` 阻塞 `standing-approval`）。

### 2.3 默认长期授权、10 类行为即授权（Action-as-Grant）与 11 个跨时间业务模块薄三口收口

1. **默认长期授权（Permanent-by-Default）与 5 组人话策略**：
   - 唯一管理页（「设置 › 权限与放行」）展示 5 组清晰策略：① 本机目录两层信任；② 项目 AI 信任档位；③ 外部能力放行（MCP / 外部会话 / 浏览器 / Computer Use）；④ 定时任务与子代理授权；⑤ 审批卡统一双按钮——**主按钮「允许（长期有效）」**（写持久 `lifespan: "permanent"`）、**次按钮「仅允许本次」**（`lifespan: "once"`，不写持久表）。
2. **10 类行为即授权（`origin: "action_as_grant"`，消除 18 处多余弹窗）**：
   只要用户本人通过 OS 原生选择器或 Molis Work 可信本机 UI 做出明确意图的自然操作，直接落账 `lifespan: "permanent", origin: "action_as_grant"`，零二次确认：
   - ① OS 对话框选本机文件夹 → 永久可读（含 `AGENTS.md`）；② 项目内开「高效工作区模式」或在审卡点一次「允许」→ 永久工作区读写与安全命令；③ 点击安装/启用插件（同 `plugin_uuid` 卸载重装自动继承）→ 永久生效基础与已批能力；④ 本人在 UI 点本地可逆 Git / 文件 / 终端 / 回退 → 零审批直行；⑤ 亲手加 MCP 服务 / 完成 OAuth 或填 Token → 立即永久激活（无 `commit_held`）并按服务信任 `readOnlyHint`；⑥ 侧栏浏览器本人浏览/下载零阻断，对 AI 点允许站点永久记住常规交互（含 `scroll`/`drag`/`hover`）；⑦ 允许 AI 操控某桌面应用默认永久（守 `C-07`）；⑧ 开「设置 › 外部 AI 会话」单开关永久授权；⑨ 亲手新建定时任务/工作流自动授项目内最小读权；⑩ 明说「记住 XXX」或点击保存 12 类自有资产一步直存秒生效＋撤销 Toast。
3. **11 个跨时间业务模块最小侵入薄三口收口**：
   `task-grants`、`schedule`、`delegations`、`mcp-background-authority`、`workflows`、`coding`、`mainline`、`sync-replication`、`plugin/home-page-authority`、`assistant`、Prologue `LocalQueue`/`waits`/`parked` 全部**删除私有权限表、私有 TTL、私有快照指纹与卸载清权钩子**，只经 `UnifiedPermissionService` 三口接入：
   - 创建/配置时：隐含授权调一行 `recordGrant({ scope, subjectKey, capability, lifespan: "permanent", origin: "action_as_grant" })`；
   - 执行前：调一次 `check(req)`（纯内存事件失效缓存，零扫盘、不比对 `installation_generation`/`inode`/`version`/`TTL`）；
   - 长耗时动作写盘前：挂薄 `AbortSignal` 订阅 `onRevoked`——**仅用户手动撤销触发 abort 阻断后续写入（`C-09`）**，放宽权限、重启、卸载重装零中断。

4. **跨空间使用场景极简化（普通项目默认不跨空间 · 个人空间为唯一特例）**：
   - **普通项目空间默认隔离**：项目空间之间默认互不跨空间访问，不再建设复杂的多对多「项目 A ↔ 项目 B」细粒度跨项目授权矩阵（用户本人亲手发起的跨项目手动推送 [`111`]、手动对象搬运与 `⌘K` 本人「全部工作区」直达仍属显式本人操作，保持顺滑直通）；
   - **个人空间（`personal`）是唯一特殊空间**：默认同样不跨进其他项目空间（默认盲）；登录仍为必需（2026-11-29 用户裁决，原「免登录本机直用」读法撤回）；
   - **个人空间「空间配置」直观显式开关（勾选即长期、双向生效）**：直接在个人空间的「空间配置」页下提供一目了然的「允许跨空间使用」总开关 ＋ 允许使用的具体空间多选清单（含可选全选/自动涵盖新建个人项目）。勾选某空间后长期有效、不再按次询问，且两个方向都放开：① 个人空间（含个人助理、个人总览与个人工作流）可读该空间的摘要与正文并联动；② 在该空间内可使用个人空间的技能、角色、记忆与已连服务。取消勾选即时收回两个方向；
   - **收口入统一权限服务并废除逐字段矩阵**：该开关与所选空间清单统一经 `UnifiedPermissionService` 持久化（`scope: "partition:personal"`，`lifespan: "permanent"`，关闭开关或取消勾选即时触发 `onRevoked` 阻断在途读取守 `C-09`，切换绝不抹空历史对话根治 `AST-29`），彻底废除原先深藏于「设置 › 助理」里的逐项目 × 逐字段 `assistant.overview_grants` 复杂配置矩阵。
   - **本人亲手建立的跨项目显式引用不算「跨空间」，不做严格限制（2026-11-29 用户裁决）**：`D-11` ③ 跨项目引用定版成果、`D-10` 关联另一个项目的目录（含多个项目共用同一个输出目录），都是本人对某一个对象或目录做的显式动作，按行为即授权直接生效、不要求先在「空间配置」勾选；它只开那一个对象/目录、不开放整个空间，在「权限与放行」页可见可撤。

### 2.4 `UnifiedPermissionService` 公开 API 合同（对齐 `113-3` 与 Prologue `113-7`）

```ts
// 落点：horizontal/permissions 升级为唯一轻量权限服务层（单表持久 + 内存事件失效缓存）

/** 稳定逻辑作用域：绝不绑定临时会话/轮次 UUID */
export type PermissionScope =
  | { readonly kind: "home" }
  | { readonly kind: "partition"; readonly partitionId: string };

/**
 * 稳定主体标识：
 * - 插件一律使用唯一稳定 pluginUuid（重装同 UUID 自动沿用全部永久授权；绝不用 install_id / installation_generation / publisher_signature / version）
 * - 目录一律用规范化路径或稳定 dir_id（绝不用 device / inode）
 * - MCP 用稳定 serverId；浏览器用 origin；桌面应用用 bundleId
 * - 人类直操作仅来自可信本机 HTTP 会话（C-05，永不读用户输入）
 */
export type PermissionSubject =
  | { readonly kind: "human" } // 身份只来自宿主签发的调用上下文（C-05），不带会话 ID；团队成员主体随 SRV 批加入
  | { readonly kind: "plugin"; readonly pluginUuid: string }
  | { readonly kind: "assistant" }
  // 子代理不是独立主体：按发起它的那一方（父级主体）检查（合同小 PR，113 波 1）
  | { readonly kind: "scheduled_task"; readonly taskId: string } // 平台调度器的定时任务；插件（含 Coding）发起的 AI 工作按 plugin 主体，平台合同不点名任何插件；id 必填，没有所有任务共用的键
  | { readonly kind: "workflow"; readonly workflowId: string }
  | { readonly kind: "mcp"; readonly serverId: string } // Molis 调用的外部 MCP 服务；serverId 由宿主生成，只含字母、数字、_ 与 -，不含冒号
  | { readonly kind: "mcp_client"; readonly clientId: string } // 从外部接进来调 Molis 的客户端（BLIND-14 同域默认放行针对它）
  | { readonly kind: "browser"; readonly origin: string }
  | { readonly kind: "desktop_app"; readonly bundleId: string } // browser / desktop_app 记的是被操作的站点或应用，不是发起的 AI
  | { readonly kind: "system" }; // 运行时自身，不持有任何授权，退到它只会落到「问」（C-11）

export type EffectClass = "read" | "local_write" | "exec" | "external_send" | "destructive";

/** 二元极简寿命：彻底废除 "session" / "project" / "work" / 24h TTL */
export type GrantLifespan = "permanent" | "once";

/** 授权来源：区分自然行为即授权 vs 审批卡片显式授权（效力等同，均默认永久） */
export type GrantOrigin = "action_as_grant" | "explicit_grant";

/** 唯一持久主键：(scope_key, subject_key, capability) — 无 expires_at / installation_generation / manifest_digest / inode / permissions.length */
export interface PermissionGrantRecord {
  readonly grantId: string;
  readonly scope: PermissionScope;
  readonly subjectKey: string; // 如 "plugin:<uuid>" | "assistant" | "mcp:github" | "browser:https://..." | "desktop_app:com.apple.Notes"
  readonly capability: string; // 如 "dir:read:<dir_id>" | "dir:write:<dir_id>" | "trust:workspace-auto" | "tool:git_push" | "operate:surface"（全表见合同设计稿第 2.3 节）
  readonly effect: "allow" | "deny";
  readonly origin: GrantOrigin;
  readonly createdAt: string;
}

export interface PermissionCheckRequest {
  readonly scope: PermissionScope;
  readonly subject: PermissionSubject;
  readonly capability: string;
  readonly resourcePath?: string; // 供 Layer 0 (C-03) 与 Layer 1 目录两层模型判定
  readonly effect: EffectClass;
  readonly caller: PermissionCaller; // 宿主签发的调用方（C-05）；「本人直接操作」只按 isDirectHuman(caller) 判
  readonly once_grant_id?: string; // 「仅允许本次」返回的授权 id，只放行 caller.call_id 这一次
  readonly metadata?: {
    readonly commandPrefix?: string;
    readonly targetOrigin?: string;
  };
}

export type PermissionDecision =
  | {
      readonly verdict: "allow";
      readonly grantId?: string;
      readonly via: "action_as_grant" | "persistent_grant" | "once" | "scope_default" | "tier_default";
    }
  | {
      readonly verdict: "prompt";
      readonly promptKey: string; // 一件一张卡、逐件按，没有「全部允许」（用户 2026-11-29）
      /** 主按钮默认 "permanent"（允许，长期有效），次按钮为 "once"（仅允许本次） */
      readonly defaultLifespan: "permanent";
      readonly allowedLifespans: readonly ["permanent", "once"];
    }
  | {
      readonly verdict: "deny";
      readonly floorId: `C-${string}` | "explicit_deny" | "cross_space_not_allowed" | "directory_read_only";
      readonly reasonKey: string;
    };

// 现行合同以 packages/contracts/src/platform/permissions.ts 为准（113-3A 落地）：那里另有作用域键、主体键、撤权事件、授权来源、
// 「权限与放行」页的 listGrants、给 Prologue 原样存取的 coverage，以及调用主体 CallPrincipal 与能力名写法。
export interface UnifiedPermissionService {
  /**
   * 唯一评估入口（内存事件失效缓存，零同步扫盘）。本顺序是全仓唯一权威求值顺序（§2.2 图里的分层只是归类，不另成一套）：
   * 0. 硬安全地板（C-02..C-07、C-11 跨账号/未勾选的跨空间）-> DENY
   * 1. 用户显式撤权 / 显式 deny / 插件停用（C-09），以及目录被设为「只读」时对该目录的 local_write -> DENY（只拦写，只读终端与只读命令照常可用）
   *    之后，本人直接操作（isDirectHuman(req.caller)：宿主签发的 human、没有 delegated_by、没有 scene_binding）-> ALLOW，未经本人确认的 C-08 效应除外
   * 2. 持久长期授权与行为即授权 (scope, subjectKey, capability) -> ALLOW (persistent_grant | action_as_grant)
   * 3. 同域能力互调默认放行（via: "scope_default"）：调用方与目标插件/工具/场景/技能/连接器/已连 MCP 同属同一已启用作用域时，read / local_write -> ALLOW
   * 4. 目录内的命令执行按项目信任档给默认（via: "tier_default"）：高效工作区 -> ALLOW；谨慎 -> PROMPT。
   *    目录内的文件写不看信任档：目录有本人写下的「可读写」（dir:write:<dir_id>）就 ALLOW，没有就按只读拒（§5.9 第 38 条）
   * 5. C-08 真实不可逆外部/破坏写（external_send / destructive）且无第 2 步授权 -> PROMPT（主按钮长期有效）
   * Skill / Character / 记忆 / 判断规则「谁能修改」：capability 形如 "asset:edit:skill:<id>" / "asset:edit:character:<id>" / "asset:edit:memory:<id>" /
   *   "asset:edit:judgment-rule:<id>"，默认仅 human 为 ALLOW；
   * 其他主体没有授权记录时直接 DENY（只读、不弹窗），模型的修改建议走本人一步采纳。
   */
  check(req: PermissionCheckRequest): PermissionDecision;
  /*
   * 所有写方法第一个参数都是宿主签发的调用方（C-05）：本人决定只经受保护入口到达，身份只从调用上下文来、不从输入读；
   * isDirectHuman(caller) 为假时，在落库或撤销之前以 actions.forbidden 拒（details.floor 为 C-05）。
   */
  /** 写入授权：lifespan 缺省默认 "permanent" 持久化落库（卸载重装/重启/升级绝不清理）；"once" 必带 call_id、只放行那一次调用（类型上缺了编译不过） */
  recordGrant(caller: PermissionCaller, input: PermissionGrantInput): Promise<{ readonly grantId: string; readonly lifespan: GrantLifespan }>;
  /** 本人的自然操作即授权 */
  recordActionGrant(caller: PermissionCaller, input: PermissionActionGrantInput): Promise<{ readonly grantId: string }>;
  /** 供声明 supersedes 的新插件按用户显式选择一键复制旧 UUID 持久授权 */
  copyGrantsFrom?(caller: PermissionCaller, fromPluginUuid: string, toPluginUuid: string): Promise<number>;
  setDirectoryAccess(caller: PermissionCaller, partitionId: string, dirId: string, mode: "read-only" | "read-write"): Promise<void>;
  setProjectTrustTier(caller: PermissionCaller, partitionId: string, tier: "cautious" | "workspace-auto"): Promise<void>;
  patchToggle(caller: PermissionCaller, input: { readonly scope: PermissionScope; readonly subjectKey: string; readonly capability: string; readonly enabled: boolean }): Promise<void>;
  /** 仅用户显式手动撤销可移除持久授权：触发同步失效事件 -> 即时中止在途写盘 (C-09) */
  revoke(caller: PermissionCaller, grantId: string): Promise<void>;
  /** 跨时间/长耗时业务动作的唯一防线订阅：仅在手动 revoke 时触发 abort，零私有权限表与快照 */
  onRevoked(listener: (ev: { readonly scopeKey: string; readonly subjectKey: string; readonly capability: string; readonly grantId: string }) => void): () => void;
  /** 在途工作的撤权信号：第一条匹配的撤权即 abort（C-09），done 结束后不再监听 */
  revocationSignal(filter: PermissionRevocationFilter, done?: AbortSignal): AbortSignal;
}
```

**核心工程不变量**：⓪ 授权事实只存 `UnifiedPermissionService` 一处——Prologue 侧 4 级 Port 只做求值适配、不自持久化规则，嵌入 Work 时一律向本服务读写，杜绝两本账；① 人类可信 HTTP 会话直操作免二次审批/免填理由；② 放宽权限、升级、重启、卸载重装绝不中断或抹权，仅用户手动撤销即时触发 `onRevoked` 阻断后续写（`C-09`）；③ 所有开关按 `(scope, subjectKey, capability)` 原子写入，消灭全局 SHA-256 冲突锁与漏传撤权；④ `Global ∩ Project ∩ Session` 与父子代理严格守住不越权扩权、不跨分区/跨账号地板（`C-11`），并在同域内默认完整继承父权；⑤ **作用域内跨能力默认有权（`via: "scope_default"`）**——严禁在 `UnifiedPermissionService` 外新建任何平行 `*-authority.ts` / `*-policy.ts` / `*-grants.ts`，并系统性清零双仓 **78 项**多余跨能力拦截（Work **`XC-W01` ～ `XC-W50`** + Prologue **`XC-P01` ～ `XC-P28`**）：

| 调用方（同域已启用） | 目标能力（同域已启用） | `read` / `local_write` | `external_send` / `destructive` (`C-08`) | 清零的典型多余拦截（`XC-W01..W50` / `XC-P01..P28`） |
| :--- | :--- | :---: | :---: | :--- |
| **插件 A** | **同分区插件 B**（动作/产物/场景/连线/连接器/目录） | **ALLOW** (`scope_default`) | **PROMPT**（默认永久/仅本次） | 清 4 层插件互调门（`consumes`、`plugin: false`、`plugin_action_grants`、`capabilities:call`）、25+ `HOST_SERVICE_PERMISSIONS` 微权、`plugin-default-bindings` 双签解绑、`scenes:use` 与自用围栏（`XC-W01..08`/`15`/`19`/`39`/`46`/`47`） |
| **插件 A** | **平台服务**（模型/材料/定时/后台/Agent/通知/目录） | **ALLOW** (`scope_default`)。模型、Agent、生图、原始材料须在 Manifest 声明，免额外安装同意（§5.9 Q1） | **PROMPT**（`C-08`） | 清 `agent:run`/`actions:delegate`/`directory:read`/`skills:read`/`kit:read` 微权墙、`mayUseInstallationSlot` 按调用来源拒调与 `hostRuleKeyOwners` 内置独占（`XC-W05..13`/`37`/`38`/`44`） |
| **Coding / 项目 Agent / 插件 Agent** | **已启用插件 / 技能 / 知识 / 已连 MCP** | **ALLOW** (`scope_default`) | **PROMPT**（`C-08`） | 清 `agent:prologue` 默认 DENY（`mcp-action-grants`）、`run-start` 仅 `workspace-write` 放行 MCP、`stdio`/`sse` 封杀与 5 处 `capabilities: systemTools` 截断（`XC-W20`/`21`/`35`/`36`/`XC-P12`/`P18`/`P20`） |
| **子代理 / Fork / 工作流 / 定时任务** | **父级已授权工具、插件、技能、MCP、记忆召回、UI 目标** | **ALLOW**（默认完整继承 `⊆ parent`） | **PROMPT**（未批时按 `C-08`） | 清 `watchChild` 将 `skills`/`mcp_tools` 清零为 `[]`、子代理 `childEnvelope` 丢弃 `catalogTools`/`appTools` 与 `network.web`、`subagent-continuation` 拒 `trusted: true`、父 `UiTarget` 拒子代理、`memory/access.ts:498` 拒子读父记忆（`XC-W22..29`/`XC-P01..10`/`P21`） |
| **技能 / 能力包 / 蓝图 / `run-script`** | **同域任一活跃工具 / 插件 / 场景** | **ALLOW**（仅在叶节点真效应单次评估） | **PROMPT**（透传 `onAwaiting`） | 清 `run-script`/`invoke-skill` 双门与漏传 `onAwaiting` 崩毁、Prologue `freezeRules` 禁通配放行硬拒、Tauri `tauri.ts:525` `beforeDispatch` 首轮崩溃（`XC-W40..45`/`XC-P11`/`P13..18`/`P26`） |
| **个人空间（含个人助理）↔ 被勾选的空间** | **双向**：个人空间读该空间；该空间内用个人空间的技能/角色/记忆/已连服务 | 未勾选不可见；勾选后摘要与正文 **ALLOW**（长期、不再按次问） | **PROMPT**（`C-08`） | 默认盲不变；勾选即长期授权（`D-13` 2026-11-29 修订），同时拆除 `undo` 强绑确认、并行 `#changes` 围栏与精确 `argv` 记忆键（`XC-W31`/`32`） |

---

## 三、插件彻底大一统、唯一 UUID 身份、去版本/Schema 校验与可选迁移工具

### 3.1 插件彻底大一统终态（1 套逻辑、0 特殊分叉、仅展示层可选 `official` 标签）

| 维度 | 淘汰的分裂现状 | 统一终态（全仓插件 100% 一致） |
| :--- | :--- | :--- |
| **签名与信任分级** | 3 档 `PluginTrustLevel` (`host`/`pinned`/`unsigned`)、Ed25519 公钥固定与吊销、`bundled/*.draft.json` 本机自签自验、官方 20 份假签名、技能导入强制自签 | **100% 彻底删除！** 签名属于未来插件市场独立服务，运行期/安装期零签名逻辑（删 **16 整文件 1,422L** + **47 文件外科剥离 ~4.5–6K L** + DROP `plugin_publishers` / `plugin_runtime_release_artifacts` + 删 3 处列 + 10 错误码 + 5 动作 + 4 CLI 子命令 + 99 三语词条 + 11 份纯签名 `S-*.md` + 24 份专测 5,507L）。仅展示层允许可选 `official?: true` 徽章，运行时 **0 处**按 `official` 写 `if` 分支。 |
| **数据库落点（撤销原 `D-65` 并表）** | 12 插件 `databases.partition` + 6 遗留插件 `databases.project`（54 表留在 `molis-work.db`）+ 第三方 `databases.home` + 双宿主 | **全员统一独立分库 `<partition>/libraries/<plugin_uuid>.db` + `WAL + NORMAL` + 懒打开连接池**（空闲自动关闭，0 空闲句柄）。将剩余 6 个老内置插件（`goals`/`feed`/`coding`/`schedule`/`risk`/`inbox`，`109-1` 已清 `project_id` 且 0 跨包直查 SQL）迁出 `molis-work.db`，彻底删除 `databases.project`、`databases.home`、`plugin_project_databases`、`ProjectPluginPlatform` 与 `HomePluginHost`（`shelf` 回归纯平台服务），全仓仅留**唯一 `PartitionPluginHost`**，`110-2`/`111-1` 全插件走完全相同的 1 条发现与跨库原子推送链。 |
| **执行进程模型（A1，废原 `D-67` 特例）** | 4 套宿主 + 1 套静态 `IntegrationRegistry`（内置主进程直跑 vs 已装 macOS-only `packages/plugin-sandbox` Seatbelt 逐插件子进程） | **统一单扩展进程（VS Code `ExtensionHost` 模式）**：所有插件统一实现同一 `PluginDefinition` + 异步 `PluginHostServices` RPC 接口，全部运行于同 **1 个**独立 `ExtensionHost` 扩展进程（密钥/DB/权限留在 `local-host` 守 `C-02`、固定 ~50MB 内存开销不随插件数膨胀、全平台一致、崩溃不拖垮主宿主）；彻底删除 `packages/plugin-sandbox`（2,540L）与 `installed-*.ts` 重复宿主（4,232L）。 |
| **UI 渲染模型（A2，废原 `D-66` 双轨）** | 19 插件 `srcdoc` iframe + `goals` 同源 DOM (`pageClient`) + 已装包阉割版声明式 JSON-in-iframe 三轨分裂 | **全员统一按需懒加载 `srcdoc` iframe**：将最后 1 个 `goals` 迁入 `clientFactory`，全部插件 100% 统一走 `srcdoc` iframe 隔离；支持**无限分屏按需挂载**——屏幕上当前可见 N 个分屏格就只挂载这 N 个插件，后台隐藏标签绝不预建；拆 30m 403 / 500ms 吞点 / 404 KiB `pty-client.js` 盲注；创作台与外部插件共享同一完整 `clientFactory` 前端渲染能力。 |
| **分类、动作与权限** | 6 种来源分类 × 4 种 `PluginKind`、`generated.<hash8>.<op>` 歧视前缀、`hostBuildGrants` 全开 vs `defaultGrants` 全关、`plugins/content` vs `packages/system-skills` 双构建 | 消除 `"native"` vs `"app"` 分裂；合并 `plugins/content` 与 `packages/system-skills` 为统一内容技能包；消除 `generated.<hash8>` 前缀与权限开关双标；官方集成归并统一声明式驱动；所有插件走同一注册/启停/卸载/数据导出/被动同步流与 `UnifiedPermissionService`。 |
| **跨插件与跨能力默认互通** | 4 层跨插件互调门（`consumes`、`plugin: false`、`plugin_action_grants`、`capabilities:call`）、25+ `HOST_SERVICE_PERMISSIONS` 微权、`default_source` 双签解绑、`scenes`/`schedule`/`mainline`/`kits`/`connectors`/`directory` 自用围栏 | **同分区已启用插件之间、以及插件/Agent/子代理调用同域已启用插件、工具、场景、技能、连接器与平台服务默认放行（`via: "scope_default"`）**，彻底拆除全部 4 层跨插件门、25+ 微权与自用围栏（`XC-W01..W50`），仅对 Bucket C `C-02..C-09`/`C-11` 设门。 |

### 3.2 插件唯一 UUID 身份与同名插件/动作全候选交 AI 判断

1. **6 套身份坍缩为唯一 `plugin_uuid`**：
   - 彻底删除 `PLUGIN_ID` 反向域名正则、`version`、`install_id`（含签名的 SHA-256 哈希）、`installation_generation`（每次重装随机 UUID）、`manifest_digest` 锁与 3 路 `resolveActionProviderId`。
   - 全链路唯一规范身份为 **`plugin_uuid`**（官方内置插件各持固定 UUID，新建/打包/创作台发布插件自动铸造 UUIDv4）：`provider_id = plugin_uuid`、独立库 = `<partition>/libraries/<plugin_uuid>.db`、权限主体键 = `plugin:<plugin_uuid>`、路由 = `/api/plugins/<plugin_uuid>/...`；平台内部服务保留 `system.*` 前缀（永不与 UUID 冲突）。
   - `name` 纯面向人展示，**明确允许同名插件共存**（同时安装、挂载、注册动作与独立建库，零冲突）。
2. **同名插件与同名动作一并返回 AI 判断（清零全部单匹配硬失败）**：
   - **Kernel `CapabilityRegistry`**（`packages/kernel/src/index.ts`）：主键从 `[capability_id, version, project_id]` 改为 **`[provider_id, capability_id, project_id]`**（含 `plugin_uuid`、删 `version`），彻底杜绝两插件同名动作抛 `kernel.capability_duplicate`；提供 `descriptorsByCapability(capability_id, projectId)` 返回全部匹配提供方。
   - **消除全部硬报错与截断**：删除 `actionViewFor` 抛 `actions.provider_ambiguous`、`findSubjectReader` 抛 `actions.subject_ambiguous` 与全仓 **14 处 `found !== "one"`** 阻断/静默丢弃（`ActionSubject` 携带 `plugin_uuid`，缺省时返回全部候选或按对象 ID 并行查主人）；移除 `contextual-choice`、`plugin-connection-slots-http`（409）、`agent-catalog`、`blueprints/preview`、`workflows/content-client`、`install-rules` 中按裸名拒重的拦截（产物类型/设置键/工作流站按 `plugin_uuid` 隔离）。
   - **AI 发现与调用协议（`prologue-action-gateway.ts`）**：`find-capabilities` 取消扁平 `FIND_LIMIT = 8` 截断隐藏同名兄弟插件的缺陷——所有匹配插件（尤其是同名插件）必须完整返回 `{ plugin_uuid, name, official, summary, capabilities }` 交 AI 结合上下文自然选择；若 AI 调用 `read-capability`/`change-capability` 未传 `plugin_uuid` 且命中多插件，直接返回结构化候选列表供 AI 下一轮精确带 `plugin_uuid` 调用；UI 场景（`AST-21`/`PA-05`）展示带官方徽章与简介的轻量选单；MCP 工具名去 `__v1`，同名以 `__<uuid8>` 区分并在描述中标明来源。

3. **身份来源与冒用（守 `C-11` 不扩权；去签名后唯一的安装确认，2026-11-29 用户裁决）**：
   - `official` 徽章与官方固定 `plugin_uuid` **只认随应用自带的清单**，Manifest 自称 `official` 无效；外来包不得占用自带清单里的 UUID。
   - **外来包撞上已装插件的身份时问一次**：安装包的 `plugin_uuid` 在本 Home 已有分库或授权记录、而包内容和上次装的不是同一份时，问一句「这会替换已有的『X』，并沿用它的数据和授权」，同意才覆盖。重装同一份包、创作台覆盖安装、同一源码目录重新安装都不问；除这一句外不加任何来源比对、签名或信任分级。

### 3.3 去除无意义版本与 Schema 校验 ＋ 升级 = 新插件 ＋ 可选轻量数据迁移工具包

1. **全仓版本引擎与冗余 Schema 校验清零账单（双仓净减 ~35,000–38,000 LOC）**：
   - **插件版本与升级/回滚引擎（100% 删）**：8 生产文件（1,142L：`plugin-database-version.ts`、`plugin-upgrade-steps.ts`、`installed-database-upgrade.ts`、`installed-home-upgrade-recovery.ts`、`installed-plugin-version.ts`、`package-upgrade.ts`、`plugin-sandbox-database-upgrade.ts`、`installed-library-snapshot.ts`）+ ~2,100L 核心剥离（删 SemVer、升降级/回滚、创作台整型版本号、`[data-market-upgrade]`）。
   - **休眠 Home/SQLite/带版本文件升级连续性（100% 删）**：22 生产文件（3,424L：`packages/storage` 9 文件、`apps/local-host` 10 文件、`apps/workbench/*/upgrade-opening.ts` 3 文件）+ ~750L `sqlite-baseline.ts` `:memory:` DDL diff 剥离；重型 `home-restore*.ts`/`home-snapshot*.ts`（28 生产文件 2,763L + 31 测试文件 4,871L）精简替换为 ~350L 在线 SQLite 热备 + APFS `clonefile`（`D-57`）。**严守 `D-40` B：完整保留桌面端二进制应用升级全屏确认页本体！**
   - **版本登记表、脚本与 `@version` 注解（100% 删）**：`tooling/versions.json`（2,150L）+ 5 个版本/Schema 门禁脚本（`generate-versions.mjs`、`verify-release-versions.mjs`、`version-source.mjs`、`content-versions.mjs`、`schema-patches.mjs`，594L）+ 全仓 2,270 处 `/* @version */` 注解（579 文件）+ 50 份版本/升级测试（10,374L）+ 24 份 `specs/archive/upgrade-continuity/` 与 `S-upgrade-*` 与升级连续性相关待办文档（1,534L，于 `113-2`/`113-8` 随引擎清理）。仅留 ~250L 最小 `C-12` 护栏（`storage-owner.ts` 单 Home 写锁 + `CREATE TABLE IF NOT EXISTS`）。
   - **运行时 Schema 与信封锁（100% 剥离）**：删 6 个纯校验文件（334L：`version-precondition.ts`、`closed-object-schema.ts`、`sandbox-schema.ts`、`schema-paths.ts`、`plugin-id.ts`、`plugin-sandbox-home-library.ts`）；取消运行时 `output_schema` 校验（464 处，根治写库成功后抛 `actions.output_invalid_after_effect`）；剥离 938 处 `additionalProperties: false`（保留已声明字段的类型与必填检查。一般未知字段按 §5.9 Q5 忽略，开发时提醒。Manifest 安全边界见口径（四），同步回传见 Q3）；删 `sameJson` 逐字节比对、`actionSchemaAccepts`、动作 `@1` 版本后缀与严格 `schema_version`/`format_version` 拒读。
   - **Prologue 同步去版本/Schema（`113-7`）**：取消原 `D-04` Prologue 原子升级；删 `plugin/`、`scenario-pack/`（含 `D-48` `packVersion` 与 `packsAreCompatible`）、`skill/`、`character/`、`tool/`、`kernel/core/identity.ts` 的 SemVer/`isPackageId`/`versionedKey`/永久 `tombstone`；整删 `mcp/core/input-schema.ts` 与 `MCP_SHAPE_DRIFTED`；删 47 系统工具 `additionalProperties: false`、16 关键字锁与 `strictFields`。
2. **升级 = 新插件 ＋ 可选轻量数据迁移工具包**（本人改自己做的除外，一直是同一个，[决定 150](../post-anticorruption-roadmap/reference/decisions.md#decision-150)）：
   - **普通插件零版本、零迁移逻辑**：重装同一插件（相同 `plugin_uuid`）直接复用原 `<partition>/libraries/<plugin_uuid>.db` 与全部 `UnifiedPermissionService` 持久授权；官方随应用迭代的内置插件保持固定稳定 `plugin_uuid` + 幂等 `CREATE TABLE IF NOT EXISTS`，用户数据与授权零损失。
   - **可选轻量迁移工具包（Opt-in）**：当业务上确需发布全新升级版插件（铸造新 `plugin_uuid`）并承接旧版数据时，**仅需新插件在 Manifest 主动声明 `supersedes: <旧 plugin_uuid>`**；平台为该新插件按需提供一个极薄的迁移工具包：① 受控只读访问旧插件分库 `<partition>/libraries/<旧 plugin_uuid>.db` 与私有文件；② 可选经 `UnifiedPermissionService.copyGrantsFrom(oldUuid, newUuid)` 一键继承旧插件持久权限。全部一次性数据转换与导入由新插件自行完成，平台不建版本机、不维护 SQL 升级段校验；旧插件独立分库原封不动留作天然备份，直至用户主动删除旧插件数据。本人在创作台改自己做的插件不走这里，见[决定 150](../post-anticorruption-roadmap/reference/decisions.md#decision-150)。
3. **同一插件以后要加字段**：插件开库时自己幂等补齐（`CREATE TABLE IF NOT EXISTS` ＋ 缺列补列），平台不建版本机、不校验；写法进 `skills/molis-plugin-dev/` 与 Studio Advanced Settings 软指引。

### 3.4 外部插件直接使用本机文件与网络：安装时问一次（2026-11-29 用户裁决）

去签名、去 Seatbelt 之后，外部插件的代码不能悄悄拿到整台电脑的文件和网络；但也不因噎废食——只在安装那一步问一次。

1. **声明（Opt-In）**：插件要直接读写本机文件或自行联网，在 Manifest 写 `local_access?: { files?: boolean; network?: boolean; reason_text }`。没声明的插件不碰本机，只经平台服务出网；经平台读项目已授权的文件夹要声明 `workspace:read`（[决定 127](../post-anticorruption-roadmap/reference/decisions.md#decision-127)，2026-12-27）。
2. **征得同意（只一次）**：安装那一步用一句人话说明「它会用到本机文件 / 网络」（插件申报了 `terminal:run` 的，同一句话里说明「它会在你电脑上运行命令」，同样记一条长期授权、同样可撤；用户 2026-12-01 定，[决定 77](../post-anticorruption-roadmap/reference/decisions.md#decision-77)），同意即 `recordGrant({ subjectKey: "plugin:<plugin_uuid>", capability: "local:files" | "local:network", lifespan: "permanent", origin: "action_as_grant" })`。卸载重装不再问；「权限与放行」页可见可撤（`C-09`）。随应用自带的插件跟着应用安装，视为已同意，走同一套记录。
3. **机制（不按来源分叉）**：没持有该授权的插件，其代码不能直接触达文件系统与网络；差异只来自 `UnifiedPermissionService` 里的授权记录，不来自官方/外部标识。怎么拦由 `113-5` 选最轻的做法（例如同一套扩展进程按有无授权起两个实例）。持有授权的插件自行访问，平台不逐次裁决。
4. **不做的事**：不做逐文件、逐域名弹窗；不恢复签名、信任分级或逐插件沙箱子进程。
5. **扩展进程存活**：扩展进程崩溃后自动重启；长时间没响应时，界面给一个「重启插件进程」的温和入口。平台不设墙钟强杀、不自动判定是谁的问题、不自动停用任何插件。

---

## 四、Pass 1 全量 102 项逐条追溯矩阵（零遗漏基线 · 已对齐大一统终审修订）

### 4.1 Bucket A：`D-01` ～ `D-68`（68 / 68 全量拍板与全部子条款）

| 编号 | 定调 | 主落点 ＋ 协同批次 | 完整交付条款 |
| :---: | :---: | :--- | :--- |
| **D-01** | A | **`113-6`** + `45-1`, `57`, `83`, `REL-5` | 保留助理/场景包引导；直接新建项目默认带常用预设卡片（推荐 `Pages + Todo + Jelly`——按决定 76 ⑪ `Schedule` 已收口为纯后台定时触发器、文稿插件为 `Pages`、人用日历归 `Jelly`，可自定义或选空白；预设清单是数据而不是写死在平台代码里的插件名，取代被删除的 `default_enabled` 钩子）；卸载重装同 `plugin_uuid` 插件自动继承既有永久权限（零重弹确认）。同步修正 `83` 与 `REL-5` 中「空白分区默认仅开 Schedule」的旧表述。 |
| **D-02** | **A（大一统修订）** | **`113-5`** + `114-5`（原 `73-A`）, `114-7`（原 `82-B`） | **彻底取消来源信任分级与一切运行期/安装期签名仪式**——所有插件统一一步安装/启用（行为即授权落账 `UnifiedPermissionService`，仅展示层可选 `official` 标签；声明了 `local_access` 的插件在这一步顺带问一次，见 §3.4）；场景包补装合并为一张确认单；技能包默认装完即开＋整包开关（双实例已由 `109-3` 退役）。 |
| **D-03** | **彻底拆除（深化）** | **`113-5`** | 彻底删除 `sameJson` 逐字节比对、`manifest.version`、`schema_version`、`host_api_version`、运行时 `output_schema` 校验、938 处 `additionalProperties: false` 与动作 `@1` 版本后缀，清单与信封的未知字段按 §5.9 Q5 宽容读取，Manifest 的安全边界按口径（四）。 |
| **D-04** | **彻底推翻重构（UUID + 可选迁移工具）** | **`113-5`** (Work) + **`113-7`** (Prologue) + **`113-8`** | **取消插件版本号体系、SemVer/升降级/回滚状态机与原 Prologue 原子升级规划！** 6 套身份坍缩为唯一 `plugin_uuid`；重装同 UUID 保留独立库与全部永久授权（卸载与清数据卸载均绝不清权）；升级视作安装新 UUID 插件（本人改自己做的除外，决定 150），仅当新插件声明 `supersedes: <旧 uuid>` 时提供轻量可选数据迁移工具包（受控只读旧分库 + 可选一键继承旧权限），旧库留作备份；整删 8 个插件升级文件 + 22 个休眠 Home/SQLite 升级连续性文件 + 2,270 处 `/* @version */`。 |
| **D-05** | A | **`113-5`** + **`113-3`** | `memory_scene` 热注册免重启软件；停用去红框改即时生效＋撤销条；批量勾选权限点一次应用；插件崩溃不把用户提示词改成 `disabled`（普通插件已全面归并唯一 `PartitionPluginHost`）。 |
| **D-06** | **A（彻底重塑为特化 Coding Agent）** | **`113-1`** (Skill/Prompt) + **`113-5`** + **`113-8`** + `114`（原 `48-1`、`68`、`82`、`83-A`） | **彻底拆除 129 文件 14,496L + 4.14MB 刚性 JSON-DSL 审讯机（`STUDIO-01..STUDIO-24`）**，重塑 Plugin Studio 为三支柱（§5.5）：① 复用 Prologue 循环直接编写标准 `PluginDefinition` TS/HTML/CSS 的特化 Coding Agent（自然根治 `BL-245`）；② 透明可编辑的 **Advanced Settings** 注入 Builder Prompt（纯软指引、绝不硬拒）；③ 临时分库 + `ExtensionHost` + 实时 `srcdoc` 预览的 **Isolated Test Sandbox**（一键安装按钮始终可用、去整型发布版本号与本机自签）。 |
| **D-07** | A | **`113-1`** (`AGENTS.md`/Skill) + **`113-5`** + `114-3`（原 `48-5`）, `BL-state-machine-migration` | 状态机改按需自愿申报；运行期仅硬拦越权非法状态转移，清单次要展示微差降级告警绝不导致插件启动崩溃。 |
| **D-08** | 彻底推翻 | **`113-1`** + **`113-5`** + **`113-8`** | 彻底拆除 60s 累计 CPU `SIGKILL`、3s SQL 强杀、单次取消杀进程组、禁 `IF NOT EXISTS`/日期函数与 macOS-only `packages/plugin-sandbox` Seatbelt；落地 §5.2 六阶段重设计（统一单扩展进程 `ExtensionHost` + 统一懒加载 `srcdoc` + 零签名/无版本），质量约束全面前移。 |
| **D-09** | **A（UUID 同名 AI 判断）** | **`113-5`** + **`113-6`** (`AST-21`/`PA-05`) | 全链路以唯一 `plugin_uuid` 路由并**允许插件与动作同名**：`CapabilityRegistry` 按 `(plugin_uuid, capability_id, project_id)` 建键；清零 `provider_ambiguous`/`subject_ambiguous` 与 14 处 `found !== "one"` 硬失败；`find-capabilities` 取消 8 条截断完整返回 `{ plugin_uuid, name, official, summary, capabilities }` 交 AI 判断；多文档保存 UI 弹轻量选单；所有插件产出/设置/工作流站统一按 `plugin_uuid` 隔离防撞车；连接器冲突单插件隔离绝不拖垮宿主。 |
| **D-10** | A（目录两层模型） | **`113-1`** + **`113-3`** | 落实 §2.1 本机目录极简两层模型：OS 授权即永久可读（自动刷 bookmark、默认读 `AGENTS.md`、支持目录默认项目绑定）；项目内每目录独立「只读 / 可读写」开关（拆唯一输出、4 槽、`SourceKind`/`bound_by`、`inode` 静默撤权）；支持只读挂他项目输出、原目录还在时改指向、只读目录开只读终端、软链展示真实路径；同一个目录可被多个项目同时关联（含共用输出目录），不做独占限制。 |
| **D-11** | A | **`113-6`** + **`113-4`** (`D2-01`/`D2-02`/`DSK-17`) | ① 默认开放 Shelf `copy_out`；② 合并 Artifact 与 ProcessItem 为单库 `visibility`（`D2-01`），补齐内置插件成果输入与过程项单行 `UPDATE` 一键定版；③ 跨项目只读引用定版成果（`MOD-CL-01`）；④ 6 套平行 CAS 统一收敛至 `packages/storage` 唯一 Home CAS（`D2-02`，停用项目 SQLite 存 base64）；⑤ 放宽 2MB/32MB 与按模型窗口动态缩放资料读取。 |
| **D-12** | **C（保留原案；推送部分 2026-11-30 由[决定 72](../post-anticorruption-roadmap/reference/decisions.md#decision-72) ① 改为发布 + 引用）** | **`111`** (`111-1..3`), `69`, `70` | 保留第 `111` 批星型推送的方向（个人空间 → 项目、单向）；推送方式按[决定 72](../post-anticorruption-roadmap/reference/decisions.md#decision-72) ① 改为发布 + 引用，全部有状态插件走同一条引用登记与零唤醒发现链，无跨库同提交（零内置 / 第三方双轨）。 |
| **D-13** | **2026-11-29 修订（勾选即长期、双向）** | **`113-3`** + **`113-6`** + `52-1`, `64-3` | 个人空间默认看不见各项目；在个人空间「空间配置」打开开关并勾选空间后长期有效、不再按次询问，且双向生效（个人空间读该空间的摘要与正文；该空间内可用个人空间的技能、角色、记忆与已连服务）；同步拆除 `AST-29` 切换字段抹空历史对话缺陷。 |
| **D-14** | A | **`113-6`** | ① 跨项目搬运遇未开插件同窗一键顺便启用；② 整项目复制允许跳过缺失/断链（放开 Home 复制、删二次 50K 位级 SHA-256 锁、提供 `carry_unsettled` 出口，`J2-01`）；③ 能力包（Kit）页原地可改并支持自定义组包。 |
| **D-15** | A | **`113-1`** + **`113-6`** (Work) + **`113-7`** (Prologue) + `64-1`, `89-C` | Work（`113-6`）：兼容连字符与多行 YAML、项目目录与软链直导、Coding 支持点名外部手动技能与共享通用规划技能、每轮自动技能按篇幅预算控制或提至 8 个；Prologue（`113-7`）：Git 安装支持分支/标签、删 40 位 SHA 与 `SKILL_SCAN_REJECTED` 硬拒改为非阻断提醒（`PS-01`/`PL-29`/`PL-30`）。 |
| **D-16** | 彻底拆除 + 全局巡检 | **`113-6`** + **`113-1`** + **`113-8`** | 彻底去除自写 Skill 强制打包签名/LLM 回放/开项目限制改轻量文件夹秒存；全系统 §5.3 所列 **12 类用户自有资产**全量一步直存（行为即授权）＋一键撤销。 |
| **D-17** | A | **`113-1`** (`AGENTS.md`) + **`113-3`** + **`113-6`** + `60-1` | `@会话` 实时带入脱敏正文；合并两道授权开关为一项收归 `UnifiedPermissionService`（打开即长期有效）；放行 `-` 搜索词；支持按需扫描原文件或本机脱敏临时索引（`113-6` 落现役热修，`60-1` 落完整 Sessions 控制）。 |
| **D-18** | A | **`113-6`** + `113-5` (`D2-06`) + `63A-1/2` / `116-3` | 明说「记住」直写＋撤销轻提示；实用自动记住默认档；14 天未用改归档不删；90 天改平滑降权不停用；~~支持跨项目复制记忆~~（**已由决定 76 ③ 废除跨项目复制**，`116-3` 改为唯一真值＋多选项目归属）；`63A` / `116` 空闲攒批提炼；Zone 4 尾部即刻覆写；同步拆 5–10 步 2PC / 200+ 槽 / 1500 字弃学 / 7 字段 `stat` 变砖并压 `memory.db` 9→≤3 表。 |
| **D-19** | A | **`113-6`** (Work) + **`113-7`** (`HP-21`/`HP-26`) + `SRV-9`（原 `62-2`） | ① 本人在工作台粘贴的确切链接可由本次直接动作读取公司内网或本机文档（`J3-02` 支持 `.md`/JSON/PDF 与真实状态码）。插件自调与 AI 走公网规则。Shelf 保留 PG-026-S2-2（S-44）：本人直接抓取本机 HTTP 回环页面使用已授权的 `materials.readLocalPage`，局域网、HTTPS 回环及宿主自己的端口只保存链接。工作台粘贴仍由 `materials.readSource` 核对本次提交的确切 URL；插件页面请求、Agent、MCP 和嵌套动作不能借用本人直调路径。每跳检查全部地址，只有明确的回环主机可解析到回环，公网跳往内网及云元数据地址均拒绝。② 遵循系统代理，去除 `dns.google` 硬连 6 秒等待（联动 Prologue `HP-26`）。资料或 AnySearch 需要代理且只配了 SOCKS 时，提示改用 HTTP 代理。统筹依决定 70 补充验收，通用 HTML 提取按实返回正文、标题（若有）和 HTTP 状态。正文没有最低字数，提取结果为空时返回空串并将覆盖标为 `insufficient`。 |
| **D-20** | A | **`113-3`** (Work) + **`113-7`** (Prologue) + `105-1` + `115-2/3` | Work（`113-3` + `105-1`）：项目两档信任、默认长期授权（跨重启/切分支/工作树变动/非 Git 目录均不失效）、[105-1](../post-anticorruption-roadmap/reference/batches/105.md#approval-scope) 按原提案、UPS 和实际沙箱约束执行，高效档在授权内自动运行项目脚本、测试、管道和串联，谨慎档沿用有效许可。Shell AST 核对复合影响和额外范围，禁止按命令名清单放行。保留安全底线、跨重启分类恢复和并行审批逐项结算。升级与长期规则归 [115-2](../post-anticorruption-roadmap/reference/batches/115.md#command-policy)，预授权写后检查合并调度归 [115-3](../post-anticorruption-roadmap/reference/batches/115.md#post-write)；Prologue（`113-7`）：放开工作区内安全 `rm`/本地脚本与研发环境变量（删 `host-command-hard-deny.test.ts`、改 Rust `processes.rs`、`HP-23`）、64KB 超长输出留头+尾（`T-05`）。 |
| **D-21** | **A（去 24h TTL）** | **`113-3`**（`109-2` 后位于 `plugins/native/git/`） | 区分人类 UI 点击（本地可逆 Git 行为即授权免批直行）与 AI 远端/破坏操作（**彻底删除 10m 与 24h TTL**，审批主按钮默认长期有效、次按钮「仅允许本次」，零倒计时自动失效）；放开 >256KB/图片/autocrlf/Monorepo 子目录；根治 `J6-01` pre-commit 永锁与 `J6-02` Worktree 6 重死锁。 |
| **D-22** | A | **`113-3`** (Work) + **`113-5`** (`D5-01`) + **`113-7`** (Prologue MCP) + `110-3`, `62-1A`、`SRV-9` | Work：双出站 MCP Client 合一（`D5-01`）、按服务开关信任 `readOnlyHint`、按 `(scope, server_id, tool_name)` 永久记住单工具、可选参数/减权不吊销、原处重登、`SRV-9`（原 `62-2`）沾染区分不可逆外发与私域草稿按回合收敛、`110-3` 个人空间进首次原地弹窗；Prologue（`113-7`）：删 `mcp/core/input-schema.ts` 与 `MCP_SHAPE_DRIFTED`，修 `HP-10..16`。 |
| **D-23** | 彻底拆除 | **`113-3`** + **`113-4`** (`D4-04`) + **`113-8`** | 彻底取消定时任务「读文件 vs 读业务数据」互斥与默认清零只读权限；创建定时任务即自动授最小读权（同域默认放行，免写授权记录，见 [§5.9 统一权限服务的写入口径](#permission-grant-writes)）；整删 `task-grant-*.ts` 并入 `UnifiedPermissionService`，4 套定时子系统合一入 `home.db`（`D4-04`）。 |
| **D-24** | 彻底拆除 | **`113-3`** + **`113-6`** + **`113-8`** | 彻底取消工作委托扩权砍停在途 Run、单人改规则/退回验收/Goals 必填理由、无关规则触发全项目冲突、小升级作废及逐条枚举授权；整删 `delegations*.ts` 并入 `UnifiedPermissionService`。 |
| **D-25** | 只留安全底线 | **`113-3`** + **`113-8`** (`C-07` 补强) + `67-1B` | 仅留 `C-07`（密码管理器/钥匙串/系统授权/按真实 PID 识别自身窗＋一键急停）；桌面应用批准默认长期有效（跨轮、跨重启，提供「仅本次」选项）；拆除 `"Molis Work"` 标题子串罢工、1.5s 罚站、10s 过期、10m 离开停机、`release()` `mode` 残留、Terminal/IDE 永锁、1px 停机、整屏密码拒截。 |
| **D-26** | 彻底拆除 | **`113-3`** + `67-1B` | 侧栏浏览器补齐 `scroll`/`hover`/`drag`/受控下载并纳入站点永久允许集合；拆除 `#hash` 作废、`sites.json` fail-closed 封死用户自浏览、本人下载二次确认与非原子双写。 |
| **D-27** | 彻底拆除 | **`113-3`** + **`113-8`** | 彻底拆除本机 30 分钟插件页/首页 403、`grantText` 令牌、8 小时强断流、500ms 静默吞点死区（`framed-area.ts`）。 |
| **D-28** | A | **`65-0`** + Prologue Window C | 缺 OS 沙箱时诚实醒目标注＋用户知情自愿放行（不再硬锁死）；断网零代理；联网 CONNECT 隧道＋常用开发包源预设＋兼容本机 VPN/Fake-IP。 |
| **D-29** | 彻底删除 | **`113-3`** + **`113-5`** (`PC-24`) + **`113-8`** | 整删 `kernel/version-precondition.ts` 将可选 `expected_version` 强升必填；删 `pinned_revision_mismatch` 炸断 AI 与 `unreadable` 阻断归档。 |
| **D-30** | 彻底删除 | **`113-1`** (`BL-connection-card-image-key-check`/Skill) + **`113-6`** (`D5-06`/`D5-08`) + `104-1`, `91-2` | 删 Ollama 8 位密钥拦、保存前强联网探活、5K/12K `PLUGIN_MODEL_LIMITS`（改按模型窗口动态派生）、Key 死绑 `base_url.origin` 与失效模型硬拒；并将 `image-api`/`typesafe` 并入统一 `ModelProviderRecord` 原生支持 Ollama `auth_mode: "none"`。 |
| **D-31** | 彻底删除 | **`113-7`** (Prologue) | 删写前必全读整文件、假测试密钥正则硬拦、`.env.example`/`credentials/` 永禁、`.gitignore` 坏行崩仓；校准 CJK Token 估算。 |
| **D-32** | 彻底删除 | **`113-7`** (Prologue) + `91-2` | 彻底删除窗口 A4 过猛防死循环误杀熔断器（含对应熔断测试）。 |
| **D-33** | 全删 + 强化 Skill | **`113-1`** (Skills/Prompts) + **`113-5`** + `45-1`, `53-2`, `71-1` | 删首页色值/`amber_usage` 禁预览、71 批暖色禁应用＋起无头 Chrome、草稿 `{pr-number}` 拒存、呈现色值拒装；规范全面前移设计/插件 Skill。 |
| **D-34** | A | **`113-5`** (`PC-03`/`PC-25`) + **`113-6`** (`AH-44`/`J5-03`) + `52-1` | 彻底移除运行时 `output_schema` 校验（写库成功绝不因返回微差报错误导重提）；去 15s 同步 LSP 格式化与整文件替换；简报失效来源行内高亮不拒存；输入校验报具体字段并宽容归一化。 |
| **D-35** | A | **`113-3`** + **`113-6`** (`MOD-AC-06`) + `53`, `66-1`, `85-1`, `BL-goal-evidence-limits` | 取消三档机器核验（移除 `acceptance_checks` `tier`/`kind` 硬 CHECK；2026-11-29 用户裁决：档位整个去掉，证据不再分档，见 §5.9），直接如实展示最近跑过的检查命令与真实结果。 |
| **D-36** | A | **`113-6`** (Work) + **`113-7`** (Prologue HTTP 400) + `55-4` | 单人规则冲突一键覆盖；Prologue HTTP 400 闭集零泄密 `providerReason` 救活溢出压缩；未连外部判断服务自动回落默认模型（`D5-08`）。 |
| **D-37** | A | **`113-6`** + `111-3` (V12), `45-1` | 收敛用户可见名词、个人空间 1–2 主随手记入口、主动助理 3 档开关、轻量事项允许目标时间、轻聊隐藏回执条、场景一屏采用。 |
| **D-38** | A | **`113-6`** (`J4-01`/`WB-11`/`D6-04`) | 5 套聊天管线统一底座（`D6-04`）；底栏默认平滑补充＋独立一键「停止」、问卷卡内提交、Coding 独立输入锚点、允许忽略失败附件发送、回答可带图/材料、删除 `assistant-reask.ts`。 |
| **D-39** | A | **`113-6`** (`J10-07`/`D6-05`) | 19 全局设置收为 6–7 大类、底层 7+ 层作用域收口为 `Device`/`Home`/`Project` 3 层、废 `/capabilities` 双根与 302 甩跳、删 `settings-running.ts` 空页签与 3 个 `.lock.sqlite`。 |
| **D-40** | **B（保留首跑与更新确认）** | **`113-6`** + `45-1` | **严格保留首次启动多步向导与桌面端二进制全屏更新确认页本体（显式废止 `WB-19`「更新改顶部轻条」子句）**；仅改三项：新建项目就地秒建＋空闲 `⌘Q` 免弹＋轻量菜单栏托盘状态速览。 |
| **D-41** | A | **`113-1`** (`AGENTS.md`) + **`113-6`** (`DSK-09`/`WB-13`/`WB-54`) + `91-3/4` | 放开 `⌘+点击`/中键多窗多标签、5s 冷却仅拦非真人点击、标签自由拖出、宽屏记住列表展开、250ms 悬停、刚发消息永不自动折叠、Inbox 一键直收＋撤销、皮肤一点生效、归还 `⌘F`。 |
| **D-42** | A | **`113-6`** + `53`, `BL-acceptance-first-slice-limits` | ① 个人日常任务默认「一键全部认可并完成」；② 报告「不确定」改挂待复核提醒不静默作废旧认可；③ 点审阅并排展开不收起对话；④ 子任务主时间线内联折叠预览与补话。 |
| **D-43** | A | `66-2`, `85-1`, `64-2` | `66-2` 默认压成「本地检查＋1 路综合 AI 评审」（5 路/对抗改按需）；`85-1` 保持「前 4 步一页诊断方案包＋按模块自动推进」并按 `D-35` 简化证据卡；`64-2` 切页绝不自动调 LLM 重排。 |
| **D-44** | A | **`113-3`** + **`113-6`** + `43-1`, `84-A` | ① 本轮变更补全 worktree 整合与 `rm`；② Coding 跨会话只读报告与原地预览交付物；③ 委派可勾继承只读技能/角色；④ 纯只读子代理默认免审批直派；⑤ 允许助理帮开空白终端（`LH-16`/`WB-18`）；⑥ 后台并发上限可调。 |
| **D-45** | A | `SRV-1/2/4/5/6/7` + **`113-6`** (`quota.ts:5`) | 服务端按套餐配额（`113-6` 同步删客户端 `quota.ts:5` 硬断言 `100000000`）＋一键清回收站旧版＋事件驱动退避＋正文秒同步大附件按需＋新插件默认跟同步＋可选加密同步模型 Key；团队记忆发布者随时收回；共享项目默认仅项目技能去 V13 恐吓框。 |
| **D-46** | A | **`113-7`** (Prologue) | 提供官方可选标准默认件包（同模型压缩器/纯文本解析/开箱记忆预设/基础护栏）；压缩偶发抖动不杀 Run；护栏超时可配置提醒放行（§5.9 第 26 条：推迟到 Work 装护栏的批）；截图过大自动缩图。 |
| **D-47** | **A（深化长期授权 + 去分类）** | **`113-7`** (Prologue) | 放行 `workspace-write + never`；修正 `dangerous` 预设；`plan` 放行只读 `git` 且 `leavePlan` 可同步授予**长期持久**工作区写许可（取消 10m TTL 与指纹作废）；交互进程支持一次永久批准；同步落地 `PS-05`/`PS-06`（`AgentMode` 4→2、`EffectKind` 5→3、`RuleEffect` 5→3、单一 `ApprovalPolicy` 与 `subjectOf?(args)`）。 |
| **D-48** | **A（去 `packVersion`/墓碑/不清权）** | **`113-7`** (Prologue) | 场景包按唯一 `packId`（UUID，**删 `packVersion` 与 `packsAreCompatible`**）持久化与 `packResolver` 重启恢复；删永久进程工具墓碑并合并为唯一 `ToolRegistry`（`PS-07`）；**`PluginInstaller.disable/uninstall` 仅撤运行时注册绝不清用户授权**；支持内联 `persona`；子代理安全继承父授权记忆/工具；`FrozenCharacter.model` 回落与工具求交不因缺一项拒跑。 |
| **D-49** | A | **`113-7`** (Prologue) | 本机可核对文件改写重启比对磁盘指纹自动自愈（不可核实外部发信/扣款仍留人工）；重启保留已授权 Effect 与停泊等待（删重启强制取消 `authorized` Effect 与 10m 审批倒计时判拒），支持 `answerAndContinue()` 一键续跑与排队；空会话一步 `deleteIfEmpty()`。 |
| **D-50** | A | **`113-7`** (Prologue) + `62-0`, `75-A` | `probeModel` 彻底脱钩业务预算门；`cacheRead` 折算计费、提供 `priceEstimator`/开跑兜底（§5.9 第 26 条：这两项 `113-7` 不做，并入 `62-0` / `75-A`）；调松默认阈值（`maxTurns: 20`、`maxTimeoutMs: 180s`、`leaseWaitMs: 500ms`、超限夹紧）。 |
| **D-51** | A | **`113-7`** (Prologue) + `62-1A` | 系统工具拆 6–8 核心必带＋按场景扩展，删 5 份硬编码工具子名单（`PS-07`）与 3 档 `workspace` 模式（`PS-08`，改可选 `rootRef`）；藏/删未实现 `bounded-script`；开放 `pinnedToolNames`；补 `read-resource`/`grep-resource` 与 80% 资源池自动 GC；增强 `code-mode` 纯数据只读算子。 |
| **D-52** | A | **`113-7`** (Prologue) | 纯只读同生共死子代理快路径（**仍上任务板，只做起步更快**；「免上板」与「普通对话懒建板」已由 §5.9 第 24 条作废）；事后观测 Hook 默认异步非阻塞不杀业务＋`toolFilter`＋无监听零拷贝。 |
| **D-53** | A | **`113-7`** (Prologue) | 思考/结构化默认 `"auto"`/`best-effort` 降级与切厂商不拒跑；校准 Anthropic 思考参数矛盾；Tauri 补无密码本机 Ollama 并同步 Rust 合同（`PS-09`）；记忆提炼逐条接收＋规范化＋向量回落关键词；**彻底裁撤 `acknowledge-inputs` 及 25 个遗留死枚举（`A-01`/`PS-14`）**。 |
| **D-54** | **在途不打断** | **`109`** 原样收尾 + **`113-3`** 合后复核 | 绝不打断在途 `109-2`/`109-3`；`113-1` 零代码冲突；`113-3` 在 `109` 合入后复核 `plugins/native/git/` 并发写锁与 `git_head_sha`。 |
| **D-55** | A | `REL-1-3`, `REL-5` | M1 正式版解绑 39 家慢审 OAuth，先带免长审核心服务（GitHub App/Linear/Notion/飞书＋IMAP/CalDAV/Google Drive `drive.file`）早发布，重审服务滚动上架。 |
| **D-56** | **排期令** | 全局排期 + **`113-4`** (`D1-01`) + **`113-6`** (`J10-03`) | 将瘦身提前至 `109` 之后、`110`/`111` 之前；`SRV-1..8` 仍严格排在个人主力打磨后（决定 24）；消除 `local`/`personal` 功能互斥（`D1-01`），各类空间统一支持回收站/恢复/永久删除。 |
| **D-57** | A（深化精简） | `REL-4-2` (U6) + `SRV-8-2` + `73-B` + **`113-6`** (`DSK-07`/`J10-06`) + **`113-8`** | 重型 `home-restore`/`home-snapshot`（28 文件 2,763L）精简替换为 ~350L 在线 SQLite 热备 + APFS `clonefile` 零拷贝＋单遍哈希＋稳定 7 天自动清快照；导入 Home 秒进主界面后台建索引且跳过坏缓存；`113-6` 同步落地本机回退 APFS 克隆与按活跃账号升级。 |
| **D-58** | A（5 项全落） | **①②④ → `113-6`**（④ 兼 `67`）；**③ → `113-1`/`113-5`/`62-2/3`**；**⑤ → `REL-3-A`/`SRV-8-C`** | ① 首页「最近」纳入 Coding 与个人助理；② 开放 Coding `read-image` 工具；③ 关闭 `BL-128` 注册硬拒仅留构建期警告；④ 开启 `CU-G08` 局部放大；⑤ 闪退温和一键脱敏反馈条。 |
| **D-59** | A | **`113-1`** (删 `BL-r7-counting-gates`) + **`113-2`** + **`113-7`** + **`113-8`** + `57`, `91B-4`, `76`, `86` | 真人核心旅程集中走查清积压（`57`）；`91B-4` 静态为主＋核心 E2E；砍 `BL-r7-counting-gates` 机械计数；`76`/`86` 轻快车道；Prologue 下沉 `composition/core` 胶水并删机械行数锁。 |
| **D-60** | A（4 毛刺全修） | **①③ → `113-3`**；**②④ → `113-6`** | ① 后台满 5 任务改排队不拒单；② LSP 界面一键确认下载免手改 JSON；③ 独立工作树自动/一键清理；④ CLI `setup` 一步向导。 |
| **D-61** | A | **`113-6`** (`AH-23`) + **`113-8`** + `91-2` | `reviewEnding` 加显式宣称写入前置门控（普通问答 100% 零二次模型调用，或直接整删）；`announce-guard` 仅精准脱敏泄露 ID，绝不重跑整轮。 |
| **D-62** | **A（合入 `91` 协同）** | **`113-7`** + **`113-6`** (`AH-25`) + `91-2..4` | `113-7` 完成上游 Prologue 追加写与唯一换包；`113-6` 修 `AH-25` 跨协议切模型并开启已验证模板 `prompt_cache: "best-effort"`；`91-2..4` 专攻 60 FPS SSE 与废 Coding 40%/60% 永久摘要锁。 |
| **D-63** | A | **`113-3`/`113-6`** (`GATEWAY_TOOLS.direct`) + **`113-7`** (`invokeAll`) + `91-2` | `GATEWAY_TOOLS.direct` 去除「暂停→加密→唤醒」空转仪式；首轮 Prompt 瘦身至 4–8K 按需加载；互不冲突只读/轻写工具 `invokeAll` 并行。 |
| **D-64** | A | **`113-4`** + **`113-7`** (`PS-09`/`PS-11`) + `63-2`, `76`, `86`, `89` | 独占本机记忆长连接＋写代数缓存（`<5ms`）与坏行隔离；Prologue 统一单一 SQLite WAL 存全部存储类型与单表记忆（`PS-09`/`PS-11`）；观测前缀 SHA-256 去重＋按日汇总＋90 天滚动清理；日常自测裁判默认 `n=1`。 |
| **D-65** | **已撤销并表 → 全员独立分库大一统** | **`113-4`** (`D1-04`) + `110-2`, `111-1` | **撤销原「内置分区表并回 `molis-work.db`」方案！** 改为：**全部有状态插件统一独立分库 `<partition>/libraries/<plugin_uuid>.db` + `WAL + NORMAL` + 懒打开长连接池**（空闲自动关闭，0 空闲句柄）；将最后 6 个遗留插件（`goals`/`feed`/`coding`/`schedule`/`risk`/`inbox`）迁出 `molis-work.db`，彻底删除 `databases.project`/`databases.home` 与双宿主，全仓仅留唯一 `PartitionPluginHost`，让 `110`/`111` 全插件走完全相同的 1 条发现与推送链。 |
| **D-66** | **已废止双轨 → 全员统一懒加载 `srcdoc`（A2）** | **`113-5`** + `91B-1..3` | **废止原「官方同源轻渲染 vs 第三方 `srcdoc` 双轨」！** 将最后 1 个同源 DOM 插件 `goals` 迁入 `clientFactory`，**全部插件 100% 统一按需懒加载 `srcdoc` iframe**，支持无限分屏仅挂当前可见 N 格（后台隐藏不预建），拆 30m 403 / 500ms 吞点 / 404 KiB `pty-client.js` 盲注，创作台/外部插件共享同一前端渲染能力。 |
| **D-67** | **升级为统一单扩展进程（A1）+ 无限分屏懒加载** | **`113-4`** + **`113-5`** | **废止原「内置同进程共享代码」特例！** 改为：执行层全员跑在同 **1 个**独立 `ExtensionHost` 扩展进程（VS Code 模式，密钥/DB/权限留 `local-host` 守 `C-02`、删 `packages/plugin-sandbox` 与 4,232L 重复宿主）；渲染层首屏与无限分屏仅挂载当前可见 N 格，后台隐藏插件按需懒加载。 |
| **D-68** | A | **`113-4`** | 构建期 `esbuild`/gzip/brotli 预压缩＋指纹静态资源与字体 `immutable` 强缓存＋1MB 词典拆为外壳核心 `<80KB` 与按需包。 |

### 4.2 Bucket B：`B-01` ～ `B-22`（22 / 22 纯提速、去卡顿与修误伤 Bug 全量清单）

| 子包 | 编号 | 归属 | 精确交付内容 |
| --- | :---: | :---: | :--- |
| **B-1 桌面与本机 I/O** | **B-01** | `113-4` | Tauri `/health` 改 `BufReader`（去 200+ 次 `read(1)` syscall）、缓存控制 token、自有子进程复用租约。 |
| | **B-02** | `113-4` | Tauri 冷启动异步化：移除主线程 `/bin/zsh -l` 与 120ms 睡眠轮询，先出骨架窗、stdout 信号秒唤醒。 |
| | **B-03** | `113-4` | SQLite 边界按 `PRAGMA schema_version` 缓存免每句扫 schema；MCP 配置内存缓存免热路径 `readFileSync`；缓存 Manifest 读取。 |
| | **B-04** | `113-4` | 修复 `host-complete-text` 连开 5 次 `models.db`（提前结清 `104-1` 热点）、项目库先读再写双开库、提交审批重复 2 遍 `loadOffer()`。 |
| | **B-05** | `113-4` / `113-5` | `/bin/ps` 轮询从 200ms 放宽且空闲暂停（原沙箱 `inspectNodeRuntime` 随 `113-5` 删除 `packages/plugin-sandbox` 与单扩展进程统一而直接连根退役）。 |
| | **B-06** | `113-4` / `113-5` | `ActionCallLog` 改异步追加与按大小轮转（原随包列表验签缓存随 `113-5` 零签名改造直接连根退役）。 |
| | **B-07** | `113-4` | 合并 Git 12 次串行进程与 Stage 70+ 次进程为 2–3 次，放行纯数据缓存 `core.untrackedCache`（`109-2` 后位于 `plugins/native/git/`）。 |
| **B-2 前端与轮询** | **B-08** | `113-4` | 缓存已结束对话轮 Markdown HTML、`roundMaterials` 并行化并修 O(N²) 拼接、`offers.sweep()` 移出读路径。 |
| | **B-09** | `113-4` | 合并 iframe 1.5s 轮询 / 独立外观 SSE / 15s 助理 / 2s Schedule 为外壳唯一一条带 `{scope,topic}` 标签的防抖 SSE + 内存读缓存。 |
| | **B-10** | `113-4` | 同依赖层插件改 `Promise.all` 并发启动；`jumpToRecord` 0ms 发选择事件免干等 1.5s–10s 模拟点击。 |
| | **B-11** | `113-4` | Sessions 缓存文件 `relative_path` 免每次扫 `~/.claude/projects`；目录归属重算移后台异步免卡主线程。 |
| | **B-12** | `113-4` | OAuth 回调改轻量页去 4MB 新标签＋2s 轮询；能力包上报结果缓存；权限探针改查单动作免全量 `discover()`。 |
| | **B-13** | `113-4` | 修复 `PluginInstallService.confirm()` 在基础校验前就销毁 `preview_id` 导致输错重头预览的缺陷。 |
| **B-3 明确误伤 Bug** | **B-14** | `113-4` | 修复 `ui-error-words.ts` 把 1,545 处中文错抹成万能空话、且全语言吞掉字段校验提示的缺陷。 |
| | **B-15** | `113-4` | 统一灵光 `Enter` 发送、Feed 读取默认搜索引擎（联动 `D5-05` AnySearch 降维）、修复桌面回退锁误拦同版新构建、后台系统指令不进聊天记录且补三语。 |
| | **B-16** | `113-4` / `113-6` | 清理 11 处原生 `window.confirm`（含裸 `confirm()`）、补齐插件弹窗 `⌘+Enter` 快捷键与窄分屏容器查询。 |
| **B-4 Prologue 纯修补** | **B-17** | `113-7` | Prologue `connectTimeoutMs` 收头撤销切空闲超时；重试等待用 `AbortSignal` 替换 20ms 轮询。 |
| | **B-18** | `113-7` | 修复 Prologue `edit` 原生 `replace` 被 `$&`/`$1`/`$$` 静默改坏代码的缺陷，多重命中报行号。 |
| | **B-19** | `113-7` | `sessions.list()` 读轻索引免串行 N+1 解密；会话搜索允许挂可选本地加密 FTS5 索引。 |
| | **B-20** | `113-7` | 修复 `LocalQueue` 24.85 天定时溢出、失败 0ms 重试风暴与单循环队头阻塞。 |
| | **B-21** | `113-7` | 后台命令 `background` 区分大输出与退出回执免误删未读项；Tauri stdio 全速抽干卸文件绝不反压憋死子进程。 |
| | **B-22** | `113-7` | `node-storage.commit()` 改为精准失效单条认证缓存（不再清空全库）；`stableStringify` 仅冻静态前缀，动态消息走原生 `JSON.stringify`。 |

---

## 五、双仓 41 项高价值 P0 不必要区分整合、二轮深扫高优与专项重设计

### 5.1 双仓 41 项高价值 P0 不必要区分统一整合清单（29 项 Work + 12 项 Prologue）

全部 41 项 P0（及协同 P1）已按物理依赖无缝并入 `113-2` ～ `113-7`，同时显式保留经核实属于真安全边界或物理协议差异的 `P2` / `KEEP-01..04`（如跨账号 `<root>/spaces/<spaceId>`、公开 SDK 零私有依赖、入站/出站 MCP 方向隔离、桌面真原生 OS 边界、`person-settings` 隐私隔离、`ContextTrust` 指令/数据分层、真实不可逆外部写 `reconcile-required`）：

#### A. Molis Work 29 项 P0 不必要区分（6 大领域）

| 领域 | P0 条目（含协同 P1） | 整合落点 | 核心统一方案 |
| :--- | :--- | :---: | :--- |
| **1. 工作空间 / 分区 / 作用域（4 P0）** | `D1-01` `"personal"` 四义碰撞与 `local`/`personal` 功能互斥；`D1-02` `personal-space/` 异形目录渗透 57 文件与 `listProjects`/`listPartitions`；`D1-03` `data_class: "regenerable_demo"` 特殊项目种姓；`D1-04` 3 套并行插件宿主与 3 套库作用域（协同 P1：`D1-05` 重复成员动作/双表/死列 `source`、`D1-06` `SourceKind`/`bound_by`） | `113-3`, `113-4`, `113-5` | 消除 `StorageSpace.kind` 的 `"personal"` 与个人空间分区撞名并拉齐各类空间的回收站/删除生命周期（守 `C-11`；登录仍为必需，不新增免登录空间种类）；个人空间统一 `<Home>/projects/personal/` 与单一 `listPartitions({ includePersonal? })`；删 `regenerable_demo` 降为普通模板新建项目；6 个遗留插件迁出 `molis-work.db` 进独立分库，合并唯一 `PartitionPluginHost`，`shelf` 归纯平台撤 `HomePluginHost`。 |
| **2. 数据对象 / 存储 / 索引重叠（5 P0）** | `D2-01` Artifact 与 ProcessItem 100% 同构 4 表双分；`D2-02` 6 套平行 CAS 文件池与自写 GC；`D2-03` 7 套对象引用类型（3,540L 胶水）；`D2-04` `knowledge.db` 第二套 FTS5 与双源 Overview 表；`D2-05` `context_edges` 三库伪造复用与 `runtime_context_bindings` 缺 `project_id`（协同 P1：`D2-06` `memory.db` 9→≤3 表、`D2-07` 撤 `horizontal/evidence`、`D2-08` Shelf 切统一 CAS） | `113-4`, `113-5`, `113-6` | 合并为唯一 `artifacts` + `artifact_versions`（加 `visibility IN ('library','internal')`）；`packages/storage` 唯一 Home CAS（`sealed: boolean` 兼顾 `C-02`）；唯一规范引用 `EntityRef`；删 `knowledge.db` 并入 `search.db` 且全插件统一 `molis_overview_rows`；`runtime_context_bindings` 直加 `project_id`，`placement`+`assistant-relations` 合并扁平 `home_relations`。 |
| **3. 架构分层 / 注册 / 内部网关（5 P0）** | `D3-01` `modules/` vs `horizontal/` 人为双层 + 107KB 历史迁移脚本 + 微包与 `contextual.ts`；`D3-02` 单 Home 69 存储入口（27 SQLite + 16 JSON + 3 `.lock.sqlite` + 5 MCP JSON）；`D3-03` 160 条动态哈希 `sdk.artifacts.plugin-install-<hash>.*`；`D3-04` 6 条平行 `/api/internal/*` 网关与 MCP 3 路分流；`D3-05` 9 套重叠内置组件/表面注册表（协同 P1：`D3-06` 合并 `system-skills`/`plugins/content`、`D3-07` 动作前缀收整） | `113-2`, `113-3`, `113-4`, `113-5`, `113-6` | 清理 107KB 边界脚本历史迁移扫并合并内部平台服务逻辑层（保留公开 SDK 隔离）；Home 平台存储收敛为 **4 块**（`home.db` / `search.db` / `observation.db` / `blobs/`+`security/`+`agent-runtime/`）；以唯一 `system.artifacts` 取代 160 条哈希动作；6 条内部网关合一 `/api/internal/action-service`；9 套注册表收口为「插件目录 + `HostSurfaceDescriptor`」。 |
| **4. 主体 / 动作 / 调度 / 权限（4 P0）** | `D4-01` 12+ 主体枚举、脆弱字符串前缀与 9 处口径不一 `isPerson`；`D4-02` 4 重动作效应 + 按能力名正则猜不可逆（W1-d 已删） + 重复只读开关 + 4 套 Offer；`D4-03` 双审查信封与 5 份死权限/委托合同；`D4-04` 定时/到期/提醒/计划运行 4 套并行子系统（协同 P1：`D4-05` 输入来源拼写与观测类收口） | `113-3`, `113-4`, `113-5` | `ActionCallContext` 统一由 Host 签发 `principal: CallPrincipal` + 唯一 `isDirectHuman()`；单一必填 `effect: EffectClass` 取代正则猜测；收口双审查信封并删 5 份死合同；4 套调度系统合一为 `home.db` 单表 `scheduled_entries`/`scheduled_runs`（取消 1 分钟全量轮询）。 |
| **5. 外部服务 / MCP / 连接器 / 模型（6 P0）** | `D5-01` 双套出站 MCP Client + 3 套 `stdio` 启动器 + 5 份 MCP JSON；`D5-02` 空壳 `ConnectorHost` 与 `local-host` 82 个 `connector-*.ts`；`D5-03` 僵尸 `ConnectorAuthKind`（含硬编码 `"feishu"`）+ 5 套认证枚举 + 3×2 OAuth；`D5-04` 581L 自研多生态包管理器 + 4 套 `PATH` 探测 + 35 项空占位表；`D5-05` AnySearch 单查冷启 `:memory:` SQLite + SEL；`D5-06` 模型 3 套孤岛（`image-api` 强迫重输 Key + 缺 Ollama 无密钥档）（协同 P1：`D5-07` 合并 4 个官方集成包、`D5-08` `typesafe` 并入模型供应商） | `113-5`, `113-6` | 唯一出站 MCP Client 引擎与单表 `connector_protocols`（删 4 份出站 JSON）；删空壳 `ConnectorHost` 并收拢 82 个碎片文件为 5–8 个模块；统一 `ConnectorMethodKind` 并合并 Device Code；废除 581L 包管理器改探测复用本机 CLI + 唯一 `resolveLocalExecutable()`；AnySearch 降为标准 `WebSearchDriver`；`image-api`/`typesafe` 并入统一 `ModelProviderRecord(capabilities, auth_mode)`。 |
| **6. UI / 壳层 / 首页 / 聊天 / 设置（5 P0）** | `D6-01` 病毒式 `?desktop=1` 穿透 17 文件 + 全页正则改 `href` + 首屏 `location.replace` 重载；`D6-02` 单侧栏 4 种传输 + `dualStageOwner` 双重 Stage；`D6-03` 两套平行项目首页引擎（`surfaces` 4,002L vs `home` 1,693L + `home-pages.db`）；`D6-04` 5 套聊天管线 4 处重复造轮子（~35,000L）；`D6-05` 7+ 层设置 + 10+ 散落存储/3 `.lock.sqlite` + `/settings` vs `/capabilities` 双根（协同 P1：`D6-06` 去 WebView 替 Rust 轮询中继、`D6-07` 6 套 `surface`/`slot` 碰撞、`D6-08` 砍半 `shell-page-exceptions` 至 ≤10） | `113-6` | 彻底删 `?desktop=1` 改 Tauri `initialization_script` 注入 `nativeDesktop`；侧栏收为 2 传输并删 `dualStageOwner`；两套项目首页二合一为单一声明式布局首页引擎（AI 只输出布局 JSON，撤 `home-pages.db`）；5 套聊天共用 1 套 `molisComposer` + 1 套 `EventSource` SSE + 1 套压缩附件 + 1 套服务端 `renderRichText`；设置收为 `Device`/`Home`/`Project` 3 层并废 `/capabilities` 双根与 302 弹跳。 |

#### B. 上游 Molis Prologue 12 项 P0 不必要区分（全部合入 `113-7`）

- **`PS-01`**（删供应链强制 digest/40 位 SHA/`SKILL_SCAN_REJECTED` 硬拒与 3 份签名需求文档）
- **`PS-02`**（统一 `PackageSource` 删 `"app-embedded"` vs `"pinned"`、统一工具贡献形态、瘦身未接线 `plugin/` 目录与安装器重复）
- **`PS-04`**（收敛 `preset`/`disable[]`/`SLOT_NAMES` 三套装配开关，删死参数 `disable[]` 与双检）
- **`PS-05`**（收敛 6 套策略/姿态/模式网格：`AgentMode` 4→2 `read-only`/`build`、`ApprovalPolicy` 合一、`RuleEffect` 5→3、删 Rust `HostGrants`）
- **`PS-06`**（`EffectKind` 5→3 `safe-read`/`mutate-local`/`mutate-external` 消除严重度矛盾 + 单一 `subjectOf?(args)` 取代 `gate`/`OWNER_TOOL_ASK`）
- **`PS-07`**（6 类工具与 5 份硬编码子名单 + 永久 `tombstoned` → 唯一 `ToolRegistry`）
- **`PS-08`**（删互斥 3 档 `workspace: "required"|"app"|"none"` 改可选 `rootRef`）
- **`PS-09`**（删独立 `node-headless.ts` 类、统一 `NodeStorage`/`TauriStorage` 单一 SQLite WAL 删 `memoryStorageFormat: "indexed-v1"` 双格式、1:1 同步 Rust `prologue-host-contract` 与 `ModelAuthScheme`、拉齐 `MemoryHost`）
- **`PS-11`**（`memory/` 34 文件双表合一为 `status: "candidate"|"active"|"disabled"`［合并 `paused`+`disabled`，严守模型禁自批］、7→3 动作、8→1 回调、合并 `AgentStartInput.memory`）
- **`PS-12`**（去重 `ObjectiveCondition`/`AcceptanceRule`、移出内核硬编码 `"goal"`/`"task"`、解绑零消费 `goals`）
- **`PS-13`**（简化 `Resource`/`Attachment`/`AppData`/`Artifact`/`Character`/`Source` 重叠分类，创建即用）
- **`PS-14`**（随 `A-01` 同步清除 25 个 `acknowledge-inputs` 死枚举、删 0 消费 `session/core/intervene.ts`、瘦身 `EnvelopeKind` 7→3）
*(同步顺手整合 4 项 P1：`PS-03` 派生 `SkillShape`、`PS-10` 简化 `ToolIdempotency` 与合并 `spawnProcess`、`PS-15` 退 `cloud-sandbox` 桩与 `FunctionPhase` 账本/`StructuredMode: "auto"`、`PS-16` 合并 Context 来源枚举与内存 `ScopedStorage` 支撑 ephemeral 会话。)*

### 5.2 二轮端到端深度审查十大 P0 病灶与 `D-08` 六阶段重设计

1. **十大 P0 病灶延续收口（`113-3`/`113-5`/`113-6`/`113-7`）**：
   - 永久死锁与无核销自砖（`J6-01` Git pre-commit 永锁、`J8-01` 聊天续话 `commit_held`、`ACC-01`/`ACC-02` 刷 Token 砖化与 30s 登出栅栏、`PC-10`/`PC-26`/`MEM-02` SQLite `"3.51.3"`/120 Opcode 与 7 字段 `stat` 变砖、Prologue 6 大单向死锁）；
   - 10+ 处付费 LLM 后快照/哈希弃果清零；跨协议切模型（`AH-25`）与双端微小硬顶放宽（`T-01`/`HP-18`/`HP-26`/`HP-27`/`DSK-16`/`DSK-20`/`AH-11/12/14`/`MEM-01`）；
   - 双仓 12 套宽正则误杀正常开发文本与 SQL 清零；Worktree 6 重死锁与终端剥研发 env 修复；
   - 20 原生插件/宿主/工作台/桌面高频缺陷（`quota.ts:5` 硬断言、`isCompletionReport`、`risk` 仅搜 `goal`、`diff` 拒同项双目录、`cognia` `.git` 计数、`pages` `/` 偷删字、`feed` 永久墓碑、`LH-02/03/08/18`、`WB-05`、`DSK-02/03/06/12/19/22`）及 9 项端到端业务流修补（`J1-03`/`J2-06`/`J6-04`/`J7-06`/`J8-03`/`J8-04`/`J9-06`/`J10-03`/`J10-06`）。
2. **`D-08` 插件全生命周期治理六阶段彻底重设计（`113-5`，对齐插件大一统）**：

| 阶段 | 拆除的运行期痛点 | 唯一保留的 Bucket C 底线 | 重设计终态（100% 统一插件协议） |
| --- | --- | --- | --- |
| **1. Studio 创作** | 129 文件 14,496L + 4.14MB 刚性审讯机（10 阶段瀑布、`3N+2` Seatbelt `tsc`、Jev 仲裁、11 组件 JSON 树、双遍 Chrome 9 图锁、三语全等强制、380 份锁死回放） | 仅 2 条硬底线：禁 npm lifecycle `scripts`、防 `../` 目录逃逸（`C-03`/`C-10`） | **重塑为特化 Coding Agent（§5.5）**：复用 Prologue 循环直写标准 `PluginDefinition` TS/HTML/CSS ＋ 用户可配 **Advanced Settings** 注入 Prompt（纯软指引）＋ 临时分库/`ExtensionHost`/实时 `srcdoc` 预览 **Isolated Test Sandbox**，一键安装始终可用 |
| **2. 清单与打包** | `parsePluginManifest` 运行期 30+ 风格校验；Ed25519 签验；`manifest.version`/SemVer/`sameJson`；语言包封 `'`/`&` | 基本结构防崩、无 `../` 逃逸（**零签名、零版本**） | 30+ 校验前移 `molis-plugin check` 与 Studio Advanced Settings；运行期极简 Postel 加载（唯一 `plugin_uuid` + 允许同名）+ 渲染层 `escapeHtml` |
| **3. 安装与权限** | 本机包 6 跳验签 + 发布者 pin/吊销 + 15m TTL + 9 处卸载清权 + `hostBuildGrants` 双标 + 4 层跨插件门/25+ 微权 | `UnifiedPermissionService` 只守 Bucket C `C-02..C-09`/`C-11`；随时手动撤权（`C-09`） | 所有插件统一 1 步安装/启用（仅展示层可选 `official` 标签），权限按 `plugin:<uuid>` 长期持久化（卸载重装零弹窗自动延续），同分区已启用插件与平台能力互调默认放行（`via: "scope_default"`） |
| **4. 升级与迁移** | 8 个插件升级/回滚文件、`upgrades[]` SQL 词禁、减权反致升级失败、`quarantined` 禁升/禁导 | `C-09` 手动停用立即断权、`C-12` 最小开库保护 | **升级 = 新插件（新 UUID）**（本人改自己做的除外，[决定 150](../post-anticorruption-roadmap/reference/decisions.md#decision-150)）；普通插件零版本/零迁移代码；仅当新插件声明 `supersedes: <旧 uuid>` 时提供轻量可选迁移工具包（受控只读旧分库 + 可选一键继承旧权限），旧库自然留作备份 |
| **5. 扩展进程与独立分库** | SQLite `"3.51.3"`/120 Opcode/禁 `VIEW`·`TRIGGER`·CTE·FTS5；独立 SQL 子进程+50ms 轮询；60s CPU/3s SQL/1,000 行 `SIGKILL`；macOS-only Seatbelt；`databases.project` 双宿主；沙箱 7 大反模式（`A-44..46`/`A-67`） | `C-02` 密钥隔离、`C-04` SSRF、`C-10` 单扩展进程与独立分库互不越库 | 全员独立分库 `<partition>/libraries/<uuid>.db`（`WAL + NORMAL` + 懒打开，仅禁 `ATTACH`/`LOAD_EXTENSION`）+ 唯一 `PartitionPluginHost` + 统一单 `ExtensionHost` 扩展进程（~50MB、全平台一致，严禁搬入 `A-44..46`/`A-67` 反模式） |
| **6. 页面与 SDK 服务** | 30m 强制 403 + `grantText` + 500ms 吞点 + 404 KiB `pty-client.js` 盲注 + 6 全局 DOM 劫持（`A-01`/`02`）；`offersSources: !framed`（`A-12`）；14 插件 80+ 非核心 `required:true`；3 套分裂 UI 渲染轨 | `C-01` 回环/CSRF、`C-05` XSS、`C-10` 统一 `srcdoc` iframe 隔离 | 迁 `goals` 入 `clientFactory`，**全员插件 100% 统一按需懒加载 `srcdoc` iframe**（无限分屏仅挂可见 N 格，零全局 DOM 劫持），创作台/外部插件共享同一完整前端渲染能力 |

### 5.3 `D-16` 12 类用户自有资产一步直存清零清单（`113-6`）

第 113 批 A2 的角色与记忆验收补充如下。

- **A2-M1**　记忆编辑、撤销和批量管理只向本人入口开放。宿主用统一权限服务核对每条目标记忆的 `asset:edit:memory:<id>`，撤销从原收据取目标。未获授权的调用不改变正文、版本、状态或变动记录。本人单次保存后可撤销，已到期记忆的续期（MEM-15）除外。续期立即生效，历史记录本人和所选新期限。锁定 SDK 只接受未来期限，因此续期返回 `undoable: false`。D-18 保留助理依据本人原话新增记忆，替换指定旧正文须经本人认可，目标和新正文共同区分纠正建议；插件私有保存只写自己的命名空间。
- **A2-M2**　历史和变动记录从可信调用上下文记录实际执行者，插件保留 UUID。认可来源与执行者分别记录，撤销保留原执行者和撤销人。
- **A2-ROLE**　添加项目成员须核对原角色的编辑权。宿主按角色动作声明的副作用类别核权。选中角色的指令在基础与执行角色之后、项目与任务以及回复语言之前，有独立的组装位置。

全部 12 类用户自有资产统一改为**一步直存秒生效（行动即授权）＋ 一键撤销 Toast**，清零 11 处 `window.confirm` 与全屏 `inert`：
① 判断规则（去草稿/发布双轨、保存即生效只留最新版，直接编辑/删除，试跑可选不再是生效前置，删 `client-keep.ts`）；② 技能（轻量文件夹直导直编，兼容连字符/多行 YAML/软链，去签名/LLM 回放/先删 `preview_id`/工坊 CAS 反锁）；③ 提示词（面向用户的全开放覆写，删 `prompt-sections.ts` 正则锁；不面向用户的内部提示词不在设置里展示，见 §5.9）；④ 角色（删三套 CAS，缺 1 工具不禁用整角色）；⑤ 项目指导（去必填 `reason`）；⑥ 记忆（去两步 `preview→apply` 与 7 下拉矩阵）；⑦ 项目与目录（去建项强勾 `user_confirmed` 与裸 `confirm()`）；⑧ 模型与连接器（去保存强联网探活、8 位密钥拦与 Key 死绑 `base_url.origin`）；⑨ AI 首页（并入单一声明式布局首页引擎，删 `home-page-merge.ts`）；⑩ 皮肤与外观（删 328 行 `appearance-sync.ts`，一点生效＋一键恢复默认）；⑪ 知识库/会话/工作记录（直存直删免多步确认）；⑫ 插件管理（删发布者信任区、8+ 红色警告框与连点 409）。

### 5.4 不干涉原则（Non-Interference Principle）与全栈越权清理底账（`A-01..70` / `BP-01..364` / `BM-01..1346`）

平台运行期**严禁越俎代庖**——在 Bucket C `C-01..C-12` 与 `UnifiedPermissionService`（含域内 `scope_default`）之外，**平台不干涉插件的使用过程/行为/决定/表现，插件与平台模块不替用户做判断**。经全仓源码逐文件核验，将以下三类高频越权干涉精准并入 `113-3` ～ `113-8` 批量拆除：

1. **Category A — 平台越权干涉插件（`A-01` ～ `A-70`，重点防回流至 A1 `ExtensionHost` / A2 `srcdoc` / `PartitionPluginHost`）**：
   - **前端/渲染/路由与文案（`113-5`）**：拆除 6 套自动注入 iframe 的全局 DOM/滚轮/焦点劫持脚本与 760px 触控强覆盖（`A-01`/`A-02`）；拆除 `offersSources: !framed` 剥夺内嵌数据源发现（`A-12`）；修 `/^[a-z]/` 正则破坏数字开头 `plugin_uuid` 路由（`A-16`，深链仅守 `C-03`）；删 `refuseSharedTextPrefix` 共享文案前缀禁令（`A-22`）；放开 `GET` SSE 与 MIME 封闭白名单（`A-31`）；删 25+ 处 `SANDBOX_NOT_GIVEN` 与 `host_plugin` 不平权点位（`A-66`）。
   - **动作/SQL/存储/网络与 AI（`113-3` / `113-4` / `113-5`）**：拆除 4 层 `query` 纯洁性封杀 GraphQL/RPC `POST`、模型调用与缓存写（`A-29`）；**拆除后台任务状态查询强制 `cost === 'none'` 导致任何查外部 API 进度的后台任务直接触发吊销并停掉整个插件，以及 `background.keep()` `SWEEP_MS = 200` 强校验轮询器（`A-30`，`113-5`）**；删 `RELATIVE_DAYS` 脆正则强改（`A-36`）；**严禁向 `PartitionPluginHost`/`ExtensionHost` 搬入** SQLite DDL 禁令（`VIEW`/`TRIGGER`/FTS5/CTE）、首词正则误杀 `REPLACE INTO`/写 CTE、3s 事务 `SIGKILL` 与 1,000 行返回硬拒（`A-44`/`45`/`46`）以及沙箱 7 大反模式（200ms `/bin/ps`、Homebrew Cellar `.dylib` 封闭白名单、`RateBudget`、`outcome.uncertain` 毒化等，`A-67`）；补清 3 处遗漏的 `100000000` 客户端同步上限（`A-49`）、`owner_files` 满 1,001 条永久锁死（`A-50`）与明文禁止导出第三方插件分库（`A-52`）；拆除代理禁 `gzip`/3xx/非 443 端口/系统代理、34 家 SaaS + 9 家 OAuth 封闭白名单与 `isPluginConnectionRecordKey` 禁 `/`/`:` 封杀 `owner/repo`（`A-54`/`55`）；拆除 AST 字面量提示词锁、非 Anthropic 模型合同层拒 `thinking`、6 处额外付费 AI/生图弃果门（含 `image.ts:186` 分块 `drop()`）、强制先去设置手动生图才放权、插件 Agent 遇 `awaiting-input` 即杀与敏捷斐波那契故事点硬锁（`A-58` ～ `A-63`）。
2. **Category B-1 — 20 个原生插件越权替用户做判断（`BP-01` ～ `BP-364`，`113-6`）**：
   - 清零 10+ 插件付费 LLM/生图后因脆模板或 1 键击漂移静默毁果（`coding`/`cognia`/`dataset`/`feed`/`images`/`inbox`/`issues`/`pages`/`todo`）；拆除极端状态锁与反人性只读冻结（`goals` 8 重门禁拒手动完成与回收站恢复必填理由、`risk` 单子动作 403 整页永久只读、`workflows` 停死无续跑、`work-brief` 单待定项锁整份保存、`cognia` 导入资料永久只读）；拆除静默删数据与秘密截断（`pages` 切标签静默删空白文档、`feed` 5+ 资料丢弃 100% 资料、`goals` 静默丢 <4 字步骤、`schedule` 7 天硬删错过提醒、`todo` 48h 丢提醒、`workflows` >20KB 整块替换）；拆除误杀正则与人为阻滞（`goals` `\bon[a-z]+\s*=` 误杀 `"once = 1"`、`coding`/`git` 将 Markdown `=======` 判为冲突标记、`goals` 220ms 人为点击延迟、17 插件各自硬编码 100MB 同步锁）。
3. **Category B-2 — 模块、横向服务、工作台与本地宿主越权替用户做判断（`BM-01` ～ `BM-1346`，`113-3` / `113-6` / `113-8`）**：
   - **高危止血（`113-3`）**：删除 `apps/local-host/src/computer/task-outcome.ts` 将已完成桌面轮次无条件改判 `failed`（`BM-1166`）；删除并发 `updated_at` 变动丢弃一次性 OAuth Refresh Token 永久砖化连接（`BM-1117`）；拆除 Work 侧隐藏版 A4 熔断器（`prologue-questions.ts`/`prologue-run.ts:619` 累计 2 次 `TOOL_ARGUMENTS_INVALID` 强杀整条在途 Run，`BM-227`/`252`）；修复 `overlaps()` 自我封杀 `.worktrees/` 与 `.claude/worktrees/` 及子代理主工作区编辑禁令（`BM-165`/`266`）；修复浏览器 `key()` 破坏 `Enter`/`Space` 与 SPA 重渲染焦点（`BM-1145`/`1146`）。
   - **工作台与全栈松绑（`113-6`）**：修复工作台 `PLUGIN_TAB_ICON` 白名单吞噬所有第三方/Studio 插件深链与 `collapsePluginStage` 篡改插件 DOM（`BM-857`/`858`）；修复工作记录页硬编码 `< 120` 天隐藏保存钮导致 `D-64` 90 天默认值根本无法保存（`BM-720`）；修复工作台硬灰掉所有非 Anthropic 模型的 Thinking 下拉（`BM-526`）；移除 15 分钟空闲强切用户对话（`BM-780`）、写批注禁用同意钮（`BM-755`）、600ms 自动保存抬高 `revision` 毁掉多轮试跑（`BM-693`）、超 4 分屏静默销毁隐藏 iframe（`BM-830`）与标签布局多 1 字段清空全部已保存工作区（`BM-569`）；清零 9 处额外付费 LLM 弃果陷阱（`draft-turns`/`organize`/`plugin-builder`/`context-onboarding-service`/`memory-extractor`）、记忆 0.85 二元重合自动盲删与窄正则误杀（`BM-282..313`）、会话 4 MiB 蒸发与路径含 `"auth"` 隐藏（`BM-323..329`）、置物架隐藏存资料与私插免责声明头（`BM-59..67`）以及局域网 HTTP Ollama / Azure `?api-version=` 封杀（`BM-1084`）。

### 5.5 插件创作台（Plugin Studio）彻底重塑为「特殊形态的 Coding Agent」（`113-5` & `113-8`，`STUDIO-01..STUDIO-24` 清零）

彻底淘汰当前 **129 文件 · 14,496 LOC ＋ 4.14 MB 锁死回放夹具**的「10 阶段封闭 JSON-DSL 审讯机」（`STUDIO-01..STUDIO-24`：含 `agent-workflow.ts` 10 阶段瀑布、`agent-authoring.ts` 专有 DSL 展开、`horizontal/agent-host/src/adapters/plugin-builder.ts` 323L 阉割适配器、Jev 组件仲裁、`build-checks.ts` `3N+2` 次 macOS Seatbelt 重检、双遍无头 Chrome 9 图 `2px` 溢出锁、`packages/design-system/src/plugin-{component,presentation,surface}*` 15 文件 2,757L 封闭 11 组件 JSON 树渲染器、以及 `scripts/studio-replay*` + `tests/fixtures/studio-replay/` 380 份历史拒单锁死回放棘轮），以 **~1,500–2,000 LOC（净减 ~12,500+ LOC ＋ 4.14 MB）** 重塑为三大支柱：

1. **支柱一：特化 Coding Agent（复用同一条 Prologue Agent Loop，零重复造核）**：
   - 支持多轮自由对话、随时打断追问与统一 `ask-user`（自然根治 `BL-245`），在隔离插件工作区 `<studio-workspace>/<build_uuid>/` 使用标准 Coding 工具直接编写与 20 个官方内置插件 **100% 同构**的标准文件：`manifest.json`（唯一 `plugin_uuid`、展示名、声明式元数据——零版本号、零签名、零 `output_schema`/闭集锁）、`src/index.ts`（标准 `PluginDefinition` 跑统一 A1 `ExtensionHost`）、`src/client.ts` / HTML / CSS（跑统一 A2 `srcdoc` iframe，自由使用现代 CSS/SVG/Canvas 与可选设计系统令牌，彻底告别 11 组件 JSON 树）、`locales/*.json`（默认仅当前单语）与 `tests/*.test.ts`。
   - 打包/安装边界仅保留 **2 条 `C-10` 硬安全底线**：① 禁 npm lifecycle `scripts`；② 防 `../` 目录逃逸（`C-03`）。其余一切工程/UI/SQL/状态机/测试标准全走支柱二软指引与支柱三沙箱反馈。
2. **支柱二：Advanced Settings（`PluginStudioAdvancedSettings` — 用户可配开发标准直接注入 Builder System Prompt）**：
   - 在 Studio 侧栏/抽屉提供透明、结构化、每一项皆可开关与覆写的开发标准配置（持久化至轻配置）：① **代码与 SQL 质量**（建议索引与分页、长耗时响应 `AbortSignal`、可选能力降级、自愿按需状态机 `"off" | "when-needed" | "strict"`）；② **界面与体验**（可选 Molis 语义 CSS 变量与暗黑适配、窄分屏响应、无障碍基础、明确允许插件保留独特视觉风格）；③ **语言与文案**（默认 `"current-only"`，按需选多语与温和语气）；④ **沙箱自测深度**（`esbuild` + `ExtensionHost` 冒烟、核心路径单测、按需交互预览自检且不强求本机 Chrome）；⑤ **Agent 偏好**（默认继承工作台模型或按次覆盖、Thinking 档位、`maxTurns` 默认 40 可调高）；⑥ **平台协作 Manifest 适配（`platformIntegration`）**（`manifestCapabilities` 按需选用 `S01..S22` 标准 Opt-In 块、`refreshDiscipline` 声明自身 `refresh` 策略＋实现 `refresh` 动作/`host.onRefresh`/精准作用域 `invalidate`、`paginationAndStreaming` 列表游标分页＋大对象走流式/`BlobHandle`＋CSS 视觉裁剪零数据截断，详见 §5.7）；⑦ **`customInstructions`**（用户自由补充规则，优先级最高）。
   - 每轮启动通过 `renderStudioStandardsPrompt(settings)` 序列化为 Markdown 段直接注入 Plugin Builder System Prompt——**纯软指引，宿主永不悄悄硬拒、永不删掉 Agent 写好的代码、永不因某条软标准未满足而锁死预览或安装**。
3. **支柱三：Isolated Test Sandbox（隔离测试沙箱 ＋ 实时 `srcdoc` 交互预览 ＋ 用户始终可安装）**：
   - 复用 A1 `ExtensionHost` + A2 `srcdoc` iframe（零第二套运行时！），为每个构建分配独立临时分区目录 `<tmp>/studio-sandbox/<build_uuid>/`（临时分库 `libraries/<plugin_uuid>.db` + 临时 `owner_files/` + 内存临时权限放行集，绝不污染真实项目与真实 Home）。
   - 提供 4 个极简沙箱工具供 Coding Agent 自主迭代闭环：`sandbox_build`（毫秒级 `esbuild`，零 Seatbelt）、`sandbox_test`（真实临时 `ExtensionHost` 加载启停与跑单测，返回完整 stdout/stderr/栈跟踪）、`sandbox_invoke` / `sandbox_reset`（发真实 action/HTTP 路由验证 SQLite 读写、模拟平台发起统一 `refresh` 动作、校验分页游标与精准 `invalidate` 推送及清库重测）、`sandbox_preview`（刷新右侧真实可交互 `srcdoc` iframe 实时预览窗，直接验证卡片刷新与深链跳转）。
   - 用户亲自在右侧实时体验后，点击**始终可用的一键「安装到当前项目 / 安装到 Home」**（同 `plugin_uuid` 原地覆盖保留原分库与永久权限；任何 L2 警告只清晰展示、绝不阻断用户安装决定）。**2026-11-29 [决定 71](../post-anticorruption-roadmap/reference/decisions.md#decision-71) 修正**：同 `plugin_uuid` 原地覆盖只适用于同一份草稿反复试装；从已装插件点「修改」起一个新插件（新 `plugin_uuid`、新库，迁移在沙箱用旧数据副本跑过才装，安装时问一次是否停用旧插件）；**2026-12-30 [决定 150](../post-anticorruption-roadmap/reference/decisions.md#decision-150) 再改**：从已装插件点「改一改」也是同一个 `plugin_uuid`、同一个库，旧表不动、旁边建新表抄过去，没有旧插件要停用；草稿与插件归个人，安装时选装进哪个项目或个人空间，细节见 [114](../post-anticorruption-roadmap/reference/batches/114.md)。

### 5.6 终检补盲清单（`BLIND-01` ～ `BLIND-28`，19 P0 + 8 P1，`BLIND-09` 已撤回）

经双仓端到端盲区复查（去重前述 Pass 1/Pass 2/大一统/不干涉条目，严守 12 条 Bucket C 安全底线与 5 项保留边界——尤其严格保留 `D-40` B 首次启动多步引导向导与桌面端二进制全屏更新确认页本体），以下 **28 项**真实用户体验盲区、跨批破坏隐患与遗漏代码膨胀精准并入 `113-4` ～ `113-8`（含 Prologue `113-7`）一并收口：

| 编号 | 级别 | 归属批次 | 精确源码位置与实证问题 | 终态修复方案 |
| :---: | :---: | :---: | :--- | :--- |
| **`BLIND-01`** | **P0** | `113-6` | `apps/desktop/adapters/tauri/src/web_service.rs:803-808` 拉起 `local-host` 时硬编码 `stdout/stderr(Stdio::null())`，启动失败或崩溃零日志可查。 | 重定向至 `~/.molis-work/logs/desktop-host.log`（轻量大小轮转如 2×5 MiB，守 `C-02` 零密钥），设置/托盘提供「打开日志目录」。 |
| **`BLIND-02`** | **P0** | `113-6` | `web_service.rs:797-802` + `runtime_env.rs` 仅从 login shell 读 `PATH`，Finder 启动丢失代理、企业 CA 与 `OLLAMA_HOST`。 | 扩展安全白名单采集 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY`/`NODE_EXTRA_CA_CERTS`/`SSL_CERT_FILE`/`OLLAMA_HOST`（守 `C-06` 严禁 `LD_*`/`DYLD_*`/`NODE_OPTIONS`/`*_SECRET`），并读 macOS 系统代理（`scutil --proxy`）兜底。 |
| **`BLIND-03`** | **P0** | `113-6` | `tauri.conf.json` 与 `main.rs:1019-1039` 未启用 WebView 缩放（`⌘+`/`⌘-`/`⌘0` 失效）且每次启动硬编码 `1180×760` 居中。 | 启用 `zoomHotkeysEnabled: true` 与菜单快捷键 `⌘+`/`⌘-`/`⌘0`；在 `config/desktop.json` 持久化记忆窗口位置、宽高（校验可见显示器内）、最大化状态与缩放级别。 |
| **`BLIND-04`** | **P0** | `113-6` | `apps/desktop/src-tauri/Cargo.toml` 与 `main.rs` 缺单实例互斥锁，二次打开导致双托盘、热键打架与剪贴板重复入架。 | 增加按 `MOLIS_WORK_HOME` 隔离的单实例锁（支持隔离 QA Home 并行测试），同 Home 二次启动自动激活并聚焦已运行主窗后静默退出。 |
| **`BLIND-05`** | **P0** | `113-6` | `external_links.rs` 拒绝 `mailto:`（与工作台前端 `plugin-frame/parent.ts:102-104` 放行矛盾）、非 macOS 打开外链直报错且同步 `.status()` 阻塞 IPC。 | 放行经严格格式校验的 `mailto:`（仍守 `C-03` 拦 `javascript:`/`file:`/`data:` 及带凭据 URL），改为异步 `.spawn()`，非 macOS 补齐 `xdg-open` / 系统 Shell 打开。 |
| **`BLIND-06`** | P1 | `113-6` | `main.rs:376-378,1223-1248` macOS Dock `Reopen` 忽略最小化与 `host_stopped`；原生全屏点关闭直接 `hide()` 触发黑屏空 Space Bug。 | `Reopen` 同步处理 `unminimize()` 与 `host_stopped` 自动拉起；`CloseRequested` 全屏时先 `set_fullscreen(false)` 等待过渡后再隐藏。 |
| **`BLIND-07`** | P1 | `113-6` | `main.rs:604-665` 选文件仅靠 Spotlight `mdfind` 且前端只显示文件名无父路径；`context_directories.rs` 锁死 `/onboarding` 且仅 1 个 `custom` 槽。 | 补齐宿主侧原生系统文件/目录选择器（`NSOpenPanel`，守 `C-03` 禁选 Home 敏感目录），搜索列表补充相对父路径；解除 `/onboarding` 路径与单 `custom` 槽限制。 |
| **`BLIND-08`** | P1 | `113-8` | Desktop Rust 遗留 `runtime.rs`/`host_port.rs` `schema_version != 1` 拒读、`native_language.rs` `deny_unknown_fields`、已退役 **Home 数据升级**等待态（`Started::Upgrading`/`UPGRADE_WAIT`），以及 `personal_session.rs`/`shelf_http.rs`/`web_service.rs` 3 套手写 `TcpStream` HTTP/1.1 栈。 | 同步 `SLIM-14` 移除 `schema_version != 1` 锁与 `deny_unknown_fields`，删除已退役的 Home 数据升级等待态（**严格保留 `D-40` B 桌面端二进制全屏更新确认页本体**），3 套 loopback HTTP 栈收口为 1 个共享模块。 |
| **`BLIND-09`** | 已撤回 | — | 原条目把登录前置当成盲区，提出「免登录离线一等空间」。**2026-11-29 用户裁决：登录仍为必需，本条撤回、不实施。** | 不做。登录页、`resident-account-connection.ts` 与 CLI/MCP 的登录前置保持现状；已登录后断网或登录过期不锁本机数据由 `BLIND-10` 负责。 |
| **`BLIND-10`** | **P0** | `113-6` | `horizontal/account/src/session-manager.ts` + `personal-account.ts:169,204` 离线令牌过期触发 `leaveOldPage()` 把整页 DOM `inert` 锁死踢回登录墙，且每次窗口 `focus` 轰炸 `/api/personal/status`（未配云端时持续 `503`）。 | 区分本机数据所有权与云端同步凭证：令牌过期或离线仅暂停同步并温和提示，**绝不锁死用户本机 SQLite 已打开空间**；`focus` 刷新加 ≥60s 冷却节流，离线/未配云端时零轮询、不返 `503`。 |
| **`BLIND-11`** | **P0** | `113-5` + `SRV` | Rust `server/src/sync/protocol.rs` 封闭 5 键强制 `publisher_id`/`publisher_signature`/`schema_version` 将被 `113-5` 打挂；`mod.rs:47-52` 每次写请求查 `sqlite_master` 逐字符校验触发器原文（`validate_schema`）；`changes.rs`/`quota.rs`/`blobs.rs` 3 处遗漏 `100000000` 硬编码。**2026-12-03 核对补两处**：`maintenance.rs:6,55-56,70-71` 把「项目目录」的命名空间写死成 `io.molis.work.module.projects.%` + `$[3]='projects'`（同一条件三遍），命名空间一换，删项目后的云端级联清理匹配 0 行且不报错；客户端 `modules/sync-replication/src/quota.ts:5` 要求 `limitBytes === 100000000` 才认，服务端配额一旦可配就把合法回应判成无效。 | 同步命名空间迁为 `{ plugin_uuid, collection_id }`，本端按已知字段读取，同步收到的未知字段原样保留并回传（§5.9 Q3）；删除写热路径 `validate_schema` 触发器文本比对（写请求与读请求同走 `check_schema` 缓存）；3 处 `100000000` 与 `524_288` 改为服务端环境/套餐可配（大对象走 blob），客户端只核配额是非负安全整数。**级联清理不认包名**：「哪个命名空间删行时连子数据一起清」由宿主登记同步集合时声明（插件 Manifest 不能自己申报，有拒绝用例），服务端按 `sync_policy` 里的声明连表；并有一条用真实客户端命名空间建行、删项目后子行被清的用例。命名空间这一刀与 `113-5`「插件只认 UUID」窗口同一个 PR 落地。 |
| **`BLIND-12`** | **P0** | `113-5` / `113-6` | `server/src/im/subjects.ts:13` 封闭 2 键 `ActionSubject` 校验（`length !== 2`）将拒收 `113-5` 的 `plugin_uuid`；`server/src/http.ts` 64 KiB 硬限过小且硬编码中文报错。 | `113-5` 仅校验必需 `kind`/`id` 并放行可选 `plugin_uuid` 及未知扩展字段；`113-6` 将 JSON 体限放宽至 2 MiB，统一返回稳定错误码由客户端三语转译。**2026-12-03 核对**：IM 服务端已改写成 Rust，`server/src/im/subjects.ts` 与 `server/src/http.ts` 已不存在；`server/src/im/threads.rs:40-41` 只要求 `subjects` 是数组，两键锁这一半已随改写结清。出口验收按现状核剩下一半（请求体上限、稳定错误码）。 |
| **`BLIND-13`** | **P0** | `113-5` | `tooling/plugin-cli`（`cli.ts`/`create.ts`）仍强制 5 参签名创建、4 个分裂 `pack-*` 命令、`--allow-unsigned-development` 与 `install --confirm` 干跑礼仪。 | 收拢为 4 条零仪式命令：`create <dir> [--name]`（自动 UUID、允许空目录）、`dev <dir>`（默认临时状态目录、免签名与手写权限表）、`pack <dir> [out]`、`install <dir-or-bundle> [project]`（支持源码目录和压缩包一步直装）。 |
| **`BLIND-14`** | **P0** | `113-4` / `113-6` | 外部 MCP（Claude Code/Cursor/Codex）接入繁琐：`private-work-context/src/project-setup.ts` 禁存 `workspace_default`、`mcp-authority.ts` 强迫重跑 `context_resolve`、`mcp-action-client.ts` 默认零动作权限。 | 恢复目录级默认项目映射（`workspace_default` 按 `cwd` 自动命中）；去手工 `context_resolve` 仪式改首调自动隐式解析；已启用本机 MCP 客户端按 `113-4` `scope_default` 默认继承同域读与安全写动作（仅 Bucket C 设门）。**以用户 2026-12-01 决定为准**（`SUP-03`）：外部工具关联进来的目录 AI 默认只读，本人开一次才能写；这里的「安全写动作」不含往目录里写文件。 |
| **`BLIND-15`** | P1 | `113-6` / `113-8` | `cli-install-service.ts` 要求 `service start/stop/restart --confirm`；CLI 残留已退役 `demo` / `home rollback` 与强制裸 `--db PATH` 的 `v1` 命令。 | `113-6` 去掉 `service start/stop/restart` `--confirm`；`113-8` 清理 `demo`/`home rollback` 死命令，`v1` 支持 `--project <id\|name>` 自动解析项目库。 |
| **`BLIND-16`** | **P0** | `113-6`（兼防 `113-5` 崩） | **严格保留 `D-40` B 多步引导向导本体下**，内部暗藏 3 处阻塞：`onboarding-model-slide.ts` 硬编码 `check_connection: true`、`thinking`/`prompt_cache: 'off'` 与必填 API Key；`web-context-onboarding.ts:91-97` `draftWords` 依赖 `grantText`/`installation_generation` 将在 `113-4`/`113-5` 崩溃；`context-onboarding.ts` 资料步不支持拖拽。 | 保留 `D-40` B 引导框架与视觉节奏，仅修内部：模型页改 `check_connection: false`（保存秒成＋显式测试钮）、继承默认 `thinking`/`prompt_cache`、支持无 Key 本地模型与「跳过」；`draftWords` 脱离 `grantText`/`installation_generation`；资料步骤补拖拽导入。 |
| **`BLIND-17`** | **P0** | `113-7` + `113-6` | `horizontal/agent-host/src/adapters/prologue-node.ts:150-160` 未向 `createNodeHost` 传 `network: { proxy, extraCaFile }`，且 Prologue `node-outbound.ts:196-228` `createOutboundTransport` 忽略 `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY` 与 `NODE_EXTRA_CA_CERTS`（与 `BLIND-02` 形成三层断链）。 | Prologue `createOutboundTransport` 自动读取 `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`/`NO_PROXY` 与 `NODE_EXTRA_CA_CERTS`/`SSL_CERT_FILE`（严守 `C-04` SSRF）；Molis Work `prologue-node.ts` 显式透传并与 `BLIND-02` 打通。 |
| **`BLIND-18`** | **P0** | `113-6` | `model-provider-templates.ts` 缺 Ollama/LM Studio/Gemini 模板；`model-provider-test.ts:44` 在 `api_key === ""` 时 `replaceAll("", "[凭据已隐藏]")` 逐字符毁坏报错，且测试连通临时起整套 Runtime/SQLite 耗时过重。 | 补齐 Ollama（`11434/v1`, `auth_mode: "none"`）、LM Studio（`1234/v1`, `auth_mode: "none"`）与 Gemini 模板；仅 `api_key.length > 0` 脱敏；连通测试改走轻量单次协议探针（配合 Prologue `runtimeProbeModel`），不启 SQLite/Agent Run。 |
| **`BLIND-19`** | **P0** | `113-7` + `113-6` | Prologue `openai-compatible.ts:48-50` 对 `o1`/`o3`/`o4-mini`/`GPT-5` 发 `max_tokens` 触发 HTTP 400 且未解析 OpenRouter `reasoning_details`；`anthropic-compatible.ts:140-142` 仅认 `adaptive` 拒 `budget_tokens`；`node-network.ts:683-700` HTTP 200 头后 `receivedBytes === 0` 断流未标 `retryable: true`。 | OpenAI 兼容层对推理模型自动发 `max_completion_tokens`（或遇 400 提示降级重试）并解析 `reasoning_details`；Anthropic 兼容层与 `web-model-settings.ts` 支持 `{ type: "enabled", budget_tokens }`（保留 `adaptive`）；`node-network.ts` 0 字节断流置 `record.retryable = true`（已吐字节严守不重发）。 |
| **`BLIND-20`** | **P0** | `113-6` | `apps/workbench/src/scripts/client/assistant-attachments.ts:17-28,70-72` 存在 macOS WKWebView 空 MIME 拒收 `.png`/`.jpg` 真 Bug、单图 5 MB 硬拒（后端支持 32 MB）、拒 `.heic`/`.xlsx`/`.pptx`、纯文本 400 KB 硬拒、单轮仅 5 文件/4 图。 | `file.type === ""` 按扩展名推断 MIME；超 5 MB 大图及 `.heic` 前端 Canvas 等比压缩/转码（或提上限至 20 MB）；超 400 KB 文本落盘为对话附件由模型分段读取；补 `.xlsx`/`.pptx`，放宽单轮上限至 20 文件/16 图并与后端对齐。 |
| **`BLIND-21`** | **P0** | `113-6`（配 `113-5` A2） | 全局搜索（`⌘K`）在首页只搜 `"personal"` 且 `openSearchHit` 拒开其他项目命中；`global-search.ts:271` 读 `frame.contentDocument` 在全员 `srcdoc` iframe（`origin === "null"`）永远为 `null` 导致无法高亮滚动定位。 | 为用户本人主动 `⌘K` 新增「全部工作区（当前账号全部项目）」范围并支持跨项目直达跳转（严守 `C-11` 跨账号隔离，绝不改变 `D-13` B 个人助理可见边界）；经 `MessagePort` 新增 `{ type: "locate-text", text }` 在 `srcdoc` 帧内完成滚动与高亮。 |
| **`BLIND-22`** | P1 | `113-5` / `113-6` | `plugin-frame/{clipboard,native-files,file-picker,parent}.ts` 依赖父窗 `navigator.userActivation.isActive` 在 macOS WKWebView 跨 `srcdoc` 偶发失灵；`PROJECT_JUMP_COOLDOWN_MS = 5000` 静默吞回跳。 | 宿主注入子帧运行时在真实 `event.isTrusted` 交互中签发短暂（~5s）单次交互凭证随 `MessagePort` 递交；切项目防抖 5000ms→500ms 并在抑制时轻提示。 |
| **`BLIND-23`** | P1 | `113-6` | `plugin-frame/parent.ts:292-307` 每可见 `srcdoc` 帧每 1.5s 无限 HTTP 轮询 `/view-revision`；`plugin-frame/navigation.ts` 漏转发 `⌥[`、`⌥L`、`⌘W`、`⌘1..9`、`⌘,`。 | 将 `/view-revision` 轮询改为复用外壳 SSE 广播（衔接 `B-09`）；补齐快捷键转发白名单（保留终端/输入框豁免）。 |
| **`BLIND-24`** | **P0** | `113-5` | `apps/local-host/src/signed-role-installations.ts` 强查 `HomeConsentLedger`/`publisher_signature`/`pinned`/`installation_generation`、`assistant-composer.ts` 硬带版本/签名字段，未纳入去签名清单将导致角色模板静默消失。 | 整删 `signed-role-installations.ts` 签名固定层，直接按当前运行插件 `plugin_uuid` + `role_id` 发现角色模板；清理 `assistant-composer.ts` 冗余版本/签名字段。 |
| **`BLIND-25`** | **P0** | `113-8` | 本机接续的 `modules/local-collab/src/continuity/service.ts` 调用 `states.read` 时依赖 `goal_ids` 和 `goal_id`。项目讨论另有一套前端 `packages/im-ui/`（33 文件 2,924L）。 | 清除接续链对 Goals 的专用调用及宿主 `continuity-{admin,gateway}.ts` 中因此失去调用方的代码。`apps/server/` 继续提供本机服务启动器，`server/` 继续提供云端个人同步和团队讨论。项目讨论前端并入 `D6-04` 统一聊天底座后裁撤独立 `packages/im-ui/` 包。 |
| **`BLIND-26`** | **P0** | `113-6` / `113-8` | 开发/CI 评测引擎 `horizontal/evaluation/`（2,841L）常驻注入每位普通用户的生产 `local-host` 与 Home SQLite 启动热路径。 | 从默认生产 `local-host` 启动热路径解耦，改为仅在评测脚本、`MOLIS_WORK_ENABLE_EVALUATION=1` 或打开「设置 › 评测」时按需懒挂载；普通生产 Home 零常驻内存、零默认建评测库。 |
| **`BLIND-27`** | P1 | `113-6` / `113-8` | `packages/design-system` 生产包内混装 5,488L（36 文件）开发态 `/__ui/catalog` 展板代码与 1,969L 层叠式 `craft-finish-*.ts` 覆盖样式。 | **完整保留开发期 `/__ui/catalog` 展板体验**，将其拆到 dev-only 子包/按需子入口从生产桌面端构建剥离；逐步将 `craft-finish-*.ts` 合并回组件基础样式。 |
| **`BLIND-28`** | P1 | `113-6` / `113-8` | `apps/local-host/src/automation-recommendations.ts:89-90` 项目启用 ≥2 个文档插件时硬拒保存报告；5 个 200–700L 单消费者微包（`automation-recommender`/`kit`/`person-settings`/`context-ledger`/`attention-resumption`）抬高构建与认知成本。 | `113-6` 修复多文档插件硬拒（优先默认文档插件或给选择器）；`113-8` 将这批单消费者微包按领域内聚合并进宿主核心或对应平台服务。 |

### 5.7 平台-插件彻底解耦、刷新与业务限额下放及全场景 Manifest 协议（`S01..S22`）

在「不干涉原则（§5.4）」与「插件彻底大一统（§3）」之上，2026-11-29 确立**平台-插件彻底解耦硬性架构要求（铁律 #6）**：平台在全部 **22 类**跨插件聚合与协作场景（`S01..S22`）中，**只定义统一协议与基础设施原语（统一 `refresh` 动作/事件、游标分页、二进制流式、`BlobHandle`、单条复用 SSE、精准作用域 `invalidate`、Bucket C `C-01..C-12` 及 16 条物理/DoS 安全底线 `L5-01..L5-16`）**，**绝不越权硬编码业务刷新策略、业务大小/条数/长度/速率上限或具体插件名/编译期私有接线钩子**；所有业务能力、刷新策略与业务限额均由插件按需（Opt-In）通过 **统一 Manifest 声明 ＋ 标准插件接口** 自主提供与控制（未声明即零参与、零唤醒、零报错、零副作用）。

#### 5.7.1 统一刷新与精准失效契约（清零 `RF-01..RF-57` · 补齐 `GAP-1..GAP-8`）

1. **必须连根清除的六大系统性刷新耦合病灶（`RF-01..RF-57`）**：
   - **首页聚合刷新双向断链（`RF-01..05,10`）**：`project-home.ts` `watchHome()` 零推送订阅且离页 `leave()` 毁 DOM；首页刷新钮仅调静态 `cost: "none"` 的 `presentation.overview`，从未定义或触发统一的插件 `refresh` 动作；生成首页 `window.molisHomePage` 对刷新完全失聪；`SurfaceCompositionService` 每次向全部来源发起读取，没赶上首屏的切片缺少补送。
   - **三套冲突的 `/view-revision` 机制（`RF-11`）**：服务端 `PluginViewRevisions.waitForView` 与 `GET /api/plugins/<id>/view-revision?after=<rev>` 已支持阻塞长轮询，但浏览器父帧 `observeFrameRevision`（`1500ms` `setTimeout`）与 `ui-host` `scope.watchRevision`（`2000ms` 轮询＋每次 `whenVisible` 重置 `revision` 致双读）全部无视 `?after=` 硬烧轮询。
   - **全局失效风暴与劫持 `molis-work:select-item`（`RF-13,14,54,56`）**：`host.invalidateView()` 无差别向所有插件帧广播 `molis-work:select-item { detail: { invalidate: true } }` 并刷新整个 Home，逼迫 `pages`/`workflows` 手写丢弃补丁；`parent.ts` 又为 `system.shelf` 硬编码私有转发通道。
   - **服务端命令失效不对称与隐秘暗门（`RF-12`）**：`project-host.ts` 仅对 Home 插件自动失效、项目插件零自动失效，又在 `plugin-scheduler-owner.ts` 塞入 `reply.view_changed === false` 的 `WeakMap` 暗门压制定时误刷。
   - **核爆式 `location.reload()`、三路独立 SSE、11 条壳层轮询与 11 个野生 `setInterval`（`RF-15..37,42..50`）**：工作台 **21 处** + 原生插件 **2 处** `location.reload()`；Attention/Appearance/Account 3 条互不复用 SSE；已有 WS 仍跑 `1500ms` `pollReviews`、`750ms` Overview 忙轮询、`15s`/`30s` 助理轮询、`8s` 隐藏标签长轮询、`4s` 知识/`2s-15s` 同步/`800ms` DOM/`900ms` 搜索/`1.2s-2s` 3 套 OAuth 轮询；11 个绕过 `PeriodicTasks` 的野生 `setInterval`（`100ms`～`60s`）与双套 `30s` 调度器轮询。
   - **平台盲猜陈旧 TTL 与 10 家原生插件各自造轮子（`RF-39,50..57`）**：`horizontal/search` 硬编码 `freshMs = 3_000` 盲重列全部搜索源，外加 `BRIEF_TTL_MS = 5_000` 等 6 处 TTL；原生插件被迫各造轮子（`coding` 4 重轮询、`goals` `4000ms`+`reload`、`todo` `60_000ms`、`ppt` `250ms`）。

2. **目标统一刷新与精准失效合同（`GAP-1..GAP-8`，2026-12-05 裁定）**

   - 插件在视图、首页、搜索源、总览、主线或徽标上按需声明 `refresh`。`interval_ms` 只在可见时计时，只夹到 JS 定时器上限 `2^31-1`。`revalidate_on_visible` 和 `revalidate_on_focus` 默认关闭。`triggers` 引用本插件已订阅的事件或 `HOST_EVENT_TYPES`。插件可用 `refresh.action` 指定自己的能力 ID，决定读本地还是拉远端。没有额外策略时，已注册的面仍可收到本插件的失效通知。
   - 手动刷新、定时、切回可见、焦点、订阅事件经同一入口。声明动作时由 ActionService 传入 `{ topics, subjects?, trigger }`，其中 `trigger` 为 `manual | interval | visible | focus | event`。动作返回 `{ changed, revision?, refreshed_at, invalidated_topics? }`。返回 `changed: false` 或提供的修订号命中缓存时跳过通知。其余情况通知相关面，省略输出主题则沿用输入主题。失效送达使用 `trigger: "invalidated"`，只重读，不再调用刷新动作。
   - `services.ui.invalidate(target?)` 和帧内 `host.invalidate(target?)` 的范围取自可信调用上下文。目标可含 `topics`、`subjects`、`revision` 和诊断用的 `reason`。无参等于 `{ topics: ["self"] }`。其余主题为 `view:<id>` 或 `home | overview | search | mainline | badges`。没有接收面时静默完成。插件未声明视图时，构建期给提醒。停用后调用仍拒绝（`C-09`）。
   - `operation: "command"` 成功后按 `action.invalidates` 通知，缺省为 `["self"]`，显式 `[]` 表示不刷新，取代 `view_changed: false`。发起页自己重读，外壳跳过回声。帧用 `host.onRefresh` 接收 `{ trigger, target?, signal }`，同一面串行处理，隐藏时合并待办，撤权或卸载时中止。非 iframe 面在根元素接收不冒泡的 `molis-work:view-refresh`。
   - X1-05 / W1-02：页面宿主从 `@molis-ai/molis-work-plugin-sdk/refresh` 导入 `createRefreshHandlers` 实现 `host.onRefresh`。SDK 的 `/browser` 构建产物保持零依赖，`srcdoc` 页面可单独加载 `browser.js`。
   - SLIM-20（#2654）：声明刷新的插件视图在挂载时直接注册必传的 `host.onRefresh(handler)`。Todo、Goals 与 Images 页面通过推送及重新可见事件刷新。Todo 主线按 Manifest 每分钟重算到期事项，因为时间流逝本身就能改变结果。
   - UPP-34（#2654）：插件决定每类总览保留哪些行。SDK 分库写入与宿主主库写入都能提交第 501 行，宿主在同一只读快照中分批读完该安装的全部摘要。验收核对索引中的完整 ID 列表，以及 Todo 新建提醒、整理和 Images 恢复。公开分页合同由 L1（#2641）交付。
   - 外壳按 `navigator.locks` 选主，经 BroadcastChannel 分发一条 SSE。失效帧带 `seq, partition_id, plugin_uuid, topics` 及可选的 `subjects, revision, origin_page`。聚合面按插件、分区和修订号缓存切片，搜索按 `search` 失效与修订号重列。首页首屏等待 3 秒、最多 4 路并发读取，主线每来源先等 5 秒，迟到的切片经 SSE 补送。首屏调度与已打开窗格的 4 个隐藏帧保活属于资源参数。框区数量按 Q6 放开，仅挂载可见框区。断线无法补发时的 `reset` 给已注册回调的面送 `trigger: "invalidated"`、不带 target；隐藏的面合并成一次，恢复可见时才读。聚合面只标脏带修订号的切片，下次打开核对。启用或停用插件的 `directory` 帧让目录原地更新。原有 attention 推送与 S21 OAuth 完成按本批范围接入。
   - X1-02 / X1-09：宿主按帧通过发布安装的本地只读动作核实对象。独立的帧可先完成并取得投递序号。实时与重放均在写出前同步检查会话、账号、来源、分区和当前安装。迟到补推只给原会话和读取分区。续传游标含宿主启动标识和序号，启动标识不符或历史缺口立即发 reset。
   - X1-10：分区日志提交后，外壳经同一条 SSE 收到 attention 并重读当前地址。首读期间切换显示面、主从窗口交接或收到 reset 时，当前页面的工作栏能追到主人数据。真实验收沿用 P1-1 的 Feed 办完计数和交付操作。
   - X1-11：每帧的 topics、revision、subjects 合计至多 16 KiB 序列化 UTF-8 元数据。对象列表为空或元数据超限时，通知原安装在原分区内的整个主题，省去对象与超限修订。对象已删除、缺少读取器或读取失败时，同样发一条不带 subjects 的整主题通知。部分可读时先发仅含已核实对象的通知，再发一条整主题通知，两条有各自的续传序号。每次实时投递与重放均须通过 X1-02 / X1-09 的授权检查。
   - X1-12：移除旧视图修订号查询、轮询和重复通知。项目、Home、页内及嵌入插件、桌面设备设置通过同一外壳流接收对应变化。文档读取前后继续校验本页授权。自动验证进入各自 owner 测试；监听端口和真实浏览器验收由统筹执行。
   - X1-13：列表读取失败保留选中项、草稿与刷新订阅，下一条匹配帧重读。折叠的标签页积累变化，恢复可见时只读一次。首次进入使用当前 Host 的启动标识和渲染游标；重启产生新标识，reset 只让可见且已订阅的页面重读。
   - X1-14：Host 关闭时注销其刷新监听、对象读取器和项目删除 owner。仅当插件写动作声明 search 时重读被修改的检索源。命令默认通知主题，具体对象须由插件指定并经宿主读取授权核实。
   - N53 的选择页和项目页各首读一次 attention。选择页打开所选项目时会收到插件启动的目录通知，插件成员实际增减时才通知 attention。项目页在恢复标签并选定当前插件后首读，切换到其他插件时读取新地址，在同一插件内切标签沿用当前读取。选择页继续响应主人变化和项目切换，项目工作栏继续响应提供方目录变化。两者在断线丢帧后按宿主 reset 重读，读取期间的真实变更仍能追到。验收沿用 `page-reads-quiet.e2e.test.ts` 的原请求计数和 X1-10 的迟到回执断言。
   - RAC-2515 FULL16：外部刷新即使读回相同的 Feed 列表，也要核对已打开条目的详情。并发读取采用当前选择及最新结果，保留阅读位置。隐藏标签恢复后仍以本标签发起条目导航。验收沿用 `plugin-tab-groups.e2e.test.ts` 的真实读交接和标签身份断言。
   - W3-09-1-01：页面、MCP、插件 SDK 和经人批准的助理调用遵循同一 Schedule 写动作声明。每次成功创建保留主人的事实和唯一可查的操作 ID，拒绝不发布更新。每次新建只发布一个主题严格为 `["self", "search"]` 的失效目标。检索从该帧更新一次，旧的宿主直调仅用于成果库等系统来源。页面、MCP、SDK 在 `action-cross-entry.test.ts` 断言零次旧钩子；`assistant-cross-entry.test.ts` 在索引服务入口计数，批准新建后为一，随后拒绝仍为一。
   - BRC-04：Pages 与 Form 在同一窗口写入，只构造一次检索上下文与目录，各重读一次列表与正文，Goals 不重读。助理收到 attention 时只在项目可能有其他来源汇报后台任务时读取主线任务表；来源的实际权限仍由原表读取时复核。现有提供方未准备好时保留首次读取。用 `system-search-refresh-budget.test.ts` 的原计数和有后台任务提供方的项目分别验证。
   - 合同定义见[刷新、失效与游标分页](../../packages/contracts/src/platform/refresh.ts)和[宿主到外壳的帧](../../packages/contracts/src/platform/shell-events.ts)。其余总览、侧栏、OAuth 等独立功能按各自批次接线。

#### 5.7.2 业务限额主权归插件（`L1..L4`）与 16 项安全底线（`L5`）

原始清单核验 255 项（360 文件 / 722 处），其中 `L1..L4` 登记 241 项，`L5` 登记 14 项。按 §5.9 口径（二），首页首屏等待 3 秒、4 路并发读取和保活 4 个隐藏窗格帧归资源调度。每页最多 4 个框区的限制按 Q6 删除，只挂载可见框区。本轮补登共享观测写入和缓冲 HTTP 请求两项；现行清单保留 16 项物理与安全底线。

| 分类 | 核验条数 | 典型重灾区 | 处置策略 |
| :---: | ---: | :--- | :--- |
| **Cat L1**（条数/行数/卡片/视图上限） | **76** | `OVERVIEW_ROW_LIMIT = 500` / `OVERVIEW_READ_LIMIT = 2_000`；`overview_subjects = 5` / `outline_nodes = 12` / `progress <= 9999`；`MAX_ENTRIES = 200 / MAX_VIEWS = 32`；`UI_SUBJECT_CONTEXT_PLUGINS = 4`；`DUE_ENTRY_LIMIT = 1_000`；FTS `MAX_CANDIDATES = 400`；`FRAMED_AREA_LIMIT = 4`；同步子表 `10_000` 行；导出 `5_000` 行 / `500` 文件；沙箱 SQL `1_000` 行 / `owner_files` `1_000` 条 | **移除固定业务硬顶**：平台提供统一游标分页 `{ cursor, page_size }` ＋ 虚拟滚动，业务条数由插件自管。 |
| **Cat L2**（文本长度与静默截断） | **57** | **24+ 处静默数据丢失截断**：搜索 `SEARCH_INDEX_CONTENT_CHARS = 32_000` 丢弃长文后半段；`action-field-presentation` `>24` 字丢弃；`assistant-present` 工具输出 `>16_384` 改判 `unknown`；呈现 JSON `>100_000` 静默丢弃；iframe 高度锁 `4800px`；`subject-context` 12K 截断；清单 40–400 字装包硬拒；`PLUGIN_MODEL_LIMITS` `5K/12K/8192`；CSV 500 行 / 表格 50 行静默切掉 | **零静默截断**：禁止协议/存储/索引/渲染层 `.slice()` 破坏数据；展示溢出 100% 归 CSS；搜索改分块索引；模型 token 预算从已选模型窗口动态派生。 |
| **Cat L3**（字节/文件/图片/DB 载荷上限） | **62** | **内置 vs 沙箱严重双标**：`owner_files` ~2GiB vs `256 KiB`；沙箱 SQL `512 KiB` / IPC `512 KiB` / `64 MiB` 堆；代理 `256 KiB`/`512 KiB`；图片 `4MiB` vs `32MiB`；`PLUGIN_ROUTE_STREAM_LIMITS` 累计 1 MiB / 10K 行强杀 NDJSON；6 包硬编码 `100_000_000` 客户端同步配额；导出 `256 KiB`/`2 MiB` 静默跳过；14+ 处分裂矛盾 HTTP body 上限（`64KB–96MiB`）；事件载荷 `16 KiB`；Shelf `32 MiB` | **统一流式 ＋ `BlobHandle` 旁路**：消除 JSON+base64 缓冲上限与内置/沙箱不平权；NDJSON 走背压零累计强杀；云同步配额归服务端套餐。 |
| **Cat L4**（速率/并发/超时/窗口上限） | **46** | SQL `2s`/`3s`/`5s` SIGKILL；沙箱 `15s` 操作 / `60s` 累计 CPU SIGKILL / `120 ops/min` / `600 sdk/min` / `60 events/min`；`PAGE_IDLE_MS = 30m`；`OVERVIEW_EVENT_WINDOW_DAYS = 90`；`EVENT_SOURCE_MILLISECONDS = 5_000`；`RUN_MISSED_GRACE = 10m / KEPT = 7d`；观测速率桶（共享写入通道的每日准入见 L5-15） | **废除机械 SIGKILL、盲目令牌桶与硬编码窗口**：以协作 `AbortSignal`、流式心跳、背压队列和 Manifest 可声明 `lifecycle`/`limits`/`refresh` 替代。 |
| **Cat L5**（**真物理/DoS 安全底线**） | **16** | 见下表 `L5-01..L5-16` | **100% 保留**，绝不与业务限额混为一谈。 |

**100% 保留的 16 项真物理/DoS 安全底线（`L5-01..L5-16`）**：

| 编号 | 精确源码位置 | 常量 / 规则 | 保留原因（物理/安全底线，非业务限额） |
| :---: | --- | --- | --- |
| **L5-01** | `apps/local-host/src/material-documents-parser.ts` | `MAX_COMPRESSION_RATIO = 200` | 防 `42.zip` 压缩炸弹打爆内存/磁盘 |
| **L5-02** | `apps/local-host/src/material-office-worker.ts` and `material-documents-parser.ts` | Office worker: 64 MiB expanded, 5,000 entries. Document importer: 20 MiB cumulative archive expansion and generated document text. | Both parsers buffer untrusted archive data. The host bounds decompression and conversion allocations across entries before dispatch; plain-text imports carry the complete text. |
| **L5-03** | `apps/local-host/src/plugin-builder/build-dependencies.ts` | `zlib.gunzipSync` `maxOutputLength` | 防恶意 `.tgz` gunzip 炸弹 |
| **L5-04** | `apps/local-host/src/sandbox-package.ts` | `MAX_MANIFEST_PATTERN_CHARS = 256`, `MAX_REGEX_REPEAT_COUNT = 100` | 防恶意清单正则 ReDoS 冻结宿主事件循环 |
| **L5-05** | `packages/plugin-sdk/src/oauth-pattern.ts` | `MAX_OAUTH_PATTERN_LENGTH = 256`, `SETTING_VALUE = 1024` | 防 OAuth 回调正则 ReDoS 与 URL 注入 |
| **L5-06** | `packages/plugin-sdk/src/sync-document-state.ts` | `depth > 100`, `count > 1_000_000` | 防深层嵌套 JSON 触发 V8 栈溢出 |
| **L5-07** | `packages/contracts/src/platform/ui-files.ts` | `UI_FILE_LIMITS.depth = 12` | 防令牌递归栈溢出（提升字节限后仍保留深度护栏） |
| **L5-08** | `packages/plugin-sdk/src/text-diff.ts` | `DIFF_STEP_BUDGET = 200_000` | 防 O(ND) LCS 最坏复杂度卡死且仍返回完整无截断 diff |
| **L5-09** | `packages/contracts/src/modules/workspace-artifacts.ts` | `FILE_PATH_MAX_SEGMENTS = 64`, `FILE_SEGMENT_MAX_LENGTH = 255` | POSIX `NAME_MAX` 物理约束与路径深度护栏 |
| **L5-10** | `packages/contracts/src/modules/projects.ts` | `folderPath maxLength: 4096` | POSIX `PATH_MAX` 内核物理限制 |
| **L5-11** | `apps/local-host/src/plugin-owner-files.ts` | `bufferConstants.MAX_LENGTH` | Node 单块连续 `Buffer` 物理上限（超出走流式） |
| **L5-12** | `horizontal/scheduler/src/due-registry.ts` | `MAX_TIMER_MS = 2 ** 31 - 1` | JS `setTimeout` 32 位有符号整数溢出防护 |
| **L5-13** | `packages/storage/src/sqlite.ts` | `PRAGMA busy_timeout = 5000` | SQLite 并发锁等待窗口，非业务数据限制 |
| **L5-14** | `apps/local-host/src/web-http.ts` & `plugin-owner-files-paths.ts` | `mutationKeys <= 4096` 幂等环表 ＋ Bucket C `C-01..C-12`（`O_NOFOLLOW`/令牌长/DNS 64KiB） | 宿主安全内存有界环表与硬安全底线 |
| **L5-15** | `horizontal/observation/src/report.ts` and `writer.ts` | 64 MiB disk rolling cap + 90-day rolling cleanup（2026-12-08 [决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87) `A4-1` 已删除原 `20,000 facts per reporter per UTC day` 每日计数硬顶） | Shared asynchronous observation queue and SQLite disk guard. Producers share the writer and disk; bounded by 64 MiB disk envelope and 90-day rolling retention rather than arbitrary per-day fact counts, leaving business actions running. |
| **L5-16** | `apps/local-host/src/native-plugin-http.ts` and the buffered acceptance, mainline, person-action and Home-page routes | 256 KiB per buffered JSON request on these local HTTP entries | The host retains bytes and parses the complete request before dispatch. The transport bounds this allocation before an action or plugin can run. An oversized request is refused in full. |

**SLIM-20-L1-cursor** uses one authenticated opaque cursor for subject text, in-memory lists, SQLite keysets, ranked search, attention, permission grants, external session lists, pending memory operations and risk lists. Quiet refresh notifications inspect currently registered task providers before reading a project task table, including when the partition runtime is dormant. A producer binds the position to its operation, trusted caller and selection. Each continuation runs the ordinary authorization checks again. Subject reads without a page size return the complete original; a text cursor binds the object and revision and preserves Unicode code points. A consumer may change its page size. Check cross-caller and cross-selection replay, a changed revision, tampering, cancellation and complete reads on the normal entry points.

**SLIM-20-L1-resource** removes the 16 KiB per-value restriction on local and portable person settings. Verify a larger value through save, read, export and receive, with portable path/secret, declaration and installation checks. Exercise L5-15 and L5-16 at their actual admission boundaries. Run the affected test files individually and the build, API, health and test-type gates.


本批 L1 的验收以实际读写为准。SLIM-20-L1g 验证工作流内容站按主人游标分页，工作流和演示稿可走到最后一页；评测样本、能力发现和记忆读取按调用方所需读取，已有授权逐次复核。SLIM-20-L1h 验证知识卡完整保留主人与本人的字段，导入的全部选中文件、深层目录及其后续文件均可处理。SLIM-20-L1a 在两台独立 Home 间同步 501 个提醒，删除一项后其余提醒仍在。SLIM-20-L1b 挂接候选、接续明细按提供方游标续读，越过原 500／200 条，接续总数取完整集合。SLIM-20-L1c 首页允许主人给出更多对象、树节点、入口、原句与来源；SDK、宿主组合与分区库均能读回正文末尾。SLIM-20-L1d 核对其他插件公共读口、清单与读写链上的数值约束，保留 §5.7.2 的物理防护并记录复测命令。

SLIM-20-L1-held 按决定 70 验证主线事项可以继续挂载第 501 个对象。`mainline.items.contents@1` 按挂入时间、对象种类和 ID 从 SQLite 取页，输入接受 `page_size` 与 `cursor`，输出 `held` 与 `next_cursor`，首页同时给出来源关联和问题。工作台按原身份读完，助理按现有上下文预览取数。B36F-06 用真实放置和跨页 ID 核对结果，继续验证无权、撤权和无效目标时保留原归属及事件。观测每日 64 MiB 额度沿用原资源保护。验证执行 `tests/mainline-items.test.ts`、归属及观测回归、构建、API 快照、健康和测试类型门禁。

SLIM-20-L1-ci covers the full-suite regressions from run 47582624442. Every subject reader, including the shipped sample, accepts the shared range input and returns the required context fields. Plugin fields and business lengths may extend those structures. The four Goals history fixtures use the current project schema. Rejected library opens and copy previews preserve source bytes, and publishing a fixed version commits to the owner’s library first. The artifact library then registers the reference. Registration can be retried or rebuilt from the owner’s record. Paged work observes cancellation without creating caller authority or changing a stopped plugin's refusal. The materials reader selects its own windows. Pages enforces its own 50-target delegated metadata read and 1,000,000-byte import limit. Check the affected files individually and run build, API regeneration, health and the test type gate.

SLIM-20-L1-ci (QEA-54 and QEA-55, run 47588936134) also requires Coding to report `ready` and return the declared scripts for a standalone, dependency-free package, including a manifest over 300,000 characters and a root containing 1,100 other files. Coding inspects the manifest once. A lockfile, workspace declaration or nonempty dependency map retains the missing-install warning when `node_modules` is absent. The checklist and baseline action use the same dependency facts. Verify both Coding files individually, workspace file reads, and the paging and cancellation regressions.

SLIM-20-L1s covers resource safety through the L1 production paths. Redaction scans credential markers in linear time. Report admission charges UTF-8 detail, subjects and evidence against the reporter's existing daily allowance before queuing. The acceptance JSON transport buffers up to 256 KiB. Overview refresh reads and writes keyset batches with an event-loop turn between batches. Ranked search resumes by a stable ordering key and only builds snippets for the page. Page consumers carry the requesting action or view's cancellation through continuations, including title lookups. Workspace file reads hash and decode chunks. Model text and event collection scale with the request's output tokens. Direct overview bindings reject invalid page sizes before reading. A copied nullable cursor declaration remains discoverable with the same protocol types. Knowledge read failures expose path-free reasons. Verify via offline single-file regression runs on Node 24.15, build, API snapshots, health and test types.

SLIM-20-L1r 验证带完整自有有效载荷的注册事件在原作用域保存与送达，发布方身份、订阅权限、反序列化及游标保持现有检查。

SLIM-20-L1p 验证来源主动选定的结果标题、正文及卡片选项完整回到调用方，站内链接、未选择字段及业务权限仍按原合同处理。通用上传解码器按输入原样处理可表示的字节。

SLIM-20-L1o 验证插件通知的原文完整进入本人的通知，普通文档上传不按压缩包限额截断，解包前后的放大保护与取消保持可验证。

SLIM-20-L1n 验证单次观测上报的完整事实、来源、证据和请求页长，继续按调用者区分记录、脱敏、撤权及 S-observation-records 已要求的每日拒绝；分区成员变更按本人的完整选择校验和提交。

SLIM-20-L1m 验证首页与角色可选择超过 100 个具名动作，执行方声明的模式、轮次、问卷和图像端口的输入由提供方决定。

SLIM-20-L1k 验证工作目录读回超过 8 MiB 的二进制及超过 256 KiB 的正文，按完整内容核对来源；记忆回执在选择的范围内读到第 501 条。

SLIM-20-L1q 验证公共文字模型端口原样转交超出旧正文和指令长度的输入，知识定位可由调用者选择材料预算；记忆整理保留选定范围的所有输入和结果，由原模型执行链处理实际窗口。

SLIM-20-L1j 验证知识定位按调用方给出的资料完整读提纲，模型可见的数据由本次输入窗口决定，返回可匹配分节的全集并如实报告未见的节数。

SLIM-20-L1i 验证调用方点名的验收对象、委托要求、报告、证据和原文能原样进入验收主人，真人决定、确切版本与证据来源仍按原合同校验。

SLIM-20-L1e 验证最近资料按调用方保存完整历史，游标跨过原 20 条，重用只改变顺序。SLIM-20-L1f 验证能力包报告、首页草稿、文档批量导入、情境选区和插件问卷越过旧数量或文字边界，保留来源、目录权限、声明的题目约束和不可信材料进入模型的隔离。


**平台必须提供的 5 项去限额基础设施原语**：① **统一游标分页原语**（`{ cursor, page_size? } → { items, next_cursor, total? }`）；② **统一二进制流式与 `BlobHandle` 旁路**（`ReadableStream`/multipart/无累计字节强杀背压 NDJSON/SSE + `BlobHandle` 大对象传参）；③ **零静默截断原则**（CSS 负责视觉裁剪、搜索分块索引超长文档）；④ **插件自主声明 `limits`/`lifecycle`/`refresh` ＋ 协作 `AbortSignal`**（含 `ui.keep_alive` 不强杀隐藏分屏帧）；⑤ **动态能力派生配额**（模型 token 窗口从已选模型派生，云同步配额归服务端套餐）。

#### 5.7.3 平台硬编码插件名与特权耦合清零（G1 `391` 精确拆解 ＋ `C1..C11` 语义耦合簇）

1. **G1 门禁（`platformPluginNames` / 391 处 · 173 文件）精确拆解与 5 大盲区**：
   - **`same-word` 词法误报**：**317 处（81.1% / 154 文件）**——英语/DOM/平台常用词撞名插件短 ID（`form` 185、`schedule` 29、`diff` 22、`issues` 18、`pages` 14、`todo` 12、`git` 10 等）；
   - **`batch-109` 真实耦合**：**58 处（14.8% / 14 文件）**——Git/Diff/Coding 共享代码滞留平台/SDK/设计系统，随 `109-2` 与 `113-8` 迁出解耦；
   - **`vendor-name` 真实厂商耦合**：**16 处（4.1% / 5 文件）**——Prologue `OFFICIAL_CODING_PACK` 工具名 `coding.find-symbol`/`coding.symbol-index`（`C8`）；
   - **G1 漏检的 5 大结构盲区**：不扫 `.json`/`.md`/`.rs`/`.mjs`（漏 **51 EN / 28 ZH** 语言包点名插件、`system-skills`、Tauri Rust）、不查连字符 `-`（漏 `"git-index"`/`"coding-basics"`）、漏单数与无引号键（`goal-status--`/`goal_id`）、不查 4 家官方集成短名、完全看不见特权分叉与 1-of-20 编译期私有注册钩子。

2. **必须彻底清零的 11 大深层语义耦合簇（`C1..C11`）**：

| 簇 ID | 耦合簇名称 | 级别 | 精确源码足迹 | 统一 Manifest ＋ 接口替代方案 |
| :---: | --- | :---: | --- | --- |
| **C1** | **双轨执行/信任与能力天花板**（`host` vs `sandbox`） | **P0** | **25 处** `publisher_trust==="host"`、**71 处** `execution==="sandbox"`、**14 处明确禁能拒绝**（DB/声明服务/`owner_files`/生图/后台/同步/终端）、`web-assets` 与 `surface-home-directory` 双轨路由 | 唯一单 `ExtensionHost` ＋ 统一 `plugin_uuid` ＋ 零 `host`/`sandbox` 分叉，全员平等共享全部能力（`113-5`）。 |
| **C2** | **Workspace Git / Diff / Coding 纠缠** | **P0** | **58 处** G1 `batch-109` ＋ **40+ 处漏网**：`PLUGIN_REVIEW_KINDS = ["git-index","git-operation","git-worktree","git-integration"]`、`assistant-review-words` 硬写 `"其余改动见 Coding 页面"`、`plugin-sdk/src/browser.ts` 白名单硬写 `data-diff-*`/`data-coding-line*`、`frameStyleFeatures` | 随 `109-2` 迁出 Git/Diff/Coding；改通用 `review:operation`/`review:diff` 审查契约与通用 `data-mw-*`（`113-8`）。 |
| **C3** | **6 家遗留插件共享 `databases.project`** | **P0** | `coding`/`feed`/`goals`/`inbox`/`risk`/`schedule` 的 `project_database` vs `project_statements` 双轨与事务强绑 | `113-4` 全部迁入 `<partition>/libraries/<plugin_uuid>.db`，整删 `databases.project` 体系。 |
| **C4** | **Goals 特例化**（`pageClient`/`continuity`/`goal-status--`） | **P0** | **11 个平台文件**专为 Goals 维护非 iframe `pageClient`；`modules/local-collab/src/continuity/service.ts` 按 `goal_id` 读取接续状态；`client-subject-events.ts` 硬写 `goal-status--` | `113-5` 迁 Goals 入统一 `srcdoc` iframe（删 `pageClient`）；`113-8` 清除本机接续对 Goals 的耦合（`BLIND-25`）并改 `mw-object-status--`。 |
| **C5** | **11 个 1-of-20 编译期私有注册钩子 ＋ SSR 静态铬表** | **P1** | 编译期私有字段：`clientUses`（`coding`）、`embedded_plugins`（`coding`/`git`）、`personalTaskCaptureRoute`（`todo`）、`home_dock_default`（`inbox`）、`default_enabled`（`schedule`）、`surfaceAliases`/`searchRecordKinds`/`reopenRecord`（`feed`）、`clientAssetSpecifiers`（`pages`）、`settingsClient`（`coding`）、`observation`（`schedule`/`workflows`）、`stylesheetPrefixes`/`frameStyleFeatures`；外加 `PLUGIN_TAB_ICON`/`PLUGIN_MANIFEST_IDS`/`RECORD_ROWS` SSR 静态烘焙（`BM-857`） | 通用能力升格为可序列化 Manifest JSON 声明（`capture`/`ui.assets`/`ui.icon`/`observation`/预设），删除 `clientUses`/跨插件 HTML 注入，Tab/图标/深链 100% 改为运行期动态驱动（`113-5`/`113-6`/`113-8`）。 |
| **C6** | **单消费者 Manifest 钩子 ＋ `"image-api"` / `PLUGIN_OFFERS`** | **P1** | **8 个平台文件**硬编码 `"image-api"`；`plugin-directory-words.ts` 硬写封闭 2 项 `PLUGIN_OFFERS`；`memory_scene`/`task_subjects`/`dependencies.enable_with` 各自仅 1 家用 | `113-6` `D5-06` 把 `image-api`/`typesafe` 并入统一 `ModelProviderRecord`；以通用协议角色发现取代 `PLUGIN_OFFERS` 与 `PLATFORM_CONNECTION_SERVICES`。 |
| **C7** | **官方集成垄断 ＋ 35/36 家封闭 Connector/OAuth/RSS 表** | **P1** | `INTEGRATION_DRIVERS` 4 家独占、`sandbox-package.ts` 拒绝第三方声明 `kind !== "source"`、`connector-host.ts` 35 家服务 + 9 家来源白名单、`cloudflare/providers.ts` 36 家 OAuth + `if (service === ...)`、`source-pull-runtime.ts` 硬导 RSS | 数据驱动统一 Integration Manifest（全驱动类型对所有插件开放），以 `C-04` 源策略校验替代封闭服务白名单（`113-5`）。 |
| **C8** | **Prologue 厂商包硬编码（`OFFICIAL_CODING_PACK`）** | **P1** | **16 处** G1 `vendor-name`（`code-intelligence/`、`prologue-node-kit.ts`、`tool-catalog.ts`、`agent-host-composition.ts`） | 定义平台中立的工作区符号/LSP 工具能力口，解绑 `coding.find-symbol` 命名（`113-8` 协同 `109-2`）。 |
| **C9** | **语言包、UI 指引与 Studio 校验器硬写插件名** | **P1** | **51 EN / 28 ZH** 语言包词条点名插件 + **8 处** TS 调用点（如 `personal-tasks.ts` 硬写 `"Todo"` 忽略 `manifest.name`）；`horizontal/plugin-studio/src/agent-validation.ts:48` 硬写 5 条插件动作；`packages/system-skills/` 5 处点名 Goals | 文案改为动态 `{plugin}` 插值（读运行期 `manifest.name`）或中性能力描述；Studio 校验改从实时能力目录派生并在 `113-5` 清零 `agent-validation.ts`。 |
| **C10** | **第三类混血物种「Host Framed Surfaces」（Studio + Shelf）** | **P2** | `host-surface-list.ts`、`isHostedPlatformPart`、Studio 独占 `pageRequests`、Shelf 独占 `local_tools`、`drop_wheel.rs` 硬写 `shelf_surface_changed` | 收口为清晰二元：纯平台入口（`PLATFORM_SURFACES`）或标准插件（统一 `ExtensionHost` ＋ 通用侧栏拖放目标协议，`D3-05`、`113-6`/`113-8`）。 |
| **C11** | **设计系统调色盘与辅助残留** | **P2** | `packages/design-system/src/palette.ts` `MW_HUES` 硬写插件名角色、`apps/sync-worker/test.mjs`、`apps/desktop` 残留插件特判 | 改用中性语义色相角色；清理辅助残留（`113-6`/`113-8`）。 |

#### 5.7.4 全场景统一 Opt-In Manifest ＋ 标准插件接口总表（`S01..S22`，14 核心 + 8 源码发现场景）

以下 **22 类**平台聚合与协作场景严格遵循 **Opt-In（按需申报）**：未声明某能力即零参与、零唤醒、零副作用；声明即按统一 `plugin_uuid` 平权接入（零签名、零插件版本、零 `output_schema`/闭集锁、同域 `scope_default`，不含 `A2` 回退项），刷新与业务限额主权 100% 归插件。

> **2026-12-08 [决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87) `A3` 协议终态定案（原 `s22-manifest-protocol-design.md` 已并入本节并删除）**：
> - **四种协作形状 ＋ 一条横切刷新链**（不再为 22 类造 22 套重复壳）：
>   1. **甲 · 动作角色**：参与声明在 `actions[]` 的角色或 `input_type/output_type` 上（如 `search_source`、`intake`/`attach`、`subject_context`、`composer_source`、`placement_relation`、后台任务/工作事件/运行记录类型标签），消费方统一经 `ActionService` + `client.discover(caller)` 发现，策略（如 `refresh`）声明在块上，块内不重复放动作指针；
>   2. **乙 · 投影行**：插件自主写入分区库投影表（`overview_projection`、`attention`），宿主不唤醒插件即可汇总读取；
>   3. **丙 · 按类型交换**：`artifacts`、`process_items`、`ports`、`events`、`sync`、`push`、`supersedes`，大对象走 `BlobHandle`、列表走游标 `Page`；
>   4. **丁 · 服务声明**：`background`、`connections`/`connection_services`、`integrations`、`image_generation`、`local_tools`、`local_access`、`agent`、`ui.help`、`state_machines`、`observation`；
>   5. **横切刷新与外壳投影**：`PLUGIN_CONTRIBUTION_POINTS`（`packages/contracts/src/platform/contribution-points.ts`）集中派生聚合面刷新绑定、SDK 读取器与构建期提醒；外壳唯一运行期目录投影 `data-plugin-directory`（经 `directory` SSE 帧原地更新）驱动图标、视图、深链、可新建项、拖放与设置入口；外壳→插件 `srcdoc` 帧只走三条消息通道：**`refresh`**、**`open-record`**（`host.onOpenRecord` + `ui.views[].record_kinds`，取代 `searchRow`/`recordRow`/`searchRecordKinds`/`reopenRecord` 与跨帧 DOM 侵入）和 **`intake`**。
> - **10 项原设想块的 `A3` 最终裁决**：
>   - **第 `113.1` 批正式实现 3 个新增 Manifest 块**：① **`file_handlers`**（文件扩展名/MIME 预览与导入导出注册，S07）；② **`ui.icon`**（支持平台图标名或包内 SVG 路径，按 `C-05` 严格清洗后安全呈现，S11）；③ **`ui.views[].toolbar_actions`**（视图级标题栏动作声明，S11）。
>   - **正式确认其余 7 项由既有平权合同与角色完整承接，不再造重复块**：① **`capture`** → 由已有 `intake`/`attach` 角色承担（一句话新建/随手记/文件拖放与导入；桌面拖放转盘读取通用声明留后续）；② **`context_providers`** → 由 `subject_context` 与 `composer_source` 角色承担；③ **`scheduling`** → 由 `background.wakeups` + `services.due` + `onDue` 承担；④ **`settings`** → 沿用 `settings_entries` + `slot: "settings"` 视图 + `person_settings` 三层声明；⑤ **`acceptance`** → 由 `acceptance:report/read` 许可声明承担；⑥ **`home.widgets`** → 由 `presentation.overview` + `home.refresh` 承担；⑦ **`ui.assets`** → 包内静态脚本/样式/资源直接随插件代码包由宿主托管，不另造重复块。

| 场景编号 | 产品协作场景 | 现役核心耦合 / 限额 / 缺陷 | 终态统一 Opt-In Manifest ＋ 标准插件接口（决定 87 `A3` 定稿） | 批次落点 |
| :---: | --- | --- | --- | :---: |
| **S01** | **首页聚合、卡片与统一刷新**（Home / Overview + Refresh） | 无统一 `refresh` 动作与插件自控刷新策略（`RF-01..03,10`）；生成首页对刷新失聪（`RF-02`）；`overview_subjects=5`/`outline_nodes=12` 条数硬顶；双首页引擎分裂（`D6-03`）；硬绑 Todo `personalTaskCaptureRoute`（`C5`） | **Manifest**：沿用 `presentation.overview`（内容）＋ `home?: { refresh?: PluginRefreshPolicy }`（不另建 `home.widgets`，确认由既有块覆盖）<br>**接口**：标准 `refresh` 动作（`PluginRefreshInput → PluginRefreshOutput`）＋ `host.onRefresh(fn)` ＋ `services.ui.invalidate({ topics: ["home"] })`；取消 5 条硬顶改 `cursor/page_size`。首屏等 3 秒、4 路并发读取，迟到的切片经 SSE 补送 | `113-4` / `113-5` / `113-6` |
| **S02** | **全局搜索与 `⌘K`**（Search Indexing / Locate / Highlight） | `freshMs = 3_000` 盲重列全部搜索源（`RF-39`）；`32_000` 字符静默丢弃长文后半段＋FTS `MAX_CANDIDATES = 400`；`frame.contentDocument` 在 `srcdoc` 为 `null`（`BLIND-21`）；Feed 独占 `searchRecordKinds`/`searchRow`（`C5`） | **Manifest**：动作角色 `action.search_source`（含各来源 `refresh`，删冗余 `search.sources[]` 动作指针）＋ `ui.views[].record_kinds`<br>**接口**：`defineSearchEntriesAction`（游标分页零 400 顶，分块索引零 32K 截断）；`invalidate({ topics: ["search"], subjects })` 增量重索引；`open-record` 帧消息＋`host.onOpenRecord` 纯文本定位高亮（守 `C-05`/`C-10`，删 `searchRow`/`recordRow` 与跨帧 DOM 侵入） | `113-4` / `113-5` / `113-6` |
| **S03** | **跨项目总览 / 个人空间汇总**（Cross-Partition Overview） | 封闭 6 枚举 `OVERVIEW_KINDS` + `500`/`2_000` 行 + `90天` 窗；双表 `molis_overview_rows` vs `plugin_overview_rows`（`C3`）；无完成推送逼出 `750ms` 轮询（`RF-04,05,38`）；`personal-tasks.ts` 硬绑单个任务插件 | **Manifest**：`overview_projection?: { kinds: string[]; refresh?: PluginRefreshPolicy; rolling_window?; title_text? }`（开放 kind、全员统一分库单表、去 500 行与 90 天硬限）<br>**接口**：投影行免唤醒读取＋游标分页 `overview.read`＋单 SSE 推 `overview` 失效（清 750ms 轮询）；个人待办按插件分组列出本空间全部插件报上的任务 | `113-4` / `113-5` |
| **S04** | **主线、事项线与后台运行状态**（Mainline & Background Tasks） | Attention SSE 无内容触发全量扇出（`RF-40`）；`500` 条硬顶；禁止沙箱声明 `background.jobs`（`C1`）＋ `200ms` 轮询（`RF-35`）＋ `A-30` `cost==="none"` 停插件 | **Manifest**：动作角色（后台任务、工作事件、运行记录类型标签）＋ `mainline?: { refresh?: PluginRefreshPolicy }`（删无消费方动作指针）＋ 平权开放 `background.jobs` / `concurrency`<br>**接口**：`defineBackgroundTasksAction`/`defineWorkEventsAction` 游标分页；按 `(plugin_uuid, revision)` 切片缓存 + `invalidate({ topics: ["mainline"] })` 增量推送，删 `200ms` 轮询与 `A-30` | `113-4` / `113-5` |
| **S05** | **快捷新建 / 随手记 / 拖放导入 / 指令面板**（Quick Intake / Drop / Command Palette） | 首页随手记硬绑 Todo `personalTaskCaptureRoute`（`C5`）；桌面拖拽转盘 `drop_wheel.rs` 硬绑 Shelf（`C10`）；缺通用新建/拖放发现；`40`/`4000` 字静默截断 | **Manifest**：**不另建 `capture` 块**，统一由已有动作角色 **`intake` / `attach`** 承接（带 `intake.start` = 一句话新建/⌘K 新建；收 `text` = 随手记；收 `file` 经 `BlobHandle` = 拖放与导入；`attach` = 放入已打开对象；桌面拖放转盘读目录投影留后续）<br>**接口**：`defineIntakeAction` 家族＋`host.intake`＋目录投影 `starts`/`drop_accepts`，文件仅给句柄不给路径（`C-03`），零 4000 字截断 | `113-5` / `113-6` / 后续桌面转盘 |
| **S06** | **资料、引用、上下文注入、`@提及` 与 `+` 菜单**（Context & Mentions） | `UI_SUBJECT_CONTEXT_PLUGINS = 4` 硬截 4 插件＋`12_000` 字符截断；`composer-parent` 静默切掉超限 mentions/256KB 快照与 6K/12K `@` 截断；7 套对象引用胶水（`D2-03`） | **Manifest**：**不另建 `context_providers` 块**，统一由动作角色 **`subject_context`**（从块迁至动作角色）与 **`composer_source`** 承接，`@` 由插件帧自答<br>**接口**：按角色发现、按需启动并分页返回全集（去 4 插件与 12K 截断）；对象引用统一用 `ActionSubject { kind, id }` + `plugin_uuid`；输出保持不可信数据级（`C-05`） | `113-5` / `113-6` |
| **S07** | **成果库、文件导入导出与预览渲染**（Artifacts / File Handlers / Export / `copy_out`） | Artifact/ProcessItem 双分（`D2-01`）；导出硬限 `5000` 行/`500` 文件/`256KB`/`2MB` 静默截断且禁导第三方分库（`A-52`）；CSV 500 行截断；`copy_out` 仅 Shelf 特权（`C10`）；缺通用文件扩展名预览/导入注册 | **Manifest**：统一 `artifacts`/`process_items` 按类型配对、开放 `copy_out`（`D-11`）、**`113.1` 正式实现可选 `file_handlers?: { extensions?, mime_types?, preview_view?, import_action?, export_action? }[]`**（文件处理注册，`A3`）；默认流式导出分区库全部表＋`owner_files` 无需另建 `data_export` 块<br>**接口**：导出走 NDJSON/tar 流＋`BlobHandle`（零截断、零第三方禁令），文件导入经 `intake` 或 `file_handlers` 句柄传递 | `113-4` / `113-5` / `113.1` |
| **S08** | **定时、到期提醒与计划运行总览**（Background Wakeups & Due Reminders） | 4 套并行定时子系统（`D4-04`）与双调度器 `30s` 轮询（`RF-41`）；`DUE_ENTRY_LIMIT = 1_000`、`20/50`、`10m/7d`、`cutHead(500)`；`task_subjects` 仅 Schedule 用且带私有 `task-grants`（`D-23`） | **Manifest**：**不另建 `scheduling` 块**，沿用 **`background { jobs, wakeups }`** ＋ **`services.due`** ＋ 插件接收口 **`onDue`**（合一入 `home.db` 单表 `D4-04`，无声明即零唤醒零副作用）<br>**接口**：`onDue(entry, ctx)` ＋ 游标分页运行记录（`isRunsSource`），零 1,000 条硬顶与 500 字截断，权限统一走 `UnifiedPermissionService` | `113-3` / `113-4` / `113-5` |
| **S09** | **通知、待你处理与未读徽标**（Attention / Notifications / Badges） | 缺通用插件徽标与通知渠道协议；`attention` 强绑 `databases.project` 事务（`C3`/`C6`）；`500` 条与 `4KB` 硬顶；通知带 `sender_generation` | **Manifest**：`attention?: { subjects, waiting? }`（脱钩 `project.db` 全员平权投影行）＋ `badges?: { refresh?: PluginRefreshPolicy }`（删无消费方 `query_action`，`notifications.channels` 已由 `125-3a` 交付，图标上的数字没有插件要用，还没做）<br>**接口**：经单 SSE 实时刷新待处理与角标，零 500 条与 4KB 顶 | `113-4` / `113-5` / `125-3` |
| **S10** | **设置与偏好面板**（Settings Entries / View / `person_settings`） | `settingsClient` 仅 2 家内置可用（`C5`）；7+ 层设置分裂（`D6-05`）；`person_settings` 64 键/16KB 硬顶且仅 1 家用（`C6`）；设置页硬写插件名（`C9`） | **Manifest**：**不改名另建 `settings` 块**，沿用既有三层声明——**`settings_entries`**（声明式表单）、**`ui.views[slot="settings"]`**（`srcdoc` 自定义页）与 **`person_settings`**（跟人走的偏好），对齐 `Device`/`Home`/`Project` 3 层 `D6-05`<br>**接口**：设置目录按 Manifest 视图发现，统一 `services.settings`（去 64 键/16KB 限），删 `settingsClient` 特例 | `113-5` / `113-6` |
| **S11** | **分屏、标签、导航、深链、图标、标题栏动作与保活**（Stage / Deep-Link / Icon / Toolbar / Keep-Alive） | `PLUGIN_TAB_ICON`/`PLUGIN_MANIFEST_IDS`/`RECORD_ROWS` 静态烘焙漏掉第三方/Studio 插件（`C5`, `BM-857`）；封闭 `PLUGIN_ICON_NAMES`；缺标题栏标准插件动作；`pageClient`/`clientUses`/`surfaceAliases`/`clientAssetSpecifiers` 特例；`FRAMED_AREA_LIMIT=4`/`MAX_VIEWS=32` 硬顶 | **Manifest**：**`113.1` 正式实现 `ui.icon`（平台图标名或包内 SVG 路径，按 `C-05` 清洗后安全呈现，`A3`）与 `ui.views[].toolbar_actions`（视图标题栏动作，`A3`）**；`ui.views[]` 补齐 `record_kinds`/`embeddable`/`keys` 及既有 `deep_link_aliases`/`keep_alive`/`refresh`/`stage_data`；**不另建 `ui.assets`**（包内静态资产由宿主随代码包托管）<br>**接口**：全员统一懒加载 `srcdoc` iframe（框区数量不限、仅挂可见框区，隐藏窗格帧保活数 `KEPT_PANE_FRAMES=4` 属资源参数）；Tab/深链/图标 100% 由运行期目录投影驱动，零静态烘焙表与 `pageClient`/`clientUses` | `113-4` / `113-5` / `113-6` / `113.1` |
| **S12** | **助理、AI 工具发现、同名消歧、技能与角色模板**（Assistant Capabilities & Roles） | `CapabilityRegistry` 漏 `provider_id`、14 处 `found !== "one"`、`FIND_LIMIT = 8` 截断（`D-09`）；`signed-role-installations.ts` 锁签名（`BLIND-24`）；`OFFICIAL_CODING_PACK` 16 处硬编码（`C8`）；`5K/12K/8192` 与 `8000` 沙箱双标；`memory_scene` 需重启（`D-05`） | **Manifest**：`actions`（去 `@1`/`output_schema`/`additionalProperties: false`，支持 `invalidates`）＋ `methods` ＋ `agent`（含无签名角色模板）＋ 热注册 `memory_scene`<br>**接口**：按 `(plugin_uuid, capability_id, partition_id)` 建键；`find-capabilities` 完整返回 `{ plugin_uuid, name, official?, summary, capabilities }` 交 AI 消歧；模型预算动态派生 | `113-5` / `113-6` / `113-8` |
| **S13** | **跨分区推送与云同步**（Push `111` / Sync `110`） | 禁止沙箱 `partitionSync`（`C1`）；6 家遗留插件双轨（`C3`）；`protocol.rs` 锁签名与版本（`BLIND-11`）；6 包硬编码 `100_000_000` 同步配额＋子表 `10_000` 行＋`PLUGIN_PUSH_LIMITS` 16/32/16 | **Manifest**：`sync?: { collections }`（命名空间 `{ plugin_uuid, collection_id }`，Postel 宽容读，全员平权，删 `PluginRegistration.sync`）＋ `push?: { kinds }`（去 16/32/16 顶）<br>**接口**：全员独立分库后 `110-2`/`111-1` 走 100% 单一路；客户端 `100_000_000` 硬顶已于 `113.1` 清零，改增量 Delta + `BlobHandle` | `113-4` / `113-5` / `113.1` / `110` / `111` |
| **S14** | **数据自迁移**（Optional `supersedes` Migration Helper） | 重型 `upgrade_compatibility`/SemVer/`upgrades[]`/8+22 升级文件，减权反致升级失败（`D-04`） | **Manifest**：仅需迁移时可选声明 `supersedes?: PluginUuid`（前代插件 UUID，不加 `migration_action`，迁移时机由新插件自行决定）；普通插件零版本、零迁移字段<br>**接口**：按需提供极薄只读 `services.predecessor`（同分区前代分库只读 `database()` 与 `files`；安装预览告知并落 `plugin:read-predecessor:<旧 UUID>` 长期授权，撤权立即失效守 `C-09`/`C-10`；可选勾选按新 Manifest 求交继承旧授权守 `C-11`），旧库不动留作备份 | `113-5` / `113-8` |
| **S15** | **插件间事件总线与统一失效广播**（Pub/Sub Events & Scoped Invalidation） | `subscribes` 禁通配并锁 `from_plugin_ids`；载荷硬顶 `16_384`；`services.ui.invalidate()` 无参无推送、`host.invalidateView()` 全局风暴（`RF-13`） | **Manifest**：`events?: { publishes?; subscribes?: [{ event_type_id, from_plugin_uuids?: string[] \| "*" }] }`（去 `type_version` 锁，支持 `BlobHandle` 引用）<br>**接口**：手动刷新经 `ActionService` 调用已声明的 `refresh.action`（`trigger: "manual"`）。已订阅事件可供 `refresh.triggers` 引用，精准 `services.ui.invalidate(target?)` 经单 SSE 送达目标帧或切片 | `113-4` / `113-5` |
| **S16** | **插件间类型化端口连线**（Typed Dataflow Wiring） | `default_source` 仅限随宿主内置插件（`XC-W`）；`SystemOutputSource` 带 `signature` 锁 | **Manifest**：`ports?: { inputs, outputs, input_groups }`（取消内置特权与 `signature` 锁，按 `artifact_type_id` ＋ `plugin_uuid` 对等匹配；外装插件安装单列出默认接线、同意后生效，§5.9 第 133 条）<br>**接口**：`onUpstreamReady`/`onUpstreamUnavailable` 经统一 `ExtensionHost` 全员平等交付 | `113-4` / `113-5` |
| **S17** | **对象放置、跨项目搬运 / 复制 / 转成**（Placement） | `500` 目标/`200` 字标题/`2000` 字摘要截断；`1500ms` 重试 + `300ms` 延迟（`RF-08`）；缺目标插件强阻（`D-14`） | **Manifest**：**不另建 `placement` 块**，沿用动作角色 `placement_relation` 与 `defineObjectMove/Copy/Export/Put/Remove`<br>**接口**：游标分页与流式搬运/复制清单、零静默标题截断、搬运遇未启插件原地一键启用 | `113-5` / `113-6` |
| **S18** | **终端的对象上下文**（原「对象工作终端」；2026-12-01 [决定 77](../post-anticorruption-roadmap/reference/decisions.md#decision-77) 修订） | 终端进程已归平台，上有两层：对象终端仅 Goals 在用，插件自己开终端的 `services.terminals` 只有置物架对话终端在用（已收进助理）；`sandbox-package.ts:51` 禁第三方用 `terminal:run`（`C1,C4`）；硬编码 `goal-status--`（`C4`）；仅支持单一输出目录（`D-10`） | **Manifest**：**不设 `work_terminals`**，对象终端这一层取消；插件自己用终端仍走 `services.terminals`（权限 `terminal:run`），全部插件同等开放、由插件控制；外部插件用它须在安装时征得同意（§3.4 第 2 条，同一问），判定主体是插件自己、按执行命令一类判，只读目录只能开只读终端（`D-10`）；助理终端不带入对象上下文（[决定 111](../post-anticorruption-roadmap/reference/decisions.md#decision-111)）<br>**接口**：人用的工作终端入口只在个人助理里（[`117-10`](../post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-10)），打开就是普通终端，助理能读内容接着办；助理终端与插件终端共用同一套底层（`horizontal/runtime-host` 与工作台终端零件），不另起一套；助理与 AI 不直接接插件开的终端，经该插件自己的动作使用 | `113-3` / `113-5` / `113-6` |
| **S19** | **项目引导与场景蓝图采纳**（Onboarding Intake & Blueprint Adoption） | `context-onboarding.ts` 硬写 Pages/Todo/Goals（`C9`）+ `1800ms`/`5000ms` 轮询 + `reload`（`RF-49`）+ 依赖 `grantText`（`BLIND-16`）；`30`/`80`/`128` 限额；`regenerable_demo` 特殊种姓（`D1-03`） | **Manifest**：沿用 `intake`（收 `code_root`/`documents`/`drafts`，不另建 `onboarding_intakes`）与 `adopts`（供任意插件参与蓝图采纳）；已删除 `demo_seed`/`regenerable_demo`（§5.9 第 134 条）<br>**接口**：引导 UI 按发现到的 `manifest.name` 动态插值，经 `attention`/`directory` 帧更新，绝不硬写具体插件名 | `113-5` / `113-6` |
| **S20** | **判断规则消费场景与成果验收对接**（Judgment Rules & Acceptance） | 内置保留默认规则键特权（`C1,C6`）；`home_dock_default` 仅 Inbox 独占（`C5`）；`40`/`8` 硬顶与三档机器核验官僚（`D-35`） | **Manifest**：`action_scenes?: ActionSceneDecl[]`（全员平权，去 `host` 保留键与 `home_dock_default`，以 `default_rule` 加入 `HOME_DOCK_SCENE_ID` 合成默认规则）；验收**不另建 `acceptance` 块**，靠许可 `acceptance:report/read` 声明即平权参与<br>**接口**：统一经 `molis:acceptance-review-requested` ＋ 不分档验收证据展示（三档层级已于 `113.1` 彻底拆除，`D-35`） | `113-5` / `113-6` / `113.1` |
| **S21** | **外部账号连接、集成拉取驱动、生图与本机 CLI 工具**（Connections / Integrations / ImageGen / Local Tools） | `INTEGRATION_DRIVERS` 4 家独占、禁第三方声明 `kind !== "source"`（`C7`）；35 家服务 + 36 家 OAuth + 8 处 `"image-api"` + `PLUGIN_OFFERS`（`C6,C7`）；`local_tools`/`image_generation` 禁沙箱（`C1`）；代理 `256KB`/`512KB` 硬限与 3 套 OAuth 轮询（`RF-48`） | **Manifest**：数据驱动统一 `integrations`（全驱动类型开放）＋ `connection_services`（移除封闭 35 家表，按 `C-04` 源策略校验；按决定 92①，外装连接器的 OAuth／远程 MCP 也由宿主执行，安装确认钉住方法、源站与回调，变更重新确认，凭据不下发插件，[S-101](../../docs/system/security-invariants/S-101.md)）＋ 平权 `local_tools`（去 32/4/24 硬顶）＋ `image_generation` 并入统一 `ModelProviderRecord`（`D5-06`，守 `A2` 禁非人类插件新建付费生图配置）<br>**接口**：流式连接代理（零 256KB/512KB 顶）＋ OAuth 完成事件经单 SSE 推送（删 3 套轮询）＋ 目录从 Manifest 现算「用到的平台服务」（删 `PLUGIN_OFFERS`） | `113-4` / `113-5` / `113-6` / `113.1` |
| **S22** | **按需帮助、自愿状态机与工作记录观测**（Help / State Machines / Observation） | `observation` 藏于编译期 `registration.ts`（`C5`）；`UI_HELP_LIMITS` 16/12/12 + 600/2000 截断；`STATE_MACHINE_DECLARATION_LIMITS` 32/64/256 + 仅 `host` 强检（`C1`）；观测 60 次/分与 2 万/天硬顶 | **Manifest**：`ui.help`（去 16/12/12 与 600 字顶）＋ 按需自愿 `state_machines`（去 32/64/256 硬顶，运行期仅拦越权非法状态转移，`D-07`）＋ 可序列化 `observation?: { coverage? }`（从 `PluginRegistration` 迁入 Manifest，全员平权）<br>**接口**：统一经 `ObservationSink` 异步记录，按修订后的 **`L5-15`** 仅保留 64 MiB 磁盘保护与 90 天滚动清理（已于 `113.1` `A4-1` 删除 `20,000`/天硬顶） | `113-4` / `113-5` / `113.1` |

> **终态 `UnifiedPluginManifest` 结构要点（`113` + `113.1` 决定 87 `A3` 收口）**：唯一身份 `plugin_uuid`（展示层可选 `official?: true`，运行期 0 分叉），零版本号/零签名/零 `output_schema`/闭集锁；存储与运行层统一 `databases.partition`、`owner_files`（流式句柄）、`routes`（buffered/stream）、`background`（`jobs`/`wakeups`/`concurrency`）、`local_access`；协作层按「参与在动作角色上、策略在块上」按需（Opt-In）声明——`ui`（含 `113.1` 新增的 **`ui.icon`** 平台图标/清洗 SVG 与 **`ui.views[].toolbar_actions`**，以及 `record_kinds`/`embeddable`/`keys`/`deep_link_aliases`/`keep_alive`/`refresh`/`help`）、`home`（`refresh`）、`presentation`、`overview_projection`、`mainline`（`refresh`）、`artifacts`/`process_items`、**`file_handlers`**（`113.1` 新增）、`attention`、`badges`（`refresh`）、`settings_entries`/`person_settings`、`actions`（含 `search_source`/`intake`/`attach`/`subject_context`/`composer_source`/`placement_relation` 等角色与 `invalidates`）、`methods`、`agent`、`memory_scene`、`sync`、`push`、`supersedes`（无 `migration_action`）、`events`、`ports`、`adopts`、`action_scenes`、`integrations`、`connection_services`、`image_generation`、`local_tools`、`state_machines`、`observation`。不再重复建 `capture`/`context_providers`/`scheduling`/`settings`/`acceptance`/`home.widgets`/`ui.assets` 7 个冗余块。

### 5.8 代码复查补漏清单（`SUP-01` ～ `SUP-11`，2026-11-29）

对照 §4、§5 的底账再扫一遍全仓限制类错误码、上限/超时/过期常量、强制确认与必填原因、单机版本比对后，下列 11 处此前没被点名，读代码确认会拦用户或悄悄丢数据，随所属子项一并拆除（只删不加，不引入任何新检查）：

| 编号 | 归属 | 位置 | 现在的行为 | 处置 |
| :---: | :---: | --- | --- | --- |
| **SUP-01** | `113-6` | `modules/projects/src/project-guidance.ts`、`packages/contracts/src/modules/project-guidance.ts` | 项目说明单条超 4,000 字、总量超 32,000 字拒存 | 去掉长度上限（进模型的预算按已选模型派生） |
| **SUP-02** | `113-6` | `apps/local-host/src/connector-setup.ts`、`connector-management-actions.ts` | 重新授权连接须带上次读到的修订，对不上报「原连接已变化」 | 单机以最后一次保存为准，去掉修订比对 |
| **SUP-03** | `113-3` | `apps/mcp/src/context-tools.ts`、`packages/contracts/src/modules/runtime-project-context.ts`、`modules/projects/src/workspace.ts` | 外部 AI 工具关联、解除、新建项目必须带 `user_confirmed: true` | 去掉该标记（由调用方自填、不构成保护）。关联、解除、新建本身不是授权，不再要确认；关联进来的目录 Molis 的 AI 默认只读，「可读写」由本人在 Molis 里开一次、之后一直有效，不给外部工具的调用开写授权的例外（§5.9 第 34 条，取代原「按行为即授权落账」） |
| **SUP-04** | `113-3` | `apps/local-host/src/agent-review-http.ts` | 把结果不明的操作标成「没发生」须再带 `confirmed: true` | 一步完成，可撤销 |
| **SUP-05** | `113-6` | `apps/local-host/src/contextual/contextual-create.ts` | 就地新建后的撤销 30 分钟过期、最多留 50 条 | 去掉倒计时与条数上限 |
| **SUP-06** | `113-6` | `apps/local-host/src/drafting/draft-service.ts` | AI 起草 25 秒超时即判失败，输出限 1,200 token | 改为可取消的等待，输出上限按模型派生 |
| **SUP-07** | `113-3` | `packages/contracts/src/services/project-approvals.ts`（`project.approvals.rules.change`） | 设置或撤回项目审批规则必填原因并比对修订 | 原因改选填，去掉修订比对（对具体对象版本的本人决定仍核对精确版本，不在此列） |
| **SUP-08** | `113-6` | `apps/local-host/src/assistant/assistant-delegated-delivery.ts`、`modules/acceptance/src/replica.ts` | 验收证据超过 8 条的部分被悄悄丢掉 | 不截断 |
| **SUP-09** | `113-6` | `horizontal/agent-host/src/reviews.ts`、`horizontal/mainline/src/index.ts` | 后台任务等待处理的审查只记前 10 个 | 不截断 |
| **SUP-10** | `113-5` | `apps/local-host/src/material-local-page.ts` | 网页资料正文超 4 MiB 不保存正文 | 并入 §5.7.2 的流式与 `BlobHandle` 旁路 |
| **SUP-11** | `113-6` | `apps/local-host/src/context-onboarding-service.ts` | 上手导入时单份材料标题信息过长直接报错，要用户缩短标题 | 自动分批，不让用户改标题 |

**单机版本比对的其余落点**：除已点名的主线、角色、技能与工坊外，记忆、服务连接、蓝图采纳、首页布局、待办整理、便签等处的 `expected_revision` / `expected_version` 同样按铁律处理——单机保存不因版本比对失败；只保留多端真并发的冲突出口（`C-12`）与「本人决定核对精确对象版本」。

### 5.9 波 0 对账后的补充裁决与口径（2026-11-29）

波 0 把各线清单逐条对到代码后，下列各点与原文不一致或原文没写清，以本节为准。

**用户裁决**

1. **资产唯一 UUID、别处只存引用，取消跨库同提交；项目库不存产物。** 每个资产（对象、固定版本、文件）在产生时得到一个唯一 UUID，事实只写在它主人的那一个库里。其他地方（成果库、待你处理、主线、搜索、总览、放置、Goal 的交付物等）只保存「主人的 `plugin_uuid` ＋ 资产 UUID ＋ 当时的信息（标题、类型、时间、修订号）」，需要现况时向主人读；不再回写主人的行，主人也不在同一个事务里写别人的库。由此：
   - **项目库只存引用，不存产物（用户同日补充）。** 成果库里的一条成果就是「资产 UUID ＋ 当时的信息」；固定下来的正文与文件留在主人那里（主人的库，或按 UUID 存取的统一文件存放处，由合同台定），按 UUID 取。
   - **多人共享按 UUID 上传下载（用户同日补充）。** 发布时由发布的人把真实产物按 UUID 上传到服务端；其他成员本机先只有引用，要用时按 UUID 从服务端下载。同步的是引用，产物按需取。
   - 「固定为成果」因此是主人先在自己的库里留下这一版（一个库、一次提交），成果库再登记引用；登记可重试、可从主人重建，两步不需要同提交。`pinned_rows` 声明、插件行上记成果编号与版本的回写列、待完成列、中断恢复逻辑与 `pinnedJournal` 一并删除。
   - goals、feed、inbox 迁库后，自己的事件与流水随库走；「待你处理」与上下文关联改为平台按引用登记、经精准失效刷新，可随时从主人重建。
   - 没有任何库再需要跨文件原子提交，§3.1 的「全员 `WAL + NORMAL`」不留例外；`packages/storage` 的跨库事务原语退役。
   - 重试靠 UUID 幂等（同一个 UUID 写两次只算一次）；主人那边的对象被删后，引用凭当时的信息照常显示，并标明原对象已不在。

   细则由合同台在 `113-3A` 设计稿里给出，按线落到 `113-4`（存储原语、六插件迁库）、`113-5`（Manifest 契约）、`113-6`（成果库与插件适配）。本批落本机形态：引用、按 UUID 取产物的接口、同步协议以 `plugin_uuid` ＋ 资产 UUID 为键；并把产物的上传下载接到同步服务端**现有**的按摘要产物仓（服务端不改），否则同一个人的第二台设备会打不开固定版本。项目成员之间的权限与清理规则归后续同步与服务端批次。产物存放处在 Home 级，按 UUID 读取时核对调用方能不能读产物所在的分区（守 `C-11`）；主人停用或卸载期间，成果库已有的条目照常列出，不因主人读不到而清掉。
2. **验收证据不分档。** `D-35` 取「档位整个去掉」：删 `acceptance_checks` 的 `tier`/`kind` 约束、「证据层级只能由平台判定」这条规则和对应的不变量；界面如实显示是谁报的、跑了什么命令、结果是什么。
3. **提示词。** 面向用户的提示词全开放改写；不面向用户的内部提示词（现 `override_policy: "protected"`，第 `127-1` 批统一合并为 `internal`）不在设置里展示，不导出，也不接受改写、重置、导入或同步覆盖。本批 `113` 只落行为（U 线在列表与导出中隐藏、保留写入/重置/导入/同步四路拒绝），不引入临时布尔字段 `internal?: true`；三类枚举（`editable` / `internal` / `user-owned`）与正文哈希去版本合同统一在 `127-1` 一次切换（[决定 74](../post-anticorruption-roadmap/reference/decisions.md#decision-74)）。
4. **创作台空窗可接受。** 创作台在波 2 就删旧 DSL 与回放棘轮（`pnpm studio:replay` 随同一 PR 退役，不留到 `113-8`）；新创作台写出的插件要到波 3 单扩展进程合入后才能安装试跑，期间 main 上「能写、能打包、装不上」。

**用户裁决（同日第二批，弹窗答复）**

5. **真凭据文件补进「AI 读不到」名单。** `id_ecdsa`、`id_dsa`、`.netrc`、`.git-credentials` 与 `~/.ssh`、真 `.env` 同等对待（守 `C-03`），落在上游 `113-7`。
6. **重复调用、连续失败不自动中止。** 保留检测，但只做两件事：把「已经重复了几次、连续失败了几次」如实放进模型当轮的上下文，由它自己判断要不要换做法；同时给界面发一条提醒，用户可以一键停下。平台不替它判失败、不强停。
7. **断线自动重试，有次数上限。** 模型流中途断开时自动重试，默认最多 2 次，可配置；用完如实报错，不无限重试。
8. **上游 CI 改动整包同意**（`113-7` 的门禁那一组，单独一个 PR）。
9. **繁琐型门禁整堆拆除。** 版本标记对总表、各类「只许变小」的数字锁（函数与文件长度、调用次数预算、样式条数、页面资源与首屏字节）、点名具体插件的边界规则、动作格式快照、手写建表计数、文档链接格式检查，全部退出门禁；页面资源与首屏字节改成想查时手动跑的工具。类型检查、构建、测试、安全不变量、密钥扫描、依赖成环检查与 macOS 安全作业保留。§6.2 第 1 条照此执行。
10. **沾安全的四道检查分别处理。** 官方集成插件「签名与版本字段在不在」的检查随 `113-2` 拆（它不验签）；官方集成插件标识的固定前缀检查，随身份换成 `plugin_uuid` 那次改动拆；命令行与 MCP 管理入口写法的扫描先留，T 线确认已有行为测试在断言「越权会被拒」之后，随 goals 拉平的提交删；安装包文件齐全的自查保留。
11. **删门禁连带删它的自测，被自动安全检查拦下时不绕过。** 由门禁线在自己的会话里用弹窗向用户说明要删哪道门禁、连带删哪几条自测，用户本人放行后再做；其他会话不代做。

12. **对象移到别的项目时，已固定的版本跟着走。** 在项目 A 固定过的各版随对象一起到项目 B，B 的成果库列出它们、序号接着编；A 的成果库不再列出，A 里引用过它们的地方显示「已移到 B」，照样能打开。

13. **不可逆的界面操作，批准并记住后在该站点长期有效**（2026-11-29 弹窗）。AI 在某个网站或应用上点一个标为不可逆的按钮，用户批准并勾了「记住」之后，它在同一处的同类不可逆操作不再问；保持现状，不改成只在本次任务内有效，也不改成每次都问。没勾「记住」时照旧每次问。上传仍只被点名上传的批准覆盖。
14. **抓网页、网页搜索、语音转写算读，不弹审批**（2026-11-29 弹窗）。内网与云元数据地址照旧拦（`C-04`），关掉联网开关后照旧不出网。
15. **为「创作台专项」留位的五条前瞻要求**（2026-11-29）：Agent 主循环能挂由角色定义的子代理、Advanced Settings 的形状给角色留位置、沙箱预览有无头浏览器打得开的地址且同一草稿的构建、测试、预览并发不互踩、草稿归个人不归项目、删旧 DSL 时保留 7 个动效。细则与统筹的对照说明见 [113.md「K 线前瞻要求」](../post-anticorruption-roadmap/reference/batches/113.md#batch-113-studio-forward)；本批只留位置，不做专项功能。

16. **`109` 带来的 Git 变慢：先合入，在本批修**（2026-11-30 弹窗）。Git 搬进插件后，每条 Git 命令经执行服务（`services.vcs`）都先重做两项 `S-53` 检查：确认目录就是仓库根，关掉仓库配置的内容过滤程序。Git 的合入与读取约慢到原来的 3 倍，命令越多越明显。`109` 不为它调高超时、不改检查、不把相关用例放进隔离名单；修法归本批 B 线的 Git 写手（执行服务在 `apps/local-host/src/plugin-vcs-service.ts`，X 线为这一处让出文件）：同一次动作里这两项检查只做一次，`S-53` 的拒绝不放宽。这属于动安全边界，方案先过评审，拒绝测试保留。
17. **换包等上游全部做完再开始**（2026-11-30 弹窗）。上游改 Work 接口的最后一个 PR（错误码与导出清扫，提交 `909b992a4`）已合入，但 Work 侧不提前准备：上游剩下的各刀（不改 Work 接口）连同文档收尾都合完之后，由统筹弹窗请用户确认具名提交，再开始换包。在那之前不动 `vendor/prologue-sdk/`，也不写换包改动。
18. **Home 恢复 = 换回快照，一律以备份为准**（用户 2026-12-01 亲自裁决，推翻 2026-11-30 的「保持删除」；原话「所有，统一按备份的为准，备份后的都不生效，最简单。后续做服务端同步再说」）。`D-57` 的整份热备恢复后，Home 回到快照那一刻：快照之后新建、修改、删除或停用的会话、记忆与其他内容一概不生效，快照里有的都回来，不记删除记录、不在恢复后重删。被换下的内容整份放进 `restore-originals-<op>/`，由用户手动清（用户原话「留着，由我手动清」）。例外只有三类，逐项见 [Home 数据归属 §7](../../docs/system/HOME-DATA.md)：① 凭据材料——密钥、不许进快照的凭据、浏览器与已装工具现在的登录状态留在原处，快照之后才连上的客户端凭据移进原内容，恢复后不再有效；② 可再生与程序文件——缓存、派生库、受管工具的程序安装记录留在原处；③ 用户定的同步状态与输出目录——设备同步状态与本机约定「不退，保持现在的」，`outputs/`「维持现状，不进备份」。内容回退后与服务端的对齐归以后的服务端同步。

19. **人用的工作终端入口收进个人助理，Goals 的终端在本批删掉，插件用终端的能力保留**（2026-12-01 用户提出并弹窗三条，[决定 77](../post-anticorruption-roadmap/reference/decisions.md#decision-77)）。终端进程本来就归平台，「对象终端」这一层只有 Goals 在用。用户定：人用的工作终端入口放在个人助理里，打开时把当前操作、页面或事项的上下文一次带进去（2026-12-22 [决定 111](../post-anticorruption-roadmap/reference/decisions.md#decision-111) 改为不带入，助理读终端内容接着办）；对象终端这一层取消，`S18` 原定的 `work_terminals` 不做。Goals 页面里的终端区和相关逻辑随 Goals 改成统一页面隔离一起删、不搬（用户选「113 批里就删，接受空窗」），归做 Goals 页面迁移的那条线。插件自己用终端的能力要有（用户原话：「能力要有，但是要复用底层同一套基础设施，插件调用终端的能力后续不直接被个人助理使用，而是个人助理或者AI通过插件的接口来使用，这个是插件控制的」）：`services.terminals`（`terminal:run`）保留并对全部插件同等开放，与助理终端共用同一套底层；个人助理和 AI 不直接接插件开的终端，要用就调该插件自己的动作。助理里的终端在 [`117-10`](../post-anticorruption-roadmap/reference/batches/117.md#batch-117-item-10) 做。统筹按原则定的两点（非用户原话，可改）：对象终端这一层在 Goals 放手后没有使用者，同批删净，只留共用底层；Goals 原来给终端的那段推进说明，改用 `S06` 的对象上下文申报提供。同日补两条用户决定（弹窗）：外部插件要用终端，**安装时问一次**（选项原文「安装时问一次（推荐）」，并入 §3.4 第 2 条的同一问，可撤回；随应用自带的视为已同意）；**置物架的对话终端也收进助理**（选项原文「也收进助理」），本批删掉置物架里这个入口，`117-10` 的助理终端接上，之间空窗（2026-12-22 [决定 111](../post-anticorruption-roadmap/reference/decisions.md#decision-111)：不再接）。统筹再补三点（非用户原话，可改）：`terminal:run` 的判定主体是插件自己、按执行命令一类判，助理或 AI 经插件动作间接跑终端时不因此变宽；助理终端「仅限本人」做成入口限制，不做成可授予的权限；插件终端同样守「只读目录只开只读终端」（`D-10`）。角色页那块终端能向已在跑的进程输入和停止、不能开新进程，不算工作终端入口，不动。

20. **本人自己配的局域网模型服务与工具服务，本批不放开**（2026-12-01 弹窗，选项原文「这批不放开，以后再做」）。场景：在家里或公司局域网里自己装了一个模型服务（例如 Ollama，`192.168.1.20`）或内网 MCP 工具服务，在 Molis Work 里亲手填上地址。本批只做到：本机回环上的模型服务免钥匙可用。局域网地址的模型服务与 MCP／OAuth 端点仍连不上，推迟到后续批次。因此 §1.3 `C-04` 括号里的「用户自配局域网 Ollama/MCP」、§5.4 `BM-1084` 的「局域网 HTTP Ollama」与 `SLIM-11`「原生支持 Ollama 无密钥」的局域网部分，本批不兑现；`BM-1084` 的 Azure `?api-version=` 一半照做。本人亲手粘贴的内网链接照 `D-19` ① 放行，不受这条影响。排到哪一批由统筹在 113 出口排（统筹建议并入 [`62-2/3`](../post-anticorruption-roadmap/reference/batches/62.md#batch-62-item-2) 的出站外网边界，非用户原话，可改）。2026-12-17 用户改定（[决定 106](../post-anticorruption-roadmap/reference/decisions.md#decision-106)）：连同原 `62-2` 整项移到 [`SRV-9`](../post-anticorruption-roadmap/reference/batches/srv-9.md#srv-9-item-1)，`1.0.0` 不带。

21. **凭据文件名单只拦 AI、插件与外部工具，本人亲手选的可读**（2026-12-01 弹窗，选项原文「只拦 AI 和插件（推荐）」，细化第 5 条「AI 读不到」）。场景：本人在资料或导入里亲手选了项目里的 `.env` 或一个 `key.pem`。凭据路径名单对非本人主体（AI、插件、外部工具与 MCP）是地板，一律拒；本人亲手选的照常可读、可导入，本人只受路径穿越与链接逃逸两条地板。「本人」按可信调用上下文判定，不从输入读。名单里超出用户点名的条目，在合同小 PR 里逐条写理由。

22. **AI 跑一条命令不设 5 分钟墙钟强杀**（2026-12-01 弹窗，选项原文「去掉，只留手动停（推荐）」）。场景：Coding 里 AI 跑一次完整构建或测试要 8 分钟。不再到点强行停掉、算失败；保留随时可停，跑了很久给提醒，提醒不终止、不算失败。下面「跑命令单次上限保留 5 分钟」的统筹口径作废。上游若需再改，换包的具名提交随之更新，换包前再经用户确认。

23. **子任务对外写的结果不明时，整组先停写、等本人确认**（2026-12-01 弹窗，选项原文「照这样做（推荐）」）。场景：AI 的一个子任务刚往外发了一封邮件，网络断了，不知道发没发出去。同一组 AI 工作里的其他写操作先暂停，本人看到一张卡，点「已经发生／没有发生」后继续；读照常。下面「孩子的写结果不明时，整棵会话树先停写」原为统筹口径，现为用户决定。

24. **AI 派出的子任务一律挂在任务板上，只读的也不例外**（2026-12-01 弹窗，选项原文「两个都上板」；用户原话「我们无论如何都要求要挂在任务板上」）。场景：助理在普通聊天里派了两个子任务，一个去改文件，一个只是去查资料。两个都要在任务板上各有一格，本人看得到。`D-52` 里「纯只读子代理免上板」与「普通对话懒建板」两句作废：上游不做去绑板。~~Work 保持每一轮自动建格绑定~~（这半句由第 27 条取代：一格是一件独立任务，不是一轮）。只读旁支的快路径仍在换包前补做（选项原文「换包前补做」），但只做「起步更快」，不做「不上板」；做不到明显更快就如实回报，再问用户。**实测后的回报与裁定（同日弹窗，选项原文「做大改，换包前完成」）**：现在从派出到子任务开始干活，任务板内容少时 5 ～ 7 毫秒，很满时约 0.1 秒，同时派 4 个时最慢的约 0.5 秒，慢在每次上板都把整张板重写一遍；小改只省约两成，用户选把任务板改成每格单独存，换包前完成，换包时进行中的任务板清空，不写旧数据的兼容读取。

25. **不指定角色的子任务就是助理自己的分身，继承本人的记忆、偏好和事实**（2026-12-01 弹窗，选项原文「对，允许不带角色」；用户原话「这类场景就用助理，记忆偏好事实什么的要继承，换包前要做」）。场景：助理派一个子任务去整理材料，没有给它指定角色。它不该像「换了个人」，而是带着本人记下的偏好和事实去做。上游在换包前补上继承（`D-48`、`SLIM-18`），Work 同时放开「子任务不带角色就拒绝」。分身的工具与权限不超过助理自己。

26. **上游三项本批不做、往后排**（2026-12-01 弹窗，三项选项原文都是「推迟（推荐）」）。① 缓存命中的费用折算与估价（`D-50` 余项）并入 `62-0` / `75-A`；Work 目前没有设费用上限，碰不到。② 护栏超时只提醒、不打断（`D-46` 余项）等 Work 真装护栏的那一批一起做，连同「被跳过时给本人一个提醒」；Work 目前没有装护栏。③ 外部工具服务的连接超时、空闲超时与自定义登录头（`D-22` 的 `HP-15` / `HP-16` 余项）排到后面做外部连接的批次；这之前由 Work 给每个服务设的单次请求时限（1 秒到 10 分钟）兜住，本人也能随时点停止。

27. **任务板按对话分，项目常驻板只放跨对话的事；板上一格是 AI 判断出的一件独立任务**（2026-12-01 用户提出并弹窗核对，选项原文「对，三条都是我定的」）。用户原话：「任务板不是项目粒度的，任务板是对话粒度的！！！！！可以有一个项目常驻的用来跟进跨对话的内容」。① 每个对话一张任务板，这个对话的步骤、子任务、续跑都只在它自己的板上。② 项目另有一张常驻板（选项原文「每个对话一格 + 交办（推荐）」）：每个进行中的对话占一格（在干什么、状态、动了哪些文件），加上对话之间的交办和等待；对话内部的步骤不上项目板。③ 按对话分板之后「每格单独存」的存储改动仍然做（选项原文「仍然做」）。④ 上板的粒度，用户原话：「不是消息粒度！！是让AI判断哪些是独立任务，上板」——一格不是一条消息，也不是一轮；AI 派出的子任务一律上板（第 24 条）不变。**取代**：早先「一个项目一张常驻板、所有对话的块、计划步骤、子任务都挂在上面」的决定（`specs/prologue-adoption` §4.6.10 的 B 与上游任务板协作决策记录），以及 Work 现在「能协作的每一轮自动建一格」的做法。**落法未定**：上游与 Work 两边的方案、工作量和归哪一波由 R 线、A 线先出，拿不准的地方带具体例子再问用户；上游要改的部分必须在换包前。

28. **任务板的规矩和用法靠提示词讲给 AI，给上下文而不是加管控**（2026-12-01 用户原话：「同时要把这个部分的Prompt管理设计好，提供Context Over Control，让AI知道任务板的使用规矩和使用办法。」）。第 27 条把「什么算一件独立任务、要不要上板」交给 AI 判断，这个判断不靠代码里的硬规则、正则或特例去拦，而是把任务板是什么、什么时候开一格、怎么拆、怎么回报、怎么交办与等待、对话板与项目板各放什么，写成一份有主人的提示词交给模型。这份提示词按[提示词治理](../archive/prompt-governance/spec.md)（决定 67、74）登记、定主人、过缓存与评测口径，不散落在各处字符串里；上游带的任务板工具说明与 Work 侧的提示词要对得上，同一条规矩只写一处。代码只守底线（子任务一律上板、迟到结果不改写换代后的尝试、取消后的调用不再写业务记录），其余交给上下文。方案由 R 线、A 线随第 27 条一起出。

29. **任务板在上游是一项与粒度无关的独立能力，按什么粒度用由下游定；旧做法两边都删**（2026-12-01 用户提出并弹窗核对）。用户原话：「我指的是这个是独立能力，这样下游不管是会话还是项目还是什么其他粒度可以自己控制，TaskBoard本身提供的能力是独立的，取决于下游 如何使用」。① 上游的任务板不认识「项目」「对话」，也不替下游决定一张板对应什么；第 27 条的「每个对话一张板」「项目常驻板每个对话一格」是 Work 这个下游自己的用法，不是上游的概念。② 旧做法直接删、不和新做法并存、不留兼容（选项原文「对，Work 和上游的旧做法都删（推荐）」）：一个项目一张板的预设、每个会话占一块、每一轮自动建一格、只有同一张板上相邻的才能交办，以及散在各处写死的任务板规矩。**统筹按这句话定的落法（非用户原话，已告知用户，可改）**：上游只提供原语——按下游给的键建和取任意多张板，格、尝试与代次，把一轮绑到下游指定的板和格，板内与跨板的交办和等待，读与汇总；上游的代码和工具说明里不出现预设的粒度，也不替下游自动建格。**不变**：子任务一律上板由代码保证（第 24 条），迟到结果不改写换代后的尝试、取消后的调用不再写业务记录这些底线，以及「每格单独存」。方案仍由 R 线、A 线出，上游要改的在换包前。

30. **用户确认任务板重构方案：没有特殊化、能力平台化、AI 执行链路更清晰，代码干净**（2026-12-01 夜）。用户原话：「按这个方案做吧，其他线无关的继续推进，你只要知道我的诉求，我要求没有特殊化，能力平台化，让整个AI执行链路逻辑更清晰，你来继续推进即可」「代码架构，调用链路，代码逻辑，都要清晰干净，分层要清楚，去除无用代码，开干吧。」方案全文与验收编号在[任务板重构](../archive/taskboard-refactor/spec.md)。**用户在方案文档里逐条定的（原话）**：① 「没有主会话这个概念，因为主会话在产品上也是标签可以关闭的，不关就不结束，关了就结束，纯对话粒度。没有主会话这个概念」；② 「item之间也要支持设置依赖关系，这由AI根据上下文判断，依赖关系折射的是推进顺序，在某个任务完成之后可以推进下一件，同时还有从属关系，子任务完成才算父任务完成」；③ 「计划天然就会录入taskboard的内容，plan是个产品功能，比如用户在对话里用/plan唤起对话模式，那么最终输出的Plan在执行的时候要转化成TaskBoard」；④ AI 开格不用人先确认：「按建议，直接做就行，提供功能，当用户要求的时候AI可以调用工具罗列TaskBoard上的计划」；⑤ 项目板的界面：「后续批次统一设计」；⑥ 助理里把「主对话」当特例的行为：「去。不特殊化」；⑦ 「另外针对全文，写清楚TaskBoard对外提供的API以及能够给LLM暴露的各类Tool，Work要用上」；⑧ 方案第 8 节问题 3 ～ 8：「这几条都按建议」（项目板只放有未完成格的对话、AI 可直接跨对话交办、两套委派换包后合成一套、AI 每轮的待办清单保留且不算上板、任务板提示词先不开放给人改）。**随整份方案确认、按统筹建议定下的（非逐条原话，可改）**：一轮同一时间只持一格，做完可以接下一格；子任务能在自己那一格下面拆格、不能再派（已告知用户：若认为这也算特殊化，说一声就放开）；被停掉的格之后续跑可以重开、代次加一，取代此前「整张板取消后再续跑直接拒」的统筹口径；上游把主流程与任务板之间收成一个接口；关掉对话的标签就立即停这一轮、没做完的格取消、项目板上它那一格撤下，不弹窗，重新打开用同一张板接着做。**验收口径（统筹按用户两句话定的落法，非用户原话，可改）**：每个 PR 的描述单列四段——分层（谁调谁，不许反向或跨层）、调用链路（同一件事只有一条路）、删掉的（这次改动让没人用的代码同刀删）、没做的与为什么。**顺序**：上游先合续跑上板，再依次是板的核心、主流程接口、绑定分级与工具，然后跨板与每格单独存两刀并行；Work 的提示词骨架可先做，主体与换包同一刻落，提示词终稿、评测与两套委派合一在换包后。去掉助理特例后没有着落的行为，带具体例子再问用户。

31. **去掉助理「主对话」特例后五件没有着落的行为**（2026-12-01 夜弹窗，承第 30 条⑥「去。不特殊化」）。① 没人在对话里发起的后台任务办完了怎么告诉用户（例：在「图片」页点了生成就去做别的，图片生成完或失败）：选「自动新开对话汇报」——系统替用户新开一个对话，助理在里面说两句总结和建议；没有选「只发通知」，所以 2026-11-14 决定 48 里 AI 汇报的那一句保留，只是落点从主对话改成新开的对话。② 闲聊上不上事项线，用户原话：「这个会话不关就是了啊？为什么这么绝对，可以不在事项线啊，能理解吗」；举例核对后选「对，就是这样」：问一句「今天周几」是一个普通对话，标签开着它就一直在、接着在里面问别的还是这一个对话，它不出现在事项线上；只有对话里有事在办、在等用户确认、或有后台任务没办完时才出现在事项线上，办完从线上退下，对话本身还在。③ 前面没有任何对话开着时在输入框说话：选「新开一个对话」；项目、事项只决定新对话归在哪，不再决定「找哪一件」。④ 「先马上回应、耗时的活交后台、不让人干等」的做法：选「所有对话都这样」，并进所有对话共用的提示词。⑤ 对话中途把对话方换成某个 Character：选「同一对话换角色」——还是这个对话，从下一轮起由新角色接着说，前面的记录都在。**统筹按这五条定的落法（非用户原话，可改）**：① 里系统新开的汇报对话办完后不在事项线上，另发一条通知指向它；「只汇报、不能写」的角色保留，名字里去掉「主对话」；某个对话自己派出去的后台任务照旧回到那个对话。合同里 `AssistantWork.main`、`AssistantSendInput.main` 两个字段删除，旧数据不迁。这一组改动不依赖换包，由 A 线单独开一个 PR，先于任务板的 Work 主体合入。

32. **对话没有「已关闭」这个状态；关掉最后一个标签仍然停，但先确认**（2026-12-01 夜弹窗，修订第 30 条里问题 13 的「不弹窗」）。起因：去掉主对话特例后，助理岛和 Coding 标签内切换会话都没有「关标签」这个动作，「关了就结束」落不到这些界面上。用户原话：「参考成熟的Harness，可以Archive或者delete，但是点开就继续开，不存在一个显式的关闭对话状态，能理解吗」；举例核对后：「关标签仍然停，切换不影响，关标签的时候额外确认一下」。① 对话的生命周期只有三种：在、归档、删除；点开就接着用，没有「已关闭」。② 在助理岛或 Coding 标签里切到别的对话，不影响原对话正在跑的那一轮和它的后台任务，界面上也不给「关闭对话」的控件。③ 关掉工作台里这个对话的最后一个标签，仍然停下正在跑的那一轮、取消没办完的格、撤下项目板上它那一格，但关之前先确认；重新打开用同一张板接着做，分屏里只关一格不算。④ 归档与删除同样先结束再执行。**统筹按这句话定的落法（非用户原话，已告知用户，可改）**：只有存在正在跑的一轮或没办完的格时才弹确认，没有就直接关；「结束」只有一个平台动作（`agent.conversation.end@1`，只给用户入口），由工作台直接调用，三个触发点（确认后关最后一个标签、归档、删除）走同一条路，Coding 与助理不各写一份；宿主按对话主人在 Manifest 里声明的收尾动作调用，平台不点名 Coding 或助理；结束之后，被停下那一轮晚到的写入不落库。
   **2027-01-01 一骏定补做（前面第 ③ 条原来没有实现）；以下落法由执行会话定，非用户原话，「只剩没做完的步骤不问」一条除外**：本人关掉一个对象最后一处打开的地方时（标签、整组、自建分组、右侧栏），现读一次它的主人在这个项目里的后台任务，看有没有给出「收尾」命令（`BackgroundTaskCommand.role: "end"`，由主人自己声明，平台不点名，只认主人给自己对象的）。有就先问「「…」还在进行」，按「停下并关闭」后运行它，停下了才关；停不下就不关。没有就直接关；读不到时，页面刚才还看到它在做就不关，否则直接关。右侧栏或分屏另一半还开着同一个对话，不算最后一处。Coding 给出的收尾停下这一轮、子任务和后台命令，取消没做完的步骤。**只问还在进行的**：这一轮结束后只剩没做完的步骤，不问也不取消，留着接着做（2027-01-01 一骏答「可以，不问」，替代上面统筹写的「没办完的格时也弹」；与[决定 142](../post-anticorruption-roadmap/reference/decisions.md#decision-142)「还要接着办的留在暂停中」一致）。
   **统筹按「统一权限、不特殊化」定的一条（非用户原话，已告知用户，可改）**：谁能读一张对话板、谁能往别的对话交办（即 `board-plan` 跨板交办通道），不由任务板自己写规则，一律问统一权限服务——两个普通项目之间拒绝；个人空间里勾选了某个项目时，可以读那个项目的对话板、经 `board-plan` 向它交办，取消勾选后拒绝。上游的 `boardAccess` 只是问下游的口，不内置「同项目」之类的判断。（与第 46 条的 `session-send` 直接发信通道及已退役的 `handoff` 通道分属三条独立原语，互不覆盖。）

33. **内置插件不留好读的短名，网址、深链、存储全用 UUID**（2026-12-01 夜弹窗）。场景：`git`、`todo` 这类短名在约 48 个产品文件里被当成第二个身份——项目里装了哪些插件按短名存、面与视图的键、目录条目写成「内置的用短名、别的用 UUID」、深链与同步数据也带它。问「网址和深链里还要不要留一个好读的短名」，用户选「不留，全用 UUID」：所有插件一个样，没有第二套名字；网址那一段不好读、旧链接失效（没有用户，不迁移）；界面上显示的仍是插件名字。落法（统筹排，非用户原话）：单开一个机械窗口 `W1-f`，排在 `W1-e` 之后、波 2 出口之前，C 线主写；成员关系存储、路由、深链、同步数据形状一次改到 UUID，不留按来源的分支。

34. **外部 AI 工具经 MCP 关联进来的目录，Molis 的 AI 默认只读，本人开一次才能写**（2026-12-01 夜弹窗，改 `SUP-03`）。场景：Claude Code、Cursor 这类外部工具经 MCP 把本机一个文件夹关联到 Molis 项目；关联本身不再要确认（`user_confirmed` 由调用方自填、不构成保护，照旧去掉）。问「关联完以后 Molis 自己的 AI 能不能马上往里写」，用户选「先只读，我开一次才能写」。原因：写授权只认本人，系统分不清这次关联是本人让外部工具做的还是外部 AI 自己决定的；关联即可写等于外部 AI 能替本人给 Molis 的 AI 开写权限。落法：MCP 可以新建、关联项目和目录；关联的目录默认可读、不写 `dir:write`；「可读写」由本人在 Molis 里开一次，之后一直有效。

35. **方案和开发从宏观出发，调用链、边界、实现都遵循长期方案**（2026-12-01 夜，用户原话：「补充一下，方案和开发，要从宏观出发，调用链，边界，实现都还是要遵循长期方案」）。统筹的落法（非用户原话，已告知用户，可改）：审方案和 PR 先问「长期方案里这件事的入口、事实主人和调用链是什么」，实现落在那条路上；逐点补丁、临时包装、与已定决定相反的捷径不过，除非写明本批内哪一步收掉；这一条并入方向审阅的问题清单（第五问），报「挡合并」而不是「以后再做」。

原第 36 条移入[统筹口径「统一权限服务的写入」](#permission-grant-writes)，后续裁决保留原编号。

37. **门禁脚本数「平台代码里写死的插件名」时，插件 UUID 改从 Manifest 收集**（2026-12-01 用户原话：「门禁那条同意改，继续推进」）。`scripts/gates/source-counts.mjs` 的 `pluginUuidsOf` 原来从语言文件的 owner 收，只有 Manifest、没有语言文件的插件会漏数；改成从 Manifest 收是变严。C 线在 `W1-c` 合入后单开 PR，只改这一处。

38. **文件夹设成「可读写」以后，AI 往里写文件不再问；「谨慎」档只管 AI 跑命令**（2026-12-02 凌晨弹窗，承第 34 条）。场景：新建项目时选了一个文件夹让 AI 干活（可读写），项目是默认的「谨慎」档，AI 第一次要往里写文件。用户选「不再问」，没有选「第一次写时问一次」。落法：「可读写」是本人写下的显式允许（`dir:write:<dir_id>`），AI 写文件只看它——有就放行，没有就按只读拒；信任档不再管文件写，只管命令执行（§3 判定第 4 步随之改写）。想拦 AI 写文件，把文件夹改回只读。本人自己在 Molis 里关联目录时的默认值保持现行行为、在本人那次操作里落账（统筹口径，非用户原话）。**2026-12-21 补：** 派出的子任务在分到的工作目录里写文件，同样只看这个文件夹；没选过档位的空间默认是高效工作区（[115-2](../post-anticorruption-roadmap/reference/batches/115.md#decisions-115-2)）。

39. **换包带上上游任务板重构的最后一刀（T6），具名提交是它合入后的上游 `main`**（2026-12-02 用户回「带」）。场景：上游还有一刀让任务起跑更快、并补上「崩溃后子任务不会被当成顶层」的改动，统筹问换包等不等它。用户定带上。具名提交 `bc1ab8622b58e10e71d4f4eaa244d43d569e3602`（`molis-prologue` #229 合入后，CI 全绿）；动 `vendor/prologue-sdk/` 之前统筹已把提交号报给用户。换包仍只做一次。

40. **插件的 AI 开场带哪些记忆，由插件在 Manifest 里声明**（2026-12-02 弹窗，用户原话「是不是得更综合设计一下，根据插件特性，有些只读内部的，有些要选择其他插件的，这个由插件在 manifest 里声明」）。场景：插件里的 AI 一开口，要不要带上别的插件记下的东西。细则同日再定：不声明时默认读「自己记的 + 共用的」；点名别的插件的记忆，在安装确认页写明、装上即同意、设置里随时能关；插件在 Manifest 里说明自己会记什么，平台给插件开发者一份只读清单（原话「开发过程中需要告诉插件开发者有哪些插件会记记忆，以及大概什么内容」）。个人空间与项目对「AI 可读哪几类记忆」设得不一样时各按各的（选项原文「保持各按各的，在底座补」）。方案文档由统筹出、用户已过目。

41. **换包后恢复备份少一道「助理对话记录是否被改过」的核验，接受**（2026-12-02 弹窗，原话「接受少这一道」）。场景：上游删掉了整批核验运行记录的函数，恢复备份时不再逐条验。`S-12` 与 `HOME-DATA` 的文字随换包改写；Work 不另做一套清单盖章。

42. **AI 对中途补充的表态要保留，并进任务板呈现**（2026-12-02 弹窗，原话「要保留，不过我觉得是不是结合 TaskBoard 呈现？」）。场景：上游删了 AI 对补充要求的单独自述，Work 有三处界面随之消失。同日定细：由系统自动记录「这次改板是因为哪条补充」，不让 AI 自己标；「加进计划」按钮去掉。

43. **记忆「暂停」并入「停用」后的界面文案：「已停用 · 依据不在」**（2026-12-02 弹窗）。行为不变：依据回来自动恢复，本人停用的不恢复。

44. **读不出记录的助理对话：弹窗问，接着做或新开**（2026-12-02 弹窗，原话「弹窗询问，让用户 Fork 或者新开，把能读出来的上下文带过去」）。「接着这段做」带上能读出的内容，「新开一段」不带。

45. **选了「删数据」卸载却因当时读不了而留下的模型选择与图片绑定，重装前清掉**（2026-12-02 弹窗）。卸载结果里如实说留下了什么（同日另一弹窗）。

46. **本批同意改上游、改完再换、仍只换一次**（2026-12-02 多轮弹窗）。范围：记忆配方按插件过滤；任务板修改盖章（第 42 条的前提）；读限制加空间这一维（第 40 条）；外部工具服务的只读 / 有破坏性标注原样透传（选项原文「要，随这次换包带上」）；对话之间直接发信（`session-send`）的可达判定由产品经 `sessionsReach` 给——同项目、同人、非子任务才送得到（用户先问「为什么跟底座有关」，讲清后回「按这个改」）；旧 `handoff` 通道在 Work 侧退役（AI 不再自己把步骤转交别的对话）；跨对话任务板交办统一走 `board-plan` 并按第 32 条问 `boardAccess` → 统一权限服务（不受 `sessionsReach` 同项目限制，个人空间勾选项目后仍可向其交办，与上游 `sessions-reach.md` 三通道实装口径一致）。**最终具名提交 `c6a51f748dd3f0471829779ab68aee242546ba71`**（上游 #231 ～ #234 合入后的 `main`，取代第 39 条的 `bc1ab8622b`），提交号已报给用户；此后上游不再动，除非用户再批。

47. **外部工具服务（MCP）的工具按服务自己的标注办**（2026-12-02 弹窗，选项原文「按服务自己的标注」）。标了只读的 AI 直接用；标了有破坏性的或没标的，用之前先问；不按名字猜。

48. **沙箱里的插件可以对外发送，第一次问、可一次授权**（2026-12-02 弹窗，原话「加上，但不用每次，而是一次性授权」）。之后不再问，可随时撤。

49. **丢弃刚新建、还没人改过的页面或事项，不问**（2026-12-02 弹窗）。

50. **插件数据各存各的以后，附带的提醒与闹钟允许晚几秒补上；关权限期间积下的不补发**（2026-12-02 弹窗）。场景：崩溃或断电那一瞬间，插件自己的数据已保存，附带的提醒、闹钟要等重新打开后几秒才补上，刚删的闹钟可能空响一次——「可以」。关掉插件某项权限期间积下的提醒，重新打开时「不补发」。

51. **存储收成四块的两个例外**（2026-12-02 弹窗）：项目目录库（`projects/catalog.db`）与团队讨论库（`server/server.sqlite`）不并进去。

52. **AI 或外部工具改已有内容时不再强制带「读到的版本」**（2026-12-02 弹窗，原话「按原计划去掉」）。场景：另一份审计称用户定过保留，与 `D-29`「整删」相反，统筹弹窗核实。照 `D-29` 整删。

53. **连接在刷新凭据的途中调用方被撤权：保持现状**（2026-12-02 弹窗）。新凭据不写回，连接要重新授权（`S-95`，10-28 已定）。

54. **侧栏浏览器里焦点不在输入框时的按键一起放开**（2026-12-02 弹窗，选项原文「一起放开」）。回车、空格之外，字母与符号键（网页快捷键）也放开；密码框、内嵌页面与封闭组件里仍拒，往输入框打字仍要求焦点在输入框。

55. **页面登录改成「在用就续上」**（2026-12-02 弹窗，选项原文「改成自动续期」；2026-12-03 再定两条）。空闲 8 小时才到期；标签页开着并连着（哪怕放在后台，终端或 AI 任务还在跑）算在用；不设总时长上限。退出、切换账号、收回授权照旧立即失效。`S-web-sessions` 随之改写。

56. **外部工具服务（MCP）的两套接法并成一套**（2026-12-03 弹窗，选项原文「并成一套（推荐）」）。只留「连接」那一套，删掉助理对话里直接挂的那套；每段对话里单独勾选外部工具的开关去掉，不想让 AI 用就在连接里停用；确认卡与插件动作同一张。

57. **本批经用户逐项同意的门禁与 CI 改动**（2026-12-02 ～ 03 弹窗；每项只限所写的这一处，不含计数、基线、阈值）：只在 Mac 上跑的 16 个测试文件进 CI（「加」）；按用例只在 Mac 上跑的约 165 例进 Mac 作业、`scripts/gates/security-invariants.mjs` 相应改一处、Mac 作业拆成两片；`tests/goals-host-no-direct-reads.test.ts` 改按 import 判断；`scripts/gates/platform-plugin-imports.mjs` 补两种漏拦写法（测试文件不纳入）；13 个秒级的安全拒绝用例加进 `tests/ci-product-subset.txt`（「13 个都加」）；`tooling/gates/error-owners.json` 删掉两条指向已删文件的登记。另：结果已经确定用不上的 CI 测试轮，统筹可以直接停、事后告知。

58. **登录过期期间关掉再打开：直接回到原空间**（2026-12-03 弹窗，选项原文「直接回到原空间（推荐）」）。不先要求登录；顶栏提示重新登录，云端同步、项目讨论的联网收发、账号管理暂停，本机内容照常用。别的账号仍进不了这个空间。归 T 线（`BLIND-10`）。

59. **登录不是自然过期，而是被收回时：退出这个空间**（2026-12-03 弹窗，选项原文「退出这个空间（推荐）」）。三种情况：这台设备被本人在别处移除、账号注销、被移出团队。本机数据原样留着，重新登录才能再进。第 58 条只管自然过期。归 T 线；Auth 侧能不能分清这几种由 T 线核实后报统筹。

60. **审批里点「不允许」只拒这一件**（2026-12-03 弹窗，选项原文「只拒这一件，其余继续问」）。不作用于同类请求，下一次同类操作照常再问。这一条取代 U 线定样里统筹写的「不允许作用于同类」。归 U 线审批界面与 P 线审批接口。

61. **记忆不再因为「长得像密码」拒存**（2026-12-03 弹窗，用户自己写的答复：「不做限制，要求记住就记住，看模型能力，提供一个记忆管理工具，可以让模型调用来抹除密码」）。统筹的理解（非原话，可改）：删掉 `horizontal/memory/src/text.ts` 按形状整段拒存的判断（`SECRET_SHAPES`、`looksLikeSecret`）；给助理一个能把某条记忆里的密码彻底抹掉的工具（抹掉后不留在历史版本与索引里）。归 A 线，排换包之后，方案先发统筹。

62. **插件里嵌另一个插件的画面：任何插件都可声明**（2026-12-03 弹窗，选项原文「任何插件都可声明（推荐）」）。Manifest 里声明哪些画面可被嵌入，别的插件按身份引用；同名时由助理或本人选。不设官方名单。Manifest 块由 C 线定，宿主归 X 线。

63. **灵光与助理的输入框都按回车发送**（2026-12-03 弹窗，选项原文「两处都回车发送（推荐）」）。回车发送、Shift 加回车换行，输入法还在组字时不发。灵光归 B2 线，助理归 U 线。

64. **创作台草稿的删除放开给助理、工作流与外部工具，删之前问本人**（2026-12-03 弹窗，选项原文「放开，删之前问你（推荐）」）。按「删除类」每次先问，本人直接点删除不变。归 K 线。

65. **删掉 Goal 旁的专属终端后，Goal 页面先不留入口**（2026-12-03 弹窗，选项原文「先不留，接受空档」）。「文档 / 工作」切换与「打开工作区」按钮一起删，不加「在助理里打开」的跳转；从助理开终端的入口由第 117 批补上。归 X 线。

66. **外部服务的连接留着复用后，本人、助理与后台任务共用同一个连接状态**（2026-12-03 弹窗，选项原文「都接着用（推荐）」）。本人手动登录好、打开好的状态，助理、子任务、定时自动流程用同一条连接时接着做；不同项目、不同插件、外部工具各用各的；每次操作照常核对许可。归 N 线（`D5-01` 连接池）。

67. **授权管理合成一页后只留撤销，不留「改窄」**（2026-12-03 弹窗，选项原文「只留撤销（推荐）」）。想少给就撤掉这条，下次用到时再问、只同意需要的那一项。归 U 线授权页与 P 线。（12-30 [决定 143](../post-anticorruption-roadmap/reference/decisions.md#decision-143)：清单里每一项还能改成始终允许、每次都问或不允许；仍不留「改窄」。）

68. **「执行前先问」做好之前，工作流里先全部停用外部工具步骤**（2026-12-03 弹窗，选项原文「先全部停用（推荐）」）。背景：工作流里的删除类操作今天以发起人的权限直接执行、不问本人；Coding 里接的外部工具分不出哪些会删改，一律按会删改算。所以工作流暂时到不了不可逆操作与这些外部工具，已有流程跑到这一步停住并说明原因；对话里让助理用不受影响。外部工具与助理后台运行默认也拿不到不声明权限的删除类系统操作。统一权限服务把工作流接上「执行前先问」时在同一个 PR 里恢复。归 P 线。

69. **从外面安装的插件可以让系统在本机打开终端、运行命令行工具或本机服务，与自带插件同一套规则**（2026-12-03 弹窗，选项原文「可以，同自带插件一套规则（推荐）」）。安装确认单上单独一行写明「会在你电脑上运行程序」，同意才装；装好后与自带插件规则相同，AI 代人发起的运行仍先问本人。覆盖插件进程隔离后的 `terminal`、`localTools` 两项服务与 `C7` 放开后的本机 MCP、命令行驱动。形状只有一种：Manifest 里一种声明、确认单上一行同意、判断在服务自己的授权检查里一处，不另留「外装插件不给」的名单。`C-06` 不变。归 X 线（宿主与确认单）与 N 线（连接驱动），U 线合审确认单文案。

70. **已经登录好的账号可以给别的插件用，但要本人点一次**（2026-12-03 弹窗，先答「能用」，追问后选「要，我点一次（推荐）」）。场景：装了一个连接 GitHub 的插件并登录了账号，后来又装了另一个也要用 GitHub 的插件。第二个插件的账号位置先是空的，本人在设置里选一次已登录的账号即可，不用再登录；选的时候写明「〈插件名〉会用你的〈服务〉账号访问〈来源〉，可以读或写」；之后一直有效，直到本人取消。AI 与插件自己都不能替本人选。凭据不交给任何插件，只按建连接时钉住的定义发往钉住的来源；别的插件声明同名服务改不了已有连接的去向。这一条改了 `S-104` 的字面（原为「别的安装用这条连接一律拒」）：凭据去向的钉保留，「谁能调用」改由本人绑定决定。去向按定义方钉住的核、方法按使用方自己的声明核，取交集，在发请求处一次核完。归 N 线（`C7` 合稿）与 X 线，安全不变量表同 PR 改。

71. **问卷的题、演示的页两边都改了，保存时两版都留**（2026-12-03 弹窗，选项原文「两版都留（推荐）」）。本人的版本留在原位，另一处那版紧跟其后多出一条，标「另一处的修改」，不要的本人自己删；不拦保存、不弹窗。标记存成条目上的字段、界面用三语键显示，不拼进标题。别处新加的、本人没碰过的条目照常自动保留。表格不做副本：按格合并，同一格两边都改以本人为准（统筹按「不造重复记录」定，非用户原话）。归 B2 线。

72. **插件里写坏的数据查询，平台不设强停**（2026-12-03 弹窗，选项原文「都不设强停（推荐）」）。场景：一个插件里有一条查数据的语句写坏了，一直跑不完。从外面安装的插件与自带插件同一规则：平台不给插件的查询设时间或内存上的强停；写坏的查询会卡住应用，强制退出重开、不再打开那个插件即可。「能中断失控的查询」记为后续要补的平台能力，本批不做（见 [113 批次页](../post-anticorruption-roadmap/reference/batches/113.md)）。原来只对外装插件生效的五条超时、超内存拒绝按「由拒变放」删除：`S-59` 的 `RAC-203`、`RAC-205`、`RAC-207` 与 `S-91` 的 `RAC-244`、`RAC-245`，安全不变量表同 PR 改。归 X 线。

73. **同一个隔离环境里的插件能读到彼此的程序文件，接受**（2026-12-03 弹窗，选项原文「接受（推荐）」）。场景：改造后所有插件在同一个隔离环境里运行，一个插件能读到另一个插件的程序文件。读得到的只有程序文件，不含数据与密钥：安全不变量写明插件的代码根里不放数据和密钥，数据仍只经宿主按插件身份给，密钥只给引用。归 X 线。

74. **从外面安装的带程序的插件可以装到个人空间，安装时单独确认**（2026-12-03 弹窗，选项原文「放开，装时单独确认（推荐）」）。场景：个人空间不属于哪个项目，装在那里的插件在所有项目里都起作用。外装插件与自带插件同一规则：可以声明在个人空间运行；安装确认单单独一行写明「会在你所有项目里运行」，本人点了才装。这一条推翻 2026-11-28 的限制（`S-80` 原为「带代码的签名包一律不开」），`S-80` 的字面与 `plugin-install-service.ts` 里对应的两处拒绝同 PR 改。同一个插件已装在一种范围、新包声明另一种范围的，照旧拒绝（统筹按「不放宽」定，非用户原话）。归 X 线，U 线合审确认单文案。

75. **笔记、文档的一段、待办的备注，两边改了同一行，保存时两版都留**（2026-12-03 弹窗，选项原文「两版都留（推荐）」）。两边改的不是同一行时自动合到一起（以读到时的原文为基做三方按行合并），不问、不拦。改的正好是同一行时：本人的版本留在原处，另一处那版附在后面并标「另一处的修改」，不要的本人自己删；保存不会被拦。标记存成字段、界面用三语键显示，不拼进正文或标题。文档的段落加上稳定标识后走第 71 条同一份合并函数。归 B2 线。

76. **Prologue 里「等待盯着的步骤一完成就被清掉」的缺陷在上游修**（2026-12-03 弹窗，选项原文「在 Prologue 里修好（推荐）」）。场景：让助理「等这一步做完再继续」，那一步成功了，助理却等到超时才动。上游再开一刀（清理时保留仍被等待盯着的已完成步骤，或由观察方记住被清步骤的终态），Work 删掉绕过的代码；随这次换包带上，最终具名提交因此再变一次，动 `vendor/` 之前照旧先报提交号。本条是对上面「上游到此不再为本批开 PR」的一处例外。归 R 线（上游）与 A 线（换包）。

77. **带进对话的一条文字材料最多多长，由 Work 声明，Prologue 只提供配置**（2026-12-03 弹窗，用户自己写的原话「去掉Prologue对这个数的约束，只提供配置，Work声明」）。上游不再写死两万字符：`config.context.maxUntrustedChars` 不给就不截、没有隐藏的默认值；给了才按它截断并在文字里留痕，固定文本材料按它切段。Work 创建运行时传入合同里的 `AGENT_TEXT_MATERIAL_CHARS`，行为与今天一致；宿主适配层那处对上游常量的编译期核对随换包删除（上游已没有这个常量）。上面「口径（三）」里「说明里点名它跟随的上游常量，宿主适配层加编译期核对」一句由本条取代。上游截断时发的 `context-truncated` 事件 Work 用不用，由换包 PR 写明，本批不为它加界面。归 R 线（上游）与 A 线（换包）。

78. **换包的具名提交改为上游 `main` 的 `73e69c1e91`**（2026-12-03 弹窗，选项原文「取最新 73e69c1e91（推荐）」），取代第 46 条的 `c6a51f748d`。它比上次确认的多三处：一次全仓审计修复（约 180 个文件，修安全底线、崩溃、竞态与泄漏）、一处文档，以及第 76、77 条那一刀。动 `vendor/` 的前提：上游 `main` 在这个提交上的检查通过；R 线先把那次审计修复对 Work 的影响只读核一遍、写成清单，A 线照清单改；换包 PR 单独跑一轮完整测试。上游从这个提交起不再为本批开 PR。

79. **助理读 Excel 表格与 PowerPoint 幻灯片（`.xlsx`、`.pptx`）**。2026-12-12 本人确认保留已交付的读取能力，遵守文档统一预算，保留文件供长内容按页取用。表格不将远列压到相邻列。以下延期为 113 批历史决定（2026-12-03 弹窗，选项原文「本批不做，记为后续（推荐）」）。场景：把一份表格或幻灯片拖给助理，今天会被拒收。本批只把拒收时的提示改成人话——说清这种文件现在读不了、可以先另存成 PDF 或文本再给；读这两类文件记为后续要补的能力（见 [113 批次页](../post-anticorruption-roadmap/reference/batches/113.md)）。系统没给出文件类型时按扩展名判断，不因此把能读的文件拒掉。归 U 线。

80. **一次发给助理几张图不限张数，Work 也不另设一轮合计大小的上限**（2026-12-03 两次弹窗：先选「不限张数，只看总大小（推荐）」；统筹更正弹窗里的事实后重问，选项原文「不新加限制（推荐）」）。更正的事实：第一次弹窗里统筹写的「合计 25 MB」是错的——`main` 上只有单张图 5 MB、单份文档 25 MB 两个数，没有一轮合计。定下的规则：原来「一轮最多 6 张」删除，不换成别的合计限制；单张超过 5 MB 的先在页面里自动压缩，压缩后仍超的如实说这一张太大；其余只受运行时的资源设置与模型本身的限制，超了把原因如实告诉人（统筹更正：原写的「上游的物理上限（50 张、合计约 128 MiB、单张 32 MiB）」不准确——没有「一次发送」的合计上限，单张 32 MiB 与共用池的大小都是 Work 自己配的数，共用池见第 88 条）。「同一张图不重复带」那条不变。归 U 线，合同改动 C 线合审，宿主一侧 A 线合审。

81. **「调高页面资源或首屏预算要先问用户」这条红线删除**（2026-12-03 弹窗，选项原文「删掉这条规矩（推荐）」）。场景：页面体积的自动检查已按第 9 条退出门禁、改成想查时手动跑的工具，这条红线留着也拦不住什么。`AGENTS.md` 里相关的两处随 G 线撤这道检查的 PR 一起改，按需工具怎么跑留一句。在那个 PR 合入之前，预算检查照旧算，超了不调预算。

82. **三道只核对「某几个文件必须存在、里面必须写着某几个名字」的检查删除**（成果库、私有工作上下文、终端宿主各一道；2026-12-03 弹窗，选项原文「删掉（推荐）」）。它们不点名插件，不在第 9 条原来列的范围里，所以单独问。删的 PR 附一张「每项 → 现在由谁守」的对照表：文件名与字面写法类直接删；真边界两项（入口不导出存储实现、主人文件不引用别的模块）先对上仍保留的检查确实覆盖，对不上的就地补行为测试。归 G 线。

83. **撤掉一道检查时，针对它自己的自测一起删**（2026-12-03 弹窗，选项原文「一起删（推荐）」）。只限针对已撤检查的自测；产品功能的测试、安全拒绝的测试不在此列。每个 PR 的描述列出删掉的测试文件，统筹逐个核对。归 G 线。

84. **助理的一步工作起步被拒之后，任务板上那一格允许改回「没开始、被拒」**（2026-12-03 弹窗，选项原文「允许只改状态（推荐）」）。场景：助理正要开始一步工作时，本人撤了权限或停用了它，这一步被拒；不记这一笔，那一格会一直显示「进行中」。这是 `C-09`（取消、撤权、停用之后不再写业务记录）的第三个由用户定的例外，条件：只写状态与被拒的原因代码，不含任何工作内容；只对刚被拒的这一步（认这一次起步的尝试），只写一次；多一个字段、多一格、别的种类的写或删除照样被拒。`AGENTS.md` 硬约束里「两个由用户定的例外」同 PR 改成三个并写明条件，安全不变量 `S-18` 的文字与代码一致，各有断言拒绝本身的用例。起因：换包 PR 的描述原先写「统筹与用户知悉」，查无用户决定，由安全评审指出后补问。归 A 线。

85. **在 Molis Work 里打开的终端，本人登录环境里的变量原样带上**（2026-12-03 弹窗，选项原文「原样带上（推荐）」）。场景：本人在自己电脑的登录环境里设过 Python 的模块路径、编译库路径、Java 与 Maven 的参数、自定义的 shell 配置目录，系统终端里能跑的项目在这里一样能跑，与今天的行为一致。「一启动就执行或加载指定代码」的变量名单（`C-06`）只过滤插件或 AI 额外塞进终端的变量，不过滤本人的登录环境；原有的「不把宿主应用自己的环境带进终端」的清洁表照旧。本人自己的外部会话工具同此精神，查找路径不比今天窄。归 N 线。

86. **给外部工具服务（MCP）配启动变量，保持整类不让设**（2026-12-03 弹窗，选项原文「保持整类不让设（推荐）」）。场景：配一个用 Java 写的工具服务时，不能在配置里指定 Java 的位置、模块目录、下载仓库或额外证书，只能用系统默认的，与今天一样。按族拒绝保留（运行时以后新增的同族变量也在内），`C-06` 名单叠加在上面；这次评审查出逐名放行容易漏列。上面「口径（四）」里「启动时注入代码的环境变量按判据列名单，不按名字猜」一句，在「把现有的按族拒改成逐名拒」这层意思上由本条与第 85 条取代：判据只用来往名单里加，不用来放开现有拒绝。归 N 线。

87. **接替「管理入口形状扫描」的三个行为测试文件加进每个改动都跑的那组检查**（2026-12-03 弹窗，选项原文「加进去（推荐）」）。撤掉形状扫描之后，「运行中的 AI 拿不到管理入口、身份只认常驻宿主给的」这几条拒绝由行为测试接着守；其中三个文件原来只在完整测试里跑，现在追加进产品子集（只加行），和原来扫描在时一样每次提交都拦。形状扫描里的每一类检查都要先指到一条断言拒绝本身的行为用例，指不到的先补用例再删扫描。归 G 线，T 线确认。

88. **运行时的资源共用池由 128 MiB 调到 512 MiB，并修好「用完归还」**（2026-12-03 弹窗，选项原文「调大到 512 MiB，并修好归还」；没有选统筹推荐的保留 128）。事实：这个池是整个个人空间里所有在跑的对话共用的，图片、命令输出等一起占；数是 Work 自己配的（上游默认 64 MiB）；现在对话结束后占用不一定及时还回，池满了新的图片会被拒。定下的规则：池调到 512 MiB；对话或一步工作结束、取消、失败后把它占的还回去，先实测现在哪些路径不还再定归还时机；池满时的提示照实说「这个个人空间里同时在处理的内容合计满了」。归 A 线，换包合入后单开 PR，方案先给统筹看。

89. **从外面装的插件不再保留「自己在已启用的模型里挑一个用」**（2026-12-03 弹窗，选项原文「不保留（推荐）」）。场景：外装插件原来可以自己挑模型，安装确认单上有一行「在你启用的模型里选一个给它用」；自带插件 11-26 起已不能自己挑。定下的规则：所有插件都用本人在设置里选的模型；确认单那一行、安全不变量 `S-60` 里模型选择的半句、卸载提示里「留下的模型选择」随之去掉。归 X 线（新安装格式那一步）。

90. **插件联网读网页不分范围**（2026-12-03 弹窗，选项原文「不分范围」；没有选统筹推荐的「确认单写明范围，按写的拦」）。场景：外装插件原来在确认单上列出要读的网站，同意后只能读这几个；自带插件没有名单。定下的规则：两类合成一套后，本人同意「联网读资料」的插件可以读任何公开网页，确认单不再列网站，并把这一点照实写在确认单上；`C-04`（非公网地址、非 https、带凭据、重定向）照旧拒。安全不变量 `S-93` 的「不在已同意域名里就拒」作废，文字同 PR 改。这是一处由用户定的放宽。归 X 线（新安装格式那一步）。

91. **存到磁盘的可回看内容不占资源共用上限**（2026-12-04 弹窗，选项原文「存盘内容不占上限（推荐）」）。场景：AI 每做一轮工作会留下可回看的内容（跑过的命令输出、改文件前后的对照），现在只增不减，并且和图片等一起占第 88 条那 512 MiB；实测轻量使用约 8000 轮、重度写代码约 500 ～ 1000 轮就满，满了以后新的 AI 工作一轮都开不了，重启也不恢复；产品里没有删除对话的入口，删项目也不清这些内容。定下的规则：存到磁盘的内容一直能回看、只占磁盘，不再计入共用上限，不设保留期限；删项目时把这个项目的 AI 会话与它留下的内容一并清掉；池满时给人的提示用白话。代价用户已知：上游 Prologue 再改一刀、Work 再换一次包。上游归 R 线（方案先给统筹看），Work 侧归 A 线；换包前把上游 `main` 的具名提交号报给用户。排在当前换包合入之后，不挡它。

92. **插件缺「在这个项目里同意过」的标记时，有安装记录就恢复**（2026-12-04 弹窗，选项原文「有安装记录就恢复（推荐）」）。场景：本人确认安装后，系统先记安装记录、再记一条本项目的同意标记；两步之间崩溃或项目的数据文件丢失时，重启后插件卡在「恢复失败」，也没有地方补同意。定下的规则：不再因为缺这条标记拒绝恢复，同意标记这一套随旧的「安装批准」一起删。安装记录只有本人确认后才产生，这是剩下的唯一一道，必须有断言拒绝本身的用例：不经本人确认建不出安装记录。这是一处由用户定的放宽。归 X 线（新安装格式那一步）。

93. **切换界面语言时重新加载页面**（2026-12-04 弹窗，选项原文「切语言时重新加载页面（推荐）」）。场景：现在切语言是原地把字换掉，各个视图各自重画，漏掉的地方会留下旧语言的字，而且每加一处界面都要记得接上。定下的规则：切语言时整页重新加载，不再原地换字，各视图的重画逻辑删掉。没写完的输入先自动存成草稿，加载完恢复；约 15 个插件的输入框还没有草稿，要补上。存不下来的输入（含别的窗口里的）先让本人确认，不得静默丢掉。归 U 线：第一个 PR 做外壳的重新加载并删掉重画逻辑，排在换包合入之后；各插件补草稿由 U 线出「插件 × 输入」表后派 B1、B2 线。

94. **两个插件的场景同名允许并存**（2026-12-04 弹窗，选项原文「允许并存（推荐）」）。场景：装了两个插件，各自都有一个叫「整理结论」的场景；现在后启用的那个启动失败，提示场景名已被占用，得停掉一个才能用另一个。定下的规则：两个都能启动，各用各的；选「结果交给哪里」时看到两个同名选项，旁边标各自的插件名；插件看不到、用不了别的插件的同名场景；和系统自带场景同名的插件照旧启动不了。这是一处由用户定的放宽：`S-89` 那句与它的用例重写为三件——插件之间同名并存各用各的、插件抢占系统场景名被拒、声明了别人场景的插件在绑定与运行时被拒。没写是哪个插件的、又有多个候选时报「有歧义」并只列调用方本来看得见的候选，不替它挑。归 C 线，在同名能力按提供方解析那一刀合入后单开一个 PR；那一刀本身仍按恢复拒绝合入（口径（十））。

95. **AI 启动的外部工具沿用本人的 npm 设置**（2026-12-04 弹窗，选项原文「沿用我的 npm 设置（推荐）」）。场景：本人给 npm 配了公司镜像源或私有源，配置文件放在非默认位置，靠登录环境里的设置指过去；现在 AI 启动外部工具时会把这几项去掉，工具装依赖找不到公司源。定下的规则：只这 6 项不再从本人的登录环境里去掉——`NPM_CONFIG_USERCONFIG`、`NPM_CONFIG_GLOBALCONFIG`、`NPM_CONFIG_PREFIX`、`NPM_CONFIG_GIT`、`NPM_CONFIG_NODE_GYP`、`PNPM_CONFIG_NPM_PATH`；只认本人环境里本来就有的值，AI 与插件自己加或改这些设置照拒（`C-06`）。其余会在启动时直接执行代码的设置照旧去掉。这是一处由用户定的放宽，要有「继承值生效」与「追加被拒」两头的用例。归 N 线环境变量名单第 3 刀。

96. **版本管理读本人指定的 Git 配置**（2026-12-04 弹窗，选项原文「读我指定的配置（推荐）」）。场景：本人在登录环境里指定了自己的 Git 全局配置文件，产品里的版本管理不读它，提交时报「不知道作者是谁」。定下的规则：版本管理沿用本人登录环境里指定的 Git 全局配置与系统配置位置（`GIT_CONFIG_GLOBAL`、`GIT_CONFIG_SYSTEM`），只认继承来的值，AI、插件与调用参数不能设也不能改指；其余 `GIT_*` 照旧清掉。这是一处由用户定的放宽，用例同上。归 N 线第 3 刀。

97. **新安装格式的 Mac 安全测试加进自动测试的 Mac 那一组**（2026-12-04 弹窗，选项原文「加进去（推荐）」）。场景：新安装格式那一步新加了一组安全测试，验证「从外面装的插件不能直接联网、不能读自己代码目录以外的文件」；这两条只有在 Mac 上验得了，而这组测试不在自动测试的 Mac 那一组里，只会在开发机上跑。定下的规则：把 `tests/security-invariants-extension-host.test.ts` 加进 `test:security:macos`，只限这一个文件这一处自动测试配置改动；联网与系统沙箱两项拆成只在 Mac 上跑的独立用例，让检查能如实认出来，不改检查脚本。归 X 线，随新安装格式那一步。
98. **图片插件去掉「本机服务（不需要密钥）」这一项**（2026-12-04 弹窗，选项原文「去掉这个功能」——没选推荐的「我在连接卡里填地址」）。场景：图片插件的设置里，默认第一项是连本人电脑上自己跑的、不要账号的生图程序；这批改完后所有插件一视同仁，「连到哪个地址」只认本人的选择、插件自己不能定，这一项没法照原样留着。定下的规则：图片插件只用带账号的生图服务；不要账号的本机服务不再支持，对所有插件同一条——不按「安装时同意过联网」放行，也不给连接卡加本机地址种类。设置页里选账号的下拉改嵌平台的连接卡（统筹按「钉只来自本人」定）。依赖本机无账号服务的测试改成本人经连接卡钉的带账号连接，不为测试在产品里留本机口子。归 X 线。
99. **从外面安装的插件分几步写数据，不设总时长上限**（2026-12-04 弹窗，选项原文「不设上限（推荐）」）。场景：外装插件保存数据时分几步写、最后一起生效，写的这段时间整个应用都在等它；写坏了一直不结束，整个应用就卡住。定下的规则：同第 72 条——自带与外装同一规则，不设时间上的强停；写坏了会卡住应用，强制退出重开、不再打开那个插件。新安装格式那一步里的 30 秒总时长上限与对应报错删掉，每一步重新计时的「没响应」判定照旧。归 X 线。
100. **四个官方集成包合成一个后，包的声明只留代码里那一份**（2026-12-04 弹窗，选项原文「只留代码里那份（推荐）」）。场景：GitHub、Gmail、RSS、服务连接目录四个官方集成包要合成一个；现在每个包的声明有两份（一份在代码里、一份是单独的文件），两处自动检查读的是单独的那份文件。只留代码里那份，就要把这两处检查改成从代码里读；改自动检查要先问用户，故弹窗。用户同意，**授权只限这两处读法**：检查「包有没有声明文件」的那一处去掉官方集成包这一类；检查「界面文字归谁」的那一处改成从代码里的声明读。两处原来会报的情况照样报，门禁自测要有用例守住；别的门禁改动仍先问。归 B2 线（`D5-07`），排在删自建下载器（`D5-04`）与环境变量名单第 3 刀合入之后；改门禁的 PR 完整测试单独跑一轮。
101. **第二次换 AI 运行时的包，换到上游 `main` 的 `16d157178c`**（2026-12-04 弹窗，选项原文「可以换（推荐）」）。场景：第 91 条定的「存到磁盘的可回看内容不占资源共用上限」那一刀已合入上游（molis-ai/molis-prologue#238），相对上次确认的 `73e69c1e91` 只多这一个提交；换 `vendor/prologue-sdk/` 要先问用户，故弹窗。用户同意。换完后：存到磁盘、以后可回看的内容不再占「同时能放多少资源」的上限，内存里的仍受 512 MiB 上限管；真放不下时按专用错误码认、提示更准；清掉一段对话时连带清掉它名下的回执和待审阅内容。Work 侧随换包一起改：五处按旧码或原话认「池满」改成按码认，资源归还用例按新口径改，Work 自己重复撤回执与审阅的那段删掉（子任务会话仍逐个清）。归 A 线，R 线做上游侧合审；换包属共享核心，最终头单独跑一整轮。
102. **切换账号或退出登录时，有的字 10 秒还没存完——先问本人一句**（2026-12-04 弹窗，选项原文「先问我一句（推荐）」）。场景：在某个插件里打了字还没存上，这时点「切换账号」或「退出登录」，平台会先让各插件把没存的字存好，最多等 10 秒；到 10 秒还有插件没存完（卡住或出了问题）时怎么办。用户定：提示「有的字还没存好，切换后会丢」，确定就切换，取消就留在原账号。被迫离开（在别处退出、登录被收回）不问，照常离开。此前的行为是取消切换并提示「草稿保存未完成，请返回原页面重试」，本人没有办法坚持切走。落实：U 线在「离开前存字」那个 PR（#2598）里做，账号切换规格 `specs/archive/account-switch-refresh/spec.md` 的 ASR-04 同步改写；到点没存完与「本人又改了字」分开对待，后者照旧。更正：统筹先前向用户转述「切账号原来就不看存没存完」不属实（评审查出，主人逐行核实），弹窗前已向用户更正。
103. **判断规则保存即生效后，插件里怎么改规则——有管理许可的插件都能改**（2026-12-04 弹窗，选项原文「有管理许可的插件都能改」）。场景：规范定的是「规则默认只有本人能改」；但在 Feed 的「捕捉规则」里写规则时，是 Feed 这个插件在替本人保存，系统没法确认每一次保存都是本人亲手点的，照「只有本人能改」，在 Feed 里新建一条规则后就没法在 Feed 里接着改。三个选项：在哪建的就能在哪改（推荐）、插件里只能新建、有管理许可的插件都能改。用户选第三项：持有「管理判断规则」这项许可的插件（弹窗里写成「装插件时本人勾过」，不准确，见第 107 条），能改、能删任何一条规则，包括别处建的、正在被使用的。落实：A 线在「判断规则去两步」那个 PR 里做；改、删之前只问统一权限服务一处。（原写「本人在权限设置里关掉这项许可后即被拒」是统筹写错的：现在没有单独关掉一项许可的地方，更正与用户的补充决定见第 107 条。）统筹的读法（非用户原话，可改）：这条只放开「持有本人授予的管理许可的插件」，外部 AI 工具、受托的 AI、工作流等其余非本人调用方仍按第二章「谁能修改，默认只有本人」；插件自带的规则对谁都不可改、不可删；正在被使用的规则不能被保存成没填完的状态。
104. **判断规则生效后一直用最新的判断模型**（2026-12-04 同一弹窗，选项原文「一直用最新的（推荐）」）。场景：以前规则要先试跑再发布，发布时把 AI 模型固定在试跑用的那个版本，之后模型升级也不影响这条规则怎么判断；现在保存就生效、试跑可选，没试跑就没有可固定的版本。用户定：不再固定，一直用最新的；代价是模型升级后同一条规则对同一条内容的判断可能略有变化。落实：A 线同一个 PR，合同变更登记里写成行为变化。
105. **同一身份的插件，两台设备一新一旧也照常同步，不暂停**（2026-12-04 弹窗，选项原文「照常同步，不暂停（推荐）」）。第一次问的是「存数据的方式不同时暂停同步，之后怎么恢复」，用户反问「不是说新版本的是新插件吗？为什么会存在同步？……不应该是自动装上新插件分别同步吗」。统筹先答疑再问：「升级 = 新插件」不变，作者发新版就是一个新身份的插件，各装各的、各同步各的；剩下只问「身份没变、内容变了」的三种情况——随应用自带的插件跟着应用更新、本人在创作台改了自己做的插件再装、装了同一身份的另一份包。用户定：身份相同就当同一个插件，平台不比较存法或内容、不暂停、不提示；规矩是同一身份下只许加内容，改得不兼容就必须发成新插件。代价已在选项里写明：某个插件没守这条规矩时，新旧两台之间它的数据可能被弄乱，平台不拦。落实：X 线安装号去签名那一刀。统筹的读法（非用户原话，可改）：同步只按「插件身份 + 数据集合」区分，发布者、签名、格式版本号三项都删，不加格式摘要与内容摘要；随应用的与外来的不分开对待。**2026-12-30 [决定 150](../post-anticorruption-roadmap/reference/decisions.md#decision-150) 补**：「同一身份下只许加内容，改得不兼容就必须发成新插件」只管声明了数据同步的插件；不同步数据的，本人改自己做的插件时可以旧表不动、旁边建新表抄过去。
106. **跨设备装同一身份、内容不同的包，安装时也问一次**（2026-12-04 同一弹窗，选项原文「也问一次（推荐）」）。同一台设备上遇到这种情况安装时问一次「这会替换已有的『X』，并沿用它的数据和授权」是用户 11-29 定的（第二章第 3.2 节第 3 点）；跨设备时也问同一句。另一台设备的记录还没同步到时问不出来，这份包会直接接上另一台的数据——这处残留已如实告诉用户，X 线在「不暂停」的前提下给处理办法。
107. **第 103 条的事实更正与补充：照做，不加单项开关**（2026-12-04 弹窗，选项原文「照做，不加开关」）。统筹在第 103 条的弹窗里写「装插件时你勾过这项许可」，A 线核实后不准确：装插件是一次同意它声明的全部许可（用户 11-28 定），没有逐项勾；随应用自带的插件一直持有全部声明的许可；也没有单独关掉某一项的地方。实际效果是：任何声明了「管理判断规则」的插件，装上后就能改、删本人所有的规则。统筹把这一点如实报给用户并给了三个选项：照做并在权限设置里补一个单项开关（推荐）、照做不加开关、改成只能改自己建的。用户选第二项：按原决定做，不做单项开关；不想让某个插件改，就停用这个插件。落实：A 线同一个 PR；界面与说明文字里「可在权限设置关闭」的说法删掉；不登记「单项许可开关」的后续。
108. **在模型设置里改服务地址时，这条配置自己的密钥跟着走**（2026-12-04 弹窗，选项原文「本人改地址时沿用（推荐）」）。场景：本人在设置页把一条模型配置的服务地址改成另一个地址。以前已存的密钥只认原来的地址，改地址就得重新建一条连接、重新输密钥。定为：只有本人在设置页亲手改地址时放开——可以用已存的密钥试新地址，保存后这把密钥改为只认新地址；这把密钥如果还被别的模型配置或插件共用，就不改，仍提示新建连接；AI 和插件不能改地址；换成另一个账号的连接仍拒；不加「发送前再确认一次」。统筹补一条读法（非用户原话，可改）：「跟着走」只指这条配置当前用的那把密钥、且它原来认的就是这条配置原来的地址；在设置页另选一条别处用过的旧连接属于换账号，仍拒（A 线，#2615）。

109. **「平台代码不点名插件」那道自动检查，修掉把网页表单元素当成插件名的误报**（2026-12-05 弹窗，选项原文「修这一处误报（推荐）」）。场景：这道检查的做法是，平台代码里只要出现和某个插件同名的词就算点名一次；有个插件叫 Form，而网页里「表单」这个标准元素也叫 form，平台自己写一个普通的确认框也被拦下，U 线只好绕着写。定为：只改这一处判断——出现在「创建网页元素」位置上的 form 不算点名插件，其余情况照旧拦；确认框那段绕着写的代码随后改回正常写法。授权只限这一处，不借机放宽这道检查的其他判断（U 线，随第三段）。

<a id="decisions-2026-12-05"></a>

**用户裁决（2026-12-05 弹窗）**

110. **P3 的 S- 用例**（用户 12-05）改测仍存在的拒绝。
111. **示例项目的 Feed**（用户 12-05）本人创建或重建示例项目时，随示例启用 Feed 算作允许。
112. **首次引导与个人同步**（用户 12-05）两条路都算。本人在首次引导中采纳并启用插件，或同账号个人同步带回本人的启用选择，都算作允许。
113. **#2623 的门禁改动**（用户 12-05）只限第 109 条中 `createElement("form")` 的误报。
114. **#2422**（用户 12-05）在第 113 批收官后关闭。
115. **S-132**（用户 12-05）取消按字段名拦截条目详情的检查，详情里复制的正文照常同步。跨项目、非法状态或非法原因仍拒绝。
116. **RAC-807**（用户 12-05）主人已声明相应待处理类型时，即使授权记录未列 `attention:write`，其条目也默认显示。本人明确拒绝时仍隐藏。
117. **MCP 网关出口**（用户 12-05）显示插件自己的拒绝文案。
118. **刷新设计 7.1**（用户 12-05）命令成功后，`action.invalidates` 默认 `["self"]`。插件显式声明时按声明执行，`[]` 表示不刷新。
119. **刷新设计 7.9**（用户 12-05）去掉总览的 `OVERVIEW_EVENT_WINDOW_DAYS`，允许通过游标往前翻到 90 天以前。
120. **刷新设计 7.6**（用户 12-05）启用或停用插件时，目录原地更新。
121. **刷新设计 7.3**（用户 12-05）启用中的插件没有视图时，`services.ui.invalidate()` 静默返回，构建期给提醒。
122. **Q1 · 计费服务**（用户 12-05）插件要用模型、Agent、生图或原始材料，在 Manifest 里写明就能用，无须额外的安装同意。
123. **Q2 · 查询项目是否存在**（用户 12-05）同空间默认能问项目是否存在。另保留跨 Home、权限被显式收窄时的拒绝测试。
124. **Q3 · 同步未知字段**（用户 12-05）本端不认识的字段照样保留，回传时原样带回。
125. **Q4 · CI 安全作业**（用户 12-05）找不到 Chrome 时的处理先不动。（**2026-12-08 [决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87) `A4-2` 已解除暂缓**：Linux 安全分片正式强制 Chrome 硬前置检查 + `--fail-on-all-skipped`。）
126. **Q5 · 未知字段**（用户 12-05）运行期忽略未知字段，开发时提醒。Manifest 安全块中的未知字段仍拒，边界见本节口径（四）。
127. **Q6 · 框区**（用户 12-05）去掉每页 4 个框区的上限，只挂载可见框区。
128. **Q7 · 密钥端口**（用户 12-05）维持同名任意端口。首个请求发往已获准的主机名时，任意端口都可使用该密钥。
129. **Q8 · 判断规则**（用户 12-05）正在使用的规则改成没写完时，仍拒绝保存。
130. **外来插件用 Git**（用户 12-05）别人做的插件写明要用 Git 的，可以安装，安装时问一次同意，同意后长期有效、可随时撤销；推送等发出去收不回的操作仍先让本人确认（`C-08`）。安装预演与运行时两道「非自带不能用版本控制」的拒绝一起放开，`S-53` ① 同批改，由拒变放单列。
131. **插件删判断规则**（用户 12-05）维持现状：有管理许可的插件可以新建、修改、停用判断规则，删除只能由本人在界面上做。
132. **个人待办与随手记不再绑某个插件**（用户 12-05，弹窗选项原文「列出所有插件报上来的任务，按插件分组（推荐）」）。个人空间的待办列表列出本空间所有插件报上来的任务、按插件分组；随手记列出本空间所有能一句话新建的插件。删 `personalTaskCaptureRoute` 与只认 Todo 的过滤（S01、S03、S05，定稿已并入 §5.7.4）。
133. **端口默认接线对外装插件放开**（用户 12-05，选项原文「放开，和自带插件一样（推荐）」；取代用户 2026-10-16「暂只在随宿主发的插件之间」）。外装插件可以声明 `ports` 的默认来源；安装确认单列出默认接线，本人同意后生效，随时能断开（S16）。由拒变放单列。
134. **演示项目不再自动铺示例数据**（用户 12-05，选项原文「直接删」）。删 Manifest 与登记两处 `demo_seed`、`regenerable_demo`、只为它存在的演示通道（含演示验收）与相关测试，不先做蓝图替代（S19）。

<a id="permission-grant-writes"></a>

**统筹口径，非用户原话 · 统一权限服务的写入**（原第 36 条，2026-12-01 夜已告知用户）

- `recordGrant`、`recordActionGrant`、`copyGrantsFrom`、`setDirectoryAccess`、`setProjectTrustTier`、`patchToggle`、`revoke` 的首个参数都是调用方。七个写入口只接受本人直接操作，包括系统身份在内的其他调用均返回 `actions.forbidden`。
- 自带插件在本人安装或加入项目时记录授权，卸载后保留。本人创建示例项目或采纳首次引导时，按第 111、112 条记录启用选择。
- `D-23` 的定时任务靠同域默认放行读取本分区数据，创建时免写授权记录。
- 原口径按设备分别取得本人的同意。第 112 条确认，同账号个人同步带回的本人启用选择也算允许。
- Work 的凭据文件名单由 `packages/contracts/src/platform/credential-paths.ts` 维护，测试逐项核对上游名单。

**统筹 2026-12-03 按原则定的口径（非用户原话，已告知用户，可改）**

- **`@会话` 带脱敏正文（`D-17`）在本批只做「按需现读、读完不存」**：不建索引、不落库，「本机脱敏临时索引」留给第 60 批。正文一律强制脱敏后才交出，不看调用方是不是本人；带多少按已选模型的窗口定，取不全时如实说明带的是哪一段。插件经资料代读仍拒，引用种类仍不含外部会话。`D-17` 取代 2026-11-07「`@` 只带标题、目录和工具名」的旧决定，`horizontal/sessions/README.md` 与 `specs/sessions-rebuild/` 的旧句由 P 线在同一个 PR 里标明已被取代。
- **外部会话的授权按「删到只剩配置」验收**：接上统一权限服务后，项目 AI 许可那张表没有了，读取范围表只留「读哪些来源与目录」；读取前后的复核（`S-sessions-recheck-before-return`）保留，版本来源换成统一权限服务。
- **评测（`BLIND-26`）两件都做**：表进 `observation.db`；服务与 `evaluation.*` 动作默认不装配，评测脚本与环境开关时才挂。
- **会一直长的记录不整份读写**：外观的换肤回执、自动化建议的两份文件进 `home.db` 时一条记录一行；条数上限与「一条坏、整份锁死」随之消失，作为这两个搬迁 PR 的验收点。
- **首页的四类审美检查现在就删**（写死颜色、对比度、暖色用法、胶囊圆角，`D-33`）；七类隔离与范围检查留到首页并入 `surfaces` 时。能力库不收插件自报的技能与工具、首页引用的动作须对插件受众公开，这两条是安全不变量，保留。
- **放置在转成或复制到别的插件时不替对方截短名字与摘要**（`S17`）：目标插件自己有上限的由它如实拒绝。
- **账号区的七处确认保留**，原生确认框换成页内确认；**窗口位置与大小**存在桌面应用自己的配置目录；**待办整理**一段失败时保留已整理好的段；**表格与问卷**的请求体上限本批不调高；**记忆的相近内容自动合并**（0.85）本批不动，进出口候选。
- **登录相关**：联网请求 15 秒没回应按失败处理并提示；同一个人重新登录后不刷新页面。
- **日程里被别的插件托管、从不展示的提醒行**在权限关闭期间被删掉，不改（任务与操作本身留着）。
- **热路径 `B-01` ～ `B-16` 的去向**汇成一张表（统筹笔记 `h-ledger-hot-paths-1203.md`），出口按表逐条对账；`B-03` ③、`B-06`、`B-12` ②、`B-14` 四条在 `apps/local-host`、还没有主人，最迟波 3 中段派出。

**统筹 2026-12-03 模块审计核对后的口径（二）（统筹口径，非用户原话，已告知用户，可改）**

模块 13、15 ～ 18B 的源码审计逐条对过 `origin/main`，核对全文在统筹笔记 `audit-module-*-verdicts-1203.md`。下面只记改了本规范说法或补了归属的。

*更正本规范的事实*

- **`BLIND-08` 手写 `TcpStream` 是四处**：`shelf_http.rs`、`personal_session.rs`、`web_identity.rs`、`context_directories.rs`。合一时「证明对端是本 Home 的服务」与「发凭证」必须留在同一条连接上。
- **`BLIND-03` 的存放处**是桌面应用自己的配置目录、按 Home 分键，不是 `config/desktop.json`。
- **桌面的个人账号原生通道不合并**（`D6-06` 后一半）：令牌只在原生一侧、先证明对端再发凭证、只放行固定请求，是有意的安全设计。桌面走原生通道、浏览器走页面会话，两条各有用途；要动它先出设计并问用户。`D6-06` 前一半（页面替原生轮询置物架设置）并进 U 线桌面那一刀，原生自己读。
- **`apps/server/` 仍是本机启动器，`server/` 提供云同步与团队讨论，`demo` 命令也在用。** `113-8` 按 `BLIND-25` 清理本机接续对 Goals 的耦合和连带死代码。
- **`BLIND-20` 的前提**：对话附件后端是单个 5 MiB、合计 25 MiB、一次 6 张图，没有 `.xlsx` / `.pptx` 读取器，不存在「后端支持 32 MB」。本批做空 MIME 按扩展名认、大图在页面里等比压缩；用户 2026-12-03 定（弹窗「不新加限制（推荐）」）：Work 不设一轮图片张数与合计上限（删 `round_images`），单张超过 5 MB 的先在页面里压缩，其余只受上游物理上限与模型限制，上游拒收时如实告诉人；`.xlsx` / `.pptx` 不写读取器，只白话拒收：表格建议另存为 CSV 或 PDF，幻灯片与文档建议另存为 PDF 或纯文本（统筹 12-03 拆开）。
- **`BLIND-22` 的修法改写**：不做「子页自己签发交互凭证」（自己签自己验，等于没验）。父窗的交互判断只是防骚扰，不是安全边界；偶发失灵那一半由 U 线先在真机上复现再定修法。切项目防抖已改成半秒内至多跳一次、被拦时提示（`S-47`）。
- **`113-8` 的「4 个退役插件残余目录」在仓库里已没有对象**（只是本机旧检出里被忽略的构建产物），出口对账时写「仓库里无此目录」。
- **`BM-857`「深链卡死」已过时**：回填逻辑与用例都在。
- **首屏调度、隐藏帧保活与框区**（#2633、第 127 条 Q6）。首页首屏等待 3 秒（`DEADLINE_MS`），最多 4 路并发读取（`PARALLEL_READS`），已打开的窗格最多保活 4 个隐藏帧（`KEPT_PANE_FRAMES`）。这三项算资源参数。框区去掉 `FRAMED_AREA_LIMIT = 4`，只挂载可见框区。
- **插件命令行工具的四条命令以 `BLIND-13` 为准**：`create`、`dev`、`pack`、`install`。`validate` 不单列，`dev` 与 `pack` 自己做校验并把问题说清。删掉 `pack-bundled` 后，随应用自带的技能包改由构建期的库函数生成，X 线在方案里写清。命令行输出改英文本批不做。

*刷新、定位与形状声明*

- **`recordRow`、`searchRow` 两个登记钩子删掉**，换成页面接口：外壳发一条 `open-record { id?, text? }`，页面用 `onOpenRecord` 接，返回 false、抛错或没注册时外壳给一句轻提示。全局搜索的定位到文字并进同一条消息。顺序：C 线合同与 SDK → B 线十五个插件 → X 线删钩子，都在 Goals 搬进隔离画面之前到位。
- **`output_schema` 在波 3 整个删掉**。今天读它的三类用途各有替代：判断动作改用显式的 `choices` / `suggests` 声明给工作流取可选结论；外部工具看到的工具描述随运行时校验一起去掉输出形状；SDK 的声明核对收窄。替代读法先合入，再删声明；删的过程不许悄悄降级，取不到时留诊断。
- **`view_changed: false` 四处一起删**（合同、宿主、Feed 两处），由动作上的 `invalidates` 声明取代，写进 C 线的刷新合同。`host.refreshShell()` 随刷新合同删。
- **登记钩子去向表的验收只认一句话**：合入后 `PluginRegistration` 只剩 `create`、`package_name`、`factory_export`、`manifest`，每个被删的字段在表里有一行去向。
  已于 113.3 `2c-5`（`host-08`）收窄到这四个字段（合同 `packages/contracts/src/platform/plugin-registration.ts`，生成器 `scripts/generate-plugin-registry.mjs` 按语法拒绝其余键）。登记钩子去向表：

  | 被删的登记字段 | 去向 |
  | --- | --- |
  | `project_runtime.{create, package_name, factory_export}` | 原样平铺到 `PluginRegistration` 顶层；`package_name` 必须是本包包名，由生成器核对 |
  | `project_plugin_id` | 插件同一文件里的 `workbench` 导出（`BuiltinPluginWorkbench.project_plugin_id`）：项目内键，也是页面与记录打开的 `surface`；生成器把它与 `registration` 拼成目录条目 `BuiltinPluginEntry` |
  | `workbench.order`、`workbench.contributions`、`workbench.clientMounts` | 插件自己的 `workbench` 导出（`src/registration.ts`），不再在 `PluginRegistration` 上 |
  | `workbench.stylesheet` | 插件自己的 `workbench` 导出；只经 `/assets/molis-work-plugins/<id>.css` 进它自己的 `srcdoc` 帧，不注入外壳样式表（`C-10` 不变） |
  | `workbench.clientFactory` | 插件自己的 `workbench` 导出，即内置插件对应已装包 `client.mjs` 的页面客户端；只装进它自己的帧 |
  | `sync` | 集合由 Manifest `sync.collections` 声明，插件运行实例自己提供（`PluginAppContribution.sync`，或宿主读声明的 `sections`/`tracking`/`aggregates`）；内置插件已无登记绑定。平台自有面 Shelf 的绑定留在 `HostSurfaceRegistration.sync`（它不是插件，不在目录里） |
  | `observation` | Manifest `observation.coverage`（113.3 `2c-1`，`ai-03`） |
  | `summary` | Manifest `summary` / `summary_text` |
  | `catalog_order`、`companions`、`default_enabled`、`home_dock_default` | Manifest `dependencies[].enable_with`；新建项目预设在发行配置 `apps/local-host/src/release-profiles.json` 的 `defaultProjectPlugins`（`D-01`，Q5 已从平台模块挪出）；`home_dock_default` 照 `S20` 删 |
  | `runtime`（Home 级） | 删除：目录插件只按分区运行（109-3、113-4） |
  | `workbench.searchRow`、`workbench.recordRow`、`workbench.frameStyleFeatures` | Manifest `ui.search_row`、`ui.record_row`、`ui.style_features`（113-B1） |
  | `clientUses`、`surfaceAliases`、`clientServed`、`clientAssets`、`settingsStylesheet`、`stylesheetPrefixes`/`stylesheetShared`/`stylesheetUses`/`stylesheetLayer`、`specimens` | 删除，无替代（`C5` 私有钩子与 `BLIND-27`） |
- **谁删合同字段，谁在同一个 PR 里改完所有声明文件**（20 份原生插件 Manifest，加四个官方集成包各两份）。

*归属与顺序*

- **新建项目的预设卡片**（`D-01`）归 U 线，清单是 `modules/projects` 里的数据；预设先到位，再删 `default_enabled`。`home_dock_default` 照 `S20` 删。
- **六个插件迁库的前置**：S 线先撤掉平台服务加入插件事务（受理账 → 上下文账 → 定时与通知），其中定时与通知必须在 Schedule 搬库前合入。
- **组件板代码不进生产包**（`BLIND-27`）归 U 线、排波 3，两个包一起拆，`specimens` 登记钩子同一刀；`craft-finish-*.ts` 并回基础样式不在本批出口。动到预算表里路由条目的在 PR 里写明原因、评审时看（用户 12-03 删去「调高预算先问用户」）。
- **界面不自己写上限，读合同里的一份**：对话附件的数量与大小、可编辑提示词的字数都照此办；五处两万字的悄悄截断合成一个工具，截了要告诉用户。
- **写死的插件名**（`C9`）：工作台词条与调用点归 U 线，系统技能里点名 Goals 的归 A 线。
- **项目讨论的前端并进统一对话底座**（U 线），是删 `packages/im-ui` 的前置。跨项目搜索的服务端（N 线）与界面（U 线）同一批合入。
- **「驱动只有官方包能提供」放开**（`C7`）：合同归 C，宿主加载归 X，服务名单换成按来源核对归 N。N 与 X 合写方案，逐条写哪些安全条目的拒绝会变；规范没覆盖到的放宽问用户。
- **去掉自建的命令行工具下载器**（`D5-04`）连同官方集成包里的发行物声明与合同里的 `CliDistribution` 一起删，不保留代装：只探测本机有没有装，没装就给安装指引和「再检查」。
- **四个官方集成包合成一个**（`D5-07`）归 B2 线、N 合审、排波 3；两份 Manifest 只留一份。要改门禁读法的先问用户——已问，见 §5.9 第 100 条（只留代码里那份，授权只限两处读法）。
- **插件进程隔离**：服务面是完整的 `PluginHostServices`，「沙箱插件不给」的服务表删掉；X 线先列出哪些安全条目由拒变放，规范没点到的问用户。GitHub 的 git 操作经 `services.vcs`。
- **Goal 交接读口只给事实**（`goals.subject.read` 不带指令口吻的文字）；`focus` 链整条删。Home 级插件从项目里移除后终端面板没人收尾，补上是删专属终端那一刀的前置。
- **角色成员的「跟随原件 / 保留本项目这版 / 看差异」流程保留**；去版本号后怎么知道原件有新内容，由 A 线写进换包方案。
- **第 64 条分两步落地**：今天工作流与外部工具调删除类系统动作不会先问（K 线在 #2468 上实测：工作流直接删；外部工具因「不声明权限的系统动作默认放开」连授权都不用）。所以草稿删除先保持只有本人能删，等统一权限服务的「执行前先问」（P 线核对第 5 步）合入后，由 K 线一个 PR 放开三类调用方并带回「助理先问」用例。「默认放开」含删除类与对外发送类这件事按安全缺口交 P 线，先出清单与只收紧的方案。
- **窄屏的账号入口**（T 线 #2511 评审时发现，原有布局）：960 以下外壳隐藏整条账号栏，窄屏上没有账号入口，登录过期看不到、也没法重新登录或换号。归 U 线，#2511 合入后单开小 PR：窄屏下账号入口够得着（用组件板已有控件），过期状态同样看得见并能点「重新登录」；出中英、深浅、390 的图由统筹审。BLIND-10 自己只管 960 以上的账号栏与菜单：三种语言的栏上小字不许出省略号，过期时「重新登录」是带边界的主按钮并与说明同一分区。
- **动作「不可用原因」只有中文**（#2526 评审时发现，原有缺口）：内核给出的不可用原因都是写死的中文字符串，`ActionAvailability.reason` 不是 `TextRef`，英文、日文界面会原样看到中文。归 C 线出方案（原因改成键加参数、由显示方翻译），排在刷新合同之后；#2526 这个过渡 PR 不背。
- **第 59 条的核实结果**（T 线）：Auth 对到期、设备被移除、注销、全部退出答的是同一个码，分不出。本机按这次登录自己的结束时间区分：到了结束时间是自然过期，照第 58 条；之前被拒就是被收回，照第 59 条；分不出的按被收回。「被移出团队」不在登录判活里，个人空间不受影响，留给团队空间那一批。

**统筹 2026-12-03 按原则定的口径（三）（非用户原话，已告知用户，可改）**

- **平台服务加入插件事务的终态只有一种**（承第 35 条「不留过渡层」）：权威行写在插件自己库里的 `molis_*` 表，随插件事务一起提交；宿主在提交之后派生索引，索引能从各主人重建。不做两步提交。分界：总览与待处理条目向主人现读；待处理的「本人已处理」状态与同步流水触发器仍是平台记录；定时、上下文账与通知的待投递用提交后派生的中央索引（已投递是平台记录）；成果登记（`artifacts.join`，`RAC-510`）走同一种提交后投影。提交钩子与重建入口这套原语归 S 线（「撤掉平台服务加入插件事务」那一项），放 `packages/storage`。插件进程隔离（X 线）不为它造一条将来要拆的同步桥：先合入的服务，进程间调用表里就没有加入事务这一项；先后有冲突时 X 与 S 写明顺序交统筹定。
- **插件进程隔离的补充**：进程间调用表从 `PluginHostServices` 类型生成，不手写第二份；事务由宿主持有、用专用连接；Linux 不是发行的桌面平台，隔离在 Linux 上只做诊断不做强制。删除范围补七处：`artifacts.join`；`InProcessAdmission`、`in_process_denied`、`fixtureAdmission`；`assertScopeFitsRuntime` 的 `execution === "host"` 分支；合同 `execution` 字段（C 线删）；生图按「自有」给改成按声明与授权；丙类免同意归 X-6 写明；`plugin-reviews.ts` 的旧注释。
- **`C7` 放开后的重名规则分两类**（谁能用一条连接见第 70 条）：名字类（回调别名、标志、单例名）安装时按名字归属检查拒绝；同一种服务有多个提供方时允许并存、启用不失败，由本人选绑定哪一个。平台只按 Manifest 加载服务声明，切换时在同一个 PR 里删除专用目录与扫描入口。
- **文档类插件保存时不丢已经生成的内容**（表格、演示、问卷）：两处同时保存时，后到的一方不整份覆盖。条目记「加入时的版本」「最后改动时的版本」两个数；页面把读到的版本与本人改过的条目作为信息带上，服务端保留页面没见过的新增、取别处改过而本人没碰的那版，返回合并后的记录；不为此新增拒绝。合并是 `packages/plugin-sdk` 里一份纯函数（C 线合审），三个插件共用；回滚与整表替换同样盖版本。两边都改同一条怎么办见第 71 条。替代办法合入之前，这三条保存路由现有的版本核对不删。归 B2 线。
- **登记文档的落点**：`docs/system/CONTRACT-CHANGES.md` 的新条目接在本线上一条登记后面，不接文件末尾。不同线落在不同位置就不互相冲突，不为此改门禁读法；「一条一个文件」要改门禁脚本，留作候选、先问用户。
- **合同大改先落、其余合一轮**：改到所有调用方的合同 PR（如给调用上下文加 `principal`）先单独入队；落地后各线同步 `main`，之前各自完整测试已通过的 PR 合成一个集成分支再跑一轮，通过后一起入队。碰同一批文件的 PR 合成批 PR 一起落（`MERGE-QUEUE` §1a）。
- **省略提示那条界面用例在 CI 负载高时偶发**（`VUX-05`，同一分片位置三次里红两次，本机与另一轮通过）：PR 没碰这条路径时按时间类失败处理、不挡入队；根因归 T 线单开小 PR，不加等待、不进隔离名单。
- **带进对话的文字材料上限只有合同里一份**（`AGENT_TEXT_MATERIAL_CHARS`）：说明里点名它跟随的上游常量，宿主适配层加编译期核对，超限提示用常量的数；助理这边两处不提示就截短的地方（`assistant-round-materials.ts`、`assistant-inputs.ts`）改成如实说明，换包后由 A 线小 PR 做。

**统筹 2026-12-03 按原则定的口径（四）（非用户原话，已告知用户，可改）**

- **宿主线程同步等插件回答，最多等 30 秒**：只对「宿主线程停下来同步等」这一种等待生效，到时报错放开宿主线程；异步动作的总时长与持有事务的时长不设墙钟（承第 72 条与上面去掉「跑命令 5 分钟」的口径）。它与 `L5-13` 同属物理底线，不是业务限额；`L5` 表的行与计数随 X 线引入它的那个 PR 一起改。
- **所有「整份写回」的保存路由，在替代办法合入之前都不删版本核对**：上面「文档类插件保存时不丢已经生成的内容」点名了三条，范围扩大到十二个插件里每一条把整份内容写回的保存路由；B2 线列全表，逐条写明是换成合并、换成事务内重读，还是保留核对。只追加、只删除、发布、导出、逐字段局部更新这类不整份写回的路由不在此列。单段文字的替代办法见第 75 条。
- **启动时注入代码的环境变量按判据列名单，不按名字猜**：点名的（`C-06`）加同类启动钩子，判据是「不经程序要求、一启动就执行或加载指定代码」。两套外部工具服务合一之后，各使用方拿到的基础环境不比今天宽；终态页列一张「基础环境来源」表。归 N 线（`D5-01` 第 2 刀）。
- **Agent 的四个字段按决定 70 放行，不弹窗**（从外面安装的插件能否装到个人空间已由用户定，见第 74 条）；2026-10-26 当时附带的各条子限制，在拒绝对照表里各占一行、写明去向（留、改由声明与授权管、删）。Manifest 顶层与安全相关的块里不认识的键照旧拒绝。归 X 线。
- **插件进程隔离第一步的范围**：新的安装格式（构建输出的 Manifest、入口、页面脚本、语言包）与新的插件宿主进程一起上，旧的沙箱包格式在同一个 PR 里删，不留两条路；合同一半归 C 线。自带插件整体搬进新宿主是第二步，排在 S 线提交钩子那几刀之后。这个 PR 单独跑一轮完整测试，安全评审单派。
- **合组之后要按合起来的样子过门禁**：合组前核对每个 PR 的门禁在它最终的头上跑过（有冲突的头没有任何 PR 检查）；合 `main` 后跑 `pnpm merge:regenerate`；页面体积按合起来的算，超预算的那个拿出本组，由作者减字节后单独落，不为它调预算。
- **合同大改的同步顺序调整**：给调用上下文加 `principal` 的那个 PR 改为最后同步一次——先把已评审、已测过的存量 PR 落完，它再合 `main`、给新落的代码统一补上，单独跑一轮完整测试后入队。原因是每落一个 PR 它就再冲突一次。

**统筹 2026-12-03 按原则定的口径（五）（非用户原话，已告知用户，可改）**

- **上面「口径（三）」里 `VUX-05`「按时间类失败处理、不挡入队」一句作废**：根因已查清是用例没等页面里的内嵌框加载完，测试已修并合入；同类偶发先查就绪条件，不按时间类放行。
- **给调用上下文加 `principal` 的那个 PR 先落，其余在途 PR 等它落地后各同步一次**（取代「口径（四）」最后一条里「它最后同步」之后的排法）：它已同步到最新 `main` 并单独跑完整测试；其后新增调用上下文的 PR 在同步时补 `principal`，增量只有冲突与补 `principal` 的，PR 检查全绿即可入队，不再跑完整测试。服务连接的 MCP 会话主人改成只读 `principal`，由 N 线在它落地后单开小 PR，P 线合审——身份只留这一个来源。
- **合组完整测试的两条补充**：入队前看组测基点之后 `main` 又落了什么，有相关改动的在同步后本机重跑定向用例；合并队列里红了，先看重排之后的那一轮再决定出不出队。同时在跑的完整测试不超过三轮。
- **页面体积超预算的 PR 不调预算**：读屏播报口那个 PR 合组后超了插件框路由的上限，拿出本组、由作者减字节后单独落。
- **同一个插件换安装范围（项目与个人空间之间）维持拒绝**：第 74 条放开的是「从外面安装的带程序插件可以装到个人空间」，不含已装插件换范围。第 74 条的实现单开 PR，排在自带插件搬进新宿主、两套宿主合并之后；此前安全不变量表不先写「已放开」，也不为外装插件另建个人空间专用路径。
- **第 75 条在单行内容上的做法**：标题、分类名两边都改时，本人的留在原处，另一版另存并显示在输入框下方、标「另一处的修改」。助理或外部工具带了读到的版本但没带读到的文字时，以两边共同的行作底来合并，不另存历史文字；完全没带读到的版本视为有意整份替换，页面保存必须始终带。归 B2 线。
- **「只许宿主写」的表按判据定，不按表名**：带宿主填写的可信身份列的表只许宿主写；插件自己声明的概览行留在插件库，宿主读它时「是谁的」只从读的是哪个库得出，行里的身份内容一律不信。终态只有一条概览路：所有插件经 SDK 写自己库里的概览行，平台表与 `services.overview.join` 在 B 线搬库时逐个删调用方、最后一个搬完同 PR 删除。派生索引原语以概览索引为首个使用者；不在启动时全量扫库重建（12-03 评审后更正：改用按库的提交标记或首次读时重建，与从哪个入口启动无关），读不准一个主人现在的状态时不删它在索引里的行，更不删它自己登记的事实；重建失败不影响业务写入。归 S 线。
- **认领板正文写短**：GitHub 正文上限 262,144 字节，认领板 12-03 整理到约 14 万；已合入的行只留 PR 号、合入提交号与余项编号，超过 20 万字节就整理一次。

**统筹 2026-12-03 按原则定的口径（六）（非用户原话，已告知用户，可改）**

- **第 80 条在 Coding 插件里同样生效**：Coding 自己那处「最多 6 张」与合同字段一起删，同一个 PR，不留两套口径；B1 线合审那几行。
- **「记住这次选择」没记成时要如实告诉人**：换包后，记住授权这一步若失败，上游会把这次授权降为只对这一次生效；Work 不把它当成「已记住」显示，页面如实说这次只对这一次生效。记住授权的回调里不再回调运行时的写入口（换包后那样会互相等死）。归 A 线，P 线合审。
- **换包是单向的**：新包写下的检查点旧包读不了，换包后不能靠换回旧包回退；这一点由换包 PR 写进 `docs/system/CONTRACT-CHANGES.md`。本机没有要保的旧数据（零迁移），所以不为它加兼容读取。归 A 线。
- **换包清单里拿不准的几项命中就停**：角色的联网开关被上游丢弃、界面操作默认不把截图发给模型、插件恢复时跳过失败项、记忆导出少两个字段——这四项 A 线核到 Work 确实用到其中哪一项，先停下报统筹，由统筹弹窗问用户，不自行绕过。
- **`D5-01` 第 2 刀的评审结论**：启动时注入代码的环境变量名单按判据成一份、查找可执行文件只有一个入口，方向认可；评审指出的五处必须改完再测完整测试。`C-06` 的拒绝在这一刀只是换了实现位置，字面与用例不变；两套外部工具服务合一要到第 3 刀才收口，在那之前安全不变量表不改写。归 N 线。
- **同步时只补 `principal` 的在途 PR 已按「口径（五）」入队**：P 线「授权只认一处」与 S 线「Home 块按名推广」两个 PR 在加 `principal` 的 PR 落地后各同步一次，增量只有冲突与补 `principal`，PR 检查全绿后入队，没有再跑完整测试。前者完整测试里红过的一条界面用例单跑全绿，定为与它无关的偶发，成因由 T 线在查，不按时间类放行了事。

**统筹 2026-12-03 按原则定的口径（七）（非用户原话，已告知用户，可改）**

- **别的会话写的「用户知悉」「已拍板」要查到出处才算**：PR 描述、笔记、审计里这类说法，统筹在总规范、批次页或用户弹窗记录里查不到的，一律按没定处理、补问用户（第 84 条即是）。
- **G 线剩余门禁分三个 PR 收口，各自跑完整测试、不合组**：长度与计数类数字锁一个；点名插件的历史扫描、命令行与 MCP 管理入口的形状扫描、通用的插件包完整性检查（变严）与第 82 条一个；源码计数里的数字锁一个。「禁写死动画曲线」的检查保留；「兼容字样只许变少」保持现状，等现存三处删完再提改成绝对零。
- **`UUID` 成为唯一身份的窗口（`W1-f`）**：「这一次运行」是内存里的激活租约，存活判断只有一个函数，租约不进库、不进工作记录、不进进程间载荷，插件工作进程的起停挂在同一个租约上。跨激活或要经浏览器往返的比较，用插件记录上的一个单调修订号——它是记录的行版本，不是身份、不当键、不进授权键。动作解析（一个解析函数、按提供方建键的注册表、场景键带提供方、外部工具名撞名时带提供方而不是整个列表失败）拆成先行的单独一个 PR；测试夹具的机械替换用「脚本加对照表」作为最后一个提交。「官方」只是界面标签：同名时不因它自动挑选、不影响顺序。工具名是否一律带提供方留到波 3 去掉版本后缀时一次定。
- **新安装格式那一步里，从外面安装的包暂时带不了角色材料**：旧格式的角色链在同一个 PR 里删，不留空壳；代码包声明提示词、正文作为包内文件（与自带插件同一机制）的后续 PR 必须在波 3 出口前合入。这一步里由拒变放的拒绝与删掉的测试要有一张对照表，每行写依据的用户决定或接着守它的用例，找不到依据的先停下报统筹。
- **启动本机程序的环境变量名单这一刀不放宽任何现有拒绝**：`main` 上拒、新名单按判据会放行的变量（如只用来选运行时位置的 `JAVA_HOME`），先保持拒绝，是否放行另问用户（已问，见第 85、86 条）。
- **拒收与超限的提示要说对原因**：读不了的文件按种类给建议（表格另存为 CSV 或 PDF，幻灯片与文档另存为 PDF 或纯文本）；发图被上游拒收时，能区分张数、合计大小、单张大小的各说各的。
- **测试工具的点击加固**：按下之前核对落点下的元素就是目标，不是就重新量、有上限地重试，超过上限报错并写明落点下实际是谁；不改成绕过遮挡的直接触发。单开 PR、单独跑完整测试。
- **Mac 上一条界面用例反复超时，先查是不是性能回归**：现象是宿主每次请求都重算动作可用性、把事件循环占满。先对比合入前后的画像定位到 PR，再派给主人修；不提高超时、不靠重跑放行。

**统筹 2026-12-03 按原则定的口径（八）（非用户原话，已告知用户，可改）**

- **Mac 上那条界面用例的超时不是回归，是既有热点**：宿主每次读表面槽都重算动作可用性，合入前就有。派 P 线做平台通用的可用性缓存：只缓存「目录里有什么、对这类调用方可不可用」的派生结果，键带调用主体与目录版本；「此刻还有没有权」的核对不缓存，撤权、停用、卸载后的下一次调用必须立刻看到，各有用例。Mac 测试进 CI 的 PR 等它合入后重跑，不提超时。
- **外装集成包的确认单不再列「带账号的请求只能发到这些来源」**：新安装格式那一步之后，外装集成包暂时用不了来源账号，这一行与预览一并撤掉、不留空壳；包里对来源的声明与校验留着。带账号的拉取随「开放连接器」那一步带回，**波 3 出口前必须合入**。
- **成果库里用字符串拼表名的地方改源码，不改检查**：归 S 线，随下一刀。
- **去掉「按读到的版本才写」之后红掉的用例，不改断言**：先定位到是哪个 PR、哪条保证，原来靠版本核对守的保证要写清现在由什么守；守不住的是产品回归，修源码。
- **提交钩子收成一个入口的那一刀（S 线）评审必须改三处**：忘记一个插件时不得删它自己的到期项；不留两套调度，文档与代码一致；不许每次启动全量重建总览。
- **换包 PR 的完整测试大面积红（十七片）**：按簇找根因，逐簇定性（产品回归、预期变化、用例过期），预期变化的在 PR 里登记依据；不改断言含义、不加等待、不进隔离名单；一次推齐再起单独一轮。
- **提交钩子那一刀收小到只有「写库事务一个入口」**：没有调用方、形状未定的派生索引原语不先进 `main`，随下一刀连同调用方一起来；提交成功后某个后续动作出错时调用方会收到异常而数据已写入，这是原有行为，照实写进说明并有用例。
- **新安装格式那一步之后恒为空的旧「安装批准」整套同 PR 删**：条件是只删已经拒不了任何东西的部分并逐项给证据；「同一个插件换了内容、新包多要权限时，多出来的在本人同意前不生效」要写明现在由谁守并有用例，没人守就停下问用户；确认单仍照实列出插件要的权限。
- **表单：别处只改了标题后提交，成功并记下提交当时的题目**（依据第 52 条，预期变化）；别处改了题目本身时，答案对不上现在的题目要拒绝并用白话提示，已填内容留在页面上——这层由内容核对守，不靠版本号。
- **侧栏输入框偶尔拿不到焦点是产品缺陷**：侧栏仍是顶层焦点目标时，里面的页面就绪后重新接到焦点，焦点被别处拿走不抢回；不加重试与等待。根因有两种可能、未完全确认，PR 照实写。新用例必须先红后绿。归 U 线。

**统筹 2026-12-03 按原则定的口径（九）（统筹口径，非用户原话，已告知用户，可改）**

- **同名能力按提供方解析那一刀（C 线）评审必须改四件**：平台自己的能力不能被同名插件占住或顶替，平台调用点一律解析到平台；助理网关不借这一刀放宽原有范围；有歧义时只列调用方本来看得见的候选；与这一刀无关的文件拿掉。另定：别的项目里的能力对外仍报「不存在」，不因为按提供方解析而透露「有但看不见」；两条底线各配用例。
- **动作可用性缓存那一刀（P 线）评审必须改四件**：缓存成立的两条前提（每个写入方都推版本戳、每次调用都现读）要么做实要么不靠它——子进程里的升级写入与升级恢复两处现在不推戳；调用门口在同一轮目录读取之内时也不得读到旧结果；「此刻还有没有权」不进缓存；各配用例。方案没回话就开 PR 的做法不再重复。
- **概览派生索引那一刀（S 线）的条件**：提交前写标记、首次读时重建，只留一套调度；优先不升库版本；判断一行归谁不按表名；读的时候隐藏脏库行的现有做法不动，以后要改显示方式先弹窗问用户。
- **资源共用池的做法（A 线，落实第 88 条）**：只在内存里的内容在一轮结束后到期回收；落盘的回执与审阅内容跟着对话走，删对话时一并撤掉；池调到 512 MiB。长期留着的可回看内容怎么处理已由用户定，见第 91 条。
- **换包后留下的一处 `C-09` 旧隐患归 A 线紧跟的小 PR**：对话已结束、任务板那一格已被撤掉时，释放路径上「核对还有没有权」与「写入」之间隔着几次等待，撤权落在这段里仍会删掉一条不带内容的排队指针。改法：把核对挪到紧挨写入之前。安全增量复核的其余建议（被拒起步只记一行要在第一次接受时锁定、两条用例补断言与改触发方式）同一个 PR；这些都不挡换包入队。
- **角色版本号仅是 113-6 删除前的过渡。** 当时的换包补丁按模型手册第 13 节处理。`113-6` 删除角色版本号，保存后即使用最新角色。「来自补充」的本人入口这次不补。
- **两条偶发的定性（归 T 线）**：模型预算用例里按时长那一例靠真实时钟、预算只有 100 毫秒，改成假时钟；助理页面几条用例按旧坐标点击，做点击加固。都不提超时、不进隔离名单。
- **合组完整测试里只红了某个 PR 自己新加的用例时**：同组其余 PR 若不碰那个文件、自己的改动在这一轮通过，可凭这一轮入队，评论里写清；红的那个退回主人定性，修好后单独再跑。
- **英文词典里单句超过长度上限会让整包被拒，而健康检查没有抓到**（B2 线发现）：先登记；翻译门禁要不要补这一条归 G 线看，改门禁脚本先问用户。


**统筹 2026-12-04 按原则定的口径（十）（非用户原话，已告知用户，可改）**

- **同名能力按提供方解析那一刀（C 线）完整测试后的三件**：置物架接收能力的调用点钉到平台；按调用方看得见的范围过滤后一个候选都没有时，报「没有这个能力」而不是「别处有」，`S-31` 那条用例的错误码随之改（拒绝本身与「没建库」的断言不动，`SECURITY-INVARIANTS` 的行同改）；「第二个提供方不能登记已被占用的场景号」（`S-89`）这道拒绝被这一刀放开了，**恢复**，不借这一刀由拒变放。两个插件的场景同名能不能并存另问用户。夹具里没带提供方的授权补上提供方，断言不动；PR 里给出全仓同类授权的核对。以后凡让带 `S-` 编号的用例变红的改动，推之前先单列报统筹。
- **外部工具会话归属那一刀（N 线）**：转办调用开出的外部工具会话在主体被撤时不关，是 `C-09` 的口子，同 PR 补；另补三处：撤回与退役之间检查失效的窗口、走真实转办链路的端到端用例、PR 正文写明「按插件卸载时连带关掉同一插件其他安装的会话」。多跳转办只留最后一个转办方、外层主体被撤时依赖调用里在跑的外部工具调用、插件停用时是否中止，记后续。
- **环境变量名单第 3 刀（N 线）方案**：名单按「一启动就执行代码」（拒追加并从继承里剥掉）与「改指配置、主目录、包装器」（只拒追加）分两组；这一刀新加的名字都放后一组，不动本人环境里已有的值。语言服务、装语言服务、浏览器、打开文件四个入口只去掉本产品自己的变量与带 `_SECRET` 的，不套名单。代码托管插件读仓库改走平台的版本管理服务，不自己起进程。判断函数放进公开合同。现有名单里像后一组的名字要不要不再剥，另问用户。排在会话归属那一刀合入之后。
- **换包 PR（A 线）的入队证据**：完整测试在上一个头全绿；其后的增量只有合 main 与修测试类型错误（类型错误基线只减不增）时，按 merge-only 加定向测试入队。
- **只改测试的小 PR**（假时钟那一例）：只跑改到的文件的定向测试即作证据，不再跑整轮。
- **合组轮里唯一红片是别人新加的用例时**，同组里不碰那个文件的 PR 凭这一轮单独入队（口径（九）的落实）。
- **叠在一起的两刀先后入队**：前一刀（去掉上限）先于后一刀（保存时合并）入队时，main 上短时间存在「后写覆盖先写」的窗口；没有存量用户，接受；后一刀仍是波 3 出口前必须合入。叠层分支在前面的 PR 压成一个提交合入后会冲突，由主人把 main 合进来、冲突取自己这边，按 merge-only 入队。
- **侧栏焦点交接（U 线）**：按「焦点已落到本框」的事件交接，不按等一帧；实在做不到才用推到下一个任务的写法，并要连续三轮定向测试通过。
- **切语言重新加载（第 93 条）的条件**：别的窗口里有存不下来的输入时同样先确认；合同改动由 C 线合审；单独跑一轮完整测试；首屏字节若变多先停下报。先于新安装格式那一步落地。
- **新安装格式那一步（X 线）**：「换版本多要权限、本人确认前不生效」由安装确认链守住，补一条断言拒绝本身的用例；不得带着已知红的用例入队；与同名能力那一刀重叠的文件，后者先落。
- **上游「存盘内容不占上限」那一刀（R 线，第 91 条）的条件**：分叉出去的会话仍引用的内容不得被清；给出删项目时的耗时量级，若是平方级读盘同刀给批量口子；补「撤了资源、删记录前崩溃」可重入的用例；临时会话的清理路径同样堵上；修之前已经留下的无主内容不清（没有存量用户）。合入后到 Work 换包之间上游 `main` 不再进别的改动，合入后把具名提交号与提交列表报给用户再换包。
- **删项目时清掉这个项目的 AI 会话与留下的内容**（第 91 条的落实）归 A 线资源池那个 PR。

**统筹 2026-12-04 按原则定的口径（十一）（非用户原话，已告知用户，可改）**

- **换包紧跟的小 PR（A 线）评审必须改五件**：撤权的启动里任务板记账写入在真实运行路径上不经核对（测试打的不是那条路），改到真实路径并配适配器级用例；被护栏停下的一轮仍要唤醒等它的人（这个 PR 带进来的回归，夹具改成真实联动）；开始一格的写入之前核对授权；核对挪到紧挨写入之前；「只留一行不含内容的诊断」直接断言不含内容。助理子角色的版本号受同名提示词约束没升，A 线评估能否一起升；带迁移或要改规则先问用户。
- **资源共用池第一步（A 线）评审必须改**：「池满」提示只在真池满时出现，单项过大、材料过多等沿用原说法；删项目的清理方法必须实现，拿不到时不得当作已清；**「从任务板拿掉一个对话」的含义不在这个 PR 里改成永久删除**——用户第 91 条只定了删项目时一并清，清理只走删项目一条路；归还出错不得一律吞掉；回收失败后按窗口重排一次；读不出的会话索引不得静默漏清；子任务与分叉对话的覆盖要核实并配用例；存盘的回执与审阅在一轮结束后不被设到期（窗口过后回看仍在）要有用例；保留窗口用假时钟测。英文提示里「shared room」改白话。
- **概览派生索引（S 线）评审必须改七件**：读不清一律原样保留，不当成「已不在」去清；删项目后排着队的重建不得把已删内容写回；开库次数的增长改代码、不调预算；业务已提交却没写标记的两条路补上；「只读了一个库」的计数断言恢复；顺手改成果库建表语句的那个提交拿掉（它让两道检查的要求相反，这一刀不解决）；用例清单补齐。
- **新安装格式那一步（X 线）评审必须改**：
  - 事务提交成功后不得再起「没响应」计时，否则提交后再等模型的健康插件会被停掉。
  - 外装插件的分步写入不得跑在项目共用的写连接上：别人的写绝不能落进它没提交的事务。按口径（三）「事务由宿主持有、用专用连接」做，方案 X 出、S 合审。**不设总时长上限**（第 72 条），方案若离不开时间上限先问用户。
  - 同一进程里各插件、各分区实例之间的直连通道收走（`C-11`），配断言拒绝本身的用例，并自查其余共享面。
  - 联网拒绝要在自动测试里真正断言（第 97 条）；Mac 名单里已删的文件拿掉。
  - 停用、卸载要有超时，停用后的实例不得被再次拉起；新的存储原语补直接用例；交给插件进程的对象递归下来只有函数与普通数据，配用例；安全登记表里与代码不符的一句改实。
  - 当时暂留递归查询与角色字段两道拒绝。递归查询按口径（十二）处理，角色条目的未知字段按 §5.9 Q5 忽略并在开发时提醒。结果大小与行数上限属 §5.7.2 双标清零范围，可删。
  - 非 macOS 一律不启动偏离口径（三）「Linux 上只做诊断不做强制」，X 先说明 Linux 自动测试的覆盖，由统筹定。
  - 外装相对内置还缺的能力（按执行形态分支的约 20 处）逐处列「终态还是缺口」，缺口登记进批次页；面向用户的报错里不再出现「沙箱」。启动租约等 W1-f 第二个窗口后接。
- **外部工具会话归属（N 线）合入前补的两处**：端到端用例断言「撤掉转办方或主体后会话被关」本身；文档里「撤权之后零外发」按实际改准（公网一路零外发，本机与测试端点一路靠关闭传输中止、结果报不明），不为凑这句话改代码。
- **保存时合并（B2 线）合入前补的三处**：抽取与本地改同一块时整份比对结局；输入规则与补编号同装的单元用例；只有插件自己用的三个函数不进公开合同。
- **同名能力那一刀合入后的下一刀（C 线）必做四条**：三条安全不变量各补一条「另一个插件登记同名能力」的拒绝用例；一处没断言错误码的拒绝补期望码。
- **切语言重新加载（U 线）**：存语言偏好不得靠给「页面锁定期间不放别的请求」开口子；优先改顺序（草稿存完先解锁再存偏好），走不通再报统筹问用户。那三处旧监听由 U 在换包合入后于本 PR 删。
- **凭「合 main 加 PR 检查」入队的 PR 合入后**，在 main 上补跑一轮完整测试兜底（它们各自整轮测过，但与换包合在一起没有整轮测过）。
- **合并组检查里与本 PR 无关的红**：评论里写明并重新入队，同时交 T 线定性；不进隔离名单、不提超时。

**统筹 2026-12-04 按原则定的口径（十二）（统筹口径，非用户原话，已告知用户，可改）**

- **换包紧跟的小 PR（A 线）增量评审又补三处，已做实**：撤权的启动里对任务板的删除类写入也要被拒（不只拒新增）；开始一格的核对要紧挨写入、中间不留等待；守这条接线的用例必须在接线被改坏时变红。当时子代理角色绑定同名提示词，工具变化记在父角色版本上。这是 113-6 删除前的过渡。`113-6` 删除父角色与子代理角色的版本号。两处接线仍没有用例守住，不挡合入，记为 A 线后续。
- **资源共用池第一步（A 线）增量评审通过**：「从任务板拿掉一个对话」与 main 行为一致，不需要问用户；归还出错不再吞掉；「池满」现在只能按上游消息文字认，请上游分出独立的错误码，随第二次换包换成按码判断并删掉文字匹配。
- **记忆候选顺序的偶发红是测试缺陷**：列表本就不承诺顺序，改成按编号排序后比完整记录（断言内容不变），T 线小 PR 修；不提上游、不进隔离名单。被它退出合并队列的 PR 排在修复之后重新入队。
- **切语言重新加载（U 线）评审必须改九条**：分屏与侧栏窗格里没保存的输入不得漏报，也不得弹出「切换账号」的提示（账号守卫的文件保持与 main 一致）；同一个框里写过一次草稿后其余已改输入仍要报；独立的讨论窗口收到切换通知先比语言、有未保存输入照同一套问一次；连收两次通知不得问两次；仍写着「就地更换」的旧文案改掉；删掉的大用例把分屏、讨论窗口、兜底插件与深链的覆盖补回；仍断言原地切换的约十个浏览器测试改掉，其中带安全编号的在 PR 正文单列；合同变更登记补一条；PR 自己列出的残留死代码本 PR 清掉（牵涉过多时紧跟一个 PR 并登记）。存偏好失败时不重载、不广播、页面照旧可用这条已做实。
- **新安装格式那一步（X 线）完整测试 25 个文件红**（另一个是上面那条偶发）：图片一组先查同一个根因；带安全编号的四个文件逐个在 PR 正文写明是预期变化（附依据）还是回归，没有依据的由拒变放先恢复；不为变绿放宽断言。
- **自定义本机外部工具的「代装 npm / Python 包」随自建下载器一起删**（N 线）：依据是本规范已定的「去掉自建的命令行工具下载器、不保留代装」，同一套下载器不留一半。条件：探不到程序时用白话说明要先自己装并给「再检查」，动作说明也让模型请用户自己装；`npx`、`uvx` 这类「本机程序现拉包」保持 main 上的现状、不由拒变放，并在安全登记表里如实写它本来覆盖到哪；带安全编号的用例只删对象确实不存在的，开 PR 前先报清单。
- **插件停用时，正在执行的动作要被中止**（N 线后续）：现在停用只中止后台执行与模型调用，动作处理器继续跑、它发出的外部工具调用不受写前核对约束。改成停用即中止，是变严；排在新安装格式那一步合入之后，X 合审。
- **新安装格式那一步（X 线）四件事实核清后的裁定，更正口径（十一）里的两句**：
  - 非 macOS 保持不启动、不改。口径（十一）说它「偏离口径（三）」不成立：main 上外装包在非 Mac 本就不装，改成照常启动是由拒变放。口径（三）「Linux 上只做诊断」只适用于测试夹具那条路。只补一条断言这道拒绝本身的用例；两头都不跑的 56 个用例交 T 线核是否已在「只在 Mac 上跑的测试进自动测试」范围内，不在本 PR 改自动测试配置。
  - 「递归查询不执行」在项目库里原样拒、用例已搬，不用问用户；插件自己的 Home 库与分区库原来就没有这道检查，现在是「卡住」而不是「放行」，符合第 72 条。把检查开到这两种库另行登记，不在本 PR 做。
  - 按 §5.9 Q5，自带与外装插件的角色条目遇到未知字段都忽略该字段，照常接收整包，开发时提醒。Manifest 顶层及安全相关块的拒绝按口径（四）执行。
  - 库结构无变化，不升版本。
- **平台身份启动预置（C 线）评审必须改五处**：在插件平台启动时才登记的那个平台动作也要进预置名单，守门用例补「打开项目并启动插件」一条路；名字随安装变的几类如实登记为不覆盖；守门用例不按受众过滤；安全登记表新增「平台身份不能被插件抢注」一行；Home 级这一刀不预置、靠启动顺序保证，如实写明，名单另行补。
- **环境变量名单第 3 刀（N 线）评审必须改四处**：安全登记表里一行与第 96 条不符的改准；紧邻的两道拒绝补断言；拉取源码输出上限与超时的变化在 PR 写明对调用方的影响（会让原来能拉的仓库失败就保持原上限）；合同变更登记补一条。
- **头确定还要变、且尚未开跑的完整测试轮可以直接停**（让出跑机给合并队列与已定稿的头），事后告知用户；已跑出红的那一轮留着当清单用。

**统筹 2026-12-04 按原则定的口径（十三）（非用户原话，已告知用户，可改）**

- **合并前自动测试里「登录合同与回归」那一条偶发红，不归本批**：原因在账号服务网页自己——用弹窗登录回来时，主页面的「检查是否已登录」正好抢在前面，把页面带回登录页。自动测试固定用的那个账号服务版本就有这个竞态。交账号服务那边修；本批遇到就重新入队，不为它改测试、不进隔离名单。
- **平台身份启动预置（C 线）、环境变量名单第 3 刀（N 线）增量评审通过**：前者五处做实，新增一行安全登记与对应用例；后者只剩一条读路径断言会空转（改成能在实现被改坏时变红的写法），改完按「整轮通过 + 增量只此一处 + 定向这个文件」入队。
- **切语言重新加载（U 线）又定一处**：未登录时，侧栏里承载插件的那一页没保存的输入会在切语言时丢——在本 PR 修：承载页不等登录就加入「切语言前先问」的那一组；账号守卫的拒绝不变，改动只限「什么时候加入」，PR 正文单列并补未登录的用例。「切之前先催输入框立即存」留后续并登记。增量五处（切语言不弹「切换账号」提示等）待新头复核，最终头单独跑一整轮。
- **换包紧跟的小 PR（A 线）完整测试只红两个文件**：一个是已修的记忆候选顺序偶发；另一个是「改动审阅历史」的一条端到端用例两次都超时，主人分析不经过本 PR 的改动路径。办法：资源共用池第一步先合，本 PR 合 main 后定向跑这两个文件与自己的用例；那条端到端用例再红由 A 线查，绿则交 T 线定性。两处接线暂时没有用例守，记为 A 线后续。
- **保存时合并（B2 线）入队后与资源共用池第一步在合同变更登记文件上冲突**：后者合入后由主人把 main 合进来（两条登记都留、按日期排），新头只含这次合并时凭已有的定向测试结果直接重新入队。
- **波 3 出口条件追加一条**：新安装格式的 Mac 安全测试进自动测试那个 PR 合入，且 Mac 两片在含新安装格式那一步的 main 上是绿的。
- **删自建下载器（N 线，`D5-04`）的删除清单认可，带三个条件**：新的拒绝要有断言拒绝本身的用例；涉及的验收编号逐个写明去向（作废的在原规范里标注并注明依据）；每个被删的带安全编号用例写明「被拒的对象已整体不存在」的证据，统筹派只读评审逐条核。已删的输入项被合同丢弃而不是拒绝，可以，但要有「带了也不起作用」的用例。界面评审必须改四处：窄屏下「缺模块」那一页整页横向溢出；给人看的地方用程序的名字、不出程序文件名；检查中不显示「装好了，再检查」；已就绪那一行的版本号要和前半句分开。
- **四个官方集成包合一（B2 线，第 100 条）的顺序与条件**：排在删自建下载器与环境变量名单第 3 刀之后；合同里排序用的那个字段优先在本 PR 删（C 线合审），只有撞上「外装集成包带账号的拉取」才暂留并登记；门禁自测要有「三种原来会报的情况仍然报」的用例。
- **图片插件设置页选账号改嵌平台连接卡**（第 98 条的落实，X 线）：保存设置时不再收账号编号，账号只经连接卡绑定；测试夹具用测试进程里的真 HTTPS 服务、测试证书与域名替身，经连接卡保存密钥来钉地址，不为测试开回环放行。

**统筹 2026-12-04 按原则定的口径（十四）（非用户原话，已告知用户，可改）**

- **动作可用性缓存（P 线）的口径改一处字面**：原口径（九）写「缓存里不带授权与启停」，改为「调用门口一律现读，不读缓存」。跨轮保留的安装记录里带着授权与启停，只用于列目录时的显示；真正放行或拒绝一次调用时，授权、启停、版本都在门口当场读。写入方每次改动都把整张表的戳推进一格；换库版本与回滚无论成败都推戳。
- **删自建下载器（N 线，`D5-04`）两处不放开**：首版里「打开设置页就去运行本人电脑上的程序」与「失败的命令行登录请求可以无限期重开」都属于把原来的拒绝变成放行，没有用户决定不放开。落实为：打开设置页和读状态不运行任何程序，只有本人点「检查这台电脑」才运行；失败的请求只能在原到期时间内由同一个人、同一项目、同一会话重开，重开不延长到期。界面上多一个「还没检查」的状态。「用本人电脑上已装的程序与已有登录」不是新放开——合入前就有这条路。
- **删自建下载器的其余落实**：模块名在登记时就按固定写法校验；只有平台自己拼的那条检查命令报「没装」才说缺模块，别的失败一律说「检查没成功」，不给安装命令；给人看的名字用程序的名字；宿主启动时把上次没走完的命令行登录请求标成失败。备份里关于受管工具目录的那半句断言随对象一起删，客户端凭据不进备份的拒绝断言保留。
- **删自建下载器的后续（N 线，登记）**：同一服务的检查同时只跑一次；工作记录的入口由路由传进来而不是写死；不带平台前缀的产品环境变量会传给第三方命令行程序这件事，登记到环境变量名单后续。
- **平台身份启动预置（C 线）完整测试红出的模块互相引用**：名单改成宿主构造时才取、取不到就构造失败；目录读取权限的定义搬到权限表；各入口都补「能从构建产物单独加载」的用例。互相引用的那个环本身还在，同形的另一处隐患（代办权限的定义）与守门用例改读能力描述、场景同名并存一起留到下一刀。
- **切语言重新加载（U 线）锁页的改法**：切语言时锁住页面的那段，被别的代码中途解开也要保持锁住，直到切换完成或作废；动了这段机制，所以最终头要跑一整轮。未登录丢字按「承载页一加载就加入」做，账号守卫的代码与合入前逐字相同。与保存时合并在表单插件上的冲突，取「不再原地换字」的一侧，副本标记在切语言后显示新语言（有用例）。
- **切语言重新加载的后续（登记）**：承载页等待时的轮询没有上限；承载页提示条的「取消」没反应；「重载循环不写审查」缺断言；独立讨论窗口另两个分支缺用例；切语言前焦点在插件框里、重载后要不要回到框里。页面锁在安全登记表立一行（T 线）。
- **更正一条判断**：「改动审阅」那条端到端用例在 U 线整轮里的红，统筹先判为别的 PR 带来的，main 整轮全绿后更正——是 U 线自己的测试改动（重载后没有真实点击进框，Linux 上的浏览器不认没有用户操作的聚焦）。改成真实点击，不用绕过标记。
- **合并前 Mac 那一组在「构建」一步卡满 45 分钟**是跑机问题，不是产品或测试问题：遇到就在 PR 写明并重新入队。
- **换包（A 线）第二次的范围**：上游把「存到磁盘的内容不占共用上限」与「池满」专用错误码合入后，Work 第二次换包把三处按消息文字认「池满」改成按码认；具名提交先报用户。两处接线没有用例守的补测另开小 PR。

**统筹 2026-12-04 按原则定的口径（十五）（非用户原话，已告知用户，可改）**

- **统筹的一次入队疏漏与新做法**：切语言重新加载（U 线）的最终头合 main 时，在表单插件的端到端用例文件上有真冲突；统筹只凭这一个文件的定向结果就入队。合入后这条用例在整片一起跑的负载下偶发红（两轮完整测试复现），main 因此红了一段。定性是用例的等待条件不够（返回列表后没等列表真的出现就点下一行），不是产品问题，U 线小 PR 修。新做法：合 main 时在产品或测试文件上有真冲突的头，除定向外至少补跑这些文件所在的整片，不再只凭单文件定向入队。
- **更正两条判断**：其一，「表单页迟到的加载会盖掉用户刚选的分页」——主人查明忙时整页不接收点击，这个问题不存在，销项。其二，统筹要求新安装格式那一步改仓库工作须知里「数据库升级段」一句——那一句在 main 上早已删除（统筹读的是过期的副本），撤回；改为要求把插件开发手册「插件版本升级」一节改成现行事实。
- **四个官方集成包合一（B2 线，`D5-07`）评审四条升为必须改**：包内两个服务撞同一个键即报错，不许后者盖前者；三个服务互不 import，有用例守；合一后的包仍按「集成」类登记，有断言；带安全编号的拉取源码用例跟着搬家后的路径走。门禁里「按文件夹定包类型」那套机制原来只有官方集成包这一项，随这一项一起删，在第 100 条授权之内；改成从代码里读声明后，读不到一律报错，不许悄悄跳过。合同里排序用的字段本 PR 删（C 线合审通过）。主人首报「带安全编号的用例无变化」不实（有一条因路径没跟着搬而红），已退回并全仓复查旧路径。
- **场景同名并存与 Home 级平台身份预置（C 线，第 94 条的落实）**：唯一由拒变放就是第 94 条本身——不同插件可以各有同名场景，系统场景名仍保留。预置名单一份管 Home 与项目两级。一条端到端用例去掉了点击，独立核对是纯时序、没有改弱，但「点重新读取」这条路失去覆盖，要求补一步确定性的点击与断言。后续（登记，C 线）：预置名单改从平台提供方的登记推导；随安装变的身份仍可能被先占；项目打开失败时释放已登记的平台提供方；场景不兼容的原因改用文本键。
- **新安装格式那一步（X 线）再定几处**：安装确认里「读取任何公开网页 / Read any public web page」这句文案由统筹定；只在 Mac 上跑的拒绝用例必须进自动测试的 Mac 那一组（T 线核过，现有写法已被自动发现收进去，不用再改），安全登记表的 CI 列归位；本机访问一项默认拿不到，要声明并经本人同意；回环上的 HTTPS 域名替身只在测试进程里用，不是由拒变放；转发层对控制字符转义并设长度上限。「安装复核改成人话」（含 375 宽英文标签被截断）作为后续归 X 线，界面由统筹审。第二轮完整测试红九个文件，逐条归类后再推最终头，最终头单独跑一整轮。
- **只在 Mac 上跑的测试进自动测试（T 线，第 97 条与此前「加」的落实）**：测试运行脚本与选片脚本的改动属已批准的 CI 改动的配套实现，不另问。Mac 片红出的一条是删信任档之后用例期望没跟上（只在 Mac 跑，所以一直没人看见），按产品现状改期望。
- **同步服务两条限流用例依赖「同一分钟内」**（测试用的限流窗口按整分钟清零，跨分钟时计数重来，所以偶发红）：改成不依赖整分钟——一条在跨分钟时整段在新夹具上重做一次，另一条放宽到「至多两窗内必然撞到上限，且之前没有一次被误拒」，没跨分钟时与原来一样严。不加等待、不进隔离名单。
- **生图地址检查现状是拒**（内网、云元数据、解析结果混有内网地址的都拒，回环放行，图片链接二次下载同样检查；由上游的网络守卫执行）：原来没有用例钉住，A 线补一条。
- **一次误推**：统筹整理集成分支时一条命令链中途断开，把旧头推上了集成分支，触发了一轮用不上的完整测试；当即取消并重推正确的头。属「结果已确定用不上的测试轮可直接停」，事后已告知用户。
- **后续（登记）**：能力库里「此规则仅适用于选定的场景版本和提供方」是原文直出，没走文本键，留后续改。

**统筹 2026-12-04 按原则定的口径（十六）（非用户原话，已告知用户，可改）**

- **只在 Mac 上跑的测试进自动测试（T 线）入队前先定性一条偶发红**：一条「插件移出成员再加回后重新提供角色」的用例只在 Mac 上跑、main 的自动测试从没跑过它，四次 Mac 跑里红过一次（那次两遍都红），本机复现不出。查法：开一条只做诊断、不合并的草稿 PR，在 Mac 跑机上循环跑并在失败时打出现场，分清「晚到」还是「始终没有」；不走本机破例并发（本机一次一个测试是用户定的）。定性前这个 PR 不入队。终端页面的一条安全用例在另一个 PR 的检查里两次 20 秒超时、重跑通过，定为负载超时，交 T 线查卡在哪一步。
- **只为一项而起的整轮，该项出结果后其余可停**：同步服务的两条限流用例只在完整测试的一项里跑，为它起了一整轮，该项绿后其余片与这个 PR 无关，直接停掉，属「结果已确定用不上的测试轮」。
- **新安装格式那一步（X 线）第二轮完整测试的九条红**：逐条归类为测试夹具没跟上或预期变化，无产品回归，不许只改期望字符串；两条拒绝类用例确认是同一道关、只换了原因句。另修一个 main 上就有的问题——窗口缩到最小时，选账号与读数据的授权卡片显示不全、怎么滚都点不了：卡片高度取窗口、插件框与外壳各层里最矮的，正文在卡片里滚动。条件：正文露不出 80 像素，或标题、按钮行不能整块露出时，卡片不可操作并提示把窗口拉大，不能出现「只剩标题和允许按钮也能点」；插件页面报上来的可用高度只能把卡片压矮、不能撑高，报大、报零、报负数、报非数字各有用例；判断按外层实际画出来的量，不信页面报的数。后续（登记，X 线与 U 线）：放不下时由平台在外壳另开同一个区域的面板，代替「窗口太小」。
- **外装集成包带账号的拉取（C 线）方案认可**：账号放在每次调用的控制对象上，自带与外装同一个对象；自带驱动原来取凭据的那条路留到搬服务定义那一刀删（登记）。包声明「带账号的请求只发到哪些地址」随安装记录保存、安装确认单照实显示一行——这是用户 11-29「去签名后只在安装时确认一次」的直接落实，发出的范围没有变宽，不另问。补三条必须有用例的拒绝：包声明的服务与平台已知服务同名时一律按平台的地址发；声明地址转到别处时凭据不跟过去；一个包不能用到另一个包声明的服务的账号。同一插件换内容重装时，确认单列出新增的地址。「平台已知服务优先」与「只读」是过渡层，写进对应两刀的删除清单。
- **日程插件「错过 7 天的提醒硬删」的落法（B2 线）**：只拆硬删、别的不变——第 7 天仍自动跳过，提醒留在列表标「已跳过」、可重新定时。本人可以删掉已跳过的提醒；每个安装的名额满时，新提醒先挤掉最早的一条已跳过的，不挤还有效的；把已跳过的重新打开不会按已过去的时间补发，有用例守。
- **风险插件迁库（B1 线）**：四张表从项目主库搬到每个分区一份的插件库，零迁移；同步用的键仍带项目编号（各分区共用一个同步命名空间，评审认定必要）。六个插件迁库的顺序：风险 → 收件 → 清编码与版本管理插件的锁和多余确认 → 编码 → 日程 → 订阅 → 目标。
- **判断规则去掉「草稿 / 发布」两步（A 线）**：今天存草稿与发布能做的调用方集合完全相同，去两步不改变谁能让规则生效；少掉的只有「发布前必须试跑一次」，规范原文即「试跑可选」，不另问。试跑改成一句提醒，不拦、不弹确认。动作的名字本 PR 不改、紧跟一个纯机械改名 PR。删除后的撤销 = 用原来的名字再存一次，不加额外校验与记录表（方向审阅意见）。示例项目「重建 / 重置」的确认保留（清掉本人改动且不可撤回）。外观设置那一项归 U 线。
- **待办提醒不再挂在插件事务上（S 线，第 20 项第 1 步）**：提醒条目改由各插件经开发工具包写在自己的库里、平台读时按库认主人，与总览同一套；本人的处理状态（完成、忽略、重开）是平台记录。条件：原来写入时拦的东西一条不少地改到读取时拦并逐条有用例（没声明或没授权的不显示、未声明的类型丢弃、不能指到别的插件的对象、伪造主人无效、停用即不可见、按游标分页读）；判断函数只有一份、写时读时共用。**条目是否已处理按修订号判断，不按时间**——时间是插件自己写的，任何由插件写的列都不能压过本人的操作（方向审阅挡，统筹同意），配伪造用例。条目的同步并进各插件自己的同步绑定，平台只同步本人处理状态。
- **「切语言不丢输入」的铺开（第 93 条）**：约 55 个表单做法相同，在插件开发工具包里加一个公共草稿工具，B1 线做并把现有两处换成它，U 线合审，B1、B2 两线共用，不各抄一份；工具包属共享核心，单独跑一整轮。
- **插件库文件名**：用户 12-01 定「存储也用 UUID、不留短名」，分区插件库文件现在仍按短名取；风险插件迁库沿用现状不为此挡，一次改完的那一刀由统筹排进波 3 并定主人。
- **上游那一刀的评审与合入**：只读评审认定实现无问题，补两条「整批拒绝」的用例后由统筹合入；评审查出 Work 换包时要改的地方是五处而不是三处。

**统筹 2026-12-04 按原则定的口径（十七）（非用户原话，已告知用户，可改）**

- **新安装格式那一步（X 线，#2574）收口的两处**：其一，安装确认单的高度不由页面报——安装单所在区域自己声明要整块显示，页面报上来的可用高度对它不生效（原有的不变量，评审查出被改松，恢复）；窗口放不下时沿用原行为：不可操作、提示把窗口拉大、什么都不装。统筹转给主人的第一版改法（「内容比框高就算窗口太小」）是错的，会让权限多的插件永远装不上，当即更正。小窗口下权限多的安装单装不了是已知缺口，后续由「外壳另开面板」解决（X 线与 U 线，登记）。其二，连接卡上「密钥只会发到哪个地址」那一行固定在卡片标头，不随正文滚走。只在 Mac 上跑的三个安全用例文件先以本机证据入队，进自动测试 Mac 名单随 T 线那个 PR。合 main 时三处真冲突（概览派生索引那一刀），冲突清单写进 PR，并另派只读复核、整轮重跑。
- **只在 Mac 上跑的测试进自动测试（T 线，#2497）那条偶发红的定性进展**：诊断显示是「晚到」——保存返回后角色过 0.4～0.9 秒才出现，保存返回时那个插件还在启动中（先撤销、再启用）。下一步查清谁发起这次重启：若是产品多做了一次重启就修产品（T 线写、P 线合审，算 109 批遗留）；若合同本来就是「保存即返回、角色稍后到」，改用例去等真实条件，不加固定等待。修掉前不入队。
- **插件库路径按 UUID、删短名（S 线）**：用户 12-01 定「存储全用 UUID、不留短名」的落实，方案认可。插件的库只放在所在根目录下按 UUID 命名的一个位置，拼路径与取文件各只有一处入口；Home 级插件库与分区插件库同一条规则；主人文件根去掉短名那一层；合同与开发工具包里三处短名声明删除。「两个插件不能同名」「插件库名不能与平台库同名」两条拒绝随短名一起删——按 UUID 命名后结构上撞不了名，不是由拒变放；PR 正文单列，并补一条新的不变量用例（插件库目录下只认 UUID、平台库永不放进去）。零迁移。X 线合审宿主侧，C 线审合同，单独一轮完整测试。
- **第 20 项的排法（S 线与 B1 线）**：一个插件搬进自己的库，要等它在事务里用到的每一项平台服务都有「写在插件自己库里」的形态；两件事同一次落地，不留两条路。顺序：概览派生索引（已合入）→ 库路径按 UUID → 待办提醒的新形态（先用测试夹具插件作消费者，旧路不动）→ 编码插件搬库 → 收件插件（第一个真实消费者）→ 上下文账本的新形态 → 目标插件 → 定时与通知的新形态（S 线做，B2 线合审）→ 订阅与日程插件。B1 线核出还漏一项「项目日志」（事务里写、也只有主库形态），收件、目标、订阅都用到，排进同一张表、新形态归 S 线。每条旧路在表里写明由哪个 PR 删。统筹先定的「待办提醒之后马上搬订阅插件」做不到（订阅还缺三种形态），已改；「先搬库、再做第一步」是个环，未采纳。
- **安装号去掉签名那一刀（X 线）并进 C 线的身份窗口**：做成窗口里 X 线的宿主提交，不单开 PR。合同删发布者与签名、版本、安装号三样；同步用的键保留「集合编号」作为 UUID 下的子键，去掉发布者与签名。分工：授权判断与同步里的身份由 P 线写、X 线合审；同意记录由 X 线写、P 线合审。同意记录本刀只去掉签名这一段、不改判断（方向审阅意见：整表删除在 main 上已登记给 X 线波 3「同意与设置」那一刀，PR 与批次页写明由那一刀删）。平台保留的固定 UUID（如「我的技能」）遇到外来包直接拒。一个 UUID 在一个 Home 只有一份内容，「已接受内容」记录直接进 Home 库、只留有读者的列。跨设备上同一个 UUID 内容不同怎么办属于用户看得见的新行为，待 S 线确认做法后弹窗问用户，问之前不落。安全评审的必须改逐条有用例。
- **公共草稿工具（B1 线，第 93 条的铺开）分两层**：下层管存取、失败、重试与原子读改写，上层是表单草稿；现有两处同 PR 换成它。「离开前存字」的事件只在下层一处订；到点截止只在外壳一处算。U 线合审，单独一轮完整测试。
- **外观设置改成点了就生效（U 线）**：一个 PR 做完；撤销放在页面上、删掉服务端的撤销动作；侧栏与设置页之间的通知改成同一来源内的广播，只传「该重读了」、不传内容；界面语言不同刀。方向审阅三条照收：广播做成共用小工具，修订号那一列没有读者就删，撤销用组件板已有的组件。
- **风险插件迁库（B1 线，#2593）红出的样张**：组件板上的插件栏样张原来按「库在哪」推断哪些插件默认亮着，迁库后推断错了。改成直接读「新项目默认启用」的名单，不许只往名单里加一个词凑绿。
- **日程「已跳过」（B2 线，#2594）**：重新定时与删除两个新动作的受众与「恢复」相同（插件自己不能调）；状态用平台词表里已有的「过期」；删除登记为不可撤回的动作；名额满时挤掉哪一条按跳过时间、原定时间、编号排。
- **第二次换包（A 线，#2599）**：上游合审与代码评审都过。评审查出文档写得比实现多：删项目时，只读或没有可写目录的子任务没有自己的索引，它们的对话数据现在不随项目清除、留在本机盘上——旧代码同样不清，不是换包带来的。换包 PR 只把文档改成如实，并登记后续（A 线，倾向波 3 出口前修）。Coding 时间线把「这一份太大」说成「达到这一轮的执行上限」也登记后续。
- **新的偶发**：表单插件一条「切语言后回到正在填的问卷」的端到端用例，在整片一起跑时红过一次、同一提交重跑通过；交 U 线按「等真实条件」修，不加固定等待、不进隔离名单。
- **判断规则去两步（A 线，#2600）**：由拒变放的依据（用户 11-29 的裁决与总规范 §5.3）统筹核过出处；评审用安全档，检查绿后再派。

**统筹 2026-12-04 按原则定的口径（十八）（非用户原话，已告知用户，可改）**

- **判断规则去两步（A 线）评审后的裁定**：评审查出这个 PR 放开的比「少一道先试跑才能发布」多，正文没写全。定：其一，改、删已有规则走「谁能修改」这一条修改权、只问统一权限服务，不在规则服务里另判；谁能改按用户第 103 条。其二，「已删除」只在本机规则库里确实没有这条规则时才说；规则暂时没填完、调用方看不见、插件的判断下线，仍说「不存在或不可访问」，判断用结构化的原因码、不比对中文句子。其三，原来发布时做的核对挪到保存时，不能跟着发布动作一起丢：场景存在且看得见、不歧义、固定场景版本与提供方；结果与场景对不齐的，只在这条规则已被场景绑定时拒保存，没绑定的照存。其四，插件自带的规则保持不可改、不可删，本人要改就另存一条自己的。其五，正在被使用的规则不能被自动保存改成没填完，这次保存被拒、上一份继续生效，页面说一句。其六，正文与合同变更登记里的「由拒变放」逐项补全并标依据。界面四处要改：规则被删后的显示要用警示样式、如实显示不在工作并给「重新选一条」；试跑提醒挪到按钮下方、去掉「先」字；窄屏英文标题不折行。
- **「找不到判断规则」分两种说法**：从没存在过或没权限看的，仍按「场景不匹配」拒；已经绑定、后来规则被删的，单独说「这条判断规则已删除，可以重新选一条」。C 线「场景不匹配改用原因码」先合，A 线之后加一个「已删除」原因码接上，不把两种合成一种（合成一种正是上一头改红两条安全用例的写法）。
- **场景不匹配改用原因码（C 线）评审的两处必须改**：还有几处界面直接把内部英文串显示给人，全改成按词条显示并补断言；宿主对插件报错里带的词条只认「场景不匹配」与「通用错误」两类已登记的词条，不许整类通用词条放行——否则插件可以借一条「原样显示」的词条让宿主显示任意文字（评审列为建议，统筹升为必须改）。
- **插件之间互相调用改走统一权限服务（P 线）方案认可**：原方案三处接线拆开，本刀只做「插件间调用」，外部 AI 工具的授权表与本机目录的授权表各并进它们本来就要删表的那一刀，免得同一处改两遍。「同一空间里已启用的插件互调读与本地写，不再要申报与获授，默认放行」是第二章已定的原文（求值顺序第 3 步、互调矩阵「插件 A → 同分区插件 B」一行），不另问用户；插件调用「运行程序」类动作从「持有权限即过」变成要本人授权，现无调用方。插件清单里的「要用到的能力」名单这道门随本刀全删，字段本身紧接一个机械 PR 删。统一权限服务抛错或不可用时一律拒。**更正一处原文**：互调矩阵那一行写「清 4 层门」，其中「不给插件用」这一层是受众声明（只给本人的入口），不是授权门，保留；逐条是否保留在后续各刀再审。
- **切账号先问一句（U 线，第 102 条的落实）评审后再改两处**：到点之后还有一步「查有没有草稿」会一直等、没有截止，插件的保存卡住时那句提问弹不出来——正是用户定的场景，改成到点后不再等它（评审列为建议，统筹升为必须改）。本人在确认框上停超过 30 秒再点「确定」，会被另一个「窗口没回应」的计时取消、回答被丢，在本 PR 修（本页准备做完后重新计时）；别的窗口弹着确认时停太久仍会取消、可重试，登记后续。确认框现在是浏览器自带的弹框，换成页面内对话框另开设计 PR（语言、账号、到点三处）。切语言重载后工作台会自动重开之前那份表单，本人这时点开另一份会被换回去，是真实缺陷，登记后续（本人先动了就取消这次重开）。
- **Mac 那条偶发红的原因与修法（T 线）**：后台读取先把插件拉起来时，「保存成员」看到它正在启动就跳过、没等启动完就返回。修产品：让它等那次启动完成再返回；用例不改，另补一条在 Linux 上也能守的用例。与新安装格式那一步改同一个文件，排在它合入之后；P 线没空，合审改派 X 线。
- **流程运行页单步「撤销」（B2 线）方向认可**：撤销怎么算只留一份并放进合同包，线索存在流程这一步自己的记录上，不建平台回执表，不按插件名分支；「已撤销」旁在后面确有已跑到的步骤时加一句「后面的步骤不受影响」。条件：撤销命令只给本人或带不可逆效应的，不绕过；执行时重读并核对仍是同一个主人与对象。界面统一叫「提醒」，「闹钟」只留在说明原因的句子里，术语表补一行。12-05 统筹合审补：智能体可以撤销人跑过的步骤（这个动作对本人、助理与 MCP 都开放，谁调都走主人自己的撤销命令、用调用方自己的可达范围现查现核）；同一步的撤销只发一次（先在这一步记下「已发出」再调主人，同时两处点只调一次、共用结果；发出后没确认结果的——包括主人报了错，因为错误码证明不了主人什么都没做——页面请本人先到原处看一眼，再点「再撤一次」才重发）；撤销不挪动运行进度，正在跑的下一步照常写回结果；只有撤销命令此刻可用、且不是撤不回的效应，才给这一步记撤销。
- **安装号去签名那刀再定几处（P 线合审）**：重装同一份不作废已完成的本人决定，只作废还没决定的；已决记录按插件的 UUID 找，内容摘要只记作出处；身份窗口里由 P 线先把授权主体改成只认 UUID，不加窗口专用的过渡查询。跨设备上同一插件内容不同怎么办，X 线已核可行，待 S 线确认后弹窗问用户。
- **用不上的一轮完整测试已停**：场景不匹配那个 PR 评审出必须改，旧头上的整轮结果用不上，停掉省名额，已告知用户。

**统筹 2026-12-04 按原则定的口径（十九）（非用户原话，已告知用户，可改）**

- **插件写自己的文件夹允许中途等待（X 线，新安装格式那一步）——一处由拒变放，依据是已定的设计**：main 上要求写文件的回调一口气写完，中途等别的事会被拒；新格式下所有插件跑在同一个扩展进程里，回调必然跨进程、必然要等，改成允许等待、每写一笔都重新核对授权与是否已取消。依据：决定 70「唯一的扩展进程」与清单要点「插件自有文件用流式句柄」，不另问用户，已如实告知。条件：取消、撤权、停用后那一笔被拒各有断言；回调结束后留在手里的写入句柄一律失效；插件把句柄留到动作结束之后再用必须被拒，不拒就补产品代码；PR 正文单列这一项。完整测试里那一片卡死的原因是用例还按旧规矩写、互相死等，不是产品死锁。
- **公共草稿工具（B1 线）评审后的裁定**：评审两条必须改（图片草稿写失败后失败的那张仍留在页面；示范表单里草稿读不出会连带正文读不出、清草稿失败会让提交后不刷新）。因为这个工具要给约 55 个表单和外部作者长期用，另把九项建议升为必须改：只留一种传法、公开面收到作者真要用的、不缓存译文也不拿译文做判断、取回的内容形状不对就当没有、「画出来的样子」给出自洽的定义、读失败不弹宿主的英文报错也不拦离开、提交后清的是这条记录的草稿、补直接用例、文档同步。两个视图写同一份草稿时后写的会盖掉先写的而被盖的那边仍标「已存」——在本 PR 修：写入前核对没被别处改过，核对通过才标「已存」。「离开前存字」事件不在工具里再订一遍（每次编辑即写，外壳已等在途写入），原定的跟进 PR 取消。
- **离开页面前存字的两处后续（U 线，一个小 PR）**：插件先读后写时，紧跟的那次写会被直接拒，字既没存上也没被问到——改成等这类写入落定再放行（原来一通知存字就关闭写入，改成等插件回话后才关，是一处由拒变放，依据第 93、102 条，安全评审看切账号时会不会有字在撤权后才落地）；离开前复核本页写过的草稿有没有被别的视图盖掉，盖掉了就按没存下问。
- **点了确定后停在「正在切换账号」（U 线，另一个小 PR）**：清旧账号缓存时不再无限期等卡住的写入，改成立刻清、写入落定后再清一次，等待不超过已有的那一处截止。「新页面顺手清掉别的账号留下的缓存」不做：两个账号的页面可以同时开着，会误删另一个窗口里还在用的账号的内容。
- **注意事项条目归主人（S 线）合审后的裁定**：同一条待办删后用同一个编号重建，旧的「已忽略」会盖住新的——必须改，做法定为创建时生成一个随机的创建号、处置记下看到的创建号、只做相等比较，不靠时间。同步绑定改由平台给、按引用取待办，都在本 PR 做。内容大小上限与按字段名里的字眼丢整行，本 PR 不动，登记后续，收成只核身份与声明（决定 70「不静默丢插件数据」）。
- **其余排期**：Coding 搬进自己的库留 B1 线做；换包提交之后、标记之前进程退出会让概览停在旧内容，S 线在「库路径按 UUID」那刀里单独一个提交修。
- **又停了一轮用不上的完整测试**：公共草稿工具旧头上的那一轮（头要变且改到核心）。另记一处统筹的失误：在同一分支上再起定向测试，会把该分支正在跑的整轮挤掉，已补跑被挤掉的几片，没有结果丢失。

**统筹 2026-12-04 按原则定的口径（二十）（非用户原话，已告知用户，可改）**

- **判断规则保存即生效（A 线）复看后的裁定**：从全局规则页编辑时，同样要守住项目里正在使用的规则。按 §5.9 Q8，把正在使用的规则改成没写完时拒绝本次保存，上一份继续生效。规则和使用它的场景配不配，按打开规则页的那个范围查（从项目打开查项目，全局页只查全局），漏过去的由使用方按原因码如实显示「这条规则现在配不上」，不做跨范围的全量查。许可说明定稿为「新建、修改、试跑判断规则，包括你在别处建的；改动保存后立即生效；不想让它改，可以停用这个插件」——插件能改不能删（删除与样例不对插件开放）。规则被删后的提示接 C 线的原因码，不再比较文字。
- **两台设备上的同一个插件（X 线，安装号去签名那一刀）第三版定稿**：落实用户第 105、106 条。同步只按「插件身份 + 数据集合」区分，发布者、签名、格式版本号三项删掉。安装时那一问只在「这台设备第一次见到这个身份、而另一台设备上记的内容和这份不同」时出现；另一台的记录晚到不打断已经在用的插件；随应用自带的插件只认本机这一份，不因另一台的记录而问。同步绑定的核对保留「这次启用还有效」与修订号两条，和启用时用同一份判定，不各写一遍。
- **旧设备不认识新字段时不再弄丢数据（S 线，一个小 PR，本批必须，波 3 出口前合入）**：现状是新设备给一条记录加了字段后，旧设备回传时缺这个字段，新设备把它判成无效、进冲突列表，旧设备每改一次就多一条冲突，选「用对方那份」也应用不上——第 105 条「照常同步」实际做不到，所以不记后续、本批修。做法三步：不认识的字段原样存着、回传时带回去；回传缺了的已声明字段保留本机的值；给插件作者一条「新加的字段必须可空或带默认值」的指引和现成写法。其中第二步是一处由拒变放（原来缺字段一律判无效），只对可空或带默认值的字段放开，必填且无默认值的仍判无效；依据第 105 条，PR 正文单列，安全档评审。
- **清旧账号缓存不再无限期等（U 线）改定**——更正口径（十九）里「立刻清、写入落定后再清一次」的写法：保留现有的等待，但和顶层已有的 10 秒截止赛跑，现有两条「等写入落定后才清」的断言原样保留、不为新做法改断言；撤销之后、开始删除之前先同步记一笔「这个账号的缓存已作废」，新开的页面只清记下的这些，卡住的写入晚到也读不到。浏览器异常退出后磁盘上的残留靠浏览器自己回收，这一点没证实，开工时在桌面端实测一次。
- **公共草稿工具（B1 线）收尾**：三次评审后无必须改。中间一轮完整测试红了三条，评审按推演判过「改法等价」，实跑才发现是用例里的假宿主少了「核对后写入」这个必备成员——以实跑为准，补假宿主、断言不动。已知并接受的一处空档：离开页面那一刻刚好和别的视图撞上时，被盖的那边仍算已存，归 U 线「离开页面前存字」的小 PR 补。三条小建议（一处注释、缺词条时的保护、三类用例）放 B1 的下一个 PR。

**统筹 2026-12-04 按原则定的口径（二十一）（非用户原话，已告知用户，可改）**

- **判断规则保存即生效（A 线，#2600）收尾**：规则被删以后，用到它的地方由规则的主人回答「这个键是不是已经删了」——只回答有没有这个键，不看问的人能看见什么；主人抛错、答得慢或答的不是「是」，一律当没删。这一位信息场景的提供方拿得到，已写进合同注释，接受。没填完时底栏写「未保存 · 还没填完」并写明缺哪一项，生效的仍是上次保存的内容；试跑总是先保存，保存被拒就不试跑。用到已删规则的那条用途写「这个判断规则已删除，这条用途暂不运行」；「重新选规则」的入口与更醒目的样式登记为后续（Feed 的主人）。插件有没有「管理判断规则」这项许可，读运行中的授权，不另读库。三次评审后无必须改；试跑与样例增删从项目页打开时仍走全局入口、用途面板在别处停用后不随保存刷新、许可检查「不读库」缺直接断言，三条记为 A 线后续。
- **注意事项条目归主人（S 线，#2604）的条目键**：两个插件各有一条同号的条目时要并存（第 94 条），键定为「主人插件的身份 + 条目号」拼成一个。条件：拼和拆各只有一份函数；前半不是合法的插件身份就拒；键只用来找条目，不当作身份凭据，并配拒绝用例；同号并存有用例；键不显示给人。
- **旧设备不认识新字段时不弄丢数据（S 线）补三个条件**：只在内容不同时才补发，并查清设备标识会不会重复、给补发加上限；每一处由拒变放逐条列出，各配一条「必填又没有默认值的字段缺了仍判冲突」的断言；恶意字段名与超限各有用例。
- **不带项目的宿主也接同一套权限服务（P 线）不算由拒变放**：main 上这类宿主本来就按同样的规矩放行同分区插件互调，属保持行为。带安全编号的用例随「插件之间互相调用改走统一权限服务」改写，依据是第二章与已认可的方案，PR 正文逐行列出；替掉测试专用开关的那个宿主选项在正文单列并配拒绝用例；「目前没有生产入口写明确拒绝或允许」如实写进正文。
- **外装集成包带账号的拉取（C 线，#2610）评审后的裁定**：评审发现账号的连接号与凭据引用会随绑定交到外装包手里，而登记表与说明写的是「看不到」——按严的改：给外装包的绑定去掉这两项，只告诉它有没有绑账号，并补用例；随应用自带的那条旧路照旧，登记为过渡层，等来源插件那一刀删。「不写具体槽位也能声明用账号」只对来源类集成放开，不对所有插件。三处由拒变放：只读地向声明过的公网来源发请求、来源跟着安装记录走，依据是已认可的方案（用户 11-29「去签名后只在安装时确认一次」）；不写槽位也能声明，判为恢复换成唯一扩展进程之前的行为。另要求：真起扩展进程的用例、发送函数自己也拦非只读请求、两条空转的用例改实。
- **离开页面前存字的后续（U 线，#2609）**：插件回话之后才发来的写会被拒，这类写只记下是哪一条，下一次离开时问一次，问过就忘；同一条后来写成功也忘。截止之后没回话的框仍收写，边界是父页那道闸，已写进安全登记表。
- **删对象工作终端层（X 线，#2517）评审后的裁定**：对象上下文只给事实，搬进来的「推进这个 Goal……」一类命令口吻删掉；「当前聚焦对象」那条链只删了一半、剩下的读不到任何东西，整条删，不留给后面的批次；全局插件从某个项目移除后，它在这个项目开的终端面板没人收尾——是删专属终端的前置条件，在本 PR 补并配带安全编号的用例；删多了的两组用例带回。
- **定时任务的时间提示（B2 线，#2606）**：写明按这台电脑的本地时间、应用关着时不会到点运行。
- **完整测试的两条做法**：一轮里没跑到的那一片不算验证过（公共草稿工具有一条用例两轮都没跑到，第三轮才红，原因是用例自己的写法）；合 main 只在文档上冲突的头，用「旧头整轮绿 + 合并增量逐处看 + 新头定向」可收。又停了两轮结果已确定用不上的旧头整轮。

**用户 2026-12-04 对做法的要求（原话）**：「为了加速，后续能不能减少提交PR和反复校验，先推进具体开发工作，减少信息交换，减少来回review，推进开发之后统一批次和review」。统筹的落实（细则是统筹的读法，非用户原话，可改）：各线剩余的刀叠在同一条分支上连续开发，一段完整工作做完才开一个 PR；评审与完整测试按批做一次，安全、合同、方向一并看，不逐刀评、不逐个头复看；各线只在一批做完、要用户拍板、被别的线卡住时找统筹，其余写笔记。不因此放松的：合入前仍有一次安全档评审与最终头的完整测试，由拒变放与带安全编号的用例改动照样在正文单列，要先问用户的事项不变。

**统筹 2026-12-04 按原则定的口径（二十二）（统筹口径，非用户原话，已告知用户，可改）**

- **插件之间互相调用改走统一权限服务（P 线，#2613）两轮评审后的裁定**：这一刀放开的是「同一空间里已启用的插件互相调用读和本机写」，下面几类不随它放开，维持「持有声明并获授的许可才能调」，各配拒绝用例——用本人已登录账号的（连接器记录、连接器带来的工具、走本人账号或密钥的联网搜索；依据用户第 70 条）；启动本机程序的（配置并启动外部工具服务；依据用户 12-03「声明加授权」）；改本人连接设置的；改图片服务地址的（统筹早先曾按「已存密钥不会跟到新地址」定为放开，第 108 条定下「AI 和插件不能改地址」后撤回，且评审指出改地址后连接卡会请本人往新地址重输密钥）；Feed 的来源管理（改已绑来源的范围、设成定时拉取，等于借 Feed 用本人已绑的账号）；个人助理的提醒规则与定时整组（本人层面、不分项目，项目里的插件够到它等于跨进个人空间）。不要求任何许可的全局动作不能因为「要求的许可一项都没有」就算过了门：逐个列出它对插件返回什么，只限调用方自己项目或纯说明性内容的在 PR 正文补列，其余维持拒绝。
- **同一刀里如实列出的放开（~~有依据~~ 2026-12-08 [决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87) `A2` 已正式回退 `U-01`）**：~~同一空间里没声明读 Feed 的插件现在能读 Feed 的条目，其中含从本人已绑账号拉回来的标题、摘要与正文~~ **【已回退 · `A2`】同分区插件读取经本人已连接外部私有账号拉回的 Feed 条目，必须显式声明 Feed 读取许可，不得凭 `scope_default` 静默放行**；模型类计费动作在动作这一层放开——依据矩阵「插件调平台服务」一行，但平台服务自己的门下一步才收，这一步合入后没声明的插件实际还调不动。本人没有入口对单个插件的单个动作写拒绝（第 107 条）。删掉「这个插件只能调这些动作」的名单与公开合同里的「插件本身调用」选项，由内核自己认调用方，生成的首页排除在外。
- **平台服务改问统一权限服务（P 线下一步）的方案**：认可——许可名沿用原名，效果由宿主一处登记，运行程序、对外发送、破坏性写只认已存的长期允许（声明加安装同意）。模型、Agent、生图和原始材料四类计费服务按 §5.9 Q1 以 Manifest 声明为准，免额外安装同意；「查这台电脑装了哪些工具」不放开，它读的是电脑本身、不在任何空间里；「以人的身份代调」不并入，另议；借别的插件的绑定去用本人账号的终态在这一步一起定。
- **改服务地址时密钥跟着走（A 线，#2615）评审后的裁定**：见第 108 条的读法——在设置页另选一条别处用过的旧连接属于换账号，仍拒，配拒绝用例。删项目时清子会话、判断规则四项跟进、已发布规则的键改名都通过。
- **清旧账号缓存、页内确认框、个人空间外观（U 线，#2617）**：确认框的标题、正文与按钮文案统筹审过；存储写满时先拦住后续读写再记「待清」，记不上不挡离开，残余写进安全登记表；个人空间里读不出的外观选择与同步日志由下一次选择替换，属于别的空间或版本对不上的日志当作没有（由拒变放：以前卡住同步；空间一经绑定不变，这种日志只可能来自损坏）；按 §5.9 Q5，调用方多传的已删字段按未知字段忽略，照常处理其余输入，开发时提醒。
- **插件库路径按身份号与同步层未知字段（S 线，#2614）、注意事项条目归主人（S 线，#2604）评审后的裁定**：主人的文件夹不能经「先装一个不带存储的包、再升级」换到另一个发布者手里，换版本时加同样的核对，卸载只删自己声明的文件；发布者绑定的终态留给 X 线「安装号去签名」那一刀。冒填别的主人的写入恢复为拒绝且零写入；条目按第 116 条默认显示。主人暂未运行时照常列出，本人明确拒绝、停用或卸载后隐藏。「清除全部数据」直接删目录、同步控制库多两张表不升版，接受。
- **其他**：B2 的插件报错三语由平台补能力，不各插件自带；B1 的事件按分区投递；A 线判断规则页三处读写改走项目入口。

**统筹 2026-12-04 夜至 12-05 按原则定的口径（二十三）（非用户原话，已告知用户，可改）**

- **插件之间互相调用改走统一权限服务（P 线，#2613）收口后的两条**：「让某个来源提前拉一次」这个动作仍对同一空间里的插件开放，在 PR 正文按有依据的放开单列——依据第二章互调矩阵「同分区插件互调本机写默认放行」；它只能让本人已经设成定时、而且已经到点的来源提前被拉，拉不动没到点的，也改不了来源本身。终态在下一步与来源管理一起定。这一刀里维持的四处「拒」，是各动作的主人用「插件本身不能调」这个旧开关做的过渡，而本规范点名要清这道门：下一步必须换成按真实作用域与效果得出的拒绝，这个开关不能留到本批出口。
- **改服务地址时密钥跟着走（A 线，#2615）补一句读法**：评审推演的两步路——本人先把配置改回某条旧连接原来的站点并选它，再改地址——每一步都是本人在设置页亲手做的，不算绕过第 108 条。
- **外部工具服务与本机程序（N 线，#2619）评审后的裁定**：命令行连接器找程序的路径扩到统一的本机程序查找路径、本机外部工具服务的流不限时长，接受；单条消息必须有字节上限（已加 16 MiB，防的是内存被撑爆）；已存配置里给外部工具声明过主目录一类环境变量的，会启动失败（由放变拒，属 `C-06`，零兼容、不迁移）；跑在扩展进程里的外装插件目前收不到中止信号，登记为后续交 X 线（`BL-extension-host-abort-signal`）。
- **安装单上「谁做的」怎么写（X 线信任文案）**：来源只分三种、由平台判定——「你在这台电脑上做的」「Molis Work 自带」「从安装包装的」；包里自报的作者名写成「包里写的作者：X」，放次要位置、不做成徽章，重名或带「Molis」字样也不升级显示；自定义权限下面的用途标明是插件自己的话。文案现在改，底下记发布者的字段随「安装号去签名」那一刀删；白话权限名表放在工作台一处，安装预览与已装详情共用。
- **插件库路径按身份号（S 线，#2614）接手后的两处**：外观设置的同步状态号由外观的主人给（U 线 #2617 已提供），宿主里不留第二份自己拼路径的读法；#2617 合入前的过渡写法只读文件身份、路径固定在 Home 下、不来自输入，接受。卸载时已经拿不到这次安装自己的声明时，只有同一身份号下没有别的发布者还装着或留着数据，才删主人的文件夹——往严的一侧，接受；条件是配一条「另一发布者在场时不删」的用例，并写明「安装号去签名」之后这条兜底还要不要。两处都在最终头上再过一次安全评审。
- **换机器接手（12-05）**：上一任统筹与各线会话所在的机器额度用完，各线停在安全点、代码全部推到远端，交接材料放在一条不合并的草稿分支上（关闭前先问用户）。S 线原会话中途停住，由接手写手继续 #2614，这条分支只有一个写手。新机器上按各线交接重开 S、P、X、U 四条写手会话与方向审阅会话，一切以远端仓库为准；做法照用户 12-04 的要求不变——各线一段做完才报，评审与完整测试按批一次。

**统筹 2026-12-05 按原则定的口径（二十四）（非用户原话，已告知用户，可改）**

- **安装时同意过的本机能力，只由一步通用的登记落成长期授权（X 线 #2627 先合，P 线 #2628 后合）**：安装单上本人同意过的本机文件、终端、本机工具等，由安装（自带插件是启用）那一步按清单一次记进统一权限服务；清单就是宿主服务表里「跑程序、往外发」这两类许可，不按能力各写一份。平台服务判断「这个插件有没有这项许可」只查权限服务里已存的长期授权，不留第二种「安装时给的」读法。
- **平台服务按宿主服务表定效果（P 线 #2628）**：
  - 借本人账号的事按最初发起调用的插件核：一个动作只要会跑程序、往外发或用本人账号，发起调用的插件自己要持有那项许可，提供方持有的不外借。没声明拉取的插件因此调不了 Feed 的来源设置，也不能让来源提前被拉——口径（二十三）里单列的那条放开在这一刀关回去。
  - 普通只读与本机写服务对同空间已启用的插件按统一权限服务判定。模型、Agent、生图、原始材料四类计费服务须在 Manifest 声明，写明即可使用（§5.9 Q1）。
  - 读写个人空间东西的动作由动作的主人标明「属于个人空间」，平台按个人空间去问权限服务，跨空间的拒绝由此得出，不再靠「插件本身不能调」的旧开关。个人空间自己启用的插件按同空间默认放行（由拒变放，依据第二章互调矩阵同空间一行，PR 正文单列）。被勾选项目里的插件对个人助理的规则与定时、判断规则清单、插件草稿**仍然拒**：矩阵里个人空间给出去的只点名技能、角色、记忆与已连服务；要不要放开留给用户定，没定之前不放。
  - 生图服务配置（**2026-12-08 [决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87) `A2` 已正式回退 `U-03`**）：~~只有地址变了才拒非本人的调用（第 108 条只管「改地址」）；插件以自己的身份新建一条配置属同空间本机写、默认放行~~ **【已回退 · `A2`】禁止非人类插件创建新的外部付费生图服务配置，完整恢复用户原话 #108 的边界**；插件、AI 助手、外部工具服务、工作流改地址或新建付费生图配置各配拒绝且零写入的用例。
  - #2613 给不带项目的宿主加的过渡门删掉：这类动作按效果问权限服务，用本人账号或密钥的点名「用已连账号」这项许可，配拒绝用例。
  - 项目里「在跑的插件」只留一份登记；B1 线按分区投递事件用的那份并进来，谁后合谁合并。
- **「插件本身不能调」这个旧开关的清法**：main 上原有 21 处。5 处删掉不改变结果的、成果读取与证据核对两处由 #2628 收；个人空间资产那几组（角色、蓝图草稿、技能草稿、记忆、个人页草稿）由 P 线紧跟的一刀按「属于个人空间」改写；Schedule 三处归 B2 线、Goals 两处归 B 线；字段本身由最后一个 PR 删。
- **拒绝句的文案键只有一个判据（C 线 #2624 先合，B2 线 #2625 后合）**：「插件能点名哪些文案键」只留合同里的一个判据函数，插件的动作门、场景门和宿主处理路由返回内容的出口都调它，不各判一遍。
- **注意事项条目归主人（S 线 #2604）**：读不出主人的条目不许静默丢掉；谁是主人看 Manifest 里的声明，再问权限服务，不另建名单。
- **正文草稿（B2 线 #2626）**：带输入防抖的编辑器要在页面要求存草稿时把最后一笔补上，做成 SDK 里一个通用的小工具，不各插件自己写；混在里面的 Schedule 改动拆出去。
- **各线的做法**：一个会话不能改别的工作树里的文件（本机有检查拦着，不绕）；同一条线接着做下一段时，在自己的工作树里切到下一条分支。写手会话受这台机器内存限制先只开四条；目标明确的执行与编码任务按用户 12-05 的话交给本机的 Codex CLI，做完由统筹核对提交后再推。
- **对着代码重新清点的进度（12-05）**：按 main 上的代码数，全批约完成四成半，比统筹当天早先报给用户的「约六成」低，已向用户更正。两条当作已过的波 3 出口其实没过：22 类场景的统一 Manifest 协议在 main 上只有刷新的类型定义，Manifest 块、宿主与 SDK 接口都还没有；自带插件仍在宿主进程里跑，「所有插件同一个扩展进程」只对外装包成立。两件都按没完成记，前者先由 C 线出合同设计稿，后者归 X 线波 4。

**用户 2026-12-06 裁定与统筹口径（二十五）（1～20 条为用户原话／明示批准；末条为统筹守底线口径，已告知用户，可改）**

1. **Schedule 归档**：「定时任务不提供归档能力，要么删除，不可恢复」。删除 Schedule 归档与恢复（含归档后保留读权的改动、相关测试与三语词条），只留删除。
2. **AI 记忆上限与 Prologue 换包（`cd6db35d22`）**：「现在换包放开」。上游 `molis-prologue` PR `#240`（`cd6db35d22`）按决定 70 移除 SDK 写死的 16 条草稿 / 1000 字 / 引用 200 字上限，改为调用方可选配置（`policy.formation`、`policy.limits`，默认不限），只保留 L5 物理/DoS 底线；经用户确认上游具名提交后在 Molis Work 完成 `vendor/prologue-sdk/` 换包（`prologue-sdk-0.1.0-rc.4.tgz`，零 vendor 补丁）。
3. **错过的定时任务**：「不补」。关机或休眠期间错过的运行一律不补跑，删除平台 7 天补跑窗口 `RUN_MISSED_KEPT_MS` 及相关逻辑与测试。
4. **已删功能的 `S-` 用例**（`S-84 kept_data`、`S-147 badUpgrade`、`B47-K1/K2 discard`、`RAC-25 preflight`、`S-75` 停用替换、`S-18 preflight`）：删掉并写明依据，每条在 PR 正文单列。
5. **自带 Agent 空间默认权限**：自带 Agent 按空间默认读与一般修改、发送和删除仍要允许。
6. **系统免权可撤回动作**：免权限、可撤回的系统动作不能按外部工具单独关闭。
7. **关闭单项动作**：关掉一项动作只拒这一项，不连带收回其他授权。
8. **动作开关不再预查可用性**：打开动作开关时不再先查可用性（删除 `RAC-1331`），调用时仍检查。
9. **`B-10` 记录跳转**：去掉「页面开着才算」核对与「没显示出来」提示。
10. **`B-09` 外观通知**：改跟本机登录，经外壳统一 `/api/events` 的 `platform` 无内容帧（`topic: "appearance"`）送达；外观读取与写入仍守原文档证明与 Cookie 绑定（`S-web-sessions`）。
11. **`B-12` kit 列表不做缓存**：按需从提供方现集（`discoverMatching`），不加缓存（守 `C-09`）。
12. **依赖插件失败不阻断下游**：依赖插件起不来时不挡下游。
13. **新装插件首页块**：「排到最后并显示」（按已批方案），用户可在「调整」里隐藏。
14. **`BLIND-25` 项目讨论底座统一**：工作台项目讨论并入同一聊天底座，移除工作台对 `packages/im-ui` 的独立依赖。
15. **2026-12-06 其他用户裁定（§7）**：队列不跑 macOS；CI 构建产物补充 `dist-board`；认 Rust 测试删除凑数用例；创作台跨空间保持现状；目录保留默认工作目录、绑定照旧自动加、新目录默认可读写；判断规则不填原因；支持 `⌘W` / `⌘1～9` / `⌘,`；长期说明 AI 只能提议；Feed 用默认搜索源；首页保留自定义网页、每人一份、直接生效、撤一步、先不分享、不限数量；外部 MCP 每空间一个开关。
16. **`113-2` 全量分片数（第 5 项）**：**维持 `full-suite.yml` 30 分片**（暂不降为 12–15，避免拉长墙钟至 34–41m；待 Chrome 复用与组件板合并显著降总时长后再评估下调）。
17. **`113-2` 视觉与组件板 E2E（第 6 项）**：**保留全部真实宿主与真实工作台行为 E2E（含外观设置、窄屏与布局行为），以及 9 条夜间 `VISUAL_AUDIT_TESTS`；将纯 `/__ui/catalog` 标本 E2E 收拢为 2 条高速共享 Chrome 冒烟 E2E（`tests/board-catalog-smoke.e2e.test.ts` ＋ `tests/board-locale-switch.e2e.test.ts` 保留 `S-ui-text-markup`）**。
18. **`BLIND-28` 单消费者包收拢（`67 → 65`）**：已将确认为仅 `apps/local-host` 单消费者的两个包 `horizontal/person-settings` 与 `horizontal/automation-recommender` 并入 `apps/local-host/src/{person-settings,automation-recommender}/`（保持 `S-person-settings-private`、`S-automation-recommendations` 与 `[app-direct-database]` 边界 100% 不变）；其余 3 个原候选包经源码核查确认为多消费者（`horizontal/kit` 被 `apps/local-host` 与 `apps/workbench/src/browser/kit/*` 跨端引用；`modules/context-ledger` 被 `apps/local-host`、`apps/sync-worker`、`horizontal/{placement,surfaces}`、`modules/{artifacts,private-work-context}`、`plugins/native/{feed,goals}` 多处引用；`modules/attention-resumption` 被 `apps/local-host`、`apps/sync-worker`、`horizontal/surfaces`、`packages/plugin-sdk`、`plugins/native/{feed,goals,inbox}` 多处引用），维持独立包。
19. **`SLIM-20` 平台插件名门禁精准化（用户 2026-12-06 批准 #18）**：保留 `scripts/gates/platform-plugin-names.mjs` 作为 pass/fail 硬门禁，继续严格拦截全部插件（含通用词插件）的 `plugin_uuid`、包名 `@molis-ai/molis-work-{plugin,integration}-*`、反向域名 `io.molis.work.*`、前缀复合 ID（`<id>[.:_]<x>`）、历史硬编码令牌及非通用插件短名；经 TS AST 剥离注释并豁免 12 个与 HTML/CSS/VCS/PDF/UI 通用词碰撞的裸短名（`form`/`git`/`diff`/`issues`/`pages`/`schedule`/`todo`/`inbox`/`risk`/`workflows`/`images`/`ppt`）的裸串/通用样式与文件名误报，同时重构真实耦合点（`symbol-tools.ts` 动态推导 `FIND_SYMBOL_TOOL`、`code-basics.ts`、`reminders_not_attached`、看板样本与完整 i18n 键），清单从 130 文件／238 处收敛至 11 文件／18 处（仅留显式记录的协议常量与 B2 共享 Coding/Diff 契约）。
20. **`113-5 ②` Linux CI `ExtensionHost` 隔离（用户 2026-12-06 批准 #19）**：`apps/local-host/src/extension-host/launch.ts` 在 `darwin` 保持 macOS `sandbox-exec`（Seatbelt）＋ Node `--permission` ＋ `--no-addons` ＋ 空环境双重隔离不变；为使 20 个内置插件统一进入单一 `ExtensionHost` 后 30 分片 Linux CI 正常运行，允许 `linux` 使用 Node `--permission` ＋ `--no-addons` ＋ 空环境启动 `ExtensionHost`，其余未支持平台（如 `win32`）继续 fail-closed 抛 `extension_host.unsupported_platform`。
21. **统筹 2026-12-06 守底线口径（非用户原话，可改）**：`direct_person_entry` 保留；`workAccess` 只认宿主入口；密钥随本人改地址走；单机 CAS 不阻断保存；付费 AI 结果只有取消/撤权/停用/解绑才丢；`home-restore-guard` 保留；`sqlite-baseline` 三道拒绝保留；`supersedes` 装时同意、只读、求交。

**用户 2026-12-07 终审收敛裁定与统筹口径（二十六）（用户原话「都改，不留遗憾」触发全量四报告审校收口，PR `#2750`–`#2762` 及 Wave D 收尾）**

1. **四报告全量收口（用户 2026-12-07 原话「都改，不留遗憾」）**：针对 PR `#2703` 合入前的四份独立审计报告（`perm.md`、`plugins.md`、`decouple.md`、`tests-blind.md`）中全部剩余 `PARTIAL` / `Leftover` 项一次性全部改清，不留历史兼容尾巴，同时严守 `C-01..C-12` 与 `L5-01..L5-16` 安全底线零放松。
2. **权限唯一主链终局（`perm.md` · PR `#2752`）**：连根删除 `plugin-directory-store.ts`（`plugin_directory_grants`、`dev+ino`）、`review-permission-rules.ts`、`prologue-work-delegation.ts`、OAuth `commit_held`、`forgetInstallationDirectoryGrants`、Schedule `needs_confirmation`/`installationGeneration` 与 `lastInjectAt`；将 `browser/sites.json` 与 `computer/settings.json` 迁入 `UnifiedPermissionService`（`home/home.db` `permission_grants`，盘上残留旧文件一律忽略以守 `C-09`）；侧栏浏览器与桌面操控主按钮默认授长期允许。
3. **插件存储、集成包、连接器与安装栈彻底大一统（`plugins.md` · PR `#2753`/`#2754`/`#2756`/`#2757`/`#2758`/`#2761`）**：官方集成 `plugins/official-integrations/catalog` 迁为运行期 ExtensionHost 集成包，删除 `INTEGRATION_DRIVERS`、`PLATFORM_CONNECTION_SERVICES`、`CONNECTOR_REQUEST_SERVICES`、`default_enabled`、`catalog_order`、`demo_seed`/`regenerable_demo`、`pluginWorkbenchClientBootstrap` 与 `isInstalledPackage` 分叉，收口 `installed-plugin-http.ts`/`home-plugin-http.ts` 至 `project-plugin-http.ts`；连根删除 `databases.home`、`installed-plugin-libraries.ts`、`pinned_rows` `DELETE`/`EXTRA` 切模式、`packages/system-skills/`、Skill 版本链（`newer_version`/`skill_version`）、`plugin-runtime` `rollback`/`rollbackCode`、`supervisor-releases.ts`、`release-artifacts.ts`、`rollback-journal.ts`、`nativePluginReleaseArtifact`、`S-installed-database-upgrade.md` 与 5 份升级期旧测；封闭 4 个 Home 块（`HOME_BLOCKS = ["home", "observation", "search", "sync"]`），收拢 68 个顶层 `connector*.ts` 为 `apps/local-host/src/connectors/` 8 个 DAG 模块（+ `index.ts`）与统一出站 MCP `outbound-mcp.ts`（`home/home.db` `outbound_mcp_state`）。
4. **动作 `@1` 后缀与动作版本号清零（`SLIM-08` · PR `#2762`）**：全仓合同、内核、SDK、Plugin Runtime、MCP 与全部插件移除动作 `@1` 后缀与动作 `version` 字段（保留 npm `@molis-ai/...`、`/api/v1`、`host.*@1`/`molis.*@1` 宿主事件/检查器标识、皮肤标识与存储 schema 版本）。
5. **平台零硬编码、零越权业务限额与终检补盲（`decouple.md` & `tests-blind.md` · PR `#2750`/`#2751`/`#2753`）**：删除 `RECORD_ROWS`（改 Manifest `ui.search_row`/`record_row`）、`PLUGIN_ROUTE_STREAM_LIMITS`、`home-actions` `.slice(0, 8000)`、`HANDOVER_OBJECTS`、`ui.file_unknown_field`、`skill-catalog` `settings_conflict`、`assistant-composer-materials` 当前固定拒存及 `coding-companions.ts`/`data-coding-line`/`settings-connectors` `image-api`；`UI_FILE_LIMITS` 收窄为 `{ depth: 12 }` L5 栈深护栏；`tooling/gates/platform-plugin-names.json` 压降至 8 文件 / 11 处（纯协议常量）；`BLIND-27` 将组件板拆为开发专用包 `tooling/design-board`（`devDependencies`，工作区终态 **66 包** = 65 运行/插件/核心包 + 1 开发专用包），关闭全部剩余 `BLIND-07/15/20/22/25/27/28`。
6. **`SLIM-15` E2E 瘦身与 14 分片 CI（取代口径（二十五）第 16 条暂缓 · PR `#2755`/`#2760`；2026-12-08 [决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87) `A4-1` 正式追认）**：提取快速单测并删除 364 条冗余 E2E 与 18 份孤儿夹具，现行精准保留 **62 条核心 E2E**（45 条黄金 E2E + 7 条 Bucket 2A 安全 E2E + 1 条共享 Chrome `browser-context-isolation.e2e.test.ts` + 9 条夜间视觉 E2E），`tests/ci-product-subset.txt` 换入 5 条黄金冒烟，`.github/workflows/full-suite.yml` 下调至 **14 分片**；全仓核心文档、包清单与三套英文 Skill 在 Wave D2 及 `113.1` 同步收口对齐终态。

**用户 2026-12-08 第 `113.1` 批审校整改终审裁定（口径二十七 · [决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87) `A1`–`A5`）**

1. **`A1`（整改边界）**：第 `113.1` 批在 `batch/113.1-fixes` 关闭 Wave 0–3 全部审计问题（含恢复 `114` 槽位 #5 的 7 个 `as-*` `@keyframes`、清零 25 处客户端 `100_000_000` 硬顶、拆清 `assistant-authority.ts` 与 `prologue-taskboard.ts`、拆除 `modules/acceptance` 三档证据层级）；Wave 4 留归 `110`/`111`/`114`/`127`。
2. **`A2`（安全回退）**：正式回退 `U-01`（同分区插件读取本人外部私有账号 Feed 必须显式声明 Feed 读许可，非 `scope_default`）与 `U-03`（禁止非人类插件创建新付费生图服务配置，恢复 #108）。
3. **`A3`（`S01..S22` 定案）**：实现 3 个新增 Manifest 块（`file_handlers`、`ui.icon` 含按 `C-05` 清洗的包内 SVG、`ui.views[].toolbar_actions`），确认其余 7 项（`capture`［除桌面拖放转盘］、`context_providers`、`scheduling`、`settings`、`acceptance`、`home.widgets`、`ui.assets`）由既有平权角色、`services.due`、`ui.views` 与 `settings_entries` 覆盖；合并并删除 `s22-manifest-protocol-design.md`。
4. **`A4-1` / `A4-2`（CI / 护栏 / `L5`）**：正式追认 **14 分片 CI + 62 条核心 E2E** 与 **8 项 `pnpm health:check` 真护栏**（**2026-12-08 已由[口径二十八](#ruling-28)第 13 条修订**：`110`/`111`/`56`/`91B-4` 计划的门禁恢复）；删除观测 `20,000` 条/天硬上限，`L5-15` 仅保留 64 MiB 磁盘限额与 90 天滚动清理（全仓 `L5` = **16 项 `L5-01..L5-16`**）；解除 `#125 Q4` 暂缓，Linux 安全分片强制 Chrome 硬前置检查 + `--fail-on-all-skipped`。
5. **`A5-1` / `A5-2`（外部包 / 去计数顶 / 布局与 `AGENTS.md`）**：按 `#74` 对个人空间开放外部代码包（含跨全部项目安装警示）；移除 `SKILL_LIMITS`（128 技能 / 20 领域 / 50 引用等）业务计数硬顶，仅留显式 `[L5]` 技术/DoS 护栏；完成 `personal-space/` → `projects/personal/` 物理目录改名；双仓 `AGENTS.md` 均精简至 `≤ 14.5 KB`。

<a id="ruling-28"></a>
**用户 2026-12-08 第 `113` 批收尾独立审查逐条裁定（口径二十八 · [决定 88](../post-anticorruption-roadmap/reference/decisions.md#decision-88)；全部为用户弹窗选择或原话）**

审查基线 `origin/main` `d9774e6295`，报告在仓外 `molis-audit-reports/113-sysaudit-1208/REPORT.md` §2.9–§2.10。整改由第 `113.3` 批承接。

1. **撤销新建只认创建凭据（D1）**：Pages、Jelly、Issues 的「撤销新建」只能删「这一次调用刚建、之后没改过」的那一条：新建时发一次性凭据，撤销凭它删除，删后凭据作废；撤销仍一步完成、不弹确认。只凭 `(id, version)` 就能删任意条目的现行写法属 `C-08` 缺口。此前代码注释所称「user ruling 113 W1-d」无用户原话出处，以本条为准。
2. **MCP 删项目维持现状（D2）**：按 `docs/mcp.md` 的流程，由 Runtime 在本人点名并确认后传 `delete_confirmed`；不改成宿主审批卡。
3. **外部 MCP 开关全关时，免权限、可撤回的系统动作维持开放（D3）**：`openByDefault` 行不受空间开关约束，保留现行行为。
4. **个人空间未勾选时，AI 都例外（D4）**：助理、工作流与外部 MCP 工具可读个人空间资产，只拦插件调用方。原统筹 `#2627` 口径由此升格为用户裁定。
5. **关联仓库里的凭据文件对 AI 一律拒（D5）**：用户先选「关联仓库算本人手选，AI 可读」，确认环节改回「AI 一律拒」。关联项目目录里的真实 `.env`、私钥等凭据文件，对 AI、工作流、插件与外部 MCP 一律以 `C-03` 拒绝，本人亲手打开照常；12-01 裁定与 `C-03` 原文不变。
6. **本机保存后写胜出，只留两类核版本（D6）**：除「授予权限」与「验收决定」外，本机并发保存一律成功：能合并就合并，合并不了两版都留，并给一键撤销。适用于插件设置（SDK `expected_revision`）、蓝图草稿、Coding 草稿、Goals 约定与收尾、灵光、Cognia、判断规则场景绑定、目录访问开关、工作授权收窄、记忆编辑、轮次计划、Shelf 副本编辑。用户同意同步改写 `S-117`（由拒变放）。
7. **Home 块不比对结构（D7）**：home.db 只保留「表不存在就建」，删除开库时的 `:memory:` 结构比对与「整块移走重建」的出路；结构不对由各自读写处报错。
8. **墙钟时限全部改为只等取消（D8）**：去掉模型文本 120/180 秒、生图 180 秒、Git 读 10 秒与写 120 秒、命令行登录 10 分钟、主线每插件 2 秒、套件报告 5 秒、后台等待 7 天等平台写死时限；只在本人取消、撤权或停用时停，超时只给温和提醒，已收到的付费内容保留。不登记为 `L5`。
9. **桌面操控的不可逆判断交给 AI（D9，用户原话）**：「能改成让ai判断吗，判断不出来或者判断有风险弹窗问，授权之后按授权情况处理，去除词表逻辑」。删除中英词表判定。
10. **删除 `refreshShell` 整页重载（D10）**：插件只能用 `invalidate(target)` 等标准刷新；整页重载只留切换语言（`#93`）。
11. **同 UUID 换包平台不校验表结构（D11）**：插件在打开时自己补字段，平台不因 `databases.partition` 结构变化拒装。创作台同一草稿反复试装（决定 71）不再被拦。
12. **剪贴板自动收件（D12，用户原话）**：「遇到大文件，只存reference。优化逻辑」。私钥、`.env` 等敏感文件照收，但标记为敏感，插件与 AI 读不到内容。
13. **后续批次计划的门禁恢复成门禁（D13）**：`110`/`111` 的 G1–G5、`56` 的 `N22-G`、`91B-4` 的静态 CSS／`confirm()` 禁用门禁照批次页上线。这一条修订口径二十七第 4 条与决定 87 `A4-1` 中「`pnpm health:check` 只留 8 项」的口径；护栏条数随这些门禁增加，`AGENTS.md`、`CODE-QUALITY-AND-ANTICORRUPTION.md` 与 `tooling/gates/README.md` 随对应 PR 同步。
14. **错过的定时任务不补跑（D14）**：维持 12-06 裁定；`117` 批次页「多日错过合并补跑一次」改为不补。
15. **发布后的库改动机制从 `1.0.0` 起生效（REL-4）**：维持决定 82 ③；`1.0.0` 前一律零迁移。REL-4-C 的「平台自有库按顺序执行改动」与「库版本比程序新就拒写」都从 `1.0.0` 第一版基线起算；本规范 `C-12` 中的 `user_version` 拒写口径同样从 `1.0.0` 起。
16. **三项测试与 CI 改动全部同意（D15，改门禁／CI 已获批准）**：① `F-TEST-03` 门禁扩到单参数 `assert.throws`/`assert.rejects`，存量一次性改为校验错误码；② CI 对 `server/` crate 跑 `cargo test --lib`；③ `security-invariants-*` 失败即失败，不再自动重试。用户 2026-12-10 扩大第③项：两列测试中凡被 `S-*.md` 记录点名的文件，CI 排到时均只跑一次。通用测试池与产品子集共用健康门禁的记录解析器，首次失败即计失败；其他文件照常按请求次数重试。
17. **桌面「回到上一版」删得对（D16）**：不属于 D-40 B「桌面更新确认页」的保护范围；只改仍在描述回退的文档。
18. **隐藏标签页去掉上限（D17）**：删除 `KEPT_PANE_FRAMES`，不再回收隐藏的插件框，与第 127 条「不设每页框区上限，只挂可见框区」一致。
19. **D-61 不再另问（D18）**：按既有 D-61 原话，`reviewEnding` 只在有结构化「宣称写入」信号时调用，ID 就地脱敏，不靠正则拒停重写。

<a id="ruling-28-supplement"></a>
**用户 2026-12-08 第 `113.3` 批执行期补充逐条裁定（口径二十八补充 · 对应[决定 88](../post-anticorruption-roadmap/reference/decisions.md#decision-88)；全部为用户弹窗裁定）**

20. **Linux `ExtensionHost` 沙箱退化严格 fail-closed（`1b` A1/A2，覆盖 12-06 `#19`）**：Linux 侧 `sandbox=null` 时一律拒绝启动扩展进程，不再静默降级运行；Linux CI 安装 `bwrap` 并开启 userns 支持；允许 `bwrap+files` 但必须在挂载层遮蔽敏感路径（`~/.ssh`、真 `.env`、私钥等，`C-03`/`C-10`）。
21. **`S-82` 改写为按 `(plugin_uuid, id)` 隔离（`S-82` 裁定）**：批准将 `S-82` 改写为按 `(plugin_uuid, id)` 命名空间隔离，移除跨不同 `plugin_uuid` 的 bare-name `definition_conflict` 拒绝。
22. **Manifest 退役字段与 `permissions` 未知键直接拒绝（`A1` / `DOC-10`）**：`1.0.0` 前零存量、零兼容，直接拒绝已退役 Manifest 字段（`version`/`consumes`/`signature`）以及 `permissions` 安全块中的未知键。
23. **`S-52` 与 `S-account-refresh` 一律收紧为严格 `C-09` 零写（`A2` / `DOC-07`）**：取消/撤权后禁止这两条路径继续写盘；全仓 `C-09` 仍仅限 `S-35`/`S-95`/`S-18` 三条封闭例外，不新增第 4 条例外。
24. **Skill 遗留 `version?` 与提示词 `version` 分工（`A3`）**：`113.3` 删除 Skill 遗留的 `version?` 字段；提示词必填 `version` 移交 `127-1` 批次处理。
25. **正式撤回 `SLIM-15` 机械行数指标（`A4`）**：撤回 `SLIM-15` 中「`adapters/` 行数降幅 ≥40%」的机械目标，回归按职责拆分原则。
26. **`custom_page` 生产挂载接线落地（`A5`）**：将 `custom_page` 实际生产挂载接线落地到 `project-home.ts`。
27. **定时任务权限复核与已入队通知投递维持现状（`A6` / `perm-07`）**：定时任务到期执行时复核执行者权限；已入队的通知照常投递，不因后续权限变更回溯截停，并写入开发规范明确口径。
28. **非 `L5` 业务上限清理与平台常量唯一登记表（`A7` / `data-16` / `ai-15`）**：按 D8 精神删除或下放非 `L5` 业务上限，并在 `docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` 建立唯一的「平台常量 ↔ C/L5 依据」登记表。
29. **改写 `PRODUCT.md:148` 身份表述（`A8` / `DOC-23`）**：改为以中央账号登录和宿主注入的可信 `ActionCallContext` 为准，删除「V1 先采用本地声明身份」的旧表述。
30. **追认 `ExtensionHost` 按 `local_access` 分档多进程（`A9`）**：追认按 `local_access` 权限档位隔离运行至多 4 个 `ExtensionHost` 扩展进程，同步更新 `C-10` 与 `docs/system/ARCHITECTURE.md`。
31. **`security-invariants.mjs` 加固与死导出一次性清理（`A10`）**：批准加固 `security-invariants.mjs`（AST 提取测试标题 + 校验代码列符号存在）；存量死导出一次性清理，不新增阻断式死导出门禁。
32. **退役并关闭历史认领板 `#1743`（`A11`）**：正式退役并关闭 Issue `#1743`（已完成）。


**第 24、25、27、29、30、32 条要上游出的几刀已全部合入上游（任务板重构 T1 ～ T6 与两处补刀），连同第 46 条追加的四刀，由第 46 条的最终具名提交 `c6a51f748d` 覆盖；上游到此不再为本批开 PR。**（其后第 76、77 条又让上游开了一刀，最终具名提交按第 78 条为 `73e69c1e91`；其后 2026-12-06 按口径（二十五）第 2 条合入 `#240`，最终具名提交为 `cd6db35d22`。） 这几条里归 Work 的一半——任务板的 Work 侧、`boardAccess` 适配、所有起跑点显式传 `identity`、去掉助理「主对话」特例的收尾——随换包分支落，分工见 [113 批次页](../post-anticorruption-roadmap/reference/batches/113.md)的「2026-12-02 的裁定与口径」。

**统筹按原则定的上游与换包口径（非用户原话，2026-11-29 ～ 30；已告知用户，用户可改）**

- **孩子的写结果不明时，整棵会话树先停写**（2026-12-01 用户确认，见上面第 23 条）**。** 子代理的一次对外动作不知道成没成时，同一棵会话树里的非只读动作和新派活先停住，读照常；核销后恢复。核销多一种证明：「本人确认已经发生」。Work 换包时在根会话名下出一张核对卡，两个选项「已经发生／没有发生」；选「没有发生」不再另勾一次确认。
- **挂载默认不挂。** 起跑时不写挂哪些来源与成果就是不挂，新增显式的「全部」；Work 是一个 Home 一个运行时、里面有多个空间，不用「全部」（守 `C-11`）。点名了没装的护栏照旧报错。
- **网页通道不吃回环开关。** 抓网页、网页摄入、网页搜索不随运行时的回环开关放行；要到本机或局域网服务，由 App 点名「主机加端口」。云元数据地址点了名也拒（`C-04`）。
- **钥匙只送到它绑定的来源。** 备选模型或中途换模型没有自己的钥匙时，只有和起跑端点同一来源（协议、主机、端口都相同）才沿用起跑的钥匙，换了来源不带（守 `C-02`）。
- **回环上的模型服务不用填钥匙。** 只认回环地址；非回环照旧提示「还没有填 API Key」并留测试；填了钥匙照用。局域网地址本批不放开（2026-12-01 用户定推迟，见上面第 20 条）。
- **记忆。** Work 的记忆合同合成一种；「暂停」并入「停用」，自动恢复只对「整理时因为依据不在而停用、且之后没人动过」的记录生效，按结构化的原因判断，不看文字前缀。上游停用记忆时原因改成可选。
- **跑命令单次上限 5 分钟：作废**（2026-12-01 用户定去掉，见上面第 22 条）。原口径是 Work 传给上游 `tool.maxTimeoutMs` 为 5 分钟；改为不设墙钟、只留取消与久跑提醒，上游是否要配合改由 R 线出方案。上游的快慢两档超时照默认。
- **子代理输入命令的幂等。** 动手之前就报错的放掉这把键、可以重发；动手之后结果不明的报「需要核销」并留着键；明确被拒的如实回「没有生效」。

**统筹按「零迁移、能简化就简化」定的口径（非用户原话，2026-11-29）**：上游 `molis-prologue` 的本机存储统一为单一 SQLite 时不做旧 JSON 布局的导入，旧文件原样留在盘上、不读不删；记忆与效应分类的旧词汇也不做读回映射，只保留两样安全默认（认不得的效应种类按对外发送算、认不得的规则结论按拒绝算）。依据：上游没有「旧存储格式必须读得回来」的规则或对外承诺，唯一消费者是处于开发前阶段的 Work。

**统筹按「拿不准就留」定的口径（非用户原话）**：测试类型检查错误数、页面事件登记检查、公开 API 快照与合并重生、视觉审计工作流、CI 分片数、98 条视觉与组件板 E2E 这六项，`113-2` 不动，到 `113-8` 再定；§6.2 第 1 条里与此不一致的写法以这里为准。

**不需要裁决、按硬底线定的口径**

- 外部插件在安装时同意使用本机文件或网络后，平台不再逐次询问；但 `C-03`（`~/.ssh`、真 `.env`、路径穿越）与 `C-04`（内网与云元数据地址）的拒绝对它照样生效，落点是有授权实例的路径白名单与只拦底线名单的出网代理，不新增任何询问。
- 下列条目只收窄、不删除：`D-17` 放行 `-` 开头的搜索词，做法是在命令参数里加 `--` 终止选项（守 `C-06`）；资产 ⑧ 的密钥与服务地址绑定，只放开本人亲手改地址，AI 或插件改地址仍拒（守 `C-02`）；资产 ② 的软链，解析后落在允许根内的可导入，逃逸仍拒（守 `C-03`）；资产 ⑤ 项目指导，模型写入仍须本人一步采纳；`BM-1117` 只拆 `updated_at` 比对，刷新令牌比对保留（S-95）；goals 的 `on*=` 过滤属防注入，只收窄；工作流「停止后不续跑」守 `C-09`，不拆；`BM-323..329` 只跳过真凭据文件，不整条删。
- pages「离开时收回没人动过的空白文档」是此前定过的行为（W2-18 决定 6），不在本批拆除范围。

**提示词与文案资产治理衔接（2026-11-30 [决定 74](../post-anticorruption-roadmap/reference/decisions.md#decision-74) 与[治理需求 §4](../archive/prompt-governance/spec.md)）**：

- `113-5` 删旧创作台时，旧创作台的 22 个提示词和 8 条角色提示词不迁移，`114` 直接在 `127` 新建的 `horizontal/prompts` 上重写。
- 凡 `113-2` ～ `113-8` 要终态重写的 Skill 与开发手册，直接写英文单份终稿（决定 74 G-11），免去 `127-5` 二次翻写。
- `113-8` 摘除全仓过渡头注实盘为 30 份（非原估 21 份），并将 `docs/product-operations/*`、`README.zh.md`、`GLOSSARY` 十余个旧词条、`docs/platform/PROJECT-SETTINGS.md`、`docs/platform/STORAGE-AND-EXCHANGE.md`、`examples/plugin-sample` 与内容包 frontmatter 的版本和发布者字段一并纳入 `113-8` / `127` 对账。
- 上游 `molis-prologue` `#198`（树停写放开开跑与作用域收紧）、`#199`（错误码与导出清理，`909b992a4`，最后一个改 Work 接口的 PR）、`#200`（模型建会话挂靠会话树）与 `#201`（循环默认参数）已合入上游 `main`，Work 侧变更核对见[合同台设计稿 §2.2](contract-identity-design.md#22-统一权限服务的公共类型)。

**先搬底线、再删旧代码**（顺序约束，同步写在[第 113 批「并行执行方案」](../post-anticorruption-roadmap/reference/batches/113.md#batch-113-parallel)）

- `C-07`：先补「按真实进程识别自身窗口」与一键急停的实现和拒绝测试，再拆桌面操控里按窗口标题判断的旧逻辑。
- `C-10`、`C-12`：禁止安装脚本自动执行、单 Home 写锁这两条的拒绝测试先搬到不会被删的位置，再删创作台旧构建、连接器工具安装旧路径与升级引擎。
- `C-02`、`C-03`、`C-04`：`packages/plugin-sandbox` 上的拒绝先搬到扩展进程出入口，再删该包。
- 16 个插件的裸 `CREATE TABLE` 先统一改成 `IF NOT EXISTS`，再删版本引擎。

**盘点数字校正**：「Home 69 个存储入口」实测为 Home 级权威库 28 个、派生库 1 个、锁库 7 个与 30 余个 JSON 文件；六个插件迁库实测 52 张表；`BP-01..364`、`STUDIO-01..24` 在仓库里没有逐条清单。按 §7.1 第 4 条这些数字不作验收；`113-8` 对账以各线波 0 对出的清单（登记在 #1743）和 `SLIM-*`、`D-*`、`SUP-*`、`BLIND-*` 编号为准。`SUP-08` 实为两处：同步副本超过 8 条整行拒收，委托交付超过 8 条截断；`SUP-09` 在主线里是超过 10 条整组不显示；`SUP-03` 另含 `modules/private-work-context` 两处；都一并处理。

---

## 六、Zero Dead Code、门禁/CI 瘦身与 45 条黄金 E2E 账单

### 6.1 双仓生产死代码清零账单（`113-3` ～ `113-8` 随拆随清，关门归零）

- **签名、信任分级与双轨插件宿主（`113-5` / `113-8`）**：整删 16 个纯签名生产/脚本文件（1,422L）+ 47 文件外科剥离（~4.5–6K L）+ `packages/plugin-sandbox/` 整包（18 文件 2,540L）+ `installed-*.ts` 重复宿主（22 文件 4,232L）+ `ProjectPluginPlatform`/`HomePluginHost` 冗余宿主 + DROP `plugin_publishers`/`plugin_runtime_release_artifacts` 表 + 10 错误码 + 5 动作 + 4 CLI 子命令 + 99 三语词条 + 11 份纯签名 `S-*.md` + 24 份专测（5,507L）。
- **刚性 Plugin Studio 审讯机与封闭 11 组件 JSON 树（`113-5` / `113-8`）**：净删/替换旧审讯机 **~12,500+ LOC ＋ 4.14 MB 回放夹具**（`horizontal/plugin-studio/src/` 10 阶段瀑布与 6 文件同步校验 ~3,900L、`apps/local-host/src/plugin-builder/` Seatbelt/Chrome/3x 验签 ~1,500L、`plugin-builder-surface.ts` + `installed-plugin-prompts.ts` 159L、`horizontal/agent-host/src/adapters/plugin-builder.ts` 323L、`packages/design-system/src/plugin-{component,presentation,surface}*` 15 文件 2,757L、`scripts/studio-replay*` + `scripts/replay-plugins*` 10 文件 1,378L + `tests/fixtures/studio-replay/` 4.14MB + 旧 Studio 专测 ~2,500L）。
- **插件版本升级、休眠升级连续性与冗余 Schema（`113-2` / `113-5` / `113-8`）**：整删 8 个插件升级生产文件（1,142L）+ 22 个休眠 Home/SQLite 升级连续性生产文件（3,424L）+ 6 个 Schema 校验文件（334L）+ ~25 个重型 `home-restore`/`home-snapshot` 日志文件（2,400L）+ `tooling/versions.json`（2,150L）+ 5 个版本/Schema 门禁脚本（594L）+ 全仓 2,270 处 `/* @version */` 注解 + 50 份版本/升级测试（10,374L）+ ~27 份重型恢复测试（4,200L）+ 24 份 `specs/archive/upgrade-continuity/` 与 `S-upgrade-*` 与升级连续性相关待办文档（1,534L）。
- **Work 碎片权限、限制、多余分类、代码膨胀与胶水（`113-3` ～ `113-8`）**：整删 `horizontal/agent-host/src/` 23+ 文件（`adapters/` 压减 ≥40%–50%）、`apps/local-host/src/` 30+ 碎片权限/限制文件与 5 条冗余内部网关、`signed-role-installations.ts`（`BLIND-24`）、581L 自研多生态包管理器、空壳 `ConnectorHost` 与 82 个 `connector-*.ts` 收拢、6 个 `demo-*` 文件、`horizontal/evidence`、`horizontal/home` 第二首页引擎、`apps/workbench/src/` 22+ 死文件 + 4 份冗余 Tauri Capability JSON + 4 个退役插件残余目录 `plugins/native/{alchemist,plugin-builder,shelf,text-stats}` + `tests/fixtures/ending-review.js`（77 处死引），以及**全仓不干涉深扫新识别的 7 项死代码目标**（`memory-runtime-policy.ts`、`connector-setup-retain.ts`、`personal-page-http.ts`、`web-entry-actions.ts`、`observation-shell-entry.ts`、`computer/task-outcome.ts`、`terminal/client-guard.ts` 及伴生死样式）与 **§5.6 盲区代码膨胀清零**（清除本机接续对 Goals 的耦合及连带死代码，保留 `apps/server/` 本机启动器和 `server/` 云端服务，收拢独立 IM 前端 `packages/im-ui/` 2,924L［`BLIND-25`］；生产启动热路径解耦 `horizontal/evaluation/` 2,841L［`BLIND-26`］；开发态 `/__ui/catalog` 5,488L 拆为 dev-only 子入口剥离出生产包并合并 `craft-finish-*.ts` 1,969L［`BLIND-27`］；Desktop Rust 3 套 `TcpStream` HTTP 栈合一并清遗留升级等待态［`BLIND-08`］；合并 4–5 个单消费者微包［`BLIND-28`］）。
- **Prologue `packages/sdk/` + Rust Crates（`113-7`）**：整删 **19 个必删整文件（+ 4 项 P1 零消费者编排外壳，总净减 11,000–16,000 行生产代码）**（`agent/core/input-handling.ts`、4 份 `node-storage-*`、`memory/core/{candidate-records,candidate-proposals,promotion,...}.ts`、`node-recovery-purge-authority.ts`、`orchestration/core/{checker-params,acceptance}.ts`、`mcp/core/input-schema.ts`、`host/plugin/node-headless.ts`、`session/core/intervene.ts`、`plugin/core/catalog.ts` 等），详见上游 `docs/slices/slimming-batch-113.md`。

### 6.2 门禁、CI、伪安全文档与测试瘦身计划（`113-2` / `113-7` / `113-8`）

1. **前置门禁与 CI 解绑（`113-2`；用户 2026-11-29 已按 §5.9 第 9 ～ 11 条确认范围，六项暂留见同节）**：
   - 删除 54+ 个纯内耗 `scripts/gates/*.mjs`（含 `browser-bundles`/`programs`/`fetch`/`graph`、`call-budget`、`giant-units`、`packed-statements`、`error-owners`、`version-declarations`、`initial-versions`、`content-versions`、`schema-patches`、`plugin-styles`、`plugin-name-exceptions`、`action-contract-snapshot`、`dom-events`、`doc-citations`/`backlog-refs` 等；注：`dual-instance.mjs` 由 `109-3` 提前退役）、`tooling/versions.json` + 3 个版本生成校验脚本，以及 135 份 `tooling/gates/*`（~2.35MB，含合并驱动）；清理 107KB `check-package-boundaries.mjs` 中过期的历史迁移扫描。
   - `scripts/check-health-gates.mjs` 重写为 **<30s 的极简 8 项真护栏**（`security invariants`、`table owners`、`plugin names in the platform`、`test import splits`、`refusal assertions`、`plugin registry`、`vendored packages`、`interface words`；与独立作业 `pnpm boundary:check`、`pnpm secrets:check` 及 Biome 配合）；`doc-links`/`page-assets`/`first-screen`/`studio:replay` 降为按需工具。
   - 删除 `.github/workflows/visual-audit.yml`（**明确保留 `roadmap-board-sync.yml`、`release-macos.yml`、`ci.yml`、`full-suite.yml`**）；`ci.yml` PR 阻塞并发从 24 压至 7–9 Runner；删除 93 门禁自测 + 98 视觉/组件板 E2E。
2. **伪安全/签名/升级文档与测试终极革命（`113-8`）**：
   - 删除 38 份纯伪安全 `S-*.md` + 11 份纯签名 `S-*.md` + 10 份 `S-upgrade-*`（连同 `specs/archive/upgrade-continuity/` 与 10 份升级连续性相关待办），其余安全文档统一映射到 Bucket C `C-01..C-12` 清晰索引；删净废弃错误码、孤儿 `zh`/`en`/`ja` 词条与 `ending-review.js`。
   - 删除 50 份版本/升级测试 + 24 份签名专测 + ~27 份重型恢复测试 + 33 纯伪安全 + 22 专锁 D-xx 测试；改写/拆半混合/脆文案测试；将 196 个 12 域碎片权限测试收敛为 **10–15 个统一权限矩阵单测**；330 个非黄金 E2E 下沉为毫秒级单测/HTTP 测试；425 个微文件并入 ~80 主测；`full-suite.yml` 从 60 分片压至 12–15 分片。
   - **重点补强真防线**：专项补强 `C-07`（按真实 OS PID 识别 Molis 自身窗 + 钥匙串/密码管理器/系统鉴权硬屏蔽 + 一键急停）与新 `C-10`（统一单扩展进程密钥隔离 + 统一 `srcdoc` 隔离 + 手动停用即时断权）回归测试，同步补齐 Prologue `B-17..B-22` 与 `J6-01`/`J6-02`/`J8-01`/`AH-25`/`ACC-02`/`DSK-16`/`pages /` 生产 P0 回归。
3. **保留并重构的 62 条核心 E2E（[决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87) `A4-1` 正式追认：45 条黄金 E2E + 7 条 Bucket 2A 安全 E2E + 1 条共享 Chrome `browser-context-isolation.e2e.test.ts` + 9 条夜间视觉 E2E；文件级 `before()` 复用 Chrome ＋ 零 `≥500ms` 硬 `sleep`，14 分片 CI）**，其中 45 条黄金 E2E 主旅程如下：
   - **外壳/引导/多语/设置/账号（10）**：`project-arrival`、`workbench-language`、`settings-return-trips`、`onboarding-journey`、`immersive-workbench`、`appearance-settings`、`workbench-browser-targets`、`account-registration`、`account-cache-isolation`、`live-product-integration`。
   - **个人助理/输入/主线/子任务（5）**：`work-line-event-tab`、`assistant-send-intent`、`composer`、`assistant-subtasks`、`attention-journey`。
   - **Coding/Git/命令（4）**：`coding-question-card`、`git-edit-staging-reviews`、`coding-workbench`、`coding-commands`。
   - **插件大一统/扩展进程/`srcdoc`/创作台/同名 AI 判断（7）**：`plugin-sample`、`cross-plugin-recovery`、`plugin-pages-isolation`、`plugin-install-and-migration`（替代原签名安装卡）、`plugin-page-reviews`（去 `holdLayout`）、`plugin-page-workspaces`、`agent-studio`。
   - **内置业务插件每家 1 条（11）**：`workflows-handoff-ownership`、`schedule-isolated-page`、`knowledge-import-queue`、`form-actions`、`pages-actions`、`images-actions`、`todo`、`feed-source-menu-refresh`、`artifact-walkthrough`、`shelf-client-boundaries`、`home-pages-security`（改声明式首页留 `C-10`）。
   - **模型/会话/技能/记忆/连接器/统一权限（8）**：`sessions-workbench`、`model-settings-plan-a`、`model-first-setup`、`skill-authoring`、`security-invariants-connection-card`（留 `C-02`）、`authorization-settings`（验证默认长期授权、卸载重装保留与行为即授权）、`connections-page`、`memory-settings-renewal`。

### 6.3 Backlog 关停与处置基线

- **随 `113-1` 关停删除并登记 `docs/backlog-removed.md`（精确 5 条）**：`BL-128`（取消运行期注册硬拒，仅留构建期警告，`D-58` ③）、`BL-r7-counting-gates`（废止机械计数门禁，`D-59`）、`BL-golden-replay-gate-trust`（随决定 69 开发金样退役）、`BL-connection-card-image-key-check`（废止存图像密钥前强联网验真，`D-30`）、`BL-b16-hardcoded-appearance-check`（外观规范前移设计 Skill，`D-33`）。*（注：`BL-b05-gate-residues` 已在 `#2366` 退役；10 条升级连续性关联待办与 `S-upgrade-*` 文档于 `113-2`/`113-8` 随休眠升级引擎一并退役清理并入墓碑，不在 `113-1` 提前删文件以免干扰既有门禁。）*
- **随 `113-5` 修复或消解（3 条）**：`BL-sandbox-schema-required`、`BL-plugin-id-length-limit`（随 UUID 身份自然消解）、`BL-245`。
- **按决定 70 重定界保留（4 条）**：`BL-state-machine-migration`（`D-07` 按需自愿）、`BL-goal-evidence-limits`（`D-35` 简化）、`BL-acceptance-first-slice-limits`（`D-42` 轻复核）、`BL-skill-scripts-sandbox`（`D-28` 真安全底线）。

---

## 七、第 `113` 批 8 子项执行拆解概览

详细交付、前置、并行与 Goal Prompt 见[第 113 批](../post-anticorruption-roadmap/reference/batches/113.md)，轨道与依赖见[轨道表](../post-anticorruption-roadmap/reference/tracks.md)及[依赖图](../post-anticorruption-roadmap/reference/dependencies.md#deps-2026-11-28-slimming)：

- **`113-1`（PR0，无前置立即可行）**：本总规范（含 §5.7 平台-插件彻底解耦与 `SLIM-20`、§2.3 跨空间极简与个人空间特例规则及全量文档/Skill 随代码重写闭环）、决定 70、`batches/113.md`、受影响既有 `batches/*.md`、5 条 BL 墓碑、双仓 `AGENTS.md` / 开发流程 / 三大 Skill（全量清零未动子文件中的签名/版本/旧设置/旧委托残留）/ 评审提示词头注 / Studio 提示词防线前移、Issue `#1743` 与 `gh-pages` 需求图同步。
- **`113-2`（PR1，等 `109-1..3`、`113-1`，改门禁/CI 前用户确认精确 diff）**：形式主义门禁、`tooling/versions.json` 及 5 个版本/Schema 脚本、107KB 边界脚本历史扫、冗余 CI 作业（保留 `roadmap-board-sync.yml`）与门禁自测前置解绑；**同 PR 同步重写** `docs/system/PARALLEL-DEVELOPMENT.md`、`docs/system/REPOSITORY-HYGIENE.md`、`tooling/gates/README.md`、`scripts/gates/README.md` 及 AI 评审提示词 `docs/prompts/repository-systematic-review.md`、`docs/prompts/repository-anti-corruption.md`（清掉 `tooling/versions.json`、`merge-drivers`、`visual:compare` 等废弃门禁条款）。
- **`113-3`（PR2，等 `113-2`）**：建成唯一长期 `UnifiedPermissionService`（默认 `permanent` + 显式 `once`、卸载重装不清理、**域内跨能力默认放行 `via: "scope_default"`**、**跨空间极简模型**［普通项目默认不跨空间，个人空间通过个人空间「空间配置」开关 ＋ 允许空间多选清单统一落库 `UnifiedPermissionService`，废除深藏助理设置的 `assistant.overview_grants` 逐字段矩阵］、10 类行为即授权、11 个跨时间模块薄三口收口、清零 10 卸载清权/15 TTL/14 哈希作废与 `XC-W01..W50` 权限面）+ 目录两层模型 + `CallPrincipal`/`EffectClass`/6→1 内部网关 + 全域审批/Git/Worktree/OAuth/MCP/终端/浏览器/Computer Use 松绑（含清零 `BM-1166`/`BM-1117`/`BM-227`/`252`/`BM-165`/`266`/`BM-1145`/`1146`/`A-29`/`A-36`/`A-54`/`55`）；**同 PR 同步重写** `docs/platform/PROJECT-SETTINGS.md`、`docs/modules/governance-collaboration.md`、`docs/modules/identity-team-access.md` 及 `horizontal/permissions/README.md` 等受改动包 `README.md`。
- **`113-4`（PR3，与 `113-3` 并行）**：**全插件统一独立分库 WAL**（撤销原 `D-65` 并表，6 遗留插件迁出 `molis-work.db`，删 `databases.project`/`plugin_overview_rows` 与双宿主留唯一 `PartitionPluginHost`，严禁搬入 `A-44..46`、同步清 `A-49`/`50`/`52` 与 `XC-W` 插件间调用/自用围栏）+ Home 69→4 存储收敛 + Artifact/ProcessItem 合表 + 6→1 Home CAS + 4→1 调度 + 消 160 条哈希动作 + 消 `"personal"` 四义与 `personal-space/` 异形目录 + **平台去限额与统一推送底座（§5.7）**：Overview/Search/Due/Directory/`owner_files`/Data Export 全面升级为**统一游标分页 ＋ 流式导出**（清 `OVERVIEW_ROW_LIMIT=500`/`DUE_ENTRY_LIMIT=1_000`/搜索 `32K` 截断与 `400` 顶/`90天` 硬窗/6 包 `100MB` 同步锁）、提供统一 **Streaming HTTP / 无累计上限背压 NDJSON / `BlobHandle` 旁路**（清 14+ 处矛盾 HTTP body 限额与 `PLUGIN_ROUTE_STREAM_LIMITS`）、随 `B-09` 落地**外壳唯一 leader-elected 复用 SSE**（替换 3 条分裂 SSE、`1500ms`/`2000ms` `/view-revision` 轮询、`750ms` Overview 轮询、3 套 OAuth 轮询与 11 个野生 `setInterval`）与 Home/Mainline/Search 按 `(plugin_uuid, partition_id, revision)` 的**预计算切片缓存**（删 `freshMs = 3_000`，`RF-03..05,11,15..22,27..41,48`）+ `B-01..16`/`D-64`/`D-68` 与无限分屏按需懒加载 + 外部 MCP 默认同域授权（`BLIND-14`，依赖 `113-3A` 合同，见 §7.1）；**同 PR 同步重写** `docs/system/HOME-DATA.md`、`docs/platform/STORAGE-AND-EXCHANGE.md`、`docs/horizontal/scheduler.md`、`docs/horizontal/search.md`、`docs/horizontal/placement.md`、`docs/horizontal/account.md`、`docs/modules/artifacts.md`、`docs/modules/projects.md`、`docs/modules/shelf.md` 及受改动包 `README.md`。
- **`113-5`（PR4，等 `113-3`、`113-4`）**：**插件彻底大一统 ＋ `S01..S22` 统一 Opt-In Manifest 能力协议 ＋ Skill/Character 去版本改最新版 ＋ Plugin Studio 重塑为特化 Coding Agent**（100% 删签名/信任分级/吊销、清零 `C1` 25 处 `host`/71 处 `sandbox`/14 处禁能与 `C4` `pageClient`、唯一 `plugin_uuid` 允许同名交 AI 判断、删插件/Skill/Character 版本号与冗余 Schema 校验［拆除 `modules/characters/` 多版本发布/历史版/回退/Artifact 定版/双版本锁与 Skill 递增版本号链，Skill 与 Character 永远只留用最新版、保存即生效，改由 `UnifiedPermissionService`「谁能修改」控制防乱改；`modules/judgment-rules` 同批去草稿/发布双轨与不可变已发布版本、保存即生效，连带清掉只为发布服务的状态、动作、错误码与测试］+ 可选轻量迁移工具包 `supersedes`、统一单扩展进程 `ExtensionHost`［删 Seatbelt 与 4,232L 重复宿主，严禁搬入 `A-67`，拆除 `A-30` 后台状态 `cost === 'none'` 吊销与 200ms 轮询器，彻底拆除 `DEFAULT_SANDBOX_LIMITS`/`DEFAULT_STATEMENT_LIMITS` 60s CPU/3s SQL/512KB/1000 行与速率桶］、迁 `goals` 统一懒加载 `srcdoc` iframe［废原 `D-66` 双轨，严禁搬入 `A-01`/`02`、清 `A-12`/`16`/`22`/`66`］；**落地 §5.7 `S01..S22` 统一 Opt-In Manifest 契约与刷新协议**：新增 `PluginRefreshPolicy`、统一 `refresh` 动作角色、精准作用域 `services.ui.invalidate(InvalidateTarget)`、`host.onRefresh`、专用 `molis-work:view-refresh` 事件、`capture`/`badges`/`ui.icon`（含包内 SVG）/`ui.assets`/`toolbar_actions`/`keep_alive`/`observation`/`lifecycle`，拆除 Manifest 30+ 长度/条数硬拒、消除 `INTEGRATION_DRIVERS`/35 家封闭白名单［`C7`］与 `default_source`/`action_scenes` 内置特权；**落地 §5.5 Studio 三支柱**：特化 Coding Agent + `PluginStudioAdvancedSettings`［含 `platformIntegration` 引导 Manifest/刷新/分页流式适配］+ Isolated Test Sandbox［含 `sandbox_invoke` 模拟 `refresh`/分页/精准 `invalidate` 校验］，清零 `STUDIO-01..STUDIO-24` 与 `agent-validation.ts:48`［`C9`］）+ 同步改造 Rust `server/src/sync/protocol.rs`/`server/src/im/subjects.ts` 兼容 `plugin_uuid`、重做 `tooling/plugin-cli` 4 命令、删 `signed-role-installations.ts` 签名固定、修 `srcdoc` `userActivation` 跨帧凭证（`BLIND-11`/`12`/`13`/`22`/`24`）+ 双套出站 MCP/空壳 `ConnectorHost`/581L 包管理器/AnySearch/`knowledge.db` FTS5/`memory.db`/`regenerable_demo` 清理（含 `D3-07`）；**同 PR 全文终态重写**（按[决定 74](../post-anticorruption-roadmap/reference/decisions.md#decision-74) G-11 直接写英文单份终稿；删旧创作台时不迁移其 22 个提示词与 8 条角色提示词，留给 `114` 在 `127` 新包上重写）`skills/molis-plugin-dev/` 全部开发 Skill（彻底清零过渡期 JSON-DSL/签名/版本/`consumes`/旧沙箱指引，补齐终态 `ExtensionHost`/`plugin_uuid`/`S01..S22` Manifest/统一 `refresh`/分页流式/Skill 与 Character 无版本只用最新版＋谁能修改/`supersedes` 迁移与新 Studio Coding Agent/Sandbox 手册）、`docs/platform/PLUGIN-DEVELOPMENT.md`、`docs/platform/PLUGIN-PLATFORM.md`、`docs/platform/STUDIO-SKILL-REPLAY.md`（退役并改为 Isolated Test Sandbox 测试手册）、`docs/system/THIRD-PARTY-PLUGINS.md`（去签名双轨后并入统一插件手册）、`docs/system/EXTENSION-POINTS.md`、`docs/horizontal/connector-host.md`、`docs/horizontal/knowledge.md`、`docs/horizontal/memory.md`、`docs/mcp.md`、`docs/mcp.en.md`、`docs/cli-and-development.md`、`docs/cli-and-development.en.md` 及受改动包 `README.md`。
- **`113-6`（PR5，与 `113-5` 并行，等 `113-3`/`113-4`）**：12 类自有资产 `D-16` 秒存秒删（同步移除前端角色版本切换/发布/回退、Skill 版本号 UI 与判断规则编辑器的草稿/发布步骤，改为永远只用最新版＋设置「谁能修改」入口）+ 根治 `?desktop=1` + 9→2 表面注册与侧栏 2 传输 + **单一声明式布局首页接入 `S01` 统一 `refresh` 动作与插件自控刷新策略**（两套项目首页二合一，删 `personalTaskCaptureRoute` 硬编码、生成首页刷新失聪 `RF-01..02`、3/4/6 静默切片与 `4800px` 高度锁）+ **工作台 Tab/图标/深链/侧栏/指令面板 100% 改为运行期动态目录驱动**（清 `PLUGIN_TAB_ICON`/`PLUGIN_MANIFEST_IDS`/`RECORD_ROWS` 静态表 `C5`/`BM-857`、解除 `MAX_ENTRIES=200/MAX_VIEWS=32` 与 `FRAMED_AREA_LIMIT=4` 硬顶，仅挂载可见框区，已打开窗格的隐藏帧保活数 `KEPT_PANE_FRAMES=4` 按资源参数保留、删 `system.shelf` 私有转发 `RF-14` 与 `host.invalidateView()` 全局广播风暴 `RF-13`、清 24+ 处静默截断含 24 字字段丢弃/16K=`unknown`/100K 呈现丢弃与 `PLUGIN_MODEL_LIMITS` 改动态派生）+ **20 个原生插件适配统一 `refresh`/精准 `invalidate`/游标分页**（拆 `coding` 4 重轮询、`goals` 4s+`reload`、`todo` 60s、`ppt` 250ms、`pages`/`workflows` 失效补丁，`RF-51..57`；清 51 EN / 28 ZH 硬写插件名文案 `C9`、`PLUGIN_OFFERS`/`image-api` `C6` 与 `drop_wheel.rs` 通用拖放目标 `C10`）+ 5 套聊天共用底座 + 7+ 层设置收 3 层（**并在个人空间的「空间配置」下提供一目了然的「允许跨空间使用」开关 ＋ 允许使用的空间多选清单，取代深藏助理设置的逐项目 × 逐字段 `assistant.overview_grants` 矩阵**）+ `image-api`/`typesafe` 并入统一模型供应商 + 7→1 `EntityRef` + `home-restore` 轻量热备 + 批量清理 `BP-01..364` 与 `BM-01..1346`（含 `BM-857`/`858`/`BM-720`/`BM-526`/`BM-780`/`BM-693` 等 20 插件/工作台/桌面/业务流越权干涉与 `XC-W` 跨能力遗留）+ 终检 UX 补盲（`BLIND-01..07`/`10`/`12`/`14..23`/`26..28`：Desktop 落盘日志/代理 CA/缩放与记忆窗/单实例锁/`mailto:`/Dock 全屏/原生选择器、已登录后离线或登录过期绝不锁死本机 SQLite、引导模型页去强探活与无 Key 本地模型、`draftWords` 脱离 `grantText`、Ollama/LM Studio/Gemini 模板与空 Key 报错修复、附件空 MIME/大图压缩/上限对齐、`⌘K` 跨项目与 `srcdoc` 高亮、解耦 `evaluation` 生产热路径、修多文档插件硬拒），**严守 `D-13` B 与 `D-40` B**；**同 PR 全文终态重写** `skills/molis-design-ui/` 全部 9 份 Skill（清掉 `PLUGIN_TRUST_SETTINGS_STYLES`、旧 30 页设置、硬编码 5 侧栏插件、`packages/im-ui` 独立面与 `upgrade-opening` 数据升级等待页，对齐 3 层设置 + 个人空间「空间配置」跨空间开关 + Skill/Character 无版本「谁能修改」设置与单首页动态目录）、`DESIGN.md`、`docs/platform/UI-PLATFORM.md`、`docs/platform/DESKTOP.md`、`docs/platform/LOCAL-HOST.md`、`docs/platform/NETWORK.md`、`docs/platform/NETWORK.en.md`（清掉 `100 MB` 硬配额与保存模型强探活描述）、`docs/horizontal/sessions.md`、`docs/horizontal/evaluation.md`、`docs/modules/feed.md`、`docs/modules/goals.md`、`docs/modules/sync-replication.md` 及受改动包 `README.md`。
- **`113-7`（PR6，等 `113-2`，上游可提前并行）**：上游 `molis-prologue` 全 29 模块 + 双 Rust Crates 松绑、12 项 P0 去过度分类（`PS-01..16`）、整删 **19 (+4 P1)** 个死文件、去插件/Skill/Character 版本/SemVer/Schema 锁（`skill/` 与 `character/` 彻底去 `version: number`/`id@version`/草稿与发布版锁，永远只留用最新版，修改权留给消费 App 权限层）、默认永不过期与持久化长期授权、**清零 `XC-P01..P28` 跨能力壁垒**（删 `freezeRules` 禁通配放行硬拒、子代理完整继承父工具/网络/记忆/`UiTarget`、修 5 处 `capabilities: systemTools` 截断、`run-script`/`invoke-skill` 透传 `onAwaiting`、修 `tauri.ts:525` `beforeDispatch` 首轮崩溃）、打通 `node-outbound.ts` `HTTPS_PROXY`/`NODE_EXTRA_CA_CERTS` 与 OpenAI `max_completion_tokens`/Anthropic `budget_tokens`/0 字节断流重试（`BLIND-17`/`BLIND-19`）、CI 瘦身，经用户确认具名提交后完成唯一一次 `vendor/prologue-sdk/` 换包（`91-2` 零重复换包）；**同批同步重写** Work 侧 `skills/molis-prologue-ai/SKILL.md`、`docs/platform/PROLOGUE-AI.md`、`docs/horizontal/agent-host.md`、`horizontal/agent-host/README.md`，以及上游 `molis-prologue` 的 `docs/product/architecture.md`、`docs/product/requirements.md`、受改动需求分册、`docs/embedding-desktop.md` 与全部受改动模块的 `packages/sdk/src/*/README.md`。
- **`113-8`（PR7，等 `113-3..7` 全合）**：全仓 Zero Dead Code 终极清零（含 22 休眠升级文件、2,270 `@version`、24 升级文档、11 签名+38 伪安全 `S-*.md`、旧 Studio 4.14MB 380 份锁死回放夹具、Skill/Character 历史版本表/草稿锁/版本切换死码与 `WORDING_HISTORY` 版本号残留、7 项新识别死文件、**§5.7 全部废弃双轨与 11 个 1-of-20 编译期私有注册钩子死码**［`databases.project`/`pageClient`/`clientUses`/`embedded_plugins`/`personalTaskCaptureRoute`/`home_dock_default`/`default_enabled`/`surfaceAliases`/`searchRecordKinds`/`reopenRecord`/`clientAssetSpecifiers`/`settingsClient`/`PLUGIN_OFFERS`/`PLATFORM_CONNECTION_SERVICES`/`INTEGRATION_DRIVERS`、残余非必需 `location.reload()`、`goal-status--`、`palette.ts` 插件色相角色 `C11`、`agent-host` `OFFICIAL_CODING_PACK` `C8`］与 `BLIND-08`/`15`/`25`/`26`/`27`/`28`：Desktop Rust 去遗留升级等待态与 3→1 HTTP 栈、CLI 死命令、清除本机接续对 Goals 的耦合、保留 `apps/server/` 本机启动器与 `server/` 云端服务，收拢 `packages/im-ui`、剥离 5,488L `/__ui/catalog` 出生产包、合并单消费者微包）、**全仓文档/手册/评审提示词/三套 Skill 终态总验收与摘除全部 30 份过渡头注**（核对并完成 `README.md`、`README.zh.md`、`PRODUCT.md`、`DESIGN.md`、`AGENTS.md`、`docs/SSOT-MATRIX.md`、`docs/system/{ARCHITECTURE,CALL-CHAINS,CONTRACT-CHANGES,DEVELOPMENT-REQUIREMENTS,EXTENSION-POINTS,GLOSSARY,HOME-DATA,PACKAGE-BOUNDARIES,PARALLEL-DEVELOPMENT,REPOSITORY-HYGIENE,RUNTIME-MIGRATION,SECURITY-INVARIANTS}.md`、`docs/platform/*`（含 `PROJECT-SETTINGS.md` 与 `STORAGE-AND-EXCHANGE.md`）、`docs/horizontal/*`、`docs/modules/*`、`docs/product-operations/*`、`docs/prompts/*`、`docs/releases/{POLICY,CHECKLIST}.md`、`docs/{installation,runtime,mcp,cli-and-development}.{md,en.md}`、`examples/plugin-sample`、内容包 frontmatter 版本与发布者字段、各包 `README.md` 与 `skills/{molis-plugin-dev,molis-design-ui,molis-prologue-ai}/` 全部终态正文重写［终态重写的 Skill 与开发手册按决定 74 G-11 及决定 87 交割边界，113 完成 3 份英文手册 + 3 套 Skill + 提示词，其余手册统一归 `127-5`］，彻底摘除全部现役文档过渡期头注，零旧签名/旧版本［含 Skill/Character 版本］/旧 JSON-DSL/旧 `overview_grants`/旧轮询残留）、测试与 482→62 核心 E2E 革命（含 45 黄金 + 7 安全 + 1 共享 Chrome + 9 夜间视觉、Studio Sandbox 真实冒烟测试，以及 `SLIM-20` 平台零硬编码/统一刷新与分页/16 项 `L5` 安全底线回归）、重点补强 `C-07` 与新 `C-10` 回归，解锁 `110-1`。

---

### 7.1 施工顺序与验收口径补正（2026-11-29）

交付项仍是 `113-1` ～ `113-8` 共 8 项，轨道、依赖图与需求图不变；下面只补先后与口径，不新增流程。

1. **`113-3A` 合同与身份先行**（`113-3` 的第一个小 PR，`113-4`/`113-5`/`113-6` 的共同前置）：只加合同与类型、不改行为。内容：铸造并落地唯一 `plugin_uuid`（开工时全仓代码里该标识出现 0 处，而 `113-3` 的权限键和 `113-4` 的分库路径都要用它）、`CallPrincipal`/`EffectClass`、`PluginRefreshPolicy`/统一 `refresh`/`InvalidateTarget`/游标分页类型、`local_access` 声明，以及一页**终态包清单与五条主链定义**（哪些包留、并、删，写进 `docs/system/PACKAGE-BOUNDARIES.md`；各子 PR 对照它验收，`113-8` 只做对账而不是首次定义）。波 0 设计稿：[`113-3A` 合同与身份设计稿](contract-identity-design.md)（落哪些公开类型、删哪些、机械窗口、与 `109-2` 的交叠、合同请求的提法）与[终态包清单与五条主链](end-state-packages.md)。
2. **`113-5` 与 `113-6` 不是整体正交**：`113-6` 里「20 个原生插件适配统一刷新与分页」「工作台改运行期动态目录」「下线 Skill/Character 版本界面」三项，排在 `113-5` 对应部分合入之后；其余仍并行。`113-4` 的外部 MCP 默认同域授权（`BLIND-14`）排在 `113-3` 的 `scope_default` 之后。
3. **并行与拆 PR（用户 2026-11-29 定）**：8 个子项是验收与记账单位，不要求一项一个 PR；按文件归属分线、按依赖分波并行推进，PR 按「能独立合入、合入后 main 保持绿」切，纯删除随到随合、不留开关。线、波、串行卡点与会话安排以[第 113 批「并行执行方案」](../post-anticorruption-roadmap/reference/batches/113.md#batch-113-parallel)为准。
4. **验收口径**：本规范里的「N 处 / N 文件 / N 行」是开工时的盘点参考，不是验收数字，也不为这些数字写测试；验收看行为（对应限制确实没了、`C-01..C-12` 的拒绝还在）。
5. **`specs/` 现行规范同步**：受影响的现行规范（`plugin-platform-v2`、`skill-packs`、`capability-pack`、`state-machine-platform`、`agent-approval`、`shell-page-exceptions`、`action-architecture`、`plugin-equal-standing` 等）随对应子 PR 改写或按 `specs/README.md` 归档，`113-8` 逐份核对状态句，不留与决定 70 相抵的「现行规范」。
6. **波 0 对账后的补充**：资产唯一 UUID 只存引用（取消跨库同提交）、验收证据不分档、内部提示词不展示、创作台空窗，以及「先搬底线、再删旧代码」的顺序与盘点数字校正，见 §5.9。

---

## 验收标准

| 编号 | 对应子项 | 可验证标准 |
| :---: | :---: | :--- |
| **SLIM-01** | `113-1` | 决定 70、本规范（`SLIM-01` ～ `SLIM-20`）、`batches/113.md`、受影响既有批次、5 条 BL 墓碑、双仓 `AGENTS.md`/三大 Skill（全量清理未动子文件签名/版本/旧设置/旧委托残留）/核心手册与评审提示词过渡头注/Studio 提示词（含不干涉原则、平台-插件彻底解耦与 `S01..S22` Manifest 协议、域内跨能力默认放行、跨空间极简与个人空间特例规则及 Studio 重塑方向）、Issue `#1743` 与 `gh-pages` 需求图（含修复 `build_data.py` 决定正则后无环 `layout()`）全部同步通过，且 `pnpm studio:replay` ＋ 隔离 `smoke` 与现行文档门禁全绿。 |
| **SLIM-02** | `113-2` | 经用户确认 diff 裁撤 54+ 废门禁（含 `tooling/versions.json` 及 5 个版本/Schema 校验脚本）、135 份门禁快照、`visual-audit.yml` 与门禁自测/视觉爬虫后，`pnpm health:check` 在 30 秒内通过极简 **8 项真护栏**，`ci.yml` PR 并发压至 7–9 Runner，`.github/workflows/roadmap-board-sync.yml` 保持正常同步，且 `PARALLEL-DEVELOPMENT.md`/`REPOSITORY-HYGIENE.md`/门禁 README 与 `docs/prompts/` 评审提示词同步完成终态重写。 |
| **SLIM-03** | `113-3` | 全栈所有域权限裁决、11 个跨时间业务模块与主体识别（`CallPrincipal` + 唯一 `isDirectHuman()`、单一必填 `EffectClass`、6→1 内部回环网关）100% 经唯一 `UnifiedPermissionService`（`check`/`recordGrant`/`onRevoked`）出入；授权按稳定 `(scope, subjectKey, capability)` 持久化且默认 `permanent` 长期有效（仅显式 `once` 为单次），跨重启/升级/切分支/工作树变动/卸载与清数据卸载后重装绝不清理（清零 10 处卸载清权、15 处人工 TTL 与 14 处环境/哈希/inode 自动作废），10 类自然行为落实行为即授权零二次弹窗；**落地跨空间极简规则**（普通项目默认不跨空间，个人空间通过「空间配置」开关 ＋ 允许空间多选清单统一落库 `UnifiedPermissionService`，废除深藏助理设置的 `assistant.overview_grants` 逐字段矩阵）与 **Skill/Character 修改权限（「谁能修改」默认仅本人或显式授权主体，防未授权乱改）**；放宽不杀在途、手动撤销即时停写（`C-09`），全仓零平行 `*-authority.ts`。求值顺序以 §2.4 `check()` 注释为唯一权威，授权事实只存本服务一处（Prologue 侧不自持久化）；跨空间勾选即长期且双向生效、不再按次询问。 |
| **SLIM-04** | `113-3` | 目录两层极简模型（OS 授权默认永久可读 + 项目每目录独立只读/可读写，删 `SourceKind`/`bound_by` 魔术前缀与 `inode` 撤权）及 `D-20` ～ `D-27`/`D-29`/`D-35`/`D-44`/`D-60` ①③/`J6-01`/`J6-02`/`J8-01`/`J8-02`/`J8-09` 全部行为畅通：人类 UI 点本地可逆 Git/文件/终端/回退免批直行，远端/破坏操作无 24h TTL，pre-commit 失败零锁仓，OAuth 后聊天续话零 `commit_held`，后台满 5 任务改排队不拒单。 同一个目录可被多个项目同时关联（含共用输出目录）并各自设只读/可读写，全仓无「目录已属于另一个项目」类拒绝。 |
| **SLIM-05** | `113-4` | 剩余 6 个遗留插件（`goals`/`feed`/`coding`/`schedule`/`risk`/`inbox`）全部迁出 `molis-work.db` 进 `<partition>/libraries/<plugin_uuid>.db` 并全员启用 `WAL + NORMAL` + 懒打开连接池，彻底删除 `databases.project`/`databases.home` 与双套宿主（仅留唯一 `PartitionPluginHost`，`shelf` 归纯平台服务）；Platform Home 69 存储入口收敛为 4 块内聚存储（`home.db`/`search.db`/`observation.db`/`blobs/`+`security/`+`agent-runtime/`）；完成 Artifact+ProcessItem 合表、6→1 Home CAS（撤 `horizontal/evidence`、Shelf 切 CAS）、4→1 调度表、消灭 160 条动态哈希 `sdk.artifacts.*`，以及消除 `"personal"` 四义碰撞、`local`/`personal` 功能互斥与 `personal-space/` 异形目录（统一 `<Home>/projects/personal/`）。 |
| **SLIM-06** | `113-4` | `B-01` ～ `B-16`（含 `B-04` `host-complete-text` 单次开 `models.db`）与 `D-64` 独占记忆 `<5ms`、观测去重及日常裁判 `n=1` 实测达标；前端首屏与无限分屏仅渲染当前可见 N 格（后台隐藏不预建）、移除对所有 iframe 无条件注入 404 KiB `/desktop/pty-client.js`、构建期 `esbuild`/gzip/brotli 预压缩与指纹资源 `immutable` 强缓存及 `<80KB` 外壳核心词包落地生效。 |
| **SLIM-07** | `113-5` | 100% 删除全仓运行期与安装期签名/Ed25519/发布者公钥/信任分级/吊销体系（16 整文件 + 47 文件剥离 + DROP 2 表 + 10 错误码 + 5 动作 + 4 CLI 命令 + 99 三语词条，仅展示层可选 `official` 标签）；废止双轨执行与 macOS-only Seatbelt（删 `packages/plugin-sandbox` 与 4,232L 重复 `installed-*` 宿主），插件按 `local_access` 权限档位隔离运行，至多 4 个独立 `ExtensionHost` 扩展进程（密钥/DB/权限留 `local-host` 守 `C-02`、全平台一致）；将 `goals` 迁入 `clientFactory`，全员插件 100% 统一按需懒加载 `srcdoc` iframe（无限分屏仅挂可见 N 格，创作台/外部插件共享同一完整前端渲染能力），新 `C-10` 隔离拒绝测试全绿。声明 `local_access` 的插件安装时问一次、同意后长期有效，未持有该授权的插件代码无法直接触达文件与网络（有拒绝测试）；`official` 与官方 UUID 只认自带清单，外来包撞上已装插件身份且内容不同时问一次替换、重装同一份包不问（有测试）；扩展进程崩溃自动重启（§3.2 ③、§3.4）。 |
| **SLIM-08** | `113-5` | 彻底取消插件、Skill 与 Character（角色）的版本号体系（插件删 SemVer/升降级/回滚、`upgrades[]`、`sameJson`、8 升级文件、运行时 `output_schema` 校验、938 处 `additionalProperties: false`、动作 `@1` 后缀与严格 `schema_version` 拒读；**Skill 与 Character 永远只留用最新版、保存即生效**，彻底拆除 `modules/characters/` 多版本发布/历史版/回退/Artifact 定版/「本项目第 N 版 · 原件第 M 版」双版本号、前端角色版本切换 UI、Skill 递增整数版与保留版号链，以及 Prologue `skill/`/`character/` `id@version` 强制版号，防乱改统一交由 `UnifiedPermissionService`「谁能修改」控制）；全链路插件 6 套标识坍缩为唯一 `plugin_uuid`；允许同名插件与同名动作共存，`CapabilityRegistry` 按 `(plugin_uuid, capability_id, project_id)` 建键、清零 14 处 `found !== "one"` 硬失败、`find-capabilities` 取消 8 条截断完整返回 `{ plugin_uuid, name, official, summary, capabilities }` 交 AI 判断；提供可选轻量迁移工具包供声明 `supersedes: <旧 uuid>` 的新插件自行导入旧分库数据并可选继承旧权限（旧库留作备份）；同步落地 `D-08` 六阶段、修通 `BL-245`/`BL-sandbox-schema-required`/`BL-plugin-id-length-limit`（`BL-128` 仅留构建期警告）与删除 `regenerable_demo` 特殊项目种姓。已声明字段的类型与必填检查不变。 判断规则同样无草稿/发布双轨：保存后下一次判断即用新内容，全仓无「已发布版本不可变」「只能删草稿」类拒绝。 |
| **SLIM-09** | `113-5` | 双套出站 MCP Client 合一为唯一引擎与单表（删 4 份出站 MCP JSON 与重复 `stdio` 启动器）、删空壳 `ConnectorHost` 并收拢 82 个 `connector-*.ts` 为 5–8 个模块、删僵尸 `ConnectorAuthKind` 并合并 OAuth Device Code、废除 581L 自研多生态包管理器改探测复用本机 CLI（4→1 `resolveLocalExecutable`）、AnySearch 降为标准 `WebSearchDriver`（删单查 `:memory:` SQLite + SEL）、删 `knowledge.db` 第二套 FTS5 并入 `search.db`、压缩 `memory.db` 9→≤3 表、合并官方 Skill 目录（`plugins/content` + `packages/system-skills`）与 4 个官方集成包。 |
| **SLIM-10** | `113-6` | 跨场景 12 类用户自有资产（`D-16`）全部实现一步直存秒生效＋撤销 Toast；11 处 `window.confirm` 与全屏 `inert` 归零；10+ 处付费 LLM 后快照弃果、20 插件高频缺陷（`pages` `/` 偷删字、`feed` 永久墓碑、`quota.ts:5` 硬断言、`risk` 仅搜 `goal`、`diff` 拒同项双目录等）、`ACC-01`/`02`、`DSK-16`/`20`、`AH-25`（跨协议切模型 + `prompt_cache`）、`D-11` Shelf `copy_out` 与跨项目引用、`D-19` 手贴内网 URL 与去 `dns.google` 卡顿、`D-58` ①②④、`D-60` ②④、`D-61` 与 `D-63` `GATEWAY_TOOLS.direct` 全部验证通过。 |
| **SLIM-11** | `113-6` | 根治 `?desktop=1`（删 17 文件穿透、全页正则改 `href` 与首屏 `location.replace` 重载）；9 套内置组件/表面注册表收口为「插件目录 + 平台表面注册表」（单侧栏 4→2 传输、砍半 `shell-page-exceptions` 至 ≤10）；两套平行项目首页引擎二合一为单一声明式布局首页（撤 `home-pages.db`）；5 套聊天管线共用 1 套 `molisComposer` + 1 套 `EventSource` SSE + 1 套压缩附件 + 1 套服务端 `renderRichText`；7+ 层设置收口为 `Device`/`Home`/`Project` 3 层并废 `/capabilities` 双根与 302 弹跳；`image-api`/`typesafe` 并入统一 `ModelProviderRecord`（原生支持 Ollama 无密钥）；7 套对象引用收口为唯一 `EntityRef`、`runtime_context_bindings` 直加 `project_id`、精简 `home-restore` 为 ~350L 轻量热备/APFS 克隆（`D-57`）。 |
| **SLIM-12** | `113-6` | 严守 5 项用户保留边界中的产品交互约定：`D-13` B ＋ 跨空间极简规则（普通项目默认不跨空间；个人空间默认盲，在**个人空间的「空间配置」**下提供显式「允许跨空间使用」开关 ＋ 允许使用的空间多选清单［含可选涵盖全部个人项目］，取代原深藏于助理设置页的逐项目 × 逐字段 `assistant.overview_grants` 矩阵，修复 `AST-29` 历史抹除，已勾选空间的摘要与正文长期可读、不再按次询问，且被勾选空间内可用个人空间的技能/角色/记忆/已连服务）与 `D-40` B（**完整保留首次启动多步向导与桌面端二进制全屏更新确认页本体**，并交付新建项目就地秒建＋空闲 `⌘Q` 免弹＋轻量菜单栏托盘状态速览）。 |
| **SLIM-13** | `113-7` | 上游 `molis-prologue` 完成全 29 模块＋双 Rust Crates 松绑、整删 19 (+4 P1) 个死文件与 12 项 P0 去过度分类（含 `B-17` ～ `B-22`、`D-15`/`D-19`/`D-20`/`D-22`/`D-31`/`D-32`/`D-36`/`D-46` ～ `D-53`/`D-59`/`D-62` ～ `D-64`、窗口 A1/A3、删除 A4 过激熔断、撤销 `D-04` 原子插件升级与 `D-48` `packVersion`、彻底去除 `skill/` 与 `character/` 的版本号/`id@version`/草稿与发布版锁改为只留用最新版［修改权归消费 App 权限层］、`PS-01`..`PS-16` 消除 6 套策略网格/`EffectKind` 5→3/`AgentMode` 4→2/去 3 档 `workspace` 模式/删 `node-headless.ts`/统一 SQLite WAL/同步 Rust 合同/`memory/` 双表合一/删 `intervene.ts` 与 `acknowledge-inputs` 25 死枚举），且 `effect-policy` 审批默认永不过期（`Infinity`）、支持持久化长期授权与重启恢复、Node/Tauri `roots`/`network`/`sandbox` 持久化恢复、`PluginInstaller.disable/uninstall` 绝不清用户授权、出网传输自动继承 `HTTPS_PROXY`/`NO_PROXY`/`NODE_EXTRA_CA_CERTS` 且 OpenAI `max_completion_tokens`/Anthropic `budget_tokens`/0 字节断流重试（`BLIND-17`/`BLIND-19`）全部打通；经用户确认上游具名提交后在 Molis Work 完成唯一一次 `vendor/prologue-sdk/` 换包（`91-2` 零重复换包）并完成 Prologue CI 瘦身，且双仓 `PROLOGUE-AI.md`/`skills/molis-prologue-ai/SKILL.md`/`docs/embedding-desktop.md`/`docs/product/requirements.md` 与受改动 SDK 模块 README 同步完成终态重写。 |
| **SLIM-14** | `113-8` | 休眠升级连续性引擎、全仓版本注解与签名死码彻底清零：整删 22 个休眠 Home/SQLite/带版本文件升级连续性生产文件（3,424L）、`sqlite-baseline.ts` `:memory:` DDL 比对、~25 个重型 `home-restore` 日志文件（2,400L）、全仓 2,270 处 `/* @version */` 注解、24 份 `specs/archive/upgrade-continuity/` 与 `S-upgrade-*` 与升级连续性相关待办文档（1,534L）、11 份纯签名 `S-*.md` + 38 份伪安全 `S-*.md`、50 份版本/升级测试（10,374L）+ 24 份签名测试（5,507L）+ ~27 份重型恢复测试（4,200L），仅保留 ~250L 最小 `C-12` 护栏（单 Home 写锁 + `CREATE TABLE IF NOT EXISTS` + 同步多端冲突出口）。 |
| **SLIM-15** | `113-8` / `113.1` | Zero Dead Code 与全仓文档/Skill 终态闭环总验通过（无废弃权限/限制/签名/升级死文件、旧 Studio 4.14MB 回放夹具与 7 项新识别死文件归零、4 个退役插件残余目录与 `ending-review.js` 死引归零、`agent-host/src/adapters/` 压减 ≥40%、废弃错误码与三语死键归零；**现役核心文档过渡头注全部摘除，受影响手册、评审提示词、受改动包 `README.md` 与全部 3 套英文 Skill［`skills/molis-plugin-dev/`、`skills/molis-design-ui/`、`skills/molis-prologue-ai/`］对齐终态零旧规残留，按决定 87 其余手册于 `127-5` 统一转英文单份**）；482 E2E 收敛为经决定 87 `A4-1` 正式追认的 **62 条核心 E2E**（45 黄金 + 7 Bucket 2A 安全 + 1 共享 Chrome + 9 夜间视觉，复用 Chrome 且零 `≥500ms` `sleep`），196 碎片权限测试收敛为 10–15 统一矩阵单测，`full-suite.yml` 压至 **14 分片**（Linux 安全分片按 `A4-2` 强制 Chrome 硬前置检查 + `--fail-on-all-skipped`）。`specs/` 下受影响的现行规范已改写或归档（§7.1 ⑤）。 |
| **SLIM-16** | `113-8` / `113.1` | 全部 12 条 Bucket C 硬安全底线测试（含重点补强后的 `C-07` 真实 PID/钥匙串/急停回归与重写后的 `C-10` 统一单扩展进程 + `srcdoc` 隔离 + 分区库边界 + 手动停用断权回归）、**全仓包边界/调用链/调用关系零特例终审**（无循环依赖、无逆向跨层、无第二套平行主链、历史边界白名单豁免尽量清零，且 `ARCHITECTURE.md` / `PACKAGE-BOUNDARIES.md` / `CALL-CHAINS.md` / `SSOT-MATRIX.md` 与实际代码 100% 对账一致）、极简 **8 项 `pnpm health:check`**、`pnpm boundary:check`、`pnpm test:security`、`pnpm test:contracts`、新 Studio Isolated Test Sandbox 真实冒烟测试与 14 分片 `full-suite` 全绿，正式解锁 `110-1`（全员独立分库统一同步/推送链）。 |
| **SLIM-17** | `113-5` / `113-6` / `113-8` | **不干涉原则（Non-Interference Principle）与 Plugin Studio 重塑为特化 Coding Agent**：全栈清零核心越权干涉（Cat A `A-01..70` 含零全局 DOM 劫持、零 `offersSources: !framed`、数字开头 UUID 路由、零 `refuseSharedTextPrefix`、放行 GraphQL/RPC `query`、拆除 `A-30` 后台状态查询 `cost === 'none'` 吊销停插件与 200ms 轮询器、放行标准 SQLite/gzip/3xx/自托管/非 Anthropic Thinking、清 6 处额外付费 AI/生图弃果门与沙箱 7 反模式；Cat B `BP-01..364` 与 `BM-01..1346` 含 `BM-1166`/`BM-1117`/`BM-227`/`252`/`BM-857`/`858`/`BM-720`/`BM-526` 及 7 项新死文件），仅强制守卫 Bucket C `C-01..C-12`；旧 129 文件 14,496L + 4.14MB 刚性 Studio 审讯机（`STUDIO-01..STUDIO-24`）/11 组件 JSON 树/380 份锁死回放引擎彻底退场，新 Plugin Studio 三支柱（复用 Prologue 循环直写标准 `PluginDefinition` TS/HTML/CSS 的特化 Coding Agent、`PluginStudioAdvancedSettings` 可编辑开发标准注入 Builder System Prompt、临时分库 + `ExtensionHost` + 实时 `srcdoc` 预览的 Isolated Test Sandbox 且一键安装按钮始终可用）实测通过。 |
| **SLIM-18** | `113-3` / `113-5` / `113-7` | **作用域内跨能力默认放行（`via: "scope_default"`）＋ 跨空间极简模型**：`UnifiedPermissionService` 与 Prologue 4 级策略 Port 全面落地作用域内默认放行——同分区已启用插件互调（动作/产物/场景/端口连线/连接器/目录）、插件调用平台服务、Coding/项目 Agent 与插件调用已启用技能/知识/已连 MCP、子代理/工作流/定时任务/Fork 完整继承父级已授权工具/网络/记忆/挂卷与 `UiTarget`、`run-script`/`invoke-skill` 透传 `onAwaiting` 且不双门拦截，全部在零二次弹窗、零 `consumes`/微权限白名单下直接通过（清零 Work `XC-W01..W50` 与 Prologue `XC-P01..P28`，含删除 `effect-policy/core/rules.ts` 禁通配放行硬拒与修 `tauri.ts:525` `beforeDispatch` 首轮崩溃），同时坚守「普通项目空间默认隔离不跨空间、仅个人空间可在空间配置中显式开关勾选允许使用的空间」，Bucket C `C-02/03/04/05/06/07/08/09/11` 与 `D-13` B 个人空间隔离 100% 硬守零降级。 |
| **SLIM-19** | `113-4` / `113-5` / `113-6` / `113-7` / `113-8` | **终检全端补盲收口（`BLIND-01` ～ `BLIND-28`）**：① **已登录不锁本机（登录仍为必需，`BLIND-09` 免登录方案已撤回）**：已登录用户离线或云端令牌过期绝不触发 `leaveOldPage()` 锁死本机 SQLite、只暂停同步并温和提示，且 `focus` 鉴权节流（`BLIND-10`，守 `C-11` 多账号目录隔离）；② **企业代理/自签 CA ＋ 本机与推理模型全贯通**：Desktop login shell 代理/CA 白名单与系统代理、`prologue-node.ts` 与 Prologue `node-outbound.ts` `HTTPS_PROXY`/`NODE_EXTRA_CA_CERTS`（守 `C-04`）、Ollama/LM Studio/Gemini 模板与空 Key `replaceAll` 乱码修复+轻量探针、OpenAI `max_completion_tokens`/OpenRouter `reasoning_details`/Anthropic `budget_tokens`/0 字节断流 `retryable: true` 全打通（`BLIND-02`/`17`/`18`/`19`）；③ **Desktop 壳稳定性与交互**：`local-host` 落盘轮转日志替代 `Stdio::null()`、WebView 缩放（`⌘+`/`⌘-`/`⌘0`）与窗口几何持久化、按 `MOLIS_WORK_HOME` 单实例锁、校验后放行 `mailto:` 与异步 `.spawn()`、Dock 最小化/全屏关窗修复、原生文件选择器与 Rust 3→1 HTTP 栈（`BLIND-01`/`03..08`）；④ **零摩擦引导（严守 `D-40` B 本体）、CLI/MCP 与工作台 UX**：引导模型页取消强探活与硬锁 `thinking`/`prompt_cache: 'off'` 并迁移 `draftWords` 脱离 `grantText`、`plugin-cli` 收拢 4 命令、外部 MCP 恢复 `workspace_default` 与自动解析、修复 `assistant-attachments.ts` macOS WKWebView 空 MIME 拒收与 5MB/400KB/HEIC 摩擦、补齐 `⌘K` 跨项目直达跳转（不越 `D-13` B 边界）与 `srcdoc` `MessagePort` 高亮、修 `srcdoc` `userActivation` 跨帧凭证与消 1.5s 轮询（`BLIND-13..16`/`20..23`）；⑤ **`113-5` 服务端 UUID 兼容与代码膨胀清零**：Rust `server/src/sync/protocol.rs`、`server/src/im/subjects.ts` 与 `signed-role-installations.ts` 完整兼容 `plugin_uuid` 零崩溃（`BLIND-11`/`12`/`24`），本机接续脱离 Goals 后，`apps/server/` 可继续启动本机服务，`server/` 提供云同步与团队讨论，项目讨论前端并入统一聊天底座，生产启动解耦 `horizontal/evaluation`，开发态 `/__ui/catalog` 剥离出生产包，修 `automation-recommendations.ts` 多文档插件硬拒并合并单消费者微包（`BLIND-25..28`）。 另含 §5.8 `SUP-01` ～ `SUP-11` 代码复查补漏：11 处逐条拆除，且单机保存不因版本比对失败。 |
| **SLIM-20** | `113-1` / `113-4` / `113-5` / `113-6` / `113-8` | **平台-插件彻底解耦、刷新与业务限额下放及全场景 Manifest 协议（`S01..S22`）**：① 全部 **22 个**平台聚合与协作场景（`S01..S22`）均具备可序列化 Opt-In Manifest 声明与标准插件接口，官方、自造、创作台与第三方插件 100% 平权参与（未声明即零参与、零唤醒、零副作用）；② **刷新主权归插件**：统一 `refresh` 动作（`PluginRefreshInput`/`Output`）、声明式 `PluginRefreshPolicy`（定时、可见、焦点、订阅事件与可选动作）、`host.onRefresh`、精准作用域 `services.ui.invalidate(InvalidateTarget)`、专用 `molis-work:view-refresh` 事件、单条 leader-elected 复用 SSE 与 `(plugin_uuid, partition_id, revision)` 预计算切片缓存落地生效，首页（含声明式布局页）、总览、搜索、主线与插件帧均零盲轮询、零 `freshMs = 3_000`、零全局广播风暴、零生成页刷新失聪、零 `system.shelf` 私有转发、零非必需 `location.reload()` 与零平台自设的业务轮询（清零 `RF-01..RF-57` / `GAP-1..GAP-8`）；③ **业务限额主权归插件**：平台提供统一游标分页、二进制流式与 `BlobHandle` 旁路原语，按原盘点的 241 项 `L1..L4` 逐项核对，清除平台强加的业务条数/长度/载荷/速率硬顶与静默截断（含 `OVERVIEW_ROW_LIMIT=500`、`overview_subjects=5`、搜索 `32K/400`、`MAX_ENTRIES=200/MAX_VIEWS=32`、`FRAMED_AREA_LIMIT=4`、`DUE_ENTRY_LIMIT=1_000`、导出 `5_000` 行/`2 MiB`、沙箱 `256 KiB`/`512 KiB`/`1_000` 行/`3s` SQL/`60s` CPU 不平权与 `100 MB` 客户端同步硬锁）。首次按需挂载可见框，按 D17 保留已打开的隐藏框，不设四帧上限。首页首屏等待 3 秒和 4 路并发读取按资源参数验收。**16 项 `L5-01..L5-16` 真物理/DoS 安全底线全部保留**；④ **清零平台硬编码与私有钩子（`C1..C11` + G1 74 处真耦合）**：11 个 1-of-20 编译期私有注册钩子、SSR 静态 `PLUGIN_TAB_ICON`/`PLUGIN_MANIFEST_IDS` 表、`PLUGIN_OFFERS`/`image-api`/`INTEGRATION_DRIVERS` 垄断、51 EN / 28 ZH 语言包点名插件、`agent-validation.ts:48` 与 `modules/local-collab/src/continuity/` 对 Goals 的专用协议全部清零或升格为通用 Manifest 协议，并同步写入双仓 `AGENTS.md`、`DEVELOPMENT-REQUIREMENTS.md`、`skills/molis-plugin-dev/` 与 Plugin Studio `Advanced Settings`。 |
