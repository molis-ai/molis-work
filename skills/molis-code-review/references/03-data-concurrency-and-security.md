# 三、五大唯一主链、全量权限 100% 过 UPS 专项、数据保存语义与并发安全底线

本分册核查系统架构骨架的唯一性、**全仓所有权限是否 100% 无死角走 `UnifiedPermissionService`（UPS）**、SQLite 数据完整性、异步并发交错下的 `C-09` 零写铁律，以及 `C-01..C-12` 硬安全底线。

## 1. 五大唯一主链核查（严禁第二条绕路）

逐包追踪真实运行入口（Web UI、桌面壳、CLI、外部 MCP、后台定时与子代理），确认以下五条主链在全仓各有且仅有一套实现，无任何私有旁路：

| 主链 | 全仓唯一合法路径 | 重点排查的违规旁路 |
| --- | --- | --- |
| **1. 权限链** | `UnifiedPermissionService`（`horizontal/permissions`：`check` / `holdsService` / `recordGrant` / `onRevoked` / `revocationSignal`） | 见下节「全量权限 100% 过 UPS 专项深审」七大破窗点 |
| **2. 插件链** | `PartitionPluginHost` + 按 `local_access` 分档 `ExtensionHost`（至多 4 进程，副本试换时另多 1 个，`A9`）+ 分区独立 WAL 库 + 懒加载 `srcdoc` iframe | 内置插件同进程特权、共用 `molis-work.db` 遗留表、未打开就预挂全部页面、按固定数量强制回收隐藏框（`D17`）、插件越界访问外层文档 |
| **3. 模型链** | `horizontal/models`（选型、连接与发送前后核对）-> `horizontal/agent-host`（全仓唯一 `@prologue/sdk` 依赖方）-> `@prologue/sdk`（Local Host 仅接线与路由） | 业务模块或插件直连厂商 HTTP API、绕过 `agent-host` 私调 SDK、多进程争抢同一 Home 模型运行时 |
| **4. 动作链** | `ActionService`（`[provider_id, capability_id, project_id]`）+ 唯一回环网关 `/api/internal/action-service` | 调用方从 JSON 请求体自报 `actor`/`user` 身份（必须由宿主注入 `ActionCallContext` 并经 `isDirectLocalPerson(caller)` / `isDirectPerson(caller)` 校验，且网关入口拒绝自称 `agent:` 的外部客户端）、漏标 `EffectClass`、绕过动作服务直接调处理器（输入检查与权限核对随之一起跳过，处理器里“schema 已保证”的前提也不再成立） |
| **5. 刷新链** | 插件写后发精准作用域 `invalidate(target)` -> 外壳唯一 leader-elected 复用 `/api/events` SSE -> `host.onRefresh` + `(plugin_uuid, partition_id, revision)` 切片缓存；页面跟随一轮进度或任务板的流，都走窗口共用的一条连接（`plugin-shared-streams.ts`） | 新增一条长连接却没算过总数（浏览器对同一地址最多六条，左右分屏加侧栏会同时开着）、外壳散落 `setInterval` 轮询、盲目全局广播刷新、非语言切换调 `location.reload()` / `refreshShell`（`D10` 已删）、臆测 TTL 缓存过期 |

## 2. 全量权限 100% 过 UPS 专项深审（零旁路、零空回退、零平行账本）

对照 `@molis-ai/molis-work-contracts/platform/permissions` 与 `horizontal/permissions`，在全仓逐包逐入口排查「有没有任何一处权限、开关、放行规则或信任判断没过 UPS，或者只在表面过了半截 UPS」：

### 2.1 十类权限域全覆盖核对表（缺一域即算脱管）

逐一核查以下 10 类授权与开关是否 **只经 `UPS.check` / `UPS.holdsService` 同步裁决**，长期授权以 `home/home.db` 的 `permission_grants` 为唯一存储（无 Home 隔离单测用 `memoryPermissionDatabase()`）。不是每种许可都落这张表：一次许可（`lifespan: "once"`）只供绑定的那次调用消费一次，外部客户端的会话许可只在内存、重启即清，档位默认（`tier_default`、`scope_default`）是求值结果，审批决定与执行回执各在决定库和原执行记录里。按合同逐种核对存在哪、谁能消费，不要把它们都当成长期授权表的行：

1. **工作目录两层读写与插件单目录授权**：
   - 项目文件夹仅按稳定 `dir_id` 存 `dir:read:<dir_id>` / `dir:write:<dir_id>`（绝不用 inode）；文件写入**只看 `dir:write:<dir_id>`**（不看项目信任档位），只读目录对本人也拒写；任何 `local_write` 若带未解析到已登记目录的 `resourcePath`，即使持单次授权也绝不得放行。
   - 插件经 OS 选择器获授的单目录读取统一记 `plugin:dir:<canonical_path>`（`action_as_grant`）。插件目录入口只做单次完整 UPS 判定并保留原始拒绝（不得吞掉非 `C-03` 拒绝）；动作指向 Git 工作树时，按工作树来源已登记项目文件夹解析授权并在每次使用时原地复核。
