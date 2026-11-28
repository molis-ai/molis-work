# 基线依赖图

本次取样提交 `0587346653`。按登记读取每个包的 `package.json.dependencies`，留下指向另一个登记包的边。下表列出全部 75 个节点和 264 条有向边，逐节点深度优先遍历没有回边。表是此次测量的快照。动态动作调用另见[运行调用链](../../docs/system/CALL-CHAINS.md)，源码导入和清单分层由 `pnpm boundary:check` 分别检查。

| 调用方 | 直接依赖 |
| --- | --- |
| [apps/cli](../../apps/cli/package.json) | `packages/contracts` |
| [apps/desktop](../../apps/desktop/package.json) | `apps/local-host`、`horizontal/runtime-host`、`packages/contracts`、`packages/design-system`、`packages/plugin-sdk`、`packages/storage` |
| [apps/local-host](../../apps/local-host/package.json) | `apps/cli`、`apps/mcp`、`apps/workbench`、`horizontal/account`、`horizontal/agent-host`、`horizontal/appearance`、`horizontal/automation-recommender`、`horizontal/blueprints`、`horizontal/connector-host`、`horizontal/evaluation`、`horizontal/evidence`、`horizontal/home`、`horizontal/kit`、`horizontal/knowledge`、`horizontal/mainline`、`horizontal/memory`、`horizontal/observation`、`horizontal/person-settings`、`horizontal/placement`、`horizontal/plugin-studio`、`horizontal/project-approvals`、`horizontal/runtime-host`、`horizontal/scheduler`、`horizontal/search`、`horizontal/sessions`、`horizontal/surfaces`、`modules/acceptance`、`modules/artifacts`、`modules/attention-resumption`、`modules/characters`、`modules/context-ledger`、`modules/judgment-rules`、`modules/private-work-context`、`modules/projects`、`modules/shelf`、`modules/sync-replication`、`packages/contracts`、`packages/design-system`、`packages/im-ui`、`packages/kernel`、`packages/plugin-runtime`、`packages/plugin-sandbox`、`packages/plugin-sdk`、`packages/storage`、`packages/ui-host`、`plugins/native/coding`、`plugins/native/cognia`、`plugins/native/dataset`、`plugins/native/diff`、`plugins/native/feed`、`plugins/native/form`、`plugins/native/git`、`plugins/native/goals`、`plugins/native/images`、`plugins/native/inbox`、`plugins/native/issues`、`plugins/native/jelly`、`plugins/native/lingguang`、`plugins/native/pages`、`plugins/native/ppt`、`plugins/native/risk`、`plugins/native/schedule`、`plugins/native/todo`、`plugins/native/work-brief`、`plugins/native/workflows`、`plugins/official-integrations/catalog`、`plugins/official-integrations/github`、`plugins/official-integrations/gmail`、`plugins/official-integrations/rss`、`server` |
| [apps/mcp](../../apps/mcp/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [apps/server](../../apps/server/package.json) | `packages/contracts`、`packages/im-ui`、`server` |
| [apps/workbench](../../apps/workbench/package.json) | `horizontal/plugin-studio`、`modules/artifacts`、`modules/shelf`、`packages/contracts`、`packages/design-system`、`packages/im-ui`、`packages/plugin-sdk`、`packages/ui-host`、`plugins/native/coding`、`plugins/native/cognia`、`plugins/native/dataset`、`plugins/native/diff`、`plugins/native/feed`、`plugins/native/form`、`plugins/native/git`、`plugins/native/goals`、`plugins/native/images`、`plugins/native/inbox`、`plugins/native/issues`、`plugins/native/jelly`、`plugins/native/lingguang`、`plugins/native/pages`、`plugins/native/ppt`、`plugins/native/risk`、`plugins/native/schedule`、`plugins/native/todo`、`plugins/native/work-brief`、`plugins/native/workflows` |
| [horizontal/account](../../horizontal/account/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [horizontal/agent-host](../../horizontal/agent-host/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/appearance](../../horizontal/appearance/package.json) | `packages/contracts`、`packages/design-system`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/automation-recommender](../../horizontal/automation-recommender/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/blueprints](../../horizontal/blueprints/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/connector-host](../../horizontal/connector-host/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [horizontal/evaluation](../../horizontal/evaluation/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/evidence](../../horizontal/evidence/package.json) | `packages/contracts`、`packages/storage` |
| [horizontal/home](../../horizontal/home/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/kit](../../horizontal/kit/package.json) | `packages/contracts` |
| [horizontal/knowledge](../../horizontal/knowledge/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [horizontal/mainline](../../horizontal/mainline/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/memory](../../horizontal/memory/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [horizontal/observation](../../horizontal/observation/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/person-settings](../../horizontal/person-settings/package.json) | `packages/contracts`、`packages/storage` |
| [horizontal/placement](../../horizontal/placement/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [horizontal/plugin-studio](../../horizontal/plugin-studio/package.json) | `packages/contracts`、`packages/design-system`、`packages/plugin-sandbox`、`packages/plugin-sdk` |
| [horizontal/project-approvals](../../horizontal/project-approvals/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/runtime-host](../../horizontal/runtime-host/package.json) | `packages/contracts` |
| [horizontal/scheduler](../../horizontal/scheduler/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/search](../../horizontal/search/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [horizontal/sessions](../../horizontal/sessions/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [horizontal/surfaces](../../horizontal/surfaces/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [modules/acceptance](../../modules/acceptance/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [modules/artifacts](../../modules/artifacts/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [modules/attention-resumption](../../modules/attention-resumption/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [modules/characters](../../modules/characters/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [modules/context-ledger](../../modules/context-ledger/package.json) | `packages/contracts` |
| [modules/judgment-rules](../../modules/judgment-rules/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [modules/private-work-context](../../modules/private-work-context/package.json) | `packages/contracts`、`packages/storage` |
| [modules/projects](../../modules/projects/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [modules/shelf](../../modules/shelf/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [modules/sync-replication](../../modules/sync-replication/package.json) | `packages/contracts`、`packages/storage` |
| [packages/contracts](../../packages/contracts/package.json) | 无工作区运行依赖 |
| [packages/design-system](../../packages/design-system/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [packages/im-ui](../../packages/im-ui/package.json) | `packages/contracts`、`packages/design-system`、`packages/plugin-sdk` |
| [packages/kernel](../../packages/kernel/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [packages/plugin-runtime](../../packages/plugin-runtime/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [packages/plugin-sandbox](../../packages/plugin-sandbox/package.json) | `packages/contracts`、`packages/kernel`、`packages/plugin-sdk` |
| [packages/plugin-sdk](../../packages/plugin-sdk/package.json) | `packages/contracts` |
| [packages/storage](../../packages/storage/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [packages/test-kit](../../packages/test-kit/package.json) | `packages/contracts`、`packages/storage` |
| [packages/ui-host](../../packages/ui-host/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/coding](../../plugins/native/coding/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/cognia](../../plugins/native/cognia/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/dataset](../../plugins/native/dataset/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/diff](../../plugins/native/diff/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/feed](../../plugins/native/feed/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/form](../../plugins/native/form/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/git](../../plugins/native/git/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/goals](../../plugins/native/goals/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/images](../../plugins/native/images/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/inbox](../../plugins/native/inbox/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/issues](../../plugins/native/issues/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/jelly](../../plugins/native/jelly/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/lingguang](../../plugins/native/lingguang/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/pages](../../plugins/native/pages/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/ppt](../../plugins/native/ppt/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/risk](../../plugins/native/risk/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/schedule](../../plugins/native/schedule/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/todo](../../plugins/native/todo/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/work-brief](../../plugins/native/work-brief/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/native/workflows](../../plugins/native/workflows/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/official-integrations/catalog](../../plugins/official-integrations/catalog/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/official-integrations/github](../../plugins/official-integrations/github/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/official-integrations/gmail](../../plugins/official-integrations/gmail/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [plugins/official-integrations/rss](../../plugins/official-integrations/rss/package.json) | `packages/contracts`、`packages/plugin-sdk` |
| [server](../../server/package.json) | `packages/contracts`、`packages/plugin-sdk`、`packages/storage` |
| [tooling/plugin-cli](../../tooling/plugin-cli/package.json) | `packages/contracts`、`packages/plugin-runtime`、`packages/plugin-sdk` |

## 包声明与真实引用

在 `cb4297126c` 的登记工作区包 src 与 adapters 目录（含 test-kit）按 TypeScript AST 查静态包名导入、重导出、类型引用及带字面值包名的动态导入和 require，按工作区包名解析到上表。262 对不同包之间存在源码引用，全部已登记为直接依赖。其中 7 对在此范围只找到显式类型引用。统计保留作者没有显式标记为 type 的导入；实际是否进入产物需查看编译输出。

桌面包另声明 SDK 和 Design System 两条边。Tauri 的 [build.rs](../../apps/desktop/src-tauri/build.rs) 直接从 Design System 源码目录读取资源，是一条原生构建依赖。桌面目录下的 Web [启动器](../../apps/desktop/launchers/web/server.ts) 导入 SDK，但该启动器由[根产品](../../tsconfig.json)编译，使用根包的 SDK 依赖。桌面 npm 包自身到 SDK 的声明还缺少消费者证据，独立安装与发布打包需另验。

## 包内源码与原生程序

在仓库根目录运行 `node scripts/inspect-module-graph.mjs` 可查看当前互相依赖的文件组。附加 `--json` 输出所有文件、逐文件有向边和扫描范围外的相对引用。从 Git 索引取文件路径，从工作区读当前内容，按来源与目标对边去重。范围覆盖 apps、horizontal、modules、packages、plugins、server 的 src 和 adapters，按语法排除显式类型引用。只用于 ReturnType 等类型推导的普通导入仍会计入。包名导入查上表，运行时动作分发查调用链。动态 import 与 CommonJS require 尚未计入。

`0587346653` 有 4,429 个源模块、12,265 条静态相对引用、23 个含环的强连通分量。在 AC-06 之前的 `5dcc9ba8e1` 仍有 23 组。到 `ff7273bfaa` 为 4,431 个模块、12,272 条边、22 组。从扫描文件发出的 27 处未解析相对引用中，8 处指向 JSON，19 处指向构建生成的 native-markdown.js。桌面启动器、server/public、Cloudflare 部署入口等范围外文件发出的边另行核查。动作合同一组经独立 ESM 加载验证。其余各组是静态复核入口，需要结合实际调用判断改动价值。

在 `115ab0b022` 完整构建后，逐组读取对应 `dist/*.js` 的静态相对导入和重导出，重新计算组内互达。22 组中有 16 组的每个成员都发出独立 JS 文件，这 16 组的成员在产物中仍各自互达，包括 156 个文件的宿主组与两个文件的 Kernel 组。另 6 组位于浏览器打包入口，没有逐文件的 tsc 产物，对这几组沿实际页面构建或源码核对。这个比较只验证表内已有的组。

| 分量中的模块数 | 可从这里沿边核对 |
| ---: | --- |
| 156 | [apps/local-host/src/acceptance-actions.ts](../../apps/local-host/src/acceptance-actions.ts) |
| 15 | [plugins/native/coding/src/browser/main/click-round.ts](../../plugins/native/coding/src/browser/main/click-round.ts) |
| 8 | [horizontal/plugin-studio/src/agent-state.ts](../../horizontal/plugin-studio/src/agent-state.ts) |
| 7 | [apps/local-host/src/builtin-integrations.ts](../../apps/local-host/src/builtin-integrations.ts) |
| 6 | [plugins/native/workflows/src/browser/flow.ts](../../plugins/native/workflows/src/browser/flow.ts) |
| 5 | [apps/local-host/src/cli-home.ts](../../apps/local-host/src/cli-home.ts) |
| 5 | [plugins/native/coding/src/change-html.ts](../../plugins/native/coding/src/change-html.ts) |
| 5 | [plugins/native/coding/src/route-activation.ts](../../plugins/native/coding/src/route-activation.ts) |
| 5 | [plugins/native/git/src/browser/conflicts.ts](../../plugins/native/git/src/browser/conflicts.ts) |
| 5 | [plugins/native/pages/src/browser/blank.ts](../../plugins/native/pages/src/browser/blank.ts) |
| 4 | [apps/local-host/src/placement-surface-call.ts](../../apps/local-host/src/placement-surface-call.ts) |
| 4 | [plugins/native/schedule/src/manifest.ts](../../plugins/native/schedule/src/manifest.ts) |
| 3 | [apps/local-host/src/plugin-database-entries.ts](../../apps/local-host/src/plugin-database-entries.ts) |
| 3 | [horizontal/sessions/src/discovery-runner.ts](../../horizontal/sessions/src/discovery-runner.ts) |
| 3 | [packages/plugin-sdk/src/sync-document-recovery.ts](../../packages/plugin-sdk/src/sync-document-recovery.ts) |
| 3 | [plugins/native/images/src/copy.ts](../../plugins/native/images/src/copy.ts) |
| 2 | [apps/workbench/src/browser/project-home.ts](../../apps/workbench/src/browser/project-home.ts) |
| 2 | [modules/shelf/src/surface/browser/edit.ts](../../modules/shelf/src/surface/browser/edit.ts) |
| 2 | [modules/shelf/src/surface/index.ts](../../modules/shelf/src/surface/index.ts) |
| 2 | [packages/kernel/src/action-service.ts](../../packages/kernel/src/action-service.ts) |
| 2 | [packages/plugin-runtime/src/private-replication-journal.ts](../../packages/plugin-runtime/src/private-replication-journal.ts) |
| 2 | [packages/plugin-sdk/src/sandbox-actions.ts](../../packages/plugin-sdk/src/sandbox-actions.ts) |

### AC-13 后的图

在 `a33765c08a` 有 4,433 个模块、12,275 条静态相对边、16 个含环分量。相对上表，Schedule 清单、Coding 清单、CLI、Kernel、SDK 同步文档、Runtime 私有复制这六组已经消除。创作台从八个文件缩为四个同步校验文件。复量命令会列出最新的完整清单。

156 文件的本机宿主组仍是最大分量。逐个工作树对照各自的 Git 分叉点和本分支基线，该组有 69 个文件在其他分支上另有差异。三个文件的会话发现组没有同类差异，回边主要是读取本地工具根目录；工作台放置的四文件组与集成授权的七文件组还需分别核对显示读取、授权和提交顺序。工作树差异是协作线索，实施前还要看确切代码段及其负责人。

| 原生或跨进程路径 | 权威实现与边界 |
| --- | --- |
| 桌面应用 | [Tauri crate](../../apps/desktop/src-tauri/Cargo.toml) 的入口在 [Rust 适配器](../../apps/desktop/adapters/tauri/src/main.rs)，配置声明 WebView、托盘与 macOS 系统桥。 |
| 远端同步 | [Worker](../../apps/sync-worker/Cargo.toml) 经 Cargo 路径依赖复用[服务端同步库](../../server/Cargo.toml)。Worker 负责部署入口，服务库持有协议与存储处理。Node 的 IM 与接续路径见 [server README](../../server/README.md)。 |
| 本机能力 | 宿主分别构建[电脑控制助手](../../apps/local-host/native/computer/build.mjs)与[素材转换助手](../../apps/local-host/native/materials/build.mjs)。两者有各自的 Swift 源码、系统框架与产物。AC-15 后共用 [build-if-stale.mjs](../../apps/local-host/native/build-if-stale.mjs) 的源码时间判断；各自保留不同的平台与产物处理。 |

AC-14 移除外部会话协调器、发现执行与运行视图之间的三文件环。在同一口径下测得 4,433 个模块、12,271 条边、15 个含环分量。


### AC-19 后的图

在 `49217351ed` 的 4,432 个源码模块中复量到 12,263 条相对边、13 个含环分量。AC-18 消除了首页读取、放置及操作提议的四文件环；AC-19 消除了图片复制、复制器和文件准备的三文件环。原始基线为 23 个分量。下列为仍存在的分量和复核入口，完整逐文件边可用上方命令输出。

| 文件数 | 仍互相依赖的职责 |
| ---: | --- |
| 156、3 | 本机宿主装配与项目库声明/文件边界。分区装配另有在途的第 109 批。 |
| 15、6、5、5 | Coding 任务界面、工作流编辑、Git 草稿与冲突、Pages 文档编辑。这些浏览器模块共同管理选择、编辑、重绘与焦点。 |
| 7、5、4 | 宿主集成与账号授权、Coding 轮次接手与路由、创作台同步记录与域形状校验。 |
| 2、2、2、2 | 项目首页与位置框、置物架预览与编辑、置物架公开出口与宿主登记、SDK 沙箱动作与清单权限。 |


AC-20 移除置物架登记与公开出口的回边。AC-21 后实际扫描 4,432 个模块、12,271 条相对边、12 个含环分量。清单中的置物架编辑与预览仍是独立的一组。登记与反馈改为直接引用实际主人，使显式相对边有所增加。
