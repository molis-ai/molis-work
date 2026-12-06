# CLI 与开发

> **决定 70（2026-11-28）口径切换声明**：新代码与评审一律以 [`AGENTS.md`](../AGENTS.md)、[决定 70](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70) 与 [瘦身与统一权限总规范](../specs/slimming-and-unified-permissions/spec.md) 为准。
> 核心收口：登录仍为必需，已登录后断网或登录过期不锁本机数据（`BLIND-10`），`home snapshot`/`restore` 收敛为整个 Home 的轻量 SQLite 热备 + APFS `clonefile`（`D-57`，已落地），`service start/stop/restart` 移除冗余 `--confirm`（`BLIND-15`），`plugin-cli` 精简为 `create`/`dev`/`pack`/`install` 四命令并删除签名子命令（`BLIND-13`），废止 macOS Seatbelt 沙箱双轨改为统一单扩展进程 `ExtensionHost`（`A1`），门禁收口为 6 项真护栏与按需工具（`113-2`）。
> 本文中涉及 Seatbelt 沙箱、签名 CLI 与旧门禁链路的条款仅为过渡期现役记录，将于 `113-2`～`113-8` 随代码同步删改。

## Home 备份与恢复

`molis-work home snapshot --to /绝对路径/新目录 [--home /原Home] [--json]` 复制整个 Home；`--home` 省略时沿用产品的 Home 解析。`--to` 必填，目标尚不存在、父目录已存在，且目标与 Home 不能互相包含。参数重复、未知或缺值直接拒绝。成功时 stdout 是 JSON（不加 `--json` 时是路径和数量），失败只向 stderr 写错误并返回 1。

