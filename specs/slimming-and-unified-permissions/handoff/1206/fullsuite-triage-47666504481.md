# Full suite 47666504481 triage

ROOT CAUSE A (infra): full-suite.yml "Pack build outputs" tars only dirs named `dist`; `dist-board/` (design-system, app-workbench; added by ce6798bb67 BLIND-27) is not packed, so shards hit ERR_MODULE_NOT_FOUND .../dist-board/index.js. Also dev-mode board pages fail to load -> e2e "DOM condition timeout". Same workflow line on batch/113-final and main (not fixed).
Shard 6 (job 146136858161) log unavailable (zip error); 123 distinct files from 29 shards, so shard 6 failures are missing.

## Lane X (21)
- tests/personal-plugins-review-fixes.test.ts [other]
    ✖ Home 存储登记列出全部个人库、讨论库 server/ 和 Home 里的其余数据 (8.460068ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
- tests/plugin-frame-readiness.e2e.test.ts [dom-timeout]
    ✖ RAC-1489: a failed side view load releases the guard and leaves a failure notice, not a dead surface (41537.820585ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !document.querySelector('[data-side-view-root] > [d
- tests/plugin-global-settings.test.ts [other]
    ✖ T-362 RAC-2743 RAC-2744 a plain Shelf Manifest reaches the catalog, settings rows and address filter (9222.051629ms)
    first error: ReferenceError: navigator is not defined
- tests/plugin-hue-declaration.test.ts [dist-board]
    ✖ tests/plugin-hue-declaration.test.ts (2121.103895ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/plugin-route-operations.test.ts [other]
    ✖ an upgrade that does not happen answers 409 with the supervisor's reason and code, and changes nothing (route operations) (3147.313148ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- tests/plugin-semver.test.ts [other]
    ✖ W1-18-SEMVER-01 Runtime upgrades a hyphenated prerelease and refuses an unchanged or older version (10.043833ms)
    first error: AssertionError [ERR_ASSERTION]: Missing expected rejection.
- tests/plugin-studio-sandbox.test.ts [other]
    ✖ SLIM-17 a draft's build runs in the sandbox with its own empty library; its code is never an installed package; reset empties it (283.9846
    ✖ SLIM-17 a draft's build runs in the sandbox with its own empty library; its code is never an installed package; reset empties it (283.9846
    first error: TypeError: (intermediate value).scopeOf is not a function
- tests/plugin-styles.test.ts [dist-board]
    ✖ tests/plugin-styles.test.ts (6359.98403ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/plugin-trust-view.test.ts [dist-board]
    ✖ tests/plugin-trust-view.test.ts (4684.50058ms)
    first error: SyntaxError: The requested module '@molis-ai/molis-work-app-workbench' does not provide an export named 'renderMolisWorkPrimitiveCatalog'
- tests/probe-plugin.test.ts [other]
    ✖ RAC-579 W4-01 the probe becomes a built-in by its own package and walks the lifecycle in a one-off Home (46649.903807ms)
    first error: AssertionError [ERR_ASSERTION]: /opt/hostedtoolcache/node/24.15.0/x64/bin/node /tmp/probe-plugin-QEaV5C/repo/node_modules/typescript/bin/tsc -p apps/local-host/
- tests/project-database-baseline.test.ts [other]
    ✖ PLIB-09: the project is one root row; the platform's tables point at it and no plugin table does, Goals' board included (3.62982ms)
    first error: {"at":"2026-12-06T15:30:41.719Z","level":"warn","area":"host","event":"resource_close_failed","error":{"name":"AggregateError"},"fields":{"resource":"home-plugi
- tests/registry-host-imports.test.ts [other]
    ✖ RAC-564 the Host takes no catalog or platform fact from the workbench: only shell rendering and the artifact types' five (A3 删) (1228.1362
    ✖ RAC-564 the Host takes no catalog or platform fact from the workbench: only shell rendering and the artifact types' five (A3 删) (1228.1362
    first error: AssertionError [ERR_ASSERTION]: apps/local-host/src/web-catalog-board.ts: workbench import type must name its member
- tests/runtime-sync-reference.test.ts [other]
    ✖ BCDR-01 rows synced into an installation that lists into search reach the next search on the receiving Home (3769.110241ms)
    first error: Error [ActionError]: 同步配置格式不合法
- tests/security-invariants-artifact-declarations.test.ts [other]
    ✖ RAC-417 S-82 two Homes in one process do not share names (963.999839ms)
    first error: AssertionError [ERR_ASSERTION]: Got unwanted exception: the owner's own version change is not another owner
- tests/security-invariants-partition-isolation.test.ts [other]
    ✖ UPP-34 the overview table: the SDK checks row format and retains every valid row, the Manifest names only kinds, and the platform pages th
    ✖ UPP-34 the overview table: the SDK checks row format and retains every valid row, the Manifest names only kinds, and the platform pages th
    first error: {"at":"2026-12-06T15:41:00.359Z","level":"warn","area":"plugins","event":"partition_due_wake_failed","error":{"name":"Error"},"fields":{"plugin_id":"180d8725-84
- tests/security-invariants-plugin-action-delegation.test.ts [other]
    ✖ 113 P3 C-08 C-09 S-15 S-43 Inbox's page drafting a document reads the Feed original on Inbox's own connections:use: with the person's agre
    ✖ 113 P3 C-08 C-09 S-15 S-43 Inbox's page drafting a document reads the Feed original on Inbox's own connections:use: with the person's agre
    first error: {"at":"2026-12-06T15:28:26.656Z","level":"error","area":"web","event":"request_failed","call_id":"1f605575-369b-450d-97d7-132c663160a6","error":{"name":"ActionE
- tests/security-invariants-plugin-callers.test.ts [other]
    ✖ 113 P 0a P3 PW-6 a billed action is offered to a same-space plugin at the action layer, and the platform service in its handler asks nothi
    ✖ 113 P 0a P3 PW-6 a billed action is offered to a same-space plugin at the action layer, and the platform service in its handler asks nothi
    first error: AssertionError [ERR_ASSERTION]: no job was started
- tests/security-invariants-plugin-pages.test.ts [other]
    ✖ RAC-2412 S-47 a settings address keeps only the parameters and fragment its page reads (93.423464ms)
    ✖ RAC-2743 S-47 a plugin settings page keeps what its Manifest declares, and RAC-2744 a page without declarations keeps the defaults (1.3437
    ✖ RAC-2743 RAC-2744 S-47 the same factory follows replaced, added, removed and reappearing settings rows (1.285965ms)
    first error: {"at":"2026-12-06T15:29:38.315Z","level":"error","area":"web","event":"request_failed","call_id":"b2cc46ba-4bf0-4b1c-b4f3-495926a552da","error":{"name":"ActionE
- tests/skill-authoring.e2e.test.ts [other] TOUCHED-SINCE(2)
    ✖ SKP-11 PWA-14 PWA-103 SKL-41-2-AU-10 B42-F02 B42-F06 B42-F07 Skill authorship on the 「能力包」 page (5317.063976ms)
    first error: AssertionError [ERR_ASSERTION]: The input did not match the regular expression /保存后才会出现在列表里/. Input:
- tests/skill-editor-recovery.e2e.test.ts [other]
    ✖ QEA-110 a cached Skill editor keeps typed input across settings categories and saves it once (5458.957826ms)
    ✖ QEA-101 a failed Skill save keeps the typed input and its retry saves once (3455.416706ms)
    ✖ QEA-101 leaving the editor leaves what was typed and writes nothing (3394.194771ms)
    first error: AssertionError [ERR_ASSERTION]: nothing is written before the person saves
- tests/writer-integration-host.test.ts [other]
    ✖ Git integrates an owned completed child after parent completed, preserving rejection, stale proposal and restart evidence (60148.096979ms)
    ✖ Git integrates an owned completed child after parent failed, preserving rejection, stale proposal and restart evidence (60072.589734ms)
    first error: {"at":"2026-12-06T15:31:56.660Z","level":"warn","area":"plugins","event":"partition_plugin_start_failed","error":{"name":"ActionError","code":"actions.plugin_un
## Lane P (7)
- tests/assistant-connector-business.test.ts [other]
    ✖ ASC-25 ASC-34: setup context is scoped to the actor, session and project and respects the current read grant (3659.549597ms)
    first error: TypeError: Cannot read properties of undefined (reading 'requests')
- tests/mcp-goal-events-state.test.ts [other]
    ✖ Runtime agree with an unknown field and close with an omitted version are refused with no write (4673.170021ms)
    first error: {"at":"2026-12-06T15:31:51.411Z","level":"warn","area":"search","event":"index_update_failed","error":{"name":"ActionError","code":"actions.forbidden"},"fields"
- tests/mcp-goal-events.test.ts [other]
    ✖ no-config note and combined report progress persist; implicit focus, illegal progress and missing resume reason do not write; completed re
    ✖ no-config note and combined report progress persist; implicit focus, illegal progress and missing resume reason do not write; completed re
    first error: AssertionError [ERR_ASSERTION]: Missing expected rejection.
- tests/project-policy-save.test.ts [other]
    ✖ APR-19 rule saves atomically preserve history, resist stale retries and require the protected local entry (2813.976238ms)
    first error: {"at":"2026-12-06T15:30:44.844Z","level":"error","area":"web","event":"request_failed","call_id":"d61c0ca8-5ee3-4103-8a9e-29bdf39fa774","error":{"name":"Error",
- tests/security-invariants-doc.test.ts [other]
    ✖ S-20 the table is checked: each way it can stop being true is caught (1076.76295ms)
    ✖ NSEC-02 rejects a missing CI title beside a named test (127.288221ms)
    ✖ NSEC-02 rejects a missing local title beside a named test (126.065871ms)
    first error: AssertionError [ERR_ASSERTION]: the repository as it is
- tests/security-invariants-knowledge-lifecycle.test.ts [other]
    ✖ RAC-2446: what the Host measures for knowledge.locate is exactly the data string it sends to the model (33852.246172ms)
    first error: AssertionError [ERR_ASSERTION]: Timed out: the locate request reaches the model
- tests/workflows-step-directory.test.ts [other]
    ✖ the workflow editor offers every native plugin's workflow commands, derived from their manifests rather than a Host list (3444.748203ms)
    first error: AssertionError [ERR_ASSERTION]: steps come from many plugins, grouped by provider
## Lane B2 (85)
- tests/appearance-parts.test.ts [dist-board]
    ✖ tests/appearance-parts.test.ts (793.852382ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/appearance-projection.test.ts [dist-board]
    ✖ tests/appearance-projection.test.ts (3560.755801ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/arrival-components.test.ts [dist-board]
    ✖ tests/arrival-components.test.ts (3333.103777ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/blueprint-assistant-preferences.e2e.test.ts [dom-timeout]
    ✖ ONB-22/23/28, PWA-36, PF-A15, VUX-54/55/56, ONB-48: settings, whole-prompt editing, and Scheme A on-demand help work end-to-end (22912.707
    ✖ ONB-22/23/28, PWA-36, PF-A15, VUX-54/55/56, ONB-48: settings, whole-prompt editing, and Scheme A on-demand help work end-to-end (22912.707
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !!document.querySelector('#on-demand-help [data-mw-
- tests/board-appearance.e2e.test.ts [dom-timeout]
    ✖ FSS-66, FSS-67: the look card and the specimen card are named, whole and drawn from their own tokens, in both languages and themes, at fou
    ✖ FSS-66: picking a card presses it and lets go of the others, and the keyboard reaches the pick button, then the more button, and Escape gi
    ✖ FSS-68: the live look changes at once, fades the old ground on the move tokens and respects the motion guards (27492.201139ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && !!document.qu
- tests/board-assistant.e2e.test.ts [other]
    ✖ VUX-39 QEA-183 the board's Assistant section drives the shipped island through several works, six groups, steps, draft and scope, partial 
    ✖ VUX-39 the board's Assistant frame loads without taking the board's focus or scroll (24929.669198ms)
    ✖ VUX-39 QEA-173 the board's Assistant shows delegated sub-tasks, the bell's notices, an answered question and an interrupted round's recove
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught","lineNumber":0,"columnNumber":36,"scriptId":"6","exception":{"type":"object","subtype":"error
- tests/board-capability-packs.e2e.test.ts [dom-timeout]
    ✖ 09 AI kits: the board's eight new parts, named, in both languages, inside the window at three widths (27687.006533ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && !!document.qu
- tests/board-coding-basics.e2e.test.ts [dom-timeout]
    ✖ B35 board: command chip, composer pictures and check line are named, in both languages and themes, inside the window (28089.37932ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && !!document.qu
- tests/board-conditions.e2e.test.ts [other]
    ✖ VUX-39 the board's conditions section drives production parts through language, text, fonts, copy, width, theme, density, streaming, cance
    ✖ VUX-39 the board's conditions section drives production parts through language, text, fonts, copy, width, theme, density, streaming, cance
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught","lineNumber":0,"columnNumber":37,"scriptId":"6","exception":{"type":"object","subtype":"error
- tests/board-design-language.e2e.test.ts [dom-timeout]
    ✖ UXUP-05 UXUP-02 the board's design language: find by typing, measured contrast in both themes, inside the window at three widths (17260.15
    ✖ CBC-06 a touch reader sees every column value and can tap a column to read its comparison (14892.828651ms)
    ✖ UXUP-03 the three motion specimens change what they say: the object is the same one, the page turns, the row becomes yours (14808.105906ms
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelector('[data-lang-contrast] small'
- tests/board-keep-edits.e2e.test.ts [dom-timeout]
    ✖ N14: the board's four parts are named, in both languages and themes, inside the window at three widths (27566.08425ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && !!document.qu
- tests/board-locale-switch.e2e.test.ts [dom-timeout]
    ✖ FSS-61 the board section loads again in the chosen language: words, dates, numbers and attributes change; the person's words that match in
    ✖ FSS-61 /__ui/catalog switches across zh | en | ja with zero leftover Chinese in en and ja (30173.960597ms)
    ✖ FSS-61 the board section loads again in the chosen language: words, dates, numbers and attributes change; the person's words that match in
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && document.quer
- tests/board-navigation.e2e.test.ts [dom-timeout]
    ✖ 07-S0 the navigation frame draws every new part, named for screen readers, in both languages, inside the window at three widths (22521.285
    ✖ 07-S0 the navigation frame draws every new part, named for screen readers, in both languages, inside the window at three widths (22521.285
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && !!document.qu
- tests/board-overflow.e2e.test.ts [dom-timeout]
    ✖ VUX-39, DTC-01 (BL-1052): specimens fit at three widths and the English board has no sideways scroll at 390px (19818.096939ms)
    ✖ BQN-01, BQN-02: the narrow question gives its title room and keeps its controls inside the card (18199.505679ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && document.quer
- tests/board-skill-packs.e2e.test.ts [dom-timeout]
    ✖ 08 skill packs: the board's five new parts, named, in both languages, inside the window at three widths (32677.36515ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && !!document.qu
- tests/board-specimens.e2e.test.ts [dom-timeout]
    ✖ VUX-39 the board switches its own language, and its plugin rows are Shelf's, Diff's and Coding's own rows in Chinese, English and mixed wo
    ✖ VUX-39 the board's Assistant shows its usage detail running, reported and unavailable, and its works in English words with no Chinese left
    ✖ VUX-39 the board's Assistant questionnaire: one choice, several and other words; busy while sent, ⌘↵ sends once; refused under its questio
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelector('#button button.mw-btn--icon
- tests/capability-pack-board.test.ts [dist-board]
    ✖ tests/capability-pack-board.test.ts (5209.350112ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/coding-workbench.e2e.test.ts [other]
    ✖ QEA-186: Coding tools open real stages, preserve session tabs and read fixed workspace content (12833.894743ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught","lineNumber":0,"columnNumber":84,"scriptId":"7","stackTrace":{"callFrames":[{"functionName":"
- tests/composer-board.test.ts [dist-board]
    ✖ tests/composer-board.test.ts (3911.695821ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/composer-render.test.ts [dist-board]
    ✖ tests/composer-render.test.ts (3326.374418ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/connection-need-board.e2e.test.ts [dom-timeout]
    ✖ ASC-71 at 375 and 400 wide every stage of the connection card keeps its buttons in the foot, clear of what it says (18079.952606ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelector('#foundation [data-slot=coll
- tests/context-onboarding-coding.e2e.test.ts [other]
    ✖ BCD-17: if the take did not happen, the completion page says the project and materials are kept and why nothing was handed over (4996.5617
    ✖ BCD-17: if the take did not happen, the completion page says the project and materials are kept and why nothing was handed over (4996.5617
    first error: AssertionError [ERR_ASSERTION]: The input did not match the regular expression /输出文件夹变了/. Input:
- tests/context-toolbar.e2e.test.ts [dom-timeout]
    ✖ T06 QA-014 context toolbar at 1440px: next to the selection, no focus taken, 3 actions, tools in line, a form under it (26158.416584ms)
    ✖ T06 QA-014 context toolbar at 390px: next to the selection, no focus taken, 2 actions, 44px targets, a form under it (24199.328578ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelector('[data-ctx-demo-text]') !== 
- tests/context-toolbar.test.ts [dist-board]
    ✖ tests/context-toolbar.test.ts (2066.54296ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/dense-workspace.e2e.test.ts [other]
    ✖ Dense workspace keeps many long tabs, nested panes and long Feed content inside the viewport (12170.995589ms)
    first error: AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:
- tests/design-language.test.ts [dist-board]
    ✖ tests/design-language.test.ts (735.732029ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/design-system-giants.test.ts [dist-board]
    ✖ tests/design-system-giants.test.ts (2052.812695ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/feed-runtime-plugin.test.ts [other]
    ✖ 113-6 scheduled and missed Feed pulls share the host's projection budget (779.136809ms)
    first error: Error [ActionError]: 当前调用者不可使用此能力
- tests/field-fit.e2e.test.ts [dom-timeout]
    ✖ VUX-16: the component board shows the field growing and at its max, as the product draws it (24826.391995ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelectorAll('.mw-catalog-fit').length
- tests/fill-message.test.ts [dist-board]
    ✖ tests/fill-message.test.ts (2169.70846ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/git-edit-conflict-drafts.e2e.test.ts [other]
    ✖ F-plugins-rest-w2-12: conflict parser preserves 8+ equals lines inside ours and recognizes tab-delimited conflict markers (13639.164522ms)
    first error: {"at":"2026-12-06T15:32:47.866Z","level":"error","area":"web","event":"request_failed","call_id":"c3dd0191-e693-4510-9912-50fe9812d81f","error":{"name":"ActionE
- tests/goal-closure-refusal.e2e.test.ts [dom-timeout]
    ✖ BL-135 refused closure keeps unmet reasons beside the form after the document read-back (29357.493888ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: (() => {\n      const form = document.querySelector
- tests/goal-event-document-history.test.ts [other]
    ✖ public document timeline is bounded and keeps the journal (5550.106385ms)
    first error: Error [ActionError]: molis-work.db 的结构与当前完整基线不符，不会就地修补。请用与它相符的版本打开，或备份后移走这个库让它重建。
- tests/goal-event-document.e2e.test.ts [dom-timeout]
    ✖ W2-18-GOAL-PIN-RETRY-01 a lost real Pages/Goal receipt must be reconciled before retry, while a new explicit intent pins a new version (30
    ✖ W2-18-GOAL-PIN-RETRY-01 a lost real Pages/Goal receipt must be reconciled before retry, while a new explicit intent pins a new version (30
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: [document.querySelector('[data-event-form=closure] 
- tests/goal-event-imported-requirements.test.ts [other]
    ✖ imported criterion and policy requirements arrive on the platform with their words and person flag; Goals keeps where each came from (107.
    ✖ still-valid same-scope complete approval satisfies imported policy after the real blocker is resolved (105.843301ms)
    ✖ real event closure stays distinct; after an explicit continue the old approval no longer counts and the close waits for a fresh nod (118.6
    first error: Error [ActionError]: molis-work.db 的结构与当前完整基线不符，不会就地修补。请用与它相符的版本打开，或备份后移走这个库让它重建。
- tests/goal-event-review.e2e.test.ts [other]
    ✖ event document pointer path covers the requirement review entry, concern body, note, selection and resume (24395.115931ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- tests/goal-relation-http.test.ts [other]
    ✖ Relation HTTP validates direction/type/project scope and replays writes without duplicate history (15035.375498ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- tests/goals-actions.test.ts [other]
    ✖ official MCP launcher: guidance, live planning and user-owned configuration retain grant boundaries (16615.289046ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
- tests/goals-client-request.test.ts [other]
    ✖ PG094-09: archiving a Goal is one write with the control token, and its failures read as before (25.572453ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
- tests/goals-proposal.e2e.test.ts [dom-timeout]
    ✖ W4-2-13 Proposal UI preserves other drafts during forced refresh, retries atomically, and rejects without creating Goals (26669.462047ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.activeElement === document.querySelector(\
- tests/goals-query-actions.test.ts [other]
    ✖ query contracts read the completion, human requirements and event payloads of projects with earlier history (515.874472ms)
    first error: Error [ActionError]: molis-work.db 的结构与当前完整基线不符，不会就地修补。请用与它相符的版本打开，或备份后移走这个库让它重建。
- tests/goals-refresh.e2e.test.ts [other]
    ✖ QEA-113 QEA-114 QEA-161 QEA-172 QEA-199 PG094-TITLE-01 BL-140 ASC-41 T01-GRAPH-REFRESH-01 Goal refresh across surfaces (70136.944397ms)
    ✖ QEA-113 a visible Goal Frame refreshes its collection without reading the hidden workspace document (1428.043904ms)
    first error: {"at":"2026-12-06T15:30:35.642Z","level":"error","area":"web","event":"request_failed","call_id":"a947dd36-1948-49c3-935a-03152505b6a2","error":{"name":"ActionE
- tests/hover-actions.e2e.test.ts [other]
    ✖ VUX-06: every stylesheet rule that draws something on hover also draws it on keyboard focus, and not only with hover (6297.669246ms)
    first error: AssertionError [ERR_ASSERTION]: the audit inspected actual stylesheet rules
- tests/inbox-plugin.test.ts [other]
    ✖ Inbox plugin lists Attention entries, completes without deleting the Feed Item (9140.186628ms)
    first error: TypeError: Cannot read properties of undefined (reading 'map')
- tests/install-sheet-board.e2e.test.ts [dom-timeout]
    ✖ PBU-47-5 every stage of the install sheet stands in one screen at the height the shell counts, in three languages and both themes (24797.1
    ✖ PBU-47-5 every stage of the install sheet stands in one screen at the height the shell counts, in three languages and both themes (24797.1
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && !!document.qu
- tests/interaction-client.e2e.test.ts [dist-board]
    ✖ tests/interaction-client.e2e.test.ts (1249.310427ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/interaction-components.test.ts [dist-board]
    ✖ tests/interaction-components.test.ts (4751.124914ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/issue-clarification-page.e2e.test.ts [other]
    ✖ ISSUE-37 ISSUE-50 an answer Issue cannot use, or one that is not JSON, writes nothing and opens with the words kept (26778.380574ms)
    first error: Error: (() => { const d = document, $ = q => d.querySelector(q); return ([...d.querySelectorAll('[data-state=attention]')].some(row => row.textContent.includes(
- tests/keep-edits-parts.test.ts [dist-board]
    ✖ tests/keep-edits-parts.test.ts (3656.218802ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/keyboard-groups.e2e.test.ts [other]
    ✖ VUX-28: tabs, radios, toolbars, menus and listboxes on the board, the project page and every plugin rove with arrows, Home and End (59124.
    ✖ VUX-28 VUX-36: ordinary content does not measure unrelated focus groups, while group mutations keep one live tab stop (5454.641804ms)
    ✖ VUX-28: tabs, radios, toolbars, menus and listboxes on the board, the project page and every plugin rove with arrows, Home and End (59124.
    first error: AssertionError [ERR_ASSERTION]: the audit reached the groups (11)
- tests/media-zoom-board.e2e.test.ts [dom-timeout]
    ✖ VUX-32 VUX-39 the board's media zoom specimen fits, zooms about the pointer and goes back to fit from its control (17120.979172ms)
    ✖ D0021 a cancelled media drag never swallows the next real click or keyboard activation (14713.317037ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelector('[data-catalog-media].mw-med
- tests/memory-scopes.test.ts [other]
    ✖ only owner-bound learning commands are offered to plugins; personal preference reads are listed as unavailable (3568.147997ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
- tests/memory-session-ui-decisions.e2e.test.ts [dom-timeout]
    ✖ Memory applicability text retains Session restriction and conditions while ordinary memories keep their original scope description (14580.
    ✖ A cancelled Session edit sends nothing and one explicit promotion retains the chosen expiry and original CAS (14544.3037ms)
    ✖ Session scope changes withdraw old formal/candidate editors during reads and failures without rebinding pending decisions (14535.422541ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM timeout: document.querySelector('[data-memory-list]')?.getAttribute('a
- tests/page-reads-quiet.e2e.test.ts [dom-timeout]
    ✖ 07-2a N53 BL-1047: the chooser asks for no project's surfaces and top-level pages ask for no favicon (54237.375272ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && (document.que
- tests/pages-actions.test.ts [other] TOUCHED-SINCE(1)
    ✖ pages.ai declares the candidate text, the command and the style, and no placeholder flag (4.92063ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
- tests/presentation-forms.e2e.test.ts [dom-timeout]
    ✖ IUI-21 IUI-26: the real board keeps names, state and consequences visible in both languages, themes and narrow panes (25896.944816ms)
    ✖ IUI-21 IUI-26: Tab and Enter reach one peek, menu Escape restores focus, and a narrow view uses the same contents in a bottom sheet (22726
    ✖ IUI-21 IUI-26: Tab and Enter reach one peek, menu Escape restores focus, and a narrow view uses the same contents in a bottom sheet (22726
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === \"complete\" && !!document.
- tests/presentation-inventory.e2e.test.ts [dom-timeout]
    ✖ IUI-21: the presentation board separates sample data from the complete built-in declaration inventory (22504.687296ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === \"complete\" && !!document.
- tests/primitive-catalog-bar.test.ts [dist-board]
    ✖ tests/primitive-catalog-bar.test.ts (1187.266258ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/primitives.test.ts [dist-board]
    ✖ tests/primitives.test.ts (2272.522633ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/project-arrival.e2e.test.ts [other]
    ✖ a project list that could not be read still opens on the personal space, with its brief, and says so beside it (11436.291774ms)
    first error: {"at":"2026-12-06T15:28:01.287Z","level":"error","area":"projects","event":"catalog_lookup_failed","call_id":"8fd44547-dae6-4f6d-8647-b33fd4f38c88","error":{"na
- tests/project-settings-standalone.e2e.test.ts [other]
    ✖ project settings preserve edits on failed saves and retain guidance and approval rule changes (60178.345816ms)
    first error: (see log)
- tests/schedule-conversation-tasks.test.ts [other] TOUCHED-SINCE(2)
    ✖ BP schedule archive restore: archiving keeps a task as it was and restore puts it back; on or paused as before, set for its next time, run
    ✖ BP schedule archive restore: archiving keeps a task as it was and restore puts it back; on or paused as before, set for its next time, run
    first error: Error [ActionError]: 请填写每天的时间
- tests/security-invariants-home-overview.test.ts [other]
    ✖ S-49 UPP-37 services.overview stamps the installation, writes only declared kinds, refuses a stopped installation, and changes with the bu
    ✖ S-49 UPP-37 services.overview stamps the installation, writes only declared kinds, refuses a stopped installation, and changes with the bu
    first error: TypeError: read2?.map(...).sort is not a function
- tests/settings-viewport.e2e.test.ts [other]
    ✖ Settings 1024×400: fixed actions, cancel, failed retry and pending save (60287.247634ms)
    ✖ Settings 390×500: fixed actions, cancel, failed retry and pending save (60129.208212ms)
    first error: (see log)
- tests/side-pane-workspace.e2e.test.ts [other]
    ✖ QEA-10 a glyph stays anchored when its expanded strip overflows by one pixel, including after refocus (22105.503213ms)
    first error: AssertionError [ERR_ASSERTION]: focus keeps the glyph anchored: {"delta":1,"overflow":1,"scroll":0,"folded":true,"restored":0}
- tests/status-ring.e2e.test.ts [dom-timeout]
    ✖ RING-01 RING-02 RING-03 RING-04 catalog, lifecycle and Goals states (15051.200296ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelector('#status-ring [data-ring-cho
- tests/stream-text.e2e.test.ts [dom-timeout]
    ✖ VUX-14/15: stream text keeps unchanged nodes, eases in only grown text by grapheme, caps the pieces and leaves the renderer's HTML (15714.
    ✖ SYS-04 streaming updates in one frame keep mixed text and stable nodes (13797.469459ms)
    ✖ VUX-14/15: stream text keeps unchanged nodes, eases in only grown text by grapheme, caps the pieces and leaves the renderer's HTML (15714.
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: typeof window.molisStreamText === 'function'; toast
- tests/subtask-conversation-board.e2e.test.ts [dom-timeout]
    ✖ B58-06: subtask board states, local input, recovery, IME and touch targets (27402.594563ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelectorAll('#subtask-conversation .m
- tests/subtask-conversation.e2e.test.ts [dom-timeout]
    ✖ B58-01..05: public child conversation, two owners, original receipts and read lifetimes (16741.92789ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: globalThis.molisComposerProgram && window.molisFoll
- tests/subtask-questions.e2e.test.ts [dom-timeout]
    ✖ SAI-06/10/11: original question client in the public float retains fields, validation and exact-target lifetime (17139.111283ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: globalThis.molisComposerProgram && window.molisFoll
- tests/subtask-reviews.e2e.test.ts [dom-timeout]
    ✖ SAI-06/08/10/11: work original review mount keeps its owner through close and A→B→A (18483.035057ms)
    ✖ SAI-06/08/10/11: sdk original review mount keeps its owner through close and A→B→A (15878.370977ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: globalThis.molisComposerProgram && window.molisFoll
- tests/subtask-unavailable.e2e.test.ts [dom-timeout]
    ✖ old subtask descriptions use localized placeholders while replies and personal input remain readable (17015.562656ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: globalThis.molisComposerProgram && window.molisFoll
- tests/todo-organize.test.ts [other] TOUCHED-SINCE(2)
    ✖ applying choices: added with sources and waiting state, linked by dependency, ignored remembered; the same mail again brings nothing back;
    ✖ B2 T3 (Q4): when one part's replies stay unusable or its model call fails, the organized parts are kept and that part's materials are mark
    ✖ 55-3 T3-02 reopened decisions survive pagination and explicit close across reopen (103.587587ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- tests/touch-targets-dark.e2e.test.ts [dom-timeout]
    ✖ touch windows: the shell's controls are 44px and the Assistant line stays inside its pill · dark (149458.077765ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelectorAll('.mw-menu__item').length 
- tests/touch-targets.e2e.test.ts [dom-timeout]
    ✖ touch windows: the shell's controls are 44px and the Assistant line stays inside its pill · light (112732.775377ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.querySelectorAll('.mw-menu__item').length 
- tests/ui-text-no-chinese-punctuation-joins.test.ts [other]
    ✖ FSS-39 the recorded .join("、") list separators only fall (5.995454ms)
    first error: AssertionError [ERR_ASSERTION]: use common.list.separator for a described list; a grown or new Chinese list separator is not allowed
- tests/work-brief-page.e2e.test.ts [dom-timeout]
    ✖ WBR-03 BP work-brief saves and marks: a sentence with no basis, a basis that cannot be read and a step whose action is not available are s
    ✖ WBR-03 BP work-brief saves and marks: a sentence with no basis, a basis that cannot be read and a step whose action is not available are s
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !!document.querySelector(\"[data-home-lede=\\\"1fcd
- tests/work-line-specimens.test.ts [dist-board]
    ✖ tests/work-line-specimens.test.ts (3004.206124ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/work-records-board.test.ts [dist-board]
    ✖ tests/work-records-board.test.ts (418.444967ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/workbench-entry-exports.test.ts [other]
    ✖ RAC-1115 every name the workbench entry gives out has an importer outside the workbench, or a listed reason to stay (BL-635) (1592.54806ms
    ✖ RAC-1115 every name the workbench entry gives out has an importer outside the workbench, or a listed reason to stay (BL-635) (1592.54806ms
    first error: AssertionError [ERR_ASSERTION]: take these out of the entry; the workbench's own modules still have them
- tests/workbench-goals-collection-i18n.test.ts [other]
    ✖ RAC-773: production page renders the archive collection in English (220.770901ms)
    first error: AssertionError [ERR_ASSERTION]: the actual empty-collection paragraph is English
- tests/workbench-language.e2e.test.ts [dom-timeout]
    ✖ FSS-20 FSS-34 FSS-37 the catalog loads again in the chosen language without saving a Home preference (16537.809733ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: document.readyState === 'complete' && document.quer
- tests/workbench-ui-platform.test.ts [dist-board]
    ✖ tests/workbench-ui-platform.test.ts (2639.720352ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/workflows-delegation.test.ts [other]
    ✖ W5-01-WORKFLOWS-01 a project runs the plugin, and every Workflows action is still registered under its plugin id (6757.818937ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
- tests/write-checkers-settings.e2e.test.ts [dom-timeout]
    ✖ PA-41 PA-43 conflict and failed reread preserve the form; revoking the folder prevents every later write (17776.606981ms)
    first error: AssertionError [ERR_ASSERTION]: {"exceptionId":1,"text":"Uncaught (in promise) Error: DOM condition timeout: !document.querySelector('[data-write-checkers] [dat
## Lane K (10)
- tests/action-read-history.test.ts [other]
    ✖ every parameterless read accepts the history-carrying imported project (3654.956074ms)
    ✖ every parameterless read accepts the history-carrying mixed project (2516.832625ms)
    ✖ every parameterless read accepts the history-carrying approved project (3036.95579ms)
    first error: {"at":"2026-12-06T15:28:29.771Z","level":"warn","area":"plugins","event":"partition_plugin_start_failed","error":{"name":"ActionError","code":"actions.plugin_un
- tests/automation-recommendations-assistant.e2e.test.ts [other]
    ✖ QRF-04 a presented automation card records only a final choice, joined to the adopted work (4573.832412ms)
    first error: Error [ActionError]: 能力未注册或版本已失效
- tests/cli-protocol.test.ts [other]
    ✖ BLIND-15 v1 --project names a project of the Home by id or name, and a name several projects share is refused with each id (177.554068ms)
    first error: Error [ActionError]: 此 Home 正由另一个宿主或离线操作使用；请先关闭原入口，原任务不会被撤回
- tests/coding-batch33-harness.test.ts [dist-board]
    ✖ tests/coding-batch33-harness.test.ts (6078.637959ms)
    first error: throw new ERR_MODULE_NOT_FOUND(
- tests/coding-git-handoff.e2e.test.ts [other]
    ✖ QEA-35: Coding hands a delayed model draft to Git without overwriting typing; cache retry reuses the generated draft and a removed directo
    ✖ QEA-35: Coding hands a delayed model draft to Git without overwriting typing; cache retry reuses the generated draft and a removed directo
    first error: {"at":"2026-12-06T15:41:30.526Z","level":"warn","area":"search","event":"index_update_failed","error":{"name":"ActionError","code":"actions.forbidden"},"fields"
- tests/coding-inputs.e2e.test.ts [other]
    ✖ Coding compares another writer against the original editor premise before saving or adopting (20797.56569ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- tests/coding-product-http.test.ts [other]
    ✖ Coding formal routes preserve drafts and isolate projects across server restart (7350.973569ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
- tests/context-ledger.test.ts [other]
    ✖ D0195: Feed pages fetch only the materials they show and one exact-key ledger batch (701.255117ms)
    first error: TypeError: feed.query.window is not a function
- tests/knowledge-round-fact.test.ts [other]
    ✖ PMAT-33 PMAT-35 PMAT-37 PMAT-39 本轮情况 counts the project's documents the round could list; kept-from-agents ones and a round without list g
    ✖ PMAT-33 PMAT-35 PMAT-37 PMAT-39 本轮情况 counts the project's documents the round could list; kept-from-agents ones and a round without list g
    first error: AssertionError [ERR_ASSERTION]: nothing counted, nothing said:
- tests/web-route-table.test.ts [other]
    ✖ W5-07: every address reaches the same handler, in the same order, and the rest falls through to the same 404s (6770.410205ms)
    first error: AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
## Lane unclear (1)
- tests/code-incremental.e2e.test.ts [other]
    ✖ VUX-33: a streamed code block grows in place through its owner, and what it costs either way (16163.221312ms)
    first error: {"at":"2026-12-06T15:35:21.862Z","level":"warn","area":"search","event":"index_update_failed","error":{"name":"ActionError","code":"actions.forbidden"},"fields"