2. **项目命令信任档位与精确命令放行**：
   - 项目信任档位（`trust:workspace-auto` vs `cautious`）与无沙箱知情放行（`trust:commands-without-sandbox`）全走 UPS（口径见 [`S-command-sandbox-consent.md`](../../../docs/system/security-invariants/S-command-sandbox-consent.md)）：核查任何命令自动答复先看系统沙箱，无沙箱时长期放行不作答、知情同意只认本人，撤回即停在跑命令；精确命令键（`exec:cmd:<摘要>`）与同类文件键（`exec:cmd:files:<摘要>`）由执行方从原提案得出（不凭前缀或审批卡展示文案判定覆盖），绝不在 Coding 或助理私存命令白名单。
   - 会让 AI 一轮连到外面的新入口，要在请本人批准之前和真正发出的地方都问 `RoundNetwork`（`prologue-network.ts`）；断网时没法保证不联网的（没有沙箱的命令、外部 MCP）直接拒绝，不能放过去再说明。用到网络服务的动作要在声明里写明（`external`、`external_send`、`account` 或该服务的权限），否则断网拦不住它。macOS 沙箱命令的本机端口使用同样绑定 `RoundNetwork`（断网即停包括回合后留存的端口进程），且命令与文件工具均须跨本安装全部 Home 硬阻凭据目录（`C-02`）、侧栏浏览器只走管道不开监听端口。
   - 反过来也要看多拦：新增一次询问，要说得出守的是哪条边界（写到工作区外、密钥、对外发送、撤权）。沙箱已经守住的，或本人已经允许过、范围没变的，不再问第二次；子任务和主对话用同一套规则。
   - 新增一条自动作答，要有一条真实回合的测试（从模型发起到不出卡、执行完），只测匹配函数会漏掉没接上的调用点。认命令时先问「前面的选项会不会把它吃掉」：只认排在最前或列明选项之后的子命令，其余照问。
   - 开关类的限制要分两处查：请求批准之前，和批准之后真正发出的那一刻；两者之间本人可能改了主意。
3. **插件本机访问与宿主平台服务**：
   - `local:files`、`local:network` 存于 `home` 域，仅凭已存 allow 放行（绝不走 `scope_default`），撤销或关开关必须写同键显式 `deny` 防重装自开；`supersedes` 读旧库统一走 `plugin:read-predecessor:<uuid>`。
   - 插件使用一切宿主平台服务（`services.*` -> `service:<permission>`）**必须 100% 调 `UPS.holdsService`**（效应由宿主服务表唯一决定，绝不信插件自报效应；分区显式 `deny` 优先于 `home` allow；触及本机的服务绝不借 `use: "read"` 走默认放行）。
4. **动作调用、工具与助理逐项策略开关**：
   - 动作级授权（`action:<capabilityId>`）、工具级与三类默认开关（`default:<effect>`）统一在 UPS 存三态答案（`allow` / `ask` / `deny`，单项优先于整类，优先级 `deny > ask > allow`，切回「每次都问」须同步作废既有 `allow`；决定 143）。AI 仅在命令声明 `undo` 或 `nothing_to_undo: true` 且未设「每次都问」时免问，严查借 `nothing_to_undo` 掩盖真实写入；声明 `deletes: true` 的可恢复删除仅对本人对话内 AI 免问并入「最近删除」，对插件、工作流与外部 MCP 仍按不可逆删除拦阻（`S-agent-undo`、`S-irreversible-callers`）；同轮同类多项合成一张确认卡时，逐项可取消勾选且执行前须按勾选项逐条复核（`S-answered-together`）。确认业务库无平行策略列（调用链见 `docs/system/CALL-CHAINS.md`）。
5. **外部连入 MCP 客户端与向外调用的 MCP 服务**：
   - 连入客户端（`mcp_client:<clientId>`）：每个空间独立开关 `client:use`（关则该空间全拒 `C-09`）+ 提供方限定键 `capability.mcpAction(providerId, capabilityId)` + 首次访问个人空间的会话期内存授权 `lifespan: "conversation"`（绑定 `runtime_session_id`，重启即清）。
   - 向外调用的 MCP 服务（`mcp:<serverId>`）：`serverId` 严禁含冒号（防 `mcp-tool:<serverId>:<toolName>` 键注入碰撞），工具调用与撤权断连全走 UPS。本机 stdio MCP 默认在系统沙箱中运行，仅本人可按单个服务关闭隔离，AI 或插件不得代改（`S-36`、`S-mcp-session-pool`）。
6. **个人空间跨空间双向开关**：
   - `space:cross` + `space:use:<partitionId | "all">` 必须唯一读写自 UPS（核查个人跨空间入口与所有消费端，确认无旧私有权限矩阵残留）；未勾选时仅拦插件调用方、对助理/工作流/外部 MCP 按既有权限放行（`D4`）。
   - **内容跨到别的空间或别人那里时，守住边界，也别多拦**（多拦和漏拦都算缺陷）：
     - 只有两种情况该拦：别人送来的数据给它自己开了权限；本人没有给出去的内容被别的空间或别人读到。
     - 不该拦：本人已经点了发布、分享或移动，就算同意，不再弹窗；同一空间里的读取和普通写入照常默认放行；本人多台设备同步、恢复自己的备份，照常带上已有的设置和授权；某一部分带不过去时说明缺了什么，其余照常完成。
7. **四大用户自有资产修改权（取代版本锁）**：
   - `Skill`、`Character`、`judgment-rule`、`memory`、`prompt` 的新建/编辑/撤销/批量改动/导入覆盖，是否全部对**每一个目标资产 ID** 核验 `asset:edit:<kind>:<id>`？
   - 核查两张静态特例表未被私扩：`ASSET_MANAGE_PERMISSIONS` 仅限 `judgment-rule -> functions:manage`（且插件仅可新建/修改/停用，**删除仅限本人界面**）；`ASSISTANT_ON_REQUEST` 仅限本人直接开口的当前空间对 `assistant` 放行 `memory` `destructive`（`memory.erase`），插件/工作流/MCP/子任务一律硬拒。记忆「谁能用 / 谁会翻」读者开关统一归 UPS 按空间与卡片裁决（`S-memory-spaces`）。
