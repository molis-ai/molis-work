# Plugin author interface (`@molis-ai/molis-work-plugin-sdk`)

Stable public SDK shared by plugin authors and the Molis Work platform. Zero private workspace dependencies (enforced by `public-sdk-private-dependency`).

## Plugin identity and Manifest

Every plugin is identified by a UUID (`plugin_uuid`), with no runtime plugin version number. Manifest parsing (`src/manifest.ts`, `src/content-package.ts`) rejects invalid declarations while non-blocking `manifestAdvisories` reports authoring warnings by field path.

Per `S-105`, security blocks (`databases`, `owner_files`, `permissions`, `local_access`) reject unknown fields fail-closed. Evolving blocks (`agent`, `agent.roles`, `agent.prompts`, `subagents`, `subagents.roles`) ignore unknown fields and emit author warnings during validation/packing and in Studio previews. Top-level manifest fields outside the contract are refused by name during packing and installation. Packaged prompt bodies live at `prompts/<prompt_id>.md`; undeclared files outside the package format are refused by name before any install effect.

Per Decision 102, manifest `hue` is retired from `UiViewDeclaration` and no longer projected or validated.

## Subpath exports (`package.json`)

| Subpath | Purpose |
| --- | --- |
| `.` | `definePlugin`, `pollingSource`, `parsePluginManifest`, `manifestAdvisories`, `defineAction`, `bindActionHandler`, `defineErrorCodes`, `pageByKey`, `redactSecrets`, `SECRET_TOKEN_PATTERNS`, `canonicalJsonText`, `objectLink`, etc. |
| `/digest` | `sha256Hex`: SHA-256 of raw bytes or UTF-8 text |
| `/ui` | `mountPluginStage(host.root, …)`; HTML parts (`icon`, `renderButton`, `renderAlert`, `renderComposer`, `renderPresentationForm`); text/locale tools (`t`, `say`, `format`, `parseLocalePack`, `resolveManifestText`) |
| `/browser` | DOM tools with a self-contained default entry (bundlers targeting the browser can select individual modules through the `browser` condition): `placeFloating`, `followScroll`, `afterPress`, `requiredQuery`, `pluginRequest`, `jsonComparisonText`, `stepOf`, `isAbort`, `createFailureToast`, `openAgentWork(host, open)`. Always pass failures to `molisWorkRequest.show` / `createFailureToast` (never render raw `error.message`). |
| `/page-drafts` | `DraftStore` keeps a page's values in `host.drafts`. A `DraftChanged` error means another view changed the draft. Explain that retrying replaces that draft. Pass the reason shown to `retry(reason)` so a later conflict gets its own warning. Use `formDraft` for named text fields (never passwords or hidden fields) and `saveOnDraftFlush` to finish deferred saves before leaving. |
| `/page-work` | `createPageWork`, `followSave`: live-editing save flow, latest selection, title save line |
| `/refresh` | `createRefreshHandlers`: bridges `host.onRefresh` / `host.invalidate` (merges by visibility; aborts on revoke/uninstall) |
| `/open-record` | `createOpenRecordHandler`, `markRecordText`: `open-record` navigation and search hit highlights |
| `/page-globals` | Type-only Host globals (`window.molisReflow`, `molisComposer`, `molisCopy`, `molisBusy`, `molisAutosave`, `molisAnnounce`, `molisOptimisticToggle`), no runtime code |
| `/rich-text` | Sanitized Markdown/GFM (`renderRichText`, citations, frame reading) using bundled `micromark` + `sanitize-html` |
| `/visible-text` | Reader-visible text vs hidden markup from Markdown/HTML (`visibleCharacters`) |
| `/html-text` | Reader-visible text/Markdown from whole HTML documents (emails, web pages) |
| `/diff-view` | Line diff (`compareTexts`, `compareChange`, `compareHunks`, `renderDiff`, `parseUnifiedDiff`); `bindDiffFolds` in `/browser` opens folded lines |
| `/highlight` | Zero-import incremental code coloring (`codeTokens`, `growCodeTokens`, `diffRowTokens`, `codeLanguage`) |
| `/file-text` | `fileText`: decode UTF-8, UTF-16 BOM, or GB18030 text (`null` otherwise) |
| `/whole-units` | Zero-import whole-character truncation (`cutHead`, `cutTail`, `cutCharacters`, `cutWithEllipsis`) |
| `/chunked-json` | `postChunkedJson`, `CHUNKED_JSON_POST_BYTES`: bounded 256 KiB chunked JSON POSTs |
| `/recurrence` | Shared civil-day `RecurrenceRule` arithmetic (`nextRecurrenceDates`, `clockInstant`, `recurrenceProblem`) |
| `/recurrence-editor` | Shared repeat-rule editor widget (`RecurrenceEditor`, `RecurrenceDraft`) |
| `/merge` | Concurrent merge helpers (`mergeUnseenItems`, `liveMarks`, `withItemBack`, `mergeWritten`) |
| `/oauth` | Connector OAuth templates and placeholder grammar (`oauthPlaceholder`) |
| `/presentation` | Presentation validation and projection (`validatePresentationDeclaration`, `presentationFormFields`, `assertSurfaceDescription`) |
| `/state-machine` | Voluntary state machine declaration validation and transitions |
| `/realtime-room` | Team realtime room client (`connectRealtimeRoom`, `RealtimeRoom`) for ordered ops and presence |
| `/subtask-conversation` | Sub-task float controller (`createSubtaskConversation`, `createAgentSubtaskSource`) |
| `/conversation-reading` | Turn reading (`readTurn`, `renderTurn`, `materialUse`, `paintReading`, `bindReadingChanges`, `takenPictures`, `pictureRow`) |
| `/prompt-commands` | Slash prompt command parsing |
| `/skill-ref` | Stable Skill reference keys (`skillRefKey`, `skillSelectionKey`) |
| `/execution` | Execution lifetime (`createExecutionLifetime`) and action declaration checks |

