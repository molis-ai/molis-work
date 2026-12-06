# 第 113 批死代码与仪式清理执行报告

**两项行为改动已落到工作树。五个候选文件都查到了生产调用，实际删除 0 个。** `service start/stop/restart` 直接执行，快捷创建的撤销记录按卡片和会话回收。包边界、三语、公开 API 和静态语法检查通过。标准测试运行器在加载用例前遇到 `listen EPERM`，行为回归待统筹执行。

分支为 `z/113-z-dead-1205`，基线为 `6c88b6ca62`，23 个文件有未提交修改。以下路径相对于本工作树。标 `HEAD` 的行号指基线，其余指当前文件。

## 五个候选文件的核实结果

逐个查了模块路径和导出符号，再顺着调用读到已挂载的服务或 HTTP 路由。表中的证据均来自生产代码。

| 候选文件与定义 | 调用位置 | 承担的工作 |
| --- | --- | --- |
| `apps/local-host/src/memory/memory-runtime-policy.ts:167` | `apps/local-host/src/memory/memory-runtime.ts:41`，`apps/local-host/src/system-agent-service.ts:70` | 系统 Agent 构造记忆运行时时，装配记忆策略。 |
| `apps/local-host/src/connector-setup-retain.ts:8` | `apps/local-host/src/assistant/assistant-http.ts:171`，`apps/local-host/src/assistant/assistant-work-control.ts:190` | 用户停止助理工作并选择保留接入时，保存本轮的连接设置。 |
| `apps/local-host/src/personal-page-http.ts:7` | `apps/local-host/src/personal-http.ts:170`、`:254`、`:268`、`:338` | 账号切换与退出的准备路由、页面事件流和关闭清理。 |
| `apps/local-host/src/web-entry-actions.ts:75` | `apps/local-host/src/agent-review-http.ts:72`、`:368` | 已挂载的 Web 审批入口使用它提交用户的评审决定。 |
| `apps/local-host/src/observation-shell-entry.ts:22` | `apps/local-host/src/web-catalog-routes.ts:116`，`apps/local-host/src/web-project-platform-routes.ts:302`，`apps/local-host/src/observation-host.ts:210` | Home 与项目均挂载工作记录入口，工作记录宿主使用同一入口识别调用方。 |

这五项对应的文件、测试文件、错误码、三语词条及文档段落均无删除。`terminal/client-guard.ts` 未修改。

## BLIND-15 · 命令行服务操作

- `apps/local-host/src/cli-install-service.ts:15`、`:16`、`:96` 替换了原来五个操作共用的用法行和确认条件（`HEAD:15`、`:95`）。本人输入 `start`、`stop`、`restart` 就交原服务管理器执行。冲突或不支持仍输出诊断并返回 1。按总规格第 533 行，`install`、`remove` 默认预览，加 `--confirm` 才执行。
- 安装结果给出的重启命令去掉了 `--confirm`，安装命令仍带该参数，见 `apps/local-host/src/installer/home.ts:154`、`:155`。桌面停启与升级重启调用同步更新，见 `apps/desktop/adapters/tauri/src/rollback.rs:133`、`:139` 和 `apps/desktop/adapters/tauri/src/web_service.rs:547`。安装指南示例和说明同步更新，见 `docs/installation.md:70`、`:117`，`docs/installation.en.md:68`、`:115`。
- `workbench.cli.service-help` 中、英、日三语重写，位置分别是 `apps/workbench/resources/locales/zh.json:9312`、`en.json:10105`、`ja.json:9142`。`workbench.cli.install-restart` 修正了中英文措辞（同目录 `zh.json:9322`、`en.json:10115`）。`workbench.cli.confirm-with-cmd` 仍由安装和移除预览使用，调用在 `apps/local-host/src/cli-install-service.ts:55`，三语键保留在 `zh.json:9327`、`en.json:10120`、`ja.json:9157`。整键与错误码删除数均为 0。
- `tests/service.test.ts:778` 新增从 `runLocalCli` 进入的回归，用临时目录和模拟的 launchd 核对实际启停、重启先停再起、未安装启动的冲突，以及安装和移除的预览与执行。原有安装预览用例只收窄了标题（`:752`）。`tests/install.test.ts:443` 新增安装器输出参数断言。桌面测试期望的重启参数移除 `--confirm`，安装参数保留，见 `apps/desktop/adapters/tauri/src/web_service.rs:1242`（`HEAD:1243`）。

## SUP-05 · 撤销记录回收

