# 113-5 ② PR①：测试夹具迁移分批清单与样板（S 线，12-05）

## 要做的事

一共 173 个测试文件仍在宿主进程里跑插件：用 `pluginFixtures` 的 122 个，用 `registerHostCode` 的 58 个，或者写了 `execution: "host"`。
自带插件搬进 ExtensionHost 以后不再有进程内加载，所以这些夹具都要改成代码包，由同一个 ExtensionHost 加载。
宿主不留任何注入开关。

## 工具

工具在 `tests/fixtures/plugin-code-package.ts` 的 `writeFixturePackage(home, manifest, source)`。
它把一段入口源码打包进 `<home>/plugin-packages/<uuid>/`，产出 `index.mjs` 和 `manifest.json`。
- 入口源码里可以 import `tests/fixtures/` 下的夹具模块、contracts 和 SDK。
- 入口的默认导出可以是定义，也可以是每个实例调一次的工厂。

样板见 `tests/code-package.test.ts` 的「a test plugin's code bundles into a code package in the Home and runs in the ExtensionHost」。
写法：先 `writeFixturePackage(home, fixture.definition.manifest, 'import { attentionOwnerPlugin } from "./attention-owner-plugin.ts"; export default () => attentionOwnerPlugin("pkgowner").definition;')`，再交给宿主。

## 迁移规矩

1. 插件代码在 worker 里跑，测试拿不到它闭包里的变量。原来靠闭包变量断言的，改成：
   - 走插件的动作读，
   - 或读它的库，
   - 或读平台记录（处置表、观测、事件）。
   不放宽断言，不加等待。
2. 夹具工厂要带参数的，把参数写死在入口源码里，例如 `attentionOwnerPlugin("pkgowner")`。动作定义这类数据，测试仍可以在自己的进程里 import 来用。
3. 带 `S-` 编号的用例如果断言意思变了，先报 S 线，不自己改。

## 依赖：还不能开工

宿主那边对应的入口还没写：`pluginFixtures.project` 要从接收定义对象改成接收 `FixturePackage`（目录）。
这一步要改 `home-side.ts`、`project-host.ts`、`project-plugins.ts`，以及 plugin-runtime 的 `inProcess` 准入，和 #2627、#2656 改的是同一批文件。
等这两个 PR 合入、S 线把入口改好以后，Codex 才能按下面的分批开工。

## 分批（按领域，每批都落在 PR① 里）

### 第 1 批：安全不变量（前半）：38 个文件

- `tests/security-invariants-activation-jobs.test.ts`
- `tests/security-invariants-agent-run-session.test.ts`
- `tests/security-invariants-artifact-declarations.test.ts`
- `tests/security-invariants-assistant-memory-management.test.ts`
- `tests/security-invariants-assistant-pages-permissions.test.ts`
- `tests/security-invariants-attention-inbox.test.ts`
- `tests/security-invariants-checkers.test.ts`
- `tests/security-invariants-composer.test.ts`
- `tests/security-invariants-connection-card.test.ts`
- `tests/security-invariants-connection-changed.test.ts`
- `tests/security-invariants-connection-records.test.ts`
- `tests/security-invariants-consent-settings.test.ts`
- `tests/security-invariants-default-consent.test.ts`
- `tests/security-invariants-directory.test.ts`
- `tests/security-invariants-home-route-project.test.ts`
- `tests/security-invariants-home-storage-host.test.ts`
- `tests/security-invariants-host-events.test.ts`
- `tests/security-invariants-in-process-host.test.ts`
- `tests/security-invariants-in-process.test.ts`
- `tests/security-invariants-injection.test.ts`
- `tests/security-invariants-knowledge-lifecycle.test.ts`
- `tests/security-invariants-oauth-shared-refresh.test.ts`
- `tests/security-invariants-package-install-sheet.test.ts`
- `tests/security-invariants-plugin-action-delegation.test.ts`
- `tests/security-invariants-plugin-agents.test.ts`
- `tests/security-invariants-plugin-artifact-join.test.ts`
- `tests/security-invariants-plugin-availability.test.ts`
- `tests/security-invariants-plugin-background.test.ts`
- `tests/security-invariants-plugin-callback-context.test.ts`
- `tests/security-invariants-plugin-callers.test.ts`
- `tests/security-invariants-plugin-connections.test.ts`
- `tests/security-invariants-plugin-dependencies.test.ts`
- `tests/security-invariants-plugin-installations.test.ts`
- `tests/security-invariants-plugin-judgments.test.ts`
- `tests/security-invariants-plugin-local-page.test.ts`
- `tests/security-invariants-plugin-materials.test.ts`
- `tests/security-invariants-plugin-model-metadata.test.ts`
- `tests/security-invariants-plugin-notifications.test.ts`