When a normal draft clear finds that another view changed the draft, the other text stays in storage. Reopening with the same `DraftStore` reads it on the next `read` or `formDraft.restore()`. A later edit takes precedence over a pending read or retry. Restoring only some fields must not overwrite the unseen fields of the other draft. Retrying an interrupted clear still compares against the original version.

For an editor that merges concurrent edits, pass the field values the author saw as `formDraft`’s `original` option. Only edited fields and their original values are kept in the same local draft. On reopen, use `restoredOriginal` only for the fields that were restored. Unedited fields keep the current record's values. To resume typing while a save completes, use the submitted values as the next originals. Clearing the draft removes both copies. Use `formDraftKey(key)` with `store.read` before enabling the editor if the first keystroke could otherwise replace another field that is still loading.

### Sub-task conversation float

Declare `subtask-conversation` in the Manifest's `ui.style_features`. When you use the input bar, also declare `composer`. The float has its own page frame, and the body scrolls between the title and the input bar. Closing the float returns focus to the control on the original page that opened it.

Inside your own frame, use `renderInteractionQuestion`, `renderInteractionOperation` and `renderInteractionNextSteps` from `/ui` to show questions, operations and next steps. Pass fields, options, state and action identifiers. The components show labels and original text as plain text; a choice group uses `aria-checked` for a single choice and `aria-pressed` for multiple choice. The page link of an operation accepts only in-workbench paths.

`renderSubtaskConversation` from `/ui` and `createSubtaskConversation(root, options)` from `/subtask-conversation` provide the unified sub-task float reads, parent-child navigation, named actions and unified input hookup. An unconfirmed command checks the persistent receipt along `source.check(target, requestId, signal)`; it does not guess success from cancellation or the current running state. When a sub-task opens in the conversation's own tab, pass `input: "bar"`: words are sent to it from the workbench's composer, and on leaving, the page mounts its own input again.

`createAgentSubtaskSource(ports)` is the one source for a sub-task of any kind. What yours has beside the platform's own is added through its ports: `read` can answer a `note` (why it did not finish, what it waits for) and `actions` of yours; `own(view, action)` carries one of those out, kept as a request until its outcome is known; `draft(target)` hands over a draft you keep with the conversation instead of in the page.

### A conversation of the plugin's own, on its page

`createAgentConversationSource({ host, drafts, labels, text })` from `/subtask-conversation` is a source for `createSubtaskConversation` that reads one of the plugin's own conversations. A target is its session id, as `agent.sessions.list` names it. Everything goes through the page's own client: nothing is written in the plugin for it, and it has no parent, so the way back is not drawn.

```ts
const words = agentConversationWords();
const source = createAgentConversationSource({ host, drafts: host.drafts, labels: words.labels, text: words.text });
const conversation = createSubtaskConversation(root, { labels: words.frame, source, onBack() {}, onClose });
await conversation.open(sessionId);
```

`agentConversationWords()` gives the platform's own words for it in the page's language, so you write none; how it stands is always said in the platform's words (`runStateText`); pass words of your own in their place if your page needs others. The round that is on is followed as a stream, and what changes between rounds or below it the platform tells the source (`host.onRefresh`); its questions are answered, supplements are sent to it and it is stopped from there. Between rounds a stop ends what the conversation waits for. An answer to a question whose round had ended is kept, and the platform starts the round that takes it up (`agent.run.control` with `{ kind: "take-up", pending_id }`), as the one that asked was started: the page starts no round but the person's own. Pass `details(sessionId, round, { approval })` to show its questions (`round.awaiting_input`, those of a part it handed out that are the person's among them) with `createSubtaskQuestions`; it may answer later. What a round, or a part it handed out, wants to change is approved on the platform's card: return a detail for it while `approval` is true, and have `host.reviews.show(place, { runIds: [], runSession: sessionId, limit: 0 })` draw it over that detail's place. The [sample's page](../../examples/plugin-sample/conversations.mjs) shows the list, a conversation and its questions.

