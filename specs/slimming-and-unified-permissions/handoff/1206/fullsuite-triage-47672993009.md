# Full suite 47672993009 (6c2be694b8) triage
Logs: 29 of 30 shards + Sync Worker; shard 19 (job 146157424281) log unavailable (zip error). Earlier run lacked shard 6. Counts are by failing test file (final FAIL, after retry).
Totals: 156 failing files visible. vs earlier (124): 62 persisting, 62 gone, 94 NEW.
ROOT CAUSES
1. X-line version-field removal, schema vs code mismatch (~47 new files): `只有声明的插件不能写 "version"` (ActionError/LocalHostHttpError, 28 new files flagged), `no such column: v.producer_plugin_version` / `producer_plugin_version` (demo-plugin-sample etc., storage sqlite-connection prepare), `surfaces.compose_failed` 组合的候选没有通过校验 (6 new files), schema_structure_mismatch baseline (4 persisting).
2. Remaining ~49 new files fail with assertion diffs mostly in plugin install/upgrade/lifecycle tests ("the same installation, at this build", "the refused version left the plugin as it was", "the new version's preflight ran", "gone as the install is confirmed"): tests still assert version/upgrade/two-step --confirm install behaviour that was removed.
3. Sync Worker integration: PCSYNC-01/11/12/15/22 strict-equal assertion (persisting? not in earlier file list; new job failure).
See perfile/merged.tsv (file, flag, first error), new.txt, gone.txt, persist.tsv in this dir.
## NEW files (flag VERSION/COMPOSE/DOM/blank)
tests/artifact-subject-context.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/artifacts-module.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/assistant-methods.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/automation-adoption.test.ts	VERSION	  Error [LocalHostHttpError]: 只有声明的插件不能写 "version"
tests/automation-recommendations-studio.e2e.test.ts	VERSION	  Error [LocalHostHttpError]: 只有声明的插件不能写 "version"
tests/automation-recommendations.e2e.test.ts	VERSION	  Error [LocalHostHttpError]: 只有声明的插件不能写 "version"
tests/blueprint-content-package.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/capability-pack-contract.test.ts		  Error [ActionError]: 结果不符合能力合同：/entries/0/skill/pack additionalProperties, /entries/0 required, /entries/0 required, /entries/0 
tests/coding-auto-skills.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/cognia-runtime.test.ts	
tests/context-landing.e2e.test.ts		  AssertionError [ERR_ASSERTION]: after 「先完成」 in the first paragraph
tests/cross-device-launcher.test.ts		  AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:
tests/demo-plugin-sample.test.ts	VERSION	  Error: no such column: producer_plugin_version
tests/editor-control-names.e2e.test.ts		  AssertionError [ERR_ASSERTION]: Feed
tests/feed-out-rules.test.ts	VERSION	  Error: no such column: producer_plugin_version
tests/feed-store-declaration.test.ts		  AssertionError [ERR_ASSERTION]: complete independent Feed schema: columns, checks, keys and indexes
tests/goals-absent-project.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: Boolean(document.querySelector('[dat
tests/goals-configuration-actions.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/home-events.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelector('[data-home-sources]')
tests/home-offers.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":6,"text":"Uncaught (in promise) Error: DOM condition timeout: !!document.querySelector(\"[data-home-subject
tests/home-pages-security.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: Boolean(document.querySelector('[data
tests/home-plugin-private-store.test.ts		  TypeError: Cannot convert undefined or null to object
tests/kit-catalog.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/kit-export.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/observation-workflow-steps.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/overlay-placement.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: Boolean([...document.querySelectorAll('
tests/plugin-artifact-client.test.ts	VERSION	  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/plugin-artifact-operations.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/plugin-artifact-schemas.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/plugin-authoring.test.ts		  AssertionError [ERR_ASSERTION]: Missing expected exception.
tests/plugin-contract-ownership.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/plugin-declaration-rules.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/plugin-event-recovery.test.ts		  AssertionError [ERR_ASSERTION]: Missing expected exception.
tests/plugin-host-executor.test.ts		  Error [ActionError]: Plugin entrypoint 启动失败，已记录为 crashed
tests/plugin-lifecycle-states.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/plugin-market-upgrade.e2e.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/plugin-model-service.test.ts		  AssertionError [ERR_ASSERTION]: the new version's preflight ran
tests/plugin-permission-switch.e2e.test.ts		  AssertionError [ERR_ASSERTION]: the refused request cannot read a newer row and retry
tests/plugin-private-storage.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/plugin-project-database.test.ts		  AssertionError [ERR_ASSERTION]: the refused version left the plugin as it was
tests/plugin-release-artifact.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/plugin-runtime-scope.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/plugin-upgrades.test.ts		  AssertionError [ERR_ASSERTION]: opening a project does not replace its install record
tests/product-experience-polish.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelector('[data-h
tests/project-home-start.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !!document.querySelector(\"[data-work-
tests/prompt-registration.test.ts	VERSION	  Error [LocalHostHttpError]: 只有声明的插件不能写 "version"
tests/scene-default-rule-lifecycle.test.ts		  AssertionError [ERR_ASSERTION]: reinstalling and dropping the kept data takes the rule
tests/scene-default-rule-same-scope.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/schedule-one-off-tasks.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/security-invariants-automation-adoption.test.ts	VERSION	  Error [LocalHostHttpError]: 只有声明的插件不能写 "version"
tests/security-invariants-automation-recommender.test.ts	VERSION	  Error [LocalHostHttpError]: 只有声明的插件不能写 "version"
tests/security-invariants-bundled-packages.test.ts	VERSION	  AssertionError [ERR_ASSERTION]: the package is installed in a partition (batch 109-3)
tests/security-invariants-connector-oauth-callback.test.ts		  TypeError: Cannot read properties of undefined (reading 'replace')
tests/security-invariants-content-package.test.ts	VERSION	  AssertionError [ERR_ASSERTION]: a declared body is missing: names skills/meeting-notes/SKILL.md, got [{"reason":"只有声明的�
tests/security-invariants-feed-sync.test.ts		  Error [ActionError]: Signal 同步的身份、固定版本、摘要或历史关联无效
tests/security-invariants-in-process.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/security-invariants-kit-catalog.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/security-invariants-local-mcp.test.ts	VERSION	  Error [LocalHostHttpError]: 只有声明的插件不能写 "version"
tests/security-invariants-package-install-sheet.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/security-invariants-plugin-artifact-join.test.ts	VERSION	  Error: no such column: v.producer_plugin_version
tests/security-invariants-plugin-install.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/security-invariants-plugin-installations.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/security-invariants-plugin-judgments.test.ts		  AssertionError [ERR_ASSERTION]: the discarded installation's rows in this project are gone
tests/security-invariants-plugin-materials.test.ts		  TypeError: Cannot read properties of undefined (reading 'services')
tests/security-invariants-plugin-owner-files-lifecycle.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/security-invariants-plugin-source-connector.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/security-invariants-running-plugin-text.test.ts		  AssertionError [ERR_ASSERTION]: version
tests/security-invariants-sandbox-owner-files.test.ts		  AssertionError [ERR_ASSERTION]: gone as the install is confirmed, before anything starts
tests/security-invariants-skill-authoring.test.ts	VERSION	  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/security-invariants-skill-catalog.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/security-invariants-skill-delegation.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/security-invariants-skill-import.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/security-invariants-state-machine-registry.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/security-invariants-surface-home-consumers.test.ts	COMPOSE	  AssertionError [ERR_ASSERTION]: {"error":"组合的候选没有通过校验","code":"surfaces.compose_failed","call_id":"UU
tests/security-invariants-surface-home-http.test.ts	COMPOSE	  AssertionError [ERR_ASSERTION]: {"error":"组合的候选没有通过校验","code":"surfaces.compose_failed","call_id":"UUID"}
tests/security-invariants-surface-home-text.test.ts	COMPOSE	  AssertionError [ERR_ASSERTION]: {"error":"组合的候选没有通过校验","code":"surfaces.compose_failed","call_id":"UUID"}
tests/security-invariants-surface-slots.test.ts	COMPOSE	  AssertionError [ERR_ASSERTION]: {"error":"组合的候选没有通过校验","code":"surfaces.compose_failed","call_id":"UUID"}
tests/settings-declaration-admission.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/shipped-plugin-lifecycle-coding.test.ts		  AssertionError [ERR_ASSERTION]: coding: the same installation, at this build
tests/shipped-plugin-lifecycle-content.test.ts		  AssertionError [ERR_ASSERTION]: dataset: the same installation, at this build
tests/shipped-plugin-lifecycle-feed.test.ts		  AssertionError [ERR_ASSERTION]: feed: the same installation, at this build
tests/shipped-plugin-lifecycle-personal.test.ts		  AssertionError [ERR_ASSERTION]: issues: the same installation, at this build
tests/shipped-plugin-lifecycle.test.ts		  AssertionError [ERR_ASSERTION]: todo: the same installation, at this build
tests/skill-catalog-runtime.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/skill-connector-categories.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/skill-pack-declarations.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/skill-picks.e2e.test.ts	VERSION	  Error [ActionError]: 只有声明的插件不能写 "version"
tests/skill-settings.e2e.test.ts	VERSION	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM timeout: document.querySelector('[data-plugin-trust-previ
tests/surface-cross-positions.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":6,"text":"Uncaught (in promise) Error: DOM condition timeout: !!document.querySelector(\"[data-
tests/surface-home-composition.test.ts	COMPOSE	  Error [ActionError]: 组合的候选没有通过校验
tests/surface-home-workbench.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelector(\"[data-hom
tests/surface-placement-browser.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !!document.querySelector(\"[dat
tests/todo.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !!document.querySelector('[data-work-surface=home] [
tests/work-brief-plugin.test.ts	COMPOSE	  Error [ActionError]: 组合的候选没有通过校验
## PERSISTING
tests/action-read-history.test.ts	BASELINE	  Error [ActionError]: molis-work.db 的结构与当前完整基线不符，不会就地修补。请用与它相符的版本打开，或备份后移走这个库让它�
tests/assistant-connector-business.test.ts		  TypeError: Cannot read properties of undefined (reading 'requests')
tests/automation-recommendations-assistant.e2e.test.ts	VERSION	  Error [LocalHostHttpError]: 只有声明的插件不能写 "version"
tests/cli-protocol.test.ts		  Error [ActionError]: 此 Home 正由另一个宿主或离线操作使用；请先关闭原入口，原任务不会被撤回
tests/coding-git-handoff.e2e.test.ts		  Error: /原工作目录|未能交给 Git/.test(document.querySelector('[data-coding-status]').textContent) {"surface":"coding","root":{"workSurface":"coding","workSurfa
tests/coding-product-http.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/context-ledger.test.ts		  TypeError: feed.query.window is not a function
tests/context-onboarding-coding.e2e.test.ts		  AssertionError [ERR_ASSERTION]: The input did not match the regular expression /输出文件夹变了/. Input:
tests/dense-workspace.e2e.test.ts		  AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:
tests/feed-runtime-plugin.test.ts	VERSION	  AssertionError [ERR_ASSERTION]: the judgment of a changed rule is not recorded
tests/fill-message.test.ts		  AssertionError [ERR_ASSERTION]: workbench.settings-agent-diagnostics.thinking-budget-count
tests/git-edit-conflict-drafts.e2e.test.ts		  AssertionError [ERR_ASSERTION]: tab after 7 equals is still recognized as a conflict marker
tests/goal-closure-refusal.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: (() => {\n      const form = document.querySelector(\"[d
tests/goal-event-document-history.test.ts	BASELINE	  Error [ActionError]: molis-work.db 的结构与当前完整基线不符，不会就地修补。请用与它相符的版本打开，或备份后移走这个�
tests/goal-event-document.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: [document.querySelector('[data-event-form=closure] [data-
tests/goal-event-imported-requirements.test.ts	BASELINE	  Error [ActionError]: molis-work.db 的结构与当前完整基线不符，不会就地修补。请用与它相符的版本打开，或备份后移走这
tests/goal-event-review.e2e.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/goal-relation-http.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/goals-actions.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/goals-client-request.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/goals-proposal.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.activeElement === document.querySelector(\"[data-d
tests/goals-query-actions.test.ts	BASELINE	  Error [ActionError]: molis-work.db 的结构与当前完整基线不符，不会就地修补。请用与它相符的版本打开，或备份后移走这个库让它�
tests/goals-refresh.e2e.test.ts		  AssertionError [ERR_ASSERTION]: {"panes":[{"id":"t8lztp67d","tabs":[{"id":"tkid4816j","plugin":"goals","kind":"plugin","title":"Goals"},{"id":"tetd2upq0","plugin":"goal
tests/inbox-plugin.test.ts		  TypeError: Cannot read properties of undefined (reading 'map')
tests/install-sheet-board.e2e.test.ts		  AssertionError [ERR_ASSERTION]: zh light: every stage is on the board
tests/interaction-client.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM timeout: !!document.querySelector('[data-ix-question=\"ix-q-open\"] [data-ix-
tests/issue-clarification-page.e2e.test.ts		  Error: (() => { const d = document, $ = q => d.querySelector(q); return ([...d.querySelectorAll('[data-state=attention]')].some(row => row.textContent.includes('没
tests/knowledge-round-fact.test.ts		  AssertionError [ERR_ASSERTION]: nothing counted, nothing said: 
tests/mcp-goal-events-state.test.ts		  AssertionError [ERR_ASSERTION]: Missing expected rejection.
tests/memory-scopes.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/memory-session-ui-decisions.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM timeout: document.querySelector('[data-memory-list]')?.getAttribute(
tests/personal-plugins-review-fixes.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/plugin-frame-readiness.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !document.querySelector('[data-side-view-root] > [data
tests/plugin-route-operations.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
tests/plugin-studio-sandbox.test.ts		  TypeError: (intermediate value).scopeOf is not a function
tests/plugin-trust-view.test.ts	
tests/probe-plugin.test.ts		  AssertionError [ERR_ASSERTION]: each project's supervisor starts it from its registration, in the Host's own process
tests/project-arrival.e2e.test.ts		  AssertionError [ERR_ASSERTION]: with a way to try again
tests/project-database-baseline.test.ts		  AssertionError [ERR_ASSERTION]: listener_deliveries
tests/project-policy-save.test.ts		  Error [LocalHostHttpError]: 这次没能完成，请稍后再试。
tests/project-settings-standalone.e2e.test.ts	
tests/registry-host-imports.test.ts		  AssertionError [ERR_ASSERTION]: apps/local-host/src/web-catalog-board.ts: workbench import type must name its member
tests/runtime-sync-reference.test.ts		  Error [ActionError]: 同步配置格式不合法
tests/security-invariants-artifact-declarations.test.ts		  AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:
tests/security-invariants-doc.test.ts		  AssertionError [ERR_ASSERTION]: the repository as it is
tests/security-invariants-home-overview.test.ts		  TypeError: read2?.map(...).sort is not a function
tests/security-invariants-knowledge-lifecycle.test.ts		  AssertionError [ERR_ASSERTION]: Timed out: the locate request reaches the model
tests/security-invariants-partition-isolation.test.ts		  AssertionError [ERR_ASSERTION]: the 501 rows come back over more than one page
tests/security-invariants-plugin-action-delegation.test.ts		  TypeError: Cannot read properties of undefined (reading 'kind')
tests/security-invariants-plugin-callers.test.ts		  AssertionError [ERR_ASSERTION]: no job was started
tests/settings-viewport.e2e.test.ts	
tests/skill-authoring.e2e.test.ts		  AssertionError [ERR_ASSERTION]: The input did not match the regular expression /保存后才会出现在列表里/. Input:
tests/skill-editor-recovery.e2e.test.ts		  AssertionError [ERR_ASSERTION]: nothing is written before the person saves
tests/ui-text-no-chinese-punctuation-joins.test.ts		  AssertionError [ERR_ASSERTION]: use common.list.separator for a described list; a grown or new Chinese list separator is not allowed
tests/web-route-table.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/work-brief-page.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !!document.querySelector(\"[data-work-surface=\\\"home\\\"]
tests/workbench-entry-exports.test.ts		  AssertionError [ERR_ASSERTION]: take these out of the entry; the workbench's own modules still have them
tests/workbench-goals-collection-i18n.test.ts		  AssertionError [ERR_ASSERTION]: the actual empty-collection paragraph is English
tests/workflows-delegation.test.ts		  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
tests/workflows-step-directory.test.ts		  AssertionError [ERR_ASSERTION]: steps come from many plugins, grouped by provider
tests/write-checkers-settings.e2e.test.ts	DOM	  AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !document.querySelector('[data-write-checkers] [data-
tests/writer-integration-host.test.ts	
## GONE
tests/appearance-parts.test.ts
tests/appearance-projection.test.ts
tests/arrival-components.test.ts
tests/blueprint-assistant-preferences.e2e.test.ts
tests/board-appearance.e2e.test.ts
tests/board-assistant.e2e.test.ts
tests/board-capability-packs.e2e.test.ts
tests/board-coding-basics.e2e.test.ts
tests/board-conditions.e2e.test.ts
tests/board-design-language.e2e.test.ts
tests/board-keep-edits.e2e.test.ts
tests/board-locale-switch.e2e.test.ts
tests/board-navigation.e2e.test.ts
tests/board-overflow.e2e.test.ts
tests/board-skill-packs.e2e.test.ts
tests/board-specimens.e2e.test.ts
tests/capability-pack-board.test.ts
tests/code-incremental.e2e.test.ts
tests/coding-batch33-harness.test.ts
tests/coding-inputs.e2e.test.ts
tests/coding-workbench.e2e.test.ts
tests/composer-board.test.ts
tests/composer-render.test.ts
tests/connection-need-board.e2e.test.ts
tests/context-toolbar.e2e.test.ts
tests/context-toolbar.test.ts
tests/design-language.test.ts
tests/design-system-giants.test.ts
tests/field-fit.e2e.test.ts
tests/hover-actions.e2e.test.ts
tests/interaction-components.test.ts
tests/keep-edits-parts.test.ts
tests/keyboard-groups.e2e.test.ts
tests/mcp-goal-events.test.ts
tests/media-zoom-board.e2e.test.ts
tests/page-reads-quiet.e2e.test.ts
tests/pages-actions.test.ts
tests/plugin-global-settings.test.ts
tests/plugin-hue-declaration.test.ts
tests/plugin-semver.test.ts
tests/plugin-styles.test.ts
tests/presentation-forms.e2e.test.ts
tests/presentation-inventory.e2e.test.ts
tests/primitive-catalog-bar.test.ts
tests/primitives.test.ts
tests/schedule-conversation-tasks.test.ts
tests/security-invariants-plugin-pages.test.ts
tests/side-pane-workspace.e2e.test.ts
tests/status-ring.e2e.test.ts
tests/stream-text.e2e.test.ts
tests/subtask-conversation-board.e2e.test.ts
tests/subtask-conversation.e2e.test.ts
tests/subtask-questions.e2e.test.ts
tests/subtask-reviews.e2e.test.ts
tests/subtask-unavailable.e2e.test.ts
tests/todo-organize.test.ts
tests/touch-targets-dark.e2e.test.ts
tests/touch-targets.e2e.test.ts
tests/work-line-specimens.test.ts
tests/work-records-board.test.ts
tests/workbench-language.e2e.test.ts
tests/workbench-ui-platform.test.ts
