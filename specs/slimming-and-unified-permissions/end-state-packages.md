# 第 113 批终态包清单与五条主链（C 线 · 波 0）

状态：波 0 设计稿，已按第 109 批合入后的 main 重核并同步统筹已定改名与线表归属（2026-11-30，C 线合同台；见[合同与身份设计稿第 9 节](contract-identity-design.md#9-已定的点2026-11-29)）。`113-3A` 合入时把本页定稿后的表格与五条主链写进 [`docs/system/PACKAGE-BOUNDARIES.md`](../../docs/system/PACKAGE-BOUNDARIES.md) 新开的一节（总规范 §7.1；第 7 节现行清单表不动，它的 11 列表头与行数由 `scripts/gates/package-inventory.mjs` 守着）；之后各子 PR 对照它验收，`113-8` 只做对账。

依据：[总规范](spec.md) §1.1 铁律 7、9，§3.1，§5.1（`D3-01`、`D5-02`、`D6-03`、`D6-04` 等），§5.6（`BLIND-25`～`BLIND-28`），§7；[第 113 批「并行执行方案」](../post-anticorruption-roadmap/reference/batches/113.md#batch-113-parallel)的线与文件范围。现状来自 `scripts/workspace-packages.mjs`（main `75892d881c`，第 109 批 #2371 合入后，75 个工作区包）、[`docs/system/PACKAGE-BOUNDARIES.md` 第 7 节](../../docs/system/PACKAGE-BOUNDARIES.md#7-现行包清单)与 [`docs/SSOT-MATRIX.md`](../../docs/SSOT-MATRIX.md) 第 3～7 节。合同怎么落见[合同与身份设计稿](contract-identity-design.md)。

## 1. 一句话

75 个工作区包，做完后约 65 个：删 5 个（`packages/plugin-sandbox`、`packages/im-ui`、`apps/server`、`horizontal/evidence`、`horizontal/home`），并掉 5 个只有一个使用者的小包，4 个官方集成包合成 1 个；本批不新增包（第 127 批[决定 74](../post-anticorruption-roadmap/reference/decisions.md#decision-74)另新增 `horizontal/prompts`）。五条主链各只有一条路（第 4 节）。

「归哪条线」按统筹 2026-11-29 对账确认后的线表：H 线不再独占文件（条目由 H 记账，改动派给所在的线）；`apps/local-host/src/plugin-*` 里做授权判断的文件语义归 P、其余归 X；`horizontal/search/` 的索引底座归 S、来源与连接归 N；`server/src/sync/`、`tooling/plugin-cli/`、`apps/mcp/src/action-tools.ts` 归 X 线下一名独立写手；`packages/ui-host/` 归 U；`apps/mcp` 其余文件、`horizontal/sessions`、`horizontal/runtime-host` 归 P；`apps/sync-worker` 归 X；`apps/cli`、`apps/server` 归 Z；`apps/local-host` 里未按前缀分的文件按主题归 A。「变化」一列只写和现状比有什么不同；写「不变」的，职责与事实主人照现状。线名照并行执行方案：C 合同台、P 权限、S 存储、H 热路径、X 插件宿主、K 创作台、N 连接与搜索、U 工作台与桌面、A 自有资产与模块、B 插件、R 上游、T 底线测试、Z 收官。

## 2. 逐包终态

### 2.1 应用（`apps/`）与服务端

| 包 | 终态唯一职责 | 事实主人 | 归哪条线 | 变化 |
| --- | --- | --- | --- | --- |
| `apps/local-host` | 唯一本机业务装配根与唯一写入者；`/api/internal/action-service` 唯一内部网关；`PartitionPluginHost` 唯一插件装配；单条复用 SSE 推送端 | 凭据（只给引用）、本机 IO、调用记录；授权事实**移出**到统一权限服务 | 按文件分：`plugin-*` 的安装、账本、装配、渲染与装配根 X，`plugin-*` 里做授权判断的（页面授权、任务授权、同意设置、卸载清权）与权限碎片 P，`connector-*` 与不带前缀的连接、出网、资料文件 N（`public-https.ts` 待 T 补拒绝测试后才动），存储原语下沉到 `packages/storage`（S 写、X 换调用点），`agent-definitions/` U（提示词资产整片归 U），其余 A | 6 条内部网关合 1（`D3-04`）；删 `installed-*` 重复宿主与 `HomePluginHost`；删固定成果的跨库事务（`plugin-artifact-row-*.ts`、`pinnedJournal`）；82 个 `connector-*.ts` 收成 5～8 个模块（`D5-02`）；不再自持 MCP 授权与委托账本 |
| `apps/workbench` | 本机产品界面外壳与页面组合；统一按需懒加载 `srcdoc` 插件帧；单一聊天底座 | 界面文字目录 | U | 吸收 `packages/im-ui`（`D6-04`）；Tab、图标、深链、侧栏改运行期动态目录；设置收 3 层；删 `?desktop=1` 穿透 |
| `apps/desktop` | macOS 外壳、生命周期、原生桥、发布工具 | 无 | U | 保留首跑向导与二进制更新全屏确认页（`D-40` B）；补托盘速览；去 Home 数据升级等待态（`BLIND-08`） |
| `apps/mcp` | MCP 工具形状与受众适配，经唯一动作网关 | 无 | `src/action-tools.ts` X（独立写手），其余 P | 去 3 路分流；工具名去 `__vN`，同名以 `__<uuid8>` 区分（已定，见设计稿第 9 节第 4 点） |
| `apps/cli` | 终端参数到公开操作 | 无 | Z | 删死命令 `demo`、`home rollback`、`v1 --project`（`BLIND-28`） |
| `apps/server` | — | — | Z | **删除**：与 Goals 硬耦合的续接服务器命令（`BLIND-25`） |
| `server` | 共享身份、设备、项目访问、IM；`server/src/sync` 同步 | 身份、IM、`server/server.sqlite` | X 线独立写手（`server/src/sync`：波 2 去签名时去掉命名空间里的发布者字段，波 3 改 `plugin_uuid`，`BLIND-11`；统筹已登记）、Z（删 `server/src/continuity`） | 删 `continuity`；同步命名空间改 `{ plugin_uuid, collection_id }`，记录键是资产 UUID；产物按摘要存在现有的 `sync_blobs` 产物仓，本批不改服务端（本机一侧由 X 线同步写手把任何主人集合的摘要列进 `attachments`，设计稿第 11.6 节）；项目成员之间的上传下载权限与清理归后续批次 |
| `apps/sync-worker`（非 pnpm 包） | Cloudflare Worker 入口，转发到 `server/src/sync` | 无 | X | 不变（随同步协议改 UUID） |

### 2.2 基础包（`packages/`）与工具

| 包 | 终态唯一职责 | 事实主人 | 归哪条线 | 变化 |
| --- | --- | --- | --- | --- |
| `packages/contracts` | 公开类型与 schema | 无（只有类型） | C | 新增 `platform/plugin-identity`、`platform/permissions`、`platform/refresh` 子路径；删签名、信任、插件版本、安装号、`consumes`、授权委托碎片合同（设计稿第 3 节）；收进 `109-2` 的 `plugin-vcs`、`plugin-reviews` |
| `packages/plugin-sdk` | 插件作者唯一稳定 API 与共享运行时（Manifest 校验、`/ui`、`/browser`、`host.onRefresh`、`services.ui.invalidate`） | 无 | C | 加 `mintPluginUuid`/`isPluginUuid`/`mintAssetUuid`；`109-3` 新加的 `partition-library-declarations.ts` 归合同台（其中 `pinnedRowsProblems` 随资产 UUID 第 ⑤ 步删）；删 Manifest 30 多处长度条数硬拒、`sandbox-schema`、`schema-paths`、`PLUGIN_ID` |
| `packages/kernel` | `CapabilityRegistry` 与 `ActionService` | 无（授权事实在统一权限服务） | X | 主键改 `[provider_id, capability_id, project_id]`，同名动作全返回；删 `version-precondition`、`actionSchemaAccepts`、运行时 `output_schema` 校验 |
| `packages/plugin-runtime` | 插件安装、启停、卸载记录（唯一 `ExtensionHost` 扩展进程与它的 RPC 在 `apps/local-host/src/extension-host/`，X-2a） | `plugin-runtime.db` 安装表与私有 KV（按 `plugin_uuid`） | X | 去签名身份、发布者、版本与升级；收进单扩展进程；卸载重装不清授权 |
| `packages/plugin-sandbox` | — | — | X | **删除**：macOS 专用 Seatbelt 逐插件子进程（单扩展进程取代） |
| `packages/storage` | SQLite、文件系统、单库事务、唯一 Home CAS、游标分页与流式原语、分库打开与连接池、按 UUID 存取的文件存放处（`BlobHandle`） | 空间元数据与 Store 绑定；Home CAS | S | Home 存储收 4 块（`D3-02`）；吸收 `horizontal/evidence` 与 Shelf 的文件池（`D2-02`、`D2-07`、`D2-08`）；删休眠升级引擎，只留 `C-12` 最小护栏；删跨库事务原语 `sqlite-library-transaction.ts`（`ATTACH`），全员 `WAL` 不留例外 |
| `packages/design-system` | 令牌、基础组件、图标、无障碍基线 | 外观令牌基线 | U | 删已退场设置区样式（如插件信任设置样式） |
| `packages/ui-host` | 插件界面贡献、插槽与挂载检查 | 无 | U（统筹已登记） | `watchRevision` 轮询换成统一刷新（`RF-11`） |
| `packages/test-kit` | 边界规则、无头 Chrome、本机 HTTP 测试客户端 | 无 | T | 不变 |
| `packages/im-ui` | — | — | U | **删除**：并入 `apps/workbench` 单一聊天底座（`D6-04`、`BLIND-25`） |
| `packages/system-skills`（非 pnpm 包） | — | — | X | **并入** `plugins/content`（统一内容技能包，`D3-06`） |
| `tooling/plugin-cli` | 插件作者命令：`create`、`dev`、`pack`、`install`（`BLIND-13`；`validate` 不单列） | 无 | X 线独立写手（统筹已登记） | 删 `identity`、`sign`、`verify`；`create` 铸造 `plugin_uuid` |

### 2.3 模块（`modules/`）

| 包 | 终态唯一职责 | 事实主人 | 归哪条线 | 变化 |
| --- | --- | --- | --- | --- |
| `modules/projects` | 项目身份、目录库、项目说明 | 项目、目录关联（每目录「只读 / 可读写」）、最近、`guidance_*` | P（目录部分）、A（其余） | 去唯一输出目录、4 槽与「另一项目的输出目录不能关联」拒绝（§2.1）；去项目说明长度上限（`SUP-01`） |
| `modules/artifacts` | 成果库：按 `AssetRef` 登记的引用索引（可从主人重建）、类型、本人加的备注与连线；自己导入的文件以 `system.artifacts` 为主人 | 引用索引与以资产 UUID 为键的本人事实；**不再存**插件产物的正文与字节（固定版本归主人，字节在按 UUID 的文件存放处） | A（S 合审表结构） | 只存引用、不存产物（设计稿第 11 节）；Artifact 与 ProcessItem 合表（`D2-01`）；`ArtifactReference` 换 `AssetRef`；去签名绑定字段 |
| `modules/acceptance` | 要求、交付、检查报告与本人认可 | 5 张验收表 | A | 检查结果展示简化（`D-35`） |
| `modules/characters` | 个人角色、项目成员、默认角色 | 角色事实（只留最新版） | A | 去多版本发布、历史版、回退与双版本号；修改权走 `asset:edit:character:<id>` |
| `modules/judgment-rules` | 判断规则与判断记录 | 规则（保存即生效）、样本、记录 | A | 去草稿 / 发布双轨与不可变已发布版本；修改权走 `asset:edit:judgment-rule:<id>` |
| `modules/private-work-context` | Runtime 入口与项目的绑定 | 上下文绑定（直接带 `project_id`） | A | `runtime_context_bindings` 加 `project_id`（`D2-05`） |
| `modules/shelf` | 平台部件置物架（`system.shelf`） | Home 置物架副本、任务、抽取结果 | A（S 管切 CAS） | 文件池切统一 Home CAS；删私有转发通道（`RF-14`） |
| `modules/sync-replication` | 空间同步策略、增量协调、冲突出口 | 同步状态与队列 | S | 命名空间改 `plugin_uuid`；只留 `C-12` 真并发冲突出口 |
| `modules/attention-resumption` | — | — | Z | **并掉**（单使用者小包），建议并入 `horizontal/mainline`；并之前 A 先删插件写口，条目改按来源列出（设计稿第 11.3 节第 12 条） |
| `modules/context-ledger` | — | — | Z | **并掉**，建议并入 `horizontal/placement`（与唯一 `EntityRef` 同处）；并之前插件写口先删，改为提交后按引用登记（设计稿第 11.3 节第 12 条） |

### 2.4 横向服务（`horizontal/`）

| 包 | 终态唯一职责 | 事实主人 | 归哪条线 | 变化 |
| --- | --- | --- | --- | --- |
| `horizontal/permissions` | **唯一 `UnifiedPermissionService`**：`(scope, subjectKey, capability)` 长期授权单表、内存失效缓存、`check`/`recordGrant`/`onRevoked`；可信本人决定 | 全部授权记录（插件、目录、MCP、浏览器、桌面应用、跨空间、修改权）与本人决定 | P | 由「项目审批」升级为全仓唯一权限服务，吸收 22 套碎片；统筹已定在 P 线核心 PR 改名 `horizontal/permissions` |
| `horizontal/agent-host` | 唯一模型链：唯一依赖 `@prologue/sdk` 的包；Agent 运行、审查队列；Prologue 权限 Port 的唯一薄适配器 | 运行锁、MCP 配置、写检查器 | R（换包）、P（权限适配器） | 删委托账本、精确参数记忆、审批 TTL 等适配文件；适配层压减 40%～50%；去 `OFFICIAL_CODING_PACK` 硬编码 |
| `horizontal/connector-host` | 外部连接、凭据引用、调用回执的唯一实现 | 连接与回执 | N | 删空壳 `ConnectorHost` 类；建议把 `apps/local-host` 里收拢后的连接模块搬进来成为实包（N 线波 2 定）；去 35 家封闭名单 |
| `horizontal/search` | 系统搜索：插件来源 + 可重建索引 | 可重建索引（`search.db`，吸收 `knowledge.db` 的 FTS5） | S（索引底座、分页与切片缓存）、N（来源与连接） | 去 `freshMs` 盲重列、32K 截断与 400 顶；两线同包，先 N 后 S（第 5 节） |
| `horizontal/knowledge` | 项目资料检索与读取 | 无（不存正文） | N | 删第二套 FTS5（`D2-04`） |
| `horizontal/scheduler` | 唯一定时、到期与提醒 | 任务、租约、回执、到期登记（`home.db` 单表） | S | 4 套定时合 1（`D4-04`），去 30s 轮询 |
| `horizontal/mainline` | 事项线、后台任务总表（现读提供方） | 每人事项与排序 | S（切片缓存）、A（其余） | 按 `(plugin_uuid, revision)` 切片缓存；去 500 条与 200ms 轮询；建议吸收 `modules/attention-resumption` |
| `horizontal/placement` | 对象位置、作用域、关联、搬运与复制；唯一 `EntityRef` | 放置关系 | A | 7 套引用收为 `EntityRef`（`D2-03`）；建议吸收 `modules/context-ledger` |
| `horizontal/surfaces` | **唯一声明式布局首页**与呈现组合 | 呈现纠正记录、首页布局 | U | 吸收 `horizontal/home`（`D6-03`），撤 `home-pages.db` |
| `horizontal/home` | — | — | U | **删除**：第二套首页引擎并入 `horizontal/surfaces` |
| `horizontal/evidence` | — | — | S | **删除**：证据正文改由 `packages/storage` 唯一 Home CAS 记账（`D2-07`） |
| `horizontal/memory` | 记忆开关、写入门、召回、候选、撤销 | 记忆旁表（正文在 Prologue） | A | 去 7 下拉矩阵；严守 `D-13` B |
| `horizontal/observation` | 工作记录采集、覆盖、保留 | `observation.db` | A | 90 天滚动清理取代日配额熔断（`D-64`） |
| `horizontal/evaluation` | 开发 / CI 评测 | `evaluation.db` | A | 生产启动不默认初始化（`BLIND-26`） |
| `horizontal/sessions` | 外部 AI 会话发现与历史（只读） | 外部会话索引与归属 | P | 双闸门改「外部 AI 会话」单开关（`sessions:read`） |
| `horizontal/runtime-host` | 本机 PTY 启动、附着、写入、结束 | PTY 技术状态 | P | 只读目录可开只读终端 |
| `horizontal/plugin-studio` | 创作台：特化 Coding Agent + Advanced Settings + 隔离测试沙箱 | 创作草稿与构建 | K | 删封闭 JSON-DSL 审讯机与旧回放（`STUDIO-01..24`） |
| `horizontal/account` | 中央账号协议与本机会话适配 | 会话（身份在中央 Auth） | A | 登录仍必需；断网或过期只停同步、不锁本机（`BLIND-10`）；建议吸收 `horizontal/person-settings` |
| `horizontal/appearance` | 外观选择与界面语言 | 外观状态（并入 `home.db`） | U | 存储并入 Home 4 块 |
| `horizontal/blueprints` | 场景草稿、采纳预览、逐项记录、撤销 | `blueprints.db`（并入 `home.db`） | A | 去 30/80 限额与 `regenerable_demo`（`S19`） |
| `horizontal/automation-recommender` | — | — | Z | **并掉**，建议并入 `apps/local-host` |
| `horizontal/kit` | — | — | Z | **并掉**，建议并入 `apps/local-host` |
| `horizontal/person-settings` | — | — | Z | **并掉**，建议并入 `horizontal/account`（守跨账号隐私隔离） |

### 2.5 插件（`plugins/`）

全部插件终态一致：身份 `plugin_uuid`；有状态的统一独立库 `<partition>/libraries/<plugin_uuid>.db`（`WAL + synchronous=NORMAL`，懒打开）；跑在唯一扩展进程；前端统一懒加载 `srcdoc`；按需声明 `S01..S22` 的 Manifest 块。下表只写各自的特别变化。归属一律 B，一个插件同一时间一个写手。

| 包 | 事实主人 | 变化 |
| --- | --- | --- |
| `plugins/native/goals` | 目标、关系、事件史 | 迁出主库进独立库；`pageClient` 同源 DOM 改 `srcdoc`（`clientFactory`）；去 4s 轮询与 `reload` |
| `plugins/native/coding` | Coding 过程项 | 迁出主库；拆 4 重轮询 |
| `plugins/native/feed` | 来源、信号 | 迁出主库；去独占 `searchRecordKinds` |
| `plugins/native/schedule` | 对话任务与闹钟 | 迁出主库；去私有 `task-grants` |
| `plugins/native/risk` | 风险记录 | 迁出主库 |
| `plugins/native/inbox` | 无（读注意力） | 迁出主库事务；去独占 `home_dock_default` |
| `plugins/native/todo` | 待办 | 去 `personalTaskCaptureRoute` 硬绑（改 `capture`）；去 60s 轮询 |
| `plugins/native/pages`、`workflows` | 文档 / 工作流定义 | 删失效补丁，改精准 `invalidate` |
| `plugins/native/ppt` | 幻灯片 | 去 250ms 轮询 |
| `plugins/native/git` | 无（Git 由平台受限服务执行） | `109-2` 迁入；`vcs:run` 的给法随去信任分级改（设计稿第 6 节） |
| `plugins/native/diff`、`cognia`、`dataset`、`form`、`images`、`issues`、`jelly`、`lingguang`、`work-brief` | 各自独立库 | 只做统一刷新、分页与 Manifest 适配 |
| `plugins/official-integrations/catalog`、`github`、`gmail`、`rss` | 目录条目、游标 | **4 合 1**（`D5-07`），建议合进 `catalog` 成统一声明式驱动（N 定驱动形状） |
| `plugins/content`（非 pnpm 包） | 内容技能 | 吸收 `packages/system-skills`，统一内容技能包 |

## 3. 合并、删除、改名一览

| 现在 | 去向 | 何时（波 / 子项） | 谁 |
| --- | --- | --- | --- |
| `packages/plugin-sandbox` | 删；单扩展进程在 `apps/local-host/src/extension-host/` | 波 3 · `113-5` ② | X |
| `packages/im-ui` | 并入 `apps/workbench` 聊天底座 | 波 3～4 · `113-6` ①（收尾在 `113-8`） | U |
| `apps/server`、`server/src/continuity` | 删 | 波 5 · `113-8` | Z |
| `horizontal/evidence` | 删；`packages/storage` Home CAS | 波 2 · `113-4` ② | S |
| `horizontal/home` | 并入 `horizontal/surfaces` | 波 3 · `113-6` ① | U |
| `modules/attention-resumption` | 建议 → `horizontal/mainline` | 波 5 · `113-8` | Z |
| `modules/context-ledger` | 建议 → `horizontal/placement` | 波 5 · `113-8` | Z |
| `horizontal/automation-recommender` | 建议 → `apps/local-host` | 波 5 · `113-8` | Z |
| `horizontal/kit` | 建议 → `apps/local-host` | 波 5 · `113-8` | Z |
| `horizontal/person-settings` | 建议 → `horizontal/account` | 波 5 · `113-8` | Z |
| `plugins/official-integrations/{github,gmail,rss}` | 建议 → `plugins/official-integrations/catalog` | 波 3 · `113-5` | B（N 合审） |
| `packages/system-skills` | 并入 `plugins/content` | 波 3 · `113-5` | X |
| `horizontal/project-approvals` | 改名 `horizontal/permissions`（已定；职责升级为唯一权限服务） | 波 2 · `113-3` ① | P |

`modules/` 与 `horizontal/` 两个目录本批不合并（设计稿第 9 节第 5 点）：`D3-01` 按「清边界脚本历史扫 + 并掉单使用者小包」落。

## 4. 五条唯一主链落在哪

| 主链 | 唯一入口 | 落在哪些包 | 不得再有的第二条路 |
| --- | --- | --- | --- |
| **权限** | `UnifiedPermissionService.check` / `recordGrant` / `onRevoked` | 实现：`horizontal/permissions`（由 `horizontal/project-approvals` 在 P 线核心 PR 改名）；类型：`packages/contracts` 的 `platform/permissions`；装配与「权限与放行」页的 HTTP：`apps/local-host`；Prologue 一侧：`horizontal/agent-host` 里唯一的薄适配器 | 各包私建的 `*-authority`/`*-policy`/`*-grants`、私有 TTL 与委托账本；Prologue 自己持久化规则；卸载清权钩子 |
| **插件** | `PartitionPluginHost` 装配 → `ExtensionHost` 扩展进程 → `srcdoc` 帧 | 装配与扩展进程：`apps/local-host`（`src/extension-host/`）；安装记录：`packages/plugin-runtime`；作者 API 与帧内运行时：`packages/plugin-sdk`、`packages/ui-host`；帧挂载：`apps/workbench`；身份与 Manifest 类型：`packages/contracts` | `packages/plugin-sandbox`、`installed-*` 重复宿主、`HomePluginHost`、`ProjectPluginPlatform`、`pageClient` 同源 DOM、按来源或官方标签分叉 |
| **模型** | `horizontal/agent-host` | `horizontal/agent-host`（唯一依赖 `@prologue/sdk`）、`vendor/prologue-sdk/` | 别处直调模型；`image-api` 独立供应商孤岛（并入统一 `ModelProviderRecord`） |
| **动作** | `ActionService` + `/api/internal/action-service` | 目录与调度：`packages/kernel`；HTTP 网关：`apps/local-host`；适配：`apps/mcp`、`apps/cli`、工作流、Agent；合同：`packages/contracts` 的 `platform/actions` | 另外 5 条 `/api/internal/*` 网关、MCP 3 路分流、160 条哈希动作 |
| **刷新** | `invalidate(target)` → 单条复用 SSE → `onRefresh` | 服务端推送：`apps/local-host`；前端 leader 选举与分发：`apps/workbench`；插件接口：`packages/plugin-sdk`（`host.onRefresh`、`services.ui.invalidate`）；类型：`packages/contracts` 的 `platform/refresh` | 3 条分裂 SSE、`/view-revision` 轮询、全页 `location.reload()`、野生 `setInterval`、无参全局失效广播 |

## 5. 与现行文档逐包对照时要注意的

- [`PACKAGE-BOUNDARIES.md` 第 7 节](../../docs/system/PACKAGE-BOUNDARIES.md#7-现行包清单)现在没有「职责」列，也没有主链；它的表头和行数由 `scripts/gates/package-inventory.mjs` 固定（11 列、正好等于现有工作区包），所以 `113-3A` 不改这张表，而是新开一节放本页第 2～4 节，各包被删、被并时再由对应子 PR 改第 7 节的行。
- [`SSOT-MATRIX.md`](../../docs/SSOT-MATRIX.md) 第 3～7 节的「事实 owner」随各子 PR 改：授权事实从 `apps/local-host`、`horizontal/agent-host`、`packages/plugin-runtime` 移到统一权限服务（P 线 `113-3`）；分区库与 Home 库命名从 `<store_name>.db` 改 `<plugin_uuid>.db`（S 线 `113-4`，已落地）；固定成果的正文与版本从 `modules/artifacts` 移回各主人，成果库只记引用（A、B 线 `113-6`，设计稿第 11 节）；被删、被并的包同 PR 删行。SSOT 里几行 `absent` 的目标包（`packages/exchange`、`packages/observability`、`modules/identity-team-access`、`modules/actions`、`modules/automation`、`plugins/native/actions`、`plugins/native/automation`）本批不建，`113-8` 由 Z 判定保留为远期目标还是删行。
- **同一个包两条线都要改**的地方，按文件和先后分，不同时开：`horizontal/search`（N 波 2 去冗余在先，S 波 3 分页与切片缓存在后）、`horizontal/agent-host`（P 的删除在 R 换包之前，P 的薄适配器在换包之后）、`horizontal/mainline`（S 只动缓存与推送，A 动其余）、`modules/projects`（P 只动目录，A 动其余）、`apps/local-host`（按文件前缀）。
- 主检出里还留着 `plugins/native/{alchemist,plugin-builder,shelf,text-stats}` 与 `plugins/official-integrations/youtube` 的构建产物目录（没有入库文件）；它们不是包，不进本表，`113-8` 清理本机残留时一并删。