Pass `start(sessionId, { request_id, text }, latest, signal)` for the person to begin a round, the first one too (`latest` is null then): send `{ original_input: { input_id: request_id, text } }` through a route of your own, so the platform knows them for the person's ([how](../../docs/platform/PLUGIN-DEVELOPMENT.md#agent-conversation)). Without it the page shows the conversation, and nothing is sent as the person's that the platform cannot tell is theirs. Words that opened a round without `original_input` are shown as a notice, not as the person's.

### Reading a turn of a conversation

Declare `conversation-reading` in the Manifest's `ui.style_features`. Describe the turn with `ReadingTurn`: each step's recorded outcome, your own words for it, and what the turn made. `readTurn` decides what is folded into the line, what stays in the open and what is never called a failure. `renderTurn` gives the markup before and under the answer. The rules:

- A turn in which nothing was done has no line from its first word on: only the answer.
- A refusal is said beside the line and is never a failure. A step that changes or checks something (`matters`) and failed, or whose result is unknown, stays outside the line. Each step is judged on its own. A `running` step in a turn that is over is read as unknown, a `waiting` one as not run. Mark a subtask that may go on in the background `outlives` and `matters`: it stays running, and what the turn made is shown.
- Mark a step `shown` only when a row says what that step did. From the Assistant's record (`AssistantRound.made`), that is a done step named in `call_ids` of an entry that has a `change`. A provider may repeat a call id: when two steps of the turn share one, mark neither. A step that deleted or published the same object is not named there. Give any other step that changed something a `tally`, or the line says its `done` words.
- `stopped` is a step the person ended after it had begun: said as stopped, never as a failure. Give `same` only when both records name the object. The same action on two things is two steps.
- `unpassed` is for a step that ran and came to something other than a success when nothing on record tells a check from a look around, such as a command's exit code. The line counts it from the moment it ends and never calls it a failure. If it has to be read whole, give it a row in `checks` and mark it `shown`. Mark the AI's own housekeeping `aside`: it stays among the steps however it went.
- While a turn goes on, the line itself says what already did not come out. Give `since` when it began and `now` for what it does between its steps; write the running time into `[data-reading-since]` yourself.
- `made` holds only what this turn's own record says it made. A result whose turn is not known goes to the materials list (`renderMaterialList`) without a turn. A result with no `change` whose object is gone by now is not a row; its step says what was done. If any of its `call_ids` is not a step of this turn, a subtask did that part and no step here can say so: keep the row.
- `checked` says what became of a step in doubt: `"checking"` while its owner is asked, `"no-word"` when the owner has nothing on record for it (said in place, and it can be asked again), or what happened. Only an answer that names the step counts.
- `materialUse({ delivery, cited, opened, unsure })` says what became of a material once the turn is over: a reply cites it, the AI opened it, it was never opened, only its beginning was given, or all of it was. Take `delivery` from the turn's frozen start, `opened` from its completed reads (`read_material_id`) and `cited` from `citedPositions(replies, sources)` in `/rich-text`; a page that draws replies with a renderer of its own makes that reader with `citedPositionsBy(render)` from `/ui`. Take `unsure` from `mayHaveRead(material, steps)`: where the AI, or a helper it handed a part to, could have read it by a step that does not name it, nothing is said. "Never opened" and "only its beginning" stand for the whole conversation: a page that shows earlier turns drops them once a later turn may have read the material (`mayHaveReadLater(material, later)`). A material the start does not list gets no answer, and neither does the reason it was not used.
- Draw with `paintReading(target, markup)`. A repaint changes only what differs, so an opened line, a change being read, the selection and the focus stay. Give every row a `data-reading-key` in `attrs`, the same each time. In another order the focus stays; a selection or an inner scroll in a row that moved does not. `changes.id` names one version on the whole page: with another `id` the row is closed again and read anew. Its button says the row's own `label` and `closeLabel`. Scrolling belongs to `molisFollow`, citations and attachments to `sourcePreviews`.
- Show the pictures a round took (`AgentRunView.pictures`) with `takenPictures(block, pictures, read)` and put the row it returns under the reply. It shows three and keeps the rest behind one press. Call it again as pictures are added; each is read once. Its styles come with the `composer` feature, as the larger view does.

### One plugin with several capabilities