8. **外部 AI 会话读写与控制范围**：
   - `sessions:scope:*`、`sessions:read` 与直接控制 `sessions:control` 必须分键持久化于 UPS；`sessions:control` 仅限本人面（`S-sessions-control-person`）、同一会话单写者、交接时不得预选「停原进程 vs 并行」（`S-sessions-person-decides`），撤权立即经 `onRevoked` 掐断在途读写与控制。
9. **GUI 界面操控总开关与站点/应用「记住」授权**：
   - 侧栏浏览器总开关（`operate:browser`）、桌面操控总开关（`operate:computer`）、通用界面操控（`operate:surface`），以及对具体网站（`browser:<origin>`）和桌面应用（`desktop_app:<bundleId>`）的不可逆操作「记住」批准（及文件上传点名批准），是否统一归入 UPS 体系？本机网页（`localhost`）不逐次问只给在项目可读写文件夹里干活的插件轮次，由项目的高效／谨慎档回答，本人可用 `operate:local-page` 改回逐次问；个人助理、外面的网站、局域网地址和上传照旧问（`S-surface-round`）。**重点排查任何本地配置文件或连接器配置是否形成了绕过 UPS 撤权链与「设置 › 权限与授权」总表的法外孤岛（已退役磁盘残件不得再被读取生效）！**
