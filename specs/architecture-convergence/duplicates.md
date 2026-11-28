# 重复实现扫描基线

`0587346653` 的 Git 已跟踪代码。以 TypeScript AST 提取 apps、modules、packages、horizontal、plugins、server、scripts 下 TS/MJS 顶层具名函数，略过生成物与测试，按函数体去行注释、折叠空白后的文本分组，取长度至少 95 字符、出现至少两次的组。此方法用于找到候选，未覆盖方法、箭头函数、原生代码及写法不同的等价逻辑。组内命中仍须逐个核对输入、错误、单位和调用方。

| 组 | 命中位置 |
| --- | --- |
| 1 | [localizeManifestActions](../../plugins/native/feed/src/manifest-action-text.ts)、[localizeManifestActions](../../plugins/native/goals/src/manifest-action-text.ts)、[localizeManifestActions](../../plugins/native/inbox/src/manifest-action-text.ts)、[localizeManifestActions](../../plugins/native/issues/src/manifest-action-text.ts)、[localizeManifestActions](../../plugins/native/risk/src/manifest-action-text.ts)、[localizeManifestActions](../../plugins/native/schedule/src/manifest-action-text.ts)、[localizeManifestActions](../../plugins/native/todo/src/manifest-action-text.ts)、[localizeManifestActions](../../plugins/native/work-brief/src/manifest-action-text.ts)、[localizeManifestActions](../../plugins/native/workflows/src/manifest-action-text.ts) |
| 2 | [localizeAction](../../plugins/native/cognia/src/action-text.ts)、[localizeAction](../../plugins/native/dataset/src/action-text.ts)、[localizeAction](../../plugins/native/form/src/action-text.ts)、[localizeAction](../../plugins/native/images/src/action-text.ts)、[localizeAction](../../plugins/native/jelly/src/action-text.ts)、[localizeAction](../../plugins/native/lingguang/src/action-text.ts)、[localizeAction](../../plugins/native/pages/src/action-text.ts)、[localizeAction](../../plugins/native/ppt/src/action-text.ts) |
| 3 | [localizePermission](../../plugins/native/cognia/src/action-text.ts)、[localizePermission](../../plugins/native/dataset/src/action-text.ts)、[localizePermission](../../plugins/native/form/src/action-text.ts)、[localizePermission](../../plugins/native/images/src/action-text.ts)、[localizePermission](../../plugins/native/jelly/src/action-text.ts)、[localizePermission](../../plugins/native/lingguang/src/action-text.ts)、[localizePermission](../../plugins/native/pages/src/action-text.ts)、[localizePermission](../../plugins/native/ppt/src/action-text.ts) |
| 4 | [ownCogniaStores](../../plugins/native/cognia/src/store.ts)、[ownDatasetStores](../../plugins/native/dataset/src/store.ts)、[ownFormStores](../../plugins/native/form/src/store.ts)、[ownLingguangStores](../../plugins/native/lingguang/src/store.ts)、[ownPagesStores](../../plugins/native/pages/src/store.ts)、[ownPptStores](../../plugins/native/ppt/src/store.ts)、[ownTodoStores](../../plugins/native/todo/src/store.ts)、[ownWorkflowsStores](../../plugins/native/workflows/src/store.ts) |
| 5 | [record](../../apps/local-host/src/connector-cli.ts)、[objectOrEmpty](../../apps/local-host/src/installer/runtime-config-text.ts)、[object](../../apps/local-host/src/material-source-providers.ts)、[asRecord](../../plugins/native/goals/src/module/event-system-payload.ts) |
| 6 | [latestMtime](../../apps/local-host/native/computer/build.mjs)、[latestMtime](../../apps/local-host/native/materials/build.mjs) |
| 7 | [readTextIfPresent](../../apps/local-host/src/installer/home-files.ts)、[readTextOrNull](../../apps/local-host/src/installer/runtime-installation-files.ts)、[readText](../../apps/local-host/src/installer/web-service-platform.ts) |
| 8 | [formatTime](../../plugins/native/pages/src/browser/list.ts)、[whenOf](../../plugins/native/ppt/src/browser/dom.ts) |
| 9 | [workingTreeSnapshot](../../scripts/gates/package-inventory.mjs)、[workingTreeSnapshot](../../scripts/gates/translations.mjs) |
| 10 | [pathState](../../apps/local-host/src/installer/home-files.ts)、[entryState](../../apps/local-host/src/installer/runtime-installation-files.ts)、[lstatOrNull](../../apps/local-host/src/installer/web-service-operations.ts) |
| 11 | [readCopyLabel](../../packages/design-system/src/browser/copy-feedback.ts)、[readLocaleText](../../packages/design-system/src/browser/feedback.ts) |
| 12 | [object](../../packages/storage/src/aggregate-replica.ts)、[object](../../packages/storage/src/project-replica-content.ts)、[object](../../plugins/native/feed/src/store/sources-replication.ts) |
| 13 | [isPlainRecord](../../modules/attention-resumption/src/entry-shape.ts)、[isPlainObject](../../plugins/native/feed/src/runtime-connector.ts) |
| 14 | [syncError](../../modules/sync-replication/src/sync-errors.ts)、[syncError](../../packages/plugin-sdk/src/sync-errors.ts)、[syncError](../../packages/storage/src/project-replica-sync-errors.ts) |
| 15 | [make](../../plugins/native/form/src/browser/dom.ts)、[make](../../plugins/native/todo/src/browser/dom.ts) |
| 16 | [baseLanguageOf](../../apps/local-host/src/ui-error-words.ts)、[mcpLanguage](../../apps/mcp/src/action-tools.ts) |
| 17 | [pathState](../../apps/local-host/src/installer/runtime-installation-files.ts)、[statOrNull](../../apps/local-host/src/project-file-paths.ts) |
| 18 | [isWithinDirectory](../../apps/local-host/src/project-file-reference.ts)、[isWithin](../../scripts/check-package-boundaries.mjs) |
| 19 | [openForHolds](../../horizontal/observation/src/holds.ts)、[openForManagement](../../horizontal/observation/src/management-actions.ts) |
| 20 | [hasControlCharacter](../../packages/contracts/src/modules/workspace-artifacts.ts)、[hasControlCharacter](../../plugins/native/coding/src/events.ts) |
| 21 | [setLiveObservation](../../apps/local-host/src/observation-live.ts)、[setLiveSessions](../../apps/local-host/src/sessions-live.ts) |
| 22 | [asRecord](../../plugins/native/feed/src/sync-binding.ts)、[plainRecord](../../plugins/official-integrations/rss/src/http-state.ts) |
| 23 | [object](../../modules/characters/src/replication.ts)、[object](../../plugins/native/issues/src/replication.ts) |
| 24 | [registerBrowserSurfaces](../../apps/local-host/src/browser/browser-surfaces.ts)、[registerComputerSurfaces](../../apps/local-host/src/computer/computer-surfaces.ts) |
| 25 | [withinDueReminderWindow](../../packages/contracts/src/platform/due-reminders.ts)、[withinWorkEventWindow](../../packages/contracts/src/platform/work-events.ts) |
| 26 | [figure](../../apps/workbench/src/service-connection-specimens.ts)、[figure](../../apps/workbench/src/session-source-specimens.ts) |
| 27 | [object](../../plugins/native/goals/src/module/planning/goal-graph.ts)、[asRecord](../../plugins/official-integrations/catalog/src/http.ts) |
| 28 | [ownTask](../../plugins/native/coding/src/browser/main/helpers.ts)、[requestText](../../plugins/native/coding/src/continuation.ts) |
| 29 | [parse](../../plugins/native/issues/src/replication.ts)、[parse](../../plugins/native/todo/src/replication.ts) |
| 30 | [isEnded](../../horizontal/agent-host/src/adapters/prologue-restored-session.ts)、[isEnded](../../horizontal/agent-host/src/adapters/prologue-run-store.ts) |
| 31 | [object](../../plugins/native/feed/src/replication.ts)、[record](../../plugins/native/schedule/src/replication.ts) |
