# 全仓体验瘦身、插件大一统、统一长期权限服务层与防线前移总规范

状态：在做的（2026-11-28 决定 70 批准并经大一统终审修订，随第 113 批实施）

本规范是 Molis Work 与上游 Molis Prologue 双仓全量瘦身、插件彻底大一统、默认长期统一权限服务层收口、双仓 41 项高价值 P0 不必要区分清零、开发规范防线前移、Zero Dead Code 清零与测试/门禁/CI 提速的持久化单一事实来源，由路线书[决定 70](../post-anticorruption-roadmap/reference/decisions.md#decision-70)确立，并通过[第 113 批](../post-anticorruption-roadmap/reference/batches/113.md)（`113-1` ～ `113-8`）分步实施。上游 `molis-prologue` 的逐模块施工明细（含 163 项松绑与 12 项 P0 去分类）由上游仓库 `docs/slices/slimming-batch-113.md` 承接。

---

## 一、产品总纲、核心铁律、保留边界与 12 条硬安全底线

### 1.1 四大产品原则与十大核心铁律

**四大终极目标**：① **更好用、更易用**；② **限制更少（只守 12 条真安全底线，坚持不干涉原则）**；③ **插件、权限与平台架构彻底大一统**；④ **运行与 CI 全面提速**。

| # | 铁律名称 | 刚性执行标准 |
| :---: | :--- | :--- |
| **1** | **只守 12 条真安全底线（Bucket C `C-01` ～ `C-12`）** | 运行期硬拦截、`403`/`409` 阻断、`SIGKILL` 强杀、前置弹窗与只读锁**只能服务于 Bucket C 12 条硬安全底线或防真实不可逆外部损毁**；其余无意义运行期限制、机械强杀、单机 CAS、必填理由、人工冷却/TTL、审美/格式拒存与冗长确认流一律彻底拆除或大幅放宽。 |
| **2** | **不干涉原则（Non-Interference Principle · 不越俎代庖）** | ① **平台不干涉插件的使用过程、行为、决定与表现**：在 Bucket C `C-01..C-12` 与 `UnifiedPermissionService` 之外，严禁在运行期或加载期对插件实施“自以为是”的审查、改写、截断、强杀或拒载（如自动注入全局 DOM/焦点劫持脚本、审美/配色/文案/三语全等硬拒、禁 `query` 发 GraphQL `POST`/调模型/写缓存、封杀标准 SQLite `VIEW`/`TRIGGER`/FTS5/CTE/BLOB、64MB 堆/1,000 行/3s 事务/16KB 事件微限额强杀、付费 AI 后因元信息微动弃果、或内置与外部插件不平权分叉）；② **插件与平台模块不替用户做判断**：忠实执行用户明确意图，不拒存草稿、不阻断主动编辑/归档/删除/恢复/重开终态记录、不强迫填写理由或走冗余确认、不以单人 CAS 阻塞保存、不静默删改截断内容或隐藏用户入口；③ **质量标准只走「软指引 ＋ 用户可配（Advanced Settings）＋ 沙箱自测」**，绝不演化为静默运行期硬拦截。 |
| **3** | **防线左移（Shift-Left · L1 / L2 / L3 分层）** | **L1（真安全底线 `C-01..C-12`）** 运行期绝对硬强制；**L2（工程质量与规范）**——代码质量、SQL 索引与分页、长耗时 `AbortSignal` 协作取消、外观语义令牌、自愿状态机整洁性、跨动作引用、单测与多语覆盖——全部前移至双仓 `AGENTS.md`、`docs/system/DEVELOPMENT-REQUIREMENTS.md`、`skills/molis-plugin-dev/`、`skills/molis-design-ui/`、`skills/molis-prologue-ai/`、Plugin Studio **Advanced Settings** 提示词注入与隔离沙箱自测，绝不转嫁为终端用户运行期强杀或拒存；**L3（用户体验与自由度）**——日常工作流默认宽松顺滑放开＋即时生效＋一键撤销 / 温和事后提醒。 |
| **4** | **运行期限制三问准入门槛** | 任何 PR 只要想在运行期新增一条拦截报错、强杀超时、确认弹窗、只读锁、冷却死区或拒存/拒装规则，作者与评审必须书面通过三问，**任一不成立即驳回**：① 是否直接守住 `C-01..C-12` 真安全底线之一，或防范真实不可逆外部损毁？② 能否前移到开发规范、插件/设计 Skill、创作台 Advanced Settings 提示词指引或构建期非阻断告警？③ 能否改为「默认宽松放开＋即时生效＋一键撤销/温和提醒」，或经 `UnifiedPermissionService` 原地长期记住？ |
| **5** | **默认长期授权 ＋ 域内跨能力默认有权 ＋ 行为即授权 ＋ 跨时间收口 `UnifiedPermissionService` ＋ 目录两层模型** | ① 本机经操作系统授权的目录默认可访问（仅守 `C-03`），项目内每目录只设轻量化「只读 / 可读写」两档开关；② 全栈 **22 套**碎片权限与 Prologue **12 处**权限门收口为唯一 `UnifiedPermissionService`；③ 一切授权按稳定 `(scope, subjectKey, capability)`（插件键 `plugin:<plugin_uuid>`）持久化存储，寿命仅二元——**默认 `permanent`（长期有效：跨重启、升级、切分支、工作树变动、卸载与清数据卸载后再重装均绝不清理，仅用户手动撤销失效）** 与显式 **`once`（仅本次）**，清零 10 处卸载清权、15 处人工 TTL 与 14 处环境/哈希/inode 自动作废；④ **作用域内跨能力默认放行（`via: "scope_default"`）**：只要调用方与目标插件/工具/场景/技能/连接器/已连 MCP 同属同一已启用分区或继承自合法父作用域，只读与本地写一律按调用方既有权限直接放行（彻底消除 4 层跨插件门、25+ 微权限、自用围栏与子代理静默清零，仅对 Bucket C `C-02..C-09`/`C-11` 及 `D-13` B 设门）；⑤ 收口 10 类 **行为即授权（`origin: "action_as_grant"`）** 消除 18 处多余弹窗；⑥ 11 个跨时间业务模块清除私有权限表/快照/TTL，仅经薄三口（`check` / `recordGrant` / `onRevoked`）接入，对业务逻辑最小干扰。严禁在外部私建平行 `*-authority.ts` / `*-policy.ts` / `*-grants.ts`。 |
| **6** | **插件彻底大一统（1 套逻辑、0 特殊分叉、仅展示层可选 `official` 标签）＋ 创作台特化 Coding Agent** | ① **100% 删除运行期/安装期签名、Ed25519、发布者公钥、信任分级与吊销体系**（签名属未来插件市场独立服务；运行时 0 处按官方/签名写分叉，仅展示层允许可选 `official?: true` 标签）；② **全员独立分库（撤销原 `D-65` 并表！）**：全部有状态插件统一使用 `<partition>/libraries/<plugin_uuid>.db` + `WAL + NORMAL` + 懒打开连接池，将剩余 6 个遗留插件（`goals`/`feed`/`coding`/`schedule`/`risk`/`inbox`）迁出 `molis-work.db`，彻底删除 `databases.project`/`databases.home` 与双套宿主，仅留唯一 `PartitionPluginHost`；③ **统一单扩展进程（A1，VS Code `ExtensionHost` 模式）**：废止双轨执行与原 `D-67` 内置同进程特例，所有插件跑在同 **1 个**独立扩展进程（密钥/DB/权限全留 `local-host` 守 `C-02`、~50MB 固定开销、全平台一致），删 `packages/plugin-sandbox` macOS-only Seatbelt 与 4,232L 重复 `installed-*` 宿主；④ **统一按需懒加载 `srcdoc` iframe（A2，废止原 `D-66` 双轨！）**：将 `goals` 迁入 `clientFactory`，全员统一 `srcdoc` iframe，支持无限分屏仅挂载当前可见 N 格（后台隐藏不预建），创作台/外部插件共享同一完整前端渲染能力；⑤ **Plugin Studio 彻底重塑为「特殊形态的 Coding Agent」**：废除 129 文件 14,496L + 4.14MB 封闭 JSON-DSL 审讯机与 11 组件树，改为「复用 Prologue 循环直写标准 `PluginDefinition` TS/HTML/CSS ＋ 用户可配 **Advanced Settings** 注入 Prompt ＋ **Isolated Test Sandbox** 实时预览与随时一键安装」。 |
| **7** | **零插件版本与冗余 Schema 校验 ＋ 唯一 UUID 身份 ＋ 同名交 AI 判断 ＋ 可选轻量迁移工具** | ① 取消插件版本号体系（SemVer/升降级/回滚状态机、`upgrades[]`、`sameJson`），删 8 个插件升级文件 + 22 个休眠 Home/SQLite 升级连续性文件 + 重型 `home-restore` 日志引擎（精简为 ~350L 热备/APFS 克隆）+ `tooling/versions.json`/5 版本脚本/2,270 处 `/* @version */` + 运行时 `output_schema`/938 处 `additionalProperties: false`/`@1` 后缀，仅留 ~250L 最小 `C-12` 护栏（保留 `D-40` B 桌面二进制更新确认页）；② 6 套插件标识坍缩为唯一 **`plugin_uuid`**，允许插件同名；③ 同名插件与同名动作**绝不报错截断**，修掉 `CapabilityRegistry` 漏 `provider_id` 与 14 处 `found !== "one"`，`find-capabilities` 完整返回 `{ plugin_uuid, name, official, summary, capabilities }` 交 AI 结合上下文判断；④ **升级 = 新插件**：普通插件零版本、零迁移代码；仅当新插件（新 UUID）主动声明 `supersedes: <旧 uuid>` 时，平台提供轻量可选数据迁移工具包（受控只读旧插件分库/文件 + 可选一键继承旧权限），由新插件自行一次性导入，旧库不动留作天然备份。 |
| **8** | **消除双仓不必要分类与平行管线（41 项高价值 P0 全整合）** | 严禁为同一职责叠设平行分类、多套存储、重复注册表或空壳包装层；新增分类或模式前必须证明其对应真实 Bucket C 安全底线或物理协议差异。本批同步整合双仓 **41 项高价值 P0 不必要区分**（29 项 Work + 12 项 Prologue，及协同 P1），一次性消除 Home 69 存储碎片、双套首页/MCP/FTS5、5 套聊天管线、7+ 层设置、`?desktop=1`、Artifact/ProcessItem 同构双分、6 套 CAS、7 套引用、160 条动态哈希动作与 Prologue 6 套策略网格/双表记忆等结构债。 |
| **9** | **裁撤即零死代码 + 测试准入三不写（Zero Dead Code）** | 凡拆除或松绑的限制、签名、版本升级引擎、刚性 Studio 审讯机、多余分类与冗余流程，**严禁保留关闭开关、注释块、`if (false)` 或空转胶水**；同一批次/PR 内连根删净对应业务死代码、废弃适配胶水、废弃错误码、孤儿三语词条、伪安全/签名/升级 `S-*.md`、形式主义门禁与锁限旧测试。测试与门禁执行「三不写」：① 不写源码/文档/注释正则、机械行数/语句数计数或一次性收口清单测试/门禁；② 不写整句中文文案与整段 HTML/CSS 字符串硬锁；③ 不写 1–2 用例碎片微文件、不把非 Bucket C 业务摩擦塞进 `S-*`/`test:security`，核心 `.e2e.test.ts` 必文件级 `before()` 复用单个 Chrome 且零 `≥500ms` 硬 `sleep`。 |
| **10** | **精准排期：`109` 之后立刻执行第 `113` 批** | 严守 `D-54` 绝不打断在途 `109-2`/`109-3`；在 **`109` 完成后、`110` 开工前**插入第 `113` 批（`109 → 113 → 110 → 111 → 91/104/105 → 43..90 → REL → SRV`）。其中 `113-1`（纯文档/决定 70/规范与 Skill 前移/需求图同步）零等待立即先行，与 `109` 零代码冲突；`113-2` 先行解绑形式主义门禁后再推进业务瘦身。 |

### 1.2 严守的 5 项用户保留边界与工作流留用裁决（100% 忠实执行）

| 拍板 | 严守边界（不得越权改动） | 协同落法与防偏硬裁决 |
| :---: | :--- | :--- |
| **`D-12`** | **保留第 `111` 批（UPP 星型版本化 Push）与 `69`/`70` 批核心规格原案**。 | `111-1`/`111-2` 全部推送语义（不预记三步、确定性 ID、`push_superseded` 全留本机+只同步最新 1 版、>256 KiB Blob Handle 分片、CAS GC 保护、全业务插件声明）原样保留；**因撤销原 `D-65` 并表、全部有状态插件在 `113-4` 统一为独立分库 `<partition>/libraries/<plugin_uuid>.db`**，`110-2` 零唤醒发现与 `111-1` 跨库原子推送对全部插件走完全相同的 1 条代码路径（消除内置 2 库 / 第三方 3 库双轨分裂！）。 |
| **`D-13` (B)** | **个人助理默认仍看不见各项目**；仅在设置页加一键总开关「允许个人助理读我全部个人项目（含新建项目）的摘要」，**读正文仍按次弹窗询问**。 | 严格落地该审慎 B 方案；同步拆除隐蔽缺陷 `AST-29`（切换总览字段时抹空整段历史对话），确保总开关仅约束后续读取、不毁历史。 |
| **`D-40` (B)** | **严格保留首次启动多步引导向导与桌面端二进制应用全屏更新确认页本体**；仅改三项：**新建项目就地秒建 ＋ 空闲按 `⌘Q` 直接退出不弹窗 ＋ 补回轻量菜单栏托盘状态速览**。 | **显式废止/驳回二轮工作台审查 `WB-19` 中「更新改顶部轻条」子句！** 任何实施 PR 不得删除或降级桌面端二进制全屏更新确认页与首跑多步向导本体（删除升级引擎时**仅删**数据库维护页 `upgrade-opening.ts` 与 `home-rollback.ts`）；仅落地 `WB-19` 中的就地秒建项目（去建项强勾 `user_confirmed`）、去掉 `OwnedIdle` 空闲 `⌘Q` `NSAlert`、修复首页待办 `openItem: () => {}` 空函数与删除 160ms 人为延迟。 |
| **`D-54`** | **绝不打断在途 `109-2` / `109-3`**；合入后再进入代码瘦身。 | `113-1` 仅触文档、路线书、规范、Skill 与 Studio 提示词，与 `109` 零文件重叠；`113-2` ～ `113-8` 严格排在 `109-1` ～ `109-3` 全部合入之后，并在 `113-3` 顺接复核 `109-2` 迁入 `plugins/native/git/` 后的 Git 并发写锁与 `git_head_sha`。 |
| **`D-62`（协同 `91`）** | **`D-62`（真 SSE/缓存/Coding 压缩）与第 `91` 批及 Prologue 无重复协同**；`D-55` M1 解绑慢审 OAuth；`D-56` `SRV-1..8` 排在个人主力打磨后（决定 24）。 | **`113-7`** 完成上游 `molis-prologue` 唯一一次 `vendor/prologue-sdk/` 换包（吃进 `#142..#146`、窗口 A1/A3、12 项 P0 去分类与长期权限能力、删除 A4 过激熔断器）；**`113-6`** 修通 `AH-25` 跨协议切模型并默认启用已验证模板 `prompt_cache: "best-effort"`；**`91-2..4`** 零重复换包，专攻 60 FPS SSE、首轮 Prompt 4–8K 与废 Coding 40%/60% 永久摘要锁（改 75%–80% + `compaction-checkpoint`）。 |
| **保留 `roadmap-board-sync.yml`** | **明确保留 `.github/workflows/roadmap-board-sync.yml`** 维系 Issue `#1743` 与在线需求图同步。 | 显式覆盖测试/门禁二轮审查原删除建议；Molis Work 保留 4 份工作流（`ci.yml`、`full-suite.yml`、`release-macos.yml`、`roadmap-board-sync.yml`），仅在 `113-2` 删除 `visual-audit.yml`。 |

### 1.3 零妥协的 12 条硬安全底线（Bucket C 标准编号 `C-01` ～ `C-12`）

以下 12 条构成双仓不可配掉、不可插件绕过的硬安全笼子，在全部瘦身与大一统改造中 **100% 保持原力**（全仓统一采用此规范编号 `C-01` ～ `C-12`）：

| 编号 | 硬安全底线 | 必须守住的刚性语义（与解除的误伤界限） |
| :---: | :--- | :--- |
| **`C-01`** | **回环监听、Origin/CSRF 与点击劫持防护** | `127.0.0.1` 绑定、Host/Origin 校验、CSRF 防护、IPC 首次 HMAC 鉴权防恶意网页远程接管（仅删本机 30 分钟强制 403、8 小时强断流与 500ms 吞点死区）。 |
| **`C-02`** | **密钥与凭据全程隔离** | API Key / OAuth Token / 原生凭据永不进 JS 域、插件扩展进程内存、模型上下文、前端、日志、记忆与未加密云同步；取消即清飞行中 `useTokens`；剪贴板跳过密码管理器；统一 CAS 支持 `sealed: true` AEAD。 |
| **`C-03`** | **路径穿越与真敏感目录红线** | `realpath`/`O_NOFOLLOW` 硬拦 `../` 与软链逃逸；硬保 `~/.ssh`、真私钥（非 `.pub`）、真实 `.env`（非 `.env.example`）、`.git` 对象库与系统关键目录（`rm -rf /`）；外链禁 `javascript:`/`data:`/`vbscript:`（放行 `mailto:`/`vscode://`/`obsidian://`/`slack://`）。 |
| **`C-04`** | **AI 与插件 SSRF 防护** | 硬拦云元数据 `169.254.169.254` 与未授权内网探测，跨 Host 重定向剥 `Authorization`/`Cookie`（区分发起者：放行用户亲手粘贴的内网/本地 URL 与用户自配局域网 Ollama/MCP）。 |
| **`C-05`** | **指令与不可信数据分层、防注入与防 XSS** | 模型永不自批入库、永不从输入读 `actor_id`（统一宿主签发 `CallPrincipal` + 唯一 `isDirectHuman()`）；HTML 渲染统一走服务端 `renderRichText` / `escapeHtml` 取代荒谬的标点/正文正则封杀。 |
| **`C-06`** | **命令执行 `shell: false`、防 PATH 劫持与注入环境净化** | 禁用 shell 拼接，硬拦 `LD_*`/`DYLD_*`/`NODE_OPTIONS`/`*_SECRET` 与 `.`/相对 `PATH`（停止误杀 `CLAUDE*`/`CODEX_*`/`PNPM_*`/`NODE_EXTRA_CA_CERTS`/`RUST_LOG` 等正常研发变量）；统一 `resolveLocalExecutable()` 与单一 MCP `stdio` 启动器集中收口。 |
| **`C-07`** | **桌面操控密码框/钥匙串/系统授权/真实 PID 自身窗硬隔离（`113-8` 重点补强）** | 拆除标题含 `"Molis Work"` 子串罢工、1.5s 罚站、10 分钟离开停机与 Terminal/IDE 永锁，升级为**按真实 OS PID 识别 Molis 自身确认窗 ＋ 密码管理器/钥匙串/支付银行/系统鉴权硬隔离 ＋ 一键急停即时中断**。 |
| **`C-08`** | **真正不可逆外部写副作用单链防静默重放** | 公开外发、支付、删远端数据、远端 `git push --force`/AI 代发 PR 必过副作用单链；以显式必填 `EffectClass` 取代正则猜不可逆；仅当确实存在回执丢失的外部**写**副作用才进对账（纯只读/确定性 pre-commit 失败绝不锁仓）。 |
| **`C-09`** | **取消 / 手动撤权 / 停用后零业务写入与迟到结果隔离** | `AbortSignal`、`beforeEffect()` 与用户手动撤权/停用触发的 `onRevoked` 同步失效事件即时阻断后续业务写盘；迟到流帧与旧句柄绝不改写已终结或被替换的 Run（放宽权限、升级、重启、卸载重装绝不中断或抹权）。 |
| **`C-10`** | **统一插件单扩展进程隔离、`srcdoc` 前端隔离与分区库边界** | **彻底删除签名/Ed25519/发布者公钥/信任分级/吊销体系及官方特例**；所有插件（官方、创作台与外部）100% 统一运行于同 **1 个**独立 `ExtensionHost` 扩展进程（密钥/DB/权限全留在 `local-host` 守 `C-02`）与统一按需懒加载 `srcdoc` iframe 前端隔离，独立分库 `<partition>/libraries/<plugin_uuid>.db` 互不越库，一律禁 npm lifecycle `scripts`、防 `../` 逃逸（`C-03`），且用户手动停用/撤权立即断权停写（`C-09`）。**同分区已启用插件之间及调用工具/场景/技能/平台服务默认放行（`via: "scope_default"`），彻底取消 `consumes` 与微权限二次白名单，仅对 Bucket C 安全底线设门。** |
| **`C-11`** | **权限求交只收窄不扩权地板与跨账号/跨分区隔离** | `Global ∩ Project ∩ Session` 与 `父 Run ∩ 子代理` 只禁止越权扩权、禁止跨分区/跨账号（保留 `StorageSpace` 跨账号物理目录隔离、切号清缓存、Home CAS 分区防探测隔离与 `person-settings` 隐私隔离）；**子代理、后台任务、定时与工作流默认完整继承父级与当前分区已启用能力集（绝不静默清零父权、网络、技能或 MCP，也不强制二次白名单）**。 |
| **`C-12`** | **最小并发与防损坏护栏（~250L）** | 彻底删除 22 份休眠升级连续性引擎与 8 份插件升级文件，仅保留 ~250L 最小底线：① 单 Home `BEGIN EXCLUSIVE` 写入独占锁（`storage-owner.ts`）；② 简单幂等 `CREATE TABLE IF NOT EXISTS` 开库（含未来 `PRAGMA user_version > CURRENT` 拒写保护）；③ 云同步多端真并发冲突「覆盖/载入最新/另存副本」出口（删单机伪 CAS 锁与页签冻结）。 |

---

## 二、目录极简两层模型、默认长期授权、行为即授权与统一轻量权限服务层

### 2.1 本机目录极简两层模型（决定 70 / `D-10` 深化）

1. **第一层（OS 授权即默认可读）**：只要用户通过操作系统授予 Molis Work 访问某个本机目录，该行为本身即记为 `origin: "action_as_grant"`、`lifespan: "permanent"` 的长期授权——目录默认可直接读取与检索（仅受 `C-03` `~/.ssh`/真私钥/真实 `.env`/`../` 越界红线约束）；自动静默刷新过期 macOS security-scoped bookmark，默认可读项目 `AGENTS.md`（去除二次 `instructions_trusted` 与 Prologue 默认 `trusted: false`），支持给目录设默认绑定项目。
2. **第二层（项目内每目录独立「只读 / 可读写」两档开关）**：
   - 彻底废除「全项目只能有唯一 1 个输出目录、其余全是只读输入（`projects.directory_input_only`）」「每项目 4 个目录硬顶」「`SourceKind` 3 分类与 `bound_by` 魔术前缀（`D1-06`）」「目录 `device+inode` 变动静默撤权」与「跨子代理重复目录授权仪式」；
   - 目录授权按**规范路径 / 稳定 `dir_id`** 长期持久化（重克隆、Time Machine 恢复、目录替换同路径绝不静默删权）；
   - 项目内每个关联目录各自独立配置一个轻量开关：**「只读」**或**「可读写」**；支持只读挂他项目输出、原目录存在时直接改指向、在只读目录打开只读终端、软链接界面明确展示真实路径（`realpath`）；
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

### 2.4 `UnifiedPermissionService` 公开 API 合同（对齐 `113-3` 与 Prologue `113-7`）

```ts
// 落点：horizontal/project-approvals 升级为唯一轻量权限服务层（单表持久 + 内存事件失效缓存）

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
  | { readonly kind: "human"; readonly sessionId: string }
  | { readonly kind: "plugin"; readonly pluginUuid: string }
  | { readonly kind: "assistant" }
  | { readonly kind: "coding" }
  | { readonly kind: "subagent"; readonly parentRunId?: string }
  | { readonly kind: "schedule"; readonly taskId?: string }
  | { readonly kind: "mcp"; readonly serverId: string }
  | { readonly kind: "browser"; readonly origin: string }
  | { readonly kind: "desktop_app"; readonly bundleId: string };

export type EffectClass = "read" | "local_write" | "exec" | "external_send" | "destructive";

/** 二元极简寿命：彻底废除 "session" / "project" / "work" / 24h TTL */
export type GrantLifespan = "permanent" | "once";

/** 授权来源：区分自然行为即授权 vs 审批卡片显式授权（效力等同，均默认永久） */
export type GrantOrigin = "action_as_grant" | "explicit_grant";

/** 唯一持久主键：(scope_key, subject_key, capability) — 无 expires_at / installation_generation / manifest_digest / inode / permissions.length */
export interface PermissionGrantRecord {
  readonly grantId: string;
  readonly scope: PermissionScope;
  readonly subjectKey: string; // 如 "plugin:<uuid>" | "coding" | "mcp:github" | "browser:https://..." | "desktop_app:com.apple.Notes"
  readonly capability: string; // 如 "dir:read:/path" | "dir:write:/path" | "workspace:auto" | "tool:git_push" | "surface:act"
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
  readonly metadata?: {
    readonly commandPrefix?: string;
    readonly targetOrigin?: string;
    readonly isDirectHumanUi?: boolean; // 仅可信本机 HTTP 入口设置，用于行为即授权直行
  };
}

export type PermissionDecision =
  | {
      readonly verdict: "allow";
      readonly grantId?: string;
      readonly via: "action_as_grant" | "persistent_grant" | "scope_default" | "tier_default";
    }
  | {
      readonly verdict: "prompt";
      readonly promptKey: string;
      readonly batchable: boolean;
      /** 主按钮默认 "permanent"（允许，长期有效），次按钮为 "once"（仅允许本次） */
      readonly defaultLifespan: "permanent";
      readonly allowedLifespans: readonly ["permanent", "once"];
    }
  | {
      readonly verdict: "deny";
      readonly floorId: `C-${string}` | "explicit_deny" | "d13_assistant_project_boundary";
      readonly reasonKey: string;
    };

export interface UnifiedPermissionService {
  /**
   * 唯一评估入口（内存事件失效缓存，零同步扫盘），严格 4 级求值顺序：
   * 1. Layer 0 · Bucket C 硬安全地板（C-02..C-07、C-11 跨分区/跨账号、D-13 B 助理边界）-> DENY / PROMPT
   * 2. Layer 1 · 显式用户手动撤权或显式 deny / 插件停用（C-09）-> DENY
   * 3. Layer 2 · 持久长期授权与行为即授权 (scope, subjectKey, capability) -> ALLOW (persistent_grant | action_as_grant)
   * 4. Layer 3 · 作用域内跨能力默认放行（via: "scope_default"）：调用方与目标插件/工具/场景/技能/连接器/已连 MCP 同属同一已启用作用域时，
   *    read / local_write（及授权目录内 exec）默认直接 ALLOW；仅 C-08 真实不可逆外部/破坏写（external_send / destructive）触发 PROMPT！
   */
  check(req: PermissionCheckRequest): PermissionDecision;
  /** 写入授权：lifespan 缺省默认 "permanent" 持久化落库（卸载重装/重启/升级绝不清理）；"once" 仅放行当次 */
  recordGrant(input: {
    readonly scope: PermissionScope;
    readonly subjectKey: string;
    readonly capability: string;
    readonly lifespan?: GrantLifespan;
    readonly origin: GrantOrigin;
  }): Promise<{ readonly grantId: string; readonly lifespan: GrantLifespan }>;
  /** 供声明 supersedes 的新插件按用户显式选择一键复制旧 UUID 持久授权 */
  copyGrantsFrom?(fromPluginUuid: string, toPluginUuid: string): Promise<number>;
  setDirectoryAccess(partitionId: string, dirId: string, mode: "read-only" | "read-write"): Promise<void>;
  setProjectTrustTier(partitionId: string, tier: "cautious" | "workspace-auto"): Promise<void>;
  patchToggle(input: { readonly scope: PermissionScope; readonly subjectKey: string; readonly capability: string; readonly enabled: boolean }): Promise<void>;
  /** 仅用户显式手动撤销可移除持久授权：触发同步失效事件 -> 即时中止在途写盘 (C-09) */
  revoke(grantId: string): Promise<void>;
  /** 跨时间/长耗时业务动作的唯一防线订阅：仅在手动 revoke 时触发 abort，零私有权限表与快照 */
  onRevoked(listener: (ev: { readonly scopeKey: string; readonly subjectKey: string; readonly capability: string; readonly grantId: string }) => void): () => void;
}
```

**核心工程不变量**：① 人类可信 HTTP 会话直操作免二次审批/免填理由；② 放宽权限、升级、重启、卸载重装绝不中断或抹权，仅用户手动撤销即时触发 `onRevoked` 阻断后续写（`C-09`）；③ 所有开关按 `(scope, subjectKey, capability)` 原子写入，消灭全局 SHA-256 冲突锁与漏传撤权；④ `Global ∩ Project ∩ Session` 与父子代理严格守住不越权扩权、不跨分区/跨账号地板（`C-11`），并在同域内默认完整继承父权；⑤ **作用域内跨能力默认有权（`via: "scope_default"`）**——严禁在 `UnifiedPermissionService` 外新建任何平行 `*-authority.ts` / `*-policy.ts` / `*-grants.ts`，并系统性清零双仓 **78 项**多余跨能力拦截（Work **`XC-W01` ～ `XC-W50`** + Prologue **`XC-P01` ～ `XC-P28`**）：

| 调用方（同域已启用） | 目标能力（同域已启用） | `read` / `local_write` | `external_send` / `destructive` (`C-08`) | 清零的典型多余拦截（`XC-W01..W50` / `XC-P01..P28`） |
| :--- | :--- | :---: | :---: | :--- |
| **插件 A** | **同分区插件 B**（动作/产物/场景/连线/连接器/目录） | **ALLOW** (`scope_default`) | **PROMPT**（默认永久/仅本次） | 清 4 层插件互调门（`consumes`、`plugin: false`、`plugin_action_grants`、`capabilities:call`）、25+ `HOST_SERVICE_PERMISSIONS` 微权、`plugin-default-bindings` 双签解绑、`scenes:use` 与自用围栏（`XC-W01..08`/`15`/`19`/`39`/`46`/`47`） |
| **插件 A** | **平台服务**（模型/材料/定时/后台/Agent/通知/目录） | **ALLOW** (`scope_default`) | **PROMPT**（`C-08`） | 清 `agent:run`/`actions:delegate`/`directory:read`/`skills:read`/`kit:read` 微权墙、`mayUseInstallationSlot` 按调用来源拒调与 `hostRuleKeyOwners` 内置独占（`XC-W05..13`/`37`/`38`/`44`） |
| **Coding / 项目 Agent / 插件 Agent** | **已启用插件 / 技能 / 知识 / 已连 MCP** | **ALLOW** (`scope_default`) | **PROMPT**（`C-08`） | 清 `agent:prologue` 默认 DENY（`mcp-action-grants`）、`run-start` 仅 `workspace-write` 放行 MCP、`stdio`/`sse` 封杀与 5 处 `capabilities: systemTools` 截断（`XC-W20`/`21`/`35`/`36`/`XC-P12`/`P18`/`P20`） |
| **子代理 / Fork / 工作流 / 定时任务** | **父级已授权工具、插件、技能、MCP、记忆召回、UI 目标** | **ALLOW**（默认完整继承 `⊆ parent`） | **PROMPT**（未批时按 `C-08`） | 清 `watchChild` 将 `skills`/`mcp_tools` 清零为 `[]`、子代理 `childEnvelope` 丢弃 `catalogTools`/`appTools` 与 `network.web`、`subagent-continuation` 拒 `trusted: true`、父 `UiTarget` 拒子代理、`memory/access.ts:498` 拒子读父记忆（`XC-W22..29`/`XC-P01..10`/`P21`） |
| **技能 / 能力包 / 蓝图 / `run-script`** | **同域任一活跃工具 / 插件 / 场景** | **ALLOW**（仅在叶节点真效应单次评估） | **PROMPT**（透传 `onAwaiting`） | 清 `run-script`/`invoke-skill` 双门与漏传 `onAwaiting` 崩毁、Prologue `freezeRules` 禁通配放行硬拒、Tauri `tauri.ts:525` `beforeDispatch` 首轮崩溃（`XC-W40..45`/`XC-P11`/`P13..18`/`P26`） |
| **个人助理** | **用户各项目**（严守 `D-13` B！） | 默认不可见；总开关读摘要；正文按次问 | **PROMPT**（`C-08`） | **100% 保留 `D-13` B 审慎隔离边界**，同时拆除 `undo` 强绑确认、并行 `#changes` 围栏与精确 `argv` 记忆键（`XC-W31`/`32`） |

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

### 3.3 去除无意义版本与 Schema 校验 ＋ 升级 = 新插件 ＋ 可选轻量数据迁移工具包

1. **全仓版本引擎与冗余 Schema 校验清零账单（双仓净减 ~35,000–38,000 LOC）**：
   - **插件版本与升级/回滚引擎（100% 删）**：8 生产文件（1,142L：`plugin-database-version.ts`、`plugin-upgrade-steps.ts`、`installed-database-upgrade.ts`、`installed-home-upgrade-recovery.ts`、`installed-plugin-version.ts`、`package-upgrade.ts`、`plugin-sandbox-database-upgrade.ts`、`installed-library-snapshot.ts`）+ ~2,100L 核心剥离（删 SemVer、升降级/回滚、创作台整型版本号、`[data-market-upgrade]`）。
   - **休眠 Home/SQLite/带版本文件升级连续性（100% 删）**：22 生产文件（3,424L：`packages/storage` 9 文件、`apps/local-host` 10 文件、`apps/workbench/*/upgrade-opening.ts` 3 文件）+ ~750L `sqlite-baseline.ts` `:memory:` DDL diff 剥离；重型 `home-restore*.ts`/`home-snapshot*.ts`（28 生产文件 2,763L + 31 测试文件 4,871L）精简替换为 ~350L 在线 SQLite 热备 + APFS `clonefile`（`D-57`）。**严守 `D-40` B：完整保留桌面端二进制应用升级全屏确认页本体！**
   - **版本登记表、脚本与 `@version` 注解（100% 删）**：`tooling/versions.json`（2,150L）+ 5 个版本/Schema 门禁脚本（`generate-versions.mjs`、`verify-release-versions.mjs`、`version-source.mjs`、`content-versions.mjs`、`schema-patches.mjs`，594L）+ 全仓 2,270 处 `/* @version */` 注解（579 文件）+ 50 份版本/升级测试（10,374L）+ 24 份 `specs/upgrade-continuity/` 与 `S-upgrade-*` 与升级连续性相关待办文档（1,534L，于 `113-2`/`113-8` 随引擎清理）。仅留 ~250L 最小 `C-12` 护栏（`storage-owner.ts` 单 Home 写锁 + `CREATE TABLE IF NOT EXISTS`）。
   - **运行时 Schema 与信封锁（100% 剥离）**：删 6 个纯校验文件（334L：`version-precondition.ts`、`closed-object-schema.ts`、`sandbox-schema.ts`、`schema-paths.ts`、`plugin-id.ts`、`plugin-sandbox-home-library.ts`）；取消运行时 `output_schema` 校验（464 处，根治写库成功后抛 `actions.output_invalid_after_effect`）；剥离 938 处 `additionalProperties: false`（`input_schema` 仅作 AI 参数提示与基础必填检查，未知字段宽容忽略）；删 `sameJson` 逐字节比对、`actionSchemaAccepts`、动作 `@1` 版本后缀与严格 `schema_version`/`format_version` 拒读。
   - **Prologue 同步去版本/Schema（`113-7`）**：取消原 `D-04` Prologue 原子升级；删 `plugin/`、`scenario-pack/`（含 `D-48` `packVersion` 与 `packsAreCompatible`）、`skill/`、`character/`、`tool/`、`kernel/core/identity.ts` 的 SemVer/`isPackageId`/`versionedKey`/永久 `tombstone`；整删 `mcp/core/input-schema.ts` 与 `MCP_SHAPE_DRIFTED`；删 47 系统工具 `additionalProperties: false`、16 关键字锁与 `strictFields`。
2. **升级 = 新插件 ＋ 可选轻量数据迁移工具包**：
   - **普通插件零版本、零迁移逻辑**：重装同一插件（相同 `plugin_uuid`）直接复用原 `<partition>/libraries/<plugin_uuid>.db` 与全部 `UnifiedPermissionService` 持久授权；官方随应用迭代的内置插件保持固定稳定 `plugin_uuid` + 幂等 `CREATE TABLE IF NOT EXISTS`，用户数据与授权零损失。
   - **可选轻量迁移工具包（Opt-in）**：当业务上确需发布全新升级版插件（铸造新 `plugin_uuid`）并承接旧版数据时，**仅需新插件在 Manifest 主动声明 `supersedes: <旧 plugin_uuid>`**；平台为该新插件按需提供一个极薄的迁移工具包：① 受控只读访问旧插件分库 `<partition>/libraries/<旧 plugin_uuid>.db` 与私有文件；② 可选经 `UnifiedPermissionService.copyGrantsFrom(oldUuid, newUuid)` 一键继承旧插件持久权限。全部一次性数据转换与导入由新插件自行完成，平台不建版本机、不维护 SQL 升级段校验；旧插件独立分库原封不动留作天然备份，直至用户主动删除旧插件数据。

---

## 四、Pass 1 全量 102 项逐条追溯矩阵（零遗漏基线 · 已对齐大一统终审修订）

### 4.1 Bucket A：`D-01` ～ `D-68`（68 / 68 全量拍板与全部子条款）

| 编号 | 定调 | 主落点 ＋ 协同批次 | 完整交付条款 |
| :---: | :---: | :--- | :--- |
| **D-01** | A | **`113-6`** + `45-1`, `57`, `83`, `REL-5` | 保留助理/场景包引导；直接新建项目默认带常用预设卡片（推荐 Docs+Todo+Schedule，可自定义或选空白）；卸载重装同 `plugin_uuid` 插件自动继承既有永久权限（零重弹确认）。同步修正 `83` 与 `REL-5` 中「空白分区默认仅开 Schedule」的旧表述。 |
| **D-02** | **A（大一统修订）** | **`113-5`** + `73-A`, `82-B` | **彻底取消来源信任分级与一切运行期/安装期签名仪式**——所有插件统一一步安装/启用（行为即授权落账 `UnifiedPermissionService`，仅展示层可选 `official` 标签）；场景包补装合并为一张确认单；技能包默认装完即开＋整包开关（双实例已由 `109-3` 退役）。 |
| **D-03** | **彻底拆除（深化）** | **`113-5`** | 彻底删除 `sameJson` 逐字节比对、`manifest.version`、`schema_version`、`host_api_version`、运行时 `output_schema` 校验、938 处 `additionalProperties: false` 与动作 `@1` 版本后缀，全部清单与信封采用宽容 Postel 读取。 |
| **D-04** | **彻底推翻重构（UUID + 可选迁移工具）** | **`113-5`** (Work) + **`113-7`** (Prologue) + **`113-8`** | **取消插件版本号体系、SemVer/升降级/回滚状态机与原 Prologue 原子升级规划！** 6 套身份坍缩为唯一 `plugin_uuid`；重装同 UUID 保留独立库与全部永久授权（卸载与清数据卸载均绝不清权）；升级视作安装新 UUID 插件，仅当新插件声明 `supersedes: <旧 uuid>` 时提供轻量可选数据迁移工具包（受控只读旧分库 + 可选一键继承旧权限），旧库留作备份；整删 8 个插件升级文件 + 22 个休眠 Home/SQLite 升级连续性文件 + 2,270 处 `/* @version */`。 |
| **D-05** | A | **`113-5`** + **`113-3`** | `memory_scene` 热注册免重启软件；停用去红框改即时生效＋撤销条；批量勾选权限点一次应用；插件崩溃不把用户提示词改成 `disabled`（普通插件已全面归并唯一 `PartitionPluginHost`）。 |
| **D-06** | **A（彻底重塑为特化 Coding Agent）** | **`113-1`** (Skill/Prompt) + **`113-5`** + **`113-8`** + `48-1`, `68`, `82`, `83` | **彻底拆除 129 文件 14,496L + 4.14MB 刚性 JSON-DSL 审讯机（`PS-01..24`）**，重塑 Plugin Studio 为三支柱（§5.5）：① 复用 Prologue 循环直接编写标准 `PluginDefinition` TS/HTML/CSS 的特化 Coding Agent（自然根治 `BL-245`）；② 透明可编辑的 **Advanced Settings** 注入 Builder Prompt（纯软指引、绝不硬拒）；③ 临时分库 + `ExtensionHost` + 实时 `srcdoc` 预览的 **Isolated Test Sandbox**（一键安装按钮始终可用、去整型发布版本号与本机自签）。 |
| **D-07** | A | **`113-1`** (`AGENTS.md`/Skill) + **`113-5`** + `48-5`, `BL-state-machine-migration` | 状态机改按需自愿申报；运行期仅硬拦越权非法状态转移，清单次要展示微差降级告警绝不导致插件启动崩溃。 |
| **D-08** | 彻底推翻 | **`113-1`** + **`113-5`** + **`113-8`** | 彻底拆除 60s 累计 CPU `SIGKILL`、3s SQL 强杀、单次取消杀进程组、禁 `IF NOT EXISTS`/日期函数与 macOS-only `packages/plugin-sandbox` Seatbelt；落地 §5.2 六阶段重设计（统一单扩展进程 `ExtensionHost` + 统一懒加载 `srcdoc` + 零签名/无版本），质量约束全面前移。 |
| **D-09** | **A（UUID 同名 AI 判断）** | **`113-5`** + **`113-6`** (`AST-21`/`PA-05`) | 全链路以唯一 `plugin_uuid` 路由并**允许插件与动作同名**：`CapabilityRegistry` 按 `(plugin_uuid, capability_id, project_id)` 建键；清零 `provider_ambiguous`/`subject_ambiguous` 与 14 处 `found !== "one"` 硬失败；`find-capabilities` 取消 8 条截断完整返回 `{ plugin_uuid, name, official, summary, capabilities }` 交 AI 判断；多文档保存 UI 弹轻量选单；所有插件产出/设置/工作流站统一按 `plugin_uuid` 隔离防撞车；连接器冲突单插件隔离绝不拖垮宿主。 |
| **D-10** | A（目录两层模型） | **`113-1`** + **`113-3`** | 落实 §2.1 本机目录极简两层模型：OS 授权即永久可读（自动刷 bookmark、默认读 `AGENTS.md`、支持目录默认项目绑定）；项目内每目录独立「只读 / 可读写」开关（拆唯一输出、4 槽、`SourceKind`/`bound_by`、`inode` 静默撤权）；支持只读挂他项目输出、原目录还在时改指向、只读目录开只读终端、软链展示真实路径。 |
| **D-11** | A | **`113-6`** + **`113-4`** (`D2-01`/`D2-02`/`DSK-17`) | ① 默认开放 Shelf `copy_out`；② 合并 Artifact 与 ProcessItem 为单库 `visibility`（`D2-01`），补齐内置插件成果输入与过程项单行 `UPDATE` 一键定版；③ 跨项目只读引用定版成果（`MOD-CL-01`）；④ 6 套平行 CAS 统一收敛至 `packages/storage` 唯一 Home CAS（`D2-02`，停用项目 SQLite 存 base64）；⑤ 放宽 2MB/32MB 与按模型窗口动态缩放资料读取。 |
| **D-12** | **C（保留原案）** | **`111`** (`111-1..3`), `69`, `70` | 100% 严守现行第 `111` 批星型版本化推送原案；因撤销原 `D-65` 并表改为全员独立分库，全部有状态插件走完全同一条 3 库原子提交与零唤醒发现链（零内置 2 库 vs 第三方 3 库双轨）。 |
| **D-13** | **B（审慎放开）** | **`113-6`** + `52-1`, `64-3` | 个人助理默认看不见各项目；设置页加一键总开关「允许个人助理读我全部个人项目（含新建项目）的摘要」；读正文仍按次弹窗询问；同步拆除 `AST-29` 切换字段抹空历史对话缺陷。 |
| **D-14** | A | **`113-6`** | ① 跨项目搬运遇未开插件同窗一键顺便启用；② 整项目复制允许跳过缺失/断链（放开 Home 复制、删二次 50K 位级 SHA-256 锁、提供 `carry_unsettled` 出口，`J2-01`）；③ 能力包（Kit）页原地可改并支持自定义组包。 |
| **D-15** | A | **`113-1`** + **`113-6`** (Work) + **`113-7`** (Prologue) + `64-1`, `89-C` | Work（`113-6`）：兼容连字符与多行 YAML、项目目录与软链直导、Coding 支持点名外部手动技能与共享通用规划技能、每轮自动技能按篇幅预算控制或提至 8 个；Prologue（`113-7`）：Git 安装支持分支/标签、删 40 位 SHA 与 `SKILL_SCAN_REJECTED` 硬拒改为非阻断提醒（`PS-01`/`PL-29`/`PL-30`）。 |
| **D-16** | 彻底拆除 + 全局巡检 | **`113-6`** + **`113-1`** + **`113-8`** | 彻底去除自写 Skill 强制打包签名/LLM 回放/开项目限制改轻量文件夹秒存；全系统 §5.3 所列 **12 类用户自有资产**全量一步直存（行为即授权）＋一键撤销。 |
| **D-17** | A | **`113-1`** (`AGENTS.md`) + **`113-3`** + **`113-6`** + `60-1` | `@会话` 实时带入脱敏正文；合并两道授权开关为一项收归 `UnifiedPermissionService`（打开即长期有效）；放行 `-` 搜索词；支持按需扫描原文件或本机脱敏临时索引（`113-6` 落现役热修，`60-1` 落完整 Sessions 控制）。 |
| **D-18** | A | **`113-6`** + `113-5` (`D2-06`) + `63A-1/2` | 明说「记住」直写＋撤销轻提示；实用自动记住默认档；14 天未用改归档不删；90 天改平滑降权不停用；支持跨项目复制记忆；`63A` 空闲攒批提炼；Zone 4 尾部即刻覆写；同步拆 5–10 步 2PC / 200+ 槽 / 1500 字弃学 / 7 字段 `stat` 变砖并压 `memory.db` 9→≤3 表。 |
| **D-19** | A | **`113-6`** (Work) + **`113-7`** (`HP-21`/`HP-26`) + `62-2` | ① 按发起者区分：AI/插件严防内网 SSRF（`C-04`），用户本人亲手粘贴链接允许抓取公司内网/本地 URL（`J3-02` 支持 `.md`/JSON/PDF 与真实状态码）；② 尊重系统代理并彻底去除 `dns.google` 硬连 6 秒卡顿（联动 Prologue `HP-26` 删 `.no_proxy()`）。 |
| **D-20** | A | **`113-3`** (Work) + **`113-7`** (Prologue) + `105-1` | Work（`113-3` + `105-1`）：项目两档信任、默认长期授权（跨重启/切分支/工作树变动/非 Git 目录均不失效）、Shell AST 放行安全测试/管道/串联、写后检查预授权合并跑、并行审批逐项勾选；Prologue（`113-7`）：放开工作区内安全 `rm`/本地脚本与研发环境变量（删 `host-command-hard-deny.test.ts`、改 Rust `processes.rs`、`HP-23`）、64KB 超长输出留头+尾（`T-05`）。 |
| **D-21** | **A（去 24h TTL）** | **`113-3`**（`109-2` 后位于 `plugins/native/git/`） | 区分人类 UI 点击（本地可逆 Git 行为即授权免批直行）与 AI 远端/破坏操作（**彻底删除 10m 与 24h TTL**，审批主按钮默认长期有效、次按钮「仅允许本次」，零倒计时自动失效）；放开 >256KB/图片/autocrlf/Monorepo 子目录；根治 `J6-01` pre-commit 永锁与 `J6-02` Worktree 6 重死锁。 |
| **D-22** | A | **`113-3`** (Work) + **`113-5`** (`D5-01`) + **`113-7`** (Prologue MCP) + `110-3`, `62-1A/2` | Work：双出站 MCP Client 合一（`D5-01`）、按服务开关信任 `readOnlyHint`、按 `(scope, server_id, tool_name)` 永久记住单工具、可选参数/减权不吊销、原处重登、`62-2` 沾染区分不可逆外发与私域草稿按回合收敛、`110-3` 个人空间进首次原地弹窗；Prologue（`113-7`）：删 `mcp/core/input-schema.ts` 与 `MCP_SHAPE_DRIFTED`，修 `HP-10..16`。 |
| **D-23** | 彻底拆除 | **`113-3`** + **`113-4`** (`D4-04`) + **`113-8`** | 彻底取消定时任务「读文件 vs 读业务数据」互斥与默认清零只读权限；创建定时任务即自动授最小读权；整删 `task-grant-*.ts` 并入 `UnifiedPermissionService`，4 套定时子系统合一入 `home.db`（`D4-04`）。 |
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
| **D-35** | A | **`113-3`** + **`113-6`** (`MOD-AC-06`) + `53`, `66-1`, `85-1`, `BL-goal-evidence-limits` | 简化/取消复杂三档机器核验官僚（移除 `acceptance_checks` `tier`/`kind` 硬 CHECK），直接如实展示最近跑过的检查命令与真实结果。 |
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
| **D-46** | A | **`113-7`** (Prologue) | 提供官方可选标准默认件包（同模型压缩器/纯文本解析/开箱记忆预设/基础护栏）；压缩偶发抖动不杀 Run；护栏超时可配置提醒放行；截图过大自动缩图。 |
| **D-47** | **A（深化长期授权 + 去分类）** | **`113-7`** (Prologue) | 放行 `workspace-write + never`；修正 `dangerous` 预设；`plan` 放行只读 `git` 且 `leavePlan` 可同步授予**长期持久**工作区写许可（取消 10m TTL 与指纹作废）；交互进程支持一次永久批准；同步落地 `PS-05`/`PS-06`（`AgentMode` 4→2、`EffectKind` 5→3、`RuleEffect` 5→3、单一 `ApprovalPolicy` 与 `subjectOf?(args)`）。 |
| **D-48** | **A（去 `packVersion`/墓碑/不清权）** | **`113-7`** (Prologue) | 场景包按唯一 `packId`（UUID，**删 `packVersion` 与 `packsAreCompatible`**）持久化与 `packResolver` 重启恢复；删永久进程工具墓碑并合并为唯一 `ToolRegistry`（`PS-07`）；**`PluginInstaller.disable/uninstall` 仅撤运行时注册绝不清用户授权**；支持内联 `persona`；子代理安全继承父授权记忆/工具；`FrozenCharacter.model` 回落与工具求交不因缺一项拒跑。 |
| **D-49** | A | **`113-7`** (Prologue) | 本机可核对文件改写重启比对磁盘指纹自动自愈（不可核实外部发信/扣款仍留人工）；重启保留已授权 Effect 与停泊等待（删重启强制取消 `authorized` Effect 与 10m 审批倒计时判拒），支持 `answerAndContinue()` 一键续跑与排队；空会话一步 `deleteIfEmpty()`。 |
| **D-50** | A | **`113-7`** (Prologue) + `62-0`, `75-A` | `probeModel` 彻底脱钩业务预算门；`cacheRead` 折算计费；提供 `priceEstimator`/开跑兜底；调松默认阈值（`maxTurns: 20`、`maxTimeoutMs: 180s`、`leaseWaitMs: 500ms`、超限夹紧）。 |
| **D-51** | A | **`113-7`** (Prologue) + `62-1A` | 系统工具拆 6–8 核心必带＋按场景扩展，删 5 份硬编码工具子名单（`PS-07`）与 3 档 `workspace` 模式（`PS-08`，改可选 `rootRef`）；藏/删未实现 `bounded-script`；开放 `pinnedToolNames`；补 `read-resource`/`grep-resource` 与 80% 资源池自动 GC；增强 `code-mode` 纯数据只读算子。 |
| **D-52** | A | **`113-7`** (Prologue) | 纯只读同生共死子代理免上板毫秒级快路径＋普通对话懒建板；事后观测 Hook 默认异步非阻塞不杀业务＋`toolFilter`＋无监听零拷贝。 |
| **D-53** | A | **`113-7`** (Prologue) | 思考/结构化默认 `"auto"`/`best-effort` 降级与切厂商不拒跑；校准 Anthropic 思考参数矛盾；Tauri 补无密码本机 Ollama 并同步 Rust 合同（`PS-09`）；记忆提炼逐条接收＋规范化＋向量回落关键词；**彻底裁撤 `acknowledge-inputs` 及 25 个遗留死枚举（`A-01`/`PS-14`）**。 |
| **D-54** | **在途不打断** | **`109`** 原样收尾 + **`113-3`** 合后复核 | 绝不打断在途 `109-2`/`109-3`；`113-1` 零代码冲突；`113-3` 在 `109` 合入后复核 `plugins/native/git/` 并发写锁与 `git_head_sha`。 |
| **D-55** | A | `REL-1-3`, `REL-5` | M1 正式版解绑 39 家慢审 OAuth，先带免长审核心服务（GitHub App/Linear/Notion/飞书＋IMAP/CalDAV/Google Drive `drive.file`）早发布，重审服务滚动上架。 |
| **D-56** | **排期令** | 全局排期 + **`113-4`** (`D1-01`) + **`113-6`** (`J10-03`) | 将瘦身提前至 `109` 之后、`110`/`111` 之前；`SRV-1..8` 仍严格排在个人主力打磨后（决定 24）；消除 `local`/`personal` 功能互斥（`D1-01`），无论是否登录统一支持回收站/恢复/永久删除。 |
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
| **1. 工作空间 / 分区 / 作用域（4 P0）** | `D1-01` `"personal"` 四义碰撞与 `local`/`personal` 功能互斥；`D1-02` `personal-space/` 异形目录渗透 57 文件与 `listProjects`/`listPartitions`；`D1-03` `data_class: "regenerable_demo"` 特殊项目种姓；`D1-04` 3 套并行插件宿主与 3 套库作用域（协同 P1：`D1-05` 重复成员动作/双表/死列 `source`、`D1-06` `SourceKind`/`bound_by`） | `113-3`, `113-4`, `113-5` | `StorageSpace.kind` 改 `"offline" \| "account"` 并拉齐回收站/删除生命周期（守 `C-11`）；个人空间统一 `<Home>/projects/personal/` 与单一 `listPartitions({ includePersonal? })`；删 `regenerable_demo` 降为普通模板新建项目；6 个遗留插件迁出 `molis-work.db` 进独立分库，合并唯一 `PartitionPluginHost`，`shelf` 归纯平台撤 `HomePluginHost`。 |
| **2. 数据对象 / 存储 / 索引重叠（5 P0）** | `D2-01` Artifact 与 ProcessItem 100% 同构 4 表双分；`D2-02` 6 套平行 CAS 文件池与自写 GC；`D2-03` 7 套对象引用类型（3,540L 胶水）；`D2-04` `knowledge.db` 第二套 FTS5 与双源 Overview 表；`D2-05` `context_edges` 三库伪造复用与 `runtime_context_bindings` 缺 `project_id`（协同 P1：`D2-06` `memory.db` 9→≤3 表、`D2-07` 撤 `horizontal/evidence`、`D2-08` Shelf 切统一 CAS） | `113-4`, `113-5`, `113-6` | 合并为唯一 `artifacts` + `artifact_versions`（加 `visibility IN ('library','internal')`）；`packages/storage` 唯一 Home CAS（`sealed: boolean` 兼顾 `C-02`）；唯一规范引用 `EntityRef`；删 `knowledge.db` 并入 `search.db` 且全插件统一 `molis_overview_rows`；`runtime_context_bindings` 直加 `project_id`，`placement`+`assistant-relations` 合并扁平 `home_relations`。 |
| **3. 架构分层 / 注册 / 内部网关（5 P0）** | `D3-01` `modules/` vs `horizontal/` 人为双层 + 107KB 历史迁移脚本 + 微包与 `contextual.ts`；`D3-02` 单 Home 69 存储入口（27 SQLite + 16 JSON + 3 `.lock.sqlite` + 5 MCP JSON）；`D3-03` 160 条动态哈希 `sdk.artifacts.plugin-install-<hash>.*`；`D3-04` 6 条平行 `/api/internal/*` 网关与 MCP 3 路分流；`D3-05` 9 套重叠内置组件/表面注册表（协同 P1：`D3-06` 合并 `system-skills`/`plugins/content`、`D3-07` 动作前缀收整） | `113-2`, `113-3`, `113-4`, `113-5`, `113-6` | 清理 107KB 边界脚本历史迁移扫并合并内部平台服务逻辑层（保留公开 SDK 隔离）；Home 平台存储收敛为 **4 块**（`home.db` / `search.db` / `observation.db` / `blobs/`+`security/`+`agent-runtime/`）；以唯一 `system.artifacts` 取代 160 条哈希动作；6 条内部网关合一 `/api/internal/action-service`；9 套注册表收口为「插件目录 + `HostSurfaceDescriptor`」。 |
| **4. 主体 / 动作 / 调度 / 权限（4 P0）** | `D4-01` 12+ 主体枚举、脆弱字符串前缀与 9 处口径不一 `isPerson`；`D4-02` 4 重动作效应 + `IRREVERSIBLE_ID` 正则猜不可逆 + 重复只读开关 + 4 套 Offer；`D4-03` 双审查信封与 5 份死权限/委托合同；`D4-04` 定时/到期/提醒/计划运行 4 套并行子系统（协同 P1：`D4-05` 输入来源拼写与观测类收口） | `113-3`, `113-4`, `113-5` | `ActionCallContext` 统一由 Host 签发 `principal: CallPrincipal` + 唯一 `isDirectHuman()`；单一必填 `effect: EffectClass` 取代正则猜测；收口双审查信封并删 5 份死合同；4 套调度系统合一为 `home.db` 单表 `scheduled_entries`/`scheduled_runs`（取消 1 分钟全量轮询）。 |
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
| **4. 升级与迁移** | 8 个插件升级/回滚文件、`upgrades[]` SQL 词禁、减权反致升级失败、`quarantined` 禁升/禁导 | `C-09` 手动停用立即断权、`C-12` 最小开库保护 | **升级 = 新插件（新 UUID）**；普通插件零版本/零迁移代码；仅当新插件声明 `supersedes: <旧 uuid>` 时提供轻量可选迁移工具包（受控只读旧分库 + 可选一键继承旧权限），旧库自然留作备份 |
| **5. 扩展进程与独立分库** | SQLite `"3.51.3"`/120 Opcode/禁 `VIEW`·`TRIGGER`·CTE·FTS5；独立 SQL 子进程+50ms 轮询；60s CPU/3s SQL/1,000 行 `SIGKILL`；macOS-only Seatbelt；`databases.project` 双宿主；沙箱 7 大反模式（`A-44..46`/`A-67`） | `C-02` 密钥隔离、`C-04` SSRF、`C-10` 单扩展进程与独立分库互不越库 | 全员独立分库 `<partition>/libraries/<uuid>.db`（`WAL + NORMAL` + 懒打开，仅禁 `ATTACH`/`LOAD_EXTENSION`）+ 唯一 `PartitionPluginHost` + 统一单 `ExtensionHost` 扩展进程（~50MB、全平台一致，严禁搬入 `A-44..46`/`A-67` 反模式） |
| **6. 页面与 SDK 服务** | 30m 强制 403 + `grantText` + 500ms 吞点 + 404 KiB `pty-client.js` 盲注 + 6 全局 DOM 劫持（`A-01`/`02`）；`offersSources: !framed`（`A-12`）；14 插件 80+ 非核心 `required:true`；3 套分裂 UI 渲染轨 | `C-01` 回环/CSRF、`C-05` XSS、`C-10` 统一 `srcdoc` iframe 隔离 | 迁 `goals` 入 `clientFactory`，**全员插件 100% 统一按需懒加载 `srcdoc` iframe**（无限分屏仅挂可见 N 格，零全局 DOM 劫持），创作台/外部插件共享同一完整前端渲染能力 |

### 5.3 `D-16` 12 类用户自有资产一步直存清零清单（`113-6`）

全部 12 类用户自有资产统一改为**一步直存秒生效（行动即授权）＋ 一键撤销 Toast**，清零 11 处 `window.confirm` 与全屏 `inert`：
① 判断规则（发布后直接编辑/删除，免强制试跑，删 `client-keep.ts`）；② 技能（轻量文件夹直导直编，兼容连字符/多行 YAML/软链，去签名/LLM 回放/先删 `preview_id`/工坊 CAS 反锁）；③ 提示词（全开放覆写，删 `prompt-sections.ts` 正则锁）；④ 角色（删三套 CAS，缺 1 工具不禁用整角色）；⑤ 项目指导（去必填 `reason`）；⑥ 记忆（去两步 `preview→apply` 与 7 下拉矩阵）；⑦ 项目与目录（去建项强勾 `user_confirmed` 与裸 `confirm()`）；⑧ 模型与连接器（去保存强联网探活、8 位密钥拦与 Key 死绑 `base_url.origin`）；⑨ AI 首页（并入单一声明式布局首页引擎，删 `home-page-merge.ts`）；⑩ 皮肤与外观（删 328 行 `appearance-sync.ts`，一点生效＋一键恢复默认）；⑪ 知识库/会话/工作记录（直存直删免多步确认）；⑫ 插件管理（删发布者信任区、8+ 红色警告框与连点 409）。

### 5.4 不干涉原则（Non-Interference Principle）与全栈越权清理底账（`A-01..70` / `BP-01..364` / `BM-01..1346`）

平台运行期**严禁越俎代庖**——在 Bucket C `C-01..C-12` 与 `UnifiedPermissionService`（含域内 `scope_default`）之外，**平台不干涉插件的使用过程/行为/决定/表现，插件与平台模块不替用户做判断**。经全仓源码逐文件核验，将以下三类高频越权干涉精准并入 `113-3` ～ `113-8` 批量拆除：

1. **Category A — 平台越权干涉插件（`A-01` ～ `A-70`，重点防回流至 A1 `ExtensionHost` / A2 `srcdoc` / `PartitionPluginHost`）**：
   - **前端/渲染/路由与文案（`113-5`）**：拆除 6 套自动注入 iframe 的全局 DOM/滚轮/焦点劫持脚本与 760px 触控强覆盖（`A-01`/`A-02`）；拆除 `offersSources: !framed` 剥夺内嵌数据源发现（`A-12`）；修 `/^[a-z]/` 正则破坏数字开头 `plugin_uuid` 路由（`A-16`，深链仅守 `C-03`）；删 `refuseSharedTextPrefix` 共享文案前缀禁令（`A-22`）；放开 `GET` SSE 与 MIME 封闭白名单（`A-31`）；删 25+ 处 `SANDBOX_NOT_GIVEN` 与 `host_plugin` 不平权点位（`A-66`）。
   - **动作/SQL/存储/网络与 AI（`113-3` / `113-4` / `113-5`）**：拆除 4 层 `query` 纯洁性封杀 GraphQL/RPC `POST`、模型调用与缓存写（`A-29`）；删 `RELATIVE_DAYS` 脆正则强改（`A-36`）；**严禁向 `PartitionPluginHost`/`ExtensionHost` 搬入** SQLite DDL 禁令（`VIEW`/`TRIGGER`/FTS5/CTE）、首词正则误杀 `REPLACE INTO`/写 CTE、3s 事务 `SIGKILL` 与 1,000 行返回硬拒（`A-44`/`45`/`46`）以及沙箱 7 大反模式（200ms `/bin/ps`、Homebrew Cellar `.dylib` 封闭白名单、`RateBudget`、`outcome.uncertain` 毒化等，`A-67`）；补清 3 处遗漏的 `100000000` 客户端同步上限（`A-49`）、`owner_files` 满 1,001 条永久锁死（`A-50`）与明文禁止导出第三方插件分库（`A-52`）；拆除代理禁 `gzip`/3xx/非 443 端口/系统代理、34 家 SaaS + 9 家 OAuth 封闭白名单与 `isPluginConnectionRecordKey` 禁 `/`/`:` 封杀 `owner/repo`（`A-54`/`55`）；拆除 AST 字面量提示词锁、非 Anthropic 模型合同层拒 `thinking`、6 处额外付费 AI/生图弃果门（含 `image.ts:186` 分块 `drop()`）、强制先去设置手动生图才放权、插件 Agent 遇 `awaiting-input` 即杀与敏捷斐波那契故事点硬锁（`A-58` ～ `A-63`）。
2. **Category B-1 — 20 个原生插件越权替用户做判断（`BP-01` ～ `BP-364`，`113-6`）**：
   - 清零 10+ 插件付费 LLM/生图后因脆模板或 1 键击漂移静默毁果（`coding`/`cognia`/`dataset`/`feed`/`images`/`inbox`/`issues`/`pages`/`todo`）；拆除极端状态锁与反人性只读冻结（`goals` 8 重门禁拒手动完成与回收站恢复必填理由、`risk` 单子动作 403 整页永久只读、`workflows` 停死无续跑、`work-brief` 单待定项锁整份保存、`cognia` 导入资料永久只读）；拆除静默删数据与秘密截断（`pages` 切标签静默删空白文档、`feed` 5+ 资料丢弃 100% 资料、`goals` 静默丢 <4 字步骤、`schedule` 7 天硬删错过提醒、`todo` 48h 丢提醒、`workflows` >20KB 整块替换）；拆除误杀正则与人为阻滞（`goals` `\bon[a-z]+\s*=` 误杀 `"once = 1"`、`coding`/`git` 将 Markdown `=======` 判为冲突标记、`goals` 220ms 人为点击延迟、17 插件各自硬编码 100MB 同步锁）。
3. **Category B-2 — 模块、横向服务、工作台与本地宿主越权替用户做判断（`BM-01` ～ `BM-1346`，`113-3` / `113-6` / `113-8`）**：
   - **高危止血（`113-3`）**：删除 `apps/local-host/src/computer/task-outcome.ts` 将已完成桌面轮次无条件改判 `failed`（`BM-1166`）；删除并发 `updated_at` 变动丢弃一次性 OAuth Refresh Token 永久砖化连接（`BM-1117`）；拆除 Work 侧隐藏版 A4 熔断器（`prologue-questions.ts`/`prologue-run.ts:619` 累计 2 次 `TOOL_ARGUMENTS_INVALID` 强杀整条在途 Run，`BM-227`/`252`）；修复 `overlaps()` 自我封杀 `.worktrees/` 与 `.claude/worktrees/` 及子代理主工作区编辑禁令（`BM-165`/`266`）；修复浏览器 `key()` 破坏 `Enter`/`Space` 与 SPA 重渲染焦点（`BM-1145`/`1146`）。
   - **工作台与全栈松绑（`113-6`）**：修复工作台 `PLUGIN_TAB_ICON` 白名单吞噬所有第三方/Studio 插件深链与 `collapsePluginStage` 篡改插件 DOM（`BM-857`/`858`）；修复工作记录页硬编码 `< 120` 天隐藏保存钮导致 `D-64` 90 天默认值根本无法保存（`BM-720`）；修复工作台硬灰掉所有非 Anthropic 模型的 Thinking 下拉（`BM-526`）；移除 15 分钟空闲强切用户对话（`BM-780`）、写批注禁用同意钮（`BM-755`）、600ms 自动保存抬高 `revision` 毁掉多轮试跑（`BM-693`）、超 4 分屏静默销毁隐藏 iframe（`BM-830`）与标签布局多 1 字段清空全部已保存工作区（`BM-569`）；清零 9 处额外付费 LLM 弃果陷阱（`draft-turns`/`organize`/`plugin-builder`/`context-onboarding-service`/`memory-extractor`）、记忆 0.85 二元重合自动盲删与窄正则误杀（`BM-282..313`）、会话 4 MiB 蒸发与路径含 `"auth"` 隐藏（`BM-323..329`）、置物架隐藏存资料与私插免责声明头（`BM-59..67`）以及局域网 HTTP Ollama / Azure `?api-version=` 封杀（`BM-1084`）。

### 5.5 插件创作台（Plugin Studio）彻底重塑为「特殊形态的 Coding Agent」（`113-5` & `113-8`，`PS-01..24` 清零）

彻底淘汰当前 **129 文件 · 14,496 LOC ＋ 4.14 MB 锁死回放夹具**的「10 阶段封闭 JSON-DSL 审讯机」（`PS-01..PS-24`：含 `agent-workflow.ts` 10 阶段瀑布、`agent-authoring.ts` 专有 DSL 展开、`horizontal/agent-host/src/adapters/plugin-builder.ts` 323L 阉割适配器、Jev 组件仲裁、`build-checks.ts` `3N+2` 次 macOS Seatbelt 重检、双遍无头 Chrome 9 图 `2px` 溢出锁、`packages/design-system/src/plugin-{component,presentation,surface}*` 15 文件 2,757L 封闭 11 组件 JSON 树渲染器、以及 `scripts/studio-replay*` + `tests/fixtures/studio-replay/` 380 份历史拒单锁死回放棘轮），以 **~1,500–2,000 LOC（净减 ~12,500+ LOC ＋ 4.14 MB）** 重塑为三大支柱：

1. **支柱一：特化 Coding Agent（复用同一条 Prologue Agent Loop，零重复造核）**：
   - 支持多轮自由对话、随时打断追问与统一 `ask-user`（自然根治 `BL-245`），在隔离插件工作区 `<studio-workspace>/<build_uuid>/` 使用标准 Coding 工具直接编写与 20 个官方内置插件 **100% 同构**的标准文件：`manifest.json`（唯一 `plugin_uuid`、展示名、声明式元数据——零版本号、零签名、零 `output_schema`/闭集锁）、`src/index.ts`（标准 `PluginDefinition` 跑统一 A1 `ExtensionHost`）、`src/client.ts` / HTML / CSS（跑统一 A2 `srcdoc` iframe，自由使用现代 CSS/SVG/Canvas 与可选设计系统令牌，彻底告别 11 组件 JSON 树）、`locales/*.json`（默认仅当前单语）与 `tests/*.test.ts`。
   - 打包/安装边界仅保留 **2 条 `C-10` 硬安全底线**：① 禁 npm lifecycle `scripts`；② 防 `../` 目录逃逸（`C-03`）。其余一切工程/UI/SQL/状态机/测试标准全走支柱二软指引与支柱三沙箱反馈。
2. **支柱二：Advanced Settings（`PluginStudioAdvancedSettings` — 用户可配开发标准直接注入 Builder System Prompt）**：
   - 在 Studio 侧栏/抽屉提供透明、结构化、每一项皆可开关与覆写的开发标准配置（持久化至轻配置）：① **代码与 SQL 质量**（建议索引与分页、长耗时响应 `AbortSignal`、可选能力降级、自愿按需状态机 `"off" | "when-needed" | "strict"`）；② **界面与体验**（可选 Molis 语义 CSS 变量与暗黑适配、窄分屏响应、无障碍基础、明确允许插件保留独特视觉风格）；③ **语言与文案**（默认 `"current-only"`，按需选多语与温和语气）；④ **沙箱自测深度**（`esbuild` + `ExtensionHost` 冒烟、核心路径单测、按需交互预览自检且不强求本机 Chrome）；⑤ **Agent 偏好**（默认继承工作台模型或按次覆盖、Thinking 档位、`maxTurns` 默认 40 可调高）；⑥ **`customInstructions`**（用户自由补充规则，优先级最高）。
   - 每轮启动通过 `renderStudioStandardsPrompt(settings)` 序列化为 Markdown 段直接注入 Plugin Builder System Prompt——**纯软指引，宿主永不悄悄硬拒、永不删掉 Agent 写好的代码、永不因某条软标准未满足而锁死预览或安装**。
3. **支柱三：Isolated Test Sandbox（隔离测试沙箱 ＋ 实时 `srcdoc` 交互预览 ＋ 用户始终可安装）**：
   - 复用 A1 `ExtensionHost` + A2 `srcdoc` iframe（零第二套运行时！），为每个构建分配独立临时分区目录 `<tmp>/studio-sandbox/<build_uuid>/`（临时分库 `libraries/<plugin_uuid>.db` + 临时 `owner_files/` + 内存临时权限放行集，绝不污染真实项目与真实 Home）。
   - 提供 4 个极简沙箱工具供 Coding Agent 自主迭代闭环：`sandbox_build`（毫秒级 `esbuild`，零 Seatbelt）、`sandbox_test`（真实临时 `ExtensionHost` 加载启停与跑单测，返回完整 stdout/stderr/栈跟踪）、`sandbox_invoke` / `sandbox_reset`（发真实 action/HTTP 路由验证 SQLite 读写与清库重测）、`sandbox_preview`（刷新右侧真实可交互 `srcdoc` iframe 实时预览窗）。
   - 用户亲自在右侧实时体验后，点击**始终可用的一键「安装到当前项目 / 安装到 Home」**（同 `plugin_uuid` 原地覆盖保留原分库与永久权限；任何 L2 警告只清晰展示、绝不阻断用户安装决定）。

---

## 六、Zero Dead Code、门禁/CI 瘦身与 45 条黄金 E2E 账单

### 6.1 双仓生产死代码清零账单（`113-3` ～ `113-8` 随拆随清，关门归零）

- **签名、信任分级与双轨插件宿主（`113-5` / `113-8`）**：整删 16 个纯签名生产/脚本文件（1,422L）+ 47 文件外科剥离（~4.5–6K L）+ `packages/plugin-sandbox/` 整包（18 文件 2,540L）+ `installed-*.ts` 重复宿主（22 文件 4,232L）+ `ProjectPluginPlatform`/`HomePluginHost` 冗余宿主 + DROP `plugin_publishers`/`plugin_runtime_release_artifacts` 表 + 10 错误码 + 5 动作 + 4 CLI 子命令 + 99 三语词条 + 11 份纯签名 `S-*.md` + 24 份专测（5,507L）。
- **刚性 Plugin Studio 审讯机与封闭 11 组件 JSON 树（`113-5` / `113-8`）**：净删/替换旧审讯机 **~12,500+ LOC ＋ 4.14 MB 回放夹具**（`horizontal/plugin-studio/src/` 10 阶段瀑布与 6 文件同步校验 ~3,900L、`apps/local-host/src/plugin-builder/` Seatbelt/Chrome/3x 验签 ~1,500L、`plugin-builder-surface.ts` + `installed-plugin-prompts.ts` 159L、`horizontal/agent-host/src/adapters/plugin-builder.ts` 323L、`packages/design-system/src/plugin-{component,presentation,surface}*` 15 文件 2,757L、`scripts/studio-replay*` + `scripts/replay-plugins*` 10 文件 1,378L + `tests/fixtures/studio-replay/` 4.14MB + 旧 Studio 专测 ~2,500L）。
- **插件版本升级、休眠升级连续性与冗余 Schema（`113-2` / `113-5` / `113-8`）**：整删 8 个插件升级生产文件（1,142L）+ 22 个休眠 Home/SQLite 升级连续性生产文件（3,424L）+ 6 个 Schema 校验文件（334L）+ ~25 个重型 `home-restore`/`home-snapshot` 日志文件（2,400L）+ `tooling/versions.json`（2,150L）+ 5 个版本/Schema 门禁脚本（594L）+ 全仓 2,270 处 `/* @version */` 注解 + 50 份版本/升级测试（10,374L）+ ~27 份重型恢复测试（4,200L）+ 24 份 `specs/upgrade-continuity/` 与 `S-upgrade-*` 与升级连续性相关待办文档（1,534L）。
- **Work 碎片权限、限制、多余分类与胶水（`113-3` ～ `113-8`）**：整删 `horizontal/agent-host/src/` 23+ 文件（`adapters/` 压减 ≥40%–50%）、`apps/local-host/src/` 30+ 碎片权限/限制文件与 5 条冗余内部网关、581L 自研多生态包管理器、空壳 `ConnectorHost` 与 82 个 `connector-*.ts` 收拢、6 个 `demo-*` 文件、`horizontal/evidence`、`horizontal/home` 第二首页引擎、`apps/workbench/src/` 22+ 死文件 + 4 份冗余 Tauri Capability JSON + 4 个退役插件残余目录 `plugins/native/{alchemist,plugin-builder,shelf,text-stats}` + `tests/fixtures/ending-review.js`（77 处死引），以及**全仓不干涉深扫新识别的 7 项死代码目标**：`apps/local-host/src/memory/memory-runtime-policy.ts`（265L）、`apps/local-host/src/connector-setup-retain.ts`（18L）、`apps/local-host/src/personal-page-http.ts`（36L）、`apps/local-host/src/web-entry-actions.ts`、`apps/local-host/src/observation-shell-entry.ts`、`apps/local-host/src/computer/task-outcome.ts`（59L）与 `apps/workbench/src/terminal/client-guard.ts`（含 `apps/workbench/src/styles/settings-task-grants.ts`）。
- **Prologue `packages/sdk/` + Rust Crates（`113-7`）**：整删 16–19 个取证/墓碑/礼仪/重复分类文件（`agent/core/input-handling.ts`、4 份 `node-storage-*`、`memory/core/{candidate-records,candidate-proposals,promotion,...}.ts`、`node-recovery-purge-authority.ts`、`orchestration/core/{checker-params,acceptance}.ts`、`mcp/core/input-schema.ts`、`host/plugin/node-headless.ts`、`session/core/intervene.ts`、`plugin/core/catalog.ts` 等），详见上游 `docs/slices/slimming-batch-113.md`。

### 6.2 门禁、CI、伪安全文档与测试瘦身计划（`113-2` / `113-7` / `113-8`）

1. **前置门禁与 CI 解绑（`113-2`，经用户确认精确 diff 后执行）**：
   - 删除 54+ 个纯内耗 `scripts/gates/*.mjs`（含 `browser-bundles`/`programs`/`fetch`/`graph`、`call-budget`、`giant-units`、`packed-statements`、`error-owners`、`version-declarations`、`initial-versions`、`content-versions`、`schema-patches`、`plugin-styles`、`plugin-name-exceptions`、`action-contract-snapshot`、`dom-events`、`doc-citations`/`backlog-refs` 等；注：`dual-instance.mjs` 由 `109-3` 提前退役）、`tooling/versions.json` + 3 个版本生成校验脚本，以及 135 份 `tooling/gates/*`（~2.35MB，含合并驱动）；清理 107KB `check-package-boundaries.mjs` 中过期的历史迁移扫描。
   - `scripts/check-health-gates.mjs` 重写为 **<30s 的极简 6 项真护栏**（密钥防泄、`native-checks`、`table-owners`、精简 `check-package-boundaries` + `project-sqlite-driver`、`test-import-splits`、精简 `translations`/`vendored-provenance`/`generate-plugin-registry --check` 与标准 Biome）；`doc-links`/`page-assets`/`first-screen`/`studio:replay` 降为按需工具。
   - 删除 `.github/workflows/visual-audit.yml`（**明确保留 `roadmap-board-sync.yml`、`release-macos.yml`、`ci.yml`、`full-suite.yml`**）；`ci.yml` PR 阻塞并发从 24 压至 7–9 Runner；删除 93 门禁自测 + 98 视觉/组件板 E2E。
2. **伪安全/签名/升级文档与测试终极革命（`113-8`）**：
   - 删除 38 份纯伪安全 `S-*.md` + 11 份纯签名 `S-*.md` + 10 份 `S-upgrade-*`（连同 `specs/upgrade-continuity/` 与 10 份升级连续性相关待办），其余安全文档统一映射到 Bucket C `C-01..C-12` 清晰索引；删净废弃错误码、孤儿 `zh`/`en`/`ja` 词条与 `ending-review.js`。
   - 删除 50 份版本/升级测试 + 24 份签名专测 + ~27 份重型恢复测试 + 33 纯伪安全 + 22 专锁 D-xx 测试；改写/拆半混合/脆文案测试；将 196 个 12 域碎片权限测试收敛为 **10–15 个统一权限矩阵单测**；330 个非黄金 E2E 下沉为毫秒级单测/HTTP 测试；425 个微文件并入 ~80 主测；`full-suite.yml` 从 60 分片压至 12–15 分片。
   - **重点补强真防线**：专项补强 `C-07`（按真实 OS PID 识别 Molis 自身窗 + 钥匙串/密码管理器/系统鉴权硬屏蔽 + 一键急停）与新 `C-10`（统一单扩展进程密钥隔离 + 统一 `srcdoc` 隔离 + 手动停用即时断权）回归测试，同步补齐 Prologue `B-17..B-22` 与 `J6-01`/`J6-02`/`J8-01`/`AH-25`/`ACC-02`/`DSK-16`/`pages /` 生产 P0 回归。
3. **保留并重构的 45 条黄金 E2E 主旅程（文件级 `before()` 复用 Chrome ＋ 零 `≥500ms` 硬 `sleep`）**：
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

- **`113-1`（PR0，无前置立即可行）**：本总规范、决定 70、`batches/113.md`、受影响既有 `batches/*.md`、5 条 BL 墓碑、双仓 `AGENTS.md` / 开发流程 / 三大 Skill / Studio 提示词防线前移、Issue `#1743` 与 `gh-pages` 需求图同步。
- **`113-2`（PR1，等 `109-1..3`、`113-1`，改门禁/CI 前用户确认精确 diff）**：形式主义门禁、`tooling/versions.json` 及 5 个版本/Schema 脚本、107KB 边界脚本历史扫、冗余 CI 作业（保留 `roadmap-board-sync.yml`）与门禁自测前置解绑。
- **`113-3`（PR2，等 `113-2`）**：建成唯一长期 `UnifiedPermissionService`（默认 `permanent` + 显式 `once`、卸载重装不清理、**域内跨能力默认放行 `via: "scope_default"`**、10 类行为即授权、11 个跨时间模块薄三口收口、清零 10 卸载清权/15 TTL/14 哈希作废与 `XC-W01..W50` 权限面）+ 目录两层模型 + `CallPrincipal`/`EffectClass`/6→1 内部网关 + 全域审批/Git/Worktree/OAuth/MCP/终端/浏览器/Computer Use 松绑（含清零 `BM-1166`/`BM-1117`/`BM-227`/`252`/`BM-165`/`266`/`BM-1145`/`1146`/`A-29`/`A-36`/`A-54`/`55`）。
- **`113-4`（PR3，与 `113-3` 并行）**：**全插件统一独立分库 WAL**（撤销原 `D-65` 并表，6 遗留插件迁出 `molis-work.db`，删 `databases.project` 与双宿主留唯一 `PartitionPluginHost`，严禁搬入 `A-44..46`、同步清 `A-49`/`50`/`52` 与 `XC-W` 插件间调用/自用围栏）+ Home 69→4 存储收敛 + Artifact/ProcessItem 合表 + 6→1 Home CAS + 4→1 调度 + 消 160 条哈希动作 + 消 `"personal"` 四义与 `personal-space/` 异形目录 + `B-01..16`/`D-64`/`D-68` 与无限分屏按需懒加载。
- **`113-5`（PR4，等 `113-3`、`113-4`）**：**插件彻底大一统 ＋ Plugin Studio 重塑为特化 Coding Agent**（100% 删签名/信任分级/吊销、唯一 `plugin_uuid` 允许同名交 AI 判断、删插件版本号与冗余 Schema 校验 + 可选轻量迁移工具包 `supersedes`、统一单扩展进程 `ExtensionHost`［删 Seatbelt 与 4,232L 重复宿主，严禁搬入 `A-67`］、迁 `goals` 统一懒加载 `srcdoc` iframe［废原 `D-66` 双轨，严禁搬入 `A-01`/`02`、清 `A-12`/`16`/`22`/`66`］、**落地 §5.5 Studio 三支柱：特化 Coding Agent + `PluginStudioAdvancedSettings` + Isolated Test Sandbox**）+ 双套出站 MCP/空壳 `ConnectorHost`/581L 包管理器/AnySearch/`knowledge.db` FTS5/`memory.db`/`regenerable_demo` 清理。
- **`113-6`（PR5，与 `113-5` 并行，等 `113-3`/`113-4`）**：12 类自有资产 `D-16` 秒存秒删 + 根治 `?desktop=1` + 9→2 表面注册与侧栏 2 传输 + 两套项目首页二合一 + 5 套聊天共用底座 + 7+ 层设置收 3 层 + `image-api`/`typesafe` 并入统一模型供应商 + 7→1 `EntityRef` + `home-restore` 轻量热备 + 批量清理 `BP-01..364` 与 `BM-01..1346`（含 `BM-857`/`858`/`BM-720`/`BM-526`/`BM-780`/`BM-693` 等 20 插件/工作台/桌面/业务流越权干涉与 `XC-W` 跨能力遗留），**严守 `D-13` B 与 `D-40` B**。
- **`113-7`（PR6，等 `113-2`，上游可提前并行）**：上游 `molis-prologue` 全 29 模块 + 双 Rust Crates 松绑、12 项 P0 去过度分类（`PS-01..16`）、去插件版本/SemVer/Schema 锁、默认永不过期与持久化长期授权、**清零 `XC-P01..P28` 跨能力壁垒**（删 `freezeRules` 禁通配放行硬拒、子代理完整继承父工具/网络/记忆/`UiTarget`、修 5 处 `capabilities: systemTools` 截断、`run-script`/`invoke-skill` 透传 `onAwaiting`、修 `tauri.ts:525` `beforeDispatch` 首轮崩溃）、CI 瘦身，经用户确认具名提交后完成唯一一次 `vendor/prologue-sdk/` 换包（`91-2` 零重复换包）。
- **`113-8`（PR7，等 `113-3..7` 全合）**：全仓 Zero Dead Code 终极清零（含 22 休眠升级文件、2,270 `@version`、24 升级文档、11 签名+38 伪安全 `S-*.md`、旧 Studio 4.14MB 380 份锁死回放夹具与 7 项新识别死文件）、测试与 482→45 黄金 E2E 革命（含 3–5 条 Studio Sandbox 真实冒烟测试替代旧回放引擎）、重点补强 `C-07` 与新 `C-10` 回归，解锁 `110-1`。

---

## 验收标准

| 编号 | 对应子项 | 可验证标准 |
| :---: | :---: | :--- |
| **SLIM-01** | `113-1` | 决定 70、本规范（`SLIM-01` ～ `SLIM-18`）、`batches/113.md`、受影响既有批次、5 条 BL 墓碑、双仓 `AGENTS.md`/三大 Skill/Studio 提示词（含不干涉原则、域内跨能力默认放行与 Studio 重塑方向）、Issue `#1743` 与 `gh-pages` 需求图（含修复 `build_data.py` 决定正则后无环 `layout()`）全部同步通过，且 `pnpm studio:replay` ＋ 隔离 `smoke` 与现行文档门禁全绿。 |
| **SLIM-02** | `113-2` | 经用户确认 diff 裁撤 54+ 废门禁（含 `tooling/versions.json` 及 5 个版本/Schema 校验脚本）、135 份门禁快照、`visual-audit.yml` 与门禁自测/视觉爬虫后，`pnpm health:check` 在 30 秒内通过极简 6 项真护栏，`ci.yml` PR 并发压至 7–9 Runner，`.github/workflows/roadmap-board-sync.yml` 保持正常同步。 |
| **SLIM-03** | `113-3` | 全栈所有域权限裁决、11 个跨时间业务模块与主体识别（`CallPrincipal` + 唯一 `isDirectHuman()`、单一必填 `EffectClass`、6→1 内部回环网关）100% 经唯一 `UnifiedPermissionService`（`check`/`recordGrant`/`onRevoked`）出入；授权按稳定 `(scope, subjectKey, capability)` 持久化且默认 `permanent` 长期有效（仅显式 `once` 为单次），跨重启/升级/切分支/工作树变动/卸载与清数据卸载后重装绝不清理（清零 10 处卸载清权、15 处人工 TTL 与 14 处环境/哈希/inode 自动作废），10 类自然行为落实行为即授权零二次弹窗；放宽不杀在途、手动撤销即时停写（`C-09`），全仓零平行 `*-authority.ts`。 |
| **SLIM-04** | `113-3` | 目录两层极简模型（OS 授权默认永久可读 + 项目每目录独立只读/可读写，删 `SourceKind`/`bound_by` 魔术前缀与 `inode` 撤权）及 `D-20` ～ `D-27`/`D-29`/`D-35`/`D-44`/`D-60` ①③/`J6-01`/`J6-02`/`J8-01`/`J8-02`/`J8-09` 全部行为畅通：人类 UI 点本地可逆 Git/文件/终端/回退免批直行，远端/破坏操作无 24h TTL，pre-commit 失败零锁仓，OAuth 后聊天续话零 `commit_held`，后台满 5 任务改排队不拒单。 |
| **SLIM-05** | `113-4` | 剩余 6 个遗留插件（`goals`/`feed`/`coding`/`schedule`/`risk`/`inbox`）全部迁出 `molis-work.db` 进 `<partition>/libraries/<plugin_uuid>.db` 并全员启用 `WAL + NORMAL` + 懒打开连接池，彻底删除 `databases.project`/`databases.home` 与双套宿主（仅留唯一 `PartitionPluginHost`，`shelf` 归纯平台服务）；Platform Home 69 存储入口收敛为 4 块内聚存储（`home.db`/`search.db`/`observation.db`/`blobs/`+`security/`+`agent-runtime/`）；完成 Artifact+ProcessItem 合表、6→1 Home CAS（撤 `horizontal/evidence`、Shelf 切 CAS）、4→1 调度表、消灭 160 条动态哈希 `sdk.artifacts.*`，以及消除 `"personal"` 四义碰撞、`local`/`personal` 功能互斥与 `personal-space/` 异形目录（统一 `<Home>/projects/personal/`）。 |
| **SLIM-06** | `113-4` | `B-01` ～ `B-16`（含 `B-04` `host-complete-text` 单次开 `models.db`）与 `D-64` 独占记忆 `<5ms`、观测去重及日常裁判 `n=1` 实测达标；前端首屏与无限分屏仅渲染当前可见 N 格（后台隐藏不预建）、移除对所有 iframe 无条件注入 404 KiB `/desktop/pty-client.js`、构建期 `esbuild`/gzip/brotli 预压缩与指纹资源 `immutable` 强缓存及 `<80KB` 外壳核心词包落地生效。 |
| **SLIM-07** | `113-5` | 100% 删除全仓运行期与安装期签名/Ed25519/发布者公钥/信任分级/吊销体系（16 整文件 + 47 文件剥离 + DROP 2 表 + 10 错误码 + 5 动作 + 4 CLI 命令 + 99 三语词条，仅展示层可选 `official` 标签）；废止双轨执行与 macOS-only Seatbelt（删 `packages/plugin-sandbox` 与 4,232L 重复 `installed-*` 宿主），全员插件统一跑在同 1 个独立 `ExtensionHost` 扩展进程（密钥/DB/权限留 `local-host` 守 `C-02`、全平台一致）；将 `goals` 迁入 `clientFactory`，全员插件 100% 统一按需懒加载 `srcdoc` iframe（无限分屏仅挂可见 N 格，创作台/外部插件共享同一完整前端渲染能力），新 `C-10` 隔离拒绝测试全绿。 |
| **SLIM-08** | `113-5` | 彻底取消插件版本号体系（SemVer/升降级/回滚、`upgrades[]`、`sameJson`、8 升级文件、运行时 `output_schema` 校验、938 处 `additionalProperties: false`、动作 `@1` 后缀与严格 `schema_version` 拒读）；全链路 6 套插件标识坍缩为唯一 `plugin_uuid`；允许同名插件与同名动作共存，`CapabilityRegistry` 按 `(plugin_uuid, capability_id, project_id)` 建键、清零 14 处 `found !== "one"` 硬失败、`find-capabilities` 取消 8 条截断完整返回 `{ plugin_uuid, name, official, summary, capabilities }` 交 AI 判断；提供可选轻量迁移工具包供声明 `supersedes: <旧 uuid>` 的新插件自行导入旧分库数据并可选继承旧权限（旧库留作备份）；同步落地 `D-08` 六阶段、修通 `BL-245`/`BL-sandbox-schema-required`/`BL-plugin-id-length-limit`（`BL-128` 仅留构建期警告）与删除 `regenerable_demo` 特殊项目种姓。 |
| **SLIM-09** | `113-5` | 双套出站 MCP Client 合一为唯一引擎与单表（删 4 份出站 MCP JSON 与重复 `stdio` 启动器）、删空壳 `ConnectorHost` 并收拢 82 个 `connector-*.ts` 为 5–8 个模块、删僵尸 `ConnectorAuthKind` 并合并 OAuth Device Code、废除 581L 自研多生态包管理器改探测复用本机 CLI（4→1 `resolveLocalExecutable`）、AnySearch 降为标准 `WebSearchDriver`（删单查 `:memory:` SQLite + SEL）、删 `knowledge.db` 第二套 FTS5 并入 `search.db`、压缩 `memory.db` 9→≤3 表、合并官方 Skill 目录（`plugins/content` + `packages/system-skills`）与 4 个官方集成包。 |
| **SLIM-10** | `113-6` | 跨场景 12 类用户自有资产（`D-16`）全部实现一步直存秒生效＋撤销 Toast；11 处 `window.confirm` 与全屏 `inert` 归零；10+ 处付费 LLM 后快照弃果、20 插件高频缺陷（`pages` `/` 偷删字、`feed` 永久墓碑、`quota.ts:5` 硬断言、`risk` 仅搜 `goal`、`diff` 拒同项双目录等）、`ACC-01`/`02`、`DSK-16`/`20`、`AH-25`（跨协议切模型 + `prompt_cache`）、`D-11` Shelf `copy_out` 与跨项目引用、`D-19` 手贴内网 URL 与去 `dns.google` 卡顿、`D-58` ①②④、`D-60` ②④、`D-61` 与 `D-63` `GATEWAY_TOOLS.direct` 全部验证通过。 |
| **SLIM-11** | `113-6` | 根治 `?desktop=1`（删 17 文件穿透、全页正则改 `href` 与首屏 `location.replace` 重载）；9 套内置组件/表面注册表收口为「插件目录 + 平台表面注册表」（单侧栏 4→2 传输、砍半 `shell-page-exceptions` 至 ≤10）；两套平行项目首页引擎二合一为单一声明式布局首页（撤 `home-pages.db`）；5 套聊天管线共用 1 套 `molisComposer` + 1 套 `EventSource` SSE + 1 套压缩附件 + 1 套服务端 `renderRichText`；7+ 层设置收口为 `Device`/`Home`/`Project` 3 层并废 `/capabilities` 双根与 302 弹跳；`image-api`/`typesafe` 并入统一 `ModelProviderRecord`（原生支持 Ollama 无密钥）；7 套对象引用收口为唯一 `EntityRef`、`runtime_context_bindings` 直加 `project_id`、精简 `home-restore` 为 ~350L 轻量热备/APFS 克隆（`D-57`）。 |
| **SLIM-12** | `113-6` | 严守 5 项用户保留边界中的产品交互约定：`D-13` B（个人助理默认盲＋设置一键总开关读全部个人项目摘要、修复 `AST-29` 历史抹除、读正文仍按次弹窗询问）与 `D-40` B（**完整保留首次启动多步向导与桌面端二进制全屏更新确认页本体**，并交付新建项目就地秒建＋空闲 `⌘Q` 免弹＋轻量菜单栏托盘状态速览）。 |
| **SLIM-13** | `113-7` | 上游 `molis-prologue` 完成全 29 模块＋双 Rust Crates 松绑与 12 项 P0 去过度分类（含 `B-17` ～ `B-22`、`D-15`/`D-19`/`D-20`/`D-22`/`D-31`/`D-32`/`D-36`/`D-46` ～ `D-53`/`D-59`/`D-62` ～ `D-64`、窗口 A1/A3、删除 A4 过激熔断、撤销 `D-04` 原子插件升级与 `D-48` `packVersion`、`PS-01`..`PS-16` 消除 6 套策略网格/`EffectKind` 5→3/`AgentMode` 4→2/去 3 档 `workspace` 模式/删 `node-headless.ts`/统一 SQLite WAL/同步 Rust 合同/`memory/` 双表合一/删 `intervene.ts` 与 `acknowledge-inputs` 25 死枚举），且 `effect-policy` 审批默认永不过期（`Infinity`）、支持持久化长期授权与重启恢复、Node/Tauri `roots`/`network`/`sandbox` 持久化恢复、`PluginInstaller.disable/uninstall` 绝不清用户授权；经用户确认上游具名提交后在 Molis Work 完成唯一一次 `vendor/prologue-sdk/` 换包（`91-2` 零重复换包）并完成 Prologue CI 瘦身。 |
| **SLIM-14** | `113-8` | 休眠升级连续性引擎、全仓版本注解与签名死码彻底清零：整删 22 个休眠 Home/SQLite/带版本文件升级连续性生产文件（3,424L）、`sqlite-baseline.ts` `:memory:` DDL 比对、~25 个重型 `home-restore` 日志文件（2,400L）、全仓 2,270 处 `/* @version */` 注解、24 份 `specs/upgrade-continuity/` 与 `S-upgrade-*` 与升级连续性相关待办文档（1,534L）、11 份纯签名 `S-*.md` + 38 份伪安全 `S-*.md`、50 份版本/升级测试（10,374L）+ 24 份签名测试（5,507L）+ ~27 份重型恢复测试（4,200L），仅保留 ~250L 最小 `C-12` 护栏（单 Home 写锁 + `CREATE TABLE IF NOT EXISTS` + 同步多端冲突出口）。 |
| **SLIM-15** | `113-8` | Zero Dead Code 全仓清零终验通过（无废弃权限/限制/签名/升级死文件、旧 Studio 4.14MB 回放夹具与 7 项新识别死文件归零、4 个退役插件残余目录与 `ending-review.js` 死引归零、`agent-host/src/adapters/` 压减 ≥40%、废弃错误码与三语死键归零）；482 E2E 收敛为 45 条复用 Chrome 且零 `≥500ms` `sleep` 的黄金 E2E，196 碎片权限测试收敛为 10–15 统一矩阵单测，425 微文件并入 ~80 主测，`full-suite.yml` 压至 12–15 分片。 |
| **SLIM-16** | `113-8` | 全部 12 条 Bucket C 硬安全底线测试（含重点补强后的 `C-07` 真实 PID/钥匙串/急停回归与重写后的 `C-10` 统一单扩展进程 + `srcdoc` 隔离 + 分区库边界 + 手动停用断权回归）、极简 6 项 `pnpm health:check`、`pnpm boundary:check`、`pnpm test:security`、`pnpm test:contracts`、新 Studio Isolated Test Sandbox 真实冒烟测试与 `full-suite` 全绿，正式解锁 `110-1`（全员独立分库统一同步/推送链）。 |
| **SLIM-17** | `113-5` / `113-6` / `113-8` | **不干涉原则（Non-Interference Principle）与 Plugin Studio 重塑为特化 Coding Agent**：全栈清零核心越权干涉（Cat A `A-01..70` 含零全局 DOM 劫持、零 `offersSources: !framed`、数字开头 UUID 路由、零 `refuseSharedTextPrefix`、放行 GraphQL/RPC `query` 与标准 SQLite/gzip/3xx/自托管/非 Anthropic Thinking、清 6 处额外付费 AI/生图弃果门与沙箱 7 反模式；Cat B `BP-01..364` 与 `BM-01..1346` 含 `BM-1166`/`BM-1117`/`BM-227`/`252`/`BM-857`/`858`/`BM-720`/`BM-526` 及 7 项新死文件），仅强制守卫 Bucket C `C-01..C-12`；旧 129 文件 14,496L + 4.14MB 刚性 Studio 审讯机/11 组件 JSON 树/380 份锁死回放引擎彻底退场，新 Plugin Studio 三支柱（复用 Prologue 循环直写标准 `PluginDefinition` TS/HTML/CSS 的特化 Coding Agent、`PluginStudioAdvancedSettings` 可编辑开发标准注入 Builder System Prompt、临时分库 + `ExtensionHost` + 实时 `srcdoc` 预览的 Isolated Test Sandbox 且一键安装按钮始终可用）实测通过。 |
| **SLIM-18** | `113-3` / `113-5` / `113-7` | **作用域内跨能力默认放行（`via: "scope_default"`）**：`UnifiedPermissionService` 与 Prologue 4 级策略 Port 全面落地作用域内默认放行——同分区已启用插件互调（动作/产物/场景/端口连线/连接器/目录）、插件调用平台服务、Coding/项目 Agent 与插件调用已启用技能/知识/已连 MCP、子代理/工作流/定时任务/Fork 完整继承父级已授权工具/网络/记忆/挂卷与 `UiTarget`、`run-script`/`invoke-skill` 透传 `onAwaiting` 且不双门拦截，全部在零二次弹窗、零 `consumes`/微权限白名单下直接通过（清零 Work `XC-W01..W50` 与 Prologue `XC-P01..P28`，含删除 `effect-policy/core/rules.ts` 禁通配放行硬拒与修 `tauri.ts:525` `beforeDispatch` 首轮崩溃），同时 Bucket C `C-02/03/04/05/06/07/08/09/11` 与 `D-13` B 个人助理隔离 100% 硬守零降级。 |