10. **工作期（`WorkLifetimes`）与后台/工作流执行许可**：
    - 工作期（`horizontal/agent-host/src/work-lifetimes.ts`）只管工作的起止与 `epoch` 隔离，**绝不附带任何权限**（`S-work-lifetimes`）；本人停下或从归档恢复的助理工作，均仅可由本人在原工作内亲手动作（`isDirectLocalPerson`）开新 `epoch` 续开并按当时实时 UPS 权限执行，定时/插件/子任务/旧队列及停止中/已删除工作一律拒绝（`S-stopped-work-reopen`）。`assistant.scheduled.run`（见[第四分册 §2.2](04-agent-os-and-working-pa.md#22-场景-skill-驱动安静准备与定时运行约束)）与 `workflow:<plugin_uuid>:<id>` 无人值守许可均须按独立主体/工作流隔离入 UPS，撤回即由 `onRevoked` 拦下排队读取；插件自主工作流须经宿主原处授权卡（`host.grantCard` + `trusted_grant`）开启，仅放行卡上动作及 `reads_project` 同项目只读，永不放行删除与外发（`S-unattended-work`）；跨插件派活「始终允许」落于派活方保留权限 `hand:<plugin>`（`S-agent-handover`）。

### 2.2 七大高频破窗点（逐处代码排查清单）

1. **严查可选参数 `permissions?: UnifiedPermissionService | undefined` 导致的生产空回退裸奔**：
   - 用 `rg 'UnifiedPermissionService.*\?|permissions\?:'` 全仓定位所有把 UPS 标成可选类型的构造函数、处理器与适配器。
   - **松紧区分定性**：
     - **死卡 P0 漏洞**：凡在**生产可达路径**上，漏传或传入 `undefined` 时用 `if (permissions)` / `permissions?.check(...)` 悄悄跳过权限核验、跳过 `onRevoked` 撤权订阅或回退到私有内存放行副本的，一律按 **P0 权限旁路**检出！
     - **须收紧 P2 隐患**：即便当前主生产装配已传入真实 UPS，只要生产构造函数或工厂本身内嵌了默认放行的宽松兜底桩（如恒真放行）供测试省略参数，仍属潜在裸奔面，应改为必传或 `fail-closed` 拒绝，并将宽松内存桩移出生产源码归入测试工具包。
     - **适当放行（仅记 P3 类型收紧备注）**：若生产宿主装配已 100% 必传真实 UPS 实例，可选签名仅服务于无 Home 的纯内存单测辅助函数，且未传时立即 `throw` fail-closed 或显式绑定 `memoryPermissionDatabase()`，则不构成安全漏洞，仅在确有必要时作为 P3 签名收紧备注，不夸大成 P0。
2. **严查私建平行权限表、JSON 名单、内存缓存快照或人工 TTL**：
   - 全仓排查 SQLite DDL、本地 JSON 文件与类字段中的 `grants` / `permits` / `allowlist` / `denylist` / `trusted` / `expires_at` / `ttl` / `*-authority.ts` / `*-policy.ts`。
   - 严禁把 `UPS.check` 的结果缓存在长生命周期变量里跨 `await` 复用（`UPS.check` 本身基于内存索引纯同步零磁盘 I/O，每次派发与写盘前必须现查最新状态）；严禁保留 `plugin-manifest` 对保留前缀（`RESERVED_CAPABILITY_PREFIXES`）的自授权漏检。
3. **严查手写 `principal.kind === "human"` 或自定义 `isPerson` / `assertPerson` 绕过权威本人谓词**：
   - 全仓搜索 `.principal.kind === "human"` 或自定义 `isPerson` / `assertPerson` / `isHuman` 辅助函数。
   - **UPS `PermissionCaller` 校验统一用 `isDirectHuman(caller)`；动作与入口的 `ActionCallContext` 校验统一用 `isDirectLocalPerson(caller)`（不限定 `LOCAL_PERSON_ACTOR_ID` 时用 `isDirectPerson(caller)`）**，严禁手写 `principal.kind === "human"` 或自定义 `isPerson` / `assertPerson` 绕过插件与场景绑定字段检查（UPS 写接口 `recordGrant` / `patchToggle` / `revoke` / `setDirectoryAccess` / `setProjectTrustTier` 均须在入口首行强制 `isDirectHuman` 守 `C-05`）。
4. **严查打乱或短路 UPS 唯一裁决顺序（Step 0 -> Step 5）**：
   - 对照 `permission-evaluate.ts`（唯一顺序）和 `permission-rules.ts`（每种权限一行）：不同权限的差别只写在表里那一行，不在顺序里或调用方按权限名另加分支；任何外围代码不得在调 `UPS.check` 之前凭「同项目插件」「已有 token」或「只读动作」提前短路放行，确保 **Step 0 硬安全底线（`C-02..C-07`、`C-11` 跨账号/未勾选跨空间、`resourcePath` 凭据禁读 `D5`）** 与 **Step 1 本人显式 `deny` / 插件已停用 / 只读目录拒写** 永远不可被绕过。
5. **严查非动作入口与旁路数据流漏过 UPS**：
   - 权限绝不只在 `ActionService` 入口核一次！逐一追踪以下 7 条旁路是否同样过 UPS：
     - `/api/events` SSE 及其他页面长连接推流：建连、每帧发出与断线重连 `Last-Event-ID` 回放前都当场复核授权与归属，撤权或切账号即断；慢读者不在服务端无界排队（合并进下一帧，或丢弃后补一帧 `reset` 让页面重读）；正常结束与被切断对页面可区分；
     - `system.search` 全文检索、`horizontal/knowledge` 召回过滤，以及「不让 AI 读」标记在搜索、对象读取、列表/嵌套引用与插件自读送模型（`caller.kept_from_ai`）全链的一致排除（不误拦本人直读）；
     - 分页列表拿着不透明 `cursor` 请求下一页时的调用方绑定与实时撤权复核；
     - 在途请求去重（in-flight dedupe）第二个调用方复用 Promise 前的同步 `UPS.check`；
     - `horizontal/connectors/src/` 外部连接读写与 `outbound-mcp` / `external-mcp` 工具发现及调用；
     - 宿主 HTTP 路由直读本地文件、材料快照、成果 `BlobHandle`、插件静态资产与自定义路由；
     - 后台唤醒（Schedule `onDue`、助理跟进、Workflow 恢复、宿主重启续跑）真正执行前的当场复核。
6. **严查写授权与撤权语义变形**：
   - 审批卡点「不允许 / Deny」必须**只拒绝当次调用**，严禁写入持久 `deny` 记录误伤后续请求；
   - 关闭 `local:*` / `service:*` / `action:*` 开关或在「权限与授权」页撤销允许时，必须写入同键显式 `deny`（防 `scope_default` 或重装自动复活），且仅本人 `ui_toggle` 可解除；被收回过的权限在启用或重装后保持关闭，仅经插件行/缺权原处浮层开关或明标「曾收回」的安装页才可重开（`S-closed-permissions`）；
   - 停用或卸载插件只撤运行期注册并触发 `onRevoked`，**严禁删除 UPS 里的持久 `permission_grants`**；
   - 写入事务中途异常必须整笔回滚并标内存索引过期，且 `onRevoked` 通知只能在数据库事务成功提交之后派发。
7. **严查子代理、跨插件委托与 `system` 主体错位**：
   - 子代理必须严格继承并沿用启动它的父级 `PermissionSubject`（`plugin:<uuid>` 或 `assistant`），严禁升级为 `human` 或退化为无约束匿名身份；`system:unbound` 主体绝不允许写入持久 `permanent` 授权（必须以 `C-11` 拒绝，仅允 `once`）；
   - 跨插件委托链必须对链上全部发起与途经插件的实时授权严格求交（`explicit_plugin_permissions`）（如 `U-01` 私密账号 `feed:read`），防止任何一跳借 `scope_default` 洗白越权。只有本人在工作台亲手发起、插件只是转手的调用例外：转手的插件不必声明，但关掉的或本人收回过的仍拒绝（决定 127 ⑦）。

8. **沿一次真实操作核对授权范围与执行链**：
   - 分别指出谁定义请求范围（执行方从原提案得出权限目标，审批卡只展示同一份事实）、谁授权（UPS）、谁在提交前复核（派发与最终写入处）、谁证明结果（原执行记录与业务回执）。权限、审批决定、执行回执是三份记录，一份不能推出另一份。
   - 只改变一个影响范围的事实（目标、账号、目录、参数、是否联网或出沙箱），验证原授权不再覆盖；只改展示名或语言，验证结论不变。同一请求只有一条自动答复路径，长期规则与工作区档位不能各答一次。
   - 跨等待、撤权、重启或批量提交时，核对原请求、决定来源、实际执行次数和最终状态；重启后只读决定库与原执行记录，没有保存过决定的操作只显示为未批准。缺任一关键证据，写明仍不能证明的行为。
   - 不该拦：已在系统沙箱里、未点名额外访问的命令在高效档自动执行；可读写文件夹里 AI 改文件直接写入（§5.9 第 38 条，项目说明文件除外，仍出卡）；用户已明确记住的精确命令；同一批里与退回项无关的其他选择。

## 3. 数据归属、保存语义与预 1.0 零迁移（D6 / C-08 / 决定 69）

- **单一写主人、统一分区编码与固定版本单向授权（`110` / `111`）**：
  - 静态 `node:sqlite` 边界与跨包表直写由 `pnpm boundary:check` + Health 2（`scripts/gates/table-owners.mjs`，见 [`tooling/gates/README.md`](../../../tooling/gates/README.md)）自动阻断；评审聚焦门禁盲区（动态拼接 SQL 表名、非 TS 文件与文件/缓存的多写者并发归属，对照 `docs/SSOT-MATRIX.md`）。
  - 平台级记录归 `home/home.db`，各分区（`projects/personal/` 与各项目）主库为 `molis-work.db`，有状态插件一律独立分库 `<partition>/libraries/<plugin_uuid>.db`（`WAL + synchronous=NORMAL`、懒打开连接池）。
  - **个人空间即普通分区（`110`）**：个人空间唯一编码为 `PERSONAL_SPACE_PROJECT_ID`（严禁残留 `"home"` 别名或归一化双轨），与项目一样分「本空间层」与「本人层（`project_id: null`，不入分区事件）」。
  - 严禁跨 SQLite 库 `ATTACH` 分布式提交；跨空间固定版本与 `AssetRef`「发布 + 引用」单向授权细则见[第五分册 §2](05-plugin-platform.md#2-分档-extensionhost宿主联网转发口独立分库懒加载-srcdoc-与跨空间资产引用)。
- **合同边界与缺报诚实性**：
  - 对照公开 TypeScript 类型、运行时 Schema、处理器、序列化与消费端解释，重点核查空值、`0`、`false`、缺省值、**缺报（必须记未知，严禁写成 `0`）**、未知枚举状态，以及带并列排序值（tied sort values）的真实第二页游标分页。
- **真删除、一次性撤销令牌与卸载留数据**：
  - `*.discard` 撤销新建动作必须只认一次性创建凭据（`C-08` `D1`），防误删既有正式对象。
- **替本人往外发、代本人办事的命令（`C-08` / `C-11`）**：
  - 无人值守过程（后台接续、工作流、未预授定时）不得直接对外发送：工作流须停步原样请本人确认；仅「自动」任务配置期经本人按单仓库预先授予长期同意的推送与开 PR 例外，定时派活遇未授权步骤直接跳过（`agent.nobody-asked`）并在结果写明未做、绝不停等或绕道代做（[S-push-standing](../../../docs/system/security-invariants/S-push-standing.md)、[S-agent-undo](../../../docs/system/security-invariants/S-agent-undo.md)、[S-unattended-work](../../../docs/system/security-invariants/S-unattended-work.md)）；命令声明 `trusted_send` 时，只能在平台自己的发送卡（`host.sendCard`）上点头：插件页面不得自己画确认再代提交，核对卡上读的是冻结的动作与输入、发出的就是那一份，且只放行一次。断在半路、结果不明的发送须标「待核对」，不得自动重发。团队空间里本人决定即其一票，仅认本人工作台页（`shellPageRead`）及经路由核验的宿主发送/授权卡（`shellCardRequest`），专用卡须先核验再投票并按原请求法定人数执行，CLI、管理入口、外部 MCP 与插件页自发请求一律拒投（`S-acceptance-person-decides`）；无论个人还是团队空间，验收认可与目标/待批决定均仅限本人工作台操作，CLI、管理入口与外部 MCP 对待批请求只读不可代批（决定 126 ⑦）。
  - **团队项目权限、所有者只读查看与离职移交边界**：团队成员身份不等于项目权限，项目访问严格按成员角色档位（只读 / 编辑 / 管理 / 所有者）裁决且个人空间永不外露；团队所有者只读查看成员团队工作台必须先落审计日志（审计失败则硬拒）且被查看内容绝不混入所有者搜索或 AI 上下文；成员移交或离职自动移交团队工作台时，必须排除私密对话、未发输入、凭据与个人记忆；收回席位须立即失效其授权与未兑现邀请，不得据此推定或自动触发离职移交。
  - 插件让 AI 办一件活（`services.agents`，[S-agent-works](../../../docs/system/security-invariants/S-agent-works.md)）时，核对要出这个插件的活只有本人按下的、或本人在卡上打开的无人值守工作交给卡上写明的那个插件，才开得了，外部工具、定时与后台任务发起的调用进不来；交给别的插件的，第一次要在平台的卡上问过本人；插件只能看和停自己开的那些；停用、卸载、收回 `agent:run` 后它不再继续，等着接着做的也算，收回那张卡的授权后也一样。交活只有这一条路，不许另建；外部留话去修只认本人原话且提交推送仍须批准（`S-git-pull-notes`）。
  - 真删除对象或项目必须连带清理全部版本、后台作业输入、关联授权记录与孤立 Blob GC；而**普通卸载/停用插件（或普通卸载应用）必须完整保留用户原分区库文件、账号绑定与 UPS `permanent` 长期授权**，重新启用/重装后即刻恢复（不写 `:memory:` schema diff 或整块重建）。
  - 本人删掉自己写的内容后，同一份原文还可能留在幂等回执、检索索引、通知列表和草稿里：顺着写入路径找一遍，撤回期过了就一起清掉，只留「这里删过一条」。不拦：系统承诺保留的审计记录、别人自己另存的副本。
- **预 1.0 零迁移铁律（决定 69）与 Postel 宽容度**：
  - 对照 `docs/system/CONTRACT-CHANGES.md`，严查是否残留 `1.0.0` 前的历史格式兼容读取、非空 `upgrades` 数组、`ALTER TABLE` / `ensureSqliteColumn(`，或退役的 Manifest 字段（`version` / `capabilities.consumes` / `signature`，`A1` 要求直接硬拒；`artifacts.consumes` 与 `process_items.consumes` 仍为现行类型消费声明）。
  - 同时检查演进块是否避免了锁死 `additionalProperties: false`，能宽容忽略未知扩展字段。

## 4. 并发交错、取消零写（C-09）、在途去重与休眠唤醒

在每一个 `await`、流式回调、队列、事务和跨进程边界列出真实可能发生的交错序列：

- **`C-09` 取消/撤权/停用零写铁律**：
  - 凡等待模型、网络或跨插件调用的动作必须声明 `scheduling: "concurrent"`，挂接 `UPS.revocationSignal` / `UPS.onRevoked`，并在真正落盘或产生副作用前复核当前有效性：异步写入的平台服务（`services.database`、`fixedVersions`、`ownerFiles`、`attention`、`notifications`）会自己等待当前调用的 `beforeEffect()`，插件紧挨着再写一遍就是多余；同步写入（`storage`、`events`、`outputs`、`judgments`）、调用别的插件的写动作、改内存里的草稿之前，仍要自己 `await caller.beforeEffect()`；只有平台看不到的授权（投递、几个调用共用一次写入）才传 `{ before }`。
  - **关键竞态必查**：**撤权后立刻重新授权（revoke -> immediate re-grant）**时，撤权前已在途的旧后台运行必须依然被判定失效、绝不得借新授权落盘！
  - **一条路被拒，再查同一份内容还有没有别的路进来**：迟到的写入被拒后，它的退路（整段回答当原文留下、重试、缓存、下一次补读）也要按同一次撤权判断；只拦住主路径算没拦住。本人自己还能在原对话里看到那段内容，不算漏。
  - **收回要走遍每一条还在跑的路**：本人撤回内容或权限后，除了主轮，再各走一遍派出去的子任务、活过主轮的后台任务、重试与续接，以及同一对话里新一轮已经开始时。为撤回记的状态若按会话存放、新一轮一开始就清，旧的那轮就失去保护：这类状态应跟着那一轮走。来源对象被删后，它身上的限制是否还管得住从它分出去的，也要查。
  - **全仓仅允许四条封闭例外**（任何第 5 条取消/撤权后写盘均属 P0 安全违规）：
    1. `S-35`：跨分区移动被拒时的回退恢复；
    2. `S-95`：共用 OAuth 令牌刷新写回；
    3. `S-18`：起步被拒时回写当次任务板格状态与结构化原因码；
    4. `S-subtask-stop-record`（2026-12-09 用户裁定）：本人亲手停止被委派子任务时，仅在主工作记一笔「被停止」状态（零业务内容写入）以供主工作知晓。
- **在途请求去重（In-Flight Dedupe / Coalescing）铁律**：
  - 多调用方复用同一在途 Promise 前，**必须先同步调 `UPS.check` 核验当前调用方各自的权限、分区范围、撤权状态与 `AbortSignal`**；底层取消必须采用引用计数，严禁单方取消连坐杀死合法调用方，或向无权限调用方泄漏在途结果（守 `C-09` / `C-11`）。
- **去墙钟看接管、提交通知严先后、撤权卸驻留与事务内状态复核**：
  - 按 `D8` 移除硬超时后，核查同连接/同槽位的新请求能否主动 `abort` 顶掉卡住的旧在途请求或有序排队（防去墙钟后变永久死锁）；跨模块通知与唤醒必须在 SQLite 事务 `COMMIT` 之后派发（防事务内读库自锁）；撤销本机文件/网络等高权限时，不只拦后续调用，还须当场卸载正持有该沙箱权限的驻留扩展进程（联网档等转发口确认吊销后返回）。
  - 受外部撤权或成员资格影响的写入须在提交事务内复核状态（守 `C-09`）；异步提交、切换与迁移须保证幂等且不损用户内容（不串写旧对象、不重发已确认提交、先留新副本再清旧副本）。
- **在途监控与热路径零重复开库/读盘**：等待外部响应或监听取消/撤权的周期监控循环，只应检查内存态并交由 `onRevoked` / `AbortSignal` 事件即时打断在途 I/O，严禁在短周期轮询里反复打开 SQLite 连接、重读密封凭据文件或拍全量快照；单次请求与单对象路由同样排查不必要的重复开库、提前预读未用凭据或全目录巡检。
- **平台管不住的程序，门槛放在启动那一刻**：AI 能让一个外部程序替它干活、而平台限制不了这个程序做什么时，凡是平台平时会拦的条件（断网、只读、没人在场、文件夹不让改）都要变成「不启动」，并在真正发出前同一刻再问一遍，不能只在排队时问过。还要查：启动前先记下「要发了」，进程被杀后不会发第二次；停下、收回权限、交出去的一方没了，都能连它带起来的进程一起结束；AI 只能用自己那一份的编号去管它，填别的编号一律当作没有；它说「做完了」只是它的话，由交出去的一方核对。不拦：本人在自己终端里起的程序，写明管不到就够。
- **周期性读外部来源只读新增、去重有依据**：反复看别人写的文件、会话或服务时，先用大小、修改时间或对方给的版本判断变没变，没变的不打开；变了的从上次位置接着读，位置要能对上对方自己的标识，不能只靠时间（对方会补写更早时间的内容，也会截断或重写文件）。半行、未结束的一条、读到一半被撤权都要验证：不推进位置，也不留下已读部分。对方说「没在跑」不等于「办完了」，分不清时写明依据。不拦：对方不给增量接口、量又小的来源整份比对。
- **页面跟随的实时视图要接得上、分得清**：首读与监听之间不能有漏掉变更的空档（先挂监听再读，或首读结果带版本与监听衔接）；按版本丢弃重复和更旧的帧，迟到的旧响应不覆盖当前对象；一次读失败后同一版本要能再送达，不让页面停在「读不出」。加载中、读不出、断线与确实为空分开呈现，断线保留上次快照并标出时间，恢复前不让旧快照上的操作生效；离开或换对象时释放监听。还没读完也不算读不出：限时先画页面时，没回话的那块写「正在读」，答复到了（包括失败）再换掉。交给模型的材料同样要分清：读失败要告诉它没读到，不能当成没有。不拦：只读一次的页面不必订阅；每次整份重发而非增量补丁是合理做法；服务端不必为每个读者保留历史帧。
- **共享快照与写时复制**：把「每个读者一份拷贝」改成共享的冻结对象后，逐一查从发布物可达的对象还有没有原地写，包括经引用放进快照的字段和终态后才到的晚事件；严格模式下写冻结对象直接抛错，一处静默串改会变成运行期崩溃。对象离开主人（经动作返回、跨进程）时才复制。按引用相等算增量的，未变字段每次发布要保持同一对象，否则增量退化成整份重发。不报：读者共享同一冻结对象、不再各自深拷贝。
- **按 Home 存的内存表**：进程里按 Home 记的状态放进 `packages/host-base/src/home-tables.ts` 的容器，用容器给的同一个路径名（磁盘上的大小写），不另写以 `resolve`、`realpath` 或原样字符串作键的模块级表。新表写明寿命：默认随宿主，宿主放开 Home 时释放；随进程的要说明为何比宿主活得久。订阅与在途操作随订阅者、随操作离开，不随宿主整批丢。核查：关闭再打开同一 Home 拿到的是新服务，另一个 Home 不受波及。不报：有上限的缓存，以宿主、库等对象作键的 WeakMap。
- **整份替换先留底**：导入、回退、AI 整体改写这类一次换掉全部内容的写入，先把原样留成一版并给撤销，留底失败就不替换。不拦：逐处编辑、已有版本历史能找回原样的替换。
- **派生索引替代真相源查询**：把扫描真相源换成键值、计数器或缓存（O(N)→O(1)）时，核对副作用与写索引之间的崩溃、撤权和抛错窗口。原扫描能防住的重复执行或漏读，新索引要么与副作用同一提交，要么未命中时仍能对照真相源。不报：索引只加速展示，未命中只是慢一点。
- **休眠、到期唤醒与资源释放**：
  - 核查后台 `search`、`knowledge` 或单插件 `onDue` 定时唤醒（`S-partition-wake-scope`）在项目关闭或休眠时，是否误唤醒同分区内处于休眠态的兄弟插件；定时任务到期执行时须经 UPS 复核执行者当前权限，已入队通知按 `A6` 照常投递。已授权无人值守工作流在项目关闭时仅可唤醒步骤及其来源/默认搜索依赖的同项目已启用插件，用毕即释放（`S-partition-wake-scope`、`S-unattended-work`）。对象变更统一报入平台变化登记处（仅记对象、动作、英文状态词与版本摘要，不存正文且不唤醒插件/休眠项目）；整类或整项目订阅仅限平台内部，插件仅能经 `services.due.watch` 盯指定单件（[S-partition-wake-scope](../../../docs/system/security-invariants/S-partition-wake-scope.md)，决定 153）。
  - **谁启动谁收回与完整释放**：区分正常宿主关闭挂起等待轮与撤权销毁；逐一核对监听器、定时器、子进程、SQLite 连接、文件句柄与临时目录在正常、抛错、取消路径上的释放点——异步启动任一步失败或迟到落地时由启动方自收，关闭方等待在途启动/恢复/升级，先收资源再写可能失败的状态。
  - **隔离出来的环境，不照搬本人的授权**：评测房间、创作台沙箱一类的临时 Home 里跑本人装过的插件或代码时，核对它的本机文件、联网、执行程序和账号是不是先被拒绝。Home 是空的，不等于碰不到这台电脑：保护装着的插件不碰本人 Home 的那层，只认它当前所在的 Home。用一个真的去读写磁盘的插件验，不看声明。
  - **第一次用到才启动的长期资源，别留在那次调用里**：监听端口、子进程、定时器在谁的调用里创建，之后的回调就一直带着谁的调用上下文。懒启动的共用资源要在调用之外启动（`AsyncLocalStorage.snapshot()`，见 `packages/storage/src/partition-library.ts`），否则后来者会被当成第一次调用的一部分，身份、取消和拒绝都算错。用例要从一个动作里触发第一次启动，直接调函数查不出来。不报：资源只服务创建它的那一次调用。
  - **插件的启动与作业不设期限（2026-12-14 用户裁定，口径见[插件手册](../../../docs/platform/PLUGIN-DEVELOPMENT.md#startup-jobs-and-stopping-must-all-finish)）**：平台代码与仓库内置插件的 `start()`、随激活作业必须会返回并响应中止，否则按缺陷报；不要求为插件启动或作业补超时、轮询或兜底，外装插件的行为不算平台缺陷。首次懒加载途中撤权立即结束进程（[05 分册](05-plugin-platform.md)）不在此列。

- **换了模型就按换后的目标核对**：一次调用可能由备用模型回答。写入前的核对、密钥与材料去向都要按实际回答的目标判断；备用目标的密钥只送给它自己的服务，材料只发往本人确认过的服务。只按发起时的默认模型核对，算作结果可能被错误提交。

### 跨框消息与原处确认

- 消息由哪个窗口或端口发出，结果还能交给谁？同源转发核对实际来源窗口与允许的消息，隔离框核对当前挂载的端口和目标授权。让请求跨越换位、换目标再切回、关闭或撤权，查旧结果能否改动另一份视图或重复执行。允许同一活动标签移位后继续处理仍属于它的请求。
- 对照[原处卡片的保护范围](../../../docs/platform/UI-PLATFORM.md#in-place-cards-and-positioning)，确认可信决定区由宿主绘制。对需要稳定点按的控件，核对按下到提交之间的位置、完整可见性、裁切与遮挡，键盘焦点也要稳定。核实脚本点击、过早操作、取消、过期或撤权未产生业务写入，真实确认只执行一次。已提交但回执丢失时先核对结果。只读预览无需加确认，正常随动也不应重发动作。

## 5. `C-01..C-12` 硬安全底线专项核对

对照 `docs/system/SECURITY-INVARIANTS.md` 逐条核对拒绝分支、拒绝后零副作用及对应拒绝测试：

- **登录与离线边界（`BLIND-10`）**：用户登录仍为必需，但**已登录后断网或令牌过期绝不锁死本机离线 SQLite 读写**。
- **`C-01`（回环 / Origin / CSRF）**：Web 与内部动作网关严格校验回环来源、Origin 与鉴权令牌；桌面壳只认 Home 端口地址文件中已核验身份的回环端口。
- **`C-02`（密钥隔离、密封凭据、地址绑定与先脱敏再截断）**：代码只传凭据引用，密钥绝不进日志、事件、报错、模型上下文或成果；外部 MCP 客户端凭据统一进密封密钥库（零 Home 明文凭据文件）；**先做 JSON 感知脱敏（统一 `SECRET_TOKEN_PATTERNS` / `HARD_SECRET_PATTERNS`）再做任何长度裁剪**，严防把密钥截成半截绕过脱敏正则；**密钥与服务地址强绑定（决定 84 ⑧）**——仅本人亲手修改服务地址放行，AI 或插件修改已绑密钥的服务地址一律硬拒；服务连接换密钥/OAuth 落盘前必核所读连接 `updated_at` 未变（`D6`）。
- **`C-03`（路径解析、安装根目录护栏与关联仓库凭据禁读 `D5`）**：全部文件访问经 `realpath` + `O_NOFOLLOW` 校验边界，归档解压与草稿构建跳过软链并防压缩炸弹（`L5-01`、`L5-02`）；插件沙箱默认拒绝**整个安装数据根目录**（含同级他账号空间与根凭据），仅精确只读放行当前空间的 `plugin-packages/` 与随包代码根目录（代码根在同进程内只读共享，严禁存放数据或密钥）；关联项目目录内的真实 `.env`、私钥（含 `.pem`/`.key`/`id_*`）、`~/.ssh`、`.netrc`、`.git-credentials` 对 AI、工作流、插件与外部 MCP 一律由 UPS `check` 与沙箱以 `C-03` 拒绝，**本人亲手在界面打开照常放行（`D5`）**；剪贴板拖入敏感文件照收但标为敏感，对 AI 与插件不可读（`D12`）。
- **`C-04`（SSRF、逐跳重查与联网插件宿主转发口，决定 94）**：区分本人直接粘贴 URL 与插件/AI 发起抓取的授权范围；HTTP 重定向（上限 5 跳 `L5-16`）**每一跳**均须重新解析 DNS 并阻断回环、局域网与云元数据地址，确保违规主机零请求发出；获授 `local:network` 的插件进程在 macOS（Seatbelt 仅放行转发口端口）与 Linux（`bwrap --unshare-net` + Unix 套接字只读挂载，且对 `local:files` 档遮蔽套接字总目录）均不得直连网络，必须经每 worker 独立凭证的宿主转发口按核验后的确切 IP 连接（防 DNS 重绑定），撤权即断隧道并等转发口确认吊销。
- **`C-05`（CSP / `srcdoc` / SVG 清洗与全语种防注入）**：插件 UI 严格隔离在无同源特权的 `srcdoc` iframe；自定义 `ui.icon` 包内 SVG、`Spatial Transfer` 跨框快照（仅收纯文本、白名单图标名与受限尺寸光栅 `ImageBitmap`）严禁夹带脚本、外链或原始 HTML/SVG 注入；记忆防注入与 `C-07` 禁区词表等保留安全规则必须覆盖全部产品支持语种（含繁简中文、英文、日文）。
- **`C-06`（受限子进程执行）**：桌面壳、MCP、VCS 与本地工具调用一律 `shell: false` 并净化敏感环境变量；Coding 本地工具经受控命令审查链执行。沙箱命令全盘可读可执行但硬拦凭据禁区（含云 CLI / GPG / Vault / Terraform / Git / Cargo 凭据），写入严格限定于工作区、自身临时目录与声明的包缓存，且凡与 `PATH` 重叠、包含或位于其下的目录一律禁止可写（决定 99 ⑧，详见 [SECURITY-INVARIANTS.md](../../../docs/system/SECURITY-INVARIANTS.md#process-environment-sanitizing-tiers-and-the-credential-file-boundary-c-03--c-06)）。
- **`S-42`（检查与 Hooks）**：凡是「自动替本人跑一条命令」的改动，核四件事：命令只来自本人亲手写的或看过全文后开启的，内容一变就失效；开没开只有一处事实（统一权限服务），没有第二份开关；文件名等外来文字从输入传进去，不拼进命令；撤回时正在跑的当场停。结果要分清没跑、没过和通过，检查自己改的文件不再引出下一次检查。插件页只给位置，不画命令、不代按。**不该拦的**：本人自己改脚本；同一条已开启的命令再次运行不重新问。
- **`C-07`（桌面操控禁区与急停）**：详见第六分册 GUI 专项。
- **`C-10`（扩展进程分档隔离）**：核查按 `local_access` 分档的 `ExtensionHost`（至多 4 进程，副本试换时另多 1 个）及 Linux 下 `bwrap` 沙箱不可用（`sandbox=null`）时是否严格 **fail-closed** 并在挂载层遮蔽敏感路径。