Host 在运行时备份经 Host 在线完成（常驻宿主内部网关 `POST /api/internal/action-service` 的 `home.snapshot`），不必先停服务；Host 未运行时命令取得 Home 写锁离线复制。SQLite 文件用 SQLite 在线备份复制（含已提交 WAL），其余文件用 APFS 克隆（写时复制）并算 SHA-256；复制途中变化的文件先重试，仍变化则拒绝（`host.home_snapshot.changed`）。不复制、恢复时留在原处的只有：不许进快照的凭据（密钥、MCP 客户端凭据、控制令牌、浏览器登录态等）、可再生或可重装的（日志、程序文件与安装记录）、设备同步状态与项目默认位置 `outputs/`、恢复自己用的锁与日志；逐项见 [HOME-DATA 第 7 节](system/HOME-DATA.md#7-备份整个-home-的热备份与恢复)。锁、SQLite 侧车、缓存和 `node_modules` 直接跳过。Host 运行时若助理的运行记录正在写，快照会重拍，几次都拍不到停下的时刻就拒绝。因为密钥不在备份里，备份不是密钥备份，要自己另外保管。

输出目录里有 `manifest.json`（`home_directory`、`space_id`、`created_at`，每项 `{path, kind, mode, size, sha256, sqlite}`）和 `data/`。先在目标旁的 `.molis-home-snapshot-<uuid>` 暂存，全部完成后改名发布；目标已存在则拒绝，不覆盖。没有备份的保留期与自动清理，也没有 `snapshots.json`。

`molis-work home restore --from /备份目录 [--home /原Home] [--json]` 只离线运行：必须取得 Home 写锁，Host 在运行时拒绝（先退出 App 并停止服务及其他写入进程）。恢复先核对清单的 `home_directory` 等于该 Home 的真实路径、`space_id` 一致；换机器或换路径不是恢复，是 113-6 的导入。还核对每个路径都是严格相对且不含链接、哈希与大小都对得上，快照里的库与现在这个版本的存储格式一致（旧版本做的备份不升级，`host.home_restore.version_mismatch`），任何一项不过都在改动 Home 之前拒绝。通过后把完整副本暂存在 Home 内，在 `agent-runtime/.molis-home-restore.json` 写持久日志，再逐单元交换（含保留项的目录逐个子项交换），被换下的原内容放进 `<Home>/restore-originals-<op>`，不自动删；`molis-work home originals` 列出每一份及大小，`molis-work home originals --remove <名字>` 清掉其中一份。

恢复中途中断时，所有入口以 `recovery_required` 拒绝，直到运行 `molis-work home restore --recover`，它把恢复向前完成，不会回滚。没有回滚命令。

恢复就是换回快照（用户 2026-12-01 裁定）：快照之后新增、修改、删除、撤销的一切（记忆的删除与停用、候选的清除、授权的撤销与新给、归档）都回到快照时的样子，删掉的记忆会回来，撤销的授权会回来，之后新给的授权与新加的内容会消失；跨设备与合并两边变化归以后的服务端同步。登录账号的 Home（`spaces/<id>/`）同样备份、同样换回。服务连接和其中保存的登录凭据（密文）也随快照回来，恢复前先用本 Home 现在的密钥认证。例外只有：项目默认位置（`outputs/`）里的文件和同步进度不受恢复影响；不许进快照的密钥与凭据、浏览器现在的登录状态、可再生的程序文件留在原处。命令开始前会把这些打出来。快照之后才接入的 Runtime，其凭据移进这次的原内容，要重新接入。浏览器登录态不在备份里，恢复后重新登录；系统不接受原书签时须重新选择目录。恢复不联网重装，也不创建替代安装或替代密钥。开发前阶段不保留旧开发 Home，不兼容时直接清空并干净重建。

## 安装代码的开发边界

`pnpm build` 先经 `build:migrated-packages` 调用 `workspace:build`，按依赖顺序清理并重建输入或产物已变化的 workspace 包，跳过构建记录仍有效的包；随后重新生成根入口、PTY bundle 和安装构建指纹。删除或移动源码会使所属包及依赖它的包重新构建，避免旧 JS 留在 npm/DMG；无构建记录时会构建全部包，需要强制整体重建时用 `pnpm build:clean`。只清生成目录，不清 node_modules 或用户数据。增量判定与机器槽规则见 [并行开发 §5](system/PARALLEL-DEVELOPMENT.md#5-builds-tests-and-the-machine-slot)。Plugin CLI 的稳定 bin 启动文件随源码存在，干净 `pnpm install --frozen-lockfile` 后构建即可使用 `pnpm exec molis-work-plugin --help`。包边界扫描覆盖 src、tooling 和 bin 中的 JavaScript/TypeScript 调用。

Desktop 发布脚本归 `apps/desktop/tooling/`，根 `pnpm desktop:*` 命令不变。它调用 Local Host 的 `createMolisWorkRuntimePayload` 生成自包含目录，不在孤立资源目录对 workspace:* manifest 再执行 npm install。失败不覆盖已有资源，vendor 来源、SBOM、许可证随 payload 和 Home 安装保留。

Home 安装、Runtime 接入、常驻 Web 服务和卸载的实现统一在 `apps/local-host/src/installer/`，调用者通过 `@molis-ai/molis-work-app-local-host` 公开入口使用；旧 `src/install/` 已删除。不要在 CLI/Web 中复制预览、确认、所有权、回滚和清理规则。

`installMolisWorkHome` 必须接收明确的 `sourceDirectory`；只有产品根 CLI 根据自己的入口位置补默认值，因此从其他工作目录执行、不传 `--source` 仍安装同一个产品。卸载器必须注入 `UninstallProjectAccess`，`apps/local-host/src/local-uninstall.ts` 负责只读连接与现有 Demo 删除装配；Projects 的公开检查负责 catalog facts，预览不迁移数据库。

修改 workspace 源码后必须重新构建。`pnpm build` 最后通过 `apps/local-host/tooling/write-build-manifest.mjs` 调用 Local Host 的构建记录生成函数，覆盖根源码、workspace 包源码/配置和构建脚本；不要单独生成记录掩盖旧构建。新建 workspace 层级时同步 installer fingerprint 的包发现范围与构建列表。定向回归包括 `tests/install.test.ts`、`tests/service.test.ts`、`tests/uninstall.test.ts`、`tests/uninstall-catalog.test.ts`，真实 Web/Desktop 调用由对应集成测试覆盖。DV4 完整发布验收尚未完成，不能把这些回归当成可发布证明。

## macOS 构建运行时

2026-11-04 排查到本机 CLT 内的 `swift-package` 与 BuildServerProtocol framework 版本不一致，且默认 macOS 27 SDK 与 Swift 6.3.3 不匹配。使用 Swift 官方 6.3.3 发布包中完整的工具链，配合已安装 macOS 26.5 SDK，Foundation/AppKit 编译、SwiftPM 与整个 Work 构建已通过；没有绕过原生助手编译或更改系统 xcode-select。

本机隔离工具链存放在主检出的已忽略 `node_modules/.cache/toolchains/`，包含激活脚本和来源记录。每个新的构建 shell 先执行：

```sh
source /path/to/molis-work/node_modules/.cache/toolchains/activate-work-build-env.sh
pnpm build
```

2026-11-05 排查发现 Homebrew 构建的 Node 依赖外部 `libnode.*.dylib`，会被插件既有的 Seatbelt 沙箱规则拒绝。仓库现已强锁定官方独立发行版 **Node `24.15.x`**（与 `.nvmrc` 的 `24.15.0`、根 `package.json` 的 `engines.node: ">=24.15.0 <24.16.0"` 以及内置 SQLite `3.51.3` 一致；使用其他 Node 版本会导致项目库插件 SQL 语句全部被拒，见下方「发布产物验证」）。请使用官方独立 Node `24.15.x` 安装包搭配完整 Swift 工具链，不要启用旧的 Node 26.x 或 Homebrew 动态链接版 Node；组合激活脚本同步选择该份 Node `24.15.x` 与 Swift 工具链，来源记录保存在同一工具链缓存。

脚本只设置该 shell 的 PATH、SDKROOT 和工具链路径。其他机器不依赖此绝对路径，使用一致的完整 Swift 工具链与匹配 SDK 即可。当前来源为 Swift 官方 `swift-6.3.3-RELEASE-osx.pkg`，SHA-256 为 `ee82e57774d6650f94aa06302435d6f44a055b9411698db8ecb85d9a3bcc91d0`，签名 Swift Open Source（V9AUD2URP3）与 Apple notarization 验证通过。

## 当前Goal、父目标与依赖

当前工作由事件状态表示，公开读取使用 `goals.state.read`。父目标按自己的当前约定、报告、要求和适用阻塞判断完成，子目标数量不构成完成证明。未完成依赖影响正式完成，但不禁止记录普通笔记或部分结果。

结构影响与图合法性由 Goals Module 的规划图计算，当前候选读取事件work_status，不读取旧叶子分类。关系变化通过当前有限Goal Tree提案及受保护用户决定处理；不再生成clarifier Claim、Draft Dialogue或旧动作token。回归见 `tests/goal-tree-event-flow.test.ts`、`tests/goal-events-state.test.ts` 和 `tests/planning-engine.test.ts`。

## CLI

公开 CLI 顶层提供本体安装、常驻服务、demo、安全卸载、插件管理、`molis-work home snapshot` 备份、`molis-work home restore` 恢复与中断续接与 `molis-work v1 <operation>` 管理接口；下面列出 v1 操作：

```text
review-request | review-decide
```

（原写死的 Goals 命令 `init`、`snapshot`、`active-goal`、`goal-tree-*` 已随第 44 批删除，PEQ-15，不留旧名；CLI 仅保留平台通用受保护审阅命令。）

每条 v1 命令用 `--project <项目 ID 或名称>` 指明这个 Home 里的项目（从目录库找到它的库；先按 ID 找，同名的多个项目一律拒绝并列出各自的 ID），或用 `--db PATH` 指明项目数据库并在 JSON 中带当前项目的 `project_id`；没有默认路径。复杂输入可以通过 `--json` 或 `--file payload.json` 传入。 `review-request` 以原动作 `action` 和 `request_id` 读取待审请求，也可传精确 `reference` 回看。本人确认当前选项后用 `review-decide` 提交同一引用、`choice_id`、稳定的 `request_key` 和可选备注。常驻 Host 给出本机本人身份和管理出处。日常笔记、报告、约定、收尾与继续用 MCP 或 Web。

插件作者的命令（`molis-work plugin create`、`validate`、`dev`、`pack`）见[插件开发手册](platform/PLUGIN-DEVELOPMENT.md#创建和运行)；`validate` 也查 Manifest `ui.locales` 声明的语言文件，挡得住的失败、只提示的放进 `locale_notes`，读法见手册的[界面文字与语言文件](platform/PLUGIN-DEVELOPMENT.md#界面文字与语言文件)。

`molis-work demo remove --confirm` 先问这个 Home 的常驻服务：常驻服务应答时，由它的删除服务来删（项目里的终端还开着就拒绝，和设置页一样；删除记在本机这个人名下），地址按环境变量 `MOLIS_WORK_WEB_URL` > Home 的 `run/endpoint.json` > `http://127.0.0.1:4173` 找（与桌面、启动器同一套）。Home 里没有控制令牌、或那个地址没人应答，命令才在自己的进程里删；应答的是别的 Home 的服务、或终端还开着，命令报错退出，示例项目原样保留。`molis-work uninstall` 先停掉常驻服务，再在自己的进程里清示例项目。

插件作者可以用 `molis-work plugin validate` 检查 Manifest、文件和声明。声明了 `state_machines` 时输出相应机器清单。检查只读包元数据。写法见[状态机 Skill](../skills/molis-plugin-dev/state-machine.md)。

隔离 Home 最小真实评测命令用 `pnpm eval:run`（`tsx scripts/run-evaluation.mts`）：默认 `--mode stand-in` 在临时隔离 Home 启动真实宿主、插件、Prologue 运行时与 `system.observation`／`system.evaluation` 并自动清理临时目录；`--verify-reproducible` 在两个独立临时 Home 校验判定摘要一致；`--mode live` 默认按 Gemini 系列（`gemini-2.5-flash`、`https://generativelanguage.googleapis.com/v1beta/openai`）内联读取 `GEMINI_API_KEY`（或 `MOLIS_EVAL_API_KEY`），严拒读写 `~/.molis-work`。说明见 [Evaluation 服务文档](horizontal/evaluation.md)。

## 项目结构

> 仓库是插件基座加多插件的 Monorepo：包清单以 `scripts/workspace-packages.mjs` 为准，当前数量由 `pnpm workspace:check` 输出；成熟度按 [SSOT-MATRIX](SSOT-MATRIX.md) §2 的四个词（`production`、`experimental`、`slice`、`absent`）标注，其中 `absent` 只用于尚未建包的目标路径。根包只装配产品启动器，不导出代码。真实状态和 owner 见 [架构 SSOT 索引](SSOT-MATRIX.md)。

```text
apps/                        产品入口与 composition root 边界
packages/                    Foundation package；公开合同由 contracts 的 package.json exports 声明
server/                      聊天与接续的事实模块，按 Module 计
modules/                     业务事实 owner；当前包与未来目标路径见 SSOT-MATRIX §5
horizontal/                  横向运行服务与平台产品服务（记忆、放置、搜索、项目资料）
plugins/                     Native Plugin 与官方 Integration Plugin；清单由登记表提供
packages/plugin-runtime/     FD3 本地 Plugin 生命周期参考实现
packages/plugin-sdk/         FD3 Manifest 与 Integration Plugin 定义 API
plugins/official-integrations/
                             官方 Manifest、Provider Adapter 与安装 package
apps/workbench/              工作台外壳：底栏、插件选择、按 Manifest 派生的导航与插件页面接线
apps/desktop/                AP4 Desktop Shell、Panel、菜单栏与 Tauri native adapter
apps/cli/                    当前管理命令的解析、Host调用与输出
apps/mcp/                    平台 MCP schema、协议、项目工具分发；插件贡献由 Host 从 Manifest 合成
packages/ui-host/            UI Contribution registry、surface render 与 Slot mount 校验
packages/design-system/      AP3 主题偏好、浏览器视觉基础与分层样式
plugins/native/feed/         FD4 Feed/Attention/Source UI 和 HTTP route table
plugins/native/goals/        Goals 插件，拥有 Goal 事实与事件协议
                             当前用户决定、有限结构提案、来源与历史事实
tooling/plugin-cli/          Plugin CLI 边界；真实开发工具由 DV3 实现
scripts/workspace-packages.mjs
                             包清单、manifest、入口、README 与 Contract 接线检查
apps/desktop/launchers/mcp/server.ts            MCP 启动入口；协议归 apps/mcp，装配归 Local Host
apps/desktop/launchers/web/server.ts            Web 启动入口；HTTP/资源装配归 Local Host，页面归 Workbench/Native Plugin
apps/desktop/               Desktop 平台与 Native adapter；旧 src/desktop 已删除
apps/local-host/src/installer/
                             安装、Runtime 接入、常驻服务与安全卸载的唯一实现
apps/local-host/tooling/     构建记录与 npm 发布包生成；调用 Local Host 公开 API
apps/desktop/tooling/        macOS 构建、Runtime payload、安装与启动脚本
apps/desktop/launchers/cli/main.ts              CLI 启动入口；命令归 apps/cli，装配归 Local Host
apps/desktop/src-tauri/      macOS App 的 Cargo/Tauri 配置；Rust 入口在 apps/desktop/adapters/tauri
examples/seed-demo.mts       调用产品 demo 生命周期的开发脚本
docs/screenshots/            README 产品截图
skills/molis-plugin-dev/     插件开发 Skill（随安装发布，不自动挂 Runtime）
tests/goal-events-state.test.ts
                             当前要求、决定、完成与继续的状态转换
tests/goal-event-imported-requirements.test.ts
                             导入的要求、原历史和批准的保留
tests/goal-tree-event-flow.test.ts
                             有限树提案、用户决定、图与事务边界
tests/command-entry-chain.test.ts
                             当前MCP/Host/CLI入口组合与持久化
tests/host-entry-consistency.test.ts
                             组合调用、并发排队与Host资源生命周期
tests/mcp.test.ts            MCP audience、权限与连接回归
tests/mcp-action-catalog.test.ts
                             对外 MCP 目录：平台工具加已授权的动作
tests/web.test.ts            Web 数据与交互回归
tests/desktop-tui.test.ts    第三栏启动、面板与本机 PTY 回归
tests/i18n.test.ts           界面语言回归
tests/uninstall.test.ts      用户数据保留、强确认与恢复收据回归
PRODUCT.md                   产品定义
DESIGN.md                    shipped UI 设计系统
docs/SSOT-MATRIX.md          架构、包状态和迁移 owner 的权威索引
docs/system/                 分层、依赖、迁移与巨大单元清单
docs/modules/                事实 owner 与 API 边界；含未来目标及已迁入插件的概念文档，不与现存 Module 包一一对应，以 SSOT-MATRIX 为准
docs/horizontal/             `horizontal/` 下各服务的技术边界（Memory、Placement 见各自包 README）
docs/platform/               Plugin、Storage、Exchange 与 UI 平台机制
specs/molis-work-architecture-reorganization/spec.md
                             本次重组的完整已确认 Contract
```

### 重组期间的开发规则

- 根 `pnpm build` 先增量构建 workspace 包，再重新编译启动器并刷新安装构建指纹；`pnpm build:clean` 强制整体重建。`workspace:*` 只跑 workspace 包，`*:all` 同时跑两者。
- 新代码只能通过 public entrypoint 调用其他 owner；禁止 deep import、跨 Module Store 和 App 直写业务数据库。
- 已建的 package 要有真实实现：不得注册假 Provider、假 Store、UI 入口或伪成功 API；还没建的目标只留在 SSOT 的 `absent` 行。
- 每个迁移切片同时更新目标 package README 和对应 Module/Service 文档。
- 巨大单元（超过阈值的文件、类、函数）的 owner、判定与计划见 [巨大单元清单与判定](system/HUGE-CLASS-MIGRATION.md)。

## 对外 MCP

对外只有 `molis-work-mcp`：连接工具，加上每个已授权的动作。写插件的顺序和要素取舍见 [molis-plugin-dev Skill](../skills/molis-plugin-dev/SKILL.md)。作者步骤见 [Plugin 开发 · 对外 MCP](platform/PLUGIN-DEVELOPMENT.md#对外-mcp)。Runtime Skill 协议见 [MCP 接入](mcp.md)。

### 调用链

```text
molis-work-mcp
  apps/desktop/launchers/mcp/server.ts     进程入口
  apps/local-host/src/mcp-server.ts        装配、实时发现、按 catalog entry 分发
  apps/local-host/src/mcp-catalog.ts       平台工具 + 已授权且可用的动作
  apps/local-host/src/mcp-client-calls.ts  每次问统一权限服务：客户端在这个空间的开关、单个动作的允许
  apps/local-host/src/mcp-authority.ts     list/call 同闸
  apps/local-host/src/action-gateway.ts    动作 → 常驻 Web Host
  apps/mcp                                 平台 schema、协议、连接工具、管理工具分发
```

每次 `tools/list` 和 `tools/call` 读取当前目录及授权；已连接的客户端也会看到变化，调用时再次校验。当前不主动发送 `tools/list_changed`。正式 launcher 有明确 Runtime Home 时，从同一 Home 的常驻服务取得动作；服务离线时只保留连接工具。

`tools/call` 按目录条目的 `source` 分发：

| source | 走到 |
| --- | --- |
| `action` | 同一 ActionClient；正式 stdio 通过本机通道进入常驻 Host 的注册表和执行队列。Runtime 的写入以会话身份为审计作者 |
| `platform` 且是连接工具 | `apps/mcp` 的 runtime-context handlers |
| 其余 `platform`（管理入口） | Host 注入身份后 `dispatchMcpProjectTool` |

### 改哪里

- **新增业务能力**：由插件声明动作合同和处理器，经过 SDK/Runtime 注册到同一目录；动作的 `audiences` 含 `mcp` 就会出现在授权列表里。无需 MCP 总表、按名称的分支或单独的 MCP 登记。账号和个人成果仍须遵守实际 owner 合同。
- **授权与设置页**：每个外部客户端在每个空间一个开关，存在统一权限服务里；开关开着时读与普通写按空间默认放行，对外发送与删除要本人对这一个动作的允许。判断在 `mcp-client-calls.ts`，设置路由在 `web-mcp-action-settings.ts`；管理入口在系统「能力 → 对外接入」。没有按工具名称的开关。

`agent.mcp` 是插件内 Agent 调外部 MCP，方向相反，不要复用。

## 前端与控件板

改工作台、插件或共享控件时，**视觉、动效、图标与色彩都是本切片的工作**，不是以后再说。编译过、测试绿、能点，都不等于做完。工艺底线见 [ui-craft-floor](../specs/ui-craft-floor/spec.md)；视觉规范见 [DESIGN.md](../DESIGN.md)（Soft Workbench）。

硬规则：

- **不准把操作系统默认控件当成产品 UI。** 禁止系统下拉菜单、系统颜色选择器、系统日期/时间弹出、`alert` / `confirm` / `prompt`、未换肤的 `range`。选择打开后必须是 `mw-menu`，原生 `<select>` 只可隐藏当表单值。文件选择可隐藏原生 input，按钮必须是 `mw-btn`。原生 `<dialog>` 只留 Escape 和焦点圈，外观走 `mw-*`。详见 [mw-select-custom-menu](../specs/archive/mw-select-custom-menu/spec.md)。
- **图标与色彩成套。** 动作图标从 Lucide 库取，色随表面（`--ink-soft`，当前 `--ink`）。插件没有身份色（画插件的地方 `--plugin-tint` 都是中性色）。墨蓝 `--action` 只给主操作和选中的选项；雾蓝 `--accent`（`--blue*` / `--focus` 的实际值）只给焦点、链接和进行中，不填按钮。状态走 status family。颜色、圆角、高度、时长只取共享 token（值只在 `packages/design-system/resources/` 的基线文件里），不写 hex，不用 `!important` 或按插件覆盖去压前面的层。不要第二套 emoji 图标。
- **动效成套，而且要做。** 只用 `--dur-*`（按压 130、状态 250、到达 420）/ `--ease-quint` / `--ease-spring` 和已有位移（分段滑块、目录 yield、底栏菜单升起、`craft-rise` 到达）。状态变了要看得出走过去或到达，不要硬切。hover 是色阶，不是浮起；按下缩一点再回来，回弹曲线只给 32px 以内的小东西（POLISH-35）。`prefers-reduced-motion` 去掉位移。不为动而动。
- **键盘焦点**只用 `--focus-stroke`（2px 雾蓝、偏移 1px）；字段是雾蓝边框加 3px 雾蓝光晕。不要自己写焦点色，不要去掉焦点。旧的「内侧 1px ink」规则（[neutral-focus-stroke](../specs/archive/neutral-focus-stroke/spec.md)）已被 Soft Workbench 取代。
- **字与层次。** 系统字体栈，字重只有 400 / 500 / 600（`--weight-body` / `--weight-control` / `--weight-title`），不准全局强制字重。工作都在一张连续白色工作面上，插件不画自己的外框卡片；只有浮起的东西投影。

改共享控件、状态或微动效，先打开 `/__ui/catalog` 对照标本再动手（本机用 `pnpm web` 起宿主，默认地址是 `http://127.0.0.1:4173/__ui/catalog`；真实底栏在 `/__ui/catalog/bar`，组合示例在「组合」一节）。一次性草稿可以先写在业务里，**进产品主链前换成 `mw-*`，不得带着系统控件进去**。已经达到产品美学要求的共享控件、状态变体或微动效，**要**补进 `packages/design-system` 的 Catalog。产品专属编排不必做成标本。用法见 [design-system README](../packages/design-system/README.md)；平台分工见 [UI Platform](platform/UI-PLATFORM.md)。

## 开发验证

遵循决定 85 的 **Mode S/L/P/C 分模式开工**与 **T0 / T1 / T2 三档精准验证纪律**（按改动影响面选命令，不要每改几行就全仓构建重测；完整规则见[并行开发第 1、5–8 节](system/PARALLEL-DEVELOPMENT.md#5-builds-tests-and-the-machine-slot)）：

- **预热工作树**：`pnpm worktree:new <lane>`（支持 `--from <ref>` 栈式分支、`--filter <pkg>` 首轮预构建与离线依赖/安全构建缓存复用）。
- **T0 · 编码循环（2–10 s，免全局 `machine-slot`）**：单包构建 `pnpm --filter <包> run build`（或 `tsc --noEmit`）+ 单文件单测 `node --test <文件>`（或 `node scripts/run-tests.mjs` 跑 1–3 个显式非浏览器单测文件）。新插件/模块单测默认使用 `@molis-ai/molis-work-test-kit` 的 `createIsolatedPluginHarness`（零无关内置插件）。
- **T1 · 定稿提 PR 前（仅跑 1 次，2–3 min）**：`pnpm build` + `node scripts/affected-tests.mjs --run` + `pnpm health:check` + `pnpm boundary:check` + `pnpm secrets:check`。
- **效率自检（`pnpm dev:efficiency`）**：会话中段（每 ~30 分钟 / 25 次工具调用或连续 2 次失败后）跑 `--hours 4` 查 6 项红灯并即时纠偏；T1 交接跑 `--hours 24`；每周或阶段关口跑 `--hours 168` 保持非开发空转 `< 30%`。
- **T2 · 全量 `full-suite`（仅 CI，日常 PR 不跑）**：仅在夜间 `main`、阶段关口（`57`/`76`/`90`）与核心引擎换包（`packages/storage`/`packages/kernel`/`@prologue/sdk`）于 CI 运行，**本机不跑全量**。

### 命令速查

```bash
# T0 · 单包构建与单文件单测（编码循环，免全局槽）
pnpm --filter @molis-ai/molis-work-plugin-goals run build
node --test tests/goals-example.test.ts

# T1 · 定稿交接（PR 前仅跑 1 次）
pnpm build
node scripts/affected-tests.mjs --run
pnpm health:check
pnpm boundary:check
pnpm secrets:check
pnpm dev:efficiency --hours 24

# 按需全量 workspace / 发布检查（非编码循环命令）
pnpm workspace:check
pnpm boundary:test
pnpm workspace:verify
pnpm typecheck:all
pnpm package:npm
```

单独检查某个 package 时使用其正式名称，例如：

```bash
pnpm --filter @molis-ai/molis-work-plugin-goals typecheck
pnpm --filter @molis-ai/molis-work-plugin-goals run build
pnpm --filter @molis-ai/molis-work-plugin-runtime typecheck
pnpm --filter @molis-ai/molis-work-integration-catalog typecheck
```

`workspace:check` 只核对 F2 包清单；`boundary:check` 扫描真实 import、依赖方向、Contract 入口、依赖环；`workspace:verify` 是本地与 CI 共用的完整 package 门禁。

### 页面资源体积

按需工具，不卡 CI（`113-2`）。改过样式、客户端脚本、插件客户端包、`/desktop/pty-client.js` 或字体，想看体积时在 `pnpm build` 之后跑 `node scripts/gates/page-assets.mjs --base origin/main`（`pnpm page-assets:check` 默认同样对照 `origin/main`），结果写进 PR。第 100 批 `100-2`（决定 58）已将逐字节任务许可替换为统一的路由与总载荷预算表 [`tooling/gates/page-asset-budgets.json`](../tooling/gates/page-asset-budgets.json)（原 `tooling/gates/page-asset-allowances/*.json` 已退役）：

- 按路由/平面总字节校验：`workbench`、`arrival`、`settings`、`pluginFrame`（含 `/assets/molis-work-plugin-frame.js`、`/assets/molis-work-composer.js`、`/desktop/pty-client.js`）、`pluginPacks`（全部 `/assets/molis-work-plugins/*` 与 `/assets/molis-work-pages-editor.js`）与 `fonts`。
- 每个非字体资源受 `maxSingleAssetBytes` 约束，每个插件包受 `maxPluginAssetBytes` 约束；未在预算表中归类的资源路径会直接失败，确保无遗漏。
- 路由预算内的正常开发改动无需提交任何逐字节许可文件；相对 `merge-base`，工具会报出比 `page-asset-budgets.json` 预算上限大的路由；调高上限在 PR 里写明原因、评审时看，不用先问用户。`--report [--json]` 只测量当前构建并显示逐文件字节和 gzip。

路由从 Host 的 `web-assets.ts`、插件登记与 `dist/web/pty-client.js` 中发现，具体读取范围和局限见 [`scripts/gates/page-assets-measure.mjs`](../scripts/gates/page-assets-measure.mjs)。

### 首屏字节

按需工具，不卡 CI（`113-2`）。`pnpm build` 后运行 `node scripts/gates/first-screen.mjs --base origin/main`：它用首屏 HTTP 采样器启动真实临时 Home 与固定项目种子，按[首屏清单](../tooling/gates/first-screen.json)实测到达页（`arrival-empty`）、项目选择（`chooser`）、默认工作台（`workbench-default`）与全部插件工作台（`workbench-all-plugins`）的中英文冷、热真实字节，并与 [`tooling/gates/page-asset-budgets.json`](../tooling/gates/page-asset-budgets.json) 的 `firstScreen` 冷/热上限比对（示例项目 `workbench-demo` 只报告）。任何登记路径返回错误、响应截断或 SSE 首事件超时均报失败；调高上限在 PR 里写明原因、评审时看。

当改动触及首屏路由、静态资源清单或壳层加载顺序时，按需通过独立浏览器做一次防漏核对（不再要求每批开工前无条件必跑）。构建后运行：

```sh
node scripts/machine-slot.mjs run browser --label 'first-screen audit' -- node scripts/first-screen-report.mjs --runs 1 --pages arrival-empty,chooser,workbench-default,workbench-all-plugins,workbench-demo
```

`audit.json` 列出浏览器实际发出的未登记 GET、测量未重放的非 GET 或其他来源的请求，以及未观察到的登记路径。清单差异供评审检查。Host 中断、页面或登记资源响应失败、采样未完成时，报告以非零退出，保留上一次的完整结果。

### 推送前扫描密钥

推送前扫描密钥：先 `git fetch origin main`，再跑 `pnpm secrets:check`。它逐个提交扫描本分支相对 `origin/main` 合并基点新增的行（`scripts/check-secrets.mjs`），找 OpenAI/Anthropic key（`sk-…`、`sk-ant-…`）、GitHub 令牌（`ghp_…`、`github_pat_…`）、Slack 令牌、AWS access key（`AKIA…`）、Google API key（`AIza…`）、私钥块、JWT，以及 `api_key`、`secret`、`password`、`token` 这类名字后面带引号、至少 12 位且字母数字混合的字面量（引用、`${…}`、占位符和网址不算）。名字也包括 `secretKey`、`private_key`、`aws_secret_access_key`、`clientKey` 这类以 secret、private、access、client、auth、signing、encryption 开头的 key（单独的 `key` 不算），名字和 `=` 之间可以带类型标注（`const apiKey: string = "…"`）。文件名里带引号、反斜杠、控制字符的文件（git 在 diff 头里会加引号转义）同样会被扫描，日志里的文件名也会把控制字符转义；读 diff 时关掉外部 diff 驱动、textconv 和 diff.noprefix，不受本机 git 配置影响。命中只打印文件、行号、规则和值的前 4 位，不打印整条。CI 的 `checks` 作业第一步跑同一条命令（拉取完整历史；PR 取其基线分支，合并队列取队列基点，推送 main 取推送前的提交），经 `Verify` 挡合并；规则本身的测试 `tests/secret-scan.test.ts` 在同一作业的「Build product contracts hold」一步里跑。

- 真凭据：不要只在后一个提交里删掉，它已经在历史里；用 rebase 或 squash 从所有提交里去掉，再轮换这把密钥。密钥进 Home 的密钥库或环境变量，代码里只放引用。
- 已在 main 上的测试数据：把确切值（或一条用 `^…$` 锚定的 `/正则/`）连同理由写进 `tooling/gates/secret-allowlist.txt`，每行一条：`<值>  # 理由`。没有理由的行会让扫描报错退出。不要为让扫描通过去放宽规则。
- `node scripts/check-secrets.mjs --all` 审计整棵树；`--base <ref>` 换基线。它不读 YAML 里不带引号的值，不看二进制文件，也不认识没有固定形状的口令。

### 发布产物验证

当前 Desktop payload 包含根 dist、正式 workspace 运行依赖、Runtime Skill、Node 和 vendor 来源/许可资产，不包含第二套业务实现。npm 使用 `pnpm package:npm`：先完整构建，再由 Local Host tooling 在临时目录生成 `release/npm/*.tgz`。需要其他输出目录时用 `pnpm package:npm /absolute/output`。不要直接在源码根执行 npm/pnpm pack；它会提示正确命令，避免生成含 workspace:* 的不可安装包。

npm 产物随包交付实际依赖的 workspace 与 vendor JavaScript 包，按各包 files 声明保留发布资产；注册表依赖由消费者正常安装，PTY 不带入构建机二进制，也不附 Node。消费环境需要 Node 24.15.x：项目库用的就是它自带的 SQLite，别的 Node 上插件语句全部被拒，启动时会说。本地验收先在新目录执行 `npm install /absolute/archive.tgz`（不能跳过安装脚本），再执行 `node tests/npm-distribution-smoke.mjs /absolute/consumer`。该检查通过实际产品入口验证 CLI、SQLite 持久化、PTY、方法资产、Home 安装及源包不可用时的 MCP 握手；只支持当前 Unix 测试宿主，不声称验证其他平台。

上句描述当前发布物；DV4 的干净环境完整发布验收仍未完成。

## 账号环境启动

首次使用 Node 24.15.x 和 pnpm 11.9.0，运行 `pnpm install --frozen-lockfile` 与 `pnpm build`。根据所选环境填写普通配置，并从 `secrets.example/` 复制同名文件到忽略的 `secrets/`。当前账号客户端无需供应商秘密，Work 的模板只有注释。

| 命令 | Auth | Work | Home |
| --- | --- | --- | --- |
| `pnpm start --env dev` | `http://127.0.0.1:8787` | `http://127.0.0.1:4207` | `~/.molis-work-environments/dev` |
| `pnpm start --env test` | `https://auth.test.molis.ai` | `http://127.0.0.1:4207` | `~/.molis-work-environments/test` |

启动前会检查 Node 版本和终端编译工具。缺少终端工具时仍可使用其他功能，加 `--strict-native` 可在检查失败时停止启动。

`--desktop` 会从当前检出启动桌面界面并附着经过本机身份校验的相同 Host。启动前需停掉自己上一次启动的 Work。账号会话按切换后的本机会话代次失效，两套 Home 和项目文件保留。

<a id="local-login-test"></a>
### 本机登录测试（dev）

按 Auth 仓库的部署说明准备 dev 环境和 Auth v1 客户端，再执行 `npm start -- --env dev`。在 Work 执行 `pnpm start --env dev` 并打开 127.0.0.1:4207，用已配置供应商的账号完成认证。启动失败时检查 Auth 的客户端登记和固定端口。

macOS payload 从对应环境的 properties 生成公开账号与同步配置。安装版以 `http://127.0.0.1:4173/account/callback` 登记，源码开发以 `http://127.0.0.1:4207/account/callback` 登记。测试环境的 `desktopClientId` 与源码的 `clientId` 分别绑定两个回调。安装版若使用备用 Host 端口，精确回调需要 4173 恢复可用后才能完成登录。安装包内只包含客户端所需的公开配置。

测试安装版显示为 Molis Work Test（`com.molis.work.test`），使用 `~/.molis-work-environments/installed-test`。测试安装版由自身启动 Host，升级时跳过正式产品的常驻服务注册。源码 test 仍使用 `~/.molis-work-environments/test`，正式安装版继续使用现有 Home。

`pnpm start --env test` 在同一个源码端口 4207 启动 Work，登录连接 `https://auth.test.molis.ai`，同步连接 `https://work.test.molis.ai`。固定端口一次只运行一个 Work 进程。登录后进入个人空间，在同步设置里选择要同步的内容。

`syncOrigin` 为空时同步不可用。dev 可选 `http://127.0.0.1:8788` 的本地同步服务，prod 使用平台核准的正式 HTTPS 入口。修改地址后重启生效。

### 测试文件的类型盘点

`pnpm typecheck:tests` 使用严格noEmit配置检查全部测试及类型依赖，目前因存量问题返回非零；暂不属于必过CI。口径、起点对照和后续分批方案见[D0069阶段记录](reviews/daily-quality/2026-11-08-test-types.md)。
