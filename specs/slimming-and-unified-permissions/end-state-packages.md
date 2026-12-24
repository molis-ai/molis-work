# 第 113／113.1 批终态包清单与五条主链

状态：终态对账稿（2026-12-08 按 `113` + `113.1` 实盘代码与[决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87)重写，与 `scripts/workspace-packages.mjs` 及 `node scripts/gates/package-inventory.mjs --check` 100% 一致）。

依据：[总规范](spec.md) §1.1、§3.1、§5.6（`BLIND-25`～`BLIND-28`）、§5.9；[第 113 批](../post-anticorruption-roadmap/reference/batches/113.md)；[`docs/system/PACKAGE-BOUNDARIES.md`](../../docs/system/PACKAGE-BOUNDARIES.md) 与 [`docs/SSOT-MATRIX.md`](../../docs/SSOT-MATRIX.md)。

## 1. 一句话

工作区从 75 包收敛为实盘 **66 个 pnpm 工作区包**（**65 个运行/核心/插件包** + **1 个开发专用 `tooling/design-board`**，另含非 pnpm 包 `server/`、`apps/sync-worker/`、`plugins/content/`）：

- **已物理删除（5 包 + 1 非 pnpm 包）**：`packages/plugin-sandbox`、`packages/im-ui`、`horizontal/home`、`horizontal/evidence`、`horizontal/connector-host`（第 113 批先收拢为 `apps/local-host/src/connectors/`，后于 `62-4B-2f` `#3706` 拆出为 `horizontal/connectors`），以及非 pnpm `packages/system-skills`（并入 `plugins/content`）；服务端 `server/src/continuity/` 已删除。
- **已并入宿主的单消费者包（2 包）**：`horizontal/person-settings` 与 `horizontal/automation-recommender` 已并入 `apps/local-host/src/{person-settings,automation-recommender}/`（`BLIND-28`）。
- **官方集成 4 合 1（净减 3 包）**：`plugins/official-integrations/{github,gmail,rss}` 合并为 `plugins/official-integrations/catalog`（运行期 ExtensionHost 集成包）。
- **已改名（1 包）**：`horizontal/project-approvals` → `horizontal/permissions`（唯一 `UnifiedPermissionService`）。
- **保留与新增（与波 0 草案差异的实盘确认）**：
  - `apps/server` 按 `BLIND-25` 保留为本机启动器，`server/` 保留云同步与团队讨论服务（已删 `server/src/continuity/`）；
  - `horizontal/kit`、`modules/context-ledger`、`modules/attention-resumption` 经跨端/多包依赖实测确认为多消费者，维持独立包（见[总规范 §5.9 口径（二十五）第 18 条](spec.md)）；
  - `tooling/design-board` 按 `BLIND-27` 拆出为开发专用组件板包（仅挂 `devDependencies`，不进生产与桌面载荷）；
  - 第 127 批[决定 74](../post-anticorruption-roadmap/reference/decisions.md#decision-74)将另行新增 `horizontal/prompts`。
- **物理布局对齐**：第 `113.1` 批（[决定 87](../post-anticorruption-roadmap/reference/decisions.md#decision-87) `A5-2`）已完成 `personal-space/` → `projects/personal/` 改名；五条核心主链各只有唯一一条路（第 4 节）。

## 2. 逐包终态（实盘 66 个 pnpm 工作区包）

### 2.1 应用（`apps/`，6 个 pnpm 包）与非 pnpm 服务端

| 包 | 终态唯一职责 | 事实主人 | 113 / 113.1 落地变化 |
| --- | --- | --- | --- |
| `apps/cli` | 终端参数到公开操作 | 无 | 删死命令 `demo`、`home rollback`、`home restore --recover`（`BLIND-28`、`SLIM-14`） |
| `apps/desktop` | macOS 外壳、生命周期、原生桥、发布工具 | 无 | 保留首跑向导与二进制更新全屏确认页（`D-40` B）；补落盘日志/代理 CA/缩放/窗口记忆/单实例锁/`mailto:`/Dock 全屏/原生选择器，去 Home 升级等待态（`BLIND-01..08`） |
| `apps/local-host` | 唯一本机业务装配根与唯一写入者；`/api/internal/action-service` 唯一内部网关；`PartitionPluginHost` + 单 `ExtensionHost` 装配；单条复用 SSE 推送端 | 凭据（只给引用）、本机 IO、调用记录；授权事实已迁至 `horizontal/permissions` | 6 条内部网关合 1；删 `installed-*` 重复宿主与 `HomePluginHost`；吸收 `person-settings` 与 `automation-recommender`；68 个 `connector*.ts` 先收拢为 `src/connectors/`（后于 `62-4B-2f` `#3706` 迁至 `horizontal/connectors`）+ 统一 `outbound-mcp.ts`；Home 4 块存储（`home`/`observation`/`search`/`sync`）；`113.1` 拆清 `assistant-authority.ts` 并回退 `U-01`/`U-03` |
| `apps/mcp` | MCP 工具形状与受众适配，经唯一动作网关 | 无 | 去 3 路分流；工具名去 `@1`/`__vN`，同名以 `__<uuid8>` 区分；恢复 `workspace_default` 与自动解析（`BLIND-14`） |
| `apps/server` | 本机/开发启动 `server/` 服务的入口包装（`BLIND-25` 保留） | 无 | 剥离对 Goals 的本机接续耦合，仅服务云同步与团队讨论启动 |
| `apps/workbench` | 本机产品界面外壳与页面组合；统一按需懒加载 `srcdoc` 插件帧；单一聊天底座 | 界面文字目录 | 吸收 `packages/im-ui`；Tab/图标/深链/侧栏改运行期动态目录投影；设置收 3 层 + 个人空间「空间配置」跨空间开关；删 `?desktop=1` 穿透；`/ __ui/catalog` 剥离进 `tooling/design-board` |
| `server`（非 pnpm Rust 包） | 共享身份、设备、项目访问、IM；`server/src/sync` 同步 | 身份、IM、`server/server.sqlite` | 已删 `server/src/continuity/`；同步命名空间切 `{ plugin_uuid, collection_id }` 并忽略未知字段；IM 主题兼容 `plugin_uuid`（`BLIND-11`/`12`） |
| `apps/sync-worker`（非 pnpm 包） | Cloudflare Worker 入口，转发到 `server/src/sync` | 无 | 随同步协议切 `plugin_uuid` |

### 2.2 基础包（`packages/`，8 个）与工具（`tooling/`，2 个）

| 包 | 终态唯一职责 | 事实主人 | 113 / 113.1 落地变化 |
| --- | --- | --- | --- |
| `packages/contracts` | 公开类型与 schema（97 子路径 / 98 导出键） | 无（只有类型） | 新增 `plugin-identity`/`permissions`/`refresh`/`contribution-points`/`asset-ref`；删签名、发布者、插件版本、动作 `@1`/`version`、`consumes` 与碎片委托合同；`113.1` 落地 `file_handlers`、`ui.icon` SVG 与 `ui.views[].toolbar_actions`（`A3`），拆 `acceptance` 三档层级 |
| `packages/design-system` | 令牌、基础组件、图标、无障碍基线 | 外观令牌基线 | 删已退场信任设置样式与色相硬编码；与 `tooling/design-board` 解耦 |
| `packages/kernel` | `CapabilityRegistry` 与 `ActionService` | 无（授权事实在统一权限服务） | 主键改 `[provider_id, capability_id, project_id]`，同名动作全返回；去动作 `@1`/版本号、`version-precondition` 与运行时 `output_schema` 硬拒 |
| `packages/plugin-runtime` | 插件安装、启停、卸载记录（按 `plugin_uuid`） | `home/home.db` 插件安装表 | 去签名身份、发布者、版本与升级/回滚（删 `rollback`/`release-artifacts`/`supervisor-releases`）；卸载重装不清授权 |
| `packages/plugin-sdk` | 插件作者唯一稳定 API 与共享运行时（Manifest 校验、`/ui`、`/browser`、`/refresh`、`onOpenRecord`、`BlobHandle`） | 无 | 唯一 `plugin_uuid`、`host.onRefresh`、`host.onOpenRecord`、`services.ui.invalidate`、游标分页与流式原语；`113.1` 清零客户端 `100_000_000` 同步硬顶与业务计数硬顶 |
| `packages/storage` | SQLite WAL、文件系统、单库事务、唯一 Home CAS、游标分页与流式原语、分库连接池、`BlobHandle` | 空间元数据与 Store 绑定；Home CAS | Home 4 块收敛；吸收 `horizontal/evidence` 与 Shelf 文件池；删休眠升级引擎与跨库 `ATTACH` 事务，仅留 `C-12` 最小护栏；`113.1` 清零 `100_000_000` 同步硬顶 |
| `packages/test-kit` | 边界规则、无头 Chrome、隔离假宿主夹具 `createIsolatedPluginHarness`、本机 HTTP 测试客户端 | 无 | 补齐决定 85 隔离插件测试夹具与共享 Chrome 支撑 |
| `packages/ui-host` | 插件界面贡献、插槽与挂载检查 | 无 | `watchRevision` 轮询改统一刷新与 `directory` 帧；删 `pageClient`/`settingsClient` 等私有钩子 |
| `tooling/design-board` | 开发专用 `/__ui/catalog` 组件板（仅 `devDependencies`，不进生产包） | 无 | `BLIND-27` 从生产工作台剥离新增 |
| `tooling/plugin-cli` | 插件作者 4 命令：`create`、`dev`、`pack`、`install`（`BLIND-13`） | 无 | 删 `identity`/`sign`/`verify`/`validate`/`pack-content`；`create` 铸造 `plugin_uuid` |

### 2.3 模块（`modules/`，11 个）

| 包 | 终态唯一职责 | 事实主人 | 113 / 113.1 落地变化 |
| --- | --- | --- | --- |
| `modules/acceptance` | 要求、交付、检查报告与本人认可 | 验收表 | `113.1` 彻底拆除三档证据层级（`self_reported`/`peer_reviewed`/`machine_checked`、`weigh()` 与 `S-acceptance-evidence-tier.md`），兑现 `AGENTS.md`（`D-35`） |
| `modules/artifacts` | 成果库：按 `AssetRef` 登记的引用索引、类型、备注与连线 | 引用索引与本人事实（不存插件产物正文） | Artifact 与 ProcessItem 合表；改 `AssetRef`；去签名绑定字段 |
| `modules/attention-resumption` | 跨端注意力条目与恢复状态 | 注意力状态 | 多消费者（`local-host`/`sync-worker`/`surfaces`/`plugin-sdk`/3 插件）确认保留 |
| `modules/characters` | 个人角色、项目成员、默认角色 | 角色事实（只留最新版） | 去多版本发布/历史版/回退与双版本号；修改权走 `UnifiedPermissionService`；`113.1` 清零 `100_000_000` 同步硬顶 |
| `modules/context-ledger` | 上下文历史引用账本 | 上下文引用记录 | 多消费者（`local-host`/`sync-worker`/`placement`/`surfaces`/`artifacts`/`private-work-context`/2 插件）确认保留 |
| `modules/judgment-rules` | 判断规则与判断记录 | 规则（保存即生效）、样本、记录 | 去草稿/发布双轨与不可变已发布版本；修改权走 `UnifiedPermissionService` |
| `modules/local-collab` | 本机协作与项目讨论存储 | 项目讨论与协作状态 | 剥离 Goals 本机接续耦合（`BLIND-25`） |
| `modules/private-work-context` | Runtime 入口与项目的绑定 | 上下文绑定（直接带 `project_id`） | `runtime_context_bindings` 直加 `project_id`；恢复 `workspace_default`（`BLIND-14`） |
| `modules/projects` | 项目身份、目录库、项目说明 | 项目、每目录「只读/可读写」、最近、`guidance_*` | 去唯一输出目录与「目录已属他项目」拒绝；去项目说明长度顶（`SUP-01`）；`113.1` 完成 `personal-space/` → `projects/personal/` 改名（`A5-2`） |
| `modules/shelf` | 平台部件置物架（`system.shelf`） | Home 置物架副本、任务、抽取结果 | 文件池切统一 Home CAS；删私有转发通道与置物架对话终端；`113.1` 清零 `100_000_000` 同步硬顶 |
| `modules/sync-replication` | 空间同步策略、增量协调、冲突出口 | 同步状态与队列 | 命名空间切 `{ plugin_uuid, collection_id }`；只留 `C-12` 真并发冲突出口 |

### 2.4 横向服务（`horizontal/`，18 个）

| 包 | 终态唯一职责 | 事实主人 | 113 / 113.1 落地变化 |
| --- | --- | --- | --- |
| `horizontal/account` | 中央账号协议与本机会话适配（合同以 Auth 仓库为准） | 会话（身份在中央 Auth） | 登录仍必需；已登录后断网或过期只停同步、不锁本机（`BLIND-10`） |
| `horizontal/agent-host` | 唯一模型链：唯一依赖 `@prologue/sdk` 的包；Agent 运行、审查队列；Prologue 权限 Port 薄适配器 | 运行锁、MCP 配置、写检查器 | 升级 `@prologue/sdk` 至 `cd6db35d22`；删委托旧表与 TTL 适配；去 `OFFICIAL_CODING_PACK`；`113.1` 彻底拆除 `prologue-taskboard.ts` 与 `SKILL_LIMITS` 任意业务计数顶 |
| `horizontal/appearance` | 外观选择与界面语言 | 外观状态（落 `home/home.db`） | 存储并入 Home 4 块；换肤通知走单 SSE |
| `horizontal/blueprints` | 场景草稿、采纳预览、逐项记录、撤销 | 蓝图数据（落 `home/home.db`） | 去 30/80 限额与 `regenerable_demo`（`S19`） |
| `horizontal/evaluation` | 开发 / CI 评测 | `observation.db` 评测表 | 生产启动热路径解耦（`BLIND-26`） |
| `horizontal/kit` | 能力包与工作流报告组装 | 无 | 跨端多消费者（`local-host` + `workbench/src/browser/kit/*`）确认保留 |
| `horizontal/knowledge` | 项目资料检索与读取 | 无（不存正文） | 删第二套 `knowledge.db` FTS5，统一并入 `search.db` |
| `horizontal/mainline` | 事项线、后台任务总表（现读提供方） | 每人事项与排序 | 按 `(plugin_uuid, revision)` 切片缓存；去 500 条与 200ms 轮询 |
| `horizontal/memory` | 记忆开关、写入门、召回、候选、撤销 | 正文在 Prologue。`src/storage/memory-ledger.ts` 声明 4 张 `memory_*` 表（决定 113）。包清单检查不核对表数 | 去 7 下拉矩阵；严守 `D-13` B |
| `horizontal/observation` | 工作记录采集、覆盖、保留 | `observation.db` | 按 `113.1` 决定 87 `A4-1` 删除 `20,000`/天硬顶，`L5-15` 仅保留 64 MiB 磁盘保护与 90 天滚动清理 |
| `horizontal/permissions` | **唯一 `UnifiedPermissionService`**：`(scope, subjectKey, capability)` 长期授权单表、`check`/`recordGrant`/`onRevoked`；可信本人决定 | 全部授权记录（插件、目录、MCP、浏览器、桌面应用、跨空间、修改权）与本人决定 | 由 `horizontal/project-approvals` 改名升级，吸收全部碎片权限；`113.1` `A2` 回退 `U-01`/`U-03`，`A5-1` 放开个人空间外部代码包 |
| `horizontal/placement` | 对象位置、作用域、关联、搬运与复制 | 放置关系 | 去 500 目标/200 字/2000 字截断 |
| `horizontal/plugin-studio` | 创作台：特化 Coding Agent + `PluginStudioAdvancedSettings` + Isolated Test Sandbox | 创作草稿与构建（个人层 `home.db` + 个人分区） | 删封闭 JSON-DSL 审讯机与旧回放；`113.1` 恢复 7 个 `as-*` `@keyframes`（`114` 预留槽位 #5） |
| `horizontal/runtime-host` | 本机 PTY 启动、附着、写入、结束 | PTY 技术状态 | 只读目录可开只读终端；删对象工作终端层（决定 77） |
| `horizontal/scheduler` | 唯一定时、到期与提醒 | 任务、租约、回执、到期登记（落 `home/home.db`） | 4 套定时合 1；删 7 天错过补跑窗口（§5.9 口径二十五第 3 条） |
| `horizontal/search` | 系统搜索：插件来源 + 可重建索引 | 可重建索引（`search.db`） | 吸收 `knowledge` FTS5；去 `freshMs=3000`、32K 截断与 400 顶 |
| `horizontal/sessions` | 外部 AI 会话发现与历史（只读） | 外部会话索引与归属（落 `home/home.db`） | 单开关授权（`sessions:read`）；按需现读脱敏正文（`D-17`） |
| `horizontal/surfaces` | **唯一声明式布局首页**与呈现组合 | 呈现纠正记录、首页布局（落 `home/home.db`） | 吸收 `horizontal/home`，撤 `home-pages.db` |

### 2.5 插件（`plugins/`，21 个 pnpm 包 + 非 pnpm `plugins/content`）

全部 **20 个内置分区插件**（`coding`、`cognia`、`dataset`、`diff`、`feed`、`form`、`git`、`goals`、`images`、`inbox`、`issues`、`jelly`、`lingguang`、`pages`、`ppt`、`risk`、`schedule`、`todo`、`work-brief`、`workflows`）与 **1 个官方集成包**（`plugins/official-integrations/catalog`，吸收原 `github`/`gmail`/`rss`）终态完全一致：

- 身份：唯一 `plugin_uuid`（仅展示层可选 `official` 标签，运行期零分叉）；
- 存储：全员有状态插件统一独立 WAL 分区库 `<partition>/libraries/<plugin_uuid>.db`（`WAL + synchronous=NORMAL`，懒打开连接池）；`goals`/`feed`/`coding`/`schedule`/`risk`/`inbox` 全部迁出 `molis-work.db`，`databases.project`/`databases.home` 已归零；
- 运行与界面：全员统一跑在单 `ExtensionHost`（macOS Seatbelt + Node `--permission` / Linux Node `--permission --no-addons`）与按需懒加载 opaque `srcdoc` iframe（Goals `pageClient` 与 Coding `settingsClient`/`clientUses` 已清零）；
- 协议：按需声明 `S01..S22` Opt-In Manifest（含 `113.1` 新增的 `file_handlers`、`ui.icon` 清洗 SVG、`ui.views[].toolbar_actions`），零 `@1` 动作后缀、零版本号、零 `100_000_000` 客户端同步硬顶；
- 内容技能包：`plugins/content`（非 pnpm）吸收原 `packages/system-skills`，统一无版本内容技能格式。

## 3. 已完成删除、合并、改名与新增一览

| 原包 / 新包 | 终态去向 | 落点 |
| --- | --- | --- |
| `packages/plugin-sandbox` | 已删；统一单扩展进程在 `apps/local-host/src/extension-host/` | `113-5` |
| `packages/im-ui` | 已删；聊天前端并入 `apps/workbench` 单一聊天底座 | `113-6` / `113-8` |
| `packages/system-skills`（非 pnpm） | 已删；并入 `plugins/content` | `113-5` |
| `horizontal/evidence` | 已删；统一收口 `packages/storage` Home CAS | `113-4` |
| `horizontal/home` | 已删；并入 `horizontal/surfaces` 唯一声明式首页 | `113-6` |
| `horizontal/connector-host` | 已删；第 113 批先收拢至宿主，后于 `62-4B-2f`（`#3706`）拆出为 `horizontal/connectors` | `113-5` / `62-4B-2f` |
| `horizontal/person-settings` | 已并入 `apps/local-host/src/person-settings/`（`BLIND-28`） | `113-8` |
| `horizontal/automation-recommender` | 已并入 `apps/local-host/src/automation-recommender/`（`BLIND-28`） | `113-8` |
| `plugins/official-integrations/{github,gmail,rss}` | 4 合 1 并入 `plugins/official-integrations/catalog` | `113-5` |
| `server/src/continuity/` | 已删（剥离 Goals 本机接续耦合；`apps/server/` 与 `server/` 保留） | `113-8` |
| `horizontal/project-approvals` | 已改名 `horizontal/permissions` | `113-3` |
| `tooling/design-board` | 新增开发专用包（剥离 `/__ui/catalog`，仅 `devDependencies`） | `113-8` |

## 4. 五条唯一主链落点

| 主链 | 唯一入口 | 落在哪些包 | 禁止再出现的第二条路 |
| --- | --- | --- | --- |
| **权限** | `UnifiedPermissionService.check` / `recordGrant` / `onRevoked` | `horizontal/permissions`、`packages/contracts`（`platform/permissions`）、`apps/local-host`、`horizontal/agent-host` 薄适配器 | 平行 `*-authority.ts`（`assistant-authority.ts` 已于 `113.1` 拆清）/`*-policy`/`*-grants`、私有 TTL、卸载清权 |
| **插件** | `PartitionPluginHost` 装配 → 单 `ExtensionHost` → opaque `srcdoc` 帧 | `apps/local-host`（`src/extension-host/`）、`packages/plugin-runtime`、`packages/plugin-sdk`、`packages/ui-host`、`apps/workbench`、`packages/contracts` | `packages/plugin-sandbox`、`installed-*` 重复宿主、`HomePluginHost`、`pageClient`/`settingsClient`/`clientUses`、按来源或官方标签分叉 |
| **模型** | `horizontal/agent-host` | `horizontal/agent-host`（唯一依赖 `@prologue/sdk`）、`vendor/prologue-sdk/` | 别处直调模型、`image-api` 独立供应商孤岛 |
| **动作** | `ActionService` + `/api/internal/action-service` | `packages/kernel`、`apps/local-host`、`apps/mcp`、`apps/cli`、`packages/contracts` | 其他 `/api/internal/*` 网关、MCP 3 路分流、动作 `@1` 后缀 |
| **刷新** | `invalidate(target)` → 单条 leader-elected 复用 SSE → `onRefresh` | `apps/local-host`、`apps/workbench`、`packages/plugin-sdk`、`packages/contracts` | 多条分裂 SSE、`/view-revision` 轮询、非必需 `location.reload()`、全局无参广播风暴 |