- 删除 `apps/local-host/src/contextual/contextual-create.ts` 的 `UNDOS_PER_PLACE = 20`（`HEAD:36`）和按顺序挤掉最早令牌的分支（`HEAD:73`、`:74`）。原有逻辑会在撤销时消费令牌，也会在下一次创建时清掉已换安装身份的提供者。对已丢弃卡片、提供者仍有效的情况，原先只有条数或宿主退出能够回收。
- 现在点击撤销会消费令牌一次。卡片关闭、点“打开”、自然消失，或页面真正离开时，工作台通知宿主释放该卡片的令牌，已建对象保留。若页面清理请求未送达，现有页面会话结束信号会清理剩余令牌。本机控制客户端没有页面会话时，令牌随该 Web 服务关闭回收。位置见 `apps/workbench/src/scripts/client/placement.ts:120`、`:133`、`:149`，`apps/workbench/src/scripts/client/context-bus.ts:151`、`:159`，`apps/local-host/src/contextual/contextual-create.ts:69`、`:81`，`apps/local-host/src/web-project-context.ts:189`，`apps/local-host/src/web-sessions.ts:72`、`:265` 和 `apps/local-host/src/web-server.ts:176`。
- 工作台也去掉了 `made.size > 20` 淘汰请求 ID 的分支（`apps/workbench/src/scripts/client/context-bus.ts` 的 `HEAD:146`）。同一页面重复选择同一内容会复用请求 ID。清理和真正撤销共用受保护的路由，`DELETE` 仅释放属于当前人、当前项目的令牌，`POST` 调用原提供者执行撤销。见 `apps/local-host/src/contextual/contextual-http.ts:201`、`:231` 和 `docs/system/security-invariants/S-40.md:5`。
- `tests/contextual-create.test.ts:160` 新增 22 个同时有效的创建，同一会话实际调用撤销第 1、2、21、22 项并核对剩余对象（`:185`）。同时覆盖他人清理被拒、本人关闭卡片后对象保留、一个会话结束不影响另一个会话（`:200`、`:205`）。`tests/contextual-todo.e2e.test.ts:124` 扩展现有“打开”路径，核对宿主返回同一张卡片的清理结果且待办仍存在。
- `tests/security-invariants-contextual-undo.test.ts` 删除非 `S-` 用例里“创建第 21 条后第 1 条必须过期”的旧断言（`HEAD:87`）；第 2 条可撤销的断言（`HEAD:88`）并入上述 22 条回归。提供者换装失效与另一人令牌仍可用的断言保留在当前 `:90`、`:91`。四条 `S-40` 用例均原样保留。

## 验证记录

| 检查 | 结果 |
| --- | --- |
| `node --version` | `v24.15.0`。 |
| `pnpm boundary:check` | 通过，71 个包，0 个边界错误。 |
| `node scripts/gates/translations.mjs --missing` | 通过，三种语言，0 个问题。 |
| `node scripts/gates/api-snapshot.mjs` | 通过，128 份快照、5948 项声明，快照无需更新。 |
| `rustfmt --check --edition 2021 apps/desktop/adapters/tauri/src/rollback.rs apps/desktop/adapters/tauri/src/web_service.rs` | 通过。 |
| TypeScript 编译器语法解析、`git diff --check` | 15 个改动的 `.ts` 文件语法通过，差异格式通过。 |
| `pnpm --filter @molis-ai/molis-work-app-local-host exec tsc -p tsconfig.json --noEmit` | 退出非零。相同依赖和选项下，用 `HEAD` 源码与当前源码逐条对照，均为 1369 条，新增 0、消失 0。 |
| `pnpm --filter @molis-ai/molis-work-app-workbench exec tsc -p tsconfig.json --noEmit` | 退出非零。同法对照，均为 68 条，新增 0、消失 0。 |

两包的类型诊断包括当前工作树缺少 `service-permissions` 的可解析产物，以及现有 CLI、设计系统声明缺少导出。前端工厂脚本的完整加载也缺少预生成资源 `plugins/native/coding/src/native-markdown.js` 和 `packages/design-system/dist/scroll-follow-client.js`。上述静态结果未覆盖浏览器实操。

以下是沙箱拦下的测试命令原文。临时 TypeScript 配置供这次未构建的工作树使用。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
TSX_TSCONFIG_PATH='/Users/yijun/code/molis-work/.claude/worktrees/113-z-dead-1205/.impeccable/qa/review/113-z-check-C4X67x/tsconfig.json' node scripts/run-tests.mjs --test-name-pattern='^(BLIND-15|SUP-05)' tests/service.test.ts tests/contextual-create.test.ts
```

运行器在 `scripts/ci-linux-probe/run.mjs:26` 探测回环端口，报 `listen EPERM: operation not permitted 127.0.0.1`。当时尚未加载用例。两个新用例及 `S-40` 均未取得运行结果。按约定遇到端口拒绝后跳过，本地没有执行完整构建、Rust 原生编译或全量回归。

## 交给统筹

`node scripts/affected-tests.mjs --base origin/main --json` 给出 228 个候选文件。以下为其中与本次改动直接相关的定向集合。统筹在有端口权限的环境构建后可直接运行，回归依照批次分工交 CI。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
pnpm build
node scripts/run-tests.mjs tests/service.test.ts tests/install.test.ts tests/web-service-settings-client.test.ts
node scripts/run-tests.mjs tests/contextual-create.test.ts tests/security-invariants-contextual-undo.test.ts tests/contextual-draft.test.ts tests/contextual-interaction.test.ts tests/observation-coverage-plan.test.ts
node scripts/run-tests.mjs tests/contextual-todo.e2e.test.ts tests/contextual-pages-goals.e2e.test.ts tests/placement-card-clearance.e2e.test.ts
node scripts/gates/native-checks.mjs rust
```

请统筹将总规格 §6.1 的这五个文件标成“已核实有生产调用”（`specs/slimming-and-unified-permissions/spec.md:1315`）。本刀的产品范围已由 BLIND-15 和 SUP-05 确定，没有需要追加裁决的行为变化。