### 第 2 批：安全不变量（后半）：39 个文件

- `tests/security-invariants-plugin-original-caller.test.ts`
- `tests/security-invariants-plugin-original-file.test.ts`
- `tests/security-invariants-plugin-owner-files-lifecycle.test.ts`
- `tests/security-invariants-plugin-owner-files-outside-action.test.ts`
- `tests/security-invariants-plugin-owner-files-registration.test.ts`
- `tests/security-invariants-plugin-owner-files.test.ts`
- `tests/security-invariants-plugin-page-files.test.ts`
- `tests/security-invariants-plugin-permissions.test.ts`
- `tests/security-invariants-plugin-project-database.test.ts`
- `tests/security-invariants-plugin-project-journal.test.ts`
- `tests/security-invariants-plugin-project-services.test.ts`
- `tests/security-invariants-plugin-projects.test.ts`
- `tests/security-invariants-plugin-record-slots.test.ts`
- `tests/security-invariants-plugin-route-attachments.test.ts`
- `tests/security-invariants-plugin-route-stream.test.ts`
- `tests/security-invariants-plugin-scene-client.test.ts`
- `tests/security-invariants-plugin-scene-writes.test.ts`
- `tests/security-invariants-plugin-scenes.test.ts`
- `tests/security-invariants-plugin-self-call.test.ts`
- `tests/security-invariants-plugin-source-connector.test.ts`
- `tests/security-invariants-plugin-source-pull.test.ts`
- `tests/security-invariants-plugin-terminal-launch.test.ts`
- `tests/security-invariants-project-review-http.test.ts`
- `tests/security-invariants-registration-not-trust.test.ts`
- `tests/security-invariants-route-grants.test.ts`
- `tests/security-invariants-runtime-host-sync.test.ts`
- `tests/security-invariants-runtime-sync.test.ts`
- `tests/security-invariants-state-machine-registry.test.ts`
- `tests/security-invariants-surface-composition.test.ts`
- `tests/security-invariants-surface-home-http.test.ts`
- `tests/security-invariants-surface-home-text.test.ts`
- `tests/security-invariants-surface-installation.test.ts`
- `tests/security-invariants-task-grants-area.test.ts`
- `tests/security-invariants-task-grants-page.test.ts`
- `tests/security-invariants-task-grants.test.ts`
- `tests/security-invariants-trusted-user-action.test.ts`
- `tests/security-invariants-web-sessions.test.ts`
- `tests/security-invariants-work-executor.test.ts`
- `tests/security-invariants-work-line-doors.test.ts`

### 第 3 批：插件安装、运行时与宿主：42 个文件