Use `definePlugin({ manifest, start })`. In the same Manifest, declare a service in `connection_services`, a `source` in `integrations` referring to its `service_id`, and the actions in `actions`. Return `{ sources: { [integration_id]: pollingSource({ manifest, createProvider }) }, actions }`. Each source gets its own provider for each binding. Omit unused contributions. An empty `entrypoints` list is for methods with packaged bodies or a blueprint.

### Web search integrations

Declare one `web_search` integration per searchable service in the Manifest. Each account is selectable as one search source. Supply a `web_search` entry keyed by that integration's `integration_id` on the running contribution. Its `search({ query, count }, control)` returns `{ ok: true, results }` or a structured provider refusal. A connected provider declares `connections:use`, its service's public origins and, for a POST search, `read_methods: ["POST"]`. It sends the request through `control.account.request`. The Host attaches the selected account's credential.

## Team realtime rooms

Declare `realtime: { rooms: true }` to use `connectRealtimeRoom` from the SDK’s `./realtime-room` export. The Host scopes a room to the signed-in tenant, project and plugin. Submit stable operations through the room and render presence separately. Close the room when its owning view unmounts.

## In this repository

- Public implementation entries: [src/index.ts](src/index.ts), [src/manifest.ts](src/manifest.ts), [src/content-package.ts](src/content-package.ts), [src/manifest-advisories.ts](src/manifest-advisories.ts), [src/manifest-text.ts](src/manifest-text.ts).
- Minimal sample: [examples/plugin-sample/README.md](../../examples/plugin-sample/README.md) and [examples/plugin-sample/index.mjs](../../examples/plugin-sample/index.mjs).
- Action wording example: [plugins/native/feed/src/manifest-action-text.ts](../../plugins/native/feed/src/manifest-action-text.ts).
- When changing a public export, manifest shape, or action contract, document author impact in [docs/system/CONTRACT-CHANGES.md](../../docs/system/CONTRACT-CHANGES.md).

## Local development

```bash
pnpm --filter @molis-ai/molis-work-plugin-sdk typecheck
pnpm --filter @molis-ai/molis-work-plugin-sdk build
node scripts/run-tests.mjs tests/plugin-sdk-exports.test.ts tests/view-placement-declarations.test.ts
```

## Development requirements

- Owns: the stable public SDK shared by plugin authors and the platform: Manifest declaration and parsing (no plugin version number), non-blocking `manifestAdvisories`, action and input type inference, the unified error model, partition databases and merge/pagination primitives, the draft and refresh bridges, UI, text, rich text and comparison-view parts, and execution lifetime tools.
- Does not own: Host internal assembly and storage implementation, permission persistence, an auto-publishing plugin marketplace or runtime signature checks.
- Public entry: `@molis-ai/molis-work-plugin-sdk` (`src/index.ts`) and every subpath declared in `package.json` (`/digest`, `/ui`, `/browser`, `/page-drafts`, `/page-work`, `/refresh`, `/open-record`, `/page-globals`, `/rich-text`, `/visible-text`, `/html-text`, `/diff-view`, `/highlight`, `/file-text`, `/whole-units`, `/chunked-json`, `/recurrence`, `/recurrence-editor`, `/merge`, `/oauth`, `/presentation`, `/state-machine`, `/realtime-room`, `/subtask-conversation`, `/conversation-reading`, `/prompt-commands`, `/skill-ref`, `/execution`), exported through `dist`, with no deep imports into `src/`; contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts` (the public author surface and the only workspace dependency; it must never depend on any private workspace package, enforced by the `public-sdk-private-dependency` guardrail); the build puts `micromark`, `micromark-extension-gfm` and `sanitize-html` into `dist/parsers/` ([tooling/bundle-parsers.mjs](tooling/bundle-parsers.mjs), their licences beside them), so a plugin that uses `/rich-text` or `/visible-text` installs nothing for it, and nobody who packs one has to let a package of others through. For direction see [package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1.
- Invariants:
  - Manifest security blocks (`databases`, `owner_files`, `permissions`, `local_access`) reject unknown fields fail-closed; evolving agent/subagent blocks ignore unknown fields with author warnings (`S-105`).
  - Top-level manifest fields outside the contract and undeclared package files are refused by name before any install effect.
  - Model outputs written to plugin databases must call `reply.validateResult()` inside the write transaction (`C-09`).
  - Manifest `hue` is retired from `UiViewDeclaration` (Decision 102 / `3C #32`).
- Run after a change: `node scripts/run-tests.mjs tests/plugin-sdk-exports.test.ts tests/view-placement-declarations.test.ts`
- Related handbooks: [docs/platform/PLUGIN-DEVELOPMENT.md](../../docs/platform/PLUGIN-DEVELOPMENT.md), [docs/system/security-invariants/S-105.md](../../docs/system/security-invariants/S-105.md).