- `tests/bundled-plugin-grants.test.ts`
- `tests/fixtures/home-background-plugin.ts`
- `tests/fixtures/home-runtime.ts`
- `tests/fixtures/home-sandbox.ts`
- `tests/fixtures/partition-plugin-fixture-b.ts`
- `tests/fixtures/plugin-callers.ts`
- `tests/fixtures/plugin-installations.ts`
- `tests/fixtures/plugin-local-tools.ts`
- `tests/fixtures/plugin-model-runtime.ts`
- `tests/fixtures/plugin-projects.ts`
- `tests/fixtures/plugin-scheduler.ts`
- `tests/home-judgment-plugin-caller.test.ts`
- `tests/home-plugin-platform.test.ts`
- `tests/home-plugin-private-store.test.ts`
- `tests/installed-plugin-host.test.ts`
- `tests/partition-library-deletion.test.ts`
- `tests/partition-platform-services.test.ts`
- `tests/plugin-action-query-home-http.test.ts`
- `tests/plugin-action-query-http.test.ts`
- `tests/plugin-action-query-mcp.test.ts`
- `tests/plugin-action-query.test.ts`
- `tests/plugin-compatible-recovery-http.test.ts`
- `tests/plugin-default-bindings.test.ts`
- `tests/plugin-directory-notices.e2e.test.ts`
- `tests/plugin-fixed-input-sdk.test.ts`
- `tests/plugin-in-process-call-sites.test.ts`
- `tests/plugin-lifecycle-states.test.ts`
- `tests/plugin-local-tools-service.test.ts`
- `tests/plugin-methods-runtime.test.ts`
- `tests/plugin-model-service.test.ts`
- `tests/plugin-platform-home.test.ts`
- `tests/plugin-project-database.test.ts`
- `tests/plugin-query-consumers.test.ts`
- `tests/plugin-release-artifact.test.ts`
- `tests/plugin-route-operations.test.ts`
- `tests/plugin-sample-equal-standing.test.ts`
- `tests/plugin-ui-invalidate.test.ts`
- `tests/plugin-upgrades.test.ts`
- `tests/project-deletion-service.test.ts`
- `tests/project-plugin-database-refusal.test.ts`
- `tests/project-plugin-enablement-refresh.test.ts`
- `tests/project-settings-deletion.test.ts`

### 第 4 批：其余（动作、助理、页面、同步、各领域）：54 个文件

- `tests/action-cross-entry.test.ts`
- `tests/agent-review-surface.test.ts`
- `tests/artifact-browser.test.ts`
- `tests/assistant-executor.test.ts`
- `tests/coding-checkers-settings.test.ts`
- `tests/coding-companion-inputs.test.ts`
- `tests/coding-companion-stages.test.ts`
- `tests/coding-effect-control.test.ts`
- `tests/coding-plugin-activation.test.ts`
- `tests/companion-client-lifecycle.e2e.test.ts`
- `tests/companion-state-html.test.ts`
- `tests/composer.e2e.test.ts`
- `tests/connector-call-control.test.ts`
- `tests/connector-mcp.test.ts`
- `tests/feed-runtime-plugin.test.ts`
- `tests/fixtures/coding-product-host.ts`
- `tests/fixtures/coding-sdk-runtime.ts`
- `tests/fixtures/goal-browser.ts`
- `tests/fixtures/images-runtime.ts`
- `tests/fixtures/mainline-items-plugin.ts`
- `tests/fixtures/schedule-runtime.ts`
- `tests/fixtures/workbench-audit-browser.ts`
- `tests/form-actions.test.ts`
- `tests/goal-management-identity.test.ts`
- `tests/goal-progress-plugin-identity.test.ts`
- `tests/goals-configuration-actions.test.ts`
- `tests/goals-decision-actions.test.ts`
- `tests/goals-event-acknowledge.test.ts`
- `tests/goals-library-actions.test.ts`
- `tests/goals-tree-actions.test.ts`
- `tests/host-ui-text-job.test.ts`
- `tests/inbox-automatic-scenes.test.ts`
- `tests/knowledge-source-retention.test.ts`
- `tests/local-web-actions.test.ts`
- `tests/mainline-background-tasks.test.ts`
- `tests/mainline-workbench.test.ts`
- `tests/management-door-identity.test.ts`
- `tests/memory-scopes.test.ts`
- `tests/memory-session-binding.test.ts`
- `tests/memory-session-management.e2e.test.ts`
- `tests/owner-files-declaration.test.ts`
- `tests/runtime-plugin-http-discovery.test.ts`
- `tests/runtime-provider-identity.test.ts`
- `tests/scene-default-rule-same-scope.test.ts`
- `tests/scene-default-rules.test.ts`
- `tests/schedule-actions.test.ts`
- `tests/schedule-resident-runtime.test.ts`
- `tests/service-declarations.test.ts`
- `tests/settings-declaration-admission.test.ts`
- `tests/side-panel-platform.test.ts`
- `tests/stage-data-declarations.test.ts`
- `tests/todo-agent-declaration.test.ts`
- `tests/workspace-plugin-graph.test.ts`
- `tests/workspace-read-one-id.test.ts`
